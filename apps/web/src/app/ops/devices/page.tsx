'use client';

import type { StaffDeviceView } from '@trust-drive/contracts';
import { useCallback, useEffect, useState } from 'react';
import { Alert, Button, Card, Spinner, StatusBadge } from '@trust-drive/web-kit/ui';
import { api, errorMessage } from '@trust-drive/web-kit/api';
import { useSession } from '@trust-drive/web-kit/session';

const TABS = [
  { status: 'pending', label: 'Waiting' },
  { status: 'approved', label: 'Approved' },
  { status: 'revoked', label: 'Revoked' },
] as const;
type Status = (typeof TABS)[number]['status'];

const when = (iso: string) => new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

/**
 * Phones used by field staff (the inspector app). A phone can sync jobs and upload inspections only after a
 * supervisor approves it here; revoking stops it at its next sync. Nobody can approve their own phone.
 */
export default function StaffDevicesPage() {
  const { me } = useSession();
  const [tab, setTab] = useState<Status>('pending');
  const [rows, setRows] = useState<StaffDeviceView[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    setRows(null);
    try {
      setRows((await api<{ data: StaffDeviceView[] }>(`/ops/staff-devices?status=${tab}`)).data);
    } catch (e) {
      setError(errorMessage(e));
      setRows([]);
    }
  }, [tab]);
  useEffect(() => {
    void load();
  }, [load]);

  async function decide(d: StaffDeviceView, event: 'approve' | 'revoke') {
    setError(null);
    setNotice(null);
    try {
      await api(`/ops/staff-devices/${d.id}/${event}`, { method: 'POST', json: { version: d.version } });
      const who = d.user_name ?? d.user_phone_masked;
      setNotice(event === 'approve' ? `${who}’s phone is approved. It gets jobs at its next refresh.` : `${who}’s phone is revoked. It stops at its next sync.`);
      await load();
    } catch (e) {
      setError(errorMessage(e));
    }
  }

  return (
    <div className="space-y-3">
      <h1 className="text-xl font-bold">Staff phones</h1>
      <p className="text-sm text-muted">
        Inspectors sign in to the Trust Drive Inspector app, and their phone waits here. Approve it only if you know the phone is theirs.
      </p>
      <div className="flex gap-2" role="tablist">
        {TABS.map((t) => (
          <button
            key={t.status}
            role="tab"
            aria-selected={tab === t.status}
            onClick={() => setTab(t.status)}
            className={`min-h-11 rounded-full border px-4 text-sm ${tab === t.status ? 'border-brand-500 bg-brand-50 font-semibold text-brand-700' : 'border-line bg-surface'}`}
          >
            {t.label}
          </button>
        ))}
      </div>
      {error && <Alert>{error}</Alert>}
      {notice && <Alert kind="success">{notice}</Alert>}
      {!rows ? (
        <Spinner />
      ) : rows.length === 0 ? (
        <Card>
          <p className="text-sm text-muted">{tab === 'pending' ? 'No phones are waiting for approval.' : `No ${tab} phones.`}</p>
        </Card>
      ) : (
        rows.map((d) => <DeviceCard key={d.id} d={d} mine={d.user_id === me?.id} onDecide={decide} />)
      )}
    </div>
  );
}

function DeviceCard({ d, mine, onDecide }: { d: StaffDeviceView; mine: boolean; onDecide: (d: StaffDeviceView, e: 'approve' | 'revoke') => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [confirmRevoke, setConfirmRevoke] = useState(false);
  const run = async (e: 'approve' | 'revoke') => {
    setBusy(true);
    await onDecide(d, e);
    setBusy(false);
    setConfirmRevoke(false);
  };
  const phone = [d.platform === 'ios' ? 'iPhone' : 'Android', d.model].filter(Boolean).join(' · ');
  return (
    <Card className="space-y-2">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="font-semibold">{d.user_name ?? 'Unnamed staff'}</p>
          <p className="text-xs text-muted">
            {d.user_phone_masked}
            {d.roles.length ? ` · ${d.roles.map((r) => r.replace(/_/g, ' ')).join(', ')}` : ''}
          </p>
        </div>
        <StatusBadge status={d.status} />
      </div>
      <p className="text-sm">
        {phone}
        {d.app_version ? ` · app ${d.app_version}` : ''}
      </p>
      <p className="text-xs text-muted">
        Signed in {when(d.created_at)}
        {d.approved_at ? ` · approved ${when(d.approved_at)}${d.approved_by_name ? ` by ${d.approved_by_name}` : ''}` : ''}
        {d.revoked_at ? ` · revoked ${when(d.revoked_at)}` : ''}
      </p>
      {mine && d.status !== 'revoked' ? (
        <p className="text-xs text-amber-800">This is your own phone, so another supervisor must approve or revoke it.</p>
      ) : (
        <>
          {d.status === 'pending' && (
            <div className="grid grid-cols-2 gap-2">
              <Button disabled={busy} onClick={() => void run('approve')}>
                Approve
              </Button>
              <Button variant="secondary" disabled={busy} onClick={() => void run('revoke')}>
                Reject
              </Button>
            </div>
          )}
          {d.status === 'approved' &&
            (confirmRevoke ? (
              <div className="space-y-2 rounded-xl bg-red-50 p-3">
                <p className="text-sm text-red-800">Revoke this phone? It stops syncing; work not yet uploaded stays on the phone until it is approved again or replaced.</p>
                <div className="grid grid-cols-2 gap-2">
                  <Button variant="danger" disabled={busy} onClick={() => void run('revoke')}>
                    Revoke phone
                  </Button>
                  <Button variant="secondary" disabled={busy} onClick={() => setConfirmRevoke(false)}>
                    Keep it
                  </Button>
                </div>
              </div>
            ) : (
              <Button variant="secondary" disabled={busy} onClick={() => setConfirmRevoke(true)}>
                Revoke
              </Button>
            ))}
        </>
      )}
    </Card>
  );
}
