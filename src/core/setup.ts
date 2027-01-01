import { codePointLength, codePointsAtMost, truncateCodePoints } from "./canonical.ts";
import { CAMPAIGN_LIMITS, type CampaignPatchChange } from "./campaign.ts";
import { issue, isPlainObject, type ValidationIssue } from "./issues.ts";
import { PITCH_LIMITS } from "./limits.ts";
import {
  cutModelText,
  cutModelTextAtSentenceEnd,
  cutModelTextAtWordBoundary,
  firstModelTextSentenceEnd,
  trimAndTruncateModelText,
} from "./text.ts";

// Pure Pitch and Guided setup parsing, salvage, and Confirm composition.
// No I/O and no Node imports.

export { PITCH_LIMITS };

export const GUIDED_LIMITS = Object.freeze({
  charactersMin: 3,
  charactersMax: 4,
  nameMax: 80,
  descriptionMax: 600,
  hookMax: 300,
  driveMax: 200,
  questionMax: 240,
  optionMax: 200,
  optionsCount: 3,
  questionsMin: 2,
  questionsMax: 3,
  answerMax: 200,
  yourHookMax: 300,
  requestMax: 2000,
  feedbackMax: 2000,
  warningsMax: 10,
  requestCut: 500,
  feedbackCut: 500,
  selectedDescriptionCut: 300,
});

export interface PitchParts {
  start: string;
  hook: string;
  play: string;
  directions: string[];
}

export interface PitchParseSuccess {
  ok: true;
  pitch: PitchParts;
  rendered: string;
  warnings: string[];
}

export interface PitchParseFailure {
  ok: false;
  errors: ValidationIssue[];
  warnings: string[];
}

export type PitchParseResult = PitchParseSuccess | PitchParseFailure;

// Plain-text Story pitch rendering. The rendered text is the exact reviewed
// pitch and is bounded to 2000 code points.
export function renderPitch(parts: PitchParts): string {
  return [
    `Start: ${parts.start}`,
    `Hook: ${parts.hook}`,
    `Play: ${parts.play}`,
    "Directions:",
    ...parts.directions.map((direction) => `- ${direction}`),
  ].join("\n");
}

function boundWarnings(warnings: string[]): string[] {
  return warnings.slice(0, GUIDED_LIMITS.warningsMax);
}

function parsePitchPart(value: unknown, path: string, errors: ValidationIssue[]): string | null {
  if (typeof value !== "string") {
    errors.push(issue(path, "pitch.field", "This pitch part must be a string."));
    return null;
  }
  const text = trimAndTruncateModelText(value, PITCH_LIMITS.partMax);
  if (text.trim().length === 0) {
    errors.push(issue(path, "pitch.required", "This pitch part must not be empty."));
    return null;
  }
  return text;
}

const PITCH_PROSE_KEYS = ["start", "hook", "play"] as const;
type PitchProseKey = (typeof PITCH_PROSE_KEYS)[number];

// A prose part keeps at least one sentence or half its original length,
// whichever is shorter.
function pitchProseFloor(text: string, originalLength: number): number {
  const firstEnd = firstModelTextSentenceEnd(text);
  const firstSentenceLength = firstEnd > 0 ? codePointLength(text.slice(0, firstEnd)) : originalLength;
  return Math.min(firstSentenceLength, Math.ceil(originalLength / 2));
}

// Cut one pitch item at the last sentence end at or under the target, else at
// a word boundary. Never cut below the floor.
function cutPitchItem(text: string, target: number, floor: number): string | null {
  const length = codePointLength(text);
  const bound = Math.max(floor, target);
  if (bound >= length) return null;
  let cut = cutModelTextAtSentenceEnd(text, bound);
  if (cut !== null && codePointLength(cut) < floor) cut = null;
  if (cut === null) {
    cut = cutModelTextAtWordBoundary(text, bound, { minCodePoints: floor });
    if (cut !== null && codePointLength(cut) < floor) cut = null;
  }
  if (cut === null) return null;
  const cutLength = codePointLength(cut);
  if (cutLength <= 0 || cutLength >= length || cut.trim().length === 0) return null;
  return cut;
}

