import {
  CAMPAIGN_LIMITS,
  CAMPAIGN_RULES_VERSION,
  CAMPAIGN_SCHEMA_VERSION,
  RESERVED_CONNECTION_IDS,
  type Campaign,
} from "../core/campaign.ts";
import { codePointsAtMost } from "../core/canonical.ts";
import { isPlainObject, issue as coreIssue, type ValidationIssue } from "../core/issues.ts";

function issue(path: string, code: string): ValidationIssue {
  return coreIssue(path, code, "");
}
import {
  PITCH_LIMITS,
  GUIDED_LIMITS,
  parseGuidedProposal,
  parsePitchResponse,
  validateGuidedAnswers,
  validateGuidedFeedback,
  validateGuidedRequest,
  type GuidedCharacter,
  type GuidedProposal,
  type GuidedSelection,
  type PitchParts,
} from "../core/setup.ts";
import { fitGuidedProposeMessages, fitGuidedRefineMessages, fitPitchMessages } from "../core/prompt-m3.ts";
import { promptCharacterBudget, resolveNarratorConnection, resolveRoleModel } from "./model-resolve.ts";
import {
  CAPACITY_ERROR_MESSAGE,
  GenerationError,
  generateWithRepair,
  type GenerationMetrics,
} from "./generator.ts";
import type {
  CapabilityLanguageModelHost,
  CapabilityLanguageModelMessage,
  CapabilityResolvedLanguageModel,
  CapabilityRuntimeLogger,
} from "./host-types.ts";
import { bodyTooLarge, invalidInput, jsonByteLength, type RouteResult } from "./http.ts";
import { REQUEST_ID_PATTERN } from "./identity.ts";

// Separate bounded in-memory setup job service for Guided Propose/Refine and
// Pitch. These jobs write no durable documents and never lock a campaign's Turn
// admission.

export const SETUP_BODY_MAX_BYTES = 32 * 1024;
export const DEFAULT_SETUP_JOB_MAX = 32;
export const DEFAULT_SETUP_JOB_TTL_MS = 10 * 60 * 1000;

export type SetupJobKind = "guided" | "pitch";
export type SetupJobMode = "propose" | "refine" | "pitch";
export type SetupJobStatus = "running" | "completed" | "failed" | "cancelled";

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
  error?: SetupJobError;
  promise: Promise<void>;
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

