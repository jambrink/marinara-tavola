import { codePointsAtMost } from "./canonical.ts";
import { validateTurnAnnotations, type TurnAnnotation } from "./annotations.ts";
import {
  errorLimitOf,
  isBoundedValidation,
  isPlainObject,
  issue,
  isIntegerInRange,
  pushValidationIssues,
  unknownKeys,
  type ValidationIssue,
  type ValidationOptions,
} from "./issues.ts";
import { isValidCampaignDocumentId, isValidLineId, isValidTurnId } from "./ids.ts";
import { PROBE_LIMITS, RNG_KEY_PATTERN, SAFE_REQUEST_ID_PATTERN, SHA256_HEX_PATTERN } from "./limits.ts";
import { CHECK_ID_PATTERN } from "./check.ts";
import { SAVE_VERSION } from "./save-version.ts";
import { TURN_KINDS, type TurnDocument, type TurnKind } from "./turn.ts";

export const PROGRESS_SCHEMA_VERSION = SAVE_VERSION;
export const PROGRESS_DOCUMENT_KIND = "progress";

export const PROGRESS_LIMITS = Object.freeze({
  interruptedMax: 16,
  lostTurnIdsMax: 64,
  linesMax: 32,
  lineNameCodePointsMax: 80,
});

export const OPENING_FAILURE_LIMITS = Object.freeze({
  codeMax: 80,
  messageMax: 300,
});

export interface ProgressOpeningFailure {
  code: string;
  message: string;
  at: string;
}

export function openingFailureRecord(code: string, message: string, at: string): ProgressOpeningFailure {
  return {
    code: code.slice(0, OPENING_FAILURE_LIMITS.codeMax) || "error",
    message: message.slice(0, OPENING_FAILURE_LIMITS.messageMax) || "The opening did not finish.",
    at,
  };
}

export interface ProgressLine {
  id: string;
  name: string;
  forkTurnId: string;
  tipTurnId: string;
}

export interface ProgressNode {
  turnId: string;
  parentId: string | null;
  kind: TurnKind;
  requestId: string;
  requestHash: string;
  versionKey: string;
  storyPoint: number;
  recap: string;
  createdAt: string;
  schemaVersion: number;
  rulesVersion: number;
  offeredCheckId: string | null;
  revealedCheckId: string | null;
  chapterEnd: number | null;
  lost?: true;
}

// The Progress node for a validated Turn. Every field is taken from the stored
// document, so the node and the Turn cannot drift apart.
export function progressNodeFromTurn(turn: TurnDocument): ProgressNode {
  const offeredCheckId =
    turn.kind === "act" && turn.response.check !== undefined && turn.stateAfter.pendingCheck !== null
      ? turn.stateAfter.pendingCheck.id
      : null;
  const revealedCheckId = turn.kind === "roll" && turn.roll !== null ? turn.roll.checkId : null;
  return {
    turnId: turn.id,
    parentId: turn.parentId,
    kind: turn.kind,
    requestId: turn.requestId,
    requestHash: turn.requestHash,
    versionKey: turn.stateAfter.rngKey,
    storyPoint: turn.storyPoint,
    recap: turn.response.recap,
    createdAt: turn.createdAt,
    schemaVersion: SAVE_VERSION,
    rulesVersion: turn.rulesVersion,
    offeredCheckId,
    revealedCheckId,
    chapterEnd: turn.chapterEnd,
  };
}

export interface ProgressInflight {
  requestId: string;
  requestHash: string;
  turnId: string;
  kind: TurnKind;
  parentId: string | null;
  guardHeadTurnId: string | null;
  regenerateTargetId: string | null;
  startedAt: string;
}

export interface ProgressInterruptedEntry {
  requestId: string;
  requestHash: string;
  at: string;
}

export interface ProgressTurnLost {
  at: string;
  lostTurnIds: string[];
}

export interface Progress {
  schemaVersion: typeof PROGRESS_SCHEMA_VERSION;
  campaignId: string;
  headTurnId: string | null;
  nodes: ProgressNode[];
  inflight: ProgressInflight | null;
  interrupted: ProgressInterruptedEntry[];
  turnLost: ProgressTurnLost | null;
  turnAnnotations: TurnAnnotation[];
  lines: ProgressLine[];
  activeLineId: string | null;
  openingFailure?: ProgressOpeningFailure;
}

export type ProgressValidationResult =
  { ok: true; value: Progress } | { ok: false; errors: ValidationIssue[] };

export type ProgressReadResult =
  | { ok: true; progress: Progress }
  | { ok: false; kind: "older" | "newer"; schemaVersion: number }
  | { ok: false; kind: "invalid"; errors: ValidationIssue[] };

