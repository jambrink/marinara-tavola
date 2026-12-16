import { prepareCampaignFirstMutation, validateCampaignDocument, type Campaign } from "../core/campaign.ts";
import { isPlainObject, type ValidationIssue } from "../core/issues.ts";
import { TURN_ID_PREFIX, isValidTurnId } from "../core/ids.ts";
import { createEmptyWorldSnapshot, type WorldSnapshot } from "../core/world.ts";
import { boundNotices, makeNotice } from "../core/notices.ts";
import { evaluateOpeningResponse, openingRepairIssues, type OpeningOutcome } from "../core/opening.ts";
import { evaluateActResponse, actRepairIssues, type ActOutcome } from "../core/act.ts";
import { CHECK_ID_PATTERN } from "../core/check.ts";
import {
  evaluateBackOffResponse,
  evaluateRollResponse,
  backOffRepairIssues,
  rollRepairIssues,
  type BackOffOutcome,
  type RollOutcome,
} from "../core/check-turns.ts";
import { applyCorrection, canonicalizeCorrectionEdits, type CorrectionEdit } from "../core/correction.ts";
import { targetCheckWasRevealed } from "../core/history.ts";
import { deliveredMoveForTurn } from "../core/moves.ts";
import { copiedCheckForTarget, copiedMoveForTarget, type RegenerationPolicy } from "../core/regenerate.ts";
import { rulesForVersion, RULES_VERSION } from "../core/rules.ts";
import {
  checkCorrectionCommitBudget,
  checkTurnDocumentBudget,
  fitSnapshotToBudget,
  recordIdsIn,
  snapshotBudgetCharacters,
} from "../core/budget.ts";
import {
  buildOpeningMessages,
  buildOpeningRepairMessages,
  fitActMessages,
  fitActRepairMessages,
  type ActPromptInput,
  type ActPromptRecap,
  type ActPromptTurn,
} from "../core/prompt.ts";
import { PROBE_LIMITS, type ActActionKind } from "../core/limits.ts";
import {
  PROGRESS_SCHEMA_VERSION,
  type Progress,
  type ProgressInflight,
  type ProgressNode,
} from "../core/progress.ts";
import {
  CAPACITY_ERROR_MESSAGE,
  ProbeError,
  UNKNOWN_CONTEXT_PROMPT_BUDGET_TOKENS,
  computeMaxTokens,
  createInitialMetrics,
  generateWithRepair,
  type GeneratorEvaluation,
  type GeneratorOutcome,
  type ProbeMetrics,
} from "./generator.ts";
import type {
  CapabilityDocumentRecord,
  CapabilityLanguageModelHost,
  CapabilityResolvedLanguageModel,
  CapabilityRuntimeLogger,
} from "./host-types.ts";
import { invalidInput, issue, type RouteResult } from "./http.ts";
import {
  REQUEST_ID_PATTERN,
  deriveRngKey,
  openingRequestTuple,
  requestHashForTuple,
  sha256Hex,
} from "./identity.ts";
import { ProbeJobManager, type ProbeJobError, type TurnJobKind, type TurnJobLookup } from "./jobs.ts";
import { resolveNarratorModel } from "./model-resolve.ts";
import { CampaignQueue } from "./queue.ts";
import { clearInflightForRequest, recoverCampaignProgress, scheduleClearInflight } from "./recovery.ts";
import type { CampaignRecordRead, TavolaDocumentStore } from "./store.ts";
import {
  TURN_SCHEMA_VERSION,
  validateTurnDocument,
  type TurnActRequestTuple,
  type TurnBackOffRequestTuple,
  type TurnCorrectionRequestTuple,
  type TurnDocument,
  type TurnModelInfo,
  type TurnOpeningRequestTuple,
  type TurnRequestTuple,
  type TurnRollRequestTuple,
} from "../core/turn.ts";

export type OpeningSuccessOutcome = Extract<OpeningOutcome, { ok: true }>;
export type ActSuccessOutcome = Extract<ActOutcome, { ok: true }>;
export type RollSuccessOutcome = Extract<RollOutcome, { ok: true }>;
export type BackOffSuccessOutcome = Extract<BackOffOutcome, { ok: true }>;
type ModelSuccessOutcome =
  OpeningSuccessOutcome | ActSuccessOutcome | RollSuccessOutcome | BackOffSuccessOutcome;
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
// Conservative character estimate for one prompt token. Real tokenizers may be
// close to this value; the Engine's fitContext check remains the final gate.
export const PROMPT_CHARACTERS_PER_TOKEN = 3;

export interface TurnPipelineDeps {
  store: TavolaDocumentStore;
  queue: CampaignQueue;
  jobs: ProbeJobManager;
  languageModels: CapabilityLanguageModelHost;
  logger: CapabilityRuntimeLogger;
  now: () => string;
  uuid: () => string;
  nextSeed: () => string;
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
  kind: TurnJobKind;
  parentSnapshot: WorldSnapshot;
  action: { kind: ActActionKind; text: string } | null;
  pathNodes: ProgressNode[];
  regeneration?: RegenerationPolicy;
}

export type OpeningBodyValidation =
  { ok: true; requestId: string } | { ok: false; issues: ValidationIssue[] };

export type ActBodyValidation =
  | {
      ok: true;
      requestId: string;
      expectedHeadRequestId: string;
      action: { kind: ActActionKind; text: string };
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
  if (!isPlainObject(body)) {
    return { ok: false, issues: [issue("", "input.type")] };
  }
  const allowed = ["requestId", "expectedHeadRequestId"];
  const issues: ValidationIssue[] = [];
  for (const key of Object.keys(body)) {
    if (!allowed.includes(key)) issues.push(issue(key, "unknown_key"));
  }
  let requestId: string | null = null;
  if (typeof body.requestId !== "string" || !REQUEST_ID_PATTERN.test(body.requestId)) {
    issues.push(issue("requestId", "requestId.invalid"));
  } else {
    requestId = body.requestId;
  }
  if (
    Object.prototype.hasOwnProperty.call(body, "expectedHeadRequestId") &&
    body.expectedHeadRequestId !== null
  ) {
    issues.push(issue("expectedHeadRequestId", "expectedHeadRequestId.invalid"));
  }
  if (issues.length > 0 || requestId === null) return { ok: false, issues };
  return { ok: true, requestId };
}

