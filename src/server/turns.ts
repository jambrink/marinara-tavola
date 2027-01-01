import { randomUUID as nodeRandomUUID } from "node:crypto";
import {
  CAMPAIGN_LIMITS,
  prepareCampaignFirstMutation,
  validateCampaignDocument,
  validatePitchForOpening,
  type Campaign,
} from "../core/campaign.ts";
import { isPlainObject, type ValidationIssue } from "../core/issues.ts";
import { TURN_ID_PREFIX, isValidTurnId } from "../core/ids.ts";
import {
  TIME_DAY_MIN,
  createEmptyWorldSnapshot,
  isInactiveNpcStatus,
  type WorldPlan,
  type WorldSnapshot,
} from "../core/world.ts";
import { boundNotices, makeNotice, type Notice } from "../core/notices.ts";
import {
  CHECK_ID_PATTERN,
  checkTierFor,
  cloneCheckOffer,
  isInstantOffer,
  isMissBand,
  isSuccessBand,
  rollActCheck,
  type CheckOffer,
  type CheckResult,
} from "../core/check.ts";
import type { CampaignTraits } from "../core/traits.ts";
import { applyCorrection, canonicalizeCorrectionEdits, type CorrectionEdit } from "../core/correction.ts";
import { skipAncestor, targetCheckWasRevealed } from "../core/history.ts";
import { deliveredMoveForTurn, type MoveSkipFrom, type MoveTurnKind, type TurnMove } from "../core/moves.ts";
import {
  copiedActRollForTarget,
  copiedChapterReplanForTarget,
  copiedCheckForTarget,
  copiedDirectionForTarget,
  copiedMoveForTarget,
  copiedOpeningPlanForTarget,
  copiedOpeningPressureForTarget,
  type RegenerationPolicy,
} from "../core/regenerate.ts";
import { rulesForVersion, RULES_VERSION, type RulesTable } from "../core/rules.ts";
import {
  existingFromSnapshot,
  reduceSnapshotResponse,
  type ReducePlanInput,
  type ReduceSnapshotOptions,
} from "../core/reducer.ts";
import {
  validateRecordsResponse,
  type ExistingRecords,
  type ProbeResponse,
  type ValidatedChanges,
  type ValidatedPressureCreate,
} from "../core/response.ts";
import {
  CHECK_DECISION_FAILED_FAILURE_CODE,
  CHECK_DECISION_FAILED_NOTICE_MESSAGE,
  validateCheckDecision,
} from "../core/decision.ts";
import {
  fitNarratorMessages,
  fitSideMessages,
  RECENT_PRESENT_TURNS,
  recentPresentNpcIds,
  normalizeNarratorProse,
  NARRATOR_MISSED_MAX_ITEMS,
  NARRATOR_PROMPT_CAPACITY_MESSAGE,
  NARRATOR_SECURED_MAX_ITEMS,
  openingSceneryIncluded,
  openingSceneryWindowOpen,
  recapFromProse,
  type DecisionPromptInput,
  type NarratorHistoryTurn,
  type NarratorPromptInput,
  type OpeningSceneryBranchTurn,
  type PromptMessage,
  type RecordsPromptInput,
} from "../core/prompt.ts";
import {
  planOutputTokenCap,
  promptTokenBudget,
  recordsOutputTokenCap,
  type PromptFitResult,
} from "../core/prompt-base.ts";
import {
  PLAN_OUTPUT_EXHAUSTED_FAILURE_CODE,
  deriveReplanEligibility,
  isColdReplanPaused,
  isReplanGapSkip,
  openingPlanFromDraft,
  parseChapterReplanResponse,
  parsePlanResponse,
  parseReplanResponse,
  parseStoryPlanResponse,
  pressureFromDraft,
  promoteSideToMain,
  protectedThreadIdsForColdReplan,
  selectPromotionThread,
  type ChapterReplanApplication,
  type PlanDraft,
  type PlanSalvageResult,
  type PressureDraft,
  type ReplanApplication,
  type ReplanTrigger,
  type StoryPlanApplication,
} from "../core/plan.ts";
import {
  buildChapterCardRecaps,
  cloneWorldPlan,
  mainThreadOf,
  selectTurnDirection,
  type ChapterCard,
  type ChapterReplanCopy,
  type TurnDirection,
} from "../core/arcs.ts";
import {
  fitChapterReplanMessages,
  fitPlanMessages,
  fitReplanMessages,
  fitStoryPlanMessages,
  type ChapterReplanPromptInput,
  type PromptBuildOptions,
  type ReplanPromptInput,
  type StoryPlanPromptInput,
} from "../core/prompt-m3.ts";
import {
  checkCorrectionCommitBudget,
  fitSnapshotToBudget,
  fitTurnDocumentToBudget,
  pruneStorySnapshot,
  recordIdsIn,
  snapshotBudgetCharacters,
  storyPlanPruneSnapshot,
} from "../core/budget.ts";
import { PLAYER_REF, PROBE_LIMITS, TURN_ACT_ACTION_KINDS, type TurnActActionKind } from "../core/limits.ts";
import { truncateModelText } from "../core/text.ts";
import {
  PROGRESS_SCHEMA_VERSION,
  cloneProgressLines,
  linesAfterCommittedTurn,
  openingFailureRecord,
  progressNodeFromTurn,
  type Progress,
  type ProgressInflight,
  type ProgressNode,
  type ProgressOpeningFailure,
} from "../core/progress.ts";
import { FAILURE_CODES, NOTICE_CODES, ROUTE_ERROR_CODES } from "../core/codes.ts";
import {
  CAPACITY_ERROR_MESSAGE,
  GenerationError,
  STATE_OVER_BUDGET_ERROR_MESSAGE,
  generateText,
  generateWithRepair,
  modelInfoFromMetrics,
  type GenerationMetrics,
  type GeneratorEvaluation,
  type GeneratorOutcome,
} from "./generator.ts";
import type {
  CapabilityDocumentRecord,
  CapabilityLanguageModelHost,
  CapabilityLanguageModelMessage,
  CapabilityResolvedLanguageModel,
  CapabilityRuntimeLogger,
} from "./host-types.ts";
import {
  bodyValidationFailure,
  invalidInput,
  issue,
  plainBodyValidator,
  unsupportedCampaign,
  type RouteResult,
} from "./http.ts";
import {
  REQUEST_ID_PATTERN,
  deriveRngKey,
  openingRequestTuple,
  requestHashForTuple,
  sha256Hex,
} from "./identity.ts";
import {
  JobManager,
  type CreateJobResult,
  type JobError,
  type JobRollView,
  type TurnJobKind,
  type TurnJobLookup,
  type TurnJobPhase,
} from "./jobs.ts";
import { resolveNarratorModel, resolveRoleModel } from "./model-resolve.ts";
import { CampaignQueue } from "./queue.ts";
import { clearInflightForRequest, recoverCampaignProgress, scheduleClearInflight } from "./recovery.ts";
import {
  worstUnsupportedCampaignReason,
  type CampaignRecordRead,
  type TavolaDocumentStore,
} from "./store.ts";
import {
  TURN_SCHEMA_VERSION,
  validateTurnDocument,
  type TurnActRequestTuple,
  type TurnBackOffRequestTuple,
  type TurnCheckDecisionInfo,
  type TurnCorrectionRequestTuple,
  type TurnDocument,
  type TurnModelInfo,
  type TurnOpeningRequestTuple,
  type TurnPlanCallInfo,
  type TurnPush,
  type TurnRecordsInfo,
  type TurnRequestTuple,
  type TurnRoll,
  type TurnRollRequestTuple,
  type TurnTiming,
} from "../core/turn.ts";

type ModelRequestTuple =
  TurnOpeningRequestTuple | TurnActRequestTuple | TurnRollRequestTuple | TurnBackOffRequestTuple;

// Result of publishing one Turn document into Progress. Only "committed" and
// "ambiguous" are distinct for callers: "ambiguous" means the Progress write
// may have landed, so the Turn body and inflight marker are left for recovery.
type TurnPublication =
  | { outcome: "committed"; headMoved: boolean }
  | { outcome: "interrupted" }
  | { outcome: "rejected" }
  | { outcome: "unpublished" }
  | { outcome: "ambiguous" };

export const UNVERIFIED_PUBLICATION_MESSAGE =
  "The result is not confirmed yet. Check again with the same request to see whether the turn was saved.";

export const ACT_RECENT_TURN_WINDOW = 4;
export const REPLAN_RECENT_RECAPS = 4;
export const REPLAN_PREVIOUS_ACTIONS = 2;

export interface TurnPipelineDeps {
  store: TavolaDocumentStore;
  queue: CampaignQueue;
  jobs: JobManager;
  languageModels: CapabilityLanguageModelHost;
  logger: CapabilityRuntimeLogger;
  now: () => string;
  uuid: () => string;
  // Independent generator for named line IDs so line creation never shifts
  // injected Turn, job, or campaign ID sequences.
  lineUuid?: () => string;
  nextSeed: () => string;
  // Fire-and-forget hook after a model Turn commits. Covered kinds are
  // openings, acts, Roll, Back off, and regenerated prose; synchronous
  // corrections never pass through this path. The hook must never throw into
  // publication and never hold the admission queue.
  onTurnCommitted?: (campaignId: string, turnId: string) => void;
}

interface OpeningCopiedPlan {
  plan: WorldPlan;
  pressureCreate: ValidatedPressureCreate | null;
}

interface ModelJobContext {
  jobId: string;
  campaignId: string;
  requestId: string;
  requestHash: string;
  requestTuple: ModelRequestTuple;
  turnId: string;
  rngKey: string;
  storyPoint: number;
  rulesVersion: number;
  parentId: string | null;
  guardHeadTurnId: string | null;
  campaign: Campaign;
  model: CapabilityResolvedLanguageModel;
  recordsModel: CapabilityResolvedLanguageModel;
  planModel: CapabilityResolvedLanguageModel | null;
  requestedAt: string;
  kind: TurnJobKind;
  parentSnapshot: WorldSnapshot;
  // The pressure created by the parent Turn's chapter Replan, if any.
  parentChapterReplanPressureId: string | null;
  action: { kind: TurnActActionKind; text: string } | null;
  pathNodes: ProgressNode[];
  regeneration?: RegenerationPolicy;
  openingCopy?: OpeningCopiedPlan;
}

interface DecisionStepResult {
  info: TurnCheckDecisionInfo;
  offer: CheckOffer | null;
  notices: Notice[];
}

interface PlanStepResult {
  info: TurnPlanCallInfo;
  draft: PlanDraft | null;
  salvageSummary: string | null;
  traits: CampaignTraits | null;
  traitNotices: Notice[];
  castNotices: Notice[];
  planOption: ReducePlanInput | null;
  promptPlan: WorldPlan | null;
}

interface ReplanStepResult {
  planCall: TurnPlanCallInfo | null;
  planOption: ReducePlanInput | null;
  effectivePlan: WorldPlan;
  notices: Notice[];
  chapterReplanCopy: ChapterReplanCopy | null;
}

interface RecordsStepResult {
  response: ProbeResponse;
  notices: Notice[];
  records: TurnRecordsInfo;
  failureCode: string | null;
  snapshot: WorldSnapshot;
  operations: ValidatedChanges;
  move: TurnMove | null;
  chapterEnd: number | null;
  chapterChoice: string | null;
  roll: TurnRoll | null;
}

function pathRoll(roll: TurnRoll): TurnRoll {
  return { checkId: roll.checkId, dice: [...roll.dice], total: roll.total, band: roll.band };
}

function jobRollView(offer: CheckOffer, roll: TurnRoll, flow: "instant" | "paused"): JobRollView {
  return {
    checkId: roll.checkId,
    tier: checkTierFor(offer),
    baseTier: offer.baseTier,
    edge: offer.edge === null ? null : { label: offer.edge.label, kind: offer.edge.kind },
    flow,
    dice: [...roll.dice],
    total: roll.total,
    band: roll.band,
    stake: offer.stake,
  };
}

// One predicate decides whether an act pauses on a pending check. Instant
// offers roll and resolve in the same act and never pause.
function isPausedCheckAct(kind: TurnJobKind, offer: CheckOffer | null): boolean {
  return kind === "act" && offer !== null && !isInstantOffer(offer);
}

interface DecisionCallValue {
  status: "check" | "none" | "failed";
  offer?: CheckOffer;
  linkDropped?: boolean;
  edgeDropped?: boolean;
  checkDropped?: boolean;
  failureCode?: string;
}

interface RecordsCallValue {
  response: ProbeResponse;
  notices: Notice[];
}

interface TimingState {
  requestedAt: string;
  startedAt: string | null;
  proseReadyAt: string | null;
}

interface PromptHistory {
  recentTurns: NarratorHistoryTurn[];
  olderRecaps: { storyPoint: number; recap: string }[];
  decisionTurns: {
    storyPoint: number;
    action: { kind: TurnActActionKind; text: string } | null;
    prose: string;
  }[];
  replanRecaps: { storyPoint: number; recap: string }[];
  replanPreviousActions: { kind: TurnActActionKind; text: string }[];
  storyChoices: { chapter: number; choice: string }[];
  skipFrom: MoveSkipFrom | null;
  openingScenery: boolean;
  securedChecks: { checkId: string; stake: string }[];
  missedChecks: { checkId: string; stake: string }[];
  recentPresentIds: string[];
  holdAfterWin: boolean;
  arrivalHold: boolean;
}

interface NarratorStepResult {
  prose: string;
  metrics: GenerationMetrics;
}

interface ModelJobResult {
  response: TurnDocument["response"];
  roll: TurnRoll | null;
  backOff: TurnDocument["backOff"];
  move: TurnMove | null;
  operations: ValidatedChanges;
  notices: Notice[];
  stateAfter: WorldSnapshot;
  modelMetrics: GenerationMetrics;
  records: TurnRecordsInfo;
  checkDecision: TurnCheckDecisionInfo | null;
  planCall: TurnPlanCallInfo | null;
  push: TurnPush | null;
  direction: TurnDirection | null;
  chapterEnd: number | null;
  chapterChoice: string | null;
  chapterReplanCopy: ChapterReplanCopy | null;
  openingTraits: CampaignTraits | null;
  timing: TurnTiming;
}

interface PlanCallValue {
  draft: PlanDraft;
  salvageSummary: string | null;
  traits: CampaignTraits | null;
  traitNotices: Notice[];
  castNotices: Notice[];
}

interface ReplanCallValue {
  application: ReplanApplication;
}

interface ChapterReplanCallValue {
  application: ChapterReplanApplication;
}

interface StoryPlanCallValue {
  application: StoryPlanApplication;
}

export type OpeningBodyValidation =
  { ok: true; requestId: string } | { ok: false; issues: ValidationIssue[] };

export type ActBodyValidation =
  | {
      ok: true;
      requestId: string;
      expectedHeadRequestId: string;
      action: { kind: TurnActActionKind; text: string };
    }
  | { ok: false; issues: ValidationIssue[] };

export type ResolvingBodyValidation =
  | { ok: true; requestId: string; expectedHeadRequestId: string; checkId: string }
  | { ok: false; issues: ValidationIssue[] };

export type CorrectionBodyValidation =
  | { ok: true; requestId: string; expectedHeadRequestId: string; edits: CorrectionEdit[] }
  | { ok: false; issues: ValidationIssue[] };

export type RegenerateBodyValidation =
  | {
      ok: true;
      requestId: string;
      targetTurnId: string;
      expectedHeadRequestId: string;
    }
  | { ok: false; issues: ValidationIssue[] };

export function validateOpeningBody(body: unknown): OpeningBodyValidation {
  const checked = plainBodyValidator(body, ["requestId", "expectedHeadRequestId"]);
  if (!checked.ok) return checked;
  const input = checked.body;
  const { issues } = checked;
  let requestId: string | null = null;
  if (typeof input.requestId !== "string" || !REQUEST_ID_PATTERN.test(input.requestId)) {
    issues.push(issue("requestId", "requestId.invalid"));
  } else {
    requestId = input.requestId;
  }
  if (
    Object.prototype.hasOwnProperty.call(input, "expectedHeadRequestId") &&
    input.expectedHeadRequestId !== null
  ) {
    issues.push(issue("expectedHeadRequestId", "expectedHeadRequestId.invalid"));
  }
  if (issues.length > 0 || requestId === null) return { ok: false, issues };
  return { ok: true, requestId };
}

export function validateActBody(body: unknown): ActBodyValidation {
  const checked = plainBodyValidator(body, ["requestId", "expectedHeadRequestId", "action"]);
  if (!checked.ok) return checked;
  const input = checked.body;
  const { issues } = checked;
  let requestId: string | null = null;
  if (typeof input.requestId !== "string" || !REQUEST_ID_PATTERN.test(input.requestId)) {
    issues.push(issue("requestId", "requestId.invalid"));
  } else {
    requestId = input.requestId;
  }
  let expectedHeadRequestId: string | null = null;
  if (
    typeof input.expectedHeadRequestId !== "string" ||
    !REQUEST_ID_PATTERN.test(input.expectedHeadRequestId)
  ) {
    issues.push(issue("expectedHeadRequestId", "expectedHeadRequestId.invalid"));
  } else {
    expectedHeadRequestId = input.expectedHeadRequestId;
  }
  let action: { kind: TurnActActionKind; text: string } | null = null;
  if (!isPlainObject(input.action)) {
    issues.push(issue("action", "action.type"));
  } else {
    for (const key of Object.keys(input.action)) {
      if (key !== "kind" && key !== "text") issues.push(issue(`action.${key}`, "unknown_key"));
    }
    const kind = input.action.kind;
    const text = input.action.text;
    let kindValid = false;
    if (typeof kind !== "string" || !(TURN_ACT_ACTION_KINDS as readonly string[]).includes(kind)) {
      issues.push(issue("action.kind", "action.kind"));
    } else {
      kindValid = true;
    }
    if (typeof text !== "string") {
      issues.push(issue("action.text", "action.text"));
    } else {
      const trimmed = text.trim();
      if (trimmed.length === 0) {
        issues.push(issue("action.text", "action.text.required"));
      } else if (trimmed.length > PROBE_LIMITS.actionTextMax) {
        issues.push(issue("action.text", "action.text.too_long"));
      } else if (kindValid) {
        action = { kind: kind as TurnActActionKind, text: trimmed };
      }
    }
  }
  if (issues.length > 0) return { ok: false, issues };
  if (!requestId || !expectedHeadRequestId || !action) {
    return bodyValidationFailure();
  }
  return { ok: true, requestId, expectedHeadRequestId, action };
}

export function validateResolvingBody(body: unknown): ResolvingBodyValidation {
  const checked = plainBodyValidator(body, ["requestId", "expectedHeadRequestId", "checkId"]);
  if (!checked.ok) return checked;
  const input = checked.body;
  const { issues } = checked;
  let requestId: string | null = null;
  if (typeof input.requestId !== "string" || !REQUEST_ID_PATTERN.test(input.requestId)) {
    issues.push(issue("requestId", "requestId.invalid"));
  } else {
    requestId = input.requestId;
  }
  let expectedHeadRequestId: string | null = null;
  if (
    typeof input.expectedHeadRequestId !== "string" ||
    !REQUEST_ID_PATTERN.test(input.expectedHeadRequestId)
  ) {
    issues.push(issue("expectedHeadRequestId", "expectedHeadRequestId.invalid"));
  } else {
    expectedHeadRequestId = input.expectedHeadRequestId;
  }
  let checkId: string | null = null;
  if (typeof input.checkId !== "string" || !CHECK_ID_PATTERN.test(input.checkId)) {
    issues.push(issue("checkId", "checkId.invalid"));
  } else {
    checkId = input.checkId;
  }
  if (issues.length > 0 || !requestId || !expectedHeadRequestId || !checkId) {
    return bodyValidationFailure(issues);
  }
  return { ok: true, requestId, expectedHeadRequestId, checkId };
}

export function validateCorrectionBody(body: unknown): CorrectionBodyValidation {
  const checked = plainBodyValidator(body, ["requestId", "expectedHeadRequestId", "edits"]);
  if (!checked.ok) return checked;
  const input = checked.body;
  const { issues } = checked;
  let requestId: string | null = null;
  if (typeof input.requestId !== "string" || !REQUEST_ID_PATTERN.test(input.requestId)) {
    issues.push(issue("requestId", "requestId.invalid"));
  } else {
    requestId = input.requestId;
  }
  let expectedHeadRequestId: string | null = null;
  if (
    typeof input.expectedHeadRequestId !== "string" ||
    !REQUEST_ID_PATTERN.test(input.expectedHeadRequestId)
  ) {
    issues.push(issue("expectedHeadRequestId", "expectedHeadRequestId.invalid"));
  } else {
    expectedHeadRequestId = input.expectedHeadRequestId;
  }
  const parsed = canonicalizeCorrectionEdits(input.edits);
  if (!parsed.ok) issues.push(...parsed.errors);
  if (issues.length > 0 || !parsed.ok || requestId === null || expectedHeadRequestId === null) {
    return bodyValidationFailure(issues);
  }
  return { ok: true, requestId, expectedHeadRequestId, edits: parsed.edits };
}

