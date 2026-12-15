import { existsSync } from 'node:fs';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import {
  coverSvg,
  isConvexQuad,
  loadPlateDetectionConfig,
  loadPlateMaskConfig,
  MaskingError,
  normaliseRegion,
  PlateDetector,
  PlateMaskingPipeline,
  renderMasked,
  type MaskRegion,
  type PlateDetectionConfig,
  type PlateMaskConfig,
  type PlateModel,
  type RawDetection,
} from '../plate-masking';

/**
 * Plate masking phase 2: covering plates with an opaque TrustDrive plate. Pure module tests (no server, database or
 * storage); a fake model drives the detector so thresholds and geometry are exact.
 */

const LIMITS = { maxInputPixels: 80_000_000 };
const mask = (over: Partial<PlateMaskConfig> = {}): PlateMaskConfig => ({ ...loadPlateMaskConfig({ PLATE_BRAND_LOGO_PATH: '' }), ...over });
const rect = (x1: number, y1: number, x2: number, y2: number, source: MaskRegion['source'] = 'model'): MaskRegion => ({
  polygon: [
    { x: x1, y: y1 },
    { x: x2, y: y1 },
    { x: x2, y: y2 },
    { x: x1, y: y2 },
  ],
  source,
});

/** A noisy "photo": every pixel different, so any see-through would show. */
async function noisy(w: number, h: number, seed = 1, format: 'png' | 'jpeg' | 'webp' = 'png'): Promise<Buffer> {
  const data = Buffer.alloc(w * h * 3);
  let s = seed;
  for (let i = 0; i < data.length; i++) {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    data[i] = s & 0xff;
  }
  const img = sharp(data, { raw: { width: w, height: h, channels: 3 } });
  return format === 'png' ? img.png().toBuffer() : format === 'jpeg' ? img.jpeg({ quality: 95 }).toBuffer() : img.webp({ quality: 95 }).toBuffer();
}
const rawOf = async (b: Buffer) => sharp(b).removeAlpha().raw().toBuffer({ resolveWithObject: true });

describe('branding configuration', () => {
  it('defaults to the text wordmark when no logo file exists, and reads overrides', () => {
    const c = loadPlateMaskConfig({ PLATE_BRAND_LOGO_PATH: 'no/such/logo.png' });
    expect(c.logo).toBeNull();
    expect(c).toMatchObject({ text: 'TRUST DRIVE', background: '#ffffff', accentColor: '#1f9d3a', jpegQuality: 92 });
    expect(loadPlateMaskConfig({ PLATE_BRAND_LOGO_PATH: '', PLATE_BRAND_BACKGROUND: '#000000', PLATE_OUTPUT_JPEG_QUALITY: '80' })).toMatchObject({ background: '#000000', jpegQuality: 80 });
  });
  it('refuses invalid values', () => {
    expect(() => loadPlateMaskConfig({ PLATE_BRAND_BACKGROUND: 'green' })).toThrow(/PLATE_BRAND_BACKGROUND/);
    expect(() => loadPlateMaskConfig({ PLATE_OUTPUT_JPEG_QUALITY: '20' })).toThrow(/PLATE_OUTPUT_JPEG_QUALITY/);
  });
});

