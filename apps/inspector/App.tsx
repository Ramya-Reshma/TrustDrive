/**
 * Trust Drive Inspector (Phase 2).
 * Login → device registration/approval → jobs list → offline-first inspection capture.
 * See docs/architecture/04-inspection-qc-offline.md.
 */
import { StatusBar } from 'expo-status-bar';
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, AppState, Platform, Pressable, RefreshControl, SafeAreaView, ScrollView, Text, TextInput, View } from 'react-native';
import { InspectionScreen } from './src/InspectionScreen';
import { AddCarScreen } from './src/AddCarScreen';
import { answerCar, carsOnPhone, localCar, localCars, newCar, sentCars, wipeCars, type CarData, type SentCar } from './src/cars';
import { api, ApiError, deviceFingerprint, getToken, setDeviceId, setToken } from './src/api';
import { listJobs, syncCounts, wipe, type JobView } from './src/store';
import { registerBackgroundSync } from './src/background';
import { syncNow, type SyncReport } from './src/sync';
import { Button, Card, colors, styles, Wordmark } from './src/ui';

interface Me {
  id: string;
  phone_masked: string;
  name: string | null;
  is_staff: boolean;
}
interface Device {
  id: string;
  status: 'pending' | 'approved' | 'revoked';
}

/** The phone's make and model as the system reports it (shown to the supervisor who approves the phone). */
function phoneModel(): string | undefined {
  const c = Platform.constants as { Model?: string; Brand?: string } | undefined;
  const m = [c?.Brand, c?.Model].filter(Boolean).join(' ').trim();
  return m ? m.slice(0, 80) : undefined;
}

export default function App() {
  const [booting, setBooting] = useState(true);
  const [me, setMe] = useState<Me | null>(null);

  const loadMe = useCallback(async () => {
    try {
      if (!(await getToken())) return setMe(null);
      setMe((await api<{ data: Me }>('/me')).data);
    } catch (err) {
      if (err instanceof ApiError && (err.status === 401 || err.status === 403)) await setToken(null);
      // Offline with a saved session: stay signed in so work can continue.
      if (err instanceof ApiError && err.status === 0) setMe({ id: 'offline', phone_masked: '', name: null, is_staff: true });
      else setMe(null);
    } finally {
      setBooting(false);
    }
  }, []);

  useEffect(() => {
    void loadMe();
  }, [loadMe]);

  async function logout() {
    const counts = syncCounts();
    if (counts.pendingMutations || counts.photosWaiting || carsOnPhone().queued) {
      const report = await syncNow();
      const after = syncCounts();
      if (!report.ok || after.pendingMutations || after.photosWaiting || carsOnPhone().queued) {
        alert('Some work has not uploaded yet. Connect to the internet and sync before signing out.');
        return;
      }
    }
    if (carsOnPhone().drafts) {
      alert('You have a car that is not sent yet. Send it or delete it before signing out.');
      return;
    }
    try {
      await api('/auth/logout', { method: 'POST' });
    } catch {
      /* already offline or expired */
    }
    wipe();
    wipeCars();
    await setDeviceId(null);
    await setToken(null);
    setMe(null);
  }

  return (
    <SafeAreaView style={styles.screen}>
      <StatusBar style="dark" />
      <View style={{ paddingHorizontal: 16, paddingTop: Platform.OS === 'android' ? 36 : 8, paddingBottom: 8, backgroundColor: colors.white, borderBottomWidth: 1, borderBottomColor: colors.line }}>
        <Wordmark />
      </View>
      {booting ? <ActivityIndicator style={{ marginTop: 40 }} /> : me ? <Home me={me} onLogout={logout} /> : <Login onDone={loadMe} />}
    </SafeAreaView>
  );
}

