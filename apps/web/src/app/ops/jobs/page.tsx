'use client';

import type { InspectionJobView, InspectorView } from '@trust-drive/contracts';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { InspectorSelect } from '@/components/evaluation-panel';
import { Alert, Button, Card, Select, Spinner, StatusBadge } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { useSession } from '@/lib/session';

export default function OpsJobsPage() {
  const { me } = useSession();
  const canManage = !!me?.permissions.includes('inspection.job.manage');
  const [status, setStatus] = useState('');
  const [jobs, setJobs] = useState<InspectionJobView[] | null>(null);
  const [inspectors, setInspectors] = useState<InspectorView[]>([]);
  const [picked, setPicked] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const q = new URLSearchParams({ limit: '100', ...(status ? { status } : {}) });
      setJobs((await api<{ data: InspectionJobView[] }>(`/ops/inspection-jobs?${q}`)).data);
    } catch (err) {
      setError(errorMessage(err));
      setJobs([]);
    }
  }, [status]);

  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    if (canManage) api<{ data: InspectorView[] }>('/ops/inspectors').then((r) => setInspectors(r.data)).catch(() => {});
  }, [canManage]);

  async function assign(job: InspectionJobView) {
    const inspectorId = picked[job.id];
    if (!inspectorId) return;
    try {
      await api(`/ops/inspection-jobs/${job.id}/assign`, { method: 'POST', json: { version: job.version, inspector_id: inspectorId } });
      await load();
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  return (
    <div className="space-y-3">
      <h1 className="text-xl font-bold">Inspection jobs</h1>
      <Select value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Status">
        <option value="">All statuses</option>
        {['unassigned', 'assigned', 'in_progress', 'submitted', 'approved', 'cancelled'].map((s) => (
          <option key={s} value={s}>
            {s.replace(/_/g, ' ')}
          </option>
        ))}
      </Select>
      {error && <Alert>{error}</Alert>}
      {jobs === null ? (
        <Spinner />
      ) : jobs.length === 0 ? (
        <Card className="text-sm text-muted">No inspection jobs.</Card>
      ) : (
        <ul className="space-y-2">
          {jobs.map((j) => (
            <li key={j.id}>
              <Card className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="font-mono font-semibold">{j.registration ?? '—'}</span>
                  <StatusBadge status={j.status} />
                </div>
                <p className="text-xs text-muted">
                  {j.job_number} · {j.purpose} · {j.city} · {new Date(j.scheduled_start).toLocaleString('en-IN')}
                </p>
                <p className="text-sm">{j.address}</p>
                <p className="text-sm">
                  Inspector: <strong>{j.assignee_name ?? 'unassigned'}</strong>
                </p>
                <div className="flex flex-wrap gap-2">
                  {j.case_id && (
                    <Link href={`/ops/cases/${j.case_id}`} className="inline-flex min-h-11 items-center rounded-xl px-3 text-sm font-semibold text-brand-600">
                      Lead {j.case_number}
                    </Link>
                  )}
                  {j.latest_inspection && (
                    <Link href={`/ops/qc/${j.latest_inspection.id}`} className="inline-flex min-h-11 items-center rounded-xl px-3 text-sm font-semibold text-brand-600">
                      Inspection
                    </Link>
                  )}
                </div>
                {canManage && (j.status === 'unassigned' || j.status === 'assigned') && (
                  <div className="grid grid-cols-[1fr_auto] gap-2">
                    <InspectorSelect inspectors={inspectors} value={picked[j.id] ?? ''} onChange={(v) => setPicked((p) => ({ ...p, [j.id]: v }))} />
                    <Button onClick={() => assign(j)} disabled={!picked[j.id]}>
                      {j.assignee_id ? 'Reassign' : 'Assign'}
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
