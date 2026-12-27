import {
  bookmarkMatchesDesired,
  feedbackEqualsDesired,
  mergeTurnBookmark,
  mergeTurnFeedback,
  type FeedbackRating,
  type TurnBookmark,
  type TurnFeedback,
} from "../core/annotations.ts";
import { canonicalJsonLength, codePointsAtMost } from "../core/canonical.ts";
import { isValidCampaignId, type Campaign } from "../core/campaign.ts";
import { ROUTE_ERROR_CODES } from "../core/codes.ts";
import { isValidTurnId } from "../core/ids.ts";
import { isPositiveInteger, type ValidationIssue } from "../core/issues.ts";
import { TURN_ANNOTATION_LIMITS } from "../core/limits.ts";
import type { Progress } from "../core/progress.ts";
import type { TurnDocument } from "../core/turn.ts";
import {
  bodyTooLarge,
  invalidInput,
  issue,
  jsonByteLength,
  plainBodyValidator,
  unsupportedCampaign,
  type RouteResult,
} from "./http.ts";
import type { CapabilityDocumentRecord } from "./host-types.ts";
import type { CampaignQueue } from "./queue.ts";
import type { TavolaDocumentStore } from "./store.ts";

// Request JSON body byte cap for feedback writes. A 500-code-point note takes
// at most 2,000 UTF-8 bytes, so 16 KiB leaves generous JSON overhead room.
export const FEEDBACK_BODY_MAX_BYTES = 16 * 1024;

const FEEDBACK_BODY_KEYS = ["rating", "note", "expectedFeedbackRevision"] as const;
const BOOKMARK_BODY_KEYS = ["marked", "expectedBookmarkRevision"] as const;
export const BOOKMARK_BODY_MAX_BYTES = FEEDBACK_BODY_MAX_BYTES;
const CAS_ATTEMPTS_MAX = 3;

export interface TurnFeedbackHost {
  store: TavolaDocumentStore;
  queue: CampaignQueue;
  nowIso: () => string;
  // Loads the campaign for a read or write and runs first-touch recovery.
  // Returns a ready route result to send instead when the campaign cannot
  // serve the request.
  loadCampaign: (
    campaignId: string,
  ) => Promise<{ ok: true; campaign: Campaign } | { ok: false; result: RouteResult }>;
}

interface FeedbackPatchBody {
  rating: FeedbackRating | null;
  note: string | null;
  expectedFeedbackRevision: number | null;
}

type ParamsRead = { ok: true; campaignId: string; turnId: string } | { ok: false; issues: ValidationIssue[] };

function validateParams(campaignId: unknown, turnId: unknown): ParamsRead {
  const issues: ValidationIssue[] = [];
  if (typeof campaignId !== "string" || !isValidCampaignId(campaignId)) {
    issues.push(issue("id", "id.invalid"));
  }
  if (!isValidTurnId(turnId)) issues.push(issue("turnId", "turnId.invalid"));
  if (issues.length > 0) return { ok: false, issues };
  return { ok: true, campaignId: campaignId as string, turnId: turnId as string };
}

function validatePatchBody(
  body: unknown,
): { ok: true; value: FeedbackPatchBody } | { ok: false; issues: ValidationIssue[] } {
  const checked = plainBodyValidator(body, FEEDBACK_BODY_KEYS);
  if (!checked.ok) return { ok: false, issues: checked.issues };
  const issues = checked.issues;
  const input = checked.body;
  if (!Object.prototype.hasOwnProperty.call(input, "rating")) {
    issues.push(issue("rating", "rating.required"));
  } else if (input.rating !== null && input.rating !== "up" && input.rating !== "down") {
    issues.push(issue("rating", "rating.invalid"));
  }
  let note: string | null = null;
  if (!Object.prototype.hasOwnProperty.call(input, "note")) {
    issues.push(issue("note", "note.required"));
  } else if (input.note !== null) {
    if (typeof input.note !== "string") {
      issues.push(issue("note", "note.type"));
    } else {
      // Outer ends are normalized. Internal whitespace and line breaks stay.
      const trimmed = input.note.trim();
      if (trimmed.length === 0) {
        issues.push(issue("note", "note.empty"));
      } else if (!codePointsAtMost(trimmed, TURN_ANNOTATION_LIMITS.noteCodePointsMax)) {
        issues.push(issue("note", "note.too_long"));
      } else {
        note = trimmed;
      }
    }
  }
  let expectedFeedbackRevision: number | null = null;
  if (!Object.prototype.hasOwnProperty.call(input, "expectedFeedbackRevision")) {
    issues.push(issue("expectedFeedbackRevision", "expectedFeedbackRevision.required"));
  } else if (input.expectedFeedbackRevision !== null) {
    if (!isPositiveInteger(input.expectedFeedbackRevision)) {
      issues.push(issue("expectedFeedbackRevision", "expectedFeedbackRevision.invalid"));
    } else {
      expectedFeedbackRevision = input.expectedFeedbackRevision;
    }
  }
  if (issues.length > 0) return { ok: false, issues };
  return {
    ok: true,
    value: {
      rating: input.rating as FeedbackRating | null,
      note,
      expectedFeedbackRevision,
    },
  };
}

