import { canonicalJson } from "./canonical.ts";
import { clonePendingCheck, type CheckOffer, type PendingCheck } from "./check.ts";
import { makeNotice, type Notice } from "./notices.ts";
import { cloneTurnMove, type TurnMove } from "./moves.ts";
import type { ValidatedMoveAck } from "./response.ts";
import type { TurnDocument } from "./turn.ts";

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

export function regenerationCheckNotice(
  modelCheck: CheckOffer | undefined,
  copiedCheck: PendingCheck | null,
): Notice | null {
  if (!modelCheck) return null;
  if (copiedCheck !== null && canonicalJson(modelCheck) === canonicalJson(copiedCheck.offer)) return null;
  if (copiedCheck !== null) {
    return makeNotice(
      "regenerate_check_ignored",
      "check",
      "A different check was ignored because the regenerated turn reuses the stored check offer.",
    );
  }
  return makeNotice(
    "regenerate_check_ignored",
    "check",
    "A new check was ignored because this regenerated turn cannot add a check.",
  );
}

export function regenerationMoveAckNotice(
  modelAck: ValidatedMoveAck | undefined,
  storedMove: TurnMove | null,
): Notice | null {
  if (!modelAck) return null;
  if (storedMove === null) return null;
  const same =
    storedMove.ack !== undefined && modelAck.moveId === storedMove.id && modelAck.outcome === storedMove.ack;
  if (same) return null;
  return makeNotice(
    "regenerate_move_ack_ignored",
    "moveAck",
    "A conflicting world move acknowledgement was ignored because the regenerated turn reuses the stored move outcome.",
  );
}
