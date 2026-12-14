import sharp from 'sharp';
import { letterboxFor, type Letterbox } from './geometry';
import type { DetectionErrorCode } from './types';

export type SupportedFormat = 'jpeg' | 'png' | 'webp';

export class ImageInputError extends Error {
  constructor(
    readonly code: DetectionErrorCode,
    message: string,
  ) {
    super(message);
  }
}

/** Recognises the file by its first bytes, never by name or declared type. SVG, GIF, HEIC, PDF etc. are refused. */
export function sniffFormat(buf: Buffer): SupportedFormat | null {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpeg';
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (buf.length >= 12 && buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') return 'webp';
  return null;
}

export interface PreparedImage {
  format: SupportedFormat;
  /** Oriented size (EXIF rotation applied). */
  width: number;
  height: number;
  orientationCorrected: boolean;
  letterbox: Letterbox;
  /** CHW float32 RGB in 0–1, `size × size`, the layout YOLO models expect. */
  tensor: Float32Array;
}

const GREY = { r: 114, g: 114, b: 114 };

/**
 * Validates and decodes a photo, applies its EXIF orientation, and downscales it into the square model input
 * (aspect kept, grey bars), returning the mapping needed to bring boxes back to full resolution.
 */
export async function prepareImage(buf: Buffer, size: number, limits: { maxInputBytes: number; maxInputPixels: number }): Promise<PreparedImage> {
  if (buf.length === 0) throw new ImageInputError('EMPTY_FILE', 'The file is empty');
  if (buf.length > limits.maxInputBytes) throw new ImageInputError('FILE_TOO_LARGE', 'The file is larger than allowed');
  const format = sniffFormat(buf);
  if (!format) throw new ImageInputError('UNSUPPORTED_FORMAT', 'Only JPEG, PNG and WebP photos are supported');

  const open = () => sharp(buf, { failOn: 'error', limitInputPixels: limits.maxInputPixels, sequentialRead: true });
  let meta: sharp.Metadata;
  try {
    // Header only (no pixels decoded), so the size can be checked against our own limit with a clear error.
    meta = await sharp(buf, { failOn: 'error', limitInputPixels: false }).metadata();
  } catch {
    throw new ImageInputError('CORRUPT_IMAGE', 'The image could not be read');
  }
  if (!meta.width || !meta.height) throw new ImageInputError('CORRUPT_IMAGE', 'The image has no size');
  if (meta.width * meta.height > limits.maxInputPixels) throw new ImageInputError('IMAGE_TOO_LARGE', 'The image has more pixels than allowed');
  if (meta.format && meta.format !== format) throw new ImageInputError('UNSUPPORTED_FORMAT', 'The file content does not match a supported format');

  const orientation = meta.orientation ?? 1;
  const swap = orientation >= 5 && orientation <= 8;
  const width = swap ? meta.height : meta.width;
  const height = swap ? meta.width : meta.height;
  const lb = letterboxFor(width, height, size);

  let raw: { data: Buffer; info: sharp.OutputInfo };
  try {
    raw = await open()
      .rotate() // applies the EXIF orientation
      .flatten({ background: GREY }) // transparent pixels become the same grey as the bars
      .resize(lb.scaledWidth, lb.scaledHeight, { fit: 'fill', kernel: 'lanczos3' })
      .extend({ top: lb.top, bottom: size - lb.scaledHeight - lb.top, left: lb.left, right: size - lb.scaledWidth - lb.left, background: GREY })
      .toColourspace('srgb')
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
  } catch {
    throw new ImageInputError('CORRUPT_IMAGE', 'The image could not be decoded');
  }
  if (raw.info.width !== size || raw.info.height !== size || raw.info.channels !== 3) {
    throw new ImageInputError('CORRUPT_IMAGE', 'The image could not be converted for detection');
  }

  const plane = size * size;
  const tensor = new Float32Array(3 * plane);
  const d = raw.data;
  for (let i = 0, p = 0; p < plane; p++, i += 3) {
    tensor[p] = d[i]! / 255;
    tensor[plane + p] = d[i + 1]! / 255;
    tensor[2 * plane + p] = d[i + 2]! / 255;
  }
  return { format, width, height, orientationCorrected: orientation !== 1, letterbox: lb, tensor };
}
