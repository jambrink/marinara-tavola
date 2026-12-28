import {
  errorLimitOf,
  isBoundedValidation,
  isPlainObject,
  isIntegerInRange,
  issue,
  pushValidationIssues,
  unknownKeys,
  type ValidationIssue,
  type ValidationOptions,
} from "./issues.ts";
import { isValidCampaignDocumentId, isValidTurnId } from "./ids.ts";
import { NOTICE_CODES } from "./codes.ts";
import {
  FACT_KINDS,
  FACT_ID_PATTERN,
  LOCAL_REF_PATTERN,
  MOVE_ACK_OUTCOMES,
  MOVE_ID_PATTERN,
  NPC_ID_PATTERN,
  NPC_TEXT_FIELDS,
  NPC_TEXT_LIMITS,
  PLAYER_REF,
  PRESSURE_ID_PATTERN,
  PRESSURE_STATUSES,
  PROBE_LIMITS,
  QUEST_ID_PATTERN,
  QUEST_TEXT_FIELDS,
  QUEST_TEXT_LIMITS,
  QUEST_KINDS,
  QUEST_STATUSES,
  RAW_OUTPUT_ATTEMPTS,
  RAW_OUTPUT_LIMITS,
  RECORD_ID_PATTERN,
  SAFE_REQUEST_ID_PATTERN,
  SHA256_HEX_PATTERN,
  THREAD_ID_PATTERN,
  TURN_ACT_ACTION_KINDS,
  type FactKind,
  type MoveAckOutcome,
  type PressureStatus,
  type NpcTextField,
  type QuestKind,
  type QuestTextField,
  type QuestStatus,
  type RawOutputAttempt,
  type TurnActActionKind,
  type TurnSuggestion,
} from "./limits.ts";
export type { TurnSuggestion };
import { isNotice, NOTICE_LIMITS, type Notice } from "./notices.ts";
import { isOpenQuestStatus } from "./transitions.ts";
import { PROMPT_CUT_LIMITS } from "./prompt-base.ts";
import type { ValidatedChanges } from "./response.ts";
import {
  TIME_DAY_MAX,
  TIME_DAY_MIN,
  TIME_PARTS,
  compareWorldTime,
  isTimePart,
  storyEnded,
  validateWorldSnapshot,
  type WorldSnapshot,
  type WorldTime,
} from "./world.ts";
import { THREAD_LEFT_BEHIND_OUTCOME_MAX } from "./plan.ts";
import { canonicalJson, canonicalJsonLength, codePointLength, codePointsAtMost } from "./canonical.ts";
import {
  CHECK_BANDS,
  CHECK_ID_PATTERN,
  bandForTotal,
  checkIdFor,
  isInstantOffer,
  validateCheckOffer,
  type CheckBand,
  type CheckOffer,
} from "./check.ts";
import { RULES, rulesForVersion, RULES_VERSION } from "./rules.ts";
import { SAVE_VERSION } from "./save-version.ts";
import { TURN_MOVE_OUTCOMES, type TurnMove, type TurnMoveOutcome } from "./moves.ts";
import { canonicalizeCorrectionEdits, type CorrectionEdit } from "./correction.ts";
import {
  TURN_DIRECTION_KINDS,
  type ChapterCard,
  type ChapterReplanCopy,
  type ChapterReplanCopyMode,
  type TurnDirection,
  type TurnDirectionKind,
} from "./arcs.ts";
import type { ValidatedPressureCreate } from "./response.ts";
import { PLAN_THREAD_STAGES, type PlanThread, type WorldPlan } from "./world.ts";

export const TURN_SCHEMA_VERSION = SAVE_VERSION;
export const TURN_DOCUMENT_KIND = "turn";
export const TURN_KINDS = ["opening", "act", "correction", "roll", "back_off"] as const;
export type TurnKind = (typeof TURN_KINDS)[number];

export interface TurnOpeningRequestTuple {
  kind: "opening";
  parentRequestId: null;
  expectedHeadRequestId: string | null;
  regenerateTargetRequestId: string | null;
  action: null;
}

export interface TurnActRequestTuple {
  kind: "act";
  parentRequestId: string;
  expectedHeadRequestId: string;
  regenerateTargetRequestId: string | null;
  action: { kind: TurnActActionKind; text: string };
}

export interface TurnCorrectionRequestTuple {
  kind: "correction";
  parentRequestId: string;
  expectedHeadRequestId: string;
  regenerateTargetRequestId: null;
  edits: CorrectionEdit[];
}

export interface TurnRollRequestTuple {
  kind: "roll";
  parentRequestId: string;
  expectedHeadRequestId: string;
  regenerateTargetRequestId: string | null;
  checkId: string;
}

export interface TurnBackOffRequestTuple {
  kind: "back_off";
  parentRequestId: string;
  expectedHeadRequestId: string;
  regenerateTargetRequestId: string | null;
  checkId: string;
}

export type TurnRequestTuple =
  | TurnOpeningRequestTuple
  | TurnActRequestTuple
  | TurnCorrectionRequestTuple
  | TurnRollRequestTuple
  | TurnBackOffRequestTuple;

export interface TurnResponse {
  prose: string;
  recap: string;
  suggestions: TurnSuggestion[];
  check?: CheckOffer;
}

export interface TurnRecordsInfo {
  status: "applied" | "failed";
  model: TurnModelInfo | null;
  failureCode: string | null;
}

export interface TurnCheckDecisionInfo {
  status: "check" | "none" | "failed" | "copied";
  model: TurnModelInfo | null;
  failureCode: string | null;
}

export interface TurnTiming {
  requestedAt: string;
  startedAt: string | null;
  proseReadyAt: string | null;
}

export interface TurnRoll {
  checkId: string;
  dice: number[];
  total: number;
  band: CheckBand;
}

export interface TurnBackOff {
  checkId: string;
}

export interface TurnModelUsage {
  promptTokens: number | null;
  outputTokens: number | null;
  reasoningTokens: number | null;
}

// GM-only debug record of one raw model response. An empty array means raw
// output storage was off or no response text was available.
export interface TurnRawOutput {
  attempt: RawOutputAttempt;
  text: string;
  truncated: boolean;
}

export interface TurnModelInfo {
  modelName: string;
  providerImplementation: string;
  usage: TurnModelUsage;
  latencyMs: number;
  finishReason: string | null;
  repairAttempted: boolean;
  repairSucceeded: boolean;
  promptCharacters: number;
  promptTokenBudget: number | null;
  promptCuts: string[];
  rawOutputs: TurnRawOutput[];
}

export interface TurnPlanCallInfo {
  status: "created" | "copied" | "replanned" | "failed";
  trigger: "opening" | "no_thread" | "cold" | "chapter" | "story";
  model: TurnModelInfo | null;
  failureCode: string | null;
}

export interface TurnPush {
  threadId: string;
}

export interface TurnDocument {
  schemaVersion: typeof TURN_SCHEMA_VERSION;
  id: string;
  campaignId: string;
  parentId: string | null;
  kind: TurnKind;
  requestId: string;
  requestHash: string;
  request: TurnRequestTuple;
  storyPoint: number;
  rulesVersion: number;
  response: TurnResponse;
  // Established roll reveal for a roll turn. Null for every other kind.
  roll: TurnRoll | null;
  // Withdrawal marker for a back off turn. Contains no dice or outcome.
  backOff: TurnBackOff | null;
  // Established world move delivered in this Turn and its resolution.
  move: TurnMove | null;
  operations: ValidatedChanges;
  notices: Notice[];
  // Corrections make no model call and store a null model block.
  model: TurnModelInfo | null;
  records: TurnRecordsInfo | null;
  checkDecision: TurnCheckDecisionInfo | null;
  planCall: TurnPlanCallInfo | null;
  push: TurnPush | null;
  direction: TurnDirection | null;
  chapterEnd: number | null;
  chapterCard: ChapterCard | null;
  chapterReplanCopy: ChapterReplanCopy | null;
  timing: TurnTiming;
  stateAfter: WorldSnapshot;
  createdAt: string;
}

export type TurnValidationResult =
  { ok: true; value: TurnDocument } | { ok: false; errors: ValidationIssue[] };

export type TurnReadResult =
  | { ok: true; turn: TurnDocument }
  | { ok: false; kind: "older" | "newer"; schemaVersion: number }
  | { ok: false; kind: "invalid"; errors: ValidationIssue[] };

export interface TurnValidationOptions extends ValidationOptions {
  // Parent world snapshot for parent-dependent checks: the due direction,
  // story-copy pressure removal, story trigger, and world_resolves card choice.
  // Optional when only the Turn document is validated.
  parentSnapshot?: WorldSnapshot | null;
}

const TURN_KEYS = [
  "schemaVersion",
  "id",
  "campaignId",
  "parentId",
  "kind",
  "requestId",
  "requestHash",
  "request",
  "storyPoint",
  "rulesVersion",
  "response",
  "roll",
  "backOff",
  "move",
  "operations",
  "notices",
  "model",
  "records",
  "checkDecision",
  "planCall",
  "push",
  "direction",
  "chapterEnd",
  "chapterCard",
  "chapterReplanCopy",
  "timing",
  "stateAfter",
  "createdAt",
] as const;
const ACT_REQUEST_KEYS = [
  "kind",
  "parentRequestId",
  "expectedHeadRequestId",
  "regenerateTargetRequestId",
  "action",
] as const;
const CORRECTION_REQUEST_KEYS = [
  "kind",
  "parentRequestId",
  "expectedHeadRequestId",
  "regenerateTargetRequestId",
  "edits",
] as const;
const RESOLVING_REQUEST_KEYS = [
  "kind",
  "parentRequestId",
  "expectedHeadRequestId",
  "regenerateTargetRequestId",
  "checkId",
] as const;
const RESPONSE_KEYS = ["prose", "recap", "suggestions", "check"] as const;
const SUGGESTION_KEYS = ["kind", "text"] as const;
const ROLL_KEYS = ["checkId", "dice", "total", "band"] as const;
const BACK_OFF_KEYS = ["checkId"] as const;
const TURN_MOVE_KEYS = ["id", "pressureId", "text", "delivery", "outcome", "ack"] as const;
const MODEL_KEYS = [
  "modelName",
  "providerImplementation",
  "usage",
  "latencyMs",
  "finishReason",
  "repairAttempted",
  "repairSucceeded",
  "promptCharacters",
  "promptTokenBudget",
  "promptCuts",
  "rawOutputs",
] as const;
const RAW_OUTPUT_KEYS = ["attempt", "text", "truncated"] as const;
const USAGE_KEYS = ["promptTokens", "outputTokens", "reasoningTokens"] as const;
const OPERATIONS_KEYS = ["npcs", "quests", "facts", "pressures", "threads", "scene"] as const;
const RECORDS_KEYS = ["status", "model", "failureCode"] as const;
const CHECK_DECISION_KEYS = ["status", "model", "failureCode"] as const;
const PLAN_CALL_KEYS = ["status", "trigger", "model", "failureCode"] as const;
const PUSH_KEYS = ["threadId"] as const;
const DIRECTION_KEYS = ["kind", "threadId", "pressureId", "beat", "recordKind", "recordId"] as const;
const CHAPTER_CARD_KEYS = ["chapter", "story", "storyChapter", "storyEnd", "recaps", "choice"] as const;
const CHAPTER_REPLAN_COPY_KEYS = [
  "mode",
  "plan",
  "nextThreadCounter",
  "closedIds",
  "pressureCreate",
  "pressureNotice",
  "dropped",
] as const;
const TIMING_KEYS = ["requestedAt", "startedAt", "proseReadyAt"] as const;

function isTimestamp(value: unknown): value is string {
  return typeof value === "string" && !Number.isNaN(Date.parse(value));
}

function checkString(
  value: unknown,
  path: string,
  max: number,
  errors: ValidationIssue[],
  allowEmpty = false,
  min = 1,
): value is string {
  if (typeof value !== "string") {
    errors.push(issue(path, "type", "Expected a string."));
    return false;
  }
  if (!allowEmpty && value.trim().length === 0) {
    errors.push(issue(path, "required", "The value must not be empty."));
    return false;
  }
  if (codePointLength(value) < min) {
    errors.push(issue(path, "too_short", "The value is too short."));
    return false;
  }
  if (!codePointsAtMost(value, max)) {
    errors.push(issue(path, "too_long", "The value is too long."));
    return false;
  }
  return true;
}

function checkOptionalString(value: unknown, path: string, max: number, errors: ValidationIssue[], min = 1) {
  if (value === undefined) return;
  if (value === null) return;
  checkString(value, path, max, errors, false, min);
}

function checkResponse(
  input: unknown,
  errors: ValidationIssue[],
  kind: TurnKind | null,
  options: TurnValidationOptions = {},
): TurnResponse | null {
  const errorLimit = errorLimitOf(options);
  const bounded = isBoundedValidation(options);
  if (bounded && errors.length >= errorLimit) return null;
  if (!isPlainObject(input)) {
    errors.push(issue("response", "response.type", "Response must be an object."));
    return null;
  }
  pushValidationIssues(
    errors,
    unknownKeys(input, RESPONSE_KEYS, "response", Math.max(0, errorLimit - errors.length)),
    errorLimit,
  );
  let prose = "";
  if (typeof input.prose !== "string") {
    errors.push(issue("response.prose", "prose.type", "Prose must be a string."));
  } else if (kind === "correction") {
    if (input.prose !== "") {
      errors.push(issue("response.prose", "prose.invalid", "A correction carries no prose."));
    }
  } else if (input.prose.trim().length === 0) {
    errors.push(issue("response.prose", "prose.required", "Prose must not be empty."));
  } else if (!codePointsAtMost(input.prose, PROBE_LIMITS.proseMax)) {
    errors.push(issue("response.prose", "prose.too_long", "Prose is too long."));
  } else {
    prose = input.prose;
  }
  if (typeof input.recap !== "string" || !codePointsAtMost(input.recap, PROBE_LIMITS.recapMax)) {
    if (errors.length < errorLimit) {
      errors.push(issue("response.recap", "recap.invalid", "Recap must be at most 300 code points."));
    }
  }
  const suggestions: TurnSuggestion[] = [];
  if (!Array.isArray(input.suggestions)) {
    if (errors.length < errorLimit) {
      errors.push(issue("response.suggestions", "suggestions.type", "Suggestions must be an array."));
    }
  } else {
    const tooMany = input.suggestions.length > PROBE_LIMITS.suggestionsMax;
    if (tooMany && errors.length < errorLimit) {
      errors.push(
        issue("response.suggestions", "suggestions.count", "A response can offer at most 3 suggestions."),
      );
    }
    const scanLength = bounded && tooMany ? 0 : input.suggestions.length;
    for (let index = 0; index < scanLength && errors.length < errorLimit; index += 1) {
      const raw = input.suggestions[index];
      const path = `response.suggestions[${index}]`;
      if (!isPlainObject(raw)) {
        errors.push(issue(path, "suggestion.type", "A suggestion must be an object."));
        continue;
      }
      const recordErrors: ValidationIssue[] = unknownKeys(
        raw,
        SUGGESTION_KEYS,
        path,
        Math.max(0, errorLimit - errors.length),
      );
      if (raw.kind !== "say" && raw.kind !== "do") {
        recordErrors.push(issue(`${path}.kind`, "suggestion.kind", "Suggestion kind must be say or do."));
      }
      if (typeof raw.text !== "string" || raw.text.trim().length === 0) {
        recordErrors.push(issue(`${path}.text`, "suggestion.text", "Suggestion text must not be empty."));
      } else if (!codePointsAtMost(raw.text, PROBE_LIMITS.suggestionTextMax)) {
        recordErrors.push(issue(`${path}.text`, "suggestion.too_long", "Suggestion text is too long."));
      }
      if (recordErrors.length === 0) {
        suggestions.push({ kind: raw.kind as "say" | "do", text: raw.text as string });
      }
      for (const entry of recordErrors) {
        if (errors.length >= errorLimit) break;
        errors.push(entry);
      }
    }
  }
  let check: CheckOffer | undefined;
  if (input.check !== undefined && input.check !== null) {
    if (bounded && errors.length >= errorLimit) return null;
    const remaining = Math.max(0, errorLimit - errors.length);
    const offerResult = validateCheckOffer(input.check, {
      path: "response.check",
      allowLocalPressure: false,
      ...(bounded ? { errorLimit: remaining } : {}),
    });
    if (!offerResult.ok || !offerResult.value) {
      pushValidationIssues(errors, offerResult.errors, errorLimit);
    } else {
      check = offerResult.value;
    }
  }
  if (errors.length > 0 && errors.some((entry) => entry.path.startsWith("response"))) return null;
  return { prose, recap: input.recap as string, suggestions, ...(check !== undefined ? { check } : {}) };
}

function pushIssuesBounded(
  errors: ValidationIssue[],
  entries: readonly ValidationIssue[],
  errorLimit: number,
): void {
  pushValidationIssues(errors, entries, errorLimit);
}

function recordBudget(
  errors: ValidationIssue[],
  recordErrors: ValidationIssue[],
  errorLimit: number,
): number {
  return Math.max(0, errorLimit - errors.length - recordErrors.length);
}

