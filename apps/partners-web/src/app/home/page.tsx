'use client';

import type { DealerAuctionView, DealerView, InvoiceView, PostWinView, TradeListingView, WalletView } from '@trust-drive/contracts';
import { AUCTION_POLICY, formatINR } from '@trust-drive/domain';
import { api } from '@trust-drive/web-kit/api';
import { useFeatures } from '@trust-drive/web-kit/features';
import { useSession } from '@trust-drive/web-kit/session';
import { InvoiceList } from '@trust-drive/web-kit/invoices';
import { MyRtoTransfers } from '@trust-drive/web-kit/rto';
import { Alert, Card } from '@trust-drive/web-kit/ui';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { AuctionCard } from '@/components/auction-card';
import { Loading } from '@/components/loading';
import { NextStepCard } from '@/components/next-step-card';
import { useLang } from '@/i18n';
import { useNow, useSignedIn } from '@/lib/hooks';
import { nextStep } from '@/lib/next-step';

interface Activity {
  live: DealerAuctionView[];
  upcoming: number;
  myBids: DealerAuctionView[];
  wins: DealerAuctionView[];
  wallet: WalletView | null;
  purchases: PostWinView[];
  invoices: InvoiceView[];
  trade: TradeListingView[];
}
const NOTHING: Activity = { live: [], upcoming: 0, myBids: [], wins: [], wallet: null, purchases: [], invoices: [], trade: [] };
const FINISHED = ['completed', 'defaulted', 'cancelled'];

/** A list that could not be read shows as empty; the page still works. */
const list = <T,>(path: string) =>
  api<{ data: T[] }>(path)
    .then((r) => r.data)
    .catch(() => [] as T[]);

