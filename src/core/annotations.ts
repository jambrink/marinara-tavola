import { canonicalJsonLength, codePointsAtMost } from "./canonical.ts";
import { isValidTurnId } from "./ids.ts";
import {
  errorLimitOf,
  isPlainObject,
  isPositiveInteger,
  issue,
  unknownKeys,
  type ValidationIssue,
  type ValidationOptions,
} from "./issues.ts";
import { NPC_ID_PATTERN, TURN_ANNOTATION_LIMITS } from "./limits.ts";

export const TURN_ANNOTATION_KEYS = ["turnId", "feedback", "speaker", "bookmark"] as const;
export const TURN_FEEDBACK_KEYS = ["rating", "note", "feedbackRevision"] as const;
export const TURN_BOOKMARK_KEYS = ["revision", "markedAt"] as const;
export const SPEAKER_ANNOTATION_KEYS = ["status", "quotes", "failureCode", "updatedAt"] as const;
export const SPEAKER_QUOTE_KEYS = ["q", "speaker", "origin"] as const;

export const FEEDBACK_RATINGS = ["up", "down"] as const;
export type FeedbackRating = (typeof FEEDBACK_RATINGS)[number];

export const SPEAKER_STATUSES = ["ready", "failed"] as const;
export type SpeakerStatus = (typeof SPEAKER_STATUSES)[number];

export const SPEAKER_FAILURE_CODES = ["invalid_response", "prompt_capacity"] as const;
export type SpeakerFailureCode = (typeof SPEAKER_FAILURE_CODES)[number];

export const SPEAKER_SPECIAL_TOKENS = ["you", "unknown", "narration"] as const;
export const SPEAKER_ORIGINS = ["model", "player"] as const;
export type SpeakerOrigin = (typeof SPEAKER_ORIGINS)[number];

export interface TurnFeedback {
  rating: FeedbackRating | null;
  note: string | null;
  feedbackRevision: number;
}

export interface SpeakerQuoteRow {
  q: number;
  speaker: string;
  origin: SpeakerOrigin;
}

export interface SpeakerAnnotationData {
  status: SpeakerStatus;
  quotes: SpeakerQuoteRow[];
  failureCode: SpeakerFailureCode | null;
  updatedAt: string;
}

export interface TurnBookmark {
  revision: number;
  markedAt: string;
}

export interface TurnAnnotation {
  turnId: string;
  feedback?: TurnFeedback;
  speaker?: SpeakerAnnotationData;
  bookmark?: TurnBookmark;
}

export type TurnAnnotationsResult =
  { ok: true; value: TurnAnnotation[] } | { ok: false; errors: ValidationIssue[] };

// A stored speaker token is a canonical NPC id or one closed special token.
export function isValidSpeakerToken(value: unknown): value is string {
  return (
    typeof value === "string" &&
    ((SPEAKER_SPECIAL_TOKENS as readonly string[]).includes(value) || NPC_ID_PATTERN.test(value))
  );
}

interface PartResult<T> {
  value: T | null;
  errors: ValidationIssue[];
}

function parseTurnFeedback(raw: unknown, path: string): PartResult<TurnFeedback> {
  if (!isPlainObject(raw)) {
    return { value: null, errors: [issue(path, "feedback.type", "Feedback must be an object.")] };
  }
  const errors: ValidationIssue[] = unknownKeys(raw, TURN_FEEDBACK_KEYS, path);
  const rating = raw.rating;
  if (
    rating !== null &&
    (typeof rating !== "string" || !(FEEDBACK_RATINGS as readonly string[]).includes(rating))
  ) {
    errors.push(issue(`${path}.rating`, "rating.invalid", "Rating must be up, down, or null."));
  }
  const note = raw.note;
  if (note !== null) {
    if (typeof note !== "string") {
      errors.push(issue(`${path}.note`, "note.type", "Note must be a string or null."));
    } else if (note.trim().length === 0) {
      errors.push(issue(`${path}.note`, "note.empty", "Note must not be blank."));
    } else if (!codePointsAtMost(note, TURN_ANNOTATION_LIMITS.noteCodePointsMax)) {
      errors.push(issue(`${path}.note`, "note.too_long", "Note is too long."));
    }
  }
  if (!isPositiveInteger(raw.feedbackRevision)) {
    errors.push(
      issue(
        `${path}.feedbackRevision`,
        "feedbackRevision.invalid",
        "Feedback revision must be a positive integer.",
      ),
    );
  }
  if (rating === null && note === null) {
    errors.push(issue(path, "feedback.empty", "Feedback must keep a rating or a note."));
  }
  if (errors.length > 0) return { value: null, errors };
  return {
    value: {
      rating: rating as FeedbackRating | null,
      note: note as string | null,
      feedbackRevision: raw.feedbackRevision as number,
    },
    errors,
  };
}