function addRecordUnknownKeys(
  recordErrors: ValidationIssue[],
  errors: ValidationIssue[],
  value: Record<string, unknown>,
  allowed: readonly string[],
  path: string,
  errorLimit: number,
): void {
  const budget = recordBudget(errors, recordErrors, errorLimit);
  if (budget <= 0) return;
  pushValidationIssues(recordErrors, unknownKeys(value, allowed, path, budget), recordErrors.length + budget);
}

function checkStoredDue(
  value: unknown,
  path: string,
  errors: ValidationIssue[],
  allowNull: boolean,
): WorldTime | null | undefined {
  if (value === null) {
    if (allowNull) return null;
    errors.push(issue(path, "due.invalid", "Due must be a day and a valid part."));
    return undefined;
  }
  if (!isPlainObject(value)) {
    errors.push(issue(path, "due.invalid", "Due must be a day and a valid part."));
    return undefined;
  }
  if (
    !isIntegerInRange(value.day, TIME_DAY_MIN, TIME_DAY_MAX) ||
    !isTimePart(value.part) ||
    Object.keys(value).some((key) => key !== "day" && key !== "part")
  ) {
    errors.push(issue(path, "due.invalid", "Due must be a day and a valid part."));
    return undefined;
  }
  return { day: value.day as number, part: value.part as (typeof TIME_PARTS)[number] };
}

function checkOps(
  input: unknown,
  errors: ValidationIssue[],
  snapshot: WorldSnapshot | null,
  options: TurnValidationOptions = {},
): ValidatedChanges | null {
  const errorLimit = errorLimitOf(options);
  const bounded = isBoundedValidation(options);
  if (bounded && errors.length >= errorLimit) return null;
  if (!isPlainObject(input)) {
    errors.push(issue("operations", "operations.type", "Operations must be an object."));
    return null;
  }
  pushIssuesBounded(
    errors,
    unknownKeys(input, OPERATIONS_KEYS, "operations", Math.max(0, errorLimit - errors.length)),
    errorLimit,
  );
  const arrays: Record<"npcs" | "quests" | "facts" | "pressures", unknown[]> = {
    npcs: [],
    quests: [],
    facts: [],
    pressures: [],
  };
  for (const kind of ["npcs", "quests", "facts", "pressures"] as const) {
    if (!Array.isArray(input[kind])) {
      if (errors.length < errorLimit) {
        errors.push(issue(`operations.${kind}`, "operations.type", "Operations must be an array."));
      }
    } else {
      arrays[kind] = input[kind] as unknown[];
    }
  }
  const npcIds = new Set(snapshot?.npcs.map((entry) => entry.id) ?? []);
  const questIds = new Set(snapshot?.quests.map((entry) => entry.id) ?? []);
  const pressureIds = new Set(snapshot?.pressures.map((entry) => entry.id) ?? []);
  const factIds = new Set(snapshot?.facts.map((entry) => entry.id) ?? []);
  const recordExists = (value: string) =>
    value === PLAYER_REF ||
    npcIds.has(value) ||
    questIds.has(value) ||
    pressureIds.has(value) ||
    factIds.has(value);
  const npcExists = (value: string) => npcIds.has(value);
  const pressureExists = (value: string) => pressureIds.has(value);
  const questExists = (value: string) => questIds.has(value);
  const snapshotStoryPoint =
    snapshot && isIntegerInRange(snapshot.storyPoint, 1, 1_000_000_000) ? snapshot.storyPoint : 1_000_000_000;

  const npcs: ValidatedChanges["npcs"] = [];
  for (let index = 0; index < arrays.npcs.length && errors.length < errorLimit; index += 1) {
    const raw = arrays.npcs[index];
    const path = `operations.npcs[${index}]`;
    if (!isPlainObject(raw)) {
      errors.push(issue(path, "type", "Expected an operation object."));
      continue;
    }
    const recordErrors: ValidationIssue[] = [];
    if (raw.op === "create") {
      addRecordUnknownKeys(
        recordErrors,
        errors,
        raw,
        [
          "op",
          "id",
          "name",
          "knownToPlayer",
          "role",
          "summary",
          "appearance",
          "speech",
          "want",
          "nextAction",
          "status",
          "learned",
        ],
        path,
        errorLimit,
      );
      if (typeof raw.id !== "string" || !NPC_ID_PATTERN.test(raw.id)) {
        recordErrors.push(issue(`${path}.id`, "id.invalid", "NPC id is not valid."));
      } else if (snapshot && !npcExists(raw.id)) {
        recordErrors.push(issue(`${path}.id`, "id.unknown", "NPC id is not in the snapshot."));
      }
      checkString(raw.name, `${path}.name`, NPC_TEXT_LIMITS.name, recordErrors);
      if (typeof raw.knownToPlayer !== "boolean") {
        recordErrors.push(
          issue(`${path}.knownToPlayer`, "npc.knownToPlayer", "Known to player must be a boolean."),
        );
      }
      checkOptionalString(raw.role, `${path}.role`, NPC_TEXT_LIMITS.role, recordErrors);
      checkOptionalString(raw.summary, `${path}.summary`, NPC_TEXT_LIMITS.summary, recordErrors);
      checkOptionalString(raw.appearance, `${path}.appearance`, NPC_TEXT_LIMITS.appearance, recordErrors);
      checkOptionalString(raw.speech, `${path}.speech`, NPC_TEXT_LIMITS.speech, recordErrors);
      checkOptionalString(raw.want, `${path}.want`, NPC_TEXT_LIMITS.want, recordErrors);
      checkOptionalString(raw.nextAction, `${path}.nextAction`, NPC_TEXT_LIMITS.nextAction, recordErrors);
      checkOptionalString(raw.status, `${path}.status`, NPC_TEXT_LIMITS.status, recordErrors);
      checkOptionalString(raw.learned, `${path}.learned`, PROBE_LIMITS.learnedMax, recordErrors);
      if (recordErrors.length === 0) {
        npcs.push({
          op: "create",
          id: raw.id as string,
          name: raw.name as string,
          knownToPlayer: raw.knownToPlayer as boolean,
          ...(raw.role !== undefined ? { role: raw.role as string } : {}),
          ...(raw.summary !== undefined ? { summary: raw.summary as string } : {}),
          ...(raw.appearance !== undefined ? { appearance: raw.appearance as string } : {}),
          ...(raw.speech !== undefined ? { speech: raw.speech as string } : {}),
          ...(raw.want !== undefined ? { want: raw.want as string } : {}),
          ...(raw.nextAction !== undefined ? { nextAction: raw.nextAction as string } : {}),
          ...(raw.status !== undefined ? { status: raw.status as string } : {}),
          ...(raw.learned !== undefined ? { learned: raw.learned as string } : {}),
        });
      }
    } else if (raw.op === "update") {
      addRecordUnknownKeys(recordErrors, errors, raw, ["op", "id", "changes"], path, errorLimit);
      if (typeof raw.id !== "string" || !NPC_ID_PATTERN.test(raw.id)) {
        recordErrors.push(issue(`${path}.id`, "id.invalid", "NPC id is not valid."));
      } else if (snapshot && !npcExists(raw.id)) {
        recordErrors.push(issue(`${path}.id`, "id.unknown", "NPC id is not in the snapshot."));
      }
      const changes = raw.changes;
      const built: Record<string, string | boolean> = {};
      if (!isPlainObject(changes)) {
        recordErrors.push(issue(`${path}.changes`, "changes.type", "Changes must be an object."));
      } else {
        const changeKeys: readonly string[] = [...NPC_TEXT_FIELDS, "knownToPlayer", "learned"];
        addRecordUnknownKeys(recordErrors, errors, changes, changeKeys, `${path}.changes`, errorLimit);
        let fieldCount = 0;
        for (const key of changeKeys) {
          const value = changes[key];
          if (value === undefined) continue;
          if (key === "knownToPlayer") {
            if (typeof value !== "boolean") {
              recordErrors.push(
                issue(
                  `${path}.changes.knownToPlayer`,
                  "npc.knownToPlayer",
                  "Known to player must be a boolean.",
                ),
              );
            } else {
              built.knownToPlayer = value;
              fieldCount += 1;
            }
            continue;
          }
          const max = key === "learned" ? PROBE_LIMITS.learnedMax : NPC_TEXT_LIMITS[key as NpcTextField];
          if (checkString(value, `${path}.changes.${key}`, max, recordErrors)) {
            built[key] = value;
            fieldCount += 1;
          }
        }
        if (fieldCount === 0)
          recordErrors.push(issue(`${path}.changes`, "empty", "An update needs a field."));
      }
      if (recordErrors.length === 0) {
        npcs.push({
          op: "update",
          id: raw.id as string,
          changes: built as Extract<ValidatedChanges["npcs"][number], { op: "update" }>["changes"],
        });
      }
    } else {
      recordErrors.push(issue(`${path}.op`, "enum", "Expected create or update."));
    }
    pushIssuesBounded(errors, recordErrors, errorLimit);
  }

  const pressures: ValidatedChanges["pressures"] = [];
  for (let index = 0; index < arrays.pressures.length && errors.length < errorLimit; index += 1) {
    const raw = arrays.pressures[index];
    const path = `operations.pressures[${index}]`;
    if (!isPlainObject(raw)) {
      errors.push(issue(path, "type", "Expected an operation object."));
      continue;
    }
    const recordErrors: ValidationIssue[] = [];
    if (raw.op === "create") {
      addRecordUnknownKeys(
        recordErrors,
        errors,
        raw,
        [
          "op",
          "id",
          "name",
          "goal",
          "sign",
          "consequence",
          "moves",
          "status",
          "clock",
          "cadence",
          "lastMoveStoryPoint",
          "nudgedStoryPoint",
        ],
        path,
        errorLimit,
      );
      if (typeof raw.id !== "string" || !PRESSURE_ID_PATTERN.test(raw.id)) {
        recordErrors.push(issue(`${path}.id`, "id.invalid", "Pressure id is not valid."));
      } else if (snapshot && !pressureExists(raw.id)) {
        recordErrors.push(issue(`${path}.id`, "id.unknown", "Pressure id is not in the snapshot."));
      }
      checkString(raw.name, `${path}.name`, PROBE_LIMITS.nameMax, recordErrors);
      checkString(raw.goal, `${path}.goal`, PROBE_LIMITS.goalMax, recordErrors);
      checkString(raw.sign, `${path}.sign`, PROBE_LIMITS.signMax, recordErrors);
      checkString(raw.consequence, `${path}.consequence`, PROBE_LIMITS.consequenceMax, recordErrors);
      let moves: Array<string> | null = null;
      if (!Array.isArray(raw.moves) || raw.moves.length !== PROBE_LIMITS.pressureMoves) {
        recordErrors.push(issue(`${path}.moves`, "pressure.moves", "A pressure needs four moves."));
      } else {
        const builtMoves: string[] = [];
        raw.moves.forEach((entry, moveIndex) => {
          if (checkString(entry, `${path}.moves[${moveIndex}]`, PROBE_LIMITS.pressureMoveMax, recordErrors)) {
            builtMoves.push(entry);
          }
        });
        if (builtMoves.length === PROBE_LIMITS.pressureMoves) moves = builtMoves;
      }
      if (raw.status !== "active") {
        recordErrors.push(issue(`${path}.status`, "pressure.status", "An opening pressure starts active."));
      }
      let clock: { segments: number; filled: number } | null = null;
      if (!isPlainObject(raw.clock)) {
        recordErrors.push(issue(`${path}.clock`, "pressure.clock.type", "Clock must be an object."));
      } else {
        addRecordUnknownKeys(
          recordErrors,
          errors,
          raw.clock,
          ["segments", "filled"],
          `${path}.clock`,
          errorLimit,
        );
        if (raw.clock.segments !== RULES.clockSegments) {
          recordErrors.push(
            issue(`${path}.clock.segments`, "pressure.clock.segments", "Clock segments must match rules."),
          );
        }
        if (!isIntegerInRange(raw.clock.filled, 0, raw.clock.segments as number)) {
          recordErrors.push(
            issue(`${path}.clock.filled`, "pressure.clock.filled", "Clock filled must be in range."),
          );
        }
        if (Number.isInteger(raw.clock.segments) && Number.isInteger(raw.clock.filled)) {
          clock = { segments: raw.clock.segments as number, filled: raw.clock.filled as number };
        }
      }
      if (!isIntegerInRange(raw.cadence, 1, 100) || !RULES.pressureCadence.includes(raw.cadence as number)) {
        recordErrors.push(issue(`${path}.cadence`, "pressure.cadence", "Cadence must match rules."));
      }
      if (!isIntegerInRange(raw.lastMoveStoryPoint, 1, snapshotStoryPoint)) {
        recordErrors.push(
          issue(
            `${path}.lastMoveStoryPoint`,
            "pressure.lastMoveStoryPoint",
            "Last move story point is invalid.",
          ),
        );
      }
      if (raw.nudgedStoryPoint !== null && !isIntegerInRange(raw.nudgedStoryPoint, 1, snapshotStoryPoint)) {
        recordErrors.push(
          issue(`${path}.nudgedStoryPoint`, "pressure.nudgedStoryPoint", "Nudged story point is invalid."),
        );
      }
      if (recordErrors.length === 0 && moves !== null && clock !== null) {
        pressures.push({
          op: "create",
          id: raw.id as string,
          name: raw.name as string,
          goal: raw.goal as string,
          sign: raw.sign as string,
          consequence: raw.consequence as string,
          moves: moves as [string, string, string, string],
          status: "active",
          clock,
          cadence: raw.cadence as number,
          lastMoveStoryPoint: raw.lastMoveStoryPoint as number,
          nudgedStoryPoint: raw.nudgedStoryPoint as number | null,
        });
      }
    } else if (raw.op === "update") {
      addRecordUnknownKeys(recordErrors, errors, raw, ["op", "id", "changes"], path, errorLimit);
      if (typeof raw.id !== "string" || !PRESSURE_ID_PATTERN.test(raw.id)) {
        recordErrors.push(issue(`${path}.id`, "id.invalid", "Pressure id is not valid."));
      } else if (snapshot && !pressureExists(raw.id)) {
        recordErrors.push(issue(`${path}.id`, "id.unknown", "Pressure id is not in the snapshot."));
      }
      const changes = raw.changes;
      if (!isPlainObject(changes)) {
        recordErrors.push(issue(`${path}.changes`, "changes.type", "Changes must be an object."));
      } else {
        addRecordUnknownKeys(recordErrors, errors, changes, ["status"], `${path}.changes`, errorLimit);
        if (
          typeof changes.status !== "string" ||
          !PRESSURE_STATUSES.includes(changes.status as PressureStatus)
        ) {
          recordErrors.push(issue(`${path}.changes.status`, "enum", "Pressure status is not valid."));
        } else if (Object.keys(changes).some((key) => key !== "status" && changes[key] !== undefined)) {
          // Unknown fields are reported by unknownKeys above.
        }
      }
      if (recordErrors.length === 0) {
        pressures.push({
          op: "update",
          id: raw.id as string,
          changes: { status: (raw.changes as Record<string, unknown>).status as PressureStatus },
        });
      }
    } else {
      recordErrors.push(issue(`${path}.op`, "enum", "Expected create or update."));
    }
    pushIssuesBounded(errors, recordErrors, errorLimit);
  }

  const quests: ValidatedChanges["quests"] = [];
  for (let index = 0; index < arrays.quests.length && errors.length < errorLimit; index += 1) {
    const raw = arrays.quests[index];
    const path = `operations.quests[${index}]`;
    if (!isPlainObject(raw)) {
      errors.push(issue(path, "type", "Expected an operation object."));
      continue;
    }
    const recordErrors: ValidationIssue[] = [];
    if (raw.op === "create") {
      addRecordUnknownKeys(
        recordErrors,
        errors,
        raw,
        [
          "op",
          "id",
          "title",
          "kind",
          "status",
          "objective",
          "stakes",
          "giver",
          "involved",
          "pressureId",
          "threadId",
          "due",
          "origin",
        ],
        path,
        errorLimit,
      );
      if (typeof raw.id !== "string" || !QUEST_ID_PATTERN.test(raw.id)) {
        recordErrors.push(issue(`${path}.id`, "id.invalid", "Quest id is not valid."));
      } else if (snapshot && !questExists(raw.id)) {
        recordErrors.push(issue(`${path}.id`, "id.unknown", "Quest id is not in the snapshot."));
      }
      checkString(raw.title, `${path}.title`, QUEST_TEXT_LIMITS.title, recordErrors);
      if (typeof raw.kind !== "string" || !QUEST_KINDS.includes(raw.kind as QuestKind)) {
        recordErrors.push(issue(`${path}.kind`, "enum", "Quest kind is not valid."));
      }
      if (raw.status !== undefined && raw.status !== "offered" && raw.status !== "active") {
        recordErrors.push(issue(`${path}.status`, "enum", "Quest create status is not valid."));
      }
      checkString(raw.objective, `${path}.objective`, QUEST_TEXT_LIMITS.objective, recordErrors);
      checkOptionalString(raw.stakes, `${path}.stakes`, QUEST_TEXT_LIMITS.stakes, recordErrors);
      if (raw.giver !== undefined) {
        if (typeof raw.giver !== "string" || !NPC_ID_PATTERN.test(raw.giver)) {
          recordErrors.push(issue(`${path}.giver`, "ref.invalid", "Giver must be an NPC id."));
        } else if (snapshot && !npcExists(raw.giver)) {
          recordErrors.push(issue(`${path}.giver`, "id.unknown", "Giver is not in the snapshot."));
        }
      }
      if (raw.involved !== undefined) {
        if (!Array.isArray(raw.involved) || raw.involved.length > PROBE_LIMITS.involvedMax) {
          recordErrors.push(
            issue(`${path}.involved`, "involved.invalid", "Involved must be up to 8 NPC ids."),
          );
        } else {
          raw.involved.forEach((entry, entryIndex) => {
            if (typeof entry !== "string" || !NPC_ID_PATTERN.test(entry)) {
              recordErrors.push(
                issue(`${path}.involved[${entryIndex}]`, "ref.invalid", "Involved entry must be an NPC id."),
              );
            } else if (snapshot && !npcExists(entry)) {
              recordErrors.push(
                issue(
                  `${path}.involved[${entryIndex}]`,
                  "id.unknown",
                  "Involved NPC is not in the snapshot.",
                ),
              );
            }
          });
        }
      }
      if (raw.pressureId !== undefined) {
        if (typeof raw.pressureId !== "string" || !PRESSURE_ID_PATTERN.test(raw.pressureId)) {
          recordErrors.push(issue(`${path}.pressureId`, "ref.invalid", "Pressure id is not valid."));
        } else if (snapshot && !pressureExists(raw.pressureId)) {
          recordErrors.push(issue(`${path}.pressureId`, "id.unknown", "Pressure is not in the snapshot."));
        }
      }
      if (raw.threadId !== undefined) {
        if (typeof raw.threadId !== "string" || !THREAD_ID_PATTERN.test(raw.threadId)) {
          recordErrors.push(issue(`${path}.threadId`, "ref.invalid", "Thread id is not valid."));
        }
      }
      let due: WorldTime | null | undefined;
      if (raw.due !== undefined) {
        due = checkStoredDue(raw.due, `${path}.due`, recordErrors, false);
      }
      if (raw.origin !== undefined && raw.origin !== "thread_progress") {
        recordErrors.push(issue(`${path}.origin`, "enum", "Quest create origin is not valid."));
      }
      if (raw.origin === "thread_progress" && typeof raw.threadId !== "string") {
        recordErrors.push(
          issue(`${path}.origin`, "origin.thread", "A thread progress Lead needs a thread id."),
        );
      }
      if (recordErrors.length === 0) {
        quests.push({
          op: "create",
          id: raw.id as string,
          title: raw.title as string,
          kind: raw.kind as QuestKind,
          ...(raw.status !== undefined ? { status: raw.status as "offered" | "active" } : {}),
          objective: raw.objective as string,
          ...(raw.stakes !== undefined ? { stakes: raw.stakes as string } : {}),
          ...(raw.giver !== undefined ? { giver: raw.giver as string } : {}),
          ...(raw.involved !== undefined ? { involved: raw.involved as string[] } : {}),
          ...(raw.pressureId !== undefined ? { pressureId: raw.pressureId as string } : {}),
          ...(raw.threadId !== undefined ? { threadId: raw.threadId as string } : {}),
          ...(due !== undefined && due !== null ? { due } : {}),
          ...(raw.origin === "thread_progress" ? { origin: "thread_progress" as const } : {}),
        });
      }
    } else if (raw.op === "update") {
      addRecordUnknownKeys(recordErrors, errors, raw, ["op", "id", "changes", "origin"], path, errorLimit);
      if (typeof raw.id !== "string" || !QUEST_ID_PATTERN.test(raw.id)) {
        recordErrors.push(issue(`${path}.id`, "id.invalid", "Quest id is not valid."));
      } else if (snapshot && !questExists(raw.id)) {
        recordErrors.push(issue(`${path}.id`, "id.unknown", "Quest id is not in the snapshot."));
      }
      const changes = raw.changes;
      const built: Record<string, unknown> = {};
      let fieldCount = 0;
      if (!isPlainObject(changes)) {
        recordErrors.push(issue(`${path}.changes`, "changes.type", "Changes must be an object."));
      } else {
        const changeKeys: readonly string[] = [
          ...QUEST_TEXT_FIELDS,
          "status",
          "pressureId",
          "threadId",
          "due",
        ];
        addRecordUnknownKeys(recordErrors, errors, changes, changeKeys, `${path}.changes`, errorLimit);
        for (const [key, max] of Object.entries(QUEST_TEXT_LIMITS) as Array<[QuestTextField, number]>) {
          if (changes[key] === undefined) continue;
          if (checkString(changes[key], `${path}.changes.${key}`, max, recordErrors)) {
            built[key] = changes[key];
            fieldCount += 1;
          }
        }
        if (changes.status !== undefined) {
          if (typeof changes.status !== "string" || !QUEST_STATUSES.includes(changes.status as QuestStatus)) {
            recordErrors.push(issue(`${path}.changes.status`, "enum", "Quest status is not valid."));
          } else {
            built.status = changes.status;
            fieldCount += 1;
          }
        }
        if (changes.pressureId !== undefined) {
          if (typeof changes.pressureId !== "string" || !PRESSURE_ID_PATTERN.test(changes.pressureId)) {
            recordErrors.push(
              issue(`${path}.changes.pressureId`, "ref.invalid", "Pressure id is not valid."),
            );
          } else if (snapshot && !pressureExists(changes.pressureId)) {
            recordErrors.push(
              issue(`${path}.changes.pressureId`, "id.unknown", "Pressure is not in the snapshot."),
            );
          } else {
            built.pressureId = changes.pressureId;
            fieldCount += 1;
          }
        }
        if (changes.threadId !== undefined) {
          if (changes.threadId === null) {
            built.threadId = null;
            fieldCount += 1;
          } else if (typeof changes.threadId !== "string" || !THREAD_ID_PATTERN.test(changes.threadId)) {
            recordErrors.push(issue(`${path}.changes.threadId`, "ref.invalid", "Thread id is not valid."));
          } else {
            built.threadId = changes.threadId;
            fieldCount += 1;
          }
        }
        if (changes.due !== undefined) {
          const due = checkStoredDue(changes.due, `${path}.changes.due`, recordErrors, true);
          if (due !== undefined) {
            built.due = due;
            fieldCount += 1;
          }
        }
        if (fieldCount === 0)
          recordErrors.push(issue(`${path}.changes`, "empty", "An update needs a field."));
      }
      if (raw.origin !== undefined && raw.origin !== "thread_closed") {
        recordErrors.push(issue(`${path}.origin`, "enum", "Quest update origin is not valid."));
      }
      if (raw.origin === "thread_closed" && (!isPlainObject(raw.changes) || raw.changes.threadId !== null)) {
        recordErrors.push(
          issue(`${path}.origin`, "origin.thread", "A thread closure unlink must clear threadId."),
        );
      }
      if (recordErrors.length === 0) {
        quests.push({
          op: "update",
          id: raw.id as string,
          changes: built as Extract<ValidatedChanges["quests"][number], { op: "update" }>["changes"],
          ...(raw.origin === "thread_closed" ? { origin: "thread_closed" as const } : {}),
        });
      }
    } else {
      recordErrors.push(issue(`${path}.op`, "enum", "Expected create or update."));
    }
    pushIssuesBounded(errors, recordErrors, errorLimit);
  }

  const facts: ValidatedChanges["facts"] = [];
  for (let index = 0; index < arrays.facts.length && errors.length < errorLimit; index += 1) {
    const raw = arrays.facts[index];
    const path = `operations.facts[${index}]`;
    if (!isPlainObject(raw)) {
      errors.push(issue(path, "type", "Expected an operation object."));
      continue;
    }
    if (raw.op === "close") {
      const recordErrors: ValidationIssue[] = [];
      addRecordUnknownKeys(recordErrors, errors, raw, ["op", "id", "reason"], path, errorLimit);
      if (typeof raw.id !== "string" || !FACT_ID_PATTERN.test(raw.id)) {
        recordErrors.push(issue(`${path}.id`, "id.invalid", "Fact id is not valid."));
      } else if (snapshot && !factIds.has(raw.id)) {
        recordErrors.push(issue(`${path}.id`, "id.unknown", "Fact id is not in the snapshot."));
      }
      if (
        raw.reason !== undefined &&
        raw.reason !== "scene_change" &&
        raw.reason !== "scene_cap" &&
        raw.reason !== "chapter_end" &&
        raw.reason !== "fact_cap"
      ) {
        recordErrors.push(issue(`${path}.reason`, "enum", "Fact close reason is not valid."));
      }
      if (recordErrors.length === 0) {
        facts.push({
          op: "close",
          id: raw.id as string,
          ...(raw.reason !== undefined
            ? { reason: raw.reason as "scene_change" | "scene_cap" | "chapter_end" | "fact_cap" }
            : {}),
        });
      }
      pushIssuesBounded(errors, recordErrors, errorLimit);
      continue;
    }
    const recordErrors: ValidationIssue[] = [];
    addRecordUnknownKeys(
      recordErrors,
      errors,
      raw,
      ["op", "id", "text", "kind", "about", "due"],
      path,
      errorLimit,
    );
    if (raw.op !== "add") recordErrors.push(issue(`${path}.op`, "enum", "Expected add or close."));
    if (typeof raw.id !== "string" || !FACT_ID_PATTERN.test(raw.id)) {
      recordErrors.push(issue(`${path}.id`, "id.invalid", "Fact id is not valid."));
    } else if (snapshot && !factIds.has(raw.id)) {
      recordErrors.push(issue(`${path}.id`, "id.unknown", "Fact id is not in the snapshot."));
    }
    checkString(raw.text, `${path}.text`, PROBE_LIMITS.factTextMax, recordErrors);
    if (typeof raw.kind !== "string" || !FACT_KINDS.includes(raw.kind as FactKind)) {
      recordErrors.push(issue(`${path}.kind`, "enum", "Fact kind is required and must be valid."));
    }
    if (raw.about !== undefined) {
      if (typeof raw.about !== "string" || (!RECORD_ID_PATTERN.test(raw.about) && raw.about !== PLAYER_REF)) {
        recordErrors.push(issue(`${path}.about`, "ref.invalid", "Fact about is not valid."));
      } else if (snapshot && !recordExists(raw.about)) {
        recordErrors.push(issue(`${path}.about`, "id.unknown", "Fact about target is not in the snapshot."));
      }
    }
    let factDue: WorldTime | null | undefined;
    if (raw.due !== undefined) {
      factDue = checkStoredDue(raw.due, `${path}.due`, recordErrors, false);
    }
    if (recordErrors.length === 0) {
      facts.push({
        op: "add",
        id: raw.id as string,
        text: raw.text as string,
        kind: raw.kind as FactKind,
        ...(raw.about !== undefined ? { about: raw.about as string } : {}),
        ...(factDue !== undefined && factDue !== null ? { due: factDue } : {}),
      });
    }
    pushIssuesBounded(errors, recordErrors, errorLimit);
  }

  let scene: ValidatedChanges["scene"];
  if (input.scene !== undefined) {
    if (!isPlainObject(input.scene)) {
      if (errors.length < errorLimit) {
        errors.push(issue("operations.scene", "scene.type", "Scene must be an object."));
      }
    } else {
      const recordErrors: ValidationIssue[] = [];
      addRecordUnknownKeys(
        recordErrors,
        errors,
        input.scene,
        ["location", "present", "newScene"],
        "operations.scene",
        errorLimit,
      );
      checkString(
        input.scene.location,
        "operations.scene.location",
        PROBE_LIMITS.sceneLocationMax,
        recordErrors,
      );
      let present: string[] | undefined;
      if (input.scene.present !== undefined) {
        if (
          !Array.isArray(input.scene.present) ||
          input.scene.present.length > PROBE_LIMITS.scenePresentMax
        ) {
          recordErrors.push(
            issue(
              "operations.scene.present",
              "present.invalid",
              "Present must be up to 12 NPC ids or player.",
            ),
          );
        } else {
          present = [];
          input.scene.present.forEach((entry, entryIndex) => {
            if (typeof entry !== "string" || !(entry === PLAYER_REF || NPC_ID_PATTERN.test(entry))) {
              recordErrors.push(
                issue(
                  `operations.scene.present[${entryIndex}]`,
                  "ref.invalid",
                  "Present entry must be an NPC id or player.",
                ),
              );
            } else if (snapshot && entry !== PLAYER_REF && !npcExists(entry)) {
              recordErrors.push(
                issue(
                  `operations.scene.present[${entryIndex}]`,
                  "id.unknown",
                  "Present NPC is not in the snapshot.",
                ),
              );
            } else {
              (present as string[]).push(entry);
            }
          });
        }
      }
      if (input.scene.newScene !== undefined && typeof input.scene.newScene !== "boolean") {
        recordErrors.push(issue("operations.scene.newScene", "enum", "newScene must be a boolean."));
      }
      if (recordErrors.length === 0) {
        scene = {
          location: input.scene.location as string,
          ...(present !== undefined ? { present } : {}),
          ...(input.scene.newScene === true ? { newScene: true } : {}),
        };
      }
      pushIssuesBounded(errors, recordErrors, errorLimit);
    }
  }

  let threads: ValidatedChanges["threads"] = { advanced: [], closed: [] };
  const rawThreadOps = input.threads;
  if (!isPlainObject(rawThreadOps)) {
    if (errors.length < errorLimit) {
      errors.push(issue("operations.threads", "operations.threads", "Operations threads must be an object."));
    }
  } else {
    const threadErrors: ValidationIssue[] = [];
    addRecordUnknownKeys(
      threadErrors,
      errors,
      rawThreadOps,
      ["advanced", "closed"],
      "operations.threads",
      errorLimit,
    );
    const readIds = (key: "advanced" | "closed"): string[] | null => {
      const list = rawThreadOps[key];
      if (!Array.isArray(list)) {
        threadErrors.push(
          issue(`operations.threads.${key}`, "operations.threads", "Thread operations must be arrays."),
        );
        return null;
      }
      const ids: string[] = [];
      for (const [entryIndex, entry] of list.entries()) {
        if (typeof entry !== "string" || !THREAD_ID_PATTERN.test(entry)) {
          threadErrors.push(
            issue(
              `operations.threads.${key}[${entryIndex}]`,
              "operations.threads",
              "Thread operation id is not valid.",
            ),
          );
        } else {
          ids.push(entry);
        }
      }
      return ids;
    };
    const advanced = readIds("advanced");
    const closed = readIds("closed");
    if (threadErrors.length === 0 && advanced && closed) threads = { advanced, closed };
    pushIssuesBounded(errors, threadErrors, errorLimit);
  }

  if (errors.length > 0) return null;
  return {
    npcs,
    quests,
    facts,
    pressures,
    threads,
    ...(scene !== undefined ? { scene } : {}),
  };
}

