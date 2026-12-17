'use client';

import type { OtpRequestResult, SellRequestResult, SessionResult } from '@trust-drive/contracts';
import { isValidRegistration, normalizeRegistration } from '@trust-drive/domain';
import { api, errorMessage } from '@trust-drive/web-kit/api';
import { useSession } from '@trust-drive/web-kit/session';
import { Alert, Spinner } from '@trust-drive/web-kit/ui';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useRef, useState, type FormEvent } from 'react';
import { CarDrawing, Contours } from '@/components/sell-art';
import { BrandStep, Choices, CityStep, ModelStep, VariantStep, YearStep, type StepProps } from '@/components/sell-steps';
import { FUELS, KM_RANGES, kmLabel, kmShort, labelOf, loadDraft, nextStep, OWNERS, saveDraft, STEPS, toCar, WHEN, type SellDraft } from '@/lib/sell-draft';
import { sellFont } from '@/lib/sell-font';

const bigButton = 'min-h-[4.6rem] rounded-lg px-8 text-xl font-semibold uppercase text-white bg-sell-red hover:bg-[#d8203f] disabled:bg-[#f8a7b7]';
const bigInput = 'min-h-[4.6rem] w-full rounded-lg border border-line px-6 text-xl outline-none placeholder:text-gray-400 focus:border-sell-500';

/** Last step: the phone code, then the registration number if the seller started from the brand. */
function FinishStep({ draft, keep, onDone }: Pick<StepProps, 'draft' | 'keep'> & { onDone: (r: SellRequestResult) => void }) {
  const router = useRouter();
  const { me, loading, refresh } = useSession();
  const [registration, setRegistration] = useState(draft.registration ?? '');
  const [phone, setPhone] = useState('');
  const [challenge, setChallenge] = useState<OtpRequestResult | null>(null);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The same answers always use the same key, so pressing again after a lost connection cannot create a second request.
  const sent = useRef({ body: '', key: '' });
  const normalized = normalizeRegistration(registration);
  const valid = isValidRegistration(normalized);

  async function attempt(work: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }
  async function send() {
    const json = { registration: normalized, km_driven: draft.km!.from, city_slug: draft.city!.slug, car: toCar(draft) };
    const body = JSON.stringify(json);
    if (sent.current.body !== body) sent.current = { body, key: crypto.randomUUID() };
    onDone((await api<{ data: SellRequestResult }>('/me/sell-requests', { method: 'POST', idempotencyKey: sent.current.key, json })).data);
  }
  const requestCode = () =>
    attempt(async () => {
      setChallenge((await api<{ data: OtpRequestResult }>('/auth/otp/request', { method: 'POST', json: { phone } })).data);
      setCode('');
    });
  const verify = () =>
    attempt(async () => {
      const res = await api<{ data: SessionResult }>('/auth/otp/verify', { method: 'POST', json: { challenge_id: challenge!.challenge_id, code, client: 'web', app: 'trustdrive' } });
      await refresh();
      const mfa = res.data.user.mfa;
      if (mfa.required && !mfa.verified) router.push(`/login/mfa?next=${encodeURIComponent('/sell/car?step=9')}`);
      else if (valid) await send();
    });
  const submit = (work: () => Promise<void>) => (e: FormEvent) => {
    e.preventDefault();
    void work();
  };

  if (loading && !me) return <Spinner />;
  const title = me ? 'Enter your registration number to get your car valuation' : challenge ? `Enter the 6-digit code sent to ${phone}` : 'Enter your mobile number to get your car valuation';
  return (
    <div className="space-y-6">
      <div>
        <p className="text-xl text-black">One last step</p>
        <h1 className="pt-2 text-[1.7rem] font-medium leading-snug text-sell-900">{title}</h1>
      </div>
      {me ? (
        <form
          onSubmit={submit(() => {
            keep({ registration: normalized });
            return attempt(send);
          })}
          className="grid gap-4 pt-6 md:grid-cols-[1fr_18rem] md:gap-6"
        >
          <input value={registration} placeholder="AB12CD1234" aria-label="Registration number" maxLength={16} autoCapitalize="characters" autoComplete="off" onChange={(e) => setRegistration(e.target.value.toUpperCase())} className={bigInput} />
          <button type="submit" className={bigButton} disabled={busy || !valid}>
            {busy ? 'Sending…' : 'Submit'}
          </button>
          {registration && !valid && <p className="text-muted">Enter the number as on your RC, for example TN09AB1234.</p>}
        </form>
      ) : !challenge ? (
        <form onSubmit={submit(requestCode)} className="grid gap-4 pt-6 md:grid-cols-[1fr_18rem] md:gap-6">
          <input inputMode="tel" autoComplete="tel-national" placeholder="Enter your mobile number" aria-label="Mobile number" value={phone} onChange={(e) => setPhone(e.target.value)} className={bigInput} />
          <button type="submit" className={bigButton} disabled={busy || phone.replace(/\D/g, '').length < 10}>
            {busy ? 'Sending…' : 'Get OTP'}
          </button>
        </form>
      ) : (
        <>
          <form onSubmit={submit(verify)} className="grid gap-4 pt-6 md:grid-cols-[1fr_18rem] md:gap-6">
            <input inputMode="numeric" autoComplete="one-time-code" placeholder="6-digit code" aria-label="6-digit code" maxLength={6} autoFocus value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} className={bigInput} />
            <button type="submit" className={bigButton} disabled={busy || code.length !== 6}>
              {busy ? 'Checking…' : 'Verify'}
            </button>
          </form>
          {challenge.dev_code && (
            <p className="rounded-lg bg-sell-50 p-4 text-sell-900">
              Development mode: your code is <strong>{challenge.dev_code}</strong>
            </p>
          )}
          <div className="flex justify-between text-lg text-sell-500">
            <button type="button" className="min-h-11" onClick={() => setChallenge(null)}>
              Change number
            </button>
            <button type="button" className="min-h-11" disabled={busy} onClick={() => void requestCode()}>
              Resend code
            </button>
          </div>
        </>
      )}
      {error && <Alert>{error}</Alert>}
      {!me && !challenge && <p className="text-center text-lg text-black">Don&apos;t worry, we will not spam you. :)</p>}
      <p className="pt-10 text-center text-muted">By continuing you agree to be contacted about your car.</p>
    </div>
  );
}

