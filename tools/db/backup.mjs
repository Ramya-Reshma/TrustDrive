// Logical backup (pg_dump custom format) with a SHA-256 next to it.
//   node tools/db/backup.mjs [connection-url] [--out backups]
// Needs PostgreSQL 16 client tools: `pg_dump` on PATH, or PG_BIN pointing at their directory.
// Production relies on the managed database's point-in-time recovery; this is the extra, portable copy
// (and what the restore drill tests). See docs/runbook.md.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { ENV_PATH, ROOT, parseEnv } from './env.mjs';

export function tool(name) {
  const dir = process.env.PG_BIN;
  return dir ? join(dir, process.platform === 'win32' ? `${name}.exe` : name) : name;
}

export function backup(url, outDir) {
  mkdirSync(outDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const file = resolve(outDir, `trust-drive-${stamp}.dump`);
  const r = spawnSync(tool('pg_dump'), ['--format=custom', '--no-owner', '--no-privileges', `--file=${file}`, url], { stdio: 'inherit' });
  if (r.error) throw new Error(`pg_dump not found (${r.error.message}). Install PostgreSQL 16 client tools or set PG_BIN.`);
  if (r.status !== 0) throw new Error(`pg_dump exited with ${r.status}`);
  const sha = createHash('sha256').update(readFileSync(file)).digest('hex');
  writeFileSync(`${file}.sha256`, `${sha}  ${file.split(/[\\/]/).pop()}\n`);
  return { file, bytes: statSync(file).size, sha256: sha };
}

if (process.argv[1]?.endsWith('backup.mjs')) {
  const env = existsSync(ENV_PATH) ? parseEnv(readFileSync(ENV_PATH, 'utf8')) : {};
  const args = process.argv.slice(2);
  const outIdx = args.indexOf('--out');
  const outDir = resolve(ROOT, outIdx >= 0 ? args[outIdx + 1] : 'backups');
  const url = args.find((a) => a.startsWith('postgres')) ?? process.env.DATABASE_URL_MIGRATOR ?? env.DATABASE_URL_MIGRATOR;
  try {
    const b = backup(url, outDir);
    console.log(`Backup written: ${b.file} (${(b.bytes / 1024).toFixed(0)} KiB, sha256 ${b.sha256.slice(0, 16)}…)`);
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
}
