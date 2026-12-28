import {
  errorLimitOf,
  isBoundedValidation,
  isPlainObject,
  issue,
  type ValidationIssue,
  type ValidationOptions,
} from "./issues.ts";
import {
  FACT_ID_PATTERN,
  FACT_KINDS,
  NPC_ID_PATTERN,
  NPC_TEXT_LIMITS,
  PRESSURE_ID_PATTERN,
  PRESSURE_STATUSES,
  PLAYER_REF,
  PROBE_LIMITS,
  PROTECTED_FIELDS,
  QUEST_ID_PATTERN,
  QUEST_TEXT_LIMITS,
  QUEST_STATUSES,
  playerQuestStatusLabel,
  type FactKind,
  type PressureStatus,
  type QuestStatus,
} from "./limits.ts";
import { codePointsAtMost } from "./canonical.ts";
import { clonePendingCheck } from "./check.ts";
import { pendingPressureIds } from "./reducer.ts";
import { isAllowedPressureTransition, isAllowedQuestTransition, isClosedQuestStatus } from "./transitions.ts";
import {
  TIME_DAY_MAX,
  TIME_DAY_MIN,
  TIME_PARTS,
  clonePendingMove,
  formatWorldTime,
  sameWorldTime,
  validateWorldSnapshot,
  type TimePart,
  type WorldNpc,
  type WorldSnapshot,
  type WorldTime,
} from "./world.ts";

// Player corrections use one typed edit per record:
//   { kind: "npc" | "quest" | "pressure" | "fact", id, changes: { field: value } }
//   { kind: "scene", changes: { location?, presentIds? } }
// Edits are validated as a whole. One invalid field rejects the correction.
// Valid edits are canonicalized by sorting edits (kind order, then id) and by
// sorting the field keys inside each changes object, so the request hash is
// stable for the same player intent.

export const CORRECTION_RECORD_KINDS = ["npc", "quest", "pressure", "fact", "scene"] as const;
export type CorrectionRecordKind = (typeof CORRECTION_RECORD_KINDS)[number];

export const CORRECTION_KIND_ORDER: readonly CorrectionRecordKind[] = [
  "npc",
  "quest",
  "pressure",
  "fact",
  "scene",
];

// Snapshot-level fields that a correction can never edit, in addition to the
// shared protected field names.
export const CORRECTION_PROTECTED_FIELDS: ReadonlySet<string> = new Set([
  ...PROTECTED_FIELDS,
  "counters",
  "pendingCheck",
  "pendingMove",
  "carriedEvents",
  "causeLog",
  "schemaVersion",
  "rulesVersion",
]);

export interface NpcCorrectionChanges {
  name?: string;
  knownToPlayer?: boolean;
  role?: string | null;
  summary?: string | null;
  appearance?: string | null;
  speech?: string | null;
  want?: string | null;
  nextAction?: string | null;
  status?: string;
  knows?: string[] | null;
}

export interface QuestCorrectionChanges {
  title?: string;
  objective?: string;
  stakes?: string | null;
  status?: QuestStatus;
  giver?: string | null;
  involved?: string[];
  pressureId?: string | null;
  due?: WorldTime | null;
}

export interface PressureCorrectionChanges {
  name?: string;
  sign?: string;
  goal?: string;
  consequence?: string;
  status?: PressureStatus;
}

export interface FactCorrectionChanges {
  text?: string;
  kind?: FactKind;
  status?: "closed";
  due?: WorldTime | null;
}

export interface SceneCorrectionChanges {
  location?: string;
  presentIds?: string[];
  day?: number;
  part?: TimePart;
}

export interface NpcCorrectionEdit {
  kind: "npc";
  id: string;
  changes: NpcCorrectionChanges;
}

export interface QuestCorrectionEdit {
  kind: "quest";
  id: string;
  changes: QuestCorrectionChanges;
}

export interface PressureCorrectionEdit {
  kind: "pressure";
  id: string;
  changes: PressureCorrectionChanges;
}

export interface FactCorrectionEdit {
  kind: "fact";
  id: string;
  changes: FactCorrectionChanges;
}

export interface SceneCorrectionEdit {
  kind: "scene";
  changes: SceneCorrectionChanges;
}

export type CorrectionEdit =
  NpcCorrectionEdit | QuestCorrectionEdit | PressureCorrectionEdit | FactCorrectionEdit | SceneCorrectionEdit;

export type CorrectionEditsResult =
  { ok: true; edits: CorrectionEdit[] } | { ok: false; errors: ValidationIssue[] };

export type CorrectionApplyResult =
  | {
      ok: true;
      snapshot: WorldSnapshot;
      edits: CorrectionEdit[];
      onlyClosesRecords: boolean;
    }
  | { ok: false; errors: ValidationIssue[] };

