/**
 * TrustDrive verified listings (ADR 0016). Phase 3: the admin dashboard and review, the agreed price with its
 * history, corrections and rejection, and booking the inspector.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { drainOutbox, makeInspector, submitVerifiedListing, type Inspector } from './fixtures';
import { bootApp, loginStaff, migratorQuery, type Session, type TestApp } from './helpers';

const tomorrow = () => new Date(Date.now() + 24 * 3600_000).toISOString();

async function inbox(userId: string, link: string) {
  return migratorQuery<{ title: string; body: string }>(`select title, body from notify.notifications where recipient_user_id = $1 and channel = 'in_app' and link = $2 order by created_at`, [
    userId,
    link,
  ]);
}

describe('TrustDrive verified listings: admin review (phase 3)', () => {
  let t: TestApp;
  let admin: Session;
  let ops: Session;
  let inspector: Inspector;

  beforeAll(async () => {
    t = await bootApp();
    admin = await loginStaff(t, 'admin');
    ops = await loginStaff(t, 'ops');
    inspector = await makeInspector(t);
  });
  afterAll(async () => t?.close());

  const version = async (id: string) => (await admin.auth(t.http.get(`/v1/ops/verified/${id}`)).expect(200)).body.data.version as number;

  it('the dashboard counts, searches and shows both identifiers; only admins get in', async () => {
    const s = await submitVerifiedListing(t);
    const summary = await admin.auth(t.http.get('/v1/ops/verified/summary')).expect(200);
    expect(summary.body.data.total).toBeGreaterThanOrEqual(1);
    expect(summary.body.data.by_status.pending_admin_review).toBeGreaterThanOrEqual(1);
    expect(Object.keys(summary.body.data.by_status)).toHaveLength(11);

    for (const q of [s.tdNumber, s.registration.slice(2, 8).toLowerCase(), 'ravi kum', '43210']) {
      const found = await admin.auth(t.http.get('/v1/ops/verified')).query({ q }).expect(200);
      expect(found.body.data.map((r: { id: string }) => r.id)).toContain(s.id);
    }
    const byStatus = await admin.auth(t.http.get('/v1/ops/verified')).query({ status: 'pending_admin_review' }).expect(200);
    expect(byStatus.body.data.every((r: { status: string }) => r.status === 'pending_admin_review')).toBe(true);
    await admin.auth(t.http.get('/v1/ops/verified')).query({ status: 'nonsense' }).expect(422);

    const view = await admin.auth(t.http.get(`/v1/ops/verified/${s.id}`)).expect(200);
    expect(view.body.data).toMatchObject({ td_number: s.tdNumber, registration: s.registration, seller_name: 'Ravi Kumar', seller_phone: '+919876543210', status: 'pending_admin_review' });
    expect(view.body.data.photos).toHaveLength(20);
    expect(view.body.data.actions).toEqual(expect.arrayContaining(['start_review', 'request_correction', 'reject', 'set_final_price']));
    expect(view.body.data.actions).not.toContain('approve');

    // The admin can open the seller's original photos; every view of these restricted files is logged.
    await admin.auth(t.http.get(`/v1/media/${view.body.data.photos[0].media_id}/url`)).expect(200);
    const log = await migratorQuery(`select 1 from media.media_access_log where media_id = $1 and user_id = $2`, [view.body.data.photos[0].media_id, admin.userId]);
    expect(log).toHaveLength(1);

    for (const who of [ops, s.seller, inspector.session]) {
      await who.auth(t.http.get('/v1/ops/verified')).expect(403);
      await who.auth(t.http.get(`/v1/ops/verified/${s.id}`)).expect(403);
    }
  });

  it('only an admin sets the agreed amount, and every change is kept with who, when and why', async () => {
    const s = await submitVerifiedListing(t);
    const v1 = await version(s.id);
    await admin.auth(t.http.put(`/v1/ops/verified/${s.id}/final-price`)).send({ version: v1, final_price_paise: 600000_00, remark: 'x' }).expect(422);
    await ops.auth(t.http.put(`/v1/ops/verified/${s.id}/final-price`)).send({ version: v1, final_price_paise: 600000_00, remark: 'Agreed on call' }).expect(403);
    await admin.auth(t.http.put(`/v1/ops/verified/${s.id}/final-price`)).send({ version: v1 + 5, final_price_paise: 600000_00, remark: 'Agreed on call' }).expect(409);

    const first = await admin.auth(t.http.put(`/v1/ops/verified/${s.id}/final-price`)).send({ version: v1, final_price_paise: 600000_00, remark: 'Agreed on call' }).expect(200);
    expect(first.body.data.final_price_paise).toBe(600000_00);
    const second = await admin
      .auth(t.http.put(`/v1/ops/verified/${s.id}/final-price`))
      .send({ version: first.body.data.version, final_price_paise: 615000_00, remark: 'Seller fixed the bumper' })
      .expect(200);
    const finals = second.body.data.price_history.filter((p: { field: string }) => p.field === 'final');
    expect(finals).toEqual([
      expect.objectContaining({ previous_paise: null, new_paise: 600000_00, remark: 'Agreed on call' }),
      expect.objectContaining({ previous_paise: 600000_00, new_paise: 615000_00, remark: 'Seller fixed the bumper' }),
    ]);
    const rows = await migratorQuery<{ changed_by: string }>(`select changed_by from acquisition.submission_price_history where submission_id = $1 and field = 'final'`, [s.id]);
    expect(rows.every((r) => r.changed_by === admin.userId)).toBe(true);

    // The seller sees the agreed amount and is told about it.
    const mine = await s.seller.auth(t.http.get(`/v1/me/listing-submissions/${s.id}`)).expect(200);
    expect(mine.body.data.final_price_paise).toBe(615000_00);
    await drainOutbox(t);
    expect((await inbox(s.seller.userId, `/my-submissions/${s.id}`)).map((m) => m.title)).toContain('Agreed amount for your 2019 ' + mine.body.data.make + ' ' + mine.body.data.model);
  });

  it('price history is append-only for the application', async () => {
    const s = await submitVerifiedListing(t);
    const rows = await migratorQuery<{ id: string }>(`select id from acquisition.submission_price_history where submission_id = $1`, [s.id]);
    await expect(t.db.updateTable('acquisition.submission_price_history').set({ remark: 'edited' }).where('id', '=', rows[0]!.id).execute()).rejects.toThrow();
    await expect(t.db.deleteFrom('acquisition.submission_price_history').where('id', '=', rows[0]!.id).execute()).rejects.toThrow();
  });

  it('corrections go to the seller and come back for review', async () => {
    const s = await submitVerifiedListing(t);
    const reviewing = await admin.auth(t.http.post(`/v1/ops/verified/${s.id}/start-review`)).send({ version: await version(s.id) }).expect(200);
    expect(reviewing.body.data.status).toBe('under_admin_review');
    await admin.auth(t.http.post(`/v1/ops/verified/${s.id}/request-correction`)).send({ version: reviewing.body.data.version, note: 'no' }).expect(422);
    const asked = await admin
      .auth(t.http.post(`/v1/ops/verified/${s.id}/request-correction`))
      .send({ version: reviewing.body.data.version, note: 'The odometer photo is blurred, please retake it' })
      .expect(200);
    expect(asked.body.data).toMatchObject({ status: 'correction_required', correction_note: 'The odometer photo is blurred, please retake it' });
    expect(asked.body.data.history.at(-1)).toMatchObject({ event: 'request_correction', remark: 'The odometer photo is blurred, please retake it' });

    await drainOutbox(t);
    expect((await inbox(s.seller.userId, `/my-submissions/${s.id}`)).at(-1)?.body).toBe('The odometer photo is blurred, please retake it');
    const mine = (await s.seller.auth(t.http.get(`/v1/me/listing-submissions/${s.id}`)).expect(200)).body.data;
    expect(mine).toMatchObject({ can_edit: true, correction_note: 'The odometer photo is blurred, please retake it' });

    const { id: _i, td_number: _t, registration: _r, make: _mk, model: _md, city: _c, status: _s, status_label: _sl, correction_note: _cn, rejection_reason: _rr, can_edit: _ce, history: _h, submitted_at: _sa, final_price_paise: _f, ...rest } = mine;
    const fixed = await s.seller
      .auth(t.http.put(`/v1/me/listing-submissions/${s.id}`))
      .send({
        seller_name: rest.seller_name,
        contact_phone: rest.contact_phone.slice(-10),
        make_id: rest.make_id,
        model_id: rest.model_id,
        mfg_year: rest.mfg_year,
        km_driven: rest.km_driven,
        owner_number: rest.owner_number,
        fuel: rest.fuel,
        city_slug: rest.city_slug,
        expected_price_paise: rest.expected_price_paise,
        photos: rest.photos.map((p: { slot: string; media_id: string }) => ({ slot: p.slot, media_id: p.media_id })),
        version: rest.version,
      })
      .expect(200);
    expect(fixed.body.data.status).toBe('pending_admin_review');
    await drainOutbox(t);
    expect((await inbox(admin.userId, `/ops/verified/${s.id}`)).map((m) => m.title)).toContain(`Corrections received: ${s.tdNumber}`);
  });

  it('assigning an inspector books the inspection with instructions, qualifies the lead and tells the inspector', async () => {
    const s = await submitVerifiedListing(t);
    const body = (v: number, over: object = {}) => ({
      version: v,
      inspector_id: inspector.session.userId,
      scheduled_start: tomorrow(),
      address: '12 MG Road, Bengaluru',
      instructions: 'Check the front bumper repaint and the service book',
      ...over,
    });
    // Only from review.
    const early = await admin.auth(t.http.post(`/v1/ops/verified/${s.id}/assign-inspector`)).send(body(await version(s.id))).expect(409);
    expect(early.body.error.code).toBe('INVALID_TRANSITION');
    const reviewing = await admin.auth(t.http.post(`/v1/ops/verified/${s.id}/start-review`)).send({ version: await version(s.id) }).expect(200);

    const list = await admin.auth(t.http.get('/v1/ops/verified/inspectors')).expect(200);
    expect(list.body.data.map((i: { id: string }) => i.id)).toContain(inspector.session.userId);
    await admin.auth(t.http.post(`/v1/ops/verified/${s.id}/assign-inspector`)).send(body(reviewing.body.data.version, { scheduled_start: '2020-01-01T10:00:00Z' })).expect(422);
    await admin.auth(t.http.post(`/v1/ops/verified/${s.id}/assign-inspector`)).send(body(reviewing.body.data.version, { inspector_id: ops.userId })).expect(422);
    const done = await admin.auth(t.http.post(`/v1/ops/verified/${s.id}/assign-inspector`)).send(body(reviewing.body.data.version)).expect(200);

    expect(done.body.data.status).toBe('inspector_assigned');
    expect(done.body.data.inspection).toMatchObject({
      status: 'assigned',
      inspector_id: inspector.session.userId,
      address: '12 MG Road, Bengaluru',
      instructions: 'Check the front bumper repaint and the service book',
    });
    const [job] = await migratorQuery<{ purpose: string; case_status: string; instructions: string }>(
      `select j.purpose, c.status as case_status, j.instructions from inspection.inspection_jobs j join acquisition.acquisition_cases c on c.id = j.case_id where j.id = $1`,
      [done.body.data.inspection.job_id],
    );
    expect(job).toMatchObject({ purpose: 'evaluation', case_status: 'evaluation_scheduled' });

    await drainOutbox(t);
    const msgs = await inbox(inspector.session.userId, `/inspector/jobs/${done.body.data.inspection.job_id}`);
    expect(msgs[0]?.title).toBe(`New inspection: ${done.body.data.mfg_year} ${done.body.data.make} ${done.body.data.model} (${s.tdNumber})`);
    // Booking twice is refused.
    await admin.auth(t.http.post(`/v1/ops/verified/${s.id}/assign-inspector`)).send(body(done.body.data.version)).expect(409);
  });

  it('rejecting closes the lead, cancels the booked inspection, tells the seller why, and locks the price', async () => {
    const s = await submitVerifiedListing(t);
    const r = await admin.auth(t.http.post(`/v1/ops/verified/${s.id}/start-review`)).send({ version: await version(s.id) }).expect(200);
    const a = await admin
      .auth(t.http.post(`/v1/ops/verified/${s.id}/assign-inspector`))
      .send({ version: r.body.data.version, inspector_id: inspector.session.userId, scheduled_start: tomorrow(), address: '5 Residency Road, Bengaluru' })
      .expect(200);
    await admin.auth(t.http.post(`/v1/ops/verified/${s.id}/reject`)).send({ version: a.body.data.version, reason: 'no' }).expect(422);
    const rejected = await admin
      .auth(t.http.post(`/v1/ops/verified/${s.id}/reject`))
      .send({ version: a.body.data.version, reason: 'The car has an open insurance claim' })
      .expect(200);
    expect(rejected.body.data).toMatchObject({ status: 'rejected', rejection_reason: 'The car has an open insurance claim', actions: [] });

    const [row] = await migratorQuery<{ job_status: string; case_status: string }>(
      `select j.status as job_status, c.status as case_status from acquisition.listing_submissions s
         join inspection.inspection_jobs j on j.id = s.inspection_job_id join acquisition.acquisition_cases c on c.id = s.case_id where s.id = $1`,
      [s.id],
    );
    expect(row).toEqual({ job_status: 'cancelled', case_status: 'closed_lost' });
    await admin.auth(t.http.put(`/v1/ops/verified/${s.id}/final-price`)).send({ version: rejected.body.data.version, final_price_paise: 500000_00, remark: 'Too late' }).expect(409);

    await drainOutbox(t);
    expect((await inbox(s.seller.userId, `/my-submissions/${s.id}`)).at(-1)).toMatchObject({ body: 'The car has an open insurance claim' });
    const mine = await s.seller.auth(t.http.get(`/v1/me/listing-submissions/${s.id}`)).expect(200);
    expect(mine.body.data).toMatchObject({ status: 'rejected', rejection_reason: 'The car has an open insurance claim', can_edit: false });
    // The car can be submitted again later: the rejected submission no longer counts as active.
    const [{ n }] = (await migratorQuery<{ n: number }>(`select count(*)::int as n from acquisition.listing_submissions where vehicle_id = (select vehicle_id from acquisition.listing_submissions where id = $1) and status not in ('rejected','sold')`, [s.id])) as [{ n: number }];
    expect(n).toBe(0);
  });

  it('a car in the verified flow is booked only from Verified listings; an earlier unstarted booking gives way', async () => {
    const s = await submitVerifiedListing(t);
    const [c] = await migratorQuery<{ case_id: string; vehicle_id: string; city_id: string; case_version: number }>(
      `select s.case_id, s.vehicle_id, c.city_id, c.version as case_version from acquisition.listing_submissions s join acquisition.acquisition_cases c on c.id = s.case_id where s.id = $1`,
      [s.id],
    );
    // The generic seller-lead page refuses, and says where to go.
    const generic = await admin
      .auth(t.http.post(`/v1/ops/cases/${c!.case_id}/evaluation-jobs`))
      .send({ case_version: c!.case_version, scheduled_start: tomorrow(), address: '1 Lead Street, Bengaluru' })
      .expect(409);
    expect(generic.body.error.message).toBe(`This car is a TrustDrive verified listing (${s.tdNumber}). Book its inspection from Verified listings.`);

    // A booking made before that rule existed (or by another path): assigned, but nobody has started it.
    const stale = `INSP-STALE-${Date.now()}`;
    await migratorQuery(
      `insert into inspection.inspection_jobs (job_number, purpose, vehicle_id, case_id, city_id, address, scheduled_start, scheduled_end, assignee_id, status, created_by)
       values ($1, 'evaluation', $2, $3, $4, 'Old address 12', now() + interval '1 day', now() + interval '1 day 90 minutes', $5, 'assigned', $6)`,
      [stale, c!.vehicle_id, c!.case_id, c!.city_id, inspector.session.userId, admin.userId],
    );
    const r = await admin.auth(t.http.post(`/v1/ops/verified/${s.id}/start-review`)).send({ version: await version(s.id) }).expect(200);
    const booked = (
      await admin
        .auth(t.http.post(`/v1/ops/verified/${s.id}/assign-inspector`))
        .send({ version: r.body.data.version, inspector_id: inspector.session.userId, scheduled_start: tomorrow(), address: '12 MG Road, Bengaluru' })
        .expect(200)
    ).body.data;
    expect(booked.status).toBe('inspector_assigned');
    const jobs = await migratorQuery<{ job_number: string; status: string; cancel_reason: string | null; template_code: string }>(
      `select job_number, status, cancel_reason, template_code from inspection.inspection_jobs where case_id = $1 order by created_at`,
      [c!.case_id],
    );
    expect(jobs).toEqual([
      { job_number: stale, status: 'cancelled', cancel_reason: 'Replaced by the verified-listing inspection booking', template_code: 'standard' },
      { job_number: booked.inspection.job_number, status: 'assigned', cancel_reason: null, template_code: 'verified' },
    ]);

    // A job already under way is never cancelled behind the inspector's back.
    const s2 = await submitVerifiedListing(t);
    const [c2] = await migratorQuery<{ case_id: string; vehicle_id: string; city_id: string }>(
      `select s.case_id, s.vehicle_id, c.city_id from acquisition.listing_submissions s join acquisition.acquisition_cases c on c.id = s.case_id where s.id = $1`,
      [s2.id],
    );
    await migratorQuery(
      `insert into inspection.inspection_jobs (job_number, purpose, vehicle_id, case_id, city_id, address, scheduled_start, scheduled_end, assignee_id, status, created_by)
       values ($1, 'evaluation', $2, $3, $4, 'Old address 12', now(), now() + interval '90 minutes', $5, 'in_progress', $6)`,
      [`INSP-BUSY-${Date.now()}`, c2!.vehicle_id, c2!.case_id, c2!.city_id, inspector.session.userId, admin.userId],
    );
    const r2 = await admin.auth(t.http.post(`/v1/ops/verified/${s2.id}/start-review`)).send({ version: await version(s2.id) }).expect(200);
    const busy = await admin
      .auth(t.http.post(`/v1/ops/verified/${s2.id}/assign-inspector`))
      .send({ version: r2.body.data.version, inspector_id: inspector.session.userId, scheduled_start: tomorrow(), address: '12 MG Road, Bengaluru' })
      .expect(409);
    expect(busy.body.error.message).toMatch(/already under way/);
    expect((await admin.auth(t.http.get(`/v1/ops/verified/${s2.id}`)).expect(200)).body.data.status).toBe('under_admin_review');
  });
});
