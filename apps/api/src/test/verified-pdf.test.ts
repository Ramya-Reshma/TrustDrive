/**
 * TrustDrive verified listings (ADR 0016). Phase 7: the branded PDF report. Made automatically when the car is
 * published and again when what buyers see changes (the price); identical content makes no new version. Built only
 * from the public car page and checked word by word: no registration, TrustDrive id, seller or inspector notes, and
 * photos without their file metadata. Downloadable only while the listing is live.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { assertNoIdentifiers } from '../listing/public-view';
import { pdfStrings, render } from '../listing/report-pdf.service';
import { drainOutbox, makeInspector, TEST_EXIF_MARKER, verifiedReadyForDecision, type Inspector, type VerifiedSubmission } from './fixtures';
import { bootApp, login, loginStaff, migratorQuery, randomPhone, type Session, type TestApp } from './helpers';

/** Reads a response body as raw bytes. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- superagent's parser types its response loosely
const binary = (res: any, cb: (err: Error | null, body: any) => void) => {
  const chunks: Buffer[] = [];
  res.on('data', (c: Buffer) => chunks.push(c));
  res.on('end', () => cb(null, Buffer.concat(chunks)));
};

describe('TrustDrive verified listings: the PDF report (phase 7)', () => {
  let t: TestApp;
  let admin: Session;
  let qc: Session;
  let inspector: Inspector;

  beforeAll(async () => {
    t = await bootApp();
    admin = await loginStaff(t, 'admin');
    qc = await loginStaff(t, 'qc_reviewer');
    inspector = await makeInspector(t);
  });
  afterAll(async () => t?.close());

  const sub = async (id: string) => (await admin.auth(t.http.get(`/v1/ops/verified/${id}`)).expect(200)).body.data;
  const versions = (listingId: string) =>
    migratorQuery<{ version: number; reason: string; reference: string }>(`select version, reason, reference from listing.listing_report_pdfs where listing_id = $1 order by version`, [listingId]);

  async function publish(s: VerifiedSubmission) {
    const v = await sub(s.id);
    const ids = v.photos.slice(0, 6).map((p: { media_id: string }) => p.media_id);
    return (
      await admin
        .auth(t.http.post(`/v1/ops/verified/${s.id}/approve`))
        .send({ version: v.version, photo_media_ids: ids, public_remarks: 'Well kept. Front bumper scuffed.', highlights: ['Single owner', 'Service records'], plates_checked: true })
        .expect(200)
    ).body.data;
  }

  const download = async (slug: string, status = 200) => t.http.get(`/v1/cars/${slug}/report.pdf`).buffer(true).parse(binary).expect(status);

  it('is made on publishing, downloads as a branded PDF, and carries only what buyers may see', async () => {
    const s = await verifiedReadyForDecision(t, { admin, qc, inspector });
    const live = await publish(s);
    // Not there until the worker has run; the page offers no link meanwhile.
    expect((await t.http.get(`/v1/cars/${live.listing.slug}`).expect(200)).body.data.report_pdf_url).toBeNull();
    await download(live.listing.slug, 404);
    await drainOutbox(t);

    const [v1] = await versions(live.listing.id);
    expect(v1).toMatchObject({ version: 1, reason: 'published' });
    expect(v1!.reference).toMatch(/^R-[0-9A-F]{8}$/);
    const page = (await t.http.get(`/v1/cars/${live.listing.slug}`).expect(200)).body.data;
    expect(page.report_pdf_url).toBe(`/v1/cars/${live.listing.slug}/report.pdf`);

    const res = await download(live.listing.slug);
    expect(res.headers['content-type']).toBe('application/pdf');
    expect(res.headers['content-disposition']).toMatch(new RegExp(`^attachment; filename="TrustDrive-report-2019-.*-${v1!.reference}\\.pdf"$`));
    const pdf = res.body as Buffer;
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    const text = pdfStrings(pdf);
    for (const shown of ['TRUST', 'DRIVE', 'LISTED BY TRUSTDRIVE', page.title, 'Rs. 6,10,000', 'Single owner', 'The 10 checks', 'Exterior condition', 'Poor', 'Average', 'Not verified', 'Well kept. Front bumper scuffed.', v1!.reference]) {
      expect(text).toContain(shown);
    }
    const [l] = await migratorQuery<{ listing_number: string }>(`select listing_number from listing.listings where id = $1`, [live.listing.id]);
    for (const hidden of [s.registration, s.registration.slice(0, 4), s.tdNumber, s.tdNumber.replace('-', ''), 'Ravi', '9876543210', 'Seller wants cash', 'rear number plate', 'Agreed on call', l!.listing_number]) {
      expect(text).not.toContain(hidden);
    }
    // Photos inside the PDF are the clean public copies: no camera metadata from the seller's files.
    expect(pdf.includes(Buffer.from(TEST_EXIF_MARKER))).toBe(false);
    expect(pdf.includes(Buffer.from('/Subtype /Image'))).toBe(true);

    // The admin sees it on the review page.
    expect((await sub(s.id)).report_pdf).toMatchObject({ reference: v1!.reference, version: 1, reason: 'published', url: page.report_pdf_url });
  });

  it('is made again when the price changes, never for nothing, and only while the car is live', async () => {
    const s = await verifiedReadyForDecision(t, { admin, qc, inspector });
    const live = await publish(s);
    await drainOutbox(t);
    await admin.auth(t.http.put(`/v1/ops/verified/${s.id}/final-price`)).send({ version: (await sub(s.id)).version, final_price_paise: 595000_00, remark: 'Seller agreed a cut' }).expect(200);
    await drainOutbox(t);
    await drainOutbox(t);
    const after = await versions(live.listing.id);
    expect(after.map((v) => [v.version, v.reason])).toEqual([
      [1, 'published'],
      [2, 'price_changed'],
    ]);
    expect(after[1]!.reference).toBe(after[0]!.reference);
    const text = pdfStrings((await download(live.listing.slug)).body as Buffer);
    expect(text).toContain('Rs. 5,95,000');
    expect(text).toContain('version 2');
    expect(text).not.toContain('Rs. 6,10,000');

    // The admin can make it again by hand (e.g. after a failure); others can't.
    const customer = await login(t, randomPhone());
    await customer.auth(t.http.post(`/v1/ops/verified/${s.id}/report-pdf`)).expect(403);
    await inspector.session.auth(t.http.post(`/v1/ops/verified/${s.id}/report-pdf`)).expect(403);
    const manual = (await admin.auth(t.http.post(`/v1/ops/verified/${s.id}/report-pdf`)).expect(200)).body.data;
    expect(manual.report_pdf).toMatchObject({ version: 3, reason: 'manual' });

    // Off sale: no download. Published again: a new listing with its own report.
    const off = (await admin.auth(t.http.post(`/v1/ops/verified/${s.id}/unpublish`)).send({ version: manual.version, reason: 'Seller travelling' }).expect(200)).body.data;
    await download(live.listing.slug, 404);
    await admin.auth(t.http.post(`/v1/ops/verified/${s.id}/report-pdf`)).expect(409);
    const back = (await admin.auth(t.http.post(`/v1/ops/verified/${s.id}/publish`)).send({ version: off.version }).expect(200)).body.data;
    await drainOutbox(t);
    const fresh = await versions(back.listing.id);
    expect(fresh.map((v) => [v.version, v.reason])).toEqual([[1, 'published']]);
    expect(fresh[0]!.reference).not.toBe(after[0]!.reference);
    await download(back.listing.slug);

    // Other routes have no such report.
    const owner = await migratorQuery<{ slug: string }>(`select slug from listing.listings where channel <> 'verified' and status = 'published' limit 1`);
    if (owner[0]) await download(owner[0].slug, 404);
    await t.http.get('/v1/cars/not-a-car-at-all/report.pdf').expect(404);
  });

  it('refuses to store a PDF that would carry an identifier, at the file level as well as the page level', async () => {
    // File level: whatever reaches the renderer, the finished PDF is checked word by word.
    const car = {
      title: '2019 Hyundai Creta',
      km: 41000,
      fuel: 'petrol',
      transmission: null,
      city: 'Bengaluru',
      price_paise: 600000_00,
      highlights: [],
      report: { version: 1, overall_score: 9, inspected_at: new Date().toISOString(), sections: [], red_flags: [], tyres: [], damages: [] },
      verified: { listed_by: 'TrustDrive' as const, remarks: 'Number KA 05 MN 1234 if you ask', checks: [] },
    };
    const pdf = await render(car as never, { reference: 'R-00000000', version: 1, generatedAt: new Date(), images: [] });
    expect(() => assertNoIdentifiers(pdfStrings(pdf), { registration: 'KA05MN1234', tdNumber: 'TD-999999' }, 'test')).toThrow();

    // Page level, end to end: bad data on a live listing stops the PDF being made; nothing new is stored.
    const s = await verifiedReadyForDecision(t, { admin, qc, inspector });
    const live = await publish(s);
    await drainOutbox(t);
    await migratorQuery(`update listing.listings set highlights = array['Reg ' || $2] where id = $1`, [live.listing.id, s.registration]);
    await admin.auth(t.http.post(`/v1/ops/verified/${s.id}/report-pdf`)).expect(500);
    expect((await versions(live.listing.id)).map((v) => v.version)).toEqual([1]);
    await migratorQuery(`update listing.listings set highlights = array['Single owner'] where id = $1`, [live.listing.id]);
  });
});