const NPC_FIELDS = [
  "appearance",
  "knownToPlayer",
  "name",
  "nextAction",
  "role",
  "speech",
  "status",
  "summary",
  "want",
  "knows",
] as const;
const QUEST_FIELDS = [
  "due",
  "giver",
  "involved",
  "objective",
  "pressureId",
  "stakes",
  "status",
  "title",
] as const;
const PRESSURE_FIELDS = ["consequence", "goal", "name", "sign", "status"] as const;
const FACT_FIELDS = ["due", "kind", "status", "text"] as const;
const SCENE_FIELDS = ["day", "location", "part", "presentIds"] as const;

const KIND_FIELDS: Record<CorrectionRecordKind, readonly string[]> = {
  npc: NPC_FIELDS,
  quest: QUEST_FIELDS,
  pressure: PRESSURE_FIELDS,
  fact: FACT_FIELDS,
  scene: SCENE_FIELDS,
};

function checkText(value: unknown, path: string, max: number, errors: ValidationIssue[]): string | undefined {
  if (typeof value !== "string") {
    errors.push(issue(path, "type", "Expected a string."));
    return undefined;
  }
  if (value.trim().length === 0) {
    errors.push(issue(path, "required", "The value must not be empty."));
    return undefined;
  }
  if (!codePointsAtMost(value, max)) {
    errors.push(issue(path, "too_long", "The value is too long."));
    return undefined;
  }
  return value;
}

function checkOptionalText(
  value: unknown,
  path: string,
  max: number,
  errors: ValidationIssue[],
): string | null | undefined {
  if (value === null) return null;
  return checkText(value, path, max, errors);
}

function checkEnum<T extends string>(
  value: unknown,
  path: string,
  allowed: readonly T[],
  errors: ValidationIssue[],
  message = "The value is not valid.",
): T | undefined {
  if (typeof value !== "string" || !allowed.includes(value as T)) {
    errors.push(issue(path, "enum", message));
    return undefined;
  }
  return value as T;
}

function checkIdPattern(
  value: unknown,
  path: string,
  pattern: RegExp,
  errors: ValidationIssue[],
): string | undefined {
  if (typeof value !== "string" || !pattern.test(value)) {
    errors.push(issue(path, "id.invalid", "The record id is not valid."));
    return undefined;
  }
  return value;
}

function checkCorrectionDue(
  value: unknown,
  path: string,
  errors: ValidationIssue[],
): WorldTime | null | undefined {
  if (value === null) return null;
  if (!isPlainObject(value)) {
    errors.push(issue(path, "due.invalid", "Due must be null or a day from 1 to 9999 and a valid part."));
    return undefined;
  }
  if (Object.keys(value).some((key) => key !== "day" && key !== "part")) {
    errors.push(issue(path, "due.invalid", "Due must be null or a day from 1 to 9999 and a valid part."));
    return undefined;
  }
  const day = value.day;
  const part = value.part;
  if (
    typeof day !== "number" ||
    !Number.isInteger(day) ||
    day < TIME_DAY_MIN ||
    day > TIME_DAY_MAX ||
    typeof part !== "string" ||
    !(TIME_PARTS as readonly string[]).includes(part)
  ) {
    errors.push(issue(path, "due.invalid", "Due must be null or a day from 1 to 9999 and a valid part."));
    return undefined;
  }
  return { day, part: part as TimePart };
}

