import type { Notice } from "../core/notices.ts";
import type { SpeakerFailureCode } from "../core/annotations.ts";
import { NOTICE_CODES, PUBLIC_TURN_NOTICE_CODES } from "../core/codes.ts";
import { chapterCardTitle, type ChapterReplanCopy, type TurnDirection } from "../core/arcs.ts";
import type { ActActionKind, FactKind } from "../core/limits.ts";
import { PRESSURE_ID_PATTERN } from "../core/limits.ts";
import type { CorrectionRecordKind } from "../core/correction.ts";
import {
  correctionEditDisplayValues,
  correctionRecordLabel,
  type CorrectionDisplayValue,
} from "../core/correction.ts";
import {
  checkTierForRulesVersion,
  publicCheckView,
  type CheckOffer,
  type CheckTier,
  type PublicCheckView,
} from "../core/check.ts";
import type { MoveAckOutcome, TurnSuggestion } from "../core/limits.ts";
import type { TurnMove, TurnMoveOutcome } from "../core/moves.ts";
import type { ValidatedChanges } from "../core/response.ts";
import type {
  TurnBackOff,
  TurnCheckDecisionInfo,
  TurnDocument,
  TurnKind,
  TurnModelInfo,
  TurnModelUsage,
  TurnPlanCallInfo,
  TurnPush,
  TurnRawOutput,
  TurnRecordsInfo,
  TurnRoll,
  TurnTiming,
} from "../core/turn.ts";
import type {
  WorldCarriedEvent,
  WorldCauseLogEntry,
  WorldFact,
  WorldNpc,
  WorldPlan,
  WorldPressure,
  WorldQuest,
  WorldScene,
  WorldSnapshot,
  WorldTime,
} from "../core/world.ts";
import { isSceneScopedFact, storyChapterOf, storyEnded } from "../core/world.ts";
import { readerHereNow, type ReaderHereNowView, type ReaderPageTurnInput } from "../core/reader.ts";

export interface TurnModelView {
  modelName: string;
  providerImplementation: string;
  usage: TurnModelUsage;
  latencyMs: number;
  finishReason: string | null;
  repairAttempted: boolean;
  repairSucceeded: boolean;
  promptCharacters: number;
  promptTokenBudget: number | null;
  promptCuts: string[];
  rawOutputs: TurnRawOutput[];
}

// Public snapshot DTO. Plans, keys, counters, pressures, world moves, and the
// cause log stay out of normal client responses. Every field is selected from
// an explicit allow-list.
export interface PublicNpcView {
  id: string;
  name: string;
  knownToPlayer: boolean;
  role?: string;
  summary?: string;
  appearance?: string;
  speech?: string;
  status: string;
}

export interface PublicQuestView {
  id: string;
  title: string;
  kind: WorldQuest["kind"];
  status: WorldQuest["status"];
  objective: string;
  stakes?: string;
  giverId?: string;
  involvedIds: string[];
  due: WorldTime | null;
  dueShownStoryPoint: number | null;
}

export interface PublicFactView {
  id: string;
  text: string;
  kind: FactKind;
  aboutId?: string;
  status: WorldFact["status"];
  due: WorldTime | null;
  dueShownStoryPoint: number | null;
}

export interface PublicSceneView {
  location: string;
  presentIds: string[];
  time: WorldTime;
}

export interface PublicStoryView {
  number: number;
  chapter: number;
  chapters: number;
  ended: boolean;
}

export interface PublicWorldSnapshot {
  schemaVersion: number;
  rulesVersion: number;
  storyPoint: number;
  npcs: PublicNpcView[];
  quests: PublicQuestView[];
  facts: PublicFactView[];
  scene: PublicSceneView;
  story: PublicStoryView;
  pendingCheck: PublicCheckView | null;
  // True while the latest no-usable-text Plan failure notice stays active.
  // Exposes no plan text or act count.
  planOutputExhausted: boolean;
}

