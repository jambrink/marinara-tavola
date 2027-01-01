import type { FeedbackRating, TurnBookmark, TurnFeedback } from "../core/annotations.ts";
import type { ProgressLine, ProgressOpeningFailure } from "../core/progress.ts";
import type { CheckBand, CheckEdge, CheckTier, PublicCheckView } from "../core/check.ts";
import type { CampaignTraits } from "../core/traits.ts";
import type {
  ArtAssignmentTarget,
  ArtFraming,
  ArtOwnersView,
  ArtPlaceView,
  ArtPortraitView,
  CampaignArtView,
  OwnerRef,
} from "../core/art.ts";
import type { TavolaImageRequest } from "../core/art-generation.ts";
import type { ArtAutoClaim, ArtAutoStopped, TavolaArtAuto } from "../core/art-auto.ts";
import { validateArtAutoDocument } from "../core/art-auto.ts";
import type { CorrectionEdit } from "../core/correction.ts";
import type { GuidedCharacter, GuidedProposal, GuidedSelection, PitchParts } from "../core/setup.ts";
import type { TavolaSettings } from "../core/settings.ts";
import type { WorldTime } from "../core/world.ts";
import type {
  ActActionKind,
  FactKind,
  PressureStatus,
  QuestKind,
  QuestStatus,
  TurnSuggestion,
} from "../core/limits.ts";
import {
  BACKUP_ZIP_BODY_MAX_BYTES,
  clientError,
  mapApiError,
  mapImportBackupError,
  normalizeBackupError,
  parseActStartPayload,
  parseOpeningStartPayload,
  type CampaignFieldsShape,
  type CampaignState,
  type MappedError,
  type OpeningStartPayload,
  type PublicSpeakerLabelStatus,
  type PublicSpeakerLabelView,
  type PublicSpeakerQuoteView,
  type SpeakerLabelsResponse,
} from "./pure.ts";
import { parseReaderPage, type ReaderPage } from "./reader/types.ts";

const API_BASE = "/api/tavola";
const CSRF_HEADER = "x-marinara-csrf";
const CSRF_VALUE = "1";

export class TavolaApiError extends Error {
  readonly mapped: MappedError;

  constructor(mapped: MappedError) {
    super(mapped.message);
    this.name = "TavolaApiError";
    this.mapped = mapped;
  }
}

interface RequestOptions {
  method: "GET" | "POST" | "PUT" | "PATCH";
  path: string;
  body?: unknown;
  rawBody?: string | Uint8Array;
  rawContentType?: string;
  signal?: AbortSignal;
}

async function requestRaw(options: RequestOptions): Promise<Response> {
  const headers: Record<string, string> = {
    Accept: "application/json",
    [CSRF_HEADER]: CSRF_VALUE,
  };
  const init: RequestInit = {
    method: options.method,
    credentials: "same-origin",
    cache: "no-store",
    headers,
  };
  if (options.signal) init.signal = options.signal;
  if (options.rawBody !== undefined) {
    headers["Content-Type"] = options.rawContentType ?? "application/json";
    // slice() copies binary bodies into an exact-size ArrayBuffer, which the
    // fetch BodyInit type accepts regardless of the source view.
    init.body = typeof options.rawBody === "string" ? options.rawBody : options.rawBody.slice().buffer;
  } else if (options.body !== undefined) {
    headers["Content-Type"] = "application/json";
    init.body = JSON.stringify(options.body);
  }

  try {
    return await fetch(`${API_BASE}${options.path}`, init);
  } catch (error) {
    if (options.signal?.aborted) throw error;
    throw new TavolaApiError(mapApiError(0, null, true));
  }
}

