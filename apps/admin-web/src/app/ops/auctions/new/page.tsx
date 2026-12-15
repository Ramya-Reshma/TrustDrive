'use client';

import type { AuctionCandidateView, AuctionGuidanceView, AuctionOpsView } from '@trust-drive/contracts';
import { formatINR } from '@trust-drive/domain';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState } from 'react';
import { Alert, Button, Card, Field, Input, Select, Spinner } from '@trust-drive/web-kit/ui';
import { api, errorMessage } from '@trust-drive/web-kit/api';

function NewAuction() {
  const router = useRouter();
  const params = useSearchParams();
  const run = params.get('run');
  const unit = params.get('unit');
  const [cands, setCands] = useState<AuctionCandidateView[] | null>(null);
  const [pick, setPick] = useState(unit ? `stock:${unit}` : '');
  const [g, setG] = useState<AuctionGuidanceView | null>(null);
  const [f, setF] = useState({ format: 'live', start: '', minutes: '30', hours: '24', startPrice: '', reserve: '', scope: 'city' });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<{ data: AuctionCandidateView[] }>('/ops/auctions/candidates')
      .then((r) => setCands(r.data))
      .catch((err) => setError(errorMessage(err)));
  }, []);
  useEffect(() => {
    setG(null);
    if (!pick) return;
    const [kind, id] = pick.split(':');
    api<{ data: AuctionGuidanceView }>(`/ops/auctions/guidance?${kind === 'case' ? 'case_id' : 'inventory_unit_id'}=${id}`)
      .then((r) => {
        setG(r.data);
        if (r.data.valuation?.recommended_start_paise) setF((cur) => (cur.startPrice ? cur : { ...cur, startPrice: String(r.data.valuation!.recommended_start_paise! / 100) }));
      })
      .catch((err) => setError(errorMessage(err)));
  }, [pick]);

  async function create(schedule: boolean) {
    const [kind, id] = pick.split(':');
    setBusy(true);
    setError(null);
    try {
      const subject = kind === 'case' ? { case_id: id } : { inventory_unit_id: id };
      const start_price_paise = Number(f.startPrice) * 100;
      const reserve = f.reserve ? { reserve_price_paise: Number(f.reserve) * 100 } : {};
      if (run) {
        await api(`/ops/auction-runs/${run}/auctions`, { method: 'POST', json: { ...subject, start_price_paise, ...reserve } });
        router.push('/ops/auctions');
        return;
      }
      const body = { ...subject, format: f.format, start_price_paise, ...reserve, start_at: f.start ? new Date(f.start).toISOString() : new Date().toISOString(), scope: f.scope, ...(f.format === 'live' ? { duration_minutes: Number(f.minutes) } : { duration_hours: Number(f.hours) }) };
      const a = (await api<{ data: AuctionOpsView }>('/ops/auctions', { method: 'POST', json: body })).data;
      if (schedule) await api(`/ops/auctions/${a.id}/schedule`, { method: 'POST', json: { version: a.version } });
      router.push(`/ops/auctions/${a.id}`);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto max-w-2xl space-y-4">
      <Link href="/ops/auctions" className="text-sm text-brand-600">
        ← Auctions
      </Link>
      <h1 className="text-xl font-bold">{run ? 'Add a car to the run' : 'New auction'}</h1>
      {cands === null ? (
        <Spinner />
      ) : (
        <Field label="Car">
          <Select value={pick} onChange={(e) => setPick(e.target.value)}>
            <option value="">Choose a car…</option>
            {cands.map((c) => (
              <option key={`${c.kind}:${c.id}`} value={`${c.kind}:${c.id}`}>
                {c.title} · {c.registration ?? 'no plate'} · {c.city} · {c.kind === 'stock' ? 'our stock' : 'seller car'}
              </option>
            ))}
          </Select>
        </Field>
      )}
      {cands?.length === 0 && <Alert kind="info">Nothing is ready for auction. Send ready stock from the Stock screen, or route a seller lead to the dealer auction.</Alert>}

      {g && (
        <Card className="space-y-3">
          <h2 className="font-semibold">Guidance for {g.title}</h2>
          <p className="text-sm">
            Valuation: {g.valuation?.retail_estimate_paise ? `retail ${formatINR(g.valuation.retail_estimate_paise)}` : 'none yet'}
            {g.valuation?.recommended_start_paise ? ` · suggested start ${formatINR(g.valuation.recommended_start_paise)}` : ''}
          </p>
          {g.similar.length > 0 && (
            <div>
              <h3 className="text-sm font-semibold">Similar cars, recent auctions</h3>
              <ul className="mt-1 space-y-1 text-sm">
                {g.similar.map((s) => (
                  <li key={s.auction_number} className="flex justify-between gap-2">
                    <span>{s.title}</span>
                    <span className="text-muted">
                      start {formatINR(s.start_price_paise)} → {s.top_bid_paise ? formatINR(s.top_bid_paise) : 'no bids'} · {s.outcome.replace('_', ' ')}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          <div>
            <h3 className="text-sm font-semibold">
              Dealers who will be invited ({g.dealers.filter((d) => d.eligible).length} of {g.dealers.length})
            </h3>
            <ul className="mt-1 space-y-1 text-sm">
              {g.dealers.map((d) => (
                <li key={d.id}>
                  <span aria-hidden="true">{d.eligible ? '✓ ' : '✗ '}</span>
                  <span className={d.eligible ? 'font-medium' : 'text-muted'}>{d.name}</span>
                  {!d.eligible && <span className="block pl-5 text-xs text-muted">{d.reasons.join('; ')}</span>}
                </li>
              ))}
            </ul>
          </div>
        </Card>
      )}

      {pick && (
        <Card className="space-y-3">
          {!run && (
            <div className="grid grid-cols-2 gap-2">
              <Field label="Type of bidding">
                <Select value={f.format} onChange={(e) => setF({ ...f, format: e.target.value })}>
                  <option value="live">Normal: live, everyone sees the highest bid</option>
                  <option value="sealed">Secret: sealed, nobody sees other bids</option>
                </Select>
              </Field>
              <Field label="Scope">
                <Select value={f.scope} onChange={(e) => setF({ ...f, scope: e.target.value })}>
                  <option value="city">The car’s city</option>
                  <option value="pan_india">Pan-India</option>
                </Select>
              </Field>
              <Field label="Starts at" hint="Empty = now">
                <Input type="datetime-local" value={f.start} onChange={(e) => setF({ ...f, start: e.target.value })} />
              </Field>
              {f.format === 'live' ? (
                <Field label="Length (minutes, 10–120)">
                  <Input inputMode="numeric" value={f.minutes} onChange={(e) => setF({ ...f, minutes: e.target.value.replace(/\D/g, '') })} />
                </Field>
              ) : (
                <Field label="Length (hours, 1–72)">
                  <Input inputMode="numeric" value={f.hours} onChange={(e) => setF({ ...f, hours: e.target.value.replace(/\D/g, '') })} />
                </Field>
              )}
            </div>
          )}
          <div className="grid grid-cols-2 gap-2">
            <Field label="Start price (₹)" hint="Whole thousands">
              <Input inputMode="numeric" value={f.startPrice} onChange={(e) => setF({ ...f, startPrice: e.target.value.replace(/\D/g, '') })} />
            </Field>
            <Field label="Reserve (₹, hidden from dealers)" hint="Below it, the car goes to negotiation">
              <Input inputMode="numeric" value={f.reserve} onChange={(e) => setF({ ...f, reserve: e.target.value.replace(/\D/g, '') })} />
            </Field>
          </div>
          <p className="text-xs text-muted">Increments follow the ladder: ₹1,000 below ₹2 L, ₹2,000 to ₹5 L, ₹5,000 to ₹10 L, ₹10,000 above. A bid in the last 2 minutes extends the end by 2 minutes, up to 10 times.</p>
          {error && <Alert>{error}</Alert>}
          <div className="grid grid-cols-2 gap-2">
            <Button disabled={busy || !f.startPrice} onClick={() => create(true)}>
              {run ? 'Add to run' : 'Create and invite dealers'}
            </Button>
            {!run && (
              <Button variant="secondary" disabled={busy || !f.startPrice} onClick={() => create(false)}>
                Save as draft
              </Button>
            )}
          </div>
        </Card>
      )}
      {!pick && error && <Alert>{error}</Alert>}
    </div>
  );
}

export default function NewAuctionPage() {
  return (
    <Suspense fallback={<Spinner />}>
      <NewAuction />
    </Suspense>
  );
}
