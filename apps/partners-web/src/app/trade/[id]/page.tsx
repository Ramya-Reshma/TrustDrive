'use client';

import type { OtpRequestResult, TradeListingView } from '@trust-drive/contracts';
import { formatINR } from '@trust-drive/domain';
import { api } from '@trust-drive/web-kit/api';
import { useFeatures } from '@trust-drive/web-kit/features';
import { Alert, Button, Card, Field, Input } from '@trust-drive/web-kit/ui';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { Loading } from '@/components/loading';
import { Report } from '@/components/report';
import { useLang } from '@/i18n';
import { day } from '@trust-drive/partners-kit/format';
import { carFacts } from '@trust-drive/partners-kit/car';
import { useSignedIn } from '@/lib/hooks';

/** Trade marketplace (off unless switched on): a fixed price, confirmed with a one-time code. */
export default function TradePage() {
  const { id } = useParams<{ id: string }>();
  const me = useSignedIn(`/trade/${id}`);
  const { t, error } = useLang();
  const features = useFeatures();
  const [l, setL] = useState<TradeListingView | null>(null);
  const [photo, setPhoto] = useState(0);
  const [challenge, setChallenge] = useState<OtpRequestResult | null>(null);
  const [code, setCode] = useState('');
  const [failed, setFailed] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setL((await api<{ data: TradeListingView }>(`/dealer/trade/${id}`)).data);
    } catch (err) {
      setFailed(err);
    }
  }, [id]);
  useEffect(() => {
    if (me) void load();
  }, [me, load]);

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setFailed(null);
    try {
      await fn();
    } catch (err) {
      setFailed(err);
    } finally {
      setBusy(false);
    }
  }

  const x = t.trade;
  if (!l && failed !== null && !features.trade_marketplace) {
    return (
      <div className="mx-auto max-w-md space-y-3">
        <Alert kind="info">{x.closed}</Alert>
        <Link href="/auctions" className="inline-flex min-h-11 items-center font-semibold text-brand-700 underline">
          {x.seeAuctions}
        </Link>
      </div>
    );
  }
  if (!l) return failed !== null ? <Alert>{error(failed)}</Alert> : <Loading />;

  return (
    <div className="mx-auto max-w-2xl space-y-4">
      <Link href="/home" className="inline-flex min-h-11 items-center font-semibold text-brand-700">
        ← {x.home}
      </Link>
      <div className="space-y-2">
        <div className="aspect-[4/3] overflow-hidden rounded-2xl bg-canvas">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          {l.photos[photo] && <img src={l.photos[photo]!.url} alt={l.photos[photo]!.label ?? ''} className="h-full w-full object-cover" />}
        </div>
        <div className="flex gap-2 overflow-x-auto pb-1">
          {l.photos.map((p, i) => (
            <button key={p.url} type="button" onClick={() => setPhoto(i)} aria-pressed={i === photo} aria-label={p.label ?? t.common.photo(i + 1)} className={`h-14 w-20 shrink-0 overflow-hidden rounded-lg border-2 ${i === photo ? 'border-brand-500' : 'border-transparent'}`}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={p.url} alt="" className="h-full w-full object-cover" />
            </button>
          ))}
        </div>
      </div>

      <div>
        <h1 className="text-2xl font-extrabold leading-tight">{l.title}</h1>
        <p className="text-muted">{carFacts(l, t)}</p>
        <p className="text-xs text-muted">{l.listing_number}</p>
        <p className="text-3xl font-extrabold tabular-nums">{formatINR(l.price_paise)}</p>
        <p className="text-sm text-muted">
          {x.fee(formatINR(l.buyer_premium_paise))} {l.expires_at ? x.ends(day(l.expires_at, t)) : ''}
        </p>
      </div>
      {failed !== null && <Alert>{error(failed)}</Alert>}

      {l.purchase ? (
        <Alert kind="success">{x.bought(l.purchase.purchase_number, l.purchase.pickup)}</Alert>
      ) : l.status === 'published' ? (
        <Card className="space-y-3">
          <p>{x.first}</p>
          {!challenge ? (
            <Button className="min-h-12 w-full" disabled={busy} onClick={() => run(async () => setChallenge((await api<{ data: OtpRequestResult }>(`/dealer/trade/${id}/buy-code`, { method: 'POST' })).data))}>
              {x.buy(formatINR(l.price_paise))}
            </Button>
          ) : (
            <>
              <Field label={x.code}>
                <Input inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} />
              </Field>
              {challenge.dev_code && (
                <Alert kind="info">
                  {x.devCode} <strong>{challenge.dev_code}</strong>
                </Alert>
              )}
              <Button
                className="min-h-12 w-full"
                disabled={busy || code.length !== 6}
                onClick={() => run(async () => setL((await api<{ data: TradeListingView }>(`/dealer/trade/${id}/buy`, { method: 'POST', json: { challenge_id: challenge.challenge_id, code } })).data))}
              >
                {x.confirm}
              </Button>
            </>
          )}
        </Card>
      ) : (
        <Alert kind="info">{x.gone}</Alert>
      )}

      <Report report={l.report} info={null} />
    </div>
  );
}
