import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AuctionsService } from '../auction/auctions.service';
import { ListingsService } from '../listing/listings.service';
import { activeDealer, certifiedStockCar, evaluatedCase, setVehicleYear, uploadFile, type EvaluatedCase } from './fixtures';
import { bootApp, login, loginStaff, migratorQuery, passOtpCooldown, randomPhone, type Session, type TestApp } from './helpers';

const L = (lakh: number) => Math.round(lakh * 1_00_000_00);

describe('owner listings & trade marketplace (Phase 6)', () => {
  let t: TestApp;
  let ops: Session;
  let qc: Session;
  let pricing: Session;
  let admin: Session;
  let finance: Session;

  beforeAll(async () => {
    t = await bootApp();
    [ops, qc, pricing, admin, finance] = await Promise.all([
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
  async function routedCase(route: string, year: number): Promise<EvaluatedCase> {
    const ec = await evaluatedCase(t, ops, qc);
    await setVehicleYear(t, ops, ec.vehicleId, year);
    const v = await pricing.auth(t.http.post(`/v1/ops/cases/${ec.caseId}/valuations`)).send({ retail_estimate_paise: L(5.5) }).expect(201);
    await admin.auth(t.http.post(`/v1/ops/cases/${ec.caseId}/route-decisions`)).send({ case_version: v.body.data.case_version, route }).expect(201);
    return ec;
  }

  async function phoneOf(userId: string) {
    const [u] = await migratorQuery<{ phone_e164: string }>(`select phone_e164 from identity.users where id = $1`, [userId]);
    return u!.phone_e164.slice(3);
  }

  function publish(listing: { id: string; version: number; candidate_photos: { media_id: string }[] }) {
    return ops
      .auth(t.http.post(`/v1/ops/listings/${listing.id}/publish`))
      .send({ version: listing.version, photo_media_ids: listing.candidate_photos.slice(0, 5).map((p) => p.media_id), plates_checked: true });
  }

  async function sellerAgrees(seller: Session, listingId: string) {
    await passOtpCooldown(await phoneOf(seller.userId));
    const code = await seller.auth(t.http.post(`/v1/me/listings/${listingId}/agreement-code`)).expect(200);
    return seller.auth(t.http.post(`/v1/me/listings/${listingId}/agreement`)).send({ challenge_id: code.body.data.challenge_id, code: code.body.data.dev_code });
  }

  async function dealerBuys(d: { session: Session }, listingId: string) {
    await passOtpCooldown(await phoneOf(d.session.userId));
    const code = await d.session.auth(t.http.post(`/v1/dealer/trade/${listingId}/buy-code`));
    if (code.status !== 200) return code;
    return d.session.auth(t.http.post(`/v1/dealer/trade/${listingId}/buy`)).send({ challenge_id: code.body.data.challenge_id, code: code.body.data.dev_code });
  }

  async function ownerListing() {
    const ec = await routedCase('owner_listing', 2019);
    const created = await ops.auth(t.http.post('/v1/ops/owner-listings')).send({ case_id: ec.caseId, price_paise: L(5.2), highlights: ['Single owner'] }).expect(201);
    return { ec, listing: created.body.data };
  }

  // ---------------------------------------------------------------- tests
  it('owner listing: seller accepts the agreement with OTP → published publicly → no deposits through us → owner sale with success fee', async () => {
    const { ec, listing } = await ownerListing();
    expect(listing).toMatchObject({ channel: 'owner', audience: 'public', status: 'draft', agreement: null, case_id: ec.caseId });

    // Cannot publish before the seller agrees; the seller sees the fee terms on their own listing only.
    const early = await publish(listing).expect(409);
    expect(early.body.error.code).toBe('LISTING_NOT_ELIGIBLE');
    const terms = (await ec.seller.auth(t.http.get(`/v1/me/listings/${listing.id}`)).expect(200)).body.data;
    expect(terms.terms).toMatchObject({ version: 'owner-listing-v1', listing_days: 30, fee_estimate_paise: 1040000 }); // 2% of ₹5.2 L
    const stranger = await login(t, randomPhone());
    await stranger.auth(t.http.get(`/v1/me/listings/${listing.id}`)).expect(404);
    expect((await sellerAgrees(ec.seller, listing.id)).status).toBe(200);

    const pub = (await publish(listing).expect(200)).body.data;
    expect(pub).toMatchObject({ status: 'published', agreement: { terms_version: 'owner-listing-v1' } });
    expect(new Date(pub.expires_at).getTime()).toBeGreaterThan(Date.now() + 29 * 86_400_000);

    // Public catalogue shows it as sold by the owner; reservation with a deposit is refused, test drives are fine.
    const card = (await t.http.get('/v1/cars?limit=50').expect(200)).body.data.find((c: { id: string }) => c.id === listing.id);
    expect(card).toMatchObject({ channel: 'owner', price_paise: L(5.2) });
    const buyer = await login(t, randomPhone());
    const reserve = await buyer.auth(t.http.post(`/v1/listings/${listing.id}/reservations`)).send({}).expect(409);
    expect(reserve.body.error.code).toBe('LISTING_NOT_ELIGIBLE');
    const d = new Date(Date.now() + 330 * 60_000 + 2 * 86_400_000).toISOString().slice(0, 10);
    const slot = (await t.http.get(`/v1/listings/${listing.id}/test-drive-slots?date=${d}`).expect(200)).body.data[2].start;
    const td = await buyer.auth(t.http.post(`/v1/listings/${listing.id}/test-drives`)).send({ slot_start: slot }).expect(201);

    // The route cannot be ended while the listing is live.
    await admin.auth(t.http.post(`/v1/ops/cases/${ec.caseId}/route-decisions/withdraw`)).send({ reason: 'Seller wants auction instead' }).expect(409);

    // Owner sale: needs the transfer form; fee 2% of the sale price; ownership seller → buyer; case completed.
    const form = await uploadFile(t, ops, 'vehicle_document', 'application/pdf');
    const [buyerPhone] = [await phoneOf(buyer.userId)];
    const sold = await ops
      .auth(t.http.post(`/v1/ops/listings/${listing.id}/owner-sale`))
      .send({ version: pub.version, buyer_phone: buyerPhone, buyer_name: 'Kavya Rao', sale_price_paise: L(5), transfer_media_id: form })
      .expect(200);
    expect(sold.body.data).toMatchObject({ status: 'sold', owner_sale: { sale_price_paise: L(5), success_fee_paise: 1000000 } });
    const [state] = await migratorQuery<{ case_status: string; owner_user: string; fee: string; locks: number; td: string }>(
      `select c.status as case_status,
              (select p.user_id from vehicle.vehicle_ownerships o join identity.parties p on p.id = o.owner_party_id where o.vehicle_id = c.vehicle_id and upper_inf(o.period)) as owner_user,
              (select sum(l.credit_paise)::text from finance.journal_lines l where l.account_code = '4210' and l.vehicle_id = c.vehicle_id) as fee,
              (select count(*)::int from vehicle.vehicle_channel_locks k where k.vehicle_id = c.vehicle_id and k.released_at is null) as locks,
              (select status from commerce.test_drives where id = $2) as td
         from acquisition.acquisition_cases c where c.id = $1`,
      [ec.caseId, td.body.data.id],
    );
    expect(state).toEqual({ case_status: 'completed', owner_user: buyer.userId, fee: '1000000', locks: 0, td: 'cancelled' });
  });

  it('owner listings expire after their period, free the car, and can be renewed', async () => {
    const { ec, listing } = await ownerListing();
    await sellerAgrees(ec.seller, listing.id);
    const pub = (await publish(listing).expect(200)).body.data;
    await migratorQuery(`update listing.listings set expires_at = now() - interval '1 minute' where id = $1`, [listing.id]);
    expect(await t.app.get(ListingsService).expireDue()).toBeGreaterThanOrEqual(1);
    const expired = (await ops.auth(t.http.get(`/v1/ops/listings/${listing.id}`)).expect(200)).body.data;
    expect(expired.status).toBe('expired');
    await t.http.get(`/v1/cars/${pub.slug}`).expect(404);
    const [lock] = await migratorQuery<{ n: number }>(`select count(*)::int as n from vehicle.vehicle_channel_locks where holder_id = $1 and released_at is null`, [listing.id]);
    expect(lock!.n).toBe(0);
    const renewed = (await ops.auth(t.http.post(`/v1/ops/listings/${listing.id}/renew`)).send({ version: expired.version }).expect(200)).body.data;
    expect(renewed.status).toBe('published');
    await t.http.get(`/v1/cars/${pub.slug}`).expect(200);
  });

  it('Route 2 no sale → Route 4 trade listing → bought by a dealer with OTP: one vehicle history, no duplicates', async () => {
    const a1 = await activeDealer(t, ops, finance, 'Kilo');
    const b1 = await activeDealer(t, ops, finance, 'Lima');
    const ec = await routedCase('dealer_auction', 2011);

    // Auction with no bids → no sale → the case is back to a route decision.
    const auc = await ops.auth(t.http.post('/v1/ops/auctions')).send({ case_id: ec.caseId, start_price_paise: L(3), format: 'sealed', start_at: new Date().toISOString(), duration_hours: 2 }).expect(201);
    await ops.auth(t.http.post(`/v1/ops/auctions/${auc.body.data.id}/schedule`)).send({ version: auc.body.data.version }).expect(200);
    await migratorQuery(`update auction.auctions set start_at = now() - interval '3 hours', end_at = now() - interval '1 second' where id = $1`, [auc.body.data.id]);
    await t.app.get(AuctionsService).tick();
    const routing = (await admin.auth(t.http.get(`/v1/ops/cases/${ec.caseId}/routing`)).expect(200)).body.data;
    expect(routing.case_status).toBe('awaiting_decision');
    await admin.auth(t.http.post(`/v1/ops/cases/${ec.caseId}/route-decisions`)).send({ case_version: routing.case_version, route: 'trade_listing' }).expect(201);

    // Trade listing: dealers only.
    const created = (await ops.auth(t.http.post('/v1/ops/trade-listings')).send({ case_id: ec.caseId, price_paise: L(3.5) }).expect(201)).body.data;
    expect(created).toMatchObject({ channel: 'trade', audience: 'dealers' });
    const pub = (await publish(created).expect(200)).body.data;
    expect((await t.http.get('/v1/cars?limit=50').expect(200)).body.data.find((c: { id: string }) => c.id === created.id)).toBeUndefined();
    await t.http.get(`/v1/cars/${pub.slug}`).expect(404);
    const customer = await login(t, randomPhone());
    await customer.auth(t.http.get('/v1/dealer/trade')).expect(403);
    const seen = (await a1.session.auth(t.http.get(`/v1/dealer/trade/${created.id}`)).expect(200)).body.data;
    expect(seen).toMatchObject({ price_paise: L(3.5), buyer_premium_paise: 800000, status: 'published', purchase: null });

    // First confirmed buyer wins; the second is told it is gone and cannot see who bought it.
    const won = await dealerBuys(a1, created.id);
    expect(won.status).toBe(200);
    expect(won.body.data.purchase).toMatchObject({ status: 'committed' });
    const lost = await dealerBuys(b1, created.id);
    expect(lost.status).toBe(404);
    await b1.session.auth(t.http.get(`/v1/dealer/trade/${created.id}`)).expect(404);

    const view = (await ops.auth(t.http.get(`/v1/ops/listings/${created.id}`)).expect(200)).body.data;
    expect(view).toMatchObject({ status: 'reserved', trade_purchase: { dealer: 'Kilo', price_paise: L(3.5), buyer_premium_paise: 800000, status: 'committed' } });
    const done = (await ops
      .auth(t.http.post(`/v1/ops/trade-purchases/${view.trade_purchase.id}/complete`))
      .send({ version: view.trade_purchase.version, handover_km: 42300, payment_reference: 'UTRDLR0001' })
      .expect(200)).body.data;
    expect(done.status).toBe('sold');

    // One vehicle, one case, one history: auction no-sale, trade listing, sale and the ownership change.
    const [counts] = await migratorQuery<{ vehicles: number; cases: number; owner_org: string; case_status: string; premium: string }>(
      `select (select count(*)::int from vehicle.vehicles where registration_normalized = $2) as vehicles,
              (select count(*)::int from acquisition.acquisition_cases where vehicle_id = $1) as cases,
              (select p.organisation_id from vehicle.vehicle_ownerships o join identity.parties p on p.id = o.owner_party_id where o.vehicle_id = $1 and upper_inf(o.period)) as owner_org,
              (select status from acquisition.acquisition_cases where vehicle_id = $1) as case_status,
              (select sum(credit_paise)::text from finance.journal_lines where account_code = '4220' and vehicle_id = $1) as premium`,
      [ec.vehicleId, ec.registration],
    );
    expect(counts).toEqual({ vehicles: 1, cases: 1, owner_org: a1.orgId, case_status: 'completed', premium: '800000' });
    const history = (await ops.auth(t.http.get(`/v1/ops/vehicles/${ec.vehicleId}/history`)).expect(200)).body.data;
    const titles = history.events.map((e: { title: string }) => e.title).join(' | ');
    expect(titles).toMatch(/Dealer auction AUC-.* created/);
    expect(titles).toMatch(/ended: no sale/);
    expect(titles).toMatch(/Route chosen: trade listing/);
    expect(titles).toMatch(/trade listing LST-.* created/);
    expect(titles).toMatch(/Kilo bought on the trade marketplace/);
    expect(history.current_owner).toBe('Kilo');
  });

  it('our stock on the trade marketplace: dealer backs out → penalty and strike → car back on sale', async () => {
    const a1 = await activeDealer(t, ops, finance, 'Mike');
    const car = await certifiedStockCar(t, ops, qc);
    const created = (await ops.auth(t.http.post('/v1/ops/trade-listings')).send({ inventory_unit_id: car.unitId, price_paise: L(5.5) }).expect(201)).body.data;
    await publish(created).expect(200);
    expect((await dealerBuys(a1, created.id)).status).toBe(200);
    const [u1] = await migratorQuery<{ status: string }>(`select status from inventory.inventory_units where id = $1`, [car.unitId]);
    expect(u1!.status).toBe('reserved');

    const view = (await ops.auth(t.http.get(`/v1/ops/listings/${created.id}`)).expect(200)).body.data;
    const back = (await ops
      .auth(t.http.post(`/v1/ops/trade-purchases/${view.trade_purchase.id}/cancel`))
      .send({ version: view.trade_purchase.version, reason: 'Dealer did not pay', dealer_at_fault: true })
      .expect(200)).body.data;
    expect(back.status).toBe('published');
    const [u2] = await migratorQuery<{ status: string }>(`select status from inventory.inventory_units where id = $1`, [car.unitId]);
    expect(u2!.status).toBe('listed');
    const dealer = (await ops.auth(t.http.get(`/v1/ops/dealers/${a1.orgId}`)).expect(200)).body.data;
    expect(dealer).toMatchObject({ strikes: 1, deposit_held_paise: 15_000_00 });
    // Someone else can buy it now; the same purchase can't be completed after cancellation.
    await ops.auth(t.http.post(`/v1/ops/trade-purchases/${view.trade_purchase.id}/complete`)).send({ version: view.trade_purchase.version + 1, handover_km: 1, payment_reference: `X${randomUUID().slice(0, 8)}` }).expect(409);
  });
});
