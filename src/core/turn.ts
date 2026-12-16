import { isPlainObject, isIntegerInRange, issue, unknownKeys, type ValidationIssue } from "./issues.ts";
import { isValidCampaignDocumentId, isValidTurnId } from "./ids.ts";
import {
  ACT_ACTION_KINDS,
  BEAT_KINDS,
  CHOICE_KINDS,
  FACT_KINDS,
  FACT_ID_PATTERN,
  LOCAL_REF_PATTERN,
  MOVE_ACK_OUTCOMES,
  MOVE_ID_PATTERN,
  NPC_ID_PATTERN,
  PRESSURE_ID_PATTERN,
  PRESSURE_STATUSES,
  PROBE_LIMITS,
  QUEST_ID_PATTERN,
  QUEST_KINDS,
  QUEST_STATUSES,
  RECORD_ID_PATTERN,
  SAFE_REQUEST_ID_PATTERN,
  SHA256_HEX_PATTERN,
  type ActActionKind,
  type BeatKind,
  type ChoiceKind,
  type FactKind,
  type MoveAckOutcome,
  type PressureStatus,
  type QuestKind,
  type QuestStatus,
} from "./limits.ts";
import { isNotice, NOTICE_LIMITS, type Notice } from "./notices.ts";
import { PLAYER_REF } from "./proof-scene.ts";
import type { ValidatedBeat, ValidatedChanges, ValidatedChoice } from "./response.ts";
import { validateWorldSnapshot, type WorldSnapshot } from "./world.ts";
import { canonicalJson, canonicalJsonLength } from "./canonical.ts";
import {
  CHECK_BANDS,
  CHECK_ID_PATTERN,
  bandForTotal,
  validateCheckOffer,
  type CheckBand,
  type CheckOffer,
} from "./check.ts";
import { rulesForVersion, RULES_VERSION } from "./rules.ts";
import { TURN_MOVE_OUTCOMES, type TurnMove, type TurnMoveOutcome } from "./moves.ts";
import { canonicalizeCorrectionEdits, type CorrectionEdit } from "./correction.ts";

export const TURN_SCHEMA_VERSION = 1 as const;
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
  action: { kind: ActActionKind; text: string };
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
  beats: ValidatedBeat[];
  recap: string;
  choices: ValidatedChoice[];
  check?: CheckOffer;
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

export interface TurnModelInfo {
  modelName: string;
  providerImplementation: string;
  usage: TurnModelUsage;
  latencyMs: number;
  finishReason: string | null;
  repairAttempted: boolean;
  repairSucceeded: boolean;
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
  stateAfter: WorldSnapshot;
  createdAt: string;
}

