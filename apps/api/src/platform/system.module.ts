import { Controller, Get, Header, Headers, Inject, Injectable, Module } from '@nestjs/common';
import { readdirSync } from 'node:fs';
import { timingSafeEqual } from 'node:crypto';
import { sql } from 'kysely';
import { APP_CONFIG, type AppConfig } from '../config/env';
import { Errors } from '../common/errors';
import { CurrentActor, Public, RequirePermission } from '../common/request-context';
import { DB, type Db } from '../db/database';
import { MIGRATIONS_DIR } from '../db/migrator';
import type { Actor } from '../identity/actor';
import { httpMetrics } from './observability';

export interface HealthSignal {
  key: string;
  label: string;
  value: number;
  unit: string;
  status: 'ok' | 'warn' | 'critical';
  hint: string;
}

/** Thresholds: [warn at or above, critical at or above]. */
const T = {
  db_latency_ms: [200, 1000],
  migrations_pending: [1, 1],
  outbox_pending: [100, 1000],
  outbox_oldest_seconds: [120, 900],
  notifications_queued: [200, 2000],
  notifications_failed_24h: [1, 50],
  webhook_errors_24h: [1, 20],
  job_failures_24h: [1, 20],
  refunds_stuck: [1, 1],
  ledger_unbalanced_24h: [1, 1],
  unassigned_inspections_24h: [1, 10],
} as const;

const HINTS: Record<keyof typeof T, [string, string]> = {
  db_latency_ms: ['Database round trip', 'Slow database: check connections, locks and load'],
  migrations_pending: ['Migrations not yet applied', 'Run db:migrate before (or with) the deploy'],
  outbox_pending: ['Domain events waiting for the worker', 'Is the worker running?'],
  outbox_oldest_seconds: ['Age of the oldest undispatched event', 'Worker stuck or down: notifications and follow-ups are delayed'],
  notifications_queued: ['SMS / WhatsApp / push waiting to send', 'Provider slow or worker down'],
  notifications_failed_24h: ['Messages that gave up after retries', 'Check the SMS provider and templates'],
  webhook_errors_24h: ['Payment webhooks that could not be applied', 'Check payments vs Razorpay dashboard; reconciliation retries'],
  job_failures_24h: ['Scheduled jobs that failed', 'Read worker logs for the failing queue'],
  refunds_stuck: ['Refunds still requested after 3 attempts', 'Process manually in the Razorpay dashboard'],
  ledger_unbalanced_24h: ['Journal entries whose debits ≠ credits', 'Should be impossible (DB trigger): investigate immediately'],
  unassigned_inspections_24h: ['Inspections in the next 24 h with no inspector', 'Use Auto-assign on the Inspections screen'],
};

@Injectable()
export class SystemService {
  constructor(@Inject(DB) private readonly db: Db) {}

