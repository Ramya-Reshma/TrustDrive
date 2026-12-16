'use client';

import type { ReservationView, SaleOrderView } from '@trust-drive/contracts';
import { formatINR } from '@trust-drive/domain';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { Alert, Button, Card, Input, Spinner, StatusBadge } from '@trust-drive/web-kit/ui';
import { api, errorMessage } from '@trust-drive/web-kit/api';
import { useSession } from '@trust-drive/web-kit/session';
import { CustomerPhone } from '@/components/customer-phone';

export default function SalesPage() {
  const { me } = useSession();
  const canSell = !!me?.permissions.includes('commerce.sale.manage');
  const canRecord = !!me?.permissions.includes('commerce.payment.record');
  const [reservations, setReservations] = useState<ReservationView[] | null>(null);
  const [orders, setOrders] = useState<SaleOrderView[] | null>(null);
  const [payment, setPayment] = useState<{ soId: string; rupees: string; ref: string } | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [r, s] = await Promise.all([
        canSell ? api<{ data: ReservationView[] }>('/ops/reservations?status=confirmed') : Promise.resolve({ data: [] }),
        api<{ data: SaleOrderView[] }>('/ops/sale-orders'),
      ]);
      setReservations(r.data);
      setOrders(s.data);
    } catch (err) {
      setError(errorMessage(err));
      setReservations([]);
      setOrders([]);
    }
  }, [canSell]);
  useEffect(() => {
    if (me) void load();
  }, [me, load]);

  async function run(fn: () => Promise<unknown>) {
    setError(null);
    try {
      await fn();
      setPayment(null);
      await load();
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  if (!reservations || !orders) return error ? <Alert>{error}</Alert> : <Spinner />;

  return (
    <div className="space-y-4">
      <h1 className="text-xl font-bold">Sales</h1>
      {error && <Alert>{error}</Alert>}

      {canSell && (
        <section className="space-y-2">
          <h2 className="font-semibold">Reserved cars (deposit paid)</h2>
          {reservations.length === 0 ? (
            <Card className="text-sm text-muted">No confirmed reservations.</Card>
          ) : (
            reservations.map((r) => (
              <Card key={r.id} className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <Link href={`${process.env.NEXT_PUBLIC_TRUSTDRIVE_URL}/cars/${r.listing_slug}`} className="font-semibold text-brand-700">
                    {r.listing_title}
                  </Link>
                  <p className="text-xs text-muted">
                    {r.reservation_number} · price {formatINR(r.price_snapshot_paise)} · deposit {formatINR(r.deposit_paise)}
                  </p>
                </div>
                <Button onClick={() => run(() => api('/ops/sale-orders', { method: 'POST', json: { reservation_id: r.id } }))}>Start sale</Button>
              </Card>
            ))
          )}
        </section>
      )}

      <section className="space-y-2">
        <h2 className="font-semibold">Sale orders</h2>
        {orders.length === 0 ? (
          <Card className="text-sm text-muted">No sale orders yet.</Card>
        ) : (
          orders.map((o) => (
            <Card key={o.id} className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="font-semibold">{o.listing_title}</span>
                <StatusBadge status={o.status} />
              </div>
              <p className="text-xs text-muted">
                {o.so_number} · {o.registration} · buyer <CustomerPhone userId={o.buyer_user_id} masked={o.buyer_phone_masked} />
              </p>
              <dl className="grid grid-cols-3 gap-2 text-sm">
                <div>
                  <dt className="text-xs text-muted">Price</dt>
                  <dd className="font-medium">{formatINR(o.agreed_price_paise)}</dd>
                </div>
                <div>
                  <dt className="text-xs text-muted">Received</dt>
                  <dd className="font-medium">{formatINR(o.paid_paise)}</dd>
                </div>
                <div>
                  <dt className="text-xs text-muted">Balance</dt>
                  <dd className="font-medium">{formatINR(o.balance_paise)}</dd>
                </div>
              </dl>
              <ul className="text-xs text-muted">
                {o.payments.map((p) => (
                  <li key={p.id}>
                    {p.purpose.replace('_', ' ')} · {p.provider.replace('_', ' ')} · {formatINR(p.amount_paise)} · {p.status}
                    {p.reference ? ` · ${p.reference}` : ''}
                  </li>
                ))}
              </ul>
              <div className="flex flex-wrap gap-2">
                {canRecord && o.status === 'payment_pending' && payment?.soId !== o.id && (
                  <Button variant="secondary" onClick={() => setPayment({ soId: o.id, rupees: String(o.balance_paise / 100), ref: '' })}>
                    Record bank payment
                  </Button>
                )}
                {canSell && o.status === 'paid' && (
                  <Button
                    onClick={() => {
                      const km = prompt('Odometer reading at handover (km)?');
                      if (km && /^\d+$/.test(km)) void run(() => api(`/ops/sale-orders/${o.id}/deliver`, { method: 'POST', json: { version: o.version, delivery_km: Number(km) } }));
                    }}
                  >
                    Mark delivered
                  </Button>
                )}
                {me?.permissions.includes('finance.ledger.read') && (
                  <Link href={`/ops/finance?vehicle=${o.vehicle_id}`} className="inline-flex min-h-11 items-center px-3 text-sm font-semibold text-brand-600">
                    Profit &amp; loss
                  </Link>
                )}
              </div>
              {payment?.soId === o.id && (
                <div className="grid gap-2 sm:grid-cols-[1fr_1fr_auto]">
                  <Input inputMode="numeric" aria-label="Amount in rupees" value={payment.rupees} onChange={(e) => setPayment({ ...payment, rupees: e.target.value.replace(/\D/g, '') })} />
                  <Input aria-label="Bank reference (UTR)" placeholder="UTR / reference" value={payment.ref} onChange={(e) => setPayment({ ...payment, ref: e.target.value })} />
                  <Button
                    disabled={!payment.rupees || payment.ref.trim().length < 6}
                    onClick={() => run(() => api(`/ops/sale-orders/${o.id}/payments`, { method: 'POST', json: { amount_paise: Number(payment.rupees) * 100, bank_reference: payment.ref.trim() } }))}
                  >
                    Save
                  </Button>
                </div>
              )}
            </Card>
          ))
        )}
      </section>
    </div>
  );
}
