import { useCallback, useEffect, useState } from 'react';
import { AppState, Linking, Text } from 'react-native';
import { useLang } from '../shared/i18n';
import { turnOnAlerts, type AlertState } from './push';
import { Banner, Button, Card, styles } from '../shared/ui';

/** Whether this phone shows our alerts. On the home screen it appears only while the dealer can still say yes. */
export function PhoneAlerts({ onlyToAsk = false }: { onlyToAsk?: boolean }) {
  const { t } = useLang();
  const [state, setState] = useState<AlertState | null>(null);
  const check = useCallback((ask: boolean) => void turnOnAlerts(ask).then(setState), []);
  useEffect(() => {
    check(false);
    // Coming back from the phone's settings.
    const sub = AppState.addEventListener('change', (s) => s === 'active' && check(false));
    return () => sub.remove();
  }, [check]);

  const a = t.app.alerts;
  if (!state || (onlyToAsk && state !== 'ask')) return null;
  return (
    <Card>
      <Text style={styles.h2}>{a.title}</Text>
      <Text style={styles.text}>{a.body}</Text>
      {state === 'on' && <Banner>{a.on}</Banner>}
      {state === 'ask' && <Button label={a.turnOn} onPress={() => check(true)} />}
      {state === 'missing' && <Banner tone="warn">{a.missing}</Banner>}
      {state === 'blocked' && (
        <>
          <Banner tone="warn">{a.blocked}</Banner>
          <Button label={a.settings} variant="secondary" onPress={() => void Linking.openSettings()} />
        </>
      )}
    </Card>
  );
}
