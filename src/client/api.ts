import type { Notice } from "../core/notices.ts";
import type { ValidatedBeat, ValidatedChoice } from "../core/response.ts";
import {
  clientError,
  mapApiError,
  parseOpeningStartPayload,
  type CampaignFieldsShape,
  type CampaignState,
  type MappedError,
  type OpeningStartPayload,
} from "./pure.ts";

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
  method: "GET" | "POST" | "PATCH";
  path: string;
  body?: unknown;
  signal?: AbortSignal;
}

async function requestJson<T>(options: RequestOptions): Promise<T> {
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
  if (options.body !== undefined) {
    headers["Content-Type"] = "application/json";
    init.body = JSON.stringify(options.body);
  }

  let response: Response;
  try {
    response = await fetch(`${API_BASE}${options.path}`, init);
  } catch (error) {
    if (options.signal?.aborted) throw error;
    throw new TavolaApiError(mapApiError(0, null, true));
  }

  let payload: unknown = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }
  if (!response.ok) throw new TavolaApiError(mapApiError(response.status, payload));
  return payload as T;
}

export interface CampaignSummary {
  id: string;
  title: string;
  state: CampaignState;
  latestRecap: string | null;
  updatedAt: string;
  revision: number;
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
  contentSetting: string;
  contentLimits: string;
  narratorConnectionId: string | null;
  rulesVersion: number;
  lifecycle: "ready" | "importing";
  savePoints: Array<{ id: string; name: string; turnId: string; createdAt: string }>;
  createdAt: string;
  updatedAt: string;
}

export type CampaignFields = CampaignFieldsShape;

export interface CampaignWriteResponse {
  campaign: Campaign;
  revision: number;
}

export interface ProgressSummary {
  headTurnId: string | null;
  nodeCount: number;
  inflightJobId: string | null;
  turnLost: { at: string; lostTurnIds: string[] } | null;
}

export interface TurnView {
  id: string;
  campaignId: string;
  kind: "opening";
  storyPoint: number;
  createdAt: string;
  beats: ValidatedBeat[];
  recap: string;
  choices: ValidatedChoice[];
  notices: Notice[];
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

export interface OpeningJobView {
  jobId: string;
  campaignId: string;
  requestId: string | null;
  kind: string;
  status: string;
  startedAt: string;
  elapsedMs: number;
  turnId?: string;
  error?: OpeningJobError;
}

export interface CampaignCreateInput extends CampaignFieldsShape {
  narratorConnectionId: string | null;
}

export interface CampaignPatchInput extends Partial<CampaignFieldsShape> {
  expectedRevision: number;
  narratorConnectionId?: string | null;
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

export function getJob(jobId: string, signal?: AbortSignal): Promise<OpeningJobView> {
  return requestJson({ method: "GET", path: `/jobs/${encodeURIComponent(jobId)}`, signal });
}

export function cancelJob(jobId: string): Promise<OpeningJobView> {
  return requestJson({
    method: "POST",
    path: `/jobs/${encodeURIComponent(jobId)}/cancel`,
  });
}

export function toMappedError(error: unknown): MappedError {
  if (error instanceof TavolaApiError) return error.mapped;
  return mapApiError(0, null, true);
}
