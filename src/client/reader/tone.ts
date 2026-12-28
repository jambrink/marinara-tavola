import type { TimePart } from "../../core/world.ts";

// Hour-driven light and page-tone colours for the play shell. Ported from the
// r20-base colour derivation with neutral paint-off inputs only: CP3 has no
// paintings or measured grades yet (those land with the art checkpoint). Every
// foreground colour is walked in OkLab lightness until it clears its contrast
// floor against the worst ground it can sit on (page, cloud peak, panel).
// Pure module: no DOM and no React.

export type ThemePreference = "dark" | "light" | "auto";
export type ResolvedTheme = "dark" | "light";

export const THEME_STORAGE_KEY = "tavola:look-theme";
export const THEME_PREFERENCES: readonly ThemePreference[] = ["dark", "light", "auto"];

export function parseThemePreference(raw: unknown): ThemePreference {
  return raw === "dark" || raw === "light" || raw === "auto" ? raw : "dark";
}

export function resolveThemeMode(pref: ThemePreference, systemLight: boolean): ResolvedTheme {
  if (pref === "light" || pref === "dark") return pref;
  return systemLight ? "light" : "dark";
}

type RGB = [number, number, number];
type Lab = [number, number];

interface ModeSpec {
  L: Record<TimePart, number>;
  cap: Record<TimePart, number>;
  tilt: Record<TimePart, Lab>;
  lean: Record<TimePart, number>;
  cloud: {
    hue: Record<TimePart, number>;
    hour: number;
    art: number;
    lift: Record<TimePart, number>;
    cf: Record<TimePart, number>;
    alpha: [number, number];
    paintBoost: number;
  };
  well: number;
  ink: number;
  soft: number;
  faint: number;
  accentH: number;
  accentL: number;
  accentC: number;
  dir: number;
}

const MODE: Record<ResolvedTheme, ModeSpec> = {
  dark: {
    L: { morning: 0.198, afternoon: 0.246, evening: 0.168, night: 0.128 },
    cap: { morning: 0.016, afternoon: 0.026, evening: 0.03, night: 0.012 },
    tilt: { morning: [236, 0.006], afternoon: [58, 0.003], evening: [30, 0.004], night: [266, 0.005] },
    lean: { morning: 14, afternoon: 2, evening: -12, night: 6 },
    cloud: {
      hue: { morning: 235, afternoon: 58, evening: 32, night: 250 },
      hour: 0.052,
      art: 0.4,
      lift: { morning: 0.19, afternoon: 0.205, evening: 0.185, night: 0.15 },
      cf: { morning: 0.95, afternoon: 1.1, evening: 1.15, night: 0.7 },
      alpha: [0.5, 0.32],
      paintBoost: 1.42,
    },
    well: 0.045,
    ink: 0.945,
    soft: 0.72,
    faint: 0.66,
    accentH: 78,
    accentL: 0.8,
    accentC: 0.125,
    dir: 1,
  },
  light: {
    L: { morning: 0.858, afternoon: 0.928, evening: 0.795, night: 0.736 },
    cap: { morning: 0.011, afternoon: 0.026, evening: 0.027, night: 0.011 },
    tilt: { morning: [236, 0.01], afternoon: [58, 0.006], evening: [32, 0.014], night: [266, 0.01] },
    lean: { morning: -18, afternoon: 2, evening: 14, night: -14 },
    cloud: {
      hue: { morning: 235, afternoon: 58, evening: 32, night: 250 },
      hour: 0.03,
      art: 0.3,
      lift: { morning: 0.01, afternoon: 0.016, evening: 0.008, night: 0.005 },
      cf: { morning: 0.95, afternoon: 1.1, evening: 1.15, night: 0.65 },
      alpha: [0.3, 0.19],
      paintBoost: 1.35,
    },
    well: -0.05,
    ink: 0.235,
    soft: 0.385,
    faint: 0.44,
    accentH: 62,
    accentL: 0.5,
    accentC: 0.105,
    dir: -1,
  },
};

const LIGHT: Record<TimePart, [[number, number, number, number], [number, number, number, number]]> = {
  morning: [
    [4, 102, 120, 95],
    [96, 0, 70, 62],
  ],
  afternoon: [
    [60, -18, 148, 122],
    [6, 110, 92, 80],
  ],
  evening: [
    [104, 56, 96, 118],
    [12, -10, 82, 70],
  ],
  night: [
    [46, -28, 86, 72],
    [88, 120, 82, 70],
  ],
};

interface HueSpec {
  H: number;
  C: number;
  L: number;
}

