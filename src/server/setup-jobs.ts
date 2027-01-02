import {
  CAMPAIGN_LIMITS,
  CAMPAIGN_RULES_VERSION,
  CAMPAIGN_SCHEMA_VERSION,
  RESERVED_CONNECTION_IDS,
  isValidCampaignId,
  type Campaign,
  type PitchHistoryEntry,
} from "../core/campaign.ts";
import { emptyCampaignArt } from "../core/art.ts";
import { canonicalJsonLength, codePointsAtMost } from "../core/canonical.ts";
import {
  isPlainObject,
  isPositiveInteger,
  issue as coreIssue,
  type ValidationIssue,
} from "../core/issues.ts";

function issue(path: string, code: string): ValidationIssue {
  return coreIssue(path, code, "");
}
import { PITCH_HISTORY_LIMITS } from "../core/limits.ts";
import {
  PITCH_LIMITS,
  GUIDED_LIMITS,
  parseGuidedProposal,
  parsePitchSlateResponse,
  validateGuidedAnswers,
  validateGuidedFeedback,
  validateGuidedRequest,
  type GuidedCharacter,
  type GuidedProposal,
  type GuidedSelection,
  type PitchParts,
  type PitchSlateEntry,
} from "../core/setup.ts";
import {
  collectPitchHistory,
  pitchSelectionSeedMaterial,
  selectPitchIndex,
  setupNameExclusions,
  type PitchHistorySourceEntry,
} from "../core/pitch-select.ts";
import { fitGuidedProposeMessages, fitGuidedRefineMessages, fitPitchMessages } from "../core/prompt-m3.ts";
import { pitchOutputTokenCap, promptTokenBudget } from "../core/prompt-base.ts";
import { resolveNarratorConnection, resolveRoleModel } from "./model-resolve.ts";
import {
  CAPACITY_ERROR_MESSAGE,
  FORMAT_ERROR_MESSAGE,
  GenerationError,
  generateWithRepair,
  modelInfoFromMetrics,
  type GenerationMetrics,
} from "./generator.ts";
import type {
  CapabilityLanguageModelHost,
  CapabilityLanguageModelMessage,
  CapabilityResolvedLanguageModel,
  CapabilityRuntimeLogger,
} from "./host-types.ts";
import { FAILURE_CODES, ROUTE_ERROR_CODES } from "../core/codes.ts";
import {
  bodyTooLarge,
  invalidBodyResult,
  invalidInput,
  jsonByteLength,
  unsupportedCampaign,
  type RouteResult,
} from "./http.ts";
import { REQUEST_ID_PATTERN } from "./identity.ts";
import type { JobManager } from "./jobs.ts";
import type { CampaignQueue } from "./queue.ts";
import type { TavolaDocumentStore } from "./store.ts";

// Separate bounded in-memory setup job service for Guided Propose/Refine and
// Pitch. It never locks a campaign's Turn admission. The only durable write is
// the Debug pitch-history append to the Campaign, under the campaign queue,
// before the opening.

export const SETUP_BODY_MAX_BYTES = 32 * 1024;
export const DEFAULT_SETUP_JOB_MAX = 32;
export const DEFAULT_SETUP_JOB_TTL_MS = 10 * 60 * 1000;

export type SetupJobKind = "guided" | "pitch";
export type SetupJobMode = "propose" | "refine" | "pitch";
export type SetupJobStatus = "running" | "completed" | "failed" | "cancelled";
export type SetupJobHistory = "recorded" | "off" | "full" | "failed";

export interface SetupJobError {
  code: string;
  message: string;
}

export interface SetupJobMetrics {
  modelName: string;
  providerImplementation: string;
  usage: {
    promptTokens: number | null;
    outputTokens: number | null;
    reasoningTokens: number | null;
  };
  latencyMs: number;
  finishReason: string | null;
  repairAttempted: boolean;
  repairSucceeded: boolean;
  promptCharacters: number;
}

export type SetupJobResult =
  | { kind: "guided"; proposal: GuidedProposal; warnings: string[] }
  | { kind: "pitch"; pitch: PitchParts; rendered: string; warnings: string[] };

export interface SetupJobView {
  jobId: string;
  kind: SetupJobKind;
  mode: SetupJobMode;
  status: SetupJobStatus;
  startedAt: string;
  elapsedMs: number;
  result?: SetupJobResult;
  metrics?: SetupJobMetrics;
  history?: SetupJobHistory;
  baseRevision?: number;
  campaignRevision?: number;
  error?: SetupJobError;
}

export interface SetupJobManagerOptions {
  maxJobs?: number;
  ttlMs?: number;
  now?: () => number;
}

