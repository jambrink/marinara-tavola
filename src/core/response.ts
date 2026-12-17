import { codePointsAtMost, truncateCodePoints } from "./canonical.ts";
import { isIntegerInRange, isPlainObject, issue, type ValidationIssue } from "./issues.ts";
import {
  FACT_ID_PATTERN,
  FACT_KINDS,
  LOCAL_REF_PATTERN,
  NPC_ID_PATTERN,
  PLAYER_REF,
  PRESSURE_ID_PATTERN,
  PRESSURE_STATUSES,
  PROBE_LIMITS,
  PROTECTED_FIELDS,
  QUEST_ID_PATTERN,
  QUEST_KINDS,
  QUEST_STATUSES,
  RECORD_ID_PATTERN,
  SUGGESTION_KINDS,
  type FactKind,
  type PressureStatus,
  type QuestKind,
  type QuestStatus,
  type TurnSuggestion,
} from "./limits.ts";
import { boundNotices, makeNotice, type Notice } from "./notices.ts";
import type { CheckOffer } from "./check.ts";
import { isAllowedPressureTransition, isAllowedQuestTransition } from "./transitions.ts";

export interface ValidatedNpcCreate {
  op: "create";
  id: string;
  name: string;
  knownToPlayer: boolean;
  role?: string;
  summary?: string;
  appearance?: string;
  speech?: string;
  want?: string;
  nextAction?: string;
  status?: string;
}

export interface ValidatedNpcUpdate {
  op: "update";
  id: string;
  changes: {
    name?: string;
    knownToPlayer?: boolean;
    role?: string;
    summary?: string;
    appearance?: string;
    speech?: string;
    want?: string;
    nextAction?: string;
    status?: string;
  };
}

export interface ValidatedQuestCreate {
  op: "create";
  id: string;
  title: string;
  kind: QuestKind;
  objective: string;
  stakes?: string;
  giver?: string;
  involved?: string[];
  pressureId?: string;
}

export interface ValidatedQuestUpdate {
  op: "update";
  id: string;
  changes: {
    title?: string;
    objective?: string;
    stakes?: string;
    status?: QuestStatus;
    pressureId?: string;
  };
}

export interface ValidatedFactAdd {
  op: "add";
  id: string;
  text: string;
  kind?: FactKind;
  about?: string;
}

export interface ValidatedFactClose {
  op: "close";
  id: string;
}

export interface ValidatedPressureCreate {
  op: "create";
  id: string;
  name: string;
  goal: string;
  nextMove: string;
  sign: string;
  consequence: string;
  actor?: string;
}

export interface ValidatedPressureUpdate {
  op: "update";
  id: string;
  changes: {
    goal?: string;
    nextMove?: string;
    sign?: string;
    consequence?: string;
    status?: PressureStatus;
  };
}

export interface ValidatedSceneChange {
  location: string;
  present?: string[];
}

export interface ValidatedChanges {
  npcs: Array<ValidatedNpcCreate | ValidatedNpcUpdate>;
  quests: Array<ValidatedQuestCreate | ValidatedQuestUpdate>;
  facts: Array<ValidatedFactAdd | ValidatedFactClose>;
  pressures: Array<ValidatedPressureCreate | ValidatedPressureUpdate>;
  scene?: ValidatedSceneChange;
}

// Normalized response consumed by the pure reducer. `check` is supplied by
// code (a decided or copied check offer), never by the Records model.
export interface ProbeResponse {
  recap: string;
  suggestions: TurnSuggestion[];
  usedComplication: boolean;
  check?: CheckOffer;
  changes: ValidatedChanges;
}

export type RecordKind = "npc" | "quest" | "pressure" | "fact";

export interface ExistingRecords {
  npcs?: Record<string, { status?: string }>;
  quests?: Record<string, { status?: string }>;
  pressures?: Record<string, { status?: string }>;
  facts?: Record<string, { status?: string }>;
}

export interface RecordsValidationContext {
  probeId: string;
  opening: boolean;
  existing?: ExistingRecords;
  parentSceneLocation?: string;
}

export type RecordsValidationResult =
  | {
      ok: true;
      value: ProbeResponse;
      formatErrors: [];
      semanticErrors: ValidationIssue[];
      notices: Notice[];
    }
  | {
      ok: false;
      value: null;
      formatErrors: ValidationIssue[];
      semanticErrors: ValidationIssue[];
      notices: Notice[];
    };