// Six voice/role hues: four speaker hues, success (sage), and miss (rust).
const HUES: Record<ResolvedTheme, readonly HueSpec[]> = {
  dark: [
    { H: 22, C: 0.135, L: 0.79 },
    { H: 196, C: 0.095, L: 0.8 },
    { H: 305, C: 0.11, L: 0.8 },
    { H: 85, C: 0.075, L: 0.86 },
    { H: 160, C: 0.09, L: 0.8 },
    { H: 35, C: 0.09, L: 0.78 },
  ],
  light: [
    { H: 14, C: 0.135, L: 0.45 },
    { H: 200, C: 0.095, L: 0.44 },
    { H: 305, C: 0.115, L: 0.44 },
    { H: 70, C: 0.09, L: 0.42 },
    { H: 160, C: 0.09, L: 0.42 },
    { H: 30, C: 0.11, L: 0.45 },
  ],
};

// Neutral paint-off grade: the r20 fallback when no painting is present or its
// canvas measurement is pending/failed.
const NEUTRAL_GRADE = { H: 40, C: 0.01, peak: 0.075, mean: 0.04 };

export interface PaintingToneGrade {
  hue: number;
  chroma: number;
  peakLuminance: number;
  peakRgb: readonly [number, number, number];
  lightPeakLuminance: number;
  meanLuminance: number;
}

export type PaintToneStrength = "off" | "sharp" | "light" | "medium" | "heavy";

export interface PaintingToneLayer {
  opacity: number;
  brightness: number;
  saturation: number;
  blurPx: number;
  bed: string;
  blend: "normal" | "lighten";
}

function clamp(v: number, a: number, b: number): number {
  return Math.min(b, Math.max(a, v));
}

