/**
 * Result types of plate detection (plate masking, phase 1). Detection only: plates are located, never read (no OCR).
 * All coordinates are pixels of the ORIGINAL image after EXIF orientation is applied (what a viewer sees).
 */
export interface Point {
  x: number;
  y: number;
}

export interface Box {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export interface DetectedPlate {
  /** The area to mask: the detected box grown by the configured padding and clipped to the image. */
  box: Box;
  /** The same area as a quadrilateral, clockwise from top-left (TL, TR, BR, BL). */
  polygon: [Point, Point, Point, Point];
  /** The box exactly as the model gave it (mapped back to full resolution), before padding. */
  detected_box: Box;
  /** Model confidence, 0–1. */
  confidence: number;
  /**
   * 'rectangle': the approved model gives axis-aligned boxes only, so the polygon is a rectangle.
   * A future corner or OBB model would report 'quadrilateral'.
   */
  shape: 'rectangle' | 'quadrilateral';
  /** Between the low and high threshold: masked, but the photo is flagged for manual review. */
  needs_review: boolean;
}

/** A box below the low threshold: not masked, recorded so inspectors can see what the model ignored. */
export interface IgnoredDetection {
  detected_box: Box;
  confidence: number;
}

/**
 * - detected: at least one plate, every plate at or above the review confidence.
 * - low_confidence: at least one plate between the low and high threshold (all plates are still returned and masked).
 * - no_plates: nothing found. Fail-closed: a photo without a detected plate is NOT treated as safe.
 * - failed: the image or the model could not be processed (see `error`).
 */
export type DetectionStatus = 'detected' | 'low_confidence' | 'no_plates' | 'failed';

export type DetectionErrorCode =
  | 'EMPTY_FILE'
  | 'FILE_TOO_LARGE'
  | 'UNSUPPORTED_FORMAT'
  | 'CORRUPT_IMAGE'
  | 'IMAGE_TOO_LARGE'
  | 'MODEL_LOAD_FAILED'
  | 'INFERENCE_FAILED'
  | 'TIMEOUT';

export interface PlateDetectionResult {
  status: DetectionStatus;
  /** True unless status is 'detected'. A later phase sends these to MANUAL_REVIEW; nothing is ever auto-approved. */
  needs_review: boolean;
  plate_count: number;
  /** Highest confidence first; every plate at or above the low threshold. */
  plates: DetectedPlate[];
  /** Boxes below the low threshold (not masked), highest first. */
  ignored: IgnoredDetection[];
  /** Size of the oriented original image; null when the image could not be read. */
  image: { width: number; height: number; format: 'jpeg' | 'png' | 'webp' } | null;
  /** True when the file carried an EXIF orientation other than "normal" and it was applied before detection. */
  orientation_corrected: boolean;
  /** Model pixels per original pixel (e.g. 0.16 for a 4000-px photo and a 640-px model). */
  detection_scale: number | null;
  model_version: string;
  processing_ms: number;
  /** Generic, safe to log: never a registration number, file path or URL of the photo. */
  error: { code: DetectionErrorCode; message: string } | null;
}
