'use client';

import type { DealerOnboardingView, OtpRequestResult } from '@trust-drive/contracts';
import { formatINR } from '@trust-drive/domain';
import QRCode from 'qrcode';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Alert, Button, Field, Input, Select } from '@trust-drive/web-kit/ui';
import { api, errorMessage } from '@trust-drive/web-kit/api';
import { useSession } from '@trust-drive/web-kit/session';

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

  function switchTab(t: 'signin' | 'signup') {
    setTab(t);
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
        setError('This number is not registered as a partner yet. Sign up below.');
        setTab('signup');
        return;
      }
      router.push(partnerHome(v));
    } catch (err) {
      setError(errorMessage(err));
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
      setError(errorMessage(err));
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
      if (who?.is_staff) throw new Error('This is a staff account. Staff sign in at the main Trust Drive sign-in page.');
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
        setError('This number is not registered as a partner yet. Add your details to sign up.');
        return;
      }
      router.push(partnerHome(v));
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  const phoneField = (
    <>
      <Field label="Mobile number">
        <Input inputMode="tel" autoComplete="tel-national" placeholder="Enter your mobile number" value={phone} onChange={(e) => setPhone(e.target.value)} required />
      </Field>
      <label className="flex items-center gap-2 text-sm text-muted">
        <input type="checkbox" className="h-4 w-4" checked={keep} onChange={(e) => setKeep(e.target.checked)} />
        Remember my number on this device
      </label>
    </>
  );

  return (
    <div className="min-h-dvh bg-brand-900 text-white">
      <div className="relative overflow-hidden">
        {/* Decorative shapes */}
        <div aria-hidden className="pointer-events-none absolute -left-24 top-40 h-[420px] w-[420px] rotate-12 rounded-[64px] bg-brand-700/60" />
        <div aria-hidden className="pointer-events-none absolute left-1/3 -top-24 h-[360px] w-[260px] -rotate-[24deg] rounded-[48px] bg-brand-600/40" />

        <header className="relative mx-auto flex max-w-6xl items-center justify-between px-6 py-6">
          <Link href="/" className="leading-none" aria-label="Trust Drive home">
            <span className="block text-lg font-extrabold tracking-wide">
              TRUST <span className="text-brand-200">DRIVE</span>
            </span>
            <span className="block text-3xl font-bold tracking-tight">Partners</span>
          </Link>
          {!done && (
            <button type="button" onClick={() => switchTab(tab === 'signin' ? 'signup' : 'signin')} className="rounded-xl border-2 border-white/80 px-4 py-2 text-sm font-semibold hover:bg-white/10">
              {tab === 'signin' ? 'New partner? Sign up' : 'Already a partner? Sign in'}
            </button>
          )}
        </header>

        <main className="relative mx-auto grid max-w-6xl gap-10 px-6 pb-16 pt-4 md:grid-cols-2 md:items-center md:pt-12">
          <section>
            <h1 className="text-4xl font-extrabold md:text-6xl">Hello, Partner</h1>
            <p className="mt-4 text-lg text-brand-100">Drive your business ahead with inspected, trusted cars.</p>
            <ul className="mt-8 space-y-3 text-brand-50">
              {[
                'Live auctions of inspected cars, every day',
                'Full inspection report and photos for every car',
                'Bid from your phone with the Trust Drive Partners app',
                '48-hour free trial while you complete onboarding',
              ].map((t) => (
                <li key={t} className="flex items-start gap-3">
                  <span aria-hidden className="mt-1 grid h-5 w-5 shrink-0 place-items-center rounded-full bg-brand-500 text-xs font-bold">
                    ✓
                  </span>
                  {t}
                </li>
              ))}
            </ul>
          </section>

          <section className="rounded-2xl bg-white p-6 text-ink shadow-2xl md:p-10">
            {done ? (
              <Done view={done} appUrl={appUrl} />
            ) : (
              <div className="space-y-5">
                <div role="tablist" aria-label="Sign in or sign up" className="grid grid-cols-2 rounded-xl bg-canvas p-1">
                  {(['signin', 'signup'] as const).map((t) => (
                    <button
                      key={t}
                      role="tab"
                      type="button"
                      aria-selected={tab === t}
                      onClick={() => switchTab(t)}
                      className={`rounded-lg py-2.5 text-sm font-semibold ${tab === t ? 'bg-white text-brand-900 shadow' : 'text-muted'}`}
                    >
                      {t === 'signin' ? 'Sign in' : 'Sign up'}
                    </button>
                  ))}
                </div>

                {loading ? null : me?.is_staff ? (
                  <Alert kind="info">You are signed in with a staff account. Partners sign in with their own mobile number: sign out first.</Alert>
                ) : challenge ? (
                  <form onSubmit={verify} className="space-y-4">
                    <h2 className="text-center text-2xl font-bold text-brand-900">Verify your mobile number</h2>
                    <Field label="Enter the 6-digit code" hint={`Sent to ${phone}`}>
                      <Input inputMode="numeric" autoComplete="one-time-code" pattern="\d{6}" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} required autoFocus />
                    </Field>
                    {challenge.dev_code && (
                      <Alert kind="info">
                        Development mode: your code is <strong>{challenge.dev_code}</strong>
                      </Alert>
                    )}
                    {error && <Alert>{error}</Alert>}
                    <Button type="submit" className="w-full" disabled={busy || code.length !== 6}>
                      {busy ? 'Verifying…' : tab === 'signin' ? 'Verify and sign in' : 'Verify and join'}
                    </Button>
                    <button type="button" className="w-full text-sm text-brand-700 underline" onClick={() => setChallenge(null)}>
                      {tab === 'signin' ? 'Change number' : 'Change details'}
                    </button>
                  </form>
                ) : tab === 'signin' ? (
                  me ? (
                    <div className="space-y-4">
                      <h2 className="text-center text-2xl font-bold text-brand-900">Welcome back</h2>
                      <p className="text-center text-muted">You are signed in on this device as {me.phone_masked}.</p>
                      {error && <Alert>{error}</Alert>}
                      <Button className="w-full" disabled={busy} onClick={() => void continueSignedIn()}>
                        {busy ? 'Please wait…' : `Continue as ${me.phone_masked}`}
                      </Button>
                      <button type="button" className="w-full text-sm text-brand-700 underline" onClick={() => void useAnotherNumber()}>
                        Use another number
                      </button>
                    </div>
                  ) : (
                    <form onSubmit={requestOtp} className="space-y-4">
                      <h2 className="text-center text-2xl font-bold text-brand-900">Sign in to your partner account</h2>
                      {phoneField}
                      {error && <Alert>{error}</Alert>}
                      <Button type="submit" className="w-full" disabled={busy || !phoneOk}>
                        {busy ? 'Please wait…' : 'Get OTP'}
                      </Button>
                    </form>
                  )
                ) : (
                  <form onSubmit={requestOtp} className="space-y-4">
                    <h2 className="text-center text-2xl font-bold text-brand-900">Enter your details to join our network</h2>
                    {phoneField}
                    <div className="grid grid-cols-2 gap-3">
                      <Field label="First name">
                        <Input autoComplete="given-name" placeholder="First name" value={first} onChange={(e) => setFirst(e.target.value)} required />
                      </Field>
                      <Field label="Last name">
                        <Input autoComplete="family-name" placeholder="Last name" value={last} onChange={(e) => setLast(e.target.value)} required />
                      </Field>
                    </div>
                    <Field label="State">
                      <Select
                        value={state}
                        onChange={(e) => {
                          setState(e.target.value);
                          setCity('');
                        }}
                        required
                      >
                        <option value="">Select your state</option>
                        {states.map((s) => (
                          <option key={s} value={s}>
                            {s}
                          </option>
                        ))}
                      </Select>
                    </Field>
                    <Field label="City">
                      <Select value={city} onChange={(e) => setCity(e.target.value)} disabled={!state} required>
                        <option value="">Select city</option>
                        {stateCities.map((c) => (
                          <option key={c.slug} value={c.slug}>
                            {c.name}
                          </option>
                        ))}
                      </Select>
                    </Field>
                    {error && <Alert>{error}</Alert>}
                    <Button type="submit" className="w-full" disabled={busy || !signupOk}>
                      {busy ? 'Please wait…' : 'Get OTP'}
                    </Button>
                    {!signupOk && (first || last || phone) && (
                      <p className="text-center text-xs text-muted">Fill in {[!phoneOk && 'a 10-digit mobile number', !nameOk.test(first.trim()) && 'your first name', !nameOk.test(last.trim()) && 'your last name', !city && 'your state and city'].filter(Boolean).join(', ')}.</p>
                    )}
                  </form>
                )}
              </div>
            )}
          </section>
        </main>
      </div>
    </div>
  );
}