function parseRawOutputs(
  input: unknown,
  path: string,
  errors: ValidationIssue[],
  options: TurnValidationOptions = {},
): TurnRawOutput[] | null {
  const errorLimit = errorLimitOf(options);
  const bounded = isBoundedValidation(options);
  if (bounded && errors.length >= errorLimit) return null;
  if (!Array.isArray(input)) {
    if (errors.length < errorLimit) {
      errors.push(issue(path, "rawOutputs.type", "Raw outputs must be an array."));
    }
    return null;
  }
  const recordErrors: ValidationIssue[] = [];
  const tooMany = input.length > RAW_OUTPUT_LIMITS.attemptsMax;
  if (tooMany) {
    recordErrors.push(issue(path, "rawOutputs.count", "A call can store at most two raw outputs."));
  }
  const scanLength = bounded && tooMany ? 0 : input.length;
  const outputs: TurnRawOutput[] = [];
  const seenAttempts = new Set<string>();
  for (let index = 0; index < scanLength; index += 1) {
    const raw = input[index];
    const entryPath = `${path}[${index}]`;
    if (!isPlainObject(raw)) {
      recordErrors.push(issue(entryPath, "rawOutput.type", "Raw output must be an object."));
      continue;
    }
    addRecordUnknownKeys(recordErrors, errors, raw, RAW_OUTPUT_KEYS, entryPath, errorLimit);
    const attempt = raw.attempt;
    if (typeof attempt !== "string" || !RAW_OUTPUT_ATTEMPTS.includes(attempt as RawOutputAttempt)) {
      recordErrors.push(
        issue(`${entryPath}.attempt`, "rawOutput.attempt", "Raw output attempt must be first or repair."),
      );
    } else if (seenAttempts.has(attempt)) {
      recordErrors.push(
        issue(`${entryPath}.attempt`, "rawOutput.duplicate", "Raw output attempts must be unique."),
      );
    } else {
      seenAttempts.add(attempt);
    }
    if (typeof raw.text !== "string") {
      recordErrors.push(issue(`${entryPath}.text`, "rawOutput.text", "Raw output text must be a string."));
    } else if (!codePointsAtMost(raw.text, RAW_OUTPUT_LIMITS.maxCodePoints)) {
      recordErrors.push(issue(`${entryPath}.text`, "rawOutput.too_long", "Raw output text is too long."));
    }
    if (typeof raw.truncated !== "boolean") {
      recordErrors.push(
        issue(`${entryPath}.truncated`, "rawOutput.truncated", "Raw output truncated must be a boolean."),
      );
    }
    if (
      typeof attempt === "string" &&
      RAW_OUTPUT_ATTEMPTS.includes(attempt as RawOutputAttempt) &&
      typeof raw.text === "string" &&
      codePointsAtMost(raw.text, RAW_OUTPUT_LIMITS.maxCodePoints) &&
      typeof raw.truncated === "boolean"
    ) {
      outputs.push({
        attempt: attempt as RawOutputAttempt,
        text: raw.text,
        truncated: raw.truncated,
      });
    }
  }
  pushValidationIssues(errors, recordErrors, errorLimit);
  if (recordErrors.length > 0 || tooMany) return null;
  return outputs;
}

