import { clonePendingCheck, type PendingCheck } from "./check.ts";
import { cloneTurnMove, type TurnMove } from "./moves.ts";
import type { ValidatedPressureCreate } from "./response.ts";
import type { TurnDocument } from "./turn.ts";
import type { WorldPlan } from "./world.ts";

// Pure regeneration copy policy helpers. This module has no I/O and no Node
// imports. The copied facts are taken from the stored target Turn so other
// callers (including import validation) can reuse the same stored-outcome
// policy.

export interface RegenerationPolicy {
  // Present only for regenerated offering act Turns. null means the target had
  // no check, so the sibling cannot add one.
  copiedCheck?: PendingCheck | null;
  // The target's stored world-move outcome, or null when the target had no move.
  storedMove: TurnMove | null;
}

export function copiedCheckForTarget(target: TurnDocument): PendingCheck | null {
  if (target.kind !== "act") return null;
  if (target.response.check === undefined) return null;
  if (target.stateAfter.pendingCheck === null) return null;
  return clonePendingCheck(target.stateAfter.pendingCheck);
}

export function copiedMoveForTarget(target: TurnDocument): TurnMove | null {
  if (target.kind === "opening" || target.kind === "correction") return null;
  return target.move === null ? null : cloneTurnMove(target.move);
}

// A regenerated opening copies the target's unchanged Plan and complete
// code-owned pressure-create operation exactly.
export function copiedOpeningPlanForTarget(target: TurnDocument): WorldPlan | null {
  if (target.kind !== "opening") return null;
  return {
    ...target.stateAfter.plan,
    threads: target.stateAfter.plan.threads.map((thread) => ({ ...thread })),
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
