import { codePointsAtMost } from "./canonical.ts";
import {
  errorLimitOf,
  isBoundedValidation,
  isIntegerInRange,
  isPlainObject,
  issue,
  pushValidationIssues,
  unknownKeys,
  type ValidationIssue,
  type ValidationOptions,
} from "./issues.ts";
import {
  LOCAL_REF_PATTERNS,
  PRESSURE_ID_PATTERN,
  PROBE_LIMITS,
  RNG_KEY_PATTERN,
  SHA256_HEX_PATTERN,
} from "./limits.ts";
import { SAVE_VERSION } from "./save-version.ts";
import { normalizeTraitLabel, type TraitEdge, type TraitEdgeKind } from "./traits.ts";

// Narrative checks are pure game rules. This module has no I/O and no Node
// imports. Hashing is injected so tests and the server can share the same code.
export const CHECK_RULES_VERSION = SAVE_VERSION;
export const CHECK_ID_PATTERN = /^check:[1-9]\d{0,9}:[0-9a-f]{12}:0$/u;

export const CHECK_BANDS = ["critical_success", "success", "miss", "critical_miss"] as const;
export type CheckBand = (typeof CHECK_BANDS)[number];

export function isMissBand(band: CheckBand | string): boolean {
  return band === "miss" || band === "critical_miss";
}

export function isSuccessBand(band: CheckBand | string): boolean {
  return band === "critical_success" || band === "success";
}

export const CHECK_EDGE_KINDS = ["strength", "weakness"] as const;
export type CheckEdgeKind = (typeof CHECK_EDGE_KINDS)[number];

export interface CheckEdge {
  label: string;
  kind: CheckEdgeKind;
}

export const CHECK_OFFER_KEYS = [
  "count",
  "sides",
  "successAt",
  "baseTier",
  "edge",
  "stake",
  "onMiss",
  "backOff",
  "onBackOff",
  "pressureId",
] as const;

export const CHECK_BACK_OFF_VALUES = ["allowed", "none"] as const;
export type CheckBackOff = (typeof CHECK_BACK_OFF_VALUES)[number];

// Text fields use Unicode code points. The bound is the shared check text
// limit of 500.
export const CHECK_LIMITS = Object.freeze({
  countMin: PROBE_LIMITS.checkCountMin,
  countMax: PROBE_LIMITS.checkCountMax,
  sidesMin: PROBE_LIMITS.checkSidesMin,
  sidesMax: PROBE_LIMITS.checkSidesMax,
  textCodePointsMax: PROBE_LIMITS.checkTextMax,
});

// Accept a same-response pressure reference. Response validation resolves it
// after record operations. Stored offers keep only a resolved pressure:N.
const MAX_CHECK_TOTAL = CHECK_LIMITS.countMax * CHECK_LIMITS.sidesMax;

export interface CheckOffer {
  count: number;
  sides: number;
  successAt: number;
  baseTier: CheckTier;
  edge: CheckEdge | null;
  stake: string;
  onMiss: string;
  backOff: CheckBackOff;
  onBackOff?: string;
  pressureId?: string;
}

export interface CheckResult {
  dice: number[];
  total: number;
  band: CheckBand;
}

export interface PendingCheck {
  id: string;
  rulesVersion: number;
  storyPoint: number;
  offer: CheckOffer;
  result: CheckResult;
}

export interface CheckOfferValidation {
  ok: boolean;
  value: CheckOffer | null;
  errors: ValidationIssue[];
}

export interface PendingCheckValidation {
  ok: boolean;
  value: PendingCheck | null;
  errors: ValidationIssue[];
}

export interface ValidateCheckOfferOptions extends ValidationOptions {
  path?: string;
  allowLocalPressure?: boolean;
}

export interface ValidatePendingCheckOptions extends ValidateCheckOfferOptions {
  storyPoint?: number;
  rngKey?: string;
  rulesVersion?: number;
}

export type CheckSha256 = (value: string) => string;

export interface CheckUint32Source {
  (): number;
}

export interface CheckProbabilities {
  denominator: bigint;
  success: bigint;
  miss: bigint;
}

export const CHECK_TIERS = ["routine", "easy", "risky", "hard", "desperate"] as const;
export type CheckTier = (typeof CHECK_TIERS)[number];

export const CHECK_TIER_TABLE: Readonly<
  Record<
    CheckTier,
    {
      readonly count: number;
      readonly sides: number;
      readonly successAt: number;
      readonly instant: boolean;
    }
  >
