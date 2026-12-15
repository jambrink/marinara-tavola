import { CAMPAIGN_LIMITS, isValidCampaignId } from "../core/campaign.ts";
import { isValidTurnId } from "../core/ids.ts";

export const POLL_INTERVAL_MS = 1000;
export const POLL_BACKOFF_MS = Object.freeze([1000, 2000, 5000]);
export const DISPLAY_ERROR_MAX = 300;
export const SESSION_KEY_PREFIX = "tavola:v1:";

export const CAMPAIGN_TEXT_FIELDS = [
  "title",
  "premise",
  "tone",
  "writingDirections",
  "playerName",
  "playerDescription",
  "contentSetting",
  "contentLimits",
] as const;

export type CampaignTextField = (typeof CAMPAIGN_TEXT_FIELDS)[number];

export interface CampaignFieldsShape {
  title: string;
  premise: string;
  tone: string;
  writingDirections: string;
  playerName: string;
  playerDescription: string;
  contentSetting: string;
  contentLimits: string;
}

export interface CampaignDraftState {
  fields: CampaignFieldsShape;
  narratorConnectionId: string | null;
}

export interface CampaignDraftSource extends CampaignFieldsShape {
  narratorConnectionId: string | null;
}

export const CAMPAIGN_FIELD_LIMITS: Readonly<Record<CampaignTextField, number>> = Object.freeze({
  title: CAMPAIGN_LIMITS.titleMax,
  premise: CAMPAIGN_LIMITS.premiseMax,
  tone: CAMPAIGN_LIMITS.toneMax,
  writingDirections: CAMPAIGN_LIMITS.writingDirectionsMax,
  playerName: CAMPAIGN_LIMITS.playerNameMax,
  playerDescription: CAMPAIGN_LIMITS.playerDescriptionMax,
  contentSetting: CAMPAIGN_LIMITS.contentSettingMax,
  contentLimits: CAMPAIGN_LIMITS.contentLimitsMax,
});

export const CAMPAIGN_FIELD_LABELS: Readonly<Record<CampaignTextField, string>> = Object.freeze({
  title: "Title",
  premise: "Premise",
  tone: "Tone",
  writingDirections: "Writing directions",
  playerName: "Player name",
  playerDescription: "Player description",
  contentSetting: "Content setting",
  contentLimits: "Content limits",
});

export function emptyCampaignFields(): CampaignFieldsShape {
  return {
    title: "",
    premise: "",
    tone: "",
    writingDirections: "",
    playerName: "",
    playerDescription: "",
    contentSetting: "",
    contentLimits: "",
  };
}

export function emptyCampaignDraft(): CampaignDraftState {
  return { fields: emptyCampaignFields(), narratorConnectionId: null };
}

export function campaignFieldsEqual(left: CampaignFieldsShape, right: CampaignFieldsShape): boolean {
  return CAMPAIGN_TEXT_FIELDS.every((field) => (left[field] ?? "") === (right[field] ?? ""));
}

export function changedCampaignFields(
  base: CampaignFieldsShape,
  next: CampaignFieldsShape,
): Partial<CampaignFieldsShape> {
  const changes: Partial<CampaignFieldsShape> = {};
  for (const field of CAMPAIGN_TEXT_FIELDS) {
    if ((base[field] ?? "") !== (next[field] ?? "")) changes[field] = next[field] ?? "";
  }
  return changes;
}

function clampField(field: CampaignTextField, value: string): string {
  return value.slice(0, CAMPAIGN_FIELD_LIMITS[field]);
}

