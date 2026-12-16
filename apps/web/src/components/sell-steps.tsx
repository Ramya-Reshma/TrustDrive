'use client';

import type { CityView, MakeView, ModelView, VariantView } from '@trust-drive/contracts';
import { api, errorMessage } from '@trust-drive/web-kit/api';
import { Alert, Button, Field, Input, Spinner } from '@trust-drive/web-kit/ui';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { CarDrawing, CityDrawing, FuelDrawing, GearDrawing } from '@/components/sell-art';
import { FUELS, GEARBOXES, type SellDraft } from '@/lib/sell-draft';

const POPULAR_MAKES = ['maruti-suzuki', 'hyundai', 'tata', 'mahindra', 'honda', 'toyota', 'kia', 'renault', 'volkswagen', 'ford'];
/** Brands with a mark in public/brand/makes; the others show their name. */
const WITH_MARK = new Set(
  'maruti-suzuki hyundai tata honda toyota kia renault volkswagen skoda mahindra mg nissan ford chevrolet jeep citroen fiat mitsubishi tesla mercedes-benz bmw audi jaguar land-rover volvo mini porsche maserati bentley rolls-royce aston-martin lamborghini ferrari opel'.split(' '),
);
const THIS_YEAR = new Date().getFullYear();
const YEARS = Array.from({ length: THIS_YEAR - 1980 + 1 }, (_, i) => THIS_YEAR - i);
const plain = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
const matches = (name: string, typed: string) => plain(name).includes(plain(typed));

export interface StepProps {
  draft: SellDraft;
  /** Saves the answers and moves to the next open question. */
  pick: (change: Partial<SellDraft>) => void;
  /** Saves without moving on (questions with more than one part). */
  keep: (change: Partial<SellDraft>) => void;
}
/** What has to be asked again when the car itself changes. */
const NO_VARIANT = { variant: undefined, fuel: undefined, transmission: undefined };

interface List<T> {
  data?: T[];
  error?: string;
  again: () => void;
}
function useList<T>(path: string | null): List<T> {
  const [state, setState] = useState<{ path: string; data?: T[]; error?: string } | null>(null);
  const [tries, setTries] = useState(0);
  useEffect(() => {
    if (!path) return;
    let live = true;
    api<{ data: T[] }>(path)
      .then((r) => live && setState({ path, data: r.data }))
      .catch((err) => live && setState({ path, error: errorMessage(err) }));
    return () => {
      live = false;
    };
  }, [path, tries]);
  const current = state?.path === path ? state : null;
  return {
    data: current?.data,
    error: current?.error,
    again: () => {
      setState(null);
      setTries((n) => n + 1);
    },
  };
}
function ListState({ list }: { list: List<unknown> }) {
  if (!list.error) return <Spinner />;
  return (
    <div className="space-y-3">
      <Alert>{list.error}</Alert>
      <Button variant="secondary" onClick={list.again}>
        Try again
      </Button>
    </div>
  );
}

function Tile({ on, className = '', children, onClick }: { on?: boolean; className?: string; children: ReactNode; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-pressed={!!on}
      onClick={onClick}
      className={`flex min-h-14 items-center justify-center rounded-md border px-3 py-3 text-center text-lg text-sell-900 outline-none transition hover:bg-[#ebebeb] focus-visible:ring-2 focus-visible:ring-sell-500 ${on ? 'border-sell-500 bg-sell-50 font-medium hover:bg-sell-50' : 'border-transparent bg-sell-tile'} ${className}`}
    >
      {children}
    </button>
  );
}
function Group({ children }: { children: ReactNode }) {
  return <h2 className="pb-4 pt-7 uppercase text-[#555]">{children}</h2>;
}
function Search({ what, value, onChange }: { what: string; value: string; onChange: (v: string) => void }) {
  return (
    <div className="relative">
      <input
        type="search"
        value={value}
        placeholder={what}
        aria-label={what}
        onChange={(e) => onChange(e.target.value)}
        className="min-h-16 w-full rounded-lg border border-line pl-6 pr-16 text-lg outline-none placeholder:text-gray-400 focus:border-sell-500"
      />
      <svg viewBox="0 0 24 24" className="pointer-events-none absolute right-5 top-5 h-6 w-6 text-gray-400" fill="none" stroke="currentColor" strokeWidth={2.4} strokeLinecap="round" aria-hidden>
        <path d="M10.5 18a7.5 7.5 0 1 0 0-15 7.5 7.5 0 0 0 0 15ZM16 16l5 5" />
      </svg>
    </div>
  );
}
function TextLink({ children, onClick }: { children: ReactNode; onClick: () => void }) {
  return (
    <button type="button" className="mt-4 min-h-11 text-lg text-sell-500" onClick={onClick}>
      {children}
    </button>
  );
}

