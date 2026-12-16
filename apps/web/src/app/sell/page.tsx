'use client';

import type { CityView, SellRequestResult } from '@trust-drive/contracts';
import { isValidRegistration, normalizeRegistration } from '@trust-drive/domain';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState, type FormEvent } from 'react';
import { Alert, Button, Card, Field, Input, Select, Spinner } from '@trust-drive/web-kit/ui';
import { api, errorMessage } from '@trust-drive/web-kit/api';
import { useSession } from '@trust-drive/web-kit/session';

export default function SellPage() {
  const router = useRouter();
  const { me, loading } = useSession();
  const [cities, setCities] = useState<CityView[]>([]);
  const [registration, setRegistration] = useState('');
  const [km, setKm] = useState('');
  const [city, setCity] = useState('');
  const [price, setPrice] = useState('');
  // One idempotency key per filled-in form: retries after a network error can't create duplicates.
  const [idempotencyKey, setIdempotencyKey] = useState(() => crypto.randomUUID());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<SellRequestResult | null>(null);

  useEffect(() => {
    api<{ data: CityView[] }>('/public/cities')
      .then((r) => setCities(r.data))
      .catch(() => setError('Could not load cities'));
  }, []);

  useEffect(() => {
    if (!loading && !me) router.replace('/login?next=/sell');
  }, [loading, me, router]);

  if (loading || !me) return <Spinner />;

  const normalized = normalizeRegistration(registration);
  const regValid = isValidRegistration(normalized);

  function edit<T>(setter: (v: T) => void) {
    return (v: T) => {
      setter(v);
      setIdempotencyKey(crypto.randomUUID()); // content changed → it's a new request
    };
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await api<{ data: SellRequestResult }>('/me/sell-requests', {
        method: 'POST',
        idempotencyKey,
        json: {
          registration: normalized,
          km_driven: Number(km),
          city_slug: city,
          ...(price ? { expected_price_paise: Math.round(Number(price) * 100) } : {}),
        },
      });
      setResult(res.data);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  if (result) {
    return (
      <div className="mx-auto max-w-md space-y-4 pt-4">
        <h1 className="text-2xl font-bold">Request received</h1>
        <Card className="space-y-2">
          <p className="text-sm text-muted">Reference</p>
          <p className="font-mono text-lg font-semibold">{result.case_number}</p>
          <p className="text-sm">
            {result.outcome === 'created'
              ? 'Our team will call you shortly to schedule a free inspection.'
              : 'We already have a request for this car. We have added your details to it and our team will be in touch.'}
          </p>
        </Card>
        <Link href="/my-vehicles" className="block text-center text-sm font-semibold text-brand-600">
          View my vehicles
        </Link>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-md space-y-4">
      <h1 className="text-2xl font-bold">Sell your car</h1>
      <Card className="space-y-2 text-sm">
        <p className="font-semibold">Two ways to sell</p>
        <p>
          <span className="font-semibold">Sell to Trust Drive.</span> We inspect your car for free and make you an offer. If you accept, we buy it
          and pay you. This is the fastest way.
        </p>
        <p>
          <span className="font-semibold">List with TrustDrive.</span> You add 20 photos. We verify and inspect the car, agree a price with you, and
          show it to buyers. You may get more money, but it takes longer.
        </p>
      </Card>
      <Link href="/sell/listing">
        <Card className="space-y-1 border-brand-500 hover:bg-brand-50">
          <p className="font-semibold text-brand-700">List with TrustDrive →</p>
          <p className="text-sm text-muted">Add your car’s details and 20 photos. We verify and inspect it, agree the price with you, and list it for buyers.</p>
        </Card>
      </Link>
      <p className="text-center text-xs font-semibold uppercase tracking-wide text-muted">or get a direct offer from Trust Drive</p>
      <Card>
        <form onSubmit={submit} className="space-y-4">
          <Field
            label="Registration number"
            hint="As on your RC, e.g. KA05MN1234"
            error={registration && !regValid ? 'That does not look like a valid registration number' : null}
          >
            <Input
              value={registration}
              onChange={(e) => edit(setRegistration)(e.target.value.toUpperCase())}
              autoCapitalize="characters"
              autoComplete="off"
              placeholder="KA 05 MN 1234"
              required
            />
          </Field>
          <Field label="Kilometres driven">
            <Input inputMode="numeric" value={km} onChange={(e) => edit(setKm)(e.target.value.replace(/\D/g, ''))} placeholder="42000" required />
          </Field>
          <Field label="City">
            <Select value={city} onChange={(e) => edit(setCity)(e.target.value)} required>
              <option value="">Select city</option>
              {cities.map((c) => (
                <option key={c.slug} value={c.slug}>
                  {c.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Expected price (₹, optional)">
            <Input inputMode="numeric" value={price} onChange={(e) => edit(setPrice)(e.target.value.replace(/\D/g, ''))} placeholder="650000" />
          </Field>
          {error && <Alert>{error}</Alert>}
          <Button type="submit" className="w-full" disabled={busy || !regValid || !km || !city}>
            {busy ? 'Submitting…' : 'Get my free inspection'}
          </Button>
          <p className="text-xs text-muted">
            By continuing you agree to be contacted about your car. Photos and documents are collected during the inspection.
          </p>
        </form>
      </Card>
    </div>
  );
}
