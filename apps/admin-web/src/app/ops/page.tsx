'use client';

import type { AdminSubmissionCounts, ApiPage, InspectionJobView, OpsTaskView } from '@trust-drive/contracts';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Card, Spinner } from '@trust-drive/web-kit/ui';
import { api } from '@trust-drive/web-kit/api';
import { useSession } from '@trust-drive/web-kit/session';

interface Tile {
  key: string;
  label: string;
  value: number | null;
  more?: boolean;
  href: string;
  urgent?: boolean;
}

const OPEN_JOB = ['unassigned', 'assigned'];
const istDay = (d: Date) => d.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });

/**
 * Back-office home: what needs attention now, each linking to where it is handled. Counts come from the same APIs
 * as the pages they link to, and only areas the person may open are shown.
 */
export default function OpsHomePage() {
  const { me } = useSession();
  const can = (p: string) => !!me?.permissions.includes(p);
  const [tiles, setTiles] = useState<Tile[] | null>(null);
  const [tasks, setTasks] = useState<OpsTaskView[]>([]);

  useEffect(() => {
    if (!me) return;
    const has = (p: string) => me.permissions.includes(p);
    let live = true;
    (async () => {
      const out: Tile[] = [];
      const now = new Date();
      const today = istDay(now);
      const [verified, leads, jobs, qc, myTasks] = await Promise.all([
        has('verified_listing.manage') ? api<{ data: AdminSubmissionCounts }>('/ops/verified/summary').then((r) => r.data).catch(() => null) : null,
        has('acquisition.case.read') ? api<ApiPage<unknown>>('/ops/cases?status=new&limit=100').catch(() => null) : null,
        has('inspection.job.read') ? api<{ data: InspectionJobView[] }>('/ops/inspection-jobs?limit=200').then((r) => r.data).catch(() => null) : null,
        has('inspection.qc.review') ? api<{ data: unknown[] }>('/ops/qc/queue').then((r) => r.data).catch(() => null) : null,
        has('ops.task.read') ? api<ApiPage<OpsTaskView>>('/ops/tasks?limit=100').catch(() => null) : null,
      ]);
      if (verified) {
        out.push({ key: 'v-review', label: 'Verified listings to review', value: verified.by_status.pending_admin_review ?? 0, href: '/ops/verified', urgent: true });
        out.push({ key: 'v-final', label: 'Waiting for your final approval', value: verified.by_status.pending_final_approval ?? 0, href: '/ops/verified', urgent: true });
      }
      if (leads) out.push({ key: 'leads', label: 'New seller leads', value: leads.data.length, more: leads.page.has_more, href: '/ops/cases', urgent: true });
      if (jobs) {
        const open = jobs.filter((j) => OPEN_JOB.includes(j.status));
        out.push({ key: 'j-unassigned', label: 'Inspections without an inspector', value: jobs.filter((j) => j.status === 'unassigned').length, href: '/ops/jobs', urgent: true });
        out.push({ key: 'j-overdue', label: 'Inspections overdue', value: open.filter((j) => new Date(j.scheduled_start) < now).length, href: '/ops/jobs', urgent: true });
        out.push({ key: 'j-today', label: 'Inspections booked today', value: open.filter((j) => istDay(new Date(j.scheduled_start)) === today).length, href: '/ops/jobs' });
      }
      if (qc) out.push({ key: 'qc', label: 'Inspections waiting for QC', value: qc.length, href: '/ops/qc', urgent: true });
      if (myTasks) {
        out.push({ key: 'tasks', label: 'My open tasks', value: myTasks.data.length, more: myTasks.page.has_more, href: '/ops/tasks' });
        out.push({ key: 't-overdue', label: 'My tasks overdue', value: myTasks.data.filter((t) => t.due_at && new Date(t.due_at) < now).length, href: '/ops/tasks', urgent: true });
      }
      if (live) {
        setTiles(out);
        setTasks((myTasks?.data ?? []).slice().sort((a, b) => a.priority - b.priority || (a.due_at ?? '').localeCompare(b.due_at ?? '')).slice(0, 5));
      }
    })();
    return () => {
      live = false;
    };
  }, [me]);

  if (!tiles) return <Spinner />;
  const waiting = tiles.filter((t) => t.urgent && (t.value ?? 0) > 0).reduce((n, t) => n + (t.value ?? 0), 0);

  return (
    <div className="space-y-4 pb-16 md:pb-0">
      <div>
        <h1 className="text-xl font-bold">Hello{me?.name ? `, ${me.name}` : ''}</h1>
        <p className="text-sm text-muted">{waiting > 0 ? `${waiting} thing${waiting === 1 ? '' : 's'} need${waiting === 1 ? 's' : ''} attention.` : 'Nothing is waiting on you right now.'}</p>
      </div>

      <ul className="grid grid-cols-2 gap-2 lg:grid-cols-4">
        {tiles.map((t) => {
          const hot = t.urgent && (t.value ?? 0) > 0;
          return (
            <li key={t.key}>
              <Link href={t.href} className={`block h-full rounded-2xl border p-3 transition hover:border-brand-500 ${hot ? 'border-amber-300 bg-amber-50' : 'border-line bg-surface'}`}>
                <span className="block text-2xl font-bold tabular-nums">
                  {t.value ?? '–'}
                  {t.more ? '+' : ''}
                </span>
                <span className="block text-xs text-muted">{t.label}</span>
              </Link>
            </li>
          );
        })}
      </ul>

      {can('ops.task.read') && (
        <Card className="space-y-2">
          <div className="flex items-center justify-between gap-3">
            <h2 className="font-semibold">Next on my list</h2>
            <Link href="/ops/tasks" className="shrink-0 text-sm font-semibold text-brand-600">
              All actions →
            </Link>
          </div>
          {tasks.length === 0 ? (
            <p className="text-sm text-muted">No open tasks.</p>
          ) : (
            <ul className="divide-y divide-line text-sm">
              {tasks.map((t) => (
                <li key={t.id} className="flex items-start justify-between gap-3 py-2">
                  <span className="min-w-0">{t.title}</span>
                  {t.due_at && (
                    <span className={`shrink-0 text-xs ${new Date(t.due_at) < new Date() ? 'font-semibold text-red-700' : 'text-muted'}`}>
                      {new Date(t.due_at).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}
                    </span>
                  )}
                </li>
              ))}
            </ul>
          )}
        </Card>
      )}
    </div>
  );
}
