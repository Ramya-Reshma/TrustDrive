'use client';

import type { AuctionIntegrityFlagView } from '@trust-drive/contracts';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { Alert, Button, Card, Spinner, StatusBadge } from '@trust-drive/web-kit/ui';
import { api, errorMessage } from '@trust-drive/web-kit/api';

const LABEL: Record<string, string> = {
  linked_dealer: 'Dealer linked to the seller',
  bid_pair: 'Two dealers bid only against each other',
  win_then_default: 'Wins, then defaults',
  bid_then_claim: 'Wins, then claims every time',
};

/** Patterns for ops to review. Nothing here punishes anyone automatically. */
export default function IntegrityFlags() {
  const [rows, setRows] = useState<AuctionIntegrityFlagView[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      setRows((await api<{ data: AuctionIntegrityFlagView[] }>('/ops/auction-integrity')).data);
    } catch (err) {
      setError(errorMessage(err));
      setRows([]);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  async function review(f: AuctionIntegrityFlagView, status: 'dismissed' | 'actioned') {
    const note = prompt(status === 'dismissed' ? 'Why is this fine?' : 'What did you do about it?') ?? '';
    try {
      await api(`/ops/auction-integrity/${f.id}/review`, { method: 'POST', json: { version: f.version, status, note: note.trim() || undefined } });
      await load();
    } catch (err) {
      setError(errorMessage(err));
    }
  }
  return (
    <div className="space-y-3">
      <Link href="/ops/auctions" className="text-sm text-brand-600">
        ← Auctions
      </Link>
      <h1 className="text-xl font-bold">Integrity flags</h1>
      <p className="text-sm text-muted">Patterns worth a look. These are never punished automatically: you decide.</p>
      {error && <Alert>{error}</Alert>}
      {rows === null ? (
        <Spinner />
      ) : rows.length === 0 ? (
        <Card className="text-sm text-muted">No flags.</Card>
      ) : (
        <ul className="space-y-2">
          {rows.map((f) => (
            <li key={f.id}>
              <Card className="space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <p className="font-semibold">{LABEL[f.kind] ?? f.kind}</p>
                  <StatusBadge status={f.status} />
                </div>
                <p className="text-sm">
                  {f.dealer}
                  {f.other_dealer ? ` and ${f.other_dealer}` : ''}
                  {f.auction_number ? ` · ${f.auction_number}` : ''}
                </p>
                <pre className="overflow-x-auto rounded-lg bg-canvas p-2 text-xs">{JSON.stringify(f.details, null, 1)}</pre>
                {f.note && <p className="text-xs text-muted">Note: {f.note}</p>}
                {f.status === 'open' && (
                  <div className="grid grid-cols-2 gap-2">
                    <Button variant="secondary" onClick={() => review(f, 'dismissed')}>
                      Dismiss
                    </Button>
                    <Button onClick={() => review(f, 'actioned')}>Mark actioned</Button>
                  </div>
                )}
              </Card>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
