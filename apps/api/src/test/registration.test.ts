import { randomUUID } from 'node:crypto';
import type { RegistrationLookupView } from '@trust-drive/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { drainOutbox, evaluatedCase, setVehicleYear } from './fixtures';
import { bootApp, login, loginStaff, migratorQuery, randomPhone, randomRegistration, type Session, type TestApp } from './helpers';

/** A number in the simulated register's special "ZZ" series (the last digits pick the outcome). */
const special = (ending: string) => `KA${String(10 + Math.floor(Math.random() * 89))}ZZ${ending}`;

describe('registration (VAHAN) lookup', () => {
  let t: TestApp;
  let ops: Session;
  let qc: Session;
  let pricing: Session;
  let admin: Session;

  beforeAll(async () => {
    t = await bootApp();
    [ops, qc, pricing, admin] = await Promise.all([loginStaff(t, 'ops'), loginStaff(t, 'qc_reviewer'), loginStaff(t, 'pricing_manager'), loginStaff(t, 'admin')]);
  });
  afterAll(async () => {
    await t.close();
  });

  const check = async (vehicleId: string) => (await ops.auth(t.http.get(`/v1/ops/vehicles/${vehicleId}/registration`)).expect(200)).body.data as { enabled: boolean; lookup: RegistrationLookupView | null };

  it('a new seller lead is looked up automatically and fills the missing car details', async () => {
    const seller = await login(t, randomPhone());
    const reg = randomRegistration();
    const c = await seller.auth(t.http.post('/v1/me/sell-requests')).set('Idempotency-Key', randomUUID()).send({ registration: reg, km_driven: 30000, city_slug: 'bengaluru' }).expect(201);
    const [row] = await migratorQuery<{ vehicle_id: string }>(`select vehicle_id from acquisition.acquisition_cases where id = $1`, [c.body.data.case_id]);
    expect((await check(row!.vehicle_id)).lookup).toBeNull();
    await drainOutbox(t);
    const r = await check(row!.vehicle_id);
    expect(r.enabled).toBe(true);
    expect(r.lookup).toMatchObject({ provider: 'simulated', found: true, blocking: false, accepted: null });
    expect(r.lookup!.record.registration).toBe(reg.replace(/\s/g, '').toUpperCase());
    const [v] = await migratorQuery<{ mfg_year: number | null; fuel: string | null; make_id: string | null }>(`select mfg_year, fuel, make_id from vehicle.vehicles where id = $1`, [row!.vehicle_id]);
    expect(v!.mfg_year).toBe(r.lookup!.record.mfgYear);
    expect(v!.fuel).toMatch(/petrol|diesel/);
    expect(v!.make_id).not.toBeNull();

    // A second automatic lookup within a day reuses the stored one; staff can force a fresh one.
    const [n1] = await migratorQuery<{ n: number }>(`select count(*)::int as n from vehicle.registration_lookups where vehicle_id = $1`, [row!.vehicle_id]);
    await ops.auth(t.http.post(`/v1/ops/vehicles/${row!.vehicle_id}/registration/lookup`)).expect(200);
    const [n2] = await migratorQuery<{ n: number }>(`select count(*)::int as n from vehicle.registration_lookups where vehicle_id = $1`, [row!.vehicle_id]);
    expect(n2!.n).toBe(n1!.n + 1);
    // QC reviewers may read it but not trigger paid lookups.
    await qc.auth(t.http.post(`/v1/ops/vehicles/${row!.vehicle_id}/registration/lookup`)).expect(403);
  });

  it('not-found is only a warning; a blacklisted car blocks offers until an admin accepts it with a reason', async () => {
    const seller = await login(t, randomPhone());
    const missing = special('0001');
    const c = await seller.auth(t.http.post('/v1/me/sell-requests')).set('Idempotency-Key', randomUUID()).send({ registration: missing, km_driven: 30000, city_slug: 'bengaluru' }).expect(201);
    await drainOutbox(t);
    const [m] = await migratorQuery<{ vehicle_id: string }>(`select vehicle_id from acquisition.acquisition_cases where id = $1`, [c.body.data.case_id]);
    const nf = (await check(m!.vehicle_id)).lookup!;
    expect(nf).toMatchObject({ found: false, blocking: false });
    expect(nf.flags.map((f) => f.code)).toEqual(['not_found']);

    // An evaluated car on the direct-purchase route whose registration turns out to be blacklisted.
    const ec = await evaluatedCase(t, ops, qc);
    await setVehicleYear(t, ops, ec.vehicleId, 2021);
    await migratorQuery(`update vehicle.vehicles set registration_normalized = $2 where id = $1`, [ec.vehicleId, special('0002')]);
    const flagged = (await ops.auth(t.http.post(`/v1/ops/vehicles/${ec.vehicleId}/registration/lookup`)).expect(200)).body.data.lookup as RegistrationLookupView;
    expect(flagged).toMatchObject({ blocking: true });
    expect(flagged.flags[0]).toMatchObject({ code: 'blacklisted', severity: 'critical' });
    const [task] = await migratorQuery<{ n: number }>(`select count(*)::int as n from ops.ops_tasks where entity_id = $1 and type = 'registration_flag' and status = 'open'`, [ec.vehicleId]);
    expect(task!.n).toBe(1);

    const v = await pricing.auth(t.http.post(`/v1/ops/cases/${ec.caseId}/valuations`)).send({ retail_estimate_paise: 80000000 }).expect(201);
    await admin.auth(t.http.post(`/v1/ops/cases/${ec.caseId}/route-decisions`)).send({ case_version: v.body.data.case_version, route: 'direct_purchase' }).expect(201);
    const blocked = await ops.auth(t.http.post(`/v1/ops/cases/${ec.caseId}/offers`)).send({ amount_paise: 50000000, valid_hours: 24 });
    expect(blocked.status).toBe(409);
    expect(blocked.body.error.code).toBe('REGISTRATION_BLOCKED');
    expect(blocked.body.error.message).toMatch(/blacklisted/);

    const accept = (s: Session, reason: string) => s.auth(t.http.post(`/v1/ops/vehicles/${ec.vehicleId}/registration/accept`)).send({ reason });
    await accept(ops, 'Tax dues cleared, receipt seen').expect(403);
    await accept(admin, 'too short').expect(422);
    const accepted = (await accept(admin, 'Road tax dues paid on 28 Nov; RTO receipt verified and filed').expect(200)).body.data.lookup as RegistrationLookupView;
    expect(accepted.accepted).toMatchObject({ reason: 'Road tax dues paid on 28 Nov; RTO receipt verified and filed' });
    await accept(admin, 'Road tax dues paid on 28 Nov; RTO receipt verified and filed').expect(409);
    await ops.auth(t.http.post(`/v1/ops/cases/${ec.caseId}/offers`)).send({ amount_paise: 50000000, valid_hours: 24 }).expect(201);
    const [closed] = await migratorQuery<{ n: number }>(`select count(*)::int as n from ops.ops_tasks where entity_id = $1 and type = 'registration_flag' and status = 'open'`, [ec.vehicleId]);
    expect(closed!.n).toBe(0);
  }, 120_000);
});
