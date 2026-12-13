'use client';

import type { IntegrityFlagView } from '@trust-drive/contracts';
import { useState } from 'react';
import { api, errorMessage } from '@trust-drive/web-kit/api';
import { Alert, Button, Card } from '@trust-drive/web-kit/ui';

/** Severity with an icon and a word, never colour alone. */
export function SeverityBadge({ severity }: { severity: IntegrityFlagView['severity'] }) {
  const look = {
    critical: { cls: 'bg-red-50 text-red-700', icon: 'M12 8v5m0 3.5v.5M10.3 3.9 2.4 18a2 2 0 0 0 1.7 3h15.8a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z', label: 'Critical' },
    warning: { cls: 'bg-amber-50 text-amber-800', icon: 'M12 8v5m0 3.5v.5M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Z', label: 'Warning' },
    info: { cls: 'bg-slate-100 text-slate-700', icon: 'M12 11v6m0-9.5V7M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Z', label: 'Note' },
  }[severity];
  return (
    <span className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-xs font-semibold ${look.cls}`}>
      <svg viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <path d={look.icon} />
      </svg>
      {look.label}
    </span>
  );
}

/**
 * Integrity (fraud) checks for one inspection. Open critical flags block approval; a QC lead clears them
 * with a reason. Reviewers may clear warnings. The inspector never sees clearing controls.
 */
export function IntegrityPanel({
  inspectionId,
  checkedAt,
  flags,
  canClearWarnings,
  canClearCritical,
  decided = false,
  onChange,
}: {
  inspectionId: string;
  /** The inspection already has a QC outcome (flags found later are for follow-up, not blocking). */
  decided?: boolean;
  checkedAt: string | null;
  flags: IntegrityFlagView[];
  canClearWarnings: boolean;
  canClearCritical: boolean;
  onChange: (flags: IntegrityFlagView[]) => void;
}) {
  const [clearing, setClearing] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const open = flags.filter((f) => f.status === 'open');
  const blocking = open.filter((f) => f.severity === 'critical').length;

  const act = async (fn: () => Promise<IntegrityFlagView[]>) => {
    setBusy(true);
    setError(null);
    try {
      onChange(await fn());
      setClearing(null);
      setReason('');
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <div>
          <h2 className="font-semibold">Integrity checks</h2>
          <p className="text-xs text-muted">{checkedAt ? `Checked ${new Date(checkedAt).toLocaleString('en-IN')}` : 'Not checked yet: claim the inspection to run them.'}</p>
        </div>
        {(canClearWarnings || canClearCritical) && (
          <Button variant="secondary" disabled={busy} onClick={() => act(async () => (await api<{ data: IntegrityFlagView[] }>(`/ops/inspections/${inspectionId}/integrity/run`, { method: 'POST' })).data)}>
            Run again
          </Button>
        )}
      </div>
      {error && <Alert>{error}</Alert>}
      {checkedAt && flags.length === 0 && <p className="text-sm text-muted">No problems found: photos are new to us, odometer and identity match, times and places fit the visit.</p>}
      {blocking > 0 && (
        <Alert>
          {decided
            ? `${blocking} critical flag${blocking === 1 ? ' was' : 's were'} found after this inspection was approved. Review ${blocking === 1 ? 'it' : 'them'} with the QC lead and the car's report.`
            : `${blocking} critical flag${blocking === 1 ? '' : 's'} must be cleared by a QC lead before this inspection can be approved. Otherwise request a reshoot or reject it.`}
        </Alert>
      )}
      <ul className="space-y-2">
        {flags.map((f) => {
          const mayClear = f.status === 'open' && (f.severity === 'critical' ? canClearCritical : canClearWarnings);
          return (
            <li key={f.id} className={`rounded-xl border p-3 ${f.status === 'cleared' ? 'border-line bg-canvas' : 'border-line'}`}>
              <div className="flex items-start gap-2">
                <SeverityBadge severity={f.severity} />
                <div className="min-w-0 flex-1 text-sm">
                  <p className={f.status === 'cleared' ? 'text-muted line-through decoration-1' : 'font-medium'}>{f.message}</p>
                  {f.status === 'cleared' && (
                    <p className="text-xs text-muted">
                      Cleared by {f.cleared_by ?? 'staff'}: “{f.cleared_reason}”
                    </p>
                  )}
                </div>
                {mayClear && clearing !== f.id && (
                  <button className="shrink-0 text-sm font-semibold text-brand-600" onClick={() => setClearing(f.id)}>
                    Clear
                  </button>
                )}
              </div>
              {clearing === f.id && (
                <div className="mt-2 space-y-2">
                  <textarea
                    className="w-full rounded-xl border border-line bg-white p-2 text-sm"
                    rows={2}
                    placeholder="Why this is not a problem (at least 10 characters, kept on record)"
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                  />
                  <div className="flex gap-2">
                    <Button
                      disabled={busy || reason.trim().length < 10}
                      onClick={() =>
                        act(async () => (await api<{ data: IntegrityFlagView[] }>(`/ops/inspections/${inspectionId}/integrity-flags/${f.id}/clear`, { method: 'POST', json: { reason } })).data)
                      }
                    >
                      Clear flag
                    </Button>
                    <Button variant="secondary" onClick={() => setClearing(null)}>
                      Cancel
                    </Button>
                  </div>
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </Card>
  );
}
