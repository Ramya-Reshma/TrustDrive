'use client';

import type { InspectorIntegrityRow } from '@trust-drive/contracts';
import { useEffect, useState } from 'react';
import { Alert, Card, Spinner } from '@trust-drive/web-kit/ui';
import { api, errorMessage } from '@trust-drive/web-kit/api';

const PERIODS = [30, 90, 180] as const;

/** Inspector integrity: who produces critical flags, how often they are explained away, reshoot rates. */
export default function InspectorIntegrityPage() {
  const [days, setDays] = useState<(typeof PERIODS)[number]>(90);
  const [rows, setRows] = useState<InspectorIntegrityRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setRows(null);
    api<{ data: InspectorIntegrityRow[] }>(`/ops/inspectors/integrity?days=${days}`)
      .then((r) => setRows(r.data))
      .catch((e) => {
        setError(errorMessage(e));
        setRows([]);
      });
  }, [days]);

  return (
    <div className="space-y-3">
      <h1 className="text-xl font-bold">Inspector integrity</h1>
      <p className="text-sm text-muted">
        Critical flags are reused photos, odometer rollbacks, the wrong plate or chassis and photos taken before the visit. Inspectors with flagged inspections are listed first.
      </p>
      <div className="flex gap-2">
        {PERIODS.map((p) => (
          <button key={p} onClick={() => setDays(p)} className={`rounded-full border px-3 py-1 text-sm ${days === p ? 'border-brand-500 bg-brand-50 font-semibold text-brand-700' : 'border-line bg-surface'}`}>
            {p} days
          </button>
        ))}
      </div>
      {error && <Alert>{error}</Alert>}
      {!rows ? (
        <Spinner />
      ) : rows.length === 0 ? (
        <Card className="text-sm text-muted">No inspections in this period.</Card>
      ) : (
        <Card className="overflow-x-auto p-0">
          <table className="w-full min-w-[36rem] text-sm">
            <thead>
              <tr className="border-b border-line text-left text-xs text-muted">
                <th className="px-3 py-2 font-medium">Inspector</th>
                <th className="px-3 py-2 text-right font-medium">Inspections</th>
                <th className="px-3 py-2 text-right font-medium">Approved</th>
                <th className="px-3 py-2 text-right font-medium">Reshoot rate</th>
                <th className="px-3 py-2 text-right font-medium">Flagged</th>
                <th className="px-3 py-2 text-right font-medium">Critical flags</th>
                <th className="px-3 py-2 text-right font-medium">Cleared</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.inspector_id} className="border-b border-line last:border-0">
                  <td className="px-3 py-2">
                    <p className="font-medium">{r.name ?? 'Inspector'}</p>
                    {r.last_critical_at && <p className="text-xs text-muted">last critical {new Date(r.last_critical_at).toLocaleDateString('en-IN')}</p>}
                  </td>
                  <td className="px-3 py-2 text-right tabular-nums">{r.inspections}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{r.approved}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{Math.round(r.reshoot_rate * 100)}%</td>
                  <td className={`px-3 py-2 text-right tabular-nums ${r.flagged_inspections ? 'font-semibold text-red-700' : ''}`}>{r.flagged_inspections}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{r.critical_flags}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{r.critical_cleared}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
    </div>
  );
}
