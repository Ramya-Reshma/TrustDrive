/**
 * DEVELOPMENT ONLY: puts a demo car straight into Trust Drive stock (status ready) so the
 * marketplace can be tried without walking a full purchase. The purchase flow itself is covered
 * by tests and the back office. Refuses to run in production.
 * Usage:  pnpm --filter @trust-drive/api run seed:demo-stock -- --reg KA05MN4821 --year 2022 --model creta --km 31500
 * Next: Stock → Certify, assign an inspector, `pnpm simulate:inspection`, approve in QC, then Create listing.
 */
import pg from 'pg';
import { loadRootEnv } from '../config/env';

const TRUST_DRIVE_PARTY_ID = '7d000000-0000-4000-8000-000000000001';
const arg = (name: string, fallback: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1]! : fallback;
};

async function main() {
  loadRootEnv();
  if (process.env.NODE_ENV === 'production') throw new Error('seed-demo-stock is for development only');
  const reg = arg('reg', 'KA05MN4821').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const year = Number(arg('year', '2022'));
  const model = arg('model', 'creta');
  const km = Number(arg('km', '31500'));
  const costPaise = Number(arg('cost-rupees', '780000')) * 100;

  const client = new pg.Client({ connectionString: process.env.DATABASE_URL_MIGRATOR });
  await client.connect();
  try {
    await client.query('begin');
    const m = await client.query<{ id: string; make_id: string }>(`select id, make_id from vehicle.models where slug = $1 limit 1`, [model]);
    if (!m.rows[0]) throw new Error(`Unknown model slug ${model}`);
    const v = await client.query<{ id: string }>(
      `insert into vehicle.vehicles (registration_normalized, make_id, model_id, mfg_year, fuel, transmission, color)
       values ($1, $2, $3, $4, 'petrol', 'manual', 'white') returning id`,
      [reg, m.rows[0].make_id, m.rows[0].id, year],
    );
    const vehicleId = v.rows[0]!.id;
    const hub = await client.query<{ id: string }>(`select h.id from vehicle.hubs h join vehicle.cities c on c.id = h.city_id where c.slug = 'bengaluru' order by h.name limit 1`);
    const unit = await client.query<{ id: string; unit_number: string }>(
      `insert into inventory.inventory_units (unit_number, vehicle_id, hub_id, status, ready_at)
       values (platform.next_number('STK'), $1, $2, 'ready', now()) returning id, unit_number`,
      [vehicleId, hub.rows[0]!.id],
    );
    await client.query(`insert into vehicle.vehicle_ownerships (vehicle_id, owner_party_id, period, source) values ($1, $2, tstzrange(now(), null), 'manual')`, [vehicleId, TRUST_DRIVE_PARTY_ID]);
    await client.query(`insert into vehicle.vehicle_odometer_readings (vehicle_id, km, source) values ($1, $2, 'document')`, [vehicleId, km]);
    const je = await client.query<{ id: string }>(
      `insert into finance.journal_entries (entry_number, entry_type, source_type, source_id, description, idempotency_key)
       values (platform.next_number('JE'), 'purchase_committed', 'demo_seed', $1::uuid, 'Demo stock (seeded for development)', 'demo_seed:' || $1::uuid::text) returning id`,
      [unit.rows[0]!.id],
    );
    await client.query(
      `insert into finance.journal_lines (entry_id, account_code, debit_paise, credit_paise, vehicle_id, inventory_unit_id)
       values ($1, '1200', $2, 0, $3, $4), ($1, '2200', 0, $2, $3, $4)`,
      [je.rows[0]!.id, costPaise, vehicleId, unit.rows[0]!.id],
    );
    await client.query('commit');
    console.log(`Stock unit ${unit.rows[0]!.unit_number} (${reg}, ${year} ${model}) is ready. Certify it from Ops → Stock.`);
  } catch (err) {
    await client.query('rollback');
    throw err;
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
