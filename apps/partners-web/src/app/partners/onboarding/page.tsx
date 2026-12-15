'use client';

import type { DealerAgreementView, DealerOnboardingView, OnboardingStep } from '@trust-drive/contracts';
import { formatINR } from '@trust-drive/domain';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Alert, Button, Field, Input, Spinner } from '@trust-drive/web-kit/ui';
import { api, errorMessage } from '@trust-drive/web-kit/api';
import { useSession } from '@trust-drive/web-kit/session';
import { uploadFile } from '@trust-drive/web-kit/upload';

const TITLES: Record<OnboardingStep, string> = {
  business: 'Business information',
  photos: 'Owner & dealership photo',
  kyc: 'Personal documents',
  deposit: 'Security deposit',
  documents: 'Business documents',
};

interface City {
  slug: string;
  name: string;
  state: string;
}

/**
 * Dealer onboarding on the web: the same five steps, agreement and Aadhaar eSign as the Trust Drive
 * Partners app, for dealers who finish on a laptop or phone browser (the app is not published yet).
 */
export default function PartnerOnboardingPage() {
  const router = useRouter();
  const { me, loading } = useSession();
  const [view, setView] = useState<DealerOnboardingView | null | undefined>(undefined);
  const [mode, setMode] = useState<'steps' | 'sign'>('steps');
  const [open, setOpen] = useState<OnboardingStep | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const v = (await api<{ data: DealerOnboardingView | null }>('/dealer/onboarding')).data;
      setView(v);
      if (v) setOpen((o) => o ?? v.steps.find((s) => !s.done)?.step ?? null);
    } catch (e) {
      setError(errorMessage(e));
      setView(null);
    }
  }, []);
  useEffect(() => {
    if (!loading && !me) router.replace('/login?next=/partners/onboarding');
    if (me) void load();
  }, [loading, me, router, load]);

  function saved(v: DealerOnboardingView) {
    setView(v);
    setOpen(v.steps.find((s) => !s.done)?.step ?? null);
  }

  async function startTrial() {
    try {
      setView((await api<{ data: DealerOnboardingView }>('/dealer/onboarding/trial', { method: 'POST' })).data);
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  return (
    <div className="min-h-dvh bg-canvas">
      <header className="bg-brand-900 text-white">
        <div className="mx-auto flex max-w-3xl items-center justify-between px-4 py-4">
          <Link href="/" className="leading-none" aria-label="Trust Drive Partners">
            <span className="block text-sm font-extrabold tracking-wide">
              TRUST <span className="text-brand-200">DRIVE</span>
            </span>
            <span className="block text-2xl font-bold">Partners</span>
          </Link>
          {view && <TrialLink view={view} onStart={startTrial} />}
        </div>
      </header>

      <main className="mx-auto max-w-3xl space-y-4 px-4 py-6">
        {error && <Alert>{error}</Alert>}
        {loading || view === undefined ? (
          <Spinner />
        ) : me?.is_staff ? (
          <Alert kind="info">You are signed in with a staff account. Sign out and sign in with the dealer&apos;s mobile number.</Alert>
        ) : view === null ? (
          <Alert kind="info">
            No partner registration for this number yet.{' '}
            <Link href="/" className="font-semibold underline">
              Register first
            </Link>
            .
          </Alert>
        ) : mode === 'sign' ? (
          <AgreementStep
            onCancel={() => setMode('steps')}
            onSigned={(v) => {
              setView(v);
              setMode('steps');
            }}
          />
        ) : view.status !== 'onboarding' ? (
          <AllDone view={view} onStartTrial={startTrial} onSaved={setView} />
        ) : (
          <>
            <h1 className="text-2xl font-bold">Hi {view.first_name}, let&apos;s get you started</h1>
            <p className="text-sm text-muted">Complete these steps to start buying cars at Trust Drive auctions.</p>
            {view.steps.map((s, i) => (
              <Section key={s.step} index={i + 1} title={TITLES[s.step]} done={s.done} deferred={s.deferred} open={open === s.step} onToggle={() => setOpen(open === s.step ? null : s.step)}>
                {s.step === 'business' && <BusinessStep view={view} onSaved={saved} />}
                {s.step === 'photos' && <PhotosStep onSaved={saved} />}
                {s.step === 'kyc' && <KycStep onSaved={saved} />}
                {s.step === 'deposit' && <DepositStep view={view} onSaved={saved} />}
                {s.step === 'documents' && <DocumentsStep onSaved={saved} />}
              </Section>
            ))}
            {view.steps.every((s) => s.done) && (
              <div className="space-y-3">
                <Alert kind="success">All steps done. Last step: read and sign the dealer agreement with Aadhaar eSign (keep your Aadhaar-linked mobile handy for the OTP).</Alert>
                <Button className="w-full" onClick={() => setMode('sign')}>
                  Review & sign the agreement
                </Button>
              </div>
            )}
          </>
        )}
      </main>
    </div>
  );
}

function hoursLeft(view: DealerOnboardingView) {
  return view.trial.ends_at ? Math.max(0, Math.ceil((new Date(view.trial.ends_at).getTime() - Date.now()) / 3_600_000)) : 0;
}

function TrialLink({ view, onStart }: { view: DealerOnboardingView; onStart: () => void }) {
  if (view.status === 'active' || view.trial.active)
    return (
      <Link href="/auctions" className="rounded-xl border-2 border-white/80 px-3 py-2 text-sm font-semibold hover:bg-white/10">
        {view.status === 'active' ? 'Go to auctions →' : `Free trial: ${hoursLeft(view)}h left · Auctions →`}
      </Link>
    );
  if (view.trial.available)
    return (
      <button type="button" onClick={onStart} className="rounded-xl border-2 border-white/80 px-3 py-2 text-sm font-semibold hover:bg-white/10">
        Explore via free trial →
      </button>
    );
  return null;
}

function Section({ index, title, done, deferred, open, onToggle, children }: { index: number; title: string; done: boolean; deferred?: boolean; open: boolean; onToggle: () => void; children: ReactNode }) {
  return (
    <section className="rounded-2xl border border-line bg-white">
      <button type="button" aria-expanded={open} onClick={onToggle} className="flex w-full items-center gap-3 px-4 py-4 text-left">
        {done ? <span className="font-black text-brand-500">✓✓</span> : <span className="text-sm font-bold text-muted">{index}/5</span>}
        <span className="flex-1 text-lg font-bold">{title}</span>
        {deferred && <span className="text-xs font-bold text-amber-700">PAY LATER</span>}
        <span aria-hidden>{open ? '▴' : '▾'}</span>
      </button>
      {open && <div className="space-y-4 border-t border-line px-4 py-4">{children}</div>}
    </section>
  );
}

function useSave(onSaved: (v: DealerOnboardingView) => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function save(path: string, json?: unknown) {
    setBusy(true);
    setError(null);
    try {
      onSaved((await api<{ data: DealerOnboardingView }>(path, { method: 'POST', json })).data);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  return { busy, error, save };
}

// ---------------------------------------------------------------- file slot
interface Uploaded {
  mediaId: string;
  preview: string | null;
  name: string;
}

function FileSlot({ label, value, onChange, accept = 'image/*', capture, optional = false }: { label: string; value: Uploaded | null; onChange: (v: Uploaded | null) => void; accept?: string; capture?: 'user' | 'environment'; optional?: boolean }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function pick(file: File | undefined) {
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      const mediaId = await uploadFile(file, 'dealer_document');
      onChange({ mediaId, preview: file.type.startsWith('image/') ? URL.createObjectURL(file) : null, name: file.name });
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="space-y-1">
      <p className="text-sm text-muted">
        {label}
        {!optional && <span className="text-red-700">*</span>}
      </p>
      <label className="relative flex h-32 cursor-pointer flex-col items-center justify-center overflow-hidden rounded-2xl bg-brand-50 text-center text-sm font-semibold text-brand-700 hover:bg-brand-100">
        <input type="file" className="sr-only" accept={accept} capture={capture} disabled={busy} onChange={(e) => void pick(e.target.files?.[0])} />
        {busy ? (
          'Uploading…'
        ) : value ? (
          value.preview ? (
            // eslint-disable-next-line @next/next/no-img-element -- local preview of the dealer's own file
            <img src={value.preview} alt={label} className="h-full w-full object-cover" />
          ) : (
            <span className="px-2">📄 {value.name}</span>
          )
        ) : (
          <>
            <span aria-hidden className="text-xl">⬆</span>
            Upload {label}
          </>
        )}
        {value && !busy && <span className="absolute right-2 top-2 rounded-full bg-ink px-2 py-0.5 text-xs text-white">Change</span>}
      </label>
      {error && <p className="text-xs text-red-700">{error}</p>}
    </div>
  );
}

// ---------------------------------------------------------------- 1. business information
function BusinessStep({ view, onSaved }: { view: DealerOnboardingView; onSaved: (v: DealerOnboardingView) => void }) {
  const [cities, setCities] = useState<City[]>([]);
  const [name, setName] = useState(view.business?.business_name ?? '');
  const [gstin, setGstin] = useState(view.business?.gstin ?? '');
  const [address, setAddress] = useState('');
  const [pin, setPin] = useState('');
  const [ops, setOps] = useState<string[]>(view.business?.operating_city_slugs ?? []);
  const { busy, error, save } = useSave(onSaved);
  useEffect(() => {
    void api<{ data: City[] }>('/public/cities').then((r) => {
      setCities(r.data);
      setOps((o) => (o.length ? o : r.data.filter((c) => c.name === view.city).map((c) => c.slug)));
    });
  }, [view.city]);
  const gstOk = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][0-9A-Z]Z[0-9A-Z]$/.test(gstin.trim());
  const ok = name.trim().length >= 3 && gstOk && address.trim().length >= 10 && /^[1-9][0-9]{5}$/.test(pin) && ops.length > 0;
  return (
    <>
      <Field label="Business name">
        <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="As on your GST certificate" />
      </Field>
      <Field label="GSTIN" error={gstin && !gstOk ? 'Enter a valid 15-character GSTIN' : null}>
        <Input value={gstin} onChange={(e) => setGstin(e.target.value.toUpperCase())} maxLength={15} placeholder="29ABCDE1234F1Z5" />
      </Field>
      <Field label="Business address">
        <textarea className="min-h-20 w-full rounded-xl border border-line px-3 py-2" value={address} onChange={(e) => setAddress(e.target.value)} placeholder="Shop number, street, area" />
      </Field>
      <Field label="PIN code">
        <Input inputMode="numeric" value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 6))} placeholder="560001" />
      </Field>
      <Field label="Cities you buy in">
        <div className="flex flex-wrap gap-2">
          {cities.map((c) => {
            const on = ops.includes(c.slug);
            return (
              <button
                key={c.slug}
                type="button"
                aria-pressed={on}
                onClick={() => setOps(on ? ops.filter((s) => s !== c.slug) : [...ops, c.slug])}
                className={`rounded-full border px-3 py-1.5 text-sm ${on ? 'border-brand-500 bg-brand-50 font-semibold text-brand-700' : 'border-line bg-white'}`}
              >
                {c.name}
              </button>
            );
          })}
        </div>
      </Field>
      {error && <Alert>{error}</Alert>}
      <Button className="w-full" disabled={busy || !ok} onClick={() => save('/dealer/onboarding/business', { business_name: name.trim(), gstin: gstin.trim(), address: address.trim(), pincode: pin, operating_city_slugs: ops })}>
        {busy ? 'Saving…' : 'Next'}
      </Button>
    </>
  );
}