// Fit a pitch whose rendered plain text is over the code-point limit. Spread
// the overflow across the prose parts in proportion to their length and cut
// each part at its last sentence end or a word boundary. Carry overflow that a
// part cannot give to the next part. Only after the prose cannot be cut further
// cut the longest directions, at a sentence end or word boundary and never
// below half their length. Returns null when nothing can be cut further and the
// rendered text still does not fit.
function fitPitchRendered(parts: PitchParts, warnings: string[]): PitchParts | null {
  const current: PitchParts = { ...parts, directions: [...parts.directions] };
  if (codePointLength(renderPitch(current)) <= PITCH_LIMITS.renderedMax) return current;
  const proseFloors = {} as Record<PitchProseKey, number>;
  for (const key of PITCH_PROSE_KEYS) {
    proseFloors[key] = pitchProseFloor(parts[key], codePointLength(parts[key]));
  }
  const directionFloors = parts.directions.map((direction) => Math.ceil(codePointLength(direction) / 2));
  let shortened = false;
  const maxSteps = codePointLength(renderPitch(current)) * 2 + 1;
  for (let step = 0; step < maxSteps; step += 1) {
    const renderedLength = codePointLength(renderPitch(current));
    if (renderedLength <= PITCH_LIMITS.renderedMax) break;
    const overflow = renderedLength - PITCH_LIMITS.renderedMax;
    const proseTotal = PITCH_PROSE_KEYS.reduce((total, key) => total + codePointLength(current[key]), 0);
    let changed = false;
    let carry = 0;
    let assigned = 0;
    if (proseTotal > 0) {
      for (let index = 0; index < PITCH_PROSE_KEYS.length; index += 1) {
        if (codePointLength(renderPitch(current)) <= PITCH_LIMITS.renderedMax) break;
        const key = PITCH_PROSE_KEYS[index] as PitchProseKey;
        const length = codePointLength(current[key]);
        const share =
          index === PITCH_PROSE_KEYS.length - 1
            ? Math.max(0, overflow - assigned)
            : Math.ceil((overflow * length) / proseTotal);
        assigned += share;
        const desired = share + carry;
        carry = 0;
        if (desired <= 0) continue;
        const floor = proseFloors[key];
        if (length <= floor) {
          carry = desired;
          continue;
        }
        const removable = Math.min(desired, length - floor);
        const cut = cutPitchItem(current[key], length - removable, floor);
        if (cut === null) {
          carry = desired;
          continue;
        }
        const removed = length - codePointLength(cut);
        if (removed <= 0) {
          carry = desired;
          continue;
        }
        current[key] = cut;
        shortened = true;
        changed = true;
        carry = Math.max(0, desired - removed);
      }
    }
    if (!changed) {
      const orderedDirections = current.directions
        .map((text, index) => ({ text, index }))
        .sort((left, right) => codePointLength(right.text) - codePointLength(left.text));
      for (const entry of orderedDirections) {
        if (codePointLength(renderPitch(current)) <= PITCH_LIMITS.renderedMax) break;
        const length = codePointLength(entry.text);
        const floor = directionFloors[entry.index] ?? Math.ceil(length / 2);
        if (length <= floor) continue;
        const remaining = codePointLength(renderPitch(current)) - PITCH_LIMITS.renderedMax;
        const target = Math.max(floor, length - remaining);
        const cut = cutPitchItem(entry.text, target, floor);
        if (cut === null) continue;
        current.directions[entry.index] = cut;
        shortened = true;
        changed = true;
        break;
      }
    }
    if (!changed) return null;
  }
  if (codePointLength(renderPitch(current)) > PITCH_LIMITS.renderedMax) return null;
  if (shortened) warnings.push("Shortened the Story pitch to fit its limit.");
  return current;
}