export interface PublicNoticeView {
  code: string;
  message: string;
}

export interface TurnActionView {
  kind: ActActionKind;
  text: string;
}

export interface TurnCorrectionEditView {
  kind: CorrectionRecordKind;
  id?: string;
  fields: string[];
  recordLabel: string;
  values: CorrectionDisplayValue[];
}

export interface TurnCorrectionView {
  edits: TurnCorrectionEditView[];
  summary?: string;
}

// Normal Turn view. Hidden plan, thread operations, plan call, push, notices,
// and model metrics are absent. GM routes add those blocks separately.
export interface TurnView {
  id: string;
  campaignId: string;
  parentId: string | null;
  kind: TurnKind;
  requestId: string;
  requestHash: string;
  storyPoint: number;
  rulesVersion: number;
  createdAt: string;
  action: TurnActionView | null;
  checkAction: string | null;
  correction: TurnCorrectionView | null;
  check: PublicCheckView | null;
  roll: TurnRoll | null;
  backOff: TurnBackOff | null;
  prose: string;
  recap: string;
  suggestions: TurnSuggestion[];
  notices: PublicNoticeView[];
  chapterEnd: number | null;
  chapterCard: {
    chapter: number;
    story: number;
    storyChapter: number;
    storyEnd: boolean;
    title: string;
    recaps: string[];
    choice: string | null;
  } | null;
  stateAfter: PublicWorldSnapshot;
}

export interface TurnPlansNpc {
  id: string;
  want?: string;
  nextAction?: string;
  knows?: string[];
}

export interface TurnPlansPressure {
  id: string;
  name: string;
  goal: string;
  sign: string;
  consequence: string;
  moves: string[];
  status: WorldPressure["status"];
  clock: { segments: number; filled: number };
  cadence: number;
  lastMoveStoryPoint: number;
  nudgedStoryPoint: number | null;
  triggerShown: boolean;
}

export interface TurnPlansPendingCheck {
  id: string;
  tier: CheckTier | null;
  count: number;
  sides: number;
  thresholds: { successAt: number };
  backOff: CheckOffer["backOff"];
  onBackOff: string | null;
  pressureId: string | null;
}

export interface TurnPlansMove {
  id: string;
  pressureId: string;
  text: string;
  delivery: 1 | 2;
  outcome: TurnMoveOutcome;
  ack?: MoveAckOutcome;
}

export interface TurnPlansQuest {
  id: string;
  pressureId: string | null;
  threadId: string | null;
}

export interface TurnPlansFact {
  id: string;
  text: string;
  kind: FactKind;
  aboutId?: string;
  status: WorldFact["status"];
  due: WorldTime | null;
  dueShownStoryPoint: number | null;
}

// Separate Story plan payload for the default-collapsed spoiler section.
export interface TurnPlansPlan {
  hook: string;
  opening: string;
  threads: WorldPlan["threads"];
  idleActs: WorldPlan["idleActs"];
  actCount: number;
  lastReplanAttemptStoryPoint: number | null;
  planOutputExhaustedAct: number | null;
  chapter: number;
  chapterStartAct: number;
  story: number;
  storyStartChapter: number;
  storyChapters: number;
  mainVacant: boolean;
  pendingChapterEnd: string | null;
  closeHow: string | null;
  closingDirectionAct: number;
  finaleIdleActs: 0 | 1 | 2 | 3 | 4;
  mainConclusionDue: boolean;
}

export interface TurnPlansView {
  npcs: TurnPlansNpc[];
  pressures: TurnPlansPressure[];
  quests: TurnPlansQuest[];
  facts: TurnPlansFact[];
  plan: TurnPlansPlan;
  pendingMove: {
    id: string;
    pressureId: string;
    text: string;
    selectedStoryPoint: number;
    deliveries: 0 | 1;
  } | null;
  move: TurnPlansMove | null;
  causeLog: WorldCauseLogEntry[];
  carriedEvents: WorldCarriedEvent[];
  pendingCheck: TurnPlansPendingCheck | null;
}