export function campaignToDraft(source: CampaignDraftSource): CampaignDraftState {
  const fields = emptyCampaignFields();
  for (const field of CAMPAIGN_TEXT_FIELDS) {
    fields[field] = clampField(field, typeof source[field] === "string" ? source[field] : "");
  }
  const connection =
    typeof source.narratorConnectionId === "string" &&
    source.narratorConnectionId.length > 0 &&
    source.narratorConnectionId.length <= CAMPAIGN_LIMITS.connectionIdMax
      ? source.narratorConnectionId
      : null;
  return { fields, narratorConnectionId: connection };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function serializeCampaignDraft(draft: CampaignDraftState): string {
  const fields = emptyCampaignFields();
  for (const field of CAMPAIGN_TEXT_FIELDS) fields[field] = clampField(field, draft.fields[field] ?? "");
  const connection =
    typeof draft.narratorConnectionId === "string" &&
    draft.narratorConnectionId.length > 0 &&
    draft.narratorConnectionId.length <= CAMPAIGN_LIMITS.connectionIdMax
      ? draft.narratorConnectionId
      : null;
  return JSON.stringify({ fields, narratorConnectionId: connection });
}

export function parseStoredCampaignDraft(raw: string | null): CampaignDraftState | null {
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(parsed) || !isRecord(parsed.fields)) return null;
  const fields = emptyCampaignFields();
  for (const field of CAMPAIGN_TEXT_FIELDS) {
    const value = parsed.fields[field];
    if (value === undefined) continue;
    if (typeof value !== "string") return null;
    fields[field] = clampField(field, value);
  }
  const rawConnection = parsed.narratorConnectionId;
  const connection =
    typeof rawConnection === "string" &&
    rawConnection.length > 0 &&
    rawConnection.length <= CAMPAIGN_LIMITS.connectionIdMax
      ? rawConnection
      : null;
  return { fields, narratorConnectionId: connection };
}

const SAFE_ID_PATTERN = /^[A-Za-z0-9._-]{1,80}$/u;

export function isValidRequestId(value: unknown): value is string {
  return typeof value === "string" && SAFE_ID_PATTERN.test(value);
}

export function parseStoredJobId(raw: string | null): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  return SAFE_ID_PATTERN.test(trimmed) ? trimmed : null;
}

export function campaignDraftStorageKey(campaignId: string): string {
  return `${SESSION_KEY_PREFIX}draft:${campaignId}`;
}

export function newCampaignDraftStorageKey(): string {
  return `${SESSION_KEY_PREFIX}draft:new`;
}

export function openingStorageKey(campaignId: string): string {
  return `${SESSION_KEY_PREFIX}opening:${campaignId}`;
}

export function activeRouteStorageKey(): string {
  return `${SESSION_KEY_PREFIX}route`;
}

export type StoredRoute =
  | { screen: "campaigns" }
  | { screen: "setup"; campaignId: string | null }
  | { screen: "play"; campaignId: string };

export function serializeStoredRoute(route: StoredRoute): string {
  return JSON.stringify(route);
}

export function parseStoredRoute(raw: string | null): StoredRoute | null {
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  if (parsed.screen === "campaigns") return { screen: "campaigns" };
  if (parsed.screen === "setup") {
    if (parsed.campaignId === null) return { screen: "setup", campaignId: null };
    if (typeof parsed.campaignId === "string" && isValidCampaignId(parsed.campaignId)) {
      return { screen: "setup", campaignId: parsed.campaignId };
    }
    return null;
  }
  if (
    parsed.screen === "play" &&
    typeof parsed.campaignId === "string" &&
    isValidCampaignId(parsed.campaignId)
  ) {
    return { screen: "play", campaignId: parsed.campaignId };
  }
  return null;
}

export interface OpeningStorageState {
  requestId: string | null;
  jobId: string | null;
}

export const EMPTY_OPENING_STATE: Readonly<OpeningStorageState> = Object.freeze({
  requestId: null,
  jobId: null,
});

export function isEmptyOpeningState(state: OpeningStorageState): boolean {
  return state.requestId === null && state.jobId === null;
}

export function serializeOpeningState(state: OpeningStorageState): string {
  return JSON.stringify({
    requestId: isValidRequestId(state.requestId) ? state.requestId : null,
    jobId: parseStoredJobId(state.jobId),
  });
}

