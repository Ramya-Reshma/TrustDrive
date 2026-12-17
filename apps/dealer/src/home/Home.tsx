import type { DealerAuctionView, DealerView, InvoiceView, PostWinView, WalletView } from '@trust-drive/contracts';
import { AUCTION_POLICY, formatINR } from '@trust-drive/domain';
import { countdown } from '@trust-drive/partners-kit/format';
import { nextStep, type NextStep } from '@trust-drive/partners-kit/next-step';
import { canBid, hoursLeft } from '@trust-drive/partners-kit/onboarding';
import { useCallback, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { api, list } from '../shared/api';
import { AuctionCard } from '../auctions/AuctionCard';
import { CallLink, Manager, useNow, usePolling } from '../shared/bits';
import { useLang } from '../shared/i18n';
import { InvoiceCard } from './Invoice';
import { useNav, type Route } from '../shared/nav';
import { PhoneAlerts } from './PhoneAlerts';
import { RcTransfers } from './RcTransfers';
import { Banner, Button, Card, colors, Line, Loading, Screen, styles, TextLink, Wordmark, type Tone } from '../shared/ui';

interface Activity {
  live: DealerAuctionView[];
  upcoming: number;
  myBids: DealerAuctionView[];
  wins: DealerAuctionView[];
  wallet: WalletView | null;
  purchases: PostWinView[];
  invoices: InvoiceView[];
}
const NOTHING: Activity = { live: [], upcoming: 0, myBids: [], wins: [], wallet: null, purchases: [], invoices: [] };
const FINISHED = ['completed', 'defaulted', 'cancelled'];

/** What to do next, the dealer's numbers, and everything that is not finished. */
export function Home({ onNotJoined }: { onNotJoined: () => void }) {
  const { t, error } = useLang();
  const nav = useNav();
  const now = useNow();
  const [dealer, setDealer] = useState<DealerView | null>(null);
  const [activity, setActivity] = useState<Activity | null>(null);
  const [failed, setFailed] = useState<unknown>(null);
  const [showPaid, setShowPaid] = useState(false);

  const load = useCallback(async () => {
    try {
      const d = (await api<{ data: DealerView | null }>('/me/dealer')).data;
      if (!d) return onNotJoined();
      setDealer(d);
      setFailed(null);
      // New dealers on their free trial see auctions and their money too.
      const active = canBid(d.status, d.onboarding?.trial_ends_at, Date.now());
      const cars = (tab: string) => (active ? list<DealerAuctionView>(`/dealer/auctions?tab=${tab}`) : []);
      const [live, upcoming, myBids, wins, wallet, purchases, invoices] = await Promise.all([
        cars('live'),
        cars('upcoming'),
        cars('my_bids'),
        cars('won'),
        active
          ? api<{ data: WalletView }>('/dealer/wallet')
              .then((r) => r.data)
              .catch(() => null)
          : null,
        active ? list<PostWinView>('/dealer/results') : [],
        list<InvoiceView>('/me/invoices'),
      ]);
      setActivity({ live, upcoming: upcoming.length, myBids, wins, wallet, purchases: purchases.filter((p) => !FINISHED.includes(p.status)), invoices });
    } catch (e) {
      setFailed(e);
    }
  }, [onNotJoined]);
  usePolling(load, 30_000, nav.pages === 0);

  const problem = failed !== null && <Banner tone="error">{error(failed)}</Banner>;
  if (!dealer)
    return (
      <Screen>
        <Wordmark />
        {failed === null ? (
          <Loading />
        ) : (
          <>
            {problem}
            <Button label={t.app.retry} variant="secondary" onPress={() => void load()} />
          </>
        )}
      </Screen>
    );

  const active = canBid(dealer.status, dealer.onboarding?.trial_ends_at, now);
  const data = activity ?? NOTHING;
  const n = t.home.numbers;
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
  const due = data.invoices.filter((i) => i.status === 'issued');
  const paid = data.invoices.filter((i) => i.status !== 'issued');
  const car = (key: string, title: string, price: number, next: string, to: Route) => (
    <Pressable key={key} accessibilityRole="button" onPress={() => nav.open(to)}>
      <Card style={{ gap: 4 }}>
        <Text style={styles.bold}>{title}</Text>
        <Text style={styles.muted}>{formatINR(price)}</Text>
        <Text style={[styles.bold, { color: colors.greenDark }]}>{next}</Text>
      </Card>
    </Pressable>
  );

  return (
    <Screen onRefresh={load}>
      <Wordmark />
      <View>
        <Text style={styles.title}>{dealer.trade_name ?? dealer.legal_name}</Text>
        <Text style={[styles.bold, { color: dealer.status === 'rejected' || dealer.status === 'suspended' ? colors.red : colors.greenDark }]}>{t.home.status[dealer.status] ?? dealer.status}</Text>
      </View>
      {problem}
      {active && dealer.status !== 'active' && <Banner>{t.home.trial(hoursLeft(dealer.onboarding?.trial_ends_at, now))}</Banner>}
      {/* Wait for the lists before choosing, so the card does not change under the dealer's thumb. */}
      {activity ? <NextStepCard step={step} reason={dealer.status_reason} now={now} /> : <Loading />}
      <PhoneAlerts onlyToAsk />

      {active && (
        <>
          <Card style={{ gap: 14 }}>
            <Line label={n.deposit} value={formatINR(dealer.deposit_held_paise)} note={n.of(formatINR(dealer.deposit_required_paise))} strong />
            <Line label={n.canBuy} value={data.wallet ? formatINR(data.wallet.available_paise) : '—'} note={data.wallet ? n.ofLimit(formatINR(data.wallet.buying_limit_paise)) : undefined} strong />
            <Line label={n.due} value={formatINR(dealer.commission_due_paise)} strong />
            <Line label={n.strikes} value={String(dealer.strikes)} note={n.strikesStop(AUCTION_POLICY.maxStrikes)} strong />
          </Card>
          <View style={{ flexDirection: 'row', gap: 10 }}>
            <Shortcut top={String(data.live.length)} label={t.home.live} to={{ screen: 'auctions', tab: 'live' }} />
            <Shortcut top={String(data.upcoming)} label={t.home.upcoming} to={{ screen: 'auctions', tab: 'upcoming' }} />
            <Shortcut top="★" label={t.home.wanted} to={{ screen: 'alerts' }} />
          </View>
        </>
      )}

      {(data.purchases.length > 0 || confirmed.length > 0) && <Text style={styles.h2}>{t.home.cars}</Text>}
      {confirmed.map((a) => car(a.id, a.title, a.award!.amount_paise, t.auction.won.confirmed, { screen: 'auction', id: a.id }))}
      {data.purchases.map((p) => car(p.id, p.title, p.price_paise, t.home.carNext[p.status] ?? p.status, { screen: 'won', id: p.result_id }))}

      {data.live.length > 0 && (
        <>
          <Text style={styles.h2}>{t.home.liveCars}</Text>
          {data.live.slice(0, 4).map((a) => (
            <AuctionCard key={a.id} a={a} now={now} />
          ))}
          <Button label={t.home.seeAll} variant="secondary" onPress={() => nav.open({ screen: 'auctions', tab: 'live' })} />
        </>
      )}

      {data.invoices.length > 0 && (
        <>
          <Text style={styles.h2}>{t.home.invoices}</Text>
          {due.length === 0 && <Text style={styles.text}>{t.home.nothingToPay}</Text>}
          {due.map((i) => (
            <InvoiceCard key={i.id} invoice={i} />
          ))}
          {paid.length > 0 && <TextLink label={showPaid ? t.home.hidePaid : t.home.showPaid(paid.length)} onPress={() => setShowPaid(!showPaid)} />}
          {showPaid && paid.map((i) => <InvoiceCard key={i.id} invoice={i} />)}
        </>
      )}
      <RcTransfers />
      <Manager kam={data.wallet?.kam} />
      <CallLink />
    </Screen>
  );
}

function Shortcut({ top, label, to }: { top: string; label: string; to: Route }) {
  const nav = useNav();
  return (
    <Pressable accessibilityRole="button" onPress={() => nav.open(to)} style={{ flex: 1, minHeight: 84, borderRadius: 16, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.white, alignItems: 'center', justifyContent: 'center', padding: 6 }}>
      <Text style={{ fontSize: 24, fontWeight: '800', color: colors.greenDark }}>{top}</Text>
      <Text style={{ fontSize: 14, textAlign: 'center', color: colors.ink }}>{label}</Text>
    </Pressable>
  );
}

/** The one thing to do now, with one large button. */
function NextStepCard({ step, reason, now }: { step: NextStep; reason: string | null; now: number }) {
  const { t } = useLang();
  const nav = useNav();
  const h = t.home;
  let view: { tone: Tone; title: string; body?: string; deadline?: string; go?: { label: string; to: Route } };
  switch (step.kind) {
    case 'confirm':
    case 'check':
    case 'pay':
      view = { tone: 'urgent', title: h[step.kind].title, body: `${step.purchase.title}, ${formatINR(step.purchase.price_paise)}`, deadline: step.deadline, go: { label: h[step.kind].button, to: { screen: 'won', id: step.purchase.result_id } } };
      break;
    case 'confirm_win':
      view = { tone: 'urgent', title: h.confirm.title, body: `${step.auction.title}, ${formatINR(step.auction.award!.amount_paise)}`, deadline: step.deadline, go: { label: h.confirm.button, to: { screen: 'auction', id: step.auction.id } } };
      break;
    case 'offer':
      view = { tone: 'urgent', title: h.offer.title, body: `${step.auction.title}, ${formatINR(step.auction.counter_offer!.counter_paise)}`, deadline: step.auction.counter_offer!.deadline, go: { label: h.offer.button, to: { screen: 'auction', id: step.auction.id } } };
      break;
    case 'onboarding':
      view = { tone: 'go', title: h.apply.title, body: h.apply.body, go: { label: h.apply.button, to: { screen: 'onboarding' } } };
      break;
    case 'applied':
      view = { tone: 'go', title: h.applied.title, body: h.applied.body };
      break;
    case 'rejected':
    case 'suspended':
      view = { tone: 'stop', title: h[step.kind].title, body: [reason ? h[step.kind].reason(reason) : null, h[step.kind].body].filter(Boolean).join(' ') };
      break;
    case 'overdue':
      view = { tone: 'stop', title: h.overdue.title, body: h.overdue.body, go: { label: h.overdue.button, to: { screen: 'invoice', id: step.invoice.id } } };
      break;
    case 'deposit':
      view = { tone: 'urgent', title: h.deposit.title(formatINR(step.required)), body: h.deposit.body, go: { label: h.deposit.button, to: { screen: 'money' } } };
      break;
    case 'waiting':
      view = { tone: 'go', title: h.waiting.title, body: h.waiting.body(step.auction.title), go: { label: h.waiting.button, to: { screen: 'auction', id: step.auction.id } } };
      break;
    case 'ready':
      view = { tone: 'go', title: h.ready.title, body: step.live > 0 ? h.ready.live(step.live) : h.ready.none, go: { label: h.ready.button, to: { screen: 'auctions', tab: 'live' } } };
  }
  return (
    <Card tone={view.tone}>
      <Text style={styles.muted}>{h.next}</Text>
      <Text style={[styles.title, { fontSize: 21 }]}>{view.title}</Text>
      {view.body && <Text style={styles.text}>{view.body}</Text>}
      {view.deadline && <Text style={[styles.bold, { color: colors.amber }]}>⏱ {h.timeLeft(countdown(view.deadline, now, t).text)}</Text>}
      {view.go && <Button label={view.go.label} variant={view.tone === 'stop' ? 'danger' : view.tone === 'urgent' ? 'dark' : 'primary'} onPress={() => nav.open(view.go!.to)} />}
    </Card>
  );
}