export type TurnValidationResult =
  { ok: true; value: TurnDocument } | { ok: false; errors: ValidationIssue[] };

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
const RESPONSE_KEYS = ["beats", "recap", "choices", "check"] as const;
const ROLL_KEYS = ["checkId", "dice", "total", "band"] as const;
const BACK_OFF_KEYS = ["checkId"] as const;
const TURN_MOVE_KEYS = ["id", "pressureId", "text", "delivery", "outcome", "ack"] as const;
const BEAT_KEYS = ["kind", "speaker", "text", "expression"] as const;
const CHOICE_KEYS = ["kind", "text"] as const;
const MODEL_KEYS = [
  "modelName",
  "providerImplementation",
  "usage",
  "latencyMs",
  "finishReason",
  "repairAttempted",
  "repairSucceeded",
] as const;
const USAGE_KEYS = ["promptTokens", "outputTokens", "reasoningTokens"] as const;
const OPERATIONS_KEYS = ["npcs", "quests", "facts", "pressures", "scene"] as const;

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
  if (value.length < min) {
    errors.push(issue(path, "too_short", "The value is too short."));
    return false;
  }
  if (value.length > max) {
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
): TurnResponse | null {
  if (!isPlainObject(input)) {
    errors.push(issue("response", "response.type", "Response must be an object."));
    return null;
  }
  errors.push(...unknownKeys(input, RESPONSE_KEYS, "response"));
  const beats: ValidatedBeat[] = [];
  const minBeats = kind === "correction" ? 0 : 1;
  if (!Array.isArray(input.beats)) {
    errors.push(issue("response.beats", "beats.type", "Beats must be an array."));
  } else {
    if (input.beats.length < minBeats || input.beats.length > PROBE_LIMITS.beatsMax) {
      errors.push(issue("response.beats", "beats.count", `A response needs ${minBeats} to 24 beats.`));
    }
    input.beats.forEach((raw, index) => {
      const path = `response.beats[${index}]`;
      if (!isPlainObject(raw)) {
        errors.push(issue(path, "beat.type", "A beat must be an object."));
        return;
      }
      const recordErrors: ValidationIssue[] = unknownKeys(raw, BEAT_KEYS, path);
      if (typeof raw.kind !== "string" || !BEAT_KINDS.includes(raw.kind as BeatKind)) {
        recordErrors.push(issue(`${path}.kind`, "beat.kind", "Beat kind is not valid."));
      }
      checkString(raw.text, `${path}.text`, PROBE_LIMITS.beatTextMax, recordErrors);
      checkOptionalString(raw.speaker, `${path}.speaker`, PROBE_LIMITS.speakerMax, recordErrors);
      checkOptionalString(raw.expression, `${path}.expression`, PROBE_LIMITS.expressionMax, recordErrors);
      if (recordErrors.length === 0) {
        beats.push({
          kind: raw.kind as BeatKind,
          text: raw.text as string,
          ...(raw.speaker !== undefined ? { speaker: raw.speaker as string } : {}),
          ...(raw.expression !== undefined ? { expression: raw.expression as string } : {}),
        });
      }
      errors.push(...recordErrors);
    });
  }
  if (typeof input.recap !== "string" || Array.from(input.recap).length > PROBE_LIMITS.recapMax) {
    errors.push(issue("response.recap", "recap.invalid", "Recap must be at most 300 code points."));
  }
  const choices: ValidatedChoice[] = [];
  if (!Array.isArray(input.choices)) {
    errors.push(issue("response.choices", "choices.type", "Choices must be an array."));
  } else {
    if (input.choices.length > PROBE_LIMITS.choicesMax) {
      errors.push(issue("response.choices", "choices.count", "A response can offer at most 4 choices."));
    }
    input.choices.forEach((raw, index) => {
      const path = `response.choices[${index}]`;
      if (!isPlainObject(raw)) {
        errors.push(issue(path, "choice.type", "A choice must be an object."));
        return;
      }
      const recordErrors: ValidationIssue[] = unknownKeys(raw, CHOICE_KEYS, path);
      if (typeof raw.kind !== "string" || !CHOICE_KINDS.includes(raw.kind as ChoiceKind)) {
        recordErrors.push(issue(`${path}.kind`, "choice.kind", "Choice kind is not valid."));
      }
      checkString(raw.text, `${path}.text`, PROBE_LIMITS.choiceTextMax, recordErrors);
      if (recordErrors.length === 0) choices.push({ kind: raw.kind as ChoiceKind, text: raw.text as string });
      errors.push(...recordErrors);
    });
  }
  let check: CheckOffer | undefined;
  if (input.check !== undefined && input.check !== null) {
    const offerResult = validateCheckOffer(input.check, {
      path: "response.check",
      allowLocalPressure: false,
    });
    if (!offerResult.ok || !offerResult.value) {
      errors.push(...offerResult.errors);
    } else {
      check = offerResult.value;
    }
  }
  if (errors.length > 0 && errors.some((entry) => entry.path.startsWith("response"))) return null;
  return { beats, recap: input.recap as string, choices, ...(check !== undefined ? { check } : {}) };
}