export function validateRegenerateBody(body: unknown): RegenerateBodyValidation {
  const checked = plainBodyValidator(body, ["requestId", "targetTurnId", "expectedHeadRequestId"]);
  if (!checked.ok) return checked;
  const input = checked.body;
  const { issues } = checked;
  let requestId: string | null = null;
  if (typeof input.requestId !== "string" || !REQUEST_ID_PATTERN.test(input.requestId)) {
    issues.push(issue("requestId", "requestId.invalid"));
  } else {
    requestId = input.requestId;
  }
  let expectedHeadRequestId: string | null = null;
  if (
    typeof input.expectedHeadRequestId !== "string" ||
    !REQUEST_ID_PATTERN.test(input.expectedHeadRequestId)
  ) {
    issues.push(issue("expectedHeadRequestId", "expectedHeadRequestId.invalid"));
  } else {
    expectedHeadRequestId = input.expectedHeadRequestId;
  }
  let targetTurnId: string | null = null;
  if (!isValidTurnId(input.targetTurnId)) {
    issues.push(issue("targetTurnId", "targetTurnId.invalid"));
  } else {
    targetTurnId = input.targetTurnId;
  }
  if (issues.length > 0 || !requestId || !expectedHeadRequestId || !targetTurnId) {
    return bodyValidationFailure(issues);
  }
  return { ok: true, requestId, targetTurnId, expectedHeadRequestId };
}

function kindLabel(kind: TurnJobKind): string {
  if (kind === "opening") return "opening";
  if (kind === "act") return "act";
  if (kind === "roll") return "roll";
  return "back off";
}

export const OPENING_RETRY_TEXT = "Retry plans the story again.";

function withOpeningRetry(message: string, kind: TurnJobKind): string {
  if (kind !== "opening") return message;
  const bounded = message.slice(0, 260);
  if (bounded.includes("Retry plans the story again")) return bounded;
  return `${bounded} ${OPENING_RETRY_TEXT}`.slice(0, 300);
}

function planFailureCode(error: unknown): string {
  if (error instanceof GenerationError) {
    if (error.metrics?.noUsableText === true) return FAILURE_CODES.outputExhausted;
    if (
      error.code === FAILURE_CODES.capacity &&
      typeof error.metrics?.finishReason === "string" &&
      error.metrics.finishReason.trim().toLowerCase() === "length"
    ) {
      return FAILURE_CODES.outputExhausted;
    }
    return error.code;
  }
  return FAILURE_CODES.internal;
}

function mapGenerationError(error: unknown, kind: TurnJobKind): JobError {
  if (error instanceof GenerationError) {
    if (error.code === FAILURE_CODES.cancelled) {
      return {
        code: FAILURE_CODES.cancelled,
        message: kind === "opening" ? "The opening was cancelled." : `The ${kindLabel(kind)} was cancelled.`,
      };
    }
    if (error.code === FAILURE_CODES.promptCapacity) {
      return { code: FAILURE_CODES.promptCapacity, message: error.message };
    }
    if (error.code === FAILURE_CODES.semanticInvalid) {
      const base =
        error.message.trim().length > 0
          ? error.message
          : kind === "opening"
            ? "The model response could not establish a playable opening after one repair attempt."
            : "The model response could not be committed after one repair attempt.";
      return { code: FAILURE_CODES.semanticInvalid, message: withOpeningRetry(base, kind) };
    }
    return { code: error.code, message: withOpeningRetry(error.message, kind) };
  }
  return { code: FAILURE_CODES.internal, message: withOpeningRetry(`The ${kindLabel(kind)} failed.`, kind) };
}

function settingsSnapshotOf(campaign: Campaign): Campaign {
  return {
    ...campaign,
    savePoints: campaign.savePoints.map((entry) => ({ ...entry })),
    chapterSavePointSkips: [...campaign.chapterSavePointSkips],
  };
}

function pathNodesFromHead(progress: Progress, headTurnId: string): ProgressNode[] {
  const byId = new Map(progress.nodes.map((node) => [node.turnId, node]));
  const collected: ProgressNode[] = [];
  const seen = new Set<string>();
  let cursor: string | null = headTurnId;
  while (cursor !== null && !seen.has(cursor)) {
    seen.add(cursor);
    const node = byId.get(cursor);
    if (!node) break;
    collected.push({ ...node });
    cursor = node.parentId;
  }
  collected.reverse();
  return collected;
}

export class TurnPipeline {
  private readonly store: TavolaDocumentStore;
  private readonly queue: CampaignQueue;
  private readonly jobs: JobManager;
  private readonly languageModels: CapabilityLanguageModelHost;
  private readonly logger: CapabilityRuntimeLogger;
  private readonly now: () => string;
  private readonly uuid: () => string;
  private readonly lineUuid: () => string;
  private readonly nextSeed: () => string;
  private readonly onTurnCommitted?: (campaignId: string, turnId: string) => void;

  constructor(deps: TurnPipelineDeps) {
    this.store = deps.store;
    this.queue = deps.queue;
    this.jobs = deps.jobs;
    this.languageModels = deps.languageModels;
    this.logger = deps.logger;
    this.now = deps.now;
    this.uuid = deps.uuid;
    this.lineUuid = deps.lineUuid ?? nodeRandomUUID;
    this.nextSeed = deps.nextSeed;
    this.onTurnCommitted = deps.onTurnCommitted;
  }

  // Schedules post-commit work such as speaker labels. Fire-and-forget: the
  // hook runs after the commit is durable, never awaits label work, and can
  // never throw into the publication path.
  private notifyTurnCommitted(campaignId: string, turnId: string): void {
    if (this.onTurnCommitted === undefined) return;
    try {
      this.onTurnCommitted(campaignId, turnId);
    } catch {
      // Ignore.
    }
  }

  startOpening(campaignId: string, requestId: string): Promise<RouteResult> {
    const requestTuple = openingRequestTuple();
    const requestHash = requestHashForTuple(requestTuple);
    return this.queue.run(campaignId, () => this.admit(campaignId, requestId, requestTuple, requestHash));
  }

  startAct(
    campaignId: string,
    requestId: string,
    expectedHeadRequestId: string,
    action: { kind: TurnActActionKind; text: string },
  ): Promise<RouteResult> {
    const requestTuple: TurnActRequestTuple = {
      kind: "act",
      parentRequestId: expectedHeadRequestId,
      expectedHeadRequestId,
      regenerateTargetRequestId: null,
      action,
    };
    const requestHash = requestHashForTuple(requestTuple);
    return this.queue.run(campaignId, () => this.admit(campaignId, requestId, requestTuple, requestHash));
  }

  startCorrection(
    campaignId: string,
    requestId: string,
    expectedHeadRequestId: string,
    edits: CorrectionEdit[],
  ): Promise<RouteResult> {
    const requestTuple: TurnCorrectionRequestTuple = {
      kind: "correction",
      parentRequestId: expectedHeadRequestId,
      expectedHeadRequestId,
      regenerateTargetRequestId: null,
      edits,
    };
    const requestHash = requestHashForTuple(requestTuple);
    return this.queue.run(campaignId, () => this.admit(campaignId, requestId, requestTuple, requestHash));
  }

  startRoll(
    campaignId: string,
    requestId: string,
    expectedHeadRequestId: string,
    checkId: string,
  ): Promise<RouteResult> {
    const requestTuple: TurnRollRequestTuple = {
      kind: "roll",
      parentRequestId: expectedHeadRequestId,
      expectedHeadRequestId,
      regenerateTargetRequestId: null,
      checkId,
    };
    const requestHash = requestHashForTuple(requestTuple);
    return this.queue.run(campaignId, () => this.admit(campaignId, requestId, requestTuple, requestHash));
  }

  startBackOff(
    campaignId: string,
    requestId: string,
    expectedHeadRequestId: string,
    checkId: string,
  ): Promise<RouteResult> {
    const requestTuple: TurnBackOffRequestTuple = {
      kind: "back_off",
      parentRequestId: expectedHeadRequestId,
      expectedHeadRequestId,
      regenerateTargetRequestId: null,
      checkId,
    };
    const requestHash = requestHashForTuple(requestTuple);
    return this.queue.run(campaignId, () => this.admit(campaignId, requestId, requestTuple, requestHash));
  }

  startRegenerate(
    campaignId: string,
    requestId: string,
    targetTurnId: string,
    expectedHeadRequestId: string,
  ): Promise<RouteResult> {
    return this.queue.run(campaignId, () =>
      this.admitRegenerate(campaignId, requestId, targetTurnId, expectedHeadRequestId),
    );
  }

  private buildRegenerateTuple(input: {
    campaignId: string;
    targetTurn: TurnDocument;
    targetNode: ProgressNode;
    progress: Progress;
    expectedHeadRequestId: string;
  }): { ok: true; tuple: ModelRequestTuple; parentId: string | null } | { ok: false } {
    const { targetTurn, targetNode, progress } = input;
    if (targetTurn.campaignId !== input.campaignId || targetTurn.kind !== targetNode.kind) {
      return { ok: false };
    }
    const regenerateTargetRequestId = targetNode.requestId;
    const expectedHeadRequestId = input.expectedHeadRequestId;
    if (targetNode.kind === "opening") {
      if (targetTurn.request.kind !== "opening") return { ok: false };
      return {
        ok: true,
        parentId: null,
        tuple: {
          kind: "opening",
          parentRequestId: null,
          expectedHeadRequestId,
          regenerateTargetRequestId,
          action: null,
        },
      };
    }
    if (targetNode.parentId === null) return { ok: false };
    const parentNode = progress.nodes.find((entry) => entry.turnId === targetNode.parentId);
    if (!parentNode) return { ok: false };
    if (targetNode.kind === "act") {
      if (targetTurn.request.kind !== "act") return { ok: false };
      return {
        ok: true,
        parentId: parentNode.turnId,
        tuple: {
          kind: "act",
          parentRequestId: parentNode.requestId,
          expectedHeadRequestId,
          regenerateTargetRequestId,
          action: {
            kind: targetTurn.request.action.kind,
            text: targetTurn.request.action.text,
          },
        },
      };
    }
    if (targetNode.kind === "roll" || targetNode.kind === "back_off") {
      if (targetTurn.request.kind !== targetNode.kind) return { ok: false };
      return {
        ok: true,
        parentId: parentNode.turnId,
        tuple: {
          kind: targetNode.kind,
          parentRequestId: parentNode.requestId,
          expectedHeadRequestId,
          regenerateTargetRequestId,
          checkId: targetTurn.request.checkId,
        },
      };
    }
    return { ok: false };
  }

  // Same-id replay wins over target guards. When the target is still loadable
  // the immutable tuple hash is rebuilt and compared exactly. When the target is
  // not loadable, a committed node's stored request tuple must still name the
  // same regenerate target and expected head; other request-id matches fall
  // through to normal admission rather than accepting an unverified hash.
  private async replayRegenerateBeforeTarget(input: {
    campaignId: string;
    requestId: string;
    targetTurnId: string;
    expectedHeadRequestId: string;
    progress: Progress;
  }): Promise<RouteResult | null> {
    const { campaignId, requestId, targetTurnId, expectedHeadRequestId, progress } = input;
    const existingJob = this.jobs.findTurnJobByRequest(campaignId, requestId);
    const committedNode = progress.nodes.find((node) => node.requestId === requestId) ?? null;
    const inflightMatch = progress.inflight?.requestId === requestId;
    const interrupted = progress.interrupted.find((entry) => entry.requestId === requestId) ?? null;
    if (!existingJob && !committedNode && !inflightMatch && !interrupted) return null;
    const targetNode = progress.nodes.find((node) => node.turnId === targetTurnId) ?? null;
    if (targetNode && targetNode.lost !== true && targetNode.kind !== "correction") {
      const targetRead = await this.store.readTurn(targetTurnId);
      if (!targetRead.ok && targetRead.reason !== "not_found") {
        return unsupportedCampaign(targetRead.reason);
      }
      if (targetRead.ok) {
        const built = this.buildRegenerateTuple({
          campaignId,
          targetTurn: targetRead.turn,
          targetNode,
          progress,
          expectedHeadRequestId,
        });
        if (built.ok) {
          return this.replayLookup(campaignId, requestId, requestHashForTuple(built.tuple), progress);
        }
      }
    }
    if (committedNode && targetNode) {
      let storedRequest: TurnRequestTuple | null = null;
      try {
        const body = await this.store.readTurn(committedNode.turnId);
        if (body.ok && body.turn.campaignId === campaignId) storedRequest = body.turn.request;
      } catch {
        storedRequest = null;
      }
      if (storedRequest !== null) {
        if (
          storedRequest.regenerateTargetRequestId !== targetNode.requestId ||
          storedRequest.expectedHeadRequestId !== expectedHeadRequestId
        ) {
          return {
            status: 409,
            body: {
              error: ROUTE_ERROR_CODES.requestMismatch,
              message: "This request id was used for a different request.",
            },
          };
        }
        return this.replayLookup(campaignId, requestId, committedNode.requestHash, progress);
      }
    }
    return null;
  }

  // Maps a rejected job creation to its route response. The pre-flight check
  // and the create call share this mapping so both report the same error.
  private jobCapacityResult(rejected: Extract<CreateJobResult, { ok: false }>): RouteResult {
    if (rejected.code === ROUTE_ERROR_CODES.jobRunning) {
      return {
        status: 409,
        body: { error: ROUTE_ERROR_CODES.jobRunning, jobId: rejected.activeJobId },
      };
    }
    return {
      status: 429,
      body: { error: ROUTE_ERROR_CODES.busy, message: "Too many jobs. Try again after a job expires." },
    };
  }

  // Pre-flight capacity check before the inflight marker is written. The create
  // call still enforces capacity under races, but a marker must never be
  // written for a job that cannot start.
  private preflightJobCapacity(campaignId: string, jobId: string): RouteResult | null {
    const rejected = this.jobs.checkCreateCapacity(campaignId, jobId);
    return rejected ? this.jobCapacityResult(rejected) : null;
  }

  // Shared prologue for job-backed turns (regenerate, opening, act, roll, and
  // back off). It mints identities, checks job capacity before writing the
  // inflight marker (and before any regenerate head rewind), stores the marker,
  // and creates the in-memory job. createTurnJob still enforces capacity if
  // another campaign fills the last slots during the marker write; on that
  // rejection the marker and original head are restored.
  private async beginTurn(input: {
    campaignId: string;
    requestId: string;
    requestHash: string;
    seed: string | null;
    progress: Progress | null;
    progressRecord: CapabilityDocumentRecord | null;
    versionKey?: string;
    identityFailureMessage: string;
    storeFailureMessage: string;
    regenerateTargetId?: string;
    rewindHeadId?: string;
    restoreHeadTurnId?: string | null;
    initialPhase: TurnJobPhase;
    initialRoll?: JobRollView;
    makeContext: (parts: {
      jobId: string;
      turnId: string;
      rngKey: string;
      startedAt: string;
    }) => Omit<ModelJobContext, "jobId" | "turnId" | "rngKey" | "requestedAt">;
    onStarted: () => void;
  }): Promise<RouteResult> {
    const { campaignId, requestId, requestHash, seed } = input;
    const turnId = `${TURN_ID_PREFIX}${this.uuid()}`;
    const jobId = this.uuid();
    if (!isValidTurnId(turnId) || !REQUEST_ID_PATTERN.test(jobId) || !seed) {
      return {
        status: 500,
        body: { error: ROUTE_ERROR_CODES.internal, message: input.identityFailureMessage },
      };
    }
    const capacityFailure = this.preflightJobCapacity(campaignId, jobId);
    if (capacityFailure) return capacityFailure;
    const rngKey = input.versionKey ?? deriveRngKey(seed, turnId);
    const startedAt = this.now();
    const contextFields = input.makeContext({ jobId, turnId, rngKey, startedAt });
    const inflight: ProgressInflight = {
      requestId,
      requestHash,
      turnId,
      kind: contextFields.kind,
      parentId: contextFields.parentId,
      guardHeadTurnId: contextFields.guardHeadTurnId,
      regenerateTargetId: input.regenerateTargetId ?? null,
      startedAt,
    };
    const inflightFailure = await this.storeInflight(
      campaignId,
      input.progress,
      input.progressRecord,
      inflight,
      startedAt,
      input.storeFailureMessage,
      input.rewindHeadId,
    );
    if (inflightFailure) return inflightFailure;

    const context: ModelJobContext = {
      ...contextFields,
      jobId,
      turnId,
      rngKey,
      requestedAt: startedAt,
    };
    const created = this.jobs.createTurnJob({
      jobId,
      campaignId,
      requestId,
      requestHash,
      turnId,
      kind: contextFields.kind,
      initialPhase: input.initialPhase,
      ...(input.initialRoll !== undefined ? { initialRoll: input.initialRoll } : {}),
      execute: (signal) => this.runModelJob(context, signal),
    });
    if (!created.ok) {
      await clearInflightForRequest(this.store, campaignId, requestId, this.now, input.restoreHeadTurnId);
      return this.jobCapacityResult(created);
    }
    input.onStarted();
    return { status: 202, body: { jobId, turnId, requestId } };
  }

