'use client';

import type { DealerView } from '@trust-drive/contracts';
import Link from 'next/link';
import { useEffect, useState, type ReactNode } from 'react';
import { api } from '@trust-drive/web-kit/api';
import { useSession } from '@trust-drive/web-kit/session';
import { CITY_TA, COPY, LANGS, PARTNER_HELP_PHONE, type Lang } from './copy';

const LANG_KEY = 'td_partner_lang';

const focusRing = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-600';
// brand-600, not 500: white text on it passes WCAG AA contrast.
const joinClass = `inline-flex min-h-12 items-center justify-center rounded-xl bg-brand-600 px-5 py-2 text-center text-[1.0625rem] font-semibold text-white hover:bg-brand-700 ${focusRing}`;

/** Trust Partners: the public page that explains to a dealer what joining means, before any sign-in. */
export function PartnersLanding() {
  const [lang, setLang] = useState<Lang>('en');
  const t = COPY[lang];
  const ta = lang === 'ta';

  // A choice made earlier wins; otherwise a phone set to Tamil starts in Tamil.
  useEffect(() => {
    try {
      const saved = localStorage.getItem(LANG_KEY);
      if (saved === 'en' || saved === 'ta') return setLang(saved);
    } catch {
      /* storage unavailable */
    }
    if (navigator.languages?.some((l) => l.toLowerCase().startsWith('ta'))) setLang('ta');
  }, []);
  function choose(next: Lang) {
    setLang(next);
    try {
      localStorage.setItem(LANG_KEY, next);
    } catch {
      /* storage unavailable: the choice lasts for this visit */
    }
  }

  // Signed-in dealers go straight to their dealer page; everyone else signs in first and lands on the application.
  const { me } = useSession();
  const [isDealer, setIsDealer] = useState(false);
  useEffect(() => {
    if (!me || me.is_staff) return;
    api<{ data: DealerView | null }>('/me/dealer')
      .then((r) => setIsDealer(!!r.data))
      .catch(() => undefined);
  }, [me]);
  const joinHref = me ? '/dealer' : '/login?next=/dealer';
  const joinLabel = isDealer ? t.hero.open : t.hero.join;

  const [cities, setCities] = useState<{ slug: string; name: string }[] | null>(null);
  useEffect(() => {
    api<{ data: { slug: string; name: string }[] }>('/public/cities')
      .then((r) => setCities(r.data))
      .catch(() => setCities([]));
  }, []);
  const cityList = cities?.map((c) => (ta ? (CITY_TA[c.slug] ?? c.name) : c.name)).join(', ');

  const h2 = `font-bold text-ink ${ta ? 'text-[1.375rem]' : 'text-[1.625rem] leading-tight'}`;

  return (
    <div lang={ta ? 'ta' : 'en-IN'} className="partners mx-auto max-w-4xl text-[1.0625rem] leading-relaxed">
      <div className="flex flex-wrap items-center justify-between gap-3 pb-4">
        <div className="flex-1 basis-36">
          <p className="whitespace-nowrap text-xl font-extrabold leading-tight text-brand-700">{t.programme}</p>
          <p className="text-[0.9375rem] leading-snug text-muted">{t.forDealers}</p>
        </div>
        <div role="group" aria-label={t.langGroup} className="inline-flex shrink-0 rounded-full border border-line bg-surface p-1">
          {LANGS.map((l) => (
            <button
              key={l.id}
              type="button"
              lang={l.id === 'ta' ? 'ta' : 'en'}
              aria-pressed={lang === l.id}
              onClick={() => choose(l.id)}
              className={`min-h-11 rounded-full px-4 text-[0.9375rem] font-semibold ${l.id === 'ta' ? 'font-tamil' : ''} ${lang === l.id ? 'bg-ink text-white' : 'text-ink hover:bg-canvas'} ${focusRing}`}
            >
              {l.label}
            </button>
          ))}
        </div>
      </div>

      {/* Hero: the inspected car comes first; on a phone the drawing sits above the words. */}
      <section aria-labelledby="partners-title" className="overflow-hidden rounded-3xl bg-brand-50">
        <div className="grid grid-cols-1 items-center gap-2 p-5 md:grid-cols-[1.1fr_1fr] md:gap-8 md:p-10">
          <div className="min-w-0">
            <h1 id="partners-title" className={`break-words font-extrabold text-ink ${ta ? 'text-[length:clamp(1.125rem,calc((100vw-4.5rem)/12.5),1.625rem)] md:text-[2.125rem]' : 'text-[2rem] leading-[1.1] md:text-[2.75rem]'}`}>
              {t.hero.title}
            </h1>
            <p className="mt-3 max-w-md text-[1.125rem] text-ink/80">{t.hero.lead}</p>
            <div className="mt-6 flex flex-col items-start gap-3">
              <Link href={joinHref} className={joinClass}>
                {joinLabel}
              </Link>
              {!isDealer && <p className="text-[0.9375rem] text-muted">{t.hero.free}</p>}
              <CallLink label={t.hero.call} />
            </div>
          </div>
          <figure className="order-first md:order-last">
            <CarDrawing label={t.hero.picture} />
            <figcaption className="mt-1 flex justify-center">
              <span className="inline-flex items-center gap-1.5 rounded-full bg-surface px-3 py-1 text-[0.9375rem] font-semibold text-brand-700">
                <TickIcon className="h-4 w-4" />
                {t.hero.checked}
              </span>
            </figcaption>
          </figure>
        </div>
      </section>

      <section aria-labelledby="why-title" className="mt-12 md:mt-16">
        <h2 id="why-title" className={h2}>
          {t.why.title}
        </h2>
        <ul className="mt-6 grid grid-cols-1 gap-6 md:grid-cols-2 md:gap-x-10 md:gap-y-8">
          {t.why.items.map((item) => (
            <li key={item.icon} className="flex gap-4">
              <span className="grid h-12 w-12 shrink-0 place-items-center rounded-2xl bg-brand-50 text-brand-700" aria-hidden>
                {WHY_ICONS[item.icon]}
              </span>
              <div>
                <h3 className="font-bold">{item.title}</h3>
                <p className="mt-0.5 text-ink/80">{item.body}</p>
              </div>
            </li>
          ))}
        </ul>
      </section>

      {/* Starting is a real sequence, so the steps stand along a road like milestones. Papers sit beside step 2. */}
      <div className="mt-12 grid grid-cols-1 gap-12 md:mt-16 md:grid-cols-[1.2fr_1fr] md:gap-10">
        <section aria-labelledby="steps-title">
          <h2 id="steps-title" className={h2}>
            {t.steps.title}
          </h2>
          <p className="mt-1 text-muted">{t.steps.lead}</p>
          <ol className="mt-6">
            {t.steps.items.map((s, i) => (
              <li key={s.title} className="relative flex gap-4 pb-8 last:pb-0">
                {i < t.steps.items.length - 1 && <span aria-hidden className="absolute bottom-1 left-[22px] top-[66px] border-l-[3px] border-dashed border-brand-200" />}
                <Milestone n={i + 1} />
                <div className="pt-2.5">
                  <h3 className="font-bold">{s.title}</h3>
                  <p className="mt-0.5 text-ink/80">{s.body}</p>
                </div>
              </li>
            ))}
          </ol>
        </section>

        <section aria-labelledby="papers-title" className="self-start rounded-3xl border border-line bg-surface p-5 md:p-6">
          <h2 id="papers-title" className={h2}>
            {t.papers.title}
          </h2>
          <p className="mt-1 text-muted">{t.papers.lead}</p>
          <ul className="mt-4 divide-y divide-line">
            {t.papers.items.map((p) => (
              <li key={p.name} className="flex items-start gap-3 py-3">
                <span className={`mt-0.5 grid h-7 w-7 shrink-0 place-items-center rounded-full ${p.required ? 'bg-brand-500 text-white' : 'border-2 border-line text-muted'}`} aria-hidden>
                  {p.required ? <TickIcon className="h-4 w-4" /> : null}
                </span>
                <div>
                  <p className="font-semibold">{p.name}</p>
                  {(p.note || !p.required) && <p className="text-[0.9375rem] text-muted">{p.note ?? t.papers.optional}</p>}
                </div>
              </li>
            ))}
          </ul>
        </section>
      </div>

      <section aria-labelledby="money-title" className="mt-12 md:mt-16">
        <h2 id="money-title" className={h2}>
          {t.money.title}
        </h2>
        <dl className="mt-5 divide-y divide-line rounded-3xl border border-line bg-surface">
          {t.money.rows.map((r, i) => (
            <div key={r.label} className="grid grid-cols-[1fr_auto] items-baseline gap-x-4 gap-y-1 p-5 md:px-6">
              <dt className="font-bold">{r.label}</dt>
              {/* Rupee amounts stand out; words ("per car") stay at reading size so the label beside them keeps its room. */}
              <dd className={`whitespace-nowrap text-right leading-tight text-ink ${r.amount.startsWith('₹') ? 'text-[1.375rem] font-extrabold tabular-nums' : 'font-semibold text-muted'}`}>{r.amount}</dd>
              <dd className="col-span-2 max-w-xl text-ink/80">
                {r.body}
                {i === t.money.rows.length - 1 && (
                  <>
                    {' '}
                    <a href={`tel:${PARTNER_HELP_PHONE.tel}`} className={`font-semibold text-brand-700 underline underline-offset-2 ${focusRing}`}>
                      {t.money.feeAsk}
                    </a>
                  </>
                )}
              </dd>
            </div>
          ))}
        </dl>
      </section>

      <div className="mt-12 grid grid-cols-1 gap-12 md:mt-16 md:grid-cols-2 md:gap-10">
        <section aria-labelledby="win-title">
          <h2 id="win-title" className={h2}>
            {t.win.title}
          </h2>
          <p className="mt-1 text-muted">{t.win.lead}</p>
          <ol className="mt-6">
            {t.win.items.map((w, i) => (
              <li key={w.title} className="relative flex gap-4 pb-7 last:pb-0">
                {i < t.win.items.length - 1 && <span aria-hidden className="absolute bottom-0 left-[7px] top-6 w-0.5 bg-line" />}
                <span aria-hidden className="mt-2 h-4 w-4 shrink-0 rounded-full border-[3px] border-brand-500 bg-surface" />
                <div>
                  <h3 className="font-bold">{w.title}</h3>
                  {w.hours !== null && (
                    <p className="mt-1 inline-flex items-center gap-1.5 rounded-full bg-amber-50 px-2.5 py-0.5 text-[0.9375rem] font-semibold text-amber-800">
                      <ClockIcon className="h-4 w-4" />
                      {t.win.within(w.hours)}
                    </p>
                  )}
                  <p className="mt-1 text-ink/80">{w.body}</p>
                </div>
              </li>
            ))}
          </ol>
        </section>

        <section aria-labelledby="rules-title" className="self-start rounded-3xl border border-amber-200 bg-amber-50/60 p-5 md:p-6">
          <h2 id="rules-title" className={h2}>
            {t.rules.title}
          </h2>
          <ul className="mt-4 space-y-5">
            {t.rules.items.map((r) => (
              <li key={r.title} className="flex gap-3">
                <span aria-hidden className="mt-0.5 grid h-7 w-7 shrink-0 place-items-center rounded-full bg-amber-100 text-[0.9375rem] font-extrabold text-amber-800">
                  !
                </span>
                <div>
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
          {t.faq.title}
        </h2>
        <div className="mt-4 divide-y divide-line border-y border-line">
          {t.faq.items.map((f) => (
            <Question key={f.q} q={f.q}>
              {f.a}
            </Question>
          ))}
          <Question q={t.faq.citiesQ}>{cityList ? t.faq.citiesA(cityList) : t.faq.citiesUnknown}</Question>
        </div>
      </section>

      <section aria-labelledby="closing-title" className="mt-12 rounded-3xl bg-brand-50 p-6 md:mt-16 md:p-10">
        <h2 id="closing-title" className={h2}>
          {t.closing.title}
        </h2>
        <p className="mt-1 text-ink/80">{t.closing.body}</p>
        <div className="mt-5 flex flex-col items-start gap-3 sm:flex-row sm:items-center sm:gap-6">
          <Link href={joinHref} className={joinClass}>
            {joinLabel}
          </Link>
          <CallLink label={t.hero.call} />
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
        <span>{q}</span>
        <svg viewBox="0 0 20 20" className="h-5 w-5 shrink-0 text-brand-600 transition-transform group-open:rotate-90 motion-reduce:transition-none" fill="currentColor" aria-hidden>
          <path d="M7 4l8 6-8 6z" />
        </svg>
      </summary>
      <p className="td-faq-answer max-w-2xl pb-4 text-ink/80">{children}</p>
    </details>
  );
}

/** A quiet "Call us" text link with a phone icon, never a big button. */
function CallLink({ label }: { label: string }) {
  return (
    <a href={`tel:${PARTNER_HELP_PHONE.tel}`} className={`inline-flex min-h-11 items-center gap-2 rounded-lg text-[0.9375rem] font-semibold text-brand-700 hover:underline ${focusRing}`}>
      <svg viewBox="0 0 24 24" className="h-5 w-5 shrink-0" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2" />
      </svg>
      <span>
        {label} <span className="whitespace-nowrap font-normal text-muted">{PARTNER_HELP_PHONE.display}</span>
      </span>
    </a>
  );
}

/** Indian state-highway milestone: white stone, green dome, the step number where the kilometres would be. */
function Milestone({ n }: { n: number }) {
  return (
    <svg viewBox="0 0 48 64" className="h-16 w-12 shrink-0" aria-hidden>
      <path d="M6 26a18 18 0 0 1 36 0v34H6z" fill="var(--color-surface)" />
      <path d="M6 26a18 18 0 0 1 36 0v5H6z" fill="var(--color-brand-500)" />
      <path d="M6 26a18 18 0 0 1 36 0v34H6z" fill="none" stroke="var(--color-ink)" strokeOpacity="0.2" strokeWidth="2" />
      <path d="M2 61h44" stroke="var(--color-ink)" strokeOpacity="0.25" strokeWidth="2" strokeLinecap="round" />
      <text x="24" y="52" textAnchor="middle" fontSize="19" fontWeight="800" fill="var(--color-ink)" fontFamily="var(--font-sans)">
        {n}
      </text>
    </svg>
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

function TickIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} fill="none" stroke="currentColor" strokeWidth={3} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M5 12.5l4.5 4.5L19 7.5" />
    </svg>
  );
}

function ClockIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3 2" />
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