const RECORD_ID_TOKEN = /^[A-Za-z0-9._-]{1,80}$/u;
const LOCAL_REF_PATTERNS: Record<"npc" | "quest" | "pressure", RegExp> = {
  npc: /^new:npc:(?:0|[1-9]\d{0,5})$/u,
  quest: /^new:quest:(?:0|[1-9]\d{0,5})$/u,
  pressure: /^new:pressure:(?:0|[1-9]\d{0,5})$/u,
};

export function assignRecordId(kind: RecordKind, probeId: string, opIndex: number): string {
  if (!RECORD_ID_TOKEN.test(probeId)) {
    throw new Error("Probe id must be 1 to 80 safe characters.");
  }
  if (!Number.isInteger(opIndex) || opIndex < 0) {
    throw new Error("Operation index must be a non-negative integer.");
  }
  return `tavola:${kind}:${probeId}:${opIndex}`;
}

export const RECORDS_TOP_LEVEL_KEYS = [
  "recap",
  "usedComplication",
  "scene",
  "npcs",
  "quests",
  "facts",
  "pressures",
  "suggestions",
] as const;

const NPC_CREATE_KEYS = [
  "op",
  "ref",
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
const NPC_CHANGE_KEYS = [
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
const NPC_UPDATE_KEYS = ["op", "id", "changes"] as const;
const QUEST_CREATE_KEYS = [
  "op",
  "ref",
  "title",
  "kind",
  "objective",
  "stakes",
  "giver",
  "involved",
  "pressureId",
] as const;
const QUEST_CHANGE_KEYS = ["title", "objective", "stakes", "status", "pressureId"] as const;
const QUEST_UPDATE_KEYS = ["op", "id", "changes"] as const;
const FACT_ADD_KEYS = ["op", "text", "kind", "about"] as const;
const FACT_CLOSE_KEYS = ["op", "id"] as const;
const PRESSURE_CREATE_KEYS = [
  "op",
  "ref",
  "name",
  "goal",
  "nextMove",
  "sign",
  "consequence",
  "actor",
] as const;
const PRESSURE_CHANGE_KEYS = ["goal", "nextMove", "sign", "consequence", "status"] as const;
const PRESSURE_UPDATE_KEYS = ["op", "id", "changes"] as const;
const SCENE_KEYS = ["location", "present"] as const;

interface KindStore {
  localRefs: Map<string, string>;
  records: Map<string, { status?: string }>;
}

function makeKindStores(context: RecordsValidationContext): Record<RecordKind, KindStore> {
  const make = (existing: Record<string, { status?: string }> | undefined): KindStore => {
    const records = new Map<string, { status?: string }>();
    for (const [id, value] of Object.entries(existing ?? {})) {
      records.set(id, { ...(value.status !== undefined ? { status: value.status } : {}) });
    }
    return { localRefs: new Map(), records };
  };
  return {
    npc: make(context.existing?.npcs),
    quest: make(context.existing?.quests),
    pressure: make(context.existing?.pressures),
    fact: make(context.existing?.facts),
  };
}

function hasProtectedKey(value: Record<string, unknown>, allowed: readonly string[]): boolean {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key) && PROTECTED_FIELDS.has(key)) return true;
  }
  return false;
}

function validText(value: unknown, max: number, allowEmpty = false): value is string {
  if (typeof value !== "string") return false;
  if (!allowEmpty && value.trim().length === 0) return false;
  return codePointsAtMost(value, max);
}

function optionalText(
  value: Record<string, unknown>,
  key: string,
  max: number,
): { ok: boolean; value?: string } {
  if (!Object.prototype.hasOwnProperty.call(value, key) || value[key] === undefined) return { ok: true };
  if (!validText(value[key], max)) return { ok: false };
  return { ok: true, value: value[key] as string };
}

function resolveRequiredRef(
  kind: RecordKind,
  rawRef: unknown,
  stores: Record<RecordKind, KindStore>,
): string | null {
  if (typeof rawRef !== "string" || rawRef.trim().length === 0) return null;
  if (rawRef.startsWith("new:")) {
    const pattern = kind === "fact" ? undefined : LOCAL_REF_PATTERNS[kind];
    if (!pattern || !pattern.test(rawRef)) return null;
    return stores[kind].localRefs.get(rawRef) ?? null;
  }
  return stores[kind].records.has(rawRef) ? rawRef : null;
}

