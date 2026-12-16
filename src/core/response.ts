import { isIntegerInRange, isPlainObject, issue, type ValidationIssue } from "./issues.ts";
import {
  BEAT_KINDS,
  CHOICE_KINDS,
  FACT_KINDS,
  MOVE_ACK_OUTCOMES,
  PRESSURE_STATUSES,
  PROBE_LIMITS,
  PROTECTED_FIELDS,
  QUEST_KINDS,
  QUEST_STATUSES,
  type BeatKind,
  type ChoiceKind,
  type FactKind,
  type MoveAckOutcome,
  type PressureStatus,
  type QuestKind,
  type QuestStatus,
} from "./limits.ts";
import { makeNotice, boundNotices, type Notice } from "./notices.ts";
import { validateCheckOffer, type CheckOffer } from "./check.ts";
import { PLAYER_REF } from "./proof-scene.ts";
import { classifyRefShape } from "./ref-shape.ts";
import { semanticEffectForIssue } from "./semantic-effects.ts";
import { truncateCodePoints } from "./canonical.ts";
import { isAllowedPressureTransition, isAllowedQuestTransition } from "./transitions.ts";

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

export type ValidatedCheck = CheckOffer;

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

export interface ProbeResponse {
  beats: ValidatedBeat[];
  recap: string;
  choices: ValidatedChoice[];
  check?: ValidatedCheck;
  moveAck?: ValidatedMoveAck;
  changes: ValidatedChanges;
}

export type RecordKind = "npc" | "quest" | "pressure" | "fact";

export interface ExistingRecords {
  npcs?: Record<string, { status?: string }>;
  quests?: Record<string, { status?: string }>;
  pressures?: Record<string, { status?: string }>;
  facts?: Record<string, { status?: string }>;
}

export type ResponseTurnKind = "opening" | "act" | "correction" | "roll" | "back_off";
export type CheckPolicy = "opening" | "optional" | "required" | "drop";

export interface ProbeValidationContext {
  probeId: string;
  opening: boolean;
  existing?: ExistingRecords;
  actionKind?: ChoiceKind;
  // The exact move id delivered to this model Turn, or null when no move was
  // delivered. A moveAck must name this id to be accepted.
  deliveredMoveId?: string | null;
  // The turn kind controls check policy for resolving turns.
  turnKind?: ResponseTurnKind;
  // A copied target check satisfies the Try check requirement on regeneration.
  copiedCheckSatisfied?: boolean;
}

export function checkPolicyForContext(context: ProbeValidationContext): CheckPolicy {
  if (context.opening || context.turnKind === "opening") return "opening";
  if (context.turnKind === "roll" || context.turnKind === "back_off") return "drop";
  if (context.actionKind === "try") return context.copiedCheckSatisfied === true ? "optional" : "required";
  return "optional";
}

export type ProbeValidationResult =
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

export interface ResponseSemanticFailure {
  code: "zero_valid_beats" | "try_check_required";
  path: string;
  message: string;
}

const RECORD_ID_TOKEN = /^[A-Za-z0-9._-]{1,80}$/u;
const LOCAL_REF_PATTERNS: Record<"npc" | "quest" | "pressure", RegExp> = {
  npc: /^new:npc:(?:0|[1-9]\d{0,5})$/u,
  quest: /^new:quest:(?:0|[1-9]\d{0,5})$/u,
  pressure: /^new:pressure:(?:0|[1-9]\d{0,5})$/u,
};

// Status transition tables live in transitions.ts.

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
  changes: Record<string, unknown>;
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
  pressureId?: string;
}

interface RawQuestUpdate {
  op: "update";
  id: string;
  changes: Record<string, unknown>;
}

interface RawFactAdd {
  op: "add";
  text: string;
  kind?: FactKind;
  about?: string;
}

interface RawFactClose {
  op: "close";
  id: string;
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
  changes: Record<string, unknown>;
}

interface RawScene {
  location: string;
  present?: string[];
}