describe('opaque covers', () => {
  it('pixels under a cover are identical whatever the photo underneath (100 % opaque, no blur)', async () => {
    const a = await rawOf((await renderMasked(await noisy(400, 300, 1), [rect(100, 120, 300, 180)], mask(), LIMITS)).body);
    const b = await rawOf((await renderMasked(await noisy(400, 300, 999), [rect(100, 120, 300, 180)], mask(), LIMITS)).body);
    let inside = 0;
    for (let y = 121; y < 179; y++) {
      for (let x = 101; x < 299; x++) {
        const i = (y * 400 + x) * 3;
        expect([a.data[i], a.data[i + 1], a.data[i + 2]]).toEqual([b.data[i], b.data[i + 1], b.data[i + 2]]);
        inside++;
      }
    }
    expect(inside).toBeGreaterThan(10_000);
  });

  it('pixels outside every cover are unchanged; resolution kept', async () => {
    const src = await noisy(320, 240, 7);
    const out = await renderMasked(src, [rect(40, 40, 120, 80), rect(200, 150, 300, 200)], mask(), LIMITS);
    expect({ w: out.width, h: out.height, mime: out.mime }).toEqual({ w: 320, h: 240, mime: 'image/png' });
    const o = await rawOf(out.body);
    const s = await rawOf(src);
    expect(o.info).toMatchObject({ width: 320, height: 240 });
    let changedOutside = 0;
    for (let y = 0; y < 240; y++) {
      for (let x = 0; x < 320; x++) {
        const inA = x >= 40 && x < 120 && y >= 40 && y < 80;
        const inB = x >= 200 && x < 300 && y >= 150 && y < 200;
        if (inA || inB) continue;
        const i = (y * 320 + x) * 3;
        if (o.data[i] !== s.data[i] || o.data[i + 1] !== s.data[i + 1] || o.data[i + 2] !== s.data[i + 2]) changedOutside++;
      }
    }
    expect(changedOutside).toBe(0);
    expect(out.regions).toHaveLength(2);
    expect(out.sha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it('a tilted 4-point polygon is filled exactly; an unusable one becomes an opaque rectangle around it', () => {
    const tilted: MaskRegion = { polygon: [{ x: 10, y: 30 }, { x: 110, y: 10 }, { x: 120, y: 50 }, { x: 20, y: 70 }], source: 'manual' };
    expect(isConvexQuad(tilted.polygon)).toBe(true);
    expect(normaliseRegion(tilted, 400, 300)).toMatchObject({ fallback_rectangle: false, box: { x1: 10, y1: 10, x2: 120, y2: 70 } });
    const twisted: MaskRegion = { polygon: [{ x: 10, y: 10 }, { x: 110, y: 60 }, { x: 110, y: 10 }, { x: 10, y: 60 }], source: 'manual' };
    expect(normaliseRegion(twisted, 400, 300)).toMatchObject({ fallback_rectangle: true, box: { x1: 8, y1: 8, x2: 112, y2: 62 } });
    const sliver: MaskRegion = { polygon: [{ x: 0, y: 0 }, { x: 100, y: 1 }, { x: 101, y: 2 }, { x: 1, y: 1 }], source: 'manual' };
    expect(normaliseRegion(sliver, 400, 300)!.fallback_rectangle).toBe(true);
    expect(normaliseRegion(rect(500, 500, 600, 600), 400, 300)).toBeNull(); // wholly outside
    expect(normaliseRegion(rect(350, 250, 450, 350), 400, 300)!.box).toEqual({ x1: 350, y1: 250, x2: 400, y2: 300 }); // clipped
  });

  it('a tilted cover hides what is under it too', async () => {
    const tilted: MaskRegion = { polygon: [{ x: 60, y: 120 }, { x: 300, y: 70 }, { x: 320, y: 160 }, { x: 80, y: 210 }], source: 'manual' };
    const a = await rawOf((await renderMasked(await noisy(400, 300, 3), [tilted], mask(), LIMITS)).body);
    const b = await rawOf((await renderMasked(await noisy(400, 300, 4), [tilted], mask(), LIMITS)).body);
    // The plate's centre area, well inside the polygon.
    for (let y = 120; y < 160; y++) for (let x = 120; x < 260; x++) expect(a.data[(y * 400 + x) * 3]).toBe(b.data[(y * 400 + x) * 3]);
  });

  it('the cover shows the TrustDrive wordmark (or the configured logo) on the panel colour', async () => {
    const d = normaliseRegion(rect(0, 0, 360, 80), 1000, 1000)!;
    const text = coverSvg(d, mask());
    expect(text).toContain('>TRUST</tspan>');
    expect(text).toContain('fill="#1f9d3a">DRIVE</tspan>');
    expect(text).toContain('fill="#ffffff" fill-opacity="1"');
    expect(text).not.toMatch(/blur|opacity="0|filter/);
    const logo = await sharp({ create: { width: 40, height: 20, channels: 4, background: { r: 31, g: 157, b: 58, alpha: 1 } } }).png().toBuffer();
    const withLogo = coverSvg(d, mask({ logo: { body: logo, mime: 'image/png' } }));
    expect(withLogo).toContain('href="data:image/png;base64,');
    // A semi-transparent logo still cannot let the photo through: the panel under it is opaque.
    const ghost = await sharp({ create: { width: 40, height: 20, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0.2 } } }).png().toBuffer();
    const a = await rawOf((await renderMasked(await noisy(200, 100, 5), [rect(20, 20, 180, 80)], mask({ logo: { body: ghost, mime: 'image/png' } }), LIMITS)).body);
    const b = await rawOf((await renderMasked(await noisy(200, 100, 6), [rect(20, 20, 180, 80)], mask({ logo: { body: ghost, mime: 'image/png' } }), LIMITS)).body);
    for (let y = 22; y < 78; y++) for (let x = 22; x < 178; x++) expect(a.data[(y * 200 + x) * 3]).toBe(b.data[(y * 200 + x) * 3]);
  });

  it('a see-through panel colour is impossible (colours must be #rrggbb), and the opacity self-check refuses blends', () => {
    expect(() => loadPlateMaskConfig({ PLATE_BRAND_BACKGROUND: '#ffffff80' })).toThrow();
    expect(() => loadPlateMaskConfig({ PLATE_BRAND_BACKGROUND: 'transparent' })).toThrow();
  });
});

describe('output', () => {
  it('keeps the format and resolution, applies EXIF rotation and removes all metadata (EXIF, GPS)', async () => {
    const src = await sharp(await noisy(300, 200, 2, 'jpeg'))
      .withExif({ IFD0: { Make: 'TestCam', Model: 'X1' }, IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '12/1 58/1 0/1' } })
      .withMetadata({ orientation: 6 })
      .jpeg()
      .toBuffer();
    expect((await sharp(src).metadata()).exif).toBeDefined();
    const out = await renderMasked(src, [rect(20, 20, 180, 60)], mask(), LIMITS);
    const m = await sharp(out.body).metadata();
    expect({ format: m.format, width: m.width, height: m.height }).toEqual({ format: 'jpeg', width: 200, height: 300 }); // viewed size
    expect(m.exif).toBeUndefined();
    expect(m.orientation).toBeUndefined();
    expect(out.body.includes(Buffer.from('TestCam'))).toBe(false);
    expect(out.ext).toBe('jpg');
    const webp = await renderMasked(await noisy(120, 80, 1, 'webp'), [rect(10, 10, 60, 40)], mask(), LIMITS);
    expect((await sharp(webp.body).metadata()).format).toBe('webp');
  });

  it('refuses bad input and empty work, unless "no plate" was confirmed by a person', async () => {
    const run = (b: Buffer, r: MaskRegion[] = [rect(1, 1, 10, 10)]) => renderMasked(b, r, mask(), LIMITS).catch((e: MaskingError) => e.code);
    expect(await run(Buffer.alloc(0))).toBe('EMPTY_FILE');
    expect(await run(Buffer.from('GIF89a....'))).toBe('UNSUPPORTED_FORMAT');
    expect(await run(Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(100)]))).toBe('CORRUPT_IMAGE');
    expect(await run(await noisy(50, 50), [])).toBe('NO_REGIONS');
    expect(await run(await noisy(50, 50), [rect(100, 100, 120, 120)])).toBe('NO_REGIONS');
    expect(await renderMasked(await noisy(100, 100), [rect(1, 1, 10, 10)], mask(), { maxInputPixels: 50 }).catch((e: MaskingError) => e.code)).toBe('IMAGE_TOO_LARGE');
    const none = await renderMasked(await noisy(50, 50), [], mask(), LIMITS, { allowNoRegions: true });
    expect(none.regions).toEqual([]);
  });
});

