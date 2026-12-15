'use client';

import type { AgreementMethod, DealerAgreementView, DealerOnboardingView, EsignStartResult, OnboardingStep } from '@trust-drive/contracts';
import { formatINR } from '@trust-drive/domain';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Alert, Button, Field, Input, Spinner } from '@trust-drive/web-kit/ui';
import { api } from '@trust-drive/web-kit/api';
import { payDeposit } from '@/lib/pay';
import { useSession } from '@trust-drive/web-kit/session';
import { uploadFile } from '@trust-drive/web-kit/upload';
import { CallLink } from '@/components/call-link';
import { LanguageButton } from '@/components/language-button';
import { Wordmark } from '@/components/wordmark';
import { useLang } from '@/i18n';
import { placeName } from '@trust-drive/partners-kit/format';
import { cleanGstin, GSTIN_EXAMPLE, gstinOk, PAN_EXAMPLE } from '@trust-drive/partners-kit/apply';
import { currentStep, hoursLeft } from '@trust-drive/partners-kit/onboarding';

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
  const { t, error: say } = useLang();
  const [view, setView] = useState<DealerOnboardingView | null | undefined>(undefined);
  const [mode, setMode] = useState<'steps' | 'sign'>('steps');
  const [open, setOpen] = useState<OnboardingStep | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const v = (await api<{ data: DealerOnboardingView | null }>('/dealer/onboarding')).data;
      setView(v);
      if (v) setOpen((o) => o ?? currentStep(v.steps));
    } catch (e) {
      setError(say(e));
      setView(null);
    }
    // The wording function changes with the language; the page must not reload for that.
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!loading && !me) router.replace('/login?next=/partners/onboarding');
    if (me) void load();
  }, [loading, me, router, load]);

  function saved(v: DealerOnboardingView) {
    setView(v);
    setOpen(currentStep(v.steps));
  }

  async function startTrial() {
    try {
      setView((await api<{ data: DealerOnboardingView }>('/dealer/onboarding/trial', { method: 'POST' })).data);
    } catch (e) {
      setError(say(e));
    }
  }

  return (
    <div className="min-h-dvh bg-canvas">
      <header className="bg-brand-900 text-white">
        <div className="mx-auto flex max-w-3xl items-center justify-between gap-3 px-4 py-4">
          <Wordmark />
          <LanguageButton className="border-white/80 px-4 hover:bg-white/10" />
        </div>
      </header>

      <main className="mx-auto max-w-3xl space-y-4 px-4 py-6">
        {view && view.status === 'onboarding' && <TrialLink view={view} onStart={startTrial} />}
        {error && <Alert>{error}</Alert>}
        {loading || view === undefined ? (
          <Spinner />
        ) : me?.is_staff ? (
          <Alert kind="info">{t.join.staff}</Alert>
        ) : view === null ? (
          <Alert kind="info">
            {t.onboarding.notJoined}{' '}
            <Link href="/" className="font-semibold underline">
              {t.onboarding.joinFirst}
            </Link>
          </Alert>
        ) : mode === 'sign' ? (
          <AgreementStep
            method={view.agreement.method}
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
            <h1 className="text-2xl font-bold">{t.onboarding.title(view.first_name)}</h1>
            <p className="text-sm text-muted">{t.onboarding.lead}</p>
            {view.steps.map((s, i) => (
              <Section key={s.step} index={i + 1} of={view.steps.length} title={t.onboarding.steps[s.step] ?? s.step} done={s.done} deferred={s.deferred} open={open === s.step} onToggle={() => setOpen(open === s.step ? null : s.step)}>
                {s.step === 'business' && <BusinessStep view={view} onSaved={saved} />}
                {s.step === 'photos' && <PhotosStep onSaved={saved} />}
                {s.step === 'kyc' && <KycStep onSaved={saved} />}
                {s.step === 'deposit' && <DepositStep view={view} onSaved={saved} />}
                {s.step === 'documents' && <DocumentsStep onSaved={saved} />}
              </Section>
            ))}
            {view.steps.every((s) => s.done) && (
              <div className="space-y-3">
                <Alert kind="success">{t.onboarding.allDone}</Alert>
                <Button className="w-full" onClick={() => setMode('sign')}>
                  {t.onboarding.read}
                </Button>
              </div>
            )}
          </>
        )}
        <div className="flex justify-center pt-4">
          <CallLink />
        </div>
      </main>
    </div>
  );
}