function notFoundResult(): RouteResult {
  return {
    status: 404,
    body: { error: ROUTE_ERROR_CODES.notFound, message: "Turn not found." },
  };
}

// A stale revision returns the current public feedback so the client can
// recover without a second read. The client can also fall back to a fresh
// GET, which never starts model work.
function conflictResult(feedback: TurnFeedback | null): RouteResult {
  return {
    status: 409,
    body: {
      error: ROUTE_ERROR_CODES.conflict,
      feedback,
      message: "The feedback changed elsewhere. Reload it and try again.",
    },
  };
}

function annotationsFullResult(): RouteResult {
  return {
    status: 409,
    body: {
      error: ROUTE_ERROR_CODES.annotationsFull,
      message:
        "There is no room for more notes and speaker labels on this campaign. Delete an old note to make space.",
    },
  };
}

type TargetRead =
  | { ok: true; progress: Progress; progressRecord: CapabilityDocumentRecord; turn: TurnDocument }
  | { ok: false; result: RouteResult };

// The target Turn must be indexed, loadable, and owned by the campaign. There
// is no head guard: an immutable Turn off the active path can be annotated.
async function readTargetTurn(
  host: TurnFeedbackHost,
  campaignId: string,
  turnId: string,
): Promise<TargetRead> {
  const progressRead = await host.store.readProgress(campaignId);
  if (!progressRead.ok) return { ok: false, result: unsupportedCampaign(progressRead.reason) };
  if (!progressRead.progress || !progressRead.record) {
    return { ok: false, result: notFoundResult() };
  }
  const node = progressRead.progress.nodes.find((entry) => entry.turnId === turnId);
  if (!node) return { ok: false, result: notFoundResult() };
  const turnRead = await host.store.readTurn(turnId);
  if (!turnRead.ok) {
    if (turnRead.reason === "not_found") return { ok: false, result: notFoundResult() };
    return { ok: false, result: unsupportedCampaign(turnRead.reason) };
  }
  if (turnRead.turn.campaignId !== campaignId) {
    return { ok: false, result: notFoundResult() };
  }
  return {
    ok: true,
    progress: progressRead.progress,
    progressRecord: progressRead.record,
    turn: turnRead.turn,
  };
}

export async function getTurnFeedback(
  host: TurnFeedbackHost,
  campaignId: unknown,
  turnId: unknown,
): Promise<RouteResult> {
  const params = validateParams(campaignId, turnId);
  if (!params.ok) return invalidInput(params.issues);
  return host.queue.run(params.campaignId, async () => {
    const loaded = await host.loadCampaign(params.campaignId);
    if (!loaded.ok) return loaded.result;
    const target = await readTargetTurn(host, params.campaignId, params.turnId);
    if (!target.ok) return target.result;
    const record = target.progress.turnAnnotations.find((entry) => entry.turnId === params.turnId);
    return { status: 200, body: { feedback: record?.feedback ?? null } };
  });
}

