import type { DealerAuctionView } from '@trust-drive/contracts';
import { formatINR } from '@trust-drive/domain';
import { carFacts } from '@trust-drive/partners-kit/car';
import { countdown, dateTime, placeName } from '@trust-drive/partners-kit/format';
import { standing, type Standing } from '@trust-drive/partners-kit/standing';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FlatList, Image, KeyboardAvoidingView, Modal, Pressable, RefreshControl, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { api, list, reachable } from './api';
import { digits, useNow, usePolling } from './bits';
import { useLang } from './i18n';
import { useNav } from './nav';
import { Banner, Button, Card, Chip, colors, Field, Input, Loading, Select, styles, TextLink } from './ui';

export const FEEDS = ['live', 'upcoming', 'my_bids', 'won', 'lost', 'watching'] as const;
export type Feed = (typeof FEEDS)[number];
const SORTS = ['ending_soonest', 'newest', 'price_low', 'price_high'] as const;
const FUELS = ['petrol', 'diesel', 'cng', 'electric', 'hybrid'];
const GEARS = ['manual', 'automatic'];
const BODIES = ['hatchback', 'sedan', 'suv', 'muv', 'coupe', 'convertible'];
const EMPTY = { make: '', model: '', year_from: '', year_to: '', max_km: '', min_score: '', fuel: '', transmission: '', body_type: '', city: '', price_min: '', price_max: '' };
type Filters = typeof EMPTY;
interface Named {
  slug: string;
  name: string;
}

export const STANDING_LOOK: Record<Standing, { bg: string; fg: string }> = {
  winning: { bg: colors.greenLight, fg: colors.greenDark },
  waiting: { bg: colors.greenLight, fg: colors.greenDark },
  outbid: { bg: '#fef3c7', fg: colors.amber },
  notBidding: { bg: colors.canvas, fg: colors.ink },
  notHighest: { bg: colors.canvas, fg: colors.ink },
  gone: { bg: colors.canvas, fg: colors.ink },
  notSold: { bg: colors.canvas, fg: colors.ink },
  cancelled: { bg: colors.canvas, fg: colors.ink },
};

/** The dealer's car list: six lists, filters, and cards with the time left. */
export function Auctions({ start }: { start?: Feed }) {
  const { t, error } = useLang();
  const nav = useNav();
  const now = useNow();
  const [tab, setTab] = useState<Feed>(start ?? 'live');
  const [filters, setFilters] = useState<Filters>(EMPTY);
  const [sort, setSort] = useState<(typeof SORTS)[number]>('ending_soonest');
  const [sheet, setSheet] = useState(false);
  const [cars, setCars] = useState<DealerAuctionView[] | null>(null);
  const [failed, setFailed] = useState<unknown>(null);
  const [refreshing, setRefreshing] = useState(false);

  const query = useMemo(() => [`tab=${tab}`, `sort=${sort}`, ...Object.entries(filters).flatMap(([k, v]) => (v ? [`${k}=${encodeURIComponent(v)}`] : []))].join('&'), [tab, sort, filters]);
  const asked = useRef(query);
  const load = useCallback(async () => {
    asked.current = query;
    try {
      const r = await api<{ data: DealerAuctionView[] }>(`/dealer/auctions?${query}`);
      if (asked.current !== query) return; // another list was chosen meanwhile
      setCars(r.data);
      setFailed(null);
    } catch (e) {
      if (asked.current === query) setFailed(e);
    }
  }, [query]);
  useEffect(() => setCars(null), [query]);
  usePolling(load, 15_000, nav.pages === 0);

  const active = Object.values(filters).filter(Boolean).length;
  return (
    <>
      <FlatList
        data={cars ?? []}
        keyExtractor={(c) => c.id}
        contentContainerStyle={styles.content}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => {
              setRefreshing(true);
              void load().finally(() => setRefreshing(false));
            }}
          />
        }
        renderItem={({ item }) => <AuctionCard a={item} now={now} />}
        ListHeaderComponent={
          <View style={{ gap: 12 }}>
            <View style={[styles.row, { justifyContent: 'space-between' }]}>
              <Text style={styles.title}>{t.auctions.title}</Text>
              <Button variant="secondary" label={active ? t.auctions.filtersOn(active) : t.auctions.filters} onPress={() => setSheet(true)} />
            </View>
            {/* All six lists stay in view: a row that scrolls sideways hides the ones off the screen. */}
            <View style={styles.row}>
              {FEEDS.map((k) => (
                <Chip key={k} label={t.auctions.tabs[k]} selected={tab === k} onPress={() => setTab(k)} />
              ))}
            </View>
            {failed !== null && <Banner tone="error">{error(failed)}</Banner>}
          </View>
        }
        ListEmptyComponent={
          cars ? (
            <Card>
              <Text style={[styles.text, { textAlign: 'center' }]}>{tab === 'live' ? t.auctions.emptyLive : t.auctions.empty}</Text>
              <TextLink label={t.home.wanted} onPress={() => nav.open({ screen: 'alerts' })} style={{ textAlign: 'center' }} />
            </Card>
          ) : failed === null ? (
            <Loading />
          ) : (
            <Button label={t.app.retry} variant="secondary" onPress={() => void load()} />
          )
        }
      />
      <FilterSheet open={sheet} onClose={() => setSheet(false)} filters={filters} setFilters={setFilters} sort={sort} setSort={setSort} />
    </>
  );
}

