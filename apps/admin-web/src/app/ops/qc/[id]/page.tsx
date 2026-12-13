'use client';

import type { InspectionDetailView } from '@trust-drive/contracts';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { IntegrityPanel } from '@trust-drive/web-kit/integrity-panel';
import { Alert, Button, Card, Field, Input, Spinner, StatusBadge } from '@trust-drive/web-kit/ui';
import { api, errorMessage } from '@trust-drive/web-kit/api';
import { useSession } from '@trust-drive/web-kit/session';

const RESHOOT_REASONS = ['blurry', 'wrong_angle', 'missing', 'dark', 'obstructed', 'other'] as const;
const SEVERITIES = ['ok', 'minor', 'major', 'na'] as const;

function severityTone(s: string | null) {
  return s === 'major' ? 'bg-red-50 text-red-700' : s === 'minor' ? 'bg-amber-50 text-amber-700' : s === 'ok' ? 'bg-brand-50 text-brand-700' : 'bg-slate-100 text-slate-600';
}

/** Loads a signed URL per photo on demand (URLs expire after a few minutes). */
function Photo({ mediaId, label, status }: { mediaId: string; label: string; status: string }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (status !== 'uploaded' && status !== 'processed') return;
    api<{ data: { url: string } }>(`/media/${mediaId}/url`).then((r) => setUrl(r.data.url)).catch(() => {});
  }, [mediaId, status]);
  return (
    <figure className="overflow-hidden rounded-xl border border-line bg-canvas">
      {url ? (
        // eslint-disable-next-line @next/next/no-img-element -- short-lived signed URL
        <img src={url} alt={label} className="aspect-[4/3] w-full object-cover" />
      ) : (
        <div className="grid aspect-[4/3] place-items-center text-xs text-muted">{status === 'pending' ? 'Uploading…' : 'Preview unavailable'}</div>
      )}
      <figcaption className="px-2 py-1 text-xs">{label}</figcaption>
    </figure>
  );
}