interface InternalSetupJob {
  jobId: string;
  kind: SetupJobKind;
  mode: SetupJobMode;
  status: SetupJobStatus;
  startedAt: string;
  startedMs: number;
  finishedMs: number | null;
  controller: AbortController;
  result?: SetupJobResult;
  metrics?: SetupJobMetrics;
  history?: SetupJobHistory;
  baseRevision?: number;
  campaignRevision?: number;
  error?: SetupJobError;
  promise: Promise<void>;
}

interface SetupJobOutcome {
  result: SetupJobResult;
  metrics: SetupJobMetrics;
  history?: SetupJobHistory;
  baseRevision?: number;
  campaignRevision?: number;
}

function boundError(error: SetupJobError): SetupJobError {
  return {
    code: error.code.slice(0, 80) || "error",
    message: error.message.slice(0, 300) || "The setup job failed.",
  };
}

function usageNumber(value: number | null): number | null {
  if (value === null) return null;
  if (!Number.isFinite(value) || value < 0) return null;
  return Math.floor(Math.min(value, 1_000_000_000));
}

// Client-visible setup metrics never include raw model output. A pitch job may
// store bounded raw output in the durable pitch history entry when Debug is on.
function metricsView(metrics: GenerationMetrics): SetupJobMetrics {
  return {
    modelName: (metrics.modelName || "unknown").slice(0, 200),
    providerImplementation: (metrics.providerImplementation || "unknown").slice(0, 200),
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
    promptCharacters:
      typeof metrics.promptCharacters === "number" &&
      Number.isFinite(metrics.promptCharacters) &&
      metrics.promptCharacters >= 0
        ? Math.floor(metrics.promptCharacters)
        : 0,
  };
}

export class SetupJobManager {
  private readonly jobs = new Map<string, InternalSetupJob>();
  private readonly maxJobs: number;
  private readonly ttlMs: number;
  private readonly now: () => number;

  constructor(options: SetupJobManagerOptions = {}) {
    this.maxJobs = options.maxJobs ?? DEFAULT_SETUP_JOB_MAX;
    this.ttlMs = options.ttlMs ?? DEFAULT_SETUP_JOB_TTL_MS;
    this.now = options.now ?? (() => Date.now());
  }

  private finish(job: InternalSetupJob): void {
    if (job.finishedMs === null) {
      job.finishedMs = this.now();
    }
  }

  private prune(): void {
    const now = this.now();
    for (const job of this.jobs.values()) {
      if (job.status === "running" && now - job.startedMs > this.ttlMs) {
        job.controller.abort();
        job.status = "failed";
        job.error = { code: FAILURE_CODES.expired, message: "The setup job expired." };
        this.finish(job);
      }
    }
    for (const [jobId, job] of this.jobs) {
      if (job.status !== "running" && job.finishedMs !== null && now - job.finishedMs > this.ttlMs) {
        this.jobs.delete(jobId);
      }
    }
  }

  start(input: {
    jobId: string;
    kind: SetupJobKind;
    mode: SetupJobMode;
    execute: (signal: AbortSignal) => Promise<SetupJobOutcome>;
  }): { ok: true; jobId: string } | { ok: false; code: "too_many_jobs" } {
    this.prune();
    if (this.jobs.size >= this.maxJobs || this.jobs.has(input.jobId)) {
      return { ok: false, code: "too_many_jobs" };
    }
    const controller = new AbortController();
    const startedMs = this.now();
    const job: InternalSetupJob = {
      jobId: input.jobId,
      kind: input.kind,
      mode: input.mode,
      status: "running",
      startedAt: new Date(startedMs).toISOString(),
      startedMs,
      finishedMs: null,
      controller,
      promise: Promise.resolve(),
    };
    this.jobs.set(input.jobId, job);
    job.promise = Promise.resolve()
      .then(() => input.execute(controller.signal))
      .then((outcome) => {
        if (job.status !== "running") return;
        job.status = "completed";
        job.result = outcome.result;
        job.metrics = outcome.metrics;
        if (outcome.history !== undefined) job.history = outcome.history;
        if (outcome.baseRevision !== undefined) job.baseRevision = outcome.baseRevision;
        if (outcome.campaignRevision !== undefined) job.campaignRevision = outcome.campaignRevision;
        this.finish(job);
      })
      .catch((error: unknown) => {
        if (job.status !== "running") return;
        if (error instanceof GenerationError) {
          job.status = error.code === FAILURE_CODES.cancelled ? "cancelled" : "failed";
          job.error = boundError({ code: error.code, message: error.message });
          if (error.metrics) job.metrics = metricsView(error.metrics);
        } else {
          job.status = "failed";
          job.error = boundError({ code: FAILURE_CODES.internal, message: "The setup job failed." });
        }
        this.finish(job);
      });
    return { ok: true, jobId: input.jobId };
  }

