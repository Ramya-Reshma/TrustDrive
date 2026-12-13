'use client';

import type { OtpRequestResult, SellerAuctionEvent, SellerAuctionView } from '@trust-drive/contracts';
import { formatINR } from '@trust-drive/domain';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { clock } from '@trust-drive/web-kit/auction-bits';
import { Alert, Button, Card, Field, Input, Spinner, StatusBadge } from '@trust-drive/web-kit/ui';
import { api, errorMessage } from '@trust-drive/web-kit/api';
import { useAuctionStream } from '@trust-drive/web-kit/auction-stream';
import { useSession } from '@trust-drive/web-kit/session';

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
  const [now, setNow] = useState(Date.now());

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

  // Live auctions: the price and the number of bids as they happen (never who). The server's clock drives the countdown.
  const { live, skewMs } = useAuctionStream<SellerAuctionEvent>(
    me ? `/v1/me/auctions/${id}/stream` : null,
    (e) => {
      if (e.type === 'bid_placed') setA((cur) => (cur ? { ...cur, top_bid_paise: e.top_bid_paise, bid_count: e.bid_count, bids_received: e.bid_count, end_at: e.end_at } : cur));
      else if (e.type === 'extended') setA((cur) => (cur ? { ...cur, end_at: e.end_at } : cur));
      else void load();
    },
    () => void load(),
  );
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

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
        {['scheduled', 'live'].includes(a.status) && a.format === 'live' && (
          <p className="text-sm">
            Verified dealers are bidding live.{' '}
            <span className="font-semibold text-brand-700">{(() => { const c = clock(a.end_at, now + (live ? skewMs : Date.parse(a.server_time) - Date.now())); return c.over ? 'Bidding is ending' : `${c.text} left`; })()}</span>
          </p>
        )}
        {['scheduled', 'live'].includes(a.status) && a.format !== 'live' && (
          <p className="text-sm">Verified dealers are bidding until {new Date(a.end_at).toLocaleString('en-IN')}. You&apos;ll see the best bid when bidding closes.</p>
        )}
        {/* A live region: assistive technology announces each new price. */}
        <div aria-live="polite" aria-atomic="true">
          {a.top_bid_paise !== null ? (
            <div>
              <p className="text-xs text-muted">
                {a.format === 'live' && ['scheduled', 'live'].includes(a.status) ? 'Highest bid so far' : 'Best bid'}
                {a.bid_count ? ` · ${a.bid_count} bid${a.bid_count === 1 ? '' : 's'}` : a.bids_received ? ` (from ${a.bids_received} dealer${a.bids_received === 1 ? '' : 's'})` : ''}
              </p>
              <p className="text-3xl font-bold text-brand-700">{formatINR(a.top_bid_paise)}</p>
            </div>
          ) : (
            a.format === 'live' && ['scheduled', 'live'].includes(a.status) && <p className="text-sm text-muted">No bids yet.</p>
          )}
        </div>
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
      {a.negotiating && <Alert kind="info">{a.message ?? 'We are negotiating a better price for you.'} We will come back to you soon; there is nothing you need to do now.</Alert>}
      {a.status === 'awarded' && <Alert kind="success">Accepted. The dealer is confirming the purchase; our team will call you to arrange handover and payment.</Alert>}
      {a.status === 'completed' && <Alert kind="success">Sold. Thank you for selling with Trust Drive.</Alert>}
      {a.status === 'no_sale' && <Alert kind="info">The auction ended without a sale. Our team will contact you about the next step.</Alert>}
      <Link href="/account" className="block text-center text-sm font-semibold text-brand-600">
        My account
      </Link>
    </div>
  );
}