  private async admitRegenerate(
    campaignId: string,
    requestId: string,
    targetTurnId: string,
    expectedHeadRequestId: string,
  ): Promise<RouteResult> {
    const base = await this.loadAdmissionBase(campaignId);
    if (!base.ok) return base.result;
    const { campaign, read, recovery, progress } = base;
    if (!progress) {
      return {
        status: 404,
        body: { error: ROUTE_ERROR_CODES.notFound, message: "The regenerate target turn was not found." },
      };
    }
    const replay = await this.replayRegenerateBeforeTarget({
      campaignId,
      requestId,
      targetTurnId,
      expectedHeadRequestId,
      progress,
    });
    if (replay) return replay;
    const targetNode = progress.nodes.find((entry) => entry.turnId === targetTurnId);
    if (!targetNode) {
      return {
        status: 404,
        body: { error: ROUTE_ERROR_CODES.notFound, message: "The regenerate target turn was not found." },
      };
    }
    if (targetNode.kind === "correction") {
      return {
        status: 409,
        body: {
          error: ROUTE_ERROR_CODES.regenerateCorrection,
          message: "A correction turn cannot be regenerated.",
        },
      };
    }
    if (targetNode.lost === true) {
      return {
        status: 409,
        body: { error: ROUTE_ERROR_CODES.regenerateLost, message: "The regenerate target turn was lost." },
      };
    }
    const targetRead = await this.store.readTurn(targetTurnId);
    if (!targetRead.ok) {
      if (targetRead.reason === "not_found") {
        return {
          status: 409,
          body: {
            error: ROUTE_ERROR_CODES.regenerateLost,
            message: "The regenerate target turn could not be loaded.",
          },
        };
      }
      return unsupportedCampaign(targetRead.reason);
    }
    const targetTurn = targetRead.turn;
    const built = this.buildRegenerateTuple({
      campaignId,
      targetTurn,
      targetNode,
      progress,
      expectedHeadRequestId,
    });
    if (!built.ok) {
      return {
        status: 500,
        body: {
          error: ROUTE_ERROR_CODES.storedInvalid,
          message: "The regenerate target turn does not match progress.",
        },
      };
    }
    const requestTuple = built.tuple;
    const requestHash = requestHashForTuple(requestTuple);

    const active = this.jobs.activeJobForCampaign(campaignId);
    if (active) {
      return { status: 409, body: { error: ROUTE_ERROR_CODES.jobRunning, jobId: active } };
    }

    const headResult = this.headNodeFor(progress);
    if (!headResult.ok) {
      if (progress.headTurnId === null) {
        return {
          status: 409,
          body: {
            error: ROUTE_ERROR_CODES.headConflict,
            message: "The campaign head changed. Refresh and try again.",
            headTurnId: null,
            headRequestId: null,
          },
        };
      }
      return headResult.result;
    }
    const headNode = headResult.node;
    if (expectedHeadRequestId !== headNode.requestId) {
      return this.headConflict(headNode);
    }
    if (targetCheckWasRevealed(progress.nodes, targetNode)) {
      return {
        status: 409,
        body: {
          error: ROUTE_ERROR_CODES.regenerateRevealed,
          message: "A version of this turn already revealed its check result.",
        },
      };
    }

    const rngKey = targetNode.versionKey;
    let parentId: string | null;
    let guardHeadTurnId: string | null;
    let rewindHeadId: string;
    let parentSnapshot: WorldSnapshot;
    let pathNodes: ProgressNode[];
    let storyPoint: number;
    let rulesVersion: number;
    let action: { kind: TurnActActionKind; text: string } | null;
    let parentChapterReplanPressureId: string | null = null;
    if (targetNode.kind === "opening") {
      parentId = null;
      guardHeadTurnId = targetNode.turnId;
      rewindHeadId = targetNode.turnId;
      rulesVersion = targetTurn.rulesVersion;
      parentSnapshot = createEmptyWorldSnapshot({ rngKey, storyPoint: 1, rulesVersion });
      pathNodes = [];
      storyPoint = 1;
      action = null;
    } else {
      parentId = built.parentId;
      if (parentId === null) {
        return {
          status: 500,
          body: {
            error: ROUTE_ERROR_CODES.storedInvalid,
            message: "The regenerate target has no parent turn.",
          },
        };
      }
      const parentRead = await this.store.readTurn(parentId);
      if (!parentRead.ok) {
        if (parentRead.reason !== "not_found") return unsupportedCampaign(parentRead.reason);
        return {
          status: 409,
          body: {
            error: ROUTE_ERROR_CODES.regenerateLost,
            message: "The parent turn for this regenerate target could not be loaded.",
          },
        };
      }
      if (parentRead.turn.campaignId !== campaignId) {
        return {
          status: 409,
          body: {
            error: ROUTE_ERROR_CODES.regenerateLost,
            message: "The parent turn for this regenerate target could not be loaded.",
          },
        };
      }
      guardHeadTurnId = parentId;
      rewindHeadId = parentId;
      parentSnapshot = parentRead.turn.stateAfter;
      pathNodes = pathNodesFromHead(progress, parentId);
      if (targetNode.kind === "roll" || targetNode.kind === "back_off") {
        const chapterPressure = await this.chapterReplanPressureIdForAncestor(
          campaignId,
          pathNodes,
          parentId,
          parentRead.turn,
        );
        if (!chapterPressure.ok) return chapterPressure.result;
        parentChapterReplanPressureId = chapterPressure.pressureId;
      } else {
        parentChapterReplanPressureId = null;
      }
      storyPoint = targetNode.storyPoint;
      rulesVersion = targetTurn.rulesVersion;
      action =
        targetTurn.request.kind === "act"
          ? { kind: targetTurn.request.action.kind, text: targetTurn.request.action.text }
          : null;
    }

    const resolved = await resolveNarratorModel(this.languageModels, this.logger, campaign);
    if (!resolved.ok) return resolved.result;
    const resolvedRecords = await resolveRoleModel(
      this.languageModels,
      this.logger,
      {
        role: "Records",
        connectionId: campaign.recordsConnectionId,
        narratorConnectionId: campaign.narratorConnectionId,
        logLabel: `campaign ${campaign.id}`,
      },
      resolved.model,
    );
    if (!resolvedRecords.ok) return resolvedRecords.result;
    const persisted = await this.persistFirstMutation(campaign, read);
    if (!persisted.ok) return persisted.result;
    const settingsSnapshot = settingsSnapshotOf(persisted.campaign);

    const kind = targetNode.kind;
    const regeneration: RegenerationPolicy = {
      ...(kind === "act"
        ? {
            copiedCheck: copiedCheckForTarget(targetTurn),
            copiedActRoll: copiedActRollForTarget(targetTurn),
          }
        : {}),
      storedMove: copiedMoveForTarget(targetTurn),
      storedDirection: copiedDirectionForTarget(targetTurn),
      ...(kind === "act"
        ? {
            copiedChapterReplan: copiedChapterReplanForTarget(targetTurn),
            copiedPlanOutputExhaustedAct: targetTurn.stateAfter.plan.planOutputExhaustedAct,
          }
        : {}),
    };
    const openingCopy: OpeningCopiedPlan | undefined =
      kind === "opening"
        ? {
            plan: copiedOpeningPlanForTarget(targetTurn) as WorldPlan,
            pressureCreate: copiedOpeningPressureForTarget(targetTurn),
          }
        : undefined;
    const initialRoll =
      regeneration.copiedActRoll != null
        ? jobRollView(regeneration.copiedActRoll.offer, regeneration.copiedActRoll.roll, "instant")
        : undefined;
    return this.beginTurn({
      campaignId,
      requestId,
      requestHash,
      seed: settingsSnapshot.seed,
      progress,
      progressRecord: recovery.record,
      versionKey: rngKey,
      identityFailureMessage: "Could not create the turn identity.",
      storeFailureMessage: "Could not store the turn marker.",
      regenerateTargetId: targetNode.turnId,
      rewindHeadId,
      restoreHeadTurnId: headNode.turnId,
      initialPhase: "writing",
      ...(initialRoll !== undefined ? { initialRoll } : {}),
      makeContext: () => ({
        campaignId,
        requestId,
        requestHash,
        requestTuple,
        storyPoint,
        rulesVersion,
        parentId,
        guardHeadTurnId,
        campaign: settingsSnapshot,
        model: resolved.model,
        recordsModel: resolvedRecords.model,
        planModel: null,
        kind,
        parentSnapshot,
        parentChapterReplanPressureId,
        action,
        pathNodes,
        regeneration,
        ...(openingCopy !== undefined ? { openingCopy } : {}),
      }),
      onStarted: () => {
        this.logger.info("Tavola %s regenerate started for campaign %s", kind, campaignId);
      },
    });
  }

  private async loadAdmissionBase(campaignId: string): Promise<
    | {
        ok: true;
        campaign: Campaign;
        read: Extract<CampaignRecordRead, { ok: true }>;
        recovery: Awaited<ReturnType<typeof recoverCampaignProgress>> & { ok: true };
        progress: Progress | null;
      }
    | { ok: false; result: RouteResult }
  > {
    const read = await this.store.readCampaignRecord(campaignId);
    if (!read.ok) {
      if (read.reason === "not_found") {
        return {
          ok: false,
          result: {
            status: 404,
            body: { error: ROUTE_ERROR_CODES.notFound, message: "Campaign not found." },
          },
        };
      }
      return {
        ok: false,
        result: unsupportedCampaign(
          await worstUnsupportedCampaignReason(this.store, campaignId, read.reason),
        ),
      };
    }
    if (read.campaign.lifecycle === "importing") {
      return {
        ok: false,
        result: {
          status: 409,
          body: { error: ROUTE_ERROR_CODES.notReady, message: "This campaign is not ready to start." },
        },
      };
    }
    const campaign = read.campaign;

    const recovery = await recoverCampaignProgress(this.store, this.jobs, campaign, this.now);
    if (!recovery.ok) {
      if (recovery.reason === "unsupported") {
        return { ok: false, result: unsupportedCampaign(recovery.kind) };
      }
      if (recovery.reason === "invalid_progress") {
        return {
          ok: false,
          result: {
            status: 500,
            body: {
              error: ROUTE_ERROR_CODES.storedInvalid,
              message: "The stored progress document is not valid.",
            },
          },
        };
      }
      return {
        ok: false,
        result: {
          status: 409,
          body: { error: ROUTE_ERROR_CODES.conflict, message: "The campaign changed. Try again." },
        },
      };
    }
    return { ok: true, campaign, read, recovery, progress: recovery.progress };
  }

  private async admit(
    campaignId: string,
    requestId: string,
    requestTuple: TurnRequestTuple,
    requestHash: string,
  ): Promise<RouteResult> {
    const base = await this.loadAdmissionBase(campaignId);
    if (!base.ok) return base.result;
    const { campaign, read, recovery, progress } = base;

    const replay = await this.replayLookup(campaignId, requestId, requestHash, progress);
    if (replay) return replay;

    const active = this.jobs.activeJobForCampaign(campaignId);
    if (active) {
      return { status: 409, body: { error: ROUTE_ERROR_CODES.jobRunning, jobId: active } };
    }

    if (requestTuple.kind === "opening") {
      return this.admitOpening(
        campaignId,
        requestId,
        requestTuple,
        requestHash,
        campaign,
        read,
        recovery,
        progress,
      );
    }
    if (requestTuple.kind === "act" || requestTuple.kind === "roll" || requestTuple.kind === "back_off") {
      return this.admitModelTurn(
        campaignId,
        requestId,
        requestTuple,
        requestHash,
        campaign,
        read,
        recovery,
        progress,
      );
    }
    return this.admitCorrection(
      campaignId,
      requestId,
      requestTuple,
      requestHash,
      campaign,
      read,
      recovery,
      progress,
    );
  }

  private async replayLookup(
    campaignId: string,
    requestId: string,
    requestHash: string,
    progress: Progress | null,
  ): Promise<RouteResult | null> {
    const existingJob: TurnJobLookup | null = this.jobs.findTurnJobByRequest(campaignId, requestId);
    if (existingJob && (existingJob.status === "running" || existingJob.status === "committing")) {
      if (existingJob.requestHash !== requestHash) {
        return {
          status: 409,
          body: {
            error: ROUTE_ERROR_CODES.requestMismatch,
            message: "This request id was used for a different request.",
          },
        };
      }
      return {
        status: 202,
        body: { jobId: existingJob.jobId, turnId: existingJob.turnId, requestId },
      };
    }

    // A durable Progress node wins over an in-memory terminal job. The write
    // may have landed even when the commit job could not verify it.
    const committedNode = progress?.nodes.find((node) => node.requestId === requestId);
    if (committedNode) {
      if (committedNode.requestHash !== requestHash) {
        return {
          status: 409,
          body: {
            error: ROUTE_ERROR_CODES.requestMismatch,
            message: "This request id was used for a different request.",
          },
        };
      }
      // A lost node's Turn body is gone, so there is no result to point at.
      if (committedNode.lost === true) {
        return {
          status: 409,
          body: { error: ROUTE_ERROR_CODES.turnLost, message: "The stored turn for this request was lost." },
        };
      }
      // The node is indexed, but its body may have been removed. Read it by its
      // known id (never list) before reporting it as committed.
      let body;
      try {
        body = await this.store.readTurn(committedNode.turnId);
      } catch {
        return {
          status: 500,
          body: { error: ROUTE_ERROR_CODES.internal, message: "The stored turn could not be checked." },
        };
      }
      if (!body.ok && body.reason === "not_found") {
        return {
          status: 409,
          body: { error: ROUTE_ERROR_CODES.turnLost, message: "The stored turn for this request was lost." },
        };
      }
      if (!body.ok) return unsupportedCampaign(body.reason);
      if (body.turn.campaignId !== campaignId) {
        return {
          status: 500,
          body: { error: ROUTE_ERROR_CODES.storedInvalid, message: "The stored turn document is not valid." },
        };
      }
      return { status: 200, body: { status: "committed", turnId: committedNode.turnId } };
    }

    // An unverified job is not a result. Progress decides the replay: a landed
    // node is committed above, and a missing one is interrupted after recovery.
    if (existingJob && existingJob.error?.code !== FAILURE_CODES.publicationUnverified) {
      if (existingJob.requestHash !== requestHash) {
        return {
          status: 409,
          body: {
            error: ROUTE_ERROR_CODES.requestMismatch,
            message: "This request id was used for a different request.",
          },
        };
      }
      if (existingJob.status === "committed") {
        return {
          status: 200,
          body: { status: "committed", turnId: existingJob.committedTurnId ?? existingJob.turnId },
        };
      }
      if (existingJob.error?.code === FAILURE_CODES.interrupted) {
        return {
          status: 409,
          body: {
            error: ROUTE_ERROR_CODES.interrupted,
            message: "This request was interrupted before it finished. Start a new request.",
          },
        };
      }
      return {
        status: 200,
        body: {
          status: existingJob.status,
          jobId: existingJob.jobId,
          requestId,
          ...(existingJob.error ? { error: existingJob.error } : {}),
        },
      };
    }

    if (progress?.inflight && progress.inflight.requestId === requestId) {
      if (progress.inflight.requestHash !== requestHash) {
        return {
          status: 409,
          body: {
            error: ROUTE_ERROR_CODES.requestMismatch,
            message: "This request id was used for a different request.",
          },
        };
      }
      return {
        status: 409,
        body: {
          error: ROUTE_ERROR_CODES.interrupted,
          message: "This request was interrupted before it finished. Start a new request.",
        },
      };
    }

    const interrupted = progress?.interrupted.find((entry) => entry.requestId === requestId);
    if (interrupted) {
      if (interrupted.requestHash !== requestHash) {
        return {
          status: 409,
          body: {
            error: ROUTE_ERROR_CODES.requestMismatch,
            message: "This request id was used for a different request.",
          },
        };
      }
      return {
        status: 409,
        body: {
          error: ROUTE_ERROR_CODES.interrupted,
          message: "This request was interrupted before it finished. Start a new request.",
        },
      };
    }
    return null;
  }

  private async persistFirstMutation(
    campaign: Campaign,
    read: Extract<CampaignRecordRead, { ok: true }>,
  ): Promise<{ ok: true; campaign: Campaign } | { ok: false; result: RouteResult }> {
    if (!read.needsPersist && campaign.seed !== null) return { ok: true, campaign };
    const mutationNow = this.now();
    const prepared = prepareCampaignFirstMutation(campaign, this.nextSeed(), mutationNow);
    const validated = validateCampaignDocument(prepared);
    if (!validated.ok) {
      return {
        ok: false,
        result: {
          status: 500,
          body: { error: ROUTE_ERROR_CODES.internal, message: "Could not prepare the campaign document." },
        },
      };
    }
    let saved;
    try {
      saved = await this.store.updateCampaign(validated.value, read.record.revision, mutationNow);
    } catch {
      saved = null;
    }
    if (!saved) {
      const latest = await this.store.readCampaignRecord(campaign.id);
      return {
        ok: false,
        result: {
          status: 409,
          body: {
            error: ROUTE_ERROR_CODES.conflict,
            currentRevision: latest.ok ? latest.record.revision : read.record.revision,
          },
        },
      };
    }
    return { ok: true, campaign: validated.value };
  }

  private async storeInflight(
    campaignId: string,
    progress: Progress | null,
    record: CapabilityDocumentRecord | null,
    inflight: ProgressInflight,
    startedAt: string,
    failureMessage: string,
    rewindHeadId?: string,
  ): Promise<RouteResult | null> {
    try {
      if (!progress || !record) {
        const newProgress: Progress = {
          schemaVersion: PROGRESS_SCHEMA_VERSION,
          campaignId,
          headTurnId: null,
          nodes: [],
          inflight,
          interrupted: [],
          turnLost: null,
          turnAnnotations: [],
          lines: [],
          activeLineId: null,
        };
        await this.store.createProgress(newProgress, startedAt);
      } else {
        const updated: Progress = {
          ...progress,
          inflight,
          ...(inflight.kind === "opening" ? { openingFailure: undefined } : {}),
          ...(rewindHeadId !== undefined ? { headTurnId: rewindHeadId } : {}),
        };
        const saved = await this.store.updateProgress(updated, record.revision, startedAt);
        if (!saved) {
          const latest = await this.store.readProgress(campaignId);
          return {
            status: 409,
            body: {
              error: ROUTE_ERROR_CODES.conflict,
              currentRevision: latest.ok && latest.record ? latest.record.revision : undefined,
            },
          };
        }
      }
    } catch {
      return { status: 500, body: { error: ROUTE_ERROR_CODES.internal, message: failureMessage } };
    }
    return null;
  }

  // The one Replan gate for a fresh act, shared by admission and execution.
  // Returns the trigger when the Replan runs, null when a gate condition skips
  // it. An unknown rules version never runs a Replan.
  private replanTriggerFor(
    plan: WorldPlan,
    storyPoint: number,
    rules: RulesTable | null,
  ): ReplanTrigger | null {
    if (!rules) return null;
    const eligibility = deriveReplanEligibility(plan);
    if (!eligibility.eligible) return null;
    if (eligibility.trigger === "cold" && isColdReplanPaused(plan)) return null;
    if (isReplanGapSkip(plan.lastReplanAttemptStoryPoint, storyPoint, rules)) return null;
    return eligibility.trigger;
  }

  private initialPhaseFor(
    kind: TurnJobKind,
    parentSnapshot: WorldSnapshot,
    storyPoint: number,
    rulesVersion: number,
  ): TurnJobPhase {
    if (kind === "opening") return "planning";
    if (kind === "act") {
      const trigger = this.replanTriggerFor(parentSnapshot.plan, storyPoint, rulesForVersion(rulesVersion));
      return trigger !== null ? "planning" : "deciding";
    }
    return "writing";
  }

  private async admitOpening(
    campaignId: string,
    requestId: string,
    requestTuple: TurnOpeningRequestTuple,
    requestHash: string,
    campaign: Campaign,
    read: Extract<CampaignRecordRead, { ok: true }>,
    recovery: { record: CapabilityDocumentRecord | null; progress: Progress | null },
    progress: Progress | null,
  ): Promise<RouteResult> {
    if (progress && progress.headTurnId !== null) {
      return {
        status: 409,
        body: {
          error: ROUTE_ERROR_CODES.notDraft,
          message: "This campaign already has a committed opening. Start a new turn instead.",
        },
      };
    }
    const pitch = validatePitchForOpening(campaign);
    if (!pitch.ok) {
      return {
        status: 409,
        body: {
          error: ROUTE_ERROR_CODES.pitchRequired,
          message: "An opening needs a saved, non-empty Story pitch.",
        },
      };
    }

    const resolved = await resolveNarratorModel(this.languageModels, this.logger, campaign);
    if (!resolved.ok) return resolved.result;
    const resolvedRecords = await resolveRoleModel(
      this.languageModels,
      this.logger,
      {
        role: "Records",
        connectionId: campaign.recordsConnectionId,
        narratorConnectionId: campaign.narratorConnectionId,
        logLabel: `campaign ${campaign.id}`,
      },
      resolved.model,
    );
    if (!resolvedRecords.ok) return resolvedRecords.result;
    const resolvedPlanning = await resolveRoleModel(
      this.languageModels,
      this.logger,
      {
        role: "Planning",
        connectionId: campaign.planConnectionId,
        narratorConnectionId: campaign.narratorConnectionId,
        logLabel: `campaign ${campaign.id}`,
      },
      resolved.model,
    );
    if (!resolvedPlanning.ok) return resolvedPlanning.result;
    const persisted = await this.persistFirstMutation(campaign, read);
    if (!persisted.ok) return persisted.result;
    const settingsSnapshot = settingsSnapshotOf(persisted.campaign);

    const guardHeadTurnId = progress?.headTurnId ?? null;
    return this.beginTurn({
      campaignId,
      requestId,
      requestHash,
      seed: settingsSnapshot.seed,
      progress,
      progressRecord: recovery.record,
      identityFailureMessage: "Could not create the opening identity.",
      storeFailureMessage: "Could not store the opening marker.",
      initialPhase: "planning",
      makeContext: ({ rngKey }) => ({
        campaignId,
        requestId,
        requestHash,
        requestTuple,
        storyPoint: 1,
        rulesVersion: RULES_VERSION,
        parentId: null,
        guardHeadTurnId,
        campaign: settingsSnapshot,
        model: resolved.model,
        recordsModel: resolvedRecords.model,
        planModel: resolvedPlanning.model,
        kind: "opening",
        parentSnapshot: createEmptyWorldSnapshot({ rngKey, storyPoint: 1, rulesVersion: RULES_VERSION }),
        parentChapterReplanPressureId: null,
        action: null,
        pathNodes: [],
      }),
      onStarted: () => {
        this.logger.info("Tavola opening started for campaign %s", campaignId);
      },
    });
  }

  private headNodeFor(
    progress: Progress | null,
  ): { ok: true; node: ProgressNode } | { ok: false; result: RouteResult } {
    if (!progress || progress.headTurnId === null) {
      return {
        ok: false,
        result: {
          status: 409,
          body: { error: ROUTE_ERROR_CODES.noOpening, message: "Start the opening before playing a turn." },
        },
      };
    }
    const node = progress.nodes.find((entry) => entry.turnId === progress.headTurnId);
    if (!node) {
      return {
        ok: false,
        result: {
          status: 500,
          body: {
            error: ROUTE_ERROR_CODES.storedInvalid,
            message: "The stored progress document is not valid.",
          },
        },
      };
    }
    return { ok: true, node };
  }