function checkOps(
  input: unknown,
  errors: ValidationIssue[],
  snapshot: WorldSnapshot | null,
): ValidatedChanges | null {
  if (!isPlainObject(input)) {
    errors.push(issue("operations", "operations.type", "Operations must be an object."));
    return null;
  }
  errors.push(...unknownKeys(input, OPERATIONS_KEYS, "operations"));
  const arrays: Record<"npcs" | "quests" | "facts" | "pressures", unknown[]> = {
    npcs: [],
    quests: [],
    facts: [],
    pressures: [],
  };
  for (const kind of ["npcs", "quests", "facts", "pressures"] as const) {
    if (!Array.isArray(input[kind])) {
      errors.push(issue(`operations.${kind}`, "operations.type", "Operations must be an array."));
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

  const npcs: ValidatedChanges["npcs"] = [];
  arrays.npcs.forEach((raw, index) => {
    const path = `operations.npcs[${index}]`;
    if (!isPlainObject(raw)) {
      errors.push(issue(path, "type", "Expected an operation object."));
      return;
    }
    const recordErrors: ValidationIssue[] = [];
    if (raw.op === "create") {
      recordErrors.push(
        ...unknownKeys(
          raw,
          ["op", "id", "name", "role", "summary", "appearance", "speech", "want", "nextAction", "status"],
          path,
        ),
      );
      if (typeof raw.id !== "string" || !NPC_ID_PATTERN.test(raw.id)) {
        recordErrors.push(issue(`${path}.id`, "id.invalid", "NPC id is not valid."));
      } else if (snapshot && !npcExists(raw.id)) {
        recordErrors.push(issue(`${path}.id`, "id.unknown", "NPC id is not in the snapshot."));
      }
      checkString(raw.name, `${path}.name`, PROBE_LIMITS.nameMax, recordErrors);
      checkOptionalString(raw.role, `${path}.role`, PROBE_LIMITS.roleMax, recordErrors);
      checkOptionalString(raw.summary, `${path}.summary`, PROBE_LIMITS.summaryMax, recordErrors);
      checkOptionalString(raw.appearance, `${path}.appearance`, PROBE_LIMITS.appearanceMax, recordErrors);
      checkOptionalString(raw.speech, `${path}.speech`, PROBE_LIMITS.speechMax, recordErrors);
      checkOptionalString(raw.want, `${path}.want`, PROBE_LIMITS.wantMax, recordErrors);
      checkOptionalString(raw.nextAction, `${path}.nextAction`, PROBE_LIMITS.nextActionMax, recordErrors);
      checkOptionalString(raw.status, `${path}.status`, PROBE_LIMITS.statusMax, recordErrors);
      if (recordErrors.length === 0) {
        npcs.push({
          op: "create",
          id: raw.id as string,
          name: raw.name as string,
          ...(raw.role !== undefined ? { role: raw.role as string } : {}),
          ...(raw.summary !== undefined ? { summary: raw.summary as string } : {}),
          ...(raw.appearance !== undefined ? { appearance: raw.appearance as string } : {}),
          ...(raw.speech !== undefined ? { speech: raw.speech as string } : {}),
          ...(raw.want !== undefined ? { want: raw.want as string } : {}),
          ...(raw.nextAction !== undefined ? { nextAction: raw.nextAction as string } : {}),
          ...(raw.status !== undefined ? { status: raw.status as string } : {}),
        });
      }
    } else if (raw.op === "update") {
      recordErrors.push(...unknownKeys(raw, ["op", "id", "changes"], path));
      if (typeof raw.id !== "string" || !NPC_ID_PATTERN.test(raw.id)) {
        recordErrors.push(issue(`${path}.id`, "id.invalid", "NPC id is not valid."));
      } else if (snapshot && !npcExists(raw.id)) {
        recordErrors.push(issue(`${path}.id`, "id.unknown", "NPC id is not in the snapshot."));
      }
      const changes = raw.changes;
      const built: Record<string, string> = {};
      if (!isPlainObject(changes)) {
        recordErrors.push(issue(`${path}.changes`, "changes.type", "Changes must be an object."));
      } else {
        const changeKeys = [
          "name",
          "role",
          "summary",
          "appearance",
          "speech",
          "want",
          "nextAction",
          "status",
        ];
        recordErrors.push(...unknownKeys(changes, changeKeys, `${path}.changes`));
        let fieldCount = 0;
        for (const key of changeKeys) {
          const value = changes[key];
          if (value === undefined) continue;
          const max =
            key === "name"
              ? PROBE_LIMITS.nameMax
              : key === "role"
                ? PROBE_LIMITS.roleMax
                : key === "summary"
                  ? PROBE_LIMITS.summaryMax
                  : key === "appearance"
                    ? PROBE_LIMITS.appearanceMax
                    : key === "speech"
                      ? PROBE_LIMITS.speechMax
                      : key === "want"
                        ? PROBE_LIMITS.wantMax
                        : key === "nextAction"
                          ? PROBE_LIMITS.nextActionMax
                          : PROBE_LIMITS.statusMax;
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
    errors.push(...recordErrors);
  });

  const pressures: ValidatedChanges["pressures"] = [];
  arrays.pressures.forEach((raw, index) => {
    const path = `operations.pressures[${index}]`;
    if (!isPlainObject(raw)) {
      errors.push(issue(path, "type", "Expected an operation object."));
      return;
    }
    const recordErrors: ValidationIssue[] = [];
    if (raw.op === "create") {
      recordErrors.push(
        ...unknownKeys(raw, ["op", "id", "name", "goal", "nextMove", "sign", "consequence", "actor"], path),
      );
      if (typeof raw.id !== "string" || !PRESSURE_ID_PATTERN.test(raw.id)) {
        recordErrors.push(issue(`${path}.id`, "id.invalid", "Pressure id is not valid."));
      } else if (snapshot && !pressureExists(raw.id)) {
        recordErrors.push(issue(`${path}.id`, "id.unknown", "Pressure id is not in the snapshot."));
      }
      checkString(raw.name, `${path}.name`, PROBE_LIMITS.nameMax, recordErrors);
      checkString(raw.goal, `${path}.goal`, PROBE_LIMITS.goalMax, recordErrors);
      checkString(raw.nextMove, `${path}.nextMove`, PROBE_LIMITS.nextMoveMax, recordErrors);
      checkString(raw.sign, `${path}.sign`, PROBE_LIMITS.signMax, recordErrors);
      checkString(raw.consequence, `${path}.consequence`, PROBE_LIMITS.consequenceMax, recordErrors);
      if (raw.actor !== undefined) {
        if (typeof raw.actor !== "string" || !NPC_ID_PATTERN.test(raw.actor)) {
          recordErrors.push(issue(`${path}.actor`, "ref.invalid", "Actor must be an NPC id."));
        } else if (snapshot && !npcExists(raw.actor)) {
          recordErrors.push(issue(`${path}.actor`, "id.unknown", "Actor is not in the snapshot."));
        }
      }
      if (recordErrors.length === 0) {
        pressures.push({
          op: "create",
          id: raw.id as string,
          name: raw.name as string,
          goal: raw.goal as string,
          nextMove: raw.nextMove as string,
          sign: raw.sign as string,
          consequence: raw.consequence as string,
          ...(raw.actor !== undefined ? { actor: raw.actor as string } : {}),
        });
      }
    } else if (raw.op === "update") {
      recordErrors.push(...unknownKeys(raw, ["op", "id", "changes"], path));
      if (typeof raw.id !== "string" || !PRESSURE_ID_PATTERN.test(raw.id)) {
        recordErrors.push(issue(`${path}.id`, "id.invalid", "Pressure id is not valid."));
      } else if (snapshot && !pressureExists(raw.id)) {
        recordErrors.push(issue(`${path}.id`, "id.unknown", "Pressure id is not in the snapshot."));
      }
      const changes = raw.changes;
      const built: Record<string, string> = {};
      if (!isPlainObject(changes)) {
        recordErrors.push(issue(`${path}.changes`, "changes.type", "Changes must be an object."));
      } else {
        const changeKeys = ["goal", "nextMove", "sign", "consequence", "status"];
        recordErrors.push(...unknownKeys(changes, changeKeys, `${path}.changes`));
        let fieldCount = 0;
        for (const key of ["goal", "nextMove", "sign", "consequence"] as const) {
          const value = changes[key];
          if (value === undefined) continue;
          const max =
            key === "goal"
              ? PROBE_LIMITS.goalMax
              : key === "nextMove"
                ? PROBE_LIMITS.nextMoveMax
                : key === "sign"
                  ? PROBE_LIMITS.signMax
                  : PROBE_LIMITS.consequenceMax;
          if (checkString(value, `${path}.changes.${key}`, max, recordErrors)) {
            built[key] = value;
            fieldCount += 1;
          }
        }
        if (changes.status !== undefined) {
          if (
            typeof changes.status !== "string" ||
            !PRESSURE_STATUSES.includes(changes.status as PressureStatus)
          ) {
            recordErrors.push(issue(`${path}.changes.status`, "enum", "Pressure status is not valid."));
          } else {
            built.status = changes.status;
            fieldCount += 1;
          }
        }
        if (fieldCount === 0)
          recordErrors.push(issue(`${path}.changes`, "empty", "An update needs a field."));
      }
      if (recordErrors.length === 0) {
        pressures.push({
          op: "update",
          id: raw.id as string,
          changes: built as Extract<ValidatedChanges["pressures"][number], { op: "update" }>["changes"],
        });
      }
    } else {
      recordErrors.push(issue(`${path}.op`, "enum", "Expected create or update."));
    }
    errors.push(...recordErrors);
  });

  const quests: ValidatedChanges["quests"] = [];
  arrays.quests.forEach((raw, index) => {
    const path = `operations.quests[${index}]`;
    if (!isPlainObject(raw)) {
      errors.push(issue(path, "type", "Expected an operation object."));
      return;
    }
    const recordErrors: ValidationIssue[] = [];
    if (raw.op === "create") {
      recordErrors.push(
        ...unknownKeys(
          raw,
          ["op", "id", "title", "kind", "objective", "stakes", "giver", "involved", "pressureId"],
          path,
        ),
      );
      if (typeof raw.id !== "string" || !QUEST_ID_PATTERN.test(raw.id)) {
        recordErrors.push(issue(`${path}.id`, "id.invalid", "Quest id is not valid."));
      } else if (snapshot && !questIds.has(raw.id)) {
        recordErrors.push(issue(`${path}.id`, "id.unknown", "Quest id is not in the snapshot."));
      }
      checkString(raw.title, `${path}.title`, PROBE_LIMITS.questTitleMax, recordErrors);
      if (typeof raw.kind !== "string" || !QUEST_KINDS.includes(raw.kind as QuestKind)) {
        recordErrors.push(issue(`${path}.kind`, "enum", "Quest kind is not valid."));
      }
      checkString(raw.objective, `${path}.objective`, PROBE_LIMITS.objectiveMax, recordErrors);
      checkOptionalString(raw.stakes, `${path}.stakes`, PROBE_LIMITS.stakesMax, recordErrors);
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
      if (recordErrors.length === 0) {
        quests.push({
          op: "create",
          id: raw.id as string,
          title: raw.title as string,
          kind: raw.kind as QuestKind,
          objective: raw.objective as string,
          ...(raw.stakes !== undefined ? { stakes: raw.stakes as string } : {}),
          ...(raw.giver !== undefined ? { giver: raw.giver as string } : {}),
          ...(raw.involved !== undefined ? { involved: raw.involved as string[] } : {}),
          ...(raw.pressureId !== undefined ? { pressureId: raw.pressureId as string } : {}),
        });
      }
    } else if (raw.op === "update") {
      recordErrors.push(...unknownKeys(raw, ["op", "id", "changes"], path));
      if (typeof raw.id !== "string" || !QUEST_ID_PATTERN.test(raw.id)) {
        recordErrors.push(issue(`${path}.id`, "id.invalid", "Quest id is not valid."));
      } else if (snapshot && !questIds.has(raw.id)) {
        recordErrors.push(issue(`${path}.id`, "id.unknown", "Quest id is not in the snapshot."));
      }
      const changes = raw.changes;
      const built: Record<string, string> = {};
      if (!isPlainObject(changes)) {
        recordErrors.push(issue(`${path}.changes`, "changes.type", "Changes must be an object."));
      } else {
        const changeKeys = ["title", "objective", "stakes", "status", "pressureId"];
        recordErrors.push(...unknownKeys(changes, changeKeys, `${path}.changes`));
        let fieldCount = 0;
        if (changes.title !== undefined) {
          if (checkString(changes.title, `${path}.changes.title`, PROBE_LIMITS.questTitleMax, recordErrors)) {
            built.title = changes.title;
            fieldCount += 1;
          }
        }
        if (changes.objective !== undefined) {
          if (
            checkString(
              changes.objective,
              `${path}.changes.objective`,
              PROBE_LIMITS.objectiveMax,
              recordErrors,
            )
          ) {
            built.objective = changes.objective;
            fieldCount += 1;
          }
        }
        if (changes.stakes !== undefined) {
          if (checkString(changes.stakes, `${path}.changes.stakes`, PROBE_LIMITS.stakesMax, recordErrors)) {
            built.stakes = changes.stakes;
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
        if (fieldCount === 0)
          recordErrors.push(issue(`${path}.changes`, "empty", "An update needs a field."));
      }
      if (recordErrors.length === 0) {
        quests.push({
          op: "update",
          id: raw.id as string,
          changes: built as Extract<ValidatedChanges["quests"][number], { op: "update" }>["changes"],
        });
      }
    } else {
      recordErrors.push(issue(`${path}.op`, "enum", "Expected create or update."));
    }
    errors.push(...recordErrors);
  });

  const facts: ValidatedChanges["facts"] = [];
  arrays.facts.forEach((raw, index) => {
    const path = `operations.facts[${index}]`;
    if (!isPlainObject(raw)) {
      errors.push(issue(path, "type", "Expected an operation object."));
      return;
    }
    if (raw.op === "close") {
      const recordErrors: ValidationIssue[] = unknownKeys(raw, ["op", "id"], path);
      if (typeof raw.id !== "string" || !FACT_ID_PATTERN.test(raw.id)) {
        recordErrors.push(issue(`${path}.id`, "id.invalid", "Fact id is not valid."));
      } else if (snapshot && !factIds.has(raw.id)) {
        recordErrors.push(issue(`${path}.id`, "id.unknown", "Fact id is not in the snapshot."));
      }
      if (recordErrors.length === 0) facts.push({ op: "close", id: raw.id as string });
      errors.push(...recordErrors);
      return;
    }
    const recordErrors: ValidationIssue[] = unknownKeys(raw, ["op", "id", "text", "kind", "about"], path);
    if (raw.op !== "add") recordErrors.push(issue(`${path}.op`, "enum", "Expected add or close."));
    if (typeof raw.id !== "string" || !FACT_ID_PATTERN.test(raw.id)) {
      recordErrors.push(issue(`${path}.id`, "id.invalid", "Fact id is not valid."));
    } else if (snapshot && !factIds.has(raw.id)) {
      recordErrors.push(issue(`${path}.id`, "id.unknown", "Fact id is not in the snapshot."));
    }
    checkString(raw.text, `${path}.text`, PROBE_LIMITS.factTextMax, recordErrors);
    if (raw.kind !== undefined) {
      if (typeof raw.kind !== "string" || !FACT_KINDS.includes(raw.kind as FactKind)) {
        recordErrors.push(issue(`${path}.kind`, "enum", "Fact kind is not valid."));
      }
    }
    if (raw.about !== undefined) {
      if (typeof raw.about !== "string" || (!RECORD_ID_PATTERN.test(raw.about) && raw.about !== PLAYER_REF)) {
        recordErrors.push(issue(`${path}.about`, "ref.invalid", "Fact about is not valid."));
      } else if (snapshot && !recordExists(raw.about)) {
        recordErrors.push(issue(`${path}.about`, "id.unknown", "Fact about target is not in the snapshot."));
      }
    }
    if (recordErrors.length === 0) {
      facts.push({
        op: "add",
        id: raw.id as string,
        text: raw.text as string,
        ...(raw.kind !== undefined ? { kind: raw.kind as FactKind } : {}),
        ...(raw.about !== undefined ? { about: raw.about as string } : {}),
      });
    }
    errors.push(...recordErrors);
  });

  let scene: ValidatedChanges["scene"];
  if (input.scene !== undefined) {
    if (!isPlainObject(input.scene)) {
      errors.push(issue("operations.scene", "scene.type", "Scene must be an object."));
    } else {
      const recordErrors: ValidationIssue[] = unknownKeys(
        input.scene,
        ["location", "present"],
        "operations.scene",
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
      if (recordErrors.length === 0) {
        scene = {
          location: input.scene.location as string,
          ...(present !== undefined ? { present } : {}),
        };
      }
      errors.push(...recordErrors);
    }
  }

  if (errors.length > 0) return null;
  return {
    npcs,
    quests,
    facts,
    pressures,
    ...(scene !== undefined ? { scene } : {}),
  };
}

function checkModel(input: unknown, errors: ValidationIssue[]): TurnModelInfo | null {
  if (!isPlainObject(input)) {
    errors.push(issue("model", "model.type", "Model info must be an object."));
    return null;
  }
  const recordErrors: ValidationIssue[] = unknownKeys(input, MODEL_KEYS, "model");
  checkString(input.modelName, "model.modelName", 200, recordErrors);
  checkString(input.providerImplementation, "model.providerImplementation", 200, recordErrors);
  let usage: TurnModelUsage = { promptTokens: null, outputTokens: null, reasoningTokens: null };
  if (!isPlainObject(input.usage)) {
    recordErrors.push(issue("model.usage", "model.usage.type", "Usage must be an object."));
  } else {
    recordErrors.push(...unknownKeys(input.usage, USAGE_KEYS, "model.usage"));
    for (const key of USAGE_KEYS) {
      const value = input.usage[key];
      if (value !== null && !isIntegerInRange(value, 0, 1_000_000_000)) {
        recordErrors.push(
          issue(
            `model.usage.${key}`,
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
    recordErrors.push(issue("model.latencyMs", "model.latencyMs", "Latency must be a non-negative number."));
  }
  if (input.finishReason !== null) {
    if (typeof input.finishReason !== "string" || input.finishReason.length > 60) {
      recordErrors.push(issue("model.finishReason", "model.finishReason", "Finish reason is not valid."));
    }
  }
  if (typeof input.repairAttempted !== "boolean") {
    recordErrors.push(
      issue("model.repairAttempted", "model.repairAttempted", "Repair attempted must be boolean."),
    );
  }
  if (typeof input.repairSucceeded !== "boolean") {
    recordErrors.push(
      issue("model.repairSucceeded", "model.repairSucceeded", "Repair succeeded must be boolean."),
    );
  }
  errors.push(...recordErrors);
  if (recordErrors.length > 0) return null;
  return {
    modelName: input.modelName as string,
    providerImplementation: input.providerImplementation as string,
    usage,
    latencyMs: input.latencyMs as number,
    finishReason: input.finishReason as string | null,
    repairAttempted: input.repairAttempted as boolean,
    repairSucceeded: input.repairSucceeded as boolean,
  };
}

function parseRequestTuple(raw: unknown, errors: ValidationIssue[]): TurnRequestTuple | null {
  if (!isPlainObject(raw)) {
    errors.push(issue("request", "request.type", "Request tuple must be an object."));
    return null;
  }
  const rawKind = raw.kind;
  if (rawKind === "opening") {
    const requestErrors = unknownKeys(raw, ACT_REQUEST_KEYS, "request");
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
    errors.push(...requestErrors);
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
    const requestErrors = unknownKeys(raw, RESOLVING_REQUEST_KEYS, "request");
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
    errors.push(...requestErrors);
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
    const requestErrors =
      rawKind === "act"
        ? unknownKeys(raw, ACT_REQUEST_KEYS, "request")
        : unknownKeys(raw, CORRECTION_REQUEST_KEYS, "request");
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
      let action: { kind: ActActionKind; text: string } | undefined;
      if (!isPlainObject(raw.action)) {
        requestErrors.push(issue("request.action", "request.action.type", "Action must be an object."));
      } else {
        const actionErrors = unknownKeys(raw.action, ["kind", "text"], "request.action");
        if (
          typeof raw.action.kind !== "string" ||
          !ACT_ACTION_KINDS.includes(raw.action.kind as ActActionKind)
        ) {
          actionErrors.push(issue("request.action.kind", "request.action.kind", "Action kind is not valid."));
        }
        checkString(raw.action.text, "request.action.text", PROBE_LIMITS.actionTextMax, actionErrors);
        requestErrors.push(...actionErrors);
        if (actionErrors.length === 0) {
          action = {
            kind: raw.action.kind as ActActionKind,
            text: raw.action.text as string,
          };
        }
      }
      errors.push(...requestErrors);
      if (requestErrors.length > 0 || !action) return null;
      return {
        kind: "act",
        parentRequestId: raw.parentRequestId as string,
        expectedHeadRequestId: raw.expectedHeadRequestId as string,
        regenerateTargetRequestId,
        action,
      };
    }
    const parsedEdits = canonicalizeCorrectionEdits(raw.edits);
    let edits: CorrectionEdit[] | null = null;
    if (!parsedEdits.ok) {
      for (const entry of parsedEdits.errors) {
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
    errors.push(...requestErrors);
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
): TurnMove | null {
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
    if (
      (kind === "act" || kind === "roll" || kind === "back_off") &&
      snapshot !== null &&
      snapshot.pendingMove !== null
    ) {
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
  const recordErrors = unknownKeys(input, TURN_MOVE_KEYS, "move");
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
    if (resolvedOutcome === "shown" || resolvedOutcome === "changed") {
      if (ack !== resolvedOutcome) {
        recordErrors.push(issue("move.ack", "move.ack", "A shown or changed move needs its matching ack."));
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
  errors.push(...recordErrors);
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

export function validateTurnDocument(input: unknown): TurnValidationResult {
  if (!isPlainObject(input)) {
    return { ok: false, errors: [issue("", "turn.type", "Turn must be an object.")] };
  }
  const errors: ValidationIssue[] = unknownKeys(input, TURN_KEYS, "");
  if (input.schemaVersion !== TURN_SCHEMA_VERSION) {
    errors.push(issue("schemaVersion", "schemaVersion.invalid", "Schema version must be 1."));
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
  const request = parseRequestTuple(input.request, errors);
  if (kind !== null && request !== null && request.kind !== kind) {
    errors.push(issue("request.kind", "request.kind", "Request kind must match the turn kind."));
  }
  if (!isIntegerInRange(input.storyPoint, 1, 1_000_000_000)) {
    errors.push(issue("storyPoint", "storyPoint.invalid", "Story point must be positive."));
  } else if (kind === "opening" && input.storyPoint !== 1) {
    errors.push(issue("storyPoint", "storyPoint.invalid", "Opening story point must be 1."));
  } else if ((kind === "act" || kind === "roll" || kind === "back_off") && input.storyPoint < 2) {
    errors.push(issue("storyPoint", "storyPoint.invalid", "An act story point must be at least 2."));
  }
  const rules = typeof input.rulesVersion === "number" ? rulesForVersion(input.rulesVersion) : null;
  if (!rules || input.rulesVersion !== RULES_VERSION) {
    errors.push(issue("rulesVersion", "rulesVersion.invalid", "Rules version must be 1."));
  }
  if (!isTimestamp(input.createdAt)) {
    errors.push(issue("createdAt", "timestamp.invalid", "Timestamp must be an ISO date string."));
  }

  const response = checkResponse(input.response, errors, kind);
  let snapshot: WorldSnapshot | null = null;
  const snapshotValidation = validateWorldSnapshot(input.stateAfter, {
    enforceBudget: kind !== "correction",
  });
  if (!snapshotValidation.ok) {
    for (const entry of snapshotValidation.errors) {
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
  }
  const operations = checkOps(input.operations, errors, snapshot);
  const move = checkTurnMove(
    input.move,
    errors,
    kind,
    isIntegerInRange(input.storyPoint, 1, 1_000_000_000) ? input.storyPoint : null,
    snapshot,
  );
  const notices: Notice[] = [];
  if (!Array.isArray(input.notices)) {
    errors.push(issue("notices", "notices.type", "Notices must be an array."));
  } else {
    if (input.notices.length > NOTICE_LIMITS.countMax) {
      errors.push(issue("notices", "notices.too_long", "The notice list is too long."));
    }
    input.notices.forEach((entry, index) => {
      if (!isNotice(entry)) {
        errors.push(issue(`notices[${index}]`, "notice.invalid", "A notice is not valid."));
      } else {
        notices.push({ code: entry.code, path: entry.path, message: entry.message });
      }
    });
  }
  let model: TurnModelInfo | null = null;
  if (kind === "correction") {
    if (input.model !== null) {
      errors.push(issue("model", "model.invalid", "A correction turn must have a null model block."));
    }
  } else {
    model = checkModel(input.model, errors);
  }

  let roll: TurnRoll | null = null;
  let backOff: TurnBackOff | null = null;
  if (kind === "roll") {
    if (input.backOff !== undefined && input.backOff !== null) {
      errors.push(issue("backOff", "backOff.invalid", "A roll turn cannot carry back off data."));
    }
    if (!isPlainObject(input.roll)) {
      errors.push(issue("roll", "roll.type", "A roll turn needs a roll object."));
    } else {
      const rollErrors = unknownKeys(input.roll, ROLL_KEYS, "roll");
      const rollCheckId = input.roll.checkId;
      if (typeof rollCheckId !== "string" || !CHECK_ID_PATTERN.test(rollCheckId)) {
        rollErrors.push(issue("roll.checkId", "roll.checkId.invalid", "Roll check id is not valid."));
      } else if (request && request.kind === "roll" && rollCheckId !== request.checkId) {
        rollErrors.push(
          issue("roll.checkId", "roll.checkId.mismatch", "Roll check id must match the request."),
        );
      }
      const dice: number[] = [];
      let diceValid = true;
      if (!Array.isArray(input.roll.dice)) {
        rollErrors.push(issue("roll.dice", "roll.dice.invalid", "Roll dice must be an array."));
        diceValid = false;
      } else {
        const maxSides = response?.check?.sides ?? PROBE_LIMITS.checkSidesMax;
        input.roll.dice.forEach((value, index) => {
          if (!isIntegerInRange(value, 1, maxSides)) {
            rollErrors.push(issue(`roll.dice[${index}]`, "roll.dice.invalid", "A rolled die is not valid."));
            diceValid = false;
          } else {
            dice.push(value);
          }
        });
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
        band !== bandForTotal(response.check, total)
      ) {
        rollErrors.push(issue("roll.band", "roll.band.mismatch", "Roll band must match the thresholds."));
      }
      errors.push(...rollErrors);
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
      errors.push(issue("roll", "roll.invalid", "A back off turn cannot carry roll data."));
    }
    if (!isPlainObject(input.backOff)) {
      errors.push(issue("backOff", "backOff.type", "A back off turn needs a back off object."));
    } else {
      const backOffErrors = unknownKeys(input.backOff, BACK_OFF_KEYS, "backOff");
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
      errors.push(...backOffErrors);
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

  if (response && snapshot) {
    const offer = response.check;
    if (kind === "opening" || kind === "correction" || kind === "back_off") {
      if (offer) {
        errors.push(issue("response.check", "check.unexpected", "This turn kind cannot carry a check."));
      }
    }
    if (kind === "act" && request && request.kind === "act") {
      if (request.action.kind === "try" && !offer) {
        errors.push(issue("response.check", "check.required", "A try turn needs a check."));
      }
      if (offer) {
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
      } else if (snapshot.pendingCheck) {
        errors.push(
          issue(
            "stateAfter.pendingCheck",
            "pendingCheck.unexpected",
            "An act without an offered check cannot hold a pending check.",
          ),
        );
      }
    }
    if (kind === "roll") {
      if (!offer) {
        errors.push(issue("response.check", "check.required", "A roll turn needs the resolved check."));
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
    (kind !== "correction" && !model) ||
    (kind === "roll" && !roll) ||
    (kind === "back_off" && !backOff)
  ) {
    return { ok: false, errors };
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
