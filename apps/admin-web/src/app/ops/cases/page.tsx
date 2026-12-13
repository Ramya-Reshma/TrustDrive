'use client';

import type { ApiPage, OpsCaseSummary } from '@trust-drive/contracts';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { Alert, Button, Card, Select, Spinner, StatusBadge } from '@trust-drive/web-kit/ui';
import { api, errorMessage } from '@trust-drive/web-kit/api';

const STATUSES = ['', 'new', 'qualifying', 'evaluation_scheduled', 'rejected', 'closed_lost', 'duplicate'];

export default function OpsCasesPage() {
  const [status, setStatus] = useState('new');
  const [assignee, setAssignee] = useState('');
  const [items, setItems] = useState<OpsCaseSummary[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    async (append: boolean, from: string | null) => {
      setLoading(true);
      setError(null);
      const q = new URLSearchParams({ limit: '20' });
      if (status) q.set('status', status);
      if (assignee) q.set('assignee', assignee);
      if (from) q.set('cursor', from);
      try {
        const res = await api<ApiPage<OpsCaseSummary>>(`/ops/cases?${q}`);
        setItems((prev) => (append ? [...prev, ...res.data] : res.data));
        setCursor(res.page.next_cursor);
        setHasMore(res.page.has_more);
      } catch (err) {
        setError(errorMessage(err));
      } finally {
        setLoading(false);
      }
    },
    [status, assignee],
  );

  useEffect(() => {
    void load(false, null);
  }, [load]);

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <h1 className="text-xl font-bold">Seller leads</h1>
      </div>
      <div className="grid grid-cols-2 gap-2">
        <Select value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Status">
          {STATUSES.map((s) => (
            <option key={s} value={s}>
              {s ? s.replace(/_/g, ' ') : 'All statuses'}
            </option>
          ))}
        </Select>
        <Select value={assignee} onChange={(e) => setAssignee(e.target.value)} aria-label="Assignee">
          <option value="">Anyone</option>
          <option value="me">Assigned to me</option>
          <option value="unassigned">Unassigned</option>
        </Select>
      </div>
      {error && <Alert>{error}</Alert>}
      {items.length === 0 && !loading && <Card className="text-sm text-muted">No leads match these filters.</Card>}
      <ul className="space-y-2">
        {items.map((c) => (
          <li key={c.id}>
            <Link href={`/ops/cases/${c.id}`}>
              <Card className="space-y-1 hover:border-brand-500">
                <div className="flex items-center justify-between">
                  <span className="font-mono font-semibold">{c.registration}</span>
                  <StatusBadge status={c.status} />
                </div>
                <p className="text-xs text-muted">
                  {c.case_number} · {c.city} · {c.seller_name ?? c.seller_phone_masked} · {new Date(c.created_at).toLocaleString('en-IN')}
                </p>
                {(c.flags.length > 0 || c.submissions > 1) && (
                  <p className="text-xs font-medium text-amber-700">
                    {[...c.flags.map((f) => f.replace(/_/g, ' ')), c.submissions > 1 ? `${c.submissions} submissions` : null].filter(Boolean).join(' · ')}
                  </p>
                )}
              </Card>
            </Link>
          </li>
        ))}
      </ul>
      {loading && <Spinner />}
      {hasMore && !loading && (
        <Button variant="secondary" className="w-full" onClick={() => load(true, cursor)}>
          Load more
        </Button>
      )}
    </div>
  );
}