  async signals(): Promise<HealthSignal[]> {
    const t0 = performance.now();
    await sql`select 1`.execute(this.db);
    const latency = Math.round(performance.now() - t0);
    const files = readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).length;
    const q = await sql<Record<string, string | null>>`
      select
        (select count(*) from migrations.applied)::text as applied,
        (select count(*) from platform.outbox_events where dispatched_at is null)::text as outbox_pending,
        (select coalesce(extract(epoch from now() - min(occurred_at)), 0) from platform.outbox_events where dispatched_at is null)::int::text as outbox_oldest_seconds,
        (select count(*) from notify.notifications where status = 'queued')::text as notifications_queued,
        (select count(*) from notify.notifications where status = 'failed' and (channel <> 'push' or attempts >= 5) and created_at > now() - interval '1 day')::text as notifications_failed_24h,
        (select count(*) from platform.webhook_events where error is not null and received_at > now() - interval '1 day')::text as webhook_errors_24h,
        (select count(*) from pgboss.job where state = 'failed' and created_on > now() - interval '1 day')::text as job_failures_24h,
        (select count(*) from commerce.refunds where status = 'requested' and attempts >= 3)::text as refunds_stuck,
        (select count(*) from (select l.entry_id from finance.journal_lines l join finance.journal_entries e on e.id = l.entry_id
                                where e.posted_at > now() - interval '1 day' group by l.entry_id having sum(l.debit_paise) <> sum(l.credit_paise)) x)::text as ledger_unbalanced_24h,
        (select count(*) from inspection.inspection_jobs where status = 'unassigned' and scheduled_start between now() and now() + interval '1 day')::text as unassigned_inspections_24h`.execute(this.db);
    const r = q.rows[0]!;
    const values: Record<keyof typeof T, number> = {
      db_latency_ms: latency,
      migrations_pending: Math.max(0, files - Number(r.applied)),
      outbox_pending: Number(r.outbox_pending),
      outbox_oldest_seconds: Number(r.outbox_oldest_seconds),
      notifications_queued: Number(r.notifications_queued),
      notifications_failed_24h: Number(r.notifications_failed_24h),
      webhook_errors_24h: Number(r.webhook_errors_24h),
      job_failures_24h: Number(r.job_failures_24h),
      refunds_stuck: Number(r.refunds_stuck),
      ledger_unbalanced_24h: Number(r.ledger_unbalanced_24h),
      unassigned_inspections_24h: Number(r.unassigned_inspections_24h),
    };
    return (Object.keys(T) as (keyof typeof T)[]).map((key) => {
      const v = values[key];
      const [warn, crit] = T[key];
      const status = v >= crit ? 'critical' : v >= warn ? 'warn' : 'ok';
      return { key, label: HINTS[key][0], value: v, unit: key.endsWith('_ms') ? 'ms' : key.endsWith('_seconds') ? 's' : '', status, hint: status === 'ok' ? '' : HINTS[key][1] };
    });
  }

  async prometheus(): Promise<string> {
    const lines = [httpMetrics.render()];
    for (const s of await this.signals()) {
      lines.push(`# HELP td_${s.key} ${s.label}`, `# TYPE td_${s.key} gauge`, `td_${s.key} ${s.value}`);
    }
    lines.push('# HELP td_process_uptime_seconds Process uptime', '# TYPE td_process_uptime_seconds gauge', `td_process_uptime_seconds ${Math.round(process.uptime())}`);
    return `${lines.join('\n')}\n`;
  }
}

/** Prometheus scrape endpoint (outside /v1). Protected by METRICS_TOKEN (required in production). */
@Controller()
export class MetricsController {
  constructor(
    private readonly system: SystemService,
    @Inject(APP_CONFIG) private readonly cfg: AppConfig,
  ) {}

  @Public()
  @Get('metrics')
  @Header('Content-Type', 'text/plain; version=0.0.4; charset=utf-8')
  @Header('Cache-Control', 'no-store')
  async metrics(@Headers('authorization') auth?: string) {
    const token = this.cfg.METRICS_TOKEN;
    if (token) {
      const given = Buffer.from(auth?.startsWith('Bearer ') ? auth.slice(7) : '');
      const want = Buffer.from(token);
      if (given.length !== want.length || !timingSafeEqual(given, want)) throw Errors.unauthenticated('Metrics token required');
    }
    return this.system.prometheus();
  }
}

/** Public switches the web app needs to show or hide whole areas (no secrets). */
@Controller('features')
export class FeaturesController {
  constructor(@Inject(APP_CONFIG) private readonly cfg: AppConfig) {}

  @Public()
  @Get()
  @Header('Cache-Control', 'public, max-age=60')
  features() {
    return { data: { trade_marketplace: this.cfg.tradeMarketplace } };
  }
}

@Controller('ops/system')
export class SystemController {
  constructor(private readonly system: SystemService) {}

  @RequirePermission('settings.manage')
  @Get('health')
  async health(@CurrentActor() _a: Actor) {
    const signals = await this.system.signals();
    const status = signals.some((s) => s.status === 'critical') ? 'critical' : signals.some((s) => s.status === 'warn') ? 'warn' : 'ok';
    return { data: { status, checked_at: new Date().toISOString(), uptime_seconds: Math.round(process.uptime()), signals } };
  }
}

@Module({ controllers: [MetricsController, FeaturesController, SystemController], providers: [SystemService], exports: [SystemService] })
export class SystemModule {}