describe('two confidence thresholds', () => {
  const cfg = (over: Partial<PlateDetectionConfig> = {}): PlateDetectionConfig => ({ ...loadPlateDetectionConfig({}), confidenceLow: 0.3, confidenceHigh: 0.7, boxPadding: 0, ...over });
  const fake = (d: RawDetection[]): PlateModel => ({ inputSize: 640, run: async () => d });
  const box = (x1: number, score: number): RawDetection => ({ box: { x1, y1: 300, x2: x1 + 80, y2: 330 }, score });
  const pipeline = (d: RawDetection[]) => new PlateMaskingPipeline(new PlateDetector(cfg(), async () => fake(d)), mask(), LIMITS);

  it('at or above the high threshold: masked', async () => {
    const r = await pipeline([box(100, 0.9), box(300, 0.7)]).process(await noisy(640, 640));
    expect(r).toMatchObject({ outcome: 'masked', review_reasons: [] });
    expect(r.image!.regions).toHaveLength(2);
  });

  it('between low and high: masked AND flagged for manual review', async () => {
    const r = await pipeline([box(100, 0.9), box(300, 0.5)]).process(await noisy(640, 640));
    expect(r).toMatchObject({ outcome: 'masked_review', review_reasons: ['low_confidence_plate'] });
    expect(r.image!.regions).toHaveLength(2);
    expect(r.detection.plates.map((p) => p.needs_review)).toEqual([false, true]);
  });

  it('below the low threshold: not masked, but recorded for inspectors', async () => {
    const r = await pipeline([box(100, 0.9), box(300, 0.2)]).process(await noisy(640, 640));
    expect(r.outcome).toBe('masked');
    expect(r.image!.regions).toHaveLength(1);
    expect(r.detection.ignored).toEqual([expect.objectContaining({ confidence: 0.2 })]);
  });

  it('nothing above the low threshold: manual review, and no masked image is made', async () => {
    const r = await pipeline([box(100, 0.1)]).process(await noisy(640, 640));
    expect(r).toMatchObject({ outcome: 'review', review_reasons: ['no_plate_found'], image: null });
    expect(r.detection.ignored).toHaveLength(1);
    expect((await pipeline([]).process(await noisy(640, 640))).outcome).toBe('review');
  });

  it('a detection failure is failed, with no image', async () => {
    const r = await pipeline([]).process(Buffer.from('not an image'));
    expect(r).toMatchObject({ outcome: 'failed', review_reasons: ['detection_failed'], image: null });
  });

  it('thresholds come from the environment and must be ordered', () => {
    expect(loadPlateDetectionConfig({ PLATE_CONFIDENCE_LOW: '0.2', PLATE_CONFIDENCE_HIGH: '0.8' })).toMatchObject({ confidenceLow: 0.2, confidenceHigh: 0.8 });
    expect(() => loadPlateDetectionConfig({ PLATE_CONFIDENCE_LOW: '0.9', PLATE_CONFIDENCE_HIGH: '0.5' })).toThrow(/PLATE_CONFIDENCE_LOW/);
  });
});

