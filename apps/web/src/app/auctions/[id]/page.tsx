'use client';

import type { OtpRequestResult, SellerAuctionView } from '@trust-drive/contracts';
import { formatINR } from '@trust-drive/domain';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { Alert, Button, Card, Field, Input, Spinner, StatusBadge } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { useSession } from '@/lib/session';

/** Seller's view of the dealer auction for their car: the top bid only (dealers stay anonymous). */
export default function SellerAuctionPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { me, loading } = useSession();
  const [a, setA] = useState<SellerAuctionView | null>(null);
  const [challenge, setChallenge] = useState<OtpRequestResult | null>(null);
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setA((await api<{ data: SellerAuctionView }>(`/me/auctions/${id}`)).data);
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [id]);
  useEffect(() => {
    if (!loading && !me) router.replace(`/login?next=/auctions/${id}`);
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

  if (!a) return error ? <Alert>{error}</Alert> : <Spinner />;

  return (
    <div className="mx-auto max-w-md space-y-4">
      <h1 className="text-2xl font-bold">Dealer auction for your car</h1>
      <Card className="space-y-2">
        <div className="flex items-center justify-between">
          <span className="font-mono font-semibold">{a.registration}</span>
          <StatusBadge status={a.status} />
        </div>
        <p className="text-xs text-muted">{a.auction_number}</p>
        {['scheduled', 'live'].includes(a.status) && (
          <p className="text-sm">Verified dealers are bidding until {new Date(a.end_at).toLocaleString('en-IN')}. You&apos;ll see the best bid when bidding closes.</p>
        )}
        {a.top_bid_paise !== null && (
          <div>
            <p className="text-xs text-muted">Best bid{a.bids_received ? ` (from ${a.bids_received} dealer${a.bids_received === 1 ? '' : 's'})` : ''}</p>
            <p className="text-3xl font-bold text-brand-700">{formatINR(a.top_bid_paise)}</p>
          </div>
        )}
      </Card>
      {error && <Alert>{error}</Alert>}

      {a.status === 'awaiting_seller' && (
        <Card className="space-y-3">
          {a.below_reserve && <Alert kind="info">This is below the price we hoped for. You can still accept it, or reject it and we&apos;ll discuss other options.</Alert>}
          <p className="text-sm">
            Decide by <strong>{new Date(a.decision_deadline).toLocaleString('en-IN')}</strong>. If you accept, the dealer pays you directly at handover; Trust Drive arranges the paperwork.
          </p>
          {!challenge ? (
            <Button className="w-full" disabled={busy} onClick={() => run(async () => setChallenge((await api<{ data: OtpRequestResult }>(`/me/auctions/${id}/accept-code`, { method: 'POST' })).data))}>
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
                onClick={() => run(async () => setA((await api<{ data: SellerAuctionView }>(`/me/auctions/${id}/accept`, { method: 'POST', json: { challenge_id: challenge.challenge_id, code } })).data))}
              >
                Confirm and accept {a.top_bid_paise ? formatINR(a.top_bid_paise) : ''}
              </Button>
            </>
          )}
          <Button
            variant="secondary"
            className="w-full"
            disabled={busy}
            onClick={() => {
              if (confirm('Reject the best bid? The auction will end without a sale.')) void run(async () => setA((await api<{ data: SellerAuctionView }>(`/me/auctions/${id}/reject`, { method: 'POST' })).data));
            }}
          >
            Reject
          </Button>
        </Card>
      )}
      {a.status === 'awarded' && <Alert kind="success">Accepted. The dealer is confirming the purchase; our team will call you to arrange handover and payment.</Alert>}
      {a.status === 'completed' && <Alert kind="success">Sold. Thank you for selling with Trust Drive.</Alert>}
      {a.status === 'no_sale' && <Alert kind="info">The auction ended without a sale. Our team will contact you about the next step.</Alert>}
      <Link href="/account" className="block text-center text-sm font-semibold text-brand-600">
        My account
      </Link>
    </div>
  );
}
