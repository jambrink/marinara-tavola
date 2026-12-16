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
import { RNG_KEY_PATTERN } from "./limits.ts";
import { isValidTurnId } from "./ids.ts";

export const CAMPAIGN_SCHEMA_VERSION = 2 as const;
export const CAMPAIGN_DOCUMENT_KIND = "campaign";
export const CAMPAIGN_ID_PREFIX = "tavola:campaign:";
export const CAMPAIGN_RULES_VERSION = 1 as const;

export const CAMPAIGN_LIMITS = Object.freeze({
  titleMax: 120,
  premiseMax: 4000,
  toneMax: 120,
  writingDirectionsMax: 4000,
  playerNameMax: 80,
  playerDescriptionMax: 2000,
  contentSettingMax: 200,
  contentLimitsMax: 2000,
  connectionIdMax: 200,
  savePointsMax: 100,
  savePointNameMax: 80,
  savePointIdMax: 80,
});

export const CAMPAIGN_LIFECYCLES = ["ready", "importing"] as const;
export type CampaignLifecycle = (typeof CAMPAIGN_LIFECYCLES)[number];

const CAMPAIGN_ID_PATTERN =
  /^tavola:campaign:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

// Engine pseudo connection ids that do not name one saved Connection.
export const RESERVED_CONNECTION_IDS = Object.freeze(["random", "__local_sidecar__"]);

export interface CampaignSavePoint {
  id: string;
  name: string;
  turnId: string;
  createdAt: string;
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
  contentSetting: string;
  contentLimits: string;
  narratorConnectionId: string | null;
  seed: string | null;
  rulesVersion: typeof CAMPAIGN_RULES_VERSION;
  lifecycle: CampaignLifecycle;
  savePoints: CampaignSavePoint[];
  createdAt: string;
  updatedAt: string;
}

export type CampaignView = Omit<Campaign, "seed">;

export interface CampaignCreateInput {
  title: string;
  premise: string;
  tone: string;
  writingDirections: string;
  playerName: string;
  playerDescription: string;
  contentSetting: string;
  contentLimits: string;
  narratorConnectionId: string | null;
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
  contentSetting?: string;
  contentLimits?: string;
  narratorConnectionId?: string | null;
}

export type CampaignValidationResult<T> = { ok: true; value: T } | { ok: false; errors: ValidationIssue[] };

export interface CampaignValidationOptions extends ValidationOptions {}

export type CampaignReadResult =
  | {
      ok: true;
      campaign: Campaign;
      storedVersion: 1 | 2;
      needsPersist: boolean;
    }
  | { ok: false; kind: "invalid"; errors: ValidationIssue[] }
  | { ok: false; kind: "unsupported"; schemaVersion: number };

const CAMPAIGN_KEYS = [
  "schemaVersion",
  "id",
  "title",
  "premise",
  "tone",
  "writingDirections",
  "playerName",
  "playerDescription",
  "contentSetting",
  "contentLimits",
  "narratorConnectionId",
  "seed",
  "rulesVersion",
  "lifecycle",
  "savePoints",
  "createdAt",
  "updatedAt",
] as const;

const CAMPAIGN_V1_KEYS = [
  "schemaVersion",
  "id",
  "title",
  "premise",
  "tone",
  "playerName",
  "playerDescription",
  "narratorConnectionId",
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
  "contentSetting",
  "contentLimits",
  "narratorConnectionId",
] as const;

const PATCH_KEYS = [
  "expectedRevision",
  "title",
  "premise",
  "tone",
  "writingDirections",
  "playerName",
  "playerDescription",
  "contentSetting",
  "contentLimits",
  "narratorConnectionId",
] as const;

const SAVE_POINT_KEYS = ["id", "name", "turnId", "createdAt"] as const;

