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
  NPC_INACTIVE_STATUSES,
  NPC_TEXT_LIMITS,
  PLAYER_REF,
  PRESSURE_ID_PATTERN,
  PROBE_LIMITS,
  QUEST_ID_PATTERN,
  QUEST_TEXT_LIMITS,
  QUEST_KINDS,
  QUEST_STATUSES,
  RECORD_ID_PATTERN,
  RNG_KEY_PATTERN,
  THREAD_ID_PATTERN,
  type FactKind,
  type QuestKind,
  type QuestStatus,
} from "./limits.ts";
import { codePointLength, codePointsAtMost, tryCanonicalJson } from "./canonical.ts";
import {
  CHECK_ID_PATTERN,
  validatePendingCheck,
  type PendingCheck,
  type ValidatePendingCheckOptions,
} from "./check.ts";
import { rulesForVersion, RULES_VERSION } from "./rules.ts";
import { SAVE_VERSION } from "./save-version.ts";
import { isOpenQuestStatus } from "./transitions.ts";

export const WORLD_SCHEMA_VERSION = SAVE_VERSION;

export const WORLD_PRESSURE_STATUSES = ["active", "dormant", "resolved", "triggered"] as const;
export type WorldPressureStatus = (typeof WORLD_PRESSURE_STATUSES)[number];

export const WORLD_FACT_STATUSES = ["active", "closed"] as const;
export type WorldFactStatus = (typeof WORLD_FACT_STATUSES)[number];

export interface WorldCounters {
  npc: number;
  quest: number;
  pressure: number;
  fact: number;
  thread: number;
}

export const PLAN_THREAD_STAGES = ["open", "turned", "finale"] as const;
export type PlanThreadStage = (typeof PLAN_THREAD_STAGES)[number];

export interface PlanThreadCast {
  name: string;
  reason: string;
  npcId?: string;
}

export function clonePlanThreadCast(
  cast: readonly PlanThreadCast[] | undefined,
): PlanThreadCast[] | undefined {
  if (cast === undefined) return undefined;
  return cast.map((entry) => ({
    name: entry.name,
    reason: entry.reason,
    ...(entry.npcId !== undefined ? { npcId: entry.npcId } : {}),
  }));
}

export interface PlanThread {
  id: string;
  title: string;
  objective: string;
  lead: string;
  contact?: string;
  secret: string;
  turn: string;
  conclusion: string;
  cast?: PlanThreadCast[];
  stage: PlanThreadStage;
  stageAct: number;
  lastPushAct: number;
  // Act when the conclusion approach started, or 0 before the approach.
  conclusionDeliveredAct: number;
  lastProgressStoryPoint: number;
  lastProgressAct: number;
  addedAct: number;
  pushes: 0 | 1 | 2;
  inPlay: boolean;
}

export interface WorldPlan {
  hook: string;
  opening: string;
  threads: PlanThread[];
  idleActs: 0 | 1 | 2 | 3;
  actCount: number;
  lastReplanAttemptStoryPoint: number | null;
  // Act count of the latest Plan failure that returned no usable text. Null
  // when no notice is active. Drives the Play notice and the cold-Replan pause.
  planOutputExhaustedAct: number | null;
  chapter: number;
  chapterStartAct: number;
  story: number;
  storyStartChapter: number;
  storyChapters: number;
  mainVacant: boolean;
  pendingChapterEnd: string | null;
  closeHow: string | null;
  // Act when the closing arrival direction started, or 0 before it.
  closingDirectionAct: number;
  finaleIdleActs: 0 | 1 | 2 | 3 | 4;
  mainConclusionDue: boolean;
}

export function emptyWorldPlan(): WorldPlan {
  return {
    hook: "",
    opening: "",
    threads: [],
    idleActs: 0,
    actCount: 0,
    lastReplanAttemptStoryPoint: null,
    planOutputExhaustedAct: null,
    chapter: 1,
    chapterStartAct: 0,
    story: 1,
    storyStartChapter: 1,
    storyChapters: 3,
    mainVacant: false,
    pendingChapterEnd: null,
    closeHow: null,
    closingDirectionAct: 0,
    finaleIdleActs: 0,
    mainConclusionDue: false,
  };
}

export function isUnstartedPlan(plan: Pick<WorldPlan, "hook" | "opening" | "actCount">): boolean {
  return plan.hook.length === 0 && plan.opening.length === 0 && plan.actCount === 0;
}

// Story chapters count from the chapter where the story started. The global
// chapter never resets.
export function storyChapterOf(plan: Pick<WorldPlan, "chapter" | "storyStartChapter">): number {
  return plan.chapter - plan.storyStartChapter + 1;
}

export function isFinalStoryChapter(
  plan: Pick<WorldPlan, "chapter" | "storyStartChapter" | "storyChapters">,
): boolean {
  return storyChapterOf(plan) === plan.storyChapters;
}

export function storyEnded(
  plan: Pick<WorldPlan, "mainVacant" | "chapter" | "storyStartChapter" | "storyChapters">,
): boolean {
  return plan.mainVacant && plan.chapter - plan.storyStartChapter >= plan.storyChapters;
}

export function isInactiveNpcStatus(status: string): boolean {
  return (NPC_INACTIVE_STATUSES as readonly string[]).includes(status);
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
  knows?: string[];
}

// Knows lists oldest item first. This keeps the joined text of all lists within
// a code-point cap by dropping the oldest item from each list in turn. Lists
// with a lower tier drop first, after the higher-tier lists stay whole. A list
// with no tier entry uses tier 0.
export function capKnowsLists(
  entries: readonly { id: string; knows?: readonly string[] }[],
  maxCodePoints: number,
  tiers?: ReadonlyMap<string, number>,
): Map<string, string[]> {
  const lists = new Map<string, string[]>();
  for (const entry of entries) {
    if (entry.knows !== undefined && entry.knows.length > 0) lists.set(entry.id, [...entry.knows]);
  }
  const total = (): number => {
    let sum = 0;
    for (const list of lists.values()) sum += codePointLength(list.join("; "));
    return sum;
  };
  const dropRoundRobin = (ids: readonly string[]): boolean => {
    let dropped = false;
    for (const id of ids) {
      const list = lists.get(id);
      if (!list || list.length === 0) continue;
      list.shift();
      dropped = true;
      if (total() <= maxCodePoints) break;
    }
    return dropped;
  };
  const groups = new Map<number, string[]>();
  for (const id of lists.keys()) {
    const tier = tiers?.get(id) ?? 0;
    const group = groups.get(tier);
    if (group) group.push(id);
    else groups.set(tier, [id]);
  }
  const orderedGroups = [...groups.entries()]
    .sort((left, right) => left[0] - right[0])
    .map((entry) => entry[1]);
  while (total() > maxCodePoints) {
    let dropped = false;
    for (const group of orderedGroups) {
      if (dropRoundRobin(group)) {
        dropped = true;
        break;
      }
    }
    if (!dropped) break;
  }
  return lists;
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
  threadId?: string;
  due: WorldTime | null;
  dueShownStoryPoint: number | null;
}

