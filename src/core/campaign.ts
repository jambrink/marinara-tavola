import { isPlainObject, isPositiveInteger, issue, unknownKeys, type ValidationIssue } from "./issues.ts";

export const CAMPAIGN_SCHEMA_VERSION = 1 as const;
export const CAMPAIGN_DOCUMENT_KIND = "campaign";
export const CAMPAIGN_ID_PREFIX = "tavola:campaign:";

export const CAMPAIGN_LIMITS = Object.freeze({
  titleMax: 120,
  premiseMax: 4000,
  toneMax: 120,
  playerNameMax: 80,
  playerDescriptionMax: 2000,
  connectionIdMax: 200,
});

const CAMPAIGN_ID_PATTERN =
  /^tavola:campaign:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

// Engine pseudo connection ids that do not name one saved Connection.
export const RESERVED_CONNECTION_IDS = Object.freeze(["random", "__local_sidecar__"]);

export interface Campaign {
  schemaVersion: typeof CAMPAIGN_SCHEMA_VERSION;
  id: string;
  title: string;
  premise: string;
  tone: string;
  playerName: string;
  playerDescription: string;
  narratorConnectionId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CampaignCreateInput {
  title: string;
  premise: string;
  tone: string;
  playerName: string;
  playerDescription: string;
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
  playerName?: string;
  playerDescription?: string;
  narratorConnectionId?: string | null;
}

export type CampaignValidationResult<T> = { ok: true; value: T } | { ok: false; errors: ValidationIssue[] };

const CAMPAIGN_KEYS = [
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
  "playerName",
  "playerDescription",
  "narratorConnectionId",
] as const;

const PATCH_KEYS = [
  "expectedRevision",
  "title",
  "premise",
  "tone",
  "playerName",
  "playerDescription",
  "narratorConnectionId",
] as const;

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

export function validateCampaignDocument(input: unknown): CampaignValidationResult<Campaign> {
  if (!isPlainObject(input)) {
    return { ok: false, errors: [issue("", "campaign.type", "Campaign must be an object.")] };
  }
  const errors: ValidationIssue[] = unknownKeys(input, CAMPAIGN_KEYS, "");
  if (input.schemaVersion !== CAMPAIGN_SCHEMA_VERSION) {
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
      schemaVersion: CAMPAIGN_SCHEMA_VERSION,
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

export function validateCampaignCreateInput(input: unknown): CampaignValidationResult<CampaignCreateInput> {
  if (!isPlainObject(input)) {
    return { ok: false, errors: [issue("", "input.type", "Request body must be an object.")] };
  }
  const errors: ValidationIssue[] = unknownKeys(input, CREATE_KEYS, "");
  validateTitle(input.title, "title", errors);
  validatePremise(input.premise, "premise", errors);
  validateTone(input.tone, "tone", errors);
  validatePlayerName(input.playerName, "playerName", errors);
  validatePlayerDescription(input.playerDescription, "playerDescription", errors);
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
      playerName: input.playerName as string,
      playerDescription: input.playerDescription as string,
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
}): Campaign {
  return {
    schemaVersion: CAMPAIGN_SCHEMA_VERSION,
    id: input.id,
    title: input.data.title,
    premise: input.data.premise,
    tone: input.data.tone,
    playerName: input.data.playerName,
    playerDescription: input.data.playerDescription,
    narratorConnectionId: input.data.narratorConnectionId,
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
    playerName: changes.playerName ?? current.playerName,
    playerDescription: changes.playerDescription ?? current.playerDescription,
    narratorConnectionId:
      changes.narratorConnectionId !== undefined
        ? changes.narratorConnectionId
        : current.narratorConnectionId,
    updatedAt: now,
  };
}
