'use client';

import type { InspectionJobView, InspectorView } from '@trust-drive/contracts';
import Link from 'next/link';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Alert, Button, Card, Field, Input, Select, StatusBadge } from '@trust-drive/web-kit/ui';
import { api, errorMessage } from '@trust-drive/web-kit/api';

interface Evaluation {
  job: InspectionJobView | null;
  report: { id: string; overall_score: number; retail_eligible: boolean; red_flags: string[]; version: number } | null;
}

/** Case page block: schedule the evaluation inspection, see its status and the resulting report. */
export function EvaluationPanel({ caseId, caseStatus, caseVersion, canManage, onChanged }: {
  caseId: string;
  caseStatus: string;
  caseVersion: number;
  canManage: boolean;
  onChanged: () => void;
}) {
  const [evaluation, setEvaluation] = useState<Evaluation | null>(null);
  const [inspectors, setInspectors] = useState<InspectorView[]>([]);
  const [when, setWhen] = useState('');
  const [address, setAddress] = useState('');
  const [assignee, setAssignee] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setEvaluation((await api<{ data: Evaluation }>(`/ops/cases/${caseId}/evaluation`)).data);
    } catch {
      setEvaluation({ job: null, report: null });
    }
  }, [caseId]);

  useEffect(() => {
    void load();
    if (canManage) api<{ data: InspectorView[] }>('/ops/inspectors').then((r) => setInspectors(r.data)).catch(() => {});
  }, [load, canManage]);

  const activeJob = evaluation?.job && !['approved', 'cancelled'].includes(evaluation.job.status) ? evaluation.job : null;
  const canSchedule = canManage && !activeJob && (caseStatus === 'qualifying' || caseStatus === 'evaluation_scheduled');

  async function schedule(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api(`/ops/cases/${caseId}/evaluation-jobs`, {
        method: 'POST',
        json: { case_version: caseVersion, scheduled_start: new Date(when).toISOString(), address, ...(assignee ? { assignee_id: assignee } : {}) },
      });
      await load();
      onChanged();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="space-y-3">
      <h2 className="font-semibold">Inspection</h2>
      {evaluation?.report && (
        <div className={`rounded-xl p-3 ${evaluation.report.retail_eligible ? 'bg-brand-50' : 'bg-amber-50'}`}>
          <p className="text-sm text-muted">Report v{evaluation.report.version}</p>
          <p className="text-2xl font-bold">
            {evaluation.report.overall_score.toFixed(1)}
            <span className="text-base font-medium text-muted"> / 10</span>
          </p>
          <p className="text-sm">{evaluation.report.retail_eligible ? 'Eligible for retail' : 'Not eligible for retail'}</p>
          {evaluation.report.red_flags.length > 0 && (
            <p className="mt-1 text-sm font-medium text-red-700">Red flags: {evaluation.report.red_flags.map((f) => f.replace(/_/g, ' ')).join(', ')}</p>
          )}
        </div>
      )}
      {evaluation?.job && (
        <div className="flex items-center justify-between rounded-xl bg-canvas p-3 text-sm">
          <div>
            <p className="font-medium">
              {evaluation.job.job_number} · {evaluation.job.purpose}
            </p>
            <p className="text-xs text-muted">
              {new Date(evaluation.job.scheduled_start).toLocaleString('en-IN')} · {evaluation.job.assignee_name ?? 'Unassigned'}
            </p>
            {evaluation.job.latest_inspection && (
              <Link href={`/ops/qc/${evaluation.job.latest_inspection.id}`} className="text-xs font-semibold text-brand-600">
                Open inspection ({evaluation.job.latest_inspection.status.replace(/_/g, ' ')})
              </Link>
            )}
          </div>
          <StatusBadge status={evaluation.job.status} />
        </div>
      )}
      {activeJob && <JobControls job={activeJob} inspectors={inspectors} canManage={canManage} onChanged={() => { void load(); onChanged(); }} />}
      {canSchedule && (
        <form onSubmit={schedule} className="space-y-3">
          <Field label="Inspection date & time">
            <Input type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} required />
          </Field>
          <Field label="Address">
            <Input value={address} onChange={(e) => setAddress(e.target.value)} placeholder="House, street, area" minLength={5} required />
          </Field>
          <Field label="Inspector (optional)">
            <select
              className="block min-h-11 w-full rounded-xl border border-line bg-surface px-3 text-base"
              value={assignee}
              onChange={(e) => setAssignee(e.target.value)}
            >
              <option value="">Assign later</option>
              {inspectors.map((i) => (
                <option key={i.id} value={i.id}>
                  {i.name ?? i.phone_masked}
                </option>
              ))}
            </select>
          </Field>
          {error && <Alert>{error}</Alert>}
          <Button type="submit" className="w-full" disabled={busy || !when || address.length < 5}>
            Schedule inspection
          </Button>
        </form>
      )}
      {!evaluation?.job && !canSchedule && <p className="text-sm text-muted">Qualify the lead to schedule an inspection.</p>}
    </Card>
  );
}

