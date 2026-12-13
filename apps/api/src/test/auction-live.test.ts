import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AuctionsService } from '../auction/auctions.service';
import { activeDealer, certifiedStockCar, type ActiveDealer } from './fixtures';
import { bootApp, loginStaff, migratorQuery, type Session, type TestApp } from './helpers';

const L = (lakh: number) => Math.round(lakh * 1_00_000_00);

/** Live (open ascending) auctions: ladder increments, who sees what, anti-sniping, late bids, the close loop. */
describe('live auctions (auction v2, step 4)', () => {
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
    a = await activeDealer(t, ops, finance, 'Alpha Live');
    b = await activeDealer(t, ops, finance, 'Bravo Live');
    c = await activeDealer(t, ops, finance, 'Charlie Live');
    // These tests leave many auctions open; a high buying limit keeps the limit rules (auction-wallet.test.ts) out of the way.
    await migratorQuery(`update identity.dealer_profiles set buying_limit_multiplier = 200 where organisation_id = any($1::uuid[])`, [[a.orgId, b.orgId, c.orgId]]);
  });
  afterAll(async () => {
    await t.close();
  });

  async function liveAuction(start = L(3), extra: Record<string, unknown> = {}) {
    const car = await certifiedStockCar(t, ops, qc);
    const created = await ops
      .auth(t.http.post('/v1/ops/auctions'))
      .send({ inventory_unit_id: car.unitId, format: 'live', start_price_paise: start, start_at: new Date().toISOString(), duration_minutes: 30, ...extra })
      .expect(201);
    expect(created.body.data).toMatchObject({ format: 'live', status: 'draft', extension_count: 0 });
    const s = await ops.auth(t.http.post(`/v1/ops/auctions/${created.body.data.id}/schedule`)).send({ version: created.body.data.version }).expect(200);
    return s.body.data as { id: string; version: number; hard_end_at: string };
  }
  const bid = (d: ActiveDealer, id: string, amount: number) => d.session.auth(t.http.post(`/v1/dealer/auctions/${id}/bids`)).set('Idempotency-Key', randomUUID()).send({ amount_paise: amount });
  const view = async (d: ActiveDealer, id: string) => (await d.session.auth(t.http.get(`/v1/dealer/auctions/${id}`)).expect(200)).body;

  it('open ascending: first bid at the start price, then current + ladder increment; everyone sees price and counts, nobody sees who', async () => {
    const auc = await liveAuction(L(3));
    await bid(a, auc.id, L(2.98)).expect(422); // below the start price
    await bid(a, auc.id, L(3)).expect(201);
    await bid(b, auc.id, L(3.01)).expect(422); // ₹3 L is in the ₹2,000 band: minimum is ₹3,02,000
    const low = await bid(b, auc.id, L(3.01));
    expect(low.body.error.message).toContain('3,02,000');
    await bid(b, auc.id, L(3.02)).expect(201);
    await bid(b, auc.id, L(3.04)).expect(409); // already the highest: use an auto-bid maximum instead
    await bid(c, auc.id, L(3.5)).expect(201);

    const va = await view(a, auc.id);
    expect(va.data).toMatchObject({ format: 'live', current_bid_paise: L(3.5), bid_count: 3, bidder_count: 3, my_status: 'outbid', my_bid_paise: L(3), min_next_bid_paise: L(3.52) });
    const vc = await view(c, auc.id);
    expect(vc.data).toMatchObject({ my_status: 'winning', current_bid_paise: L(3.5) });
    const vd = await bid(a, auc.id, L(3.52)).expect(201);
    expect(vd.body.data).toMatchObject({ my_status: 'winning', current_bid_paise: L(3.52), bid_count: 4 });

    // Redaction, asserted on the raw JSON: no other dealer's id or name in what a dealer receives.
    for (const body of [await view(a, auc.id), vd.body, (await a.session.auth(t.http.get('/v1/dealer/auctions')).expect(200)).body]) {
      const raw = JSON.stringify(body);
      for (const other of [b, c]) {
        expect(raw).not.toContain(other.orgId);
        expect(raw).not.toContain(other.name);
      }
    }
    // Staff see everyone.
    const staff = (await ops.auth(t.http.get(`/v1/ops/auctions/${auc.id}`)).expect(200)).body.data;
    expect(staff.bids.map((x: { dealer: string }) => x.dealer)).toEqual(expect.arrayContaining(['Alpha Live', 'Bravo Live', 'Charlie Live']));
  });

  it('the increment grows with the price: ₹1,000 below ₹2 L, ₹2,000 to ₹5 L, ₹5,000 to ₹10 L', async () => {
    const auc = await liveAuction(L(1.98));
    await bid(a, auc.id, L(1.98)).expect(201);
    await bid(b, auc.id, L(1.985)).expect(422);
    await bid(b, auc.id, L(1.99)).expect(201);
    expect((await view(a, auc.id)).data.min_next_bid_paise).toBe(L(2.0));
    await bid(a, auc.id, L(2.0)).expect(201);
    expect((await view(b, auc.id)).data.min_next_bid_paise).toBe(L(2.02)); // crossed into the ₹2,000 band
    await bid(b, auc.id, L(2.01)).expect(422);
    await bid(b, auc.id, L(2.02)).expect(201);
  });

  it('anti-sniping: a bid in the last 2 minutes extends to now + 2 min, at most 10 times, never past the hard stop', async () => {
    const auc = await liveAuction(L(3));
    // 60 seconds left → extended to about 2 minutes from now.
    await migratorQuery(`update auction.auctions set end_at = now() + interval '60 seconds' where id = $1`, [auc.id]);
    await bid(a, auc.id, L(3)).expect(201);
    type Row = { left: number; n: number; at_hard?: boolean };
    let [row] = await migratorQuery<Row>(`select extract(epoch from end_at - now())::float as left, extension_count as n from auction.auctions where id = $1`, [auc.id]);
    expect(row!.n).toBe(1);
    expect(row!.left).toBeGreaterThan(110);
    expect(row!.left).toBeLessThanOrEqual(120);
    const ops1 = (await ops.auth(t.http.get(`/v1/ops/auctions/${auc.id}`)).expect(200)).body.data;
    expect(ops1).toMatchObject({ extension_count: 1 });

    // Plenty of time left: no extension.
    await migratorQuery(`update auction.auctions set end_at = now() + interval '10 minutes' where id = $1`, [auc.id]);
    await bid(b, auc.id, L(3.02)).expect(201);
    [row] = await migratorQuery<Row>(`select extension_count as n, extract(epoch from end_at - now())::float as left from auction.auctions where id = $1`, [auc.id]);
    expect(row!.n).toBe(1);

    // The tenth extension is the last one.
    await migratorQuery(`update auction.auctions set end_at = now() + interval '30 seconds', extension_count = 10 where id = $1`, [auc.id]);
    await bid(a, auc.id, L(3.04)).expect(201);
    [row] = await migratorQuery<Row>(`select extension_count as n, extract(epoch from end_at - now())::float as left from auction.auctions where id = $1`, [auc.id]);
    expect(row!.n).toBe(10);
    expect(row!.left).toBeLessThan(31);

    // Never past the hard stop.
    await migratorQuery(`update auction.auctions set end_at = now() + interval '30 seconds', extension_count = 2, hard_end_at = now() + interval '50 seconds' where id = $1`, [auc.id]);
    await bid(b, auc.id, L(3.06)).expect(201);
    [row] = await migratorQuery<Row>(`select extension_count as n, extract(epoch from end_at - now())::float as left, (end_at = hard_end_at) as at_hard from auction.auctions where id = $1`, [auc.id]);
    expect(row!.n).toBe(3);
    expect(row!.left).toBeLessThanOrEqual(50);
    expect(row!.left).toBeGreaterThan(40);
  });

  it('a late bid is refused by the database clock even when no close loop has run', async () => {
    const auc = await liveAuction(L(3));
    await bid(a, auc.id, L(3)).expect(201);
    // The end has passed, but the auction is still 'live' because nothing has closed it yet.
    await migratorQuery(`update auction.auctions set status = 'live', start_at = now() - interval '1 hour', end_at = now() - interval '1 second' where id = $1`, [auc.id]);
    const late = await bid(b, auc.id, L(3.02));
    expect(late.status).toBe(409);
    expect(late.body.error.code).toBe('AUCTION_NOT_LIVE');
    const [n] = await migratorQuery<{ n: number }>(`select count(*)::int as n from auction.bids where auction_id = $1`, [auc.id]);
    expect(n!.n).toBe(1);
  });

  it('the close loop is idempotent and leaves an extended auction open', async () => {
    const svc = t.app.get(AuctionsService);
    const open = await liveAuction(L(3));
    await bid(a, open.id, L(3)).expect(201);
    // The end moved into the future (as an anti-sniping bid would do): not closed.
    await migratorQuery(`update auction.auctions set end_at = now() + interval '90 seconds' where id = $1`, [open.id]);
    await svc.closeDue();
    expect((await migratorQuery<{ status: string }>(`select status from auction.auctions where id = $1`, [open.id]))[0]!.status).not.toBe('closed');

    const done = await liveAuction(L(3));
    await bid(a, done.id, L(3)).expect(201);
    await migratorQuery(`update auction.auctions set start_at = now() - interval '1 hour', end_at = now() - interval '1 second' where id = $1`, [done.id]);
    const [r1, r2] = await Promise.all([svc.closeDue(), svc.closeDue()]);
    expect(r1.closed + r2.closed).toBeGreaterThanOrEqual(1);
    const after = (await migratorQuery<{ status: string; closed_at: Date | null }>(`select status, closed_at from auction.auctions where id = $1`, [done.id]))[0]!;
    expect(after.status).toBe('awaiting_seller'); // stock auction: ops decide
    expect(after.closed_at).not.toBeNull();
    const [transitions] = await migratorQuery<{ n: number }>(`select count(*)::int as n from platform.status_transitions where entity_type = 'auction' and entity_id = $1 and event = 'close'`, [done.id]);
    expect(transitions!.n).toBe(1);
    expect((await svc.closeDue()).closed).toBe(0);
  });

  it('an idempotent retry does not create a second bid, and sealed auctions keep their own rules', async () => {
    const auc = await liveAuction(L(3));
    const key = randomUUID();
    await a.session.auth(t.http.post(`/v1/dealer/auctions/${auc.id}/bids`)).set('Idempotency-Key', key).send({ amount_paise: L(3) }).expect(201);
    await a.session.auth(t.http.post(`/v1/dealer/auctions/${auc.id}/bids`)).set('Idempotency-Key', key).send({ amount_paise: L(3) }).expect(201);
    const [n] = await migratorQuery<{ n: number }>(`select count(*)::int as n from auction.bids where auction_id = $1`, [auc.id]);
    expect(n!.n).toBe(1);

    // A live auction cannot be created with sealed-style hours, nor a sealed one with minutes.
    const car = await certifiedStockCar(t, ops, qc);
    await ops.auth(t.http.post('/v1/ops/auctions')).send({ inventory_unit_id: car.unitId, format: 'live', start_price_paise: L(3), start_at: new Date().toISOString(), duration_hours: 2 }).expect(422);
    await ops.auth(t.http.post('/v1/ops/auctions')).send({ inventory_unit_id: car.unitId, format: 'live', start_price_paise: L(3), start_at: new Date().toISOString(), duration_minutes: 5 }).expect(422);
    // Bidding is live unless a secret (sealed) auction is asked for.
    await ops.auth(t.http.post('/v1/ops/auctions')).send({ inventory_unit_id: car.unitId, start_price_paise: L(3), start_at: new Date().toISOString(), duration_hours: 2 }).expect(422);
    const unstated = await ops.auth(t.http.post('/v1/ops/auctions')).send({ inventory_unit_id: car.unitId, start_price_paise: L(3), start_at: new Date().toISOString(), duration_minutes: 30 }).expect(201);
    expect(unstated.body.data.format).toBe('live');
  });
});
