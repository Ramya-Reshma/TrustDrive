'use client';

import type { DealerView } from '@trust-drive/contracts';
import { formatINR } from '@trust-drive/domain';
import { useCallback, useEffect, useState } from 'react';
import { Alert, Button, Card, Input, Select, Spinner, StatusBadge } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { useSession } from '@/lib/session';

const DOC_LABEL: Record<string, string> = {
  gstin_certificate: 'GSTIN certificate',
  pan_card: 'PAN card',
  trade_licence: 'Trade licence',
  cancelled_cheque: 'Cancelled cheque',
};

function DocLink({ mediaId, label }: { mediaId: string; label: string }) {
  async function open() {
    const r = await api<{ data: { url: string } }>(`/media/${mediaId}/url`);
    window.open(r.data.url, '_blank', 'noopener');
  }
  return (
    <button onClick={open} className="text-sm font-semibold text-brand-600 underline">
      {label}
    </button>
  );
}

export default function DealersPage() {
  const { me } = useSession();
  const canManage = !!me?.permissions.includes('dealer.manage');
  const canRecord = !!me?.permissions.includes('commerce.payment.record');
  const [status, setStatus] = useState('applied');
  const [rows, setRows] = useState<DealerView[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<{ orgId: string; purpose: string; rupees: string; ref: string } | null>(null);

  const load = useCallback(async () => {
    try {
      setRows((await api<{ data: DealerView[] }>(`/ops/dealers${status ? `?status=${status}` : ''}`)).data);
    } catch (err) {
      setError(errorMessage(err));
      setRows([]);
    }
  }, [status]);
  useEffect(() => {
    if (!canManage && !canRecord) return;
    setRows(null);
    void load();
  }, [load, canManage, canRecord]);

  async function run(fn: () => Promise<unknown>) {
    setError(null);
    try {
      await fn();
      setReceipt(null);
      await load();
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  if (!canManage && !canRecord) return <Alert>You do not have access to dealers.</Alert>;

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-3">
        <h1 className="text-xl font-bold">Dealers</h1>
        <div className="w-40">
          <Select aria-label="Status" value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">All</option>
            {['applied', 'active', 'suspended', 'rejected'].map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </Select>
        </div>
      </div>
      {error && <Alert>{error}</Alert>}
      {rows === null ? (
        <Spinner />
      ) : rows.length === 0 ? (
        <Card className="text-sm text-muted">No dealers here.</Card>
      ) : (
        <ul className="space-y-2">
          {rows.map((d) => (
            <li key={d.organisation_id}>
              <Card className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="font-semibold">{d.trade_name ?? d.legal_name}</span>
                  <StatusBadge status={d.status} />
                </div>
                <p className="text-xs text-muted">
                  {d.legal_name} · GSTIN {d.gstin} · {d.operating_cities.join(', ')} · strikes {d.strikes}
                </p>
                <p className="text-xs text-muted">
                  Deposit {formatINR(d.deposit_held_paise)} of {formatINR(d.deposit_required_paise)} · owes {formatINR(d.commission_due_paise)} · members{' '}
                  {d.members.map((m) => `${m.phone_masked} (${m.member_role})`).join(', ')}
                </p>
                {d.eligible_reasons.length > 0 && d.status === 'active' && <p className="text-xs text-amber-700">Cannot bid: {d.eligible_reasons.join('; ')}</p>}
                <ul className="space-y-1">
                  {d.documents.map((doc) => (
                    <li key={doc.doc_type} className="flex flex-wrap items-center justify-between gap-2">
                      <span className="flex items-center gap-2">
                        <DocLink mediaId={doc.media_id} label={DOC_LABEL[doc.doc_type] ?? doc.doc_type} />
                        <StatusBadge status={doc.status} />
                      </span>
                      {canManage && doc.status === 'uploaded' && (
                        <span className="flex gap-2">
                          <Button variant="secondary" onClick={() => run(() => api(`/ops/dealers/${d.organisation_id}/documents/${doc.doc_type}/verify`, { method: 'POST', json: { status: 'verified' } }))}>
                            Verify
                          </Button>
                          <Button
                            variant="ghost"
                            onClick={() => {
                              const note = prompt('What is wrong with this document?') ?? '';
                              void run(() => api(`/ops/dealers/${d.organisation_id}/documents/${doc.doc_type}/verify`, { method: 'POST', json: { status: 'rejected', note } }));
                            }}
                          >
                            Reject
                          </Button>
                        </span>
                      )}
                    </li>
                  ))}
                </ul>
                <div className="flex flex-wrap gap-2 pt-1">
                  {canManage && d.status === 'applied' && <Button onClick={() => run(() => api(`/ops/dealers/${d.organisation_id}/activate`, { method: 'POST', json: { version: d.version } }))}>Activate</Button>}
                  {canManage && d.status === 'applied' && (
                    <Button
                      variant="ghost"
                      onClick={() => {
                        const reason = prompt('Reason for rejecting the application?');
                        if (reason && reason.trim().length >= 3) void run(() => api(`/ops/dealers/${d.organisation_id}/reject`, { method: 'POST', json: { version: d.version, reason: reason.trim() } }));
                      }}
                    >
                      Reject
                    </Button>
                  )}
                  {canManage && d.status === 'suspended' && <Button onClick={() => run(() => api(`/ops/dealers/${d.organisation_id}/reinstate`, { method: 'POST', json: { version: d.version } }))}>Reinstate</Button>}
                  {canRecord && d.status !== 'rejected' && receipt?.orgId !== d.organisation_id && (
                    <Button variant="secondary" onClick={() => setReceipt({ orgId: d.organisation_id, purpose: 'deposit', rupees: '', ref: '' })}>
                      Record money received
                    </Button>
                  )}
                </div>
                {receipt?.orgId === d.organisation_id && (
                  <div className="grid gap-2 sm:grid-cols-4">
                    <Select aria-label="Purpose" value={receipt.purpose} onChange={(e) => setReceipt({ ...receipt, purpose: e.target.value })}>
                      <option value="deposit">Security deposit</option>
                      <option value="commission">Commission</option>
                      <option value="vehicle_payment">Vehicle payment</option>
                    </Select>
                    <Input inputMode="numeric" aria-label="Amount in rupees" placeholder="Amount ₹" value={receipt.rupees} onChange={(e) => setReceipt({ ...receipt, rupees: e.target.value.replace(/\D/g, '') })} />
                    <Input aria-label="Bank reference" placeholder="UTR / reference" value={receipt.ref} onChange={(e) => setReceipt({ ...receipt, ref: e.target.value })} />
                    <Button
                      disabled={!receipt.rupees || receipt.ref.trim().length < 6}
                      onClick={() => run(() => api(`/ops/dealers/${d.organisation_id}/receipts`, { method: 'POST', json: { purpose: receipt.purpose, amount_paise: Number(receipt.rupees) * 100, bank_reference: receipt.ref.trim() } }))}
                    >
                      Save
                    </Button>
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
