import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AuctionsService } from '../auction/auctions.service';
import { InvoicesService } from '../finance/invoices.service';
import { NotificationCenter } from '../notify/center.module';
import { activeDealer, certifiedStockCar, drainOutbox, evaluatedCase, type ActiveDealer } from './fixtures';
import { bootApp, login, loginStaff, migratorQuery, randomPhone, type Session, type TestApp } from './helpers';

interface Invoice {
  id: string;
  invoice_number: string;
  kind: string;
  amount_paise: number;
  paid_paise: number;
  balance_paise: number;
  status: string;
  overdue: boolean;
  payments: { amount_paise: number; reference: string }[];
}

describe('notification centre and invoices (Phase 9)', () => {
  let t: TestApp;
  let ops: Session;
  let qc: Session;
  let finance: Session;

  beforeAll(async () => {
    t = await bootApp();
    [ops, qc, finance] = await Promise.all([loginStaff(t, 'ops'), loginStaff(t, 'qc_reviewer'), loginStaff(t, 'finance')]);
  });
  afterAll(async () => {
    await t.close();
  });

  async function scheduledAuction() {
    const car = await certifiedStockCar(t, ops, qc);
    const a = await ops.auth(t.http.post('/v1/ops/auctions')).send({ inventory_unit_id: car.unitId, start_price_paise: 40000000, format: 'sealed', start_at: new Date().toISOString(), duration_hours: 2 }).expect(201);
    await ops.auth(t.http.post(`/v1/ops/auctions/${a.body.data.id}/schedule`)).send({ version: a.body.data.version }).expect(200);
    return a.body.data.id as string;
  }

  async function sellTo(dealer: ActiveDealer, auctionId: string, amount: number) {
    await dealer.session.auth(t.http.post(`/v1/dealer/auctions/${auctionId}/bids`)).set('Idempotency-Key', randomUUID()).send({ amount_paise: amount }).expect(201);
    await migratorQuery(`update auction.auctions set start_at = now() - interval '3 hours', end_at = now() - interval '1 second' where id = $1`, [auctionId]);
    await t.app.get(AuctionsService).tick();
    const acc = (await ops.auth(t.http.post(`/v1/ops/auctions/${auctionId}/accept`)).expect(200)).body.data;
    await dealer.session.auth(t.http.post(`/v1/dealer/auctions/${auctionId}/confirm`)).expect(200);
    await ops.auth(t.http.post(`/v1/ops/auctions/${auctionId}/complete`)).send({ version: acc.version, handover_km: 42200, payment_reference: `HND${randomUUID().slice(0, 8)}` }).expect(200);
  }

  it('a stock sale issues a fee invoice and a vehicle invoice; receipts pay them; overdue invoices block bidding', async () => {
    const dealer = await activeDealer(t, ops, finance, 'Invoicia');
    const first = await scheduledAuction();
    const second = await scheduledAuction(); // invited while the dealer is in good standing
    await sellTo(dealer, first, 50000000);

    const mine = (await dealer.session.auth(t.http.get('/v1/me/invoices')).expect(200)).body.data as Invoice[];
    const fee = mine.find((i) => i.kind === 'dealer_fee')!;
    const car = mine.find((i) => i.kind === 'vehicle_sale')!;
    expect(fee).toMatchObject({ status: 'issued', paid_paise: 0, overdue: false });
    expect(car).toMatchObject({ status: 'issued', amount_paise: 50000000, balance_paise: 50000000 });
    expect(fee.invoice_number).toMatch(/^INV/);

    // Someone else cannot read it; finance can.
    const stranger = await login(t, randomPhone());
    await stranger.auth(t.http.get(`/v1/me/invoices/${car.id}`)).expect(404);
    await finance.auth(t.http.get(`/v1/ops/invoices/${car.id}`)).expect(200);
    await stranger.auth(t.http.get('/v1/ops/invoices')).expect(403);

    // Every dealer member is told, in the inbox.
    await drainOutbox(t);
    const inbox = (await dealer.session.auth(t.http.get('/v1/me/notifications')).expect(200)).body.data;
    expect(inbox.items.filter((n: { title: string }) => n.title.startsWith('Invoice ')).length).toBe(2);

    // A dealer receipt for the car pays the vehicle invoice (FIFO); partial first.
    await finance.auth(t.http.post(`/v1/ops/dealers/${dealer.orgId}/receipts`)).send({ purpose: 'vehicle_payment', amount_paise: 20000000, bank_reference: `VP${randomUUID().slice(0, 10)}` }).expect(201);
    let c = (await dealer.session.auth(t.http.get(`/v1/me/invoices/${car.id}`)).expect(200)).body.data as Invoice;
    expect(c).toMatchObject({ status: 'issued', paid_paise: 20000000, balance_paise: 30000000 });
    await finance.auth(t.http.post(`/v1/ops/dealers/${dealer.orgId}/receipts`)).send({ purpose: 'vehicle_payment', amount_paise: 30000000, bank_reference: `VP${randomUUID().slice(0, 10)}` }).expect(201);
    c = (await dealer.session.auth(t.http.get(`/v1/me/invoices/${car.id}`)).expect(200)).body.data as Invoice;
    expect(c).toMatchObject({ status: 'paid', balance_paise: 0 });
    expect(c.payments).toHaveLength(2);

    // The fee goes overdue: the dealer is told once (not again the same day) and may not bid.
    await migratorQuery(`update finance.invoices set due_at = now() - interval '1 day' where id = $1`, [fee.id]);
    const me = (await dealer.session.auth(t.http.get('/v1/me/dealer')).expect(200)).body.data;
    expect(me.eligible_reasons.join(' ')).toMatch(/Overdue invoices/);
    const blocked = await dealer.session.auth(t.http.post(`/v1/dealer/auctions/${second}/bids`)).send({ amount_paise: 45000000 });
    expect(blocked.status).toBe(403);
    expect(blocked.body.error.code).toBe('DEALER_NOT_ELIGIBLE');

    const invoices = t.app.get(InvoicesService);
    expect(await invoices.remindOverdue()).toBeGreaterThanOrEqual(1);
    await invoices.remindOverdue();
    await drainOutbox(t);
    const [sent] = await migratorQuery<{ in_app: number; sms: number }>(
      `select count(*) filter (where channel = 'in_app')::int as in_app, count(*) filter (where channel = 'sms')::int as sms
         from notify.notifications where template_code = 'invoice.overdue' and recipient_user_id = $1`,
      [dealer.session.userId],
    );
    expect(sent!.in_app).toBe(1);
    expect(sent!.sms).toBe(1); // essential: also by SMS

    // Finance records the fee payment against the invoice itself; bidding opens again.
    await finance.auth(t.http.post(`/v1/ops/invoices/${fee.id}/payments`)).send({ amount_paise: fee.amount_paise + 1, bank_reference: `FEE${randomUUID().slice(0, 8)}` }).expect(422);
    const paid = (await finance.auth(t.http.post(`/v1/ops/invoices/${fee.id}/payments`)).send({ amount_paise: fee.amount_paise, bank_reference: `FEE${randomUUID().slice(0, 8)}` }).expect(200)).body.data as Invoice;
    expect(paid).toMatchObject({ status: 'paid', overdue: false });
    await finance.auth(t.http.post(`/v1/ops/invoices/${fee.id}/payments`)).send({ amount_paise: 100, bank_reference: `FEE${randomUUID().slice(0, 8)}` }).expect(409);
    await dealer.session.auth(t.http.post(`/v1/dealer/auctions/${second}/bids`)).set('Idempotency-Key', randomUUID()).send({ amount_paise: 45000000 }).expect(201);

    // Ledger and invoices agree: nothing owed on 1310 for this dealer.
    const [bal] = await migratorQuery<{ owed: string }>(
      `select coalesce(sum(l.debit_paise - l.credit_paise), 0)::text as owed from finance.journal_lines l join identity.parties p on p.id = l.party_id where p.organisation_id = $1 and l.account_code = '1310'`,
      [dealer.orgId],
    );
    expect(bal!.owed).toBe('0');
  }, 120_000);

  it('preferences choose WhatsApp or SMS; in-app is always on; essential messages always go by SMS', async () => {
    const phone = randomPhone();
    const person = await login(t, phone);
    const [u] = await migratorQuery<{ id: string }>(`select id from identity.users where phone_e164 = $1`, [`+91${phone}`]);
    expect((await person.auth(t.http.get('/v1/me/notification-preferences')).expect(200)).body.data).toEqual({ whatsapp: true, sms: true, in_app: true });

    const center = t.app.get(NotificationCenter);
    const channels = async (key: string) =>
      (await migratorQuery<{ channel: string }>(`select channel from notify.notifications where dedupe_key like $1 order by channel`, [`${key}:%`])).map((r) => r.channel);
    const msg = (essential: boolean) => [{ userId: u!.id, category: 'account' as const, title: 'Hello', body: 'Test', link: null, essential }];

    const k1 = `test.default:${randomUUID()}`;
    await center.send(t.db, k1, msg(false));
    expect(await channels(k1)).toEqual(['in_app', 'whatsapp']);

    await person.auth(t.http.put('/v1/me/notification-preferences')).send({ whatsapp: false, sms: true }).expect(200);
    const k2 = `test.sms:${randomUUID()}`;
    await center.send(t.db, k2, msg(false));
    expect(await channels(k2)).toEqual(['in_app', 'sms']);

    await person.auth(t.http.put('/v1/me/notification-preferences')).send({ whatsapp: false, sms: false }).expect(200);
    const k3 = `test.quiet:${randomUUID()}`;
    await center.send(t.db, k3, msg(false));
    expect(await channels(k3)).toEqual(['in_app']);
    const k4 = `test.essential:${randomUUID()}`;
    await center.send(t.db, k4, msg(true));
    expect(await channels(k4)).toEqual(['in_app', 'sms']);
    // Replays do not duplicate.
    await center.send(t.db, k4, msg(true));
    expect(await channels(k4)).toEqual(['in_app', 'sms']);

    // Inbox: newest first, unread count, mark one read, then all.
    const box = (await person.auth(t.http.get('/v1/me/notifications')).expect(200)).body.data;
    expect(box.unread).toBe(4);
    await person.auth(t.http.post('/v1/me/notifications/read')).send({ ids: [box.items[0].id] }).expect(200);
    expect((await person.auth(t.http.get('/v1/me/notifications/unread-count')).expect(200)).body.data.unread).toBe(3);
    await person.auth(t.http.post('/v1/me/notifications/read')).send({ all: true }).expect(200);
    expect((await person.auth(t.http.get('/v1/me/notifications?unread=true')).expect(200)).body.data.items).toEqual([]);
    // Someone else's ids are ignored.
    const other = await login(t, randomPhone());
    await other.auth(t.http.post('/v1/me/notifications/read')).send({ ids: [box.items[1].id] }).expect(200);
    await person.auth(t.http.put('/v1/me/notification-preferences')).send({ whatsapp: true, sms: true, push: true }).expect(422);
  });

  it('business events reach the right people: a seller hears about the evaluation and the offer', async () => {
    const c = await evaluatedCase(t, ops, qc);
    await drainOutbox(t);
    const box = (await c.seller.auth(t.http.get('/v1/me/notifications')).expect(200)).body.data;
    expect(box.items.length).toBeGreaterThanOrEqual(1);
    expect(box.items.every((i: { category: string | null }) => i.category === 'selling')).toBe(true);
  });
});
