import { isValidCampaignId } from "../core/campaign.ts";
import type { ProbeResponse, ValidatedCheck } from "../core/probe.ts";

export const ACTION_TEXT_MAX = 2000;
export const POLL_INTERVAL_MS = 1000;
export const POLL_BACKOFF_MS = Object.freeze([1000, 2000, 5000]);
export const DISPLAY_ERROR_MAX = 300;
export const SESSION_KEY_PREFIX = "tavola:v1:";

export interface CampaignFieldsShape {
  title: string;
  premise: string;
  tone: string;
  playerName: string;
  playerDescription: string;
}

export function campaignFieldsEqual(left: CampaignFieldsShape, right: CampaignFieldsShape): boolean {
  return (
    left.title === right.title &&
    left.premise === right.premise &&
    left.tone === right.tone &&
    left.playerName === right.playerName &&
    left.playerDescription === right.playerDescription
  );
}

const JOB_ID_PATTERN = /^[A-Za-z0-9._-]{1,80}$/u;

export interface ServerIssue {
  path: string;
  code: string;
}

export type MappedErrorKind =
  | "network"
  | "auth"
  | "validation"
  | "conflict"
  | "job_running"
  | "not_found"
  | "busy"
  | "server"
  | "request";

export interface MappedError {
  kind: MappedErrorKind;
  status: number;
  message: string;
  issues: ServerIssue[];
  currentRevision: number | null;
  jobId: string | null;
  code: string | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function clipText(value: string, max = DISPLAY_ERROR_MAX): string {
  const collapsed = value.replace(/\s+/gu, " ").trim();
  if (collapsed.length <= max) return collapsed;
  if (max <= 3) return collapsed.slice(0, Math.max(0, max));
  return `${collapsed.slice(0, max - 3)}...`;
}

function parseServerIssues(raw: unknown): ServerIssue[] {
  if (!Array.isArray(raw)) return [];
  const issues: ServerIssue[] = [];
  for (const entry of raw) {
    if (!isRecord(entry) || typeof entry.path !== "string" || typeof entry.code !== "string") continue;
    issues.push({ path: entry.path.slice(0, 120), code: entry.code.slice(0, 80) });
    if (issues.length >= 20) break;
  }
  return issues;
}

export function clientError(
  message: string,
  kind: MappedErrorKind = "request",
  issues: ServerIssue[] = [],
): MappedError {
  return {
    kind,
    status: 0,
    message: clipText(message),
    issues,
    currentRevision: null,
    jobId: null,
    code: null,
  };
}

export function mapApiError(status: number, body: unknown, network = false): MappedError {
  const record = isRecord(body) ? body : {};
  const code = typeof record.error === "string" ? record.error.slice(0, 80) : null;
  const serverMessage = typeof record.message === "string" ? clipText(record.message) : null;
  const issues = parseServerIssues(record.issues);
  const currentRevision =
    typeof record.currentRevision === "number" && Number.isFinite(record.currentRevision)
      ? record.currentRevision
      : null;
  const jobId = typeof record.jobId === "string" && JOB_ID_PATTERN.test(record.jobId) ? record.jobId : null;
  const base = { status, issues, currentRevision, jobId, code };

  if (network) {
    return {
      ...base,
      status: 0,
      kind: "network",
      message: "Could not reach Marinara Engine. Check your connection and try again.",
    };
  }
  if (status === 401 || status === 403) {
    return {
      ...base,
      kind: "auth",
      message: "Sign in to Marinara Engine or use an admin grant to use Tavola.",
    };
  }
  if (status === 409 && code === "conflict") {
    return {
      ...base,
      kind: "conflict",
      message:
        currentRevision !== null
          ? "This campaign changed elsewhere. Your edits were not saved."
          : (serverMessage ?? "This campaign changed elsewhere. Reload the latest version."),
    };
  }
  if (status === 409 && code === "job_running") {
    return { ...base, kind: "job_running", message: "A probe is already running for this campaign." };
  }
  if (status === 409 && code === "connection_unavailable") {
    return {
      ...base,
      kind: "request",
      message:
        serverMessage ??
        "The selected Narrator connection is not available. Choose another saved Connection.",
    };
  }
  if (status === 400 && code === "invalid_input") {
    return {
      ...base,
      kind: "validation",
      message: issues.length > 0 ? "Check the form fields." : (serverMessage ?? "Some fields are not valid."),
    };
  }
  if (status === 400 && code === "connection_missing") {
    return {
      ...base,
      kind: "request",
      message: serverMessage ?? "Choose a Narrator connection for this campaign.",
    };
  }
  if (status === 400) {
    return {
      ...base,
      kind: issues.length > 0 ? "validation" : "request",
      message: serverMessage ?? (issues.length > 0 ? "Check the form fields." : "The request is not valid."),
    };
  }
  if (status === 404) {
    return { ...base, kind: "not_found", message: serverMessage ?? "The requested item was not found." };
  }
  if (status === 413 || code === "body_too_large") {
    return {
      ...base,
      kind: "request",
      message: serverMessage ?? "The request is too large. Shorten the text and try again.",
    };
  }
  if (status === 429) {
    return { ...base, kind: "busy", message: serverMessage ?? "Tavola is busy. Try again shortly." };
  }
  if (status >= 500) {
    return {
      ...base,
      kind: "server",
      message: serverMessage ?? "Marinara Engine could not complete the request. Try again.",
    };
  }
  return { ...base, kind: "request", message: serverMessage ?? "The request failed." };
}

const FIELD_LABELS: Record<string, string> = {
  title: "Title",
  premise: "Premise",
  tone: "Tone",
  playerName: "Player name",
  playerDescription: "Player description",
  narratorConnectionId: "Narrator connection",
  action: "Action",
  "action.kind": "Action kind",
  "action.text": "Action text",
  expectedRevision: "Revision",
  id: "Campaign ID",
  campaignId: "Campaign",
  requestId: "Request",
  changes: "Changes",
  "": "Request",
};

function fieldLabel(path: string): string {
  if (Object.prototype.hasOwnProperty.call(FIELD_LABELS, path)) return FIELD_LABELS[path] ?? "Value";
  const last = path.split(".").pop() ?? path;
  if (last && Object.prototype.hasOwnProperty.call(FIELD_LABELS, last)) {
    return FIELD_LABELS[last] ?? "Value";
  }
  const cleaned = clipText(path.replace(/\[\d+\]/gu, "").replace(/\./gu, " "), 60);
  return cleaned || "Value";
}

export function formatIssue(issue: ServerIssue): string {
  const label = fieldLabel(issue.path);
  const code = issue.code;
  if (code === "action.kind") return "Choose Say, Do, or Try.";
  if (code === "action.text") return "Enter the action text.";
  if (code === "changes.empty") return "Change at least one field before saving.";
  if (code === "unknown_key") return `Unknown field: ${clipText(issue.path || label, 60)}.`;
  if (code.endsWith(".required") || code === "required") return `${label} is required.`;
  if (code.endsWith(".too_long")) return `${label} is too long.`;
  if (code.endsWith(".type") || code === "type") return `${label} has the wrong type.`;
  if (code.endsWith(".invalid") || code === "invalid") return `${label} is not valid.`;
  return `${label} is not valid (${clipText(code, 60)}).`;
}

export const ACTION_KINDS = ["say", "do", "try"] as const;
export type ActionKind = (typeof ACTION_KINDS)[number];

export interface ProbeDraft {
  kind: ActionKind;
  text: string;
}

export function isActionKind(value: unknown): value is ActionKind {
  return value === "say" || value === "do" || value === "try";
}

export function draftStorageKey(campaignId: string): string {
  return `${SESSION_KEY_PREFIX}draft:${campaignId}`;
}

export function jobStorageKey(campaignId: string): string {
  return `${SESSION_KEY_PREFIX}job:${campaignId}`;
}

export function activeCampaignStorageKey(): string {
  return `${SESSION_KEY_PREFIX}campaign`;
}

export function serializeProbeDraft(draft: ProbeDraft): string {
  return JSON.stringify({ kind: draft.kind, text: draft.text.slice(0, ACTION_TEXT_MAX) });
}

export function parseStoredProbeDraft(raw: string | null): ProbeDraft | null {
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  if (!isActionKind(parsed.kind)) return null;
  if (typeof parsed.text !== "string") return null;
  return { kind: parsed.kind, text: parsed.text.slice(0, ACTION_TEXT_MAX) };
}

export function parseStoredJobId(raw: string | null): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  return JOB_ID_PATTERN.test(trimmed) ? trimmed : null;
}

