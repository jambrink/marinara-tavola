import { SAVE_VERSION } from "./save-version.ts";

export const RULES_VERSION = SAVE_VERSION;

export interface RulesDirection {
  readonly idleActsBeforePush: number;
  readonly pushesBeforeCold: number;
  readonly replanMinGap: number;
  readonly mainTurnBeatActs: number;
  readonly mainConclusionBeatActs: number;
  readonly closingDirectionActs: number;
}

export interface RulesCaps {
  readonly npcs: number;
  readonly openQuests: number;
  readonly pressures: number;
  readonly activeFacts: number;
  readonly causeLog: number;
  readonly carriedEvents: number;
  readonly carriedClues: number;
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

// The only rules set in 0.3.0-beta.10. There is one save version and one rules
// version. The main arc gaps target about 34 acts per time-driven chapter:
// 12 acts to the turn beat, 10 to the conclusion beat, and 8 to the closing
// direction. After the closing direction, four consecutive idle fresh acts make
// world_resolves due on the next eligible fresh act. Deferral on pushes,
// checks, and pressure moves only makes a chapter longer.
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
    mainTurnBeatActs: 12,
    mainConclusionBeatActs: 10,
    closingDirectionActs: 8,
  }),
  caps: Object.freeze({
    // Lowered from 80 after the synthetic budget test: 70 NPCs with 8 knows
    // items of 40 characters each, 120 active facts, and 100 closed-fact stubs
    // fit the 160,000-character snapshot budget after closed facts trim, with
    // 16 characters to spare. Long campaigns with many closed facts can still
    // exceed the budget until closed-fact stubs are removed.
    npcs: 70,
    openQuests: 20,
    pressures: 12,
    activeFacts: 120,
    causeLog: 200,
    carriedEvents: 8,
    carriedClues: 40,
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
