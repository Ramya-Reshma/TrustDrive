'use client';

import type { DealerAuctionView } from '@trust-drive/contracts';
import { formatINR } from '@trust-drive/domain';
import Link from 'next/link';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { clock } from '@trust-drive/web-kit/auction-bits';
import { Alert, Button, Card, Field, Input, Select, Spinner } from '@trust-drive/web-kit/ui';
import { api, errorMessage } from '@trust-drive/web-kit/api';

const TABS = [
  ['live', 'Live now'],
  ['upcoming', 'Upcoming'],
  ['my_bids', 'My bids'],
  ['won', 'Won'],
  ['lost', 'Lost'],
  ['watching', 'Watching'],
] as const;
type Tab = (typeof TABS)[number][0];
interface Filters {
  make: string;
  model: string;
  year_from: string;
  year_to: string;
  max_km: string;
  fuel: string;
  transmission: string;
  body_type: string;
  price_min: string;
  price_max: string;
  city: string;
  min_score: string;
  sort: 'ending_soonest' | 'newest' | 'price_low' | 'price_high';
}
const EMPTY: Filters = { make: '', model: '', year_from: '', year_to: '', max_km: '', fuel: '', transmission: '', body_type: '', price_min: '', price_max: '', city: '', min_score: '', sort: 'ending_soonest' };