export function parseModelInfo(
  input: unknown,
  path: string,
  errors: ValidationIssue[],
  options: TurnValidationOptions = {},
): TurnModelInfo | null {
  const errorLimit = errorLimitOf(options);
  const bounded = isBoundedValidation(options);
  if (bounded && errors.length >= errorLimit) return null;
  if (!isPlainObject(input)) {
    if (errors.length < errorLimit) {
      errors.push(issue(path, "model.type", "Model info must be an object."));
    }
    return null;
  }
  const recordErrors: ValidationIssue[] = [];
  addRecordUnknownKeys(recordErrors, errors, input, MODEL_KEYS, path, errorLimit);
  checkString(input.modelName, `${path}.modelName`, 200, recordErrors);
  checkString(input.providerImplementation, `${path}.providerImplementation`, 200, recordErrors);
  let usage: TurnModelUsage = { promptTokens: null, outputTokens: null, reasoningTokens: null };
  if (!isPlainObject(input.usage)) {
    recordErrors.push(issue(`${path}.usage`, "model.usage.type", "Usage must be an object."));
  } else {
    addRecordUnknownKeys(recordErrors, errors, input.usage, USAGE_KEYS, `${path}.usage`, errorLimit);
    for (const key of USAGE_KEYS) {
      const value = input.usage[key];
      if (value !== null && !isIntegerInRange(value, 0, 1_000_000_000)) {
        recordErrors.push(
          issue(
            `${path}.usage.${key}`,
            "model.usage.invalid",
            "Token usage must be null or a non-negative integer.",
          ),
        );
      }
    }
    if (recordErrors.length === 0) {
      usage = {
        promptTokens: input.usage.promptTokens as number | null,
        outputTokens: input.usage.outputTokens as number | null,
        reasoningTokens: input.usage.reasoningTokens as number | null,
      };
    }
  }
  if (typeof input.latencyMs !== "number" || !Number.isFinite(input.latencyMs) || input.latencyMs < 0) {
    recordErrors.push(
      issue(`${path}.latencyMs`, "model.latencyMs", "Latency must be a non-negative number."),
    );
  }
  if (input.finishReason !== null) {
    if (typeof input.finishReason !== "string" || input.finishReason.length > 60) {
      recordErrors.push(issue(`${path}.finishReason`, "model.finishReason", "Finish reason is not valid."));
    }
  }
  if (typeof input.repairAttempted !== "boolean") {
    recordErrors.push(
      issue(`${path}.repairAttempted`, "model.repairAttempted", "Repair attempted must be boolean."),
    );
  }
  if (typeof input.repairSucceeded !== "boolean") {
    recordErrors.push(
      issue(`${path}.repairSucceeded`, "model.repairSucceeded", "Repair succeeded must be boolean."),
    );
  }
  if (!isIntegerInRange(input.promptCharacters, 0, 1_000_000_000)) {
    recordErrors.push(
      issue(
        `${path}.promptCharacters`,
        "model.promptCharacters",
        "Prompt characters must be a non-negative integer.",
      ),
    );
  }
  if (input.promptTokenBudget !== null && !isIntegerInRange(input.promptTokenBudget, 0, 1_000_000_000)) {
    recordErrors.push(
      issue(
        `${path}.promptTokenBudget`,
        "model.promptTokenBudget",
        "Prompt token budget must be null or a non-negative integer.",
      ),
    );
  }
  const promptCuts: string[] = [];
  if (!Array.isArray(input.promptCuts)) {
    recordErrors.push(issue(`${path}.promptCuts`, "model.promptCuts", "Prompt cuts must be an array."));
  } else {
    const tooMany = input.promptCuts.length > PROMPT_CUT_LIMITS.entriesMax;
    if (tooMany) {
      recordErrors.push(
        issue(`${path}.promptCuts`, "model.promptCuts.count", "A call can store at most 24 prompt cuts."),
      );
    }
    const scanLength = tooMany ? 0 : input.promptCuts.length;
    for (let index = 0; index < scanLength; index += 1) {
      const entry = input.promptCuts[index];
      if (
        typeof entry !== "string" ||
        entry.length === 0 ||
        entry.length > PROMPT_CUT_LIMITS.entryLengthMax
      ) {
        recordErrors.push(
          issue(
            `${path}.promptCuts[${index}]`,
            "model.promptCuts.entry",
            "A prompt cut must be a non-empty string of at most 60 characters.",
          ),
        );
        continue;
      }
      promptCuts.push(entry);
    }
  }
  const rawOutputs = parseRawOutputs(input.rawOutputs, `${path}.rawOutputs`, recordErrors, options);
  pushValidationIssues(errors, recordErrors, errorLimit);
  if (recordErrors.length > 0 || rawOutputs === null) return null;
  return {
    modelName: input.modelName as string,
    providerImplementation: input.providerImplementation as string,
    usage,
    latencyMs: input.latencyMs as number,
    finishReason: input.finishReason as string | null,
    repairAttempted: input.repairAttempted as boolean,
    repairSucceeded: input.repairSucceeded as boolean,
    promptCharacters: input.promptCharacters as number,
    promptTokenBudget: input.promptTokenBudget as number | null,
    promptCuts,
    rawOutputs,
  };
}

function checkFailureCode(
  value: unknown,
  path: string,
  errors: ValidationIssue[],
  required: boolean,
): string | null {
  if (value === null) {
    if (required) errors.push(issue(path, "failureCode.required", "A failed step needs a failure code."));
    return null;
  }
  if (typeof value !== "string" || value.trim().length === 0 || value.length > 120) {
    errors.push(issue(path, "failureCode.invalid", "Failure code is not valid."));
    return null;
  }
  if (!required) errors.push(issue(path, "failureCode.unexpected", "A successful step has no failure code."));
  return value;
}

function checkRecordsInfo(
  input: unknown,
  errors: ValidationIssue[],
  options: TurnValidationOptions = {},
): TurnRecordsInfo | null {
  const errorLimit = errorLimitOf(options);
  const bounded = isBoundedValidation(options);
  if (bounded && errors.length >= errorLimit) return null;
  if (!isPlainObject(input)) {
    if (errors.length < errorLimit) {
      errors.push(issue("records", "records.type", "Records info must be an object."));
    }
    return null;
  }
  const recordErrors: ValidationIssue[] = [];
  addRecordUnknownKeys(recordErrors, errors, input, RECORDS_KEYS, "records", errorLimit);
  const status = input.status;
  if (status !== "applied" && status !== "failed") {
    recordErrors.push(issue("records.status", "records.status", "Records status must be applied or failed."));
  }
  let model: TurnModelInfo | null = null;
  if (input.model !== null) {
    model = parseModelInfo(input.model, "records.model", recordErrors, options);
  }
  const failureCode = checkFailureCode(
    input.failureCode,
    "records.failureCode",
    recordErrors,
    status === "failed",
  );
  if (status === "applied" && input.model === null) {
    recordErrors.push(
      issue("records.model", "records.model", "An applied records result needs its model info."),
    );
  }
  pushValidationIssues(errors, recordErrors, errorLimit);
  if (recordErrors.length > 0 || (status !== "applied" && status !== "failed")) return null;
  return { status, model, failureCode };
}

function checkCheckDecisionInfo(
  input: unknown,
  errors: ValidationIssue[],
  options: TurnValidationOptions = {},
): TurnCheckDecisionInfo | null {
  const errorLimit = errorLimitOf(options);
  const bounded = isBoundedValidation(options);
  if (bounded && errors.length >= errorLimit) return null;
  if (!isPlainObject(input)) {
    if (errors.length < errorLimit) {
      errors.push(issue("checkDecision", "checkDecision.type", "Check decision info must be an object."));
    }
    return null;
  }
  const recordErrors: ValidationIssue[] = [];
  addRecordUnknownKeys(recordErrors, errors, input, CHECK_DECISION_KEYS, "checkDecision", errorLimit);
  const status = input.status;
  if (status !== "check" && status !== "none" && status !== "failed" && status !== "copied") {
    recordErrors.push(
      issue("checkDecision.status", "checkDecision.status", "Check decision status is not valid."),
    );
  }
  let model: TurnModelInfo | null = null;
  if (input.model !== null) {
    model = parseModelInfo(input.model, "checkDecision.model", recordErrors, options);
  }
  const failureCode = checkFailureCode(
    input.failureCode,
    "checkDecision.failureCode",
    recordErrors,
    status === "failed",
  );
  if ((status === "check" || status === "none") && input.model === null) {
    recordErrors.push(
      issue("checkDecision.model", "checkDecision.model", "A decided check needs its model info."),
    );
  }
  if (status === "copied" && (input.model !== null || input.failureCode !== null)) {
    recordErrors.push(
      issue(
        "checkDecision.status",
        "checkDecision.copied",
        "A copied decision has no model or failure code.",
      ),
    );
  }
  pushValidationIssues(errors, recordErrors, errorLimit);
  if (
    recordErrors.length > 0 ||
    (status !== "check" && status !== "none" && status !== "failed" && status !== "copied")
  ) {
    return null;
  }
  return { status, model, failureCode };
}

function checkPlanCallInfo(
  input: unknown,
  errors: ValidationIssue[],
  options: TurnValidationOptions = {},
): TurnPlanCallInfo | null {
  const errorLimit = errorLimitOf(options);
  const bounded = isBoundedValidation(options);
  if (bounded && errors.length >= errorLimit) return null;
  if (!isPlainObject(input)) {
    if (errors.length < errorLimit) {
      errors.push(issue("planCall", "planCall.type", "Plan call info must be an object."));
    }
    return null;
  }
  const recordErrors: ValidationIssue[] = [];
  addRecordUnknownKeys(recordErrors, errors, input, PLAN_CALL_KEYS, "planCall", errorLimit);
  const status = input.status;
  if (status !== "created" && status !== "copied" && status !== "replanned" && status !== "failed") {
    recordErrors.push(issue("planCall.status", "planCall.status", "Plan call status is not valid."));
  }
  const trigger = input.trigger;
  if (
    trigger !== "opening" &&
    trigger !== "no_thread" &&
    trigger !== "cold" &&
    trigger !== "chapter" &&
    trigger !== "story"
  ) {
    recordErrors.push(issue("planCall.trigger", "planCall.trigger", "Plan call trigger is not valid."));
  }
  let model: TurnModelInfo | null = null;
  if (input.model !== null) {
    model = parseModelInfo(input.model, "planCall.model", recordErrors, options);
  }
  const failureCode = checkFailureCode(
    input.failureCode,
    "planCall.failureCode",
    recordErrors,
    status === "failed",
  );
  if (status === "created" || status === "replanned") {
    if (input.model === null) {
      recordErrors.push(
        issue("planCall.model", "planCall.model", "A successful plan call needs model info."),
      );
    }
  }
  if (status === "copied" && input.model !== null) {
    recordErrors.push(issue("planCall.model", "planCall.copied", "A copied plan call has no model."));
  }
  if (status === "created" && trigger !== "opening") {
    recordErrors.push(
      issue("planCall.trigger", "planCall.trigger", "A created plan has the opening trigger."),
    );
  }
  if (status === "copied" && trigger !== "opening") {
    recordErrors.push(
      issue("planCall.trigger", "planCall.trigger", "A copied plan has the opening trigger."),
    );
  }
  if (
    (status === "replanned" || status === "failed") &&
    trigger !== "no_thread" &&
    trigger !== "cold" &&
    trigger !== "chapter" &&
    trigger !== "story"
  ) {
    recordErrors.push(
      issue(
        "planCall.trigger",
        "planCall.trigger",
        "A Replan needs the no_thread, cold, chapter, or story trigger.",
      ),
    );
  }
  pushValidationIssues(errors, recordErrors, errorLimit);
  if (
    recordErrors.length > 0 ||
    (status !== "created" && status !== "copied" && status !== "replanned" && status !== "failed")
  ) {
    return null;
  }
  return {
    status,
    trigger: trigger as TurnPlanCallInfo["trigger"],
    model,
    failureCode,
  };
}

function checkPushInfo(
  input: unknown,
  errors: ValidationIssue[],
  options: TurnValidationOptions = {},
): TurnPush | null {
  const errorLimit = errorLimitOf(options);
  const bounded = isBoundedValidation(options);
  if (bounded && errors.length >= errorLimit) return null;
  if (!isPlainObject(input)) {
    if (errors.length < errorLimit) {
      errors.push(issue("push", "push.type", "Push must be an object or null."));
    }
    return null;
  }
  const recordErrors: ValidationIssue[] = [];
  addRecordUnknownKeys(recordErrors, errors, input, PUSH_KEYS, "push", errorLimit);
  if (typeof input.threadId !== "string" || !THREAD_ID_PATTERN.test(input.threadId)) {
    recordErrors.push(issue("push.threadId", "push.threadId", "Push thread id is not valid."));
  }
  pushValidationIssues(errors, recordErrors, errorLimit);
  if (recordErrors.length > 0) return null;
  return { threadId: input.threadId as string };
}

function checkDirection(
  input: unknown,
  errors: ValidationIssue[],
  kind: TurnKind | null,
  options: TurnValidationOptions = {},
): TurnDirection | null {
  if (input === undefined) {
    errors.push(issue("direction", "direction.type", "Turn direction must be an object or null."));
    return null;
  }
  if (input === null) return null;
  if (kind !== "act" && kind !== "roll") {
    errors.push(issue("direction", "direction.kind", "This turn kind cannot carry a direction."));
    return null;
  }
  if (!isPlainObject(input)) {
    errors.push(issue("direction", "direction.type", "Turn direction must be an object or null."));
    return null;
  }
  const recordErrors: ValidationIssue[] = [];
  addRecordUnknownKeys(recordErrors, errors, input, DIRECTION_KEYS, "direction", errorLimitOf(options));
  const directionKind = input.kind;
  if (
    typeof directionKind !== "string" ||
    !(TURN_DIRECTION_KINDS as readonly string[]).includes(directionKind)
  ) {
    recordErrors.push(issue("direction.kind", "direction.kind", "Direction kind is not valid."));
  }
  const hasThread = input.threadId !== undefined;
  const hasPressure = input.pressureId !== undefined;
  const hasBeat = input.beat !== undefined;
  const hasRecordKind = input.recordKind !== undefined;
  const hasRecordId = input.recordId !== undefined;
  if (directionKind === "pressure_trigger") {
    if (typeof input.pressureId !== "string" || !PRESSURE_ID_PATTERN.test(input.pressureId)) {
      recordErrors.push(issue("direction.pressureId", "direction.pressureId", "Pressure id is not valid."));
    }
    if (hasThread || hasBeat || hasRecordKind || hasRecordId) {
      recordErrors.push(issue("direction", "direction.fields", "This direction carries only a pressure id."));
    }
  } else if (directionKind === "aftermath" || directionKind === "new_story") {
    if (hasThread || hasPressure || hasBeat || hasRecordKind || hasRecordId) {
      recordErrors.push(
        issue("direction", "direction.fields", "This direction carries no thread, pressure, or beat."),
      );
    }
  } else if (directionKind === "due") {
    const recordKind = input.recordKind;
    const recordId = input.recordId;
    const kindValid = recordKind === "fact" || recordKind === "quest";
    if (!kindValid) {
      recordErrors.push(
        issue("direction.recordKind", "direction.recordKind", "Due record kind must be fact or quest."),
      );
    }
    if (
      typeof recordId !== "string" ||
      (recordKind === "fact"
        ? !FACT_ID_PATTERN.test(recordId)
        : recordKind === "quest"
          ? !QUEST_ID_PATTERN.test(recordId)
          : true)
    ) {
      recordErrors.push(issue("direction.recordId", "direction.recordId", "Due record id is not valid."));
    }
    if (hasThread || hasPressure || hasBeat) {
      recordErrors.push(
        issue("direction", "direction.fields", "This direction carries only a record kind and id."),
      );
    }
    const parent = options.parentSnapshot ?? null;
    if (parent !== null && kindValid && typeof recordId === "string") {
      const record =
        recordKind === "fact"
          ? parent.facts.find((entry) => entry.id === recordId)
          : parent.quests.find((entry) => entry.id === recordId);
      if (!record) {
        recordErrors.push(
          issue("direction.recordId", "direction.record", "The due record is not in the parent snapshot."),
        );
      } else {
        const open =
          recordKind === "fact"
            ? (record as (typeof parent.facts)[number]).status === "active"
            : isOpenQuestStatus((record as (typeof parent.quests)[number]).status);
        if (!open) {
          recordErrors.push(issue("direction.recordId", "direction.record", "The due record is not open."));
        } else if (record.due === null) {
          recordErrors.push(
            issue("direction.recordId", "direction.record", "The due record has no due time."),
          );
        } else {
          if (compareWorldTime(record.due, parent.time) > 0) {
            recordErrors.push(
              issue("direction.recordId", "direction.record", "The due record is not due yet."),
            );
          }
          if (record.dueShownStoryPoint !== null) {
            recordErrors.push(
              issue("direction.recordId", "direction.record", "The due record was already shown."),
            );
          }
        }
      }
    }
  } else if (
    directionKind === "closing" ||
    directionKind === "world_resolves" ||
    directionKind === "main_beat" ||
    directionKind === "push"
  ) {
    if (typeof input.threadId !== "string" || !THREAD_ID_PATTERN.test(input.threadId)) {
      recordErrors.push(
        issue("direction.threadId", "direction.threadId", "Direction thread id is not valid."),
      );
    }
    if (hasPressure) {
      recordErrors.push(
        issue("direction.pressureId", "direction.fields", "This direction carries no pressure id."),
      );
    }
    if (hasRecordKind || hasRecordId) {
      recordErrors.push(issue("direction", "direction.fields", "This direction carries no record."));
    }
    if (directionKind === "main_beat") {
      if (input.beat !== "turn" && input.beat !== "conclusion") {
        recordErrors.push(issue("direction.beat", "direction.beat", "Main beat must be turn or conclusion."));
      }
    } else if (hasBeat) {
      recordErrors.push(issue("direction.beat", "direction.fields", "This direction carries no beat."));
    }
  }
  pushValidationIssues(errors, recordErrors, errorLimitOf(options));
  if (recordErrors.length > 0) return null;
  if (directionKind === "pressure_trigger") {
    return { kind: "pressure_trigger", pressureId: input.pressureId as string };
  }
  if (directionKind === "aftermath") {
    return { kind: "aftermath" };
  }
  if (directionKind === "new_story") {
    return { kind: "new_story" };
  }
  if (directionKind === "due") {
    return {
      kind: "due",
      recordKind: input.recordKind as "fact" | "quest",
      recordId: input.recordId as string,
    };
  }
  if (directionKind === "closing") {
    return { kind: "closing", threadId: input.threadId as string };
  }
  if (directionKind === "world_resolves") {
    return { kind: "world_resolves", threadId: input.threadId as string };
  }
  if (directionKind === "main_beat") {
    return {
      kind: "main_beat",
      threadId: input.threadId as string,
      beat: input.beat as "turn" | "conclusion",
    };
  }
  return { kind: "push", threadId: input.threadId as string };
}

