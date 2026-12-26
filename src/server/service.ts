import { randomBytes as nodeRandomBytes, randomUUID as nodeRandomUUID } from "node:crypto";
import {
  applyCampaignPatch,
  CAMPAIGN_ID_PREFIX,
  CAMPAIGN_LIMITS,
  CAMPAIGN_SCHEMA_VERSION,
  campaignView,
  createCampaignDocument,
  isValidCampaignId,
  isValidCampaignSeed,
  prepareCampaignFirstMutation,
  RESERVED_CONNECTION_IDS,
  validateCampaignCreateInput,
  validateCampaignDocument,
  validateCampaignPatchInput,
  validatePitchPatchLock,
  validateSavePointName,
  type Campaign,
  type CampaignSavePoint,
} from "../core/campaign.ts";
import { BACKUP_MAX_BYTES } from "../core/backup.ts";
import { ROUTE_ERROR_CODES } from "../core/codes.ts";
import { isNodeInVersionGroup } from "../core/history.ts";
import { isValidTurnId } from "../core/ids.ts";
import { isPositiveInteger, type ValidationIssue } from "../core/issues.ts";
import { PROGRESS_LIMITS, type Progress, type ProgressNode } from "../core/progress.ts";
import type { TurnDocument } from "../core/turn.ts";
import type {
  CapabilityDocumentRecord,
  CapabilityDocumentStore,
  CapabilityLanguageModelHost,
  CapabilityRuntimeLogger,
} from "./host-types.ts";
import { BackupManager } from "./backup.ts";
import { historyViewFor, type HistoryBusyView } from "./history.ts";
import {
  bodyTooLarge,
  bodyValidationFailure,
  invalidInput,
  issue,
  jsonByteLength,
  plainBodyValidator,
  unsupportedCampaign,
  type RouteResult,
} from "./http.ts";
import { REQUEST_ID_PATTERN, isValidJobId, sha256Hex } from "./identity.ts";
import { JobManager, type JobManagerOptions } from "./jobs.ts";
import { CampaignQueue } from "./queue.ts";
import { recoverCampaignProgress, scheduleClearInflight } from "./recovery.ts";
import { PACKAGE_ID, TavolaDocumentStore, worstUnsupportedCampaignReason } from "./store.ts";
import {
  TurnPipeline,
  validateActBody,
  validateCorrectionBody,
  validateOpeningBody,
  validateRegenerateBody,
  validateResolvingBody,
} from "./turns.ts";
import { SetupJobService, type SetupJobManagerOptions } from "./setup-jobs.ts";
import { plansView, turnGmView, turnView, type TurnView } from "./views.ts";
import { getReaderPage, type ReaderHost } from "./reader.ts";
import { getTurnFeedback, patchTurnFeedback, type TurnFeedbackHost } from "./turn-feedback.ts";
import { SpeakerLabelsModule, type SpeakerLabelsHost } from "./speaker-labels.ts";

export { PACKAGE_ID };
export { REQUEST_ID_PATTERN };
export type { RouteResult };

export const PACKAGE_ROUTE_PREFIX = "/api/tavola";
// Raised to cover worst-case UTF-8 of the field limits (4 bytes per character) plus JSON overhead.
export const CAMPAIGN_BODY_MAX_BYTES = 32 * 1024;
export const OPENING_BODY_MAX_BYTES = 16 * 1024;
export const TURN_BODY_MAX_BYTES = 16 * 1024;
export const CORRECTION_BODY_MAX_BYTES = 32 * 1024;

const CAMPAIGN_SUMMARY_LIMIT = 200;
const CAMPAIGN_SUMMARY_TITLE_MAX = 120;

export type CampaignState = "draft" | "active" | "running" | "older" | "newer" | "invalid" | "removing";

export interface TavolaServiceDeps {
  documents: CapabilityDocumentStore;
  languageModels: CapabilityLanguageModelHost;
  logger: CapabilityRuntimeLogger;
}

export interface TavolaServiceOptions {
  randomUUID?: () => string;
  randomSeed?: () => string;
  now?: () => string;
  jobManager?: JobManager;
  jobManagerOptions?: JobManagerOptions;
  setupJobManagerOptions?: SetupJobManagerOptions;
  backupMaxBytes?: number;
  // Reader page byte cap override. Injectable so tests can exercise the cap;
  // production uses the shared default from core/reader.ts.
  readerPageByteCap?: number;
  // Speaker label model call timeout in milliseconds. Injectable so tests can
  // exercise the timeout path; production uses the design's 25 seconds.
  speakerModelTimeoutMs?: number;
}

interface CampaignSummary {
  id: string;
  title: string;
  state: CampaignState;
  latestRecap: string | null;
  updatedAt: string;
  lastActivityAt: string;
  revision: number;
}

interface ProgressSummary {
  headTurnId: string | null;
  headRequestId: string | null;
  nodeCount: number;
  inflightJobId: string | null;
  turnLost: { at: string; lostTurnIds: string[] } | null;
}

function laterTimestamp(left: string, right: string | null | undefined): string {
  if (!right) return left;
  const leftMs = Date.parse(left);
  const rightMs = Date.parse(right);
  if (Number.isNaN(leftMs)) return right;
  if (Number.isNaN(rightMs)) return left;
  return rightMs > leftMs ? right : left;
}

export type HeadMoveMode = "version" | "branch" | "save_point";

export type HeadMoveBodyValidation =
  | {
      ok: true;
      expectedHeadRequestId: string | null;
      mode: HeadMoveMode;
      turnId: string | null;
      savePointId: string | null;
    }
  | { ok: false; issues: ValidationIssue[] };

export function validateHeadMoveBody(body: unknown): HeadMoveBodyValidation {
  const checked = plainBodyValidator(body, ["expectedHeadRequestId", "mode", "turnId", "savePointId"]);
  if (!checked.ok) return checked;
  const input = checked.body;
  const { issues } = checked;
  let expectedHeadRequestId: string | null = null;
  let expectedHeadValid = false;
  if (input.expectedHeadRequestId === null) {
    expectedHeadValid = true;
  } else if (
    typeof input.expectedHeadRequestId !== "string" ||
    !REQUEST_ID_PATTERN.test(input.expectedHeadRequestId)
  ) {
    issues.push(issue("expectedHeadRequestId", "expectedHeadRequestId.invalid"));
  } else {
    expectedHeadRequestId = input.expectedHeadRequestId;
    expectedHeadValid = true;
  }
  const mode =
    input.mode === "version" || input.mode === "branch" || input.mode === "save_point"
      ? (input.mode as HeadMoveMode)
      : null;
  if (mode === null) issues.push(issue("mode", "mode.invalid"));
  let turnId: string | null = null;
  let savePointId: string | null = null;
  if (mode === "version" || mode === "branch") {
    if (!isValidTurnId(input.turnId)) {
      issues.push(issue("turnId", "turnId.invalid"));
    } else {
      turnId = input.turnId;
    }
    if (Object.prototype.hasOwnProperty.call(input, "savePointId")) {
      issues.push(issue("savePointId", "savePointId.unexpected"));
    }
  } else if (mode === "save_point") {
    if (
      typeof input.savePointId !== "string" ||
      input.savePointId.length === 0 ||
      input.savePointId.length > CAMPAIGN_LIMITS.savePointIdMax
    ) {
      issues.push(issue("savePointId", "savePointId.invalid"));
    } else {
      savePointId = input.savePointId;
    }
    if (Object.prototype.hasOwnProperty.call(input, "turnId")) {
      issues.push(issue("turnId", "turnId.unexpected"));
    }
  }
  if (issues.length > 0 || !expectedHeadValid || mode === null) {
    return bodyValidationFailure(issues);
  }
  return { ok: true, expectedHeadRequestId, mode, turnId, savePointId };
}

