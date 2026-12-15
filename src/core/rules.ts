export const RULES_VERSION = 1 as const;

export interface RulesCaps {
  readonly npcs: number;
  readonly openQuests: number;
  readonly pressures: number;
  readonly activeFacts: number;
  readonly causeLog: number;
  readonly carriedEvents: number;
}

export interface RulesBudgets {
  readonly snapshotCharacters: number;
  readonly turnCharacters: number;
}

export interface RulesTable {
  readonly version: typeof RULES_VERSION;
  readonly clockSegments: number;
  readonly pressureCadence: readonly number[];
  readonly moveDeliveriesBeforeOffscreen: number;
  readonly caps: RulesCaps;
  readonly budgets: RulesBudgets;
  readonly opening: {
    readonly pressuresRecommendedMin: number;
    readonly pressuresRecommendedMax: number;
    readonly pressuresMin: number;
    readonly beatsTargetMin: number;
    readonly beatsTargetMax: number;
    readonly choicesTargetMin: number;
    readonly choicesTargetMax: number;
  };
}

const RULES_V1_OBJECT: RulesTable = Object.freeze({
  version: RULES_VERSION,
  clockSegments: 4,
  pressureCadence: Object.freeze([3, 4, 5, 6]),
  // A move survives one committed model delivery without shown/changed
  // acknowledgment. The second committed delivery records it offscreen.
  moveDeliveriesBeforeOffscreen: 2,
  caps: Object.freeze({
    npcs: 60,
    openQuests: 20,
    pressures: 4,
    activeFacts: 120,
    causeLog: 200,
    carriedEvents: 8,
  }),
  budgets: Object.freeze({
    snapshotCharacters: 160000,
    turnCharacters: 200000,
  }),
  opening: Object.freeze({
    pressuresRecommendedMin: 2,
    pressuresRecommendedMax: 3,
    pressuresMin: 1,
    beatsTargetMin: 4,
    beatsTargetMax: 8,
    choicesTargetMin: 2,
    choicesTargetMax: 4,
  }),
});

const RULES_BY_VERSION: Readonly<Record<number, RulesTable>> = Object.freeze({
  1: RULES_V1_OBJECT,
});

export const RULES_V1 = RULES_V1_OBJECT;

export function rulesForVersion(version: number): RulesTable | null {
  return RULES_BY_VERSION[version] ?? null;
}

export function pressureCadenceForVersion(version: number, acceptedIndex: number): number | null {
  const rules = rulesForVersion(version);
  if (!rules) return null;
  if (!Number.isInteger(acceptedIndex) || acceptedIndex < 0) return null;
  const cadence = rules.pressureCadence[acceptedIndex];
  if (cadence === undefined) return null;
  return cadence;
}