export interface TurnGmNoticeView {
  code: string;
  path: string;
  message: string;
}

export interface TurnGmPlanCallView {
  status: TurnPlanCallInfo["status"];
  trigger: TurnPlanCallInfo["trigger"];
  model: TurnModelInfo | null;
  failureCode: string | null;
}

export interface TurnGmView {
  model: TurnModelView | null;
  move: TurnPlansMove | null;
  timing: TurnTiming;
  checkDecision: TurnCheckDecisionInfo | null;
  records: TurnRecordsInfo | null;
  planCall: TurnGmPlanCallView | null;
  push: TurnPush | null;
  direction: TurnDirection | null;
  chapterEnd: number | null;
  chapterReplanCopy: ChapterReplanCopy | null;
  operations: ValidatedChanges;
  plan: TurnPlansPlan;
  notices: TurnGmNoticeView[];
}

function rawOutputsCopy(rawOutputs: readonly TurnRawOutput[]): TurnRawOutput[] {
  return rawOutputs.map((entry) => ({
    attempt: entry.attempt,
    text: entry.text,
    truncated: entry.truncated,
  }));
}

function modelView(info: TurnModelInfo): TurnModelView {
  return {
    modelName: info.modelName,
    providerImplementation: info.providerImplementation,
    usage: { ...info.usage },
    latencyMs: info.latencyMs,
    finishReason: info.finishReason,
    repairAttempted: info.repairAttempted,
    repairSucceeded: info.repairSucceeded,
    promptCharacters: info.promptCharacters,
    promptTokenBudget: info.promptTokenBudget,
    promptCuts: [...info.promptCuts],
    rawOutputs: rawOutputsCopy(info.rawOutputs),
  };
}

function modelInfoCopy(info: TurnModelInfo): TurnModelInfo {
  return {
    ...info,
    usage: { ...info.usage },
    rawOutputs: rawOutputsCopy(info.rawOutputs),
  };
}

function planCopy(plan: WorldPlan): TurnPlansPlan {
  return {
    hook: plan.hook,
    opening: plan.opening,
    threads: plan.threads.map((thread) => ({ ...thread })),
    idleActs: plan.idleActs,
    actCount: plan.actCount,
    lastReplanAttemptStoryPoint: plan.lastReplanAttemptStoryPoint,
    planOutputExhaustedAct: plan.planOutputExhaustedAct,
    chapter: plan.chapter,
    chapterStartAct: plan.chapterStartAct,
    story: plan.story,
    storyStartChapter: plan.storyStartChapter,
    storyChapters: plan.storyChapters,
    mainVacant: plan.mainVacant,
    pendingChapterEnd: plan.pendingChapterEnd,
    closeHow: plan.closeHow,
    closingDirectionAct: plan.closingDirectionAct,
    finaleIdleActs: plan.finaleIdleActs,
    mainConclusionDue: plan.mainConclusionDue,
  };
}

function operationsCopy(operations: ValidatedChanges): ValidatedChanges {
  return {
    npcs: operations.npcs.map((entry) => ({
      ...entry,
      ...(entry.op === "update" ? { changes: { ...entry.changes } } : {}),
    })),
    quests: operations.quests.map((entry) => ({
      ...entry,
      ...(entry.op === "create" && entry.involved !== undefined ? { involved: [...entry.involved] } : {}),
      ...(entry.op === "update" ? { changes: { ...entry.changes } } : {}),
    })),
    facts: operations.facts.map((entry) => ({ ...entry })),
    pressures: operations.pressures.map((entry) => ({
      ...entry,
      ...(entry.op === "create"
        ? {
            clock: { ...entry.clock },
            moves: [...entry.moves] as [string, string, string, string],
          }
        : { changes: { ...entry.changes } }),
    })),
    threads: {
      advanced: [...operations.threads.advanced],
      closed: [...operations.threads.closed],
    },
    ...(operations.scene !== undefined
      ? {
          scene: {
            ...operations.scene,
            ...(operations.scene.present !== undefined ? { present: [...operations.scene.present] } : {}),
          },
        }
      : {}),
  };
}