export async function patchTurnFeedback(
  host: TurnFeedbackHost,
  campaignId: unknown,
  turnId: unknown,
  body: unknown,
): Promise<RouteResult> {
  const params = validateParams(campaignId, turnId);
  if (!params.ok) return invalidInput(params.issues);
  if (jsonByteLength(body) > FEEDBACK_BODY_MAX_BYTES) return bodyTooLarge();
  const validated = validatePatchBody(body);
  if (!validated.ok) return invalidInput(validated.issues);
  const desired = { rating: validated.value.rating, note: validated.value.note };
  const expectedFeedbackRevision = validated.value.expectedFeedbackRevision;
  return host.queue.run(params.campaignId, async () => {
    const loaded = await host.loadCampaign(params.campaignId);
    if (!loaded.ok) return loaded.result;
    const target = await readTargetTurn(host, params.campaignId, params.turnId);
    if (!target.ok) return target.result;
    for (let attempt = 0; attempt < CAS_ATTEMPTS_MAX; attempt += 1) {
      const progressRead = await host.store.readProgress(params.campaignId);
      if (!progressRead.ok) return unsupportedCampaign(progressRead.reason);
      if (!progressRead.progress || !progressRead.record) return notFoundResult();
      const progress = progressRead.progress;
      const node = progress.nodes.find((entry) => entry.turnId === params.turnId);
      if (!node) return notFoundResult();
      const record = progress.turnAnnotations.find((entry) => entry.turnId === params.turnId);
      const stored = record?.feedback ?? null;
      // The idempotent desired-value check runs before the revision guard, so
      // a retry after a lost response succeeds without another write. A clear
      // request against absent feedback is already in the desired state.
      if (feedbackEqualsDesired(stored, desired)) {
        return { status: 200, body: { feedback: stored } };
      }
      const currentToken = stored === null ? null : stored.feedbackRevision;
      if (expectedFeedbackRevision !== currentToken) {
        return conflictResult(stored);
      }
      const nextFeedback: TurnFeedback | null =
        desired.rating === null && desired.note === null
          ? null
          : {
              rating: desired.rating,
              note: desired.note,
              feedbackRevision: stored === null ? 1 : stored.feedbackRevision + 1,
            };
      const nextAnnotations = mergeTurnFeedback(progress.turnAnnotations, params.turnId, nextFeedback);
      const length = canonicalJsonLength(nextAnnotations);
      if (
        length === null ||
        length > TURN_ANNOTATION_LIMITS.charactersMax ||
        nextAnnotations.length > progress.nodes.length
      ) {
        return annotationsFullResult();
      }
      let saved: CapabilityDocumentRecord | null = null;
      try {
        saved = await host.store.updateProgress(
          { ...progress, turnAnnotations: nextAnnotations },
          progressRead.record.revision,
          host.nowIso(),
        );
      } catch {
        // The write may have landed before the throw. Re-read and recognize a
        // landed desired value so a retry never increments the revision twice.
        const reread = await host.store.readProgress(params.campaignId);
        if (reread.ok && reread.progress) {
          const landed =
            reread.progress.turnAnnotations.find((entry) => entry.turnId === params.turnId)?.feedback ?? null;
          if (feedbackEqualsDesired(landed, desired)) {
            return { status: 200, body: { feedback: landed } };
          }
        }
        return {
          status: 500,
          body: {
            error: ROUTE_ERROR_CODES.internal,
            message: "The feedback was not saved. Try again.",
          },
        };
      }
      if (saved) {
        return { status: 200, body: { feedback: nextFeedback } };
      }
      // Document CAS miss: loop with a fresh read and re-merge only the
      // feedback part. Concurrent different-Turn, speaker, or bookmark writes merge.
    }
    return {
      status: 409,
      body: {
        error: ROUTE_ERROR_CODES.conflict,
        message: "The campaign changed. Try again.",
      },
    };
  });
}

interface BookmarkPatchBody {
  marked: boolean;
  expectedBookmarkRevision: number | null;
}

function validateBookmarkBody(
  body: unknown,
): { ok: true; value: BookmarkPatchBody } | { ok: false; issues: ValidationIssue[] } {
  const checked = plainBodyValidator(body, BOOKMARK_BODY_KEYS);
  if (!checked.ok) return { ok: false, issues: checked.issues };
  const issues = checked.issues;
  const input = checked.body;
  if (!Object.prototype.hasOwnProperty.call(input, "marked")) {
    issues.push(issue("marked", "marked.required"));
  } else if (typeof input.marked !== "boolean") {
    issues.push(issue("marked", "marked.invalid"));
  }
  let expectedBookmarkRevision: number | null = null;
  if (!Object.prototype.hasOwnProperty.call(input, "expectedBookmarkRevision")) {
    issues.push(issue("expectedBookmarkRevision", "expectedBookmarkRevision.required"));
  } else if (input.expectedBookmarkRevision !== null) {
    if (!isPositiveInteger(input.expectedBookmarkRevision)) {
      issues.push(issue("expectedBookmarkRevision", "expectedBookmarkRevision.invalid"));
    } else {
      expectedBookmarkRevision = input.expectedBookmarkRevision;
    }
  }
  if (issues.length > 0) return { ok: false, issues };
  return {
    ok: true,
    value: { marked: input.marked as boolean, expectedBookmarkRevision },
  };
}