async function readJsonPayload(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

async function requestJson<T>(options: RequestOptions): Promise<T> {
  const response = await requestRaw(options);
  const payload = await readJsonPayload(response);
  if (!response.ok) throw new TavolaApiError(mapApiError(response.status, payload));
  return payload as T;
}

export interface CampaignSummary {
  id: string;
  title: string;
  state: CampaignState;
  latestRecap: string | null;
  updatedAt: string;
  lastActivityAt?: string;
  revision: number;
  openingFailure?: ProgressOpeningFailure | null;
}

export interface Campaign {
  schemaVersion: number;
  id: string;
  title: string;
  premise: string;
  tone: string;
  writingDirections: string;
  playerName: string;
  playerDescription: string;
  contentBoundaries: string;
  recordsConnectionId?: string | null;
  planConnectionId?: string | null;
  speakerConnectionId?: string | null;
  openingPlan?: string;
  storeRawModelOutput?: boolean;
  traits?: CampaignTraits | null;
  narratorConnectionId: string | null;
  rulesVersion: number;
  lifecycle: "ready" | "importing";
  savePoints: Array<{ id: string; name: string; turnId: string; createdAt: string }>;
  chapterSavePointSkips?: string[];
  playerOwner?: OwnerRef | null;
  npcLinks?: Record<string, OwnerRef>;
  imageConnectionId?: string | null;
  artDirection?: string;
  createdAt: string;
  updatedAt: string;
}

export type CampaignFields = CampaignFieldsShape;

export interface CampaignWriteResponse {
  campaign: Campaign;
  revision: number;
}

export interface SavePointAddInput {
  expectedRevision: number;
  name: string;
  turnId: string;
}

export interface SavePointRenameInput {
  expectedRevision: number;
  name: string;
}

export interface SavePointRemoveInput {
  expectedRevision: number;
}

export interface HistoryPathNode {
  turnId: string;
  parentId: string | null;
  requestId: string;
  kind: TurnView["kind"];
  storyPoint: number;
  recap: string;
  createdAt: string;
  lost: boolean;
  chapterEnd?: number | null;
  versionCount: number;
  versionTurnIds: string[];
}

export interface HistoryVersionGroup {
  parentId: string | null;
  turnIds: string[];
  versionCount: number;
}

export interface HistoryBranchTip {
  turnId: string;
  parentId: string | null;
  requestId: string;
  kind: TurnView["kind"];
  storyPoint: number;
  recap: string;
  createdAt: string;
  lost: boolean;
}

export interface HistorySavePoint {
  id: string;
  name: string;
  turnId: string;
  createdAt: string;
  lost: boolean;
  missing: boolean;
}

export interface HistoryBusy {
  jobId: string | null;
  kind: string | null;
  status: string | null;
  requestId: string | null;
  turnId: string | null;
  regenerateTargetId: string | null;
}

export interface HistoryInflight {
  requestId: string;
  turnId: string;
  kind: string;
  parentId: string | null;
  guardHeadTurnId: string | null;
  regenerateTargetId: string | null;
  startedAt: string;
}

export interface HistoryResponse {
  headTurnId: string | null;
  headRequestId: string | null;
  path: HistoryPathNode[];
  versionGroups: HistoryVersionGroup[];
  branches: HistoryBranchTip[];
  branchesTruncated?: number;
  savePoints: HistorySavePoint[];
  busy: HistoryBusy | null;
  inflight: HistoryInflight | null;
  staleInflight?: boolean;
  turnLost: { at: string; lostTurnIds: string[] } | null;
  lines?: ProgressLine[];
  activeLineId?: string | null;
}

export type HeadMoveRequest =
  | { expectedHeadRequestId: string | null; mode: "version" | "branch"; turnId: string }
  | { expectedHeadRequestId: string | null; mode: "save_point"; savePointId: string };

export interface HeadMoveResponse {
  status: "moved" | "unchanged";
  headTurnId: string;
  headRequestId: string;
  headTurn: TurnView;
  lineId?: string;
  activeLineId?: string | null;
}

export interface LineTurnSummaryView {
  turnId: string;
  storyPoint: number;
  kind: string;
  recap: string;
  location: string | null;
  time: WorldTime | null;
  story: number | null;
  storyChapter: number | null;
}

export interface LineSummaryView {
  id: string;
  name: string;
  forkTurnId: string;
  tipTurnId: string;
  fork: LineTurnSummaryView | null;
  tip: LineTurnSummaryView | null;
}

export interface LinesResponse {
  lines: LineSummaryView[];
  activeLineId: string | null;
  maxLines: number;
}

export interface LineActionResponse extends HeadMoveResponse {
  lineId: string;
  line?: LineSummaryView | null;
  lines?: LineSummaryView[];
  activeLineId: string;
  maxLines?: number;
  lineCreated?: boolean;
}

export interface ProgressSummary {
  headTurnId: string | null;
  headRequestId: string | null;
  nodeCount: number;
  inflightJobId: string | null;
  turnLost: { at: string; lostTurnIds: string[] } | null;
  lines?: ProgressLine[];
  activeLineId?: string | null;
  openingFailure?: ProgressOpeningFailure | null;
}

export interface PublicNpcView {
  id: string;
  name: string;
  knownToPlayer: boolean;
  role?: string;
  summary?: string;
  appearance?: string;
  speech?: string;
  status: string;
}

export interface PublicQuestView {
  id: string;
  title: string;
  kind: QuestKind;
  status: QuestStatus;
  objective: string;
  stakes?: string;
  giverId?: string;
  involvedIds: string[];
  due: WorldTime | null;
  dueShownStoryPoint: number | null;
}

export interface PublicFactView {
  id: string;
  text: string;
  kind?: FactKind;
  aboutId?: string;
  status: "active" | "closed";
  due: WorldTime | null;
  dueShownStoryPoint: number | null;
}

export interface PublicSceneView {
  location: string;
  presentIds: string[];
  time: WorldTime;
}

export interface PublicStoryView {
  number: number;
  chapter: number;
  chapters: number;
  ended: boolean;
}

export interface PublicWorldSnapshot {
  schemaVersion: number;
  rulesVersion: number;
  storyPoint: number;
  npcs: PublicNpcView[];
  quests: PublicQuestView[];
  facts: PublicFactView[];
  scene: PublicSceneView;
  story?: PublicStoryView;
  pendingCheck: PublicCheckView | null;
  planOutputExhausted: boolean;
}

export interface PublicNoticeView {
  code: string;
  message: string;
}

export interface TurnRollView {
  checkId: string;
  dice: number[];
  total: number;
  band: CheckBand;
}

export interface TurnBackOffView {
  checkId: string;
}

export interface TurnActionView {
  kind: ActActionKind;
  text: string;
}

export interface TurnCorrectionValueView {
  field: string;
  label: string;
  text: string;
}

export interface TurnCorrectionEditView {
  kind: string;
  id?: string;
  fields: string[];
  recordLabel: string;
  values: TurnCorrectionValueView[];
}

export interface TurnCorrectionView {
  edits: TurnCorrectionEditView[];
  summary?: string;
}

export interface TurnRawOutputView {
  attempt: "first" | "repair" | string;
  text: string;
  truncated: boolean;
}

export interface TurnModelView {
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
  promptTokenBudget: number | null;
  promptCuts: string[];
  rawOutputs: TurnRawOutputView[];
}

export interface TurnView {
  id: string;
  campaignId: string;
  parentId: string | null;
  kind: "opening" | "act" | "correction" | "roll" | "back_off";
  requestId: string;
  requestHash: string;
  storyPoint: number;
  rulesVersion: number;
  createdAt: string;
  action: TurnActionView | null;
  checkAction?: string | null;
  correction: TurnCorrectionView | null;
  check: PublicCheckView | null;
  roll: TurnRollView | null;
  backOff: TurnBackOffView | null;
  prose: string;
  recap: string;
  suggestions: TurnSuggestion[];
  notices: PublicNoticeView[];
  chapterEnd?: number | null;
  chapterCard?: {
    chapter: number;
    story: number;
    storyChapter: number;
    storyEnd: boolean;
    title: string;
    recaps: string[];
    choice: string | null;
  } | null;
  stateAfter: PublicWorldSnapshot;
  model: TurnModelView | null;
}

export interface TurnPlansNpc {
  id: string;
  want?: string;
  nextAction?: string;
  knows?: string[];
}

export interface TurnPlansPressure {
  id: string;
  name: string;
  goal: string;
  sign: string;
  consequence: string;
  moves: string[];
  status: PressureStatus | string;
  clock: { segments: number; filled: number };
  cadence: number;
  lastMoveStoryPoint: number;
  nudgedStoryPoint: number | null;
  triggerShown?: boolean;
}

export interface TurnPlansMove {
  id: string;
  pressureId: string;
  text: string;
  delivery: 1 | 2;
  outcome: string;
  ack?: string;
}

export interface TurnPlansPendingCheck {
  id: string;
  tier: CheckTier | null;
  count: number;
  sides: number;
  thresholds: { successAt: number };
  backOff: "allowed" | "none";
  onBackOff: string | null;
  pressureId: string | null;
}

export interface TurnPlansQuest {
  id: string;
  pressureId: string | null;
  threadId?: string | null;
}

export interface TurnPlansCastEntry {
  name: string;
  reason: string;
  npcId?: string;
}

export interface TurnPlansThread {
  id: string;
  title: string;
  objective: string;
  lead: string;
  contact?: string;
  secret: string;
  turn?: string;
  conclusion?: string;
  cast?: TurnPlansCastEntry[];
  stage?: "open" | "turned" | "finale" | string;
  stageAct?: number;
  lastPushAct?: number;
  conclusionDeliveredAct?: number;
  lastProgressStoryPoint: number;
  lastProgressAct: number;
  pushes: 0 | 1 | 2;
  inPlay: boolean;
}

export interface TurnPlansPlan {
  hook: string;
  opening: string;
  threads: TurnPlansThread[];
  idleActs: number;
  actCount: number;
  lastReplanAttemptStoryPoint: number | null;
  planOutputExhaustedAct?: number | null;
  chapter?: number;
  chapterStartAct?: number;
  story?: number;
  storyStartChapter?: number;
  storyChapters?: number;
  mainVacant?: boolean;
  pendingChapterEnd?: string | null;
  closeHow?: string | null;
  closingDirectionAct?: number;
  finaleIdleActs?: 0 | 1 | 2 | 3 | 4;
  mainConclusionDue?: boolean;
}

export interface TurnPlansFact {
  id: string;
  text: string;
  kind: FactKind;
  aboutId?: string;
  status: "active" | "closed";
  due: WorldTime | null;
  dueShownStoryPoint: number | null;
}

export interface TurnPlansCarriedEvent {
  kind: string;
  pressureId: string;
  ref: string;
  storyPoint: number;
  consequence?: string;
  text?: string;
}

export interface TurnPlansCauseEntry {
  storyPoint: number;
  pressureId: string;
  ref: string;
  cause: string;
  filled: number;
  segments: number;
}

export interface PitchHistoryEntryView {
  at: string;
  notes: string;
  pitch: string;
  model: TurnModelView;
}

export interface TurnPlansView {
  headTurnId: string | null;
  headRequestId: string | null;
  npcs: TurnPlansNpc[];
  pressures: TurnPlansPressure[];
  quests?: TurnPlansQuest[];
  facts?: TurnPlansFact[];
  plan?: TurnPlansPlan;
  pendingMove?: {
    id: string;
    pressureId: string;
    text: string;
    selectedStoryPoint: number;
    deliveries: 0 | 1;
  } | null;
  move?: TurnPlansMove | null;
  causeLog?: TurnPlansCauseEntry[];
  carriedEvents?: TurnPlansCarriedEvent[];
  pendingCheck?: TurnPlansPendingCheck | null;
  pitchHistory?: PitchHistoryEntryView[];
}

export interface TurnGmTiming {
  requestedAt: string;
  startedAt: string | null;
  proseReadyAt: string | null;
}

export interface TurnGmCheckDecision {
  status: "check" | "none" | "failed" | "copied" | string;
  model: TurnModelView | null;
  failureCode: string | null;
}

export interface TurnGmRecords {
  status: "applied" | "failed" | string;
  model: TurnModelView | null;
  failureCode: string | null;
}

export interface TurnGmNotice {
  code: string;
  path: string;
  message: string;
}

export interface TurnGmPlanCall {
  status: "created" | "copied" | "replanned" | "failed" | string;
  trigger: "opening" | "no_thread" | "cold" | string;
  model: TurnModelView | null;
  failureCode: string | null;
}

export interface TurnGmView {
  model: TurnModelView | null;
  move: TurnPlansMove | null;
  timing: TurnGmTiming;
  checkDecision: TurnGmCheckDecision | null;
  records: TurnGmRecords | null;
  planCall: TurnGmPlanCall | null;
  push?: { threadId: string } | null;
  direction?: {
    kind: string;
    threadId?: string;
    pressureId?: string;
    beat?: string;
    recordKind?: string;
    recordId?: string;
  } | null;
  chapterEnd?: number | null;
  plan?: TurnPlansPlan;
  notices: TurnGmNotice[];
}

export interface TurnResponse {
  turn: TurnView;
  gm?: TurnGmView | null;
}

export interface ConnectionModelResponse {
  model: string | null;
  available: boolean;
}

export interface ActActionPayload {
  kind: ActActionKind;
  text: string;
}

export interface CorrectionStartInput {
  requestId: string;
  expectedHeadRequestId: string;
  edits: CorrectionEdit[];
}

export interface CorrectionCommitted {
  status: "committed";
  turnId: string;
}

export interface CampaignDetailResponse {
  campaign: Campaign | null;
  revision: number;
  state: CampaignState;
  progress: ProgressSummary | null;
  headTurn: TurnView | null;
}

export interface CampaignListResponse {
  campaigns: CampaignSummary[];
}

export interface OpeningJobError {
  code: string;
  message: string;
}

export interface TurnJobRollView {
  checkId: string;
  tier: CheckTier | null;
  baseTier: CheckTier;
  edge: CheckEdge | null;
  flow: "instant" | "paused";
  dice: number[];
  total: number;
  band: CheckBand;
  stake: string;
}

export interface OpeningJobView {
  jobId: string;
  campaignId: string;
  requestId: string | null;
  kind: string;
  status: string;
  phase?: string;
  startedAt: string;
  elapsedMs: number;
  turnId?: string;
  roll?: TurnJobRollView;
  error?: OpeningJobError;
}

export interface CampaignCreateInput extends CampaignFieldsShape {
  narratorConnectionId: string | null;
  recordsConnectionId?: string | null;
  planConnectionId?: string | null;
  speakerConnectionId?: string | null;
  openingPlan?: string;
  storeRawModelOutput?: boolean;
  playerOwner?: OwnerRef | null;
  imageConnectionId?: string | null;
  artDirection?: string;
}

export interface CampaignPatchInput extends Partial<CampaignFieldsShape> {
  expectedRevision: number;
  narratorConnectionId?: string | null;
  recordsConnectionId?: string | null;
  planConnectionId?: string | null;
  speakerConnectionId?: string | null;
  openingPlan?: string;
  storeRawModelOutput?: boolean;
  traits?: CampaignTraits | null;
  playerOwner?: OwnerRef | null;
  npcLinks?: Record<string, OwnerRef | null>;
  imageConnectionId?: string | null;
  artDirection?: string;
}

export function listCampaigns(signal?: AbortSignal): Promise<CampaignListResponse> {
  return requestJson({ method: "GET", path: "/campaigns", signal });
}

export function createCampaign(input: CampaignCreateInput): Promise<CampaignWriteResponse> {
  return requestJson({ method: "POST", path: "/campaigns", body: input });
}

export function getCampaign(id: string, signal?: AbortSignal): Promise<CampaignDetailResponse> {
  return requestJson({ method: "GET", path: `/campaigns/${encodeURIComponent(id)}`, signal });
}

export function patchCampaign(id: string, patch: CampaignPatchInput): Promise<CampaignWriteResponse> {
  return requestJson({
    method: "PATCH",
    path: `/campaigns/${encodeURIComponent(id)}`,
    body: patch,
  });
}

export async function removeCampaign(campaignId: string): Promise<void> {
  const payload = await requestJson<unknown>({
    method: "POST",
    path: `/campaigns/${encodeURIComponent(campaignId)}/remove`,
  });
  if (
    typeof payload !== "object" ||
    payload === null ||
    (payload as { removed?: unknown }).removed !== true
  ) {
    throw new TavolaApiError(clientError("The remove response was not valid."));
  }
}

export async function exportCampaignBackup(campaignId: string, signal?: AbortSignal): Promise<string> {
  try {
    const response = await requestRaw({
      method: "GET",
      path: `/campaigns/${encodeURIComponent(campaignId)}/backup`,
      signal,
    });
    if (!response.ok) {
      const payload = await readJsonPayload(response);
      throw new TavolaApiError(mapApiError(response.status, payload));
    }
    return await response.text();
  } catch (error: unknown) {
    if (error instanceof TavolaApiError) {
      throw new TavolaApiError(normalizeBackupError(error.mapped));
    }
    throw error;
  }
}

// Story + art backup: the same route with format=zip answers application/zip
// bytes (save-16 campaign.json plus the manifest-declared art files).
export async function exportCampaignBackupZip(campaignId: string, signal?: AbortSignal): Promise<Uint8Array> {
  try {
    const response = await requestRaw({
      method: "GET",
      path: `/campaigns/${encodeURIComponent(campaignId)}/backup?format=zip`,
      signal,
    });
    if (!response.ok) {
      const payload = await readJsonPayload(response);
      throw new TavolaApiError(mapApiError(response.status, payload));
    }
    return new Uint8Array(await response.arrayBuffer());
  } catch (error: unknown) {
    if (error instanceof TavolaApiError) {
      throw new TavolaApiError(normalizeBackupError(error.mapped, BACKUP_ZIP_BODY_MAX_BYTES));
    }
    throw error;
  }
}

export async function importCampaignBackup(
  text: string,
  signal?: AbortSignal,
): Promise<CampaignWriteResponse> {
  try {
    const payload = await requestJson<unknown>({
      method: "POST",
      path: "/campaigns/import",
      rawBody: text,
      signal,
    });
    const record =
      typeof payload === "object" && payload !== null ? (payload as Record<string, unknown>) : null;
    const campaign = record?.campaign;
    if (
      !record ||
      typeof campaign !== "object" ||
      campaign === null ||
      typeof (campaign as { id?: unknown }).id !== "string" ||
      typeof record.revision !== "number"
    ) {
      throw new TavolaApiError(clientError("The import response was not valid."));
    }
    return payload as CampaignWriteResponse;
  } catch (error: unknown) {
    if (error instanceof TavolaApiError) {
      throw new TavolaApiError(mapImportBackupError(error.mapped));
    }
    throw error;
  }
}

// Story + art import: posts the ZIP bytes with an unparsed content type so the
// Engine streams them to the route handler untouched.
export async function importCampaignBackupZip(
  bytes: Uint8Array,
  signal?: AbortSignal,
): Promise<CampaignWriteResponse> {
  try {
    const payload = await requestJson<unknown>({
      method: "POST",
      path: "/campaigns/import?format=zip",
      rawBody: bytes,
      rawContentType: "application/zip",
      signal,
    });
    const record =
      typeof payload === "object" && payload !== null ? (payload as Record<string, unknown>) : null;
    const campaign = record?.campaign;
    if (
      !record ||
      typeof campaign !== "object" ||
      campaign === null ||
      typeof (campaign as { id?: unknown }).id !== "string" ||
      typeof record.revision !== "number"
    ) {
      throw new TavolaApiError(clientError("The import response was not valid."));
    }
    return payload as CampaignWriteResponse;
  } catch (error: unknown) {
    if (error instanceof TavolaApiError) {
      throw new TavolaApiError(mapImportBackupError(error.mapped, BACKUP_ZIP_BODY_MAX_BYTES));
    }
    throw error;
  }
}

export function addSavePoint(campaignId: string, input: SavePointAddInput): Promise<CampaignWriteResponse> {
  return requestJson({
    method: "POST",
    path: `/campaigns/${encodeURIComponent(campaignId)}/save-points`,
    body: input,
  });
}

export function renameSavePoint(
  campaignId: string,
  savePointId: string,
  input: SavePointRenameInput,
): Promise<CampaignWriteResponse> {
  return requestJson({
    method: "PATCH",
    path: `/campaigns/${encodeURIComponent(campaignId)}/save-points/${encodeURIComponent(savePointId)}`,
    body: input,
  });
}

export function removeSavePoint(
  campaignId: string,
  savePointId: string,
  input: SavePointRemoveInput,
): Promise<CampaignWriteResponse> {
  return requestJson({
    method: "POST",
    path: `/campaigns/${encodeURIComponent(campaignId)}/save-points/${encodeURIComponent(savePointId)}/remove`,
    body: input,
  });
}

export async function getHistory(campaignId: string, signal?: AbortSignal): Promise<HistoryResponse> {
  const payload = await requestJson<unknown>({
    method: "GET",
    path: `/campaigns/${encodeURIComponent(campaignId)}/history`,
    signal,
  });
  if (
    typeof payload !== "object" ||
    payload === null ||
    !Array.isArray((payload as HistoryResponse).path) ||
    !Array.isArray((payload as HistoryResponse).versionGroups) ||
    !Array.isArray((payload as HistoryResponse).branches) ||
    !Array.isArray((payload as HistoryResponse).savePoints)
  ) {
    throw new TavolaApiError(clientError("The history response was not valid."));
  }
  return payload as HistoryResponse;
}

export interface ReaderPageParams {
  tipTurnId?: string;
  before?: string;
  limit?: number;
}

// The paged public reader. Reading never moves the head; tipTurnId pins the
// walk and before pages backwards through earlier Turns.
export async function getReader(
  campaignId: string,
  params: ReaderPageParams = {},
  signal?: AbortSignal,
): Promise<ReaderPage> {
  const search = new URLSearchParams();
  if (params.tipTurnId !== undefined) search.set("tipTurnId", params.tipTurnId);
  if (params.before !== undefined) search.set("before", params.before);
  if (params.limit !== undefined) search.set("limit", String(params.limit));
  const query = search.toString();
  const payload = await requestJson<unknown>({
    method: "GET",
    path: `/campaigns/${encodeURIComponent(campaignId)}/reader${query.length > 0 ? `?${query}` : ""}`,
    signal,
  });
  const page = parseReaderPage(payload);
  if (page === null) {
    throw new TavolaApiError(clientError("The reader response was not valid."));
  }
  return page;
}

function isArtRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isSameOriginImagePath(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 1 &&
    value.length <= 2048 &&
    value.startsWith("/") &&
    !value.startsWith("//")
  );
}

