import type { ProbeResponse } from "../core/probe.ts";
import { ProbeError, type ProbeMetrics, type ProbeRawResponses } from "./probe-runner.ts";

export type ProbeJobStatus = "running" | "succeeded" | "failed" | "cancelled";
export type TurnJobStatus = "running" | "committing" | "committed" | "failed" | "cancelled";
export type TurnJobKind = "opening" | "act" | "roll" | "back_off";
export type JobKind = "probe" | TurnJobKind;
export type JobStatus = ProbeJobStatus | TurnJobStatus;

export interface ProbeJobError {
  code: string;
  message: string;
}

export interface ProbeJobView {
  jobId: string;
  campaignId: string;
  requestId: string | null;
  status: ProbeJobStatus;
  startedAt: string;
  finishedAt: string | null;
  metrics: ProbeMetrics;
  rawResponses: ProbeRawResponses;
  result?: ProbeResponse;
  error?: ProbeJobError;
}

export interface JobView {
  jobId: string;
  campaignId: string;
  requestId: string | null;
  kind: JobKind;
  status: JobStatus;
  startedAt: string;
  elapsedMs: number;
  turnId?: string;
  error?: ProbeJobError;
}

export interface ExecuteProbe {
  (signal: AbortSignal, raw: ProbeRawResponses): Promise<{ result: ProbeResponse; metrics: ProbeMetrics }>;
}

export interface CreateJobInput {
  jobId: string;
  campaignId: string;
  requestId: string | null;
  initialMetrics: ProbeMetrics;
  execute: ExecuteProbe;
}

export interface ExecuteTurnJob {
  (signal: AbortSignal): Promise<void>;
}

export interface CreateTurnJobInput {
  jobId: string;
  campaignId: string;
  requestId: string;
  requestHash: string;
  turnId: string;
  kind: TurnJobKind;
  execute: ExecuteTurnJob;
}

export type CreateJobResult =
  | { ok: true; jobId: string; promise: Promise<void> }
  | { ok: false; code: "job_running"; activeJobId: string }
  | { ok: false; code: "too_many_jobs" };

export interface TurnJobLookup {
  jobId: string;
  requestId: string;
  requestHash: string;
  status: TurnJobStatus;
  turnId: string | null;
  committedTurnId: string | null;
  error?: ProbeJobError;
}

export function isTurnJobKind(kind: JobKind): kind is TurnJobKind {
  return kind === "opening" || kind === "act" || kind === "roll" || kind === "back_off";
}

function cancelMessageFor(kind: JobKind): string {
  if (kind === "probe") return "The probe was cancelled.";
  if (kind === "opening") return "The opening was cancelled.";
  if (kind === "roll") return "The roll was cancelled.";
  if (kind === "back_off") return "The back off was cancelled.";
  return "The act was cancelled.";
}

interface InternalJob {
  jobId: string;
  campaignId: string;
  requestId: string | null;
  requestHash: string | null;
  kind: JobKind;
  status: JobStatus;
  startedAt: string;
  startedMs: number;
  finishedAt: string | null;
  finishedMs: number | null;
  controller: AbortController;
  metrics?: ProbeMetrics;
  rawResponses?: ProbeRawResponses;
  result?: ProbeResponse;
  plannedTurnId: string | null;
  committedTurnId: string | null;
  error?: ProbeJobError;
  promise: Promise<void>;
}

export interface ProbeJobManagerOptions {
  maxJobs?: number;
  ttlMs?: number;
  now?: () => number;
}

export const DEFAULT_MAX_JOBS = 64;
export const DEFAULT_JOB_TTL_MS = 10 * 60 * 1000;

function boundError(error: ProbeJobError | undefined): ProbeJobError | undefined {
  if (!error) return undefined;
  return {
    code: error.code.slice(0, 80) || "error",
    message: error.message.slice(0, 300) || "The job failed.",
  };
}

export class ProbeJobManager {
  private readonly jobs = new Map<string, InternalJob>();
  private readonly maxJobs: number;
  private readonly ttlMs: number;
  private readonly now: () => number;

  constructor(options: ProbeJobManagerOptions = {}) {
    this.maxJobs = options.maxJobs ?? DEFAULT_MAX_JOBS;
    this.ttlMs = options.ttlMs ?? DEFAULT_JOB_TTL_MS;
    this.now = options.now ?? (() => Date.now());
  }

  private isoTimestamp(): string {
    return new Date(this.now()).toISOString();
  }

  private finish(job: InternalJob) {
    if (job.finishedMs === null) {
      job.finishedMs = this.now();
      job.finishedAt = new Date(job.finishedMs).toISOString();
    }
  }

  private isActive(job: InternalJob): boolean {
    return job.status === "running" || job.status === "committing";
  }

