import { COMMERCE_POLICY } from '@trust-drive/domain';
import type { AddonOfferView, AddonProductView, SaleOrderView } from '@trust-drive/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { certifiedStockCar } from './fixtures';
import { bootApp, login, loginStaff, migratorQuery, randomPhone, type Session, type TestApp } from './helpers';

const PRICE = 61500000;
const DEPOSIT = COMMERCE_POLICY.reservationDepositPaise;

describe('buyer add-ons: warranty, roadside assistance, service packs', () => {
  let t: TestApp;
  let ops: Session;
  let qc: Session;
  let pricing: Session;
  let finance: Session;

  beforeAll(async () => {
    t = await bootApp();
    [ops, qc, pricing, finance] = await Promise.all([loginStaff(t, 'ops'), loginStaff(t, 'qc_reviewer'), loginStaff(t, 'pricing_manager'), loginStaff(t, 'finance')]);
  });
  afterAll(async () => {
    await t.close();
  });

  /** A listed car, reserved and paid deposit, turned into a sale order. */
  async function saleOrder() {
    const car = await certifiedStockCar(t, ops, qc);
    const created = (await ops.auth(t.http.post('/v1/ops/listings')).send({ inventory_unit_id: car.unitId, price_paise: PRICE }).expect(201)).body.data;
    const photos = created.candidate_photos.slice(0, 5).map((p: { media_id: string }) => p.media_id);
    const l = (await ops.auth(t.http.post(`/v1/ops/listings/${created.id}/publish`)).send({ version: created.version, photo_media_ids: photos, plates_checked: true }).expect(200)).body.data;
    const buyer = await login(t, randomPhone());
    const r = await buyer.auth(t.http.post(`/v1/listings/${l.id}/reservations`)).send({}).expect(201);
    await buyer.auth(t.http.post(`/v1/reservations/${r.body.data.id}/simulate-payment`)).expect(200);
    const so = (await ops.auth(t.http.post('/v1/ops/sale-orders')).send({ reservation_id: r.body.data.id }).expect(201)).body.data as SaleOrderView;
    return { car, listing: l as { id: string }, buyer, so };
  }

  it('buyer adds add-ons before paying; the balance includes them; delivery issues cover and posts revenue and partner cost', async () => {
    const { car, listing, buyer, so } = await saleOrder();

    // Shown publicly with the car; the 2021 car at 42,100 km qualifies for all three.
    const offers = (await t.http.get(`/v1/public/listings/${listing.id}/addons`).expect(200)).body.data as AddonOfferView[];
    expect(offers.map((o) => o.kind).sort()).toEqual(['rsa', 'service_pack', 'warranty']);
    expect(offers.every((o) => o.eligible)).toBe(true);
    const warranty = offers.find((o) => o.kind === 'warranty')!;
    const rsa = offers.find((o) => o.kind === 'rsa')!;

    // Someone else cannot touch the order; the buyer adds two, not the same one twice.
    const stranger = await login(t, randomPhone());
    await stranger.auth(t.http.post(`/v1/sale-orders/${so.id}/addons`)).send({ addon_id: warranty.id }).expect(404);
    await buyer.auth(t.http.post(`/v1/sale-orders/${so.id}/addons`)).send({ addon_id: warranty.id }).expect(201);
    await buyer.auth(t.http.post(`/v1/sale-orders/${so.id}/addons`)).send({ addon_id: warranty.id }).expect(422);
    let view = (await buyer.auth(t.http.post(`/v1/sale-orders/${so.id}/addons`)).send({ addon_id: rsa.id }).expect(201)).body.data as SaleOrderView;
    const addons = warranty.price_paise + rsa.price_paise;
    expect(view).toMatchObject({ agreed_price_paise: PRICE, addons_total_paise: addons, total_paise: PRICE + addons, balance_paise: PRICE + addons - DEPOSIT });
    // Remove one and put it back.
    const rsaItem = view.addons.find((a) => a.kind === 'rsa')!;
    view = (await buyer.auth(t.http.delete(`/v1/sale-orders/${so.id}/addons/${rsaItem.id}`)).expect(200)).body.data;
    expect(view.addons_total_paise).toBe(warranty.price_paise);
    view = (await buyer.auth(t.http.post(`/v1/sale-orders/${so.id}/addons`)).send({ addon_id: rsa.id }).expect(201)).body.data;

    // Finance cannot over-collect; paying the full total (car + add-ons) settles the order.
    await finance.auth(t.http.post(`/v1/ops/sale-orders/${so.id}/payments`)).send({ amount_paise: PRICE + addons, bank_reference: `NEFTADD${Date.now()}` }).expect(422);
    const paid = (await finance.auth(t.http.post(`/v1/ops/sale-orders/${so.id}/payments`)).send({ amount_paise: PRICE + addons - DEPOSIT, bank_reference: `RTGSADD${Date.now()}` }).expect(201)).body.data as SaleOrderView;
    expect(paid).toMatchObject({ status: 'paid', balance_paise: 0 });
    // After full payment, add-ons are fixed.
    await buyer.auth(t.http.delete(`/v1/sale-orders/${so.id}/addons/${paid.addons[0]!.id}`)).expect(409);

    const delivered = (await ops.auth(t.http.post(`/v1/ops/sale-orders/${so.id}/deliver`)).send({ version: paid.version, delivery_km: 42150 }).expect(200)).body.data as SaleOrderView;
    for (const a of delivered.addons) {
      expect(a.certificate_number).toMatch(/^ADN/);
      expect(a.starts_on).toBe(new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10)); // today in India
      expect(a.ends_on! > a.starts_on!).toBe(true);
    }
    const lines = await migratorQuery<{ account_code: string; dr: string; cr: string }>(
      `select l.account_code, sum(l.debit_paise)::text as dr, sum(l.credit_paise)::text as cr
         from finance.journal_lines l join finance.journal_entries e on e.id = l.entry_id
        where e.source_type = 'sale_order' and e.source_id = $1 and e.entry_type in ('addon_sale', 'addon_cost') group by 1 order by 1`,
      [so.id],
    );
    const [costs] = await migratorQuery<{ cost: string }>(`select sum(cost_paise)::text as cost from commerce.sale_order_items where sale_order_id = $1 and status = 'active'`, [so.id]);
    expect(lines).toEqual([
      { account_code: '2100', dr: String(addons), cr: '0' },
      { account_code: '2300', dr: '0', cr: costs!.cost },
      { account_code: '4300', dr: '0', cr: String(addons) },
      { account_code: '5600', dr: costs!.cost, cr: '0' },
    ]);
    // The buyer's deposits account for this car nets to zero after delivery (car + add-ons recognised).
    const [held] = await migratorQuery<{ bal: string }>(
      `select coalesce(sum(credit_paise - debit_paise), 0)::text as bal from finance.journal_lines where account_code = '2100' and vehicle_id = $1`,
      [car.vehicleId],
    );
    expect(held!.bal).toBe('0');
  }, 120_000);

  it('pricing manages the catalog; eligibility follows the car; ops cannot change prices', async () => {
    const list = (await pricing.auth(t.http.get('/v1/ops/addons')).expect(200)).body.data as AddonProductView[];
    const warranty = list.find((p) => p.code === 'warranty_12')!;
    await ops.auth(t.http.get('/v1/ops/addons')).expect(403);
    await pricing.auth(t.http.patch(`/v1/ops/addons/${warranty.id}`)).send({ version: warranty.version, cost_paise: warranty.price_paise + 1 }).expect(422);
    const updated = (await pricing.auth(t.http.patch(`/v1/ops/addons/${warranty.id}`)).send({ version: warranty.version, price_paise: warranty.price_paise + 100000 }).expect(200)).body.data as AddonProductView[];
    expect(updated.find((p) => p.id === warranty.id)!.price_paise).toBe(warranty.price_paise + 100000);
    await pricing.auth(t.http.patch(`/v1/ops/addons/${warranty.id}`)).send({ version: warranty.version, price_paise: warranty.price_paise }).expect(409); // stale version

    // An old, high-km car: the warranty is offered as not eligible, with the reasons, and cannot be added.
    const { car, so, buyer } = await saleOrder();
    await migratorQuery(`update vehicle.vehicles set mfg_year = 2012 where id = $1`, [car.vehicleId]);
    const offers = (await buyer.auth(t.http.get(`/v1/sale-orders/${so.id}/addon-offers`)).expect(200)).body.data as AddonOfferView[];
    const w = offers.find((o) => o.kind === 'warranty')!;
    expect(w).toMatchObject({ eligible: false, reasons: ['Only for cars up to 7 years old'] });
    expect(offers.find((o) => o.kind === 'rsa')!.eligible).toBe(true);
    const refused = await buyer.auth(t.http.post(`/v1/sale-orders/${so.id}/addons`)).send({ addon_id: w.id }).expect(422);
    expect(refused.body.error.message).toMatch(/7 years/);
    // Put the price back for other tests.
    const now = (await pricing.auth(t.http.get('/v1/ops/addons')).expect(200)).body.data.find((p: AddonProductView) => p.id === warranty.id);
    await pricing.auth(t.http.patch(`/v1/ops/addons/${warranty.id}`)).send({ version: now.version, price_paise: warranty.price_paise }).expect(200);
  }, 120_000);
});
