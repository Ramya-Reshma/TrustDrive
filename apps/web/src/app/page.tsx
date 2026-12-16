import Link from 'next/link';
import { ModeChooser } from '@/components/mode-chooser';

const steps = [
  { title: 'Tell us about your car', body: 'Registration number, kilometres and city. Takes under a minute.' },
  { title: 'Free inspection', body: 'A Trust Drive inspector checks 200+ points at your home or our hub.' },
  { title: 'Get the best route', body: 'We buy it directly or get dealers to compete for it. You choose.' },
];

export default function HomePage() {
  return (
    <div className="space-y-6">
      <ModeChooser />
      <section className="rounded-3xl bg-gradient-to-br from-brand-500 to-brand-700 p-6 text-white">
        <p className="text-sm/6 opacity-90">Inspected cars · Fair prices · Paperwork handled</p>
        <h1 className="mt-1 text-3xl font-bold leading-tight">Sell your car the easy way</h1>
        <p className="mt-2 max-w-md text-sm opacity-90">Get a free inspection and a guaranteed offer, without the haggling.</p>
        <Link href="/sell" className="mt-5 inline-flex min-h-11 items-center rounded-xl bg-white px-5 text-sm font-semibold text-brand-700">
          Get started
        </Link>
      </section>

      <section className="grid grid-cols-2 gap-3">
        <Link href="/buy" className="rounded-2xl border border-line bg-surface p-4">
          <p className="text-lg font-semibold">Buy a car</p>
          <p className="mt-1 text-sm text-muted">Every car inspected before listing</p>
        </Link>
        <Link href="/sell" className="rounded-2xl border border-line bg-surface p-4">
          <p className="text-lg font-semibold">Sell a car</p>
          <p className="mt-1 text-sm text-muted">Free inspection, quick payment</p>
        </Link>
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

      <section>
        <h2 className="mb-3 text-lg font-semibold">How selling works</h2>
        <ol className="space-y-3">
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
    </div>
  );
}
