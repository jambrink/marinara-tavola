import { truncateCodePoints } from "./canonical.ts";
import { NPC_ID_PATTERN, SPEAKER_LABEL_LIMITS } from "./limits.ts";
import {
  CHILD_SAFETY_RULE,
  estimatePromptTokens,
  promptTokenBudget,
  type PromptMessage,
  type PromptTokenBudgetModel,
} from "./prompt-base.ts";
import { isInactiveNpcStatus } from "./world.ts";

// Production speaker labels: one deterministic quote scanner, one candidate
// builder, one prompt builder with a single optional cut, and one strict
// response parser. The scanner owns quote spans for prompt construction,
// response validation, stored-label validation, and backup cross-checks, so
// those paths can never disagree about q numbering. Only response.prose is
// ever scanned; the separately displayed player Say echo is not part of it.
//
// A scanner change that can renumber or change spans requires the shared
// save-version bump, because stored ready rows pin q numbers to this scan.

export interface QuoteSpan {
  // One-based quote number in ascending source order across both quote styles.
  q: number;
  // UTF-16 index of the opening quote character.
  start: number;
  // UTF-16 index one past the closing quote character.
  end: number;
}

export type QuoteScanResult = { ok: true; spans: QuoteSpan[] } | { ok: false; code: "unsupported_quotes" };

const STRAIGHT_QUOTE = '"';
const CURLY_OPEN = "\u201C";
const CURLY_CLOSE = "\u201D";

function isUnicodeWordChar(character: string | undefined): boolean {
  return character !== undefined && /[\p{L}\p{N}]/u.test(character);
}

// One deterministic left-to-right pass over UTF-16 indices. Straight "..." and
// curly “...” pairs both produce spans, numbered q1..qN in one ascending
// source-order sequence, so separate pairs of different styles in one Turn
// number normally. Apostrophes and single quotes (' ‘ ’) are never delimiters;
// note the curly apostrophe ’ (U+2019) is distinct from the closing curly
// double quote ” (U+201D).
//
// The scan fails the whole Turn closed with unsupported_quotes on: a stray
// closing curly quote, a cross-style quote character inside an open span, a
// newline before the span closes (novel-style speeches that carry an opening
// quote across paragraphs), an empty pair, an unclosed span at end of input,
// and nested same-style double quotes. Nested straight quotes are not fully
// decidable from delimiters alone, so a conservative documented heuristic
// applies: while a straight span is open, a '"' whose previous character is
// whitespace and whose next character is a letter or digit is treated as a
// nested opening and fails the scan. Normal closing quotes are followed by
// whitespace, punctuation, or end of input, not letters, so ordinary dialogue
// passes while "outer "inner" end" fails. Balanced nested straight quotes with
// a space after the inner opening quote parse as two adjacent pairs; that
// residual ambiguity is accepted and pinned by tests.
export function scanQuoteSpans(prose: string): QuoteScanResult {
  const spans: QuoteSpan[] = [];
  let open: "straight" | "curly" | null = null;
  let openStart = 0;
  for (let index = 0; index < prose.length; index += 1) {
    const character = prose[index];
    if (open === null) {
      if (character === STRAIGHT_QUOTE) {
        open = "straight";
        openStart = index;
      } else if (character === CURLY_OPEN) {
        open = "curly";
        openStart = index;
      } else if (character === CURLY_CLOSE) {
        return { ok: false, code: "unsupported_quotes" };
      }
      continue;
    }
    if (character === "\n") {
      // A quote span never crosses a paragraph break.
      return { ok: false, code: "unsupported_quotes" };
    }
    if (open === "straight") {
      if (character === CURLY_OPEN || character === CURLY_CLOSE) {
        return { ok: false, code: "unsupported_quotes" };
      }
      if (character === STRAIGHT_QUOTE) {
        const previous = index > 0 ? prose[index - 1] : undefined;
        const next = index + 1 < prose.length ? prose[index + 1] : undefined;
        const nestedOpen = previous !== undefined && /\s/u.test(previous) && isUnicodeWordChar(next);
        if (nestedOpen) return { ok: false, code: "unsupported_quotes" };
        if (index === openStart + 1) return { ok: false, code: "unsupported_quotes" };
        spans.push({ q: spans.length + 1, start: openStart, end: index + 1 });
        open = null;
      }
      continue;
    }
    // open === "curly"
    if (character === STRAIGHT_QUOTE || character === CURLY_OPEN) {
      // A straight quote or a nested curly opening inside a curly span is
      // unsupported; curly speech never contains either.
      return { ok: false, code: "unsupported_quotes" };
    }
    if (character === CURLY_CLOSE) {
      if (index === openStart + 1) return { ok: false, code: "unsupported_quotes" };
      spans.push({ q: spans.length + 1, start: openStart, end: index + 1 });
      open = null;
    }
  }
  if (open !== null) return { ok: false, code: "unsupported_quotes" };
  return { ok: true, spans };
}

