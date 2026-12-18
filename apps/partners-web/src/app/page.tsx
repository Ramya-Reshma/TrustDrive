'use client';

import type { DealerOnboardingView, OtpRequestResult } from '@trust-drive/contracts';
import { DEALER_TRIAL_POLICY } from '@trust-drive/domain';
import QRCode from 'qrcode';
import { Plus_Jakarta_Sans } from 'next/font/google';
import Image from 'next/image';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Alert, Button, Field, Input, Select } from '@trust-drive/web-kit/ui';
import { api } from '@trust-drive/web-kit/api';
import { useSession } from '@trust-drive/web-kit/session';
import { CallLink } from '@/components/call-link';
import { LanguageButton } from '@/components/language-button';
import { useLang } from '@/i18n';
import { named, placeName } from '@trust-drive/partners-kit/format';

interface City {
  slug: string;
  name: string;
  state: string;
}

const REMEMBER_KEY = 'td_partner_phone';

// Looks only. Headings use Plus Jakarta Sans; Tamil letters fall back to the Tamil font from the layout.
const display = Plus_Jakarta_Sans({ subsets: ['latin'], weight: ['700', '800'], display: 'swap' });
const headingFont = { fontFamily: `${display.style.fontFamily}, var(--font-tamil), sans-serif` };

/** Small line icons, drawn here so no icon package is needed. */
const ICONS = {
  gavel: 'M14 4l6 6M11 7l6 6M9.5 8.5l6 6M13 13l-8.5 8.5M3 21h8',
  report: 'M9 4h6M8 4H6a1 1 0 00-1 1v15a1 1 0 001 1h12a1 1 0 001-1V5a1 1 0 00-1-1h-2M9 11h6M9 15h6',
  phone: 'M8 2h8a1 1 0 011 1v18a1 1 0 01-1 1H8a1 1 0 01-1-1V3a1 1 0 011-1zM11 18h2',
  clock: 'M12 22a10 10 0 100-20 10 10 0 000 20zM12 7v5l3 2',
  shield: 'M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6zM8.5 12l2.5 2.5 4.5-5',
  car: 'M3 15l2-6a2 2 0 012-1.4h10a2 2 0 012 1.4l2 6M3 15h18v3a1 1 0 01-1 1h-1M3 15v3a1 1 0 001 1h1M7 19a2 2 0 100-4 2 2 0 000 4zM17 19a2 2 0 100-4 2 2 0 000 4z',
  arrow: 'M5 12h14M13 6l6 6-6 6',
};
function Icon({ name, className = 'h-6 w-6' }: { name: keyof typeof ICONS; className?: string }) {
  return (
    <svg aria-hidden viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" className={className}>
      <path d={ICONS[name]} />
    </svg>
  );
}

function rememberedPhone(): string {
  try {
    return localStorage.getItem(REMEMBER_KEY) ?? '';
  } catch {
    return '';
  }
}

function remember(phone: string, on: boolean) {
  try {
    if (on) localStorage.setItem(REMEMBER_KEY, phone);
    else localStorage.removeItem(REMEMBER_KEY);
  } catch {
    // Private browsing: nothing is remembered.
  }
}

/** Where a signed-in partner goes: active dealers to the portal, everyone else to onboarding. */
function partnerHome(view: DealerOnboardingView): string {
  return view.status === 'active' ? '/home' : '/partners/onboarding';
}

/**
 * Trust Drive Partners on the web. Every visit starts with a choice: sign in (existing partner) or sign up
 * (mobile, name, state and city, phone OTP, then "Verification complete" with the app QR code and a
 * button to continue onboarding on the web). The mobile number is remembered on this device, and a
 * signed-in partner can continue without a new OTP.
 */
