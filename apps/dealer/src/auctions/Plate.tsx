import { formatINR } from '@trust-drive/domain';
import type { PlateFace } from '@trust-drive/partners-kit/plate';
import type { ReactNode } from 'react';
import { Platform, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import { useLang } from '../shared/i18n';
import { colors } from '../shared/ui';
import { AlertSign, TickSign } from './signs';

/** The narrow, heavy letters of a number plate. Every iPhone and every Android phone has its own. */
const NUMBERS = Platform.select({ ios: 'HelveticaNeue-CondensedBlack', default: 'sans-serif-condensed' });

const LOOK: Record<PlateFace['colour'], { paint: string; ink: string; edge: string }> = {
  white: { paint: '#ffffff', ink: '#000000', edge: '#000000' },
  yellow: { paint: '#ffcb05', ink: '#000000', edge: '#000000' },
  green: { paint: colors.green, ink: '#ffffff', edge: colors.green },
};

function Price({ paise, size, ink }: { paise: number; size: number; ink: string }) {
  return (
    <Text numberOfLines={1} adjustsFontSizeToFit maxFontSizeMultiplier={1.1} style={{ fontFamily: NUMBERS, fontWeight: '800', fontSize: size, lineHeight: Math.round(size * 1.12), letterSpacing: size / 80, color: ink, includeFontPadding: false, flexShrink: 0 }}>
      {formatINR(paise)}
    </Text>
  );
}

/** Never colour alone: a sign and words say the same, for a dealer who does not see the colours well. */
function Sign({ colour, size }: { colour: PlateFace['colour']; size: number }) {
  if (colour === 'white') return null;
  const { ink, paint } = LOOK[colour];
  return colour === 'green' ? <TickSign size={size} colour={ink} on={paint} /> : <AlertSign size={size} colour={ink} on={paint} />;
}

/** The plate itself: painted metal with a black edge and a thin line inside. */
function Metal({ colour, children, style }: { colour: PlateFace['colour']; children: ReactNode; style?: StyleProp<ViewStyle> }) {
  const { paint, ink, edge } = LOOK[colour];
  return (
    <View accessible accessibilityLiveRegion="polite" style={[{ padding: 4, borderWidth: 1.5, borderRadius: 13, borderColor: edge, backgroundColor: paint }, style]}>
      <View style={{ flexGrow: 1, borderWidth: 2, borderRadius: 8, borderColor: ink, paddingHorizontal: 4, paddingTop: 8, paddingBottom: 10, alignItems: 'center', justifyContent: 'center' }}>{children}</View>
    </View>
  );
}

/** The price on a car's own page. The colour says where the dealer stands: white not bidding, yellow needed now, green ahead. */
export function Plate({ face }: { face: PlateFace }) {
  const { t, lang } = useLang();
  const s = t.auction;
  const { ink } = LOOK[face.colour];
  const what = { start: s.startingPrice, highest: s.highestBid, mine: s.sealed.yourBid, asked: s.askedPrice, won: null }[face.amount];
  const words = { ...t.auctions.plate, ...s.plate };
  const tamil = lang === 'ta';
  return (
    <Metal colour={face.colour}>
      {what && (
        <Text maxFontSizeMultiplier={1.2} style={{ fontSize: 15, fontWeight: '500', color: ink }}>
          {what}
        </Text>
      )}
      <Price paise={face.paise} size={50} ink={ink} />
      {face.says && (
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: tamil ? 6 : 8 }}>
          <Sign colour={face.colour} size={23} />
          <Text maxFontSizeMultiplier={1.2} style={{ flexShrink: 1, fontSize: tamil ? 15 : 18, fontWeight: '700', color: ink, textAlign: 'center' }}>
            {words[face.says]}
          </Text>
        </View>
      )}
    </Metal>
  );
}

/** A plate with nothing but an amount, for choosing one. */
export function AmountPlate({ paise, size = 34, style }: { paise: number; size?: number; style?: StyleProp<ViewStyle> }) {
  return (
    <Metal colour="white" style={style}>
      <Price paise={paise} size={size} ink="#000000" />
    </Metal>
  );
}

/** The same plate in a list: the price on the left, where the dealer stands on the right. */
export function SmallPlate({ face }: { face: PlateFace }) {
  const { t, lang } = useLang();
  const { paint, ink, edge } = LOOK[face.colour];
  const tamil = lang === 'ta';
  return (
    <View style={{ padding: 2.5, borderWidth: 1.5, borderRadius: 9, borderColor: edge, backgroundColor: paint }}>
      <View style={{ minHeight: 42, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, borderWidth: 1.5, borderRadius: 5.5, borderColor: ink, paddingHorizontal: 8, paddingVertical: 4 }}>
        <Price paise={face.paise} size={tamil ? 25 : 27} ink={ink} />
        {face.says && (
          <View style={{ flexShrink: 1, flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            <Sign colour={face.colour} size={19} />
            <Text maxFontSizeMultiplier={1.2} style={{ flexShrink: 1, fontSize: tamil ? 14 : 16, fontWeight: '700', color: ink }}>
              {t.auctions.plate[face.says]}
            </Text>
          </View>
        )}
      </View>
    </View>
  );
}