export function parsePitchResponse(input: unknown): PitchParseResult {
  const warnings: string[] = [];
  if (!isPlainObject(input)) {
    return {
      ok: false,
      errors: [issue("", "pitch.type", "The pitch must be a JSON object.")],
      warnings,
    };
  }
  const errors: ValidationIssue[] = [];
  const start = parsePitchPart(input.start, "start", errors);
  const hook = parsePitchPart(input.hook, "hook", errors);
  const play = parsePitchPart(input.play, "play", errors);
  let directions: string[] = [];
  if (!Array.isArray(input.directions)) {
    errors.push(issue("directions", "pitch.directions", "Directions must be an array."));
  } else {
    const valid: string[] = [];
    let invalid = 0;
    let extra = 0;
    for (const raw of input.directions) {
      if (typeof raw !== "string") {
        invalid += 1;
        continue;
      }
      const text = trimAndTruncateModelText(raw, PITCH_LIMITS.partMax);
      if (text.trim().length === 0) {
        invalid += 1;
        continue;
      }
      if (valid.length >= PITCH_LIMITS.directionsMax) {
        extra += 1;
        continue;
      }
      valid.push(text);
    }
    if (extra > 0) warnings.push(`Dropped ${extra} extra direction${extra === 1 ? "" : "s"}.`);
    if (invalid > 0 && valid.length > 0) {
      warnings.push(`Dropped ${invalid} invalid direction${invalid === 1 ? "" : "s"}.`);
    }
    directions = valid.slice(0, PITCH_LIMITS.directionsMax);
    if (directions.length < PITCH_LIMITS.directionsMin) {
      errors.push(issue("directions", "pitch.directions_count", "The pitch needs two or three directions."));
    }
  }
  if (start === null || hook === null || play === null || errors.length > 0) {
    return { ok: false, errors, warnings: boundWarnings(warnings) };
  }
  const inputPitch: PitchParts = { start, hook, play, directions };
  const rendered = renderPitch(inputPitch);
  if (rendered.trim().length === 0) {
    return {
      ok: false,
      errors: [issue("", "pitch.empty", "The pitch must not be empty.")],
      warnings: boundWarnings(warnings),
    };
  }
  const pitch = fitPitchRendered(inputPitch, warnings);
  if (pitch === null) {
    return {
      ok: false,
      errors: [
        issue(
          "",
          "pitch.too_long",
          "Shorten each pitch part to two or three sentences and each direction to one short sentence.",
        ),
      ],
      warnings: boundWarnings(warnings),
    };
  }
  return { ok: true, pitch, rendered: renderPitch(pitch), warnings: boundWarnings(warnings) };
}

// One Planning Pitch call returns a slate of exactly this many candidates.
export const PITCH_SLATE_COUNT = 4;

export interface PitchSlateEntry {
  pitch: PitchParts;
  rendered: string;
  warnings: string[];
}

export type PitchSlateParseResult =
  { ok: true; entries: PitchSlateEntry[] } | { ok: false; errors: ValidationIssue[]; warnings: string[] };

// Parse the four-candidate slate. Every entry goes through the existing
// per-pitch validation, limits, and warning behavior. A malformed entry fails
// the whole slate: there is no partial slate and no single-pitch fallback, so
// the existing single repair gets one chance to return a corrected slate.
export function parsePitchSlateResponse(input: unknown): PitchSlateParseResult {
  const warnings: string[] = [];
  if (!isPlainObject(input)) {
    return {
      ok: false,
      errors: [issue("", "slate.type", "The pitch slate must be a JSON object.")],
      warnings,
    };
  }
  const errors: ValidationIssue[] = [];
  const keys = Object.keys(input);
  if (keys.length !== 1 || keys[0] !== "pitches") {
    errors.push(issue("", "slate.shape", 'The slate must be an object with only a "pitches" array.'));
  }
  const raw = input.pitches;
  if (!Array.isArray(raw) || raw.length !== PITCH_SLATE_COUNT) {
    errors.push(
      issue(
        "pitches",
        "slate.count",
        `The slate must contain exactly ${PITCH_SLATE_COUNT} candidate pitches.`,
      ),
    );
    return { ok: false, errors, warnings: boundWarnings(warnings) };
  }
  const entries: PitchSlateEntry[] = [];
  for (const [index, rawEntry] of raw.entries()) {
    const parsed = parsePitchResponse(rawEntry);
    warnings.push(...parsed.warnings);
    if (!parsed.ok) {
      for (const error of parsed.errors) {
        errors.push({
          ...error,
          path: error.path ? `pitches[${index}].${error.path}` : `pitches[${index}]`,
        });
      }
      continue;
    }
    entries.push({ pitch: parsed.pitch, rendered: parsed.rendered, warnings: parsed.warnings });
  }
  if (errors.length > 0) {
    return { ok: false, errors, warnings: boundWarnings(warnings) };
  }
  return { ok: true, entries };
}

