import { prepareCampaignFirstMutation, validateCampaignDocument, type Campaign } from "../core/campaign.ts";
import { isPlainObject, type ValidationIssue } from "../core/issues.ts";
import { TURN_ID_PREFIX, isValidTurnId } from "../core/ids.ts";
import { createEmptyWorldSnapshot } from "../core/world.ts";
import { boundNotices } from "../core/notices.ts";
import { evaluateOpeningResponse, openingRepairIssues, type OpeningOutcome } from "../core/opening.ts";
import { buildOpeningMessages, buildOpeningRepairMessages } from "../core/prompt.ts";
import {
  PROGRESS_SCHEMA_VERSION,
  type Progress,
  type ProgressInflight,
  type ProgressNode,
} from "../core/progress.ts";
import {
  ProbeError,
  type GeneratorEvaluation,
  type GeneratorOutcome,
  type ProbeMetrics,
} from "./generator.ts";
import { generateWithRepair } from "./generator.ts";
import type {
  CapabilityLanguageModelHost,
  CapabilityResolvedLanguageModel,
  CapabilityRuntimeLogger,
} from "./host-types.ts";
import { issue, type RouteResult } from "./http.ts";
import { REQUEST_ID_PATTERN, deriveRngKey, openingRequestTuple, requestHashForTuple } from "./identity.ts";
import { ProbeJobManager, type ProbeJobError } from "./jobs.ts";
import { resolveNarratorModel } from "./model-resolve.ts";
import { CampaignQueue } from "./queue.ts";
import { clearInflightForRequest, recoverCampaignProgress, scheduleClearInflight } from "./recovery.ts";
import { TavolaDocumentStore } from "./store.ts";
import {
  validateTurnDocument,
  TURN_SCHEMA_VERSION,
  type TurnDocument,
  type TurnModelInfo,
} from "../core/turn.ts";

export type OpeningSuccessOutcome = Extract<OpeningOutcome, { ok: true }>;

export interface OpeningPipelineDeps {
  store: TavolaDocumentStore;
  queue: CampaignQueue;
  jobs: ProbeJobManager;
  languageModels: CapabilityLanguageModelHost;
  logger: CapabilityRuntimeLogger;
  now: () => string;
  uuid: () => string;
  nextSeed: () => string;
}

interface OpeningJobContext {
  jobId: string;
  campaignId: string;
  requestId: string;
  requestHash: string;
  requestTuple: ReturnType<typeof openingRequestTuple>;
  turnId: string;
  rngKey: string;
  guardHeadTurnId: string | null;
  campaign: Campaign;
  model: CapabilityResolvedLanguageModel;
}

export type OpeningBodyValidation =
  { ok: true; requestId: string } | { ok: false; issues: ValidationIssue[] };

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