export type SavePointAddBodyValidation =
  | { ok: true; expectedRevision: number; name: string; turnId: string }
  | { ok: false; issues: ValidationIssue[] };

export function validateSavePointAddBody(body: unknown): SavePointAddBodyValidation {
  const checked = plainBodyValidator(body, ["expectedRevision", "name", "turnId"]);
  if (!checked.ok) return checked;
  const input = checked.body;
  const { issues } = checked;
  if (!isPositiveInteger(input.expectedRevision)) {
    issues.push(issue("expectedRevision", "expectedRevision.invalid"));
  }
  const nameResult = validateSavePointName(input.name);
  if (!nameResult.ok) issues.push(...nameResult.errors);
  if (!isValidTurnId(input.turnId)) issues.push(issue("turnId", "turnId.invalid"));
  if (issues.length > 0 || !nameResult.ok) return { ok: false, issues };
  return {
    ok: true,
    expectedRevision: input.expectedRevision as number,
    name: nameResult.name,
    turnId: input.turnId as string,
  };
}

export type SavePointRenameBodyValidation =
  { ok: true; expectedRevision: number; name: string } | { ok: false; issues: ValidationIssue[] };

export function validateSavePointRenameBody(body: unknown): SavePointRenameBodyValidation {
  const checked = plainBodyValidator(body, ["expectedRevision", "name"]);
  if (!checked.ok) return checked;
  const input = checked.body;
  const { issues } = checked;
  if (!isPositiveInteger(input.expectedRevision)) {
    issues.push(issue("expectedRevision", "expectedRevision.invalid"));
  }
  const nameResult = validateSavePointName(input.name);
  if (!nameResult.ok) issues.push(...nameResult.errors);
  if (issues.length > 0 || !nameResult.ok) return { ok: false, issues };
  return {
    ok: true,
    expectedRevision: input.expectedRevision as number,
    name: nameResult.name,
  };
}

export type SavePointRemoveBodyValidation =
  { ok: true; expectedRevision: number } | { ok: false; issues: ValidationIssue[] };

export function validateSavePointRemoveBody(body: unknown): SavePointRemoveBodyValidation {
  const checked = plainBodyValidator(body, ["expectedRevision"]);
  if (!checked.ok) return checked;
  const input = checked.body;
  const { issues } = checked;
  if (!isPositiveInteger(input.expectedRevision)) {
    issues.push(issue("expectedRevision", "expectedRevision.invalid"));
  }
  if (issues.length > 0) return { ok: false, issues };
  return { ok: true, expectedRevision: input.expectedRevision as number };
}

function isValidSavePointIdParam(value: unknown): value is string {
  return (
    typeof value === "string" && value.trim().length > 0 && value.length <= CAMPAIGN_LIMITS.savePointIdMax
  );
}

function storedInvalid(): RouteResult {
  return {
    status: 500,
    body: { error: ROUTE_ERROR_CODES.storedInvalid, message: "The stored campaign document is not valid." },
  };
}

