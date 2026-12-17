import type { DealerAuctionView } from '@trust-drive/contracts';
import { formatINR } from '@trust-drive/domain';
import { carFacts } from '@trust-drive/partners-kit/car';
import { countdown, dateTime } from '@trust-drive/partners-kit/format';
import { standing, type Standing } from '@trust-drive/partners-kit/standing';
import { Image, Pressable, Text, View } from 'react-native';
import { reachable } from '../shared/api';
import { useLang } from '../shared/i18n';
import { useNav } from '../shared/nav';
import { Card, colors, styles } from '../shared/ui';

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