/** The way out when the list does not have it: type the name. */
function NotListed({ what, onPick, open: startOpen = false }: { what: string; onPick: (name: string) => void; open?: boolean }) {
  const [open, setOpen] = useState(startOpen);
  const [name, setName] = useState('');
  if (!open) return <TextLink onClick={() => setOpen(true)}>My {what} is not in the list</TextLink>;
  return (
    <form
      className={`flex w-full items-end gap-2 ${startOpen ? '' : 'mt-6'}`}
      onSubmit={(e) => {
        e.preventDefault();
        if (name.trim()) onPick(name.trim());
      }}
    >
      <div className="flex-1">
        <Field label={`Type the ${what}`}>
          <Input value={name} maxLength={60} autoFocus={!startOpen} onChange={(e) => setName(e.target.value)} />
        </Field>
      </div>
      <Button type="submit" className="bg-sell-500 hover:bg-sell-600 disabled:bg-sell-500/40" disabled={!name.trim()}>
        Next
      </Button>
    </form>
  );
}

export function BrandStep({ draft, pick }: StepProps) {
  const makes = useList<MakeView>('/public/catalog/makes');
  const [typed, setTyped] = useState('');
  if (!makes.data) return <ListState list={makes} />;
  // Another brand means another car: the model and what follows from it are asked again.
  const choose = (make: NonNullable<SellDraft['make']>) => pick(make.slug && make.slug === draft.make?.slug ? {} : { make, model: undefined, ...NO_VARIANT });
  const tile = (m: MakeView) => {
    const mark = WITH_MARK.has(m.slug);
    return (
      <Tile key={m.id} on={draft.make?.slug === m.slug} onClick={() => choose({ slug: m.slug, name: m.name })} className="h-32 flex-col gap-2">
        {mark && (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={`/brand/makes/${m.slug}.svg`} alt="" className="h-11 w-24 object-contain" />
        )}
        <span className={mark ? 'text-sm' : 'text-xl font-bold'}>{m.name}</span>
      </Tile>
    );
  };
  const grid = 'grid grid-cols-2 gap-3 min-[420px]:grid-cols-3 md:grid-cols-5 md:gap-6';
  const found = makes.data.filter((m) => matches(m.name, typed));
  const popular = POPULAR_MAKES.flatMap((s) => found.filter((m) => m.slug === s));
  const others = found.filter((m) => !POPULAR_MAKES.includes(m.slug));
  return (
    <>
      <Search what="Search your car brand" value={typed} onChange={setTyped} />
      {popular.length > 0 && <Group>Popular brands</Group>}
      <div className={grid}>{popular.map(tile)}</div>
      {others.length > 0 && <Group>Other brands</Group>}
      <div className={grid}>{others.map(tile)}</div>
      {!found.length && <p className="pt-6 text-muted">No brand matches “{typed}”.</p>}
      <NotListed what="brand" onPick={(name) => choose({ name })} />
    </>
  );
}

