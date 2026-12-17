import type { Notice } from "../core/notices.ts";
import type { ActActionKind } from "../core/limits.ts";
import { PRESSURE_ID_PATTERN } from "../core/limits.ts";
import type { CorrectionRecordKind } from "../core/correction.ts";
import {
  checkTierForRulesVersion,
  publicCheckView,
  type CheckOffer,
  type CheckTier,
  type PublicCheckView,
} from "../core/check.ts";
import type { MoveAckOutcome, TurnSuggestion } from "../core/limits.ts";
import type { TurnMove, TurnMoveOutcome } from "../core/moves.ts";
import type {
  TurnBackOff,
  TurnCheckDecisionInfo,
  TurnDocument,
  TurnKind,
  TurnModelUsage,
  TurnRecordsInfo,
  TurnRoll,
  TurnTiming,
} from "../core/turn.ts";
import type {
  WorldCarriedEvent,
  WorldCauseLogEntry,
  WorldFact,
  WorldNpc,
  WorldPressure,
  WorldQuest,
  WorldScene,
  WorldSnapshot,
} from "../core/world.ts";

export interface TurnModelView {
  modelName: string;
  providerImplementation: string;
  usage: TurnModelUsage;
  latencyMs: number;
  finishReason: string | null;
  repairAttempted: boolean;
  repairSucceeded: boolean;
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
}

export interface PublicFactView {
  id: string;
  text: string;
  kind?: WorldFact["kind"];
  aboutId?: string;
  status: WorldFact["status"];
}

export interface PublicSceneView {
  location: string;
  presentIds: string[];
}

export interface PublicWorldSnapshot {
  schemaVersion: number;
  rulesVersion: number;
  storyPoint: number;
  npcs: PublicNpcView[];
  quests: PublicQuestView[];
  facts: PublicFactView[];
  scene: PublicSceneView;
  pendingCheck: PublicCheckView | null;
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
}

export interface TurnCorrectionView {
  edits: TurnCorrectionEditView[];
  summary?: string;
}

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
  stateAfter: PublicWorldSnapshot;
  model: TurnModelView | null;
}

export interface TurnPlansNpc {
  id: string;
  want?: string;
  nextAction?: string;
}

export interface TurnPlansPressure {
  id: string;
  name: string;
  goal: string;
  sign: string;
  nextMove: string;
  consequence: string;
  actorId?: string;
  status: WorldPressure["status"];
  clock: { segments: number; filled: number };
  cadence: number;
  lastMoveStoryPoint: number;
  nudgedStoryPoint: number | null;
}

export interface TurnPlansPendingCheck {
  id: string;
  tier: CheckTier | null;
  count: number;
  sides: number;
  thresholds: { successAt: number; costAt: number };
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
}

export interface TurnPlansView {
  npcs: TurnPlansNpc[];
  pressures: TurnPlansPressure[];
  quests: TurnPlansQuest[];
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

export interface TurnGmView {
  move: TurnPlansMove | null;
  timing: TurnTiming;
  checkDecision: TurnCheckDecisionInfo | null;
  records: TurnRecordsInfo | null;
  notices: TurnGmNoticeView[];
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
    })),
    pressures: snapshot.pressures.map((pressure) => ({
      id: pressure.id,
      name: pressure.name,
      goal: pressure.goal,
      sign: pressure.sign,
      nextMove: pressure.nextMove,
      consequence: pressure.consequence,
      ...(pressure.actorId !== undefined ? { actorId: pressure.actorId } : {}),
      status: pressure.status,
      clock: { segments: pressure.clock.segments, filled: pressure.clock.filled },
      cadence: pressure.cadence,
      lastMoveStoryPoint: pressure.lastMoveStoryPoint,
      nudgedStoryPoint: pressure.nudgedStoryPoint,
    })),
    quests: snapshot.quests.map((quest) => ({
      id: quest.id,
      pressureId: quest.pressureId ?? null,
    })),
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
              costAt: pendingCheck.offer.costAt,
            },
            pressureId: pendingCheck.offer.pressureId ?? null,
          },
  };
}

