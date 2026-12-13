'use client';

import type { AdminSubmissionCounts, AdminSubmissionSummary } from '@trust-drive/contracts';
import { formatINR, LISTING_SUBMISSION_LABEL } from '@trust-drive/domain';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Alert, Card, Input, Select, Spinner, StatusBadge } from '@trust-drive/web-kit/ui';
import { api, errorMessage } from '@trust-drive/web-kit/api';

/** The nine dashboard tiles; each filters the list below. */
const TILES: { key: string; label: string }[] = [
  { key: '', label: 'Total submitted' },
  { key: 'pending_admin_review', label: 'Pending admin review' },
  { key: 'inspector_assigned', label: 'Inspector assigned' },
  { key: 'inspection_in_progress', label: 'Inspection in progress' },
  { key: 'inspection_completed', label: 'Inspection completed' },
  { key: 'pending_final_approval', label: 'Pending final approval' },
  { key: 'approved', label: 'Approved' },
  { key: 'rejected', label: 'Rejected' },
  { key: 'published', label: 'Published' },
];

/** TrustDrive verified listings: every seller submission, by status, searchable. */
export default function VerifiedDashboardPage() {
  const [counts, setCounts] = useState<AdminSubmissionCounts | null>(null);
  const [rows, setRows] = useState<AdminSubmissionSummary[] | null>(null);
  const [status, setStatus] = useState('');
  const [q, setQ] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api<{ data: AdminSubmissionCounts }>('/ops/verified/summary')
      .then((r) => setCounts(r.data))
      .catch((e) => setError(errorMessage(e)));
  }, []);

  useEffect(() => {
    setRows(null);
    const timer = setTimeout(() => {
      const params = new URLSearchParams();
      if (status) params.set('status', status);
      if (q.trim()) params.set('q', q.trim());
      api<{ data: AdminSubmissionSummary[] }>(`/ops/verified?${params}`)
        .then((r) => setRows(r.data))
        .catch((e) => {
          setError(errorMessage(e));
          setRows([]);
        });
    }, 250);
    return () => clearTimeout(timer);
  }, [status, q]);

  const n = (key: string) => (counts ? (key ? (counts.by_status[key] ?? 0) : counts.total) : null);

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-xl font-bold">Verified listings</h1>
        <p className="text-sm text-muted">Cars sellers submitted for “Listed by TrustDrive”. Registration numbers and TD ids are shown here only.</p>
      </div>
      {error && <Alert>{error}</Alert>}

      <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
        {TILES.map((t) => (
          <li key={t.key || 'total'}>
            <button
              type="button"
              onClick={() => setStatus(t.key)}
              aria-pressed={status === t.key}
              className={`w-full rounded-2xl border p-3 text-left transition ${status === t.key ? 'border-brand-500 bg-brand-50' : 'border-line bg-surface hover:border-brand-500'}`}
            >
              <span className="block text-2xl font-bold tabular-nums">{n(t.key) ?? '–'}</span>
              <span className="block text-xs text-muted">{t.label}</span>
            </button>
          </li>
        ))}
      </ul>

      <div className="grid gap-2 sm:grid-cols-[1fr_16rem]">
        <Input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search TD id, registration, seller, phone, make…" aria-label="Search submissions" />
        <Select value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Status">
          <option value="">All statuses</option>
          {Object.entries(LISTING_SUBMISSION_LABEL).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
              {counts ? ` (${counts.by_status[k] ?? 0})` : ''}
            </option>
          ))}
        </Select>
      </div>

      {!rows ? (
        <Spinner />
      ) : rows.length === 0 ? (
        <Card className="text-sm text-muted">No submissions match.</Card>
      ) : (
        <ul className="space-y-2">
          {rows.map((r) => (
            <li key={r.id}>
              <Link href={`/ops/verified/${r.id}`}>
                <Card className="space-y-1 hover:border-brand-500">
                  <div className="flex items-start justify-between gap-2">
                    <p className="min-w-0 truncate font-semibold">{r.title}</p>
                    <StatusBadge status={r.status} />
                  </div>
                  <p className="text-xs">
                    <span className="font-mono font-semibold">{r.td_number}</span> · <span className="font-mono">{r.registration}</span> · {r.city}
                  </p>
                  <p className="text-xs text-muted">
                    {r.seller_name} · {r.seller_phone} · {r.final_price_paise ? `agreed ${formatINR(r.final_price_paise)}` : `expects ${formatINR(r.expected_price_paise)}`}
                    {r.inspector_name ? ` · inspector ${r.inspector_name}` : ''} · {new Date(r.submitted_at).toLocaleDateString('en-IN')}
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