export function parseStoredOpeningState(raw: string | null): OpeningStorageState {
  if (!raw) return { ...EMPTY_OPENING_STATE };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ...EMPTY_OPENING_STATE };
  }
  if (!isRecord(parsed)) return { ...EMPTY_OPENING_STATE };
  return {
    requestId: isValidRequestId(parsed.requestId) ? parsed.requestId : null,
    jobId: parseStoredJobId(typeof parsed.jobId === "string" ? parsed.jobId : null),
  };
}

export interface RandomSource {
  randomUUID?: () => string;
}

export function generateRequestId(source?: RandomSource): string {
  const randomUUID =
    source && typeof source.randomUUID === "function"
      ? source.randomUUID
      : typeof globalThis.crypto !== "undefined" && typeof globalThis.crypto.randomUUID === "function"
        ? () => globalThis.crypto.randomUUID()
        : null;
  if (randomUUID) {
    const value = randomUUID();
    if (isValidRequestId(value)) return value;
  }
  throw new Error("A secure random source is not available.");
}

export type OpeningStartPayload =
  | { kind: "job"; jobId: string; requestId: string | null; turnId: string | null }
  | { kind: "committed"; turnId: string }
  | { kind: "failed"; jobId: string | null; requestId: string | null; message: string }
  | { kind: "cancelled"; jobId: string | null; requestId: string | null; message: string };

function openingErrorMessage(body: Record<string, unknown>, fallback: string): string {
  const error = isRecord(body.error) ? body.error : null;
  if (error && typeof error.message === "string" && error.message.trim().length > 0) {
    return clipText(error.message);
  }
  return fallback;
}

export function parseOpeningStartPayload(body: unknown): OpeningStartPayload | null {
  if (!isRecord(body)) return null;
  const status = typeof body.status === "string" ? body.status : null;
  if (status === "committed") {
    return isValidTurnId(body.turnId) ? { kind: "committed", turnId: body.turnId } : null;
  }
  if (status === "failed" || status === "cancelled") {
    const jobId = parseStoredJobId(typeof body.jobId === "string" ? body.jobId : null);
    const requestId = isValidRequestId(body.requestId) ? body.requestId : null;
    const message = openingErrorMessage(
      body,
      status === "cancelled" ? "The opening was cancelled." : "The opening failed.",
    );
    return { kind: status, jobId, requestId, message };
  }
  if (status === null) {
    const jobId = parseStoredJobId(typeof body.jobId === "string" ? body.jobId : null);
    if (!jobId) return null;
    return {
      kind: "job",
      jobId,
      requestId: isValidRequestId(body.requestId) ? body.requestId : null,
      turnId: isValidTurnId(body.turnId) ? body.turnId : null,
    };
  }
  return null;
}

export type OpeningStartDecision =
  | { action: "poll"; jobId: string; requestId: string | null }
  | { action: "committed"; turnId: string }
  | { action: "terminal"; status: "failed" | "cancelled"; message: string }
  | { action: "interrupted"; message: string }
  | { action: "rejoin"; jobId: string }
  | { action: "not_draft" }
  | { action: "error"; error: MappedError; clearRequestId: boolean };