export function parseCampaignArtView(payload: unknown): CampaignArtView | null {
  if (!isArtRecord(payload)) return null;
  if (payload.turnId !== null && typeof payload.turnId !== "string") return null;
  if (typeof payload.placeKey !== "string" || !isArtRecord(payload.portraits)) return null;
  let place: ArtPlaceView | null = null;
  if (payload.place !== null) {
    if (!isArtRecord(payload.place)) return null;
    const raw = payload.place;
    if (
      typeof raw.assetId !== "string" ||
      !isSameOriginImagePath(raw.url) ||
      typeof raw.width !== "number" ||
      !Number.isInteger(raw.width) ||
      raw.width < 1 ||
      typeof raw.height !== "number" ||
      !Number.isInteger(raw.height) ||
      raw.height < 1
    ) {
      return null;
    }
    place = { assetId: raw.assetId, url: raw.url, width: raw.width, height: raw.height };
  }
  const portraits: Record<string, ArtPortraitView> = {};
  for (const key of Object.keys(payload.portraits)) {
    const raw = (payload.portraits as Record<string, unknown>)[key];
    if (!isArtRecord(raw) || !Array.isArray(raw.urls)) continue;
    const urls: string[] = [];
    for (const url of raw.urls) {
      if (isSameOriginImagePath(url) && !urls.includes(url)) urls.push(url);
    }
    if (urls.length === 0) continue;
    const source =
      raw.source === "assignment" || raw.source === "sprite" || raw.source === "avatar"
        ? raw.source
        : "avatar";
    const faceFraming =
      raw.faceFraming === "portrait" || raw.faceFraming === "three-quarter" ? raw.faceFraming : null;
    const figureUrls: string[] = [];
    if (Array.isArray(raw.figureUrls)) {
      for (const url of raw.figureUrls) {
        if (isSameOriginImagePath(url) && !figureUrls.includes(url)) figureUrls.push(url);
      }
    }
    portraits[key] = { urls, source, faceFraming, figureUrls };
  }
  return { turnId: payload.turnId, placeKey: payload.placeKey, place, portraits };
}

