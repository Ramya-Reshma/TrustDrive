import { Kysely, PostgresDialect, Transaction } from 'kysely';
import pg from 'pg';
import type { Database } from './types';

// int8 (bigint) → number. All our bigint columns are paise or byte counts well below 2^53.
pg.types.setTypeParser(20, (v: string) => {
  const n = Number(v);
  if (!Number.isSafeInteger(n)) throw new Error(`bigint ${v} exceeds safe integer range`);
  return n;
});

// numeric → number. Only used for small decimals (weights, tread depth, scores, coordinates); money is bigint paise.
pg.types.setTypeParser(1700, (v: string) => Number(v));

export type Db = Kysely<Database>;
export type Trx = Transaction<Database>;
/** Either the root connection or a transaction: services accept both. */
export type DbOrTrx = Db | Trx;

export const DB = Symbol('DB');

export function createDb(connectionString: string, max = Number(process.env.DB_POOL_MAX ?? 20)): Db {
  const pool = new pg.Pool({ connectionString, max, application_name: 'trust-drive-api' });
  return new Kysely<Database>({ dialect: new PostgresDialect({ pool }) });
}

/** Unique-violation detection (SQLSTATE 23505), optionally for a specific constraint/index name. */
export function isUniqueViolation(err: unknown, constraint?: string): boolean {
  const e = err as { code?: string; constraint?: string };
  return e?.code === '23505' && (!constraint || e.constraint === constraint);
}

export function isExclusionViolation(err: unknown): boolean {
  return (err as { code?: string })?.code === '23P01';
}
