import { existsSync } from 'node:fs';
import type { Box } from './types';

/** One raw detection in model-input pixels. */
export interface RawDetection {
  box: Box;
  score: number;
}

/** What the detector needs from a model; the ONNX implementation is below, tests use fakes. */
export interface PlateModel {
  /** Side of the square input, e.g. 640. */
  readonly inputSize: number;
  run(tensor: Float32Array): Promise<RawDetection[]>;
  /** Frees the native session and its threads. */
  release?(): Promise<void>;
}

export type PlateModelLoader = (path: string) => Promise<PlateModel>;

/**
 * YOLOv9 "end2end" ONNX export (NMS inside the graph): input `images` float32 [1,3,S,S] RGB 0–1,
 * output [N,7] rows of (batch, x1, y1, x2, y2, class, score) in input pixels.
 */
export class OnnxPlateModel implements PlateModel {
  private constructor(
    private readonly session: import('onnxruntime-node').InferenceSession,
    private readonly ort: typeof import('onnxruntime-node'),
    private readonly inputName: string,
    private readonly outputName: string,
    readonly inputSize: number,
  ) {}

  static async load(path: string): Promise<OnnxPlateModel> {
    if (!existsSync(path)) throw new Error('Model file not found (run the download-plate-model script)');
    // Loaded lazily so the rest of the API never pays for (or depends on) the native runtime.
    const ort = await import('onnxruntime-node');
    // No spin-waiting threads: detection runs in a background worker beside other work, so idle threads must sleep.
    const session = await ort.InferenceSession.create(path, {
      executionProviders: ['cpu'],
      graphOptimizationLevel: 'all',
      extra: { session: { intra_op: { allow_spinning: '0' }, inter_op: { allow_spinning: '0' } } },
    });
    const inputName = session.inputNames[0];
    const outputName = session.outputNames[0];
    if (!inputName || !outputName) throw new Error('The model has no input or output');
    const meta = session.inputMetadata[0];
    const shape = meta && 'shape' in meta ? meta.shape : [];
    const h = shape[2];
    const w = shape[3];
    if (typeof h !== 'number' || typeof w !== 'number' || h !== w || shape[1] !== 3) {
      throw new Error('The model input is not a fixed square RGB image');
    }
    return new OnnxPlateModel(session, ort, inputName, outputName, h);
  }

  async release(): Promise<void> {
    await this.session.release();
  }

  async run(tensor: Float32Array): Promise<RawDetection[]> {
    const input = new this.ort.Tensor('float32', tensor, [1, 3, this.inputSize, this.inputSize]);
    const out = await this.session.run({ [this.inputName]: input });
    const t = out[this.outputName];
    if (!t) throw new Error('The model returned no output');
    return parseEnd2EndOutput(t.data as Float32Array, t.dims);
  }
}

/** Parses [N,7] (or [1,N,7]) rows of (batch, x1, y1, x2, y2, class, score). Rows for other batches are ignored. */
export function parseEnd2EndOutput(data: ArrayLike<number>, dims: readonly number[]): RawDetection[] {
  const cols = dims[dims.length - 1];
  if (cols !== 7) throw new Error(`Unexpected model output shape [${dims.join(',')}]`);
  const rows = data.length / 7;
  const out: RawDetection[] = [];
  for (let r = 0; r < rows; r++) {
    const o = r * 7;
    if (dims.length === 2 && data[o] !== 0) continue;
    const score = Number(data[o + 6]);
    if (!Number.isFinite(score)) continue;
    out.push({ box: { x1: Number(data[o + 1]), y1: Number(data[o + 2]), x2: Number(data[o + 3]), y2: Number(data[o + 4]) }, score });
  }
  return out;
}
