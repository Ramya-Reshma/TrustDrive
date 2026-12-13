'use client';

import type { OtpRequestResult, TradeListingView } from '@trust-drive/contracts';
import { formatINR } from '@trust-drive/domain';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { Alert, Button, Card, Field, Input, Spinner } from '@trust-drive/web-kit/ui';
import { api, errorMessage } from '@trust-drive/web-kit/api';
import { useFeatures } from '@trust-drive/web-kit/features';

/** Trade marketplace: fixed price for verified dealers, "buy now" confirmed with a one-time code. */
export default function TradeListingPage() {
  const { id } = useParams<{ id: string }>();
  const [l, setL] = useState<TradeListingView | null>(null);
  const [photo, setPhoto] = useState(0);
  const [challenge, setChallenge] = useState<OtpRequestResult | null>(null);
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const features = useFeatures();

  const load = useCallback(async () => {
    try {
      setL((await api<{ data: TradeListingView }>(`/dealer/trade/${id}`)).data);
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [id]);
  useEffect(() => {
    void load();
  }, [load]);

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

  if (!l && error && !features.trade_marketplace) {
    return (
      <div className="space-y-3">
        <Alert kind="info">Fixed-price buying is closed. Trust Drive dealers buy cars only by winning an auction.</Alert>
        <Link href="/dealer" className="font-semibold text-brand-700 underline">
          See live auctions
        </Link>
      </div>
    );
  }
  if (!l) return error ? <Alert>{error}</Alert> : <Spinner />;

  return (
    <div className="mx-auto max-w-2xl space-y-4">
      <Link href="/dealer" className="text-sm text-brand-600">
        ← Dealer home
      </Link>
      <div className="space-y-2">
        <div className="aspect-[4/3] overflow-hidden rounded-2xl bg-canvas">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          {l.photos[photo] && <img src={l.photos[photo]!.url} alt={l.photos[photo]!.label ?? ''} className="h-full w-full object-cover" />}
        </div>
        <div className="flex gap-2 overflow-x-auto pb-1">
          {l.photos.map((p, i) => (
            <button key={p.url} onClick={() => setPhoto(i)} className={`shrink-0 overflow-hidden rounded-lg border-2 ${i === photo ? 'border-brand-500' : 'border-transparent'}`} aria-label={p.label ?? `Photo ${i + 1}`}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={p.url} alt="" className="h-14 w-20 object-cover" />
            </button>
          ))}
        </div>
      </div>

      <Card className="space-y-2">
        <div className="flex items-start justify-between gap-2">
          <div>
            <h1 className="text-xl font-bold">{l.title}</h1>
            <p className="text-sm text-muted">
              {[l.km !== null ? `${l.km.toLocaleString('en-IN')} km` : null, l.fuel, l.transmission, l.city].filter(Boolean).join(' · ')} · {l.listing_number}
            </p>
          </div>
          <span className="rounded-full bg-brand-500 px-3 py-1 text-sm font-bold text-white">{l.report.overall_score.toFixed(1)}/10</span>
        </div>
        <p className="text-3xl font-bold">{formatINR(l.price_paise)}</p>
        <p className="text-xs text-muted">
          + buyer&apos;s premium {formatINR(l.buyer_premium_paise)} (invoiced by Trust Drive){l.expires_at ? ` · offer ends ${new Date(l.expires_at).toLocaleDateString('en-IN')}` : ''}
        </p>
      </Card>
      {error && <Alert>{error}</Alert>}

      {l.purchase ? (
        <Alert kind="success">
          You bought this car ({l.purchase.purchase_number}, {l.purchase.status}). Pickup: {l.purchase.pickup}. Our team will contact you for payment and handover.
        </Alert>
      ) : l.status === 'published' ? (
        <Card className="space-y-3">
          <p className="text-sm">First dealer to confirm gets the car. Buying is binding; backing out forfeits part of your deposit.</p>
          {!challenge ? (
            <Button className="w-full" disabled={busy} onClick={() => run(async () => setChallenge((await api<{ data: OtpRequestResult }>(`/dealer/trade/${id}/buy-code`, { method: 'POST' })).data))}>
              Buy now for {formatINR(l.price_paise)}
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
                onClick={() => run(async () => setL((await api<{ data: TradeListingView }>(`/dealer/trade/${id}/buy`, { method: 'POST', json: { challenge_id: challenge.challenge_id, code } })).data))}
              >
                Confirm purchase
              </Button>
            </>
          )}
        </Card>
      ) : (
        <Alert kind="info">This car is no longer available.</Alert>
      )}

      <Card className="space-y-2">
        <h2 className="font-semibold">Inspection report</h2>
        {l.report.sections.map((s) => (
          <div key={s.code} className="flex justify-between text-sm">
            <span>{s.label}</span>
            <span className="font-medium">{s.score.toFixed(1)}</span>
          </div>
        ))}
        {l.report.red_flags.length > 0 && <Alert>Red flags: {l.report.red_flags.join(', ')}</Alert>}
      </Card>
    </div>
  );
}
