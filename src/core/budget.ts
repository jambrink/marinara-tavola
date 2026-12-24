import { canonicalJsonLength } from "./canonical.ts";
import { FAILURE_CODES } from "./codes.ts";
import { RECORD_ID_PATTERN } from "./limits.ts";
import type { ValidationOptions } from "./issues.ts";
import { clonePendingCheck } from "./check.ts";
import { RULES, RULES_VERSION, rulesForVersion, type RulesTable } from "./rules.ts";
import type { TurnDocument, TurnModelInfo } from "./turn.ts";
import {
  clonePendingMove,
  validateWorldSnapshot,
  type WorldCounters,
  type WorldFact,
  type WorldPlan,
  type WorldQuest,
  type WorldSnapshot,
} from "./world.ts";

// Minimal placeholder text for trimmed closed records. Ids are always kept so
// other records and references stay valid.
export const CLOSED_FACT_STUB_TEXT = "Closed fact.";
export const CLOSED_QUEST_STUB_TITLE = "Closed quest.";
export const CLOSED_QUEST_STUB_OBJECTIVE = "Closed quest.";

export interface SnapshotBudgetFailure {
  ok: false;
  code: "snapshot_over_budget";
  length: number;
  maxCharacters: number;
}

export interface SnapshotBudgetSuccess {
  ok: true;
  snapshot: WorldSnapshot;
  trimmed: boolean;
  length: number;
}

export type SnapshotBudgetResult = SnapshotBudgetSuccess | SnapshotBudgetFailure;

export interface TurnBudgetSuccess {
  ok: true;
  length: number;
}

export interface TurnBudgetFailure {
  ok: false;
  code: "turn_over_budget" | "turn.serialization";
  length: number | null;
  maxCharacters: number;
}

export type TurnBudgetResult = TurnBudgetSuccess | TurnBudgetFailure;

function rulesBudget(rulesVersion: number): RulesTable {
  return rulesForVersion(rulesVersion) ?? RULES;
}

export function snapshotBudgetCharacters(rulesVersion: number = RULES_VERSION): number {
  return rulesBudget(rulesVersion).budgets.snapshotCharacters;
}

export function turnBudgetCharacters(rulesVersion: number = RULES_VERSION): number {
  return rulesBudget(rulesVersion).budgets.turnCharacters;
}

export function canonicalSnapshotLength(snapshot: unknown): number | null {
  return canonicalJsonLength(snapshot);
}

function cloneSnapshot(snapshot: WorldSnapshot): WorldSnapshot {
  return {
    schemaVersion: snapshot.schemaVersion,
    rulesVersion: snapshot.rulesVersion,
    storyPoint: snapshot.storyPoint,
    rngKey: snapshot.rngKey,
    counters: { ...snapshot.counters },
    plan: {
      ...snapshot.plan,
      threads: snapshot.plan.threads.map((entry) => ({
        ...entry,
        ...(entry.cast !== undefined ? { cast: entry.cast.map((item) => ({ ...item })) } : {}),
      })),
    },
    npcs: snapshot.npcs.map((entry) => ({
      ...entry,
      ...(entry.knows !== undefined ? { knows: [...entry.knows] } : {}),
    })),
    quests: snapshot.quests.map((entry) => ({ ...entry, involvedIds: [...entry.involvedIds] })),
    pressures: snapshot.pressures.map((entry) => ({
      ...entry,
      clock: { ...entry.clock },
      moves: [...entry.moves] as WorldSnapshot["pressures"][number]["moves"],
    })),
    facts: snapshot.facts.map((entry) => ({ ...entry })),
    scene: { location: snapshot.scene.location, presentIds: [...snapshot.scene.presentIds] },
    time: { day: snapshot.time.day, part: snapshot.time.part },
    pendingCheck: snapshot.pendingCheck === null ? null : clonePendingCheck(snapshot.pendingCheck),
    pendingMove: snapshot.pendingMove === null ? null : clonePendingMove(snapshot.pendingMove),
    carriedEvents: snapshot.carriedEvents.map((entry) => ({ ...entry })),
    causeLog: snapshot.causeLog.map((entry) => ({ ...entry })),
  };
}

function closedFactStub(fact: WorldFact): WorldFact {
  return {
    id: fact.id,
    text: CLOSED_FACT_STUB_TEXT,
    kind: fact.kind,
    ...(fact.aboutId !== undefined ? { aboutId: fact.aboutId } : {}),
    status: "closed",
    due: fact.due,
    dueShownStoryPoint: fact.dueShownStoryPoint,
  };
}

