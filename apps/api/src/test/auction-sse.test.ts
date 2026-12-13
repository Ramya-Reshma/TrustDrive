import { APPS, sessionCookieName } from '@trust-drive/domain';
import { randomUUID } from 'node:crypto';
import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AuctionsService } from '../auction/auctions.service';
import { activeDealer, certifiedStockCar, evaluatedCase, setVehicleYear, type ActiveDealer } from './fixtures';
import { bootApp, loginStaff, migratorQuery, type Session, type TestApp } from './helpers';

const L = (lakh: number) => Math.round(lakh * 1_00_000_00);

interface Stream {
  events: { type: string; [k: string]: unknown }[];
  raw: () => string;
  status: () => number;
  waitFor: (pred: (e: { type: string; [k: string]: unknown }) => boolean, ms?: number) => Promise<{ type: string; [k: string]: unknown }>;
  close: () => void;
}

/** Like a browser's EventSource: every site cookie on the host and no X-TD-App header, so the route picks the cookie. */
const allCookies = (s: Session) => APPS.filter((a) => s.tokens[a]).map((a) => `${sessionCookieName(a)}=${s.tokens[a]}`).join('; ');

/** A minimal Server-Sent Events client for the tests. */
function openStream(t: TestApp, path: string, session: Session): Promise<Stream> {
  const port = (t.app.getHttpServer().address() as { port: number }).port;
  const events: Stream['events'] = [];
  let raw = '';
  let status = 0;
  return new Promise((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port, path, headers: { Cookie: allCookies(session), Accept: 'text/event-stream' } }, (res) => {
      status = res.statusCode ?? 0;
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => {
        raw += chunk;
        for (const block of chunk.split('\n\n')) {
          const line = block.split('\n').find((l) => l.startsWith('data:'));
          if (line) events.push(JSON.parse(line.slice(5).trim()));
        }
      });
      const s: Stream = {
        events,
        raw: () => raw,
        status: () => status,
        close: () => req.destroy(),
        waitFor: async (pred, ms = 6000) => {
          const until = Date.now() + ms;
          let from = 0;
          for (;;) {
            for (; from < events.length; from++) if (pred(events[from]!)) return events[from]!;
            if (Date.now() > until) throw new Error(`Timed out waiting for an event; got ${JSON.stringify(events)}`);
            await new Promise((r) => setTimeout(r, 25));
          }
        },
      };
      if (status !== 200) {
        resolve(s);
        return;
      }
      // Resolve once the server has said hello (the LISTEN is active by then).
      const wait = setInterval(() => {
        if (events.some((e) => e.type === 'hello')) {
          clearInterval(wait);
          resolve(s);
        }
      }, 20);
    });
    req.on('error', (err) => {
      if ((err as NodeJS.ErrnoException).code !== 'ECONNRESET') reject(err);
    });
  });
}

