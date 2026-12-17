import { GenerationError } from "./generator.ts";

export type TurnJobStatus = "running" | "committing" | "committed" | "failed" | "cancelled";
export type TurnJobKind = "opening" | "act" | "roll" | "back_off";
export type JobKind = TurnJobKind;
export type JobStatus = TurnJobStatus;

export interface JobError {
  code: string;
  message: string;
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
  error?: JobError;
}

export interface CreateTurnJobInput {
  jobId: string;
  campaignId: string;
  requestId: string;
  requestHash: string;
  turnId: string;
  kind: TurnJobKind;
  execute: (signal: AbortSignal) => Promise<void>;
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
  error?: JobError;
}

function cancelMessageFor(kind: JobKind): string {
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
  plannedTurnId: string | null;
  committedTurnId: string | null;
  error?: JobError;
  promise: Promise<void>;
}

export interface JobManagerOptions {
  maxJobs?: number;
  ttlMs?: number;
  now?: () => number;
}

export const DEFAULT_MAX_JOBS = 64;
export const DEFAULT_JOB_TTL_MS = 10 * 60 * 1000;

function boundError(error: JobError | undefined): JobError | undefined {
  if (!error) return undefined;
  return {
    code: error.code.slice(0, 80) || "error",
    message: error.message.slice(0, 300) || "The job failed.",
  };
}

export class JobManager {
  private readonly jobs = new Map<string, InternalJob>();
  private readonly maxJobs: number;
  private readonly ttlMs: number;
  private readonly now: () => number;

  constructor(options: JobManagerOptions = {}) {
    this.maxJobs = options.maxJobs ?? DEFAULT_MAX_JOBS;
    this.ttlMs = options.ttlMs ?? DEFAULT_JOB_TTL_MS;
    this.now = options.now ?? (() => Date.now());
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
      if (job.campaignId === campaignId && job.requestId === requestId && this.isActive(job)) {
        return job.jobId;
      }
    }
    return null;
  }

  findTurnJobByRequest(campaignId: string, requestId: string): TurnJobLookup | null {
    this.prune();
    for (const job of this.jobs.values()) {
      if (job.campaignId === campaignId && job.requestId === requestId) {
        return {
          jobId: job.jobId,
          requestId,
          requestHash: job.requestHash ?? "",
          status: job.status,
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
        if (error instanceof GenerationError) {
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
    if (!job || job.status !== "running") return false;
    job.status = "committing";
    return true;
  }

  markCommitted(jobId: string, turnId: string): boolean {
    const job = this.jobs.get(jobId);
    if (!job || job.status !== "committing") return false;
    job.status = "committed";
    job.committedTurnId = turnId;
    job.plannedTurnId = turnId;
    this.finish(job);
    return true;
  }

  markFailed(jobId: string, error: JobError): boolean {
    const job = this.jobs.get(jobId);
    if (!job || (job.status !== "running" && job.status !== "committing")) return false;
    job.status = "failed";
    job.error = boundError(error);
    this.finish(job);
    return true;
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
      ...(job.committedTurnId !== null ? { turnId: job.committedTurnId } : {}),
      ...(bounded ? { error: bounded } : {}),
    };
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