// Reads resolved art for one viewed Turn. Art eligibility and spoiler gating
// are enforced server-side; this read makes no model calls and moves no head.
export async function getCampaignArt(
  campaignId: string,
  turnId?: string | null,
  signal?: AbortSignal,
): Promise<CampaignArtView> {
  const query = turnId ? `?turnId=${encodeURIComponent(turnId)}` : "";
  const payload = await requestJson<unknown>({
    method: "GET",
    path: `/campaigns/${encodeURIComponent(campaignId)}/art${query}`,
    signal,
  });
  const parsed = parseCampaignArtView(payload);
  if (parsed === null) {
    throw new TavolaApiError(clientError("The campaign art response was not valid."));
  }
  return parsed;
}

export interface ArtJobStart {
  jobId: string;
  assetId: string;
  expectedRevision: number;
  request: TavolaImageRequest;
  expectedPrompt: string;
  heartbeatAfterMs: number;
  expiresAt: string;
}

export interface ArtCommitResult {
  asset: {
    id: string;
    kind: "portrait" | "place" | "figure";
    framing?: ArtFraming | null;
    mime: "image/png" | "image/jpeg" | "image/webp";
    width: number;
    height: number;
    url: string;
  };
  revision: number;
  replay?: boolean;
}

export interface ArtPoolAsset {
  id: string;
  kind: "place";
  placeKey: string;
  mime: "image/png" | "image/jpeg" | "image/webp";
  width: number;
  height: number;
  url: string;
  current: boolean;
}

export async function reserveArtJob(
  campaignId: string,
  target: ArtAssignmentTarget,
  atTurnId: string,
  options?: { framing?: ArtFraming | null; referenceAssetId?: string | null; signal?: AbortSignal },
): Promise<ArtJobStart> {
  const body: Record<string, unknown> = { target, atTurnId };
  if (options?.framing) body.framing = options.framing;
  if (options?.referenceAssetId) body.referenceAssetId = options.referenceAssetId;
  const payload = await requestJson<unknown>({
    method: "POST",
    path: `/campaigns/${encodeURIComponent(campaignId)}/art/jobs`,
    body,
    signal: options?.signal,
  });
  if (!isArtRecord(payload) || !isArtRecord(payload.request)) {
    throw new TavolaApiError(clientError("The painting reservation response was not valid."));
  }
  if (
    typeof payload.jobId !== "string" ||
    typeof payload.assetId !== "string" ||
    typeof payload.expectedRevision !== "number" ||
    !Number.isInteger(payload.expectedRevision) ||
    typeof payload.expectedPrompt !== "string" ||
    typeof payload.heartbeatAfterMs !== "number" ||
    typeof payload.expiresAt !== "string"
  ) {
    throw new TavolaApiError(clientError("The painting reservation response was not valid."));
  }
  return payload as unknown as ArtJobStart;
}

export async function heartbeatArtJob(campaignId: string, jobId: string): Promise<void> {
  await requestJson<unknown>({
    method: "POST",
    path: `/campaigns/${encodeURIComponent(campaignId)}/art/jobs/${encodeURIComponent(jobId)}/heartbeat`,
    body: {},
  });
}

// Releases a byte-less automatic reservation so the one-reservation server
// frees up immediately. Only automatic-mode rows with no paid work are
// released server-side; a refusal is an honest conflict.
export async function releaseArtJob(campaignId: string, jobId: string): Promise<void> {
  await requestJson<unknown>({
    method: "POST",
    path: `/campaigns/${encodeURIComponent(campaignId)}/art/jobs/${encodeURIComponent(jobId)}/release`,
    body: {},
  });
}

export async function commitArtJob(
  campaignId: string,
  jobId: string,
  image: string,
  expectedRevision: number,
): Promise<ArtCommitResult> {
  const payload = await requestJson<unknown>({
    method: "POST",
    path: `/campaigns/${encodeURIComponent(campaignId)}/art/jobs/${encodeURIComponent(jobId)}/commit`,
    body: { image, expectedRevision },
  });
  if (
    !isArtRecord(payload) ||
    !isArtRecord(payload.asset) ||
    typeof payload.asset.id !== "string" ||
    typeof payload.asset.url !== "string" ||
    typeof payload.revision !== "number"
  ) {
    throw new TavolaApiError(clientError("The painting commit response was not valid."));
  }
  return payload as unknown as ArtCommitResult;
}

