'use client';

import type { QcQueueItem } from '@trust-drive/contracts';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Alert, Card, Spinner, StatusBadge } from '@trust-drive/web-kit/ui';
import { api, errorMessage } from '@trust-drive/web-kit/api';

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
                  {(i.integrity.critical > 0 || i.integrity.warning > 0) && (
                    <p className="flex items-center gap-1 text-xs font-semibold">
                      <svg viewBox="0 0 24 24" className={`h-3.5 w-3.5 ${i.integrity.critical ? 'text-red-700' : 'text-amber-700'}`} fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                        <path d="M12 8v5m0 3.5v.5M10.3 3.9 2.4 18a2 2 0 0 0 1.7 3h15.8a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z" />
                      </svg>
                      {i.integrity.critical > 0 && <span className="text-red-700">{i.integrity.critical} critical</span>}
                      {i.integrity.critical > 0 && i.integrity.warning > 0 && <span className="text-muted">·</span>}
                      {i.integrity.warning > 0 && <span className="text-amber-800">{i.integrity.warning} warning{i.integrity.warning === 1 ? '' : 's'}</span>}
                    </p>
                  )}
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
