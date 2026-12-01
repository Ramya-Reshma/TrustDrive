/**
 * Trust Drive Inspector: Phase 0 shell.
 * Implements phone-OTP login (bearer token in secure storage) and device registration/approval status.
 * Jobs, guided capture and the offline sync queue arrive in Phase 2
 * (docs/architecture/04-inspection-qc-offline.md).
 */
import { StatusBar } from 'expo-status-bar';
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Platform, Pressable, SafeAreaView, StyleSheet, Text, TextInput, View } from 'react-native';
import { api, ApiError, deviceFingerprint, getToken, setToken } from './src/api';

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

export default function App() {
  const [booting, setBooting] = useState(true);
  const [me, setMe] = useState<Me | null>(null);

  const loadMe = useCallback(async () => {
    try {
      if (!(await getToken())) return setMe(null);
      const res = await api<{ data: Me }>('/me');
      setMe(res.data);
    } catch (err) {
      if (err instanceof ApiError && (err.status === 401 || err.status === 403)) await setToken(null);
      setMe(null);
    } finally {
      setBooting(false);
    }
  }, []);

  useEffect(() => {
    void loadMe();
  }, [loadMe]);

  return (
    <SafeAreaView style={styles.root}>
      <StatusBar style="auto" />
      <Text style={styles.brand}>Trust Drive · Inspector</Text>
      {booting ? <ActivityIndicator style={{ marginTop: 40 }} /> : me ? <Home me={me} onLogout={async () => {
        try {
          await api('/auth/logout', { method: 'POST' });
        } catch {
          /* offline: still clear locally */
        }
        await setToken(null);
        setMe(null);
      }} /> : <Login onDone={loadMe} />}
    </SafeAreaView>
  );
}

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
      const res = await api<{ data: { challenge_id: string; dev_code?: string } }>('/auth/otp/request', { method: 'POST', json: { phone } });
      setChallenge(res.data);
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
      const res = await api<{ data: { token: string } }>('/auth/otp/verify', {
        method: 'POST',
        json: { challenge_id: challenge.challenge_id, code, client: 'mobile' },
      });
      await setToken(res.data.token);
      onDone();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <View style={styles.card}>
      <Text style={styles.title}>Sign in</Text>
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
    </View>
  );
}

function Home({ me, onLogout }: { me: Me; onLogout: () => void }) {
  const [device, setDevice] = useState<Device | null>(null);
  const [error, setError] = useState<string | null>(null);

  const register = useCallback(async () => {
    setError(null);
    try {
      const res = await api<{ data: Device }>('/inspector/devices', {
        method: 'POST',
        json: { device_fingerprint: await deviceFingerprint(), platform: Platform.OS === 'ios' ? 'ios' : 'android', app_version: '0.1.0' },
      });
      setDevice(res.data);
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);

  useEffect(() => {
    if (me.is_staff) void register();
  }, [me.is_staff, register]);

  return (
    <View style={styles.card}>
      <Text style={styles.title}>Hello{me.name ? `, ${me.name}` : ''}</Text>
      <Text style={styles.muted}>{me.phone_masked}</Text>
      {!me.is_staff ? (
        <Text style={styles.error}>This app is for Trust Drive field staff. Ask your supervisor to add you.</Text>
      ) : (
        <View style={{ marginTop: 16, gap: 8 }}>
          <Text style={styles.label}>This device</Text>
          {device ? (
            <Text style={device.status === 'approved' ? styles.ok : styles.info}>
              {device.status === 'approved'
                ? 'Approved. Inspection jobs will appear here (Phase 2).'
                : device.status === 'pending'
                  ? 'Waiting for supervisor approval.'
                  : 'This device was revoked. Contact your supervisor.'}
            </Text>
          ) : (
            <ActivityIndicator />
          )}
          <Button label="Refresh status" onPress={register} />
        </View>
      )}
      {error ? <Text style={styles.error}>{error}</Text> : null}
      <View style={{ marginTop: 24 }}>
        <Button label="Sign out" onPress={onLogout} secondary />
      </View>
    </View>
  );
}

function Button({ label, onPress, disabled, secondary }: { label: string; onPress: () => void; disabled?: boolean; secondary?: boolean }) {
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      disabled={disabled}
      style={[styles.button, secondary && styles.buttonSecondary, disabled && { opacity: 0.5 }]}
    >
      <Text style={[styles.buttonText, secondary && { color: '#1f6fe5' }]}>{label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#f6f8fb', padding: 16 },
  brand: { fontSize: 18, fontWeight: '700', marginTop: 24, marginBottom: 16, color: '#0f172a' },
  card: { backgroundColor: '#fff', borderRadius: 16, padding: 16, borderWidth: 1, borderColor: '#e2e8f0', gap: 8 },
  title: { fontSize: 22, fontWeight: '700', color: '#0f172a' },
  label: { fontSize: 14, fontWeight: '600', color: '#0f172a' },
  muted: { color: '#64748b' },
  input: { borderWidth: 1, borderColor: '#e2e8f0', borderRadius: 12, paddingHorizontal: 12, minHeight: 48, fontSize: 16 },
  button: { backgroundColor: '#1f6fe5', borderRadius: 12, minHeight: 48, alignItems: 'center', justifyContent: 'center', marginTop: 8 },
  buttonSecondary: { backgroundColor: '#eef6ff' },
  buttonText: { color: '#fff', fontWeight: '600', fontSize: 15 },
  error: { color: '#b91c1c', marginTop: 8 },
  info: { color: '#124a9e' },
  ok: { color: '#047857' },
});