// ---------------------------------------------------------------- 2. selfie + shop photo with location
function PhotosStep({ onSaved }: { onSaved: (v: DealerOnboardingView) => void }) {
  const [selfie, setSelfie] = useState<Uploaded | null>(null);
  const [shop, setShop] = useState<Uploaded | null>(null);
  const [where, setWhere] = useState<{ lat: number; lng: number; accuracy_m?: number } | null>(null);
  const [locError, setLocError] = useState<string | null>(null);
  const { busy, error, save } = useSave(onSaved);

  function locate() {
    setLocError(null);
    if (!navigator.geolocation) return setLocError('This browser cannot share its location.');
    navigator.geolocation.getCurrentPosition(
      (p) => setWhere({ lat: p.coords.latitude, lng: p.coords.longitude, accuracy_m: p.coords.accuracy }),
      () => setLocError('We could not get your location. Allow location access and try again, or continue without it (our team may call to confirm your shop address).'),
      { enableHighAccuracy: true, timeout: 15_000 },
    );
  }

  return (
    <>
      <p className="text-sm text-muted">Take a selfie of the owner and a photo of the front of your shop, at the shop. We record where you are when you add the shop photo.</p>
      <div className="grid grid-cols-2 gap-3">
        <FileSlot label="Owner's selfie" value={selfie} onChange={setSelfie} capture="user" />
        <FileSlot
          label="Place of business"
          value={shop}
          onChange={(v) => {
            setShop(v);
            if (v) locate();
          }}
          capture="environment"
        />
      </div>
      {where && <p className="text-sm text-muted">📍 Location recorded (±{Math.round(where.accuracy_m ?? 0)} m)</p>}
      {locError && (
        <div className="space-y-2">
          <Alert kind="info">{locError}</Alert>
          <Button variant="secondary" onClick={locate}>
            Try location again
          </Button>
        </div>
      )}
      {error && <Alert>{error}</Alert>}
      <Button className="w-full" disabled={busy || !selfie || !shop || (!where && !locError)} onClick={() => save('/dealer/onboarding/photos', { owner_selfie_media_id: selfie!.mediaId, shop_photo_media_id: shop!.mediaId, ...(where ?? {}) })}>
        {busy ? 'Saving…' : 'Next'}
      </Button>
    </>
  );
}

