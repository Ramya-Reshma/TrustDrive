import { COMMERCE_POLICY, testDriveSlots } from '@trust-drive/domain';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PAYMENT_PROVIDER, SimulatedProvider } from '../commerce/payment-provider';
import { ReservationsService } from '../commerce/reservations.service';
import { certifiedStockCar, type StockCar } from './fixtures';
import { bootApp, login, loginStaff, migratorQuery, randomPhone, type Session, type TestApp } from './helpers';

const PRICE = 72500000; // ₹7,25,000
const DEPOSIT = COMMERCE_POLICY.reservationDepositPaise;

/** An hourly hub slot two days from now (IST), so it is always bookable. */
function slotStart(hourIndex = 1): string {
  const d = new Date(Date.now() + 330 * 60_000 + 2 * 86_400_000).toISOString().slice(0, 10);
  return testDriveSlots(d)[hourIndex]!.start.toISOString();
}

describe('marketplace: listings, test drives, reservations, payments, sale (Phase 4)', () => {
  let t: TestApp;
  let ops: Session;
  let qc: Session;
  let pricing: Session;
  let finance: Session;
  let provider: SimulatedProvider;

  beforeAll(async () => {
    t = await bootApp();
    [ops, qc, pricing, finance] = await Promise.all([loginStaff(t, 'ops'), loginStaff(t, 'qc_reviewer'), loginStaff(t, 'pricing_manager'), loginStaff(t, 'finance')]);
    provider = t.app.get(PAYMENT_PROVIDER);
    expect(provider).toBeInstanceOf(SimulatedProvider);
  });
  afterAll(async () => {
    await t.close();
  });

  async function publishedListing(car?: StockCar) {
    car ??= await certifiedStockCar(t, ops, qc);
    const created = await ops.auth(t.http.post('/v1/ops/listings')).send({ inventory_unit_id: car.unitId, price_paise: PRICE, highlights: ['Single owner', 'Full service history'] }).expect(201);
    const l = created.body.data;
    const photos = l.candidate_photos.slice(0, 6).map((p: { media_id: string }) => p.media_id);
    const pub = await ops.auth(t.http.post(`/v1/ops/listings/${l.id}/publish`)).send({ version: l.version, photo_media_ids: photos, plates_checked: true }).expect(200);
    return { car, listing: pub.body.data as { id: string; slug: string; version: number; status: string; photos: { url: string }[] } };
  }

  async function reserveAndPay(customer: Session, listingId: string) {
    const r = await customer.auth(t.http.post(`/v1/listings/${listingId}/reservations`)).send({}).expect(201);
    expect(r.body.data).toMatchObject({ status: 'pending_payment', deposit_paise: DEPOSIT, price_snapshot_paise: PRICE });
    expect(r.body.data.checkout).toMatchObject({ provider: 'simulated', amount_paise: DEPOSIT, currency: 'INR' });
    const paid = await customer.auth(t.http.post(`/v1/reservations/${r.body.data.id}/simulate-payment`)).expect(200);
    expect(paid.body.data.status).toBe('confirmed');
    return paid.body.data as { id: string; status: string };
  }

  function webhook(orderId: string, paymentId: string, amount: number, eventId: string, signature?: string) {
    const body = Buffer.from(JSON.stringify({ event: 'payment.captured', created_at: Math.floor(Date.now() / 1000), payload: { payment: { entity: { id: paymentId, order_id: orderId, amount, status: 'captured' } } } }));
    return t.http
      .post('/v1/webhooks/razorpay')
      .set('content-type', 'application/json')
      .set('x-razorpay-event-id', eventId)
      .set('x-razorpay-signature', signature ?? provider.sign(body))
      .send(body.toString('utf8'));
  }

  it('end to end: certify → list → search → test drive → reserve with deposit → sale order → balance → delivery, ownership and P&L', async () => {
    const car = await certifiedStockCar(t, ops, qc);
    const created = await ops.auth(t.http.post('/v1/ops/listings')).send({ inventory_unit_id: car.unitId, price_paise: PRICE, highlights: ['Single owner'] }).expect(201);
    const l = created.body.data;
    expect(l).toMatchObject({ status: 'draft', price_paise: PRICE, title: expect.stringMatching(/^2021 Hyundai Creta$/) });
    // Documents, plates and keys are never offered for publication.
    const labels = l.candidate_photos.map((p: { label: string }) => p.label);
    expect(labels).not.toContain('keys');
    expect(labels).not.toContain('vin plate');
    expect(labels).not.toContain('reg plate');
    // Front, rear and corner views only once their masked copy is approved (plate-mask-flow.test.ts); others as usual.
    expect(labels).not.toContain('front');
    expect(labels).toContain('left');
    // One live listing per car.
    const dup = await ops.auth(t.http.post('/v1/ops/listings')).send({ inventory_unit_id: car.unitId, price_paise: PRICE }).expect(409);
    expect(dup.body.error.code).toBe('LISTING_NOT_ELIGIBLE');

    // Publishing needs the plate check and enough photos; photos must come from this car's inspection.
    const photos = l.candidate_photos.slice(0, 5).map((p: { media_id: string }) => p.media_id);
    await ops.auth(t.http.post(`/v1/ops/listings/${l.id}/publish`)).send({ version: l.version, photo_media_ids: photos, plates_checked: false }).expect(422);
    await ops.auth(t.http.post(`/v1/ops/listings/${l.id}/publish`)).send({ version: l.version, photo_media_ids: photos.slice(0, 3), plates_checked: true }).expect(422);
    const pub = await ops.auth(t.http.post(`/v1/ops/listings/${l.id}/publish`)).send({ version: l.version, photo_media_ids: photos, plates_checked: true }).expect(200);
    expect(pub.body.data.status).toBe('published');
    expect(pub.body.data.photos).toHaveLength(5);
    const [unit] = await migratorQuery<{ status: string }>(`select status from inventory.inventory_units where id = $1`, [car.unitId]);
    expect(unit!.status).toBe('listed');
    const [lock] = await migratorQuery<{ n: number }>(`select count(*)::int as n from vehicle.vehicle_channel_locks where vehicle_id = $1 and released_at is null`, [car.vehicleId]);
    expect(lock!.n).toBe(1);
    // Published photos are public copies.
    const photoUrl = new URL(pub.body.data.photos[0].url);
    await t.http.get(photoUrl.pathname).expect(200);

    // Public search & detail (no sign-in); private identifiers are masked.
    // Narrow to this price so cars created by other test files don't push it off the page.
    const search = await t.http.get(`/v1/cars?city=bengaluru&make=hyundai&price_min=${PRICE}&price_max=${PRICE}&sort=price_asc&limit=50`).expect(200);
    const card = search.body.data.find((c: { id: string }) => c.id === l.id);
    expect(card).toMatchObject({ price_paise: PRICE, year: 2021, transmission: 'manual', fuel: 'petrol', km: 42100, status: 'published' });
    expect(card.cover_url).toBeTruthy();
    const detail = await t.http.get(`/v1/cars/${l.slug}`).expect(200);
    expect(detail.body.data.report.overall_score).toBeGreaterThan(9);
    expect(detail.body.data.registration_masked).toMatch(/\*{4}/);
    expect(JSON.stringify(detail.body.data)).not.toContain(car.registration);
    expect(detail.body.data.in_wishlist).toBe(false);

    // Price change (pricing team only) is kept in history.
    await ops.auth(t.http.post(`/v1/ops/listings/${l.id}/price`)).send({ version: pub.body.data.version, price_paise: PRICE - 1000000, reason: 'Match market' }).expect(403);
    const repriced = await pricing.auth(t.http.post(`/v1/ops/listings/${l.id}/price`)).send({ version: pub.body.data.version, price_paise: PRICE - 1000000, reason: 'Match market' }).expect(200);
    await pricing.auth(t.http.post(`/v1/ops/listings/${l.id}/price`)).send({ version: repriced.body.data.version, price_paise: PRICE, reason: 'Weekend demand' }).expect(200);
    const [hist] = await migratorQuery<{ n: number }>(`select count(*)::int as n from listing.listing_prices where listing_id = $1`, [l.id]);
    expect(hist!.n).toBe(3);

    // Wishlist.
    const buyer = await login(t, randomPhone());
    await buyer.auth(t.http.put(`/v1/listings/${l.id}/wishlist`)).expect(200);
    expect((await buyer.auth(t.http.get(`/v1/cars/${l.slug}`)).expect(200)).body.data.in_wishlist).toBe(true);
    expect((await buyer.auth(t.http.get('/v1/me/wishlist')).expect(200)).body.data.map((c: { id: string }) => c.id)).toContain(l.id);

    // Test drives: a car cannot be booked twice for the same hour; slots outside the window are refused.
    const other = await login(t, randomPhone());
    const td = await other.auth(t.http.post(`/v1/listings/${l.id}/test-drives`)).send({ slot_start: slotStart(1) }).expect(201);
    expect(td.body.data.status).toBe('requested');
    const clash = await buyer.auth(t.http.post(`/v1/listings/${l.id}/test-drives`)).send({ slot_start: slotStart(1) }).expect(409);
    expect(clash.body.error.code).toBe('SLOT_TAKEN');
    await buyer.auth(t.http.post(`/v1/listings/${l.id}/test-drives`)).send({ slot_start: new Date(Date.now() + 3600_000).toISOString() }).expect(422);
    const mine = await buyer.auth(t.http.post(`/v1/listings/${l.id}/test-drives`)).send({ slot_start: slotStart(2) }).expect(201);
    const slots = await t.http.get(`/v1/listings/${l.id}/test-drive-slots?date=${slotStart(1).slice(0, 10)}`).expect(200);
    expect(slots.body.data.filter((s: { available: boolean }) => !s.available).length).toBeGreaterThanOrEqual(2);
    const confirmed = await ops.auth(t.http.post(`/v1/ops/test-drives/${mine.body.data.id}/confirm`)).send({ version: mine.body.data.version }).expect(200);
    await ops.auth(t.http.post(`/v1/ops/test-drives/${mine.body.data.id}/complete`)).send({ version: confirmed.body.data.version }).expect(200);

    // Reservation: one live reservation per car.
    const res = await buyer.auth(t.http.post(`/v1/listings/${l.id}/reservations`)).send({}).expect(201);
    const blocked = await other.auth(t.http.post(`/v1/listings/${l.id}/reservations`)).send({}).expect(409);
    expect(blocked.body.error.code).toBe('ALREADY_RESERVED');
    // A forged checkout signature is rejected; nothing is recorded.
    const bad = await buyer
      .auth(t.http.post(`/v1/reservations/${res.body.data.id}/checkout-result`))
      .send({ razorpay_order_id: res.body.data.checkout.provider_order_id, razorpay_payment_id: 'pay_forged123', razorpay_signature: 'a'.repeat(64) })
      .expect(422);
    expect(bad.body.error.code).toBe('PAYMENT_FAILED');
    const paid = await buyer.auth(t.http.post(`/v1/reservations/${res.body.data.id}/simulate-payment`)).expect(200);
    expect(paid.body.data.status).toBe('confirmed');
    expect((await t.http.get(`/v1/cars/${l.slug}`).expect(200)).body.data.status).toBe('reserved');
    // The other customer's pending test drive is cancelled; a stranger cannot see the reservation.
    const tds = await other.auth(t.http.get('/v1/me/test-drives')).expect(200);
    expect(tds.body.data[0]).toMatchObject({ id: td.body.data.id, status: 'cancelled' });
    await other.auth(t.http.get(`/v1/reservations/${res.body.data.id}`)).expect(404);

    // Sale order (ops) → balance by bank transfer (finance) → delivery.
    const so = await ops.auth(t.http.post('/v1/ops/sale-orders')).send({ reservation_id: res.body.data.id }).expect(201);
    expect(so.body.data).toMatchObject({ status: 'payment_pending', agreed_price_paise: PRICE, paid_paise: DEPOSIT, balance_paise: PRICE - DEPOSIT });
    await ops.auth(t.http.post(`/v1/ops/sale-orders/${so.body.data.id}/payments`)).send({ amount_paise: 1000000, bank_reference: 'NEFT00001' }).expect(403);
    await finance.auth(t.http.post(`/v1/ops/sale-orders/${so.body.data.id}/payments`)).send({ amount_paise: PRICE, bank_reference: 'NEFT00001' }).expect(422);
    const part = await finance.auth(t.http.post(`/v1/ops/sale-orders/${so.body.data.id}/payments`)).send({ amount_paise: 50000000, bank_reference: 'NEFT00001' }).expect(201);
    expect(part.body.data.status).toBe('payment_pending');
    await finance.auth(t.http.post(`/v1/ops/sale-orders/${so.body.data.id}/payments`)).send({ amount_paise: 1000000, bank_reference: 'neft00001' }).expect(422); // same reference
    const full = await finance.auth(t.http.post(`/v1/ops/sale-orders/${so.body.data.id}/payments`)).send({ amount_paise: PRICE - DEPOSIT - 50000000, bank_reference: 'RTGS00002' }).expect(201);
    expect(full.body.data).toMatchObject({ status: 'paid', balance_paise: 0 });
    const delivered = await ops.auth(t.http.post(`/v1/ops/sale-orders/${so.body.data.id}/deliver`)).send({ version: full.body.data.version, delivery_km: 42180 }).expect(200);
    expect(delivered.body.data.status).toBe('delivered');
    // The buyer can see their own sale order.
    await buyer.auth(t.http.get(`/v1/sale-orders/${so.body.data.id}`)).expect(200);

    // Car is sold everywhere; ownership moved to the buyer; channel lock released.
    const [after] = await migratorQuery<{ listing: string; unit: string; locks: number }>(
      `select l.status as listing, u.status as unit,
              (select count(*)::int from vehicle.vehicle_channel_locks k where k.vehicle_id = l.vehicle_id and k.released_at is null) as locks
         from listing.listings l join inventory.inventory_units u on u.id = l.inventory_unit_id where l.id = $1`,
      [l.id],
    );
    expect(after).toEqual({ listing: 'sold', unit: 'sold', locks: 0 });
    const [owner] = await migratorQuery<{ user_id: string }>(
      `select p.user_id from vehicle.vehicle_ownerships o join identity.parties p on p.id = o.owner_party_id where o.vehicle_id = $1 and upper_inf(o.period)`,
      [car.vehicleId],
    );
    expect(owner!.user_id).toBe(buyer.userId);
    await t.http.get(`/v1/cars/${l.slug}`).expect(404);

    // P&L: revenue = price, cost of sale = purchase + refurb, deposits fully applied.
    const pnl = await finance.auth(t.http.get(`/v1/ops/finance/vehicles/${car.vehicleId}/pnl`)).expect(200);
    expect(pnl.body.data).toMatchObject({ revenue_paise: PRICE, cost_of_sale_paise: car.costPaise, contribution_paise: PRICE - car.costPaise, sold: true, purchase_cost_paise: 60000000 });
    const [bal] = await migratorQuery<{ deposits: string; stock: string }>(
      `select coalesce(sum(case when account_code = '2100' then credit_paise - debit_paise end), 0)::text as deposits,
              coalesce(sum(case when account_code in ('1200', '1210') then debit_paise - credit_paise end), 0)::text as stock
         from finance.journal_lines where vehicle_id = $1`,
      [car.vehicleId],
    );
    expect(bal).toEqual({ deposits: '0', stock: '0' });
    const [unbalanced] = await migratorQuery<{ n: number }>(`select count(*)::int as n from (select entry_id from finance.journal_lines group by entry_id having sum(debit_paise) <> sum(credit_paise)) x`);
    expect(unbalanced!.n).toBe(0);
  });

  it('customer cancels a confirmed reservation: deposit refunded, car back on sale', async () => {
    const { car, listing } = await publishedListing();
    const buyer = await login(t, randomPhone());
    const r = await reserveAndPay(buyer, listing.id);
    const cancelled = await buyer.auth(t.http.post(`/v1/reservations/${r.id}/cancel`)).send({ reason: 'Changed my mind' }).expect(200);
    expect(cancelled.body.data.status).toBe('refunded');
    const [state] = await migratorQuery<{ listing: string; unit: string; refund: string; payment: string }>(
      `select l.status as listing, u.status as unit,
              (select f.status from commerce.refunds f join commerce.payments p on p.id = f.payment_id where p.reservation_id = $2) as refund,
              (select p.status from commerce.payments p where p.reservation_id = $2) as payment
         from listing.listings l join inventory.inventory_units u on u.id = l.inventory_unit_id where l.id = $1`,
      [listing.id, r.id],
    );
    expect(state).toEqual({ listing: 'published', unit: 'listed', refund: 'processed', payment: 'refunded' });
    const [held] = await migratorQuery<{ n: string }>(`select coalesce(sum(credit_paise - debit_paise), 0)::text as n from finance.journal_lines where account_code = '2100' and vehicle_id = $1`, [car.vehicleId]);
    expect(held!.n).toBe('0');
    // Someone else can reserve it now.
    await reserveAndPay(await login(t, randomPhone()), listing.id);
  });

  it('webhooks: signature checked, replays ignored; an unpaid hold lapses and late money is refunded automatically', async () => {
    const { listing } = await publishedListing();
    const buyer = await login(t, randomPhone());
    const r = await buyer.auth(t.http.post(`/v1/listings/${listing.id}/reservations`)).send({}).expect(201);
    const orderId = r.body.data.checkout.provider_order_id as string;

    const forged = await webhook(orderId, 'pay_x1', DEPOSIT, `evt_${orderId}_forged`, 'b'.repeat(64)).expect(401);
    expect(forged.body.error.code).toBe('WEBHOOK_SIGNATURE_INVALID');

    // The hold lapses before any money arrives; the job expires it and the car is free again.
    await migratorQuery(`update commerce.reservations set hold_expires_at = now() - interval '1 minute' where id = $1`, [r.body.data.id]);
    const job = await t.app.get(ReservationsService).reconcileAndExpire();
    expect(job.expired).toBeGreaterThanOrEqual(1);
    expect((await buyer.auth(t.http.get(`/v1/reservations/${r.body.data.id}`)).expect(200)).body.data.status).toBe('expired');

    // Late capture via webhook: recorded once, then refunded in full.
    await webhook(orderId, 'pay_late1', DEPOSIT, `evt_${orderId}_1`).expect(200);
    const replay = await webhook(orderId, 'pay_late1', DEPOSIT, `evt_${orderId}_1`).expect(200);
    expect(replay.body.data.duplicate).toBe(true);
    const [p] = await migratorQuery<{ status: string; refunds: number; entries: number }>(
      `select p.status, (select count(*)::int from commerce.refunds f where f.payment_id = p.id and f.status = 'processed') as refunds,
              (select count(*)::int from finance.journal_entries e where e.source_id in (p.id, (select f.id from commerce.refunds f where f.payment_id = p.id))) as entries
         from commerce.payments p where p.provider_order_id = $1`,
      [orderId],
    );
    expect(p).toEqual({ status: 'refunded', refunds: 1, entries: 2 });
    expect((await t.http.get(`/v1/cars/${listing.slug}`).expect(200)).body.data.status).toBe('published');
  });

  it('withdrawing a listing releases the channel lock so the car can be listed again', async () => {
    const { car, listing } = await publishedListing();
    await ops.auth(t.http.post(`/v1/ops/listings/${listing.id}/withdraw`)).send({ version: listing.version, reason: 'Moving to another hub' }).expect(200);
    const [u] = await migratorQuery<{ status: string }>(`select status from inventory.inventory_units where id = $1`, [car.unitId]);
    expect(u!.status).toBe('ready');
    await t.http.get(`/v1/cars/${listing.slug}`).expect(404);
    const again = await publishedListing(car);
    expect(again.listing.status).toBe('published');
    // Customers cannot use back-office endpoints.
    const customer = await login(t, randomPhone());
    await customer.auth(t.http.get('/v1/ops/listings')).expect(403);
    await customer.auth(t.http.post('/v1/ops/sale-orders')).send({ reservation_id: again.listing.id }).expect(403);
  });
});
