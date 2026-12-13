import { randomUUID } from 'node:crypto';
import type { RtoTransferView } from '@trust-drive/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AuctionsService } from '../auction/auctions.service';
import { DB, type Db } from '../db/database';
import { RtoTransfersService } from '../vehicle/rto.service';
import { VehicleService } from '../vehicle/vehicle.module';
import { activeDealer, certifiedStockCar, drainOutbox, uploadFile } from './fixtures';
import { bootApp, login, loginStaff, migratorQuery, randomPhone, type Session, type TestApp } from './helpers';

const TD = '7d000000-0000-4000-8000-000000000001';
const today = () => new Date().toISOString().slice(0, 10);

describe('RTO transfer tracking', () => {
  let t: TestApp;
  let ops: Session;
  let ops2: Session;
  let qc: Session;
  let finance: Session;

  beforeAll(async () => {
    t = await bootApp();
    [ops, ops2, qc, finance] = await Promise.all([loginStaff(t, 'ops'), loginStaff(t, 'ops'), loginStaff(t, 'qc_reviewer'), loginStaff(t, 'finance')]);
  });
  afterAll(async () => {
    await t.close();
  });

  const view = async (id: string) => (await ops.auth(t.http.get(`/v1/ops/rto-transfers/${id}`)).expect(200)).body.data as RtoTransferView;
  const transferFor = async (vehicleId: string) => (await migratorQuery<{ id: string }>(`select id from vehicle.rto_transfers where vehicle_id = $1 order by created_at desc limit 1`, [vehicleId]))[0]!.id;

  /** Moves a car from Trust Drive to a private buyer (as a delivered sale would). */
  async function soldToPerson() {
    const car = await certifiedStockCar(t, ops, qc);
    const buyer = await login(t, randomPhone());
    const [party] = await migratorQuery<{ id: string }>(`select id from identity.parties where user_id = $1`, [buyer.userId]);
    const db = t.app.get<Db>(DB);
    await db.transaction().execute((trx) => t.app.get(VehicleService).transferOwnership(trx, car.vehicleId, TD, party!.id, 'sale_order', randomUUID(), new Date()));
    return { car, buyer, id: await transferFor(car.vehicleId) };
  }

  it('Trust Drive files the transfer: documents checked by a second person, submitted, rejected, resubmitted, new RC', async () => {
    const { car, buyer, id } = await soldToPerson();
    let v = await view(id);
    expect(v).toMatchObject({ responsible: 'trust_drive', status: 'documents_pending', from_name: 'Trust Drive', overdue: false });
    expect(v.documents).toHaveLength(7);
    expect(new Date(v.due_at).getTime() - Date.now()).toBeGreaterThan(29 * 86_400_000);

    // Submitting before the papers are checked is refused, listing what is missing.
    const early = await ops.auth(t.http.post(`/v1/ops/rto-transfers/${id}/submit`)).send({ version: v.version, rto_office: 'KA-03 Indiranagar', application_number: 'KA0320260001', fees_paise: 150000 });
    expect(early.status).toBe(409);
    expect(early.body.error.code).toBe('RTO_DOCUMENTS_INCOMPLETE');

    for (const d of v.documents) {
      const media = await uploadFile(t, ops, 'vehicle_document', 'application/pdf');
      await ops.auth(t.http.post(`/v1/ops/rto-transfers/${id}/documents/${d.doc_type}`)).send({ media_id: media }).expect(200);
    }
    await ops.auth(t.http.post(`/v1/ops/rto-transfers/${id}/documents/form_29/verify`)).send({ status: 'verified' }).expect(403); // uploader
    await ops2.auth(t.http.post(`/v1/ops/rto-transfers/${id}/documents/puc/verify`)).send({ status: 'rejected' }).expect(422); // needs a note
    await ops2.auth(t.http.post(`/v1/ops/rto-transfers/${id}/documents/puc/verify`)).send({ status: 'rejected', note: 'PUC expired last month' }).expect(200);
    await ops.auth(t.http.post(`/v1/ops/rto-transfers/${id}/documents/noc_financier`)).send({ media_id: await uploadFile(t, ops, 'vehicle_document') }).expect(422); // not hypothecated
    v = await view(id);
    expect(v.submit_blockers.join(' ')).toMatch(/Pollution certificate \(PUC\) was rejected/);
    await ops.auth(t.http.post(`/v1/ops/rto-transfers/${id}/documents/puc`)).send({ media_id: await uploadFile(t, ops, 'vehicle_document', 'application/pdf') }).expect(200);
    for (const d of v.documents) await ops2.auth(t.http.post(`/v1/ops/rto-transfers/${id}/documents/${d.doc_type}/verify`)).send({ status: 'verified' }).expect(200);
    v = await view(id);
    expect(v.submit_blockers).toEqual([]);

    v = (await ops.auth(t.http.post(`/v1/ops/rto-transfers/${id}/submit`)).send({ version: v.version, rto_office: 'KA-03 Indiranagar', application_number: 'ka0320260001', fees_paise: 150000 }).expect(200)).body.data;
    expect(v).toMatchObject({ status: 'submitted', application_number: 'KA0320260001' });
    v = (await ops.auth(t.http.post(`/v1/ops/rto-transfers/${id}/reject`)).send({ version: v.version, reason: 'RTO wants the buyer’s signature on Form 30 again' }).expect(200)).body.data;
    expect(v.status).toBe('rejected');
    v = (await ops.auth(t.http.post(`/v1/ops/rto-transfers/${id}/reopen`)).send({ version: v.version }).expect(200)).body.data;
    v = (await ops.auth(t.http.post(`/v1/ops/rto-transfers/${id}/submit`)).send({ version: v.version, rto_office: 'KA-03 Indiranagar', application_number: 'KA0320260002', fees_paise: 150000 }).expect(200)).body.data;

    // The buyer sees it coming (without the documents) and cannot send proof for a transfer we file.
    const mine = (await buyer.auth(t.http.get('/v1/me/rto-transfers')).expect(200)).body.data as RtoTransferView[];
    expect(mine[0]).toMatchObject({ id, direction: 'incoming', status: 'submitted', documents: [] });
    const rc = await uploadFile(t, ops, 'vehicle_document', 'application/pdf');
    await ops.auth(t.http.post(`/v1/ops/rto-transfers/${id}/approve`)).send({ version: v.version, new_rc_number: car.registration, rc_issued_on: '2099-01-01', rc_media_id: rc }).expect(422);
    v = (await ops.auth(t.http.post(`/v1/ops/rto-transfers/${id}/approve`)).send({ version: v.version, new_rc_number: car.registration, rc_issued_on: today(), rc_media_id: rc }).expect(200)).body.data;
    expect(v.status).toBe('approved');
    const [own] = await migratorQuery<{ rto_transfer_status: string }>(`select rto_transfer_status from vehicle.vehicle_ownerships where id = (select ownership_id from vehicle.rto_transfers where id = $1)`, [id]);
    expect(own!.rto_transfer_status).toBe('done');
    await drainOutbox(t);
    const inbox = (await buyer.auth(t.http.get('/v1/me/notifications')).expect(200)).body.data.items as { title: string }[];
    expect(inbox.map((i) => i.title)).toContain(`RC for ${car.registration} is now in your name`);
    // Only RTO staff see the back-office list.
    await finance.auth(t.http.get('/v1/ops/rto-transfers')).expect(403);
  }, 120_000);

  it('a dealer files their own transfer after an auction: overdue reminder, proof, ops approval, vehicle history', async () => {
    const dealer = await activeDealer(t, ops, finance, 'Roshan');
    const car = await certifiedStockCar(t, ops, qc);
    const a = await ops.auth(t.http.post('/v1/ops/auctions')).send({ inventory_unit_id: car.unitId, start_price_paise: 40000000, format: 'sealed', start_at: new Date().toISOString(), duration_hours: 2 }).expect(201);
    await ops.auth(t.http.post(`/v1/ops/auctions/${a.body.data.id}/schedule`)).send({ version: a.body.data.version }).expect(200);
    await dealer.session.auth(t.http.post(`/v1/dealer/auctions/${a.body.data.id}/bids`)).set('Idempotency-Key', randomUUID()).send({ amount_paise: 45000000 }).expect(201);
    await migratorQuery(`update auction.auctions set start_at = now() - interval '3 hours', end_at = now() - interval '1 second' where id = $1`, [a.body.data.id]);
    await t.app.get(AuctionsService).tick();
    const acc = (await ops.auth(t.http.post(`/v1/ops/auctions/${a.body.data.id}/accept`)).expect(200)).body.data;
    await dealer.session.auth(t.http.post(`/v1/dealer/auctions/${a.body.data.id}/confirm`)).expect(200);
    await ops.auth(t.http.post(`/v1/ops/auctions/${a.body.data.id}/complete`)).send({ version: acc.version, handover_km: 42200, payment_reference: `RTO${randomUUID().slice(0, 6)}` }).expect(200);

    const id = await transferFor(car.vehicleId);
    let v = await view(id);
    expect(v).toMatchObject({ responsible: 'dealer', source_type: 'auction_result', submit_blockers: [] });
    const mine = (await dealer.session.auth(t.http.get('/v1/me/rto-transfers')).expect(200)).body.data as RtoTransferView[];
    expect(mine.find((x) => x.id === id)).toMatchObject({ direction: 'incoming', responsible: 'dealer' });

    // Past the 30 days: an ops task and a reminder to the dealer, once.
    await migratorQuery(`update vehicle.rto_transfers set due_at = now() - interval '1 day' where id = $1`, [id]);
    const rto = t.app.get(RtoTransfersService);
    expect(await rto.remindOverdue()).toBeGreaterThanOrEqual(1);
    await rto.remindOverdue();
    await drainOutbox(t);
    const [task] = await migratorQuery<{ n: number }>(`select count(*)::int as n from ops.ops_tasks where entity_id = $1 and type = 'rto_overdue' and status = 'open'`, [id]);
    expect(task!.n).toBe(1);
    const inbox = (await dealer.session.auth(t.http.get('/v1/me/notifications')).expect(200)).body.data.items as { title: string }[];
    expect(inbox.filter((i) => i.title.startsWith('RTO transfer for')).length).toBe(1);
    expect((await ops.auth(t.http.get('/v1/ops/rto-transfers?overdue=true')).expect(200)).body.data.some((x: RtoTransferView) => x.id === id)).toBe(true);

    // The dealer sends the new RC; someone else's file or a future date is refused.
    const opsFile = await uploadFile(t, ops, 'vehicle_document');
    await dealer.session.auth(t.http.post(`/v1/me/rto-transfers/${id}/proof`)).send({ new_rc_number: car.registration, rc_issued_on: today(), media_id: opsFile }).expect(422);
    const file = await uploadFile(t, dealer.session, 'dealer_document', 'application/pdf');
    const stranger = await login(t, randomPhone());
    await stranger.auth(t.http.post(`/v1/me/rto-transfers/${id}/proof`)).send({ new_rc_number: car.registration, rc_issued_on: today(), media_id: file }).expect(404);
    v = (await dealer.session.auth(t.http.post(`/v1/me/rto-transfers/${id}/proof`)).send({ new_rc_number: car.registration, rc_issued_on: today(), media_id: file, rto_office: 'KA-51 Electronic City' }).expect(200)).body.data;
    expect(v.status).toBe('submitted');
    v = await view(id);
    v = (await ops.auth(t.http.post(`/v1/ops/rto-transfers/${id}/approve`)).send({ version: v.version, new_rc_number: car.registration, rc_issued_on: today(), rc_media_id: file }).expect(200)).body.data;
    expect(v.status).toBe('approved');
    const [open] = await migratorQuery<{ n: number }>(`select count(*)::int as n from ops.ops_tasks where entity_id = $1 and status = 'open'`, [id]);
    expect(open!.n).toBe(0);
    const history = (await ops.auth(t.http.get(`/v1/ops/vehicles/${car.vehicleId}/history`)).expect(200)).body.data;
    expect(history.events.map((e: { title: string }) => e.title)).toEqual(expect.arrayContaining([`New RC issued (${v.transfer_number})`]));
  }, 120_000);

  it('decision D11: listing a car before its RC is in our name can be switched off', async () => {
    const car = await certifiedStockCar(t, ops, qc);
    const seller = await login(t, randomPhone());
    const [party] = await migratorQuery<{ id: string }>(`select id from identity.parties where user_id = $1`, [seller.userId]);
    const db = t.app.get<Db>(DB);
    await db.transaction().execute((trx) => t.app.get(VehicleService).transferOwnership(trx, car.vehicleId, party!.id, TD, 'purchase_order', randomUUID(), new Date()));
    const rto = t.app.get(RtoTransfersService);
    expect(await rto.listingBlocker(db, car.vehicleId)).toBeNull(); // default: allowed
    // Switched off (inside a transaction that is rolled back, so other tests keep the default).
    const blocked = await db
      .transaction()
      .execute(async (trx) => {
        await trx.insertInto('ops.system_settings').values({ key: 'rto.allow_listing_before_transfer', version: 999, value: 'false' }).execute();
        const msg = await rto.listingBlocker(trx, car.vehicleId);
        throw Object.assign(new Error('rollback'), { msg });
      })
      .catch((e: { msg: string | null }) => e.msg);
    expect(blocked).toMatch(/not in Trust Drive's name yet/);
  });
});