  private headConflict(headNode: ProgressNode): RouteResult {
    return {
      status: 409,
      body: {
        error: ROUTE_ERROR_CODES.headConflict,
        message: "The campaign head changed. Refresh and try again.",
        headTurnId: headNode.turnId,
        headRequestId: headNode.requestId,
      },
    };
  }

  // Roll and Back off read the chapter-Replan-created pressure id from the
  // nearest non-correction ancestor. A correction keeps the pending check and
  // clears its own chapter Replan copy, so skipping corrections keeps the guard
  // through any correction chain. A direct parent resolves to the same Turn.
  // A failed or mismatched ancestor read fails closed so the guard cannot drop.
  private async chapterReplanPressureIdForAncestor(
    campaignId: string,
    pathNodes: readonly ProgressNode[],
    parentId: string,
    knownParent: TurnDocument,
  ): Promise<{ ok: true; pressureId: string | null } | { ok: false; result: RouteResult }> {
    const ancestor = skipAncestor(pathNodes, parentId);
    if (ancestor === null) return { ok: true, pressureId: null };
    let ancestorTurn: TurnDocument;
    if (ancestor.turnId === knownParent.id) {
      if (knownParent.campaignId !== campaignId) {
        return {
          ok: false,
          result: {
            status: 500,
            body: {
              error: ROUTE_ERROR_CODES.storedInvalid,
              message: "The ancestor turn document is not valid.",
            },
          },
        };
      }
      ancestorTurn = knownParent;
    } else {
      let read;
      try {
        read = await this.store.readTurn(ancestor.turnId);
      } catch {
        return {
          ok: false,
          result: {
            status: 500,
            body: { error: ROUTE_ERROR_CODES.internal, message: "The stored turn could not be checked." },
          },
        };
      }
      if (!read.ok) {
        if (read.reason !== "not_found") return { ok: false, result: unsupportedCampaign(read.reason) };
        return {
          ok: false,
          result: {
            status: 500,
            body: {
              error: ROUTE_ERROR_CODES.storedInvalid,
              message: "The ancestor turn document is not valid.",
            },
          },
        };
      }
      if (read.turn.campaignId !== campaignId) {
        return {
          ok: false,
          result: {
            status: 500,
            body: {
              error: ROUTE_ERROR_CODES.storedInvalid,
              message: "The ancestor turn document is not valid.",
            },
          },
        };
      }
      ancestorTurn = read.turn;
    }
    return { ok: true, pressureId: ancestorTurn.chapterReplanCopy?.pressureCreate?.id ?? null };
  }

  private async loadHeadTurn(
    campaignId: string,
    headNode: ProgressNode,
  ): Promise<{ ok: true; turn: TurnDocument } | { ok: false; result: RouteResult }> {
    const read = await this.store.readTurn(headNode.turnId);
    if (!read.ok) {
      if (read.reason !== "not_found") return { ok: false, result: unsupportedCampaign(read.reason) };
      return {
        ok: false,
        result: {
          status: 500,
          body: { error: ROUTE_ERROR_CODES.storedInvalid, message: "The head turn document is not valid." },
        },
      };
    }
    if (read.turn.campaignId !== campaignId) {
      return {
        ok: false,
        result: {
          status: 500,
          body: { error: ROUTE_ERROR_CODES.storedInvalid, message: "The head turn document is not valid." },
        },
      };
    }
    return { ok: true, turn: read.turn };
  }

  private async admitModelTurn(
    campaignId: string,
    requestId: string,
    requestTuple: TurnActRequestTuple | TurnRollRequestTuple | TurnBackOffRequestTuple,
    requestHash: string,
    campaign: Campaign,
    read: Extract<CampaignRecordRead, { ok: true }>,
    recovery: { record: CapabilityDocumentRecord | null; progress: Progress | null },
    progress: Progress | null,
  ): Promise<RouteResult> {
    const headResult = this.headNodeFor(progress);
    if (!headResult.ok) return headResult.result;
    const headNode = headResult.node;
    if (requestTuple.expectedHeadRequestId !== headNode.requestId) {
      return this.headConflict(headNode);
    }
    const headTurnResult = await this.loadHeadTurn(campaignId, headNode);
    if (!headTurnResult.ok) return headTurnResult.result;
    const headTurn = headTurnResult.turn;
    if (!progress) {
      return {
        status: 409,
        body: { error: ROUTE_ERROR_CODES.noOpening, message: "Start the opening before playing a turn." },
      };
    }
    const pendingCheck = headTurn.stateAfter.pendingCheck;
    if (requestTuple.kind === "act") {
      if (pendingCheck !== null) {
        return {
          status: 409,
          body: {
            error: ROUTE_ERROR_CODES.checkPending,
            message: "Resolve the pending check before playing another action.",
            checkId: pendingCheck.id,
          },
        };
      }
    } else if (pendingCheck === null || pendingCheck.id !== requestTuple.checkId) {
      return {
        status: 409,
        body: {
          error: ROUTE_ERROR_CODES.checkNotPending,
          message: "The requested check is not pending on the current head.",
        },
      };
    } else if (requestTuple.kind === "back_off" && pendingCheck.offer.backOff === "none") {
      return {
        status: 409,
        body: {
          error: ROUTE_ERROR_CODES.backOffNotAllowed,
          message: "This check cannot be avoided. Roll to resolve it.",
        },
      };
    }

    const kind = requestTuple.kind;
    const storyPoint = headTurn.stateAfter.storyPoint + 1;
    const rulesVersion = headTurn.stateAfter.rulesVersion;
    const initialPhase = this.initialPhaseFor(kind, headTurn.stateAfter, storyPoint, rulesVersion);
    const pathNodes = pathNodesFromHead(progress, headNode.turnId);
    let parentChapterReplanPressureId: string | null = null;
    if (kind === "roll" || kind === "back_off") {
      const chapterPressure = await this.chapterReplanPressureIdForAncestor(
        campaignId,
        pathNodes,
        headNode.turnId,
        headTurn,
      );
      if (!chapterPressure.ok) return chapterPressure.result;
      parentChapterReplanPressureId = chapterPressure.pressureId;
    }

    const resolved = await resolveNarratorModel(this.languageModels, this.logger, campaign);
    if (!resolved.ok) return resolved.result;
    const resolvedRecords = await resolveRoleModel(
      this.languageModels,
      this.logger,
      {
        role: "Records",
        connectionId: campaign.recordsConnectionId,
        narratorConnectionId: campaign.narratorConnectionId,
        logLabel: `campaign ${campaign.id}`,
      },
      resolved.model,
    );
    if (!resolvedRecords.ok) return resolvedRecords.result;
    let planModel: CapabilityResolvedLanguageModel | null = null;
    if (initialPhase === "planning") {
      const resolvedPlanning = await resolveRoleModel(
        this.languageModels,
        this.logger,
        {
          role: "Planning",
          connectionId: campaign.planConnectionId,
          narratorConnectionId: campaign.narratorConnectionId,
          logLabel: `campaign ${campaign.id}`,
        },
        resolved.model,
      );
      if (!resolvedPlanning.ok) return resolvedPlanning.result;
      planModel = resolvedPlanning.model;
    }
    const persisted = await this.persistFirstMutation(campaign, read);
    if (!persisted.ok) return persisted.result;
    const settingsSnapshot = settingsSnapshotOf(persisted.campaign);

    const guardHeadTurnId = headNode.turnId;
    const initialRoll =
      kind === "roll" && pendingCheck !== null
        ? jobRollView(
            pendingCheck.offer,
            {
              checkId: pendingCheck.id,
              dice: [...pendingCheck.result.dice],
              total: pendingCheck.result.total,
              band: pendingCheck.result.band,
            },
            "paused",
          )
        : undefined;
    return this.beginTurn({
      campaignId,
      requestId,
      requestHash,
      seed: settingsSnapshot.seed,
      progress,
      progressRecord: recovery.record,
      identityFailureMessage: "Could not create the turn identity.",
      storeFailureMessage: "Could not store the turn marker.",
      initialPhase,
      ...(initialRoll !== undefined ? { initialRoll } : {}),
      makeContext: () => ({
        campaignId,
        requestId,
        requestHash,
        requestTuple,
        storyPoint,
        rulesVersion,
        parentId: headNode.turnId,
        guardHeadTurnId,
        campaign: settingsSnapshot,
        model: resolved.model,
        recordsModel: resolvedRecords.model,
        planModel,
        kind,
        parentSnapshot: headTurn.stateAfter,
        parentChapterReplanPressureId,
        action: requestTuple.kind === "act" ? requestTuple.action : null,
        pathNodes,
      }),
      onStarted: () => {
        this.logger.info("Tavola %s started for campaign %s", kind, campaignId);
      },
    });
  }

  private async admitCorrection(
    campaignId: string,
    requestId: string,
    requestTuple: TurnCorrectionRequestTuple,
    requestHash: string,
    campaign: Campaign,
    read: Extract<CampaignRecordRead, { ok: true }>,
    recovery: { record: CapabilityDocumentRecord | null; progress: Progress | null },
    progress: Progress | null,
  ): Promise<RouteResult> {
    const headResult = this.headNodeFor(progress);
    if (!headResult.ok) return headResult.result;
    const headNode = headResult.node;
    if (requestTuple.expectedHeadRequestId !== headNode.requestId) {
      return this.headConflict(headNode);
    }
    const headTurnResult = await this.loadHeadTurn(campaignId, headNode);
    if (!headTurnResult.ok) return headTurnResult.result;
    const headTurn = headTurnResult.turn;
    if (!progress) {
      return {
        status: 409,
        body: { error: ROUTE_ERROR_CODES.noOpening, message: "Start the opening before playing a turn." },
      };
    }

    const applied = applyCorrection(headTurn.stateAfter, requestTuple.edits);
    if (!applied.ok) return invalidInput(applied.errors);
    // Trim first so a closing correction near the budget can still commit. The
    // edited records are protected, so a trim never overwrites the edit. If the
    // trim cannot fit, the closing exception below decides.
    const fitted = fitSnapshotToBudget(
      applied.snapshot,
      snapshotBudgetCharacters(applied.snapshot.rulesVersion),
      recordIdsIn(requestTuple.edits),
    );
    const correctedSnapshot = fitted.ok ? fitted.snapshot : applied.snapshot;

    const turnId = `${TURN_ID_PREFIX}${this.uuid()}`;
    if (!isValidTurnId(turnId)) {
      return {
        status: 500,
        body: { error: ROUTE_ERROR_CODES.internal, message: "Could not create the turn identity." },
      };
    }
    const createdAt = this.now();
    const recap = headTurn.response.recap;
    const turn: TurnDocument = {
      schemaVersion: TURN_SCHEMA_VERSION,
      id: turnId,
      campaignId,
      parentId: headNode.turnId,
      kind: "correction",
      requestId,
      requestHash,
      request: requestTuple,
      storyPoint: correctedSnapshot.storyPoint,
      rulesVersion: correctedSnapshot.rulesVersion,
      response: {
        prose: "",
        recap,
        suggestions: [],
      },
      roll: null,
      backOff: null,
      move: null,
      operations: {
        npcs: [],
        quests: [],
        facts: [],
        pressures: [],
        threads: { advanced: [], closed: [] },
      },
      notices: boundNotices([makeNotice(NOTICE_CODES.correctionApplied, "", "Player correction applied.")]),
      model: null,
      records: null,
      checkDecision: null,
      planCall: null,
      push: null,
      direction: null,
      chapterEnd: null,
      chapterCard: null,
      chapterReplanCopy: null,
      timing: {
        requestedAt: createdAt,
        startedAt: null,
        proseReadyAt: null,
      },
      stateAfter: correctedSnapshot,
      createdAt,
    };

    const budget = checkCorrectionCommitBudget({
      turn,
      snapshot: correctedSnapshot,
      parentSnapshot: headTurn.stateAfter,
      onlyClosesRecords: applied.onlyClosesRecords,
      rulesVersion: correctedSnapshot.rulesVersion,
    });
    if (!budget.ok) {
      return {
        status: 409,
        body: {
          error: ROUTE_ERROR_CODES.overBudget,
          code: budget.code,
          message: "The correction exceeds the document budget.",
        },
      };
    }
    const turnValidation = validateTurnDocument(turn);
    if (!turnValidation.ok) {
      return {
        status: 500,
        body: { error: ROUTE_ERROR_CODES.internal, message: "Could not prepare the correction turn." },
      };
    }

    const persisted = await this.persistFirstMutation(campaign, read);
    if (!persisted.ok) return persisted.result;

    const startedAt = this.now();
    const inflight: ProgressInflight = {
      requestId,
      requestHash,
      turnId,
      kind: "correction",
      parentId: headNode.turnId,
      guardHeadTurnId: headNode.turnId,
      regenerateTargetId: null,
      startedAt,
    };
    const inflightFailure = await this.storeInflight(
      campaignId,
      progress,
      recovery.record,
      inflight,
      startedAt,
      "Could not store the correction marker.",
    );
    if (inflightFailure) return inflightFailure;

    const publication = await this.publishTurn(campaignId, turnValidation.value, headNode.turnId);
    switch (publication.outcome) {
      case "committed":
        if (!publication.headMoved) {
          this.logger.warn("Tavola correction indexed an alternative because the head changed.");
        }
        return { status: 200, body: { status: "committed", turnId } };
      case "interrupted":
      case "rejected":
        return {
          status: 409,
          body: { error: ROUTE_ERROR_CODES.conflict, message: "The campaign changed. Try again." },
        };
      case "unpublished":
        return {
          status: 500,
          body: {
            error: ROUTE_ERROR_CODES.publicationFailed,
            message: "The correction could not be published.",
          },
        };
      case "ambiguous":
        // The Progress write may have landed. The Turn body and inflight marker
        // stay for recovery. Sending the same request id again resolves it: the
        // committed node is returned, or the request is reported as interrupted.
        return {
          status: 503,
          body: {
            error: ROUTE_ERROR_CODES.publicationUnverified,
            retry: "same_request_id",
            message: "The correction outcome could not be verified. Send the same request again.",
          },
        };
    }
  }

  // Shared publication for model Turns and corrections. The Turn body is created
  // first. Progress then gets the node, the head move, and the inflight clear in
  // one guarded write. Only a verified absence of the node removes the Turn body.
  // An unknown write outcome keeps the Turn body and inflight marker for recovery.
  private async publishTurn(
    campaignId: string,
    turn: TurnDocument,
    guardHeadTurnId: string | null,
    openingFailure?: ProgressOpeningFailure,
  ): Promise<TurnPublication> {
    const turnId = turn.id;
    const requestId = turn.requestId;
    const abandon = async () => {
      await this.removeUnindexedTurn(turnId);
      await this.clearInflightQuietly(campaignId, requestId, openingFailure);
    };

    try {
      await this.store.createTurn(turn);
    } catch {
      await abandon();
      return { outcome: "unpublished" };
    }

    let read;
    try {
      read = await this.store.readProgress(campaignId);
    } catch {
      read = null;
    }
    if (!read || !read.ok || !read.progress || !read.record) {
      await abandon();
      return { outcome: "unpublished" };
    }
    const current = read.progress;
    const inflight = current.inflight;
    if (!inflight || inflight.requestId !== requestId || inflight.turnId !== turnId) {
      await this.removeUnindexedTurn(turnId);
      return { outcome: "interrupted" };
    }

    const guardMatches = current.headTurnId === guardHeadTurnId;
    const nextNodes = [...current.nodes, progressNodeFromTurn(turn)];
    // Only a committed new Turn that moves the head advances the active line's
    // tip, in this same CAS. A guard mismatch indexes an alternative without
    // moving the head or any line tip.
    const lineState = linesAfterCommittedTurn({
      lines: current.lines,
      activeLineId: current.activeLineId,
      nodes: nextNodes,
      turnId,
      guardHeadTurnId,
      headMoved: guardMatches,
      createLineId: () => this.lineUuid(),
    });
    const nextProgress: Progress = {
      ...current,
      headTurnId: guardMatches ? turnId : current.headTurnId,
      nodes: nextNodes,
      inflight: null,
      openingFailure: undefined,
      lines: cloneProgressLines(lineState.lines),
      activeLineId: lineState.activeLineId,
    };
    let saved = null;
    try {
      saved = await this.store.updateProgress(nextProgress, read.record.revision, this.now());
    } catch {
      return this.verifyPublication(campaignId, turnId, guardMatches, abandon);
    }
    if (saved) return { outcome: "committed", headMoved: guardMatches };
    await abandon();
    return { outcome: "rejected" };
  }

  // Called after a Progress write threw. A re-read decides whether the node
  // landed. If the re-read also fails, the outcome stays ambiguous.
  private async verifyPublication(
    campaignId: string,
    turnId: string,
    guardMatches: boolean,
    abandon: () => Promise<void>,
  ): Promise<TurnPublication> {
    let reread;
    try {
      reread = await this.store.readProgress(campaignId);
    } catch {
      reread = null;
    }
    if (!reread || !reread.ok) return { outcome: "ambiguous" };
    if (reread.progress && reread.progress.nodes.some((entry) => entry.turnId === turnId)) {
      return { outcome: "committed", headMoved: guardMatches };
    }
    await abandon();
    return { outcome: "unpublished" };
  }

  private async removeUnindexedTurn(turnId: string): Promise<void> {
    try {
      await this.store.removeTurnById(turnId);
    } catch {
      // The unindexed Turn stays harmless storage if removal fails.
    }
  }

  private async clearInflightQuietly(
    campaignId: string,
    requestId: string,
    openingFailure?: ProgressOpeningFailure,
  ): Promise<void> {
    try {
      await clearInflightForRequest(this.store, campaignId, requestId, this.now, undefined, openingFailure);
    } catch {
      // The next admission recovers a leftover inflight marker.
    }
  }