// ---------------------------------------------------------------- 3. Aadhaar + PAN
function KycStep({ onSaved }: { onSaved: (v: DealerOnboardingView) => void }) {
  const [front, setFront] = useState<Uploaded | null>(null);
  const [back, setBack] = useState<Uploaded | null>(null);
  const [pan, setPan] = useState<Uploaded | null>(null);
  const [panNo, setPanNo] = useState('');
  const { busy, error, save } = useSave(onSaved);
  const panOk = /^[A-Z]{5}[0-9]{4}[A-Z]$/.test(panNo);
  const docs = 'image/*,application/pdf';
  return (
    <>
      <p className="text-sm text-muted">Keep your Aadhaar-registered mobile number handy for signing the agreement.</p>
      <div className="grid grid-cols-2 gap-3">
        <FileSlot label="Aadhaar front" value={front} onChange={setFront} accept={docs} />
        <FileSlot label="Aadhaar back" value={back} onChange={setBack} accept={docs} />
        <FileSlot label="PAN card" value={pan} onChange={setPan} accept={docs} />
      </div>
      <Field label="PAN number" error={panNo && !panOk ? 'Enter a valid 10-character PAN' : null}>
        <Input value={panNo} onChange={(e) => setPanNo(e.target.value.toUpperCase())} maxLength={10} placeholder="ABCDE1234F" />
      </Field>
      {error && <Alert>{error}</Alert>}
      <Button className="w-full" disabled={busy || !front || !back || !pan || !panOk} onClick={() => save('/dealer/onboarding/kyc', { aadhaar_front_media_id: front!.mediaId, aadhaar_back_media_id: back!.mediaId, pan_media_id: pan!.mediaId, pan: panNo })}>
        {busy ? 'Saving…' : 'Next'}
      </Button>
    </>
  );
}

