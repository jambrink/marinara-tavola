import {
  CHECK_TIER_TABLE,
  checkTierLabel,
  type CheckBand,
  type CheckTier,
  type PublicCheckView,
} from "../../core/check.ts";
import { rollBonusMath } from "../../core/roll-format.ts";
import {
  checkTargetText,
  formatWholePercent,
  pendingCheckBackOffAllowed,
  pendingCheckBackOffNotice,
  rollBonusDisplay,
} from "../pure.ts";
import { formatReaderTurnRoll } from "../reader/page.ts";
import type { ReaderTurnView } from "../reader/types.ts";

// Check presentation models over public check offers and stored rolls. The
// pending model deliberately never copies onMiss: miss outcomes stay off the
// pre-roll screen even by accident.

export const FORCED_BACK_OFF_COST_TEXT =
  "No backing off. This roll cannot be avoided; the story goes on from whatever the dice say.";
export const FORCED_ROLL_RULE_TEXT = "This roll cannot be avoided: press Roll when you are ready.";

export function isMissBand(band: string): boolean {
  return band === "miss" || band === "critical_miss";
}

// Exact r20 band class mapping: crit shares is-success plus is-crit; critmiss
// shares is-miss plus is-critmiss.
export function rollBandClass(band: CheckBand | string): string {
  switch (band) {
    case "critical_success":
      return "is-success is-crit";
    case "success":
      return "is-success";
    case "miss":
      return "is-miss";
    case "critical_miss":
      return "is-miss is-critmiss";
    default:
      return isMissBand(band) ? "is-miss" : "is-success";
  }
}

export interface PendingCheckPresentation {
  id: string;
  title: string;
  tierLabel: string | null;
  oddsText: string;
  successPercentText: string;
  missPercentText: string;
  stake: string;
  targetText: string;
  strengthText: string | null;
  ruleAria: string;
  edgeLineText: string | null;
  rollSubline: string;
  backOffAllowed: boolean;
  backOffCostText: string | null;
  backOffNoticeText: string;
  forcedHint: string | null;
}

export function pendingCheckPresentation(check: PublicCheckView): PendingCheckPresentation {
  const tierLabel = checkTierLabel(check.tier) ?? checkTierLabel(check.baseTier);
  const title = tierLabel ? `${tierLabel} roll` : "Roll";
  const bonus = check.tier
    ? rollBonusDisplay({ baseTier: check.baseTier, tier: check.tier, edge: check.edge })
    : null;
  const effectiveTier: CheckTier | null =
    check.tier && Object.prototype.hasOwnProperty.call(CHECK_TIER_TABLE, check.tier) ? check.tier : null;
  const finalTarget = effectiveTier ? CHECK_TIER_TABLE[effectiveTier].successAt : null;
  const backOffAllowed = pendingCheckBackOffAllowed(check);
  const targetText =
    checkTargetText(check.tier, check.baseTier, check.edge) ??
    (finalTarget !== null ? `d20, needs ${finalTarget}+` : "d20");

  let strengthText: string | null = null;
  let dicePart = "d20";
  let ruleTarget = finalTarget !== null ? `total needs ${finalTarget}+` : "total on d20";
  if (bonus !== null && bonus.edge.kind === "strength") {
    strengthText = `${bonus.edge.label} +${bonus.bonus}`;
    dicePart = `d20 + ${bonus.bonus}`;
    ruleTarget = `total needs ${bonus.baseTarget}+`;
  } else if (check.edge && check.edge.kind === "strength" && effectiveTier === null) {
    strengthText = check.edge.label;
  }

  const ruleAria = strengthText ? `${strengthText}. ${dicePart}. ${ruleTarget}.` : `${targetText}.`;

  const notice = pendingCheckBackOffNotice(check);
  const backOffCostText = backOffAllowed
    ? typeof check.onBackOff === "string" && check.onBackOff.trim().length > 0
      ? check.onBackOff.trim()
      : null
    : null;

  return {
    id: check.id,
    title,
    tierLabel,
    oddsText: formatWholePercent(check.percent.success),
    successPercentText: formatWholePercent(check.percent.success),
    missPercentText: formatWholePercent(check.percent.miss),
    stake: check.stake,
    targetText,
    strengthText,
    ruleAria,
    edgeLineText: edgeLineFor(check),
    rollSubline: strengthText && bonus ? `d20 + ${bonus.bonus}` : "d20",
    backOffAllowed,
    backOffCostText,
    backOffNoticeText: backOffAllowed
      ? (notice ?? "You can withdraw from this check before rolling.")
      : FORCED_BACK_OFF_COST_TEXT,
    forcedHint: backOffAllowed ? null : FORCED_ROLL_RULE_TEXT,
  };
}

function edgeLineFor(check: PublicCheckView): string | null {
  if (!check.edge) return null;
  const base = checkTierLabel(check.baseTier);
  if (!base) return null;
  const shifted = check.tier && check.tier !== check.baseTier;
  if (!shifted) return null;
  return check.edge.kind === "weakness"
    ? `From ${base}, hardened by ${check.edge.label}`
    : `From ${base}, eased by ${check.edge.label}`;
}

export interface StoredRollPresentationInput {
  band: CheckBand;
  classes: string;
  isMiss: boolean;
  instant: boolean;
}

export function rollPresentationMeta(turn: ReaderTurnView, allTurns: readonly ReaderTurnView[]) {
  if (!turn.roll) return null;
  const format = formatReaderTurnRoll(turn, allTurns);
  if (!format) return null;
  return {
    format,
    classes: rollBandClass(format.band),
    isMiss: isMissBand(format.band),
    diceText: turn.roll.dice.join(", "),
    rawDie: turn.roll.dice[0] ?? null,
    dieFace: format.dieFace,
  };
}

export function rollStampText(total: number, bandLabel: string): string {
  return `${total} · ${bandLabel.toLowerCase()}`;
}

export function bonusSummaryFor(check: PublicCheckView | null) {
  if (!check) return null;
  const bonus = rollBonusMath(check.baseTier, (check.tier ?? check.baseTier) as CheckTier);
  return bonus;
}