  private async runModelJob(ctx: ModelJobContext, signal: AbortSignal): Promise<void> {
    const timing: TimingState = {
      requestedAt: ctx.requestedAt,
      startedAt: null,
      proseReadyAt: null,
    };
    try {
      await this.throwIfAborted(signal);
      const opening = ctx.kind === "opening";
      const rules = rulesForVersion(ctx.rulesVersion);
      if (!rules) throw new Error("Unsupported rules version.");
      const history = await this.loadPromptHistory(ctx);
      const pendingCheck = ctx.parentSnapshot.pendingCheck;

      let planCall: TurnPlanCallInfo | null = null;
      let planOption: ReducePlanInput | null = null;
      let effectivePlan: WorldPlan = ctx.parentSnapshot.plan;
      let promptSnapshot: WorldSnapshot = ctx.parentSnapshot;
      let openingRecordsPressureId: string | null = null;
      let chapterReplanCopy: ChapterReplanCopy | null = null;
      let openingTraits: CampaignTraits | null = null;
      let openingTraitNotices: Notice[] = [];

      if (opening) {
        if (ctx.regeneration !== undefined) {
          const copied = ctx.openingCopy;
          if (!copied) throw new Error("A regenerated opening needs its copied plan.");
          effectivePlan = copied.plan;
          planCall = { status: "copied", trigger: "opening", model: null, failureCode: null };
          planOption = {
            mode: "opening_copied",
            plan: copied.plan,
            pressureCreate: copied.pressureCreate,
          };
          openingRecordsPressureId = copied.pressureCreate?.id ?? null;
        } else {
          const planStep = await this.runPlanStep(ctx, signal, timing);
          planCall = planStep.info;
          planOption = planStep.planOption;
          openingTraits = planStep.traits;
          openingTraitNotices = [...planStep.traitNotices, ...planStep.castNotices];
          if (planStep.draft === null) throw new Error("The opening plan did not return a draft.");
          const built = openingPlanFromDraft(planStep.draft, ctx.parentSnapshot.counters.thread + 1);
          effectivePlan = built.plan;
          if (planStep.draft.pressures[0] !== undefined) {
            openingRecordsPressureId = `pressure:${ctx.parentSnapshot.counters.pressure + 1}`;
          }
        }
        await this.throwIfAborted(signal);
      }

      let decisionInfo: TurnCheckDecisionInfo | null = null;
      let decisionOffer: CheckOffer | null = null;
      let decisionNotices: Notice[] = [];
      let replanNotices: Notice[] = [];
      if (ctx.kind === "act") {
        if (ctx.regeneration !== undefined) {
          decisionInfo = { status: "copied", model: null, failureCode: null };
          decisionOffer =
            ctx.regeneration.copiedActRoll?.offer ?? ctx.regeneration.copiedCheck?.offer ?? null;
          const copiedChapter = ctx.regeneration.copiedChapterReplan ?? null;
          if (copiedChapter !== null) {
            chapterReplanCopy = copiedChapter;
            planOption = { mode: "chapter_replan", copy: copiedChapter };
            effectivePlan = copiedChapter.plan;
            promptSnapshot = this.promptSnapshotForPlan(ctx, effectivePlan, planOption);
          }
          await this.throwIfAborted(signal);
        } else {
          const replan = await this.runReplanStep(ctx, signal, history, rules, timing);
          planCall = replan.planCall;
          planOption = replan.planOption;
          effectivePlan = replan.effectivePlan;
          replanNotices = replan.notices;
          chapterReplanCopy = replan.chapterReplanCopy;
          promptSnapshot = this.promptSnapshotForPlan(ctx, effectivePlan, planOption);
          await this.throwIfAborted(signal);
          this.jobs.setPhase(ctx.jobId, "deciding");
          await this.throwIfAborted(signal);
          const decisionInput = this.buildDecisionInput(ctx, history, promptSnapshot);
          const decision = await this.runDecisionStep(ctx, signal, decisionInput, promptSnapshot, timing);
          decisionInfo = decision.info;
          decisionOffer = decision.offer;
          decisionNotices = decision.notices;
          await this.throwIfAborted(signal);
        }
      }

      let rollPrompt: { offer: CheckOffer; result: CheckResult } | null = null;
      let backOffPrompt: { offer: CheckOffer } | null = null;
      let rollFacts: TurnRoll | null = null;
      let backOffFacts: TurnDocument["backOff"] = null;
      let checkOfferForTurn: CheckOffer | null = null;
      let rollInAct = false;
      if (ctx.kind === "roll") {
        if (!pendingCheck) throw new Error("A roll job needs a pending check.");
        rollPrompt = { offer: pendingCheck.offer, result: pendingCheck.result };
        checkOfferForTurn = pendingCheck.offer;
        rollFacts = {
          checkId: pendingCheck.id,
          dice: [...pendingCheck.result.dice],
          total: pendingCheck.result.total,
          band: pendingCheck.result.band,
        };
      } else if (ctx.kind === "back_off") {
        if (!pendingCheck) throw new Error("A back off job needs a pending check.");
        backOffPrompt = { offer: pendingCheck.offer };
        backOffFacts = { checkId: this.resolvingCheckId(ctx) };
      } else if (ctx.kind === "act") {
        checkOfferForTurn = decisionOffer;
        if (decisionOffer !== null && isInstantOffer(decisionOffer)) {
          let instantRoll: TurnRoll;
          if (ctx.regeneration?.copiedActRoll != null) {
            instantRoll = pathRoll(ctx.regeneration.copiedActRoll.roll);
          } else {
            const rolled = rollActCheck({
              seed: ctx.campaign.seed as string,
              storyPoint: ctx.storyPoint,
              rngKey: ctx.rngKey,
              offer: decisionOffer,
              sha256: sha256Hex,
            });
            instantRoll = {
              checkId: rolled.checkId,
              dice: [...rolled.result.dice],
              total: rolled.result.total,
              band: rolled.result.band,
            };
          }
          rollFacts = instantRoll;
          rollPrompt = {
            offer: decisionOffer,
            result: {
              dice: [...instantRoll.dice],
              total: instantRoll.total,
              band: instantRoll.band,
            },
          };
          rollInAct = true;
          this.jobs.setRoll(ctx.jobId, jobRollView(decisionOffer, instantRoll, "instant"));
        }
      }

      const instantSuccess = ctx.kind === "act" && rollFacts !== null && isSuccessBand(rollFacts.band);
      const moveHold = ctx.kind === "act" && (history.holdAfterWin || instantSuccess);

      let moveText: string | null = null;
      let moveDelivered = false;
      if (ctx.regeneration !== undefined) {
        moveText = ctx.regeneration.storedMove?.text ?? null;
        moveDelivered = ctx.regeneration.storedMove !== null;
      } else if (!opening) {
        const delivered = deliveredMoveForTurn({
          parent: ctx.parentSnapshot,
          storyPoint: ctx.storyPoint,
          rulesVersion: ctx.rulesVersion,
          rules: rules,
          seed: ctx.campaign.seed,
          sha256: sha256Hex,
          turnKind: ctx.kind,
          skipFrom: history.skipFrom,
          moveHold,
        });
        if (!delivered.ok) throw new Error("Could not prepare the world move.");
        moveText = delivered.move?.text ?? null;
        moveDelivered = delivered.move !== null;
      }

      const currentActCount =
        ctx.kind === "act" ? ctx.parentSnapshot.plan.actCount + 1 : ctx.parentSnapshot.plan.actCount;
      const storedDueDirection =
        ctx.regeneration?.storedDirection?.kind === "due" ? ctx.regeneration.storedDirection : null;
      const storyPlanApplied = planOption?.mode === "chapter_replan" && planOption.copy.mode === "story";
      const direction: TurnDirection | null =
        storedDueDirection ??
        selectTurnDirection({
          kind: ctx.kind,
          plan: effectivePlan,
          pressures: promptSnapshot.pressures,
          actCount: currentActCount,
          parentIdleActs: ctx.parentSnapshot.plan.idleActs,
          hasCheckOffer: checkOfferForTurn !== null,
          moveDelivered,
          ancestorMoveDelivered: history.skipFrom?.moveDelivered === true,
          pendingMoveOffer: ctx.parentSnapshot.pendingMove !== null,
          storyPlanApplied,
          time: ctx.parentSnapshot.time,
          facts: ctx.parentSnapshot.facts,
          quests: ctx.parentSnapshot.quests,
          holdAfterWin: history.holdAfterWin,
          arrivalHold: history.arrivalHold,
          rules,
        });
      const push: TurnPush | null =
        direction !== null && (direction.kind === "push" || direction.kind === "main_beat")
          ? { threadId: direction.threadId }
          : null;

      const promptPlan = ctx.kind === "act" ? promptSnapshot.plan : effectivePlan;
      this.jobs.setPhase(ctx.jobId, "writing");
      await this.throwIfAborted(signal);
      const currentCheckId =
        ctx.kind === "roll" || ctx.kind === "back_off"
          ? this.resolvingCheckId(ctx)
          : (rollFacts?.checkId ?? ctx.regeneration?.copiedActRoll?.roll.checkId ?? null);
      const secured = history.securedChecks
        .filter((entry) => entry.checkId !== currentCheckId)
        .slice(0, NARRATOR_SECURED_MAX_ITEMS)
        .map((entry) => entry.stake);
      const missed = history.missedChecks
        .filter((entry) => entry.checkId !== currentCheckId)
        .slice(0, NARRATOR_MISSED_MAX_ITEMS)
        .map((entry) => entry.stake);
      const cornered = history.missedChecks.some((entry) => entry.checkId !== currentCheckId);
      const narratorInput: NarratorPromptInput = {
        campaign: ctx.campaign,
        snapshot: promptSnapshot,
        opening,
        recentTurns: history.recentTurns,
        olderRecaps: history.olderRecaps,
        carriedEvents: ctx.parentSnapshot.carriedEvents,
        moveText,
        action: ctx.action,
        checkOffer: ctx.kind === "act" ? checkOfferForTurn : null,
        roll: rollPrompt,
        backOff: backOffPrompt,
        plan: promptPlan,
        pushThreadId: push?.threadId ?? null,
        recentPresentIds: history.recentPresentIds,
        direction,
        secured,
        missed,
        cornered,
        openingScenery: history.openingScenery,
      };
      const narrator = await this.runNarratorStep(ctx, signal, narratorInput, timing);
      await this.throwIfAborted(signal);

      this.jobs.setPhase(ctx.jobId, "recording");
      await this.throwIfAborted(signal);
      let parentTurnProse = "";
      for (let index = history.recentTurns.length - 1; index >= 0; index -= 1) {
        const prose = history.recentTurns[index]?.prose ?? "";
        if (prose.trim().length > 0) {
          parentTurnProse = prose;
          break;
        }
      }
      const promptMain = mainThreadOf(promptPlan);
      const finaleStarting =
        direction !== null &&
        direction.kind === "main_beat" &&
        direction.beat === "conclusion" &&
        promptMain !== null &&
        promptMain.id === direction.threadId &&
        promptMain.stage === "turned";
      const recordsInput: RecordsPromptInput = {
        kind: "records",
        campaign: ctx.campaign,
        snapshot: promptSnapshot,
        opening,
        prose: narrator.prose,
        parentProse: parentTurnProse,
        action: ctx.action,
        roll: rollPrompt,
        backOff: backOffPrompt,
        moveText,
        ...(opening ? { openingPlan: ctx.campaign.openingPlan } : {}),
        plan: promptPlan,
        checkPending: isPausedCheckAct(ctx.kind, checkOfferForTurn),
        ...(rollInAct ? { rollInAct: true } : {}),
        ...(finaleStarting ? { finaleStarting: true } : {}),
      };
      const existing = existingFromSnapshot(promptSnapshot);
      if (opening && openingRecordsPressureId !== null) {
        existing.pressures = {
          ...(existing.pressures ?? {}),
          [openingRecordsPressureId]: { status: "active" },
        };
      }
      const records = await this.runRecordsStep(ctx, signal, recordsInput, {
        opening,
        prose: narrator.prose,
        checkOffer: checkOfferForTurn,
        skipFrom: history.skipFrom,
        existing,
        planOption,
        deliveredPushThreadId: push?.threadId ?? null,
        direction,
        moveHold,
      });
      await this.throwIfAborted(signal);

      this.jobs.setPhase(ctx.jobId, "finishing");
      await this.throwIfAborted(signal);
      const response: TurnDocument["response"] = {
        prose: narrator.prose,
        recap: records.response.recap,
        suggestions: records.response.suggestions.map((suggestion) => ({
          kind: suggestion.kind,
          text: suggestion.text,
        })),
        ...(records.response.check !== undefined ? { check: records.response.check } : {}),
      };
      const result: ModelJobResult = {
        response,
        roll: records.roll ?? rollFacts,
        backOff: backOffFacts,
        move: records.move,
        operations: records.operations,
        notices: [...openingTraitNotices, ...decisionNotices, ...replanNotices, ...records.notices],
        stateAfter: records.snapshot,
        modelMetrics: narrator.metrics,
        records: records.records,
        checkDecision: ctx.kind === "act" ? decisionInfo : null,
        planCall,
        push,
        direction,
        chapterEnd: records.chapterEnd,
        chapterReplanCopy,
        openingTraits,
        chapterChoice: records.chapterChoice,
        timing: {
          requestedAt: timing.requestedAt,
          startedAt: timing.startedAt,
          proseReadyAt: timing.proseReadyAt,
        },
      };
      if (!this.jobs.beginCommitting(ctx.jobId)) return;
      try {
        await this.queue.run(ctx.campaignId, () => this.publishModelTurn(ctx, result, signal));
      } catch {
        try {
          await this.queue.run(ctx.campaignId, () => this.handlePublicationFailure(ctx, true));
        } catch {
          try {
            this.jobs.markFailed(ctx.jobId, {
              code: FAILURE_CODES.publicationFailed,
              message: "The turn could not be published.",
            });
          } catch {
            // Ignore.
          }
        }
      }
    } catch (error) {
      await this.handleJobError(ctx, error, signal);
    }
  }

  private requirePlanModel(ctx: ModelJobContext): CapabilityResolvedLanguageModel {
    if (ctx.planModel === null) {
      throw new Error("A Plan-family call needs a resolved Planning model.");
    }
    return ctx.planModel;
  }

  // Shared Plan-family budget and initial prompt fit. Callers run this before
  // their try blocks so an unexpected throw here still fails the job. An
  // initial fit failure returns { ok: false } before timing starts.
  private preparePlanFamilyPrompt(
    planModel: CapabilityResolvedLanguageModel,
    timing: TimingState,
    fit: (fitOptions: PromptBuildOptions) => PromptFitResult,
  ):
    | {
        ok: true;
        outputTokenCap: number;
        maxTokens: number;
        fitted: Extract<PromptFitResult, { ok: true }>;
      }
    | { ok: false } {
    const outputTokenCap = planOutputTokenCap(planModel);
    const maxTokens = promptTokenBudget(planModel, outputTokenCap);
    const fitted = fit({ maxTokens });
    if (!fitted.ok) return { ok: false };
    if (timing.startedAt === null) timing.startedAt = this.now();
    return { ok: true, outputTokenCap, maxTokens, fitted };
  }

  // Shared Plan-family generateWithRepair wiring. Generation errors (including
  // repair-fit capacity and cancellation) throw unchanged so callers keep their
  // own failure and fallback behavior inside their try blocks.
  private async generatePlanFamilyCall<TValue>(options: {
    ctx: ModelJobContext;
    planModel: CapabilityResolvedLanguageModel;
    signal: AbortSignal;
    outputTokenCap: number;
    maxTokens: number;
    fitted: Extract<PromptFitResult, { ok: true }>;
    fit: (fitOptions: PromptBuildOptions) => PromptFitResult;
    parse: (raw: unknown) => { ok: true; value: TValue } | { ok: false; errors: ValidationIssue[] };
  }): Promise<{ value: TValue; modelInfo: TurnModelInfo }> {
    const { ctx, planModel, signal, outputTokenCap, maxTokens, fitted, fit, parse } = options;
    const outcome = await generateWithRepair<TValue>({
      model: planModel,
      signal,
      outputTokenCap,
      promptTokenBudget: maxTokens,
      promptCuts: fitted.cuts,
      buildFirstMessages: () => this.hostMessages(fitted.messages),
      buildRepairMessages: ({ previousOutput, formatErrors }) => {
        const repair = fit({ maxTokens, repair: { previousOutput, formatErrors } });
        if (!repair.ok) throw new GenerationError(FAILURE_CODES.capacity, CAPACITY_ERROR_MESSAGE);
        return this.hostMessages(repair.messages);
      },
      captureRawOutput: ctx.campaign.storeRawModelOutput,
      evaluate: (raw): GeneratorEvaluation<TValue> => {
        const parsed = parse(raw);
        if (!parsed.ok) {
          return {
            ok: false,
            failure: "format",
            formatErrors: parsed.errors,
            semanticErrors: [],
            repairIssues: parsed.errors,
          };
        }
        return { ok: true, value: parsed.value, semanticErrors: [] };
      },
    });
    return {
      value: outcome.result,
      modelInfo: modelInfoFromMetrics(outcome.metrics, ctx.campaign.storeRawModelOutput),
    };
  }

  private async runPlanStep(
    ctx: ModelJobContext,
    signal: AbortSignal,
    timing: TimingState,
  ): Promise<PlanStepResult> {
    const planModel = this.requirePlanModel(ctx);
    const input = { campaign: ctx.campaign, pitch: ctx.campaign.openingPlan };
    const fit = (fitOptions: PromptBuildOptions) => fitPlanMessages(input, fitOptions);
    const prepared = this.preparePlanFamilyPrompt(planModel, timing, fit);
    if (!prepared.ok) throw new GenerationError(FAILURE_CODES.capacity, CAPACITY_ERROR_MESSAGE);
    const run = await this.generatePlanFamilyCall<PlanCallValue>({
      ctx,
      planModel,
      signal,
      outputTokenCap: prepared.outputTokenCap,
      maxTokens: prepared.maxTokens,
      fitted: prepared.fitted,
      fit,
      parse: (raw) => {
        const parsed: PlanSalvageResult = parsePlanResponse(raw, {
          pitch: ctx.campaign.openingPlan,
          npcs: ctx.parentSnapshot.npcs,
        });
        if (!parsed.ok) return { ok: false, errors: parsed.errors };
        return {
          ok: true,
          value: {
            draft: parsed.draft,
            salvageSummary: parsed.salvageSummary,
            traits: parsed.traits,
            traitNotices: parsed.traitNotices,
            castNotices: parsed.castNotices,
          },
        };
      },
    });
    const draft = run.value.draft;
    return {
      info: { status: "created", trigger: "opening", model: run.modelInfo, failureCode: null },
      draft,
      salvageSummary: run.value.salvageSummary,
      traits: run.value.traits,
      traitNotices: run.value.traitNotices,
      castNotices: run.value.castNotices,
      planOption: {
        mode: "opening",
        draft,
        ...(run.value.salvageSummary !== null ? { salvageSummary: run.value.salvageSummary } : {}),
      },
      promptPlan: null,
    };
  }

  private async runReplanStep(
    ctx: ModelJobContext,
    signal: AbortSignal,
    history: PromptHistory,
    rules: RulesTable,
    timing: TimingState,
  ): Promise<ReplanStepResult> {
    const parentPlan = ctx.parentSnapshot.plan;
    const trigger = this.replanTriggerFor(parentPlan, ctx.storyPoint, rules);
    if (trigger === null) {
      return {
        planCall: null,
        planOption: null,
        effectivePlan: parentPlan,
        notices: [],
        chapterReplanCopy: null,
      };
    }
    if (!ctx.action) throw new Error("A Replan needs a current action.");
    if (trigger === "chapter") {
      return this.runChapterReplanStep(ctx, signal, history, rules, timing);
    }
    if (trigger === "story") {
      return this.runStoryPlanStep(ctx, signal, history, rules, timing);
    }
    const protectedThreadIds =
      trigger === "cold" ? [...protectedThreadIdsForColdReplan(parentPlan, ctx.parentSnapshot.quests)] : [];
    const present = ctx.parentSnapshot.scene.presentIds
      .filter((id) => id !== PLAYER_REF)
      .map((id) => {
        const npc = ctx.parentSnapshot.npcs.find((entry) => entry.id === id);
        return { id, name: npc ? npc.name : null };
      });
    const input: ReplanPromptInput = {
      campaign: ctx.campaign,
      plan: parentPlan,
      trigger,
      protectedThreadIds,
      scene: { location: ctx.parentSnapshot.scene.location, present },
      npcs: ctx.parentSnapshot.npcs.map((npc) => ({
        id: npc.id,
        name: npc.name,
        status: npc.status,
        ...(npc.knows !== undefined ? { knows: [...npc.knows] } : {}),
        ...(npc.want !== undefined ? { want: npc.want } : {}),
        ...(npc.nextAction !== undefined ? { nextAction: npc.nextAction } : {}),
      })),
      facts: ctx.parentSnapshot.facts.map((fact) => ({
        text: fact.text,
        kind: fact.kind,
        status: fact.status,
        ...(fact.aboutId !== undefined ? { aboutId: fact.aboutId } : {}),
      })),
      openQuests: ctx.parentSnapshot.quests.map((quest) => ({
        id: quest.id,
        title: quest.title,
        status: quest.status,
        ...(quest.threadId !== undefined ? { threadId: quest.threadId } : {}),
        objective: quest.objective,
        ...(quest.giverId !== undefined ? { giverId: quest.giverId } : {}),
        involvedIds: [...quest.involvedIds],
      })),
      recaps: history.replanRecaps,
      previousActions: history.replanPreviousActions,
      action: ctx.action,
    };
    const failed = (failureCode: string, model: TurnModelInfo | null): ReplanStepResult => ({
      planCall: { status: "failed", trigger, model, failureCode },
      planOption: {
        mode: "replan_failed",
        outputExhausted: failureCode === PLAN_OUTPUT_EXHAUSTED_FAILURE_CODE,
      },
      effectivePlan: parentPlan,
      notices: [
        makeNotice(
          NOTICE_CODES.planFailed,
          "planCall",
          "The story plan was not revised. The current plan continues.",
        ),
      ],
      chapterReplanCopy: null,
    });
    const planModel = this.requirePlanModel(ctx);
    const fit = (fitOptions: PromptBuildOptions) => fitReplanMessages(input, fitOptions);
    const prepared = this.preparePlanFamilyPrompt(planModel, timing, fit);
    if (!prepared.ok) return failed(FAILURE_CODES.capacity, null);
    try {
      const run = await this.generatePlanFamilyCall<ReplanCallValue>({
        ctx,
        planModel,
        signal,
        outputTokenCap: prepared.outputTokenCap,
        maxTokens: prepared.maxTokens,
        fitted: prepared.fitted,
        fit,
        parse: (raw) => {
          const parsed = parseReplanResponse(raw, {
            plan: parentPlan,
            quests: ctx.parentSnapshot.quests,
            counters: ctx.parentSnapshot.counters,
            actCount: parentPlan.actCount + 1,
            trigger,
            rules,
            npcs: ctx.parentSnapshot.npcs,
          });
          if (!parsed.ok) return { ok: false, errors: parsed.errors };
          return { ok: true, value: { application: parsed.application } };
        },
      });
      return {
        planCall: { status: "replanned", trigger, model: run.modelInfo, failureCode: null },
        planOption: { mode: "replan", application: run.value.application },
        effectivePlan: run.value.application.plan,
        notices: run.value.application.notices,
        chapterReplanCopy: null,
      };
    } catch (error) {
      if (error instanceof GenerationError && error.code === FAILURE_CODES.cancelled) throw error;
      const failureCode = planFailureCode(error);
      const model =
        error instanceof GenerationError && error.metrics
          ? modelInfoFromMetrics(error.metrics, ctx.campaign.storeRawModelOutput)
          : null;
      return failed(failureCode, model);
    }
  }

