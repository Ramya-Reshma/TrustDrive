import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AuctionsService } from '../auction/auctions.service';
import { PostWinService } from '../auction/post-win.service';
import { ReservationsService } from '../commerce/reservations.service';
import { PAYMENT_PROVIDER, SimulatedProvider } from '../commerce/payment-provider';
import { activeDealer, certifiedStockCar, drainOutbox, type ActiveDealer } from './fixtures';
import { bootApp, login, loginStaff, migratorQuery, randomPhone, type Session, type TestApp } from './helpers';

const L = (lakh: number) => Math.round(lakh * 1_00_000_00);

/** Buying power (deposit × 40), deposit top-up through the gateway, and deposit refunds. */
describe('buying power and wallet (auction v2, step 6)', () => {
  let t: TestApp;
  let ops: Session;
  let qc: Session;
  let finance: Session;
  let finance2: Session;

  beforeAll(async () => {
    t = await bootApp();
    [ops, qc, finance, finance2] = await Promise.all([loginStaff(t, 'ops'), loginStaff(t, 'qc_reviewer'), loginStaff(t, 'finance'), loginStaff(t, 'finance')]);
  });
  afterAll(async () => {
    await t.close();
  });

  async function liveAuction(start: number) {
    const car = await certifiedStockCar(t, ops, qc);
    const created = await ops.auth(t.http.post('/v1/ops/auctions')).send({ inventory_unit_id: car.unitId, format: 'live', start_price_paise: start, start_at: new Date().toISOString(), duration_minutes: 30 }).expect(201);
    const s = await ops.auth(t.http.post(`/v1/ops/auctions/${created.body.data.id}/schedule`)).send({ version: created.body.data.version }).expect(200);
    return s.body.data as { id: string };
  }
  const bid = (d: ActiveDealer, id: string, amount: number) => d.session.auth(t.http.post(`/v1/dealer/auctions/${id}/bids`)).set('Idempotency-Key', randomUUID()).send({ amount_paise: amount });
  const setMax = (d: ActiveDealer, id: string, amount: number) => d.session.auth(t.http.put(`/v1/dealer/auctions/${id}/proxy`)).set('Idempotency-Key', randomUUID()).send({ max_paise: amount });
  const wallet = async (d: ActiveDealer) => (await d.session.auth(t.http.get('/v1/dealer/wallet')).expect(200)).body.data;

  it('limit = deposit × 40: leading bids and unpaid awards together stay within ₹10 L', async () => {
    const d = await activeDealer(t, ops, finance, 'Limit Motors');
    const rival = await activeDealer(t, ops, finance, 'Rival Motors');
    expect(await wallet(d)).toMatchObject({ deposit_held_paise: 25_000_00, buying_limit_paise: L(10), exposure_paise: 0, available_paise: L(10), multiplier: 40 });

    const a1 = await liveAuction(L(3));
    const a2 = await liveAuction(L(3));
    await bid(d, a1.id, L(6)).expect(201);
    expect(await wallet(d)).toMatchObject({ exposure_paise: L(6), available_paise: L(4), open_bids: 1 });

    const over = await bid(d, a2.id, L(4.02));
    expect(over.status).toBe(422);
    expect(over.body.error.code).toBe('BUYING_LIMIT_EXCEEDED');
    expect(over.body.error.message).toContain('Top up your deposit to bid more');
    await bid(d, a2.id, L(4)).expect(201); // exactly the limit

    // Being outbid frees the buying power.
    await bid(rival, a1.id, L(6.5)).expect(201);
    expect(await wallet(d)).toMatchObject({ exposure_paise: L(4) });
    const a3 = await liveAuction(L(3));
    await bid(d, a3.id, L(6)).expect(201);
  });

  it('an auto-bid never steps above the buying limit', async () => {
    const d = await activeDealer(t, ops, finance, 'Capped Motors');
    const rival = await activeDealer(t, ops, finance, 'Free Motors');
    const a1 = await liveAuction(L(3));
    const a2 = await liveAuction(L(2.5));
    await bid(d, a1.id, L(7)).expect(201); // ₹3 L of buying power left
    await setMax(d, a2.id, L(9)).expect(200);
    expect(await wallet(d)).toMatchObject({ exposure_paise: L(7) + L(2.5) });
    // The rival goes above what the capped dealer can still commit: the auto-bid gives up.
    await bid(rival, a2.id, L(3.5)).expect(201);
    const v = (await d.session.auth(t.http.get(`/v1/dealer/auctions/${a2.id}`)).expect(200)).body.data;
    expect(v).toMatchObject({ my_status: 'outbid', current_bid_paise: L(3.5) });
    const [row] = await migratorQuery<{ max: number }>(`select coalesce(max(amount_paise), 0)::bigint as max from auction.bids where auction_id = $1 and dealer_org_id = $2`, [a2.id, d.orgId]);
    expect(Number(row!.max)).toBeLessThanOrEqual(L(3));
    // An auto-bid whose very first step does not fit is refused outright.
    const a4 = await liveAuction(L(4));
    const r = await setMax(d, a4.id, L(9));
    expect(r.status).toBe(422);
    expect(r.body.error.code).toBe('BUYING_LIMIT_EXCEEDED');
  });

  it('a dealer-specific multiplier overrides the default', async () => {
    const d = await activeDealer(t, ops, finance, 'Premium Motors');
    await migratorQuery(`update identity.dealer_profiles set buying_limit_multiplier = 80 where organisation_id = $1`, [d.orgId]);
    expect(await wallet(d)).toMatchObject({ buying_limit_paise: L(20), multiplier: 80 });
    const a = await liveAuction(L(3));
    await bid(d, a.id, L(15)).expect(201);
  });

  it('top-up through the gateway: signature checked, ledger posted once, limit grows; reconciliation catches a lost callback', async () => {
    const d = await activeDealer(t, ops, finance, 'Topup Motors');
    const order = (await d.session.auth(t.http.post('/v1/dealer/wallet/top-up')).set('Idempotency-Key', randomUUID()).send({ amount_paise: 25_000_00 }).expect(201)).body.data;
    expect(order).toMatchObject({ provider: 'simulated', amount_paise: 25_000_00 });
    // A forged callback is refused and records nothing.
    await d.session.auth(t.http.post(`/v1/dealer/wallet/top-up/${order.topup_id}/confirm`)).send({ razorpay_payment_id: 'pay_forged_123', razorpay_signature: 'a'.repeat(64) }).expect(422);
    expect(await wallet(d)).toMatchObject({ deposit_held_paise: 25_000_00 });

    const done = (await d.session.auth(t.http.post(`/v1/dealer/wallet/top-up/${order.topup_id}/simulate`)).expect(200)).body.data;
    expect(done).toMatchObject({ deposit_held_paise: 50_000_00, buying_limit_paise: L(20) });
    await d.session.auth(t.http.post(`/v1/dealer/wallet/top-up/${order.topup_id}/simulate`)).expect(200); // replay: nothing more posted
    expect(await wallet(d)).toMatchObject({ deposit_held_paise: 50_000_00 });
    const lines = await migratorQuery<{ account_code: string; debit_paise: number; credit_paise: number }>(
      `select l.account_code, l.debit_paise::bigint as debit_paise, l.credit_paise::bigint as credit_paise from finance.journal_lines l join finance.journal_entries e on e.id = l.entry_id where e.idempotency_key = $1 order by l.account_code`,
      [`deposit.topup:${order.topup_id}`],
    );
    expect(lines.map((l) => [l.account_code, Number(l.debit_paise), Number(l.credit_paise)])).toEqual([['1100', 25_000_00, 0], ['2400', 0, 25_000_00]]);

    // The browser tab closed after paying: the reconciliation job finds the captured payment.
    const lost = (await d.session.auth(t.http.post('/v1/dealer/wallet/top-up')).set('Idempotency-Key', randomUUID()).send({ amount_paise: 10_000_00 }).expect(201)).body.data;
    (t.app.get(PAYMENT_PROVIDER) as SimulatedProvider).pay(lost.provider_order_id, 10_000_00);
    await migratorQuery(`update finance.deposit_topups set created_at = now() - interval '5 minutes' where id = $1`, [lost.topup_id]);
    const r = await t.app.get(ReservationsService).reconcileAndExpire();
    expect(r.captured).toBeGreaterThanOrEqual(1);
    expect(await wallet(d)).toMatchObject({ deposit_held_paise: 60_000_00 });
    // Too small or not a whole rupee amount is refused.
    await d.session.auth(t.http.post('/v1/dealer/wallet/top-up')).set('Idempotency-Key', randomUUID()).send({ amount_paise: 500 }).expect(422);
  });

  it('statement: every change to the deposit, newest first, with the balance after it; only the dealer’s own', async () => {
    const d = await activeDealer(t, ops, finance, 'Statement Motors');
    const other = await activeDealer(t, ops, finance, 'Other Motors');
    const statement = async (x: ActiveDealer) => (await x.session.auth(t.http.get('/v1/dealer/wallet/statement')).expect(200)).body.data;

    const order = (await d.session.auth(t.http.post('/v1/dealer/wallet/top-up')).set('Idempotency-Key', randomUUID()).send({ amount_paise: 10_000_00 }).expect(201)).body.data;
    await d.session.auth(t.http.post(`/v1/dealer/wallet/top-up/${order.topup_id}/simulate`)).expect(200);

    // Win a car and miss the inspection deadline: the penalty comes out of the deposit.
    const a = await liveAuction(L(3));
    await bid(d, a.id, L(3)).expect(201);
    await migratorQuery(`update auction.auctions set start_at = now() - interval '1 hour', end_at = now() - interval '1 second' where id = $1`, [a.id]);
    await t.app.get(AuctionsService).closeDue();
    await ops.auth(t.http.post(`/v1/ops/auctions/${a.id}/accept`)).expect(200);
    const [pw] = await migratorQuery<{ id: string; result_id: string }>(`select id, result_id from auction.post_win where dealer_org_id = $1`, [d.orgId]);
    await d.session.auth(t.http.post(`/v1/dealer/results/${pw!.result_id}/confirm`)).expect(200);
    await migratorQuery(`update auction.post_win set pdi_deadline = now() - interval '1 minute' where id = $1`, [pw!.id]);
    await t.app.get(PostWinService).sweep();

    const s = await statement(d);
    expect(s.balance_paise).toBe(25_000_00);
    expect(s.entries.map((e: { kind: string; amount_paise: number; balance_paise: number }) => [e.kind, e.amount_paise, e.balance_paise])).toEqual([
      ['penalty', -10_000_00, 25_000_00],
      ['top_up', 10_000_00, 35_000_00],
      ['bank_transfer', 25_000_00, 25_000_00],
    ]);
    expect(s.entries[0].car).toBeTruthy();
    expect(s.entries[1].reference).toMatch(/^TOP/);
    expect(s.entries[2].reference).toMatch(/^DRC/);
    expect(s.entries.every((e: { at: string }) => !Number.isNaN(Date.parse(e.at)))).toBe(true);

    expect((await statement(other)).entries).toHaveLength(1);
    const stranger = await login(t, randomPhone());
    await stranger.auth(t.http.get('/v1/dealer/wallet/statement')).expect(403);
  });

  it('refund: refused with open bids, then requested → finance approves → payout approved by someone else and paid → deposit is gone', async () => {
    const d = await activeDealer(t, ops, finance, 'Refund Motors');
    const a = await liveAuction(L(3));
    await bid(d, a.id, L(3)).expect(201);
    const blocked = await d.session.auth(t.http.post('/v1/dealer/wallet/refund-request')).set('Idempotency-Key', randomUUID()).send({});
    expect(blocked.status).toBe(409);
    expect(blocked.body.error.code).toBe('DEPOSIT_LOCKED');
    expect((await wallet(d)).refund_blocked_reason).toContain('open bid');
    // The auction is cancelled: bids void, the deposit is free again.
    const detail = (await ops.auth(t.http.get(`/v1/ops/auctions/${a.id}`)).expect(200)).body.data;
    await ops.auth(t.http.post(`/v1/ops/auctions/${a.id}/cancel`)).send({ version: detail.version, reason: 'Test cancel' }).expect(200);

    const asked = (await d.session.auth(t.http.post('/v1/dealer/wallet/refund-request')).set('Idempotency-Key', randomUUID()).send({ note: 'Closing my account' }).expect(200)).body.data;
    expect(asked.refund).toMatchObject({ status: 'requested', amount_paise: 25_000_00 });
    await d.session.auth(t.http.post('/v1/dealer/wallet/refund-request')).set('Idempotency-Key', randomUUID()).send({}).expect(409); // already in progress

    // Ops cannot decide it; finance can.
    const list = (await finance.auth(t.http.get('/v1/ops/deposit-refunds')).expect(200)).body.data as { id: string; version: number; dealer: string }[];
    const mine = list.find((x) => x.dealer === 'Refund Motors')!;
    await ops.auth(t.http.post(`/v1/ops/deposit-refunds/${mine.id}/decide`)).send({ version: mine.version, approve: true }).expect(403);
    const decided = (await finance.auth(t.http.post(`/v1/ops/deposit-refunds/${mine.id}/decide`)).send({ version: mine.version, approve: true }).expect(200)).body.data;
    expect(decided).toMatchObject({ status: 'approved', amount_paise: 25_000_00 });

    // The payout is created by finance and must be approved by someone else, then marked paid with the UTR.
    const payouts = (await finance2.auth(t.http.get('/v1/ops/finance/payouts')).expect(200)).body.data as { id: string; purpose: string; version: number; status: string; payee_name: string }[];
    const p = payouts.find((x) => x.purpose === 'deposit_refund' && x.payee_name === 'Refund Motors')!;
    expect(p.status).toBe('pending_approval');
    await finance.auth(t.http.post(`/v1/ops/finance/payouts/${p.id}/approve`)).send({ version: p.version }).expect(403);
    const ap = (await finance2.auth(t.http.post(`/v1/ops/finance/payouts/${p.id}/approve`)).send({ version: p.version }).expect(200)).body.data;
    await finance2.auth(t.http.post(`/v1/ops/finance/payouts/${p.id}/mark-paid`)).send({ version: ap.version, utr: `UTR${randomUUID().slice(0, 10).toUpperCase()}` }).expect(200);
    await drainOutbox(t);
    const after = await wallet(d);
    expect(after).toMatchObject({ deposit_held_paise: 0, buying_limit_paise: 0 });
    expect(after.refund).toMatchObject({ status: 'paid' });
    const paidBack = (await d.session.auth(t.http.get('/v1/dealer/wallet/statement')).expect(200)).body.data;
    expect(paidBack.entries[0]).toMatchObject({ kind: 'refund', amount_paise: -25_000_00, balance_paise: 0, reference: asked.refund.refund_number });
    // Without a deposit the dealer is not even invited to the next auction.
    const a2 = await liveAuction(L(3));
    await bid(d, a2.id, L(3)).expect(404);
  });
});
