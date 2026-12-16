'use client';

import type { CarDetails, CarFeature, ListingDetail } from '@trust-drive/contracts';
import { COMMERCE_POLICY, formatINR } from '@trust-drive/domain';
import { Button, Card } from '@trust-drive/web-kit/ui';
import { useEffect, useRef, useState, type ReactNode } from 'react';

export function Icon({ d, className = 'h-6 w-6' }: { d: string; className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d={d} />
    </svg>
  );
}

const CHECK = 'M5 13l4 4L19 7';
const I = {
  shield: 'M12 3l7 3v5c0 4.5-3 8.4-7 10-4-1.6-7-5.5-7-10V6l7-3zM9 12l2 2 4-4',
  road: 'M7 21 10 3M17 21 14 3M12 5v2M12 11v2M12 17v2',
  person: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm-7 9a7 7 0 0 1 14 0',
  doc: 'M7 3h7l4 4v14H7zM14 3v4h4M10 12h5M10 16h5',
  engine: 'M4 10v6M4 13h3M7 9h3l1-2h5v2l2 1h2v6h-2l-2 2h-6l-3-3zM11 7V5M9 5h5',
  gear: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.2 2.2M16.2 16.2l2.2 2.2M5.6 18.4l2.2-2.2M16.2 7.8l2.2-2.2',
  seat: 'M8 3h4l1 10h4a2 2 0 0 1 2 2v2H9zM9 17l-1 4M17 17v4',
  car: 'M4 16v-4l2-5h12l2 5v4zM4 12h16M7 16v2M17 16v2M7 14h1M16 14h1',
  tyre: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6ZM12 3v6M12 15v6M3 12h6M15 12h6',
  wheel: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18ZM12 14a2 2 0 1 0 0-4 2 2 0 0 0 0 4ZM3.5 10h6.7M13.8 10h6.7M12 14v7',
  rupee: 'M7 4h10M7 8h10M7 4h3a4 4 0 0 1 0 8H7l7 8',
  gauge: 'M4 18a9 9 0 1 1 16 0zM12 14l4-5',
  bag: 'M5 8h14v12H5zM9 8V5h6v3M9 12v4M15 12v4',
  calendar: 'M4 6h16v15H4zM4 10h16M8 3v4M16 3v4',
};

export function Section({ id, title, intro, children }: { id: string; title: string; intro?: string; children: ReactNode }) {
  return (
    <section id={id} className="scroll-mt-32">
      <h2 className="text-xl font-bold">{title}</h2>
      {intro && <p className="mt-0.5 text-sm text-muted">{intro}</p>}
      <div className="mt-3">{children}</div>
    </section>
  );
}