// ---------------------------------------------------------------- login
function Login({ onDone }: { onDone: () => void }) {
  const [phone, setPhone] = useState('');
  const [challenge, setChallenge] = useState<{ challenge_id: string; dev_code?: string } | null>(null);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function send() {
    setBusy(true);
    setError(null);
    try {
      setChallenge((await api<{ data: { challenge_id: string; dev_code?: string } }>('/auth/otp/request', { method: 'POST', json: { phone } })).data);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function verify() {
    if (!challenge) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api<{ data: { token: string } }>('/auth/otp/verify', { method: 'POST', json: { challenge_id: challenge.challenge_id, code, client: 'mobile', app: 'inspector' } });
      await setToken(res.data.token);
      onDone();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <View style={styles.content}>
      <Card>
        <Text style={styles.title}>Inspector sign in</Text>
        {!challenge ? (
          <>
            <Text style={styles.label}>Mobile number</Text>
            <TextInput style={styles.input} keyboardType="phone-pad" value={phone} onChangeText={setPhone} placeholder="98765 43210" />
            <Button label={busy ? 'Sending…' : 'Send code'} onPress={send} disabled={busy || phone.replace(/\D/g, '').length < 10} />
          </>
        ) : (
          <>
            <Text style={styles.label}>6-digit code</Text>
            <TextInput
              style={styles.input}
              keyboardType="number-pad"
              maxLength={6}
              value={code}
              onChangeText={(v) => setCode(v.replace(/\D/g, ''))}
              textContentType="oneTimeCode"
              autoComplete={Platform.OS === 'android' ? 'sms-otp' : 'one-time-code'}
            />
            {challenge.dev_code ? <Text style={styles.info}>Development code: {challenge.dev_code}</Text> : null}
            <Button label={busy ? 'Checking…' : 'Verify'} onPress={verify} disabled={busy || code.length !== 6} />
          </>
        )}
        {error ? <Text style={styles.error}>{error}</Text> : null}
      </Card>
    </View>
  );
}

// ---------------------------------------------------------------- home: device + jobs
function Home({ me, onLogout }: { me: Me; onLogout: () => void }) {
  const [device, setDevice] = useState<Device | null>(null);
  const [jobs, setJobs] = useState<JobView[]>(() => listJobs());
  const [open, setOpen] = useState<JobView | null>(null);
  const [car, setCar] = useState<{ data: CarData; note: string | null } | null>(null);
  const [report, setReport] = useState<SyncReport | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const register = useCallback(async () => {
    try {
      const res = await api<{ data: Device }>('/inspector/devices', {
        method: 'POST',
        json: { device_fingerprint: await deviceFingerprint(), platform: Platform.OS === 'ios' ? 'ios' : 'android', model: phoneModel(), app_version: '0.2.0' },
      });
      await setDeviceId(res.data.id);
      setDevice(res.data);
      return res.data;
    } catch (e) {
      if (!(e instanceof ApiError && e.status === 0)) setError((e as Error).message);
      return null;
    }
  }, []);

  const refresh = useCallback(async () => {
    setRefreshing(true);
    setError(null);
    const d = device?.status === 'approved' ? device : await register();
    if (d?.status === 'approved') setReport(await syncNow());
    setJobs(listJobs());
    setRefreshing(false);
  }, [device, register]);

  useEffect(() => {
    if (me.is_staff) void refresh();
    // Sync every 30 s while the app is open, and whenever it comes back to the foreground.
    void registerBackgroundSync();
    const timer = setInterval(() => void syncNow().then((r) => (setReport(r), setJobs(listJobs()))), 30_000);
    const sub = AppState.addEventListener('change', (s) => s === 'active' && void syncNow().then(setReport));
    return () => {
      clearInterval(timer);
      sub.remove();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (open) {
    return (
      <InspectionScreen
        job={open}
        onBack={() => {
          setOpen(null);
          setJobs(listJobs());
        }}
      />
    );
  }

  if (car) {
    return (
      <AddCarScreen
        key={car.data.id}
        start={car.data}
        officeNote={car.note}
        error={localCar(car.data.id)?.error ?? null}
        onClose={() => {
          setCar(null);
          setJobs(listJobs());
        }}
      />
    );
  }

  const counts = syncCounts();
  return (
    <ScrollView contentContainerStyle={styles.content} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} />}>
      <Card>
        <Text style={styles.title}>Hello{me.name ? `, ${me.name}` : ''}</Text>
        {!me.is_staff ? (
          <Text style={styles.error}>This app is for Trust Drive field staff. Ask your supervisor to add you.</Text>
        ) : device?.status === 'pending' ? (
          <Text style={styles.info}>This phone is waiting for supervisor approval. Pull down to refresh.</Text>
        ) : device?.status === 'revoked' ? (
          <Text style={styles.error}>This phone was revoked. Contact your supervisor.</Text>
        ) : (
          <Text style={styles.muted}>
            {counts.pendingMutations || counts.photosWaiting
              ? `${counts.pendingMutations} change(s) and ${counts.photosWaiting} photo(s) waiting to upload`
              : 'All work uploaded'}
            {report ? ` · last sync ${new Date(report.at).toLocaleTimeString()}${report.ok ? '' : ' (offline)'}` : ''}
          </Text>
        )}
        {error ? <Text style={styles.error}>{error}</Text> : null}
      </Card>

      <MyCars ready={device?.status === 'approved' || (device === null && sentCars().length > 0)} onOpen={(data, note) => setCar({ data, note })} />

      <Text style={styles.h2}>My jobs</Text>
      {jobs.length === 0 ? (
        <Card>
          <Text style={styles.muted}>No jobs assigned. Pull down to refresh.</Text>
        </Card>
      ) : (
        jobs.map((j) => (
          <Pressable key={j.id} onPress={() => setOpen(j)} accessibilityRole="button">
            <Card>
              <View style={[styles.row, { justifyContent: 'space-between' }]}>
                <Text style={[styles.h2, { fontFamily: Platform.OS === 'ios' ? 'Menlo' : 'monospace' }]}>{j.registration ?? '—'}</Text>
                <Text style={{ color: j.inspection?.status === 'reshoot_requested' ? colors.amber : colors.greenDark, fontWeight: '700' }}>
                  {(j.inspection?.status ?? j.status).replace(/_/g, ' ')}
                </Text>
              </View>
              <Text style={styles.muted}>
                {new Date(j.scheduled_start).toLocaleString()} · {j.job_number}
              </Text>
              <Text>{j.address}</Text>
              {j.seller_first_name ? <Text style={styles.muted}>Seller: {j.seller_first_name}</Text> : null}
            </Card>
          </Pressable>
        ))
      )}
      <Button label="Sign out" variant="secondary" onPress={onLogout} />
    </ScrollView>
  );
}

// ---------------------------------------------------------------- cars this inspector added
const CAR_STATUS: Record<SentCar['status'], { label: string; color: string }> = {
  submitted: { label: 'Office is checking', color: colors.muted },
  sent_back: { label: 'Fix and send again', color: colors.amber },
  approved: { label: 'Approved', color: colors.greenDark },
  rejected: { label: 'Not taken', color: colors.red },
};

function MyCars({ ready, onOpen }: { ready: boolean; onOpen: (car: CarData, note: string | null) => void }) {
  const local = localCars();
  const sent = sentCars().filter((c) => !local.some((l) => l.data.id === c.id));
  const noteOf = (id: string) => sentCars().find((c) => c.id === id)?.office_note ?? null;
  return (
    <>
      <Text style={styles.h2}>My cars</Text>
      <Button label="+ Add a car" onPress={() => onOpen(newCar(), null)} disabled={!ready} />
      {local.map((c) => (
        <Pressable key={c.data.id} accessibilityRole="button" disabled={c.state === 'queued'} onPress={() => onOpen(c.data, noteOf(c.data.id))}>
          <Card>
            <Text style={styles.h2}>{c.data.registration || 'New car'}</Text>
            <Text style={{ color: c.state === 'queued' ? colors.muted : colors.amber, fontWeight: '700' }}>{c.state === 'queued' ? 'Sending. Keep the app open' : 'Not sent yet. Tap to finish'}</Text>
            {c.error ? <Text style={styles.error}>{c.error}</Text> : null}
          </Card>
        </Pressable>
      ))}
      {sent.map((c) => (
        <Pressable key={c.id} accessibilityRole="button" disabled={c.status !== 'sent_back'} onPress={() => onOpen(answerCar(c), c.office_note)}>
          <Card>
            <View style={[styles.row, { justifyContent: 'space-between' }]}>
              <Text style={styles.h2}>{c.registration}</Text>
              <Text style={{ color: CAR_STATUS[c.status].color, fontWeight: '700' }}>{CAR_STATUS[c.status].label}</Text>
            </View>
            <Text style={styles.muted}>{c.title}</Text>
            {c.office_note ? <Text>Office: {c.office_note}</Text> : null}
          </Card>
        </Pressable>
      ))}
    </>
  );
}
