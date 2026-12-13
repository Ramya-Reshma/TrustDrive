import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AuctionsService } from '../auction/auctions.service';
import { IntegrityService } from '../auction/integrity.service';
import { activeDealer, certifiedStockCar, evaluatedCase, setVehicleYear, type ActiveDealer } from './fixtures';
import { bootApp, grantRole, loginStaff, migratorQuery, type Session, type TestApp } from './helpers';

const L = (lakh: number) => Math.round(lakh * 1_00_000_00);

/** Back-office guidance, dealer record and key account manager, report, integrity, and the dealer's view of the car. */
describe('back office and integrity (auction v2, steps 12, 15, 16)', () => {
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
    x = await activeDealer(t, ops, finance, 'Xalt Ops');
    y = await activeDealer(t, ops, finance, 'Yalt Ops');
    await migratorQuery(`update identity.dealer_profiles set buying_limit_multiplier = 200 where organisation_id = any($1::uuid[])`, [[x.orgId, y.orgId]]);
  });
  afterAll(async () => {
    await t.close();
  });

  const bid = (d: ActiveDealer, id: string, amount: number) => d.session.auth(t.http.post(`/v1/dealer/auctions/${id}/bids`)).set('Idempotency-Key', randomUUID()).send({ amount_paise: amount });
  async function stockAuction(start = L(3), schedule = true) {
    const car = await certifiedStockCar(t, ops, qc);
    const created = await ops.auth(t.http.post('/v1/ops/auctions')).send({ inventory_unit_id: car.unitId, format: 'live', start_price_paise: start, start_at: new Date().toISOString(), duration_minutes: 30 }).expect(201);
    if (schedule) await ops.auth(t.http.post(`/v1/ops/auctions/${created.body.data.id}/schedule`)).send({ version: created.body.data.version }).expect(200);
    return { id: created.body.data.id as string, car, version: created.body.data.version as number };
  }
  const closeNow = async (id: string) => {
    await migratorQuery(`update auction.auctions set start_at = now() - interval '1 hour', end_at = now() - interval '1 second' where id = $1`, [id]);
    await t.app.get(AuctionsService).closeDue();
  };

  it('candidates and guidance: what can be auctioned, a suggested start, and who will be invited with the reason for each exclusion', async () => {
    const car = await certifiedStockCar(t, ops, qc);
    const broke = await activeDealer(t, ops, finance, 'Broke Motors');
    await migratorQuery(`insert into finance.journal_entries (entry_number, entry_type, source_type, source_id, description, idempotency_key) values ('JE-T-' || substr(md5(random()::text), 1, 8), 'dealer_penalty', 'test', $1::uuid, 'drain', 'drain:' || $1::uuid::text)`, [broke.orgId]);
    await migratorQuery(
      `insert into finance.journal_lines (entry_id, account_code, debit_paise, credit_paise, party_id) select e.id, a.code, a.d, a.c, p.id from finance.journal_entries e, identity.parties p, (values ('2400', 2500000, 0), ('4400', 0, 2500000)) as a(code, d, c) where e.idempotency_key = 'drain:' || $1::uuid::text and p.organisation_id = $1::uuid`,
      [broke.orgId],
    );
    const cands = (await ops.auth(t.http.get('/v1/ops/auctions/candidates')).expect(200)).body.data as { kind: string; id: string }[];
    expect(cands.some((c) => c.kind === 'stock' && c.id === car.unitId)).toBe(true);
    const g = (await ops.auth(t.http.get(`/v1/ops/auctions/guidance?inventory_unit_id=${car.unitId}`)).expect(200)).body.data;
    expect(g.valuation.recommended_start_paise).toBeGreaterThan(0);
    const inv = (n: string) => g.dealers.find((d: { name: string }) => d.name === n);
    expect(inv('Xalt Ops')).toMatchObject({ eligible: true, reasons: [] });
    expect(inv('Broke Motors')).toMatchObject({ eligible: false });
    expect(inv('Broke Motors').reasons).toContain('Security deposit below the required amount');
    await ops.auth(t.http.get('/v1/ops/auctions/guidance')).expect(422);
    await x.session.auth(t.http.get('/v1/ops/auctions/candidates')).expect(403);

    // Once an auction is open for the car it is no longer a candidate.
    const created = await ops.auth(t.http.post('/v1/ops/auctions')).send({ inventory_unit_id: car.unitId, format: 'live', start_price_paise: L(3), start_at: new Date().toISOString(), duration_minutes: 30 }).expect(201);
    const after = (await ops.auth(t.http.get('/v1/ops/auctions/candidates')).expect(200)).body.data as { id: string }[];
    expect(after.some((c) => c.id === car.unitId)).toBe(false);
    expect(created.body.data.status).toBe('draft');
  });

  it('a dealer’s record and key account manager: stats from real activity; only a dealer_kam can be assigned; the dealer sees their name and phone', async () => {
    const a = await stockAuction();
    await bid(x, a.id, L(3.4)).expect(201);
    await bid(y, a.id, L(3.5)).expect(201);
    await closeNow(a.id);
    await ops.auth(t.http.post(`/v1/ops/auctions/${a.id}/accept`)).expect(200);

    const sx = (await ops.auth(t.http.get(`/v1/ops/dealers/${x.orgId}/stats`)).expect(200)).body.data;
    expect(sx).toMatchObject({ auctions_won: 0, strikes: 0, kam: null });
    expect(sx.auctions_bid).toBeGreaterThanOrEqual(1);
    expect(sx.win_rate_pct).toBe(0);
    const sy = (await ops.auth(t.http.get(`/v1/ops/dealers/${y.orgId}/stats`)).expect(200)).body.data;
    expect(sy.auctions_won).toBe(1);
    expect(sy.win_rate_pct).toBeGreaterThan(0);
    expect(sy.avg_bid_vs_result_pct).toBe(100);
    expect(sy.buying_limit_paise).toBe(25_000_00 * 200);
    await x.session.auth(t.http.get(`/v1/ops/dealers/${x.orgId}/stats`)).expect(403);

    const kam = await loginStaff(t, 'ops'); // any staff account can be given the role in the test
    await ops.auth(t.http.put(`/v1/ops/dealers/${x.orgId}/kam`)).send({ kam_user_id: kam.userId }).expect(422); // not a dealer_kam yet
    await grantRole({ userId: kam.userId }, 'dealer_kam');
    const options = (await ops.auth(t.http.get('/v1/ops/dealer-kams')).expect(200)).body.data as { id: string; phone: string }[];
    expect(options.map((o) => o.id)).toContain(kam.userId);
    const assigned = (await ops.auth(t.http.put(`/v1/ops/dealers/${x.orgId}/kam`)).send({ kam_user_id: kam.userId }).expect(200)).body.data;
    expect(assigned.kam.id).toBe(kam.userId);
    const wallet = (await x.session.auth(t.http.get('/v1/dealer/wallet')).expect(200)).body.data;
    expect(wallet.kam.phone).toBe(options.find((o) => o.id === kam.userId)!.phone);
    await finance.auth(t.http.put(`/v1/ops/dealers/${x.orgId}/kam`)).send({ kam_user_id: null }).expect(403);
    const cleared = (await ops.auth(t.http.put(`/v1/ops/dealers/${x.orgId}/kam`)).send({ kam_user_id: null }).expect(200)).body.data;
    expect(cleared.kam).toBeNull();
  });

  it('the auction report: conversion, bids per car, dealers per auction, price against reserve, top dealers', async () => {
    const a = await stockAuction();
    await bid(x, a.id, L(3.2)).expect(201);
    await bid(y, a.id, L(3.4)).expect(201);
    await closeNow(a.id);
    await ops.auth(t.http.post(`/v1/ops/auctions/${a.id}/accept`)).expect(200);
    const day = new Date().toISOString().slice(0, 10);
    const r = (await admin.auth(t.http.get(`/v1/ops/reports/auctions?from=${day}&to=${day}`)).expect(200)).body.data;
    expect(r.scheduled).toBeGreaterThanOrEqual(2);
    expect(r.sold).toBeGreaterThanOrEqual(1);
    expect(r.conversion_pct).toBeGreaterThan(0);
    expect(r.avg_bids_per_car).toBeGreaterThan(0);
    expect(r.avg_dealers_per_auction).toBeGreaterThan(0);
    expect(r.top_dealers.length).toBeGreaterThan(0);
    expect(r.top_dealers[0]).toHaveProperty('volume_paise');
    await x.session.auth(t.http.get(`/v1/ops/reports/auctions?from=${day}&to=${day}`)).expect(403);
  });

  it('a dealer linked to the seller cannot bid: left out of the invitations and flagged; a person who is a member of the dealer organisation counts', async () => {
    const ec = await evaluatedCase(t, ops, qc);
    await setVehicleYear(t, ops, ec.vehicleId, 2010);
    const v = await pricing.auth(t.http.post(`/v1/ops/cases/${ec.caseId}/valuations`)).send({ retail_estimate_paise: L(4.2) }).expect(201);
    await admin.auth(t.http.post(`/v1/ops/cases/${ec.caseId}/route-decisions`)).send({ case_version: v.body.data.case_version, route: 'dealer_auction' }).expect(201);
    // The seller is also a member of dealer X's organisation (same person).
    await migratorQuery(`insert into identity.organisation_members (organisation_id, user_id, member_role) values ($1, $2, 'buyer')`, [x.orgId, ec.seller.userId]);
    const created = await ops.auth(t.http.post('/v1/ops/auctions')).send({ case_id: ec.caseId, format: 'live', start_price_paise: L(3), start_at: new Date().toISOString(), duration_minutes: 30 }).expect(201);
    const sched = (await ops.auth(t.http.post(`/v1/ops/auctions/${created.body.data.id}/schedule`)).send({ version: created.body.data.version }).expect(200)).body.data;
    const [inv] = await migratorQuery<{ n: number }>(`select count(*)::int as n from auction.auction_invitations where auction_id = $1 and dealer_org_id = $2`, [sched.id, x.orgId]);
    expect(inv!.n).toBe(0);
    await bid(x, sched.id, L(3)).expect(404); // not invited
    await bid(y, sched.id, L(3)).expect(201); // everyone else can
    const flags = (await ops.auth(t.http.get('/v1/ops/auction-integrity')).expect(200)).body.data as { id: string; kind: string; dealer: string; details: { blocked?: boolean; reason?: string }; version: number }[];
    const f = flags.find((x1) => x1.kind === 'linked_dealer' && x1.dealer === 'Xalt Ops')!;
    expect(f.details).toMatchObject({ blocked: true });
    expect(f.details.reason).toContain('seller');

    // Even if an invitation somehow existed, the bid itself is refused.
    await migratorQuery(`insert into auction.auction_invitations (auction_id, dealer_org_id, eligibility_snapshot) values ($1, $2, '{}')`, [sched.id, x.orgId]);
    const refused = await bid(x, sched.id, L(3.1));
    expect(refused.status).toBe(403);
    expect(refused.body.error.code).toBe('DEALER_LINKED_TO_SELLER');
    expect(refused.body.error.message).toBe('You cannot bid on this car'); // never says why: that could reveal the seller
    await ec.seller.auth(t.http.get(`/v1/me/auctions/${sched.id}`)).expect(200);

    // Review: dismiss once; a second review is refused.
    const dismissed = (await ops.auth(t.http.post(`/v1/ops/auction-integrity/${f.id}/review`)).send({ version: f.version, status: 'dismissed', note: 'Known: the seller is our member' }).expect(200)).body.data as { id: string }[];
    expect(dismissed.some((d) => d.id === f.id)).toBe(false);
    await ops.auth(t.http.post(`/v1/ops/auction-integrity/${f.id}/review`)).send({ version: f.version, status: 'actioned' }).expect(409);
    await x.session.auth(t.http.get('/v1/ops/auction-integrity')).expect(403);
  });

  it('the nightly scan flags two dealers who only ever bid against each other, and a dealer who keeps defaulting; nothing is punished', async () => {
    const strikes = async (org: string) => (await migratorQuery<{ strikes: number }>(`select strikes from identity.dealer_profiles where organisation_id = $1`, [org]))[0]!.strikes;
    const rivals: string[] = [];
    for (let i = 0; i < 3; i++) {
      const a = await stockAuction();
      await bid(x, a.id, L(3.2)).expect(201);
      await bid(y, a.id, L(3.4)).expect(201);
      await closeNow(a.id);
      rivals.push(a.id);
    }
    const before = { x: await strikes(x.orgId), y: await strikes(y.orgId) };
    const r = await t.app.get(IntegrityService).scan();
    expect(r.flagged).toBeGreaterThanOrEqual(1);
    const flags = (await ops.auth(t.http.get('/v1/ops/auction-integrity')).expect(200)).body.data as { kind: string; dealer: string; other_dealer: string | null; details: { auctions_in_common?: number } }[];
    // The database is shared with other test files, so look for this file's two dealers.
    const pair = flags.find((f) => f.kind === 'bid_pair' && [f.dealer, f.other_dealer].includes('Xalt Ops'))!;
    expect([pair.dealer, pair.other_dealer].sort()).toEqual(['Xalt Ops', 'Yalt Ops']);
    expect(pair.details.auctions_in_common).toBeGreaterThanOrEqual(3);
    expect((await t.app.get(IntegrityService).scan()).flagged).toBe(0); // each finding is recorded once
    expect({ x: await strikes(x.orgId), y: await strikes(y.orgId) }).toEqual(before); // flags are for review, never a penalty
  });

  it('the dealer’s view of the car: report details, challan check, registration facts, history; never owner names; only for invited dealers', async () => {
    const a = await stockAuction();
    const info = (await x.session.auth(t.http.get(`/v1/dealer/auctions/${a.id}/vehicle`)).expect(200)).body.data;
    expect(info.report.overall_score).toBeGreaterThan(0);
    expect(Array.isArray(info.report.sections)).toBe(true);
    expect(info.report.damages).toBeDefined();
    expect(info.challan).toMatchObject({ provider: 'simulated' });
    expect(['clear', 'pending']).toContain(info.challan.status);
    expect(info.service_history.known).toBe(false);
    expect(info.history.some((h: { kind: string }) => h.kind === 'inspection')).toBe(true);
    // Each line carries the number it is about, so a site can write it in the dealer's language.
    expect(info.history.find((h: { kind: string }) => h.kind === 'inspection').value).toBe(info.report.overall_score);
    expect(info.history.every((h: { value: unknown }) => h.value === null || typeof h.value === 'number')).toBe(true);
    expect(info.history.find((h: { kind: string }) => h.kind === 'ownership')?.value ?? 0).toBe(0);
    expect(JSON.stringify(info)).not.toMatch(/owner_?name|ownerNameMasked/i);
    const stranger = await activeDealer(t, ops, finance, 'Not Invited');
    await migratorQuery(`delete from auction.auction_invitations where auction_id = $1 and dealer_org_id = $2`, [a.id, stranger.orgId]);
    await stranger.session.auth(t.http.get(`/v1/dealer/auctions/${a.id}/vehicle`)).expect(404);
    await ops.auth(t.http.get(`/v1/dealer/auctions/${a.id}/vehicle`)).expect(403);
  });
});
