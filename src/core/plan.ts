import { FAILURE_CODES, NOTICE_CODES } from "./codes.ts";
import type { ValidationIssue } from "./issues.ts";
import { issue, isPlainObject } from "./issues.ts";
import {
  BARE_NUMERIC_THREAD_ID_PATTERN,
  FACT_KINDS,
  NPC_ID_PATTERN,
  PROBE_LIMITS,
  THREAD_ID_PATTERN,
  bareNumericId,
  type FactKind,
  type QuestStatus,
} from "./limits.ts";
import { parsePlanTraits, type CampaignTraits } from "./traits.ts";
import { castNameMatchesNpc } from "./cast.ts";
import { NOTICE_LIMITS, makeNotice, type Notice } from "./notices.ts";
import { RULES, type RulesTable } from "./rules.ts";
import { codePointLength, truncateCodePoints } from "./canonical.ts";
import {
  cutModelText,
  cutModelTextAtSentenceEnd,
  cutModelTextAtWordBoundary,
  trimAndTruncateModelText,
} from "./text.ts";
import {
  emptyWorldPlan,
  clonePlanThreadCast,
  storyEnded,
  type PlanThread,
  type PlanThreadCast,
  type PressureMoves,
  type WorldCounters,
  type WorldPlan,
  type WorldPressure,
  type WorldQuest,
} from "./world.ts";

// Pure Plan and Replan output parsing, deterministic salvage, and derived
// Replan and push helpers. No I/O and no Node imports.

export interface PlanThreadDraft {
  title: string;
  objective: string;
  lead: string;
  contact?: string;
  secret: string;
  turn: string;
  conclusion: string;
  cast?: PlanThreadCast[];
}

export interface PressureDraft {
  name: string;
  goal: string;
  sign: string;
  consequence: string;
  moves: PressureMoves;
}

export interface PlanDraft {
  hook: string;
  opening: string;
  storyChapters: number;
  threads: PlanThreadDraft[];
  pressures: PressureDraft[];
}

// A story has 2 to 4 chapters. Any other value, including a string, gives 3.
export function parseStoryChapters(value: unknown): 2 | 3 | 4 {
  if (typeof value === "number" && Number.isInteger(value) && value >= 2 && value <= 4) {
    return value as 2 | 3 | 4;
  }
  return 3;
}

export const THREAD_LEFT_BEHIND_OUTCOME_MAX = 160;
export const THREAD_LEFT_BEHIND_NOTICE_CODE = NOTICE_CODES.threadLeftBehind;

export function threadLeftBehindMessage(title: string, outcome: string | null): string {
  const base =
    outcome !== null && outcome.length > 0 ? `Left behind: ${title}: ${outcome}` : `Left behind: ${title}.`;
  let bounded = base;
  while (bounded.length > NOTICE_LIMITS.messageMax) {
    bounded = truncateCodePoints(bounded, codePointLength(bounded) - 1);
  }
  return bounded;
}

export type PlanSalvageResult =
  | {
      ok: true;
      draft: PlanDraft;
      salvageSummary: string | null;
      traits: CampaignTraits | null;
      traitNotices: Notice[];
      castNotices: Notice[];
    }
  | { ok: false; errors: ValidationIssue[] };

function salvagePathList(paths: string[]): string {
  return paths.slice(0, 8).join(", ");
}

function buildSalvageSummary(notes: string[], droppedCount: number): string | null {
  const parts: string[] = [];
  if (notes.length > 0) parts.push(salvagePathList(notes));
  if (droppedCount > 0) parts.push(`${droppedCount} optional item${droppedCount === 1 ? "" : "s"} dropped`);
  if (parts.length === 0) return null;
  return `Plan salvage: ${parts.join("; ")}.`;
}

function castNotice(path: string, message: string): Notice {
  return makeNotice(NOTICE_CODES.castDropped, path, message);
}

interface CastParseSummary {
  notList: boolean;
  invalidEntries: number;
  extraEntries: number;
  droppedNpcIds: number;
  sideReset: boolean;
}

function emptyCastSummary(): CastParseSummary {
  return { notList: false, invalidEntries: 0, extraEntries: 0, droppedNpcIds: 0, sideReset: false };
}

interface CastParseResult {
  present: boolean;
  value: PlanThreadCast[] | undefined;
  summary: CastParseSummary;
}

// One cast_dropped notice at most per thread cast path per call. Counts are
// summarized so a large junk cast cannot flood the bounded notice list.
function pushCastNotice(path: string, summary: CastParseSummary, notices: Notice[]): void {
  const parts: string[] = [];
  if (summary.notList) parts.push("cast was not a list");
  if (summary.invalidEntries > 0) {
    parts.push(`${summary.invalidEntries} invalid entr${summary.invalidEntries === 1 ? "y" : "ies"}`);
  }
  if (summary.extraEntries > 0) {
    parts.push(`${summary.extraEntries} extra entr${summary.extraEntries === 1 ? "y" : "ies"}`);
  }
  if (summary.droppedNpcIds > 0) {
    parts.push(`${summary.droppedNpcIds} NPC link${summary.droppedNpcIds === 1 ? "" : "s"}`);
  }
  if (summary.sideReset) parts.push("old cast dropped after side text change");
  if (parts.length === 0) return;
  notices.push(castNotice(`${path}.cast`, `Cast cleanup: ${parts.join(", ")}.`));
}

// Bare numeric NPC ids become npc:<n> only when that NPC exists. Any other
// value must be an existing npc:N id.
function normalizeNpcIdReference(raw: unknown, npcs: ReadonlyMap<string, string | undefined>): string | null {
  if (typeof raw === "number") {
    const numeric = bareNumericId(raw, 0);
    if (numeric === null) return null;
    const candidate = `npc:${numeric}`;
    return npcs.has(candidate) ? candidate : null;
  }
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  if (NPC_ID_PATTERN.test(trimmed)) return npcs.has(trimmed) ? trimmed : null;
  if (!/^\d+$/u.test(trimmed)) return null;
  const numeric = bareNumericId(Number(trimmed), 0);
  if (numeric === null) return null;
  const candidate = `npc:${numeric}`;
  return npcs.has(candidate) ? candidate : null;
}

// Cast is lenient on every Plan-family call: invalid entries drop, oversize
// text truncates like other thread fields, extra entries drop after the first
// three valid ones, and an unknown or mismatched npcId drops only that field.
// A missing or invalid cast never repairs or fails the call.
function parseThreadCast(raw: unknown, npcs: ReadonlyMap<string, string | undefined>): CastParseResult {
  const summary = emptyCastSummary();
  if (raw === undefined || raw === null) {
    return { present: false, value: undefined, summary };
  }
  if (!Array.isArray(raw)) {
    summary.notList = true;
    return { present: false, value: undefined, summary };
  }
  const entries: PlanThreadCast[] = [];
  raw.forEach((rawEntry) => {
    if (!isPlainObject(rawEntry)) {
      summary.invalidEntries += 1;
      return;
    }
    if (entries.length >= PROBE_LIMITS.castMax) {
      summary.extraEntries += 1;
      return;
    }
    const name =
      typeof rawEntry.name === "string"
        ? trimAndTruncateModelText(rawEntry.name, PROBE_LIMITS.castNameMax)
        : "";
    if (name.length === 0) {
      summary.invalidEntries += 1;
      return;
    }
    const reason =
      typeof rawEntry.reason === "string"
        ? trimAndTruncateModelText(rawEntry.reason, PROBE_LIMITS.castReasonMax)
        : "";
    if (reason.length === 0) {
      summary.invalidEntries += 1;
      return;
    }
    let npcId: string | undefined;
    if (rawEntry.npcId !== undefined && rawEntry.npcId !== null) {
      const candidate = normalizeNpcIdReference(rawEntry.npcId, npcs);
      if (candidate !== null && castNameMatchesNpc(name, npcs.get(candidate))) {
        npcId = candidate;
      } else {
        summary.droppedNpcIds += 1;
      }
    }
    entries.push({ name, reason, ...(npcId !== undefined ? { npcId } : {}) });
  });
  return { present: true, value: entries.length > 0 ? entries : undefined, summary };
}

function sameCast(
  left: readonly PlanThreadCast[] | undefined,
  right: readonly PlanThreadCast[] | undefined,
): boolean {
  const leftLength = left?.length ?? 0;
  const rightLength = right?.length ?? 0;
  if (leftLength !== rightLength) return false;
  for (let index = 0; index < leftLength; index += 1) {
    const a = left?.[index];
    const b = right?.[index];
    if (!a || !b) return false;
    if (a.name !== b.name || a.reason !== b.reason || a.npcId !== b.npcId) return false;
  }
  return true;
}

