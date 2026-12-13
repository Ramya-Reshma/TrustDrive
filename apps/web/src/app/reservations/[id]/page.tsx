'use client';

import type { ReservationView } from '@trust-drive/contracts';
import { SaleOrderAddons } from '@/components/addons';
import { formatINR } from '@trust-drive/domain';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { Alert, Button, Card, Spinner, StatusBadge } from '@trust-drive/web-kit/ui';
import { api, errorMessage } from '@trust-drive/web-kit/api';
import { useSession } from '@trust-drive/web-kit/session';

declare global {
  interface Window {
    Razorpay?: new (options: Record<string, unknown>) => { open: () => void };
  }
}

function loadRazorpay(): Promise<void> {
  if (window.Razorpay) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'https://checkout.razorpay.com/v1/checkout.js';
    s.onload = () => resolve();
    s.onerror = () => reject(new Error('Could not load the payment window'));
    document.body.appendChild(s);
  });
}

function useCountdown(until: string | undefined) {
  const [left, setLeft] = useState(0);
  useEffect(() => {
    if (!until) return;
    const tick = () => setLeft(Math.max(0, Math.floor((Date.parse(until) - Date.now()) / 1000)));
    tick();
    const t = setInterval(tick, 1000);
    return () => clearInterval(t);
  }, [until]);
  return `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`;
}

export default function ReservationPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { me, loading } = useSession();
  const [r, setR] = useState<ReservationView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const countdown = useCountdown(r?.status === 'pending_payment' ? r.hold_expires_at : undefined);

  const load = useCallback(async () => {
    try {
      setR((await api<{ data: ReservationView }>(`/reservations/${id}`)).data);
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [id]);
  useEffect(() => {
    if (!loading && !me) router.replace(`/login?next=/reservations/${id}`);
    if (me) void load();
  }, [loading, me, id, load, router]);

  async function pay() {
    if (!r?.checkout) return;
    setBusy(true);
    setError(null);
    try {
      if (r.checkout.provider === 'simulated') {
        setR((await api<{ data: ReservationView }>(`/reservations/${id}/simulate-payment`, { method: 'POST' })).data);
      } else {
        await loadRazorpay();
        const checkout = r.checkout;
        await new Promise<void>((resolve, reject) => {
          const rz = new window.Razorpay!({
            key: checkout.key_id,
            order_id: checkout.provider_order_id,
            amount: checkout.amount_paise,
            currency: checkout.currency,
            name: 'Trust Drive',
            description: `Reservation ${r.reservation_number}`,
            theme: { color: '#1f9d3a' },
            handler: async (resp: { razorpay_order_id: string; razorpay_payment_id: string; razorpay_signature: string }) => {
              try {
                setR((await api<{ data: ReservationView }>(`/reservations/${id}/checkout-result`, { method: 'POST', json: resp })).data);
                resolve();
              } catch (err) {
                reject(err);
              }
            },
            modal: { ondismiss: () => resolve() },
          });
          rz.open();
        });
      }
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function cancel() {
    if (!confirm(r?.status === 'confirmed' ? 'Cancel the reservation? Your deposit will be refunded in full.' : 'Cancel this reservation?')) return;
    setBusy(true);
    try {
      setR((await api<{ data: ReservationView }>(`/reservations/${id}/cancel`, { method: 'POST', json: {} })).data);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  if (!r) return error ? <Alert>{error}</Alert> : <Spinner />;

  return (
    <div className="mx-auto max-w-md space-y-4">
      <h1 className="text-2xl font-bold">Your reservation</h1>
      <Card className="space-y-2">
        <div className="flex items-center justify-between">
          <Link href={`/cars/${r.listing_slug}`} className="font-semibold text-brand-700">
            {r.listing_title}
          </Link>
          <StatusBadge status={r.status} />
        </div>
        <p className="text-xs text-muted">{r.reservation_number}</p>
        <dl className="space-y-1 text-sm">
          <div className="flex justify-between">
            <dt className="text-muted">Car price (locked)</dt>
            <dd className="font-medium">{formatINR(r.price_snapshot_paise)}</dd>
          </div>
          <div className="flex justify-between">
            <dt className="text-muted">Refundable deposit</dt>
            <dd className="font-medium">{formatINR(r.deposit_paise)}</dd>
          </div>
        </dl>
      </Card>

      {r.sale_order_id && <SaleOrderAddons saleOrderId={r.sale_order_id} />}

      {error && <Alert>{error}</Alert>}

      {r.status === 'pending_payment' && (
        <Card className="space-y-3">
          <p className="text-sm">
            Pay the deposit within <span className="font-semibold tabular-nums">{countdown}</span> to hold this car for you. Nobody else can reserve it meanwhile.
          </p>
          <Button onClick={pay} disabled={busy || !r.checkout} className="w-full">
            {busy ? 'Processing…' : `Pay ${formatINR(r.deposit_paise)}${r.checkout?.provider === 'simulated' ? ' (test mode)' : ''}`}
          </Button>
          {r.checkout?.provider === 'simulated' && <p className="text-xs text-muted">Test payments: no real money moves. Real payments use Razorpay (UPI, cards, net banking).</p>}
        </Card>
      )}
      {r.status === 'confirmed' && (
        <Alert kind="success">The car is reserved for you. Our team will call you within a few hours to arrange paperwork, financing and delivery.</Alert>
      )}
      {r.status === 'converted' && <Alert kind="success">Your purchase is in progress. Thank you for choosing Trust Drive.</Alert>}
      {r.status === 'expired' && <Alert kind="info">The payment window closed, so the car has been released. You can reserve it again if it is still available.</Alert>}
      {(r.status === 'refunded' || r.status === 'cancelled') && <Alert kind="info">Reservation cancelled.{r.status === 'refunded' ? ' Your deposit has been refunded (3–5 working days to reach your account).' : ''}</Alert>}

      {(r.status === 'pending_payment' || r.status === 'confirmed') && (
        <Button variant="secondary" onClick={cancel} disabled={busy} className="w-full">
          Cancel reservation
        </Button>
      )}
      <Link href="/account" className="block text-center text-sm font-semibold text-brand-600">
        My account
      </Link>
    </div>
  );
}
