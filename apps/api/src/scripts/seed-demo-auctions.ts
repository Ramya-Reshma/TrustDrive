/**
 * DEVELOPMENT ONLY: fills the dealer auction portal with demo cars.
 *
 *   pnpm --filter @trust-drive/api run seed:demo-auctions -- [--cars 6] [--upcoming 2] [--model tiago] [--stock-only] [--api http://localhost:4000]
 *
 * Puts N demo cars into Trust Drive stock (Bengaluru hub) with generated photos and an approved inspection report (made
 * directly in the database: the inspection flow itself is covered by tests), then creates and schedules a live auction for
 * each through the API, as a throwaway ops user, so invitations, locks and everything else work exactly as in real use.
 * Most auctions are live now; `--upcoming` of them start later. Auctions are pan-India: every active dealer with the full
 * deposit is invited. `--model` takes one car from the list; `--stock-only` stops before the auctions. Run the API (and the worker, so auctions close by themselves). Refuses to run in production.
 */
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { deflateSync } from 'node:zlib';
import pg from 'pg';
import { loadRootEnv } from '../config/env';

const TRUST_DRIVE_PARTY_ID = '7d000000-0000-4000-8000-000000000001';
const arg = (name: string, fallback: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1]! : fallback;
};

// ---------------------------------------------------------------- a simple generated car picture (PNG)
const CRC = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (b: Buffer) => {
  let c = 0xffffffff;
  for (const x of b) c = CRC[(c ^ x) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
function chunk(type: string, data: Buffer) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
/** Sky, road, and a car in the given colour, seen from `angle` (0 side, 1 front, 2 rear, 3 interior). */
function carPicture(rgb: [number, number, number], angle: number, seed: number): Buffer {
  const w = 640;
  const h = 480;
  const raw = Buffer.alloc((w * 3 + 1) * h);
  const inEllipse = (x: number, y: number, cx: number, cy: number, rx: number, ry: number) => ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= 1;
  for (let y = 0; y < h; y++) {
    raw[y * (w * 3 + 1)] = 0;
    for (let x = 0; x < w; x++) {
      let c: [number, number, number] = y < 300 ? [200 - y / 4, 225 - y / 6, 245] : [90 + ((x + seed) % 7), 90, 95];
      if (angle === 3) {
        c = y > 330 ? [40, 40, 45] : [60, 60, 70];
        if (inEllipse(x, y, 320, 300, 110, 110) && !inEllipse(x, y, 320, 300, 90, 90)) c = [20, 20, 20];
        if (y > 120 && y < 200 && x > 60 && x < 580) c = [150, 190, 220];
      } else {
        const body = angle === 0 ? x > 90 && x < 550 && y > 250 && y < 340 : x > 170 && x < 470 && y > 230 && y < 350;
        const cabin = angle === 0 ? x > 190 && x < 440 && y > 185 && y < 255 : x > 210 && x < 430 && y > 170 && y < 235;
        if (cabin) c = [170, 205, 230];
        if (body) c = rgb;
        if (angle === 0 && (inEllipse(x, y, 190, 345, 42, 42) || inEllipse(x, y, 455, 345, 42, 42))) c = [25, 25, 25];
        if (angle !== 0 && ((x > 180 && x < 220) || (x > 420 && x < 460)) && y > 340 && y < 380) c = [25, 25, 25];
        if (angle === 1 && y > 270 && y < 295 && ((x > 185 && x < 240) || (x > 400 && x < 455))) c = [255, 250, 220];
        if (angle === 2 && y > 270 && y < 295 && ((x > 185 && x < 240) || (x > 400 && x < 455))) c = [200, 30, 30];
      }
      const o = y * (w * 3 + 1) + 1 + x * 3;
      raw[o] = Math.max(0, Math.min(255, c[0]));
      raw[o + 1] = Math.max(0, Math.min(255, c[1]));
      raw[o + 2] = Math.max(0, Math.min(255, c[2]));
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

// ---------------------------------------------------------------- HTTP as the throwaway ops user
async function http<T>(api: string, cookie: string | null, method: string, path: string, body?: unknown) {
  const res = await fetch(`${api}/v1${path}`, { method, headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : null) as T, setCookie: res.headers.getSetCookie?.() ?? [] };
}
async function login(api: string, phone: string) {
  const req = await http<{ data: { challenge_id: string; dev_code?: string } }>(api, null, 'POST', '/auth/otp/request', { phone: phone.slice(-10) });
  if (req.status !== 200 || !req.body.data.dev_code) throw new Error(`OTP request failed (${req.status}). Is the API running with OTP_DEV_ECHO=true?`);
  const ver = await http(api, null, 'POST', '/auth/otp/verify', { challenge_id: req.body.data.challenge_id, code: req.body.data.dev_code, client: 'web', app: 'admin' });
  const cookie = ver.setCookie.find((c) => c.startsWith('td_s_admin='))?.split(';')[0];
  if (!cookie) throw new Error('Login failed');
  return cookie;
}

const CARS = [
  { model: 'nexon', year: 2021, fuel: 'petrol', transmission: 'manual', km: 38200, start: 6_20_000, colour: [200, 40, 40] as [number, number, number], score: 8.4 },
  { model: 'city', year: 2019, fuel: 'petrol', transmission: 'automatic', km: 52100, start: 7_10_000, colour: [230, 230, 235] as [number, number, number], score: 7.9 },
  { model: 'harrier', year: 2020, fuel: 'diesel', transmission: 'manual', km: 61400, start: 11_50_000, colour: [30, 60, 120] as [number, number, number], score: 8.1 },
  { model: 'tiago', year: 2018, fuel: 'petrol', transmission: 'manual', km: 44900, start: 2_95_000, colour: [240, 140, 30] as [number, number, number], score: 7.4 },
  { model: 'polo', year: 2017, fuel: 'petrol', transmission: 'manual', km: 71300, start: 3_40_000, colour: [130, 130, 140] as [number, number, number], score: 6.8 },
  { model: 'kushaq', year: 2022, fuel: 'petrol', transmission: 'automatic', km: 21600, start: 10_40_000, colour: [20, 20, 25] as [number, number, number], score: 9.0 },
  { model: 'amaze', year: 2019, fuel: 'diesel', transmission: 'manual', km: 58800, start: 4_60_000, colour: [110, 20, 30] as [number, number, number], score: 7.6 },
  { model: 'punch', year: 2023, fuel: 'petrol', transmission: 'manual', km: 12900, start: 6_05_000, colour: [40, 150, 90] as [number, number, number], score: 9.2 },
];
const SHOTS = [
  ['left', 0],
  ['front', 1],
  ['rear', 2],
  ['front_left', 0],
  ['dashboard', 3],
] as const;

async function main() {
  loadRootEnv();
  if (process.env.NODE_ENV === 'production') throw new Error('seed-demo-auctions is for development only');
  const api = arg('api', `http://localhost:${process.env.API_PORT ?? 4000}`);
  const model = arg('model', '');
  const cars = model ? CARS.filter((c) => c.model === model) : CARS;
  if (!cars.length) throw new Error(`--model must be one of ${CARS.map((c) => c.model).join(', ')}`);
  const count = Math.min(cars.length, Math.max(1, Number(arg('cars', '6'))));
  const upcoming = Math.min(count, Math.max(0, Number(arg('upcoming', '2'))));
  const storageRoot = resolve(process.env.STORAGE_LOCAL_DIR ?? '.storage');
  const db = new pg.Client({ connectionString: process.env.DATABASE_URL_MIGRATOR });
  await db.connect();
  try {
    const one = async <T extends Record<string, unknown>>(q: string, p: unknown[] = []) => (await db.query<T>(q, p)).rows[0]!;
    const inspector = await one<{ id: string }>(`select id from identity.users where phone_e164 = '+919000000003'`).catch(() => undefined);
    if (!inspector) throw new Error('The Demo Inspector (+919000000003) is missing: run pnpm db:seed-staff first.');
    const device = await one<{ id: string }>(`select id from identity.staff_devices where user_id = $1 and status = 'approved' limit 1`, [inspector.id]).catch(() => undefined);
    if (!device) throw new Error('The Demo Inspector has no approved phone. Approve one in the back office (Phones) first.');
    const template = await one<{ id: string }>(`select id from inspection.checklist_templates where code = 'standard'`);
    const hub = await one<{ id: string; city_id: string }>(`select h.id, h.city_id from vehicle.hubs h join vehicle.cities c on c.id = h.city_id where c.slug = 'bengaluru' order by h.name limit 1`);

    const units: { unitId: string; title: string; start: number; reserve: number }[] = [];
    for (let i = 0; i < count; i++) {
      const car = cars[i]!;
      await db.query('begin');
      const m = await one<{ id: string; make_id: string; name: string; make: string }>(`select m.id, m.make_id, m.name, mk.name as make from vehicle.models m join vehicle.makes mk on mk.id = m.make_id where m.slug = $1 limit 1`, [car.model]);
      const reg = `KA05DM${String(Math.floor(1000 + Math.random() * 8999))}`;
      const v = await one<{ id: string }>(
        `insert into vehicle.vehicles (registration_normalized, make_id, model_id, mfg_year, fuel, transmission, color) values ($1, $2, $3, $4, $5, $6, 'demo') returning id`,
        [reg, m.make_id, m.id, car.year, car.fuel, car.transmission],
      );
      const unit = await one<{ id: string }>(`insert into inventory.inventory_units (unit_number, vehicle_id, hub_id, status, ready_at) values ('STK-DEMO-' || substr(md5(random()::text), 1, 6), $1, $2, 'ready', now()) returning id`, [v.id, hub.id]);
      await db.query(`insert into vehicle.vehicle_ownerships (vehicle_id, owner_party_id, period, source) values ($1, $2, tstzrange(now() - interval '30 days', null), 'manual')`, [v.id, TRUST_DRIVE_PARTY_ID]);
      await db.query(`insert into vehicle.vehicle_odometer_readings (vehicle_id, km, source) values ($1, $2, 'inspection')`, [v.id, car.km]);
      // What we paid, so cost of sale and the guidance screen have something to work with.
      const cost = Math.round(car.start * 100 * 0.92);
      await db.query(
        `with e as (insert into finance.journal_entries (entry_number, entry_type, source_type, source_id, description, idempotency_key)
                    values ('JE-DEMO-' || substr(md5(random()::text), 1, 10), 'purchase_committed', 'demo_seed', $1::uuid, 'Demo stock purchase', 'demo:' || $1::uuid::text) returning id)
         insert into finance.journal_lines (entry_id, account_code, debit_paise, credit_paise, vehicle_id)
         select e.id, x.code, x.dr, x.cr, $2 from e, (values ('1200', $3::bigint, 0::bigint), ('2200', 0::bigint, $3::bigint)) as x(code, dr, cr)`,
        [unit.id, v.id, cost],
      );
      const job = await one<{ id: string }>(
        `insert into inspection.inspection_jobs (job_number, purpose, vehicle_id, city_id, address, scheduled_start, scheduled_end, assignee_id, status)
         values ('JOB-DEMO-' || substr(md5(random()::text), 1, 6), 'certification', $1, $2, 'Trust Drive hub, Bengaluru', now() - interval '2 days', now() - interval '2 days' + interval '1 hour', $3, 'approved') returning id`,
        [v.id, hub.city_id, inspector.id],
      );
      const inspectionId = randomUUID();
      await db.query(
        `insert into inspection.inspections (id, job_id, template_id, inspector_id, device_id, status, started_at, submitted_at, odometer_km, registration_seen)
         values ($1, $2, $3, $4, $5, 'approved', now() - interval '2 days', now() - interval '2 days', $6, $7)`,
        [inspectionId, job.id, template.id, inspector.id, device.id, car.km, reg],
      );
      const s = car.score;
      const sections = [
        { code: 'core', label: 'Engine, transmission & chassis', score: Math.min(10, s + 0.4) },
        { code: 'supporting', label: 'Fuel, ignition, battery & cooling', score: s },
        { code: 'interiors', label: 'Interiors & AC', score: Math.min(10, s + 0.2) },
        { code: 'exteriors', label: 'Exteriors & lights', score: Math.max(5, s - 0.8) },
        { code: 'wear', label: 'Brakes, clutch & suspension', score: Math.max(5, s - 0.3) },
        { code: 'test_drive', label: 'Test drive', score: s },
        { code: 'tyres', label: 'Tyres', score: Math.max(5, s - 0.5) },
      ].map((x) => ({ ...x, score: Math.round(x.score * 10) / 10 }));
      const damages = s < 8 ? [{ panel: 'rear_bumper', type: 'scratch', severity: 'minor' }, { panel: 'left_door', type: 'dent', severity: 'minor' }] : [{ panel: 'front_bumper', type: 'scratch', severity: 'minor' }];
      const tread = Math.round((3 + (s - 6) * 1.2) * 10) / 10;
      const tyres = ['fl', 'fr', 'rl', 'rr', 'spare'].map((position) => ({ position, tread_mm: tread }));
      const pub = { overall_score: s, sections, red_flags: [] as string[], odometer_km: car.km, registration_masked: `${reg.slice(0, 4)}****${reg.slice(-2)}`, damages, tyres };
      await db.query(
        `insert into inspection.inspection_reports (vehicle_id, inspection_id, job_id, version, overall_score, section_scores, red_flags, retail_eligible, public_payload, internal_payload)
         values ($1, $2, $3, 1, $4, $5, '{}', true, $6, $7)`,
        [v.id, inspectionId, job.id, s, JSON.stringify(sections), JSON.stringify(pub), JSON.stringify({ demo: true })],
      );
      // Generated photos in local storage, linked to the inspection like real ones.
      for (const [k, [shot, angle]] of SHOTS.entries()) {
        const bytes = carPicture(car.colour, angle, i * 10 + k);
        const mediaId = randomUUID();
        const key = `inspection/demo/${mediaId}.png`;
        const path = resolve(storageRoot, 'private', key);
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, bytes);
        await db.query(
          `insert into media.media_objects (id, bucket, object_key, mime, bytes, sha256, sensitivity, owner_context_type, owner_context_id, uploaded_by, status, uploaded_at)
           values ($1, 'private', $2, 'image/png', $3, $4, 'internal', 'inspection', $5, $6, 'uploaded', now())`,
          [mediaId, key, bytes.length, createHash('sha256').update(bytes).digest('hex'), inspectionId, inspector.id],
        );
        await db.query(`insert into inspection.inspection_media (inspection_id, media_id, shot_code, captured_at) values ($1, $2, $3, now() - interval '2 days')`, [inspectionId, mediaId, shot]);
      }
      await db.query('commit');
      units.push({ unitId: unit.id, title: `${car.year} ${m.make} ${m.name}`, start: car.start * 100, reserve: Math.round(car.start * 1.12) * 100 });
      console.log(`Car ready: ${car.year} ${m.make} ${m.name} (${reg}), score ${s}`);
    }

    if (process.argv.includes('--stock-only')) return;

    // A throwaway ops user creates and schedules the auctions, through the API.
    const opsPhone = `+9198${Date.now().toString().slice(-6)}11`;
    await db.query(
      `with u as (insert into identity.users (phone_e164, name) values ($1, 'Demo auction seeder') returning id),
            p as (insert into identity.parties (type, user_id) select 'person', id from u)
       insert into identity.role_assignments (user_id, role_id, scope_type) select u.id, r.id, 'global' from u, identity.roles r where r.code = 'ops'`,
      [opsPhone],
    );
    const cookie = await login(api, opsPhone);
    for (const [i, u] of units.entries()) {
      const later = i >= units.length - upcoming;
      const startAt = new Date(Date.now() + (later ? (i - (units.length - upcoming) + 1) * 60 * 60_000 : 0)).toISOString();
      const created = await http<{ data: { id: string; version: number } }>(api, cookie, 'POST', '/ops/auctions', {
        inventory_unit_id: u.unitId,
        format: 'live',
        start_price_paise: Math.round(u.start / 100_000) * 100_000,
        reserve_price_paise: Math.round(u.reserve / 100_000) * 100_000,
        start_at: startAt,
        duration_minutes: later ? 30 : 60 + i * 10,
        scope: 'pan_india',
      });
      if (created.status !== 201) throw new Error(`Could not create the auction for ${u.title}: ${JSON.stringify(created.body)}`);
      const sched = await http<{ data: { invited: number } }>(api, cookie, 'POST', `/ops/auctions/${created.body.data.id}/schedule`, { version: created.body.data.version });
      if (sched.status !== 200) throw new Error(`Could not schedule ${u.title}: ${JSON.stringify(sched.body)}`);
      console.log(`${later ? 'Upcoming' : 'Live now'}: ${u.title} from ₹${(u.start / 100).toLocaleString('en-IN')} · ${sched.body.data.invited} dealer(s) invited`);
    }
    const missing = await db.query<{ name: string; reason: string }>(
      `select coalesce(o.trade_name, o.legal_name) as name,
              case when d.status <> 'active' then 'not active yet (' || d.status || ')' else 'deposit below ₹25,000' end as reason
         from identity.dealer_profiles d join identity.organisations o on o.id = d.organisation_id
        where d.status <> 'active' or (select coalesce(sum(l.credit_paise - l.debit_paise), 0) from finance.journal_lines l join identity.parties p on p.id = l.party_id where p.organisation_id = o.id and l.account_code = '2400') < d.deposit_required_paise`,
    );
    if (missing.rows.length) {
      console.log('Not invited (fix these and run the script again for new auctions):');
      for (const r of missing.rows) console.log(`  ${r.name}: ${r.reason}`);
    }
    console.log('Open http://localhost:3000/dealer/auctions as a dealer, or http://localhost:3000/ops/auctions in the back office.');
  } catch (err) {
    await db.query('rollback').catch(() => undefined);
    throw err;
  } finally {
    await db.end();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