function parseSpeakerAnnotation(raw: unknown, path: string): PartResult<SpeakerAnnotationData> {
  if (!isPlainObject(raw)) {
    return { value: null, errors: [issue(path, "speaker.type", "Speaker data must be an object.")] };
  }
  const errors: ValidationIssue[] = unknownKeys(raw, SPEAKER_ANNOTATION_KEYS, path);
  const status = raw.status;
  if (typeof status !== "string" || !(SPEAKER_STATUSES as readonly string[]).includes(status)) {
    errors.push(issue(`${path}.status`, "status.invalid", "Speaker status must be ready or failed."));
  }
  const failureCode = raw.failureCode;
  if (status === "ready" && failureCode !== null) {
    errors.push(
      issue(
        `${path}.failureCode`,
        "failureCode.pairing",
        "A ready speaker part must have a null failure code.",
      ),
    );
  }
  if (
    status === "failed" &&
    (typeof failureCode !== "string" || !(SPEAKER_FAILURE_CODES as readonly string[]).includes(failureCode))
  ) {
    errors.push(
      issue(
        `${path}.failureCode`,
        "failureCode.pairing",
        "A failed speaker part must name a stored failure code.",
      ),
    );
  }
  const quotes: SpeakerQuoteRow[] = [];
  if (!Array.isArray(raw.quotes)) {
    errors.push(issue(`${path}.quotes`, "quotes.type", "Speaker quotes must be an array."));
  } else {
    if (status === "ready" && raw.quotes.length === 0) {
      errors.push(
        issue(`${path}.quotes`, "quotes.empty", "A ready speaker part needs at least one quote row."),
      );
    }
    if (status === "failed" && raw.quotes.length > 0) {
      errors.push(issue(`${path}.quotes`, "quotes.pairing", "A failed speaker part must have empty quotes."));
    }
    let previousQ = 0;
    for (let index = 0; index < raw.quotes.length; index += 1) {
      const row = raw.quotes[index];
      const rowPath = `${path}.quotes[${index}]`;
      if (!isPlainObject(row)) {
        errors.push(issue(rowPath, "quote.type", "A quote row must be an object."));
        continue;
      }
      const rowErrors: ValidationIssue[] = unknownKeys(row, SPEAKER_QUOTE_KEYS, rowPath);
      const q = row.q;
      if (typeof q !== "number" || !Number.isInteger(q) || q < 1) {
        rowErrors.push(issue(`${rowPath}.q`, "q.invalid", "Quote number must be a positive integer."));
      } else if (q <= previousQ) {
        rowErrors.push(issue(`${rowPath}.q`, "q.order", "Quote numbers must strictly ascend."));
      } else {
        previousQ = q;
      }
      if (!isValidSpeakerToken(row.speaker)) {
        rowErrors.push(issue(`${rowPath}.speaker`, "speaker.invalid", "Speaker must be a canonical token."));
      }
      if (typeof row.origin !== "string" || !(SPEAKER_ORIGINS as readonly string[]).includes(row.origin)) {
        rowErrors.push(issue(`${rowPath}.origin`, "origin.invalid", "Origin must be model or player."));
      }
      if (rowErrors.length === 0) {
        quotes.push({ q: q as number, speaker: row.speaker as string, origin: row.origin as SpeakerOrigin });
      }
      errors.push(...rowErrors);
    }
  }
  if (typeof raw.updatedAt !== "string" || Number.isNaN(Date.parse(raw.updatedAt))) {
    errors.push(issue(`${path}.updatedAt`, "updatedAt.invalid", "Updated at must be an ISO date string."));
  }
  if (errors.length > 0) return { value: null, errors };
  return {
    value: {
      status: status as SpeakerStatus,
      quotes,
      failureCode: failureCode as SpeakerFailureCode | null,
      updatedAt: raw.updatedAt as string,
    },
    errors,
  };
}

function parseTurnBookmark(raw: unknown, path: string): PartResult<TurnBookmark> {
  if (!isPlainObject(raw)) {
    return { value: null, errors: [issue(path, "bookmark.type", "Bookmark must be an object.")] };
  }
  const errors: ValidationIssue[] = unknownKeys(raw, TURN_BOOKMARK_KEYS, path);
  if (!isPositiveInteger(raw.revision)) {
    errors.push(
      issue(`${path}.revision`, "bookmark.revision.invalid", "Bookmark revision must be a positive integer."),
    );
  }
  if (typeof raw.markedAt !== "string" || Number.isNaN(Date.parse(raw.markedAt))) {
    errors.push(
      issue(`${path}.markedAt`, "bookmark.markedAt.invalid", "Bookmark markedAt must be an ISO date string."),
    );
  }
  if (errors.length > 0) return { value: null, errors };
  return {
    value: { revision: raw.revision as number, markedAt: raw.markedAt as string },
    errors,
  };
}

