'use client';

import type { InvoiceView, ReservationView, TestDriveView } from '@trust-drive/contracts';
import { formatINR } from '@trust-drive/domain';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { InvoiceList } from '@trust-drive/web-kit/invoices';
import { api } from '@trust-drive/web-kit/api';
import { useSession } from '@trust-drive/web-kit/session';
import { Card, Spinner, StatusBadge } from '@trust-drive/web-kit/ui';

/** Buy mode: reservations, test drives and invoices of a buyer, with their status, in one place. */
export default function BookingsPage() {
  const router = useRouter();
  const { me, loading } = useSession();
  const [reservations, setReservations] = useState<ReservationView[] | null>(null);
  const [drives, setDrives] = useState<TestDriveView[] | null>(null);
  const [invoices, setInvoices] = useState<InvoiceView[] | null>(null);

  useEffect(() => {
    if (!loading && !me) router.replace('/login?next=/bookings');
  }, [loading, me, router]);
  useEffect(() => {
    if (!me) return;
    api<{ data: ReservationView[] }>('/me/reservations').then((r) => setReservations(r.data)).catch(() => setReservations([]));
    api<{ data: TestDriveView[] }>('/me/test-drives').then((r) => setDrives(r.data)).catch(() => setDrives([]));
    api<{ data: InvoiceView[] }>('/me/invoices').then((r) => setInvoices(r.data)).catch(() => setInvoices([]));
  }, [me]);

  if (loading || !me || !reservations || !drives || !invoices) return <Spinner />;
  const empty = !reservations.length && !drives.length && !invoices.length;
  return (
    <div className="mx-auto max-w-md space-y-4">
      <h1 className="text-2xl font-bold">Bookings</h1>
      {empty && (
        <Card>
          <p className="text-sm text-muted">Nothing booked yet. Reserve a car or book a test drive and it shows here.</p>
          <Link href="/buy" className="mt-2 inline-block text-sm font-semibold text-brand-700">
            Search cars
          </Link>
        </Card>
      )}
      {reservations.length > 0 && (
        <section className="space-y-2">
          <h2 className="font-semibold">Reservations</h2>
          {reservations.map((r) => (
            <Link key={r.id} href={`/reservations/${r.id}`}>
              <Card className="flex items-center justify-between hover:border-brand-500">
                <div>
                  <p className="font-semibold">{r.listing_title}</p>
                  <p className="text-xs text-muted">
                    {r.reservation_number} · {formatINR(r.price_snapshot_paise)}
                  </p>
                </div>
                <StatusBadge status={r.status} />
              </Card>
            </Link>
          ))}
        </section>
      )}
      {drives.length > 0 && (
        <section className="space-y-2">
          <h2 className="font-semibold">Test drives</h2>
          {drives.map((d) => (
            <Card key={d.id} className="flex items-center justify-between">
              <div>
                <Link href={`/cars/${d.listing_slug}`} className="font-semibold text-brand-700">
                  {d.listing_title}
                </Link>
                <p className="text-xs text-muted">
                  {new Date(d.slot_start).toLocaleString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' })}
                  {d.hub ? ` · ${d.hub}` : ''}
                </p>
              </div>
              <StatusBadge status={d.status} />
            </Card>
          ))}
        </section>
      )}
      {invoices.length > 0 && (
        <section className="space-y-2">
          <h2 className="font-semibold">Invoices</h2>
          <InvoiceList invoices={invoices} />
        </section>
      )}
    </div>
  );
}
