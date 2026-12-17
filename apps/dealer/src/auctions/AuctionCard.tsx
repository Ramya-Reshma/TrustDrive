import type { DealerAuctionView } from '@trust-drive/contracts';
import { carFacts } from '@trust-drive/partners-kit/car';
import { dateTime } from '@trust-drive/partners-kit/format';
import { phaseOf, plateOf, shortTimeLeft } from '@trust-drive/partners-kit/plate';
import { Image, Pressable, Text, View } from 'react-native';
import { useLang } from '../shared/i18n';
import { useNav } from '../shared/nav';
import { colors } from '../shared/ui';
import { LATE_MS } from './BidBar';
import { photoLink } from './Photos';
import { SmallPlate } from './Plate';
import { ClockSign } from './signs';

/** One car in a list: photo, what it is, the time left, and the price on its number plate. */
export function AuctionRow({ a, now }: { a: DealerAuctionView; now: number }) {
  const { t, lang } = useLang();
  const nav = useNav();
  const phase = phaseOf(a, now);
  const left = Date.parse(a.end_at) - now;
  const late = phase === 'open' && left <= LATE_MS;
  const time = phase === 'open' && !a.award ? shortTimeLeft(left, t) : null;
  // A won car asks to be confirmed; once that is done its plate says enough.
  const when = a.award ? (a.award.confirmed ? null : t.auction.won.confirmBy(dateTime(a.award.confirm_deadline, t))) : phase === 'upcoming' ? t.auctions.opens(dateTime(a.start_at, t)) : phase === 'over' ? t.auctions.closed : time;
  const badge = { position: 'absolute', color: colors.white, fontSize: 13, fontWeight: '700', borderRadius: 6, overflow: 'hidden', paddingHorizontal: 7, paddingVertical: 3 } as const;

  return (
    <Pressable accessibilityRole="button" onPress={() => nav.open({ screen: 'auction', id: a.id })} style={({ pressed }) => ({ gap: 10, paddingHorizontal: 16, paddingTop: 14, paddingBottom: 16, backgroundColor: pressed ? colors.canvas : colors.white })}>
      <View style={{ flexDirection: 'row', gap: 12 }}>
        <View style={{ width: 132, height: 92, borderRadius: 8, overflow: 'hidden', backgroundColor: colors.line }}>
          {a.photos[0] && <Image source={{ uri: photoLink(a.photos[0].url) }} style={{ width: 132, height: 92 }} resizeMode="cover" />}
          {a.report && <Text style={[badge, { left: 6, bottom: 6, backgroundColor: colors.greenDark }]}>{t.auction.outOfTen(a.report.overall_score.toFixed(1))}</Text>}
          {a.watching && (
            <Text accessibilityLabel={t.auctions.saved} style={[badge, { left: 6, top: 6, backgroundColor: 'rgba(0,0,0,0.65)' }]}>
              ★
            </Text>
          )}
        </View>
        <View style={{ flex: 1, gap: 3 }}>
          <Text style={{ fontSize: 17, fontWeight: '700', color: colors.ink }}>{a.title}</Text>
          <Text style={{ fontSize: 14, color: colors.muted }}>{carFacts(a, t)}</Text>
          {when && (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
              <ClockSign size={18} colour={late ? colors.red : colors.ink} />
              <Text accessibilityLabel={time ? t.time.left(time) : undefined} style={{ flexShrink: 1, fontSize: lang === 'ta' ? 15 : 16, fontWeight: '700', color: late ? colors.red : colors.ink }}>
                {when}
              </Text>
            </View>
          )}
        </View>
      </View>
      <SmallPlate face={plateOf(a, now)} />
    </Pressable>
  );
}

/** The same car on its own, as Home shows it. */
export function AuctionCard({ a, now }: { a: DealerAuctionView; now: number }) {
  return (
    <View style={{ borderWidth: 1, borderColor: colors.line, borderRadius: 16, overflow: 'hidden' }}>
      <AuctionRow a={a} now={now} />
    </View>
  );
}