> = Object.freeze({
  routine: Object.freeze({ count: 1, sides: 20, successAt: 3, instant: true }),
  easy: Object.freeze({ count: 1, sides: 20, successAt: 6, instant: true }),
  risky: Object.freeze({ count: 1, sides: 20, successAt: 11, instant: false }),
  hard: Object.freeze({ count: 1, sides: 20, successAt: 14, instant: false }),
  desperate: Object.freeze({ count: 1, sides: 20, successAt: 17, instant: false }),
});

// A strength eases one tier step, a weakness hardens one tier step. Routine
// stays routine with a strength; desperate stays desperate with a weakness.
export function shiftedTier(tier: CheckTier, kind: CheckEdgeKind | null | undefined): CheckTier {
  const index = CHECK_TIERS.indexOf(tier);
  if (kind === "strength") return CHECK_TIERS[Math.max(0, index - 1)] ?? tier;
  if (kind === "weakness") return CHECK_TIERS[Math.min(CHECK_TIERS.length - 1, index + 1)] ?? tier;
  return tier;
}

// Derived display bonus for a check offer. The bonus is the difference between
// the base tier target and the final (shifted) target. A positive bonus means a
// strength eased the check; a negative bonus means a weakness hardened it. Zero
// means the tier did not shift (clamped), and the display shows no modifier.
// face + bonus >= baseTarget is algebraically identical to face >= successAt
// for every integer face, so the displayed math never changes the odds.
export function checkRollBonus(offer: Pick<CheckOffer, "baseTier" | "successAt">): number {
  return CHECK_TIER_TABLE[offer.baseTier].successAt - offer.successAt;
}

export const CHECK_BAND_LABELS: Readonly<Record<CheckBand, string>> = Object.freeze({
  critical_success: "Critical success",
  success: "Success",
  miss: "Miss",
  critical_miss: "Critical miss",
});

// Display label for a stored band. Unknown strings pass through unchanged so a
// later rules version still renders something honest.
export function checkBandLabel(band: CheckBand | string): string {
  if (band === "critical_success" || band === "success" || band === "miss" || band === "critical_miss") {
    return CHECK_BAND_LABELS[band];
  }
  return band;
}

export const CHECK_TIER_LABELS: Readonly<Record<CheckTier, string>> = Object.freeze({
  routine: "Routine",
  easy: "Easy",
  risky: "Risky",
  hard: "Hard",
  desperate: "Desperate",
});

export function checkTierLabel(tier: CheckTier | string | null | undefined): string | null {
  return typeof tier === "string" && Object.prototype.hasOwnProperty.call(CHECK_TIER_LABELS, tier)
    ? CHECK_TIER_LABELS[tier as CheckTier]
    : null;
}

export const CHECK_NATURAL_NOTE = "A natural 20 is a critical success. A natural 1 is a critical miss.";

export interface PublicCheckPercent {
  success: number;
  miss: number;
}

export interface PublicCheckView {
  id: string;
  tier: CheckTier | null;
  baseTier: CheckTier;
  edge: CheckEdge | null;
  stake: string;
  onMiss: string;
  backOff: CheckBackOff;
  onBackOff?: string;
  percent: PublicCheckPercent;
}

function cloneCheckEdge(edge: CheckEdge | null): CheckEdge | null {
  return edge === null ? null : { label: edge.label, kind: edge.kind };
}

export function cloneCheckOffer(offer: CheckOffer): CheckOffer {
  return {
    count: offer.count,
    sides: offer.sides,
    successAt: offer.successAt,
    baseTier: offer.baseTier,
    edge: cloneCheckEdge(offer.edge),
    stake: offer.stake,
    onMiss: offer.onMiss,
    backOff: offer.backOff,
    ...(offer.onBackOff !== undefined ? { onBackOff: offer.onBackOff } : {}),
    ...(offer.pressureId !== undefined ? { pressureId: offer.pressureId } : {}),
  };
}

export function cloneCheckResult(result: CheckResult): CheckResult {
  return { dice: [...result.dice], total: result.total, band: result.band };
}

export function clonePendingCheck(pending: PendingCheck): PendingCheck {
  return {
    id: pending.id,
    rulesVersion: pending.rulesVersion,
    storyPoint: pending.storyPoint,
    offer: cloneCheckOffer(pending.offer),
    result: cloneCheckResult(pending.result),
  };
}