function plansMoveView(move: TurnMove): TurnPlansMove {
  return {
    id: move.id,
    pressureId: move.pressureId,
    text: move.text,
    delivery: move.delivery,
    outcome: move.outcome,
    ...(move.ack !== undefined ? { ack: move.ack } : {}),
  };
}

// Explicit GM notes projection. Only the dedicated plans route and a Turn
// request with gm=1 use these views. Neither includes the pending check result.
export function plansView(turn: TurnDocument): TurnPlansView {
  const snapshot = turn.stateAfter;
  const pending = snapshot.pendingMove;
  const pendingCheck = snapshot.pendingCheck;
  return {
    npcs: snapshot.npcs.map((npc) => ({
      id: npc.id,
      ...(npc.want !== undefined ? { want: npc.want } : {}),
      ...(npc.nextAction !== undefined ? { nextAction: npc.nextAction } : {}),
      ...(npc.knows !== undefined ? { knows: [...npc.knows] } : {}),
    })),
    pressures: snapshot.pressures.map((pressure) => ({
      id: pressure.id,
      name: pressure.name,
      goal: pressure.goal,
      sign: pressure.sign,
      consequence: pressure.consequence,
      moves: [...pressure.moves],
      status: pressure.status,
      clock: { segments: pressure.clock.segments, filled: pressure.clock.filled },
      cadence: pressure.cadence,
      lastMoveStoryPoint: pressure.lastMoveStoryPoint,
      nudgedStoryPoint: pressure.nudgedStoryPoint,
      triggerShown: pressure.triggerShown,
    })),
    quests: snapshot.quests.map((quest) => ({
      id: quest.id,
      pressureId: quest.pressureId ?? null,
      threadId: quest.threadId ?? null,
    })),
    facts: snapshot.facts.map((fact) => ({
      id: fact.id,
      text: fact.text,
      kind: fact.kind,
      ...(fact.aboutId !== undefined ? { aboutId: fact.aboutId } : {}),
      status: fact.status,
      due: fact.due,
      dueShownStoryPoint: fact.dueShownStoryPoint,
    })),
    plan: planCopy(snapshot.plan),
    pendingMove:
      pending === null
        ? null
        : {
            id: pending.id,
            pressureId: pending.pressureId,
            text: pending.text,
            selectedStoryPoint: pending.selectedStoryPoint,
            deliveries: pending.deliveries,
          },
    move: turn.move ? plansMoveView(turn.move) : null,
    causeLog: snapshot.causeLog.slice(-10).map((entry) => ({ ...entry })),
    carriedEvents: snapshot.carriedEvents.map((event) => ({ ...event })),
    pendingCheck:
      pendingCheck === null
        ? null
        : {
            id: pendingCheck.id,
            tier: checkTierForRulesVersion(pendingCheck.rulesVersion, pendingCheck.offer),
            count: pendingCheck.offer.count,
            sides: pendingCheck.offer.sides,
            thresholds: {
              successAt: pendingCheck.offer.successAt,
            },
            backOff: pendingCheck.offer.backOff,
            onBackOff: pendingCheck.offer.onBackOff ?? null,
            pressureId: pendingCheck.offer.pressureId ?? null,
          },
  };
}