const trialHours = (view: DealerOnboardingView) => hoursLeft(view.trial.ends_at, Date.now());

function TrialLink({ view, onStart }: { view: DealerOnboardingView; onStart: () => void }) {
  const { t } = useLang();
  const look = 'flex min-h-11 w-full items-center justify-center rounded-xl border border-brand-500 bg-white px-4 text-center text-sm font-semibold text-brand-700 hover:bg-brand-50';
  if (view.trial.active)
    return (
      <Link href="/auctions" className={look}>
        {t.onboarding.trialLeft(trialHours(view))} · {t.onboarding.auctions}
      </Link>
    );
  if (view.trial.available)
    return (
      <button type="button" onClick={onStart} className={look}>
        {t.onboarding.startTrial(view.trial.hours)}
      </button>
    );
  return null;
}

function Section({ index, of, title, done, deferred, open, onToggle, children }: { index: number; of: number; title: string; done: boolean; deferred?: boolean; open: boolean; onToggle: () => void; children: ReactNode }) {
  const { t } = useLang();
  return (
    <section className="rounded-2xl border border-line bg-white">
      <button type="button" aria-expanded={open} onClick={onToggle} className="flex w-full items-center gap-3 px-4 py-4 text-left">
        {done ? <span className="font-black text-brand-500">✓✓</span> : <span className="text-sm font-bold text-muted">{index}/{of}</span>}
        <span className="flex-1 text-lg font-bold">{title}</span>
        {deferred && <span className="text-xs font-bold text-amber-700">{t.onboarding.payLater}</span>}
        <span aria-hidden>{open ? '▴' : '▾'}</span>
      </button>
      {open && <div className="space-y-4 border-t border-line px-4 py-4">{children}</div>}
    </section>
  );
}

