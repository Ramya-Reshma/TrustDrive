'use client';

import type { ListingCard } from '@trust-drive/contracts';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { CarCard } from '@/components/car-card';
import { SavedSearches } from '@/components/saved-searches';
import { api } from '@trust-drive/web-kit/api';
import { useSession } from '@trust-drive/web-kit/session';
import { Card, Spinner } from '@trust-drive/web-kit/ui';

/** Buy mode: the cars a buyer saved (wishlist) and the searches they asked to be told about. */
export default function SavedPage() {
  const router = useRouter();
  const { me, loading } = useSession();
  const [cars, setCars] = useState<ListingCard[] | null>(null);

  useEffect(() => {
    if (!loading && !me) router.replace('/login?next=/saved');
  }, [loading, me, router]);
  useEffect(() => {
    if (!me) return;
    api<{ data: ListingCard[] }>('/me/wishlist')
      .then((r) => setCars(r.data))
      .catch(() => setCars([]));
  }, [me]);

  if (loading || !me || !cars) return <Spinner />;
  return (
    <div className="mx-auto max-w-md space-y-4">
      <h1 className="text-2xl font-bold">Saved</h1>
      <section className="space-y-2">
        <h2 className="font-semibold">Saved cars</h2>
        {cars.length === 0 ? (
          <Card>
            <p className="text-sm text-muted">No saved cars yet. Tap the heart on a car to keep it here.</p>
            <Link href="/buy" className="mt-2 inline-block text-sm font-semibold text-brand-700">
              Search cars
            </Link>
          </Card>
        ) : (
          <ul className="grid gap-3">
            {cars.map((c) => (
              <li key={c.id}>
                <CarCard car={c} />
              </li>
            ))}
          </ul>
        )}
      </section>
      <section className="space-y-2">
        <h2 className="font-semibold">Saved searches</h2>
        <SavedSearches />
      </section>
    </div>
  );
}
