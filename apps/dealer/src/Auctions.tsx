import { randomUUID } from 'expo-crypto';
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Image, Pressable, RefreshControl, ScrollView, Text, TextInput, View } from 'react-native';
import { api, errorText } from './api';
import type { AuctionView } from './types';
import { Banner, Button, Card, Chip, colors, rupees, styles } from './ui';

function left(endAt: string, now: number) {
  const ms = new Date(endAt).getTime() - now;
  if (ms <= 0) return 'Ended';
  const m = Math.floor(ms / 60_000);
  return m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m left` : `${m}m ${Math.floor((ms % 60_000) / 1000)}s left`;
}

/** Live and upcoming auctions the dealer is invited to, the car page and bidding. */
export function Auctions({ banner }: { banner?: string | null }) {
  const [tab, setTab] = useState<'live' | 'upcoming'>('live');
  const [list, setList] = useState<AuctionView[] | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now());

  const load = useCallback(async () => {
    try {
      setList((await api<{ data: AuctionView[] }>(`/dealer/auctions?tab=${tab}`)).data);
      setError(null);
    } catch (e) {
      setError(errorText(e));
    }
  }, [tab]);
  useEffect(() => {
    setList(null);
    void load();
    const poll = setInterval(() => void load(), 10_000);
    const clock = setInterval(() => setNow(Date.now()), 1000);
    return () => {
      clearInterval(poll);
      clearInterval(clock);
    };
  }, [load]);

  if (open) return <AuctionDetail id={open} onBack={() => (setOpen(null), void load())} />;
  return (
    <ScrollView contentContainerStyle={styles.content} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={async () => (setRefreshing(true), await load(), setRefreshing(false))} />}>
      {banner && <Banner>{banner}</Banner>}
      <View style={styles.row}>
        <Chip label="Live" selected={tab === 'live'} onPress={() => setTab('live')} />
        <Chip label="Upcoming" selected={tab === 'upcoming'} onPress={() => setTab('upcoming')} />
      </View>
      {error && <Banner tone="error">{error}</Banner>}
      {!list ? (
        <ActivityIndicator color={colors.green} />
      ) : !list.length ? (
        <Text style={styles.muted}>{tab === 'live' ? 'No live auctions for you right now. Pull down to refresh.' : 'No upcoming auctions yet.'}</Text>
      ) : (
        list.map((a) => (
          <Pressable key={a.id} accessibilityRole="button" onPress={() => setOpen(a.id)}>
            <Card style={{ padding: 0, overflow: 'hidden' }}>
              {a.photos[0] && <Image source={{ uri: a.photos[0].url }} style={{ width: '100%', height: 170 }} resizeMode="cover" />}
              <View style={{ padding: 12, gap: 4 }}>
                <Text style={styles.h2}>{a.title}</Text>
                <Text style={styles.muted}>{[a.year, a.km != null ? `${a.km.toLocaleString('en-IN')} km` : null, a.fuel, a.transmission, a.city].filter(Boolean).join(' · ')}</Text>
                <View style={[styles.row, { justifyContent: 'space-between' }]}>
                  <Text style={{ fontSize: 18, fontWeight: '800' }}>{rupees(a.current_bid_paise ?? a.start_price_paise)}</Text>
                  <Text style={{ color: a.status === 'live' ? colors.red : colors.muted, fontWeight: '700' }}>{a.status === 'live' ? left(a.end_at, now) : 'Starts soon'}</Text>
                </View>
                {a.my_status !== 'not_bidding' && <Text style={{ color: a.my_status === 'winning' ? colors.green : colors.amber, fontWeight: '700' }}>{a.my_status === 'winning' ? 'You are winning' : 'You are outbid'}</Text>}
              </View>
            </Card>
          </Pressable>
        ))
      )}
    </ScrollView>
  );
}

function AuctionDetail({ id, onBack }: { id: string; onBack: () => void }) {
  const [a, setA] = useState<AuctionView | null>(null);
  const [amount, setAmount] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: 'info' | 'error'; text: string } | null>(null);
  const [now, setNow] = useState(Date.now());

  const load = useCallback(async () => {
    const v = (await api<{ data: AuctionView }>(`/dealer/auctions/${id}`)).data;
    setA(v);
    return v;
  }, [id]);
  useEffect(() => {
    void load().then((v) => setAmount(String(Math.round(v.min_next_bid_paise / 100))));
    const poll = setInterval(() => void load(), 5000);
    const clock = setInterval(() => setNow(Date.now()), 1000);
    return () => {
      clearInterval(poll);
      clearInterval(clock);
    };
  }, [load]);

  async function bid() {
    if (!a) return;
    setBusy(true);
    setMsg(null);
    try {
      await api(`/dealer/auctions/${id}/bids`, { method: 'POST', json: { amount_paise: Math.round(Number(amount) * 100) }, idempotencyKey: randomUUID() });
      const v = await load();
      setAmount(String(Math.round(v.min_next_bid_paise / 100)));
      setMsg({ tone: 'info', text: v.my_status === 'winning' ? 'Bid placed. You are the highest bidder.' : 'Bid placed.' });
    } catch (e) {
      setMsg({ tone: 'error', text: errorText(e) });
    } finally {
      setBusy(false);
    }
  }

  if (!a) return <ActivityIndicator color={colors.green} style={{ marginTop: 40 }} />;
  return (
    <ScrollView contentContainerStyle={styles.content}>
      <Pressable accessibilityRole="button" onPress={onBack}>
        <Text style={{ color: colors.greenDark, fontWeight: '700' }}>‹ All auctions</Text>
      </Pressable>
      <ScrollView horizontal pagingEnabled showsHorizontalScrollIndicator={false} style={{ borderRadius: 16 }}>
        {a.photos.map((p) => (
          <View key={p.url} style={{ width: 340, marginRight: 8 }}>
            <Image source={{ uri: p.url }} style={{ width: 340, height: 220, borderRadius: 16 }} resizeMode="cover" />
            {p.label && <Text style={[styles.muted, { marginTop: 4 }]}>{p.label}</Text>}
          </View>
        ))}
      </ScrollView>
      <Text style={styles.title}>{a.title}</Text>
      <Text style={styles.muted}>{[a.auction_number, a.year, a.km != null ? `${a.km.toLocaleString('en-IN')} km` : null, a.fuel, a.transmission, a.city].filter(Boolean).join(' · ')}</Text>
      <Card>
        <View style={[styles.row, { justifyContent: 'space-between' }]}>
          <View>
            <Text style={styles.muted}>{a.current_bid_paise ? 'Current bid' : 'Starting price'}</Text>
            <Text style={{ fontSize: 26, fontWeight: '800' }}>{rupees(a.current_bid_paise ?? a.start_price_paise)}</Text>
            {a.bid_count != null && <Text style={styles.muted}>{a.bid_count} bids</Text>}
          </View>
          <Text style={{ color: a.status === 'live' ? colors.red : colors.muted, fontWeight: '800' }}>{a.status === 'live' ? left(a.end_at, now) : a.status}</Text>
        </View>
        {a.my_status !== 'not_bidding' && <Text style={{ color: a.my_status === 'winning' ? colors.green : colors.amber, fontWeight: '700' }}>{a.my_status === 'winning' ? `You are winning at ${rupees(a.my_bid_paise ?? 0)}` : `You are outbid (your bid ${rupees(a.my_bid_paise ?? 0)})`}</Text>}
        {a.status === 'live' && (
          <>
            <Text style={styles.label}>Your bid (₹), minimum {rupees(a.min_next_bid_paise)}</Text>
            <TextInput style={styles.input} value={amount} onChangeText={(v) => setAmount(v.replace(/\D/g, ''))} keyboardType="number-pad" />
            {msg && <Banner tone={msg.tone}>{msg.text}</Banner>}
            <Button label={busy ? 'Placing bid…' : `Bid ${amount ? rupees(Number(amount) * 100) : ''}`} disabled={busy || !amount} onPress={() => void bid()} />
          </>
        )}
      </Card>
      {a.report && (
        <Card>
          <Text style={styles.h2}>Inspection report · {a.report.overall_score.toFixed(1)}/10</Text>
          {a.report.sections.map((s) => (
            <View key={s.code} style={[styles.row, { justifyContent: 'space-between' }]}>
              <Text>{s.label}</Text>
              <Text style={{ fontWeight: '700' }}>{s.score.toFixed(1)}</Text>
            </View>
          ))}
          {a.report.red_flags.map((f) => (
            <Text key={f} style={{ color: colors.red }}>
              ⚠ {f}
            </Text>
          ))}
        </Card>
      )}
    </ScrollView>
  );
}
