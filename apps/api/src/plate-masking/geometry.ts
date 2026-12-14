import type { Box, Point } from './types';

/** How an oriented original image was fitted into the square model input (aspect kept, grey bars added). */
export interface Letterbox {
  /** Original (oriented) size. */
  width: number;
  height: number;
  /** Model input side, e.g. 640. */
  size: number;
  /** Size of the resized image inside the square. */
  scaledWidth: number;
  scaledHeight: number;
  /** Grey bar on the left and on the top. */
  left: number;
  top: number;
}

export function letterboxFor(width: number, height: number, size: number): Letterbox {
  const r = Math.min(size / width, size / height);
  const scaledWidth = Math.max(1, Math.min(size, Math.round(width * r)));
  const scaledHeight = Math.max(1, Math.min(size, Math.round(height * r)));
  return {
    width,
    height,
    size,
    scaledWidth,
    scaledHeight,
    left: Math.floor((size - scaledWidth) / 2),
    top: Math.floor((size - scaledHeight) / 2),
  };
}

/** Maps a box in model-input pixels back to original pixels, clipped to the image. */
export function toOriginal(b: Box, lb: Letterbox): Box {
  const sx = lb.scaledWidth / lb.width;
  const sy = lb.scaledHeight / lb.height;
  return clip(
    {
      x1: (b.x1 - lb.left) / sx,
      y1: (b.y1 - lb.top) / sy,
      x2: (b.x2 - lb.left) / sx,
      y2: (b.y2 - lb.top) / sy,
    },
    lb.width,
    lb.height,
  );
}

/** Grows a box on every side by `fraction` of its own width (left/right) and height (top/bottom), clipped. */
export function pad(b: Box, fraction: number, width: number, height: number): Box {
  const dx = (b.x2 - b.x1) * fraction;
  const dy = (b.y2 - b.y1) * fraction;
  return clip({ x1: b.x1 - dx, y1: b.y1 - dy, x2: b.x2 + dx, y2: b.y2 + dy }, width, height);
}

/** Clips to the image and rounds outwards to whole pixels, so a mask never ends half a pixel short. */
export function clip(b: Box, width: number, height: number): Box {
  const x1 = Math.max(0, Math.min(b.x1, b.x2));
  const y1 = Math.max(0, Math.min(b.y1, b.y2));
  const x2 = Math.min(width, Math.max(b.x1, b.x2));
  const y2 = Math.min(height, Math.max(b.y1, b.y2));
  return { x1: Math.floor(x1), y1: Math.floor(y1), x2: Math.ceil(x2), y2: Math.ceil(y2) };
}

export function area(b: Box): number {
  return Math.max(0, b.x2 - b.x1) * Math.max(0, b.y2 - b.y1);
}

export function polygonOf(b: Box): [Point, Point, Point, Point] {
  return [
    { x: b.x1, y: b.y1 },
    { x: b.x2, y: b.y1 },
    { x: b.x2, y: b.y2 },
    { x: b.x1, y: b.y2 },
  ];
}
