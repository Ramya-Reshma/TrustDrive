'use client';

import type { DealerView } from '@trust-drive/contracts';
import { AUCTION_POLICY } from '@trust-drive/domain';
import { api } from '@trust-drive/web-kit/api';
import { useSession } from '@trust-drive/web-kit/session';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState, type ReactNode } from 'react';
import { CallLink } from '@/components/call-link';
import { ClockIcon, TickIcon } from '@/components/icons';
import { Milestone } from '@/components/milestone';
import { useLang } from '@/i18n';
import { placeName } from '@/i18n/format';
import { HELP_PHONE } from '@/lib/help';

const focusRing = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-600';
// brand-600, not 500: white text on it passes WCAG AA contrast.
const joinClass = `inline-flex min-h-12 items-center justify-center rounded-xl bg-brand-600 px-5 py-2 text-center text-[1.0625rem] font-semibold text-white hover:bg-brand-700 ${focusRing}`;

/** The public page that explains to a dealer what joining means, before any sign-in. */
export default function Landing() {
  const router = useRouter();
  const { me } = useSession();
  const { lang, t } = useLang();
  const w = t.landing;
  const tamil = lang === 'ta';

  // Signed-in people go to their own home; "How Trust Partners works" opens this page with ?about.
  const [isDealer, setIsDealer] = useState(false);
  useEffect(() => {
    if (!me) return;
    if (!new URLSearchParams(window.location.search).has('about')) {
      router.replace('/home');
      return;
    }
    api<{ data: DealerView | null }>('/me/dealer')
      .then((r) => setIsDealer(!!r.data))
      .catch(() => undefined);
  }, [me, router]);
  const joinHref = !me ? '/login?next=/apply' : isDealer ? '/home' : '/apply';
  const joinLabel = isDealer ? w.hero.open : w.hero.join;

  const [cities, setCities] = useState<{ slug: string; name: string }[]>([]);
  useEffect(() => {
    api<{ data: { slug: string; name: string }[] }>('/public/cities')
      .then((r) => setCities(r.data))
      .catch(() => undefined);
  }, []);
  const cityList = cities.map((c) => placeName(c.name, t)).join(', ');

  const h2 = `font-bold text-ink ${tamil ? 'text-[1.375rem]' : 'text-[1.625rem] leading-tight'}`;
  const why = [
    { id: 'report', ...w.why.report },
    { id: 'key', ...w.why.key },
    { id: 'phone', ...w.why.phone },
    { id: 'papers', ...w.why.papers },
  ];
  const steps = [w.steps.signIn, w.steps.form, w.steps.deposit, w.steps.bid];
  const papers = [
    { name: t.apply.docs.gstin_certificate, note: null, required: true },
    { name: t.apply.docs.pan_card, note: null, required: true },
    { name: t.apply.docs.cancelled_cheque, note: w.papers.chequeNote, required: true },
    { name: t.apply.docs.trade_licence, note: w.papers.onlyIfYouHave, required: false },
  ];
  const money = [w.money.deposit, w.money.limit, w.money.fee];
  const win = [
    { ...w.win.confirm, hours: AUCTION_POLICY.confirmHours },
    { ...w.win.check, hours: AUCTION_POLICY.pdiHours },
    { ...w.win.pay, hours: AUCTION_POLICY.paymentHours },
    { ...w.win.take, hours: null },
  ];
  const rules = [w.rules.finish, w.rules.strikes, w.rules.invoices];
  const questions = [w.faq.deposit, w.faq.gst, w.faq.newCars, w.faq.seeFirst, w.faq.approval];

  return (
    <div className="text-[1.0625rem] leading-relaxed">
      <p className="pb-3 font-semibold text-muted">{w.forDealers}</p>

      {/* The inspected car comes first; on a phone the drawing sits above the words. */}
      <section aria-labelledby="hero-title" className="overflow-hidden rounded-3xl bg-brand-50">
        <div className="grid grid-cols-1 items-center gap-2 p-5 md:grid-cols-[1.1fr_1fr] md:gap-8 md:p-10">
          <div className="min-w-0">
            <h1 id="hero-title" className={`break-words font-extrabold text-ink ${tamil ? 'text-[length:clamp(1.125rem,calc((100vw-4.5rem)/12.5),1.625rem)] md:text-[2.125rem]' : 'text-[2rem] leading-[1.1] md:text-[2.75rem]'}`}>
              {w.hero.title}
            </h1>
            <p className="mt-3 max-w-md text-[1.125rem] text-ink/80">{w.hero.lead}</p>
            <div className="mt-6 flex flex-col items-start gap-3">
              <Link href={joinHref} className={joinClass}>
                {joinLabel}
              </Link>
              {!isDealer && <p className="text-[0.9375rem] text-muted">{w.hero.free}</p>}
              <CallLink label={w.hero.call} />
            </div>
          </div>
          <figure className="order-first md:order-last">
            <CarDrawing label={w.hero.picture} />
            <figcaption className="mt-1 flex justify-center">
              <span className="inline-flex items-center gap-1.5 rounded-full bg-surface px-3 py-1 text-[0.9375rem] font-semibold text-brand-700">
                <TickIcon />
                {w.hero.checked}
              </span>
            </figcaption>
          </figure>
        </div>
      </section>

      <section aria-labelledby="why-title" className="mt-12 md:mt-16">
        <h2 id="why-title" className={h2}>
          {w.why.title}
        </h2>
        <ul className="mt-6 grid grid-cols-1 gap-6 md:grid-cols-2 md:gap-x-10 md:gap-y-8">
          {why.map((item) => (
            <li key={item.id} className="flex gap-4">
              <span className="grid h-12 w-12 shrink-0 place-items-center rounded-2xl bg-brand-50 text-brand-700" aria-hidden>
                {WHY_ICONS[item.id]}
              </span>
              <div className="min-w-0">
                <h3 className="font-bold">{item.title}</h3>
                <p className="mt-0.5 text-ink/80">{item.body}</p>
              </div>
            </li>
          ))}
        </ul>
      </section>

      {/* Starting is a real sequence, so the steps stand along a road like milestones. Papers sit beside them. */}
      <div className="mt-12 grid grid-cols-1 gap-12 md:mt-16 md:grid-cols-[1.2fr_1fr] md:gap-10">
        <section aria-labelledby="steps-title">
          <h2 id="steps-title" className={h2}>
            {w.steps.title}
          </h2>
          <p className="mt-1 text-muted">{w.steps.lead}</p>
          <ol className="mt-6">
            {steps.map((s, i) => (
              <li key={s.title} className="relative flex gap-4 pb-8 last:pb-0">
                {i < steps.length - 1 && <span aria-hidden className="absolute bottom-1 left-[1.375rem] top-[4.125rem] border-l-[3px] border-dashed border-brand-200" />}
                <Milestone n={i + 1} />
                <div className="min-w-0 pt-2.5">
                  <h3 className="font-bold">{s.title}</h3>
                  <p className="mt-0.5 text-ink/80">{s.body}</p>
                </div>
              </li>
            ))}
          </ol>
        </section>

        <section aria-labelledby="papers-title" className="self-start rounded-3xl border border-line bg-surface p-5 md:p-6">
          <h2 id="papers-title" className={h2}>
            {w.papers.title}
          </h2>
          <p className="mt-1 text-muted">{w.papers.lead}</p>
          <ul className="mt-4 divide-y divide-line">
            {papers.map((p) => (
              <li key={p.name} className="flex items-start gap-3 py-3">
                <span className={`mt-0.5 grid h-7 w-7 shrink-0 place-items-center rounded-full ${p.required ? 'bg-brand-500 text-white' : 'border-2 border-line'}`} aria-hidden>
                  {p.required ? <TickIcon /> : null}
                </span>
                <div className="min-w-0">
                  <p className="font-semibold">{p.name}</p>
                  {p.note && <p className="text-[0.9375rem] text-muted">{p.note}</p>}
                </div>
              </li>
            ))}
          </ul>
        </section>
      </div>

      <section aria-labelledby="money-title" className="mt-12 md:mt-16">
        <h2 id="money-title" className={h2}>
          {w.money.title}
        </h2>
        <dl className="mt-5 divide-y divide-line rounded-3xl border border-line bg-surface">
          {money.map((r, i) => (
            <div key={r.label} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 p-5 md:px-6">
              <dt className="font-bold">{r.label}</dt>
              {/* Rupee amounts stand out; words ("per car") stay at reading size so the label keeps its room. */}
              <dd className={`ml-auto text-right leading-tight ${r.amount.startsWith('₹') ? 'whitespace-nowrap text-[1.375rem] font-extrabold tabular-nums text-ink' : 'font-semibold text-muted'}`}>{r.amount}</dd>
              <dd className="max-w-xl basis-full text-ink/80">
                {r.body}
                {i === money.length - 1 && (
                  <a href={`tel:${HELP_PHONE.tel}`} className={`mt-1 block font-semibold text-brand-700 underline underline-offset-2 ${focusRing}`}>
                    {w.money.feeAsk}
                  </a>
                )}
              </dd>
            </div>
          ))}
        </dl>
      </section>

      <div className="mt-12 grid grid-cols-1 gap-12 md:mt-16 md:grid-cols-2 md:gap-10">
        <section aria-labelledby="win-title">
          <h2 id="win-title" className={h2}>
            {w.win.title}
          </h2>
          <p className="mt-1 text-muted">{w.win.lead}</p>
          <ol className="mt-6">
            {win.map((s, i) => (
              <li key={s.title} className="relative flex gap-4 pb-7 last:pb-0">
                {i < win.length - 1 && <span aria-hidden className="absolute bottom-0 left-[0.4375rem] top-6 w-0.5 bg-line" />}
                <span aria-hidden className="mt-2 h-4 w-4 shrink-0 rounded-full border-[3px] border-brand-500 bg-surface" />
                <div className="min-w-0">
                  <h3 className="font-bold">{s.title}</h3>
                  {s.hours !== null && (
                    <p className="mt-1 inline-flex items-center gap-1.5 rounded-full bg-amber-50 px-2.5 py-0.5 text-[0.9375rem] font-semibold text-amber-800">
                      <ClockIcon />
                      {w.win.within(s.hours)}
                    </p>
                  )}
                  <p className="mt-1 text-ink/80">{s.body}</p>
                </div>
              </li>
            ))}
          </ol>
        </section>

        <section aria-labelledby="rules-title" className="self-start rounded-3xl border border-amber-200 bg-amber-50/60 p-5 md:p-6">
          <h2 id="rules-title" className={h2}>
            {w.rules.title}
          </h2>
          <ul className="mt-4 space-y-5">
            {rules.map((r) => (
              <li key={r.title} className="flex gap-3">
                <svg viewBox="0 0 24 24" className="mt-0.5 h-7 w-7 shrink-0 text-amber-700" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                  <path d="M12 8v5m0 3.5v.5M10.3 3.9 2.4 18a2 2 0 0 0 1.7 3h15.8a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z" />
                </svg>
                <div className="min-w-0">
                  <h3 className="font-bold">{r.title}</h3>
                  <p className="mt-0.5 text-ink/80">{r.body}</p>
                </div>
              </li>
            ))}
          </ul>
        </section>
      </div>

      <section aria-labelledby="faq-title" className="mt-12 md:mt-16">
        <h2 id="faq-title" className={h2}>
          {w.faq.title}
        </h2>
        <div className="mt-4 divide-y divide-line border-y border-line">
          {questions.map((f) => (
            <Question key={f.q} q={f.q}>
              {f.a}
            </Question>
          ))}
          <Question q={w.faq.cities.q}>{cityList ? w.faq.cities.a(cityList) : w.faq.cities.unknown}</Question>
        </div>
      </section>

      <section aria-labelledby="closing-title" className="mt-12 rounded-3xl bg-brand-50 p-6 md:mt-16 md:p-10">
        <h2 id="closing-title" className={h2}>
          {w.closing.title}
        </h2>
        <p className="mt-1 text-ink/80">{w.closing.body}</p>
        <div className="mt-5 flex flex-col items-start gap-3 sm:flex-row sm:items-center sm:gap-6">
          <Link href={joinHref} className={joinClass}>
            {joinLabel}
          </Link>
          <CallLink label={w.hero.call} />
        </div>
      </section>
    </div>
  );
}

