'use client';

import type { OtpRequestResult, SellerOfferView } from '@trust-drive/contracts';
import { formatINR } from '@trust-drive/domain';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { Alert, Button, Card, Field, Input, Spinner, StatusBadge } from '@trust-drive/web-kit/ui';
import { api, errorMessage } from '@trust-drive/web-kit/api';
import { useSession } from '@trust-drive/web-kit/session';

/** Seller's view of a purchase offer: accept (confirmed with a fresh SMS code), reject or counter. */
export default function SellerOfferPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { me, loading } = useSession();
  const [offer, setOffer] = useState<SellerOfferView | null>(null);
  const [challenge, setChallenge] = useState<OtpRequestResult | null>(null);
  const [code, setCode] = useState('');
  const [counter, setCounter] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setOffer((await api<{ data: SellerOfferView }>(`/me/offers/${id}`)).data);
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [id]);

  useEffect(() => {
    if (!loading && !me) router.replace(`/login?next=/offers/${id}`);
    if (me) void load();
  }, [loading, me, id, load, router]);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  if (loading || !me) return <Spinner />;
  if (!offer) return error ? <Alert>{error}</Alert> : <Spinner />;
  const open = offer.status === 'sent' && new Date(offer.valid_until).getTime() > Date.now();

  return (
    <div className="mx-auto max-w-md space-y-4">
      <h1 className="text-2xl font-bold">Our offer for your car</h1>
      <Card className="space-y-2">
        <div className="flex items-center justify-between">
          <span className="font-mono font-semibold">{offer.registration}</span>
          <StatusBadge status={offer.status} />
        </div>
        <p className="text-4xl font-bold text-brand-700">{formatINR(offer.amount_paise)}</p>
        <p className="text-sm text-muted">
          {offer.offer_number} · valid until {new Date(offer.valid_until).toLocaleString('en-IN')}
        </p>
        {offer.conditions.length > 0 && (
          <ul className="list-disc pl-5 text-sm">
            {offer.conditions.map((c) => (
              <li key={c}>{c}</li>
            ))}
          </ul>
        )}
        <p className="text-xs text-muted">
          We pay by bank transfer once your documents are verified, and settle any car loan directly with your lender. Terms: {offer.terms_version}.
        </p>
      </Card>

      {done && <Alert kind="success">{done}</Alert>}
      {error && <Alert>{error}</Alert>}

      {open && !done && (
        <>
          <Card className="space-y-3">
            <h2 className="font-semibold">Accept this offer</h2>
            {!challenge ? (
              <Button className="w-full" disabled={busy} onClick={() => run(async () => setChallenge((await api<{ data: OtpRequestResult }>(`/me/offers/${id}/accept-code`, { method: 'POST' })).data))}>
                Accept: send me a confirmation code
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
                  onClick={() =>
                    run(async () => {
                      await api(`/me/offers/${id}/accept`, { method: 'POST', json: { challenge_id: challenge.challenge_id, code } });
                      setDone('Thank you! Offer accepted. Our team will call you to collect documents and arrange pickup.');
                      await load();
                    })
                  }
                >
                  Confirm and accept {formatINR(offer.amount_paise)}
                </Button>
              </>
            )}
          </Card>
          <Card className="space-y-2">
            <h2 className="font-semibold">Not happy with the price?</h2>
            <Input inputMode="numeric" placeholder="Your expected price (₹), optional" value={counter} onChange={(e) => setCounter(e.target.value.replace(/\D/g, ''))} aria-label="Counter price" />
            <Button
              variant="secondary"
              className="w-full"
              disabled={busy}
              onClick={() =>
                run(async () => {
                  await api(`/me/offers/${id}/reject`, { method: 'POST', json: counter ? { counter_paise: Number(counter) * 100 } : {} });
                  setDone(counter ? 'We have shared your expected price with our team.' : 'Offer declined. Our team may get back to you.');
                  await load();
                })
              }
            >
              {counter ? 'Send my price' : 'Decline offer'}
            </Button>
          </Card>
        </>
      )}
      <Link href="/account" className="block text-center text-sm font-semibold text-brand-600">
        Back to my account
      </Link>
    </div>
  );
}
