import { StatusBar } from 'expo-status-bar';
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Alert, Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import { AgreementScreen } from './src/Agreement';
import { api, ApiError, errorText, getToken, setToken } from './src/api';
import { Auctions } from './src/Auctions';
import { DepositStep, Onboarding } from './src/Onboarding';
import type { OnboardingView } from './src/types';
import { Banner, Button, Card, colors, rupees, styles, Wordmark } from './src/ui';

type Me = { is_staff: boolean; phone_masked: string };

/**
 * Trust Drive Partners: the dealer app. Sign in with the mobile number used on the website, finish
 * the five onboarding steps and sign the agreement; meanwhile a 48-hour free trial opens the auctions.
 */
export default function App() {
  const [state, setState] = useState<'loading' | 'login' | 'ready'>('loading');
  const [me, setMe] = useState<Me | null>(null);
  const [view, setView] = useState<OnboardingView | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    if (!(await getToken())) return setState('login');
    try {
      const m = (await api<{ data: Me }>('/me')).data;
      setMe(m);
      setView(m.is_staff ? null : (await api<{ data: OnboardingView | null }>('/dealer/onboarding')).data);
      setState('ready');
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) return setState('login');
      setError(errorText(e));
      setState('ready');
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  async function logout() {
    await api('/auth/logout', { method: 'POST' }).catch(() => undefined);
    await setToken(null);
    setMe(null);
    setView(null);
    setState('login');
  }

  return (
    <View style={styles.screen}>
      <StatusBar style="dark" />
      {state === 'loading' ? (
        <ActivityIndicator color={colors.green} style={{ marginTop: 120 }} />
      ) : state === 'login' ? (
        <Login onDone={() => void load()} />
      ) : (
        <Main me={me} view={view} error={error} onView={setView} onReload={load} onLogout={logout} />
      )}
    </View>
  );
}

