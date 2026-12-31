import { canonicalJsonLength, codePointsAtMost } from "./canonical.ts";
import {
  ART_LIMITS,
  eligibleFaceAssignment,
  eligibleFigureAssignment,
  eligibleFullBodyAssignment,
  eligiblePlaceAssignment,
  placeKeyForLocation,
  type ArtAssignmentTarget,
  type CampaignArt,
} from "./art.ts";
import { isValidTurnId } from "./ids.ts";
import {
  errorLimitOf,
  isBoundedValidation,
  isPlainObject,
  issue,
  pushValidationIssues,
  unknownKeys,
  type ValidationIssue,
  type ValidationOptions,
} from "./issues.ts";
import { NPC_ID_PATTERN, PLAYER_REF } from "./limits.ts";

// One per-campaign automatic-painting document, kept outside the Campaign,
// Progress, and Turn documents. It holds exactly the three fields below, so
// painting state never changes the Campaign revision and story backups never
// carry it. There is no schema version: the document is not part of a campaign
// save, and a shape this version does not know fails validation instead of
// being guessed at.
export const ART_AUTO_DOCUMENT_KIND = "tavola-art-auto";

export const ART_AUTO_LIMITS = Object.freeze({
  claimsMax: 500,
  canonicalCharsMax: 262_144,
});

// The bounded known stop reasons: a failed generation, a lost Image
// connection, and full capacity. Automatic painting records one of these when
// it stops; Resume clears the record.
export const ART_AUTO_STOP_REASONS = ["generation_failed", "connection_lost", "capacity_reached"] as const;
export type ArtAutoStopReason = (typeof ART_AUTO_STOP_REASONS)[number];

export interface ArtAutoClaim {
  target: ArtAssignmentTarget;
  atTurnId: string;
}

export interface ArtAutoStopped {
  reason: ArtAutoStopReason;
  at: string;
}

export interface TavolaArtAuto {
  paintAutomatically: boolean;
  claims: ArtAutoClaim[];
  stopped: ArtAutoStopped | null;
}

export const ART_AUTO_KEYS: readonly string[] = Object.freeze(["paintAutomatically", "claims", "stopped"]);

const ART_AUTO_CLAIM_KEYS = ["target", "atTurnId"] as const;
const ART_AUTO_STOPPED_KEYS = ["reason", "at"] as const;
const TARGET_PERSON_KEYS = ["kind", "id"] as const;
const TARGET_PLACE_KEYS = ["kind", "placeKey"] as const;

export function emptyArtAuto(paintAutomatically: boolean): TavolaArtAuto {
  return { paintAutomatically, claims: [], stopped: null };
}

