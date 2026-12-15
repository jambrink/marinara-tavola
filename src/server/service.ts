import { randomUUID as nodeRandomUUID } from "node:crypto";
import {
  applyCampaignPatch,
  CAMPAIGN_DOCUMENT_KIND,
  CAMPAIGN_ID_PREFIX,
  CAMPAIGN_SCHEMA_VERSION,
  createCampaignDocument,
  isValidCampaignId,
  validateCampaignCreateInput,
  validateCampaignDocument,
  validateCampaignPatchInput,
  type Campaign,
} from "../core/campaign.ts";
import { isNonEmptyString, isPlainObject, type ValidationIssue } from "../core/issues.ts";
import { CHOICE_KINDS, type ProbeAction } from "../core/probe.ts";
import { PROBE_MODES, type ProbeMode } from "../core/proof-scene.ts";
import type {
  CapabilityDocumentRecord,
  CapabilityDocumentStore,
  CapabilityLanguageModelHost,
  CapabilityResolvedLanguageModel,
  CapabilityRuntimeLogger,
} from "./host-types.ts";
import { ProbeJobManager, type ProbeJobView, type ProbeJobManagerOptions } from "./jobs.ts";
import { createInitialMetrics, REASONING_EFFORTS, runProbe, type ReasoningEffort } from "./probe-runner.ts";

export const PACKAGE_ID = "tavola";
export const PACKAGE_ROUTE_PREFIX = "/api/tavola";
// Raised to cover worst-case UTF-8 of the field limits (4 bytes per character) plus JSON overhead.
export const CAMPAIGN_BODY_MAX_BYTES = 32 * 1024;
export const PROBE_BODY_MAX_BYTES = 16 * 1024;
export const ACTION_TEXT_MAX = 2000;
export const REQUEST_ID_PATTERN = /^[A-Za-z0-9._-]{1,80}$/u;

const CAMPAIGN_SUMMARY_LIMIT = 200;
const CAMPAIGN_SUMMARY_TITLE_MAX = 120;

export interface RouteResult {
  status: number;
  body: unknown;
}

export interface TavolaServiceDeps {
  documents: CapabilityDocumentStore;
  languageModels: CapabilityLanguageModelHost;
  logger: CapabilityRuntimeLogger;
}

export interface TavolaServiceOptions {
  randomUUID?: () => string;
  now?: () => string;
  jobManager?: ProbeJobManager;
  jobManagerOptions?: ProbeJobManagerOptions;
}

interface CampaignSummary {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  revision: number;
}

interface ValidatedProbeBody {
  action: ProbeAction;
  requestId: string | null;
  reasoningEffort: ReasoningEffort | null;
  mode: ProbeMode;
}

function invalidInput(issues: ValidationIssue[]): RouteResult {
  return {
    status: 400,
    body: {
      error: "invalid_input",
      issues: issues.slice(0, 20).map((entry) => ({ path: entry.path, code: entry.code })),
    },
  };
}

function issue(path: string, code: string): ValidationIssue {
  return { path, code, message: "" };
}

function bodyTooLarge(): RouteResult {
  return {
    status: 413,
    body: { error: "body_too_large", message: "The request body is too large." },
  };
}

function jsonByteLength(value: unknown): number {
  try {
    const text = JSON.stringify(value);
    return typeof text === "string" ? Buffer.byteLength(text, "utf8") : 0;
  } catch {
    return Number.POSITIVE_INFINITY;
  }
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

function validateJobId(value: unknown): boolean {
  return typeof value === "string" && REQUEST_ID_PATTERN.test(value);
}

function campaignIdIssue(id: unknown): ValidationIssue[] {
  return isValidCampaignId(id) ? [] : [issue("id", "id.invalid")];
}

function storedCampaign(record: CapabilityDocumentRecord): Campaign | null {
  const validation = validateCampaignDocument(record.data);
  if (!validation.ok) return null;
  if (record.id !== validation.value.id) return null;
  return validation.value;
}

function isDuplicateError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /unique|duplicate|constraint|already exists/i.test(message);
}

export class TavolaService {
  private readonly documents: CapabilityDocumentStore;
  private readonly languageModels: CapabilityLanguageModelHost;
  private readonly logger: CapabilityRuntimeLogger;
  private readonly uuid: () => string;
  private readonly nowIso: () => string;
  readonly jobs: ProbeJobManager;