  private prune() {
    const now = this.now();
    for (const [jobId, job] of this.jobs) {
      if (this.isActive(job) || job.finishedMs === null) continue;
      if (now - job.finishedMs > this.ttlMs) this.jobs.delete(jobId);
    }
  }

  activeJobForCampaign(campaignId: string): string | null {
    this.prune();
    for (const job of this.jobs.values()) {
      if (job.campaignId === campaignId && this.isActive(job)) return job.jobId;
    }
    return null;
  }

  liveTurnJob(campaignId: string, requestId: string): string | null {
    this.prune();
    for (const job of this.jobs.values()) {
      if (
        isTurnJobKind(job.kind) &&
        job.campaignId === campaignId &&
        job.requestId === requestId &&
        this.isActive(job)
      ) {
        return job.jobId;
      }
    }
    return null;
  }

  findTurnJobByRequest(campaignId: string, requestId: string): TurnJobLookup | null {
    this.prune();
    for (const job of this.jobs.values()) {
      if (isTurnJobKind(job.kind) && job.campaignId === campaignId && job.requestId === requestId) {
        return {
          jobId: job.jobId,
          requestId,
          requestHash: job.requestHash ?? "",
          status: job.status as TurnJobStatus,
          turnId: job.plannedTurnId,
          committedTurnId: job.committedTurnId,
          ...(job.error ? { error: boundError(job.error) } : {}),
        };
      }
    }
    return null;
  }

  private prepareCreate(campaignId: string, jobId: string): CreateJobResult | null {
    this.prune();
    const active = this.activeJobForCampaign(campaignId);
    if (active) return { ok: false, code: "job_running", activeJobId: active };
    if (this.jobs.size >= this.maxJobs) return { ok: false, code: "too_many_jobs" };
    if (this.jobs.has(jobId)) return { ok: false, code: "too_many_jobs" };
    return null;
  }

  // Pre-flight capacity check before a Progress write that depends on the job
  // being created. The create call still enforces capacity under races.
  checkCreateCapacity(campaignId: string, jobId: string): Extract<CreateJobResult, { ok: false }> | null {
    const rejected = this.prepareCreate(campaignId, jobId);
    return rejected && !rejected.ok ? rejected : null;
  }

  create(input: CreateJobInput): CreateJobResult {
    const rejected = this.prepareCreate(input.campaignId, input.jobId);
    if (rejected) return rejected;
    const controller = new AbortController();
    const startedMs = this.now();
    const rawResponses: ProbeRawResponses = {
      first: null,
      repair: null,
      truncated: { first: false, repair: false },
    };
    const job: InternalJob = {
      jobId: input.jobId,
      campaignId: input.campaignId,
      requestId: input.requestId,
      requestHash: null,
      kind: "probe",
      status: "running",
      startedAt: new Date(startedMs).toISOString(),
      startedMs,
      finishedAt: null,
      finishedMs: null,
      controller,
      metrics: input.initialMetrics,
      rawResponses,
      plannedTurnId: null,
      committedTurnId: null,
      promise: Promise.resolve(),
    };
    this.jobs.set(input.jobId, job);
    const promise = Promise.resolve()
      .then(() => input.execute(controller.signal, rawResponses))
      .then((outcome) => {
        if (job.status !== "running") return;
        job.status = "succeeded";
        job.result = outcome.result;
        job.metrics = outcome.metrics;
        this.finish(job);
      })
      .catch((error: unknown) => {
        if (job.status !== "running") return;
        if (error instanceof ProbeError) {
          job.metrics = error.metrics;
          if (error.code === "cancelled") {
            job.status = "cancelled";
            job.error = { code: "cancelled", message: "The probe was cancelled." };
          } else {
            job.status = "failed";
            job.error = { code: error.code, message: error.message };
          }
        } else {
          job.status = "failed";
          job.error = { code: "internal", message: "The probe failed." };
        }
        this.finish(job);
      });
    job.promise = promise;
    return { ok: true, jobId: input.jobId, promise };
  }