interface RawProbeResponse {
  beats: RawBeat[];
  recap: string;
  choices: RawChoice[];
  check?: Record<string, unknown>;
  moveAck?: Record<string, unknown>;
  changes: {
    npcs: Array<RawNpcCreate | RawNpcUpdate>;
    quests: Array<RawQuestCreate | RawQuestUpdate>;
    facts: Array<RawFactAdd | RawFactClose>;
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

class ShapeContext {
  readonly errors: ValidationIssue[] = [];
  readonly soft: ValidationIssue[] = [];
  readonly notices: Notice[] = [];

  fail(path: string, code: string, message: string) {
    this.errors.push(issue(path, code, message));
  }

  recover(path: string, code: string, message: string, refShape?: ValidationIssue["refShape"]) {
    this.soft.push(issue(path, code, message, refShape));
  }

  notify(code: string, path: string, message: string) {
    this.notices.push(makeNotice(code, path, message));
  }

  scanFields(value: Record<string, unknown>, allowed: readonly string[], path: string, operation: boolean) {
    for (const key of Object.keys(value)) {
      if (allowed.includes(key)) continue;
      const fieldPath = path ? `${path}.${key}` : key;
      if (PROTECTED_FIELDS.has(key)) {
        this.recover(fieldPath, "protected_field", "The model cannot set this field.");
        this.notify("protected_field_rejected", fieldPath, "A protected field was rejected.");
      } else {
        this.recover(
          fieldPath,
          operation ? "operation_field_dropped" : "unknown_field",
          "This field is not part of the response contract.",
        );
        this.notify("unknown_field_dropped", fieldPath, "An unknown field was removed.");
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

  lenientStringArray(value: Record<string, unknown>, key: string, path: string): string[] | undefined {
    if (!Object.prototype.hasOwnProperty.call(value, key) || value[key] === undefined) return undefined;
    const raw = value[key];
    if (!Array.isArray(raw)) {
      this.fail(path ? `${path}.${key}` : key, "type", "Expected an array of strings.");
      return undefined;
    }
    const result: string[] = [];
    raw.forEach((entry, index) => {
      const entryPath = `${path ? `${path}.` : ""}${key}[${index}]`;
      if (typeof entry !== "string") {
        this.recover(
          entryPath,
          "optional_entry_dropped",
          "An invalid list entry was removed.",
          classifyRefShape(entry),
        );
        this.notify("array_entry_dropped", entryPath, "An invalid list entry was removed.");
        return;
      }
      result.push(entry);
    });
    return result;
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
  | RawFactClose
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
      ctx.scanFields(raw, NPC_CREATE_KEYS, path, true);
      const ref = ctx.requiredString(raw, "ref", path);
      const name = ctx.requiredString(raw, "name", path);
      const role = ctx.optionalString(raw, "role", path);
      const summary = ctx.optionalString(raw, "summary", path);
      const appearance = ctx.optionalString(raw, "appearance", path);
      const speech = ctx.optionalString(raw, "speech", path);
      const want = ctx.optionalString(raw, "want", path);
      const nextAction = ctx.optionalString(raw, "nextAction", path);
      const status = ctx.optionalString(raw, "status", path);
      if (ref === undefined || name === undefined) return undefined;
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
      ctx.scanFields(raw, NPC_UPDATE_KEYS, path, true);
      const id = ctx.requiredString(raw, "id", path);
      const changes = ctx.changesObject(raw, path);
      if (id === undefined || !changes) return undefined;
      ctx.scanFields(changes, NPC_CHANGE_KEYS, `${path}.changes`, true);
      const built: Record<string, unknown> = {};
      for (const key of NPC_CHANGE_KEYS) {
        const value = ctx.optionalString(changes, key, `${path}.changes`);
        if (value !== undefined) built[key] = value;
      }
      return { op, id, changes: built };
    }
    ctx.fail(`${path}.op`, "enum", "Expected create or update.");
    return undefined;
  }
  if (kind === "quests") {
    if (op === "create") {
      ctx.scanFields(raw, QUEST_CREATE_KEYS, path, true);
      const ref = ctx.requiredString(raw, "ref", path);
      const title = ctx.requiredString(raw, "title", path);
      const questKind = ctx.requiredEnum(raw, "kind", QUEST_KINDS, path);
      const objective = ctx.requiredString(raw, "objective", path);
      const stakes = ctx.optionalString(raw, "stakes", path);
      const giver = ctx.optionalString(raw, "giver", path);
      const involved = ctx.lenientStringArray(raw, "involved", path);
      const pressureId = ctx.optionalString(raw, "pressureId", path);
      if (ref === undefined || title === undefined || questKind === undefined || objective === undefined) {
        return undefined;
      }
      return {
        op,
        ref,
        title,
        kind: questKind,
        objective,
        ...(stakes !== undefined ? { stakes } : {}),
        ...(giver !== undefined ? { giver } : {}),
        ...(involved !== undefined ? { involved } : {}),
        ...(pressureId !== undefined ? { pressureId } : {}),
      };
    }
    if (op === "update") {
      ctx.scanFields(raw, QUEST_UPDATE_KEYS, path, true);
      const id = ctx.requiredString(raw, "id", path);
      const changes = ctx.changesObject(raw, path);
      if (id === undefined || !changes) return undefined;
      ctx.scanFields(changes, QUEST_CHANGE_KEYS, `${path}.changes`, true);
      const built: Record<string, unknown> = {};
      const title = ctx.optionalString(changes, "title", `${path}.changes`);
      if (title !== undefined) built.title = title;
      const objective = ctx.optionalString(changes, "objective", `${path}.changes`);
      if (objective !== undefined) built.objective = objective;
      const stakes = ctx.optionalString(changes, "stakes", `${path}.changes`);
      if (stakes !== undefined) built.stakes = stakes;
      const status = ctx.optionalEnum(changes, "status", QUEST_STATUSES, `${path}.changes`);
      if (status !== undefined) built.status = status;
      const pressureId = ctx.optionalString(changes, "pressureId", `${path}.changes`);
      if (pressureId !== undefined) built.pressureId = pressureId;
      return { op, id, changes: built };
    }
    ctx.fail(`${path}.op`, "enum", "Expected create or update.");
    return undefined;
  }
  if (kind === "facts") {
    if (op === "add") {
      ctx.scanFields(raw, FACT_ADD_KEYS, path, true);
      const text = ctx.requiredString(raw, "text", path);
      const factKind = ctx.optionalEnum(raw, "kind", FACT_KINDS, path);
      const about = ctx.optionalString(raw, "about", path);
      if (text === undefined) return undefined;
      return {
        op,
        text,
        ...(factKind !== undefined ? { kind: factKind } : {}),
        ...(about !== undefined ? { about } : {}),
      };
    }
    if (op === "close") {
      ctx.scanFields(raw, FACT_CLOSE_KEYS, path, true);
      const id = ctx.requiredString(raw, "id", path);
      if (id === undefined) return undefined;
      return { op, id };
    }
    ctx.fail(`${path}.op`, "enum", "Expected add or close.");
    return undefined;
  }
  if (op === "create") {
    ctx.scanFields(raw, PRESSURE_CREATE_KEYS, path, true);
    const ref = ctx.requiredString(raw, "ref", path);
    const name = ctx.requiredString(raw, "name", path);
    const goal = ctx.requiredString(raw, "goal", path);
    const nextMove = ctx.requiredString(raw, "nextMove", path);
    const sign = ctx.requiredString(raw, "sign", path);
    const consequence = ctx.requiredString(raw, "consequence", path);
    const actor = ctx.optionalString(raw, "actor", path);
    if (
      ref === undefined ||
      name === undefined ||
      goal === undefined ||
      nextMove === undefined ||
      sign === undefined ||
      consequence === undefined
    ) {
      return undefined;
    }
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
    ctx.scanFields(raw, PRESSURE_UPDATE_KEYS, path, true);
    const id = ctx.requiredString(raw, "id", path);
    const changes = ctx.changesObject(raw, path);
    if (id === undefined || !changes) return undefined;
    ctx.scanFields(changes, PRESSURE_CHANGE_KEYS, `${path}.changes`, true);
    const built: Record<string, unknown> = {};
    for (const key of ["goal", "nextMove", "sign", "consequence"] as const) {
      const value = ctx.optionalString(changes, key, `${path}.changes`);
      if (value !== undefined) built[key] = value;
    }
    const status = ctx.optionalEnum(changes, "status", PRESSURE_STATUSES, `${path}.changes`);
    if (status !== undefined) built.status = status;
    return { op, id, changes: built };
  }
  ctx.fail(`${path}.op`, "enum", "Expected create or update.");
  return undefined;
}

function parseProbeShape(
  input: unknown,
  options: {
    opening: boolean;
    checkPolicy: CheckPolicy;
    resolvingKind: "roll" | "back_off" | null;
  },
): { raw: RawProbeResponse; ctx: ShapeContext } | { errors: ValidationIssue[]; ctx: ShapeContext } {
  const ctx = new ShapeContext();
  const opening = options.opening;
  if (!isPlainObject(input)) {
    ctx.fail("", "type", "Response must be a JSON object.");
    return { errors: ctx.errors, ctx };
  }
  ctx.scanFields(input, TOP_LEVEL_KEYS, "", false);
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
      ctx.scanFields(entry, BEAT_KEYS, path, false);
      const kind = ctx.requiredEnum(entry, "kind", BEAT_KINDS, path);
      const text = ctx.requiredString(entry, "text", path);
      const speaker = ctx.optionalString(entry, "speaker", path);
      let expression: string | undefined;
      if (Object.prototype.hasOwnProperty.call(entry, "expression") && entry.expression !== undefined) {
        if (typeof entry.expression !== "string") {
          ctx.recover(
            `${path}.expression`,
            "beat.expression_dropped",
            "An invalid optional expression was removed.",
          );
          ctx.notify(
            "expression_dropped",
            `${path}.expression`,
            "An invalid optional expression was removed.",
          );
        } else {
          expression = entry.expression;
        }
      }
      if (kind === undefined || text === undefined) return [];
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
      ctx.scanFields(entry, CHOICE_KEYS, path, false);
      const kind = ctx.requiredEnum(entry, "kind", CHOICE_KINDS, path);
      const text = ctx.requiredString(entry, "text", path);
      if (kind === undefined || text === undefined) return [];
      return [{ kind, text }];
    });
  }
  let check: Record<string, unknown> | undefined;
  if (Object.prototype.hasOwnProperty.call(input, "check") && input.check !== undefined) {
    if (options.checkPolicy === "opening") {
      ctx.recover("check", "check.opening_dropped", "An opening response cannot offer a check.");
      ctx.notify("opening_check_dropped", "check", "An opening response cannot offer a check.");
    } else if (options.checkPolicy === "drop") {
      const backOff = options.resolvingKind === "back_off";
      const code = backOff ? "check.back_off_dropped" : "check.roll_dropped";
      const notice = backOff ? "back_off_check_dropped" : "roll_check_dropped";
      const message = backOff
        ? "A back off response cannot offer a new check."
        : "A roll response cannot offer a new check.";
      ctx.recover("check", code, message);
      ctx.notify(notice, "check", message);
    } else if (!isPlainObject(input.check)) {
      ctx.recover("check", "check.invalid", "An invalid check was removed.");
      ctx.notify("check_dropped", "check", "An invalid check was removed.");
    } else {
      let protectedPresent = false;
      const stripped: Record<string, unknown> = {};
      for (const key of Object.keys(input.check)) {
        if ((CHECK_KEYS as readonly string[]).includes(key)) {
          if (input.check[key] !== undefined) stripped[key] = input.check[key];
          continue;
        }
        const fieldPath = `check.${key}`;
        if (PROTECTED_FIELDS.has(key)) {
          ctx.recover(fieldPath, "protected_field", "The model cannot set this field.");
          ctx.notify("protected_field_rejected", fieldPath, "A protected field was rejected.");
          protectedPresent = true;
        } else {
          ctx.recover(fieldPath, "unknown_field", "This field is not part of the response contract.");
          ctx.notify("unknown_field_dropped", fieldPath, "An unknown field was removed.");
        }
      }
      if (protectedPresent) {
        ctx.recover("check", "check.invalid", "A check with a protected field was removed.");
        ctx.notify("check_dropped", "check", "A check with a protected field was removed.");
      } else {
        check = stripped;
      }
    }
  }
  let moveAck: Record<string, unknown> | undefined;
  if (Object.prototype.hasOwnProperty.call(input, "moveAck") && input.moveAck !== undefined) {
    if (opening) {
      ctx.recover(
        "moveAck",
        "moveAck.opening_dropped",
        "An opening response cannot acknowledge a world move.",
      );
      ctx.notify(
        "opening_move_ack_dropped",
        "moveAck",
        "An opening response cannot acknowledge a world move.",
      );
    } else if (!isPlainObject(input.moveAck)) {
      ctx.recover("moveAck", "moveAck.invalid", "An invalid move acknowledgement was removed.");
      ctx.notify("move_ack_dropped", "moveAck", "An invalid move acknowledgement was removed.");
    } else {
      ctx.scanFields(input.moveAck, MOVE_ACK_KEYS, "moveAck", false);
      const result: Record<string, unknown> = {};
      for (const key of MOVE_ACK_KEYS) {
        if (Object.prototype.hasOwnProperty.call(input.moveAck, key) && input.moveAck[key] !== undefined) {
          result[key] = input.moveAck[key];
        }
      }
      moveAck = result;
    }
  }
  const changes: RawProbeResponse["changes"] = { npcs: [], quests: [], facts: [], pressures: [] };
  if (!isPlainObject(input.changes)) {
    ctx.fail("changes", "type", "Expected a changes object.");
  } else {
    ctx.scanFields(input.changes, CHANGES_KEYS, "changes", false);
    for (const kind of ["npcs", "quests", "facts", "pressures"] as const) {
      if (!Object.prototype.hasOwnProperty.call(input.changes, kind) || input.changes[kind] === undefined) {
        continue;
      }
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
      if (kind === "facts") changes.facts = parsed as Array<RawFactAdd | RawFactClose>;
      if (kind === "pressures") changes.pressures = parsed as Array<RawPressureCreate | RawPressureUpdate>;
    }
    if (Object.prototype.hasOwnProperty.call(input.changes, "scene") && input.changes.scene !== undefined) {
      if (!isPlainObject(input.changes.scene)) {
        ctx.fail("changes.scene", "type", "Expected a scene object.");
      } else {
        ctx.scanFields(input.changes.scene, SCENE_KEYS, "changes.scene", true);
        const location = ctx.requiredString(input.changes.scene, "location", "changes.scene");
        const present = ctx.lenientStringArray(input.changes.scene, "present", "changes.scene");
        if (location !== undefined) {
          changes.scene = { location, ...(present !== undefined ? { present } : {}) };
        }
      }
    }
  }
  if (ctx.errors.length > 0 || recap === undefined) return { errors: ctx.errors, ctx };
  return {
    raw: {
      beats,
      recap,
      choices,
      ...(check !== undefined ? { check } : {}),
      ...(moveAck !== undefined ? { moveAck } : {}),
      changes,
    },
    ctx,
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

function makeKindStores(context: ProbeValidationContext): Record<RecordKind, KindStore> {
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

function hasProtectedAt(soft: ValidationIssue[], prefix: string): boolean {
  return soft.some(
    (entry) =>
      entry.code === "protected_field" && (entry.path === prefix || entry.path.startsWith(`${prefix}.`)),
  );
}

function resolveRequiredRef(
  kind: "npc" | "quest" | "pressure" | "fact",
  rawRef: string,
  path: string,
  stores: Record<RecordKind, KindStore>,
  errors: ValidationIssue[],
): string | null {
  if (rawRef.trim().length === 0) {
    errors.push(refIssue(path, "ref.invalid", "A required reference must not be empty.", rawRef));
    return null;
  }
  if (rawRef.startsWith("new:")) {
    const resolved = stores[kind].localRefs.get(rawRef);
    const pattern = kind === "fact" ? undefined : LOCAL_REF_PATTERNS[kind];
    if (!resolved || !pattern || !pattern.test(rawRef)) {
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

function resolveOptionalRef(
  kind: "npc" | "quest" | "pressure",
  rawRef: string,
  path: string,
  stores: Record<RecordKind, KindStore>,
  errors: ValidationIssue[],
  notices: Notice[],
): string | undefined {
  if (rawRef.trim().length === 0) {
    errors.push(refIssue(path, "optional_ref_empty", "An empty optional reference was omitted.", rawRef));
    notices.push(makeNotice("optional_ref_omitted", path, "An empty optional reference was omitted."));
    return undefined;
  }
  if (rawRef.startsWith("new:")) {
    if (LOCAL_REF_PATTERNS[kind].test(rawRef)) {
      const resolved = stores[kind].localRefs.get(rawRef);
      if (resolved) return resolved;
    }
    errors.push(refIssue(path, "optional_ref_unknown", "An unknown optional reference was removed.", rawRef));
    notices.push(makeNotice("optional_ref_dropped", path, "An unknown optional reference was removed."));
    return undefined;
  }
  if (stores[kind].records.has(rawRef)) return rawRef;
  errors.push(refIssue(path, "optional_ref_unknown", "An unknown optional reference was removed.", rawRef));
  notices.push(makeNotice("optional_ref_dropped", path, "An unknown optional reference was removed."));
  return undefined;
}

function resolveOptionalAnyRef(
  rawRef: string,
  path: string,
  stores: Record<RecordKind, KindStore>,
  errors: ValidationIssue[],
  notices: Notice[],
): string | undefined {
  if (rawRef === PLAYER_REF) return PLAYER_REF;
  if (rawRef.trim().length === 0) {
    errors.push(refIssue(path, "optional_ref_empty", "An empty optional reference was omitted.", rawRef));
    notices.push(makeNotice("optional_ref_omitted", path, "An empty optional reference was omitted."));
    return undefined;
  }
  if (rawRef.startsWith("new:")) {
    for (const kind of ["npc", "quest", "pressure"] as const) {
      if (LOCAL_REF_PATTERNS[kind].test(rawRef)) {
        return resolveOptionalRef(kind, rawRef, path, stores, errors, notices);
      }
    }
    errors.push(refIssue(path, "optional_ref_unknown", "An unknown optional reference was removed.", rawRef));
    notices.push(makeNotice("optional_ref_dropped", path, "An unknown optional reference was removed."));
    return undefined;
  }
  for (const kind of ["npc", "quest", "pressure", "fact"] as const) {
    if (stores[kind].records.has(rawRef)) return rawRef;
  }
  errors.push(refIssue(path, "optional_ref_unknown", "An unknown optional reference was removed.", rawRef));
  notices.push(makeNotice("optional_ref_dropped", path, "An unknown optional reference was removed."));
  return undefined;
}

function resolveOptionalEntries(
  kind: "npc",
  rawList: string[],
  pathPrefix: string,
  maxEntries: number,
  allowPlayer: boolean,
  stores: Record<RecordKind, KindStore>,
  errors: ValidationIssue[],
  notices: Notice[],
): string[] {
  const resolved: string[] = [];
  rawList.forEach((rawRef, index) => {
    const path = `${pathPrefix}[${index}]`;
    if (index >= maxEntries) {
      errors.push(
        refIssue(path, "optional_entry_dropped", "A list entry over the limit was removed.", rawRef),
      );
      notices.push(makeNotice("array_entry_dropped", path, "A list entry over the limit was removed."));
      return;
    }
    if (allowPlayer && rawRef === PLAYER_REF) {
      resolved.push(PLAYER_REF);
      return;
    }
    const value = resolveOptionalRef(kind, rawRef, path, stores, errors, notices);
    if (value !== undefined) resolved.push(value);
  });
  return resolved;
}

function validateSemantics(
  raw: RawProbeResponse,
  context: ProbeValidationContext,
  shape: ShapeContext,
): { value: ProbeResponse; semanticErrors: ValidationIssue[]; notices: Notice[] } {
  const errors: ValidationIssue[] = [...shape.soft];
  const notices: Notice[] = [...shape.notices];
  const stores = makeKindStores(context);

  const beats: ValidatedBeat[] = [];
  if (raw.beats.length > PROBE_LIMITS.beatsMax) {
    for (let index = PROBE_LIMITS.beatsMax; index < raw.beats.length; index += 1) {
      errors.push(issue(`beats[${index}]`, "beats.count", "A response can have at most 24 beats."));
      notices.push(makeNotice("beat_rejected", `beats[${index}]`, "A beat over the limit was removed."));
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
    let expression = beat.expression;
    if (expression !== undefined) {
      if (expression.trim().length === 0 || expression.length > PROBE_LIMITS.expressionMax) {
        errors.push(
          issue(
            `${path}.expression`,
            "beat.expression_dropped",
            "An invalid optional expression was removed.",
          ),
        );
        notices.push(
          makeNotice(
            "expression_dropped",
            `${path}.expression`,
            "An invalid optional expression was removed.",
          ),
        );
        expression = undefined;
      }
    }
    if (valid) {
      beats.push({
        kind: beat.kind,
        ...(beat.speaker !== undefined ? { speaker: beat.speaker } : {}),
        text: beat.text,
        ...(expression !== undefined ? { expression } : {}),
      });
    } else {
      notices.push(makeNotice("beat_rejected", path, "A beat with invalid fields was removed."));
    }
  }
  if (raw.beats.length > 0 && beats.length === 0) {
    errors.push(issue("beats", "semantic_invalid", "The response has no valid beats."));
  }

  let recap = raw.recap;
  if (raw.recap.trim().length === 0) {
    errors.push(issue("recap", "recap.required", "The value must not be empty."));
    notices.push(makeNotice("recap_rejected", "recap", "An empty recap was cleared."));
    recap = "";
  } else {
    const truncated = truncateCodePoints(raw.recap, PROBE_LIMITS.recapMax);
    if (truncated !== raw.recap) {
      errors.push(issue("recap", "recap.truncated", "The recap was truncated to 300 code points."));
      notices.push(makeNotice("recap_truncated", "recap", "The recap was truncated to 300 code points."));
    }
    recap = truncated;
  }

  const choices: ValidatedChoice[] = [];
  if (raw.choices.length > PROBE_LIMITS.choicesMax) {
    for (let index = PROBE_LIMITS.choicesMax; index < raw.choices.length; index += 1) {
      errors.push(issue(`choices[${index}]`, "choices.count", "A response can offer at most 4 choices."));
      notices.push(
        makeNotice("choice_rejected", `choices[${index}]`, "A choice over the limit was removed."),
      );
    }
  }
  for (const [index, choice] of raw.choices.slice(0, PROBE_LIMITS.choicesMax).entries()) {
    const path = `choices[${index}]`;
    let valid = true;
    if (!nonBlank(choice.text, `${path}.text`, "choice.text", errors)) valid = false;
    if (!bounded(choice.text, 1, PROBE_LIMITS.choiceTextMax, `${path}.text`, "choice.text", errors))
      valid = false;
    if (valid) choices.push({ kind: choice.kind, text: choice.text });
    else notices.push(makeNotice("choice_rejected", path, "A choice with invalid fields was removed."));
  }

  let check: ValidatedCheck | undefined;
  let checkPressureRaw: unknown;
  let checkPressurePresent = false;
  if (raw.check) {
    const value = raw.check;
    if (Object.prototype.hasOwnProperty.call(value, "pressureId")) {
      checkPressurePresent = true;
      checkPressureRaw = value.pressureId;
    }
    const withoutPressure: Record<string, unknown> = {};
    for (const key of ["count", "sides", "successAt", "costAt", "stake", "onCost", "onMiss"] as const) {
      if (Object.prototype.hasOwnProperty.call(value, key)) withoutPressure[key] = value[key];
    }
    const offerResult = validateCheckOffer(withoutPressure, { path: "check" });
    if (offerResult.ok && offerResult.value) {
      check = offerResult.value;
    } else {
      errors.push(...offerResult.errors);
      notices.push(makeNotice("check_dropped", "check", "An invalid check was removed."));
    }
  }

  let moveAck: ValidatedMoveAck | undefined;
  if (raw.moveAck) {
    const path = "moveAck";
    const value = raw.moveAck;
    let valid = true;
    if (typeof value.moveId !== "string") {
      errors.push(issue(`${path}.moveId`, "moveAck.moveId.required", "The value must not be empty."));
      valid = false;
    } else {
      if (!nonBlank(value.moveId, `${path}.moveId`, "moveAck.moveId", errors)) valid = false;
      if (!bounded(value.moveId, 1, PROBE_LIMITS.moveIdMax, `${path}.moveId`, "moveAck.moveId", errors))
        valid = false;
    }
    const outcome = value.outcome;
    if (typeof outcome !== "string" || !MOVE_ACK_OUTCOMES.includes(outcome as MoveAckOutcome)) {
      errors.push(issue(`${path}.outcome`, "moveAck.outcome", "Expected a move acknowledgement outcome."));
      valid = false;
    }
    if (!valid) {
      notices.push(
        makeNotice("move_ack_dropped", path, "An invalid world move acknowledgement was removed."),
      );
    } else {
      const deliveredMoveId = context.deliveredMoveId ?? null;
      if (deliveredMoveId === null) {
        errors.push(
          issue(path, "moveAck.unexpected", "A world move acknowledgement arrived with no delivered move."),
        );
        notices.push(
          makeNotice(
            "move_ack_dropped",
            path,
            "A world move acknowledgement was removed because no move was delivered.",
          ),
        );
      } else if (value.moveId !== deliveredMoveId) {
        errors.push(
          issue(`${path}.moveId`, "moveAck.unknown", "The acknowledgement must name the delivered move id."),
        );
        notices.push(
          makeNotice(
            "move_ack_dropped",
            path,
            "A world move acknowledgement naming another move was removed.",
          ),
        );
      } else {
        moveAck = { moveId: value.moveId as string, outcome: outcome as MoveAckOutcome };
      }
    }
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
        notices.push(
          makeNotice(
            "operation_rejected",
            `changes.${kind}[${index}]`,
            "An operation over the kind limit was rejected.",
          ),
        );
      }
    }
  }

  const validatedChanges: ValidatedChanges = { npcs: [], quests: [], facts: [], pressures: [] };
  let budget = PROBE_LIMITS.opsTotalMax;
  let opIndex = 0;
  const nextIndex = () => {
    const value = opIndex;
    opIndex += 1;
    return value;
  };

  const rejectOperation = (path: string, message = "The operation was rejected.") => {
    notices.push(makeNotice("operation_rejected", path, message));
  };

  const validateTextFields = (
    errors: ValidationIssue[],
    path: string,
    entries: Array<[string | undefined, string, number, string, boolean]>,
  ): boolean => {
    let valid = true;
    for (const [value, key, max, code, required] of entries) {
      if (value === undefined) continue;
      if (required || value.trim().length > 0) {
        if (!nonBlank(value, `${path}.${key}`, code, errors)) valid = false;
      }
      if (!bounded(value, 1, max, `${path}.${key}`, code, errors)) valid = false;
    }
    return valid;
  };

  // NPC operations.
  for (const [index, op] of raw.changes.npcs.slice(0, PROBE_LIMITS.opsPerKindMax).entries()) {
    const path = `changes.npcs[${index}]`;
    const currentIndex = nextIndex();
    if (budget <= 0) {
      errors.push(issue(path, "changes.total_limit", "A response can contain at most 12 changes."));
      rejectOperation(path, "An operation over the total limit was rejected.");
      continue;
    }
    budget -= 1;
    if (hasProtectedAt(shape.soft, path)) {
      rejectOperation(path, "An operation with a protected field was rejected.");
      continue;
    }
    if (op.op === "create") {
      const expectedRef = `new:npc:${index}`;
      if (op.ref !== expectedRef) {
        errors.push(
          refIssue(`${path}.ref`, "ref.invalid", "An NPC reference must match its response index.", op.ref),
        );
        rejectOperation(path, "An operation with an invalid create reference was rejected.");
        continue;
      }
      const valid = validateTextFields(errors, path, [
        [op.name, "name", PROBE_LIMITS.nameMax, "npc.name", true],
        [op.role, "role", PROBE_LIMITS.roleMax, "npc.role", false],
        [op.summary, "summary", PROBE_LIMITS.summaryMax, "npc.summary", false],
        [op.appearance, "appearance", PROBE_LIMITS.appearanceMax, "npc.appearance", false],
        [op.speech, "speech", PROBE_LIMITS.speechMax, "npc.speech", false],
        [op.want, "want", PROBE_LIMITS.wantMax, "npc.want", false],
        [op.nextAction, "nextAction", PROBE_LIMITS.nextActionMax, "npc.nextAction", false],
        [op.status, "status", PROBE_LIMITS.statusMax, "npc.status", false],
      ]);
      if (!valid) {
        rejectOperation(path);
        continue;
      }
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
      const resolved = resolveRequiredRef("npc", op.id, `${path}.id`, stores, errors);
      if (!resolved) {
        rejectOperation(path, "An update with an unknown target was rejected.");
        continue;
      }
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
      let fieldCount = 0;
      for (const [key, code, max] of checks) {
        const value = op.changes[key];
        if (value === undefined) continue;
        if (typeof value !== "string") continue;
        if (!nonBlank(value, `${path}.changes.${key}`, code, errors)) valid = false;
        if (!bounded(value, 1, max, `${path}.changes.${key}`, code, errors)) valid = false;
        built[key] = value;
        fieldCount += 1;
      }
      if (fieldCount === 0) {
        errors.push(
          issue(`${path}.changes`, "operation.empty", "An update needs at least one supported field."),
        );
        valid = false;
      }
      if (!valid) {
        rejectOperation(path);
        continue;
      }
      validatedChanges.npcs.push({ op: "update", id: resolved, changes: built });
    }
  }

  // Pressure operations.
  for (const [index, op] of raw.changes.pressures.slice(0, PROBE_LIMITS.opsPerKindMax).entries()) {
    const path = `changes.pressures[${index}]`;
    const currentIndex = nextIndex();
    if (budget <= 0) {
      errors.push(issue(path, "changes.total_limit", "A response can contain at most 12 changes."));
      rejectOperation(path, "An operation over the total limit was rejected.");
      continue;
    }
    budget -= 1;
    if (hasProtectedAt(shape.soft, path)) {
      rejectOperation(path, "An operation with a protected field was rejected.");
      continue;
    }
    if (op.op === "create") {
      if (!context.opening) {
        errors.push(
          issue(path, "pressure.opening_only", "A pressure can only be created in the opening response."),
        );
        rejectOperation(path, "Pressure creation is allowed only in the opening response.");
        continue;
      }
      const expectedRef = `new:pressure:${index}`;
      if (op.ref !== expectedRef) {
        errors.push(
          refIssue(
            `${path}.ref`,
            "ref.invalid",
            "A pressure reference must match its response index.",
            op.ref,
          ),
        );
        rejectOperation(path, "An operation with an invalid create reference was rejected.");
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
        actor = resolveOptionalRef("npc", op.actor, `${path}.actor`, stores, errors, notices);
      }
      if (!valid) {
        rejectOperation(path);
        continue;
      }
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
      const resolved = resolveRequiredRef("pressure", op.id, `${path}.id`, stores, errors);
      if (!resolved) {
        rejectOperation(path, "An update with an unknown target was rejected.");
        continue;
      }
      let valid = true;
      const built: ValidatedPressureUpdate["changes"] = {};
      const checks: Array<["goal" | "nextMove" | "sign" | "consequence", string, number]> = [
        ["goal", "pressure.goal", PROBE_LIMITS.goalMax],
        ["nextMove", "pressure.nextMove", PROBE_LIMITS.nextMoveMax],
        ["sign", "pressure.sign", PROBE_LIMITS.signMax],
        ["consequence", "pressure.consequence", PROBE_LIMITS.consequenceMax],
      ];
      let fieldCount = 0;
      for (const [key, code, max] of checks) {
        const value = op.changes[key];
        if (value === undefined) continue;
        if (typeof value !== "string") continue;
        if (!nonBlank(value, `${path}.changes.${key}`, code, errors)) valid = false;
        if (!bounded(value, 1, max, `${path}.changes.${key}`, code, errors)) valid = false;
        built[key] = value;
        fieldCount += 1;
      }
      const rawStatus = op.changes.status;
      if (rawStatus !== undefined && typeof rawStatus === "string") {
        const status = rawStatus as PressureStatus;
        const record = stores.pressure.records.get(resolved);
        const current = record?.status ?? "active";
        if (!isAllowedPressureTransition(current, status)) {
          errors.push(
            issue(
              `${path}.changes.status`,
              "invalid_transition",
              "This pressure status change is not valid.",
            ),
          );
          valid = false;
        }
        built.status = status;
        fieldCount += 1;
      }
      if (fieldCount === 0) {
        errors.push(
          issue(`${path}.changes`, "operation.empty", "An update needs at least one supported field."),
        );
        valid = false;
      }
      if (!valid) {
        rejectOperation(path);
        continue;
      }
      if (built.status !== undefined) {
        const record = stores.pressure.records.get(resolved);
        if (record) record.status = built.status;
      }
      validatedChanges.pressures.push({ op: "update", id: resolved, changes: built });
    }
  }

  // Quest operations.
  for (const [index, op] of raw.changes.quests.slice(0, PROBE_LIMITS.opsPerKindMax).entries()) {
    const path = `changes.quests[${index}]`;
    const currentIndex = nextIndex();
    if (budget <= 0) {
      errors.push(issue(path, "changes.total_limit", "A response can contain at most 12 changes."));
      rejectOperation(path, "An operation over the total limit was rejected.");
      continue;
    }
    budget -= 1;
    if (hasProtectedAt(shape.soft, path)) {
      rejectOperation(path, "An operation with a protected field was rejected.");
      continue;
    }
    if (op.op === "create") {
      const expectedRef = `new:quest:${index}`;
      if (op.ref !== expectedRef) {
        errors.push(
          refIssue(`${path}.ref`, "ref.invalid", "A quest reference must match its response index.", op.ref),
        );
        rejectOperation(path, "An operation with an invalid create reference was rejected.");
        continue;
      }
      let valid = true;
      if (!nonBlank(op.title, `${path}.title`, "quest.title", errors)) valid = false;
      if (!bounded(op.title, 1, PROBE_LIMITS.questTitleMax, `${path}.title`, "quest.title", errors))
        valid = false;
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
        giver = resolveOptionalRef("npc", op.giver, `${path}.giver`, stores, errors, notices);
      }
      let involved: string[] | undefined;
      if (op.involved !== undefined) {
        const resolvedList = resolveOptionalEntries(
          "npc",
          op.involved,
          `${path}.involved`,
          PROBE_LIMITS.involvedMax,
          false,
          stores,
          errors,
          notices,
        );
        if (resolvedList.length > 0) involved = resolvedList;
      }
      let pressureId: string | undefined;
      if (op.pressureId !== undefined) {
        pressureId = resolveOptionalRef(
          "pressure",
          op.pressureId,
          `${path}.pressureId`,
          stores,
          errors,
          notices,
        );
      }
      if (!valid) {
        rejectOperation(path);
        continue;
      }
      const id = assignRecordId("quest", context.probeId, currentIndex);
      stores.quest.localRefs.set(op.ref, id);
      stores.quest.records.set(id, { status: op.kind === "main" ? "active" : "offered" });
      validatedChanges.quests.push({
        op: "create",
        id,
        title: op.title,
        kind: op.kind,
        objective: op.objective,
        ...(op.stakes !== undefined ? { stakes: op.stakes } : {}),
        ...(giver !== undefined ? { giver } : {}),
        ...(involved !== undefined ? { involved } : {}),
        ...(pressureId !== undefined ? { pressureId } : {}),
      });
    } else {
      const resolved = resolveRequiredRef("quest", op.id, `${path}.id`, stores, errors);
      if (!resolved) {
        rejectOperation(path, "An update with an unknown target was rejected.");
        continue;
      }
      let valid = true;
      const built: ValidatedQuestUpdate["changes"] = {};
      let fieldCount = 0;
      if (op.changes.title !== undefined && typeof op.changes.title === "string") {
        if (!nonBlank(op.changes.title, `${path}.changes.title`, "quest.title", errors)) valid = false;
        if (
          !bounded(
            op.changes.title,
            1,
            PROBE_LIMITS.questTitleMax,
            `${path}.changes.title`,
            "quest.title",
            errors,
          )
        )
          valid = false;
        built.title = op.changes.title;
        fieldCount += 1;
      }
      if (op.changes.objective !== undefined && typeof op.changes.objective === "string") {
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
        fieldCount += 1;
      }
      if (op.changes.stakes !== undefined && typeof op.changes.stakes === "string") {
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
        fieldCount += 1;
      }
      if (op.changes.status !== undefined && typeof op.changes.status === "string") {
        const record = stores.quest.records.get(resolved);
        const current = record?.status ?? "offered";
        const next = op.changes.status as QuestStatus;
        if (!isAllowedQuestTransition(current, next)) {
          errors.push(
            issue(`${path}.changes.status`, "invalid_transition", "This quest status change is not valid."),
          );
          valid = false;
        }
        built.status = next;
        fieldCount += 1;
      }
      if (op.changes.pressureId !== undefined && typeof op.changes.pressureId === "string") {
        const pressureId = resolveOptionalRef(
          "pressure",
          op.changes.pressureId,
          `${path}.changes.pressureId`,
          stores,
          errors,
          notices,
        );
        if (pressureId !== undefined) {
          built.pressureId = pressureId;
          fieldCount += 1;
        }
      }
      if (fieldCount === 0) {
        errors.push(
          issue(`${path}.changes`, "operation.empty", "An update needs at least one supported field."),
        );
        valid = false;
      }
      if (!valid) {
        rejectOperation(path);
        continue;
      }
      if (built.status !== undefined) {
        const record = stores.quest.records.get(resolved);
        if (record) record.status = built.status;
      }
      validatedChanges.quests.push({ op: "update", id: resolved, changes: built });
    }
  }

  // Fact operations.
  for (const [index, op] of raw.changes.facts.slice(0, PROBE_LIMITS.opsPerKindMax).entries()) {
    const path = `changes.facts[${index}]`;
    const currentIndex = nextIndex();
    if (budget <= 0) {
      errors.push(issue(path, "changes.total_limit", "A response can contain at most 12 changes."));
      rejectOperation(path, "An operation over the total limit was rejected.");
      continue;
    }
    budget -= 1;
    if (hasProtectedAt(shape.soft, path)) {
      rejectOperation(path, "An operation with a protected field was rejected.");
      continue;
    }
    if (op.op === "close") {
      const resolved = resolveRequiredRef("fact", op.id, `${path}.id`, stores, errors);
      if (!resolved) {
        rejectOperation(path, "A fact close with an unknown target was rejected.");
        continue;
      }
      const record = stores.fact.records.get(resolved);
      if ((record?.status ?? "active") !== "active") {
        errors.push(issue(`${path}.id`, "invalid_transition", "Only an active fact can be closed."));
        rejectOperation(path, "A fact that is not active cannot be closed.");
        continue;
      }
      stores.fact.records.set(resolved, { status: "closed" });
      validatedChanges.facts.push({ op: "close", id: resolved });
      continue;
    }
    let valid = true;
    if (!nonBlank(op.text, `${path}.text`, "fact.text", errors)) valid = false;
    if (!bounded(op.text, 1, PROBE_LIMITS.factTextMax, `${path}.text`, "fact.text", errors)) valid = false;
    let about: string | undefined;
    if (op.about !== undefined) {
      about = resolveOptionalAnyRef(op.about, `${path}.about`, stores, errors, notices);
    }
    if (!valid) {
      rejectOperation(path);
      continue;
    }
    const id = assignRecordId("fact", context.probeId, currentIndex);
    stores.fact.records.set(id, { status: "active" });
    validatedChanges.facts.push({
      op: "add",
      id,
      text: op.text,
      ...(op.kind !== undefined ? { kind: op.kind } : {}),
      ...(about !== undefined ? { about } : {}),
    });
  }

  // Scene change.
  if (raw.changes.scene) {
    const path = "changes.scene";
    if (budget <= 0) {
      errors.push(issue(path, "changes.total_limit", "A response can contain at most 12 changes."));
      rejectOperation(path, "An operation over the total limit was rejected.");
    } else {
      budget -= 1;
      if (hasProtectedAt(shape.soft, path)) {
        rejectOperation(path, "A scene with a protected field was rejected.");
      } else {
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
        let present: string[] | undefined;
        if (raw.changes.scene.present !== undefined) {
          present = resolveOptionalEntries(
            "npc",
            raw.changes.scene.present,
            `${path}.present`,
            PROBE_LIMITS.scenePresentMax,
            true,
            stores,
            errors,
            notices,
          );
        }
        if (!valid) {
          rejectOperation(path);
        } else {
          validatedChanges.scene = {
            location: raw.changes.scene.location,
            ...(present !== undefined ? { present } : {}),
          };
        }
      }
    }
  }

  if (check && checkPressurePresent) {
    if (typeof checkPressureRaw !== "string") {
      errors.push(
        issue("check.pressureId", "optional_ref_unknown", "An unknown optional reference was removed."),
      );
      notices.push(
        makeNotice("optional_ref_dropped", "check.pressureId", "An unknown optional reference was removed."),
      );
    } else {
      const resolved = resolveOptionalRef(
        "pressure",
        checkPressureRaw,
        "check.pressureId",
        stores,
        errors,
        notices,
      );
      if (resolved !== undefined) {
        const record = stores.pressure.records.get(resolved);
        const status = record?.status ?? "active";
        if (status === "active" || status === "dormant") {
          check.pressureId = resolved;
        } else {
          errors.push(
            issue(
              "check.pressureId",
              "optional_ref_inactive",
              "An optional pressure link did not point to an active or dormant pressure.",
            ),
          );
          notices.push(
            makeNotice(
              "optional_ref_dropped",
              "check.pressureId",
              "An optional pressure link did not point to an active or dormant pressure.",
            ),
          );
        }
      }
    }
  }

  const policy = checkPolicyForContext(context);
  if (policy === "required" && !check) {
    errors.push(issue("check", "try_check_required", "A Try response needs a valid top-level check."));
  }

  const semanticErrors = errors.map((entry) => {
    const semanticEffect = semanticEffectForIssue(entry.path, entry.code);
    return {
      ...entry,
      refShape: entry.refShape ?? ("other" as const),
      effect: semanticEffect.effect,
      itemKind: semanticEffect.itemKind,
    };
  });

  return {
    value: {
      beats,
      recap,
      choices,
      ...(check !== undefined ? { check } : {}),
      ...(moveAck !== undefined ? { moveAck } : {}),
      changes: validatedChanges,
    },
    semanticErrors,
    notices: boundNotices(notices),
  };
}

export function validateModelResponse(
  input: unknown,
  context: ProbeValidationContext,
): ProbeValidationResult {
  const policy = checkPolicyForContext(context);
  const resolvingKind =
    context.turnKind === "roll" ? "roll" : context.turnKind === "back_off" ? "back_off" : null;
  const shape = parseProbeShape(input, {
    opening: policy === "opening",
    checkPolicy: policy,
    resolvingKind,
  });
  if ("errors" in shape) {
    return {
      ok: false,
      value: null,
      formatErrors: shape.errors,
      semanticErrors: [],
      notices: boundNotices(shape.ctx.notices),
    };
  }
  const semantic = validateSemantics(shape.raw, context, shape.ctx);
  return {
    ok: true,
    value: semantic.value,
    formatErrors: [],
    semanticErrors: semantic.semanticErrors,
    notices: semantic.notices,
  };
}

// Kept as the single probe and opening validator entry point name.
export const validateProbeResponse = validateModelResponse;

export function responseSemanticFailures(
  response: ProbeResponse,
  options: { opening: boolean; actionKind?: ChoiceKind },
): ResponseSemanticFailure[] {
  const failures: ResponseSemanticFailure[] = [];
  if (response.beats.length === 0) {
    failures.push({
      code: "zero_valid_beats",
      path: "beats",
      message: "The response has no valid beats.",
    });
  }
  if (!options.opening && options.actionKind === "try" && !response.check) {
    failures.push({
      code: "try_check_required",
      path: "check",
      message: "A Try response needs a valid top-level check.",
    });
  }
  return failures;
}

export function responseRequiresRepair(result: ProbeValidationResult): boolean {
  if (!result.ok) return true;
  return result.semanticErrors.some((entry) => entry.effect === "response_failed");
}
