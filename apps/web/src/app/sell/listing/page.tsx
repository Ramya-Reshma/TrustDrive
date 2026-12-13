'use client';

import type { ListingSubmissionResult } from '@trust-drive/contracts';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { ListingForm } from '@/components/listing-form';
import { Card, Spinner } from '@trust-drive/web-kit/ui';
import { api } from '@trust-drive/web-kit/api';
import { useSession } from '@trust-drive/web-kit/session';

/** TrustDrive verified listing: the seller submits the car, 20 photos and the amount they expect. */
export default function VerifiedListingPage() {
  const router = useRouter();
  const { me, loading } = useSession();
  const [result, setResult] = useState<ListingSubmissionResult | null>(null);

  useEffect(() => {
    if (!loading && !me) router.replace('/login?next=/sell/listing');
  }, [loading, me, router]);
  if (loading || !me) return <Spinner />;

  if (result) {
    return (
      <div className="mx-auto max-w-md space-y-4 pt-4">
        <h1 className="text-2xl font-bold">Car submitted</h1>
        <Card className="space-y-2">
          <p className="text-sm text-muted">Your TrustDrive reference</p>
          <p className="font-mono text-lg font-semibold">{result.td_number}</p>
          <p className="text-sm">Our team reviews your car and photos, agrees the price with you and books a free inspection. We’ll keep you posted here and in your notifications.</p>
        </Card>
        <Link href={`/my-submissions/${result.id}`} className="block text-center text-sm font-semibold text-brand-600">
          Follow your submission →
        </Link>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-2xl space-y-4">
      <div>
        <h1 className="text-2xl font-bold">List your car with TrustDrive</h1>
        <p className="text-sm text-muted">We verify your car, inspect it and list it for buyers as “Listed by TrustDrive”. Your name and number are never shown to buyers.</p>
      </div>
      <ListingForm
        submitLabel="Submit my car"
        onSubmit={async (values) => {
          const res = await api<{ data: ListingSubmissionResult }>('/me/listing-submissions', { method: 'POST', idempotencyKey: crypto.randomUUID(), json: values });
          setResult(res.data);
          window.scrollTo({ top: 0 });
        }}
      />
    </div>
  );
}