function campaignNotReady(): RouteResult {
  return {
    status: 409,
    body: { error: ROUTE_ERROR_CODES.notReady, message: "This campaign is not ready to start." },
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
  readonly jobs: JobManager;
  readonly setupJobs: SetupJobService;
  private readonly turns: TurnPipeline;
  private readonly backups: BackupManager;
  private speakerLabelsModule: SpeakerLabelsModule | null = null;
  private readonly speakerModelTimeoutMs: number | undefined;
  private readonly readerPageByteCap: number | undefined;

  constructor(deps: TavolaServiceDeps, options: TavolaServiceOptions = {}) {
    this.store = new TavolaDocumentStore(deps.documents);
    this.languageModels = deps.languageModels;
    this.logger = deps.logger;
    this.uuid = options.randomUUID ?? nodeRandomUUID;
    this.seed = options.randomSeed ?? (() => nodeRandomBytes(16).toString("hex"));
    this.nowIso = options.now ?? (() => new Date().toISOString());
    this.speakerModelTimeoutMs = options.speakerModelTimeoutMs;
    this.readerPageByteCap = options.readerPageByteCap;
    this.jobs = options.jobManager ?? new JobManager(options.jobManagerOptions ?? {});
    this.setupJobs = new SetupJobService({
      languageModels: this.languageModels,
      logger: this.logger,
      now: this.nowIso,
      uuid: this.uuid,
      store: this.store,
      queue: this.queue,
      jobs: this.jobs,
      ...(options.setupJobManagerOptions !== undefined
        ? { managerOptions: options.setupJobManagerOptions }
        : {}),
    });
    this.turns = new TurnPipeline({
      store: this.store,
      queue: this.queue,
      jobs: this.jobs,
      languageModels: this.languageModels,
      logger: this.logger,
      now: this.nowIso,
      uuid: this.uuid,
      nextSeed: () => this.nextSeed(),
      onTurnCommitted: (campaignId, turnId) => this.speakerLabels().scheduleEnsure(campaignId, turnId),
    });
    this.backups = new BackupManager({
      store: this.store,
      queue: this.queue,
      now: this.nowIso,
      uuid: this.uuid,
      nextSeed: () => this.nextSeed(),
      logger: this.logger,
      sha256: sha256Hex,
      maxBytes: options.backupMaxBytes ?? BACKUP_MAX_BYTES,
      recoverFirstTouch: (campaign) => this.recoverFirstTouchWithCampaign(campaign),
    });
  }

  private nextSeed(): string {
    const seed = this.seed();
    return isValidCampaignSeed(seed) ? seed : nodeRandomBytes(16).toString("hex");
  }

  // Runs once per process per campaign under the campaign queue. A failure
  // leaves the campaign untouched so every route can report it.
  private async recoverFirstTouchWithCampaign(campaign: Campaign): Promise<
    | { ok: true }
    | {
        ok: false;
        kind: "older" | "newer" | "invalid" | "invalid_progress" | "conflict";
        result: RouteResult;
      }
  > {
    if (this.recovered.has(campaign.id)) return { ok: true };
    if (campaign.lifecycle === "importing") return { ok: true };
    const outcome = await recoverCampaignProgress(this.store, this.jobs, campaign, this.nowIso);
    if (!outcome.ok) {
      if (outcome.reason === "unsupported") {
        return { ok: false, kind: outcome.kind, result: unsupportedCampaign(outcome.kind) };
      }
      if (outcome.reason === "invalid_progress") {
        return { ok: false, kind: "invalid_progress", result: storedInvalid() };
      }
      // A concurrent writer changed the revision. Recovery can retry later.
      return { ok: true };
    }
    this.recovered.add(campaign.id);
    return { ok: true };
  }

  private summaryStateForUnsupported(
    reason: "older" | "newer" | "invalid",
    removing: boolean,
  ): CampaignState {
    if (reason === "newer") return "newer";
    if (removing) return "removing";
    return reason === "older" ? "older" : "invalid";
  }

  private summaryBase(
    record: CapabilityDocumentRecord,
    title: string,
    state: CampaignState,
    latestRecap: string | null,
    updatedAt: string,
    lastActivityAt: string,
  ): CampaignSummary {
    return {
      id: record.id,
      title: title.slice(0, CAMPAIGN_SUMMARY_TITLE_MAX),
      state,
      latestRecap,
      updatedAt,
      lastActivityAt,
      revision: record.revision,
    };
  }

  private async listCampaigns(): Promise<RouteResult> {
    const records = await this.store.listCampaignRecords();
    const campaigns: CampaignSummary[] = [];
    for (const record of records) {
      const parsed = this.store.parseCampaignRecord(record);
      if (!parsed.ok) {
        const title = typeof record.name === "string" ? record.name : "";
        const reason = await worstUnsupportedCampaignReason(this.store, record.id, parsed.reason);
        campaigns.push(
          this.summaryBase(
            record,
            title,
            this.summaryStateForUnsupported(reason, parsed.removing),
            null,
            record.updatedAt,
            record.updatedAt,
          ),
        );
        continue;
      }
      const campaign = parsed.campaign;
      if (campaign.lifecycle === "importing") {
        await this.backups.cleanupIfInterrupted(campaign.id);
        continue;
      }
      // Classify Progress and the head Turn before any recovery write.
      const progressRead = await this.store.readProgress(campaign.id);
      if (!progressRead.ok) {
        campaigns.push(
          this.summaryBase(
            record,
            campaign.title,
            this.summaryStateForUnsupported(progressRead.reason, false),
            null,
            campaign.updatedAt,
            campaign.updatedAt,
          ),
        );
        continue;
      }
      let unsupportedHead: "older" | "newer" | "invalid" | null = null;
      if (progressRead.progress?.headTurnId !== null && progressRead.progress?.headTurnId !== undefined) {
        const headRead = await this.store.readTurn(progressRead.progress.headTurnId);
        if (!headRead.ok && headRead.reason !== "not_found") unsupportedHead = headRead.reason;
      }
      if (unsupportedHead !== null) {
        campaigns.push(
          this.summaryBase(
            record,
            campaign.title,
            this.summaryStateForUnsupported(unsupportedHead, false),
            null,
            campaign.updatedAt,
            campaign.updatedAt,
          ),
        );
        continue;
      }
      const loaded = await this.queue.run(campaign.id, async () => {
        const recovery = await this.recoverFirstTouchWithCampaign(campaign);
        if (!recovery.ok) return { ok: false as const, recovery };
        const after = await this.store.readProgress(campaign.id);
        if (!after.ok) return { ok: false as const, recovery: null, readReason: after.reason };
        return { ok: true as const, progressRead: after };
      });
      if (!loaded.ok) {
        const state =
          loaded.recovery !== null
            ? loaded.recovery.kind === "older" ||
              loaded.recovery.kind === "newer" ||
              loaded.recovery.kind === "invalid"
              ? this.summaryStateForUnsupported(loaded.recovery.kind, false)
              : "invalid"
            : this.summaryStateForUnsupported(loaded.readReason, false);
        campaigns.push(
          this.summaryBase(record, campaign.title, state, null, campaign.updatedAt, campaign.updatedAt),
        );
        continue;
      }
      const afterRead = loaded.progressRead;
      let state: CampaignState;
      let latestRecap: string | null = null;
      let headCreatedAt: string | null = null;
      const progress = afterRead.progress;
      if (progress && progress.headTurnId !== null) {
        const node = progress.nodes.find((entry) => entry.turnId === progress.headTurnId);
        if (node) {
          latestRecap = node.recap;
          headCreatedAt = node.createdAt;
        }
      }
      if (this.jobs.activeJobForCampaign(campaign.id)) state = "running";
      else if (!progress || (progress.headTurnId === null && progress.nodes.length === 0)) state = "draft";
      else state = "active";
      campaigns.push(
        this.summaryBase(
          record,
          campaign.title,
          state,
          latestRecap,
          campaign.updatedAt,
          laterTimestamp(campaign.updatedAt, headCreatedAt),
        ),
      );
    }
    campaigns.sort((left, right) => {
      if (left.lastActivityAt === right.lastActivityAt) {
        return left.id < right.id ? 1 : left.id > right.id ? -1 : 0;
      }
      return left.lastActivityAt < right.lastActivityAt ? 1 : -1;
    });
    return { status: 200, body: { campaigns: campaigns.slice(0, CAMPAIGN_SUMMARY_LIMIT) } };
  }

  async handleListCampaigns(): Promise<RouteResult> {
    return this.listCampaigns();
  }

  async handleGetConnection(connectionId: unknown): Promise<RouteResult> {
    if (
      typeof connectionId !== "string" ||
      connectionId.trim().length === 0 ||
      connectionId !== connectionId.trim() ||
      connectionId.length > CAMPAIGN_LIMITS.connectionIdMax ||
      RESERVED_CONNECTION_IDS.includes(connectionId)
    ) {
      return { status: 200, body: { model: null, available: false } };
    }
    try {
      const resolved = await this.languageModels.resolve(connectionId);
      return {
        status: 200,
        body: { model: resolved.model, available: true },
      };
    } catch {
      return { status: 200, body: { model: null, available: false } };
    }
  }

  private chapterSavePointSkipped(campaign: Campaign, turn: TurnDocument): boolean {
    if (turn.chapterEnd === null) return false;
    if (campaign.savePoints.some((entry) => entry.turnId === turn.id)) return false;
    return campaign.chapterSavePointSkips.includes(turn.id);
  }

  // The check panel needs the offering Turn's public action even when the head
  // is a correction that copies the pending check. Find the nearest ancestor
  // Progress node that offered this check, then read its public action.
  private async checkActionForTurn(progress: Progress | null, turn: TurnDocument): Promise<string | null> {
    if (turn.stateAfter.pendingCheck === null) return null;
    if (turn.kind === "act" && turn.request.kind === "act") return turn.request.action.text;
    const pendingCheckId = turn.stateAfter.pendingCheck.id;
    const nodesById = new Map((progress?.nodes ?? []).map((node) => [node.turnId, node]));
    const visited = new Set<string>();
    let parentId = turn.parentId;
    while (parentId !== null && !visited.has(parentId)) {
      visited.add(parentId);
      const node = nodesById.get(parentId);
      if (!node) break;
      if (node.offeredCheckId === pendingCheckId) {
        const read = await this.store.readTurn(node.turnId);
        if (!read.ok) return null;
        return read.turn.kind === "act" && read.turn.request.kind === "act"
          ? read.turn.request.action.text
          : null;
      }
      parentId = node.parentId;
    }
    return null;
  }

  async handleCreateCampaign(body: unknown): Promise<RouteResult> {
    if (jsonByteLength(body) > CAMPAIGN_BODY_MAX_BYTES) return bodyTooLarge();
    const validation = validateCampaignCreateInput(body);
    if (!validation.ok) return invalidInput(validation.errors);
    const id = `${CAMPAIGN_ID_PREFIX}${this.uuid()}`;
    if (!isValidCampaignId(id)) {
      return {
        status: 500,
        body: { error: ROUTE_ERROR_CODES.internal, message: "Could not create a campaign id." },
      };
    }
    const existing = await this.store.readCampaignRecord(id);
    if (!(!existing.ok && existing.reason === "not_found")) {
      return {
        status: 409,
        body: { error: ROUTE_ERROR_CODES.conflict, message: "A campaign with this id already exists." },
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
          body: { error: ROUTE_ERROR_CODES.conflict, message: "A campaign with this id already exists." },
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
          return { status: 404, body: { error: ROUTE_ERROR_CODES.notFound, message: "Campaign not found." } };
        }
        return unsupportedCampaign(await worstUnsupportedCampaignReason(this.store, id, read.reason));
      }
      const campaign = read.campaign;
      if (campaign.lifecycle === "importing") {
        return { status: 404, body: { error: ROUTE_ERROR_CODES.notFound, message: "Campaign not found." } };
      }
      const recovered = await this.recoverFirstTouchWithCampaign(campaign);
      if (!recovered.ok) return recovered.result;
      const progressRead = await this.store.readProgress(id);
      if (!progressRead.ok) return unsupportedCampaign(progressRead.reason);
      const progress = progressRead.progress;
      const activeJobId = this.jobs.activeJobForCampaign(id);
      const inflightJobId = progress?.inflight
        ? this.jobs.liveTurnJob(id, progress.inflight.requestId)
        : null;
      let headTurn: TurnView | null = null;
      let headRequestId: string | null = null;
      if (progress && progress.headTurnId !== null) {
        const headNode = progress.nodes.find((entry) => entry.turnId === progress.headTurnId);
        if (headNode) headRequestId = headNode.requestId;
        const turnRead = await this.store.readTurn(progress.headTurnId);
        if (!turnRead.ok) {
          if (turnRead.reason !== "not_found") return unsupportedCampaign(turnRead.reason);
        } else if (turnRead.turn.campaignId === id) {
          headTurn = turnView(turnRead.turn, await this.checkActionForTurn(progress, turnRead.turn), {
            chapterSavePointSkipped: this.chapterSavePointSkipped(read.campaign, turnRead.turn),
          });
        }
      }
      const state: CampaignState = activeJobId
        ? "running"
        : !progress || (progress.headTurnId === null && progress.nodes.length === 0)
          ? "draft"
          : "active";
      const summary: ProgressSummary | null = progress
        ? {
            headTurnId: progress.headTurnId,
            headRequestId,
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
            headRequestId: null,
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
          return { status: 404, body: { error: ROUTE_ERROR_CODES.notFound, message: "Campaign not found." } };
        }
        return unsupportedCampaign(await worstUnsupportedCampaignReason(this.store, id, read.reason));
      }
      const current = read.campaign;
      if (current.lifecycle === "importing") return campaignNotReady();
      const recovered = await this.recoverFirstTouchWithCampaign(current);
      if (!recovered.ok) return recovered.result;
      if (read.record.revision !== validation.value.expectedRevision) {
        return {
          status: 409,
          body: { error: ROUTE_ERROR_CODES.conflict, currentRevision: read.record.revision },
        };
      }
      if (validation.value.changes.openingPlan !== undefined) {
        const progressRead = await this.store.readProgress(id);
        if (!progressRead.ok) return unsupportedCampaign(progressRead.reason);
        const hasCommittedOpening =
          progressRead.progress !== null &&
          (progressRead.progress.headTurnId !== null || progressRead.progress.nodes.length > 0);
        // An opening reads the saved pitch before it commits. Refuse pitch
        // changes while that Turn is in flight so the plan and saved pitch
        // cannot drift apart.
        const hasOpeningInFlight =
          this.jobs.activeJobForCampaign(id) !== null || Boolean(progressRead.progress?.inflight);
        const lock = validatePitchPatchLock({
          current,
          openingPlan: validation.value.changes.openingPlan,
          hasCommittedOpening: hasCommittedOpening || hasOpeningInFlight,
        });
        if (!lock.ok) {
          return {
            status: 409,
            body: {
              error: ROUTE_ERROR_CODES.pitchLocked,
              message: "The Story pitch is locked after the opening.",
            },
          };
        }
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
            return {
              status: 404,
              body: { error: ROUTE_ERROR_CODES.notFound, message: "Campaign not found." },
            };
          }
          return storedInvalid();
        }
        return {
          status: 409,
          body: { error: ROUTE_ERROR_CODES.conflict, currentRevision: latest.record.revision },
        };
      }
      if (updatedValidation.value.speakerConnectionId !== current.speakerConnectionId) {
        // Off or a connection change aborts in-flight label work and discards
        // late results; stored labels and feedback remain for later re-enable.
        this.speakerLabels().cancelCampaign(current.id);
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
    return this.turns.startOpening(campaignId, validation.requestId);
  }

  async handleStartAct(campaignId: unknown, body: unknown): Promise<RouteResult> {
    if (typeof campaignId !== "string" || !isValidCampaignId(campaignId)) {
      return invalidInput([issue("id", "id.invalid")]);
    }
    if (jsonByteLength(body) > TURN_BODY_MAX_BYTES) return bodyTooLarge();
    const validation = validateActBody(body);
    if (!validation.ok) return invalidInput(validation.issues);
    return this.turns.startAct(
      campaignId,
      validation.requestId,
      validation.expectedHeadRequestId,
      validation.action,
    );
  }

  async handleStartRoll(campaignId: unknown, body: unknown): Promise<RouteResult> {
    if (typeof campaignId !== "string" || !isValidCampaignId(campaignId)) {
      return invalidInput([issue("id", "id.invalid")]);
    }
    if (jsonByteLength(body) > TURN_BODY_MAX_BYTES) return bodyTooLarge();
    const validation = validateResolvingBody(body);
    if (!validation.ok) return invalidInput(validation.issues);
    return this.turns.startRoll(
      campaignId,
      validation.requestId,
      validation.expectedHeadRequestId,
      validation.checkId,
    );
  }

  async handleStartBackOff(campaignId: unknown, body: unknown): Promise<RouteResult> {
    if (typeof campaignId !== "string" || !isValidCampaignId(campaignId)) {
      return invalidInput([issue("id", "id.invalid")]);
    }
    if (jsonByteLength(body) > TURN_BODY_MAX_BYTES) return bodyTooLarge();
    const validation = validateResolvingBody(body);
    if (!validation.ok) return invalidInput(validation.issues);
    return this.turns.startBackOff(
      campaignId,
      validation.requestId,
      validation.expectedHeadRequestId,
      validation.checkId,
    );
  }

  async handleStartCorrection(campaignId: unknown, body: unknown): Promise<RouteResult> {
    if (typeof campaignId !== "string" || !isValidCampaignId(campaignId)) {
      return invalidInput([issue("id", "id.invalid")]);
    }
    if (jsonByteLength(body) > CORRECTION_BODY_MAX_BYTES) return bodyTooLarge();
    const validation = validateCorrectionBody(body);
    if (!validation.ok) return invalidInput(validation.issues);
    return this.turns.startCorrection(
      campaignId,
      validation.requestId,
      validation.expectedHeadRequestId,
      validation.edits,
    );
  }

  async handleStartRegenerate(campaignId: unknown, body: unknown): Promise<RouteResult> {
    if (typeof campaignId !== "string" || !isValidCampaignId(campaignId)) {
      return invalidInput([issue("id", "id.invalid")]);
    }
    if (jsonByteLength(body) > TURN_BODY_MAX_BYTES) return bodyTooLarge();
    const validation = validateRegenerateBody(body);
    if (!validation.ok) return invalidInput(validation.issues);
    return this.turns.startRegenerate(
      campaignId,
      validation.requestId,
      validation.targetTurnId,
      validation.expectedHeadRequestId,
    );
  }

  // Read-only unsupported classification for routes that do not run first-touch
  // recovery. The Progress document and the head Turn chain must be readable
  // before any route may write.
  private async unsupportedReasonForCampaign(
    campaignId: string,
  ): Promise<"older" | "newer" | "invalid" | null> {
    let progressRead;
    try {
      progressRead = await this.store.readProgress(campaignId);
    } catch {
      return "invalid";
    }
    if (!progressRead.ok) return progressRead.reason;
    if (!progressRead.progress || progressRead.progress.headTurnId === null) return null;
    let cursor: string | null = progressRead.progress.headTurnId;
    const visited = new Set<string>();
    while (cursor !== null && !visited.has(cursor)) {
      visited.add(cursor);
      const node = progressRead.progress.nodes.find((entry) => entry.turnId === cursor);
      if (!node) break;
      const turnRead = await this.store.readTurn(cursor);
      if (!turnRead.ok && turnRead.reason !== "not_found") return turnRead.reason;
      cursor = node.parentId;
    }
    return null;
  }

  private async loadCampaignForWrite(
    id: string,
  ): Promise<
    { ok: true; record: CapabilityDocumentRecord; campaign: Campaign } | { ok: false; result: RouteResult }
  > {
    const read = await this.store.readCampaignRecord(id);
    if (!read.ok) {
      if (read.reason === "not_found") {
        return {
          ok: false,
          result: {
            status: 404,
            body: { error: ROUTE_ERROR_CODES.notFound, message: "Campaign not found." },
          },
        };
      }
      return {
        ok: false,
        result: unsupportedCampaign(await worstUnsupportedCampaignReason(this.store, id, read.reason)),
      };
    }
    if (read.removing) {
      return { ok: false, result: unsupportedCampaign("invalid") };
    }
    const childReason = await this.unsupportedReasonForCampaign(id);
    if (childReason !== null) {
      return { ok: false, result: unsupportedCampaign(childReason) };
    }
    return { ok: true, record: read.record, campaign: read.campaign };
  }

  private async persistCampaignMutation(
    current: Campaign,
    expectedRevision: number,
    mutate: (prepared: Campaign, now: string) => Campaign,
  ): Promise<RouteResult> {
    const now = this.nowIso();
    const prepared = prepareCampaignFirstMutation(current, this.nextSeed(), now);
    const updated = mutate(prepared, now);
    const validated = validateCampaignDocument(updated);
    if (!validated.ok) return invalidInput(validated.errors);
    const saved = await this.store.updateCampaign(validated.value, expectedRevision, now);
    if (!saved) {
      const latest = await this.store.readCampaignRecord(current.id);
      if (!latest.ok) {
        if (latest.reason === "not_found") {
          return { status: 404, body: { error: ROUTE_ERROR_CODES.notFound, message: "Campaign not found." } };
        }
        return storedInvalid();
      }
      return {
        status: 409,
        body: { error: ROUTE_ERROR_CODES.conflict, currentRevision: latest.record.revision },
      };
    }
    return {
      status: 200,
      body: { campaign: campaignView(validated.value), revision: saved.revision },
    };
  }

  async handleAddSavePoint(campaignId: unknown, body: unknown): Promise<RouteResult> {
    if (typeof campaignId !== "string" || !isValidCampaignId(campaignId)) {
      return invalidInput([issue("id", "id.invalid")]);
    }
    if (jsonByteLength(body) > CAMPAIGN_BODY_MAX_BYTES) return bodyTooLarge();
    const validation = validateSavePointAddBody(body);
    if (!validation.ok) return invalidInput(validation.issues);
    return this.queue.run(campaignId, async () => {
      const loaded = await this.loadCampaignForWrite(campaignId);
      if (!loaded.ok) return loaded.result;
      if (loaded.campaign.lifecycle === "importing") return campaignNotReady();
      if (loaded.record.revision !== validation.expectedRevision) {
        return {
          status: 409,
          body: { error: ROUTE_ERROR_CODES.conflict, currentRevision: loaded.record.revision },
        };
      }
      if (loaded.campaign.savePoints.length >= CAMPAIGN_LIMITS.savePointsMax) {
        return {
          status: 409,
          body: {
            error: ROUTE_ERROR_CODES.savePointsFull,
            message: "A campaign can keep at most 100 save points.",
          },
        };
      }
      const progressRead = await this.store.readProgress(campaignId);
      if (!progressRead.ok) return unsupportedCampaign(progressRead.reason);
      const node = progressRead.progress?.nodes.find((entry) => entry.turnId === validation.turnId);
      if (!node) {
        return {
          status: 409,
          body: {
            error: ROUTE_ERROR_CODES.turnNotIndexed,
            message: "The turn is not in campaign history.",
          },
        };
      }
      if (node.lost === true) {
        return {
          status: 409,
          body: { error: ROUTE_ERROR_CODES.turnLost, message: "The saved turn was lost." },
        };
      }
      const savePointId = `tavola:savepoint:${this.uuid()}`;
      if (!isValidSavePointIdParam(savePointId)) {
        return {
          status: 500,
          body: { error: ROUTE_ERROR_CODES.internal, message: "Could not create a save point id." },
        };
      }
      return this.persistCampaignMutation(loaded.campaign, validation.expectedRevision, (prepared, now) => {
        const savePoint: CampaignSavePoint = {
          id: savePointId,
          name: validation.name,
          turnId: validation.turnId,
          createdAt: now,
        };
        return {
          ...prepared,
          savePoints: [...prepared.savePoints, savePoint],
          updatedAt: now,
        };
      });
    });
  }

  async handleRenameSavePoint(
    campaignId: unknown,
    savePointId: unknown,
    body: unknown,
  ): Promise<RouteResult> {
    if (typeof campaignId !== "string" || !isValidCampaignId(campaignId)) {
      return invalidInput([issue("id", "id.invalid")]);
    }
    if (!isValidSavePointIdParam(savePointId)) {
      return invalidInput([issue("savePointId", "savePointId.invalid")]);
    }
    if (jsonByteLength(body) > CAMPAIGN_BODY_MAX_BYTES) return bodyTooLarge();
    const validation = validateSavePointRenameBody(body);
    if (!validation.ok) return invalidInput(validation.issues);
    return this.queue.run(campaignId, async () => {
      const loaded = await this.loadCampaignForWrite(campaignId);
      if (!loaded.ok) return loaded.result;
      if (loaded.campaign.lifecycle === "importing") return campaignNotReady();
      if (loaded.record.revision !== validation.expectedRevision) {
        return {
          status: 409,
          body: { error: ROUTE_ERROR_CODES.conflict, currentRevision: loaded.record.revision },
        };
      }
      const found = loaded.campaign.savePoints.some((entry) => entry.id === savePointId);
      if (!found) {
        return {
          status: 404,
          body: { error: ROUTE_ERROR_CODES.savePointNotFound, message: "Save point not found." },
        };
      }
      return this.persistCampaignMutation(loaded.campaign, validation.expectedRevision, (prepared, now) => ({
        ...prepared,
        savePoints: prepared.savePoints.map((entry) =>
          entry.id === savePointId ? { ...entry, name: validation.name } : entry,
        ),
        updatedAt: now,
      }));
    });
  }

  async handleRemoveSavePoint(
    campaignId: unknown,
    savePointId: unknown,
    body: unknown,
  ): Promise<RouteResult> {
    if (typeof campaignId !== "string" || !isValidCampaignId(campaignId)) {
      return invalidInput([issue("id", "id.invalid")]);
    }
    if (!isValidSavePointIdParam(savePointId)) {
      return invalidInput([issue("savePointId", "savePointId.invalid")]);
    }
    if (jsonByteLength(body) > CAMPAIGN_BODY_MAX_BYTES) return bodyTooLarge();
    const validation = validateSavePointRemoveBody(body);
    if (!validation.ok) return invalidInput(validation.issues);
    return this.queue.run(campaignId, async () => {
      const loaded = await this.loadCampaignForWrite(campaignId);
      if (!loaded.ok) return loaded.result;
      if (loaded.campaign.lifecycle === "importing") return campaignNotReady();
      if (loaded.record.revision !== validation.expectedRevision) {
        return {
          status: 409,
          body: { error: ROUTE_ERROR_CODES.conflict, currentRevision: loaded.record.revision },
        };
      }
      const found = loaded.campaign.savePoints.some((entry) => entry.id === savePointId);
      if (!found) {
        return {
          status: 404,
          body: { error: ROUTE_ERROR_CODES.savePointNotFound, message: "Save point not found." },
        };
      }
      return this.persistCampaignMutation(loaded.campaign, validation.expectedRevision, (prepared, now) => ({
        ...prepared,
        savePoints: prepared.savePoints.filter((entry) => entry.id !== savePointId),
        updatedAt: now,
      }));
    });
  }

  private async markProgressNodeLost(
    campaignId: string,
    progress: Progress,
    record: CapabilityDocumentRecord | null,
    turnId: string,
  ): Promise<{ ok: true } | { ok: false; result: RouteResult }> {
    if (!record) {
      return {
        ok: false,
        result: {
          status: 500,
          body: {
            error: ROUTE_ERROR_CODES.storedInvalid,
            message: "The stored progress document is not valid.",
          },
        },
      };
    }
    const now = this.nowIso();
    const lostIds = new Set(progress.turnLost?.lostTurnIds ?? []);
    lostIds.add(turnId);
    const next: Progress = {
      ...progress,
      nodes: progress.nodes.map((node) => (node.turnId === turnId ? { ...node, lost: true as const } : node)),
      turnLost: {
        at: now,
        lostTurnIds: Array.from(lostIds).slice(-PROGRESS_LIMITS.lostTurnIdsMax),
      },
    };
    const saved = await this.store.updateProgress(next, record.revision, now);
    if (!saved) {
      const latest = await this.store.readProgress(campaignId);
      return {
        ok: false,
        result: {
          status: 409,
          body: {
            error: ROUTE_ERROR_CODES.conflict,
            currentRevision: latest.ok && latest.record ? latest.record.revision : undefined,
          },
        },
      };
    }
    return { ok: true };
  }

  async handleMoveHead(campaignId: unknown, body: unknown): Promise<RouteResult> {
    if (typeof campaignId !== "string" || !isValidCampaignId(campaignId)) {
      return invalidInput([issue("id", "id.invalid")]);
    }
    if (jsonByteLength(body) > TURN_BODY_MAX_BYTES) return bodyTooLarge();
    const validation = validateHeadMoveBody(body);
    if (!validation.ok) return invalidInput(validation.issues);
    return this.queue.run(campaignId, async () => {
      const campaignRead = await this.loadCampaignForWrite(campaignId);
      if (!campaignRead.ok) return campaignRead.result;
      const campaign = campaignRead.campaign;
      if (campaign.lifecycle === "importing") return campaignNotReady();
      const active = this.jobs.activeJobForCampaign(campaignId);
      if (active) {
        return { status: 409, body: { error: ROUTE_ERROR_CODES.jobRunning, jobId: active } };
      }
      const progressRead = await this.store.readProgress(campaignId);
      if (!progressRead.ok) return unsupportedCampaign(progressRead.reason);
      let progress = progressRead.progress;
      let progressRecord = progressRead.record;
      if (progress && progress.inflight) {
        const recovered = await recoverCampaignProgress(this.store, this.jobs, campaign, this.nowIso);
        if (!recovered.ok) {
          if (recovered.reason === "unsupported") return unsupportedCampaign(recovered.kind);
          if (recovered.reason === "invalid_progress") {
            return {
              status: 500,
              body: {
                error: ROUTE_ERROR_CODES.storedInvalid,
                message: "The stored progress document is not valid.",
              },
            };
          }
          return {
            status: 409,
            body: { error: ROUTE_ERROR_CODES.conflict, message: "The campaign changed. Try again." },
          };
        }
        progress = recovered.progress;
        progressRecord = recovered.record;
      }
      const headConflictNull = {
        status: 409,
        body: {
          error: ROUTE_ERROR_CODES.headConflict,
          message: "The campaign head changed. Refresh and try again.",
          headTurnId: null,
          headRequestId: null,
        },
      };
      if (!progress) {
        return headConflictNull;
      }
      let headNode: ProgressNode | null = null;
      if (progress.headTurnId !== null) {
        headNode = progress.nodes.find((entry) => entry.turnId === progress?.headTurnId) ?? null;
        if (!headNode) {
          return {
            status: 500,
            body: {
              error: ROUTE_ERROR_CODES.storedInvalid,
              message: "The stored progress document is not valid.",
            },
          };
        }
        if (validation.expectedHeadRequestId !== headNode.requestId) {
          return {
            status: 409,
            body: {
              error: ROUTE_ERROR_CODES.headConflict,
              message: "The campaign head changed. Refresh and try again.",
              headTurnId: headNode.turnId,
              headRequestId: headNode.requestId,
            },
          };
        }
      } else {
        if (
          progress.nodes.length === 0 ||
          validation.expectedHeadRequestId !== null ||
          validation.mode === "version"
        ) {
          return headConflictNull;
        }
      }
      let targetNode: ProgressNode | undefined;
      if (validation.mode === "version") {
        if (!headNode) return headConflictNull;
        targetNode = progress.nodes.find((entry) => entry.turnId === validation.turnId);
        if (!targetNode) {
          return { status: 404, body: { error: ROUTE_ERROR_CODES.notFound, message: "Turn not found." } };
        }
        if (
          targetNode.turnId !== headNode.turnId &&
          !isNodeInVersionGroup(progress.nodes, headNode, targetNode.turnId)
        ) {
          return {
            status: 409,
            body: {
              error: ROUTE_ERROR_CODES.notInVersionGroup,
              message: "The turn is not another version of the current head.",
            },
          };
        }
      } else if (validation.mode === "branch") {
        targetNode = progress.nodes.find((entry) => entry.turnId === validation.turnId);
        if (!targetNode) {
          return { status: 404, body: { error: ROUTE_ERROR_CODES.notFound, message: "Turn not found." } };
        }
      } else {
        const savePoint = campaign.savePoints.find((entry) => entry.id === validation.savePointId);
        if (!savePoint) {
          return {
            status: 404,
            body: { error: ROUTE_ERROR_CODES.savePointNotFound, message: "Save point not found." },
          };
        }
        targetNode = progress.nodes.find((entry) => entry.turnId === savePoint.turnId);
        if (!targetNode) {
          return {
            status: 409,
            body: {
              error: ROUTE_ERROR_CODES.turnLost,
              message: "The saved turn is missing from campaign history.",
            },
          };
        }
      }
      if (targetNode.lost === true) {
        return { status: 409, body: { error: ROUTE_ERROR_CODES.turnLost, message: "This turn was lost." } };
      }
      const targetRead = await this.store.readTurn(targetNode.turnId);
      if (!targetRead.ok) {
        if (targetRead.reason === "not_found") {
          if (headNode !== null && targetNode.turnId === headNode.turnId) {
            // A missing current head must never stay selected. Reuse the recovery
            // head-loss walk so the head moves to the nearest loadable ancestor.
            const recovered = await recoverCampaignProgress(this.store, this.jobs, campaign, this.nowIso);
            if (!recovered.ok) {
              if (recovered.reason === "unsupported") return unsupportedCampaign(recovered.kind);
              if (recovered.reason === "invalid_progress") {
                return {
                  status: 500,
                  body: {
                    error: ROUTE_ERROR_CODES.storedInvalid,
                    message: "The stored progress document is not valid.",
                  },
                };
              }
              return {
                status: 409,
                body: { error: ROUTE_ERROR_CODES.conflict, message: "The campaign changed. Try again." },
              };
            }
            return {
              status: 409,
              body: {
                error: ROUTE_ERROR_CODES.turnLost,
                message: "The turn body is missing and was marked lost.",
              },
            };
          }
          const marked = await this.markProgressNodeLost(
            campaignId,
            progress,
            progressRecord,
            targetNode.turnId,
          );
          if (!marked.ok) return marked.result;
          return {
            status: 409,
            body: {
              error: ROUTE_ERROR_CODES.turnLost,
              message: "The turn body is missing and was marked lost.",
            },
          };
        }
        return unsupportedCampaign(targetRead.reason);
      }
      if (targetRead.turn.campaignId !== campaignId) {
        return {
          status: 500,
          body: { error: ROUTE_ERROR_CODES.storedInvalid, message: "The stored turn document is not valid." },
        };
      }
      if (headNode !== null && targetNode.turnId === headNode.turnId) {
        return {
          status: 200,
          body: {
            status: "unchanged",
            headTurnId: headNode.turnId,
            headRequestId: headNode.requestId,
            headTurn: turnView(targetRead.turn, await this.checkActionForTurn(progress, targetRead.turn), {
              chapterSavePointSkipped: this.chapterSavePointSkipped(campaign, targetRead.turn),
            }),
          },
        };
      }
      if (!progressRecord) {
        return {
          status: 500,
          body: {
            error: ROUTE_ERROR_CODES.storedInvalid,
            message: "The stored progress document is not valid.",
          },
        };
      }
      const nextProgress: Progress = { ...progress, headTurnId: targetNode.turnId };
      const saved = await this.store.updateProgress(nextProgress, progressRecord.revision, this.nowIso());
      if (!saved) {
        const latest = await this.store.readProgress(campaignId);
        return {
          status: 409,
          body: {
            error: ROUTE_ERROR_CODES.conflict,
            currentRevision: latest.ok && latest.record ? latest.record.revision : undefined,
          },
        };
      }
      return {
        status: 200,
        body: {
          status: "moved",
          headTurnId: targetNode.turnId,
          headRequestId: targetNode.requestId,
          headTurn: turnView(targetRead.turn, await this.checkActionForTurn(nextProgress, targetRead.turn), {
            chapterSavePointSkipped: this.chapterSavePointSkipped(campaign, targetRead.turn),
          }),
        },
      };
    });
  }

  async handleGetHistory(campaignId: unknown): Promise<RouteResult> {
    if (typeof campaignId !== "string" || !isValidCampaignId(campaignId)) {
      return invalidInput([issue("id", "id.invalid")]);
    }
    return this.queue.run(campaignId, async () => {
      const campaignRead = await this.loadCampaignForWrite(campaignId);
      if (!campaignRead.ok) return campaignRead.result;
      if (campaignRead.campaign.lifecycle === "importing") return campaignNotReady();
      const progressRead = await this.store.readProgress(campaignId);
      if (!progressRead.ok) return unsupportedCampaign(progressRead.reason);
      const progress = progressRead.progress;
      const activeJobId = this.jobs.activeJobForCampaign(campaignId);
      const activeJobView = activeJobId ? this.jobs.getJob(activeJobId) : null;
      const inflight = progress?.inflight ?? null;
      const liveInflightJobId = inflight ? this.jobs.liveTurnJob(campaignId, inflight.requestId) : null;
      const staleInflight = inflight !== null && liveInflightJobId === null;
      const liveInflight = staleInflight ? null : inflight;
      let busy: HistoryBusyView | null = null;
      if (activeJobView) {
        const job = activeJobView;
        const jobMatches = liveInflight !== null && job?.requestId === liveInflight.requestId;
        busy = {
          jobId: activeJobId ?? null,
          kind: job?.kind ?? liveInflight?.kind ?? null,
          status: job?.status ?? null,
          requestId: job?.requestId ?? liveInflight?.requestId ?? null,
          turnId: jobMatches ? liveInflight.turnId : (liveInflight?.turnId ?? job?.turnId ?? null),
          regenerateTargetId: liveInflight?.regenerateTargetId ?? null,
        };
      } else if (liveInflight !== null) {
        busy = {
          jobId: null,
          kind: liveInflight.kind,
          status: "running",
          requestId: liveInflight.requestId,
          turnId: liveInflight.turnId,
          regenerateTargetId: liveInflight.regenerateTargetId,
        };
      }
      return {
        status: 200,
        body: historyViewFor({
          progress,
          campaign: campaignRead.campaign,
          busy,
          staleInflight,
        }),
      };
    });
  }

  async handleGetPlans(campaignId: unknown): Promise<RouteResult> {
    if (typeof campaignId !== "string" || !isValidCampaignId(campaignId)) {
      return invalidInput([issue("id", "id.invalid")]);
    }
    return this.queue.run(campaignId, async () => {
      const read = await this.store.readCampaignRecord(campaignId);
      if (!read.ok) {
        if (read.reason === "not_found") {
          return { status: 404, body: { error: ROUTE_ERROR_CODES.notFound, message: "Campaign not found." } };
        }
        return unsupportedCampaign(await worstUnsupportedCampaignReason(this.store, campaignId, read.reason));
      }
      if (read.campaign.lifecycle === "importing") return campaignNotReady();
      const recovered = await this.recoverFirstTouchWithCampaign(read.campaign);
      if (!recovered.ok) return recovered.result;
      const progressRead = await this.store.readProgress(campaignId);
      if (!progressRead.ok) return unsupportedCampaign(progressRead.reason);
      const progress = progressRead.progress;
      if (!progress || progress.headTurnId === null) {
        return {
          status: 200,
          body: {
            headTurnId: null,
            headRequestId: null,
            npcs: [],
            pressures: [],
            quests: [],
            facts: [],
            plan: null,
            planCall: null,
            push: null,
            pendingMove: null,
            move: null,
            causeLog: [],
            carriedEvents: [],
            pendingCheck: null,
            pitchHistory: read.campaign.pitchHistory,
          },
        };
      }
      const node = progress.nodes.find((entry) => entry.turnId === progress.headTurnId);
      const turnRead = await this.store.readTurn(progress.headTurnId);
      if (!node) {
        return { status: 404, body: { error: ROUTE_ERROR_CODES.notFound, message: "Turn not found." } };
      }
      if (!turnRead.ok) {
        if (turnRead.reason === "not_found") {
          return { status: 404, body: { error: ROUTE_ERROR_CODES.notFound, message: "Turn not found." } };
        }
        return unsupportedCampaign(turnRead.reason);
      }
      if (turnRead.turn.campaignId !== campaignId) {
        return { status: 404, body: { error: ROUTE_ERROR_CODES.notFound, message: "Turn not found." } };
      }
      const view = plansView(turnRead.turn);
      return {
        status: 200,
        body: {
          headTurnId: node.turnId,
          headRequestId: node.requestId,
          npcs: view.npcs,
          pressures: view.pressures,
          quests: view.quests,
          facts: view.facts,
          plan: view.plan,
          planCall: turnRead.turn.planCall,
          push: turnRead.turn.push,
          pendingMove: view.pendingMove,
          move: view.move,
          causeLog: view.causeLog,
          carriedEvents: view.carriedEvents,
          pendingCheck: view.pendingCheck,
          pitchHistory: read.campaign.pitchHistory,
        },
      };
    });
  }

  async handleGetTurn(
    campaignId: unknown,
    turnId: unknown,
    query?: Record<string, string | string[] | undefined>,
  ): Promise<RouteResult> {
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
        if (read.reason === "not_found") {
          return { status: 404, body: { error: ROUTE_ERROR_CODES.notFound, message: "Turn not found." } };
        }
        return unsupportedCampaign(await worstUnsupportedCampaignReason(this.store, cid, read.reason));
      }
      if (read.campaign.lifecycle === "importing") {
        return { status: 404, body: { error: ROUTE_ERROR_CODES.notFound, message: "Turn not found." } };
      }
      const recovered = await this.recoverFirstTouchWithCampaign(read.campaign);
      if (!recovered.ok) return recovered.result;
      const progressRead = await this.store.readProgress(cid);
      if (!progressRead.ok) return unsupportedCampaign(progressRead.reason);
      if (!progressRead.progress) {
        return { status: 404, body: { error: ROUTE_ERROR_CODES.notFound, message: "Turn not found." } };
      }
      const node = progressRead.progress.nodes.find((entry) => entry.turnId === tid);
      if (!node) {
        return { status: 404, body: { error: ROUTE_ERROR_CODES.notFound, message: "Turn not found." } };
      }
      const turnRead = await this.store.readTurn(tid);
      if (!turnRead.ok) {
        if (turnRead.reason === "not_found") {
          return { status: 404, body: { error: ROUTE_ERROR_CODES.notFound, message: "Turn not found." } };
        }
        return unsupportedCampaign(turnRead.reason);
      }
      if (turnRead.turn.campaignId !== cid) {
        return { status: 404, body: { error: ROUTE_ERROR_CODES.notFound, message: "Turn not found." } };
      }
      const body: Record<string, unknown> = {
        turn: turnView(turnRead.turn, await this.checkActionForTurn(progressRead.progress, turnRead.turn), {
          chapterSavePointSkipped: this.chapterSavePointSkipped(read.campaign, turnRead.turn),
        }),
      };
      if (query?.gm === "1") body.gm = turnGmView(turnRead.turn);
      return { status: 200, body };
    });
  }

  // Read-route campaign load: the same first-touch recovery every read route
  // runs, and never a head move or a reader-driven write.
  private async loadCampaignForRead(
    campaignId: string,
  ): Promise<{ ok: true; campaign: Campaign } | { ok: false; result: RouteResult }> {
    const read = await this.store.readCampaignRecord(campaignId);
    if (!read.ok) {
      if (read.reason === "not_found") {
        return {
          ok: false,
          result: {
            status: 404,
            body: { error: ROUTE_ERROR_CODES.notFound, message: "Campaign not found." },
          },
        };
      }
      return {
        ok: false,
        result: unsupportedCampaign(
          await worstUnsupportedCampaignReason(this.store, campaignId, read.reason),
        ),
      };
    }
    if (read.campaign.lifecycle === "importing") {
      return {
        ok: false,
        result: {
          status: 404,
          body: { error: ROUTE_ERROR_CODES.notFound, message: "Campaign not found." },
        },
      };
    }
    const recovered = await this.recoverFirstTouchWithCampaign(read.campaign);
    if (!recovered.ok) return { ok: false, result: recovered.result };
    return { ok: true, campaign: read.campaign };
  }

  private readerHost(): ReaderHost {
    return {
      store: this.store,
      queue: this.queue,
      loadCampaign: (campaignId) => this.loadCampaignForRead(campaignId),
      ...(this.readerPageByteCap !== undefined ? { readerPageByteCap: this.readerPageByteCap } : {}),
    };
  }

  async handleGetReader(
    campaignId: unknown,
    query?: Record<string, string | string[] | undefined>,
  ): Promise<RouteResult> {
    return getReaderPage(this.readerHost(), campaignId, query ?? {});
  }

  private async loadCampaignForFeedback(
    campaignId: string,
  ): Promise<{ ok: true; campaign: Campaign } | { ok: false; result: RouteResult }> {
    const loaded = await this.loadCampaignForWrite(campaignId);
    if (!loaded.ok) return loaded;
    if (loaded.campaign.lifecycle === "importing") {
      return { ok: false, result: campaignNotReady() };
    }
    const recovered = await this.recoverFirstTouchWithCampaign(loaded.campaign);
    if (!recovered.ok) return { ok: false, result: recovered.result };
    return { ok: true, campaign: loaded.campaign };
  }

  private turnFeedbackHost(): TurnFeedbackHost {
    return {
      store: this.store,
      queue: this.queue,
      nowIso: this.nowIso,
      loadCampaign: (campaignId) => this.loadCampaignForFeedback(campaignId),
    };
  }

  async handleGetTurnFeedback(campaignId: unknown, turnId: unknown): Promise<RouteResult> {
    return getTurnFeedback(this.turnFeedbackHost(), campaignId, turnId);
  }

  async handlePatchTurnFeedback(campaignId: unknown, turnId: unknown, body: unknown): Promise<RouteResult> {
    return patchTurnFeedback(this.turnFeedbackHost(), campaignId, turnId, body);
  }

  // The speaker labels module is created lazily so campaigns that never use
  // the feature never allocate its in-memory state.
  private speakerLabels(): SpeakerLabelsModule {
    if (this.speakerLabelsModule === null) {
      const host: SpeakerLabelsHost = {
        store: this.store,
        queue: this.queue,
        languageModels: this.languageModels,
        logger: this.logger,
        nowIso: this.nowIso,
        loadCampaign: (campaignId) => this.loadCampaignForFeedback(campaignId),
        ...(this.speakerModelTimeoutMs !== undefined ? { modelTimeoutMs: this.speakerModelTimeoutMs } : {}),
      };
      this.speakerLabelsModule = new SpeakerLabelsModule(host);
    }
    return this.speakerLabelsModule;
  }

  async handleGetTurnSpeakerLabels(campaignId: unknown, turnId: unknown): Promise<RouteResult> {
    return this.speakerLabels().status(campaignId, turnId);
  }

  async handleEnsureTurnSpeakerLabels(
    campaignId: unknown,
    turnId: unknown,
    body: unknown,
  ): Promise<RouteResult> {
    return this.speakerLabels().ensure(campaignId, turnId, body);
  }

  async handleCorrectTurnSpeakerLabels(
    campaignId: unknown,
    turnId: unknown,
    body: unknown,
  ): Promise<RouteResult> {
    return this.speakerLabels().correct(campaignId, turnId, body);
  }

  async handleExportCampaign(campaignId: unknown): Promise<RouteResult> {
    if (typeof campaignId !== "string" || !isValidCampaignId(campaignId)) {
      return invalidInput([issue("id", "id.invalid")]);
    }
    return this.backups.exportCampaign(campaignId);
  }

  async handleRemoveCampaign(campaignId: unknown): Promise<RouteResult> {
    if (typeof campaignId !== "string" || !isValidCampaignId(campaignId)) {
      return invalidInput([issue("id", "id.invalid")]);
    }
    return this.backups.removeUnsupportedCampaign(campaignId);
  }

  async handleImportCampaign(body: unknown): Promise<RouteResult> {
    return this.backups.importCampaign(body);
  }

  handleGetJob(jobId: unknown): RouteResult {
    if (!isValidJobId(jobId)) return invalidInput([issue("jobId", "jobId.invalid")]);
    const view = this.jobs.getJob(jobId);
    if (!view) return { status: 404, body: { error: ROUTE_ERROR_CODES.notFound, message: "Job not found." } };
    return { status: 200, body: view };
  }

  handleStartGuidedSetup(body: unknown): Promise<RouteResult> {
    return this.setupJobs.handleStartGuided(body);
  }

  handleStartPitchSetup(body: unknown): Promise<RouteResult> {
    return this.setupJobs.handleStartPitch(body);
  }

  handleGetSetupJob(jobId: unknown): RouteResult {
    return this.setupJobs.handleGetJob(jobId);
  }

  handleCancelSetupJob(jobId: unknown): RouteResult {
    return this.setupJobs.handleCancelJob(jobId);
  }

  async handleCancelJob(jobId: unknown): Promise<RouteResult> {
    if (!isValidJobId(jobId)) return invalidInput([issue("jobId", "jobId.invalid")]);
    const cancelled = this.jobs.cancel(jobId);
    if (!cancelled)
      return { status: 404, body: { error: ROUTE_ERROR_CODES.notFound, message: "Job not found." } };
    if (cancelled.blocked) {
      return {
        status: 409,
        body: {
          error: ROUTE_ERROR_CODES.cancelBlocked,
          message: "The story is written; records are being saved.",
        },
      };
    }
    if (cancelled.changed && cancelled.requestId) {
      await scheduleClearInflight(
        this.queue,
        this.store,
        cancelled.campaignId,
        cancelled.requestId,
        this.nowIso,
      );
    }
    const view = this.jobs.getJob(jobId);
    if (!view) return { status: 404, body: { error: ROUTE_ERROR_CODES.notFound, message: "Job not found." } };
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

  dispose() {
    this.setupJobs.dispose();
    this.jobs.dispose();
    this.speakerLabelsModule?.dispose();
    this.queue.dispose();
    this.recovered.clear();
  }
}

export function createTavolaService(deps: TavolaServiceDeps, options?: TavolaServiceOptions): TavolaService {
  return new TavolaService(deps, options);
}

export { CAMPAIGN_SCHEMA_VERSION };