function bookmarkConflictResult(bookmark: TurnBookmark | null): RouteResult {
  return {
    status: 409,
    body: {
      error: ROUTE_ERROR_CODES.conflict,
      bookmark,
      message: "The bookmark changed elsewhere. Reload it and try again.",
    },
  };
}

export async function getTurnBookmark(
  host: TurnFeedbackHost,
  campaignId: unknown,
  turnId: unknown,
): Promise<RouteResult> {
  const params = validateParams(campaignId, turnId);
  if (!params.ok) return invalidInput(params.issues);
  return host.queue.run(params.campaignId, async () => {
    const loaded = await host.loadCampaign(params.campaignId);
    if (!loaded.ok) return loaded.result;
    const target = await readTargetTurn(host, params.campaignId, params.turnId);
    if (!target.ok) return target.result;
    const record = target.progress.turnAnnotations.find((entry) => entry.turnId === params.turnId);
    return { status: 200, body: { bookmark: record?.bookmark ?? null } };
  });
}

export async function patchTurnBookmark(
  host: TurnFeedbackHost,
  campaignId: unknown,
  turnId: unknown,
  body: unknown,
): Promise<RouteResult> {
  const params = validateParams(campaignId, turnId);
  if (!params.ok) return invalidInput(params.issues);
  if (jsonByteLength(body) > BOOKMARK_BODY_MAX_BYTES) return bodyTooLarge();
  const validated = validateBookmarkBody(body);
  if (!validated.ok) return invalidInput(validated.issues);
  const marked = validated.value.marked;
  const expectedBookmarkRevision = validated.value.expectedBookmarkRevision;
  return host.queue.run(params.campaignId, async () => {
    const loaded = await host.loadCampaign(params.campaignId);
    if (!loaded.ok) return loaded.result;
    const target = await readTargetTurn(host, params.campaignId, params.turnId);
    if (!target.ok) return target.result;
    let lastStored: TurnBookmark | null = null;
    for (let attempt = 0; attempt < CAS_ATTEMPTS_MAX; attempt += 1) {
      const progressRead = await host.store.readProgress(params.campaignId);
      if (!progressRead.ok) return unsupportedCampaign(progressRead.reason);
      if (!progressRead.progress || !progressRead.record) return notFoundResult();
      const progress = progressRead.progress;
      const record = progress.turnAnnotations.find((entry) => entry.turnId === params.turnId);
      const stored = record?.bookmark ?? null;
      lastStored = stored;
      // Same-value no-op runs before the revision guard and never writes.
      if (bookmarkMatchesDesired(stored, marked)) {
        return { status: 200, body: { bookmark: stored } };
      }
      const currentToken = stored === null ? null : stored.revision;
      if (expectedBookmarkRevision !== currentToken) {
        return bookmarkConflictResult(stored);
      }
      const nextBookmark: TurnBookmark | null = marked
        ? {
            revision: stored === null ? 1 : stored.revision + 1,
            markedAt: host.nowIso(),
          }
        : null;
      const nextAnnotations = mergeTurnBookmark(progress.turnAnnotations, params.turnId, nextBookmark);
      const length = canonicalJsonLength(nextAnnotations);
      if (
        length === null ||
        length > TURN_ANNOTATION_LIMITS.charactersMax ||
        nextAnnotations.length > progress.nodes.length
      ) {
        return annotationsFullResult();
      }
      let saved: CapabilityDocumentRecord | null = null;
      try {
        saved = await host.store.updateProgress(
          { ...progress, turnAnnotations: nextAnnotations },
          progressRead.record.revision,
          host.nowIso(),
        );
      } catch {
        const reread = await host.store.readProgress(params.campaignId);
        if (reread.ok && reread.progress) {
          const landed =
            reread.progress.turnAnnotations.find((entry) => entry.turnId === params.turnId)?.bookmark ?? null;
          if (bookmarkMatchesDesired(landed, marked)) {
            return { status: 200, body: { bookmark: landed } };
          }
        }
        return {
          status: 500,
          body: {
            error: ROUTE_ERROR_CODES.internal,
            message: "The bookmark was not saved. Try again.",
          },
        };
      }
      if (saved) {
        return { status: 200, body: { bookmark: nextBookmark } };
      }
    }
    return bookmarkConflictResult(lastStored);
  });
}
