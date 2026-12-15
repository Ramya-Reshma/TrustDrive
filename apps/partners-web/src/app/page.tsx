'use client';

import type { DealerOnboardingView, OtpRequestResult } from '@trust-drive/contracts';
import { DEALER_TRIAL_POLICY } from '@trust-drive/domain';
import QRCode from 'qrcode';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Alert, Button, Field, Input, Select } from '@trust-drive/web-kit/ui';
import { api } from '@trust-drive/web-kit/api';
import { useSession } from '@trust-drive/web-kit/session';
import { CallLink } from '@/components/call-link';
import { LanguageButton } from '@/components/language-button';
import { Wordmark } from '@/components/wordmark';
import { useLang } from '@/i18n';
import { named, placeName } from '@trust-drive/partners-kit/format';

interface City {
  slug: string;
  name: string;
  state: string;
}

const REMEMBER_KEY = 'td_partner_phone';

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
    <div className="min-h-dvh bg-brand-900 text-white">
      <div className="relative overflow-hidden">
        {/* Decorative shapes */}
        <div aria-hidden className="pointer-events-none absolute -left-24 top-40 h-[420px] w-[420px] rotate-12 rounded-[64px] bg-brand-700/60" />
        <div aria-hidden className="pointer-events-none absolute left-1/3 -top-24 h-[360px] w-[260px] -rotate-[24deg] rounded-[48px] bg-brand-600/40" />

        <header className="relative mx-auto flex max-w-6xl items-center justify-between gap-3 px-4 py-4 sm:px-6 sm:py-6">
          <Wordmark large />
          <LanguageButton className="border-white/80 px-4 hover:bg-white/10" />
        </header>

        <main className="relative mx-auto grid max-w-6xl gap-8 px-4 pb-10 pt-2 sm:px-6 md:grid-cols-2 md:items-center md:pt-12">
          <section>
            <h1 className="text-4xl font-extrabold md:text-6xl">{t.join.hello}</h1>
            <p className="mt-4 text-lg text-brand-100">{t.join.lead}</p>
            <ul className="mt-8 space-y-3 text-brand-50">
              {[t.join.points.auctions, t.join.points.report, t.join.points.phone, t.join.points.trial(DEALER_TRIAL_POLICY.hours)].map((point) => (
                <li key={point} className="flex items-start gap-3">
                  <span aria-hidden className="mt-1 grid h-5 w-5 shrink-0 place-items-center rounded-full bg-brand-500 text-xs font-bold">
                    ✓
                  </span>
                  {point}
                </li>
              ))}
            </ul>
          </section>

          <section className="rounded-2xl bg-white p-5 text-ink shadow-2xl sm:p-6 md:p-10">
            {done ? (
              <Done view={done} appUrl={appUrl} />
            ) : (
              <div className="space-y-5">
                <div role="tablist" aria-label={t.join.choose} className="grid grid-cols-2 rounded-xl bg-canvas p-1">
                  {(['signin', 'signup'] as const).map((name) => (
                    <button
                      key={name}
                      role="tab"
                      type="button"
                      aria-selected={tab === name}
                      onClick={() => switchTab(name)}
                      className={`min-h-11 rounded-lg px-2 text-sm font-semibold ${tab === name ? 'bg-white text-brand-900 shadow' : 'text-muted'}`}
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
                    <h2 className="text-center text-2xl font-bold text-brand-900">{t.join.codeTitle}</h2>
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
                      <h2 className="text-center text-2xl font-bold text-brand-900">{t.join.back}</h2>
                      <p className="text-center text-muted">{t.join.signedInAs(me.phone_masked)}</p>
                      {error && <Alert>{error}</Alert>}
                      <Button className="w-full" disabled={busy} onClick={() => void continueSignedIn()}>
                        {busy ? t.join.wait : t.join.continueAs(me.phone_masked)}
                      </Button>
                      <button type="button" className="min-h-11 w-full text-sm text-brand-700 underline" onClick={() => void useAnotherNumber()}>
                        {t.join.otherNumber}
                      </button>
                    </div>
                  ) : (
                    <form onSubmit={requestOtp} className="space-y-4">
                      <h2 className="text-center text-2xl font-bold text-brand-900">{t.join.signInTitle}</h2>
                      {phoneField}
                      {error && <Alert>{error}</Alert>}
                      <Button type="submit" className="w-full" disabled={busy || !phoneOk}>
                        {busy ? t.join.wait : t.join.sendCode}
                      </Button>
                    </form>
                  )
                ) : (
                  <form onSubmit={requestOtp} className="space-y-4">
                    <h2 className="text-center text-2xl font-bold text-brand-900">{t.join.signUpTitle}</h2>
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
            <div className="mt-4 flex justify-center">
              <CallLink />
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
