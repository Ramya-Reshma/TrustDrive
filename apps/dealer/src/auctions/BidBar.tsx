import { AUCTION_POLICY } from '@trust-drive/domain';
import { countdown } from '@trust-drive/partners-kit/format';
import type { ReactNode } from 'react';
import { Pressable, Text, View, type StyleProp, type ViewStyle } from 'react-native';
import { useLang } from '../shared/i18n';
import { colors } from '../shared/ui';
import { ClockSign } from './signs';

/** A bid this close to the end adds time, and the clock turns red. */
export const LATE_MS = AUCTION_POLICY.live.antiSnipeWindowSeconds * 1000;
const SIDE = 16;

/** What the dealer can do now. It stays at the bottom of the screen, wherever the page is scrolled to. */
export function BidBar({ children }: { children: ReactNode }) {
  return <View style={{ gap: 10, paddingHorizontal: SIDE, paddingTop: 10, paddingBottom: 16, backgroundColor: colors.white, borderTopWidth: 1, borderTopColor: colors.line, overflow: 'hidden' }}>{children}</View>;
}

/** A clock and a few words about time. */
export function TimeNote({ text }: { text: string }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8 }}>
      <ClockSign colour={colors.ink} />
      <Text maxFontSizeMultiplier={1.3} style={{ flexShrink: 1, fontSize: 17, fontWeight: '700', color: colors.ink }}>
        {text}
      </Text>
    </View>
  );
}

/** The time left to bid. In the last two minutes it is a red strip that gets shorter. */
export function TimeLeft({ endAt, now }: { endAt: string; now: number }) {
  const { t } = useLang();
  const text = t.time.left(countdown(endAt, now, t).text);
  const left = Date.parse(endAt) - now;
  if (left > LATE_MS) return <TimeNote text={text} />;
  return (
    <View style={{ marginHorizontal: -SIDE, marginTop: -10, minHeight: 42, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, backgroundColor: '#7f1313', overflow: 'hidden' }}>
      <View style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: `${Math.max(0, Math.round((left / LATE_MS) * 100))}%`, backgroundColor: '#d01f1f' }} />
      <ClockSign colour={colors.white} />
      <Text maxFontSizeMultiplier={1.3} style={{ flexShrink: 1, fontSize: 17, fontWeight: '700', color: colors.white }}>
        {text}
      </Text>
    </View>
  );
}

/** The one big button of a screen. */
export function GoButton({ label, onPress, disabled }: { label: string; onPress: () => void; disabled?: boolean }) {
  const { lang } = useLang();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: !!disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => ({ minHeight: 62, borderRadius: 12, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 14, paddingVertical: 8, backgroundColor: pressed ? colors.greenDark : colors.green, opacity: disabled ? 0.45 : 1 })}
    >
      <Text maxFontSizeMultiplier={1.2} style={{ fontSize: lang === 'ta' ? 20 : 22, fontWeight: '800', textAlign: 'center', color: colors.white }}>
        {label}
      </Text>
    </Pressable>
  );
}

/** A smaller choice next to others. `says` is what a screen reader reads when the label alone is not enough. */
export function Choice({ label, says, onPress, disabled, style }: { label: string; says?: string; onPress: () => void; disabled?: boolean; style?: StyleProp<ViewStyle> }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={says ?? label}
      accessibilityState={{ disabled: !!disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [{ flex: 1, minHeight: 50, borderWidth: 1.5, borderRadius: 10, borderColor: '#9fb0a4', alignItems: 'center', justifyContent: 'center', paddingHorizontal: 4, paddingVertical: 4, backgroundColor: pressed ? colors.greenLight : colors.white, opacity: disabled ? 0.45 : 1 }, style]}
    >
      <Text maxFontSizeMultiplier={1.15} style={{ fontSize: 16, fontWeight: '700', textAlign: 'center', color: colors.greenDark }}>
        {label}
      </Text>
    </Pressable>
  );
}