function parsePlanThread(
  raw: unknown,
  limits: {
    title: number;
    objective: number;
    lead: number;
    contact: number;
    secret: number;
    turn: number;
    conclusion: number;
  },
  path: string,
  npcs: ReadonlyMap<string, string | undefined>,
  notices: Notice[],
): PlanThreadDraft | null {
  if (!isPlainObject(raw)) return null;
  const requiredString = (value: unknown, max: number): string | null => {
    if (typeof value !== "string") return null;
    const text = trimAndTruncateModelText(value, max);
    return text.trim().length > 0 ? text : null;
  };
  const title = requiredString(raw.title, limits.title);
  const objective = requiredString(raw.objective, limits.objective);
  const lead = requiredString(raw.lead, limits.lead);
  const secret = requiredString(raw.secret, limits.secret);
  const turn = requiredString(raw.turn, limits.turn);
  const conclusion = requiredString(raw.conclusion, limits.conclusion);
  if (
    title === null ||
    objective === null ||
    lead === null ||
    secret === null ||
    turn === null ||
    conclusion === null
  ) {
    return null;
  }
  let contact: string | undefined;
  if (raw.contact !== undefined && raw.contact !== null) {
    if (typeof raw.contact !== "string") return null;
    const text = trimAndTruncateModelText(raw.contact, limits.contact);
    if (text.length > 0) contact = text;
  }
  const castRead = parseThreadCast(raw.cast, npcs);
  pushCastNotice(path, castRead.summary, notices);
  return {
    title,
    objective,
    lead,
    ...(contact !== undefined ? { contact } : {}),
    secret,
    turn,
    conclusion,
    ...(castRead.value !== undefined ? { cast: castRead.value } : {}),
  };
}

function parsePlanPressure(
  raw: unknown,
  limits: {
    name: number;
    goal: number;
    sign: number;
    consequence: number;
    move: number;
    moveCount: number;
  },
): PressureDraft | null {
  if (!isPlainObject(raw)) return null;
  const requiredString = (value: unknown, max: number): string | null => {
    if (typeof value !== "string") return null;
    const text = trimAndTruncateModelText(value, max);
    return text.trim().length > 0 ? text : null;
  };
  const name = requiredString(raw.name, limits.name);
  const goal = requiredString(raw.goal, limits.goal);
  const sign = requiredString(raw.sign, limits.sign);
  const consequence = requiredString(raw.consequence, limits.consequence);
  if (name === null || goal === null || sign === null || consequence === null) return null;
  if (!Array.isArray(raw.moves) || raw.moves.length !== limits.moveCount) return null;
  const moves: string[] = [];
  for (const entry of raw.moves) {
    const move = requiredString(entry, limits.move);
    if (move === null) return null;
    moves.push(move);
  }
  if (moves.length !== limits.moveCount) return null;
  return {
    name,
    goal,
    sign,
    consequence,
    moves: moves as PressureMoves,
  };
}

const PLAN_TEXT_LIMITS = Object.freeze({
  title: PROBE_LIMITS.threadTitleMax,
  objective: PROBE_LIMITS.objectiveMax,
  lead: PROBE_LIMITS.threadLeadMax,
  contact: PROBE_LIMITS.threadContactMax,
  secret: PROBE_LIMITS.threadSecretMax,
  turn: PROBE_LIMITS.threadTurnMax,
  conclusion: PROBE_LIMITS.threadConclusionMax,
});

const PRESSURE_TEXT_LIMITS = Object.freeze({
  name: PROBE_LIMITS.nameMax,
  goal: PROBE_LIMITS.goalMax,
  sign: PROBE_LIMITS.signMax,
  consequence: PROBE_LIMITS.consequenceMax,
  move: PROBE_LIMITS.pressureMoveMax,
  moveCount: PROBE_LIMITS.pressureMoves,
});

// Plan output shape and deterministic salvage order. The first raw thread is
// the main thread and must be valid. Later invalid items are dropped and the
// first valid pressure wins. The model must supply a non-empty opening; the
// saved pitch stays a Plan prompt input and never fills an empty opening.
export function parsePlanResponse(
  input: unknown,
  options: { pitch: string; npcs?: readonly { id: string; name?: string }[] },
): PlanSalvageResult {
  if (!isPlainObject(input)) {
    return { ok: false, errors: [issue("", "plan.type", "The plan must be a JSON object.")] };
  }
  const errors: ValidationIssue[] = [];
  const notes: string[] = [];
  const castNotices: Notice[] = [];
  const npcs = new Map((options.npcs ?? []).map((entry) => [entry.id, entry.name]));
  let droppedCount = 0;
  const rawHook =
    typeof input.hook === "string" ? trimAndTruncateModelText(input.hook, PROBE_LIMITS.planHookMax) : "";
  const rawOpening =
    typeof input.opening === "string"
      ? trimAndTruncateModelText(input.opening, PROBE_LIMITS.planOpeningMax)
      : "";
  if (input.hook !== undefined && input.hook !== null && typeof input.hook !== "string") {
    notes.push("hook");
  }
  if (input.opening !== undefined && input.opening !== null && typeof input.opening !== "string") {
    notes.push("opening");
  }
  if (!Array.isArray(input.threads) || input.threads.length === 0) {
    errors.push(
      issue("threads", "plan.threads", "The plan needs an array of threads with a valid main thread."),
    );
    return { ok: false, errors };
  }
  const mainRaw = input.threads[0];
  const main = parsePlanThread(mainRaw, PLAN_TEXT_LIMITS, "threads[0]", npcs, castNotices);
  if (main === null) {
    errors.push(
      issue("threads[0]", "plan.main_invalid", "The first raw thread is the main thread and must be valid."),
    );
    return { ok: false, errors };
  }
  const threads: PlanThreadDraft[] = [main];
  const sideCandidates: { thread: PlanThreadDraft; castNotices: Notice[] }[] = [];
  for (let index = 1; index < input.threads.length; index += 1) {
    const sideCastNotices: Notice[] = [];
    const parsed = parsePlanThread(
      input.threads[index],
      PLAN_TEXT_LIMITS,
      `threads[${index}]`,
      npcs,
      sideCastNotices,
    );
    if (parsed === null) {
      droppedCount += 1;
      continue;
    }
    sideCandidates.push({ thread: parsed, castNotices: sideCastNotices });
  }
  if (sideCandidates.length > 2) {
    notes.push(`${sideCandidates.length - 2} extra thread${sideCandidates.length - 2 === 1 ? "" : "s"}`);
  }
  for (const entry of sideCandidates.slice(0, 2)) {
    threads.push(entry.thread);
    castNotices.push(...entry.castNotices);
  }

  const pressures: PressureDraft[] = [];
  if (!Array.isArray(input.pressures)) {
    if (input.pressures !== undefined && input.pressures !== null) {
      notes.push("pressures");
      droppedCount += 1;
    }
  } else {
    const validPressures: PressureDraft[] = [];
    for (const rawPressure of input.pressures) {
      const parsed = parsePlanPressure(rawPressure, PRESSURE_TEXT_LIMITS);
      if (parsed === null) {
        droppedCount += 1;
        continue;
      }
      validPressures.push(parsed);
    }
    if (validPressures.length > 1) {
      notes.push(`${validPressures.length - 1} extra pressure${validPressures.length - 1 === 1 ? "" : "s"}`);
    }
    if (validPressures[0] !== undefined) pressures.push(validPressures[0]);
  }

  const hook = rawHook.length > 0 ? rawHook : main.objective;
  const opening = rawOpening;
  if (opening.trim().length === 0) {
    errors.push(issue("opening", "plan.opening_required", "The plan must include a non-empty opening."));
    return { ok: false, errors };
  }
  if (codePointLength(hook) > PROBE_LIMITS.planHookMax) {
    errors.push(issue("hook", "plan.hook.too_long", "Plan hook is too long."));
    return { ok: false, errors };
  }
  if (codePointLength(opening) > PROBE_LIMITS.planOpeningMax) {
    errors.push(issue("opening", "plan.opening.too_long", "Plan opening is too long."));
    return { ok: false, errors };
  }
  const draft: PlanDraft = {
    hook,
    opening,
    storyChapters: parseStoryChapters(input.storyChapters),
    threads,
    pressures,
  };
  const traitsResult = parsePlanTraits(input.traits);
  return {
    ok: true,
    draft,
    salvageSummary: buildSalvageSummary(notes, droppedCount),
    traits: traitsResult.traits,
    traitNotices: traitsResult.notices,
    castNotices,
  };
}

const STARTING_PROGRESS = Object.freeze({
  lastProgressStoryPoint: 0,
  lastProgressAct: 0,
  addedAct: 0,
  pushes: 0 as const,
  inPlay: false,
  stage: "open" as const,
  stageAct: 0,
  lastPushAct: 0,
  conclusionDeliveredAct: 0,
});

