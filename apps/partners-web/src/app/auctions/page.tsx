'use client';

import type { DealerAuctionView } from '@trust-drive/contracts';
import { api } from '@trust-drive/web-kit/api';
import { Alert, Button, Field, Input, Select } from '@trust-drive/web-kit/ui';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AuctionCard } from '@/components/auction-card';
import { Loading } from '@/components/loading';
import { useLang } from '@/i18n';
import { placeName } from '@trust-drive/partners-kit/format';
import { useNow, useSignedIn } from '@/lib/hooks';

const TABS = ['live', 'upcoming', 'my_bids', 'won', 'lost', 'watching'] as const;
type Tab = (typeof TABS)[number];
const SORTS = ['ending_soonest', 'newest', 'price_low', 'price_high'] as const;
const FUELS = ['petrol', 'diesel', 'cng', 'electric', 'hybrid'];
const GEARS = ['manual', 'automatic'];
const BODIES = ['hatchback', 'sedan', 'suv', 'muv', 'coupe', 'convertible'];
const EMPTY = { make: '', model: '', year_from: '', year_to: '', max_km: '', min_score: '', fuel: '', transmission: '', body_type: '', city: '', price_min: '', price_max: '' };
type Filters = typeof EMPTY;
type Option = { slug: string; name: string };

export default function AuctionsPage() {
  return (
    <Suspense fallback={<Loading />}>
      <Auctions />
    </Suspense>
  );
}

/** The dealer's car list: six lists, a filter sheet and cards with the time left. */
function Auctions() {
  const router = useRouter();
  const asked = useSearchParams().get('tab');
  const tab: Tab = TABS.find((x) => x === asked) ?? 'live';
  const me = useSignedIn(`/auctions?tab=${tab}`);
  const { t, error } = useLang();
  const now = useNow();
  const [filters, setFilters] = useState<Filters>(EMPTY);
  const [sort, setSort] = useState<(typeof SORTS)[number]>('ending_soonest');
  const [cards, setCards] = useState<DealerAuctionView[] | null>(null);
  const [failed, setFailed] = useState<unknown>(null);
  const sheet = useRef<HTMLDialogElement>(null);

  const query = useMemo(() => {
    const p = new URLSearchParams({ tab, sort });
    for (const [k, v] of Object.entries(filters)) if (v) p.set(k, v);
    return p.toString();
  }, [tab, sort, filters]);
  const load = useCallback(async () => {
    try {
      setCards((await api<{ data: DealerAuctionView[] }>(`/dealer/auctions?${query}`)).data);
      setFailed(null);
    } catch (err) {
      setFailed(err);
    }
  }, [query]);
  useEffect(() => {
    if (!me) return;
    setCards(null);
    void load();
    const poll = setInterval(() => void load(), 15_000);
    return () => clearInterval(poll);
  }, [me, load]);

  if (!me) return <Loading />;
  const active = Object.values(filters).filter(Boolean).length;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-2xl font-extrabold">{t.auctions.title}</h1>
        <Button variant="secondary" onClick={() => sheet.current?.showModal()} aria-haspopup="dialog">
          {active ? t.auctions.filtersOn(active) : t.auctions.filters}
        </Button>
      </div>

      {/* All six lists stay in view: a row that scrolls sideways hides the ones off the screen. */}
      <div role="group" aria-label={t.auctions.lists} className="grid grid-cols-2 gap-2 min-[26rem]:grid-cols-3 sm:grid-cols-6">
        {TABS.map((k) => (
          <button
            key={k}
            type="button"
            aria-pressed={tab === k}
            onClick={() => router.replace(`/auctions?tab=${k}`, { scroll: false })}
            className={`min-h-11 rounded-xl px-1 py-1 text-sm font-semibold leading-tight ${tab === k ? 'bg-ink text-white' : 'border border-line bg-surface'}`}
          >
            {t.auctions.tabs[k]}
          </button>
        ))}
      </div>

      {failed !== null && <Alert>{error(failed)}</Alert>}
      {!cards && failed === null && <Loading />}
      {cards && cards.length === 0 && (
        <div className="space-y-2 rounded-2xl border border-line bg-surface p-5 text-center">
          <p>{tab === 'live' ? t.auctions.emptyLive : t.auctions.empty}</p>
          <Link href="/alerts" className="inline-flex min-h-11 items-center font-semibold text-brand-700 underline underline-offset-2">
            {t.home.wanted}
          </Link>
        </div>
      )}
      <ul className="grid gap-3 sm:grid-cols-2 md:grid-cols-3">
        {cards?.map((c) => (
          <li key={c.id}>
            <AuctionCard a={c} now={now} />
          </li>
        ))}
      </ul>

      <FilterSheet sheet={sheet} filters={filters} setFilters={setFilters} sort={sort} setSort={setSort} />
    </div>
  );
}

