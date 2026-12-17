import type { DealerAuctionView } from '@trust-drive/contracts';
import { AUCTION_POLICY, formatINR } from '@trust-drive/domain';
import { stepAmount } from '@trust-drive/partners-kit/bids';
import { dateTime } from '@trust-drive/partners-kit/format';
import { useEffect, useRef, type ReactNode } from 'react';
import { Animated, Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useLang } from '../shared/i18n';
import { colors, styles, TextLink } from '../shared/ui';
import { Choice, GoButton } from './BidBar';
import { AmountPlate } from './Plate';

/** A window that slides up over the page. A touch outside it closes it. */
function Sheet({ open, onClose, children }: { open: boolean; onClose: () => void; children: ReactNode }) {
  const { t } = useLang();
  const insets = useSafeAreaInsets();
  const down = useRef(new Animated.Value(0)).current;
  const last = useRef(children);
  if (open) last.current = children; // stays in the window while it goes away
  useEffect(() => {
    if (!open) return;
    down.setValue(260);
    Animated.timing(down, { toValue: 0, duration: 200, useNativeDriver: true }).start();
  }, [open, down]);
  return (
    <Modal visible={open} transparent animationType="fade" statusBarTranslucent navigationBarTranslucent onRequestClose={onClose}>
      <View style={{ flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(0,0,0,0.5)' }}>
        <Pressable accessibilityRole="button" accessibilityLabel={t.app.closePayment} style={StyleSheet.absoluteFill} onPress={onClose} />
        <Animated.View style={{ maxHeight: '90%', backgroundColor: colors.white, borderTopLeftRadius: 20, borderTopRightRadius: 20, overflow: 'hidden', transform: [{ translateY: down }] }}>
          <ScrollView bounces={false} contentContainerStyle={{ gap: 14, paddingHorizontal: 16, paddingTop: 20, paddingBottom: insets.bottom + 20 }}>
            {last.current}
          </ScrollView>
        </Animated.View>
      </View>
    </Modal>
  );
}

/** Choosing an amount by touch. There is nothing to type, so there is nothing to mistype. */
function Picker({ paise, least, onChange }: { paise: number; least: number; onChange: (paise: number) => void }) {
  const { t } = useLang();
  const s = t.auction;
  const step = (sign: string, label: string, direction: 1 | -1, off: boolean) => (
    <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled: off }} disabled={off} onPress={() => onChange(stepAmount(paise, direction, least))} style={({ pressed }) => ({ width: 58, minHeight: 64, borderRadius: 12, alignItems: 'center', justifyContent: 'center', backgroundColor: pressed ? '#cfdcd4' : '#e7eeea', opacity: off ? 0.35 : 1 })}>
      <Text maxFontSizeMultiplier={1.1} style={{ fontSize: 34, lineHeight: 40, fontWeight: '700', color: colors.ink }}>
        {sign}
      </Text>
    </Pressable>
  );
  return (
    <>
      <View style={{ flexDirection: 'row', gap: 8, alignItems: 'stretch' }}>
        {step('−', s.less, -1, paise <= least)}
        <AmountPlate paise={paise} style={{ flex: 1 }} />
        {step('+', s.more, 1, false)}
      </View>
      <View style={{ flexDirection: 'row', gap: 8 }}>
        {[10_000_00, 25_000_00, 50_000_00].map((more) => (
          <Choice key={more} label={s.moreThanNow(formatINR(more))} onPress={() => onChange(paise + more)} />
        ))}
      </View>
    </>
  );
}

const Title = ({ children }: { children: string }) => <Text style={{ fontSize: 22, fontWeight: '800', color: colors.ink }}>{children}</Text>;