const TITLES: [string, string, string][] = [
  ['Select your car ', 'brand', ''],
  ['Select the ', 'city', ' where your car is'],
  ['Select the car ', 'manufacturing year', ''],
  ['Select the ', 'model', ' of your car'],
  ['Select the ', 'variant', ' of your car'],
  ['Select the ', 'ownership', ' of your car'],
  ['Select the ', 'kilometers driven', ' by your car'],
  ['When do you ', 'want to sell', ' your car?'],
];

function SellCar() {
  const router = useRouter();
  const params = useSearchParams();
  const [draft, setDraft] = useState<SellDraft | null>(null);
  const [result, setResult] = useState<{ car: string; request: SellRequestResult } | null>(null);
  const card = useRef<HTMLDivElement>(null);
  useEffect(() => setDraft(loadDraft()), []);

  const open = draft ? nextStep(draft) : 1;
  const asked = Number(params.get('step'));
  // Never past the first open question, so a typed or old address cannot skip one.
  const step = Math.min(Number.isInteger(asked) && asked >= 1 ? asked : open, open);
  const shown = useRef('');
  useEffect(() => {
    if (!draft) return;
    const now = result ? 'done' : String(step);
    const first = shown.current === '';
    if (shown.current === now) return;
    shown.current = now;
    if (first) return;
    window.scrollTo({ top: 0 });
    card.current?.scrollTo({ top: 0 });
    card.current?.focus({ preventScroll: true });
  }, [draft, step, result]);

  if (!draft) return <Spinner />;

  function keep(change: Partial<SellDraft>): SellDraft {
    const next = { ...draft, ...change };
    setDraft(next);
    saveDraft(next);
    return next;
  }
  function pick(change: Partial<SellDraft>) {
    router.push(`/sell/car?step=${nextStep(keep(change))}`);
  }
  const props: StepProps = { draft, pick, keep };

  const chips: [string, number][] = [];
  if (draft.make) chips.push([draft.make.name, 1]);
  if (draft.model) chips.push([draft.model.name, 4]);
  if (draft.variant && draft.fuel && draft.transmission) chips.push([[draft.variant.name, labelOf(FUELS, draft.fuel), draft.transmission === 'automatic' ? 'AT' : 'MT'].filter(Boolean).join(' '), 5]);
  if (draft.city) chips.push([draft.city.name, 2]);
  if (draft.year) chips.push([String(draft.year), 3]);
  if (draft.owner) chips.push([labelOf(OWNERS, draft.owner), 6]);
  if (draft.km) chips.push([kmShort(draft.km), 7]);

  const title = TITLES[step - 1];
  return (
    <div className={`${sellFont.className} relative isolate flex-1 overflow-hidden bg-gradient-to-b from-[#32044f] to-[#141016] px-4 py-8 md:py-14`}>
      <div className="absolute inset-0 -z-10">
        <Contours />
      </div>
      <div className="mx-auto max-w-[75rem]">
        {!result && (
          <div className="pb-4 text-white">
            <p className="text-xl">Your Car Details{draft.registration ? `: ${draft.registration}` : ''}</p>
            <ul className="flex min-h-14 flex-wrap gap-3 pt-2.5">
              {chips.map(([label, to]) => (
                <li key={to}>
                  <button type="button" disabled={to > open} onClick={() => router.push(`/sell/car?step=${to}`)} className="min-h-11 rounded-md bg-white px-3 text-[1.05rem] font-medium text-sell-900 enabled:hover:bg-sell-50" aria-label={to > open ? label : `${label}, change`}>
                    {label}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
        <section className="flex min-h-[60vh] flex-col rounded-2xl bg-white shadow-2xl md:h-[40rem]">
          {result ? (
            <div ref={card} tabIndex={-1} className="m-auto max-w-xl space-y-5 p-6 text-center text-lg text-sell-900 outline-none">
              <CarDrawing body={null} className="mx-auto w-40" />
              <h1 className="text-3xl font-medium">
                We have your car details
              </h1>
              <p className="text-xl">{result.car}</p>
              <p>
                {result.request.outcome === 'created'
                  ? 'Our team will call you to talk about the price and book a free inspection.'
                  : 'We already have a request for this car. We have added your details to it and our team will be in touch.'}
              </p>
              <p className="text-sm text-muted">
                Reference <span className="font-mono font-semibold text-ink">{result.request.case_number}</span>
              </p>
              <div className="flex flex-wrap justify-center gap-6 text-sell-500">
                <Link href="/my-vehicles">View my vehicles</Link>
                <Link href="/sell">Sell another car</Link>
              </div>
            </div>
          ) : (
            <>
              <div className="flex items-center justify-between px-4 pb-2 pt-5 md:px-12 md:pt-8">
                <button type="button" aria-label="Back" className="-ml-2 flex h-11 w-11 items-center justify-center rounded-full text-sell-900 hover:bg-sell-50" onClick={() => router.push(step === 1 ? '/sell' : `/sell/car?step=${step - 1}`)}>
                  <svg viewBox="0 0 24 24" className="h-6 w-6" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                    <path d="M20 12H4m6-6-6 6 6 6" />
                  </svg>
                </button>
                <span className="text-2xl font-medium text-sell-900" aria-label={`Question ${step} of ${STEPS}`}>
                  {step}/{STEPS}
                </span>
              </div>
              {/* On a wide screen only this part scrolls, under the arrow and the count. */}
              <div ref={card} tabIndex={-1} className="flex-1 px-4 pb-8 outline-none md:overflow-y-auto md:px-12">
              {title && (
                <h1 className="pb-7 pt-1 text-2xl text-sell-900 md:text-[1.75rem]">
                  {title[0]}
                  <strong className="font-semibold">{title[1]}</strong>
                  {title[2]}
                </h1>
              )}
              {step === 1 && <BrandStep {...props} />}
              {step === 2 && <CityStep {...props} />}
              {step === 3 && <YearStep {...props} />}
              {step === 4 && <ModelStep {...props} />}
              {step === 5 && <VariantStep {...props} />}
              {step === 6 && <Choices items={OWNERS.map(([k, label]) => ({ key: k, label, on: draft.owner === k, pick: () => pick({ owner: k }) }))} />}
              {step === 7 && <Choices items={KM_RANGES.map((r) => ({ key: String(r.from), label: kmLabel(r), on: draft.km?.from === r.from, pick: () => pick({ km: r }) }))} />}
              {step === 8 && <Choices items={WHEN.map(([k, label]) => ({ key: k, label, on: draft.when === k, pick: () => pick({ when: k }) }))} />}
              {step === 9 && (
                <FinishStep
                  draft={draft}
                  keep={keep}
                  onDone={(request) => {
                    setResult({ car: [draft.year, draft.make?.name, draft.model?.name, draft.variant?.name].filter(Boolean).join(' '), request });
                    saveDraft({});
                  }}
                />
              )}
              </div>
            </>
          )}
        </section>
      </div>
    </div>
  );
}

export default function SellCarPage() {
  return (
    <Suspense fallback={<Spinner />}>
      <SellCar />
    </Suspense>
  );
}