export interface ProgressValidationOptions extends ValidationOptions {}

const PROGRESS_KEYS = [
  "schemaVersion",
  "campaignId",
  "headTurnId",
  "nodes",
  "inflight",
  "interrupted",
  "turnLost",
  "turnAnnotations",
  "lines",
  "activeLineId",
  "openingFailure",
] as const;
const OPENING_FAILURE_KEYS = ["code", "message", "at"] as const;
const LINE_KEYS = ["id", "name", "forkTurnId", "tipTurnId"] as const;
const NODE_KEYS = [
  "turnId",
  "parentId",
  "kind",
  "requestId",
  "requestHash",
  "versionKey",
  "storyPoint",
  "recap",
  "createdAt",
  "schemaVersion",
  "rulesVersion",
  "offeredCheckId",
  "revealedCheckId",
  "chapterEnd",
  "lost",
] as const;
const INFLIGHT_KEYS = [
  "requestId",
  "requestHash",
  "turnId",
  "kind",
  "parentId",
  "guardHeadTurnId",
  "regenerateTargetId",
  "startedAt",
] as const;
const INTERRUPTED_KEYS = ["requestId", "requestHash", "at"] as const;
const TURN_LOST_KEYS = ["at", "lostTurnIds"] as const;

function checkTimestamp(value: unknown, path: string, errors: ValidationIssue[]) {
  if (typeof value !== "string" || Number.isNaN(Date.parse(value))) {
    errors.push(issue(path, "timestamp.invalid", "Timestamp must be an ISO date string."));
  }
}

function checkRequestId(value: unknown, path: string, errors: ValidationIssue[]) {
  if (typeof value !== "string" || !SAFE_REQUEST_ID_PATTERN.test(value)) {
    errors.push(issue(path, "requestId.invalid", "Request id must use 1 to 80 safe characters."));
  }
}

function checkRequestHash(value: unknown, path: string, errors: ValidationIssue[]) {
  if (typeof value !== "string" || !SHA256_HEX_PATTERN.test(value)) {
    errors.push(issue(path, "requestHash.invalid", "Request hash must be 64 lowercase hex characters."));
  }
}

function checkRecap(value: unknown, path: string, errors: ValidationIssue[]) {
  if (typeof value !== "string" || !codePointsAtMost(value, PROBE_LIMITS.recapMax)) {
    errors.push(issue(path, "recap.invalid", "Recap must be a string of at most 300 code points."));
  }
}

