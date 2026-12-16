'use client';

import type { DealerStatsView, DealerView, KamOption } from '@trust-drive/contracts';
import { formatINR } from '@trust-drive/domain';
import { useCallback, useEffect, useState } from 'react';
import { Alert, Button, Card, Input, Select, Spinner, StatusBadge } from '@trust-drive/web-kit/ui';
import { api, errorMessage } from '@trust-drive/web-kit/api';
import { useSession } from '@trust-drive/web-kit/session';

const DOC_LABEL: Record<string, string> = {
  gstin_certificate: 'GSTIN certificate',
  pan_card: 'PAN card',
  trade_licence: 'Trade licence',
  cancelled_cheque: 'Cancelled cheque',
  owner_selfie: "Owner's selfie",
  shop_photo: 'Place of business',
  aadhaar_front: 'Aadhaar front',
  aadhaar_back: 'Aadhaar back',
  signed_agreement: 'Signed dealer agreement (Aadhaar eSign)',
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

/** A masked phone number with a button that shows the full number. Each look is recorded against the staff member. */
function MemberPhone({ orgId, member, canReveal }: { orgId: string; member: DealerView['members'][number]; canReveal: boolean }) {
  const [phone, setPhone] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  async function show() {
    setFailed(false);
    try {
      setPhone((await api<{ data: { phone: string } }>(`/ops/dealers/${orgId}/members/${member.user_id}/phone`, { method: 'POST' })).data.phone);
    } catch {
      setFailed(true);
    }
  }
  return (
    <span>
      {member.name ? `${member.name} · ` : ''}
      {phone ?? member.phone_masked} ({member.member_role})
      {canReveal && !phone && (
        <button onClick={show} className="ml-2 text-xs font-semibold text-brand-600 underline">
          Show phone number
        </button>
      )}
      {failed && <span className="ml-2 text-xs text-red-700">Could not show it</span>}
    </span>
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
            {['onboarding', 'applied', 'active', 'suspended', 'rejected'].map((s) => (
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
                  {d.legal_name} · {d.gstin ? `GSTIN ${d.gstin}` : 'GSTIN not given yet'} · {d.operating_cities.join(', ')} · strikes {d.strikes}
                </p>
                <p className="text-xs text-muted">
                  Deposit {formatINR(d.deposit_held_paise)} of {formatINR(d.deposit_required_paise)} · owes {formatINR(d.commission_due_paise)}
                </p>
                {(d.owner_name || d.address) && (
                  <p className="text-xs text-muted">
                    {d.owner_name && <>Owner {d.owner_name}</>}
                    {d.owner_name && d.address && ' · '}
                    {d.address && <>Address {d.address}</>}
                  </p>
                )}
                <p className="text-xs text-muted">
                  Members:{' '}
                  {d.members.map((m, i) => (
                    <span key={m.user_id}>
                      {i > 0 && ', '}
                      <MemberPhone orgId={d.organisation_id} member={m} canReveal={canManage} />
                    </span>
                  ))}
                </p>
                {d.onboarding && (
                  <p className="text-xs text-muted">
                    Joined through the Partners app
                    {!d.onboarding.shop_location && d.onboarding.submitted_at && ' · Shop photo location not shared'}
                    {d.onboarding.shop_location && (
                      <>
                        {' · '}
                        <a className="underline" target="_blank" rel="noreferrer" href={`https://www.openstreetmap.org/?mlat=${d.onboarding.shop_location.lat}&mlon=${d.onboarding.shop_location.lng}#map=17/${d.onboarding.shop_location.lat}/${d.onboarding.shop_location.lng}`}>
                          Shop photo location
                        </a>
                        {d.onboarding.shop_location.accuracy_m != null && ` (±${Math.round(d.onboarding.shop_location.accuracy_m)} m)`}
                      </>
                    )}
                    {' · '}
                    {d.onboarding.agreement_signed_at ? `Agreement ${d.onboarding.agreement_version} signed ${new Date(d.onboarding.agreement_signed_at).toLocaleString('en-IN')} (${d.onboarding.esign_aadhaar_last4 ? `Aadhaar …${d.onboarding.esign_aadhaar_last4}` : 'phone code'})` : 'Agreement not signed yet'}
                    {d.onboarding.trial_ends_at && ` · Free trial until ${new Date(d.onboarding.trial_ends_at).toLocaleString('en-IN')}`}
                  </p>
                )}
                {d.status === 'active' && <DealerStats orgId={d.organisation_id} canManage={canManage} />}
                {d.eligible_reasons.length > 0 && d.status === 'active' && <p className="text-xs text-amber-700">Cannot bid: {d.eligible_reasons.join('; ')}</p>}
                <ul className="space-y-1">
                  {d.documents.map((doc) => (
                    <li key={doc.doc_type} className="flex flex-wrap items-center justify-between gap-2">
                      <span className="flex items-center gap-2">
                        <DocLink mediaId={doc.media_id} label={DOC_LABEL[doc.doc_type] ?? doc.doc_type} />
                        <StatusBadge status={doc.status} />
                      </span>
                      {canManage && doc.status === 'uploaded' && doc.doc_type !== 'signed_agreement' && (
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

/** Buying limit, record at auction and the account manager. Loaded on demand. */
function DealerStats({ orgId, canManage }: { orgId: string; canManage: boolean }) {
  const [open, setOpen] = useState(false);
  const [st, setSt] = useState<DealerStatsView | null>(null);
  const [kams, setKams] = useState<KamOption[]>([]);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      setSt((await api<{ data: DealerStatsView }>(`/ops/dealers/${orgId}/stats`)).data);
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [orgId]);
  useEffect(() => {
    if (!open) return;
    void load();
    if (canManage) api<{ data: KamOption[] }>('/ops/dealer-kams').then((r) => setKams(r.data)).catch(() => undefined);
  }, [open, load, canManage]);
  const pct = (n: number | null) => (n === null ? '—' : `${n}%`);
  return (
    <div>
      <button onClick={() => setOpen(!open)} aria-expanded={open} className="text-sm font-semibold text-brand-600">
        {open ? 'Hide' : 'Show'} auction record
      </button>
      {open && (
        <div className="mt-2 space-y-2 rounded-xl bg-canvas p-3 text-sm">
          {error && <Alert>{error}</Alert>}
          {!st ? (
            <Spinner />
          ) : (
            <>
              <dl className="grid grid-cols-2 gap-x-3 gap-y-1">
                <dt className="text-muted">Buying limit</dt>
                <dd className="font-medium">
                  {formatINR(st.buying_limit_paise)} ({st.multiplier}× {formatINR(st.deposit_held_paise)})
                </dd>
                <dt className="text-muted">Strikes</dt>
                <dd className="font-medium">{st.strikes}</dd>
                <dt className="text-muted">Auctions bid / won</dt>
                <dd className="font-medium">
                  {st.auctions_bid} / {st.auctions_won} (win rate {pct(st.win_rate_pct)})
                </dd>
                <dt className="text-muted">Winning bid vs final price</dt>
                <dd className="font-medium">{pct(st.avg_bid_vs_result_pct)}</dd>
                <dt className="text-muted">Time to payment</dt>
                <dd className="font-medium">{st.avg_hours_to_payment === null ? '—' : `${st.avg_hours_to_payment} h`}</dd>
                <dt className="text-muted">Claims</dt>
                <dd className="font-medium">{st.claims}</dd>
                <dt className="text-muted">Open integrity flags</dt>
                <dd className="font-medium">{st.open_flags}</dd>
              </dl>
              <div>
                <p className="text-muted">Key account manager</p>
                {canManage ? (
                  <Select
                    aria-label="Key account manager"
                    value={st.kam?.id ?? ''}
                    onChange={async (e) => {
                      try {
                        await api(`/ops/dealers/${orgId}/kam`, { method: 'PUT', json: { kam_user_id: e.target.value || null } });
                        await load();
                      } catch (err) {
                        setError(errorMessage(err));
                      }
                    }}
                  >
                    <option value="">None</option>
                    {kams.map((k) => (
                      <option key={k.id} value={k.id}>
                        {k.name ?? k.phone} · {k.phone}
                      </option>
                    ))}
                  </Select>
                ) : (
                  <p className="font-medium">{st.kam ? `${st.kam.name ?? ''} ${st.kam.phone ?? ''}` : 'None'}</p>
                )}
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