export function validateActBody(body: unknown): ActBodyValidation {
  if (!isPlainObject(body)) {
    return { ok: false, issues: [issue("", "input.type")] };
  }
  const allowed = ["requestId", "expectedHeadRequestId", "action"];
  const issues: ValidationIssue[] = [];
  for (const key of Object.keys(body)) {
    if (!allowed.includes(key)) issues.push(issue(key, "unknown_key"));
  }
  let requestId: string | null = null;
  if (typeof body.requestId !== "string" || !REQUEST_ID_PATTERN.test(body.requestId)) {
    issues.push(issue("requestId", "requestId.invalid"));
  } else {
    requestId = body.requestId;
  }
  let expectedHeadRequestId: string | null = null;
  if (
    typeof body.expectedHeadRequestId !== "string" ||
    !REQUEST_ID_PATTERN.test(body.expectedHeadRequestId)
  ) {
    issues.push(issue("expectedHeadRequestId", "expectedHeadRequestId.invalid"));
  } else {
    expectedHeadRequestId = body.expectedHeadRequestId;
  }
  let action: { kind: ActActionKind; text: string } | null = null;
  if (!isPlainObject(body.action)) {
    issues.push(issue("action", "action.type"));
  } else {
    for (const key of Object.keys(body.action)) {
      if (key !== "kind" && key !== "text") issues.push(issue(`action.${key}`, "unknown_key"));
    }
    const kind = body.action.kind;
    const text = body.action.text;
    let kindValid = false;
    if (typeof kind !== "string" || (kind !== "say" && kind !== "do" && kind !== "try")) {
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
        action = { kind: kind as ActActionKind, text: trimmed };
      }
    }
  }
  if (issues.length > 0) return { ok: false, issues };
  if (!requestId || !expectedHeadRequestId || !action) {
    return { ok: false, issues: [issue("", "input.type")] };
  }
  return { ok: true, requestId, expectedHeadRequestId, action };
}

export function validateResolvingBody(body: unknown): ResolvingBodyValidation {
  if (!isPlainObject(body)) {
    return { ok: false, issues: [issue("", "input.type")] };
  }
  const allowed = ["requestId", "expectedHeadRequestId", "checkId"];
  const issues: ValidationIssue[] = [];
  for (const key of Object.keys(body)) {
    if (!allowed.includes(key)) issues.push(issue(key, "unknown_key"));
  }
  let requestId: string | null = null;
  if (typeof body.requestId !== "string" || !REQUEST_ID_PATTERN.test(body.requestId)) {
    issues.push(issue("requestId", "requestId.invalid"));
  } else {
    requestId = body.requestId;
  }
  let expectedHeadRequestId: string | null = null;
  if (
    typeof body.expectedHeadRequestId !== "string" ||
    !REQUEST_ID_PATTERN.test(body.expectedHeadRequestId)
  ) {
    issues.push(issue("expectedHeadRequestId", "expectedHeadRequestId.invalid"));
  } else {
    expectedHeadRequestId = body.expectedHeadRequestId;
  }
  let checkId: string | null = null;
  if (typeof body.checkId !== "string" || !CHECK_ID_PATTERN.test(body.checkId)) {
    issues.push(issue("checkId", "checkId.invalid"));
  } else {
    checkId = body.checkId;
  }
  if (issues.length > 0 || !requestId || !expectedHeadRequestId || !checkId) {
    return { ok: false, issues: issues.length > 0 ? issues : [issue("", "input.type")] };
  }
  return { ok: true, requestId, expectedHeadRequestId, checkId };
}

export function validateCorrectionBody(body: unknown): CorrectionBodyValidation {
  if (!isPlainObject(body)) {
    return { ok: false, issues: [issue("", "input.type")] };
  }
  const allowed = ["requestId", "expectedHeadRequestId", "edits"];
  const issues: ValidationIssue[] = [];
  for (const key of Object.keys(body)) {
    if (!allowed.includes(key)) issues.push(issue(key, "unknown_key"));
  }
  let requestId: string | null = null;
  if (typeof body.requestId !== "string" || !REQUEST_ID_PATTERN.test(body.requestId)) {
    issues.push(issue("requestId", "requestId.invalid"));
  } else {
    requestId = body.requestId;
  }
  let expectedHeadRequestId: string | null = null;
  if (
    typeof body.expectedHeadRequestId !== "string" ||
    !REQUEST_ID_PATTERN.test(body.expectedHeadRequestId)
  ) {
    issues.push(issue("expectedHeadRequestId", "expectedHeadRequestId.invalid"));
  } else {
    expectedHeadRequestId = body.expectedHeadRequestId;
  }
  const parsed = canonicalizeCorrectionEdits(body.edits);
  if (!parsed.ok) issues.push(...parsed.errors);
  if (issues.length > 0 || !parsed.ok || requestId === null || expectedHeadRequestId === null) {
    return { ok: false, issues: issues.length > 0 ? issues : [issue("", "input.type")] };
  }
  return { ok: true, requestId, expectedHeadRequestId, edits: parsed.edits };
}

export function validateRegenerateBody(body: unknown): RegenerateBodyValidation {
  if (!isPlainObject(body)) {
    return { ok: false, issues: [issue("", "input.type")] };
  }
  const allowed = ["requestId", "targetTurnId", "expectedHeadRequestId"];
  const issues: ValidationIssue[] = [];
  for (const key of Object.keys(body)) {
    if (!allowed.includes(key)) issues.push(issue(key, "unknown_key"));
  }
  let requestId: string | null = null;
  if (typeof body.requestId !== "string" || !REQUEST_ID_PATTERN.test(body.requestId)) {
    issues.push(issue("requestId", "requestId.invalid"));
  } else {
    requestId = body.requestId;
  }
  let expectedHeadRequestId: string | null = null;
  if (
    typeof body.expectedHeadRequestId !== "string" ||
    !REQUEST_ID_PATTERN.test(body.expectedHeadRequestId)
  ) {
    issues.push(issue("expectedHeadRequestId", "expectedHeadRequestId.invalid"));
  } else {
    expectedHeadRequestId = body.expectedHeadRequestId;
  }
  let targetTurnId: string | null = null;
  if (!isValidTurnId(body.targetTurnId)) {
    issues.push(issue("targetTurnId", "targetTurnId.invalid"));
  } else {
    targetTurnId = body.targetTurnId;
  }
  if (issues.length > 0 || !requestId || !expectedHeadRequestId || !targetTurnId) {
    return { ok: false, issues: issues.length > 0 ? issues : [issue("", "input.type")] };
  }
  return { ok: true, requestId, targetTurnId, expectedHeadRequestId };
}

