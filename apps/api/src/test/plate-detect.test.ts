import { existsSync } from 'node:fs';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import {
  loadPlateDetectionConfig,
  OnnxPlateModel,
  parseEnd2EndOutput,
  PlateDetector,
  sniffFormat,
  type PlateDetectionConfig,
  type PlateModel,
  type RawDetection,
} from '../plate-masking';

/**
 * Plate masking phase 1: detection. Pure module tests (no server, database or storage). A fake model stands in for
 * the ONNX file so the geometry and every failure path are exact; the real model is exercised at the end when it has
 * been downloaded (plate:download-model), and skipped otherwise.
 */

const cfg = (over: Partial<PlateDetectionConfig> = {}): PlateDetectionConfig => ({
  ...loadPlateDetectionConfig({}),
  boxPadding: 0.1,
  ...over,
});

function fakeModel(detections: RawDetection[] | ((t: Float32Array) => RawDetection[] | Promise<RawDetection[]>), inputSize = 640): PlateModel {
  return { inputSize, run: async (t) => (typeof detections === 'function' ? detections(t) : detections) };
}
const det = (model: PlateModel, over: Partial<PlateDetectionConfig> = {}) => new PlateDetector(cfg(over), async () => model);

const png = (w: number, h: number, colour = { r: 90, g: 90, b: 90 }) => sharp({ create: { width: w, height: h, channels: 3, background: colour } }).png().toBuffer();
const jpeg = (w: number, h: number) => sharp({ create: { width: w, height: h, channels: 3, background: { r: 90, g: 90, b: 90 } } }).jpeg().toBuffer();
const plateBox = (x1: number, y1: number, x2: number, y2: number, score: number): RawDetection => ({ box: { x1, y1, x2, y2 }, score });

describe('configuration', () => {
  it('has defaults and reads overrides from the environment', () => {
    const d = loadPlateDetectionConfig({});
    expect(d.confidenceLow).toBe(0.25);
    expect(d.confidenceHigh).toBe(0.6);
    expect(d.modelPath.replace(/\\/g, '/')).toMatch(/\/models\/plate\/yolo-v9-t-640-license-plates-end2end\.onnx$/);
    const o = loadPlateDetectionConfig({ PLATE_CONFIDENCE_HIGH: '0.8', PLATE_BOX_PADDING: '0.2', PLATE_DETECT_TIMEOUT_MS: '5000', PLATE_MODEL_PATH: '/abs/m.onnx' });
    expect(o).toMatchObject({ confidenceHigh: 0.8, boxPadding: 0.2, timeoutMs: 5000 });
    expect(o.modelPath.replace(/\\/g, '/')).toMatch(/\/abs\/m\.onnx$/);
  });

  it('refuses invalid values, naming the variable', () => {
    expect(() => loadPlateDetectionConfig({ PLATE_CONFIDENCE_HIGH: '1.5' })).toThrow(/PLATE_CONFIDENCE_HIGH/);
    expect(() => loadPlateDetectionConfig({ PLATE_DETECT_TIMEOUT_MS: 'soon' })).toThrow(/PLATE_DETECT_TIMEOUT_MS/);
    expect(() => loadPlateDetectionConfig({ PLATE_CONFIDENCE_LOW: '0.7', PLATE_CONFIDENCE_HIGH: '0.5' })).toThrow(/must not be above/);
  });
});

describe('model output parsing', () => {
  it('reads [N,7] rows of the first image and [1,N,7]', () => {
    const rows = [0, 10, 20, 110, 60, 0, 0.9, 1, 5, 5, 9, 9, 0, 0.8, 0, 200, 210, 300, 250, 0, 0.4];
    expect(parseEnd2EndOutput(rows, [3, 7])).toEqual([plateBox(10, 20, 110, 60, 0.9), plateBox(200, 210, 300, 250, 0.4)]);
    expect(parseEnd2EndOutput(rows.slice(0, 7), [1, 1, 7])).toHaveLength(1);
    expect(parseEnd2EndOutput([], [0, 7])).toEqual([]);
    expect(() => parseEnd2EndOutput([1, 2, 3, 4, 5, 6], [1, 6])).toThrow(/output shape/);
  });
});

