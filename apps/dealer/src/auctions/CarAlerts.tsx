import type { DealerAlertView } from '@trust-drive/contracts';
import { formatINR } from '@trust-drive/domain';
import { placeName } from '@trust-drive/partners-kit/format';
import { useCallback, useEffect, useState } from 'react';
import { Text } from 'react-native';
import { api, list } from '../shared/api';
import { digits } from '../shared/bits';
import { useLang } from '../shared/i18n';
import { Banner, Button, Card, Field, Input, Loading, Screen, Select, styles } from '../shared/ui';

interface Named {
  id: string;
  slug: string;
  name: string;
}
const EMPTY = { make_id: '', model_id: '', year_from: '', year_to: '', max_km: '', budget: '' };
const options = (rows: Named[]) => rows.map((r) => ({ value: r.id, text: r.name }));

/** The dealer says which cars to watch for, and gets a message when one is planned. */
export function CarAlerts() {
  const { t, error } = useLang();
  const [alerts, setAlerts] = useState<DealerAlertView[] | null>(null);
  const [makes, setMakes] = useState<Named[]>([]);
  const [models, setModels] = useState<Named[]>([]);
  const [form, setForm] = useState(EMPTY);
  const [failed, setFailed] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setAlerts((await api<{ data: DealerAlertView[] }>('/dealer/alerts')).data);
      setFailed(null);
    } catch (e) {
      setFailed(e);
    }
    setMakes(await list<Named>('/public/catalog/makes'));
  }, []);
  useEffect(() => void load(), [load]);
  const makeSlug = makes.find((m) => m.id === form.make_id)?.slug;
  useEffect(() => {
    setModels([]);
    if (!makeSlug) return;
    let current = true;
    void list<Named>(`/public/catalog/makes/${makeSlug}/models`).then((r) => current && setModels(r));
    return () => {
      current = false;
    };
  }, [makeSlug]);

  async function change(path: string, init: { method: string; json?: unknown }) {
    setBusy(true);
    setFailed(null);
    try {
      setAlerts((await api<{ data: DealerAlertView[] }>(path, init)).data);
      return true;
    } catch (e) {
      setFailed(e);
      return false;
    } finally {
      setBusy(false);
    }
  }
  async function add() {
    const json = {
      ...(form.make_id && { make_id: form.make_id }),
      ...(form.model_id && { model_id: form.model_id }),
      ...(form.year_from && { year_from: Number(form.year_from) }),
      ...(form.year_to && { year_to: Number(form.year_to) }),
      ...(form.max_km && { max_km: Number(form.max_km) }),
      ...(form.budget && { budget_max_paise: Number(form.budget) * 100 }),
    };
    if (await change('/dealer/alerts', { method: 'POST', json })) setForm(EMPTY);
  }

  const a = t.alerts;
  const number = (k: 'year_from' | 'year_to' | 'max_km' | 'budget', label: string) => (
    <Field label={label}>
      <Input keyboardType="number-pad" value={form[k]} onChangeText={(v) => setForm((f) => ({ ...f, [k]: digits(v) }))} />
    </Field>
  );
  const describe = (x: DealerAlertView) =>
    [
      x.make,
      x.model,
      x.year_from || x.year_to ? a.years(String(x.year_from ?? ''), String(x.year_to ?? '')) : null,
      x.max_km ? a.under(x.max_km.toLocaleString('en-IN')) : null,
      x.budget_max_paise ? a.upTo(formatINR(x.budget_max_paise)) : null,
      placeName(x.city, t),
    ]
      .filter(Boolean)
      .join(', ') || a.anyCar;

  return (
    <Screen onRefresh={load}>
      <Text style={styles.title}>{a.title}</Text>
      <Text style={styles.text}>{a.lead}</Text>
      <Card style={{ gap: 14 }}>
        <Field label={a.make}>
          <Select value={form.make_id} options={options(makes)} placeholder={t.common.any} onChange={(v) => setForm((f) => ({ ...f, make_id: v, model_id: '' }))} />
        </Field>
        <Field label={a.model}>
          <Select value={form.model_id} options={options(models)} disabled={!models.length} placeholder={t.common.any} onChange={(v) => setForm((f) => ({ ...f, model_id: v }))} />
        </Field>
        {number('year_from', a.yearFrom)}
        {number('year_to', a.yearTo)}
        {number('max_km', a.maxKm)}
        {number('budget', a.budget)}
        <Button label={a.save} disabled={busy || !Object.values(form).some(Boolean)} onPress={() => void add()} />
        {failed !== null && <Banner tone="error">{error(failed)}</Banner>}
      </Card>
      <Text style={styles.h2}>{a.mine}</Text>
      {!alerts ? failed === null && <Loading /> : alerts.length === 0 && <Text style={styles.text}>{a.none}</Text>}
      {alerts?.map((x) => (
        <Card key={x.id}>
          <Text style={styles.bold}>{describe(x)}</Text>
          <Button label={a.remove} variant="secondary" disabled={busy} onPress={() => void change(`/dealer/alerts/${x.id}`, { method: 'DELETE' })} />
        </Card>
      ))}
    </Screen>
  );
}
