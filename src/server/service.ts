import { randomBytes as nodeRandomBytes, randomUUID as nodeRandomUUID } from "node:crypto";
import {
  applyCampaignPatch,
  CAMPAIGN_ID_PREFIX,
  CAMPAIGN_SCHEMA_VERSION,
  campaignView,
  createCampaignDocument,
  isValidCampaignId,
  isValidCampaignSeed,
  prepareCampaignFirstMutation,
  validateCampaignCreateInput,
  validateCampaignDocument,
  validateCampaignPatchInput,
  type Campaign,
} from "../core/campaign.ts";
import { isValidTurnId } from "../core/ids.ts";
import { type ValidationIssue } from "../core/issues.ts";
import type {
  CapabilityDocumentStore,
  CapabilityLanguageModelHost,
  CapabilityRuntimeLogger,
} from "./host-types.ts";
import { bodyTooLarge, invalidInput, issue, jsonByteLength, type RouteResult } from "./http.ts";
import { REQUEST_ID_PATTERN, isValidJobId } from "./identity.ts";
import { ProbeJobManager, type ProbeJobManagerOptions, type ProbeJobView } from "./jobs.ts";
import { OpeningPipeline, validateOpeningBody } from "./opening.ts";
import { PROBE_BODY_MAX_BYTES, ProbePipeline } from "./probes.ts";
import { CampaignQueue } from "./queue.ts";
import { recoverCampaignProgress, scheduleClearInflight } from "./recovery.ts";
import { PACKAGE_ID, TavolaDocumentStore } from "./store.ts";
import { turnView, type TurnView } from "./views.ts";

export { PACKAGE_ID };
export { PROBE_BODY_MAX_BYTES };
export { REQUEST_ID_PATTERN };
export type { RouteResult };

export const PACKAGE_ROUTE_PREFIX = "/api/tavola";
// Raised to cover worst-case UTF-8 of the field limits (4 bytes per character) plus JSON overhead.
export const CAMPAIGN_BODY_MAX_BYTES = 32 * 1024;
export const OPENING_BODY_MAX_BYTES = 16 * 1024;
export const ACTION_TEXT_MAX = 2000;

const CAMPAIGN_SUMMARY_LIMIT = 200;
const CAMPAIGN_SUMMARY_TITLE_MAX = 120;

export type CampaignState = "draft" | "active" | "running" | "invalid" | "unsupported";

export interface TavolaServiceDeps {
  documents: CapabilityDocumentStore;
  languageModels: CapabilityLanguageModelHost;
  logger: CapabilityRuntimeLogger;
}

export interface TavolaServiceOptions {
  randomUUID?: () => string;
  randomSeed?: () => string;
  now?: () => string;
  jobManager?: ProbeJobManager;
  jobManagerOptions?: ProbeJobManagerOptions;
}

interface CampaignSummary {
  id: string;
  title: string;
  state: CampaignState;
  latestRecap: string | null;
  updatedAt: string;
  revision: number;
}

interface ProgressSummary {
  headTurnId: string | null;
  nodeCount: number;
  inflightJobId: string | null;
  turnLost: { at: string; lostTurnIds: string[] } | null;
}

function storedInvalid(): RouteResult {
  return {
    status: 500,
    body: { error: "stored_invalid", message: "The stored campaign document is not valid." },
  };
}

function isDuplicateError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /unique|duplicate|constraint|already exists/i.test(message);
}

export class TavolaService {
  private readonly store: TavolaDocumentStore;
  private readonly queue = new CampaignQueue();
  private readonly languageModels: CapabilityLanguageModelHost;
  private readonly logger: CapabilityRuntimeLogger;
  private readonly uuid: () => string;
  private readonly seed: () => string;
  private readonly nowIso: () => string;
  private readonly recovered = new Set<string>();
  readonly jobs: ProbeJobManager;
  private readonly probes: ProbePipeline;
  private readonly opening: OpeningPipeline;