function checkChapterEnd(
  input: unknown,
  errors: ValidationIssue[],
  kind: TurnKind | null,
  options: TurnValidationOptions = {},
): number | null {
  if (input === undefined) {
    errors.push(issue("chapterEnd", "chapterEnd.type", "Chapter end must be a number or null."));
    return null;
  }
  if (input === null) return null;
  if (!isIntegerInRange(input, 1, 1_000_000_000)) {
    errors.push(issue("chapterEnd", "chapterEnd.invalid", "Chapter end must be null or a positive integer."));
    return null;
  }
  if (kind === "opening" || kind === "correction") {
    errors.push(issue("chapterEnd", "chapterEnd.kind", "This turn kind cannot end a chapter."));
    return null;
  }
  return input;
}

function checkChapterCard(
  input: unknown,
  errors: ValidationIssue[],
  chapterEnd: number | null,
  options: TurnValidationOptions = {},
): ChapterCard | null {
  if (input === undefined) {
    errors.push(issue("chapterCard", "chapterCard.type", "Chapter card must be an object or null."));
    return null;
  }
  if (input === null) {
    if (chapterEnd !== null) {
      errors.push(issue("chapterCard", "chapterCard.required", "A chapter end turn needs a chapter card."));
    }
    return null;
  }
  if (chapterEnd === null) {
    errors.push(
      issue("chapterCard", "chapterCard.unexpected", "Only a chapter end turn carries a chapter card."),
    );
  }
  if (!isPlainObject(input)) {
    errors.push(issue("chapterCard", "chapterCard.type", "Chapter card must be an object or null."));
    return null;
  }
  const errorLimit = errorLimitOf(options);
  const recordErrors: ValidationIssue[] = [];
  addRecordUnknownKeys(recordErrors, errors, input, CHAPTER_CARD_KEYS, "chapterCard", errorLimit);
  if (!isIntegerInRange(input.chapter, 1, 1_000_000_000)) {
    recordErrors.push(issue("chapterCard.chapter", "chapterCard.chapter", "Chapter number is not valid."));
  } else if (chapterEnd !== null && input.chapter !== chapterEnd) {
    recordErrors.push(
      issue("chapterCard.chapter", "chapterCard.mismatch", "Chapter card must name the chapter end."),
    );
  }
  if (!isIntegerInRange(input.story, 1, 1_000_000_000)) {
    recordErrors.push(issue("chapterCard.story", "chapterCard.story", "Story number is not valid."));
  }
  if (!isIntegerInRange(input.storyChapter, 1, 1_000_000_000)) {
    recordErrors.push(
      issue("chapterCard.storyChapter", "chapterCard.storyChapter", "Story chapter number is not valid."),
    );
  }
  if (typeof input.storyEnd !== "boolean") {
    recordErrors.push(issue("chapterCard.storyEnd", "chapterCard.storyEnd", "Story end must be a boolean."));
  }
  const recaps: string[] = [];
  if (!Array.isArray(input.recaps)) {
    recordErrors.push(issue("chapterCard.recaps", "chapterCard.recaps", "Chapter recaps must be an array."));
  } else if (input.recaps.length > 4) {
    recordErrors.push(
      issue("chapterCard.recaps", "chapterCard.recaps", "A chapter card holds at most four recaps."),
    );
  } else {
    for (let index = 0; index < input.recaps.length; index += 1) {
      const entry = input.recaps[index];
      if (
        typeof entry !== "string" ||
        entry.trim().length === 0 ||
        !codePointsAtMost(entry, PROBE_LIMITS.recapMax)
      ) {
        recordErrors.push(
          issue(`chapterCard.recaps[${index}]`, "chapterCard.recaps", "A chapter recap is not valid."),
        );
      } else {
        recaps.push(entry);
      }
    }
  }
  let choice: string | null = null;
  if (input.choice === undefined) {
    recordErrors.push(issue("chapterCard.choice", "chapterCard.choice", "Chapter choice is required."));
  } else if (input.choice !== null) {
    if (
      typeof input.choice !== "string" ||
      input.choice.trim().length === 0 ||
      !codePointsAtMost(input.choice, PROBE_LIMITS.closeHowMax)
    ) {
      recordErrors.push(issue("chapterCard.choice", "chapterCard.choice", "Chapter choice is not valid."));
    } else {
      choice = input.choice;
    }
  }
  pushValidationIssues(errors, recordErrors, errorLimit);
  if (recordErrors.length > 0 || chapterEnd === null) return null;
  return {
    chapter: chapterEnd,
    story: input.story as number,
    storyChapter: input.storyChapter as number,
    storyEnd: input.storyEnd as boolean,
    recaps,
    choice,
  };
}

function checkChapterReplanCopy(
  input: unknown,
  errors: ValidationIssue[],
  options: TurnValidationOptions = {},
): ChapterReplanCopy | null {
  if (input === undefined) {
    errors.push(
      issue("chapterReplanCopy", "chapterReplanCopy.type", "Chapter Replan copy must be an object or null."),
    );
    return null;
  }
  if (input === null) return null;
  if (!isPlainObject(input)) {
    errors.push(
      issue("chapterReplanCopy", "chapterReplanCopy.type", "Chapter Replan copy must be an object or null."),
    );
    return null;
  }
  const errorLimit = errorLimitOf(options);
  const recordErrors: ValidationIssue[] = [];
  addRecordUnknownKeys(
    recordErrors,
    errors,
    input,
    CHAPTER_REPLAN_COPY_KEYS,
    "chapterReplanCopy",
    errorLimit,
  );
  if (
    input.mode !== "replan" &&
    input.mode !== "promote" &&
    input.mode !== "failed" &&
    input.mode !== "story"
  ) {
    recordErrors.push(issue("chapterReplanCopy.mode", "chapterReplanCopy.mode", "Copy mode is not valid."));
  }
  if (!isIntegerInRange(input.nextThreadCounter, 0, 1_000_000)) {
    recordErrors.push(
      issue(
        "chapterReplanCopy.nextThreadCounter",
        "chapterReplanCopy.counter",
        "Thread counter must be a non-negative integer.",
      ),
    );
  }
  const closedIds: string[] = [];
  if (!Array.isArray(input.closedIds)) {
    recordErrors.push(
      issue("chapterReplanCopy.closedIds", "chapterReplanCopy.closedIds", "Closed ids must be an array."),
    );
  } else {
    const seen = new Set<string>();
    for (let index = 0; index < input.closedIds.length; index += 1) {
      const id = input.closedIds[index];
      if (typeof id !== "string" || !THREAD_ID_PATTERN.test(id) || seen.has(id)) {
        recordErrors.push(
          issue(
            `chapterReplanCopy.closedIds[${index}]`,
            "chapterReplanCopy.closedIds",
            "Closed thread id is not valid.",
          ),
        );
      } else {
        seen.add(id);
        closedIds.push(id);
      }
    }
  }
  const dropped: { id: string; outcome: string | null }[] = [];
  if (!Array.isArray(input.dropped)) {
    recordErrors.push(
      issue("chapterReplanCopy.dropped", "chapterReplanCopy.dropped", "Dropped threads must be an array."),
    );
  } else {
    const seenDropped = new Set<string>();
    const closedSet = new Set(closedIds);
    for (let index = 0; index < input.dropped.length; index += 1) {
      const entry = input.dropped[index];
      const path = `chapterReplanCopy.dropped[${index}]`;
      if (!isPlainObject(entry)) {
        recordErrors.push(issue(path, "chapterReplanCopy.dropped", "A dropped thread entry is not valid."));
        continue;
      }
      const entryErrors: ValidationIssue[] = [];
      addRecordUnknownKeys(entryErrors, errors, entry, ["id", "outcome"], path, errorLimit);
      if (typeof entry.id !== "string" || !THREAD_ID_PATTERN.test(entry.id) || seenDropped.has(entry.id)) {
        entryErrors.push(issue(`${path}.id`, "chapterReplanCopy.dropped", "Dropped thread id is not valid."));
      } else if (!closedSet.has(entry.id)) {
        entryErrors.push(
          issue(`${path}.id`, "chapterReplanCopy.dropped", "A dropped thread must be in closedIds."),
        );
      }
      let outcome: string | null = null;
      if (entry.outcome !== null) {
        if (typeof entry.outcome !== "string" || entry.outcome.trim().length === 0) {
          entryErrors.push(
            issue(`${path}.outcome`, "chapterReplanCopy.dropped", "Dropped outcome is not valid."),
          );
        } else if (!codePointsAtMost(entry.outcome, THREAD_LEFT_BEHIND_OUTCOME_MAX)) {
          entryErrors.push(
            issue(`${path}.outcome`, "chapterReplanCopy.dropped", "Dropped outcome is too long."),
          );
        } else {
          outcome = entry.outcome;
        }
      }
      if (entryErrors.length === 0 && typeof entry.id === "string") {
        seenDropped.add(entry.id);
        dropped.push({ id: entry.id, outcome });
      }
      pushValidationIssues(recordErrors, entryErrors, errorLimit);
    }
  }
  if (
    input.pressureNotice !== null &&
    input.pressureNotice !== "missing" &&
    input.pressureNotice !== "limit"
  ) {
    recordErrors.push(
      issue(
        "chapterReplanCopy.pressureNotice",
        "chapterReplanCopy.pressureNotice",
        "Pressure notice is not valid.",
      ),
    );
  }
  let pressureCreate: ValidatedPressureCreate | null = null;
  if (input.pressureCreate !== null) {
    if (!isPlainObject(input.pressureCreate)) {
      recordErrors.push(
        issue(
          "chapterReplanCopy.pressureCreate",
          "chapterReplanCopy.pressureCreate",
          "Pressure create is not valid.",
        ),
      );
    } else {
      const create = input.pressureCreate;
      if (create.op !== "create") {
        recordErrors.push(
          issue(
            "chapterReplanCopy.pressureCreate.op",
            "chapterReplanCopy.pressureCreate",
            "Pressure create op is not valid.",
          ),
        );
      }
      if (typeof create.id !== "string" || !PRESSURE_ID_PATTERN.test(create.id)) {
        recordErrors.push(
          issue(
            "chapterReplanCopy.pressureCreate.id",
            "chapterReplanCopy.pressureCreate",
            "Pressure id is not valid.",
          ),
        );
      }
      for (const key of ["name", "goal", "sign", "consequence"] as const) {
        const max =
          key === "name"
            ? PROBE_LIMITS.nameMax
            : key === "goal"
              ? PROBE_LIMITS.goalMax
              : key === "sign"
                ? PROBE_LIMITS.signMax
                : PROBE_LIMITS.consequenceMax;
        checkString(create[key], `chapterReplanCopy.pressureCreate.${key}`, max, recordErrors);
      }
      const moves: string[] = [];
      if (!Array.isArray(create.moves) || create.moves.length !== PROBE_LIMITS.pressureMoves) {
        recordErrors.push(
          issue(
            "chapterReplanCopy.pressureCreate.moves",
            "chapterReplanCopy.pressureCreate",
            "A pressure needs four moves.",
          ),
        );
      } else {
        create.moves.forEach((entry, index) => {
          if (
            checkString(
              entry,
              `chapterReplanCopy.pressureCreate.moves[${index}]`,
              PROBE_LIMITS.pressureMoveMax,
              recordErrors,
            )
          ) {
            moves.push(entry);
          }
        });
      }
      if (create.status !== "active") {
        recordErrors.push(
          issue(
            "chapterReplanCopy.pressureCreate.status",
            "chapterReplanCopy.pressureCreate",
            "New pressure must start active.",
          ),
        );
      }
      let clockOk = false;
      const createClock = create.clock;
      if (!isPlainObject(createClock)) {
        recordErrors.push(
          issue(
            "chapterReplanCopy.pressureCreate.clock",
            "chapterReplanCopy.pressureCreate",
            "Clock is not valid.",
          ),
        );
      } else {
        if (createClock.segments !== RULES.clockSegments) {
          recordErrors.push(
            issue(
              "chapterReplanCopy.pressureCreate.clock.segments",
              "chapterReplanCopy.pressureCreate",
              "Clock segments are not valid.",
            ),
          );
        }
        if (!isIntegerInRange(createClock.filled, 0, createClock.segments as number)) {
          recordErrors.push(
            issue(
              "chapterReplanCopy.pressureCreate.clock.filled",
              "chapterReplanCopy.pressureCreate",
              "Clock filled is not valid.",
            ),
          );
        } else {
          clockOk = true;
        }
      }
      if (
        !isIntegerInRange(create.cadence, 1, 100) ||
        !RULES.pressureCadence.includes(create.cadence as number)
      ) {
        recordErrors.push(
          issue(
            "chapterReplanCopy.pressureCreate.cadence",
            "chapterReplanCopy.pressureCreate",
            "Cadence is not valid.",
          ),
        );
      }
      if (!isIntegerInRange(create.lastMoveStoryPoint, 1, 1_000_000_000)) {
        recordErrors.push(
          issue(
            "chapterReplanCopy.pressureCreate.lastMoveStoryPoint",
            "chapterReplanCopy.pressureCreate",
            "Last move story point is not valid.",
          ),
        );
      }
      if (create.nudgedStoryPoint !== null && !isIntegerInRange(create.nudgedStoryPoint, 1, 1_000_000_000)) {
        recordErrors.push(
          issue(
            "chapterReplanCopy.pressureCreate.nudgedStoryPoint",
            "chapterReplanCopy.pressureCreate",
            "Nudged story point is not valid.",
          ),
        );
      }
      if (recordErrors.length === 0 && clockOk && moves.length === PROBE_LIMITS.pressureMoves) {
        pressureCreate = {
          op: "create",
          id: create.id as string,
          name: create.name as string,
          goal: create.goal as string,
          sign: create.sign as string,
          consequence: create.consequence as string,
          moves: moves as [string, string, string, string],
          status: "active",
          clock: {
            segments: (createClock as { segments: number }).segments,
            filled: (createClock as { filled: number }).filled,
          },
          cadence: create.cadence as number,
          lastMoveStoryPoint: create.lastMoveStoryPoint as number,
          nudgedStoryPoint: create.nudgedStoryPoint as number | null,
        };
      }
    }
  }
  let plan: WorldPlan | null = null;
  if (!isPlainObject(input.plan)) {
    recordErrors.push(issue("chapterReplanCopy.plan", "chapterReplanCopy.plan", "Copied plan is not valid."));
  } else {
    plan = input.plan as unknown as WorldPlan;
  }
  pushValidationIssues(errors, recordErrors, errorLimit);
  if (recordErrors.length > 0 || plan === null) return null;
  return {
    mode: input.mode as ChapterReplanCopyMode,
    plan,
    nextThreadCounter: input.nextThreadCounter as number,
    closedIds,
    pressureCreate,
    pressureNotice: input.pressureNotice as "missing" | "limit" | null,
    dropped,
  };
}