export async function assignCampaignArt(
  campaignId: string,
  input: { assetId: string; target: ArtAssignmentTarget; atTurnId: string; expectedRevision: number },
): Promise<ArtCommitResult> {
  const payload = await requestJson<unknown>({
    method: "POST",
    path: `/campaigns/${encodeURIComponent(campaignId)}/art/assignments`,
    body: input,
  });
  if (!isArtRecord(payload) || !isArtRecord(payload.asset) || typeof payload.revision !== "number") {
    throw new TavolaApiError(clientError("The art assignment response was not valid."));
  }
  return payload as unknown as ArtCommitResult;
}

export async function getCampaignArtPool(
  campaignId: string,
  turnId: string,
  signal?: AbortSignal,
): Promise<ArtPoolAsset[]> {
  const payload = await requestJson<unknown>({
    method: "GET",
    path: `/campaigns/${encodeURIComponent(campaignId)}/art/pool?kind=place&turnId=${encodeURIComponent(turnId)}`,
    signal,
  });
  if (!isArtRecord(payload) || !Array.isArray(payload.assets)) {
    throw new TavolaApiError(clientError("The art pool response was not valid."));
  }
  return payload.assets.filter((entry): entry is ArtPoolAsset => {
    return (
      isArtRecord(entry) &&
      entry.kind === "place" &&
      typeof entry.placeKey === "string" &&
      typeof entry.id === "string" &&
      typeof entry.url === "string" &&
      isSameOriginImagePath(entry.url) &&
      typeof entry.width === "number" &&
      typeof entry.height === "number" &&
      typeof entry.current === "boolean"
    );
  }) as ArtPoolAsset[];
}

// --- Automatic painting (item 2, checkpoint C1) ---------------------------
// The per-campaign art-auto document, read and written through dedicated
// routes so painting state never touches the Campaign revision. Claims are
// server-owned: the client never sends them and the PUT preserves them.
// Parsing reuses the core validateArtAutoDocument so the client enforces
// exactly the same bounded schema as the server: unknown keys, claim count
// and size bounds, Turn/NPC id patterns, canonical place keys, known stop
// reasons, and valid timestamps all fail closed. Nothing is defaulted.

export interface ArtAutoView {
  artAuto: TavolaArtAuto;
  revision: number;
}

export interface ArtAutoPutInput {
  expectedRevision: number;
  paintAutomatically: boolean;
  stopped: ArtAutoStopped | null;
}

// Validates one claim with the same core rules the document validator
// applies, by wrapping it in a minimal synthetic document. Returns the
// canonicalized claim on success, null on any validation failure.
function parseArtAutoClaimStrict(raw: unknown): ArtAutoClaim | null {
  const wrapped = validateArtAutoDocument({
    paintAutomatically: true,
    claims: [raw],
    stopped: null,
  });
  if (!wrapped.ok || wrapped.value.claims.length !== 1) return null;
  return wrapped.value.claims[0] ?? null;
}

export function parseArtAutoView(payload: unknown): ArtAutoView | null {
  if (!isArtRecord(payload)) return null;
  // Revision must be a positive integer; the document validator does not
  // cover it because it lives outside the art-auto document itself.
  if (typeof payload.revision !== "number" || !Number.isInteger(payload.revision) || payload.revision < 1) {
    return null;
  }
  const validated = validateArtAutoDocument(payload.artAuto);
  if (!validated.ok) return null;
  return { artAuto: validated.value, revision: payload.revision };
}

// GET /campaigns/:id/art-auto. Reads the per-campaign automatic-painting
// document; makes no model calls and starts no automatic work.
export async function getArtAuto(campaignId: string, signal?: AbortSignal): Promise<ArtAutoView> {
  const payload = await requestJson<unknown>({
    method: "GET",
    path: `/campaigns/${encodeURIComponent(campaignId)}/art-auto`,
    signal,
  });
  const parsed = parseArtAutoView(payload);
  if (parsed === null) {
    throw new TavolaApiError(clientError("The automatic painting response was not valid."));
  }
  return parsed;
}

// PUT /campaigns/:id/art-auto. Replaces the editable fields (the enabled
// switch and the stopped record) under expectedRevision CAS. Claims are
// preserved server-side and never sent by the client. Resume sends
// stopped: null.
export async function putArtAuto(campaignId: string, input: ArtAutoPutInput): Promise<ArtAutoView> {
  const payload = await requestJson<unknown>({
    method: "PUT",
    path: `/campaigns/${encodeURIComponent(campaignId)}/art-auto`,
    body: input,
  });
  const parsed = parseArtAutoView(payload);
  if (parsed === null) {
    throw new TavolaApiError(clientError("The automatic painting response was not valid."));
  }
  return parsed;
}

// The automatic reserve union. A 201 carries the existing ArtJobStart fields
// plus mode:"automatic" and the durable claim. A 200 already_claimed carries
// only the matching claim: no reservation and no paid call was made.
export type AutomaticArtReserveResult =
  | { outcome: "reserved"; job: ArtJobStart; claim: ArtAutoClaim }
  | { outcome: "already_claimed"; claim: ArtAutoClaim };

function parseAutomaticClaimField(raw: unknown): ArtAutoClaim | null {
  return parseArtAutoClaimStrict(raw);
}

// POST /campaigns/:id/art/jobs with mode:"automatic". The automatic reserve
// records a durable claim under the campaign queue before returning the Engine
// request. Already-claimed targets answer 200 with the claim and no job.
// Manual callers keep using reserveArtJob unchanged.
export async function reserveAutomaticArtJob(
  campaignId: string,
  target: ArtAssignmentTarget,
  atTurnId: string,
  options?: { framing?: ArtFraming | null; referenceAssetId?: string | null; signal?: AbortSignal },
): Promise<AutomaticArtReserveResult> {
  const body: Record<string, unknown> = { target, atTurnId, mode: "automatic" };
  if (options?.framing) body.framing = options.framing;
  if (options?.referenceAssetId) body.referenceAssetId = options.referenceAssetId;
  const payload = await requestJson<unknown>({
    method: "POST",
    path: `/campaigns/${encodeURIComponent(campaignId)}/art/jobs`,
    body,
    signal: options?.signal,
  });
  if (!isArtRecord(payload)) {
    throw new TavolaApiError(clientError("The painting reservation response was not valid."));
  }
  // 200 already_claimed: the target was claimed before, no job exists.
  if (payload.outcome === "already_claimed") {
    const claim = parseAutomaticClaimField(payload.claim);
    if (claim === null) {
      throw new TavolaApiError(clientError("The painting reservation response was not valid."));
    }
    return { outcome: "already_claimed", claim };
  }
  // 201 reserved: the existing ArtJobStart shape plus mode and claim.
  if (!isArtRecord(payload.request)) {
    throw new TavolaApiError(clientError("The painting reservation response was not valid."));
  }
  if (
    typeof payload.jobId !== "string" ||
    typeof payload.assetId !== "string" ||
    typeof payload.expectedRevision !== "number" ||
    !Number.isInteger(payload.expectedRevision) ||
    typeof payload.expectedPrompt !== "string" ||
    typeof payload.heartbeatAfterMs !== "number" ||
    typeof payload.expiresAt !== "string" ||
    payload.mode !== "automatic"
  ) {
    throw new TavolaApiError(clientError("The painting reservation response was not valid."));
  }
  const claim = parseAutomaticClaimField(payload.claim);
  if (claim === null) {
    throw new TavolaApiError(clientError("The painting reservation response was not valid."));
  }
  return {
    outcome: "reserved",
    job: payload as unknown as ArtJobStart,
    claim,
  };
}

export function parseArtOwnersView(payload: unknown): ArtOwnersView | null {
  if (!isArtRecord(payload) || !isArtRecord(payload.characters) || !Array.isArray(payload.personas)) {
    return null;
  }
  const chars = payload.characters;
  if (
    !Array.isArray(chars.items) ||
    typeof chars.offset !== "number" ||
    typeof chars.limit !== "number" ||
    typeof chars.hasMore !== "boolean"
  ) {
    return null;
  }
  const parseChoice = (raw: unknown) => {
    if (!isArtRecord(raw) || typeof raw.id !== "string" || typeof raw.name !== "string") return null;
    if (!raw.id) return null;
    return { id: raw.id, name: raw.name };
  };
  const items: { id: string; name: string }[] = [];
  for (const raw of chars.items) {
    const choice = parseChoice(raw);
    if (!choice) return null;
    items.push(choice);
  }
  const personas: { id: string; name: string }[] = [];
  for (const raw of payload.personas) {
    const choice = parseChoice(raw);
    if (!choice) return null;
    personas.push(choice);
  }
  return {
    characters: {
      items,
      offset: chars.offset,
      limit: chars.limit,
      hasMore: chars.hasMore,
    },
    personas,
  };
}

