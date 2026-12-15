import type { ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View, type StyleProp, type ViewStyle } from 'react-native';

/** Brand colours from the Trust Drive logo. */
export const colors = {
  green: '#1f9d3a',
  greenDark: '#0f6624',
  greenLight: '#edfaf0',
  ink: '#111111',
  muted: '#5b6470',
  line: '#e3e7eb',
  canvas: '#f5f7f5',
  white: '#ffffff',
  amber: '#b45309',
  amberLight: '#fffbeb',
  red: '#b91c1c',
  redLight: '#fef2f2',
};

export function Button({
  label,
  onPress,
  disabled,
  variant = 'primary',
  style,
}: {
  label: string;
  onPress: () => void;
  disabled?: boolean;
  variant?: 'primary' | 'secondary' | 'danger';
  style?: StyleProp<ViewStyle>;
}) {
  const bg = variant === 'primary' ? colors.green : variant === 'danger' ? colors.red : colors.greenLight;
  const fg = variant === 'secondary' ? colors.greenDark : colors.white;
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      disabled={disabled}
      style={({ pressed }) => [styles.button, { backgroundColor: bg, opacity: disabled ? 0.45 : pressed ? 0.85 : 1 }, style]}
    >
      <Text style={[styles.buttonText, { color: fg }]}>{label}</Text>
    </Pressable>
  );
}

export function Card({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  return <View style={[styles.card, style]}>{children}</View>;
}

export function Chip({ label, selected, onPress, tone = 'green', disabled }: { label: string; selected: boolean; onPress: () => void; tone?: 'green' | 'amber' | 'red' | 'grey'; disabled?: boolean }) {
  const palette = {
    green: [colors.green, colors.greenLight],
    amber: [colors.amber, colors.amberLight],
    red: [colors.red, colors.redLight],
    grey: [colors.muted, '#f1f5f9'],
  }[tone];
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected, disabled }}
      onPress={onPress}
      disabled={disabled}
      style={[styles.chip, { borderColor: selected ? palette[0] : colors.line, backgroundColor: selected ? palette[1] : colors.white, opacity: disabled ? 0.4 : 1 }]}
    >
      <Text style={{ color: selected ? palette[0] : colors.ink, fontWeight: selected ? '700' : '500', fontSize: 13 }}>{label}</Text>
    </Pressable>
  );
}

/** Text wordmark in the logo's colours, with "Partners" under it. */
export function Wordmark({ light = false }: { light?: boolean }) {
  return (
    <View>
      <Text style={{ fontSize: 16, fontWeight: '900', fontStyle: 'italic', letterSpacing: -0.5 }}>
        <Text style={{ color: light ? colors.white : colors.ink }}>TRUST </Text>
        <Text style={{ color: light ? '#a9e5b6' : colors.green }}>DRIVE ✓</Text>
      </Text>
      <Text style={{ fontSize: 24, fontWeight: '800', color: light ? colors.white : colors.ink, marginTop: -2 }}>Partners</Text>
    </View>
  );
}

export const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.canvas },
  content: { padding: 16, gap: 12, paddingBottom: 48 },
  card: { backgroundColor: colors.white, borderRadius: 16, padding: 16, borderWidth: 1, borderColor: colors.line, gap: 8 },
  title: { fontSize: 22, fontWeight: '700', color: colors.ink },
  h2: { fontSize: 16, fontWeight: '700', color: colors.ink },
  label: { fontSize: 14, fontWeight: '600', color: colors.ink },
  muted: { color: colors.muted, fontSize: 13 },
  input: { borderWidth: 1, borderColor: colors.line, borderRadius: 12, paddingHorizontal: 12, minHeight: 48, fontSize: 16, backgroundColor: colors.white, color: colors.ink },
  button: { borderRadius: 12, minHeight: 48, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 16 },
  buttonText: { fontWeight: '700', fontSize: 15 },
  chip: { borderWidth: 1, borderRadius: 999, paddingHorizontal: 12, paddingVertical: 8, minHeight: 36, justifyContent: 'center' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
  error: { color: colors.red },
  info: { color: colors.greenDark },
  banner: { borderRadius: 12, padding: 12 },
});

export function Banner({ tone = 'info', children }: { tone?: 'info' | 'error' | 'warn'; children: ReactNode }) {
  const [bg, fg] = tone === 'error' ? [colors.redLight, colors.red] : tone === 'warn' ? [colors.amberLight, colors.amber] : [colors.greenLight, colors.greenDark];
  return (
    <View style={[styles.banner, { backgroundColor: bg }]}>
      <Text style={{ color: fg, fontSize: 14 }}>{children}</Text>
    </View>
  );
}

export const rupees = (paise: number) => `₹${Math.round(paise / 100).toLocaleString('en-IN')}`;
