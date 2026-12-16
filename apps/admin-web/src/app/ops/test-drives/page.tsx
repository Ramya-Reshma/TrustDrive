'use client';

import type { TestDriveView } from '@trust-drive/contracts';
import { useCallback, useEffect, useState } from 'react';
import { Alert, Button, Card, Select, Spinner, StatusBadge } from '@trust-drive/web-kit/ui';
import { api, errorMessage } from '@trust-drive/web-kit/api';
import { CustomerPhone } from '@/components/customer-phone';

const when = (iso: string) => new Date(iso).toLocaleString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' });

export default function TestDrivesPage() {
  const [status, setStatus] = useState('');
  const [rows, setRows] = useState<TestDriveView[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setRows((await api<{ data: TestDriveView[] }>(`/ops/test-drives${status ? `?status=${status}` : ''}`)).data);
    } catch (err) {
      setError(errorMessage(err));
      setRows([]);
    }
  }, [status]);
  useEffect(() => {
    setRows(null);
    void load();
  }, [load]);

  async function act(t: TestDriveView, action: string) {
    setError(null);
    try {
      await api(`/ops/test-drives/${t.id}/${action}`, { method: 'POST', json: { version: t.version } });
      await load();
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-3">
        <h1 className="text-xl font-bold">Test drives</h1>
        <div className="w-40">
          <Select aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">Upcoming</option>
            {['completed', 'no_show', 'cancelled'].map((s) => (
              <option key={s} value={s}>
                {s.replace('_', ' ')}
              </option>
            ))}
          </Select>
        </div>
      </div>
      {error && <Alert>{error}</Alert>}
      {rows === null ? (
        <Spinner />
      ) : rows.length === 0 ? (
        <Card className="text-sm text-muted">Nothing here.</Card>
      ) : (
        <ul className="space-y-2">
          {rows.map((t) => (
            <li key={t.id}>
              <Card className="space-y-1">
                <div className="flex items-center justify-between">
                  <span className="font-semibold">{when(t.slot_start)}</span>
                  <StatusBadge status={t.status} />
                </div>
                <p className="text-sm">{t.listing_title}</p>
                <p className="text-xs text-muted">
                  <CustomerPhone userId={t.customer_user_id} masked={t.customer_phone_masked} />
                  {t.hub ? ` · ${t.hub}` : ''}
                </p>
                <div className="flex flex-wrap gap-2 pt-1">
                  {t.status === 'requested' && <Button onClick={() => act(t, 'confirm')}>Confirm</Button>}
                  {t.status === 'confirmed' && <Button onClick={() => act(t, 'complete')}>Completed</Button>}
                  {t.status === 'confirmed' && (
                    <Button variant="secondary" onClick={() => act(t, 'no-show')}>
                      No-show
                    </Button>
                  )}
                  {(t.status === 'requested' || t.status === 'confirmed') && (
                    <Button variant="ghost" onClick={() => act(t, 'cancel')}>
                      Cancel
                    </Button>
                  )}
                </div>
              </Card>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
