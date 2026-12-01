import { loadRootEnv } from '../config/env';
import { runMigrations } from '../db/migrator';
import { installJobQueues, QUEUES } from '../jobs/queues';

async function main() {
  loadRootEnv();
  const target = process.argv.includes('--test') ? 'TEST_DATABASE_URL_MIGRATOR' : 'DATABASE_URL_MIGRATOR';
  const url = process.env[target];
  if (!url) throw new Error(`${target} is not set (see .env.example)`);
  const { applied, skipped } = await runMigrations(url);
  console.log(`Migrations: ${applied.length} applied, ${skipped.length} already up to date.`);
  for (const f of applied) console.log(`  + ${f}`);
  await installJobQueues(url);
  console.log(`Job queues ready: ${QUEUES.join(', ')}`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