export function turnGmView(turn: TurnDocument): TurnGmView {
  return {
    model: turn.model ? modelView(turn.model) : null,
    move: turn.move ? plansMoveView(turn.move) : null,
    timing: {
      requestedAt: turn.timing.requestedAt,
      startedAt: turn.timing.startedAt,
      proseReadyAt: turn.timing.proseReadyAt,
    },
    checkDecision: turn.checkDecision
      ? {
          status: turn.checkDecision.status,
          model: turn.checkDecision.model ? modelInfoCopy(turn.checkDecision.model) : null,
          failureCode: turn.checkDecision.failureCode,
        }
      : null,
    records: turn.records
      ? {
          status: turn.records.status,
          model: turn.records.model ? modelInfoCopy(turn.records.model) : null,
          failureCode: turn.records.failureCode,
        }
      : null,
    planCall: turn.planCall
      ? {
          status: turn.planCall.status,
          trigger: turn.planCall.trigger,
          model: turn.planCall.model ? modelInfoCopy(turn.planCall.model) : null,
          failureCode: turn.planCall.failureCode,
        }
      : null,
    push: turn.push ? { ...turn.push } : null,
    direction: turn.direction ? structuredClone(turn.direction) : null,
    chapterEnd: turn.chapterEnd,
    chapterReplanCopy: turn.chapterReplanCopy ? structuredClone(turn.chapterReplanCopy) : null,
    operations: operationsCopy(turn.operations),
    plan: planCopy(turn.stateAfter.plan),
    notices: turn.notices.map((notice) => ({
      code: notice.code,
      path: notice.path,
      message: notice.message,
    })),
  };
}

function publicNpcView(npc: WorldNpc): PublicNpcView {
  return {
    id: npc.id,
    name: npc.name,
    knownToPlayer: npc.knownToPlayer,
    ...(npc.role !== undefined ? { role: npc.role } : {}),
    ...(npc.summary !== undefined ? { summary: npc.summary } : {}),
    ...(npc.appearance !== undefined ? { appearance: npc.appearance } : {}),
    ...(npc.speech !== undefined ? { speech: npc.speech } : {}),
    status: npc.status,
  };
}

function publicQuestView(quest: WorldQuest): PublicQuestView {
  return {
    id: quest.id,
    title: quest.title,
    kind: quest.kind,
    status: quest.status,
    objective: quest.objective,
    ...(quest.stakes !== undefined ? { stakes: quest.stakes } : {}),
    ...(quest.giverId !== undefined ? { giverId: quest.giverId } : {}),
    involvedIds: [...quest.involvedIds],
    due: quest.due,
    dueShownStoryPoint: quest.dueShownStoryPoint,
  };
}

function publicFactView(fact: WorldFact): PublicFactView {
  return {
    id: fact.id,
    text: fact.text,
    kind: fact.kind,
    ...(fact.aboutId !== undefined && !PRESSURE_ID_PATTERN.test(fact.aboutId)
      ? { aboutId: fact.aboutId }
      : {}),
    status: fact.status,
    due: fact.due,
    dueShownStoryPoint: fact.dueShownStoryPoint,
  };
}

function publicSceneView(scene: WorldScene, time: WorldTime): PublicSceneView {
  return {
    location: scene.location,
    presentIds: [...scene.presentIds],
    time: { day: time.day, part: time.part },
  };
}

const HIDDEN_CORRECTION_FIELDS = new Set(["want", "nextAction", "knows", "pressureId"]);

function publicCorrectionView(turn: TurnDocument): TurnCorrectionView | null {
  if (turn.kind !== "correction" || turn.request.kind !== "correction") return null;
  const edits: TurnCorrectionEditView[] = [];
  for (const edit of turn.request.edits) {
    if (edit.kind === "pressure") continue;
    const fields = Object.keys(edit.changes).filter((field) => !HIDDEN_CORRECTION_FIELDS.has(field));
    if (fields.length === 0) continue;
    const values = correctionEditDisplayValues(edit, turn.stateAfter, HIDDEN_CORRECTION_FIELDS);
    if (values.length === 0) continue;
    edits.push({
      kind: edit.kind,
      ...(edit.kind === "scene" ? {} : { id: edit.id }),
      fields,
      recordLabel: correctionRecordLabel(edit, turn.stateAfter),
      values,
    });
  }
  return edits.length === 0 ? { edits: [], summary: "GM records corrected" } : { edits };
}

