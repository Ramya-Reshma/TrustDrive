'use client';

import type { InventoryUnitView } from '@trust-drive/contracts';
import { formatINR } from '@trust-drive/domain';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { Alert, Button, Card, Input, Spinner, StatusBadge } from '@trust-drive/web-kit/ui';
import { api, errorMessage } from '@trust-drive/web-kit/api';
import { useFeatures } from '@trust-drive/web-kit/features';
import { useSession } from '@trust-drive/web-kit/session';

export default function InventoryPage() {
  const features = useFeatures();
  const { me } = useSession();
  const [units, setUnits] = useState<InventoryUnitView[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pricing, setPricing] = useState<{ unitId: string; rupees: string } | null>(null);
  const router = useRouter();
  const canManage = !!me?.permissions.includes('inventory.manage');
  const canCertify = !!me?.permissions.includes('inspection.job.manage');
  const canList = !!me?.permissions.includes('listing.manage');
  const canAuction = !!me?.permissions.includes('auction.manage');

  const load = useCallback(async () => {
    try {
      setUnits((await api<{ data: InventoryUnitView[] }>('/ops/inventory')).data);
    } catch (err) {
      setError(errorMessage(err));
      setUnits([]);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  async function act(u: InventoryUnitView, action: string) {
    try {
      await api(`/ops/inventory/${u.id}/actions/${action}`, { method: 'POST', json: { version: u.version } });
      await load();
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  async function certify(u: InventoryUnitView) {
    setError(null);
    try {
      // Next full hour tomorrow at the hub; ops can reassign/reschedule from the inspections screen.
      const start = new Date(Date.now() + 86_400_000);
      start.setMinutes(0, 0, 0);
      await api(`/ops/inventory/${u.id}/certification-jobs`, { method: 'POST', json: { scheduled_start: start.toISOString() } });
      setNotice(`Certification inspection scheduled for ${u.registration}. Assign an inspector under Inspections.`);
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  async function createListing() {
    if (!pricing) return;
    setError(null);
    try {
      const r = await api<{ data: { id: string } }>('/ops/listings', { method: 'POST', json: { inventory_unit_id: pricing.unitId, price_paise: Math.round(Number(pricing.rupees) * 100) } });
      router.push(`/ops/listings/${r.data.id}`);
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  return (
    <div className="space-y-3">
      <h1 className="text-xl font-bold">Stock</h1>
      {error && <Alert>{error}</Alert>}
      {notice && <Alert kind="success">{notice}</Alert>}
      {units === null ? (
        <Spinner />
      ) : units.length === 0 ? (
        <Card className="text-sm text-muted">No cars in stock yet.</Card>
      ) : (
        <ul className="space-y-2">
          {units.map((u) => (
            <li key={u.id}>
              <Card className="space-y-1">
                <div className="flex items-center justify-between">
                  <span className="font-mono font-semibold">{u.registration}</span>
                  <StatusBadge status={u.status} />
                </div>
                <p className="text-sm">{u.make_model ?? 'Details pending'}</p>
                <p className="text-xs text-muted">
                  {u.unit_number} · {u.hub} · since {new Date(u.acquired_at).toLocaleDateString('en-IN')} · cost so far {formatINR(u.cost_paise)}
                </p>
                <div className="flex flex-wrap gap-2 pt-1">
                  {canManage && u.status === 'received' && (
                    <Button variant="secondary" onClick={() => act(u, 'start-refurb')}>
                      Start refurbishment
                    </Button>
                  )}
                  {canManage && (u.status === 'received' || u.status === 'refurbishing') && <Button onClick={() => act(u, 'mark-ready')}>Ready for sale</Button>}
                  {canCertify && ['received', 'refurbishing', 'ready'].includes(u.status) && (
                    <Button variant="secondary" onClick={() => certify(u)}>
                      Certify
                    </Button>
                  )}
                  {canAuction && u.status === 'ready' && (
                    <Button
                      variant="secondary"
                      onClick={async () => {
                        const rupees = prompt('Dealer auction start price (₹)?');
                        if (!rupees || !/^\d+$/.test(rupees)) return;
                        try {
                          const r = await api<{ data: { id: string } }>('/ops/auctions', {
                            method: 'POST',
                            json: { inventory_unit_id: u.id, start_price_paise: Number(rupees) * 100, start_at: new Date().toISOString(), duration_hours: 24 },
                          });
                          router.push(`/ops/auctions/${r.data.id}`);
                        } catch (err) {
                          setError(errorMessage(err));
                        }
                      }}
                    >
                      Dealer auction
                    </Button>
                  )}
                  {features.trade_marketplace && canList && u.status === 'ready' && (
                    <Button
                      variant="secondary"
                      onClick={async () => {
                        const rupees = prompt('Trade marketplace price for dealers (₹)?');
                        if (!rupees || !/^\d+$/.test(rupees)) return;
                        try {
                          const r = await api<{ data: { id: string } }>('/ops/trade-listings', { method: 'POST', json: { inventory_unit_id: u.id, price_paise: Number(rupees) * 100 } });
                          router.push(`/ops/listings/${r.data.id}`);
                        } catch (err) {
                          setError(errorMessage(err));
                        }
                      }}
                    >
                      Trade marketplace
                    </Button>
                  )}
                  {canList && u.status === 'ready' && pricing?.unitId !== u.id && (
                    <Button variant="secondary" onClick={() => setPricing({ unitId: u.id, rupees: '' })}>
                      Create listing
                    </Button>
                  )}
                  {me?.permissions.includes('finance.ledger.read') && (
                    <Link href={`/ops/finance?vehicle=${u.vehicle_id}`} className="inline-flex min-h-11 items-center px-3 text-sm font-semibold text-brand-600">
                      Profit &amp; loss
                    </Link>
                  )}
                </div>
                {pricing?.unitId === u.id && (
                  <div className="flex gap-2 pt-2">
                    <Input inputMode="numeric" placeholder="Retail price in ₹" value={pricing.rupees} onChange={(e) => setPricing({ unitId: u.id, rupees: e.target.value.replace(/\D/g, '') })} aria-label="Retail price in rupees" />
                    <Button onClick={createListing} disabled={!pricing.rupees}>
                      Create
                    </Button>
                  </div>
                )}
              </Card>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