/** Links to the sections of the page; the one being read is underlined. */
export function SectionTabs({ tabs }: { tabs: { id: string; label: string }[] }) {
  const [active, setActive] = useState(tabs[0]?.id);
  const ids = tabs.map((t) => t.id).join();
  useEffect(() => {
    const read = () => {
      const all = ids.split(',');
      const past = all.filter((id) => (document.getElementById(id)?.getBoundingClientRect().top ?? Infinity) < 180);
      setActive(past[past.length - 1] ?? all[0]);
    };
    read();
    window.addEventListener('scroll', read, { passive: true });
    return () => window.removeEventListener('scroll', read);
  }, [ids]);
  return (
    <nav aria-label="Sections of this page" className="sticky top-14 z-10 -mx-4 overflow-x-auto border-b border-line bg-canvas px-4 lg:mx-0 lg:px-0">
      <ul className="flex gap-1 whitespace-nowrap text-sm">
        {tabs.map((t) => (
          <li key={t.id}>
            <a
              href={`#${t.id}`}
              aria-current={active === t.id ? 'true' : undefined}
              className={`block border-b-2 px-3 py-3 ${active === t.id ? 'border-brand-600 font-semibold text-brand-700' : 'border-transparent text-muted hover:text-ink'}`}
            >
              {t.label}
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}

const ordinal = (n: number) => `${n}${n === 1 ? 'st' : n === 2 ? 'nd' : n === 3 ? 'rd' : 'th'}`;
const month = (ym: string) => new Date(`${ym}-15T00:00:00Z`).toLocaleDateString('en-IN', { month: 'short', year: 'numeric', timeZone: 'UTC' });
const thisMonth = () => new Date().toISOString().slice(0, 7);
const cap = (s: string | null) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : null);
const INSURANCE = { comprehensive: 'Comprehensive', third_party: 'Third party', zero_dep: 'Zero depreciation', expired: 'Expired' };

type Row = [string, ReactNode];
const filled = (rows: Row[]) => rows.filter(([, v]) => v !== null && v !== undefined && v !== '' && v !== false);

/** Up to four reasons, each one a fact we hold about this car. */
export function ReasonsToBuy({ car }: { car: ListingDetail }) {
  const d = car.details;
  const reasons = [{ icon: I.shield, title: `Scored ${car.score.toFixed(1)} out of 10`, body: 'Checked by a Trust Drive inspector. The full report is below.' }];
  if (car.lowest_km_among) {
    reasons.push({ icon: I.road, title: `Least driven ${car.fuel} car in ${car.city}`, body: `Among the ${car.lowest_km_among} ${car.fuel} cars we list in the city.` });
  }
  if (d?.owner_number === 1) reasons.push({ icon: I.person, title: 'Only one owner so far', body: 'You will be the second owner.' });
  if (d?.insurance_valid_month && d.insurance_valid_month > thisMonth() && d.insurance_type !== 'expired') {
    reasons.push({ icon: I.doc, title: `Insured until ${month(d.insurance_valid_month)}`, body: `${d.insurance_type ? INSURANCE[d.insurance_type] : 'Existing'} cover.` });
  }
  return (
    <Section id="reasons" title="Reasons to buy">
      <ul className="divide-y divide-line">
        {reasons.map((r) => (
          <li key={r.title} className="flex items-center gap-4 py-3">
            <span className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-brand-50 text-brand-700">
              <Icon d={r.icon} />
            </span>
            <div>
              <p className="font-semibold">{r.title}</p>
              <p className="text-sm text-muted">{r.body}</p>
            </div>
          </li>
        ))}
      </ul>
    </Section>
  );
}

function Facts({ rows }: { rows: Row[] }) {
  return (
    <dl className="grid grid-cols-2 gap-x-6 sm:grid-cols-3">
      {rows.map(([k, v]) => (
        <div key={k} className="border-b border-line py-3">
          <dt className="text-sm text-muted">{k}</dt>
          <dd className="font-semibold">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

export function Overview({ car }: { car: ListingDetail }) {
  const d = car.details;
  const made = car.year && d?.mfg_month ? month(`${car.year}-${String(d.mfg_month).padStart(2, '0')}`) : car.year;
  const differs = car.year && d?.registered_month && Number(d.registered_month.slice(0, 4)) !== car.year;
  return (
    <Section id="overview" title="Car overview">
      <Card>
        {differs && <p className="mb-2 rounded-xl bg-canvas px-3 py-2 text-sm">This car was made and registered in different years.</p>}
        <Facts
          rows={filled([
            ['Made in', made],
            ['Registered in', d?.registered_month && month(d.registered_month)],
            ['Fuel', car.fuel && `${cap(car.fuel)}${d?.emission_norm ? ` (${d.emission_norm})` : ''}`],
            ['Km driven', car.km !== null && `${car.km.toLocaleString('en-IN')} km`],
            ['Gearbox', cap(car.transmission)],
            ['Owner', d?.owner_number && `${ordinal(d.owner_number)} owner`],
            ['Insurance', d?.insurance_type && INSURANCE[d.insurance_type]],
            ['Insured until', d?.insurance_type !== 'expired' && d?.insurance_valid_month && month(d.insurance_valid_month)],
            ['RTO', car.rto_code],
            ['Registration', car.registration_masked],
            ['Car location', car.hub ? `${car.hub}, ${car.city}` : car.city],
          ])}
        />
      </Card>
    </Section>
  );
}

const AREA: Record<string, { icon: string; hint: string }> = {
  core: { icon: I.engine, hint: 'The main parts that move the car' },
  supporting: { icon: I.gear, hint: 'Systems that keep the engine running' },
  interiors: { icon: I.seat, hint: 'Seats, AC, audio and controls' },
  exteriors: { icon: I.car, hint: 'Panels, glass and lights' },
  wear: { icon: I.gauge, hint: 'Parts that wear with use' },
  test_drive: { icon: I.wheel, hint: 'How it drives on the road' },
  tyres: { icon: I.tyre, hint: 'Tread left on each tyre' },
};
function rating(score: number) {
  if (score >= 8.5) return { word: 'Excellent', colour: 'bg-emerald-700' };
  if (score >= 7) return { word: 'Good', colour: 'bg-brand-600' };
  if (score >= 5) return { word: 'Average', colour: 'bg-amber-700' };
  return { word: 'Poor', colour: 'bg-red-700' };
}

/** Scores by area; the complete report (children) opens in a window. */
export function QualityReport({ car, children }: { car: ListingDetail; children: ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const r = car.report;
  const on = new Date(r.inspected_at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
  return (
    <Section id="report" title="Quality report" intro={`Inspected by Trust Drive on ${on}. Overall score ${r.overall_score.toFixed(1)} out of 10.`}>
      {r.red_flags.length === 0 && (
        <p className="mb-3 inline-flex items-center gap-2 rounded-full border border-line bg-surface px-4 py-2 text-sm">
          <Icon d={CHECK} className="h-4 w-4 text-brand-600" />
          No serious problems found
        </p>
      )}
      <Card>
        <ul className="grid gap-x-8 sm:grid-cols-2">
          {r.sections.map((s) => {
            const { word, colour } = rating(s.score);
            const area = AREA[s.code];
            return (
              <li key={s.code} className="flex items-center gap-3 border-b border-line py-4">
                <Icon d={area?.icon ?? I.shield} className="h-7 w-7 shrink-0 text-brand-700" />
                <div className="min-w-0 flex-1">
                  <p className="font-semibold leading-snug">{s.label}</p>
                  {area && <p className="text-sm text-muted">{area.hint}</p>}
                </div>
                <div className="w-16 shrink-0 text-center">
                  <span className={`inline-block rounded-full px-3 py-0.5 text-sm font-bold text-white ${colour}`}>{s.score.toFixed(1)}</span>
                  <p className="mt-0.5 text-xs">{word}</p>
                </div>
              </li>
            );
          })}
        </ul>
        <div className="mt-4 text-center">
          <Button className="w-full sm:w-72" onClick={() => dialog.current?.showModal()}>
            View full report
          </Button>
        </div>
      </Card>
      <dialog
        ref={dialog}
        aria-label="Full inspection report"
        onClick={(e) => e.target === dialog.current && dialog.current?.close()}
        className="m-auto max-h-[85dvh] w-[min(40rem,calc(100vw-2rem))] overflow-y-auto rounded-2xl bg-surface p-0 backdrop:bg-black/50"
      >
        <form method="dialog" className="sticky top-0 flex justify-end border-b border-line bg-surface p-2">
          <button className="min-h-11 rounded-xl px-4 text-sm font-semibold hover:bg-canvas">Close</button>
        </form>
        {children}
      </dialog>
    </Section>
  );
}

/** What every buyer gets. Only things Trust Drive already does: add a card here once a new promise is real. */
export function Benefits({ car }: { car: ListingDetail }) {
  const items = [
    { icon: I.shield, title: 'Inspected car', body: 'With a full report' },
    { icon: I.wheel, title: 'Free test drive', body: 'Pick a day and time' },
    { icon: I.doc, title: 'Paperwork handled', body: 'We do the RC transfer' },
  ];
  if (car.channel === 'retail') {
    items.push(
      { icon: I.rupee, title: 'Fixed price', body: 'No haggling' },
      { icon: I.calendar, title: 'Refundable booking', body: `${formatINR(COMMERCE_POLICY.reservationDepositPaise)} holds the car` },
    );
  }
  return (
    <Section id="benefits" title="Trust Drive benefits">
      <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-5">
        {items.map((b) => (
          <li key={b.title} className="rounded-2xl border border-line bg-gradient-to-b from-surface to-brand-50 p-4 text-center">
            <p className="font-semibold leading-snug">{b.title}</p>
            <p className="mt-1 text-sm text-muted">{b.body}</p>
            <Icon d={b.icon} className="mx-auto mt-4 h-12 w-12 text-brand-600" />
          </li>
        ))}
      </ul>
    </Section>
  );
}

const SPEC_ICON: Record<string, string> = { Mileage: I.gauge, 'Boot space': I.bag, 'Engine size': I.engine };

export function Specifications({ car, d }: { car: ListingDetail; d: CarDetails }) {
  const [all, setAll] = useState(false);
  const top = filled([
    ['Mileage', d.mileage_kmpl && `${d.mileage_kmpl} kmpl`],
    ['Boot space', d.boot_litres && `${d.boot_litres} litres`],
    ['Engine size', d.engine_cc && `${d.engine_cc} cc`],
  ]);
  const rest = filled([
    ['Power', d.power_bhp && `${d.power_bhp} bhp`],
    ['Torque', d.torque_nm && `${d.torque_nm} Nm`],
    ['Gearbox', d.gearbox_type ?? cap(car.transmission)],
    ['Seats', d.seats],
    ['Fuel tank', d.fuel_tank_litres && `${d.fuel_tank_litres} litres`],
    ['Emission standard', d.emission_norm],
  ]);
  return (
    <Section id="specs" title="Car specifications">
      <Card>
        <dl className="grid gap-4 sm:grid-cols-3">
          {top.map(([k, v]) => (
            <div key={k} className="flex items-center gap-3">
              <Icon d={SPEC_ICON[k]!} className="h-8 w-8 shrink-0 text-brand-600" />
              <div>
                <dt className="text-sm text-muted">{k}</dt>
                <dd className="text-lg font-semibold">{v}</dd>
              </div>
            </div>
          ))}
        </dl>
        {all && (
          <div className="mt-3 border-t border-line">
            <Facts rows={rest} />
          </div>
        )}
        {rest.length > 0 && (
          <div className="mt-4 flex justify-end">
            <Button variant="secondary" aria-expanded={all} onClick={() => setAll(!all)}>
              {all ? 'Show less' : 'View all specifications'}
            </Button>
          </div>
        )}
      </Card>
    </Section>
  );
}

const CATEGORY: [CarFeature['category'], string][] = [
  ['safety', 'Safety'],
  ['comfort', 'Comfort and convenience'],
  ['entertainment', 'Music and phone'],
  ['exterior', 'Exterior'],
];

export function Features({ features }: { features: CarFeature[] }) {
  const [all, setAll] = useState(false);
  const top = features.filter((f) => f.is_top);
  // Nothing marked as a top feature: show the whole list.
  const list = all || !top.length ? features : top;
  const groups = CATEGORY.map(([code, label]) => ({ label, items: list.filter((f) => f.category === code) })).filter((g) => g.items.length);
  if (!groups.length) return null;
  return (
    <Section id="features" title="Top features of this car">
      <Card>
        <div className="grid gap-6 sm:grid-cols-2 xl:grid-cols-3">
          {groups.map((g) => (
            <div key={g.label}>
              <h3 className="text-sm font-semibold text-muted">{g.label}</h3>
              <ul className="mt-2 space-y-2.5">
                {g.items.map((f) => (
                  <li key={f.name} className="flex gap-2.5 font-medium">
                    <Icon d={CHECK} className="mt-0.5 h-5 w-5 shrink-0 text-brand-600" />
                    {f.name}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
        {(all || list.length < features.length) && (
          <div className="mt-4 flex justify-end">
            <Button variant="secondary" aria-expanded={all} onClick={() => setAll(!all)}>
              {all ? 'Show less' : `View all ${features.length} features`}
            </Button>
          </div>
        )}
      </Card>
    </Section>
  );
}