export default function PartnersPage() {
  const router = useRouter();
  const { me, loading, refresh, logout } = useSession();
  const { t, error: say } = useLang();
  const [tab, setTab] = useState<'signin' | 'signup'>('signup');
  const [cities, setCities] = useState<City[]>([]);
  const [appUrl, setAppUrl] = useState<string | null>(null);
  const [phone, setPhone] = useState('');
  const [keep, setKeep] = useState(true);
  const [first, setFirst] = useState('');
  const [last, setLast] = useState('');
  const [state, setState] = useState('');
  const [city, setCity] = useState('');
  const [challenge, setChallenge] = useState<OtpRequestResult | null>(null);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<DealerOnboardingView | null>(null);
  // Looks only: the headline, cards and form fade in once the page has opened.
  const [shown, setShown] = useState(false);
  useEffect(() => setShown(true), []);
  const rise = (delay: string) => `transition duration-700 ease-out motion-reduce:transition-none ${delay} ${shown ? 'translate-y-0 opacity-100' : 'translate-y-3 opacity-0 motion-reduce:translate-y-0 motion-reduce:opacity-100'}`;

  useEffect(() => {
    void api<{ data: City[] }>('/public/cities').then((r) => setCities(r.data)).catch(() => undefined);
    void api<{ data: { url: string } }>('/public/dealer-app').then((r) => setAppUrl(r.data.url)).catch(() => undefined);
    const saved = rememberedPhone();
    if (saved) {
      setPhone(saved);
      setTab('signin');
    }
  }, []);
  useEffect(() => {
    if (me && !me.is_staff) setTab('signin');
  }, [me]);

  const states = useMemo(() => [...new Set(cities.map((c) => c.state))].sort(), [cities]);
  const stateCities = cities.filter((c) => c.state === state);
  const nameOk = /^[\p{L} .'-]{1,60}$/u;
  const digits = phone.replace(/\D/g, '');
  const phoneOk = digits.length >= 10;
  const signupOk = phoneOk && nameOk.test(first.trim()) && nameOk.test(last.trim()) && !!city;

  function switchTab(next: 'signin' | 'signup') {
    setTab(next);
    setChallenge(null);
    setError(null);
  }

  /** Signed in already (cookie): open the partner's page without a new OTP. */
  async function continueSignedIn() {
    setBusy(true);
    setError(null);
    try {
      const v = (await api<{ data: DealerOnboardingView | null }>('/dealer/onboarding')).data;
      if (!v) {
        setError(t.join.notRegistered);
        setTab('signup');
        return;
      }
      router.push(partnerHome(v));
    } catch (err) {
      setError(say(err));
    } finally {
      setBusy(false);
    }
  }

  async function useAnotherNumber() {
    await logout();
    remember('', false);
    setPhone('');
    setChallenge(null);
  }

  async function requestOtp(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await api<{ data: OtpRequestResult }>('/auth/otp/request', { method: 'POST', json: { phone } });
      setChallenge(res.data);
      setCode('');
    } catch (err) {
      setError(say(err));
    } finally {
      setBusy(false);
    }
  }

  async function verify(e: FormEvent) {
    e.preventDefault();
    if (!challenge) return;
    setBusy(true);
    setError(null);
    try {
      await api('/auth/otp/verify', { method: 'POST', json: { challenge_id: challenge.challenge_id, code, client: 'web', app: 'partners' } });
      const who = await refresh();
      if (who?.is_staff) return; // The page now says this is a staff account.
      remember(digits.slice(-10), keep);
      if (tab === 'signup') {
        const res = await api<{ data: { onboarding: DealerOnboardingView; app_url: string } }>('/dealers/signup', {
          method: 'POST',
          json: { first_name: first.trim(), last_name: last.trim(), city_slug: city },
        });
        setAppUrl(res.data.app_url);
        setDone(res.data.onboarding);
        return;
      }
      const v = (await api<{ data: DealerOnboardingView | null }>('/dealer/onboarding')).data;
      if (!v) {
        setChallenge(null);
        setTab('signup');
        setError(t.join.notRegistered);
        return;
      }
      router.push(partnerHome(v));
    } catch (err) {
      setError(say(err));
    } finally {
      setBusy(false);
    }
  }

  const phoneField = (
    <>
      <Field label={t.join.mobile}>
        <Input inputMode="tel" autoComplete="tel-national" placeholder={t.join.mobileExample} value={phone} onChange={(e) => setPhone(e.target.value)} required />
      </Field>
      <label className="flex min-h-11 items-center gap-3 text-sm text-muted">
        <input type="checkbox" className="h-5 w-5 shrink-0" checked={keep} onChange={(e) => setKeep(e.target.checked)} />
        {t.join.remember}
      </label>
    </>
  );

  return (
    <div className="min-h-dvh overflow-x-hidden bg-[#06140c] text-white">
      <div className="relative overflow-hidden">
        {/* The photo: a top banner on phones, the whole background on wide screens, under a deep green shade. */}
        <div aria-hidden className="pointer-events-none absolute inset-x-0 top-0 h-[560px] md:h-full">
          <Image src="/images/auth/hero-1.jpg" alt="" fill priority sizes="100vw" className="object-cover object-center" />
          <div className="absolute inset-0 bg-gradient-to-br from-emerald-950/90 via-[#06140c]/80 to-black/90" />
          <div className="absolute inset-x-0 bottom-0 h-40 bg-gradient-to-b from-transparent to-[#06140c] md:hidden" />
        </div>

        <header className="relative mx-auto flex max-w-6xl items-center justify-between gap-3 px-4 py-4 sm:px-6 sm:py-6">
          <Image src="/images/auth/logo-light.png" alt={t.brand} width={550} height={171} priority className="h-12 w-auto sm:h-16" />
          <LanguageButton className="border-white/80 px-4 hover:bg-white/10" />
        </header>

        <main className="relative mx-auto grid max-w-6xl gap-8 px-4 pb-10 pt-2 sm:px-6 md:grid-cols-2 md:items-center md:gap-12 md:pt-12">
          <section>
            <div className={rise('delay-0')}>
              <h1 style={headingFont} className="text-5xl font-extrabold leading-tight tracking-tight md:text-7xl">
                {t.join.hello}
              </h1>
              <div aria-hidden className="mt-4 h-1.5 w-20 rounded-full bg-gradient-to-r from-lime-300 to-emerald-400" />
              <p className="mt-5 text-lg text-emerald-100 md:text-xl">{t.join.lead}</p>
            </div>
            <ul className={`mt-8 grid grid-cols-2 gap-3 ${rise('delay-150')}`}>
              {(
                [
                  ['gavel', t.join.points.auctions, true],
                  ['report', t.join.points.report, false],
                  ['phone', t.join.points.phone, false],
                  ['clock', t.join.points.trial(DEALER_TRIAL_POLICY.hours), false],
                ] as const
              ).map(([icon, point, live]) => (
                <li key={point} className="flex min-h-28 flex-col gap-3 rounded-2xl border border-white/20 bg-white/10 p-4 backdrop-blur-md">
                  <div className="flex items-center justify-between">
                    <span className="grid h-10 w-10 place-items-center rounded-xl bg-emerald-400/20 text-lime-200">
                      <Icon name={icon} className="h-5 w-5" />
                    </span>
                    {live && (
                      <span className="flex items-center gap-1.5 rounded-full bg-red-500/20 px-2 py-0.5 text-[11px] font-extrabold tracking-wider text-white">
                        <span aria-hidden className="relative flex h-2 w-2">
                          <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-red-400 opacity-75 motion-reduce:animate-none" />
                          <span className="relative inline-flex h-2 w-2 rounded-full bg-red-500" />
                        </span>
                        {t.join.live}
                      </span>
                    )}
                  </div>
                  <span className="text-sm font-semibold leading-snug text-white">{point}</span>
                </li>
              ))}
            </ul>
            <ul className={`mt-6 flex flex-wrap gap-x-6 gap-y-2 text-sm text-emerald-100/90 ${rise('delay-300')}`}>
              {[t.join.trust.checked, t.join.trust.dealers, t.join.trust.pay].map((line) => (
                <li key={line} className="flex items-center gap-2">
                  <Icon name="shield" className="h-4 w-4 shrink-0 text-lime-300" />
                  {line}
                </li>
              ))}
            </ul>
          </section>

          <section className={`rounded-3xl bg-white p-5 text-ink shadow-[0_30px_80px_-20px_rgba(0,0,0,0.7)] ring-1 ring-white/40 backdrop-blur-xl sm:p-6 md:p-10 ${rise('delay-200')}`}>
            <div aria-hidden className="-mt-1 mb-5 flex justify-center">
              <span className="grid h-14 w-14 place-items-center rounded-2xl bg-gradient-to-br from-emerald-500 to-brand-700 text-white shadow-lg shadow-emerald-900/30">
                <Icon name="car" className="h-7 w-7" />
              </span>
            </div>
            {done ? (
              <Done view={done} appUrl={appUrl} />
            ) : (
              <div className="space-y-5">
                <div role="tablist" aria-label={t.join.choose} className="relative grid grid-cols-2 rounded-2xl bg-canvas p-1">
                  <span
                    aria-hidden
                    className={`absolute bottom-1 left-1 top-1 w-[calc(50%-0.25rem)] rounded-xl bg-white shadow-md transition-transform duration-300 ease-out motion-reduce:transition-none ${tab === 'signin' ? 'translate-x-0' : 'translate-x-full'}`}
                  />
                  {(['signin', 'signup'] as const).map((name) => (
                    <button
                      key={name}
                      role="tab"
                      type="button"
                      aria-selected={tab === name}
                      onClick={() => switchTab(name)}
                      className={`relative min-h-11 rounded-xl px-2 text-sm font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 ${tab === name ? 'text-brand-900' : 'text-muted hover:text-ink'}`}
                    >
                      {name === 'signin' ? t.join.signIn : t.join.signUp}
                    </button>
                  ))}
                </div>

                {loading ? null : me?.is_staff ? (
                  <div className="space-y-3">
                    <Alert kind="info">{t.join.staff}</Alert>
                    <Button variant="secondary" className="w-full" onClick={() => void useAnotherNumber()}>
                      {t.join.otherNumber}
                    </Button>
                  </div>
                ) : challenge ? (
                  <form onSubmit={verify} className="space-y-4">
                    <h2 style={headingFont} className="text-center text-2xl font-extrabold tracking-tight text-brand-900">{t.join.codeTitle}</h2>
                    <Field label={t.join.codeLabel} hint={t.join.sentTo(phone)}>
                      <Input inputMode="numeric" autoComplete="one-time-code" pattern="\d{6}" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} required autoFocus />
                    </Field>
                    {challenge.dev_code && (
                      <Alert kind="info">
                        {t.join.devCode} <strong>{challenge.dev_code}</strong>
                      </Alert>
                    )}
                    {error && <Alert>{error}</Alert>}
                    <Button type="submit" className="w-full" disabled={busy || code.length !== 6}>
                      {busy ? t.join.wait : tab === 'signin' ? t.join.verifySignIn : t.join.verifyJoin}
                    </Button>
                    <button type="button" className="min-h-11 w-full text-sm text-brand-700 underline" onClick={() => setChallenge(null)}>
                      {tab === 'signin' ? t.join.changeNumber : t.join.changeDetails}
                    </button>
                  </form>
                ) : tab === 'signin' ? (
                  me ? (
                    <div className="space-y-4">
                      <h2 style={headingFont} className="text-center text-2xl font-extrabold tracking-tight text-brand-900">{t.join.back}</h2>
                      <p className="text-center text-muted">{t.join.signedInAs(me.phone_masked)}</p>
                      {error && <Alert>{error}</Alert>}
                      <Button className="group w-full shadow-lg shadow-emerald-900/25 transition duration-200 hover:-translate-y-0.5 hover:shadow-xl hover:shadow-emerald-700/40 active:translate-y-0 active:shadow-md motion-reduce:transition-none motion-reduce:hover:translate-y-0" disabled={busy} onClick={() => void continueSignedIn()}>
                        <span className="inline-flex items-center justify-center gap-2">
                          {busy ? t.join.wait : t.join.continueAs(me.phone_masked)}
                          {!busy && <Icon name="arrow" className="h-4 w-4 transition-transform group-hover:translate-x-0.5 motion-reduce:transition-none" />}
                        </span>
                      </Button>
                      <button type="button" className="min-h-11 w-full rounded-xl text-sm font-semibold text-brand-700 hover:bg-brand-50 hover:text-brand-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500" onClick={() => void useAnotherNumber()}>
                        {t.join.otherNumber}
                      </button>
                    </div>
                  ) : (
                    <form onSubmit={requestOtp} className="space-y-4">
                      <h2 style={headingFont} className="text-center text-2xl font-extrabold tracking-tight text-brand-900">{t.join.signInTitle}</h2>
                      {phoneField}
                      {error && <Alert>{error}</Alert>}
                      <Button type="submit" className="w-full" disabled={busy || !phoneOk}>
                        {busy ? t.join.wait : t.join.sendCode}
                      </Button>
                    </form>
                  )
                ) : (
                  <form onSubmit={requestOtp} className="space-y-4">
                    <h2 style={headingFont} className="text-center text-2xl font-extrabold tracking-tight text-brand-900">{t.join.signUpTitle}</h2>
                    {phoneField}
                    <div className="grid gap-3 sm:grid-cols-2">
                      <Field label={t.join.first}>
                        <Input autoComplete="given-name" value={first} onChange={(e) => setFirst(e.target.value)} required />
                      </Field>
                      <Field label={t.join.last}>
                        <Input autoComplete="family-name" value={last} onChange={(e) => setLast(e.target.value)} required />
                      </Field>
                    </div>
                    <Field label={t.join.state}>
                      <Select
                        value={state}
                        onChange={(e) => {
                          setState(e.target.value);
                          setCity('');
                        }}
                        required
                      >
                        <option value="">{t.join.chooseState}</option>
                        {states.map((s) => (
                          <option key={s} value={s}>
                            {named(t.states, s)}
                          </option>
                        ))}
                      </Select>
                    </Field>
                    <Field label={t.join.city}>
                      <Select value={city} onChange={(e) => setCity(e.target.value)} disabled={!state} required>
                        <option value="">{t.join.chooseCity}</option>
                        {stateCities.map((c) => (
                          <option key={c.slug} value={c.slug}>
                            {placeName(c.name, t)}
                          </option>
                        ))}
                      </Select>
                    </Field>
                    {error && <Alert>{error}</Alert>}
                    <Button type="submit" className="w-full" disabled={busy || !signupOk}>
                      {busy ? t.join.wait : t.join.sendCode}
                    </Button>
                    {!signupOk && (first || last || phone) && (
                      <p className="text-center text-sm text-muted">
                        {t.join.missing} {[!phoneOk && t.join.missingPhone, !nameOk.test(first.trim()) && t.join.first, !nameOk.test(last.trim()) && t.join.last, !city && t.join.city].filter(Boolean).join(', ')}
                      </p>
                    )}
                  </form>
                )}
                {!challenge && !me && !loading && (
                  <button type="button" onClick={() => switchTab(tab === 'signin' ? 'signup' : 'signin')} className="min-h-11 w-full text-sm font-semibold text-brand-700 underline">
                    {tab === 'signin' ? t.join.newHere : t.join.already}
                  </button>
                )}
              </div>
            )}
            <div className="mt-5 flex justify-center">
              <span className="inline-flex items-center gap-1 rounded-full bg-brand-50 px-4 ring-1 ring-brand-100">
                <CallLink />
              </span>
            </div>
          </section>
        </main>
      </div>
    </div>
  );
}

