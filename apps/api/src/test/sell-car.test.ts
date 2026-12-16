import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bootApp, login, loginStaff, migratorQuery, randomPhone, randomRegistration, type Session, type TestApp } from './helpers';

interface Model {
  id: string;
  slug: string;
  name: string;
  launch_year: number | null;
  discontinued_year: number | null;
  fuels: string[];
}
const vehicleOf = async (registration: string) =>
  (
    await migratorQuery<Record<string, unknown>>(
      `select mk.slug as make, md.slug as model, va.name as variant, v.mfg_year, v.fuel, v.transmission from vehicle.vehicles v
       left join vehicle.makes mk on mk.id = v.make_id left join vehicle.models md on md.id = v.model_id left join vehicle.variants va on va.id = v.variant_id
       where v.registration_normalized = $1`,
      [registration],
    )
  )[0];

describe('sell your car, step by step', () => {
  let t: TestApp;
  let seller: Session;
  beforeAll(async () => {
    t = await bootApp();
    seller = await login(t, randomPhone());
  });
  afterAll(async () => {
    await t.close();
  });

  const models = async (make: string): Promise<Model[]> => (await t.http.get(`/v1/public/catalog/makes/${make}/models`).expect(200)).body.data;
  const variants = async (id: string): Promise<{ id: string; name: string }[]> => (await t.http.get(`/v1/public/catalog/models/${id}/variants`).expect(200)).body.data;
  const send = (registration: string, car: object, status = 201, who = seller) =>
    who.auth(t.http.post('/v1/me/sell-requests')).set('Idempotency-Key', randomUUID()).send({ registration, km_driven: 10000, city_slug: 'chennai', car }).expect(status);
  const rest = { mfg_year: 2023, fuel: 'petrol', transmission: 'automatic', owner: 'second', km_to: 20000, sell_when: 'month' };

  it('every brand has models, and no model is missing its years or fuels', async () => {
    const makes = (await t.http.get('/v1/public/catalog/makes').expect(200)).body.data as { slug: string }[];
    expect(makes.length).toBeGreaterThan(40);
    for (const m of makes) {
      const list = await models(m.slug);
      expect(list.length, m.slug).toBeGreaterThan(0);
      for (const x of list) {
        expect(x.launch_year, `${m.slug} ${x.slug}`).not.toBeNull();
        expect(x.fuels.length, `${m.slug} ${x.slug}`).toBeGreaterThan(0);
        expect(x.discontinued_year ?? 9999).toBeGreaterThanOrEqual(x.launch_year!);
      }
    }
  });

  it('saves the chosen car on the vehicle and shows the answers to staff', async () => {
    const thar = (await models('mahindra')).find((m) => m.slug === 'thar')!;
    const variant = (await variants(thar.id)).find((v) => v.name === 'LX Convertible')!;
    const reg = randomRegistration();
    const res = await send(reg, { make_slug: 'mahindra', model_id: thar.id, variant_id: variant.id, ...rest });
    expect(await vehicleOf(reg)).toEqual({ make: 'mahindra', model: 'thar', variant: 'LX Convertible', mfg_year: 2023, fuel: 'petrol', transmission: 'automatic' });
    const ops = await loginStaff(t, 'ops');
    const kase = (await ops.auth(t.http.get(`/v1/ops/cases/${res.body.data.case_id}`)).expect(200)).body.data;
    expect(kase.submission_list[0].payload.car).toEqual({
      make: 'Mahindra',
      model: 'Thar',
      variant: 'LX Convertible',
      mfg_year: 2023,
      fuel: 'petrol',
      transmission: 'automatic',
      owner: 'second',
      km_from: 10000,
      km_to: 20000,
      sell_when: 'month',
    });
    // Someone else sending the same car is recorded, but does not change the vehicle.
    const swift = (await models('maruti-suzuki')).find((m) => m.slug === 'swift')!;
    const other = await send(reg, { make_slug: 'maruti-suzuki', model_id: swift.id, ...rest, mfg_year: 2010 }, 201, await login(t, randomPhone()));
    expect(other.body.data.outcome).toBe('linked_to_existing');
    expect(await vehicleOf(reg)).toMatchObject({ make: 'mahindra', model: 'thar', mfg_year: 2023 });
  });

  it('takes a car that is not in the catalogue, by name', async () => {
    const reg = randomRegistration();
    await send(reg, { make_other: 'Sipani', model_other: 'Dolphin', ...rest, mfg_year: 1990 });
    expect(await vehicleOf(reg)).toMatchObject({ make: null, model: null, mfg_year: 1990 });
  });

  it('refuses a model of another brand, a variant of another model and impossible answers', async () => {
    const thar = (await models('mahindra')).find((m) => m.slug === 'thar')!;
    const swift = (await models('maruti-suzuki')).find((m) => m.slug === 'swift')!;
    const good = { make_slug: 'mahindra', model_id: thar.id, ...rest };
    for (const bad of [
      { ...good, make_slug: 'honda' },
      { ...good, variant_id: (await variants(swift.id))[0]!.id },
      { ...good, make_other: 'Mahindra' },
      { ...good, mfg_year: new Date().getFullYear() + 1 },
      { ...good, km_to: 10000 },
      { ...good, owner: 'nobody' },
    ])
      await send(randomRegistration(), bad, 422);
  });
});
