'use client';

import type { AuctionOpsView } from '@trust-drive/contracts';
import { formatINR } from '@trust-drive/domain';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Alert, Card, Select, Spinner, StatusBadge } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';

export default function AuctionsPage() {
  const [status, setStatus] = useState('');
  const [rows, setRows] = useState<AuctionOpsView[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setRows(null);
    api<{ data: AuctionOpsView[] }>(`/ops/auctions${status ? `?status=${status}` : ''}`)
      .then((r) => setRows(r.data))
      .catch((err) => {
        setError(errorMessage(err));
        setRows([]);
      });
  }, [status]);

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-3">
        <h1 className="text-xl font-bold">Dealer auctions</h1>
        <div className="w-44">
          <Select aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">All</option>
            {['draft', 'scheduled', 'live', 'awaiting_seller', 'awarded', 'completed', 'no_sale', 'cancelled'].map((s) => (
              <option key={s} value={s}>
                {s.replace('_', ' ')}
              </option>
            ))}
          </Select>
        </div>
      </div>
      <p className="text-sm text-muted">Create an auction from a seller lead routed to dealer auction, or send ready stock from the Stock screen.</p>
      {error && <Alert>{error}</Alert>}
      {rows === null ? (
        <Spinner />
      ) : rows.length === 0 ? (
        <Card className="text-sm text-muted">No auctions.</Card>
      ) : (
        <ul className="space-y-2">
          {rows.map((a) => {
            const top = a.bids.find((b) => b.status === 'active' || b.status === 'won');
            return (
              <li key={a.id}>
                <Link href={`/ops/auctions/${a.id}`}>
                  <Card className="space-y-1 hover:border-brand-500">
                    <div className="flex items-center justify-between">
                      <span className="font-semibold">{a.title}</span>
                      <StatusBadge status={a.status} />
                    </div>
                    <p className="text-xs text-muted">
                      {a.auction_number} · {a.registration} · {a.source === 'seller_case' ? 'seller car' : 'our stock'} · ends {new Date(a.end_at).toLocaleString('en-IN')}
                    </p>
                    <p className="text-sm">
                      {a.bids.length} bid{a.bids.length === 1 ? '' : 's'} · {a.invited} invited{top ? ` · top ${formatINR(top.amount_paise)}` : ''}
                    </p>
                  </Card>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
