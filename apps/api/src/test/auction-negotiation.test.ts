import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AuctionsService } from '../auction/auctions.service';
import { NegotiationService } from '../auction/negotiation.service';
import { activeDealer, certifiedStockCar, evaluatedCase, setVehicleYear, type ActiveDealer } from './fixtures';
import { bootApp, loginStaff, migratorQuery, passOtpCooldown, type Session, type TestApp } from './helpers';

const L = (lakh: number) => Math.round(lakh * 1_00_000_00);

/** Top bid below the reserve → negotiation: counters, asking the seller, four-eyes approval, expiry. */
describe('below-reserve negotiation (auction v2, step 8)', () => {
  let t: TestApp;
  let ops: Session;
  let qc: Session;
  let pricing: Session;
  let admin: Session;
  let finance: Session;
  let x: ActiveDealer;
  let y: ActiveDealer;

  beforeAll(async () => {
    t = await bootApp();
    [ops, qc, pricing, admin, finance] = await Promise.all([loginStaff(t, 'ops'), loginStaff(t, 'qc_reviewer'), loginStaff(t, 'pricing_manager'), loginStaff(t, 'admin'), loginStaff(t, 'finance')]);
    x = await activeDealer(t, ops, finance, 'Xeno Deals');
    y = await activeDealer(t, ops, finance, 'Yash Deals');
    await migratorQuery(`update identity.dealer_profiles set buying_limit_multiplier = 200 where organisation_id = any($1::uuid[])`, [[x.orgId, y.orgId]]);
  });
  afterAll(async () => {
    await t.close();
  });

  const bid = (d: ActiveDealer, id: string, amount: number) => d.session.auth(t.http.post(`/v1/dealer/auctions/${id}/bids`)).set('Idempotency-Key', randomUUID()).send({ amount_paise: amount });
  const closeNow = async (id: string) => {
    await migratorQuery(`update auction.auctions set start_at = now() - interval '1 hour', end_at = now() - interval '1 second' where id = $1`, [id]);
    await t.app.get(AuctionsService).closeDue();
  };
  const status = async (id: string) => (await migratorQuery<{ status: string }>(`select status from auction.auctions where id = $1`, [id]))[0]!.status;
  const neg = async (s: Session, id: string) => (await s.auth(t.http.get(`/v1/ops/negotiations/${id}`)).expect(200)).body.data;

  async function stockAuction(reserve: number) {
    const car = await certifiedStockCar(t, ops, qc);
    const created = await ops.auth(t.http.post('/v1/ops/auctions')).send({ inventory_unit_id: car.unitId, format: 'live', start_price_paise: L(3), reserve_price_paise: reserve, start_at: new Date().toISOString(), duration_minutes: 30 }).expect(201);
    const s = await ops.auth(t.http.post(`/v1/ops/auctions/${created.body.data.id}/schedule`)).send({ version: created.body.data.version }).expect(200);
    return s.body.data as { id: string };
  }
  async function caseAuction(reserve: number) {
    const ec = await evaluatedCase(t, ops, qc);
    await setVehicleYear(t, ops, ec.vehicleId, 2010);
    const v = await pricing.auth(t.http.post(`/v1/ops/cases/${ec.caseId}/valuations`)).send({ retail_estimate_paise: L(4.2) }).expect(201);
    await admin.auth(t.http.post(`/v1/ops/cases/${ec.caseId}/route-decisions`)).send({ case_version: v.body.data.case_version, route: 'dealer_auction' }).expect(201);
    const created = await ops.auth(t.http.post('/v1/ops/auctions')).send({ case_id: ec.caseId, format: 'live', start_price_paise: L(3), reserve_price_paise: reserve, start_at: new Date().toISOString(), duration_minutes: 30 }).expect(201);
    const s = await ops.auth(t.http.post(`/v1/ops/auctions/${created.body.data.id}/schedule`)).send({ version: created.body.data.version }).expect(200);
    return { auction: s.body.data as { id: string }, ec };
  }

  it('bidding ends under the reserve: the auction waits in negotiation; a counter above the dealer’s bid and up to the reserve goes to that dealer only', async () => {
    const auc = await stockAuction(L(4));
    await bid(y, auc.id, L(3.2)).expect(201);
    await bid(x, auc.id, L(3.5)).expect(201);
    await closeNow(auc.id);
    expect(await status(auc.id)).toBe('negotiation');
    let n = await neg(ops, auc.id);
    expect(n).toMatchObject({ status: 'open', top_bid_paise: L(3.5), reserve_price_paise: L(4), gap_paise: L(0.5) });
    expect(n.candidates.map((c: { dealer: string }) => c.dealer)).toEqual(['Xeno Deals', 'Yash Deals']);

    // Counter rules: above the bid, not above the target, whole thousands, a real rank.
    const send = (rank: number, amount: number, version = n.version) => ops.auth(t.http.post(`/v1/ops/negotiations/${auc.id}/counter`)).send({ version, rank, amount_paise: amount });
    await send(1, L(3.5)).expect(422);
    await send(1, L(4.01)).expect(422);
    await send(3, L(3.8)).expect(422);
    await send(1, L(3.8), n.version + 5).expect(409);
    n = (await send(1, L(3.8)).expect(200)).body.data;
    expect(n).toMatchObject({ status: 'countered', offer: { rank: 1, dealer: 'Xeno Deals', amount_paise: L(3.8) } });

    const vx = (await x.session.auth(t.http.get(`/v1/dealer/auctions/${auc.id}`)).expect(200)).body;
    expect(vx.data.counter_offer).toMatchObject({ counter_paise: L(3.8) });
    const vy = (await y.session.auth(t.http.get(`/v1/dealer/auctions/${auc.id}`)).expect(200)).body;
    expect(vy.data.counter_offer).toBeNull();
    // The reserve, the rival and the seller never reach the dealer.
    const raw = JSON.stringify(vx) + JSON.stringify((await x.session.auth(t.http.get('/v1/dealer/counter-offers')).expect(200)).body);
    expect(raw).not.toContain(String(L(4)));
    expect(raw).not.toContain(y.orgId);
    expect(raw).not.toContain('Yash');
    expect((await x.session.auth(t.http.get('/v1/dealer/counter-offers')).expect(200)).body.data).toHaveLength(1);
    expect((await y.session.auth(t.http.get('/v1/dealer/counter-offers')).expect(200)).body.data).toHaveLength(0);
    // Only the dealer it was sent to can answer.
    await y.session.auth(t.http.post(`/v1/dealer/counter-offers/${auc.id}/accept`)).expect(404);
  });

  it('declined → next dealer → accepted below the reserve → a second person approves → awarded at the negotiated price with its premium', async () => {
    const auc = await stockAuction(L(4));
    await bid(y, auc.id, L(3.2)).expect(201);
    await bid(x, auc.id, L(3.5)).expect(201);
    await closeNow(auc.id);
    let n = await neg(ops, auc.id);
    n = (await ops.auth(t.http.post(`/v1/ops/negotiations/${auc.id}/counter`)).send({ version: n.version, rank: 1, amount_paise: L(3.8) }).expect(200)).body.data;
    await x.session.auth(t.http.post(`/v1/dealer/counter-offers/${auc.id}/decline`)).expect(200);
    n = await neg(ops, auc.id);
    expect(n.status).toBe('open');
    n = (await ops.auth(t.http.post(`/v1/ops/negotiations/${auc.id}/counter`)).send({ version: n.version, rank: 2, amount_paise: L(3.6) }).expect(200)).body.data;
    await y.session.auth(t.http.post(`/v1/dealer/counter-offers/${auc.id}/accept`)).expect(200);
    n = await neg(ops, auc.id);
    expect(n.status).toBe('pending_approval');
    expect(await status(auc.id)).toBe('negotiation');

    // Four eyes: the person who sent the counter cannot approve the deal.
    await ops.auth(t.http.post(`/v1/ops/negotiations/${auc.id}/approve`)).send({ version: n.version }).expect(403);
    await admin.auth(t.http.post(`/v1/ops/negotiations/${auc.id}/approve`)).send({ version: n.version }).expect(200);
    expect(await status(auc.id)).toBe('awarded');
    const [r] = await migratorQuery<{ amount_paise: number; below_reserve: boolean; via_negotiation: boolean; buyer_premium_paise: number; dealer: string }>(
      `select r.amount_paise::bigint as amount_paise, r.below_reserve, r.via_negotiation, r.buyer_premium_paise::bigint as buyer_premium_paise, o.trade_name as dealer from auction.auction_results r join identity.organisations o on o.id = r.dealer_org_id where r.auction_id = $1`,
      [auc.id],
    );
    expect(r).toMatchObject({ below_reserve: true, via_negotiation: true, dealer: 'Yash Deals' });
    expect(Number(r!.amount_paise)).toBe(L(3.6));
    expect(Number(r!.buyer_premium_paise)).toBe(800000); // ≤ ₹6 L slab, from the negotiated price
    // The dealer's bid is untouched history; the full log is there, in order.
    const [bidRow] = await migratorQuery<{ amount_paise: number }>(`select amount_paise::bigint as amount_paise from auction.bids where auction_id = $1 and dealer_org_id = $2`, [auc.id, y.orgId]);
    expect(Number(bidRow!.amount_paise)).toBe(L(3.2));
    const log = (await neg(ops, auc.id)).events.map((e: { event: string }) => e.event);
    expect(log).toEqual(['negotiation_started', 'counter_sent', 'counter_declined', 'counter_sent', 'counter_accepted', 'approved']);
    // A stock car awarded by negotiation shows to the dealer like any award.
    const won = (await y.session.auth(t.http.get(`/v1/dealer/auctions/${auc.id}`)).expect(200)).body.data;
    expect(won.award).toMatchObject({ amount_paise: L(3.6) });
  });

  it('a counter at the reserve needs no approval; staff can also propose accepting a bid (our own stock) for a second person to approve', async () => {
    const a1 = await stockAuction(L(4));
    await bid(x, a1.id, L(3.5)).expect(201);
    await closeNow(a1.id);
    let n = await neg(ops, a1.id);
    await ops.auth(t.http.post(`/v1/ops/negotiations/${a1.id}/counter`)).send({ version: n.version, rank: 1, amount_paise: L(4) }).expect(200);
    await x.session.auth(t.http.post(`/v1/dealer/counter-offers/${a1.id}/accept`)).expect(200);
    expect(await status(a1.id)).toBe('awarded'); // at the reserve: straight to award
    expect((await neg(ops, a1.id)).status).toBe('agreed');

    const a2 = await stockAuction(L(4));
    await bid(y, a2.id, L(3.4)).expect(201);
    await closeNow(a2.id);
    n = await neg(ops, a2.id);
    await ops.auth(t.http.post(`/v1/ops/negotiations/${a2.id}/ask-seller`)).send({ version: n.version, rank: 1 }).expect(422); // our own stock has no seller
    n = (await ops.auth(t.http.post(`/v1/ops/negotiations/${a2.id}/propose-accept`)).send({ version: n.version, rank: 1 }).expect(200)).body.data;
    expect(n.status).toBe('pending_approval');
    await ops.auth(t.http.post(`/v1/ops/negotiations/${a2.id}/approve`)).send({ version: n.version }).expect(403);
    // Rejecting returns it to the desk.
    n = (await admin.auth(t.http.post(`/v1/ops/negotiations/${a2.id}/reject-approval`)).send({ version: n.version, note: 'Hold out for more' }).expect(200)).body.data;
    expect(n.status).toBe('open');
    n = (await ops.auth(t.http.post(`/v1/ops/negotiations/${a2.id}/propose-accept`)).send({ version: n.version, rank: 1 }).expect(200)).body.data;
    await admin.auth(t.http.post(`/v1/ops/negotiations/${a2.id}/approve`)).send({ version: n.version }).expect(200);
    expect(await status(a2.id)).toBe('awarded');
  });

  it('counters lapse after 2 hours; a late answer is refused; the whole negotiation ends after 24 hours as no sale', async () => {
    const auc = await stockAuction(L(4));
    await bid(x, auc.id, L(3.5)).expect(201);
    await closeNow(auc.id);
    const n = await neg(ops, auc.id);
    await ops.auth(t.http.post(`/v1/ops/negotiations/${auc.id}/counter`)).send({ version: n.version, rank: 1, amount_paise: L(3.8) }).expect(200);
    await migratorQuery(`update auction.negotiations set offer_deadline = now() - interval '1 minute' where auction_id = $1`, [auc.id]);
    const late = await x.session.auth(t.http.post(`/v1/dealer/counter-offers/${auc.id}/accept`));
    expect(late.status).toBe(410);
    expect(late.body.error.code).toBe('OFFER_EXPIRED');
    expect((await neg(ops, auc.id)).status).toBe('open'); // the lapse was recorded
    expect((await neg(ops, auc.id)).events.map((e: { event: string }) => e.event)).toContain('counter_expired');

    // A counter that nobody answers lapses in the sweep too.
    const m = await neg(ops, auc.id);
    await ops.auth(t.http.post(`/v1/ops/negotiations/${auc.id}/counter`)).send({ version: m.version, rank: 1, amount_paise: L(3.7) }).expect(200);
    await migratorQuery(`update auction.negotiations set offer_deadline = now() - interval '1 minute' where auction_id = $1`, [auc.id]);
    expect((await t.app.get(NegotiationService).sweep()).countersExpired).toBeGreaterThanOrEqual(1);
    expect((await neg(ops, auc.id)).status).toBe('open');

    await migratorQuery(`update auction.negotiations set deadline = now() - interval '1 minute' where auction_id = $1`, [auc.id]);
    expect((await t.app.get(NegotiationService).sweep()).failed).toBeGreaterThanOrEqual(1);
    expect(await status(auc.id)).toBe('no_sale');
    expect((await neg(ops, auc.id)).status).toBe('failed');
    expect((await migratorQuery<{ released_at: Date | null }>(`select released_at from vehicle.vehicle_channel_locks where holder_id = $1`, [auc.id]))[0]!.released_at).not.toBeNull();
  });

  it('the seller’s car: asked to accept a below-reserve bid with an OTP, then a second staff member approves; a decline returns to the desk', async () => {
    const { auction, ec } = await caseAuction(L(4));
    await bid(x, auction.id, L(3.5)).expect(201);
    await closeNow(auction.id);
    expect(await status(auction.id)).toBe('negotiation');
    const sv = (await ec.seller.auth(t.http.get(`/v1/me/auctions/${auction.id}`)).expect(200)).body.data;
    expect(sv).toMatchObject({ negotiating: true, message: 'We are negotiating a better price for you.' });
    expect(JSON.stringify(sv)).not.toContain('Xeno');
    await ec.seller.auth(t.http.post(`/v1/me/auctions/${auction.id}/accept-code`)).expect(409); // not asked yet

    let n = await neg(ops, auction.id);
    n = (await ops.auth(t.http.post(`/v1/ops/negotiations/${auction.id}/ask-seller`)).send({ version: n.version, rank: 1 }).expect(200)).body.data;
    expect(n.status).toBe('seller_asked');
    expect(await status(auction.id)).toBe('awaiting_seller');
    // First the seller declines: back to the desk, not the end.
    await ec.seller.auth(t.http.post(`/v1/me/auctions/${auction.id}/reject`)).expect(200);
    expect(await status(auction.id)).toBe('negotiation');
    n = await neg(ops, auction.id);
    expect(n.status).toBe('open');

    n = (await ops.auth(t.http.post(`/v1/ops/negotiations/${auction.id}/ask-seller`)).send({ version: n.version, rank: 1 }).expect(200)).body.data;
    const [u] = await migratorQuery<{ phone_e164: string }>(`select phone_e164 from identity.users where id = $1`, [ec.seller.userId]);
    await passOtpCooldown(u!.phone_e164.slice(3));
    const code = await ec.seller.auth(t.http.post(`/v1/me/auctions/${auction.id}/accept-code`)).expect(200);
    await ec.seller.auth(t.http.post(`/v1/me/auctions/${auction.id}/accept`)).send({ challenge_id: code.body.data.challenge_id, code: code.body.data.dev_code }).expect(200);
    // Below the reserve, so it is not a sale yet.
    expect(await status(auction.id)).toBe('negotiation');
    n = await neg(ops, auction.id);
    expect(n.status).toBe('pending_approval');
    await ops.auth(t.http.post(`/v1/ops/negotiations/${auction.id}/approve`)).send({ version: n.version }).expect(403);
    await admin.auth(t.http.post(`/v1/ops/negotiations/${auction.id}/approve`)).send({ version: n.version }).expect(200);
    expect(await status(auction.id)).toBe('awarded');
    expect((await ec.seller.auth(t.http.get(`/v1/me/auctions/${auction.id}`)).expect(200)).body.data.result).toMatchObject({ amount_paise: L(3.5), status: 'awarded' });
  });

  it('a bid at or above the reserve still goes straight to the seller (no negotiation)', async () => {
    const auc = await stockAuction(L(3.5));
    await bid(x, auc.id, L(3.5)).expect(201);
    await closeNow(auc.id);
    expect(await status(auc.id)).toBe('awaiting_seller');
    await ops.auth(t.http.get(`/v1/ops/negotiations/${auc.id}`)).expect(404);
  });
});
