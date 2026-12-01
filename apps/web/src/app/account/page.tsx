'use client';

import type { SellerCaseView, SellerOfferView } from '@trust-drive/contracts';
import { formatINR } from '@trust-drive/domain';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { Button, Card, Spinner, StatusBadge } from '@/components/ui';
import { api } from '@/lib/api';
import { useSession } from '@/lib/session';

export default function AccountPage() {
  const router = useRouter();
  const { me, loading, logout } = useSession();
  const [requests, setRequests] = useState<SellerCaseView[] | null>(null);
  const [offers, setOffers] = useState<SellerOfferView[]>([]);

  useEffect(() => {
    if (!loading && !me) router.replace('/login?next=/account');
    if (me) {
      api<{ data: SellerCaseView[] }>('/me/sell-requests').then((r) => setRequests(r.data)).catch(() => setRequests([]));
      api<{ data: SellerOfferView[] }>('/me/offers').then((r) => setOffers(r.data)).catch(() => setOffers([]));
    }
  }, [loading, me, router]);

  if (loading || !me) return <Spinner />;

  return (
    <div className="mx-auto max-w-md space-y-4">
      <h1 className="text-2xl font-bold">Account</h1>
      <Card className="flex items-center justify-between">
        <div>
          <p className="font-medium">{me.name ?? 'Trust Drive user'}</p>
          <p className="text-sm text-muted">{me.phone_masked}</p>
        </div>
        <Button
          variant="secondary"
          onClick={async () => {
            await logout();
            router.replace('/');
          }}
        >
          Sign out
        </Button>
      </Card>

      {offers.length > 0 && (
        <section className="space-y-2">
          <h2 className="font-semibold">Offers for my car</h2>
          {offers.map((o) => (
            <Link key={o.id} href={`/offers/${o.id}`}>
              <Card className="flex items-center justify-between hover:border-brand-500">
                <div>
                  <p className="text-lg font-bold text-brand-700">{formatINR(o.amount_paise)}</p>
                  <p className="text-xs text-muted">
                    {o.registration} · valid until {new Date(o.valid_until).toLocaleString('en-IN')}
                  </p>
                </div>
                <StatusBadge status={o.status} />
              </Card>
            </Link>
          ))}
        </section>
      )}

      <section className="space-y-2">
        <h2 className="font-semibold">My sell requests</h2>
        {requests === null ? (
          <Spinner />
        ) : requests.length === 0 ? (
          <Card className="text-sm text-muted">
            No requests yet.{' '}
            <Link href="/sell" className="font-semibold text-brand-600">
              Sell your car
            </Link>
          </Card>
        ) : (
          requests.map((r) => (
            <Card key={r.id} className="flex items-center justify-between">
              <div>
                <p className="font-mono font-semibold">{r.registration}</p>
                <p className="text-xs text-muted">
                  {r.case_number} · {r.city} · {new Date(r.created_at).toLocaleDateString('en-IN')}
                </p>
              </div>
              <StatusBadge status={r.status} />
            </Card>
          ))
        )}
      </section>
    </div>
  );
}