export function decideOpeningStartPayload(payload: OpeningStartPayload): OpeningStartDecision {
  if (payload.kind === "job") {
    return { action: "poll", jobId: payload.jobId, requestId: payload.requestId };
  }
  if (payload.kind === "committed") return { action: "committed", turnId: payload.turnId };
  return { action: "terminal", status: payload.kind, message: payload.message };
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
  | "request"
  | "interrupted"
  | "request_mismatch"
  | "not_draft"
  | "not_ready"
  | "unsupported"
  | "connection_unavailable";

export interface ServerIssue {
  path: string;
  code: string;
}

export interface MappedError {
  kind: MappedErrorKind;
  status: number;
  message: string;
  issues: ServerIssue[];
  currentRevision: number | null;
  jobId: string | null;
  code: string | null;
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
  const jobId = typeof record.jobId === "string" && SAFE_ID_PATTERN.test(record.jobId) ? record.jobId : null;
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
    return {
      ...base,
      kind: "job_running",
      message: "An opening is already running for this campaign.",
    };
  }
  if (status === 409 && code === "connection_unavailable") {
    return {
      ...base,
      kind: "connection_unavailable",
      message:
        serverMessage ??
        "The selected Narrator connection is not available. Choose another saved Connection.",
    };
  }
  if (status === 409 && code === "interrupted") {
    return {
      ...base,
      kind: "interrupted",
      message: serverMessage ?? "This opening was interrupted before it finished. Start a new opening.",
    };
  }
  if (status === 409 && code === "request_mismatch") {
    return {
      ...base,
      kind: "request_mismatch",
      message: serverMessage ?? "This request id was used for a different request. Start again.",
    };
  }
  if (status === 409 && code === "not_draft") {
    return {
      ...base,
      kind: "not_draft",
      message: serverMessage ?? "This campaign already has a committed opening. Continue in Play.",
    };
  }
  if (status === 409 && code === "not_ready") {
    return {
      ...base,
      kind: "not_ready",
      message: serverMessage ?? "This campaign is not ready to start.",
    };
  }
  if (status === 409 && code === "unsupported") {
    return {
      ...base,
      kind: "unsupported",
      message: serverMessage ?? "This campaign uses a newer schema version. It is read only.",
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

export function decideOpeningStartError(error: MappedError): OpeningStartDecision {
  if (error.kind === "interrupted") return { action: "interrupted", message: error.message };
  if (error.kind === "job_running") {
    return error.jobId
      ? { action: "rejoin", jobId: error.jobId }
      : { action: "error", error, clearRequestId: false };
  }
  if (error.kind === "not_draft") return { action: "not_draft" };
  if (error.kind === "request_mismatch") return { action: "error", error, clearRequestId: true };
  return { action: "error", error, clearRequestId: false };
}

export interface OpeningEntryInput {
  state: string;
  headTurnId: string | null;
  hasHeadTurn: boolean;
  turnLost: boolean;
  inflightJobId: string | null;
  stored: OpeningStorageState;
}

export type OpeningEntryDecision =
  | { action: "show_turn"; clearOpening: true }
  | { action: "poll"; jobId: string; requestId: string | null }
  | { action: "replay"; requestId: string }
  | { action: "turn_lost" }
  | { action: "draft" }
  | { action: "read_only"; state: "invalid" | "unsupported" };

export function decideOpeningEntry(input: OpeningEntryInput): OpeningEntryDecision {
  if (input.state === "invalid" || input.state === "unsupported") {
    return { action: "read_only", state: input.state };
  }
  if (input.headTurnId !== null && input.hasHeadTurn) return { action: "show_turn", clearOpening: true };
  if (input.stored.jobId) {
    return { action: "poll", jobId: input.stored.jobId, requestId: input.stored.requestId };
  }
  if (input.inflightJobId) {
    return { action: "poll", jobId: input.inflightJobId, requestId: input.stored.requestId };
  }
  if (input.stored.requestId) return { action: "replay", requestId: input.stored.requestId };
  if (input.turnLost || input.state === "active") return { action: "turn_lost" };
  return { action: "draft" };
}

export interface OpeningRejoinDetail {
  headTurnId: string | null;
  hasHeadTurn: boolean;
  inflightJobId: string | null;
}

export type JobGoneDecision =
  { action: "show_turn"; clearOpening: true } | { action: "rejoin"; jobId: string } | { action: "lost" };

// A stored job id that returns 404 never replays the stored request id. Check
// the campaign detail: show a committed head Turn, rejoin a live inflight job,
// or report the opening as lost so the player starts a fresh request id.
export function decideJobGone(detail: OpeningRejoinDetail): JobGoneDecision {
  if (detail.headTurnId !== null && detail.hasHeadTurn) {
    return { action: "show_turn", clearOpening: true };
  }
  if (detail.inflightJobId) return { action: "rejoin", jobId: detail.inflightJobId };
  return { action: "lost" };
}

export function isActiveJobStatus(status: string | null | undefined): boolean {
  return status === "running" || status === "committing";
}

export function isTerminalJobStatus(status: string): boolean {
  return status === "committed" || status === "failed" || status === "cancelled";
}

export function shouldSchedulePoll(visible: boolean, status: string | null): boolean {
  return visible && (status === null || isActiveJobStatus(status));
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

export interface ElapsedJobInfo {
  status: string;
  startedAt: string;
  elapsedMs: number;
}

export function elapsedMsForJob(job: ElapsedJobInfo, nowMs: number, syncedAtMs: number | null): number {
  const base = Number.isFinite(job.elapsedMs) ? Math.max(0, Math.floor(job.elapsedMs)) : 0;
  if (!isActiveJobStatus(job.status)) return base;
  if (syncedAtMs !== null && Number.isFinite(syncedAtMs) && Number.isFinite(nowMs)) {
    return Math.max(0, Math.floor(base + Math.max(0, nowMs - syncedAtMs)));
  }
  const startedMs = Date.parse(job.startedAt);
  if (Number.isFinite(startedMs) && Number.isFinite(nowMs)) {
    return Math.max(0, Math.floor(nowMs - startedMs));
  }
  return base;
}

export function formatElapsedTime(ms: number): string {
  const safe = Number.isFinite(ms) && ms > 0 ? Math.floor(ms) : 0;
  const totalSeconds = Math.floor(safe / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const pad = (value: number) => String(value).padStart(2, "0");
  if (hours > 0) return `${hours}:${pad(minutes)}:${pad(seconds)}`;
  return `${minutes}:${pad(seconds)}`;
}

export const CAMPAIGN_STATES = ["draft", "active", "running", "invalid", "unsupported"] as const;
export type CampaignState = (typeof CAMPAIGN_STATES)[number];

export function campaignStateLabel(state: string): string {
  if (state === "draft") return "Draft";
  if (state === "active") return "Active";
  if (state === "running") return "Opening in progress";
  if (state === "invalid") return "Stored data is not valid";
  if (state === "unsupported") return "Newer version, read only";
  return "Unknown";
}

export interface CampaignRowAction {
  label: "Resume setup" | "Continue";
  screen: "setup" | "play";
}

export function campaignRowAction(state: string): CampaignRowAction | null {
  if (state === "draft") return { label: "Resume setup", screen: "setup" };
  if (state === "active" || state === "running") return { label: "Continue", screen: "play" };
  return null;
}

const FIELD_LABELS: Record<string, string> = {
  title: "Title",
  premise: "Premise",
  tone: "Tone",
  writingDirections: "Writing directions",
  playerName: "Player name",
  playerDescription: "Player description",
  contentSetting: "Content setting",
  contentLimits: "Content limits",
  narratorConnectionId: "Narrator connection",
  expectedRevision: "Revision",
  id: "Campaign ID",
  campaignId: "Campaign",
  requestId: "Request",
  expectedHeadRequestId: "Expected head request",
  turnId: "Turn",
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
  if (code === "changes.empty") return "Change at least one field before saving.";
  if (code === "invalid_input") return `${label} is not valid.`;
  if (code === "unknown_key") return `Unknown field: ${clipText(issue.path || label, 60)}.`;
  if (code.endsWith(".required") || code === "required") return `${label} is required.`;
  if (code.endsWith(".too_long")) return `${label} is too long.`;
  if (code.endsWith(".type") || code === "type") return `${label} must have the right type.`;
  if (code.endsWith(".invalid") || code === "invalid") return `${label} is not valid.`;
  return `${label} is not valid (${clipText(code, 60)}).`;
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
