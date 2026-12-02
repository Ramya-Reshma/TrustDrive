// Backup restore drill: back up the source, restore into a brand-new scratch database, prove it is usable.
//   node tools/db/restore-drill.mjs [source-url] [--keep]
// Passes only if: the restore succeeds, every integrity check passes on the copy, and key tables have the
// same row counts as the source. The scratch database is dropped afterwards unless --keep.
// Needs PostgreSQL 16 client tools (pg_dump, pg_restore) on PATH or in PG_BIN.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { backup, tool } from './backup.mjs';
import { ENV_PATH, ROOT, parseEnv } from './env.mjs';
import { verify } from './verify.mjs';

const require = createRequire(resolve(ROOT, 'apps/api/package.json'));
const pg = require('pg');

const env = existsSync(ENV_PATH) ? parseEnv(readFileSync(ENV_PATH, 'utf8')) : {};
const args = process.argv.slice(2);
const source = args.find((a) => a.startsWith('postgres')) ?? process.env.DATABASE_URL_MIGRATOR ?? env.DATABASE_URL_MIGRATOR;
const keep = args.includes('--keep');
if (!source) {
  console.error('Pass a source connection URL or set DATABASE_URL_MIGRATOR');
  process.exit(2);
}

const started = Date.now();
const scratchName = `trust_drive_drill_${Date.now()}`;
const scratchUrl = (() => {
  const u = new URL(source);
  u.pathname = `/${scratchName}`;
  return u.toString();
})();
const adminUrl = (() => {
  const u = new URL(source);
  u.pathname = '/postgres';
  return u.toString();
})();

async function admin(sqlText) {
  const c = new pg.Client({ connectionString: adminUrl });
  await c.connect();
  try {
    await c.query(sqlText);
  } finally {
    await c.end();
  }
}

let exitCode = 1;
const dir = resolve(tmpdir(), 'trust-drive-drill');
try {
  console.log('1/4  Backing up the source…');
  const b = backup(source, dir);
  console.log(`     ${b.file} (${(b.bytes / 1024).toFixed(0)} KiB)`);

  console.log(`2/4  Restoring into ${scratchName}…`);
  await admin(`create database ${scratchName}`);
  const r = spawnSync(tool('pg_restore'), ['--no-owner', '--no-privileges', '--exit-on-error', `--dbname=${scratchUrl}`, b.file], { stdio: 'inherit' });
  if (r.error) throw new Error(`pg_restore not found (${r.error.message})`);
  if (r.status !== 0) throw new Error(`pg_restore exited with ${r.status}`);

  console.log('3/4  Integrity checks on the restored copy…');
  const restored = await verify(scratchUrl);
  console.log('4/4  Comparing row counts with the source…');
  const original = await verify(source, { quiet: true });
  const diff = Object.keys(original.counts).filter((t) => original.counts[t] !== restored.counts[t]);
  console.table(Object.keys(original.counts).map((t) => ({ table: t, source: original.counts[t], restored: restored.counts[t] })));

  if (!restored.ok) throw new Error('Integrity checks failed on the restored copy');
  if (diff.length) throw new Error(`Row counts differ for: ${diff.join(', ')} (was the source written to during the drill?)`);
  console.log(`Restore drill PASSED in ${((Date.now() - started) / 1000).toFixed(1)} s.`);
  exitCode = 0;
  rmSync(b.file, { force: true });
  rmSync(`${b.file}.sha256`, { force: true });
} catch (err) {
  console.error(`Restore drill FAILED: ${err.message}`);
} finally {
  if (!keep) await admin(`drop database if exists ${scratchName}`).catch(() => {});
  else console.log(`Kept ${scratchName} for inspection.`);
}
process.exit(exitCode);