export type PressureMoves = [string, string, string, string];

export interface WorldPressure {
  id: string;
  name: string;
  goal: string;
  sign: string;
  consequence: string;
  status: WorldPressureStatus;
  clock: { segments: number; filled: number };
  cadence: number;
  lastMoveStoryPoint: number;
  nudgedStoryPoint: number | null;
  moves: PressureMoves;
  triggerShown: boolean;
  recordsDormantAct: number | null;
}

export interface WorldFact {
  id: string;
  text: string;
  kind: FactKind;
  aboutId?: string;
  status: WorldFactStatus;
  due: WorldTime | null;
  dueShownStoryPoint: number | null;
}

// The move text a pressure delivers at its next filled clock segment.
export function pressureMoveFor(pressure: Pick<WorldPressure, "moves" | "clock">): string {
  const index = Math.max(0, Math.min(pressure.moves.length - 1, pressure.clock.filled));
  return pressure.moves[index] ?? pressure.moves[pressure.moves.length - 1] ?? "";
}

export interface WorldScene {
  location: string;
  presentIds: string[];
}

export const TIME_PARTS = ["morning", "afternoon", "evening", "night"] as const;
export type TimePart = (typeof TIME_PARTS)[number];

export const TIME_DAY_MIN = 1;
export const TIME_DAY_MAX = 9999;
export const TIME_DAYS_MAX = 30;

export interface WorldTime {
  day: number;
  part: TimePart;
}

export function formatWorldTime(time: WorldTime): string {
  return `Day ${time.day}, ${time.part}`;
}

// Advances the scene clock from a Records proposal. A positive day count
// replaces the inferred midnight wrap. Returns null when the day passes 9999.
export function advanceWorldTime(
  current: WorldTime,
  proposal: { part: TimePart; days?: number },
): WorldTime | null {
  const oldIndex = TIME_PARTS.indexOf(current.part);
  const newIndex = TIME_PARTS.indexOf(proposal.part);
  if (oldIndex < 0 || newIndex < 0) return null;
  const days = proposal.days !== undefined && proposal.days > 0 ? proposal.days : 0;
  const day = days > 0 ? current.day + days : current.day + (newIndex < oldIndex ? 1 : 0);
  if (!Number.isInteger(day) || day < TIME_DAY_MIN || day > TIME_DAY_MAX) return null;
  return { day, part: proposal.part };
}

export function isTimePart(value: unknown): value is TimePart {
  return typeof value === "string" && (TIME_PARTS as readonly string[]).includes(value);
}

export function compareWorldTime(left: WorldTime, right: WorldTime): number {
  if (left.day !== right.day) return left.day < right.day ? -1 : 1;
  const leftPart = TIME_PARTS.indexOf(left.part);
  const rightPart = TIME_PARTS.indexOf(right.part);
  if (leftPart === rightPart) return 0;
  return leftPart < rightPart ? -1 : 1;
}

export function sameWorldTime(left: WorldTime | null, right: WorldTime | null): boolean {
  if (left === null || right === null) return left === right;
  return left.day === right.day && left.part === right.part;
}

export interface DueFactLike {
  id: string;
  text: string;
  status: string;
  due: WorldTime | null;
  dueShownStoryPoint: number | null;
}

export interface DueQuestLike {
  id: string;
  title: string;
  status: string;
  due: WorldTime | null;
  dueShownStoryPoint: number | null;
}

export interface DueRecord {
  recordKind: "fact" | "quest";
  recordId: string;
  text: string;
  due: WorldTime;
}

function recordIdNumber(id: string): number {
  const separator = id.lastIndexOf(":");
  const numeric = Number(id.slice(separator + 1));
  return Number.isFinite(numeric) ? numeric : Number.MAX_SAFE_INTEGER;
}

export function compareDueRecords(left: DueRecord, right: DueRecord): number {
  const timeCompare = compareWorldTime(left.due, right.due);
  if (timeCompare !== 0) return timeCompare;
  const leftNumber = recordIdNumber(left.recordId);
  const rightNumber = recordIdNumber(right.recordId);
  if (leftNumber !== rightNumber) return leftNumber - rightNumber;
  return left.recordKind < right.recordKind ? -1 : left.recordKind > right.recordKind ? 1 : 0;
}

// Open records with a due time that the Narrator has not shown yet, soonest
// first.
export function openDueRecords(snapshot: {
  facts: readonly DueFactLike[];
  quests: readonly DueQuestLike[];
}): DueRecord[] {
  const records: DueRecord[] = [];
  for (const fact of snapshot.facts) {
    if (fact.status !== "active" || fact.due === null) continue;
    if (fact.dueShownStoryPoint !== null) continue;
    records.push({
      recordKind: "fact",
      recordId: fact.id,
      text: fact.text,
      due: fact.due,
    });
  }
  for (const quest of snapshot.quests) {
    if (!isOpenQuestStatus(quest.status)) continue;
    if (quest.due === null) continue;
    if (quest.dueShownStoryPoint !== null) continue;
    records.push({
      recordKind: "quest",
      recordId: quest.id,
      text: quest.title,
      due: quest.due,
    });
  }
  records.sort(compareDueRecords);
  return records;
}

// The soonest open, unshown due record at or before the given time.
export function selectDueRecord(
  snapshot: { facts: readonly DueFactLike[]; quests: readonly DueQuestLike[] },
  now: WorldTime,
): DueRecord | null {
  const due = openDueRecords(snapshot);
  const first = due[0];
  if (!first) return null;
  return compareWorldTime(first.due, now) <= 0 ? first : null;
}

export interface CarryingFactLike {
  id?: string;
  text: string;
  kind?: FactKind;
  status: string;
}

function activePossessionFacts(facts: readonly CarryingFactLike[]): CarryingFactLike[] {
  return facts.filter(
    (fact) => fact.kind === "possession" && fact.status === "active" && fact.text.trim().length > 0,
  );
}

// Active possession facts, in fact order, with their text as written.
export function carryingItems(facts: readonly CarryingFactLike[]): string[] {
  return activePossessionFacts(facts).map((fact) => fact.text.trim());
}

function renderCarryingList(entries: readonly string[]): string {
  if (entries.length === 0) {
    return "Carrying (complete list): nothing. Anything not listed, including money, is not carried.";
  }
  const list = entries.join("; ");
  const end = /[.!?]$/u.test(list) ? "" : ".";
  return `Carrying (complete list): ${list}${end} Nothing else; anything not listed, including money, is not carried.`;
}

export function carryingLine(snapshot: { facts: readonly CarryingFactLike[] }): string {
  return renderCarryingList(carryingItems(snapshot.facts));
}

