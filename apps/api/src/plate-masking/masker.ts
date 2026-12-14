import { createHash } from 'node:crypto';
import sharp from 'sharp';
import { sniffFormat, type SupportedFormat } from './image';
import type { PlateMaskConfig } from './mask-config';
import type { Box, Point } from './types';

/** One area to cover, in oriented full-resolution pixels (as `PlateDetector` reports them). */
export interface MaskRegion {
  polygon: [Point, Point, Point, Point];
  /** Where it came from: the model, or an inspector's correction (phase 5). Recorded, never shown to buyers. */
  source: 'model' | 'manual';
}

/** A region as actually drawn. */
export interface DrawnRegion {
  polygon: [Point, Point, Point, Point];
  /** Bounding box of the drawn cover. */
  box: Box;
  /** True when the given quadrilateral was unusable and an opaque rectangle around it was drawn instead. */
  fallback_rectangle: boolean;
  source: MaskRegion['source'];
}

export interface MaskedImage {
  body: Buffer;
  mime: 'image/jpeg' | 'image/png' | 'image/webp';
  ext: 'jpg' | 'png' | 'webp';
  width: number;
  height: number;
  sha256: string;
  regions: DrawnRegion[];
}

export class MaskingError extends Error {
  constructor(
    readonly code: 'EMPTY_FILE' | 'UNSUPPORTED_FORMAT' | 'CORRUPT_IMAGE' | 'IMAGE_TOO_LARGE' | 'NO_REGIONS' | 'COVERAGE_CHECK_FAILED',
    message: string,
  ) {
    super(message);
  }
}

const SAFETY_PX = 2;

/**
 * Covers every region of a photo with a 100 % opaque TrustDrive plate (no blur, no pixelation, no transparency) and
 * returns a new image: same resolution and orientation as the viewer sees it, metadata (EXIF, GPS) removed.
 * The input is always the ORIGINAL photo; it is never modified.
 *
 * Each cover is drawn from an SVG (filled 4-point polygon, wordmark or logo clipped inside) and, before it is used,
 * rendered once over pure black and once over pure white: any pixel inside the polygon that differs between the two
 * would let the photo show through, so the whole image is refused (COVERAGE_CHECK_FAILED) rather than published.
 */
export async function renderMasked(
  original: Buffer,
  regions: MaskRegion[],
  cfg: PlateMaskConfig,
  limits: { maxInputPixels: number },
  opts: { allowNoRegions?: boolean } = {},
): Promise<MaskedImage> {
  if (original.length === 0) throw new MaskingError('EMPTY_FILE', 'The file is empty');
  const format = sniffFormat(original);
  if (!format) throw new MaskingError('UNSUPPORTED_FORMAT', 'Only JPEG, PNG and WebP photos are supported');
  if (regions.length === 0 && !opts.allowNoRegions) throw new MaskingError('NO_REGIONS', 'Nothing to mask');

  let meta: sharp.Metadata;
  try {
    meta = await sharp(original, { failOn: 'error', limitInputPixels: false }).metadata();
  } catch {
    throw new MaskingError('CORRUPT_IMAGE', 'The image could not be read');
  }
  if (!meta.width || !meta.height) throw new MaskingError('CORRUPT_IMAGE', 'The image has no size');
  if (meta.width * meta.height > limits.maxInputPixels) throw new MaskingError('IMAGE_TOO_LARGE', 'The image has more pixels than allowed');
  const swap = (meta.orientation ?? 1) >= 5;
  const width = swap ? meta.height : meta.width;
  const height = swap ? meta.width : meta.height;

  const drawn: DrawnRegion[] = [];
  const overlays: sharp.OverlayOptions[] = [];
  for (const r of regions) {
    const d = normaliseRegion(r, width, height);
    if (!d) continue; // wholly outside the image
    const cover = await hardEdged(coverSvg(d, cfg), d);
    await assertOpaque(cover, d);
    drawn.push(d);
    overlays.push({ input: cover.data, raw: { width: cover.width, height: cover.height, channels: 4 }, left: d.box.x1, top: d.box.y1 });
  }
  if (drawn.length === 0 && !opts.allowNoRegions) throw new MaskingError('NO_REGIONS', 'No region lies inside the image');

  let body: Buffer;
  try {
    let img = sharp(original, { failOn: 'error', limitInputPixels: limits.maxInputPixels }).rotate();
    if (format === 'png') img = img.flatten({ background: '#ffffff' }); // a transparent area must not hide anything behind a cover
    img = img.composite(overlays);
    // No withMetadata(): sharp writes no EXIF/GPS/XMP, and the orientation is already applied to the pixels.
    body =
      format === 'jpeg'
        ? await img.jpeg({ quality: cfg.jpegQuality, chromaSubsampling: '4:4:4' }).toBuffer()
        : format === 'webp'
          ? await img.webp({ quality: cfg.webpQuality }).toBuffer()
          : await img.png({ compressionLevel: 9 }).toBuffer();
  } catch {
    throw new MaskingError('CORRUPT_IMAGE', 'The image could not be decoded');
  }
  const out = OUTPUT[format];
  return { body, mime: out.mime, ext: out.ext, width, height, sha256: createHash('sha256').update(body).digest('hex'), regions: drawn };
}

