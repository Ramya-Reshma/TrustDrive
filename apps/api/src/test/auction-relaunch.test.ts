import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AuctionsService } from '../auction/auctions.service';
import { activeDealer, certifiedStockCar, evaluatedCase, setVehicleYear, type ActiveDealer } from './fixtures';
import { bootApp, loginStaff, migratorQuery, type Session, type TestApp } from './helpers';

const L = (lakh: number) => Math.round(lakh * 1_00_000_00);

/** No sale → another auction (never a fixed-price dealer sale), at most 3 attempts, with a suggested lower start. */
describe('re-auction (auction v2, step 10)', () => {
  let t: TestApp;
  let ops: Session;
  let qc: Session;
  let pricing: Session;
  let admin: Session;
  let finance: Session;
  let x: ActiveDealer;

  beforeAll(async () => {
    process.env.TRADE_MARKETPLACE_ENABLED = 'false'; // the shipped default: no fixed-price dealer route
    t = await bootApp();
    [ops, qc, pricing, admin, finance] = await Promise.all([loginStaff(t, 'ops'), loginStaff(t, 'qc_reviewer'), loginStaff(t, 'pricing_manager'), loginStaff(t, 'admin'), loginStaff(t, 'finance')]);
    x = await activeDealer(t, ops, finance, 'Xtra Round');
    await activeDealer(t, ops, finance, 'Second Round'); // the dealer auction route needs at least two eligible dealers in the city
    await migratorQuery(`update identity.dealer_profiles set buying_limit_multiplier = 200 where organisation_id = $1`, [x.orgId]);
  });
  afterAll(async () => {
    process.env.TRADE_MARKETPLACE_ENABLED = 'true';
    await t.close();
  });

  const closeNow = async (id: string) => {
    await migratorQuery(`update auction.auctions set start_at = now() - interval '1 hour', end_at = now() - interval '1 second' where id = $1`, [id]);
    await t.app.get(AuctionsService).closeDue();
  };
  const status = async (id: string) => (await migratorQuery<{ status: string }>(`select status from auction.auctions where id = $1`, [id]))[0]!.status;
  const sug = async (id: string) => (await ops.auth(t.http.get(`/v1/ops/auctions/${id}/relaunch-suggestion`)).expect(200)).body.data;
  const detail = async (id: string) => (await ops.auth(t.http.get(`/v1/ops/auctions/${id}`)).expect(200)).body.data;
  const schedule = async (id: string) => {
    const d = await detail(id);
    return (await ops.auth(t.http.post(`/v1/ops/auctions/${id}/schedule`)).send({ version: d.version }).expect(200)).body.data;
  };

  it('our stock: a chain of at most three attempts, each starting lower; never a trade listing', async () => {
    const car = await certifiedStockCar(t, ops, qc);
    const first = await ops.auth(t.http.post('/v1/ops/auctions')).send({ inventory_unit_id: car.unitId, format: 'live', start_price_paise: L(4), start_at: new Date().toISOString(), duration_minutes: 30 }).expect(201);
    await schedule(first.body.data.id);
    await closeNow(first.body.data.id); // no bids
    expect(await status(first.body.data.id)).toBe('no_sale');

    let s = await sug(first.body.data.id);
    expect(s).toMatchObject({ can_relaunch: true, attempt_number: 1, max_attempts: 3, suggested_start_price_paise: L(3.8), last_top_bid_paise: null, other_routes: [] });

    const d1 = await detail(first.body.data.id);
    const second = (await ops.auth(t.http.post(`/v1/ops/auctions/${first.body.data.id}/relaunch`)).send({ version: d1.version }).expect(201)).body.data;
    expect(second).toMatchObject({ attempt_number: 2, previous_auction_id: first.body.data.id, start_price_paise: L(3.8), format: 'live', status: 'draft' });
    // The same auction cannot be relaunched twice.
    await ops.auth(t.http.post(`/v1/ops/auctions/${first.body.data.id}/relaunch`)).send({ version: d1.version }).expect(409);
    // A relaunch needs an auction that ended without a sale.
    await ops.auth(t.http.post(`/v1/ops/auctions/${second.id}/relaunch`)).send({ version: second.version }).expect(409);

    // Second attempt gets a bid; ops reject it: the next suggestion is that bid.
    await schedule(second.id);
    await x.session.auth(t.http.post(`/v1/dealer/auctions/${second.id}/bids`)).set('Idempotency-Key', randomUUID()).send({ amount_paise: L(3.2) }).expect(422); // below the new start
    await x.session.auth(t.http.post(`/v1/dealer/auctions/${second.id}/bids`)).set('Idempotency-Key', randomUUID()).send({ amount_paise: L(3.8) }).expect(201);
    await closeNow(second.id);
    await ops.auth(t.http.post(`/v1/ops/auctions/${second.id}/reject`)).expect(200);
    expect(await status(second.id)).toBe('no_sale');
    s = await sug(second.id);
    expect(s).toMatchObject({ attempt_number: 2, last_top_bid_paise: L(3.8), suggested_start_price_paise: L(3.8), can_relaunch: true });

    const d2 = await detail(second.id);
    const third = (await ops.auth(t.http.post(`/v1/ops/auctions/${second.id}/relaunch`)).send({ version: d2.version, start_price_paise: L(3.5), format: 'sealed', duration_hours: 24 }).expect(201)).body.data;
    expect(third).toMatchObject({ attempt_number: 3, format: 'sealed', start_price_paise: L(3.5) });
    await schedule(third.id);
    await closeNow(third.id);
    expect(await status(third.id)).toBe('no_sale');

    // Three attempts is the limit.
    s = await sug(third.id);
    expect(s.can_relaunch).toBe(false);
    expect(s.reason).toContain('3 attempts');
    const d3 = await detail(third.id);
    const refused = await ops.auth(t.http.post(`/v1/ops/auctions/${third.id}/relaunch`)).send({ version: d3.version });
    expect(refused.status).toBe(422);
    // Stock goes back to ready, and no trade listing was ever created for it.
    expect((await migratorQuery<{ status: string }>(`select status from inventory.inventory_units where id = $1`, [car.unitId]))[0]!.status).toBe('ready');
    expect((await migratorQuery<{ n: number }>(`select count(*)::int as n from listing.listings where inventory_unit_id = $1 and channel = 'trade'`, [car.unitId]))[0]!.n).toBe(0);
    await ops.auth(t.http.get(`/v1/ops/auctions/${randomUUID()}/relaunch-suggestion`)).expect(404);
  });

  it('a seller’s car: the other routes are offered through the route decision (never trade); a relaunch needs the auction route chosen again', async () => {
    const ec = await evaluatedCase(t, ops, qc);
    await setVehicleYear(t, ops, ec.vehicleId, 2010);
    const v = await pricing.auth(t.http.post(`/v1/ops/cases/${ec.caseId}/valuations`)).send({ retail_estimate_paise: L(4.2) }).expect(201);
    await admin.auth(t.http.post(`/v1/ops/cases/${ec.caseId}/route-decisions`)).send({ case_version: v.body.data.case_version, route: 'dealer_auction' }).expect(201);
    const created = await ops.auth(t.http.post('/v1/ops/auctions')).send({ case_id: ec.caseId, format: 'live', start_price_paise: L(3), start_at: new Date().toISOString(), duration_minutes: 30 }).expect(201);
    await schedule(created.body.data.id);
    await closeNow(created.body.data.id);
    expect(await status(created.body.data.id)).toBe('no_sale');

    expect((await sug(created.body.data.id)).other_routes).toEqual(['direct_purchase', 'owner_listing']);
    const routing = (await admin.auth(t.http.get(`/v1/ops/cases/${ec.caseId}/routing`)).expect(200)).body.data;
    expect(routing.case_status).toBe('awaiting_decision');
    expect(routing.evaluation.results.find((r: { route: string }) => r.route === 'trade_listing')).toMatchObject({ eligible: false });

    const d = await detail(created.body.data.id);
    // The case is not on the auction route any more: choose it again first.
    const early = await ops.auth(t.http.post(`/v1/ops/auctions/${created.body.data.id}/relaunch`)).send({ version: d.version });
    expect(early.status).toBe(409);
    expect(early.body.error.message).toContain('route');
    await admin.auth(t.http.post(`/v1/ops/cases/${ec.caseId}/route-decisions`)).send({ case_version: routing.case_version, route: 'dealer_auction' }).expect(201);
    const again = (await ops.auth(t.http.post(`/v1/ops/auctions/${created.body.data.id}/relaunch`)).send({ version: d.version }).expect(201)).body.data;
    expect(again).toMatchObject({ attempt_number: 2, case_id: ec.caseId, start_price_paise: L(2.85) });
  });
});
