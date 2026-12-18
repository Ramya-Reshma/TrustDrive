import type { DealerOnboardingView, OtpRequestResult, SessionResult } from '@trust-drive/contracts';
import { DEALER_TRIAL_POLICY } from '@trust-drive/domain';
import { named, placeName } from '@trust-drive/partners-kit/format';
import * as SecureStore from 'expo-secure-store';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AccessibilityInfo, Animated, Image, ImageBackground, Pressable, Text, View, type ImageSourcePropType } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { api, list, setToken } from '../shared/api';
import { CallLink, digits, LanguageSwitch } from '../shared/bits';
import { useLang } from '../shared/i18n';
import { Banner, Button, Card, Checkbox, colors, Field, Input, Screen, Select, styles, TextLink } from '../shared/ui';

interface City {
  slug: string;
  name: string;
  state: string;
}
const PHONE_KEY = 'td_partner_phone';
const NAME_OK = /^[\p{L}\p{M} .'-]{1,60}$/u;

/** The look of this screen only. Kept here until the shared design kit has these colours; then use the kit's. */
const look = { night: '#06140c', mint: '#bfe8c9', lime: '#a3e635', glass: 'rgba(255,255,255,0.10)', glassLine: 'rgba(255,255,255,0.22)', live: '#ef4444' };
const pics = {
  hero: require('./images/hero.jpg') as ImageSourcePropType,
  gavel: require('./images/icon-gavel.png') as ImageSourcePropType,
  report: require('./images/icon-report.png') as ImageSourcePropType,
  phone: require('./images/icon-phone.png') as ImageSourcePropType,
  clock: require('./images/icon-clock.png') as ImageSourcePropType,
  shield: require('./images/icon-shield.png') as ImageSourcePropType,
  logo: require('./images/logo-light.png') as ImageSourcePropType,
};

/** True when the phone asks for less motion; then everything simply appears. */
function useCalm() {
  const [calm, setCalm] = useState(false);
  useEffect(() => {
    void AccessibilityInfo.isReduceMotionEnabled().then(setCalm).catch(() => undefined);
    const sub = AccessibilityInfo.addEventListener('reduceMotionChanged', setCalm);
    return () => sub.remove();
  }, []);
  return calm;
}

/** Fades and slides its content in once, after `delay` ms. */
function Rise({ delay, calm, children }: { delay: number; calm: boolean; children: ReactNode }) {
  const v = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    if (calm) v.setValue(1);
    else Animated.timing(v, { toValue: 1, duration: 450, delay, useNativeDriver: true }).start();
  }, [calm, delay, v]);
  return <Animated.View style={{ opacity: v, transform: [{ translateY: v.interpolate({ inputRange: [0, 1], outputRange: [14, 0] }) }] }}>{children}</Animated.View>;
}

/** A red dot that breathes, next to "live". */
function LiveDot({ calm }: { calm: boolean }) {
  const v = useRef(new Animated.Value(1)).current;
  useEffect(() => {
    if (calm) return v.setValue(1);
    const loop = Animated.loop(Animated.sequence([Animated.timing(v, { toValue: 0.3, duration: 700, useNativeDriver: true }), Animated.timing(v, { toValue: 1, duration: 700, useNativeDriver: true })]));
    loop.start();
    return () => loop.stop();
  }, [calm, v]);
  return <Animated.View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: look.live, opacity: v }} />;
}

