'use client';

import type { DealerAuctionEvent, DealerAuctionView, DealerVehicleInfoView } from '@trust-drive/contracts';
import { formatINR, incrementFor } from '@trust-drive/domain';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { clock, StandingPill } from '@trust-drive/web-kit/auction-bits';
import { Alert, Button, Card, Field, Input, Spinner } from '@trust-drive/web-kit/ui';
import { api, errorMessage } from '@trust-drive/web-kit/api';
import { useAuctionStream } from '@trust-drive/web-kit/auction-stream';

export default function DealerAuctionPage() {
  const { id } = useParams<{ id: string }>();
  const [a, setA] = useState<DealerAuctionView | null>(null);
  const [info, setInfo] = useState<DealerVehicleInfoView | null>(null);
  const [photo, setPhoto] = useState(0);
  const [amount, setAmount] = useState('');
  const [pending, setPending] = useState<number | null>(null); // a bid waiting for the "are you sure" step
  const [maxInput, setMaxInput] = useState('');
  const [sheet, setSheet] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(Date.now());

  const load = useCallback(async () => {
    try {
      setA((await api<{ data: DealerAuctionView }>(`/dealer/auctions/${id}`)).data);
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [id]);
  useEffect(() => {
    void load();
    api<{ data: DealerVehicleInfoView }>(`/dealer/auctions/${id}/vehicle`)
      .then((r) => setInfo(r.data))
      .catch(() => undefined);
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [id, load]);

  // Real-time updates: patch the numbers as they arrive; closing and results re-fetch everything.
  const { live, skewMs } = useAuctionStream<DealerAuctionEvent>(
    `/v1/dealer/auctions/stream?ids=${id}`,
    (e) => {
      if (e.type === 'bid_placed') {
        setA((cur) =>
          cur && e.auction_id === cur.id
            ? { ...cur, current_bid_paise: e.current_bid_paise, bid_count: e.bid_count, bidder_count: e.bidder_count, my_status: e.my_status, min_next_bid_paise: e.min_next_bid_paise, end_at: e.end_at, my_rank: e.my_status === 'winning' ? 'highest' : cur.my_bid_paise !== null ? 'not_highest' : null }
            : cur,
        );
        if (e.my_status === 'outbid') setNotice(null);
      } else if (e.type === 'extended') {
        setA((cur) => (cur ? { ...cur, end_at: e.end_at, extension_count: e.extension_count } : cur));
        setNotice('The end time was extended by a late bid.');
      } else {
        void load();
      }
    },
    () => void load(),
  );
  // The server's clock, not the phone's.
  const serverNow = now + (live ? skewMs : a ? Date.parse(a.server_time) - Date.now() : 0);

  async function send(path: string, init: { method: string; json?: unknown }, done: string | null) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const r = await api<{ data: DealerAuctionView }>(path, { ...init, idempotencyKey: crypto.randomUUID() });
      setA(r.data);
      if (done) setNotice(done);
    } catch (err) {
      setError(errorMessage(err));
      void load();
    } finally {
      setBusy(false);
      setPending(null);
    }
  }
  const bid = (paise: number) => send(`/dealer/auctions/${id}/bids`, { method: 'POST', json: { amount_paise: paise } }, 'Bid placed.').then(() => setAmount(''));
  /** Bids above twice the current price need a second tap. */
  function ask(paise: number) {
    const base = a?.current_bid_paise ?? a?.min_next_bid_paise ?? 0;
    if (base > 0 && paise > base * 2) setPending(paise);
    else void bid(paise);
  }
  async function toggleWatch() {
    if (!a) return;
    try {
      await api(`/dealer/auctions/${id}/watch`, { method: a.watching ? 'DELETE' : 'POST' });
      setA({ ...a, watching: !a.watching });
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  if (!a) return error ? <Alert>{error}</Alert> : <Spinner />;
  const isLive = a.format === 'live';
  const open = ['scheduled', 'live'].includes(a.status) && Date.parse(a.start_at) <= serverNow && Date.parse(a.end_at) > serverNow;
  const c = clock(a.end_at, serverNow);
  const inc = a.current_bid_paise !== null ? a.min_next_bid_paise - a.current_bid_paise : incrementFor(a.min_next_bid_paise);
  const quick = [1, 2, 5].map((k) => ({ k, paise: (a.current_bid_paise ?? a.min_next_bid_paise - inc) + k * inc }));
  const counter = a.counter_offer;

  return (
    <div className="mx-auto max-w-2xl space-y-4">
      <div className="flex items-center justify-between">
        <Link href="/dealer/auctions" className="text-sm text-brand-600">
          ← All auctions
        </Link>
        <Button variant="secondary" onClick={toggleWatch} aria-pressed={!!a.watching}>
          {a.watching ? '★ Watching' : '☆ Watch'}
        </Button>
      </div>

      <div className="space-y-2">
        <div className="aspect-[4/3] overflow-hidden rounded-2xl bg-canvas">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          {a.photos[photo] && <img src={a.photos[photo]!.url} alt={a.photos[photo]!.label ?? ''} className="h-full w-full object-cover" />}
        </div>
        <div className="flex gap-2 overflow-x-auto pb-1">
          {a.photos.map((p, i) => (
            <button key={p.url} onClick={() => setPhoto(i)} className={`h-14 w-20 shrink-0 overflow-hidden rounded-lg border-2 ${i === photo ? 'border-brand-500' : 'border-transparent'}`} aria-label={p.label ?? `Photo ${i + 1}`}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={p.url} alt="" className="h-14 w-20 object-cover" />
            </button>
          ))}
        </div>
      </div>

      <Card className="space-y-2">
        <div className="flex items-start justify-between gap-2">
          <div>
            <h1 className="text-xl font-bold">{a.title}</h1>
            <p className="text-sm text-muted">{[a.km !== null ? `${a.km.toLocaleString('en-IN')} km` : null, a.fuel, a.transmission, a.city].filter(Boolean).join(' · ')} · {a.auction_number}</p>
          </div>
          {a.report && <span className="rounded-full bg-brand-500 px-3 py-1 text-sm font-bold text-white">{a.report.overall_score.toFixed(1)}/10</span>}
        </div>
      </Card>

      {counter && (
        <Card className="space-y-2 border-brand-500">
          <h2 className="font-semibold">Counter-offer: {formatINR(counter.counter_paise)}</h2>
          <p className="text-sm">Trust Drive asks you to confirm this price. Answer by {new Date(counter.deadline).toLocaleString('en-IN')}.</p>
          <div className="grid grid-cols-2 gap-2">
            <Button
              disabled={busy}
              onClick={async () => {
                try {
                  await api(`/dealer/counter-offers/${id}/accept`, { method: 'POST' });
                  await load();
                } catch (err) {
                  setError(errorMessage(err));
                }
              }}
            >
              Accept
            </Button>
            <Button
              variant="secondary"
              disabled={busy}
              onClick={async () => {
                try {
                  await api(`/dealer/counter-offers/${id}/decline`, { method: 'POST' });
                  await load();
                } catch (err) {
                  setError(errorMessage(err));
                }
              }}
            >
              Decline
            </Button>
          </div>
        </Card>
      )}

      {a.award ? (
        <Card className="space-y-2">
          <Alert kind="success">
            You won at {formatINR(a.award.amount_paise)}. Buyer&apos;s premium {formatINR(a.award.buyer_premium_paise)} (invoiced by Trust Drive).
          </Alert>
          <Link href={`/dealer/won/${a.award.result_id}`} className="block">
            <Button className="w-full">{a.award.confirmed ? 'Track this purchase' : 'Confirm and track this purchase'}</Button>
          </Link>
        </Card>
      ) : isLive ? (
        <Card className="space-y-3">
          {/* A live region: screen readers hear price changes. */}
          <div aria-live="polite" aria-atomic="true" className="space-y-1">
            <p className="text-xs uppercase tracking-wide text-muted">{a.current_bid_paise === null ? 'Starting price' : 'Highest bid'}</p>
            <p className="text-3xl font-bold">{formatINR(a.current_bid_paise ?? a.start_price_paise)}</p>
            <p className="text-sm text-muted">
              {a.bid_count ?? 0} bid{a.bid_count === 1 ? '' : 's'} from {a.bidder_count ?? 0} dealer{a.bidder_count === 1 ? '' : 's'}
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <StandingPill status={a.my_status} />
            <span className={`text-lg font-semibold ${c.urgent ? 'text-red-700' : 'text-brand-700'}`}>{open ? `${c.urgent ? '⏱ ' : ''}${c.text} left` : Date.parse(a.start_at) > serverNow ? `Opens ${new Date(a.start_at).toLocaleString('en-IN')}` : 'Bidding closed'}</span>
          </div>
          <p className="text-xs text-muted">{live ? 'Live updates on.' : 'Reconnecting: refreshing every 5 seconds.'}{a.extension_count > 0 ? ` Extended ${a.extension_count}×.` : ''}</p>

          {open && (
            <>
              <div className="grid grid-cols-3 gap-2" role="group" aria-label="Quick bids">
                {quick.map((q) => (
                  <Button key={q.k} className="min-h-14 flex-col" variant={q.k === 1 ? 'primary' : 'secondary'} disabled={busy} onClick={() => ask(q.paise)}>
                    <span>+{q.k}</span>
                    <span className="text-xs font-normal">{formatINR(q.paise)}</span>
                  </Button>
                ))}
              </div>
              <Field label={`Your own amount (₹), at least ${formatINR(a.min_next_bid_paise)}`} hint="Whole thousands.">
                <Input inputMode="numeric" value={amount} placeholder={String(a.min_next_bid_paise / 100)} onChange={(e) => setAmount(e.target.value.replace(/\D/g, ''))} />
              </Field>
              <Button className="w-full" disabled={busy || !amount || Number(amount) * 100 < a.min_next_bid_paise} onClick={() => ask(Number(amount) * 100)}>
                {busy ? 'Placing…' : 'Place bid'}
              </Button>
              {pending !== null && (
                <Alert kind="info">
                  <p className="font-semibold">{formatINR(pending)} is more than twice the current price. Are you sure?</p>
                  <div className="mt-2 grid grid-cols-2 gap-2">
                    <Button onClick={() => void bid(pending)}>Yes, bid {formatINR(pending)}</Button>
                    <Button variant="secondary" onClick={() => setPending(null)}>
                      Cancel
                    </Button>
                  </div>
                </Alert>
              )}

              <div className="rounded-xl border border-line p-3">
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <p className="text-sm font-semibold">Auto-bid</p>
                    <p className="text-xs text-muted">{a.my_max_paise ? `Your maximum: ${formatINR(a.my_max_paise)} (only you can see it)` : 'Not set'}</p>
                  </div>
                  <Button variant="secondary" onClick={() => setSheet((s) => !s)} aria-expanded={sheet}>
                    {a.my_max_paise ? 'Change' : 'Set up'}
                  </Button>
                </div>
                {sheet && (
                  <div className="mt-3 space-y-3 border-t border-line pt-3">
                    <ol className="list-decimal space-y-1 pl-5 text-sm">
                      <li>You choose a maximum. We never bid above it.</li>
                      <li>We bid for you, one step at a time, only as much as needed to stay ahead.</li>
                      <li>Your maximum is private: nobody else sees it.</li>
                      <li>You can raise, lower (above the current price) or cancel it until bidding ends.</li>
                    </ol>
                    <Field label="Your maximum (₹)" hint={`At least ${formatINR(a.my_status === 'winning' && a.current_bid_paise ? a.current_bid_paise + 1000_00 : a.min_next_bid_paise)}. Whole thousands.`}>
                      <Input inputMode="numeric" value={maxInput} onChange={(e) => setMaxInput(e.target.value.replace(/\D/g, ''))} />
                    </Field>
                    <div className="grid grid-cols-2 gap-2">
                      <Button disabled={busy || !maxInput} onClick={() => send(`/dealer/auctions/${id}/proxy`, { method: 'PUT', json: { max_paise: Number(maxInput) * 100 } }, 'Auto-bid saved.').then(() => setSheet(false))}>
                        Save maximum
                      </Button>
                      <Button variant="secondary" disabled={busy || !a.my_max_paise} onClick={() => send(`/dealer/auctions/${id}/proxy`, { method: 'DELETE' }, 'Auto-bid cancelled.')}>
                        Cancel auto-bid
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            </>
          )}
          {notice && <Alert kind="success">{notice}</Alert>}
          {error && <Alert>{error}</Alert>}
        </Card>
      ) : (
        <Card className="space-y-3">
          <p className="text-sm">
            {open ? <span className="font-semibold text-brand-700">{c.text} left</span> : Date.parse(a.start_at) > serverNow ? <span>Bidding opens {new Date(a.start_at).toLocaleString('en-IN')}</span> : <span className="text-muted">Bidding closed</span>} · sealed bids: nobody sees your amount
          </p>
          <div className="flex items-center justify-between text-sm">
            <span>Your bid</span>
            <span className="font-semibold">{a.my_bid_paise ? formatINR(a.my_bid_paise) : '—'}</span>
          </div>
          {open && (
            <>
              <Field label={`Bid amount (₹), at least ${formatINR(a.min_next_bid_paise)}`} hint={`Whole thousands. Binding until ${new Date(a.decision_deadline).toLocaleString('en-IN')}.`}>
                <Input inputMode="numeric" value={amount} placeholder={String(a.min_next_bid_paise / 100)} onChange={(e) => setAmount(e.target.value.replace(/\D/g, ''))} />
              </Field>
              <Button className="w-full" disabled={busy || !amount || Number(amount) * 100 < a.min_next_bid_paise} onClick={() => ask(Number(amount) * 100)}>
                {busy ? 'Placing…' : a.my_bid_paise ? 'Raise my bid' : 'Place bid'}
              </Button>
            </>
          )}
          {notice && <Alert kind="success">{notice}</Alert>}
          {error && <Alert>{error}</Alert>}
        </Card>
      )}

      {a.report && (
        <Card className="space-y-2">
          <h2 className="font-semibold">Inspection report</h2>
          {a.report.sections.map((s) => (
            <div key={s.code} className="flex justify-between text-sm">
              <span>{s.label}</span>
              <span className="font-medium">{s.score.toFixed(1)}</span>
            </div>
          ))}
          {a.report.red_flags.length > 0 && <Alert>Red flags: {a.report.red_flags.join(', ')}</Alert>}
          {info?.report && info.report.damages.length > 0 && (
            <div>
              <h3 className="mt-2 text-sm font-semibold">Damage map</h3>
              <ul className="mt-1 space-y-1 text-sm">
                {info.report.damages.map((d, i) => (
                  <li key={i} className="flex justify-between">
                    <span>{d.panel.replace(/_/g, ' ')}</span>
                    <span className="text-muted">
                      {d.type.replace(/_/g, ' ')} · {d.severity}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {info?.report && info.report.tyres.length > 0 && (
            <div>
              <h3 className="mt-2 text-sm font-semibold">Tyres</h3>
              <ul className="mt-1 grid grid-cols-2 gap-1 text-sm">
                {info.report.tyres.map((t) => (
                  <li key={t.position} className="flex justify-between rounded-lg bg-canvas px-2 py-1">
                    <span>{t.position.replace(/_/g, ' ')}</span>
                    <span>{t.tread_mm !== null ? `${t.tread_mm} mm` : '—'}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </Card>
      )}

      {info && (
        <Card className="space-y-3">
          <h2 className="font-semibold">Papers and history</h2>
          <dl className="grid grid-cols-2 gap-x-3 gap-y-2 text-sm">
            <dt className="text-muted">Challans</dt>
            <dd className="font-medium">{info.challan ? (info.challan.status === 'clear' ? 'None pending' : info.challan.status === 'pending' ? `${info.challan.count} pending · ${formatINR(info.challan.total_paise)}` : 'Could not be checked') : '—'}</dd>
            <dt className="text-muted">Owner number</dt>
            <dd className="font-medium">{info.registration?.owner_serial ?? 'Not checked'}</dd>
            <dt className="text-muted">Insurance valid to</dt>
            <dd className="font-medium">{info.registration?.insurance_valid_until ?? 'Not checked'}</dd>
            <dt className="text-muted">Loan on record</dt>
            <dd className="font-medium">{info.registration ? (info.registration.hypothecated ? 'Yes: NOC needed' : 'No') : 'Not checked'}</dd>
            <dt className="text-muted">Service history</dt>
            <dd className="font-medium">{info.service_history.known ? 'On file' : 'Not on file'}</dd>
          </dl>
          {info.history.length > 0 && (
            <ol className="space-y-2 border-l-2 border-line pl-3">
              {info.history.map((h, i) => (
                <li key={i} className="text-sm">
                  <p className="font-medium">{h.title}</p>
                  <p className="text-xs text-muted">
                    {new Date(h.at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })}
                    {h.detail ? ` · ${h.detail}` : ''}
                  </p>
                </li>
              ))}
            </ol>
          )}
        </Card>
      )}
    </div>
  );
}