// check:<offering story point>:<first 12 hex of offering rngKey>:0
export function checkIdFor(storyPoint: number, rngKey: string): string {
  if (!isIntegerInRange(storyPoint, 1, 1_000_000_000)) {
    throw new Error("Check story point must be a positive integer.");
  }
  if (typeof rngKey !== "string" || !RNG_KEY_PATTERN.test(rngKey)) {
    throw new Error("Check rng key must be 32 lowercase hex characters.");
  }
  return `check:${storyPoint}:${rngKey.slice(0, 12)}:0`;
}

export function checkFormula(offer: Pick<CheckOffer, "count" | "sides">): string {
  return `${offer.count}d${offer.sides}`;
}

// Natural faces resolve first on a single d20. A natural 20 is always a
// critical success and a natural 1 is always a critical miss.
export function bandForTotal(
  offer: Pick<CheckOffer, "count" | "sides" | "successAt">,
  total: number,
  dice?: readonly number[],
): CheckBand {
  if (offer.count === 1 && offer.sides === 20) {
    const face = Array.isArray(dice) && dice.length > 0 ? dice[0] : total;
    if (face === 20) return "critical_success";
    if (face === 1) return "critical_miss";
  }
  return total >= offer.successAt ? "success" : "miss";
}

function checkText(
  value: unknown,
  key: "stake" | "onMiss" | "onBackOff",
  path: string,
  errors: ValidationIssue[],
): string | undefined {
  if (typeof value !== "string") {
    errors.push(issue(`${path}.${key}`, `check.${key}.required`, "The value must not be empty."));
    return undefined;
  }
  if (value.trim().length === 0) {
    errors.push(issue(`${path}.${key}`, `check.${key}.required`, "The value must not be empty."));
    return undefined;
  }
  if (value.length < 1) {
    errors.push(issue(`${path}.${key}`, `check.${key}.too_short`, "The value is too short."));
    return undefined;
  }
  if (!codePointsAtMost(value, CHECK_LIMITS.textCodePointsMax)) {
    errors.push(issue(`${path}.${key}`, `check.${key}.too_long`, "The value is too long."));
    return undefined;
  }
  return value;
}

function parseCheckEdge(
  input: unknown,
  path: string,
  errors: ValidationIssue[],
): { ok: boolean; edge: CheckEdge | null } {
  if (input === null) return { ok: true, edge: null };
  if (!isPlainObject(input)) {
    errors.push(issue(path, "check.edge", "Edge must be null or an object."));
    return { ok: false, edge: null };
  }
  let ok = true;
  for (const key of Object.keys(input)) {
    if (key !== "label" && key !== "kind") {
      errors.push(issue(`${path}.${key}`, "check.edge", "This edge field is not accepted."));
      ok = false;
    }
  }
  const label = input.label;
  const normalized = normalizeTraitLabel(label);
  if (normalized === null || normalized !== label) {
    errors.push(issue(`${path}.label`, "check.edge.label", "The edge label is not valid."));
    ok = false;
  }
  const kind = input.kind;
  if (kind !== "strength" && kind !== "weakness") {
    errors.push(issue(`${path}.kind`, "check.edge.kind", "Edge kind must be strength or weakness."));
    ok = false;
  }
  if (!ok) return { ok: false, edge: null };
  return { ok: true, edge: { label: label as string, kind: kind as CheckEdgeKind } };
}