// ---------------------------------------------------------------- 4. deposit
function DepositStep({ view, onSaved }: { view: DealerOnboardingView; onSaved: (v: DealerOnboardingView) => void }) {
  const due = Math.max(0, view.deposit.required_paise - view.deposit.held_paise);
  const { busy, error, save } = useSave(onSaved);
  const [paying, setPaying] = useState(false);
  const [payError, setPayError] = useState<string | null>(null);

  async function pay() {
    setPaying(true);
    setPayError(null);
    try {
      const order = await api<{ data: { topup_id: string; provider: string } }>('/dealer/wallet/top-up', { method: 'POST', json: { amount_paise: due }, idempotencyKey: crypto.randomUUID() });
      if (order.data.provider !== 'simulated') {
        setPayError('Online payment is not switched on yet. Pay the deposit by bank transfer; our finance team records it and your wallet updates.');
        return;
      }
      // Development: the simulated gateway captures the payment straight away.
      await api(`/dealer/wallet/top-up/${order.data.topup_id}/simulate`, { method: 'POST' });
      onSaved((await api<{ data: DealerOnboardingView }>('/dealer/onboarding')).data);
    } catch (e) {
      setPayError(errorMessage(e));
    } finally {
      setPaying(false);
    }
  }

  if (view.deposit.paid) return <Alert kind="success">Deposit of {formatINR(view.deposit.held_paise)} received. It is in your wallet for bidding.</Alert>;
  return (
    <>
      <div className="text-center">
        <p className="text-4xl font-extrabold">{formatINR(due)}</p>
        <p>Fully refundable</p>
      </div>
      <p>
        Please deposit a <strong>fully refundable amount</strong> of {formatINR(due)} to start bidding after your free trial. It is <strong>added to your wallet</strong> and sets your buying limit.
      </p>
      {(error || payError) && <Alert>{error ?? payError}</Alert>}
      <Button className="w-full" disabled={paying || busy || due <= 0} onClick={() => void pay()}>
        {paying ? 'Opening payment…' : 'Pay via UPI'}
      </Button>
      <Button className="w-full" variant="secondary" disabled={busy || paying} onClick={() => save('/dealer/onboarding/deposit/later')}>
        {busy ? 'Saving…' : "I'll pay later"}
      </Button>
    </>
  );
}

