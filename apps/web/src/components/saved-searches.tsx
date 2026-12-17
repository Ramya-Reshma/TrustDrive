'use client';

import type { SavedSearchView } from '@trust-drive/contracts';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { api, ApiRequestError, errorMessage } from '@trust-drive/web-kit/api';
import { useSession } from '@trust-drive/web-kit/session';
import { Button, Card } from '@trust-drive/web-kit/ui';

type Filters = { city?: string; make?: string; fuel?: string; transmission?: string; price_max?: string };

/** On the Buy page: save the current filters and get told about new matching cars. */
export function SaveSearchButton({ filters }: { filters: Filters }) {
  const { me } = useSession();
  const router = useRouter();
  const [state, setState] = useState<'idle' | 'saving' | 'saved'>('idle');
  const [message, setMessage] = useState<string | null>(null);
  useEffect(() => {
    setState('idle');
    setMessage(null);
  }, [filters.city, filters.make, filters.fuel, filters.transmission, filters.price_max]);
  const save = async () => {
    if (!me) {
      router.push('/login?next=/buy');
      return;
    }
    setState('saving');
    setMessage(null);
    try {
      const body = {
        filters: {
          ...(filters.city ? { city: filters.city } : {}),
          ...(filters.make ? { make: filters.make } : {}),
          ...(filters.fuel ? { fuel: filters.fuel } : {}),
          ...(filters.transmission ? { transmission: filters.transmission } : {}),
          ...(filters.price_max ? { price_max: Number(filters.price_max) } : {}),
        },
      };
      const r = await api<{ data: SavedSearchView }>('/me/saved-searches', { method: 'POST', json: body });
      setState('saved');
      setMessage(`Saved as “${r.data.name}”. We’ll tell you when a new car matches.`);
    } catch (e) {
      setState('idle');
      setMessage(e instanceof ApiRequestError && e.status === 422 ? 'You already saved this search.' : errorMessage(e));
    }
  };
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button variant="secondary" disabled={state !== 'idle'} onClick={save}>
        <span className="inline-flex items-center gap-1.5">
          <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d="M6 16V11a6 6 0 1 1 12 0v5l1.5 2h-15zM10 20.5a2 2 0 0 0 4 0" />
          </svg>
          {state === 'saved' ? 'Search saved' : 'Alert me about new matches'}
        </span>
      </Button>
      {message && <p className="text-xs text-muted">{message}</p>}
    </div>
  );
}

/** In the account: saved searches with their alert switch. */
export function SavedSearches() {
  const [rows, setRows] = useState<SavedSearchView[] | null>(null);
  useEffect(() => {
    api<{ data: SavedSearchView[] }>('/me/saved-searches')
      .then((r) => setRows(r.data))
      .catch(() => setRows([]));
  }, []);
  if (!rows || rows.length === 0) return null;
  const toBuy = (s: SavedSearchView) => {
    const q = new URLSearchParams();
    for (const k of ['city', 'make', 'fuel', 'transmission', 'price_max'] as const) if (s.filters[k] !== undefined) q.set(k, String(s.filters[k]));
    return `/buy?${q}`;
  };
  return (
    <section className="space-y-2">
      <h2 className="font-semibold">Saved searches</h2>
      {rows.map((s) => (
        <Card key={s.id} className="flex items-center justify-between gap-3">
          <Link href={toBuy(s)} className="min-w-0">
            <p className="truncate font-medium">{s.name}</p>
            <p className="text-xs text-muted">{s.matching_now} car{s.matching_now === 1 ? '' : 's'} now</p>
          </Link>
          <div className="flex shrink-0 items-center gap-3">
            <label className="flex items-center gap-1.5 text-xs">
              <input
                type="checkbox"
                role="switch"
                className="accent-brand-600"
                checked={s.alert}
                onChange={async (e) => {
                  const r = await api<{ data: SavedSearchView }>(`/me/saved-searches/${s.id}`, { method: 'PATCH', json: { alert: e.target.checked } });
                  setRows(rows.map((x) => (x.id === s.id ? r.data : x)));
                }}
              />
              Alerts
            </label>
            <button
              className="text-xs text-muted underline"
              onClick={async () => {
                await api(`/me/saved-searches/${s.id}`, { method: 'DELETE' });
                setRows(rows.filter((x) => x.id !== s.id));
              }}
            >
              Delete
            </button>
          </div>
        </Card>
      ))}
    </section>
  );
}