export function validateCheckOffer(
  input: unknown,
  options: ValidateCheckOfferOptions = {},
): CheckOfferValidation {
  const path = options.path ?? "check";
  const errorLimit = errorLimitOf(options);
  if (errorLimit <= 0) return { ok: false, value: null, errors: [] };
  if (!isPlainObject(input)) {
    return {
      ok: false,
      value: null,
      errors: [issue(path, "check.invalid", "A check offer must be an object.")],
    };
  }
  const errors: ValidationIssue[] = [];
  pushValidationIssues(errors, unknownKeys(input, CHECK_OFFER_KEYS, path, errorLimit), errorLimit);
  let valid = true;

  if (!isIntegerInRange(input.count, CHECK_LIMITS.countMin, CHECK_LIMITS.countMax)) {
    errors.push(issue(`${path}.count`, "check.count", "Count must be an integer from 1 to 12."));
    valid = false;
  }
  if (!isIntegerInRange(input.sides, CHECK_LIMITS.sidesMin, CHECK_LIMITS.sidesMax)) {
    errors.push(issue(`${path}.sides`, "check.sides", "Sides must be an integer from 2 to 100."));
    valid = false;
  }
  if (!isIntegerInRange(input.successAt, 1, MAX_CHECK_TOTAL)) {
    errors.push(issue(`${path}.successAt`, "check.successAt", "The threshold must be a valid total."));
    valid = false;
  }
  let baseTier: CheckTier | null = null;
  if (typeof input.baseTier !== "string" || !CHECK_TIERS.includes(input.baseTier as CheckTier)) {
    errors.push(issue(`${path}.baseTier`, "check.baseTier", "Base tier must be a valid tier."));
    valid = false;
  } else {
    baseTier = input.baseTier as CheckTier;
  }
  const edgeResult = parseCheckEdge(input.edge, `${path}.edge`, errors);
  if (!edgeResult.ok) valid = false;
  const stake = checkText(input.stake, "stake", path, errors);
  const onMiss = checkText(input.onMiss, "onMiss", path, errors);
  if (stake === undefined || onMiss === undefined) valid = false;

  let backOff: CheckBackOff | undefined;
  if (input.backOff === "allowed" || input.backOff === "none") {
    backOff = input.backOff;
  } else {
    errors.push(issue(`${path}.backOff`, "check.backOff", "Back off must be allowed or none."));
    valid = false;
  }
  const hasOnBackOff =
    Object.prototype.hasOwnProperty.call(input, "onBackOff") && input.onBackOff !== undefined;
  let onBackOff: string | undefined;
  if (hasOnBackOff) {
    if (backOff === "none") {
      errors.push(
        issue(
          `${path}.onBackOff`,
          "check.onBackOff",
          "A back off cost is allowed only when backing off is allowed.",
        ),
      );
      valid = false;
    } else {
      onBackOff = checkText(input.onBackOff, "onBackOff", path, errors);
      if (onBackOff === undefined) valid = false;
    }
  }

  let matchedTier: CheckTier | null = null;
  if (valid) {
    matchedTier = checkTierFor({
      count: input.count as number,
      sides: input.sides as number,
      successAt: input.successAt as number,
    });
    if (matchedTier === null) {
      errors.push(issue(path, "check.tier", "Check thresholds must match a tier row exactly."));
      valid = false;
    } else if (baseTier !== null && edgeResult.ok) {
      const expectedTier = shiftedTier(baseTier, edgeResult.edge?.kind ?? null);
      if (matchedTier !== expectedTier) {
        errors.push(
          issue(path, "check.tier", "The check tier must match the base tier shifted by the edge."),
        );
        valid = false;
      }
    }
  }
  // Pause versus instant follows the GM's base tier, never the edge-shifted tier.
  if (baseTier !== null && CHECK_TIER_TABLE[baseTier].instant) {
    if (backOff === "none") {
      errors.push(
        issue(`${path}.backOff`, "check.backOff", "An instant check offer cannot disallow backing off."),
      );
      valid = false;
    }
    if (hasOnBackOff) {
      errors.push(
        issue(`${path}.onBackOff`, "check.onBackOff", "An instant check offer cannot carry a back off cost."),
      );
      valid = false;
    }
  }

  let pressureId: string | undefined;
  if (Object.prototype.hasOwnProperty.call(input, "pressureId") && input.pressureId !== undefined) {
    const raw = input.pressureId;
    if (typeof raw !== "string") {
      errors.push(issue(`${path}.pressureId`, "check.pressureId", "Pressure id must be a string."));
      valid = false;
    } else if (raw.trim().length === 0) {
      // An empty optional reference is omitted.
    } else {
      const local = options.allowLocalPressure !== false && LOCAL_REF_PATTERNS.pressure.test(raw);
      if (!PRESSURE_ID_PATTERN.test(raw) && !local) {
        errors.push(issue(`${path}.pressureId`, "check.pressureId", "Pressure id is not valid."));
        valid = false;
      } else {
        pressureId = raw;
      }
    }
  }

  if (!valid || errors.length > 0) {
    return { ok: false, value: null, errors: errors.slice(0, errorLimit) };
  }
  return {
    ok: true,
    value: {
      count: input.count as number,
      sides: input.sides as number,
      successAt: input.successAt as number,
      baseTier: baseTier as CheckTier,
      edge: edgeResult.edge,
      stake: stake as string,
      onMiss: onMiss as string,
      backOff: backOff as CheckBackOff,
      ...(onBackOff !== undefined ? { onBackOff } : {}),
      ...(pressureId !== undefined ? { pressureId } : {}),
    },
    errors: [],
  };
}