export interface GuidedFieldChanges {
  title?: string;
  premise?: string;
  tone?: string;
  writingDirections?: string;
  playerName?: string;
  playerDescription?: string;
}

export interface GuidedCharacter {
  name: string;
  description: string;
  hook: string;
  drive: string;
}

export interface GuidedQuestion {
  text: string;
  options: [string, string, string];
}

export interface GuidedProposal {
  fields?: GuidedFieldChanges;
  characters: GuidedCharacter[];
  yourHook?: string;
  questions: GuidedQuestion[];
}

export interface GuidedParseSuccess {
  ok: true;
  proposal: GuidedProposal;
  warnings: string[];
}

export interface GuidedParseFailure {
  ok: false;
  errors: ValidationIssue[];
  warnings: string[];
}

export type GuidedParseResult = GuidedParseSuccess | GuidedParseFailure;

const GUIDED_FIELD_MAX: Readonly<Record<keyof GuidedFieldChanges, number>> = Object.freeze({
  title: CAMPAIGN_LIMITS.titleMax,
  premise: CAMPAIGN_LIMITS.premiseMax,
  tone: CAMPAIGN_LIMITS.toneMax,
  writingDirections: CAMPAIGN_LIMITS.writingDirectionsMax,
  playerName: CAMPAIGN_LIMITS.playerNameMax,
  playerDescription: CAMPAIGN_LIMITS.playerDescriptionMax,
});

const GUIDED_REQUIRED_FIELDS: ReadonlySet<keyof GuidedFieldChanges> = new Set([
  "title",
  "premise",
  "tone",
  "playerName",
]);

const FORBIDDEN_GUIDED_FIELDS: ReadonlySet<string> = new Set([
  "contentBoundaries",
  "openingPlan",
  "gmPlan",
  "plan",
  "pitch",
]);

function parseGuidedFields(raw: unknown, warnings: string[]): GuidedFieldChanges | undefined {
  if (!isPlainObject(raw)) {
    if (raw !== undefined && raw !== null) warnings.push("Ignored malformed setup fields.");
    return undefined;
  }
  const fields: GuidedFieldChanges = {};
  let count = 0;
  for (const key of Object.keys(raw)) {
    if (FORBIDDEN_GUIDED_FIELDS.has(key)) {
      warnings.push(`Ignored forbidden proposal field ${key}.`);
    }
  }
  for (const key of Object.keys(GUIDED_FIELD_MAX) as (keyof GuidedFieldChanges)[]) {
    if (!Object.prototype.hasOwnProperty.call(raw, key)) continue;
    const value = raw[key];
    const max = GUIDED_FIELD_MAX[key];
    if (
      typeof value !== "string" ||
      !codePointsAtMost(value, max) ||
      (GUIDED_REQUIRED_FIELDS.has(key) && value.trim().length === 0)
    ) {
      warnings.push(`Ignored invalid proposal field ${key}.`);
      continue;
    }
    (fields as Record<string, string>)[key] = value;
    count += 1;
  }
  return count > 0 ? fields : undefined;
}

// Overlong Guided model text cuts at the last sentence end at or under the
// limit for prose, or at the last word boundary for labels. Returns null when
// nothing usable remains.
function fitGuidedText(value: string, max: number, prose: boolean): { text: string; cut: boolean } | null {
  if (codePointsAtMost(value, max)) return { text: value, cut: false };
  const trimmed = value.trim();
  if (codePointsAtMost(trimmed, max)) return { text: trimmed, cut: false };
  const cut = prose ? cutModelText(trimmed, max) : cutModelTextAtWordBoundary(trimmed, max);
  return cut === null ? null : { text: cut, cut: true };
}

