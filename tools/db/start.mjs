// Runs the local embedded PostgreSQL in the foreground. Stop with Ctrl+C.
import { existsSync } from 'node:fs';
import EmbeddedPostgres from 'embedded-postgres';
import { DATA_DIR, loadEnv } from './env.mjs';

const env = loadEnv();
if (!existsSync(DATA_DIR)) {
  console.error('No database cluster found. Run `pnpm db:setup` first.');
  process.exit(1);
}
const pg = new EmbeddedPostgres({
  databaseDir: DATA_DIR,
  user: 'postgres',
  password: env.PG_SUPERUSER_PASSWORD,
  port: Number(env.PG_PORT),
  persistent: true,
});
await pg.start();
console.log(`PostgreSQL 16 running on 127.0.0.1:${env.PG_PORT} (data: ${DATA_DIR}). Ctrl+C to stop.`);

let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  console.log('Stopping PostgreSQL ...');
  await pg.stop();
  process.exit(0);
}
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
setInterval(() => {}, 1 << 30);
