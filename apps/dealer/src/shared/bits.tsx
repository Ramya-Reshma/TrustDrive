import type { Locale } from '@trust-drive/contracts';
import { HELP_PHONE } from '@trust-drive/partners-kit/help';
import { LANG_NAMES } from '@trust-drive/partners-kit/language';
import { useEffect, useState } from 'react';
import { AppState, Linking, Pressable, Text, View } from 'react-native';
import { useLang } from './i18n';
import { Card, colors, styles, TextLink } from './ui';

/** The one way to get help: a small link that calls us. */
export function CallLink() {
  const { t } = useLang();
  return (
    <View style={{ alignItems: 'center' }}>
      <TextLink label={`☎ ${t.common.call}`} onPress={() => void Linking.openURL(`tel:${HELP_PHONE.tel}`).catch(() => undefined)} />
    </View>
  );
}

/** Each language named in itself, so it can be found by someone who cannot read the other one. */
export function LanguageSwitch({ light = false }: { light?: boolean }) {
  const { lang, choose } = useLang();
  return (
    <View style={{ flexDirection: 'row', gap: 8 }}>
      {(Object.keys(LANG_NAMES) as Locale[]).map((l) => {
        const on = l === lang;
        return (
          <Pressable key={l} accessibilityRole="button" accessibilityState={{ selected: on }} onPress={() => choose(l)} style={{ minHeight: 46, justifyContent: 'center', paddingHorizontal: 14, borderRadius: 12, borderWidth: on ? 2 : 1, borderColor: light ? colors.white : on ? colors.green : colors.line, backgroundColor: on ? (light ? colors.white : colors.greenLight) : 'transparent' }}>
            <Text style={{ fontSize: 16, fontWeight: '700', color: on ? colors.greenDark : light ? colors.white : colors.ink }}>{LANG_NAMES[l]}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

export function Manager({ kam }: { kam: { name: string | null; phone: string | null } | null | undefined }) {
  const { t } = useLang();
  if (!kam) return null;
  return (
    <Card>
      <Text style={styles.muted}>{t.home.manager}</Text>
      <Text style={styles.bold}>{kam.name ?? t.home.managerFallback}</Text>
      {kam.phone && <TextLink label={`☎ ${kam.phone}`} onPress={() => void Linking.openURL(`tel:${kam.phone}`).catch(() => undefined)} />}
    </Card>
  );
}

/** The time now, updated every second while the app is in use, for countdowns. */
export function useNow(everyMs = 1000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => AppState.currentState === 'active' && setNow(Date.now()), everyMs);
    return () => clearInterval(timer);
  }, [everyMs]);
  return now;
}

/** Reads now, every so often while the app is in use, and when the person comes back. `load` must be stable; `on` is false while the screen is covered. */
export function usePolling(load: () => Promise<unknown>, everyMs: number, on = true) {
  useEffect(() => {
    if (!on) return;
    void load();
    const timer = setInterval(() => AppState.currentState === 'active' && void load(), everyMs);
    const back = AppState.addEventListener('change', (s) => s === 'active' && void load());
    return () => {
      clearInterval(timer);
      back.remove();
    };
  }, [load, everyMs, on]);
}

export const digits = (v: string) => v.replace(/\D/g, '');
