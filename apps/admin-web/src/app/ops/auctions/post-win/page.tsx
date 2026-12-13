'use client';

import type { PostWinView } from '@trust-drive/contracts';
import { formatINR } from '@trust-drive/domain';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { Alert, Button, Card, Field, Input, Select, Spinner, StatusBadge } from '@trust-drive/web-kit/ui';
import { api, errorMessage } from '@trust-drive/web-kit/api';

const when = (iso: string) => new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
const DOCS = ['rc', 'insurance', 'keys', 'service_book', 'noc', 'form_35'];

/** After the award: PDI, claims, payments, deliveries, overdue items. */
export default function PostWinBoard() {
  const [rows, setRows] = useState<PostWinView[] | null>(null);
  const [overdue, setOverdue] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      setRows((await api<{ data: PostWinView[] }>(`/ops/post-win${overdue ? '?overdue=true' : ''}`)).data);
    } catch (err) {
      setError(errorMessage(err));
      setRows([]);
    }
  }, [overdue]);
  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), 20_000);
    return () => clearInterval(t);
  }, [load]);
  return (
    <div className="space-y-3">
      <Link href="/ops/auctions" className="text-sm text-brand-600">
        ← Auctions
      </Link>
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-bold">Post-win board</h1>
        <label className="flex min-h-11 items-center gap-2 text-sm">
          <input type="checkbox" checked={overdue} onChange={(e) => setOverdue(e.target.checked)} /> Overdue only
        </label>
      </div>
      {error && <Alert>{error}</Alert>}
      {rows === null ? <Spinner /> : rows.length === 0 ? <Card className="text-sm text-muted">No open deals.</Card> : rows.map((p) => <Deal key={p.id} p={p} reload={load} fail={setError} />)}
    </div>
  );
}

