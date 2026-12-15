'use client';

import type { DealerAlertView } from '@trust-drive/contracts';
import { formatINR } from '@trust-drive/domain';
import { api } from '@trust-drive/web-kit/api';
import { Alert, Button, Card, Field, Input, Select } from '@trust-drive/web-kit/ui';
import { useCallback, useEffect, useState } from 'react';
import { Loading } from '@/components/loading';
import { useLang } from '@/i18n';
import { placeName } from '@trust-drive/partners-kit/format';
import { useSignedIn } from '@/lib/hooks';

interface Option {
  id: string;
  slug: string;
  name: string;
}
const EMPTY = { make_id: '', model_id: '', year_from: '', year_to: '', max_km: '', budget: '' };

/** Wanted-car alerts: the dealer says which cars to watch for, and gets a message when one is planned. */
export default function AlertsPage() {
  const me = useSignedIn('/alerts');
  const { t, error } = useLang();
  const [alerts, setAlerts] = useState<DealerAlertView[] | null>(null);
  const [makes, setMakes] = useState<Option[]>([]);
  const [models, setModels] = useState<Option[]>([]);
  const [form, setForm] = useState(EMPTY);
  const [failed, setFailed] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setAlerts((await api<{ data: DealerAlertView[] }>('/dealer/alerts')).data);
    } catch (err) {
      setFailed(err);
    }
  }, []);
  useEffect(() => {
    if (!me) return;
    void load();
    api<{ data: Option[] }>('/public/catalog/makes')
      .then((r) => setMakes(r.data))
      .catch(() => undefined);
  }, [me, load]);
  const makeSlug = makes.find((m) => m.id === form.make_id)?.slug;
  useEffect(() => {
    setModels([]);
    if (!makeSlug) return;
    api<{ data: Option[] }>(`/public/catalog/makes/${makeSlug}/models`)
      .then((r) => setModels(r.data))
      .catch(() => undefined);
  }, [makeSlug]);

  const a = t.alerts;
  const digits = (k: keyof typeof EMPTY) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value.replace(/\D/g, '') }));

  async function change(fn: () => Promise<{ data: DealerAlertView[] }>) {
    setBusy(true);
    setFailed(null);
    try {
      setAlerts((await fn()).data);
      return true;
    } catch (err) {
      setFailed(err);
      return false;
    } finally {
      setBusy(false);
    }
  }
  async function add() {
    const body = {
      ...(form.make_id && { make_id: form.make_id }),
      ...(form.model_id && { model_id: form.model_id }),
      ...(form.year_from && { year_from: Number(form.year_from) }),
      ...(form.year_to && { year_to: Number(form.year_to) }),
      ...(form.max_km && { max_km: Number(form.max_km) }),
      ...(form.budget && { budget_max_paise: Number(form.budget) * 100 }),
    };
    if (await change(() => api('/dealer/alerts', { method: 'POST', json: body }))) setForm(EMPTY);
  }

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

  if (!me) return <Loading />;

  return (
    <div className="mx-auto max-w-xl space-y-4">
      <div>
        <h1 className="text-2xl font-extrabold">{a.title}</h1>
        <p className="text-muted">{a.lead}</p>
      </div>
      <Card className="space-y-3">
        <div className="grid grid-cols-2 items-end gap-2">
          <Field label={a.make}>
            <Select value={form.make_id} onChange={(e) => setForm((f) => ({ ...f, make_id: e.target.value, model_id: '' }))}>
              <option value="">{t.common.any}</option>
              {makes.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label={a.model}>
            <Select value={form.model_id} onChange={(e) => setForm((f) => ({ ...f, model_id: e.target.value }))} disabled={!models.length}>
              <option value="">{t.common.any}</option>
              {models.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label={a.yearFrom}>
            <Input inputMode="numeric" value={form.year_from} onChange={digits('year_from')} />
          </Field>
          <Field label={a.yearTo}>
            <Input inputMode="numeric" value={form.year_to} onChange={digits('year_to')} />
          </Field>
          <Field label={a.maxKm}>
            <Input inputMode="numeric" value={form.max_km} onChange={digits('max_km')} />
          </Field>
          <Field label={a.budget}>
            <Input inputMode="numeric" value={form.budget} onChange={digits('budget')} />
          </Field>
        </div>
        <Button className="min-h-12 w-full" disabled={busy || !Object.values(form).some(Boolean)} onClick={add}>
          {a.save}
        </Button>
        {failed !== null && <Alert>{error(failed)}</Alert>}
      </Card>

      <section className="space-y-2">
        <h2 className="text-lg font-bold">{a.mine}</h2>
        {!alerts ? (
          <Loading />
        ) : alerts.length === 0 ? (
          <p className="text-muted">{a.none}</p>
        ) : (
          <ul className="space-y-2">
            {alerts.map((x) => (
              <li key={x.id}>
                <Card className="flex flex-wrap items-center justify-between gap-3">
                  <p className="min-w-0 flex-[1_1_10rem] font-semibold">{describe(x)}</p>
                  <Button variant="secondary" disabled={busy} onClick={() => change(() => api(`/dealer/alerts/${x.id}`, { method: 'DELETE' }))}>
                    {a.remove}
                  </Button>
                </Card>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
