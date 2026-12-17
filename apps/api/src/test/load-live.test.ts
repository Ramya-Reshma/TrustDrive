import { randomUUID } from 'node:crypto';
import { Agent } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { incrementFor } from '@trust-drive/domain';
import request from 'supertest';
import { certifiedStockCar } from './fixtures';
import { bootApp, login, loginStaff, migratorQuery, randomPhone, type Session, type TestApp } from './helpers';

/**
 * Load: live auctions under pressure (auction v2, step 17).
 *  A. 200 dealers, manual and auto-bid, bidding through the final window of one auction: nothing lost or doubled, the
 *     right winner, anti-sniping within its limits, no late bid. Run twice: spread over the window (the real shape of a
 *     final 2 minutes, compressed 3×) with the p95 target asserted, and as a one-second burst (a stress test: correctness
 *     is asserted, latency is reported; 200 bids on one auction queue on its row lock by design).
 *  B. 20 auctions of a run at once, each with its own bidders: no bid crosses into another auction.
 * Latency is measured from the moment each request is actually sent. Everything runs in one Node process with the client,
 * so these numbers are conservative: a real client is on another machine.
 */
const DEALERS = 200;
const PARALLEL = 20;
const START = 3_00_000_00; // ₹3 L
// GitHub's shared computers vary a lot (603 ms on a slow day), so there this limit only catches something badly wrong.
const P95_TARGET_MS = process.env.CI ? 3_000 : 300;

/** What a real client learns from the live stream: the price to beat. Here: from the refusals ("at least ₹3,02,000") and our own accepted bids. */
const known = new Map<string, number>();
const minFrom = (message: string | undefined) => (message ? Number(message.replace(/[^\d]/g, '').slice(0)) * 100 : undefined);
const learn = (auctionId: string, res: { status: number; body: { error?: { message?: string } } }, amount: number) => {
  if (res.status === 422) known.set(auctionId, Math.max(known.get(auctionId) ?? 0, minFrom(res.body?.error?.message) ?? 0));
  else if (res.status === 201) known.set(auctionId, Math.max(known.get(auctionId) ?? 0, amount + incrementFor(amount)));
};