function closedQuestStub(quest: WorldQuest): WorldQuest {
  return {
    id: quest.id,
    title: CLOSED_QUEST_STUB_TITLE,
    kind: quest.kind,
    status: quest.status,
    objective: CLOSED_QUEST_STUB_OBJECTIVE,
    involvedIds: [],
    due: quest.due,
    dueShownStoryPoint: quest.dueShownStoryPoint,
  };
}

function isClosedQuest(quest: WorldQuest): boolean {
  return quest.status === "resolved" || quest.status === "failed" || quest.status === "abandoned";
}

// Collects every record id string found anywhere in a value. This is
// deliberately conservative: a matching string in free text also protects that
// record from trimming, which can only keep more data, never less.
export function recordIdsIn(value: unknown, into: Set<string> = new Set<string>()): Set<string> {
  if (typeof value === "string") {
    if (RECORD_ID_PATTERN.test(value)) into.add(value);
  } else if (Array.isArray(value)) {
    for (const entry of value) recordIdsIn(entry, into);
  } else if (value !== null && typeof value === "object") {
    for (const entry of Object.values(value)) recordIdsIn(entry, into);
  }
  return into;
}

// Every record id that some record in the snapshot points at. A closed record
// in this set is never removed, so references stay valid.
export function referencedRecordIds(snapshot: WorldSnapshot): Set<string> {
  const ids = new Set<string>();
  for (const quest of snapshot.quests) {
    if (quest.giverId !== undefined) ids.add(quest.giverId);
    for (const entry of quest.involvedIds) ids.add(entry);
    if (quest.pressureId !== undefined) ids.add(quest.pressureId);
  }
  for (const fact of snapshot.facts) {
    if (fact.aboutId !== undefined) ids.add(fact.aboutId);
  }
  for (const entry of snapshot.scene.presentIds) ids.add(entry);
  return ids;
}

const FACT_ID_TOKEN_PATTERN = /\bfact:(?:0|[1-9]\d{0,5})\b/gu;

function addFactIdTokens(value: unknown, into: Set<string>): void {
  if (typeof value === "string") {
    for (const match of value.matchAll(FACT_ID_TOKEN_PATTERN)) into.add(match[0]);
    return;
  }
  if (Array.isArray(value)) {
    for (const entry of value) addFactIdTokens(entry, into);
    return;
  }
  if (value !== null && typeof value === "object") {
    for (const entry of Object.values(value)) addFactIdTokens(entry, into);
  }
}

const PRESSURE_ID_TOKEN_PATTERN = /\bpressure:(?:0|[1-9]\d{0,5})\b/gu;

function addPressureIdTokens(value: unknown, into: Set<string>): void {
  if (typeof value === "string") {
    for (const match of value.matchAll(PRESSURE_ID_TOKEN_PATTERN)) into.add(match[0]);
    return;
  }
  if (Array.isArray(value)) {
    for (const entry of value) addPressureIdTokens(entry, into);
    return;
  }
  if (value !== null && typeof value === "object") {
    for (const entry of Object.values(value)) addPressureIdTokens(entry, into);
  }
}

// Story Plan stub removal: drop every non-active fact that no other record
// references, so long multi-story campaigns stay within the snapshot budget.
// A reference is an exact fact:N token in any remaining snapshot text or id
// field, or a fact aboutId. Facts kept by an outside reference also keep the
// facts they point at. Active facts, ids, and counters never change here.
export function removeUnreferencedClosedFacts(snapshot: WorldSnapshot): WorldSnapshot {
  const candidates = snapshot.facts.filter((fact) => fact.status !== "active");
  if (candidates.length === 0) return snapshot;
  const candidateIds = new Set(candidates.map((fact) => fact.id));
  const kept = new Set(snapshot.facts.filter((fact) => fact.status === "active").map((fact) => fact.id));
  // Every record except the candidate facts themselves protects the fact ids
  // it names. A candidate's own text never protects itself.
  const nonFactRecords: Record<string, unknown> = { ...snapshot };
  delete nonFactRecords.facts;
  const external = new Set<string>();
  addFactIdTokens(nonFactRecords, external);
  const keepQueue: string[] = [];
  const keepById = (id: string | undefined): void => {
    if (id === undefined || !candidateIds.has(id) || kept.has(id)) return;
    kept.add(id);
    keepQueue.push(id);
  };
  const byId = new Map(snapshot.facts.map((fact) => [fact.id, fact]));
  for (const fact of snapshot.facts) {
    if (fact.status !== "active") continue;
    keepById(fact.aboutId);
    for (const match of fact.text.matchAll(FACT_ID_TOKEN_PATTERN)) keepById(match[0]);
  }
  for (const id of external) keepById(id);
  while (keepQueue.length > 0) {
    const id = keepQueue.pop();
    const fact = id === undefined ? undefined : byId.get(id);
    if (fact === undefined) continue;
    keepById(fact.aboutId);
    for (const match of fact.text.matchAll(FACT_ID_TOKEN_PATTERN)) keepById(match[0]);
  }
  const facts = snapshot.facts.filter((fact) => fact.status === "active" || kept.has(fact.id));
  if (facts.length === snapshot.facts.length) return snapshot;
  return { ...snapshot, facts };
}

