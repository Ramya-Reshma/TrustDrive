'use client';

import type { VehicleHistoryView } from '@trust-drive/contracts';
import { RegistrationCheck } from '@trust-drive/web-kit/registration-check';
import { useParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { Alert, Card, Spinner } from '@trust-drive/web-kit/ui';
import { api, errorMessage } from '@trust-drive/web-kit/api';

const KIND_STYLE: Record<string, string> = {
  case: 'bg-slate-100 text-slate-700',
  inspection: 'bg-sky-50 text-sky-700',
  route: 'bg-amber-50 text-amber-700',
  auction: 'bg-violet-50 text-violet-700',
  listing: 'bg-brand-50 text-brand-700',
  purchase: 'bg-orange-50 text-orange-700',
  sale: 'bg-emerald-50 text-emerald-700',
  ownership: 'bg-ink text-white',
  odometer: 'bg-slate-100 text-slate-700',
};

/** One timeline for a car across every route it took: leads, inspections, auctions, listings, sales, owners. */
export default function VehicleHistoryPage() {
  const { id } = useParams<{ id: string }>();
  const [h, setH] = useState<VehicleHistoryView | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api<{ data: VehicleHistoryView }>(`/ops/vehicles/${id}/history`)
      .then((r) => setH(r.data))
      .catch((err) => setError(errorMessage(err)));
  }, [id]);

  if (!h) return error ? <Alert>{error}</Alert> : <Spinner />;

  return (
    <div className="space-y-4">
      <Card className="space-y-1">
        <h1 className="text-lg font-bold">{h.title}</h1>
        <p className="font-mono text-sm">{h.registration}</p>
        <p className="text-sm text-muted">Current owner: {h.current_owner ?? 'unknown'}</p>
      </Card>
      <RegistrationCheck vehicleId={h.vehicle_id} />
      <ol className="relative space-y-3 border-l-2 border-line pl-4">
        {h.events.map((e, i) => (
          <li key={i} className="relative">
            <span className="absolute -left-[1.4rem] top-1.5 h-3 w-3 rounded-full border-2 border-white bg-brand-500" aria-hidden />
            <div className="flex flex-wrap items-center gap-2">
              <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${KIND_STYLE[e.kind] ?? ''}`}>{e.kind}</span>
              <span className="text-xs text-muted">{new Date(e.at).toLocaleString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' })}</span>
            </div>
            <p className="text-sm font-medium">{e.title}</p>
            {e.detail && <p className="text-xs text-muted">{e.detail}</p>}
          </li>
        ))}
      </ol>
    </div>
  );
}
