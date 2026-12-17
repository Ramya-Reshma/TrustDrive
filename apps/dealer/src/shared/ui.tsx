import { createContext, useContext, useState, type ReactNode } from 'react';
import { ActivityIndicator, KeyboardAvoidingView, Modal, Pressable, RefreshControl, ScrollView, StyleSheet, Text, TextInput, View, type StyleProp, type TextInputProps, type TextStyle, type ViewStyle } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useLang } from './i18n';

/** The same greens as the website: white words need the darker one to be readable outdoors. */
export const colors = {
  green: '#17832c',
  greenDark: '#0f6624',
  greenLight: '#edfaf0',
  ink: '#111111',
  muted: '#5b6470',
  line: '#e3e7eb',
  canvas: '#f5f7f5',
  white: '#ffffff',
  amber: '#92400e',
  amberLight: '#fffbeb',
  amberLine: '#fcd34d',
  red: '#b91c1c',
  redLight: '#fef2f2',
};

export const styles = StyleSheet.create({
  content: { padding: 16, gap: 14, paddingBottom: 40 },
  card: { backgroundColor: colors.white, borderRadius: 16, padding: 16, borderWidth: 1, borderColor: colors.line, gap: 10 },
  title: { fontSize: 24, fontWeight: '800', color: colors.ink },
  h2: { fontSize: 18, fontWeight: '700', color: colors.ink },
  text: { fontSize: 16, color: colors.ink, lineHeight: 24 },
  bold: { fontSize: 16, fontWeight: '700', color: colors.ink },
  muted: { color: colors.muted, fontSize: 14, lineHeight: 20 },
  price: { fontSize: 22, fontWeight: '800', color: colors.ink },
  input: { borderWidth: 1, borderColor: colors.line, borderRadius: 12, paddingHorizontal: 12, paddingVertical: 10, minHeight: 50, fontSize: 17, backgroundColor: colors.white, color: colors.ink },
  row: { flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
  between: { flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', columnGap: 12, flexWrap: 'wrap' },
});

export function Button({ label, onPress, disabled, variant = 'primary', style }: { label: string; onPress: () => void; disabled?: boolean; variant?: 'primary' | 'secondary' | 'dark' | 'danger'; style?: StyleProp<ViewStyle> }) {
  const bg = { primary: colors.green, secondary: colors.white, dark: colors.ink, danger: colors.red }[variant];
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: !!disabled }}
      onPress={onPress}
      disabled={disabled}
      style={({ pressed }) => [
        { borderRadius: 12, minHeight: 52, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 16, paddingVertical: 10, backgroundColor: bg, opacity: disabled ? 0.45 : pressed ? 0.85 : 1, borderWidth: variant === 'secondary' ? 1 : 0, borderColor: colors.line },
        style,
      ]}
    >
      <Text style={{ fontWeight: '700', fontSize: 16, textAlign: 'center', color: variant === 'secondary' ? colors.greenDark : colors.white }}>{label}</Text>
    </Pressable>
  );
}

export function TextLink({ label, onPress, style }: { label: string; onPress: () => void; style?: StyleProp<TextStyle> }) {
  return (
    <Pressable accessibilityRole="button" onPress={onPress} style={{ minHeight: 48, justifyContent: 'center' }}>
      <Text style={[{ fontSize: 16, fontWeight: '700', color: colors.greenDark }, style]}>{label}</Text>
    </Pressable>
  );
}

const TONES = {
  plain: { bg: colors.white, line: colors.line },
  go: { bg: colors.greenLight, line: '#bfe8c9' },
  urgent: { bg: colors.amberLight, line: colors.amberLine },
  stop: { bg: colors.redLight, line: '#fecaca' },
};
export type Tone = keyof typeof TONES;

export function Card({ children, tone = 'plain', style }: { children: ReactNode; tone?: Tone; style?: StyleProp<ViewStyle> }) {
  return <View style={[styles.card, { backgroundColor: TONES[tone].bg, borderColor: TONES[tone].line }, style]}>{children}</View>;
}

export function Banner({ tone = 'info', children }: { tone?: 'info' | 'error' | 'warn'; children: ReactNode }) {
  const [bg, fg] = tone === 'error' ? [colors.redLight, colors.red] : tone === 'warn' ? [colors.amberLight, colors.amber] : [colors.greenLight, colors.greenDark];
  return (
    <View accessibilityLiveRegion="polite" style={{ borderRadius: 12, padding: 12, backgroundColor: bg }}>
      <Text style={{ color: fg, fontSize: 15, lineHeight: 22 }}>{children}</Text>
    </View>
  );
}

export function Chip({ label, selected, onPress }: { label: string; selected: boolean; onPress: () => void }) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected }}
      onPress={onPress}
      style={{ borderWidth: 1, borderRadius: 12, paddingHorizontal: 14, paddingVertical: 8, minHeight: 46, justifyContent: 'center', borderColor: selected ? colors.ink : colors.line, backgroundColor: selected ? colors.ink : colors.white }}
    >
      <Text style={{ color: selected ? colors.white : colors.ink, fontWeight: '600', fontSize: 15 }}>{label}</Text>
    </Pressable>
  );
}

/** The label of the field around an input, so a screen reader says it on the input itself. */
const FieldLabel = createContext<string | undefined>(undefined);

export function Field({ label, hint, error, children }: { label: string; hint?: string; error?: string | null; children: ReactNode }) {
  return (
    <View style={{ gap: 6 }}>
      <Text style={{ fontSize: 15, fontWeight: '600', color: colors.ink }}>{label}</Text>
      <FieldLabel.Provider value={label}>{children}</FieldLabel.Provider>
      {error ? <Text style={{ color: colors.red, fontSize: 14 }}>{error}</Text> : hint ? <Text style={styles.muted}>{hint}</Text> : null}
    </View>
  );
}