// Story Plan pressure removal: drop every resolved pressure that no other
// record references. A reference is an exact pressure:N token in any
// remaining snapshot value, structured or text, so dangling ids never remain.
// A resolved pressure's own causeLog entries are its history, not a reference;
// they are removed with it. Active, dormant, and triggered pressures stay. Ids
// and counters never change.
export function removeUnreferencedResolvedPressures(snapshot: WorldSnapshot): WorldSnapshot {
  const candidates = snapshot.pressures.filter((pressure) => pressure.status === "resolved");
  if (candidates.length === 0) return snapshot;
  const candidateIds = new Set(candidates.map((pressure) => pressure.id));
  const nonPressureRecords: Record<string, unknown> = { ...snapshot };
  delete nonPressureRecords.pressures;
  delete nonPressureRecords.causeLog;
  const referenced = new Set<string>();
  addPressureIdTokens(nonPressureRecords, referenced);
  const removedIds = new Set(
    candidates.filter((pressure) => !referenced.has(pressure.id)).map((pressure) => pressure.id),
  );
  if (removedIds.size === 0) return snapshot;
  const pressures = snapshot.pressures.filter((pressure) => !removedIds.has(pressure.id));
  const causeLog = snapshot.causeLog.filter((entry) => !removedIds.has(entry.pressureId));
  return { ...snapshot, pressures, causeLog };
}

// Story Plan snapshot cleanup shared by the reducer and the prompt snapshot:
// remove unreferenced closed facts first, then unreferenced resolved pressures
// and their own causeLog entries.
export function pruneStorySnapshot(snapshot: WorldSnapshot): WorldSnapshot {
  return removeUnreferencedResolvedPressures(removeUnreferencedClosedFacts(snapshot));
}

export interface StoryPlanPruneSnapshotInput {
  parent: WorldSnapshot;
  plan: WorldPlan;
  counters: WorldCounters;
  closedIds: readonly string[];
  nextThreadCounter: number;
}

// The single Story Plan snapshot shape before trimming, shared by the pressure
// cap check, the prompt snapshot, and the reducer. It applies the new plan and
// thread counter, unlinks quests from closed threads, and keeps the parent
// records.
export function storyPlanPruneSnapshot(input: StoryPlanPruneSnapshotInput): WorldSnapshot {
  const closedIds = new Set(input.closedIds);
  return {
    ...input.parent,
    counters: {
      ...input.counters,
      thread: Math.max(input.counters.thread, input.nextThreadCounter),
    },
    plan: { ...input.plan, actCount: input.parent.plan.actCount + 1 },
    quests: input.parent.quests.map((quest) => {
      const involvedIds = [...quest.involvedIds];
      if (quest.threadId !== undefined && closedIds.has(quest.threadId)) {
        const { threadId: _closedLink, ...rest } = quest;
        return { ...rest, involvedIds };
      }
      return { ...quest, involvedIds };
    }),
    pressures: [...input.parent.pressures],
    facts: [...input.parent.facts],
    causeLog: [...input.parent.causeLog],
  };
}

// Resolved pressure ids that a story Turn removed from its parent snapshot.
export function removedResolvedPressureIds(
  parentSnapshot: WorldSnapshot,
  afterSnapshot: WorldSnapshot,
): Set<string> {
  const afterIds = new Set(afterSnapshot.pressures.map((pressure) => pressure.id));
  return new Set(
    parentSnapshot.pressures
      .filter((pressure) => pressure.status === "resolved" && !afterIds.has(pressure.id))
      .map((pressure) => pressure.id),
  );
}

