import type { PlateDetector } from './detector';
import { MaskingError, renderMasked, type MaskedImage, type MaskRegion } from './masker';
import type { PlateMaskConfig } from './mask-config';
import type { PlateDetectionResult } from './types';

/**
 * What automatic processing concluded. Nothing here is ever "approved": every photo still needs a person to approve it
 * before buyers can see it (phase 4). These only decide whether it goes to the normal approval queue or is flagged.
 *
 * - masked: every plate found at or above the high threshold; all covered.
 * - masked_review: covered, but at least one plate was between the low and high threshold: flagged for manual review.
 * - review: nothing above the low threshold (no masked image is made), so a person must look.
 * - failed: the photo or the model could not be processed (no masked image).
 */
export type MaskingOutcome = 'masked' | 'masked_review' | 'review' | 'failed';

export type ReviewReason = 'low_confidence_plate' | 'no_plate_found' | 'detection_failed' | 'masking_failed';

export interface PlateMaskingResult {
  outcome: MaskingOutcome;
  review_reasons: ReviewReason[];
  detection: PlateDetectionResult;
  /** The masked copy (new image; the original is untouched). Null for 'review' and 'failed'. */
  image: MaskedImage | null;
  error: { code: string; message: string } | null;
}

/** Detection + masking for one original photo. Standalone: no server, database or storage. */
export class PlateMaskingPipeline {
  constructor(
    private readonly detector: PlateDetector,
    private readonly mask: PlateMaskConfig,
    private readonly limits: { maxInputPixels: number },
  ) {}

  async process(original: Buffer): Promise<PlateMaskingResult> {
    const detection = await this.detector.detect(original);
    if (detection.status === 'failed') {
      return { outcome: 'failed', review_reasons: ['detection_failed'], detection, image: null, error: detection.error };
    }
    if (detection.plate_count === 0) {
      return { outcome: 'review', review_reasons: ['no_plate_found'], detection, image: null, error: null };
    }
    const regions: MaskRegion[] = detection.plates.map((p) => ({ polygon: p.polygon, source: 'model' }));
    try {
      const image = await renderMasked(original, regions, this.mask, this.limits);
      const weak = detection.plates.some((p) => p.needs_review);
      return { outcome: weak ? 'masked_review' : 'masked', review_reasons: weak ? ['low_confidence_plate'] : [], detection, image, error: null };
    } catch (err) {
      const e = err instanceof MaskingError ? { code: err.code, message: err.message } : { code: 'MASKING_FAILED', message: 'The masked image could not be made' };
      return { outcome: 'failed', review_reasons: ['masking_failed'], detection, image: null, error: e };
    }
  }

  /**
   * Re-renders from the ORIGINAL with regions a person drew or corrected (phase 5). An empty list is allowed only
   * when the person says the photo shows no plate; the result is the original's pixels with metadata removed.
   */
  render(original: Buffer, regions: MaskRegion[], opts: { confirmedNoPlate?: boolean } = {}): Promise<MaskedImage> {
    return renderMasked(original, regions, this.mask, this.limits, { allowNoRegions: opts.confirmedNoPlate === true });
  }
}
