// Integrity checks on a Trust Drive database: run after a restore (backup drill), after a deploy, or anytime.
//   node tools/db/verify.mjs                       # DATABASE_URL_MIGRATOR from .env
//   node tools/db/verify.mjs postgres://...        # any database
// Exits 1 if any check fails. Read-only.
import { readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { ENV_PATH, ROOT, parseEnv } from './env.mjs';
import { readFileSync, existsSync } from 'node:fs';

const require = createRequire(resolve(ROOT, 'apps/api/package.json'));
const pg = require('pg');

export const CHECKS = [
  ['All migrations applied', `select count(*)::int as n from migrations.applied`, (n, files) => n === files, (n, files) => `${n} of ${files}`],
  ['Every journal entry balances', `select count(*)::int as n from (select entry_id from finance.journal_lines group by entry_id having sum(debit_paise) <> sum(credit_paise)) x`, (n) => n === 0],
  ['Ledger sums to zero', `select coalesce(sum(debit_paise) - sum(credit_paise), 0)::bigint as n from finance.journal_lines`, (n) => Number(n) === 0],
  ['Append-only triggers present', `select count(*)::int as n from pg_trigger where tgname like '%append_only' and not tgisinternal`, (n) => n >= 10, (n) => `${n} triggers`],
  ['One live sales channel per car', `select count(*)::int as n from (select vehicle_id from vehicle.vehicle_channel_locks where released_at is null group by vehicle_id having count(*) > 1) x`, (n) => n === 0],
  ['One live reservation per listing', `select count(*)::int as n from (select listing_id from commerce.reservations where status in ('pending_payment','confirmed') group by listing_id having count(*) > 1) x`, (n) => n === 0],
  ['Confirmed reservations have a captured deposit', `select count(*)::int as n from commerce.reservations r where r.status = 'confirmed' and not exists (select 1 from commerce.payments p where p.reservation_id = r.id and p.status = 'captured')`, (n) => n === 0],
  ['Sold stock has its cost of sale posted', `select count(*)::int as n from inventory.inventory_units u where u.status = 'sold' and not exists (select 1 from finance.journal_lines l where l.vehicle_id = u.vehicle_id and l.account_code = '5100')`, (n) => n === 0],
  ['One current owner per car', `select count(*)::int as n from (select vehicle_id from vehicle.vehicle_ownerships where upper_inf(period) group by vehicle_id having count(*) > 1) x`, (n) => n === 0],
  ['One current bid per dealer per auction', `select count(*)::int as n from (select auction_id, dealer_org_id from auction.bids where status = 'active' group by 1, 2 having count(*) > 1) x`, (n) => n === 0],
];

/** Row counts of the tables a restore must bring back exactly. */
export const COUNTED = [
  'identity.users', 'identity.parties', 'acquisition.acquisition_cases', 'inspection.inspection_reports', 'media.media_objects',
  'inventory.inventory_units', 'listing.listings', 'commerce.payments', 'auction.bids', 'finance.journal_entries', 'finance.journal_lines',
  'platform.audit_log',
];

export async function verify(url, { quiet = false } = {}) {
  const files = readdirSync(resolve(ROOT, 'apps/api/src/db/migrations')).filter((f) => f.endsWith('.sql')).length;
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  const results = [];
  try {
    for (const [name, query, ok, detail] of CHECKS) {
      const n = (await client.query(query)).rows[0].n;
      results.push({ check: name, result: ok(n, files) ? 'PASS' : 'FAIL', detail: detail ? detail(n, files) : String(n) });
    }
    const counts = {};
    for (const t of COUNTED) counts[t] = (await client.query(`select count(*)::int as n from ${t}`)).rows[0].n;
    if (!quiet) console.table(results);
    return { ok: results.every((r) => r.result === 'PASS'), results, counts };
  } finally {
    await client.end();
  }
}

if (import.meta.url === `file://${process.argv[1].replace(/\\/g, '/')}` || process.argv[1]?.endsWith('verify.mjs')) {
  const env = existsSync(ENV_PATH) ? parseEnv(readFileSync(ENV_PATH, 'utf8')) : {};
  const url = process.argv[2] ?? process.env.DATABASE_URL_MIGRATOR ?? env.DATABASE_URL_MIGRATOR;
  if (!url) {
    console.error('Pass a connection URL or set DATABASE_URL_MIGRATOR');
    process.exit(2);
  }
  const { ok, counts } = await verify(url);
  console.table(counts);
  console.log(ok ? 'All integrity checks passed.' : 'Integrity checks FAILED.');
  process.exit(ok ? 0 : 1);
}
