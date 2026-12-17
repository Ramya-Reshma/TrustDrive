import type { DealerOnboardingView, OtpRequestResult, SessionResult } from '@trust-drive/contracts';
import { DEALER_TRIAL_POLICY } from '@trust-drive/domain';
import { named, placeName } from '@trust-drive/partners-kit/format';
import * as SecureStore from 'expo-secure-store';
import { useEffect, useMemo, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { api, list, setToken } from '../shared/api';
import { CallLink, digits, LanguageSwitch } from '../shared/bits';
import { useLang } from '../shared/i18n';
import { Banner, Button, Card, Checkbox, colors, Field, Input, Screen, Select, styles, TextLink, Wordmark } from '../shared/ui';

interface City {
  slug: string;
  name: string;
  state: string;
}
const PHONE_KEY = 'td_partner_phone';
const NAME_OK = /^[\p{L}\p{M} .'-]{1,60}$/u;

/** Sign in, or join with a mobile number, a name and a city. Both are confirmed with a code by SMS. */
export function Join({ onDone, startWith, message }: { onDone: () => void; startWith?: 'signin' | 'signup'; message?: string | null }) {
  const { t, error: say } = useLang();
  const insets = useSafeAreaInsets();
  const [tab, setTab] = useState<'signin' | 'signup'>(startWith ?? 'signin');
  const [cities, setCities] = useState<City[]>([]);
  const [phone, setPhone] = useState('');
  const [keep, setKeep] = useState(true);
  const [first, setFirst] = useState('');
  const [last, setLast] = useState('');
  const [state, setState] = useState('');
  const [city, setCity] = useState('');
  const [challenge, setChallenge] = useState<OtpRequestResult | null>(null);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(message ?? null);

  useEffect(() => {
    void SecureStore.getItemAsync(PHONE_KEY)
      .then((p) => p && setPhone((cur) => cur || p))
      .catch(() => undefined);
  }, []);
  useEffect(() => {
    if (tab === 'signup' && !cities.length) void list<City>('/public/cities').then(setCities);
  }, [tab, cities.length]);

  const states = useMemo(() => [...new Set(cities.map((c) => c.state))].sort(), [cities]);
  const phoneOk = digits(phone).length >= 10;
  const missing = tab === 'signin' ? [] : [!NAME_OK.test(first.trim()) && t.join.first, !NAME_OK.test(last.trim()) && t.join.last, !city && t.join.city].filter((x) => typeof x === 'string');
  const ready = phoneOk && !missing.length;

  function switchTo(next: 'signin' | 'signup') {
    setTab(next);
    setChallenge(null);
    setError(null);
  }
  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(say(e));
    } finally {
      setBusy(false);
    }
  }
  const sendCode = () =>
    run(async () => {
      setChallenge((await api<{ data: OtpRequestResult }>('/auth/otp/request', { method: 'POST', json: { phone } })).data);
      setCode('');
    });
  const verify = () =>
    run(async () => {
      const res = (await api<{ data: SessionResult }>('/auth/otp/verify', { method: 'POST', json: { challenge_id: challenge!.challenge_id, code, client: 'mobile', app: 'partners' } })).data;
      await setToken(res.token!);
      await (keep ? SecureStore.setItemAsync(PHONE_KEY, digits(phone).slice(-10)) : SecureStore.deleteItemAsync(PHONE_KEY)).catch(() => undefined);
      if (tab === 'signup' && !res.user.is_staff) {
        try {
          await api<{ data: { onboarding: DealerOnboardingView } }>('/dealers/signup', { method: 'POST', json: { first_name: first.trim(), last_name: last.trim(), city_slug: city } });
        } catch (e) {
          // The code is used up: sign out again so that the details can be corrected and sent with a new one.
          await api('/auth/logout', { method: 'POST' }).catch(() => undefined);
          await setToken(null);
          setChallenge(null);
          throw e;
        }
      }
      onDone();
    });

  return (
    <View style={{ flex: 1, backgroundColor: colors.greenDark, paddingTop: insets.top }}>
      <Screen>
        <View style={[styles.row, { justifyContent: 'space-between' }]}>
          <Wordmark light />
          <LanguageSwitch light />
        </View>
        <View style={{ gap: 8, marginVertical: 8 }}>
          <Text style={{ fontSize: 30, fontWeight: '800', color: colors.white }}>{t.join.hello}</Text>
          <Text style={{ fontSize: 17, color: '#d3f2da', lineHeight: 25 }}>{t.join.lead}</Text>
          <Text style={{ fontSize: 15, color: '#d3f2da' }}>✓ {t.join.points.trial(DEALER_TRIAL_POLICY.hours)}</Text>
        </View>
        <Card style={{ gap: 16 }}>
          <View style={{ flexDirection: 'row', backgroundColor: colors.canvas, borderRadius: 12, padding: 4 }}>
            {(['signin', 'signup'] as const).map((name) => (
              <Pressable key={name} accessibilityRole="tab" accessibilityState={{ selected: tab === name }} onPress={() => switchTo(name)} style={{ flex: 1, minHeight: 46, borderRadius: 10, alignItems: 'center', justifyContent: 'center', backgroundColor: tab === name ? colors.white : 'transparent' }}>
                <Text style={{ fontSize: 16, fontWeight: '700', color: tab === name ? colors.greenDark : colors.muted }}>{name === 'signin' ? t.join.signIn : t.join.signUp}</Text>
              </Pressable>
            ))}
          </View>
          {challenge ? (
            <>
              <Text style={[styles.title, { fontSize: 20 }]}>{t.join.codeTitle}</Text>
              <Field label={t.join.codeLabel} hint={t.join.sentTo(phone)}>
                <Input keyboardType="number-pad" maxLength={6} value={code} onChangeText={(v) => setCode(digits(v))} autoComplete="one-time-code" autoFocus style={{ fontSize: 24, letterSpacing: 6, textAlign: 'center' }} />
              </Field>
              {challenge.dev_code && (
                <Banner>
                  {t.join.devCode} {challenge.dev_code}
                </Banner>
              )}
              {error && <Banner tone="error">{error}</Banner>}
              <Button label={busy ? t.join.wait : tab === 'signin' ? t.join.verifySignIn : t.join.verifyJoin} disabled={busy || code.length !== 6} onPress={() => void verify()} />
              <TextLink label={tab === 'signin' ? t.join.changeNumber : t.join.changeDetails} onPress={() => setChallenge(null)} style={{ textAlign: 'center' }} />
            </>
          ) : (
            <>
              <Text style={[styles.title, { fontSize: 20 }]}>{tab === 'signin' ? t.join.signInTitle : t.join.signUpTitle}</Text>
              <Field label={t.join.mobile}>
                <Input keyboardType="phone-pad" autoComplete="tel" placeholder={t.join.mobileExample} value={phone} onChangeText={setPhone} />
              </Field>
              <Checkbox checked={keep} onChange={setKeep} label={t.join.remember} />
              {tab === 'signup' && (
                <>
                  <Field label={t.join.first}>
                    <Input autoComplete="name-given" value={first} onChangeText={setFirst} />
                  </Field>
                  <Field label={t.join.last}>
                    <Input autoComplete="name-family" value={last} onChangeText={setLast} />
                  </Field>
                  <Field label={t.join.state}>
                    <Select
                      value={state}
                      placeholder={t.join.chooseState}
                      options={states.map((s) => ({ value: s, text: named(t.states, s) }))}
                      onChange={(v) => {
                        setState(v);
                        setCity('');
                      }}
                    />
                  </Field>
                  <Field label={t.join.city}>
                    <Select value={city} disabled={!state} placeholder={t.join.chooseCity} options={cities.filter((c) => c.state === state).map((c) => ({ value: c.slug, text: placeName(c.name, t) ?? c.name }))} onChange={setCity} />
                  </Field>
                </>
              )}
              {error && <Banner tone="error">{error}</Banner>}
              <Button label={busy ? t.join.wait : t.join.sendCode} disabled={busy || !ready} onPress={() => void sendCode()} />
              {tab === 'signup' && !ready && (first || last || phone) !== '' && (
                <Text style={[styles.muted, { textAlign: 'center' }]}>
                  {t.join.missing} {[!phoneOk && t.join.missingPhone, ...missing].filter(Boolean).join(', ')}
                </Text>
              )}
              <TextLink label={tab === 'signin' ? t.join.newHere : t.join.already} onPress={() => switchTo(tab === 'signin' ? 'signup' : 'signin')} style={{ textAlign: 'center' }} />
            </>
          )}
          <CallLink />
        </Card>
      </Screen>
    </View>
  );
}