// Structural validation for the shared Progress turnAnnotations collection.
// Turn-aware checks (quote coverage against the Turn scanner, NPC membership
// against stateAfter) belong to the speaker feature and never run here. The
// collection is required: a missing or non-array value is invalid, never
// defaulted. The returned value deep-copies every record and part.
export function validateTurnAnnotations(
  input: unknown,
  nodesLength: number,
  path: string,
  options: ValidationOptions = {},
): TurnAnnotationsResult {
  const errorLimit = errorLimitOf(options);
  if (errorLimit <= 0) return { ok: false, errors: [] };
  const errors: ValidationIssue[] = [];
  let failed = false;
  const pushError = (entry: ValidationIssue) => {
    failed = true;
    if (errors.length < errorLimit) errors.push(entry);
  };
  if (!Array.isArray(input)) {
    pushError(issue(path, "turnAnnotations.type", "Turn annotations must be an array."));
    return { ok: false, errors };
  }
  if (input.length > nodesLength) {
    pushError(issue(path, "turnAnnotations.too_many", "Turn annotations must not outnumber indexed nodes."));
  }
  const seen = new Set<string>();
  const annotations: TurnAnnotation[] = [];
  for (let index = 0; index < input.length; index += 1) {
    if (errors.length >= errorLimit) break;
    const raw = input[index];
    const recordPath = `${path}[${index}]`;
    if (!isPlainObject(raw)) {
      pushError(issue(recordPath, "annotation.type", "A turn annotation must be an object."));
      continue;
    }
    const recordErrors: ValidationIssue[] = unknownKeys(raw, TURN_ANNOTATION_KEYS, recordPath);
    const turnId = raw.turnId;
    if (!isValidTurnId(turnId)) {
      recordErrors.push(issue(`${recordPath}.turnId`, "turnId.invalid", "Annotation turn id is not valid."));
    } else if (seen.has(turnId)) {
      recordErrors.push(issue(`${recordPath}.turnId`, "turnId.duplicate", "Annotation turn id is repeated."));
    } else {
      seen.add(turnId);
    }
    const hasFeedback = Object.prototype.hasOwnProperty.call(raw, "feedback");
    const hasSpeaker = Object.prototype.hasOwnProperty.call(raw, "speaker");
    const hasBookmark = Object.prototype.hasOwnProperty.call(raw, "bookmark");
    if (!hasFeedback && !hasSpeaker && !hasBookmark) {
      recordErrors.push(
        issue(recordPath, "annotation.empty", "An annotation needs a feedback, speaker, or bookmark part."),
      );
    }
    let feedback: TurnFeedback | undefined;
    if (hasFeedback) {
      const parsed = parseTurnFeedback(raw.feedback, `${recordPath}.feedback`);
      if (parsed.value === null) recordErrors.push(...parsed.errors);
      else feedback = parsed.value;
    }
    let speaker: SpeakerAnnotationData | undefined;
    if (hasSpeaker) {
      const parsed = parseSpeakerAnnotation(raw.speaker, `${recordPath}.speaker`);
      if (parsed.value === null) recordErrors.push(...parsed.errors);
      else speaker = parsed.value;
    }
    let bookmark: TurnBookmark | undefined;
    if (hasBookmark) {
      const parsed = parseTurnBookmark(raw.bookmark, `${recordPath}.bookmark`);
      if (parsed.value === null) recordErrors.push(...parsed.errors);
      else bookmark = parsed.value;
    }
    if (recordErrors.length === 0) {
      annotations.push({
        turnId: turnId as string,
        ...(feedback !== undefined ? { feedback } : {}),
        ...(speaker !== undefined ? { speaker } : {}),
        ...(bookmark !== undefined ? { bookmark } : {}),
      });
    }
    for (const entry of recordErrors) pushError(entry);
  }
  const length = canonicalJsonLength(input);
  if (length === null) {
    pushError(issue(path, "turnAnnotations.serialization", "Turn annotations cannot be serialized."));
  } else if (length > TURN_ANNOTATION_LIMITS.charactersMax) {
    pushError(issue(path, "turnAnnotations.too_large", "Turn annotations are too large."));
  }
  if (failed) return { ok: false, errors: errors.slice(0, errorLimit) };
  return { ok: true, value: annotations };
}

