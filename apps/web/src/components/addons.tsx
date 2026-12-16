'use client';

import type { AddonOfferView, SaleOrderView } from '@trust-drive/contracts';
import { formatINR } from '@trust-drive/domain';
import { useCallback, useEffect, useState } from 'react';
import { api, errorMessage } from '@trust-drive/web-kit/api';
import { Alert, Button, Card } from '@trust-drive/web-kit/ui';

const ICON: Record<string, string> = {
  warranty: 'M12 3 4 6v6c0 4.4 3.4 8.1 8 9 4.6-.9 8-4.6 8-9V6z',
  rsa: 'M3 17h2l1-5h12l1 5h2M7 17a2 2 0 1 0 4 0M13 17a2 2 0 1 0 4 0M9 7h6l2 5H7z',
  service_pack: 'M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18l3 3 6.3-6.3a4 4 0 0 0 5.4-5.4l-2.6 2.6-2.4-.6-.6-2.4z',
};

function AddonIcon({ kind }: { kind: string }) {
  return (
    <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-brand-50 text-brand-700" aria-hidden>
      <svg viewBox="0 0 24 24" className="h-5 w-5" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round">
        <path d={ICON[kind] ?? ICON.warranty} />
      </svg>
    </span>
  );
}

/** On the car page: what can be added when buying (information only). */
export function CarAddons({ listingId }: { listingId: string }) {
  const [offers, setOffers] = useState<AddonOfferView[] | null>(null);
  useEffect(() => {
    api<{ data: AddonOfferView[] }>(`/public/listings/${listingId}/addons`)
      .then((r) => setOffers(r.data.filter((o) => o.eligible)))
      .catch(() => setOffers([]));
  }, [listingId]);
  if (!offers?.length) return null;
  return (
    <section>
      <h2 className="text-xl font-bold">Protection plans</h2>
      <p className="mt-0.5 text-sm text-muted">Add these when you book; they start on the day of delivery.</p>
      <ul className="mt-3 space-y-3">
        {offers.map((o) => (
          <li key={o.id}>
            <Card className="flex items-center gap-4">
              <AddonIcon kind={o.kind} />
              <div className="min-w-0 flex-1">
                <p className="font-semibold">{o.name}</p>
                <p className="text-sm text-muted">{o.description}</p>
              </div>
              <span className="shrink-0 font-semibold tabular-nums">{formatINR(o.price_paise)}</span>
            </Card>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** On the reservation: the buyer chooses add-ons while the sale waits for payment; the total updates. */
export function SaleOrderAddons({ saleOrderId }: { saleOrderId: string }) {
  const [so, setSo] = useState<SaleOrderView | null>(null);
  const [offers, setOffers] = useState<AddonOfferView[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    const [s, o] = await Promise.all([api<{ data: SaleOrderView }>(`/sale-orders/${saleOrderId}`), api<{ data: AddonOfferView[] }>(`/sale-orders/${saleOrderId}/addon-offers`)]);
    setSo(s.data);
    setOffers(o.data);
  }, [saleOrderId]);
  useEffect(() => {
    void load().catch(() => {});
  }, [load]);
  if (!so) return null;
  const editable = so.status === 'payment_pending';
  const chosen = new Map(so.addons.map((a) => [a.addon_id, a]));
  const act = async (fn: () => Promise<{ data: SaleOrderView }>) => {
    setBusy(true);
    setError(null);
    try {
      setSo((await fn()).data);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card className="space-y-3">
      <div>
        <h2 className="font-semibold">Your purchase</h2>
        <p className="text-xs text-muted">{so.so_number}</p>
      </div>
      {error && <Alert>{error}</Alert>}
      <ul className="space-y-3">
        {offers.map((o) => {
          const item = chosen.get(o.id);
          return (
            <li key={o.id} className="flex items-start gap-3">
              <AddonIcon kind={o.kind} />
              <div className="min-w-0 flex-1">
                <p className="font-medium">
                  {o.name} <span className="font-normal text-muted">· {formatINR(o.price_paise)}</span>
                </p>
                <p className="text-xs text-muted">{o.eligible ? o.description : `Not available for this car: ${o.reasons.join('; ')}`}</p>
                {item?.certificate_number && (
                  <p className="text-xs text-emerald-700">
                    Certificate {item.certificate_number} · cover {item.starts_on} to {item.ends_on}
                  </p>
                )}
              </div>
              {editable && o.eligible && (
                <Button
                  variant={item ? 'secondary' : 'primary'}
                  disabled={busy}
                  onClick={() =>
                    act(() =>
                      item
                        ? api<{ data: SaleOrderView }>(`/sale-orders/${saleOrderId}/addons/${item.id}`, { method: 'DELETE' })
                        : api<{ data: SaleOrderView }>(`/sale-orders/${saleOrderId}/addons`, { method: 'POST', json: { addon_id: o.id } }),
                    )
                  }
                >
                  {item ? 'Remove' : 'Add'}
                </Button>
              )}
              {!editable && item && <span className="text-xs font-medium text-emerald-700">Included</span>}
            </li>
          );
        })}
      </ul>
      <dl className="grid grid-cols-2 gap-1 border-t border-line pt-2 text-sm">
        <dt className="text-muted">Car</dt>
        <dd className="text-right tabular-nums">{formatINR(so.agreed_price_paise)}</dd>
        <dt className="text-muted">Add-ons</dt>
        <dd className="text-right tabular-nums">{formatINR(so.addons_total_paise)}</dd>
        <dt className="font-semibold">Total</dt>
        <dd className="text-right font-semibold tabular-nums">{formatINR(so.total_paise)}</dd>
        <dt className="text-muted">Paid</dt>
        <dd className="text-right tabular-nums">{formatINR(so.paid_paise)}</dd>
        <dt className="font-semibold">Balance to pay</dt>
        <dd className="text-right font-semibold tabular-nums">{formatINR(so.balance_paise)}</dd>
      </dl>
      {editable && <p className="text-xs text-muted">Pay the balance by bank transfer; our team shares the account details. Add-ons can be changed until it is paid.</p>}
    </Card>
  );
}
