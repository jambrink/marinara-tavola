import { codePointsAtMost } from "./canonical.ts";
import { FAILURE_CODES } from "./codes.ts";
import {
  CHECK_TIER_TABLE,
  CHECK_TIERS,
  shiftedTier,
  type CheckBackOff,
  type CheckEdge,
  type CheckOffer,
  type CheckTier,
} from "./check.ts";
import { isPlainObject, issue, type ValidationIssue } from "./issues.ts";
import { PRESSURE_ID_PATTERN, PROBE_LIMITS, type TurnActActionKind } from "./limits.ts";
import { matchTraitEdge, type CampaignTraits } from "./traits.ts";
import { cutModelText } from "./text.ts";

// Pure validation for the Check decision call. Shape failures get the one
// repair; semantic rule failures play the action without a roll and say so.
export const CHECK_DECISION_FAILED_FAILURE_CODE = FAILURE_CODES.checkDecisionInvalid;
export const CHECK_DECISION_FAILED_NOTICE_MESSAGE =
  "The GM could not decide on a roll; this action was played without one";

const PRESSURE_ID_IN_TEXT = /pressure:\d+/u;

export interface CheckDecisionContext {
  pressures?: Readonly<Record<string, { status?: string }>>;
  traits?: CampaignTraits | null;
  actionKind?: TurnActActionKind;
}

export type CheckDecisionValidation =
  | { ok: true; status: "none"; checkDropped: boolean }
  | { ok: true; status: "check"; offer: CheckOffer; linkDropped: boolean; edgeDropped: boolean }
  | { ok: true; status: "failed"; failureCode: string }
  | { ok: false; formatErrors: ValidationIssue[] };

// Stake and miss text reject an overlong value: a cut stake could change what
// the roll is for. Optional back-off cost text cuts instead.
function failedText(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  if (!codePointsAtMost(trimmed, PROBE_LIMITS.checkTextMax)) return null;
  return trimmed;
}

function backOffText(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  return cutModelText(trimmed, PROBE_LIMITS.checkTextMax);
}

function pressureLinkDropped(context: CheckDecisionContext, raw: unknown): boolean {
  if (typeof raw !== "string") return raw !== undefined;
  if (!PRESSURE_ID_PATTERN.test(raw)) return true;
  const record = context.pressures?.[raw];
  if (!record) return true;
  return record.status !== "active" && record.status !== "dormant";
}

export function offerForCheckTier(input: {
  baseTier: CheckTier;
  edge: CheckEdge | null;
  stake: string;
  onMiss: string;
  backOff?: CheckBackOff;
  onBackOff?: string;
  pressureId?: string;
}): CheckOffer {
  const finalTier = shiftedTier(input.baseTier, input.edge?.kind ?? null);
  const thresholds = CHECK_TIER_TABLE[finalTier];
  const baseInstant = CHECK_TIER_TABLE[input.baseTier].instant;
  const backOff: CheckBackOff = baseInstant ? "allowed" : (input.backOff ?? "allowed");
  const onBackOff =
    !baseInstant && backOff === "allowed" && input.onBackOff !== undefined ? input.onBackOff : undefined;
  return {
    count: thresholds.count,
    sides: thresholds.sides,
    successAt: thresholds.successAt,
    baseTier: input.baseTier,
    edge: input.edge === null ? null : { label: input.edge.label, kind: input.edge.kind },
    stake: input.stake,
    onMiss: input.onMiss,
    backOff,
    ...(onBackOff !== undefined ? { onBackOff } : {}),
    ...(input.pressureId !== undefined ? { pressureId: input.pressureId } : {}),
  };
}

export function validateCheckDecision(
  input: unknown,
  context: CheckDecisionContext = {},
): CheckDecisionValidation {
  if (!isPlainObject(input)) {
    return {
      ok: false,
      formatErrors: [issue("", "decision.type", "The decision must be a JSON object.")],
    };
  }
  if (!Object.prototype.hasOwnProperty.call(input, "check")) {
    return {
      ok: false,
      formatErrors: [issue("check", "decision.check.missing", "The decision must contain a check key.")],
    };
  }
  const rawCheck = input.check;
  if (rawCheck === null) return { ok: true, status: "none", checkDropped: false };
  if (!isPlainObject(rawCheck)) {
    return {
      ok: false,
      formatErrors: [issue("check", "decision.check.type", "The check must be null or an object.")],
    };
  }
  const tier = rawCheck.tier;
  if (typeof tier !== "string" || !CHECK_TIERS.includes(tier as CheckTier)) {
    return { ok: true, status: "failed", failureCode: CHECK_DECISION_FAILED_FAILURE_CODE };
  }
  const stake = failedText(rawCheck.stake);
  const onMiss = failedText(rawCheck.onMiss);
  if (stake === null || onMiss === null) {
    return { ok: true, status: "failed", failureCode: CHECK_DECISION_FAILED_FAILURE_CODE };
  }
  if (PRESSURE_ID_IN_TEXT.test(stake) || PRESSURE_ID_IN_TEXT.test(onMiss)) {
    return { ok: true, status: "failed", failureCode: CHECK_DECISION_FAILED_FAILURE_CODE };
  }
  const baseTier = tier as CheckTier;
  // A Say action whose base tier is routine never rolls. The gate uses the
  // model's base tier, before any strength or weakness shift.
  if (context.actionKind === "say" && baseTier === "routine") {
    return { ok: true, status: "none", checkDropped: true };
  }
  // A top-level `edge` is accepted as an alias only when the nested
  // `check.edge` key is absent; a present nested key always wins and the two
  // are never merged. With no check (`check: null`) the alias has no effect
  // (early return above).
  const rawEdge = Object.prototype.hasOwnProperty.call(rawCheck, "edge") ? rawCheck.edge : input.edge;
  const match = matchTraitEdge(context.traits ?? null, rawEdge);
  const edge = match.edge;
  // The target and odds use the edge-shifted tier; pause versus instant and
  // Back off availability follow the GM's base tier.
  const instant = CHECK_TIER_TABLE[baseTier].instant;
  const linkDropped =
    Object.prototype.hasOwnProperty.call(rawCheck, "pressureId") &&
    rawCheck.pressureId !== undefined &&
    pressureLinkDropped(context, rawCheck.pressureId);
  const pressureId =
    !linkDropped && typeof rawCheck.pressureId === "string" ? rawCheck.pressureId : undefined;
  const backOff: CheckBackOff = instant || rawCheck.backOff !== "none" ? "allowed" : "none";
  const rawOnBackOff = backOff === "none" ? null : backOffText(rawCheck.onBackOff);
  const onBackOff =
    !instant && rawOnBackOff !== null && !PRESSURE_ID_IN_TEXT.test(rawOnBackOff) ? rawOnBackOff : undefined;
  return {
    ok: true,
    status: "check",
    linkDropped,
    edgeDropped: match.dropped,
    offer: offerForCheckTier({
      baseTier,
      edge,
      stake,
      onMiss,
      backOff,
      ...(onBackOff !== undefined ? { onBackOff } : {}),
      ...(pressureId !== undefined ? { pressureId } : {}),
    }),
  };
}