const OUTPUT: Record<SupportedFormat, { mime: MaskedImage['mime']; ext: MaskedImage['ext'] }> = {
  jpeg: { mime: 'image/jpeg', ext: 'jpg' },
  png: { mime: 'image/png', ext: 'png' },
  webp: { mime: 'image/webp', ext: 'webp' },
};

/**
 * Clamps the polygon into the image. A quadrilateral that is not convex, is twisted, or is too thin to trust is
 * replaced by the opaque rectangle around all its points (never skipped). Returns null only when nothing is inside.
 */
export function normaliseRegion(r: MaskRegion, width: number, height: number): DrawnRegion | null {
  const pts = r.polygon.map((p) => ({ x: clamp(p.x, 0, width), y: clamp(p.y, 0, height) })) as [Point, Point, Point, Point];
  const bx1 = Math.floor(Math.min(...pts.map((p) => p.x)));
  const by1 = Math.floor(Math.min(...pts.map((p) => p.y)));
  const bx2 = Math.ceil(Math.max(...pts.map((p) => p.x)));
  const by2 = Math.ceil(Math.max(...pts.map((p) => p.y)));
  if (bx2 - bx1 < 1 || by2 - by1 < 1) return null;
  const isRect = isAxisRectangle(pts);
  const reliable = isRect || (isConvexQuad(pts) && polygonArea(pts) >= 0.25 * (bx2 - bx1) * (by2 - by1) && bx2 - bx1 >= 4 && by2 - by1 >= 4);
  if (reliable) {
    return { polygon: pts, box: { x1: bx1, y1: by1, x2: bx2, y2: by2 }, fallback_rectangle: false, source: r.source };
  }
  const box = { x1: Math.max(0, bx1 - SAFETY_PX), y1: Math.max(0, by1 - SAFETY_PX), x2: Math.min(width, bx2 + SAFETY_PX), y2: Math.min(height, by2 + SAFETY_PX) };
  return { polygon: rectPolygon(box), box, fallback_rectangle: true, source: r.source };
}

/** The cover for one region as an SVG the size of its bounding box. */
export function coverSvg(d: DrawnRegion, cfg: PlateMaskConfig): string {
  const w = d.box.x2 - d.box.x1;
  const h = d.box.y2 - d.box.y1;
  const pts = d.polygon.map((p) => `${round2(p.x - d.box.x1)},${round2(p.y - d.box.y1)}`).join(' ');
  const short = Math.min(w, h);
  const border = Math.max(2, Math.round(short * 0.08)); // drawn clipped: half of it shows inside the edge
  const inner = { x: w * 0.08, y: h * 0.12, w: w * 0.84, h: h * 0.76 };
  let content: string;
  if (cfg.logo) {
    const href = `data:${cfg.logo.mime};base64,${cfg.logo.body.toString('base64')}`;
    content = `<image href="${href}" x="${round2(inner.x)}" y="${round2(inner.y)}" width="${round2(inner.w)}" height="${round2(inner.h)}" preserveAspectRatio="xMidYMid meet"/>`;
  } else {
    const [first, ...rest] = cfg.text.trim().split(/\s+/);
    const second = rest.join(' ');
    const chars = cfg.text.trim().length;
    const fs = Math.max(4, Math.min(inner.h * 0.72, inner.w / (chars * 0.62)));
    const fit = chars * 0.62 * fs > inner.w ? ` textLength="${round2(inner.w)}" lengthAdjust="spacingAndGlyphs"` : '';
    content =
      `<text x="${round2(w / 2)}" y="${round2(h / 2 + fs * 0.36)}" text-anchor="middle" font-family="Arial, Helvetica, sans-serif" font-weight="900" font-style="italic" font-size="${round2(fs)}"${fit}>` +
      `<tspan fill="${cfg.textColor}">${xml(first ?? '')}</tspan>${second ? `<tspan fill="${cfg.accentColor}">${xml(second)}</tspan>` : ''}</text>`;
  }
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">` +
    `<defs><clipPath id="c"><polygon points="${pts}"/></clipPath></defs>` +
    `<polygon points="${pts}" fill="${cfg.background}" fill-opacity="1" shape-rendering="crispEdges"/>` +
    `<g clip-path="url(#c)">${content}<polygon points="${pts}" fill="none" stroke="${cfg.borderColor}" stroke-width="${border}" shape-rendering="crispEdges"/></g>` +
    `</svg>`
  );
}

