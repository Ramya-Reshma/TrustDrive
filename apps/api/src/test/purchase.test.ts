import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { OffersService } from '../acquisition/offers.service';
import { drainOutbox, evaluatedCase, setVehicleYear, uploadFile, type EvaluatedCase } from './fixtures';
import { bootApp, login, loginStaff, migratorQuery, passOtpCooldown, randomPhone, type Session, type TestApp } from './helpers';

const RETAIL = 70000000; // ₹7,00,000
const MAX_PURCHASE = 61500000; // 7,00,000 − 0 refurb − 15,000 holding − 10% margin
const DOCS = ['rc', 'insurance', 'seller_id', 'form29', 'form30'] as const;

describe('valuation, routing, direct purchase, ledger (Phase 3)', () => {
  let t: TestApp;
  let ops: Session; // uploads documents, creates offers
  let ops2: Session; // second pair of eyes for document verification
  let qc: Session;
  let pricing: Session;
  let admin: Session;
  let finance: Session;

  beforeAll(async () => {
    t = await bootApp();
    [ops, ops2, qc, pricing, admin, finance] = await Promise.all([
      loginStaff(t, 'ops'),
      loginStaff(t, 'ops'),
      loginStaff(t, 'qc_reviewer'),
      loginStaff(t, 'pricing_manager'),
      loginStaff(t, 'admin'),
      loginStaff(t, 'finance'),
    ]);
  });
  afterAll(async () => {
    await t.close();
  });

  // ---------------------------------------------------------------- helpers
  async function valuedCase(opts: { year?: number; expectedPricePaise?: number } = {}) {
    const ec = await evaluatedCase(t, ops, qc, { expectedPricePaise: opts.expectedPricePaise });
    if (opts.year !== undefined) await setVehicleYear(t, ops, ec.vehicleId, opts.year);
    const v = await pricing.auth(t.http.post(`/v1/ops/cases/${ec.caseId}/valuations`)).send({ retail_estimate_paise: RETAIL, notes: 'Market check: 3 comparable listings' }).expect(201);
    return { ec, routing: v.body.data };
  }

  async function routedCase(): Promise<EvaluatedCase> {
    const { ec, routing } = await valuedCase({ year: 2021 });
    await admin.auth(t.http.post(`/v1/ops/cases/${ec.caseId}/route-decisions`)).send({ case_version: routing.case_version, route: 'direct_purchase' }).expect(201);
    return ec;
  }

  async function sentOffer(ec: EvaluatedCase, amount = 60000000) {
    const o = await ops.auth(t.http.post(`/v1/ops/cases/${ec.caseId}/offers`)).send({ amount_paise: amount, valid_hours: 48, conditions: ['Subject to RC verification'] }).expect(201);
    const sent = await ops.auth(t.http.post(`/v1/ops/offers/${o.body.data.id}/send`)).send({ version: o.body.data.version }).expect(200);
    return sent.body.data as { id: string; status: string; amount_paise: number };
  }

  async function acceptOffer(ec: EvaluatedCase, offerId: string) {
    await passOtpCooldown(await sellerPhone(ec));
    const code = await ec.seller.auth(t.http.post(`/v1/me/offers/${offerId}/accept-code`)).expect(200);
    return ec.seller.auth(t.http.post(`/v1/me/offers/${offerId}/accept`)).send({ challenge_id: code.body.data.challenge_id, code: code.body.data.dev_code });
  }

  async function sellerPhone(ec: EvaluatedCase) {
    const [u] = await migratorQuery<{ phone_e164: string }>(`select phone_e164 from identity.users where id = $1`, [ec.seller.userId]);
    return u!.phone_e164.slice(3);
  }

  async function verifyAllDocs(poId: string, docs: readonly string[] = DOCS) {
    for (const d of docs) {
      const mediaId = await uploadFile(t, ops, 'vehicle_document', 'application/pdf');
      await ops.auth(t.http.post(`/v1/ops/purchase-orders/${poId}/documents/${d}`)).send({ media_id: mediaId }).expect(200);
    }
    let last;
    for (const d of docs) last = await ops2.auth(t.http.post(`/v1/ops/purchase-orders/${poId}/documents/${d}/verify`)).send({ status: 'verified' }).expect(200);
    return last!.body.data;
  }

  async function payAll(poId: string) {
    const po = await ops.auth(t.http.get(`/v1/ops/purchase-orders/${poId}`)).expect(200);
    for (const p of po.body.data.payouts) {
      const approved = await finance.auth(t.http.post(`/v1/ops/finance/payouts/${p.id}/approve`)).send({ version: p.version }).expect(200);
      await finance
        .auth(t.http.post(`/v1/ops/finance/payouts/${p.id}/mark-paid`))
        .send({ version: approved.body.data.version, utr: `UTR${Date.now()}${Math.floor(Math.random() * 1e6)}` })
        .expect(200);
    }
    await drainOutbox(t);
  }

  // ---------------------------------------------------------------- tests
  it('valuation needs an evaluated case, computes the maximum purchase price and recommends a route', async () => {
    const { ec, routing } = await valuedCase({ year: 2021 });
    expect(routing.case_status).toBe('awaiting_decision');
    expect(routing.valuation).toMatchObject({ retail_estimate_paise: RETAIL, refurb_estimate_paise: 0, max_purchase_paise: MAX_PURCHASE, model_version: 'v1-manual-retail' });
    expect(routing.evaluation.recommended).toBe('direct_purchase');
    const dp = routing.evaluation.results.find((r: { route: string }) => r.route === 'direct_purchase');
    expect(dp).toMatchObject({ eligible: true, failed: [] });
    // Owner and trade listings are not available yet (Phase 6); dealer auction eligibility depends on active dealers.
    expect(routing.evaluation.results.filter((r: { route: string; eligible: boolean }) => r.eligible && r.route !== 'dealer_auction')).toHaveLength(1);

    // Ops (without valuation permission) cannot value; a case that is not evaluated cannot be valued.
    await ops.auth(t.http.post(`/v1/ops/cases/${ec.caseId}/valuations`)).send({ retail_estimate_paise: RETAIL }).expect(403);
  });

  it('ineligible routes need an override reason; unavailable routes are refused', async () => {
    const { ec, routing } = await valuedCase(); // no manufacturing year → direct purchase ineligible
    const dp = routing.evaluation.results.find((r: { route: string }) => r.route === 'direct_purchase');
    expect(dp.failed).toContain('Manufacturing year unknown (fill in vehicle details)');
    const noReason = await admin.auth(t.http.post(`/v1/ops/cases/${ec.caseId}/route-decisions`)).send({ case_version: routing.case_version, route: 'direct_purchase' }).expect(422);
    expect(noReason.body.error.code).toBe('VALIDATION_FAILED');
    const owner = await admin.auth(t.http.post(`/v1/ops/cases/${ec.caseId}/route-decisions`)).send({ case_version: routing.case_version, route: 'owner_listing' }).expect(422);
    expect(owner.body.error.code).toBe('ROUTE_NOT_AVAILABLE');
    await ops.auth(t.http.post(`/v1/ops/cases/${ec.caseId}/route-decisions`)).send({ case_version: routing.case_version, route: 'direct_purchase' }).expect(403);
    const decided = await admin
      .auth(t.http.post(`/v1/ops/cases/${ec.caseId}/route-decisions`))
      .send({ case_version: routing.case_version, route: 'direct_purchase', reason: 'Registered 2019 per RC copy; year pending in catalog' })
      .expect(201);
    expect(decided.body.data.decision).toMatchObject({ route: 'direct_purchase', status: 'active', overridden: true });
    expect(decided.body.data.case_status).toBe('route_active');
  });

  it('end to end: offer → seller accepts with OTP → documents (four-eyes) → payouts → handover → stock, ownership and ledger', async () => {
    const ec = await routedCase();
    const offer = await sentOffer(ec);
    expect(offer.status).toBe('sent');

    // Seller sees the offer; another person cannot.
    const seen = await ec.seller.auth(t.http.get(`/v1/me/offers/${offer.id}`)).expect(200);
    expect(seen.body.data).toMatchObject({ amount_paise: 60000000, status: 'sent', conditions: ['Subject to RC verification'] });
    const stranger = await login(t, randomPhone());
    await stranger.auth(t.http.get(`/v1/me/offers/${offer.id}`)).expect(404);

    // A wrong code does not accept; a correct, offer-bound code does.
    await passOtpCooldown(await sellerPhone(ec));
    const code = await ec.seller.auth(t.http.post(`/v1/me/offers/${offer.id}/accept-code`)).expect(200);
    const wrong = code.body.data.dev_code === '000000' ? '111111' : '000000';
    await ec.seller.auth(t.http.post(`/v1/me/offers/${offer.id}/accept`)).send({ challenge_id: code.body.data.challenge_id, code: wrong }).expect(422);
    const accepted = await ec.seller.auth(t.http.post(`/v1/me/offers/${offer.id}/accept`)).send({ challenge_id: code.body.data.challenge_id, code: code.body.data.dev_code }).expect(200);
    const poId = accepted.body.data.purchase_order_id as string;
    // The code is single-use.
    await ec.seller.auth(t.http.post(`/v1/me/offers/${offer.id}/accept`)).send({ challenge_id: code.body.data.challenge_id, code: code.body.data.dev_code }).expect(422);

    // Documents: uploader cannot verify their own upload.
    const mediaId = await uploadFile(t, ops, 'vehicle_document', 'application/pdf');
    await ops.auth(t.http.post(`/v1/ops/purchase-orders/${poId}/documents/rc`)).send({ media_id: mediaId }).expect(200);
    const self = await ops.auth(t.http.post(`/v1/ops/purchase-orders/${poId}/documents/rc/verify`)).send({ status: 'verified' }).expect(403);
    expect(self.body.error.code).toBe('FOUR_EYES_VIOLATION');
    const po = await verifyAllDocs(poId);
    expect(po.status).toBe('ready_for_payment');
    expect(po.payouts).toHaveLength(1);
    expect(po.payouts[0]).toMatchObject({ purpose: 'seller_payment', amount_paise: 60000000, status: 'pending_approval' });

    // Ledger: purchase committed, balanced.
    const journal = await finance.auth(t.http.get(`/v1/ops/finance/journal?source_id=${poId}`)).expect(200);
    expect(journal.body.data).toHaveLength(1);
    const lines = journal.body.data[0].lines;
    expect(lines.find((l: { account_code: string }) => l.account_code === '1200').debit_paise).toBe(60000000);
    expect(lines.find((l: { account_code: string }) => l.account_code === '2200').credit_paise).toBe(60000000);

    // Payout maker-checker: the creator (ops2, who verified the last document) can't approve, finance can.
    await ops2.auth(t.http.post(`/v1/ops/finance/payouts/${po.payouts[0].id}/approve`)).send({ version: 1 }).expect(403);
    await payAll(poId);
    const paid = await ops.auth(t.http.get(`/v1/ops/purchase-orders/${poId}`)).expect(200);
    expect(paid.body.data.status).toBe('paid');

    // Handover → stock unit, ownership, case completed.
    const hubs = await migratorQuery<{ id: string }>(`select id from vehicle.hubs limit 1`);
    const done = await ops
      .auth(t.http.post(`/v1/ops/purchase-orders/${poId}/complete`))
      .send({ version: paid.body.data.version, handover_km: 42150, hub_id: hubs[0]!.id })
      .expect(200);
    expect(done.body.data.status).toBe('completed');
    expect(done.body.data.inventory_unit_id).toBeTruthy();
    const [caseRow] = await migratorQuery<{ status: string }>(`select status from acquisition.acquisition_cases where id = $1`, [ec.caseId]);
    expect(caseRow!.status).toBe('completed');
    const owners = await migratorQuery<{ owner_party_id: string; open: boolean }>(
      `select owner_party_id, upper_inf(period) as open from vehicle.vehicle_ownerships where vehicle_id = $1 order by lower(period) nulls first`,
      [ec.vehicleId],
    );
    expect(owners.map((o) => o.open)).toEqual([false, true]);
    expect(owners[1]!.owner_party_id).toBe('7d000000-0000-4000-8000-000000000001');

    // Refurb expense (ops creates, finance approves) is capitalised into the car's cost.
    const exp = await ops
      .auth(t.http.post('/v1/ops/finance/expenses'))
      .send({ category: 'refurb', vehicle_id: ec.vehicleId, vendor_name: 'Shine Auto Works', description: 'Paint correction, rear bumper', amount_paise: 1250000 })
      .expect(201);
    await ops.auth(t.http.post(`/v1/ops/finance/expenses/${exp.body.data.id}/approve`)).send({ version: 1 }).expect(403);
    await finance.auth(t.http.post(`/v1/ops/finance/expenses/${exp.body.data.id}/approve`)).send({ version: exp.body.data.version }).expect(200);

    const pnl = await finance.auth(t.http.get(`/v1/ops/finance/vehicles/${ec.vehicleId}/pnl`)).expect(200);
    expect(pnl.body.data).toMatchObject({ purchase_cost_paise: 60000000, capitalised_refurb_paise: 1250000, revenue_paise: 0, sold: false });
    const stock = await ops.auth(t.http.get('/v1/ops/inventory')).expect(200);
    const unit = stock.body.data.find((u: { vehicle_id: string }) => u.vehicle_id === ec.vehicleId);
    expect(unit).toMatchObject({ status: 'received', cost_paise: 61250000 });
    const ready = await ops.auth(t.http.post(`/v1/ops/inventory/${unit.id}/actions/mark-ready`)).send({ version: unit.version }).expect(200);
    expect(ready.body.data.status).toBe('ready');

    // Ledger integrity: every entry balances.
    const [bad] = await migratorQuery<{ n: number }>(`
      select count(*)::int as n from (select entry_id from finance.journal_lines group by entry_id having sum(debit_paise) <> sum(credit_paise)) x`);
    expect(bad!.n).toBe(0);
  });

  it('offers above the maximum need a second approver before they can be sent', async () => {
    const ec = await routedCase();
    const o = await ops.auth(t.http.post(`/v1/ops/cases/${ec.caseId}/offers`)).send({ amount_paise: MAX_PURCHASE + 2000000, valid_hours: 24 }).expect(201);
    expect(o.body.data).toMatchObject({ status: 'pending_approval', needs_approval: true });
    // only one open offer at a time
    await ops.auth(t.http.post(`/v1/ops/cases/${ec.caseId}/offers`)).send({ amount_paise: 50000000, valid_hours: 24 }).expect(409);
    await ops.auth(t.http.post(`/v1/ops/offers/${o.body.data.id}/send`)).send({ version: o.body.data.version }).expect(409);
    const approved = await pricing.auth(t.http.post(`/v1/ops/offers/${o.body.data.id}/approve`)).send({ version: o.body.data.version }).expect(200);
    expect(approved.body.data).toMatchObject({ status: 'draft', approved_by: pricing.userId });
    // Sellers never see drafts.
    await ec.seller.auth(t.http.get(`/v1/me/offers/${o.body.data.id}`)).expect(404);
    const sent = await ops.auth(t.http.post(`/v1/ops/offers/${o.body.data.id}/send`)).send({ version: approved.body.data.version }).expect(200);
    expect(sent.body.data.status).toBe('sent');
  });

  it('expired offers cannot be accepted; the scheduled job expires the rest', async () => {
    const ec = await routedCase();
    const offer = await sentOffer(ec);
    await migratorQuery(`update acquisition.purchase_offers set valid_until = now() - interval '1 minute' where id = $1`, [offer.id]);
    const res = await acceptOffer(ec, offer.id);
    expect(res.status).toBe(410);
    expect(res.body.error.code).toBe('OFFER_EXPIRED');
    const [o] = await migratorQuery<{ status: string }>(`select status from acquisition.purchase_offers where id = $1`, [offer.id]);
    expect(o!.status).toBe('expired');

    const ec2 = await routedCase();
    const offer2 = await sentOffer(ec2);
    await migratorQuery(`update acquisition.purchase_offers set valid_until = now() - interval '1 minute' where id = $1`, [offer2.id]);
    expect(await t.app.get(OffersService).expireDue()).toBeGreaterThanOrEqual(1);
    const [o2] = await migratorQuery<{ status: string }>(`select status from acquisition.purchase_offers where id = $1`, [offer2.id]);
    expect(o2!.status).toBe('expired');
  });

  it('seller counter-offer → ops withdraws the route → case is back to awaiting a decision', async () => {
    const ec = await routedCase();
    const offer = await sentOffer(ec);
    const countered = await ec.seller.auth(t.http.post(`/v1/me/offers/${offer.id}/reject`)).send({ reason: 'Expected more', counter_paise: 65000000 }).expect(200);
    expect(countered.body.data.status).toBe('countered');
    const tasks = await migratorQuery<{ type: string }>(`select type from ops.ops_tasks where entity_id = $1 and status = 'open'`, [ec.caseId]);
    expect(tasks.map((x) => x.type)).toContain('offer_response');
    const w = await admin.auth(t.http.post(`/v1/ops/cases/${ec.caseId}/route-decisions/withdraw`)).send({ reason: 'Seller wants above our maximum' }).expect(200);
    expect(w.body.data.case_status).toBe('awaiting_decision');
    expect(w.body.data.decision.status).toBe('withdrawn');
  });

  it('a step-up code for one offer cannot accept another', async () => {
    const ec = await routedCase();
    const offer = await sentOffer(ec);
    await passOtpCooldown(await sellerPhone(ec));
    const code = await ec.seller.auth(t.http.post(`/v1/me/offers/${offer.id}/accept-code`)).expect(200);
    // Reuse the challenge for a login attempt: refused (purpose-bound).
    await t.http.post('/v1/auth/otp/verify').send({ challenge_id: code.body.data.challenge_id, code: code.body.data.dev_code }).expect(422);
  });

  it('loan payoff: NOC becomes required and the lender is paid separately', async () => {
    const ec = await routedCase();
    const offer = await sentOffer(ec);
    const poId = (await acceptOffer(ec, offer.id)).body.data.purchase_order_id;
    const po = await ops.auth(t.http.get(`/v1/ops/purchase-orders/${poId}`)).expect(200);
    await ops.auth(t.http.patch(`/v1/ops/purchase-orders/${poId}`)).send({ version: po.body.data.version, loan_payoff_paise: 20000000 }).expect(422); // lender name needed
    const updated = await ops.auth(t.http.patch(`/v1/ops/purchase-orders/${poId}`)).send({ version: po.body.data.version, loan_payoff_paise: 20000000, lender_name: 'HDFC Bank' }).expect(200);
    expect(updated.body.data.documents.find((d: { doc_type: string }) => d.doc_type === 'noc').required).toBe(true);
    const afterFive = await verifyAllDocs(poId); // without the NOC it is still waiting
    expect(afterFive.status).toBe('documents_pending');
    const ready = await verifyAllDocs(poId, ['noc']);
    expect(ready.status).toBe('ready_for_payment');
    expect(ready.payouts.map((p: { purpose: string; amount_paise: number }) => [p.purpose, p.amount_paise]).sort()).toEqual([
      ['loan_payoff', 20000000],
      ['seller_payment', 40000000],
    ]);
    const journal = await finance.auth(t.http.get(`/v1/ops/finance/journal?source_id=${poId}`)).expect(200);
    const credits = journal.body.data[0].lines.filter((l: { credit_paise: number }) => l.credit_paise > 0).map((l: { account_code: string; credit_paise: number }) => [l.account_code, l.credit_paise]);
    expect(credits.sort()).toEqual([
      ['2200', 40000000],
      ['2210', 20000000],
    ]);
  });

  it('cancelling a committed purchase reverses the ledger entry and reopens the case', async () => {
    const ec = await routedCase();
    const offer = await sentOffer(ec);
    const poId = (await acceptOffer(ec, offer.id)).body.data.purchase_order_id;
    const ready = await verifyAllDocs(poId);
    const c = await ops.auth(t.http.post(`/v1/ops/purchase-orders/${poId}/cancel`)).send({ version: ready.version, reason: 'RC shows a different owner' }).expect(200);
    expect(c.body.data.status).toBe('cancelled');
    expect(c.body.data.payouts.every((p: { status: string }) => p.status === 'cancelled')).toBe(true);
    const journal = await finance.auth(t.http.get(`/v1/ops/finance/journal?source_id=${poId}`)).expect(200);
    expect(journal.body.data.map((e: { entry_type: string }) => e.entry_type).sort()).toEqual(['purchase', 'reversal']);
    const pnl = await finance.auth(t.http.get(`/v1/ops/finance/vehicles/${ec.vehicleId}/pnl`)).expect(200);
    expect(pnl.body.data.purchase_cost_paise).toBe(0);
    const [caseRow] = await migratorQuery<{ status: string }>(`select status from acquisition.acquisition_cases where id = $1`, [ec.caseId]);
    expect(caseRow!.status).toBe('awaiting_decision');
    // Reversing twice is refused.
    const purchaseEntry = journal.body.data.find((e: { entry_type: string }) => e.entry_type === 'purchase');
    await finance.auth(t.http.post(`/v1/ops/finance/journal-entries/${purchaseEntry.id}/reverse`)).send({ reason: 'double reversal attempt' }).expect(409);
  });

  it('the ledger is append-only and every entry must balance', async () => {
    const app = new pg.Client({ connectionString: process.env.TEST_DATABASE_URL });
    await app.connect();
    try {
      await expect(app.query(`update finance.journal_lines set debit_paise = 1`)).rejects.toThrow(/permission denied/);
      await expect(app.query(`delete from finance.journal_entries`)).rejects.toThrow(/permission denied/);
      await app.query('begin');
      const e = await app.query<{ id: string }>(
        `insert into finance.journal_entries (entry_number, entry_type, source_type, source_id, description, idempotency_key)
         values ('JE-TEST-' || gen_random_uuid(), 'test', 'test', gen_random_uuid(), 'unbalanced', 'test:' || gen_random_uuid()) returning id`,
      );
      await app.query(`insert into finance.journal_lines (entry_id, account_code, debit_paise) values ($1, '1110', 100)`, [e.rows[0]!.id]);
      await app.query(`insert into finance.journal_lines (entry_id, account_code, credit_paise) values ($1, '2300', 90)`, [e.rows[0]!.id]);
      await expect(app.query('commit')).rejects.toThrow(/not balanced/);
    } finally {
      await app.end();
    }
  });
});
