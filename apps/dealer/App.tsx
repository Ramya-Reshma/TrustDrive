import type { DealerOnboardingView, Locale, MeView } from '@trust-drive/contracts';
import { placeOf } from '@trust-drive/partners-kit/links';
import { StatusBar } from 'expo-status-bar';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context';
import { Account } from './src/home/Account';
import { api, getToken, setToken, whenSignedOut } from './src/shared/api';
import { Auction } from './src/auctions/Auction';
import { Auctions, FEEDS, type Feed } from './src/auctions/Auctions';
import { CallLink } from './src/shared/bits';
import { CarAlerts } from './src/auctions/CarAlerts';
import { Home } from './src/home/Home';
import { LanguageProvider, startLanguage, useLang } from './src/shared/i18n';
import { Invoice } from './src/home/Invoice';
import { Join } from './src/signup/Join';
import { Messages } from './src/home/Messages';
import { Money } from './src/home/Money';
import { NavContext, TABS, useBack, useNav, type Route, type Tab } from './src/shared/nav';
import { Onboarding } from './src/signup/Onboarding';
import { PayProvider } from './src/home/pay';
import { onAlertTapped, onTokenChanged, turnOnAlerts } from './src/home/push';
import { Banner, Button, colors, Loading, Screen, Wordmark } from './src/shared/ui';
import { Won } from './src/auctions/Won';

/** Trust Partners on a phone: the same steps, words and rules as the website. */
export default function App() {
  const [language, setLanguage] = useState<Locale | null>(null);
  useEffect(() => void startLanguage().then(setLanguage), []);
  return (
    <SafeAreaProvider>
      {language && (
        <LanguageProvider initial={language}>
          <PayProvider>
            <Session />
          </PayProvider>
        </LanguageProvider>
      )}
    </SafeAreaProvider>
  );
}

type State = { is: 'loading' } | { is: 'failed'; error: unknown } | { is: 'out'; why: 'signedOut' | 'expired' | 'notJoined' } | { is: 'in'; me: MeView };

/** Finds out who is using the app, then shows the sign-in page or the app itself. */
function Session() {
  const { t, error, signedIn, signedOut } = useLang();
  const insets = useSafeAreaInsets();
  const [state, setState] = useState<State>({ is: 'loading' });
  const language = useRef({ signedIn, signedOut });
  language.current = { signedIn, signedOut };

  const load = useCallback(async () => {
    setState({ is: 'loading' });
    try {
      if (!(await getToken())) return setState({ is: 'out', why: 'signedOut' });
      const me = (await api<{ data: MeView }>('/me')).data;
      await language.current.signedIn(me.locale);
      setState({ is: 'in', me });
    } catch (e) {
      // A sign-in that ended has already moved us to the sign-in page.
      setState((cur) => (cur.is === 'out' ? cur : { is: 'failed', error: e }));
    }
  }, []);
  const leave = useCallback(async (why: 'signedOut' | 'notJoined') => {
    await api('/auth/logout', { method: 'POST' }).catch(() => undefined); // also stops alerts to this phone
    await setToken(null);
    language.current.signedOut();
    setState({ is: 'out', why });
  }, []);
  useEffect(() => {
    whenSignedOut(() => {
      language.current.signedOut();
      setState({ is: 'out', why: 'expired' });
    });
    void load();
    return () => whenSignedOut(null);
  }, [load]);
  const notJoined = useCallback(() => void leave('notJoined'), [leave]);

  // An alert tapped before we know who is signed in waits here until the app opens.
  const [tapped, setTapped] = useState<Route | null>(null);
  useEffect(() => onAlertTapped((link) => setTapped(placeOf(link))), []);
  const opened = useCallback(() => setTapped(null), []);

  if (state.is === 'out')
    return (
      <>
        <StatusBar style="light" />
        <Join key={state.why} startWith={state.why === 'notJoined' ? 'signup' : 'signin'} message={state.why === 'notJoined' ? t.join.notRegistered : state.why === 'expired' ? t.errors.SESSION_EXPIRED : null} onDone={() => void load()} />
      </>
    );
  if (state.is === 'in' && !state.me.is_staff) return <Main key={state.me.id} me={state.me} onMe={(me) => setState({ is: 'in', me })} onSignOut={() => void leave('signedOut')} onNotJoined={notJoined} tapped={tapped} onOpened={opened} />;
  return (
    <View style={{ flex: 1, backgroundColor: colors.canvas, paddingTop: insets.top }}>
      <StatusBar style="dark" />
      <Screen>
        <Wordmark />
        {state.is === 'loading' && <Loading />}
        {state.is === 'failed' && (
          <>
            <Banner tone="error">{error(state.error)}</Banner>
            <Button label={t.app.retry} onPress={() => void load()} />
          </>
        )}
        {state.is === 'in' && (
          <>
            <Banner tone="warn">{t.join.staff}</Banner>
            <Button label={t.account.signOut} onPress={() => void leave('signedOut')} />
          </>
        )}
        <CallLink />
      </Screen>
    </View>
  );
}

