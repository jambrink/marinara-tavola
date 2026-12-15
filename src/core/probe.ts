import { isIntegerInRange, isPlainObject, issue, type ValidationIssue } from "./issues.ts";
import { PLAYER_REF } from "./proof-scene.ts";
import { classifyRefShape } from "./ref-shape.ts";
import { semanticEffectForIssue } from "./semantic-effects.ts";

export const BEAT_KINDS = ["narration", "dialogue", "thought", "whisper"] as const;
export type BeatKind = (typeof BEAT_KINDS)[number];

export const CHOICE_KINDS = ["say", "do", "try"] as const;
export type ChoiceKind = (typeof CHOICE_KINDS)[number];

export const MOVE_ACK_OUTCOMES = ["shown", "changed", "deferred"] as const;
export type MoveAckOutcome = (typeof MOVE_ACK_OUTCOMES)[number];

export const QUEST_KINDS = ["main", "side", "personal"] as const;
export type QuestKind = (typeof QUEST_KINDS)[number];

export const QUEST_STATUSES = ["offered", "active", "resolved", "failed", "abandoned"] as const;
export type QuestStatus = (typeof QUEST_STATUSES)[number];

export const PRESSURE_STATUSES = ["active", "resolved", "dormant"] as const;
export type PressureStatus = (typeof PRESSURE_STATUSES)[number];

export const FACT_KINDS = [
  "promise",
  "debt",
  "injury",
  "condition",
  "possession",
  "revelation",
  "other",
] as const;
export type FactKind = (typeof FACT_KINDS)[number];

export const PROBE_LIMITS = Object.freeze({
  beatsMin: 1,
  beatsMax: 24,
  beatTextMax: 2000,
  speakerMax: 80,
  expressionMax: 40,
  recapMax: 300,
  choicesMax: 4,
  choiceTextMax: 240,
  checkCountMin: 1,
  checkCountMax: 12,
  checkSidesMin: 2,
  checkSidesMax: 100,
  checkTextMax: 300,
  moveIdMax: 120,
  opsPerKindMax: 4,
  opsTotalMax: 12,
  nameMax: 80,
  roleMax: 120,
  summaryMax: 600,
  appearanceMax: 600,
  speechMax: 200,
  wantMax: 300,
  nextActionMax: 300,
  statusMax: 120,
  objectiveMax: 300,
  stakesMax: 300,
  goalMax: 300,
  nextMoveMax: 300,
  signMax: 300,
  consequenceMax: 400,
  factTextMax: 300,
  sceneLocationMax: 200,
  scenePresentMax: 12,
  involvedMax: 8,
  refMax: 200,
});

const PROTECTED_FIELDS = new Set([
  "id",
  "clock",
  "clocks",
  "clockMax",
  "segments",
  "cadence",
  "turnClock",
  "roll",
  "rolls",
  "result",
  "seed",
  "characterId",
]);

export interface ProbeAction {
  kind: ChoiceKind;
  text: string;
}

export interface ValidatedBeat {
  kind: BeatKind;
  speaker?: string;
  text: string;
  expression?: string;
}

export interface ValidatedChoice {
  kind: ChoiceKind;
  text: string;
}

export interface ValidatedCheck {
  count: number;
  sides: number;
  successAt: number;
  costAt: number;
  stake: string;
  onCost: string;
  onMiss: string;
  pressureId?: string;
}

export interface ValidatedMoveAck {
  moveId: string;
  outcome: MoveAckOutcome;
}

export interface ValidatedNpcCreate {
  op: "create";
  id: string;
  name: string;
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
}

export interface ValidatedQuestUpdate {
  op: "update";
  id: string;
  changes: {
    title?: string;
    objective?: string;
    stakes?: string;
    status?: QuestStatus;
  };
}

export interface ValidatedFactAdd {
  op: "add";
  id: string;
  text: string;
  kind?: FactKind;
  about?: string;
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
  facts: ValidatedFactAdd[];
  pressures: Array<ValidatedPressureCreate | ValidatedPressureUpdate>;
  scene?: ValidatedSceneChange;
}

export interface ProbeResponse {
  beats: ValidatedBeat[];
  recap: string;
  choices: ValidatedChoice[];
  check?: ValidatedCheck;
  moveAck?: ValidatedMoveAck;
  changes: ValidatedChanges;
}

export interface ProbeValidationContext {
  probeId: string;
  opening: boolean;
  existing?: {
    npcs?: Record<string, { status?: string }>;
    quests?: Record<string, { status?: string }>;
    pressures?: Record<string, { status?: string }>;
    facts?: Record<string, { status?: string }>;
  };
}

export type ProbeValidationResult =
  | { ok: true; value: ProbeResponse; formatErrors: []; semanticErrors: ValidationIssue[] }
  | { ok: false; value: null; formatErrors: ValidationIssue[]; semanticErrors: ValidationIssue[] };

export type RecordKind = "npc" | "quest" | "pressure" | "fact";

const RECORD_ID_TOKEN = /^[A-Za-z0-9._-]{1,80}$/u;
const LOCAL_REF_PATTERNS: Record<"npc" | "quest" | "pressure", RegExp> = {
  npc: /^new:npc:(?:0|[1-9]\d{0,5})$/u,
  quest: /^new:quest:(?:0|[1-9]\d{0,5})$/u,
  pressure: /^new:pressure:(?:0|[1-9]\d{0,5})$/u,
};

const QUEST_TRANSITIONS: Record<QuestStatus, readonly QuestStatus[]> = {
  offered: ["active", "abandoned"],
  active: ["resolved", "failed", "abandoned"],
  resolved: [],
  failed: [],
  abandoned: [],
};