export async function getArtOwners(
  params: { limit?: number; offset?: number; search?: string } = {},
  signal?: AbortSignal,
): Promise<ArtOwnersView> {
  const search = new URLSearchParams();
  if (params.limit !== undefined) search.set("limit", String(params.limit));
  if (params.offset !== undefined) search.set("offset", String(params.offset));
  if (params.search !== undefined && params.search.length > 0) search.set("search", params.search);
  const query = search.toString();
  const payload = await requestJson<unknown>({
    method: "GET",
    path: `/art/owners${query.length > 0 ? `?${query}` : ""}`,
    signal,
  });
  const parsed = parseArtOwnersView(payload);
  if (parsed === null) {
    throw new TavolaApiError(clientError("The owner choices response was not valid."));
  }
  return parsed;
}

function parseHeadMoveRecord(payload: unknown): Record<string, unknown> {
  const record =
    typeof payload === "object" && payload !== null ? (payload as Record<string, unknown>) : null;
  if (
    !record ||
    (record.status !== "moved" && record.status !== "unchanged") ||
    typeof record.headTurnId !== "string" ||
    typeof record.headRequestId !== "string" ||
    typeof record.headTurn !== "object" ||
    record.headTurn === null ||
    typeof (record.headTurn as { id?: unknown }).id !== "string"
  ) {
    throw new TavolaApiError(clientError("The head move response was not valid."));
  }
  return record;
}

export async function moveHead(campaignId: string, input: HeadMoveRequest): Promise<HeadMoveResponse> {
  const payload = await requestJson<unknown>({
    method: "POST",
    path: `/campaigns/${encodeURIComponent(campaignId)}/head`,
    body: input,
  });
  parseHeadMoveRecord(payload);
  return payload as HeadMoveResponse;
}

function parseLineTurnSummary(value: unknown): LineTurnSummaryView | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (
    typeof record.turnId !== "string" ||
    typeof record.storyPoint !== "number" ||
    typeof record.kind !== "string" ||
    typeof record.recap !== "string"
  ) {
    return null;
  }
  return record as unknown as LineTurnSummaryView;
}

export function parseLineSummary(value: unknown): LineSummaryView | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (
    typeof record.id !== "string" ||
    typeof record.name !== "string" ||
    typeof record.forkTurnId !== "string" ||
    typeof record.tipTurnId !== "string"
  ) {
    return null;
  }
  const fork = record.fork === null ? null : parseLineTurnSummary(record.fork);
  const tip = record.tip === null ? null : parseLineTurnSummary(record.tip);
  if (record.fork !== null && fork === null) return null;
  if (record.tip !== null && tip === null) return null;
  return {
    id: record.id,
    name: record.name,
    forkTurnId: record.forkTurnId,
    tipTurnId: record.tipTurnId,
    fork,
    tip,
  };
}

export function parseLinesResponse(payload: unknown): LinesResponse {
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
    throw new TavolaApiError(clientError("The lines response was not valid."));
  }
  const record = payload as Record<string, unknown>;
  if (!Array.isArray(record.lines) || typeof record.maxLines !== "number" || record.maxLines < 1) {
    throw new TavolaApiError(clientError("The lines response was not valid."));
  }
  const lines: LineSummaryView[] = [];
  for (const raw of record.lines) {
    const parsed = parseLineSummary(raw);
    if (parsed === null) {
      throw new TavolaApiError(clientError("The lines response was not valid."));
    }
    lines.push(parsed);
  }
  const activeLineId = typeof record.activeLineId === "string" ? record.activeLineId : null;
  return { lines, activeLineId, maxLines: Math.floor(record.maxLines) };
}

export async function getLines(campaignId: string, signal?: AbortSignal): Promise<LinesResponse> {
  const payload = await requestJson<unknown>({
    method: "GET",
    path: `/campaigns/${encodeURIComponent(campaignId)}/lines`,
    signal,
  });
  return parseLinesResponse(payload);
}

function parseLineActionResponse(payload: unknown): LineActionResponse {
  const record = parseHeadMoveRecord(payload);
  if (typeof record.lineId !== "string" || typeof record.activeLineId !== "string") {
    throw new TavolaApiError(clientError("The line response was not valid."));
  }
  if (Array.isArray(record.lines)) {
    for (const item of record.lines) {
      if (parseLineSummary(item) === null) {
        throw new TavolaApiError(clientError("The line response was not valid."));
      }
    }
  }
  return record as unknown as LineActionResponse;
}

export async function createLine(
  campaignId: string,
  input: { name?: string; fromTurnId: string; expectedHeadRequestId: string | null },
  signal?: AbortSignal,
): Promise<LineActionResponse> {
  const payload = await requestJson<unknown>({
    method: "POST",
    path: `/campaigns/${encodeURIComponent(campaignId)}/lines`,
    body: input,
    signal,
  });
  return parseLineActionResponse(payload);
}

export async function selectLine(
  campaignId: string,
  lineId: string,
  input: { expectedHeadRequestId: string | null },
  signal?: AbortSignal,
): Promise<LineActionResponse> {
  const payload = await requestJson<unknown>({
    method: "POST",
    path: `/campaigns/${encodeURIComponent(campaignId)}/lines/${encodeURIComponent(lineId)}/select`,
    body: input,
    signal,
  });
  return parseLineActionResponse(payload);
}

export async function startOpening(campaignId: string, requestId: string): Promise<OpeningStartPayload> {
  const payload = await requestJson<unknown>({
    method: "POST",
    path: `/campaigns/${encodeURIComponent(campaignId)}/opening`,
    body: { requestId, expectedHeadRequestId: null },
  });
  const parsed = parseOpeningStartPayload(payload);
  if (!parsed) throw new TavolaApiError(clientError("The opening response was not valid."));
  return parsed;
}

export async function startAct(
  campaignId: string,
  requestId: string,
  expectedHeadRequestId: string,
  action: ActActionPayload,
): Promise<OpeningStartPayload> {
  const payload = await requestJson<unknown>({
    method: "POST",
    path: `/campaigns/${encodeURIComponent(campaignId)}/turns`,
    body: { requestId, expectedHeadRequestId, action },
  });
  const parsed = parseActStartPayload(payload);
  if (!parsed) throw new TavolaApiError(clientError("The turn response was not valid."));
  return parsed;
}

export async function startRoll(
  campaignId: string,
  requestId: string,
  expectedHeadRequestId: string,
  checkId: string,
): Promise<OpeningStartPayload> {
  const payload = await requestJson<unknown>({
    method: "POST",
    path: `/campaigns/${encodeURIComponent(campaignId)}/roll`,
    body: { requestId, expectedHeadRequestId, checkId },
  });
  const parsed = parseActStartPayload(payload);
  if (!parsed) throw new TavolaApiError(clientError("The roll response was not valid."));
  return parsed;
}

export async function startBackOff(
  campaignId: string,
  requestId: string,
  expectedHeadRequestId: string,
  checkId: string,
): Promise<OpeningStartPayload> {
  const payload = await requestJson<unknown>({
    method: "POST",
    path: `/campaigns/${encodeURIComponent(campaignId)}/back-off`,
    body: { requestId, expectedHeadRequestId, checkId },
  });
  const parsed = parseActStartPayload(payload);
  if (!parsed) throw new TavolaApiError(clientError("The back off response was not valid."));
  return parsed;
}

export async function startRegenerate(
  campaignId: string,
  requestId: string,
  targetTurnId: string,
  expectedHeadRequestId: string,
): Promise<OpeningStartPayload> {
  const payload = await requestJson<unknown>({
    method: "POST",
    path: `/campaigns/${encodeURIComponent(campaignId)}/regenerate`,
    body: { requestId, targetTurnId, expectedHeadRequestId },
  });
  const parsed = parseActStartPayload(payload);
  if (!parsed) throw new TavolaApiError(clientError("The regenerate response was not valid."));
  return parsed;
}

