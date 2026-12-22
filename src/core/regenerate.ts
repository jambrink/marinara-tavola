import { cloneCheckOffer, clonePendingCheck, type CheckOffer, type PendingCheck } from "./check.ts";
import { cloneTurnMove, type TurnMove } from "./moves.ts";
import type { ValidatedPressureCreate } from "./response.ts";
import type { TurnDocument, TurnRoll } from "./turn.ts";
import type { WorldPlan } from "./world.ts";
import type { ChapterReplanCopy, TurnDirection } from "./arcs.ts";

// Pure regeneration copy policy helpers. This module has no I/O and no Node
// imports. The copied facts are taken from the stored target Turn so other
// callers (including import validation) can reuse the same stored-outcome
// policy.

export interface CopiedActRoll {
  offer: CheckOffer;
  roll: TurnRoll;
}

export interface RegenerationPolicy {
  // Present only for regenerated offering act Turns. null means the target had
  // no check, so the sibling cannot add one.
  copiedCheck?: PendingCheck | null;
  // Present only for a regenerated instant act Turn.
  copiedActRoll?: CopiedActRoll | null;
  // The target's stored world-move outcome, or null when the target had no move.
  storedMove: TurnMove | null;
  // Present only when the target act applied a chapter Replan or its fallback.
  copiedChapterReplan?: ChapterReplanCopy | null;
  // Present on regenerated acts: the target's Plan output-exhaustion marker,
  // or null when the target's Plan succeeded or had no active notice.
  copiedPlanOutputExhaustedAct?: number | null;
  // Present on regenerated turns: the target's stored due direction, or null
  // when the target had none.
  storedDirection?: TurnDirection | null;
}

export function copiedCheckForTarget(target: TurnDocument): PendingCheck | null {
  if (target.kind !== "act") return null;
  if (target.response.check === undefined) return null;
  if (target.stateAfter.pendingCheck === null) return null;
  return clonePendingCheck(target.stateAfter.pendingCheck);
}

export function copiedActRollForTarget(target: TurnDocument): CopiedActRoll | null {
  if (target.kind !== "act") return null;
  if (target.response.check === undefined) return null;
  if (target.roll === null) return null;
  return {
    offer: cloneCheckOffer(target.response.check),
    roll: {
      checkId: target.roll.checkId,
      dice: [...target.roll.dice],
      total: target.roll.total,
      band: target.roll.band,
    },
  };
}

export function copiedMoveForTarget(target: TurnDocument): TurnMove | null {
  if (target.kind === "opening" || target.kind === "correction") return null;
  return target.move === null ? null : cloneTurnMove(target.move);
}

export function copiedDirectionForTarget(target: TurnDocument): TurnDirection | null {
  if (target.direction === null || target.direction.kind !== "due") return null;
  return { ...target.direction };
}

// A regenerated opening copies the target's unchanged Plan and complete
// code-owned pressure-create operation exactly.
export function copiedOpeningPlanForTarget(target: TurnDocument): WorldPlan | null {
  if (target.kind !== "opening") return null;
  return {
    ...target.stateAfter.plan,
    threads: target.stateAfter.plan.threads.map((thread) => ({
      ...thread,
      ...(thread.cast !== undefined ? { cast: thread.cast.map((entry) => ({ ...entry })) } : {}),
    })),
  };
}

export function copiedChapterReplanForTarget(target: TurnDocument): ChapterReplanCopy | null {
  if (target.kind !== "act") return null;
  const copy = target.chapterReplanCopy;
  if (copy === null) return null;
  return {
    mode: copy.mode,
    plan: {
      ...copy.plan,
      threads: copy.plan.threads.map((thread) => ({
        ...thread,
        ...(thread.cast !== undefined ? { cast: thread.cast.map((entry) => ({ ...entry })) } : {}),
      })),
    },
    nextThreadCounter: copy.nextThreadCounter,
    closedIds: [...copy.closedIds],
    pressureCreate:
      copy.pressureCreate === null
        ? null
        : {
            ...copy.pressureCreate,
            clock: { ...copy.pressureCreate.clock },
            moves: [...copy.pressureCreate.moves] as [string, string, string, string],
          },
    pressureNotice: copy.pressureNotice,
    dropped: copy.dropped.map((entry) => ({ ...entry })),
  };
}

export function copiedOpeningPressureForTarget(target: TurnDocument): ValidatedPressureCreate | null {
  if (target.kind !== "opening") return null;
  const op = target.operations.pressures.find(
    (entry): entry is ValidatedPressureCreate => entry.op === "create",
  );
  if (!op) return null;
  return {
    ...op,
    clock: { ...op.clock },
    moves: [...op.moves] as [string, string, string, string],
    ...(op.status !== undefined ? { status: op.status } : {}),
  };
}