function checkResultFor(
  input: unknown,
  offer: CheckOffer,
  path: string,
  errors: ValidationIssue[],
  errorLimit: number,
): CheckResult | null {
  if (errors.length >= errorLimit) return null;
  if (!isPlainObject(input)) {
    errors.push(issue(path, "pendingCheck.result", "A check result must be an object."));
    return null;
  }
  for (const key in input) {
    if (!Object.prototype.hasOwnProperty.call(input, key)) continue;
    if (errors.length >= errorLimit) break;
    if (key !== "dice" && key !== "total" && key !== "band") {
      errors.push(issue(`${path}.${key}`, "pendingCheck.result", "This result field is not accepted."));
    }
  }
  let valid = true;
  let dice: number[] = [];
  if (!Array.isArray(input.dice) || input.dice.length !== offer.count) {
    errors.push(issue(`${path}.dice`, "pendingCheck.result.dice", "Dice must match the check count."));
    valid = false;
  } else {
    for (const [index, value] of input.dice.entries()) {
      if (!isIntegerInRange(value, 1, offer.sides)) {
        errors.push(
          issue(`${path}.dice[${index}]`, "pendingCheck.result.dice", "A die is outside its sides."),
        );
        valid = false;
        continue;
      }
      dice.push(value);
    }
  }
  const total = input.total;
  if (valid) {
    const sum = dice.reduce((acc, value) => acc + value, 0);
    if (!isIntegerInRange(total, 1, MAX_CHECK_TOTAL) || total !== sum) {
      errors.push(issue(`${path}.total`, "pendingCheck.result.total", "The total must equal the dice sum."));
      valid = false;
    }
  } else if (!isIntegerInRange(total, 1, MAX_CHECK_TOTAL)) {
    errors.push(issue(`${path}.total`, "pendingCheck.result.total", "The total must be a positive integer."));
    valid = false;
  }
  const band = input.band;
  if (typeof band !== "string" || !CHECK_BANDS.includes(band as CheckBand)) {
    errors.push(issue(`${path}.band`, "pendingCheck.result.band", "The band is not valid."));
    valid = false;
  } else if (valid && typeof total === "number" && band !== bandForTotal(offer, total, dice)) {
    errors.push(issue(`${path}.band`, "pendingCheck.result.band", "The band does not match the result."));
    valid = false;
  }
  if (!valid) return null;
  return { dice, total: total as number, band: band as CheckBand };
}