  createTurnJob(input: CreateTurnJobInput): CreateJobResult {
    const rejected = this.prepareCreate(input.campaignId, input.jobId);
    if (rejected) return rejected;
    const controller = new AbortController();
    const startedMs = this.now();
    const job: InternalJob = {
      jobId: input.jobId,
      campaignId: input.campaignId,
      requestId: input.requestId,
      requestHash: input.requestHash,
      kind: input.kind,
      status: "running",
      startedAt: new Date(startedMs).toISOString(),
      startedMs,
      finishedAt: null,
      finishedMs: null,
      controller,
      plannedTurnId: input.turnId,
      committedTurnId: null,
      promise: Promise.resolve(),
    };
    this.jobs.set(input.jobId, job);
    const promise = Promise.resolve()
      .then(() => input.execute(controller.signal))
      .then(() => {
        if (this.isActive(job)) {
          job.status = "failed";
          job.error = { code: "internal", message: `The ${job.kind} job did not finish.` };
          this.finish(job);
        }
      })
      .catch((error: unknown) => {
        if (!this.isActive(job)) return;
        if (error instanceof ProbeError) {
          job.status = error.code === "cancelled" ? "cancelled" : "failed";
          job.error = { code: error.code, message: error.message };
        } else {
          job.status = "failed";
          job.error = { code: "internal", message: `The ${job.kind} failed.` };
        }
        this.finish(job);
      });
    job.promise = promise;
    return { ok: true, jobId: input.jobId, promise };
  }

  beginCommitting(jobId: string): boolean {
    const job = this.jobs.get(jobId);
    if (!job || !isTurnJobKind(job.kind) || job.status !== "running") return false;
    job.status = "committing";
    return true;
  }

  markCommitted(jobId: string, turnId: string): boolean {
    const job = this.jobs.get(jobId);
    if (!job || !isTurnJobKind(job.kind) || job.status !== "committing") return false;
    job.status = "committed";
    job.committedTurnId = turnId;
    job.plannedTurnId = turnId;
    this.finish(job);
    return true;
  }

  markFailed(jobId: string, error: ProbeJobError): boolean {
    const job = this.jobs.get(jobId);
    if (!job || (job.status !== "running" && job.status !== "committing")) return false;
    job.status = "failed";
    job.error = boundError(error);
    this.finish(job);
    return true;
  }

  private probeView(job: InternalJob): ProbeJobView {
    if (job.status === "running" && job.metrics) {
      job.metrics.latencyMs = Math.max(0, this.now() - job.startedMs);
    }
    const bounded = boundError(job.error);
    return {
      jobId: job.jobId,
      campaignId: job.campaignId,
      requestId: job.requestId,
      status: job.status as ProbeJobStatus,
      startedAt: job.startedAt,
      finishedAt: job.finishedAt,
      metrics: { ...(job.metrics as ProbeMetrics) },
      rawResponses: {
        first: job.rawResponses?.first ?? null,
        repair: job.rawResponses?.repair ?? null,
        truncated: {
          first: job.rawResponses?.truncated?.first === true,
          repair: job.rawResponses?.truncated?.repair === true,
        },
      },
      ...(job.status === "succeeded" && job.result ? { result: job.result } : {}),
      ...(bounded ? { error: bounded } : {}),
    };
  }

  private jobView(job: InternalJob): JobView {
    const end = job.finishedMs ?? this.now();
    const bounded = boundError(job.error);
    return {
      jobId: job.jobId,
      campaignId: job.campaignId,
      requestId: job.requestId,
      kind: job.kind,
      status: job.status,
      startedAt: job.startedAt,
      elapsedMs: Math.max(0, end - job.startedMs),
      ...(isTurnJobKind(job.kind) && job.committedTurnId !== null ? { turnId: job.committedTurnId } : {}),
      ...(bounded ? { error: bounded } : {}),
    };
  }

  get(jobId: string): ProbeJobView | null {
    this.prune();
    const job = this.jobs.get(jobId);
    if (!job || job.kind !== "probe") return null;
    return this.probeView(job);
  }

  getJob(jobId: string): JobView | null {
    this.prune();
    const job = this.jobs.get(jobId);
    return job ? this.jobView(job) : null;
  }

  cancel(
    jobId: string,
    expectedKind?: JobKind,
  ): { kind: JobKind; campaignId: string; changed: boolean; requestId: string | null } | null {
    this.prune();
    const job = this.jobs.get(jobId);
    if (!job) return null;
    if (expectedKind && job.kind !== expectedKind) return null;
    if (job.status === "running") {
      job.controller.abort();
      job.status = "cancelled";
      job.error = {
        code: "cancelled",
        message: cancelMessageFor(job.kind),
      };
      this.finish(job);
      if (job.kind === "probe" && job.metrics && job.finishedMs !== null) {
        job.metrics.latencyMs = Math.max(0, job.finishedMs - job.startedMs);
      }
      return { kind: job.kind, campaignId: job.campaignId, changed: true, requestId: job.requestId };
    }
    return { kind: job.kind, campaignId: job.campaignId, changed: false, requestId: job.requestId };
  }

  dispose() {
    for (const job of this.jobs.values()) {
      if (job.status === "running") {
        job.controller.abort();
        job.status = "cancelled";
        job.error = {
          code: "cancelled",
          message: cancelMessageFor(job.kind),
        };
        this.finish(job);
      }
    }
    this.jobs.clear();
  }
}