const ICONS: Record<Tab, string> = { home: '⌂', auctions: '⚑', money: '₹', alerts: '★', account: '☰' };
const isTab = (screen: string): screen is Tab => (TABS as readonly string[]).includes(screen);

/** The five tabs, and the pages opened on top of them. */
function Main({ me, onMe, onSignOut, onNotJoined, tapped, onOpened }: { me: MeView; onMe: (me: MeView) => void; onSignOut: () => void; onNotJoined: () => void; tapped: Route | null; onOpened: () => void }) {
  const { t } = useLang();
  const insets = useSafeAreaInsets();
  const [tab, setTab] = useState<Tab>('home');
  const [feed, setFeed] = useState<{ start: Feed; n: number }>({ start: 'live', n: 0 });
  const [pages, setPages] = useState<Route[]>([]);

  const open = useCallback((to: Route) => {
    if (!isTab(to.screen)) return setPages((cur) => [...cur, to]);
    setPages([]);
    setTab(to.screen);
    const wanted = 'tab' in to ? FEEDS.find((f) => f === to.tab) : undefined;
    if (wanted) setFeed((cur) => ({ start: wanted, n: cur.n + 1 }));
  }, []);
  const back = useCallback(() => setPages((cur) => cur.slice(0, -1)), []);
  const nav = useMemo(() => ({ open, back, pages: pages.length }), [open, back, pages.length]);

  useBack(() => {
    if (pages.length) back();
    else if (tab !== 'home') setTab('home');
    else return false; // leaves the app
    return true;
  });
  useEffect(() => {
    if (!tapped) return;
    open(tapped);
    onOpened();
  }, [tapped, open, onOpened]);
  useEffect(() => {
    void turnOnAlerts(false); // the phone may have a new address since last time
    return onTokenChanged();
  }, []);

  const page = pages.at(-1);
  return (
    <NavContext.Provider value={nav}>
      <StatusBar style="dark" />
      <View style={{ flex: 1, backgroundColor: colors.canvas, paddingTop: insets.top }}>
        {/* The tab stays underneath, so a list is where the dealer left it when they come back. */}
        <View style={{ flex: 1, display: page ? 'none' : 'flex' }}>
          {tab === 'home' && <Home onNotJoined={onNotJoined} />}
          {tab === 'auctions' && <Auctions key={feed.n} start={feed.start} />}
          {tab === 'money' && <Money />}
          {tab === 'alerts' && <CarAlerts />}
          {tab === 'account' && <Account me={me} onChange={onMe} onSignOut={onSignOut} />}
        </View>
        {page && (
          <View key={pages.length + ('id' in page ? page.id : page.screen)} style={{ flex: 1 }}>
            <Page route={page} />
          </View>
        )}
        <View accessibilityRole="tablist" accessibilityLabel={t.nav.menu} style={{ flexDirection: 'row', backgroundColor: colors.white, borderTopWidth: 1, borderTopColor: colors.line, paddingBottom: insets.bottom }}>
          {TABS.map((name) => {
            const on = tab === name;
            return (
              <Pressable key={name} accessibilityRole="tab" accessibilityState={{ selected: on }} accessibilityLabel={t.nav[name]} onPress={() => open({ screen: name })} style={{ flex: 1, minHeight: 58, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 2 }}>
                <Text style={{ fontSize: 20, color: on ? colors.greenDark : colors.muted }}>{ICONS[name]}</Text>
                <Text numberOfLines={1} adjustsFontSizeToFit style={{ fontSize: 13, fontWeight: on ? '800' : '500', color: on ? colors.greenDark : colors.muted }}>
                  {t.nav[name]}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </View>
    </NavContext.Provider>
  );
}

function Page({ route }: { route: Route }) {
  switch (route.screen) {
    case 'auction':
      return <Auction id={route.id} />;
    case 'won':
      return <Won id={route.id} />;
    case 'invoice':
      return <Invoice id={route.id} />;
    case 'messages':
      return <Messages />;
    case 'onboarding':
      return <OnboardingPage />;
    default:
      return null;
  }
}

function OnboardingPage() {
  const { t, error } = useLang();
  const nav = useNav();
  const [view, setView] = useState<DealerOnboardingView | null>(null);
  const [failed, setFailed] = useState<unknown>(null);
  const load = useCallback(async () => {
    try {
      setView((await api<{ data: DealerOnboardingView }>('/dealer/onboarding')).data);
      setFailed(null);
    } catch (e) {
      setFailed(e);
    }
  }, []);
  useEffect(() => void load(), [load]);
  if (view) return <Onboarding view={view} onChange={setView} onRefresh={load} />;
  return (
    <Screen onBack={nav.back}>
      {failed === null ? (
        <Loading />
      ) : (
        <>
          <Banner tone="error">{error(failed)}</Banner>
          <Button label={t.app.retry} onPress={() => void load()} />
        </>
      )}
      <CallLink />
    </Screen>
  );
}