function validateFields(
  kind: CorrectionRecordKind,
  rawChanges: Record<string, unknown>,
  path: string,
  snapshot: WorldSnapshot | null,
  recordId: string | undefined,
  errors: ValidationIssue[],
  options: ValidationOptions = {},
): Record<string, unknown> | undefined {
  const errorLimit = errorLimitOf(options);
  const bounded = isBoundedValidation(options);
  const allowedFields = KIND_FIELDS[kind];
  let fieldCount = 0;
  for (const key in rawChanges) {
    if (!Object.prototype.hasOwnProperty.call(rawChanges, key)) continue;
    if (bounded && errors.length >= errorLimit) break;
    if (allowedFields.includes(key)) continue;
    const fieldPath = `${path}.changes.${key}`;
    if (CORRECTION_PROTECTED_FIELDS.has(key)) {
      errors.push(issue(fieldPath, "protected_field", "This field cannot be edited."));
    } else {
      errors.push(issue(fieldPath, "unknown_field", "This field is not allowed for this record."));
    }
  }
  const built: Record<string, unknown> = {};
  const recordPath = `${path}.changes`;
  const targetRecord = recordId;
  const npc = snapshot && targetRecord ? snapshot.npcs.find((entry) => entry.id === targetRecord) : null;
  const quest = snapshot && targetRecord ? snapshot.quests.find((entry) => entry.id === targetRecord) : null;
  const pressure =
    snapshot && targetRecord ? snapshot.pressures.find((entry) => entry.id === targetRecord) : null;
  const fact = snapshot && targetRecord ? snapshot.facts.find((entry) => entry.id === targetRecord) : null;
  const pendingPressures = snapshot ? pendingPressureIds(snapshot) : new Set<string>();

  if (kind === "npc") {
    if ("name" in rawChanges) {
      fieldCount += 1;
      const value = checkText(rawChanges.name, `${recordPath}.name`, NPC_TEXT_LIMITS.name, errors);
      if (value !== undefined) built.name = value;
    }
    if ("knownToPlayer" in rawChanges) {
      fieldCount += 1;
      if (typeof rawChanges.knownToPlayer !== "boolean") {
        errors.push(
          issue(`${recordPath}.knownToPlayer`, "npc.knownToPlayer", "Known to player must be a boolean."),
        );
      } else {
        built.knownToPlayer = rawChanges.knownToPlayer;
      }
    }
    const profileKeys = ["role", "summary", "appearance", "speech", "want", "nextAction"] as const;
    for (const key of profileKeys) {
      if (!(key in rawChanges)) continue;
      fieldCount += 1;
      const value = checkOptionalText(rawChanges[key], `${recordPath}.${key}`, NPC_TEXT_LIMITS[key], errors);
      if (value !== undefined) built[key] = value;
    }
    if ("status" in rawChanges) {
      fieldCount += 1;
      const value = checkText(rawChanges.status, `${recordPath}.status`, NPC_TEXT_LIMITS.status, errors);
      if (value !== undefined) built.status = value;
    }
    if ("knows" in rawChanges) {
      fieldCount += 1;
      const raw = rawChanges.knows;
      if (raw === null) {
        built.knows = null;
      } else if (!Array.isArray(raw)) {
        errors.push(issue(`${recordPath}.knows`, "type", "Expected an array of knows items or null."));
      } else if (raw.length > PROBE_LIMITS.knowsMax) {
        errors.push(
          issue(`${recordPath}.knows`, "too_long", `Knows can hold at most ${PROBE_LIMITS.knowsMax} items.`),
        );
      } else {
        const list: string[] = [];
        let valid = true;
        raw.forEach((entry, index) => {
          const entryPath = `${recordPath}.knows[${index}]`;
          if (typeof entry !== "string") {
            errors.push(issue(entryPath, "type", "Expected a string."));
            valid = false;
            return;
          }
          const text = entry.trim().replace(/\s+/gu, " ");
          if (text.length === 0) {
            errors.push(issue(entryPath, "required", "The value must not be empty."));
            valid = false;
            return;
          }
          if (!codePointsAtMost(text, PROBE_LIMITS.learnedMax)) {
            errors.push(issue(entryPath, "too_long", "The value is too long."));
            valid = false;
            return;
          }
          const lowered = text.toLowerCase();
          if (list.some((item) => item.toLowerCase() === lowered)) return;
          list.push(text);
        });
        if (valid) built.knows = list;
      }
    }
  } else if (kind === "quest") {
    if ("title" in rawChanges) {
      fieldCount += 1;
      const value = checkText(rawChanges.title, `${recordPath}.title`, QUEST_TEXT_LIMITS.title, errors);
      if (value !== undefined) built.title = value;
    }
    if ("objective" in rawChanges) {
      fieldCount += 1;
      const value = checkText(
        rawChanges.objective,
        `${recordPath}.objective`,
        QUEST_TEXT_LIMITS.objective,
        errors,
      );
      if (value !== undefined) built.objective = value;
    }
    if ("stakes" in rawChanges) {
      fieldCount += 1;
      const value = checkOptionalText(
        rawChanges.stakes,
        `${recordPath}.stakes`,
        QUEST_TEXT_LIMITS.stakes,
        errors,
      );
      if (value !== undefined) built.stakes = value;
    }
    if ("status" in rawChanges) {
      fieldCount += 1;
      const value = checkEnum(rawChanges.status, `${recordPath}.status`, QUEST_STATUSES, errors);
      if (value !== undefined) {
        if (quest && !isAllowedQuestTransition(quest.status, value)) {
          errors.push(
            issue(`${recordPath}.status`, "invalid_transition", "This quest status change is not valid."),
          );
        } else {
          built.status = value;
        }
      }
    }
    if ("giver" in rawChanges) {
      fieldCount += 1;
      const value = rawChanges.giver;
      if (value === null) {
        built.giver = null;
      } else {
        const giver = checkIdPattern(value, `${recordPath}.giver`, NPC_ID_PATTERN, errors);
        if (giver !== undefined) {
          if (snapshot && !snapshot.npcs.some((entry) => entry.id === giver)) {
            errors.push(issue(`${recordPath}.giver`, "record_unknown", "The giver NPC does not exist."));
          } else {
            built.giver = giver;
          }
        }
      }
    }
    if ("involved" in rawChanges) {
      fieldCount += 1;
      const raw = rawChanges.involved;
      if (!Array.isArray(raw)) {
        errors.push(issue(`${recordPath}.involved`, "type", "Expected an array of NPC ids."));
      } else if (raw.length > PROBE_LIMITS.involvedMax) {
        errors.push(issue(`${recordPath}.involved`, "too_long", "A quest can involve at most 8 NPCs."));
      } else {
        const list: string[] = [];
        let valid = true;
        raw.forEach((entry, index) => {
          const entryPath = `${recordPath}.involved[${index}]`;
          const id = checkIdPattern(entry, entryPath, NPC_ID_PATTERN, errors);
          if (id === undefined) {
            valid = false;
            return;
          }
          if (snapshot && !snapshot.npcs.some((npcEntry) => npcEntry.id === id)) {
            errors.push(issue(entryPath, "record_unknown", "The involved NPC does not exist."));
            valid = false;
            return;
          }
          list.push(id);
        });
        if (valid) built.involved = list;
      }
    }
    if ("pressureId" in rawChanges) {
      fieldCount += 1;
      const value = rawChanges.pressureId;
      if (value === null) {
        built.pressureId = null;
      } else {
        const id = checkIdPattern(value, `${recordPath}.pressureId`, PRESSURE_ID_PATTERN, errors);
        if (id !== undefined) {
          if (snapshot && !snapshot.pressures.some((entry) => entry.id === id)) {
            errors.push(issue(`${recordPath}.pressureId`, "record_unknown", "The pressure does not exist."));
          } else {
            built.pressureId = id;
          }
        }
      }
    }
    if ("due" in rawChanges) {
      fieldCount += 1;
      const due = checkCorrectionDue(rawChanges.due, `${recordPath}.due`, errors);
      if (due !== undefined) built.due = due;
    }
  } else if (kind === "pressure") {
    for (const [key, max] of [
      ["name", PROBE_LIMITS.nameMax],
      ["sign", PROBE_LIMITS.signMax],
      ["goal", PROBE_LIMITS.goalMax],
      ["consequence", PROBE_LIMITS.consequenceMax],
    ] as const) {
      if (!(key in rawChanges)) continue;
      fieldCount += 1;
      const value = checkText(rawChanges[key], `${recordPath}.${key}`, max, errors);
      if (value !== undefined) built[key] = value;
    }
    if ("status" in rawChanges) {
      fieldCount += 1;
      const value = checkEnum(rawChanges.status, `${recordPath}.status`, PRESSURE_STATUSES, errors);
      if (value !== undefined) {
        if (pressure && !isAllowedPressureTransition(pressure.status, value)) {
          errors.push(
            issue(`${recordPath}.status`, "invalid_transition", "This pressure status change is not valid."),
          );
        } else if (
          pressure &&
          value !== pressure.status &&
          (value === "resolved" || value === "dormant") &&
          pendingPressures.has(pressure.id)
        ) {
          errors.push(
            issue(
              `${recordPath}.status`,
              "invalid_transition",
              "A pressure with a pending move or check cannot be resolved or made dormant.",
            ),
          );
        } else {
          built.status = value;
        }
      }
    }
  } else if (kind === "fact") {
    if ("text" in rawChanges) {
      fieldCount += 1;
      const value = checkText(rawChanges.text, `${recordPath}.text`, PROBE_LIMITS.factTextMax, errors);
      if (value !== undefined) built.text = value;
    }
    if ("kind" in rawChanges) {
      fieldCount += 1;
      if (rawChanges.kind === null) {
        errors.push(issue(`${recordPath}.kind`, "enum", "A fact kind is required."));
      } else {
        const value = checkEnum(rawChanges.kind, `${recordPath}.kind`, FACT_KINDS, errors);
        if (value !== undefined) built.kind = value;
      }
    }
    if ("status" in rawChanges) {
      fieldCount += 1;
      if (rawChanges.status !== "closed") {
        errors.push(issue(`${recordPath}.status`, "enum", "A correction can only close a fact."));
      } else if (fact && fact.status !== "active") {
        errors.push(
          issue(`${recordPath}.status`, "invalid_transition", "Only an active fact can be closed."),
        );
      } else {
        built.status = "closed";
      }
    }
    if ("due" in rawChanges) {
      fieldCount += 1;
      const due = checkCorrectionDue(rawChanges.due, `${recordPath}.due`, errors);
      if (due !== undefined) built.due = due;
    }
  } else if (kind === "scene") {
    if ("location" in rawChanges) {
      fieldCount += 1;
      const value = checkText(
        rawChanges.location,
        `${recordPath}.location`,
        PROBE_LIMITS.sceneLocationMax,
        errors,
      );
      if (value !== undefined) built.location = value;
    }
    if ("presentIds" in rawChanges) {
      fieldCount += 1;
      const raw = rawChanges.presentIds;
      if (!Array.isArray(raw)) {
        errors.push(issue(`${recordPath}.presentIds`, "type", "Expected an array of NPC ids or player."));
      } else if (raw.length > PROBE_LIMITS.scenePresentMax) {
        errors.push(issue(`${recordPath}.presentIds`, "too_long", "A scene can list at most 12 entries."));
      } else {
        const list: string[] = [];
        let valid = true;
        raw.forEach((entry, index) => {
          const entryPath = `${recordPath}.presentIds[${index}]`;
          if (entry === PLAYER_REF) {
            list.push(PLAYER_REF);
            return;
          }
          const id = checkIdPattern(entry, entryPath, NPC_ID_PATTERN, errors);
          if (id === undefined) {
            valid = false;
            return;
          }
          if (snapshot && !snapshot.npcs.some((npcEntry) => npcEntry.id === id)) {
            errors.push(issue(entryPath, "record_unknown", "The present NPC does not exist."));
            valid = false;
            return;
          }
          list.push(id);
        });
        if (valid) built.presentIds = list;
      }
    }
    if ("day" in rawChanges) {
      fieldCount += 1;
      const value = rawChanges.day;
      if (
        typeof value !== "number" ||
        !Number.isInteger(value) ||
        value < TIME_DAY_MIN ||
        value > TIME_DAY_MAX
      ) {
        errors.push(issue(`${recordPath}.day`, "range", "Day must be an integer from 1 to 9999."));
      } else {
        built.day = value;
      }
    }
    if ("part" in rawChanges) {
      fieldCount += 1;
      const value = checkEnum(rawChanges.part, `${recordPath}.part`, TIME_PARTS, errors);
      if (value !== undefined) built.part = value;
    }
  }

  if (fieldCount === 0) {
    errors.push(issue(recordPath, "correction.empty_changes", "A correction edit needs at least one field."));
  }
  return built;
}

