import { RULES, type RulesTable } from "./rules.ts";
import type { ValidatedPressureCreate } from "./response.ts";
import {
  selectDueRecord,
  type PlanThread,
  type WorldFact,
  type WorldPlan,
  type WorldPressure,
  type WorldQuest,
  type WorldTime,
} from "./world.ts";
import { selectPushThread } from "./plan.ts";

// Pure story-arc direction selection and chapter helpers. No I/O and no Node
// imports.

export const TURN_DIRECTION_KINDS = [
  "pressure_trigger",
  "aftermath",
  "closing",
  "world_resolves",
  "new_story",
  "due",
  "main_beat",
  "push",
] as const;
export type TurnDirectionKind = (typeof TURN_DIRECTION_KINDS)[number];

export type TurnDirection =
  | { kind: "pressure_trigger"; pressureId: string }
  | { kind: "aftermath" }
  | { kind: "closing"; threadId: string }
  | { kind: "world_resolves"; threadId: string }
  | { kind: "new_story" }
  | { kind: "due"; recordKind: "fact" | "quest"; recordId: string }
  | { kind: "main_beat"; threadId: string; beat: "turn" | "conclusion" }
  | { kind: "push"; threadId: string };

export type DirectionTurnKind = "opening" | "act" | "roll" | "back_off" | "correction";

export function mainThreadOf(plan: WorldPlan): PlanThread | null {
  if (plan.mainVacant) return null;
  return plan.threads[0] ?? null;
}

export function cloneWorldPlan(plan: WorldPlan): WorldPlan {
  return {
    ...plan,
    threads: plan.threads.map((thread) => ({
      ...thread,
      ...(thread.cast !== undefined ? { cast: thread.cast.map((entry) => ({ ...entry })) } : {}),
    })),
  };
}

export function mainBeatDue(
  plan: WorldPlan,
  actCount: number,
  rules: RulesTable = RULES,
): "turn" | "conclusion" | null {
  const main = mainThreadOf(plan);
  if (!main) return null;
  if (main.stage === "open" && actCount - main.stageAct >= rules.direction.mainTurnBeatActs) return "turn";
  if (
    main.stage === "turned" &&
    (plan.mainConclusionDue || actCount - main.stageAct >= rules.direction.mainConclusionBeatActs)
  ) {
    return "conclusion";
  }
  return null;
}

// Acts past the due point before the backstop fires the due main beat on the
// next eligible fresh act even when push-path gates are closed.
export const MAIN_BEAT_BACKSTOP_ACTS = 8;

// Backstop due check: fires only for the time-driven due point. The open-stage
// turn beat is due at stageAct + mainTurnBeatActs; the turned-stage conclusion
// approach is due at stageAct + mainConclusionBeatActs. mainConclusionDue has
// no stored due-time marker, so the conservative clock is the same time-driven
// due point (stageAct + mainConclusionBeatActs): when the flag was set earlier,
// the backstop fires later than a flag-relative clock would, never earlier.
export function mainBeatBackstopDue(
  plan: WorldPlan,
  actCount: number,
  rules: RulesTable = RULES,
): "turn" | "conclusion" | null {
  const main = mainThreadOf(plan);
  if (!main) return null;
  if (
    main.stage === "open" &&
    actCount - main.stageAct >= rules.direction.mainTurnBeatActs + MAIN_BEAT_BACKSTOP_ACTS
  ) {
    return "turn";
  }
  if (
    main.stage === "turned" &&
    actCount - main.stageAct >= rules.direction.mainConclusionBeatActs + MAIN_BEAT_BACKSTOP_ACTS
  ) {
    return "conclusion";
  }
  return null;
}