  constructor(deps: TavolaServiceDeps, options: TavolaServiceOptions = {}) {
    this.store = new TavolaDocumentStore(deps.documents);
    this.languageModels = deps.languageModels;
    this.logger = deps.logger;
    this.uuid = options.randomUUID ?? nodeRandomUUID;
    this.seed = options.randomSeed ?? (() => nodeRandomBytes(16).toString("hex"));
    this.nowIso = options.now ?? (() => new Date().toISOString());
    this.jobs = options.jobManager ?? new ProbeJobManager(options.jobManagerOptions ?? {});
    this.probes = new ProbePipeline({
      store: this.store,
      jobs: this.jobs,
      languageModels: this.languageModels,
      logger: this.logger,
      uuid: this.uuid,
    });
    this.opening = new OpeningPipeline({
      store: this.store,
      queue: this.queue,
      jobs: this.jobs,
      languageModels: this.languageModels,
      logger: this.logger,
      now: this.nowIso,
      uuid: this.uuid,
      nextSeed: () => this.nextSeed(),
    });
  }

  private nextSeed(): string {
    const seed = this.seed();
    return isValidCampaignSeed(seed) ? seed : nodeRandomBytes(16).toString("hex");
  }

  // Runs once per process per campaign under the campaign queue.
  private async recoverFirstTouchWithCampaign(campaign: Campaign): Promise<void> {
    if (this.recovered.has(campaign.id)) return;
    if (campaign.lifecycle !== "importing") {
      const outcome = await recoverCampaignProgress(this.store, this.jobs, campaign, this.nowIso);
      if (!outcome.ok) {
        if (outcome.reason === "conflict") return;
        this.logger.warn("Tavola could not recover progress for campaign %s", campaign.id);
      }
    }
    this.recovered.add(campaign.id);
  }