function parseGuidedCharacter(
  raw: unknown,
  index: number,
): { character: GuidedCharacter; cuts: string[] } | null {
  if (!isPlainObject(raw)) return null;
  const cuts: string[] = [];
  const read = (key: keyof GuidedCharacter, max: number, prose: boolean): string | null => {
    const value = raw[key];
    if (typeof value !== "string") return null;
    if (value.trim().length === 0) return null;
    const fitted = fitGuidedText(value, max, prose);
    if (fitted === null) return null;
    if (fitted.cut) cuts.push(`Shortened character ${index + 1} ${key} to its limit.`);
    return fitted.text;
  };
  const name = read("name", GUIDED_LIMITS.nameMax, false);
  const description = read("description", GUIDED_LIMITS.descriptionMax, true);
  const hook = read("hook", GUIDED_LIMITS.hookMax, true);
  const drive = read("drive", GUIDED_LIMITS.driveMax, true);
  if (name === null || description === null || hook === null || drive === null) return null;
  return { character: { name, description, hook, drive }, cuts };
}

function parseGuidedQuestion(
  raw: unknown,
  index: number,
): { question: GuidedQuestion; cuts: string[] } | null {
  if (!isPlainObject(raw)) return null;
  if (typeof raw.text !== "string") return null;
  if (raw.text.trim().length === 0) return null;
  const cuts: string[] = [];
  const text = fitGuidedText(raw.text, GUIDED_LIMITS.questionMax, true);
  if (text === null) return null;
  if (text.cut) cuts.push(`Shortened question ${index + 1} text to its limit.`);
  if (!Array.isArray(raw.options) || raw.options.length !== GUIDED_LIMITS.optionsCount) return null;
  const options: string[] = [];
  for (const [optionIndex, rawOption] of raw.options.entries()) {
    if (typeof rawOption !== "string") return null;
    if (rawOption.trim().length === 0) return null;
    const option = fitGuidedText(rawOption, GUIDED_LIMITS.optionMax, true);
    if (option === null) return null;
    if (option.cut) cuts.push(`Shortened question ${index + 1} option ${optionIndex + 1} to its limit.`);
    options.push(option.text);
  }
  return { question: { text: text.text, options: options as [string, string, string] }, cuts };
}

