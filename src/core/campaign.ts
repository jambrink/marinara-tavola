import {
  errorLimitOf,
  isBoundedValidation,
  isPlainObject,
  isPositiveInteger,
  issue,
  pushValidationIssues,
  unknownKeys,
  type ValidationIssue,
  type ValidationOptions,
} from "./issues.ts";
import { canonicalJsonLength, codePointsAtMost } from "./canonical.ts";
import { PITCH_HISTORY_LIMITS, PITCH_LIMITS, RNG_KEY_PATTERN } from "./limits.ts";
import { CAMPAIGN_ID_PATTERN, isValidTurnId } from "./ids.ts";
import { SAVE_VERSION } from "./save-version.ts";
import { cloneCampaignTraits, validateCampaignTraits, type CampaignTraits } from "./traits.ts";
import { parseModelInfo, type TurnModelInfo } from "./turn.ts";
import {
  ART_LIMITS,
  cloneCampaignArt,
  cloneNpcLinks,
  cloneOwnerRef,
  emptyCampaignArt,
  isValidOwnerRef,
  validateCampaignArt,
  validateNpcLinks,
  type CampaignArt,
  type OwnerRef,
} from "./art.ts";
import { NPC_ID_PATTERN } from "./limits.ts";

export const CAMPAIGN_SCHEMA_VERSION = SAVE_VERSION;
export const CAMPAIGN_DOCUMENT_KIND = "campaign";
export { CAMPAIGN_ID_PREFIX } from "./ids.ts";
export const CAMPAIGN_RULES_VERSION = SAVE_VERSION;
export type CampaignRulesVersion = typeof CAMPAIGN_RULES_VERSION;

export const CAMPAIGN_LIMITS = Object.freeze({
  titleMax: 120,
  premiseMax: 4000,
  toneMax: 1000,
  artDirectionMax: ART_LIMITS.artDirectionMax,
  writingDirectionsMax: 4000,
  playerNameMax: 80,
  playerDescriptionMax: 2000,
  contentBoundariesMax: 2400,
  openingPlanMax: 2000,
  connectionIdMax: 200,
  savePointsMax: 100,
  savePointNameMax: 80,
  savePointIdMax: 80,
  chapterSavePointSkipsMax: 500,
});

export const CAMPAIGN_LIFECYCLES = ["ready", "importing"] as const;
export type CampaignLifecycle = (typeof CAMPAIGN_LIFECYCLES)[number];

// Engine pseudo connection ids that do not name one saved Connection.
export const RESERVED_CONNECTION_IDS = Object.freeze(["random", "__local_sidecar__"]);

export interface CampaignSavePoint {
  id: string;
  name: string;
  turnId: string;
  createdAt: string;
}

export interface PitchHistoryEntry {
  at: string;
  notes: string;
  pitch: string;
  model: TurnModelInfo;
}

export interface Campaign {
  schemaVersion: typeof CAMPAIGN_SCHEMA_VERSION;
  id: string;
  title: string;
  premise: string;
  tone: string;
  writingDirections: string;
  playerName: string;
  playerDescription: string;
  contentBoundaries: string;
  recordsConnectionId: string | null;
  planConnectionId: string | null;
  speakerConnectionId: string | null;
  openingPlan: string;
  storeRawModelOutput: boolean;
  traits: CampaignTraits | null;
  narratorConnectionId: string | null;
  seed: string | null;
  rulesVersion: CampaignRulesVersion;
  lifecycle: CampaignLifecycle;
  savePoints: CampaignSavePoint[];
  chapterSavePointSkips: string[];
  pitchHistory: PitchHistoryEntry[];
  playerOwner: OwnerRef | null;
  npcLinks: Record<string, OwnerRef>;
  imageConnectionId: string | null;
  artDirection: string;
  art: CampaignArt;
  createdAt: string;
  updatedAt: string;
}

// Normal public campaign view: never carries seed, pitch history, raw art
// assets/assignments, or unintroduced NPC links. `npcLinks` contains only links
// for NPCs the caller listed in introducedNpcIds (empty by default).
export type CampaignView = Omit<Campaign, "seed" | "pitchHistory" | "npcLinks" | "art"> & {
  npcLinks: Record<string, OwnerRef>;
};

export interface CampaignCreateInput {
  title: string;
  premise: string;
  tone: string;
  writingDirections: string;
  playerName: string;
  playerDescription: string;
  contentBoundaries: string;
  openingPlan?: string;
  storeRawModelOutput?: boolean;
  narratorConnectionId: string | null;
  recordsConnectionId?: string | null;
  planConnectionId?: string | null;
  speakerConnectionId?: string | null;
  playerOwner?: OwnerRef | null;
  imageConnectionId?: string | null;
  artDirection?: string;
}

export interface CampaignPatchInput {
  expectedRevision: number;
  changes: CampaignPatchChange;
}

export interface CampaignPatchChange {
  title?: string;
  premise?: string;
  tone?: string;
  writingDirections?: string;
  playerName?: string;
  playerDescription?: string;
  contentBoundaries?: string;
  narratorConnectionId?: string | null;
  recordsConnectionId?: string | null;
  planConnectionId?: string | null;
  speakerConnectionId?: string | null;
  openingPlan?: string;
  storeRawModelOutput?: boolean;
  traits?: CampaignTraits | null;
  playerOwner?: OwnerRef | null;
  // Per-key merge: OwnerRef sets or replaces a link, null removes it. Other
  // stored keys are untouched so hidden links never get clobbered by a view.
  npcLinks?: Record<string, OwnerRef | null>;
  imageConnectionId?: string | null;
  artDirection?: string;
}

export type CampaignValidationResult<T> = { ok: true; value: T } | { ok: false; errors: ValidationIssue[] };

export interface CampaignValidationOptions extends ValidationOptions {}

export type CampaignReadResult =
  | {
      ok: true;
      campaign: Campaign;
      storedVersion: typeof CAMPAIGN_SCHEMA_VERSION;
      needsPersist: boolean;
    }
  | { ok: false; kind: "older" | "newer"; schemaVersion: number }
  | { ok: false; kind: "invalid"; errors: ValidationIssue[] };