  private view(job: InternalSetupJob): SetupJobView {
    const end = job.finishedMs ?? this.now();
    return {
      jobId: job.jobId,
      kind: job.kind,
      mode: job.mode,
      status: job.status,
      startedAt: job.startedAt,
      elapsedMs: Math.max(0, end - job.startedMs),
      ...(job.status === "completed" && job.result ? { result: job.result } : {}),
      ...(job.metrics ? { metrics: job.metrics } : {}),
      ...(job.history !== undefined ? { history: job.history } : {}),
      ...(job.baseRevision !== undefined ? { baseRevision: job.baseRevision } : {}),
      ...(job.campaignRevision !== undefined ? { campaignRevision: job.campaignRevision } : {}),
      ...(job.error ? { error: boundError(job.error) } : {}),
    };
  }

  get(jobId: string): SetupJobView | null {
    this.prune();
    const job = this.jobs.get(jobId);
    return job ? this.view(job) : null;
  }

  cancel(jobId: string): SetupJobView | null {
    this.prune();
    const job = this.jobs.get(jobId);
    if (!job) return null;
    if (job.status === "running") {
      job.controller.abort();
      job.status = "cancelled";
      job.error = { code: FAILURE_CODES.cancelled, message: "The setup job was cancelled." };
      this.finish(job);
    }
    return this.view(job);
  }

  dispose(): void {
    for (const job of this.jobs.values()) {
      if (job.status !== "running") continue;
      job.controller.abort();
      job.status = "cancelled";
      job.error = { code: FAILURE_CODES.cancelled, message: "The setup job was cancelled." };
      this.finish(job);
    }
    this.jobs.clear();
  }
}

interface SetupFields {
  title: string;
  premise: string;
  tone: string;
  writingDirections: string;
  playerName: string;
  playerDescription: string;
  contentBoundaries: string;
}

const FIELD_LIMITS: Readonly<Record<keyof SetupFields, number>> = Object.freeze({
  title: CAMPAIGN_LIMITS.titleMax,
  premise: CAMPAIGN_LIMITS.premiseMax,
  tone: CAMPAIGN_LIMITS.toneMax,
  writingDirections: CAMPAIGN_LIMITS.writingDirectionsMax,
  playerName: CAMPAIGN_LIMITS.playerNameMax,
  playerDescription: CAMPAIGN_LIMITS.playerDescriptionMax,
  contentBoundaries: CAMPAIGN_LIMITS.contentBoundariesMax,
});

const REQUIRED_FIELDS: ReadonlySet<keyof SetupFields> = new Set(["title", "premise", "tone", "playerName"]);

function parseSetupFields(
  raw: unknown,
  options: { requireCore: boolean },
): { ok: true; fields: SetupFields } | { ok: false; issues: ValidationIssue[] } {
  if (raw === undefined || raw === null) raw = {};
  if (!isPlainObject(raw)) {
    return { ok: false, issues: [issue("fields", "fields.type")] };
  }
  const issues: ValidationIssue[] = [];
  const fields: SetupFields = {
    title: "",
    premise: "",
    tone: "",
    writingDirections: "",
    playerName: "",
    playerDescription: "",
    contentBoundaries: "",
  };
  for (const key of Object.keys(raw)) {
    if (!(key in FIELD_LIMITS)) issues.push(issue(`fields.${key}`, "unknown_key"));
  }
  for (const key of Object.keys(FIELD_LIMITS) as (keyof SetupFields)[]) {
    if (!Object.prototype.hasOwnProperty.call(raw, key) || raw[key] === undefined) continue;
    const value = raw[key];
    if (typeof value !== "string") {
      issues.push(issue(`fields.${key}`, "fields.type"));
      continue;
    }
    if (!codePointsAtMost(value, FIELD_LIMITS[key])) {
      issues.push(issue(`fields.${key}`, "fields.too_long"));
      continue;
    }
    if (options.requireCore && REQUIRED_FIELDS.has(key) && value.trim().length === 0) {
      issues.push(issue(`fields.${key}`, "fields.required"));
      continue;
    }
    fields[key] = value;
  }
  if (issues.length > 0) return { ok: false, issues };
  return { ok: true, fields };
}

