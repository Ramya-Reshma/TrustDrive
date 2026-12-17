import type { MeView } from '@trust-drive/contracts';
import { useState } from 'react';
import { Text, View } from 'react-native';
import { api } from '../shared/api';
import { CallLink, LanguageSwitch } from '../shared/bits';
import { useLang } from '../shared/i18n';
import { useNav } from '../shared/nav';
import { PhoneAlerts } from './PhoneAlerts';
import { Banner, Button, Card, Field, Input, Screen, styles } from '../shared/ui';

export function Account({ me, onChange, onSignOut }: { me: MeView; onChange: (me: MeView) => void; onSignOut: () => void }) {
  const { t, error } = useLang();
  const nav = useNav();
  const [name, setName] = useState(me.name ?? '');
  const [saved, setSaved] = useState(false);
  const [failed, setFailed] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const a = t.account;

  async function save() {
    setBusy(true);
    setSaved(false);
    setFailed(null);
    try {
      await api('/me', { method: 'PATCH', json: { name: name.trim() } });
      onChange({ ...me, name: name.trim() });
      setSaved(true);
    } catch (e) {
      setFailed(e);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Screen>
      <Text style={styles.title}>{a.title}</Text>
      <Button label={a.notifications} variant="secondary" onPress={() => nav.open({ screen: 'messages' })} />
      <Card>
        <Text style={styles.h2}>{a.language}</Text>
        <LanguageSwitch />
      </Card>
      <PhoneAlerts />
      <Card style={{ gap: 14 }}>
        <Field label={a.name}>
          <Input value={name} onChangeText={setName} autoComplete="name" maxLength={120} />
        </Field>
        <Button label={a.save} disabled={busy || !name.trim() || name.trim() === (me.name ?? '')} onPress={() => void save()} />
        {saved && <Banner>{a.saved}</Banner>}
        {failed !== null && <Banner tone="error">{error(failed)}</Banner>}
        <View>
          <Text style={styles.muted}>{a.phone}</Text>
          <Text style={styles.bold}>{me.phone_masked}</Text>
        </View>
      </Card>
      <Text style={styles.muted}>{a.bank}</Text>
      <Button label={a.signOut} variant="secondary" onPress={onSignOut} />
      <CallLink />
    </Screen>
  );
}
