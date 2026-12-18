import type { ValidationIssue } from "./issues.ts";
import { issue, isPlainObject } from "./issues.ts";
import { FACT_KINDS, PROBE_LIMITS, THREAD_ID_PATTERN, type FactKind, type QuestStatus } from "./limits.ts";
import { RULES, type RulesTable } from "./rules.ts";
import { codePointLength } from "./canonical.ts";
import { trimAndTruncateModelText } from "./text.ts";
import {
  emptyWorldPlan,
  type PlanThread,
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
  threads: PlanThreadDraft[];
  pressures: PressureDraft[];
}

export type PlanSalvageResult =
  | {
      ok: true;
      draft: PlanDraft;
      salvageSummary: string | null;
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

function parsePlanThread(
  raw: unknown,
  limits: {
    title: number;
    objective: number;
    lead: number;
    contact: number;
    secret: number;
  },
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
  if (title === null || objective === null || lead === null || secret === null) return null;
  let contact: string | undefined;
  if (raw.contact !== undefined && raw.contact !== null) {
    if (typeof raw.contact !== "string") return null;
    const text = trimAndTruncateModelText(raw.contact, limits.contact);
    if (text.length > 0) contact = text;
  }
  return {
    title,
    objective,
    lead,
    ...(contact !== undefined ? { contact } : {}),
    secret,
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
export function parsePlanResponse(input: unknown, _options: { pitch: string }): PlanSalvageResult {
  if (!isPlainObject(input)) {
    return { ok: false, errors: [issue("", "plan.type", "The plan must be a JSON object.")] };
  }
  const errors: ValidationIssue[] = [];
  const notes: string[] = [];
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
  const main = parsePlanThread(mainRaw, PLAN_TEXT_LIMITS);
  if (main === null) {
    errors.push(
      issue("threads[0]", "plan.main_invalid", "The first raw thread is the main thread and must be valid."),
    );
    return { ok: false, errors };
  }
  const threads: PlanThreadDraft[] = [main];
  const sideCandidates: PlanThreadDraft[] = [];
  for (let index = 1; index < input.threads.length; index += 1) {
    const parsed = parsePlanThread(input.threads[index], PLAN_TEXT_LIMITS);
    if (parsed === null) {
      droppedCount += 1;
      continue;
    }
    sideCandidates.push(parsed);
  }
  if (sideCandidates.length > 2) {
    notes.push(`${sideCandidates.length - 2} extra thread${sideCandidates.length - 2 === 1 ? "" : "s"}`);
  }
  threads.push(...sideCandidates.slice(0, 2));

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
  const draft: PlanDraft = { hook, opening, threads, pressures };
  return { ok: true, draft, salvageSummary: buildSalvageSummary(notes, droppedCount) };
}

const STARTING_PROGRESS = Object.freeze({
  lastProgressStoryPoint: 0,
  lastProgressAct: 0,
  pushes: 0 as const,
  inPlay: false,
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
  };
}

export type ReplanTrigger = "no_thread" | "cold";

export type ReplanEligibility =
  { eligible: true; trigger: ReplanTrigger } | { eligible: false; trigger: null };

// Replan eligibility is derived only from the live plan at a fresh act.
export function deriveReplanEligibility(plan: WorldPlan): ReplanEligibility {
  if (plan.threads.length === 0) return { eligible: true, trigger: "no_thread" };
  if (plan.threads.some((thread) => thread.pushes >= 2)) return { eligible: true, trigger: "cold" };
  return { eligible: false, trigger: null };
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
  changed: boolean;
}

function sameOptional(left: string | undefined, right: string | undefined): boolean {
  return left === right;
}

// Replan returns only the desired ordered live set. Existing IDs keep or
// revise threads, omitted optional text preserves old values, and new threads
// get the next monotonic IDs. A cold-triggered Replan cannot close protected
// threads.
export function parseReplanResponse(
  input: unknown,
  context: {
    plan: WorldPlan;
    quests: readonly Pick<WorldQuest, "status" | "threadId">[];
    counters: WorldCounters;
    trigger: ReplanTrigger;
    rules?: RulesTable;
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
  const existingById = new Map(context.plan.threads.map((thread) => [thread.id, thread]));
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
    const title = readRequired("title", PROBE_LIMITS.threadTitleMax);
    const objective = readRequired("objective", PROBE_LIMITS.objectiveMax);
    const lead = readRequired("lead", PROBE_LIMITS.threadLeadMax);
    if (title === null || objective === null || lead === null) {
      errors.push(issue(path, "replan.thread.fields", "A Replan thread needs title, objective, and lead."));
      continue;
    }
    let existingId: string | undefined;
    if (raw.id !== undefined && raw.id !== null) {
      if (typeof raw.id !== "string" || !THREAD_ID_PATTERN.test(raw.id)) {
        errors.push(issue(`${path}.id`, "replan.thread.id", "Replan thread id is not valid."));
        continue;
      }
      if (!existingById.has(raw.id)) {
        errors.push(
          issue(`${path}.id`, "replan.thread.unknown", "Replan thread id is not in the live plan."),
        );
        continue;
      }
      if (seenIds.has(raw.id)) {
        errors.push(issue(`${path}.id`, "replan.thread.duplicate", "Replan thread id is repeated."));
        continue;
      }
      seenIds.add(raw.id);
      existingId = raw.id;
    }
    let contact: string | null | undefined;
    if (raw.contact !== undefined && raw.contact !== null) {
      if (typeof raw.contact !== "string") {
        errors.push(issue(`${path}.contact`, "replan.thread.contact", "Contact must be a string."));
        continue;
      }
      const text = trimAndTruncateModelText(raw.contact, PROBE_LIMITS.threadContactMax);
      if (text.length > 0) contact = text;
    }
    let secret: string | null | undefined;
    if (raw.secret !== undefined && raw.secret !== null) {
      if (typeof raw.secret !== "string") {
        errors.push(issue(`${path}.secret`, "replan.thread.secret", "Secret must be a string."));
        continue;
      }
      const text = trimAndTruncateModelText(raw.secret, PROBE_LIMITS.threadSecretMax);
      if (text.length > 0) secret = text;
    }
    if (existingId !== undefined) {
      const old = existingById.get(existingId) as PlanThread;
      const changed =
        old.title !== title ||
        old.objective !== objective ||
        old.lead !== lead ||
        (contact !== null && contact !== undefined && !sameOptional(old.contact, contact)) ||
        (secret !== null && secret !== undefined && old.secret !== secret);
      parsed.push({ existingId, title, objective, lead, contact, secret, changed });
    } else {
      if (secret === undefined || secret === null) {
        errors.push(issue(`${path}.secret`, "replan.thread.secret_required", "A new thread needs a secret."));
        continue;
      }
      parsed.push({ title, objective, lead, contact, secret, changed: true });
    }
  }
  if (errors.length > 0) return { ok: false, errors };
  if (context.trigger === "cold") {
    const protectedIds = protectedThreadIdsForColdReplan(context.plan, context.quests);
    for (const protectedId of protectedIds) {
      if (!seenIds.has(protectedId)) {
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
      threads.push({
        id: old.id,
        title: entry.title,
        objective: entry.objective,
        lead: entry.lead,
        ...(contact !== undefined ? { contact } : {}),
        secret,
        lastProgressStoryPoint: old.lastProgressStoryPoint,
        lastProgressAct: old.lastProgressAct,
        pushes: 0,
        inPlay: old.inPlay,
      });
      if (entry.changed) revisedIds.push(old.id);
      else keptIds.push(old.id);
    } else {
      nextThreadCounter += 1;
      const id = `thread:${nextThreadCounter}`;
      newIds.push(id);
      threads.push({
        id,
        title: entry.title,
        objective: entry.objective,
        lead: entry.lead,
        ...(entry.contact !== undefined && entry.contact !== null ? { contact: entry.contact } : {}),
        secret: entry.secret as string,
        ...STARTING_PROGRESS,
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
      },
      nextThreadCounter,
      keptIds,
      revisedIds,
      newIds,
      closedIds,
    },
  };
}

// Push selection needs parent.idleActs of at least two; a cold thread
// (pushes >= 2) is not eligible. Highest lastProgressStoryPoint wins with plan
// order as the tie breaker. With no progress anywhere, the first non-cold
// thread is chosen.
export function selectPushThread(plan: WorldPlan, rules: RulesTable = RULES): PlanThread | null {
  if (plan.threads.length === 0) return null;
  const nonCold = plan.threads.filter((thread) => thread.pushes < rules.direction.pushesBeforeCold);
  if (nonCold.length === 0) return null;
  let best = nonCold[0] as PlanThread;
  for (const thread of nonCold.slice(1)) {
    if (thread.lastProgressStoryPoint > best.lastProgressStoryPoint) best = thread;
  }
  return best;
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

// Acts after the opening before side threads unlock to the Narrator.
export const NARRATOR_SIDE_THREAD_UNLOCK_ACTS = 5;

// The Narrator STORY PLAN shows the main thread, threads already inPlay, and
// the pushed thread. A side thread is unlocked after five acts with the main
// thread in play, or when the main thread is cold. Pure and deterministic.
export function narratorVisiblePlanThreads(
  plan: WorldPlan | null | undefined,
  pushThreadId: string | null | undefined,
  rules: RulesTable = RULES,
): PlanThread[] {
  if (!plan || plan.threads.length === 0) return [];
  const main = plan.threads[0] as PlanThread;
  const sideUnlocked =
    (main.inPlay && plan.actCount >= NARRATOR_SIDE_THREAD_UNLOCK_ACTS) ||
    main.pushes >= rules.direction.pushesBeforeCold;
  const visible: PlanThread[] = [];
  plan.threads.forEach((thread, index) => {
    if (index === 0 || thread.inPlay || thread.id === pushThreadId || sideUnlocked) {
      visible.push(thread);
    }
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
