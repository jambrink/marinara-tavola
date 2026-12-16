import { isValidCampaignId, type Campaign } from "../core/campaign.ts";
import { isNonEmptyString, isPlainObject, type ValidationIssue } from "../core/issues.ts";
import { CHOICE_KINDS, type ProbeAction } from "../core/probe.ts";
import { PROBE_MODES, type ProbeMode } from "../core/proof-scene.ts";
import type { CapabilityLanguageModelHost, CapabilityRuntimeLogger } from "./host-types.ts";
import { bodyTooLarge, invalidInput, issue, jsonByteLength, type RouteResult } from "./http.ts";
import { isValidJobId, REQUEST_ID_PATTERN } from "./identity.ts";
import type { ProbeJobManager, ProbeJobView } from "./jobs.ts";
import { resolveNarratorModel } from "./model-resolve.ts";
import { createInitialMetrics, REASONING_EFFORTS, runProbe, type ReasoningEffort } from "./probe-runner.ts";
import type { TavolaDocumentStore } from "./store.ts";

export const PROBE_BODY_MAX_BYTES = 16 * 1024;
export const ACTION_TEXT_MAX = 2000;

export interface ProbePipelineDeps {
  store: TavolaDocumentStore;
  jobs: ProbeJobManager;
  languageModels: CapabilityLanguageModelHost;
  logger: CapabilityRuntimeLogger;
  uuid: () => string;
}

interface ValidatedProbeBody {
  action: ProbeAction;
  requestId: string | null;
  reasoningEffort: ReasoningEffort | null;
  mode: ProbeMode;
}

function validateProbeBody(
  body: unknown,
): { ok: true; value: ValidatedProbeBody } | { ok: false; issues: ValidationIssue[] } {
  if (!isPlainObject(body)) return { ok: false, issues: [issue("", "input.type")] };
  const allowed = ["action", "requestId", "reasoningEffort", "mode"];
  const issues: ValidationIssue[] = [];
  for (const key of Object.keys(body)) {
    if (!allowed.includes(key)) issues.push(issue(key, "unknown_key"));
  }
  let action: ProbeAction | undefined;
  if (!isPlainObject(body.action)) {
    issues.push(issue("action", "action.type"));
  } else {
    for (const key of Object.keys(body.action)) {
      if (key !== "kind" && key !== "text") issues.push(issue(`action.${key}`, "unknown_key"));
    }
    const kind = body.action.kind;
    const text = body.action.text;
    if (typeof kind !== "string" || !CHOICE_KINDS.includes(kind as ProbeAction["kind"])) {
      issues.push(issue("action.kind", "action.kind"));
    }
    if (typeof text !== "string" || !isNonEmptyString(text)) {
      issues.push(issue("action.text", "action.text"));
    } else if (text.length > ACTION_TEXT_MAX) {
      issues.push(issue("action.text", "action.text.too_long"));
    }
    if (
      typeof kind === "string" &&
      CHOICE_KINDS.includes(kind as ProbeAction["kind"]) &&
      typeof text === "string" &&
      isNonEmptyString(text) &&
      text.length <= ACTION_TEXT_MAX
    ) {
      action = { kind: kind as ProbeAction["kind"], text };
    }
  }
  let requestId: string | null = null;
  if (Object.prototype.hasOwnProperty.call(body, "requestId") && body.requestId !== undefined) {
    if (typeof body.requestId !== "string" || !REQUEST_ID_PATTERN.test(body.requestId)) {
      issues.push(issue("requestId", "requestId.invalid"));
    } else {
      requestId = body.requestId;
    }
  }
  let reasoningEffort: ReasoningEffort | null = null;
  if (Object.prototype.hasOwnProperty.call(body, "reasoningEffort") && body.reasoningEffort !== undefined) {
    if (
      typeof body.reasoningEffort !== "string" ||
      !REASONING_EFFORTS.includes(body.reasoningEffort as ReasoningEffort)
    ) {
      issues.push(issue("reasoningEffort", "reasoningEffort.invalid"));
    } else {
      reasoningEffort = body.reasoningEffort as ReasoningEffort;
    }
  }
  let mode: ProbeMode = "opening";
  if (Object.prototype.hasOwnProperty.call(body, "mode") && body.mode !== undefined) {
    if (typeof body.mode !== "string" || !PROBE_MODES.includes(body.mode as ProbeMode)) {
      issues.push(issue("mode", "mode.invalid"));
    } else {
      mode = body.mode as ProbeMode;
    }
  }
  if (issues.length > 0 || !action) return { ok: false, issues };
  return { ok: true, value: { action, requestId, reasoningEffort, mode } };
}

export class ProbePipeline {
  private readonly store: TavolaDocumentStore;
  private readonly jobs: ProbeJobManager;
  private readonly languageModels: CapabilityLanguageModelHost;
  private readonly logger: CapabilityRuntimeLogger;
  private readonly uuid: () => string;