// Only these notices stay public. Every Records outcome except records_failed
// is GM-only, and code-origin notices never appear in normal routes.
const PUBLIC_NOTICE_CODES = new Set<string>(PUBLIC_TURN_NOTICE_CODES);

function publicNotices(notices: readonly Notice[]): PublicNoticeView[] {
  const result: PublicNoticeView[] = [];
  for (const notice of notices) {
    if (!PUBLIC_NOTICE_CODES.has(notice.code)) continue;
    result.push({ code: notice.code, message: notice.message });
  }
  return result;
}

// Public Facts hide closed scene-scoped facts. Active facts and closed lasting facts remain.
function isPublicFact(fact: WorldFact, snapshot: Pick<WorldSnapshot, "npcs" | "quests">): boolean {
  if (isSceneScopedFact(fact, snapshot) && fact.status === "closed") return false;
  return true;
}

function publicStoryView(plan: WorldPlan): PublicStoryView {
  const ended = storyEnded(plan);
  const rawChapter = storyChapterOf(plan);
  const chapter = ended ? plan.storyChapters : Math.max(1, Math.min(rawChapter, plan.storyChapters));
  return { number: plan.story, chapter, chapters: plan.storyChapters, ended };
}

function publicSnapshotView(snapshot: WorldSnapshot): PublicWorldSnapshot {
  return {
    schemaVersion: snapshot.schemaVersion,
    rulesVersion: snapshot.rulesVersion,
    storyPoint: snapshot.storyPoint,
    npcs: snapshot.npcs.map(publicNpcView),
    quests: snapshot.quests.map(publicQuestView),
    facts: snapshot.facts.filter((fact) => isPublicFact(fact, snapshot)).map(publicFactView),
    scene: publicSceneView(snapshot.scene, snapshot.time),
    story: publicStoryView(snapshot.plan),
    pendingCheck: snapshot.pendingCheck === null ? null : publicCheckView(snapshot.pendingCheck),
    planOutputExhausted: snapshot.plan.planOutputExhaustedAct !== null,
  };
}

export function publicTurnCheckView(turn: TurnDocument): PublicCheckView | null {
  const offer: CheckOffer | undefined = turn.response.check;
  if (!offer) return null;
  const id = turn.stateAfter.pendingCheck?.id ?? turn.roll?.checkId;
  if (!id) return null;
  return publicCheckView({
    id,
    offer,
    rulesVersion: turn.stateAfter.pendingCheck?.rulesVersion ?? turn.rulesVersion,
  });
}

function publicChapterCardView(turn: TurnDocument): TurnView["chapterCard"] {
  if (turn.chapterCard === null) return null;
  return {
    chapter: turn.chapterCard.chapter,
    story: turn.chapterCard.story,
    storyChapter: turn.chapterCard.storyChapter,
    storyEnd: turn.chapterCard.storyEnd,
    title: chapterCardTitle(turn.chapterCard.story, turn.chapterCard.storyChapter),
    recaps: [...turn.chapterCard.recaps],
    choice: turn.chapterCard.choice,
  };
}

