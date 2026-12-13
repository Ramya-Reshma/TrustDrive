'use client';

import type { PostWinView } from '@trust-drive/contracts';
import { formatINR } from '@trust-drive/domain';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { Alert, Button, Card, Field, Input, Spinner } from '@trust-drive/web-kit/ui';
import { api, errorMessage } from '@trust-drive/web-kit/api';
import { uploadFile } from '@trust-drive/web-kit/upload';

/** One purchase after the win: confirm → inspect → pay → delivery → RTO transfer. */
export default function WonPage() {
  const { id } = useParams<{ id: string }>();
  const [v, setV] = useState<PostWinView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [claim, setClaim] = useState(false);
  const [form, setForm] = useState({ item: '', description: '', reduction: '' });
  const [photos, setPhotos] = useState<string[]>([]);

  const load = useCallback(async () => {
    try {
      setV((await api<{ data: PostWinView }>(`/dealer/results/${id}`)).data);
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [id]);
  useEffect(() => {
    void load();
    const poll = setInterval(() => void load(), 15_000);
    return () => clearInterval(poll);
  }, [load]);

  async function run(fn: () => Promise<unknown>) {
    setBusy(true);
    setError(null);
    try {
      await fn();
      await load();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }
  const post = (path: string, json?: unknown) => api(`/dealer/results/${id}${path}`, { method: 'POST', json, idempotencyKey: crypto.randomUUID() });

  if (!v) return error ? <Alert>{error}</Alert> : <Spinner />;
  const ended = ['defaulted', 'cancelled'].includes(v.status);

  return (
    <div className="mx-auto max-w-xl space-y-4">
      <Link href="/dealer" className="text-sm text-brand-600">
        ← My dealer page
      </Link>
      <div>
        <h1 className="text-xl font-bold">{v.title}</h1>
        <p className="text-sm text-muted">
          {v.auction_number} · {formatINR(v.price_paise)}
          {v.price_paise !== v.original_price_paise && ` (was ${formatINR(v.original_price_paise)})`} · buyer&apos;s premium {formatINR(v.buyer_premium_paise)}
        </p>
      </div>

      {/* The tracker: words and marks, not colours alone. */}
      <ol className="grid grid-cols-5 gap-1 text-center text-xs" aria-label="Progress">
        {v.steps.map((s, i) => (
          <li key={s.key} aria-current={s.state === 'current' ? 'step' : undefined} className={`rounded-lg border px-1 py-2 ${s.state === 'done' ? 'border-emerald-200 bg-emerald-50 text-emerald-800' : s.state === 'current' ? 'border-brand-500 bg-brand-50 font-semibold text-brand-700' : 'border-line text-muted'}`}>
            <span aria-hidden="true" className="block text-base">
              {s.state === 'done' ? '✓' : i + 1}
            </span>
            {s.label}
            <span className="sr-only"> ({s.state === 'done' ? 'done' : s.state === 'current' ? 'now' : 'later'})</span>
          </li>
        ))}
      </ol>

      {ended && <Alert kind={v.status === 'cancelled' ? 'info' : 'error'}>{v.status === 'cancelled' ? 'This deal was cancelled after your claim, at no cost to you.' : 'This purchase ended because a deadline was missed.'}</Alert>}
      {error && <Alert>{error}</Alert>}

      {v.status === 'awarded' && (
        <Card className="space-y-2">
          <h2 className="font-semibold">Confirm your purchase</h2>
          <p className="text-sm">Confirm by {new Date(v.confirm_deadline).toLocaleString('en-IN')}, or part of your deposit is forfeited.</p>
          <Button className="w-full" disabled={busy} onClick={() => run(() => post('/confirm'))}>
            Confirm purchase
          </Button>
        </Card>
      )}

      {v.status === 'pdi_scheduled' && (
        <Card className="space-y-3">
          <h2 className="font-semibold">Check the car</h2>
          <p className="text-sm">Inspect the car against its report by {v.pdi_deadline && new Date(v.pdi_deadline).toLocaleString('en-IN')}. If it matches, confirm. If it does not, raise a claim with photos.</p>
          <Button className="w-full" disabled={busy} onClick={() => run(() => post('/pdi', { passed: true }))}>
            The car matches its report
          </Button>
          <Button variant="secondary" className="w-full" onClick={() => setClaim((c) => !c)} aria-expanded={claim}>
            Something does not match
          </Button>
          {claim && (
            <div className="space-y-3 border-t border-line pt-3">
              <Field label="What does not match the report?">
                <Input value={form.item} onChange={(e) => setForm({ ...form, item: e.target.value })} placeholder="e.g. Dent on rear door" />
              </Field>
              <Field label="Describe it" hint="At least 10 characters.">
                <textarea className="block min-h-24 w-full rounded-xl border border-line bg-surface p-3 text-base" value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
              </Field>
              <Field label="Price reduction you ask for (₹, optional)">
                <Input inputMode="numeric" value={form.reduction} onChange={(e) => setForm({ ...form, reduction: e.target.value.replace(/\D/g, '') })} />
              </Field>
              <Field label="Photos" hint={`${photos.length} added`}>
                <input
                  type="file"
                  accept="image/*"
                  capture="environment"
                  onChange={async (e) => {
                    const file = e.target.files?.[0];
                    if (!file) return;
                    try {
                      setPhotos([...photos, await uploadFile(file, 'dealer_document')]);
                    } catch (err) {
                      setError(errorMessage(err));
                    }
                  }}
                />
              </Field>
              <Button
                className="w-full"
                disabled={busy || form.item.trim().length < 2 || form.description.trim().length < 10}
                onClick={() =>
                  run(() =>
                    post('/claims', {
                      items: [{ code: 'other', label: form.item.trim() }],
                      description: form.description.trim(),
                      ...(form.reduction ? { requested_reduction_paise: Number(form.reduction) * 100 } : {}),
                      media_ids: photos,
                    }),
                  )
                }
              >
                Send claim
              </Button>
            </div>
          )}
        </Card>
      )}

      {v.status === 'mismatch_claimed' && v.claim && <Alert kind="info">Your claim is with our quality team. You will hear back soon, and no deadline runs against you meanwhile.</Alert>}
      {v.claim && v.claim.status !== 'open' && (
        <Alert kind={v.claim.status === 'rejected' ? 'error' : 'success'}>
          Claim {v.claim.status === 'repriced' ? 'upheld: price reduced' : v.claim.status === 'rejected' ? 'not upheld' : 'upheld: deal cancelled'}
          {v.claim.decision_note ? `: ${v.claim.decision_note}` : ''}
        </Alert>
      )}

      {v.status === 'payment_pending' && (
        <Card className="space-y-2">
          <h2 className="font-semibold">Pay {formatINR(v.price_paise)}</h2>
          <p className="text-sm">Due by {v.payment_deadline && new Date(v.payment_deadline).toLocaleString('en-IN')}.</p>
          {v.pays === 'seller' ? (
            <p className="text-sm">Pay the seller directly. Our team will record the payment reference once you have paid, and will share the seller&apos;s bank details.</p>
          ) : (
            <>
              <p className="text-sm">Pay Trust Drive online, or by bank transfer (our team will record the UTR).</p>
              {v.can_pay_online && (
                <Button
                  className="w-full"
                  disabled={busy}
                  onClick={() =>
                    run(async () => {
                      const order = (await api<{ data: { provider: string } }>(`/dealer/results/${id}/pay`, { method: 'POST' })).data;
                      if (order.provider === 'simulated') await api(`/dealer/results/${id}/pay/simulate`, { method: 'POST' });
                      else setError('Online payment opens in the payment window.');
                    })
                  }
                >
                  Pay online
                </Button>
              )}
            </>
          )}
        </Card>
      )}

      {v.status === 'paid' && (
        <Card className="space-y-1">
          <h2 className="font-semibold">Payment received</h2>
          <p className="text-sm">{v.delivery ? `Delivery: ${v.delivery.mode === 'doorstep' ? 'doorstep' : 'pick up at the hub'}${v.delivery.slot_at ? ` on ${new Date(v.delivery.slot_at).toLocaleString('en-IN')}` : ''}${v.delivery.address ? `, ${v.delivery.address}` : ''}.` : 'Our team is arranging delivery and will confirm the slot.'}</p>
        </Card>
      )}

      {v.status === 'completed' && (
        <Card className="space-y-2">
          <Alert kind="success">Delivered. The car is yours.</Alert>
          <p className="text-sm">Documents handed over: {v.documents_handed.map((d) => d.replace(/_/g, ' ')).join(', ') || '—'}.</p>
          <p className="text-sm">{v.rto_transfer_id ? 'The RTO transfer has started with you as the new owner. Track it on your dealer page.' : 'The RTO transfer will start shortly.'}</p>
        </Card>
      )}
    </div>
  );
}