// ---------------------------------------------------------------- 5. business documents
function DocumentsStep({ onSaved }: { onSaved: (v: DealerOnboardingView) => void }) {
  const [gst, setGst] = useState<Uploaded | null>(null);
  const [cheque, setCheque] = useState<Uploaded | null>(null);
  const [licence, setLicence] = useState<Uploaded | null>(null);
  const { busy, error, save } = useSave(onSaved);
  const docs = 'image/*,application/pdf';
  return (
    <>
      <div className="grid grid-cols-2 gap-3">
        <FileSlot label="GST certificate" value={gst} onChange={setGst} accept={docs} />
        <FileSlot label="Cancelled cheque" value={cheque} onChange={setCheque} accept={docs} />
        <FileSlot label="Trade licence (optional)" value={licence} onChange={setLicence} accept={docs} optional />
      </div>
      {error && <Alert>{error}</Alert>}
      <Button
        className="w-full"
        disabled={busy || !gst || !cheque}
        onClick={() => save('/dealer/onboarding/documents', { gstin_certificate_media_id: gst!.mediaId, cancelled_cheque_media_id: cheque!.mediaId, ...(licence ? { trade_licence_media_id: licence.mediaId } : {}) })}
      >
        {busy ? 'Saving…' : 'Next'}
      </Button>
    </>
  );
}

