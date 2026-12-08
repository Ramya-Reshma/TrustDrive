'use client';

import type { InspectorBucket, InspectorPortalCounts, InspectorPortalJobSummary } from '@trust-drive/contracts';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Alert, Card, Spinner, StatusBadge } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';

const TILES: { key: InspectorBucket; label: string }[] = [
  { key: 'assigned', label: 'Assigned vehicles' },
  { key: 'pending', label: 'Pending inspections' },
  { key: 'in_progress', label: 'Inspections in progress' },
  { key: 'completed', label: 'Completed inspections' },
];

const when = (iso: string) => new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

/** The inspector's own jobs only, grouped the way the field team works through them. */
export default function InspectorDashboardPage() {
  const [counts, setCounts] = useState<InspectorPortalCounts | null>(null);
  const [bucket, setBucket] = useState<InspectorBucket>('assigned');
  const [rows, setRows] = useState<InspectorPortalJobSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api<{ data: InspectorPortalCounts }>('/inspector/summary')
      .then((r) => setCounts(r.data))
      .catch((e) => setError(errorMessage(e)));
  }, []);

  useEffect(() => {
    setRows(null);
    api<{ data: InspectorPortalJobSummary[] }>(`/inspector/jobs?bucket=${bucket}`)
      .then((r) => setRows(r.data))
      .catch((e) => {
        setError(errorMessage(e));
        setRows([]);
      });
  }, [bucket]);

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-xl font-bold">My inspections</h1>
        <p className="text-sm text-muted">Only cars assigned to you are listed here.</p>
      </div>
      {error && <Alert>{error}</Alert>}

      <ul className="grid grid-cols-2 gap-2 lg:grid-cols-4">
        {TILES.map((t) => (
          <li key={t.key}>
            <button
              type="button"
              onClick={() => setBucket(t.key)}
              aria-pressed={bucket === t.key}
              className={`w-full rounded-2xl border p-3 text-left transition ${bucket === t.key ? 'border-brand-500 bg-brand-50' : 'border-line bg-surface hover:border-brand-500'}`}
            >
              <span className="block text-2xl font-bold tabular-nums">{counts ? counts[t.key] : '–'}</span>
              <span className="block text-xs text-muted">{t.label}</span>
            </button>
          </li>
        ))}
      </ul>

      {!rows ? (
        <Spinner />
      ) : rows.length === 0 ? (
        <Card className="text-sm text-muted">Nothing here right now.</Card>
      ) : (
        <ul className="space-y-2">
          {rows.map((j) => (
            <li key={j.id}>
              <Link href={`/inspector/jobs/${j.id}`}>
                <Card className="space-y-1 hover:border-brand-500">
                  <div className="flex items-start justify-between gap-2">
                    <p className="min-w-0 truncate font-semibold">{j.title}</p>
                    <StatusBadge status={j.inspection_status === 'reshoot_requested' ? 'redo_requested' : j.status} />
                  </div>
                  <p className="text-xs">
                    <span className="font-mono font-semibold">{j.td_number}</span>
                    {j.registration && (
                      <>
                        {' '}
                        · <span className="font-mono">{j.registration}</span>
                      </>
                    )}
                    {j.verified && <span className="ml-1 rounded bg-brand-50 px-1.5 py-0.5 text-[11px] font-semibold text-brand-700">TrustDrive verified</span>}
                  </p>
                  <p className="text-xs text-muted">
                    {j.job_number} · {when(j.scheduled_start)} · {j.address}
                  </p>
                </Card>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
