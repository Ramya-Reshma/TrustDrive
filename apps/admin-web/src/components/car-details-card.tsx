'use client';

import type { CarDetailsAdminView, CarDetailsBody, CarFeature } from '@trust-drive/contracts';
import { api, ApiRequestError, errorMessage } from '@trust-drive/web-kit/api';
import { Alert, Button, Card, Field, Input, Select, Spinner } from '@trust-drive/web-kit/ui';
import { useCallback, useEffect, useState } from 'react';

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const INSURANCE = { comprehensive: 'Comprehensive', zero_dep: 'Zero depreciation', third_party: 'Third party', expired: 'Expired' };
const CATEGORIES: { key: CarFeature['category']; label: string; example: string }[] = [
  { key: 'safety', label: 'Safety', example: 'e.g. ABS, Dual airbags' },
  { key: 'comfort', label: 'Comfort', example: 'e.g. Automatic climate control' },
  { key: 'entertainment', label: 'Entertainment', example: 'e.g. Touchscreen, Bluetooth' },
  { key: 'exterior', label: 'Exterior', example: 'e.g. Alloy wheels, Sunroof' },
];
const NUMBERS = ['mfg_month', 'owner_number', 'mileage_kmpl', 'engine_cc', 'power_bhp', 'torque_nm', 'seats', 'boot_litres', 'fuel_tank_litres'] as const;
const TEXTS = ['variant_name', 'registered_on', 'emission_norm', 'gearbox_type', 'insurance_type', 'insurance_valid_to'] as const;
type Key = (typeof NUMBERS)[number] | (typeof TEXTS)[number];
/** Every box is kept as typed text; an empty box is saved as "not known". */
type Form = Record<Key, string>;

const toForm = (v: CarDetailsAdminView) => Object.fromEntries([...NUMBERS, ...TEXTS].map((k) => [k, v[k] === null ? '' : String(v[k])])) as Form;