export function turnView(
  turn: TurnDocument,
  offeringAction: string | null = null,
  options: { chapterSavePointSkipped?: boolean } = {},
): TurnView {
  const action: TurnActionView | null =
    turn.kind === "act" && turn.request.kind === "act"
      ? { kind: turn.request.action.kind, text: turn.request.action.text }
      : null;
  const checkAction =
    turn.stateAfter.pendingCheck === null
      ? null
      : (offeringAction ??
        (turn.kind === "act" && turn.request.kind === "act" ? turn.request.action.text : null));
  const correction = publicCorrectionView(turn);
  const check = publicTurnCheckView(turn);
  const roll: TurnRoll | null = turn.roll
    ? {
        checkId: turn.roll.checkId,
        dice: [...turn.roll.dice],
        total: turn.roll.total,
        band: turn.roll.band,
      }
    : null;
  const backOff: TurnBackOff | null = turn.backOff ? { checkId: turn.backOff.checkId } : null;
  return {
    id: turn.id,
    campaignId: turn.campaignId,
    parentId: turn.parentId,
    kind: turn.kind,
    requestId: turn.requestId,
    requestHash: turn.requestHash,
    storyPoint: turn.storyPoint,
    rulesVersion: turn.rulesVersion,
    createdAt: turn.createdAt,
    action,
    checkAction,
    correction,
    check,
    roll,
    backOff,
    prose: turn.response.prose,
    recap: turn.response.recap,
    suggestions: turn.response.suggestions.map((suggestion) => ({
      kind: suggestion.kind,
      text: suggestion.text,
    })),
    notices: [
      ...publicNotices(turn.notices),
      ...(turn.chapterEnd !== null && options.chapterSavePointSkipped === true
        ? [
            {
              code: NOTICE_CODES.chapterSavePointSkipped,
              message: `The Chapter ${turn.chapterEnd} save point was not saved.`,
            },
          ]
        : []),
    ],
    chapterEnd: turn.chapterEnd,
    chapterCard: publicChapterCardView(turn),
    stateAfter: publicSnapshotView(turn.stateAfter),
  };
}

// One introduction or arrival position on a reader page. The label never
// carries a name before the person's introduction. known is the position
// Turn's public known state (knownToPlayer): introduced positions are known
// by construction, arrival positions carry the arrival Turn's value. It is a
// boolean only — no name, role, or other NPC data travels with it.
export interface ReaderPersonPositionView {
  npcId: string;
  paragraphIndex: number;
  kind: "introduced" | "arrives";
  label: string;
  known: boolean;
}

// The paged reader Turn view. An explicit allow-list: identity, prose and
// action, check and roll, recap and chapter card, public scene, time and
// story, introduction positions, and the public Here & Now derived from this
// Turn's own public projection. Raw stateAfter, operations, plan calls,
// threads, pressures, model metrics, and every other GM-only value stay out.
// Bookmark state projects as a public boolean and revision only; raw
// annotation records, notes, and timestamps never enter the reader view.
export interface ReaderTurnView {
  id: string;
  parentId: string | null;
  kind: TurnKind;
  storyPoint: number;
  createdAt: string;
  action: TurnActionView | null;
  prose: string;
  recap: string;
  check: PublicCheckView | null;
  roll: TurnRoll | null;
  backOff: TurnBackOff | null;
  chapterEnd: number | null;
  chapterCard: TurnView["chapterCard"];
  scene: PublicSceneView;
  story: PublicStoryView;
  hereNow: ReaderHereNowView;
  introductions: ReaderPersonPositionView[];
  // Public display labels for stored ready speaker rows when speaker labels
  // are enabled for the campaign. Already masked; never raw speaker tokens.
  speakerLabels: { q: number; label: string }[];
  bookmarked: boolean;
  bookmarkRevision: number | null;
}

