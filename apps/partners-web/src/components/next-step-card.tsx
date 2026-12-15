'use client';

import { formatINR } from '@trust-drive/domain';
import Link from 'next/link';
import { useLang } from '@/i18n';
import { countdown } from '@trust-drive/partners-kit/format';
import type { NextStep } from '@trust-drive/partners-kit/next-step';
import { ClockIcon } from './icons';

const TONE = {
  urgent: { box: 'border-amber-300 bg-amber-50', button: 'bg-ink text-white hover:bg-ink/90' },
  go: { box: 'border-brand-200 bg-brand-50', button: 'bg-brand-600 text-white hover:bg-brand-700' },
  stop: { box: 'border-red-200 bg-red-50', button: 'bg-red-700 text-white hover:bg-red-800' },
};

/** The one thing to do now, with one large button. */
export function NextStepCard({ step, reason, now }: { step: NextStep; reason: string | null; now: number }) {
  const { t } = useLang();
  const h = t.home;
  let view: { tone: keyof typeof TONE; title: string; body?: string; deadline?: string; button?: string; href?: string };
  switch (step.kind) {
    case 'confirm':
    case 'check':
    case 'pay':
      view = { tone: 'urgent', title: h[step.kind].title, body: `${step.purchase.title}, ${formatINR(step.purchase.price_paise)}`, deadline: step.deadline, button: h[step.kind].button, href: `/won/${step.purchase.result_id}` };
      break;
    case 'confirm_win':
      view = { tone: 'urgent', title: h.confirm.title, body: `${step.auction.title}, ${formatINR(step.auction.award!.amount_paise)}`, deadline: step.deadline, button: h.confirm.button, href: `/auctions/${step.auction.id}` };
      break;
    case 'offer':
      view = { tone: 'urgent', title: h.offer.title, body: `${step.auction.title}, ${formatINR(step.auction.counter_offer!.counter_paise)}`, deadline: step.auction.counter_offer!.deadline, button: h.offer.button, href: `/auctions/${step.auction.id}` };
      break;
    case 'onboarding':
      view = { tone: 'go', title: h.apply.title, body: h.apply.body, button: h.apply.button, href: '/partners/onboarding' };
      break;
    case 'applied':
      view = { tone: 'go', title: h.applied.title, body: h.applied.body };
      break;
    case 'rejected':
    case 'suspended':
      view = { tone: 'stop', title: h[step.kind].title, body: [reason ? h[step.kind].reason(reason) : null, h[step.kind].body].filter(Boolean).join(' ') };
      break;
    case 'overdue':
      view = { tone: 'stop', title: h.overdue.title, body: h.overdue.body, button: h.overdue.button, href: `/invoices/${step.invoice.id}` };
      break;
    case 'deposit':
      view = { tone: 'urgent', title: h.deposit.title(formatINR(step.required)), body: h.deposit.body, button: h.deposit.button, href: '/wallet' };
      break;
    case 'waiting':
      view = { tone: 'go', title: h.waiting.title, body: h.waiting.body(step.auction.title), button: h.waiting.button, href: `/auctions/${step.auction.id}` };
      break;
    case 'ready':
      view = { tone: 'go', title: h.ready.title, body: step.live > 0 ? h.ready.live(step.live) : h.ready.none, button: h.ready.button, href: '/auctions' };
  }
  const tone = TONE[view.tone];
  return (
    <section aria-labelledby="next-title" className={`space-y-2 rounded-3xl border p-5 ${tone.box}`}>
      <p className="text-sm font-semibold text-ink/70">{h.next}</p>
      <h2 id="next-title" className="text-xl font-extrabold leading-snug">
        {view.title}
      </h2>
      {view.body && <p className="text-ink/80">{view.body}</p>}
      {view.deadline && (
        <p className="inline-flex items-center gap-1.5 font-semibold text-amber-900">
          <ClockIcon />
          {h.timeLeft(countdown(view.deadline, now, t).text)}
        </p>
      )}
      {view.href && (
        <Link href={view.href} className={`flex min-h-12 items-center justify-center rounded-xl px-4 text-center font-bold ${tone.button}`}>
          {view.button}
        </Link>
      )}
    </section>
  );
}
