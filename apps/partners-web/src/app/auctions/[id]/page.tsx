'use client';

import type { DealerAuctionEvent, DealerAuctionView, DealerVehicleInfoView } from '@trust-drive/contracts';
import { AUCTION_POLICY, formatINR } from '@trust-drive/domain';
import { api } from '@trust-drive/web-kit/api';
import { useAuctionStream } from '@trust-drive/web-kit/auction-stream';
import { Alert, Button, Card, Field, Input } from '@trust-drive/web-kit/ui';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ClockIcon, TickIcon } from '@/components/icons';
import { Loading } from '@/components/loading';
import { Papers, Report } from '@/components/report';
import { useLang } from '@/i18n';
import { countdown, dateTime } from '@trust-drive/partners-kit/format';
import { needsConfirm, quickBids } from '@trust-drive/partners-kit/bids';
import { carFacts } from '@trust-drive/partners-kit/car';
import { useNow, useSignedIn } from '@/lib/hooks';
import { standing } from '@trust-drive/partners-kit/standing';

type Notice = 'placed' | 'autoSaved' | 'autoStopped' | 'extended';
const STANDING_TONE = {
  winning: 'bg-emerald-50 text-emerald-800',
  waiting: 'bg-emerald-50 text-emerald-800',
  outbid: 'bg-amber-50 text-amber-900',
  notHighest: 'bg-canvas text-ink',
  notBidding: 'bg-canvas text-ink',
  gone: 'bg-canvas text-ink',
  notSold: 'bg-canvas text-ink',
  cancelled: 'bg-canvas text-ink',
};
const onlyDigits = (v: string) => v.replace(/\D/g, '');

