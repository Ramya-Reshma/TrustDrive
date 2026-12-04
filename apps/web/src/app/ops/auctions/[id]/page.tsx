'use client';

import type { AuctionOpsView } from '@trust-drive/contracts';
import { formatINR } from '@trust-drive/domain';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { Alert, Button, Card, Field, Input, Spinner, StatusBadge } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';

const when = (iso: string) => new Date(iso).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

export default function AuctionDetailPage() {
  const { id } = useParams<{ id: string }>();
  const [a, setA] = useState<AuctionOpsView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [km, setKm] = useState('');
  const [ref, setRef] = useState('');

  const load = useCallback(async () => {
    try {
      setA((await api<{ data: AuctionOpsView }>(`/ops/auctions/${id}`)).data);
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [id]);
  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), 15_000);
    return () => clearInterval(t);
  }, [load]);

  async function act(path: string, json?: unknown) {
    setBusy(true);
    setError(null);
    try {
      setA((await api<{ data: AuctionOpsView }>(`/ops/auctions/${id}/${path}`, { method: 'POST', json })).data);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  if (!a) return error ? <Alert>{error}</Alert> : <Spinner />;
  const stock = a.source === 'trust_drive_stock';

  return (
    <div className="space-y-4">
      <Link href="/ops/auctions" className="text-sm text-brand-600">
        ← Auctions
      </Link>
      <Card className="space-y-1">
        <div className="flex items-center justify-between">
          <h1 className="text-lg font-bold">{a.title}</h1>
          <StatusBadge status={a.status} />
        </div>
        <p className="text-sm text-muted">
          {a.auction_number} · {a.registration} · {a.city} · {stock ? 'Trust Drive stock' : 'seller car'}
        </p>
        {a.case_id && (
          <Link href={`/ops/cases/${a.case_id}`} className="text-sm font-semibold text-brand-600">
            Open the seller lead →
          </Link>
        )}
        <dl className="grid grid-cols-2 gap-2 pt-2 text-sm">
          <div>
            <dt className="text-xs text-muted">Start price</dt>
            <dd className="font-medium">{formatINR(a.start_price_paise)}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted">Hidden reserve</dt>
            <dd className="font-medium">{a.reserve_price_paise ? formatINR(a.reserve_price_paise) : '—'}</dd>
          </div>
          <div>
            <dt className="text-xs text-muted">Bidding</dt>
            <dd className="font-medium">
              {when(a.start_at)} → {when(a.end_at)}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-muted">Seller decides by</dt>
            <dd className="font-medium">{when(a.decision_deadline)}</dd>
          </div>
        </dl>
      </Card>
      {error && <Alert>{error}</Alert>}

      {a.status === 'draft' && (
        <Button className="w-full" disabled={busy} onClick={() => act('schedule', { version: a.version })}>
          Schedule: invite eligible dealers
        </Button>
      )}

      <Card className="space-y-2">
        <h2 className="font-semibold">
          Bids ({a.bids.length}) · {a.invited} dealer{a.invited === 1 ? '' : 's'} invited
        </h2>
        <p className="text-xs text-muted">Visible to staff only. Dealers see only their own bid and whether it is the highest; the seller sees only the top amount.</p>
        {a.bids.length === 0 ? (
          <p className="text-sm text-muted">No bids yet.</p>
        ) : (
          <ul className="divide-y divide-line text-sm">
            {a.bids.map((b, i) => (
              <li key={i} className="flex items-center justify-between py-2">
                <span>
                  <span className="font-medium">{b.dealer}</span>
                  <span className="block text-xs text-muted">{when(b.placed_at)}</span>
                </span>
                <span className="text-right">
                  <span className="font-semibold">{formatINR(b.amount_paise)}</span>
                  <span className="block text-xs text-muted">{b.status}</span>
                </span>
              </li>
            ))}
          </ul>
        )}
      </Card>

      {stock && a.status === 'awaiting_seller' && (
        <Card className="space-y-2">
          <h2 className="font-semibold">Decide as the seller (our stock)</h2>
          <div className="flex gap-2">
            <Button disabled={busy} onClick={() => act('accept')}>
              Accept top bid
            </Button>
            <Button variant="secondary" disabled={busy} onClick={() => act('reject')}>
              Reject
            </Button>
          </div>
        </Card>
      )}
      {!stock && a.status === 'awaiting_seller' && <Alert kind="info">Waiting for the seller to accept or reject the top bid in their account.</Alert>}

      {a.result && (
        <Card className="space-y-2">
          <div className="flex items-center justify-between">
            <h2 className="font-semibold">Result</h2>
            <StatusBadge status={a.result.status} />
          </div>
          <p className="text-sm">
            <span className="font-semibold">{a.result.dealer}</span> at {formatINR(a.result.amount_paise)}
            {a.result.below_reserve && <span className="ml-1 text-xs font-semibold text-amber-700">below reserve</span>}
          </p>
          <p className="text-xs text-muted">
            Buyer&apos;s premium {formatINR(a.result.buyer_premium_paise)} ·{' '}
            {a.result.dealer_confirmed_at ? `dealer confirmed ${when(a.result.dealer_confirmed_at)}` : `dealer must confirm by ${when(a.result.confirm_deadline)}`}
          </p>
          {a.status === 'awarded' && (
            <div className="space-y-2 pt-2">
              {a.result.dealer_confirmed_at && (
                <>
                  <Field label="Odometer at handover (km)">
                    <Input inputMode="numeric" value={km} onChange={(e) => setKm(e.target.value.replace(/\D/g, ''))} />
                  </Field>
                  <Field label={stock ? 'Dealer payment reference' : "Dealer's payment to the seller (UTR)"}>
                    <Input value={ref} onChange={(e) => setRef(e.target.value)} />
                  </Field>
                  <Button className="w-full" disabled={busy || !km || ref.trim().length < 6} onClick={() => act('complete', { version: a.version, handover_km: Number(km), payment_reference: ref.trim() })}>
                    Handover done: complete the sale
                  </Button>
                </>
              )}
              <Button
                variant="danger"
                disabled={busy}
                onClick={() => {
                  const why = prompt('Why did the dealer default?');
                  if (why && why.trim().length >= 3) void act('default', { version: a.version, reason: why.trim() });
                }}
              >
                Winner defaulted
              </Button>
            </div>
          )}
        </Card>
      )}

      {['draft', 'scheduled', 'live'].includes(a.status) && (
        <Button
          variant="ghost"
          disabled={busy}
          onClick={() => {
            const why = prompt('Why cancel this auction? All bids will be void.');
            if (why && why.trim().length >= 3) void act('cancel', { version: a.version, reason: why.trim() });
          }}
        >
          Cancel auction
        </Button>
      )}
    </div>
  );
}