export function turnGmView(turn: TurnDocument): TurnGmView {
  return {
    move: turn.move ? plansMoveView(turn.move) : null,
    timing: {
      requestedAt: turn.timing.requestedAt,
      startedAt: turn.timing.startedAt,
      proseReadyAt: turn.timing.proseReadyAt,
    },
    checkDecision: turn.checkDecision
      ? {
          status: turn.checkDecision.status,
          model: turn.checkDecision.model
            ? { ...turn.checkDecision.model, usage: { ...turn.checkDecision.model.usage } }
            : null,
          failureCode: turn.checkDecision.failureCode,
        }
      : null,
    records: turn.records
      ? {
          status: turn.records.status,
          model: turn.records.model
            ? { ...turn.records.model, usage: { ...turn.records.model.usage } }
            : null,
          failureCode: turn.records.failureCode,
        }
      : null,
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
  };
}

function publicFactView(fact: WorldFact): PublicFactView {
  return {
    id: fact.id,
    text: fact.text,
    ...(fact.kind !== undefined ? { kind: fact.kind } : {}),
    ...(fact.aboutId !== undefined && !PRESSURE_ID_PATTERN.test(fact.aboutId)
      ? { aboutId: fact.aboutId }
      : {}),
    status: fact.status,
  };
}

function publicSceneView(scene: WorldScene): PublicSceneView {
  return {
    location: scene.location,
    presentIds: [...scene.presentIds],
  };
}

const HIDDEN_CORRECTION_FIELDS = new Set(["want", "nextAction", "pressureId"]);

function publicCorrectionView(turn: TurnDocument): TurnCorrectionView | null {
  if (turn.kind !== "correction" || turn.request.kind !== "correction") return null;
  const edits: TurnCorrectionEditView[] = [];
  for (const edit of turn.request.edits) {
    if (edit.kind === "pressure") continue;
    const fields = Object.keys(edit.changes).filter((field) => !HIDDEN_CORRECTION_FIELDS.has(field));
    if (fields.length === 0) continue;
    edits.push({
      kind: edit.kind,
      ...(edit.kind === "scene" ? {} : { id: edit.id }),
      fields,
    });
  }
  return edits.length === 0 ? { edits: [], summary: "GM records corrected" } : { edits };
}

const HIDDEN_NOTICE_PATH_PREFIXES = ["changes.pressures", "check.pressureId", "move"] as const;
const HIDDEN_NOTICE_CODES = new Set(["check_link_dropped"]);
const HIDDEN_NPC_FIELD_NOTICE = /^records\.npcs\[\d+\](?:\.changes)?\.(want|nextAction)(?:\.|$)/u;

function isHiddenNotice(notice: Notice): boolean {
  if (HIDDEN_NOTICE_CODES.has(notice.code)) return true;
  if (HIDDEN_NOTICE_PATH_PREFIXES.some((prefix) => notice.path.startsWith(prefix))) return true;
  if (notice.path.startsWith("records.pressures")) return true;
  if (notice.path.startsWith("records.usedComplication")) return true;
  if (HIDDEN_NPC_FIELD_NOTICE.test(notice.path)) return true;
  return false;
}

function publicNotices(notices: readonly Notice[]): PublicNoticeView[] {
  const result: PublicNoticeView[] = [];
  for (const notice of notices) {
    if (isHiddenNotice(notice)) continue;
    result.push({ code: notice.code, message: notice.message });
  }
  return result;
}

function publicSnapshotView(snapshot: WorldSnapshot): PublicWorldSnapshot {
  return {
    schemaVersion: snapshot.schemaVersion,
    rulesVersion: snapshot.rulesVersion,
    storyPoint: snapshot.storyPoint,
    npcs: snapshot.npcs.map(publicNpcView),
    quests: snapshot.quests.map(publicQuestView),
    facts: snapshot.facts.map(publicFactView),
    scene: publicSceneView(snapshot.scene),
    pendingCheck: snapshot.pendingCheck === null ? null : publicCheckView(snapshot.pendingCheck),
  };
}

function publicTurnCheckView(turn: TurnDocument): PublicCheckView | null {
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

export function turnView(turn: TurnDocument, offeringAction: string | null = null): TurnView {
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
    notices: publicNotices(turn.notices),
    stateAfter: publicSnapshotView(turn.stateAfter),
    model: turn.model
      ? {
          modelName: turn.model.modelName,
          providerImplementation: turn.model.providerImplementation,
          usage: { ...turn.model.usage },
          latencyMs: turn.model.latencyMs,
          finishReason: turn.model.finishReason,
          repairAttempted: turn.model.repairAttempted,
          repairSucceeded: turn.model.repairSucceeded,
        }
      : null,
  };
}
