import {
  CHECK_BAND_LABELS,
  CHECK_TIER_TABLE,
  checkBandLabel,
  checkTierLabel,
  type CheckBackOff,
  type CheckBand,
  type CheckEdge,
  type CheckTier,
} from "./check.ts";

// The pure shared stored-roll formatter. One implementation drives the screen,
// copy, and Markdown: every surface renders the same canonical line built from
// the stored die, bonus, total, and band values, so copied and exported values
// always match the screen exactly. Critical success, success, miss, critical
// miss, instant, and forced checks all format from stored values only. Pure:
// no I/O and no Node imports.

export interface StoredRollLineInput {
  // Effective (edge-shifted) tier of the offer; null or unknown when absent.
  tier?: CheckTier | string | null;
  // Stored base tier of the offer.
  baseTier?: CheckTier | string | null;
  edge?: CheckEdge | null;
  dice: readonly number[];
  total: number;
  band: CheckBand | string;
}

export interface RollBonusMath {
  bonus: number;
  baseTarget: number;
  finalTarget: number;
  baseTier: CheckTier;
  finalTier: CheckTier;
}

// The display bonus between a base tier and its shifted tier. Null when the
// tier did not shift (bonus zero), so the display shows no modifier.
export function rollBonusMath(baseTier: CheckTier, finalTier: CheckTier): RollBonusMath | null {
  const bonus = CHECK_TIER_TABLE[baseTier].successAt - CHECK_TIER_TABLE[finalTier].successAt;
  if (bonus === 0) return null;
  return {
    bonus,
    baseTarget: CHECK_TIER_TABLE[baseTier].successAt,
    finalTarget: CHECK_TIER_TABLE[finalTier].successAt,
    baseTier,
    finalTier,
  };
}

// The canonical plain-text roll line for stored values. Screen, copy, and
// Markdown all render this exact string.
export function storedRollLine(input: StoredRollLineInput): string {
  const tierLabel = checkTierLabel(input.tier ?? null);
  const tier = typeof input.tier === "string" && tierLabel !== null ? (input.tier as CheckTier) : null;
  const edge = tier !== null && input.edge ? input.edge : null;
  const firstDie: number | undefined = input.dice.length === 1 ? input.dice[0] : undefined;
  const die = typeof firstDie === "number" ? firstDie : null;
  const isNatural = die === 1 || die === 20;
  const bandLabel = checkBandLabel(input.band);
  const baseTierLabel = checkTierLabel(input.baseTier ?? null);
  const bonus =
    tier !== null && baseTierLabel !== null && edge !== null
      ? rollBonusMath(input.baseTier as CheckTier, tier)
      : null;

  // No edge, no bonus, or a multi-die roll: the plain format.
  if (bonus === null || die === null || edge === null) {
    const rollLabel =
      tierLabel === null
        ? "Roll"
        : edge === null
          ? `${tierLabel} roll`
          : edge.kind === "weakness"
            ? `${tierLabel} roll (weak: ${edge.label})`
            : `${tierLabel} roll (${edge.label})`;
    const dieText = isNatural
      ? `natural ${die} on d20`
      : die !== null
        ? `${die} on d20`
        : `${input.dice.join(" + ")} on d20`;
    const needs = tier === null ? "" : ` (needs ${CHECK_TIER_TABLE[tier].successAt}+)`;
    return `${rollLabel}: ${dieText}${needs} — ${bandLabel}`;
  }

  // Strength: show the base tier, the bonus, and the equation against the base target.
  if (edge.kind === "strength") {
    const baseLabel = checkTierLabel(bonus.baseTier);
    const rollLabel = `${baseLabel} roll, ${edge.label} +${bonus.bonus}`;
    if (isNatural) {
      return `${rollLabel}: natural ${die} on d20 — ${bandLabel}`;
    }
    return `${rollLabel}: ${die} + ${bonus.bonus} = ${die + bonus.bonus} (needs ${bonus.baseTarget}+) — ${bandLabel}`;
  }

  // Weakness: show the final tier, the penalty, and the raw-die target.
  const rollLabel = `${tierLabel} roll, weak: ${edge.label} −${Math.abs(bonus.bonus)}`;
  if (isNatural) {
    return `${rollLabel}: natural ${die} on d20 — ${bandLabel}`;
  }
  return `${rollLabel}: ${die} on d20 (needs ${bonus.finalTarget}+) — ${bandLabel}`;
}

export interface StoredRollFormatInput {
  dice: readonly number[];
  total: number;
  band: CheckBand;
  // Effective (edge-shifted) tier of the offer; null when unknown.
  tier: CheckTier | null;
  // Stored base tier of the offer; null when unknown.
  baseTier: CheckTier | null;
  edge: CheckEdge | null;
  // The offer's backOff value; "none" marks a forced check.
  backOff: CheckBackOff | null;
  // True when code rolled the check inside the offering act (instant check).
  instant: boolean;
}

export interface StoredRollFormat {
  band: CheckBand;
  bandLabel: string;
  // Screen title for the result.
  title: string;
  // The canonical plain-text roll line. Screen, copy, and Markdown all render
  // this exact string, so copied and exported values always match the screen.
  line: string;
  // "natural 20" or "natural 1" when the stored die is a natural, else null.
  naturalNote: string | null;
  // The stored raw die face text.
  dieFace: string;
  // The stored total (the result stamp).
  total: number;
  instant: boolean;
  forced: boolean;
  // Never true for a forced check: forced hints never offer Back off.
  backOffAllowed: boolean;
}

// Formats one stored roll for every surface. All values come from the stored
// die, bonus, total, and band; nothing is re-rolled or re-derived from the
// model.
export function formatStoredRoll(input: StoredRollFormatInput): StoredRollFormat {
  const bandLabel = CHECK_BAND_LABELS[input.band];
  const die = input.dice.length === 1 ? input.dice[0] : null;
  const naturalNote = die === 20 ? "natural 20" : die === 1 ? "natural 1" : null;
  const dieFace = die !== null ? String(die) : input.dice.join(" + ");
  const forced = input.backOff === "none";
  return {
    band: input.band,
    bandLabel,
    title: bandLabel,
    line: storedRollLine({
      tier: input.tier,
      baseTier: input.baseTier,
      edge: input.edge,
      dice: input.dice,
      total: input.total,
      band: input.band,
    }),
    naturalNote,
    dieFace,
    total: input.total,
    instant: input.instant,
    forced,
    backOffAllowed: !forced,
  };
}