function Done({ view, appUrl }: { view: DealerOnboardingView; appUrl: string | null }) {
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
        <h2 className="text-lg font-semibold">Verification complete</h2>
        <p className="mt-2 text-muted">
          {submitted
            ? 'Your onboarding is submitted. Our team is checking your documents; this usually takes one working day.'
            : `Thanks, ${view.first_name}. We have received your registration request. Download the Trust Drive Partners app to finish onboarding.`}
        </p>
      </div>
      <Link href="/partners/onboarding" className="block w-full rounded-xl bg-brand-500 px-4 py-3 text-center font-semibold text-white hover:bg-brand-600">
        {submitted ? 'View my status' : 'Continue onboarding on the web →'}
      </Link>
      <hr className="border-line" />
      <h3 className="text-2xl font-bold text-brand-900">Or scan the QR code to get the app</h3>
      {svg ? (
        // The SVG comes from the qrcode library for our own app link.
        <div className="mx-auto w-52" aria-label="QR code for the Trust Drive Partners app" role="img" dangerouslySetInnerHTML={{ __html: svg }} />
      ) : (
        <div className="mx-auto h-52 w-52 animate-pulse rounded-lg bg-canvas" />
      )}
      {appUrl && (
        <a href={appUrl} className="block text-sm font-semibold text-brand-700 underline" target="_blank" rel="noreferrer">
          Or open the app link on your phone
        </a>
      )}
      <p className="text-xs text-muted">Sign in to the app with the same mobile number. In the app you add your business details, photos, KYC, the {formatINR(view.deposit.required_paise)} refundable deposit and documents, then sign the agreement.</p>
    </div>
  );
}