// Projects one Turn for the reader. The check is the Turn's own offered check,
// or the resolved offering check for a roll Turn when the caller supplies it.
// Every public slice reuses the same redaction as the normal Turn view.
export function readerTurnView(
  turn: TurnDocument,
  options: {
    offeringCheck?: PublicCheckView | null;
    introductions?: ReaderPersonPositionView[];
    speakerLabels?: { q: number; label: string }[];
    bookmark?: { revision: number; markedAt: string } | null;
  } = {},
): ReaderTurnView {
  const action: TurnActionView | null =
    turn.kind === "act" && turn.request.kind === "act"
      ? { kind: turn.request.action.kind, text: turn.request.action.text }
      : null;
  const roll: TurnRoll | null = turn.roll
    ? {
        checkId: turn.roll.checkId,
        dice: [...turn.roll.dice],
        total: turn.roll.total,
        band: turn.roll.band,
      }
    : null;
  const backOff: TurnBackOff | null = turn.backOff ? { checkId: turn.backOff.checkId } : null;
  const snapshot = publicSnapshotView(turn.stateAfter);
  return {
    id: turn.id,
    parentId: turn.parentId,
    kind: turn.kind,
    storyPoint: turn.storyPoint,
    createdAt: turn.createdAt,
    action,
    prose: turn.response.prose,
    recap: turn.response.recap,
    check: publicTurnCheckView(turn) ?? options.offeringCheck ?? null,
    roll,
    backOff,
    chapterEnd: turn.chapterEnd,
    chapterCard: publicChapterCardView(turn),
    scene: snapshot.scene,
    story: snapshot.story,
    hereNow: readerHereNow({
      npcs: snapshot.npcs,
      presentIds: snapshot.scene.presentIds,
      quests: snapshot.quests,
      facts: snapshot.facts,
    }),
    introductions: options.introductions ?? [],
    speakerLabels: (options.speakerLabels ?? []).map((entry) => ({ q: entry.q, label: entry.label })),
    bookmarked: (options.bookmark ?? null) !== null,
    bookmarkRevision: options.bookmark ? options.bookmark.revision : null,
  };
}

// The derivation input for one reader page Turn. NPC, scene, and prose fields
// come from the public projection, so the position derivations can never read
// GM-only values. Speaker rows are the stored ready rows, unmasked: they are
// server-internal only, locate arrival positions for people the player has not
// met yet, and are never returned (no raw row and no unknown name leaves the
// server).
export function readerTurnDerivationInput(
  turn: TurnDocument,
  speakerQuotes: readonly { q: number; speaker: string }[],
): ReaderPageTurnInput {
  const snapshot = publicSnapshotView(turn.stateAfter);
  return {
    turnId: turn.id,
    kind: turn.kind,
    prose: turn.response.prose,
    npcs: snapshot.npcs,
    presentIds: snapshot.scene.presentIds,
    speakerQuotes,
  };
}

// Public speaker label DTO for the route-driven label flow. It carries only
// status, masked quote labels, and bounded recovery state: never feedback,
// origins, raw model output, prompts, metrics, or model names. turnView itself
// is unchanged; clients join labels through these routes.
export interface PublicSpeakerQuoteView {
  q: number;
  speaker: string;
}

export type PublicSpeakerLabelStatus = "off" | "idle" | "pending" | "ready" | "failed";

export interface PublicSpeakerLabelView {
  status: PublicSpeakerLabelStatus;
  quotes: PublicSpeakerQuoteView[];
  reason: "unsupported_quotes" | "transient" | "annotations_full" | null;
  failureCode: SpeakerFailureCode | null;
  retryAvailable: boolean;
  busy: boolean;
}

// Server-side spoiler masking for stored or fresh speaker rows. An npc
// attribution projects only when the immutable Turn snapshot says the player
// knows that NPC; a hidden or missing NPC id projects as unknown before the
// client ever sees it, so a label can never reveal a recorded identity the
// character has not learned. Stored rows keep their ids untouched.
export function maskSpeakerQuotes(
  turn: Pick<TurnDocument, "stateAfter">,
  quotes: readonly { q: number; speaker: string }[],
): PublicSpeakerQuoteView[] {
  const knownNpcIds = new Set(
    turn.stateAfter.npcs.filter((npc) => npc.knownToPlayer === true).map((npc) => npc.id),
  );
  return quotes.map((row) => ({
    q: row.q,
    speaker: row.speaker.startsWith("npc:") && !knownNpcIds.has(row.speaker) ? "unknown" : row.speaker,
  }));
}