  constructor(deps: ProbePipelineDeps) {
    this.store = deps.store;
    this.jobs = deps.jobs;
    this.languageModels = deps.languageModels;
    this.logger = deps.logger;
    this.uuid = deps.uuid;
  }

  private async loadCampaignForProbe(
    campaignId: string,
  ): Promise<{ ok: true; campaign: Campaign } | { ok: false; result: RouteResult }> {
    const read = await this.store.readCampaignRecord(campaignId);
    if (!read.ok) {
      if (read.reason === "not_found") {
        return {
          ok: false,
          result: { status: 404, body: { error: "not_found", message: "Campaign not found." } },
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
    return { ok: true, campaign: read.campaign };
  }

  private notReady(): RouteResult {
    return {
      status: 409,
      body: { error: "not_ready", message: "This campaign is not ready to start." },
    };
  }

  private async loadReadyCampaignForProbe(
    campaignId: string,
  ): Promise<{ ok: true; campaign: Campaign } | { ok: false; result: RouteResult }> {
    const loaded = await this.loadCampaignForProbe(campaignId);
    if (!loaded.ok) return loaded;
    if (loaded.campaign.lifecycle === "importing") {
      return { ok: false, result: this.notReady() };
    }
    return loaded;
  }

  private async startJob(
    campaign: Campaign,
    action: ProbeAction,
    requestId: string | null,
    reasoningEffort: ReasoningEffort | null,
    mode: ProbeMode,
  ): Promise<{ ok: true; jobId: string; promise: Promise<void> } | { ok: false; result: RouteResult }> {
    const active = this.jobs.activeJobForCampaign(campaign.id);
    if (active) {
      return { ok: false, result: { status: 409, body: { error: "job_running", jobId: active } } };
    }
    const resolved = await resolveNarratorModel(this.languageModels, this.logger, campaign);
    if (!resolved.ok) return resolved;
    const jobId = this.uuid();
    if (!isValidJobId(jobId)) {
      return {
        ok: false,
        result: { status: 500, body: { error: "internal", message: "Could not create a job id." } },
      };
    }
    const probeId = requestId ?? jobId;
    const initialMetrics = createInitialMetrics(resolved.model, reasoningEffort, mode);
    const created = this.jobs.create({
      jobId,
      campaignId: campaign.id,
      requestId,
      initialMetrics,
      execute: (signal, raw) =>
        runProbe({
          model: resolved.model,
          campaign,
          action,
          probeId,
          signal,
          reasoningEffort,
          mode,
          raw,
        }),
    });
    if (!created.ok) {
      if (created.code === "job_running") {
        return {
          ok: false,
          result: { status: 409, body: { error: "job_running", jobId: created.activeJobId } },
        };
      }
      return {
        ok: false,
        result: {
          status: 429,
          body: { error: "busy", message: "Too many probe jobs. Try again after a job expires." },
        },
      };
    }
    this.logger.info("Tavola probe started for campaign %s", campaign.id);
    void created.promise.then(() => {
      const view = this.jobs.get(jobId);
      if (view?.status === "failed") {
        this.logger.warn("Tavola probe failed (%s)", view.error?.code ?? "unknown");
      }
    });
    return { ok: true, jobId, promise: created.promise };
  }

  async handleStartProbe(campaignId: unknown, body: unknown): Promise<RouteResult> {
    if (typeof campaignId !== "string" || !isValidCampaignId(campaignId)) {
      return invalidInput([issue("id", "id.invalid")]);
    }
    if (jsonByteLength(body) > PROBE_BODY_MAX_BYTES) return bodyTooLarge();
    const validation = validateProbeBody(body);
    if (!validation.ok) return invalidInput(validation.issues);
    const loaded = await this.loadReadyCampaignForProbe(campaignId);
    if (!loaded.ok) return loaded.result;
    const started = await this.startJob(
      loaded.campaign,
      validation.value.action,
      validation.value.requestId,
      validation.value.reasoningEffort,
      validation.value.mode,
    );
    if (!started.ok) return started.result;
    return { status: 202, body: { jobId: started.jobId } };
  }

  handleGetProbe(jobId: unknown): RouteResult {
    if (!isValidJobId(jobId)) return invalidInput([issue("jobId", "jobId.invalid")]);
    const view = this.jobs.get(jobId);
    if (!view) return { status: 404, body: { error: "not_found", message: "Probe job not found." } };
    return { status: 200, body: view };
  }

  handleCancelProbe(jobId: unknown): RouteResult {
    if (!isValidJobId(jobId)) return invalidInput([issue("jobId", "jobId.invalid")]);
    const cancelled = this.jobs.cancel(jobId, "probe");
    if (!cancelled) return { status: 404, body: { error: "not_found", message: "Probe job not found." } };
    const view: ProbeJobView | null = this.jobs.get(jobId);
    if (!view) return { status: 404, body: { error: "not_found", message: "Probe job not found." } };
    return { status: 200, body: view };
  }
}