// Deterministic trimming, in order:
// 1. Remove old cause-log entries from the start of the list.
// 2. Replace closed facts (in array order) and then closed quests (resolved,
//    failed, or abandoned, in array order) with minimal stubs that keep ids.
// 3. Remove closed quest records (oldest first) when no remaining record
//    references them.
// Active records and carried events are never trimmed. Records in
// protectedIds are never stubbed or removed, so the Turn that edited them keeps
// its own text and its operations keep resolving. If the snapshot still does
// not fit, the result is snapshot_over_budget.
export function fitSnapshotToBudget(
  snapshot: WorldSnapshot,
  maxCharacters: number = snapshotBudgetCharacters(snapshot.rulesVersion),
  protectedIds: ReadonlySet<string> = new Set<string>(),
  options: ValidationOptions = {},
): SnapshotBudgetResult {
  const initialLength = canonicalJsonLength(snapshot);
  if (initialLength === null) {
    return { ok: false, code: FAILURE_CODES.snapshotOverBudget, length: 0, maxCharacters };
  }
  if (initialLength <= maxCharacters) {
    return { ok: true, snapshot, trimmed: false, length: initialLength };
  }
  const working = cloneSnapshot(snapshot);
  let length = initialLength;

  while (length > maxCharacters && working.causeLog.length > 0) {
    working.causeLog = working.causeLog.slice(1);
    length = canonicalJsonLength(working) ?? Number.POSITIVE_INFINITY;
  }

  if (length > maxCharacters) {
    for (let index = 0; index < working.facts.length && length > maxCharacters; index += 1) {
      const fact = working.facts[index];
      if (!fact || fact.status !== "closed" || protectedIds.has(fact.id)) continue;
      working.facts[index] = closedFactStub(fact);
      length = canonicalJsonLength(working) ?? Number.POSITIVE_INFINITY;
    }
    for (let index = 0; index < working.quests.length && length > maxCharacters; index += 1) {
      const quest = working.quests[index];
      if (!quest || !isClosedQuest(quest) || protectedIds.has(quest.id)) continue;
      working.quests[index] = closedQuestStub(quest);
      length = canonicalJsonLength(working) ?? Number.POSITIVE_INFINITY;
    }
  }

  if (length > maxCharacters) {
    // Quests never reference other quests, so a removal cannot change this set.
    // Any record that still points at a quest is in the set and blocks removal.
    const referenced = referencedRecordIds(working);
    let index = 0;
    while (length > maxCharacters && index < working.quests.length) {
      const quest = working.quests[index];
      if (quest && isClosedQuest(quest) && !referenced.has(quest.id) && !protectedIds.has(quest.id)) {
        working.quests.splice(index, 1);
        length = canonicalJsonLength(working) ?? Number.POSITIVE_INFINITY;
        continue;
      }
      index += 1;
    }
  }

  if (length > maxCharacters) {
    return { ok: false, code: FAILURE_CODES.snapshotOverBudget, length, maxCharacters };
  }
  const validation = validateWorldSnapshot(working, { enforceBudget: false, ...options });
  if (!validation.ok) {
    return { ok: false, code: FAILURE_CODES.snapshotOverBudget, length, maxCharacters };
  }
  const finalLength = canonicalJsonLength(validation.value);
  if (finalLength === null || finalLength > maxCharacters) {
    return {
      ok: false,
      code: FAILURE_CODES.snapshotOverBudget,
      length: finalLength ?? length,
      maxCharacters,
    };
  }
  return { ok: true, snapshot: validation.value, trimmed: true, length: finalLength };
}

// Candidate Turn document size check against the rules Turn character budget.
export function checkTurnDocumentBudget(
  turn: unknown,
  rulesVersion: number = RULES_VERSION,
): TurnBudgetResult {
  const maxCharacters = turnBudgetCharacters(rulesVersion);
  const length = canonicalJsonLength(turn);
  if (length === null) {
    return { ok: false, code: FAILURE_CODES.turnSerialization, length: null, maxCharacters };
  }
  if (length > maxCharacters) {
    return { ok: false, code: FAILURE_CODES.turnOverBudget, length, maxCharacters };
  }
  return { ok: true, length };
}

function withoutRawOutput(info: TurnModelInfo | null): TurnModelInfo | null {
  if (info === null || info.rawOutputs.length === 0) return info;
  return { ...info, rawOutputs: [] };
}

