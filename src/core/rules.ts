import { SAVE_VERSION } from "./save-version.ts";

export const RULES_VERSION = SAVE_VERSION;

export interface RulesDirection {
  readonly idleActsBeforePush: number;
  readonly pushesBeforeCold: number;
  readonly replanMinGap: number;
}

export interface RulesCaps {
  readonly npcs: number;
  readonly openQuests: number;
  readonly pressures: number;
  readonly activeFacts: number;
  readonly causeLog: number;
  readonly carriedEvents: number;
  readonly sceneFacts: number;
  readonly planThreads: number;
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
  readonly direction: RulesDirection;
  readonly caps: RulesCaps;
  readonly budgets: RulesBudgets;
}

// The only rules set in 0.3.0-beta.4. There is one save version and one rules
// version.
export const RULES: RulesTable = Object.freeze({
  version: RULES_VERSION,
  clockSegments: 4,
  pressureCadence: Object.freeze([4]),
  // A move survives one committed model delivery without shown
  // acknowledgment. The second committed delivery records it offscreen.
  moveDeliveriesBeforeOffscreen: 2,
  direction: Object.freeze({
    idleActsBeforePush: 3,
    pushesBeforeCold: 2,
    replanMinGap: 3,
  }),
  caps: Object.freeze({
    npcs: 60,
    openQuests: 20,
    pressures: 1,
    activeFacts: 120,
    causeLog: 200,
    carriedEvents: 8,
    sceneFacts: 8,
    planThreads: 3,
  }),
  budgets: Object.freeze({
    snapshotCharacters: 160000,
    turnCharacters: 200000,
  }),
});

export function rulesForVersion(version: number): RulesTable | null {
  return version === RULES_VERSION ? RULES : null;
}

export function pressureCadenceForVersion(version: number, acceptedIndex: number): number | null {
  const rules = rulesForVersion(version);
  if (!rules) return null;
  if (!Number.isInteger(acceptedIndex) || acceptedIndex < 0) return null;
  const cadence = rules.pressureCadence[acceptedIndex];
  if (cadence === undefined) return null;
  return cadence;
}