export function validateProgressDocument(
  input: unknown,
  options: ProgressValidationOptions = {},
): ProgressValidationResult {
  const errorLimit = errorLimitOf(options);
  const bounded = isBoundedValidation(options);
  if (errorLimit <= 0) return { ok: false, errors: [] };
  if (!isPlainObject(input)) {
    return { ok: false, errors: [issue("", "progress.type", "Progress must be an object.")] };
  }
  const errors: ValidationIssue[] = unknownKeys(input, PROGRESS_KEYS, "", errorLimit);
  const pushError = (entry: ValidationIssue) => {
    if (errors.length < errorLimit) errors.push(entry);
  };
  if (input.schemaVersion !== PROGRESS_SCHEMA_VERSION) {
    pushError(issue("schemaVersion", "schemaVersion.invalid", `Schema version must be ${SAVE_VERSION}.`));
  }
  if (!isValidCampaignDocumentId(input.campaignId)) {
    pushError(issue("campaignId", "campaignId.invalid", "Campaign id is not valid."));
  }
  if (input.headTurnId !== null && !isValidTurnId(input.headTurnId)) {
    pushError(issue("headTurnId", "headTurnId.invalid", "Head turn id must be null or a turn id."));
  }

  const nodes: ProgressNode[] = [];
  const nodeIds = new Set<string>();
  const nodeRequestIds = new Set<string>();
  if (!Array.isArray(input.nodes)) {
    pushError(issue("nodes", "nodes.type", "Nodes must be an array."));
  } else {
    for (let index = 0; index < input.nodes.length && errors.length < errorLimit; index += 1) {
      const raw = input.nodes[index];
      const path = `nodes[${index}]`;
      if (!isPlainObject(raw)) {
        errors.push(issue(path, "node.type", "A node must be an object."));
        continue;
      }
      const recordErrors: ValidationIssue[] = unknownKeys(
        raw,
        NODE_KEYS,
        path,
        Math.max(0, errorLimit - errors.length),
      );
      if (!isValidTurnId(raw.turnId)) {
        recordErrors.push(issue(`${path}.turnId`, "turnId.invalid", "Turn id is not valid."));
      } else if (nodeIds.has(raw.turnId)) {
        recordErrors.push(issue(`${path}.turnId`, "node.duplicate", "Turn id is indexed twice."));
      }
      if (raw.parentId !== null && !isValidTurnId(raw.parentId)) {
        recordErrors.push(
          issue(`${path}.parentId`, "parentId.invalid", "Parent id must be null or a turn id."),
        );
      }
      if (typeof raw.kind !== "string" || !(TURN_KINDS as readonly string[]).includes(raw.kind)) {
        recordErrors.push(issue(`${path}.kind`, "kind.invalid", "Node kind is not valid."));
      }
      if (raw.kind === "opening" && raw.parentId !== null) {
        recordErrors.push(
          issue(`${path}.parentId`, "parentId.root", "An opening node must have a null parent."),
        );
      }
      if (
        (raw.kind === "act" || raw.kind === "correction" || raw.kind === "roll" || raw.kind === "back_off") &&
        (raw.parentId === null || !isValidTurnId(raw.parentId))
      ) {
        recordErrors.push(
          issue(`${path}.parentId`, "parentId.invalid", "A non-opening node needs a parent turn id."),
        );
      }
      checkRequestId(raw.requestId, `${path}.requestId`, recordErrors);
      if (typeof raw.requestId === "string" && nodeRequestIds.has(raw.requestId)) {
        recordErrors.push(
          issue(`${path}.requestId`, "node.request_duplicate", "Request id is indexed twice."),
        );
      }
      checkRequestHash(raw.requestHash, `${path}.requestHash`, recordErrors);
      if (typeof raw.versionKey !== "string" || !RNG_KEY_PATTERN.test(raw.versionKey)) {
        recordErrors.push(
          issue(`${path}.versionKey`, "versionKey.invalid", "Version key must be 32 hex chars."),
        );
      }
      if (!isIntegerInRange(raw.storyPoint, 1, 1_000_000_000)) {
        recordErrors.push(issue(`${path}.storyPoint`, "storyPoint.invalid", "Story point must be positive."));
      }
      checkRecap(raw.recap, `${path}.recap`, recordErrors);
      checkTimestamp(raw.createdAt, `${path}.createdAt`, recordErrors);
      if (raw.schemaVersion !== SAVE_VERSION) {
        recordErrors.push(
          issue(
            `${path}.schemaVersion`,
            "schemaVersion.invalid",
            `Node schema version must be ${SAVE_VERSION}.`,
          ),
        );
      }
      if (raw.rulesVersion !== SAVE_VERSION) {
        recordErrors.push(
          issue(`${path}.rulesVersion`, "rulesVersion.invalid", `Rules version must be ${SAVE_VERSION}.`),
        );
      }
      for (const key of ["offeredCheckId", "revealedCheckId"] as const) {
        const value = raw[key];
        if (
          value !== undefined &&
          value !== null &&
          (typeof value !== "string" || !CHECK_ID_PATTERN.test(value))
        ) {
          recordErrors.push(issue(`${path}.${key}`, `${key}.invalid`, `${key} must be null or a check id.`));
        }
      }
      if (
        raw.kind === "roll" &&
        (typeof raw.revealedCheckId !== "string" || !CHECK_ID_PATTERN.test(raw.revealedCheckId))
      ) {
        recordErrors.push(
          issue(
            `${path}.revealedCheckId`,
            "revealedCheckId.invalid",
            "A roll node must name the revealed check id.",
          ),
        );
      }
      if (raw.kind === "back_off" && raw.revealedCheckId !== undefined && raw.revealedCheckId !== null) {
        recordErrors.push(
          issue(
            `${path}.revealedCheckId`,
            "revealedCheckId.invalid",
            "A back off node does not reveal a check id.",
          ),
        );
      }
      if (raw.chapterEnd !== null && !isIntegerInRange(raw.chapterEnd, 1, 1_000_000_000)) {
        recordErrors.push(
          issue(
            `${path}.chapterEnd`,
            "chapterEnd.invalid",
            "Chapter end must be null or a positive integer.",
          ),
        );
      }
      if (raw.lost !== undefined && raw.lost !== true) {
        recordErrors.push(issue(`${path}.lost`, "lost.invalid", "Lost marker must be true when present."));
      }
      if (recordErrors.length === 0) {
        nodes.push({
          turnId: raw.turnId as string,
          parentId: raw.parentId as string | null,
          kind: raw.kind as TurnKind,
          requestId: raw.requestId as string,
          requestHash: raw.requestHash as string,
          versionKey: raw.versionKey as string,
          storyPoint: raw.storyPoint as number,
          recap: raw.recap as string,
          createdAt: raw.createdAt as string,
          schemaVersion: raw.schemaVersion as number,
          rulesVersion: raw.rulesVersion as number,
          offeredCheckId: (raw.offeredCheckId as string | null | undefined) ?? null,
          revealedCheckId: (raw.revealedCheckId as string | null | undefined) ?? null,
          chapterEnd: (raw.chapterEnd as number | null | undefined) ?? null,
          ...(raw.lost === true ? { lost: true as const } : {}),
        });
        nodeIds.add(raw.turnId as string);
        if (typeof raw.requestId === "string") nodeRequestIds.add(raw.requestId);
      }
      for (const entry of recordErrors) {
        if (errors.length >= errorLimit) break;
        errors.push(entry);
      }
    }
    if (errors.length < errorLimit) {
      for (const node of nodes) {
        if (errors.length >= errorLimit) break;
        if (node.parentId !== null && !nodeIds.has(node.parentId)) {
          errors.push(
            issue(`nodes.${node.turnId}.parentId`, "parentId.unknown", "Parent node is not indexed."),
          );
        }
      }
    }
    // Reject parent cycles so every recovery and list walk terminates. The
    // check runs an iterative child-count peel over the parent-pointer graph:
    // O(N) time and space with no recursion, so deep chains cannot overflow
    // the stack. It runs for every caller, bounded or not, and only when node
    // parsing finished without errors, so every parent id is known here.
    if (errors.length === 0 && nodes.length > 0) {
      const parentById = new Map<string, string | null>();
      const childCount = new Map<string, number>();
      for (const node of nodes) {
        parentById.set(node.turnId, node.parentId);
        if (node.parentId !== null) {
          childCount.set(node.parentId, (childCount.get(node.parentId) ?? 0) + 1);
        }
      }
      const queue: string[] = [];
      for (const node of nodes) {
        if ((childCount.get(node.turnId) ?? 0) === 0) queue.push(node.turnId);
      }
      let peeled = 0;
      for (let head = 0; head < queue.length; head += 1) {
        const turnId = queue[head];
        if (turnId === undefined) break;
        peeled += 1;
        const parentId = parentById.get(turnId) ?? null;
        if (parentId !== null) {
          const remaining = (childCount.get(parentId) ?? 0) - 1;
          childCount.set(parentId, remaining);
          if (remaining === 0) queue.push(parentId);
        }
      }
      if (peeled < nodes.length) {
        errors.push(issue("nodes", "parentId.cycle", "Parent links must not form a cycle."));
      }
    }
  }

  // The shared annotation collection is required. A missing or non-array
  // field is invalid and is never defaulted to an empty list.
  let turnAnnotations: TurnAnnotation[] = [];
  if (errors.length < errorLimit) {
    const annotationsResult = validateTurnAnnotations(
      input.turnAnnotations,
      Array.isArray(input.nodes) ? input.nodes.length : 0,
      "turnAnnotations",
      { errorLimit: errorLimit - errors.length },
    );
    if (annotationsResult.ok) {
      turnAnnotations = annotationsResult.value;
    } else {
      pushValidationIssues(errors, annotationsResult.errors, errorLimit);
    }
  }

  if (
    errors.length < errorLimit &&
    input.headTurnId !== null &&
    typeof input.headTurnId === "string" &&
    !nodeIds.has(input.headTurnId)
  ) {
    errors.push(issue("headTurnId", "headTurnId.unknown", "Head turn must be indexed in nodes."));
  }

  const lines: ProgressLine[] = [];
  const lineIds = new Set<string>();
  if (errors.length < errorLimit) {
    if (!Array.isArray(input.lines)) {
      errors.push(issue("lines", "lines.type", "Lines must be an array."));
    } else {
      if (input.lines.length > PROGRESS_LIMITS.linesMax) {
        errors.push(issue("lines", "lines.too_long", "Lines must hold at most 32 entries."));
      }
      for (let index = 0; index < input.lines.length && errors.length < errorLimit; index += 1) {
        const raw = input.lines[index];
        const path = `lines[${index}]`;
        if (!isPlainObject(raw)) {
          errors.push(issue(path, "line.type", "A line must be an object."));
          continue;
        }
        const recordErrors: ValidationIssue[] = unknownKeys(
          raw,
          LINE_KEYS,
          path,
          Math.max(0, errorLimit - errors.length),
        );
        if (!isValidLineId(raw.id)) {
          recordErrors.push(issue(`${path}.id`, "line.id.invalid", "Line id must be a UUID."));
        } else if (lineIds.has(raw.id)) {
          recordErrors.push(issue(`${path}.id`, "line.id.duplicate", "Line id is repeated."));
        }
        if (
          typeof raw.name !== "string" ||
          raw.name.trim().length === 0 ||
          !codePointsAtMost(raw.name, PROGRESS_LIMITS.lineNameCodePointsMax)
        ) {
          recordErrors.push(
            issue(
              `${path}.name`,
              "line.name.invalid",
              "Line name must be non-blank text of at most 80 code points.",
            ),
          );
        }
        if (typeof raw.forkTurnId !== "string" || !isValidTurnId(raw.forkTurnId)) {
          recordErrors.push(
            issue(`${path}.forkTurnId`, "line.forkTurnId.invalid", "Fork turn id is invalid."),
          );
        } else if (!nodeIds.has(raw.forkTurnId)) {
          recordErrors.push(
            issue(`${path}.forkTurnId`, "line.forkTurnId.unknown", "Fork turn must be indexed in nodes."),
          );
        }
        if (typeof raw.tipTurnId !== "string" || !isValidTurnId(raw.tipTurnId)) {
          recordErrors.push(issue(`${path}.tipTurnId`, "line.tipTurnId.invalid", "Tip turn id is invalid."));
        } else if (!nodeIds.has(raw.tipTurnId)) {
          recordErrors.push(
            issue(`${path}.tipTurnId`, "line.tipTurnId.unknown", "Tip turn must be indexed in nodes."),
          );
        }
        if (recordErrors.length === 0) {
          lines.push({
            id: raw.id as string,
            name: raw.name as string,
            forkTurnId: raw.forkTurnId as string,
            tipTurnId: raw.tipTurnId as string,
          });
          lineIds.add(raw.id as string);
        }
        for (const entry of recordErrors) {
          if (errors.length >= errorLimit) break;
          errors.push(entry);
        }
      }
      if (errors.length < errorLimit) {
        for (const line of lines) {
          if (errors.length >= errorLimit) break;
          if (!isTurnOnChain(nodes, line.forkTurnId, line.tipTurnId)) {
            errors.push(
              issue(
                `lines.${line.id}.forkTurnId`,
                "line.fork_not_ancestor",
                "Fork turn must be on the tip turn's parent chain.",
              ),
            );
          }
        }
      }
    }
  }

  let activeLineId: string | null = null;
  if (errors.length < errorLimit) {
    if (input.activeLineId === null) {
      activeLineId = null;
    } else if (typeof input.activeLineId === "string") {
      if (!isValidLineId(input.activeLineId) || !lineIds.has(input.activeLineId)) {
        errors.push(
          issue("activeLineId", "activeLineId.unknown", "Active line id must name a stored line or be null."),
        );
      } else {
        activeLineId = input.activeLineId;
      }
    } else {
      errors.push(issue("activeLineId", "activeLineId.invalid", "Active line id must be a string or null."));
    }
  }

  let inflight: ProgressInflight | null = null;
  if (errors.length < errorLimit && input.inflight !== null) {
    if (!isPlainObject(input.inflight)) {
      errors.push(issue("inflight", "inflight.type", "Inflight must be null or an object."));
    } else {
      const raw = input.inflight;
      const recordErrors: ValidationIssue[] = unknownKeys(
        raw,
        INFLIGHT_KEYS,
        "inflight",
        Math.max(0, errorLimit - errors.length),
      );
      checkRequestId(raw.requestId, "inflight.requestId", recordErrors);
      checkRequestHash(raw.requestHash, "inflight.requestHash", recordErrors);
      if (!isValidTurnId(raw.turnId)) {
        recordErrors.push(issue("inflight.turnId", "turnId.invalid", "Turn id is not valid."));
      }
      if (typeof raw.kind !== "string" || !(TURN_KINDS as readonly string[]).includes(raw.kind)) {
        recordErrors.push(issue("inflight.kind", "kind.invalid", "Inflight kind is not valid."));
      }
      if (raw.kind === "opening") {
        if (raw.parentId !== null) {
          recordErrors.push(
            issue("inflight.parentId", "parentId.root", "Opening inflight parent must be null."),
          );
        }
      } else if (
        (raw.kind === "act" || raw.kind === "correction" || raw.kind === "roll" || raw.kind === "back_off") &&
        (raw.parentId === null || !isValidTurnId(raw.parentId))
      ) {
        recordErrors.push(
          issue(
            "inflight.parentId",
            "parentId.invalid",
            "A non-opening inflight marker needs a parent turn id.",
          ),
        );
      }
      if (raw.guardHeadTurnId !== null && !isValidTurnId(raw.guardHeadTurnId)) {
        recordErrors.push(
          issue(
            "inflight.guardHeadTurnId",
            "guardHeadTurnId.invalid",
            "Guard head must be null or a turn id.",
          ),
        );
      }
      if (raw.regenerateTargetId !== null && !isValidTurnId(raw.regenerateTargetId)) {
        recordErrors.push(
          issue(
            "inflight.regenerateTargetId",
            "regenerateTargetId.invalid",
            "Regenerate target must be null or a turn id.",
          ),
        );
      }
      checkTimestamp(raw.startedAt, "inflight.startedAt", recordErrors);
      if (recordErrors.length === 0) {
        inflight = {
          requestId: raw.requestId as string,
          requestHash: raw.requestHash as string,
          turnId: raw.turnId as string,
          kind: raw.kind as TurnKind,
          parentId: raw.parentId as string | null,
          guardHeadTurnId: raw.guardHeadTurnId as string | null,
          regenerateTargetId: (raw.regenerateTargetId as string | null | undefined) ?? null,
          startedAt: raw.startedAt as string,
        };
      }
      for (const entry of recordErrors) {
        if (errors.length >= errorLimit) break;
        errors.push(entry);
      }
    }
  }

  let openingFailure: ProgressOpeningFailure | undefined;
  if (errors.length < errorLimit && input.openingFailure !== undefined && input.openingFailure !== null) {
    if (!isPlainObject(input.openingFailure)) {
      errors.push(issue("openingFailure", "openingFailure.type", "Opening failure must be an object."));
    } else {
      const raw = input.openingFailure;
      const recordErrors: ValidationIssue[] = unknownKeys(
        raw,
        OPENING_FAILURE_KEYS,
        "openingFailure",
        Math.max(0, errorLimit - errors.length),
      );
      if (
        typeof raw.code !== "string" ||
        raw.code.trim().length === 0 ||
        !codePointsAtMost(raw.code, OPENING_FAILURE_LIMITS.codeMax)
      ) {
        recordErrors.push(
          issue(
            "openingFailure.code",
            "openingFailure.code.invalid",
            "Opening failure code must be 1 to 80 characters.",
          ),
        );
      }
      if (
        typeof raw.message !== "string" ||
        raw.message.trim().length === 0 ||
        !codePointsAtMost(raw.message, OPENING_FAILURE_LIMITS.messageMax)
      ) {
        recordErrors.push(
          issue(
            "openingFailure.message",
            "openingFailure.message.invalid",
            "Opening failure message must be 1 to 300 characters.",
          ),
        );
      }
      checkTimestamp(raw.at, "openingFailure.at", recordErrors);
      if (recordErrors.length === 0) {
        openingFailure = {
          code: raw.code as string,
          message: raw.message as string,
          at: raw.at as string,
        };
      }
      for (const entry of recordErrors) {
        if (errors.length >= errorLimit) break;
        errors.push(entry);
      }
    }
  }

  const interrupted: ProgressInterruptedEntry[] = [];
  if (errors.length < errorLimit) {
    if (!Array.isArray(input.interrupted)) {
      errors.push(issue("interrupted", "interrupted.type", "Interrupted list must be an array."));
    } else {
      const overLong = input.interrupted.length > PROGRESS_LIMITS.interruptedMax;
      if (overLong) {
        errors.push(issue("interrupted", "interrupted.too_long", "Interrupted list is too long."));
      }
      if (!bounded || !overLong) {
        for (let index = 0; index < input.interrupted.length && errors.length < errorLimit; index += 1) {
          const raw = input.interrupted[index];
          const path = `interrupted[${index}]`;
          if (!isPlainObject(raw)) {
            errors.push(issue(path, "interrupted.type", "An interrupted entry must be an object."));
            continue;
          }
          const recordErrors: ValidationIssue[] = unknownKeys(
            raw,
            INTERRUPTED_KEYS,
            path,
            Math.max(0, errorLimit - errors.length),
          );
          checkRequestId(raw.requestId, `${path}.requestId`, recordErrors);
          checkRequestHash(raw.requestHash, `${path}.requestHash`, recordErrors);
          checkTimestamp(raw.at, `${path}.at`, recordErrors);
          if (recordErrors.length === 0) {
            interrupted.push({
              requestId: raw.requestId as string,
              requestHash: raw.requestHash as string,
              at: raw.at as string,
            });
          }
          for (const entry of recordErrors) {
            if (errors.length >= errorLimit) break;
            errors.push(entry);
          }
        }
      }
    }
  }

  let turnLost: ProgressTurnLost | null = null;
  if (errors.length < errorLimit && input.turnLost !== null) {
    if (!isPlainObject(input.turnLost)) {
      errors.push(issue("turnLost", "turnLost.type", "Turn-lost notice must be null or an object."));
    } else {
      const raw = input.turnLost;
      const remaining = Math.max(0, errorLimit - errors.length);
      const recordErrors: ValidationIssue[] = [];
      if (remaining > 0) {
        pushValidationIssues(
          recordErrors,
          unknownKeys(raw, TURN_LOST_KEYS, "turnLost", remaining),
          remaining,
        );
      }
      checkTimestamp(raw.at, "turnLost.at", recordErrors);
      if (!Array.isArray(raw.lostTurnIds)) {
        recordErrors.push(
          issue("turnLost.lostTurnIds", "turnLost.lostTurnIds.type", "Lost ids must be an array."),
        );
      } else {
        const overLong = raw.lostTurnIds.length > PROGRESS_LIMITS.lostTurnIdsMax;
        if (overLong) {
          recordErrors.push(
            issue("turnLost.lostTurnIds", "turnLost.lostTurnIds.too_long", "Lost turn id list is too long."),
          );
        }
        if (!bounded || !overLong) {
          for (let index = 0; index < raw.lostTurnIds.length; index += 1) {
            if (recordErrors.length >= Math.max(0, errorLimit - errors.length)) break;
            const entry = raw.lostTurnIds[index];
            if (!isValidTurnId(entry)) {
              recordErrors.push(
                issue(`turnLost.lostTurnIds[${index}]`, "turnId.invalid", "Turn id is not valid."),
              );
            }
          }
        }
      }
      if (recordErrors.length === 0) {
        turnLost = {
          at: raw.at as string,
          lostTurnIds: raw.lostTurnIds as string[],
        };
      }
      for (const entry of recordErrors) {
        if (errors.length >= errorLimit) break;
        errors.push(entry);
      }
    }
  }

  if (errors.length > 0) return { ok: false, errors: errors.slice(0, errorLimit) };
  return {
    ok: true,
    value: {
      schemaVersion: PROGRESS_SCHEMA_VERSION,
      campaignId: input.campaignId as string,
      headTurnId: input.headTurnId as string | null,
      nodes,
      inflight,
      interrupted,
      turnLost,
      turnAnnotations,
      lines,
      activeLineId,
      ...(openingFailure !== undefined ? { openingFailure } : {}),
    },
  };
}

