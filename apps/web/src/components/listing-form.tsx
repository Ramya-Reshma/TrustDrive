'use client';

import type { CityView, MakeView, ModelView, SellerSubmissionView } from '@trust-drive/contracts';
import { isValidRegistration, normalizeRegistration, OWNER_NUMBERS, ownerLabel, SELLER_PHOTO_POLICY, SELLER_PHOTO_SLOTS, VEHICLE_FUELS } from '@trust-drive/domain';
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Alert, Button, Card, Field, Input, Select } from '@trust-drive/web-kit/ui';
import { api, ApiRequestError, errorMessage } from '@trust-drive/web-kit/api';
import { uploadFile } from '@trust-drive/web-kit/upload';

type SlotState =
  | { state: 'empty' }
  | { state: 'uploading'; preview: string }
  | { state: 'ready'; mediaId: string; preview: string | null }
  | { state: 'error'; message: string; preview: string | null };

export interface ListingFormValues {
  registration?: string;
  seller_name: string;
  contact_phone: string;
  make_id: string;
  model_id: string;
  mfg_year: number;
  km_driven: number;
  owner_number: number;
  fuel: string;
  city_slug: string;
  expected_price_paise: number;
  photos: { slot: string; media_id: string }[];
}

const FUEL_LABEL: Record<string, string> = { petrol: 'Petrol', diesel: 'Diesel', cng: 'CNG', electric: 'Electric', hybrid: 'Hybrid' };
const thisYear = new Date().getFullYear();

/**
 * The seller's verified-listing form: car details, expected price and the 20 required photos. Each photo uploads as
 * soon as it is chosen (original file, unchanged) and can be replaced or removed before sending. Used for a new
 * submission and, with `initial`, for corrections the admin asked for.
 */
