import { SAVE_VERSION } from "./save-version.ts";

export const RULES_VERSION = SAVE_VERSION;

export interface RulesDirection {
  readonly idleActsBeforePush: number;
  readonly pushesBeforeCold: number;
  readonly replanMinGap: number;
  readonly mainTurnBeatActs: number;
  readonly mainConclusionBeatActs: number;
  readonly closingDirectionActs: number;
  readonly arrivalHoldUntilActs: number;
  readonly finaleLimitActs: number;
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

// The only rules set in 0.3.0-beta.12. There is one save version and one rules
// version. The shortest time-driven chapter is about 29 acts: 12 acts to the
// turn beat, 10 to the conclusion approach, 2 to the arrival, then 4 idle acts
// and 1 more act. A narrow win hold (arrivalHold: success-band roll or resolved
// quest on the parent Turn, never thread progress) holds arrival only through
// N+3 (arrivalHoldUntilActs). After the arrival, world_resolves is due on the
// first eligible fresh act with finaleIdleActs >= 4 or
// actCount - closingDirectionAct >= finaleLimitActs (12), unless a higher
// priority direction applies or main already closed. Check offers and delivered
// moves still increment actCount on fresh acts and defer selection. No hold
// blocks world_resolves. A valid player close on the approach from turned
// (startsFinale) sets a pending chapter end for the next aftermath. On
// world_resolves, only an explicit main close with non-empty finaleHow is the
// player's choice. Both world_resolves branches end the chapter (and a final
// story) on that turn at once with one ending and no pending chapter end.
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
    closingDirectionActs: 2,
    arrivalHoldUntilActs: 3,
    finaleLimitActs: 12,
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