function parseChosenCharacter(
  raw: unknown,
): { ok: true; character: GuidedCharacter | null } | { ok: false; issues: ValidationIssue[] } {
  if (raw === undefined || raw === null) return { ok: true, character: null };
  if (!isPlainObject(raw)) return { ok: false, issues: [issue("chosenCharacter", "chosenCharacter.type")] };
  const issues: ValidationIssue[] = [];
  const allowed = ["name", "description", "hook", "drive"] as const;
  for (const key of Object.keys(raw)) {
    if (!(allowed as readonly string[]).includes(key)) {
      issues.push(issue(`chosenCharacter.${key}`, "unknown_key"));
    }
  }
  const limits = {
    name: GUIDED_LIMITS.nameMax,
    description: GUIDED_LIMITS.descriptionMax,
    hook: GUIDED_LIMITS.hookMax,
    drive: GUIDED_LIMITS.driveMax,
  } as const;
  const values: Record<string, string> = {};
  for (const key of allowed) {
    const value = raw[key];
    if (typeof value !== "string" || value.trim().length === 0) {
      issues.push(issue(`chosenCharacter.${key}`, "chosenCharacter.required"));
      continue;
    }
    if (!codePointsAtMost(value, limits[key])) {
      issues.push(issue(`chosenCharacter.${key}`, "chosenCharacter.too_long"));
      continue;
    }
    values[key] = value;
  }
  if (issues.length > 0) return { ok: false, issues };
  return {
    ok: true,
    character: {
      name: values.name as string,
      description: values.description as string,
      hook: values.hook as string,
      drive: values.drive as string,
    },
  };
}

function parseSelection(
  raw: unknown,
  proposal: GuidedProposal,
): { ok: true; selection: GuidedSelection } | { ok: false; issues: ValidationIssue[] } {
  if (!isPlainObject(raw)) return { ok: false, issues: [issue("selection", "selection.type")] };
  const keys = Object.keys(raw);
  if (raw.keepMine === true) {
    if (keys.some((key) => key !== "keepMine")) {
      return { ok: false, issues: [issue("selection", "selection.invalid")] };
    }
    return { ok: true, selection: { keepMine: true } };
  }
  const index = raw.characterIndex;
  if (
    keys.length === 1 &&
    keys[0] === "characterIndex" &&
    typeof index === "number" &&
    Number.isInteger(index) &&
    index >= 0 &&
    index < proposal.characters.length
  ) {
    return { ok: true, selection: { characterIndex: index } };
  }
  return { ok: false, issues: [issue("selection", "selection.invalid")] };
}

function resolveConnectionError(result: RouteResult): RouteResult {
  return result;
}

function campaignRequired(): RouteResult {
  return {
    status: 400,
    body: {
      error: ROUTE_ERROR_CODES.campaignRequired,
      message: "Save the campaign before you start the Story pitch.",
    },
  };
}

function setupCampaign(fields: SetupFields, connectionId: string, now: string): Campaign {
  return {
    schemaVersion: CAMPAIGN_SCHEMA_VERSION,
    id: "tavola:campaign:00000000-0000-4000-8000-000000000000",
    title: fields.title,
    premise: fields.premise,
    tone: fields.tone,
    writingDirections: fields.writingDirections,
    playerName: fields.playerName,
    playerDescription: fields.playerDescription,
    contentBoundaries: fields.contentBoundaries,
    recordsConnectionId: null,
    planConnectionId: null,
    speakerConnectionId: null,
    openingPlan: "",
    storeRawModelOutput: true,
    traits: null,
    narratorConnectionId: connectionId,
    seed: "0".repeat(32),
    rulesVersion: CAMPAIGN_RULES_VERSION,
    lifecycle: "ready",
    savePoints: [],
    chapterSavePointSkips: [],
    pitchHistory: [],
    playerOwner: null,
    npcLinks: {},
    imageConnectionId: null,
    artDirection: "",
    art: emptyCampaignArt(),
    createdAt: now,
    updatedAt: now,
  };
}

function hostMessages(
  messages: readonly { role: string; content: string }[],
): CapabilityLanguageModelMessage[] {
  return messages.map((message) => ({
    role: message.role as CapabilityLanguageModelMessage["role"],
    content: message.content,
  }));
}

export interface SetupJobServiceDeps {
  languageModels: CapabilityLanguageModelHost;
  logger: CapabilityRuntimeLogger;
  now: () => string;
  uuid: () => string;
  store: TavolaDocumentStore;
  queue: CampaignQueue;
  jobs: JobManager;
  manager?: SetupJobManager;
  managerOptions?: SetupJobManagerOptions;
}

export class SetupJobService {
  private readonly languageModels: CapabilityLanguageModelHost;
  private readonly logger: CapabilityRuntimeLogger;
  private readonly now: () => string;
  private readonly uuid: () => string;
  private readonly store: TavolaDocumentStore;
  private readonly queue: CampaignQueue;
  private readonly jobs: JobManager;
  readonly manager: SetupJobManager;

  constructor(deps: SetupJobServiceDeps) {
    this.languageModels = deps.languageModels;
    this.logger = deps.logger;
    this.now = deps.now;
    this.uuid = deps.uuid;
    this.store = deps.store;
    this.queue = deps.queue;
    this.jobs = deps.jobs;
    this.manager = deps.manager ?? new SetupJobManager(deps.managerOptions ?? {});
  }

