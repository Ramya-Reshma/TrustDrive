import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { activeDealer, certifiedStockCar, evaluatedCase, setVehicleYear } from './fixtures';
import { bootApp, loginStaff, migratorQuery, type Session, type TestApp } from './helpers';

const L = (lakh: number) => Math.round(lakh * 1_00_000_00);

/**
 * TRADE_MARKETPLACE_ENABLED=false (the default): dealers buy only by winning an auction (ADR 0017).
 * Route 4 is never eligible, every trade endpoint answers 404 and no trade listing can be created.
 */
describe('trade marketplace switched off', () => {
  let t: TestApp;
  let ops: Session;
  let qc: Session;
  let pricing: Session;
  let admin: Session;
  let finance: Session;

  beforeAll(async () => {
    process.env.TRADE_MARKETPLACE_ENABLED = 'false';
    t = await bootApp();
    [ops, qc, pricing, admin, finance] = await Promise.all([
      loginStaff(t, 'ops'),
      loginStaff(t, 'qc_reviewer'),
      loginStaff(t, 'pricing_manager'),
      loginStaff(t, 'admin'),
      loginStaff(t, 'finance'),
    ]);
  });
  afterAll(async () => {
    process.env.TRADE_MARKETPLACE_ENABLED = 'true';
    await t.close();
  });

  it('the public feature list says the trade marketplace is off', async () => {
    const res = await t.http.get('/v1/features').expect(200);
    expect(res.body.data).toMatchObject({ trade_marketplace: false });
  });

  it('every dealer and ops trade endpoint answers 404', async () => {
    const dealer = await activeDealer(t, ops, finance, 'Oscar');
    const id = randomUUID();
    await dealer.session.auth(t.http.get('/v1/dealer/trade')).expect(404);
    await dealer.session.auth(t.http.get(`/v1/dealer/trade/${id}`)).expect(404);
    await dealer.session.auth(t.http.post(`/v1/dealer/trade/${id}/buy-code`)).expect(404);
    await dealer.session.auth(t.http.post(`/v1/dealer/trade/${id}/buy`)).send({ challenge_id: randomUUID(), code: '123456' }).expect(404);
    await ops.auth(t.http.post(`/v1/ops/trade-purchases/${id}/complete`)).send({ version: 1, handover_km: 1000, payment_reference: 'UTR123456' }).expect(404);
    await ops.auth(t.http.post(`/v1/ops/trade-purchases/${id}/cancel`)).send({ version: 1, reason: 'test' }).expect(404);
  });

  it('a trade listing cannot be created for our stock', async () => {
    const car = await certifiedStockCar(t, ops, qc);
    const res = await ops.auth(t.http.post('/v1/ops/trade-listings')).send({ inventory_unit_id: car.unitId, price_paise: L(4) });
    expect(res.status).toBe(404);
    const [n] = await migratorQuery<{ n: number }>(`select count(*)::int as n from listing.listings where inventory_unit_id = $1 and channel = 'trade'`, [car.unitId]);
    expect(n!.n).toBe(0);
  });

  it('routing never offers Route 4 and a trade route decision is refused', async () => {
    const ec = await evaluatedCase(t, ops, qc);
    await setVehicleYear(t, ops, ec.vehicleId, 2011);
    const v = await pricing.auth(t.http.post(`/v1/ops/cases/${ec.caseId}/valuations`)).send({ retail_estimate_paise: L(5.5) }).expect(201);
    const trade = v.body.data.evaluation.results.find((r: { route: string }) => r.route === 'trade_listing');
    expect(trade).toMatchObject({ eligible: false });
    expect(v.body.data.evaluation.recommended).not.toBe('trade_listing');
    const d = await admin.auth(t.http.post(`/v1/ops/cases/${ec.caseId}/route-decisions`)).send({ case_version: v.body.data.case_version, route: 'trade_listing' });
    expect(d.status).toBe(422);
    expect(d.body.error.code).toBe('ROUTE_NOT_AVAILABLE');
  });
});
