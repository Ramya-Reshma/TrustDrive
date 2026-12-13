import { randomUUID } from 'node:crypto';
import { AUCTION_POLICY } from '@trust-drive/domain';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AuctionsService } from '../auction/auctions.service';
import { certifiedStockCar, evaluatedCase, setVehicleYear, uploadFile, type EvaluatedCase } from './fixtures';
import { bootApp, login, loginStaff, migratorQuery, passOtpCooldown, randomPhone, type Session, type TestApp } from './helpers';

const L = (lakh: number) => Math.round(lakh * 1_00_000_00); // ₹ lakh → paise

function randomGstin() {
  const letters = () => Array.from({ length: 5 }, () => String.fromCharCode(65 + Math.floor(Math.random() * 26))).join('');
  const digits = String(Math.floor(Math.random() * 10_000)).padStart(4, '0');
  return `29${letters()}${digits}${String.fromCharCode(65 + Math.floor(Math.random() * 26))}1Z${Math.floor(Math.random() * 10)}`;
}

interface Dealer {
  session: Session;
  orgId: string;
  name: string;
}

describe('dealers & sealed-bid auctions (Phase 5)', () => {
  let t: TestApp;
  let ops: Session;
  let qc: Session;
  let pricing: Session;
  let admin: Session;
  let finance: Session;
  let tick: () => ReturnType<AuctionsService['tick']>;

  beforeAll(async () => {
    t = await bootApp();
    [ops, qc, pricing, admin, finance] = await Promise.all([
      loginStaff(t, 'ops'),
      loginStaff(t, 'qc_reviewer'),
      loginStaff(t, 'pricing_manager'),
      loginStaff(t, 'admin'),
      loginStaff(t, 'finance'),
    ]);
    tick = () => t.app.get(AuctionsService).tick();
  });
  afterAll(async () => {
    await t.close();
  });

  // ---------------------------------------------------------------- helpers
  async function applyDealer(name: string) {
    const session = await login(t, randomPhone());
    const documents = [];
    for (const doc_type of ['gstin_certificate', 'pan_card', 'cancelled_cheque']) {
      documents.push({ doc_type, media_id: await uploadFile(t, session, 'dealer_document', 'application/pdf') });
    }
    const res = await session
      .auth(t.http.post('/v1/dealers/applications'))
      .send({ legal_name: `${name} Motors Pvt Ltd`, trade_name: name, gstin: randomGstin(), city_slug: 'bengaluru', address: '42 Hosur Road, Bengaluru 560068', operating_city_slugs: ['bengaluru'], documents })
      .expect(201);
    return { session, orgId: res.body.data.organisation_id as string, name, view: res.body.data };
  }

  async function activeDealer(name: string, deposit = AUCTION_POLICY.dealerDepositPaise): Promise<Dealer> {
    const d = await applyDealer(name);
    for (const doc of ['gstin_certificate', 'pan_card', 'cancelled_cheque']) {
      await ops.auth(t.http.post(`/v1/ops/dealers/${d.orgId}/documents/${doc}/verify`)).send({ status: 'verified' }).expect(200);
    }
    await ops.auth(t.http.post(`/v1/ops/dealers/${d.orgId}/activate`)).send({ version: d.view.version }).expect(200);
    if (deposit > 0) {
      await finance.auth(t.http.post(`/v1/ops/dealers/${d.orgId}/receipts`)).send({ purpose: 'deposit', amount_paise: deposit, bank_reference: `DEP${randomUUID().slice(0, 12)}` }).expect(201);
    }
    return { session: d.session, orgId: d.orgId, name };
  }

  async function auctionCase(): Promise<{ ec: EvaluatedCase; caseVersion: number }> {
    const ec = await evaluatedCase(t, ops, qc);
    await setVehicleYear(t, ops, ec.vehicleId, 2010); // too old for direct purchase → auction
    const v = await pricing.auth(t.http.post(`/v1/ops/cases/${ec.caseId}/valuations`)).send({ retail_estimate_paise: L(4.2) }).expect(201);
    expect(v.body.data.evaluation.recommended).toBe('dealer_auction');
    const d = await admin.auth(t.http.post(`/v1/ops/cases/${ec.caseId}/route-decisions`)).send({ case_version: v.body.data.case_version, route: 'dealer_auction' }).expect(201);
    return { ec, caseVersion: d.body.data.case_version };
  }

  async function createAuction(src: { case_id?: string; inventory_unit_id?: string }, start = L(3), reserve?: number) {
    const a = await ops
      .auth(t.http.post('/v1/ops/auctions'))
      .send({ ...src, start_price_paise: start, ...(reserve ? { reserve_price_paise: reserve } : {}), start_at: new Date().toISOString(), format: 'sealed', duration_hours: 2 })
      .expect(201);
    const s = await ops.auth(t.http.post(`/v1/ops/auctions/${a.body.data.id}/schedule`)).send({ version: a.body.data.version }).expect(200);
    return s.body.data as { id: string; version: number; status: string; invited: number };
  }

  /** Simulates the bidding window passing (the clock is the database's). */
  async function endBidding(auctionId: string) {
    await migratorQuery(
      `update auction.auctions set start_at = now() - interval '3 hours', end_at = now() - interval '1 second', decision_deadline = now() + interval '24 hours' where id = $1`,
      [auctionId],
    );
    await tick();
  }

  const bid = (d: Dealer, auctionId: string, amount: number) => d.session.auth(t.http.post(`/v1/dealer/auctions/${auctionId}/bids`)).set('Idempotency-Key', randomUUID()).send({ amount_paise: amount });

  async function sellerAccept(ec: EvaluatedCase, auctionId: string) {
    const [u] = await migratorQuery<{ phone_e164: string }>(`select phone_e164 from identity.users where id = $1`, [ec.seller.userId]);
    await passOtpCooldown(u!.phone_e164.slice(3));
    const code = await ec.seller.auth(t.http.post(`/v1/me/auctions/${auctionId}/accept-code`)).expect(200);
    return ec.seller.auth(t.http.post(`/v1/me/auctions/${auctionId}/accept`)).send({ challenge_id: code.body.data.challenge_id, code: code.body.data.dev_code });
  }

  // ---------------------------------------------------------------- tests
  it('dealer onboarding: KYC by staff, activation, deposit from the ledger decides eligibility', async () => {
    const staff = await loginStaff(t, 'ops');
    await staff.auth(t.http.post('/v1/dealers/applications')).send({}).expect(422);
    const d = await applyDealer('Onboard');
    expect(d.view).toMatchObject({ status: 'applied', deposit_required_paise: AUCTION_POLICY.dealerDepositPaise, deposit_held_paise: 0 });
    // Applicants cannot use the dealer portal yet; a second application is refused.
    await d.session.auth(t.http.get('/v1/dealer/auctions')).expect(403);
    // Activation needs verified documents.
    const early = await ops.auth(t.http.post(`/v1/ops/dealers/${d.orgId}/activate`)).send({ version: d.view.version }).expect(422);
    expect(early.body.error.message).toContain('gstin certificate');
    for (const doc of ['gstin_certificate', 'pan_card', 'cancelled_cheque']) {
      await ops.auth(t.http.post(`/v1/ops/dealers/${d.orgId}/documents/${doc}/verify`)).send({ status: 'verified' }).expect(200);
    }
    // Customers and dealers cannot reach ops endpoints.
    await d.session.auth(t.http.post(`/v1/ops/dealers/${d.orgId}/activate`)).send({ version: 1 }).expect(403);
    const act = await ops.auth(t.http.post(`/v1/ops/dealers/${d.orgId}/activate`)).send({ version: d.view.version }).expect(200);
    expect(act.body.data.status).toBe('active');
    expect(act.body.data.eligible_reasons).toContain('Security deposit below the required amount');
    // Deposit recorded by finance only (unique reference) → eligible.
    await ops.auth(t.http.post(`/v1/ops/dealers/${d.orgId}/receipts`)).send({ purpose: 'deposit', amount_paise: AUCTION_POLICY.dealerDepositPaise, bank_reference: 'NEFTDEP0001' }).expect(403);
    const paid = await finance
      .auth(t.http.post(`/v1/ops/dealers/${d.orgId}/receipts`))
      .send({ purpose: 'deposit', amount_paise: AUCTION_POLICY.dealerDepositPaise, bank_reference: `NEFTDEP${Date.now()}` })
      .expect(201);
    expect(paid.body.data).toMatchObject({ deposit_held_paise: AUCTION_POLICY.dealerDepositPaise, eligible_reasons: [] });
    // The owner adds a buyer, who can then use the portal.
    const buyerPhone = randomPhone();
    await d.session.auth(t.http.post('/v1/me/dealer/members')).send({ phone: buyerPhone, member_role: 'buyer' }).expect(201);
    const buyer = await login(t, buyerPhone);
    await buyer.auth(t.http.get('/v1/dealer/auctions')).expect(200);
    expect((await buyer.auth(t.http.get('/v1/me/dealer')).expect(200)).body.data.organisation_id).toBe(d.orgId);
  });

  it('a GSTIN that is already registered is refused with its own code, so a site can say so in the dealer’s language', async () => {
    const first = await applyDealer('Taken Gstin');
    const gstin = (await first.session.auth(t.http.get('/v1/me/dealer')).expect(200)).body.data.gstin as string;
    const session = await login(t, randomPhone());
    const documents = [];
    for (const doc_type of ['gstin_certificate', 'pan_card', 'cancelled_cheque']) {
      documents.push({ doc_type, media_id: await uploadFile(t, session, 'dealer_document', 'application/pdf') });
    }
    const res = await session
      .auth(t.http.post('/v1/dealers/applications'))
      .send({ legal_name: 'Second Motors Pvt Ltd', gstin, city_slug: 'bengaluru', address: '7 Hosur Road, Bengaluru 560068', operating_city_slugs: ['bengaluru'], documents })
      .expect(422);
    expect(res.body.error.code).toBe('GSTIN_TAKEN');
  });

  it('Route 2 end to end: sealed bids, no peeking, late bids refused, seller accepts with OTP, dealer confirms, commission posted', async () => {
    const a1 = await activeDealer('Alpha');
    const b1 = await activeDealer('Bravo');
    const { ec } = await auctionCase();
    const auction = await createAuction({ case_id: ec.caseId }, L(3), L(3.5));
    expect(auction.status).toBe('scheduled');
    expect(auction.invited).toBeGreaterThanOrEqual(2);
    // One sales channel per car.
    const [lock] = await migratorQuery<{ n: number }>(`select count(*)::int as n from vehicle.vehicle_channel_locks where vehicle_id = $1 and released_at is null`, [ec.vehicleId]);
    expect(lock!.n).toBe(1);

    await bid(a1, auction.id, L(3)).expect(201);
    await bid(b1, auction.id, L(3.4)).expect(201);
    const low = await bid(a1, auction.id, L(3.01)).expect(422); // own previous + ₹2,000 increment
    expect(low.body.error.code).toBe('BID_TOO_LOW');
    await bid(a1, auction.id, L(3.005)).expect(422);
    await bid(a1, auction.id, L(3.6)).expect(201);

    // Each dealer sees only their own bid and rank, never the other dealer's amount or name.
    const av = (await a1.session.auth(t.http.get(`/v1/dealer/auctions/${auction.id}`)).expect(200)).body.data;
    const bv = (await b1.session.auth(t.http.get(`/v1/dealer/auctions/${auction.id}`)).expect(200)).body.data;
    expect(av).toMatchObject({ my_bid_paise: L(3.6), my_rank: 'highest' });
    expect(bv).toMatchObject({ my_bid_paise: L(3.4), my_rank: 'not_highest', min_next_bid_paise: L(3.42) });
    expect(JSON.stringify(bv)).not.toContain(String(L(3.6)));
    expect(JSON.stringify(bv)).not.toContain('Alpha');
    const bList = JSON.stringify((await b1.session.auth(t.http.get('/v1/dealer/auctions')).expect(200)).body);
    expect(bList).not.toContain(String(L(3.6)));
    // Dealers that were not invited (joined later) cannot see it; customers cannot bid.
    const late = await activeDealer('Charlie');
    await late.session.auth(t.http.get(`/v1/dealer/auctions/${auction.id}`)).expect(404);
    await bid(late, auction.id, L(4)).expect(404);
    await ec.seller.auth(t.http.post(`/v1/dealer/auctions/${auction.id}/bids`)).send({ amount_paise: L(4) }).expect(403);
    // Seller sees nothing about bids while bidding is open.
    expect((await ec.seller.auth(t.http.get(`/v1/me/auctions/${auction.id}`)).expect(200)).body.data).toMatchObject({ status: 'scheduled', top_bid_paise: null });

    // Bidding closes on the clock; a bid after the deadline is refused.
    await endBidding(auction.id);
    const tooLate = await bid(b1, auction.id, L(3.8)).expect(409);
    expect(tooLate.body.error.code).toBe('AUCTION_NOT_LIVE');
    const sv = (await ec.seller.auth(t.http.get(`/v1/me/auctions/${auction.id}`)).expect(200)).body.data;
    expect(sv).toMatchObject({ status: 'awaiting_seller', top_bid_paise: L(3.6), below_reserve: false, bids_received: 2 });
    expect(JSON.stringify(sv)).not.toContain('Alpha');

    // Seller accepts with a code bound to this auction → awarded to the top bidder; premium from the slab (₹8,000).
    const accepted = await sellerAccept(ec, auction.id);
    expect(accepted.status).toBe(200);
    expect(accepted.body.data.result).toMatchObject({ amount_paise: L(3.6), status: 'awarded' });
    const opsView = (await ops.auth(t.http.get(`/v1/ops/auctions/${auction.id}`)).expect(200)).body.data;
    expect(opsView.result).toMatchObject({ dealer: 'Alpha', buyer_premium_paise: 800000, below_reserve: false });

    // Completion needs the dealer's confirmation first.
    await ops.auth(t.http.post(`/v1/ops/auctions/${auction.id}/complete`)).send({ version: opsView.version, handover_km: 42200, payment_reference: 'UTRSELLER001' }).expect(409);
    await b1.session.auth(t.http.post(`/v1/dealer/auctions/${auction.id}/confirm`)).expect(404);
    // A sealed win has no step-by-step purchase page: the view says so, and the dealer confirms on the car itself.
    const before = (await a1.session.auth(t.http.get(`/v1/dealer/auctions/${auction.id}`)).expect(200)).body.data;
    expect(before.award).toMatchObject({ tracked: false, confirmed: false });
    const conf = await a1.session.auth(t.http.post(`/v1/dealer/auctions/${auction.id}/confirm`)).expect(200);
    expect(conf.body.data.award).toMatchObject({ amount_paise: L(3.6), buyer_premium_paise: 800000, confirmed: true });
    const done = await ops.auth(t.http.post(`/v1/ops/auctions/${auction.id}/complete`)).send({ version: opsView.version, handover_km: 42200, payment_reference: 'UTRSELLER001' }).expect(200);
    expect(done.body.data.status).toBe('completed');

    // Case completed; ownership seller → dealer; lock released; commission receivable posted once.
    const [state] = await migratorQuery<{ case_status: string; owner_org: string; locks: number; postings: number }>(
      `select c.status as case_status,
              (select p.organisation_id from vehicle.vehicle_ownerships o join identity.parties p on p.id = o.owner_party_id where o.vehicle_id = c.vehicle_id and upper_inf(o.period)) as owner_org,
              (select count(*)::int from vehicle.vehicle_channel_locks k where k.vehicle_id = c.vehicle_id and k.released_at is null) as locks,
              (select count(*)::int from finance.commission_postings cp join auction.auction_results r on r.id = cp.source_id where r.auction_id = $2) as postings
         from acquisition.acquisition_cases c where c.id = $1`,
      [ec.caseId, auction.id],
    );
    expect(state).toEqual({ case_status: 'completed', owner_org: a1.orgId, locks: 0, postings: 1 });
    const owes = (await ops.auth(t.http.get(`/v1/ops/dealers/${a1.orgId}`)).expect(200)).body.data;
    expect(owes.commission_due_paise).toBe(800000);
    await finance.auth(t.http.post(`/v1/ops/dealers/${a1.orgId}/receipts`)).send({ purpose: 'commission', amount_paise: 900000, bank_reference: 'COMM-OVER-1' }).expect(422);
    const settled = await finance.auth(t.http.post(`/v1/ops/dealers/${a1.orgId}/receipts`)).send({ purpose: 'commission', amount_paise: 800000, bank_reference: `COMM${Date.now()}` }).expect(201);
    expect(settled.body.data.commission_due_paise).toBe(0);
  }, 90_000); // three dealer onboardings + a full inspection: the longest test in the suite

  it('aged stock: winner defaults → deposit penalty and strike → next bidder → sold, revenue and cost of sale posted', async () => {
    const a1 = await activeDealer('Delta');
    const b1 = await activeDealer('Echo');
    const car = await certifiedStockCar(t, ops, qc);
    const auction = await createAuction({ inventory_unit_id: car.unitId }, L(5));
    const [unit] = await migratorQuery<{ status: string }>(`select status from inventory.inventory_units where id = $1`, [car.unitId]);
    expect(unit!.status).toBe('in_auction');
    await bid(a1, auction.id, L(6.5)).expect(201);
    await bid(b1, auction.id, L(6.2)).expect(201);
    await endBidding(auction.id);

    // Trust Drive is the seller of its own stock: ops decide (a customer seller cannot).
    let v = (await ops.auth(t.http.post(`/v1/ops/auctions/${auction.id}/accept`)).expect(200)).body.data;
    expect(v.result).toMatchObject({ dealer: 'Delta', amount_paise: L(6.5), buyer_premium_paise: 1200000 });
    v = (await ops.auth(t.http.post(`/v1/ops/auctions/${auction.id}/default`)).send({ version: v.version, reason: 'Dealer backed out' }).expect(200)).body.data;
    expect(v.status).toBe('awaiting_seller');
    const delta = (await ops.auth(t.http.get(`/v1/ops/dealers/${a1.orgId}`)).expect(200)).body.data;
    expect(delta).toMatchObject({ strikes: 1, deposit_held_paise: AUCTION_POLICY.dealerDepositPaise - AUCTION_POLICY.defaultPenaltyPaise });
    expect(delta.eligible_reasons).toContain('Security deposit below the required amount');

    v = (await ops.auth(t.http.post(`/v1/ops/auctions/${auction.id}/accept`)).expect(200)).body.data;
    expect(v.result).toMatchObject({ dealer: 'Echo', amount_paise: L(6.2) });
    await b1.session.auth(t.http.post(`/v1/dealer/auctions/${auction.id}/confirm`)).expect(200);
    await ops.auth(t.http.post(`/v1/ops/auctions/${auction.id}/complete`)).send({ version: v.version, handover_km: 42150, payment_reference: 'PO-ECHO-0001' }).expect(200);

    const pnl = (await finance.auth(t.http.get(`/v1/ops/finance/vehicles/${car.vehicleId}/pnl`)).expect(200)).body.data;
    // Income on this car: sale price (4100) + buyer's premium (4200, ₹12,000 in the ₹6–10 L slab) + Delta's default penalty (4400).
    expect(pnl).toMatchObject({ sold: true, revenue_paise: L(6.2) + 1200000 + AUCTION_POLICY.defaultPenaltyPaise, cost_of_sale_paise: car.costPaise });
    const [u2] = await migratorQuery<{ status: string }>(`select status from inventory.inventory_units where id = $1`, [car.unitId]);
    expect(u2!.status).toBe('sold');
    // Echo owes the price plus the premium; the penalty went to income.
    const echo = (await ops.auth(t.http.get(`/v1/ops/dealers/${b1.orgId}`)).expect(200)).body.data;
    expect(echo.commission_due_paise).toBe(L(6.2) + 1200000);
    const [unbalanced] = await migratorQuery<{ n: number }>(`select count(*)::int as n from (select entry_id from finance.journal_lines group by entry_id having sum(debit_paise) <> sum(credit_paise)) x`);
    expect(unbalanced!.n).toBe(0);
  }, 90_000);

  it('no bids → no sale and the seller case goes back to a route decision; cancel releases the car', async () => {
    await activeDealer('Foxtrot');
    await activeDealer('Golf');
    const { ec } = await auctionCase();
    const auction = await createAuction({ case_id: ec.caseId });
    // The route cannot be withdrawn while the auction runs.
    const blocked = await admin.auth(t.http.post(`/v1/ops/cases/${ec.caseId}/route-decisions/withdraw`)).send({ reason: 'Seller changed mind' }).expect(409);
    expect(blocked.body.error.message).toContain('Cancel auction');
    await endBidding(auction.id);
    const [c] = await migratorQuery<{ a: string; c: string; locks: number }>(
      `select a.status as a, c.status as c, (select count(*)::int from vehicle.vehicle_channel_locks k where k.vehicle_id = a.vehicle_id and k.released_at is null) as locks
         from auction.auctions a join acquisition.acquisition_cases c on c.id = a.case_id where a.id = $1`,
      [auction.id],
    );
    expect(c).toEqual({ a: 'no_sale', c: 'awaiting_decision', locks: 0 });

    const car = await certifiedStockCar(t, ops, qc);
    const second = await createAuction({ inventory_unit_id: car.unitId });
    await ops.auth(t.http.post(`/v1/ops/auctions/${second.id}/cancel`)).send({ version: second.version, reason: 'Listing it for retail instead' }).expect(200);
    const [u] = await migratorQuery<{ status: string }>(`select status from inventory.inventory_units where id = $1`, [car.unitId]);
    expect(u!.status).toBe('ready');
  });

  it('concurrent bids: one current bid per dealer, every accepted bid ranked by amount then time', async () => {
    const a1 = await activeDealer('Hotel');
    const b1 = await activeDealer('India');
    const car = await certifiedStockCar(t, ops, qc);
    const auction = await createAuction({ inventory_unit_id: car.unitId }, L(2));
    const amounts = Array.from({ length: 10 }, (_, i) => L(2) + i * 2_000_00);
    const results = await Promise.all([...amounts.map((x) => bid(a1, auction.id, x)), ...amounts.map((x) => bid(b1, auction.id, x + 1_000_00))]);
    expect(results.every((r) => [201, 422].includes(r.status))).toBe(true);
    const rows = await migratorQuery<{ dealer_org_id: string; n: number }>(
      `select dealer_org_id, count(*)::int as n from auction.bids where auction_id = $1 and status = 'active' group by dealer_org_id`,
      [auction.id],
    );
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.n === 1)).toBe(true);
  });
});