export function validatePendingCheck(
  input: unknown,
  options: ValidatePendingCheckOptions = {},
): PendingCheckValidation {
  const path = options.path ?? "pendingCheck";
  const errorLimit = errorLimitOf(options);
  const bounded = isBoundedValidation(options);
  if (errorLimit <= 0) return { ok: false, value: null, errors: [] };
  if (!isPlainObject(input)) {
    return {
      ok: false,
      value: null,
      errors: [issue(path, "pendingCheck.invalid", "A pending check must be an object.")],
    };
  }
  const allowed = ["id", "rulesVersion", "storyPoint", "offer", "result"] as const;
  const errors: ValidationIssue[] = [];
  for (const key in input) {
    if (!Object.prototype.hasOwnProperty.call(input, key)) continue;
    if (bounded && errors.length >= errorLimit) break;
    if (!(allowed as readonly string[]).includes(key)) {
      errors.push(
        issue(`${path}.${key}`, "pendingCheck.invalid", "This pending check field is not accepted."),
      );
    }
  }
  let valid = true;
  const id = input.id;
  if (typeof id !== "string" || !CHECK_ID_PATTERN.test(id)) {
    errors.push(issue(`${path}.id`, "pendingCheck.id", "Check id is not valid."));
    valid = false;
  }
  const expectedRules = options.rulesVersion ?? CHECK_RULES_VERSION;
  if (!isIntegerInRange(input.rulesVersion, 1, 1_000_000) || input.rulesVersion !== expectedRules) {
    errors.push(issue(`${path}.rulesVersion`, "pendingCheck.rulesVersion", "Rules version must match."));
    valid = false;
  }
  if (!isIntegerInRange(input.storyPoint, 1, 1_000_000_000)) {
    errors.push(
      issue(`${path}.storyPoint`, "pendingCheck.storyPoint", "Story point must be a positive integer."),
    );
    valid = false;
  } else {
    if (options.storyPoint !== undefined && input.storyPoint !== options.storyPoint) {
      errors.push(
        issue(`${path}.storyPoint`, "pendingCheck.storyPoint", "Story point must match the snapshot."),
      );
      valid = false;
    }
    if (typeof id === "string" && CHECK_ID_PATTERN.test(id)) {
      const parts = id.split(":");
      if (Number(parts[1]) !== input.storyPoint) {
        errors.push(issue(`${path}.id`, "pendingCheck.id", "Check id story point must match."));
        valid = false;
      }
      if (typeof options.rngKey === "string" && RNG_KEY_PATTERN.test(options.rngKey)) {
        const expected = checkIdFor(input.storyPoint, options.rngKey);
        if (id !== expected) {
          errors.push(issue(`${path}.id`, "pendingCheck.id", "Check id must derive from the turn key."));
          valid = false;
        }
      }
    }
  }
  const offerRemaining = Math.max(0, errorLimit - errors.length);
  const offerResult =
    bounded && offerRemaining === 0
      ? { ok: false, value: null, errors: [] }
      : validateCheckOffer(input.offer, {
          path: `${path}.offer`,
          allowLocalPressure: false,
          ...(bounded ? { errorLimit: offerRemaining } : {}),
        });
  let offer: CheckOffer | null = null;
  if (!offerResult.ok) {
    pushValidationIssues(errors, offerResult.errors, errorLimit);
    valid = false;
  } else {
    offer = offerResult.value;
  }
  if (offer && isInstantOffer(offer)) {
    errors.push(
      issue(`${path}.offer`, "pendingCheck.instant_offer", "An instant base-tier check cannot stay pending."),
    );
    valid = false;
  }
  let result: CheckResult | null = null;
  if (!offer) {
    if (!isPlainObject(input.result)) {
      errors.push(issue(`${path}.result`, "pendingCheck.result", "A check result must be an object."));
    }
    valid = false;
  } else if (!bounded || errors.length < errorLimit) {
    result = checkResultFor(input.result, offer, `${path}.result`, errors, errorLimit);
    if (!result) valid = false;
  } else {
    valid = false;
  }
  if (!valid || errors.length > 0 || !offer || !result) {
    return { ok: false, value: null, errors: errors.slice(0, errorLimit) };
  }
  return {
    ok: true,
    value: {
      id: id as string,
      rulesVersion: input.rulesVersion as number,
      storyPoint: input.storyPoint as number,
      offer,
      result,
    },
    errors: [],
  };
}

const UINT32_MODULUS = 0x1_0000_0000;
const UINT32_MAX = 0xffff_ffff;
// A SHA-256 digest is 32 bytes, which holds 8 big-endian uint32 values.
const UINT32_PER_HASH = 8;

function readUint32(block: string, index: number): number {
  const start = index * 8;
  return Number.parseInt(block.slice(start, start + 8), 16);
}

// Deterministic uint32 stream: block i = sha256Hex(`${material}|${i}`).
// Each 64-hex block holds 8 big-endian uint32 values. Checks use the material
// `${seed}|dice|${checkId}`. Move selection uses
// `${seed}|move|${parentRngKey}|${rulesVersion}`.
export function createHashUint32Stream(material: string, sha256: CheckSha256): CheckUint32Source {
  if (typeof material !== "string" || material.length === 0) {
    throw new Error("A hash stream material is required.");
  }
  if (typeof sha256 !== "function") {
    throw new Error("A hash function is required to roll dice.");
  }
  let blockIndex = 0;
  let block = "";
  let offset = UINT32_PER_HASH;
  return () => {
    if (offset >= UINT32_PER_HASH) {
      const next = sha256(`${material}|${blockIndex}`);
      if (typeof next !== "string" || !SHA256_HEX_PATTERN.test(next)) {
        throw new Error("The hash function must return 64 lowercase hex characters.");
      }
      block = next;
      blockIndex += 1;
      offset = 0;
    }
    const value = readUint32(block, offset);
    offset += 1;
    return value;
  };
}

// Deterministic uint32 stream for a check: material `${seed}|dice|${checkId}`.
export function createHashUint32Source(
  seed: string,
  checkId: string,
  sha256: CheckSha256,
): CheckUint32Source {
  if (typeof seed !== "string" || seed.length === 0) {
    throw new Error("A seed is required to roll dice.");
  }
  if (typeof checkId !== "string" || !CHECK_ID_PATTERN.test(checkId)) {
    throw new Error("A valid check id is required to roll dice.");
  }
  if (typeof sha256 !== "function") {
    throw new Error("A hash function is required to roll dice.");
  }
  return createHashUint32Stream(`${seed}|dice|${checkId}`, sha256);
}