/** What auto-bid does, drawn: from the price now, one step after the other, up to the dealer's own limit. */
function Road({ from, to }: { from: number; to: number }) {
  const { t } = useLang();
  const end = (label: string, paise: number, right: boolean) => (
    <View style={{ flex: 1, alignItems: right ? 'flex-end' : 'flex-start' }}>
      <Text style={[styles.muted, { textAlign: right ? 'right' : 'left' }]}>{label}</Text>
      <Text style={{ fontSize: 17, fontWeight: '700', color: colors.ink }}>{formatINR(paise)}</Text>
    </View>
  );
  return (
    <View style={{ gap: 8 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 3 }}>
        {Array.from({ length: 10 }, (_, i) => (
          <View key={i} style={{ flex: 1, height: 16, borderRadius: 3, backgroundColor: i === 0 ? colors.green : '#bfe0c6' }} />
        ))}
        <View style={{ width: 6, height: 30, borderRadius: 2, backgroundColor: '#000000' }} />
      </View>
      <View style={{ flexDirection: 'row', gap: 16, alignItems: 'flex-end' }}>
        {end(t.auction.auto.now, from, false)}
        {end(t.auction.auto.highest, to, true)}
      </View>
    </View>
  );
}

export type BidWindow = 'amount' | 'auto' | 'sure';

interface Props {
  a: DealerAuctionView;
  open: BidWindow | null;
  onClose: () => void;
  amount: number;
  onAmount: (paise: number) => void;
  /** Something is on its way to the server. */
  busy: boolean;
  /** The bid buttons work: nothing is on its way, and the price has stood still for a moment. */
  ready: boolean;
  problem: ReactNode;
  /** `sure`: the dealer has already answered the "are you sure" question. */
  onBid: (paise: number, sure: boolean) => void;
  onAuto: (highest: number) => void;
  onStopAuto: () => void;
}

/** The three windows of a car's page: any amount, auto-bid, and the question before a very high bid. */
export function BidWindows({ a, open, onClose, amount, onAmount, busy, ready, problem, onBid, onAuto, onStopAuto }: Props) {
  const { t } = useLang();
  const s = t.auction;
  const now = a.current_bid_paise ?? a.start_price_paise;
  // Whoever is ahead may set any limit above the price; the others must at least reach the next bid.
  const leastAuto = a.my_status === 'winning' ? now + AUCTION_POLICY.bidStepPaise : a.min_next_bid_paise;
  const least = open === 'auto' ? leastAuto : a.min_next_bid_paise;
  const paise = Math.max(amount, least); // the price can pass the amount while the window is open
  return (
    <Sheet open={open !== null} onClose={onClose}>
      {open === 'amount' && (
        <>
          <Title>{s.yourAmount}</Title>
          <Picker paise={paise} least={least} onChange={onAmount} />
          {a.format === 'sealed' && <Text style={styles.muted}>{s.sealed.binding(dateTime(a.decision_deadline, t))}</Text>}
          {problem}
          <GoButton label={busy ? s.placing : s.bidNow(formatINR(paise))} disabled={!ready} onPress={() => onBid(paise, false)} />
        </>
      )}
      {open === 'auto' && (
        <>
          <Title>{s.auto.title}</Title>
          <View style={{ gap: 4 }}>
            {s.auto.lines.map((line) => (
              <View key={line} style={{ flexDirection: 'row', gap: 11, paddingLeft: 3 }}>
                <View style={{ width: 8, height: 8, marginTop: 8, borderRadius: 4, backgroundColor: colors.green }} />
                <Text style={[styles.text, { flex: 1 }]}>{line}</Text>
              </View>
            ))}
          </View>
          <Road from={now} to={paise} />
          <Picker paise={paise} least={least} onChange={onAmount} />
          {problem}
          <GoButton label={a.my_max_paise ? s.auto.save : s.auto.start} disabled={!ready} onPress={() => onAuto(paise)} />
          {!!a.my_max_paise && <TextLink label={s.auto.stop} onPress={onStopAuto} style={{ textAlign: 'center' }} />}
        </>
      )}
      {open === 'sure' && (
        <>
          <AmountPlate paise={amount} size={46} />
          <Text style={{ fontSize: 18, fontWeight: '600', textAlign: 'center', color: colors.ink }}>{s.sure(formatINR(amount))}</Text>
          {problem}
          <GoButton label={busy ? s.placing : s.yes(formatINR(amount))} disabled={!ready} onPress={() => onBid(amount, true)} />
          <TextLink label={s.cancel} onPress={onClose} style={{ textAlign: 'center' }} />
        </>
      )}
    </Sheet>
  );
}