/** The dealer's auction feed: tabs, a filter sheet and car cards with a countdown. */
export default function DealerFeed() {
  const [tab, setTab] = useState<Tab>('live');
  const [f, setF] = useState<Filters>(EMPTY);
  const [sheet, setSheet] = useState(false);
  const [cards, setCards] = useState<DealerAuctionView[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now());

  const query = useMemo(() => {
    const p = new URLSearchParams({ tab, sort: f.sort });
    for (const [k, v] of Object.entries(f)) if (k !== 'sort' && v) p.set(k, v);
    return p.toString();
  }, [tab, f]);
  const load = useCallback(async () => {
    try {
      setCards((await api<{ data: DealerAuctionView[] }>(`/dealer/auctions?${query}`)).data);
      setError(null);
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [query]);
  useEffect(() => {
    setCards(null);
    void load();
    const poll = setInterval(() => void load(), 15_000);
    return () => clearInterval(poll);
  }, [load]);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const active = Object.entries(f).filter(([k, v]) => k !== 'sort' && v).length;
  const set = (k: keyof Filters) => (e: { target: { value: string } }) => setF((cur) => ({ ...cur, [k]: e.target.value }));

  return (
    <div className="mx-auto max-w-3xl space-y-3">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-bold">Auctions</h1>
        <div className="flex gap-2">
          <Link href="/dealer/alerts" className="inline-flex min-h-11 items-center rounded-xl border border-line px-3 text-sm font-semibold">
            Alerts
          </Link>
          <Button variant="secondary" onClick={() => setSheet(true)}>
            Filters{active ? ` (${active})` : ''}
          </Button>
        </div>
      </div>

      <div role="tablist" aria-label="Auction lists" className="flex gap-1 overflow-x-auto pb-1">
        {TABS.map(([k, label]) => (
          <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)} className={`min-h-11 shrink-0 rounded-full px-4 text-sm font-semibold ${tab === k ? 'bg-brand-500 text-white' : 'border border-line bg-surface'}`}>
            {label}
          </button>
        ))}
      </div>

      {error && <Alert>{error}</Alert>}
      {!cards && !error && <Spinner />}
      {cards && cards.length === 0 && <Alert kind="info">Nothing here yet. {tab === 'live' ? 'Set a wanted-car alert and we will tell you when a match is scheduled.' : ''}</Alert>}
      <ul className="grid gap-3 sm:grid-cols-2">
        {cards?.map((c) => {
          const k = clock(c.end_at, now);
          const live = c.format === 'live';
          return (
            <li key={c.id}>
              <Link href={`/dealer/auctions/${c.id}`}>
                <Card className="overflow-hidden p-0 hover:border-brand-500">
                  <div className="relative aspect-[16/10] bg-canvas">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    {c.photos[0] && <img src={c.photos[0].url} alt="" className="h-full w-full object-cover" />}
                    {c.report && <span className="absolute right-2 top-2 rounded-full bg-brand-500 px-2 py-0.5 text-xs font-bold text-white">{c.report.overall_score.toFixed(1)}/10</span>}
                    {c.watching && <span className="absolute left-2 top-2 rounded-full bg-black/70 px-2 py-0.5 text-xs text-white">★ Watching</span>}
                  </div>
                  <div className="space-y-1 p-3">
                    <p className="truncate font-semibold">{c.title}</p>
                    <p className="text-xs text-muted">{[c.km !== null ? `${c.km.toLocaleString('en-IN')} km` : null, c.fuel, c.city].filter(Boolean).join(' · ')}</p>
                    <div className="flex items-end justify-between gap-2">
                      <div>
                        <p className="text-xs text-muted">{live ? (c.current_bid_paise === null ? 'Starts at' : 'Current bid') : 'Starts at'}</p>
                        <p className="text-lg font-bold">{formatINR(live && c.current_bid_paise !== null ? c.current_bid_paise : c.start_price_paise)}</p>
                      </div>
                      <div className="text-right text-sm">
                        <span className={`font-semibold ${k.urgent ? 'text-red-700' : 'text-brand-700'}`}>{tab === 'upcoming' ? `Opens ${new Date(c.start_at).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}` : k.over ? 'Closed' : `${k.urgent ? '⏱ ' : ''}${k.text}`}</span>
                        {live && c.my_status !== 'not_bidding' && <p className="text-xs">{c.my_status === 'winning' ? '✓ Winning' : '! Outbid'}</p>}
                      </div>
                    </div>
                  </div>
                </Card>
              </Link>
            </li>
          );
        })}
      </ul>

      {sheet && (
        <div className="fixed inset-0 z-40 flex items-end bg-black/40" role="dialog" aria-modal="true" aria-label="Filters">
          <div className="max-h-[85vh] w-full space-y-3 overflow-y-auto rounded-t-2xl bg-surface p-4">
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-bold">Filter and sort</h2>
              <button onClick={() => setSheet(false)} className="min-h-11 min-w-11 text-xl" aria-label="Close filters">
                ×
              </button>
            </div>
            <Field label="Sort by">
              <Select value={f.sort} onChange={set('sort')}>
                <option value="ending_soonest">Ending soonest</option>
                <option value="newest">Newest</option>
                <option value="price_low">Price: low to high</option>
                <option value="price_high">Price: high to low</option>
              </Select>
            </Field>
            <div className="grid grid-cols-2 gap-2">
              <Field label="Make">
                <Input value={f.make} onChange={set('make')} />
              </Field>
              <Field label="Model">
                <Input value={f.model} onChange={set('model')} />
              </Field>
              <Field label="Year from">
                <Input inputMode="numeric" value={f.year_from} onChange={set('year_from')} />
              </Field>
              <Field label="Year to">
                <Input inputMode="numeric" value={f.year_to} onChange={set('year_to')} />
              </Field>
              <Field label="Max km">
                <Input inputMode="numeric" value={f.max_km} onChange={set('max_km')} />
              </Field>
              <Field label="Min score (0–5)">
                <Input inputMode="decimal" value={f.min_score} onChange={set('min_score')} />
              </Field>
              <Field label="Fuel">
                <Select value={f.fuel} onChange={set('fuel')}>
                  <option value="">Any</option>
                  {['petrol', 'diesel', 'cng', 'electric', 'hybrid'].map((x) => (
                    <option key={x} value={x}>
                      {x}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Transmission">
                <Select value={f.transmission} onChange={set('transmission')}>
                  <option value="">Any</option>
                  <option value="manual">Manual</option>
                  <option value="automatic">Automatic</option>
                </Select>
              </Field>
              <Field label="Body type">
                <Input value={f.body_type} onChange={set('body_type')} placeholder="SUV, hatchback…" />
              </Field>
              <Field label="City">
                <Input value={f.city} onChange={set('city')} />
              </Field>
              <Field label="Price from (₹)">
                <Input inputMode="numeric" value={f.price_min} onChange={set('price_min')} />
              </Field>
              <Field label="Price to (₹)">
                <Input inputMode="numeric" value={f.price_max} onChange={set('price_max')} />
              </Field>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <Button variant="secondary" onClick={() => setF(EMPTY)}>
                Clear all
              </Button>
              <Button onClick={() => setSheet(false)}>Show results</Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