// Records closes possession facts by fact id. Its Carrying line lists each
// active possession fact id with its text once; closed items stay absent.
export function recordsCarryingLine(snapshot: { facts: readonly CarryingFactLike[] }): string {
  return renderCarryingList(
    activePossessionFacts(snapshot.facts).map((fact) =>
      fact.id ? `[${fact.id}] ${fact.text.trim()}` : fact.text.trim(),
    ),
  );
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
  plan: WorldPlan;
  npcs: WorldNpc[];
  quests: WorldQuest[];
  pressures: WorldPressure[];
  facts: WorldFact[];
  scene: WorldScene;
  time: WorldTime;
  pendingCheck: PendingCheck | null;
  pendingMove: PendingMove | null;
  carriedEvents: WorldCarriedEvent[];
  causeLog: WorldCauseLogEntry[];
}

export type WorldValidationResult =
  { ok: true; value: WorldSnapshot } | { ok: false; errors: ValidationIssue[] };

// Scene facts and clues without a valid NPC or quest link are scene-scoped.
// They close on a new scene and count toward the scene cap.
export function isSceneScopedFact(
  fact: Pick<WorldFact, "kind" | "aboutId">,
  snapshot: Pick<WorldSnapshot, "npcs" | "quests">,
): boolean {
  if (fact.kind === "scene") return true;
  if (fact.kind !== "clue") return false;
  const aboutId = fact.aboutId;
  if (aboutId === undefined) return true;
  return !(
    snapshot.npcs.some((npc) => npc.id === aboutId) || snapshot.quests.some((quest) => quest.id === aboutId)
  );
}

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
  "plan",
  "npcs",
  "quests",
  "pressures",
  "facts",
  "scene",
  "time",
  "pendingCheck",
  "pendingMove",
  "carriedEvents",
  "causeLog",
] as const;