function parseEdits(
  input: unknown,
  snapshot: WorldSnapshot | null,
  options: ValidationOptions = {},
): CorrectionEditsResult {
  const errorLimit = errorLimitOf(options);
  const bounded = isBoundedValidation(options);
  if (errorLimit <= 0) return { ok: false, errors: [] };
  const errors: ValidationIssue[] = [];
  if (!Array.isArray(input)) {
    return {
      ok: false,
      errors: [issue("edits", "type", "Correction edits must be an array.")],
    };
  }
  if (input.length === 0) {
    return {
      ok: false,
      errors: [issue("edits", "correction.empty_edits", "A correction needs at least one edit.")],
    };
  }
  const seen = new Set<string>();
  const parsed: CorrectionEdit[] = [];
  for (let index = 0; index < input.length; index += 1) {
    if (bounded && errors.length >= errorLimit) break;
    const raw = input[index];
    const path = `edits[${index}]`;
    if (!isPlainObject(raw)) {
      errors.push(issue(path, "type", "A correction edit must be an object."));
      continue;
    }
    const kindRaw = raw.kind;
    if (typeof kindRaw !== "string" || !(CORRECTION_RECORD_KINDS as readonly string[]).includes(kindRaw)) {
      errors.push(issue(`${path}.kind`, "correction.kind", "Correction kind is not valid."));
      continue;
    }
    const kind = kindRaw as CorrectionRecordKind;
    const allowedKeys = kind === "scene" ? ["kind", "changes"] : ["kind", "id", "changes"];
    for (const key in raw) {
      if (!Object.prototype.hasOwnProperty.call(raw, key)) continue;
      if (bounded && errors.length >= errorLimit) break;
      if (allowedKeys.includes(key)) continue;
      const fieldPath = `${path}.${key}`;
      if (CORRECTION_PROTECTED_FIELDS.has(key)) {
        errors.push(issue(fieldPath, "protected_field", "This field cannot be edited."));
      } else {
        errors.push(issue(fieldPath, "unknown_field", "This field is not allowed on a correction edit."));
      }
    }
    if (bounded && errors.length >= errorLimit) break;
    let id: string | undefined;
    if (kind !== "scene") {
      const pattern =
        kind === "npc"
          ? NPC_ID_PATTERN
          : kind === "quest"
            ? QUEST_ID_PATTERN
            : kind === "pressure"
              ? PRESSURE_ID_PATTERN
              : FACT_ID_PATTERN;
      id = checkIdPattern(raw.id, `${path}.id`, pattern, errors);
      if (id !== undefined) {
        const key = `${kind}:${id}`;
        if (seen.has(key)) {
          errors.push(issue(`${path}.id`, "duplicate_edit", "A record can be edited only once."));
        }
        seen.add(key);
        if (snapshot) {
          const exists =
            kind === "npc"
              ? snapshot.npcs.some((entry) => entry.id === id)
              : kind === "quest"
                ? snapshot.quests.some((entry) => entry.id === id)
                : kind === "pressure"
                  ? snapshot.pressures.some((entry) => entry.id === id)
                  : snapshot.facts.some((entry) => entry.id === id);
          if (!exists) {
            errors.push(issue(`${path}.id`, "record_unknown", "The record does not exist in the snapshot."));
          }
        }
      }
    } else if (seen.has("scene:")) {
      errors.push(issue(`${path}.kind`, "duplicate_edit", "Scene can be edited only once."));
    } else {
      seen.add("scene:");
    }
    if (!isPlainObject(raw.changes)) {
      errors.push(issue(`${path}.changes`, "type", "Changes must be an object."));
      continue;
    }
    const built = validateFields(kind, raw.changes, path, snapshot, id, errors, options);
    if (!built) continue;
    if (kind === "scene") {
      parsed.push({ kind: "scene", changes: built as SceneCorrectionChanges });
    } else if (id !== undefined) {
      parsed.push({ kind, id, changes: built } as CorrectionEdit);
    }
  }
  if (errors.length > 0) return { ok: false, errors: errors.slice(0, errorLimit) };
  parsed.sort((left, right) => {
    const leftOrder = CORRECTION_KIND_ORDER.indexOf(left.kind);
    const rightOrder = CORRECTION_KIND_ORDER.indexOf(right.kind);
    if (leftOrder !== rightOrder) return leftOrder - rightOrder;
    const leftId = left.kind === "scene" ? "" : left.id;
    const rightId = right.kind === "scene" ? "" : right.id;
    return leftId < rightId ? -1 : leftId > rightId ? 1 : 0;
  });
  // Rebuild each changes object with sorted keys to normalize stored edits.
  const normalized = parsed.map((edit) => {
    const sortedChanges: Record<string, unknown> = {};
    for (const key of Object.keys(edit.changes).sort()) {
      sortedChanges[key] = (edit.changes as Record<string, unknown>)[key];
    }
    return { ...edit, changes: sortedChanges } as CorrectionEdit;
  });
  return { ok: true, edits: normalized };
}