/** One of the four reasons to join, on a see-through card. */
function Point({ icon, text, badge }: { icon: ImageSourcePropType; text: string; badge?: ReactNode }) {
  return (
    <View style={{ width: '48%', flexGrow: 1, minHeight: 84, borderRadius: 16, padding: 12, gap: 8, backgroundColor: look.glass, borderWidth: 1, borderColor: look.glassLine }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
        <Image source={icon} style={{ width: 26, height: 26 }} accessible={false} />
        {badge}
      </View>
      <Text style={{ color: colors.white, fontSize: 14, fontWeight: '700', lineHeight: 19 }}>{text}</Text>
    </View>
  );
}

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
  // Looks only: the highlight under the Sign in / Sign up switch slides to the chosen tab.
  const calm = useCalm();
  const [tabsWidth, setTabsWidth] = useState(0);
  const slide = useRef(new Animated.Value(tab === 'signin' ? 0 : 1)).current;
  useEffect(() => {
    const to = tab === 'signin' ? 0 : 1;
    if (calm) slide.setValue(to);
    else Animated.spring(slide, { toValue: to, useNativeDriver: true, speed: 18, bounciness: 4 }).start();
  }, [tab, calm, slide]);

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
    <View style={{ flex: 1, backgroundColor: look.night }}>
      <Screen>
        <ImageBackground source={pics.hero} resizeMode="cover" accessible={false} style={{ marginHorizontal: -16, marginTop: -16, paddingHorizontal: 16, paddingTop: insets.top + 12, paddingBottom: 56, gap: 18 }}>
          <View style={[styles.row, { justifyContent: 'space-between' }]}>
            <Image source={pics.logo} accessibilityLabel={t.brand} accessibilityRole="image" resizeMode="contain" style={{ width: 150, height: 47 }} />
            <LanguageSwitch light />
          </View>
          <Rise delay={0} calm={calm}>
            <View style={{ gap: 10 }}>
              <Text accessibilityRole="header" style={{ fontSize: 36, lineHeight: 44, fontWeight: '900', color: colors.white }}>
                {t.join.hello}
              </Text>
              <View style={{ width: 56, height: 4, borderRadius: 2, backgroundColor: look.lime }} />
              <Text style={{ fontSize: 17, color: look.mint, lineHeight: 25 }}>{t.join.lead}</Text>
            </View>
          </Rise>
          <Rise delay={120} calm={calm}>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
              <Point
                icon={pics.gavel}
                text={t.join.points.auctions}
                badge={
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999, backgroundColor: 'rgba(239,68,68,0.20)' }}>
                    <LiveDot calm={calm} />
                    <Text style={{ color: colors.white, fontSize: 11, fontWeight: '800', letterSpacing: 0.5 }}>{t.join.live}</Text>
                  </View>
                }
              />
              <Point icon={pics.report} text={t.join.points.report} />
              <Point icon={pics.phone} text={t.join.points.phone} />
              <Point icon={pics.clock} text={t.join.points.trial(DEALER_TRIAL_POLICY.hours)} />
            </View>
          </Rise>
        </ImageBackground>
        <Rise delay={240} calm={calm}>
        <Card style={{ gap: 16, marginTop: -40, borderRadius: 24, borderWidth: 0, padding: 20, shadowColor: '#000', shadowOpacity: 0.3, shadowRadius: 20, shadowOffset: { width: 0, height: 10 }, elevation: 12 }}>
          <View onLayout={(e) => setTabsWidth(e.nativeEvent.layout.width)} style={{ flexDirection: 'row', backgroundColor: colors.canvas, borderRadius: 14, padding: 4 }}>
            {tabsWidth > 0 && (
              <Animated.View
                pointerEvents="none"
                style={{ position: 'absolute', top: 4, bottom: 4, left: 4, width: (tabsWidth - 8) / 2, borderRadius: 11, backgroundColor: colors.white, shadowColor: '#000', shadowOpacity: 0.12, shadowRadius: 6, shadowOffset: { width: 0, height: 2 }, elevation: 3, transform: [{ translateX: slide.interpolate({ inputRange: [0, 1], outputRange: [0, (tabsWidth - 8) / 2] }) }] }}
              />
            )}
            {(['signin', 'signup'] as const).map((name) => (
              <Pressable key={name} accessibilityRole="tab" accessibilityState={{ selected: tab === name }} onPress={() => switchTo(name)} style={{ flex: 1, minHeight: 46, borderRadius: 10, alignItems: 'center', justifyContent: 'center', backgroundColor: tabsWidth > 0 ? 'transparent' : tab === name ? colors.white : 'transparent' }}>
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
          <View style={{ alignSelf: 'center', borderRadius: 999, backgroundColor: colors.greenLight, paddingHorizontal: 16 }}>
            <CallLink />
          </View>
        </Card>
        </Rise>
        <View style={{ gap: 10, paddingVertical: 8, paddingHorizontal: 4 }}>
          {[t.join.trust.checked, t.join.trust.dealers, t.join.trust.pay].map((line) => (
            <View key={line} style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
              <Image source={pics.shield} style={{ width: 18, height: 18, tintColor: look.lime }} accessible={false} />
              <Text style={{ color: look.mint, fontSize: 14, flexShrink: 1 }}>{line}</Text>
            </View>
          ))}
        </View>
      </Screen>
    </View>
  );
}