export async function startCorrection(
  campaignId: string,
  input: CorrectionStartInput,
): Promise<CorrectionCommitted> {
  const payload = await requestJson<unknown>({
    method: "POST",
    path: `/campaigns/${encodeURIComponent(campaignId)}/corrections`,
    body: input,
  });
  if (
    typeof payload !== "object" ||
    payload === null ||
    (payload as { status?: unknown }).status !== "committed" ||
    typeof (payload as { turnId?: unknown }).turnId !== "string" ||
    (payload as { turnId: string }).turnId.length === 0
  ) {
    throw new TavolaApiError(clientError("The correction response was not valid."));
  }
  return payload as CorrectionCommitted;
}

export function getPlans(campaignId: string, signal?: AbortSignal): Promise<TurnPlansView> {
  return requestJson({
    method: "GET",
    path: `/campaigns/${encodeURIComponent(campaignId)}/plans`,
    signal,
  });
}

export function getConnection(connectionId: string, signal?: AbortSignal): Promise<ConnectionModelResponse> {
  return requestJson({
    method: "GET",
    path: `/connections/${encodeURIComponent(connectionId)}`,
    signal,
  });
}

// The Tavola-wide settings singleton. GET answers the built-in defaults with a
// null revision when no settings document exists yet; PUT replaces the whole
// shape under expectedRevision compare-and-set and answers 409 with the
// current revision on a stale write.
export interface TavolaSettingsView {
  settings: TavolaSettings;
  revision: number | null;
}

export interface TavolaSettingsPutInput extends TavolaSettings {
  expectedRevision: number | null;
}

export function getTavolaSettings(signal?: AbortSignal): Promise<TavolaSettingsView> {
  return requestJson({ method: "GET", path: "/settings", signal });
}

export function putTavolaSettings(input: TavolaSettingsPutInput): Promise<TavolaSettingsView> {
  return requestJson({ method: "PUT", path: "/settings", body: input });
}

export async function getTurnResponse(
  campaignId: string,
  turnId: string,
  signal?: AbortSignal,
  gm = false,
): Promise<TurnResponse> {
  const query = gm ? "?gm=1" : "";
  const payload = await requestJson<unknown>({
    method: "GET",
    path: `/campaigns/${encodeURIComponent(campaignId)}/turns/${encodeURIComponent(turnId)}${query}`,
    signal,
  });
  const record =
    typeof payload === "object" && payload !== null ? (payload as Record<string, unknown>) : null;
  const turn = record ? record.turn : null;
  if (typeof turn !== "object" || turn === null || typeof (turn as { id?: unknown }).id !== "string") {
    throw new TavolaApiError(clientError("The turn response was not valid."));
  }
  const gmValue = record?.gm;
  const gmBlock = typeof gmValue === "object" && gmValue !== null ? (gmValue as TurnGmView) : null;
  return { turn: turn as TurnView, ...(gmBlock ? { gm: gmBlock } : {}) };
}

export async function getTurn(
  campaignId: string,
  turnId: string,
  signal?: AbortSignal,
  gm = false,
): Promise<TurnView> {
  return (await getTurnResponse(campaignId, turnId, signal, gm)).turn;
}

export interface TurnFeedbackPatchInput {
  rating: FeedbackRating | null;
  note: string | null;
  expectedFeedbackRevision: number | null;
}

// Light structural guard for the feedback payload. The server validates the
// stored shape; the client only checks that the response can be rendered.
function parseTurnFeedbackValue(raw: unknown): TurnFeedback | null | undefined {
  if (raw === null) return null;
  if (typeof raw !== "object" || raw === null) return undefined;
  const record = raw as Record<string, unknown>;
  const rating = record.rating;
  if (rating !== null && rating !== "up" && rating !== "down") return undefined;
  const note = record.note;
  if (note !== null && typeof note !== "string") return undefined;
  const revision = record.feedbackRevision;
  if (typeof revision !== "number" || !Number.isInteger(revision) || revision < 1) return undefined;
  return { rating, note, feedbackRevision: revision };
}

export function parseTurnFeedbackResponse(payload: unknown): TurnFeedback | null {
  if (typeof payload !== "object" || payload === null) {
    throw new TavolaApiError(clientError("The feedback response was not valid."));
  }
  const record = payload as Record<string, unknown>;
  if (!Object.prototype.hasOwnProperty.call(record, "feedback")) {
    throw new TavolaApiError(clientError("The feedback response was not valid."));
  }
  const feedback = parseTurnFeedbackValue(record.feedback);
  if (feedback === undefined) {
    throw new TavolaApiError(clientError("The feedback response was not valid."));
  }
  return feedback;
}

function feedbackPath(campaignId: string, turnId: string): string {
  return `/campaigns/${encodeURIComponent(campaignId)}/turns/${encodeURIComponent(turnId)}/feedback`;
}

export async function getTurnFeedback(
  campaignId: string,
  turnId: string,
  signal?: AbortSignal,
): Promise<TurnFeedback | null> {
  const payload = await requestJson<unknown>({
    method: "GET",
    path: feedbackPath(campaignId, turnId),
    signal,
  });
  return parseTurnFeedbackResponse(payload);
}

export async function patchTurnFeedback(
  campaignId: string,
  turnId: string,
  input: TurnFeedbackPatchInput,
  signal?: AbortSignal,
): Promise<TurnFeedback | null> {
  const payload = await requestJson<unknown>({
    method: "PATCH",
    path: feedbackPath(campaignId, turnId),
    body: input,
    signal,
  });
  return parseTurnFeedbackResponse(payload);
}

export type { TurnBookmark } from "../core/annotations.ts";

export interface TurnBookmarkPatchInput {
  marked: boolean;
  expectedBookmarkRevision: number | null;
}

function parseTurnBookmarkValue(raw: unknown): TurnBookmark | null | undefined {
  if (raw === null) return null;
  if (typeof raw !== "object") return undefined;
  const record = raw as Record<string, unknown>;
  if (
    typeof record.revision !== "number" ||
    !Number.isInteger(record.revision) ||
    record.revision < 1 ||
    typeof record.markedAt !== "string" ||
    record.markedAt.length === 0
  ) {
    return undefined;
  }
  return { revision: record.revision, markedAt: record.markedAt };
}

export function parseTurnBookmarkResponse(payload: unknown): TurnBookmark | null {
  if (typeof payload !== "object" || payload === null) {
    throw new TavolaApiError(clientError("The bookmark response was not valid."));
  }
  const record = payload as Record<string, unknown>;
  if (!Object.prototype.hasOwnProperty.call(record, "bookmark")) {
    throw new TavolaApiError(clientError("The bookmark response was not valid."));
  }
  const bookmark = parseTurnBookmarkValue(record.bookmark);
  if (bookmark === undefined) {
    throw new TavolaApiError(clientError("The bookmark response was not valid."));
  }
  return bookmark;
}

function bookmarkPath(campaignId: string, turnId: string): string {
  return `/campaigns/${encodeURIComponent(campaignId)}/turns/${encodeURIComponent(turnId)}/bookmark`;
}

export async function getTurnBookmark(
  campaignId: string,
  turnId: string,
  signal?: AbortSignal,
): Promise<TurnBookmark | null> {
  const payload = await requestJson<unknown>({
    method: "GET",
    path: bookmarkPath(campaignId, turnId),
    signal,
  });
  return parseTurnBookmarkResponse(payload);
}

export async function patchTurnBookmark(
  campaignId: string,
  turnId: string,
  input: TurnBookmarkPatchInput,
  signal?: AbortSignal,
): Promise<TurnBookmark | null> {
  const payload = await requestJson<unknown>({
    method: "PATCH",
    path: bookmarkPath(campaignId, turnId),
    body: input,
    signal,
  });
  return parseTurnBookmarkResponse(payload);
}

export type {
  PublicSpeakerLabelStatus,
  PublicSpeakerQuoteView,
  PublicSpeakerLabelView,
  SpeakerLabelsResponse,
} from "./pure.ts";