describe('file checks', () => {
  it('recognises JPEG, PNG and WebP by content only', async () => {
    expect(sniffFormat(await jpeg(8, 8))).toBe('jpeg');
    expect(sniffFormat(await png(8, 8))).toBe('png');
    expect(sniffFormat(await sharp({ create: { width: 8, height: 8, channels: 3, background: '#888' } }).webp().toBuffer())).toBe('webp');
    expect(sniffFormat(Buffer.from('GIF89a......'))).toBeNull();
    expect(sniffFormat(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBeNull();
    expect(sniffFormat(Buffer.from('%PDF-1.7'))).toBeNull();
  });

  const failsWith = async (file: Buffer, code: string, over: Partial<PlateDetectionConfig> = {}) => {
    const r = await det(fakeModel([plateBox(1, 1, 50, 50, 0.99)]), over).detect(file);
    expect(r).toMatchObject({ status: 'failed', needs_review: true, plate_count: 0, plates: [], error: { code } });
    return r;
  };

  it('fails closed on empty, oversized, unsupported and corrupt files', async () => {
    await failsWith(Buffer.alloc(0), 'EMPTY_FILE');
    await failsWith(await jpeg(64, 64), 'FILE_TOO_LARGE', { maxInputBytes: 100 });
    await failsWith(Buffer.from('GIF89a\x01\x00\x01\x00'), 'UNSUPPORTED_FORMAT');
    await failsWith(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>'), 'UNSUPPORTED_FORMAT');
    await failsWith(Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(500, 7)]), 'CORRUPT_IMAGE');
    const good = await jpeg(400, 300);
    await failsWith(good.subarray(0, Math.floor(good.length * 0.6)), 'CORRUPT_IMAGE'); // truncated
    const big = await failsWith(await png(500, 500), 'IMAGE_TOO_LARGE', { maxInputPixels: 100_000 });
    expect(big.error!.message).not.toMatch(/[\\/]/); // no paths in messages
  });

  it('accepts grey-scale and transparent images', async () => {
    const grey = await sharp({ create: { width: 300, height: 200, channels: 3, background: '#777' } }).greyscale().jpeg().toBuffer();
    const alpha = await sharp({ create: { width: 300, height: 200, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).png().toBuffer();
    for (const f of [grey, alpha]) expect((await det(fakeModel([])).detect(f)).status).toBe('no_plates');
  });
});

describe('detection geometry', () => {
  it('maps boxes from the letterboxed model input back to full resolution, then pads them', async () => {
    // 1280×720 → 640×360 inside the square, 140 px grey bar on top.
    const r = await det(fakeModel([plateBox(100, 240, 300, 290, 0.92)])).detect(await png(1280, 720));
    expect(r.status).toBe('detected');
    expect(r.needs_review).toBe(false);
    expect(r.image).toEqual({ width: 1280, height: 720, format: 'png' });
    expect(r.detection_scale).toBe(0.5);
    const p = r.plates[0]!;
    expect(p.detected_box).toEqual({ x1: 200, y1: 200, x2: 600, y2: 300 });
    expect(p.box).toEqual({ x1: 160, y1: 190, x2: 640, y2: 310 }); // +10 % of 400 wide / 100 high on every side
    expect(p.polygon).toEqual([{ x: 160, y: 190 }, { x: 640, y: 190 }, { x: 640, y: 310 }, { x: 160, y: 310 }]);
    expect(p).toMatchObject({ confidence: 0.92, shape: 'rectangle' });
  });

  it('downscales very large photos and still returns full-resolution coordinates', async () => {
    // 6000×4000 → 640×427 (scale 0.10667), bar of 106 px on top.
    const r = await det(fakeModel([plateBox(320, 320, 384, 340, 0.9)])).detect(await jpeg(6000, 4000));
    expect(r.image).toMatchObject({ width: 6000, height: 4000 });
    const b = r.plates[0]!.detected_box;
    expect(b.x1).toBeCloseTo(3000, -1);
    expect(b.x2).toBeCloseTo(3600, -1);
    expect(b.y1).toBeCloseTo((320 - 106) / (427 / 4000), -1);
  });

  it('clips padding at the image edge and drops boxes lying in the grey bars', async () => {
    const r = await det(fakeModel([plateBox(0, 140, 100, 180, 0.9), plateBox(100, 10, 200, 60, 0.95)]), { boxPadding: 0.5 }).detect(await png(1280, 720));
    expect(r.plate_count).toBe(1); // the second box is entirely in the top bar
    expect(r.plates[0]!.box.x1).toBe(0);
    expect(r.plates[0]!.box.y1).toBe(0);
  });

  it('applies the EXIF orientation before detection and reports the oriented size', async () => {
    // Stored 200×100, left half red / right half blue, orientation 6 (rotate 90° clockwise to view).
    const left = await sharp({ create: { width: 100, height: 100, channels: 3, background: { r: 255, g: 0, b: 0 } } }).png().toBuffer();
    const stored = await sharp({ create: { width: 200, height: 100, channels: 3, background: { r: 0, g: 0, b: 255 } } })
      .composite([{ input: left, left: 0, top: 0 }])
      .jpeg({ quality: 95 })
      .withMetadata({ orientation: 6 })
      .toBuffer();
    let seen: Float32Array | null = null;
    const r = await det(fakeModel((t) => ((seen = t), []))).detect(stored);
    expect(r.image).toMatchObject({ width: 100, height: 200 });
    expect(r.orientation_corrected).toBe(true);
    // Viewed 100×200 → 320×640 in the square, 160 px bars left and right. Red is now on top.
    const px = (x: number, y: number) => [seen![y * 640 + x]!, seen![640 * 640 + y * 640 + x]!, seen![2 * 640 * 640 + y * 640 + x]!];
    const [rt, , bt] = px(320, 100);
    const [rb, , bb] = px(320, 540);
    expect(rt).toBeGreaterThan(0.8);
    expect(bt).toBeLessThan(0.2);
    expect(bb).toBeGreaterThan(0.8);
    expect(rb).toBeLessThan(0.2);
    expect(px(50, 320)[0]).toBeCloseTo(114 / 255, 1); // grey bar
  });
});

describe('statuses (fail-closed)', () => {
  const img = () => png(1280, 720);

  it('several plates, highest confidence first; weak noise is dropped', async () => {
    const r = await det(fakeModel([plateBox(10, 200, 60, 220, 0.7), plateBox(300, 300, 400, 330, 0.95), plateBox(500, 400, 520, 410, 0.1)])).detect(await img());
    expect(r.status).toBe('detected');
    expect(r.plate_count).toBe(2);
    expect(r.plates.map((p) => p.confidence)).toEqual([0.95, 0.7]);
    // Below the low threshold: not masked, but recorded for inspectors.
    expect(r.ignored.map((p) => p.confidence)).toEqual([0.1]);
    expect(r.plates.every((p) => !p.needs_review)).toBe(true);
  });

  it('one weak plate sends the whole photo to review, with every plate kept', async () => {
    const r = await det(fakeModel([plateBox(300, 300, 400, 330, 0.95), plateBox(10, 200, 60, 220, 0.4)])).detect(await img());
    expect(r).toMatchObject({ status: 'low_confidence', needs_review: true, plate_count: 2 });
    expect(r.plates.map((p) => p.needs_review)).toEqual([false, true]);
  });

  it('no plate found is not "safe": it needs review', async () => {
    expect(await det(fakeModel([])).detect(await img())).toMatchObject({ status: 'no_plates', needs_review: true, plate_count: 0 });
  });

  it('model load failure is reported, and the next photo tries to load again', async () => {
    let calls = 0;
    const d = new PlateDetector(cfg(), async () => {
      calls++;
      if (calls === 1) throw new Error('/secret/path/model.onnx missing');
      return fakeModel([]);
    });
    const first = await d.detect(await img());
    expect(first).toMatchObject({ status: 'failed', error: { code: 'MODEL_LOAD_FAILED' } });
    expect(first.error!.message).not.toContain('secret');
    expect((await d.detect(await img())).status).toBe('no_plates');
    expect(calls).toBe(2);
  });

  it('inference errors and timeouts become failed results, never exceptions', async () => {
    const broken = await det({ inputSize: 640, run: async () => Promise.reject(new Error('boom')) }).detect(await img());
    expect(broken).toMatchObject({ status: 'failed', error: { code: 'INFERENCE_FAILED' } });
    const slow = await det({ inputSize: 640, run: () => new Promise(() => undefined) }, { timeoutMs: 150 }).detect(await img());
    expect(slow).toMatchObject({ status: 'failed', needs_review: true, error: { code: 'TIMEOUT' } });
    expect(slow.processing_ms).toBeGreaterThanOrEqual(140);
  });

  it('every result carries the model version and the processing time', async () => {
    const r = await det(fakeModel([]), { modelVersion: 'test-model@1' }).detect(await img());
    expect(r.model_version).toBe('test-model@1');
    expect(typeof r.processing_ms).toBe('number');
  });
});

describe('the ONNX model', () => {
  const real = loadPlateDetectionConfig({});

  it('a missing model file is MODEL_LOAD_FAILED', async () => {
    const r = await new PlateDetector({ ...real, modelPath: `${real.modelPath}.missing` }).detect(await png(640, 480));
    expect(r).toMatchObject({ status: 'failed', error: { code: 'MODEL_LOAD_FAILED' } });
  });

  it.skipIf(!existsSync(real.modelPath))('finds a plate on a synthetic car photo (needs plate:download-model)', async () => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1600" height="1000"><rect width="100%" height="100%" fill="#6d7f8f"/>
      <rect x="240" y="250" width="1120" height="500" rx="60" fill="#b3261e"/>
      <rect x="620" y="590" width="360" height="80" rx="8" fill="#fff" stroke="#111" stroke-width="5"/>
      <text x="800" y="648" font-family="Arial" font-weight="bold" font-size="50" text-anchor="middle">MH 12 AB 1234</text></svg>`;
    const model = await OnnxPlateModel.load(real.modelPath);
    expect(model.inputSize).toBe(640);
    const d = new PlateDetector(real, async () => model);
    const r = await d.detect(await sharp(Buffer.from(svg)).jpeg().toBuffer()).finally(() => d.close());
    expect(r.status).not.toBe('failed');
    const hit = r.plates.find((p) => p.detected_box.x1 < 660 && p.detected_box.x2 > 940 && p.detected_box.y1 < 610 && p.detected_box.y2 > 650 && p.detected_box.x2 - p.detected_box.x1 < 500);
    expect(hit, JSON.stringify(r.plates)).toBeDefined();
  });
});
