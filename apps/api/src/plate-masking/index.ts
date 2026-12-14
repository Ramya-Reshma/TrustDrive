/** Plate masking module (docs/plate-masking/): detection (phase 1) and opaque branded masking (phase 2). */
export { DEFAULT_PLATE_MODEL, loadPlateDetectionConfig, repoRoot, type PlateDetectionConfig } from './config';
export { PlateDetector } from './detector';
export { OnnxPlateModel, parseEnd2EndOutput, type PlateModel, type PlateModelLoader, type RawDetection } from './model';
export { sniffFormat } from './image';
export { loadPlateMaskConfig, type BrandLogo, type PlateMaskConfig } from './mask-config';
export { coverSvg, isConvexQuad, MaskingError, normaliseRegion, polygonArea, rectPolygon, renderMasked, type DrawnRegion, type MaskedImage, type MaskRegion } from './masker';
export { PlateMaskingPipeline, type MaskingOutcome, type PlateMaskingResult, type ReviewReason } from './pipeline';
export type { Box, DetectedPlate, DetectionErrorCode, DetectionStatus, IgnoredDetection, PlateDetectionResult, Point } from './types';
