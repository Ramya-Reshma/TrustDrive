import { area, pad, polygonOf, toOriginal } from './geometry';
import { ImageInputError, prepareImage, type PreparedImage } from './image';
import { OnnxPlateModel, type PlateModel, type PlateModelLoader } from './model';
import type { PlateDetectionConfig } from './config';
import type { DetectedPlate, IgnoredDetection, DetectionErrorCode, PlateDetectionResult } from './types';

class Timeout extends Error {}

/**
 * Finds number plates in a photo. Standalone: no web server, database or storage needed.
 *
 * `detect` never throws: every failure (bad file, model missing, inference error, timeout) comes back as
 * status 'failed' with an error code, and anything short of a confident detection is `needs_review`.
 * It never reads the characters on a plate (no OCR) and never logs.
 */
export class PlateDetector {
  private model: Promise<PlateModel> | null = null;

  constructor(
    private readonly cfg: PlateDetectionConfig,
    private readonly loadModel: PlateModelLoader = (p) => OnnxPlateModel.load(p),
  ) {}

  /** Loads the model now (e.g. at worker start) instead of on the first photo. Rejects if it cannot be loaded. */
  async warmUp(): Promise<void> {
    await this.getModel();
  }

  /** Releases the model (native memory and threads); the next photo loads it again. */
  async close(): Promise<void> {
    const m = this.model;
    this.model = null;
    if (m) await m.then((x) => x.release?.()).catch(() => undefined);
  }

  async detect(file: Buffer): Promise<PlateDetectionResult> {
    const started = performance.now();
    let prepared: PreparedImage | null = null;
    const base = () => ({
      image: prepared ? { width: prepared.width, height: prepared.height, format: prepared.format } : null,
      orientation_corrected: prepared?.orientationCorrected ?? false,
      detection_scale: prepared ? round(prepared.letterbox.scaledWidth / prepared.width, 6) : null,
      model_version: this.cfg.modelVersion,
      processing_ms: Math.round(performance.now() - started),
    });
    const fail = (code: DetectionErrorCode, message: string): PlateDetectionResult => ({
      status: 'failed',
      needs_review: true,
      plate_count: 0,
      plates: [],
      ignored: [],
      ...base(),
      error: { code, message },
    });

    let timer: NodeJS.Timeout | undefined;
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Timeout()), this.cfg.timeoutMs);
    });
    try {
      const work = (async () => {
        let model: PlateModel;
        try {
          model = await this.getModel();
        } catch {
          return fail('MODEL_LOAD_FAILED', 'The plate detection model could not be loaded');
        }
        prepared = await prepareImage(file, model.inputSize, this.cfg);
        let raw;
        try {
          raw = await model.run(prepared.tensor);
        } catch {
          return fail('INFERENCE_FAILED', 'Plate detection failed while running the model');
        }
        return this.decide(prepared, raw, base);
      })();
      work.catch(() => undefined); // after a timeout the abandoned work may still fail; never an unhandled rejection
      return await Promise.race([work, deadline]);
    } catch (err) {
      if (err instanceof Timeout) return fail('TIMEOUT', `Plate detection took longer than ${this.cfg.timeoutMs} ms`);
      if (err instanceof ImageInputError) return fail(err.code, err.message);
      return fail('INFERENCE_FAILED', 'Plate detection failed unexpectedly');
    } finally {
      clearTimeout(timer);
    }
  }

  private decide(img: PreparedImage, raw: { box: { x1: number; y1: number; x2: number; y2: number }; score: number }[], base: () => Omit<PlateDetectionResult, 'status' | 'needs_review' | 'plate_count' | 'plates' | 'ignored' | 'error'>): PlateDetectionResult {
    const plates: DetectedPlate[] = [];
    const ignored: IgnoredDetection[] = [];
    for (const r of raw) {
      const detected = toOriginal(r.box, img.letterbox);
      if (detected.x2 - detected.x1 < 2 || detected.y2 - detected.y1 < 2) continue; // degenerate, or wholly in the grey bars
      const confidence = round(r.score, 4);
      if (r.score < this.cfg.confidenceLow) {
        ignored.push({ detected_box: detected, confidence });
        continue;
      }
      const box = pad(detected, this.cfg.boxPadding, img.width, img.height);
      plates.push({ box, polygon: polygonOf(box), detected_box: detected, confidence, shape: 'rectangle', needs_review: r.score < this.cfg.confidenceHigh });
    }
    plates.sort((a, b) => b.confidence - a.confidence || area(b.box) - area(a.box));
    ignored.sort((a, b) => b.confidence - a.confidence);
    const status = plates.length === 0 ? 'no_plates' : plates.some((p) => p.needs_review) ? 'low_confidence' : 'detected';
    return { status, needs_review: status !== 'detected', plate_count: plates.length, plates, ignored, ...base(), error: null };
  }

  private getModel(): Promise<PlateModel> {
    if (!this.model) {
      this.model = this.loadModel(this.cfg.modelPath).catch((err: unknown) => {
        this.model = null; // a later photo tries again (e.g. after the file is downloaded)
        throw err;
      });
    }
    return this.model;
  }
}

function round(n: number, digits: number): number {
  const f = 10 ** digits;
  return Math.round(n * f) / f;
}
