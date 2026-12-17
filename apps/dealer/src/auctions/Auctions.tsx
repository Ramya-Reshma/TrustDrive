import type { DealerAuctionView } from '@trust-drive/contracts';
import { placeName } from '@trust-drive/partners-kit/format';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FlatList, KeyboardAvoidingView, Modal, Pressable, RefreshControl, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { api, list } from '../shared/api';
import { AuctionRow } from './AuctionCard';
import { digits, useNow, usePolling } from '../shared/bits';
import { useLang } from '../shared/i18n';
import { useNav } from '../shared/nav';
import { Banner, Button, Card, Chip, colors, Field, Input, Loading, Select, styles, TextLink } from '../shared/ui';

export const FEEDS = ['live', 'upcoming', 'my_bids', 'won', 'lost', 'watching'] as const;
export type Feed = (typeof FEEDS)[number];
const SORTS = ['ending_soonest', 'newest', 'price_low', 'price_high'] as const;
const FUELS = ['petrol', 'diesel', 'cng', 'electric', 'hybrid'];
const GEARS = ['manual', 'automatic'];
const BODIES = ['hatchback', 'sedan', 'suv', 'muv', 'coupe', 'convertible'];
/** The grey band between two cars. */
const BAND = '#eef1ee';
const EMPTY = { make: '', model: '', year_from: '', year_to: '', max_km: '', min_score: '', fuel: '', transmission: '', body_type: '', city: '', price_min: '', price_max: '' };
type Filters = typeof EMPTY;
interface Named {
  slug: string;
  name: string;
}

/** The dealer's car list: six lists, filters, and cards with the time left. */
export function Auctions({ start }: { start?: Feed }) {
  const { t, lang, error } = useLang();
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
  const filterLabel = active ? t.auctions.filtersOn(active) : t.auctions.filters;
  return (
    <View style={{ flex: 1, backgroundColor: colors.white }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10, paddingHorizontal: 16, paddingTop: 8, paddingBottom: 10 }}>
        <Text style={[styles.title, { flexShrink: 1 }]}>{t.auctions.title}</Text>
        <Pressable accessibilityRole="button" onPress={() => setSheet(true)} style={{ minHeight: 44, justifyContent: 'center', paddingHorizontal: 16, borderWidth: 1.5, borderRadius: 10, borderColor: '#9fb0a4' }}>
          <Text style={{ fontSize: 16, fontWeight: '700', color: colors.greenDark }}>{filterLabel}</Text>
        </Pressable>
      </View>
      <FlatList
        data={cars ?? []}
        keyExtractor={(c) => c.id}
        contentContainerStyle={{ paddingBottom: 24 }}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => {
              setRefreshing(true);
              void load().finally(() => setRefreshing(false));
            }}
          />
        }
        renderItem={({ item }) => (
          <View style={{ borderTopWidth: 8, borderTopColor: BAND }}>
            <AuctionRow a={item} now={now} />
          </View>
        )}
        ListHeaderComponent={
          <>
            {/* All six lists stay in view: a row that scrolls sideways hides the ones off the screen. */}
            <View accessibilityRole="tablist" accessibilityLabel={t.auctions.lists} style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingHorizontal: 16, paddingBottom: 14 }}>
              {FEEDS.map((k) => {
                const on = tab === k;
                return (
                  <Pressable key={k} accessibilityRole="tab" accessibilityState={{ selected: on }} onPress={() => setTab(k)} style={{ flexBasis: '31%', flexGrow: 1, minHeight: 42, justifyContent: 'center', padding: 4, borderRadius: 10, backgroundColor: on ? '#000000' : BAND }}>
                    <Text style={{ fontSize: lang === 'ta' ? 14 : 15, fontWeight: '600', textAlign: 'center', color: on ? colors.white : colors.ink }}>{t.auctions.tabs[k]}</Text>
                  </Pressable>
                );
              })}
            </View>
            {failed !== null && (
              <View style={{ paddingHorizontal: 16, paddingBottom: 14 }}>
                <Banner tone="error">{error(failed)}</Banner>
              </View>
            )}
          </>
        }
        ListEmptyComponent={
          <View style={{ padding: 16, borderTopWidth: 8, borderTopColor: BAND }}>
            {cars ? (
              <Card>
                <Text style={[styles.text, { textAlign: 'center' }]}>{tab === 'live' ? t.auctions.emptyLive : t.auctions.empty}</Text>
                <TextLink label={t.home.wanted} onPress={() => nav.open({ screen: 'alerts' })} style={{ textAlign: 'center' }} />
              </Card>
            ) : failed === null ? (
              <Loading />
            ) : (
              <Button label={t.app.retry} variant="secondary" onPress={() => void load()} />
            )}
          </View>
        }
      />
      <FilterSheet open={sheet} onClose={() => setSheet(false)} filters={filters} setFilters={setFilters} sort={sort} setSort={setSort} />
    </View>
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