  private async runChapterReplanStep(
    ctx: ModelJobContext,
    signal: AbortSignal,
    history: PromptHistory,
    rules: RulesTable,
    timing: TimingState,
  ): Promise<ReplanStepResult> {
    const parentPlan = ctx.parentSnapshot.plan;
    if (!ctx.action) throw new Error("A chapter Replan needs a current action.");
    const currentActCount = parentPlan.actCount + 1;
    const closingContext = await this.loadChapterClosingContext(ctx);
    const present = ctx.parentSnapshot.scene.presentIds
      .filter((id) => id !== PLAYER_REF)
      .map((id) => {
        const npc = ctx.parentSnapshot.npcs.find((entry) => entry.id === id);
        return { id, name: npc ? npc.name : null };
      });
    const input: ChapterReplanPromptInput = {
      campaign: ctx.campaign,
      plan: parentPlan,
      closing: closingContext.closing,
      chapterNpcs: closingContext.npcs,
      scene: { location: ctx.parentSnapshot.scene.location, present },
      npcs: ctx.parentSnapshot.npcs.map((npc) => ({
        id: npc.id,
        name: npc.name,
        status: npc.status,
        ...(npc.knows !== undefined ? { knows: [...npc.knows] } : {}),
        ...(npc.want !== undefined ? { want: npc.want } : {}),
        ...(npc.nextAction !== undefined ? { nextAction: npc.nextAction } : {}),
      })),
      facts: ctx.parentSnapshot.facts.map((fact) => ({
        text: fact.text,
        kind: fact.kind,
        status: fact.status,
        ...(fact.aboutId !== undefined ? { aboutId: fact.aboutId } : {}),
      })),
      openQuests: ctx.parentSnapshot.quests.map((quest) => ({
        id: quest.id,
        title: quest.title,
        status: quest.status,
        ...(quest.threadId !== undefined ? { threadId: quest.threadId } : {}),
        objective: quest.objective,
        ...(quest.giverId !== undefined ? { giverId: quest.giverId } : {}),
        involvedIds: [...quest.involvedIds],
      })),
      recaps: history.replanRecaps,
      previousActions: history.replanPreviousActions,
      storyChoices: history.storyChoices,
      action: ctx.action,
    };
    const failed = (failureCode: string, model: TurnModelInfo | null): ReplanStepResult => {
      const outputExhausted = failureCode === PLAN_OUTPUT_EXHAUSTED_FAILURE_CODE;
      const promotion = selectPromotionThread(parentPlan);
      if (promotion !== null) {
        const promoted = promoteSideToMain(parentPlan, promotion.id, currentActCount);
        const failedPlan = outputExhausted
          ? { ...promoted.plan, planOutputExhaustedAct: currentActCount }
          : promoted.plan;
        const copy: ChapterReplanCopy = {
          mode: "promote",
          plan: failedPlan,
          nextThreadCounter: ctx.parentSnapshot.counters.thread,
          closedIds: [],
          pressureCreate: null,
          pressureNotice: null,
          dropped: [],
        };
        return {
          planCall: { status: "failed", trigger: "chapter", model, failureCode },
          planOption: { mode: "chapter_replan", copy },
          effectivePlan: failedPlan,
          notices: [],
          chapterReplanCopy: copy,
        };
      }
      const failedPlan = outputExhausted
        ? { ...cloneWorldPlan(parentPlan), planOutputExhaustedAct: currentActCount }
        : cloneWorldPlan(parentPlan);
      const copy: ChapterReplanCopy = {
        mode: "failed",
        plan: failedPlan,
        nextThreadCounter: ctx.parentSnapshot.counters.thread,
        closedIds: [],
        pressureCreate: null,
        pressureNotice: null,
        dropped: [],
      };
      return {
        planCall: { status: "failed", trigger: "chapter", model, failureCode },
        planOption: { mode: "chapter_replan", copy },
        effectivePlan: failedPlan,
        notices: [],
        chapterReplanCopy: copy,
      };
    };
    const planModel = this.requirePlanModel(ctx);
    const fit = (fitOptions: PromptBuildOptions) => fitChapterReplanMessages(input, fitOptions);
    const prepared = this.preparePlanFamilyPrompt(planModel, timing, fit);
    if (!prepared.ok) return failed(FAILURE_CODES.capacity, null);
    try {
      const run = await this.generatePlanFamilyCall<ChapterReplanCallValue>({
        ctx,
        planModel,
        signal,
        outputTokenCap: prepared.outputTokenCap,
        maxTokens: prepared.maxTokens,
        fitted: prepared.fitted,
        fit,
        parse: (raw) => {
          const parsed = parseChapterReplanResponse(raw, {
            plan: parentPlan,
            counters: ctx.parentSnapshot.counters,
            actCount: currentActCount,
            rules,
            npcs: ctx.parentSnapshot.npcs,
          });
          if (!parsed.ok) return { ok: false, errors: parsed.errors };
          return { ok: true, value: { application: parsed.application } };
        },
      });
      const application = run.value.application;
      const { pressureCreate, pressureNotice } = this.resolvePlanPressure(
        ctx,
        rules,
        application.pressure,
        application.pressureMissing,
      );
      const copy: ChapterReplanCopy = {
        mode: "replan",
        plan: application.plan,
        nextThreadCounter: application.nextThreadCounter,
        closedIds: application.closedIds,
        pressureCreate,
        pressureNotice,
        dropped: application.dropped.map((entry) => ({ ...entry })),
      };
      return {
        planCall: { status: "replanned", trigger: "chapter", model: run.modelInfo, failureCode: null },
        planOption: { mode: "chapter_replan", copy },
        effectivePlan: copy.plan,
        notices: application.notices,
        chapterReplanCopy: copy,
      };
    } catch (error) {
      if (error instanceof GenerationError && error.code === FAILURE_CODES.cancelled) throw error;
      const failureCode = planFailureCode(error);
      const model =
        error instanceof GenerationError && error.metrics
          ? modelInfoFromMetrics(error.metrics, ctx.campaign.storeRawModelOutput)
          : null;
      return failed(failureCode, model);
    }
  }

  // Chapter Replan and Story Plan share one pressure cap and id rule.
  private resolvePlanPressure(
    ctx: ModelJobContext,
    rules: RulesTable,
    draft: PressureDraft | null,
    missing: boolean,
    story?: { plan: WorldPlan; closedIds: readonly string[]; nextThreadCounter: number },
  ): {
    pressureCreate: ValidatedPressureCreate | null;
    pressureNotice: "missing" | "limit" | null;
  } {
    if (missing) return { pressureCreate: null, pressureNotice: "missing" };
    if (draft === null) return { pressureCreate: null, pressureNotice: null };
    // A Story Plan removes unreferenced resolved pressures when it applies, so
    // the cap check counts the pressures that survive that removal.
    let existingPressures = ctx.parentSnapshot.pressures;
    if (story !== undefined) {
      existingPressures = pruneStorySnapshot(
        storyPlanPruneSnapshot({
          parent: ctx.parentSnapshot,
          plan: story.plan,
          counters: ctx.parentSnapshot.counters,
          closedIds: story.closedIds,
          nextThreadCounter: story.nextThreadCounter,
        }),
      ).pressures;
    }
    if (existingPressures.length >= rules.caps.pressures) {
      return { pressureCreate: null, pressureNotice: "limit" };
    }
    let nextNumber = ctx.parentSnapshot.counters.pressure + 1;
    while (ctx.parentSnapshot.pressures.some((entry) => entry.id === `pressure:${nextNumber}`)) {
      nextNumber += 1;
    }
    const id = `pressure:${nextNumber}`;
    const pressure = pressureFromDraft(draft, { id, storyPoint: ctx.storyPoint, rules });
    return {
      pressureCreate: {
        op: "create",
        id,
        name: pressure.name,
        goal: pressure.goal,
        sign: pressure.sign,
        consequence: pressure.consequence,
        moves: [...pressure.moves] as [string, string, string, string],
        status: "active",
        clock: { ...pressure.clock },
        cadence: pressure.cadence,
        lastMoveStoryPoint: pressure.lastMoveStoryPoint,
        nudgedStoryPoint: pressure.nudgedStoryPoint,
      },
      pressureNotice: null,
    };
  }

  private async runStoryPlanStep(
    ctx: ModelJobContext,
    signal: AbortSignal,
    history: PromptHistory,
    rules: RulesTable,
    timing: TimingState,
  ): Promise<ReplanStepResult> {
    const parentPlan = ctx.parentSnapshot.plan;
    if (!ctx.action) throw new Error("A Story Plan needs a current action.");
    const currentActCount = parentPlan.actCount + 1;
    const present = ctx.parentSnapshot.scene.presentIds
      .filter((id) => id !== PLAYER_REF)
      .map((id) => {
        const npc = ctx.parentSnapshot.npcs.find((entry) => entry.id === id);
        return { id, name: npc ? npc.name : null };
      });
    const input: StoryPlanPromptInput = {
      campaign: ctx.campaign,
      plan: parentPlan,
      scene: { location: ctx.parentSnapshot.scene.location, present },
      time: ctx.parentSnapshot.time,
      npcs: ctx.parentSnapshot.npcs.map((npc) => ({
        id: npc.id,
        name: npc.name,
        status: npc.status,
        knownToPlayer: npc.knownToPlayer,
        ...(npc.role !== undefined ? { role: npc.role } : {}),
        ...(npc.knows !== undefined ? { knows: [...npc.knows] } : {}),
        ...(npc.want !== undefined ? { want: npc.want } : {}),
        ...(npc.nextAction !== undefined ? { nextAction: npc.nextAction } : {}),
      })),
      facts: ctx.parentSnapshot.facts.map((fact) => ({
        id: fact.id,
        text: fact.text,
        kind: fact.kind,
        status: fact.status,
        ...(fact.aboutId !== undefined ? { aboutId: fact.aboutId } : {}),
      })),
      openQuests: ctx.parentSnapshot.quests.map((quest) => ({
        id: quest.id,
        title: quest.title,
        status: quest.status,
        ...(quest.threadId !== undefined ? { threadId: quest.threadId } : {}),
        objective: quest.objective,
        ...(quest.giverId !== undefined ? { giverId: quest.giverId } : {}),
        involvedIds: [...quest.involvedIds],
      })),
      recaps: history.replanRecaps,
      storyChoices: history.storyChoices,
      action: ctx.action,
    };
    const failed = (failureCode: string, model: TurnModelInfo | null): ReplanStepResult => {
      const outputExhausted = failureCode === PLAN_OUTPUT_EXHAUSTED_FAILURE_CODE;
      const failedPlan: WorldPlan = {
        ...cloneWorldPlan(parentPlan),
        ...(outputExhausted ? { planOutputExhaustedAct: currentActCount } : {}),
      };
      const copy: ChapterReplanCopy = {
        mode: "failed",
        plan: failedPlan,
        nextThreadCounter: ctx.parentSnapshot.counters.thread,
        closedIds: [],
        pressureCreate: null,
        pressureNotice: null,
        dropped: [],
      };
      return {
        planCall: { status: "failed", trigger: "story", model, failureCode },
        planOption: { mode: "chapter_replan", copy },
        effectivePlan: failedPlan,
        notices: [],
        chapterReplanCopy: copy,
      };
    };
    const planModel = this.requirePlanModel(ctx);
    const fit = (fitOptions: PromptBuildOptions) => fitStoryPlanMessages(input, fitOptions);
    const prepared = this.preparePlanFamilyPrompt(planModel, timing, fit);
    if (!prepared.ok) return failed(FAILURE_CODES.capacity, null);
    try {
      const run = await this.generatePlanFamilyCall<StoryPlanCallValue>({
        ctx,
        planModel,
        signal,
        outputTokenCap: prepared.outputTokenCap,
        maxTokens: prepared.maxTokens,
        fitted: prepared.fitted,
        fit,
        parse: (raw) => {
          const parsed = parseStoryPlanResponse(raw, {
            plan: parentPlan,
            counters: ctx.parentSnapshot.counters,
            actCount: currentActCount,
            rules,
            npcs: ctx.parentSnapshot.npcs,
          });
          if (!parsed.ok) return { ok: false, errors: parsed.errors };
          return { ok: true, value: { application: parsed.application } };
        },
      });
      const application = run.value.application;
      const { pressureCreate, pressureNotice } = this.resolvePlanPressure(
        ctx,
        rules,
        application.pressure,
        application.pressureMissing,
        {
          plan: application.plan,
          closedIds: application.closedIds,
          nextThreadCounter: application.nextThreadCounter,
        },
      );
      const copy: ChapterReplanCopy = {
        mode: "story",
        plan: application.plan,
        nextThreadCounter: application.nextThreadCounter,
        closedIds: application.closedIds,
        pressureCreate,
        pressureNotice,
        dropped: application.dropped.map((entry) => ({ ...entry })),
      };
      return {
        planCall: { status: "replanned", trigger: "story", model: run.modelInfo, failureCode: null },
        planOption: { mode: "chapter_replan", copy },
        effectivePlan: copy.plan,
        notices: application.notices,
        chapterReplanCopy: copy,
      };
    } catch (error) {
      if (error instanceof GenerationError && error.code === FAILURE_CODES.cancelled) throw error;
      const failureCode = planFailureCode(error);
      const model =
        error instanceof GenerationError && error.metrics
          ? modelInfoFromMetrics(error.metrics, ctx.campaign.storeRawModelOutput)
          : null;
      return failed(failureCode, model);
    }
  }

  private async loadChapterClosingContext(ctx: ModelJobContext): Promise<{
    closing: { prose: string; recap: string };
    npcs: { id: string; name: string | null; knownToPlayer: boolean }[];
  }> {
    const storyNodes = ctx.pathNodes.filter((node) => node.kind !== "correction");
    let endIndex = -1;
    for (let index = storyNodes.length - 1; index >= 0; index -= 1) {
      if (storyNodes[index]?.chapterEnd !== null && storyNodes[index]?.chapterEnd !== undefined) {
        endIndex = index;
        break;
      }
    }
    let prevEndIndex = -1;
    for (let index = endIndex - 1; index >= 0; index -= 1) {
      if (storyNodes[index]?.chapterEnd !== null && storyNodes[index]?.chapterEnd !== undefined) {
        prevEndIndex = index;
        break;
      }
    }
    const readTurn = async (turnId: string): Promise<TurnDocument | null> => {
      try {
        const read = await this.store.readTurn(turnId);
        if (!read.ok || read.turn.campaignId !== ctx.campaignId) return null;
        return read.turn;
      } catch {
        return null;
      }
    };
    let closing = { prose: "", recap: "" };
    const closingNode = endIndex >= 0 ? storyNodes[endIndex] : storyNodes.at(-1);
    if (closingNode) {
      const turn = await readTurn(closingNode.turnId);
      closing = {
        prose: turn ? turn.response.prose : "",
        recap: turn ? turn.response.recap : closingNode.recap,
      };
    }
    const npcOrder: string[] = [];
    const seenNpcIds = new Set<string>();
    const chapterNodes = storyNodes.slice(prevEndIndex + 1, endIndex >= 0 ? endIndex + 1 : undefined);
    for (const node of chapterNodes) {
      const turn = await readTurn(node.turnId);
      if (!turn) continue;
      for (const id of turn.stateAfter.scene.presentIds) {
        if (id === PLAYER_REF || seenNpcIds.has(id)) continue;
        seenNpcIds.add(id);
        npcOrder.push(id);
      }
    }
    const npcs = npcOrder
      .map((id) => ctx.parentSnapshot.npcs.find((npc) => npc.id === id))
      .filter((npc): npc is NonNullable<typeof npc> => npc !== undefined)
      .map((npc) => ({ id: npc.id, name: npc.name, knownToPlayer: npc.knownToPlayer }));
    return { closing, npcs };
  }

  private async buildChapterCard(
    ctx: ModelJobContext,
    result: {
      direction: TurnDirection | null;
      chapterEnd: number | null;
      chapterChoice: string | null;
      recap: string;
    },
  ): Promise<ChapterCard | null> {
    if (result.chapterEnd === null) return null;
    const storyNodes = ctx.pathNodes.filter((node) => node.kind !== "correction");
    let boundary = -1;
    for (let index = storyNodes.length - 1; index >= 0; index -= 1) {
      const entry = storyNodes[index];
      if (entry && entry.chapterEnd !== null && entry.chapterEnd !== undefined) {
        boundary = index;
        break;
      }
    }
    const firstIndex = boundary + 1;
    const closingEntry = { key: "closing", recap: result.recap };
    const firstEntry =
      firstIndex < storyNodes.length && storyNodes[firstIndex] !== undefined
        ? { key: storyNodes[firstIndex].turnId, recap: storyNodes[firstIndex].recap }
        : closingEntry;
    let turnEntry: { key: string; recap: string } | null = null;
    let conclusionEntry: { key: string; recap: string } | null = null;
    if (result.direction?.kind === "main_beat") {
      const entry = { key: "closing", recap: result.recap };
      if (result.direction.beat === "turn") turnEntry = entry;
      else conclusionEntry = entry;
    }
    for (let index = storyNodes.length - 1; index >= firstIndex; index -= 1) {
      if (turnEntry !== null && conclusionEntry !== null) break;
      const node = storyNodes[index];
      if (!node) continue;
      let turn: TurnDocument | null = null;
      try {
        const read = await this.store.readTurn(node.turnId);
        if (read.ok && read.turn.campaignId === ctx.campaignId) turn = read.turn;
      } catch {
        turn = null;
      }
      if (!turn || turn.direction?.kind !== "main_beat") continue;
      if (turn.direction.beat === "turn" && turnEntry === null) {
        turnEntry = { key: node.turnId, recap: node.recap };
      } else if (turn.direction.beat === "conclusion" && conclusionEntry === null) {
        conclusionEntry = { key: node.turnId, recap: node.recap };
      }
    }
    const recaps = buildChapterCardRecaps(
      [firstEntry, turnEntry, conclusionEntry, closingEntry].filter(
        (entry): entry is { key: string; recap: string } => entry !== null,
      ),
    );
    const plan = ctx.parentSnapshot.plan;
    const choice = result.chapterChoice ?? (plan.pendingChapterEnd !== null ? plan.closeHow : null);
    const storyChapter = result.chapterEnd - plan.storyStartChapter + 1;
    return {
      chapter: result.chapterEnd,
      story: plan.story,
      storyChapter,
      storyEnd: storyChapter >= plan.storyChapters,
      recaps,
      choice,
    };
  }

  private async recordChapterSavePointSkip(campaignId: string, turnId: string): Promise<boolean> {
    try {
      const read = await this.store.readCampaignRecord(campaignId);
      if (!read.ok) return false;
      if (read.campaign.chapterSavePointSkips.includes(turnId)) return true;
      if (read.campaign.savePoints.some((entry) => entry.turnId === turnId)) return true;
      const now = this.now();
      const updated: Campaign = {
        ...read.campaign,
        chapterSavePointSkips: [...read.campaign.chapterSavePointSkips, turnId].slice(
          -CAMPAIGN_LIMITS.chapterSavePointSkipsMax,
        ),
        updatedAt: now,
      };
      const validated = validateCampaignDocument(updated);
      if (!validated.ok) return false;
      const saved = await this.store.updateCampaign(validated.value, read.record.revision, now);
      return saved !== null;
    } catch {
      return false;
    }
  }