// Setup jobs are ephemeral and have no campaign debug setting. They do not
// capture or return raw model output.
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
        job.error = { code: "expired", message: "The setup job expired." };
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
    execute: (signal: AbortSignal) => Promise<{ result: SetupJobResult; metrics: SetupJobMetrics }>;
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
        this.finish(job);
      })
      .catch((error: unknown) => {
        if (job.status !== "running") return;
        if (error instanceof GenerationError) {
          job.status = error.code === "cancelled" ? "cancelled" : "failed";
          job.error = boundError({ code: error.code, message: error.message });
          if (error.metrics) job.metrics = metricsView(error.metrics);
        } else {
          job.status = "failed";
          job.error = boundError({ code: "internal", message: "The setup job failed." });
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
      job.error = { code: "cancelled", message: "The setup job was cancelled." };
      this.finish(job);
    }
    return this.view(job);
  }

  dispose(): void {
    for (const job of this.jobs.values()) {
      if (job.status !== "running") continue;
      job.controller.abort();
      job.status = "cancelled";
      job.error = { code: "cancelled", message: "The setup job was cancelled." };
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
    openingPlan: "",
    storeRawModelOutput: true,
    narratorConnectionId: connectionId,
    seed: "0".repeat(32),
    rulesVersion: CAMPAIGN_RULES_VERSION,
    lifecycle: "ready",
    savePoints: [],
    chapterSavePointSkips: [],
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
  manager?: SetupJobManager;
  managerOptions?: SetupJobManagerOptions;
}

export class SetupJobService {
  private readonly languageModels: CapabilityLanguageModelHost;
  private readonly logger: CapabilityRuntimeLogger;
  private readonly now: () => string;
  private readonly uuid: () => string;
  readonly manager: SetupJobManager;

  constructor(deps: SetupJobServiceDeps) {
    this.languageModels = deps.languageModels;
    this.logger = deps.logger;
    this.now = deps.now;
    this.uuid = deps.uuid;
    this.manager = deps.manager ?? new SetupJobManager(deps.managerOptions ?? {});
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
          body: { error: "connection_missing", message: "Choose a Narrator connection for setup." },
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
    if (!isPlainObject(body)) return invalidInput([issue("", "input.type")]);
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
      return invalidInput(issues.length > 0 ? issues : [issue("", "input.type")]);
    }
    const resolved = await this.resolveConnection(body.connectionId);
    if (!resolved.ok) return resolveConnectionError(resolved.result);
    const jobId = this.uuid();
    if (!REQUEST_ID_PATTERN.test(jobId)) {
      return { status: 500, body: { error: "internal", message: "Could not create a setup job id." } };
    }
    const campaign = setupCampaign(fields.fields, resolved.connectionId, this.now());
    const started = this.manager.start({
      jobId,
      kind: "guided",
      mode,
      execute: async (signal) => {
        const maxCharacters = promptCharacterBudget(resolved.model);
        if (mode === "propose") {
          const input = { campaign, request };
          const fitted = fitGuidedProposeMessages(input, { maxCharacters });
          if (!fitted.ok) throw new GenerationError("capacity", CAPACITY_ERROR_MESSAGE);
          const outcome = await generateWithRepair<{ proposal: GuidedProposal; warnings: string[] }>({
            model: resolved.model,
            signal,
            buildFirstMessages: () => hostMessages(fitted.messages),
            buildRepairMessages: ({ previousOutput, formatErrors }) => {
              const repair = fitGuidedProposeMessages(input, {
                maxCharacters,
                repair: { previousOutput, formatErrors },
              });
              if (!repair.ok) throw new GenerationError("capacity", CAPACITY_ERROR_MESSAGE);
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
        const fitted = fitGuidedRefineMessages(input, { maxCharacters });
        if (!fitted.ok) throw new GenerationError("capacity", CAPACITY_ERROR_MESSAGE);
        const outcome = await generateWithRepair<{ proposal: GuidedProposal; warnings: string[] }>({
          model: resolved.model,
          signal,
          buildFirstMessages: () => hostMessages(fitted.messages),
          buildRepairMessages: ({ previousOutput, formatErrors }) => {
            const repair = fitGuidedRefineMessages(input, {
              maxCharacters,
              repair: { previousOutput, formatErrors },
            });
            if (!repair.ok) throw new GenerationError("capacity", CAPACITY_ERROR_MESSAGE);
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
        body: { error: "busy", message: "Too many setup jobs. Try again after a job expires." },
      };
    }
    return { status: 202, body: { jobId, kind: "guided", mode } };
  }

  async handleStartPitch(body: unknown): Promise<RouteResult> {
    if (jsonByteLength(body) > SETUP_BODY_MAX_BYTES) return bodyTooLarge();
    if (!isPlainObject(body)) return invalidInput([issue("", "input.type")]);
    const allowed = [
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
      return invalidInput(issues.length > 0 ? issues : [issue("", "input.type")]);
    }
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
      return { status: 500, body: { error: "internal", message: "Could not create a setup job id." } };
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
        const maxCharacters = promptCharacterBudget(planned.model);
        const fitted = fitPitchMessages(input, { maxCharacters });
        if (!fitted.ok) throw new GenerationError("capacity", CAPACITY_ERROR_MESSAGE);
        const outcome = await generateWithRepair<{ pitch: PitchParts; rendered: string; warnings: string[] }>(
          {
            model: planned.model,
            signal,
            buildFirstMessages: () => hostMessages(fitted.messages),
            buildRepairMessages: ({ previousOutput, formatErrors }) => {
              const repair = fitPitchMessages(input, {
                maxCharacters,
                repair: { previousOutput, formatErrors },
              });
              if (!repair.ok) throw new GenerationError("capacity", CAPACITY_ERROR_MESSAGE);
              return hostMessages(repair.messages);
            },
            evaluate: (raw) => {
              const parsed = parsePitchResponse(raw);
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
                value: { pitch: parsed.pitch, rendered: parsed.rendered, warnings: parsed.warnings },
                semanticErrors: [],
              };
            },
          },
        );
        return {
          result: {
            kind: "pitch",
            pitch: outcome.result.pitch,
            rendered: outcome.result.rendered,
            warnings: outcome.result.warnings,
          },
          metrics: metricsView(outcome.metrics),
        };
      },
    });
    if (!started.ok) {
      return {
        status: 429,
        body: { error: "busy", message: "Too many setup jobs. Try again after a job expires." },
      };
    }
    return { status: 202, body: { jobId, kind: "pitch", mode: "pitch" } };
  }

  handleGetJob(jobId: unknown): RouteResult {
    if (typeof jobId !== "string" || !REQUEST_ID_PATTERN.test(jobId)) {
      return invalidInput([issue("jobId", "jobId.invalid")]);
    }
    const view = this.manager.get(jobId);
    if (!view) return { status: 404, body: { error: "not_found", message: "Setup job not found." } };
    return { status: 200, body: view };
  }

  handleCancelJob(jobId: unknown): RouteResult {
    if (typeof jobId !== "string" || !REQUEST_ID_PATTERN.test(jobId)) {
      return invalidInput([issue("jobId", "jobId.invalid")]);
    }
    const view = this.manager.cancel(jobId);
    if (!view) return { status: 404, body: { error: "not_found", message: "Setup job not found." } };
    return { status: 200, body: view };
  }

  dispose(): void {
    this.manager.dispose();
  }
}