interface RawCover {
  data: Buffer;
  width: number;
  height: number;
}

/**
 * Renders the cover SVG and removes anti-aliasing at its outline: every pixel the shape touches at all becomes fully
 * opaque (colours un-premultiplied), every other pixel fully transparent. A cover therefore never has a see-through
 * fringe, on tilted edges too; it can only grow by part of a pixel.
 */
async function hardEdged(svg: string, d: DrawnRegion): Promise<RawCover> {
  const w = d.box.x2 - d.box.x1;
  const h = d.box.y2 - d.box.y1;
  const { data } = await sharp(Buffer.from(svg)).resize(w, h, { fit: 'fill' }).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  for (let i = 0; i < data.length; i += 4) {
    const a = data[i + 3]!;
    if (a === 0) continue;
    if (a < 255) {
      // Edge pixel: sharp's raw output is not premultiplied, so the colour is already the cover's own colour.
      data[i + 3] = 255;
    }
  }
  return { data, width: w, height: h };
}

/** Proves the cover hides everything under it: rendered over black and over white, every inside pixel must match. */
async function assertOpaque(cover: RawCover, d: DrawnRegion): Promise<void> {
  const w = d.box.x2 - d.box.x1;
  const h = d.box.y2 - d.box.y1;
  const render = (v: number) =>
    sharp({ create: { width: w, height: h, channels: 3, background: { r: v, g: v, b: v } } })
      .composite([{ input: cover.data, raw: { width: cover.width, height: cover.height, channels: 4 }, left: 0, top: 0 }])
      .removeAlpha() // compositing an SVG adds an alpha channel; the checks below read 3 bytes per pixel
      .raw()
      .toBuffer();
  const [black, white] = await Promise.all([render(0), render(255)]);
  const rel = d.polygon.map((p) => ({ x: p.x - d.box.x1, y: p.y - d.box.y1 }));
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      // Pixels whose neighbourhood is inside the polygon; the outermost pixel ring may follow the edge rule of the renderer.
      const cx = x + 0.5;
      const cy = y + 0.5;
      if (!(inside(rel, cx, cy) && inside(rel, cx - 1, cy) && inside(rel, cx + 1, cy) && inside(rel, cx, cy - 1) && inside(rel, cx, cy + 1))) continue;
      const i = (y * w + x) * 3;
      if (black[i] !== white[i] || black[i + 1] !== white[i + 1] || black[i + 2] !== white[i + 2]) {
        throw new MaskingError('COVERAGE_CHECK_FAILED', 'The plate cover is not fully opaque');
      }
    }
  }
  // The edge ring itself: with crisp edges a pixel is either fully covered or not covered at all, never blended.
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 3;
      const blended = black[i] !== white[i] && black[i] !== 0 && white[i] !== 255;
      if (blended) throw new MaskingError('COVERAGE_CHECK_FAILED', 'The plate cover has see-through edges');
    }
  }
}

export function rectPolygon(b: Box): [Point, Point, Point, Point] {
  return [
    { x: b.x1, y: b.y1 },
    { x: b.x2, y: b.y1 },
    { x: b.x2, y: b.y2 },
    { x: b.x1, y: b.y2 },
  ];
}

function isAxisRectangle(p: Point[]): boolean {
  const [a, b, c, d] = p as [Point, Point, Point, Point];
  return a.y === b.y && b.x === c.x && c.y === d.y && d.x === a.x && a.x < b.x && a.y < d.y;
}

/** Convex and not self-intersecting: all cross products of consecutive edges share one sign. */
export function isConvexQuad(p: Point[]): boolean {
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const a = p[i]!;
    const b = p[(i + 1) % 4]!;
    const c = p[(i + 2) % 4]!;
    const cross = (b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x);
    if (cross === 0) return false;
    const s = Math.sign(cross);
    if (sign === 0) sign = s;
    else if (s !== sign) return false;
  }
  return true;
}

export function polygonArea(p: Point[]): number {
  let s = 0;
  for (let i = 0; i < p.length; i++) {
    const a = p[i]!;
    const b = p[(i + 1) % p.length]!;
    s += a.x * b.y - b.x * a.y;
  }
  return Math.abs(s) / 2;
}

function inside(poly: Point[], x: number, y: number): boolean {
  let hit = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i]!;
    const b = poly[j]!;
    if (a.y > y !== b.y > y && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) hit = !hit;
  }
  return hit;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const round2 = (v: number) => Math.round(v * 100) / 100;
const xml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