// Structural validation only. The Turn validator and request tuple builder use
// this path; snapshot-dependent checks (record existence, status transitions,
// pending pressure guards) require validateCorrectionEdits with a snapshot.
export function canonicalizeCorrectionEdits(
  input: unknown,
  options?: ValidationOptions,
): CorrectionEditsResult {
  return parseEdits(input, null, options);
}

export function validateCorrectionEdits(
  input: unknown,
  snapshot: WorldSnapshot,
  options?: ValidationOptions,
): CorrectionEditsResult {
  return parseEdits(input, snapshot, options);
}

// A correction only closes records when every edit changes one status field to
// a closing value: fact closed, quest resolved/failed/abandoned, or pressure
// resolved. Any other field edit or record kind returns false.
export function correctionOnlyClosesRecords(edits: readonly CorrectionEdit[]): boolean {
  if (edits.length === 0) return false;
  for (const edit of edits) {
    if (edit.kind === "npc" || edit.kind === "scene") return false;
    const keys = Object.keys(edit.changes);
    if (keys.length !== 1 || keys[0] !== "status") return false;
    if (edit.kind === "fact" && edit.changes.status !== "closed") return false;
    if (edit.kind === "quest" && !isClosedQuestStatus(edit.changes.status ?? "")) {
      return false;
    }
    if (edit.kind === "pressure" && edit.changes.status !== "resolved") return false;
  }
  return true;
}

