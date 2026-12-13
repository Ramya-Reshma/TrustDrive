import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { certifiedStockCar } from './fixtures';
import { bootApp, login, loginStaff, migratorQuery, randomPhone, type Session, type TestApp } from './helpers';

/**
 * Roadmap Phase 5 load requirement: "concurrent bid load test (e.g. 50 dealers bidding in the final minute),
 * late-bid rejection". 50 active dealers each place 3 rising bids at once inside the last seconds of an
 * auction, then bid again after the deadline. Invariants are checked in the database afterwards.
 */
const DEALERS = 50;
const ROUNDS = 3;
const START = 3_00_000_00; // ₹3 L

function pct(sorted: number[], p: number) {
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)]!;
}

describe('load: 50 dealers bidding in the final minute', () => {
  let t: TestApp;
  let ops: Session;
  let qc: Session;
  const dealers: { session: Session; orgId: string }[] = [];

  beforeAll(async () => {
    t = await bootApp();
    [ops, qc] = await Promise.all([loginStaff(t, 'ops'), loginStaff(t, 'qc_reviewer')]);
    // Seed 50 active dealers with deposits directly (onboarding itself is covered by auction.test.ts).
    for (let i = 0; i < DEALERS; i++) {
      const phone = randomPhone();
      const [row] = await migratorQuery<{ org_id: string }>(
        `with u as (insert into identity.users (phone_e164) values ($1) returning id),
              pp as (insert into identity.parties (type, user_id) select 'person', id from u),
              o as (insert into identity.organisations (legal_name, trade_name, city_id, address)
                    select $2, $2, c.id, 'Load test address, Bengaluru' from vehicle.cities c where c.slug = 'bengaluru' returning id, city_id),
              op as (insert into identity.parties (type, organisation_id, display_name) select 'organisation', id, $2 from o returning id),
              m as (insert into identity.organisation_members (organisation_id, user_id, member_role) select o.id, u.id, 'owner' from o, u),
              d as (insert into identity.dealer_profiles (organisation_id, status, deposit_required_paise, operating_city_ids, applied_by)
                    select o.id, 'active', 2500000, array[o.city_id], u.id from o, u),
              ra as (insert into identity.role_assignments (user_id, role_id, scope_type, scope_id)
                     select u.id, r.id, 'organisation', o.id from u, o, identity.roles r where r.code = 'dealer_member'),
              je as (insert into finance.journal_entries (entry_number, entry_type, source_type, source_id, description, idempotency_key)
                     select 'JE-LOAD-' || substr(md5(random()::text), 1, 10), 'dealer_deposit', 'load_test', o.id, 'Load test deposit', 'load:' || o.id::text from o returning id)
         insert into finance.journal_lines (entry_id, account_code, debit_paise, credit_paise, party_id)
         select je.id, x.code, x.dr, x.cr, op.id from je, op, (values ('1110', 2500000, 0), ('2400', 0, 2500000)) as x(code, dr, cr)
         returning (select id from o) as org_id`,
        [`+91${phone}`, `Load Dealer ${i + 1}`],
      );
      dealers.push({ session: await login(t, phone), orgId: row!.org_id });
    }
  }, 180_000);
  afterAll(async () => {
    await t.close();
  });

  it('every in-time bid is accepted once, late bids are refused, invariants hold, latency stays bounded', async () => {
    const car = await certifiedStockCar(t, ops, qc);
    const a = await ops.auth(t.http.post('/v1/ops/auctions')).send({ inventory_unit_id: car.unitId, start_price_paise: START, format: 'sealed', start_at: new Date().toISOString(), duration_hours: 1 }).expect(201);
    const sched = (await ops.auth(t.http.post(`/v1/ops/auctions/${a.body.data.id}/schedule`)).send({ version: a.body.data.version }).expect(200)).body.data;
    expect(sched.invited).toBeGreaterThanOrEqual(DEALERS);
    // The final minute: the deadline is ~25 s away.
    await migratorQuery(`update auction.auctions set end_at = now() + interval '25 seconds' where id = $1`, [a.body.data.id]);

    const latencies: number[] = [];
    const statuses: number[] = [];
    let highest = 0;
    for (let r = 0; r < ROUNDS; r++) {
      const round = await Promise.all(
        dealers.map(async (d, i) => {
          const amount = START + (r * 100 + i) * 1_000_00; // whole thousands, each round well above own previous + increment
          highest = Math.max(highest, amount);
          const t0 = performance.now();
          const res = await d.session.auth(t.http.post(`/v1/dealer/auctions/${a.body.data.id}/bids`)).set('Idempotency-Key', randomUUID()).send({ amount_paise: amount });
          latencies.push(performance.now() - t0);
          return res.status;
        }),
      );
      statuses.push(...round);
    }
    expect(statuses.filter((s) => s !== 201)).toEqual([]);

    // After the deadline (database clock), every bid is refused.
    const [deadline] = await migratorQuery<{ wait: number }>(`select greatest(0, extract(epoch from end_at - now()))::float as wait from auction.auctions where id = $1`, [a.body.data.id]);
    await new Promise((res) => setTimeout(res, Math.ceil(deadline!.wait * 1000) + 500));
    const late = await Promise.all(dealers.slice(0, 20).map((d, i) => d.session.auth(t.http.post(`/v1/dealer/auctions/${a.body.data.id}/bids`)).send({ amount_paise: START + (900 + i) * 1_000_00 })));
    expect(late.every((r) => r.status === 409 && r.body.error.code === 'AUCTION_NOT_LIVE')).toBe(true);

    const [inv] = await migratorQuery<{ bids: number; active: number; dealers_with_two_active: number; late_rows: number; top: string }>(
      `select count(*)::int as bids,
              count(*) filter (where status = 'active')::int as active,
              (select count(*) from (select dealer_org_id from auction.bids where auction_id = $1 and status = 'active' group by 1 having count(*) > 1) x)::int as dealers_with_two_active,
              count(*) filter (where placed_at >= (select end_at from auction.auctions where id = $1))::int as late_rows,
              max(amount_paise) filter (where status = 'active')::text as top
         from auction.bids where auction_id = $1`,
      [a.body.data.id],
    );
    expect(inv).toEqual({ bids: DEALERS * ROUNDS, active: DEALERS, dealers_with_two_active: 0, late_rows: 0, top: String(highest) });

    const sorted = [...latencies].sort((x, y) => x - y);
    const p50 = pct(sorted, 50);
    const p95 = pct(sorted, 95);
    console.log(`bid latency over ${sorted.length} requests: p50 ${p50.toFixed(0)} ms, p95 ${p95.toFixed(0)} ms, max ${sorted.at(-1)!.toFixed(0)} ms`);
    // Generous on a developer laptop; the point is no lock pile-up or timeouts under contention.
    expect(p95).toBeLessThan(3000);
  }, 240_000);
});