function srgbToLin(c: number): number {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function linToSrgb(c: number): number {
  return c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
}

function toLinear(L: number, a: number, b: number): RGB {
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.291485548 * b;
  const l = l_ ** 3;
  const m = m_ ** 3;
  const s = s_ ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
}

function toRgb(L: number, a: number, b: number): RGB {
  let k = 1;
  for (let i = 0; i < 48; i += 1) {
    if (toLinear(L, a * k, b * k).every((v) => v > -0.0008 && v < 1.0008)) break;
    k *= 0.9;
  }
  return toLinear(L, a * k, b * k).map((v) =>
    Math.round(clamp(linToSrgb(clamp(v, 0, 1)), 0, 1) * 255),
  ) as RGB;
}

function polar(r: number, deg: number): [number, number] {
  return [r * Math.cos((deg * Math.PI) / 180), r * Math.sin((deg * Math.PI) / 180)];
}

function hueOf(a: number, b: number): number {
  return ((Math.atan2(b, a) * 180) / Math.PI + 360) % 360;
}

export function relativeLuminance(rgb: readonly number[]): number {
  const r = srgbToLin((rgb[0] ?? 0) / 255);
  const g = srgbToLin((rgb[1] ?? 0) / 255);
  const b = srgbToLin((rgb[2] ?? 0) / 255);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrastRatio(a: readonly number[], b: readonly number[]): number {
  const x = relativeLuminance(a);
  const y = relativeLuminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

export function hexToRgb(hex: string): RGB {
  const clean = hex.replace(/^#/, "");
  const value = Number.parseInt(clean, 16);
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
}

function hex(rgb: readonly number[]): string {
  return (
    "#" +
    [rgb[0] ?? 0, rgb[1] ?? 0, rgb[2] ?? 0]
      .map((v) => clamp(Math.round(v), 0, 255).toString(16).padStart(2, "0"))
      .join("")
  );
}

function rgba(rgb: readonly number[], alpha: number): string {
  return `rgba(${rgb[0] ?? 0},${rgb[1] ?? 0},${rgb[2] ?? 0},${alpha})`;
}

function mixRgb(a: readonly number[], b: readonly number[], t: number): RGB {
  return [
    Math.round((a[0] ?? 0) * t + (b[0] ?? 0) * (1 - t)),
    Math.round((a[1] ?? 0) * t + (b[1] ?? 0) * (1 - t)),
    Math.round((a[2] ?? 0) * t + (b[2] ?? 0) * (1 - t)),
  ];
}

function overRgb(top: readonly number[], bottom: readonly number[], alpha: number): RGB {
  return [
    Math.round((top[0] ?? 0) * alpha + (bottom[0] ?? 0) * (1 - alpha)),
    Math.round((top[1] ?? 0) * alpha + (bottom[1] ?? 0) * (1 - alpha)),
    Math.round((top[2] ?? 0) * alpha + (bottom[2] ?? 0) * (1 - alpha)),
  ];
}

function guarantee(L: number, a: number, b: number, against: RGB, floor: number, dir: number): RGB {
  let l = L;
  for (let i = 0; i < 160; i += 1) {
    if (contrastRatio(toRgb(l, a, b), against) >= floor) return toRgb(l, a, b);
    l = clamp(l + dir * 0.004, 0.02, 0.995);
  }
  return toRgb(l, a, b);
}

export interface ToneAudit {
  ink: number;
  soft: number;
  faint: number;
  accent: number;
  voices: number;
}

export interface DerivedTone {
  mode: ResolvedTheme;
  hour: TimePart;
  vars: Record<string, string>;
  audit: ToneAudit;
  paintingLayer: PaintingToneLayer | null;
}

function encodedByte(luminance: number): number {
  return clamp(Math.round(linToSrgb(clamp(luminance, 0, 1)) * 255), 0, 255);
}

// Derives page, hour-cloud and optional measured-painting colours for one stored
// WorldTime part. With no valid measured grade, NEUTRAL_GRADE reproduces CP3's
// paint-off palette and no painting layer is emitted.
export function deriveHourTone(
  mode: ResolvedTheme,
  hour: TimePart,
  options: { grade?: PaintingToneGrade | null; paint?: PaintToneStrength } = {},
): DerivedTone {
  const M = MODE[mode];
  const supplied = options.grade;
  const validGrade =
    supplied &&
    Number.isFinite(supplied.hue) &&
    Number.isFinite(supplied.chroma) &&
    Number.isFinite(supplied.peakLuminance) &&
    Array.isArray(supplied.peakRgb) &&
    supplied.peakRgb.length === 3 &&
    supplied.peakRgb.every((channel) => Number.isFinite(channel)) &&
    Number.isFinite(supplied.lightPeakLuminance) &&
    Number.isFinite(supplied.meanLuminance)
      ? supplied
      : null;
  const gradeH = validGrade?.hue ?? NEUTRAL_GRADE.H;
  const gradeC = validGrade ? clamp(validGrade.chroma, 0, 1) : NEUTRAL_GRADE.C;
  const peak = validGrade ? clamp(validGrade.peakLuminance, 0, 1) : NEUTRAL_GRADE.peak;
  const lightPeak = validGrade ? clamp(validGrade.lightPeakLuminance, 0, 1) : NEUTRAL_GRADE.peak;
  const peakRgb: RGB = validGrade
    ? [
        clamp(validGrade.peakRgb[0], 0, 255),
        clamp(validGrade.peakRgb[1], 0, 255),
        clamp(validGrade.peakRgb[2], 0, 255),
      ]
    : [0, 0, 0];
  const paint = options.paint ?? "off";
  const [tiltH, tiltM] = M.tilt[hour];
  const art = polar(M.cap[hour] * Math.pow(Math.min(1, gradeC / 0.045), 0.9), gradeH + M.lean[hour]);
  const tint = polar(tiltM, tiltH);
  const sL = M.L[hour];
  const sa = art[0] + tint[0];
  const sb = art[1] + tint[1];
  const surface = toRgb(sL, sa, sb);
  const well = toRgb(clamp(sL + M.well, 0.03, 0.99), sa, sb);
  const raised = toRgb(clamp(sL + M.well * 1.7, 0.03, 0.99), sa, sb);
  const pageHue = hueOf(sa, sb);

  let paintingLayer: PaintingToneLayer | null = null;
  let paintingGround: RGB | null = null;
  if (validGrade && paint !== "off") {
    const blurPx = paint === "light" ? 8 : paint === "medium" ? 32 : paint === "heavy" ? 90 : 0;
    if (mode === "dark") {
      const opacity = paint === "heavy" ? 0.3 : paint === "medium" ? 0.36 : 0.38;
      const target = paint === "heavy" ? 108 : 96;
      // Every dark strength accounts for the true brightest pixel. A mean-based
      // heavy exposure would let a small lantern or moon highlight escape the
      // contrast solver even though the player sees it through the layer.
      const brightness = Math.min(1, target / Math.max(1, encodedByte(peak)));
      paintingLayer = {
        opacity,
        brightness,
        saturation: 1.04,
        blurPx,
        bed: "transparent",
        blend: "normal",
      };
      const highlight = peakRgb.map((channel) => Math.round(clamp(channel * brightness, 0, 255))) as RGB;
      paintingGround = overRgb(highlight, surface, opacity);
    } else {
      const opacity = paint === "heavy" ? 0.28 : paint === "medium" ? 0.32 : 0.34;
      // Light mode needs an opaque, light painting bed. A mid-grey bed would
      // leave no single text colour that clears both the bare page and painting.
      const bed = mixRgb(surface, [255, 255, 255], 0.7);
      paintingLayer = {
        opacity,
        brightness: clamp(236 / Math.max(1, encodedByte(lightPeak)), 1, 4),
        saturation: 1.22,
        blurPx,
        bed: hex(bed),
        blend: "lighten",
      };
      paintingGround = bed;
    }
  }

  const boost = paintingLayer ? M.cloud.paintBoost : 1;
  const [aa, ab] = polar(gradeC * M.cloud.art, gradeH);
  const [ha, hb] = polar(M.cloud.hour * M.cloud.cf[hour] * boost, M.cloud.hue[hour]);
  const wash = toRgb(clamp(sL + M.cloud.lift[hour], 0.03, 0.995), aa + ha, ab + hb);
  // Bare page, both cloud peaks, panel ground, and measured painting grounds.
  const grounds: RGB[] = [
    surface,
    overRgb(wash, surface, M.cloud.alpha[0]),
    overRgb(wash, surface, M.cloud.alpha[1]),
    well,
  ];
  if (paintingGround) {
    grounds.push(paintingGround, overRgb(wash, paintingGround, M.cloud.alpha[0]));
  }
  const far = grounds.reduce((a, b) =>
    mode === "dark"
      ? relativeLuminance(b) > relativeLuminance(a)
        ? b
        : a
      : relativeLuminance(b) < relativeLuminance(a)
        ? b
        : a,
  );
  const ink = guarantee(M.ink, ...polar(0.01, pageHue), far, 8.5, M.dir);
  const soft = guarantee(M.soft, ...polar(0.012, pageHue), far, 5.0, M.dir);
  const faint = guarantee(M.faint, ...polar(0.012, pageHue), far, 4.5, M.dir);
  const apart = Math.min(Math.abs(pageHue - M.accentH), 360 - Math.abs(pageHue - M.accentH));
  const accent = guarantee(M.accentL, ...polar(M.accentC, M.accentH), far, apart < 45 ? 5.6 : 4.6, M.dir);
  const darkInk: RGB = [26, 18, 10];
  const lightInk: RGB = [253, 249, 243];
  const onAccent = contrastRatio(accent, darkInk) >= contrastRatio(accent, lightInk) ? darkInk : lightInk;
  const hues = HUES[mode].map((c) => {
    const gap = Math.abs(pageHue - c.H);
    return guarantee(c.L, ...polar(c.C, c.H), far, Math.min(gap, 360 - gap) < 45 ? 6.0 : 5.4, M.dir);
  });
  const [[L1x, L1y, L1w, L1h], [L2x, L2y, L2w, L2h]] = LIGHT[hour];
  const vars: Record<string, string> = {
    "--bg": hex(surface),
    "--panel": hex(well),
    "--raised": hex(raised),
    "--raise-2": hex(raised),
    "--ink": hex(ink),
    "--prose": hex(ink),
    "--muted": hex(soft),
    "--faint": hex(faint),
    "--line": hex(mixRgb(ink, surface, mode === "dark" ? 0.16 : 0.22)),
    "--line-strong": hex(mixRgb(ink, surface, mode === "dark" ? 0.3 : 0.38)),
    "--amber": hex(accent),
    "--amber-bright": hex(accent),
    "--amber-dark": hex(mixRgb(accent, surface, 0.6)),
    "--on-amber": hex(onAccent),
    "--say": hex(accent),
    "--spk1": hex(hues[0] ?? accent),
    "--spk2": hex(hues[1] ?? accent),
    "--spk3": hex(hues[2] ?? accent),
    "--speech": hex(hues[3] ?? accent),
    "--spk4": hex(hues[3] ?? accent),
    "--sage": hex(hues[4] ?? accent),
    "--miss": hex(hues[5] ?? accent),
    "--wash-a": rgba(wash, M.cloud.alpha[0]),
    "--wash-b": rgba(wash, M.cloud.alpha[1]),
    "--wash-x1": `${L1x}%`,
    "--wash-y1": `${L1y}%`,
    "--wash-w1": `${L1w}%`,
    "--wash-h1": `${L1h}%`,
    "--wash-x2": `${L2x}%`,
    "--wash-y2": `${L2y}%`,
    "--wash-w2": `${L2w}%`,
    "--wash-h2": `${L2h}%`,
  };
  const minAcross = (color: RGB) => Math.min(...grounds.map((g) => contrastRatio(color, g)));
  const audit: ToneAudit = {
    ink: minAcross(ink),
    soft: minAcross(soft),
    faint: minAcross(faint),
    accent: minAcross(accent),
    voices: Math.min(...hues.map(minAcross)),
  };
  return { mode, hour, vars, audit, paintingLayer };
}
