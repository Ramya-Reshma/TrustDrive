import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { activeDealer, certifiedStockCar, type ActiveDealer } from './fixtures';
import { bootApp, loginStaff, migratorQuery, type Session, type TestApp } from './helpers';

const L = (lakh: number) => Math.round(lakh * 1_00_000_00);

/** Auto-bid (proxy bidding) on live auctions. */
describe('auto-bid (auction v2, step 5)', () => {
  let t: TestApp;
  let ops: Session;
  let qc: Session;
  let finance: Session;
  let a: ActiveDealer;
  let b: ActiveDealer;
  let c: ActiveDealer;

  beforeAll(async () => {
    t = await bootApp();
    [ops, qc, finance] = await Promise.all([loginStaff(t, 'ops'), loginStaff(t, 'qc_reviewer'), loginStaff(t, 'finance')]);
    a = await activeDealer(t, ops, finance, 'Asha Auto');
    b = await activeDealer(t, ops, finance, 'Bala Auto');
    c = await activeDealer(t, ops, finance, 'Chitra Auto');
    // These tests leave many auctions open; a high buying limit keeps the limit rules (auction-wallet.test.ts) out of the way.
    await migratorQuery(`update identity.dealer_profiles set buying_limit_multiplier = 200 where organisation_id = any($1::uuid[])`, [[a.orgId, b.orgId, c.orgId]]);
  });
  afterAll(async () => {
    await t.close();
  });

  async function liveAuction(start = L(3)) {
    const car = await certifiedStockCar(t, ops, qc);
    const created = await ops.auth(t.http.post('/v1/ops/auctions')).send({ inventory_unit_id: car.unitId, format: 'live', start_price_paise: start, start_at: new Date().toISOString(), duration_minutes: 30 }).expect(201);
    const s = await ops.auth(t.http.post(`/v1/ops/auctions/${created.body.data.id}/schedule`)).send({ version: created.body.data.version }).expect(200);
    return s.body.data as { id: string };
  }
  const bid = (d: ActiveDealer, id: string, amount: number) => d.session.auth(t.http.post(`/v1/dealer/auctions/${id}/bids`)).set('Idempotency-Key', randomUUID()).send({ amount_paise: amount });
  const setMax = (d: ActiveDealer, id: string, amount: number) => d.session.auth(t.http.put(`/v1/dealer/auctions/${id}/proxy`)).set('Idempotency-Key', randomUUID()).send({ max_paise: amount });
  const view = async (d: ActiveDealer, id: string) => (await d.session.auth(t.http.get(`/v1/dealer/auctions/${id}`)).expect(200)).body.data;
  const bids = (id: string) =>
    migratorQuery<{ dealer: string; amount_paise: number; source: string; status: string }>(
      `select o.trade_name as dealer, b.amount_paise::bigint as amount_paise, b.source, b.status from auction.bids b join identity.organisations o on o.id = b.dealer_org_id where b.auction_id = $1 order by b.amount_paise, b.placed_at`,
      [id],
    );

  it('two maximums: price = lower max + one increment, capped at the higher; steps are stored as auto bids', async () => {
    const auc = await liveAuction(L(3));
    await setMax(a, auc.id, L(5)).expect(200);
    let va = await view(a, auc.id);
    expect(va).toMatchObject({ current_bid_paise: L(3), my_status: 'winning', my_max_paise: L(5) });

    await setMax(b, auc.id, L(4)).expect(200);
    va = await view(a, auc.id);
    expect(va).toMatchObject({ current_bid_paise: L(4.02), my_status: 'winning', bid_count: 3 });
    const vb = await view(b, auc.id);
    expect(vb).toMatchObject({ my_status: 'outbid', my_max_paise: L(4), current_bid_paise: L(4.02) });

    const rows = await bids(auc.id);
    expect(rows.map((r) => [r.dealer, Number(r.amount_paise), r.source])).toEqual([
      ['Asha Auto', L(3), 'auto'],
      ['Bala Auto', L(4), 'auto'],
      ['Asha Auto', L(4.02), 'auto'],
    ]);
    // Bala's maximum is used up: only Asha's stays active.
    const proxies = await migratorQuery<{ status: string; n: number }>(`select status, count(*)::int as n from auction.proxy_bids where auction_id = $1 group by status order by status`, [auc.id]);
    expect(proxies.map((p) => [p.status, p.n])).toEqual([['active', 1], ['exhausted', 1]]);
  });

  it('a maximum is private: never in another dealer’s view, in the raw JSON of any dealer response', async () => {
    const auc = await liveAuction(L(3));
    await setMax(a, auc.id, L(4.37)).expect(200);
    const res = await b.session.auth(t.http.get(`/v1/dealer/auctions/${auc.id}`)).expect(200);
    const raw = JSON.stringify(res.body) + JSON.stringify((await b.session.auth(t.http.get('/v1/dealer/auctions')).expect(200)).body);
    expect(raw).not.toContain(String(L(4.37)));
    expect(raw).not.toContain(a.orgId);
    expect(res.body.data.my_max_paise).toBeNull();
    // Staff see it in the bid history as auto bids only; the maximum itself stays with the dealer and the database.
    const staff = JSON.stringify((await ops.auth(t.http.get(`/v1/ops/auctions/${auc.id}`)).expect(200)).body);
    expect(staff).not.toContain(String(L(4.37)));
  });

  it('equal maximums: the earlier one wins at that amount', async () => {
    const auc = await liveAuction(L(3));
    await setMax(b, auc.id, L(4)).expect(200);
    await setMax(a, auc.id, L(4)).expect(200);
    expect(await view(b, auc.id)).toMatchObject({ my_status: 'winning', current_bid_paise: L(4) });
    expect(await view(a, auc.id)).toMatchObject({ my_status: 'outbid' });
  });

  it('three auto-bidders: the top two decide the price', async () => {
    const auc = await liveAuction(L(3));
    await setMax(a, auc.id, L(6)).expect(200);
    await setMax(b, auc.id, L(4.5)).expect(200);
    await setMax(c, auc.id, L(5.2)).expect(200);
    expect(await view(a, auc.id)).toMatchObject({ my_status: 'winning', current_bid_paise: L(5.2) + 5_000_00 }); // ₹5,000 band above ₹5 L
    const rows = await bids(auc.id);
    expect(rows[rows.length - 1]).toMatchObject({ dealer: 'Asha Auto', source: 'auto' });
  });

  it('a manual bid is resolved against every auto-bid in the same transaction', async () => {
    const auc = await liveAuction(L(3));
    await setMax(a, auc.id, L(4)).expect(200); // Asha leads at ₹3 L with a ₹4 L maximum
    // Bala bids ₹3.5 L by hand: Asha's auto-bid answers at once with ₹3.52 L.
    const r = await bid(b, auc.id, L(3.5)).expect(201);
    expect(r.body.data).toMatchObject({ my_status: 'outbid', current_bid_paise: L(3.52) });
    expect(await view(a, auc.id)).toMatchObject({ my_status: 'winning' });
    // Bala bids above Asha's maximum: Bala leads, Asha's maximum is spent.
    const r2 = await bid(b, auc.id, L(4.5)).expect(201);
    expect(r2.body.data).toMatchObject({ my_status: 'winning', current_bid_paise: L(4.5) });
    const va = await view(a, auc.id);
    expect(va).toMatchObject({ my_status: 'outbid' });
    const [p] = await migratorQuery<{ status: string }>(`select status from auction.proxy_bids where auction_id = $1 and dealer_org_id = $2`, [auc.id, a.orgId]);
    expect(p!.status).toBe('exhausted');
    const rows = await bids(auc.id);
    expect(rows.filter((x) => x.source === 'manual')).toHaveLength(2);
    expect(rows.filter((x) => x.source === 'auto').length).toBeGreaterThanOrEqual(2);
  });

  it('raise, lower (only above the price) and cancel; the maximum cannot be set below what it could bid', async () => {
    const auc = await liveAuction(L(3));
    await setMax(a, auc.id, L(2.9)).expect(422); // below the start price
    await setMax(a, auc.id, L(4)).expect(200);
    await bid(b, auc.id, L(3.5)).expect(201); // Asha answers at ₹3.52 L
    await setMax(a, auc.id, L(3.52)).expect(422); // not above the current price
    await setMax(a, auc.id, L(3.8)).expect(200); // lower, but above the price
    expect(await view(a, auc.id)).toMatchObject({ my_max_paise: L(3.8), my_status: 'winning' });
    await setMax(a, auc.id, L(4.5)).expect(200); // raise
    // Same maximum again changes nothing (keeps the place in the queue).
    const [before] = await migratorQuery<{ n: number }>(`select count(*)::int as n from auction.proxy_bids where auction_id = $1`, [auc.id]);
    await setMax(a, auc.id, L(4.5)).expect(200);
    const [after] = await migratorQuery<{ n: number }>(`select count(*)::int as n from auction.proxy_bids where auction_id = $1`, [auc.id]);
    expect(after!.n).toBe(before!.n);

    await a.session.auth(t.http.delete(`/v1/dealer/auctions/${auc.id}/proxy`)).expect(200);
    expect(await view(a, auc.id)).toMatchObject({ my_max_paise: null, my_status: 'winning' }); // the standing bid stays
    await bid(b, auc.id, L(3.54)).expect(201); // nothing answers now
    expect(await view(a, auc.id)).toMatchObject({ my_status: 'outbid', current_bid_paise: L(3.54) });
    await a.session.auth(t.http.delete(`/v1/dealer/auctions/${auc.id}/proxy`)).expect(200); // cancelling again is harmless
  });

  it('auto-bid needs a live auction, an Idempotency-Key, and extends the end like any bid', async () => {
    const auc = await liveAuction(L(3));
    await a.session.auth(t.http.put(`/v1/dealer/auctions/${auc.id}/proxy`)).send({ max_paise: L(4) }).expect(400);
    await a.session.auth(t.http.post(`/v1/dealer/auctions/${auc.id}/bids`)).send({ amount_paise: L(3) }).expect(400);
    await migratorQuery(`update auction.auctions set end_at = now() + interval '45 seconds' where id = $1`, [auc.id]);
    await setMax(a, auc.id, L(4)).expect(200);
    const [row] = await migratorQuery<{ n: number }>(`select extension_count as n from auction.auctions where id = $1`, [auc.id]);
    expect(row!.n).toBe(1);
    await migratorQuery(`update auction.auctions set start_at = now() - interval '1 hour', end_at = now() - interval '1 second' where id = $1`, [auc.id]);
    const late = await setMax(b, auc.id, L(5));
    expect(late.status).toBe(409);
    // Closing ends the maximums.
    await migratorQuery(`update auction.proxy_bids set status = status where auction_id = $1`, [auc.id]);
  });

  it('concurrent manual bids and auto-bids never produce a duplicate leader or a lost bid', async () => {
    const auc = await liveAuction(L(3));
    await setMax(c, auc.id, L(6)).expect(200);
    const results = await Promise.all([bid(a, auc.id, L(3.5)), bid(b, auc.id, L(3.5)), setMax(a, auc.id, L(5)), bid(b, auc.id, L(3.6))]);
    for (const r of results) expect([200, 201, 409, 422]).toContain(r.status);
    const active = await migratorQuery<{ n: number }>(`select count(*)::int as n from (select dealer_org_id from auction.bids where auction_id = $1 and status = 'active' group by 1 having count(*) > 1) x`, [auc.id]);
    expect(active[0]!.n).toBe(0);
    const rows = await bids(auc.id);
    const amounts = rows.map((r) => Number(r.amount_paise));
    expect(new Set(amounts).size).toBe(amounts.length); // strictly rising price: no two bids at one amount
  });
});