function resolveOptionalRef(
  kind: "npc" | "quest" | "pressure",
  rawRef: unknown,
  stores: Record<RecordKind, KindStore>,
): { present: boolean; value?: string; dropped: boolean } {
  if (rawRef === undefined) return { present: false, dropped: false };
  if (typeof rawRef !== "string" || rawRef.trim().length === 0) {
    return { present: true, dropped: true };
  }
  if (rawRef.startsWith("new:")) {
    if (LOCAL_REF_PATTERNS[kind].test(rawRef)) {
      const resolved = stores[kind].localRefs.get(rawRef);
      if (resolved) return { present: true, value: resolved, dropped: false };
    }
    return { present: true, dropped: true };
  }
  if (stores[kind].records.has(rawRef)) return { present: true, value: rawRef, dropped: false };
  return { present: true, dropped: true };
}

function resolveOptionalAnyRef(
  rawRef: unknown,
  stores: Record<RecordKind, KindStore>,
): { present: boolean; value?: string; dropped: boolean } {
  if (rawRef === undefined) return { present: false, dropped: false };
  if (typeof rawRef !== "string" || rawRef.trim().length === 0) {
    return { present: true, dropped: true };
  }
  if (rawRef === PLAYER_REF) return { present: true, value: PLAYER_REF, dropped: false };
  if (rawRef.startsWith("new:")) {
    for (const kind of ["npc", "quest", "pressure"] as const) {
      if (LOCAL_REF_PATTERNS[kind].test(rawRef)) {
        const resolved = stores[kind].localRefs.get(rawRef);
        if (resolved) return { present: true, value: resolved, dropped: false };
      }
    }
    return { present: true, dropped: true };
  }
  for (const kind of ["npc", "quest", "pressure", "fact"] as const) {
    if (stores[kind].records.has(rawRef)) return { present: true, value: rawRef, dropped: false };
  }
  return { present: true, dropped: true };
}

interface ValidationState {
  context: RecordsValidationContext;
  stores: Record<RecordKind, KindStore>;
  notices: Notice[];
  changes: ValidatedChanges;
  nextIndex: () => number;
  drop: (path: string, message: string) => void;
  dropLink: (path: string, message: string) => void;
  acceptedPressureCreates: number;
  budget: number;
}

function malformed(path: string, message: string, state: ValidationState): void {
  state.drop(path, message);
}