  private async listCampaigns(): Promise<RouteResult> {
    const records = await this.store.listCampaignRecords();
    const campaigns: CampaignSummary[] = [];
    for (const record of records) {
      const parsed = this.store.parseCampaignRecord(record);
      if (!parsed.ok) {
        campaigns.push({
          id: record.id,
          title: (typeof record.name === "string" ? record.name : "").slice(0, CAMPAIGN_SUMMARY_TITLE_MAX),
          state: parsed.reason === "unsupported" ? "unsupported" : "invalid",
          latestRecap: null,
          updatedAt: record.updatedAt,
          revision: record.revision,
        });
        continue;
      }
      const campaign = parsed.campaign;
      const progressRead = await this.queue.run(campaign.id, async () => {
        await this.recoverFirstTouchWithCampaign(campaign);
        return this.store.readProgress(campaign.id);
      });
      let state: CampaignState;
      let latestRecap: string | null = null;
      if (!progressRead.ok) {
        state = "invalid";
      } else {
        const progress = progressRead.progress;
        let headInvalid = false;
        if (progress && progress.headTurnId !== null) {
          const node = progress.nodes.find((entry) => entry.turnId === progress.headTurnId);
          if (node) latestRecap = node.recap;
          const turnRead = await this.store.readTurn(progress.headTurnId);
          if (!turnRead.ok && turnRead.reason === "invalid") headInvalid = true;
        }
        if (this.jobs.activeJobForCampaign(campaign.id)) state = "running";
        else if (headInvalid) state = "invalid";
        else if (!progress || (progress.headTurnId === null && progress.nodes.length === 0)) state = "draft";
        else state = "active";
      }
      campaigns.push({
        id: campaign.id,
        title: campaign.title.slice(0, CAMPAIGN_SUMMARY_TITLE_MAX),
        state,
        latestRecap,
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
    const existing = await this.store.readCampaignRecord(id);
    if (!(!existing.ok && existing.reason === "not_found")) {
      return {
        status: 409,
        body: { error: "conflict", message: "A campaign with this id already exists." },
      };
    }
    const now = this.nowIso();
    const campaign = createCampaignDocument({ id, data: validation.value, now, seed: this.nextSeed() });
    let record;
    try {
      record = await this.store.createCampaign(campaign, now);
    } catch (error) {
      if (isDuplicateError(error)) {
        return {
          status: 409,
          body: { error: "conflict", message: "A campaign with this id already exists." },
        };
      }
      throw error;
    }
    return { status: 201, body: { campaign: campaignView(campaign), revision: record.revision } };
  }

  async handleGetCampaign(id: unknown): Promise<RouteResult> {
    if (typeof id !== "string" || !isValidCampaignId(id)) {
      return invalidInput([issue("id", "id.invalid")]);
    }
    return this.queue.run(id, async () => {
      const read = await this.store.readCampaignRecord(id);
      if (!read.ok) {
        if (read.reason === "not_found") {
          return { status: 404, body: { error: "not_found", message: "Campaign not found." } };
        }
        return {
          status: 200,
          body: {
            campaign: null,
            revision: read.record.revision,
            state: read.reason === "unsupported" ? "unsupported" : "invalid",
            progress: null,
            headTurn: null,
          },
        };
      }
      const campaign = read.campaign;
      await this.recoverFirstTouchWithCampaign(campaign);
      const progressRead = await this.store.readProgress(id);
      if (!progressRead.ok) {
        return {
          status: 200,
          body: {
            campaign: read.view,
            revision: read.record.revision,
            state: "invalid",
            progress: null,
            headTurn: null,
          },
        };
      }
      const progress = progressRead.progress;
      const activeJobId = this.jobs.activeJobForCampaign(id);
      const inflightJobId = progress?.inflight
        ? this.jobs.liveOpeningJob(id, progress.inflight.requestId)
        : null;
      let headTurn: TurnView | null = null;
      let headInvalid = false;
      if (progress && progress.headTurnId !== null) {
        const turnRead = await this.store.readTurn(progress.headTurnId);
        if (turnRead.ok && turnRead.turn.campaignId === id) headTurn = turnView(turnRead.turn);
        else if (!turnRead.ok && turnRead.reason === "invalid") headInvalid = true;
      }
      const state: CampaignState = activeJobId
        ? "running"
        : headInvalid
          ? "invalid"
          : !progress || (progress.headTurnId === null && progress.nodes.length === 0)
            ? "draft"
            : "active";
      const summary: ProgressSummary | null = progress
        ? {
            headTurnId: progress.headTurnId,
            nodeCount: progress.nodes.length,
            inflightJobId,
            turnLost: progress.turnLost
              ? {
                  at: progress.turnLost.at,
                  lostTurnIds: [...progress.turnLost.lostTurnIds],
                }
              : null,
          }
        : {
            headTurnId: null,
            nodeCount: 0,
            inflightJobId: null,
            turnLost: null,
          };
      return {
        status: 200,
        body: {
          campaign: read.view,
          revision: read.record.revision,
          state,
          progress: summary,
          headTurn,
        },
      };
    });
  }

  async handlePatchCampaign(id: unknown, body: unknown): Promise<RouteResult> {
    if (typeof id !== "string" || !isValidCampaignId(id)) {
      return invalidInput([issue("id", "id.invalid")]);
    }
    if (jsonByteLength(body) > CAMPAIGN_BODY_MAX_BYTES) return bodyTooLarge();
    const validation = validateCampaignPatchInput(body);
    if (!validation.ok) return invalidInput(validation.errors);
    return this.queue.run(id, async () => {
      const read = await this.store.readCampaignRecord(id);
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
        return storedInvalid();
      }
      const current = read.campaign;
      await this.recoverFirstTouchWithCampaign(current);
      if (read.record.revision !== validation.value.expectedRevision) {
        return {
          status: 409,
          body: { error: "conflict", currentRevision: read.record.revision },
        };
      }
      const now = this.nowIso();
      const prepared = prepareCampaignFirstMutation(current, this.nextSeed(), now);
      const updated = applyCampaignPatch(prepared, validation.value.changes, now);
      const updatedValidation = validateCampaignDocument(updated);
      if (!updatedValidation.ok) return invalidInput(updatedValidation.errors);
      const saved = await this.store.updateCampaign(
        updatedValidation.value,
        validation.value.expectedRevision,
        now,
      );
      if (!saved) {
        const latest = await this.store.readCampaignRecord(current.id);
        if (!latest.ok) {
          if (latest.reason === "not_found") {
            return { status: 404, body: { error: "not_found", message: "Campaign not found." } };
          }
          return storedInvalid();
        }
        return { status: 409, body: { error: "conflict", currentRevision: latest.record.revision } };
      }
      return {
        status: 200,
        body: { campaign: campaignView(updatedValidation.value), revision: saved.revision },
      };
    });
  }

  async handleStartOpening(campaignId: unknown, body: unknown): Promise<RouteResult> {
    if (typeof campaignId !== "string" || !isValidCampaignId(campaignId)) {
      return invalidInput([issue("id", "id.invalid")]);
    }
    if (jsonByteLength(body) > OPENING_BODY_MAX_BYTES) return bodyTooLarge();
    const validation = validateOpeningBody(body);
    if (!validation.ok) return invalidInput(validation.issues);
    return this.opening.start(campaignId, validation.requestId);
  }

  async handleGetTurn(campaignId: unknown, turnId: unknown): Promise<RouteResult> {
    const issues: ValidationIssue[] = [];
    if (typeof campaignId !== "string" || !isValidCampaignId(campaignId)) {
      issues.push(issue("id", "id.invalid"));
    }
    if (!isValidTurnId(turnId)) issues.push(issue("turnId", "turnId.invalid"));
    if (issues.length > 0) return invalidInput(issues);
    const cid = campaignId as string;
    const tid = turnId as string;
    return this.queue.run(cid, async () => {
      const read = await this.store.readCampaignRecord(cid);
      if (!read.ok) {
        return { status: 404, body: { error: "not_found", message: "Turn not found." } };
      }
      await this.recoverFirstTouchWithCampaign(read.campaign);
      const progressRead = await this.store.readProgress(cid);
      if (!progressRead.ok || !progressRead.progress) {
        return { status: 404, body: { error: "not_found", message: "Turn not found." } };
      }
      const node = progressRead.progress.nodes.find((entry) => entry.turnId === tid);
      if (!node) {
        return { status: 404, body: { error: "not_found", message: "Turn not found." } };
      }
      const turnRead = await this.store.readTurn(tid);
      if (!turnRead.ok || turnRead.turn.campaignId !== cid) {
        return { status: 404, body: { error: "not_found", message: "Turn not found." } };
      }
      return { status: 200, body: { turn: turnView(turnRead.turn) } };
    });
  }

  async handleStartProbe(campaignId: unknown, body: unknown): Promise<RouteResult> {
    return this.probes.handleStartProbe(campaignId, body);
  }

  handleGetProbe(jobId: unknown): RouteResult {
    return this.probes.handleGetProbe(jobId);
  }

  handleCancelProbe(jobId: unknown): RouteResult {
    return this.probes.handleCancelProbe(jobId);
  }

  handleGetJob(jobId: unknown): RouteResult {
    if (!isValidJobId(jobId)) return invalidInput([issue("jobId", "jobId.invalid")]);
    const view = this.jobs.getJob(jobId);
    if (!view) return { status: 404, body: { error: "not_found", message: "Job not found." } };
    return { status: 200, body: view };
  }

  async handleCancelJob(jobId: unknown): Promise<RouteResult> {
    if (!isValidJobId(jobId)) return invalidInput([issue("jobId", "jobId.invalid")]);
    const cancelled = this.jobs.cancel(jobId);
    if (!cancelled) return { status: 404, body: { error: "not_found", message: "Job not found." } };
    if (cancelled.kind === "opening" && cancelled.changed && cancelled.requestId) {
      await scheduleClearInflight(
        this.queue,
        this.store,
        cancelled.campaignId,
        cancelled.requestId,
        this.nowIso,
      );
    }
    const view = this.jobs.getJob(jobId);
    if (!view) return { status: 404, body: { error: "not_found", message: "Job not found." } };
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
    this.queue.dispose();
    this.recovered.clear();
  }
}

export function createTavolaService(deps: TavolaServiceDeps, options?: TavolaServiceOptions): TavolaService {
  return new TavolaService(deps, options);
}

export { CAMPAIGN_SCHEMA_VERSION };