export function CityStep({ draft, pick }: StepProps) {
  const cities = useList<CityView>('/public/cities');
  const [typed, setTyped] = useState('');
  if (!cities.data) return <ListState list={cities} />;
  const found = cities.data.filter((c) => matches(c.name, typed));
  return (
    <>
      <Search what="Search your city" value={typed} onChange={setTyped} />
      <Group>Popular cities</Group>
      <div className="grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-line bg-line sm:grid-cols-3 md:grid-cols-6">
        {found.map((c) => {
          const on = draft.city?.slug === c.slug;
          return (
            <button
              key={c.id}
              type="button"
              aria-pressed={on}
              onClick={() => pick({ city: { slug: c.slug, name: c.name } })}
              className={`flex h-28 flex-col items-center justify-center gap-1 text-lg text-sell-900 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-sell-500 ${on ? 'bg-sell-50 font-semibold' : 'bg-white hover:bg-sell-50'}`}
            >
              <span className={on ? 'text-sell-500' : 'text-gray-500'}>
                <CityDrawing slug={c.slug} />
              </span>
              {c.name}
            </button>
          );
        })}
      </div>
      {!found.length && <p className="pt-6 text-muted">We are not in “{typed}” yet.</p>}
      <p className="pt-6 text-sm text-muted">These are the cities we work in today. If yours is not here, choose the nearest one.</p>
    </>
  );
}

export function YearStep({ draft, pick }: StepProps) {
  return (
    <div className="grid grid-cols-3 gap-3 md:gap-6">
      {YEARS.map((y) => (
        <Tile key={y} on={draft.year === y} onClick={() => pick(y === draft.year ? {} : { year: y, model: undefined, ...NO_VARIANT })} className="min-h-16 text-xl">
          {y}
        </Tile>
      ))}
    </div>
  );
}

export function ModelStep({ draft, pick }: StepProps) {
  const make = draft.make!;
  const models = useList<ModelView>(make.slug ? `/public/catalog/makes/${make.slug}/models` : null);
  const [typed, setTyped] = useState('');
  const [everything, setEverything] = useState(false);
  const choose = (model: NonNullable<SellDraft['model']>) => pick(model.id && model.id === draft.model?.id ? {} : { model, ...NO_VARIANT });
  const byName = (name: string) => choose({ name, fuels: [] });
  if (!make.slug) return <NotListed open what="model" onPick={byName} />;
  if (!models.data) return <ListState list={models} />;
  // A year either side: our years are when sales began and ended, which is not always when a car was made.
  const year = draft.year!;
  const inYear = models.data.filter((m) => (m.launch_year ?? 0) <= year + 1 && (m.discontinued_year ?? 9999) >= year - 1);
  const found = (everything || typed ? models.data : inYear).filter((m) => matches(m.name, typed));
  const popular = found.filter((m) => m.is_popular);
  const others = found.filter((m) => !m.is_popular);
  const take = (m: ModelView) => () => choose({ id: m.id, name: m.name, fuels: m.fuels });
  return (
    <>
      <Search what="Search your car model" value={typed} onChange={setTyped} />
      {popular.length > 0 && <Group>Popular {make.name} models</Group>}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4 md:gap-6">
        {popular.map((m) => (
          <Tile key={m.id} on={draft.model?.id === m.id} onClick={take(m)} className="h-32 flex-col gap-3">
            <CarDrawing body={m.body_type} className="w-24" />
            {m.name}
          </Tile>
        ))}
      </div>
      {others.length > 0 && <Group>{popular.length ? 'Other models' : `${make.name} models`}</Group>}
      <div className="grid grid-cols-2 gap-3 min-[420px]:grid-cols-3 md:grid-cols-8 md:gap-6">
        {others.map((m) => (
          <Tile key={m.id} on={draft.model?.id === m.id} onClick={take(m)} className="min-h-24 [overflow-wrap:anywhere]">
            {m.name}
          </Tile>
        ))}
      </div>
      {!found.length && <p className="pt-6 text-muted">{typed ? `No model matches “${typed}”.` : `We have no ${make.name} models from ${year}.`}</p>}
      <div className="flex flex-wrap gap-x-8">
        {!everything && !typed && inYear.length < models.data.length && <TextLink onClick={() => setEverything(true)}>Show models from all years</TextLink>}
        <NotListed what="model" onPick={byName} />
      </div>
    </>
  );
}