  constructor(deps: TavolaServiceDeps, options: TavolaServiceOptions = {}) {
    this.documents = deps.documents;
    this.languageModels = deps.languageModels;
    this.logger = deps.logger;
    this.uuid = options.randomUUID ?? nodeRandomUUID;
    this.nowIso = options.now ?? (() => new Date().toISOString());
    this.jobs = options.jobManager ?? new ProbeJobManager(options.jobManagerOptions ?? {});
  }

  private async listCampaigns(): Promise<RouteResult> {
    const records = await this.documents.list(PACKAGE_ID, CAMPAIGN_DOCUMENT_KIND);
    const campaigns: CampaignSummary[] = [];
    for (const record of records) {
      const campaign = storedCampaign(record);
      if (!campaign) continue;
      campaigns.push({
        id: campaign.id,
        title: campaign.title.slice(0, CAMPAIGN_SUMMARY_TITLE_MAX),
        createdAt: campaign.createdAt,
        updatedAt: campaign.updatedAt,
        revision: record.revision,
      });
    }
    campaigns.sort((left, right) => {
      if (left.updatedAt === right.updatedAt) return left.id < right.id ? 1 : left.id > right.id ? -1 : 0;
      return left.updatedAt < right.updatedAt ? 1 : -1;
    });
    return { status: 200, body: { campaigns: campaigns.slice(0, CAMPAIGN_SUMMARY_LIMIT) } };
  }

  async handleListCampaigns(): Promise<RouteResult> {
    return this.listCampaigns();
  }

  async handleCreateCampaign(body: unknown): Promise<RouteResult> {
    if (jsonByteLength(body) > CAMPAIGN_BODY_MAX_BYTES) return bodyTooLarge();
    const validation = validateCampaignCreateInput(body);
    if (!validation.ok) return invalidInput(validation.errors);
    const id = `${CAMPAIGN_ID_PREFIX}${this.uuid()}`;
    if (!isValidCampaignId(id)) {
      return { status: 500, body: { error: "internal", message: "Could not create a campaign id." } };
    }
    const existing = await this.documents.getById(PACKAGE_ID, id);
    if (existing) {
      return {
        status: 409,
        body: { error: "conflict", message: "A campaign with this id already exists." },
      };
    }
    const now = this.nowIso();
    const campaign = createCampaignDocument({ id, data: validation.value, now });
    let record: CapabilityDocumentRecord;
    try {
      record = await this.documents.create({
        id,
        packageId: PACKAGE_ID,
        kind: CAMPAIGN_DOCUMENT_KIND,
        name: campaign.title,
        description: "",
        data: campaign,
        createdAt: now,
        updatedAt: now,
      });
    } catch (error) {
      if (isDuplicateError(error)) {
        return {
          status: 409,
          body: { error: "conflict", message: "A campaign with this id already exists." },
        };
      }
      throw error;
    }
    return { status: 201, body: { campaign, revision: record.revision } };
  }

  async handleGetCampaign(id: unknown): Promise<RouteResult> {
    const idIssues = campaignIdIssue(id);
    if (idIssues.length > 0) return invalidInput(idIssues);
    const record = await this.documents.getById(PACKAGE_ID, id as string);
    if (!record) return { status: 404, body: { error: "not_found", message: "Campaign not found." } };
    const campaign = storedCampaign(record);
    if (!campaign) {
      return {
        status: 500,
        body: { error: "stored_invalid", message: "The stored campaign document is not valid." },
      };
    }
    return { status: 200, body: { campaign, revision: record.revision } };
  }

  async handlePatchCampaign(id: unknown, body: unknown): Promise<RouteResult> {
    const idIssues = campaignIdIssue(id);
    if (idIssues.length > 0) return invalidInput(idIssues);
    if (jsonByteLength(body) > CAMPAIGN_BODY_MAX_BYTES) return bodyTooLarge();
    const validation = validateCampaignPatchInput(body);
    if (!validation.ok) return invalidInput(validation.errors);
    const record = await this.documents.getById(PACKAGE_ID, id as string);
    if (!record) return { status: 404, body: { error: "not_found", message: "Campaign not found." } };
    const current = storedCampaign(record);
    if (!current) {
      return {
        status: 500,
        body: { error: "stored_invalid", message: "The stored campaign document is not valid." },
      };
    }
    if (record.revision !== validation.value.expectedRevision) {
      return {
        status: 409,
        body: { error: "conflict", currentRevision: record.revision },
      };
    }
    const now = this.nowIso();
    const updated = applyCampaignPatch(current, validation.value.changes, now);
    const updatedValidation = validateCampaignDocument(updated);
    if (!updatedValidation.ok) {
      return invalidInput(updatedValidation.errors);
    }
    const saved = await this.documents.update({
      id: current.id,
      packageId: PACKAGE_ID,
      expectedRevision: validation.value.expectedRevision,
      name: updated.title,
      description: "",
      data: updated,
      updatedAt: now,
    });
    if (!saved) {
      const latest = await this.documents.getById(PACKAGE_ID, current.id);
      if (!latest) return { status: 404, body: { error: "not_found", message: "Campaign not found." } };
      return {
        status: 409,
        body: { error: "conflict", currentRevision: latest.revision },
      };
    }
    return { status: 200, body: { campaign: updated, revision: saved.revision } };
  }