function FilterSheet({
  sheet,
  filters,
  setFilters,
  sort,
  setSort,
}: {
  sheet: React.RefObject<HTMLDialogElement | null>;
  filters: Filters;
  setFilters: React.Dispatch<React.SetStateAction<Filters>>;
  sort: (typeof SORTS)[number];
  setSort: (s: (typeof SORTS)[number]) => void;
}) {
  const { t } = useLang();
  const [makes, setMakes] = useState<Option[]>([]);
  const [models, setModels] = useState<Option[]>([]);
  const [cities, setCities] = useState<Option[]>([]);
  useEffect(() => {
    api<{ data: Option[] }>('/public/catalog/makes')
      .then((r) => setMakes(r.data))
      .catch(() => undefined);
    api<{ data: Option[] }>('/public/cities')
      .then((r) => setCities(r.data))
      .catch(() => undefined);
  }, []);
  const makeSlug = makes.find((m) => m.name === filters.make)?.slug;
  useEffect(() => {
    setModels([]);
    if (!makeSlug) return;
    api<{ data: Option[] }>(`/public/catalog/makes/${makeSlug}/models`)
      .then((r) => setModels(r.data))
      .catch(() => undefined);
  }, [makeSlug]);

  const set = (k: keyof Filters) => (e: { target: { value: string } }) => setFilters((cur) => ({ ...cur, [k]: e.target.value }));
  const digits = (k: keyof Filters) => (e: { target: { value: string } }) => setFilters((cur) => ({ ...cur, [k]: e.target.value.replace(/[^\d.]/g, '') }));
  const number = (k: keyof Filters, label: string) => (
    <Field label={label}>
      <Input inputMode="numeric" value={filters[k]} onChange={digits(k)} />
    </Field>
  );
  const choice = (k: keyof Filters, label: string, options: { value: string; text: string }[], disabled = false) => (
    <Field label={label}>
      <Select value={filters[k]} onChange={set(k)} disabled={disabled}>
        <option value="">{t.common.any}</option>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.text}
          </option>
        ))}
      </Select>
    </Field>
  );

  return (
    <dialog ref={sheet} aria-labelledby="filter-title" className="fixed inset-x-0 bottom-0 top-auto m-0 mx-auto max-h-[85dvh] w-full max-w-lg overflow-y-auto rounded-t-3xl bg-surface p-4 text-ink backdrop:bg-black/40">
      <div className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h2 id="filter-title" className="text-lg font-bold">
            {t.auctions.filterTitle}
          </h2>
          <button type="button" onClick={() => sheet.current?.close()} className="min-h-11 min-w-11 text-2xl" aria-label={t.auctions.close}>
            ×
          </button>
        </div>
        <Field label={t.auctions.sort}>
          <Select value={sort} onChange={(e) => setSort(e.target.value as (typeof SORTS)[number])}>
            {SORTS.map((s) => (
              <option key={s} value={s}>
                {t.auctions.sorts[s]}
              </option>
            ))}
          </Select>
        </Field>
        <div className="grid grid-cols-2 items-end gap-2">
          {choice(
            'make',
            t.auctions.make,
            makes.map((m) => ({ value: m.name, text: m.name })),
          )}
          {choice(
            'model',
            t.auctions.model,
            models.map((m) => ({ value: m.name, text: m.name })),
            !models.length,
          )}
          {number('year_from', t.auctions.yearFrom)}
          {number('year_to', t.auctions.yearTo)}
          {number('max_km', t.auctions.maxKm)}
          {number('min_score', t.auctions.minScore)}
          {choice(
            'fuel',
            t.auctions.fuel,
            FUELS.map((v) => ({ value: v, text: t.fuel[v] ?? v })),
          )}
          {choice(
            'transmission',
            t.auctions.transmission,
            GEARS.map((v) => ({ value: v, text: t.transmission[v] ?? v })),
          )}
          {choice(
            'body_type',
            t.auctions.bodyType,
            BODIES.map((v) => ({ value: v, text: t.bodyType[v] ?? v })),
          )}
          {choice(
            'city',
            t.auctions.city,
            cities.map((c) => ({ value: c.slug, text: placeName(c.name, t) ?? c.name })),
          )}
          {number('price_min', t.auctions.priceFrom)}
          {number('price_max', t.auctions.priceTo)}
        </div>
        <div className="grid grid-cols-2 gap-2">
          <Button variant="secondary" className="min-h-12" onClick={() => setFilters(EMPTY)}>
            {t.auctions.clear}
          </Button>
          <Button className="min-h-12" onClick={() => sheet.current?.close()}>
            {t.auctions.show}
          </Button>
        </div>
      </div>
    </dialog>
  );
}
