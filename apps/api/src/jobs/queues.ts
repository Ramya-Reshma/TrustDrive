import PgBoss from 'pg-boss';

/** Every pg-boss queue the worker uses. Queues are created by the migrator, not at runtime. */
export const QUEUES = ['notifications.deliver', 'offers.expire', 'payments.reconcile', 'auctions.tick', 'listings.expire', 'invoices.remind', 'payouts.reconcile', 'rto.remind', 'auctions.postwin', 'auctions.alerts', 'auctions.integrity', 'media.plate_mask'] as const;
export type QueueName = (typeof QUEUES)[number];
/** pg-boss 10 internal queue used by its cron scheduler (src/timekeeper.js `QUEUES.SEND_IT`). */
export const PGBOSS_CRON_QUEUE = '__pgboss__send-it';

/** Installs/upgrades pg-boss's schema and creates queues. Runs as the schema owner during `db:migrate`. */
export async function installJobQueues(connectionString: string): Promise<void> {
  const boss = new PgBoss({ connectionString, schema: 'pgboss', supervise: false, schedule: false });
  boss.on('error', (err) => console.error(`pg-boss: ${err.message}`));
  await boss.start();
  try {
    const existing = new Set((await boss.getQueues()).map((q) => q.name));
    for (const q of QUEUES) if (!existing.has(q)) await boss.createQueue(q);
    // pg-boss's scheduler sends cron jobs through this internal queue. It tries to create it at worker
    // start-up but swallows the error, and the worker's role (td_app) may not create tables, so without
    // this no scheduled job would ever run.
    if (!existing.has(PGBOSS_CRON_QUEUE)) await boss.createQueue(PGBOSS_CRON_QUEUE);
  } finally {
    await boss.stop({ graceful: false, wait: true });
  }
}
