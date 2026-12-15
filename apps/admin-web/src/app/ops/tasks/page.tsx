'use client';

import type { ApiPage, OpsTaskView } from '@trust-drive/contracts';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { Alert, Button, Card, Select, Spinner } from '@trust-drive/web-kit/ui';
import { api, errorMessage } from '@trust-drive/web-kit/api';

export default function OpsTasksPage() {
  const [assignee, setAssignee] = useState<'me' | 'unassigned' | 'any'>('any');
  const [tasks, setTasks] = useState<OpsTaskView[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const res = await api<ApiPage<OpsTaskView>>(`/ops/tasks?assignee=${assignee}&limit=50`);
      setTasks(res.data);
    } catch (err) {
      setError(errorMessage(err));
      setTasks([]);
    }
  }, [assignee]);

  useEffect(() => {
    void load();
  }, [load]);

  async function complete(id: string) {
    try {
      await api(`/ops/tasks/${id}/complete`, { method: 'POST', json: {} });
      await load();
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  return (
    <div className="space-y-3">
      <h1 className="text-xl font-bold">Tasks</h1>
      <Select value={assignee} onChange={(e) => setAssignee(e.target.value as typeof assignee)} aria-label="Show">
        <option value="any">All open tasks I can see</option>
        <option value="me">Assigned to me</option>
        <option value="unassigned">Unassigned</option>
      </Select>
      {error && <Alert>{error}</Alert>}
      {tasks === null ? (
        <Spinner />
      ) : tasks.length === 0 ? (
        <Card className="text-sm text-muted">Nothing to do right now.</Card>
      ) : (
        <ul className="space-y-2">
          {tasks.map((t) => {
            const overdue = t.due_at && new Date(t.due_at).getTime() < Date.now();
            return (
              <li key={t.id}>
                <Card className="space-y-2">
                  <p className="font-medium">{t.title}</p>
                  <p className={`text-xs ${overdue ? 'font-semibold text-red-600' : 'text-muted'}`}>
                    {t.due_at ? `Due ${new Date(t.due_at).toLocaleString('en-IN')}` : 'No due time'} · priority {t.priority}
                  </p>
                  <div className="flex gap-2">
                    {t.entity_type === 'acquisition_case' && (
                      <Link href={`/ops/cases/${t.entity_id}`} className="inline-flex min-h-11 items-center rounded-xl px-3 text-sm font-semibold text-brand-600">
                        Open lead
                      </Link>
                    )}
                    {t.entity_type === 'intake_car' && (
                      <Link href="/ops/new-cars" className="inline-flex min-h-11 items-center rounded-xl px-3 text-sm font-semibold text-brand-600">
                        Open new cars
                      </Link>
                    )}
                    <Button variant="secondary" onClick={() => complete(t.id)}>
                      Mark done
                    </Button>
                  </div>
                </Card>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
