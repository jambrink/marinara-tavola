// Pure thumbnail step planning and cache for small displayed person art.
// SpeakerPortrait, SpeakerFace, presence chips, and margin avatars display a
// 768/1024+ px source at roughly 48-140 CSS px. Letting the browser shrink
// that in one jump resamples poorly, so the client draws a once-per-image
// canvas thumbnail: every full halving step that stays at or above the
// display target at the device pixel ratio, then a final exact-target draw.
// This module is pure: no DOM, no React, no canvas.
//
// A plan is returned for every beneficial downscale from a large source: any
// source at or above THUMBNAIL_MIN_SOURCE_EDGE on its smaller edge that is
// still larger than its display target, at any ratio. One halving plus the
// final draw is valid, and a direct final draw is valid when the source is
// below twice the target. Null keeps the plain image path for unusable
// inputs, sources already at or below their target in either dimension
// (never upscale), and sources below the large-source floor, where one
// browser resample is cheap.

export interface ThumbnailSize {
  width: number;
  height: number;
}

export interface ThumbnailPlan {
  /** Canvas sizes to draw in order, each from the previous; the last is the thumbnail. */
  steps: ThumbnailSize[];
  /** Final thumbnail size in device pixels (display size times DPR, rounded). */
  targetWidth: number;
  targetHeight: number;
}

/** Most halving steps a plan may take; bounds work for very large sources. */
export const THUMBNAIL_MAX_HALVING_STEPS = 8;

/**
 * Smaller-edge size that marks a large source. Every Tavola-painted image is
 * 768 px or larger on both edges, so painted portraits and figures always
 * take the canvas path when they downscale, at any ratio. Smaller library
 * art keeps the browser's single resample, which is cheap at that size.
 */
export const THUMBNAIL_MIN_SOURCE_EDGE = 512;

function isPositiveFinite(value: number): boolean {
  return Number.isFinite(value) && value > 0;
}

// The CSS-pixel size an image occupies under object-fit: cover in a box:
// the source scaled by the larger of the two box ratios, preserving aspect.
// Null when any input is unusable, so callers keep the plain image path.
export function coverDrawnSize(
  naturalWidth: number,
  naturalHeight: number,
  boxWidth: number,
  boxHeight: number,
): ThumbnailSize | null {
  if (
    !isPositiveFinite(naturalWidth) ||
    !isPositiveFinite(naturalHeight) ||
    !isPositiveFinite(boxWidth) ||
    !isPositiveFinite(boxHeight)
  ) {
    return null;
  }
  const scale = Math.max(boxWidth / naturalWidth, boxHeight / naturalHeight);
  return { width: naturalWidth * scale, height: naturalHeight * scale };
}

// Stepwise halving plan from the real source size to the display size at the
// device pixel ratio: every full halving step that stays at or above the
// target, then a final exact-target draw when the last step is not already
// the target. A source below twice the target gets a direct final draw.
// Null means "keep the plain image path": unusable inputs, a source at or
// below its target in either dimension (never upscale), or a source below
// the large-source floor.
export function thumbnailStepPlan(
  sourceWidth: number,
  sourceHeight: number,
  displayWidthCss: number,
  displayHeightCss: number,
  devicePixelRatio: number,
): ThumbnailPlan | null {
  if (
    !isPositiveFinite(sourceWidth) ||
    !isPositiveFinite(sourceHeight) ||
    !isPositiveFinite(displayWidthCss) ||
    !isPositiveFinite(displayHeightCss) ||
    !isPositiveFinite(devicePixelRatio)
  ) {
    return null;
  }
  const targetWidth = Math.max(1, Math.round(displayWidthCss * devicePixelRatio));
  const targetHeight = Math.max(1, Math.round(displayHeightCss * devicePixelRatio));
  if (sourceWidth <= targetWidth || sourceHeight <= targetHeight) return null;
  if (Math.min(sourceWidth, sourceHeight) < THUMBNAIL_MIN_SOURCE_EDGE) return null;
  const steps: ThumbnailSize[] = [];
  let width = sourceWidth;
  let height = sourceHeight;
  while (
    steps.length < THUMBNAIL_MAX_HALVING_STEPS &&
    width / 2 >= targetWidth &&
    height / 2 >= targetHeight
  ) {
    width = Math.max(1, Math.floor(width / 2));
    height = Math.max(1, Math.floor(height / 2));
    steps.push({ width, height });
  }
  const last = steps[steps.length - 1];
  if (!last || last.width !== targetWidth || last.height !== targetHeight) {
    steps.push({ width: targetWidth, height: targetHeight });
  }
  return { steps, targetWidth, targetHeight };
}

// Cache key for one source image at one display/crop/DPR variant. The target
// device size already folds the display size and DPR together, so equal
// targets share one thumbnail.
export function thumbnailCacheKey(sourceUrl: string, targetWidth: number, targetHeight: number): string {
  return `${sourceUrl}|${targetWidth}x${targetHeight}`;
}

// Bounded once-per-variant thumbnail cache. Data URLs need no revocation;
// the entry cap bounds memory, and the oldest entry is evicted first so a
// long session never grows without limit.
export class ThumbnailCache {
  private readonly entries = new Map<string, string>();
  private readonly maxEntries: number;

  constructor(maxEntries = 64) {
    this.maxEntries = Math.max(1, Math.floor(maxEntries));
  }

  get size(): number {
    return this.entries.size;
  }

  get(key: string): string | null {
    return this.entries.get(key) ?? null;
  }

  set(key: string, dataUrl: string): void {
    // Refresh insertion order so a reused variant stays fresh.
    if (this.entries.has(key)) this.entries.delete(key);
    this.entries.set(key, dataUrl);
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
  }
}