// Builds the temporary prompt copy with a ⟦qN⟧ marker immediately before each
// opening quote. Stored prose never changes; only this copy carries markers.
export function markProseWithQuoteMarkers(prose: string, spans: readonly QuoteSpan[]): string {
  let marked = "";
  let lastPosition = 0;
  for (const span of spans) {
    marked += prose.slice(lastPosition, span.start);
    marked += `\u27E6q${span.q}\u27E7`;
    lastPosition = span.start;
  }
  marked += prose.slice(lastPosition);
  return marked;
}

export type SpeakerCandidateSource = "present" | "named-near" | "named-in-prose";

export interface SpeakerCandidate {
  id: string;
  name: string;
  source: SpeakerCandidateSource;
}

// Minimal structural input for the candidate builder. Both the full world
// snapshot and the public snapshot view satisfy it, and the type guarantees
// the builder never reads wants, summaries, knows, plans, pressures, or any
// other hidden field: candidate lines contain only id, bounded name, and an
// optional source tag.
export interface SpeakerCandidateNpcInput {
  id: string;
  name: string;
  knownToPlayer: boolean;
  status: string;
}

export interface SpeakerCandidateSnapshotInput {
  npcs: readonly SpeakerCandidateNpcInput[];
  scene: { presentIds: readonly string[] };
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

// Whole-word, case-insensitive occurrences of the full NPC name. Boundaries
// use Unicode letter/number classes so a name next to punctuation still
// matches and a shared first name does not match a different person.
export function findNameMatchStarts(name: string, text: string): number[] {
  if (name.length === 0 || text.length === 0) return [];
  const pattern = new RegExp(escapeRegExp(name), "giu");
  const starts: number[] = [];
  for (const match of text.matchAll(pattern)) {
    const index = match.index;
    const before = index > 0 ? text[index - 1] : undefined;
    const afterIndex = index + match[0].length;
    const after = afterIndex < text.length ? text[afterIndex] : undefined;
    if (!isUnicodeWordChar(before) && !isUnicodeWordChar(after)) starts.push(index);
  }
  return starts;
}

export const SPEAKER_PUBLIC_LABEL_YOU = "You";
export const SPEAKER_PUBLIC_LABEL_NOT_SURE = "Not sure";
export const SPEAKER_PUBLIC_LABEL_NOT_SPOKEN = "Not spoken";

// Public display text for an already-masked speaker token. A known NPC id maps
// to its name in that Turn's projection; hidden, unknown, and non-NPC tokens
// never expose an id or an unlearned name.
export function publicSpeakerLabelText(
  speaker: string,
  npcs: readonly { id: string; name: string; knownToPlayer: boolean }[],
): string {
  if (speaker === "you") return SPEAKER_PUBLIC_LABEL_YOU;
  if (speaker === "narration") return SPEAKER_PUBLIC_LABEL_NOT_SPOKEN;
  if (speaker.startsWith("npc:")) {
    const npc = npcs.find((entry) => entry.id === speaker);
    if (npc !== undefined && npc.knownToPlayer === true) return npc.name;
    return SPEAKER_PUBLIC_LABEL_NOT_SURE;
  }
  return SPEAKER_PUBLIC_LABEL_NOT_SURE;
}

function compareNpcIds(left: string, right: string): number {
  // Deterministic ascending NPC id order, numeric within the npc:N space.
  const leftNumber = Number(left.slice(4));
  const rightNumber = Number(right.slice(4));
  if (Number.isFinite(leftNumber) && Number.isFinite(rightNumber) && leftNumber !== rightNumber) {
    return leftNumber - rightNumber;
  }
  return left < right ? -1 : left > right ? 1 : 0;
}

// Builds the closed candidate list from committed stateAfter: every present
// active NPC, then active NPCs whose full name matches near a quote span
// (within the named-near radius of any span), then active NPCs named elsewhere
// in the prose. Present wins over named for the same NPC. Ties break by
// ascending NPC id. Inactive (non-active) NPCs are never candidates. Names are
// bounded to 80 code points. The proximity rule follows the measured lab
// semantics: a name match inside the radius window around any quote span tags
// the candidate named-near.
export function buildSpeakerCandidates(
  snapshot: SpeakerCandidateSnapshotInput,
  prose: string,
  spans: readonly QuoteSpan[],
): SpeakerCandidate[] {
  const presentIds = new Set(snapshot.scene.presentIds);
  const radius = SPEAKER_LABEL_LIMITS.namedNearRadiusUtf16;
  const present: SpeakerCandidate[] = [];
  const namedNear: SpeakerCandidate[] = [];
  const namedInProse: SpeakerCandidate[] = [];
  for (const npc of snapshot.npcs) {
    if (!NPC_ID_PATTERN.test(npc.id)) continue;
    if (isInactiveNpcStatus(npc.status)) continue;
    const name = truncateCodePoints(npc.name, SPEAKER_LABEL_LIMITS.candidateNameCodePointsMax);
    if (presentIds.has(npc.id)) {
      present.push({ id: npc.id, name, source: "present" });
      continue;
    }
    const starts = findNameMatchStarts(npc.name, prose);
    if (starts.length === 0) continue;
    const near = starts.some((start) =>
      spans.some((span) => start >= span.start - radius && start <= span.end + radius),
    );
    if (near) namedNear.push({ id: npc.id, name, source: "named-near" });
    else namedInProse.push({ id: npc.id, name, source: "named-in-prose" });
  }
  present.sort((left, right) => compareNpcIds(left.id, right.id));
  namedNear.sort((left, right) => compareNpcIds(left.id, right.id));
  namedInProse.sort((left, right) => compareNpcIds(left.id, right.id));
  return [...present, ...namedNear, ...namedInProse];
}

// The mood vocabulary keeps the measured lab response shape for comparability.
// The strict parser requires a non-empty mood but ignores its content, and only
// the speaker is validated and stored.
export const SPEAKER_MOOD_VOCABULARY = [
  "neutral",
  "happy",
  "sad",
  "angry",
  "surprised",
  "scared",
  "embarrassed",
  "love",
  "thinking",
  "laughing",
  "worried",
  "disgusted",
  "smirk",
  "crying",
  "determined",
  "hurt",
] as const;

// Unique opening for classifiers: it starts with none of the existing prompt
// needles and contains none of them anywhere.
export const SPEAKER_SYSTEM_OPENING = "You attribute quoted dialogue to speakers.";

// One system message for the speaker call. It ends with the fixed
// child-safety rule exactly once as its last line, like every other system
// message. The wording keeps the measured lab instructions faithful; the lab
// measured a single user message, so held-out qualification must run this
// production system+user split before release.
export const SPEAKER_SYSTEM_TEXT = `${SPEAKER_SYSTEM_OPENING} A story turn follows in the user message, and every double-quoted span in it carries a marker like \u27E6q1\u27E7 before its opening quote. Label each marked quote with its speaker and its mood. Answer with one plain-text line per marked quote in the form qN: speaker, mood and no other text. Choose each speaker only from the closed list in the user message: a listed npc id, you, ?, or narration. Never invent a speaker and never explain a choice. Give every marker exactly one line, from the first marker to the last. The mood word never changes the speaker choice.\n${CHILD_SAFETY_RULE}`;

export interface SpeakerPromptInput {
  prose: string;
  spans: readonly QuoteSpan[];
  candidates: readonly SpeakerCandidate[];
}

// One system message plus one user message holding every candidate line, the
// whole marked prose, and the answer contract. The prompt speaker tokens are
// the candidate npc ids, you, ? (unknown or not listed), and narration.
export function buildSpeakerMessages(
  input: SpeakerPromptInput,
  options: { includeSourceTags?: boolean } = {},
): PromptMessage[] {
  const includeSourceTags = options.includeSourceTags ?? true;
  const lines: string[] = [];
  lines.push("Speakers:");
  lines.push("  you = the player character");
  for (const candidate of input.candidates) {
    const tag =
      !includeSourceTags || candidate.source === "present"
        ? ""
        : candidate.source === "named-near"
          ? " (named near)"
          : " (named in prose)";
    lines.push(`  ${candidate.id} = ${candidate.name}${tag}`);
  }
  lines.push("  ? = unknown or not listed");
  lines.push("  narration = quoted text that is not speech (e.g. written text, signs)");
  lines.push("");
  lines.push(`Moods: ${SPEAKER_MOOD_VOCABULARY.join(" ")}`);
  lines.push("");
  lines.push("Story turn:");
  lines.push(markProseWithQuoteMarkers(input.prose, input.spans));
  lines.push("");
  lines.push("Answer one line per marked quote: qN: speaker, mood");
  lines.push("Example: q1: npc:3, angry");
  return [
    { role: "system", content: SPEAKER_SYSTEM_TEXT },
    { role: "user", content: lines.join("\n") },
  ];
}

export type SpeakerFitResult =
  | { ok: true; messages: PromptMessage[]; tokens: number; budget: number; cuts: string[] }
  | { ok: false; code: "prompt_capacity"; tokens: number; budget: number; cuts: string[] };

// Fits the speaker prompt against the local deterministic budget for the
// model. The only optional cut removes candidate source tags; every candidate
// id and name, their priority order, the complete prose, and every quote
// marker always stay. When the core still exceeds the budget the result is
// prompt_capacity before any provider call: candidates, prose, and markers are
// never cut to make the prompt fit. The host fitContext gate runs afterwards
// in the generator and can still refuse.
export function fitSpeakerMessages(
  model: PromptTokenBudgetModel,
  input: SpeakerPromptInput,
): SpeakerFitResult {
  const budget = promptTokenBudget(model, SPEAKER_LABEL_LIMITS.outputTokenCap);
  const cuts: string[] = [];
  let messages = buildSpeakerMessages(input, { includeSourceTags: true });
  let tokens = estimatePromptTokens(messages);
  if (tokens > budget) {
    cuts.push("speaker:drop_candidate_tags");
    messages = buildSpeakerMessages(input, { includeSourceTags: false });
    tokens = estimatePromptTokens(messages);
  }
  if (tokens > budget) {
    return { ok: false, code: "prompt_capacity", tokens, budget, cuts };
  }
  return { ok: true, messages, tokens, budget, cuts };
}

export interface SpeakerParsedRow {
  q: number;
  speaker: string;
}

export type SpeakerParseResult =
  { ok: true; rows: SpeakerParsedRow[] } | { ok: false; code: "invalid_response" };

const SPEAKER_LINE_PATTERN = /^q(\d+):\s*([^,]+),\s*(.+)$/iu;

// Normalizes one reply speaker token to its canonical stored form. you, ?,
// unknown, and narration match case-insensitively; ? and unknown both store as
// unknown. An npc id must match a fresh candidate id exactly, case
// sensitively: there is no name matching and no fuzzy fallback, so an invented
// or unlisted speaker fails the whole result.
function normalizeSpeakerToken(raw: string, candidateIds: ReadonlySet<string>): string | null {
  const lowered = raw.toLowerCase();
  if (lowered === "you") return "you";
  if (lowered === "?" || lowered === "unknown") return "unknown";
  if (lowered === "narration") return "narration";
  if (candidateIds.has(raw)) return raw;
  return null;
}

// Strict all-or-nothing parser for the qN: speaker, mood line contract. Every
// non-blank line must match the row shape with a non-empty mood; the parsed q
// set must equal exactly 1..quoteCount with no duplicates, extras, or
// out-of-range rows; every speaker must be in the closed set. Any failure
// invalidates the whole reply. Blank lines are ignored.
export function parseSpeakerResponse(
  text: string,
  candidateIds: readonly string[],
  quoteCount: number,
): SpeakerParseResult {
  const candidateSet = new Set(candidateIds);
  const rows = new Map<number, string>();
  for (const rawLine of text.split("\n")) {
    const line = rawLine.trim();
    if (line.length === 0) continue;
    const match = SPEAKER_LINE_PATTERN.exec(line);
    if (match === null) return { ok: false, code: "invalid_response" };
    const qRaw = match[1];
    const speakerRaw = match[2];
    const moodRaw = match[3];
    if (qRaw === undefined || speakerRaw === undefined || moodRaw === undefined) {
      return { ok: false, code: "invalid_response" };
    }
    const q = Number(qRaw);
    if (!Number.isInteger(q) || q < 1 || q > quoteCount) {
      return { ok: false, code: "invalid_response" };
    }
    if (rows.has(q)) return { ok: false, code: "invalid_response" };
    if (moodRaw.trim().length === 0) return { ok: false, code: "invalid_response" };
    const speaker = normalizeSpeakerToken(speakerRaw.trim(), candidateSet);
    if (speaker === null) return { ok: false, code: "invalid_response" };
    rows.set(q, speaker);
  }
  if (rows.size !== quoteCount) return { ok: false, code: "invalid_response" };
  const ordered = [...rows.entries()].sort((left, right) => left[0] - right[0]);
  return { ok: true, rows: ordered.map(([q, speaker]) => ({ q, speaker })) };
}

// True when stored ready rows cover exactly q1..qN for the given span count.
// Structural validation already enforces strictly ascending unique positive
// quote numbers, so length plus per-index equality is an exact coverage check.
export function speakerRowsCoverSpans(quotes: readonly { q: number }[], spanCount: number): boolean {
  if (quotes.length !== spanCount) return false;
  for (let index = 0; index < quotes.length; index += 1) {
    const row = quotes[index];
    if (row === undefined || row.q !== index + 1) return false;
  }
  return true;
}