/** Fuel, then transmission, then the variant: one question in three parts. */
export function VariantStep({ draft, pick, keep }: StepProps) {
  const model = draft.model!;
  const variants = useList<VariantView>(model.id ? `/public/catalog/models/${model.id}/variants` : null);
  const [allFuels, setAllFuels] = useState(false);
  const variantPart = useRef<HTMLDivElement>(null);
  function chooseGearbox(transmission: NonNullable<SellDraft['transmission']>) {
    keep({ transmission });
    // The list starts below the fold of the card: bring it up once it is there.
    setTimeout(() => variantPart.current?.scrollIntoView({ block: 'start', behavior: 'smooth' }), 60);
  }
  const fuels = FUELS.filter(([k]) => allFuels || !model.fuels.length || model.fuels.includes(k) || k === draft.fuel);
  const electric = draft.fuel === 'electric';
  const gearboxes = electric ? GEARBOXES.filter(([k]) => k === 'automatic') : GEARBOXES;
  function chooseFuel(fuel: NonNullable<SellDraft['fuel']>) {
    // An electric car has no gearbox to ask about; going back to another fuel asks again.
    const transmission = fuel === 'electric' ? 'automatic' : electric ? undefined : draft.transmission;
    keep({ fuel, transmission });
  }
  return (
    <>
      {!draft.fuel && <Group>Select fuel type</Group>}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:gap-5">
        {fuels.map(([k, label]) => (
          <Tile key={k} on={draft.fuel === k} onClick={() => chooseFuel(k)} className={draft.fuel ? '' : 'h-32 flex-col gap-2'}>
            {!draft.fuel && <FuelDrawing fuel={k} />}
            {label}
          </Tile>
        ))}
      </div>
      {fuels.length < FUELS.length && !draft.fuel && <TextLink onClick={() => setAllFuels(true)}>My car uses another fuel</TextLink>}
      {draft.fuel && (
        <>
          {draft.transmission ? <div className="h-5" /> : <Group>Select transmission</Group>}
          <div className="grid grid-cols-2 gap-3 md:gap-5">
            {gearboxes.map(([k, label]) => (
              <Tile key={k} on={draft.transmission === k} onClick={() => chooseGearbox(k)} className={draft.transmission ? '' : 'h-32 flex-col gap-2'}>
                {!draft.transmission && <GearDrawing kind={k} />}
                {label}
              </Tile>
            ))}
          </div>
        </>
      )}
      {draft.fuel && draft.transmission && (
        <>
          <div ref={variantPart} className="flex scroll-mt-2 flex-wrap items-center justify-between gap-x-3">
            <Group>Select variant</Group>
            <TextLink onClick={() => pick({ variant: { name: null } })}>I don&apos;t know my variant ›</TextLink>
          </div>
          {model.id && !variants.data && <ListState list={variants} />}
          <div className="grid gap-6">
            {variants.data?.map((v) => (
              <Tile key={v.id} on={draft.variant?.id === v.id} onClick={() => pick({ variant: { id: v.id, name: v.name } })} className="min-h-16 text-xl">
                {v.name}
              </Tile>
            ))}
          </div>
          <NotListed what="variant" onPick={(name) => pick({ variant: { name } })} />
        </>
      )}
    </>
  );
}

export function Choices({ items }: { items: { key: string; label: string; on: boolean; pick: () => void }[] }) {
  return (
    <div className="grid gap-4 md:gap-6">
      {items.map((i) => (
        <Tile key={i.key} on={i.on} onClick={i.pick} className="min-h-16 text-xl">
          {i.label}
        </Tile>
      ))}
    </div>
  );
}