function Deal({ p, reload, fail }: { p: PostWinView; reload: () => Promise<void>; fail: (m: string | null) => void }) {
  const [busy, setBusy] = useState(false);
  const [f, setF] = useState({ ref: '', slot: '', mode: 'doorstep', address: '', person: '', phone: '', km: '', docs: ['rc', 'keys'] as string[], price: '', note: '' });
  const late = [p.confirm_deadline, p.pdi_deadline, p.payment_deadline].some((d) => d && new Date(d).getTime() < Date.now()) && !['paid', 'delivered', 'completed'].includes(p.status);
  async function act(path: string, json: Record<string, unknown>) {
    setBusy(true);
    fail(null);
    try {
      await api(path, { method: 'POST', json });
      await reload();
    } catch (err) {
      fail(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Card className={`space-y-2 ${late ? 'border-red-300' : ''}`}>
      <div className="flex items-center justify-between gap-2">
        <Link href={`/ops/auctions/${p.auction_id}`} className="font-semibold text-brand-700">
          {p.title} · {p.auction_number}
        </Link>
        <StatusBadge status={p.status} />
      </div>
      <p className="text-sm">
        {p.dealer} · {formatINR(p.price_paise)}
        {p.price_paise !== p.original_price_paise ? ` (was ${formatINR(p.original_price_paise)})` : ''} · pays {p.pays === 'seller' ? 'the seller' : 'Trust Drive'}
      </p>
      {late && <Alert>Overdue: {[p.status === 'awarded' && `confirm was due ${when(p.confirm_deadline)}`, p.pdi_deadline && p.status === 'pdi_scheduled' && `PDI was due ${when(p.pdi_deadline)}`, p.payment_deadline && p.status === 'payment_pending' && `payment was due ${when(p.payment_deadline)}`].filter(Boolean).join('')}. The next sweep defaults the dealer.</Alert>}
      <ol className="flex gap-1 text-xs" aria-label="Progress">
        {p.steps.map((s) => (
          <li key={s.key} className={`rounded-full px-2 py-0.5 ${s.state === 'done' ? 'bg-emerald-50 text-emerald-800' : s.state === 'current' ? 'bg-brand-50 font-semibold text-brand-700' : 'bg-slate-100 text-slate-500'}`}>
            {s.state === 'done' ? '✓ ' : ''}
            {s.label}
          </li>
        ))}
      </ol>

      {p.status === 'pdi_scheduled' && (
        <Button variant="secondary" disabled={busy} onClick={() => act(`/ops/post-win/${p.id}/pdi`, { passed: true, notes: 'Recorded by staff for the dealer' })}>
          Record PDI for the dealer
        </Button>
      )}
      {p.status === 'mismatch_claimed' && p.claim && (
        <div className="space-y-2 rounded-xl border border-line p-3">
          <p className="text-sm font-semibold">Claim: {p.claim.description}</p>
          {p.claim.requested_reduction_paise && <p className="text-xs text-muted">Dealer asks for {formatINR(p.claim.requested_reduction_paise)} off.</p>}
          <Field label="Decision note (required)">
            <Input value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} />
          </Field>
          <Field label="New price (₹), for a re-price">
            <Input inputMode="numeric" value={f.price} onChange={(e) => setF({ ...f, price: e.target.value.replace(/\D/g, '') })} />
          </Field>
          <div className="grid grid-cols-3 gap-2">
            <Button variant="secondary" disabled={busy || f.note.trim().length < 3} onClick={() => act(`/ops/claims/${p.claim!.id}/decide`, { version: 1, decision: 'reject', note: f.note.trim() })}>
              Reject
            </Button>
            <Button disabled={busy || f.note.trim().length < 3 || !f.price} onClick={() => act(`/ops/claims/${p.claim!.id}/decide`, { version: 1, decision: 'reprice', note: f.note.trim(), new_price_paise: Number(f.price) * 100 })}>
              Re-price
            </Button>
            <Button variant="danger" disabled={busy || f.note.trim().length < 3} onClick={() => act(`/ops/claims/${p.claim!.id}/decide`, { version: 1, decision: 'cancel_deal', note: f.note.trim() })}>
              Cancel deal
            </Button>
          </div>
        </div>
      )}
      {p.status === 'payment_pending' && (
        <div className="space-y-2">
          <Field label={p.pays === 'seller' ? 'Dealer’s payment to the seller (reference)' : 'Bank transfer UTR'}>
            <Input value={f.ref} onChange={(e) => setF({ ...f, ref: e.target.value })} />
          </Field>
          <Button disabled={busy || f.ref.trim().length < 6} onClick={() => act(`/ops/post-win/${p.id}/payment`, { version: p.version, method: p.pays === 'seller' ? 'direct_to_seller' : 'bank_transfer', reference: f.ref.trim() })}>
            Record payment
          </Button>
        </div>
      )}
      {p.status === 'paid' && (
        <div className="space-y-2">
          {!p.delivery ? (
            <>
              <div className="grid grid-cols-2 gap-2">
                <Field label="Delivery">
                  <Select value={f.mode} onChange={(e) => setF({ ...f, mode: e.target.value })}>
                    <option value="doorstep">Doorstep</option>
                    <option value="hub">At the hub</option>
                  </Select>
                </Field>
                <Field label="Slot">
                  <Input type="datetime-local" value={f.slot} onChange={(e) => setF({ ...f, slot: e.target.value })} />
                </Field>
              </div>
              {f.mode === 'doorstep' && (
                <Field label="Address">
                  <Input value={f.address} onChange={(e) => setF({ ...f, address: e.target.value })} />
                </Field>
              )}
              <div className="grid grid-cols-2 gap-2">
                <Field label="Delivery person">
                  <Input value={f.person} onChange={(e) => setF({ ...f, person: e.target.value })} />
                </Field>
                <Field label="Phone">
                  <Input inputMode="tel" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} />
                </Field>
              </div>
              <Button disabled={busy || !f.slot || (f.mode === 'doorstep' && f.address.trim().length < 5)} onClick={() => act(`/ops/post-win/${p.id}/delivery`, { version: p.version, mode: f.mode, slot_at: new Date(f.slot).toISOString(), ...(f.address ? { address: f.address.trim() } : {}), ...(f.person ? { person: f.person.trim() } : {}), ...(f.phone ? { phone: f.phone.trim() } : {}) })}>
                Schedule delivery
              </Button>
            </>
          ) : (
            <p className="text-sm">
              Delivery: {p.delivery.mode} {p.delivery.slot_at ? `on ${when(p.delivery.slot_at)}` : ''} {p.delivery.person ? `· ${p.delivery.person}` : ''}
            </p>
          )}
          <div className="space-y-2 rounded-xl border border-line p-3">
            <h3 className="text-sm font-semibold">Handover</h3>
            <Field label="Odometer at handover (km)">
              <Input inputMode="numeric" value={f.km} onChange={(e) => setF({ ...f, km: e.target.value.replace(/\D/g, '') })} />
            </Field>
            <fieldset className="grid grid-cols-3 gap-1 text-sm">
              <legend className="text-sm font-medium">Documents handed over</legend>
              {DOCS.map((d) => (
                <label key={d} className="flex min-h-11 items-center gap-2">
                  <input type="checkbox" checked={f.docs.includes(d)} onChange={(e) => setF({ ...f, docs: e.target.checked ? [...f.docs, d] : f.docs.filter((x) => x !== d) })} />
                  {d.replace(/_/g, ' ')}
                </label>
              ))}
            </fieldset>
            <Button disabled={busy || !f.km || !f.docs.includes('rc')} onClick={() => act(`/ops/post-win/${p.id}/deliver`, { version: p.version, handover_km: Number(f.km), documents: f.docs, checklist: [{ item: 'Keys', ok: f.docs.includes('keys') }, { item: 'Documents', ok: true }] })}>
              Handover done: complete the deal
            </Button>
          </div>
        </div>
      )}
    </Card>
  );
}
