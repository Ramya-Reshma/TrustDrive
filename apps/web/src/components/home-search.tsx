'use client';

import type { CityView } from '@trust-drive/contracts';
import { api } from '@trust-drive/web-kit/api';
import { useRouter } from 'next/navigation';
import { useEffect, useId, useState, type FormEvent } from 'react';
import { MAKES, matchMake } from '@/lib/makes';

/** City and make search on the home page; opens the Buy page with both filters set. */
export function HomeSearch({ className = '' }: { className?: string }) {
  const router = useRouter();
  const listId = useId();
  const [cities, setCities] = useState<CityView[]>([]);
  const [city, setCity] = useState('');
  const [make, setMake] = useState('');

  useEffect(() => {
    // Without the list the search still works for all cities.
    api<{ data: CityView[] }>('/public/cities')
      .then((r) => setCities(r.data))
      .catch(() => setCities([]));
  }, []);

  function submit(e: FormEvent) {
    e.preventDefault();
    const q = new URLSearchParams();
    const known = matchMake(make);
    if (city) q.set('city', city);
    if (known) q.set('make', known);
    router.push(q.size ? `/buy?${q}` : '/buy');
  }

  return (
    <form role="search" onSubmit={submit} className={`h-11 min-w-0 items-center rounded-full border border-line bg-canvas focus-within:border-brand-500 ${className}`}>
      <select
        aria-label="City"
        value={city}
        onChange={(e) => setCity(e.target.value)}
        className="h-full w-28 shrink-0 cursor-pointer rounded-l-full bg-transparent pl-4 text-sm font-semibold outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
      >
        <option value="">All cities</option>
        {cities.map((c) => (
          <option key={c.id} value={c.slug}>
            {c.name}
          </option>
        ))}
      </select>
      <span className="mx-2 h-5 w-px shrink-0 bg-line" aria-hidden />
      <input
        type="search"
        aria-label="Car make"
        placeholder="Search by make"
        list={listId}
        maxLength={60}
        value={make}
        onChange={(e) => setMake(e.target.value)}
        className="h-full min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-muted md:text-sm"
      />
      <datalist id={listId}>
        {MAKES.map((m) => (
          <option key={m} value={m} />
        ))}
      </datalist>
      <button type="submit" aria-label="Search cars" className="mr-1 grid h-9 w-9 shrink-0 place-items-center rounded-full bg-brand-600 text-white hover:bg-brand-700">
        <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth={2.4} strokeLinecap="round" aria-hidden>
          <path d="M10.5 17a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13Zm5-1.5L21 21" />
        </svg>
      </button>
    </form>
  );
}