function Main({ me, view, error, onView, onReload, onLogout }: { me: Me | null; view: OnboardingView | null; error: string | null; onView: (v: OnboardingView) => void; onReload: () => Promise<void>; onLogout: () => void }) {
  const [mode, setMode] = useState<'onboarding' | 'auctions' | 'sign' | 'pay'>('onboarding');
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);

  if (error)
    return (
      <View style={[styles.content, { paddingTop: 80 }]}>
        <Banner tone="error">{error}</Banner>
        <Button label="Try again" onPress={() => void onReload()} />
        <Footer onLogout={onLogout} />
      </View>
    );

  if (me?.is_staff || !view)
    return (
      <ScrollView contentContainerStyle={[styles.content, { paddingTop: 80 }]}>
        <Wordmark />
        <Card>
          <Text style={styles.h2}>{me?.is_staff ? 'This is a staff account' : 'No partner registration for this number'}</Text>
          <Text style={styles.muted}>
            {me?.is_staff
              ? 'Staff accounts cannot use the dealer app.'
              : `Register first on the Trust Partners website, with this mobile number (${me?.phone_masked ?? ''}). Then come back and sign in again.`}
          </Text>
          <Button label="I have registered: check again" onPress={() => void onReload()} />
        </Card>
        <Footer onLogout={onLogout} />
      </ScrollView>
    );

  if (mode === 'sign')
    return (
      <AgreementScreen
        onClose={() => setMode('onboarding')}
        onSigned={(v) => {
          onView(v);
          setMode('onboarding');
        }}
      />
    );

  const trialLeftH = view.trial.ends_at ? Math.max(0, Math.ceil((new Date(view.trial.ends_at).getTime() - now) / 3_600_000)) : 0;
  const canBid = view.bidding_blocked_reasons.length === 0;
  const submitted = view.status !== 'onboarding';

  async function startTrial() {
    try {
      onView((await api<{ data: OnboardingView }>('/dealer/onboarding/trial', { method: 'POST' })).data);
      setMode('auctions');
    } catch (e) {
      alertError(e);
    }
  }

  return (
    <View style={{ flex: 1 }}>
      {/* Top bar: free trial entry, as in the onboarding screens */}
      <View style={{ backgroundColor: colors.greenDark, paddingTop: 44, paddingBottom: 14, paddingHorizontal: 16, borderBottomLeftRadius: 20, borderBottomRightRadius: 20 }}>
        {mode === 'auctions' ? (
          <Pressable accessibilityRole="button" onPress={() => setMode('onboarding')}>
            <Text style={{ color: colors.white, fontSize: 15, fontWeight: '700', textAlign: 'center' }}>
              {view.status === 'active' ? 'My account ›' : view.trial.active ? `Free trial: ${trialLeftH}h left · ${submitted ? 'My status' : 'Continue onboarding'} ›` : 'Back to onboarding ›'}
            </Text>
          </Pressable>
        ) : view.status === 'active' || view.trial.active ? (
          <Pressable accessibilityRole="button" onPress={() => setMode('auctions')}>
            <Text style={{ color: colors.white, fontSize: 16, fontWeight: '700', textAlign: 'center' }}>{view.status === 'active' ? 'Go to auctions →' : `Free trial: ${trialLeftH}h left · Go to auctions →`}</Text>
          </Pressable>
        ) : view.trial.available ? (
          <Pressable accessibilityRole="button" onPress={() => void startTrial()}>
            <Text style={{ color: colors.white, fontSize: 16, fontWeight: '700', textAlign: 'center' }}>Explore app via free trial →</Text>
          </Pressable>
        ) : (
          <Text style={{ color: colors.white, fontSize: 16, fontWeight: '700', textAlign: 'center' }}>Trust Drive Partners</Text>
        )}
      </View>

      {mode === 'auctions' ? (
        <Auctions banner={canBid ? (view.trial.active && view.status !== 'active' ? `Free trial: bid up to ${rupees(view.trial.buying_limit_paise)} in total. ${trialLeftH}h left.` : null) : view.bidding_blocked_reasons.join('. ')} />
      ) : mode === 'pay' ? (
        <ScrollView contentContainerStyle={styles.content}>
          <Card>
            <Text style={styles.h2}>Security deposit</Text>
            <DepositStep view={view} onSaved={(v) => (onView(v), setMode('onboarding'))} />
          </Card>
          <Button label="Back" variant="secondary" onPress={() => setMode('onboarding')} />
        </ScrollView>
      ) : submitted ? (
        <ScrollView contentContainerStyle={[styles.content, { alignItems: 'stretch' }]}>
          <View style={{ alignItems: 'center', gap: 8, marginTop: 40 }}>
            <View style={{ width: 96, height: 96, borderRadius: 48, backgroundColor: colors.greenLight, alignItems: 'center', justifyContent: 'center', borderWidth: 4, borderColor: colors.green }}>
              <Text style={{ fontSize: 44, color: colors.greenDark, fontWeight: '900' }}>✓</Text>
            </View>
            <Text style={{ fontSize: 26, fontWeight: '800', color: colors.ink }}>{view.status === 'active' ? 'You are a Trust Drive Partner!' : 'All done!'}</Text>
            <Text style={[styles.muted, { textAlign: 'center', fontSize: 15 }]}>
              {view.status === 'active'
                ? 'Your account is active.'
                : view.status === 'rejected'
                  ? 'Your application was not approved. Contact Trust Drive partner support.'
                  : 'Your documents and agreement are with our team. We usually verify them within one working day.'}
            </Text>
          </View>
          <View style={{ flexDirection: 'row', gap: 12, marginTop: 24 }}>
            {(view.trial.available || view.trial.active || view.status === 'active') && (
              <ActionTile title={view.status === 'active' ? 'Go to auctions' : view.trial.active ? 'Go to auctions' : 'Explore app via free trial'} sub={view.status === 'active' ? 'Live and upcoming' : view.trial.active ? `${trialLeftH} hours left` : `Available for ${view.trial.hours} hours`} onPress={() => (view.trial.available ? void startTrial() : setMode('auctions'))} />
            )}
            {!view.deposit.paid && <ActionTile dark title={`Pay ${rupees(view.deposit.required_paise - view.deposit.held_paise)} security`} sub="Fully refundable" onPress={() => setMode('pay')} />}
          </View>
          <Footer onLogout={onLogout} />
        </ScrollView>
      ) : (
        <ScrollView contentContainerStyle={styles.content}>
          <Onboarding view={view} onChange={onView} onSign={() => setMode('sign')} />
          <Footer onLogout={onLogout} />
        </ScrollView>
      )}
    </View>
  );
}

