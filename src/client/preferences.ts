import { THEME_PREFERENCES, type ThemePreference } from "./reader/tone.ts";

// Device-local Look preferences. Stored in localStorage under tavola:prefs:v1
// through storage.ts, with the theme mirrored to the CP3 key tavola:look-theme.
// No campaign or save-version field is involved. Pure module: no DOM, no React.

export type MotionPreference = "match" | "on";
export type TextSizePreference = "standard" | "large";
export type PaintPreference = "off" | "sharp" | "light" | "medium" | "heavy";

export const LOOK_PREFS_STORAGE_KEY = "tavola:prefs:v1";

export const PAINT_PREFERENCES: readonly PaintPreference[] = ["off", "sharp", "light", "medium", "heavy"];
export const PAINT_HINT_TEXT: Record<PaintPreference, string> = {
  off: "No painting. The page keeps the place's colours.",
  sharp: "The painting, faint and in focus.",
  light: "The painting, faint and slightly blurred.",
  medium: "Only the painting's shapes and light.",
  heavy: "Only its colour and glow.",
};

export interface LookPreferences {
  theme: ThemePreference;
  art: boolean;
  paint: PaintPreference;
  textSize: TextSizePreference;
  ideasHidden: boolean;
  playNotes: boolean;
  hints: boolean;
  motion: MotionPreference;
}

declare const __TAVOLA_PACKAGE_VERSION__: string | undefined;

export function runtimePackageVersion(): string {
  return typeof __TAVOLA_PACKAGE_VERSION__ === "string" ? __TAVOLA_PACKAGE_VERSION__ : "0.3.0";
}

// Binding build default: prerelease builds (-beta, -alpha, -rc) show Play notes
// by default, public releases hide them by default. The player can override it.
export function defaultPlayNotesForVersion(version: string): boolean {
  if (typeof version !== "string") return false;
  return version.includes("-beta") || version.includes("-alpha") || version.includes("-rc");
}

export function defaultLookPreferences(packageVersion: string): LookPreferences {
  return {
    theme: "dark",
    art: true,
    paint: "light",
    textSize: "standard",
    ideasHidden: false,
    playNotes: defaultPlayNotesForVersion(packageVersion),
    hints: true,
    motion: "match",
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isThemePreference(value: unknown): value is ThemePreference {
  return typeof value === "string" && (THEME_PREFERENCES as readonly string[]).includes(value);
}

function isPaintPreference(value: unknown): value is PaintPreference {
  return typeof value === "string" && (PAINT_PREFERENCES as readonly string[]).includes(value);
}

// Whitelist normalization. Unknown keys are ignored. Only "match" and "on" are
// valid motion values: an older saved "off" reads as "match" (Match Marinara).
export function normalizeLookPreferences(
  raw: unknown,
  legacyThemeRaw: string | null,
  packageVersion: string,
): LookPreferences {
  const base = defaultLookPreferences(packageVersion);
  const obj = isRecord(raw) ? raw : null;
  const legacyTheme = isThemePreference(legacyThemeRaw) ? legacyThemeRaw : null;
  if (!obj) {
    return {
      ...base,
      theme: legacyTheme ?? base.theme,
    };
  }
  return {
    theme: isThemePreference(obj.theme) ? obj.theme : (legacyTheme ?? base.theme),
    art: typeof obj.art === "boolean" ? obj.art : base.art,
    paint: isPaintPreference(obj.paint) ? obj.paint : base.paint,
    textSize: obj.textSize === "large" ? "large" : "standard",
    ideasHidden: typeof obj.ideasHidden === "boolean" ? obj.ideasHidden : base.ideasHidden,
    playNotes: typeof obj.playNotes === "boolean" ? obj.playNotes : base.playNotes,
    hints: typeof obj.hints === "boolean" ? obj.hints : base.hints,
    motion: obj.motion === "on" ? "on" : "match",
  };
}

export function parseLookPreferences(
  raw: string | null,
  legacyThemeRaw: string | null,
  packageVersion: string,
): LookPreferences {
  if (!raw) return normalizeLookPreferences(null, legacyThemeRaw, packageVersion);
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return normalizeLookPreferences(null, legacyThemeRaw, packageVersion);
  }
  return normalizeLookPreferences(parsed, legacyThemeRaw, packageVersion);
}

export function serializeLookPreferences(prefs: LookPreferences, packageVersion: string): string {
  const clean = normalizeLookPreferences(prefs, null, packageVersion);
  return JSON.stringify({
    theme: clean.theme,
    art: clean.art,
    paint: clean.paint,
    textSize: clean.textSize,
    ideasHidden: clean.ideasHidden,
    playNotes: clean.playNotes,
    hints: clean.hints,
    motion: clean.motion,
  });
}

// Ideas open state lives in React state per head and starts collapsed, matching
// CP4/CP5 semantics. Only ideasHidden is durable. The Ideas summary click is the
// control that flips both. Scroll never changes open state or ideasHidden.
export function ideasToggleResult(currentOpen: boolean): {
  open: boolean;
  ideasHidden: boolean;
} {
  const open = !currentOpen;
  return { open, ideasHidden: !open };
}