function checkTiming(
  input: unknown,
  errors: ValidationIssue[],
  kind: TurnKind | null,
  options: TurnValidationOptions = {},
): TurnTiming | null {
  const errorLimit = errorLimitOf(options);
  const bounded = isBoundedValidation(options);
  if (bounded && errors.length >= errorLimit) return null;
  if (!isPlainObject(input)) {
    if (errors.length < errorLimit) {
      errors.push(issue("timing", "timing.type", "Timing must be an object."));
    }
    return null;
  }
  const recordErrors: ValidationIssue[] = [];
  addRecordUnknownKeys(recordErrors, errors, input, TIMING_KEYS, "timing", errorLimit);
  if (!isTimestamp(input.requestedAt)) {
    recordErrors.push(
      issue("timing.requestedAt", "timing.requestedAt", "Requested time must be an ISO date string."),
    );
  }
  for (const key of ["startedAt", "proseReadyAt"] as const) {
    const value = input[key];
    if (value !== null && !isTimestamp(value)) {
      recordErrors.push(issue(`timing.${key}`, `timing.${key}`, "Time must be null or an ISO date string."));
    }
  }
  if (kind === "correction" && (input.startedAt !== null || input.proseReadyAt !== null)) {
    recordErrors.push(
      issue("timing.startedAt", "timing.correction", "A correction has no started or prose-ready time."),
    );
  }
  pushValidationIssues(errors, recordErrors, errorLimit);
  if (recordErrors.length > 0) return null;
  return {
    requestedAt: input.requestedAt as string,
    startedAt: (input.startedAt as string | null) ?? null,
    proseReadyAt: (input.proseReadyAt as string | null) ?? null,
  };
}

function parseRequestTuple(
  raw: unknown,
  errors: ValidationIssue[],
  options: TurnValidationOptions = {},
): TurnRequestTuple | null {
  const errorLimit = errorLimitOf(options);
  const bounded = isBoundedValidation(options);
  const requestLimit = Math.max(0, errorLimit - errors.length);
  if (bounded && requestLimit <= 0) return null;
  if (!isPlainObject(raw)) {
    if (errors.length < errorLimit) {
      errors.push(issue("request", "request.type", "Request tuple must be an object."));
    }
    return null;
  }
  const rawKind = raw.kind;
  if (rawKind === "opening") {
    const requestErrors: ValidationIssue[] = [];
    addRecordUnknownKeys(requestErrors, errors, raw, ACT_REQUEST_KEYS, "request", errorLimit);
    if (raw.parentRequestId !== null) {
      requestErrors.push(
        issue("request.parentRequestId", "request.parentRequestId", "Parent request must be null."),
      );
    }
    let expectedHeadRequestId: string | null = null;
    if (raw.expectedHeadRequestId !== null) {
      if (
        typeof raw.expectedHeadRequestId !== "string" ||
        !SAFE_REQUEST_ID_PATTERN.test(raw.expectedHeadRequestId)
      ) {
        requestErrors.push(
          issue(
            "request.expectedHeadRequestId",
            "request.expectedHeadRequestId",
            "Expected head must be null or a request id.",
          ),
        );
      } else {
        expectedHeadRequestId = raw.expectedHeadRequestId;
      }
    }
    let regenerateTargetRequestId: string | null = null;
    if (raw.regenerateTargetRequestId !== null) {
      if (
        typeof raw.regenerateTargetRequestId !== "string" ||
        !SAFE_REQUEST_ID_PATTERN.test(raw.regenerateTargetRequestId)
      ) {
        requestErrors.push(
          issue(
            "request.regenerateTargetRequestId",
            "request.regenerateTargetRequestId",
            "Regenerate target must be null or a request id.",
          ),
        );
      } else {
        regenerateTargetRequestId = raw.regenerateTargetRequestId;
      }
    }
    if (expectedHeadRequestId !== null && regenerateTargetRequestId === null) {
      requestErrors.push(
        issue(
          "request.expectedHeadRequestId",
          "request.expectedHeadRequestId",
          "An opening expected head is allowed only when regenerating.",
        ),
      );
    }
    if (expectedHeadRequestId === null && regenerateTargetRequestId !== null) {
      requestErrors.push(
        issue(
          "request.expectedHeadRequestId",
          "request.expectedHeadRequestId",
          "A regenerated opening needs an expected head request id.",
        ),
      );
    }
    if (raw.action !== null) {
      requestErrors.push(
        issue("request.action", "request.action.invalid", "An opening request action must be null."),
      );
    }
    pushValidationIssues(errors, requestErrors, errorLimit);
    if (requestErrors.length > 0) return null;
    return {
      kind: "opening",
      parentRequestId: null,
      expectedHeadRequestId,
      regenerateTargetRequestId,
      action: null,
    };
  }
  if (rawKind === "roll" || rawKind === "back_off") {
    const requestErrors: ValidationIssue[] = [];
    addRecordUnknownKeys(requestErrors, errors, raw, RESOLVING_REQUEST_KEYS, "request", errorLimit);
    for (const key of ["parentRequestId", "expectedHeadRequestId"] as const) {
      const value = raw[key];
      if (typeof value !== "string" || !SAFE_REQUEST_ID_PATTERN.test(value)) {
        requestErrors.push(
          issue(`request.${key}`, `request.${key}.invalid`, "A request reference id is not valid."),
        );
      }
    }
    let regenerateTargetRequestId: string | null = null;
    if (raw.regenerateTargetRequestId !== null) {
      if (
        typeof raw.regenerateTargetRequestId !== "string" ||
        !SAFE_REQUEST_ID_PATTERN.test(raw.regenerateTargetRequestId)
      ) {
        requestErrors.push(
          issue(
            "request.regenerateTargetRequestId",
            "request.regenerateTargetRequestId",
            "Regenerate target must be null or a request id.",
          ),
        );
      } else {
        regenerateTargetRequestId = raw.regenerateTargetRequestId;
      }
    }
    let checkId: string | undefined;
    if (typeof raw.checkId !== "string" || !CHECK_ID_PATTERN.test(raw.checkId)) {
      requestErrors.push(issue("request.checkId", "request.checkId.invalid", "Check id is not valid."));
    } else {
      checkId = raw.checkId;
    }
    pushValidationIssues(errors, requestErrors, errorLimit);
    if (requestErrors.length > 0 || !checkId) return null;
    return {
      kind: rawKind,
      parentRequestId: raw.parentRequestId as string,
      expectedHeadRequestId: raw.expectedHeadRequestId as string,
      regenerateTargetRequestId,
      checkId,
    };
  }
  if (rawKind === "act" || rawKind === "correction") {
    const requestErrors: ValidationIssue[] = [];
    addRecordUnknownKeys(
      requestErrors,
      errors,
      raw,
      rawKind === "act" ? ACT_REQUEST_KEYS : CORRECTION_REQUEST_KEYS,
      "request",
      errorLimit,
    );
    for (const key of ["parentRequestId", "expectedHeadRequestId"] as const) {
      const value = raw[key];
      if (typeof value !== "string" || !SAFE_REQUEST_ID_PATTERN.test(value)) {
        requestErrors.push(
          issue(`request.${key}`, `request.${key}.invalid`, "A request reference id is not valid."),
        );
      }
    }
    let regenerateTargetRequestId: string | null = null;
    if (rawKind === "act" && raw.regenerateTargetRequestId !== null) {
      if (
        typeof raw.regenerateTargetRequestId !== "string" ||
        !SAFE_REQUEST_ID_PATTERN.test(raw.regenerateTargetRequestId)
      ) {
        requestErrors.push(
          issue(
            "request.regenerateTargetRequestId",
            "request.regenerateTargetRequestId",
            "Regenerate target must be null or a request id.",
          ),
        );
      } else {
        regenerateTargetRequestId = raw.regenerateTargetRequestId;
      }
    } else if (raw.regenerateTargetRequestId !== null) {
      requestErrors.push(
        issue(
          "request.regenerateTargetRequestId",
          "request.regenerateTargetRequestId",
          "Regenerate target must be null.",
        ),
      );
    }
    if (rawKind === "act") {
      let action: { kind: TurnActActionKind; text: string } | undefined;
      if (!isPlainObject(raw.action)) {
        requestErrors.push(issue("request.action", "request.action.type", "Action must be an object."));
      } else {
        const actionErrors: ValidationIssue[] = [];
        addRecordUnknownKeys(
          actionErrors,
          errors,
          raw.action,
          ["kind", "text"],
          "request.action",
          errorLimit,
        );
        if (
          typeof raw.action.kind !== "string" ||
          !TURN_ACT_ACTION_KINDS.includes(raw.action.kind as TurnActActionKind)
        ) {
          actionErrors.push(issue("request.action.kind", "request.action.kind", "Action kind is not valid."));
        }
        checkString(raw.action.text, "request.action.text", PROBE_LIMITS.actionTextMax, actionErrors);
        pushValidationIssues(requestErrors, actionErrors, requestLimit);
        if (actionErrors.length === 0) {
          action = {
            kind: raw.action.kind as TurnActActionKind,
            text: raw.action.text as string,
          };
        }
      }
      pushValidationIssues(errors, requestErrors, errorLimit);
      if (requestErrors.length > 0 || !action) return null;
      return {
        kind: "act",
        parentRequestId: raw.parentRequestId as string,
        expectedHeadRequestId: raw.expectedHeadRequestId as string,
        regenerateTargetRequestId,
        action,
      };
    }
    if (bounded && Array.isArray(raw.edits) && raw.edits.length > RULES.budgets.turnCharacters) {
      if (requestErrors.length < requestLimit) {
        requestErrors.push(issue("request.edits", "correction.too_many", "A correction has too many edits."));
      }
      pushValidationIssues(errors, requestErrors, errorLimit);
      return null;
    }
    const editRemaining = Math.max(0, requestLimit - requestErrors.length);
    if (bounded && editRemaining <= 0) {
      pushValidationIssues(errors, requestErrors, errorLimit);
      return null;
    }
    const parsedEdits = canonicalizeCorrectionEdits(
      raw.edits,
      bounded ? { errorLimit: editRemaining } : undefined,
    );
    let edits: CorrectionEdit[] | null = null;
    if (!parsedEdits.ok) {
      for (const entry of parsedEdits.errors) {
        if (requestErrors.length >= requestLimit) break;
        requestErrors.push({
          ...entry,
          path: entry.path ? `request.${entry.path}` : "request.edits",
        });
      }
    } else {
      if (canonicalJson(parsedEdits.edits) !== canonicalJson(raw.edits)) {
        requestErrors.push(
          issue(
            "request.edits",
            "correction.non_canonical",
            "Correction edits must be stored in canonical order.",
          ),
        );
      } else {
        edits = parsedEdits.edits;
      }
    }
    pushValidationIssues(errors, requestErrors, errorLimit);
    if (requestErrors.length > 0 || !edits) return null;
    return {
      kind: "correction",
      parentRequestId: raw.parentRequestId as string,
      expectedHeadRequestId: raw.expectedHeadRequestId as string,
      regenerateTargetRequestId: null,
      edits,
    };
  }
  errors.push(issue("request.kind", "request.kind", "Request kind is not valid."));
  return null;
}

function checkTurnMove(
  input: unknown,
  errors: ValidationIssue[],
  kind: TurnKind | null,
  storyPoint: number | null,
  snapshot: WorldSnapshot | null,
  options: TurnValidationOptions = {},
): TurnMove | null {
  const errorLimit = errorLimitOf(options);
  const bounded = isBoundedValidation(options);
  if (bounded && errors.length >= errorLimit) return null;
  if (kind === "opening" || kind === "correction") {
    if (input !== null) {
      errors.push(issue("move", "move.invalid", "This turn kind cannot carry a world move."));
    }
    return null;
  }
  if (input === undefined) {
    errors.push(issue("move", "move.type", "A world move field is required."));
    return null;
  }
  if (input === null) {
    if ((kind === "roll" || kind === "back_off") && snapshot !== null && snapshot.pendingMove !== null) {
      errors.push(
        issue("move", "move.pending", "A model turn with a pending move needs a stored move resolution."),
      );
    }
    return null;
  }
  if (!isPlainObject(input)) {
    errors.push(issue("move", "move.type", "A world move must be an object or null."));
    return null;
  }
  const recordErrors: ValidationIssue[] = [];
  addRecordUnknownKeys(recordErrors, errors, input, TURN_MOVE_KEYS, "move", errorLimit);
  const id = input.id;
  const pressureId = input.pressureId;
  if (typeof id !== "string" || !MOVE_ID_PATTERN.test(id)) {
    recordErrors.push(issue("move.id", "move.id", "Turn move id is not valid."));
  }
  if (typeof pressureId !== "string" || !PRESSURE_ID_PATTERN.test(pressureId)) {
    recordErrors.push(issue("move.pressureId", "move.pressureId", "Turn move pressure id is not valid."));
  }
  if (
    typeof id === "string" &&
    MOVE_ID_PATTERN.test(id) &&
    typeof pressureId === "string" &&
    PRESSURE_ID_PATTERN.test(pressureId) &&
    !id.endsWith(`:${pressureId}`)
  ) {
    recordErrors.push(issue("move.id", "move.id", "Turn move id must name its pressure."));
  }
  if (typeof id === "string" && MOVE_ID_PATTERN.test(id) && storyPoint !== null) {
    const moveStoryPoint = Number(id.split(":")[1]);
    if (moveStoryPoint > storyPoint) {
      recordErrors.push(issue("move.id", "move.id", "Turn move story point is in the future."));
    }
  }
  if (snapshot && typeof pressureId === "string" && PRESSURE_ID_PATTERN.test(pressureId)) {
    if (!snapshot.pressures.some((entry) => entry.id === pressureId)) {
      recordErrors.push(issue("move.pressureId", "move.pressureId", "Turn move pressure does not exist."));
    }
  }
  checkString(input.text, "move.text", PROBE_LIMITS.nextMoveMax, recordErrors);
  const delivery = input.delivery;
  if (delivery !== 1 && delivery !== 2) {
    recordErrors.push(issue("move.delivery", "move.delivery", "Turn move delivery must be 1 or 2."));
  }
  const outcome = input.outcome;
  const outcomeValid = typeof outcome === "string" && TURN_MOVE_OUTCOMES.includes(outcome as TurnMoveOutcome);
  if (!outcomeValid) {
    recordErrors.push(issue("move.outcome", "move.outcome", "Turn move outcome is not valid."));
  }
  let ack: MoveAckOutcome | undefined;
  if (input.ack !== undefined) {
    if (typeof input.ack !== "string" || !MOVE_ACK_OUTCOMES.includes(input.ack as MoveAckOutcome)) {
      recordErrors.push(issue("move.ack", "move.ack", "Turn move acknowledgement is not valid."));
    } else {
      ack = input.ack as MoveAckOutcome;
    }
  }
  if (outcomeValid) {
    const resolvedOutcome = outcome as TurnMoveOutcome;
    if (resolvedOutcome === "shown") {
      if (ack !== "shown") {
        recordErrors.push(issue("move.ack", "move.ack", "A shown move needs its matching ack."));
      }
    } else if (resolvedOutcome === "deferred") {
      if (ack !== "deferred") {
        recordErrors.push(issue("move.ack", "move.ack", "A deferred move needs a deferred ack."));
      }
    } else if (resolvedOutcome === "missing") {
      if (ack !== undefined) {
        recordErrors.push(issue("move.ack", "move.ack", "A missing move has no acknowledgement."));
      }
    } else if (resolvedOutcome === "offscreen") {
      if (delivery !== 2) {
        recordErrors.push(issue("move.delivery", "move.delivery", "An offscreen move needs delivery 2."));
      }
      if (ack !== undefined && ack !== "deferred") {
        recordErrors.push(issue("move.ack", "move.ack", "An offscreen move ack can only be deferred."));
      }
    } else if (resolvedOutcome === "superseded") {
      // A superseded move keeps any valid model acknowledgment or none.
    }
    if (delivery === 1 || delivery === 2) {
      if (resolvedOutcome === "deferred" || resolvedOutcome === "missing") {
        if (delivery !== 1) {
          recordErrors.push(
            issue("move.delivery", "move.delivery", "A deferred or missing move needs delivery 1."),
          );
        }
        if (
          snapshot &&
          (snapshot.pendingMove === null ||
            snapshot.pendingMove.id !== id ||
            snapshot.pendingMove.deliveries !== 1)
        ) {
          recordErrors.push(
            issue("move.pending", "move.pending", "A deferred or missing move must keep its pending move."),
          );
        }
      } else if (snapshot && snapshot.pendingMove !== null) {
        recordErrors.push(
          issue("move.pending", "move.pending", "This move resolution must clear the pending move."),
        );
      }
    }
  }
  pushValidationIssues(errors, recordErrors, errorLimit);
  if (recordErrors.length > 0) return null;
  return {
    id: id as string,
    pressureId: pressureId as string,
    text: input.text as string,
    delivery: delivery as 1 | 2,
    outcome: outcome as TurnMoveOutcome,
    ...(ack !== undefined ? { ack } : {}),
  };
}

