import { codePointLength, codePointsAtMost, truncateCodePoints } from "./canonical.ts";
import { RAW_OUTPUT_LIMITS } from "./limits.ts";

// Bounded model-text helpers. Model prose is measured in Unicode code points
// for field limits and in UTF-16 units only for prompt budgets.

function isWhitespaceCodePoint(value: string, index: number): boolean {
  const code = value.codePointAt(index);
  if (code === undefined) return false;
  return /\s/u.test(String.fromCodePoint(code));
}

function codePointWidthAt(value: string, index: number): number {
  const code = value.charCodeAt(index);
  if (code >= 0xd800 && code <= 0xdbff && index + 1 < value.length) {
    const next = value.charCodeAt(index + 1);
    if (next >= 0xdc00 && next <= 0xdfff) return 2;
  }
  return 1;
}

function truncateWordBoundaryRaw(value: string, maxCodePoints: number): string {
  if (codePointLength(value) <= maxCodePoints) return value;
  if (!(maxCodePoints > 0)) return "";
  let count = 0;
  let index = 0;
  let lastWhitespaceEnd = -1;
  while (index < value.length && count < maxCodePoints) {
    const width = codePointWidthAt(value, index);
    if (isWhitespaceCodePoint(value, index)) lastWhitespaceEnd = index;
    index += width;
    count += 1;
  }
  if (lastWhitespaceEnd > 0) return value.slice(0, lastWhitespaceEnd).trimEnd();
  return truncateCodePoints(value, maxCodePoints);
}

