'use client';

import type { ListingAdminView } from '@trust-drive/contracts';
import { formatINR } from '@trust-drive/domain';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { Alert, Button, Card, Field, Input, Spinner, StatusBadge } from '@trust-drive/web-kit/ui';
import { api, errorMessage } from '@trust-drive/web-kit/api';
import { uploadFile } from '@trust-drive/web-kit/upload';
import { useSession } from '@trust-drive/web-kit/session';
import { CarDetailsCard } from '@/components/car-details-card';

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

function OwnerSaleCard({ listing, busy, run }: { listing: ListingAdminView; busy: boolean; run: (fn: () => Promise<{ data: ListingAdminView }>) => Promise<void> }) {
  const [phone, setPhone] = useState('');
  const [name, setName] = useState('');
  const [price, setPrice] = useState('');
  const [file, setFile] = useState<File | null>(null);
  return (
    <Card className="space-y-2">
      <h2 className="font-semibold">Record the owner&apos;s sale</h2>
      <p className="text-xs text-muted">When the owner sells to a buyer who found the car through us: the buyer pays the owner directly; we invoice the success fee.</p>
      <Field label="Buyer's mobile">
        <Input inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} />
      </Field>
      <Field label="Buyer's name">
        <Input value={name} onChange={(e) => setName(e.target.value)} />
      </Field>
      <Field label="Sale price (₹)">
        <Input inputMode="numeric" value={price} onChange={(e) => setPrice(e.target.value.replace(/\D/g, ''))} />
      </Field>
      <Field label="Signed transfer form (Form 29/30)" hint="PDF or photo">
        <input type="file" accept="application/pdf,image/*" className="block w-full text-sm" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
      </Field>
      <Button
        className="w-full"
        disabled={busy || phone.length < 10 || name.trim().length < 2 || !price || !file}
        onClick={() =>
          run(async () => {
            const mediaId = await uploadFile(file!, 'vehicle_document');
            return api(`/ops/listings/${listing.id}/owner-sale`, {
              method: 'POST',
              json: { version: listing.version, buyer_phone: phone, buyer_name: name.trim(), sale_price_paise: Number(price) * 100, transfer_media_id: mediaId },
            });
          })
        }
      >
        Mark sold by owner
      </Button>
    </Card>
  );
}

function TradePurchaseCard({ listing, busy, run }: { listing: ListingAdminView; busy: boolean; run: (fn: () => Promise<{ data: ListingAdminView }>) => Promise<void> }) {
  const tp = listing.trade_purchase!;
  const [km, setKm] = useState('');
  const [ref, setRef] = useState('');
  return (
    <Card className="space-y-2">
      <div className="flex items-center justify-between">
        <h2 className="font-semibold">Dealer purchase {tp.purchase_number}</h2>
        <StatusBadge status={tp.status} />
      </div>
      <p className="text-sm">
        <span className="font-semibold">{tp.dealer}</span> · {formatINR(tp.price_paise)} + premium {formatINR(tp.buyer_premium_paise)}
      </p>
      {tp.status === 'committed' && (
        <>
          <Field label="Odometer at handover (km)">
            <Input inputMode="numeric" value={km} onChange={(e) => setKm(e.target.value.replace(/\D/g, ''))} />
          </Field>
          <Field label="Payment reference">
            <Input value={ref} onChange={(e) => setRef(e.target.value)} />
          </Field>
          <Button className="w-full" disabled={busy || !km || ref.trim().length < 6} onClick={() => run(() => api(`/ops/trade-purchases/${tp.id}/complete`, { method: 'POST', json: { version: tp.version, handover_km: Number(km), payment_reference: ref.trim() } }))}>
            Handover done: complete the sale
          </Button>
          <Button
            variant="danger"
            disabled={busy}
            onClick={() => {
              const reason = prompt('Why is this purchase cancelled?');
              if (!reason || reason.trim().length < 3) return;
              const atFault = confirm('Did the dealer back out? OK = yes (deposit penalty and a strike), Cancel = no.');
              void run(() => api(`/ops/trade-purchases/${tp.id}/cancel`, { method: 'POST', json: { version: tp.version, reason: reason.trim(), dealer_at_fault: atFault } }));
            }}
          >
            Cancel purchase
          </Button>
        </>
      )}
    </Card>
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
        <p className="text-xs text-muted">
          {l.channel === 'retail'
            ? 'Trust Drive stock · public'
            : l.channel === 'owner'
              ? 'Sold by owner · public'
              : l.channel === 'verified'
                ? 'TrustDrive verified listing · public'
                : 'Trade marketplace · verified dealers only'}
          {l.expires_at ? ` · ends ${new Date(l.expires_at).toLocaleDateString('en-IN')}` : ''}
        </p>
        {l.audience === 'public' && (l.status === 'published' || l.status === 'reserved') && (
          <Link href={`${process.env.NEXT_PUBLIC_TRUSTDRIVE_URL}/cars/${l.slug}`} className="text-sm font-semibold text-brand-600">
            View public page →
          </Link>
        )}
        <Link href={`/ops/vehicles/${l.vehicle_id}`} className="block text-sm font-semibold text-brand-600">
          Vehicle history →
        </Link>
      </Card>
      {error && <Alert>{error}</Alert>}
      {l.channel === 'verified' && (
        <Alert kind="info">
          The price, photos and publishing of this car are managed under{' '}
          <Link href="/ops/verified" className="font-semibold underline">
            Verified listings
          </Link>
          .
        </Alert>
      )}
      {l.channel === 'owner' && !l.agreement && l.status === 'draft' && (
        <Alert kind="info">Waiting for the seller to accept the listing agreement in their account. You can choose photos meanwhile; publishing needs the agreement.</Alert>
      )}
      {l.status === 'expired' && (
        <Button className="w-full" disabled={busy} onClick={() => run(() => api(`/ops/listings/${id}/renew`, { method: 'POST', json: { version: l.version } }))}>
          Renew for another period
        </Button>
      )}
      {l.channel === 'owner' && l.status === 'published' && <OwnerSaleCard listing={l} busy={busy} run={run} />}
      {l.owner_sale && (
        <Alert kind="success">
          Sold by the owner to {l.owner_sale.buyer} for {formatINR(l.owner_sale.sale_price_paise)} · success fee {formatINR(l.owner_sale.success_fee_paise)} invoiced to the seller.
        </Alert>
      )}
      {l.trade_purchase && <TradePurchaseCard listing={l} busy={busy} run={run} />}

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

      <CarDetailsCard listingId={id} />

      {canPrice && l.channel !== 'verified' && (l.status === 'draft' || l.status === 'published') && (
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

      {l.channel !== 'verified' && (l.status === 'draft' || l.status === 'published') && (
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
