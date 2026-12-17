import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { certifiedStockCar, type StockCar } from './fixtures';
import { bootApp, loginStaff, migratorQuery, type Session, type TestApp } from './helpers';

const EMPTY = {
  updated_at: null as string | null,
  variant_name: null,
  mfg_month: null,
  registered_on: null,
  owner_number: null,
  emission_norm: null,
  gearbox_type: null,
  insurance_type: null,
  insurance_valid_to: null,
  mileage_kmpl: null,
  engine_cc: null,
  power_bhp: null,
  torque_nm: null,
  seats: null,
  boot_litres: null,
  fuel_tank_litres: null,
  features: [] as { category: string; name: string; is_top: boolean }[],
};
const FILLED = {
  ...EMPTY,
  variant_name: 'SX Executive',
  mfg_month: 3,
  registered_on: '2021-04-01',
  owner_number: 1,
  emission_norm: 'BS6',
  gearbox_type: '6-speed manual',
  insurance_type: 'comprehensive',
  insurance_valid_to: '2027-03-31',
  mileage_kmpl: 16.85,
  engine_cc: 1497,
  power_bhp: 113.4,
  torque_nm: 144,
  seats: 5,
  boot_litres: 433,
  fuel_tank_litres: 50,
  features: [
    { category: 'safety', name: 'Dual airbags', is_top: true },
    { category: 'safety', name: 'ABS', is_top: false },
    { category: 'exterior', name: 'Alloy wheels', is_top: false },
  ],
};

describe("staff enter a car's details and features", () => {
  let t: TestApp;
  let ops: Session;
  let qc: Session;
  let car: StockCar;
  let id: string;
  let slug: string;

  beforeAll(async () => {
    t = await bootApp();
    [ops, qc] = await Promise.all([loginStaff(t, 'ops'), loginStaff(t, 'qc_reviewer')]);
    car = await certifiedStockCar(t, ops, qc);
    const l = (await ops.auth(t.http.post('/v1/ops/listings')).send({ inventory_unit_id: car.unitId, price_paise: 72500000 }).expect(201)).body.data;
    const photos = l.candidate_photos.slice(0, 5).map((p: { media_id: string }) => p.media_id);
    await ops.auth(t.http.post(`/v1/ops/listings/${l.id}/publish`)).send({ version: l.version, photo_media_ids: photos, plates_checked: true }).expect(200);
    id = l.id;
    slug = l.slug;
  });
  afterAll(async () => {
    await t.close();
  });

  const read = async () => (await ops.auth(t.http.get(`/v1/ops/listings/${id}/details`)).expect(200)).body.data;
  const save = (body: object, status = 200) => ops.auth(t.http.put(`/v1/ops/listings/${id}/details`)).send(body).expect(status);

  it('saves them, shows them on the public page without exact dates, and replaces them on the next save', async () => {
    expect(await read()).toEqual(EMPTY);
    const first = (await save(FILLED)).body.data;
    expect(first).toEqual({ ...FILLED, updated_at: expect.any(String), features: [FILLED.features[2], FILLED.features[0], FILLED.features[1]] });

    const page = (await t.http.get(`/v1/cars/${slug}`).expect(200)).body.data;
    expect(page.details).toMatchObject({ variant_name: 'SX Executive', registered_month: '2021-04', insurance_valid_month: '2027-03', mileage_kmpl: 16.85, owner_number: 1 });
    expect(page.features).toHaveLength(3);
    expect(JSON.stringify(page)).not.toContain('2021-04-01');

    const second = (await save({ ...first, owner_number: null, features: [{ category: 'comfort', name: 'Sunroof', is_top: true }] })).body.data;
    expect(second.owner_number).toBeNull();
    expect(second.variant_name).toBe('SX Executive');
    expect(second.features).toEqual([{ category: 'comfort', name: 'Sunroof', is_top: true }]);

    const audit = await migratorQuery<{ n: number }>(`select count(*)::int as n from platform.audit_log where action = 'vehicle.details_saved' and entity_id = $1`, [car.vehicleId]);
    expect(audit[0]!.n).toBe(2);
  });

  it('refuses a save made from an out-of-date form', async () => {
    const now = await read();
    await save({ ...now, seats: 7 });
    const late = await save({ ...now, seats: 4 }, 409);
    expect(late.body.error.code).toBe('VERSION_CONFLICT');
    expect((await read()).seats).toBe(7);
  });

  it('refuses text that identifies the car, repeated features and impossible values', async () => {
    const now = await read();
    const reg = await save({ ...now, variant_name: `VX ${car.registration}` }, 422);
    expect(reg.body.error.message).toMatch(/registration number/);
    await save({ ...now, features: [{ category: 'comfort', name: 'Call 98765 43210', is_top: false }] }, 422);
    await save({ ...now, features: ['ABS', 'abs'].map((name) => ({ category: 'safety', name, is_top: false })) }, 422);
    for (const bad of [{ mfg_month: 13 }, { owner_number: 0 }, { registered_on: '2021-02-30' }, { insurance_type: 'other' }, { power_bhp: -1 }]) await save({ ...now, ...bad }, 422);
    expect(await read()).toEqual(now);
  });

  it('is for staff who manage listings', async () => {
    await qc.auth(t.http.get(`/v1/ops/listings/${id}/details`)).expect(403);
    await qc.auth(t.http.put(`/v1/ops/listings/${id}/details`)).send(EMPTY).expect(403);
    await t.http.get(`/v1/ops/listings/${id}/details`).expect(401);
  });
});