export function parseStoredCampaignId(raw: string | null): string | null {
  return typeof raw === "string" && isValidCampaignId(raw) ? raw : null;
}

export function isTerminalJobStatus(status: string): boolean {
  return status === "succeeded" || status === "failed" || status === "cancelled";
}

export function shouldSchedulePoll(visible: boolean, status: string | null): boolean {
  return visible && (status === null || status === "running");
}

export function pollDelayMs(consecutiveErrors: number): number {
  const index = Math.min(
    Math.max(0, Math.floor(Number.isFinite(consecutiveErrors) ? consecutiveErrors : 0)),
    POLL_BACKOFF_MS.length - 1,
  );
  return POLL_BACKOFF_MS[index] ?? POLL_INTERVAL_MS;
}

export function nextPollDelayMs(
  visible: boolean,
  status: string | null,
  consecutiveErrors: number,
): number | null {
  if (!shouldSchedulePoll(visible, status)) return null;
  return pollDelayMs(consecutiveErrors);
}

export function formatDuration(ms: number): string {
  const safe = Number.isFinite(ms) && ms > 0 ? Math.round(ms) : 0;
  if (safe < 1000) return `${safe} ms`;
  return `${(safe / 1000).toFixed(1)} s`;
}

export function formatUpdatedAt(iso: string, locale = "en"): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "Unknown";
  try {
    return new Intl.DateTimeFormat(locale || "en", { dateStyle: "medium", timeStyle: "short" }).format(date);
  } catch {
    return date.toISOString();
  }
}