export function promptCharacterBudget(model: CapabilityResolvedLanguageModel): number {
  const promptTokens =
    model.maxContext === null
      ? UNKNOWN_CONTEXT_PROMPT_BUDGET_TOKENS
      : Math.max(0, model.maxContext - computeMaxTokens(model.maxOutputTokens));
  return promptTokens * PROMPT_CHARACTERS_PER_TOKEN;
}

function usageNumber(value: number | null): number | null {
  if (value === null) return null;
  if (!Number.isFinite(value) || value < 0) return null;
  return Math.floor(Math.min(value, 1_000_000_000));
}

function modelInfoFromMetrics(metrics: ProbeMetrics): TurnModelInfo {
  const modelName = (metrics.modelName || "unknown").slice(0, 200);
  const providerImplementation = (metrics.providerImplementation || "unknown").slice(0, 200);
  return {
    modelName,
    providerImplementation,
    usage: {
      promptTokens: usageNumber(metrics.promptTokens),
      outputTokens: usageNumber(metrics.outputTokens),
      reasoningTokens: usageNumber(metrics.reasoningTokens),
    },
    latencyMs:
      typeof metrics.latencyMs === "number" && Number.isFinite(metrics.latencyMs) && metrics.latencyMs >= 0
        ? metrics.latencyMs
        : 0,
    finishReason: typeof metrics.finishReason === "string" ? metrics.finishReason.slice(0, 60) : null,
    repairAttempted: metrics.repairAttempted,
    repairSucceeded: metrics.repairSucceeded,
  };
}

function kindLabel(kind: TurnJobKind): string {
  if (kind === "opening") return "opening";
  if (kind === "act") return "act";
  if (kind === "roll") return "roll";
  return "back off";
}

function mapGenerationError(error: unknown, kind: TurnJobKind): ProbeJobError {
  if (error instanceof ProbeError) {
    if (error.code === "cancelled") {
      return {
        code: "cancelled",
        message: kind === "opening" ? "The opening was cancelled." : `The ${kindLabel(kind)} was cancelled.`,
      };
    }
    if (error.code === "semantic_invalid") {
      return {
        code: "semantic_invalid",
        message:
          kind === "opening"
            ? "The model response could not establish a playable opening after one repair attempt."
            : "The model response could not be committed after one repair attempt.",
      };
    }
    return { code: error.code, message: error.message };
  }
  return { code: "internal", message: `The ${kindLabel(kind)} failed.` };
}

function openingEvaluate(
  raw: unknown,
  input: { requestId: string; rngKey: string; parent: WorldSnapshot },
): GeneratorEvaluation<OpeningSuccessOutcome> {
  const outcome = evaluateOpeningResponse({
    raw,
    probeId: input.requestId,
    rngKey: input.rngKey,
    parent: input.parent,
    storyPoint: 1,
    rulesVersion: 1,
  });
  if (outcome.ok) {
    return { ok: true, value: outcome, semanticErrors: outcome.semanticErrors };
  }
  return {
    ok: false,
    failure: outcome.failure,
    formatErrors: outcome.formatErrors,
    semanticErrors: outcome.semanticErrors,
    repairIssues: openingRepairIssues(outcome),
  };
}

function actEvaluate(raw: unknown, ctx: ModelJobContext): GeneratorEvaluation<ActSuccessOutcome> {
  const outcome = evaluateActResponse({
    raw,
    probeId: ctx.requestId,
    rngKey: ctx.rngKey,
    parent: ctx.parentSnapshot,
    storyPoint: ctx.storyPoint,
    rulesVersion: ctx.rulesVersion,
    ...(ctx.action ? { actionKind: ctx.action.kind } : {}),
    seed: ctx.campaign.seed,
    sha256: sha256Hex,
    ...(ctx.regeneration ? { regeneration: ctx.regeneration } : {}),
  });
  if (outcome.ok) {
    return { ok: true, value: outcome, semanticErrors: outcome.semanticErrors };
  }
  return {
    ok: false,
    failure: outcome.failure,
    formatErrors: outcome.formatErrors,
    semanticErrors: outcome.semanticErrors,
    repairIssues: actRepairIssues(outcome),
  };
}

function resolvingCheckId(ctx: ModelJobContext): string {
  if (ctx.requestTuple.kind === "roll" || ctx.requestTuple.kind === "back_off") {
    return ctx.requestTuple.checkId;
  }
  throw new Error("A resolving turn needs a check id.");
}

function rollEvaluate(raw: unknown, ctx: ModelJobContext): GeneratorEvaluation<RollSuccessOutcome> {
  const outcome = evaluateRollResponse({
    raw,
    probeId: ctx.requestId,
    rngKey: ctx.rngKey,
    parent: ctx.parentSnapshot,
    storyPoint: ctx.storyPoint,
    rulesVersion: ctx.rulesVersion,
    checkId: resolvingCheckId(ctx),
    seed: ctx.campaign.seed,
    sha256: sha256Hex,
    ...(ctx.regeneration ? { regeneration: ctx.regeneration } : {}),
  });
  if (outcome.ok) {
    return { ok: true, value: outcome, semanticErrors: outcome.semanticErrors };
  }
  return {
    ok: false,
    failure: outcome.failure === "invalid_request" ? "response_semantic" : outcome.failure,
    formatErrors: outcome.formatErrors,
    semanticErrors: outcome.semanticErrors,
    repairIssues: rollRepairIssues(outcome),
  };
}

function backOffEvaluate(raw: unknown, ctx: ModelJobContext): GeneratorEvaluation<BackOffSuccessOutcome> {
  const outcome = evaluateBackOffResponse({
    raw,
    probeId: ctx.requestId,
    rngKey: ctx.rngKey,
    parent: ctx.parentSnapshot,
    storyPoint: ctx.storyPoint,
    rulesVersion: ctx.rulesVersion,
    checkId: resolvingCheckId(ctx),
    seed: ctx.campaign.seed,
    sha256: sha256Hex,
    ...(ctx.regeneration ? { regeneration: ctx.regeneration } : {}),
  });
  if (outcome.ok) {
    return { ok: true, value: outcome, semanticErrors: outcome.semanticErrors };
  }
  return {
    ok: false,
    failure: outcome.failure === "invalid_request" ? "response_semantic" : outcome.failure,
    formatErrors: outcome.formatErrors,
    semanticErrors: outcome.semanticErrors,
    repairIssues: backOffRepairIssues(outcome),
  };
}