/** Real-time updates: SSE per audience, fed by PostgreSQL LISTEN/NOTIFY across two API instances. */
describe('live updates over SSE (auction v2, step 7)', () => {
  let t1: TestApp; // takes the bids
  let t2: TestApp; // serves the streams: a different API instance
  let ops1: Session;
  let ops2: Session;
  let qc: Session;
  let pricing: Session;
  let admin: Session;
  let finance: Session;
  let x: ActiveDealer;
  let y: ActiveDealer;
  let z: ActiveDealer;
  const open: Stream[] = [];

  beforeAll(async () => {
    t1 = await bootApp();
    t2 = await bootApp();
    [ops1, qc, pricing, admin, finance] = await Promise.all([loginStaff(t1, 'ops'), loginStaff(t1, 'qc_reviewer'), loginStaff(t1, 'pricing_manager'), loginStaff(t1, 'admin'), loginStaff(t1, 'finance')]);
    ops2 = await loginStaff(t2, 'ops');
    x = await activeDealer(t1, ops1, finance, 'Xylo Streams');
    y = await activeDealer(t1, ops1, finance, 'Yamuna Streams');
    z = await activeDealer(t1, ops1, finance, 'Zed Streams');
    await migratorQuery(`update identity.dealer_profiles set buying_limit_multiplier = 200 where organisation_id = any($1::uuid[])`, [[x.orgId, y.orgId, z.orgId]]);
  });
  afterAll(async () => {
    for (const s of open) s.close();
    await t1.close();
    await t2.close();
  });

  async function liveAuction() {
    const car = await certifiedStockCar(t1, ops1, qc);
    const created = await ops1.auth(t1.http.post('/v1/ops/auctions')).send({ inventory_unit_id: car.unitId, format: 'live', start_price_paise: L(3), start_at: new Date().toISOString(), duration_minutes: 30 }).expect(201);
    const s = await ops1.auth(t1.http.post(`/v1/ops/auctions/${created.body.data.id}/schedule`)).send({ version: created.body.data.version }).expect(200);
    return s.body.data as { id: string };
  }
  const bid = (d: ActiveDealer, id: string, amount: number) => d.session.auth(t1.http.post(`/v1/dealer/auctions/${id}/bids`)).set('Idempotency-Key', randomUUID()).send({ amount_paise: amount });
  const stream = async (t: TestApp, path: string, s: Session) => {
    const st = await openStream(t, path, s);
    open.push(st);
    return st;
  };

  it('a bid taken by one API instance reaches subscribers on the other, each with their own view', async () => {
    const auc = await liveAuction();
    const sx = await stream(t2, `/v1/dealer/auctions/stream?ids=${auc.id}`, x.session);
    const sz = await stream(t2, `/v1/dealer/auctions/stream?ids=${auc.id}`, z.session);
    expect(sx.status()).toBe(200);

    await bid(y, auc.id, L(3)).expect(201);
    const ex = await sx.waitFor((e) => e.type === 'bid_placed');
    expect(ex).toMatchObject({ auction_id: auc.id, current_bid_paise: L(3), bid_count: 1, bidder_count: 1, my_status: 'not_bidding', min_next_bid_paise: L(3.02) });
    expect(typeof ex.server_time).toBe('string');

    await bid(x, auc.id, L(3.02)).expect(201);
    const winning = await sx.waitFor((e) => e.type === 'bid_placed' && e.current_bid_paise === L(3.02));
    expect(winning).toMatchObject({ my_status: 'winning', bid_count: 2 });
    const zs = await sz.waitFor((e) => e.type === 'bid_placed' && e.current_bid_paise === L(3.02));
    expect(zs).toMatchObject({ my_status: 'not_bidding' });

    // Raw bytes on the wire: no other dealer's id or name, and no private maximum.
    for (const [s, others] of [[sx, [y, z]], [sz, [x, y]]] as const) {
      for (const o of others) {
        expect(s.raw()).not.toContain(o.orgId);
        expect(s.raw()).not.toContain(o.name);
      }
    }
  });

  it('a refused bid sends nothing; an auto-bid step and an anti-sniping extension do', async () => {
    const auc = await liveAuction();
    const sx = await stream(t2, `/v1/dealer/auctions/stream?ids=${auc.id}`, x.session);
    const so = await stream(t2, `/v1/ops/auctions/${auc.id}/stream`, ops2);
    await bid(y, auc.id, L(2)).expect(422); // below the start price: rolled back
    await new Promise((r) => setTimeout(r, 400));
    expect(sx.events.filter((e) => e.type === 'bid_placed')).toHaveLength(0);

    // Y's auto-bid secret maximum, then X outbids by hand: Y answers automatically, X's stream says outbid.
    await y.session.auth(t1.http.put(`/v1/dealer/auctions/${auc.id}/proxy`)).set('Idempotency-Key', randomUUID()).send({ max_paise: L(4.37) }).expect(200);
    await migratorQuery(`update auction.auctions set end_at = now() + interval '50 seconds' where id = $1`, [auc.id]);
    await bid(x, auc.id, L(3.5)).expect(201);
    const out = await sx.waitFor((e) => e.type === 'bid_placed' && e.my_status === 'outbid');
    expect(out).toMatchObject({ current_bid_paise: L(3.52) });
    const ext = await sx.waitFor((e) => e.type === 'extended');
    expect(ext).toMatchObject({ auction_id: auc.id, extension_count: 1 });
    expect(sx.raw()).not.toContain(String(L(4.37)));
    expect(sx.raw()).not.toContain(y.orgId);

    // Staff see names and auto-bid steps.
    const manual = await so.waitFor((e) => e.type === 'bid_placed' && e.dealer === 'Xylo Streams');
    expect(manual).toMatchObject({ source: 'manual', amount_paise: L(3.5) });
    const auto = await so.waitFor((e) => e.type === 'bid_placed' && e.dealer === 'Yamuna Streams' && e.source === 'auto' && e.amount_paise === L(3.52));
    expect(auto).toBeTruthy();
    expect(so.raw()).not.toContain(String(L(4.37))); // even staff streams do not carry the maximum
  });

  it('closing sends closed and result events; the seller sees price and count, never a dealer', async () => {
    const ec = await evaluatedCase(t1, ops1, qc);
    await setVehicleYear(t1, ops1, ec.vehicleId, 2010);
    const v = await pricing.auth(t1.http.post(`/v1/ops/cases/${ec.caseId}/valuations`)).send({ retail_estimate_paise: L(4.2) }).expect(201);
    const d = await admin.auth(t1.http.post(`/v1/ops/cases/${ec.caseId}/route-decisions`)).send({ case_version: v.body.data.case_version, route: 'dealer_auction' }).expect(201);
    expect(d.body.data).toBeTruthy();
    const created = await ops1.auth(t1.http.post('/v1/ops/auctions')).send({ case_id: ec.caseId, format: 'live', start_price_paise: L(3), start_at: new Date().toISOString(), duration_minutes: 30 }).expect(201);
    const auc = (await ops1.auth(t1.http.post(`/v1/ops/auctions/${created.body.data.id}/schedule`)).send({ version: created.body.data.version }).expect(200)).body.data as { id: string };

    const seller = await stream(t2, `/v1/me/auctions/${auc.id}/stream`, ec.seller);
    const sx = await stream(t2, `/v1/dealer/auctions/stream?ids=${auc.id}`, x.session);
    const sy = await stream(t2, `/v1/dealer/auctions/stream?ids=${auc.id}`, y.session);
    await bid(x, auc.id, L(3.1)).expect(201);
    await bid(y, auc.id, L(3.2)).expect(201);
    const sb = await seller.waitFor((e) => e.type === 'bid_placed' && e.top_bid_paise === L(3.2));
    expect(sb).toMatchObject({ bid_count: 2 });
    expect(seller.raw()).not.toContain(x.orgId);
    expect(seller.raw()).not.toContain('Xylo');
    expect(seller.raw()).not.toContain('Yamuna');

    await migratorQuery(`update auction.auctions set start_at = now() - interval '1 hour', end_at = now() - interval '1 second' where id = $1`, [auc.id]);
    await t2.app.get(AuctionsService).closeDue();
    for (const s of [sx, sy, seller]) await s.waitFor((e) => e.type === 'closed' && e.status === 'awaiting_seller');
    // The seller accepts: X and Y hear the outcome (Y won).
    const [u] = await migratorQuery<{ phone_e164: string }>(`select phone_e164 from identity.users where id = $1`, [ec.seller.userId]);
    expect(u).toBeTruthy();
    await migratorQuery(`update identity.otp_challenges set created_at = created_at - interval '1 minute' where phone_e164 = $1`, [u!.phone_e164]);
    const code = await ec.seller.auth(t1.http.post(`/v1/me/auctions/${auc.id}/accept-code`)).expect(200);
    await ec.seller.auth(t1.http.post(`/v1/me/auctions/${auc.id}/accept`)).send({ challenge_id: code.body.data.challenge_id, code: code.body.data.dev_code }).expect(200);
    expect(await sy.waitFor((e) => e.type === 'result')).toMatchObject({ outcome: 'won' });
    expect(await sx.waitFor((e) => e.type === 'result')).toMatchObject({ outcome: 'lost' });
    await seller.waitFor((e) => e.type === 'result' && e.status === 'awarded');
  });

  it('streams need the right to watch: signed in, invited, staff for the monitor, the seller for their own car', async () => {
    const auc = await liveAuction();
    const anon = await openStream(t2, `/v1/dealer/auctions/stream?ids=${auc.id}`, { userId: '', tokens: {} as Session['tokens'], auth: (r) => r, as: () => (r) => r });
    open.push(anon);
    expect(anon.status()).toBe(401);
    const asDealer = await stream(t2, `/v1/ops/auctions/${auc.id}/stream`, x.session);
    expect(asDealer.status()).toBe(403);
    const asSellerOfNothing = await stream(t2, `/v1/me/auctions/${auc.id}/stream`, x.session);
    expect(asSellerOfNothing.status()).toBe(404);
    const noIds = await stream(t2, '/v1/dealer/auctions/stream', x.session);
    expect(noIds.status()).toBe(422);
  });
});
