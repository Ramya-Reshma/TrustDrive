'use client';

import type { RegistrationLookupView } from '@trust-drive/contracts';
import { useEffect, useState } from 'react';
import { api, errorMessage } from '@trust-drive/web-kit/api';
import { useSession } from '@trust-drive/web-kit/session';
import { SeverityBadge } from './integrity-panel';
import { Alert, Button, Card, Field, Input } from '@trust-drive/web-kit/ui';

const fmt = (d: string | null) => (d ? new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '—');

/** What the RTO record says about this car, with the flags that stop buying or selling it. */
export function RegistrationCheck({ vehicleId }: { vehicleId: string }) {
  const { me } = useSession();
  const [state, setState] = useState<{ enabled: boolean; lookup: RegistrationLookupView | null } | null>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api<{ data: { enabled: boolean; lookup: RegistrationLookupView | null } }>(`/ops/vehicles/${vehicleId}/registration`)
      .then((r) => setState(r.data))
      .catch(() => setState(null));
  }, [vehicleId]);
  const run = async (path: string, json?: unknown) => {
    setBusy(true);
    setError(null);
    try {
      setState((await api<{ data: { enabled: boolean; lookup: RegistrationLookupView } }>(`/ops/vehicles/${vehicleId}/registration${path}`, { method: 'POST', json })).data);
      setReason('');
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  if (!state) return null;
  const l = state.lookup;
  const r = l?.record;
  const canLookup = !!me?.permissions.includes('vehicle.lookup') && state.enabled;
  const canAccept = !!me?.permissions.includes('acquisition.route.override');
  return (
    <Card className="space-y-3">
      <div className="flex items-start justify-between gap-2">
        <div>
          <h2 className="font-semibold">Registration check</h2>
          <p className="text-xs text-muted">{!state.enabled ? 'Not set up yet (no registration data provider).' : l ? `RTO record, checked ${new Date(l.checked_at).toLocaleString('en-IN')}` : 'Not checked yet.'}</p>
        </div>
        {canLookup && (
          <Button variant="secondary" disabled={busy} onClick={() => run('/lookup')}>
            {l ? 'Look up again' : 'Look up'}
          </Button>
        )}
      </div>
      {error && <Alert>{error}</Alert>}
      {l?.blocking && !l.accepted && <Alert>Offers, auctions and listings are stopped until an admin reviews the critical findings below.</Alert>}
      {l && l.flags.length > 0 && (
        <ul className="space-y-1">
          {l.flags.map((f) => (
            <li key={f.code} className="flex items-start gap-2 text-sm">
              <SeverityBadge severity={f.severity} />
              <span>{f.message}</span>
            </li>
          ))}
        </ul>
      )}
      {l?.accepted && (
        <p className="text-xs text-muted">
          Accepted by {l.accepted.by}: “{l.accepted.reason}”
        </p>
      )}
      {r?.found && (
        <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-sm">
          <dt className="text-muted">Maker / model</dt>
          <dd>
            {r.maker} {r.model}
          </dd>
          <dt className="text-muted">Year · fuel · colour</dt>
          <dd>
            {r.mfgYear} · {r.fuel?.toLowerCase()} · {r.color?.toLowerCase()}
          </dd>
          <dt className="text-muted">Registered</dt>
          <dd>
            {fmt(r.registeredOn)} · {r.rtoOffice}
          </dd>
          <dt className="text-muted">Owner number</dt>
          <dd>
            {r.ownerSerial ?? '—'} {r.ownerNameMasked ? `(${r.ownerNameMasked})` : ''}
          </dd>
          <dt className="text-muted">Loan</dt>
          <dd>{r.hypothecated ? `Yes, ${r.financier ?? 'financier unknown'}` : 'None on record'}</dd>
          <dt className="text-muted">Insurance until</dt>
          <dd>{fmt(r.insuranceValidUntil)}</dd>
          <dt className="text-muted">Fitness until</dt>
          <dd>{fmt(r.fitnessValidUntil)}</dd>
          <dt className="text-muted">PUC until</dt>
          <dd>{fmt(r.pucValidUntil)}</dd>
        </dl>
      )}
      {l?.blocking && !l.accepted && canAccept && (
        <div className="space-y-2 rounded-xl border border-line p-3">
          <Field label="Why it is safe to go ahead" hint="E.g. dues paid, with the receipt seen. Kept on record.">
            <Input value={reason} onChange={(e) => setReason(e.target.value)} />
          </Field>
          <Button disabled={busy || reason.trim().length < 10} onClick={() => run('/accept', { reason })}>
            Accept and allow
          </Button>
        </div>
      )}
    </Card>
  );
}