function parseNpcOp(
  raw: unknown,
  index: number,
  currentIndex: number,
  path: string,
  state: ValidationState,
): ValidatedChanges["npcs"][number] | null {
  if (!isPlainObject(raw)) {
    malformed(path, "The NPC operation was not an object.", state);
    return null;
  }
  if (raw.op === "create") {
    if (hasProtectedKey(raw, NPC_CREATE_KEYS)) {
      malformed(path, "An NPC operation with a protected field was removed.", state);
      return null;
    }
    if (raw.ref !== `new:npc:${index}`) {
      malformed(path, "An NPC create reference must match its response index.", state);
      return null;
    }
    if (!validText(raw.name, PROBE_LIMITS.nameMax)) {
      malformed(path, "The NPC create name is not valid.", state);
      return null;
    }
    if (typeof raw.knownToPlayer !== "boolean") {
      malformed(path, "Known to player must be a boolean.", state);
      return null;
    }
    const knownToPlayer = raw.knownToPlayer;
    const role = optionalText(raw, "role", PROBE_LIMITS.roleMax);
    const summary = optionalText(raw, "summary", PROBE_LIMITS.summaryMax);
    const appearance = optionalText(raw, "appearance", PROBE_LIMITS.appearanceMax);
    const speech = optionalText(raw, "speech", PROBE_LIMITS.speechMax);
    const want = optionalText(raw, "want", PROBE_LIMITS.wantMax);
    const nextAction = optionalText(raw, "nextAction", PROBE_LIMITS.nextActionMax);
    const status = optionalText(raw, "status", PROBE_LIMITS.statusMax);
    const fieldResults: Array<[string, { ok: boolean }]> = [
      ["role", role],
      ["summary", summary],
      ["appearance", appearance],
      ["speech", speech],
      ["want", want],
      ["nextAction", nextAction],
      ["status", status],
    ];
    const badField = fieldResults.find(([, result]) => !result.ok)?.[0];
    if (badField !== undefined) {
      const fieldPath = badField === "want" || badField === "nextAction" ? `${path}.${badField}` : path;
      malformed(fieldPath, "The NPC operation has an invalid text field.", state);
      return null;
    }
    const id = assignRecordId("npc", state.context.probeId, currentIndex);
    state.stores.npc.localRefs.set(raw.ref, id);
    state.stores.npc.records.set(id, {});
    return {
      op: "create",
      id,
      name: raw.name,
      knownToPlayer,
      ...(role.value !== undefined ? { role: role.value } : {}),
      ...(summary.value !== undefined ? { summary: summary.value } : {}),
      ...(appearance.value !== undefined ? { appearance: appearance.value } : {}),
      ...(speech.value !== undefined ? { speech: speech.value } : {}),
      ...(want.value !== undefined ? { want: want.value } : {}),
      ...(nextAction.value !== undefined ? { nextAction: nextAction.value } : {}),
      ...(status.value !== undefined ? { status: status.value } : {}),
    };
  }
  if (raw.op === "update") {
    if (hasProtectedKey(raw, NPC_UPDATE_KEYS)) {
      malformed(path, "An NPC operation with a protected field was removed.", state);
      return null;
    }
    const resolved = resolveRequiredRef("npc", raw.id, state.stores);
    if (!resolved) {
      malformed(path, "An NPC update target was not found.", state);
      return null;
    }
    const changes = raw.changes;
    if (!isPlainObject(changes) || hasProtectedKey(changes, NPC_CHANGE_KEYS)) {
      malformed(path, "The NPC update changes are not valid.", state);
      return null;
    }
    const built: ValidatedNpcUpdate["changes"] = {};
    let fieldCount = 0;
    const checks: Array<[keyof ValidatedNpcUpdate["changes"], number]> = [
      ["name", PROBE_LIMITS.nameMax],
      ["role", PROBE_LIMITS.roleMax],
      ["summary", PROBE_LIMITS.summaryMax],
      ["appearance", PROBE_LIMITS.appearanceMax],
      ["speech", PROBE_LIMITS.speechMax],
      ["want", PROBE_LIMITS.wantMax],
      ["nextAction", PROBE_LIMITS.nextActionMax],
      ["status", PROBE_LIMITS.statusMax],
    ];
    for (const [key, max] of checks) {
      if (key === "knownToPlayer") continue;
      const value = changes[key];
      if (value === undefined) continue;
      if (!validText(value, max)) {
        const fieldPath = key === "want" || key === "nextAction" ? `${path}.changes.${key}` : path;
        malformed(fieldPath, "The NPC update has an invalid text field.", state);
        return null;
      }
      (built as Record<string, unknown>)[key] = value;
      fieldCount += 1;
    }
    if (
      Object.prototype.hasOwnProperty.call(changes, "knownToPlayer") &&
      changes.knownToPlayer !== undefined
    ) {
      if (typeof changes.knownToPlayer !== "boolean") {
        malformed(path, "Known to player must be a boolean.", state);
        return null;
      }
      built.knownToPlayer = changes.knownToPlayer;
      fieldCount += 1;
    }
    if (fieldCount === 0) {
      malformed(path, "An NPC update needs at least one field.", state);
      return null;
    }
    return { op: "update", id: resolved, changes: built };
  }
  malformed(path, "The NPC operation is not valid.", state);
  return null;
}