export function applyValidatedCorrection(
  parent: WorldSnapshot,
  edits: readonly CorrectionEdit[],
): WorldSnapshot {
  const npcs = parent.npcs.map((entry) => ({
    ...entry,
    ...(entry.knows !== undefined ? { knows: [...entry.knows] } : {}),
  }));
  const quests = parent.quests.map((entry) => ({ ...entry, involvedIds: [...entry.involvedIds] }));
  const pressures = parent.pressures.map((entry) => ({
    ...entry,
    clock: { ...entry.clock },
    moves: [...entry.moves] as [string, string, string, string],
  }));
  const facts = parent.facts.map((entry) => ({ ...entry }));
  const scene = { location: parent.scene.location, presentIds: [...parent.scene.presentIds] };
  const time: WorldTime = { day: parent.time.day, part: parent.time.part };
  for (const edit of edits) {
    if (edit.kind === "npc") {
      const record = npcs.find((entry) => entry.id === edit.id);
      if (!record) continue;
      const target = record as unknown as Record<string, unknown>;
      for (const key of NPC_FIELDS) {
        if (!(key in edit.changes)) continue;
        const value = (edit.changes as Record<string, unknown>)[key];
        if (value === undefined) continue;
        if (key === "knows") {
          if (value === null || (Array.isArray(value) && value.length === 0)) delete target.knows;
          else target.knows = [...(value as string[])];
          continue;
        }
        if (value === null) delete target[key];
        else target[key] = value;
      }
    } else if (edit.kind === "quest") {
      const record = quests.find((entry) => entry.id === edit.id);
      if (!record) continue;
      const changes = edit.changes;
      if (changes.title !== undefined) record.title = changes.title;
      if (changes.objective !== undefined) record.objective = changes.objective;
      if (changes.status !== undefined) record.status = changes.status;
      if ("stakes" in changes) {
        if (changes.stakes === null || changes.stakes === undefined) delete record.stakes;
        else record.stakes = changes.stakes;
      }
      if ("giver" in changes) {
        if (changes.giver === null || changes.giver === undefined) delete record.giverId;
        else record.giverId = changes.giver;
      }
      if (changes.involved !== undefined) record.involvedIds = [...changes.involved];
      if ("pressureId" in changes) {
        if (changes.pressureId === null || changes.pressureId === undefined) delete record.pressureId;
        else record.pressureId = changes.pressureId;
      }
      if ("due" in changes && changes.due !== undefined) {
        if (!sameWorldTime(record.due, changes.due)) {
          record.due = changes.due;
          record.dueShownStoryPoint = null;
        }
      }
    } else if (edit.kind === "pressure") {
      const record = pressures.find((entry) => entry.id === edit.id);
      if (!record) continue;
      const changes = edit.changes;
      if (changes.name !== undefined) record.name = changes.name;
      if (changes.sign !== undefined) record.sign = changes.sign;
      if (changes.goal !== undefined) record.goal = changes.goal;
      if (changes.consequence !== undefined) record.consequence = changes.consequence;
      if (changes.status !== undefined && changes.status !== record.status) {
        record.status = changes.status;
        record.recordsDormantAct = null;
      }
    } else if (edit.kind === "fact") {
      const record = facts.find((entry) => entry.id === edit.id);
      if (!record) continue;
      const changes = edit.changes;
      if (changes.text !== undefined) record.text = changes.text;
      if ("kind" in changes && changes.kind !== undefined) {
        record.kind = changes.kind;
      }
      if (changes.status !== undefined) record.status = "closed";
      if ("due" in changes && changes.due !== undefined) {
        if (!sameWorldTime(record.due, changes.due)) {
          record.due = changes.due;
          record.dueShownStoryPoint = null;
        }
      }
    } else if (edit.kind === "scene") {
      if (edit.changes.location !== undefined) scene.location = edit.changes.location;
      if (edit.changes.presentIds !== undefined) scene.presentIds = [...edit.changes.presentIds];
      if (edit.changes.day !== undefined) time.day = edit.changes.day;
      if (edit.changes.part !== undefined) time.part = edit.changes.part;
    }
  }
  return {
    schemaVersion: parent.schemaVersion,
    rulesVersion: parent.rulesVersion,
    storyPoint: parent.storyPoint,
    rngKey: parent.rngKey,
    counters: { ...parent.counters },
    plan: { ...parent.plan, threads: parent.plan.threads.map((entry) => ({ ...entry })) },
    npcs,
    quests,
    pressures,
    facts,
    scene,
    time,
    pendingCheck: parent.pendingCheck === null ? null : clonePendingCheck(parent.pendingCheck),
    pendingMove: parent.pendingMove === null ? null : clonePendingMove(parent.pendingMove),
    carriedEvents: parent.carriedEvents.map((entry) => ({ ...entry })),
    causeLog: parent.causeLog.map((entry) => ({ ...entry })),
  };
}