const COUNTER_KEYS = ["npc", "quest", "pressure", "fact", "thread"] as const;
const PLAN_KEYS = [
  "hook",
  "opening",
  "threads",
  "idleActs",
  "actCount",
  "lastReplanAttemptStoryPoint",
  "planOutputExhaustedAct",
  "chapter",
  "chapterStartAct",
  "story",
  "storyStartChapter",
  "storyChapters",
  "mainVacant",
  "pendingChapterEnd",
  "closeHow",
  "closingDirectionAct",
  "finaleIdleActs",
  "mainConclusionDue",
] as const;
const PLAN_THREAD_KEYS = [
  "id",
  "title",
  "objective",
  "lead",
  "contact",
  "secret",
  "turn",
  "conclusion",
  "cast",
  "stage",
  "stageAct",
  "lastPushAct",
  "conclusionDeliveredAct",
  "lastProgressStoryPoint",
  "lastProgressAct",
  "addedAct",
  "pushes",
  "inPlay",
] as const;
const CAST_KEYS = ["name", "reason", "npcId"] as const;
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
  "knows",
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
  "threadId",
  "due",
  "dueShownStoryPoint",
] as const;
const PRESSURE_KEYS = [
  "id",
  "name",
  "goal",
  "sign",
  "consequence",
  "status",
  "clock",
  "cadence",
  "lastMoveStoryPoint",
  "nudgedStoryPoint",
  "moves",
  "triggerShown",
  "recordsDormantAct",
] as const;
const FACT_KEYS = ["id", "text", "kind", "aboutId", "status", "due", "dueShownStoryPoint"] as const;
const SCENE_KEYS = ["location", "presentIds"] as const;
const TIME_KEYS = ["day", "part"] as const;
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
  if (codePointLength(value) < min) {
    errors.push(issue(path, `${code}.too_short`, "The value is too short."));
    return false;
  }
  if (!codePointsAtMost(value, max)) {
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

function checkRecordDue(
  value: unknown,
  path: string,
  code: string,
  errors: ValidationIssue[],
): WorldTime | null {
  if (value === undefined) {
    errors.push(issue(path, `${code}.required`, "Due is required and must be null or a valid time."));
    return null;
  }
  if (value === null) return null;
  if (!isPlainObject(value)) {
    errors.push(issue(path, `${code}.type`, "Due must be an object or null."));
    return null;
  }
  const recordErrors = unknownKeys(value, TIME_KEYS, path, 16);
  if (!isIntegerInRange(value.day, TIME_DAY_MIN, TIME_DAY_MAX)) {
    recordErrors.push(issue(`${path}.day`, `${code}.day`, "Due day must be an integer from 1 to 9999."));
  }
  if (!isTimePart(value.part)) {
    recordErrors.push(issue(`${path}.part`, `${code}.part`, "Due part is not valid."));
  }
  if (recordErrors.length > 0) {
    for (const entry of recordErrors) errors.push(entry);
    return null;
  }
  return { day: value.day as number, part: value.part as TimePart };
}

function checkDueShownStoryPoint(
  value: unknown,
  path: string,
  code: string,
  snapshotStoryPoint: unknown,
  errors: ValidationIssue[],
): number | null {
  if (value === undefined) {
    errors.push(
      issue(path, `${code}.required`, "Due shown story point is required and must be null or a number."),
    );
    return null;
  }
  if (value === null) return null;
  if (!isIntegerInRange(value, 1, 1_000_000_000)) {
    errors.push(issue(path, `${code}.invalid`, "Due shown story point must be null or a positive integer."));
    return null;
  }
  if (
    isIntegerInRange(snapshotStoryPoint, 1, 1_000_000_000) &&
    (value as number) > (snapshotStoryPoint as number)
  ) {
    errors.push(issue(path, `${code}.future`, "Due shown story point is in the future."));
    return null;
  }
  return value as number;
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
    pushError(issue("schemaVersion", "schemaVersion.invalid", `Schema version must be ${SAVE_VERSION}.`));
  }
  const rules = typeof input.rulesVersion === "number" ? rulesForVersion(input.rulesVersion) : null;
  if (!rules || input.rulesVersion !== RULES_VERSION) {
    pushError(issue("rulesVersion", "rulesVersion.invalid", `Rules version must be ${SAVE_VERSION}.`));
    if (bounded) return { ok: false, errors: errors.slice(0, errorLimit) };
  }
  if (!isIntegerInRange(input.storyPoint, 1, 1_000_000_000)) {
    pushError(issue("storyPoint", "storyPoint.invalid", "Story point must be a positive integer."));
  }
  if (typeof input.rngKey !== "string" || !RNG_KEY_PATTERN.test(input.rngKey)) {
    pushError(issue("rngKey", "rngKey.invalid", "Rng key must be 32 lowercase hex characters."));
  }
  const counters: WorldCounters = { npc: 0, quest: 0, pressure: 0, fact: 0, thread: 0 };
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

  let plan: WorldPlan = emptyWorldPlan();
  const planThreadIds = new Set<string>();
  if (!isPlainObject(input.plan)) {
    pushError(issue("plan", "plan.type", "Plan must be an object."));
  } else {
    const rawPlan = input.plan;
    const planRemaining = () => Math.max(0, errorLimit - errors.length);
    if (planRemaining() > 0) {
      pushIssues(unknownKeys(rawPlan, PLAN_KEYS, "plan", planRemaining()));
    }
    const hook = typeof rawPlan.hook === "string" ? rawPlan.hook : "";
    const opening = typeof rawPlan.opening === "string" ? rawPlan.opening : "";
    if (typeof rawPlan.hook !== "string") {
      pushError(issue("plan.hook", "plan.hook.type", "Plan hook must be a string."));
    } else if (!codePointsAtMost(hook, PROBE_LIMITS.chapterHookMax)) {
      pushError(issue("plan.hook", "plan.hook.too_long", "Plan hook is too long."));
    }
    if (typeof rawPlan.opening !== "string") {
      pushError(issue("plan.opening", "plan.opening.type", "Plan opening must be a string."));
    } else if (!codePointsAtMost(opening, PROBE_LIMITS.planOpeningMax)) {
      pushError(issue("plan.opening", "plan.opening.too_long", "Plan opening is too long."));
    }
    const unstarted =
      typeof rawPlan.hook === "string" &&
      typeof rawPlan.opening === "string" &&
      rawPlan.hook.length === 0 &&
      rawPlan.opening.length === 0 &&
      Array.isArray(rawPlan.threads) &&
      rawPlan.threads.length === 0 &&
      rawPlan.actCount === 0 &&
      rawPlan.idleActs === 0 &&
      rawPlan.lastReplanAttemptStoryPoint === null &&
      rawPlan.planOutputExhaustedAct === null &&
      rawPlan.chapter === 1 &&
      rawPlan.chapterStartAct === 0 &&
      rawPlan.story === 1 &&
      rawPlan.storyStartChapter === 1 &&
      rawPlan.storyChapters === 3 &&
      rawPlan.mainVacant === false &&
      rawPlan.pendingChapterEnd === null &&
      rawPlan.closeHow === null &&
      rawPlan.closingDirectionAct === 0 &&
      rawPlan.finaleIdleActs === 0 &&
      rawPlan.mainConclusionDue === false;
    if (!unstarted) {
      if (typeof rawPlan.hook === "string" && rawPlan.hook.trim().length === 0) {
        pushError(issue("plan.hook", "plan.hook.required", "Plan hook must not be empty."));
      }
      if (typeof rawPlan.opening === "string" && rawPlan.opening.trim().length === 0) {
        pushError(issue("plan.opening", "plan.opening.required", "Plan opening must not be empty."));
      }
    }
    if (
      rawPlan.idleActs !== 0 &&
      rawPlan.idleActs !== 1 &&
      rawPlan.idleActs !== 2 &&
      rawPlan.idleActs !== 3
    ) {
      pushError(issue("plan.idleActs", "plan.idleActs", "Idle acts must be 0, 1, 2, or 3."));
    }
    if (!isIntegerInRange(rawPlan.actCount, 0, 1_000_000_000)) {
      pushError(issue("plan.actCount", "plan.actCount", "Act count must be a non-negative integer."));
    }
    if (
      rawPlan.lastReplanAttemptStoryPoint !== null &&
      !isIntegerInRange(rawPlan.lastReplanAttemptStoryPoint, 1, 1_000_000_000)
    ) {
      pushError(
        issue(
          "plan.lastReplanAttemptStoryPoint",
          "plan.lastReplanAttemptStoryPoint",
          "Last Replan story point must be null or a positive integer.",
        ),
      );
    } else if (
      isIntegerInRange(rawPlan.lastReplanAttemptStoryPoint, 1, 1_000_000_000) &&
      isIntegerInRange(input.storyPoint, 1, 1_000_000_000) &&
      rawPlan.lastReplanAttemptStoryPoint > input.storyPoint
    ) {
      pushError(
        issue(
          "plan.lastReplanAttemptStoryPoint",
          "plan.lastReplanAttemptStoryPoint",
          "Last Replan story point is in the future.",
        ),
      );
    }
    if (
      rawPlan.planOutputExhaustedAct !== null &&
      !isIntegerInRange(rawPlan.planOutputExhaustedAct, 0, 1_000_000_000)
    ) {
      pushError(
        issue(
          "plan.planOutputExhaustedAct",
          "plan.planOutputExhaustedAct",
          "Plan output exhaustion act must be null or a non-negative integer.",
        ),
      );
    } else if (
      isIntegerInRange(rawPlan.planOutputExhaustedAct, 0, 1_000_000_000) &&
      isIntegerInRange(rawPlan.actCount, 0, 1_000_000_000) &&
      rawPlan.planOutputExhaustedAct > rawPlan.actCount
    ) {
      pushError(
        issue(
          "plan.planOutputExhaustedAct",
          "plan.planOutputExhaustedAct",
          "Plan output exhaustion act is in the future.",
        ),
      );
    }
    if (!isIntegerInRange(rawPlan.chapter, 1, 1_000_000_000)) {
      pushError(issue("plan.chapter", "plan.chapter", "Chapter must be a positive integer."));
    }
    if (!isIntegerInRange(rawPlan.chapterStartAct, 0, 1_000_000_000)) {
      pushError(
        issue(
          "plan.chapterStartAct",
          "plan.chapterStartAct",
          "Chapter start act must be a non-negative integer.",
        ),
      );
    } else if (
      isIntegerInRange(rawPlan.actCount, 0, 1_000_000_000) &&
      rawPlan.chapterStartAct > rawPlan.actCount
    ) {
      pushError(issue("plan.chapterStartAct", "plan.chapterStartAct", "Chapter start act is in the future."));
    }
    if (!isIntegerInRange(rawPlan.story, 1, 1_000_000_000)) {
      pushError(issue("plan.story", "plan.story", "Story must be a positive integer."));
    }
    if (!isIntegerInRange(rawPlan.storyStartChapter, 1, 1_000_000_000)) {
      pushError(
        issue(
          "plan.storyStartChapter",
          "plan.storyStartChapter",
          "Story start chapter must be a positive integer.",
        ),
      );
    } else if (
      isIntegerInRange(rawPlan.chapter, 1, 1_000_000_000) &&
      rawPlan.storyStartChapter > rawPlan.chapter
    ) {
      pushError(
        issue(
          "plan.storyStartChapter",
          "plan.storyStartChapter.range",
          "Story start chapter must not be after the current chapter.",
        ),
      );
    }
    if (!isIntegerInRange(rawPlan.storyChapters, 2, 4)) {
      pushError(
        issue("plan.storyChapters", "plan.storyChapters", "Story chapters must be an integer from 2 to 4."),
      );
    }
    if (typeof rawPlan.mainVacant !== "boolean") {
      pushError(issue("plan.mainVacant", "plan.mainVacant", "Main vacant must be a boolean."));
    }
    if (
      rawPlan.pendingChapterEnd !== null &&
      (typeof rawPlan.pendingChapterEnd !== "string" || !THREAD_ID_PATTERN.test(rawPlan.pendingChapterEnd))
    ) {
      pushError(
        issue(
          "plan.pendingChapterEnd",
          "plan.pendingChapterEnd",
          "Pending chapter end must be null or a thread id.",
        ),
      );
    }
    if (rawPlan.closeHow !== null) {
      if (typeof rawPlan.closeHow !== "string") {
        pushError(issue("plan.closeHow", "plan.closeHow.type", "Plan closeHow must be null or a string."));
      } else if (rawPlan.closeHow.trim().length === 0) {
        pushError(issue("plan.closeHow", "plan.closeHow.required", "Plan closeHow must not be empty."));
      } else if (!codePointsAtMost(rawPlan.closeHow, PROBE_LIMITS.closeHowMax)) {
        pushError(issue("plan.closeHow", "plan.closeHow.too_long", "Plan closeHow is too long."));
      } else if (rawPlan.pendingChapterEnd === null) {
        pushError(
          issue("plan.closeHow", "plan.closeHow.pending", "Plan closeHow requires a pending chapter end."),
        );
      }
    }
    if (!isIntegerInRange(rawPlan.closingDirectionAct, 0, 1_000_000_000)) {
      pushError(
        issue(
          "plan.closingDirectionAct",
          "plan.closingDirectionAct",
          "Closing direction act must be a non-negative integer.",
        ),
      );
    } else if (
      isIntegerInRange(rawPlan.actCount, 0, 1_000_000_000) &&
      rawPlan.closingDirectionAct > rawPlan.actCount
    ) {
      pushError(
        issue(
          "plan.closingDirectionAct",
          "plan.closingDirectionAct",
          "Closing direction act is in the future.",
        ),
      );
    }
    if (!isIntegerInRange(rawPlan.finaleIdleActs, 0, 4)) {
      pushError(
        issue(
          "plan.finaleIdleActs",
          "plan.finaleIdleActs",
          "Finale idle acts must be an integer from 0 to 4.",
        ),
      );
    }
    if (typeof rawPlan.mainConclusionDue !== "boolean") {
      pushError(
        issue("plan.mainConclusionDue", "plan.mainConclusionDue", "Main conclusion due must be a boolean."),
      );
    }
    const threads: PlanThread[] = [];
    if (!Array.isArray(rawPlan.threads)) {
      pushError(issue("plan.threads", "plan.threads.type", "Plan threads must be an array."));
    } else {
      if (rules && rawPlan.threads.length > rules.caps.planThreads) {
        pushError(issue("plan.threads", "plan.threads.cap", "The plan has too many live threads."));
      }
      const scanLength =
        bounded && rules && rawPlan.threads.length > rules.caps.planThreads ? 0 : rawPlan.threads.length;
      for (let index = 0; index < scanLength && errors.length < errorLimit; index += 1) {
        const raw = rawPlan.threads[index];
        const path = `plan.threads[${index}]`;
        if (!isPlainObject(raw)) {
          pushError(issue(path, "plan.thread.type", "A plan thread must be an object."));
          continue;
        }
        const recordErrors: ValidationIssue[] = unknownKeys(
          raw,
          PLAN_THREAD_KEYS,
          path,
          Math.max(0, errorLimit - errors.length),
        );
        if (typeof raw.id !== "string" || !THREAD_ID_PATTERN.test(raw.id)) {
          recordErrors.push(issue(`${path}.id`, "thread.id.invalid", "Thread id must look like thread:1."));
        } else {
          if (planThreadIds.has(raw.id)) {
            recordErrors.push(issue(`${path}.id`, "record.duplicate", "Duplicate thread id."));
          }
          planThreadIds.add(raw.id);
          const numeric = Number(raw.id.slice(7));
          if (numeric < 1 || numeric > counters.thread) {
            recordErrors.push(
              issue(`${path}.id`, "thread.id.range", "Thread id is outside the counter range."),
            );
          }
        }
        checkString(raw.title, `${path}.title`, "thread.title", PROBE_LIMITS.threadTitleMax, recordErrors);
        checkString(
          raw.objective,
          `${path}.objective`,
          "thread.objective",
          PROBE_LIMITS.objectiveMax,
          recordErrors,
        );
        checkString(raw.lead, `${path}.lead`, "thread.lead", PROBE_LIMITS.threadLeadMax, recordErrors);
        checkOptionalString(
          raw.contact,
          `${path}.contact`,
          "thread.contact",
          PROBE_LIMITS.threadContactMax,
          recordErrors,
        );
        checkString(
          raw.secret,
          `${path}.secret`,
          "thread.secret",
          PROBE_LIMITS.threadSecretMax,
          recordErrors,
        );
        checkString(raw.turn, `${path}.turn`, "thread.turn", PROBE_LIMITS.threadTurnMax, recordErrors);
        checkString(
          raw.conclusion,
          `${path}.conclusion`,
          "thread.conclusion",
          PROBE_LIMITS.threadConclusionMax,
          recordErrors,
        );
        let cast: PlanThreadCast[] | undefined;
        if (raw.cast !== undefined) {
          if (!Array.isArray(raw.cast)) {
            recordErrors.push(issue(`${path}.cast`, "thread.cast.type", "Thread cast must be an array."));
          } else if (raw.cast.length > PROBE_LIMITS.castMax) {
            recordErrors.push(
              issue(
                `${path}.cast`,
                "thread.cast.cap",
                `Thread cast can hold at most ${PROBE_LIMITS.castMax} entries.`,
              ),
            );
          } else {
            const items: PlanThreadCast[] = [];
            let castValid = true;
            raw.cast.forEach((entry, castIndex) => {
              const castPath = `${path}.cast[${castIndex}]`;
              if (!isPlainObject(entry)) {
                recordErrors.push(issue(castPath, "thread.cast.entry", "A cast entry must be an object."));
                castValid = false;
                return;
              }
              const entryErrors = unknownKeys(entry, CAST_KEYS, castPath, 16);
              checkString(
                entry.name,
                `${castPath}.name`,
                "thread.cast.name",
                PROBE_LIMITS.castNameMax,
                entryErrors,
              );
              checkString(
                entry.reason,
                `${castPath}.reason`,
                "thread.cast.reason",
                PROBE_LIMITS.castReasonMax,
                entryErrors,
              );
              if (entry.npcId !== undefined) {
                if (typeof entry.npcId !== "string" || !NPC_ID_PATTERN.test(entry.npcId)) {
                  entryErrors.push(
                    issue(`${castPath}.npcId`, "thread.cast.npcId", "Cast npcId must look like npc:1."),
                  );
                }
              }
              if (entryErrors.length > 0) {
                castValid = false;
                for (const error of entryErrors) recordErrors.push(error);
                return;
              }
              items.push({
                name: entry.name as string,
                reason: entry.reason as string,
                ...(entry.npcId !== undefined ? { npcId: entry.npcId as string } : {}),
              });
            });
            if (castValid) cast = items;
          }
        }
        if (typeof raw.stage !== "string" || !(PLAN_THREAD_STAGES as readonly string[]).includes(raw.stage)) {
          recordErrors.push(
            issue(`${path}.stage`, "thread.stage", "Thread stage must be open, turned, or finale."),
          );
        }
        for (const key of ["stageAct", "lastPushAct", "conclusionDeliveredAct", "addedAct"] as const) {
          if (!isIntegerInRange(raw[key], 0, 1_000_000_000)) {
            recordErrors.push(
              issue(`${path}.${key}`, `thread.${key}`, `Thread ${key} must be a non-negative integer.`),
            );
          } else if (
            isIntegerInRange(rawPlan.actCount, 0, 1_000_000_000) &&
            (raw[key] as number) > rawPlan.actCount
          ) {
            recordErrors.push(issue(`${path}.${key}`, `thread.${key}`, `Thread ${key} is in the future.`));
          }
        }
        if (!isIntegerInRange(raw.lastProgressStoryPoint, 0, 1_000_000_000)) {
          recordErrors.push(
            issue(
              `${path}.lastProgressStoryPoint`,
              "thread.lastProgressStoryPoint",
              "Last progress story point must be a non-negative integer.",
            ),
          );
        } else if (
          isIntegerInRange(input.storyPoint, 1, 1_000_000_000) &&
          raw.lastProgressStoryPoint > input.storyPoint
        ) {
          recordErrors.push(
            issue(
              `${path}.lastProgressStoryPoint`,
              "thread.lastProgressStoryPoint",
              "Last progress story point is in the future.",
            ),
          );
        }
        if (!isIntegerInRange(raw.lastProgressAct, 0, 1_000_000_000)) {
          recordErrors.push(
            issue(
              `${path}.lastProgressAct`,
              "thread.lastProgressAct",
              "Last progress act must be a non-negative integer.",
            ),
          );
        } else if (
          isIntegerInRange(rawPlan.actCount, 0, 1_000_000_000) &&
          raw.lastProgressAct > rawPlan.actCount
        ) {
          recordErrors.push(
            issue(`${path}.lastProgressAct`, "thread.lastProgressAct", "Last progress act is in the future."),
          );
        }
        if (raw.pushes !== 0 && raw.pushes !== 1 && raw.pushes !== 2) {
          recordErrors.push(issue(`${path}.pushes`, "thread.pushes", "Thread pushes must be 0, 1, or 2."));
        }
        if (typeof raw.inPlay !== "boolean") {
          recordErrors.push(issue(`${path}.inPlay`, "thread.inPlay", "Thread inPlay must be a boolean."));
        }
        if (recordErrors.length === 0) {
          threads.push({
            id: raw.id as string,
            title: raw.title as string,
            objective: raw.objective as string,
            lead: raw.lead as string,
            ...(raw.contact !== undefined ? { contact: raw.contact as string } : {}),
            secret: raw.secret as string,
            turn: raw.turn as string,
            conclusion: raw.conclusion as string,
            ...(cast !== undefined ? { cast } : {}),
            stage: raw.stage as PlanThreadStage,
            stageAct: raw.stageAct as number,
            lastPushAct: raw.lastPushAct as number,
            conclusionDeliveredAct: raw.conclusionDeliveredAct as number,
            lastProgressStoryPoint: raw.lastProgressStoryPoint as number,
            lastProgressAct: raw.lastProgressAct as number,
            addedAct: raw.addedAct as number,
            pushes: raw.pushes as 0 | 1 | 2,
            inPlay: raw.inPlay as boolean,
          });
        }
        pushIssues(recordErrors);
      }
    }
    if (
      typeof rawPlan.hook === "string" &&
      typeof rawPlan.opening === "string" &&
      Array.isArray(rawPlan.threads) &&
      (rawPlan.idleActs === 0 ||
        rawPlan.idleActs === 1 ||
        rawPlan.idleActs === 2 ||
        rawPlan.idleActs === 3) &&
      isIntegerInRange(rawPlan.actCount, 0, 1_000_000_000) &&
      (rawPlan.lastReplanAttemptStoryPoint === null ||
        isIntegerInRange(rawPlan.lastReplanAttemptStoryPoint, 1, 1_000_000_000)) &&
      (rawPlan.planOutputExhaustedAct === null ||
        isIntegerInRange(rawPlan.planOutputExhaustedAct, 0, 1_000_000_000)) &&
      isIntegerInRange(rawPlan.chapter, 1, 1_000_000_000) &&
      isIntegerInRange(rawPlan.chapterStartAct, 0, 1_000_000_000) &&
      isIntegerInRange(rawPlan.story, 1, 1_000_000_000) &&
      isIntegerInRange(rawPlan.storyStartChapter, 1, 1_000_000_000) &&
      rawPlan.storyStartChapter <= rawPlan.chapter &&
      isIntegerInRange(rawPlan.storyChapters, 2, 4) &&
      typeof rawPlan.mainVacant === "boolean" &&
      (rawPlan.pendingChapterEnd === null ||
        (typeof rawPlan.pendingChapterEnd === "string" &&
          THREAD_ID_PATTERN.test(rawPlan.pendingChapterEnd))) &&
      (rawPlan.closeHow === null ||
        (typeof rawPlan.closeHow === "string" &&
          rawPlan.closeHow.trim().length > 0 &&
          codePointsAtMost(rawPlan.closeHow, PROBE_LIMITS.closeHowMax) &&
          rawPlan.pendingChapterEnd !== null)) &&
      isIntegerInRange(rawPlan.closingDirectionAct, 0, 1_000_000_000) &&
      isIntegerInRange(rawPlan.finaleIdleActs, 0, 4) &&
      typeof rawPlan.mainConclusionDue === "boolean"
    ) {
      plan = {
        hook: rawPlan.hook,
        opening: rawPlan.opening,
        threads,
        idleActs: rawPlan.idleActs,
        actCount: rawPlan.actCount,
        lastReplanAttemptStoryPoint: rawPlan.lastReplanAttemptStoryPoint as number | null,
        planOutputExhaustedAct: rawPlan.planOutputExhaustedAct as number | null,
        chapter: rawPlan.chapter as number,
        chapterStartAct: rawPlan.chapterStartAct as number,
        story: rawPlan.story as number,
        storyStartChapter: rawPlan.storyStartChapter as number,
        storyChapters: rawPlan.storyChapters as number,
        mainVacant: rawPlan.mainVacant as boolean,
        pendingChapterEnd: rawPlan.pendingChapterEnd as string | null,
        closeHow: rawPlan.closeHow as string | null,
        closingDirectionAct: rawPlan.closingDirectionAct as number,
        finaleIdleActs: rawPlan.finaleIdleActs as 0 | 1 | 2 | 3 | 4,
        mainConclusionDue: rawPlan.mainConclusionDue as boolean,
      };
    } else if (threads.length > 0) {
      plan = { ...emptyWorldPlan(), threads };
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
      checkString(raw.name, `${path}.name`, "npc.name", NPC_TEXT_LIMITS.name, recordErrors);
      if (typeof raw.knownToPlayer !== "boolean") {
        recordErrors.push(
          issue(`${path}.knownToPlayer`, "npc.knownToPlayer", "Known to player must be a boolean."),
        );
      }
      checkOptionalString(raw.role, `${path}.role`, "npc.role", NPC_TEXT_LIMITS.role, recordErrors);
      checkOptionalString(
        raw.summary,
        `${path}.summary`,
        "npc.summary",
        NPC_TEXT_LIMITS.summary,
        recordErrors,
      );
      checkOptionalString(
        raw.appearance,
        `${path}.appearance`,
        "npc.appearance",
        NPC_TEXT_LIMITS.appearance,
        recordErrors,
      );
      checkOptionalString(raw.speech, `${path}.speech`, "npc.speech", NPC_TEXT_LIMITS.speech, recordErrors);
      checkOptionalString(raw.want, `${path}.want`, "npc.want", NPC_TEXT_LIMITS.want, recordErrors);
      checkOptionalString(
        raw.nextAction,
        `${path}.nextAction`,
        "npc.nextAction",
        NPC_TEXT_LIMITS.nextAction,
        recordErrors,
      );
      checkString(raw.status, `${path}.status`, "npc.status", NPC_TEXT_LIMITS.status, recordErrors);
      let knows: string[] | undefined;
      if (raw.knows !== undefined) {
        if (!Array.isArray(raw.knows)) {
          recordErrors.push(issue(`${path}.knows`, "npc.knows.type", "Knows must be an array of strings."));
        } else if (raw.knows.length > PROBE_LIMITS.knowsMax) {
          recordErrors.push(
            issue(`${path}.knows`, "npc.knows.cap", `Knows can hold at most ${PROBE_LIMITS.knowsMax} items.`),
          );
        } else {
          const items: string[] = [];
          let valid = true;
          raw.knows.forEach((entry, knowsIndex) => {
            if (
              typeof entry !== "string" ||
              entry.trim().length === 0 ||
              !codePointsAtMost(entry, PROBE_LIMITS.learnedMax)
            ) {
              recordErrors.push(
                issue(
                  `${path}.knows[${knowsIndex}]`,
                  "npc.knows.item",
                  `A knows item must be 1 to ${PROBE_LIMITS.learnedMax} code points and not blank.`,
                ),
              );
              valid = false;
              return;
            }
            items.push(entry);
          });
          if (valid) knows = items;
        }
      }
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
          ...(knows !== undefined ? { knows } : {}),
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
      checkString(raw.title, `${path}.title`, "quest.title", QUEST_TEXT_LIMITS.title, recordErrors);
      if (typeof raw.kind !== "string" || !QUEST_KINDS.includes(raw.kind as QuestKind)) {
        recordErrors.push(issue(`${path}.kind`, "quest.kind", "Quest kind is not valid."));
      }
      if (typeof raw.status !== "string" || !QUEST_STATUSES.includes(raw.status as QuestStatus)) {
        recordErrors.push(issue(`${path}.status`, "quest.status", "Quest status is not valid."));
      } else if (isOpenQuestStatus(raw.status)) {
        openQuestCount += 1;
      }
      checkString(
        raw.objective,
        `${path}.objective`,
        "quest.objective",
        QUEST_TEXT_LIMITS.objective,
        recordErrors,
      );
      checkOptionalString(
        raw.stakes,
        `${path}.stakes`,
        "quest.stakes",
        QUEST_TEXT_LIMITS.stakes,
        recordErrors,
      );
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
      if (raw.threadId !== undefined) {
        if (typeof raw.threadId !== "string" || !THREAD_ID_PATTERN.test(raw.threadId)) {
          recordErrors.push(
            issue(`${path}.threadId`, "quest.threadId.invalid", "Thread id must look like thread:1."),
          );
        }
      }
      const due = checkRecordDue(raw.due, `${path}.due`, "quest.due", recordErrors);
      const dueShownStoryPoint = checkDueShownStoryPoint(
        raw.dueShownStoryPoint,
        `${path}.dueShownStoryPoint`,
        "quest.dueShownStoryPoint",
        input.storyPoint,
        recordErrors,
      );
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
          ...(raw.threadId !== undefined ? { threadId: raw.threadId as string } : {}),
          due,
          dueShownStoryPoint,
        });
      }
      pushIssues(recordErrors);
    }
    if (rules && openQuestCount > rules.caps.openQuests) {
      pushError(issue("quests", "quests.cap", "The snapshot has too many open quests."));
    }
  }

  const planActCount =
    isPlainObject(input.plan) && isIntegerInRange(input.plan.actCount, 0, 1_000_000_000)
      ? (input.plan.actCount as number)
      : null;
  const pressures: WorldPressure[] = [];
  if (!Array.isArray(input.pressures)) {
    pushError(issue("pressures", "pressures.type", "Pressures must be an array."));
  } else {
    if (rules && input.pressures.length > rules.caps.pressures) {
      pushError(issue("pressures", "pressures.cap", "The snapshot has too many pressures."));
    }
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
      checkString(raw.sign, `${path}.sign`, "pressure.sign", PROBE_LIMITS.signMax, recordErrors);
      checkString(
        raw.consequence,
        `${path}.consequence`,
        "pressure.consequence",
        PROBE_LIMITS.consequenceMax,
        recordErrors,
      );
      let moves: PressureMoves | null = null;
      const expectedMoves = PROBE_LIMITS.pressureMoves;
      if (!Array.isArray(raw.moves) || raw.moves.length !== expectedMoves) {
        recordErrors.push(issue(`${path}.moves`, "pressure.moves", "A pressure needs exactly four moves."));
      } else {
        const builtMoves: string[] = [];
        for (const [moveIndex, move] of raw.moves.entries()) {
          if (
            !checkString(
              move,
              `${path}.moves[${moveIndex}]`,
              "pressure.moves",
              PROBE_LIMITS.pressureMoveMax,
              recordErrors,
            )
          ) {
            builtMoves.length = 0;
            break;
          }
          builtMoves.push(move);
        }
        if (builtMoves.length === expectedMoves) {
          moves = builtMoves as PressureMoves;
        }
      }
      if (
        typeof raw.status !== "string" ||
        !WORLD_PRESSURE_STATUSES.includes(raw.status as WorldPressureStatus)
      ) {
        recordErrors.push(issue(`${path}.status`, "pressure.status", "Pressure status is not valid."));
      }
      if (typeof raw.triggerShown !== "boolean") {
        recordErrors.push(
          issue(`${path}.triggerShown`, "pressure.triggerShown", "Pressure triggerShown must be a boolean."),
        );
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
      if (
        !isIntegerInRange(raw.cadence, 1, 100) ||
        (rules !== null && !rules.pressureCadence.includes(raw.cadence))
      ) {
        recordErrors.push(
          issue(`${path}.cadence`, "pressure.cadence", "Cadence must match the rules table."),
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
      if (raw.recordsDormantAct !== null) {
        if (!isIntegerInRange(raw.recordsDormantAct, 0, 1_000_000_000)) {
          recordErrors.push(
            issue(
              `${path}.recordsDormantAct`,
              "pressure.recordsDormantAct",
              "Records dormancy act must be null or a non-negative integer.",
            ),
          );
        } else if (raw.status !== "dormant") {
          recordErrors.push(
            issue(
              `${path}.recordsDormantAct`,
              "pressure.recordsDormantAct",
              "Records dormancy requires dormant status.",
            ),
          );
        } else if (planActCount !== null && raw.recordsDormantAct > planActCount) {
          recordErrors.push(
            issue(
              `${path}.recordsDormantAct`,
              "pressure.recordsDormantAct",
              "Records dormancy act is in the future.",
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
      if (recordErrors.length === 0 && moves !== null) {
        const clock = raw.clock as { segments: number; filled: number };
        pressures.push({
          id: raw.id as string,
          name: raw.name as string,
          goal: raw.goal as string,
          sign: raw.sign as string,
          consequence: raw.consequence as string,
          status: raw.status as WorldPressureStatus,
          clock: { segments: clock.segments, filled: clock.filled },
          cadence: raw.cadence as number,
          lastMoveStoryPoint: raw.lastMoveStoryPoint as number,
          nudgedStoryPoint: raw.nudgedStoryPoint as number | null,
          moves,
          triggerShown: raw.triggerShown as boolean,
          recordsDormantAct: raw.recordsDormantAct as number | null,
        });
      }
      pushIssues(recordErrors);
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
      if (typeof raw.kind !== "string" || !FACT_KINDS.includes(raw.kind as FactKind)) {
        recordErrors.push(issue(`${path}.kind`, "fact.kind", "Fact kind is required and must be valid."));
      }
      if (raw.aboutId !== undefined) {
        if (
          typeof raw.aboutId !== "string" ||
          (raw.aboutId !== PLAYER_REF && !RECORD_ID_PATTERN.test(raw.aboutId))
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
      const due = checkRecordDue(raw.due, `${path}.due`, "fact.due", recordErrors);
      const dueShownStoryPoint = checkDueShownStoryPoint(
        raw.dueShownStoryPoint,
        `${path}.dueShownStoryPoint`,
        "fact.dueShownStoryPoint",
        input.storyPoint,
        recordErrors,
      );
      if (recordErrors.length === 0) {
        facts.push({
          id: raw.id as string,
          text: raw.text as string,
          kind: raw.kind as FactKind,
          ...(raw.aboutId !== undefined ? { aboutId: raw.aboutId as string } : {}),
          status: raw.status as WorldFactStatus,
          due,
          dueShownStoryPoint,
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

  let time: WorldTime = { day: TIME_DAY_MIN, part: "morning" };
  if (!isPlainObject(input.time)) {
    pushError(issue("time", "time.type", "Time must be an object."));
  } else {
    const remaining = Math.max(0, errorLimit - errors.length);
    if (remaining > 0) {
      pushIssues(unknownKeys(input.time, TIME_KEYS, "time", remaining));
    }
    const dayOk = isIntegerInRange(input.time.day, TIME_DAY_MIN, TIME_DAY_MAX);
    if (!dayOk) {
      pushError(issue("time.day", "time.day.invalid", "Day must be an integer from 1 to 9999."));
    }
    const partOk =
      typeof input.time.part === "string" && (TIME_PARTS as readonly string[]).includes(input.time.part);
    if (!partOk) {
      pushError(issue("time.part", "time.part.invalid", "Time part is not valid."));
    }
    if (dayOk && partOk) {
      time = {
        day: input.time.day as number,
        part: input.time.part as TimePart,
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
    plan,
    npcs,
    quests,
    pressures,
    facts,
    scene,
    time,
    pendingCheck,
    pendingMove,
    carriedEvents,
    causeLog,
  };

  const npcIds = new Set(npcs.map((entry) => entry.id));
  const questIds = new Set(quests.map((entry) => entry.id));
  const pressureIds = new Set(pressures.map((entry) => entry.id));
  const factIds = new Set(facts.map((entry) => entry.id));
  for (let threadIndex = 0; threadIndex < plan.threads.length; threadIndex += 1) {
    if (errors.length >= errorLimit) break;
    const thread = plan.threads[threadIndex];
    if (!thread?.cast) continue;
    for (let castIndex = 0; castIndex < thread.cast.length; castIndex += 1) {
      if (errors.length >= errorLimit) break;
      const entry = thread.cast[castIndex];
      if (entry?.npcId !== undefined && !npcIds.has(entry.npcId)) {
        errors.push(
          issue(
            `plan.threads[${threadIndex}].cast[${castIndex}].npcId`,
            "thread.cast.npc_unknown",
            "Cast NPC does not exist.",
          ),
        );
      }
    }
  }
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
    if (
      quest.threadId !== undefined &&
      !planThreadIds.has(quest.threadId) &&
      quest.threadId !== plan.pendingChapterEnd
    ) {
      errors.push(
        issue(
          `quests.${quest.id}.threadId`,
          "quest.threadId.unknown",
          "Thread link must point to a live plan thread or the pending chapter end.",
        ),
      );
    }
  }
  for (const pressure of pressures) {
    if (errors.length >= errorLimit) break;
    if (!rules?.pressureCadence.includes(pressure.cadence)) {
      errors.push(issue(`pressures.${pressure.id}.cadence`, "pressure.cadence", "Cadence is not valid."));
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
  plan?: WorldPlan;
  time?: WorldTime;
}): WorldSnapshot {
  return {
    schemaVersion: WORLD_SCHEMA_VERSION,
    rulesVersion: input.rulesVersion ?? RULES_VERSION,
    storyPoint: input.storyPoint,
    rngKey: input.rngKey,
    counters: { npc: 0, quest: 0, pressure: 0, fact: 0, thread: 0 },
    plan: input.plan ?? emptyWorldPlan(),
    npcs: [],
    quests: [],
    pressures: [],
    facts: [],
    scene: { location: input.location ?? "", presentIds: [] },
    time: input.time
      ? { day: input.time.day, part: input.time.part }
      : { day: TIME_DAY_MIN, part: "morning" },
    pendingCheck: null,
    pendingMove: null,
    carriedEvents: [],
    causeLog: [],
  };
}
