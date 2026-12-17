import type { InboxItem } from '@trust-drive/contracts';
import { dateTime } from '@trust-drive/partners-kit/format';
import { placeOf } from '@trust-drive/partners-kit/links';
import { useCallback, useState } from 'react';
import { Pressable, Text } from 'react-native';
import { api } from '../shared/api';
import { useNow, usePolling } from '../shared/bits';
import { useLang } from '../shared/i18n';
import { useNav } from '../shared/nav';
import { Banner, Button, Card, Loading, Screen, styles } from '../shared/ui';

export function Messages() {
  const { t, error } = useLang();
  const nav = useNav();
  const now = useNow(60_000);
  const [box, setBox] = useState<{ items: InboxItem[]; unread: number } | null>(null);
  const [failed, setFailed] = useState<unknown>(null);
  const m = t.kit.notifications;

  const load = useCallback(async () => {
    try {
      setBox((await api<{ data: { items: InboxItem[]; unread: number } }>('/me/notifications')).data);
      setFailed(null);
    } catch (e) {
      setFailed(e);
    }
  }, []);
  usePolling(load, 60_000);
  const read = (json: { ids?: string[]; all?: boolean }) =>
    api('/me/notifications/read', { method: 'POST', json })
      .then(load)
      .catch((e) => setFailed(e));
  function ago(iso: string) {
    const mins = Math.round((now - Date.parse(iso)) / 60_000);
    return mins < 1 ? m.justNow : mins < 60 ? m.minutesAgo(mins) : mins < 24 * 60 ? m.hoursAgo(Math.round(mins / 60)) : dateTime(iso, t);
  }

  return (
    <Screen onRefresh={load} onBack={nav.back}>
      <Text style={styles.title}>{m.title}</Text>
      {failed !== null && <Banner tone="error">{error(failed)}</Banner>}
      {!box && failed === null && <Loading />}
      {!!box?.unread && <Button label={m.markAll} variant="secondary" onPress={() => void read({ all: true })} />}
      {box?.items.length === 0 && <Text style={styles.text}>{m.empty}</Text>}
      {box?.items.map((n) => (
        <Pressable
          key={n.id}
          accessibilityRole="button"
          onPress={() => {
            if (!n.read) void read({ ids: [n.id] });
            const to = placeOf(n.link);
            if (to && to.screen !== 'messages') nav.open(to);
          }}
        >
          <Card tone={n.read ? 'plain' : 'go'} style={{ gap: 4 }}>
            <Text style={n.read ? styles.text : styles.bold}>
              {n.title}
              {!n.read && ` (${m.unread})`}
            </Text>
            <Text style={styles.text}>{n.body}</Text>
            <Text style={styles.muted}>{ago(n.created_at)}</Text>
          </Card>
        </Pressable>
      ))}
    </Screen>
  );
}