// Raw classification: only the current schema is read as progress. Older and
// newer documents are reported by their schema version and never migrated.
export function readProgress(data: unknown, options: ProgressValidationOptions = {}): ProgressReadResult {
  if (!isPlainObject(data)) {
    return {
      ok: false,
      kind: "invalid",
      errors: [issue("", "progress.type", "Progress must be an object.")],
    };
  }
  if (typeof data.schemaVersion === "number" && Number.isInteger(data.schemaVersion)) {
    if (data.schemaVersion > PROGRESS_SCHEMA_VERSION) {
      return { ok: false, kind: "newer", schemaVersion: data.schemaVersion };
    }
    if (data.schemaVersion < PROGRESS_SCHEMA_VERSION) {
      return { ok: false, kind: "older", schemaVersion: data.schemaVersion };
    }
    const validation = validateProgressDocument(data, options);
    if (!validation.ok) return { ok: false, kind: "invalid", errors: validation.errors };
    return { ok: true, progress: validation.value };
  }
  return {
    ok: false,
    kind: "invalid",
    errors: [issue("schemaVersion", "schemaVersion.invalid", `Schema version must be ${SAVE_VERSION}.`)],
  };
}

export function cloneProgressLines(lines: readonly ProgressLine[]): ProgressLine[] {
  return lines.map((line) => ({ ...line }));
}

