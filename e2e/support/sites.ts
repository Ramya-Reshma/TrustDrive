import { config } from 'dotenv';
import { resolve } from 'node:path';

export const ROOT = resolve(__dirname, '../..');
config({ path: resolve(ROOT, '.env') });

export const SITES = {
  customer: process.env.TRUSTDRIVE_URL ?? 'http://localhost:3000',
  partners: process.env.PARTNERS_URL ?? 'http://localhost:3001',
  admin: process.env.ADMIN_URL ?? 'http://localhost:3002',
};

/** These tests create people, cars and auctions, so they run against this computer only. */
export function databaseUrl(): string {
  const url = process.env.DATABASE_URL_MIGRATOR;
  if (!url) throw new Error('DATABASE_URL_MIGRATOR is not set: run pnpm db:setup first');
  const local = (u: string) => ['localhost', '127.0.0.1', '[::1]'].includes(new URL(u).hostname);
  if (process.env.NODE_ENV === 'production' || ![url, ...Object.values(SITES)].every(local)) throw new Error('The browser tests only run against a local development setup');
  return url;
}