function isRecordWithPlainPrototype(value: unknown): value is Record<string, unknown> {
  if (!isPlainObject(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

// Validates the nullable stopped record. Shared by the document validator and
// the route body validator so both allow-list the same reasons and timestamp
// rule. A missing field fails instead of defaulting silently.
export function validateArtAutoStopped(
  value: unknown,
  path: string,
  errors: ValidationIssue[],
  errorLimit = Number.POSITIVE_INFINITY,
): void {
  const pushIssue = (entry: ValidationIssue) => {
    if (errors.length < errorLimit) errors.push(entry);
  };
  if (value === null) return;
  if (!isRecordWithPlainPrototype(value)) {
    pushIssue(
      issue(path, "stopped.invalid", "Stopped must be null or an object with a reason and a timestamp."),
    );
    return;
  }
  pushValidationIssues(
    errors,
    unknownKeys(value, ART_AUTO_STOPPED_KEYS, path, Math.max(0, errorLimit - errors.length)),
    errorLimit,
  );
  if (
    typeof value.reason !== "string" ||
    !(ART_AUTO_STOP_REASONS as readonly string[]).includes(value.reason)
  ) {
    pushIssue(issue(`${path}.reason`, "stopped.reason.invalid", "Stopped reason must be a known reason."));
  }
  if (typeof value.at !== "string" || Number.isNaN(Date.parse(value.at))) {
    pushIssue(issue(`${path}.at`, "timestamp.invalid", "Timestamp must be an ISO date string."));
  }
}

// Validates the editable fields on a plain object that may carry other keys
// (a route body also carries expectedRevision). Claims are never edited
// through this shape: the server reserve path appends them under the campaign
// queue.
export function validateArtAutoEditableFields(
  input: Record<string, unknown>,
  errors: ValidationIssue[],
): void {
  if (typeof input.paintAutomatically !== "boolean") {
    errors.push(
      issue("paintAutomatically", "paintAutomatically.invalid", "Paint automatically must be a boolean."),
    );
  }
  validateArtAutoStopped(input.stopped, "stopped", errors);
}

function validateArtAutoClaim(
  raw: unknown,
  path: string,
  errors: ValidationIssue[],
  errorLimit: number,
): void {
  const pushIssue = (entry: ValidationIssue) => {
    if (errors.length < errorLimit) errors.push(entry);
  };
  if (!isRecordWithPlainPrototype(raw)) {
    pushIssue(issue(path, "claim.type", "A claim must be an object."));
    return;
  }
  pushValidationIssues(
    errors,
    unknownKeys(raw, ART_AUTO_CLAIM_KEYS, path, Math.max(0, errorLimit - errors.length)),
    errorLimit,
  );
  if (!isValidTurnId(raw.atTurnId)) {
    pushIssue(issue(`${path}.atTurnId`, "claim.atTurnId.invalid", "A claim turn id is not valid."));
  }
  const target = raw.target;
  if (!isRecordWithPlainPrototype(target)) {
    pushIssue(issue(`${path}.target`, "claim.target.invalid", "A claim target is not valid."));
    return;
  }
  if (target.kind === "person") {
    pushValidationIssues(
      errors,
      unknownKeys(target, TARGET_PERSON_KEYS, `${path}.target`, Math.max(0, errorLimit - errors.length)),
      errorLimit,
    );
    if (typeof target.id !== "string" || (target.id !== PLAYER_REF && !NPC_ID_PATTERN.test(target.id))) {
      pushIssue(
        issue(`${path}.target`, "claim.target.invalid", "A person target must be the player or an NPC."),
      );
    }
  } else if (target.kind === "place") {
    pushValidationIssues(
      errors,
      unknownKeys(target, TARGET_PLACE_KEYS, `${path}.target`, Math.max(0, errorLimit - errors.length)),
      errorLimit,
    );
    if (
      typeof target.placeKey !== "string" ||
      target.placeKey.length === 0 ||
      !codePointsAtMost(target.placeKey, ART_LIMITS.placeKeyMax) ||
      placeKeyForLocation(target.placeKey) !== target.placeKey
    ) {
      pushIssue(
        issue(`${path}.target`, "claim.placeKey.invalid", "A place target needs a canonical place key."),
      );
    }
  } else {
    pushIssue(issue(`${path}.target`, "claim.target.invalid", "A claim target is not valid."));
  }
}

export type ArtAutoValidationResult =
  { ok: true; value: TavolaArtAuto } | { ok: false; errors: ValidationIssue[] };

// Allow-listed document validation. Claims reuse the art assignment target
// concepts (player or NPC person, canonical placeKey place) with the same
// bounds, and the whole document stays under a canonical JSON size cap.
export function validateArtAutoDocument(
  input: unknown,
  options: ValidationOptions = {},
): ArtAutoValidationResult {
  const errorLimit = errorLimitOf(options);
  if (errorLimit <= 0) return { ok: false, errors: [] };
  if (!isPlainObject(input)) {
    return {
      ok: false,
      errors: [issue("", "artAuto.type", "Automatic painting state must be an object.")],
    };
  }
  const errors = unknownKeys(input, ART_AUTO_KEYS, "", errorLimit);
  if (isBoundedValidation(options) && errors.length >= errorLimit) {
    return { ok: false, errors: errors.slice(0, errorLimit) };
  }
  const pushIssue = (entry: ValidationIssue) => {
    if (errors.length < errorLimit) errors.push(entry);
  };
  if (typeof input.paintAutomatically !== "boolean") {
    pushIssue(
      issue("paintAutomatically", "paintAutomatically.invalid", "Paint automatically must be a boolean."),
    );
  }
  const claims = input.claims;
  if (!Array.isArray(claims)) {
    pushIssue(issue("claims", "claims.type", "Claims must be an array."));
  } else if (claims.length > ART_AUTO_LIMITS.claimsMax) {
    pushIssue(
      issue(
        "claims",
        "claims.too_long",
        `A campaign can keep at most ${ART_AUTO_LIMITS.claimsMax} automatic painting claims.`,
      ),
    );
  } else {
    for (let index = 0; index < claims.length && errors.length < errorLimit; index += 1) {
      validateArtAutoClaim(claims[index], `claims[${index}]`, errors, errorLimit);
    }
  }
  validateArtAutoStopped(input.stopped, "stopped", errors, errorLimit);
  if (errors.length > 0) return { ok: false, errors: errors.slice(0, errorLimit) };
  const length = canonicalJsonLength(input);
  if (length === null) {
    return {
      ok: false,
      errors: [issue("", "artAuto.serialization", "Automatic painting state cannot be serialized.")],
    };
  }
  if (length > ART_AUTO_LIMITS.canonicalCharsMax) {
    return {
      ok: false,
      errors: [issue("", "artAuto.too_large", "Automatic painting state is too large.")],
    };
  }
  return { ok: true, value: artAutoFromInput(input) };
}

function artAutoFromInput(input: Record<string, unknown>): TavolaArtAuto {
  const claims = (input.claims as unknown[]).map((raw) => {
    const claim = raw as Record<string, unknown>;
    const target = claim.target as Record<string, unknown>;
    return {
      target:
        target.kind === "person"
          ? { kind: "person" as const, id: target.id as string }
          : { kind: "place" as const, placeKey: target.placeKey as string },
      atTurnId: claim.atTurnId as string,
    };
  });
  const rawStopped = input.stopped;
  const stopped =
    rawStopped === null || rawStopped === undefined
      ? null
      : {
          reason: (rawStopped as Record<string, unknown>).reason as ArtAutoStopReason,
          at: (rawStopped as Record<string, unknown>).at as string,
        };
  return {
    paintAutomatically: input.paintAutomatically as boolean,
    claims,
    stopped,
  };
}

export type ArtAutoClaimAppendResult =
  { ok: true; value: TavolaArtAuto } | { ok: false; code: "claims_full" };

// Append-only claim seam for the reserve path: claims are never removed and
// stop at the bound. Returns a new document; the caller CAS-writes it under
// the campaign queue.
export function appendArtAutoClaim(document: TavolaArtAuto, claim: ArtAutoClaim): ArtAutoClaimAppendResult {
  if (document.claims.length >= ART_AUTO_LIMITS.claimsMax) return { ok: false, code: "claims_full" };
  return { ok: true, value: { ...document, claims: [...document.claims, claim] } };
}

// The reserve body mode. Absent means manual, so every existing client keeps
// its behavior; automatic runs under the campaign queue with the claim,
// capacity, and stop rules below.
export const ART_RESERVE_MODES = ["manual", "automatic"] as const;
export type ArtReserveMode = (typeof ART_RESERVE_MODES)[number];

export function parseArtReserveMode(value: unknown): ArtReserveMode | null {
  if (value === undefined) return "manual";
  if (value === "manual" || value === "automatic") return value;
  return null;
}

// The exact binding copy returned when automatic painting stops at capacity.
export const ART_AUTO_CAPACITY_STOPPED_COPY =
  "Automatic painting has stopped: this campaign has reached its painting limit. You can still paint by hand from each Paint control.";

export function capacityReachedStopped(at: string): ArtAutoStopped {
  return { reason: "capacity_reached", at };
}

// The reserve-route message for a stopped record. The capacity reason carries
// the exact binding copy; the other reasons name their cause.
export function artAutoStoppedMessage(stopped: ArtAutoStopped): string {
  switch (stopped.reason) {
    case "capacity_reached":
      return ART_AUTO_CAPACITY_STOPPED_COPY;
    case "generation_failed":
      return "Automatic painting stopped after a failed painting.";
    case "connection_lost":
      return "Automatic painting stopped because the Image connection is unavailable.";
  }
}

// The matching automatic claim for a target under the claim scope rules. A
// place claim counts campaign-wide on the canonical placeKey, so another line
// reaching the same exact place is already claimed. A person claim counts only
// when its atTurnId is on the viewed Turn's chain: an ancestor claim blocks
// every descendant, while the same NPC id on a sibling line or a claim made on
// a descendant Turn does not block the viewed Turn.
export function findMatchingArtAutoClaim(
  claims: readonly ArtAutoClaim[],
  target: ArtAssignmentTarget,
  chainTurnIds: ReadonlySet<string>,
): ArtAutoClaim | null {
  for (const claim of claims) {
    const claimTarget = claim.target;
    if (claimTarget.kind === "place" && target.kind === "place") {
      if (claimTarget.placeKey === target.placeKey) return claim;
      continue;
    }
    if (claimTarget.kind === "person" && target.kind === "person") {
      if (claimTarget.id === target.id && chainTurnIds.has(claim.atTurnId)) return claim;
    }
  }
  return null;
}

// Whether an initial automatic reserve must refuse because the target already
// has eligible art: the exact place has an eligible place assignment, or the
// person has an eligible portrait or figure assignment on the viewed Turn's
// chain. The two-image full-body continuation is excluded from this rule
// because the just-committed head is expected art; it uses
// automaticFullBodyAlreadyPainted instead.
export function automaticTargetAlreadyPainted(
  art: CampaignArt,
  target: ArtAssignmentTarget,
  chainTurnIds: ReadonlySet<string>,
): boolean {
  if (target.kind === "place") return eligiblePlaceAssignment(art, target.placeKey) !== null;
  return (
    eligibleFaceAssignment(art, target.id, chainTurnIds) !== null ||
    eligibleFigureAssignment(art, target.id, chainTurnIds) !== null
  );
}

// Whether a person already has an eligible full-body figure on the viewed
// Turn's chain, so a repeat automatic full-body continuation fails closed
// instead of spending a second paid call.
export function automaticFullBodyAlreadyPainted(
  art: CampaignArt,
  personId: string,
  chainTurnIds: ReadonlySet<string>,
): boolean {
  return eligibleFullBodyAssignment(art, personId, chainTurnIds) !== null;
}