type ChainNode = { turnId: string; parentId: string | null };

// True when ancestorTurnId is tipTurnId itself or a parent-chain ancestor of it.
export function isTurnOnChain(
  nodes: readonly ChainNode[],
  ancestorTurnId: string,
  tipTurnId: string,
): boolean {
  const byId = new Map<string, string | null>();
  for (const node of nodes) byId.set(node.turnId, node.parentId);
  if (!byId.has(ancestorTurnId) || !byId.has(tipTurnId)) return false;
  const seen = new Set<string>();
  let cursor: string | null = tipTurnId;
  while (cursor !== null && !seen.has(cursor)) {
    if (cursor === ancestorTurnId) return true;
    seen.add(cursor);
    cursor = byId.get(cursor) ?? null;
  }
  return false;
}

export const MAIN_LINE_NAME = "Main line";

export function defaultLineNameFor(storyPoint: number): string {
  return `From Story point ${storyPoint}`;
}

// Trims a line name. Empty or omitted names become the fallback label. Null
// means the value was non-string or exceeded 80 code points after trimming.
export function normalizeProgressLineName(value: unknown, fallback: string): string | null {
  if (value === undefined)
    return codePointsAtMost(fallback, PROGRESS_LIMITS.lineNameCodePointsMax) ? fallback : null;
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  const candidate = trimmed.length === 0 ? fallback : trimmed;
  return codePointsAtMost(candidate, PROGRESS_LIMITS.lineNameCodePointsMax) ? candidate : null;
}

