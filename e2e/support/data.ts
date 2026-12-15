import { execFileSync } from 'node:child_process';
import { randomBytes, randomInt } from 'node:crypto';
import pg from 'pg';
import { databaseUrl, ROOT } from './sites';

export async function query<T extends pg.QueryResultRow>(text: string, values: unknown[] = []): Promise<T[]> {
  const db = new pg.Client({ connectionString: databaseUrl() });
  await db.connect();
  try {
    return (await db.query<T>(text, values)).rows;
  } finally {
    await db.end();
  }
}

const usedPhones: string[] = [];
/** A random 10-digit number starting 70. */
export function newPhone(): string {
  const phone = `70${String(randomInt(0, 100_000_000)).padStart(8, '0')}`;
  usedPhones.push(`+91${phone}`);
  return phone;
}

/**
 * Sign-in codes are limited per computer per hour, so without this a few test runs would lock the developer out.
 * Removes only the codes that this run (and the demo seeder it calls) asked for.
 */
export const forgetSignInCodes = () =>
  query(`delete from identity.otp_challenges where phone_e164 = any($1) or phone_e164 in (select phone_e164 from identity.users where name = 'Demo auction seeder')`, [usedPhones]);

const letters = (n: number) => Array.from({ length: n }, () => String.fromCharCode(65 + randomInt(26))).join('');
export function newBusiness() {
  const pan = `${letters(5)}${randomInt(1000, 10_000)}${letters(1)}`;
  return { pan, gstin: `29${pan}1Z5`, name: `E2E Motors ${letters(5)}` };
}

const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
/** A tiny picture, different every time (the same file may not be used for two papers). */
export const photo = (name: string) => ({ name: `${name}.png`, mimeType: 'image/png', buffer: Buffer.concat([PIXEL, randomBytes(16)]) });

/** A staff member with one role, for one test run. */
export async function createStaff(role: 'ops' | 'finance'): Promise<string> {
  const phone = newPhone();
  await query(
    `with u as (insert into identity.users (phone_e164, name) values ($1, $2) returning id),
          p as (insert into identity.parties (type, user_id) select 'person', id from u),
          s as (insert into identity.staff_profiles (user_id, employee_code) select id, $3 from u)
     insert into identity.role_assignments (user_id, role_id, scope_type) select u.id, r.id, 'global' from u, identity.roles r where r.code = $4`,
    [`+91${phone}`, `E2E ${role}`, `E2E-${phone}`, role],
  );
  return phone;
}

function seed(...args: string[]) {
  execFileSync(process.execPath, [require.resolve('tsx/cli', { paths: [`${ROOT}/apps/api`] }), 'src/scripts/seed-demo-auctions.ts', '--cars', '1', '--upcoming', '0', ...args], { cwd: `${ROOT}/apps/api`, stdio: 'pipe' });
}

/** A live auction of a car that a dealer with the smallest deposit can afford. */
export async function createLiveAuction(): Promise<{ id: string; reserveRupees: number }> {
  seed('--model', 'tiago');
  const [a] = await query<{ id: string; reserve: string }>(`select id, reserve_price_paise as reserve from auction.auctions order by created_at desc limit 1`);
  return { id: a!.id, reserveRupees: Number(a!.reserve) / 100 };
}

/** Brings the closing time forward. The worker then closes the auction as usual. */
export const endAuctionNow = (id: string) => query(`update auction.auctions set end_at = greatest(now(), start_at + interval '1 second') where id = $1`, [id]);

/** A published car that a buyer can reserve. */
export async function createListing(): Promise<{ id: string; slug: string }> {
  seed('--model', 'punch', '--stock-only');
  const [l] = await query<{ id: string; slug: string }>(
    `with c as (
       select u.id as unit_id, u.vehicle_id, u.hub_id, h.city_id, r.id as report_id, ins.inspector_id, md5(u.id::text) as tag
         from inventory.inventory_units u join vehicle.hubs h on h.id = u.hub_id
         join inspection.inspection_reports r on r.vehicle_id = u.vehicle_id join inspection.inspections ins on ins.id = r.inspection_id
        where u.unit_number like 'STK-DEMO-%' order by u.ready_at desc limit 1),
     l as (
       insert into listing.listings (listing_number, vehicle_id, channel, inventory_unit_id, inspection_report_id, city_id, hub_id, slug, title, status, published_at, created_by)
       select platform.next_number('LST'), vehicle_id, 'retail', unit_id, report_id, city_id, hub_id, 'e2e-' || left(tag, 10), 'E2E test car', 'published', now(), inspector_id from c
       returning id, slug, created_by),
     u as (update inventory.inventory_units set status = 'listed' where id = (select unit_id from c)),
     p as (insert into listing.listing_prices (listing_id, price_paise, set_by, reason) select id, 65000000, created_by, 'Browser test' from l)
     select id, slug from l`,
  );
  return l!;
}

/** Takes the test car off the site again. */
export const removeListing = (id: string) => query(`update listing.listings set status = 'withdrawn', ended_at = now(), end_reason = 'Browser test finished' where id = $1 and status = 'published'`, [id]);