export function openingPlanFromDraft(
  draft: PlanDraft,
  firstThreadNumber = 1,
): { plan: WorldPlan; nextThreadCounter: number } {
  let numeric = firstThreadNumber;
  const threads: PlanThread[] = draft.threads.map((thread) => {
    const id = `thread:${numeric}`;
    numeric += 1;
    return {
      id,
      title: thread.title,
      objective: thread.objective,
      lead: thread.lead,
      ...(thread.contact !== undefined ? { contact: thread.contact } : {}),
      secret: thread.secret,
      turn: thread.turn,
      conclusion: thread.conclusion,
      ...(thread.cast !== undefined ? { cast: thread.cast.map((entry) => ({ ...entry })) } : {}),
      ...STARTING_PROGRESS,
    };
  });
  return {
    plan: {
      hook: draft.hook,
      opening: draft.opening,
      threads,
      idleActs: 0,
      actCount: 0,
      lastReplanAttemptStoryPoint: null,
      planOutputExhaustedAct: null,
      chapter: 1,
      chapterStartAct: 0,
      story: 1,
      storyStartChapter: 1,
      storyChapters: parseStoryChapters(draft.storyChapters),
      mainVacant: false,
      pendingChapterEnd: null,
      closeHow: null,
      closingDirectionAct: 0,
      finaleIdleActs: 0,
      mainConclusionDue: false,
    },
    nextThreadCounter: Math.max(0, numeric - 1),
  };
}

export function pressureFromDraft(
  draft: PressureDraft,
  input: { id: string; storyPoint: number; rules?: RulesTable },
): WorldPressure {
  const rules = input.rules ?? RULES;
  const cadence = rules.pressureCadence[0];
  if (cadence === undefined) throw new Error("The rules table has no pressure cadence.");
  return {
    id: input.id,
    name: draft.name,
    goal: draft.goal,
    sign: draft.sign,
    consequence: draft.consequence,
    status: "active",
    clock: { segments: rules.clockSegments, filled: 0 },
    cadence,
    lastMoveStoryPoint: input.storyPoint,
    nudgedStoryPoint: null,
    moves: [...draft.moves] as PressureMoves,
    triggerShown: false,
    recordsDormantAct: null,
  };
}

// A bare numeric thread id is accepted only when the exact `thread:N` id
// exists in the live plan.
function normalizeThreadIdReference(rawId: unknown, existingIds: ReadonlySet<string>): string | null {
  if (typeof rawId === "number") {
    const numeric = bareNumericId(rawId, 1);
    if (numeric === null) return null;
    const candidate = `thread:${numeric}`;
    return existingIds.has(candidate) ? candidate : null;
  }
  if (typeof rawId !== "string") return null;
  const trimmed = rawId.trim();
  if (THREAD_ID_PATTERN.test(trimmed)) return trimmed;
  if (BARE_NUMERIC_THREAD_ID_PATTERN.test(trimmed)) {
    const candidate = `thread:${trimmed}`;
    return existingIds.has(candidate) ? candidate : null;
  }
  return null;
}

export type ReplanTrigger = "no_thread" | "cold" | "chapter" | "story";

export const PLAN_OUTPUT_EXHAUSTED_FAILURE_CODE = FAILURE_CODES.outputExhausted;
export const COLD_REPLAN_PAUSE_ACTS = 8;

export type ReplanEligibility =
  { eligible: true; trigger: ReplanTrigger } | { eligible: false; trigger: null };

// Replan eligibility is derived only from the live plan at a fresh act.
// A vacant main runs the chapter Replan. Cold Replan excludes the main thread.
// When the story has ended, the chapter Replan does not run: the next fresh
// act runs the Story Plan in the same slot.
export function deriveReplanEligibility(plan: WorldPlan): ReplanEligibility {
  if (plan.pendingChapterEnd !== null) return { eligible: false, trigger: null };
  if (plan.mainVacant) {
    if (storyEnded(plan)) return { eligible: true, trigger: "story" };
    return { eligible: true, trigger: "chapter" };
  }
  if (plan.threads.length === 0) return { eligible: true, trigger: "no_thread" };
  if (plan.threads.some((thread, index) => index > 0 && thread.pushes >= 2)) {
    return { eligible: true, trigger: "cold" };
  }
  return { eligible: false, trigger: null };
}

// After a Plan call returns no usable text, cold Replan waits 8 committed acts
// so a failing Planning model is not called again on every turn. Chapter and
// no-thread Replan triggers still run, and any Plan success clears the marker.
export function isColdReplanPaused(plan: Pick<WorldPlan, "actCount" | "planOutputExhaustedAct">): boolean {
  if (plan.planOutputExhaustedAct === null) return false;
  return plan.actCount - plan.planOutputExhaustedAct < COLD_REPLAN_PAUSE_ACTS;
}

export function isReplanGapSkip(
  lastReplanAttemptStoryPoint: number | null,
  storyPoint: number,
  rules: RulesTable = RULES,
): boolean {
  if (lastReplanAttemptStoryPoint === null) return false;
  return storyPoint - lastReplanAttemptStoryPoint < rules.direction.replanMinGap;
}

// Threads that a cold-triggered Replan may not close: any referenced by an
// open quest, or progressed within the last six acts.
export function protectedThreadIdsForColdReplan(
  plan: WorldPlan,
  quests: readonly Pick<WorldQuest, "status" | "threadId">[],
): Set<string> {
  const protectedIds = new Set<string>();
  for (const thread of plan.threads) {
    const hasOpenQuest = quests.some(
      (quest) => quest.threadId === thread.id && (quest.status === "offered" || quest.status === "active"),
    );
    const recentProgress = thread.lastProgressAct > 0 && plan.actCount - thread.lastProgressAct <= 6;
    if (hasOpenQuest || recentProgress) protectedIds.add(thread.id);
  }
  return protectedIds;
}

export interface ReplanApplication {
  plan: WorldPlan;
  nextThreadCounter: number;
  keptIds: string[];
  revisedIds: string[];
  newIds: string[];
  closedIds: string[];
  reinsertedIds: string[];
  notices: Notice[];
}

export type ReplanParseResult =
  { ok: true; application: ReplanApplication } | { ok: false; errors: ValidationIssue[] };

interface ParsedReplanThread {
  existingId?: string;
  title: string;
  objective: string;
  lead: string;
  contact?: string | null;
  secret?: string | null;
  turn?: string | null;
  conclusion?: string | null;
  cast?: PlanThreadCast[];
  changed: boolean;
}

function sameOptional(left: string | undefined, right: string | undefined): boolean {
  return left === right;
}

function readOptionalThreadText(
  raw: Record<string, unknown>,
  key: "contact" | "secret" | "turn" | "conclusion",
  max: number,
  path: string,
  errors: ValidationIssue[],
): { present: boolean; value: string | null } {
  if (raw[key] === undefined || raw[key] === null) return { present: false, value: null };
  if (typeof raw[key] !== "string") {
    errors.push(issue(`${path}.${key}`, `replan.thread.${key}`, `${key} must be a string.`));
    return { present: true, value: null };
  }
  const text = trimAndTruncateModelText(raw[key] as string, max);
  return { present: true, value: text.length > 0 ? text : null };
}