export function applyCorrection(
  parent: WorldSnapshot,
  input: unknown,
  options: ValidationOptions = {},
): CorrectionApplyResult {
  const parsed = validateCorrectionEdits(input, parent, options);
  if (!parsed.ok) return parsed;
  const candidate = applyValidatedCorrection(parent, parsed.edits);
  const validation = validateWorldSnapshot(candidate, {
    enforceBudget: false,
    ...(options.errorLimit !== undefined ? { errorLimit: options.errorLimit } : {}),
  });
  if (!validation.ok) return { ok: false, errors: validation.errors };
  return {
    ok: true,
    snapshot: validation.value,
    edits: parsed.edits,
    onlyClosesRecords: correctionOnlyClosesRecords(parsed.edits),
  };
}

// --- Correction receipt display (pure formatting for server-to-client DTOs) ---

export interface CorrectionDisplayValue {
  field: string;
  label: string;
  text: string;
}

// Human labels for public correction change fields. Hidden GM fields never
// reach this table because the caller filters them first.
const CORRECTION_FIELD_LABELS: Readonly<Record<string, string>> = {
  name: "Name",
  knownToPlayer: "Player knows the name",
  role: "Role",
  summary: "Summary",
  appearance: "Appearance",
  speech: "Speech",
  status: "Status",
  title: "Title",
  objective: "Objective",
  stakes: "Stakes",
  giver: "Giver",
  involved: "Involved",
  due: "Due",
  text: "Text",
  kind: "Kind",
  location: "Location",
  presentIds: "Present",
};

