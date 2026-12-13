/**
 * DEVELOPMENT TOOL: runs a whole live auction without phones, against a running local API (and worker).
 *
 *   pnpm --filter @trust-drive/api run simulate:auction -- [--dealers 8] [--minutes 4] [--start 300000] [--unit <stock unit id>] [--api http://localhost:4000]
 *
 * It creates N demo dealers (active, ₹25,000 deposit), schedules a live auction on a ready stock car, then has the
 * dealers bid at random: some by hand, some with an auto-bid maximum. You can watch it in the back office
 * (/ops/auctions) and, signed in as one of the printed demo dealers, in the dealer portal. Leave the worker running
 * so the auction closes by itself. Refuses to run in production.
 *
 * Needs: a stock unit that is `ready` with an approved certification report (see seed:demo-stock and
 * simulate:inspection), OTP_DEV_ECHO=true, and the API running.
 */
import pg from 'pg';
import { loadRootEnv } from '../config/env';

function arg(name: string, fallback: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1]! : fallback;
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const rupees = (paise: number) => `₹${(paise / 100).toLocaleString('en-IN')}`;

interface Session {
  cookie: string;
  phone: string;
  name: string;
  orgId?: string;
}

async function http<T>(api: string, s: Session | null, method: string, path: string, body?: unknown, extra: Record<string, string> = {}): Promise<{ status: number; body: T; setCookie: string[] }> {
  const res = await fetch(`${api}/v1${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...(s ? { cookie: s.cookie } : {}), ...extra },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : null) as T, setCookie: res.headers.getSetCookie?.() ?? [] };
}

async function login(api: string, phone: string, name: string, app: 'partners' | 'admin'): Promise<Session> {
  const req = await http<{ data: { challenge_id: string; dev_code?: string } }>(api, null, 'POST', '/auth/otp/request', { phone: phone.slice(-10) });
  if (req.status !== 200 || !req.body.data.dev_code) throw new Error(`OTP request failed (${req.status}). Is OTP_DEV_ECHO=true and the API running?`);
  const ver = await http<{ data: unknown }>(api, null, 'POST', '/auth/otp/verify', { challenge_id: req.body.data.challenge_id, code: req.body.data.dev_code, client: 'web', app });
  const cookie = ver.setCookie.find((c) => c.startsWith(`td_s_${app}=`))?.split(';')[0];
  if (!cookie) throw new Error('Login failed');
  return { cookie, phone, name };
}

async function main() {
  loadRootEnv();
  if (process.env.NODE_ENV === 'production') throw new Error('simulate-auction is for development only');
  const api = arg('api', `http://localhost:${process.env.API_PORT ?? 4000}`);
  const n = Math.max(3, Number(arg('dealers', '8')));
  const minutes = Math.max(1, Number(arg('minutes', '4')));
  const startPaise = Number(arg('start', '300000')) * 100;
  const run = Date.now().toString().slice(-6);

  const db = new pg.Client({ connectionString: process.env.DATABASE_URL_MIGRATOR });
  await db.connect();
  try {
    // 1. A stock car to sell.
    const unitArg = arg('unit', '');
    const unit = await db.query<{ id: string; title: string }>(
      `select u.id, trim(concat_ws(' ', v.mfg_year::text, mk.name, md.name)) as title
         from inventory.inventory_units u join vehicle.vehicles v on v.id = u.vehicle_id
         left join vehicle.makes mk on mk.id = v.make_id left join vehicle.models md on md.id = v.model_id
        where u.status = 'ready' ${unitArg ? 'and u.id = $1' : ''}
          and exists (select 1 from inspection.inspection_reports r where r.vehicle_id = v.id and r.superseded_by is null)
          and not exists (select 1 from auction.auctions a where a.vehicle_id = v.id and a.status in ('draft','scheduled','live','closed','awaiting_seller','negotiation','awarded'))
        order by u.ready_at desc limit 1`,
      unitArg ? [unitArg] : [],
    );
    if (!unit.rows[0]) throw new Error('No ready stock car with an approved report. Run seed:demo-stock, certify it and approve the report (simulate:inspection), then try again.');
    console.log(`Car: ${unit.rows[0].title}`);

    // 2. A throwaway ops user (to create and schedule the auction) and N demo dealers with a deposit each.
    const opsPhone = `+9198${run}00`;
    await db.query(
      `with u as (insert into identity.users (phone_e164, name) values ($1, 'Auction simulator') returning id),
            p as (insert into identity.parties (type, user_id) select 'person', id from u)
       insert into identity.role_assignments (user_id, role_id, scope_type) select u.id, r.id, 'global' from u, identity.roles r where r.code = 'ops'`,
      [opsPhone],
    );
    const dealers: Session[] = [];
    for (let i = 0; i < n; i++) {
      const phone = `+9197${run}${String(i).padStart(2, '0')}`;
      const name = `Demo Dealer ${run}-${i + 1}`;
      const row = await db.query<{ org_id: string }>(
        `with u as (insert into identity.users (phone_e164, name) values ($1, $2) returning id),
              pp as (insert into identity.parties (type, user_id) select 'person', id from u),
              o as (insert into identity.organisations (legal_name, trade_name, city_id, address)
                    select $2 || ' Motors Pvt Ltd', $2, c.id, 'Demo address, Bengaluru' from vehicle.cities c where c.slug = 'bengaluru' returning id, city_id),
              op as (insert into identity.parties (type, organisation_id, display_name) select 'organisation', id, $2 from o returning id),
              m as (insert into identity.organisation_members (organisation_id, user_id, member_role) select o.id, u.id, 'owner' from o, u),
              d as (insert into identity.dealer_profiles (organisation_id, status, deposit_required_paise, operating_city_ids, applied_by)
                    select o.id, 'active', 2500000, array[o.city_id], u.id from o, u),
              ra as (insert into identity.role_assignments (user_id, role_id, scope_type, scope_id)
                     select u.id, r.id, 'organisation', o.id from u, o, identity.roles r where r.code = 'dealer_member'),
              je as (insert into finance.journal_entries (entry_number, entry_type, source_type, source_id, description, idempotency_key)
                     select 'JE-SIM-' || substr(md5(random()::text), 1, 10), 'dealer_deposit', 'simulator', o.id, 'Simulator deposit', 'sim:' || o.id::text from o returning id)
         insert into finance.journal_lines (entry_id, account_code, debit_paise, credit_paise, party_id)
         select je.id, x.code, x.dr, x.cr, op.id from je, op, (values ('1110', 2500000, 0), ('2400', 0, 2500000)) as x(code, dr, cr)
         returning (select id from o) as org_id`,
        [phone, name],
      );
      const s = await login(api, phone, name, 'partners');
      s.orgId = row.rows[0]!.org_id;
      dealers.push(s);
    }
    const ops = await login(api, opsPhone, 'Auction simulator', 'admin');

    // 3. A live auction.
    const created = await http<{ data: { id: string; version: number } }>(api, ops, 'POST', '/ops/auctions', {
      inventory_unit_id: unit.rows[0].id,
      format: 'live',
      start_price_paise: startPaise,
      start_at: new Date().toISOString(),
      duration_minutes: Math.max(10, minutes),
    });
    if (created.status !== 201) throw new Error(`Could not create the auction: ${JSON.stringify(created.body)}`);
    const auctionId = created.body.data.id;
    const sched = await http<{ data: { invited: number } }>(api, ops, 'POST', `/ops/auctions/${auctionId}/schedule`, { version: created.body.data.version });
    if (sched.status !== 200) throw new Error(`Could not schedule: ${JSON.stringify(sched.body)}`);
    console.log(`Auction ${auctionId} is live for ${sched.body.data.invited} dealers.`);
    console.log(`  Back office:  http://localhost:3000/ops/auctions/${auctionId}`);
    console.log(`  Demo dealers sign in with their phone (dev OTP is shown on screen): ${dealers.slice(0, 3).map((d) => d.phone.slice(-10)).join(', ')} …`);
    // Make the auction short, so the demo finishes: the end is moved to `minutes` from now.
    await db.query(`update auction.auctions set end_at = now() + ($2 * interval '1 minute'), hard_end_at = now() + ($2 * interval '1 minute') + interval '20 minutes' where id = $1`, [auctionId, minutes]);

    // 4. Dealers bid at random, some by hand, some with an auto-bid maximum.
    const stop = Date.now() + minutes * 60_000;
    const price = { current: startPaise };
    let bids = 0;
    const step = async (d: Session, i: number) => {
      while (Date.now() < stop) {
        await sleep(2000 + Math.random() * 9000);
        if (Date.now() >= stop) return;
        if (i % 3 === 0) {
          const max = price.current + (3 + Math.floor(Math.random() * 40)) * 100_000;
          const r = await http(api, d, 'PUT', `/dealer/auctions/${auctionId}/proxy`, { max_paise: Math.ceil(max / 100_000) * 100_000 }, { 'Idempotency-Key': crypto.randomUUID() });
          if (r.status === 200) console.log(`${d.name} sets an auto-bid`);
        } else {
          const view = await http<{ data: { min_next_bid_paise: number; current_bid_paise: number | null; bid_count: number | null; my_status: string } }>(api, d, 'GET', `/dealer/auctions/${auctionId}`);
          if (view.status !== 200) continue;
          price.current = view.body.data.current_bid_paise ?? startPaise;
          if (view.body.data.my_status === 'winning') continue;
          const amount = view.body.data.min_next_bid_paise + Math.floor(Math.random() * 3) * 100_000;
          const r = await http<{ data: { current_bid_paise: number } }>(api, d, 'POST', `/dealer/auctions/${auctionId}/bids`, { amount_paise: amount }, { 'Idempotency-Key': crypto.randomUUID() });
          if (r.status === 201) {
            bids++;
            price.current = r.body.data.current_bid_paise ?? amount;
            console.log(`${d.name} bids ${rupees(amount)} → highest ${rupees(price.current)}`);
          }
        }
      }
    };
    await Promise.all(dealers.map((d, i) => step(d, i)));

    // 5. Let the worker close it, then report.
    console.log('Bidding time is up. Waiting for the worker to close the auction…');
    for (let i = 0; i < 40; i++) {
      await sleep(3000);
      const a = await db.query<{ status: string; top: string | null; ext: number }>(`select status, (select max(amount_paise)::text from auction.bids where auction_id = $1 and status <> 'void') as top, extension_count as ext from auction.auctions where id = $1`, [auctionId]);
      const row = a.rows[0]!;
      if (!['scheduled', 'live'].includes(row.status)) {
        console.log(`Closed: ${row.status}. Top bid ${row.top ? rupees(Number(row.top)) : 'none'}. ${bids} manual bids placed, extended ${row.ext}×.`);
        console.log('As ops you can now accept or reject the top bid in the back office, then follow it on the post-win board.');
        return;
      }
    }
    console.log('The auction is still open: is the worker running? (pnpm dev:worker)');
  } finally {
    await db.end();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
