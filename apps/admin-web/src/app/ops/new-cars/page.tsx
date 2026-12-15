'use client';

import type { IntakeCarOpsView } from '@trust-drive/contracts';
import { formatINR } from '@trust-drive/domain';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { Alert, Button, Card, Field, Input, Select, Spinner, StatusBadge } from '@trust-drive/web-kit/ui';
import { api, errorMessage } from '@trust-drive/web-kit/api';
import { PhotoGrid } from '@trust-drive/web-kit/photo-grid';
import { useSession } from '@trust-drive/web-kit/session';

type Hub = { id: string; name: string; city: string };
const FILTERS = [
  ['submitted', 'To check'],
  ['sent_back', 'Sent back'],
  ['approved', 'Approved'],
  ['rejected', 'Rejected'],
] as const;
const ANSWER = { ok: 'Good', minor: 'Average', major: 'Poor' } as const;
const TONE = { ok: 'text-emerald-700', minor: 'text-amber-700', major: 'font-semibold text-red-700' } as const;

/** Cars inspectors added in the field. Approving one makes it stock, ready for a dealer auction. */
export default function NewCarsPage() {
  const [status, setStatus] = useState<string>('submitted');
  const [cars, setCars] = useState<IntakeCarOpsView[] | null>(null);
  const [hubs, setHubs] = useState<Hub[]>([]);
  const [openId, setOpenId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      setCars((await api<{ data: IntakeCarOpsView[] }>(`/ops/intake-cars?status=${status}`)).data);
    } catch (err) {
      setError(errorMessage(err));
      setCars([]);
    }
  }, [status]);
  useEffect(() => {
    setCars(null);
    void load();
  }, [load]);
  useEffect(() => {
    api<{ data: Hub[] }>('/public/hubs')
      .then((r) => setHubs(r.data))
      .catch((err) => setError(errorMessage(err)));
  }, []);

  const open = cars?.find((c) => c.id === openId) ?? null;
  return (
    <div className="space-y-3">
      <h1 className="text-xl font-bold">New cars</h1>
      <p className="text-sm text-muted">Cars added by inspectors. An approved car becomes stock and can go to a dealer auction.</p>
      <div className="flex flex-wrap gap-2">
        {FILTERS.map(([value, label]) => (
          <button
            key={value}
            type="button"
            aria-pressed={status === value}
            onClick={() => {
              setStatus(value);
              setOpenId(null);
            }}
            className={`min-h-11 rounded-full border px-4 text-sm ${status === value ? 'border-brand-500 bg-brand-50 font-semibold text-brand-700' : 'border-line bg-surface'}`}
          >
            {label}
          </button>
        ))}
      </div>
      {error && <Alert>{error}</Alert>}
      {open ? (
        <Review
          key={`${open.id}:${open.version}`}
          car={open}
          hubs={hubs}
          onClose={() => setOpenId(null)}
          onChanged={(car) => setCars((list) => list?.map((c) => (c.id === car.id ? car : c)) ?? null)}
          onBack={() => {
            setOpenId(null);
            void load();
          }}
        />
      ) : cars === null ? (
        <Spinner />
      ) : cars.length === 0 ? (
        <Card className="text-sm text-muted">Nothing here.</Card>
      ) : (
        <ul className="space-y-2">
          {cars.map((c) => (
            <li key={c.id}>
              <button type="button" onClick={() => setOpenId(c.id)} className="block w-full text-left">
                <Card className="space-y-1 hover:border-brand-500">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold">{c.title}</span>
                    <span className="font-mono text-sm">{c.registration}</span>
                  </div>
                  <p className="text-xs text-muted">
                    {c.km.toLocaleString('en-IN')} km · {c.fuel} · {c.city} · by {c.inspector_name ?? 'inspector'} · {new Date(c.submitted_at).toLocaleString('en-IN')}
                  </p>
                </Card>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Review({ car, hubs, onClose, onChanged, onBack }: { car: IntakeCarOpsView; hubs: Hub[]; onClose: () => void; onChanged: (c: IntakeCarOpsView) => void; onBack: () => void }) {
  const { me } = useSession();
  const local = hubs.filter((h) => h.city === car.city);
  const [hub, setHub] = useState('');
  const [price, setPrice] = useState('');
  const [notes, setNotes] = useState(car.notes ?? '');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A city with one hub needs no choice.
  const hubId = hub || (local.length === 1 ? local[0]!.id : '');

  async function act(action: 'approve' | 'send-back' | 'reject', json: object) {
    setBusy(true);
    setError(null);
    try {
      onChanged((await api<{ data: IntakeCarOpsView }>(`/ops/intake-cars/${car.id}/${action}`, { method: 'POST', json: { version: car.version, ...json } })).data);
      if (action !== 'approve') onBack();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="space-y-4">
      <div className="flex items-start justify-between gap-2">
        <div>
          <h2 className="text-lg font-bold">{car.title}</h2>
          <p className="font-mono text-sm">{car.registration}</p>
        </div>
        <div className="flex items-center gap-2">
          <StatusBadge status={car.status} />
          <Button variant="ghost" onClick={car.status === 'approved' ? onBack : onClose}>
            Close
          </Button>
        </div>
      </div>
      <p className="text-sm">
        {car.km.toLocaleString('en-IN')} km · {car.fuel} · {car.transmission} · {car.city}
        {car.location && (
          <>
            {' · '}
            <a className="font-semibold text-brand-600" href={`https://www.google.com/maps?q=${car.location.lat},${car.location.lng}`} target="_blank" rel="noreferrer">
              Where it was checked
            </a>
          </>
        )}
      </p>
      <dl className="grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
        {car.questions.map((q) => {
          const answer = car.condition[q.code];
          return (
            <div key={q.code} className="flex justify-between gap-2 border-b border-line py-1">
              <dt>{q.label}</dt>
              <dd className={answer ? TONE[answer] : ''}>{answer ? ANSWER[answer] : 'Not answered'}</dd>
            </div>
          );
        })}
      </dl>
      <p className="text-sm">
        <span className="font-semibold">Inspector’s notes:</span> {car.notes ?? 'none'}
      </p>
      <p className="text-sm">
        <span className="font-semibold">Inspector’s price idea:</span> {car.price_idea_paise ? formatINR(car.price_idea_paise) : 'none'}
      </p>
      {car.office_note && <Alert kind="info">Message to the inspector: {car.office_note}</Alert>}
      <PhotoGrid title="Photos" photos={car.photos.map((p) => ({ media_id: p.media_id, label: p.label }))} />
      {error && <Alert>{error}</Alert>}

      {car.status === 'approved' && (
        <Alert kind="success">
          <p>
            This car is in stock{car.purchase_price_paise ? `, bought for ${formatINR(car.purchase_price_paise)}` : ''}. Approve its photos under Plate masking so dealers can see the front and back.
          </p>
          <div className="flex flex-wrap gap-4 pt-2 font-semibold">
            {me?.permissions.includes('auction.manage') && <Link href={`/ops/auctions/new?unit=${car.inventory_unit_id}`}>Start an auction</Link>}
            {me?.permissions.includes('media.plate_mask.review') && <Link href="/ops/plate-masks">Plate masking</Link>}
          </div>
        </Alert>
      )}

      {car.status === 'submitted' && (
        <section className="space-y-3 border-t border-line pt-4">
          <h3 className="font-semibold">Approve</h3>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Price we pay for the car (₹)" hint="Saved as the cost of this car.">
              <Input inputMode="numeric" value={price} onChange={(e) => setPrice(e.target.value.replace(/\D/g, '').slice(0, 9))} />
            </Field>
            <Field label="Hub where the car is">
              <Select value={hubId} onChange={(e) => setHub(e.target.value)}>
                <option value="">Choose a hub…</option>
                {hubs.map((h) => (
                  <option key={h.id} value={h.id}>
                    {h.name} · {h.city}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
          <Field label="Notes dealers will read" hint="No names, phone numbers or number plate.">
            <textarea value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={1000} rows={3} className="block w-full rounded-xl border border-line bg-surface px-3 py-2 text-base" />
          </Field>
          <Button disabled={busy || !hubId || Number(price) < 1} onClick={() => act('approve', { hub_id: hubId, purchase_price_paise: Number(price) * 100, dealer_notes: notes.trim() })}>
            Approve and add to stock
          </Button>
        </section>
      )}

      {(car.status === 'submitted' || car.status === 'sent_back') && (
        <section className="space-y-3 border-t border-line pt-4">
          <h3 className="font-semibold">{car.status === 'submitted' ? 'Or ask the inspector to fix something' : 'Waiting for the inspector'}</h3>
          <Field label="Message to the inspector">
            <Input value={message} maxLength={500} onChange={(e) => setMessage(e.target.value)} placeholder="Take the front photo again" />
          </Field>
          <div className="flex flex-wrap gap-2">
            {car.status === 'submitted' && (
              <Button variant="secondary" disabled={busy || message.trim().length < 3} onClick={() => act('send-back', { note: message.trim() })}>
                Send back
              </Button>
            )}
            <Button variant="danger" disabled={busy || message.trim().length < 3} onClick={() => act('reject', { note: message.trim() })}>
              Do not buy this car
            </Button>
          </div>
        </section>
      )}
    </Card>
  );
}