  private async appendPitchHistory(input: {
    campaignId: string;
    signal: AbortSignal;
    debugAtStart: boolean;
    notes: string;
    rendered: string;
    model: ReturnType<typeof modelInfoFromMetrics>;
  }): Promise<{
    history: SetupJobHistory;
    baseRevision?: number;
    campaignRevision?: number;
  }> {
    if (!input.debugAtStart) return { history: "off" };
    try {
      return await this.queue.run(input.campaignId, async () => {
        const read = await this.store.readCampaignRecord(input.campaignId);
        if (!read.ok) return { history: "off" as const };
        if (!read.campaign.storeRawModelOutput) return { history: "off" as const };
        const progressRead = await this.store.readProgress(input.campaignId);
        if (!progressRead.ok) return { history: "off" as const };
        const progress = progressRead.progress;
        if (progress && (progress.nodes.length > 0 || progress.inflight !== null)) {
          return { history: "off" as const };
        }
        if (this.jobs.activeJobForCampaign(input.campaignId) !== null) {
          return { history: "off" as const };
        }
        const now = this.now();
        const entry: PitchHistoryEntry = {
          at: now,
          notes: input.notes,
          pitch: input.rendered,
          model: input.model,
        };
        const nextHistory = [...read.campaign.pitchHistory, entry];
        const length = canonicalJsonLength(nextHistory);
        if (length === null) return { history: "failed" as const };
        if (length > PITCH_HISTORY_LIMITS.charactersMax) return { history: "full" as const };
        const nextCampaign: Campaign = {
          ...read.campaign,
          pitchHistory: nextHistory,
          updatedAt: now,
        };
        const baseRevision = read.record.revision;
        if (input.signal.aborted) return { history: "off" as const };
        const saved = await this.store.updateCampaign(nextCampaign, baseRevision, now);
        if (!saved) return { history: "failed" as const };
        return {
          history: "recorded" as const,
          baseRevision,
          campaignRevision: saved.revision,
        };
      });
    } catch {
      return { history: "failed" };
    }
  }

  // Read the selection history from saved Campaign.openingPlan strings via
  // the document store list, parsed locally. Records that do not parse and a
  // failed list leave the previous pitch (when present) as the only history;
  // a history read failure never fails the pitch job.
  private async loadPitchHistory(campaignId: string, previousPitch: string | null): Promise<string[]> {
    const sources: PitchHistorySourceEntry[] = [];
    try {
      const records = await this.store.listCampaignRecords();
      for (const record of records) {
        const parsed = this.store.parseCampaignRecord(record);
        if (!parsed.ok) continue;
        sources.push({
          id: parsed.campaign.id,
          openingPlan: parsed.campaign.openingPlan,
          updatedAt: record.updatedAt,
        });
      }
    } catch {
      // Fall through with whatever sources were collected.
    }
    return collectPitchHistory({ records: sources, currentCampaignId: campaignId, previousPitch });
  }

  private async resolveConnection(
    connectionId: unknown,
  ): Promise<
    | { ok: true; connectionId: string; model: CapabilityResolvedLanguageModel }
    | { ok: false; result: RouteResult }
  > {
    if (typeof connectionId !== "string" || connectionId.trim().length === 0) {
      return {
        ok: false,
        result: {
          status: 400,
          body: {
            error: ROUTE_ERROR_CODES.connectionMissing,
            message: "Choose a Narrator connection for setup.",
          },
        },
      };
    }
    if (connectionId.length > CAMPAIGN_LIMITS.connectionIdMax) {
      return { ok: false, result: invalidInput([issue("connectionId", "connectionId.too_long")]) };
    }
    const resolved = await resolveNarratorConnection(
      this.languageModels,
      this.logger,
      connectionId,
      "a setup job",
    );
    if (!resolved.ok) return { ok: false, result: resolved.result };
    return { ok: true, connectionId, model: resolved.model };
  }