  private async loadCampaignForProbe(
    campaignId: string,
  ): Promise<{ ok: true; campaign: Campaign } | { ok: false; result: RouteResult }> {
    const record = await this.documents.getById(PACKAGE_ID, campaignId);
    if (!record) {
      return {
        ok: false,
        result: { status: 404, body: { error: "not_found", message: "Campaign not found." } },
      };
    }
    const campaign = storedCampaign(record);
    if (!campaign) {
      return {
        ok: false,
        result: {
          status: 500,
          body: { error: "stored_invalid", message: "The stored campaign document is not valid." },
        },
      };
    }
    return { ok: true, campaign };
  }

  private async resolveNarratorModel(
    campaign: Campaign,
  ): Promise<{ ok: true; model: CapabilityResolvedLanguageModel } | { ok: false; result: RouteResult }> {
    if (!campaign.narratorConnectionId) {
      return {
        ok: false,
        result: {
          status: 400,
          body: {
            error: "connection_missing",
            message: "Choose a Narrator connection for this campaign.",
          },
        },
      };
    }
    try {
      const model = await this.languageModels.resolveForRequest({
        connectionId: campaign.narratorConnectionId,
      });
      return { ok: true, model };
    } catch {
      this.logger.warn("Tavola could not resolve the Narrator connection for campaign %s", campaign.id);
      return {
        ok: false,
        result: {
          status: 409,
          body: {
            error: "connection_unavailable",
            message: "The selected Narrator connection is not available. Choose another saved Connection.",
          },
        },
      };
    }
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
    const resolved = await this.resolveNarratorModel(campaign);
    if (!resolved.ok) return resolved;
    const jobId = this.uuid();
    if (!validateJobId(jobId)) {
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
      execute: (signal) =>
        runProbe({
          model: resolved.model,
          campaign,
          action,
          probeId,
          signal,
          reasoningEffort,
          mode,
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
    const idIssues = campaignIdIssue(campaignId);
    if (idIssues.length > 0) return invalidInput(idIssues);
    if (jsonByteLength(body) > PROBE_BODY_MAX_BYTES) return bodyTooLarge();
    const validation = validateProbeBody(body);
    if (!validation.ok) return invalidInput(validation.issues);
    const loaded = await this.loadCampaignForProbe(campaignId as string);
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
    if (!validateJobId(jobId)) return invalidInput([issue("jobId", "jobId.invalid")]);
    const view = this.jobs.get(jobId as string);
    if (!view) return { status: 404, body: { error: "not_found", message: "Probe job not found." } };
    return { status: 200, body: view };
  }

  handleCancelProbe(jobId: unknown): RouteResult {
    if (!validateJobId(jobId)) return invalidInput([issue("jobId", "jobId.invalid")]);
    const view = this.jobs.cancel(jobId as string);
    if (!view) return { status: 404, body: { error: "not_found", message: "Probe job not found." } };
    return { status: 200, body: view };
  }

  reportInternalError(error?: unknown) {
    const rawName =
      error instanceof Error
        ? error.name
        : typeof error === "object" && error !== null && "name" in error
          ? (error as { name?: unknown }).name
          : null;
    const name =
      typeof rawName === "string" && /^[A-Za-z][A-Za-z0-9_]{0,60}$/u.test(rawName) ? rawName : "Error";
    this.logger.error(name, "Tavola request failed (%s).", name);
  }

  jobView(jobId: string): ProbeJobView | null {
    return this.jobs.get(jobId);
  }

  dispose() {
    this.jobs.dispose();
  }
}

export function createTavolaService(deps: TavolaServiceDeps, options?: TavolaServiceOptions): TavolaService {
  return new TavolaService(deps, options);
}

export { CAMPAIGN_SCHEMA_VERSION };
