/**
 * Forward-only SQL migrations. Each file in db/migrations runs once, inside a transaction, as the
 * migrator (schema owner) role. Applied files are checksummed: editing an applied migration fails
 * loudly instead of silently diverging. Write a new migration instead.
 */
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import pg from 'pg';

export const MIGRATIONS_DIR = join(__dirname, 'migrations');

export interface MigrationResult {
  applied: string[];
  skipped: string[];
}

export async function runMigrations(connectionString: string, dir = MIGRATIONS_DIR): Promise<MigrationResult> {
  const client = new pg.Client({ connectionString, application_name: 'trust-drive-migrator' });
  await client.connect();
  const result: MigrationResult = { applied: [], skipped: [] };
  try {
    await client.query('create schema if not exists migrations');
    await client.query(`create table if not exists migrations.applied (
      version text primary key, checksum text not null, applied_at timestamptz not null default now())`);
    // Serialise concurrent migrators (e.g. two deploys) with an advisory lock.
    await client.query('select pg_advisory_lock(727274)');
    const files = readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
    const applied = new Map<string, string>(
      (await client.query<{ version: string; checksum: string }>('select version, checksum from migrations.applied')).rows.map(
        (r) => [r.version, r.checksum],
      ),
    );
    for (const file of files) {
      const sql = readFileSync(join(dir, file), 'utf8');
      const checksum = createHash('sha256').update(sql).digest('hex');
      const previous = applied.get(file);
      if (previous) {
        if (previous !== checksum) throw new Error(`Migration ${file} was modified after being applied`);
        result.skipped.push(file);
        continue;
      }
      await client.query('begin');
      try {
        await client.query(sql);
        await client.query('insert into migrations.applied (version, checksum) values ($1, $2)', [file, checksum]);
        await client.query('commit');
        result.applied.push(file);
      } catch (err) {
        await client.query('rollback');
        throw new Error(`Migration ${file} failed: ${(err as Error).message}`);
      }
    }
    await client.query('select pg_advisory_unlock(727274)');
  } finally {
    await client.end();
  }
  return result;
}

/** Test helper: drops every application schema so migrations can run from scratch. */
export async function resetDatabase(connectionString: string): Promise<void> {
  const client = new pg.Client({ connectionString });
  await client.connect();
  try {
    for (const s of ['auction', 'commerce', 'listing', 'finance', 'inventory', 'inspection', 'acquisition', 'ops', 'notify', 'media', 'vehicle', 'identity', 'platform', 'pgboss', 'migrations']) {
      await client.query(`drop schema if exists ${s} cascade`);
    }
  } finally {
    await client.end();
  }
}