const SENTENCE_END_PATTERN = /[.!?]+["'\u2019\u201d)\]]*(?=\s|$)/gu;

// Return the string index just past the last sentence end within the code-point
// limit, or 0 when the text has no sentence end in range.
function lastSentenceEndWithin(value: string, maxCodePoints: number): number {
  const limit = truncateCodePoints(value, maxCodePoints).length;
  if (limit === 0) return 0;
  const pattern = new RegExp(SENTENCE_END_PATTERN.source, "gu");
  let end = 0;
  for (let match = pattern.exec(value); match !== null; match = pattern.exec(value)) {
    const matchEnd = match.index + match[0].length;
    if (matchEnd > limit) break;
    end = matchEnd;
  }
  return end;
}

// Cut text at the last sentence end at or under the code-point limit. Returns
// null when the text has no sentence end in range.
export function cutModelTextAtSentenceEnd(value: string, maxCodePoints: number): string | null {
  if (!(maxCodePoints > 0)) return null;
  const sentenceEnd = lastSentenceEndWithin(value, maxCodePoints);
  if (sentenceEnd <= 0) return null;
  const cut = value.slice(0, sentenceEnd).trimEnd();
  return cut.length > 0 ? cut : null;
}

function trimTrailingPunctuation(value: string): string {
  return value.replace(/[\s.,;:!?…\-]+$/u, "");
}

// Cut text at the last word boundary at or under the code-point limit, then
// trim trailing punctuation and spaces. Returns null when the text has no word
// boundary in range or nothing usable remains.
export function cutModelTextAtWordBoundary(value: string, maxCodePoints: number): string | null {
  if (!(maxCodePoints > 0)) return null;
  const points = Array.from(value);
  let boundary = -1;
  for (let index = Math.min(maxCodePoints, points.length - 1); index >= 0; index -= 1) {
    if (/\s/u.test(points[index] ?? "")) {
      boundary = index;
      break;
    }
  }
  if (boundary <= 0) return null;
  const cut = trimTrailingPunctuation(points.slice(0, boundary).join(""));
  return cut.length > 0 ? cut : null;
}

// Cut overlong model prose at the last sentence end at or under the limit,
// else at the last word boundary. Returns null when nothing usable remains.
export function cutModelText(value: string, maxCodePoints: number): string | null {
  if (codePointLength(value) <= maxCodePoints) return value;
  const sentenceCut = cutModelTextAtSentenceEnd(value, maxCodePoints);
  if (sentenceCut !== null) return sentenceCut;
  return cutModelTextAtWordBoundary(value, maxCodePoints);
}

// Truncate overlong model text at the last sentence end within the code-point
// limit. Without a sentence end, cut at a word boundary and add an ellipsis
// within the limit. A single overlong token is hard-cut before the ellipsis.
export function truncateModelText(value: string, maxCodePoints: number): string {
  if (codePointLength(value) <= maxCodePoints) return value;
  if (!(maxCodePoints > 0)) return "";
  const sentenceEnd = lastSentenceEndWithin(value, maxCodePoints);
  if (sentenceEnd > 0) return value.slice(0, sentenceEnd).trimEnd();
  const cut = truncateWordBoundaryRaw(value, maxCodePoints - 1);
  return `${cut.trimEnd()}…`;
}

export function trimAndTruncateModelText(value: string, maxCodePoints: number): string {
  return truncateModelText(value.trim(), maxCodePoints);
}

// Bounds one raw model response for GM-only debug storage. The marker is part
// of the stored code-point cap, so the stored text never exceeds the cap.
export function boundRawOutputText(value: string): { text: string; truncated: boolean } {
  if (codePointsAtMost(value, RAW_OUTPUT_LIMITS.maxCodePoints)) {
    return { text: value, truncated: false };
  }
  const markerPoints = codePointLength(RAW_OUTPUT_LIMITS.marker);
  const keep = Math.max(0, RAW_OUTPUT_LIMITS.maxCodePoints - markerPoints);
  return {
    text: `${truncateCodePoints(value, keep)}${RAW_OUTPUT_LIMITS.marker}`,
    truncated: true,
  };
}

export function normalizeEnumToken(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim().toLowerCase();
  if (trimmed.length === 0) return null;
  return trimmed.replace(/[\s-]+/gu, "_");
}

export const QUEST_STATUS_ALIASES: Readonly<Record<string, string>> = Object.freeze({
  offered: "offered",
  available: "offered",
  pending: "offered",
  active: "active",
  accepted: "active",
  in_progress: "active",
  ongoing: "active",
  started: "active",
  open: "active",
  taken: "active",
  resolved: "resolved",
  complete: "resolved",
  completed: "resolved",
  done: "resolved",
  finished: "resolved",
  succeeded: "resolved",
  success: "resolved",
  failed: "failed",
  fail: "failed",
  lost: "failed",
  abandoned: "abandoned",
  dropped: "abandoned",
  declined: "abandoned",
  cancelled: "abandoned",
  canceled: "abandoned",
  refused: "abandoned",
  forfeited: "abandoned",
});

export const PRESSURE_STATUS_ALIASES: Readonly<Record<string, string>> = Object.freeze({
  active: "active",
  dormant: "dormant",
  paused: "dormant",
  inactive: "dormant",
  resolved: "resolved",
  finished: "resolved",
  done: "resolved",
});

export const FACT_OP_ALIASES: Readonly<Record<string, string>> = Object.freeze({
  add: "add",
  create: "add",
  new: "add",
  close: "close",
  remove: "close",
  delete: "close",
  resolve: "close",
  resolved: "close",
  end: "close",
  expire: "close",
});

export function normalizeQuestStatus(value: unknown): string | null {
  const token = normalizeEnumToken(value);
  if (token === null) return null;
  return QUEST_STATUS_ALIASES[token] ?? null;
}

export function normalizePressureStatus(value: unknown): string | null {
  const token = normalizeEnumToken(value);
  if (token === null) return null;
  return PRESSURE_STATUS_ALIASES[token] ?? null;
}

export function normalizeFactOp(value: unknown): string | null {
  const token = normalizeEnumToken(value);
  if (token === null) return null;
  return FACT_OP_ALIASES[token] ?? null;
}

export function normalizeKindToken(value: unknown): string | null {
  return normalizeEnumToken(value);
}

export function isPlayerReference(value: unknown, playerName?: string | null): boolean {
  if (typeof value !== "string") return false;
  const trimmed = value.trim().toLowerCase();
  if (trimmed === "player" || trimmed === "pc" || trimmed === "you") return true;
  if (typeof playerName !== "string") return false;
  const name = playerName.trim().toLowerCase();
  return name.length > 0 && trimmed === name;
}

const QUOTE_PAIRS: ReadonlyArray<readonly [string, string]> = [
  ['"', '"'],
  ["'", "'"],
  ["\u201c", "\u201d"],
  ["\u2018", "\u2019"],
];

// Strip one wrapping quote pair from Say text. A command such as Ask or Tell
// is converted to a Do Idea by the caller.
export function stripOneWrappingQuotePair(value: string): string {
  const trimmed = value.trim();
  for (const [open, close] of QUOTE_PAIRS) {
    if (trimmed.length >= 2 && trimmed.startsWith(open) && trimmed.endsWith(close)) {
      return trimmed.slice(open.length, trimmed.length - close.length).trim();
    }
  }
  return trimmed;
}

export function isSayCommand(value: string): boolean {
  const trimmed = value.trim();
  return /^(?:ask|tell|say)\s/iu.test(trimmed);
}