/**
 * What can be done about an open inspection from the case page: see whether it is overdue and where the inspector
 * does it, change the inspector, or cancel it (with a reason) so a new one can be booked. Started inspections can't
 * be changed here.
 */
function JobControls({ job, inspectors, canManage, onChanged }: { job: InspectionJobView; inspectors: InspectorView[]; canManage: boolean; onChanged: () => void }) {
  const [inspector, setInspector] = useState('');
  const [reason, setReason] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const notStarted = (job.status === 'unassigned' || job.status === 'assigned') && !job.latest_inspection;
  const overdue = notStarted && new Date(job.scheduled_start).getTime() < Date.now();
  const where = job.template_code === 'verified' ? 'the inspector portal on the web or the Trust Drive Inspector app' : 'the Trust Drive Inspector phone app';

  async function call(path: string, json: Record<string, unknown>, done: string) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await api(`/ops/inspection-jobs/${job.id}/${path}`, { method: 'POST', json: { version: job.version, ...json } });
      setNotice(done);
      setInspector('');
      setReason('');
      setConfirming(false);
      onChanged();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-3 text-sm">
      {overdue && (
        <Alert>
          This inspection was due {new Date(job.scheduled_start).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })} and hasn’t been started. Remind the inspector, change the inspector, or cancel it and book a new time.
        </Alert>
      )}
      <p className="text-muted">
        {job.status === 'unassigned' ? 'Choose an inspector. ' : ''}The inspector does this inspection in {where}. When it is submitted, it goes to the QC queue.
      </p>
      {error && <Alert>{error}</Alert>}
      {notice && <Alert kind="success">{notice}</Alert>}
      {canManage && notStarted && (
        <>
          <div className="flex gap-2">
            <div className="min-w-0 flex-1">
              <InspectorSelect inspectors={inspectors.filter((i) => i.id !== job.assignee_id)} value={inspector} onChange={setInspector} />
            </div>
            <Button variant="secondary" disabled={busy || !inspector} onClick={() => call('assign', { inspector_id: inspector }, 'Inspector changed and told.')}>
              {job.assignee_id ? 'Change' : 'Assign'}
            </Button>
          </div>
          <Field label="Cancel this inspection" hint="To book a different time or place. Give a reason; a new booking form appears after.">
            <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Seller asked for another day" />
          </Field>
          {confirming ? (
            <div className="space-y-2 rounded-xl bg-red-50 p-3">
              <p className="text-red-800">Cancel {job.job_number}? The inspector loses it from their list.</p>
              <div className="grid grid-cols-2 gap-2">
                <Button variant="danger" disabled={busy} onClick={() => call('cancel', { reason: reason.trim() }, `${job.job_number} cancelled. Book the new inspection below.`)}>
                  Yes, cancel
                </Button>
                <Button variant="secondary" disabled={busy} onClick={() => setConfirming(false)}>
                  Keep it
                </Button>
              </div>
            </div>
          ) : (
            <Button variant="danger" className="w-full" disabled={busy || reason.trim().length < 3} onClick={() => setConfirming(true)}>
              Cancel inspection
            </Button>
          )}
        </>
      )}
    </div>
  );
}

/** Small reusable inspector picker (jobs board). */
export function InspectorSelect({ inspectors, value, onChange }: { inspectors: InspectorView[]; value: string; onChange: (v: string) => void }) {
  return (
    <Select value={value} onChange={(e) => onChange(e.target.value)} aria-label="Inspector">
      <option value="">Choose inspector</option>
      {inspectors.map((i) => (
        <option key={i.id} value={i.id}>
          {i.name ?? i.phone_masked}
        </option>
      ))}
    </Select>
  );
}