function Done({ view, appUrl }: { view: DealerOnboardingView; appUrl: string | null }) {
  const { t } = useLang();
  const [svg, setSvg] = useState<string | null>(null);
  useEffect(() => {
    if (!appUrl) return;
    void QRCode.toString(appUrl, { type: 'svg', margin: 1, errorCorrectionLevel: 'M', color: { dark: '#083d16', light: '#ffffff' } }).then(setSvg);
  }, [appUrl]);
  const submitted = view.status !== 'onboarding';

  return (
    <div className="space-y-5 text-center">
      <div aria-hidden className="mx-auto grid h-14 w-14 place-items-center rounded-full bg-brand-500 text-2xl font-bold text-white">
        ✓
      </div>
      <div>
        <h2 className="text-lg font-semibold">{t.join.done}</h2>
        <p className="mt-2 text-muted">
          {submitted ? t.onboarding.sent : t.join.doneBody(view.first_name)}
        </p>
      </div>
      <Link href="/partners/onboarding" className="block w-full rounded-xl bg-brand-500 px-4 py-3 text-center font-semibold text-white hover:bg-brand-600">
        {submitted ? t.join.status : t.join.continue}
      </Link>
      <hr className="border-line" />
      <h3 className="text-xl font-bold text-brand-900">{t.join.app}</h3>
      {svg ? (
        // The SVG comes from the qrcode library for our own app link.
        <div className="mx-auto w-52" aria-label={t.join.qr} role="img" dangerouslySetInnerHTML={{ __html: svg }} />
      ) : (
        <div className="mx-auto h-52 w-52 animate-pulse rounded-lg bg-canvas" />
      )}
      {appUrl && (
        <a href={appUrl} className="flex min-h-11 items-center justify-center text-sm font-semibold text-brand-700 underline" target="_blank" rel="noreferrer">
          {t.join.appLink}
        </a>
      )}
      <p className="text-sm text-muted">{t.join.appHint}</p>
    </div>
  );
}