function parsePressureOp(
  raw: unknown,
  index: number,
  currentIndex: number,
  path: string,
  state: ValidationState,
): ValidatedChanges["pressures"][number] | null {
  if (!isPlainObject(raw)) {
    malformed(path, "The pressure operation was not an object.", state);
    return null;
  }
  if (raw.op === "create") {
    if (hasProtectedKey(raw, PRESSURE_CREATE_KEYS)) {
      malformed(path, "A pressure operation with a protected field was removed.", state);
      return null;
    }
    if (!state.context.opening) {
      malformed(path, "Pressure creation is allowed only in the opening response.", state);
      return null;
    }
    if (state.acceptedPressureCreates >= 3) {
      malformed(path, "Only three pressures can be created in the opening.", state);
      return null;
    }
    if (raw.ref !== `new:pressure:${index}`) {
      malformed(path, "A pressure create reference must match its response index.", state);
      return null;
    }
    if (
      !validText(raw.name, PROBE_LIMITS.nameMax) ||
      !validText(raw.goal, PROBE_LIMITS.goalMax) ||
      !validText(raw.nextMove, PROBE_LIMITS.nextMoveMax) ||
      !validText(raw.sign, PROBE_LIMITS.signMax) ||
      !validText(raw.consequence, PROBE_LIMITS.consequenceMax)
    ) {
      malformed(path, "The pressure operation has an invalid text field.", state);
      return null;
    }
    let actor: string | undefined;
    if (raw.actor !== undefined) {
      const resolvedActor = resolveOptionalRef("npc", raw.actor, state.stores);
      if (resolvedActor.value !== undefined) actor = resolvedActor.value;
      if (resolvedActor.dropped) {
        state.dropLink(`${path}.actor`, "An unknown optional reference was removed.");
      }
    }
    state.acceptedPressureCreates += 1;
    const id = assignRecordId("pressure", state.context.probeId, currentIndex);
    state.stores.pressure.localRefs.set(raw.ref, id);
    state.stores.pressure.records.set(id, { status: "active" });
    return {
      op: "create",
      id,
      name: raw.name,
      goal: raw.goal,
      nextMove: raw.nextMove,
      sign: raw.sign,
      consequence: raw.consequence,
      ...(actor !== undefined ? { actor } : {}),
    };
  }
  if (raw.op === "update") {
    if (hasProtectedKey(raw, PRESSURE_UPDATE_KEYS)) {
      malformed(path, "A pressure operation with a protected field was removed.", state);
      return null;
    }
    const resolved = resolveRequiredRef("pressure", raw.id, state.stores);
    if (!resolved) {
      malformed(path, "A pressure update target was not found.", state);
      return null;
    }
    const changes = raw.changes;
    if (!isPlainObject(changes) || hasProtectedKey(changes, PRESSURE_CHANGE_KEYS)) {
      malformed(path, "The pressure update changes are not valid.", state);
      return null;
    }
    const built: ValidatedPressureUpdate["changes"] = {};
    let fieldCount = 0;
    const checks: Array<["goal" | "nextMove" | "sign" | "consequence", number]> = [
      ["goal", PROBE_LIMITS.goalMax],
      ["nextMove", PROBE_LIMITS.nextMoveMax],
      ["sign", PROBE_LIMITS.signMax],
      ["consequence", PROBE_LIMITS.consequenceMax],
    ];
    for (const [key, max] of checks) {
      const value = changes[key];
      if (value === undefined) continue;
      if (!validText(value, max)) {
        malformed(path, "The pressure update has an invalid text field.", state);
        return null;
      }
      built[key] = value;
      fieldCount += 1;
    }
    if (changes.status !== undefined) {
      if (
        typeof changes.status !== "string" ||
        !PRESSURE_STATUSES.includes(changes.status as PressureStatus)
      ) {
        malformed(path, "The pressure update status is not valid.", state);
        return null;
      }
      const record = state.stores.pressure.records.get(resolved);
      const current = record?.status ?? "active";
      if (!isAllowedPressureTransition(current, changes.status as PressureStatus)) {
        malformed(path, "This pressure status change is not valid.", state);
        return null;
      }
      record!.status = changes.status;
      built.status = changes.status as PressureStatus;
      fieldCount += 1;
    }
    if (fieldCount === 0) {
      malformed(path, "A pressure update needs at least one field.", state);
      return null;
    }
    return { op: "update", id: resolved, changes: built };
  }
  malformed(path, "The pressure operation is not valid.", state);
  return null;
}