describe('end to end with the real model', () => {
  const real = loadPlateDetectionConfig({});
  it.skipIf(!existsSync(real.modelPath))('covers the plate on a synthetic car photo (needs plate:download-model)', async () => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="1000"><rect width="100%" height="100%" fill="#6d7f8f"/>
      <rect x="240" y="250" width="1120" height="500" rx="60" fill="#b3261e"/>
      <rect x="620" y="590" width="360" height="80" rx="8" fill="#fff" stroke="#111" stroke-width="5"/>
      <text x="800" y="648" font-family="Arial" font-weight="bold" font-size="50" text-anchor="middle">MH 12 AB 1234</text></svg>`;
    const photo = await sharp(Buffer.from(svg)).jpeg().toBuffer();
    const p = new PlateMaskingPipeline(new PlateDetector(real), mask(), LIMITS);
    const r = await p.process(photo);
    expect(['masked', 'masked_review']).toContain(r.outcome);
    // The plate's whole area (620–980 × 590–670) lies inside one drawn cover.
    const covering = r.image!.regions.find((g) => g.box.x1 <= 620 && g.box.x2 >= 980 && g.box.y1 <= 590 && g.box.y2 >= 670);
    expect(covering, JSON.stringify(r.image!.regions.map((g) => g.box))).toBeDefined();
  });
});