export function parseGuidedProposal(input: unknown): GuidedParseResult {
  if (!isPlainObject(input)) {
    return {
      ok: false,
      errors: [issue("", "guided.type", "The setup proposal must be a JSON object.")],
      warnings: [],
    };
  }
  const warnings: string[] = [];
  const cutWarnings: string[] = [];
  for (const key of ["pitch", "plan", "gmPlan", "hiddenPlan", "openingPlan", "contentBoundaries"]) {
    if (Object.prototype.hasOwnProperty.call(input, key)) {
      warnings.push(`Ignored forbidden proposal field ${key}.`);
    }
  }
  const fields = parseGuidedFields(input.fields, warnings);
  const errors: ValidationIssue[] = [];
  const characters: GuidedCharacter[] = [];
  if (!Array.isArray(input.characters)) {
    errors.push(issue("characters", "guided.characters", "The character list must be an array."));
  } else {
    let dropped = 0;
    let extra = 0;
    for (const [index, raw] of input.characters.entries()) {
      const parsed = parseGuidedCharacter(raw, index);
      if (parsed === null) {
        dropped += 1;
        continue;
      }
      if (characters.length >= GUIDED_LIMITS.charactersMax) {
        extra += 1;
        continue;
      }
      characters.push(parsed.character);
      cutWarnings.push(...parsed.cuts);
    }
    if (dropped > 0) warnings.push(`Dropped ${dropped} invalid character${dropped === 1 ? "" : "s"}.`);
    if (extra > 0) warnings.push(`Dropped ${extra} extra character${extra === 1 ? "" : "s"}.`);
    if (characters.length < GUIDED_LIMITS.charactersMin) {
      errors.push(
        issue("characters", "guided.characters_count", "Give three or four valid character entries."),
      );
    }
  }
  let yourHook: string | undefined;
  if (input.yourHook !== undefined && input.yourHook !== null) {
    if (typeof input.yourHook === "string" && input.yourHook.trim().length > 0) {
      const fitted = fitGuidedText(input.yourHook, GUIDED_LIMITS.yourHookMax, true);
      if (fitted === null) {
        warnings.push("Ignored invalid yourHook.");
      } else {
        yourHook = fitted.text;
        if (fitted.cut) cutWarnings.push("Shortened yourHook to its limit.");
      }
    } else {
      warnings.push("Ignored invalid yourHook.");
    }
  }
  const questions: GuidedQuestion[] = [];
  if (!Array.isArray(input.questions)) {
    errors.push(issue("questions", "guided.questions", "Questions must be an array."));
  } else {
    let dropped = 0;
    let extra = 0;
    for (const [index, raw] of input.questions.entries()) {
      const parsed = parseGuidedQuestion(raw, index);
      if (parsed === null) {
        dropped += 1;
        continue;
      }
      if (questions.length >= GUIDED_LIMITS.questionsMax) {
        extra += 1;
        continue;
      }
      questions.push(parsed.question);
      cutWarnings.push(...parsed.cuts);
    }
    if (dropped > 0) warnings.push(`Dropped ${dropped} invalid question${dropped === 1 ? "" : "s"}.`);
    if (extra > 0) warnings.push(`Dropped ${extra} extra question${extra === 1 ? "" : "s"}.`);
    if (questions.length < GUIDED_LIMITS.questionsMin) {
      errors.push(
        issue("questions", "guided.questions_count", "Guided setup needs two or three valid questions."),
      );
    }
  }
  const boundedWarnings = boundWarnings([...warnings, ...cutWarnings]);
  if (errors.length > 0) return { ok: false, errors, warnings: boundedWarnings };
  const proposal: GuidedProposal = {
    ...(fields !== undefined ? { fields } : {}),
    characters,
    ...(yourHook !== undefined ? { yourHook } : {}),
    questions,
  };
  return { ok: true, proposal, warnings: boundedWarnings };
}

export type GuidedAnswersResult = { ok: true; answers: string[] } | { ok: false; errors: ValidationIssue[] };

export function validateGuidedAnswers(input: unknown): GuidedAnswersResult {
  if (!Array.isArray(input)) {
    return {
      ok: false,
      errors: [issue("answers", "guided.answers.type", "Answers must be an array.")],
    };
  }
  if (input.length < GUIDED_LIMITS.questionsMin || input.length > GUIDED_LIMITS.questionsMax) {
    return {
      ok: false,
      errors: [issue("answers", "guided.answers.count", "Provide answers for two or three questions.")],
    };
  }
  const answers: string[] = [];
  const errors: ValidationIssue[] = [];
  for (const [index, raw] of input.entries()) {
    if (typeof raw !== "string") {
      errors.push(issue(`answers[${index}]`, "guided.answer.type", "An answer must be a string."));
      continue;
    }
    if (!codePointsAtMost(raw, GUIDED_LIMITS.answerMax)) {
      errors.push(issue(`answers[${index}]`, "guided.answer.too_long", "An answer is too long."));
      continue;
    }
    answers.push(raw);
  }
  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, answers };
}

export function validateGuidedFeedback(
  input: unknown,
): { ok: true; feedback: string } | { ok: false; errors: ValidationIssue[] } {
  if (input === undefined || input === null) return { ok: true, feedback: "" };
  if (typeof input !== "string") {
    return { ok: false, errors: [issue("feedback", "guided.feedback.type", "Feedback must be a string.")] };
  }
  if (!codePointsAtMost(input, GUIDED_LIMITS.feedbackMax)) {
    return { ok: false, errors: [issue("feedback", "guided.feedback.too_long", "Feedback is too long.")] };
  }
  return { ok: true, feedback: input };
}