/** One car in a list: photo, what it is, the price now, the time left and where the dealer stands. */
export function AuctionCard({ a, now }: { a: DealerAuctionView; now: number }) {
  const { t } = useLang();
  const nav = useNav();
  const running = a.status === 'scheduled' || a.status === 'live';
  const upcoming = running && Date.parse(a.start_at) > now;
  const time = countdown(a.end_at, now, t);
  const bidding = a.format === 'live' && a.current_bid_paise !== null;
  const price = a.award ? a.award.amount_paise : bidding ? a.current_bid_paise! : a.start_price_paise;
  const line = standing(a, running && (upcoming || !time.over));
  return (
    <Pressable accessibilityRole="button" onPress={() => nav.open({ screen: 'auction', id: a.id })}>
      <Card style={{ padding: 0, gap: 0, overflow: 'hidden' }}>
        {a.photos[0] && <Image source={{ uri: reachable(a.photos[0].url) }} style={{ width: '100%', aspectRatio: 1.6, backgroundColor: colors.canvas }} resizeMode="cover" />}
        {a.report && <Text style={{ position: 'absolute', top: 10, right: 10, backgroundColor: colors.green, color: colors.white, fontWeight: '800', fontSize: 14, borderRadius: 12, overflow: 'hidden', paddingHorizontal: 10, paddingVertical: 4 }}>{t.auction.outOfTen(a.report.overall_score.toFixed(1))}</Text>}
        {a.watching && <Text style={{ position: 'absolute', top: 10, left: 10, backgroundColor: 'rgba(0,0,0,0.7)', color: colors.white, fontWeight: '700', fontSize: 14, borderRadius: 12, overflow: 'hidden', paddingHorizontal: 10, paddingVertical: 4 }}>★ {t.auctions.saved}</Text>}
        <View style={{ padding: 14, gap: 6 }}>
          <Text style={styles.h2}>{a.title}</Text>
          <Text style={styles.muted}>{carFacts(a, t)}</Text>
          <View style={[styles.between, { alignItems: 'flex-end' }]}>
            <View>
              <Text style={styles.muted}>{a.award ? t.auctions.tabs.won : bidding ? t.auctions.currentBid : t.auctions.startsAt}</Text>
              <Text style={styles.price}>{formatINR(price)}</Text>
            </View>
            {!a.award && <Text style={{ fontSize: 16, fontWeight: '700', color: running && !upcoming && time.urgent ? colors.red : running ? colors.greenDark : colors.muted }}>{upcoming ? t.auctions.opens(dateTime(a.start_at, t)) : running && !time.over ? `⏱ ${t.time.left(time.text)}` : t.auctions.closed}</Text>}
          </View>
          {line && line !== 'notBidding' && <Text style={{ borderRadius: 10, overflow: 'hidden', padding: 8, fontSize: 15, fontWeight: '700', backgroundColor: STANDING_LOOK[line].bg, color: STANDING_LOOK[line].fg }}>{t.auction.standing[line]}</Text>}
        </View>
      </Card>
    </Pressable>
  );
}

