import PgBoss from 'pg-boss';

/** Every pg-boss queue the worker uses. Queues are created by the migrator, not at runtime. */
export const QUEUES = ['notifications.deliver', 'offers.expire', 'payments.reconcile'] as const;
export type QueueName = (typeof QUEUES)[number];

/** Installs/upgrades pg-boss's schema and creates queues. Runs as the schema owner during `db:migrate`. */
export async function installJobQueues(connectionString: string): Promise<void> {
  const boss = new PgBoss({ connectionString, schema: 'pgboss', supervise: false, schedule: false });
  boss.on('error', (err) => console.error(`pg-boss: ${err.message}`));
  await boss.start();
  try {
    const existing = new Set((await boss.getQueues()).map((q) => q.name));
    for (const q of QUEUES) if (!existing.has(q)) await boss.createQueue(q);
  } finally {
    await boss.stop({ graceful: false, wait: true });
  }
}