function ActionTile({ title, sub, onPress, dark = false }: { title: string; sub: string; onPress: () => void; dark?: boolean }) {
  return (
    <Pressable accessibilityRole="button" onPress={onPress} style={{ flex: 1, minHeight: 130, borderRadius: 20, padding: 16, backgroundColor: dark ? colors.greenDark : colors.green, justifyContent: 'space-between' }}>
      <Text style={{ color: colors.white, fontSize: 20, fontWeight: '800' }}>{title} →</Text>
      <Text style={{ color: '#d3f2da', fontSize: 14 }}>{sub}</Text>
    </Pressable>
  );
}

function Footer({ onLogout }: { onLogout: () => void }) {
  return (
    <Pressable accessibilityRole="button" onPress={onLogout} style={{ alignItems: 'center', paddingVertical: 24 }}>
      <Text style={{ color: colors.greenDark, fontSize: 16, fontWeight: '600' }}>Login with another account?</Text>
    </Pressable>
  );
}

function alertError(e: unknown) {
  Alert.alert('Something went wrong', errorText(e));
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
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  async function verify() {
    if (!challenge) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api<{ data: { token: string } }>('/auth/otp/verify', { method: 'POST', json: { challenge_id: challenge.challenge_id, code, client: 'mobile', app: 'partners' } });
      await setToken(res.data.token);
      onDone();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <ScrollView contentContainerStyle={[styles.content, { paddingTop: 80 }]}>
      <View style={{ backgroundColor: colors.greenDark, borderRadius: 20, padding: 20, gap: 8 }}>
        <Wordmark light />
        <Text style={{ color: '#d3f2da', fontSize: 15 }}>Drive your business ahead with inspected, trusted cars.</Text>
      </View>
      <Card>
        <Text style={styles.title}>Sign in</Text>
        {!challenge ? (
          <>
            <Text style={styles.label}>Mobile number</Text>
            <Text style={styles.muted}>Use the number you registered with on the website.</Text>
            <TextInput style={styles.input} keyboardType="phone-pad" value={phone} onChangeText={setPhone} placeholder="98765 43210" autoComplete="tel" />
            {error && <Banner tone="error">{error}</Banner>}
            <Button label={busy ? 'Sending…' : 'Send code'} onPress={() => void send()} disabled={busy || phone.replace(/\D/g, '').length < 10} />
          </>
        ) : (
          <>
            <Text style={styles.label}>6-digit code</Text>
            <TextInput style={styles.input} keyboardType="number-pad" maxLength={6} value={code} onChangeText={(v) => setCode(v.replace(/\D/g, ''))} autoComplete="one-time-code" />
            {challenge.dev_code && <Banner>Development mode: your code is {challenge.dev_code}</Banner>}
            {error && <Banner tone="error">{error}</Banner>}
            <Button label={busy ? 'Checking…' : 'Sign in'} onPress={() => void verify()} disabled={busy || code.length !== 6} />
            <Button label="Change number" variant="secondary" onPress={() => setChallenge(null)} />
          </>
        )}
      </Card>
    </ScrollView>
  );
}