// Drops GM-only raw model output from a Turn. Story data and all other model
// fields stay unchanged.
export function dropTurnRawOutput(turn: TurnDocument): TurnDocument {
  const model = turn.model === null ? null : withoutRawOutput(turn.model);
  const records =
    turn.records === null || turn.records.model === null
      ? turn.records
      : { ...turn.records, model: withoutRawOutput(turn.records.model) };
  const checkDecision =
    turn.checkDecision === null || turn.checkDecision.model === null
      ? turn.checkDecision
      : { ...turn.checkDecision, model: withoutRawOutput(turn.checkDecision.model) };
  const planCall =
    turn.planCall === null || turn.planCall.model === null
      ? turn.planCall
      : { ...turn.planCall, model: withoutRawOutput(turn.planCall.model) };
  return { ...turn, model, records, checkDecision, planCall };
}

export interface TurnBudgetFitSuccess extends TurnBudgetSuccess {
  ok: true;
  turn: TurnDocument;
  droppedRawOutput: boolean;
}

export type TurnBudgetFitResult = TurnBudgetFitSuccess | TurnBudgetFailure;

// Raw model output is debug data. When a Turn exceeds the Turn budget, Tavola
// drops all raw model output first and checks the budget again. Story data is
// never trimmed for raw model output.
export function fitTurnDocumentToBudget(
  turn: TurnDocument,
  rulesVersion: number = RULES_VERSION,
): TurnBudgetFitResult {
  const initial = checkTurnDocumentBudget(turn, rulesVersion);
  if (initial.ok) return { ...initial, turn, droppedRawOutput: false };
  if (initial.code !== FAILURE_CODES.turnOverBudget) return initial;
  const dropped = dropTurnRawOutput(turn);
  if (canonicalJsonLength(dropped) === canonicalJsonLength(turn)) return initial;
  const recheck = checkTurnDocumentBudget(dropped, rulesVersion);
  if (!recheck.ok) return recheck;
  return { ...recheck, turn: dropped, droppedRawOutput: true };
}

export interface CorrectionCommitBudgetInput {
  turn: unknown;
  snapshot: WorldSnapshot;
  parentSnapshot: WorldSnapshot | null;
  onlyClosesRecords: boolean;
  rulesVersion?: number;
}

export type CorrectionCommitBudgetResult =
  | {
      ok: true;
      snapshotLength: number;
      turnLength: number;
      usedClosingException: boolean;
    }
  | {
      ok: false;
      code: "snapshot_over_budget" | "turn_over_budget" | "turn.serialization";
      snapshotLength: number | null;
      turnLength: number | null;
      maxSnapshotCharacters: number;
      maxTurnCharacters: number;
    };

// A correction that only closes records may commit when its snapshot is no
// larger than its parent's snapshot and its Turn is within the Turn budget,
// even when the snapshot exceeds the normal snapshot budget.
export function checkCorrectionCommitBudget(
  input: CorrectionCommitBudgetInput,
): CorrectionCommitBudgetResult {
  const rulesVersion = input.rulesVersion ?? input.snapshot.rulesVersion ?? RULES_VERSION;
  const rules = rulesBudget(rulesVersion);
  const maxSnapshotCharacters = rules.budgets.snapshotCharacters;
  const maxTurnCharacters = rules.budgets.turnCharacters;
  const snapshotLength = canonicalJsonLength(input.snapshot);
  const turnLength = canonicalJsonLength(input.turn);
  if (snapshotLength === null || turnLength === null) {
    return {
      ok: false,
      code: snapshotLength === null ? FAILURE_CODES.snapshotOverBudget : FAILURE_CODES.turnSerialization,
      snapshotLength,
      turnLength,
      maxSnapshotCharacters,
      maxTurnCharacters,
    };
  }
  const parentLength = input.parentSnapshot ? canonicalJsonLength(input.parentSnapshot) : null;
  const closingException =
    input.onlyClosesRecords &&
    parentLength !== null &&
    snapshotLength <= parentLength &&
    snapshotLength > maxSnapshotCharacters;
  if (snapshotLength > maxSnapshotCharacters && !closingException) {
    return {
      ok: false,
      code: FAILURE_CODES.snapshotOverBudget,
      snapshotLength,
      turnLength,
      maxSnapshotCharacters,
      maxTurnCharacters,
    };
  }
  if (turnLength > maxTurnCharacters) {
    return {
      ok: false,
      code: FAILURE_CODES.turnOverBudget,
      snapshotLength,
      turnLength,
      maxSnapshotCharacters,
      maxTurnCharacters,
    };
  }
  return {
    ok: true,
    snapshotLength,
    turnLength,
    usedClosingException: closingException,
  };
}