export function validateGuidedRequest(
  input: unknown,
): { ok: true; request: string } | { ok: false; errors: ValidationIssue[] } {
  if (input === undefined || input === null) return { ok: true, request: "" };
  if (typeof input !== "string") {
    return { ok: false, errors: [issue("request", "guided.request.type", "Request must be a string.")] };
  }
  if (!codePointsAtMost(input, GUIDED_LIMITS.requestMax)) {
    return { ok: false, errors: [issue("request", "guided.request.too_long", "Request is too long.")] };
  }
  return { ok: true, request: input };
}

export interface GuidedSetupForm {
  title: string;
  premise: string;
  tone: string;
  writingDirections: string;
  playerName: string;
  playerDescription: string;
}

export type GuidedSelection = { characterIndex: number } | { keepMine: true };

export interface GuidedConfirmInput {
  current: GuidedSetupForm;
  proposal: GuidedProposal;
  selection: GuidedSelection;
  answers?: readonly string[];
}

export interface GuidedConfirmResult {
  ok: boolean;
  fields: GuidedSetupForm;
  errors: ValidationIssue[];
}

const CHOSEN_LINE_PATTERN = /^(Hook|Drives):\s*(.*)$/u;

interface ParsedDescriptionLines {
  base: string;
  existingHook: string;
  existingDrives: string[];
}

function parseDescriptionLines(description: string): ParsedDescriptionLines {
  const baseLines: string[] = [];
  let existingHook = "";
  const existingDrives: string[] = [];
  for (const line of description.split("\n")) {
    const match = CHOSEN_LINE_PATTERN.exec(line);
    if (!match) {
      baseLines.push(line);
      continue;
    }
    const value = (match[2] ?? "").trim();
    if (value.length === 0) continue;
    if (match[1] === "Hook") {
      if (existingHook.length === 0) existingHook = value;
    } else {
      existingDrives.push(value);
    }
  }
  return { base: baseLines.join("\n").trimEnd(), existingHook, existingDrives };
}

// Confirm composes one Hook and one Drives line after the base text. Keep mine
// keeps the existing Hook and Drives text when no replacement is supplied.
export function composeGuidedPlayerDescription(input: {
  baseDescription: string;
  hook: string;
  driveParts: readonly string[];
  preserveExisting?: boolean;
}): string {
  const parsed = parseDescriptionLines(input.baseDescription);
  const lines: string[] = [];
  if (parsed.base.length > 0) lines.push(parsed.base);
  const hook = input.hook.trim();
  const effectiveHook = hook.length > 0 ? hook : input.preserveExisting === true ? parsed.existingHook : "";
  if (effectiveHook.length > 0) lines.push(`Hook: ${effectiveHook}`);
  const driveParts = [
    ...(input.preserveExisting === true ? parsed.existingDrives : []),
    ...input.driveParts.map((part) => part.trim()).filter((part) => part.length > 0),
  ];
  const driveText = driveParts.join("; ");
  if (driveText.length > 0) lines.push(`Drives: ${driveText}`);
  return lines.join("\n");
}