const SPEAKER_LABEL_STATUSES: readonly string[] = ["off", "idle", "pending", "ready", "failed"];
const SPEAKER_LABEL_REASONS: readonly string[] = ["unsupported_quotes", "transient", "annotations_full"];
const SPEAKER_FAILURE_CODES: readonly string[] = ["invalid_response", "prompt_capacity"];

// Light structural guard for the label payload. The server validates the
// stored shape; the client only checks that the response can be rendered.
export function parseSpeakerLabelsResponse(payload: unknown): SpeakerLabelsResponse {
  const invalid = () => new TavolaApiError(clientError("The speaker labels response was not valid."));
  if (typeof payload !== "object" || payload === null) throw invalid();
  const record = payload as Record<string, unknown>;
  if (typeof record.turnId !== "string" || record.turnId.length === 0) throw invalid();
  const labels = record.labels;
  if (typeof labels !== "object" || labels === null) throw invalid();
  const view = labels as Record<string, unknown>;
  if (typeof view.status !== "string" || !SPEAKER_LABEL_STATUSES.includes(view.status)) {
    throw invalid();
  }
  if (!Array.isArray(view.quotes)) throw invalid();
  const quotes: PublicSpeakerQuoteView[] = [];
  for (const rawQuote of view.quotes) {
    if (typeof rawQuote !== "object" || rawQuote === null) throw invalid();
    const quote = rawQuote as Record<string, unknown>;
    if (typeof quote.q !== "number" || !Number.isInteger(quote.q) || quote.q < 1) throw invalid();
    if (typeof quote.speaker !== "string" || quote.speaker.length === 0) throw invalid();
    quotes.push({ q: quote.q, speaker: quote.speaker });
  }
  const reason = view.reason;
  if (reason !== null && (typeof reason !== "string" || !SPEAKER_LABEL_REASONS.includes(reason))) {
    throw invalid();
  }
  const failureCode = view.failureCode;
  if (
    failureCode !== null &&
    (typeof failureCode !== "string" || !SPEAKER_FAILURE_CODES.includes(failureCode))
  ) {
    throw invalid();
  }
  if (typeof view.retryAvailable !== "boolean" || typeof view.busy !== "boolean") throw invalid();
  return {
    turnId: record.turnId,
    labels: {
      status: view.status as PublicSpeakerLabelStatus,
      quotes,
      reason: reason as PublicSpeakerLabelView["reason"],
      failureCode: failureCode as PublicSpeakerLabelView["failureCode"],
      retryAvailable: view.retryAvailable,
      busy: view.busy,
    },
  };
}

function speakerLabelsPath(campaignId: string, turnId: string): string {
  return `/campaigns/${encodeURIComponent(campaignId)}/turns/${encodeURIComponent(turnId)}/speaker-labels`;
}

// GET status. Never starts model work.
export async function getTurnSpeakerLabels(
  campaignId: string,
  turnId: string,
  signal?: AbortSignal,
): Promise<SpeakerLabelsResponse> {
  const payload = await requestJson<unknown>({
    method: "GET",
    path: speakerLabelsPath(campaignId, turnId),
    signal,
  });
  return parseSpeakerLabelsResponse(payload);
}

// POST ensure. Idempotent; returns the current view. retry: true is the
// explicit Retry speaker labels action for a persisted failure.
export async function ensureTurnSpeakerLabels(
  campaignId: string,
  turnId: string,
  options: { retry?: boolean } = {},
  signal?: AbortSignal,
): Promise<SpeakerLabelsResponse> {
  const payload = await requestJson<unknown>({
    method: "POST",
    path: `${speakerLabelsPath(campaignId, turnId)}/ensure`,
    body: options.retry === true ? { retry: true } : {},
    signal,
  });
  return parseSpeakerLabelsResponse(payload);
}

export interface SpeakerLabelCorrectionInput {
  q: number;
  speaker: string;
}

// PATCH correction. Makes no model call. An Off response (labels.status
// "off") means the correction was not saved; callers must not show a success
// update for it.
export async function correctTurnSpeakerLabel(
  campaignId: string,
  turnId: string,
  input: SpeakerLabelCorrectionInput,
  signal?: AbortSignal,
): Promise<SpeakerLabelsResponse> {
  const payload = await requestJson<unknown>({
    method: "PATCH",
    path: speakerLabelsPath(campaignId, turnId),
    body: input,
    signal,
  });
  return parseSpeakerLabelsResponse(payload);
}

export function getJob(jobId: string, signal?: AbortSignal): Promise<OpeningJobView> {
  return requestJson({ method: "GET", path: `/jobs/${encodeURIComponent(jobId)}`, signal });
}

export function cancelJob(jobId: string): Promise<OpeningJobView> {
  return requestJson({
    method: "POST",
    path: `/jobs/${encodeURIComponent(jobId)}/cancel`,
  });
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

export type SetupJobHistory = "recorded" | "off" | "full" | "failed";

export interface SetupJobView {
  jobId: string;
  kind: "guided" | "pitch";
  mode: "propose" | "refine" | "pitch";
  status: "running" | "completed" | "failed" | "cancelled" | string;
  startedAt: string;
  elapsedMs: number;
  result?: SetupJobResult;
  metrics?: SetupJobMetrics;
  history?: SetupJobHistory | string;
  baseRevision?: number;
  campaignRevision?: number;
  error?: { code: string; message: string };
}

export interface SetupJobStartResponse {
  jobId: string;
  kind: "guided" | "pitch";
  mode: "propose" | "refine" | "pitch";
}

export interface GuidedSetupRequest {
  connectionId: string;
  mode: "propose" | "refine";
  fields: CampaignFieldsShape;
  request?: string;
  previous?: GuidedProposal;
  selection?: GuidedSelection;
  answers?: string[];
  feedback?: string;
}

export interface PitchSetupRequest {
  campaignId: string;
  expectedRevision: number;
  connectionId: string;
  planConnectionId?: string | null;
  fields: CampaignFieldsShape;
  chosenCharacter?: GuidedCharacter;
  drivesLine?: string;
  previousPitch?: string;
  feedback?: string;
}

function parseSetupJobStart(payload: unknown): SetupJobStartResponse {
  if (typeof payload !== "object" || payload === null) {
    throw new TavolaApiError(clientError("The setup job response was not valid."));
  }
  const record = payload as Record<string, unknown>;
  if (
    typeof record.jobId !== "string" ||
    record.jobId.length === 0 ||
    (record.kind !== "guided" && record.kind !== "pitch") ||
    (record.mode !== "propose" && record.mode !== "refine" && record.mode !== "pitch")
  ) {
    throw new TavolaApiError(clientError("The setup job response was not valid."));
  }
  return { jobId: record.jobId, kind: record.kind, mode: record.mode };
}

export async function startGuidedSetup(input: GuidedSetupRequest): Promise<SetupJobStartResponse> {
  const payload = await requestJson<unknown>({
    method: "POST",
    path: "/setup-jobs/guided",
    body: input,
  });
  return parseSetupJobStart(payload);
}

export async function startPitchSetup(input: PitchSetupRequest): Promise<SetupJobStartResponse> {
  const payload = await requestJson<unknown>({
    method: "POST",
    path: "/setup-jobs/pitch",
    body: input,
  });
  return parseSetupJobStart(payload);
}

export async function getSetupJob(jobId: string, signal?: AbortSignal): Promise<SetupJobView> {
  const payload = await requestJson<unknown>({
    method: "GET",
    path: `/setup-jobs/${encodeURIComponent(jobId)}`,
    signal,
  });
  if (
    typeof payload !== "object" ||
    payload === null ||
    typeof (payload as { status?: unknown }).status !== "string"
  ) {
    throw new TavolaApiError(clientError("The setup job response was not valid."));
  }
  return payload as SetupJobView;
}

export async function cancelSetupJob(jobId: string): Promise<SetupJobView> {
  const payload = await requestJson<unknown>({
    method: "POST",
    path: `/setup-jobs/${encodeURIComponent(jobId)}/cancel`,
  });
  if (
    typeof payload !== "object" ||
    payload === null ||
    typeof (payload as { status?: unknown }).status !== "string"
  ) {
    throw new TavolaApiError(clientError("The setup job response was not valid."));
  }
  return payload as SetupJobView;
}

export function toMappedError(error: unknown): MappedError {
  if (error instanceof TavolaApiError) return error.mapped;
  return mapApiError(0, null, true);
}