  private async createChapterSavePoint(campaignId: string, turn: TurnDocument): Promise<boolean> {
    if (turn.chapterEnd === null) return true;
    try {
      const read = await this.store.readCampaignRecord(campaignId);
      if (!read.ok) return false;
      if (read.campaign.savePoints.some((entry) => entry.turnId === turn.id)) return true;
      if (read.campaign.savePoints.length >= CAMPAIGN_LIMITS.savePointsMax) {
        await this.recordChapterSavePointSkip(campaignId, turn.id);
        return false;
      }
      const now = this.now();
      const savePointId = `tavola:savepoint:${this.uuid()}`;
      if (savePointId.length > CAMPAIGN_LIMITS.savePointIdMax) {
        await this.recordChapterSavePointSkip(campaignId, turn.id);
        return false;
      }
      const updated: Campaign = {
        ...read.campaign,
        savePoints: [
          ...read.campaign.savePoints,
          {
            id: savePointId,
            name: `Chapter ${turn.chapterEnd}`,
            turnId: turn.id,
            createdAt: now,
          },
        ],
        chapterSavePointSkips: read.campaign.chapterSavePointSkips.filter((id) => id !== turn.id),
        updatedAt: now,
      };
      const validated = validateCampaignDocument(updated);
      if (!validated.ok) {
        await this.recordChapterSavePointSkip(campaignId, turn.id);
        return false;
      }
      const saved = await this.store.updateCampaign(validated.value, read.record.revision, now);
      if (saved !== null) return true;
    } catch {
      // Fall through to record a visible skip outcome.
    }
    await this.recordChapterSavePointSkip(campaignId, turn.id);
    return false;
  }

  private hostMessages(messages: readonly PromptMessage[]): CapabilityLanguageModelMessage[] {
    return messages.map((message) => ({ role: message.role, content: message.content }));
  }

  private async throwIfAborted(signal: AbortSignal): Promise<void> {
    if (signal.aborted) throw new GenerationError(FAILURE_CODES.cancelled, "The request was cancelled.");
  }

  private resolvingCheckId(ctx: ModelJobContext): string {
    if (ctx.requestTuple.kind === "roll" || ctx.requestTuple.kind === "back_off") {
      return ctx.requestTuple.checkId;
    }
    throw new Error("A resolving turn needs a check id.");
  }

  private promptSnapshotForPlan(
    ctx: ModelJobContext,
    effectivePlan: WorldPlan,
    planOption: ReducePlanInput | null,
  ): WorldSnapshot {
    if (planOption === null) return ctx.parentSnapshot;
    let closedIds = new Set<string>();
    let pressureCreate: ValidatedPressureCreate | null = null;
    let promptPlan = effectivePlan;
    if (planOption.mode === "replan") {
      closedIds = new Set(planOption.application.closedIds);
    } else if (planOption.mode === "chapter_replan") {
      if (planOption.copy.mode === "story") {
        // The Story Plan prompt reads the same trimmed snapshot the reducer
        // applies: closed-fact stubs and unreferenced resolved pressures with
        // their own causeLog entries are removed before the new pressure.
        const copy = planOption.copy;
        const built = pruneStorySnapshot(
          storyPlanPruneSnapshot({
            parent: ctx.parentSnapshot,
            plan: effectivePlan,
            counters: ctx.parentSnapshot.counters,
            closedIds: copy.closedIds,
            nextThreadCounter: copy.nextThreadCounter,
          }),
        );
        const pressureCreate = copy.pressureCreate;
        if (pressureCreate !== null && !built.pressures.some((entry) => entry.id === pressureCreate.id)) {
          built.pressures.push({
            id: pressureCreate.id,
            name: pressureCreate.name,
            goal: pressureCreate.goal,
            sign: pressureCreate.sign,
            consequence: pressureCreate.consequence,
            status: pressureCreate.status,
            clock: { ...pressureCreate.clock },
            cadence: pressureCreate.cadence,
            lastMoveStoryPoint: pressureCreate.lastMoveStoryPoint,
            nudgedStoryPoint: pressureCreate.nudgedStoryPoint,
            moves: [...pressureCreate.moves] as [string, string, string, string],
            triggerShown: false,
            recordsDormantAct: null,
          });
        }
        return built;
      }
      closedIds = new Set(planOption.copy.closedIds);
      pressureCreate = planOption.copy.pressureCreate;
      // The effective copy keeps the parent act count for the reducer. The
      // prompt snapshot represents the act being written, so chapterStartAct
      // and stageAct must not sit ahead of plan.actCount.
      promptPlan = { ...effectivePlan, actCount: ctx.parentSnapshot.plan.actCount + 1 };
    } else {
      return ctx.parentSnapshot;
    }
    const built: WorldSnapshot = {
      ...ctx.parentSnapshot,
      plan: promptPlan,
      pressures: [...ctx.parentSnapshot.pressures],
      quests: ctx.parentSnapshot.quests.map((quest) => {
        const involvedIds = [...quest.involvedIds];
        if (quest.threadId !== undefined && closedIds.has(quest.threadId)) {
          const { threadId: _closedLink, ...rest } = quest;
          return { ...rest, involvedIds };
        }
        return { ...quest, involvedIds };
      }),
    };
    if (pressureCreate !== null && !built.pressures.some((entry) => entry.id === pressureCreate.id)) {
      built.pressures.push({
        id: pressureCreate.id,
        name: pressureCreate.name,
        goal: pressureCreate.goal,
        sign: pressureCreate.sign,
        consequence: pressureCreate.consequence,
        status: pressureCreate.status,
        clock: { ...pressureCreate.clock },
        cadence: pressureCreate.cadence,
        lastMoveStoryPoint: pressureCreate.lastMoveStoryPoint,
        nudgedStoryPoint: pressureCreate.nudgedStoryPoint,
        moves: [...pressureCreate.moves] as [string, string, string, string],
        triggerShown: false,
        recordsDormantAct: null,
      });
    }
    return built;
  }

  private buildDecisionInput(
    ctx: ModelJobContext,
    history: PromptHistory,
    snapshot: WorldSnapshot = ctx.parentSnapshot,
  ): DecisionPromptInput {
    if (!ctx.action) throw new Error("An act decision needs an action.");
    return {
      kind: "decision",
      campaign: ctx.campaign,
      snapshot,
      recentTurns: history.decisionTurns,
      action: ctx.action,
      secured: history.securedChecks.map((entry) => entry.stake),
      missed: history.missedChecks.map((entry) => entry.stake),
    };
  }

  private async loadPromptHistory(ctx: ModelJobContext): Promise<PromptHistory> {
    const storyNodes = ctx.pathNodes.filter((node) => node.kind !== "correction");
    const recentNodes = storyNodes.slice(-ACT_RECENT_TURN_WINDOW);
    const recentIds = new Set(recentNodes.map((node) => node.turnId));
    const recentTurns: NarratorHistoryTurn[] = [];
    const loadedIds = new Set<string>();
    const loadedTurns = new Map<string, TurnDocument>();
    const readTurnForHistory = async (turnId: string): Promise<TurnDocument | null> => {
      const cached = loadedTurns.get(turnId);
      if (cached) return cached;
      let read;
      try {
        read = await this.store.readTurn(turnId);
      } catch {
        read = null;
      }
      if (!read || !read.ok || read.turn.campaignId !== ctx.campaignId) return null;
      loadedTurns.set(turnId, read.turn);
      return read.turn;
    };
    for (const node of recentNodes) {
      const turn = await readTurnForHistory(node.turnId);
      if (!turn) continue;
      recentTurns.push({
        storyPoint: turn.storyPoint,
        action: turn.kind === "act" && turn.request.kind === "act" ? turn.request.action : null,
        prose: turn.response.prose,
        recap: turn.response.recap,
        ...(turn.kind === "roll" && turn.roll ? { rollBand: turn.roll.band } : {}),
        ...(turn.kind === "back_off" ? { backOff: true } : {}),
      });
      loadedIds.add(node.turnId);
    }
    const olderRecaps: { storyPoint: number; recap: string }[] = [];
    for (const node of storyNodes) {
      if (recentIds.has(node.turnId) && loadedIds.has(node.turnId)) continue;
      olderRecaps.push({ storyPoint: node.storyPoint, recap: node.recap });
    }
    const decisionTurns = recentTurns
      .filter((turn) => turn.prose.trim().length > 0)
      .slice(-2)
      .map((turn) => ({ storyPoint: turn.storyPoint, action: turn.action ?? null, prose: turn.prose }));
    const replanRecaps = storyNodes.slice(-REPLAN_RECENT_RECAPS).map((node) => ({
      storyPoint: node.storyPoint,
      recap: node.recap,
    }));
    const replanPreviousActions: { kind: TurnActActionKind; text: string }[] = [];
    for (let index = storyNodes.length - 1; index >= 0; index -= 1) {
      if (replanPreviousActions.length >= REPLAN_PREVIOUS_ACTIONS) break;
      const node = storyNodes[index];
      if (!node) continue;
      const turn = await readTurnForHistory(node.turnId);
      if (!turn || turn.kind !== "act" || turn.request.kind !== "act") continue;
      replanPreviousActions.unshift({
        kind: turn.request.action.kind,
        text: turn.request.action.text,
      });
    }
    // Successful check stakes earlier in the current chapter on this parent path.
    // The current check is excluded at prompt assembly. A chapter-ending Turn
    // belongs to the prior chapter and stops the scan.
    const currentChapter = ctx.parentSnapshot.plan.chapter;
    const securedChecks: { checkId: string; stake: string }[] = [];
    for (let index = storyNodes.length - 1; index >= 0; index -= 1) {
      if (securedChecks.length >= NARRATOR_SECURED_MAX_ITEMS + 1) break;
      const node = storyNodes[index];
      if (!node || node.chapterEnd !== null) break;
      const turn = await readTurnForHistory(node.turnId);
      if (!turn || turn.stateAfter.plan.chapter !== currentChapter) continue;
      if (turn.roll === null || !isSuccessBand(turn.roll.band)) continue;
      if (turn.response.check === undefined) continue;
      const stake = turn.response.check.stake.trim();
      if (stake.length === 0) continue;
      securedChecks.push({ checkId: turn.roll.checkId, stake });
    }
    // Recent-present NPC ids: the same chapter walk plus the last 10
    // non-correction story Turns before the parent, crossing a chapter end
    // when needed, plus the parent snapshot. storyNodes excludes corrections,
    // so they do not count toward the 10. The Narrator uses these ids as the
    // lowest knows tier.
    const recentPresentTurns: TurnDocument[] = [];
    let sawChapterEnd = false;
    for (let index = storyNodes.length - 1; index >= 0; index -= 1) {
      const node = storyNodes[index];
      if (!node) continue;
      if (node.chapterEnd !== null) sawChapterEnd = true;
      const turn = await readTurnForHistory(node.turnId);
      if (turn) recentPresentTurns.unshift(turn);
      if (sawChapterEnd && recentPresentTurns.length >= RECENT_PRESENT_TURNS) break;
    }
    const recentPresentIds = recentPresentNpcIds(
      recentPresentTurns,
      currentChapter,
      ctx.parentSnapshot.scene.presentIds,
    );
    // One scene window walk back from the parent on the active path. It stops
    // at and excludes the first Turn that ended a chapter, applied
    // scene.newScene, or changed world time. A success does not reset it.
    const missedChecks: { checkId: string; stake: string }[] = [];
    for (let index = ctx.pathNodes.length - 1; index >= 0; index -= 1) {
      if (missedChecks.length >= NARRATOR_MISSED_MAX_ITEMS + 1) break;
      const node = ctx.pathNodes[index];
      if (!node) continue;
      const turn = await readTurnForHistory(node.turnId);
      if (!turn) break;
      if (turn.chapterEnd !== null) break;
      if (turn.operations.scene?.newScene === true) break;
      if (index === 0) {
        if (turn.stateAfter.time.day !== TIME_DAY_MIN || turn.stateAfter.time.part !== "morning") break;
      } else {
        const parentTurn = await readTurnForHistory(ctx.pathNodes[index - 1]?.turnId ?? "");
        if (!parentTurn) break;
        if (
          turn.stateAfter.time.day !== parentTurn.stateAfter.time.day ||
          turn.stateAfter.time.part !== parentTurn.stateAfter.time.part
        ) {
          break;
        }
      }
      if (turn.roll !== null && isMissBand(turn.roll.band) && turn.response.check !== undefined) {
        const stake = turn.response.check.stake.trim();
        if (stake.length > 0) missedChecks.push({ checkId: turn.roll.checkId, stake });
      }
    }
    // Hold after a win derives from the parent story Turn, skipping corrections.
    // The opening Turn never counts as a win.
    const choicesPlan = ctx.parentSnapshot.plan;
    const storyChoices: { chapter: number; choice: string }[] = [];
    for (const node of storyNodes) {
      const chapterEnd = node.chapterEnd;
      if (chapterEnd === null || chapterEnd === undefined) continue;
      if (chapterEnd < choicesPlan.storyStartChapter || chapterEnd >= choicesPlan.chapter) continue;
      const turn = await readTurnForHistory(node.turnId);
      const card = turn?.chapterCard ?? null;
      if (card === null || card.choice === null || card.story !== choicesPlan.story) continue;
      if (card.choice.trim().length === 0) continue;
      storyChoices.push({ chapter: card.storyChapter, choice: card.choice });
    }
    storyChoices.sort((left, right) => left.chapter - right.chapter);
    let holdAfterWin = false;
    let arrivalHold = false;
    const holdAncestor = skipAncestor(ctx.pathNodes, ctx.parentId);
    if (holdAncestor !== null && holdAncestor.kind !== "opening") {
      const holdTurn = await readTurnForHistory(holdAncestor.turnId);
      if (holdTurn !== null) {
        const successRoll = holdTurn.roll !== null && isSuccessBand(holdTurn.roll.band);
        const questResolved = holdTurn.operations.quests.some(
          (entry) => entry.op === "update" && entry.changes.status === "resolved",
        );
        const threadAdvanced = holdTurn.operations.threads.advanced.length > 0;
        const closedMainId = holdTurn.stateAfter.plan.pendingChapterEnd;
        const mainClosedByPlayer =
          closedMainId !== null &&
          holdTurn.operations.threads.closed.includes(closedMainId) &&
          holdTurn.direction?.kind !== "world_resolves";
        holdAfterWin = successRoll || questResolved || threadAdvanced || mainClosedByPlayer;
        // Narrow arrival hold: only a roll win or resolved quest holds the
        // arrival, and only until N+3. Thread progress never holds the arrival.
        arrivalHold = successRoll || questResolved;
      }
    }
    // Opening-area scenery is derived from the active turn chain and plan state.
    const parentPlan = ctx.parentSnapshot.plan;
    const sceneryBase = {
      kind: ctx.kind,
      parentActCount: parentPlan.actCount,
      chapter: parentPlan.chapter,
      opening: parentPlan.opening,
    };
    let openingScenery = false;
    if (openingSceneryWindowOpen(sceneryBase)) {
      const branchTurns: OpeningSceneryBranchTurn[] = [];
      let branchReadable = true;
      for (const node of storyNodes) {
        if (node.kind === "opening") continue;
        const turn = await readTurnForHistory(node.turnId);
        if (turn === null) {
          // Optional scenery fails closed when an active-branch Turn is unreadable.
          branchReadable = false;
          break;
        }
        const newScene = turn.operations.scene?.newScene === true;
        branchTurns.push({ kind: node.kind, newScene });
        if (newScene) break;
      }
      openingScenery = branchReadable && openingSceneryIncluded({ ...sceneryBase, branchTurns });
    }
    let skipFrom: MoveSkipFrom | null = null;
    const ancestor = skipAncestor(ctx.pathNodes, ctx.parentId);
    if (ancestor) {
      let moveShown = false;
      let moveDelivered = false;
      let pushDelivered = false;
      const turn = await readTurnForHistory(ancestor.turnId);
      if (turn) {
        moveShown = turn.move?.outcome === "shown" || turn.move?.ack === "shown";
        moveDelivered = turn.move !== null;
        pushDelivered = turn.push !== null;
      }
      skipFrom = {
        kind: ancestor.kind as MoveTurnKind,
        moveShown,
        moveDelivered,
        pushDelivered,
      };
    }
    return {
      recentTurns,
      olderRecaps,
      decisionTurns,
      replanRecaps,
      replanPreviousActions,
      storyChoices,
      skipFrom,
      openingScenery,
      securedChecks,
      missedChecks,
      recentPresentIds,
      holdAfterWin,
      arrivalHold,
    };
  }

  private async runDecisionStep(
    ctx: ModelJobContext,
    signal: AbortSignal,
    input: DecisionPromptInput,
    snapshot: WorldSnapshot,
    timing: TimingState,
  ): Promise<DecisionStepResult> {
    const maxTokens = promptTokenBudget(ctx.recordsModel);
    const fitted = fitSideMessages(input, { maxTokens });
    if (!fitted.ok) {
      return {
        info: { status: "failed", model: null, failureCode: FAILURE_CODES.capacity },
        offer: null,
        notices: [this.checkDecisionFailedNotice()],
      };
    }
    if (timing.startedAt === null) timing.startedAt = this.now();
    try {
      const outcome = await generateWithRepair<DecisionCallValue>({
        model: ctx.recordsModel,
        signal,
        promptTokenBudget: maxTokens,
        promptCuts: fitted.cuts,
        buildFirstMessages: () => this.hostMessages(fitted.messages),
        buildRepairMessages: ({ previousOutput, formatErrors }) => {
          const repair = fitSideMessages(input, {
            maxTokens,
            repair: { previousOutput, formatErrors },
          });
          if (!repair.ok) throw new GenerationError(FAILURE_CODES.capacity, CAPACITY_ERROR_MESSAGE);
          return this.hostMessages(repair.messages);
        },
        captureRawOutput: ctx.campaign.storeRawModelOutput,
        evaluate: (raw) => {
          const validation = validateCheckDecision(raw, {
            pressures: existingFromSnapshot(snapshot).pressures,
            traits: ctx.campaign.traits,
            ...(ctx.action !== null ? { actionKind: ctx.action.kind } : {}),
          });
          if (!validation.ok) {
            return {
              ok: false,
              failure: "format",
              formatErrors: validation.formatErrors,
              semanticErrors: [],
              repairIssues: validation.formatErrors,
            };
          }
          if (validation.status === "check") {
            return {
              ok: true,
              value: {
                status: "check",
                offer: validation.offer,
                linkDropped: validation.linkDropped,
                edgeDropped: validation.edgeDropped,
              },
              semanticErrors: [],
            };
          }
          if (validation.status === "none") {
            return {
              ok: true,
              value: { status: "none", checkDropped: validation.checkDropped },
              semanticErrors: [],
            };
          }
          return {
            ok: true,
            value: { status: "failed", failureCode: validation.failureCode },
            semanticErrors: [],
          };
        },
      });
      const modelInfo = modelInfoFromMetrics(outcome.metrics, ctx.campaign.storeRawModelOutput);
      const value = outcome.result;
      if (value.status === "check" && value.offer) {
        const notices: Notice[] = [];
        if (value.linkDropped) {
          notices.push(
            makeNotice(
              NOTICE_CODES.checkLinkDropped,
              "checkDecision.pressureId",
              "An inactive pressure link was removed.",
            ),
          );
        }
        if (value.edgeDropped) {
          notices.push(
            makeNotice(
              NOTICE_CODES.checkEdgeDropped,
              "checkDecision.edge",
              "An unknown character trait label was ignored.",
            ),
          );
        }
        return {
          info: { status: "check", model: modelInfo, failureCode: null },
          offer: cloneCheckOffer(value.offer),
          notices,
        };
      }
      if (value.status === "none") {
        return {
          info: { status: "none", model: modelInfo, failureCode: null },
          offer: null,
          notices: value.checkDropped
            ? [
                makeNotice(
                  NOTICE_CODES.checkDropped,
                  "checkDecision.tier",
                  "A routine Say check was dropped.",
                ),
              ]
            : [],
        };
      }
      return {
        info: {
          status: "failed",
          model: modelInfo,
          failureCode: value.failureCode ?? CHECK_DECISION_FAILED_FAILURE_CODE,
        },
        offer: null,
        notices: [this.checkDecisionFailedNotice()],
      };
    } catch (error) {
      if (error instanceof GenerationError && error.code === FAILURE_CODES.cancelled) throw error;
      const failureCode = error instanceof GenerationError ? error.code : FAILURE_CODES.internal;
      const model =
        error instanceof GenerationError && error.metrics
          ? modelInfoFromMetrics(error.metrics, ctx.campaign.storeRawModelOutput)
          : null;
      return {
        info: { status: "failed", model, failureCode },
        offer: null,
        notices: [this.checkDecisionFailedNotice()],
      };
    }
  }

  private checkDecisionFailedNotice(): Notice {
    return makeNotice(
      NOTICE_CODES.checkDecisionFailed,
      "checkDecision",
      CHECK_DECISION_FAILED_NOTICE_MESSAGE,
    );
  }

