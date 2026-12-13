'use client';

import type { DealerAlertView } from '@trust-drive/contracts';
import { formatINR } from '@trust-drive/domain';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { Alert, Button, Card, Field, Input, Spinner } from '@trust-drive/web-kit/ui';
import { api, errorMessage } from '@trust-drive/web-kit/api';

interface Option {
  id: string;
  slug: string;
  name: string;
}

/** Wanted-car alerts: we tell the dealer when a matching car is scheduled for auction. */
export default function DealerAlerts() {
  const [alerts, setAlerts] = useState<DealerAlertView[] | null>(null);
  const [makes, setMakes] = useState<Option[]>([]);
  const [models, setModels] = useState<Option[]>([]);
  const [form, setForm] = useState({ make_id: '', model_id: '', year_from: '', year_to: '', max_km: '', budget: '' });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setAlerts((await api<{ data: DealerAlertView[] }>('/dealer/alerts')).data);
    } catch (err) {
      setError(errorMessage(err));
    }
  }, []);
  useEffect(() => {
    void load();
    api<{ data: Option[] }>('/public/catalog/makes')
      .then((r) => setMakes(r.data))
      .catch(() => undefined);
  }, [load]);
  useEffect(() => {
    if (!form.make_id) {
      setModels([]);
      return;
    }
    const slug = makes.find((m) => m.id === form.make_id)?.slug;
    if (!slug) return;
    api<{ data: Option[] }>(`/public/catalog/makes/${slug}/models`)
      .then((r) => setModels(r.data))
      .catch(() => setModels([]));
  }, [form.make_id, makes]);
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));

  async function add() {
    setBusy(true);
    setError(null);
    const body: Record<string, unknown> = {};
    if (form.make_id) body.make_id = form.make_id;
    if (form.model_id) body.model_id = form.model_id;
    if (form.year_from) body.year_from = Number(form.year_from);
    if (form.year_to) body.year_to = Number(form.year_to);
    if (form.max_km) body.max_km = Number(form.max_km);
    if (form.budget) body.budget_max_paise = Number(form.budget) * 100;
    try {
      setAlerts((await api<{ data: DealerAlertView[] }>('/dealer/alerts', { method: 'POST', json: body })).data);
      setForm({ make_id: '', model_id: '', year_from: '', year_to: '', max_km: '', budget: '' });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto max-w-xl space-y-4">
      <Link href="/dealer/auctions" className="text-sm text-brand-600">
        ← Auctions
      </Link>
      <h1 className="text-2xl font-bold">Wanted-car alerts</h1>
      <p className="text-sm text-muted">Tell us what you are looking for. When a matching car is scheduled for auction we send you a message (at most five alerts a day).</p>
      <Card className="space-y-3">
        <div className="grid grid-cols-2 gap-2">
          <Field label="Make">
            <select className="block min-h-11 w-full rounded-xl border border-line bg-surface px-3" value={form.make_id} onChange={set('make_id')}>
              <option value="">Any</option>
              {makes.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Model">
            <select className="block min-h-11 w-full rounded-xl border border-line bg-surface px-3" value={form.model_id} onChange={set('model_id')} disabled={!models.length}>
              <option value="">Any</option>
              {models.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Year from">
            <Input inputMode="numeric" value={form.year_from} onChange={set('year_from')} />
          </Field>
          <Field label="Year to">
            <Input inputMode="numeric" value={form.year_to} onChange={set('year_to')} />
          </Field>
          <Field label="Max km">
            <Input inputMode="numeric" value={form.max_km} onChange={set('max_km')} />
          </Field>
          <Field label="Budget up to (₹)">
            <Input inputMode="numeric" value={form.budget} onChange={set('budget')} />
          </Field>
        </div>
        <Button className="w-full" disabled={busy} onClick={add}>
          Save alert
        </Button>
        {error && <Alert>{error}</Alert>}
      </Card>
      {!alerts ? (
        <Spinner />
      ) : (
        <ul className="space-y-2">
          {alerts.map((a) => (
            <li key={a.id}>
              <Card className="flex items-center justify-between gap-2">
                <p className="text-sm">{[a.make, a.model, a.year_from || a.year_to ? `${a.year_from ?? ''}–${a.year_to ?? ''}` : null, a.max_km ? `under ${a.max_km.toLocaleString('en-IN')} km` : null, a.budget_max_paise ? `up to ${formatINR(a.budget_max_paise)}` : null, a.city].filter(Boolean).join(' · ') || 'Any car'}</p>
                <Button
                  variant="secondary"
                  onClick={async () => {
                    try {
                      setAlerts((await api<{ data: DealerAlertView[] }>(`/dealer/alerts/${a.id}`, { method: 'DELETE' })).data);
                    } catch (err) {
                      setError(errorMessage(err));
                    }
                  }}
                >
                  Remove
                </Button>
              </Card>
            </li>
          ))}
          {alerts.length === 0 && <Alert kind="info">No alerts yet.</Alert>}
        </ul>
      )}
    </div>
  );
}
