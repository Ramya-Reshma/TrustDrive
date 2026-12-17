'use client';

import { isValidRegistration, normalizeRegistration } from '@trust-drive/domain';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState, type FormEvent } from 'react';
import { CarDrawing } from '@/components/sell-art';
import { SellHeroScene } from '@/components/sell-hero-scene';
import { answered, FUELS, GEARBOXES, labelOf, loadDraft, nextStep, OWNERS, saveDraft, STEPS, type SellDraft } from '@/lib/sell-draft';
import { sellFont } from '@/lib/sell-font';

/** Start of "sell your car": by registration number or by brand. The nine questions are on /sell/car. */
export default function SellPage() {
  const router = useRouter();
  const [draft, setDraft] = useState<SellDraft>({});
  const [registration, setRegistration] = useState('');
  const [touched, setTouched] = useState(false);
  useEffect(() => setDraft(loadDraft()), []);

  const normalized = normalizeRegistration(registration);
  const valid = isValidRegistration(normalized);
  const started = answered(draft) > 0;

  function start(next: SellDraft) {
    saveDraft(next);
    router.push('/sell/car?step=1');
  }
  function submit(e: FormEvent) {
    e.preventDefault();
    setTouched(true);
    if (valid) start({ registration: normalized });
  }

  return (
    <div className={`${sellFont.className} relative isolate flex flex-1 flex-col overflow-hidden`}>
      <div className="absolute inset-x-0 top-0 -z-10 h-[26rem] overflow-hidden lg:h-full">
        <SellHeroScene />
      </div>
      <div className="mx-auto grid w-full max-w-[1720px] flex-1 content-start lg:min-h-[54rem] lg:grid-cols-2 lg:px-6 xl:px-24">
        <div className="px-5 pb-56 pt-8 text-sell-900 lg:p-0 lg:pt-24">
          <h1 className="text-[2.6rem] font-medium leading-[1.08] sm:text-6xl xl:text-[5rem]">
            Sell Car Online
            <br />
            at the Best Price
          </h1>
          <p className="mt-4 text-2xl font-medium xl:mt-7 xl:text-[2.6rem]">Get Instant Payment</p>
        </div>

        <div className="relative -mt-44 px-4 pb-8 lg:mt-0 lg:px-0 lg:pb-16 lg:pt-24">
          <div className="mx-auto max-w-[52rem] overflow-hidden rounded-[2rem] bg-white shadow-2xl">
            {started && (
              <>
                <div className="relative flex items-center gap-3 border-b border-line bg-[#fafafa] px-5 py-6 sm:px-12 sm:pb-6 sm:pt-12">
                  <span className="flex h-20 w-24 shrink-0 items-center justify-center rounded-md border border-line bg-white">
                    <CarDrawing body={null} className="w-20" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="pr-12 text-xl font-medium">{[draft.make?.name, draft.model?.name, draft.year].filter(Boolean).join(' ') || 'Your car'}</p>
                    <p className="text-[#7a6a86]">
                      {[draft.owner ? labelOf(OWNERS, draft.owner) : 'Owner', draft.fuel ? labelOf(FUELS, draft.fuel) : 'Fuel Type', draft.transmission ? labelOf(GEARBOXES, draft.transmission) : 'Transmission'].join(' · ')}
                    </p>
                  </div>
                  <Link href="/sell/car?step=1" className="absolute right-5 top-4 flex items-center gap-1.5 p-2 text-lg text-sell-500 sm:right-6 sm:top-6">
                    <svg viewBox="0 0 24 24" className="h-4 w-4" fill="currentColor" aria-hidden>
                      <path d="M2 22l1.5-6L16 3.5 20.5 8 8 20.5ZM17.5 2l1-1q1-1 2 0l2.5 2.5q1 1 0 2l-1 1Z" />
                    </svg>
                    Edit
                  </Link>
                </div>
                <div className="px-5 pt-6 text-center sm:px-12">
                  <button type="button" onClick={() => router.push(`/sell/car?step=${nextStep(draft)}`)} className="min-h-[4.6rem] w-full rounded-2xl bg-sell-500 text-2xl text-white hover:bg-sell-600">
                    Continue Sell Journey
                  </button>
                  <p className="mt-3 text-lg text-[#7a6a86]">
                    {answered(draft)} out of {STEPS} questions answered
                  </p>
                </div>
              </>
            )}
            <form onSubmit={submit} className="px-5 pb-10 pt-8 sm:px-12 sm:pt-12" noValidate>
              <h2 className="text-[1.7rem] font-medium leading-snug">{started ? 'Check price for another car' : 'Check price for your car'}</h2>
              <p className="text-xl text-[#444] sm:text-2xl">Enter your registration number. It takes just 2 mins</p>
              <div className={`mt-4 flex overflow-hidden rounded-2xl border focus-within:ring-2 focus-within:ring-sell-100 ${touched && !valid ? 'border-red-400' : 'border-line'}`}>
                <span className="flex w-[4.5rem] shrink-0 flex-col items-center justify-center gap-0.5 bg-[#5b5bff] text-xl font-medium text-white">
                  <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth={1.5} aria-hidden>
                    <circle cx="12" cy="12" r="10" />
                    <path d="M12 2v20M2 12h20M5 5l14 14M19 5L5 19" />
                  </svg>
                  IND
                </span>
                <input
                  value={registration}
                  onChange={(e) => setRegistration(e.target.value.toUpperCase())}
                  placeholder="AB12CD1234"
                  aria-label="Registration number"
                  aria-invalid={touched && !valid}
                  autoCapitalize="characters"
                  autoComplete="off"
                  maxLength={16}
                  className="min-h-[4.6rem] w-full min-w-0 px-5 text-[1.7rem] outline-none placeholder:text-gray-300"
                />
              </div>
              {touched && !valid && <p className="mt-1 text-red-600">Enter the number as on your RC, for example TN09AB1234.</p>}
              <button type="submit" className="mt-4 min-h-[4.6rem] w-full rounded-2xl border border-sell-500 text-[1.7rem] text-sell-500 hover:bg-sell-50">
                Get Price
              </button>
              <div className="my-3 flex items-center gap-3 text-xl text-[#555]">
                <span className="h-px flex-1 bg-gray-300" /> or <span className="h-px flex-1 bg-gray-300" />
              </div>
              <button type="button" onClick={() => start({})} className="min-h-[4.4rem] w-full rounded-lg bg-[#e8e8e8] text-[1.7rem] text-sell-900 hover:bg-sell-100">
                Select your Car Brand
              </button>
            </form>
          </div>
        </div>
      </div>

      <section className="bg-white px-4 py-10">
        <div className="mx-auto max-w-[52rem] space-y-3 text-lg text-sell-900">
          <h2 className="text-[1.7rem] font-medium">Two ways to sell</h2>
          <p>
            <span className="font-semibold">Sell to Trust Drive.</span> We inspect your car for free and make you an offer. If you accept, we buy it
            and pay you. This is the fastest way.
          </p>
          <p>
            <span className="font-semibold">List with TrustDrive.</span> You add 20 photos. We verify and inspect the car, agree a price with you, and
            show it to buyers. You may get more money, but it takes longer.
          </p>
          <Link href="/sell/listing" className="inline-flex min-h-12 items-center rounded-xl border border-sell-500 px-6 text-sell-500 hover:bg-sell-50">
            List with TrustDrive →
          </Link>
        </div>
      </section>
    </div>
  );
}