export type LinePlanResult =
  | {
      ok: true;
      lines: ProgressLine[];
      activeLineId: string;
      changed: boolean;
      created: boolean;
      lineId: string;
    }
  | { ok: false; reason: "lines_full" };

// Explicit version, branch, or save-point head move: reuse a line whose tip is
// the target (never rewriting any tip), else create {fork=tip=target} under
// the cap and make it active. Reading never calls this helper.
export function planExplicitHeadMoveLine(input: {
  lines: readonly ProgressLine[];
  activeLineId: string | null;
  targetTurnId: string;
  targetStoryPoint: number;
  createLineId: () => string;
}): LinePlanResult {
  const matching =
    input.lines.find((line) => line.id === input.activeLineId && line.tipTurnId === input.targetTurnId) ??
    input.lines.find((line) => line.tipTurnId === input.targetTurnId);
  if (matching) {
    const changed = input.activeLineId !== matching.id;
    return {
      ok: true,
      lines: cloneProgressLines(input.lines),
      activeLineId: matching.id,
      changed,
      created: false,
      lineId: matching.id,
    };
  }
  if (input.lines.length >= PROGRESS_LIMITS.linesMax) return { ok: false, reason: "lines_full" };
  const line: ProgressLine = {
    id: input.createLineId(),
    name: defaultLineNameFor(input.targetStoryPoint),
    forkTurnId: input.targetTurnId,
    tipTurnId: input.targetTurnId,
  };
  return {
    ok: true,
    lines: [...input.lines, line],
    activeLineId: line.id,
    changed: true,
    created: true,
    lineId: line.id,
  };
}

