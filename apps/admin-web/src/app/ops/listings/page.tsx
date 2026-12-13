'use client';

import type { ListingAdminView } from '@trust-drive/contracts';
import { formatINR } from '@trust-drive/domain';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Alert, Card, Select, Spinner, StatusBadge } from '@trust-drive/web-kit/ui';
import { api, errorMessage } from '@trust-drive/web-kit/api';

export default function ListingsPage() {
  const [status, setStatus] = useState('');
  const [rows, setRows] = useState<ListingAdminView[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setRows(null);
    api<{ data: ListingAdminView[] }>(`/ops/listings${status ? `?status=${status}` : ''}`)
      .then((r) => setRows(r.data))
      .catch((err) => {
        setError(errorMessage(err));
        setRows([]);
      });
  }, [status]);

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-3">
        <h1 className="text-xl font-bold">Listings</h1>
        <div className="w-40">
          <Select aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">All</option>
            {['draft', 'published', 'reserved', 'sold', 'withdrawn'].map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </Select>
        </div>
      </div>
      <p className="text-sm text-muted">Create a listing from a certified car on the Stock screen.</p>
      {error && <Alert>{error}</Alert>}
      {rows === null ? (
        <Spinner />
      ) : rows.length === 0 ? (
        <Card className="text-sm text-muted">No listings.</Card>
      ) : (
        <ul className="space-y-2">
          {rows.map((l) => (
            <li key={l.id}>
              <Link href={`/ops/listings/${l.id}`}>
                <Card className="flex items-center gap-3 hover:border-brand-500">
                  <div className="h-14 w-20 shrink-0 overflow-hidden rounded-lg bg-canvas">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    {l.photos[0] && <img src={l.photos[0].url} alt="" className="h-full w-full object-cover" />}
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-semibold">{l.title}</p>
                    <p className="text-xs text-muted">
                      {l.listing_number} · {formatINR(l.price_paise)}
                    </p>
                  </div>
                  <StatusBadge status={l.status} />
                </Card>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
