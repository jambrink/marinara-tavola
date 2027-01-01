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
import { isValidLineId, isValidTurnId } from "../core/ids.ts";
import { isPositiveInteger, type ValidationIssue } from "../core/issues.ts";
import {
  PROGRESS_LIMITS,
  cloneProgressLines,
  defaultLineNameFor,
  normalizeProgressLineName,
  planExplicitHeadMoveLine,
  planNamedLineCreate,
  type Progress,
  type ProgressLine,
  type ProgressNode,
  type ProgressOpeningFailure,
} from "../core/progress.ts";
import type { TurnDocument } from "../core/turn.ts";
import {
  DEFAULT_TAVOLA_SETTINGS,
  TAVOLA_SETTINGS_DOCUMENT_ID,
  TAVOLA_SETTINGS_KEYS,
  tavolaSettingsFromInput,
  validateTavolaSettingsFields,
  type TavolaSettings,
} from "../core/settings.ts";
import {
  emptyArtAuto,
  validateArtAutoEditableFields,
  type ArtAutoStopReason,
  type ArtAutoStopped,
  type TavolaArtAuto,
} from "../core/art-auto.ts";
import type {
  CapabilityDocumentRecord,
  CapabilityDocumentStore,
  CapabilityLanguageModelHost,
  CapabilityMediaHostLike,
  CapabilityPackageFiles,
  CapabilityResourceHostLike,
  CapabilityRuntimeLogger,
  CapabilitySpriteHostLike,
} from "./host-types.ts";
import { ART_LIMITS, knownNpcIdsIn, type OwnerRef } from "../core/art.ts";
import { getArtForTurn, getArtOwnerChoices, serveArtAssetFile, type ArtHost } from "./art.ts";
import {
  ArtReservationBook,
  assignCampaignArt,
  commitArtJob,
  getCampaignArtPool,
  heartbeatArtJob,
  releaseArtJob,
  reserveArtJob,
} from "./art-jobs.ts";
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
import { recoverCampaignProgress, scheduleClearInflight, type RecoveryOutcome } from "./recovery.ts";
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
import {
  getTurnBookmark,
  getTurnFeedback,
  patchTurnBookmark,
  patchTurnFeedback,
  type TurnFeedbackHost,
} from "./turn-feedback.ts";
import { lineSummariesFor, type LinesView } from "./lines.ts";
import { SpeakerLabelsModule, type SpeakerLabelsHost } from "./speaker-labels.ts";

export { PACKAGE_ID };
export { REQUEST_ID_PATTERN };
export type { RouteResult };

export const PACKAGE_ROUTE_PREFIX = "/api/tavola";
// Bounded cap derived from complete schema limits rather than a flat byte guess.
// JSON.stringify encodes control characters as 6-byte \uXXXX escapes (wider than
// 4-byte UTF-8 characters), so 6 bytes per code point covers every valid string.
// It sums every Campaign text field limit plus 70 NPC links with 200-code-point
// owner ids, then rounds up to a 4 KiB boundary with headroom for save-point names
// and traits. Result stays well below Engine's request bodyLimit.
const JSON_ESCAPED_BYTES_PER_CODE_POINT = 6;
const CAMPAIGN_TEXT_CODE_POINT_BUDGET =
  CAMPAIGN_LIMITS.titleMax +
  CAMPAIGN_LIMITS.premiseMax +
  CAMPAIGN_LIMITS.toneMax +
  CAMPAIGN_LIMITS.writingDirectionsMax +
  CAMPAIGN_LIMITS.playerNameMax +
  CAMPAIGN_LIMITS.playerDescriptionMax +
  CAMPAIGN_LIMITS.contentBoundariesMax +
  CAMPAIGN_LIMITS.artDirectionMax +
  CAMPAIGN_LIMITS.openingPlanMax * 4 +
  CAMPAIGN_LIMITS.connectionIdMax * 16;
const NPC_LINKS_MAX_JSON_BYTES =
  ART_LIMITS.npcLinksMax * (ART_LIMITS.ownerIdMax * JSON_ESCAPED_BYTES_PER_CODE_POINT + 96 + 24) + 4 * 1024;
export const CAMPAIGN_BODY_MAX_BYTES =
  Math.ceil(
    (CAMPAIGN_TEXT_CODE_POINT_BUDGET * JSON_ESCAPED_BYTES_PER_CODE_POINT +
      NPC_LINKS_MAX_JSON_BYTES +
      16 * 1024) /
      4096,
  ) * 4096;
export const OPENING_BODY_MAX_BYTES = 16 * 1024;
export const TURN_BODY_MAX_BYTES = 16 * 1024;
export const CORRECTION_BODY_MAX_BYTES = 32 * 1024;
// Five 200-code-point connection ids plus two booleans and one enum, with
// headroom for JSON escaping; far below the Engine's own request body limit.
export const SETTINGS_BODY_MAX_BYTES = 16 * 1024;
// The editable automatic-painting shape (one boolean plus a nullable stopped
// record) with headroom; far below the Engine's own request body limit.
export const ART_AUTO_BODY_MAX_BYTES = 16 * 1024;

const CAMPAIGN_SUMMARY_LIMIT = 200;
const CAMPAIGN_SUMMARY_TITLE_MAX = 120;

export type CampaignState = "draft" | "active" | "running" | "older" | "newer" | "invalid" | "removing";

export interface TavolaServiceDeps {
  documents: CapabilityDocumentStore;
  languageModels: CapabilityLanguageModelHost;
  logger: CapabilityRuntimeLogger;
  files?: CapabilityPackageFiles;
  resources?: CapabilityResourceHostLike;
  sprites?: CapabilitySpriteHostLike;
  media?: CapabilityMediaHostLike;
}

export interface TavolaServiceOptions {
  randomUUID?: () => string;
  randomLineUuid?: () => string;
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
  // Art reservations have independent IDs and clocks so tests never shift Turn
  // or named-line UUID sequences. Production keeps one expiring job per campaign.
  randomArtUuid?: () => string;
  artClock?: () => number;
  artReservationTtlMs?: number;
}

interface CampaignSummary {
  id: string;
  title: string;
  state: CampaignState;
  latestRecap: string | null;
  updatedAt: string;
  lastActivityAt: string;
  revision: number;
  openingFailure?: ProgressOpeningFailure;
}

