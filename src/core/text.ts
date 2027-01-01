import { codePointLength, codePointsAtMost, truncateCodePoints } from "./canonical.ts";
import { RAW_OUTPUT_LIMITS } from "./limits.ts";

// Bounded model-text helpers. Model prose is measured in Unicode code points
// for field limits and in UTF-16 units only for prompt budgets.

// Escape a literal string so it can be placed inside a regular expression.
export function escapePatternText(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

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
  if (lastWhitespaceEnd > 0) {
    const sliced = value.slice(0, lastWhitespaceEnd).trimEnd();
    const balanced = trimDanglingOpening(sliced);
    return balanced.length > 0 ? balanced : sliced;
  }
  return truncateCodePoints(value, maxCodePoints);
}

const SENTENCE_END_PATTERN = /[.!?]+["'\u2019\u201d)\]]*(?=\s|$)/gu;

// Case-sensitive abbreviations and initials that do not end a sentence.
const SENTENCE_ABBREVIATIONS = new Set([
  "Mr",
  "Mrs",
  "Ms",
  "Dr",
  "St",
  "Mt",
  "No",
  "Lt",
  "Capt",
  "Sgt",
  "Jr",
  "Sr",
  "vs",
  "etc",
]);

function isSentenceAbbreviation(value: string, matchIndex: number, matchText: string): boolean {
  if (!matchText.startsWith(".")) return false;
  let start = matchIndex;
  while (start > 0 && /\p{L}/u.test(value[start - 1] ?? "")) start -= 1;
  const token = value.slice(start, matchIndex);
  if (token.length === 0) return false;
  if (token.length === 1 && /^\p{Lu}$/u.test(token)) return true;
  return SENTENCE_ABBREVIATIONS.has(token);
}

// Return the string index just past the first sentence end, or 0 when none.
export function firstModelTextSentenceEnd(value: string): number {
  const pattern = new RegExp(SENTENCE_END_PATTERN.source, "gu");
  for (let match = pattern.exec(value); match !== null; match = pattern.exec(value)) {
    if (isSentenceAbbreviation(value, match.index, match[0])) continue;
    return match.index + match[0].length;
  }
  return 0;
}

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
    if (isSentenceAbbreviation(value, match.index, match[0])) continue;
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

function trimTrailingPunctuation(value: string, keepSentencePunctuation: boolean): string {
  return keepSentencePunctuation ? value.replace(/[\s,;:\-]+$/u, "") : value.replace(/[\s.,;:!?…\-]+$/u, "");
}

// Trim a dangling opening bracket or quote and everything from it to the cut.
function trimDanglingOpening(value: string): string {
  const points = Array.from(value);
  const stack: { char: string; index: number }[] = [];
  const closers: Readonly<Record<string, string>> = {
    ")": "(",
    "]": "[",
    "}": "{",
    "\u201d": "\u201c",
    "\u2019": "\u2018",
  };
  for (let index = 0; index < points.length; index += 1) {
    const char = points[index] ?? "";
    if (char === "(" || char === "[" || char === "{" || char === "\u201c" || char === "\u2018") {
      stack.push({ char, index });
      continue;
    }
    const expected = closers[char];
    if (expected !== undefined) {
      const top = stack[stack.length - 1];
      if (top !== undefined && top.char === expected) stack.pop();
      continue;
    }
    if (char === '"') {
      const top = stack[stack.length - 1];
      if (top !== undefined && top.char === '"') stack.pop();
      else stack.push({ char, index });
      continue;
    }
    if (char === "'") {
      const top = stack[stack.length - 1];
      if (top !== undefined && top.char === "'") {
        stack.pop();
        continue;
      }
      const previous = points[index - 1] ?? "";
      if (!/[\p{L}\p{N}]/u.test(previous)) stack.push({ char, index });
    }
  }
  if (stack.length === 0) return value;
  return points
    .slice(0, stack[0]?.index ?? 0)
    .join("")
    .trimEnd();
}

export interface ModelTextCutOptions {
  keepSentencePunctuation?: boolean;
  // When set, a word cut that would land under this many code points moves
  // forward to the first word boundary at or above it, removing less text.
  minCodePoints?: number;
}

// Cut text at the last word boundary at or under the code-point limit, then
// trim trailing punctuation, spaces, and any dangling opening bracket or quote.
// A dangling opener at the start of the cut keeps the untrimmed word cut.
// Returns null when the text has no word boundary in range or nothing usable
// remains.
export function cutModelTextAtWordBoundary(
  value: string,
  maxCodePoints: number,
  options: ModelTextCutOptions = {},
): string | null {
  if (!(maxCodePoints > 0)) return null;
  const points = Array.from(value);
  const keepSentencePunctuation = options.keepSentencePunctuation === true;
  const buildCut = (boundary: number): string | null => {
    if (boundary <= 0) return null;
    const sliced = trimTrailingPunctuation(points.slice(0, boundary).join(""), keepSentencePunctuation);
    const balanced = trimDanglingOpening(sliced);
    const trimmed = trimTrailingPunctuation(balanced, keepSentencePunctuation);
    const cut = trimmed.length > 0 ? trimmed : sliced;
    return cut.length > 0 ? cut : null;
  };
  let boundary = -1;
  for (let index = Math.min(maxCodePoints, points.length - 1); index >= 0; index -= 1) {
    if (/\s/u.test(points[index] ?? "")) {
      boundary = index;
      break;
    }
  }
  const minCodePoints = Math.min(Math.max(0, options.minCodePoints ?? 0), maxCodePoints);
  if (minCodePoints > 0) {
    const downward = buildCut(boundary);
    if (downward !== null && codePointLength(downward) >= minCodePoints) return downward;
    for (let index = minCodePoints; index < points.length; index += 1) {
      if (!/\s/u.test(points[index] ?? "")) continue;
      const forward = buildCut(index);
      if (forward !== null && codePointLength(forward) >= minCodePoints) return forward;
    }
    return null;
  }
  if (boundary <= 0) return null;
  return buildCut(boundary);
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

const SAY_COMMAND_OPENER = /^(?:ask|tell|say)\s/iu;
const ADDRESSED_OPENER = /^(?:ask|tell)\s+(?:me|us)\b/iu;
const DIRECT_SPEECH_MARK = /[?:]/u;

// A Say Idea that starts with ask, tell, or say is only a command when it has
// no direct-speech mark. A question mark, a colon, or an ask or tell directed
// to me or us marks spoken words, so that text keeps the Say kind.
export function isSayCommand(value: string): boolean {
  const trimmed = value.trim();
  if (!SAY_COMMAND_OPENER.test(trimmed)) return false;
  if (DIRECT_SPEECH_MARK.test(trimmed)) return false;
  return !ADDRESSED_OPENER.test(trimmed);
}
