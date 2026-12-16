'use client';

import Link from 'next/link';
import { useMode } from './mode';

/** The first screen for a new visitor: "Buy or Sell?". The answer is remembered; the header switch changes it. */
export function ModeChooser() {
  const { saved, ready, choose } = useMode();
  if (!ready || saved) return null;
  return (
    <section className="rounded-3xl border border-line bg-surface p-5" aria-labelledby="mode-q">
      <h1 id="mode-q" className="text-2xl font-bold">What would you like to do?</h1>
      <div className="mt-4 grid grid-cols-2 gap-3">
        <Link href="/buy" onClick={() => choose('buy')} className="rounded-2xl bg-brand-600 p-4 text-white">
          <span className="block text-lg font-semibold">Buy a car</span>
          <span className="block text-sm opacity-90">Every car inspected</span>
        </Link>
        <Link href="/sell" onClick={() => choose('sell')} className="rounded-2xl border border-brand-600 p-4 text-brand-700">
          <span className="block text-lg font-semibold">Sell a car</span>
          <span className="block text-sm text-muted">Free inspection</span>
        </Link>
      </div>
    </section>
  );
}