export function closingDirectionDue(
  plan: WorldPlan,
  actCount: number,
  rules: RulesTable = RULES,
  arrivalHold = false,
): PlanThread | null {
  const main = mainThreadOf(plan);
  if (!main) return null;
  if (main.stage !== "finale" || main.conclusionDeliveredAct <= 0) return null;
  if (plan.closingDirectionAct !== 0) return null;
  const sinceApproach = actCount - main.conclusionDeliveredAct;
  if (sinceApproach < rules.direction.closingDirectionActs) return null;
  // A win holds the arrival only up to arrivalHoldUntilActs after the approach.
  // Thread progress alone does not set arrivalHold, and N+4 is never held.
  if (arrivalHold && sinceApproach <= rules.direction.arrivalHoldUntilActs) return null;
  return main;
}

// After the arrival, world_resolves is due on an eligible fresh act once four
// idle fresh acts complete or actCount reaches closingDirectionAct + finaleLimitActs.
export function worldResolvesDue(
  plan: WorldPlan,
  actCount: number = plan.actCount,
  rules: RulesTable = RULES,
): PlanThread | null {
  const main = mainThreadOf(plan);
  if (!main) return null;
  if (main.stage !== "finale" || main.conclusionDeliveredAct <= 0) return null;
  if (plan.closingDirectionAct === 0) return null;
  if (plan.finaleIdleActs < 4 && actCount - plan.closingDirectionAct < rules.direction.finaleLimitActs) {
    return null;
  }
  return main;
}

export interface DirectionSelectionInput {
  kind: DirectionTurnKind;
  plan: WorldPlan;
  pressures: readonly WorldPressure[];
  // Current act count: parent plan.actCount plus one for a fresh act.
  actCount: number;
  parentIdleActs: number;
  hasCheckOffer: boolean;
  moveDelivered: boolean;
  ancestorMoveDelivered: boolean;
  pendingMoveOffer: boolean;
  // True on an act that applied a successful Story Plan copy.
  storyPlanApplied?: boolean;
  // Parent snapshot time and open records for due items.
  time?: WorldTime | null;
  facts?: readonly WorldFact[];
  quests?: readonly WorldQuest[];
  holdAfterWin?: boolean;
  // Non-durable narrow win hold for the arrival: success-band roll or resolved
  // quest on the parent story Turn (never thread progress or main close).
  arrivalHold?: boolean;
  rules?: RulesTable;
}

// One DIRECTION per eligible turn, in priority order: pressure trigger,
// aftermath, closing, world resolves, new story, due, main beat, push. A
// pressure trigger may ride a Roll; other directions need an eligible fresh act
// with no check offer. A deferred direction changes no state. Evaluated after
// Decision.
export function selectTurnDirection(input: DirectionSelectionInput): TurnDirection | null {
  const rules = input.rules ?? RULES;
  const eligibleFreshAct = input.kind === "act" && !input.hasCheckOffer && !input.moveDelivered;
  if (eligibleFreshAct || (input.kind === "roll" && !input.moveDelivered)) {
    const triggered = input.pressures.find(
      (pressure) => pressure.status === "triggered" && !pressure.triggerShown,
    );
    if (triggered) return { kind: "pressure_trigger", pressureId: triggered.id };
  }
  if (eligibleFreshAct) {
    if (input.plan.pendingChapterEnd !== null) return { kind: "aftermath" };
    const closing = closingDirectionDue(input.plan, input.actCount, rules, input.arrivalHold === true);
    if (closing) return { kind: "closing", threadId: closing.id };
    const worldResolves = worldResolvesDue(input.plan, input.actCount, rules);
    if (worldResolves) return { kind: "world_resolves", threadId: worldResolves.id };
    if (input.storyPlanApplied === true) return { kind: "new_story" };
    if (input.time !== undefined && input.time !== null && input.facts && input.quests) {
      const due = selectDueRecord({ facts: input.facts, quests: input.quests }, input.time);
      if (due) return { kind: "due", recordKind: due.recordKind, recordId: due.recordId };
    }
    // Backstop: a due main beat at least MAIN_BEAT_BACKSTOP_ACTS past its
    // time-driven due point fires on the next eligible fresh act even when
    // holdAfterWin, idle-count, ancestor-move, pending-move, or other
    // push-path gates are closed. Higher-priority directions above still win.
    // The backstop applies only to the due main beat, never to ordinary pushes.
    const backstopBeat = mainBeatBackstopDue(input.plan, input.actCount, rules);
    if (backstopBeat !== null) {
      const main = mainThreadOf(input.plan);
      if (main) return { kind: "main_beat", threadId: main.id, beat: backstopBeat };
    }
  }
  const pushWouldHappen =
    eligibleFreshAct &&
    input.holdAfterWin !== true &&
    !input.ancestorMoveDelivered &&
    !input.pendingMoveOffer &&
    input.parentIdleActs >= rules.direction.idleActsBeforePush - 1;
  if (pushWouldHappen) {
    const beat = mainBeatDue(input.plan, input.actCount, rules);
    const main = mainThreadOf(input.plan);
    if (beat !== null && main) {
      return { kind: "main_beat", threadId: main.id, beat };
    }
    const pushed = selectPushThread(input.plan, rules);
    if (pushed) return { kind: "push", threadId: pushed.id };
  }
  return null;
}