// Unbiased integer from 0 to n-1 by rejection sampling over a uint32 source.
// limit = floor(2^32 / n) * n; reject u >= limit; return u % n.
export function uniformInt(nextUint32: CheckUint32Source, n: number): number {
  if (!isIntegerInRange(n, 1, UINT32_MODULUS)) {
    throw new RangeError("The upper bound must be an integer from 1 to 4294967296.");
  }
  if (typeof nextUint32 !== "function") {
    throw new Error("A uint32 source is required.");
  }
  const limit = Math.floor(UINT32_MODULUS / n) * n;
  while (true) {
    const value = nextUint32();
    if (!Number.isInteger(value) || value < 0 || value > UINT32_MAX) {
      throw new Error("The uint32 source must return integers from 0 to 4294967295.");
    }
    if (value >= limit) continue;
    return value % n;
  }
}

// Rejection sampling over a uint32 source. For each die with s sides:
// limit = floor(2^32 / s) * s; reject u >= limit; die = (u % s) + 1.
export function sampleDice(count: number, sides: number, nextUint32: CheckUint32Source): number[] {
  if (!isIntegerInRange(count, CHECK_LIMITS.countMin, CHECK_LIMITS.countMax)) {
    throw new RangeError("Dice count is outside the allowed range.");
  }
  if (!isIntegerInRange(sides, CHECK_LIMITS.sidesMin, CHECK_LIMITS.sidesMax)) {
    throw new RangeError("Dice sides are outside the allowed range.");
  }
  if (typeof nextUint32 !== "function") {
    throw new Error("A uint32 source is required.");
  }
  const dice: number[] = [];
  while (dice.length < count) {
    dice.push(uniformInt(nextUint32, sides) + 1);
  }
  return dice;
}

export function rollCheck(input: {
  seed: string;
  checkId: string;
  offer: CheckOffer;
  sha256: CheckSha256;
}): CheckResult {
  if (!isIntegerInRange(input.offer.count, CHECK_LIMITS.countMin, CHECK_LIMITS.countMax)) {
    throw new RangeError("Dice count is outside the allowed range.");
  }
  if (!isIntegerInRange(input.offer.sides, CHECK_LIMITS.sidesMin, CHECK_LIMITS.sidesMax)) {
    throw new RangeError("Dice sides are outside the allowed range.");
  }
  const dice = sampleDice(
    input.offer.count,
    input.offer.sides,
    createHashUint32Source(input.seed, input.checkId, input.sha256),
  );
  const total = dice.reduce((sum, value) => sum + value, 0);
  return { dice, total, band: bandForTotal(input.offer, total, dice) };
}

export function rollActCheck(input: {
  seed: string;
  storyPoint: number;
  rngKey: string;
  offer: CheckOffer;
  sha256: CheckSha256;
}): { checkId: string; result: CheckResult } {
  const checkId = checkIdFor(input.storyPoint, input.rngKey);
  return {
    checkId,
    result: rollCheck({
      seed: input.seed,
      checkId,
      offer: input.offer,
      sha256: input.sha256,
    }),
  };
}

// Code rolls Routine and Easy base tiers inside the offering act. A shifted
// tier changes the target and odds, never whether the act pauses. A forced
// check (backOff "none") therefore only exists on a paused base tier.
export function isInstantOffer(offer: Pick<CheckOffer, "baseTier">): boolean {
  return (
    typeof offer.baseTier === "string" &&
    Object.prototype.hasOwnProperty.call(CHECK_TIER_TABLE, offer.baseTier) &&
    CHECK_TIER_TABLE[offer.baseTier as CheckTier].instant
  );
}