export default function Home() {
  const me = useSignedIn('/home');
  const { refresh } = useSession();
  const { t, error } = useLang();
  const now = useNow();
  const features = useFeatures();
  const [dealer, setDealer] = useState<DealerView | null | undefined>(undefined);
  const [activity, setActivity] = useState<Activity | null>(null);
  const [failed, setFailed] = useState<unknown>(null);

  const load = useCallback(async () => {
    try {
      const d = (await api<{ data: DealerView | null }>('/me/dealer')).data;
      setDealer(d);
      setFailed(null);
      if (!d) return;
      const active = d.status === 'active';
      const [live, upcoming, myBids, wins, wallet, purchases, invoices, trade] = await Promise.all([
        active ? list<DealerAuctionView>('/dealer/auctions?tab=live') : [],
        active ? list<DealerAuctionView>('/dealer/auctions?tab=upcoming') : [],
        active ? list<DealerAuctionView>('/dealer/auctions?tab=my_bids') : [],
        active ? list<DealerAuctionView>('/dealer/auctions?tab=won') : [],
        active
          ? api<{ data: WalletView }>('/dealer/wallet')
              .then((r) => r.data)
              .catch(() => null)
          : null,
        active ? list<PostWinView>('/dealer/results') : [],
        list<InvoiceView>('/me/invoices'),
        active && features.trade_marketplace ? list<TradeListingView>('/dealer/trade') : [],
      ]);
      setActivity({ live, upcoming: upcoming.length, myBids, wins, wallet, purchases: purchases.filter((p) => !FINISHED.includes(p.status)), invoices, trade });
    } catch (err) {
      setFailed(err);
    }
  }, [features.trade_marketplace]);

  useEffect(() => {
    if (!me || me.is_staff) return;
    void load();
    const poll = setInterval(() => void load(), 30_000);
    return () => clearInterval(poll);
  }, [me, load]);

  // Approval arrives while the dealer is signed in: read the sign-in again so the dealer tabs appear.
  const approved = dealer?.status === 'active' && !!me && !me.roles.some((r) => r.role === 'dealer_member');
  useEffect(() => {
    if (approved) void refresh();
  }, [approved, refresh]);

  if (!me) return <Loading />;
  if (me.is_staff) return <Alert kind="info">{t.common.staff}</Alert>;
  if (failed && !dealer) return <Alert>{error(failed)}</Alert>;
  if (dealer === undefined) return <Loading />;

  if (dealer === null) {
    return (
      <div className="mx-auto max-w-md space-y-4">
        <section className="space-y-3 rounded-3xl border border-brand-200 bg-brand-50 p-5">
          <h1 className="text-2xl font-extrabold">{t.home.apply.title}</h1>
          <p>{t.home.apply.body}</p>
          <Link href="/apply" className="flex min-h-12 items-center justify-center rounded-xl bg-brand-600 px-4 text-center font-bold text-white hover:bg-brand-700">
            {t.home.apply.button}
          </Link>
        </section>
        <p className="text-center">
          <Link href="/?about" className="inline-flex min-h-11 items-center font-semibold text-brand-700 underline underline-offset-2">
            {t.account.about}
          </Link>
        </p>
      </div>
    );
  }

  const active = dealer.status === 'active';
  const data = activity ?? NOTHING;
  // Won and confirmed, with no purchase page: the team is arranging it.
  const confirmed = data.wins.filter((a) => a.status === 'awarded' && a.award?.confirmed && !a.award.tracked);
  const step = nextStep({
    status: dealer.status,
    purchases: data.purchases,
    myBids: data.myBids,
    wins: data.wins,
    invoices: data.invoices,
    depositHeld: dealer.deposit_held_paise,
    depositRequired: dealer.deposit_required_paise,
    live: data.live.length,
    now,
  });

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="min-w-0 text-2xl font-extrabold">{dealer.trade_name ?? dealer.legal_name}</h1>
        <span className={`rounded-full px-3 py-1 text-sm font-semibold ${active ? 'bg-emerald-50 text-emerald-800' : dealer.status === 'applied' ? 'bg-brand-50 text-brand-700' : 'bg-red-50 text-red-800'}`}>{t.home.status[dealer.status] ?? dealer.status}</span>
      </div>

      {/* Wait for the lists before choosing, so the card does not change under the dealer's thumb. */}
      {activity ? <NextStepCard step={step} reason={dealer.status_reason} now={now} /> : <Loading />}

      {active && (
        <>
          <dl className="divide-y divide-line rounded-2xl border border-line bg-surface px-4">
            <Stat label={t.home.numbers.deposit} value={formatINR(dealer.deposit_held_paise)} note={t.home.numbers.of(formatINR(dealer.deposit_required_paise))} />
            <Stat label={t.home.numbers.canBuy} value={data.wallet ? formatINR(data.wallet.available_paise) : '—'} note={data.wallet ? t.home.numbers.ofLimit(formatINR(data.wallet.buying_limit_paise)) : undefined} />
            <Stat label={t.home.numbers.due} value={formatINR(dealer.commission_due_paise)} />
            <Stat label={t.home.numbers.strikes} value={String(dealer.strikes)} note={t.home.numbers.strikesStop(AUCTION_POLICY.maxStrikes)} />
          </dl>

          <nav aria-label={t.auctions.lists} className="grid grid-cols-3 gap-2 text-center">
            <Shortcut href="/auctions?tab=live" top={String(data.live.length)} label={t.home.live} />
            <Shortcut href="/auctions?tab=upcoming" top={String(data.upcoming)} label={t.home.upcoming} />
            <Shortcut href="/alerts" top="★" label={t.home.wanted} />
          </nav>
        </>
      )}

      {(data.purchases.length > 0 || confirmed.length > 0) && (
        <section className="space-y-2">
          <h2 className="text-lg font-bold">{t.home.cars}</h2>
          <ul className="space-y-2">
            {confirmed.map((a) => (
              <li key={a.id}>
                <Link href={`/auctions/${a.id}`} className="block">
                  <Card className="hover:border-brand-500">
                    <p className="font-bold">{a.title}</p>
                    <p className="text-sm text-muted">{formatINR(a.award!.amount_paise)}</p>
                    <p className="text-sm font-semibold text-brand-700">{t.auction.won.confirmed}</p>
                  </Card>
                </Link>
              </li>
            ))}
            {data.purchases.map((p) => (
              <li key={p.id}>
                <Link href={`/won/${p.result_id}`} className="block">
                  <Card className="hover:border-brand-500">
                    <p className="font-bold">{p.title}</p>
                    <p className="text-sm text-muted">{formatINR(p.price_paise)}</p>
                    <p className="text-sm font-semibold text-brand-700">{t.home.carNext[p.status] ?? p.status}</p>
                  </Card>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      {active && data.live.length > 0 && (
        <section className="space-y-2">
          <h2 className="text-lg font-bold">{t.home.liveCars}</h2>
          <ul className="grid gap-3 sm:grid-cols-2">
            {data.live.slice(0, 4).map((a) => (
              <li key={a.id}>
                <AuctionCard a={a} now={now} />
              </li>
            ))}
          </ul>
          <Link href="/auctions" className="flex min-h-12 items-center justify-center rounded-xl border border-line bg-surface px-3 text-center font-semibold hover:border-brand-500">
            {t.home.seeAll}
          </Link>
        </section>
      )}

      {data.trade.length > 0 && (
        <section className="space-y-2">
          <h2 className="text-lg font-bold">{t.home.trade.title}</h2>
          <ul className="space-y-2">
            {data.trade.map((l) => (
              <li key={l.id}>
                <Link href={`/trade/${l.id}`} className="block">
                  <Card className="hover:border-brand-500">
                    <p className="font-bold">{l.title}</p>
                    <p className="text-sm font-semibold">{formatINR(l.price_paise)}</p>
                    {l.purchase && <p className="text-sm font-semibold text-brand-700">{t.home.trade.bought}</p>}
                  </Card>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      {data.invoices.length > 0 && <Invoices invoices={data.invoices} />}
      <MyRtoTransfers uploadContext="dealer_document" />

      {data.wallet?.kam && (
        <Card>
          <p className="text-sm text-muted">{t.home.manager}</p>
          <p className="font-bold">{data.wallet.kam.name ?? t.home.managerFallback}</p>
          {data.wallet.kam.phone && (
            <a href={`tel:${data.wallet.kam.phone}`} className="inline-flex min-h-11 items-center font-semibold text-brand-700">
              {data.wallet.kam.phone}
            </a>
          )}
        </Card>
      )}
    </div>
  );
}

function Stat({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    // A row, not a tile: a buying limit in lakhs or crores must never break in the middle of the number.
    <div className="flex flex-wrap items-baseline justify-between gap-x-3 py-3">
      <dt className="text-muted">{label}</dt>
      <dd className="ml-auto whitespace-nowrap text-xl font-extrabold tabular-nums">{value}</dd>
      {note && <dd className="w-full text-right text-xs text-muted">{note}</dd>}
    </div>
  );
}

function Shortcut({ href, top, label }: { href: string; top: string; label: string }) {
  return (
    <Link href={href} className="flex min-h-20 flex-col items-center justify-center rounded-2xl border border-line bg-surface p-2 hover:border-brand-500">
      <span className="text-2xl font-extrabold text-brand-700" aria-hidden={top === '★'}>
        {top}
      </span>
      <span className="text-sm leading-tight">{label}</span>
    </Link>
  );
}

function Invoices({ invoices }: { invoices: InvoiceView[] }) {
  const { t } = useLang();
  const [showPaid, setShowPaid] = useState(false);
  const open = invoices.filter((i) => i.status === 'issued');
  const paid = invoices.filter((i) => i.status !== 'issued');
  return (
    <section className="space-y-2">
      <h2 className="text-lg font-bold">{t.home.invoices}</h2>
      <InvoiceList invoices={open} empty={t.home.nothingToPay} />
      {paid.length > 0 && (
        <button type="button" className="min-h-11 text-sm font-semibold text-brand-700" onClick={() => setShowPaid(!showPaid)} aria-expanded={showPaid}>
          {showPaid ? t.home.hidePaid : t.home.showPaid(paid.length)}
        </button>
      )}
      {showPaid && <InvoiceList invoices={paid} />}
    </section>
  );
}