export function directionThreadId(direction: TurnDirection | null): string | null {
  if (direction === null) return null;
  if (
    direction.kind === "push" ||
    direction.kind === "main_beat" ||
    direction.kind === "closing" ||
    direction.kind === "world_resolves"
  ) {
    return direction.threadId;
  }
  return null;
}

// Chapter Replan copy stored on the Turn for regeneration. The plan is the
// effective plan before Records effects apply. A Story Plan uses the same slot
// with mode "story"; its failed attempt stores mode "failed" with a story plan
// call trigger and keeps the ended-story plan.
export type ChapterReplanCopyMode = "replan" | "promote" | "failed" | "story";

export interface DroppedThreadOutcome {
  id: string;
  outcome: string | null;
}

export interface ChapterReplanCopy {
  mode: ChapterReplanCopyMode;
  plan: WorldPlan;
  nextThreadCounter: number;
  closedIds: string[];
  pressureCreate: ValidatedPressureCreate | null;
  pressureNotice: "missing" | "limit" | null;
  dropped: DroppedThreadOutcome[];
}

export interface ChapterCard {
  chapter: number;
  story: number;
  storyChapter: number;
  storyEnd: boolean;
  recaps: string[];
  choice: string | null;
}

export interface ChapterCardEntry {
  key: string;
  recap: string | null | undefined;
}

// At most four public recap lines from the chapter's first, turn, conclusion,
// and closing acts, in that order, with missing or repeated entries skipped.
export function buildChapterCardRecaps(entries: readonly ChapterCardEntry[]): string[] {
  const seenKeys = new Set<string>();
  const recaps: string[] = [];
  for (const entry of entries) {
    if (seenKeys.has(entry.key)) continue;
    seenKeys.add(entry.key);
    const text = typeof entry.recap === "string" ? entry.recap.trim() : "";
    if (text.length === 0) continue;
    recaps.push(text);
    if (recaps.length >= 4) break;
  }
  return recaps;
}

export function chapterCardTitle(story: number, storyChapter: number): string {
  return `Story ${story} · Chapter ${storyChapter}`;
}

// Narrator direction for the first act of a new story. The opening of the new
// plan fills the gap after the colon.
export const NEW_STORY_DIRECTION_PREFIX =
  "DIRECTION (new story): A new story begins. Answer the player's action first, where it leads. Then show the first sign of the new main thread from there, at a distance or passing by: ";
export const NEW_STORY_DIRECTION_SUFFIX =
  ". Do not show its people or objects up close yet, and do not decide the player character's actions.";

export function newStoryDirectionText(opening: string): string {
  return `${NEW_STORY_DIRECTION_PREFIX}${opening}${NEW_STORY_DIRECTION_SUFFIX}`;
}

export const CHAPTER_CARD_STORY_END_LABEL = "Story complete";
export const CHAPTER_CARD_STORY_CONTINUE_TEXT = "The world goes on. Your next action starts a new story.";