function settingsSnapshotOf(campaign: Campaign): Campaign {
  return {
    ...campaign,
    savePoints: campaign.savePoints.map((entry) => ({ ...entry })),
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
  private readonly jobs: ProbeJobManager;
  private readonly languageModels: CapabilityLanguageModelHost;
  private readonly logger: CapabilityRuntimeLogger;
  private readonly now: () => string;
  private readonly uuid: () => string;
  private readonly nextSeed: () => string;

  constructor(deps: TurnPipelineDeps) {
    this.store = deps.store;
    this.queue = deps.queue;
    this.jobs = deps.jobs;
    this.languageModels = deps.languageModels;
    this.logger = deps.logger;
    this.now = deps.now;
    this.uuid = deps.uuid;
    this.nextSeed = deps.nextSeed;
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
    action: { kind: ActActionKind; text: string },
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
            body: { error: "request_mismatch", message: "This request id was used for a different request." },
          };
        }
        return this.replayLookup(campaignId, requestId, committedNode.requestHash, progress);
      }
    }
    return null;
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
        body: { error: "not_found", message: "The regenerate target turn was not found." },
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
        body: { error: "not_found", message: "The regenerate target turn was not found." },
      };
    }
    if (targetNode.kind === "correction") {
      return {
        status: 409,
        body: { error: "regenerate_correction", message: "A correction turn cannot be regenerated." },
      };
    }
    if (targetNode.lost === true) {
      return {
        status: 409,
        body: { error: "regenerate_lost", message: "The regenerate target turn was lost." },
      };
    }
    const targetRead = await this.store.readTurn(targetTurnId);
    if (!targetRead.ok) {
      if (targetRead.reason === "not_found") {
        return {
          status: 409,
          body: { error: "regenerate_lost", message: "The regenerate target turn could not be loaded." },
        };
      }
      return {
        status: 500,
        body: { error: "stored_invalid", message: "The regenerate target turn document is not valid." },
      };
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
        body: { error: "stored_invalid", message: "The regenerate target turn does not match progress." },
      };
    }
    const requestTuple = built.tuple;
    const requestHash = requestHashForTuple(requestTuple);

    const active = this.jobs.activeJobForCampaign(campaignId);
    if (active) {
      return { status: 409, body: { error: "job_running", jobId: active } };
    }

    const headResult = this.headNodeFor(progress);
    if (!headResult.ok) {
      if (progress.headTurnId === null) {
        return {
          status: 409,
          body: {
            error: "head_conflict",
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
          error: "regenerate_revealed",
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
    let action: { kind: ActActionKind; text: string } | null;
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
          body: { error: "stored_invalid", message: "The regenerate target has no parent turn." },
        };
      }
      const parentRead = await this.store.readTurn(parentId);
      if (!parentRead.ok || parentRead.turn.campaignId !== campaignId) {
        return {
          status: 409,
          body: {
            error: "regenerate_lost",
            message: "The parent turn for this regenerate target could not be loaded.",
          },
        };
      }
      guardHeadTurnId = parentId;
      rewindHeadId = parentId;
      parentSnapshot = parentRead.turn.stateAfter;
      pathNodes = pathNodesFromHead(progress, parentId);
      storyPoint = targetNode.storyPoint;
      rulesVersion = targetTurn.rulesVersion;
      action =
        targetTurn.request.kind === "act"
          ? { kind: targetTurn.request.action.kind, text: targetTurn.request.action.text }
          : null;
    }

    const persisted = await this.persistFirstMutation(campaign, read);
    if (!persisted.ok) return persisted.result;
    const settingsSnapshot = settingsSnapshotOf(persisted.campaign);
    const resolved = await resolveNarratorModel(this.languageModels, this.logger, settingsSnapshot);
    if (!resolved.ok) return resolved.result;

    const turnId = `${TURN_ID_PREFIX}${this.uuid()}`;
    const jobId = this.uuid();
    if (!isValidTurnId(turnId) || !REQUEST_ID_PATTERN.test(jobId) || !settingsSnapshot.seed) {
      return { status: 500, body: { error: "internal", message: "Could not create the turn identity." } };
    }
    // Check job capacity before rewinding the head. The create call below still
    // enforces capacity under races and restores the original head on failure.
    const capacity = this.jobs.checkCreateCapacity(campaignId, jobId);
    if (capacity) {
      if (capacity.code === "job_running") {
        return { status: 409, body: { error: "job_running", jobId: capacity.activeJobId } };
      }
      return {
        status: 429,
        body: { error: "busy", message: "Too many jobs. Try again after a job expires." },
      };
    }
    const startedAt = this.now();
    const kind = targetNode.kind;
    const inflight: ProgressInflight = {
      requestId,
      requestHash,
      turnId,
      kind,
      parentId,
      guardHeadTurnId,
      regenerateTargetId: targetNode.turnId,
      startedAt,
    };
    const inflightFailure = await this.storeInflight(
      campaignId,
      progress,
      recovery.record,
      inflight,
      startedAt,
      "Could not store the turn marker.",
      rewindHeadId,
    );
    if (inflightFailure) return inflightFailure;

    const regeneration: RegenerationPolicy = {
      ...(kind === "act" ? { copiedCheck: copiedCheckForTarget(targetTurn) } : {}),
      storedMove: copiedMoveForTarget(targetTurn),
    };
    const context: ModelJobContext = {
      jobId,
      campaignId,
      requestId,
      requestHash,
      requestTuple,
      turnId,
      rngKey,
      storyPoint,
      rulesVersion,
      parentId,
      guardHeadTurnId,
      campaign: settingsSnapshot,
      model: resolved.model,
      kind,
      parentSnapshot,
      action,
      pathNodes,
      regeneration,
    };

    const created = this.jobs.createTurnJob({
      jobId,
      campaignId,
      requestId,
      requestHash,
      turnId,
      kind,
      execute: (signal) => this.runModelJob(context, signal),
    });
    if (!created.ok) {
      await clearInflightForRequest(this.store, campaignId, requestId, this.now, headNode.turnId);
      if (created.code === "job_running") {
        return { status: 409, body: { error: "job_running", jobId: created.activeJobId } };
      }
      return {
        status: 429,
        body: { error: "busy", message: "Too many jobs. Try again after a job expires." },
      };
    }
    this.logger.info("Tavola %s regenerate started for campaign %s", kind, campaignId);
    return { status: 202, body: { jobId, turnId, requestId } };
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
          result: { status: 404, body: { error: "not_found", message: "Campaign not found." } },
        };
      }
      if (read.reason === "unsupported") {
        return {
          ok: false,
          result: {
            status: 409,
            body: { error: "unsupported", message: "This campaign uses a newer schema version." },
          },
        };
      }
      return {
        ok: false,
        result: {
          status: 500,
          body: { error: "stored_invalid", message: "The stored campaign document is not valid." },
        },
      };
    }
    if (read.campaign.lifecycle === "importing") {
      return {
        ok: false,
        result: {
          status: 409,
          body: { error: "not_ready", message: "This campaign is not ready to start." },
        },
      };
    }
    const campaign = read.campaign;

    const recovery = await recoverCampaignProgress(this.store, this.jobs, campaign, this.now);
    if (!recovery.ok) {
      if (recovery.reason === "invalid_progress") {
        return {
          ok: false,
          result: {
            status: 500,
            body: { error: "stored_invalid", message: "The stored progress document is not valid." },
          },
        };
      }
      return {
        ok: false,
        result: { status: 409, body: { error: "conflict", message: "The campaign changed. Try again." } },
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
      return { status: 409, body: { error: "job_running", jobId: active } };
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
          body: { error: "request_mismatch", message: "This request id was used for a different request." },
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
          body: { error: "request_mismatch", message: "This request id was used for a different request." },
        };
      }
      // A lost node's Turn body is gone, so there is no result to point at.
      if (committedNode.lost === true) {
        return {
          status: 409,
          body: { error: "turn_lost", message: "The stored turn for this request was lost." },
        };
      }
      // The node is indexed, but its body may have been removed. Read it by its
      // known id (never list) before reporting it as committed.
      let body;
      try {
        body = await this.store.readTurn(committedNode.turnId);
      } catch {
        return { status: 500, body: { error: "internal", message: "The stored turn could not be checked." } };
      }
      if (!body.ok && body.reason === "not_found") {
        return {
          status: 409,
          body: { error: "turn_lost", message: "The stored turn for this request was lost." },
        };
      }
      if (!body.ok || body.turn.campaignId !== campaignId) {
        return {
          status: 500,
          body: { error: "stored_invalid", message: "The stored turn document is not valid." },
        };
      }
      return { status: 200, body: { status: "committed", turnId: committedNode.turnId } };
    }

    // An unverified job is not a result. Progress decides the replay: a landed
    // node is committed above, and a missing one is interrupted after recovery.
    if (existingJob && existingJob.error?.code !== "publication_unverified") {
      if (existingJob.requestHash !== requestHash) {
        return {
          status: 409,
          body: { error: "request_mismatch", message: "This request id was used for a different request." },
        };
      }
      if (existingJob.status === "committed") {
        return {
          status: 200,
          body: { status: "committed", turnId: existingJob.committedTurnId ?? existingJob.turnId },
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
          body: { error: "request_mismatch", message: "This request id was used for a different request." },
        };
      }
      return {
        status: 409,
        body: {
          error: "interrupted",
          message: "This request was interrupted before it finished. Start a new request.",
        },
      };
    }

    const interrupted = progress?.interrupted.find((entry) => entry.requestId === requestId);
    if (interrupted) {
      if (interrupted.requestHash !== requestHash) {
        return {
          status: 409,
          body: { error: "request_mismatch", message: "This request id was used for a different request." },
        };
      }
      return {
        status: 409,
        body: {
          error: "interrupted",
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
          body: { error: "internal", message: "Could not prepare the campaign document." },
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
            error: "conflict",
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
        };
        await this.store.createProgress(newProgress, startedAt);
      } else {
        const updated: Progress = {
          ...progress,
          inflight,
          ...(rewindHeadId !== undefined ? { headTurnId: rewindHeadId } : {}),
        };
        const saved = await this.store.updateProgress(updated, record.revision, startedAt);
        if (!saved) {
          const latest = await this.store.readProgress(campaignId);
          return {
            status: 409,
            body: {
              error: "conflict",
              currentRevision: latest.ok && latest.record ? latest.record.revision : undefined,
            },
          };
        }
      }
    } catch {
      return { status: 500, body: { error: "internal", message: failureMessage } };
    }
    return null;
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
          error: "not_draft",
          message: "This campaign already has a committed opening. Start a new turn instead.",
        },
      };
    }

    const persisted = await this.persistFirstMutation(campaign, read);
    if (!persisted.ok) return persisted.result;
    const settingsSnapshot = settingsSnapshotOf(persisted.campaign);

    const resolved = await resolveNarratorModel(this.languageModels, this.logger, settingsSnapshot);
    if (!resolved.ok) return resolved.result;

    const turnId = `${TURN_ID_PREFIX}${this.uuid()}`;
    const jobId = this.uuid();
    if (!isValidTurnId(turnId) || !REQUEST_ID_PATTERN.test(jobId) || !settingsSnapshot.seed) {
      return { status: 500, body: { error: "internal", message: "Could not create the opening identity." } };
    }
    const rngKey = deriveRngKey(settingsSnapshot.seed, turnId);
    const startedAt = this.now();
    const guardHeadTurnId = progress?.headTurnId ?? null;
    const inflight: ProgressInflight = {
      requestId,
      requestHash,
      turnId,
      kind: "opening",
      parentId: null,
      guardHeadTurnId,
      regenerateTargetId: null,
      startedAt,
    };

    const inflightFailure = await this.storeInflight(
      campaignId,
      progress,
      recovery.record,
      inflight,
      startedAt,
      "Could not store the opening marker.",
    );
    if (inflightFailure) return inflightFailure;

    const context: ModelJobContext = {
      jobId,
      campaignId,
      requestId,
      requestHash,
      requestTuple,
      turnId,
      rngKey,
      storyPoint: 1,
      rulesVersion: 1,
      parentId: null,
      guardHeadTurnId,
      campaign: settingsSnapshot,
      model: resolved.model,
      kind: "opening",
      parentSnapshot: createEmptyWorldSnapshot({ rngKey, storyPoint: 1, rulesVersion: 1 }),
      action: null,
      pathNodes: [],
    };

    const created = this.jobs.createTurnJob({
      jobId,
      campaignId,
      requestId,
      requestHash,
      turnId,
      kind: "opening",
      execute: (signal) => this.runModelJob(context, signal),
    });
    if (!created.ok) {
      await clearInflightForRequest(this.store, campaignId, requestId, this.now);
      if (created.code === "job_running") {
        return { status: 409, body: { error: "job_running", jobId: created.activeJobId } };
      }
      return {
        status: 429,
        body: { error: "busy", message: "Too many jobs. Try again after a job expires." },
      };
    }
    this.logger.info("Tavola opening started for campaign %s", campaignId);
    return { status: 202, body: { jobId, turnId, requestId } };
  }

  private headNodeFor(
    progress: Progress | null,
  ): { ok: true; node: ProgressNode } | { ok: false; result: RouteResult } {
    if (!progress || progress.headTurnId === null) {
      return {
        ok: false,
        result: {
          status: 409,
          body: { error: "no_opening", message: "Start the opening before playing a turn." },
        },
      };
    }
    const node = progress.nodes.find((entry) => entry.turnId === progress.headTurnId);
    if (!node) {
      return {
        ok: false,
        result: {
          status: 500,
          body: { error: "stored_invalid", message: "The stored progress document is not valid." },
        },
      };
    }
    return { ok: true, node };
  }

  private headConflict(headNode: ProgressNode): RouteResult {
    return {
      status: 409,
      body: {
        error: "head_conflict",
        message: "The campaign head changed. Refresh and try again.",
        headTurnId: headNode.turnId,
        headRequestId: headNode.requestId,
      },
    };
  }

  private async loadHeadTurn(
    campaignId: string,
    headNode: ProgressNode,
  ): Promise<{ ok: true; turn: TurnDocument } | { ok: false; result: RouteResult }> {
    const read = await this.store.readTurn(headNode.turnId);
    if (!read.ok || read.turn.campaignId !== campaignId) {
      return {
        ok: false,
        result: {
          status: 500,
          body: { error: "stored_invalid", message: "The head turn document is not valid." },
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
        body: { error: "no_opening", message: "Start the opening before playing a turn." },
      };
    }
    const pendingCheck = headTurn.stateAfter.pendingCheck;
    if (requestTuple.kind === "act") {
      if (pendingCheck !== null) {
        return {
          status: 409,
          body: {
            error: "check_pending",
            message: "Resolve the pending check with Roll or Back off before playing another action.",
            checkId: pendingCheck.id,
          },
        };
      }
    } else if (pendingCheck === null || pendingCheck.id !== requestTuple.checkId) {
      return {
        status: 409,
        body: {
          error: "check_not_pending",
          message: "The requested check is not pending on the current head.",
        },
      };
    }

    const persisted = await this.persistFirstMutation(campaign, read);
    if (!persisted.ok) return persisted.result;
    const settingsSnapshot = settingsSnapshotOf(persisted.campaign);

    const resolved = await resolveNarratorModel(this.languageModels, this.logger, settingsSnapshot);
    if (!resolved.ok) return resolved.result;

    const turnId = `${TURN_ID_PREFIX}${this.uuid()}`;
    const jobId = this.uuid();
    if (!isValidTurnId(turnId) || !REQUEST_ID_PATTERN.test(jobId) || !settingsSnapshot.seed) {
      return { status: 500, body: { error: "internal", message: "Could not create the turn identity." } };
    }
    const rngKey = deriveRngKey(settingsSnapshot.seed, turnId);
    const storyPoint = headTurn.stateAfter.storyPoint + 1;
    const rulesVersion = headTurn.stateAfter.rulesVersion;
    const startedAt = this.now();
    const guardHeadTurnId = headNode.turnId;
    const kind = requestTuple.kind;
    const inflight: ProgressInflight = {
      requestId,
      requestHash,
      turnId,
      kind,
      parentId: headNode.turnId,
      guardHeadTurnId,
      regenerateTargetId: null,
      startedAt,
    };

    const inflightFailure = await this.storeInflight(
      campaignId,
      progress,
      recovery.record,
      inflight,
      startedAt,
      "Could not store the turn marker.",
    );
    if (inflightFailure) return inflightFailure;

    const context: ModelJobContext = {
      jobId,
      campaignId,
      requestId,
      requestHash,
      requestTuple,
      turnId,
      rngKey,
      storyPoint,
      rulesVersion,
      parentId: headNode.turnId,
      guardHeadTurnId,
      campaign: settingsSnapshot,
      model: resolved.model,
      kind,
      parentSnapshot: headTurn.stateAfter,
      action: requestTuple.kind === "act" ? requestTuple.action : null,
      pathNodes: pathNodesFromHead(progress, headNode.turnId),
    };

    const created = this.jobs.createTurnJob({
      jobId,
      campaignId,
      requestId,
      requestHash,
      turnId,
      kind,
      execute: (signal) => this.runModelJob(context, signal),
    });
    if (!created.ok) {
      await clearInflightForRequest(this.store, campaignId, requestId, this.now);
      if (created.code === "job_running") {
        return { status: 409, body: { error: "job_running", jobId: created.activeJobId } };
      }
      return {
        status: 429,
        body: { error: "busy", message: "Too many jobs. Try again after a job expires." },
      };
    }
    this.logger.info("Tavola %s started for campaign %s", kind, campaignId);
    return { status: 202, body: { jobId, turnId, requestId } };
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
        body: { error: "no_opening", message: "Start the opening before playing a turn." },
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
      return { status: 500, body: { error: "internal", message: "Could not create the turn identity." } };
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
        beats: [],
        recap,
        choices: [],
      },
      roll: null,
      backOff: null,
      move: null,
      operations: { npcs: [], quests: [], facts: [], pressures: [] },
      notices: boundNotices([makeNotice("correction_applied", "", "Player correction applied.")]),
      model: null,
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
          error: "over_budget",
          code: budget.code,
          message: "The correction exceeds the document budget.",
        },
      };
    }
    const turnValidation = validateTurnDocument(turn);
    if (!turnValidation.ok) {
      return {
        status: 500,
        body: { error: "internal", message: "Could not prepare the correction turn." },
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
        return { status: 409, body: { error: "conflict", message: "The campaign changed. Try again." } };
      case "unpublished":
        return {
          status: 500,
          body: { error: "publication_failed", message: "The correction could not be published." },
        };
      case "ambiguous":
        // The Progress write may have landed. The Turn body and inflight marker
        // stay for recovery. Sending the same request id again resolves it: the
        // committed node is returned, or the request is reported as interrupted.
        return {
          status: 503,
          body: {
            error: "publication_unverified",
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
  ): Promise<TurnPublication> {
    const turnId = turn.id;
    const requestId = turn.requestId;
    const abandon = async () => {
      await this.removeUnindexedTurn(turnId);
      await this.clearInflightQuietly(campaignId, requestId);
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
    const nextProgress: Progress = {
      ...current,
      headTurnId: guardMatches ? turnId : current.headTurnId,
      nodes: [...current.nodes, progressNodeFromTurn(turn)],
      inflight: null,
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

  private async clearInflightQuietly(campaignId: string, requestId: string): Promise<void> {
    try {
      await clearInflightForRequest(this.store, campaignId, requestId, this.now);
    } catch {
      // The next admission recovers a leftover inflight marker.
    }
  }

  private async runModelJob(ctx: ModelJobContext, signal: AbortSignal): Promise<void> {
    let outcome: GeneratorOutcome<ModelSuccessOutcome>;
    try {
      outcome =
        ctx.kind === "opening"
          ? await this.generateOpening(ctx, signal)
          : await this.generateModelTurn(ctx, signal);
    } catch (error) {
      await this.handleGenerationFailure(ctx, error);
      return;
    }
    if (!this.jobs.beginCommitting(ctx.jobId)) return;
    try {
      await this.queue.run(ctx.campaignId, () => this.publishModelTurn(ctx, outcome.result, outcome.metrics));
    } catch {
      try {
        await this.queue.run(ctx.campaignId, () => this.handlePublicationFailure(ctx, true));
      } catch {
        // Publication cleanup must never throw. Failure marking is the last step.
        try {
          this.jobs.markFailed(ctx.jobId, {
            code: "publication_failed",
            message: "The turn could not be published.",
          });
        } catch {
          // Ignore.
        }
      }
    }
  }

  private async generateOpening(
    ctx: ModelJobContext,
    signal: AbortSignal,
  ): Promise<GeneratorOutcome<ModelSuccessOutcome>> {
    return generateWithRepair<OpeningSuccessOutcome>({
      model: ctx.model,
      signal,
      reasoningEffort: null,
      mode: "opening",
      buildFirstMessages: () =>
        buildOpeningMessages(ctx.campaign, { ...(ctx.regeneration ? { regeneration: true } : {}) }),
      buildRepairMessages: ({ previousOutput, formatErrors }) =>
        buildOpeningRepairMessages({
          campaign: ctx.campaign,
          previousOutput,
          formatErrors,
          ...(ctx.regeneration ? { regeneration: true } : {}),
        }),
      evaluate: (raw) =>
        openingEvaluate(raw, { requestId: ctx.requestId, rngKey: ctx.rngKey, parent: ctx.parentSnapshot }),
    });
  }

  private async buildModelPromptInput(ctx: ModelJobContext): Promise<ActPromptInput> {
    const storyNodes = ctx.pathNodes.filter((node) => node.kind !== "correction");
    const recentNodes = storyNodes.slice(-ACT_RECENT_TURN_WINDOW);
    const loadedRecentIds = new Set<string>();
    const recentTurns: ActPromptTurn[] = [];
    for (const node of recentNodes) {
      const read = await this.store.readTurn(node.turnId);
      if (!read.ok || read.turn.campaignId !== ctx.campaignId) continue;
      const turn = read.turn;
      if (node.kind === "opening" && turn.request.kind === "opening") {
        recentTurns.push({
          storyPoint: turn.storyPoint,
          action: null,
          beats: turn.response.beats,
        });
        loadedRecentIds.add(node.turnId);
        continue;
      }
      if (node.kind === "act" && turn.request.kind === "act") {
        recentTurns.push({
          storyPoint: turn.storyPoint,
          action: turn.request.action,
          beats: turn.response.beats,
        });
        loadedRecentIds.add(node.turnId);
        continue;
      }
      if (node.kind === "roll" && turn.request.kind === "roll" && turn.roll) {
        recentTurns.push({
          storyPoint: turn.storyPoint,
          action: null,
          beats: turn.response.beats,
          roll: {
            dice: [...turn.roll.dice],
            total: turn.roll.total,
            band: turn.roll.band,
          },
        });
        loadedRecentIds.add(node.turnId);
        continue;
      }
      if (node.kind === "back_off" && turn.request.kind === "back_off" && turn.backOff) {
        recentTurns.push({
          storyPoint: turn.storyPoint,
          action: null,
          beats: turn.response.beats,
          backOff: true,
        });
        loadedRecentIds.add(node.turnId);
      }
    }
    // A recent node whose body could not be loaded keeps its Progress recap so
    // the story point is never lost from the prompt.
    const pathRecaps: ActPromptRecap[] = storyNodes
      .filter((node) => !loadedRecentIds.has(node.turnId))
      .map((node) => ({ storyPoint: node.storyPoint, recap: node.recap }));
    const rulesVersion = ctx.rulesVersion ?? RULES_VERSION;
    const rules = rulesForVersion(rulesVersion);
    if (!rules) throw new Error("Unsupported rules version.");
    const promptInput: ActPromptInput = {
      campaign: ctx.campaign,
      snapshot: ctx.parentSnapshot,
      pathRecaps,
      recentTurns,
      carriedEvents: ctx.parentSnapshot.carriedEvents,
    };
    if (ctx.regeneration) {
      const pending = ctx.parentSnapshot.pendingCheck;
      let copiedCheck = null;
      if (ctx.kind === "act") {
        copiedCheck = ctx.regeneration.copiedCheck?.offer ?? null;
      } else if (ctx.kind === "roll" || ctx.kind === "back_off") {
        if (!pending) throw new Error("A resolving job needs a pending check.");
        copiedCheck = pending.offer;
      }
      promptInput.regeneration = { check: copiedCheck, move: ctx.regeneration.storedMove };
    } else {
      const deliveredMove = deliveredMoveForTurn({
        parent: ctx.parentSnapshot,
        storyPoint: ctx.storyPoint,
        rulesVersion,
        rules,
        seed: ctx.campaign.seed,
        sha256: sha256Hex,
      });
      if (!deliveredMove.ok) throw new Error("Could not prepare the world move.");
      promptInput.move = deliveredMove.move;
    }
    if (ctx.kind === "roll") {
      const pending = ctx.parentSnapshot.pendingCheck;
      if (!pending) throw new Error("A roll job needs a pending check.");
      promptInput.roll = { checkId: pending.id, offer: pending.offer, result: pending.result };
    } else if (ctx.kind === "back_off") {
      const pending = ctx.parentSnapshot.pendingCheck;
      if (!pending) throw new Error("A back off job needs a pending check.");
      promptInput.backOff = { checkId: pending.id, offer: pending.offer };
    } else {
      if (!ctx.action) throw new Error("An act job needs an action.");
      promptInput.action = ctx.action;
    }
    return promptInput;
  }

  private async generateModelTurn(
    ctx: ModelJobContext,
    signal: AbortSignal,
  ): Promise<GeneratorOutcome<ModelSuccessOutcome>> {
    const promptInput = await this.buildModelPromptInput(ctx);
    const maxCharacters = promptCharacterBudget(ctx.model);
    const fitted = fitActMessages(promptInput, maxCharacters);
    if (!fitted.ok) {
      throw new ProbeError("capacity", CAPACITY_ERROR_MESSAGE, createInitialMetrics(ctx.model, null, "turn"));
    }
    const evaluate = (
      raw: unknown,
    ):
      | GeneratorEvaluation<ActSuccessOutcome>
      | GeneratorEvaluation<RollSuccessOutcome>
      | GeneratorEvaluation<BackOffSuccessOutcome> => {
      if (ctx.kind === "roll") return rollEvaluate(raw, ctx);
      if (ctx.kind === "back_off") return backOffEvaluate(raw, ctx);
      return actEvaluate(raw, ctx);
    };
    return generateWithRepair<ModelSuccessOutcome>({
      model: ctx.model,
      signal,
      reasoningEffort: null,
      mode: "turn",
      buildFirstMessages: () => fitted.messages,
      buildRepairMessages: ({ previousOutput, formatErrors }) => {
        const repair = fitActRepairMessages(promptInput, {
          maxCharacters,
          previousOutput,
          formatErrors,
        });
        if (!repair.ok) {
          throw new ProbeError(
            "capacity",
            CAPACITY_ERROR_MESSAGE,
            createInitialMetrics(ctx.model, null, "turn"),
          );
        }
        return repair.messages;
      },
      evaluate: evaluate as (raw: unknown) => GeneratorEvaluation<ModelSuccessOutcome>,
    });
  }

  private async handleGenerationFailure(ctx: ModelJobContext, error: unknown): Promise<void> {
    const current = this.jobs.getJob(ctx.jobId);
    if (
      !current ||
      current.status === "cancelled" ||
      current.status === "committed" ||
      current.status === "failed"
    ) {
      return;
    }
    const mapped = mapGenerationError(error, ctx.kind);
    if (mapped.code === "cancelled") {
      const cancelled = this.jobs.cancel(ctx.jobId, ctx.kind);
      if (cancelled?.changed) {
        await scheduleClearInflight(this.queue, this.store, ctx.campaignId, ctx.requestId, this.now);
      }
      return;
    }
    this.jobs.markFailed(ctx.jobId, mapped);
    this.logger.warn("Tavola %s failed (%s)", ctx.kind, mapped.code);
    await scheduleClearInflight(this.queue, this.store, ctx.campaignId, ctx.requestId, this.now);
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
      await clearInflightForRequest(this.store, ctx.campaignId, ctx.requestId, this.now);
    } catch {
      // The next admission recovers a leftover inflight marker.
    }
    try {
      this.jobs.markFailed(ctx.jobId, {
        code: "publication_failed",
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
    result: ModelSuccessOutcome,
    metrics: ProbeMetrics,
  ): Promise<void> {
    const createdAt = this.now();
    const roll = "roll" in result ? result.roll : null;
    const backOff = ctx.requestTuple.kind === "back_off" ? { checkId: ctx.requestTuple.checkId } : null;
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
        beats: result.response.beats,
        recap: result.response.recap,
        choices: result.response.choices,
        ...(result.response.check !== undefined ? { check: result.response.check } : {}),
      },
      roll,
      backOff,
      move: result.move,
      operations: result.operations,
      notices: boundNotices(result.notices),
      model: modelInfoFromMetrics(metrics),
      stateAfter: result.snapshot,
      createdAt,
    };
    const turnBudget = checkTurnDocumentBudget(turn, ctx.rulesVersion);
    if (!turnBudget.ok) {
      try {
        await clearInflightForRequest(this.store, ctx.campaignId, ctx.requestId, this.now);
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
    const turnValidation = validateTurnDocument(turn);
    if (!turnValidation.ok) {
      await this.handlePublicationFailure(ctx, false);
      return;
    }
    const publication = await this.publishTurn(ctx.campaignId, turnValidation.value, ctx.guardHeadTurnId);
    switch (publication.outcome) {
      case "committed":
        if (!publication.headMoved) {
          this.logger.warn("Tavola %s indexed an alternative because the head changed.", ctx.kind);
        }
        this.jobs.markCommitted(ctx.jobId, ctx.turnId);
        return;
      case "interrupted":
        this.jobs.markFailed(ctx.jobId, {
          code: "interrupted",
          message: `The ${kindLabel(ctx.kind)} was interrupted before publication.`,
        });
        this.logger.warn("Tavola %s publication stopped because the inflight marker changed.", ctx.kind);
        return;
      case "ambiguous":
        // The indexed state is unknown. The Turn and inflight marker stay for recovery.
        // A replay with the same request id resolves it from Progress.
        this.jobs.markFailed(ctx.jobId, {
          code: "publication_unverified",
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
          code: "publication_failed",
          message: "The turn could not be published.",
        });
        this.logger.warn("Tavola %s publication failed for campaign %s", ctx.kind, ctx.campaignId);
        return;
    }
  }
}

// The Progress node for a validated Turn. Every field is taken from the stored
// document, so the node and the Turn cannot drift apart.
function progressNodeFromTurn(turn: TurnDocument): ProgressNode {
  const offeredCheckId =
    turn.kind === "act" && turn.response.check !== undefined && turn.stateAfter.pendingCheck !== null
      ? turn.stateAfter.pendingCheck.id
      : null;
  const revealedCheckId = turn.kind === "roll" && turn.roll !== null ? turn.roll.checkId : null;
  return {
    turnId: turn.id,
    parentId: turn.parentId,
    kind: turn.kind,
    requestId: turn.requestId,
    requestHash: turn.requestHash,
    versionKey: turn.stateAfter.rngKey,
    storyPoint: turn.storyPoint,
    recap: turn.response.recap,
    createdAt: turn.createdAt,
    schemaVersion: 1,
    rulesVersion: turn.rulesVersion,
    offeredCheckId,
    revealedCheckId,
  };
}