// Replan returns only the desired ordered live set. Existing IDs keep or
// revise threads, omitted optional text preserves old values, and new threads
// get the next monotonic IDs. The main stays at index 0 and its title and arc
// fields are frozen outside the chapter Replan. An omitted in-play side is
// reinserted. A cold-triggered Replan cannot close protected threads.
export function parseReplanResponse(
  input: unknown,
  context: {
    plan: WorldPlan;
    quests: readonly Pick<WorldQuest, "status" | "threadId">[];
    counters: WorldCounters;
    actCount: number;
    trigger: ReplanTrigger;
    rules?: RulesTable;
    npcs?: readonly { id: string; name?: string }[];
  },
): ReplanParseResult {
  if (!isPlainObject(input)) {
    return { ok: false, errors: [issue("", "replan.type", "The Replan response must be a JSON object.")] };
  }
  if (!Array.isArray(input.threads)) {
    return { ok: false, errors: [issue("threads", "replan.threads", "Replan must return a threads array.")] };
  }
  const rules = context.rules ?? RULES;
  if (input.threads.length < 1 || input.threads.length > rules.caps.planThreads) {
    return {
      ok: false,
      errors: [issue("threads", "replan.threads_count", "Replan must return one to three live threads.")],
    };
  }
  const errors: ValidationIssue[] = [];
  const notices: Notice[] = [];
  const npcs = new Map((context.npcs ?? []).map((entry) => [entry.id, entry.name]));
  const existingById = new Map(context.plan.threads.map((thread) => [thread.id, thread]));
  const mainOld = context.plan.mainVacant ? null : (context.plan.threads[0] ?? null);
  const seenIds = new Set<string>();
  const parsed: ParsedReplanThread[] = [];
  for (const [index, raw] of input.threads.entries()) {
    const path = `threads[${index}]`;
    if (!isPlainObject(raw)) {
      errors.push(issue(path, "replan.thread.type", "A Replan thread must be an object."));
      continue;
    }
    const readRequired = (key: "title" | "objective" | "lead", max: number): string | null => {
      const value = raw[key];
      if (typeof value !== "string") return null;
      const text = trimAndTruncateModelText(value, max);
      return text.trim().length > 0 ? text : null;
    };
    let title = readRequired("title", PROBE_LIMITS.threadTitleMax);
    const objective = readRequired("objective", PROBE_LIMITS.objectiveMax);
    const lead = readRequired("lead", PROBE_LIMITS.threadLeadMax);
    if (title === null || objective === null || lead === null) {
      errors.push(issue(path, "replan.thread.fields", "A Replan thread needs title, objective, and lead."));
      continue;
    }
    let existingId: string | undefined;
    if (raw.id !== undefined && raw.id !== null) {
      const normalizedId = normalizeThreadIdReference(raw.id, new Set(existingById.keys()));
      if (normalizedId === null) {
        errors.push(issue(`${path}.id`, "replan.thread.id", "Replan thread id is not valid."));
        continue;
      }
      if (!existingById.has(normalizedId)) {
        errors.push(
          issue(`${path}.id`, "replan.thread.unknown", "Replan thread id is not in the live plan."),
        );
        continue;
      }
      if (seenIds.has(normalizedId)) {
        errors.push(issue(`${path}.id`, "replan.thread.duplicate", "Replan thread id is repeated."));
        continue;
      }
      seenIds.add(normalizedId);
      existingId = normalizedId;
    }
    const contactRead = readOptionalThreadText(raw, "contact", PROBE_LIMITS.threadContactMax, path, errors);
    const secretRead = readOptionalThreadText(raw, "secret", PROBE_LIMITS.threadSecretMax, path, errors);
    const turnRead = readOptionalThreadText(raw, "turn", PROBE_LIMITS.threadTurnMax, path, errors);
    const conclusionRead = readOptionalThreadText(
      raw,
      "conclusion",
      PROBE_LIMITS.threadConclusionMax,
      path,
      errors,
    );
    if (errors.some((entry) => entry.path.startsWith(path))) continue;
    const contact = contactRead.value;
    const secret = secretRead.value;
    const turn = turnRead.value;
    const conclusion = conclusionRead.value;
    if (existingId !== undefined) {
      const old = existingById.get(existingId) as PlanThread;
      const isMainThread = mainOld !== null && existingId === mainOld.id;
      const isLockedMain = isMainThread && context.trigger !== "chapter";
      if (isLockedMain) title = old.title;
      const effectiveSecret = isLockedMain
        ? old.secret
        : secret === null || secret === undefined
          ? old.secret
          : secret;
      const effectiveTurn = isLockedMain ? old.turn : turn === null || turn === undefined ? old.turn : turn;
      const effectiveConclusion = isLockedMain
        ? old.conclusion
        : conclusion === null || conclusion === undefined
          ? old.conclusion
          : conclusion;
      const effectiveContact = contact === null || contact === undefined ? old.contact : contact;
      const castRead = isLockedMain
        ? { present: false, value: undefined as PlanThreadCast[] | undefined, summary: emptyCastSummary() }
        : parseThreadCast(raw.cast, npcs);
      let effectiveCast = castRead.present ? castRead.value : old.cast;
      if (
        !isMainThread &&
        !castRead.present &&
        old.cast !== undefined &&
        old.cast.length > 0 &&
        (effectiveTurn !== old.turn || effectiveConclusion !== old.conclusion)
      ) {
        effectiveCast = undefined;
        castRead.summary.sideReset = true;
      }
      pushCastNotice(path, castRead.summary, notices);
      const changed =
        old.title !== title ||
        old.objective !== objective ||
        old.lead !== lead ||
        !sameOptional(old.contact, effectiveContact) ||
        old.secret !== effectiveSecret ||
        old.turn !== effectiveTurn ||
        old.conclusion !== effectiveConclusion ||
        !sameCast(old.cast, effectiveCast);
      parsed.push({
        existingId,
        title,
        objective,
        lead,
        contact: effectiveContact ?? null,
        secret: effectiveSecret,
        turn: effectiveTurn,
        conclusion: effectiveConclusion,
        ...(effectiveCast !== undefined && effectiveCast.length > 0 ? { cast: effectiveCast } : {}),
        changed,
      });
    } else {
      if (secret === undefined || secret === null) {
        errors.push(issue(`${path}.secret`, "replan.thread.secret_required", "A new thread needs a secret."));
        continue;
      }
      if (turn === undefined || turn === null) {
        errors.push(issue(`${path}.turn`, "replan.thread.turn_required", "A new thread needs a turn."));
        continue;
      }
      if (conclusion === undefined || conclusion === null) {
        errors.push(
          issue(
            `${path}.conclusion`,
            "replan.thread.conclusion_required",
            "A new thread needs a conclusion.",
          ),
        );
        continue;
      }
      const castRead = parseThreadCast(raw.cast, npcs);
      pushCastNotice(path, castRead.summary, notices);
      parsed.push({
        title,
        objective,
        lead,
        contact,
        secret,
        turn,
        conclusion,
        ...(castRead.value !== undefined ? { cast: castRead.value } : {}),
        changed: true,
      });
    }
  }
  if (errors.length > 0) return { ok: false, errors };

  // Put the existing main back at index 0. Reinsert an omitted main.
  const reinsertedIds: string[] = [];
  if (mainOld !== null) {
    const mainIndex = parsed.findIndex((entry) => entry.existingId === mainOld.id);
    if (mainIndex === -1) {
      parsed.unshift({
        existingId: mainOld.id,
        title: mainOld.title,
        objective: mainOld.objective,
        lead: mainOld.lead,
        contact: mainOld.contact ?? null,
        secret: mainOld.secret,
        turn: mainOld.turn,
        conclusion: mainOld.conclusion,
        ...(mainOld.cast !== undefined ? { cast: clonePlanThreadCast(mainOld.cast) } : {}),
        changed: false,
      });
      seenIds.add(mainOld.id);
      reinsertedIds.push(mainOld.id);
    } else if (mainIndex > 0) {
      const [mainEntry] = parsed.splice(mainIndex, 1);
      if (mainEntry) parsed.unshift(mainEntry);
    }
  }
  // Reinsert omitted in-play side threads at their place in the old plan order.
  const oldIndexById = new Map(context.plan.threads.map((thread, index) => [thread.id, index]));
  const parsedIds = new Set(parsed.map((entry) => entry.existingId).filter((id): id is string => !!id));
  context.plan.threads.forEach((old, oldIndex) => {
    if (mainOld !== null && old.id === mainOld.id) return;
    if (!old.inPlay || parsedIds.has(old.id)) return;
    let insertionIndex = -1;
    for (let index = 0; index < parsed.length; index += 1) {
      const existingId = parsed[index]?.existingId;
      if (existingId === undefined) continue;
      const existingIndex = oldIndexById.get(existingId);
      if (existingIndex !== undefined && existingIndex > oldIndex) {
        insertionIndex = index;
        break;
      }
    }
    if (insertionIndex === -1) {
      let lastExisting = -1;
      for (let index = 0; index < parsed.length; index += 1) {
        if (parsed[index]?.existingId !== undefined) lastExisting = index;
      }
      insertionIndex = lastExisting === -1 ? parsed.length : lastExisting + 1;
    }
    parsed.splice(insertionIndex, 0, {
      existingId: old.id,
      title: old.title,
      objective: old.objective,
      lead: old.lead,
      contact: old.contact ?? null,
      secret: old.secret,
      turn: old.turn,
      conclusion: old.conclusion,
      ...(old.cast !== undefined ? { cast: clonePlanThreadCast(old.cast) } : {}),
      changed: false,
    });
    parsedIds.add(old.id);
    reinsertedIds.push(old.id);
  });
  if (parsed.length > rules.caps.planThreads) {
    let overBy = parsed.length - rules.caps.planThreads;
    // Over cap: drop new threads first. The main and every in-play side stay.
    for (let index = parsed.length - 1; index >= 0 && overBy > 0; index -= 1) {
      const entry = parsed[index];
      if (!entry || entry.existingId !== undefined) continue;
      parsed.splice(index, 1);
      overBy -= 1;
    }
    if (overBy > 0) {
      for (let index = parsed.length - 1; index >= 0 && overBy > 0; index -= 1) {
        const entry = parsed[index];
        if (!entry || entry.existingId === undefined) continue;
        if (mainOld !== null && entry.existingId === mainOld.id) continue;
        const old = existingById.get(entry.existingId);
        if (old?.inPlay) continue;
        parsed.splice(index, 1);
        overBy -= 1;
      }
    }
    if (overBy > 0) {
      return {
        ok: false,
        errors: [issue("threads", "replan.threads_count", "Replan must return one to three live threads.")],
      };
    }
  }
  const seenAfterReinsert = new Set(
    parsed.map((entry) => entry.existingId).filter((id): id is string => !!id),
  );
  if (context.trigger === "cold") {
    const protectedIds = protectedThreadIdsForColdReplan(context.plan, context.quests);
    for (const protectedId of protectedIds) {
      if (!seenAfterReinsert.has(protectedId)) {
        errors.push(
          issue(
            "threads",
            "replan.protected_thread",
            `Cold Replan must retain protected thread ${protectedId}.`,
          ),
        );
      }
    }
    if (errors.length > 0) return { ok: false, errors };
  }
  let nextThreadCounter = context.counters.thread;
  const keptIds: string[] = [];
  const revisedIds: string[] = [];
  const newIds: string[] = [];
  const threads: PlanThread[] = [];
  for (const entry of parsed) {
    if (entry.existingId !== undefined) {
      const old = existingById.get(entry.existingId) as PlanThread;
      const contact = entry.contact === null || entry.contact === undefined ? old.contact : entry.contact;
      const secret = entry.secret === null || entry.secret === undefined ? old.secret : entry.secret;
      const turn = entry.turn === null || entry.turn === undefined ? old.turn : entry.turn;
      const conclusion =
        entry.conclusion === null || entry.conclusion === undefined ? old.conclusion : entry.conclusion;
      const cast = clonePlanThreadCast(entry.cast);
      threads.push({
        id: old.id,
        title: entry.title,
        objective: entry.objective,
        lead: entry.lead,
        ...(contact !== undefined ? { contact } : {}),
        secret,
        turn,
        conclusion,
        ...(cast !== undefined && cast.length > 0 ? { cast } : {}),
        stage: old.stage,
        stageAct: old.stageAct,
        lastPushAct: old.lastPushAct,
        conclusionDeliveredAct: old.conclusionDeliveredAct,
        lastProgressStoryPoint: old.lastProgressStoryPoint,
        lastProgressAct: old.lastProgressAct,
        addedAct: old.addedAct,
        pushes: 0,
        inPlay: old.inPlay,
      });
      if (entry.changed) revisedIds.push(old.id);
      else keptIds.push(old.id);
    } else {
      nextThreadCounter += 1;
      const id = `thread:${nextThreadCounter}`;
      newIds.push(id);
      const cast = clonePlanThreadCast(entry.cast);
      threads.push({
        id,
        title: entry.title,
        objective: entry.objective,
        lead: entry.lead,
        ...(entry.contact !== undefined && entry.contact !== null ? { contact: entry.contact } : {}),
        secret: entry.secret as string,
        turn: entry.turn as string,
        conclusion: entry.conclusion as string,
        ...(cast !== undefined && cast.length > 0 ? { cast } : {}),
        ...STARTING_PROGRESS,
        addedAct: context.actCount,
      });
    }
  }
  const keptSet = new Set([...keptIds, ...revisedIds, ...newIds]);
  const closedIds = context.plan.threads
    .filter((thread) => !keptSet.has(thread.id))
    .map((thread) => thread.id);
  return {
    ok: true,
    application: {
      plan: {
        ...context.plan,
        threads,
        lastReplanAttemptStoryPoint: null,
        planOutputExhaustedAct: null,
      },
      nextThreadCounter,
      keptIds,
      revisedIds,
      newIds,
      closedIds,
      reinsertedIds,
      notices,
    },
  };
}