  async handleStartGuided(body: unknown): Promise<RouteResult> {
    if (jsonByteLength(body) > SETUP_BODY_MAX_BYTES) return bodyTooLarge();
    if (!isPlainObject(body)) return invalidBodyResult();
    const mode = body.mode;
    if (mode !== "propose" && mode !== "refine") {
      return invalidInput([issue("mode", "mode.invalid")]);
    }
    const allowed =
      mode === "propose"
        ? ["connectionId", "mode", "fields", "request"]
        : ["connectionId", "mode", "fields", "previous", "selection", "answers", "feedback"];
    const issues: ValidationIssue[] = [];
    for (const key of Object.keys(body)) {
      if (!allowed.includes(key)) issues.push(issue(key, "unknown_key"));
    }
    const fields = parseSetupFields(body.fields, { requireCore: false });
    if (!fields.ok) issues.push(...fields.issues);
    let request = "";
    if (mode === "propose") {
      const checked = validateGuidedRequest(body.request);
      if (!checked.ok) issues.push(...checked.errors);
      else request = checked.request;
    }
    let proposal: GuidedProposal | null = null;
    let selection: GuidedSelection | null = null;
    let answers: string[] = [];
    let feedback = "";
    if (mode === "refine") {
      const parsedPrevious = parseGuidedProposal(body.previous);
      if (!parsedPrevious.ok) {
        issues.push(...parsedPrevious.errors.map((entry) => ({ ...entry, path: `previous.${entry.path}` })));
      } else {
        proposal = parsedPrevious.proposal;
        const parsedSelection = parseSelection(body.selection, proposal);
        if (!parsedSelection.ok) issues.push(...parsedSelection.issues);
        else selection = parsedSelection.selection;
      }
      const checkedAnswers = validateGuidedAnswers(body.answers);
      if (!checkedAnswers.ok) issues.push(...checkedAnswers.errors);
      else answers = checkedAnswers.answers;
      const checkedFeedback = validateGuidedFeedback(body.feedback);
      if (!checkedFeedback.ok) issues.push(...checkedFeedback.errors);
      else feedback = checkedFeedback.feedback;
    }
    if (issues.length > 0 || !fields.ok || (mode === "refine" && (!proposal || !selection))) {
      return invalidBodyResult(issues);
    }
    const resolved = await this.resolveConnection(body.connectionId);
    if (!resolved.ok) return resolveConnectionError(resolved.result);
    const jobId = this.uuid();
    if (!REQUEST_ID_PATTERN.test(jobId)) {
      return {
        status: 500,
        body: { error: ROUTE_ERROR_CODES.internal, message: "Could not create a setup job id." },
      };
    }
    const campaign = setupCampaign(fields.fields, resolved.connectionId, this.now());
    const started = this.manager.start({
      jobId,
      kind: "guided",
      mode,
      execute: async (signal) => {
        const maxTokens = promptTokenBudget(resolved.model);
        if (mode === "propose") {
          const input = { campaign, request };
          const fitted = fitGuidedProposeMessages(input, { maxTokens });
          if (!fitted.ok) throw new GenerationError(FAILURE_CODES.capacity, CAPACITY_ERROR_MESSAGE);
          const outcome = await generateWithRepair<{ proposal: GuidedProposal; warnings: string[] }>({
            model: resolved.model,
            signal,
            buildFirstMessages: () => hostMessages(fitted.messages),
            buildRepairMessages: ({ previousOutput, formatErrors }) => {
              const repair = fitGuidedProposeMessages(input, {
                maxTokens,
                repair: { previousOutput, formatErrors },
              });
              if (!repair.ok) throw new GenerationError(FAILURE_CODES.capacity, CAPACITY_ERROR_MESSAGE);
              return hostMessages(repair.messages);
            },
            evaluate: (raw) => {
              const parsed = parseGuidedProposal(raw);
              if (!parsed.ok) {
                return {
                  ok: false,
                  failure: "format",
                  formatErrors: parsed.errors,
                  semanticErrors: [],
                  repairIssues: parsed.errors,
                };
              }
              return {
                ok: true,
                value: { proposal: parsed.proposal, warnings: parsed.warnings },
                semanticErrors: [],
              };
            },
          });
          return {
            result: {
              kind: "guided",
              proposal: outcome.result.proposal,
              warnings: outcome.result.warnings,
            },
            metrics: metricsView(outcome.metrics),
          };
        }
        const refineProposal = proposal as GuidedProposal;
        const refineSelection = selection as GuidedSelection;
        const input = {
          campaign,
          previous: refineProposal,
          selection: refineSelection,
          answers,
          feedback,
        };
        const fitted = fitGuidedRefineMessages(input, { maxTokens });
        if (!fitted.ok) throw new GenerationError(FAILURE_CODES.capacity, CAPACITY_ERROR_MESSAGE);
        const outcome = await generateWithRepair<{ proposal: GuidedProposal; warnings: string[] }>({
          model: resolved.model,
          signal,
          buildFirstMessages: () => hostMessages(fitted.messages),
          buildRepairMessages: ({ previousOutput, formatErrors }) => {
            const repair = fitGuidedRefineMessages(input, {
              maxTokens,
              repair: { previousOutput, formatErrors },
            });
            if (!repair.ok) throw new GenerationError(FAILURE_CODES.capacity, CAPACITY_ERROR_MESSAGE);
            return hostMessages(repair.messages);
          },
          evaluate: (raw) => {
            const parsed = parseGuidedProposal(raw);
            if (!parsed.ok) {
              return {
                ok: false,
                failure: "format",
                formatErrors: parsed.errors,
                semanticErrors: [],
                repairIssues: parsed.errors,
              };
            }
            return {
              ok: true,
              value: { proposal: parsed.proposal, warnings: parsed.warnings },
              semanticErrors: [],
            };
          },
        });
        return {
          result: {
            kind: "guided",
            proposal: outcome.result.proposal,
            warnings: outcome.result.warnings,
          },
          metrics: metricsView(outcome.metrics),
        };
      },
    });
    if (!started.ok) {
      return {
        status: 429,
        body: {
          error: ROUTE_ERROR_CODES.busy,
          message: "Too many setup jobs. Try again after a job expires.",
        },
      };
    }
    return { status: 202, body: { jobId, kind: "guided", mode } };
  }

