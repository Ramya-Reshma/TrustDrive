'use client';

import type { SellerOfferView } from '@trust-drive/contracts';
import { formatINR } from '@trust-drive/domain';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { api } from '@trust-drive/web-kit/api';
import { useSession } from '@trust-drive/web-kit/session';
import { Card, Spinner, StatusBadge } from '@trust-drive/web-kit/ui';

/** Sell mode: the offers Trust Drive has made for the seller's cars. */
export default function OffersPage() {
  const router = useRouter();
  const { me, loading } = useSession();
  const [offers, setOffers] = useState<SellerOfferView[] | null>(null);

  useEffect(() => {
    if (!loading && !me) router.replace('/login?next=/offers');
  }, [loading, me, router]);
  useEffect(() => {
    if (!me) return;
    api<{ data: SellerOfferView[] }>('/me/offers')
      .then((r) => setOffers(r.data))
      .catch(() => setOffers([]));
  }, [me]);

  if (loading || !me || !offers) return <Spinner />;
  return (
    <div className="mx-auto max-w-md space-y-4">
      <h1 className="text-2xl font-bold">Offers</h1>
      {offers.length === 0 ? (
        <Card>
          <p className="text-sm text-muted">No offers yet. After the free inspection, our offer shows here.</p>
          <Link href="/sell" className="mt-2 inline-block text-sm font-semibold text-brand-700">
            Sell a car
          </Link>
        </Card>
      ) : (
        offers.map((o) => (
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
        ))
      )}
    </div>
  );
}