export function formatTokenUsage(metrics: {
  promptTokens: number | null;
  outputTokens: number | null;
  reasoningTokens?: number | null;
  reasoningTokenSource?: "facade_usage" | "unavailable";
}): string {
  const parts: string[] = [];
  if (typeof metrics.promptTokens === "number") parts.push(`prompt ${metrics.promptTokens}`);
  if (typeof metrics.outputTokens === "number") parts.push(`output ${metrics.outputTokens}`);
  if (typeof metrics.reasoningTokens === "number") parts.push(`reasoning ${metrics.reasoningTokens}`);
  else if (metrics.reasoningTokenSource === "unavailable") parts.push("reasoning unavail.");
  return parts.length > 0 ? parts.join(", ") : "Not reported";
}

export function formatYesNo(value: boolean | null | undefined): string {
  if (value === true) return "Yes";
  if (value === false) return "No";
  return "Unavailable";
}

export function formatRepair(attempted: boolean, succeeded: boolean): string {
  if (!attempted) return "Not attempted";
  return succeeded ? "Attempted and succeeded" : "Attempted and failed";
}

export interface ChangeSummary {
  counts: Array<{ label: string; count: number }>;
  sceneLocation: string | null;
  checkText: string | null;
}

export function formatCheckSummary(check: ValidatedCheck | undefined): string | null {
  if (!check) return null;
  const stake = clipText(check.stake, 160);
  return `${check.count}d${check.sides}, success at ${check.successAt}, cost at ${check.costAt}. Stake: ${stake}`;
}

export function summarizeProbeResult(result: ProbeResponse): ChangeSummary {
  const changes = result.changes;
  return {
    counts: [
      { label: "NPCs", count: changes.npcs.length },
      { label: "Quests", count: changes.quests.length },
      { label: "Facts", count: changes.facts.length },
      { label: "Pressures", count: changes.pressures.length },
    ],
    sceneLocation: changes.scene ? clipText(changes.scene.location, 160) : null,
    checkText: formatCheckSummary(result.check),
  };
}

export function formatChangeCounts(summary: ChangeSummary): string {
  return summary.counts.map((entry) => `${entry.label}: ${entry.count}`).join(", ");
}
