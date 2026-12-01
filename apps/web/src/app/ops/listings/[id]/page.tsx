'use client';

import type { ListingAdminView } from '@trust-drive/contracts';
import { formatINR } from '@trust-drive/domain';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { Alert, Button, Card, Field, Input, Spinner, StatusBadge } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { useSession } from '@/lib/session';

/** Private inspection photo, loaded through a short-lived signed URL. */
function PrivatePhoto({ mediaId, label }: { mediaId: string; label: string }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    api<{ data: { url: string } }>(`/media/${mediaId}/url`).then((r) => setUrl(r.data.url)).catch(() => {});
  }, [mediaId]);
  return url ? (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={url} alt={label} className="h-full w-full object-cover" />
  ) : (
    <div className="flex h-full items-center justify-center text-xs text-muted">{label}</div>
  );
}

export default function ListingDetailPage() {
  const { id } = useParams<{ id: string }>();
  const { me } = useSession();
  const [l, setL] = useState<ListingAdminView | null>(null);
  const [chosen, setChosen] = useState<string[]>([]);
  const [platesChecked, setPlatesChecked] = useState(false);
  const [price, setPrice] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const canPrice = !!me?.permissions.includes('listing.price.manage');

  const load = useCallback(async () => {
    try {
      const r = (await api<{ data: ListingAdminView }>(`/ops/listings/${id}`)).data;
      setL(r);
      setChosen(r.photos.length ? r.photos.map((p) => p.media_id) : r.candidate_photos.slice(0, 8).map((p) => p.media_id));
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [id]);
  useEffect(() => {
    void load();
  }, [load]);

  async function run(fn: () => Promise<{ data: ListingAdminView }>) {
    setBusy(true);
    setError(null);
    try {
      setL((await fn()).data);
      setPrice('');
      setReason('');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  if (!l) return error ? <Alert>{error}</Alert> : <Spinner />;
  const toggle = (mid: string) => setChosen((c) => (c.includes(mid) ? c.filter((x) => x !== mid) : [...c, mid]));

  return (
    <div className="space-y-4">
      <Link href="/ops/listings" className="text-sm text-brand-600">
        ← Listings
      </Link>
      <Card className="space-y-1">
        <div className="flex items-center justify-between">
          <h1 className="text-lg font-bold">{l.title}</h1>
          <StatusBadge status={l.status} />
        </div>
        <p className="text-sm text-muted">
          {l.listing_number} · {formatINR(l.price_paise)}
          {l.published_at ? ` · live since ${new Date(l.published_at).toLocaleDateString('en-IN')}` : ''}
        </p>
        {(l.status === 'published' || l.status === 'reserved') && (
          <Link href={`/cars/${l.slug}`} className="text-sm font-semibold text-brand-600">
            View public page →
          </Link>
        )}
      </Card>
      {error && <Alert>{error}</Alert>}

      {l.status === 'draft' ? (
        <Card className="space-y-3">
          <h2 className="font-semibold">Choose photos ({chosen.length} selected, 4–30)</h2>
          <p className="text-xs text-muted">Order follows your selection; the first is the cover. Documents, number plates and keys are never offered.</p>
          <ul className="grid grid-cols-3 gap-2 sm:grid-cols-4">
            {l.candidate_photos.map((p) => {
              const idx = chosen.indexOf(p.media_id);
              return (
                <li key={p.media_id}>
                  <button onClick={() => toggle(p.media_id)} className={`relative block aspect-[4/3] w-full overflow-hidden rounded-lg border-2 ${idx >= 0 ? 'border-brand-500' : 'border-line opacity-60'}`} aria-pressed={idx >= 0}>
                    <PrivatePhoto mediaId={p.media_id} label={p.label} />
                    {idx >= 0 && <span className="absolute left-1 top-1 rounded-full bg-brand-500 px-1.5 text-xs font-bold text-white">{idx + 1}</span>}
                  </button>
                  <p className="mt-0.5 truncate text-xs capitalize text-muted">{p.label}</p>
                </li>
              );
            })}
          </ul>
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1 h-4 w-4" checked={platesChecked} onChange={(e) => setPlatesChecked(e.target.checked)} />
            <span>I checked every selected photo: no number plate or personal document is readable.</span>
          </label>
          <Button
            className="w-full"
            disabled={busy || !platesChecked || chosen.length < 4 || chosen.length > 30}
            onClick={() => run(() => api(`/ops/listings/${id}/publish`, { method: 'POST', json: { version: l.version, photo_media_ids: chosen, plates_checked: true } }))}
          >
            Publish listing
          </Button>
        </Card>
      ) : (
        l.photos.length > 0 && (
          <div className="flex gap-2 overflow-x-auto">
            {l.photos.map((p) => (
              // eslint-disable-next-line @next/next/no-img-element
              <img key={p.media_id} src={p.url} alt={p.label ?? ''} className="h-20 w-28 shrink-0 rounded-lg object-cover" />
            ))}
          </div>
        )
      )}

      {canPrice && (l.status === 'draft' || l.status === 'published') && (
        <Card className="space-y-3">
          <h2 className="font-semibold">Change price</h2>
          <Field label="New price (₹)">
            <Input inputMode="numeric" value={price} onChange={(e) => setPrice(e.target.value.replace(/\D/g, ''))} />
          </Field>
          <Field label="Reason">
            <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Market check: 3 comparable cars" />
          </Field>
          <Button
            variant="secondary"
            disabled={busy || !price || reason.trim().length < 3}
            onClick={() => run(() => api(`/ops/listings/${id}/price`, { method: 'POST', json: { version: l.version, price_paise: Number(price) * 100, reason } }))}
          >
            Update price
          </Button>
        </Card>
      )}

      {(l.status === 'draft' || l.status === 'published') && (
        <Button
          variant="danger"
          disabled={busy}
          onClick={() => {
            const why = prompt('Why is this listing being withdrawn?');
            if (why && why.trim().length >= 3) void run(() => api(`/ops/listings/${id}/withdraw`, { method: 'POST', json: { version: l.version, reason: why.trim() } }));
          }}
        >
          Withdraw listing
        </Button>
      )}
    </div>
  );
}