// Confirm fills the form without saving. A selected character supplies the
// name, description, Hook line, and drive; all answers join one Drives line.
export function confirmGuidedSetup(input: GuidedConfirmInput): GuidedConfirmResult {
  const errors: ValidationIssue[] = [];
  const fields: GuidedSetupForm = { ...input.current };
  const proposed = input.proposal.fields;
  if (proposed !== undefined) {
    if (proposed.title !== undefined) fields.title = proposed.title;
    if (proposed.premise !== undefined) fields.premise = proposed.premise;
    if (proposed.tone !== undefined) fields.tone = proposed.tone;
    if (proposed.writingDirections !== undefined) fields.writingDirections = proposed.writingDirections;
    if (proposed.playerName !== undefined) fields.playerName = proposed.playerName;
    if (proposed.playerDescription !== undefined) fields.playerDescription = proposed.playerDescription;
  }
  let hook = "";
  const driveParts: string[] = [];
  if ("characterIndex" in input.selection) {
    const character = input.proposal.characters[input.selection.characterIndex];
    if (character === undefined) {
      errors.push(issue("selection", "guided.selection", "The selected character is not in the proposal."));
    } else {
      fields.playerName = character.name;
      hook = character.hook;
      driveParts.push(character.drive);
      const answers = input.answers ?? [];
      for (const answer of answers) driveParts.push(answer);
      fields.playerDescription = composeGuidedPlayerDescription({
        baseDescription: character.description,
        hook,
        driveParts,
      });
    }
  } else {
    hook = input.proposal.yourHook ?? "";
    const answers = input.answers ?? [];
    for (const answer of answers) driveParts.push(answer);
    fields.playerDescription = composeGuidedPlayerDescription({
      baseDescription: fields.playerDescription,
      hook,
      driveParts,
      preserveExisting: true,
    });
  }
  if (typeof fields.title !== "string" || fields.title.trim().length === 0) {
    errors.push(issue("title", "title.required", "Title must not be empty."));
  } else if (!codePointsAtMost(fields.title, CAMPAIGN_LIMITS.titleMax)) {
    errors.push(issue("title", "title.too_long", "Title is too long."));
  }
  if (typeof fields.premise !== "string" || fields.premise.trim().length === 0) {
    errors.push(issue("premise", "premise.required", "Premise must not be empty."));
  } else if (!codePointsAtMost(fields.premise, CAMPAIGN_LIMITS.premiseMax)) {
    errors.push(issue("premise", "premise.too_long", "Premise is too long."));
  }
  if (typeof fields.tone !== "string" || fields.tone.trim().length === 0) {
    errors.push(issue("tone", "tone.required", "Tone must not be empty."));
  } else if (!codePointsAtMost(fields.tone, CAMPAIGN_LIMITS.toneMax)) {
    errors.push(issue("tone", "tone.too_long", "Tone is too long."));
  }
  if (
    typeof fields.writingDirections !== "string" ||
    !codePointsAtMost(fields.writingDirections, CAMPAIGN_LIMITS.writingDirectionsMax)
  ) {
    errors.push(issue("writingDirections", "writingDirections.too_long", "Writing directions are too long."));
  }
  if (typeof fields.playerName !== "string" || fields.playerName.trim().length === 0) {
    errors.push(issue("playerName", "playerName.required", "Player name must not be empty."));
  } else if (!codePointsAtMost(fields.playerName, CAMPAIGN_LIMITS.playerNameMax)) {
    errors.push(issue("playerName", "playerName.too_long", "Player name is too long."));
  }
  if (!codePointsAtMost(fields.playerDescription, CAMPAIGN_LIMITS.playerDescriptionMax)) {
    errors.push(
      issue(
        "playerDescription",
        "guided.compose_too_long",
        "The character, hook, and answers make the player description too long.",
      ),
    );
  }
  if (input.answers !== undefined) {
    const checkedAnswers = validateGuidedAnswers(input.answers);
    if (!checkedAnswers.ok) errors.push(...checkedAnswers.errors);
  }
  return { ok: errors.length === 0, fields, errors };
}

// Helper for review state: a changed setup field makes an unsaved pitch stale.
export function setupPatchChanges(changes: CampaignPatchChange): boolean {
  return (
    changes.title !== undefined ||
    changes.premise !== undefined ||
    changes.tone !== undefined ||
    changes.writingDirections !== undefined ||
    changes.playerName !== undefined ||
    changes.playerDescription !== undefined ||
    changes.contentBoundaries !== undefined
  );
}

// Preview helper that bounds feedback and previous rendered pitch without
// cutting the required parts elsewhere.
export function boundPreviousPitch(rendered: string): string {
  return truncateCodePoints(rendered, PITCH_LIMITS.previousRenderedMax);
}

export function boundPitchFeedback(feedback: string): string {
  return trimAndTruncateModelText(feedback, PITCH_LIMITS.feedbackMax);
}

export function pitchRenderedLength(parts: PitchParts): number {
  return codePointLength(renderPitch(parts));
}