const CAMPAIGN_KEYS = [
  "schemaVersion",
  "id",
  "title",
  "premise",
  "tone",
  "writingDirections",
  "playerName",
  "playerDescription",
  "contentBoundaries",
  "recordsConnectionId",
  "planConnectionId",
  "speakerConnectionId",
  "openingPlan",
  "storeRawModelOutput",
  "traits",
  "narratorConnectionId",
  "seed",
  "rulesVersion",
  "lifecycle",
  "savePoints",
  "chapterSavePointSkips",
  "pitchHistory",
  "playerOwner",
  "npcLinks",
  "imageConnectionId",
  "artDirection",
  "art",
  "createdAt",
  "updatedAt",
] as const;

const CREATE_KEYS = [
  "title",
  "premise",
  "tone",
  "writingDirections",
  "playerName",
  "playerDescription",
  "contentBoundaries",
  "openingPlan",
  "storeRawModelOutput",
  "narratorConnectionId",
  "recordsConnectionId",
  "planConnectionId",
  "speakerConnectionId",
  "playerOwner",
  "imageConnectionId",
  "artDirection",
] as const;

const PATCH_KEYS = [
  "expectedRevision",
  "title",
  "premise",
  "tone",
  "writingDirections",
  "playerName",
  "playerDescription",
  "contentBoundaries",
  "narratorConnectionId",
  "recordsConnectionId",
  "planConnectionId",
  "speakerConnectionId",
  "openingPlan",
  "storeRawModelOutput",
  "traits",
  "playerOwner",
  "npcLinks",
  "imageConnectionId",
  "artDirection",
] as const;

const SAVE_POINT_KEYS = ["id", "name", "turnId", "createdAt"] as const;
const PITCH_HISTORY_ENTRY_KEYS = ["at", "notes", "pitch", "model"] as const;

function validateTitle(value: unknown, path: string, errors: ValidationIssue[]) {
  if (typeof value !== "string") {
    errors.push(issue(path, "title.type", "Title must be a string."));
    return false;
  }
  if (value.trim().length === 0) {
    errors.push(issue(path, "title.required", "Title must not be empty."));
    return false;
  }
  if (!codePointsAtMost(value, CAMPAIGN_LIMITS.titleMax)) {
    errors.push(issue(path, "title.too_long", "Title is too long."));
    return false;
  }
  return true;
}

function validatePremise(value: unknown, path: string, errors: ValidationIssue[]) {
  if (typeof value !== "string") {
    errors.push(issue(path, "premise.type", "Premise must be a string."));
    return false;
  }
  if (value.trim().length === 0) {
    errors.push(issue(path, "premise.required", "Premise must not be empty."));
    return false;
  }
  if (!codePointsAtMost(value, CAMPAIGN_LIMITS.premiseMax)) {
    errors.push(issue(path, "premise.too_long", "Premise is too long."));
    return false;
  }
  return true;
}

function validateTone(value: unknown, path: string, errors: ValidationIssue[]) {
  if (typeof value !== "string") {
    errors.push(issue(path, "tone.type", "Tone must be a string."));
    return false;
  }
  if (value.trim().length === 0) {
    errors.push(issue(path, "tone.required", "Tone must not be empty."));
    return false;
  }
  if (!codePointsAtMost(value, CAMPAIGN_LIMITS.toneMax)) {
    errors.push(issue(path, "tone.too_long", "Tone is too long."));
    return false;
  }
  return true;
}

function validatePlayerName(value: unknown, path: string, errors: ValidationIssue[]) {
  if (typeof value !== "string") {
    errors.push(issue(path, "playerName.type", "Player name must be a string."));
    return false;
  }
  if (value.trim().length === 0) {
    errors.push(issue(path, "playerName.required", "Player name must not be empty."));
    return false;
  }
  if (!codePointsAtMost(value, CAMPAIGN_LIMITS.playerNameMax)) {
    errors.push(issue(path, "playerName.too_long", "Player name is too long."));
    return false;
  }
  return true;
}

function validatePlayerDescription(value: unknown, path: string, errors: ValidationIssue[]) {
  if (typeof value !== "string") {
    errors.push(issue(path, "playerDescription.type", "Player description must be a string."));
    return false;
  }
  if (!codePointsAtMost(value, CAMPAIGN_LIMITS.playerDescriptionMax)) {
    errors.push(issue(path, "playerDescription.too_long", "Player description is too long."));
    return false;
  }
  return true;
}

function validateOptionalText(
  value: unknown,
  path: string,
  code: string,
  max: number,
  errors: ValidationIssue[],
) {
  if (typeof value !== "string") {
    errors.push(issue(path, `${code}.type`, `${code} must be a string.`));
    return false;
  }
  if (!codePointsAtMost(value, max)) {
    errors.push(issue(path, `${code}.too_long`, `${code} is too long.`));
    return false;
  }
  return true;
}

export function validateConnectionId(
  value: unknown,
  path: string,
  errors: ValidationIssue[],
  code = "narratorConnectionId",
) {
  if (value === null) return true;
  if (typeof value !== "string") {
    errors.push(issue(path, `${code}.type`, "Connection id must be a string or null."));
    return false;
  }
  if (value.trim().length === 0) {
    errors.push(issue(path, `${code}.required`, "Connection id must not be empty."));
    return false;
  }
  if (!codePointsAtMost(value, CAMPAIGN_LIMITS.connectionIdMax)) {
    errors.push(issue(path, `${code}.too_long`, "Connection id is too long."));
    return false;
  }
  if (RESERVED_CONNECTION_IDS.includes(value)) {
    errors.push(issue(path, `${code}.reserved`, "This connection id is not a saved Connection."));
    return false;
  }
  return true;
}

function validateTimestamp(value: unknown, path: string, errors: ValidationIssue[]) {
  if (typeof value !== "string" || Number.isNaN(Date.parse(value))) {
    errors.push(issue(path, "timestamp.invalid", "Timestamp must be an ISO date string."));
    return false;
  }
  return true;
}

function validateOwnerRefOrNull(value: unknown, path: string, errors: ValidationIssue[]): void {
  if (value === null) return;
  if (!isValidOwnerRef(value)) {
    errors.push(issue(path, `${path}.invalid`, "Owner link must name a character or persona, or be null."));
  }
}