function parseQuestOp(
  raw: unknown,
  index: number,
  currentIndex: number,
  path: string,
  state: ValidationState,
): ValidatedChanges["quests"][number] | null {
  if (!isPlainObject(raw)) {
    malformed(path, "The quest operation was not an object.", state);
    return null;
  }
  if (raw.op === "create") {
    if (hasProtectedKey(raw, QUEST_CREATE_KEYS)) {
      malformed(path, "A quest operation with a protected field was removed.", state);
      return null;
    }
    if (raw.ref !== `new:quest:${index}`) {
      malformed(path, "A quest create reference must match its response index.", state);
      return null;
    }
    if (
      !validText(raw.title, PROBE_LIMITS.questTitleMax) ||
      !validText(raw.objective, PROBE_LIMITS.objectiveMax) ||
      typeof raw.kind !== "string" ||
      !QUEST_KINDS.includes(raw.kind as QuestKind)
    ) {
      malformed(path, "The quest create fields are not valid.", state);
      return null;
    }
    const stakes = optionalText(raw, "stakes", PROBE_LIMITS.stakesMax);
    if (!stakes.ok) {
      malformed(path, "The quest stakes are not valid.", state);
      return null;
    }
    let giver: string | undefined;
    if (raw.giver !== undefined) {
      const resolved = resolveOptionalRef("npc", raw.giver, state.stores);
      if (resolved.value !== undefined) giver = resolved.value;
      if (resolved.dropped) state.dropLink(`${path}.giver`, "An unknown optional reference was removed.");
    }
    let involved: string[] | undefined;
    if (raw.involved !== undefined) {
      if (!Array.isArray(raw.involved)) {
        state.dropLink(`${path}.involved`, "An invalid optional list was removed.");
      } else {
        const resolvedList: string[] = [];
        raw.involved.forEach((entry, entryIndex) => {
          if (!isPlainObject(raw) || entryIndex >= PROBE_LIMITS.involvedMax) {
            state.dropLink(`${path}.involved[${entryIndex}]`, "A list entry over the limit was removed.");
            return;
          }
          const resolved = resolveOptionalRef("npc", entry, state.stores);
          if (resolved.value !== undefined) resolvedList.push(resolved.value);
          else if (resolved.dropped) {
            state.dropLink(`${path}.involved[${entryIndex}]`, "An unknown optional reference was removed.");
          }
        });
        involved = resolvedList;
      }
    }
    let pressureId: string | undefined;
    if (raw.pressureId !== undefined) {
      const resolved = resolveOptionalRef("pressure", raw.pressureId, state.stores);
      if (resolved.value !== undefined) pressureId = resolved.value;
      if (resolved.dropped) {
        state.dropLink(`${path}.pressureId`, "An unknown optional reference was removed.");
      }
    }
    const id = assignRecordId("quest", state.context.probeId, currentIndex);
    state.stores.quest.localRefs.set(raw.ref, id);
    state.stores.quest.records.set(id, { status: raw.kind === "main" ? "active" : "offered" });
    return {
      op: "create",
      id,
      title: raw.title,
      kind: raw.kind as QuestKind,
      objective: raw.objective,
      ...(stakes.value !== undefined ? { stakes: stakes.value } : {}),
      ...(giver !== undefined ? { giver } : {}),
      ...(involved !== undefined ? { involved } : {}),
      ...(pressureId !== undefined ? { pressureId } : {}),
    };
  }
  if (raw.op === "update") {
    if (hasProtectedKey(raw, QUEST_UPDATE_KEYS)) {
      malformed(path, "A quest operation with a protected field was removed.", state);
      return null;
    }
    const resolved = resolveRequiredRef("quest", raw.id, state.stores);
    if (!resolved) {
      malformed(path, "A quest update target was not found.", state);
      return null;
    }
    const changes = raw.changes;
    if (!isPlainObject(changes) || hasProtectedKey(changes, QUEST_CHANGE_KEYS)) {
      malformed(path, "The quest update changes are not valid.", state);
      return null;
    }
    const built: ValidatedQuestUpdate["changes"] = {};
    let fieldCount = 0;
    if (changes.title !== undefined) {
      if (!validText(changes.title, PROBE_LIMITS.questTitleMax)) {
        malformed(path, "The quest title is not valid.", state);
        return null;
      }
      built.title = changes.title;
      fieldCount += 1;
    }
    if (changes.objective !== undefined) {
      if (!validText(changes.objective, PROBE_LIMITS.objectiveMax)) {
        malformed(path, "The quest objective is not valid.", state);
        return null;
      }
      built.objective = changes.objective;
      fieldCount += 1;
    }
    if (changes.stakes !== undefined) {
      if (!validText(changes.stakes, PROBE_LIMITS.stakesMax)) {
        malformed(path, "The quest stakes are not valid.", state);
        return null;
      }
      built.stakes = changes.stakes;
      fieldCount += 1;
    }
    if (changes.status !== undefined) {
      if (typeof changes.status !== "string" || !QUEST_STATUSES.includes(changes.status as QuestStatus)) {
        malformed(path, "The quest update status is not valid.", state);
        return null;
      }
      const record = state.stores.quest.records.get(resolved);
      const current = record?.status ?? "offered";
      if (!isAllowedQuestTransition(current, changes.status as QuestStatus)) {
        malformed(path, "This quest status change is not valid.", state);
        return null;
      }
      record!.status = changes.status;
      built.status = changes.status as QuestStatus;
      fieldCount += 1;
    }
    if (changes.pressureId !== undefined) {
      const link = resolveOptionalRef("pressure", changes.pressureId, state.stores);
      if (link.value !== undefined) {
        built.pressureId = link.value;
        fieldCount += 1;
      } else if (link.dropped) {
        state.dropLink(`${path}.changes.pressureId`, "An unknown optional reference was removed.");
      }
    }
    if (fieldCount === 0) {
      malformed(path, "A quest update needs at least one field.", state);
      return null;
    }
    return { op: "update", id: resolved, changes: built };
  }
  malformed(path, "The quest operation is not valid.", state);
  return null;
}