function validateTitle(value: unknown, path: string, errors: ValidationIssue[]) {
  if (typeof value !== "string") {
    errors.push(issue(path, "title.type", "Title must be a string."));
    return false;
  }
  if (value.trim().length === 0) {
    errors.push(issue(path, "title.required", "Title must not be empty."));
    return false;
  }
  if (value.length > CAMPAIGN_LIMITS.titleMax) {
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
  if (value.length > CAMPAIGN_LIMITS.premiseMax) {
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
  if (value.length > CAMPAIGN_LIMITS.toneMax) {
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
  if (value.length > CAMPAIGN_LIMITS.playerNameMax) {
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
  if (value.length > CAMPAIGN_LIMITS.playerDescriptionMax) {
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
  if (value.length > max) {
    errors.push(issue(path, `${code}.too_long`, `${code} is too long.`));
    return false;
  }
  return true;
}

function validateConnectionId(value: unknown, path: string, errors: ValidationIssue[]) {
  if (value === null) return true;
  if (typeof value !== "string") {
    errors.push(issue(path, "narratorConnectionId.type", "Connection id must be a string or null."));
    return false;
  }
  if (value.trim().length === 0) {
    errors.push(issue(path, "narratorConnectionId.required", "Connection id must not be empty."));
    return false;
  }
  if (value.length > CAMPAIGN_LIMITS.connectionIdMax) {
    errors.push(issue(path, "narratorConnectionId.too_long", "Connection id is too long."));
    return false;
  }
  if (RESERVED_CONNECTION_IDS.includes(value)) {
    errors.push(
      issue(path, "narratorConnectionId.reserved", "This connection id is not a saved Connection."),
    );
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
    errors.push(issue("schemaVersion", "schemaVersion.invalid", "Schema version must be 2."));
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
    input.contentSetting,
    "contentSetting",
    "contentSetting",
    CAMPAIGN_LIMITS.contentSettingMax,
    errors,
  );
  validateOptionalText(
    input.contentLimits,
    "contentLimits",
    "contentLimits",
    CAMPAIGN_LIMITS.contentLimitsMax,
    errors,
  );
  validateConnectionId(input.narratorConnectionId, "narratorConnectionId", errors);
  if (!isValidCampaignSeed(input.seed)) {
    errors.push(issue("seed", "seed.invalid", "Seed must be 32 lowercase hex characters."));
  }
  if (input.rulesVersion !== CAMPAIGN_RULES_VERSION) {
    errors.push(issue("rulesVersion", "rulesVersion.invalid", "Rules version must be 1."));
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
  if (!validateSavePoints(input.savePoints, "savePoints", errors, options)) {
    // Errors were recorded above.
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
      contentSetting: input.contentSetting as string,
      contentLimits: input.contentLimits as string,
      narratorConnectionId: input.narratorConnectionId as string | null,
      seed: input.seed as string,
      rulesVersion: CAMPAIGN_RULES_VERSION,
      lifecycle: input.lifecycle as CampaignLifecycle,
      savePoints: input.savePoints as CampaignSavePoint[],
      createdAt: input.createdAt as string,
      updatedAt: input.updatedAt as string,
    },
  };
}

export function validateCampaignV1Document(
  input: unknown,
): CampaignValidationResult<
  Omit<
    Campaign,
    | "schemaVersion"
    | "writingDirections"
    | "contentSetting"
    | "contentLimits"
    | "seed"
    | "rulesVersion"
    | "lifecycle"
    | "savePoints"
  > & { schemaVersion: 1 }
> {
  if (!isPlainObject(input)) {
    return { ok: false, errors: [issue("", "campaign.type", "Campaign must be an object.")] };
  }
  const errors: ValidationIssue[] = unknownKeys(input, CAMPAIGN_V1_KEYS, "");
  if (input.schemaVersion !== 1) {
    errors.push(issue("schemaVersion", "schemaVersion.invalid", "Schema version must be 1."));
  }
  if (!isValidCampaignId(input.id)) {
    errors.push(issue("id", "id.invalid", "Campaign id must start with tavola:campaign: and hold a UUID."));
  }
  validateTitle(input.title, "title", errors);
  validatePremise(input.premise, "premise", errors);
  validateTone(input.tone, "tone", errors);
  validatePlayerName(input.playerName, "playerName", errors);
  validatePlayerDescription(input.playerDescription, "playerDescription", errors);
  validateConnectionId(input.narratorConnectionId, "narratorConnectionId", errors);
  validateTimestamp(input.createdAt, "createdAt", errors);
  validateTimestamp(input.updatedAt, "updatedAt", errors);
  if (errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    value: {
      schemaVersion: 1,
      id: input.id as string,
      title: input.title as string,
      premise: input.premise as string,
      tone: input.tone as string,
      playerName: input.playerName as string,
      playerDescription: input.playerDescription as string,
      narratorConnectionId: input.narratorConnectionId as string | null,
      createdAt: input.createdAt as string,
      updatedAt: input.updatedAt as string,
    },
  };
}

export function readCampaign(data: unknown): CampaignReadResult {
  if (!isPlainObject(data)) {
    return {
      ok: false,
      kind: "invalid",
      errors: [issue("", "campaign.type", "Campaign must be an object.")],
    };
  }
  if (typeof data.schemaVersion === "number" && Number.isInteger(data.schemaVersion)) {
    if (data.schemaVersion > CAMPAIGN_SCHEMA_VERSION) {
      return { ok: false, kind: "unsupported", schemaVersion: data.schemaVersion };
    }
    if (data.schemaVersion === CAMPAIGN_SCHEMA_VERSION) {
      const validation = validateCampaignDocument(data);
      if (!validation.ok) return { ok: false, kind: "invalid", errors: validation.errors };
      return { ok: true, campaign: validation.value, storedVersion: 2, needsPersist: false };
    }
    if (data.schemaVersion === 1) {
      const validation = validateCampaignV1Document(data);
      if (!validation.ok) return { ok: false, kind: "invalid", errors: validation.errors };
      const v1 = validation.value;
      const migrated: Campaign = {
        schemaVersion: CAMPAIGN_SCHEMA_VERSION,
        id: v1.id,
        title: v1.title,
        premise: v1.premise,
        tone: v1.tone,
        writingDirections: "",
        playerName: v1.playerName,
        playerDescription: v1.playerDescription,
        contentSetting: "",
        contentLimits: "",
        narratorConnectionId: v1.narratorConnectionId,
        seed: null,
        rulesVersion: CAMPAIGN_RULES_VERSION,
        lifecycle: "ready",
        savePoints: [],
        createdAt: v1.createdAt,
        updatedAt: v1.updatedAt,
      };
      return { ok: true, campaign: migrated, storedVersion: 1, needsPersist: true };
    }
  }
  return {
    ok: false,
    kind: "invalid",
    errors: [issue("schemaVersion", "schemaVersion.invalid", "Schema version must be 1 or 2.")],
  };
}

export function campaignView(campaign: Campaign): CampaignView {
  const { seed: _seed, ...view } = campaign;
  return view;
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
    schemaVersion: CAMPAIGN_SCHEMA_VERSION,
    writingDirections: current.writingDirections ?? "",
    contentSetting: current.contentSetting ?? "",
    contentLimits: current.contentLimits ?? "",
    seed: current.seed ?? seed,
    rulesVersion: CAMPAIGN_RULES_VERSION,
    lifecycle: current.lifecycle ?? "ready",
    savePoints: current.savePoints ?? [],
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
  const contentSetting = input.contentSetting === undefined ? "" : input.contentSetting;
  if (input.contentSetting !== undefined) {
    validateOptionalText(
      contentSetting,
      "contentSetting",
      "contentSetting",
      CAMPAIGN_LIMITS.contentSettingMax,
      errors,
    );
  }
  const contentLimits = input.contentLimits === undefined ? "" : input.contentLimits;
  if (input.contentLimits !== undefined) {
    validateOptionalText(
      contentLimits,
      "contentLimits",
      "contentLimits",
      CAMPAIGN_LIMITS.contentLimitsMax,
      errors,
    );
  }
  const connectionPresent = Object.prototype.hasOwnProperty.call(input, "narratorConnectionId");
  const connectionId = connectionPresent ? input.narratorConnectionId : null;
  if (connectionPresent) validateConnectionId(connectionId, "narratorConnectionId", errors);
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
      contentSetting: contentSetting as string,
      contentLimits: contentLimits as string,
      narratorConnectionId: connectionId as string | null,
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
  if (Object.prototype.hasOwnProperty.call(input, "contentSetting")) {
    validateOptionalText(
      input.contentSetting,
      "contentSetting",
      "contentSetting",
      CAMPAIGN_LIMITS.contentSettingMax,
      errors,
    );
    changes.contentSetting = input.contentSetting as string;
    changeCount += 1;
  }
  if (Object.prototype.hasOwnProperty.call(input, "contentLimits")) {
    validateOptionalText(
      input.contentLimits,
      "contentLimits",
      "contentLimits",
      CAMPAIGN_LIMITS.contentLimitsMax,
      errors,
    );
    changes.contentLimits = input.contentLimits as string;
    changeCount += 1;
  }
  if (Object.prototype.hasOwnProperty.call(input, "narratorConnectionId")) {
    validateConnectionId(input.narratorConnectionId, "narratorConnectionId", errors);
    changes.narratorConnectionId = input.narratorConnectionId as string | null;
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
    contentSetting: input.data.contentSetting,
    contentLimits: input.data.contentLimits,
    narratorConnectionId: input.data.narratorConnectionId,
    seed: input.seed,
    rulesVersion: CAMPAIGN_RULES_VERSION,
    lifecycle: "ready",
    savePoints: [],
    createdAt: input.now,
    updatedAt: input.now,
  };
}

export function applyCampaignPatch(current: Campaign, changes: CampaignPatchChange, now: string): Campaign {
  return {
    ...current,
    title: changes.title ?? current.title,
    premise: changes.premise ?? current.premise,
    tone: changes.tone ?? current.tone,
    writingDirections: changes.writingDirections ?? current.writingDirections,
    playerName: changes.playerName ?? current.playerName,
    playerDescription: changes.playerDescription ?? current.playerDescription,
    contentSetting: changes.contentSetting ?? current.contentSetting,
    contentLimits: changes.contentLimits ?? current.contentLimits,
    narratorConnectionId:
      changes.narratorConnectionId !== undefined
        ? changes.narratorConnectionId
        : current.narratorConnectionId,
    updatedAt: now,
  };
}
