'use client';

import type { InventoryUnitView } from '@trust-drive/contracts';
import { formatINR } from '@trust-drive/domain';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { Alert, Button, Card, Spinner, StatusBadge } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { useSession } from '@/lib/session';

export default function InventoryPage() {
  const { me } = useSession();
  const [units, setUnits] = useState<InventoryUnitView[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const canManage = !!me?.permissions.includes('inventory.manage');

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
      await api(`/ops/inventory/${u.id}/${action}`, { method: 'POST', json: { version: u.version } });
      await load();
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  return (
    <div className="space-y-3">
      <h1 className="text-xl font-bold">Stock</h1>
      {error && <Alert>{error}</Alert>}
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
                  {me?.permissions.includes('finance.ledger.read') && (
                    <Link href={`/ops/finance?vehicle=${u.vehicle_id}`} className="inline-flex min-h-11 items-center px-3 text-sm font-semibold text-brand-600">
                      Profit &amp; loss
                    </Link>
                  )}
                </div>
              </Card>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
