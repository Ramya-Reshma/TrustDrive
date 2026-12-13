'use client';

import type { OtpRequestResult, SellerListingView } from '@trust-drive/contracts';
import { formatINR } from '@trust-drive/domain';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { Alert, Button, Card, Field, Input, Spinner, StatusBadge } from '@trust-drive/web-kit/ui';
import { api, errorMessage } from '@trust-drive/web-kit/api';
import { useSession } from '@trust-drive/web-kit/session';

/** The owner's listing: review and accept the listing agreement, then follow interest in the car. */
export default function MyListingPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { me, loading } = useSession();
  const [l, setL] = useState<SellerListingView | null>(null);
  const [challenge, setChallenge] = useState<OtpRequestResult | null>(null);
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setL((await api<{ data: SellerListingView }>(`/me/listings/${id}`)).data);
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [id]);
  useEffect(() => {
    if (!loading && !me) router.replace(`/login?next=/my-listings/${id}`);
    if (me) void load();
  }, [loading, me, id, router, load]);

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  if (!l) return error ? <Alert>{error}</Alert> : <Spinner />;

  return (
    <div className="mx-auto max-w-md space-y-4">
      <h1 className="text-2xl font-bold">Your car on Trust Drive</h1>
      <Card className="space-y-1">
        <div className="flex items-center justify-between">
          <span className="font-semibold">{l.title}</span>
          <StatusBadge status={l.status} />
        </div>
        <p className="text-xs text-muted">{l.listing_number}</p>
        <p className="text-2xl font-bold">{formatINR(l.price_paise)}</p>
        {l.status === 'published' && (
          <>
            <p className="text-sm text-muted">
              Live until {l.expires_at ? new Date(l.expires_at).toLocaleDateString('en-IN') : '—'} · {l.enquiries} question{l.enquiries === 1 ? '' : 's'} · {l.test_drives} test drive
              {l.test_drives === 1 ? '' : 's'} booked
            </p>
            <Link href={`/cars/${l.slug}`} className="text-sm font-semibold text-brand-600">
              See your public listing →
            </Link>
          </>
        )}
      </Card>
      {error && <Alert>{error}</Alert>}

      {!l.agreement ? (
        <Card className="space-y-3">
          <h2 className="font-semibold">Listing agreement</h2>
          <ul className="list-disc space-y-1 pl-5 text-sm">
            <li>Trust Drive lists your car for {l.terms.listing_days} days with its inspection report and photos.</li>
            <li>Buyers contact Trust Drive; we arrange viewings and test drives with you.</li>
            <li>The buyer pays you directly. Trust Drive never holds the money.</li>
            <li>
              Success fee: {l.terms.fee_rule}. At this price that is about <strong>{formatINR(l.terms.fee_estimate_paise)}</strong>.
            </li>
            <li>You can ask us to take the listing down at any time; no fee is due if the car doesn&apos;t sell.</li>
          </ul>
          <p className="text-xs text-muted">Terms version {l.terms.version}</p>
          {!challenge ? (
            <Button className="w-full" disabled={busy} onClick={() => run(async () => setChallenge((await api<{ data: OtpRequestResult }>(`/me/listings/${id}/agreement-code`, { method: 'POST' })).data))}>
              I agree: send me a confirmation code
            </Button>
          ) : (
            <>
              <Field label="Enter the 6-digit code we sent to your phone">
                <Input inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} />
              </Field>
              {challenge.dev_code && <Alert kind="info">Development mode: your code is {challenge.dev_code}</Alert>}
              <Button
                className="w-full"
                disabled={busy || code.length !== 6}
                onClick={() => run(async () => setL((await api<{ data: SellerListingView }>(`/me/listings/${id}/agreement`, { method: 'POST', json: { challenge_id: challenge.challenge_id, code } })).data))}
              >
                Confirm agreement
              </Button>
            </>
          )}
        </Card>
      ) : (
        l.status === 'draft' && <Alert kind="success">Agreement accepted. Our team is preparing your listing; it goes live within a working day.</Alert>
      )}
      <Link href="/account" className="block text-center text-sm font-semibold text-brand-600">
        My account
      </Link>
    </div>
  );
}