interface ProgressSummary {
  headTurnId: string | null;
  headRequestId: string | null;
  nodeCount: number;
  inflightJobId: string | null;
  turnLost: { at: string; lostTurnIds: string[] } | null;
  lines: ProgressLine[];
  activeLineId: string | null;
  openingFailure: ProgressOpeningFailure | null;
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

function storedSettingsInvalid(): RouteResult {
  return {
    status: 500,
    body: {
      error: ROUTE_ERROR_CODES.storedInvalid,
      message: "The stored Tavola settings document is not valid.",
    },
  };
}

function storedArtAutoInvalid(): RouteResult {
  return {
    status: 500,
    body: {
      error: ROUTE_ERROR_CODES.storedInvalid,
      message: "The stored automatic painting document is not valid.",
    },
  };
}

function artAutoSettingsUnavailable(): RouteResult {
  return {
    status: 500,
    body: {
      error: ROUTE_ERROR_CODES.storedInvalid,
      message: "Tavola settings could not be read, so automatic painting state is unavailable.",
    },
  };
}

// Result of ensuring the per-campaign automatic-painting document exists.
// "invalid" is an existing malformed document (never overwritten);
// "settings_unavailable" means Tavola settings could not be read, so the
// document was left uninitialized instead of guessing a paid-feature default.
type ArtAutoEnsure =
  | { ok: true; record: CapabilityDocumentRecord; artAuto: TavolaArtAuto }
  | { ok: false; reason: "invalid" | "settings_unavailable" };

function campaignNotReady(): RouteResult {
  return {
    status: 409,
    body: { error: ROUTE_ERROR_CODES.notReady, message: "This campaign is not ready to start." },
  };
}

export const LINES_FULL_MESSAGE =
  "This campaign already has the maximum of 32 lines. You can still read and switch between your existing lines, but a new line cannot be started.";

function linesFullResult(): RouteResult {
  return {
    status: 409,
    body: {
      error: ROUTE_ERROR_CODES.linesFull,
      message: LINES_FULL_MESSAGE,
      maxLines: PROGRESS_LIMITS.linesMax,
    },
  };
}

export type CreateLineBodyValidation =
  | { ok: true; name: string | undefined; fromTurnId: string; expectedHeadRequestId: string | null }
  | { ok: false; issues: ValidationIssue[] };

export function validateCreateLineBody(body: unknown): CreateLineBodyValidation {
  const checked = plainBodyValidator(body, ["name", "fromTurnId", "expectedHeadRequestId"]);
  if (!checked.ok) return checked;
  const input = checked.body;
  const { issues } = checked;
  let expectedHeadRequestId: string | null = null;
  if (input.expectedHeadRequestId === null) {
    expectedHeadRequestId = null;
  } else if (
    typeof input.expectedHeadRequestId !== "string" ||
    !REQUEST_ID_PATTERN.test(input.expectedHeadRequestId)
  ) {
    issues.push(issue("expectedHeadRequestId", "expectedHeadRequestId.invalid"));
  } else {
    expectedHeadRequestId = input.expectedHeadRequestId;
  }
  let name: string | undefined;
  if (input.name !== undefined) {
    const normalized = normalizeProgressLineName(input.name, "Line");
    if (typeof input.name !== "string" || normalized === null) {
      issues.push(issue("name", "name.invalid"));
    } else {
      name = input.name;
    }
  }
  let fromTurnId: string | null = null;
  if (typeof input.fromTurnId !== "string" || !isValidTurnId(input.fromTurnId)) {
    issues.push(issue("fromTurnId", "fromTurnId.invalid"));
  } else {
    fromTurnId = input.fromTurnId;
  }
  if (issues.length > 0 || fromTurnId === null) {
    return bodyValidationFailure(issues);
  }
  return { ok: true, name, fromTurnId, expectedHeadRequestId };
}

export type SelectLineBodyValidation =
  { ok: true; expectedHeadRequestId: string | null } | { ok: false; issues: ValidationIssue[] };

export function validateSelectLineBody(body: unknown): SelectLineBodyValidation {
  const checked = plainBodyValidator(body, ["expectedHeadRequestId"]);
  if (!checked.ok) return checked;
  const input = checked.body;
  const { issues } = checked;
  let expectedHeadRequestId: string | null = null;
  if (input.expectedHeadRequestId === null) {
    expectedHeadRequestId = null;
  } else if (
    typeof input.expectedHeadRequestId !== "string" ||
    !REQUEST_ID_PATTERN.test(input.expectedHeadRequestId)
  ) {
    issues.push(issue("expectedHeadRequestId", "expectedHeadRequestId.invalid"));
  } else {
    expectedHeadRequestId = input.expectedHeadRequestId;
  }
  if (issues.length > 0) return bodyValidationFailure(issues);
  return { ok: true, expectedHeadRequestId };
}

export type TavolaSettingsPutBodyValidation =
  | { ok: true; value: { expectedRevision: number | null; settings: TavolaSettings } }
  | { ok: false; issues: ValidationIssue[] };

// PUT /settings replaces the whole settings shape. expectedRevision is the
// revision the client last read: null when no settings document exists yet,
// otherwise the document revision it based its edit on.
export function validateTavolaSettingsPutBody(body: unknown): TavolaSettingsPutBodyValidation {
  const checked = plainBodyValidator(body, ["expectedRevision", ...TAVOLA_SETTINGS_KEYS]);
  if (!checked.ok) return checked;
  const input = checked.body;
  const { issues } = checked;
  let expectedRevision: number | null = null;
  if (input.expectedRevision === null) {
    expectedRevision = null;
  } else if (!isPositiveInteger(input.expectedRevision)) {
    issues.push(issue("expectedRevision", "expectedRevision.invalid"));
  } else {
    expectedRevision = input.expectedRevision as number;
  }
  validateTavolaSettingsFields(input, issues);
  if (issues.length > 0) return bodyValidationFailure(issues);
  return { ok: true, value: { expectedRevision, settings: tavolaSettingsFromInput(input) } };
}

export type ArtAutoPutBodyValidation =
  | {
      ok: true;
      value: { expectedRevision: number; paintAutomatically: boolean; stopped: ArtAutoStopped | null };
    }
  | { ok: false; issues: ValidationIssue[] };

// PUT /campaigns/:id/art-auto replaces the editable automatic-painting state
// (the enabled switch and the stopped record) under expectedRevision CAS.
// Claims are not part of this shape: the server reserve path appends them
// under the campaign queue, and claims are never removed.
export function validateArtAutoPutBody(body: unknown): ArtAutoPutBodyValidation {
  const checked = plainBodyValidator(body, ["expectedRevision", "paintAutomatically", "stopped"]);
  if (!checked.ok) return checked;
  const input = checked.body;
  const { issues } = checked;
  if (!isPositiveInteger(input.expectedRevision)) {
    issues.push(issue("expectedRevision", "expectedRevision.invalid"));
  }
  validateArtAutoEditableFields(input, issues);
  if (issues.length > 0) return bodyValidationFailure(issues);
  const rawStopped = input.stopped;
  const stopped: ArtAutoStopped | null =
    rawStopped === null || rawStopped === undefined
      ? null
      : {
          reason: (rawStopped as Record<string, unknown>).reason as ArtAutoStopReason,
          at: (rawStopped as Record<string, unknown>).at as string,
        };
  return {
    ok: true,
    value: {
      expectedRevision: input.expectedRevision as number,
      paintAutomatically: input.paintAutomatically as boolean,
      stopped,
    },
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
  private readonly lineUuid: () => string;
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
  private readonly files: CapabilityPackageFiles | undefined;
  private readonly resources: CapabilityResourceHostLike | undefined;
  private readonly sprites: CapabilitySpriteHostLike | undefined;
  private readonly media: CapabilityMediaHostLike | undefined;
  private readonly artReservations: ArtReservationBook;

  constructor(deps: TavolaServiceDeps, options: TavolaServiceOptions = {}) {
    this.store = new TavolaDocumentStore(deps.documents);
    this.languageModels = deps.languageModels;
    this.logger = deps.logger;
    this.files = deps.files;
    this.resources = deps.resources;
    this.sprites = deps.sprites;
    this.media = deps.media;
    this.artReservations = new ArtReservationBook({
      ...(options.artClock !== undefined ? { now: options.artClock } : {}),
      ...(options.randomArtUuid !== undefined ? { uuid: options.randomArtUuid } : {}),
      ...(options.artReservationTtlMs !== undefined ? { ttlMs: options.artReservationTtlMs } : {}),
    });
    this.uuid = options.randomUUID ?? nodeRandomUUID;
    this.lineUuid = options.randomLineUuid ?? nodeRandomUUID;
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
      lineUuid: this.lineUuid,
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
      ...(deps.files !== undefined ? { files: deps.files } : {}),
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
    if (this.recovered.has(campaign.id)) {
      // A job can end after its campaign was first read, such as when the
      // service disposes an opening. Check Progress so a stale inflight
      // marker still gets lazy recovery.
      const progressRead = await this.store.readProgress(campaign.id);
      if (!progressRead.ok || !progressRead.progress?.inflight) return { ok: true };
      if (this.jobs.liveTurnJob(campaign.id, progressRead.progress.inflight.requestId)) return { ok: true };
    }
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
    openingFailure: ProgressOpeningFailure | null = null,
  ): CampaignSummary {
    return {
      id: record.id,
      title: title.slice(0, CAMPAIGN_SUMMARY_TITLE_MAX),
      state,
      latestRecap,
      updatedAt,
      lastActivityAt,
      revision: record.revision,
      ...(openingFailure ? { openingFailure } : {}),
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
        const headRead = await this.store.readTurn(progressRead.progress.headTurnId, {
          classificationOnly: true,
        });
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
          afterRead.progress?.openingFailure ?? null,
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

  // Tavola-wide settings. GET returns the built-in defaults without writing
  // when no settings document exists yet. PUT replaces the whole shape with
  // compare-and-set semantics under the settings queue key.
  async handleGetTavolaSettings(): Promise<RouteResult> {
    const read = await this.store.readTavolaSettingsRecord();
    if (!read.ok) return storedSettingsInvalid();
    if (read.record === null || read.settings === null) {
      return { status: 200, body: { settings: DEFAULT_TAVOLA_SETTINGS, revision: null } };
    }
    return { status: 200, body: { settings: read.settings, revision: read.record.revision } };
  }

  async handlePutTavolaSettings(body: unknown): Promise<RouteResult> {
    if (jsonByteLength(body) > SETTINGS_BODY_MAX_BYTES) return bodyTooLarge();
    const validation = validateTavolaSettingsPutBody(body);
    if (!validation.ok) return invalidInput(validation.issues);
    const { expectedRevision, settings } = validation.value;
    // The document is Tavola-wide, so it serializes on its own queue key; no
    // campaign id can equal it because campaign ids follow their own pattern.
    return this.queue.run(TAVOLA_SETTINGS_DOCUMENT_ID, async () => {
      const read = await this.store.readTavolaSettingsRecord();
      if (!read.ok) return storedSettingsInvalid();
      const currentRevision = read.record === null ? null : read.record.revision;
      if (currentRevision !== expectedRevision) {
        return {
          status: 409,
          body: { error: ROUTE_ERROR_CODES.conflict, currentRevision },
        };
      }
      const now = this.nowIso();
      if (read.record === null) {
        let created: CapabilityDocumentRecord;
        try {
          created = await this.store.createTavolaSettings(settings, now);
        } catch (error) {
          if (!isDuplicateError(error)) throw error;
          // A concurrent create won the race; report its revision.
          const latest = await this.store.readTavolaSettingsRecord();
          return {
            status: 409,
            body: {
              error: ROUTE_ERROR_CODES.conflict,
              currentRevision: latest.ok && latest.record !== null ? latest.record.revision : null,
            },
          };
        }
        return { status: 200, body: { settings, revision: created.revision } };
      }
      // The equality check above makes read.record.revision the expected revision.
      const saved = await this.store.updateTavolaSettings(settings, read.record.revision, now);
      if (!saved) {
        const latest = await this.store.readTavolaSettingsRecord();
        return {
          status: 409,
          body: {
            error: ROUTE_ERROR_CODES.conflict,
            currentRevision: latest.ok && latest.record !== null ? latest.record.revision : null,
          },
        };
      }
      return { status: 200, body: { settings, revision: saved.revision } };
    });
  }

  // Resolves the Tavola paintAutomatically default for one-time art-auto
  // initialization. A genuinely absent settings record uses the built-in
  // default; a present, readable record copies its value. A malformed record
  // or a read failure returns null: initialization must not guess a
  // paid-feature default, so the document stays uninitialized and a later
  // detail load retries when settings are readable.
  private async paintAutomaticallyDefaultForInit(): Promise<boolean | null> {
    try {
      const read = await this.store.readTavolaSettingsRecord();
      if (!read.ok) return null;
      return (read.settings ?? DEFAULT_TAVOLA_SETTINGS).paintAutomatically;
    } catch {
      return null;
    }
  }

  // Create-if-absent initialization of the per-campaign automatic-painting
  // document. Runs under the campaign queue, so concurrent loads converge on
  // one create with no duplicate or clobber. The Tavola default is copied
  // once at initialization; later default changes or settings outages never
  // touch an initialized document. An existing malformed document fails
  // honestly and is never overwritten. Unreadable settings leave the document
  // uninitialized instead of guessing On or Off; campaign creation and detail
  // stay usable, and a later detail load retries the initialization.
  private async ensureArtAutoDocument(campaignId: string): Promise<ArtAutoEnsure> {
    const read = await this.store.readArtAutoRecord(campaignId);
    if (!read.ok) return { ok: false, reason: "invalid" };
    if (read.record !== null && read.artAuto !== null) {
      return { ok: true, record: read.record, artAuto: read.artAuto };
    }
    const paintAutomatically = await this.paintAutomaticallyDefaultForInit();
    if (paintAutomatically === null) return { ok: false, reason: "settings_unavailable" };
    const fresh = emptyArtAuto(paintAutomatically);
    try {
      const created = await this.store.createArtAuto(fresh, campaignId, this.nowIso());
      return { ok: true, record: created, artAuto: fresh };
    } catch (error) {
      if (!isDuplicateError(error)) throw error;
      // A concurrent create won the race; converge on the stored document
      // instead of assuming its shape.
      const again = await this.store.readArtAutoRecord(campaignId);
      if (!again.ok) return { ok: false, reason: "invalid" };
      if (again.record === null || again.artAuto === null) throw error;
      return { ok: true, record: again.record, artAuto: again.artAuto };
    }
  }

  // GET /campaigns/:id/art-auto reads the per-campaign automatic-painting
  // document under the campaign queue after the campaign read. It makes no
  // model calls and starts no automatic work. While Tavola settings are
  // unreadable and the document is absent, it answers an honest error instead
  // of guessing a default.
  async handleGetArtAuto(campaignId: unknown): Promise<RouteResult> {
    if (typeof campaignId !== "string" || !isValidCampaignId(campaignId)) {
      return invalidInput([issue("id", "id.invalid")]);
    }
    return this.queue.run(campaignId, async () => {
      const loaded = await this.loadCampaignForRead(campaignId);
      if (!loaded.ok) return loaded.result;
      const ensured = await this.ensureArtAutoDocument(campaignId);
      if (!ensured.ok) {
        return ensured.reason === "invalid" ? storedArtAutoInvalid() : artAutoSettingsUnavailable();
      }
      return { status: 200, body: { artAuto: ensured.artAuto, revision: ensured.record.revision } };
    });
  }

  // PUT /campaigns/:id/art-auto replaces the editable automatic-painting
  // state (the enabled switch and the stopped record) under expectedRevision
  // CAS, preserving the stored claims. Resume clears stopped; the switch sets
  // paintAutomatically. Claims are never client-writable.
  async handlePutArtAuto(campaignId: unknown, body: unknown): Promise<RouteResult> {
    if (typeof campaignId !== "string" || !isValidCampaignId(campaignId)) {
      return invalidInput([issue("id", "id.invalid")]);
    }
    if (jsonByteLength(body) > ART_AUTO_BODY_MAX_BYTES) return bodyTooLarge();
    const validation = validateArtAutoPutBody(body);
    if (!validation.ok) return invalidInput(validation.issues);
    const { expectedRevision, paintAutomatically, stopped } = validation.value;
    return this.queue.run(campaignId, async () => {
      const loaded = await this.loadCampaignForRead(campaignId);
      if (!loaded.ok) return loaded.result;
      const ensured = await this.ensureArtAutoDocument(campaignId);
      if (!ensured.ok) {
        return ensured.reason === "invalid" ? storedArtAutoInvalid() : artAutoSettingsUnavailable();
      }
      if (ensured.record.revision !== expectedRevision) {
        return {
          status: 409,
          body: { error: ROUTE_ERROR_CODES.conflict, currentRevision: ensured.record.revision },
        };
      }
      const next: TavolaArtAuto = {
        paintAutomatically,
        claims: ensured.artAuto.claims,
        stopped,
      };
      const saved = await this.store.updateArtAuto(next, campaignId, ensured.record.revision, this.nowIso());
      if (!saved) {
        const latest = await this.store.readArtAutoRecord(campaignId);
        return {
          status: 409,
          body: {
            error: ROUTE_ERROR_CODES.conflict,
            currentRevision: latest.ok && latest.record !== null ? latest.record.revision : null,
          },
        };
      }
      return { status: 200, body: { artAuto: next, revision: saved.revision } };
    });
  }

  // Best-effort stop clearing after a successful Campaign save that changed
  // the Image connection to a different non-null connection. It runs inside
  // the campaign queue, writes only the art-auto document under its own CAS
  // (the Campaign revision is never touched a second time), and preserves the
  // enabled state and every claim. A missing, uninitialized, or malformed
  // document has nothing to clear, and a failed follow-up write leaves the
  // saved connection change honest instead of rolling it back.
  private async clearArtAutoStoppedAfterConnectionChange(campaignId: string): Promise<void> {
    try {
      const read = await this.store.readArtAutoRecord(campaignId);
      if (!read.ok || read.record === null || read.artAuto === null || read.artAuto.stopped === null) return;
      await this.store.updateArtAuto(
        { ...read.artAuto, stopped: null },
        campaignId,
        read.record.revision,
        this.nowIso(),
      );
    } catch {
      // Best-effort: the saved Campaign result stands either way.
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
    // The per-campaign automatic-painting document is initialized with the
    // campaign through the same create-if-absent path as a detail load: the
    // current Tavola default is copied once, unreadable settings leave the
    // document uninitialized (the first detail load retries) instead of
    // guessing a paid-feature default, and a host write failure keeps
    // creation atomic.
    let ensured: ArtAutoEnsure;
    try {
      ensured = await this.ensureArtAutoDocument(id);
    } catch (error) {
      try {
        await this.store.removeCampaignIfPresent(id);
      } catch {
        // The detail-load initialization covers a leftover campaign.
      }
      throw error;
    }
    if (!ensured.ok && ensured.reason === "invalid") {
      // A malformed document already stored under this fresh id is never
      // overwritten; fail creation honestly instead of attaching to it.
      try {
        await this.store.removeCampaignIfPresent(id);
      } catch {
        // Best effort; the malformed document still fails honestly on read.
      }
      return storedArtAutoInvalid();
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
      // A current-save campaign that predates the automatic-painting document
      // is initialized once here, on its first detail load, under the campaign
      // queue. Unreadable Tavola settings leave it uninitialized (a later load
      // retries) without making the detail unusable. An existing malformed
      // document is never overwritten and never blocks the story detail
      // either: the art-auto routes and the automatic reserve fail closed on
      // their own, so only automatic painting is unavailable.
      await this.ensureArtAutoDocument(id);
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
      let headKnownNpcIds = new Set<string>();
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
          headKnownNpcIds = knownNpcIdsIn(turnRead.turn.stateAfter.npcs);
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
            lines: cloneProgressLines(progress.lines),
            activeLineId: progress.activeLineId,
            openingFailure: progress.openingFailure ?? null,
          }
        : {
            headTurnId: null,
            headRequestId: null,
            nodeCount: 0,
            inflightJobId: null,
            turnLost: null,
            lines: [],
            activeLineId: null,
            openingFailure: null,
          };
      return {
        status: 200,
        body: {
          campaign: campaignView(read.campaign, { introducedNpcIds: headKnownNpcIds }),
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
      if (validation.value.changes.npcLinks !== undefined) {
        const linksCheck = await this.validateNpcLinksAgainstIndexedTurns(
          id,
          validation.value.changes.npcLinks,
        );
        if (!linksCheck.ok) return linksCheck.result;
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
      if (
        updatedValidation.value.imageConnectionId !== null &&
        updatedValidation.value.imageConnectionId !== current.imageConnectionId
      ) {
        // Choosing a different non-null Image connection clears a valid stopped
        // record while preserving claims and the enabled state. Saving the same
        // connection, clearing it, unrelated Campaign edits, and Tavola-wide
        // default changes never clear it.
        await this.clearArtAutoStoppedAfterConnectionChange(id);
      }
      return {
        status: 200,
        body: {
          campaign: campaignView(updatedValidation.value, {
            introducedNpcIds: await this.introducedNpcIdsFor(id),
          }),
          revision: saved.revision,
        },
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
      const turnRead = await this.store.readTurn(cursor, { classificationOnly: true });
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
      body: {
        campaign: campaignView(validated.value, {
          introducedNpcIds: await this.introducedNpcIdsFor(current.id),
        }),
        revision: saved.revision,
      },
    };
  }

  private async introducedNpcIdsFor(campaignId: string): Promise<Set<string>> {
    try {
      const progressRead = await this.store.readProgress(campaignId);
      const headTurnId = progressRead.ok ? (progressRead.progress?.headTurnId ?? null) : null;
      if (headTurnId === null) return new Set();
      const turnRead = await this.store.readTurn(headTurnId);
      return turnRead.ok && turnRead.turn.campaignId === campaignId
        ? knownNpcIdsIn(turnRead.turn.stateAfter.npcs)
        : new Set();
    } catch {
      return new Set();
    }
  }

  // Validates submitted NPC link keys against NPCs in readable indexed Turns
  // without listing Turn documents. Links for NPCs absent from every indexed
  // Turn are refused; immutable WorldNpc records are never modified.
  private async validateNpcLinksAgainstIndexedTurns(
    campaignId: string,
    links: Record<string, OwnerRef | null>,
  ): Promise<{ ok: true } | { ok: false; result: RouteResult }> {
    const remaining = new Set(Object.keys(links));
    if (remaining.size === 0) return { ok: true };
    const progressRead = await this.store.readProgress(campaignId);
    if (!progressRead.ok) return { ok: false, result: unsupportedCampaign(progressRead.reason) };
    for (const node of progressRead.progress?.nodes ?? []) {
      if (node.lost === true) continue;
      const turnRead = await this.store.readTurn(node.turnId);
      if (!turnRead.ok || turnRead.turn.campaignId !== campaignId) continue;
      for (const npc of turnRead.turn.stateAfter.npcs) remaining.delete(npc.id);
      if (remaining.size === 0) break;
    }
    if (remaining.size > 0) {
      return { ok: false, result: invalidInput([issue("npcLinks", "npcLinks.invalid")]) };
    }
    return { ok: true };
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

  private headConflictNullResult(): RouteResult {
    return {
      status: 409,
      body: {
        error: ROUTE_ERROR_CODES.headConflict,
        message: "The campaign head changed. Refresh and try again.",
        headTurnId: null,
        headRequestId: null,
      },
    };
  }

  private progressStoredInvalidResult(): RouteResult {
    return {
      status: 500,
      body: {
        error: ROUTE_ERROR_CODES.storedInvalid,
        message: "The stored progress document is not valid.",
      },
    };
  }

  private recoveryFailureResult(outcome: Extract<RecoveryOutcome, { ok: false }>): RouteResult {
    if (outcome.reason === "unsupported") return unsupportedCampaign(outcome.kind);
    if (outcome.reason === "invalid_progress") return this.progressStoredInvalidResult();
    return {
      status: 409,
      body: { error: ROUTE_ERROR_CODES.conflict, message: "The campaign changed. Try again." },
    };
  }

  // Runs inside the campaign queue. Applies campaign write guards, first-touch
  // and loss recovery (so line tips are repaired before any move), and the
  // expectedHeadRequestId compare-and-swap check. Makes no writes on a healthy
  // state.
  private async prepareHeadMoveInQueue(
    campaignId: string,
    expectedHeadRequestId: string | null,
    mode: HeadMoveMode,
  ): Promise<
    | {
        ok: true;
        campaign: Campaign;
        progress: Progress;
        progressRecord: CapabilityDocumentRecord;
        headNode: ProgressNode | null;
      }
    | { ok: false; result: RouteResult }
  > {
    const campaignRead = await this.loadCampaignForWrite(campaignId);
    if (!campaignRead.ok) return { ok: false, result: campaignRead.result };
    const campaign = campaignRead.campaign;
    if (campaign.lifecycle === "importing") return { ok: false, result: campaignNotReady() };
    const active = this.jobs.activeJobForCampaign(campaignId);
    if (active) {
      return {
        ok: false,
        result: { status: 409, body: { error: ROUTE_ERROR_CODES.jobRunning, jobId: active } },
      };
    }
    const progressRead = await this.store.readProgress(campaignId);
    if (!progressRead.ok) return { ok: false, result: unsupportedCampaign(progressRead.reason) };
    let progress = progressRead.progress;
    let progressRecord = progressRead.record;
    if (progress && (progress.inflight !== null || progress.nodes.some((node) => node.lost === true))) {
      const recovered = await recoverCampaignProgress(this.store, this.jobs, campaign, this.nowIso);
      if (!recovered.ok) return { ok: false, result: this.recoveryFailureResult(recovered) };
      progress = recovered.progress;
      progressRecord = recovered.record;
    }
    if (!progress) return { ok: false, result: this.headConflictNullResult() };
    let headNode: ProgressNode | null = null;
    if (progress.headTurnId !== null) {
      headNode = progress.nodes.find((entry) => entry.turnId === progress.headTurnId) ?? null;
      if (!headNode) return { ok: false, result: this.progressStoredInvalidResult() };
      if (expectedHeadRequestId !== headNode.requestId) {
        return {
          ok: false,
          result: {
            status: 409,
            body: {
              error: ROUTE_ERROR_CODES.headConflict,
              message: "The campaign head changed. Refresh and try again.",
              headTurnId: headNode.turnId,
              headRequestId: headNode.requestId,
            },
          },
        };
      }
    } else if (progress.nodes.length === 0 || expectedHeadRequestId !== null || mode === "version") {
      return { ok: false, result: this.headConflictNullResult() };
    }
    if (!progressRecord) return { ok: false, result: this.progressStoredInvalidResult() };
    return { ok: true, campaign, progress, progressRecord, headNode };
  }

  // Runs inside the campaign queue. Verifies the target Turn body is indexed,
  // not lost, owned by this campaign, and loadable, marking and reporting
  // missing bodies through the existing loss paths.
  private async loadTargetForHeadMoveInQueue(
    campaign: Campaign,
    progress: Progress,
    progressRecord: CapabilityDocumentRecord,
    headNode: ProgressNode | null,
    targetNode: ProgressNode,
  ): Promise<{ ok: true; targetTurn: TurnDocument } | { ok: false; result: RouteResult }> {
    const campaignId = campaign.id;
    if (targetNode.lost === true) {
      return {
        ok: false,
        result: { status: 409, body: { error: ROUTE_ERROR_CODES.turnLost, message: "This turn was lost." } },
      };
    }
    const targetRead = await this.store.readTurn(targetNode.turnId);
    if (!targetRead.ok) {
      if (targetRead.reason === "not_found") {
        if (headNode !== null && targetNode.turnId === headNode.turnId) {
          const recovered = await recoverCampaignProgress(this.store, this.jobs, campaign, this.nowIso);
          if (!recovered.ok) {
            if (recovered.reason === "unsupported") {
              return { ok: false, result: unsupportedCampaign(recovered.kind) };
            }
            if (recovered.reason === "invalid_progress") {
              return { ok: false, result: this.progressStoredInvalidResult() };
            }
            return {
              ok: false,
              result: {
                status: 409,
                body: { error: ROUTE_ERROR_CODES.conflict, message: "The campaign changed. Try again." },
              },
            };
          }
          return {
            ok: false,
            result: {
              status: 409,
              body: {
                error: ROUTE_ERROR_CODES.turnLost,
                message: "The turn body is missing and was marked lost.",
              },
            },
          };
        }
        const marked = await this.markProgressNodeLost(
          campaignId,
          progress,
          progressRecord,
          targetNode.turnId,
        );
        if (!marked.ok) return marked;
        return {
          ok: false,
          result: {
            status: 409,
            body: {
              error: ROUTE_ERROR_CODES.turnLost,
              message: "The turn body is missing and was marked lost.",
            },
          },
        };
      }
      return { ok: false, result: unsupportedCampaign(targetRead.reason) };
    }
    if (targetRead.turn.campaignId !== campaignId) {
      return {
        ok: false,
        result: {
          status: 500,
          body: { error: ROUTE_ERROR_CODES.storedInvalid, message: "The stored turn document is not valid." },
        },
      };
    }
    return { ok: true, targetTurn: targetRead.turn };
  }

  private async commitHeadMoveProgressInQueue(
    campaignId: string,
    nextProgress: Progress,
    progressRecord: CapabilityDocumentRecord,
  ): Promise<RouteResult | null> {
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
    return null;
  }

  private async headMoveSuccessBody(input: {
    campaign: Campaign;
    nextProgress: Progress;
    targetNode: ProgressNode;
    targetTurn: TurnDocument;
    status: "moved" | "unchanged";
    extra?: Record<string, unknown>;
  }): Promise<Record<string, unknown>> {
    const { campaign, nextProgress, targetNode, targetTurn } = input;
    return {
      status: input.status,
      headTurnId: targetNode.turnId,
      headRequestId: targetNode.requestId,
      activeLineId: nextProgress.activeLineId,
      headTurn: turnView(targetTurn, await this.checkActionForTurn(nextProgress, targetTurn), {
        chapterSavePointSkipped: this.chapterSavePointSkipped(campaign, targetTurn),
      }),
      ...(input.extra ?? {}),
    };
  }

  async handleMoveHead(campaignId: unknown, body: unknown): Promise<RouteResult> {
    if (typeof campaignId !== "string" || !isValidCampaignId(campaignId)) {
      return invalidInput([issue("id", "id.invalid")]);
    }
    if (jsonByteLength(body) > TURN_BODY_MAX_BYTES) return bodyTooLarge();
    const validation = validateHeadMoveBody(body);
    if (!validation.ok) return invalidInput(validation.issues);
    return this.queue.run(campaignId, async () => {
      const prep = await this.prepareHeadMoveInQueue(
        campaignId,
        validation.expectedHeadRequestId,
        validation.mode,
      );
      if (!prep.ok) return prep.result;
      const { campaign, progress, progressRecord, headNode } = prep;
      let targetNode: ProgressNode | undefined;
      if (validation.mode === "version") {
        if (!headNode) return this.headConflictNullResult();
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
      const targetCheck = await this.loadTargetForHeadMoveInQueue(
        campaign,
        progress,
        progressRecord,
        headNode,
        targetNode,
      );
      if (!targetCheck.ok) return targetCheck.result;

      // Explicit version, branch, or save-point move: reuse a line whose tip is
      // the target or create {fork=tip=target}; never rewrite an existing tip.
      const plan = planExplicitHeadMoveLine({
        lines: progress.lines,
        activeLineId: progress.activeLineId,
        targetTurnId: targetNode.turnId,
        targetStoryPoint: targetNode.storyPoint,
        createLineId: () => this.lineUuid(),
      });
      if (!plan.ok) return linesFullResult();

      const headMoves = headNode === null || headNode.turnId !== targetNode.turnId;
      if (!headMoves && !plan.changed) {
        return {
          status: 200,
          body: await this.headMoveSuccessBody({
            campaign,
            nextProgress: progress,
            targetNode,
            targetTurn: targetCheck.targetTurn,
            status: "unchanged",
            extra: { lineId: plan.lineId, activeLineId: plan.activeLineId, lineCreated: false },
          }),
        };
      }
      const nextProgress: Progress = {
        ...progress,
        headTurnId: targetNode.turnId,
        lines: cloneProgressLines(plan.lines),
        activeLineId: plan.activeLineId,
      };
      const failure = await this.commitHeadMoveProgressInQueue(campaignId, nextProgress, progressRecord);
      if (failure) return failure;
      return {
        status: 200,
        body: await this.headMoveSuccessBody({
          campaign,
          nextProgress,
          targetNode,
          targetTurn: targetCheck.targetTurn,
          status: headMoves ? "moved" : "unchanged",
          extra: { lineId: plan.lineId, activeLineId: plan.activeLineId, lineCreated: plan.created },
        }),
      };
    });
  }

  async handleGetLines(campaignId: unknown): Promise<RouteResult> {
    if (typeof campaignId !== "string" || !isValidCampaignId(campaignId)) {
      return invalidInput([issue("id", "id.invalid")]);
    }
    return this.queue.run(campaignId, async () => {
      const loaded = await this.loadCampaignForRead(campaignId);
      if (!loaded.ok) return loaded.result;
      const progressRead = await this.store.readProgress(campaignId);
      if (!progressRead.ok) return unsupportedCampaign(progressRead.reason);
      return {
        status: 200,
        body: await lineSummariesFor(progressRead.progress, this.store, campaignId, PROGRESS_LIMITS.linesMax),
      };
    });
  }

  async handleCreateLine(campaignId: unknown, body: unknown): Promise<RouteResult> {
    if (typeof campaignId !== "string" || !isValidCampaignId(campaignId)) {
      return invalidInput([issue("id", "id.invalid")]);
    }
    if (jsonByteLength(body) > TURN_BODY_MAX_BYTES) return bodyTooLarge();
    const validation = validateCreateLineBody(body);
    if (!validation.ok) return invalidInput(validation.issues);
    return this.queue.run(campaignId, async () => {
      const prep = await this.prepareHeadMoveInQueue(campaignId, validation.expectedHeadRequestId, "branch");
      if (!prep.ok) return prep.result;
      const { campaign, progress, progressRecord, headNode } = prep;
      const targetNode = progress.nodes.find((entry) => entry.turnId === validation.fromTurnId);
      if (!targetNode) {
        return { status: 404, body: { error: ROUTE_ERROR_CODES.notFound, message: "Turn not found." } };
      }
      const targetCheck = await this.loadTargetForHeadMoveInQueue(
        campaign,
        progress,
        progressRecord,
        headNode,
        targetNode,
      );
      if (!targetCheck.ok) return targetCheck.result;
      const name = normalizeProgressLineName(validation.name, defaultLineNameFor(targetNode.storyPoint));
      if (name === null) {
        return invalidInput([issue("name", "name.invalid")]);
      }
      const plan = planNamedLineCreate({
        lines: progress.lines,
        name,
        fromTurnId: targetNode.turnId,
        createLineId: () => this.lineUuid(),
      });
      if (!plan.ok) return linesFullResult();
      const nextProgress: Progress = {
        ...progress,
        headTurnId: targetNode.turnId,
        lines: plan.lines,
        activeLineId: plan.activeLineId,
      };
      const failure = await this.commitHeadMoveProgressInQueue(campaignId, nextProgress, progressRecord);
      if (failure) return failure;
      const linesView: LinesView = await lineSummariesFor(
        nextProgress,
        this.store,
        campaignId,
        PROGRESS_LIMITS.linesMax,
      );
      return {
        status: 200,
        body: await this.headMoveSuccessBody({
          campaign,
          nextProgress,
          targetNode,
          targetTurn: targetCheck.targetTurn,
          status: "moved",
          extra: {
            lineId: plan.line.id,
            line: linesView.lines.find((entry) => entry.id === plan.line.id) ?? null,
            lines: linesView.lines,
            maxLines: linesView.maxLines,
          },
        }),
      };
    });
  }

  async handleSelectLine(campaignId: unknown, lineId: unknown, body: unknown): Promise<RouteResult> {
    if (typeof campaignId !== "string" || !isValidCampaignId(campaignId)) {
      return invalidInput([issue("id", "id.invalid")]);
    }
    if (typeof lineId !== "string" || !isValidLineId(lineId)) {
      return invalidInput([issue("lineId", "lineId.invalid")]);
    }
    if (jsonByteLength(body) > TURN_BODY_MAX_BYTES) return bodyTooLarge();
    const validation = validateSelectLineBody(body);
    if (!validation.ok) return invalidInput(validation.issues);
    return this.queue.run(campaignId, async () => {
      const prep = await this.prepareHeadMoveInQueue(campaignId, validation.expectedHeadRequestId, "branch");
      if (!prep.ok) return prep.result;
      const { campaign } = prep;
      let progress = prep.progress;
      let record = prep.progressRecord;
      if (!progress || !record) return this.headConflictNullResult();

      // Side-effect-free tip probe: never writes a standalone lost marker.
      // Any missing or lost-marked tip goes through one atomic recovery first
      // so lost markers and line-tip repairs land in a single Progress write.
      type ProbeResult =
        | {
            ok: true;
            needsRecovery: false;
            line: ProgressLine;
            targetNode: ProgressNode;
            targetTurn: TurnDocument;
          }
        | { ok: true; needsRecovery: true }
        | { ok: false; result: RouteResult };

      const probe = async (currentProgress: Progress): Promise<ProbeResult> => {
        const line = currentProgress.lines.find((entry) => entry.id === lineId);
        if (!line) {
          return {
            ok: false,
            result: { status: 404, body: { error: ROUTE_ERROR_CODES.notFound, message: "Line not found." } },
          };
        }
        const targetNode = currentProgress.nodes.find((entry) => entry.turnId === line.tipTurnId);
        if (!targetNode || targetNode.lost === true) return { ok: true, needsRecovery: true };
        const targetRead = await this.store.readTurn(targetNode.turnId);
        if (!targetRead.ok) {
          if (targetRead.reason === "not_found") return { ok: true, needsRecovery: true };
          return { ok: false, result: unsupportedCampaign(targetRead.reason) };
        }
        if (targetRead.turn.campaignId !== campaignId) {
          return {
            ok: false,
            result: {
              status: 500,
              body: {
                error: ROUTE_ERROR_CODES.storedInvalid,
                message: "The stored turn document is not valid.",
              },
            },
          };
        }
        return { ok: true, needsRecovery: false, line, targetNode, targetTurn: targetRead.turn };
      };

      // Selecting a line opens its stored tip. It never creates a line and
      // never rewrites any healthy tip, so it works at the line cap too.
      let probed = await probe(progress);
      if (!probed.ok) return probed.result;
      if (probed.needsRecovery) {
        const recovered = await recoverCampaignProgress(this.store, this.jobs, campaign, this.nowIso);
        if (!recovered.ok) return this.recoveryFailureResult(recovered);
        const freshRead = await this.store.readProgress(campaignId);
        if (!freshRead.ok) return unsupportedCampaign(freshRead.reason);
        if (!freshRead.progress || !freshRead.record) return this.progressStoredInvalidResult();
        progress = freshRead.progress;
        record = freshRead.record;
        probed = await probe(progress);
        if (!probed.ok) return probed.result;
        if (probed.needsRecovery) {
          return {
            status: 409,
            body: { error: ROUTE_ERROR_CODES.turnLost, message: "The line tip was lost." },
          };
        }
      }
      const { line, targetNode, targetTurn } = probed;
      const unchanged = progress.activeLineId === line.id && progress.headTurnId === line.tipTurnId;
      if (unchanged) {
        return {
          status: 200,
          body: await this.headMoveSuccessBody({
            campaign,
            nextProgress: progress,
            targetNode,
            targetTurn,
            status: "unchanged",
            extra: { lineId: line.id, activeLineId: line.id },
          }),
        };
      }
      const nextProgress: Progress = {
        ...progress,
        headTurnId: line.tipTurnId,
        activeLineId: line.id,
      };
      const failure = await this.commitHeadMoveProgressInQueue(campaignId, nextProgress, record);
      if (failure) return failure;
      const linesView: LinesView = await lineSummariesFor(
        nextProgress,
        this.store,
        campaignId,
        PROGRESS_LIMITS.linesMax,
      );
      return {
        status: 200,
        body: await this.headMoveSuccessBody({
          campaign,
          nextProgress,
          targetNode,
          targetTurn,
          status: "moved",
          extra: {
            lineId: line.id,
            line: linesView.lines.find((entry) => entry.id === line.id) ?? null,
            lines: linesView.lines,
            maxLines: linesView.maxLines,
          },
        }),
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

  private artHost(): ArtHost {
    return {
      store: this.store,
      queue: this.queue,
      files: this.files,
      loadCampaign: (campaignId) => this.loadCampaignForRead(campaignId),
      loadCampaignWrite: (campaignId) => this.loadCampaignForWrite(campaignId),
      now: this.nowIso,
      reservations: this.artReservations,
      resources: this.resources,
      sprites: this.sprites,
      media: this.media,
    };
  }

  async handleGetArtOwners(query?: Record<string, string | string[] | undefined>): Promise<RouteResult> {
    return getArtOwnerChoices(this.artHost(), query ?? {});
  }

  async handleGetCampaignArt(
    campaignId: unknown,
    query?: Record<string, string | string[] | undefined>,
  ): Promise<RouteResult> {
    return getArtForTurn(this.artHost(), campaignId, query ?? {});
  }

  async handleGetCampaignArtPool(
    campaignId: unknown,
    query?: Record<string, string | string[] | undefined>,
  ): Promise<RouteResult> {
    return getCampaignArtPool(this.artHost(), campaignId, query ?? {});
  }

  async handleReserveArtJob(campaignId: unknown, body: unknown): Promise<RouteResult> {
    return reserveArtJob(this.artHost(), campaignId, body);
  }

  async handleHeartbeatArtJob(campaignId: unknown, jobId: unknown, body: unknown): Promise<RouteResult> {
    return heartbeatArtJob(this.artHost(), campaignId, jobId, body);
  }

  async handleReleaseArtJob(campaignId: unknown, jobId: unknown, body: unknown): Promise<RouteResult> {
    return releaseArtJob(this.artHost(), campaignId, jobId, body);
  }

  async handleCommitArtJob(campaignId: unknown, jobId: unknown, body: unknown): Promise<RouteResult> {
    return commitArtJob(this.artHost(), campaignId, jobId, body);
  }

  async handleAssignCampaignArt(campaignId: unknown, body: unknown): Promise<RouteResult> {
    return assignCampaignArt(this.artHost(), campaignId, body);
  }

  async handleServeArtAsset(campaignId: unknown, assetId: unknown, request: Request): Promise<Response> {
    return serveArtAssetFile(this.artHost(), campaignId, assetId, request);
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

  async handleGetTurnBookmark(campaignId: unknown, turnId: unknown): Promise<RouteResult> {
    return getTurnBookmark(this.turnFeedbackHost(), campaignId, turnId);
  }

  async handlePatchTurnBookmark(campaignId: unknown, turnId: unknown, body: unknown): Promise<RouteResult> {
    return patchTurnBookmark(this.turnFeedbackHost(), campaignId, turnId, body);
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

  async handleExportCampaignZip(campaignId: unknown): Promise<Response> {
    if (typeof campaignId !== "string" || !isValidCampaignId(campaignId)) {
      const result = invalidInput([issue("id", "id.invalid")]);
      return Response.json(result.body, { status: result.status });
    }
    const exported = await this.backups.exportCampaignZip(campaignId);
    if (!exported.ok) {
      return Response.json(exported.result.body, { status: exported.result.status });
    }
    // slice() copies into an exact-size buffer so the Response body type is a
    // plain ArrayBuffer regardless of the source view.
    return new Response(exported.bytes.slice().buffer, {
      status: 200,
      headers: { "Content-Type": "application/zip" },
    });
  }

  async handleImportCampaignZip(bytes: Uint8Array): Promise<RouteResult> {
    return this.backups.importCampaignZip(bytes);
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
    this.artReservations.clear();
    this.setupJobs.dispose();
    this.jobs.dispose();
    this.speakerLabelsModule?.dispose();
    this.queue.dispose();
    this.recovered.clear();
    this.store.clearTurnClassificationCache();
  }
}

export function createTavolaService(deps: TavolaServiceDeps, options?: TavolaServiceOptions): TavolaService {
  return new TavolaService(deps, options);
}

export { CAMPAIGN_SCHEMA_VERSION };
