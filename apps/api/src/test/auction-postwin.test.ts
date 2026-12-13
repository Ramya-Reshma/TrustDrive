import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AuctionsService } from '../auction/auctions.service';
import { PostWinService } from '../auction/post-win.service';
import { activeDealer, certifiedStockCar, evaluatedCase, setVehicleYear, uploadFile, type ActiveDealer } from './fixtures';
import { bootApp, loginStaff, migratorQuery, type Session, type TestApp } from './helpers';

const L = (lakh: number) => Math.round(lakh * 1_00_000_00);

/** After the award: confirm → PDI → payment → delivery → RTO; claims; defaults. */
describe('post-win journey (auction v2, step 9)', () => {
  let t: TestApp;
  let ops: Session;
  let qc: Session;
  let lead: Session;
  let pricing: Session;
  let admin: Session;
  let finance: Session;
  let x: ActiveDealer;
  let y: ActiveDealer;

  beforeAll(async () => {
    t = await bootApp();
    [ops, qc, lead, pricing, admin, finance] = await Promise.all([loginStaff(t, 'ops'), loginStaff(t, 'qc_reviewer'), loginStaff(t, 'qc_lead'), loginStaff(t, 'pricing_manager'), loginStaff(t, 'admin'), loginStaff(t, 'finance')]);
    x = await activeDealer(t, ops, finance, 'Xavier Wins');
    y = await activeDealer(t, ops, finance, 'Yusuf Wins');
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
  const sql1 = async <T>(q: string, p: unknown[] = []) => (await migratorQuery<T & Record<string, unknown>>(q, p))[0]!;
  const result = async (d: ActiveDealer, auctionId: string) => {
    const list = (await d.session.auth(t.http.get('/v1/dealer/results')).expect(200)).body.data as { id: string; auction_id: string; status: string }[];
    const pw = list.find((p) => p.auction_id === auctionId)!;
    const [r] = await migratorQuery<{ id: string }>(`select result_id as id from auction.post_win where id = $1`, [pw.id]);
    return { pwId: pw.id, resultId: r!.id };
  };
  const pwView = async (d: ActiveDealer, resultId: string) => (await d.session.auth(t.http.get(`/v1/dealer/results/${resultId}`)).expect(200)).body.data;

  /** A live auction on our stock, won by `winner` at `amount`, accepted by ops: the deal is awarded. */
  async function awardedStock(winner: ActiveDealer, amount: number, other?: { dealer: ActiveDealer; amount: number }) {
    const car = await certifiedStockCar(t, ops, qc);
    const created = await ops.auth(t.http.post('/v1/ops/auctions')).send({ inventory_unit_id: car.unitId, format: 'live', start_price_paise: L(3), start_at: new Date().toISOString(), duration_minutes: 30 }).expect(201);
    const auc = (await ops.auth(t.http.post(`/v1/ops/auctions/${created.body.data.id}/schedule`)).send({ version: created.body.data.version }).expect(200)).body.data as { id: string };
    if (other) await bid(other.dealer, auc.id, other.amount).expect(201);
    await bid(winner, auc.id, amount).expect(201);
    await closeNow(auc.id);
    const acc = await ops.auth(t.http.post(`/v1/ops/auctions/${auc.id}/accept`));
    expect(acc.status, JSON.stringify(acc.body)).toBe(200);
    return { auctionId: auc.id, car, ...(await result(winner, auc.id)) };
  }

  it('our stock end to end: confirm → inspect → pay online → delivery → completed, RTO transfer started, every posting balanced', async () => {
    const w = await awardedStock(x, L(3.6));
    let v = await pwView(x, w.resultId);
    expect(v).toMatchObject({ status: 'awarded', price_paise: L(3.6), buyer_premium_paise: 800000, pays: 'trustdrive' });
    expect(v.steps.map((s: { state: string }) => s.state)).toEqual(['current', 'todo', 'todo', 'todo', 'todo']);

    // Another dealer cannot see or act on it.
    await y.session.auth(t.http.get(`/v1/dealer/results/${w.resultId}`)).expect(404);
    const mine = (await x.session.auth(t.http.get('/v1/dealer/auctions?tab=won')).expect(200)).body.data;
    expect(mine.find((a: { award: { result_id: string } | null }) => a.award?.result_id === w.resultId)?.award).toMatchObject({ tracked: true });
    await y.session.auth(t.http.post(`/v1/dealer/results/${w.resultId}/confirm`)).expect(404);
    // The PDI comes after the confirmation.
    await x.session.auth(t.http.post(`/v1/dealer/results/${w.resultId}/pdi`)).set('Idempotency-Key', randomUUID()).send({ passed: true }).expect(409);

    v = (await x.session.auth(t.http.post(`/v1/dealer/results/${w.resultId}/confirm`)).expect(200)).body.data;
    expect(v.status).toBe('pdi_scheduled');
    expect(new Date(v.pdi_deadline).getTime() - Date.now()).toBeGreaterThan(23 * 3_600_000);

    v = (await x.session.auth(t.http.post(`/v1/dealer/results/${w.resultId}/pdi`)).set('Idempotency-Key', randomUUID()).send({ passed: true, notes: 'Matches the report' }).expect(200)).body.data;
    expect(v).toMatchObject({ status: 'payment_pending', can_pay_online: true });
    expect(new Date(v.payment_deadline).getTime() - Date.now()).toBeGreaterThan(47 * 3_600_000);
    // The sale is invoiced now: Dr 1310 / Cr 4100 (ADR 0017: payment-due step).
    let inv = await sql1<{ status: string; amount_paise: number }>(`select status, amount_paise::bigint as amount_paise from finance.invoices where kind = 'vehicle_sale' and source_id = $1`, [w.resultId]);
    expect(inv).toMatchObject({ status: 'issued' });
    expect(Number(inv.amount_paise)).toBe(L(3.6));

    v = (await x.session.auth(t.http.post(`/v1/dealer/results/${w.resultId}/pay/simulate`)).expect(200)).body.data;
    expect(v.status).toBe('paid');
    inv = await sql1(`select status, amount_paise::bigint as amount_paise from finance.invoices where kind = 'vehicle_sale' and source_id = $1`, [w.resultId]);
    expect(inv.status).toBe('paid');

    // Staff: schedule and complete the handover.
    await ops.auth(t.http.post(`/v1/ops/post-win/${w.pwId}/deliver`)).send({ version: v.version, handover_km: 41800, documents: ['keys'], checklist: [{ item: 'Keys', ok: true }] }).expect(422); // RC is required
    const sched = (await ops.auth(t.http.post(`/v1/ops/post-win/${w.pwId}/delivery`)).send({ version: v.version, mode: 'doorstep', slot_at: new Date(Date.now() + 86_400_000).toISOString(), address: '12 MG Road, Bengaluru', person: 'Ravi', phone: '9000012345' }).expect(200)).body.data;
    expect(sched.delivery).toMatchObject({ mode: 'doorstep', person: 'Ravi' });
    const done = (await ops.auth(t.http.post(`/v1/ops/post-win/${w.pwId}/deliver`)).send({ version: sched.version, handover_km: 41800, documents: ['rc', 'insurance', 'keys', 'service_book'], checklist: [{ item: 'Keys', ok: true }, { item: 'Tyres', ok: true }] }).expect(200)).body.data;
    expect(done).toMatchObject({ status: 'completed' });
    expect(done.rto_transfer_id).toBeTruthy();
    expect(done.documents_handed).toEqual(['rc', 'insurance', 'keys', 'service_book']);
    expect((await pwView(x, w.resultId)).steps.map((s: { state: string }) => s.state)).toEqual(['done', 'done', 'done', 'done', 'done']);

    // Ownership moved to the dealer and the RTO transfer was started with them as the new owner.
    const rto = await sql1<{ responsible: string; status: string; owner_org: string }>(
      `select tr.responsible, tr.status, p.organisation_id as owner_org from vehicle.rto_transfers tr join identity.parties p on p.id = tr.to_party_id where tr.source_type = 'auction_result' and tr.source_id = $1`,
      [w.resultId],
    );
    expect(rto.owner_org).toBe(x.orgId);
    expect(rto.status).toBe('documents_pending');
    const [auc] = await migratorQuery<{ status: string }>(`select status from auction.auctions where id = $1`, [w.auctionId]);
    expect(auc!.status).toBe('completed');
    // Premium invoiced, cost of sale posted; the books balance for this car.
    expect((await sql1<{ n: number }>(`select count(*)::int as n from finance.invoices where kind = 'dealer_fee' and source_id = $1`, [w.resultId])).n).toBe(1);
    expect((await sql1<{ n: number }>(`select count(*)::int as n from finance.journal_lines where vehicle_id = $1 and account_code = '5100'`, [w.car.vehicleId])).n).toBe(1);
    const bal = await sql1<{ d: number }>(`select coalesce(sum(debit_paise - credit_paise), 0)::bigint as d from finance.journal_lines where entry_id in (select id from finance.journal_entries where source_id = $1)`, [w.resultId]);
    expect(Number(bal.d)).toBe(0);
    const sales = await migratorQuery<{ n: number }>(`select count(*)::int as n from finance.journal_entries where idempotency_key = $1`, [`auction.sale:${w.resultId}`]);
    expect(sales[0]!.n).toBe(1); // posted once, not again at delivery
  });

  it('a seller’s car: the dealer pays the seller directly and ops record the reference; no sale is posted to us', async () => {
    const ec = await evaluatedCase(t, ops, qc);
    await setVehicleYear(t, ops, ec.vehicleId, 2010);
    const val = await pricing.auth(t.http.post(`/v1/ops/cases/${ec.caseId}/valuations`)).send({ retail_estimate_paise: L(4.2) }).expect(201);
    await admin.auth(t.http.post(`/v1/ops/cases/${ec.caseId}/route-decisions`)).send({ case_version: val.body.data.case_version, route: 'dealer_auction' }).expect(201);
    const created = await ops.auth(t.http.post('/v1/ops/auctions')).send({ case_id: ec.caseId, format: 'live', start_price_paise: L(3), start_at: new Date().toISOString(), duration_minutes: 30 }).expect(201);
    const auc = (await ops.auth(t.http.post(`/v1/ops/auctions/${created.body.data.id}/schedule`)).send({ version: created.body.data.version }).expect(200)).body.data as { id: string };
    await bid(y, auc.id, L(3.4)).expect(201);
    await closeNow(auc.id);
    const [u] = await migratorQuery<{ phone_e164: string }>(`select phone_e164 from identity.users where id = $1`, [ec.seller.userId]);
    await migratorQuery(`update identity.otp_challenges set created_at = created_at - interval '1 minute' where phone_e164 = $1`, [u!.phone_e164]);
    const code = await ec.seller.auth(t.http.post(`/v1/me/auctions/${auc.id}/accept-code`)).expect(200);
    await ec.seller.auth(t.http.post(`/v1/me/auctions/${auc.id}/accept`)).send({ challenge_id: code.body.data.challenge_id, code: code.body.data.dev_code }).expect(200);
    const w = await result(y, auc.id);
    await y.session.auth(t.http.post(`/v1/dealer/results/${w.resultId}/confirm`)).expect(200);
    const v = (await y.session.auth(t.http.post(`/v1/dealer/results/${w.resultId}/pdi`)).set('Idempotency-Key', randomUUID()).send({ passed: true }).expect(200)).body.data;
    expect(v).toMatchObject({ status: 'payment_pending', pays: 'seller', can_pay_online: false });
    expect((await sql1<{ n: number }>(`select count(*)::int as n from finance.invoices where kind = 'vehicle_sale' and source_id = $1`, [w.resultId])).n).toBe(0);
    await y.session.auth(t.http.post(`/v1/dealer/results/${w.resultId}/pay`)).expect(422); // pay the seller directly

    await ops.auth(t.http.post(`/v1/ops/post-win/${w.pwId}/payment`)).send({ version: v.version, method: 'bank_transfer', reference: 'UTR12345678' }).expect(422); // wrong method for a seller's car
    const paid = (await ops.auth(t.http.post(`/v1/ops/post-win/${w.pwId}/payment`)).send({ version: v.version, method: 'direct_to_seller', reference: 'SELLERPAY001' }).expect(200)).body.data;
    expect(paid).toMatchObject({ status: 'paid', payment_method: 'direct_to_seller', payment_reference: 'SELLERPAY001' });
    const done = (await ops.auth(t.http.post(`/v1/ops/post-win/${w.pwId}/deliver`)).send({ version: paid.version, handover_km: 52000, documents: ['rc', 'keys'], checklist: [{ item: 'Keys', ok: true }] }).expect(200)).body.data;
    expect(done.status).toBe('completed');
    const [c] = await migratorQuery<{ status: string }>(`select status from acquisition.acquisition_cases where id = $1`, [ec.caseId]);
    expect(c!.status).toBe('completed');
    expect(done.rto_transfer_id).toBeTruthy();
  });

  it('mismatch claim → QC lead re-prices: premium recalculated from the final price, payment due at the new price', async () => {
    const w = await awardedStock(x, L(6.2));
    expect((await pwView(x, w.resultId)).buyer_premium_paise).toBe(1200000); // ₹6 L – ₹10 L slab
    await x.session.auth(t.http.post(`/v1/dealer/results/${w.resultId}/confirm`)).expect(200);
    const photo = await uploadFile(t, x.session, 'dealer_document', 'image/jpeg');
    const claim = { items: [{ code: 'exterior_condition', label: 'Exterior condition', note: 'Dent on the rear door not in the report' }], description: 'Large dent on the rear left door that the report does not mention.', requested_reduction_paise: L(0.3), media_ids: [photo] };
    await x.session.auth(t.http.post(`/v1/dealer/results/${w.resultId}/claims`)).send(claim).expect(400); // needs an Idempotency-Key
    const raised = (await x.session.auth(t.http.post(`/v1/dealer/results/${w.resultId}/claims`)).set('Idempotency-Key', randomUUID()).send(claim).expect(201)).body.data;
    expect(raised).toMatchObject({ status: 'mismatch_claimed', claim: { status: 'open', requested_reduction_paise: L(0.3) } });
    const claimId = raised.claim.id as string;
    await y.session.auth(t.http.post(`/v1/dealer/results/${w.resultId}/claims`)).set('Idempotency-Key', randomUUID()).send(claim).expect(404);

    // A claim in review does not default the dealer, even past the PDI deadline.
    await migratorQuery(`update auction.post_win set pdi_deadline = now() - interval '1 minute' where id = $1`, [w.pwId]);
    expect((await t.app.get(PostWinService).sweep()).defaulted).toBe(0);

    const staffView = (await lead.auth(t.http.get(`/v1/ops/post-win/${w.pwId}`)).expect(200)).body.data;
    expect(staffView.claim.version ?? 1).toBeTruthy();
    // Only the QC lead (or admin) decides; the claim cannot be re-priced upward or off the slab grid.
    await qc.auth(t.http.post(`/v1/ops/claims/${claimId}/decide`)).send({ version: 1, decision: 'reject', note: 'No' }).expect(403);
    await x.session.auth(t.http.post(`/v1/ops/claims/${claimId}/decide`)).send({ version: 1, decision: 'reject', note: 'No' }).expect(403);
    await lead.auth(t.http.post(`/v1/ops/claims/${claimId}/decide`)).send({ version: 1, decision: 'reprice', note: 'Dent confirmed', new_price_paise: L(6.3) }).expect(422);
    await lead.auth(t.http.post(`/v1/ops/claims/${claimId}/decide`)).send({ version: 1, decision: 'reprice', note: 'Dent confirmed', new_price_paise: L(5.9) + 50 }).expect(422);
    const decided = (await lead.auth(t.http.post(`/v1/ops/claims/${claimId}/decide`)).send({ version: 1, decision: 'reprice', note: 'Dent confirmed by QC', new_price_paise: L(5.9) }).expect(200)).body.data;
    expect(decided).toMatchObject({ status: 'payment_pending', price_paise: L(5.9), original_price_paise: L(6.2), buyer_premium_paise: 800000, claim: { status: 'repriced', new_price_paise: L(5.9) } });
    const inv = await sql1<{ amount_paise: number }>(`select amount_paise::bigint as amount_paise from finance.invoices where kind = 'vehicle_sale' and source_id = $1`, [w.resultId]);
    expect(Number(inv.amount_paise)).toBe(L(5.9));
    const r = await sql1<{ amount_paise: number; buyer_premium_paise: number }>(`select amount_paise::bigint as amount_paise, buyer_premium_paise::bigint as buyer_premium_paise from auction.auction_results where id = $1`, [w.resultId]);
    expect([Number(r.amount_paise), Number(r.buyer_premium_paise)]).toEqual([L(5.9), 800000]);
    await lead.auth(t.http.post(`/v1/ops/claims/${claimId}/decide`)).send({ version: 2, decision: 'reject', note: 'Again' }).expect(409); // already decided
  });

  it('a claim upheld as cancel-the-deal: no penalty, no strike, the car is released and the dealer’s buying power is free', async () => {
    const w = await awardedStock(y, L(3.3));
    await y.session.auth(t.http.post(`/v1/dealer/results/${w.resultId}/confirm`)).expect(200);
    const [before] = await migratorQuery<{ strikes: number }>(`select strikes from identity.dealer_profiles where organisation_id = $1`, [y.orgId]);
    const raised = (await y.session.auth(t.http.post(`/v1/dealer/results/${w.resultId}/claims`)).set('Idempotency-Key', randomUUID()).send({ items: [{ code: 'engine_condition', label: 'Engine', note: 'Knocking' }], description: 'The engine knocks; the report says it is fine.', media_ids: [] }).expect(201)).body.data;
    const cancelled = (await lead.auth(t.http.post(`/v1/ops/claims/${raised.claim.id}/decide`)).send({ version: 1, decision: 'cancel_deal', note: 'Defect confirmed; deal cancelled' }).expect(200)).body.data;
    expect(cancelled).toMatchObject({ status: 'cancelled', claim: { status: 'deal_cancelled' } });
    const [after] = await migratorQuery<{ strikes: number }>(`select strikes from identity.dealer_profiles where organisation_id = $1`, [y.orgId]);
    expect(after!.strikes).toBe(before!.strikes);
    expect((await sql1<{ n: number }>(`select count(*)::int as n from finance.journal_entries where idempotency_key = $1`, [`auction.default_penalty:${w.resultId}`])).n).toBe(0);
    const [a] = await migratorQuery<{ status: string }>(`select status from auction.auctions where id = $1`, [w.auctionId]);
    expect(a!.status).toBe('no_sale');
    const [u] = await migratorQuery<{ status: string }>(`select status from inventory.inventory_units where id = $1`, [w.car.unitId]);
    expect(u!.status).toBe('ready');
    const [res] = await migratorQuery<{ status: string }>(`select status from auction.auction_results where id = $1`, [w.resultId]);
    expect(res!.status).toBe('cancelled');
  });

  it('a missed inspection or payment deadline defaults the dealer: penalty, strike, the next bidder is offered, the stock sale is taken back', async () => {
    // PDI deadline missed.
    const w1 = await awardedStock(x, L(3.6), { dealer: y, amount: L(3.4) });
    await x.session.auth(t.http.post(`/v1/dealer/results/${w1.resultId}/confirm`)).expect(200);
    const [pre] = await migratorQuery<{ strikes: number }>(`select strikes from identity.dealer_profiles where organisation_id = $1`, [x.orgId]);
    await migratorQuery(`update auction.post_win set pdi_deadline = now() - interval '1 minute' where id = $1`, [w1.pwId]);
    expect((await t.app.get(PostWinService).sweep()).defaulted).toBeGreaterThanOrEqual(1);
    const [post] = await migratorQuery<{ strikes: number }>(`select strikes from identity.dealer_profiles where organisation_id = $1`, [x.orgId]);
    expect(post!.strikes).toBe(pre!.strikes + 1);
    expect((await sql1<{ status: string }>(`select status from auction.post_win where id = $1`, [w1.pwId])).status).toBe('defaulted');
    expect((await sql1<{ status: string }>(`select status from auction.auctions where id = $1`, [w1.auctionId])).status).toBe('awaiting_seller'); // Yusuf's ₹3.4 L bid is offered next
    expect((await sql1<{ n: number }>(`select count(*)::int as n from finance.journal_entries where idempotency_key = $1`, [`auction.default_penalty:${w1.resultId}`])).n).toBe(1);

    // Payment deadline missed on a stock deal: the sale posted at payment time is reversed and its invoice cancelled.
    const w2 = await awardedStock(y, L(3.3));
    await y.session.auth(t.http.post(`/v1/dealer/results/${w2.resultId}/confirm`)).expect(200);
    await y.session.auth(t.http.post(`/v1/dealer/results/${w2.resultId}/pdi`)).set('Idempotency-Key', randomUUID()).send({ passed: true }).expect(200);
    expect((await sql1<{ status: string }>(`select status from finance.invoices where kind = 'vehicle_sale' and source_id = $1`, [w2.resultId])).status).toBe('issued');
    await migratorQuery(`update auction.post_win set payment_deadline = now() - interval '1 minute' where id = $1`, [w2.pwId]);
    await t.app.get(PostWinService).sweep();
    expect((await sql1<{ status: string }>(`select status from auction.post_win where id = $1`, [w2.pwId])).status).toBe('defaulted');
    expect((await sql1<{ status: string }>(`select status from finance.invoices where kind = 'vehicle_sale' and source_id = $1`, [w2.resultId])).status).toBe('cancelled');
    const net = await sql1<{ d: number }>(
      `select coalesce(sum(l.debit_paise - l.credit_paise), 0)::bigint as d from finance.journal_lines l join finance.journal_entries e on e.id = l.entry_id where e.source_id = $1 and l.account_code in ('1310', '4100')`,
      [w2.resultId],
    );
    expect(Number(net.d)).toBe(0);
  });

  it('reminders go out once before a deadline; the ops board lists open deals, overdue first', async () => {
    // The default test above charged both dealers a penalty: top their deposits back up so they can be invited again.
    for (const d of [x, y]) await finance.auth(t.http.post(`/v1/ops/dealers/${d.orgId}/receipts`)).send({ purpose: 'deposit', amount_paise: 25_000_00, bank_reference: `DEP${randomUUID().slice(0, 12)}` }).expect(201);
    const w = await awardedStock(x, L(3.2));
    await x.session.auth(t.http.post(`/v1/dealer/results/${w.resultId}/confirm`)).expect(200);
    await migratorQuery(`update auction.post_win set pdi_deadline = now() + interval '2 hours' where id = $1`, [w.pwId]);
    const first = await t.app.get(PostWinService).sweep();
    const second = await t.app.get(PostWinService).sweep();
    expect(first.reminded).toBeGreaterThanOrEqual(1);
    expect(second.reminded).toBe(0);
    const board = (await ops.auth(t.http.get('/v1/ops/post-win')).expect(200)).body.data as { id: string; dealer: string | null }[];
    expect(board.find((b) => b.id === w.pwId)?.dealer).toBe('Xavier Wins');
    await x.session.auth(t.http.get('/v1/ops/post-win')).expect(403);
  });
});
