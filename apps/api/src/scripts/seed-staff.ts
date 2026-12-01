/**
 * Bootstraps the first staff account (there is no admin yet to create one through the API).
 * Usage:  pnpm db:seed-staff -- --phone 9876543210 --name "Asha" --role super_admin
 * Runs as the migrator role. Every later staff change goes through the audited API.
 */
import { normalizeIndianMobile, ROLES } from '@trust-drive/domain';
import pg from 'pg';
import { loadRootEnv } from '../config/env';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main() {
  loadRootEnv();
  const phone = normalizeIndianMobile(arg('phone') ?? '');
  const name = arg('name') ?? 'Admin';
  const role = arg('role') ?? 'super_admin';
  if (!phone) throw new Error('Pass --phone with a valid Indian mobile number');
  if (!(ROLES as readonly string[]).includes(role)) throw new Error(`Unknown role ${role}`);
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL_MIGRATOR });
  await client.connect();
  try {
    await client.query('begin');
    const user = await client.query<{ id: string }>(
      `insert into identity.users (phone_e164, name) values ($1, $2)
       on conflict (phone_e164) do update set name = coalesce(identity.users.name, excluded.name) returning id`,
      [phone, name],
    );
    const userId = user.rows[0]!.id;
    await client.query(`insert into identity.parties (type, user_id, display_name) values ('person', $1, $2) on conflict (user_id) do nothing`, [userId, name]);
    await client.query(
      `insert into identity.staff_profiles (user_id, employee_code) values ($1, $2) on conflict (user_id) do nothing`,
      [userId, `BOOT-${phone.slice(-4)}`],
    );
    await client.query(
      `insert into identity.role_assignments (user_id, role_id, scope_type)
       select $1, r.id, 'global' from identity.roles r where r.code = $2
       and not exists (select 1 from identity.role_assignments ra where ra.user_id = $1 and ra.role_id = r.id and ra.revoked_at is null)`,
      [userId, role],
    );
    await client.query(
      `insert into platform.audit_log (actor_type, action, entity_type, entity_id, after)
       values ('system', 'staff.bootstrap', 'user', $1, $2)`,
      [userId, JSON.stringify({ role })],
    );
    await client.query('commit');
    console.log(`Staff user ready: ${phone} with role ${role}. Sign in with OTP, then set up the authenticator app.`);
  } catch (err) {
    await client.query('rollback');
    throw err;
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