// Ordinary push selection: non-cold live threads, never pushed first, then
// oldest lastPushAct, then plan order.
export function selectPushThread(plan: WorldPlan, rules: RulesTable = RULES): PlanThread | null {
  if (plan.threads.length === 0) return null;
  const nonCold = plan.threads
    .map((thread, index) => ({ thread, index }))
    .filter((entry) => entry.thread.pushes < rules.direction.pushesBeforeCold);
  if (nonCold.length === 0) return null;
  nonCold.sort((left, right) => {
    const leftNever = left.thread.lastPushAct === 0;
    const rightNever = right.thread.lastPushAct === 0;
    if (leftNever !== rightNever) return leftNever ? -1 : 1;
    if (left.thread.lastPushAct !== right.thread.lastPushAct) {
      return left.thread.lastPushAct - right.thread.lastPushAct;
    }
    return left.index - right.index;
  });
  return nonCold[0]?.thread ?? null;
}

export function isPushTurnEligible(input: {
  kind: "opening" | "act" | "roll" | "back_off" | "correction";
  parentIdleActs: number;
  plan: WorldPlan;
  hasCheckOffer: boolean;
  moveDelivered: boolean;
  ancestorMoveDelivered: boolean;
  pendingMoveOffer: boolean;
  rules?: RulesTable;
}): PlanThread | null {
  const rules = input.rules ?? RULES;
  if (input.kind !== "act") return null;
  if (input.hasCheckOffer) return null;
  if (input.moveDelivered || input.ancestorMoveDelivered || input.pendingMoveOffer) return null;
  if (input.parentIdleActs < rules.direction.idleActsBeforePush - 1) return null;
  return selectPushThread(input.plan, rules);
}

// Chapter Replan output: a new main at index 0 (new or reused in-play side),
// revised or dropped sides, and an optional pressure parsed like the opening
// pressure.
export interface ChapterReplanApplication {
  plan: WorldPlan;
  nextThreadCounter: number;
  closedIds: string[];
  newIds: string[];
  reusedMainId: string | null;
  pressure: PressureDraft | null;
  pressureMissing: boolean;
  dropped: StoryPlanDroppedThread[];
  salvageSummary: string | null;
  notices: Notice[];
}

export type ChapterReplanParseResult =
  { ok: true; application: ChapterReplanApplication } | { ok: false; errors: ValidationIssue[] };

// A chapter Replan may rewrite the hook to 1-600 code points. Any missing,
// empty, or non-string value keeps the old hook. Over 600 code points cuts at
// the last sentence end, else at the last word boundary; nothing usable keeps
// the old hook.
function parseChapterReplanHook(
  raw: unknown,
  oldHook: string,
): { hook: string; status: "ok" | "cut" | "ignored" } {
  if (typeof raw !== "string") return { hook: oldHook, status: "ignored" };
  const trimmed = raw.trim();
  if (trimmed.length === 0) return { hook: oldHook, status: "ignored" };
  if (codePointLength(trimmed) <= PROBE_LIMITS.chapterHookMax) {
    return { hook: trimmed, status: "ok" };
  }
  const sentenceCut = cutModelTextAtSentenceEnd(trimmed, PROBE_LIMITS.chapterHookMax);
  if (sentenceCut !== null) return { hook: sentenceCut, status: "cut" };
  const wordCut = cutModelTextAtWordBoundary(trimmed, PROBE_LIMITS.chapterHookMax);
  if (wordCut !== null) return { hook: wordCut, status: "cut" };
  return { hook: oldHook, status: "ignored" };
}