// Exact BigInt distribution for one 1d20 check. Success includes critical
// success and miss includes critical miss.
export function exactCheckDistribution(
  offer: Pick<CheckOffer, "count" | "sides" | "successAt">,
): CheckProbabilities {
  const { count, sides, successAt } = offer;
  if (!isIntegerInRange(count, CHECK_LIMITS.countMin, CHECK_LIMITS.countMax)) {
    throw new RangeError("Dice count is outside the allowed range.");
  }
  if (!isIntegerInRange(sides, CHECK_LIMITS.sidesMin, CHECK_LIMITS.sidesMax)) {
    throw new RangeError("Dice sides are outside the allowed range.");
  }
  if (!isIntegerInRange(successAt, 1, MAX_CHECK_TOTAL) || successAt > count * sides) {
    throw new RangeError("Check thresholds are outside the allowed range.");
  }
  let ways: bigint[] = [1n];
  for (let die = 0; die < count; die += 1) {
    const next = new Array<bigint>(ways.length + sides).fill(0n);
    for (let sum = 0; sum < ways.length; sum += 1) {
      const countForSum = ways[sum] ?? 0n;
      if (countForSum === 0n) continue;
      for (let face = 1; face <= sides; face += 1) {
        const index = sum + face;
        next[index] = (next[index] ?? 0n) + countForSum;
      }
    }
    ways = next;
  }
  let success = 0n;
  let miss = 0n;
  for (let total = 0; total < ways.length; total += 1) {
    const countForTotal = ways[total] ?? 0n;
    if (isSuccessBand(bandForTotal({ count, sides, successAt }, total))) success += countForTotal;
    else miss += countForTotal;
  }
  const denominator = BigInt(sides) ** BigInt(count);
  return { denominator, success, miss };
}

// Approximate whole percent from a BigInt ratio, rounded half up.
export function roundedPercentFromBigInt(numerator: bigint, denominator: bigint): number {
  if (denominator <= 0n || numerator < 0n) {
    throw new RangeError("A non-negative numerator and positive denominator are required.");
  }
  return Number((numerator * 200n + denominator) / (denominator * 2n));
}

// Approximate basis points (hundredths of one percent) from a BigInt ratio,
// rounded half up.
export function roundedBasisPointsFromBigInt(numerator: bigint, denominator: bigint): number {
  if (denominator <= 0n || numerator < 0n) {
    throw new RangeError("A non-negative numerator and positive denominator are required.");
  }
  return Number((numerator * 20_000n + denominator) / (denominator * 2n));
}

export function checkTierFor(offer: Pick<CheckOffer, "count" | "sides" | "successAt">): CheckTier | null {
  for (const tier of CHECK_TIERS) {
    const thresholds = CHECK_TIER_TABLE[tier];
    if (
      offer.count === thresholds.count &&
      offer.sides === thresholds.sides &&
      offer.successAt === thresholds.successAt
    ) {
      return tier;
    }
  }
  return null;
}

// Whole percentages that always sum to 100, using the largest-remainder
// method with a fixed success, miss tie order.
export function wholeCheckPercents(distribution: CheckProbabilities): PublicCheckPercent {
  const { denominator } = distribution;
  if (denominator <= 0n) {
    throw new RangeError("A positive denominator is required.");
  }
  const bands = ["success", "miss"] as const;
  const parts = bands.map((band, index) => {
    const scaled = distribution[band] * 100n;
    return {
      band,
      index,
      floor: Number(scaled / denominator),
      remainder: scaled % denominator,
    };
  });
  let assigned = parts.reduce((total, part) => total + part.floor, 0);
  const order = [...parts].sort((left, right) => {
    if (left.remainder === right.remainder) return left.index - right.index;
    return left.remainder > right.remainder ? -1 : 1;
  });
  for (const part of order) {
    if (assigned >= 100) break;
    part.floor += 1;
    assigned += 1;
  }
  const byBand = new Map(parts.map((part) => [part.band, part.floor]));
  return {
    success: byBand.get("success") ?? 0,
    miss: byBand.get("miss") ?? 0,
  };
}

// The parameter stays for callers that carry a stored rules version.
export function checkTierForRulesVersion(
  _rulesVersion: number,
  offer: Pick<CheckOffer, "count" | "sides" | "successAt">,
): CheckTier | null {
  return checkTierFor(offer);
}

export function publicCheckView(
  pending: Pick<PendingCheck, "id" | "offer" | "rulesVersion">,
): PublicCheckView {
  const offer = pending.offer;
  return {
    id: pending.id,
    tier: checkTierForRulesVersion(pending.rulesVersion, offer),
    baseTier: offer.baseTier,
    edge: cloneCheckEdge(offer.edge),
    stake: offer.stake,
    onMiss: offer.onMiss,
    backOff: offer.backOff,
    ...(offer.onBackOff !== undefined ? { onBackOff: offer.onBackOff } : {}),
    percent: wholeCheckPercents(exactCheckDistribution(offer)),
  };
}

// Public projection of a pending check. The hidden result and mechanics are
// removed; only labels and whole percentages remain.
export function publicPendingCheck(pending: PendingCheck): PublicCheckView {
  return publicCheckView({ id: pending.id, offer: pending.offer, rulesVersion: pending.rulesVersion });
}
