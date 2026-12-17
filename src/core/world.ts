import {
  errorLimitOf,
  isBoundedValidation,
  isPlainObject,
  issue,
  isIntegerInRange,
  pushValidationIssues,
  unknownKeys,
  type ValidationIssue,
  type ValidationOptions,
} from "./issues.ts";
import {
  FACT_ID_PATTERN,
  FACT_KINDS,
  MOVE_ID_PATTERN,
  NPC_ID_PATTERN,
  PLAYER_REF,
  PRESSURE_ID_PATTERN,
  PROBE_LIMITS,
  QUEST_ID_PATTERN,
  QUEST_KINDS,
  QUEST_STATUSES,
  RNG_KEY_PATTERN,
  type FactKind,
  type QuestKind,
  type QuestStatus,
} from "./limits.ts";
import { tryCanonicalJson } from "./canonical.ts";
import {
  CHECK_ID_PATTERN,
  validatePendingCheck,
  type PendingCheck,
  type ValidatePendingCheckOptions,
} from "./check.ts";
import { rulesForVersion, RULES_VERSION } from "./rules.ts";

export const WORLD_SCHEMA_VERSION = 2 as const;

export const WORLD_PRESSURE_STATUSES = ["active", "dormant", "resolved", "triggered"] as const;
export type WorldPressureStatus = (typeof WORLD_PRESSURE_STATUSES)[number];

export const WORLD_FACT_STATUSES = ["active", "closed"] as const;
export type WorldFactStatus = (typeof WORLD_FACT_STATUSES)[number];

export interface WorldCounters {
  npc: number;
  quest: number;
  pressure: number;
  fact: number;
}

export interface WorldNpc {
  id: string;
  name: string;
  knownToPlayer: boolean;
  role?: string;
  summary?: string;
  appearance?: string;
  speech?: string;
  want?: string;
  nextAction?: string;
  status: string;
}

export interface WorldQuest {
  id: string;
  title: string;
  kind: QuestKind;
  status: QuestStatus;
  objective: string;
  stakes?: string;
  giverId?: string;
  involvedIds: string[];
  pressureId?: string;
}

export interface WorldPressure {
  id: string;
  name: string;
  goal: string;
  nextMove: string;
  sign: string;
  consequence: string;
  actorId?: string;
  status: WorldPressureStatus;
  clock: { segments: number; filled: number };
  cadence: number;
  lastMoveStoryPoint: number;
  nudgedStoryPoint: number | null;
}

export interface WorldFact {
  id: string;
  text: string;
  kind?: FactKind;
  aboutId?: string;
  status: WorldFactStatus;
}

export interface WorldScene {
  location: string;
  presentIds: string[];
}

export const CAUSE_LOG_CAUSES = ["check_miss", "move_shown", "move_offscreen"] as const;
export type WorldCauseLogCause = (typeof CAUSE_LOG_CAUSES)[number];

export interface WorldCauseLogEntry {
  storyPoint: number;
  pressureId: string;
  ref: string;
  cause: WorldCauseLogCause;
  filled: number;
  segments: number;
}

export const CARRIED_EVENT_KINDS = ["pressure_triggered", "move_offscreen"] as const;
export type WorldCarriedEventKind = (typeof CARRIED_EVENT_KINDS)[number];

export interface WorldPressureTriggeredEvent {
  kind: "pressure_triggered";
  pressureId: string;
  consequence: string;
  storyPoint: number;
  ref: string;
}

export interface WorldMoveOffscreenEvent {
  kind: "move_offscreen";
  pressureId: string;
  text: string;
  storyPoint: number;
  ref: string;
}

export type WorldCarriedEvent = WorldPressureTriggeredEvent | WorldMoveOffscreenEvent;

// A selected world move that stays pending until it is acknowledged or recorded
// offscreen. The id is stable and bounded by the pressure id and story point.
export interface PendingMove {
  id: string;
  pressureId: string;
  text: string;
  selectedStoryPoint: number;
  deliveries: 0 | 1;
}

export function clonePendingMove(move: PendingMove): PendingMove {
  return {
    id: move.id,
    pressureId: move.pressureId,
    text: move.text,
    selectedStoryPoint: move.selectedStoryPoint,
    deliveries: move.deliveries,
  };
}

export interface WorldSnapshot {
  schemaVersion: typeof WORLD_SCHEMA_VERSION;
  rulesVersion: number;
  storyPoint: number;
  rngKey: string;
  counters: WorldCounters;
  npcs: WorldNpc[];
  quests: WorldQuest[];
  pressures: WorldPressure[];
  facts: WorldFact[];
  scene: WorldScene;
  pendingCheck: PendingCheck | null;
  pendingMove: PendingMove | null;
  carriedEvents: WorldCarriedEvent[];
  causeLog: WorldCauseLogEntry[];
}

export type WorldValidationResult =
  { ok: true; value: WorldSnapshot } | { ok: false; errors: ValidationIssue[] };

export interface WorldValidationOptions extends ValidationOptions {
  // Trimming needs to inspect a structurally valid snapshot before the final
  // character budget check runs.
  enforceBudget?: boolean;
}

const SNAPSHOT_KEYS = [
  "schemaVersion",
  "rulesVersion",
  "storyPoint",
  "rngKey",
  "counters",
  "npcs",
  "quests",
  "pressures",
  "facts",
  "scene",
  "pendingCheck",
  "pendingMove",
  "carriedEvents",
  "causeLog",
] as const;

const COUNTER_KEYS = ["npc", "quest", "pressure", "fact"] as const;
const NPC_KEYS = [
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
] as const;
const QUEST_KEYS = [
  "id",
  "title",
  "kind",
  "status",
  "objective",
  "stakes",
  "giverId",
  "involvedIds",
  "pressureId",
] as const;
const PRESSURE_KEYS = [
  "id",
  "name",
  "goal",
  "nextMove",
  "sign",
  "consequence",
  "actorId",
  "status",
  "clock",
  "cadence",
  "lastMoveStoryPoint",
  "nudgedStoryPoint",
] as const;
const FACT_KEYS = ["id", "text", "kind", "aboutId", "status"] as const;
const SCENE_KEYS = ["location", "presentIds"] as const;
const PENDING_MOVE_KEYS = ["id", "pressureId", "text", "selectedStoryPoint", "deliveries"] as const;
const CAUSE_LOG_ENTRY_KEYS = ["storyPoint", "pressureId", "ref", "cause", "filled", "segments"] as const;
const TRIGGERED_EVENT_KEYS = ["kind", "pressureId", "consequence", "storyPoint", "ref"] as const;
const OFFSCREEN_EVENT_KEYS = ["kind", "pressureId", "text", "storyPoint", "ref"] as const;