export function parseChapterReplanResponse(
  input: unknown,
  context: {
    plan: WorldPlan;
    counters: WorldCounters;
    actCount: number;
    rules?: RulesTable;
    npcs?: readonly { id: string; name?: string }[];
  },
): ChapterReplanParseResult {
  if (!isPlainObject(input)) {
    return {
      ok: false,
      errors: [issue("", "chapter_replan.type", "The chapter Replan response must be a JSON object.")],
    };
  }
  const rules = context.rules ?? RULES;
  if (
    !Array.isArray(input.threads) ||
    input.threads.length < 1 ||
    input.threads.length > rules.caps.planThreads
  ) {
    return {
      ok: false,
      errors: [
        issue(
          "threads",
          "chapter_replan.threads_count",
          "The chapter Replan must return one to three live threads.",
        ),
      ],
    };
  }
  const existingById = new Map(context.plan.threads.map((thread) => [thread.id, thread]));
  const notices: Notice[] = [];
  const npcs = new Map((context.npcs ?? []).map((entry) => [entry.id, entry.name]));
  const notes: string[] = [];
  let droppedCount = 0;
  const readThreadText = (
    raw: Record<string, unknown>,
    key: string,
    max: number,
    path: string,
    errors: ValidationIssue[],
    required: boolean,
  ): string | null | undefined => {
    if (raw[key] === undefined || raw[key] === null) {
      if (!required) return null;
      errors.push(issue(`${path}.${key}`, "chapter_replan.thread.field", `${key} is required.`));
      return undefined;
    }
    if (typeof raw[key] !== "string") {
      errors.push(issue(`${path}.${key}`, "chapter_replan.thread.field", `${key} must be a string.`));
      return undefined;
    }
    const text = trimAndTruncateModelText(raw[key] as string, max);
    if (text.trim().length === 0) {
      if (!required) return null;
      errors.push(issue(`${path}.${key}`, "chapter_replan.thread.field", `${key} is required.`));
      return undefined;
    }
    return text;
  };

  const mainErrors: ValidationIssue[] = [];
  const mainRaw = input.threads[0];
  if (!isPlainObject(mainRaw)) {
    return {
      ok: false,
      errors: [issue("threads[0]", "chapter_replan.main_invalid", "The first thread must be the new main.")],
    };
  }
  const mainTitle = readThreadText(
    mainRaw,
    "title",
    PROBE_LIMITS.threadTitleMax,
    "threads[0]",
    mainErrors,
    true,
  );
  const mainObjective = readThreadText(
    mainRaw,
    "objective",
    PROBE_LIMITS.objectiveMax,
    "threads[0]",
    mainErrors,
    true,
  );
  const mainLead = readThreadText(
    mainRaw,
    "lead",
    PROBE_LIMITS.threadLeadMax,
    "threads[0]",
    mainErrors,
    true,
  );
  const mainSecret = readThreadText(
    mainRaw,
    "secret",
    PROBE_LIMITS.threadSecretMax,
    "threads[0]",
    mainErrors,
    true,
  );
  const mainTurn = readThreadText(
    mainRaw,
    "turn",
    PROBE_LIMITS.threadTurnMax,
    "threads[0]",
    mainErrors,
    true,
  );
  const mainConclusion = readThreadText(
    mainRaw,
    "conclusion",
    PROBE_LIMITS.threadConclusionMax,
    "threads[0]",
    mainErrors,
    true,
  );
  const mainContact = readThreadText(
    mainRaw,
    "contact",
    PROBE_LIMITS.threadContactMax,
    "threads[0]",
    mainErrors,
    false,
  );
  let reusedMainId: string | null = null;
  let ignoredMainId = false;
  if (mainRaw.id !== undefined && mainRaw.id !== null) {
    const normalizedId = normalizeThreadIdReference(mainRaw.id, new Set(existingById.keys()));
    const existing = normalizedId === null ? undefined : existingById.get(normalizedId);
    if (existing !== undefined && existing.inPlay) {
      reusedMainId = normalizedId;
    } else {
      // An id that does not name an in-play side thread is ignored and the
      // first thread becomes a new main with a code-assigned id.
      ignoredMainId = true;
    }
  }
  if (
    mainErrors.length > 0 ||
    mainTitle === undefined ||
    mainObjective === undefined ||
    mainLead === undefined ||
    mainSecret === undefined ||
    mainTurn === undefined ||
    mainConclusion === undefined ||
    mainContact === undefined
  ) {
    return {
      ok: false,
      errors:
        mainErrors.length > 0
          ? mainErrors
          : [issue("threads[0]", "chapter_replan.main_invalid", "The new main thread is not valid.")],
    };
  }

  if (ignoredMainId) {
    notices.push(
      makeNotice(NOTICE_CODES.chapterMainIdIgnored, "threads[0].id", "The main thread id was ignored."),
    );
  }
  let nextThreadCounter = context.counters.thread;
  const newIds: string[] = [];
  let mainId: string;
  let mainThread: PlanThread;
  const mainCastRead = parseThreadCast(mainRaw.cast, npcs);
  pushCastNotice("threads[0]", mainCastRead.summary, notices);
  const mainCast = mainCastRead.value;
  const mainTitleText = mainTitle as string;
  const mainObjectiveText = mainObjective as string;
  const mainLeadText = mainLead as string;
  const mainSecretText = mainSecret as string;
  const mainTurnText = mainTurn as string;
  const mainConclusionText = mainConclusion as string;
  if (reusedMainId !== null) {
    const old = existingById.get(reusedMainId) as PlanThread;
    mainId = old.id;
    mainThread = {
      id: old.id,
      title: mainTitleText,
      objective: mainObjectiveText,
      lead: mainLeadText,
      ...(mainContact !== null
        ? { contact: mainContact }
        : old.contact !== undefined
          ? { contact: old.contact }
          : {}),
      secret: mainSecretText,
      turn: mainTurnText,
      conclusion: mainConclusionText,
      ...(mainCast !== undefined ? { cast: mainCast } : {}),
      stage: "open",
      stageAct: context.actCount,
      lastPushAct: old.lastPushAct,
      conclusionDeliveredAct: 0,
      lastProgressStoryPoint: old.lastProgressStoryPoint,
      lastProgressAct: old.lastProgressAct,
      addedAct: old.addedAct,
      pushes: 0,
      inPlay: old.inPlay,
    };
  } else {
    nextThreadCounter += 1;
    mainId = `thread:${nextThreadCounter}`;
    newIds.push(mainId);
    mainThread = {
      id: mainId,
      title: mainTitleText,
      objective: mainObjectiveText,
      lead: mainLeadText,
      ...(mainContact !== null ? { contact: mainContact } : {}),
      secret: mainSecretText,
      turn: mainTurnText,
      conclusion: mainConclusionText,
      ...(mainCast !== undefined ? { cast: mainCast } : {}),
      ...STARTING_PROGRESS,
      stageAct: context.actCount,
      addedAct: context.actCount,
    };
  }

  const threads: PlanThread[] = [mainThread];
  const usedIds = new Set<string>();
  if (reusedMainId !== null) usedIds.add(reusedMainId);
  for (let index = 1; index < input.threads.length; index += 1) {
    const path = `threads[${index}]`;
    const raw = input.threads[index];
    if (!isPlainObject(raw)) {
      droppedCount += 1;
      continue;
    }
    if (threads.length >= rules.caps.planThreads) {
      droppedCount += 1;
      continue;
    }
    const sideErrors: ValidationIssue[] = [];
    let existingId: string | undefined;
    if (raw.id !== undefined && raw.id !== null) {
      const normalizedId = normalizeThreadIdReference(raw.id, new Set(existingById.keys()));
      if (
        normalizedId === null ||
        !existingById.has(normalizedId) ||
        usedIds.has(normalizedId) ||
        normalizedId === mainId
      ) {
        droppedCount += 1;
        continue;
      }
      existingId = normalizedId;
    }
    if (existingId !== undefined) {
      // Match cold Replan field merging on an existing side: a valid given
      // string updates the field, while an omitted or empty field keeps the
      // old value. An id-only entry keeps the old text and fields. Every
      // retained side resets its cold push progress at the chapter start, so
      // a carried push count cannot trigger a cold Replan on the next act.
      const old = existingById.get(existingId) as PlanThread;
      const title = readThreadText(raw, "title", PROBE_LIMITS.threadTitleMax, path, sideErrors, false);
      const objective = readThreadText(raw, "objective", PROBE_LIMITS.objectiveMax, path, sideErrors, false);
      const lead = readThreadText(raw, "lead", PROBE_LIMITS.threadLeadMax, path, sideErrors, false);
      const contact = readThreadText(raw, "contact", PROBE_LIMITS.threadContactMax, path, sideErrors, false);
      const secret = readThreadText(raw, "secret", PROBE_LIMITS.threadSecretMax, path, sideErrors, false);
      const turn = readThreadText(raw, "turn", PROBE_LIMITS.threadTurnMax, path, sideErrors, false);
      const conclusion = readThreadText(
        raw,
        "conclusion",
        PROBE_LIMITS.threadConclusionMax,
        path,
        sideErrors,
        false,
      );
      if (sideErrors.length > 0) {
        droppedCount += 1;
        continue;
      }
      const effectiveTurn = turn ?? old.turn;
      const effectiveConclusion = conclusion ?? old.conclusion;
      const castRead = parseThreadCast(raw.cast, npcs);
      let effectiveCast = castRead.present ? castRead.value : old.cast;
      if (
        !castRead.present &&
        old.cast !== undefined &&
        old.cast.length > 0 &&
        (effectiveTurn !== old.turn || effectiveConclusion !== old.conclusion)
      ) {
        effectiveCast = undefined;
        castRead.summary.sideReset = true;
      }
      pushCastNotice(path, castRead.summary, notices);
      usedIds.add(existingId);
      threads.push({
        id: old.id,
        title: title ?? old.title,
        objective: objective ?? old.objective,
        lead: lead ?? old.lead,
        ...(contact !== null && contact !== undefined
          ? { contact }
          : old.contact !== undefined
            ? { contact: old.contact }
            : {}),
        secret: secret ?? old.secret,
        turn: effectiveTurn,
        conclusion: effectiveConclusion,
        ...(effectiveCast !== undefined && effectiveCast.length > 0
          ? { cast: clonePlanThreadCast(effectiveCast) }
          : {}),
        stage: old.stage,
        stageAct: old.stageAct,
        lastPushAct: old.lastPushAct,
        conclusionDeliveredAct: old.conclusionDeliveredAct,
        lastProgressStoryPoint: old.lastProgressStoryPoint,
        lastProgressAct: old.lastProgressAct,
        addedAct: old.addedAct,
        pushes: 0,
        inPlay: old.inPlay,
      });
    } else {
      const title = readThreadText(raw, "title", PROBE_LIMITS.threadTitleMax, path, sideErrors, true);
      const objective = readThreadText(raw, "objective", PROBE_LIMITS.objectiveMax, path, sideErrors, true);
      const lead = readThreadText(raw, "lead", PROBE_LIMITS.threadLeadMax, path, sideErrors, true);
      const contact = readThreadText(raw, "contact", PROBE_LIMITS.threadContactMax, path, sideErrors, false);
      const secret = readThreadText(raw, "secret", PROBE_LIMITS.threadSecretMax, path, sideErrors, true);
      const turn = readThreadText(raw, "turn", PROBE_LIMITS.threadTurnMax, path, sideErrors, true);
      const conclusion = readThreadText(
        raw,
        "conclusion",
        PROBE_LIMITS.threadConclusionMax,
        path,
        sideErrors,
        true,
      );
      if (
        sideErrors.length > 0 ||
        title === undefined ||
        title === null ||
        objective === undefined ||
        objective === null ||
        lead === undefined ||
        lead === null ||
        secret === undefined ||
        secret === null ||
        turn === undefined ||
        turn === null ||
        conclusion === undefined ||
        conclusion === null
      ) {
        droppedCount += 1;
        continue;
      }
      nextThreadCounter += 1;
      const id = `thread:${nextThreadCounter}`;
      newIds.push(id);
      const castRead = parseThreadCast(raw.cast, npcs);
      pushCastNotice(path, castRead.summary, notices);
      threads.push({
        id,
        title,
        objective,
        lead,
        ...(contact !== null && contact !== undefined ? { contact } : {}),
        secret,
        turn,
        conclusion,
        ...(castRead.value !== undefined ? { cast: castRead.value } : {}),
        ...STARTING_PROGRESS,
        addedAct: context.actCount,
      });
    }
  }

  let pressure: PressureDraft | null = null;
  let pressureMissing = false;
  if (input.pressures === undefined || input.pressures === null) {
    pressureMissing = true;
  } else if (!Array.isArray(input.pressures)) {
    pressureMissing = true;
    notes.push("pressures");
  } else {
    const valid: PressureDraft[] = [];
    for (const rawPressure of input.pressures) {
      const parsed = parsePlanPressure(rawPressure, PRESSURE_TEXT_LIMITS);
      if (parsed !== null) valid.push(parsed);
    }
    if (valid.length > 1) {
      notes.push(`${valid.length - 1} extra pressure${valid.length - 1 === 1 ? "" : "s"}`);
    }
    if (valid[0] !== undefined) pressure = valid[0];
    else pressureMissing = true;
  }
  if (input.pressures !== undefined && input.pressures !== null && !Array.isArray(input.pressures)) {
    droppedCount += 1;
  }

  const existingIds = new Set(existingById.keys());
  const dropped: StoryPlanDroppedThread[] = [];
  if (input.dropped !== undefined && input.dropped !== null) {
    if (!Array.isArray(input.dropped)) {
      notices.push(
        makeNotice(
          NOTICE_CODES.chapterDroppedIgnored,
          "dropped",
          "The chapter Replan dropped list was ignored.",
        ),
      );
    } else {
      for (let index = 0; index < input.dropped.length; index += 1) {
        const rawEntry = input.dropped[index];
        const path = `dropped[${index}]`;
        const invalid = () =>
          notices.push(
            makeNotice(
              NOTICE_CODES.chapterDroppedIgnored,
              path,
              "An invalid dropped thread entry was ignored.",
            ),
          );
        if (!isPlainObject(rawEntry)) {
          invalid();
          continue;
        }
        const normalizedId = normalizeThreadIdReference(rawEntry.id, existingIds);
        const oldIndex =
          normalizedId === null ? -1 : context.plan.threads.findIndex((thread) => thread.id === normalizedId);
        const old = normalizedId === null ? undefined : existingById.get(normalizedId);
        const isMain = !context.plan.mainVacant && oldIndex === 0;
        if (
          normalizedId === null ||
          old === undefined ||
          oldIndex < 0 ||
          isMain ||
          !old.inPlay ||
          usedIds.has(normalizedId) ||
          normalizedId === mainId ||
          dropped.some((entry) => entry.id === normalizedId)
        ) {
          invalid();
          continue;
        }
        let outcome: string | null = null;
        if (
          rawEntry.outcome !== undefined &&
          rawEntry.outcome !== null &&
          typeof rawEntry.outcome === "string"
        ) {
          const text = trimAndTruncateModelText(
            rawEntry.outcome.replace(/\s+/gu, " "),
            THREAD_LEFT_BEHIND_OUTCOME_MAX,
          );
          if (text.length > 0) outcome = text;
        }
        dropped.push({ id: normalizedId, outcome });
      }
    }
  }
  const closedIds = context.plan.threads
    .filter((thread) => thread.id !== mainId && !usedIds.has(thread.id))
    .map((thread) => thread.id);
  const hookRead = parseChapterReplanHook(input.hook, context.plan.hook);
  if (hookRead.status === "ignored") {
    notices.push(makeNotice(NOTICE_CODES.chapterHookIgnored, "hook", "The chapter Replan hook was ignored."));
  } else if (hookRead.status === "cut") {
    notices.push(
      makeNotice(NOTICE_CODES.chapterHookCut, "hook", "The chapter Replan hook was cut to its limit."),
    );
  }
  const plan: WorldPlan = {
    ...context.plan,
    hook: hookRead.hook,
    threads,
    mainVacant: false,
    chapterStartAct: context.actCount,
    pendingChapterEnd: null,
    closeHow: null,
    closingDirectionAct: 0,
    finaleIdleActs: 0,
    mainConclusionDue: false,
    lastReplanAttemptStoryPoint: null,
    planOutputExhaustedAct: null,
  };
  const parts: string[] = [];
  if (notes.length > 0) parts.push(notes.slice(0, 8).join(", "));
  if (droppedCount > 0) parts.push(`${droppedCount} optional item${droppedCount === 1 ? "" : "s"} dropped`);
  return {
    ok: true,
    application: {
      plan,
      nextThreadCounter,
      closedIds,
      newIds,
      reusedMainId,
      pressure,
      pressureMissing,
      dropped,
      salvageSummary: parts.length > 0 ? `Chapter Replan salvage: ${parts.join("; ")}.` : null,
      notices,
    },
  };
}

