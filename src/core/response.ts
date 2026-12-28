import { codePointLength, codePointsAtMost } from "./canonical.ts";
import { NOTICE_CODES } from "./codes.ts";
import { isIntegerInRange, isPlainObject, issue, type ValidationIssue } from "./issues.ts";
import {
  BARE_NUMERIC_THREAD_ID_PATTERN,
  FACT_ID_PATTERN,
  FACT_KINDS,
  LOCAL_REF_PATTERN,
  LOCAL_REF_PATTERNS,
  NPC_ID_PATTERN,
  NPC_TEXT_FIELDS,
  NPC_TEXT_LIMITS,
  PLAYER_REF,
  PRESSURE_ID_PATTERN,
  PROBE_LIMITS,
  PROTECTED_FIELDS,
  QUEST_ID_PATTERN,
  QUEST_KINDS,
  QUEST_TEXT_FIELDS,
  QUEST_TEXT_LIMITS,
  RECORD_ID_PATTERN,
  SAFE_REQUEST_ID_PATTERN,
  SUGGESTION_KINDS,
  THREAD_ID_PATTERN,
  bareNumericId,
  type FactKind,
  type NpcTextField,
  type PressureStatus,
  type QuestKind,
  type QuestStatus,
  type QuestTextField,
  type TurnSuggestion,
} from "./limits.ts";
import { boundNotices, makeNotice, type Notice } from "./notices.ts";
import type { CheckOffer } from "./check.ts";
import { isAllowedPressureTransition, isAllowedQuestTransition } from "./transitions.ts";
import {
  cutModelTextAtWordBoundary,
  isPlayerReference,
  isSayCommand,
  normalizeEnumToken,
  normalizeFactOp,
  normalizePressureStatus,
  normalizeQuestStatus,
  stripOneWrappingQuotePair,
  truncateModelText,
} from "./text.ts";
import {
  TIME_DAYS_MAX,
  TIME_DAY_MAX,
  TIME_PARTS,
  advanceWorldTime,
  compareWorldTime,
  isTimePart,
  type TimePart,
  type WorldTime,
} from "./world.ts";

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
  learned?: string;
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
    learned?: string;
  };
}

export interface ValidatedQuestCreate {
  op: "create";
  id: string;
  title: string;
  kind: QuestKind;
  status?: "offered" | "active";
  objective: string;
  stakes?: string;
  giver?: string;
  involved?: string[];
  pressureId?: string;
  threadId?: string;
  due?: WorldTime;
  origin?: "thread_progress";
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
    threadId?: string | null;
    due?: WorldTime | null;
  };
  origin?: "thread_closed";
}

export interface ValidatedFactAdd {
  op: "add";
  id: string;
  text: string;
  kind: FactKind;
  about?: string;
  due?: WorldTime;
}

export interface ValidatedFactClose {
  op: "close";
  id: string;
  reason?: "scene_change" | "scene_cap" | "chapter_end" | "fact_cap";
}

export type PressureMovesTuple = [string, string, string, string];

export interface ValidatedPressureCreate {
  op: "create";
  id: string;
  name: string;
  goal: string;
  sign: string;
  consequence: string;
  moves: PressureMovesTuple;
  status: "active";
  clock: { segments: number; filled: number };
  cadence: number;
  lastMoveStoryPoint: number;
  nudgedStoryPoint: number | null;
}

export interface ValidatedPressureUpdate {
  op: "update";
  id: string;
  changes: {
    status?: PressureStatus;
  };
}

export interface ValidatedSceneTime {
  part: TimePart;
  days?: number;
}

export interface ValidatedSceneChange {
  location: string;
  present?: string[];
  newScene?: boolean;
  time?: ValidatedSceneTime;
}

export interface ValidatedThreadChanges {
  advanced: string[];
  closed: string[];
}

export interface ValidatedChanges {
  npcs: Array<ValidatedNpcCreate | ValidatedNpcUpdate>;
  quests: Array<ValidatedQuestCreate | ValidatedQuestUpdate>;
  facts: Array<ValidatedFactAdd | ValidatedFactClose>;
  pressures: Array<ValidatedPressureCreate | ValidatedPressureUpdate>;
  threads: ValidatedThreadChanges;
  scene?: ValidatedSceneChange;
}

// Normalized response consumed by the pure reducer. `check` is supplied by
// code (a decided or copied check offer), never by the Records model.
export interface ProbeResponse {
  recap: string;
  suggestions: TurnSuggestion[];
  usedComplication: boolean;
  finaleHow?: string;
  check?: CheckOffer;
  changes: ValidatedChanges;
}

export type RecordKind = "npc" | "quest" | "pressure" | "fact";

export interface ExistingRecords {
  npcs?: Record<string, { status?: string }>;
  quests?: Record<string, { status?: string }>;
  pressures?: Record<string, { status?: string; recordsDormantAct?: number | null }>;
  facts?: Record<string, { status?: string }>;
  threads?: Record<string, { status?: string }>;
}

