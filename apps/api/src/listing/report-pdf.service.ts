import { Inject, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import type { ListingDetail } from '@trust-drive/contracts';
import { createHash, randomBytes } from 'node:crypto';
import PDFDocument from 'pdfkit';
import sharp from 'sharp';
import { AppError, Errors } from '../common/errors';
import { DB, type Db } from '../db/database';
import { STORAGE, type Storage } from '../media/storage';
import { OutboxService } from '../platform/outbox.service';
import { ListingsService } from './listings.service';
import { outsiderVisibleListingMedia } from './public-view';
import { assertNoIdentifiers } from './public-view';

type Reason = 'published' | 'price_changed' | 'manual';

const INK = '#0f172a';
const MUTED = '#64748b';
const LINE = '#e2e8f0';
const GREEN = '#16a34a';
const TONE: Record<string, { bg: string; fg: string }> = {
  good: { bg: '#ecfdf5', fg: '#065f46' },
  average: { bg: '#fffbeb', fg: '#92400e' },
  poor: { bg: '#fef2f2', fg: '#991b1b' },
  unknown: { bg: '#f1f5f9', fg: '#475569' },
};

/** Indian grouping, written "Rs." because the PDF's standard fonts have no rupee sign. */
export const rupees = (paise: number) => `Rs. ${Math.round(paise / 100).toLocaleString('en-IN')}`;

/** The standard PDF fonts cover Windows-1252 only; anything else is dropped rather than printed as garbage. */
const WIN_ANSI_EXTRA = '€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ';
export const pdfSafe = (s: string) =>
  s
    .replace(/₹\s?/g, 'Rs. ')
    .replace(/[^\n\r\t\x20-\x7e\xa0-\xff]/g, (c) => (WIN_ANSI_EXTRA.includes(c) ? c : ''));

/**
 * Every piece of text written into a PDF made here (uncompressed): the hex strings PDFKit uses for standard fonts,
 * decoded. Used to check a finished file before it is stored, and by the tests.
 */
export function pdfStrings(pdf: Buffer): string {
  const raw = pdf.toString('latin1');
  const out: string[] = [];
  for (const m of raw.matchAll(/\[((?:\s*<[0-9a-fA-F]*>\s*-?[\d.]*)+)\s*\]\s*TJ/g)) {
    out.push([...m[1]!.matchAll(/<([0-9a-fA-F]*)>/g)].map((h) => Buffer.from(h[1]!, 'hex').toString('latin1')).join(''));
  }
  for (const m of raw.matchAll(/<([0-9a-fA-F]+)>\s*Tj/g)) out.push(Buffer.from(m[1]!, 'hex').toString('latin1'));
  for (const m of raw.matchAll(/\/(?:Title|Subject|Author|Keywords)\s*\(([^)]*)\)/g)) out.push(m[1]!);
  return out.join('\n');
}

/**
 * The branded "Listed by TrustDrive" PDF report of a verified listing (ADR 0016, phase 7). It is made only from the
 * car's public page (the allow-listed, identifier-checked shape buyers already get) plus its public photo copies,
 * so it can never carry the registration, the TrustDrive id, the seller or inspector notes. The finished file is
 * read back and checked again before it is stored. Generated when the car is published and again whenever what
 * buyers see changes (the price); identical content never makes a new version.
 */
