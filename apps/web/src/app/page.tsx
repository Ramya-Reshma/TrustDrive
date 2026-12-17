import Link from 'next/link';
import type { ReactNode } from 'react';
import { HomeSearch } from '@/components/home-search';
import { BuyScene, SellScene } from '@/components/home-scenes';
import { ModeLink } from '@/components/mode-link';
import type { Mode } from '@/lib/mode';

const steps = [
  { title: 'Tell us about your car', body: 'Registration number, kilometres and city. Takes under a minute.' },
  { title: 'Free inspection', body: 'A Trust Drive inspector checks 200+ points at your home or our hub.' },
  { title: 'Get the best route', body: 'We buy it directly or get dealers to compete for it. You choose.' },
];

function Panel({ scene, title, body, mode, action }: { scene: ReactNode; title: string; body: string; mode: Mode; action: string }) {
  return (
    <section className="relative isolate flex min-h-[27rem] overflow-hidden text-white md:min-h-[30rem] lg:min-h-[clamp(34rem,calc(100dvh-8rem),46rem)]">
      <div className="absolute inset-0 -z-10">
        {scene}
        <div className="absolute inset-0 bg-gradient-to-b from-black/45 via-black/15 to-transparent" />
      </div>
      <div className="max-w-xl px-5 pt-8 md:px-8 md:pt-14 lg:px-12 lg:pt-20">
        <h2 className="text-balance text-3xl font-bold leading-tight md:text-4xl lg:text-5xl xl:text-6xl">{title}</h2>
        <p className="mt-3 max-w-xs text-base lg:mt-5 lg:text-lg xl:max-w-sm">{body}</p>
        <ModeLink mode={mode} className="mt-5 inline-flex min-h-12 items-center rounded-xl bg-white px-8 font-semibold text-brand-700 hover:bg-brand-50 lg:mt-7">
          {action}
        </ModeLink>
      </div>
    </section>
  );
}

export default function HomePage() {
  return (
    <>
      <h1 className="sr-only">Trust Drive: buy and sell inspected used cars</h1>
      {/* On wide screens the search sits in the top bar (see Shell). */}
      <div className="bg-white px-4 py-3 lg:hidden">
        <HomeSearch className="flex" />
      </div>
      <div className="grid gap-1 bg-white md:grid-cols-2">
        <Panel scene={<BuyScene />} title="Find a car you can trust" body="Every car is inspected by our team and sold with a full report." mode="buy" action="Buy a car" />
        <Panel scene={<SellScene />} title="Sell your car the easy way" body="Free inspection and a guaranteed offer, without the haggling." mode="sell" action="Sell my car" />
      </div>

      <div className="mx-auto max-w-5xl space-y-8 px-4 py-10">
        <section>
          <h2 className="mb-4 text-2xl font-bold">How selling works</h2>
          <ol className="grid gap-3 md:grid-cols-3">
            {steps.map((s, i) => (
              <li key={s.title} className="flex gap-3 rounded-2xl border border-line bg-surface p-4">
                <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-brand-50 text-sm font-bold text-brand-700">{i + 1}</span>
                <div>
                  <p className="font-medium">{s.title}</p>
                  <p className="text-sm text-muted">{s.body}</p>
                </div>
              </li>
            ))}
          </ol>
        </section>

        <Link href="/partners" className="flex items-center justify-between gap-3 rounded-2xl border border-line bg-surface p-4 hover:border-brand-500">
          <span>
            <span className="block font-semibold">Are you a car dealer?</span>
            <span className="block text-sm text-muted">Join Trust Partners and buy inspected cars from owners.</span>
          </span>
          <svg viewBox="0 0 20 20" className="h-5 w-5 shrink-0 text-brand-600" fill="currentColor" aria-hidden>
            <path d="M7 4l8 6-8 6z" />
          </svg>
        </Link>
      </div>
    </>
  );
}
