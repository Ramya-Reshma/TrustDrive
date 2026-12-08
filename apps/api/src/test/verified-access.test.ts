/**
 * TrustDrive verified listings (ADR 0016). Phase 8: the spec's 8 notification events end to end, and access control on
 * every verified-listing endpoint for every kind of user (signed out, buyer, the seller, another seller, the assigned
 * inspector, another inspector, QC, admin). Denied calls change nothing.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { drainOutbox, makeInspector, submitVerifiedListing, uploadFile, verifiedReadyForDecision, type Inspector, type VerifiedSubmission } from './fixtures';
import { bootApp, login, loginStaff, migratorQuery, randomPhone, type Session, type TestApp } from './helpers';

const UNIQUE_PRICE = 612_345_00;
const tomorrow = () => new Date(Date.now() + 86_400_000).toISOString();

async function titles(userId: string): Promise<string[]> {
  const rows = await migratorQuery<{ title: string }>(`select title from notify.notifications where recipient_user_id = $1 and channel = 'in_app' order by created_at`, [userId]);
  return rows.map((r) => r.title);
}

describe('TrustDrive verified listings: notifications and access control (phase 8)', () => {
  let t: TestApp;
  let admin: Session;
  let qc: Session;
  let inspector: Inspector;
  let other: Inspector;

  beforeAll(async () => {
    t = await bootApp();
    admin = await loginStaff(t, 'admin');
    qc = await loginStaff(t, 'qc_reviewer');
    inspector = await makeInspector(t);
    other = await makeInspector(t);
  });
  afterAll(async () => t?.close());

  const sub = async (id: string) => (await admin.auth(t.http.get(`/v1/ops/verified/${id}`)).expect(200)).body.data;

  async function publish(s: VerifiedSubmission) {
    const v = await sub(s.id);
    return (
      await admin
        .auth(t.http.post(`/v1/ops/verified/${s.id}/approve`))
        .send({ version: v.version, photo_media_ids: v.photos.slice(0, 5).map((p: { media_id: string }) => p.media_id), public_remarks: 'Well kept.', plates_checked: true })
        .expect(200)
    ).body.data;
  }

  it('sends all 8 notifications the spec lists, to the right people, without identifiers for sellers and buyers', async () => {
    // A buyer saved a search that this car will match (the unique price keeps other tests' cars out).
    const buyer = await login(t, randomPhone());
    await buyer.auth(t.http.post('/v1/me/saved-searches')).send({ name: 'Exact price', filters: { price_min: UNIQUE_PRICE, price_max: UNIQUE_PRICE } }).expect(201);

    // 1–4: submitted, inspector assigned, inspection started and completed (and QC approved, priced).
    const s = await verifiedReadyForDecision(t, { admin, qc, inspector }, { pricePaise: UNIQUE_PRICE });
    await drainOutbox(t);
    const v = await sub(s.id);
    const title = `2019 ${v.make} ${v.model}`;
    const adminSaw = await titles(admin.userId);
    expect(adminSaw).toEqual(expect.arrayContaining([`New car to verify: ${s.tdNumber}`, `Inspection started: ${s.tdNumber}`, `Inspection report in: ${s.tdNumber}`, `Ready for final approval: ${s.tdNumber}`]));
    expect(await titles(inspector.session.userId)).toContain(`New inspection: ${title} (${s.tdNumber})`);

    // 6–8: approval tells the seller once; publishing updates the buyer listing and alerts the saved search; the PDF
    // is on the car page and everyone concerned hears about it.
    const before = (await titles(s.seller.userId)).length;
    const live = await publish(s);
    await drainOutbox(t);
    await drainOutbox(t);
    const sellerSaw = await titles(s.seller.userId);
    const fresh = sellerSaw.slice(before);
    expect(fresh).toContain(`TrustDrive approved your ${title}`);
    expect(fresh).toContain(`Your ${title}’s TrustDrive report is ready`);
    expect(fresh.filter((x) => /approved|live/.test(x))).toHaveLength(1); // one message for approve-and-publish
    const found = (await t.http.get('/v1/cars').query({ price_min: UNIQUE_PRICE, price_max: UNIQUE_PRICE }).expect(200)).body.data;
    expect(found.map((c: { id: string }) => c.id)).toEqual([live.listing.id]);
    await buyer.auth(t.http.get('/v1/me/notifications')).expect(200);
    expect(await titles(buyer.userId)).toContain(`New: ${title}, ₹6,12,345`);
    expect((await t.http.get(`/v1/cars/${live.listing.slug}`).expect(200)).body.data.report_pdf_url).toBe(`/v1/cars/${live.listing.slug}/report.pdf`);
    // The seller's own page links to the live car and its report.
    const own = (await s.seller.auth(t.http.get(`/v1/me/listing-submissions/${s.id}`)).expect(200)).body.data;
    expect(own.live).toEqual({ car_url: `/cars/${live.listing.slug}`, report_pdf_url: `/v1/cars/${live.listing.slug}/report.pdf` });
    expect(await titles(admin.userId)).toEqual(expect.arrayContaining([`Published: ${s.tdNumber}`, `Buyer report ready: ${s.tdNumber}`]));

    // A price change updates the report: admins hear, the seller only about the new amount (not a second "ready").
    await admin.auth(t.http.put(`/v1/ops/verified/${s.id}/final-price`)).send({ version: (await sub(s.id)).version, final_price_paise: UNIQUE_PRICE - 5000_00, remark: 'Small cut' }).expect(200);
    await drainOutbox(t);
    await drainOutbox(t);
    expect(await titles(admin.userId)).toContain(`Buyer report updated: ${s.tdNumber}`);
    expect((await titles(s.seller.userId)).filter((x) => x.includes('report is ready'))).toHaveLength(1);

    // Off sale and back: the seller hears both.
    const off = (await admin.auth(t.http.post(`/v1/ops/verified/${s.id}/unpublish`)).send({ version: (await sub(s.id)).version, reason: 'Seller travelling' }).expect(200)).body.data;
    await admin.auth(t.http.post(`/v1/ops/verified/${s.id}/publish`)).send({ version: off.version }).expect(200);
    await drainOutbox(t);
    expect(await titles(s.seller.userId)).toEqual(expect.arrayContaining([`Your ${title} is off sale for now`, `Your ${title} is live again`]));

    // Seller and buyer messages never carry the registration or the TrustDrive id.
    const outside = await migratorQuery<{ title: string; body: string }>(`select title, body from notify.notifications where recipient_user_id = any($1)`, [[s.seller.userId, buyer.userId]]);
    expect(JSON.stringify(outside)).not.toContain(s.registration);
    expect(JSON.stringify(outside)).not.toContain(s.tdNumber);

    // 5: a correction request reaches the seller with the admin's note.
    const c = await submitVerifiedListing(t);
    const r = await admin.auth(t.http.post(`/v1/ops/verified/${c.id}/start-review`)).send({ version: (await sub(c.id)).version }).expect(200);
    await admin.auth(t.http.post(`/v1/ops/verified/${c.id}/request-correction`)).send({ version: r.body.data.version, note: 'Please retake the boot photo' }).expect(200);
    await drainOutbox(t);
    const note = await migratorQuery<{ title: string; body: string }>(`select title, body from notify.notifications where recipient_user_id = $1 and title like 'Please update%'`, [c.seller.userId]);
    expect(note[0]?.body).toBe('Please retake the boot photo');
  });

  it('every verified-listing endpoint refuses the wrong people, and refused calls change nothing', async () => {
    // A car waiting for the final decision (so every admin action would be possible), its seller, and the people around it.
    const s = await verifiedReadyForDecision(t, { admin, qc, inspector });
    const otherSeller = await submitVerifiedListing(t);
    const buyer = await login(t, randomPhone());
    const anon = { auth: (r: ReturnType<TestApp['http']['get']>) => r };
    const v = await sub(s.id);
    const jobId = v.inspection.job_id;
    const photo = v.photos[0].media_id;
    const before = { status: v.status, version: v.version, prices: v.price_history.length };

    type Who = { name: string; session: { auth: Session['auth'] } };
    const people: Record<string, Who> = {
      anon: { name: 'signed out', session: anon as never },
      buyer: { name: 'buyer', session: buyer },
      owner: { name: 'the seller', session: s.seller },
      otherSeller: { name: 'another seller', session: otherSeller.seller },
      inspector: { name: 'the assigned inspector', session: inspector.session },
      otherInspector: { name: 'another inspector', session: other.session },
      qc: { name: 'QC', session: qc },
    };
    const call = (method: 'get' | 'post' | 'put' | 'delete', path: string, body?: object) => (who: Who) => {
      const req = who.session.auth(t.http[method](path));
      return body ? req.send(body) : req;
    };

    // Back office: only admins. Signed out 401, everyone else 403.
    const ops: [string, ReturnType<typeof call>][] = [
      ['summary', call('get', '/v1/ops/verified/summary')],
      ['inspectors', call('get', '/v1/ops/verified/inspectors')],
      ['list', call('get', '/v1/ops/verified')],
      ['view', call('get', `/v1/ops/verified/${s.id}`)],
      ['start review', call('post', `/v1/ops/verified/${s.id}/start-review`, { version: v.version })],
      ['correction', call('post', `/v1/ops/verified/${s.id}/request-correction`, { version: v.version, note: 'Change it please' })],
      ['reject', call('post', `/v1/ops/verified/${s.id}/reject`, { version: v.version, reason: 'Not for us, sorry' })],
      ['final price', call('put', `/v1/ops/verified/${s.id}/final-price`, { version: v.version, final_price_paise: 1_00, remark: 'Cheap' })],
      ['assign', call('post', `/v1/ops/verified/${s.id}/assign-inspector`, { version: v.version, inspector_id: other.session.userId, scheduled_start: tomorrow(), address: 'Somewhere 12' })],
      ['approve', call('post', `/v1/ops/verified/${s.id}/approve`, { version: v.version, photo_media_ids: v.photos.slice(0, 4).map((p: { media_id: string }) => p.media_id), plates_checked: true })],
      ['reinspection', call('post', `/v1/ops/verified/${s.id}/request-reinspection`, { version: v.version, inspector_id: other.session.userId, scheduled_start: tomorrow(), address: 'Somewhere 12', reason: 'Look again' })],
      ['unpublish', call('post', `/v1/ops/verified/${s.id}/unpublish`, { version: v.version, reason: 'Take it down' })],
      ['publish', call('post', `/v1/ops/verified/${s.id}/publish`, { version: v.version })],
      ['report pdf', call('post', `/v1/ops/verified/${s.id}/report-pdf`)],
    ];
    for (const [what, req] of ops) {
      for (const [key, who] of Object.entries(people)) {
        const res = await req(who);
        expect(res.status, `${what} by ${who.name}`).toBe(key === 'anon' ? 401 : 403);
      }
    }

    // Seller portal: only one's own submissions.
    const mine = (await s.seller.auth(t.http.get('/v1/me/listing-submissions')).expect(200)).body.data.map((x: { id: string }) => x.id);
    expect(mine).toContain(s.id);
    expect(mine).not.toContain(otherSeller.id);
    await t.http.get('/v1/me/listing-submissions').expect(401);
    await s.seller.auth(t.http.get(`/v1/me/listing-submissions/${s.id}`)).expect(200);
    for (const who of [otherSeller.seller, buyer]) {
      await who.auth(t.http.get(`/v1/me/listing-submissions/${s.id}`)).expect(404);
      await who.auth(t.http.put(`/v1/me/listing-submissions/${s.id}`)).send({}).expect((r) => expect([404, 422]).toContain(r.status));
    }
    await t.http.get(`/v1/me/listing-submissions/${s.id}`).expect(401);

    // Inspector portal: inspectors only, and only their own jobs.
    for (const [key, who] of Object.entries(people)) {
      if (key === 'inspector' || key === 'otherInspector') continue;
      const res = await call('get', '/v1/inspector/jobs')(who);
      expect(res.status, `inspector jobs by ${who.name}`).toBe(key === 'anon' ? 401 : 403);
    }
    const jobCalls: [string, ReturnType<typeof call>][] = [
      ['view', call('get', `/v1/inspector/jobs/${jobId}`)],
      ['start', call('post', `/v1/inspector/jobs/${jobId}/start`, { lat: 12.9, lng: 77.5, accuracy_m: 10 })],
      ['report', call('put', `/v1/inspector/jobs/${jobId}/report`, { odometer_km: 1 })],
      ['photo', call('post', `/v1/inspector/jobs/${jobId}/photos`, { media_id: randomUUID(), shot_code: 'extra' })],
      ['remove photo', call('delete', `/v1/inspector/jobs/${jobId}/photos/${randomUUID()}`)],
      ['submit', call('post', `/v1/inspector/jobs/${jobId}/submit`)],
    ];
    for (const [what, req] of jobCalls) {
      expect((await req(people.otherInspector!)).status, `job ${what} by another inspector`).toBe(404);
      expect((await req(people.buyer!)).status, `job ${what} by a buyer`).toBe(403);
      expect((await req(people.anon!)).status, `job ${what} signed out`).toBe(401);
    }

    // The seller's original photos: the seller and admins; the inspector only while the job is open (it is closed now).
    await s.seller.auth(t.http.get(`/v1/media/${photo}/url`)).expect(200);
    await admin.auth(t.http.get(`/v1/media/${photo}/url`)).expect(200);
    for (const who of [otherSeller.seller, buyer, other.session, inspector.session, qc]) {
      expect((await who.auth(t.http.get(`/v1/media/${photo}/url`))).status).toBe(404);
    }
    await t.http.get(`/v1/media/${photo}/url`).expect(401);
    // Uploads land as the uploader's own, private files: nobody else can attach someone's upload to their job.
    const stray = await uploadFile(t, otherSeller.seller, 'inspection').catch(() => null);
    if (stray) await other.session.auth(t.http.post(`/v1/inspector/jobs/${jobId}/photos`)).send({ media_id: stray, shot_code: 'extra' }).expect(404);

    // Nothing changed.
    const after = await sub(s.id);
    expect({ status: after.status, version: after.version, prices: after.price_history.length }).toEqual(before);
    expect(after.listing).toBeNull();

    // Buyers: published cars and their PDF only. A car still in review has no public page.
    const live = await publish(s);
    await drainOutbox(t);
    await t.http.get(`/v1/cars/${live.listing.slug}`).expect(200);
    await t.http.get(`/v1/cars/${live.listing.slug}/report.pdf`).expect(200);
    const [pending] = await migratorQuery<{ n: string }>(`select count(*) as n from listing.listings l join acquisition.listing_submissions s on s.vehicle_id = l.vehicle_id where s.id = $1`, [otherSeller.id]);
    expect(Number(pending!.n)).toBe(0);
  });
});