// Merge one feedback part into a copy of the collection for one Turn. A null
// feedback removes the part and drops the wrapper when no other part remains.
// Other records and the speaker and bookmark parts keep their values
// untouched. The caller checks the count and canonical size bounds before
// writing.
export function mergeTurnFeedback(
  annotations: readonly TurnAnnotation[],
  turnId: string,
  feedback: TurnFeedback | null,
): TurnAnnotation[] {
  const next: TurnAnnotation[] = [];
  let found = false;
  for (const annotation of annotations) {
    if (annotation.turnId !== turnId) {
      next.push(annotation);
      continue;
    }
    found = true;
    if (feedback === null && annotation.speaker === undefined && annotation.bookmark === undefined) continue;
    next.push({
      turnId,
      ...(feedback !== null ? { feedback } : {}),
      ...(annotation.speaker !== undefined ? { speaker: annotation.speaker } : {}),
      ...(annotation.bookmark !== undefined ? { bookmark: annotation.bookmark } : {}),
    });
  }
  if (!found && feedback !== null) {
    next.push({ turnId, feedback });
  }
  return next;
}

// True when the stored public feedback already equals the desired rating and
// note. A null stored value equals a clear request.
export function feedbackEqualsDesired(
  stored: TurnFeedback | null,
  desired: { rating: FeedbackRating | null; note: string | null },
): boolean {
  if (stored === null) return desired.rating === null && desired.note === null;
  return stored.rating === desired.rating && stored.note === desired.note;
}

// Merge one speaker part into a copy of the collection for one Turn. A null
// speaker removes the part and drops the wrapper when no feedback or bookmark
// part remains. Other records and the feedback and bookmark parts keep their
// values untouched, byte-for-byte; feedbackRevision and bookmark revision are
// never read or incremented here. The caller checks the count and canonical
// size bounds before writing.
export function mergeTurnSpeaker(
  annotations: readonly TurnAnnotation[],
  turnId: string,
  speaker: SpeakerAnnotationData | null,
): TurnAnnotation[] {
  const next: TurnAnnotation[] = [];
  let found = false;
  for (const annotation of annotations) {
    if (annotation.turnId !== turnId) {
      next.push(annotation);
      continue;
    }
    found = true;
    if (speaker === null && annotation.feedback === undefined && annotation.bookmark === undefined) continue;
    next.push({
      turnId,
      ...(annotation.feedback !== undefined ? { feedback: annotation.feedback } : {}),
      ...(speaker !== null ? { speaker } : {}),
      ...(annotation.bookmark !== undefined ? { bookmark: annotation.bookmark } : {}),
    });
  }
  if (!found && speaker !== null) {
    next.push({ turnId, speaker });
  }
  return next;
}

// Merge one bookmark part into a copy of the collection for one Turn. A null
// bookmark removes the part and drops the wrapper when no feedback or speaker
// part remains. Feedback (with its revision) and speaker data keep their
// values untouched.
export function mergeTurnBookmark(
  annotations: readonly TurnAnnotation[],
  turnId: string,
  bookmark: TurnBookmark | null,
): TurnAnnotation[] {
  const next: TurnAnnotation[] = [];
  let found = false;
  for (const annotation of annotations) {
    if (annotation.turnId !== turnId) {
      next.push(annotation);
      continue;
    }
    found = true;
    if (bookmark === null && annotation.feedback === undefined && annotation.speaker === undefined) continue;
    next.push({
      turnId,
      ...(annotation.feedback !== undefined ? { feedback: annotation.feedback } : {}),
      ...(annotation.speaker !== undefined ? { speaker: annotation.speaker } : {}),
      ...(bookmark !== null ? { bookmark } : {}),
    });
  }
  if (!found && bookmark !== null) {
    next.push({ turnId, bookmark });
  }
  return next;
}

export function bookmarkMatchesDesired(stored: TurnBookmark | null, marked: boolean): boolean {
  return (stored !== null) === marked;
}

// Deep equality for two speaker parts, used to recognize a write that landed
// before its response was lost. updatedAt is compared because the writer
// stamps it once and a landed identical part carries the same stamp.
export function speakerPartsEqual(left: SpeakerAnnotationData, right: SpeakerAnnotationData): boolean {
  if (
    left.status !== right.status ||
    left.failureCode !== right.failureCode ||
    left.updatedAt !== right.updatedAt ||
    left.quotes.length !== right.quotes.length
  ) {
    return false;
  }
  for (let index = 0; index < left.quotes.length; index += 1) {
    const a = left.quotes[index];
    const b = right.quotes[index];
    if (a === undefined || b === undefined) return false;
    if (a.q !== b.q || a.speaker !== b.speaker || a.origin !== b.origin) return false;
  }
  return true;
}
