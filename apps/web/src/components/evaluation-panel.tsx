'use client';

import type { InspectionJobView, InspectorView } from '@trust-drive/contracts';
import Link from 'next/link';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Alert, Button, Card, Field, Input, Select, StatusBadge } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';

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
