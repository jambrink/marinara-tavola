import { codePointsAtMost } from "./canonical.ts";
import { CHECK_TIER_TABLE, CHECK_TIERS, type CheckOffer, type CheckTier } from "./check.ts";
import { isPlainObject, issue, type ValidationIssue } from "./issues.ts";
import { PRESSURE_ID_PATTERN, PROBE_LIMITS } from "./limits.ts";

// Pure validation for the Check decision call. Shape failures get the one
// repair; semantic rule failures play the action without a roll and say so.
export const CHECK_DECISION_FAILED_FAILURE_CODE = "check_decision_invalid";
export const CHECK_DECISION_FAILED_NOTICE_MESSAGE =
  "The GM could not decide on a roll; this action was played without one";

const PRESSURE_ID_IN_TEXT = /pressure:\d+/u;

export interface CheckDecisionContext {
  pressures?: Readonly<Record<string, { status?: string }>>;
}

export type CheckDecisionValidation =
  | { ok: true; status: "none" }
  | { ok: true; status: "check"; offer: CheckOffer; linkDropped: boolean }
  | { ok: true; status: "failed"; failureCode: string }
  | { ok: false; formatErrors: ValidationIssue[] };

function failedText(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  if (!codePointsAtMost(trimmed, PROBE_LIMITS.checkTextMax)) return null;
  return trimmed;
}

function pressureLinkDropped(context: CheckDecisionContext, raw: unknown): boolean {
  if (typeof raw !== "string") return raw !== undefined;
  if (!PRESSURE_ID_PATTERN.test(raw)) return true;
  const record = context.pressures?.[raw];
  if (!record) return true;
  return record.status !== "active" && record.status !== "dormant";
}

export function offerForCheckTier(input: {
  tier: CheckTier;
  stake: string;
  onCost: string;
  onMiss: string;
  pressureId?: string;
}): CheckOffer {
  const thresholds = CHECK_TIER_TABLE[input.tier];
  return {
    count: thresholds.count,
    sides: thresholds.sides,
    successAt: thresholds.successAt,
    costAt: thresholds.costAt,
    stake: input.stake,
    onCost: input.onCost,
    onMiss: input.onMiss,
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
  if (rawCheck === null) return { ok: true, status: "none" };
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
  const onCost = failedText(rawCheck.onCost);
  const onMiss = failedText(rawCheck.onMiss);
  if (stake === null || onCost === null || onMiss === null) {
    return { ok: true, status: "failed", failureCode: CHECK_DECISION_FAILED_FAILURE_CODE };
  }
  if (
    PRESSURE_ID_IN_TEXT.test(stake) ||
    PRESSURE_ID_IN_TEXT.test(onCost) ||
    PRESSURE_ID_IN_TEXT.test(onMiss)
  ) {
    return { ok: true, status: "failed", failureCode: CHECK_DECISION_FAILED_FAILURE_CODE };
  }
  const linkDropped =
    Object.prototype.hasOwnProperty.call(rawCheck, "pressureId") &&
    rawCheck.pressureId !== undefined &&
    pressureLinkDropped(context, rawCheck.pressureId);
  const pressureId =
    !linkDropped && typeof rawCheck.pressureId === "string" ? rawCheck.pressureId : undefined;
  return {
    ok: true,
    status: "check",
    linkDropped,
    offer: offerForCheckTier({
      tier: tier as CheckTier,
      stake,
      onCost,
      onMiss,
      ...(pressureId !== undefined ? { pressureId } : {}),
    }),
  };
}