@Injectable()
export class ReportPdfService implements OnModuleInit {
  private readonly log = new Logger('ReportPdf');

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(STORAGE) private readonly storage: Storage,
    private readonly listings: ListingsService,
    private readonly outbox: OutboxService,
  ) {}

  onModuleInit(): void {
    this.outbox.on('listing_submission.published', async (e) => {
      const p = e.payload as { listing_id?: string };
      if (p.listing_id) await this.generate(p.listing_id, 'published');
    });
    this.outbox.on('listing.price_changed', async (e) => {
      const p = e.payload as { listing_id: string };
      const l = await this.db.selectFrom('listing.listings').select(['channel', 'status']).where('id', '=', p.listing_id).executeTakeFirst();
      if (l?.channel === 'verified' && (l.status === 'published' || l.status === 'reserved')) await this.generate(p.listing_id, 'price_changed');
    });
  }

  /** Latest version of a listing's report, if any. */
  async latest(listingId: string) {
    return this.db.selectFrom('listing.listing_report_pdfs').selectAll().where('listing_id', '=', listingId).orderBy('version', 'desc').limit(1).executeTakeFirst();
  }

  /**
   * Makes a new version if what buyers see has changed since the last one. Returns the version that is current
   * afterwards, or null if the listing is not a live verified listing.
   */
  async generate(listingId: string, reason: Reason, actorUserId: string | null = null) {
    const l = await this.db
      .selectFrom('listing.listings as l')
      .innerJoin('vehicle.vehicles as v', 'v.id', 'l.vehicle_id')
      .select(['l.id', 'l.slug', 'l.channel', 'l.status', 'v.registration_normalized', 'v.td_number'])
      .where('l.id', '=', listingId)
      .executeTakeFirst();
    if (!l || l.channel !== 'verified' || !['published', 'reserved'].includes(l.status)) return null;

    const car = await this.listings.detail(l.slug, undefined);
    const photos = await this.db
      .selectFrom('listing.listing_media as lm')
      .select(['lm.public_key', 'lm.label'])
      .where('lm.listing_id', '=', listingId)
      .where(outsiderVisibleListingMedia('lm'))
      .orderBy('lm.position')
      .limit(5)
      .execute();
    const content = { ...car, in_wishlist: undefined, report_pdf_url: undefined, photos: photos.map((p) => p.public_key) };
    const contentHash = createHash('sha256').update(JSON.stringify(content)).digest('hex');
    const prev = await this.latest(listingId);
    if (prev && prev.content_hash === contentHash && reason !== 'manual') return prev;

    const reference = prev?.reference ?? `R-${randomBytes(4).toString('hex').toUpperCase()}`;
    const version = (prev?.version ?? 0) + 1;
    const images = await this.images(photos);
    const pdf = await render(car, { reference, version, generatedAt: new Date(), images });
    // The finished file, word by word, must not contain the car's identifiers.
    assertNoIdentifiers(pdfStrings(pdf), { registration: l.registration_normalized, tdNumber: l.td_number }, `pdf ${listingId}`);

    const key = `reports/verified/${listingId}/v${version}-${reference}.pdf`;
    await this.storage.put('private', key, pdf, 'application/pdf');
    const row = await this.db
      .insertInto('listing.listing_report_pdfs')
      .values({
        listing_id: listingId,
        version,
        reference,
        object_key: key,
        bytes: pdf.length,
        sha256: createHash('sha256').update(pdf).digest('hex'),
        content_hash: contentHash,
        reason,
        generated_by: actorUserId,
      })
      .onConflict((oc) => oc.columns(['listing_id', 'version']).doNothing())
      .returningAll()
      .executeTakeFirst();
    if (!row) return this.latest(listingId); // another worker made this version first
    await this.outbox.add(this.db, { aggregateType: 'listing', aggregateId: listingId, eventType: 'listing.report_pdf_ready', payload: { listing_id: listingId, version, reason } });
    this.log.log(`Report ${reference} v${version} for listing ${listingId} (${reason}, ${pdf.length} bytes)`);
    return row;
  }

  /** The current PDF of a live verified listing, for download. */
  async download(slug: string): Promise<{ body: Buffer; filename: string }> {
    const l = await this.db
      .selectFrom('listing.listings')
      .select(['id', 'title', 'channel', 'status', 'audience'])
      .where('slug', '=', slug)
      .executeTakeFirst();
    if (!l || l.channel !== 'verified' || l.audience !== 'public' || !['published', 'reserved'].includes(l.status)) throw Errors.notFound('Report');
    const r = await this.latest(l.id);
    if (!r) throw Errors.notFound('Report');
    const body = await this.storage.read('private', r.object_key);
    if (!body) throw new AppError('NOT_FOUND', 404, 'Report not found');
    const name = l.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    return { body, filename: `TrustDrive-report-${name}-${r.reference}.pdf` };
  }

  /** Public photo copies, as JPEG for the PDF (it can't embed WebP), at most 1400 px wide. */
  private async images(photos: { public_key: string; label: string | null }[]) {
    const out: { data: Buffer; label: string }[] = [];
    for (const p of photos) {
      const buf = await this.storage.read('public', p.public_key);
      if (!buf) continue;
      try {
        out.push({ data: await sharp(buf).rotate().resize({ width: 1400, withoutEnlargement: true }).jpeg({ quality: 82 }).toBuffer(), label: p.label ?? '' });
      } catch {
        // A photo that can't be decoded is left out of the PDF; it is still on the listing page.
      }
    }
    return out;
  }
}

// ---------------------------------------------------------------- rendering
interface RenderOpts {
  reference: string;
  version: number;
  generatedAt: Date;
  images: { data: Buffer; label: string }[];
}

const day = (d: Date | string) => new Date(d).toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Kolkata' });
const cap = (s: string | null) => (s ? s[0]!.toUpperCase() + s.slice(1) : null);

