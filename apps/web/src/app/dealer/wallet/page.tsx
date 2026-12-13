'use client';

import type { TopUpOrderView, WalletView } from '@trust-drive/contracts';
import { formatINR } from '@trust-drive/domain';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { Alert, Button, Card, Field, Input, Spinner, StatusBadge } from '@trust-drive/web-kit/ui';
import { api, errorMessage } from '@trust-drive/web-kit/api';

/** The dealer's wallet: refundable deposit, buying limit, top-up and refund request. */
export default function WalletPage() {
  const [w, setW] = useState<WalletView | null>(null);
  const [amount, setAmount] = useState('25000');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setW((await api<{ data: WalletView }>('/dealer/wallet')).data);
    } catch (err) {
      setError(errorMessage(err));
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  async function run(fn: () => Promise<string | void>) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const done = await fn();
      if (done) setNotice(done);
      await load();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  if (!w) return error ? <Alert>{error}</Alert> : <Spinner />;
  const used = w.buying_limit_paise ? Math.min(100, Math.round((w.exposure_paise / w.buying_limit_paise) * 100)) : 0;
  return (
    <div className="mx-auto max-w-xl space-y-4">
      <Link href="/dealer" className="text-sm text-brand-600">
        ← My dealer page
      </Link>
      <h1 className="text-2xl font-bold">Wallet</h1>
      <Card className="space-y-3">
        <div className="grid grid-cols-2 gap-3 text-sm">
          <div>
            <p className="text-xs text-muted">Security deposit (refundable)</p>
            <p className="text-lg font-bold">{formatINR(w.deposit_held_paise)}</p>
          </div>
          <div>
            <p className="text-xs text-muted">Buying limit ({w.multiplier}× deposit)</p>
            <p className="text-lg font-bold">{formatINR(w.buying_limit_paise)}</p>
          </div>
        </div>
        <div>
          <div className="flex justify-between text-xs">
            <span>{formatINR(w.exposure_paise)} in use</span>
            <span>{formatINR(w.available_paise)} available</span>
          </div>
          <div className="mt-1 h-2 overflow-hidden rounded-full bg-canvas" role="progressbar" aria-valuenow={used} aria-valuemin={0} aria-valuemax={100} aria-label="Buying limit used">
            <div className="h-full bg-brand-500" style={{ width: `${used}%` }} />
          </div>
          <p className="mt-1 text-xs text-muted">
            Leading bids and cars you won but have not paid for count against your limit. {w.open_bids} open bid{w.open_bids === 1 ? '' : 's'}, {w.open_awards} car{w.open_awards === 1 ? '' : 's'} to complete.
          </p>
        </div>
        {w.deposit_held_paise < w.deposit_required_paise && <Alert>Your deposit is below the {formatINR(w.deposit_required_paise)} needed to bid. Top up to keep bidding.</Alert>}
      </Card>

      <Card className="space-y-3">
        <h2 className="font-semibold">Top up your deposit</h2>
        <Field label="Amount (₹)" hint="A bigger deposit raises your buying limit 40-fold.">
          <Input inputMode="numeric" value={amount} onChange={(e) => setAmount(e.target.value.replace(/\D/g, ''))} />
        </Field>
        <Button
          className="w-full"
          disabled={busy || Number(amount) < 1000}
          onClick={() =>
            run(async () => {
              const order = (await api<{ data: TopUpOrderView }>('/dealer/wallet/top-up', { method: 'POST', json: { amount_paise: Number(amount) * 100 }, idempotencyKey: crypto.randomUUID() })).data;
              if (order.provider === 'simulated') {
                await api(`/dealer/wallet/top-up/${order.topup_id}/simulate`, { method: 'POST' });
                return 'Deposit received (test gateway).';
              }
              return 'Complete the payment in the payment window; your limit updates as soon as it is confirmed.';
            })
          }
        >
          Add {amount ? formatINR(Number(amount) * 100) : 'money'}
        </Button>
        {notice && <Alert kind="success">{notice}</Alert>}
        {error && <Alert>{error}</Alert>}
      </Card>

      <Card className="space-y-2">
        <h2 className="font-semibold">Refund</h2>
        {w.refund && ['requested', 'approved'].includes(w.refund.status) ? (
          <Alert kind="info">
            Refund {w.refund.refund_number} of {formatINR(w.refund.amount_paise)} is {w.refund.status === 'requested' ? 'waiting for approval' : 'approved and being paid'}.
          </Alert>
        ) : (
          <>
            <p className="text-sm text-muted">Ask for your deposit back. Not possible while you have open bids, cars to complete or unpaid invoices.</p>
            {w.refund_blocked_reason && <Alert kind="info">{w.refund_blocked_reason}</Alert>}
            <Button variant="secondary" className="w-full" disabled={busy || !!w.refund_blocked_reason || w.deposit_held_paise <= 0} onClick={() => run(async () => { await api('/dealer/wallet/refund-request', { method: 'POST', json: {}, idempotencyKey: crypto.randomUUID() }); return 'Refund requested.'; })}>
              Request a refund
            </Button>
          </>
        )}
      </Card>

      {w.kam && (
        <Card className="text-sm">
          <p className="text-xs text-muted">Your account manager</p>
          <p className="font-semibold">{w.kam.name ?? 'Your Trust Drive manager'}</p>
          {w.kam.phone && (
            <a href={`tel:${w.kam.phone}`} className="text-brand-600">
              {w.kam.phone}
            </a>
          )}
        </Card>
      )}

      {w.topups.length > 0 && (
        <Card className="space-y-1">
          <h2 className="font-semibold">Recent top-ups</h2>
          {w.topups.map((t) => (
            <div key={t.id} className="flex items-center justify-between text-sm">
              <span>
                {t.topup_number} · {formatINR(t.amount_paise)}
              </span>
              <StatusBadge status={t.status} />
            </div>
          ))}
        </Card>
      )}
    </div>
  );
}