function isCheckOrMoveRef(value: unknown): value is string {
  return typeof value === "string" && (CHECK_ID_PATTERN.test(value) || MOVE_ID_PATTERN.test(value));
}

function checkString(
  value: unknown,
  path: string,
  code: string,
  max: number,
  errors: ValidationIssue[],
  min = 1,
  allowEmpty = false,
): value is string {
  if (typeof value !== "string") {
    errors.push(issue(path, `${code}.type`, "Expected a string."));
    return false;
  }
  if (!allowEmpty && value.trim().length === 0) {
    errors.push(issue(path, `${code}.required`, "The value must not be empty."));
    return false;
  }
  if (value.length < min) {
    errors.push(issue(path, `${code}.too_short`, "The value is too short."));
    return false;
  }
  if (value.length > max) {
    errors.push(issue(path, `${code}.too_long`, "The value is too long."));
    return false;
  }
  return true;
}

function checkOptionalString(
  value: unknown,
  path: string,
  code: string,
  max: number,
  errors: ValidationIssue[],
) {
  if (value === undefined) return;
  checkString(value, path, code, max, errors, 1, false);
}

export function validateWorldSnapshot(
  input: unknown,
  options: WorldValidationOptions = {},
): WorldValidationResult {
  const errorLimit = errorLimitOf(options);
  if (errorLimit <= 0) return { ok: false, errors: [] };
  if (!isPlainObject(input)) {
    return { ok: false, errors: [issue("", "snapshot.type", "World snapshot must be an object.")] };
  }
  const bounded = isBoundedValidation(options);
  const errors: ValidationIssue[] = unknownKeys(input, SNAPSHOT_KEYS, "", errorLimit);
  const pushIssues = (entries: readonly ValidationIssue[]) => {
    pushValidationIssues(errors, entries, errorLimit);
  };
  const pushError = (entry: ValidationIssue) => {
    if (errors.length < errorLimit) errors.push(entry);
  };
  const recordBudget = (recordErrors: ValidationIssue[]) =>
    Math.max(0, errorLimit - errors.length - recordErrors.length);
  if (input.schemaVersion !== WORLD_SCHEMA_VERSION) {
    pushError(issue("schemaVersion", "schemaVersion.invalid", "Schema version must be 2."));
  }
  const rules = typeof input.rulesVersion === "number" ? rulesForVersion(input.rulesVersion) : null;
  if (!rules || input.rulesVersion !== RULES_VERSION) {
    pushError(issue("rulesVersion", "rulesVersion.invalid", "Rules version must be 2."));
    if (bounded) return { ok: false, errors: errors.slice(0, errorLimit) };
  }
  if (!isIntegerInRange(input.storyPoint, 1, 1_000_000_000)) {
    pushError(issue("storyPoint", "storyPoint.invalid", "Story point must be a positive integer."));
  }
  if (typeof input.rngKey !== "string" || !RNG_KEY_PATTERN.test(input.rngKey)) {
    pushError(issue("rngKey", "rngKey.invalid", "Rng key must be 32 lowercase hex characters."));
  }
  const counters: WorldCounters = { npc: 0, quest: 0, pressure: 0, fact: 0 };
  if (!isPlainObject(input.counters)) {
    pushError(issue("counters", "counters.type", "Counters must be an object."));
  } else {
    const remaining = Math.max(0, errorLimit - errors.length);
    if (remaining > 0) {
      pushIssues(unknownKeys(input.counters, COUNTER_KEYS, "counters", remaining));
    }
    for (const kind of COUNTER_KEYS) {
      const value = input.counters[kind];
      if (!isIntegerInRange(value, 0, 1_000_000)) {
        pushError(issue(`counters.${kind}`, "counters.invalid", "A counter must be a non-negative integer."));
      } else {
        counters[kind] = value;
      }
    }
  }
  if (bounded && errors.length >= errorLimit) return { ok: false, errors: errors.slice(0, errorLimit) };
  let pendingCheck: PendingCheck | null = null;
  if (input.pendingCheck !== null) {
    const remaining = Math.max(0, errorLimit - errors.length);
    if (remaining > 0) {
      const pendingOptions: ValidatePendingCheckOptions = {
        path: "pendingCheck",
        ...(bounded ? { errorLimit: remaining } : {}),
      };
      if (isIntegerInRange(input.storyPoint, 1, 1_000_000_000)) {
        pendingOptions.storyPoint = input.storyPoint;
      }
      if (typeof input.rngKey === "string" && RNG_KEY_PATTERN.test(input.rngKey)) {
        pendingOptions.rngKey = input.rngKey;
      }
      if (isIntegerInRange(input.rulesVersion, 1, 1_000_000)) {
        pendingOptions.rulesVersion = input.rulesVersion;
      }
      const validatedCheck = validatePendingCheck(input.pendingCheck, pendingOptions);
      if (!validatedCheck.ok) pushIssues(validatedCheck.errors);
      else pendingCheck = validatedCheck.value;
    }
  }
  if (bounded && errors.length >= errorLimit) return { ok: false, errors: errors.slice(0, errorLimit) };
  let pendingMove: PendingMove | null = null;
  if (input.pendingMove !== null) {
    if (!isPlainObject(input.pendingMove)) {
      pushError(issue("pendingMove", "pendingMove.invalid", "A pending move must be an object."));
    } else {
      const path = "pendingMove";
      const remaining = Math.max(0, errorLimit - errors.length);
      if (remaining > 0) {
        pushIssues(unknownKeys(input.pendingMove, PENDING_MOVE_KEYS, path, remaining));
      }
      const moveErrors: ValidationIssue[] = [];
      const pressureId = input.pendingMove.pressureId;
      const selectedStoryPoint = input.pendingMove.selectedStoryPoint;
      const id = input.pendingMove.id;
      if (typeof id !== "string" || !MOVE_ID_PATTERN.test(id)) {
        moveErrors.push(issue(`${path}.id`, "pendingMove.id", "Pending move id is not valid."));
      }
      if (typeof pressureId !== "string" || !PRESSURE_ID_PATTERN.test(pressureId)) {
        moveErrors.push(
          issue(`${path}.pressureId`, "pendingMove.pressureId", "Pending move pressure id is not valid."),
        );
      }
      if (!isIntegerInRange(selectedStoryPoint, 1, 1_000_000_000)) {
        moveErrors.push(
          issue(
            `${path}.selectedStoryPoint`,
            "pendingMove.selectedStoryPoint",
            "Pending move story point is not valid.",
          ),
        );
      } else if (
        isIntegerInRange(input.storyPoint, 1, 1_000_000_000) &&
        selectedStoryPoint > input.storyPoint
      ) {
        moveErrors.push(
          issue(
            `${path}.selectedStoryPoint`,
            "pendingMove.selectedStoryPoint",
            "Pending move story point is in the future.",
          ),
        );
      }
      if (
        typeof id === "string" &&
        typeof pressureId === "string" &&
        isIntegerInRange(selectedStoryPoint, 1, 1_000_000_000) &&
        id !== `move:${selectedStoryPoint}:${pressureId}`
      ) {
        moveErrors.push(
          issue(`${path}.id`, "pendingMove.id", "Pending move id must match its story point and pressure."),
        );
      }
      if (
        typeof input.pendingMove.text !== "string" ||
        input.pendingMove.text.trim().length === 0 ||
        input.pendingMove.text.length > PROBE_LIMITS.nextMoveMax
      ) {
        moveErrors.push(issue(`${path}.text`, "pendingMove.text", "Pending move text is not valid."));
      }
      if (
        !Number.isInteger(input.pendingMove.deliveries) ||
        ((input.pendingMove.deliveries as number) !== 0 && (input.pendingMove.deliveries as number) !== 1)
      ) {
        moveErrors.push(
          issue(`${path}.deliveries`, "pendingMove.deliveries", "Pending move deliveries must be 0 or 1."),
        );
      }
      if (moveErrors.length > 0) {
        pushIssues(moveErrors);
      } else {
        pendingMove = {
          id: id as string,
          pressureId: pressureId as string,
          text: input.pendingMove.text as string,
          selectedStoryPoint: selectedStoryPoint as number,
          deliveries: input.pendingMove.deliveries as 0 | 1,
        };
      }
    }
  }
  const npcs: WorldNpc[] = [];
  if (!Array.isArray(input.npcs)) {
    pushError(issue("npcs", "npcs.type", "Npcs must be an array."));
  } else {
    const overCap = input.npcs.length > (rules?.caps.npcs ?? Number.POSITIVE_INFINITY);
    if (overCap) {
      pushError(issue("npcs", "npcs.cap", "The snapshot has too many NPC records."));
    }
    const scanLength = bounded && overCap ? 0 : input.npcs.length;
    const seen = new Set<string>();
    for (let index = 0; index < scanLength && errors.length < errorLimit; index += 1) {
      const raw = input.npcs[index];
      const path = `npcs[${index}]`;
      if (!isPlainObject(raw)) {
        errors.push(issue(path, "npc.type", "An NPC record must be an object."));
        continue;
      }
      const recordErrors: ValidationIssue[] = unknownKeys(
        raw,
        NPC_KEYS,
        path,
        Math.max(0, errorLimit - errors.length),
      );
      if (typeof raw.id !== "string" || !NPC_ID_PATTERN.test(raw.id)) {
        recordErrors.push(issue(`${path}.id`, "npc.id.invalid", "NPC id must look like npc:1."));
      } else {
        if (seen.has(raw.id))
          recordErrors.push(issue(`${path}.id`, "record.duplicate", "Duplicate record id."));
        seen.add(raw.id);
        const numeric = Number(raw.id.slice(4));
        if (numeric < 1 || numeric > counters.npc) {
          recordErrors.push(issue(`${path}.id`, "npc.id.range", "NPC id is outside the counter range."));
        }
      }
      checkString(raw.name, `${path}.name`, "npc.name", PROBE_LIMITS.nameMax, recordErrors);
      if (typeof raw.knownToPlayer !== "boolean") {
        recordErrors.push(
          issue(`${path}.knownToPlayer`, "npc.knownToPlayer", "Known to player must be a boolean."),
        );
      }
      checkOptionalString(raw.role, `${path}.role`, "npc.role", PROBE_LIMITS.roleMax, recordErrors);
      checkOptionalString(
        raw.summary,
        `${path}.summary`,
        "npc.summary",
        PROBE_LIMITS.summaryMax,
        recordErrors,
      );
      checkOptionalString(
        raw.appearance,
        `${path}.appearance`,
        "npc.appearance",
        PROBE_LIMITS.appearanceMax,
        recordErrors,
      );
      checkOptionalString(raw.speech, `${path}.speech`, "npc.speech", PROBE_LIMITS.speechMax, recordErrors);
      checkOptionalString(raw.want, `${path}.want`, "npc.want", PROBE_LIMITS.wantMax, recordErrors);
      checkOptionalString(
        raw.nextAction,
        `${path}.nextAction`,
        "npc.nextAction",
        PROBE_LIMITS.nextActionMax,
        recordErrors,
      );
      checkString(raw.status, `${path}.status`, "npc.status", PROBE_LIMITS.statusMax, recordErrors);
      if (recordErrors.length === 0) {
        npcs.push({
          id: raw.id as string,
          name: raw.name as string,
          knownToPlayer: raw.knownToPlayer as boolean,
          ...(raw.role !== undefined ? { role: raw.role as string } : {}),
          ...(raw.summary !== undefined ? { summary: raw.summary as string } : {}),
          ...(raw.appearance !== undefined ? { appearance: raw.appearance as string } : {}),
          ...(raw.speech !== undefined ? { speech: raw.speech as string } : {}),
          ...(raw.want !== undefined ? { want: raw.want as string } : {}),
          ...(raw.nextAction !== undefined ? { nextAction: raw.nextAction as string } : {}),
          status: raw.status as string,
        });
      }
      pushIssues(recordErrors);
    }
    if (input.npcs.length > 0 && npcs.length !== input.npcs.length) {
      // Errors were already recorded per record.
    }
  }

  const quests: WorldQuest[] = [];
  let openQuestCount = 0;
  if (!Array.isArray(input.quests)) {
    pushError(issue("quests", "quests.type", "Quests must be an array."));
  } else {
    const seen = new Set<string>();
    for (let index = 0; index < input.quests.length && errors.length < errorLimit; index += 1) {
      const raw = input.quests[index];
      const path = `quests[${index}]`;
      if (!isPlainObject(raw)) {
        errors.push(issue(path, "quest.type", "A quest record must be an object."));
        continue;
      }
      const recordErrors: ValidationIssue[] = unknownKeys(
        raw,
        QUEST_KEYS,
        path,
        Math.max(0, errorLimit - errors.length),
      );
      if (typeof raw.id !== "string" || !QUEST_ID_PATTERN.test(raw.id)) {
        recordErrors.push(issue(`${path}.id`, "quest.id.invalid", "Quest id must look like quest:1."));
      } else {
        if (seen.has(raw.id))
          recordErrors.push(issue(`${path}.id`, "record.duplicate", "Duplicate record id."));
        seen.add(raw.id);
        const numeric = Number(raw.id.slice(6));
        if (numeric < 1 || numeric > counters.quest) {
          recordErrors.push(issue(`${path}.id`, "quest.id.range", "Quest id is outside the counter range."));
        }
      }
      checkString(raw.title, `${path}.title`, "quest.title", PROBE_LIMITS.questTitleMax, recordErrors);
      if (typeof raw.kind !== "string" || !QUEST_KINDS.includes(raw.kind as QuestKind)) {
        recordErrors.push(issue(`${path}.kind`, "quest.kind", "Quest kind is not valid."));
      }
      if (typeof raw.status !== "string" || !QUEST_STATUSES.includes(raw.status as QuestStatus)) {
        recordErrors.push(issue(`${path}.status`, "quest.status", "Quest status is not valid."));
      } else if (raw.status === "offered" || raw.status === "active") {
        openQuestCount += 1;
      }
      checkString(
        raw.objective,
        `${path}.objective`,
        "quest.objective",
        PROBE_LIMITS.objectiveMax,
        recordErrors,
      );
      checkOptionalString(raw.stakes, `${path}.stakes`, "quest.stakes", PROBE_LIMITS.stakesMax, recordErrors);
      if (raw.giverId !== undefined) {
        if (typeof raw.giverId !== "string" || !NPC_ID_PATTERN.test(raw.giverId)) {
          recordErrors.push(issue(`${path}.giverId`, "quest.giverId.invalid", "Giver must be an NPC id."));
        }
      }
      if (raw.involvedIds !== undefined) {
        if (!Array.isArray(raw.involvedIds)) {
          recordErrors.push(
            issue(`${path}.involvedIds`, "quest.involvedIds.type", "Involved ids must be an array."),
          );
        } else if (raw.involvedIds.length > PROBE_LIMITS.involvedMax) {
          recordErrors.push(
            issue(`${path}.involvedIds`, "quest.involvedIds.too_long", "A quest can involve at most 8 NPCs."),
          );
        } else {
          for (const [entryIndex, entry] of raw.involvedIds.entries()) {
            if (typeof entry !== "string" || !NPC_ID_PATTERN.test(entry)) {
              recordErrors.push(
                issue(
                  `${path}.involvedIds[${entryIndex}]`,
                  "quest.involvedIds.invalid",
                  "Involved ids must be NPC ids.",
                ),
              );
            }
          }
        }
      }
      if (raw.pressureId !== undefined) {
        if (typeof raw.pressureId !== "string" || !PRESSURE_ID_PATTERN.test(raw.pressureId)) {
          recordErrors.push(
            issue(`${path}.pressureId`, "quest.pressureId.invalid", "Pressure id must look like pressure:1."),
          );
        }
      }
      if (recordErrors.length === 0) {
        quests.push({
          id: raw.id as string,
          title: raw.title as string,
          kind: raw.kind as QuestKind,
          status: raw.status as QuestStatus,
          objective: raw.objective as string,
          ...(raw.stakes !== undefined ? { stakes: raw.stakes as string } : {}),
          ...(raw.giverId !== undefined ? { giverId: raw.giverId as string } : {}),
          involvedIds: Array.isArray(raw.involvedIds) ? (raw.involvedIds as string[]) : [],
          ...(raw.pressureId !== undefined ? { pressureId: raw.pressureId as string } : {}),
        });
      }
      pushIssues(recordErrors);
    }
    if (rules && openQuestCount > rules.caps.openQuests) {
      pushError(issue("quests", "quests.cap", "The snapshot has too many open quests."));
    }
  }

  const pressures: WorldPressure[] = [];
  let unresolvedPressureCount = 0;
  if (!Array.isArray(input.pressures)) {
    pushError(issue("pressures", "pressures.type", "Pressures must be an array."));
  } else {
    const seen = new Set<string>();
    for (let index = 0; index < input.pressures.length && errors.length < errorLimit; index += 1) {
      const raw = input.pressures[index];
      const path = `pressures[${index}]`;
      if (!isPlainObject(raw)) {
        errors.push(issue(path, "pressure.type", "A pressure record must be an object."));
        continue;
      }
      const recordErrors: ValidationIssue[] = unknownKeys(
        raw,
        PRESSURE_KEYS,
        path,
        Math.max(0, errorLimit - errors.length),
      );
      if (typeof raw.id !== "string" || !PRESSURE_ID_PATTERN.test(raw.id)) {
        recordErrors.push(
          issue(`${path}.id`, "pressure.id.invalid", "Pressure id must look like pressure:1."),
        );
      } else {
        if (seen.has(raw.id))
          recordErrors.push(issue(`${path}.id`, "record.duplicate", "Duplicate record id."));
        seen.add(raw.id);
        const numeric = Number(raw.id.slice(9));
        if (numeric < 1 || numeric > counters.pressure) {
          recordErrors.push(
            issue(`${path}.id`, "pressure.id.range", "Pressure id is outside the counter range."),
          );
        }
      }
      checkString(raw.name, `${path}.name`, "pressure.name", PROBE_LIMITS.nameMax, recordErrors);
      checkString(raw.goal, `${path}.goal`, "pressure.goal", PROBE_LIMITS.goalMax, recordErrors);
      checkString(
        raw.nextMove,
        `${path}.nextMove`,
        "pressure.nextMove",
        PROBE_LIMITS.nextMoveMax,
        recordErrors,
      );
      checkString(raw.sign, `${path}.sign`, "pressure.sign", PROBE_LIMITS.signMax, recordErrors);
      checkString(
        raw.consequence,
        `${path}.consequence`,
        "pressure.consequence",
        PROBE_LIMITS.consequenceMax,
        recordErrors,
      );
      if (raw.actorId !== undefined) {
        if (typeof raw.actorId !== "string" || !NPC_ID_PATTERN.test(raw.actorId)) {
          recordErrors.push(issue(`${path}.actorId`, "pressure.actorId.invalid", "Actor must be an NPC id."));
        }
      }
      if (
        typeof raw.status !== "string" ||
        !WORLD_PRESSURE_STATUSES.includes(raw.status as WorldPressureStatus)
      ) {
        recordErrors.push(issue(`${path}.status`, "pressure.status", "Pressure status is not valid."));
      } else if (raw.status === "active" || raw.status === "dormant") {
        unresolvedPressureCount += 1;
      }
      if (!isPlainObject(raw.clock)) {
        recordErrors.push(issue(`${path}.clock`, "pressure.clock.type", "Clock must be an object."));
      } else {
        const remaining = recordBudget(recordErrors);
        if (remaining > 0) {
          pushValidationIssues(
            recordErrors,
            unknownKeys(raw.clock, ["segments", "filled"], `${path}.clock`, remaining),
            recordErrors.length + remaining,
          );
        }
        const expectedSegments = rules?.clockSegments ?? 4;
        if (raw.clock.segments !== expectedSegments) {
          recordErrors.push(
            issue(
              `${path}.clock.segments`,
              "pressure.clock.segments",
              "Clock segments must match the rules version.",
            ),
          );
        }
        if (
          !Number.isInteger(raw.clock.filled) ||
          (raw.clock.filled as number) < 0 ||
          (raw.clock.filled as number) > (raw.clock.segments as number)
        ) {
          recordErrors.push(
            issue(
              `${path}.clock.filled`,
              "pressure.clock.filled",
              "Clock filled must be between 0 and segments.",
            ),
          );
        }
      }
      if (!isIntegerInRange(raw.cadence, 1, 100)) {
        recordErrors.push(
          issue(`${path}.cadence`, "pressure.cadence", "Cadence must be a positive integer."),
        );
      }
      const snapStoryPoint = isIntegerInRange(input.storyPoint, 1, 1_000_000_000) ? input.storyPoint : null;
      if (!isIntegerInRange(raw.lastMoveStoryPoint, 1, 1_000_000_000)) {
        recordErrors.push(
          issue(
            `${path}.lastMoveStoryPoint`,
            "pressure.lastMoveStoryPoint",
            "Last move story point must be a positive integer.",
          ),
        );
      } else if (snapStoryPoint !== null && raw.lastMoveStoryPoint > snapStoryPoint) {
        recordErrors.push(
          issue(
            `${path}.lastMoveStoryPoint`,
            "pressure.lastMoveStoryPoint",
            "Last move story point is in the future.",
          ),
        );
      }
      if (raw.nudgedStoryPoint !== null) {
        if (!isIntegerInRange(raw.nudgedStoryPoint, 1, 1_000_000_000)) {
          recordErrors.push(
            issue(
              `${path}.nudgedStoryPoint`,
              "pressure.nudgedStoryPoint",
              "Nudged story point must be null or a positive integer.",
            ),
          );
        } else if (snapStoryPoint !== null && raw.nudgedStoryPoint > snapStoryPoint) {
          recordErrors.push(
            issue(
              `${path}.nudgedStoryPoint`,
              "pressure.nudgedStoryPoint",
              "Nudged story point is in the future.",
            ),
          );
        }
      }
      if (
        typeof raw.status === "string" &&
        WORLD_PRESSURE_STATUSES.includes(raw.status as WorldPressureStatus) &&
        isPlainObject(raw.clock) &&
        Number.isInteger(raw.clock.filled) &&
        Number.isInteger(raw.clock.segments)
      ) {
        const filled = raw.clock.filled as number;
        const segments = raw.clock.segments as number;
        if (raw.status === "triggered" && filled !== segments) {
          recordErrors.push(
            issue(
              `${path}.clock.filled`,
              "pressure.clock.status",
              "A triggered pressure clock must be full.",
            ),
          );
        }
        if ((raw.status === "active" || raw.status === "dormant") && filled >= segments) {
          recordErrors.push(
            issue(
              `${path}.clock.filled`,
              "pressure.clock.status",
              "An active or dormant pressure clock cannot be full.",
            ),
          );
        }
      }
      if (recordErrors.length === 0) {
        const clock = raw.clock as { segments: number; filled: number };
        pressures.push({
          id: raw.id as string,
          name: raw.name as string,
          goal: raw.goal as string,
          nextMove: raw.nextMove as string,
          sign: raw.sign as string,
          consequence: raw.consequence as string,
          ...(raw.actorId !== undefined ? { actorId: raw.actorId as string } : {}),
          status: raw.status as WorldPressureStatus,
          clock: { segments: clock.segments, filled: clock.filled },
          cadence: raw.cadence as number,
          lastMoveStoryPoint: raw.lastMoveStoryPoint as number,
          nudgedStoryPoint: raw.nudgedStoryPoint as number | null,
        });
      }
      pushIssues(recordErrors);
    }
    if (rules && unresolvedPressureCount > rules.caps.pressures) {
      pushError(issue("pressures", "pressures.cap", "The snapshot has too many unresolved pressures."));
    }
    if (pressures.length > 0 && pressures.length !== input.pressures.length) {
      // Errors were already recorded per record.
    }
  }

  const facts: WorldFact[] = [];
  let activeFactCount = 0;
  if (!Array.isArray(input.facts)) {
    pushError(issue("facts", "facts.type", "Facts must be an array."));
  } else {
    const seen = new Set<string>();
    for (let index = 0; index < input.facts.length && errors.length < errorLimit; index += 1) {
      const raw = input.facts[index];
      const path = `facts[${index}]`;
      if (!isPlainObject(raw)) {
        errors.push(issue(path, "fact.type", "A fact record must be an object."));
        continue;
      }
      const recordErrors: ValidationIssue[] = unknownKeys(
        raw,
        FACT_KEYS,
        path,
        Math.max(0, errorLimit - errors.length),
      );
      if (typeof raw.id !== "string" || !FACT_ID_PATTERN.test(raw.id)) {
        recordErrors.push(issue(`${path}.id`, "fact.id.invalid", "Fact id must look like fact:1."));
      } else {
        if (seen.has(raw.id))
          recordErrors.push(issue(`${path}.id`, "record.duplicate", "Duplicate record id."));
        seen.add(raw.id);
        const numeric = Number(raw.id.slice(5));
        if (numeric < 1 || numeric > counters.fact) {
          recordErrors.push(issue(`${path}.id`, "fact.id.range", "Fact id is outside the counter range."));
        }
      }
      checkString(raw.text, `${path}.text`, "fact.text", PROBE_LIMITS.factTextMax, recordErrors);
      if (raw.kind !== undefined) {
        if (typeof raw.kind !== "string" || !FACT_KINDS.includes(raw.kind as FactKind)) {
          recordErrors.push(issue(`${path}.kind`, "fact.kind", "Fact kind is not valid."));
        }
      }
      if (raw.aboutId !== undefined) {
        if (
          typeof raw.aboutId !== "string" ||
          (raw.aboutId !== PLAYER_REF &&
            !/^(?:npc|quest|pressure|fact):(?:0|[1-9]\d{0,5})$/u.test(raw.aboutId))
        ) {
          recordErrors.push(
            issue(`${path}.aboutId`, "fact.aboutId.invalid", "Fact about must be a record id or player."),
          );
        }
      }
      if (typeof raw.status !== "string" || !WORLD_FACT_STATUSES.includes(raw.status as WorldFactStatus)) {
        recordErrors.push(issue(`${path}.status`, "fact.status", "Fact status is not valid."));
      } else if (raw.status === "active") {
        activeFactCount += 1;
      }
      if (recordErrors.length === 0) {
        facts.push({
          id: raw.id as string,
          text: raw.text as string,
          ...(raw.kind !== undefined ? { kind: raw.kind as FactKind } : {}),
          ...(raw.aboutId !== undefined ? { aboutId: raw.aboutId as string } : {}),
          status: raw.status as WorldFactStatus,
        });
      }
      pushIssues(recordErrors);
    }
    if (rules && activeFactCount > rules.caps.activeFacts) {
      pushError(issue("facts", "facts.cap", "The snapshot has too many active facts."));
    }
    if (facts.length > 0 && facts.length !== input.facts.length) {
      // Errors were already recorded per record.
    }
  }

  if (bounded && errors.length >= errorLimit) return { ok: false, errors: errors.slice(0, errorLimit) };
  let scene: WorldScene = { location: "", presentIds: [] };
  if (!isPlainObject(input.scene)) {
    pushError(issue("scene", "scene.type", "Scene must be an object."));
  } else {
    const remaining = Math.max(0, errorLimit - errors.length);
    if (remaining > 0) {
      pushIssues(unknownKeys(input.scene, SCENE_KEYS, "scene", remaining));
    }
    checkString(
      input.scene.location,
      "scene.location",
      "scene.location",
      PROBE_LIMITS.sceneLocationMax,
      errors,
    );
    if (!Array.isArray(input.scene.presentIds)) {
      pushError(issue("scene.presentIds", "scene.presentIds.type", "Present ids must be an array."));
    } else {
      const tooManyPresent = input.scene.presentIds.length > PROBE_LIMITS.scenePresentMax;
      if (tooManyPresent) {
        pushError(
          issue("scene.presentIds", "scene.presentIds.too_long", "A scene can list at most 12 NPCs."),
        );
      }
      if (!bounded || !tooManyPresent) {
        for (let index = 0; index < input.scene.presentIds.length && errors.length < errorLimit; index += 1) {
          const entry = input.scene.presentIds[index];
          if (typeof entry !== "string" || (entry !== PLAYER_REF && !NPC_ID_PATTERN.test(entry))) {
            errors.push(
              issue(
                `scene.presentIds[${index}]`,
                "scene.presentIds.invalid",
                "Present ids must be NPC ids or player.",
              ),
            );
          }
        }
      }
    }
    if (
      typeof input.scene.location === "string" &&
      Array.isArray(input.scene.presentIds) &&
      (!bounded || input.scene.presentIds.length <= PROBE_LIMITS.scenePresentMax)
    ) {
      scene = {
        location: input.scene.location,
        presentIds: input.scene.presentIds.filter((entry): entry is string => typeof entry === "string"),
      };
    }
  }

  const carriedEvents: WorldCarriedEvent[] = [];
  if (!Array.isArray(input.carriedEvents)) {
    pushError(issue("carriedEvents", "carriedEvents.type", "Carried events must be an array."));
  } else {
    const overCap = Boolean(rules && input.carriedEvents.length > rules.caps.carriedEvents);
    if (overCap) {
      pushError(issue("carriedEvents", "carriedEvents.cap", "The snapshot has too many carried events."));
    }
    const scanLength = bounded && overCap ? 0 : input.carriedEvents.length;
    for (let index = 0; index < scanLength && errors.length < errorLimit; index += 1) {
      const entry = input.carriedEvents[index];
      const path = `carriedEvents[${index}]`;
      if (!isPlainObject(entry)) {
        errors.push(issue(path, "carriedEvents.invalid", "A carried event must be an object."));
        continue;
      }
      const entryErrors: ValidationIssue[] = [];
      const kind = entry.kind;
      const allowedKeys =
        kind === "pressure_triggered"
          ? TRIGGERED_EVENT_KEYS
          : kind === "move_offscreen"
            ? OFFSCREEN_EVENT_KEYS
            : null;
      if (allowedKeys === null) {
        entryErrors.push(issue(`${path}.kind`, "carriedEvents.invalid", "Carried event kind is not valid."));
      } else {
        const remaining = Math.max(0, errorLimit - errors.length - entryErrors.length);
        if (remaining > 0) {
          for (const extra of unknownKeys(entry, allowedKeys, path, remaining)) {
            entryErrors.push(
              issue(extra.path, "carriedEvents.invalid", "This carried event field is not accepted."),
            );
          }
        }
      }
      if (typeof entry.pressureId !== "string" || !PRESSURE_ID_PATTERN.test(entry.pressureId)) {
        entryErrors.push(
          issue(`${path}.pressureId`, "carriedEvents.invalid", "Carried event pressure id is not valid."),
        );
      }
      if (kind === "move_offscreen") {
        if (
          typeof entry.text !== "string" ||
          entry.text.trim().length === 0 ||
          entry.text.length > PROBE_LIMITS.nextMoveMax
        ) {
          entryErrors.push(
            issue(`${path}.text`, "carriedEvents.invalid", "Carried event move text is not valid."),
          );
        }
        if (typeof entry.ref !== "string" || !MOVE_ID_PATTERN.test(entry.ref)) {
          entryErrors.push(
            issue(`${path}.ref`, "carriedEvents.invalid", "A move event ref must be a move id."),
          );
        }
      } else if (kind === "pressure_triggered") {
        if (
          typeof entry.consequence !== "string" ||
          entry.consequence.trim().length === 0 ||
          entry.consequence.length > PROBE_LIMITS.consequenceMax
        ) {
          entryErrors.push(
            issue(`${path}.consequence`, "carriedEvents.invalid", "Carried event consequence is not valid."),
          );
        }
        if (!isCheckOrMoveRef(entry.ref)) {
          entryErrors.push(issue(`${path}.ref`, "carriedEvents.invalid", "Carried event ref is not valid."));
        }
      }
      if (!isIntegerInRange(entry.storyPoint, 1, 1_000_000_000)) {
        entryErrors.push(
          issue(`${path}.storyPoint`, "carriedEvents.invalid", "Carried event story point is not valid."),
        );
      } else if (
        isIntegerInRange(input.storyPoint, 1, 1_000_000_000) &&
        entry.storyPoint > input.storyPoint
      ) {
        entryErrors.push(
          issue(`${path}.storyPoint`, "carriedEvents.invalid", "Carried event story point is in the future."),
        );
      }
      if (entryErrors.length > 0) {
        pushIssues(entryErrors);
      } else if (kind === "pressure_triggered") {
        carriedEvents.push({
          kind: "pressure_triggered",
          pressureId: entry.pressureId as string,
          consequence: entry.consequence as string,
          storyPoint: entry.storyPoint as number,
          ref: entry.ref as string,
        });
      } else {
        carriedEvents.push({
          kind: "move_offscreen",
          pressureId: entry.pressureId as string,
          text: entry.text as string,
          storyPoint: entry.storyPoint as number,
          ref: entry.ref as string,
        });
      }
    }
  }
  const causeLog: WorldCauseLogEntry[] = [];
  if (!Array.isArray(input.causeLog)) {
    pushError(issue("causeLog", "causeLog.type", "Cause log must be an array."));
  } else {
    const overCap = Boolean(rules && input.causeLog.length > rules.caps.causeLog);
    if (overCap) {
      pushError(issue("causeLog", "causeLog.cap", "The snapshot cause log is too long."));
    }
    const scanLength = bounded && overCap ? 0 : input.causeLog.length;
    const expectedSegments = rules?.clockSegments ?? 4;
    for (let index = 0; index < scanLength && errors.length < errorLimit; index += 1) {
      const entry = input.causeLog[index];
      const path = `causeLog[${index}]`;
      if (!isPlainObject(entry)) {
        errors.push(issue(path, "causeLog.invalid", "A cause entry must be an object."));
        continue;
      }
      const entryErrors: ValidationIssue[] = [];
      const remaining = Math.max(0, errorLimit - errors.length - entryErrors.length);
      if (remaining > 0) {
        for (const extra of unknownKeys(entry, CAUSE_LOG_ENTRY_KEYS, path, remaining)) {
          entryErrors.push(issue(extra.path, "causeLog.invalid", "This cause entry field is not accepted."));
        }
      }
      if (!isIntegerInRange(entry.storyPoint, 1, 1_000_000_000)) {
        entryErrors.push(issue(`${path}.storyPoint`, "causeLog.invalid", "Cause story point is not valid."));
      } else if (
        isIntegerInRange(input.storyPoint, 1, 1_000_000_000) &&
        entry.storyPoint > input.storyPoint
      ) {
        entryErrors.push(
          issue(`${path}.storyPoint`, "causeLog.invalid", "Cause story point is in the future."),
        );
      }
      if (typeof entry.pressureId !== "string" || !PRESSURE_ID_PATTERN.test(entry.pressureId)) {
        entryErrors.push(issue(`${path}.pressureId`, "causeLog.invalid", "Cause pressure id is not valid."));
      }
      if (typeof entry.ref !== "string" || !isCheckOrMoveRef(entry.ref)) {
        entryErrors.push(issue(`${path}.ref`, "causeLog.invalid", "Cause ref is not valid."));
      }
      if (typeof entry.cause !== "string" || !(CAUSE_LOG_CAUSES as readonly string[]).includes(entry.cause)) {
        entryErrors.push(issue(`${path}.cause`, "causeLog.invalid", "Cause kind is not valid."));
      } else if (
        entry.cause === "check_miss" &&
        (typeof entry.ref !== "string" || !CHECK_ID_PATTERN.test(entry.ref))
      ) {
        entryErrors.push(issue(`${path}.ref`, "causeLog.invalid", "A check miss cause needs a check ref."));
      } else if (
        entry.cause !== "check_miss" &&
        (typeof entry.ref !== "string" || !MOVE_ID_PATTERN.test(entry.ref))
      ) {
        entryErrors.push(issue(`${path}.ref`, "causeLog.invalid", "A move cause needs a move ref."));
      }
      if (entry.segments !== expectedSegments) {
        entryErrors.push(issue(`${path}.segments`, "causeLog.invalid", "Cause segments are not valid."));
      }
      if (
        !isIntegerInRange(
          entry.filled,
          0,
          Number.isInteger(entry.segments) ? (entry.segments as number) : expectedSegments,
        )
      ) {
        entryErrors.push(issue(`${path}.filled`, "causeLog.invalid", "Cause filled count is not valid."));
      }
      if (entryErrors.length > 0) {
        pushIssues(entryErrors);
      } else {
        causeLog.push({
          storyPoint: entry.storyPoint as number,
          pressureId: entry.pressureId as string,
          ref: entry.ref as string,
          cause: entry.cause as WorldCauseLogCause,
          filled: entry.filled as number,
          segments: entry.segments as number,
        });
      }
    }
  }

  if (errors.length > 0) return { ok: false, errors: errors.slice(0, errorLimit) };

  const snapshot: WorldSnapshot = {
    schemaVersion: WORLD_SCHEMA_VERSION,
    rulesVersion: input.rulesVersion as number,
    storyPoint: input.storyPoint as number,
    rngKey: input.rngKey as string,
    counters,
    npcs,
    quests,
    pressures,
    facts,
    scene,
    pendingCheck,
    pendingMove,
    carriedEvents,
    causeLog,
  };

  const npcIds = new Set(npcs.map((entry) => entry.id));
  const questIds = new Set(quests.map((entry) => entry.id));
  const pressureIds = new Set(pressures.map((entry) => entry.id));
  const factIds = new Set(facts.map((entry) => entry.id));
  for (const quest of quests) {
    if (errors.length >= errorLimit) break;
    if (quest.giverId !== undefined && !npcIds.has(quest.giverId)) {
      errors.push(issue(`quests.${quest.id}.giverId`, "quest.giverId.unknown", "Giver does not exist."));
    }
    for (const entry of quest.involvedIds) {
      if (errors.length >= errorLimit) break;
      if (!npcIds.has(entry)) {
        errors.push(
          issue(
            `quests.${quest.id}.involvedIds`,
            "quest.involvedIds.unknown",
            "Involved NPC does not exist.",
          ),
        );
      }
    }
    if (errors.length >= errorLimit) break;
    if (quest.pressureId !== undefined && !pressureIds.has(quest.pressureId)) {
      errors.push(
        issue(`quests.${quest.id}.pressureId`, "quest.pressureId.unknown", "Pressure does not exist."),
      );
    }
  }
  for (const pressure of pressures) {
    if (errors.length >= errorLimit) break;
    if (pressure.actorId !== undefined && !npcIds.has(pressure.actorId)) {
      errors.push(
        issue(`pressures.${pressure.id}.actorId`, "pressure.actorId.unknown", "Actor does not exist."),
      );
    }
  }
  for (const fact of facts) {
    if (errors.length >= errorLimit) break;
    if (fact.aboutId === undefined || fact.aboutId === PLAYER_REF) continue;
    if (
      !npcIds.has(fact.aboutId) &&
      !questIds.has(fact.aboutId) &&
      !pressureIds.has(fact.aboutId) &&
      !factIds.has(fact.aboutId)
    ) {
      errors.push(
        issue(`facts.${fact.id}.aboutId`, "fact.aboutId.unknown", "Fact about target does not exist."),
      );
    }
  }
  for (const entry of scene.presentIds) {
    if (errors.length >= errorLimit) break;
    if (entry !== PLAYER_REF && !npcIds.has(entry)) {
      errors.push(issue("scene.presentIds", "scene.presentIds.unknown", "A present NPC does not exist."));
    }
  }
  if (pendingCheck && pendingCheck.offer.pressureId !== undefined) {
    const linked = pressures.find((entry) => entry.id === pendingCheck.offer.pressureId);
    if (!linked || (linked.status !== "active" && linked.status !== "dormant")) {
      errors.push(
        issue(
          "pendingCheck.offer.pressureId",
          "pendingCheck.pressureId",
          "A pending check link must point to an active or dormant pressure.",
        ),
      );
    }
  }
  if (pendingMove) {
    const linked = pressures.find((entry) => entry.id === pendingMove.pressureId);
    if (!linked || linked.status !== "active") {
      errors.push(
        issue(
          "pendingMove.pressureId",
          "pendingMove.pressure",
          "A pending move must point to an active pressure.",
        ),
      );
    }
  }
  for (const entry of carriedEvents) {
    if (errors.length >= errorLimit) break;
    if (!pressureIds.has(entry.pressureId)) {
      errors.push(
        issue(
          `carriedEvents.${entry.ref}`,
          "carriedEvents.invalid",
          "A carried event pressure does not exist.",
        ),
      );
    }
  }
  for (const entry of causeLog) {
    if (errors.length >= errorLimit) break;
    if (!pressureIds.has(entry.pressureId)) {
      errors.push(issue(`causeLog.${entry.ref}`, "causeLog.invalid", "A cause log pressure does not exist."));
    }
  }
  if (errors.length > 0) return { ok: false, errors: errors.slice(0, errorLimit) };

  const serialized = tryCanonicalJson(snapshot);
  if (!serialized.ok) {
    return { ok: false, errors: [issue("", "snapshot.serialization", "The snapshot is not valid JSON.")] };
  }
  if (
    options.enforceBudget !== false &&
    rules &&
    serialized.value.length > rules.budgets.snapshotCharacters
  ) {
    return {
      ok: false,
      errors: [issue("", "snapshot.too_large", "The snapshot exceeds the character budget.")],
    };
  }
  return { ok: true, value: snapshot };
}

export function createEmptyWorldSnapshot(input: {
  rngKey: string;
  storyPoint: number;
  rulesVersion?: number;
  location?: string;
}): WorldSnapshot {
  return {
    schemaVersion: WORLD_SCHEMA_VERSION,
    rulesVersion: input.rulesVersion ?? RULES_VERSION,
    storyPoint: input.storyPoint,
    rngKey: input.rngKey,
    counters: { npc: 0, quest: 0, pressure: 0, fact: 0 },
    npcs: [],
    quests: [],
    pressures: [],
    facts: [],
    scene: { location: input.location ?? "", presentIds: [] },
    pendingCheck: null,
    pendingMove: null,
    carriedEvents: [],
    causeLog: [],
  };
}