function FilterSheet({ open, onClose, filters, setFilters, sort, setSort }: { open: boolean; onClose: () => void; filters: Filters; setFilters: (f: (cur: Filters) => Filters) => void; sort: (typeof SORTS)[number]; setSort: (s: (typeof SORTS)[number]) => void }) {
  const { t } = useLang();
  const insets = useSafeAreaInsets();
  const a = t.auctions;
  const [makes, setMakes] = useState<Named[]>([]);
  const [models, setModels] = useState<Named[]>([]);
  const [cities, setCities] = useState<Named[]>([]);
  useEffect(() => {
    if (!open || makes.length) return;
    void list<Named>('/public/catalog/makes').then(setMakes);
    void list<Named>('/public/cities').then(setCities);
  }, [open, makes.length]);
  const makeSlug = makes.find((m) => m.name === filters.make)?.slug;
  useEffect(() => {
    setModels([]);
    if (!makeSlug) return;
    let current = true;
    void list<Named>(`/public/catalog/makes/${makeSlug}/models`).then((r) => current && setModels(r));
    return () => {
      current = false;
    };
  }, [makeSlug]);

  const set = (k: keyof Filters, v: string) => setFilters((cur) => ({ ...cur, [k]: v, ...(k === 'make' ? { model: '' } : {}) }));
  const choice = (k: keyof Filters, label: string, options: { value: string; text: string }[], disabled = false) => (
    <Field label={label}>
      <Select value={filters[k]} options={options} disabled={disabled} placeholder={t.common.any} onChange={(v) => set(k, v)} />
    </Field>
  );
  const number = (k: keyof Filters, label: string) => (
    <Field label={label}>
      <Input keyboardType="number-pad" value={filters[k]} onChangeText={(v) => set(k, digits(v))} />
    </Field>
  );
  return (
    <Modal visible={open} animationType="slide" onRequestClose={onClose}>
      <KeyboardAvoidingView behavior="padding" style={{ flex: 1, backgroundColor: colors.canvas, paddingTop: insets.top, paddingBottom: insets.bottom }}>
        <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
          <View style={[styles.row, { justifyContent: 'space-between' }]}>
            <Text style={[styles.title, { flex: 1 }]}>{a.filterTitle}</Text>
            <Pressable accessibilityRole="button" accessibilityLabel={a.close} onPress={onClose} style={{ minWidth: 48, minHeight: 48, alignItems: 'center', justifyContent: 'center' }}>
              <Text style={{ fontSize: 24 }}>✕</Text>
            </Pressable>
          </View>
          <Field label={a.sort}>
            <View style={styles.row}>
              {SORTS.map((s) => (
                <Chip key={s} label={a.sorts[s]} selected={sort === s} onPress={() => setSort(s)} />
              ))}
            </View>
          </Field>
          {choice('make', a.make, makes.map((m) => ({ value: m.name, text: m.name })))}
          {choice('model', a.model, models.map((m) => ({ value: m.name, text: m.name })), !models.length)}
          {number('year_from', a.yearFrom)}
          {number('year_to', a.yearTo)}
          {number('max_km', a.maxKm)}
          {number('min_score', a.minScore)}
          {choice('fuel', a.fuel, FUELS.map((v) => ({ value: v, text: t.fuel[v] ?? v })))}
          {choice('transmission', a.transmission, GEARS.map((v) => ({ value: v, text: t.transmission[v] ?? v })))}
          {choice('body_type', a.bodyType, BODIES.map((v) => ({ value: v, text: t.bodyType[v] ?? v })))}
          {choice('city', a.city, cities.map((c) => ({ value: c.slug, text: placeName(c.name, t) ?? c.name })))}
          {number('price_min', a.priceFrom)}
          {number('price_max', a.priceTo)}
        </ScrollView>
        <View style={{ flexDirection: 'row', gap: 10, padding: 16, backgroundColor: colors.white, borderTopWidth: 1, borderTopColor: colors.line }}>
          <Button label={a.clear} variant="secondary" onPress={() => setFilters(() => EMPTY)} style={{ flex: 1 }} />
          <Button label={a.show} onPress={onClose} style={{ flex: 1 }} />
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}