function parseFactOp(
  raw: unknown,
  currentIndex: number,
  path: string,
  state: ValidationState,
): ValidatedChanges["facts"][number] | null {
  if (!isPlainObject(raw)) {
    malformed(path, "The fact operation was not an object.", state);
    return null;
  }
  if (raw.op === "close") {
    if (hasProtectedKey(raw, FACT_CLOSE_KEYS)) {
      malformed(path, "A fact operation with a protected field was removed.", state);
      return null;
    }
    const resolved = resolveRequiredRef("fact", raw.id, state.stores);
    if (!resolved) {
      malformed(path, "A fact close target was not found.", state);
      return null;
    }
    const record = state.stores.fact.records.get(resolved);
    if ((record?.status ?? "active") !== "active") {
      malformed(path, "A fact that is not active cannot be closed.", state);
      return null;
    }
    record!.status = "closed";
    return { op: "close", id: resolved };
  }
  if (raw.op === "add") {
    if (hasProtectedKey(raw, FACT_ADD_KEYS)) {
      malformed(path, "A fact operation with a protected field was removed.", state);
      return null;
    }
    if (!validText(raw.text, PROBE_LIMITS.factTextMax)) {
      malformed(path, "The fact text is not valid.", state);
      return null;
    }
    if (raw.kind !== undefined) {
      if (typeof raw.kind !== "string" || !FACT_KINDS.includes(raw.kind as FactKind)) {
        malformed(path, "The fact kind is not valid.", state);
        return null;
      }
    }
    let about: string | undefined;
    if (raw.about !== undefined) {
      const resolved = resolveOptionalAnyRef(raw.about, state.stores);
      if (resolved.value !== undefined) about = resolved.value;
      if (resolved.dropped) state.dropLink(`${path}.about`, "An unknown optional reference was removed.");
    }
    const id = assignRecordId("fact", state.context.probeId, currentIndex);
    state.stores.fact.records.set(id, { status: "active" });
    return {
      op: "add",
      id,
      text: raw.text,
      ...(raw.kind !== undefined ? { kind: raw.kind as FactKind } : {}),
      ...(about !== undefined ? { about } : {}),
    };
  }
  malformed(path, "The fact operation is not valid.", state);
  return null;
}

function parseScene(raw: unknown, state: ValidationState): ValidatedSceneChange {
  const fallbackLocation =
    state.context.opening || !state.context.parentSceneLocation
      ? "Location not recorded"
      : state.context.parentSceneLocation;
  let location = fallbackLocation;
  let present: string[] | undefined;
  if (isPlainObject(raw)) {
    if (hasProtectedKey(raw, SCENE_KEYS)) {
      state.drop("records.scene", "A scene with a protected field was removed.");
    } else {
      if (validText(raw.location, PROBE_LIMITS.sceneLocationMax)) {
        location = raw.location;
      } else {
        state.drop("records.scene.location", "The scene location was replaced by the previous location.");
      }
      if (Object.prototype.hasOwnProperty.call(raw, "present") && raw.present !== undefined) {
        if (!Array.isArray(raw.present)) {
          state.dropLink("records.scene.present", "An invalid present list was removed.");
        } else {
          const resolvedList: string[] = [];
          raw.present.forEach((entry, entryIndex) => {
            if (entryIndex >= PROBE_LIMITS.scenePresentMax) {
              state.dropLink(
                `records.scene.present[${entryIndex}]`,
                "A present entry over the limit was removed.",
              );
              return;
            }
            if (entry === PLAYER_REF) {
              resolvedList.push(PLAYER_REF);
              return;
            }
            if (typeof entry === "string") {
              const resolved = resolveOptionalRef("npc", entry, state.stores);
              if (resolved.value !== undefined) {
                resolvedList.push(resolved.value);
                return;
              }
            }
            state.dropLink(
              `records.scene.present[${entryIndex}]`,
              "An unknown present reference was removed.",
            );
          });
          present = resolvedList;
        }
      }
    }
  } else {
    state.drop("records.scene.location", "The scene was not valid, so the previous location was kept.");
  }
  return { location, ...(present !== undefined ? { present } : {}) };
}

