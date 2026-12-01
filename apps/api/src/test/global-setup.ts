import { loadRootEnv } from '../config/env';
import { resetDatabase, runMigrations } from '../db/migrator';

/** Runs once per test run: rebuild the test database from migrations. */
export default async function setup(): Promise<void> {
  loadRootEnv();
  const url = process.env.TEST_DATABASE_URL_MIGRATOR;
  if (!url) throw new Error('TEST_DATABASE_URL_MIGRATOR is not set. Run `pnpm db:setup`.');
  await resetDatabase(url);
  await runMigrations(url);
}
