'use client';

import type { QcQueueItem } from '@trust-drive/contracts';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Alert, Card, Spinner, StatusBadge } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';

export default function QcQueuePage() {
  const [items, setItems] = useState<QcQueueItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api<{ data: QcQueueItem[] }>('/ops/qc/queue')
      .then((r) => setItems(r.data))
      .catch((err) => {
        setError(errorMessage(err));
        setItems([]);
      });
  }, []);

  return (
    <div className="space-y-3">
      <h1 className="text-xl font-bold">QC queue</h1>
      <p className="text-sm text-muted">Oldest first. Inspections you did yourself are never shown here.</p>
      {error && <Alert>{error}</Alert>}
      {items === null ? (
        <Spinner />
      ) : items.length === 0 ? (
        <Card className="text-sm text-muted">Nothing waiting for review.</Card>
      ) : (
        <ul className="space-y-2">
          {items.map((i) => (
            <li key={i.inspection_id}>
              <Link href={`/ops/qc/${i.inspection_id}`}>
                <Card className="space-y-1 hover:border-brand-500">
                  <div className="flex items-center justify-between">
                    <span className="font-mono font-semibold">{i.registration ?? '—'}</span>
                    <StatusBadge status={i.claimed_by_me ? 'yours' : i.status} />
                  </div>
                  <p className="text-xs text-muted">
                    {i.job_number} · {i.purpose} · {i.city} · {i.inspector_name ?? 'inspector'} ·{' '}
                    {i.submitted_at ? new Date(i.submitted_at).toLocaleString('en-IN') : ''}
                  </p>
                  {i.flags.length > 0 && <p className="text-xs font-semibold text-amber-700">{i.flags.map((f) => f.replace(/_/g, ' ')).join(' · ')}</p>}
                </Card>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
