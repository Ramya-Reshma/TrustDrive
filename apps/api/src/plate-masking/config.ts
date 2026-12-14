import { existsSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { z } from 'zod';

/** The approved model (docs/plate-masking/01-model-selection.md): open-image-models YOLOv9-t 640, MIT. */
export const DEFAULT_PLATE_MODEL = {
  file: 'models/plate/yolo-v9-t-640-license-plates-end2end.onnx',
  url: 'https://github.com/ankandrew/open-image-models/releases/download/assets/yolo-v9-t-640-license-plates-end2end.onnx',
  sha256: 'c3c1026ca7d0585dd88084d68182dd897113712fa734ae1557ca70174440c076',
  version: 'open-image-models/yolo-v9-t-640-license-plates-end2end@sha256:c3c1026c',
} as const;

const unit = z.coerce.number().min(0).max(1);

const schema = z
  .object({
    /** Path of the ONNX file; relative paths are resolved from the repository root. */
    PLATE_MODEL_PATH: z.string().min(1).default(DEFAULT_PLATE_MODEL.file),
    /** Recorded on every result so a later review knows which model decided. */
    PLATE_MODEL_VERSION: z.string().min(1).default(DEFAULT_PLATE_MODEL.version),
    /** Low threshold: boxes below it are ignored (recorded in `ignored` for inspectors, never masked). */
    PLATE_CONFIDENCE_LOW: unit.default(0.25),
    /** High threshold: plates at or above it are masked; between low and high they are masked AND flagged for review. */
    PLATE_CONFIDENCE_HIGH: unit.default(0.6),
    /** Growth of each box on every side, as a fraction of its width (x) and height (y), so frame edges are covered. */
    PLATE_BOX_PADDING: z.coerce.number().min(0).max(1).default(0.12),
    /** Whole detection (decode + inference) must finish within this. */
    PLATE_DETECT_TIMEOUT_MS: z.coerce.number().int().min(100).max(600_000).default(20_000),
    /** Files bigger than this are refused before decoding. */
    PLATE_MAX_INPUT_BYTES: z.coerce.number().int().min(1).default(40 * 1024 * 1024),
    /** Images with more pixels than this are refused (decompression-bomb guard). */
    PLATE_MAX_INPUT_PIXELS: z.coerce.number().int().min(1).default(80_000_000),
  })
  .refine((c) => c.PLATE_CONFIDENCE_LOW <= c.PLATE_CONFIDENCE_HIGH, {
    message: 'PLATE_CONFIDENCE_LOW must not be above PLATE_CONFIDENCE_HIGH',
  });

export interface PlateDetectionConfig {
  modelPath: string;
  modelVersion: string;
  confidenceLow: number;
  confidenceHigh: number;
  boxPadding: number;
  timeoutMs: number;
  maxInputBytes: number;
  maxInputPixels: number;
}

/** Reads the PLATE_* variables. Throws with the offending variable names when a value is invalid. */
export function loadPlateDetectionConfig(env: NodeJS.ProcessEnv = process.env): PlateDetectionConfig {
  const picked = Object.fromEntries(Object.entries(env).filter(([k, v]) => k.startsWith('PLATE_') && v !== ''));
  const parsed = schema.safeParse(picked);
  if (!parsed.success) {
    throw new Error(`Invalid plate masking configuration: ${parsed.error.issues.map((i) => `${i.path.join('.') || 'config'}: ${i.message}`).join('; ')}`);
  }
  const c = parsed.data;
  return {
    modelPath: isAbsolute(c.PLATE_MODEL_PATH) ? c.PLATE_MODEL_PATH : join(repoRoot(), c.PLATE_MODEL_PATH),
    modelVersion: c.PLATE_MODEL_VERSION,
    confidenceLow: c.PLATE_CONFIDENCE_LOW,
    confidenceHigh: c.PLATE_CONFIDENCE_HIGH,
    boxPadding: c.PLATE_BOX_PADDING,
    timeoutMs: c.PLATE_DETECT_TIMEOUT_MS,
    maxInputBytes: c.PLATE_MAX_INPUT_BYTES,
    maxInputPixels: c.PLATE_MAX_INPUT_PIXELS,
  };
}

/** The directory holding pnpm-workspace.yaml, searched upwards from the working directory (falls back to it). */
export function repoRoot(from: string = process.cwd()): string {
  let dir = resolve(from);
  for (;;) {
    if (existsSync(join(dir, 'pnpm-workspace.yaml'))) return dir;
    const up = dirname(dir);
    if (up === dir) return resolve(from);
    dir = up;
  }
}