export default function AuctionPage() {
  const { id } = useParams<{ id: string }>();
  const me = useSignedIn(`/auctions/${id}`);
  const { t, error } = useLang();
  const now = useNow();
  const [a, setA] = useState<DealerAuctionView | null>(null);
  const [info, setInfo] = useState<DealerVehicleInfoView | null>(null);
  const [photo, setPhoto] = useState(0);
  const [amount, setAmount] = useState('');
  const [pending, setPending] = useState<number | null>(null); // a bid waiting for the "are you sure" step
  const [maxInput, setMaxInput] = useState('');
  const [autoOpen, setAutoOpen] = useState(false);
  const [failed, setFailed] = useState<unknown>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setA((await api<{ data: DealerAuctionView }>(`/dealer/auctions/${id}`)).data);
    } catch (err) {
      setFailed(err);
    }
  }, [id]);
  useEffect(() => {
    if (!me) return;
    void load();
    api<{ data: DealerVehicleInfoView }>(`/dealer/auctions/${id}/vehicle`)
      .then((r) => setInfo(r.data))
      .catch(() => undefined);
  }, [me, id, load]);

  // Real-time updates: patch the numbers as they arrive; closing and results fetch everything again.
  const { live, skewMs } = useAuctionStream<DealerAuctionEvent>(
    me ? `/v1/dealer/auctions/stream?ids=${id}` : null,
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
        setNotice('extended');
      } else {
        void load();
      }
    },
    () => void load(),
  );

  // The server's clock, not the phone's: from the stream, or from the last answer while there is no stream.
  const serverTime = a?.server_time;
  const readSkew = useMemo(() => (serverTime ? Date.parse(serverTime) - Date.now() : 0), [serverTime]);

  if (!a) return failed !== null ? <Alert>{error(failed)}</Alert> : <Loading />;
  const s = t.auction;
  const serverNow = now + (live ? skewMs : readSkew);
  const running = a.status === 'scheduled' || a.status === 'live';
  const upcoming = running && Date.parse(a.start_at) > serverNow;
  const open = running && !upcoming && Date.parse(a.end_at) > serverNow;
  const time = countdown(a.end_at, serverNow, t);
  const line = standing(a, upcoming || open);
  const tooLow = !amount || Number(amount) * 100 < a.min_next_bid_paise;

  async function send(path: string, init: { method: string; json?: unknown }, done: Notice) {
    setBusy(true);
    setFailed(null);
    setNotice(null);
    try {
      const r = await api<{ data: DealerAuctionView }>(path, { ...init, idempotencyKey: crypto.randomUUID() });
      setA(r.data);
      setNotice(done);
      return true;
    } catch (err) {
      setFailed(err);
      void load();
      return false;
    } finally {
      setBusy(false);
      setPending(null);
    }
  }
  const bid = (paise: number) => send(`/dealer/auctions/${id}/bids`, { method: 'POST', json: { amount_paise: paise } }, 'placed').then((ok) => ok && setAmount(''));
  const ask = (paise: number) => (needsConfirm(paise, a.current_bid_paise, a.min_next_bid_paise) ? setPending(paise) : void bid(paise));

  async function act(fn: () => Promise<unknown>) {
    setBusy(true);
    setFailed(null);
    try {
      await fn();
    } catch (err) {
      setFailed(err);
    } finally {
      setBusy(false);
      await load();
    }
  }
  const toggleWatch = () => act(() => api(`/dealer/auctions/${id}/watch`, { method: a.watching ? 'DELETE' : 'POST' }));

  const messages = (
    <>
      {pending !== null && (
        <div role="alertdialog" aria-label={s.sure(formatINR(pending))} className="space-y-2 rounded-xl border border-amber-300 bg-amber-50 p-3">
          <p className="font-semibold">{s.sure(formatINR(pending))}</p>
          <div className="grid grid-cols-2 gap-2">
            <Button className="min-h-12" disabled={busy} onClick={() => void bid(pending)}>
              {s.yes(formatINR(pending))}
            </Button>
            <Button variant="secondary" className="min-h-12" onClick={() => setPending(null)}>
              {s.cancel}
            </Button>
          </div>
        </div>
      )}
      {notice && <Alert kind="success">{notice === 'placed' ? s.placed : notice === 'autoSaved' ? s.auto.saved : notice === 'autoStopped' ? s.auto.stopped : s.extendedNow}</Alert>}
      {failed !== null && <Alert>{error(failed)}</Alert>}
    </>
  );

  return (
    <div className="mx-auto max-w-2xl space-y-4">
      <div className="flex items-center justify-between gap-2">
        <Link href="/auctions" className="inline-flex min-h-11 items-center font-semibold text-brand-700">
          ← {s.all}
        </Link>
        <Button variant="secondary" onClick={toggleWatch} disabled={busy} aria-pressed={!!a.watching}>
          {a.watching ? `★ ${s.saved}` : `☆ ${s.save}`}
        </Button>
      </div>

      <div className="space-y-2">
        <div className="aspect-[4/3] overflow-hidden rounded-2xl bg-canvas">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          {a.photos[photo] && <img src={a.photos[photo]!.url} alt={a.photos[photo]!.label ?? ''} className="h-full w-full object-cover" />}
        </div>
        <div className="flex gap-2 overflow-x-auto pb-1">
          {a.photos.map((p, i) => (
            <button key={p.url} type="button" onClick={() => setPhoto(i)} aria-pressed={i === photo} aria-label={p.label ?? t.common.photo(i + 1)} className={`h-14 w-20 shrink-0 overflow-hidden rounded-lg border-2 ${i === photo ? 'border-brand-500' : 'border-transparent'}`}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={p.url} alt="" className="h-full w-full object-cover" />
            </button>
          ))}
        </div>
      </div>

      <div className="flex flex-wrap items-start justify-between gap-3">
        {/* The score drops below the name when they cannot sit side by side. */}
        <div className="min-w-0 flex-[1_1_12rem]">
          <h1 className="text-2xl font-extrabold leading-tight">{a.title}</h1>
          <p className="text-muted">{carFacts(a, t)}</p>
          <p className={`my-1 inline-block rounded-full px-2.5 py-1 text-sm font-bold ${a.format === 'live' ? 'bg-emerald-50 text-emerald-800' : 'bg-ink text-white'}`}>{s.mode[a.format]}</p>
          <p className="text-xs text-muted">{a.auction_number}</p>
        </div>
        {a.report && (
          <p className="shrink-0 rounded-2xl bg-brand-50 px-3 py-2 text-center">
            <span className="block text-xl font-extrabold text-brand-700">{s.outOfTen(a.report.overall_score.toFixed(1))}</span>
            <span className="block text-xs text-muted">{s.scoreLabel}</span>
          </p>
        )}
      </div>

      {a.counter_offer && (
        <section className="space-y-2 rounded-3xl border border-amber-300 bg-amber-50 p-4">
          <h2 className="text-xl font-extrabold">{s.offer.title(formatINR(a.counter_offer.counter_paise))}</h2>
          <p>{s.offer.body(dateTime(a.counter_offer.deadline, t))}</p>
          <div className="grid grid-cols-2 gap-2">
            <Button className="min-h-12" disabled={busy} onClick={() => act(() => api(`/dealer/counter-offers/${id}/accept`, { method: 'POST' }))}>
              {s.offer.accept}
            </Button>
            <Button variant="secondary" className="min-h-12" disabled={busy} onClick={() => act(() => api(`/dealer/counter-offers/${id}/decline`, { method: 'POST' }))}>
              {s.offer.decline}
            </Button>
          </div>
        </section>
      )}

      {a.award ? (
        <section className="space-y-2 rounded-3xl border border-emerald-200 bg-emerald-50 p-4">
          <h2 className="flex items-center gap-2 text-xl font-extrabold text-emerald-900">
            <TickIcon className="h-6 w-6 shrink-0" />
            {s.won.title(formatINR(a.award.amount_paise))}
          </h2>
          <p>{s.won.fee(formatINR(a.award.buyer_premium_paise))}</p>
          {a.award.tracked ? (
            <Link href={`/won/${a.award.result_id}`} className="flex min-h-12 items-center justify-center rounded-xl bg-brand-600 px-4 text-center font-bold text-white hover:bg-brand-700">
              {a.award.confirmed ? s.won.track : s.won.confirm}
            </Link>
          ) : a.award.confirmed ? (
            <>
              <p className="font-semibold text-emerald-900">{s.won.confirmed}</p>
              <p className="text-sm">{a.award.pickup}</p>
            </>
          ) : (
            <>
              <p className="font-semibold text-amber-900">{s.won.confirmBy(dateTime(a.award.confirm_deadline, t))}</p>
              <p className="text-sm">{t.won.confirm.body(formatINR(AUCTION_POLICY.defaultPenaltyPaise))}</p>
              <Button className="min-h-12 w-full" disabled={busy} onClick={() => act(() => api(`/dealer/auctions/${id}/confirm`, { method: 'POST' }))}>
                {s.won.confirmHere}
              </Button>
            </>
          )}
        </section>
      ) : a.format === 'live' ? (
        <Card className="space-y-3">
          {/* A live region: screen readers hear price changes. */}
          <div aria-live="polite" aria-atomic="true">
            <p className="text-muted">{a.current_bid_paise === null ? s.startingPrice : s.highestBid}</p>
            <p className="text-4xl font-extrabold tabular-nums">{formatINR(a.current_bid_paise ?? a.start_price_paise)}</p>
            <p className="text-sm text-muted">{s.bids(a.bid_count ?? 0, a.bidder_count ?? 0)}</p>
          </div>
          <p className={`inline-flex items-center gap-1.5 text-lg font-bold ${open && time.urgent ? 'text-red-700' : open ? 'text-brand-700' : 'text-muted'}`}>
            <ClockIcon className="h-5 w-5 shrink-0" />
            {open ? s.endsIn(time.text) : upcoming ? s.opens(dateTime(a.start_at, t)) : s.biddingClosed}
          </p>
          {line && (
            <p className={`rounded-xl px-3 py-2 font-semibold ${STANDING_TONE[line]}`}>
              {s.standing[line]}
              {open && line === 'winning' && <span className="block text-sm font-normal">{s.winningNote}</span>}
            </p>
          )}

          {/* The server refuses a bid from whoever is highest, so no bid button is offered then. */}
          {open && a.my_status !== 'winning' && (
            <>
              <div className="grid gap-2" role="group" aria-label={s.quickBids}>
                {quickBids(a.current_bid_paise, a.min_next_bid_paise).map((q, i) => (
                  <Button key={q.paise} className="min-h-14 w-full" variant={i === 0 ? 'primary' : 'secondary'} disabled={busy} onClick={() => ask(q.paise)}>
                    <span className="flex w-full flex-wrap items-center justify-between gap-x-3">
                      <span className="text-base font-bold">{s.bidNow(formatINR(q.paise))}</span>
                      {q.add > 0 && <span className="ml-auto font-normal">{s.moreThanNow(formatINR(q.add))}</span>}
                    </span>
                  </Button>
                ))}
              </div>
              <Field label={s.ownAmount(formatINR(a.min_next_bid_paise))} hint={s.thousands}>
                <Input inputMode="numeric" value={amount} placeholder={String(a.min_next_bid_paise / 100)} onChange={(e) => setAmount(onlyDigits(e.target.value))} />
              </Field>
              <Button className="min-h-12 w-full" disabled={busy || tooLow} onClick={() => ask(Number(amount) * 100)}>
                {busy ? s.placing : s.place}
              </Button>
            </>
          )}
          {messages}

          {open && (
            <div className="rounded-xl border border-line p-3">
              <div className="space-y-2">
                <div>
                  <p className="font-bold">{s.auto.title}</p>
                  <p className="text-sm text-muted">{a.my_max_paise ? s.auto.yourMax(formatINR(a.my_max_paise)) : s.auto.notSet}</p>
                </div>
                <Button variant="secondary" className="min-h-12 w-full" onClick={() => setAutoOpen((v) => !v)} aria-expanded={autoOpen}>
                  {a.my_max_paise ? s.auto.change : s.auto.setUp}
                </Button>
              </div>
              {autoOpen && (
                <div className="mt-3 space-y-3 border-t border-line pt-3">
                  <ol className="list-decimal space-y-1 pl-5 text-sm">
                    {[s.auto.how1, s.auto.how2, s.auto.how3, s.auto.how4].map((line) => (
                      <li key={line}>{line}</li>
                    ))}
                  </ol>
                  <Field label={s.auto.max} hint={s.auto.atLeast(formatINR(a.my_status === 'winning' && a.current_bid_paise ? a.current_bid_paise + 1000_00 : a.min_next_bid_paise))}>
                    <Input inputMode="numeric" value={maxInput} onChange={(e) => setMaxInput(onlyDigits(e.target.value))} />
                  </Field>
                  <div className={`grid gap-2 ${a.my_max_paise ? 'grid-cols-2' : ''}`}>
                    <Button className="min-h-12" disabled={busy || !maxInput} onClick={() => send(`/dealer/auctions/${id}/proxy`, { method: 'PUT', json: { max_paise: Number(maxInput) * 100 } }, 'autoSaved').then((ok) => ok && setAutoOpen(false))}>
                      {s.auto.save}
                    </Button>
                    {/* Only once there is something to stop: a greyed secondary button still looks pressable. */}
                    {!!a.my_max_paise && (
                      <Button variant="secondary" className="min-h-12" disabled={busy} onClick={() => send(`/dealer/auctions/${id}/proxy`, { method: 'DELETE' }, 'autoStopped')}>
                        {s.auto.stop}
                      </Button>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}
          {running && (
            <p className="text-xs text-muted">
              {live ? s.liveOn : s.reconnecting}
              {a.extension_count > 0 ? ` ${s.extended(a.extension_count)}` : ''}
            </p>
          )}
        </Card>
      ) : (
        <Card className="space-y-3">
          <p className="font-semibold">{s.sealed.note}</p>
          <p className={`inline-flex items-center gap-1.5 text-lg font-bold ${open ? 'text-brand-700' : 'text-muted'}`}>
            <ClockIcon className="h-5 w-5 shrink-0" />
            {open ? s.endsIn(time.text) : upcoming ? s.opens(dateTime(a.start_at, t)) : s.biddingClosed}
          </p>
          {line && !(upcoming || open) && <p className={`rounded-xl px-3 py-2 font-semibold ${STANDING_TONE[line]}`}>{s.standing[line]}</p>}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span>{s.sealed.yourBid}</span>
            <span className="text-xl font-extrabold tabular-nums">{a.my_bid_paise ? formatINR(a.my_bid_paise) : s.sealed.none}</span>
          </div>
          {open && (
            <>
              <Field label={s.sealed.amount(formatINR(a.min_next_bid_paise))} hint={s.sealed.binding(dateTime(a.decision_deadline, t))}>
                <Input inputMode="numeric" value={amount} placeholder={String(a.min_next_bid_paise / 100)} onChange={(e) => setAmount(onlyDigits(e.target.value))} />
              </Field>
              <Button className="min-h-12 w-full" disabled={busy || tooLow} onClick={() => ask(Number(amount) * 100)}>
                {busy ? s.placing : a.my_bid_paise ? s.raise : s.place}
              </Button>
            </>
          )}
          {messages}
        </Card>
      )}

      {a.report && <Report report={a.report} info={info} />}
      {info && <Papers info={info} />}
    </div>
  );
}