export function ListingForm({
  initial,
  submitLabel,
  onSubmit,
}: {
  initial?: SellerSubmissionView;
  submitLabel: string;
  onSubmit: (values: ListingFormValues) => Promise<void>;
}) {
  const editing = !!initial;
  const [cities, setCities] = useState<CityView[]>([]);
  const [makes, setMakes] = useState<MakeView[]>([]);
  const [models, setModels] = useState<ModelView[]>([]);
  const [registration, setRegistration] = useState(initial?.registration ?? '');
  const [sellerName, setSellerName] = useState(initial?.seller_name ?? '');
  const [phone, setPhone] = useState(initial ? initial.contact_phone.replace(/^\+91/, '') : '');
  const [makeId, setMakeId] = useState(initial?.make_id ?? '');
  const [modelId, setModelId] = useState(initial?.model_id ?? '');
  const [year, setYear] = useState(initial ? String(initial.mfg_year) : '');
  const [km, setKm] = useState(initial ? String(initial.km_driven) : '');
  const [owner, setOwner] = useState(initial ? String(initial.owner_number) : '');
  const [fuel, setFuel] = useState(initial?.fuel ?? '');
  const [city, setCity] = useState(initial?.city_slug ?? '');
  const [price, setPrice] = useState(initial ? String(initial.expected_price_paise / 100) : '');
  const [slots, setSlots] = useState<Record<string, SlotState>>(() =>
    Object.fromEntries(
      SELLER_PHOTO_SLOTS.map((s) => {
        const p = initial?.photos.find((x) => x.slot === s.code);
        return [s.code, p ? { state: 'ready', mediaId: p.media_id, preview: null } : { state: 'empty' }];
      }),
    ),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [problems, setProblems] = useState<string[]>([]);
  const objectUrls = useRef<string[]>([]);

  useEffect(() => {
    api<{ data: CityView[] }>('/public/cities').then((r) => setCities(r.data)).catch(() => setError('Could not load cities'));
    api<{ data: MakeView[] }>('/public/catalog/makes').then((r) => setMakes(r.data)).catch(() => setError('Could not load car makes'));
    return () => objectUrls.current.forEach((u) => URL.revokeObjectURL(u));
  }, []);

  const makeSlug = makes.find((m) => m.id === makeId)?.slug;
  useEffect(() => {
    if (!makeSlug) return setModels([]);
    api<{ data: ModelView[] }>(`/public/catalog/makes/${makeSlug}/models`).then((r) => setModels(r.data)).catch(() => setModels([]));
  }, [makeSlug]);

  // Existing photos (when correcting) are shown from short-lived signed links.
  useEffect(() => {
    if (!initial) return;
    for (const p of initial.photos) {
      api<{ data: { url: string } }>(`/media/${p.media_id}/url`)
        .then((r) =>
          setSlots((s) => {
            const cur = s[p.slot];
            return cur?.state === 'ready' && cur.mediaId === p.media_id ? { ...s, [p.slot]: { ...cur, preview: r.data.url } } : s;
          }),
        )
        .catch(() => undefined);
    }
  }, [initial]);

  async function choose(slot: string, file: File | undefined) {
    if (!file) return;
    if (!(SELLER_PHOTO_POLICY.mimes as readonly string[]).includes(file.type)) {
      setSlots((s) => ({ ...s, [slot]: { state: 'error', message: 'Use a JPEG, PNG or WebP photo', preview: null } }));
      return;
    }
    if (file.size > SELLER_PHOTO_POLICY.maxBytes) {
      setSlots((s) => ({ ...s, [slot]: { state: 'error', message: 'Photo is larger than 10 MB', preview: null } }));
      return;
    }
    const preview = URL.createObjectURL(file);
    objectUrls.current.push(preview);
    setSlots((s) => ({ ...s, [slot]: { state: 'uploading', preview } }));
    try {
      const mediaId = await uploadFile(file, 'seller_photo');
      setSlots((s) => ({ ...s, [slot]: { state: 'ready', mediaId, preview } }));
    } catch (e) {
      setSlots((s) => ({ ...s, [slot]: { state: 'error', message: errorMessage(e), preview } }));
    }
  }

  const ready = useMemo(() => SELLER_PHOTO_SLOTS.filter((s) => slots[s.code]?.state === 'ready').length, [slots]);
  const uploading = Object.values(slots).some((s) => s.state === 'uploading');
  const normalized = normalizeRegistration(registration);
  const regValid = editing || isValidRegistration(normalized);
  const yearNum = Number(year);
  const filled =
    regValid && sellerName.trim().length >= 2 && phone.replace(/\D/g, '').length >= 10 && makeId && modelId && yearNum >= 1980 && yearNum <= thisYear && km && owner && fuel && city && Number(price) > 0;
  const complete = filled && ready === SELLER_PHOTO_POLICY.count && !uploading;

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!complete) return;
    setBusy(true);
    setError(null);
    setProblems([]);
    try {
      await onSubmit({
        ...(editing ? {} : { registration: normalized }),
        seller_name: sellerName.trim(),
        contact_phone: phone.replace(/\D/g, '').slice(-10),
        make_id: makeId,
        model_id: modelId,
        mfg_year: yearNum,
        km_driven: Number(km),
        owner_number: Number(owner),
        fuel,
        city_slug: city,
        expected_price_paise: Math.round(Number(price) * 100),
        photos: SELLER_PHOTO_SLOTS.map((s) => ({ slot: s.code, media_id: (slots[s.code] as { mediaId: string }).mediaId })),
      });
    } catch (err) {
      setError(errorMessage(err));
      if (err instanceof ApiRequestError) {
        const details = err.details as { problems?: string[] } | undefined;
        if (details?.problems) setProblems(details.problems);
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="space-y-4">
      <Card className="space-y-4">
        <h2 className="font-semibold">Your details</h2>
        <Field label="Your name">
          <Input value={sellerName} onChange={(e) => setSellerName(e.target.value)} autoComplete="name" required />
        </Field>
        <Field label="Contact number" hint="We call you on this number about the car">
          <Input inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value.replace(/[^\d+]/g, ''))} placeholder="98765 43210" autoComplete="tel" required />
        </Field>
      </Card>

      <Card className="space-y-4">
        <h2 className="font-semibold">The car</h2>
        {editing ? (
          <p className="text-sm">
            <span className="text-muted">Registration</span> <span className="font-mono font-semibold">{initial!.registration}</span>
          </p>
        ) : (
          <Field label="Registration number" hint="As on your RC, e.g. TN 01 AB 1234" error={registration && !regValid ? 'That does not look like a valid registration number' : null}>
            <Input value={registration} onChange={(e) => setRegistration(e.target.value.toUpperCase())} autoCapitalize="characters" autoComplete="off" placeholder="TN 01 AB 1234" required />
          </Field>
        )}
        <div className="grid grid-cols-2 gap-3">
          <Field label="Make">
            <Select
              value={makeId}
              onChange={(e) => {
                setMakeId(e.target.value);
                setModelId('');
              }}
              required
            >
              <option value="">Select</option>
              {makes.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Model">
            <Select value={modelId} onChange={(e) => setModelId(e.target.value)} disabled={!makeId} required>
              <option value="">Select</option>
              {models.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Manufacturing year" error={year && (yearNum < 1980 || yearNum > thisYear) ? `Between 1980 and ${thisYear}` : null}>
            <Input inputMode="numeric" value={year} onChange={(e) => setYear(e.target.value.replace(/\D/g, '').slice(0, 4))} placeholder="2019" required />
          </Field>
          <Field label="Kilometres driven">
            <Input inputMode="numeric" value={km} onChange={(e) => setKm(e.target.value.replace(/\D/g, '').slice(0, 7))} placeholder="42000" required />
          </Field>
          <Field label="Ownership">
            <Select value={owner} onChange={(e) => setOwner(e.target.value)} required>
              <option value="">Select</option>
              {OWNER_NUMBERS.map((n) => (
                <option key={n} value={n}>
                  {ownerLabel(n)}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Fuel">
            <Select value={fuel} onChange={(e) => setFuel(e.target.value)} required>
              <option value="">Select</option>
              {VEHICLE_FUELS.map((f) => (
                <option key={f} value={f}>
                  {FUEL_LABEL[f]}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        <Field label="City where the car is">
          <Select value={city} onChange={(e) => setCity(e.target.value)} required>
            <option value="">Select city</option>
            {cities.map((c) => (
              <option key={c.slug} value={c.slug}>
                {c.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Expected amount (₹)" hint="What you would like for the car. We agree the final amount with you after the inspection.">
          <Input inputMode="numeric" value={price} onChange={(e) => setPrice(e.target.value.replace(/\D/g, ''))} placeholder="650000" required />
        </Field>
      </Card>

      <Card className="space-y-3">
        <div className="flex items-baseline justify-between gap-2">
          <h2 className="font-semibold">Photos</h2>
          <span className={`text-sm font-semibold ${ready === SELLER_PHOTO_POLICY.count ? 'text-emerald-700' : 'text-muted'}`}>
            {ready} of {SELLER_PHOTO_POLICY.count}
          </span>
        </div>
        <p className="text-xs text-muted">All 20 are needed. JPEG, PNG or WebP, up to 10 MB each. We keep your original photos exactly as you send them.</p>
        <ul className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {SELLER_PHOTO_SLOTS.map((s) => (
            <PhotoSlot key={s.code} label={s.label} state={slots[s.code]!} onChoose={(f) => choose(s.code, f)} onRemove={() => setSlots((x) => ({ ...x, [s.code]: { state: 'empty' } }))} />
          ))}
        </ul>
      </Card>

      {error && (
        <Alert>
          {error}
          {problems.length > 1 && (
            <ul className="mt-1 list-disc pl-5">
              {problems.slice(1).map((p) => (
                <li key={p}>{p}</li>
              ))}
            </ul>
          )}
        </Alert>
      )}
      <Button type="submit" className="w-full" disabled={busy || !complete}>
        {busy ? 'Sending…' : uploading ? 'Uploading photos…' : !filled ? 'Fill in all the details' : ready < SELLER_PHOTO_POLICY.count ? `Add ${SELLER_PHOTO_POLICY.count - ready} more photo(s)` : submitLabel}
      </Button>
    </form>
  );
}

function PhotoSlot({ label, state, onChoose, onRemove }: { label: string; state: SlotState; onChoose: (f: File | undefined) => void; onRemove: () => void }) {
  const input = useRef<HTMLInputElement>(null);
  const preview = state.state === 'empty' ? null : state.preview;
  return (
    <li className="space-y-1">
      <button
        type="button"
        onClick={() => input.current?.click()}
        className={`relative flex aspect-[4/3] w-full items-center justify-center overflow-hidden rounded-xl border text-xs ${
          state.state === 'error' ? 'border-red-300 bg-red-50 text-red-700' : state.state === 'ready' ? 'border-emerald-300' : 'border-dashed border-line bg-canvas text-muted'
        }`}
        aria-label={`${state.state === 'empty' ? 'Add' : 'Replace'} photo: ${label}`}
      >
        {/* eslint-disable-next-line @next/next/no-img-element -- local preview or signed link */}
        {preview ? <img src={preview} alt="" className="h-full w-full object-cover" /> : <span className="px-2 text-center">+ Add photo</span>}
        {state.state === 'uploading' && <span className="absolute inset-0 flex items-center justify-center bg-white/70 font-semibold text-ink">Uploading…</span>}
        {state.state === 'ready' && <span className="absolute right-1 top-1 rounded-full bg-emerald-600 px-1.5 text-[10px] font-bold text-white">✓</span>}
      </button>
      <input ref={input} type="file" accept="image/jpeg,image/png,image/webp" className="hidden" onChange={(e) => (onChoose(e.target.files?.[0]), (e.target.value = ''))} />
      <div className="flex items-center justify-between gap-1">
        <span className="truncate text-xs font-medium">{label}</span>
        {state.state !== 'empty' && state.state !== 'uploading' && (
          <button type="button" onClick={onRemove} className="shrink-0 text-xs font-semibold text-red-600">
            Remove
          </button>
        )}
      </div>
      {state.state === 'error' && <p className="text-xs text-red-600">{state.message}</p>}
    </li>
  );
}
