import type { ProbeResponse } from "../core/probe.ts";
import type { SemanticItemKind, SemanticViolationEffect } from "../core/semantic-effects.ts";
import { mapApiError, type MappedError } from "./pure.ts";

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
  createdAt: string;
  updatedAt: string;
  revision: number;
}

export interface Campaign {
  schemaVersion: number;
  id: string;
  title: string;
  premise: string;
  tone: string;
  playerName: string;
  playerDescription: string;
  narratorConnectionId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CampaignFields {
  title: string;
  premise: string;
  tone: string;
  playerName: string;
  playerDescription: string;
}

export interface CampaignDetailResponse {
  campaign: Campaign;
  revision: number;
}

export interface CampaignListResponse {
  campaigns: CampaignSummary[];
}

export interface ProbeAction {
  kind: "say" | "do" | "try";
  text: string;
}

export interface ProbeMetrics {
  latencyMs: number;
  finishReason: string | null;
  promptTokens: number | null;
  outputTokens: number | null;
  reasoningTokens: number | null;
  reasoningTokenSource: "facade_usage" | "unavailable";
  reasoningEffort: "none" | "low" | "medium" | "high" | null;
  mode: "opening" | "turn";
  contextLimit: number | null;
  outputLimit: number;
  modelName: string;
  providerImplementation: string;
  unknownContextLimit: boolean;
  jsonParsedFirstPass: boolean | null;
  schemaValidFirstPass: boolean | null;
  strictCompliantFirstPass: boolean | null;
  repairAttempted: boolean;
  repairSucceeded: boolean;
  finalUsable: boolean;
  strictCompliantFinal: boolean;
  semanticViolationCount: number;
  rejectedItemCount: number;
  rejectedItemCountByKind: Record<SemanticItemKind, number>;
  droppedFieldCount: number;
  semanticErrorCodes: Array<{
    path: string;
    code: string;
    refShape:
      | "new_ref_in_range"
      | "new_ref_out_of_range"
      | "fixture_id"
      | "id_like_unknown"
      | "player_keyword"
      | "name_like"
      | "empty"
      | "other";
    effect: SemanticViolationEffect;
    itemKind: SemanticItemKind | null;
  }>;
  capacityFailure: boolean;
}

export type ProbeJobStatus = "running" | "succeeded" | "failed" | "cancelled";

export interface ProbeJobView {
  jobId: string;
  campaignId: string;
  requestId: string | null;
  status: ProbeJobStatus;
  startedAt: string;
  finishedAt: string | null;
  metrics: ProbeMetrics;
  result?: ProbeResponse;
  error?: { code: string; message: string };
}

export interface StartProbeResponse {
  jobId: string;
}

export function listCampaigns(signal?: AbortSignal): Promise<CampaignListResponse> {
  return requestJson({ method: "GET", path: "/campaigns", signal });
}

export function createCampaign(input: CampaignFields): Promise<CampaignDetailResponse> {
  return requestJson({ method: "POST", path: "/campaigns", body: input });
}

export function getCampaign(id: string, signal?: AbortSignal): Promise<CampaignDetailResponse> {
  return requestJson({ method: "GET", path: `/campaigns/${encodeURIComponent(id)}`, signal });
}

export function patchCampaign(id: string, patch: Record<string, unknown>): Promise<CampaignDetailResponse> {
  return requestJson({
    method: "PATCH",
    path: `/campaigns/${encodeURIComponent(id)}`,
    body: patch,
  });
}

export function startProbe(campaignId: string, action: ProbeAction): Promise<StartProbeResponse> {
  return requestJson({
    method: "POST",
    path: `/campaigns/${encodeURIComponent(campaignId)}/probes`,
    body: { action },
  });
}

export function getProbe(jobId: string, signal?: AbortSignal): Promise<ProbeJobView> {
  return requestJson({ method: "GET", path: `/probes/${encodeURIComponent(jobId)}`, signal });
}

export function cancelProbe(jobId: string): Promise<ProbeJobView> {
  return requestJson({ method: "POST", path: `/probes/${encodeURIComponent(jobId)}/cancel` });
}

export function toMappedError(error: unknown): MappedError {
  if (error instanceof TavolaApiError) return error.mapped;
  return mapApiError(0, null, true);
}