const PRESSURE_TRANSITIONS: Record<PressureStatus, readonly PressureStatus[]> = {
  active: ["resolved", "dormant"],
  dormant: ["active"],
  resolved: [],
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

interface RawBeat {
  kind: BeatKind;
  text: string;
  speaker?: string;
  expression?: string;
}

interface RawChoice {
  kind: ChoiceKind;
  text: string;
}

interface RawCheck {
  count: number;
  sides: number;
  successAt: number;
  costAt: number;
  stake: string;
  onCost: string;
  onMiss: string;
  pressureId?: string;
}

interface RawMoveAck {
  moveId: string;
  outcome: MoveAckOutcome;
}

interface RawNpcCreate {
  op: "create";
  ref: string;
  name: string;
  role?: string;
  summary?: string;
  appearance?: string;
  speech?: string;
  want?: string;
  nextAction?: string;
  status?: string;
}

interface RawNpcUpdate {
  op: "update";
  id: string;
  changes: {
    name?: string;
    role?: string;
    summary?: string;
    appearance?: string;
    speech?: string;
    want?: string;
    nextAction?: string;
    status?: string;
  };
}

interface RawQuestCreate {
  op: "create";
  ref: string;
  title: string;
  kind: QuestKind;
  objective: string;
  stakes?: string;
  giver?: string;
  involved?: string[];
}

interface RawQuestUpdate {
  op: "update";
  id: string;
  changes: {
    title?: string;
    objective?: string;
    stakes?: string;
    status?: QuestStatus;
  };
}

interface RawFactAdd {
  op: "add";
  text: string;
  kind?: FactKind;
  about?: string;
}

interface RawPressureCreate {
  op: "create";
  ref: string;
  name: string;
  goal: string;
  nextMove: string;
  sign: string;
  consequence: string;
  actor?: string;
}

interface RawPressureUpdate {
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

interface RawScene {
  location: string;
  present?: string[];
}

interface RawProbeResponse {
  beats: RawBeat[];
  recap: string;
  choices: RawChoice[];
  check?: RawCheck;
  moveAck?: RawMoveAck;
  changes: {
    npcs: Array<RawNpcCreate | RawNpcUpdate>;
    quests: Array<RawQuestCreate | RawQuestUpdate>;
    facts: RawFactAdd[];
    pressures: Array<RawPressureCreate | RawPressureUpdate>;
    scene?: RawScene;
  };
}

const TOP_LEVEL_KEYS = ["beats", "recap", "choices", "changes", "check", "moveAck"] as const;
const BEAT_KEYS = ["kind", "speaker", "text", "expression"] as const;
const CHOICE_KEYS = ["kind", "text"] as const;
const CHECK_KEYS = [
  "count",
  "sides",
  "successAt",
  "costAt",
  "stake",
  "onCost",
  "onMiss",
  "pressureId",
] as const;
const MOVE_ACK_KEYS = ["moveId", "outcome"] as const;
const CHANGES_KEYS = ["npcs", "quests", "facts", "pressures", "scene"] as const;
const SCENE_KEYS = ["location", "present"] as const;
const NPC_CREATE_KEYS = [
  "op",
  "ref",
  "name",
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
  "role",
  "summary",
  "appearance",
  "speech",
  "want",
  "nextAction",
  "status",
] as const;
const NPC_UPDATE_KEYS = ["op", "id", "changes"] as const;
const QUEST_CREATE_KEYS = ["op", "ref", "title", "kind", "objective", "stakes", "giver", "involved"] as const;
const QUEST_CHANGE_KEYS = ["title", "objective", "stakes", "status"] as const;
const QUEST_UPDATE_KEYS = ["op", "id", "changes"] as const;
const FACT_ADD_KEYS = ["op", "text", "kind", "about"] as const;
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

class ShapeContext {
  readonly errors: ValidationIssue[] = [];
  readonly extra: ValidationIssue[] = [];

  fail(path: string, code: string, message: string) {
    this.errors.push(issue(path, code, message));
  }

  scanExtra(value: Record<string, unknown>, allowed: readonly string[], path: string) {
    for (const key of Object.keys(value)) {
      if (allowed.includes(key)) continue;
      const fieldPath = path ? `${path}.${key}` : key;
      if (PROTECTED_FIELDS.has(key)) {
        this.extra.push(issue(fieldPath, "protected_field", "The model cannot set this field."));
      } else {
        this.extra.push(
          issue(fieldPath, "unknown_field", "This field is not part of the response contract."),
        );
      }
    }
  }

  requiredString(value: Record<string, unknown>, key: string, path: string): string | undefined {
    const raw = value[key];
    if (typeof raw !== "string") {
      this.fail(path ? `${path}.${key}` : key, "type", "Expected a string.");
      return undefined;
    }
    return raw;
  }

  optionalString(value: Record<string, unknown>, key: string, path: string): string | undefined {
    if (!Object.prototype.hasOwnProperty.call(value, key) || value[key] === undefined) return undefined;
    const raw = value[key];
    if (typeof raw !== "string") {
      this.fail(path ? `${path}.${key}` : key, "type", "Expected a string.");
      return undefined;
    }
    return raw;
  }

  requiredNumber(value: Record<string, unknown>, key: string, path: string): number | undefined {
    const raw = value[key];
    if (typeof raw !== "number" || !Number.isFinite(raw)) {
      this.fail(path ? `${path}.${key}` : key, "type", "Expected a number.");
      return undefined;
    }
    return raw;
  }

  requiredEnum<T extends string>(
    value: Record<string, unknown>,
    key: string,
    allowed: readonly T[],
    path: string,
  ): T | undefined {
    const raw = value[key];
    if (typeof raw !== "string" || !allowed.includes(raw as T)) {
      this.fail(path ? `${path}.${key}` : key, "enum", "Expected one of the listed values.");
      return undefined;
    }
    return raw as T;
  }

  optionalEnum<T extends string>(
    value: Record<string, unknown>,
    key: string,
    allowed: readonly T[],
    path: string,
  ): T | undefined {
    if (!Object.prototype.hasOwnProperty.call(value, key) || value[key] === undefined) return undefined;
    return this.requiredEnum(value, key, allowed, path);
  }

  stringArray(value: Record<string, unknown>, key: string, path: string): string[] | undefined {
    if (!Object.prototype.hasOwnProperty.call(value, key) || value[key] === undefined) return undefined;
    const raw = value[key];
    if (!Array.isArray(raw) || raw.some((entry) => typeof entry !== "string")) {
      this.fail(path ? `${path}.${key}` : key, "type", "Expected an array of strings.");
      return undefined;
    }
    return raw as string[];
  }

  changesObject(value: Record<string, unknown>, path: string): Record<string, unknown> | undefined {
    const raw = value.changes;
    if (!isPlainObject(raw)) {
      this.fail(path ? `${path}.changes` : "changes", "type", "Expected an object.");
      return undefined;
    }
    return raw;
  }
}

function parseOpShape(
  raw: unknown,
  kind: "npcs" | "quests" | "facts" | "pressures",
  path: string,
  ctx: ShapeContext,
):
  | RawNpcCreate
  | RawNpcUpdate
  | RawQuestCreate
  | RawQuestUpdate
  | RawFactAdd
  | RawPressureCreate
  | RawPressureUpdate
  | undefined {
  if (!isPlainObject(raw)) {
    ctx.fail(path, "type", "Expected an operation object.");
    return undefined;
  }
  const op = raw.op;
  if (typeof op !== "string") {
    ctx.fail(`${path}.op`, "type", "Expected an operation name.");
    return undefined;
  }
  if (kind === "npcs") {
    if (op === "create") {
      ctx.scanExtra(raw, NPC_CREATE_KEYS, path);
      const ref = ctx.requiredString(raw, "ref", path);
      const name = ctx.requiredString(raw, "name", path);
      const role = ctx.optionalString(raw, "role", path);
      const summary = ctx.optionalString(raw, "summary", path);
      const appearance = ctx.optionalString(raw, "appearance", path);
      const speech = ctx.optionalString(raw, "speech", path);
      const want = ctx.optionalString(raw, "want", path);
      const nextAction = ctx.optionalString(raw, "nextAction", path);
      const status = ctx.optionalString(raw, "status", path);
      if (!ref || !name) return undefined;
      return {
        op,
        ref,
        name,
        ...(role !== undefined ? { role } : {}),
        ...(summary !== undefined ? { summary } : {}),
        ...(appearance !== undefined ? { appearance } : {}),
        ...(speech !== undefined ? { speech } : {}),
        ...(want !== undefined ? { want } : {}),
        ...(nextAction !== undefined ? { nextAction } : {}),
        ...(status !== undefined ? { status } : {}),
      };
    }
    if (op === "update") {
      ctx.scanExtra(raw, NPC_UPDATE_KEYS, path);
      const id = ctx.requiredString(raw, "id", path);
      const changes = ctx.changesObject(raw, path);
      if (!changes) return undefined;
      ctx.scanExtra(changes, NPC_CHANGE_KEYS, `${path}.changes`);
      const built: RawNpcUpdate["changes"] = {};
      let fieldCount = 0;
      for (const key of NPC_CHANGE_KEYS) {
        const value = ctx.optionalString(changes, key, `${path}.changes`);
        if (value !== undefined) {
          built[key] = value;
          fieldCount += 1;
        }
      }
      if (!id) return undefined;
      if (fieldCount === 0)
        ctx.fail(`${path}.changes`, "empty", "An update needs at least one supported field.");
      return { op, id, changes: built };
    }
    ctx.fail(`${path}.op`, "enum", "Expected create or update.");
    return undefined;
  }
  if (kind === "quests") {
    if (op === "create") {
      ctx.scanExtra(raw, QUEST_CREATE_KEYS, path);
      const ref = ctx.requiredString(raw, "ref", path);
      const title = ctx.requiredString(raw, "title", path);
      const questKind = ctx.requiredEnum(raw, "kind", QUEST_KINDS, path);
      const objective = ctx.requiredString(raw, "objective", path);
      const stakes = ctx.optionalString(raw, "stakes", path);
      const giver = ctx.optionalString(raw, "giver", path);
      const involved = ctx.stringArray(raw, "involved", path);
      if (!ref || !title || !questKind || !objective) return undefined;
      return {
        op,
        ref,
        title,
        kind: questKind,
        objective,
        ...(stakes !== undefined ? { stakes } : {}),
        ...(giver !== undefined ? { giver } : {}),
        ...(involved !== undefined ? { involved } : {}),
      };
    }
    if (op === "update") {
      ctx.scanExtra(raw, QUEST_UPDATE_KEYS, path);
      const id = ctx.requiredString(raw, "id", path);
      const changes = ctx.changesObject(raw, path);
      if (!changes) return undefined;
      ctx.scanExtra(changes, QUEST_CHANGE_KEYS, `${path}.changes`);
      const built: RawQuestUpdate["changes"] = {};
      let fieldCount = 0;
      const title = ctx.optionalString(changes, "title", `${path}.changes`);
      if (title !== undefined) {
        built.title = title;
        fieldCount += 1;
      }
      const objective = ctx.optionalString(changes, "objective", `${path}.changes`);
      if (objective !== undefined) {
        built.objective = objective;
        fieldCount += 1;
      }
      const stakes = ctx.optionalString(changes, "stakes", `${path}.changes`);
      if (stakes !== undefined) {
        built.stakes = stakes;
        fieldCount += 1;
      }
      const status = ctx.optionalEnum(changes, "status", QUEST_STATUSES, `${path}.changes`);
      if (status !== undefined) {
        built.status = status;
        fieldCount += 1;
      }
      if (!id) return undefined;
      if (fieldCount === 0)
        ctx.fail(`${path}.changes`, "empty", "An update needs at least one supported field.");
      return { op, id, changes: built };
    }
    ctx.fail(`${path}.op`, "enum", "Expected create or update.");
    return undefined;
  }
  if (kind === "facts") {
    if (op !== "add") {
      ctx.fail(`${path}.op`, "enum", "Expected add.");
      return undefined;
    }
    ctx.scanExtra(raw, FACT_ADD_KEYS, path);
    const text = ctx.requiredString(raw, "text", path);
    const factKind = ctx.optionalEnum(raw, "kind", FACT_KINDS, path);
    const about = ctx.optionalString(raw, "about", path);
    if (!text) return undefined;
    return {
      op,
      text,
      ...(factKind !== undefined ? { kind: factKind } : {}),
      ...(about !== undefined ? { about } : {}),
    };
  }
  if (op === "create") {
    ctx.scanExtra(raw, PRESSURE_CREATE_KEYS, path);
    const ref = ctx.requiredString(raw, "ref", path);
    const name = ctx.requiredString(raw, "name", path);
    const goal = ctx.requiredString(raw, "goal", path);
    const nextMove = ctx.requiredString(raw, "nextMove", path);
    const sign = ctx.requiredString(raw, "sign", path);
    const consequence = ctx.requiredString(raw, "consequence", path);
    const actor = ctx.optionalString(raw, "actor", path);
    if (!ref || !name || !goal || !nextMove || !sign || !consequence) return undefined;
    return {
      op,
      ref,
      name,
      goal,
      nextMove,
      sign,
      consequence,
      ...(actor !== undefined ? { actor } : {}),
    };
  }
  if (op === "update") {
    ctx.scanExtra(raw, PRESSURE_UPDATE_KEYS, path);
    const id = ctx.requiredString(raw, "id", path);
    const changes = ctx.changesObject(raw, path);
    if (!changes) return undefined;
    ctx.scanExtra(changes, PRESSURE_CHANGE_KEYS, `${path}.changes`);
    const built: RawPressureUpdate["changes"] = {};
    let fieldCount = 0;
    for (const key of ["goal", "nextMove", "sign", "consequence"] as const) {
      const value = ctx.optionalString(changes, key, `${path}.changes`);
      if (value !== undefined) {
        built[key] = value;
        fieldCount += 1;
      }
    }
    const status = ctx.optionalEnum(changes, "status", PRESSURE_STATUSES, `${path}.changes`);
    if (status !== undefined) {
      built.status = status;
      fieldCount += 1;
    }
    if (!id) return undefined;
    if (fieldCount === 0)
      ctx.fail(`${path}.changes`, "empty", "An update needs at least one supported field.");
    return { op, id, changes: built };
  }
  ctx.fail(`${path}.op`, "enum", "Expected create or update.");
  return undefined;
}

function parseProbeShape(
  input: unknown,
): { raw: RawProbeResponse; extra: ValidationIssue[] } | { errors: ValidationIssue[] } {
  const ctx = new ShapeContext();
  if (!isPlainObject(input)) {
    ctx.fail("", "type", "Response must be a JSON object.");
    return { errors: ctx.errors };
  }
  ctx.scanExtra(input, TOP_LEVEL_KEYS, "");
  let beats: RawBeat[] = [];
  if (!Array.isArray(input.beats)) {
    ctx.fail("beats", "type", "Expected an array.");
  } else if (input.beats.length === 0) {
    ctx.fail("beats", "beats.count", "A response needs at least one beat.");
  } else {
    beats = input.beats.flatMap((entry, index) => {
      const path = `beats[${index}]`;
      if (!isPlainObject(entry)) {
        ctx.fail(path, "type", "Expected a beat object.");
        return [];
      }
      ctx.scanExtra(entry, BEAT_KEYS, path);
      const kind = ctx.requiredEnum(entry, "kind", BEAT_KINDS, path);
      const text = ctx.requiredString(entry, "text", path);
      const speaker = ctx.optionalString(entry, "speaker", path);
      const expression = ctx.optionalString(entry, "expression", path);
      if (!kind || text === undefined) return [];
      return [
        {
          kind,
          text,
          ...(speaker !== undefined ? { speaker } : {}),
          ...(expression !== undefined ? { expression } : {}),
        },
      ];
    });
  }
  const recap = ctx.requiredString(input, "recap", "");
  let choices: RawChoice[] = [];
  if (!Array.isArray(input.choices)) {
    ctx.fail("choices", "type", "Expected an array.");
  } else {
    choices = input.choices.flatMap((entry, index) => {
      const path = `choices[${index}]`;
      if (!isPlainObject(entry)) {
        ctx.fail(path, "type", "Expected a choice object.");
        return [];
      }
      ctx.scanExtra(entry, CHOICE_KEYS, path);
      const kind = ctx.requiredEnum(entry, "kind", CHOICE_KINDS, path);
      const text = ctx.requiredString(entry, "text", path);
      if (!kind || text === undefined) return [];
      return [{ kind, text }];
    });
  }
  let check: RawCheck | undefined;
  if (Object.prototype.hasOwnProperty.call(input, "check") && input.check !== undefined) {
    if (!isPlainObject(input.check)) {
      ctx.fail("check", "type", "Expected a check object.");
    } else {
      ctx.scanExtra(input.check, CHECK_KEYS, "check");
      const count = ctx.requiredNumber(input.check, "count", "check");
      const sides = ctx.requiredNumber(input.check, "sides", "check");
      const successAt = ctx.requiredNumber(input.check, "successAt", "check");
      const costAt = ctx.requiredNumber(input.check, "costAt", "check");
      const stake = ctx.requiredString(input.check, "stake", "check");
      const onCost = ctx.requiredString(input.check, "onCost", "check");
      const onMiss = ctx.requiredString(input.check, "onMiss", "check");
      const pressureId = ctx.optionalString(input.check, "pressureId", "check");
      if (
        count !== undefined &&
        sides !== undefined &&
        successAt !== undefined &&
        costAt !== undefined &&
        stake !== undefined &&
        onCost !== undefined &&
        onMiss !== undefined
      ) {
        check = {
          count,
          sides,
          successAt,
          costAt,
          stake,
          onCost,
          onMiss,
          ...(pressureId !== undefined ? { pressureId } : {}),
        };
      }
    }
  }
  let moveAck: RawMoveAck | undefined;
  if (Object.prototype.hasOwnProperty.call(input, "moveAck") && input.moveAck !== undefined) {
    if (!isPlainObject(input.moveAck)) {
      ctx.fail("moveAck", "type", "Expected a moveAck object.");
    } else {
      ctx.scanExtra(input.moveAck, MOVE_ACK_KEYS, "moveAck");
      const moveId = ctx.requiredString(input.moveAck, "moveId", "moveAck");
      const outcome = ctx.requiredEnum(input.moveAck, "outcome", MOVE_ACK_OUTCOMES, "moveAck");
      if (moveId !== undefined && outcome !== undefined) moveAck = { moveId, outcome };
    }
  }
  const changes: RawProbeResponse["changes"] = { npcs: [], quests: [], facts: [], pressures: [] };
  if (!isPlainObject(input.changes)) {
    ctx.fail("changes", "type", "Expected a changes object.");
  } else {
    ctx.scanExtra(input.changes, CHANGES_KEYS, "changes");
    for (const kind of ["npcs", "quests", "facts", "pressures"] as const) {
      if (!Object.prototype.hasOwnProperty.call(input.changes, kind) || input.changes[kind] === undefined)
        continue;
      const value = input.changes[kind];
      if (!Array.isArray(value)) {
        ctx.fail(`changes.${kind}`, "type", "Expected an array.");
        continue;
      }
      const parsed = value.flatMap((entry, index) => {
        const op = parseOpShape(entry, kind, `changes.${kind}[${index}]`, ctx);
        return op ? [op] : [];
      });
      if (kind === "npcs") changes.npcs = parsed as Array<RawNpcCreate | RawNpcUpdate>;
      if (kind === "quests") changes.quests = parsed as Array<RawQuestCreate | RawQuestUpdate>;
      if (kind === "facts") changes.facts = parsed as RawFactAdd[];
      if (kind === "pressures") changes.pressures = parsed as Array<RawPressureCreate | RawPressureUpdate>;
    }
    if (Object.prototype.hasOwnProperty.call(input.changes, "scene") && input.changes.scene !== undefined) {
      if (!isPlainObject(input.changes.scene)) {
        ctx.fail("changes.scene", "type", "Expected a scene object.");
      } else {
        ctx.scanExtra(input.changes.scene, SCENE_KEYS, "changes.scene");
        const location = ctx.requiredString(input.changes.scene, "location", "changes.scene");
        const present = ctx.stringArray(input.changes.scene, "present", "changes.scene");
        if (location !== undefined) {
          changes.scene = { location, ...(present !== undefined ? { present } : {}) };
        }
      }
    }
  }
  if (ctx.errors.length > 0 || recap === undefined) return { errors: ctx.errors };
  return {
    raw: {
      beats,
      recap,
      choices,
      ...(check !== undefined ? { check } : {}),
      ...(moveAck !== undefined ? { moveAck } : {}),
      changes,
    },
    extra: ctx.extra,
  };
}

function bounded(
  value: string,
  min: number,
  max: number,
  path: string,
  code: string,
  errors: ValidationIssue[],
): boolean {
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

function nonBlank(value: string, path: string, code: string, errors: ValidationIssue[]): boolean {
  if (value.trim().length === 0) {
    errors.push(issue(path, `${code}.required`, "The value must not be empty."));
    return false;
  }
  return true;
}

interface KindStore {
  localRefs: Map<string, string>;
  records: Map<string, { status?: string }>;
}

function makeKindStores(
  context: ProbeValidationContext,
): Record<"npc" | "quest" | "pressure" | "fact", KindStore> {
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

function refIssue(path: string, code: string, message: string, rawRef: unknown): ValidationIssue {
  return issue(path, code, message, classifyRefShape(rawRef));
}

function resolveLocal(
  kind: "npc" | "quest" | "pressure",
  rawRef: string,
  path: string,
  stores: Record<"npc" | "quest" | "pressure" | "fact", KindStore>,
  errors: ValidationIssue[],
): string | null {
  if (rawRef.startsWith("new:")) {
    const resolved = stores[kind].localRefs.get(rawRef);
    if (!resolved || !LOCAL_REF_PATTERNS[kind].test(rawRef)) {
      errors.push(
        refIssue(path, "local_ref_unknown", "The response-local reference does not exist.", rawRef),
      );
      return null;
    }
    return resolved;
  }
  if (stores[kind].records.has(rawRef)) return rawRef;
  errors.push(
    refIssue(path, "record_unknown", "The record id does not exist in the campaign state.", rawRef),
  );
  return null;
}

function resolveAnyLocal(
  rawRef: string,
  path: string,
  stores: Record<"npc" | "quest" | "pressure" | "fact", KindStore>,
  errors: ValidationIssue[],
): string | null {
  if (rawRef === PLAYER_REF) return PLAYER_REF;
  if (rawRef.startsWith("new:")) {
    for (const kind of ["npc", "quest", "pressure"] as const) {
      if (LOCAL_REF_PATTERNS[kind].test(rawRef)) {
        return resolveLocal(kind, rawRef, path, stores, errors);
      }
    }
    errors.push(refIssue(path, "local_ref_unknown", "The response-local reference does not exist.", rawRef));
    return null;
  }
  for (const kind of ["npc", "quest", "pressure", "fact"] as const) {
    if (stores[kind].records.has(rawRef)) return rawRef;
  }
  errors.push(
    refIssue(path, "record_unknown", "The record id does not exist in the campaign state.", rawRef),
  );
  return null;
}

function hasExtraAt(extra: ValidationIssue[], prefix: string): boolean {
  return extra.some((entry) => entry.path === prefix || entry.path.startsWith(`${prefix}.`));
}

function validateSemantics(
  raw: RawProbeResponse,
  context: ProbeValidationContext,
  extra: ValidationIssue[],
): { value: ProbeResponse; semanticErrors: ValidationIssue[] } {
  const errors: ValidationIssue[] = [...extra];
  const stores = makeKindStores(context);

  const beats: ValidatedBeat[] = [];
  if (raw.beats.length > PROBE_LIMITS.beatsMax) {
    for (let index = PROBE_LIMITS.beatsMax; index < raw.beats.length; index += 1) {
      errors.push(issue(`beats[${index}]`, "beats.count", "A response can have at most 24 beats."));
    }
  }
  for (const [index, beat] of raw.beats.slice(0, PROBE_LIMITS.beatsMax).entries()) {
    const path = `beats[${index}]`;
    let valid = true;
    if (!nonBlank(beat.text, `${path}.text`, "beat.text", errors)) valid = false;
    if (!bounded(beat.text, 1, PROBE_LIMITS.beatTextMax, `${path}.text`, "beat.text", errors)) valid = false;
    if (beat.speaker !== undefined) {
      if (!nonBlank(beat.speaker, `${path}.speaker`, "beat.speaker", errors)) valid = false;
      if (!bounded(beat.speaker, 1, PROBE_LIMITS.speakerMax, `${path}.speaker`, "beat.speaker", errors))
        valid = false;
    }
    if (beat.expression !== undefined) {
      if (
        !bounded(
          beat.expression,
          1,
          PROBE_LIMITS.expressionMax,
          `${path}.expression`,
          "beat.expression",
          errors,
        )
      ) {
        valid = false;
      }
    }
    if (valid) {
      beats.push({
        kind: beat.kind,
        ...(beat.speaker !== undefined ? { speaker: beat.speaker } : {}),
        text: beat.text,
        ...(beat.expression !== undefined ? { expression: beat.expression } : {}),
      });
    }
  }

  if (raw.beats.length > 0 && beats.length === 0) {
    errors.push(issue("beats", "semantic_invalid", "The response has no valid beats."));
  }

  let recap = raw.recap;
  if (
    !nonBlank(recap, "recap", "recap", errors) ||
    !bounded(recap, 1, PROBE_LIMITS.recapMax, "recap", "recap", errors)
  ) {
    recap = "";
  }

  const choices: ValidatedChoice[] = [];
  if (raw.choices.length > PROBE_LIMITS.choicesMax) {
    for (let index = PROBE_LIMITS.choicesMax; index < raw.choices.length; index += 1) {
      errors.push(issue(`choices[${index}]`, "choices.count", "A response can offer at most 4 choices."));
    }
  }
  for (const [index, choice] of raw.choices.slice(0, PROBE_LIMITS.choicesMax).entries()) {
    const path = `choices[${index}]`;
    let valid = true;
    if (!nonBlank(choice.text, `${path}.text`, "choice.text", errors)) valid = false;
    if (!bounded(choice.text, 1, PROBE_LIMITS.choiceTextMax, `${path}.text`, "choice.text", errors))
      valid = false;
    if (valid) choices.push({ kind: choice.kind, text: choice.text });
  }

  let check: ValidatedCheck | undefined;
  if (raw.check) {
    const value = raw.check;
    const path = "check";
    let valid = true;
    const integerChecks: Array<[number, number, number, string]> = [
      [value.count, PROBE_LIMITS.checkCountMin, PROBE_LIMITS.checkCountMax, "count"],
      [value.sides, PROBE_LIMITS.checkSidesMin, PROBE_LIMITS.checkSidesMax, "sides"],
    ];
    for (const [number, min, max, key] of integerChecks) {
      if (!isIntegerInRange(number, min, max)) {
        errors.push(issue(`${path}.${key}`, `check.${key}`, "The value is outside the allowed range."));
        valid = false;
      }
    }
    for (const key of ["successAt", "costAt"] as const) {
      if (!Number.isInteger(value[key]) || value[key] < 1) {
        errors.push(issue(`${path}.${key}`, `check.${key}`, "The threshold must be a positive integer."));
        valid = false;
      }
    }
    for (const key of ["stake", "onCost", "onMiss"] as const) {
      if (!nonBlank(value[key], `${path}.${key}`, `check.${key}`, errors)) valid = false;
      if (!bounded(value[key], 1, PROBE_LIMITS.checkTextMax, `${path}.${key}`, `check.${key}`, errors))
        valid = false;
    }
    if (
      valid &&
      !(
        Number.isInteger(value.count) &&
        Number.isInteger(value.sides) &&
        Number.isInteger(value.costAt) &&
        Number.isInteger(value.successAt) &&
        value.count < value.costAt &&
        value.costAt < value.successAt &&
        value.successAt <= value.count * value.sides
      )
    ) {
      errors.push(
        issue(
          path,
          "check.thresholds",
          "Thresholds must satisfy count < costAt < successAt <= count * sides.",
        ),
      );
      valid = false;
    }
    if (valid) {
      check = {
        count: value.count,
        sides: value.sides,
        successAt: value.successAt,
        costAt: value.costAt,
        stake: value.stake,
        onCost: value.onCost,
        onMiss: value.onMiss,
      };
    }
  }

  let moveAck: ValidatedMoveAck | undefined;
  if (raw.moveAck) {
    let valid = true;
    if (!nonBlank(raw.moveAck.moveId, "moveAck.moveId", "moveAck.moveId", errors)) valid = false;
    if (!bounded(raw.moveAck.moveId, 1, PROBE_LIMITS.moveIdMax, "moveAck.moveId", "moveAck.moveId", errors)) {
      valid = false;
    }
    if (valid) moveAck = { moveId: raw.moveAck.moveId, outcome: raw.moveAck.outcome };
  }

  for (const kind of ["npcs", "quests", "facts", "pressures"] as const) {
    const list = raw.changes[kind];
    if (list.length > PROBE_LIMITS.opsPerKindMax) {
      for (let index = PROBE_LIMITS.opsPerKindMax; index < list.length; index += 1) {
        errors.push(
          issue(
            `changes.${kind}[${index}]`,
            "changes.kind_limit",
            "A response can change at most 4 records of one kind.",
          ),
        );
      }
    }
  }
  const npcs = raw.changes.npcs.slice(0, PROBE_LIMITS.opsPerKindMax);
  const quests = raw.changes.quests.slice(0, PROBE_LIMITS.opsPerKindMax);
  const facts = raw.changes.facts.slice(0, PROBE_LIMITS.opsPerKindMax);
  const pressures = raw.changes.pressures.slice(0, PROBE_LIMITS.opsPerKindMax);

  let budget = PROBE_LIMITS.opsTotalMax;
  let opIndex = 0;
  const nextIndex = () => {
    const value = opIndex;
    opIndex += 1;
    return value;
  };

  const validatedChanges: ValidatedChanges = { npcs: [], quests: [], facts: [], pressures: [] };

  for (const [index, op] of npcs.entries()) {
    const path = `changes.npcs[${index}]`;
    const currentIndex = nextIndex();
    if (budget <= 0) {
      errors.push(issue(path, "changes.total_limit", "A response can contain at most 12 changes."));
      continue;
    }
    budget -= 1;
    if (hasExtraAt(extra, path)) continue;
    if (op.op === "create") {
      if (!LOCAL_REF_PATTERNS.npc.test(op.ref)) {
        errors.push(
          refIssue(`${path}.ref`, "ref.invalid", "An NPC reference must look like new:npc:0.", op.ref),
        );
        continue;
      }
      if (stores.npc.localRefs.has(op.ref)) {
        errors.push(
          refIssue(`${path}.ref`, "ref.duplicate", "Each response-local reference is used once.", op.ref),
        );
        continue;
      }
      let valid = true;
      const checks: Array<[string | undefined, string, number, number, string, boolean]> = [
        [op.name, "name", 1, PROBE_LIMITS.nameMax, "npc.name", true],
        [op.role, "role", 1, PROBE_LIMITS.roleMax, "npc.role", false],
        [op.summary, "summary", 1, PROBE_LIMITS.summaryMax, "npc.summary", false],
        [op.appearance, "appearance", 1, PROBE_LIMITS.appearanceMax, "npc.appearance", false],
        [op.speech, "speech", 1, PROBE_LIMITS.speechMax, "npc.speech", false],
        [op.want, "want", 1, PROBE_LIMITS.wantMax, "npc.want", false],
        [op.nextAction, "nextAction", 1, PROBE_LIMITS.nextActionMax, "npc.nextAction", false],
        [op.status, "status", 1, PROBE_LIMITS.statusMax, "npc.status", false],
      ];
      for (const [value, key, min, max, code, required] of checks) {
        if (value === undefined) continue;
        if (required || value.trim().length > 0) {
          if (!nonBlank(value, `${path}.${key}`, code, errors)) valid = false;
        }
        if (!bounded(value, min, max, `${path}.${key}`, code, errors)) valid = false;
      }
      if (!valid) continue;
      const id = assignRecordId("npc", context.probeId, currentIndex);
      stores.npc.localRefs.set(op.ref, id);
      stores.npc.records.set(id, {});
      validatedChanges.npcs.push({
        op: "create",
        id,
        name: op.name,
        ...(op.role !== undefined ? { role: op.role } : {}),
        ...(op.summary !== undefined ? { summary: op.summary } : {}),
        ...(op.appearance !== undefined ? { appearance: op.appearance } : {}),
        ...(op.speech !== undefined ? { speech: op.speech } : {}),
        ...(op.want !== undefined ? { want: op.want } : {}),
        ...(op.nextAction !== undefined ? { nextAction: op.nextAction } : {}),
        ...(op.status !== undefined ? { status: op.status } : {}),
      });
    } else {
      const resolved = resolveLocal("npc", op.id, `${path}.id`, stores, errors);
      if (!resolved) continue;
      let valid = true;
      const built: ValidatedNpcUpdate["changes"] = {};
      const checks: Array<[keyof ValidatedNpcUpdate["changes"], string, number]> = [
        ["name", "npc.name", PROBE_LIMITS.nameMax],
        ["role", "npc.role", PROBE_LIMITS.roleMax],
        ["summary", "npc.summary", PROBE_LIMITS.summaryMax],
        ["appearance", "npc.appearance", PROBE_LIMITS.appearanceMax],
        ["speech", "npc.speech", PROBE_LIMITS.speechMax],
        ["want", "npc.want", PROBE_LIMITS.wantMax],
        ["nextAction", "npc.nextAction", PROBE_LIMITS.nextActionMax],
        ["status", "npc.status", PROBE_LIMITS.statusMax],
      ];
      for (const [key, code, max] of checks) {
        const value = op.changes[key];
        if (value === undefined) continue;
        if (!nonBlank(value, `${path}.changes.${key}`, code, errors)) valid = false;
        if (!bounded(value, 1, max, `${path}.changes.${key}`, code, errors)) valid = false;
        built[key] = value;
      }
      if (!valid) continue;
      validatedChanges.npcs.push({ op: "update", id: resolved, changes: built });
    }
  }

  for (const [index, op] of quests.entries()) {
    const path = `changes.quests[${index}]`;
    const currentIndex = nextIndex();
    if (budget <= 0) {
      errors.push(issue(path, "changes.total_limit", "A response can contain at most 12 changes."));
      continue;
    }
    budget -= 1;
    if (hasExtraAt(extra, path)) continue;
    if (op.op === "create") {
      if (!LOCAL_REF_PATTERNS.quest.test(op.ref)) {
        errors.push(
          refIssue(`${path}.ref`, "ref.invalid", "A quest reference must look like new:quest:0.", op.ref),
        );
        continue;
      }
      if (stores.quest.localRefs.has(op.ref)) {
        errors.push(
          refIssue(`${path}.ref`, "ref.duplicate", "Each response-local reference is used once.", op.ref),
        );
        continue;
      }
      let valid = true;
      if (!nonBlank(op.title, `${path}.title`, "quest.title", errors)) valid = false;
      if (!bounded(op.title, 1, 120, `${path}.title`, "quest.title", errors)) valid = false;
      if (!nonBlank(op.objective, `${path}.objective`, "quest.objective", errors)) valid = false;
      if (
        !bounded(op.objective, 1, PROBE_LIMITS.objectiveMax, `${path}.objective`, "quest.objective", errors)
      ) {
        valid = false;
      }
      if (op.stakes !== undefined) {
        if (!bounded(op.stakes, 1, PROBE_LIMITS.stakesMax, `${path}.stakes`, "quest.stakes", errors))
          valid = false;
      }
      let giver: string | undefined;
      if (op.giver !== undefined) {
        const resolved = resolveLocal("npc", op.giver, `${path}.giver`, stores, errors);
        if (!resolved) valid = false;
        else giver = resolved;
      }
      let involved: string[] | undefined;
      if (op.involved !== undefined) {
        if (op.involved.length > PROBE_LIMITS.involvedMax) {
          errors.push(
            issue(`${path}.involved`, "quest.involved_limit", "A quest can involve at most 8 NPCs."),
          );
          valid = false;
        }
        const resolvedList: string[] = [];
        for (const [refIndex, ref] of op.involved.slice(0, PROBE_LIMITS.involvedMax).entries()) {
          const resolved = resolveLocal("npc", ref, `${path}.involved[${refIndex}]`, stores, errors);
          if (!resolved) valid = false;
          else resolvedList.push(resolved);
        }
        involved = resolvedList;
      }
      if (!valid) continue;
      const id = assignRecordId("quest", context.probeId, currentIndex);
      stores.quest.localRefs.set(op.ref, id);
      stores.quest.records.set(id, { status: "offered" });
      validatedChanges.quests.push({
        op: "create",
        id,
        title: op.title,
        kind: op.kind,
        objective: op.objective,
        ...(op.stakes !== undefined ? { stakes: op.stakes } : {}),
        ...(giver !== undefined ? { giver } : {}),
        ...(involved !== undefined ? { involved } : {}),
      });
    } else {
      const resolved = resolveLocal("quest", op.id, `${path}.id`, stores, errors);
      if (!resolved) continue;
      let valid = true;
      const built: ValidatedQuestUpdate["changes"] = {};
      if (op.changes.title !== undefined) {
        if (!nonBlank(op.changes.title, `${path}.changes.title`, "quest.title", errors)) valid = false;
        if (!bounded(op.changes.title, 1, 120, `${path}.changes.title`, "quest.title", errors)) valid = false;
        built.title = op.changes.title;
      }
      if (op.changes.objective !== undefined) {
        if (!nonBlank(op.changes.objective, `${path}.changes.objective`, "quest.objective", errors))
          valid = false;
        if (
          !bounded(
            op.changes.objective,
            1,
            PROBE_LIMITS.objectiveMax,
            `${path}.changes.objective`,
            "quest.objective",
            errors,
          )
        ) {
          valid = false;
        }
        built.objective = op.changes.objective;
      }
      if (op.changes.stakes !== undefined) {
        if (
          !bounded(
            op.changes.stakes,
            1,
            PROBE_LIMITS.stakesMax,
            `${path}.changes.stakes`,
            "quest.stakes",
            errors,
          )
        ) {
          valid = false;
        }
        built.stakes = op.changes.stakes;
      }
      if (op.changes.status !== undefined) {
        const record = stores.quest.records.get(resolved);
        const current = (record?.status ?? "offered") as QuestStatus;
        const next = op.changes.status;
        if (next !== current && !QUEST_TRANSITIONS[current]?.includes(next)) {
          errors.push(
            issue(`${path}.changes.status`, "invalid_transition", "This quest status change is not valid."),
          );
          valid = false;
        }
        built.status = next;
      }
      if (!valid) continue;
      if (built.status !== undefined) {
        const record = stores.quest.records.get(resolved);
        if (record) record.status = built.status;
      }
      validatedChanges.quests.push({ op: "update", id: resolved, changes: built });
    }
  }

  for (const [index, op] of facts.entries()) {
    const path = `changes.facts[${index}]`;
    const currentIndex = nextIndex();
    if (budget <= 0) {
      errors.push(issue(path, "changes.total_limit", "A response can contain at most 12 changes."));
      continue;
    }
    budget -= 1;
    if (hasExtraAt(extra, path)) continue;
    let valid = true;
    if (!nonBlank(op.text, `${path}.text`, "fact.text", errors)) valid = false;
    if (!bounded(op.text, 1, PROBE_LIMITS.factTextMax, `${path}.text`, "fact.text", errors)) valid = false;
    let about: string | undefined;
    if (op.about !== undefined) {
      const resolved = resolveAnyLocal(op.about, `${path}.about`, stores, errors);
      if (!resolved) valid = false;
      else about = resolved;
    }
    if (!valid) continue;
    const id = assignRecordId("fact", context.probeId, currentIndex);
    validatedChanges.facts.push({
      op: "add",
      id,
      text: op.text,
      ...(op.kind !== undefined ? { kind: op.kind } : {}),
      ...(about !== undefined ? { about } : {}),
    });
  }

  for (const [index, op] of pressures.entries()) {
    const path = `changes.pressures[${index}]`;
    const currentIndex = nextIndex();
    if (budget <= 0) {
      errors.push(issue(path, "changes.total_limit", "A response can contain at most 12 changes."));
      continue;
    }
    budget -= 1;
    if (hasExtraAt(extra, path)) continue;
    if (op.op === "create") {
      if (!context.opening) {
        errors.push(
          issue(path, "pressure.opening_only", "A pressure can only be created in the opening response."),
        );
        continue;
      }
      if (!LOCAL_REF_PATTERNS.pressure.test(op.ref)) {
        errors.push(
          refIssue(
            `${path}.ref`,
            "ref.invalid",
            "A pressure reference must look like new:pressure:0.",
            op.ref,
          ),
        );
        continue;
      }
      if (stores.pressure.localRefs.has(op.ref)) {
        errors.push(
          refIssue(`${path}.ref`, "ref.duplicate", "Each response-local reference is used once.", op.ref),
        );
        continue;
      }
      let valid = true;
      const checks: Array<[string, string, number]> = [
        [op.name, "name", PROBE_LIMITS.nameMax],
        [op.goal, "goal", PROBE_LIMITS.goalMax],
        [op.nextMove, "nextMove", PROBE_LIMITS.nextMoveMax],
        [op.sign, "sign", PROBE_LIMITS.signMax],
        [op.consequence, "consequence", PROBE_LIMITS.consequenceMax],
      ];
      for (const [value, key, max] of checks) {
        if (!nonBlank(value, `${path}.${key}`, `pressure.${key}`, errors)) valid = false;
        if (!bounded(value, 1, max, `${path}.${key}`, `pressure.${key}`, errors)) valid = false;
      }
      let actor: string | undefined;
      if (op.actor !== undefined) {
        const resolved = resolveLocal("npc", op.actor, `${path}.actor`, stores, errors);
        if (!resolved) valid = false;
        else actor = resolved;
      }
      if (!valid) continue;
      const id = assignRecordId("pressure", context.probeId, currentIndex);
      stores.pressure.localRefs.set(op.ref, id);
      stores.pressure.records.set(id, { status: "active" });
      validatedChanges.pressures.push({
        op: "create",
        id,
        name: op.name,
        goal: op.goal,
        nextMove: op.nextMove,
        sign: op.sign,
        consequence: op.consequence,
        ...(actor !== undefined ? { actor } : {}),
      });
    } else {
      const resolved = resolveLocal("pressure", op.id, `${path}.id`, stores, errors);
      if (!resolved) continue;
      let valid = true;
      const built: ValidatedPressureUpdate["changes"] = {};
      const checks: Array<[keyof ValidatedPressureUpdate["changes"], string, number]> = [
        ["goal", "pressure.goal", PROBE_LIMITS.goalMax],
        ["nextMove", "pressure.nextMove", PROBE_LIMITS.nextMoveMax],
        ["sign", "pressure.sign", PROBE_LIMITS.signMax],
        ["consequence", "pressure.consequence", PROBE_LIMITS.consequenceMax],
      ];
      for (const [key, code, max] of checks) {
        const value = op.changes[key];
        if (value === undefined) continue;
        if (!nonBlank(value, `${path}.changes.${key}`, code, errors)) valid = false;
        if (!bounded(value, 1, max, `${path}.changes.${key}`, code, errors)) valid = false;
        (built as Record<string, string>)[key] = value;
      }
      if (op.changes.status !== undefined) {
        const record = stores.pressure.records.get(resolved);
        const current = (record?.status ?? "active") as PressureStatus;
        const next = op.changes.status;
        if (next !== current && !PRESSURE_TRANSITIONS[current]?.includes(next)) {
          errors.push(
            issue(
              `${path}.changes.status`,
              "invalid_transition",
              "This pressure status change is not valid.",
            ),
          );
          valid = false;
        }
        built.status = next;
      }
      if (!valid) continue;
      if (built.status !== undefined) {
        const record = stores.pressure.records.get(resolved);
        if (record) record.status = built.status;
      }
      validatedChanges.pressures.push({ op: "update", id: resolved, changes: built });
    }
  }

  if (raw.changes.scene) {
    const path = "changes.scene";
    if (budget <= 0) {
      errors.push(issue(path, "changes.total_limit", "A response can contain at most 12 changes."));
    } else {
      budget -= 1;
      if (!hasExtraAt(extra, path)) {
        let valid = true;
        if (!nonBlank(raw.changes.scene.location, `${path}.location`, "scene.location", errors))
          valid = false;
        if (
          !bounded(
            raw.changes.scene.location,
            1,
            PROBE_LIMITS.sceneLocationMax,
            `${path}.location`,
            "scene.location",
            errors,
          )
        ) {
          valid = false;
        }
        const present: string[] = [];
        if (raw.changes.scene.present !== undefined) {
          if (raw.changes.scene.present.length > PROBE_LIMITS.scenePresentMax) {
            errors.push(issue(`${path}.present`, "scene.present_limit", "A scene can list at most 12 NPCs."));
            valid = false;
          }
          for (const [refIndex, ref] of raw.changes.scene.present
            .slice(0, PROBE_LIMITS.scenePresentMax)
            .entries()) {
            if (ref === PLAYER_REF) {
              present.push(PLAYER_REF);
              continue;
            }
            const resolved = resolveLocal("npc", ref, `${path}.present[${refIndex}]`, stores, errors);
            if (!resolved) valid = false;
            else present.push(resolved);
          }
        }
        if (valid) {
          validatedChanges.scene = {
            location: raw.changes.scene.location,
            ...(raw.changes.scene.present !== undefined ? { present } : {}),
          };
        }
      }
    }
  }

  if (check && raw.check?.pressureId !== undefined) {
    const resolved = resolveLocal("pressure", raw.check.pressureId, "check.pressureId", stores, errors);
    if (resolved) check.pressureId = resolved;
    else check = undefined;
  }

  return {
    value: {
      beats,
      recap,
      choices,
      ...(check !== undefined ? { check } : {}),
      ...(moveAck !== undefined ? { moveAck } : {}),
      changes: validatedChanges,
    },
    semanticErrors: errors.map((entry) => {
      const semanticEffect = semanticEffectForIssue(entry.path, entry.code);
      return {
        ...entry,
        refShape: entry.refShape ?? ("other" as const),
        effect: semanticEffect.effect,
        itemKind: semanticEffect.itemKind,
      };
    }),
  };
}

export function validateProbeResponse(
  input: unknown,
  context: ProbeValidationContext,
): ProbeValidationResult {
  const shape = parseProbeShape(input);
  if ("errors" in shape) {
    return { ok: false, value: null, formatErrors: shape.errors, semanticErrors: [] };
  }
  const semantic = validateSemantics(shape.raw, context, shape.extra);
  return { ok: true, value: semantic.value, formatErrors: [], semanticErrors: semantic.semanticErrors };
}
