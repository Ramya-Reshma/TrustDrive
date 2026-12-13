'use client';

import type { AddonProductView } from '@trust-drive/contracts';
import { formatINR } from '@trust-drive/domain';
import { useEffect, useState } from 'react';
import { Alert, Button, Card, Field, Input, Spinner } from '@trust-drive/web-kit/ui';
import { api, errorMessage } from '@trust-drive/web-kit/api';

/** Add-on catalog: price, partner cost and whether it is offered. */
export default function AddonsCatalogPage() {
  const [rows, setRows] = useState<AddonProductView[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api<{ data: AddonProductView[] }>('/ops/addons')
      .then((r) => setRows(r.data))
      .catch((e) => setError(errorMessage(e)));
  }, []);
  return (
    <div className="space-y-3">
      <h1 className="text-xl font-bold">Add-ons</h1>
      <p className="text-sm text-muted">Sold with a car on the reservation. Prices apply to new orders; orders keep the price they were added at.</p>
      {error && <Alert>{error}</Alert>}
      {!rows ? <Spinner /> : rows.map((p) => <Product key={p.id} p={p} onSaved={setRows} onError={setError} />)}
    </div>
  );
}

function Product({ p, onSaved, onError }: { p: AddonProductView; onSaved: (r: AddonProductView[]) => void; onError: (e: string | null) => void }) {
  const [price, setPrice] = useState(String(p.price_paise / 100));
  const [cost, setCost] = useState(String(p.cost_paise / 100));
  const [busy, setBusy] = useState(false);
  const save = async (patch: Record<string, unknown>) => {
    setBusy(true);
    onError(null);
    try {
      onSaved((await api<{ data: AddonProductView[] }>(`/ops/addons/${p.id}`, { method: 'PATCH', json: { version: p.version, ...patch } })).data);
    } catch (e) {
      onError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const margin = p.price_paise - p.cost_paise;
  return (
    <Card className="space-y-2">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="font-semibold">{p.name}</p>
          <p className="text-xs text-muted">
            {p.provider_name} · {p.term_months} months
            {p.max_vehicle_age_years ? ` · cars up to ${p.max_vehicle_age_years} years` : ''}
            {p.max_km ? ` · under ${p.max_km.toLocaleString('en-IN')} km` : ''}
          </p>
        </div>
        <span className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-medium ${p.active ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-600'}`}>{p.active ? '✓ Offered' : 'Paused'}</span>
      </div>
      <p className="text-sm">
        {formatINR(p.price_paise)} to the buyer · {formatINR(p.cost_paise)} to the partner · <span className="font-medium">{formatINR(margin)} margin</span>
      </p>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <Field label="Price (₹)">
          <Input inputMode="numeric" value={price} onChange={(e) => setPrice(e.target.value)} />
        </Field>
        <Field label="Partner cost (₹)">
          <Input inputMode="numeric" value={cost} onChange={(e) => setCost(e.target.value)} />
        </Field>
        <Button disabled={busy} onClick={() => save({ price_paise: Math.round(Number(price) * 100), cost_paise: Math.round(Number(cost) * 100) })}>
          Save
        </Button>
        <Button variant="secondary" disabled={busy} onClick={() => save({ active: !p.active })}>
          {p.active ? 'Pause' : 'Offer again'}
        </Button>
      </div>
    </Card>
  );
}