function pct(sorted: number[], p: number) {
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)]!;
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('load: live auctions', () => {
  let t: TestApp;
  let ops: Session;
  let qc: Session;
  const dealers: { session: Session; orgId: string }[] = [];
  const agent = new Agent({ keepAlive: true, maxSockets: 512 });
  let base: ReturnType<typeof request>;

  beforeAll(async () => {
    t = await bootApp();
    const port = (t.app.getHttpServer().address() as { port: number }).port;
    base = request(`http://127.0.0.1:${port}`);
    [ops, qc] = await Promise.all([loginStaff(t, 'ops'), loginStaff(t, 'qc_reviewer')]);
    for (let i = 0; i < DEALERS; i++) {
      const phone = randomPhone();
      const [row] = await migratorQuery<{ org_id: string }>(
        `with u as (insert into identity.users (phone_e164) values ($1) returning id),
              pp as (insert into identity.parties (type, user_id) select 'person', id from u),
              o as (insert into identity.organisations (legal_name, trade_name, city_id, address)
                    select $2, $2, c.id, 'Load test address, Bengaluru' from vehicle.cities c where c.slug = 'bengaluru' returning id, city_id),
              op as (insert into identity.parties (type, organisation_id, display_name) select 'organisation', id, $2 from o returning id),
              m as (insert into identity.organisation_members (organisation_id, user_id, member_role) select o.id, u.id, 'owner' from o, u),
              d as (insert into identity.dealer_profiles (organisation_id, status, deposit_required_paise, operating_city_ids, applied_by, buying_limit_multiplier)
                    select o.id, 'active', 2500000, array[o.city_id], u.id, 100 from o, u),
              ra as (insert into identity.role_assignments (user_id, role_id, scope_type, scope_id)
                     select u.id, r.id, 'organisation', o.id from u, o, identity.roles r where r.code = 'dealer_member'),
              je as (insert into finance.journal_entries (entry_number, entry_type, source_type, source_id, description, idempotency_key)
                     select 'JE-LV-' || substr(md5(random()::text), 1, 10), 'dealer_deposit', 'load_test', o.id, 'Load test deposit', 'loadlive:' || o.id::text from o returning id)
         insert into finance.journal_lines (entry_id, account_code, debit_paise, credit_paise, party_id)
         select je.id, x.code, x.dr, x.cr, op.id from je, op, (values ('1110', 2500000, 0), ('2400', 0, 2500000)) as x(code, dr, cr)
         returning (select id from o) as org_id`,
        [`+91${phone}`, `Live Load ${i + 1}`],
      );
      dealers.push({ session: await login(t, phone), orgId: row!.org_id });
    }
  }, 600_000);
  afterAll(async () => {
    agent.destroy();
    await t.close();
  });

  const post = (path: string, s: Session, body: unknown) => s.auth(base.post(path).agent(agent)).set('Idempotency-Key', randomUUID()).send(body as object);
  const put = (path: string, s: Session, body: unknown) => s.auth(base.put(path).agent(agent)).set('Idempotency-Key', randomUUID()).send(body as object);

  async function liveAuction(extra: Record<string, unknown> = {}) {
    const car = await certifiedStockCar(t, ops, qc);
    const created = await ops.auth(t.http.post('/v1/ops/auctions')).send({ inventory_unit_id: car.unitId, format: 'live', start_price_paise: START, start_at: new Date().toISOString(), duration_minutes: 30, ...extra }).expect(201);
    const s = await ops.auth(t.http.post(`/v1/ops/auctions/${created.body.data.id}/schedule`)).send({ version: created.body.data.version }).expect(200);
    expect(s.body.data.invited).toBeGreaterThanOrEqual(DEALERS);
    return s.body.data.id as string;
  }

  /** The invariants every live auction must satisfy afterwards. */
  async function invariants(auctionId: string) {
    const [a] = await migratorQuery<{ end_at: Date; hard_end_at: Date; extension_count: number; max_extensions: number }>(`select end_at, hard_end_at, extension_count, max_extensions from auction.auctions where id = $1`, [auctionId]);
    expect(a!.extension_count).toBeLessThanOrEqual(a!.max_extensions);
    expect(a!.end_at.getTime()).toBeLessThanOrEqual(a!.hard_end_at.getTime());
    const bids = await migratorQuery<{ dealer_org_id: string; amount: string; status: string; source: string; late: boolean }>(
      `select dealer_org_id, amount_paise::text as amount, status, source, (placed_at >= (select end_at from auction.auctions where id = $1)) as late from auction.bids where auction_id = $1 order by placed_at, id`,
      [auctionId],
    );
    expect(bids.some((b) => b.late)).toBe(false); // nothing was accepted after the (final) end
    const amounts = bids.map((b) => Number(b.amount));
    for (let i = 1; i < amounts.length; i++) expect(amounts[i]!).toBeGreaterThan(amounts[i - 1]!); // a strictly rising price, in the order bids were taken
    const active = bids.filter((b) => b.status === 'active');
    expect(new Set(active.map((b) => b.dealer_org_id)).size).toBe(active.length); // one current bid per dealer
    return { bids, amounts, top: Math.max(0, ...amounts) };
  }

  async function scenarioA(label: string, spreadMs: number, p95Limit: number) {
    const auctionId = await liveAuction();
    // The final window: anti-sniping is in play throughout (extensions are 30 s here so the test does not wait minutes).
    await migratorQuery(`update auction.auctions set end_at = now() + (${Math.ceil(spreadMs / 1000) + 5} * interval '1 second'), extension_seconds = 30 where id = $1`, [auctionId]);

    const latencies: number[] = [];
    const statuses = new Map<number, number>();
    const record = (s: number) => statuses.set(s, (statuses.get(s) ?? 0) + 1);
    const accepted: { i: number; amount: number }[] = [];
    const proxies = new Map<number, number>(); // dealer index → maximum

    // Half set an auto-bid maximum (spread between ₹3.2 L and ₹6.5 L); half bid by hand in rounds.
    const work = dealers.map(async (d, i) => {
      await sleep(Math.floor(Math.random() * Math.max(600, spreadMs * 0.5)));
      if (i % 2 === 0) {
        const max = START + (20 + ((i * 37) % 330)) * 1_000_00;
        const t0 = performance.now();
        const res = await put(`/v1/dealer/auctions/${auctionId}/proxy`, d.session, { max_paise: max });
        latencies.push(performance.now() - t0);
        record(res.status);
        if (res.status === 200) proxies.set(i, max);
        return;
      }
      for (let r = 0; r < 3; r++) {
        // Bid just above the price we know: many will lose the race, and that is allowed. Never a server error.
        const next = known.get(auctionId) ?? START;
        const amount = next + (i % 5) * incrementFor(next);
        const t0 = performance.now();
        const res = await post(`/v1/dealer/auctions/${auctionId}/bids`, d.session, { amount_paise: amount });
        latencies.push(performance.now() - t0);
        learn(auctionId, res, amount);
        record(res.status);
        if (res.status === 201) accepted.push({ i, amount });
        await sleep(Math.floor(Math.random() * Math.max(400, spreadMs * 0.25)));
      }
    });
    await Promise.all(work);

    // No server errors, ever. Only accepted (201/200) or an honest refusal (too low, already highest, closed).
    const bad = [...statuses.entries()].filter(([s]) => ![200, 201, 409, 422].includes(s));
    expect(bad).toEqual([]);
    const { bids, top } = await invariants(auctionId);

    // Nothing lost, nothing doubled: every accepted manual bid is one row, and nothing else is a manual row.
    const manualRows = bids.filter((b) => b.source === 'manual').length;
    expect(manualRows).toBe(accepted.length);
    // The right winner: nobody holding a maximum that could still beat the final price was left behind.
    const finalTop = top;
    const [winner] = await migratorQuery<{ dealer_org_id: string }>(`select dealer_org_id from auction.bids where auction_id = $1 and status = 'active' order by amount_paise desc, placed_at limit 1`, [auctionId]);
    for (const [i, max] of proxies) {
      if (dealers[i]!.orgId === winner!.dealer_org_id) continue;
      expect(max).toBeLessThan(finalTop + incrementFor(finalTop));
    }

    // After the final end, every bid is refused by the database clock.
    const [end] = await migratorQuery<{ wait: number }>(`select greatest(0, extract(epoch from end_at - now()))::float as wait from auction.auctions where id = $1`, [auctionId]);
    await sleep(Math.ceil(end!.wait * 1000) + 600);
    const late = await Promise.all(dealers.slice(0, 20).map((d) => post(`/v1/dealer/auctions/${auctionId}/bids`, d.session, { amount_paise: finalTop + 50_000_00 })));
    expect(late.every((r) => r.status === 409 && r.body.error.code === 'AUCTION_NOT_LIVE')).toBe(true);
    await invariants(auctionId);

    const sorted = [...latencies].sort((a, b) => a - b);
    const p50 = pct(sorted, 50);
    const p95 = pct(sorted, 95);
    console.log(`A (${label}): ${sorted.length} writes from ${DEALERS} dealers, ${[...statuses.entries()].map(([s, n]) => `${s}×${n}`).join(' ')}; accepted manual ${accepted.length}, auto steps ${bids.filter((b) => b.source === 'auto').length}; latency p50 ${p50.toFixed(0)} ms, p95 ${p95.toFixed(0)} ms, max ${sorted.at(-1)!.toFixed(0)} ms`);
    expect(p95).toBeLessThan(p95Limit);
  }

  it(`A1: 200 dealers spread over the final window: p95 bid latency under ${P95_TARGET_MS} ms`, () => scenarioA('spread over the window', 40_000, P95_TARGET_MS), 400_000);
  it('A2: the same 200 dealers in a one-second burst: correct, and latency reported', () => scenarioA('one-second burst', 600, 15_000), 400_000);

  it('B: 20 auctions of a run at once, each with its own bidders', async () => {
    const run = (await ops.auth(t.http.post('/v1/ops/auction-runs')).send({ name: 'Load run', starts_at: new Date().toISOString(), stagger_seconds: 0 }).expect(201)).body.data;
    let view = run;
    for (let i = 0; i < PARALLEL; i++) {
      const car = await certifiedStockCar(t, ops, qc);
      view = (await ops.auth(t.http.post(`/v1/ops/auction-runs/${run.id}/auctions`)).send({ inventory_unit_id: car.unitId, start_price_paise: START }).expect(201)).body.data;
    }
    const sched = (await ops.auth(t.http.post(`/v1/ops/auction-runs/${run.id}/schedule`)).send({ version: view.version }).expect(200)).body.data;
    expect(sched.failed).toEqual([]);
    const ids = (sched.run.auctions as { id: string }[]).map((a) => a.id);
    expect(ids).toHaveLength(PARALLEL);
    await migratorQuery(`update auction.auctions set end_at = now() + interval '45 seconds', extension_seconds = 30 where run_id = $1`, [run.id]);

    const latencies: number[] = [];
    const acceptedBy = new Map<string, number>(ids.map((id) => [id, 0]));
    const bad: number[] = [];
    await Promise.all(
      ids.map(async (auctionId, k) => {
        const group = dealers.slice(k * 10, k * 10 + 10); // ten bidders per car
        await Promise.all(
          group.map(async (d, j) => {
            for (let r = 0; r < 4; r++) {
              await sleep(Math.floor(Math.random() * 6000));
              const next = known.get(auctionId) ?? START;
              const amount = next + j * incrementFor(next);
              const t0 = performance.now();
              const res = await post(`/v1/dealer/auctions/${auctionId}/bids`, d.session, { amount_paise: amount });
              latencies.push(performance.now() - t0);
              learn(auctionId, res, amount);
              if (![201, 409, 422].includes(res.status)) bad.push(res.status);
              if (res.status === 201) acceptedBy.set(auctionId, (acceptedBy.get(auctionId) ?? 0) + 1);
            }
          }),
        );
      }),
    );
    expect(bad).toEqual([]);
    let total = 0;
    for (const [k, auctionId] of ids.entries()) {
      const { bids } = await invariants(auctionId);
      expect(bids.length).toBe(acceptedBy.get(auctionId)); // every accepted bid, once
      // Only this car's ten bidders ever appear in it.
      const allowed = new Set(dealers.slice(k * 10, k * 10 + 10).map((d) => d.orgId));
      expect(bids.every((b) => allowed.has(b.dealer_org_id))).toBe(true);
      total += bids.length;
    }
    const sorted = [...latencies].sort((a, b) => a - b);
    console.log(`B: ${PARALLEL} auctions in parallel, ${total} bids accepted, latency p50 ${pct(sorted, 50).toFixed(0)} ms, p95 ${pct(sorted, 95).toFixed(0)} ms, max ${sorted.at(-1)!.toFixed(0)} ms`);
    expect(pct(sorted, 95)).toBeLessThan(P95_TARGET_MS);
  }, 600_000);
});