// Story Plan output: a new story in the same world. New hook, opening,
// 1-3 new threads with fresh ids, an optional pressure, storyChapters, and
// player-safe outcomes for old in-play side threads. The Story Plan closes
// every old thread and ignores traits.
export interface StoryPlanDroppedThread {
  id: string;
  outcome: string | null;
}

export interface StoryPlanApplication {
  plan: WorldPlan;
  nextThreadCounter: number;
  closedIds: string[];
  newIds: string[];
  pressure: PressureDraft | null;
  pressureMissing: boolean;
  dropped: StoryPlanDroppedThread[];
  salvageSummary: string | null;
  notices: Notice[];
}

export type StoryPlanParseResult =
  { ok: true; application: StoryPlanApplication } | { ok: false; errors: ValidationIssue[] };

export const STORY_DROPPED_IGNORED_NOTICE_CODE = NOTICE_CODES.storyDroppedIgnored;
export const STORY_PLAN_CUT_NOTICE_CODE = NOTICE_CODES.storyPlanCut;

export function parseStoryPlanResponse(
  input: unknown,
  context: {
    plan: WorldPlan;
    counters: WorldCounters;
    actCount: number;
    rules?: RulesTable;
    npcs?: readonly { id: string; name?: string }[];
  },
): StoryPlanParseResult {
  if (!isPlainObject(input)) {
    return {
      ok: false,
      errors: [issue("", "story_plan.type", "The Story Plan response must be a JSON object.")],
    };
  }
  const rules = context.rules ?? RULES;
  const notices: Notice[] = [];
  const npcs = new Map((context.npcs ?? []).map((entry) => [entry.id, entry.name]));
  const notes: string[] = [];
  let droppedCount = 0;
  const errors: ValidationIssue[] = [];

  // Required Story Plan prose: over the limit cuts at the last sentence end
  // at or under the limit, else at the last word boundary, with a debug notice.
  // A value that is missing, empty, or unusable after the cut still repairs.
  const readRequiredText = (value: unknown, max: number, path: "hook" | "opening"): string | null => {
    if (typeof value !== "string") return null;
    const text = value.trim();
    if (text.length === 0) return null;
    if (codePointLength(text) <= max) return text;
    const cut = cutModelText(text, max);
    if (cut === null) return null;
    notices.push(makeNotice(NOTICE_CODES.storyPlanCut, path, `The Story Plan ${path} was cut to its limit.`));
    return cut;
  };
  const hook = readRequiredText(input.hook, PROBE_LIMITS.planHookMax, "hook");
  const opening = readRequiredText(input.opening, PROBE_LIMITS.planOpeningMax, "opening");
  if (hook === null) {
    errors.push(issue("hook", "story_plan.hook", "Make the hook two or three sentences."));
  }
  if (opening === null) {
    errors.push(issue("opening", "story_plan.opening", "Shorten the opening to one short paragraph."));
  }
  if (!Array.isArray(input.threads) || input.threads.length === 0) {
    errors.push(
      issue(
        "threads",
        "story_plan.threads",
        "The Story Plan needs an array of threads with a valid main thread.",
      ),
    );
    return { ok: false, errors };
  }
  const main = parsePlanThread(input.threads[0], PLAN_TEXT_LIMITS, "threads[0]", npcs, notices);
  if (main === null) {
    errors.push(
      issue(
        "threads[0]",
        "story_plan.main_invalid",
        "The first raw thread is the main thread and must be valid.",
      ),
    );
    return { ok: false, errors };
  }
  const drafts: PlanThreadDraft[] = [main];
  for (let index = 1; index < input.threads.length; index += 1) {
    const sideNotices: Notice[] = [];
    const parsed = parsePlanThread(
      input.threads[index],
      PLAN_TEXT_LIMITS,
      `threads[${index}]`,
      npcs,
      sideNotices,
    );
    if (parsed === null) {
      droppedCount += 1;
      continue;
    }
    if (drafts.length >= rules.caps.planThreads) {
      droppedCount += 1;
      continue;
    }
    drafts.push(parsed);
    notices.push(...sideNotices);
  }
  if (errors.length > 0 || hook === null || opening === null) {
    return { ok: false, errors };
  }

  let pressure: PressureDraft | null = null;
  let pressureMissing = false;
  if (input.pressures === undefined || input.pressures === null) {
    pressureMissing = true;
  } else if (!Array.isArray(input.pressures)) {
    pressureMissing = true;
    notes.push("pressures");
    droppedCount += 1;
  } else {
    const valid: PressureDraft[] = [];
    for (const rawPressure of input.pressures) {
      const parsed = parsePlanPressure(rawPressure, PRESSURE_TEXT_LIMITS);
      if (parsed !== null) valid.push(parsed);
    }
    if (valid.length > 1) {
      notes.push(`${valid.length - 1} extra pressure${valid.length - 1 === 1 ? "" : "s"}`);
    }
    if (valid[0] !== undefined) pressure = valid[0];
    else pressureMissing = true;
  }

  const existingIds = new Set(context.plan.threads.map((thread) => thread.id));
  const dropped: StoryPlanDroppedThread[] = [];
  if (input.dropped !== undefined && input.dropped !== null) {
    if (!Array.isArray(input.dropped)) {
      notices.push(
        makeNotice(NOTICE_CODES.storyDroppedIgnored, "dropped", "The Story Plan dropped list was ignored."),
      );
    } else {
      for (let index = 0; index < input.dropped.length; index += 1) {
        const rawEntry = input.dropped[index];
        const path = `dropped[${index}]`;
        const invalid = () =>
          notices.push(
            makeNotice(
              NOTICE_CODES.storyDroppedIgnored,
              path,
              "An invalid dropped thread entry was ignored.",
            ),
          );
        if (!isPlainObject(rawEntry)) {
          invalid();
          continue;
        }
        const normalizedId = normalizeThreadIdReference(rawEntry.id, existingIds);
        const oldIndex =
          normalizedId === null ? -1 : context.plan.threads.findIndex((thread) => thread.id === normalizedId);
        const old = normalizedId === null ? undefined : context.plan.threads[oldIndex];
        const isMain = !context.plan.mainVacant && oldIndex === 0;
        if (
          normalizedId === null ||
          old === undefined ||
          oldIndex < 0 ||
          isMain ||
          !old.inPlay ||
          dropped.some((entry) => entry.id === normalizedId)
        ) {
          invalid();
          continue;
        }
        let outcome: string | null = null;
        if (
          rawEntry.outcome !== undefined &&
          rawEntry.outcome !== null &&
          typeof rawEntry.outcome === "string"
        ) {
          const text = trimAndTruncateModelText(
            rawEntry.outcome.replace(/\s+/gu, " "),
            THREAD_LEFT_BEHIND_OUTCOME_MAX,
          );
          if (text.length > 0) outcome = text;
        }
        dropped.push({ id: normalizedId, outcome });
      }
    }
  }

  let nextThreadCounter = context.counters.thread;
  const threads: PlanThread[] = drafts.map((draft) => {
    nextThreadCounter += 1;
    return {
      id: `thread:${nextThreadCounter}`,
      title: draft.title,
      objective: draft.objective,
      lead: draft.lead,
      ...(draft.contact !== undefined ? { contact: draft.contact } : {}),
      secret: draft.secret,
      turn: draft.turn,
      conclusion: draft.conclusion,
      ...(draft.cast !== undefined && draft.cast.length > 0
        ? { cast: draft.cast.map((entry) => ({ ...entry })) }
        : {}),
      ...STARTING_PROGRESS,
      stageAct: context.actCount,
      addedAct: context.actCount,
    };
  });
  const newIds = threads.map((thread) => thread.id);
  const closedIds = context.plan.threads.map((thread) => thread.id);
  const storyChapters = parseStoryChapters(input.storyChapters);
  const plan: WorldPlan = {
    ...context.plan,
    hook,
    opening,
    threads,
    story: context.plan.story + 1,
    storyStartChapter: context.plan.chapter,
    storyChapters,
    mainVacant: false,
    chapterStartAct: context.actCount,
    pendingChapterEnd: null,
    closeHow: null,
    closingDirectionAct: 0,
    finaleIdleActs: 0,
    mainConclusionDue: false,
    lastReplanAttemptStoryPoint: null,
    planOutputExhaustedAct: null,
  };
  const parts: string[] = [];
  if (notes.length > 0) parts.push(notes.slice(0, 8).join(", "));
  if (droppedCount > 0) parts.push(`${droppedCount} optional item${droppedCount === 1 ? "" : "s"} dropped`);
  return {
    ok: true,
    application: {
      plan,
      nextThreadCounter,
      closedIds,
      newIds,
      pressure,
      pressureMissing,
      dropped,
      salvageSummary: parts.length > 0 ? `Story Plan salvage: ${parts.join("; ")}.` : null,
      notices,
    },
  };
}