  // Opening Plan traits are a best-effort queued write after the opening Turn
  // commits. They are kept only while Campaign traits is still null; a failed
  // or lost write leaves traits null with no recovery copy or retry.
  private async writeOpeningTraits(campaignId: string, traits: CampaignTraits): Promise<void> {
    try {
      const read = await this.store.readCampaignRecord(campaignId);
      if (!read.ok) return;
      if (read.campaign.traits !== null) return;
      const now = this.now();
      const updated: Campaign = {
        ...read.campaign,
        traits: { strengths: [...traits.strengths], weakness: traits.weakness },
        updatedAt: now,
      };
      const validation = validateCampaignDocument(updated);
      if (!validation.ok) return;
      await this.store.updateCampaign(validation.value, read.record.revision, now);
    } catch {
      // Traits stay null when this best-effort write fails.
    }
  }

  private async runNarratorStep(
    ctx: ModelJobContext,
    signal: AbortSignal,
    input: NarratorPromptInput,
    timing: TimingState,
  ): Promise<NarratorStepResult> {
    const maxTokens = promptTokenBudget(ctx.model);
    const fitted = fitNarratorMessages(input, maxTokens);
    if (!fitted.ok) {
      throw new GenerationError(FAILURE_CODES.promptCapacity, NARRATOR_PROMPT_CAPACITY_MESSAGE);
    }
    if (timing.startedAt === null) timing.startedAt = this.now();
    const outcome = await generateText({
      model: ctx.model,
      signal,
      promptTokenBudget: maxTokens,
      promptCuts: fitted.cuts,
      buildMessages: () => this.hostMessages(fitted.messages),
      captureRawOutput: ctx.campaign.storeRawModelOutput,
    });
    const normalized = normalizeNarratorProse(outcome.content);
    if (!normalized.ok) {
      throw new GenerationError(
        FAILURE_CODES.semanticInvalid,
        "The story prose was empty or too long.",
        outcome.metrics,
      );
    }
    timing.proseReadyAt = this.now();
    return { prose: normalized.prose, metrics: outcome.metrics };
  }

  private reduceOptionsFor(
    ctx: ModelJobContext,
    skipFrom: MoveSkipFrom | null,
    notices: readonly Notice[],
    extra: {
      planOption?: ReducePlanInput | null;
      deliveredPushThreadId?: string | null;
      direction?: TurnDirection | null;
      moveHold?: boolean;
      recordsFailed?: boolean;
    } = {},
  ): ReduceSnapshotOptions {
    return {
      kind: ctx.kind,
      rngKey: ctx.rngKey,
      parent: ctx.parentSnapshot,
      storyPoint: ctx.storyPoint,
      rulesVersion: ctx.rulesVersion,
      seed: ctx.campaign.seed,
      sha256: sha256Hex,
      notices,
      ...(ctx.kind === "roll" || ctx.kind === "back_off"
        ? {
            checkId: this.resolvingCheckId(ctx),
            parentChapterReplanPressureId: ctx.parentChapterReplanPressureId,
          }
        : {}),
      ...(ctx.regeneration !== undefined ? { regeneration: ctx.regeneration } : {}),
      ...(skipFrom !== null ? { skipFrom } : {}),
      ...(extra.planOption !== null && extra.planOption !== undefined ? { plan: extra.planOption } : {}),
      ...(typeof extra.deliveredPushThreadId === "string" && extra.deliveredPushThreadId.length > 0
        ? { deliveredPushThreadId: extra.deliveredPushThreadId }
        : {}),
      ...(extra.direction !== undefined ? { direction: extra.direction } : {}),
      ...(extra.moveHold === true ? { moveHold: true } : {}),
      ...(extra.recordsFailed === true ? { recordsFailed: true } : {}),
    };
  }

  private async runRecordsStep(
    ctx: ModelJobContext,
    signal: AbortSignal,
    input: RecordsPromptInput,
    context: {
      opening: boolean;
      prose: string;
      checkOffer: CheckOffer | null;
      skipFrom: MoveSkipFrom | null;
      existing: ExistingRecords;
      planOption: ReducePlanInput | null;
      deliveredPushThreadId: string | null;
      direction: TurnDirection | null;
      moveHold: boolean;
    },
  ): Promise<RecordsStepResult> {
    const outputTokenCap = recordsOutputTokenCap(ctx.recordsModel);
    const maxTokens = promptTokenBudget(ctx.recordsModel, outputTokenCap);
    const fitted = fitSideMessages(input, { maxTokens });
    if (!fitted.ok) {
      return this.recordsFailure(ctx, context, {
        failureCode: FAILURE_CODES.capacity,
        model: null,
        baseNotices: [],
      });
    }
    const checkPending = isPausedCheckAct(ctx.kind, context.checkOffer);
    try {
      const attemptRecords = () =>
        generateWithRepair<RecordsCallValue>({
          model: ctx.recordsModel,
          signal,
          outputTokenCap,
          promptTokenBudget: maxTokens,
          promptCuts: fitted.cuts,
          buildFirstMessages: () => this.hostMessages(fitted.messages),
          buildRepairMessages: ({ previousOutput, formatErrors }) => {
            const repair = fitSideMessages(input, {
              maxTokens,
              repair: { previousOutput, formatErrors },
            });
            if (!repair.ok) throw new GenerationError(FAILURE_CODES.capacity, CAPACITY_ERROR_MESSAGE);
            return this.hostMessages(repair.messages);
          },
          captureRawOutput: ctx.campaign.storeRawModelOutput,
          evaluate: (raw) => {
            const validation = validateRecordsResponse(raw, {
              probeId: ctx.requestId,
              opening: context.opening,
              existing: context.existing,
              parentSceneLocation: ctx.parentSnapshot.scene?.location ?? "Location not recorded",
              parentTime: ctx.parentSnapshot.time,
              playerName: ctx.campaign.playerName,
              checkPending,
            });
            if (!validation.ok) {
              return {
                ok: false,
                failure: "format",
                formatErrors: validation.formatErrors,
                semanticErrors: validation.semanticErrors,
                repairIssues: validation.formatErrors,
              };
            }
            return {
              ok: true,
              value: { response: validation.value, notices: validation.notices },
              semanticErrors: validation.semanticErrors,
            };
          },
        });
      let outcome: GeneratorOutcome<RecordsCallValue> | null = null;
      let retriedEmptyExhaustion = false;
      while (outcome === null) {
        try {
          outcome = await attemptRecords();
        } catch (error) {
          const emptyExhaustion =
            error instanceof GenerationError &&
            error.code === FAILURE_CODES.capacity &&
            error.metrics?.noUsableText === true;
          if (!retriedEmptyExhaustion && emptyExhaustion) {
            retriedEmptyExhaustion = true;
            continue;
          }
          throw error;
        }
      }
      const modelInfo = modelInfoFromMetrics(outcome.metrics, ctx.campaign.storeRawModelOutput);
      const responseValue = outcome.result.response;
      const responseWithCheck: ProbeResponse = {
        ...responseValue,
        ...(context.checkOffer !== null ? { check: cloneCheckOffer(context.checkOffer) } : {}),
      };
      if (checkPending) responseWithCheck.suggestions = [];
      const reduced = reduceSnapshotResponse(
        responseWithCheck,
        this.reduceOptionsFor(ctx, context.skipFrom, outcome.result.notices, {
          planOption: context.planOption,
          deliveredPushThreadId: context.deliveredPushThreadId,
          direction: context.direction,
          moveHold: context.moveHold,
        }),
      );
      if (!reduced.ok) {
        return this.recordsFailure(ctx, context, {
          failureCode: reduced.code,
          model: modelInfo,
          baseNotices: [],
        });
      }
      const responseCheck =
        reduced.resolvedOffer !== null
          ? cloneCheckOffer(reduced.resolvedOffer)
          : ctx.kind === "roll" && context.checkOffer !== null
            ? cloneCheckOffer(context.checkOffer)
            : undefined;
      const response: ProbeResponse = {
        ...responseWithCheck,
        ...(responseCheck !== undefined ? { check: cloneCheckOffer(responseCheck) } : {}),
      };
      if (responseCheck === undefined) delete response.check;
      return {
        response,
        notices: reduced.notices,
        records: { status: "applied", model: modelInfo, failureCode: null },
        failureCode: null,
        snapshot: reduced.snapshot,
        operations: reduced.operations,
        move: reduced.move,
        chapterEnd: reduced.chapterEnd,
        chapterChoice: reduced.chapterChoice,
        roll: reduced.roll,
      };
    } catch (error) {
      if (error instanceof GenerationError && error.code === FAILURE_CODES.cancelled) throw error;
      const failureCode = error instanceof GenerationError ? error.code : FAILURE_CODES.internal;
      const model =
        error instanceof GenerationError && error.metrics
          ? modelInfoFromMetrics(error.metrics, ctx.campaign.storeRawModelOutput)
          : null;
      return this.recordsFailure(ctx, context, { failureCode, model, baseNotices: [] });
    }
  }

  // Fallback Ideas when Records fails. The player still gets actionable
  // suggestions derived from the reduced snapshot so a Records failure never
  // leaves the composer without Ideas. These are generic on purpose: they do
  // not pretend Records succeeded and never reference unrecorded state.
  private fallbackSuggestions(snapshot: WorldSnapshot): { kind: "say" | "do"; text: string }[] {
    const suggestions: { kind: "say" | "do"; text: string }[] = [];
    // Dead stays free text in world semantics; only this fallback refuses to address a dead person.
    const presentNpc = snapshot.npcs.find(
      (npc) =>
        npc.id !== PLAYER_REF &&
        snapshot.scene.presentIds.includes(npc.id) &&
        npc.knownToPlayer &&
        npc.status !== "dead" &&
        !isInactiveNpcStatus(npc.status),
    );
    if (presentNpc !== undefined) {
      suggestions.push({
        kind: "say",
        text: truncateModelText(
          `I ask ${presentNpc.name} what they make of this.`,
          PROBE_LIMITS.suggestionTextMax,
        ),
      });
    }
    suggestions.push({
      kind: "do",
      text: truncateModelText(
        "I take a moment to look around and take stock.",
        PROBE_LIMITS.suggestionTextMax,
      ),
    });
    return suggestions;
  }

  private recordsFailure(
    ctx: ModelJobContext,
    context: {
      opening: boolean;
      prose: string;
      checkOffer: CheckOffer | null;
      skipFrom: MoveSkipFrom | null;
      existing: ExistingRecords;
      planOption: ReducePlanInput | null;
      deliveredPushThreadId: string | null;
      direction: TurnDirection | null;
      moveHold: boolean;
    },
    input: { failureCode: string; model: TurnModelInfo | null; baseNotices: readonly Notice[] },
  ): RecordsStepResult {
    const changes: ValidatedChanges = {
      npcs: [],
      quests: [],
      facts: [],
      pressures: [],
      threads: { advanced: [], closed: [] },
    };
    const emptyResponse: ProbeResponse = {
      recap: "",
      suggestions: [],
      usedComplication: false,
      changes,
      ...(context.checkOffer !== null ? { check: cloneCheckOffer(context.checkOffer) } : {}),
    };
    const reduced = reduceSnapshotResponse(
      emptyResponse,
      this.reduceOptionsFor(ctx, context.skipFrom, [], {
        planOption: context.planOption,
        deliveredPushThreadId: context.deliveredPushThreadId,
        direction: context.direction,
        moveHold: context.moveHold,
        recordsFailed: true,
      }),
    );
    if (!reduced.ok) {
      throw new GenerationError(FAILURE_CODES.stateOverBudget, STATE_OVER_BUDGET_ERROR_MESSAGE);
    }
    const responseCheck =
      reduced.resolvedOffer !== null
        ? cloneCheckOffer(reduced.resolvedOffer)
        : ctx.kind === "roll" && context.checkOffer !== null
          ? cloneCheckOffer(context.checkOffer)
          : undefined;
    const response: ProbeResponse = {
      recap: recapFromProse(context.prose),
      suggestions: reduced.snapshot.pendingCheck !== null ? [] : this.fallbackSuggestions(reduced.snapshot),
      usedComplication: false,
      changes,
      ...(responseCheck !== undefined ? { check: cloneCheckOffer(responseCheck) } : {}),
    };
    const failedNotice = makeNotice(
      NOTICE_CODES.recordsFailed,
      "records",
      "Story saved. Records were not updated for this turn. Use Correct in People, Quests, or Facts, or regenerate the turn in History.",
    );
    return {
      response,
      notices: [...input.baseNotices, failedNotice, ...reduced.notices],
      records: { status: "failed", model: input.model, failureCode: input.failureCode },
      failureCode: input.failureCode,
      snapshot: reduced.snapshot,
      operations: reduced.operations,
      move: reduced.move,
      chapterEnd: reduced.chapterEnd,
      chapterChoice: reduced.chapterChoice,
      roll: reduced.roll,
    };
  }

  private async handleJobError(ctx: ModelJobContext, error: unknown, signal: AbortSignal): Promise<void> {
    const current = this.jobs.getJob(ctx.jobId);
    if (current?.status === "cancelled") return;
    const abortError = error instanceof GenerationError && error.code === FAILURE_CODES.cancelled;
    if (signal.aborted || abortError) {
      this.jobs.markFailed(ctx.jobId, {
        code: FAILURE_CODES.interrupted,
        message: `The ${kindLabel(ctx.kind)} was interrupted before publication.`,
      });
      return;
    }
    const mapped =
      error instanceof GenerationError
        ? mapGenerationError(error, ctx.kind)
        : { code: FAILURE_CODES.internal, message: `The ${kindLabel(ctx.kind)} failed.` };
    this.jobs.markFailed(ctx.jobId, mapped);
    this.logger.warn("Tavola %s failed (%s)", ctx.kind, mapped.code);
    const openingFailure =
      ctx.kind === "opening" ? openingFailureRecord(mapped.code, mapped.message, this.now()) : undefined;
    await scheduleClearInflight(
      this.queue,
      this.store,
      ctx.campaignId,
      ctx.requestId,
      this.now,
      openingFailure,
    );
  }

  private async handlePublicationFailure(ctx: ModelJobContext, turnCreated: boolean): Promise<void> {
    try {
      if (turnCreated) {
        try {
          await this.store.removeTurnById(ctx.turnId);
        } catch {
          // The unindexed Turn stays harmless storage if removal fails.
        }
      }
    } catch {
      // Ignore.
    }
    try {
      const openingFailure =
        ctx.kind === "opening"
          ? openingFailureRecord(
              FAILURE_CODES.publicationFailed,
              "The turn could not be published.",
              this.now(),
            )
          : undefined;
      await clearInflightForRequest(
        this.store,
        ctx.campaignId,
        ctx.requestId,
        this.now,
        undefined,
        openingFailure,
      );
    } catch {
      // The next admission recovers a leftover inflight marker.
    }
    try {
      this.jobs.markFailed(ctx.jobId, {
        code: FAILURE_CODES.publicationFailed,
        message: "The turn could not be published.",
      });
    } catch {
      // Ignore.
    }
    try {
      this.logger.warn("Tavola %s publication failed for campaign %s", ctx.kind, ctx.campaignId);
    } catch {
      // Ignore.
    }
  }

  private async publishModelTurn(
    ctx: ModelJobContext,
    result: ModelJobResult,
    signal: AbortSignal,
  ): Promise<void> {
    if (signal.aborted) {
      this.jobs.markFailed(ctx.jobId, {
        code: FAILURE_CODES.interrupted,
        message: `The ${kindLabel(ctx.kind)} was interrupted before publication.`,
      });
      return;
    }
    const createdAt = this.now();
    const chapterCard = await this.buildChapterCard(ctx, {
      direction: result.direction,
      chapterEnd: result.chapterEnd,
      chapterChoice: result.chapterChoice,
      recap: result.response.recap,
    });
    const turn: TurnDocument = {
      schemaVersion: TURN_SCHEMA_VERSION,
      id: ctx.turnId,
      campaignId: ctx.campaignId,
      parentId: ctx.parentId,
      kind: ctx.kind,
      requestId: ctx.requestId,
      requestHash: ctx.requestHash,
      request: ctx.requestTuple,
      storyPoint: ctx.storyPoint,
      rulesVersion: ctx.rulesVersion,
      response: {
        prose: result.response.prose,
        recap: result.response.recap,
        suggestions: result.response.suggestions.map((suggestion) => ({
          kind: suggestion.kind,
          text: suggestion.text,
        })),
        ...(result.response.check !== undefined ? { check: result.response.check } : {}),
      },
      roll: result.roll,
      backOff: result.backOff,
      move: result.move,
      operations: result.operations,
      notices: boundNotices(result.notices),
      model: modelInfoFromMetrics(result.modelMetrics, ctx.campaign.storeRawModelOutput),
      records: result.records,
      checkDecision: result.checkDecision,
      planCall: result.planCall,
      push: result.push,
      direction: result.direction,
      chapterEnd: result.chapterEnd,
      chapterCard,
      chapterReplanCopy: result.chapterReplanCopy,
      timing: {
        requestedAt: result.timing.requestedAt,
        startedAt: result.timing.startedAt,
        proseReadyAt: result.timing.proseReadyAt,
      },
      stateAfter: result.stateAfter,
      createdAt,
    };
    const turnBudget = fitTurnDocumentToBudget(turn, ctx.rulesVersion);
    if (!turnBudget.ok) {
      try {
        const openingFailure =
          ctx.kind === "opening"
            ? openingFailureRecord(turnBudget.code, "The turn exceeds the document budget.", this.now())
            : undefined;
        await clearInflightForRequest(
          this.store,
          ctx.campaignId,
          ctx.requestId,
          this.now,
          undefined,
          openingFailure,
        );
      } catch {
        // The next admission recovers a leftover inflight marker.
      }
      try {
        this.jobs.markFailed(ctx.jobId, {
          code: turnBudget.code,
          message: "The turn exceeds the document budget.",
        });
      } catch {
        // Ignore.
      }
      try {
        this.logger.warn("Tavola %s exceeded the turn budget for campaign %s", ctx.kind, ctx.campaignId);
      } catch {
        // Ignore.
      }
      return;
    }
    if (signal.aborted) {
      this.jobs.markFailed(ctx.jobId, {
        code: FAILURE_CODES.interrupted,
        message: `The ${kindLabel(ctx.kind)} was interrupted before publication.`,
      });
      return;
    }
    const turnValidation = validateTurnDocument(turnBudget.turn, {
      parentSnapshot: ctx.parentSnapshot,
    });
    if (!turnValidation.ok) {
      await this.handlePublicationFailure(ctx, false);
      return;
    }
    const publication = await this.publishTurn(
      ctx.campaignId,
      turnValidation.value,
      ctx.guardHeadTurnId,
      ctx.kind === "opening"
        ? openingFailureRecord(
            FAILURE_CODES.publicationFailed,
            "The turn could not be published.",
            this.now(),
          )
        : undefined,
    );
    switch (publication.outcome) {
      case "committed":
        if (!publication.headMoved) {
          this.logger.warn("Tavola %s indexed an alternative because the head changed.", ctx.kind);
        }
        if (ctx.kind === "opening" && result.openingTraits !== null) {
          await this.writeOpeningTraits(ctx.campaignId, result.openingTraits);
        }
        try {
          await this.createChapterSavePoint(ctx.campaignId, turnValidation.value);
        } catch {
          // The chapter save point is best effort and never blocks the turn.
        }
        this.jobs.markCommitted(ctx.jobId, ctx.turnId);
        this.notifyTurnCommitted(ctx.campaignId, ctx.turnId);
        return;
      case "interrupted":
        this.jobs.markFailed(ctx.jobId, {
          code: FAILURE_CODES.interrupted,
          message: `The ${kindLabel(ctx.kind)} was interrupted before publication.`,
        });
        this.logger.warn("Tavola %s publication stopped because the inflight marker changed.", ctx.kind);
        return;
      case "ambiguous":
        this.jobs.markFailed(ctx.jobId, {
          code: FAILURE_CODES.publicationUnverified,
          message: UNVERIFIED_PUBLICATION_MESSAGE,
        });
        this.logger.warn(
          "Tavola %s publication could not verify Progress for campaign %s",
          ctx.kind,
          ctx.campaignId,
        );
        return;
      case "rejected":
      case "unpublished":
        this.jobs.markFailed(ctx.jobId, {
          code: FAILURE_CODES.publicationFailed,
          message: "The turn could not be published.",
        });
        this.logger.warn("Tavola %s publication failed for campaign %s", ctx.kind, ctx.campaignId);
        return;
    }
  }
}
