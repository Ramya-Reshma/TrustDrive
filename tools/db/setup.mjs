// One-time local setup: creates .env, initialises an embedded PostgreSQL 16 cluster in .data/pg16,
// creates the dev and test databases, and the restricted application role `td_app`.
// Safe to re-run: every step is skipped when already done.
import { existsSync } from 'node:fs';
import EmbeddedPostgres from 'embedded-postgres';
import { DATA_DIR, ensureEnvFile, loadEnv } from './env.mjs';

const created = ensureEnvFile();
console.log(created ? 'Created .env with generated local secrets.' : '.env already exists; keeping it.');
const env = loadEnv();

const pg = new EmbeddedPostgres({
  databaseDir: DATA_DIR,
  user: 'postgres',
  password: env.PG_SUPERUSER_PASSWORD,
  port: Number(env.PG_PORT),
  persistent: true,
  // Always UTF-8 (Windows would otherwise default to the WIN1252 code page).
  initdbFlags: ['--encoding=UTF8', '--locale=C'],
});

const fresh = !existsSync(DATA_DIR);
if (fresh) {
  console.log(`Initialising PostgreSQL cluster in ${DATA_DIR} ...`);
  await pg.initialise();
}
await pg.start();
try {
  const client = pg.getPgClient();
  await client.connect();
  const role = await client.query(`select 1 from pg_roles where rolname = 'td_app'`);
  if (role.rowCount === 0) {
    // Password comes from our own generated .env; quote_literal via format() avoids injection.
    await client.query(`do $$ begin execute format('create role td_app login password %L', '${env.PG_APP_PASSWORD.replace(/'/g, "''")}'); end $$`);
    console.log('Created role td_app.');
  }
  for (const db of ['trust_drive', 'trust_drive_test']) {
    const exists = await client.query('select 1 from pg_database where datname = $1', [db]);
    if (exists.rowCount === 0) {
      await client.query(`create database ${db}`);
      console.log(`Created database ${db}.`);
    }
    await client.query(`grant connect on database ${db} to td_app`);
  }
  await client.end();
} finally {
  await pg.stop();
}
console.log('Database setup complete. Next: `pnpm db:start` (keep it running), then `pnpm db:migrate`.');
