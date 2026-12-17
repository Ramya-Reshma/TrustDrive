import type { DealerAuctionEvent, DealerAuctionView, DealerVehicleInfoView } from '@trust-drive/contracts';
import { AUCTION_POLICY, formatINR, incrementFor } from '@trust-drive/domain';
import { needsConfirm, quickBids } from '@trust-drive/partners-kit/bids';
import { carFacts } from '@trust-drive/partners-kit/car';
import { dateTime } from '@trust-drive/partners-kit/format';
import { withAnswer, withBid, withMoreTime } from '@trust-drive/partners-kit/live-price';
import { phaseOf, plateOf } from '@trust-drive/partners-kit/plate';
import { randomUUID } from 'expo-crypto';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Pressable, RefreshControl, ScrollView, Text, useWindowDimensions, Vibration, View } from 'react-native';
import { api } from '../shared/api';
import { useNow } from '../shared/bits';
import { useLang } from '../shared/i18n';
import { useNav } from '../shared/nav';
import { Banner, Button, colors, Loading, Screen, styles } from '../shared/ui';
import { BidBar, Choice, GoButton, LATE_MS, TimeLeft, TimeNote } from './BidBar';
import { BidWindows, type BidWindow } from './BidWindows';
import { useAuctionStream } from './live';
import { Photos } from './Photos';
import { Plate } from './Plate';
import { Papers, Report } from './Report';
import { BackSign } from './signs';

/** A tap this soon after the price or the standing changed was meant for what was on the screen before. */
const SETTLE_MS = 700;
/** After this long without live messages, the page says so. */
const QUIET_MS = 5_000;
/** How long a short message such as "Your bid is placed" stays. */
const NOTICE_MS = 6_000;

type Notice = 'placed' | 'autoSaved' | 'autoStopped' | 'extended';

const figuresOf = (v: DealerAuctionView) => `${v.current_bid_paise}/${v.min_next_bid_paise}/${v.my_status}`;