function openingEvaluate(
  raw: unknown,
  input: { requestId: string; rngKey: string; parent: ReturnType<typeof createEmptyWorldSnapshot> },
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

function mapGenerationError(error: unknown): ProbeJobError {
  if (error instanceof ProbeError) {
    if (error.code === "cancelled") {
      return { code: "cancelled", message: "The opening was cancelled." };
    }
    if (error.code === "semantic_invalid") {
      return {
        code: "semantic_invalid",
        message: "The model response could not establish a playable opening after one repair attempt.",
      };
    }
    return { code: error.code, message: error.message };
  }
  return { code: "internal", message: "The opening failed." };
}

export class OpeningPipeline {
  private readonly store: TavolaDocumentStore;
  private readonly queue: CampaignQueue;
  private readonly jobs: ProbeJobManager;
  private readonly languageModels: CapabilityLanguageModelHost;
  private readonly logger: CapabilityRuntimeLogger;
  private readonly now: () => string;
  private readonly uuid: () => string;
  private readonly nextSeed: () => string;

  constructor(deps: OpeningPipelineDeps) {
    this.store = deps.store;
    this.queue = deps.queue;
    this.jobs = deps.jobs;
    this.languageModels = deps.languageModels;
    this.logger = deps.logger;
    this.now = deps.now;
    this.uuid = deps.uuid;
    this.nextSeed = deps.nextSeed;
  }

  start(campaignId: string, requestId: string): Promise<RouteResult> {
    const requestTuple = openingRequestTuple();
    const requestHash = requestHashForTuple(requestTuple);
    return this.queue.run(campaignId, () => this.admit(campaignId, requestId, requestTuple, requestHash));
  }

  private async admit(
    campaignId: string,
    requestId: string,
    requestTuple: ReturnType<typeof openingRequestTuple>,
    requestHash: string,
  ): Promise<RouteResult> {
    const read = await this.store.readCampaignRecord(campaignId);
    if (!read.ok) {
      if (read.reason === "not_found") {
        return { status: 404, body: { error: "not_found", message: "Campaign not found." } };
      }
      if (read.reason === "unsupported") {
        return {
          status: 409,
          body: { error: "unsupported", message: "This campaign uses a newer schema version." },
        };
      }
      return {
        status: 500,
        body: { error: "stored_invalid", message: "The stored campaign document is not valid." },
      };
    }
    if (read.campaign.lifecycle === "importing") {
      return {
        status: 409,
        body: { error: "not_ready", message: "This campaign is not ready to start." },
      };
    }
    const campaign = read.campaign;

    const recovery = await recoverCampaignProgress(this.store, this.jobs, campaign, this.now);
    if (!recovery.ok) {
      if (recovery.reason === "invalid_progress") {
        return {
          status: 500,
          body: { error: "stored_invalid", message: "The stored progress document is not valid." },
        };
      }
      return { status: 409, body: { error: "conflict", message: "The campaign changed. Try again." } };
    }
    const progress = recovery.progress;

    const existingJob = this.jobs.findOpeningJobByRequest(campaignId, requestId);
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
      return { status: 200, body: { status: "committed", turnId: committedNode.turnId } };
    }

    if (existingJob) {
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

    const active = this.jobs.activeJobForCampaign(campaignId);
    if (active) {
      return { status: 409, body: { error: "job_running", jobId: active } };
    }

    if (progress && progress.headTurnId !== null) {
      return {
        status: 409,
        body: {
          error: "not_draft",
          message: "This campaign already has a committed opening. Start a new turn instead.",
        },
      };
    }

    let campaignForPrompt: Campaign = campaign;
    if (read.needsPersist || campaign.seed === null) {
      const mutationNow = this.now();
      const prepared = prepareCampaignFirstMutation(campaign, this.nextSeed(), mutationNow);
      const validated = validateCampaignDocument(prepared);
      if (!validated.ok) {
        return {
          status: 500,
          body: { error: "internal", message: "Could not prepare the campaign document." },
        };
      }
      let saved;
      try {
        saved = await this.store.updateCampaign(validated.value, read.record.revision, mutationNow);
      } catch {
        saved = null;
      }
      if (!saved) {
        const latest = await this.store.readCampaignRecord(campaignId);
        return {
          status: 409,
          body: {
            error: "conflict",
            currentRevision: latest.ok ? latest.record.revision : read.record.revision,
          },
        };
      }
      campaignForPrompt = validated.value;
    }

    const settingsSnapshot: Campaign = {
      ...campaignForPrompt,
      savePoints: campaignForPrompt.savePoints.map((entry) => ({ ...entry })),
    };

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

    try {
      if (!progress || !recovery.record) {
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
        const updated: Progress = { ...progress, inflight };
        const saved = await this.store.updateProgress(updated, recovery.record.revision, startedAt);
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
      return {
        status: 500,
        body: { error: "internal", message: "Could not store the opening marker." },
      };
    }

    const created = this.jobs.createOpening({
      jobId,
      campaignId,
      requestId,
      requestHash,
      turnId,
      execute: (signal) =>
        this.runJob({
          jobId,
          campaignId,
          requestId,
          requestHash,
          requestTuple,
          turnId,
          rngKey,
          guardHeadTurnId,
          campaign: settingsSnapshot,
          model: resolved.model,
          signal,
        }),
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

  private async runJob(ctx: OpeningJobContext & { signal: AbortSignal }): Promise<void> {
    const parent = createEmptyWorldSnapshot({ rngKey: ctx.rngKey, storyPoint: 1, rulesVersion: 1 });
    let outcome: GeneratorOutcome<OpeningSuccessOutcome>;
    try {
      outcome = await generateWithRepair<OpeningSuccessOutcome>({
        model: ctx.model,
        signal: ctx.signal,
        reasoningEffort: null,
        mode: "opening",
        buildFirstMessages: () => buildOpeningMessages(ctx.campaign),
        buildRepairMessages: ({ previousOutput, formatErrors }) =>
          buildOpeningRepairMessages({
            campaign: ctx.campaign,
            previousOutput,
            formatErrors,
          }),
        evaluate: (raw) => openingEvaluate(raw, { requestId: ctx.requestId, rngKey: ctx.rngKey, parent }),
      });
    } catch (error) {
      await this.handleGenerationFailure(ctx, error);
      return;
    }
    if (!this.jobs.beginCommitting(ctx.jobId)) return;
    try {
      await this.queue.run(ctx.campaignId, () => this.publishTurn(ctx, outcome.result, outcome.metrics));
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

  private async handleGenerationFailure(ctx: OpeningJobContext, error: unknown): Promise<void> {
    const current = this.jobs.getJob(ctx.jobId);
    if (
      !current ||
      current.status === "cancelled" ||
      current.status === "committed" ||
      current.status === "failed"
    ) {
      return;
    }
    const mapped = mapGenerationError(error);
    if (mapped.code === "cancelled") {
      const cancelled = this.jobs.cancel(ctx.jobId, "opening");
      if (cancelled?.changed) {
        await scheduleClearInflight(this.queue, this.store, ctx.campaignId, ctx.requestId, this.now);
      }
      return;
    }
    this.jobs.markFailed(ctx.jobId, mapped);
    this.logger.warn("Tavola opening failed (%s)", mapped.code);
    await scheduleClearInflight(this.queue, this.store, ctx.campaignId, ctx.requestId, this.now);
  }

  private async handlePublicationFailure(ctx: OpeningJobContext, turnCreated: boolean): Promise<void> {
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
      this.logger.warn("Tavola opening publication failed for campaign %s", ctx.campaignId);
    } catch {
      // Ignore.
    }
  }

  private async publishTurn(
    ctx: OpeningJobContext,
    result: OpeningSuccessOutcome,
    metrics: ProbeMetrics,
  ): Promise<void> {
    const createdAt = this.now();
    const turn: TurnDocument = {
      schemaVersion: TURN_SCHEMA_VERSION,
      id: ctx.turnId,
      campaignId: ctx.campaignId,
      parentId: null,
      kind: "opening",
      requestId: ctx.requestId,
      requestHash: ctx.requestHash,
      request: ctx.requestTuple,
      storyPoint: 1,
      rulesVersion: 1,
      response: {
        beats: result.response.beats,
        recap: result.response.recap,
        choices: result.response.choices,
      },
      operations: result.operations,
      notices: boundNotices(result.notices),
      model: modelInfoFromMetrics(metrics),
      stateAfter: result.snapshot,
      createdAt,
    };
    const turnValidation = validateTurnDocument(turn);
    if (!turnValidation.ok) {
      await this.handlePublicationFailure(ctx, false);
      return;
    }
    try {
      await this.store.createTurn(turnValidation.value);
    } catch {
      await this.handlePublicationFailure(ctx, true);
      return;
    }

    let read;
    try {
      read = await this.store.readProgress(ctx.campaignId);
    } catch {
      await this.handlePublicationFailure(ctx, true);
      return;
    }
    if (!read.ok || !read.progress || !read.record) {
      await this.handlePublicationFailure(ctx, true);
      return;
    }
    const inflight = read.progress.inflight;
    if (!inflight || inflight.requestId !== ctx.requestId || inflight.turnId !== ctx.turnId) {
      try {
        await this.store.removeTurnById(ctx.turnId);
      } catch {
        // The unindexed Turn stays harmless storage if removal fails.
      }
      this.jobs.markFailed(ctx.jobId, {
        code: "interrupted",
        message: "The opening was interrupted before publication.",
      });
      this.logger.warn("Tavola opening publication stopped because the inflight marker changed.");
      return;
    }

    const node: ProgressNode = {
      turnId: ctx.turnId,
      parentId: null,
      kind: "opening",
      requestId: ctx.requestId,
      requestHash: ctx.requestHash,
      versionKey: ctx.rngKey,
      storyPoint: 1,
      recap: turnValidation.value.response.recap,
      createdAt: turnValidation.value.createdAt,
      schemaVersion: 1,
      rulesVersion: 1,
    };
    const guardMatches = read.progress.headTurnId === ctx.guardHeadTurnId;
    const nextProgress: Progress = {
      ...read.progress,
      headTurnId: guardMatches ? ctx.turnId : read.progress.headTurnId,
      nodes: [...read.progress.nodes, node],
      inflight: null,
    };
    let saved = null;
    let writeThrew = false;
    try {
      saved = await this.store.updateProgress(nextProgress, read.record.revision, this.now());
    } catch {
      writeThrew = true;
    }
    if (!saved) {
      if (writeThrew) {
        // The error happened after the write may have been stored. Re-read Progress to decide.
        let reread;
        try {
          reread = await this.store.readProgress(ctx.campaignId);
        } catch {
          reread = null;
        }
        if (!reread || !reread.ok) {
          // The indexed state is unknown. Keep the Turn and leave inflight for recovery.
          this.jobs.markFailed(ctx.jobId, {
            code: "publication_failed",
            message: "The turn could not be published.",
          });
          this.logger.warn(
            "Tavola opening publication could not verify Progress for campaign %s",
            ctx.campaignId,
          );
          return;
        }
        if (reread.progress && reread.progress.nodes.some((entry) => entry.turnId === ctx.turnId)) {
          if (!guardMatches) {
            this.logger.warn("Tavola opening indexed an alternative because the head changed.");
          }
          this.jobs.markCommitted(ctx.jobId, ctx.turnId);
          return;
        }
      }
      await this.handlePublicationFailure(ctx, true);
      return;
    }
    if (!guardMatches) {
      this.logger.warn("Tavola opening indexed an alternative because the head changed.");
    }
    this.jobs.markCommitted(ctx.jobId, ctx.turnId);
  }
}