export function validateTurnDocument(
  input: unknown,
  options: TurnValidationOptions = {},
): TurnValidationResult {
  const errorLimit = errorLimitOf(options);
  const bounded = isBoundedValidation(options);
  if (errorLimit <= 0) return { ok: false, errors: [] };
  if (!isPlainObject(input)) {
    return { ok: false, errors: [issue("", "turn.type", "Turn must be an object.")] };
  }
  const errors: ValidationIssue[] = unknownKeys(input, TURN_KEYS, "", errorLimit);
  if (input.schemaVersion !== TURN_SCHEMA_VERSION) {
    errors.push(issue("schemaVersion", "schemaVersion.invalid", `Schema version must be ${SAVE_VERSION}.`));
  }
  if (!isValidTurnId(input.id)) {
    errors.push(issue("id", "id.invalid", "Turn id must start with tavola:turn: and hold a UUID."));
  }
  if (!isValidCampaignDocumentId(input.campaignId)) {
    errors.push(issue("campaignId", "campaignId.invalid", "Campaign id is not valid."));
  }
  const kind =
    typeof input.kind === "string" && (TURN_KINDS as readonly string[]).includes(input.kind)
      ? (input.kind as TurnKind)
      : null;
  if (kind === null) {
    errors.push(issue("kind", "kind.invalid", "Turn kind is not valid."));
  }
  if (kind === "opening") {
    if (input.parentId !== null) {
      errors.push(issue("parentId", "parentId.root", "An opening parent id must be null."));
    }
  } else if (kind === "act" || kind === "correction" || kind === "roll" || kind === "back_off") {
    if (!isValidTurnId(input.parentId)) {
      errors.push(issue("parentId", "parentId.invalid", "A non-opening turn needs a parent turn id."));
    }
  } else if (input.parentId !== null && !isValidTurnId(input.parentId)) {
    errors.push(issue("parentId", "parentId.invalid", "Parent id must be null or a turn id."));
  }
  if (typeof input.requestId !== "string" || !SAFE_REQUEST_ID_PATTERN.test(input.requestId)) {
    errors.push(issue("requestId", "requestId.invalid", "Request id is not valid."));
  }
  if (typeof input.requestHash !== "string" || !SHA256_HEX_PATTERN.test(input.requestHash)) {
    errors.push(issue("requestHash", "requestHash.invalid", "Request hash is not valid."));
  }
  if (bounded && errors.length >= errorLimit) return { ok: false, errors: errors.slice(0, errorLimit) };
  const request = parseRequestTuple(input.request, errors, options);
  if (kind !== null && request !== null && request.kind !== kind) {
    errors.push(issue("request.kind", "request.kind", "Request kind must match the turn kind."));
  }
  if (bounded && errors.length >= errorLimit) return { ok: false, errors: errors.slice(0, errorLimit) };
  if (!isIntegerInRange(input.storyPoint, 1, 1_000_000_000)) {
    errors.push(issue("storyPoint", "storyPoint.invalid", "Story point must be positive."));
  } else if (kind === "opening" && input.storyPoint !== 1) {
    errors.push(issue("storyPoint", "storyPoint.invalid", "Opening story point must be 1."));
  } else if ((kind === "act" || kind === "roll" || kind === "back_off") && input.storyPoint < 2) {
    errors.push(issue("storyPoint", "storyPoint.invalid", "An act story point must be at least 2."));
  }
  const rules = typeof input.rulesVersion === "number" ? rulesForVersion(input.rulesVersion) : null;
  if (!rules || input.rulesVersion !== RULES_VERSION) {
    errors.push(issue("rulesVersion", "rulesVersion.invalid", `Rules version must be ${SAVE_VERSION}.`));
  }
  if (!isTimestamp(input.createdAt)) {
    errors.push(issue("createdAt", "timestamp.invalid", "Timestamp must be an ISO date string."));
  }

  if (bounded && errors.length >= errorLimit) return { ok: false, errors: errors.slice(0, errorLimit) };
  const response = checkResponse(input.response, errors, kind, options);
  if (bounded && errors.length >= errorLimit) return { ok: false, errors: errors.slice(0, errorLimit) };
  const records = input.records === null ? null : checkRecordsInfo(input.records, errors, options);
  if (bounded && errors.length >= errorLimit) return { ok: false, errors: errors.slice(0, errorLimit) };
  const checkDecision =
    input.checkDecision === null ? null : checkCheckDecisionInfo(input.checkDecision, errors, options);
  if (bounded && errors.length >= errorLimit) return { ok: false, errors: errors.slice(0, errorLimit) };
  const planCall =
    input.planCall === null || input.planCall === undefined
      ? null
      : checkPlanCallInfo(input.planCall, errors, options);
  if (input.planCall === undefined && errors.length < errorLimit) {
    errors.push(issue("planCall", "planCall.type", "Plan call must be an object or null."));
  }
  if (bounded && errors.length >= errorLimit) return { ok: false, errors: errors.slice(0, errorLimit) };
  const push =
    input.push === null || input.push === undefined ? null : checkPushInfo(input.push, errors, options);
  if (input.push === undefined && errors.length < errorLimit) {
    errors.push(issue("push", "push.type", "Push must be an object or null."));
  }
  if (bounded && errors.length >= errorLimit) return { ok: false, errors: errors.slice(0, errorLimit) };
  const direction = checkDirection(input.direction, errors, kind, options);
  if (bounded && errors.length >= errorLimit) return { ok: false, errors: errors.slice(0, errorLimit) };
  const chapterEnd = checkChapterEnd(input.chapterEnd, errors, kind, options);
  const chapterCard = checkChapterCard(input.chapterCard, errors, chapterEnd, options);
  const chapterReplanCopy = checkChapterReplanCopy(input.chapterReplanCopy, errors, options);
  if (bounded && errors.length >= errorLimit) return { ok: false, errors: errors.slice(0, errorLimit) };
  const timing = checkTiming(input.timing, errors, kind, options);
  if (bounded && errors.length >= errorLimit) return { ok: false, errors: errors.slice(0, errorLimit) };
  let snapshot: WorldSnapshot | null = null;
  const worldRemaining = bounded ? Math.max(0, errorLimit - errors.length) : Number.POSITIVE_INFINITY;
  if (worldRemaining > 0) {
    const snapshotValidation = validateWorldSnapshot(input.stateAfter, {
      enforceBudget: kind !== "correction",
      ...(bounded ? { errorLimit: worldRemaining } : {}),
    });
    if (!snapshotValidation.ok) {
      for (const entry of snapshotValidation.errors) {
        if (errors.length >= errorLimit) break;
        errors.push({ ...entry, path: entry.path ? `stateAfter.${entry.path}` : "stateAfter" });
      }
    } else {
      snapshot = snapshotValidation.value;
      if (snapshot.storyPoint !== input.storyPoint) {
        errors.push(
          issue("stateAfter.storyPoint", "stateAfter.storyPoint", "Snapshot story point must match."),
        );
      }
      if (snapshot.rulesVersion !== input.rulesVersion) {
        errors.push(
          issue("stateAfter.rulesVersion", "stateAfter.rulesVersion", "Snapshot rules version must match."),
        );
      }
      if (snapshot.plan.hook.trim().length === 0 || snapshot.plan.opening.trim().length === 0) {
        errors.push(
          issue("stateAfter.plan", "stateAfter.plan", "A stored Turn snapshot needs a started plan."),
        );
      }
      if (kind === "opening" && snapshot.plan.threads.length === 0) {
        errors.push(
          issue(
            "stateAfter.plan.threads",
            "stateAfter.plan",
            "An opening snapshot needs a live main thread.",
          ),
        );
      }
      if (chapterCard !== null && chapterEnd !== null) {
        const expectedStoryChapter = chapterEnd - snapshot.plan.storyStartChapter + 1;
        const expectedStoryEnd = expectedStoryChapter >= snapshot.plan.storyChapters;
        if (chapterCard.story !== snapshot.plan.story) {
          errors.push(
            issue(
              "chapterCard.story",
              "chapterCard.story_mismatch",
              "Chapter card story must match the snapshot story.",
            ),
          );
        }
        if (chapterCard.storyChapter !== expectedStoryChapter) {
          errors.push(
            issue(
              "chapterCard.storyChapter",
              "chapterCard.storyChapter_mismatch",
              "Chapter card story chapter must match the chapter end.",
            ),
          );
        }
        if (chapterCard.storyEnd !== expectedStoryEnd) {
          errors.push(
            issue(
              "chapterCard.storyEnd",
              "chapterCard.storyEnd_mismatch",
              "Chapter card story end must match the story counters.",
            ),
          );
        }
      }
      if (chapterReplanCopy !== null) {
        const copyPlan = { ...chapterReplanCopy.plan, actCount: snapshot.plan.actCount };
        const synthetic = {
          ...(input.stateAfter as Record<string, unknown>),
          plan: copyPlan,
        };
        const copyValidation = validateWorldSnapshot(synthetic, { enforceBudget: false, errorLimit: 1 });
        if (!copyValidation.ok) {
          errors.push(
            issue(
              "chapterReplanCopy.plan",
              "chapterReplanCopy.plan",
              "The copied chapter Replan plan is not valid.",
            ),
          );
        } else if (chapterReplanCopy.pressureCreate !== null) {
          const created = chapterReplanCopy.pressureCreate;
          const pressure = snapshot.pressures.find((entry) => entry.id === created.id);
          if (!pressure) {
            errors.push(
              issue(
                "chapterReplanCopy.pressureCreate",
                "chapterReplanCopy.pressureCreate",
                "The copied pressure must exist in the snapshot.",
              ),
            );
          }
        }
        if (chapterReplanCopy.mode === "story") {
          if (snapshot.plan.lastReplanAttemptStoryPoint !== null) {
            errors.push(
              issue(
                "stateAfter.plan.lastReplanAttemptStoryPoint",
                "backup.plan_failure",
                "A story copy clears the failure timestamp.",
              ),
            );
          }
          if (
            snapshot.plan.story !== chapterReplanCopy.plan.story ||
            snapshot.plan.storyStartChapter !== chapterReplanCopy.plan.storyStartChapter ||
            snapshot.plan.storyChapters !== chapterReplanCopy.plan.storyChapters ||
            snapshot.plan.mainVacant !== false ||
            chapterReplanCopy.plan.mainVacant !== false
          ) {
            errors.push(
              issue(
                "stateAfter.plan",
                "chapterReplanCopy.story",
                "A story copy must start the copied story.",
              ),
            );
          }
        }
      }
      const parentPressures = options.parentSnapshot?.pressures ?? null;
      if (parentPressures !== null) {
        const afterPressureIds = new Set(snapshot.pressures.map((entry) => entry.id));
        const removedPressures = parentPressures.filter((entry) => !afterPressureIds.has(entry.id));
        if (removedPressures.length > 0) {
          if (chapterReplanCopy?.mode !== "story") {
            errors.push(
              issue(
                "stateAfter.pressures",
                "pressure.removed",
                "Only a Story Plan copy can remove a pressure.",
              ),
            );
          } else if (removedPressures.some((entry) => entry.status !== "resolved")) {
            errors.push(
              issue(
                "stateAfter.pressures",
                "pressure.removed",
                "A Story Plan copy removes only resolved pressures.",
              ),
            );
          }
        }
      }
    }
  }
  if (bounded && errors.length >= errorLimit) return { ok: false, errors: errors.slice(0, errorLimit) };
  const operations = checkOps(input.operations, errors, snapshot, options);
  if (
    operations !== null &&
    kind !== null &&
    kind !== "opening" &&
    operations.pressures.some((entry) => entry.op === "create")
  ) {
    const chapterChapterReplanAllowed = kind === "act" && chapterReplanCopy !== null;
    if (!chapterChapterReplanAllowed) {
      errors.push(
        issue(
          "operations.pressures",
          "pressure.opening_only",
          "Pressure creation is allowed only in the opening Turn or a chapter Replan Turn.",
        ),
      );
    }
  }
  if (bounded && errors.length >= errorLimit) return { ok: false, errors: errors.slice(0, errorLimit) };
  const move = checkTurnMove(
    input.move,
    errors,
    kind,
    isIntegerInRange(input.storyPoint, 1, 1_000_000_000) ? input.storyPoint : null,
    snapshot,
    options,
  );
  if (bounded && errors.length >= errorLimit) return { ok: false, errors: errors.slice(0, errorLimit) };
  const notices: Notice[] = [];
  if (!Array.isArray(input.notices)) {
    if (errors.length < errorLimit) {
      errors.push(issue("notices", "notices.type", "Notices must be an array."));
    }
  } else {
    const tooMany = input.notices.length > NOTICE_LIMITS.countMax;
    if (tooMany && errors.length < errorLimit) {
      errors.push(issue("notices", "notices.too_long", "The notice list is too long."));
    }
    const scanLength = bounded && tooMany ? 0 : input.notices.length;
    for (let index = 0; index < scanLength && errors.length < errorLimit; index += 1) {
      const entry = input.notices[index];
      if (!isNotice(entry)) {
        errors.push(issue(`notices[${index}]`, "notice.invalid", "A notice is not valid."));
      } else {
        notices.push({ code: entry.code, path: entry.path, message: entry.message });
      }
    }
  }
  if (bounded && errors.length >= errorLimit) return { ok: false, errors: errors.slice(0, errorLimit) };
  let model: TurnModelInfo | null = null;
  if (kind === "correction") {
    if (input.model !== null) {
      if (errors.length < errorLimit) {
        errors.push(issue("model", "model.invalid", "A correction turn must have a null model block."));
      }
    }
  } else {
    model = parseModelInfo(input.model, "model", errors, options);
  }
  if (bounded && errors.length >= errorLimit) return { ok: false, errors: errors.slice(0, errorLimit) };

  let roll: TurnRoll | null = null;
  let backOff: TurnBackOff | null = null;
  const instantActOffer =
    kind === "act" && response?.check !== undefined && isInstantOffer(response.check) ? response.check : null;
  if (kind === "roll" || instantActOffer !== null) {
    if (kind === "roll") {
      if (input.backOff !== undefined && input.backOff !== null) {
        if (errors.length < errorLimit) {
          errors.push(issue("backOff", "backOff.invalid", "A roll turn cannot carry back off data."));
        }
      }
    } else if (input.backOff !== undefined && input.backOff !== null) {
      if (errors.length < errorLimit) {
        errors.push(issue("backOff", "backOff.invalid", "This turn kind cannot carry back off data."));
      }
    }
    if (!isPlainObject(input.roll)) {
      if (errors.length < errorLimit) {
        errors.push(
          issue(
            "roll",
            "roll.type",
            kind === "roll" ? "A roll turn needs a roll object." : "An instant check offer needs a roll.",
          ),
        );
      }
    } else {
      const rollErrors: ValidationIssue[] = [];
      addRecordUnknownKeys(rollErrors, errors, input.roll, ROLL_KEYS, "roll", errorLimit);
      const rollCheckId = input.roll.checkId;
      if (typeof rollCheckId !== "string" || !CHECK_ID_PATTERN.test(rollCheckId)) {
        rollErrors.push(issue("roll.checkId", "roll.checkId.invalid", "Roll check id is not valid."));
      } else if (request && request.kind === "roll" && rollCheckId !== request.checkId) {
        rollErrors.push(
          issue("roll.checkId", "roll.checkId.mismatch", "Roll check id must match the request."),
        );
      } else if (
        instantActOffer !== null &&
        snapshot !== null &&
        isIntegerInRange(input.storyPoint, 1, 1_000_000_000) &&
        rollCheckId !== checkIdFor(input.storyPoint, snapshot.rngKey)
      ) {
        rollErrors.push(
          issue(
            "roll.checkId",
            "roll.checkId.mismatch",
            "Instant act roll check id must derive from the turn key.",
          ),
        );
      }
      const dice: number[] = [];
      let diceValid = true;
      if (!Array.isArray(input.roll.dice)) {
        rollErrors.push(issue("roll.dice", "roll.dice.invalid", "Roll dice must be an array."));
        diceValid = false;
      } else {
        const maxSides = response?.check?.sides ?? PROBE_LIMITS.checkSidesMax;
        const tooManyDice = bounded && input.roll.dice.length > PROBE_LIMITS.checkCountMax;
        if (tooManyDice) {
          rollErrors.push(issue("roll.dice", "roll.dice.invalid", "A roll cannot hold that many dice."));
          diceValid = false;
        }
        const scanDice = tooManyDice ? 0 : input.roll.dice.length;
        for (let index = 0; index < scanDice; index += 1) {
          const value = input.roll.dice[index];
          if (!isIntegerInRange(value, 1, maxSides)) {
            rollErrors.push(issue(`roll.dice[${index}]`, "roll.dice.invalid", "A rolled die is not valid."));
            diceValid = false;
          } else {
            dice.push(value);
          }
        }
        if (response?.check && input.roll.dice.length !== response.check.count) {
          rollErrors.push(issue("roll.dice", "roll.dice.count", "Roll dice must match the check count."));
          diceValid = false;
        }
      }
      const total = input.roll.total;
      if (!isIntegerInRange(total, 1, PROBE_LIMITS.checkCountMax * PROBE_LIMITS.checkSidesMax)) {
        rollErrors.push(issue("roll.total", "roll.total.invalid", "Roll total is not valid."));
      } else if (diceValid && total !== dice.reduce((acc, value) => acc + value, 0)) {
        rollErrors.push(issue("roll.total", "roll.total.sum", "Roll total must equal the dice sum."));
      }
      const band = input.roll.band;
      if (typeof band !== "string" || !CHECK_BANDS.includes(band as CheckBand)) {
        rollErrors.push(issue("roll.band", "roll.band.invalid", "Roll band is not valid."));
      } else if (
        response?.check &&
        typeof total === "number" &&
        band !== bandForTotal(response.check, total, diceValid ? dice : undefined)
      ) {
        rollErrors.push(issue("roll.band", "roll.band.mismatch", "Roll band must match the result."));
      }
      pushValidationIssues(errors, rollErrors, errorLimit);
      if (rollErrors.length === 0) {
        roll = {
          checkId: rollCheckId as string,
          dice,
          total: total as number,
          band: band as CheckBand,
        };
      }
    }
  } else if (kind === "back_off") {
    if (input.roll !== undefined && input.roll !== null) {
      if (errors.length < errorLimit) {
        errors.push(issue("roll", "roll.invalid", "A back off turn cannot carry roll data."));
      }
    }
    if (!isPlainObject(input.backOff)) {
      if (errors.length < errorLimit) {
        errors.push(issue("backOff", "backOff.type", "A back off turn needs a back off object."));
      }
    } else {
      const backOffErrors: ValidationIssue[] = [];
      addRecordUnknownKeys(backOffErrors, errors, input.backOff, BACK_OFF_KEYS, "backOff", errorLimit);
      const backOffCheckId = input.backOff.checkId;
      if (typeof backOffCheckId !== "string" || !CHECK_ID_PATTERN.test(backOffCheckId)) {
        backOffErrors.push(
          issue("backOff.checkId", "backOff.checkId.invalid", "Back off check id is not valid."),
        );
      } else if (request && request.kind === "back_off" && backOffCheckId !== request.checkId) {
        backOffErrors.push(
          issue("backOff.checkId", "backOff.checkId.mismatch", "Back off check id must match the request."),
        );
      }
      pushValidationIssues(errors, backOffErrors, errorLimit);
      if (backOffErrors.length === 0) backOff = { checkId: backOffCheckId as string };
    }
  } else {
    if (input.roll !== undefined && input.roll !== null) {
      errors.push(issue("roll", "roll.invalid", "This turn kind cannot carry roll data."));
    }
    if (input.backOff !== undefined && input.backOff !== null) {
      errors.push(issue("backOff", "backOff.invalid", "This turn kind cannot carry back off data."));
    }
  }

  if (direction !== null) {
    if (direction.kind === "new_story") {
      if (chapterReplanCopy === null || chapterReplanCopy.mode !== "story") {
        errors.push(
          issue(
            "direction",
            "direction.new_story",
            "A new story direction needs a story plan copy on the same Act.",
          ),
        );
      }
    }
    if (kind === "act" && response?.check !== undefined) {
      errors.push(issue("direction", "direction.check", "A check offer act carries no direction."));
    }
    if (move !== null) {
      errors.push(issue("direction", "direction.move", "A turn with a world move carries no direction."));
    }
    if (kind === "roll" && direction.kind !== "pressure_trigger") {
      errors.push(
        issue("direction.kind", "direction.kind", "A roll turn carries only a pressure trigger direction."),
      );
    }
    if (direction.kind === "world_resolves" && chapterCard !== null && chapterCard.choice !== null) {
      // A non-null choice on a world_resolves chapter card is accepted only with
      // the stored evidence of the player branch: main id in
      // operations.threads.closed, an immediate chapter end with null
      // pendingChapterEnd and closeHow, a non-blank bounded choice, no
      // world_resolves notice, and (with a parent) the matching parent main. The
      // choice carries the cut finaleHow, but finaleHow is not stored on the Turn
      // and the world close records the same closed id, so these checks are a
      // stored-mechanics trust boundary, not proof of an explicit close.
      const parent = options.parentSnapshot ?? null;
      const parentMainId =
        parent !== null && !parent.plan.mainVacant ? (parent.plan.threads[0]?.id ?? null) : null;
      const validPlayerChoice =
        kind === "act" &&
        chapterEnd !== null &&
        snapshot !== null &&
        snapshot.plan.mainVacant &&
        snapshot.plan.pendingChapterEnd === null &&
        snapshot.plan.closeHow === null &&
        operations !== null &&
        operations.threads.closed.includes(direction.threadId) &&
        chapterCard.choice.trim().length > 0 &&
        codePointsAtMost(chapterCard.choice, PROBE_LIMITS.closeHowMax) &&
        !notices.some((entry) => entry.code === NOTICE_CODES.worldResolves) &&
        (parent === null || parentMainId === direction.threadId);
      if (!validPlayerChoice) {
        errors.push(
          issue(
            "chapterCard.choice",
            "chapterCard.choice_world_resolves",
            "A world_resolves chapter choice requires an explicit main close with finaleHow.",
          ),
        );
      }
    }
  }
  if (push !== null) {
    if (kind !== "act" && kind !== "roll") {
      errors.push(issue("push", "push.kind", "Only an act or roll turn can carry a delivered push."));
    } else {
      if (kind === "act" && response?.check !== undefined) {
        errors.push(issue("push", "push.check", "An act with a check offer cannot carry a push."));
      }
      if (move !== null) {
        errors.push(issue("push", "push.move", "A turn with a world move cannot carry a push."));
      }
      if (direction === null || (direction.kind !== "push" && direction.kind !== "main_beat")) {
        errors.push(issue("push", "push.direction", "A delivered push needs a matching direction."));
      } else if (direction.threadId !== push.threadId) {
        errors.push(issue("push", "push.thread", "The pushed thread must match the direction."));
      }
      if (kind === "roll") {
        errors.push(issue("push", "push.kind", "A roll turn carries no delivered push."));
      }
    }
  }
  if (direction !== null && (direction.kind === "push" || direction.kind === "main_beat")) {
    if (push === null) {
      errors.push(issue("push", "push.required", "This direction needs a delivered push."));
    }
  }
  if (chapterReplanCopy !== null) {
    if (kind !== "act") {
      errors.push(
        issue("chapterReplanCopy", "chapterReplanCopy.kind", "Only an act copies a chapter Replan."),
      );
    }
    if (request !== null && request.regenerateTargetRequestId === null) {
      if (planCall === null || (planCall.trigger !== "chapter" && planCall.trigger !== "story")) {
        errors.push(
          issue(
            "chapterReplanCopy",
            "chapterReplanCopy.plan",
            "A chapter Replan copy needs a chapter or story plan call.",
          ),
        );
      } else if (planCall.trigger === "story") {
        const storyMode =
          planCall.status === "replanned" ? "story" : planCall.status === "failed" ? "failed" : null;
        if (storyMode === null || chapterReplanCopy.mode !== storyMode) {
          errors.push(
            issue(
              "chapterReplanCopy.mode",
              "chapterReplanCopy.story",
              "A story plan call needs its matching story copy.",
            ),
          );
        }
      } else if (chapterReplanCopy.mode === "story") {
        errors.push(
          issue(
            "chapterReplanCopy.mode",
            "chapterReplanCopy.story",
            "A story copy needs a successful story plan call.",
          ),
        );
      }
    } else if (chapterReplanCopy.mode === "story" && planCall !== null) {
      errors.push(
        issue(
          "chapterReplanCopy.mode",
          "chapterReplanCopy.story",
          "A story copy needs a successful story plan call.",
        ),
      );
    }
  }
  if (planCall !== null && (planCall.trigger === "chapter" || planCall.trigger === "story")) {
    if (chapterReplanCopy === null) {
      errors.push(
        issue(
          "chapterReplanCopy",
          "chapterReplanCopy.required",
          planCall.trigger === "story"
            ? "A story plan call needs its copy."
            : "A chapter plan call needs its copy.",
        ),
      );
    }
  }
  if (planCall !== null && planCall.trigger === "story") {
    const parent = options.parentSnapshot ?? null;
    if (parent !== null && !storyEnded(parent.plan)) {
      errors.push(
        issue(
          "planCall.trigger",
          "planCall.story_ended",
          "A story plan call needs an ended story in the parent plan.",
        ),
      );
    }
  }

  if (kind === "opening") {
    if (planCall === null) {
      errors.push(issue("planCall", "planCall.required", "An opening needs plan call info."));
    } else if (request !== null) {
      const regenerated = request.regenerateTargetRequestId !== null;
      if (!regenerated && planCall.status !== "created") {
        errors.push(issue("planCall.status", "planCall.status", "A fresh opening records a created plan."));
      }
      if (regenerated && planCall.status !== "copied") {
        errors.push(issue("planCall.status", "planCall.status", "A regenerated opening copies its plan."));
      }
    }
  } else if (kind === "act") {
    if (planCall !== null) {
      if (request !== null && request.regenerateTargetRequestId !== null) {
        errors.push(issue("planCall", "planCall.unexpected", "A regenerated act makes no new plan call."));
      } else if (planCall.status === "created" || planCall.status === "copied") {
        errors.push(issue("planCall.status", "planCall.status", "An act plan call is replanned or failed."));
      }
    }
  } else if (planCall !== null) {
    errors.push(issue("planCall", "planCall.unexpected", "This turn kind carries no plan call."));
  }

  if (kind === "correction" && operations) {
    if (operations.threads.advanced.length > 0 || operations.threads.closed.length > 0) {
      errors.push(
        issue("operations.threads", "operations.threads", "A correction carries no thread operations."),
      );
    }
  }
  if (kind === "correction") {
    if (input.records !== null) {
      errors.push(issue("records", "records.unexpected", "A correction carries no records result."));
    }
    if (input.checkDecision !== null) {
      errors.push(
        issue("checkDecision", "checkDecision.unexpected", "A correction carries no check decision."),
      );
    }
  } else {
    if (input.records === null) {
      errors.push(issue("records", "records.required", "A non-correction turn needs a records result."));
    }
    if (kind === "act") {
      if (input.checkDecision === null) {
        errors.push(issue("checkDecision", "checkDecision.required", "An act turn needs a check decision."));
      }
    } else if (input.checkDecision !== null) {
      errors.push(
        issue("checkDecision", "checkDecision.unexpected", "Only an act turn carries a check decision."),
      );
    }
  }

  if (response && snapshot) {
    const offer = response.check;
    if (kind === "opening" || kind === "correction" || kind === "back_off") {
      if (offer) {
        errors.push(issue("response.check", "check.unexpected", "This turn kind cannot carry a check."));
      }
    }
    if (kind === "act" && request && request.kind === "act") {
      if (offer && isInstantOffer(offer)) {
        if (roll === null) {
          errors.push(issue("roll", "roll.required", "An instant check offer needs a stored roll."));
        }
        if (snapshot.pendingCheck) {
          errors.push(
            issue(
              "stateAfter.pendingCheck",
              "pendingCheck.unexpected",
              "An instant offering act clears the pending check.",
            ),
          );
        }
      } else if (offer) {
        if (roll !== null) {
          errors.push(issue("roll", "roll.invalid", "A paused check offer carries no roll."));
        }
        if (!snapshot.pendingCheck) {
          errors.push(
            issue(
              "stateAfter.pendingCheck",
              "pendingCheck.missing",
              "An offering turn needs a pending check.",
            ),
          );
        } else if (canonicalJson(snapshot.pendingCheck.offer) !== canonicalJson(offer)) {
          errors.push(
            issue("response.check", "check.mismatch", "The stored check offer must match the response."),
          );
        }
        if (snapshot.pendingCheck !== null && response.suggestions.length > 0) {
          errors.push(
            issue(
              "response.suggestions",
              "suggestions.check_offer",
              "An act that offers a check cannot offer ideas.",
            ),
          );
        }
      } else if (snapshot.pendingCheck) {
        errors.push(
          issue(
            "stateAfter.pendingCheck",
            "pendingCheck.unexpected",
            "An act without an offered check cannot hold a pending check.",
          ),
        );
      }
      if (checkDecision) {
        const regenerated = request.regenerateTargetRequestId !== null;
        if (regenerated) {
          if (checkDecision.status !== "copied") {
            errors.push(
              issue(
                "checkDecision.status",
                "checkDecision.copied",
                "A regenerated act copies its check decision.",
              ),
            );
          }
        } else if (checkDecision.status === "copied") {
          errors.push(
            issue(
              "checkDecision.status",
              "checkDecision.copied",
              "Only a regenerated act copies a check decision.",
            ),
          );
        }
        if (checkDecision.status === "check") {
          if (!offer) {
            errors.push(
              issue(
                "checkDecision.status",
                "checkDecision.check_missing",
                "A check decision needs the offered check.",
              ),
            );
          } else if (!isInstantOffer(offer) && snapshot.pendingCheck === null) {
            errors.push(
              issue(
                "checkDecision.status",
                "checkDecision.check_missing",
                "A check decision needs the offered check.",
              ),
            );
          }
        }
        if (
          (checkDecision.status === "none" || checkDecision.status === "failed") &&
          (offer !== undefined || snapshot.pendingCheck !== null)
        ) {
          errors.push(
            issue(
              "checkDecision.status",
              "checkDecision.check_unexpected",
              "A check decision without a check cannot carry a check.",
            ),
          );
        }
      }
    }
    if (kind === "roll") {
      if (!offer) {
        errors.push(issue("response.check", "check.required", "A roll turn needs the resolved check."));
      } else if (isInstantOffer(offer)) {
        errors.push(
          issue("response.check", "check.instant_roll", "A roll turn resolves a paused base-tier check."),
        );
      }
      if (snapshot.pendingCheck) {
        errors.push(
          issue(
            "stateAfter.pendingCheck",
            "pendingCheck.unexpected",
            "A roll turn clears the pending check.",
          ),
        );
      }
    }
    if (kind === "opening" || kind === "back_off") {
      if (snapshot.pendingCheck) {
        errors.push(
          issue(
            "stateAfter.pendingCheck",
            "pendingCheck.unexpected",
            "This turn kind cannot hold a pending check.",
          ),
        );
      }
    }
  }

  if (
    errors.length > 0 ||
    !kind ||
    !request ||
    !response ||
    !snapshot ||
    !operations ||
    !timing ||
    (kind !== "correction" && !model) ||
    (kind !== "correction" && !records) ||
    (kind === "act" && !checkDecision) ||
    (kind === "roll" && !roll) ||
    (kind === "back_off" && !backOff)
  ) {
    return { ok: false, errors: errors.slice(0, errorLimit) };
  }
  const turn: TurnDocument = {
    schemaVersion: TURN_SCHEMA_VERSION,
    id: input.id as string,
    campaignId: input.campaignId as string,
    parentId: input.parentId as string | null,
    kind,
    requestId: input.requestId as string,
    requestHash: input.requestHash as string,
    request,
    storyPoint: input.storyPoint as number,
    rulesVersion: input.rulesVersion as number,
    response,
    roll,
    backOff,
    move,
    operations,
    notices,
    model,
    records: kind === "correction" ? null : records,
    checkDecision: kind === "act" ? checkDecision : null,
    planCall,
    push,
    direction,
    chapterEnd,
    chapterCard,
    chapterReplanCopy,
    timing,
    stateAfter: snapshot,
    createdAt: input.createdAt as string,
  };
  const length = canonicalJsonLength(turn);
  if (length === null) {
    return { ok: false, errors: [issue("", "turn.serialization", "The turn is not valid JSON.")] };
  }
  if (rules && length > rules.budgets.turnCharacters) {
    return {
      ok: false,
      errors: [issue("", "turn.too_large", "The turn exceeds the character budget.")],
    };
  }
  return { ok: true, value: turn };
}

// Raw classification: only the current schema is read as a Turn. Older and
// newer documents are reported by their schema version and never migrated.
export function readTurn(data: unknown, options: TurnValidationOptions = {}): TurnReadResult {
  if (!isPlainObject(data)) {
    return {
      ok: false,
      kind: "invalid",
      errors: [issue("", "turn.type", "Turn must be an object.")],
    };
  }
  if (typeof data.schemaVersion === "number" && Number.isInteger(data.schemaVersion)) {
    if (data.schemaVersion > TURN_SCHEMA_VERSION) {
      return { ok: false, kind: "newer", schemaVersion: data.schemaVersion };
    }
    if (data.schemaVersion < TURN_SCHEMA_VERSION) {
      return { ok: false, kind: "older", schemaVersion: data.schemaVersion };
    }
    const validation = validateTurnDocument(data, options);
    if (!validation.ok) return { ok: false, kind: "invalid", errors: validation.errors };
    return { ok: true, turn: validation.value };
  }
  return {
    ok: false,
    kind: "invalid",
    errors: [issue("schemaVersion", "schemaVersion.invalid", `Schema version must be ${SAVE_VERSION}.`)],
  };
}
