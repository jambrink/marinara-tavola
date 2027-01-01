import { useEffect, useState } from "react";
import {
  ThumbnailCache,
  thumbnailCacheKey,
  thumbnailStepPlan,
  type ThumbnailPlan,
} from "./thumbnail-plan.ts";

// Canvas thumbnail drawing and the React hook that feeds small displayed
// person art (SpeakerPortrait, SpeakerFace, presence chips, margin avatars)
// from a once-per-image downscaled thumbnail instead of letting the browser
// shrink a 768/1024+ px source in one jump. The pure step plan and cache live
// in thumbnail-plan.ts. Full-size lightbox figures and place paintings never
// use this module.
//
// Every failure keeps the plain existing image path: no canvas or 2D context,
// a drawing or encode failure, a cross-origin image that taints the canvas, an
// unusable device pixel ratio or display size, a source already at or below
// its display target, or a source below the large-source floor. The displayed
// <img> keeps ownership of candidate error walking; this module never advances
// or marks candidates itself.

// One bounded process-wide cache: renders and remounts repeat no resampling,
// and the entry cap plus data URLs (no object URLs) bound memory.
const thumbnailCache = new ThumbnailCache(64);

// Draws the source through the plan's canvases, each halving step from the
// previous, and returns the final canvas as a PNG data URL. Throws when the
// canvas is unavailable, a draw fails, or the canvas is tainted (cross-origin
// source); callers catch and keep the plain image path.
export function drawThumbnailSteps(source: CanvasImageSource, plan: ThumbnailPlan): string {
  let previous: CanvasImageSource = source;
  let lastCanvas: HTMLCanvasElement | null = null;
  for (const step of plan.steps) {
    const canvas = document.createElement("canvas");
    canvas.width = step.width;
    canvas.height = step.height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("thumbnail canvas unavailable");
    // High-quality smoothing is the point of the stepwise downscale. The
    // five-argument form scales the whole previous image into this step.
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = "high";
    context.drawImage(previous, 0, 0, step.width, step.height);
    previous = canvas;
    lastCanvas = canvas;
  }
  if (lastCanvas === null) throw new Error("thumbnail plan has no steps");
  return lastCanvas.toDataURL("image/png");
}

export interface ArtThumbnailInput {
  /** Candidate URL on screen; null when no image is displayed. */
  url: string | null;
  /** Real natural size of the source image, noted from its own load. */
  naturalWidth: number | null;
  naturalHeight: number | null;
  /** CSS-pixel size the image is drawn at (cover fit or face-crop geometry). */
  displayWidthCss: number | null;
  displayHeightCss: number | null;
}

// Returns the thumbnail data URL for the current source, or null to keep the
// plain image path. The result is keyed on the source URL, so a thumbnail for
// an earlier candidate is never shown. While a new display variant generates,
// the previous variant's thumbnail keeps showing instead of flickering back to
// the full source; when no plan applies (source below the large-source floor,
// no downscale needed, unusable sizing), the plain path returns at once.
export function useArtThumbnail(input: ArtThumbnailInput): string | null {
  const { url, naturalWidth, naturalHeight, displayWidthCss, displayHeightCss } = input;
  const devicePixelRatio = typeof window === "undefined" ? 1 : window.devicePixelRatio;
  const plan =
    url !== null &&
    naturalWidth !== null &&
    naturalHeight !== null &&
    displayWidthCss !== null &&
    displayHeightCss !== null
      ? thumbnailStepPlan(naturalWidth, naturalHeight, displayWidthCss, displayHeightCss, devicePixelRatio)
      : null;
  const key =
    plan !== null && url !== null ? thumbnailCacheKey(url, plan.targetWidth, plan.targetHeight) : null;
  const [state, setState] = useState<{ key: string; sourceUrl: string; dataUrl: string } | null>(null);

  useEffect(() => {
    if (key === null || url === null || plan === null) {
      setState(null);
      return;
    }
    const cached = thumbnailCache.get(key);
    if (cached !== null) {
      setState({ key, sourceUrl: url, dataUrl: cached });
      return;
    }
    let cancelled = false;
    // A fresh load of the same URL shares the browser cache with the displayed
    // <img>, so this costs no second network fetch. Drawing always starts from
    // the full source, never from an earlier thumbnail.
    const image = new Image();
    image.onload = () => {
      if (cancelled) return;
      try {
        const dataUrl = drawThumbnailSteps(image, plan);
        thumbnailCache.set(key, dataUrl);
        if (!cancelled) setState({ key, sourceUrl: url, dataUrl });
      } catch {
        // Canvas unavailable, draw or encode failure, or a tainted canvas:
        // fall back to the plain existing image path.
        if (!cancelled) setState(null);
      }
    };
    image.onerror = () => {
      // The displayed <img> owns candidate error walking; stay on the plain path.
    };
    image.src = url;
    return () => {
      cancelled = true;
      image.onload = null;
      image.onerror = null;
    };
  }, [key]);

  return state !== null && key !== null && url !== null && state.sourceUrl === url ? state.dataUrl : null;
}
