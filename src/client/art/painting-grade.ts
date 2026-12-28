// Small same-origin canvas measurement for place paintings. One immutable
// campaign asset ID is measured at most once per URL. Pending, cross-origin,
// decode, canvas and taint failures all resolve null so the caller keeps neutral
// paint-off colours and opaque contrast-solving grounds.

export interface PaintingGrade {
  hue: number;
  chroma: number;
  peakLuminance: number;
  peakRgb: readonly [number, number, number];
  // Light mode keeps its legacy 95th-percentile exposure.
  lightPeakLuminance: number;
  meanLuminance: number;
}

export interface PaintingMeasurement {
  assetId: string;
  url: string;
  grade: PaintingGrade | null;
}

const CANVAS_EDGE = 48;
const cache = new Map<string, Promise<PaintingMeasurement>>();

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

function linearChannel(value: number): number {
  const c = value / 255;
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function luminance(r: number, g: number, b: number): number {
  return 0.2126 * linearChannel(r) + 0.7152 * linearChannel(g) + 0.0722 * linearChannel(b);
}

function oklab(r: number, g: number, b: number): [number, number, number] {
  const lr = linearChannel(r);
  const lg = linearChannel(g);
  const lb = linearChannel(b);
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

// Pure pixel reducer, exported for deterministic contrast-extreme and failure
// tests without a browser. Fully transparent pixels do not contribute.
export function measurePaintingPixels(pixels: Uint8ClampedArray): PaintingGrade | null {
  if (pixels.length < 4 || pixels.length % 4 !== 0) return null;
  const histogram = new Uint32Array(256);
  let count = 0;
  let sumA = 0;
  let sumB = 0;
  let sumC = 0;
  let sumY = 0;
  let peakY = -1;
  let peakRgb: [number, number, number] = [0, 0, 0];
  for (let index = 0; index < pixels.length; index += 4) {
    const alpha = pixels[index + 3] ?? 0;
    if (alpha === 0) continue;
    const r = pixels[index] ?? 0;
    const g = pixels[index + 1] ?? 0;
    const b = pixels[index + 2] ?? 0;
    const [, a, labB] = oklab(r, g, b);
    const chroma = Math.sqrt(a * a + labB * labB);
    const y = clamp01(luminance(r, g, b));
    sumA += a;
    sumB += labB;
    sumC += chroma;
    sumY += y;
    histogram[Math.min(255, Math.round(y * 255))]! += 1;
    if (y > peakY) {
      peakY = y;
      peakRgb = [r, g, b];
    }
    count += 1;
  }
  if (count === 0) return null;
  const meanA = sumA / count;
  const meanB = sumB / count;
  const hue = ((Math.atan2(meanB, meanA) * 180) / Math.PI + 360) % 360;
  const lightPeakTarget = Math.max(1, Math.ceil(count * 0.95));
  let seen = 0;
  let lightPeak = 255;
  for (let index = 0; index < histogram.length; index += 1) {
    seen += histogram[index] ?? 0;
    if (seen >= lightPeakTarget) {
      lightPeak = index;
      break;
    }
  }
  return {
    hue: Number.isFinite(hue) ? hue : 40,
    chroma: clamp01(sumC / count),
    peakLuminance: clamp01(peakY),
    peakRgb,
    lightPeakLuminance: lightPeak / 255,
    meanLuminance: clamp01(sumY / count),
  };
}

function sameOriginPath(url: string): boolean {
  if (!url.startsWith("/") || url.startsWith("//") || url.includes("\\")) return false;
  try {
    return new URL(url, window.location.href).origin === window.location.origin;
  } catch {
    return false;
  }
}

async function measureInCanvas(assetId: string, url: string): Promise<PaintingMeasurement> {
  if (!sameOriginPath(url) || typeof Image !== "function" || typeof document === "undefined") {
    return { assetId, url, grade: null };
  }
  try {
    const image = new Image();
    image.decoding = "async";
    const loaded = new Promise<void>((resolve, reject) => {
      image.onload = () => resolve();
      image.onerror = () => reject(new Error("Painting decode failed"));
    });
    image.src = url;
    await loaded;
    if (image.naturalWidth < 1 || image.naturalHeight < 1) return { assetId, url, grade: null };
    const canvas = document.createElement("canvas");
    canvas.width = CANVAS_EDGE;
    canvas.height = CANVAS_EDGE;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) return { assetId, url, grade: null };
    context.clearRect(0, 0, CANVAS_EDGE, CANVAS_EDGE);
    context.drawImage(image, 0, 0, CANVAS_EDGE, CANVAS_EDGE);
    const pixels = context.getImageData(0, 0, CANVAS_EDGE, CANVAS_EDGE).data;
    return { assetId, url, grade: measurePaintingPixels(pixels) };
  } catch {
    return { assetId, url, grade: null };
  }
}

export function measurePaintingOnce(assetId: string, url: string): Promise<PaintingMeasurement> {
  const existing = cache.get(assetId);
  if (existing) return existing;
  const pending = measureInCanvas(assetId, url);
  cache.set(assetId, pending);
  return pending;
}

export function cachedPaintingMeasurementCount(): number {
  return cache.size;
}

export function clearPaintingMeasurementCacheForTests(): void {
  cache.clear();
}