function useSave(onSaved: (v: DealerOnboardingView) => void) {
  const { error: say } = useLang();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function save(path: string, json?: unknown) {
    setBusy(true);
    setError(null);
    try {
      onSaved((await api<{ data: DealerOnboardingView }>(path, { method: 'POST', json })).data);
    } catch (e) {
      setError(say(e));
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
  const { t, error: say } = useLang();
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
      setError(say(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="space-y-1">
      <p className="text-sm text-muted">
        {label}
        {optional ? ` (${t.common.optional})` : <span className="text-red-700">*</span>}
      </p>
      <label className="relative flex h-36 cursor-pointer flex-col items-center justify-center overflow-hidden rounded-2xl bg-brand-50 text-center text-sm font-semibold text-brand-700 hover:bg-brand-100">
        <input type="file" className="sr-only" accept={accept} capture={capture} disabled={busy} onChange={(e) => void pick(e.target.files?.[0])} />
        {busy ? (
          t.onboarding.uploading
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
            <span className="px-2">{t.onboarding.uploadFor(label)}</span>
          </>
        )}
        {value && !busy && <span className="absolute right-2 top-2 rounded-full bg-ink px-2 py-0.5 text-xs text-white">{t.onboarding.change}</span>}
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
  const { t } = useLang();
  useEffect(() => {
    void api<{ data: City[] }>('/public/cities').then((r) => {
      setCities(r.data);
      setOps((o) => (o.length ? o : r.data.filter((c) => c.name === view.city).map((c) => c.slug)));
    });
  }, [view.city]);
  const gstOk = gstinOk(gstin);
  const ok = name.trim().length >= 3 && gstOk && address.trim().length >= 10 && /^[1-9][0-9]{5}$/.test(pin) && ops.length > 0;
  return (
    <>
      <Field label={t.onboarding.businessName} hint={t.onboarding.businessHint}>
        <Input value={name} onChange={(e) => setName(e.target.value)} />
      </Field>
      <Field label={t.onboarding.gstin} error={gstin && !gstOk ? t.onboarding.gstinBad(gstin.length) : null}>
        <Input value={gstin} onChange={(e) => setGstin(cleanGstin(e.target.value).slice(0, 15))} placeholder={GSTIN_EXAMPLE} />
      </Field>
      <Field label={t.onboarding.address}>
        <textarea className="min-h-20 w-full rounded-xl border border-line px-3 py-2" value={address} onChange={(e) => setAddress(e.target.value)} placeholder={t.onboarding.addressHint} />
      </Field>
      <Field label={t.onboarding.pin}>
        <Input inputMode="numeric" value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 6))} placeholder="560001" />
      </Field>
      <fieldset className="space-y-1.5">
        <legend className="text-sm font-medium">{t.onboarding.buyCities}</legend>
        <div className="flex flex-wrap gap-2">
          {cities.map((c) => {
            const on = ops.includes(c.slug);
            return (
              <button
                key={c.slug}
                type="button"
                aria-pressed={on}
                onClick={() => setOps(on ? ops.filter((s) => s !== c.slug) : [...ops, c.slug])}
                className={`min-h-11 rounded-full border px-4 text-sm ${on ? 'border-brand-500 bg-brand-50 font-semibold text-brand-700' : 'border-line bg-white'}`}
              >
                {placeName(c.name, t)}
              </button>
            );
          })}
        </div>
      </fieldset>
      {error && <Alert>{error}</Alert>}
      <Button className="w-full" disabled={busy || !ok} onClick={() => save('/dealer/onboarding/business', { business_name: name.trim(), gstin, address: address.trim(), pincode: pin, operating_city_slugs: ops })}>
        {busy ? t.onboarding.saving : t.onboarding.next}
      </Button>
    </>
  );
}

// ---------------------------------------------------------------- 2. selfie + shop photo with location
function PhotosStep({ onSaved }: { onSaved: (v: DealerOnboardingView) => void }) {
  const [selfie, setSelfie] = useState<Uploaded | null>(null);
  const [shop, setShop] = useState<Uploaded | null>(null);
  const [where, setWhere] = useState<{ lat: number; lng: number; accuracy_m?: number } | null>(null);
  const [locError, setLocError] = useState<'noGps' | 'noLocation' | null>(null);
  const { busy, error, save } = useSave(onSaved);
  const { t } = useLang();

  function locate() {
    setLocError(null);
    if (!navigator.geolocation) return setLocError('noGps');
    navigator.geolocation.getCurrentPosition(
      (p) => setWhere({ lat: p.coords.latitude, lng: p.coords.longitude, accuracy_m: p.coords.accuracy }),
      () => setLocError('noLocation'),
      { enableHighAccuracy: true, timeout: 15_000 },
    );
  }

  return (
    <>
      <p className="text-sm text-muted">{t.onboarding.photosLead}</p>
      <div className="grid grid-cols-2 gap-3">
        <FileSlot label={t.onboarding.selfie} value={selfie} onChange={setSelfie} capture="user" />
        <FileSlot
          label={t.onboarding.shopPhoto}
          value={shop}
          onChange={(v) => {
            setShop(v);
            if (v) locate();
          }}
          capture="environment"
        />
      </div>
      {where && <p className="text-sm text-muted">📍 {t.onboarding.located(Math.round(where.accuracy_m ?? 0))}</p>}
      {locError && (
        <div className="space-y-2">
          <Alert kind="info">{t.onboarding[locError]}</Alert>
          <Button variant="secondary" onClick={locate}>
            {t.onboarding.retryLocation}
          </Button>
        </div>
      )}
      {error && <Alert>{error}</Alert>}
      <Button className="w-full" disabled={busy || !selfie || !shop || (!where && !locError)} onClick={() => save('/dealer/onboarding/photos', { owner_selfie_media_id: selfie!.mediaId, shop_photo_media_id: shop!.mediaId, ...(where ?? {}) })}>
        {busy ? t.onboarding.saving : t.onboarding.next}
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
  const { t } = useLang();
  const panOk = /^[A-Z]{5}[0-9]{4}[A-Z]$/.test(panNo);
  const docs = 'image/*,application/pdf';
  return (
    <>
      <p className="text-sm text-muted">{t.onboarding.kycLead}</p>
      <div className="grid grid-cols-2 gap-3">
        <FileSlot label={t.onboarding.aadhaarFront} value={front} onChange={setFront} accept={docs} />
        <FileSlot label={t.onboarding.aadhaarBack} value={back} onChange={setBack} accept={docs} />
        <FileSlot label={t.onboarding.pan} value={pan} onChange={setPan} accept={docs} />
      </div>
      <Field label={t.onboarding.panNumber} error={panNo && !panOk ? t.onboarding.panBad : null}>
        <Input value={panNo} onChange={(e) => setPanNo(e.target.value.toUpperCase())} maxLength={10} placeholder={PAN_EXAMPLE} />
      </Field>
      {error && <Alert>{error}</Alert>}
      <Button className="w-full" disabled={busy || !front || !back || !pan || !panOk} onClick={() => save('/dealer/onboarding/kyc', { aadhaar_front_media_id: front!.mediaId, aadhaar_back_media_id: back!.mediaId, pan_media_id: pan!.mediaId, pan: panNo })}>
        {busy ? t.onboarding.saving : t.onboarding.next}
      </Button>
    </>
  );
}

// ---------------------------------------------------------------- 4. deposit
function DepositStep({ view, onSaved }: { view: DealerOnboardingView; onSaved: (v: DealerOnboardingView) => void }) {
  const due = Math.max(0, view.deposit.required_paise - view.deposit.held_paise);
  const { busy, error, save } = useSave(onSaved);
  const { t } = useLang();
  const [paying, setPaying] = useState(false);
  const [payError, setPayError] = useState<string | null>(null);
  const { error: say } = useLang();

  async function pay() {
    setPaying(true);
    setPayError(null);
    try {
      if (!(await payDeposit(due, t.onboarding.refundable))) {
        setPayError(t.common.notPaid);
        return;
      }
      onSaved((await api<{ data: DealerOnboardingView }>('/dealer/onboarding')).data);
    } catch (e) {
      setPayError(say(e));
    } finally {
      setPaying(false);
    }
  }

  if (view.deposit.paid) return <Alert kind="success">{t.onboarding.paid(formatINR(view.deposit.held_paise))}</Alert>;
  return (
    <>
      <div className="text-center">
        <p className="text-4xl font-extrabold">{formatINR(due)}</p>
        <p>{t.onboarding.refundable}</p>
      </div>
      <p>{t.onboarding.depositBody}</p>
      {(error || payError) && <Alert>{error ?? payError}</Alert>}
      <Button className="w-full" disabled={paying || busy || due <= 0} onClick={() => void pay()}>
        {paying ? t.onboarding.paying : t.onboarding.pay}
      </Button>
      <Button className="w-full" variant="secondary" disabled={busy || paying} onClick={() => save('/dealer/onboarding/deposit/later')}>
        {busy ? t.onboarding.saving : t.onboarding.later}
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
  const { t } = useLang();
  const docs = 'image/*,application/pdf';
  return (
    <>
      <div className="grid grid-cols-2 gap-3">
        <FileSlot label={t.apply.docs.gstin_certificate} value={gst} onChange={setGst} accept={docs} />
        <FileSlot label={t.apply.docs.cancelled_cheque} value={cheque} onChange={setCheque} accept={docs} />
        <FileSlot label={t.apply.docs.trade_licence} value={licence} onChange={setLicence} accept={docs} optional />
      </div>
      {error && <Alert>{error}</Alert>}
      <Button
        className="w-full"
        disabled={busy || !gst || !cheque}
        onClick={() => save('/dealer/onboarding/documents', { gstin_certificate_media_id: gst!.mediaId, cancelled_cheque_media_id: cheque!.mediaId, ...(licence ? { trade_licence_media_id: licence.mediaId } : {}) })}
      >
        {busy ? t.onboarding.saving : t.onboarding.next}
      </Button>
    </>
  );
}

// ---------------------------------------------------------------- agreement + Aadhaar eSign
function AgreementStep({ method, onCancel, onSigned }: { method: AgreementMethod; onCancel: () => void; onSigned: (v: DealerOnboardingView) => void }) {
  const { t, error: say } = useLang();
  const withAadhaar = method === 'aadhaar';
  const [doc, setDoc] = useState<DealerAgreementView | null>(null);
  const [stage, setStage] = useState<'read' | 'ask' | 'otp'>('read');
  const [aadhaar, setAadhaar] = useState('');
  const [consent, setConsent] = useState(false);
  const [request, setRequest] = useState<EsignStartResult | null>(null);
  const [otp, setOtp] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    void api<{ data: DealerAgreementView }>('/dealer/onboarding/agreement')
      .then((r) => setDoc(r.data))
      .catch((e) => setError(say(e)));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  async function sendOtp() {
    setBusy(true);
    setError(null);
    try {
      setRequest((await api<{ data: EsignStartResult }>('/dealer/onboarding/esign', { method: 'POST', json: { consent: true, ...(withAadhaar ? { aadhaar_or_vid: aadhaar } : {}) } })).data);
      setOtp('');
      setStage('otp');
    } catch (e) {
      setError(say(e));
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
      setError(say(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="overflow-hidden rounded-2xl border border-line bg-white">
      <div className="flex items-center justify-between border-b border-line px-4 py-3">
        <h1 className="text-lg font-bold">{t.onboarding.agreement}</h1>
        <button type="button" aria-label={t.onboarding.close} onClick={onCancel} className="min-h-11 min-w-11 text-xl">
          ✕
        </button>
      </div>
      <p className="bg-ink px-4 py-3 text-center text-white">{stage === 'read' ? t.onboarding.readStep : t.onboarding.signStep}</p>
      <div className="space-y-4 p-4">
        {error && <Alert>{error}</Alert>}
        {stage === 'read' ? (
          !doc ? (
            !error && <Spinner />
          ) : (
            <>
              <p className="text-sm text-muted">{t.onboarding.agreementNote}</p>
              <article lang="en" className="max-h-[60vh] space-y-3 overflow-y-auto rounded-xl border border-line p-4 text-sm leading-relaxed">
                <h2 className="text-center text-base font-bold underline">{doc.title}</h2>
                <p className="text-center text-xs text-muted">{t.onboarding.version(String(doc.version))}</p>
                {doc.sections.map((s) => (
                  <section key={s.heading} className="space-y-1">
                    <h3 className="font-bold">{s.heading}</h3>
                    {s.body.map((p, i) => (
                      <p key={i}>{p}</p>
                    ))}
                  </section>
                ))}
                <div className="inline-block rounded-lg border border-dashed border-muted px-3 py-2">
                  <p className="font-bold">{t.onboarding.signature}</p>
                  <p className="text-muted">{doc.party.dealer_name}</p>
                </div>
              </article>
              <Button className="w-full" onClick={() => setStage('ask')}>
                {t.onboarding.sign}
              </Button>
            </>
          )
        ) : (
          <div className="mx-auto max-w-md space-y-4">
            <p className="text-center font-semibold">{t.onboarding.sign}</p>
            {stage === 'ask' ? (
              <>
                <label className="flex min-h-11 items-center gap-3 text-sm">
                  <input type="checkbox" className="h-5 w-5 shrink-0" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
                  <span>{withAadhaar ? t.onboarding.consentAadhaar : t.onboarding.consent}</span>
                </label>
                {withAadhaar && (
                  <Field label={t.onboarding.aadhaarNumber}>
                    <Input type="password" inputMode="numeric" autoComplete="off" value={aadhaar} onChange={(e) => setAadhaar(e.target.value.replace(/\D/g, '').slice(0, 16))} />
                  </Field>
                )}
                <div className="grid grid-cols-2 gap-3">
                  <Button disabled={busy || !consent || (withAadhaar && !/^([0-9]{12}|[0-9]{16})$/.test(aadhaar))} onClick={() => void sendOtp()}>
                    {busy ? t.onboarding.sending : t.onboarding.sendOtp}
                  </Button>
                  <Button variant="secondary" onClick={() => setStage('read')}>
                    {t.onboarding.back}
                  </Button>
                </div>
              </>
            ) : (
              <>
                <Field label={(withAadhaar ? t.onboarding.otpAadhaar : t.onboarding.otp)(request?.sent_to_last4 ?? '')}>
                  <Input inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={otp} onChange={(e) => setOtp(e.target.value.replace(/\D/g, ''))} />
                </Field>
                {request?.dev_otp && (
                  <Alert kind="info">
                    {t.onboarding.devOtp} <strong>{request.dev_otp}</strong>
                  </Alert>
                )}
                <div className="grid grid-cols-2 gap-3">
                  <Button disabled={busy || otp.length !== 6} onClick={() => void verify()}>
                    {busy ? t.onboarding.saving : t.onboarding.verify}
                  </Button>
                  <Button variant="secondary" disabled={busy} onClick={() => setStage('ask')}>
                    {t.onboarding.resend}
                  </Button>
                </div>
              </>
            )}
            <p className="text-center text-xs text-muted">{t.onboarding.stay}</p>
          </div>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- all done
function AllDone({ view, onStartTrial, onSaved }: { view: DealerOnboardingView; onStartTrial: () => void; onSaved: (v: DealerOnboardingView) => void }) {
  const { t } = useLang();
  const [paying, setPaying] = useState(false);
  if (paying)
    return (
      <section className="space-y-4 rounded-2xl border border-line bg-white p-4">
        <h2 className="text-lg font-bold">{t.onboarding.steps.deposit}</h2>
        <DepositStep
          view={view}
          onSaved={(v) => {
            onSaved(v);
            setPaying(false);
          }}
        />
        <Button variant="secondary" onClick={() => setPaying(false)}>
          {t.onboarding.back}
        </Button>
      </section>
    );
  const active = view.status === 'active';
  const refused = view.status === 'rejected' || view.status === 'suspended';
  return (
    <div className="space-y-6 py-6 text-center">
      {!refused && (
        <div aria-hidden className="mx-auto grid h-24 w-24 place-items-center rounded-full border-4 border-brand-500 bg-brand-50 text-5xl font-black text-brand-700">
          ✓
        </div>
      )}
      <h1 className="text-2xl font-extrabold">{active ? t.onboarding.active : refused ? t.home.status[view.status] : t.onboarding.doneTitle}</h1>
      {!active && <p className="text-muted">{view.status === 'rejected' ? t.onboarding.rejected : view.status === 'suspended' ? t.home.suspended.body : t.onboarding.sent}</p>}
      <div className="grid gap-3 sm:grid-cols-2">
        {(active || view.trial.active) && (
          <Link href="/auctions" className="rounded-2xl bg-brand-500 p-5 text-left text-white hover:bg-brand-600">
            <span className="block text-xl font-bold">{t.onboarding.auctions}</span>
            {!active && <span className="text-sm">{t.onboarding.trialLeft(trialHours(view))}</span>}
          </Link>
        )}
        {view.trial.available && (
          <button type="button" onClick={onStartTrial} className="rounded-2xl bg-brand-500 p-5 text-left text-white hover:bg-brand-600">
            <span className="block text-xl font-bold">{t.onboarding.startTrial(view.trial.hours)}</span>
          </button>
        )}
        {!view.deposit.paid && (
          <button type="button" onClick={() => setPaying(true)} className="rounded-2xl bg-brand-900 p-5 text-left text-white hover:bg-brand-700">
            <span className="block text-xl font-bold">{t.onboarding.payAmount(formatINR(view.deposit.required_paise - view.deposit.held_paise))}</span>
            <span className="text-sm text-brand-100">{t.onboarding.refundable}</span>
          </button>
        )}
      </div>
    </div>
  );
}