// ---------------------------------------------------------------- agreement + Aadhaar eSign
function AgreementStep({ onCancel, onSigned }: { onCancel: () => void; onSigned: (v: DealerOnboardingView) => void }) {
  const [doc, setDoc] = useState<DealerAgreementView | null>(null);
  const [stage, setStage] = useState<'read' | 'aadhaar' | 'otp'>('read');
  const [aadhaar, setAadhaar] = useState('');
  const [consent, setConsent] = useState(false);
  const [request, setRequest] = useState<{ request_id: string; aadhaar_last4: string; dev_otp?: string } | null>(null);
  const [otp, setOtp] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void api<{ data: DealerAgreementView }>('/dealer/onboarding/agreement')
      .then((r) => setDoc(r.data))
      .catch((e) => setError(errorMessage(e)));
  }, []);

  async function sendOtp() {
    setBusy(true);
    setError(null);
    try {
      setRequest((await api<{ data: { request_id: string; aadhaar_last4: string; dev_otp?: string } }>('/dealer/onboarding/esign', { method: 'POST', json: { aadhaar_or_vid: aadhaar, consent: true } })).data);
      setOtp('');
      setStage('otp');
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  async function verify() {
    if (!request) return;
    setBusy(true);
    setError(null);
    try {
      const v = (await api<{ data: DealerOnboardingView }>('/dealer/onboarding/esign/verify', { method: 'POST', json: { request_id: request.request_id, otp } })).data;
      setAadhaar('');
      onSigned(v);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="overflow-hidden rounded-2xl border border-line bg-white">
      <div className="flex items-center justify-between border-b border-line px-4 py-3">
        <h1 className="text-lg font-bold">✍ Onboarding document</h1>
        <button type="button" aria-label="Close" onClick={onCancel} className="text-xl">
          ✕
        </button>
      </div>
      <p className="bg-ink px-4 py-3 text-center text-white">{stage === 'read' ? 'Step 1: Please review and sign the document.' : 'Step 2: Complete your signing.'}</p>
      <div className="space-y-4 p-4">
        {error && <Alert>{error}</Alert>}
        {stage === 'read' ? (
          !doc ? (
            !error && <Spinner />
          ) : (
            <>
              <article className="max-h-[60vh] space-y-3 overflow-y-auto rounded-xl border border-line p-4 text-sm leading-relaxed">
                <h2 className="text-center text-base font-bold underline">{doc.title}</h2>
                <p className="text-center text-xs text-muted">Version {doc.version}</p>
                {doc.sections.map((s) => (
                  <section key={s.heading} className="space-y-1">
                    <h3 className="font-bold">{s.heading}</h3>
                    {s.body.map((p, i) => (
                      <p key={i}>{p}</p>
                    ))}
                  </section>
                ))}
                <div className="inline-block rounded-lg border border-dashed border-muted px-3 py-2">
                  <p className="font-bold">Signature</p>
                  <p className="text-muted">{doc.party.dealer_name}</p>
                </div>
              </article>
              <Button className="w-full" onClick={() => setStage('aadhaar')}>
                Sign with Aadhaar verification
              </Button>
            </>
          )
        ) : (
          <div className="mx-auto max-w-md space-y-4">
            <p className="text-center font-semibold">Aadhaar eSign</p>
            <p className="text-center text-sm text-muted">Trust Drive has requested you to digitally sign the dealer agreement.</p>
            {stage === 'aadhaar' ? (
              <>
                <label className="flex items-start gap-3 text-sm">
                  <input type="checkbox" className="mt-1 h-4 w-4" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
                  <span>I authorise the eSign provider to use my Aadhaar / Virtual ID to authenticate me with UIDAI by OTP, only to electronically sign this agreement. Trust Drive does not store my Aadhaar number.</span>
                </label>
                <Field label="VID / Aadhaar">
                  <Input type="password" inputMode="numeric" autoComplete="off" value={aadhaar} onChange={(e) => setAadhaar(e.target.value.replace(/\D/g, '').slice(0, 16))} placeholder="Enter VID / Aadhaar" />
                </Field>
                <div className="grid grid-cols-2 gap-3">
                  <Button disabled={busy || !consent || !/^([0-9]{12}|[0-9]{16})$/.test(aadhaar)} onClick={() => void sendOtp()}>
                    {busy ? 'Sending…' : 'Send OTP'}
                  </Button>
                  <Button variant="secondary" onClick={() => setStage('read')}>
                    Cancel
                  </Button>
                </div>
              </>
            ) : (
              <>
                <p>Enter the OTP sent to the mobile number linked to Aadhaar XXXX XXXX {request?.aadhaar_last4}.</p>
                <Field label="Enter OTP">
                  <Input inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={otp} onChange={(e) => setOtp(e.target.value.replace(/\D/g, ''))} />
                </Field>
                {request?.dev_otp && (
                  <Alert kind="info">
                    Development mode: the eSign OTP is <strong>{request.dev_otp}</strong>
                  </Alert>
                )}
                <div className="grid grid-cols-2 gap-3">
                  <Button disabled={busy || otp.length !== 6} onClick={() => void verify()}>
                    {busy ? 'Verifying…' : 'Verify OTP'}
                  </Button>
                  <Button variant="secondary" disabled={busy} onClick={() => setStage('aadhaar')}>
                    Resend OTP
                  </Button>
                </div>
              </>
            )}
            <p className="text-center text-xs text-muted">Please don&apos;t refresh or go back while signing.</p>
          </div>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- all done
function AllDone({ view, onStartTrial, onSaved }: { view: DealerOnboardingView; onStartTrial: () => void; onSaved: (v: DealerOnboardingView) => void }) {
  const [paying, setPaying] = useState(false);
  if (paying)
    return (
      <section className="space-y-4 rounded-2xl border border-line bg-white p-4">
        <h2 className="text-lg font-bold">Security deposit</h2>
        <DepositStep
          view={view}
          onSaved={(v) => {
            onSaved(v);
            setPaying(false);
          }}
        />
        <Button variant="secondary" onClick={() => setPaying(false)}>
          Back
        </Button>
      </section>
    );
  const active = view.status === 'active';
  return (
    <div className="space-y-6 py-6 text-center">
      <div aria-hidden className="mx-auto grid h-24 w-24 place-items-center rounded-full border-4 border-brand-500 bg-brand-50 text-5xl font-black text-brand-700">
        ✓
      </div>
      <h1 className="text-3xl font-extrabold">{active ? 'You are a Trust Drive Partner!' : 'All done!'}</h1>
      <p className="text-muted">
        {active ? 'Your account is active.' : view.status === 'rejected' ? 'Your application was not approved. Contact Trust Drive partner support.' : 'Your documents and agreement are with our team. We usually verify them within one working day.'}
      </p>
      <div className="grid gap-3 sm:grid-cols-2">
        {(active || view.trial.active) && (
          <Link href="/auctions" className="rounded-2xl bg-brand-500 p-5 text-left text-white hover:bg-brand-600">
            <span className="block text-xl font-bold">Go to auctions →</span>
            <span className="text-sm text-brand-100">{active ? 'Live and upcoming' : `${hoursLeft(view)} hours of free trial left`}</span>
          </Link>
        )}
        {view.trial.available && (
          <button type="button" onClick={onStartTrial} className="rounded-2xl bg-brand-500 p-5 text-left text-white hover:bg-brand-600">
            <span className="block text-xl font-bold">Explore via free trial →</span>
            <span className="text-sm text-brand-100">Available for {view.trial.hours} hours</span>
          </button>
        )}
        {!view.deposit.paid && (
          <button type="button" onClick={() => setPaying(true)} className="rounded-2xl bg-brand-900 p-5 text-left text-white hover:bg-brand-700">
            <span className="block text-xl font-bold">Pay {formatINR(view.deposit.required_paise - view.deposit.held_paise)} security →</span>
            <span className="text-sm text-brand-100">Fully refundable</span>
          </button>
        )}
      </div>
    </div>
  );
}