function isPlainMapPrototype(value: unknown): value is Record<string, unknown> {
  if (!isPlainObject(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function validateNpcLinksPatchInput(value: unknown, errors: ValidationIssue[]): void {
  if (!isPlainMapPrototype(value)) {
    errors.push(issue("npcLinks", "npcLinks.type", "NPC links must be an object."));
    return;
  }
  const keys = Object.keys(value);
  if (keys.length > ART_LIMITS.npcLinksMax) {
    errors.push(issue("npcLinks", "npcLinks.too_long", "Too many NPC links in one request."));
    return;
  }
  for (const npcId of keys) {
    if (!NPC_ID_PATTERN.test(npcId)) {
      errors.push(issue("npcLinks", "npcLinks.invalid", "An NPC link key must be an NPC id."));
      continue;
    }
    const owner = value[npcId];
    if (owner !== null && !isValidOwnerRef(owner)) {
      errors.push(issue("npcLinks", "npcLinks.invalid", "An NPC link must name a character or persona."));
    }
  }
}

export function isValidCampaignId(value: unknown): value is string {
  return typeof value === "string" && CAMPAIGN_ID_PATTERN.test(value);
}

export function isValidCampaignSeed(value: unknown): value is string {
  return typeof value === "string" && RNG_KEY_PATTERN.test(value);
}

export type SavePointNameResult = { ok: true; name: string } | { ok: false; errors: ValidationIssue[] };

// Save point names are trimmed and must be 1 to 80 characters.
export function validateSavePointName(value: unknown, path = "name"): SavePointNameResult {
  if (typeof value !== "string") {
    return { ok: false, errors: [issue(path, "savePoint.name.type", "Save point name must be a string.")] };
  }
  const name = value.trim();
  if (name.length === 0) {
    return {
      ok: false,
      errors: [issue(path, "savePoint.name.required", "Save point name must not be empty.")],
    };
  }
  if (name.length > CAMPAIGN_LIMITS.savePointNameMax) {
    return {
      ok: false,
      errors: [issue(path, "savePoint.name.too_long", "Save point name is too long.")],
    };
  }
  return { ok: true, name };
}

export function validateSavePoints(
  value: unknown,
  path: string,
  errors: ValidationIssue[],
  options: CampaignValidationOptions = {},
): value is CampaignSavePoint[] {
  const errorLimit = errorLimitOf(options);
  const bounded = isBoundedValidation(options);
  const pushIssue = (entry: ValidationIssue) => {
    if (errors.length < errorLimit) errors.push(entry);
  };
  if (!Array.isArray(value)) {
    pushIssue(issue(path, "savePoints.type", "Save points must be an array."));
    return false;
  }
  if (value.length > CAMPAIGN_LIMITS.savePointsMax) {
    pushIssue(issue(path, "savePoints.too_long", "A campaign can keep at most 100 save points."));
    // A bounded caller does not scan an oversized list entry by entry.
    if (bounded) return true;
  }
  const seen = new Set<string>();
  for (let index = 0; index < value.length && errors.length < errorLimit; index += 1) {
    const raw = value[index];
    const entryPath = `${path}[${index}]`;
    if (!isPlainObject(raw)) {
      errors.push(issue(entryPath, "savePoint.type", "A save point must be an object."));
      continue;
    }
    const remaining = Math.max(0, errorLimit - errors.length);
    if (remaining > 0) {
      pushValidationIssues(errors, unknownKeys(raw, SAVE_POINT_KEYS, entryPath, remaining), errorLimit);
    }
    if (errors.length >= errorLimit) break;
    if (
      typeof raw.id !== "string" ||
      raw.id.trim().length === 0 ||
      raw.id.length > CAMPAIGN_LIMITS.savePointIdMax
    ) {
      pushIssue(issue(`${entryPath}.id`, "savePoint.id.invalid", "Save point id is not valid."));
    } else if (seen.has(raw.id)) {
      pushIssue(issue(`${entryPath}.id`, "savePoint.id.duplicate", "Save point id is not unique."));
    } else {
      seen.add(raw.id);
    }
    if (errors.length >= errorLimit) break;
    const nameResult = validateSavePointName(raw.name, `${entryPath}.name`);
    if (!nameResult.ok) {
      pushValidationIssues(errors, nameResult.errors, errorLimit);
    } else if (raw.name !== nameResult.name) {
      pushIssue(issue(`${entryPath}.name`, "savePoint.name.untrimmed", "Save point name must be trimmed."));
    }
    if (errors.length >= errorLimit) break;
    if (!isValidTurnId(raw.turnId)) {
      pushIssue(issue(`${entryPath}.turnId`, "savePoint.turnId.invalid", "Save point turn id is not valid."));
    }
    if (errors.length >= errorLimit) break;
    validateTimestamp(raw.createdAt, `${entryPath}.createdAt`, errors);
  }
  return true;
}

function validateChapterSavePointSkips(
  value: unknown,
  path: string,
  errors: ValidationIssue[],
  options: CampaignValidationOptions = {},
): value is string[] {
  const errorLimit = errorLimitOf(options);
  const bounded = isBoundedValidation(options);
  const pushIssue = (entry: ValidationIssue) => {
    if (errors.length < errorLimit) errors.push(entry);
  };
  if (!Array.isArray(value)) {
    pushIssue(issue(path, "chapterSavePointSkips.type", "Chapter save point skips must be an array."));
    return false;
  }
  if (value.length > CAMPAIGN_LIMITS.chapterSavePointSkipsMax) {
    pushIssue(
      issue(
        path,
        "chapterSavePointSkips.too_long",
        `A campaign can keep at most ${CAMPAIGN_LIMITS.chapterSavePointSkipsMax} chapter save point skips.`,
      ),
    );
    if (bounded) return true;
  }
  const seen = new Set<string>();
  for (let index = 0; index < value.length && errors.length < errorLimit; index += 1) {
    const entry = value[index];
    if (!isValidTurnId(entry)) {
      pushIssue(
        issue(`${path}[${index}]`, "chapterSavePointSkips.turnId.invalid", "Skipped turn id is not valid."),
      );
    } else if (seen.has(entry)) {
      pushIssue(
        issue(`${path}[${index}]`, "chapterSavePointSkips.turnId.duplicate", "Skipped turn id is repeated."),
      );
    } else {
      seen.add(entry);
    }
  }
  return true;
}

function parsePitchHistory(
  input: unknown,
  path: string,
  errors: ValidationIssue[],
  options: CampaignValidationOptions = {},
): PitchHistoryEntry[] | null {
  const errorLimit = errorLimitOf(options);
  const pushIssue = (entry: ValidationIssue) => {
    if (errors.length < errorLimit) errors.push(entry);
  };
  if (!Array.isArray(input)) {
    pushIssue(issue(path, "pitchHistory.type", "Pitch history must be an array."));
    return null;
  }
  const startLength = errors.length;
  const entries: PitchHistoryEntry[] = [];
  for (let index = 0; index < input.length && errors.length < errorLimit; index += 1) {
    const raw = input[index];
    const entryPath = `${path}[${index}]`;
    if (!isPlainObject(raw)) {
      errors.push(issue(entryPath, "pitchHistory.entry", "A pitch history entry must be an object."));
      continue;
    }
    const before = errors.length;
    pushValidationIssues(
      errors,
      unknownKeys(raw, PITCH_HISTORY_ENTRY_KEYS, entryPath, Math.max(0, errorLimit - errors.length)),
      errorLimit,
    );
    if (errors.length >= errorLimit) break;
    validateTimestamp(raw.at, `${entryPath}.at`, errors);
    if (typeof raw.notes !== "string") {
      pushIssue(issue(`${entryPath}.notes`, "pitchHistory.notes.type", "Pitch notes must be a string."));
    } else if (!codePointsAtMost(raw.notes, PITCH_LIMITS.feedbackMax)) {
      pushIssue(issue(`${entryPath}.notes`, "pitchHistory.notes.too_long", "Pitch notes are too long."));
    }
    if (typeof raw.pitch !== "string") {
      pushIssue(issue(`${entryPath}.pitch`, "pitchHistory.pitch.type", "Pitch text must be a string."));
    } else if (raw.pitch.trim().length === 0) {
      pushIssue(issue(`${entryPath}.pitch`, "pitchHistory.pitch.required", "Pitch text must not be empty."));
    } else if (!codePointsAtMost(raw.pitch, PITCH_LIMITS.renderedMax)) {
      pushIssue(issue(`${entryPath}.pitch`, "pitchHistory.pitch.too_long", "Pitch text is too long."));
    }
    if (errors.length >= errorLimit) break;
    const model = parseModelInfo(raw.model, `${entryPath}.model`, errors, {
      errorLimit: Math.max(0, errorLimit - errors.length),
    });
    if (errors.length > before || model === null) continue;
    entries.push({
      at: raw.at as string,
      notes: raw.notes as string,
      pitch: raw.pitch as string,
      model,
    });
  }
  if (errors.length === startLength) {
    const length = canonicalJsonLength(input);
    if (length === null) {
      pushIssue(issue(path, "pitchHistory.serialization", "Pitch history cannot be serialized."));
    } else if (length > PITCH_HISTORY_LIMITS.charactersMax) {
      pushIssue(issue(path, "pitchHistory.too_large", "Pitch history is too large."));
    }
  }
  if (errors.length > startLength) return null;
  return entries;
}

export function validateCampaignDocument(
  input: unknown,
  options: CampaignValidationOptions = {},
): CampaignValidationResult<Campaign> {
  const errorLimit = errorLimitOf(options);
  const bounded = isBoundedValidation(options);
  if (errorLimit <= 0) return { ok: false, errors: [] };
  if (!isPlainObject(input)) {
    return { ok: false, errors: [issue("", "campaign.type", "Campaign must be an object.")] };
  }
  const errors: ValidationIssue[] = unknownKeys(input, CAMPAIGN_KEYS, "", errorLimit);
  if (bounded && errors.length >= errorLimit) {
    return { ok: false, errors: errors.slice(0, errorLimit) };
  }
  if (input.schemaVersion !== CAMPAIGN_SCHEMA_VERSION) {
    errors.push(issue("schemaVersion", "schemaVersion.invalid", `Schema version must be ${SAVE_VERSION}.`));
  }
  if (!isValidCampaignId(input.id)) {
    errors.push(issue("id", "id.invalid", "Campaign id must start with tavola:campaign: and hold a UUID."));
  }
  validateTitle(input.title, "title", errors);
  validatePremise(input.premise, "premise", errors);
  validateTone(input.tone, "tone", errors);
  validateOptionalText(
    input.writingDirections,
    "writingDirections",
    "writingDirections",
    CAMPAIGN_LIMITS.writingDirectionsMax,
    errors,
  );
  validatePlayerName(input.playerName, "playerName", errors);
  validatePlayerDescription(input.playerDescription, "playerDescription", errors);
  validateOptionalText(
    input.contentBoundaries,
    "contentBoundaries",
    "contentBoundaries",
    CAMPAIGN_LIMITS.contentBoundariesMax,
    errors,
  );
  validateConnectionId(input.recordsConnectionId, "recordsConnectionId", errors, "recordsConnectionId");
  validateConnectionId(input.planConnectionId, "planConnectionId", errors, "planConnectionId");
  validateConnectionId(input.speakerConnectionId, "speakerConnectionId", errors, "speakerConnectionId");
  validateOptionalText(
    input.openingPlan,
    "openingPlan",
    "openingPlan",
    CAMPAIGN_LIMITS.openingPlanMax,
    errors,
  );
  if (typeof input.storeRawModelOutput !== "boolean") {
    errors.push(
      issue(
        "storeRawModelOutput",
        "storeRawModelOutput.invalid",
        "Store raw model output must be a boolean.",
      ),
    );
  }
  if (!Object.prototype.hasOwnProperty.call(input, "traits")) {
    errors.push(issue("traits", "traits.required", "Campaign traits must be present."));
  } else {
    validateCampaignTraits(input.traits, "traits", errors);
  }
  validateConnectionId(input.narratorConnectionId, "narratorConnectionId", errors);
  if (!isValidCampaignSeed(input.seed)) {
    errors.push(issue("seed", "seed.invalid", "Seed must be 32 lowercase hex characters."));
  }
  if (input.rulesVersion !== CAMPAIGN_RULES_VERSION) {
    errors.push(issue("rulesVersion", "rulesVersion.invalid", `Rules version must be ${SAVE_VERSION}.`));
  }
  if (
    typeof input.lifecycle !== "string" ||
    !CAMPAIGN_LIFECYCLES.includes(input.lifecycle as CampaignLifecycle)
  ) {
    errors.push(issue("lifecycle", "lifecycle.invalid", "Lifecycle must be ready or importing."));
  }
  if (bounded && errors.length >= errorLimit) {
    return { ok: false, errors: errors.slice(0, errorLimit) };
  }
  validateSavePoints(input.savePoints, "savePoints", errors, options);
  if (bounded && errors.length >= errorLimit) {
    return { ok: false, errors: errors.slice(0, errorLimit) };
  }
  validateChapterSavePointSkips(input.chapterSavePointSkips, "chapterSavePointSkips", errors, options);
  if (bounded && errors.length >= errorLimit) {
    return { ok: false, errors: errors.slice(0, errorLimit) };
  }
  const pitchHistory = parsePitchHistory(input.pitchHistory, "pitchHistory", errors, options);
  if (bounded && errors.length >= errorLimit) {
    return { ok: false, errors: errors.slice(0, errorLimit) };
  }
  if (!Object.prototype.hasOwnProperty.call(input, "playerOwner")) {
    errors.push(issue("playerOwner", "playerOwner.required", "Player owner link must be present."));
  } else {
    validateOwnerRefOrNull(input.playerOwner, "playerOwner", errors);
  }
  if (!Object.prototype.hasOwnProperty.call(input, "npcLinks")) {
    errors.push(issue("npcLinks", "npcLinks.required", "NPC links must be present."));
  } else {
    validateNpcLinks(input.npcLinks, "npcLinks", errors, options);
  }
  if (!Object.prototype.hasOwnProperty.call(input, "imageConnectionId")) {
    errors.push(
      issue("imageConnectionId", "imageConnectionId.required", "Image connection must be present."),
    );
  } else {
    validateConnectionId(input.imageConnectionId, "imageConnectionId", errors, "imageConnectionId");
  }
  if (!Object.prototype.hasOwnProperty.call(input, "artDirection")) {
    errors.push(issue("artDirection", "artDirection.required", "Art direction must be present."));
  } else {
    validateOptionalText(
      input.artDirection,
      "artDirection",
      "artDirection",
      CAMPAIGN_LIMITS.artDirectionMax,
      errors,
    );
  }
  if (!Object.prototype.hasOwnProperty.call(input, "art")) {
    errors.push(issue("art", "art.required", "Campaign art must be present."));
  } else {
    validateCampaignArt(input.art, isValidCampaignId(input.id) ? input.id : null, "art", errors, options);
  }
  if (bounded && errors.length >= errorLimit) {
    return { ok: false, errors: errors.slice(0, errorLimit) };
  }
  validateTimestamp(input.createdAt, "createdAt", errors);
  validateTimestamp(input.updatedAt, "updatedAt", errors);
  if (errors.length > 0) return { ok: false, errors: errors.slice(0, errorLimit) };
  return {
    ok: true,
    value: {
      schemaVersion: CAMPAIGN_SCHEMA_VERSION,
      id: input.id as string,
      title: input.title as string,
      premise: input.premise as string,
      tone: input.tone as string,
      writingDirections: input.writingDirections as string,
      playerName: input.playerName as string,
      playerDescription: input.playerDescription as string,
      contentBoundaries: input.contentBoundaries as string,
      recordsConnectionId: input.recordsConnectionId as string | null,
      planConnectionId: input.planConnectionId as string | null,
      speakerConnectionId: input.speakerConnectionId as string | null,
      openingPlan: input.openingPlan as string,
      storeRawModelOutput: input.storeRawModelOutput as boolean,
      traits: input.traits === null ? null : cloneCampaignTraits(input.traits as CampaignTraits),
      narratorConnectionId: input.narratorConnectionId as string | null,
      seed: input.seed as string,
      rulesVersion: CAMPAIGN_RULES_VERSION,
      lifecycle: input.lifecycle as CampaignLifecycle,
      savePoints: input.savePoints as CampaignSavePoint[],
      chapterSavePointSkips: input.chapterSavePointSkips as string[],
      pitchHistory: pitchHistory as PitchHistoryEntry[],
      playerOwner: input.playerOwner === null ? null : cloneOwnerRef(input.playerOwner as OwnerRef),
      npcLinks: cloneNpcLinks(input.npcLinks as Record<string, OwnerRef>),
      imageConnectionId: input.imageConnectionId as string | null,
      artDirection: input.artDirection as string,
      art: cloneCampaignArt(input.art as CampaignArt),
      createdAt: input.createdAt as string,
      updatedAt: input.updatedAt as string,
    },
  };
}

// Raw classification: only the current schema is read as a campaign. Older
// and newer documents are reported by their schema version and never migrated.
export function readCampaign(data: unknown, options: CampaignValidationOptions = {}): CampaignReadResult {
  if (!isPlainObject(data)) {
    return {
      ok: false,
      kind: "invalid",
      errors: [issue("", "campaign.type", "Campaign must be an object.")],
    };
  }
  if (typeof data.schemaVersion === "number" && Number.isInteger(data.schemaVersion)) {
    if (data.schemaVersion > CAMPAIGN_SCHEMA_VERSION) {
      return { ok: false, kind: "newer", schemaVersion: data.schemaVersion };
    }
    if (data.schemaVersion < CAMPAIGN_SCHEMA_VERSION) {
      return { ok: false, kind: "older", schemaVersion: data.schemaVersion };
    }
    const validation = validateCampaignDocument(data, options);
    if (!validation.ok) return { ok: false, kind: "invalid", errors: validation.errors };
    return {
      ok: true,
      campaign: validation.value,
      storedVersion: CAMPAIGN_SCHEMA_VERSION,
      needsPersist: false,
    };
  }
  return {
    ok: false,
    kind: "invalid",
    errors: [issue("schemaVersion", "schemaVersion.invalid", `Schema version must be ${SAVE_VERSION}.`)],
  };
}

export function campaignView(
  campaign: Campaign,
  options: { introducedNpcIds?: ReadonlySet<string> } = {},
): CampaignView {
  const { seed: _seed, pitchHistory: _pitchHistory, art: _art, npcLinks: storedLinks, ...rest } = campaign;
  const allowed = options.introducedNpcIds;
  const npcLinks: Record<string, OwnerRef> = {};
  if (allowed) {
    for (const npcId of Object.keys(storedLinks).sort()) {
      if (allowed.has(npcId)) npcLinks[npcId] = cloneOwnerRef(storedLinks[npcId]!);
    }
  }
  return { ...rest, npcLinks };
}

export function prepareCampaignFirstMutation(current: Campaign, seed: string, now: string): Campaign {
  if (!isValidCampaignSeed(seed)) {
    throw new Error("Seed must be 32 lowercase hex characters.");
  }
  if (current.seed !== null && !isValidCampaignSeed(current.seed)) {
    throw new Error("Stored seed is not valid.");
  }
  return {
    ...current,
    seed: current.seed ?? seed,
    updatedAt: now,
  };
}

export function validateCampaignCreateInput(input: unknown): CampaignValidationResult<CampaignCreateInput> {
  if (!isPlainObject(input)) {
    return { ok: false, errors: [issue("", "input.type", "Request body must be an object.")] };
  }
  const errors: ValidationIssue[] = unknownKeys(input, CREATE_KEYS, "");
  validateTitle(input.title, "title", errors);
  validatePremise(input.premise, "premise", errors);
  validateTone(input.tone, "tone", errors);
  const writingDirections = input.writingDirections === undefined ? "" : input.writingDirections;
  if (input.writingDirections !== undefined) {
    validateOptionalText(
      writingDirections,
      "writingDirections",
      "writingDirections",
      CAMPAIGN_LIMITS.writingDirectionsMax,
      errors,
    );
  }
  validatePlayerName(input.playerName, "playerName", errors);
  validatePlayerDescription(input.playerDescription, "playerDescription", errors);
  const contentBoundaries = input.contentBoundaries === undefined ? "" : input.contentBoundaries;
  if (input.contentBoundaries !== undefined) {
    validateOptionalText(
      contentBoundaries,
      "contentBoundaries",
      "contentBoundaries",
      CAMPAIGN_LIMITS.contentBoundariesMax,
      errors,
    );
  }
  const openingPlan = input.openingPlan === undefined ? "" : input.openingPlan;
  if (input.openingPlan !== undefined) {
    validateOptionalText(openingPlan, "openingPlan", "openingPlan", CAMPAIGN_LIMITS.openingPlanMax, errors);
  }
  const storeRawPresent = Object.prototype.hasOwnProperty.call(input, "storeRawModelOutput");
  const storeRawModelOutput = storeRawPresent ? input.storeRawModelOutput : true;
  if (storeRawPresent && typeof storeRawModelOutput !== "boolean") {
    errors.push(
      issue(
        "storeRawModelOutput",
        "storeRawModelOutput.invalid",
        "Store raw model output must be a boolean.",
      ),
    );
  }
  const connectionPresent = Object.prototype.hasOwnProperty.call(input, "narratorConnectionId");
  const connectionId = connectionPresent ? input.narratorConnectionId : null;
  if (connectionPresent) validateConnectionId(connectionId, "narratorConnectionId", errors);
  const recordsConnectionPresent = Object.prototype.hasOwnProperty.call(input, "recordsConnectionId");
  const recordsConnectionId = recordsConnectionPresent ? input.recordsConnectionId : null;
  if (recordsConnectionPresent) {
    validateConnectionId(recordsConnectionId, "recordsConnectionId", errors, "recordsConnectionId");
  }
  const planConnectionPresent = Object.prototype.hasOwnProperty.call(input, "planConnectionId");
  const planConnectionId = planConnectionPresent ? input.planConnectionId : null;
  if (planConnectionPresent) {
    validateConnectionId(planConnectionId, "planConnectionId", errors, "planConnectionId");
  }
  const speakerConnectionPresent = Object.prototype.hasOwnProperty.call(input, "speakerConnectionId");
  const speakerConnectionId = speakerConnectionPresent ? input.speakerConnectionId : null;
  if (speakerConnectionPresent) {
    validateConnectionId(speakerConnectionId, "speakerConnectionId", errors, "speakerConnectionId");
  }
  const playerOwnerPresent = Object.prototype.hasOwnProperty.call(input, "playerOwner");
  if (playerOwnerPresent) {
    validateOwnerRefOrNull(input.playerOwner, "playerOwner", errors);
  }
  const imageConnectionPresent = Object.prototype.hasOwnProperty.call(input, "imageConnectionId");
  const imageConnectionId = imageConnectionPresent ? input.imageConnectionId : null;
  if (imageConnectionPresent) {
    validateConnectionId(imageConnectionId, "imageConnectionId", errors, "imageConnectionId");
  }
  const artDirection = input.artDirection === undefined ? "" : input.artDirection;
  if (input.artDirection !== undefined) {
    validateOptionalText(
      artDirection,
      "artDirection",
      "artDirection",
      CAMPAIGN_LIMITS.artDirectionMax,
      errors,
    );
  }
  if (errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    value: {
      title: input.title as string,
      premise: input.premise as string,
      tone: input.tone as string,
      writingDirections: writingDirections as string,
      playerName: input.playerName as string,
      playerDescription: input.playerDescription as string,
      contentBoundaries: contentBoundaries as string,
      openingPlan: openingPlan as string,
      storeRawModelOutput: storeRawModelOutput as boolean,
      narratorConnectionId: connectionId as string | null,
      recordsConnectionId: recordsConnectionId as string | null,
      planConnectionId: planConnectionId as string | null,
      speakerConnectionId: speakerConnectionId as string | null,
      playerOwner:
        input.playerOwner != null && isValidOwnerRef(input.playerOwner)
          ? cloneOwnerRef(input.playerOwner)
          : null,
      imageConnectionId: imageConnectionId as string | null,
      artDirection: artDirection as string,
    },
  };
}

export function validateCampaignPatchInput(input: unknown): CampaignValidationResult<CampaignPatchInput> {
  if (!isPlainObject(input)) {
    return { ok: false, errors: [issue("", "input.type", "Request body must be an object.")] };
  }
  const errors: ValidationIssue[] = unknownKeys(input, PATCH_KEYS, "");
  if (!isPositiveInteger(input.expectedRevision)) {
    errors.push(
      issue("expectedRevision", "expectedRevision.invalid", "Expected revision must be a positive integer."),
    );
  }
  const changes: CampaignPatchChange = {};
  let changeCount = 0;
  if (Object.prototype.hasOwnProperty.call(input, "title")) {
    validateTitle(input.title, "title", errors);
    changes.title = input.title as string;
    changeCount += 1;
  }
  if (Object.prototype.hasOwnProperty.call(input, "premise")) {
    validatePremise(input.premise, "premise", errors);
    changes.premise = input.premise as string;
    changeCount += 1;
  }
  if (Object.prototype.hasOwnProperty.call(input, "tone")) {
    validateTone(input.tone, "tone", errors);
    changes.tone = input.tone as string;
    changeCount += 1;
  }
  if (Object.prototype.hasOwnProperty.call(input, "writingDirections")) {
    validateOptionalText(
      input.writingDirections,
      "writingDirections",
      "writingDirections",
      CAMPAIGN_LIMITS.writingDirectionsMax,
      errors,
    );
    changes.writingDirections = input.writingDirections as string;
    changeCount += 1;
  }
  if (Object.prototype.hasOwnProperty.call(input, "playerName")) {
    validatePlayerName(input.playerName, "playerName", errors);
    changes.playerName = input.playerName as string;
    changeCount += 1;
  }
  if (Object.prototype.hasOwnProperty.call(input, "playerDescription")) {
    validatePlayerDescription(input.playerDescription, "playerDescription", errors);
    changes.playerDescription = input.playerDescription as string;
    changeCount += 1;
  }
  if (Object.prototype.hasOwnProperty.call(input, "contentBoundaries")) {
    validateOptionalText(
      input.contentBoundaries,
      "contentBoundaries",
      "contentBoundaries",
      CAMPAIGN_LIMITS.contentBoundariesMax,
      errors,
    );
    changes.contentBoundaries = input.contentBoundaries as string;
    changeCount += 1;
  }
  if (Object.prototype.hasOwnProperty.call(input, "narratorConnectionId")) {
    validateConnectionId(input.narratorConnectionId, "narratorConnectionId", errors);
    changes.narratorConnectionId = input.narratorConnectionId as string | null;
    changeCount += 1;
  }
  if (Object.prototype.hasOwnProperty.call(input, "recordsConnectionId")) {
    validateConnectionId(input.recordsConnectionId, "recordsConnectionId", errors, "recordsConnectionId");
    changes.recordsConnectionId = input.recordsConnectionId as string | null;
    changeCount += 1;
  }
  if (Object.prototype.hasOwnProperty.call(input, "planConnectionId")) {
    validateConnectionId(input.planConnectionId, "planConnectionId", errors, "planConnectionId");
    changes.planConnectionId = input.planConnectionId as string | null;
    changeCount += 1;
  }
  if (Object.prototype.hasOwnProperty.call(input, "speakerConnectionId")) {
    validateConnectionId(input.speakerConnectionId, "speakerConnectionId", errors, "speakerConnectionId");
    changes.speakerConnectionId = input.speakerConnectionId as string | null;
    changeCount += 1;
  }
  if (Object.prototype.hasOwnProperty.call(input, "openingPlan")) {
    validateOptionalText(
      input.openingPlan,
      "openingPlan",
      "openingPlan",
      CAMPAIGN_LIMITS.openingPlanMax,
      errors,
    );
    changes.openingPlan = input.openingPlan as string;
    changeCount += 1;
  }
  if (Object.prototype.hasOwnProperty.call(input, "storeRawModelOutput")) {
    if (typeof input.storeRawModelOutput !== "boolean") {
      errors.push(
        issue(
          "storeRawModelOutput",
          "storeRawModelOutput.invalid",
          "Store raw model output must be a boolean.",
        ),
      );
    } else {
      changes.storeRawModelOutput = input.storeRawModelOutput;
      changeCount += 1;
    }
  }
  if (Object.prototype.hasOwnProperty.call(input, "traits")) {
    if (validateCampaignTraits(input.traits, "traits", errors)) {
      changes.traits = input.traits === null ? null : cloneCampaignTraits(input.traits);
      changeCount += 1;
    }
  }
  if (Object.prototype.hasOwnProperty.call(input, "playerOwner")) {
    validateOwnerRefOrNull(input.playerOwner, "playerOwner", errors);
    if (input.playerOwner === null) changes.playerOwner = null;
    else if (isValidOwnerRef(input.playerOwner)) changes.playerOwner = cloneOwnerRef(input.playerOwner);
    changeCount += 1;
  }
  if (Object.prototype.hasOwnProperty.call(input, "npcLinks")) {
    validateNpcLinksPatchInput(input.npcLinks, errors);
    if (isPlainMapPrototype(input.npcLinks)) {
      const links: Record<string, OwnerRef | null> = {};
      for (const npcId of Object.keys(input.npcLinks)) {
        const owner = input.npcLinks[npcId];
        links[npcId] = owner === null ? null : isValidOwnerRef(owner) ? cloneOwnerRef(owner) : null;
      }
      changes.npcLinks = links;
      changeCount += 1;
    }
  }
  if (Object.prototype.hasOwnProperty.call(input, "imageConnectionId")) {
    validateConnectionId(input.imageConnectionId, "imageConnectionId", errors, "imageConnectionId");
    changes.imageConnectionId = input.imageConnectionId as string | null;
    changeCount += 1;
  }
  if (Object.prototype.hasOwnProperty.call(input, "artDirection")) {
    validateOptionalText(
      input.artDirection,
      "artDirection",
      "artDirection",
      CAMPAIGN_LIMITS.artDirectionMax,
      errors,
    );
    changes.artDirection = input.artDirection as string;
    changeCount += 1;
  }
  if (changeCount === 0) {
    errors.push(issue("changes", "changes.empty", "The request must change at least one field."));
  }
  if (errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    value: {
      expectedRevision: input.expectedRevision as number,
      changes,
    },
  };
}

export function createCampaignDocument(input: {
  id: string;
  data: CampaignCreateInput;
  now: string;
  seed: string;
}): Campaign {
  if (!isValidCampaignSeed(input.seed)) {
    throw new Error("Seed must be 32 lowercase hex characters.");
  }
  return {
    schemaVersion: CAMPAIGN_SCHEMA_VERSION,
    id: input.id,
    title: input.data.title,
    premise: input.data.premise,
    tone: input.data.tone,
    writingDirections: input.data.writingDirections,
    playerName: input.data.playerName,
    playerDescription: input.data.playerDescription,
    contentBoundaries: input.data.contentBoundaries,
    recordsConnectionId: input.data.recordsConnectionId ?? null,
    planConnectionId: input.data.planConnectionId ?? null,
    speakerConnectionId: input.data.speakerConnectionId ?? null,
    openingPlan: input.data.openingPlan ?? "",
    storeRawModelOutput: input.data.storeRawModelOutput ?? true,
    traits: null,
    narratorConnectionId: input.data.narratorConnectionId,
    seed: input.seed,
    rulesVersion: CAMPAIGN_RULES_VERSION,
    lifecycle: "ready",
    savePoints: [],
    chapterSavePointSkips: [],
    pitchHistory: [],
    playerOwner: input.data.playerOwner ? cloneOwnerRef(input.data.playerOwner) : null,
    npcLinks: {},
    imageConnectionId: input.data.imageConnectionId ?? null,
    artDirection: input.data.artDirection ?? "",
    art: emptyCampaignArt(),
    createdAt: input.now,
    updatedAt: input.now,
  };
}

export function applyCampaignPatch(current: Campaign, changes: CampaignPatchChange, now: string): Campaign {
  const npcLinks = cloneNpcLinks(current.npcLinks);
  if (changes.npcLinks !== undefined) {
    for (const npcId of Object.keys(changes.npcLinks).sort()) {
      const owner = changes.npcLinks[npcId];
      if (owner === null || owner === undefined) delete npcLinks[npcId];
      else if (isValidOwnerRef(owner)) npcLinks[npcId] = cloneOwnerRef(owner);
    }
  }
  return {
    ...current,
    title: changes.title ?? current.title,
    premise: changes.premise ?? current.premise,
    tone: changes.tone ?? current.tone,
    writingDirections: changes.writingDirections ?? current.writingDirections,
    playerName: changes.playerName ?? current.playerName,
    playerDescription: changes.playerDescription ?? current.playerDescription,
    contentBoundaries: changes.contentBoundaries ?? current.contentBoundaries,
    narratorConnectionId:
      changes.narratorConnectionId !== undefined
        ? changes.narratorConnectionId
        : current.narratorConnectionId,
    recordsConnectionId:
      changes.recordsConnectionId !== undefined ? changes.recordsConnectionId : current.recordsConnectionId,
    planConnectionId:
      changes.planConnectionId !== undefined ? changes.planConnectionId : current.planConnectionId,
    speakerConnectionId:
      changes.speakerConnectionId !== undefined ? changes.speakerConnectionId : current.speakerConnectionId,
    openingPlan: changes.openingPlan ?? current.openingPlan,
    storeRawModelOutput:
      changes.storeRawModelOutput !== undefined ? changes.storeRawModelOutput : current.storeRawModelOutput,
    traits:
      changes.traits !== undefined
        ? changes.traits === null
          ? null
          : cloneCampaignTraits(changes.traits)
        : current.traits,
    playerOwner:
      changes.playerOwner !== undefined
        ? changes.playerOwner === null
          ? null
          : cloneOwnerRef(changes.playerOwner)
        : current.playerOwner === null
          ? null
          : cloneOwnerRef(current.playerOwner),
    npcLinks,
    imageConnectionId:
      changes.imageConnectionId !== undefined ? changes.imageConnectionId : current.imageConnectionId,
    artDirection: changes.artDirection ?? current.artDirection,
    updatedAt: now,
  };
}

export type PitchTextResult = { ok: true; value: string } | { ok: false; errors: ValidationIssue[] };

// A draft Story pitch may be empty. Every saved or committed pitch is a string
// of at most CAMPAIGN_LIMITS.openingPlanMax code points.
export function validateOpeningPlanText(value: unknown, path = "openingPlan"): PitchTextResult {
  if (typeof value !== "string") {
    return { ok: false, errors: [issue(path, "openingPlan.type", "Story pitch must be a string.")] };
  }
  if (!codePointsAtMost(value, CAMPAIGN_LIMITS.openingPlanMax)) {
    return {
      ok: false,
      errors: [issue(path, "openingPlan.too_long", "Story pitch is too long.")],
    };
  }
  return { ok: true, value };
}

export function isNonEmptyPitch(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

// A fresh opening starts from a non-empty saved Story pitch.
export function validatePitchForOpening(
  campaign: Pick<Campaign, "openingPlan">,
): { ok: true; pitch: string } | { ok: false; errors: ValidationIssue[] } {
  if (!isNonEmptyPitch(campaign.openingPlan)) {
    return {
      ok: false,
      errors: [issue("openingPlan", "pitch.required", "An opening needs a saved, non-empty Story pitch.")],
    };
  }
  const checked = validateOpeningPlanText(campaign.openingPlan);
  if (!checked.ok) return checked;
  return { ok: true, pitch: campaign.openingPlan };
}

export function pitchLockedIssue(path = "openingPlan"): ValidationIssue {
  return issue(path, "pitch_locked", "The Story pitch is locked after the opening.");
}

// After an opening commits, a patch may not change the Story pitch.
export function validatePitchPatchLock(input: {
  current: Pick<Campaign, "openingPlan">;
  openingPlan: string | undefined;
  hasCommittedOpening: boolean;
}): { ok: true } | { ok: false; errors: ValidationIssue[] } {
  if (!input.hasCommittedOpening || input.openingPlan === undefined) return { ok: true };
  if (input.openingPlan === input.current.openingPlan) return { ok: true };
  return { ok: false, errors: [pitchLockedIssue()] };
}

// Import requires a non-empty Story pitch whenever an opening exists.
export function committedPitchIssue(
  campaign: Pick<Campaign, "openingPlan">,
  hasOpening: boolean,
): ValidationIssue | null {
  if (!hasOpening) return null;
  if (!isNonEmptyPitch(campaign.openingPlan)) {
    return issue(
      "openingPlan",
      "pitch.required",
      "A campaign with an opening needs a non-empty Story pitch.",
    );
  }
  if (!codePointsAtMost(campaign.openingPlan, CAMPAIGN_LIMITS.openingPlanMax)) {
    return issue("openingPlan", "openingPlan.too_long", "Story pitch is too long.");
  }
  return null;
}