export function validateRecordsResponse(
  input: unknown,
  context: RecordsValidationContext,
): RecordsValidationResult {
  if (!isPlainObject(input)) {
    return {
      ok: false,
      value: null,
      formatErrors: [issue("", "records.type", "The Records response must be a JSON object.")],
      semanticErrors: [],
      notices: [],
    };
  }
  const formatErrors: ValidationIssue[] = [];
  for (const key of RECORDS_TOP_LEVEL_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(input, key) || input[key] === undefined) {
      formatErrors.push(issue(key, "records.missing_key", "This top-level key is required."));
    }
  }
  if (formatErrors.length > 0) {
    return { ok: false, value: null, formatErrors, semanticErrors: [], notices: [] };
  }
  const notices: Notice[] = [];
  const drop = (path: string, message: string) => {
    notices.push(makeNotice("records_item_dropped", path, message));
  };
  const dropLink = (path: string, message: string) => {
    notices.push(makeNotice("records_item_dropped", path, message));
  };
  for (const key of Object.keys(input)) {
    if ((RECORDS_TOP_LEVEL_KEYS as readonly string[]).includes(key)) continue;
    drop(`records.${key}`, "An unknown top-level field was removed.");
  }
  let recap = "";
  if (typeof input.recap === "string") {
    recap = codePointsAtMost(input.recap, PROBE_LIMITS.recapMax)
      ? input.recap
      : truncateCodePoints(input.recap, PROBE_LIMITS.recapMax);
  } else {
    drop("records.recap", "The recap was not a string and was cleared.");
  }
  let usedComplication = false;
  if (typeof input.usedComplication === "boolean") {
    usedComplication = input.usedComplication;
  } else {
    drop("records.usedComplication", "Used complication must be true or false.");
  }
  const suggestions: TurnSuggestion[] = [];
  if (!Array.isArray(input.suggestions)) {
    drop("records.suggestions", "Suggestions must be a list.");
  } else {
    input.suggestions.forEach((raw, index) => {
      const path = `records.suggestions[${index}]`;
      if (index >= PROBE_LIMITS.suggestionsMax) {
        drop(path, "An Idea over the limit was removed.");
        return;
      }
      if (!isPlainObject(raw)) {
        drop(path, "The Idea was not an object.");
        return;
      }
      if (
        typeof raw.kind !== "string" ||
        !SUGGESTION_KINDS.includes(raw.kind as TurnSuggestion["kind"]) ||
        !validText(raw.text, PROBE_LIMITS.suggestionTextMax)
      ) {
        drop(path, "The Idea fields are not valid.");
        return;
      }
      suggestions.push({ kind: raw.kind as TurnSuggestion["kind"], text: raw.text });
    });
  }
  let opIndex = 0;
  const nextIndex = () => {
    const value = opIndex;
    opIndex += 1;
    return value;
  };
  const state: ValidationState = {
    context,
    stores: makeKindStores(context),
    notices,
    changes: { npcs: [], quests: [], facts: [], pressures: [] },
    nextIndex,
    drop,
    dropLink,
    acceptedPressureCreates: 0,
    budget: PROBE_LIMITS.opsTotalMax,
  };
  const parseSection = <T>(
    section: "npcs" | "quests" | "facts" | "pressures",
    parse: (raw: unknown, index: number, currentIndex: number, path: string) => T | null,
  ): T[] => {
    const rawList = input[section];
    if (!Array.isArray(rawList)) {
      drop(`records.${section}`, "The records section was not a list.");
      return [];
    }
    const accepted: T[] = [];
    rawList.forEach((raw, index) => {
      const path = `records.${section}[${index}]`;
      if (index >= PROBE_LIMITS.opsPerKindMax) {
        drop(path, "An operation over the kind limit was removed.");
        return;
      }
      const currentIndex = nextIndex();
      if (state.budget <= 0) {
        drop(path, "An operation over the total limit was removed.");
        return;
      }
      state.budget -= 1;
      const parsed = parse(raw, index, currentIndex, path);
      if (parsed !== null) accepted.push(parsed);
    });
    return accepted;
  };
  state.changes.npcs = parseSection("npcs", (raw, index, currentIndex, path) =>
    parseNpcOp(raw, index, currentIndex, path, state),
  );
  state.changes.pressures = parseSection("pressures", (raw, index, currentIndex, path) =>
    parsePressureOp(raw, index, currentIndex, path, state),
  );
  state.changes.quests = parseSection("quests", (raw, index, currentIndex, path) =>
    parseQuestOp(raw, index, currentIndex, path, state),
  );
  state.changes.facts = parseSection("facts", (raw, _index, currentIndex, path) =>
    parseFactOp(raw, currentIndex, path, state),
  );
  state.changes.scene = parseScene(input.scene, state);
  return {
    ok: true,
    value: {
      recap,
      suggestions,
      usedComplication,
      changes: state.changes,
    },
    formatErrors: [],
    semanticErrors: [],
    notices: boundNotices(notices),
  };
}

export function responseRequiresRepair(result: RecordsValidationResult): boolean {
  return !result.ok;
}

// Keep the helper import used for linting of the id pattern when tests build
// fixture references.
export const RECORD_REF_PATTERNS = {
  npc: NPC_ID_PATTERN,
  quest: QUEST_ID_PATTERN,
  pressure: PRESSURE_ID_PATTERN,
  fact: FACT_ID_PATTERN,
  record: RECORD_ID_PATTERN,
  local: LOCAL_REF_PATTERN,
};