/** Draws the PDF. Text is not compressed so the file can be checked word by word; photos are JPEG anyway. */
export function render(car: ListingDetail, o: RenderOpts): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4',
      margins: { top: 40, bottom: 56, left: 40, right: 40 },
      compress: false,
      bufferPages: true,
      info: { Title: pdfSafe(`TrustDrive vehicle report: ${car.title}`), Author: 'TrustDrive', Subject: `Report ${o.reference}`, Creator: 'TrustDrive', Producer: 'TrustDrive' },
    });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const W = doc.page.width - 80;
    const X = 40;
    const t = (s: string) => pdfSafe(s);

    // Header: wordmark (vector), title of the document and the badge.
    wordmark(doc, X, 40);
    doc.font('Helvetica').fontSize(9).fillColor(MUTED).text('Vehicle report', X, 46, { width: W, align: 'right' });
    doc.text(`${o.reference} · version ${o.version}`, X, 58, { width: W, align: 'right' });
    doc.moveTo(X, 84).lineTo(X + W, 84).strokeColor(LINE).lineWidth(1).stroke();

    let y = 98;
    badge(doc, X, y);
    y += 26;
    doc.font('Helvetica-Bold').fontSize(22).fillColor(INK).text(t(car.title), X, y, { width: W });
    y = doc.y + 2;
    const facts = [car.km !== null ? `${car.km.toLocaleString('en-IN')} km` : null, cap(car.fuel), cap(car.transmission), car.city].filter(Boolean).join('  ·  ');
    doc.font('Helvetica').fontSize(11).fillColor(MUTED).text(t(facts), X, y, { width: W });
    y = doc.y + 10;
    doc.font('Helvetica-Bold').fontSize(24).fillColor(INK).text(rupees(car.price_paise), X, y);
    doc.font('Helvetica').fontSize(9).fillColor(MUTED).text(`Price on ${day(o.generatedAt)}. The listing shows the current price.`, X, doc.y + 1);
    y = doc.y + 8;
    if (car.highlights.length) {
      let hx = X;
      doc.font('Helvetica-Bold').fontSize(9);
      for (const h of car.highlights) {
        const label = t(h);
        const w = doc.widthOfString(label) + 18;
        if (hx + w > X + W) {
          hx = X;
          y += 22;
        }
        doc.roundedRect(hx, y, w, 18, 9).fillColor('#f0fdf4').fill();
        doc.fillColor('#166534').text(label, hx + 9, y + 5, { lineBreak: false });
        hx += w + 6;
      }
      y += 28;
    }

    // Photos: the cover large, then up to four small.
    const [cover, ...rest] = o.images;
    if (cover) {
      doc.save().roundedRect(X, y, W, 280, 8).clip().image(cover.data, X, y, { cover: [W, 280], align: 'center', valign: 'center' }).restore();
      y += 288;
      const thumbs = rest.slice(0, 4);
      if (thumbs.length) {
        const tw = (W - 3 * 8) / 4;
        thumbs.forEach((p, i) => {
          doc.save().roundedRect(X + i * (tw + 8), y, tw, tw * 0.75, 6).clip().image(p.data, X + i * (tw + 8), y, { cover: [tw, tw * 0.75], align: 'center', valign: 'center' }).restore();
        });
        y += tw * 0.75 + 8;
      }
    }

    // Page 2: the inspection.
    doc.addPage();
    y = 40;
    doc.font('Helvetica-Bold').fontSize(16).fillColor(INK).text('Inspection report', X, y);
    doc.font('Helvetica').fontSize(9).fillColor(MUTED).text(t(`Verified by TrustDrive on ${day(car.report.inspected_at)}`), X, doc.y + 2);
    // Overall score
    doc.roundedRect(X + W - 90, y - 2, 90, 30, 15).fillColor(GREEN).fill();
    doc.font('Helvetica-Bold').fontSize(14).fillColor('#ffffff').text(`${car.report.overall_score.toFixed(1)}/10`, X + W - 90, y + 6, { width: 90, align: 'center' });
    y = Math.max(doc.y, y + 34) + 10;

    for (const s of car.report.sections) {
      doc.font('Helvetica').fontSize(10).fillColor(INK).text(t(s.label), X, y, { width: W - 60 });
      doc.font('Helvetica-Bold').text(s.score.toFixed(1), X + W - 50, y, { width: 50, align: 'right' });
      doc.roundedRect(X, y + 15, W, 5, 2.5).fillColor('#f1f5f9').fill();
      doc.roundedRect(X, y + 15, Math.max(4, (W * Math.min(10, s.score)) / 10), 5, 2.5).fillColor(GREEN).fill();
      y += 30;
    }

    if (car.verified) {
      y += 6;
      doc.font('Helvetica-Bold').fontSize(12).fillColor(INK).text('The 10 checks', X, y);
      y = doc.y + 6;
      for (const c of car.verified.checks) {
        const tone = TONE[c.tone] ?? TONE.unknown!;
        doc.moveTo(X, y).lineTo(X + W, y).strokeColor(LINE).lineWidth(0.6).stroke();
        doc.font('Helvetica').fontSize(10).fillColor(INK).text(t(c.label), X + 4, y + 7, { width: W - 110 });
        doc.font('Helvetica-Bold').fontSize(9);
        const cw = doc.widthOfString(c.condition) + 16;
        doc.roundedRect(X + W - cw - 4, y + 4, cw, 16, 8).fillColor(tone.bg).fill();
        doc.fillColor(tone.fg).text(t(c.condition), X + W - cw - 4, y + 8.5, { width: cw, align: 'center', lineBreak: false });
        y += 24;
      }
      doc.moveTo(X, y).lineTo(X + W, y).strokeColor(LINE).lineWidth(0.6).stroke();
      y += 14;
      if (car.verified.remarks) {
        doc.font('Helvetica').fontSize(11).fillColor(INK);
        const h = doc.heightOfString(t(car.verified.remarks), { width: W - 24 });
        doc.roundedRect(X, y, W, h + 40, 8).fillColor('#f8fafc').fill();
        doc.font('Helvetica-Bold').fontSize(10).fillColor(MUTED).text('TrustDrive inspector’s remarks', X + 12, y + 10, { width: W - 24 });
        doc.font('Helvetica').fontSize(11).fillColor(INK).text(t(car.verified.remarks), X + 12, y + 26, { width: W - 24 });
        y += h + 52;
      }
    }

    doc.font('Helvetica').fontSize(8.5).fillColor(MUTED).text(
      'This report describes the car as TrustDrive inspected it on the date shown. Conditions: Good = no issue found; Average = wear or a minor issue; Poor = needs attention; Not verified = could not be checked. Book a test drive to see the car yourself.',
      X,
      Math.max(y, doc.y + 10),
      { width: W },
    );

    // Footer on every page.
    const range = doc.bufferedPageRange();
    for (let i = range.start; i < range.start + range.count; i++) {
      doc.switchToPage(i);
      // The footer sits in the bottom margin; without lifting it PDFKit would start a new page for it.
      const bottom = doc.page.margins.bottom;
      doc.page.margins.bottom = 0;
      const fy = doc.page.height - 40;
      doc.moveTo(X, fy - 8).lineTo(X + W, fy - 8).strokeColor(LINE).lineWidth(0.6).stroke();
      doc.font('Helvetica').fontSize(8).fillColor(MUTED);
      doc.text(`TrustDrive · Report ${o.reference} · version ${o.version} · made ${day(o.generatedAt)}`, X, fy, { width: W - 60, lineBreak: false });
      doc.text(`Page ${i - range.start + 1} of ${range.count}`, X + W - 60, fy, { width: 60, align: 'right', lineBreak: false });
      doc.page.margins.bottom = bottom;
    }
    doc.end();
  });
}