export type NamedLineCreateResult =
  | { ok: true; line: ProgressLine; lines: ProgressLine[]; activeLineId: string }
  | { ok: false; reason: "lines_full" };

// Branch form creation: always adds a new named line with fork=tip=fromTurnId
// (shared tips are allowed) and makes it the active line.
export function planNamedLineCreate(input: {
  lines: readonly ProgressLine[];
  name: string;
  fromTurnId: string;
  createLineId: () => string;
}): NamedLineCreateResult {
  if (input.lines.length >= PROGRESS_LIMITS.linesMax) return { ok: false, reason: "lines_full" };
  const line: ProgressLine = {
    id: input.createLineId(),
    name: input.name,
    forkTurnId: input.fromTurnId,
    tipTurnId: input.fromTurnId,
  };
  return { ok: true, line, lines: [...input.lines, line], activeLineId: line.id };
}

// Only a committed new Turn that actually becomes the head advances the active
// line's tip. Head moves never call this helper; no head move rewrites a tip.
export function linesAfterCommittedTurn(input: {
  lines: ProgressLine[];
  activeLineId: string | null;
  nodes: readonly ChainNode[];
  turnId: string;
  guardHeadTurnId: string | null;
  headMoved: boolean;
  createLineId: () => string;
}): { lines: ProgressLine[]; activeLineId: string | null } {
  if (!input.headMoved) {
    return { lines: input.lines, activeLineId: input.activeLineId };
  }
  const advance = (line: ProgressLine): ProgressLine => {
    const forkTurnId = isTurnOnChain(input.nodes, line.forkTurnId, input.turnId)
      ? line.forkTurnId
      : input.turnId;
    return { ...line, forkTurnId, tipTurnId: input.turnId };
  };
  const active = input.lines.find((line) => line.id === input.activeLineId) ?? null;
  if (active) {
    const nextLine = advance(active);
    const changed = nextLine.tipTurnId !== active.tipTurnId || nextLine.forkTurnId !== active.forkTurnId;
    if (!changed) return { lines: input.lines, activeLineId: input.activeLineId };
    return {
      lines: input.lines.map((line) => (line.id === nextLine.id ? nextLine : line)),
      activeLineId: nextLine.id,
    };
  }
  // Adopt a line already standing at the pre-commit head, or create the Main
  // line on the opening commit. Never fail a Turn commit on the line cap.
  const adoptable =
    input.guardHeadTurnId !== null
      ? input.lines.find((line) => line.tipTurnId === input.guardHeadTurnId)
      : undefined;
  if (adoptable) {
    return {
      lines: input.lines.map((line) => (line.id === adoptable.id ? advance(adoptable) : line)),
      activeLineId: adoptable.id,
    };
  }
  if (input.lines.length === 0) {
    const mainLine: ProgressLine = {
      id: input.createLineId(),
      name: MAIN_LINE_NAME,
      forkTurnId: input.turnId,
      tipTurnId: input.turnId,
    };
    return { lines: [...input.lines, mainLine], activeLineId: mainLine.id };
  }
  return { lines: input.lines, activeLineId: input.activeLineId };
}