/** One question; the answer opens in place. */
function Question({ q, children }: { q: string; children: ReactNode }) {
  return (
    <details className="td-faq group">
      <summary className={`flex min-h-14 cursor-pointer list-none items-center justify-between gap-4 py-3 font-semibold [&::-webkit-details-marker]:hidden ${focusRing}`}>
        <span className="min-w-0">{q}</span>
        <svg viewBox="0 0 20 20" className="h-5 w-5 shrink-0 text-brand-600 transition-transform group-open:rotate-90 motion-reduce:transition-none" fill="currentColor" aria-hidden>
          <path d="M7 4l8 6-8 6z" />
        </svg>
      </summary>
      <p className="td-faq-answer max-w-2xl pb-4 text-ink/80">{children}</p>
    </details>
  );
}

/** The hero drawing: a car outline that draws itself once, then gets its green "inspected" tick. */
function CarDrawing({ label }: { label: string }) {
  const stroke = { fill: 'none', stroke: 'var(--color-brand-500)', strokeWidth: 3.5, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const };
  return (
    <svg viewBox="0 0 320 150" className="td-draw mx-auto block w-full max-w-sm" role="img" aria-label={label}>
      <path d="M14 132H306" stroke="var(--color-ink)" strokeOpacity="0.18" strokeWidth="2" strokeDasharray="14 10" strokeLinecap="round" fill="none" />
      <path
        data-draw=""
        pathLength={1}
        {...stroke}
        d="M30 110 L28 92 Q28 80 40 78 L92 72 L122 48 Q126 44 134 44 L196 44 Q204 44 210 50 L236 70 L280 76 Q292 78 294 90 L296 110 L262 110 A26 26 0 0 0 210 110 L110 110 A26 26 0 0 0 58 110 Z"
      />
      <path data-draw="late" pathLength={1} {...stroke} strokeWidth={2.5} d="M104 72 L128 52 Q130 50 136 50 L162 50 L162 72 Z M170 50 L194 50 Q200 50 204 54 L222 72 L170 72 Z" />
      <path data-draw="late" pathLength={1} {...stroke} strokeWidth={2.5} d="M166 78 V104 M282 86 H292" />
      <circle data-draw="late" pathLength={1} {...stroke} cx="84" cy="110" r="17" />
      <circle data-draw="late" pathLength={1} {...stroke} cx="236" cy="110" r="17" />
      <circle cx="84" cy="110" r="5" fill="var(--color-brand-500)" />
      <circle cx="236" cy="110" r="5" fill="var(--color-brand-500)" />
      <g className="td-tick">
        <circle cx="272" cy="34" r="22" fill="var(--color-brand-500)" />
        <path d="M262 34.5l6.5 6.5L283 27" fill="none" stroke="#fff" strokeWidth="4.5" strokeLinecap="round" strokeLinejoin="round" />
      </g>
    </svg>
  );
}

const iconProps = { viewBox: '0 0 24 24', className: 'h-6 w-6', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const };

const WHY_ICONS: Record<string, ReactNode> = {
  report: (
    <svg {...iconProps}>
      <path d="M9 5H7a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-2M9 5a2 2 0 0 0 2 2h2a2 2 0 0 0 2-2M9 5a2 2 0 0 1 2-2h2a2 2 0 0 1 2 2m-6 9 2 2 4-4" />
    </svg>
  ),
  key: (
    <svg {...iconProps}>
      <circle cx="15.5" cy="8.5" r="4.5" />
      <path d="M12.3 11.7 4 20m2.5-2.5 2.5 2.5M9 15l2 2" />
    </svg>
  ),
  phone: (
    <svg {...iconProps}>
      <rect x="6.5" y="2.5" width="11" height="19" rx="2.5" />
      <path d="M10.5 18.5h3M9.5 10l2 2 3.5-4" />
    </svg>
  ),
  papers: (
    <svg {...iconProps}>
      <path d="M7 3h7l5 5v13H7zM14 3v5h5M10 13h6M10 17h6" />
    </svg>
  ),
};