  async handleStartPitch(body: unknown): Promise<RouteResult> {
    if (jsonByteLength(body) > SETUP_BODY_MAX_BYTES) return bodyTooLarge();
    if (!isPlainObject(body)) return invalidBodyResult();
    const allowed = [
      "campaignId",
      "expectedRevision",
      "connectionId",
      "planConnectionId",
      "fields",
      "chosenCharacter",
      "drivesLine",
      "previousPitch",
      "feedback",
    ];
    const issues: ValidationIssue[] = [];
    for (const key of Object.keys(body)) {
      if (!allowed.includes(key)) issues.push(issue(key, "unknown_key"));
    }
    let planConnectionId: string | null = null;
    if (body.planConnectionId !== undefined && body.planConnectionId !== null) {
      if (
        typeof body.planConnectionId !== "string" ||
        body.planConnectionId.trim().length === 0 ||
        body.planConnectionId.length > CAMPAIGN_LIMITS.connectionIdMax ||
        RESERVED_CONNECTION_IDS.includes(body.planConnectionId)
      ) {
        issues.push(issue("planConnectionId", "planConnectionId.invalid"));
      } else {
        planConnectionId = body.planConnectionId;
      }
    }
    const fields = parseSetupFields(body.fields, { requireCore: true });
    if (!fields.ok) issues.push(...fields.issues);
    const chosen = parseChosenCharacter(body.chosenCharacter);
    if (!chosen.ok) issues.push(...chosen.issues);
    let drivesLine: string | null = null;
    if (body.drivesLine !== undefined && body.drivesLine !== null) {
      if (
        typeof body.drivesLine !== "string" ||
        !codePointsAtMost(body.drivesLine, CAMPAIGN_LIMITS.playerDescriptionMax)
      ) {
        issues.push(issue("drivesLine", "drivesLine.invalid"));
      } else {
        drivesLine = body.drivesLine;
      }
    }
    let previousPitch: string | null = null;
    if (body.previousPitch !== undefined && body.previousPitch !== null) {
      if (
        typeof body.previousPitch !== "string" ||
        !codePointsAtMost(body.previousPitch, PITCH_LIMITS.previousRenderedMax)
      ) {
        issues.push(issue("previousPitch", "previousPitch.invalid"));
      } else {
        previousPitch = body.previousPitch;
      }
    }
    const checkedFeedback = validateGuidedFeedback(body.feedback);
    if (!checkedFeedback.ok) issues.push(...checkedFeedback.errors);
    if (issues.length > 0 || !fields.ok || !chosen.ok || !checkedFeedback.ok) {
      return invalidBodyResult(issues);
    }
    const campaignId =
      typeof body.campaignId === "string" && isValidCampaignId(body.campaignId) ? body.campaignId : null;
    if (campaignId === null || !isPositiveInteger(body.expectedRevision)) return campaignRequired();
    const campaignRead = await this.store.readCampaignRecord(campaignId);
    if (!campaignRead.ok) {
      if (campaignRead.reason === "not_found") return campaignRequired();
      return unsupportedCampaign(campaignRead.reason);
    }
    if (campaignRead.campaign.lifecycle === "importing") return campaignRequired();
    if (campaignRead.record.revision !== body.expectedRevision) {
      return {
        status: 409,
        body: { error: ROUTE_ERROR_CODES.conflict, currentRevision: campaignRead.record.revision },
      };
    }
    const debugAtStart = campaignRead.campaign.storeRawModelOutput;
    const resolvedNarrator = await this.resolveConnection(body.connectionId);
    if (!resolvedNarrator.ok) return resolveConnectionError(resolvedNarrator.result);
    const planned = await resolveRoleModel(
      this.languageModels,
      this.logger,
      {
        role: "Planning",
        connectionId: planConnectionId,
        narratorConnectionId: resolvedNarrator.connectionId,
        logLabel: "a setup job",
      },
      resolvedNarrator.model,
    );
    if (!planned.ok) return resolveConnectionError(planned.result);
    const jobId = this.uuid();
    if (!REQUEST_ID_PATTERN.test(jobId)) {
      return {
        status: 500,
        body: { error: ROUTE_ERROR_CODES.internal, message: "Could not create a setup job id." },
      };
    }
    const campaign = setupCampaign(fields.fields, resolvedNarrator.connectionId, this.now());
    const input = {
      campaign,
      chosenCharacter: chosen.character,
      drivesLine,
      previousPitch,
      feedback: checkedFeedback.feedback,
    };
    const started = this.manager.start({
      jobId,
      kind: "pitch",
      mode: "pitch",
      execute: async (signal) => {
        const outputTokenCap = pitchOutputTokenCap(planned.model);
        const maxTokens = promptTokenBudget(planned.model, outputTokenCap);
        const fitted = fitPitchMessages(input, { maxTokens });
        if (!fitted.ok) throw new GenerationError(FAILURE_CODES.capacity, CAPACITY_ERROR_MESSAGE);
        const outcome = await generateWithRepair<{ entries: PitchSlateEntry[] }>({
          model: planned.model,
          signal,
          outputTokenCap,
          promptTokenBudget: maxTokens,
          promptCuts: fitted.cuts,
          captureRawOutput: debugAtStart,
          buildFirstMessages: () => hostMessages(fitted.messages),
          buildRepairMessages: ({ previousOutput, formatErrors }) => {
            const repair = fitPitchMessages(input, {
              maxTokens,
              repair: { previousOutput, formatErrors },
            });
            if (!repair.ok) throw new GenerationError(FAILURE_CODES.capacity, CAPACITY_ERROR_MESSAGE);
            return hostMessages(repair.messages);
          },
          evaluate: (raw) => {
            const parsed = parsePitchSlateResponse(raw);
            if (!parsed.ok) {
              return {
                ok: false,
                failure: "format",
                formatErrors: parsed.errors,
                semanticErrors: [],
                repairIssues: parsed.errors,
              };
            }
            return { ok: true, value: { entries: parsed.entries }, semanticErrors: [] };
          },
        });
        // Selection runs locally after slate validation. The comparison
        // history is read from saved Campaign.openingPlan strings only; no
        // history text reaches the provider, and only the selected candidate
        // leaves this job. Unselected candidates stay in bounded Debug raw
        // model output.
        const historyTexts = await this.loadPitchHistory(campaignId, previousPitch);
        const selection = selectPitchIndex(
          outcome.result.entries.map((entry) => entry.rendered),
          historyTexts,
          {
            seedMaterial: pitchSelectionSeedMaterial(jobId, campaignRead.campaign),
            exclude: setupNameExclusions({
              playerName: campaign.playerName,
              chosenCharacterName: input.chosenCharacter?.name ?? null,
              title: campaign.title,
              premise: campaign.premise,
              tone: campaign.tone,
              writingDirections: campaign.writingDirections,
              playerDescription: campaign.playerDescription,
              contentBoundaries: campaign.contentBoundaries,
            }),
          },
        );
        const selected = outcome.result.entries[selection.index] ?? outcome.result.entries[0];
        if (selected === undefined) {
          throw new GenerationError(FAILURE_CODES.formatInvalid, FORMAT_ERROR_MESSAGE);
        }
        let history: {
          history: SetupJobHistory;
          baseRevision?: number;
          campaignRevision?: number;
        } = { history: "off" };
        if (!signal.aborted) {
          try {
            const model = modelInfoFromMetrics(outcome.metrics, debugAtStart);
            history = await this.appendPitchHistory({
              campaignId,
              signal,
              debugAtStart,
              notes: previousPitch === null ? "" : checkedFeedback.feedback,
              rendered: selected.rendered,
              model,
            });
          } catch {
            history = { history: "failed" };
          }
        }
        return {
          result: {
            kind: "pitch",
            pitch: selected.pitch,
            rendered: selected.rendered,
            warnings: selected.warnings,
          },
          metrics: metricsView(outcome.metrics),
          ...history,
        };
      },
    });
    if (!started.ok) {
      return {
        status: 429,
        body: {
          error: ROUTE_ERROR_CODES.busy,
          message: "Too many setup jobs. Try again after a job expires.",
        },
      };
    }
    return { status: 202, body: { jobId, kind: "pitch", mode: "pitch" } };
  }

  handleGetJob(jobId: unknown): RouteResult {
    if (typeof jobId !== "string" || !REQUEST_ID_PATTERN.test(jobId)) {
      return invalidInput([issue("jobId", "jobId.invalid")]);
    }
    const view = this.manager.get(jobId);
    if (!view)
      return { status: 404, body: { error: ROUTE_ERROR_CODES.notFound, message: "Setup job not found." } };
    return { status: 200, body: view };
  }

  handleCancelJob(jobId: unknown): RouteResult {
    if (typeof jobId !== "string" || !REQUEST_ID_PATTERN.test(jobId)) {
      return invalidInput([issue("jobId", "jobId.invalid")]);
    }
    const view = this.manager.cancel(jobId);
    if (!view)
      return { status: 404, body: { error: ROUTE_ERROR_CODES.notFound, message: "Setup job not found." } };
    return { status: 200, body: view };
  }

  dispose(): void {
    this.manager.dispose();
  }
}