export default function QcReviewPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { me } = useSession();
  const [d, setD] = useState<InspectionDetailView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [reshoots, setReshoots] = useState<Record<string, string>>({});
  const [adjust, setAdjust] = useState<Record<string, string>>({});
  const [notes, setNotes] = useState('');

  const load = useCallback(async () => {
    try {
      setD((await api<{ data: InspectionDetailView }>(`/ops/inspections/${id}`)).data);
    } catch (err) {
      setError(errorMessage(err));
    }
  }, [id]);
  useEffect(() => {
    void load();
  }, [load]);

  const canReview = !!me?.permissions.includes('inspection.qc.review') && d?.inspector.id !== me?.id;
  const reviewing = d?.status === 'in_qc' && d.qc_lease?.user_id === me?.id;
  const canClaim = canReview && (d?.status === 'submitted' || (d?.status === 'in_qc' && (!d.qc_lease || d.qc_lease.user_id === me?.id)));

  const answers = useMemo(() => new Map(d?.answers.map((a) => [a.item_code, a]) ?? []), [d]);

  async function claim() {
    setBusy(true);
    setError(null);
    try {
      setD((await api<{ data: InspectionDetailView }>(`/ops/inspections/${id}/qc/claim`, { method: 'POST' })).data);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function decide(outcome: 'approved' | 'reshoot' | 'rejected') {
    if (!d) return;
    const findings = [
      ...Object.entries(reshoots)
        .filter(([, reason]) => reason)
        .map(([code, reason]) => ({ target_type: 'shot', target_ref: code, finding: 'reshoot', reason_code: reason })),
      ...Object.entries(adjust)
        .filter(([code, sev]) => sev && sev !== answers.get(code)?.severity)
        .map(([code, sev]) => ({ target_type: 'item', target_ref: code, finding: 'adjust', reason_code: 'incorrect_assessment', adjusted_severity: sev })),
    ];
    setBusy(true);
    setError(null);
    try {
      const res = await api<{ data: { report_id: string | null } }>(`/ops/inspections/${id}/qc/decision`, {
        method: 'POST',
        json: { version: d.version, outcome, findings: outcome === 'rejected' ? [] : findings, ...(notes ? { notes } : {}) },
      });
      if (d.job.case_id) router.push(`/ops/cases/${d.job.case_id}`);
      else {
        await load();
        if (res.data.report_id) setError(null);
      }
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  if (!d) return error ? <Alert>{error}</Alert> : <Spinner />;

  const shotLabel = new Map(d.template.shots.map((s) => [s.code, s.label]));
  const itemLabel = new Map(d.template.items.map((i) => [i.code, i.label]));
  const reshootCount = Object.values(reshoots).filter(Boolean).length;
  const notMine = d.inspector.id !== me?.id;
  const openCritical = d.integrity.flags.filter((f) => f.status === 'open' && f.severity === 'critical').length;

  return (
    <div className="space-y-3">
      <Card className="space-y-2">
        <div className="flex items-center justify-between">
          <h1 className="font-mono text-xl font-bold">{d.job.registration ?? d.registration_seen}</h1>
          <StatusBadge status={d.status} />
        </div>
        <p className="text-sm text-muted">
          {d.job.job_number} · {d.job.purpose} · by {d.inspector.name ?? 'inspector'} · {d.submitted_at ? new Date(d.submitted_at).toLocaleString('en-IN') : 'not submitted'}
        </p>
        <dl className="grid grid-cols-2 gap-1 text-sm">
          <dt className="text-muted">Registration seen</dt>
          <dd className="font-mono">{d.registration_seen ?? '—'}</dd>
          <dt className="text-muted">Odometer</dt>
          <dd>{d.odometer_km?.toLocaleString('en-IN') ?? '—'} km</dd>
          <dt className="text-muted">Check-in</dt>
          <dd>{d.checkin ? `${d.checkin.lat.toFixed(4)}, ${d.checkin.lng.toFixed(4)} (±${Math.round(d.checkin.accuracy_m ?? 0)} m)` : '—'}</dd>
          <dt className="text-muted">Test drive</dt>
          <dd>{d.test_drive_skipped_reason ? `Skipped: ${d.test_drive_skipped_reason}` : 'Done'}</dd>
        </dl>
        {d.flags.length > 0 && <Alert>Flags: {d.flags.map((f) => f.replace(/_/g, ' ')).join(', ')}</Alert>}
        {d.notes && <p className="rounded-xl bg-canvas p-2 text-sm">“{d.notes}”</p>}
      </Card>

      <IntegrityPanel
        inspectionId={d.id}
        checkedAt={d.integrity.checked_at}
        flags={d.integrity.flags}
        canClearWarnings={notMine && !!me?.permissions.includes('inspection.qc.review') && !d.report_id}
        canClearCritical={notMine && !!me?.permissions.includes('inspection.job.manage') && !d.report_id}
        decided={d.status === 'approved' || d.status === 'rejected'}
        onChange={(flags) => setD({ ...d, integrity: { checked_at: new Date().toISOString(), flags } })}
      />

      <Card className="space-y-2">
        {d.report_id && (
          <p className="text-sm font-semibold text-brand-700">Approved: report generated.</p>
        )}
        {d.job.case_id && (
          <Link href={`/ops/cases/${d.job.case_id}`} className="text-sm font-semibold text-brand-600">
            Back to lead {d.job.case_number}
          </Link>
        )}
      </Card>

      {canClaim && !reviewing && (
        <Button className="w-full" onClick={claim} disabled={busy}>
          Start review
        </Button>
      )}
      {d.status === 'in_qc' && !reviewing && d.qc_lease && <Alert kind="info">Another reviewer is reviewing this inspection.</Alert>}
      {!canReview && d.inspector.id === me?.id && <Alert kind="info">You did this inspection, so someone else has to review it.</Alert>}
      {error && <Alert>{error}</Alert>}

      <Card className="space-y-2">
        <h2 className="font-semibold">Photos ({d.media.length})</h2>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          {d.media.map((m) => {
            const label = m.shot_code ? (shotLabel.get(m.shot_code) ?? m.shot_code) : m.item_code ? `Item: ${itemLabel.get(m.item_code) ?? m.item_code}` : 'Damage close-up';
            return (
              <div key={m.media_id} className="space-y-1">
                <Photo mediaId={m.media_id} label={label} status={m.status} />
                {reviewing && m.shot_code && (
                  <select
                    className="w-full rounded-lg border border-line bg-surface px-2 py-1 text-xs"
                    value={reshoots[m.shot_code] ?? ''}
                    onChange={(e) => setReshoots((r) => ({ ...r, [m.shot_code!]: e.target.value }))}
                    aria-label={`Reshoot ${label}`}
                  >
                    <option value="">Photo OK</option>
                    {RESHOOT_REASONS.map((r) => (
                      <option key={r} value={r}>
                        Reshoot: {r.replace(/_/g, ' ')}
                      </option>
                    ))}
                  </select>
                )}
              </div>
            );
          })}
        </div>
      </Card>

      {d.template.sections.map((s) => (
        <Card key={s.code} className="space-y-2">
          <h2 className="font-semibold">{s.label}</h2>
          <ul className="divide-y divide-line">
            {d.template.items
              .filter((i) => i.section === s.code)
              .map((item) => {
                const a = answers.get(item.code);
                const shown = item.input_type === 'flag' ? (a?.value === true ? 'YES' : a?.value === false ? 'no' : '—') : (a?.severity ?? '—');
                return (
                  <li key={item.code} className="flex items-center justify-between gap-2 py-2 text-sm">
                    <div>
                      <p>{item.label}</p>
                      {a?.note && <p className="text-xs text-muted">{a.note}</p>}
                    </div>
                    <div className="flex items-center gap-2">
                      <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${item.input_type === 'flag' && a?.value === true ? 'bg-red-50 text-red-700' : severityTone(a?.severity ?? null)}`}>
                        {shown}
                      </span>
                      {reviewing && item.input_type === 'condition' && (
                        <select
                          className="rounded-lg border border-line bg-surface px-1 py-1 text-xs"
                          value={adjust[item.code] ?? ''}
                          onChange={(e) => setAdjust((x) => ({ ...x, [item.code]: e.target.value }))}
                          aria-label={`Adjust ${item.label}`}
                        >
                          <option value="">keep</option>
                          {SEVERITIES.map((sv) => (
                            <option key={sv} value={sv}>
                              → {sv}
                            </option>
                          ))}
                        </select>
                      )}
                    </div>
                  </li>
                );
              })}
          </ul>
        </Card>
      ))}

      <Card className="space-y-2 text-sm">
        <h2 className="font-semibold">Tyres, damage, OBD</h2>
        <p>
          {d.tyres.map((t) => `${t.position.toUpperCase()} ${t.tread_mm} mm`).join(' · ') || 'No tyre readings'}
        </p>
        <p>{d.damages.length ? d.damages.map((x) => `${x.panel_code}: ${x.damage_type} (sev ${x.severity})`).join(' · ') : 'No damage marked'}</p>
        <p>{d.obd_codes.length ? d.obd_codes.map((o) => `${o.code} (${o.status})`).join(' · ') : 'No OBD codes'}</p>
      </Card>

      {reviewing && (
        <Card className="space-y-3">
          <h2 className="font-semibold">Decision</h2>
          <Field label="Notes (required to reject)">
            <Input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Anything the inspector or ops should know" />
          </Field>
          <div className="grid gap-2">
            <Button onClick={() => decide('approved')} disabled={busy || reshootCount > 0 || openCritical > 0} title={openCritical ? 'Critical integrity flags are open' : undefined}>
              Approve and generate report
            </Button>
            <Button variant="secondary" onClick={() => decide('reshoot')} disabled={busy || reshootCount === 0}>
              Request {reshootCount || ''} reshoot{reshootCount === 1 ? '' : 's'}
            </Button>
            <Button variant="danger" onClick={() => decide('rejected')} disabled={busy || notes.trim().length < 3}>
              Reject (send a new inspector)
            </Button>
          </div>
        </Card>
      )}
    </div>
  );
}
