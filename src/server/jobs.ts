import type { ProbeResponse } from "../core/probe.ts";
import { ProbeError, type ProbeMetrics } from "./probe-runner.ts";

export type ProbeJobStatus = "running" | "succeeded" | "failed" | "cancelled";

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
  result?: ProbeResponse;
  error?: ProbeJobError;
}

export interface ExecuteProbe {
  (signal: AbortSignal): Promise<{ result: ProbeResponse; metrics: ProbeMetrics }>;
}

export interface CreateJobInput {
  jobId: string;
  campaignId: string;
  requestId: string | null;
  initialMetrics: ProbeMetrics;
  execute: ExecuteProbe;
}

export type CreateJobResult =
  | { ok: true; jobId: string; promise: Promise<void> }
  | { ok: false; code: "job_running"; activeJobId: string }
  | { ok: false; code: "too_many_jobs" };

interface InternalJob {
  jobId: string;
  campaignId: string;
  requestId: string | null;
  status: ProbeJobStatus;
  startedAt: string;
  startedMs: number;
  finishedAt: string | null;
  finishedMs: number | null;
  controller: AbortController;
  metrics: ProbeMetrics;
  result?: ProbeResponse;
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

  private prune() {
    const now = this.now();
    for (const [jobId, job] of this.jobs) {
      if (job.status === "running" || job.finishedMs === null) continue;
      if (now - job.finishedMs > this.ttlMs) this.jobs.delete(jobId);
    }
  }

  activeJobForCampaign(campaignId: string): string | null {
    for (const job of this.jobs.values()) {
      if (job.campaignId === campaignId && job.status === "running") return job.jobId;
    }
    return null;
  }

  create(input: CreateJobInput): CreateJobResult {
    this.prune();
    const active = this.activeJobForCampaign(input.campaignId);
    if (active) return { ok: false, code: "job_running", activeJobId: active };
    if (this.jobs.size >= this.maxJobs) return { ok: false, code: "too_many_jobs" };
    const controller = new AbortController();
    const startedMs = this.now();
    const startedAt = this.isoTimestamp();
    const job: InternalJob = {
      jobId: input.jobId,
      campaignId: input.campaignId,
      requestId: input.requestId,
      status: "running",
      startedAt,
      startedMs,
      finishedAt: null,
      finishedMs: null,
      controller,
      metrics: input.initialMetrics,
      promise: Promise.resolve(),
    };
    this.jobs.set(input.jobId, job);
    const promise = Promise.resolve()
      .then(() => input.execute(controller.signal))
      .then((outcome) => {
        if (job.status !== "running") return;
        job.status = "succeeded";
        job.result = outcome.result;
        job.metrics = outcome.metrics;
        job.finishedMs = this.now();
        job.finishedAt = new Date(job.finishedMs).toISOString();
      })
      .catch((error: unknown) => {
        if (job.status !== "running") return;
        if (error instanceof ProbeError) {
          job.metrics = error.metrics;
          if (error.code === "cancelled") {
            job.status = "cancelled";
          } else {
            job.status = "failed";
          }
          job.error = { code: error.code, message: error.message };
        } else {
          job.status = "failed";
          job.error = { code: "internal", message: "The probe failed." };
        }
        job.finishedMs = this.now();
        job.finishedAt = new Date(job.finishedMs).toISOString();
      });
    job.promise = promise;
    return { ok: true, jobId: input.jobId, promise };
  }

  private view(job: InternalJob): ProbeJobView {
    if (job.status === "running") {
      job.metrics.latencyMs = Math.max(0, this.now() - job.startedMs);
    }
    return {
      jobId: job.jobId,
      campaignId: job.campaignId,
      requestId: job.requestId,
      status: job.status,
      startedAt: job.startedAt,
      finishedAt: job.finishedAt,
      metrics: { ...job.metrics },
      ...(job.status === "succeeded" && job.result ? { result: job.result } : {}),
      ...(job.error ? { error: { ...job.error } } : {}),
    };
  }

  get(jobId: string): ProbeJobView | null {
    this.prune();
    const job = this.jobs.get(jobId);
    return job ? this.view(job) : null;
  }

  cancel(jobId: string): ProbeJobView | null {
    this.prune();
    const job = this.jobs.get(jobId);
    if (!job) return null;
    if (job.status === "running") {
      job.controller.abort();
      job.status = "cancelled";
      job.finishedMs = this.now();
      job.finishedAt = new Date(job.finishedMs).toISOString();
      job.error = { code: "cancelled", message: "The probe was cancelled." };
      job.metrics.latencyMs = Math.max(0, job.finishedMs - job.startedMs);
    }
    return this.view(job);
  }

  dispose() {
    for (const job of this.jobs.values()) {
      if (job.status === "running") {
        job.controller.abort();
        job.status = "cancelled";
        job.error = { code: "cancelled", message: "The probe was cancelled." };
      }
    }
    this.jobs.clear();
  }
}
