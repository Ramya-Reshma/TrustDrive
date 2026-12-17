import type { DealerAuctionEvent, DealerAuctionView, DealerVehicleInfoView } from '@trust-drive/contracts';
import { AUCTION_POLICY, formatINR } from '@trust-drive/domain';
import { needsConfirm, quickBids } from '@trust-drive/partners-kit/bids';
import { carFacts } from '@trust-drive/partners-kit/car';
import { countdown, dateTime } from '@trust-drive/partners-kit/format';
import { standing } from '@trust-drive/partners-kit/standing';
import { randomUUID } from 'expo-crypto';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Image, Pressable, ScrollView, Text, View } from 'react-native';
import { api, reachable } from '../shared/api';
import { STANDING_LOOK } from './AuctionCard';
import { digits, useNow } from '../shared/bits';
import { useLang } from '../shared/i18n';
import { useAuctionStream } from './live';
import { useNav } from '../shared/nav';
import { Papers, Report } from './Report';
import { Banner, Button, Card, colors, Field, Input, Line, Loading, Screen, styles } from '../shared/ui';

type Notice = 'placed' | 'autoSaved' | 'autoStopped' | 'extended';

/** One car: photos, the price as it changes, every way to bid, and what we know about the car. */
export function Auction({ id }: { id: string }) {
  const { t, error } = useLang();
  const nav = useNav();
  const now = useNow();
  const [a, setA] = useState<DealerAuctionView | null>(null);
  const [unread, setUnread] = useState<unknown>(null); // why the car could not be read; once it shows, the last line says so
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
      setA((await api<{ data: DealerAuctionView }>(path, { ...init, idempotencyKey: randomUUID() })).data);
      setNotice(done);
      return true;
    } catch (e) {
      setFailed(e);
      void load();
      return false;
    } finally {
      setBusy(false);
      setPending(null);
    }
  }
  const bid = (paise: number) => send(`/dealer/auctions/${id}/bids`, { method: 'POST', json: { amount_paise: paise } }, 'placed').then((ok) => ok && setAmount(''));
  const ask = (paise: number) => (needsConfirm(paise, a.current_bid_paise, a.min_next_bid_paise) ? setPending(paise) : void bid(paise));
  async function act(path: string, method = 'POST') {
    setBusy(true);
    setFailed(null);
    try {
      await api(path, { method });
    } catch (e) {
      setFailed(e);
    } finally {
      await load();
      setBusy(false);
    }
  }

  const problem = failed !== null && <Banner tone="error">{error(failed)}</Banner>;
  const messages = (
    <>
      {pending !== null && (
        <Card tone="urgent">
          <Text style={styles.bold}>{s.sure(formatINR(pending))}</Text>
          <Button label={s.yes(formatINR(pending))} disabled={busy} onPress={() => void bid(pending)} />
          <Button label={s.cancel} variant="secondary" onPress={() => setPending(null)} />
        </Card>
      )}
      {notice && <Banner>{notice === 'placed' ? s.placed : notice === 'autoSaved' ? s.auto.saved : notice === 'autoStopped' ? s.auto.stopped : s.extendedNow}</Banner>}
      {problem}
    </>
  );
  const clock = (
    <Text style={{ fontSize: 18, fontWeight: '700', color: open && time.urgent ? colors.red : open ? colors.greenDark : colors.muted }}>⏱ {open ? s.endsIn(time.text) : upcoming ? s.opens(dateTime(a.start_at, t)) : s.biddingClosed}</Text>
  );
  const place = line && (
    <View style={{ borderRadius: 12, padding: 10, backgroundColor: STANDING_LOOK[line].bg }}>
      <Text style={{ fontSize: 16, fontWeight: '700', color: STANDING_LOOK[line].fg }}>{s.standing[line]}</Text>
      {open && line === 'winning' && <Text style={{ fontSize: 14, color: STANDING_LOOK[line].fg }}>{s.winningNote}</Text>}
    </View>
  );
  const typed = (label: string, hint: string, button: string) => (
    <>
      <Field label={label} hint={hint}>
        <Input keyboardType="number-pad" value={amount} placeholder={String(a.min_next_bid_paise / 100)} onChangeText={(v) => setAmount(digits(v))} />
      </Field>
      <Button label={busy ? s.placing : button} disabled={busy || tooLow} onPress={() => ask(Number(amount) * 100)} />
    </>
  );
  const leastAuto = a.my_status === 'winning' && a.current_bid_paise ? a.current_bid_paise + 1000_00 : a.min_next_bid_paise;

  return (
    <Screen onRefresh={load} onBack={nav.back}>
      {a.photos[photo] && <Image accessibilityLabel={a.photos[photo].label ?? t.common.photo(photo + 1)} source={{ uri: reachable(a.photos[photo].url) }} style={{ width: '100%', aspectRatio: 4 / 3, borderRadius: 16, backgroundColor: colors.line }} resizeMode="cover" />}
      {a.photos.length > 1 && (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
          {a.photos.map((p, i) => (
            <Pressable key={i} accessibilityRole="button" accessibilityState={{ selected: i === photo }} accessibilityLabel={p.label ?? t.common.photo(i + 1)} onPress={() => setPhoto(i)}>
              <Image source={{ uri: reachable(p.url) }} style={{ width: 84, height: 60, borderRadius: 10, borderWidth: 3, borderColor: i === photo ? colors.green : 'transparent' }} />
            </Pressable>
          ))}
        </ScrollView>
      )}

      <View style={{ gap: 4 }}>
        <Text style={styles.title}>{a.title}</Text>
        <Text style={styles.text}>{carFacts(a, t)}</Text>
        <Text style={[styles.bold, { color: colors.greenDark }]}>{s.mode[a.format]}</Text>
        {a.report && (
          <Text style={styles.bold}>
            {s.scoreLabel}: {s.outOfTen(a.report.overall_score.toFixed(1))}
          </Text>
        )}
        <Text style={styles.muted}>{a.auction_number}</Text>
      </View>
      <Button label={a.watching ? `★ ${s.saved}` : `☆ ${s.save}`} variant="secondary" disabled={busy} onPress={() => void act(`/dealer/auctions/${id}/watch`, a.watching ? 'DELETE' : 'POST')} />

      {a.counter_offer && (
        <Card tone="urgent">
          <Text style={styles.h2}>{s.offer.title(formatINR(a.counter_offer.counter_paise))}</Text>
          <Text style={styles.text}>{s.offer.body(dateTime(a.counter_offer.deadline, t))}</Text>
          <Button label={s.offer.accept} disabled={busy} onPress={() => void act(`/dealer/counter-offers/${id}/accept`)} />
          <Button label={s.offer.decline} variant="secondary" disabled={busy} onPress={() => void act(`/dealer/counter-offers/${id}/decline`)} />
        </Card>
      )}

      {a.award ? (
        <Card tone="go">
          <Text style={styles.h2}>✓ {s.won.title(formatINR(a.award.amount_paise))}</Text>
          <Text style={styles.text}>{s.won.fee(formatINR(a.award.buyer_premium_paise))}</Text>
          {a.award.tracked ? (
            <Button label={a.award.confirmed ? s.won.track : s.won.confirm} onPress={() => nav.open({ screen: 'won', id: a.award!.result_id })} />
          ) : a.award.confirmed ? (
            <>
              <Text style={styles.bold}>{s.won.confirmed}</Text>
              <Text style={styles.text}>{a.award.pickup}</Text>
            </>
          ) : (
            <>
              <Text style={[styles.bold, { color: colors.amber }]}>{s.won.confirmBy(dateTime(a.award.confirm_deadline, t))}</Text>
              <Text style={styles.text}>{t.won.confirm.body(formatINR(AUCTION_POLICY.defaultPenaltyPaise))}</Text>
              <Button label={s.won.confirmHere} disabled={busy} onPress={() => void act(`/dealer/auctions/${id}/confirm`)} />
            </>
          )}
          {problem}
        </Card>
      ) : a.format === 'live' ? (
        <Card style={{ gap: 12 }}>
          <View accessibilityLiveRegion="polite">
            <Text style={styles.muted}>{a.current_bid_paise === null ? s.startingPrice : s.highestBid}</Text>
            <Text style={{ fontSize: 36, fontWeight: '800', color: colors.ink }}>{formatINR(a.current_bid_paise ?? a.start_price_paise)}</Text>
            <Text style={styles.muted}>{s.bids(a.bid_count ?? 0, a.bidder_count ?? 0)}</Text>
          </View>
          {clock}
          {place}
          {/* The server refuses a bid from whoever is highest, so no bid button is offered then. */}
          {open && a.my_status !== 'winning' && (
            <>
              {quickBids(a.current_bid_paise, a.min_next_bid_paise).map((q, i) => (
                <Button key={i} label={q.add > 0 ? `${s.bidNow(formatINR(q.paise))}  (${s.moreThanNow(formatINR(q.add))})` : s.bidNow(formatINR(q.paise))} variant={i === 0 ? 'primary' : 'secondary'} disabled={busy} onPress={() => ask(q.paise)} />
              ))}
              {typed(s.ownAmount(formatINR(a.min_next_bid_paise)), s.thousands, s.place)}
            </>
          )}
          {messages}
          {open && (
            <View style={{ borderWidth: 1, borderColor: colors.line, borderRadius: 12, padding: 12, gap: 10 }}>
              <Text style={styles.bold}>{s.auto.title}</Text>
              <Text style={styles.muted}>{a.my_max_paise ? s.auto.yourMax(formatINR(a.my_max_paise)) : s.auto.notSet}</Text>
              <Button label={a.my_max_paise ? s.auto.change : s.auto.setUp} variant="secondary" onPress={() => setAutoOpen(!autoOpen)} />
              {autoOpen && (
                <>
                  {[s.auto.how1, s.auto.how2, s.auto.how3, s.auto.how4].map((x, i) => (
                    <Text key={i} style={styles.text}>
                      {i + 1}. {x}
                    </Text>
                  ))}
                  <Field label={s.auto.max} hint={s.auto.atLeast(formatINR(leastAuto))}>
                    <Input keyboardType="number-pad" value={maxInput} onChangeText={(v) => setMaxInput(digits(v))} />
                  </Field>
                  <Button label={s.auto.save} disabled={busy || !maxInput} onPress={() => void send(`/dealer/auctions/${id}/proxy`, { method: 'PUT', json: { max_paise: Number(maxInput) * 100 } }, 'autoSaved').then((ok) => ok && setAutoOpen(false))} />
                  {!!a.my_max_paise && <Button label={s.auto.stop} variant="secondary" disabled={busy} onPress={() => void send(`/dealer/auctions/${id}/proxy`, { method: 'DELETE' }, 'autoStopped')} />}
                </>
              )}
            </View>
          )}
          {running && (
            <Text style={styles.muted}>
              {live ? s.liveOn : s.reconnecting}
              {a.extension_count > 0 ? ` ${s.extended(a.extension_count)}` : ''}
            </Text>
          )}
        </Card>
      ) : (
        <Card style={{ gap: 12 }}>
          <Text style={styles.bold}>{s.sealed.note}</Text>
          {clock}
          {!(upcoming || open) && place}
          <Line label={s.sealed.yourBid} value={a.my_bid_paise ? formatINR(a.my_bid_paise) : s.sealed.none} strong />
          {open && typed(s.sealed.amount(formatINR(a.min_next_bid_paise)), s.sealed.binding(dateTime(a.decision_deadline, t)), a.my_bid_paise ? s.raise : s.place)}
          {messages}
        </Card>
      )}

      {a.report && <Report report={a.report} info={info} />}
      {info && <Papers info={info} />}
    </Screen>
  );
}