export interface RecordsValidationContext {
  probeId: string;
  opening: boolean;
  existing?: ExistingRecords;
  parentSceneLocation?: string;
  parentTime?: WorldTime;
  playerName?: string;
  checkPending?: boolean;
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

export function assignRecordId(kind: RecordKind, probeId: string, opIndex: number): string {
  if (!SAFE_REQUEST_ID_PATTERN.test(probeId)) {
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
export const RECORDS_OPTIONAL_TOP_LEVEL_KEYS = ["advanced", "closedThreads", "finaleHow"] as const;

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
  "learned",
] as const;
const NPC_CHANGE_KEYS: readonly string[] = [...NPC_TEXT_FIELDS, "knownToPlayer", "learned"];
const NPC_UPDATE_KEYS = ["op", "id", "changes"] as const;
const QUEST_CREATE_KEYS = [
  "op",
  "ref",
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
] as const;
const QUEST_CHANGE_KEYS: readonly string[] = [
  ...QUEST_TEXT_FIELDS,
  "status",
  "pressureId",
  "threadId",
  "due",
];
const QUEST_UPDATE_KEYS = ["op", "id", "changes"] as const;
const FACT_ADD_KEYS = ["op", "text", "kind", "about", "due"] as const;
const FACT_CLOSE_KEYS = ["op", "id"] as const;
const PRESSURE_CHANGE_KEYS = ["status"] as const;
const SCENE_KEYS = ["location", "present", "newScene", "time"] as const;
const SCENE_TIME_KEYS = ["part", "days"] as const;

interface StoredRecord {
  status?: string;
  recordsDormantAct?: number | null;
}

interface KindStore {
  localRefs: Map<string, string>;
  records: Map<string, StoredRecord>;
  threadIds: ReadonlySet<string>;
}

function makeKindStores(context: RecordsValidationContext): Record<RecordKind, KindStore> {
  const make = (
    existing: Record<string, StoredRecord> | undefined,
    threads?: Record<string, { status?: string }>,
  ): KindStore => {
    const records = new Map<string, StoredRecord>();
    for (const [id, value] of Object.entries(existing ?? {})) {
      records.set(id, {
        ...(value.status !== undefined ? { status: value.status } : {}),
        ...(value.recordsDormantAct !== undefined ? { recordsDormantAct: value.recordsDormantAct } : {}),
      });
    }
    return { localRefs: new Map(), records, threadIds: new Set(Object.keys(threads ?? {})) };
  };
  return {
    npc: make(context.existing?.npcs),
    quest: make(context.existing?.quests, context.existing?.threads),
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

interface Normalizer {
  notices: Notice[];
  normalized: (path: string, message: string) => void;
  dropped: (path: string, message: string) => void;
  droppedLink: (path: string, message: string) => void;
}

function makeNormalizer(notices: Notice[]): Normalizer {
  return {
    notices,
    normalized: (path, message) =>
      notices.push(makeNotice(NOTICE_CODES.recordsItemNormalized, path, message)),
    dropped: (path, message) => notices.push(makeNotice(NOTICE_CODES.recordsItemDropped, path, message)),
    droppedLink: (path, message) => notices.push(makeNotice(NOTICE_CODES.recordsItemDropped, path, message)),
  };
}

// Required model text: non-empty after trim and truncated at a code-point
// limit at a word boundary. Returns null when the value is missing or empty.
function normalizedRequiredText(value: unknown, path: string, max: number, norm: Normalizer): string | null {
  if (typeof value !== "string" || value.trim().length === 0) return null;
  if (codePointLength(value) <= max) return value;
  const cut = truncateModelText(value, max);
  norm.normalized(path, "Text was shortened to its code point limit.");
  return cut.trim().length > 0 ? cut : null;
}

// learned is optional and never fails Records: a blank or non-string value
// drops with a debug notice. Internal whitespace runs, including newlines,
// collapse to one space before the bounds check. Over the limit, the text cuts
// at the last word boundary at or under the limit with a normalised notice. The
// cut keeps the final sentence punctuation. A single overlong token with no
// word boundary drops.
function parseLearned(raw: unknown, path: string, norm: Normalizer): string | undefined {
  if (raw === undefined) return undefined;
  if (raw === null) {
    norm.normalized(path, "An optional null field was omitted.");
    return undefined;
  }
  if (typeof raw !== "string") {
    norm.dropped(path, "The learned text is not a string and was dropped.");
    return undefined;
  }
  const text = raw.trim().replace(/\s+/gu, " ");
  if (text.length === 0) {
    norm.dropped(path, "The learned text is blank and was dropped.");
    return undefined;
  }
  if (!codePointsAtMost(text, PROBE_LIMITS.learnedMax)) {
    const cut = cutModelTextAtWordBoundary(text, PROBE_LIMITS.learnedMax, {
      keepSentencePunctuation: true,
    });
    if (cut === null) {
      norm.dropped(path, "The learned text is over the limit and was dropped.");
      return undefined;
    }
    norm.normalized(path, "The learned text was shortened to its code point limit.");
    return cut;
  }
  return text;
}

function normalizedOptionalText(
  raw: Record<string, unknown>,
  key: string,
  path: string,
  max: number,
  norm: Normalizer,
): { ok: boolean; value?: string } {
  if (!Object.prototype.hasOwnProperty.call(raw, key) || raw[key] === undefined) return { ok: true };
  if (raw[key] === null) {
    norm.normalized(path, "An optional null field was omitted.");
    return { ok: true };
  }
  if (typeof raw[key] !== "string") return { ok: false };
  const text = normalizedRequiredText(raw[key], path, max, norm);
  if (text === null) return { ok: false };
  return { ok: true, value: text };
}

function normalizeEnumWithNotice(
  raw: unknown,
  path: string,
  normalize: (value: unknown) => string | null,
  norm: Normalizer,
): string | null {
  const normalized = normalize(raw);
  if (normalized === null) return null;
  if (typeof raw === "string" && raw !== normalized) {
    norm.normalized(path, "The enum value was normalized.");
  }
  return normalized;
}

function resolveRequiredRef(
  kind: RecordKind,
  rawRef: unknown,
  stores: Record<RecordKind, KindStore>,
  norm: Normalizer,
  path: string,
): string | null {
  if (typeof rawRef === "number") {
    const numeric = bareNumericId(rawRef, 0);
    if (numeric === null) return null;
    const candidate = `${kind}:${numeric}`;
    if (!stores[kind].records.has(candidate)) return null;
    norm.normalized(path, "A bare numeric id was normalized to its exact record id.");
    return candidate;
  }
  if (typeof rawRef !== "string") return null;
  const ref = rawRef.trim();
  if (ref.length === 0) return null;
  if (ref.startsWith("new:")) {
    const pattern = kind === "fact" ? undefined : LOCAL_REF_PATTERNS[kind];
    if (!pattern || !pattern.test(ref)) return null;
    const resolved = stores[kind].localRefs.get(ref);
    if (resolved === undefined) return null;
    if (rawRef !== ref) norm.normalized(path, "The local reference was trimmed.");
    return resolved;
  }
  if (stores[kind].records.has(ref)) {
    if (rawRef !== ref) norm.normalized(path, "The reference was trimmed.");
    return ref;
  }
  return null;
}

function resolveOptionalRef(
  kind: "npc" | "quest" | "pressure",
  rawRef: unknown,
  stores: Record<RecordKind, KindStore>,
  norm: Normalizer,
  path: string,
): { present: boolean; value?: string; dropped: boolean; omitted: boolean } {
  if (rawRef === undefined) return { present: false, dropped: false, omitted: true };
  if (rawRef === null) {
    norm.normalized(path, "An optional null reference was omitted.");
    return { present: false, dropped: false, omitted: true };
  }
  if (typeof rawRef !== "string") return { present: true, dropped: true, omitted: false };
  const ref = rawRef.trim();
  if (ref.length === 0) return { present: true, dropped: true, omitted: false };
  if (ref.startsWith("new:")) {
    if (LOCAL_REF_PATTERNS[kind].test(ref)) {
      const resolved = stores[kind].localRefs.get(ref);
      if (resolved !== undefined) {
        if (rawRef !== ref) norm.normalized(path, "The local reference was trimmed.");
        return { present: true, value: resolved, dropped: false, omitted: false };
      }
    }
    return { present: true, dropped: true, omitted: false };
  }
  if (stores[kind].records.has(ref)) {
    if (rawRef !== ref) norm.normalized(path, "The reference was trimmed.");
    return { present: true, value: ref, dropped: false, omitted: false };
  }
  return { present: true, dropped: true, omitted: false };
}

function resolveOptionalAnyRef(
  rawRef: unknown,
  stores: Record<RecordKind, KindStore>,
  context: RecordsValidationContext,
  norm: Normalizer,
  path: string,
): { value?: string; dropped: boolean; omitted: boolean } {
  if (rawRef === undefined) return { dropped: false, omitted: true };
  if (rawRef === null) {
    norm.normalized(path, "An optional null reference was omitted.");
    return { dropped: false, omitted: true };
  }
  let reference = rawRef;
  let wrappedId = false;
  if (isPlainObject(rawRef)) {
    const keys = Object.keys(rawRef);
    if (keys.length === 1 && keys[0] === "id" && typeof rawRef.id === "string") {
      reference = rawRef.id;
      wrappedId = true;
    }
  }
  if (typeof reference !== "string") return { dropped: true, omitted: false };
  const accepted = (value: string): { value: string; dropped: false; omitted: false } => {
    if (wrappedId) norm.normalized(path, "A reference object was normalized to its exact id.");
    return { value, dropped: false, omitted: false };
  };
  if (isPlayerReference(reference, context.playerName)) {
    if (reference !== PLAYER_REF) norm.normalized(path, "The player reference was normalized.");
    return accepted(PLAYER_REF);
  }
  const ref = reference.trim();
  if (ref.length === 0) return { dropped: true, omitted: false };
  if (ref === PLAYER_REF) return accepted(PLAYER_REF);
  if (ref.startsWith("new:")) {
    for (const kind of ["npc", "quest", "pressure"] as const) {
      if (LOCAL_REF_PATTERNS[kind].test(ref)) {
        const resolved = stores[kind].localRefs.get(ref);
        if (resolved !== undefined) {
          if (reference !== ref) norm.normalized(path, "The local reference was trimmed.");
          return accepted(resolved);
        }
      }
    }
    return { dropped: true, omitted: false };
  }
  for (const kind of ["npc", "quest", "pressure", "fact"] as const) {
    if (stores[kind].records.has(ref)) {
      if (reference !== ref) norm.normalized(path, "The reference was trimmed.");
      return accepted(ref);
    }
  }
  return { dropped: true, omitted: false };
}

function resolvePlayerTarget(
  rawRef: unknown,
  stores: Record<RecordKind, KindStore>,
  context: RecordsValidationContext,
  norm: Normalizer,
  path: string,
): { value?: string; dropped: boolean } {
  if (typeof rawRef === "string" && isPlayerReference(rawRef, context.playerName)) {
    if (rawRef !== PLAYER_REF) norm.normalized(path, "The player reference was normalized.");
    return { value: PLAYER_REF, dropped: false };
  }
  const resolved = resolveOptionalRef("npc", rawRef, stores, norm, path);
  if (resolved.value !== undefined) return { value: resolved.value, dropped: false };
  return { dropped: true };
}

interface IndexedRaw {
  raw: unknown;
  index: number;
  currentIndex: number;
  path: string;
}

function normalizeOp(raw: unknown): string | null {
  return normalizeEnumToken(raw);
}

// Bounded normalization for the observed Records shape where create/add items
// omit op: requires a local create ref or non-empty fact text.
function implicitOpFor(kind: "npc" | "quest" | "fact", raw: unknown): "create" | "add" | null {
  if (!isPlainObject(raw) || raw.op !== undefined) return null;
  if (kind === "fact") {
    return typeof raw.text === "string" && raw.text.trim().length > 0 ? "add" : null;
  }
  const ref = typeof raw.ref === "string" ? raw.ref.trim() : "";
  return LOCAL_REF_PATTERNS[kind].test(ref) ? "create" : null;
}

function parseNpcOp(
  raw: unknown,
  index: number,
  currentIndex: number,
  path: string,
  stores: Record<RecordKind, KindStore>,
  context: RecordsValidationContext,
  norm: Normalizer,
  duplicateRefs: ReadonlySet<string> = new Set<string>(),
): ValidatedChanges["npcs"][number] | null {
  void index;
  if (!isPlainObject(raw)) {
    norm.dropped(path, "The NPC operation was not an object.");
    return null;
  }
  const op = normalizeEnumWithNotice(raw.op, `${path}.op`, normalizeOp, norm);
  if (op === "create") {
    if (hasProtectedKey(raw, NPC_CREATE_KEYS)) {
      norm.dropped(path, "An NPC operation with a protected field was removed.");
      return null;
    }
    const rawRef = typeof raw.ref === "string" ? raw.ref.trim() : "";
    if (!LOCAL_REF_PATTERNS.npc.test(rawRef) || duplicateRefs.has(rawRef)) {
      norm.dropped(path, "An NPC create reference is not valid.");
      return null;
    }
    if (rawRef !== raw.ref) norm.normalized(`${path}.ref`, "The local reference was trimmed.");
    const name = normalizedRequiredText(raw.name, `${path}.name`, NPC_TEXT_LIMITS.name, norm);
    if (name === null) {
      norm.dropped(path, "The NPC create name is not valid.");
      return null;
    }
    if (typeof raw.knownToPlayer !== "boolean") {
      norm.dropped(path, "Known to player must be a boolean.");
      return null;
    }
    const knownToPlayer = raw.knownToPlayer;
    const role = normalizedOptionalText(raw, "role", `${path}.role`, NPC_TEXT_LIMITS.role, norm);
    const summary = normalizedOptionalText(raw, "summary", `${path}.summary`, NPC_TEXT_LIMITS.summary, norm);
    const appearance = normalizedOptionalText(
      raw,
      "appearance",
      `${path}.appearance`,
      NPC_TEXT_LIMITS.appearance,
      norm,
    );
    const speech = normalizedOptionalText(raw, "speech", `${path}.speech`, NPC_TEXT_LIMITS.speech, norm);
    const want = normalizedOptionalText(raw, "want", `${path}.want`, NPC_TEXT_LIMITS.want, norm);
    const nextAction = normalizedOptionalText(
      raw,
      "nextAction",
      `${path}.nextAction`,
      NPC_TEXT_LIMITS.nextAction,
      norm,
    );
    const status = normalizedOptionalText(raw, "status", `${path}.status`, NPC_TEXT_LIMITS.status, norm);
    const learned = parseLearned(raw.learned, `${path}.learned`, norm);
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
      norm.dropped(path, "The NPC operation has an invalid text field.");
      return null;
    }
    const id = assignRecordId("npc", context.probeId, currentIndex);
    stores.npc.localRefs.set(rawRef, id);
    stores.npc.records.set(id, {});
    return {
      op: "create",
      id,
      name,
      knownToPlayer,
      ...(role.value !== undefined ? { role: role.value } : {}),
      ...(summary.value !== undefined ? { summary: summary.value } : {}),
      ...(appearance.value !== undefined ? { appearance: appearance.value } : {}),
      ...(speech.value !== undefined ? { speech: speech.value } : {}),
      ...(want.value !== undefined ? { want: want.value } : {}),
      ...(nextAction.value !== undefined ? { nextAction: nextAction.value } : {}),
      ...(status.value !== undefined ? { status: status.value } : {}),
      ...(learned !== undefined ? { learned } : {}),
    };
  }
  if (op === "update") {
    if (hasProtectedKey(raw, NPC_UPDATE_KEYS)) {
      norm.dropped(path, "An NPC operation with a protected field was removed.");
      return null;
    }
    const resolved = resolveRequiredRef("npc", raw.id, stores, norm, `${path}.id`);
    if (!resolved) {
      norm.dropped(path, "An NPC update target was not found.");
      return null;
    }
    const changes = raw.changes;
    if (!isPlainObject(changes)) {
      norm.dropped(path, "The NPC update changes are not valid.");
      return null;
    }
    const built: ValidatedNpcUpdate["changes"] = {};
    let fieldCount = 0;
    for (const key of Object.keys(changes)) {
      if (!NPC_CHANGE_KEYS.includes(key) && PROTECTED_FIELDS.has(key)) {
        norm.normalized(`${path}.changes.${key}`, "A protected change field was stripped.");
      }
    }
    const checks = Object.entries(NPC_TEXT_LIMITS) as Array<[NpcTextField, number]>;
    for (const [key, max] of checks) {
      if (!Object.prototype.hasOwnProperty.call(changes, key) || changes[key] === undefined) continue;
      if (changes[key] === null) {
        if (key === "name") {
          norm.dropped(path, "A required text field cannot be null.");
          return null;
        }
        norm.normalized(`${path}.changes.${key}`, "An optional null field was omitted.");
        continue;
      }
      if (typeof changes[key] !== "string") {
        norm.dropped(path, "The NPC update has an invalid text field.");
        return null;
      }
      const text = normalizedRequiredText(changes[key], `${path}.changes.${key}`, max, norm);
      if (text === null) {
        norm.dropped(path, "The NPC update has an invalid text field.");
        return null;
      }
      (built as Record<string, unknown>)[key] = text;
      fieldCount += 1;
    }
    if (
      Object.prototype.hasOwnProperty.call(changes, "knownToPlayer") &&
      changes.knownToPlayer !== undefined
    ) {
      if (changes.knownToPlayer === null) {
        norm.normalized(`${path}.changes.knownToPlayer`, "An optional null field was omitted.");
      } else if (typeof changes.knownToPlayer !== "boolean") {
        norm.dropped(path, "Known to player must be a boolean.");
        return null;
      } else {
        built.knownToPlayer = changes.knownToPlayer;
        fieldCount += 1;
      }
    }
    const learned = parseLearned(changes.learned, `${path}.changes.learned`, norm);
    if (learned !== undefined) {
      built.learned = learned;
      fieldCount += 1;
    }
    if (fieldCount === 0) {
      norm.dropped(path, "An NPC update has no retained fields.");
      return null;
    }
    return { op: "update", id: resolved, changes: built };
  }
  norm.dropped(path, "The NPC operation is not valid.");
  return null;
}

function parsePressureInput(
  raw: unknown,
  path: string,
  stores: Record<RecordKind, KindStore>,
  norm: Normalizer,
): ValidatedPressureUpdate | null {
  if (!isPlainObject(raw)) {
    norm.dropped(path, "The pressure status entry was not an object.");
    return null;
  }
  for (const key of Object.keys(raw)) {
    if (key === "id") continue;
    if (!PRESSURE_CHANGE_KEYS.includes(key as (typeof PRESSURE_CHANGE_KEYS)[number])) {
      if (PROTECTED_FIELDS.has(key)) {
        norm.normalized(`${path}.${key}`, "A protected pressure field was stripped.");
      }
    }
  }
  if (typeof raw.id !== "string" || !PRESSURE_ID_PATTERN.test(raw.id)) {
    norm.dropped(path, "The pressure status id is not valid.");
    return null;
  }
  if (!stores.pressure.records.has(raw.id)) {
    norm.dropped(path, "The pressure status target was not found.");
    return null;
  }
  const status = normalizeEnumWithNotice(
    raw.status,
    `${path}.status`,
    normalizePressureStatus,
    norm,
  ) as PressureStatus | null;
  if (status === null) {
    norm.dropped(path, "The pressure status is not valid.");
    return null;
  }
  const record = stores.pressure.records.get(raw.id);
  const current = record?.status ?? "active";
  if (status === current) return null;
  // A triggered pressure is a code-set latched state that code resolves at
  // chapter end. A Records proposal to set it back to active changes nothing,
  // so treat it as a no-op instead of a rejected transition.
  if (current === "triggered" && status === "active") return null;
  if (status === "resolved") {
    norm.dropped(path, "Records cannot resolve a pressure.");
    return null;
  }
  if (current === "dormant" && status === "active" && record?.recordsDormantAct === null) {
    norm.dropped(path, "Only the player can wake a pressure they set dormant.");
    return null;
  }
  if (!isAllowedPressureTransition(current, status)) {
    norm.dropped(path, "This pressure status change is not valid.");
    return null;
  }
  record!.status = status;
  return { op: "update", id: raw.id, changes: { status } };
}

function resolveThreadLink(
  rawRef: unknown,
  stores: Record<RecordKind, KindStore>,
  norm: Normalizer,
  path: string,
): string | undefined {
  if (typeof rawRef === "number") {
    if (bareNumericId(rawRef, 1) !== null) {
      const candidate = `thread:${rawRef}`;
      if (stores.quest.threadIds.has(candidate)) {
        norm.normalized(path, "A bare numeric thread id was normalized to its exact thread id.");
        return candidate;
      }
    }
    norm.droppedLink(path, "An unknown optional reference was removed.");
    return undefined;
  }
  if (typeof rawRef !== "string") {
    norm.droppedLink(path, "An unknown optional reference was removed.");
    return undefined;
  }
  const ref = rawRef.trim();
  if (THREAD_ID_PATTERN.test(ref)) {
    if (ref !== rawRef) norm.normalized(path, "The thread reference was trimmed.");
    return ref;
  }
  if (BARE_NUMERIC_THREAD_ID_PATTERN.test(ref)) {
    const candidate = `thread:${ref}`;
    if (stores.quest.threadIds.has(candidate)) {
      norm.normalized(path, "A bare numeric thread id was normalized to its exact thread id.");
      return candidate;
    }
  }
  norm.droppedLink(path, "An unknown optional reference was removed.");
  return undefined;
}

// Records returns due times as { days, part }. Days count ahead from the turn
// end; code converts the value to an absolute { day, part } time.
function parseDueTime(
  rawDue: unknown,
  path: string,
  turnEndTime: WorldTime,
  norm: Normalizer,
): WorldTime | undefined {
  if (rawDue === undefined) return undefined;
  if (rawDue === null) {
    norm.normalized(path, "An optional null field was omitted.");
    return undefined;
  }
  if (!isPlainObject(rawDue)) {
    norm.droppedLink(path, "The due time is not valid and was removed.");
    return undefined;
  }
  const extraKey = Object.keys(rawDue).find((key) => key !== "days" && key !== "part");
  if (
    extraKey !== undefined ||
    !isIntegerInRange(rawDue.days, 0, TIME_DAYS_MAX) ||
    !isTimePart(rawDue.part)
  ) {
    norm.droppedLink(path, "The due time is not valid and was removed.");
    return undefined;
  }
  const day = turnEndTime.day + (rawDue.days as number);
  if (day > TIME_DAY_MAX) {
    norm.droppedLink(path, "The due time passed Day 9999 and was removed.");
    return undefined;
  }
  const candidate: WorldTime = { day, part: rawDue.part as TimePart };
  if (compareWorldTime(candidate, turnEndTime) < 0) {
    norm.droppedLink(path, "A due time earlier than the turn end was removed.");
    return undefined;
  }
  return candidate;
}

interface SceneTimeProposalResult {
  time?: ValidatedSceneTime;
  issuePath?: string;
  issueMessage?: string;
}

function sceneTimeProposal(rawScene: unknown, context: RecordsValidationContext): SceneTimeProposalResult {
  if (!isPlainObject(rawScene) || hasProtectedKey(rawScene, SCENE_KEYS)) return {};
  if (
    !Object.prototype.hasOwnProperty.call(rawScene, "time") ||
    rawScene.time === undefined ||
    rawScene.time === null
  ) {
    return {};
  }
  const timePath = "records.scene.time";
  if (!isPlainObject(rawScene.time)) {
    return {
      issuePath: timePath,
      issueMessage: "The scene time is not valid and the time change was dropped.",
    };
  }
  const extraKey = Object.keys(rawScene.time).find(
    (key) => !(SCENE_TIME_KEYS as readonly string[]).includes(key),
  );
  if (extraKey !== undefined) {
    return {
      issuePath: timePath,
      issueMessage: "The scene time has an extra field and the time change was dropped.",
    };
  }
  const rawPart = rawScene.time.part;
  const partOk = typeof rawPart === "string" && (TIME_PARTS as readonly string[]).includes(rawPart);
  if (!partOk) {
    return {
      issuePath: `${timePath}.part`,
      issueMessage: "The time part is not valid and the time change was dropped.",
    };
  }
  if (context.opening) return { time: { part: rawPart as TimePart } };
  if (rawScene.time.days === undefined || rawScene.time.days === null) {
    return { time: { part: rawPart as TimePart } };
  }
  if (!isIntegerInRange(rawScene.time.days, 0, TIME_DAYS_MAX)) {
    return {
      issuePath: `${timePath}.days`,
      issueMessage: "Days must be an integer from 0 to 30 and the time change was dropped.",
    };
  }
  return { time: { part: rawPart as TimePart, days: rawScene.time.days as number } };
}

function recordsTurnEndTime(rawScene: unknown, context: RecordsValidationContext): WorldTime {
  const base: WorldTime = context.opening
    ? { day: 1, part: "morning" }
    : (context.parentTime ?? { day: 1, part: "morning" });
  const proposal = sceneTimeProposal(rawScene, context).time;
  if (proposal === undefined) return base;
  if (context.opening) return { day: 1, part: proposal.part };
  return advanceWorldTime(base, proposal) ?? base;
}

function parseQuestOp(
  raw: unknown,
  currentIndex: number,
  path: string,
  stores: Record<RecordKind, KindStore>,
  context: RecordsValidationContext,
  norm: Normalizer,
  duplicateRefs: ReadonlySet<string>,
  turnEndTime: WorldTime,
): ValidatedChanges["quests"][number] | null {
  if (!isPlainObject(raw)) {
    norm.dropped(path, "The quest operation was not an object.");
    return null;
  }
  const op = normalizeEnumWithNotice(raw.op, `${path}.op`, normalizeOp, norm);
  if (op === "create") {
    if (hasProtectedKey(raw, QUEST_CREATE_KEYS)) {
      norm.dropped(path, "A quest operation with a protected field was removed.");
      return null;
    }
    const rawRef = typeof raw.ref === "string" ? raw.ref.trim() : "";
    if (!LOCAL_REF_PATTERNS.quest.test(rawRef) || duplicateRefs.has(rawRef)) {
      norm.dropped(path, "A quest create reference is not valid.");
      return null;
    }
    if (rawRef !== raw.ref) norm.normalized(`${path}.ref`, "The local reference was trimmed.");
    const title = normalizedRequiredText(raw.title, `${path}.title`, QUEST_TEXT_LIMITS.title, norm);
    if (title === null) {
      norm.dropped(path, "The quest title is not valid.");
      return null;
    }
    const kindToken = normalizeEnumWithNotice(raw.kind, `${path}.kind`, normalizeEnumToken, norm);
    if (kindToken === null || !QUEST_KINDS.includes(kindToken as QuestKind)) {
      norm.dropped(path, "The quest kind is not valid.");
      return null;
    }
    const objective = normalizedRequiredText(
      raw.objective,
      `${path}.objective`,
      QUEST_TEXT_LIMITS.objective,
      norm,
    );
    if (objective === null) {
      norm.dropped(path, "The quest objective is not valid.");
      return null;
    }
    let status: "offered" | "active" = "offered";
    if (raw.status !== undefined && raw.status !== null) {
      const normalizedStatus = normalizeEnumWithNotice(
        raw.status,
        `${path}.status`,
        normalizeQuestStatus,
        norm,
      );
      if (normalizedStatus === "offered" || normalizedStatus === "active") {
        status = normalizedStatus;
      } else {
        norm.dropped(path, "The quest create status is not valid.");
        return null;
      }
    } else if (raw.status === null) {
      norm.normalized(`${path}.status`, "An optional null field was omitted.");
    }
    const stakes = normalizedOptionalText(raw, "stakes", `${path}.stakes`, QUEST_TEXT_LIMITS.stakes, norm);
    if (!stakes.ok) {
      norm.dropped(path, "The quest stakes are not valid.");
      return null;
    }
    let giver: string | undefined;
    if (raw.giver !== undefined) {
      const resolved = resolveOptionalRef("npc", raw.giver, stores, norm, `${path}.giver`);
      if (resolved.value !== undefined) giver = resolved.value;
      if (resolved.dropped) norm.droppedLink(`${path}.giver`, "An unknown optional reference was removed.");
    }
    let involved: string[] | undefined;
    if (raw.involved !== undefined) {
      if (raw.involved === null) {
        norm.normalized(`${path}.involved`, "An optional null list was omitted.");
      } else if (!Array.isArray(raw.involved)) {
        norm.droppedLink(`${path}.involved`, "An invalid optional list was removed.");
      } else {
        const resolvedList: string[] = [];
        raw.involved.forEach((entry, entryIndex) => {
          if (entryIndex >= PROBE_LIMITS.involvedMax) {
            norm.droppedLink(`${path}.involved[${entryIndex}]`, "A list entry over the limit was removed.");
            return;
          }
          const resolved = resolveOptionalRef("npc", entry, stores, norm, `${path}.involved[${entryIndex}]`);
          if (resolved.value !== undefined) resolvedList.push(resolved.value);
          else if (resolved.dropped) {
            norm.droppedLink(`${path}.involved[${entryIndex}]`, "An unknown optional reference was removed.");
          }
        });
        involved = resolvedList;
      }
    }
    let pressureId: string | undefined;
    if (raw.pressureId !== undefined) {
      const resolved = resolveOptionalRef("pressure", raw.pressureId, stores, norm, `${path}.pressureId`);
      if (resolved.value !== undefined) pressureId = resolved.value;
      if (resolved.dropped) {
        norm.droppedLink(`${path}.pressureId`, "An unknown optional reference was removed.");
      }
    }
    let threadId: string | undefined;
    if (raw.threadId !== undefined) {
      threadId = resolveThreadLink(raw.threadId, stores, norm, `${path}.threadId`);
    }
    const due = parseDueTime(raw.due, `${path}.due`, turnEndTime, norm);
    const id = assignRecordId("quest", context.probeId, currentIndex);
    stores.quest.localRefs.set(rawRef, id);
    stores.quest.records.set(id, { status });
    return {
      op: "create",
      id,
      title,
      kind: kindToken as QuestKind,
      status,
      objective,
      ...(stakes.value !== undefined ? { stakes: stakes.value } : {}),
      ...(giver !== undefined ? { giver } : {}),
      ...(involved !== undefined ? { involved } : {}),
      ...(pressureId !== undefined ? { pressureId } : {}),
      ...(threadId !== undefined ? { threadId } : {}),
      ...(due !== undefined ? { due } : {}),
    };
  }
  if (op === "update") {
    if (hasProtectedKey(raw, QUEST_UPDATE_KEYS)) {
      norm.dropped(path, "A quest operation with a protected field was removed.");
      return null;
    }
    const resolved = resolveRequiredRef("quest", raw.id, stores, norm, `${path}.id`);
    if (!resolved) {
      norm.dropped(path, "A quest update target was not found.");
      return null;
    }
    const changes = raw.changes;
    if (!isPlainObject(changes)) {
      norm.dropped(path, "The quest update changes are not valid.");
      return null;
    }
    for (const key of Object.keys(changes)) {
      if (!QUEST_CHANGE_KEYS.includes(key) && PROTECTED_FIELDS.has(key)) {
        norm.normalized(`${path}.changes.${key}`, "A protected change field was stripped.");
      }
    }
    const built: ValidatedQuestUpdate["changes"] = {};
    let fieldCount = 0;
    const textChecks = [
      { key: "title", optional: false },
      { key: "objective", optional: false },
      { key: "stakes", optional: true },
    ] as const;
    for (const { key, optional } of textChecks) {
      if (changes[key] === undefined) continue;
      if (changes[key] === null) {
        if (optional) {
          norm.normalized(`${path}.changes.${key}`, "An optional null field was omitted.");
          continue;
        }
        norm.dropped(path, "A required text field cannot be null.");
        return null;
      }
      if (typeof changes[key] !== "string") {
        norm.dropped(path, `The quest ${key} is not valid.`);
        return null;
      }
      const text = normalizedRequiredText(
        changes[key],
        `${path}.changes.${key}`,
        QUEST_TEXT_LIMITS[key],
        norm,
      );
      if (text === null) {
        norm.dropped(path, `The quest ${key} is not valid.`);
        return null;
      }
      built[key] = text;
      fieldCount += 1;
    }
    if (changes.status !== undefined) {
      if (changes.status === null) {
        norm.normalized(`${path}.changes.status`, "An optional null field was omitted.");
      } else {
        const status = normalizeEnumWithNotice(
          changes.status,
          `${path}.changes.status`,
          normalizeQuestStatus,
          norm,
        ) as QuestStatus | null;
        if (status === null) {
          norm.dropped(path, "The quest update status is not valid.");
          return null;
        }
        const record = stores.quest.records.get(resolved);
        const current = record?.status ?? "offered";
        if (status === current) {
          // Same status is a no-op and drops with no operation.
        } else if (!isAllowedQuestTransition(current, status)) {
          norm.dropped(path, "This quest status change is not valid.");
          return null;
        } else {
          record!.status = status;
          built.status = status;
          fieldCount += 1;
        }
      }
    }
    if (changes.pressureId !== undefined) {
      if (changes.pressureId === null) {
        norm.normalized(`${path}.changes.pressureId`, "An optional null reference was omitted.");
      } else {
        const link = resolveOptionalRef(
          "pressure",
          changes.pressureId,
          stores,
          norm,
          `${path}.changes.pressureId`,
        );
        if (link.value !== undefined) {
          built.pressureId = link.value;
          fieldCount += 1;
        } else if (link.dropped) {
          norm.droppedLink(`${path}.changes.pressureId`, "An unknown optional reference was removed.");
        }
      }
    }
    if (changes.threadId !== undefined) {
      if (changes.threadId === null) {
        norm.normalized(`${path}.changes.threadId`, "An optional null reference was omitted.");
      } else {
        const resolvedThread = resolveThreadLink(changes.threadId, stores, norm, `${path}.changes.threadId`);
        if (resolvedThread !== undefined) {
          built.threadId = resolvedThread;
          fieldCount += 1;
        }
      }
    }
    if (changes.due !== undefined) {
      if (changes.due === null) {
        built.due = null;
        fieldCount += 1;
      } else {
        const due = parseDueTime(changes.due, `${path}.changes.due`, turnEndTime, norm);
        if (due !== undefined) {
          built.due = due;
          fieldCount += 1;
        }
      }
    }
    if (fieldCount === 0) {
      norm.dropped(path, "A quest update has no retained fields.");
      return null;
    }
    return { op: "update", id: resolved, changes: built };
  }
  norm.dropped(path, "The quest operation is not valid.");
  return null;
}

function parseFactOp(
  raw: unknown,
  currentIndex: number,
  path: string,
  stores: Record<RecordKind, KindStore>,
  context: RecordsValidationContext,
  norm: Normalizer,
  turnEndTime: WorldTime,
): ValidatedChanges["facts"][number] | null {
  if (!isPlainObject(raw)) {
    norm.dropped(path, "The fact operation was not an object.");
    return null;
  }
  const op = normalizeFactOp(raw.op);
  if (op !== null && typeof raw.op === "string" && raw.op !== op) {
    norm.normalized(`${path}.op`, "The fact operation was normalized.");
  }
  if (op === "close") {
    if (hasProtectedKey(raw, FACT_CLOSE_KEYS)) {
      norm.dropped(path, "A fact operation with a protected field was removed.");
      return null;
    }
    const resolved = resolveRequiredRef("fact", raw.id, stores, norm, `${path}.id`);
    if (!resolved) {
      norm.dropped(path, "A fact close target was not found.");
      return null;
    }
    const record = stores.fact.records.get(resolved);
    if ((record?.status ?? "active") !== "active") {
      norm.dropped(path, "A fact that is not active cannot be closed.");
      return null;
    }
    record!.status = "closed";
    return { op: "close", id: resolved };
  }
  if (op === "add") {
    if (hasProtectedKey(raw, FACT_ADD_KEYS)) {
      norm.dropped(path, "A fact operation with a protected field was removed.");
      return null;
    }
    if (typeof raw.op === "string" && normalizeEnumToken(raw.op) !== raw.op) {
      // Accepted alias or enum normalization.
    }
    const text = normalizedRequiredText(raw.text, `${path}.text`, PROBE_LIMITS.factTextMax, norm);
    if (text === null) {
      norm.dropped(path, "The fact text is not valid.");
      return null;
    }
    const kindToken = normalizeEnumToken(raw.kind);
    let kind: FactKind;
    if (kindToken === null || !FACT_KINDS.includes(kindToken as FactKind)) {
      kind = "scene";
      const retired = kindToken === "revelation" || kindToken === "other";
      norm.normalized(
        `${path}.kind`,
        retired ? "A retired fact kind became scene." : "A missing or unknown fact kind became scene.",
      );
    } else if (raw.kind !== kindToken) {
      kind = kindToken as FactKind;
      norm.normalized(`${path}.kind`, "The fact kind was normalized.");
    } else {
      kind = kindToken as FactKind;
    }
    let about: string | undefined;
    if (raw.about !== undefined) {
      const resolved = resolveOptionalAnyRef(raw.about, stores, context, norm, `${path}.about`);
      if (resolved.value !== undefined) about = resolved.value;
      else if (resolved.dropped) {
        norm.droppedLink(`${path}.about`, "An unknown optional reference was removed.");
      }
    }
    let due: WorldTime | undefined;
    if (raw.due !== undefined && raw.due !== null && kind !== "promise" && kind !== "debt") {
      norm.droppedLink(
        `${path}.due`,
        "A due time is allowed only on a promise or debt fact and was removed.",
      );
    } else {
      due = parseDueTime(raw.due, `${path}.due`, turnEndTime, norm);
    }
    const id = assignRecordId("fact", context.probeId, currentIndex);
    stores.fact.records.set(id, { status: "active" });
    return {
      op: "add",
      id,
      text,
      kind,
      ...(about !== undefined ? { about } : {}),
      ...(due !== undefined ? { due } : {}),
    };
  }
  norm.dropped(path, "The fact operation is not valid.");
  return null;
}

function parseScene(
  raw: unknown,
  stores: Record<RecordKind, KindStore>,
  context: RecordsValidationContext,
  norm: Normalizer,
  npcChanges: ValidatedChanges["npcs"],
  claimedCreateRefs: ReadonlySet<string>,
): ValidatedSceneChange {
  // Narrow same-reply fallbacks for scene.present entries that standard
  // resolution would otherwise drop. Existing npc:N and prebound new:npc:N refs
  // have already resolved, so an existing ID always wins and an explicit
  // same-reply create link is never overridden.
  const resolvePresentAlias = (entry: unknown, current: readonly string[]): string | null => {
    if (typeof entry !== "string") return null;
    const ref = entry.trim();
    if (NPC_ID_PATTERN.test(ref)) {
      if (Object.prototype.hasOwnProperty.call(context.existing?.npcs ?? {}, ref)) return null;
      const targetId = stores.npc.localRefs.get(`new:${ref}`);
      if (targetId === undefined || current.includes(targetId)) return null;
      const creates = npcChanges.filter((op) => op.op === "create" && op.id === targetId);
      return creates.length === 1 ? targetId : null;
    }
    if (LOCAL_REF_PATTERNS.npc.test(ref)) {
      if (claimedCreateRefs.has(ref)) return null;
      const updateTargets = new Set<string>();
      for (const op of npcChanges) {
        if (op.op !== "update" || !NPC_ID_PATTERN.test(op.id)) continue;
        if (!Object.prototype.hasOwnProperty.call(context.existing?.npcs ?? {}, op.id)) continue;
        updateTargets.add(op.id);
      }
      if (updateTargets.size !== 1) return null;
      const [targetId] = updateTargets;
      if (targetId === undefined || current.includes(targetId)) return null;
      return targetId;
    }
    return null;
  };
  const fallbackLocation =
    context.opening || !context.parentSceneLocation ? "Location not recorded" : context.parentSceneLocation;
  let location = fallbackLocation;
  let present: string[] | undefined;
  let newScene: boolean | undefined;
  let time: ValidatedSceneTime | undefined;
  const rejectTime = (path: string, message: string) => {
    norm.notices.push(makeNotice(NOTICE_CODES.timeInvalid, path, message));
  };
  if (isPlainObject(raw)) {
    if (hasProtectedKey(raw, SCENE_KEYS)) {
      norm.dropped("records.scene", "A scene with a protected field was removed.");
    } else {
      if (raw.location === undefined || raw.location === null) {
        norm.dropped("records.scene.location", "The scene location was replaced by the previous location.");
      } else if (typeof raw.location === "string") {
        const text = normalizedRequiredText(
          raw.location,
          "records.scene.location",
          PROBE_LIMITS.sceneLocationMax,
          norm,
        );
        if (text !== null) location = text;
        else
          norm.dropped("records.scene.location", "The scene location was replaced by the previous location.");
      } else {
        norm.dropped("records.scene.location", "The scene location was replaced by the previous location.");
      }
      if (Object.prototype.hasOwnProperty.call(raw, "present") && raw.present !== undefined) {
        if (raw.present === null) {
          norm.normalized("records.scene.present", "An optional null list was omitted.");
        } else if (!Array.isArray(raw.present)) {
          norm.droppedLink("records.scene.present", "An invalid present list was removed.");
        } else {
          const resolvedList: string[] = [];
          raw.present.forEach((entry, entryIndex) => {
            if (entryIndex >= PROBE_LIMITS.scenePresentMax) {
              norm.droppedLink(
                `records.scene.present[${entryIndex}]`,
                "A present entry over the limit was removed.",
              );
              return;
            }
            const presentPath = `records.scene.present[${entryIndex}]`;
            const resolved = resolvePlayerTarget(entry, stores, context, norm, presentPath);
            if (resolved.value !== undefined) resolvedList.push(resolved.value);
            else if (resolved.dropped) {
              const alias = resolvePresentAlias(entry, resolvedList);
              if (alias !== null) {
                norm.normalized(
                  presentPath,
                  NPC_ID_PATTERN.test(typeof entry === "string" ? entry.trim() : "")
                    ? "An anticipated npc reference was matched to its same-reply create."
                    : "An unmatched local reference was matched to the single updated NPC.",
                );
                resolvedList.push(alias);
              } else {
                norm.droppedLink(presentPath, "An unknown present reference was removed.");
              }
            }
          });
          present = resolvedList;
        }
      }
      if (raw.newScene !== undefined && raw.newScene !== null) {
        if (typeof raw.newScene === "boolean") newScene = raw.newScene;
        else norm.dropped("records.scene.newScene", "newScene must be a boolean and was treated as false.");
      } else if (raw.newScene === null) {
        norm.normalized("records.scene.newScene", "An optional null field was omitted.");
      }
      if (Object.prototype.hasOwnProperty.call(raw, "time") && raw.time !== undefined && raw.time !== null) {
        const proposal = sceneTimeProposal(raw, context);
        if (proposal.issuePath !== undefined && proposal.issueMessage !== undefined) {
          rejectTime(proposal.issuePath, proposal.issueMessage);
        } else if (proposal.time !== undefined) {
          time = proposal.time;
        }
      }
    }
  } else {
    norm.dropped("records.scene.location", "The scene was not valid, so the previous location was kept.");
  }
  return {
    location,
    ...(present !== undefined ? { present } : {}),
    ...(newScene === true ? { newScene: true } : {}),
    ...(time !== undefined ? { time } : {}),
  };
}

const IDEA_LABEL_PATTERN = /^(say|do)(?:\s+idea)?\s*:\s*/iu;

interface StrippedIdeaLabels {
  kind: "say" | "do";
  text: string;
  labeled: boolean;
}

// Strip leading Say:, Do:, Say Idea:, and Do Idea: labels, including repeated
// labels and labels inside one wrapping quote pair. The last label sets kind.
function stripIdeaLabels(
  kind: "say" | "do",
  rawText: string,
  path: string,
  norm: Normalizer,
): StrippedIdeaLabels {
  let text = rawText.trim();
  let resultKind = kind;
  let labeled = false;
  let changed = true;
  while (changed) {
    changed = false;
    const match = IDEA_LABEL_PATTERN.exec(text);
    if (match !== null) {
      resultKind = match[1]!.toLowerCase() as "say" | "do";
      text = text.slice(match[0].length).trim();
      labeled = true;
      changed = true;
      continue;
    }
    const unwrapped = stripOneWrappingQuotePair(text);
    if (unwrapped !== text) {
      const inner = IDEA_LABEL_PATTERN.exec(unwrapped.trim());
      if (inner !== null) {
        resultKind = inner[1]!.toLowerCase() as "say" | "do";
        text = unwrapped.trim().slice(inner[0].length).trim();
        labeled = true;
        changed = true;
      }
    }
  }
  if (labeled) norm.normalized(`${path}.text`, "An Idea label was removed from the text.");
  return { kind: resultKind, text, labeled };
}

function normalizeIdeaText(
  kind: "say" | "do",
  rawText: string,
  path: string,
  norm: Normalizer,
): TurnSuggestion | null {
  let text = rawText;
  if (codePointLength(text) > PROBE_LIMITS.suggestionTextMax) {
    text = truncateModelText(text, PROBE_LIMITS.suggestionTextMax);
    norm.normalized(`${path}.text`, "Text was shortened to its code point limit.");
  }
  if (text.trim().length === 0) return null;
  const labeled = stripIdeaLabels(kind, text, path, norm);
  kind = labeled.kind;
  text = labeled.text;
  if (text.trim().length === 0) return null;
  if (kind === "say") {
    const stripped = stripOneWrappingQuotePair(text);
    if (stripped !== text.trim()) {
      norm.normalized(`${path}.text`, "One wrapping quote pair was removed from the Say Idea.");
    }
    text = stripped;
    if (text.trim().length === 0) return null;
    if (isSayCommand(text)) {
      norm.normalized(`${path}.kind`, "A Say Idea that starts with a command became a Do Idea.");
      return { kind: "do", text: text.trim() };
    }
    return { kind: "say", text: text.trim() };
  }
  return { kind: "do", text: text.trim() };
}

function parseThreadList(
  raw: unknown,
  path: string,
  norm: Normalizer,
  dropOnOpening: boolean,
  threadIds: ReadonlySet<string>,
): string[] {
  if (dropOnOpening) {
    if (raw !== undefined && (Array.isArray(raw) ? raw.length > 0 : raw !== null)) {
      norm.dropped(path, "Thread closure is dropped on the opening.");
    }
    return [];
  }
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) {
    norm.dropped(path, "The thread list was not an array and was cleared.");
    return [];
  }
  const result: string[] = [];
  const seen = new Set<string>();
  raw.forEach((entry, index) => {
    const entryPath = `${path}[${index}]`;
    if (index >= 3) {
      norm.dropped(entryPath, "A thread list entry over the limit was removed.");
      return;
    }
    let candidate: string | null = null;
    if (typeof entry === "number") {
      if (bareNumericId(entry, 1) !== null) {
        const numericId = `thread:${entry}`;
        if (threadIds.has(numericId)) {
          candidate = numericId;
          norm.normalized(entryPath, "A bare numeric thread id was normalized to its exact thread id.");
        }
      }
    } else if (typeof entry === "string") {
      const trimmed = entry.trim();
      if (THREAD_ID_PATTERN.test(trimmed)) {
        candidate = trimmed;
        if (trimmed !== entry) norm.normalized(entryPath, "The thread id was trimmed.");
      } else if (BARE_NUMERIC_THREAD_ID_PATTERN.test(trimmed)) {
        const numericId = `thread:${trimmed}`;
        if (threadIds.has(numericId)) {
          candidate = numericId;
          norm.normalized(entryPath, "A bare numeric thread id was normalized to its exact thread id.");
        }
      }
    }
    if (candidate === null) {
      norm.dropped(
        entryPath,
        typeof entry === "string" || typeof entry === "number"
          ? "The thread id is not valid."
          : "The thread id was not a string.",
      );
      return;
    }
    if (seen.has(candidate)) {
      norm.normalized(entryPath, "A duplicate thread id was removed.");
      return;
    }
    seen.add(candidate);
    result.push(candidate);
  });
  return result;
}

export function suggestionsForCheckOffer(
  suggestions: readonly TurnSuggestion[],
  hasCheckOffer: boolean,
): TurnSuggestion[] {
  return hasCheckOffer ? [] : [...suggestions];
}

interface ValidationSlot {
  raw: unknown;
  index: number;
  currentIndex: number;
  path: string;
}

function npcCreateCandidate(raw: unknown): boolean {
  if (!isPlainObject(raw)) return false;
  if (normalizeOp(raw.op) !== "create") return false;
  if (hasProtectedKey(raw, NPC_CREATE_KEYS)) return false;
  const ref = typeof raw.ref === "string" ? raw.ref.trim() : "";
  if (!LOCAL_REF_PATTERNS.npc.test(ref)) return false;
  if (typeof raw.name !== "string" || raw.name.trim().length === 0) return false;
  if (typeof raw.knownToPlayer !== "boolean") return false;
  for (const key of ["role", "summary", "appearance", "speech", "want", "nextAction", "status"]) {
    if (!Object.prototype.hasOwnProperty.call(raw, key)) continue;
    const value = raw[key];
    if (value === undefined || value === null) continue;
    if (typeof value !== "string" || value.trim().length === 0) return false;
  }
  return true;
}

function questCreateCandidate(raw: unknown): boolean {
  if (!isPlainObject(raw)) return false;
  if (normalizeOp(raw.op) !== "create") return false;
  if (hasProtectedKey(raw, QUEST_CREATE_KEYS)) return false;
  const ref = typeof raw.ref === "string" ? raw.ref.trim() : "";
  if (!LOCAL_REF_PATTERNS.quest.test(ref)) return false;
  if (typeof raw.title !== "string" || raw.title.trim().length === 0) return false;
  const kind = normalizeEnumToken(raw.kind);
  if (kind === null || !QUEST_KINDS.includes(kind as QuestKind)) return false;
  if (typeof raw.objective !== "string" || raw.objective.trim().length === 0) return false;
  if (raw.status !== undefined && raw.status !== null) {
    const status = normalizeQuestStatus(raw.status);
    if (status !== "offered" && status !== "active") return false;
  }
  if (raw.stakes !== undefined && raw.stakes !== null) {
    if (typeof raw.stakes !== "string" || raw.stakes.trim().length === 0) return false;
  }
  return true;
}

// Every local ref claimed by a raw NPC create in this reply, including creates
// later dropped as invalid, duplicate, or over a slot limit. A claimed ref is
// never an unambiguous reference to a single updated NPC.
function collectClaimedNpcCreateRefs(rawList: unknown): ReadonlySet<string> {
  const refs = new Set<string>();
  if (!Array.isArray(rawList)) return refs;
  for (const raw of rawList) {
    if (!isPlainObject(raw)) continue;
    if (normalizeOp(raw.op) !== "create" && implicitOpFor("npc", raw) !== "create") continue;
    if (typeof raw.ref !== "string") continue;
    const ref = raw.ref.trim();
    if (LOCAL_REF_PATTERNS.npc.test(ref)) refs.add(ref);
  }
  return refs;
}

function collectDuplicateRefs(rawList: readonly ValidationSlot[], kind: "npc" | "quest"): Set<string> {
  const counts = new Map<string, number>();
  for (const slot of rawList) {
    if (!isPlainObject(slot.raw)) continue;
    if (normalizeOp(slot.raw.op) !== "create") continue;
    if (typeof slot.raw.ref !== "string") continue;
    const ref = slot.raw.ref.trim();
    if (!LOCAL_REF_PATTERNS[kind].test(ref)) continue;
    counts.set(ref, (counts.get(ref) ?? 0) + 1);
  }
  const duplicates = new Set<string>();
  for (const [ref, count] of counts) {
    if (count > 1) duplicates.add(ref);
  }
  return duplicates;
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
  const norm = makeNormalizer(notices);
  const allowedTop = new Set<string>([...RECORDS_TOP_LEVEL_KEYS, ...RECORDS_OPTIONAL_TOP_LEVEL_KEYS]);
  for (const key of Object.keys(input)) {
    if (allowedTop.has(key)) continue;
    norm.dropped(`records.${key}`, "An unknown top-level field was removed.");
  }
  // Narrow compatibility alias (like the beta.12 boolean-quote fix in result.ts):
  // the schema's intentional asymmetry pairs `advanced` with `closedThreads`, so
  // models sometimes coin `advancedThreads`. Accept that one raw alias only when
  // canonical `advanced` is absent (canonical wins, never merged); the drop notice
  // for `advancedThreads` above still fires either way.
  const rawAdvanced = input.advanced === undefined ? input.advancedThreads : input.advanced;
  let recap = "";
  if (typeof input.recap === "string") {
    if (codePointLength(input.recap) > PROBE_LIMITS.recapMax) {
      recap = truncateModelText(input.recap, PROBE_LIMITS.recapMax);
      norm.normalized("records.recap", "The recap was shortened to its code point limit.");
    } else {
      recap = input.recap;
    }
  } else {
    norm.dropped("records.recap", "The recap was not a string and was cleared.");
  }
  let usedComplication = false;
  if (typeof input.usedComplication === "boolean") {
    usedComplication = input.usedComplication;
  } else {
    norm.dropped("records.usedComplication", "Used complication must be true or false.");
  }
  const suggestions: TurnSuggestion[] = [];
  const addIdea = (kind: "say" | "do", rawText: string, path: string) => {
    if (codePointLength(rawText) > PROBE_LIMITS.suggestionTextMax) {
      norm.normalized(`${path}.text`, "Text was shortened to its code point limit.");
    }
    const bounded = truncateModelText(rawText, PROBE_LIMITS.suggestionTextMax);
    const idea = normalizeIdeaText(kind, bounded, path, norm);
    if (idea === null) {
      norm.dropped(path, "The Idea fields are not valid.");
      return;
    }
    suggestions.push(idea);
  };
  if (!Array.isArray(input.suggestions)) {
    norm.dropped("records.suggestions", "Suggestions must be a list.");
  } else {
    input.suggestions.forEach((raw, index) => {
      const path = `records.suggestions[${index}]`;
      if (index >= PROBE_LIMITS.suggestionsMax) {
        norm.dropped(path, "An Idea over the limit was removed.");
        return;
      }
      if (typeof raw === "string") {
        const labeled = stripIdeaLabels("say", raw, path, norm);
        const plainText = labeled.text.trim();
        if (!labeled.labeled || plainText.length === 0) {
          norm.dropped(path, "The plain-text Idea needs a Say: or Do: prefix and text.");
          return;
        }
        norm.normalized(path, "A plain-text Idea was read from its Say or Do prefix.");
        addIdea(labeled.kind, plainText, path);
        return;
      }
      if (!isPlainObject(raw)) {
        norm.dropped(path, "The Idea was not an object.");
        return;
      }
      let kind = normalizeEnumWithNotice(raw.kind, `${path}.kind`, normalizeEnumToken, norm);
      if (kind === null || !SUGGESTION_KINDS.includes(kind as TurnSuggestion["kind"])) {
        // Bounded fallback: an Idea with no valid kind but op say or do takes
        // that op as its kind. Other invalid shapes still drop.
        const opKind = normalizeEnumToken(raw.op);
        if (opKind === "say" || opKind === "do") {
          kind = opKind;
          norm.normalized(`${path}.kind`, "The Idea kind came from its op.");
        } else {
          norm.dropped(path, "The Idea kind is not valid.");
          return;
        }
      }
      if (typeof raw.text !== "string") {
        norm.dropped(path, "The Idea text is not valid.");
        return;
      }
      addIdea(kind as "say" | "do", raw.text, path);
    });
  }
  let finaleHow: string | undefined;
  if (Object.prototype.hasOwnProperty.call(input, "finaleHow")) {
    const rawFinaleHow = input.finaleHow;
    if (rawFinaleHow === null) {
      norm.normalized("records.finaleHow", "An optional null field was omitted.");
    } else if (typeof rawFinaleHow !== "string") {
      norm.dropped("records.finaleHow", "The finaleHow text is not valid.");
    } else {
      const trimmed = rawFinaleHow.trim();
      if (trimmed.length === 0) {
        norm.dropped("records.finaleHow", "The finaleHow text is empty and was omitted.");
      } else {
        let bounded = trimmed;
        if (codePointLength(bounded) > PROBE_LIMITS.closeHowMax) {
          bounded = truncateModelText(bounded, PROBE_LIMITS.closeHowMax).trim();
          norm.normalized("records.finaleHow", "Text was shortened to its code point limit.");
        }
        if (bounded.length > 0) finaleHow = bounded;
      }
    }
  }
  if (context.checkPending === true && suggestions.length > 0) {
    suggestions.length = 0;
    norm.normalized("records.suggestions", "Ideas were removed because a roll is pending.");
  }

  let opIndex = 0;
  let budget = PROBE_LIMITS.opsTotalMax;
  const prepareSlots = (section: "npcs" | "pressures" | "quests" | "facts"): ValidationSlot[] => {
    const rawList = input[section];
    if (!Array.isArray(rawList)) {
      norm.dropped(`records.${section}`, "The records section was not a list.");
      return [];
    }
    const slots: ValidationSlot[] = [];
    let factAdds = 0;
    rawList.forEach((raw, index) => {
      const path = `records.${section}[${index}]`;
      const isFactClose = section === "facts" && isPlainObject(raw) && normalizeFactOp(raw.op) === "close";
      const overKindLimit =
        section === "facts"
          ? !isFactClose && factAdds >= PROBE_LIMITS.opsPerKindMax
          : index >= PROBE_LIMITS.opsPerKindMax;
      if (overKindLimit) {
        norm.dropped(path, "An operation over the kind limit was removed.");
        return;
      }
      if (section === "facts" && !isFactClose) factAdds += 1;
      const currentIndex = opIndex;
      opIndex += 1;
      if (budget <= 0) {
        norm.dropped(path, "An operation over the total limit was removed.");
        return;
      }
      budget -= 1;
      slots.push({ raw, index, currentIndex, path });
    });
    return slots;
  };

  // Slots consume operation indexes and total budget in the original section
  // order: npcs, pressures, quests, facts.
  const npcSlots = prepareSlots("npcs");
  const pressureSlots = prepareSlots("pressures");
  const questSlots = prepareSlots("quests");
  const factSlots = prepareSlots("facts");

  const normalizeImplicitOp = (slots: ValidationSlot[], kind: "npc" | "quest" | "fact"): void => {
    for (const slot of slots) {
      const inferred = implicitOpFor(kind, slot.raw);
      if (inferred === null) continue;
      slot.raw = { ...(slot.raw as Record<string, unknown>), op: inferred };
      norm.normalized(
        `${slot.path}.op`,
        inferred === "add"
          ? "A missing operation was treated as add."
          : "A missing operation was treated as create.",
      );
    }
  };
  normalizeImplicitOp(npcSlots, "npc");
  normalizeImplicitOp(questSlots, "quest");
  normalizeImplicitOp(factSlots, "fact");

  const stores = makeKindStores(context);
  const duplicateRefs = {
    npc: collectDuplicateRefs(npcSlots, "npc"),
    quest: collectDuplicateRefs(questSlots, "quest"),
  };

  // Bind scalar-valid local creates first, regardless of where references
  // appear in the response.
  const prebound = new Map<ValidationSlot, { kind: "npc" | "quest"; ref: string; id: string }>();
  for (const slot of npcSlots) {
    if (!npcCreateCandidate(slot.raw)) continue;
    const raw = slot.raw as Record<string, unknown>;
    const ref = (raw.ref as string).trim();
    if (duplicateRefs.npc.has(ref)) continue;
    const id = assignRecordId("npc", context.probeId, slot.currentIndex);
    stores.npc.localRefs.set(ref, id);
    stores.npc.records.set(id, {});
    prebound.set(slot, { kind: "npc", ref, id });
  }
  for (const slot of questSlots) {
    if (!questCreateCandidate(slot.raw)) continue;
    const raw = slot.raw as Record<string, unknown>;
    const ref = (raw.ref as string).trim();
    if (duplicateRefs.quest.has(ref)) continue;
    const id = assignRecordId("quest", context.probeId, slot.currentIndex);
    const status =
      raw.status !== undefined && raw.status !== null
        ? (normalizeQuestStatus(raw.status) as "offered" | "active")
        : "offered";
    stores.quest.localRefs.set(ref, id);
    stores.quest.records.set(id, { status });
    prebound.set(slot, { kind: "quest", ref, id });
  }

  const changes: ValidatedChanges = {
    npcs: [],
    quests: [],
    facts: [],
    pressures: [],
    threads: { advanced: [], closed: [] },
  };
  const turnEndTime = recordsTurnEndTime(input.scene, context);

  const isOpCreate = (slot: ValidationSlot): boolean =>
    isPlainObject(slot.raw) && normalizeOp(slot.raw.op) === "create";

  const npcCreateSlots = npcSlots.filter((slot) => isOpCreate(slot));
  const npcOtherSlots = npcSlots.filter((slot) => !isOpCreate(slot));
  for (const slot of npcCreateSlots) {
    const parsed = parseNpcOp(
      slot.raw,
      slot.index,
      slot.currentIndex,
      slot.path,
      stores,
      context,
      norm,
      duplicateRefs.npc,
    );
    if (parsed !== null) changes.npcs.push(parsed);
  }
  for (const slot of npcOtherSlots) {
    const parsed = parseNpcOp(
      slot.raw,
      slot.index,
      slot.currentIndex,
      slot.path,
      stores,
      context,
      norm,
      duplicateRefs.npc,
    );
    if (parsed !== null) changes.npcs.push(parsed);
  }

  for (const slot of pressureSlots) {
    const parsed = parsePressureInput(slot.raw, slot.path, stores, norm);
    if (parsed !== null) changes.pressures.push(parsed);
  }

  const questCreateSlots = questSlots.filter((slot) => isOpCreate(slot));
  const questOtherSlots = questSlots.filter((slot) => !isOpCreate(slot));
  for (const slot of questCreateSlots) {
    const parsed = parseQuestOp(
      slot.raw,
      slot.currentIndex,
      slot.path,
      stores,
      context,
      norm,
      duplicateRefs.quest,
      turnEndTime,
    );
    if (parsed !== null) changes.quests.push(parsed);
  }
  for (const slot of questOtherSlots) {
    const parsed = parseQuestOp(
      slot.raw,
      slot.currentIndex,
      slot.path,
      stores,
      context,
      norm,
      duplicateRefs.quest,
      turnEndTime,
    );
    if (parsed !== null) changes.quests.push(parsed);
  }

  for (const slot of factSlots) {
    const parsed = parseFactOp(slot.raw, slot.currentIndex, slot.path, stores, context, norm, turnEndTime);
    if (parsed !== null) changes.facts.push(parsed);
  }

  changes.threads = {
    advanced: parseThreadList(rawAdvanced, "records.advanced", norm, false, stores.quest.threadIds),
    closed: parseThreadList(
      input.closedThreads,
      "records.closedThreads",
      norm,
      context.opening,
      stores.quest.threadIds,
    ),
  };
  changes.scene = parseScene(
    input.scene,
    stores,
    context,
    norm,
    changes.npcs,
    collectClaimedNpcCreateRefs(input.npcs),
  );
  return {
    ok: true,
    value: {
      recap,
      suggestions,
      usedComplication,
      ...(finaleHow !== undefined ? { finaleHow } : {}),
      changes,
    },
    formatErrors: [],
    semanticErrors: [],
    notices: boundNotices(notices),
  };
}

export function responseRequiresRepair(result: RecordsValidationResult): boolean {
  return !result.ok;
}

export const RECORD_REF_PATTERNS = {
  npc: NPC_ID_PATTERN,
  quest: QUEST_ID_PATTERN,
  pressure: PRESSURE_ID_PATTERN,
  fact: FACT_ID_PATTERN,
  record: RECORD_ID_PATTERN,
  local: LOCAL_REF_PATTERN,
};
