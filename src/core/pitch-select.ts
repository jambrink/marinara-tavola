import { codePointLength } from "./canonical.ts";

// Local selection for the four-candidate Planning Pitch slate. Pure text
// heuristics only: no I/O, no Node imports, and no model calls. After slate
// validation each candidate is compared with earlier saved opening pitches and
// the job chooses uniformly from the two least similar candidates. History
// text never leaves this module and is never sent to a model provider.

// The selector compares against the most recent distinct saved pitches.
export const PITCH_HISTORY_WINDOW_ENTRIES = 64;
export const PITCH_HISTORY_WORKING_SET_CODE_POINTS = 128_000;

// Pair score weights. Wording and name overlap share the score, so an exact
// reused name is strongly penalized even when the surrounding wording differs.
export const PITCH_WORDING_WEIGHT = 0.5;
export const PITCH_NAME_WEIGHT = 0.5;

const SELECTION_STOPWORDS = new Set([
  "a",
  "an",
  "and",
  "are",
  "as",
  "at",
  "be",
  "been",
  "but",
  "by",
  "can",
  "could",
  "did",
  "do",
  "does",
  "for",
  "from",
  "had",
  "has",
  "have",
  "he",
  "her",
  "him",
  "his",
  "i",
  "if",
  "in",
  "into",
  "is",
  "it",
  "its",
  "my",
  "no",
  "not",
  "of",
  "on",
  "or",
  "our",
  "she",
  "so",
  "than",
  "that",
  "the",
  "their",
  "them",
  "they",
  "this",
  "to",
  "was",
  "we",
  "were",
  "what",
  "when",
  "where",
  "which",
  "while",
  "who",
  "will",
  "with",
  "would",
  "you",
  "your",
  "after",
  "before",
  "over",
  "under",
  "again",
  "then",
  "there",
  "these",
  "those",
  "all",
  "any",
  "both",
  "each",
  "more",
  "most",
  "some",
  "such",
  "only",
  "own",
  "same",
  "too",
  "very",
  "just",
  "about",
]);

// Capitalized sentence-start words in setup prose are not setting names.
const SETUP_PROSE_STOPWORDS = new Set([
  "the",
  "a",
  "an",
  "this",
  "that",
  "these",
  "those",
  "in",
  "on",
  "at",
  "during",
  "after",
  "before",
  "when",
  "while",
  "because",
  "although",
  "though",
  "if",
  "it",
  "there",
  "here",
  "they",
  "he",
  "she",
  "we",
  "you",
  "i",
  "one",
  "some",
  "many",
  "most",
  "all",
  "each",
  "every",
  "no",
  "not",
  "everyone",
  "someone",
  "nothing",
  "something",
  "strange",
  "suddenly",
  "meanwhile",
  "later",
  "once",
  "long",
  "ago",
  "within",
  "across",
  "through",
  "under",
  "over",
  "outside",
  "inside",
  "near",
  "far",
  "amid",
  "between",
  "among",
  "from",
  "with",
  "without",
  "by",
  "for",
  "and",
  "or",
  "but",
  "as",
  "so",
  "yet",
  "then",
  "now",
  "today",
  "tonight",
  "tomorrow",
  "yesterday",
]);

export function normalizeSelectionText(text: string): string {
  return String(text ?? "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, " ")
    .trim();
}

function selectionTokens(text: string): string[] {
  const normalized = normalizeSelectionText(text);
  return normalized ? normalized.split(" ") : [];
}

function excludedSet(exclude: readonly string[]): Set<string> {
  return new Set(exclude.map((name) => normalizeSelectionText(name)).filter(Boolean));
}

function contentWords(text: string, exclude: readonly string[]): string[] {
  const excluded = excludedSet(exclude);
  return selectionTokens(text).filter(
    (word) => word.length > 2 && !SELECTION_STOPWORDS.has(word) && !excluded.has(word),
  );
}

function wordTriples(text: string, exclude: readonly string[]): Set<string> {
  const words = contentWords(text, exclude);
  const triples = new Set<string>();
  for (let index = 0; index + 3 <= words.length; index += 1) {
    triples.add(words.slice(index, index + 3).join(" "));
  }
  return triples;
}

function jaccard(left: ReadonlySet<string>, right: ReadonlySet<string>): number {
  if (left.size === 0 && right.size === 0) return 0;
  let shared = 0;
  for (const item of left) if (right.has(item)) shared += 1;
  return shared / (left.size + right.size - shared);
}

// Normalized content-word 3-gram Jaccard over the rendered pitch text.
export function pitchWordingSimilarity(
  candidate: string,
  historyEntry: string,
  exclude: readonly string[] = [],
): number {
  return jaccard(wordTriples(candidate, exclude), wordTriples(historyEntry, exclude));
}

// Only labeled pitch lines name people and places; Play, Directions, and
// bullet text are ignored so imperatives are not read as names. Place, Town,
// and Setting lines are honored for player-written pitches.
const NAME_LINE_PATTERN = /^(?:Start|Hook|Place|Town|Setting):/iu;
const CAPITALIZED_RUN_PATTERN = /[A-Z][A-Za-z'\u2019-]*(?:[ \t]+[A-Z][A-Za-z'\u2019-]*)*/gu;