/** Details and features buyers see on the car's public page. Saved on its own: it does not touch the listing's price or photos. */
export function CarDetailsCard({ listingId }: { listingId: string }) {
  const [saved, setSaved] = useState<CarDetailsAdminView | null>(null);
  const [form, setForm] = useState<Form | null>(null);
  const [features, setFeatures] = useState<CarFeature[]>([]);
  const [adding, setAdding] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [done, setDone] = useState(false);

  const show = useCallback((v: CarDetailsAdminView) => {
    setSaved(v);
    setForm(toForm(v));
    setFeatures(v.features);
    setAdding({});
    setError(null);
    setConflict(false);
  }, []);
  const load = useCallback(async () => {
    try {
      show((await api<{ data: CarDetailsAdminView }>(`/ops/listings/${listingId}/details`)).data);
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [listingId, show]);
  useEffect(() => {
    void load();
  }, [load]);

  if (!form || !saved) return <Card>{error ? <Alert>{error}</Alert> : <Spinner />}</Card>;

  const set = (k: Key, v: string) => {
    setDone(false);
    setForm({ ...form, [k]: v });
  };
  const change = (next: CarFeature[]) => {
    setDone(false);
    setFeatures(next);
  };
  /** Adds what is typed in one category, several at once when separated by commas; ones already listed are skipped. */
  const withTyped = (list: CarFeature[], category: CarFeature['category']) => {
    const out = [...list];
    for (const name of (adding[category] ?? '').split(',').map((n) => n.trim()).filter(Boolean)) {
      if (!out.some((f) => f.category === category && f.name.toLowerCase() === name.toLowerCase())) out.push({ category, name, is_top: false });
    }
    return out;
  };

  async function save() {
    if (!form || !saved) return;
    setBusy(true);
    setError(null);
    setConflict(false);
    setDone(false);
    // A feature typed but not yet added is saved too, not lost.
    const all = CATEGORIES.reduce((list, c) => withTyped(list, c.key), features);
    const json = {
      updated_at: saved.updated_at,
      ...Object.fromEntries(TEXTS.map((k) => [k, form[k].trim() || null])),
      ...Object.fromEntries(NUMBERS.map((k) => [k, form[k].trim() === '' ? null : Number(form[k])])),
      features: all,
    } as CarDetailsBody;
    try {
      show((await api<{ data: CarDetailsAdminView }>(`/ops/listings/${listingId}/details`, { method: 'PUT', json })).data);
      setDone(true);
    } catch (err) {
      setConflict(err instanceof ApiRequestError && err.code === 'VERSION_CONFLICT');
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  const number = (k: (typeof NUMBERS)[number], label: string, decimals = false) => (
    <Field label={label}>
      <Input inputMode={decimals ? 'decimal' : 'numeric'} value={form[k]} onChange={(e) => set(k, e.target.value.replace(decimals ? /[^\d.]/g : /\D/g, ''))} />
    </Field>
  );

  return (
    <Card className="space-y-4">
      <div>
        <h2 className="font-semibold">Car details</h2>
        <p className="text-xs text-muted">Buyers see these on the car&apos;s page. Leave a box empty if you do not know. Never type the number plate or a phone number.</p>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Variant">
          <Input value={form.variant_name} maxLength={80} placeholder="e.g. VXi" onChange={(e) => set('variant_name', e.target.value)} />
        </Field>
        <Field label="Made in (month)">
          <Select value={form.mfg_month} onChange={(e) => set('mfg_month', e.target.value)}>
            <option value="">Not known</option>
            {MONTHS.map((m, i) => (
              <option key={m} value={i + 1}>
                {m}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Registered on" hint="Buyers see only the month and year.">
          <Input type="date" value={form.registered_on} onChange={(e) => set('registered_on', e.target.value)} />
        </Field>
        <Field label="Number of owners">
          <Input inputMode="numeric" value={form.owner_number} onChange={(e) => set('owner_number', e.target.value.replace(/\D/g, ''))} />
        </Field>
        <Field label="Insurance">
          <Select value={form.insurance_type} onChange={(e) => set('insurance_type', e.target.value)}>
            <option value="">Not known</option>
            {Object.entries(INSURANCE).map(([k, label]) => (
              <option key={k} value={k}>
                {label}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Insurance valid until" hint="Buyers see only the month and year.">
          <Input type="date" value={form.insurance_valid_to} onChange={(e) => set('insurance_valid_to', e.target.value)} />
        </Field>
      </div>

      <h3 className="text-sm font-semibold">Specifications</h3>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        {number('mileage_kmpl', 'Mileage (kmpl)', true)}
        {number('engine_cc', 'Engine (cc)')}
        {number('power_bhp', 'Power (bhp)', true)}
        {number('torque_nm', 'Torque (Nm)', true)}
        {number('seats', 'Seats')}
        {number('boot_litres', 'Boot space (litres)')}
        {number('fuel_tank_litres', 'Fuel tank (litres)')}
        <Field label="Gearbox">
          <Input value={form.gearbox_type} maxLength={40} placeholder="e.g. 5-speed manual" onChange={(e) => set('gearbox_type', e.target.value)} />
        </Field>
        <Field label="Emission standard">
          <Input value={form.emission_norm} maxLength={20} placeholder="e.g. BS6" onChange={(e) => set('emission_norm', e.target.value)} />
        </Field>
      </div>

      <div>
        <h3 className="text-sm font-semibold">Features</h3>
        <p className="text-xs text-muted">Add several at once with commas. Tick &quot;Show first&quot; for the ones buyers should see before they open the full list.</p>
      </div>
      {CATEGORIES.map((c) => (
        <div key={c.key} className="space-y-2">
          <p className="text-sm font-medium">{c.label}</p>
          <ul className="divide-y divide-line">
            {features.map(
              (f, i) =>
                f.category === c.key && (
                  <li key={f.name} className="flex items-center gap-3 py-1.5 text-sm">
                    <span className="min-w-0 flex-1 break-words">{f.name}</span>
                    <label className="flex shrink-0 items-center gap-1.5 text-xs">
                      <input type="checkbox" className="h-4 w-4" checked={f.is_top} aria-label={`Show ${f.name} first`} onChange={(e) => change(features.map((x, n) => (n === i ? { ...x, is_top: e.target.checked } : x)))} />
                      Show first
                    </label>
                    <button type="button" className="shrink-0 p-1 text-xs font-semibold text-red-600" aria-label={`Remove ${f.name}`} onClick={() => change(features.filter((_, n) => n !== i))}>
                      Remove
                    </button>
                  </li>
                ),
            )}
          </ul>
          <form
            className="flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              change(withTyped(features, c.key));
              setAdding({ ...adding, [c.key]: '' });
            }}
          >
            <Input
              value={adding[c.key] ?? ''}
              placeholder={c.example}
              aria-label={`Add ${c.label.toLowerCase()} features`}
              onChange={(e) => {
                setDone(false);
                setAdding({ ...adding, [c.key]: e.target.value });
              }}
            />
            <Button type="submit" variant="secondary" disabled={!adding[c.key]?.trim()}>
              Add
            </Button>
          </form>
        </div>
      ))}

      {error && <Alert>{error}</Alert>}
      {conflict && (
        <Button variant="secondary" onClick={() => void load()}>
          Load the latest details (your changes here are lost)
        </Button>
      )}
      {done && <Alert kind="success">Car details saved.</Alert>}
      <Button className="w-full" disabled={busy} onClick={() => void save()}>
        {busy ? 'Saving…' : 'Save car details'}
      </Button>
    </Card>
  );
}