/** One car: its photos, the price on its number plate as it changes, the buttons to bid, and what we know about the car. */
export function Auction({ id }: { id: string }) {
  const { t, lang, error } = useLang();
  const nav = useNav();
  const now = useNow();
  const screen = useWindowDimensions();
  const [a, setA] = useState<DealerAuctionView | null>(null);
  const [unread, setUnread] = useState<unknown>(null); // why the car could not be read
  const [info, setInfo] = useState<DealerVehicleInfoView | null>(null);
  const [panel, setPanel] = useState<BidWindow | null>(null);
  const [amount, setAmount] = useState(0);
  const [failed, setFailed] = useState<unknown>(null);
  const [beaten, setBeaten] = useState<string | null>(null); // the figures right after a bid that was already beaten
  const [notice, setNotice] = useState<Notice | null>(null);
  const [busy, setBusy] = useState<'bid' | 'other' | null>(null);
  const [held, setHeld] = useState(false);
  const [quiet, setQuiet] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [scrolled, setScrolled] = useState(false); // the photo has gone off the top
  const sending = useRef(false);
  const heldUntil = useRef(0);

  const load = useCallback(async () => {
    try {
      const next = (await api<{ data: DealerAuctionView }>(`/dealer/auctions/${id}`)).data;
      setA((cur) => withAnswer(cur, next));
      setUnread(null);
    } catch (e) {
      setUnread(e);
    }
  }, [id]);
  useEffect(() => {
    void load();
    api<{ data: DealerVehicleInfoView }>(`/dealer/auctions/${id}/vehicle`)
      .then((r) => setInfo(r.data))
      .catch(() => undefined);
  }, [id, load]);

  const { live, skewMs } = useAuctionStream<DealerAuctionEvent>(
    `/dealer/auctions/stream?ids=${id}`,
    (e) => {
      if (e.type === 'bid_placed') {
        setA((cur) => (cur ? withBid(cur, e) : cur));
        if (e.my_status === 'outbid') setNotice(null);
      } else if (e.type === 'extended') {
        setA((cur) => (cur ? withMoreTime(cur, e) : cur));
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
  const at = now + (live ? skewMs : readSkew);
  const phase = a ? phaseOf(a, at) : null;
  // For a secret bid the server knows who is ahead, but the page does not act on it before the end.
  const winning = !!a && a.format === 'live' && a.my_status === 'winning';

  useEffect(() => {
    setQuiet(false);
    if (live) return;
    const timer = setTimeout(() => setQuiet(true), QUIET_MS);
    return () => clearTimeout(timer);
  }, [live]);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), NOTICE_MS);
    return () => clearTimeout(timer);
  }, [notice]);

  // When the price, the next bid or the dealer's standing changes, the bid buttons rest for a moment.
  const figures = a ? figuresOf(a) : null;
  const seen = useRef<string | null>(null);
  useEffect(() => {
    if (figures === null) return;
    const first = seen.current === null;
    seen.current = figures;
    if (first) return;
    heldUntil.current = Date.now() + SETTLE_MS;
    setHeld(true);
    const timer = setTimeout(() => setHeld(false), SETTLE_MS);
    return () => clearTimeout(timer);
  }, [figures]);

  // Somebody went past this dealer: the phone shakes once.
  const stood = useRef<string | null>(null);
  useEffect(() => {
    if (!a) return;
    const before = stood.current;
    stood.current = a.my_status;
    if (a.format !== 'live' || before !== 'winning' || a.my_status !== 'outbid') return;
    Vibration.vibrate(250);
    if (a.my_max_paise) void load(); // the auto-bid is used up: read what is left of it
  }, [a, load]);

  // A window has nothing to offer once bidding has ended, or, for a bid, while this dealer is ahead.
  useEffect(() => {
    setPanel((cur) => (cur && (phase !== 'open' || (winning && cur !== 'auto')) ? null : cur));
  }, [phase, winning]);

  const s = t.auction;
  if (!a)
    return (
      <Screen onBack={nav.back}>
        {unread === null ? (
          <Loading />
        ) : (
          <>
            <Banner tone="error">{error(unread)}</Banner>
            <Button label={t.app.retry} variant="secondary" onPress={() => void load()} />
          </>
        )}
      </Screen>
    );

  const face = plateOf(a, at);
  const secret = a.format === 'sealed';
  const ready = !busy && !held;

  /** Sends one thing to the server. A second tap while it is on its way does nothing. */
  const once = async (kind: 'bid' | 'other', job: () => Promise<void>) => {
    if (sending.current) return;
    sending.current = true;
    setBusy(kind);
    setFailed(null);
    setNotice(null);
    setBeaten(null);
    try {
      await job();
    } catch (e) {
      setFailed(e);
      void load();
    } finally {
      sending.current = false;
      setBusy(null);
    }
  };

  /** A bid or an auto-bid. The answer is the car as it is now, so the dealer sees at once where they stand. */
  const offer = (path: string, init: { method: string; json?: unknown }, done: Notice) =>
    void once('bid', async () => {
      const next = (await api<{ data: DealerAuctionView }>(path, { ...init, idempotencyKey: randomUUID() })).data;
      setA((cur) => withAnswer(cur, next));
      setPanel(null);
      // Another dealer's auto-bid can answer at once. For a secret bid, who is ahead stays secret.
      if (!secret && done !== 'autoStopped' && next.my_status === 'outbid') setBeaten(figuresOf(next));
      else setNotice(done);
    });

  /** Everything else a dealer can press: do it, then read the car again. */
  const act = (path: string, method = 'POST') =>
    void once('other', async () => {
      await api(path, { method });
      await load();
    });

  const bid = (paise: number, sure: boolean) => {
    if (Date.now() < heldUntil.current) return; // the price changed under the finger
    if (!sure && needsConfirm(paise, a.current_bid_paise, a.min_next_bid_paise)) {
      setFailed(null);
      setAmount(paise);
      setPanel('sure');
    } else offer(`/dealer/auctions/${id}/bids`, { method: 'POST', json: { amount_paise: paise } }, 'placed');
  };
  const autoBid = (highest: number) => {
    if (Date.now() < heldUntil.current) return;
    offer(`/dealer/auctions/${id}/proxy`, { method: 'PUT', json: { max_paise: highest } }, 'autoSaved');
  };

  const choose = (what: 'amount' | 'auto') => {
    setFailed(null);
    // An auto-bid starts from the dealer's own limit, or from ten steps above the next bid.
    setAmount(what === 'auto' ? (a.my_max_paise ?? a.min_next_bid_paise + 10 * incrementFor(a.min_next_bid_paise)) : a.min_next_bid_paise);
    setPanel(what);
  };

  /** The one line under the plate: the most useful thing to know right now. */
  const underPlate = (): string | null => {
    if (a.award) return s.won.fee(formatINR(a.award.buyer_premium_paise));
    if (phase === 'over') return face.says === 'waiting' ? s.waitingNote : s.biddingClosed;
    if (quiet) return s.reconnecting;
    if (beaten === figures) return s.beaten;
    if (notice) return { placed: s.placed, autoSaved: s.auto.saved, autoStopped: s.auto.stopped, extended: s.extendedNow }[notice];
    if (secret) return s.sealed.note;
    if (phase === 'upcoming') return null;
    if (Date.parse(a.end_at) - at <= LATE_MS && a.extension_count < AUCTION_POLICY.live.maxExtensions) return s.lateBid(AUCTION_POLICY.live.extensionSeconds / 60);
    return a.bid_count ? s.bids(a.bid_count, a.bidder_count ?? 0) : s.nobody;
  };

  const words = { fontSize: 16, lineHeight: 23, textAlign: 'center', color: colors.ink } as const;
  const small = { fontSize: 15, lineHeight: 21, textAlign: 'center', color: colors.muted } as const;

  /** The bar at the bottom: what this dealer can do now. Nothing to do means no bar. */
  const foot = (): { clock?: ReactNode; actions: ReactNode } | null => {
    const award = a.award;
    if (award)
      return {
        clock: !award.confirmed && <TimeNote text={s.won.confirmBy(dateTime(award.confirm_deadline, t))} />,
        actions: (
          <>
            {!award.confirmed && <Text style={small}>{t.won.confirm.body(formatINR(AUCTION_POLICY.defaultPenaltyPaise))}</Text>}
            {award.tracked ? (
              <GoButton label={award.confirmed ? s.won.track : s.won.confirm} onPress={() => nav.open({ screen: 'won', id: award.result_id })} />
            ) : award.confirmed ? (
              <>
                <Text style={words}>{s.won.confirmed}</Text>
                <Text style={[words, { fontWeight: '700' }]}>{award.pickup}</Text>
              </>
            ) : (
              <GoButton label={s.won.confirmHere} disabled={!!busy} onPress={() => act(`/dealer/auctions/${id}/confirm`)} />
            )}
          </>
        ),
      };
    const asked = a.counter_offer;
    if (asked)
      return {
        actions: (
          <>
            <Text style={words}>{s.offer.body(dateTime(asked.deadline, t))}</Text>
            <GoButton label={s.offer.accept} disabled={!!busy} onPress={() => act(`/dealer/counter-offers/${id}/accept`)} />
            <Choice label={s.offer.decline} disabled={!!busy} onPress={() => act(`/dealer/counter-offers/${id}/decline`)} style={{ flex: 0 }} />
          </>
        ),
      };
    if (phase === 'upcoming')
      return {
        clock: <TimeNote text={s.opens(dateTime(a.start_at, t))} />,
        actions: (
          <>
            <Text style={small}>{a.watching ? s.savedHint : s.saveHint}</Text>
            {!a.watching && <GoButton label={s.save} disabled={!!busy} onPress={() => act(`/dealer/auctions/${id}/watch`)} />}
          </>
        ),
      };
    if (phase !== 'open') return null;
    const clock = <TimeLeft endAt={a.end_at} now={at} />;
    if (secret) return { clock, actions: <GoButton label={a.my_bid_paise ? s.raise : s.place} disabled={!ready} onPress={() => choose('amount')} /> };
    // The server refuses a bid from whoever is highest, so no bid button is offered then.
    if (winning) return { clock, actions: <Text style={words}>{s.winningNote}</Text> };
    const [one, two, five] = quickBids(a.current_bid_paise, a.min_next_bid_paise);
    return {
      clock,
      actions: (
        <>
          <View style={{ flexDirection: 'row', gap: 8 }}>
            {[two!, five!].map((q) => (
              <Choice key={q.add} label={formatINR(q.paise)} says={s.bidNow(formatINR(q.paise))} disabled={!ready} onPress={() => bid(q.paise, false)} />
            ))}
            <Choice label={s.other} disabled={!!busy} onPress={() => choose('amount')} style={{ flexGrow: 1.15 }} />
          </View>
          <GoButton label={busy === 'bid' ? s.placing : s.bidNow(formatINR(one!.paise))} disabled={!ready} onPress={() => bid(one!.paise, false)} />
        </>
      ),
    };
  };

  const line = underPlate();
  const bar = foot();
  const problem = failed !== null && <Banner tone="error">{error(failed)}</Banner>;
  const photoHeight = Math.min(240, Math.max(130, Math.round(screen.height * 0.3 - 56)));
  const round = { position: 'absolute', top: 10, width: 46, height: 46, borderRadius: 23, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: colors.line, backgroundColor: colors.white } as const;

  return (
    <View style={{ flex: 1, backgroundColor: colors.white }}>
      <View style={{ flex: 1 }}>
        <ScrollView
          contentContainerStyle={{ paddingBottom: 16 }}
          scrollEventThrottle={32}
          onScroll={(e) => setScrolled(e.nativeEvent.contentOffset.y > photoHeight - 30)}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => {
                setRefreshing(true);
                void load().finally(() => setRefreshing(false));
              }}
            />
          }
        >
          <View>
            <Photos photos={a.photos} height={photoHeight} />
            {a.report && (
              <Text style={{ position: 'absolute', right: 12, bottom: 12, backgroundColor: colors.greenDark, color: colors.white, fontSize: 14, fontWeight: '700', borderRadius: 8, overflow: 'hidden', paddingHorizontal: 9, paddingVertical: 5 }}>
                {s.outOfTen(a.report.overall_score.toFixed(1))}
              </Text>
            )}
          </View>
          <View style={{ padding: 16, paddingVertical: 12 }}>
            <Text style={{ fontSize: 20, fontWeight: '800', color: colors.ink }}>{a.title}</Text>
            <Text style={{ fontSize: lang === 'ta' ? 14 : 15, color: colors.muted }}>{carFacts(a, t)}</Text>
          </View>
          <View style={{ paddingHorizontal: 16 }}>
            <Plate face={face} />
          </View>
          <Text accessibilityLiveRegion="polite" style={[small, { paddingHorizontal: 16, paddingTop: 8, paddingBottom: 12 }]}>
            {line}
          </Text>
          {!bar && <View style={{ paddingHorizontal: 16 }}>{problem}</View>}
          {!secret && !a.award && !a.counter_offer && phase === 'open' && (
            <Pressable accessibilityRole="button" onPress={() => choose('auto')} style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingVertical: 12, borderTopWidth: 1, borderColor: colors.line, backgroundColor: pressed ? colors.canvas : colors.white })}>
              <View style={{ flex: 1 }}>
                <Text style={styles.bold}>{a.my_max_paise ? s.auto.on : s.auto.title}</Text>
                <Text style={styles.muted}>{a.my_max_paise ? s.auto.yourMax(formatINR(a.my_max_paise)) : s.auto.notSet}</Text>
              </View>
              <Text style={{ fontSize: 16, fontWeight: '700', color: colors.greenDark }}>{a.my_max_paise ? s.auto.change : s.auto.setUp}</Text>
            </Pressable>
          )}
          {a.report && <Report report={a.report} info={info} />}
          {info && <Papers info={info} />}
          <Text style={[styles.muted, { paddingHorizontal: 16, paddingTop: 12 }]}>{a.auction_number}</Text>
        </ScrollView>

        {/* Back and save stay in place: not every phone has a back button. Past the photo they get a bar to sit on. */}
        {scrolled && (
          <View style={{ position: 'absolute', left: 0, right: 0, top: 0, height: 67, justifyContent: 'center', paddingHorizontal: 68, backgroundColor: colors.white, borderBottomWidth: 1, borderBottomColor: colors.line }}>
            <Text numberOfLines={1} style={{ fontSize: 17, fontWeight: '700', textAlign: 'center', color: colors.ink }}>
              {a.title}
            </Text>
          </View>
        )}
        <Pressable accessibilityRole="button" accessibilityLabel={t.common.back} onPress={nav.back} style={[round, { left: 12 }]}>
          <BackSign colour={colors.ink} />
        </Pressable>
        <Pressable accessibilityRole="button" accessibilityLabel={a.watching ? s.saved : s.save} accessibilityState={{ selected: !!a.watching }} disabled={!!busy} onPress={() => act(`/dealer/auctions/${id}/watch`, a.watching ? 'DELETE' : 'POST')} style={[round, { right: 12 }]}>
          <Text style={{ fontSize: 25, lineHeight: 30, color: a.watching ? colors.greenDark : colors.ink }}>{a.watching ? '★' : '☆'}</Text>
        </Pressable>
      </View>

      {bar && (
        <BidBar>
          {bar.clock}
          {panel === null && problem}
          {bar.actions}
        </BidBar>
      )}
      <BidWindows
        a={a}
        open={panel}
        onClose={() => {
          setPanel(null);
          setFailed(null);
        }}
        amount={amount}
        onAmount={setAmount}
        busy={!!busy}
        ready={ready}
        problem={problem}
        onBid={bid}
        onAuto={autoBid}
        onStopAuto={() => offer(`/dealer/auctions/${id}/proxy`, { method: 'DELETE' }, 'autoStopped')}
      />
    </View>
  );
}
