import { randomUUID } from 'node:crypto';
import { AUCTION_POLICY, categoryPolicy, specIssues } from '@trust-drive/domain';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { policyFor } from '../common/category-policy';
import { bootApp, login, migratorQuery, randomPhone, randomRegistration, type TestApp } from './helpers';

describe('vehicle categories (passenger only for now)', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await bootApp();
  });
  afterAll(async () => {
    await t.close();
  });

  it('every vehicle and template is passenger, and passenger rules are today’s rules', async () => {
    const seller = await login(t, randomPhone());
    const registration = randomRegistration();
    await seller.auth(t.http.post('/v1/me/sell-requests')).set('Idempotency-Key', randomUUID()).send({ registration, km_driven: 1000, city_slug: 'bengaluru' }).expect(201);
    const [v] = await migratorQuery<{ id: string; category_code: string; specs: unknown }>(`select id, category_code, specs from vehicle.vehicles where registration_normalized = $1`, [registration]);
    expect(v).toMatchObject({ category_code: 'passenger', specs: {} });
    expect((await policyFor(t.db, v!.id)).auction).toBe(AUCTION_POLICY);
    expect(categoryPolicy('passenger').reservationDepositPaise).toBe(10_000_00);
    const other = await migratorQuery(`select 1 from inspection.checklist_templates where category_code <> 'passenger'`);
    expect(other).toHaveLength(0);
  });

  it('each template lists its wheels: four required and a spare', async () => {
    const rows = await migratorQuery<{ code: string; wheels: string }>(
      `select t.code, string_agg(p.position || case when p.required then '*' else '' end, ',' order by p.sort) as wheels
       from inspection.checklist_templates t join inspection.template_tyre_positions p on p.template_id = t.id
       where t.status = 'published' group by t.code`,
    );
    expect(rows.length).toBeGreaterThanOrEqual(2);
    for (const r of rows) expect(r.wheels).toBe('fl*,fr*,rl*,rr*,spare');
  });

  it('the passenger definitions accept a normal car and refuse nonsense', async () => {
    const defs = await migratorQuery<{ code: string; type: 'number' | 'choice' | 'boolean' | 'text'; required: boolean; min: string | null; max: string | null; options: string[] | null }>(
      `select code, type, required, min, max, options from vehicle.attribute_definitions where category_code = 'passenger'`,
    );
    const typed = defs.map((d) => ({ ...d, min: d.min === null ? null : Number(d.min), max: d.max === null ? null : Number(d.max) }));
    expect(specIssues(typed, { body_type: 'suv', seats: 7, engine_cc: 1497 })).toEqual([]);
    expect(specIssues(typed, { seats: 60 })).not.toEqual([]);
  });
});