function correctionNpcName(
  id: string,
  npcs: readonly Pick<WorldNpc, "id" | "name" | "knownToPlayer">[],
): string {
  if (id === PLAYER_REF) return "You";
  const npc = npcs.find((entry) => entry.id === id);
  if (!npc) return id;
  return npc.knownToPlayer ? npc.name : `${npc.name} (name not known)`;
}

function formatCorrectionValue(field: string, value: unknown, snapshot: Pick<WorldSnapshot, "npcs">): string {
  if (value === null || value === undefined) return "None";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (typeof value === "number") return String(value);
  if (typeof value === "string") {
    if (field === "giver") return correctionNpcName(value, snapshot.npcs);
    return value;
  }
  if (Array.isArray(value)) {
    if (value.length === 0) return "None";
    if (field === "involved" || field === "presentIds") {
      return value.map((item) => correctionNpcName(String(item), snapshot.npcs)).join("; ");
    }
    return value.map((item) => String(item)).join("; ");
  }
  if (typeof value === "object" && "day" in value && "part" in value) {
    const time = value as WorldTime;
    return formatWorldTime({ day: time.day, part: time.part });
  }
  return String(value);
}

// Human-readable record label for a correction receipt. Normal player surfaces
// show the plain name or title, never the raw record id.
export function correctionRecordLabel(
  edit: CorrectionEdit,
  snapshot: Pick<WorldSnapshot, "npcs" | "quests">,
): string {
  if (edit.kind === "scene") return "Scene";
  if (edit.kind === "fact") return "Fact";
  if (edit.kind === "npc") {
    const npc = snapshot.npcs.find((entry) => entry.id === edit.id);
    return npc ? correctionNpcName(npc.id, snapshot.npcs) : edit.id;
  }
  if (edit.kind === "quest") {
    const quest = snapshot.quests.find((entry) => entry.id === edit.id);
    return quest ? quest.title : edit.id;
  }
  return edit.id;
}

// Display values for one correction edit. Scene day and part group into one
// Time value. Hidden fields and pressure edits produce no values.
export function correctionEditDisplayValues(
  edit: CorrectionEdit,
  snapshot: Pick<WorldSnapshot, "npcs" | "time">,
  hiddenFields: ReadonlySet<string>,
): CorrectionDisplayValue[] {
  if (edit.kind === "pressure") return [];
  const changes = edit.changes as Record<string, unknown>;
  const values: CorrectionDisplayValue[] = [];
  const seen = new Set<string>();

  if (edit.kind === "scene") {
    const sceneChanges = edit.changes as SceneCorrectionChanges;
    if (sceneChanges.day !== undefined || sceneChanges.part !== undefined) {
      const day = sceneChanges.day ?? snapshot.time.day;
      const part = sceneChanges.part ?? snapshot.time.part;
      values.push({ field: "time", label: "Time", text: formatWorldTime({ day, part }) });
      seen.add("day");
      seen.add("part");
    }
  }

  for (const field of Object.keys(changes)) {
    if (hiddenFields.has(field)) continue;
    if (seen.has(field)) continue;
    const label = CORRECTION_FIELD_LABELS[field] ?? field;
    let text = formatCorrectionValue(field, changes[field], snapshot);
    // Public correction receipts show the shared player-facing quest-status
    // label, so a stored `abandoned` reads as "Left unfinished" here too.
    if (edit.kind === "quest" && field === "status" && typeof changes[field] === "string") {
      text = playerQuestStatusLabel(changes[field] as string);
    }
    values.push({ field, label, text });
  }
  return values;
}