// Promotion fallback: the most recently pushed side thread, with plan order as
// the tie breaker. Returns null when no side thread is live.
export function selectPromotionThread(plan: WorldPlan): PlanThread | null {
  if (plan.threads.length === 0) return null;
  let best = plan.threads[0] as PlanThread;
  let bestIndex = 0;
  plan.threads.forEach((thread, index) => {
    if (index === 0) return;
    if (thread.lastPushAct > best.lastPushAct) {
      best = thread;
      bestIndex = index;
    }
  });
  return bestIndex >= 0 ? best : null;
}

export function promoteSideToMain(
  plan: WorldPlan,
  threadId: string,
  actCount: number,
): { plan: WorldPlan; promoted: boolean } {
  const index = plan.threads.findIndex((thread) => thread.id === threadId);
  if (index === -1) return { plan, promoted: false };
  const chosen = plan.threads[index] as PlanThread;
  const rest = plan.threads.filter((thread) => thread.id !== threadId);
  const promotedMain: PlanThread = {
    ...chosen,
    stage: "open",
    stageAct: actCount,
    conclusionDeliveredAct: 0,
    pushes: 0,
  };
  return {
    plan: {
      ...plan,
      threads: [promotedMain, ...rest],
      mainVacant: false,
      chapterStartAct: actCount,
      pendingChapterEnd: null,
      closeHow: null,
      closingDirectionAct: 0,
      finaleIdleActs: 0,
      mainConclusionDue: false,
      lastReplanAttemptStoryPoint: null,
    },
    promoted: true,
  };
}

// Acts after the opening before side threads unlock to the Narrator.
export const NARRATOR_SIDE_THREAD_UNLOCK_ACTS = 5;

// Acts without progress, push, creation, or a new chapter before an idle side
// thread leaves the Narrator STORY PLAN. It stays in the plan unchanged.
export const NARRATOR_SIDE_IDLE_ACTS = 8;

// The Narrator STORY PLAN shows the main thread, threads already inPlay, and
// the pushed thread. A side thread is unlocked after five acts with the main
// thread in play. A cold main resets its pushes to zero, so pushes alone never
// unlock sides. While the main is vacant no thread counts as main. A side
// thread idle for eight acts is hidden unless it is the pushed thread. Pure and
// deterministic.
export function narratorVisiblePlanThreads(
  plan: WorldPlan | null | undefined,
  pushThreadId: string | null | undefined,
): PlanThread[] {
  if (!plan || plan.threads.length === 0) return [];
  const main = plan.mainVacant ? null : (plan.threads[0] ?? null);
  const sideUnlocked = main !== null && main.inPlay && plan.actCount >= NARRATOR_SIDE_THREAD_UNLOCK_ACTS;
  const visible: PlanThread[] = [];
  plan.threads.forEach((thread, index) => {
    const isMain = index === 0 && main !== null;
    if (!(isMain || thread.inPlay || thread.id === pushThreadId || sideUnlocked)) return;
    if (!isMain && thread.id !== pushThreadId) {
      const lastTouch = Math.max(
        thread.addedAct,
        thread.lastProgressAct,
        thread.lastPushAct,
        plan.chapterStartAct,
      );
      if (plan.actCount - lastTouch >= NARRATOR_SIDE_IDLE_ACTS) return;
    }
    visible.push(thread);
  });
  return visible;
}

// Facts use a required kind; Records defaults missing kinds to scene.
export function normalizeFactKindToken(value: unknown): FactKind {
  return typeof value === "string" && (FACT_KINDS as readonly string[]).includes(value)
    ? (value as FactKind)
    : "scene";
}

// Helper used by thread effect transitions for quest status openness.
export function isOpenQuestStatus(status: QuestStatus): boolean {
  return status === "offered" || status === "active";
}

export function isTerminalQuestStatus(status: QuestStatus): boolean {
  return status === "resolved" || status === "failed" || status === "abandoned";
}

// Return a copy of the parent plan with no live threads for defensive helpers.
export function emptyPlanWithHook(plan: WorldPlan): WorldPlan {
  return { ...emptyWorldPlan(), hook: plan.hook, opening: plan.opening };
}
