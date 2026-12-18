'use client';

import type { AdminSubmissionCounts, ApiPage, InspectionJobView, OpsTaskView } from '@trust-drive/contracts';
import { Barlow_Condensed } from 'next/font/google';
import Image from 'next/image';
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

// Looks only: the same yard look as the staff sign-in page.
const sign = Barlow_Condensed({ subsets: ['latin'], weight: ['600', '700'], display: 'swap' });
const C = { yard: '#0E3B22', brand: '#17832C', tag: '#F2C230', ink: '#0F1F16' };
const PATHS = {
  list: 'M9 6h11M9 12h11M9 18h11M4 6l1 1 2-2M4 12l1 1 2-2M4 18l1 1 2-2',
  lead: 'M16 19v-1a4 4 0 00-4-4H6a4 4 0 00-4 4v1M9 10a3 3 0 100-6 3 3 0 000 6zm8 0h5m-2.5-2.5v5',
  job: 'M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2m-6 9l2 2 4-4',
  clock: 'M12 22a10 10 0 100-20 10 10 0 000 20zM12 7v5l3 2',
  shield: 'M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6zM8.5 12l2.5 2.5 4.5-5',
  star: 'M12 3l2.7 5.6 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.9 1-6.1-4.4-4.3 6.1-.9z',
};
const TILE_ICON: Record<string, keyof typeof PATHS> = {
  'v-review': 'star',
  'v-final': 'shield',
  leads: 'lead',
  'j-unassigned': 'job',
  'j-overdue': 'clock',
  'j-today': 'job',
  qc: 'shield',
  tasks: 'list',
  't-overdue': 'clock',
};
function Glyph({ name, className = 'h-5 w-5' }: { name: keyof typeof PATHS; className?: string }) {
  return (
    <svg aria-hidden viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" className={className}>
      <path d={PATHS[name]} />
    </svg>
  );
}
/** The time, ticking, in India time. Only in the browser, so the page never shows a wrong time. */
function Clock() {
  const [now, setNow] = useState<Date | null>(null);
  useEffect(() => {
    setNow(new Date());
    const id = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(id);
  }, []);
  return <span className={`${sign.className} text-2xl font-semibold tabular-nums`}>{now?.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit', timeZone: 'Asia/Kolkata' }) ?? '\u00a0'}</span>;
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
    <div className="space-y-5 pb-16 md:pb-0">
      {/* Welcome band, in the yard look of the staff sign-in */}
      <section className="relative isolate overflow-hidden rounded-3xl px-6 py-7 text-white shadow-[0_24px_60px_-30px_rgba(6,20,12,0.8)] sm:px-8" style={{ backgroundColor: C.yard }}>
        <Image src="/images/login/hero.jpg" alt="" fill sizes="(min-width: 768px) 70vw, 100vw" className="-z-20 object-cover opacity-20 mix-blend-luminosity" />
        <div aria-hidden className="absolute inset-0 -z-10" style={{ background: `linear-gradient(100deg, ${C.yard} 35%, transparent 100%)` }} />
        <div
          aria-hidden
          className="absolute inset-y-0 right-0 -z-10 w-1/2 opacity-20"
          style={{ backgroundImage: 'repeating-linear-gradient(115deg, transparent 0 70px, rgba(255,255,255,0.9) 70px 75px)', maskImage: 'linear-gradient(to right, transparent, black)', WebkitMaskImage: 'linear-gradient(to right, transparent, black)' }}
        />
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <span className={`${sign.className} inline-block rounded-md px-2.5 py-0.5 text-base font-bold`} style={{ backgroundColor: C.tag, color: C.ink }}>
              Staff
            </span>
            <h1 className={`${sign.className} mt-3 text-4xl font-bold leading-none sm:text-5xl`}>Hello{me?.name ? `, ${me.name}` : ''}</h1>
            <p className="mt-3 text-base text-emerald-50/85">{waiting > 0 ? `${waiting} thing${waiting === 1 ? '' : 's'} need${waiting === 1 ? 's' : ''} attention.` : 'Nothing is waiting on you right now.'}</p>
          </div>
          <div className="text-right text-emerald-50">
            <Clock />
          </div>
        </div>
      </section>

      <ul className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {tiles.map((t) => {
          const hot = t.urgent && (t.value ?? 0) > 0;
          return (
            <li key={t.key}>
              <Link
                href={t.href}
                className={`group relative flex h-full flex-col gap-3 overflow-hidden rounded-2xl border bg-surface p-4 pl-5 transition hover:-translate-y-0.5 hover:shadow-lg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-500 motion-reduce:transition-none motion-reduce:hover:translate-y-0 ${hot ? 'border-amber-300' : 'border-line hover:border-brand-500'}`}
              >
                <span aria-hidden className="absolute inset-y-0 left-0 w-1.5" style={{ backgroundColor: hot ? C.tag : C.brand }} />
                <span className={`grid h-9 w-9 place-items-center rounded-xl ${hot ? 'bg-amber-50 text-amber-700' : 'bg-brand-50 text-brand-700'}`}>
                  <Glyph name={TILE_ICON[t.key] ?? 'list'} />
                </span>
                <span className={`${sign.className} block text-4xl font-bold leading-none tabular-nums`} style={{ color: C.ink }}>
                  {t.value ?? '–'}
                  {t.more ? '+' : ''}
                </span>
                <span className="block text-sm text-muted">{t.label}</span>
              </Link>
            </li>
          );
        })}
      </ul>

      {can('ops.task.read') && (
        <Card className="space-y-2">
          <div className="flex items-center justify-between gap-3">
            <h2 className={`${sign.className} text-2xl font-bold`} style={{ color: C.ink }}>
              Next on my list
            </h2>
            <Link href="/ops/tasks" className="shrink-0 text-sm font-semibold text-brand-600">
              All actions →
            </Link>
          </div>
          {tasks.length === 0 ? (
            <div className="flex flex-col items-center gap-3 py-8 text-center">
              <span className="grid h-14 w-14 place-items-center rounded-2xl bg-brand-50 text-brand-700 ring-1 ring-brand-100">
                <Glyph name="list" className="h-7 w-7" />
              </span>
              <p className="text-sm text-muted">No open tasks.</p>
            </div>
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