export function Input({ style, ...props }: TextInputProps) {
  return <TextInput accessibilityLabel={useContext(FieldLabel)} placeholderTextColor="#6b7480" {...props} style={[styles.input, props.multiline ? { minHeight: 90, textAlignVertical: 'top' } : null, style]} />;
}

export interface Option {
  value: string;
  text: string;
}
/** A list to choose from, with large rows. An empty value means "any". */
export function Select({ value, options, onChange, placeholder, disabled }: { value: string; options: Option[]; onChange: (value: string) => void; placeholder: string; disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  const insets = useSafeAreaInsets();
  const { t } = useLang();
  const chosen = options.find((o) => o.value === value);
  const label = useContext(FieldLabel);
  const pick = (v: string) => {
    onChange(v);
    setOpen(false);
  };
  return (
    <>
      <Pressable accessibilityRole="button" accessibilityLabel={[label, chosen?.text ?? placeholder].filter(Boolean).join(': ')} accessibilityState={{ disabled: !!disabled, expanded: open }} disabled={disabled} onPress={() => setOpen(true)} style={[styles.input, { flexDirection: 'row', alignItems: 'center', opacity: disabled ? 0.5 : 1 }]}>
        <Text style={{ flex: 1, fontSize: 17, color: chosen ? colors.ink : colors.muted }}>{chosen?.text ?? placeholder}</Text>
        <Text style={{ color: colors.muted }}>▾</Text>
      </Pressable>
      <Modal visible={open} transparent animationType="slide" onRequestClose={() => setOpen(false)}>
        <Pressable accessibilityLabel={t.app.closePayment} style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.4)' }} onPress={() => setOpen(false)} />
        <View style={{ maxHeight: '70%', backgroundColor: colors.white, borderTopLeftRadius: 20, borderTopRightRadius: 20, paddingBottom: insets.bottom + 8 }}>
          <ScrollView keyboardShouldPersistTaps="handled">
            {[{ value: '', text: placeholder }, ...options].map((o) => (
              <Pressable key={o.value} accessibilityRole="button" accessibilityState={{ selected: o.value === value }} onPress={() => pick(o.value)} style={{ minHeight: 54, justifyContent: 'center', paddingHorizontal: 20, paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: colors.line }}>
                <Text style={{ fontSize: 17, color: o.value ? colors.ink : colors.muted, fontWeight: o.value === value ? '800' : '500' }}>{o.text}</Text>
              </Pressable>
            ))}
          </ScrollView>
        </View>
      </Modal>
    </>
  );
}

export function Checkbox({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <Pressable accessibilityRole="checkbox" accessibilityState={{ checked }} onPress={() => onChange(!checked)} style={{ flexDirection: 'row', gap: 12, alignItems: 'center', minHeight: 48 }}>
      <View style={{ width: 26, height: 26, borderWidth: 2, borderColor: checked ? colors.green : colors.muted, backgroundColor: checked ? colors.green : colors.white, borderRadius: 6, alignItems: 'center', justifyContent: 'center' }}>{checked && <Text style={{ color: colors.white, fontWeight: '900' }}>✓</Text>}</View>
      <Text style={[styles.text, { flex: 1 }]}>{label}</Text>
    </Pressable>
  );
}

export function Loading() {
  const { t } = useLang();
  return <ActivityIndicator accessibilityLabel={t.common.loading} size="large" color={colors.green} style={{ marginVertical: 40 }} />;
}

/** A scrolling screen that leaves room for the keyboard; pull down to read it again. */
export function Screen({ children, onRefresh, onBack, backLabel }: { children: ReactNode; onRefresh?: () => Promise<unknown>; onBack?: () => void; backLabel?: string }) {
  const [refreshing, setRefreshing] = useState(false);
  const { t } = useLang();
  return (
    <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>
      <ScrollView
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
        refreshControl={
          onRefresh && (
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => {
                setRefreshing(true);
                void onRefresh().finally(() => setRefreshing(false));
              }}
            />
          )
        }
      >
        {onBack && <TextLink label={`← ${backLabel ?? t.common.back}`} onPress={onBack} style={{ marginVertical: -6 }} />}
        {children}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

/** A label with its value on the right; a long value moves to the next line instead of breaking in the middle. */
export function Line({ label, value, strong = false, note }: { label: string; value: string; strong?: boolean; note?: string }) {
  return (
    <View>
      <View style={styles.between}>
        <Text style={[styles.text, { color: colors.muted, flexShrink: 1 }]}>{label}</Text>
        <Text style={[strong ? styles.price : styles.bold, { marginLeft: 'auto', textAlign: 'right' }]}>{value}</Text>
      </View>
      {note && <Text style={[styles.muted, { textAlign: 'right' }]}>{note}</Text>}
    </View>
  );
}

const NAME = { first: 'TRUST ', second: 'DRIVE ✓' };
/** The name in the logo's colours. */
export function Wordmark({ light = false }: { light?: boolean }) {
  const { t } = useLang();
  return (
    <View>
      <Text style={{ fontSize: 15, fontWeight: '900', fontStyle: 'italic' }}>
        <Text style={{ color: light ? colors.white : colors.ink }}>{NAME.first}</Text>
        <Text style={{ color: light ? '#a9e5b6' : colors.green }}>{NAME.second}</Text>
      </Text>
      <Text style={{ fontSize: 20, fontWeight: '800', color: light ? colors.white : colors.ink }}>{t.brand}</Text>
    </View>
  );
}