// Proper-name features: capitalized names from the labeled lines, the final
// component of multiword person names as a surname feature, and town names
// where present. Setup-supplied names are excluded by the caller.
export function pitchNameFeatures(rendered: string, exclude: readonly string[] = []): Set<string> {
  const excluded = excludedSet(exclude);
  const features = new Set<string>();
  const add = (word: string): void => {
    const key = normalizeSelectionText(word);
    if (
      key.length >= 2 &&
      !SELECTION_STOPWORDS.has(key) &&
      !SETUP_PROSE_STOPWORDS.has(key) &&
      !excluded.has(key)
    ) {
      features.add(key);
    }
  };
  for (const rawLine of String(rendered ?? "").split(/\r?\n/u)) {
    const line = rawLine.trim();
    if (!NAME_LINE_PATTERN.test(line)) continue;
    const body = line.replace(/^[^:]+:/u, "").replace(/['\u2019]s\b/gu, "");
    for (const run of body.match(CAPITALIZED_RUN_PATTERN) ?? []) {
      for (const word of run.split(/[ \t]+/u)) add(word);
    }
  }
  return features;
}

// Overlap coefficient over the name features, so one exact reused name in a
// small name set scores high even when the surrounding wording differs.
export function pitchNameSimilarity(
  candidate: string,
  historyEntry: string,
  exclude: readonly string[] = [],
): number {
  const left = pitchNameFeatures(candidate, exclude);
  const right = pitchNameFeatures(historyEntry, exclude);
  if (left.size === 0 || right.size === 0) return 0;
  let shared = 0;
  for (const name of left) if (right.has(name)) shared += 1;
  return shared / Math.min(left.size, right.size);
}

// Combined wording and exact name/surname/town overlap for one pair.
export function pitchPairSimilarity(
  candidate: string,
  historyEntry: string,
  exclude: readonly string[] = [],
): number {
  return (
    PITCH_WORDING_WEIGHT * pitchWordingSimilarity(candidate, historyEntry, exclude) +
    PITCH_NAME_WEIGHT * pitchNameSimilarity(candidate, historyEntry, exclude)
  );
}

export interface PitchSetupNameSource {
  playerName?: string | null;
  chosenCharacterName?: string | null;
  title?: string | null;
  premise?: string | null;
  tone?: string | null;
  writingDirections?: string | null;
  playerDescription?: string | null;
  contentBoundaries?: string | null;
}

// Names supplied by the setup, including the player character, never count as
// repeats: every candidate is expected to reuse them.
export function setupNameExclusions(source: PitchSetupNameSource): string[] {
  const hints = new Set<string>();
  const addWords = (value: string | null | undefined): void => {
    for (const word of normalizeSelectionText(value ?? "").split(" ")) {
      if (word.length >= 2) hints.add(word);
    }
  };
  addWords(source.playerName);
  addWords(source.chosenCharacterName);
  const proseFields = [
    source.title,
    source.premise,
    source.tone,
    source.writingDirections,
    source.playerDescription,
    source.contentBoundaries,
  ];
  for (const field of proseFields) {
    for (const word of String(field ?? "").match(/[A-Z][A-Za-z'\u2019-]+/gu) ?? []) {
      const key = normalizeSelectionText(word);
      if (key.length >= 2 && !SETUP_PROSE_STOPWORDS.has(key)) hints.add(key);
    }
  }
  return [...hints];
}

export interface PitchHistorySourceEntry {
  id: string;
  openingPlan: string;
  updatedAt: string;
}

// Deduplicate normalized text (imports repeat pitches) and keep the most
// recent distinct entries within the entry and code-point bounds. Input is
// most recent first; the original text is kept because name features need
// labels and capitalization that normalization would strip.
export function boundPitchHistory(textsMostRecentFirst: readonly string[]): string[] {
  const seen = new Set<string>();
  const window: string[] = [];
  let codePoints = 0;
  for (const text of textsMostRecentFirst) {
    if (typeof text !== "string") continue;
    if (window.length >= PITCH_HISTORY_WINDOW_ENTRIES) break;
    const key = normalizeSelectionText(text);
    if (!key || seen.has(key)) continue;
    const length = codePointLength(text);
    if (codePoints + length > PITCH_HISTORY_WORKING_SET_CODE_POINTS) continue;
    seen.add(key);
    window.push(text);
    codePoints += length;
  }
  return window;
}

// Collect the comparison history: the previous pitch on New pitch (always
// included, even unapproved) plus the most recent distinct non-empty saved
// openingPlan texts from other campaigns. The current campaign is excluded.
export function collectPitchHistory(input: {
  records: readonly PitchHistorySourceEntry[];
  currentCampaignId: string;
  previousPitch?: string | null;
}): string[] {
  const ordered = [...input.records].sort((left, right) => {
    if (left.updatedAt === right.updatedAt) {
      return left.id < right.id ? 1 : left.id > right.id ? -1 : 0;
    }
    return left.updatedAt < right.updatedAt ? 1 : -1;
  });
  const texts: string[] = [];
  const previous = typeof input.previousPitch === "string" ? input.previousPitch : "";
  if (previous.trim().length > 0) texts.push(previous);
  for (const record of ordered) {
    if (record.id === input.currentCampaignId) continue;
    if (typeof record.openingPlan !== "string" || record.openingPlan.trim().length === 0) continue;
    texts.push(record.openingPlan);
  }
  return boundPitchHistory(texts);
}

// Code-owned deterministic randomness: FNV-1a over the seed material seeds a
// mulberry32 stream, so the same setup-job id always replays the same draw.
export function makePitchSelectionRng(seedMaterial: string): () => number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < seedMaterial.length; index += 1) {
    hash ^= seedMaterial.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  let state = hash >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// The setup-job id owns the draw. A campaign without a seed additionally mixes
// in its campaign id, so campaigns that never received a seed keep stable
// per-campaign hash material.
export function pitchSelectionSeedMaterial(
  jobId: string,
  campaign: { id: string; seed: string | null },
): string {
  return campaign.seed === null ? `${jobId}:${campaign.id}` : jobId;
}

export type PitchSelectionMethod = "uniform" | "least_similar";

export interface PitchSelection {
  index: number;
  method: PitchSelectionMethod;
}

// Least-similar selection. With no history this reduces to a uniform draw
// from all candidates. Otherwise each candidate scores its maximum pair similarity to
// any history entry, the candidates sort ascending with ties randomized
// deterministically from the job id, and the job chooses uniformly from the
// two least similar.
export function selectPitchIndex(
  candidates: readonly string[],
  history: readonly string[],
  options: { seedMaterial: string; exclude?: readonly string[] },
): PitchSelection {
  if (candidates.length === 0) throw new Error("selectPitchIndex needs at least one candidate.");
  const exclude = options.exclude ?? [];
  if (history.length === 0) {
    const rng = makePitchSelectionRng(options.seedMaterial);
    const index = Math.min(candidates.length - 1, Math.floor(rng() * candidates.length));
    return { index, method: "uniform" };
  }
  const scores = candidates.map((candidate) => {
    let best = 0;
    for (const entry of history) {
      const score = pitchPairSimilarity(candidate, entry, exclude);
      if (score > best) best = score;
    }
    return best;
  });
  const tieRng = makePitchSelectionRng(`${options.seedMaterial}:tiebreak`);
  const ordered = scores
    .map((score, index) => ({ score, index, tie: tieRng() }))
    .sort((left, right) => left.score - right.score || left.tie - right.tie || left.index - right.index);
  const leastSimilar = ordered.slice(0, Math.max(1, Math.ceil(ordered.length / 2)));
  const pickRng = makePitchSelectionRng(`${options.seedMaterial}:pick`);
  const draw = Math.min(leastSimilar.length - 1, Math.floor(pickRng() * leastSimilar.length));
  const chosen = leastSimilar[draw];
  if (chosen === undefined) throw new Error("selectPitchIndex produced an empty least-similar half.");
  return { index: chosen.index, method: "least_similar" };
}