/** "TRUST DRIVE" with the check mark, drawn as vector shapes (no image file needed). */
function wordmark(doc: PDFKit.PDFDocument, x: number, y: number) {
  doc.font('Helvetica-BoldOblique').fontSize(22).fillColor(INK).text('TRUST', x, y, { lineBreak: false, continued: false });
  const w1 = doc.widthOfString('TRUST');
  doc.fillColor(GREEN).text('DRIVE', x + w1 + 5, y, { lineBreak: false });
  const w2 = doc.widthOfString('DRIVE');
  const cx = x + w1 + 5 + w2 + 14;
  const cy = y + 10;
  doc.circle(cx, cy, 9).lineWidth(2).strokeColor(GREEN).stroke();
  doc.moveTo(cx - 4.5, cy).lineTo(cx - 1, cy + 3.5).lineTo(cx + 5, cy - 3.5).lineWidth(2).strokeColor(GREEN).stroke();
}

/** The dark "LISTED BY TRUSTDRIVE" pill with a shield. */
function badge(doc: PDFKit.PDFDocument, x: number, y: number) {
  doc.font('Helvetica-Bold').fontSize(9);
  const label = 'LISTED BY TRUSTDRIVE';
  const w = doc.widthOfString(label, { characterSpacing: 0.6 }) + 34;
  doc.roundedRect(x, y, w, 20, 10).fillColor(INK).fill();
  const sx = x + 10;
  const sy = y + 4;
  doc.moveTo(sx + 5, sy).lineTo(sx + 10, sy + 2).lineTo(sx + 10, sy + 6.5).bezierCurveTo(sx + 10, sy + 9.5, sx + 7.5, sy + 11.5, sx + 5, sy + 12.5).bezierCurveTo(sx + 2.5, sy + 11.5, sx, sy + 9.5, sx, sy + 6.5).lineTo(sx, sy + 2).closePath().lineWidth(1.2).strokeColor('#ffffff').stroke();
  doc.fillColor('#ffffff').text(label, x + 26, y + 6, { characterSpacing: 0.6, lineBreak: false });
}
