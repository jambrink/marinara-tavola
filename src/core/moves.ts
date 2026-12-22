import { createHashUint32Stream, uniformInt, type CheckSha256 } from "./check.ts";
import { RNG_KEY_PATTERN, type MoveAckOutcome } from "./limits.ts";
import type { RulesTable } from "./rules.ts";
import {
  clonePendingMove,
  pressureMoveFor,
  type PendingMove,
  type WorldCarriedEvent,
  type WorldCauseLogCause,
  type WorldCauseLogEntry,
  type WorldPressure,
  type WorldSnapshot,
} from "./world.ts";

// Pure pressure-clock and world-move rules. This module has no I/O and no Node
// imports. Hashing is injected so tests and the server share the same code.

export const TURN_MOVE_OUTCOMES = ["shown", "deferred", "missing", "offscreen", "superseded"] as const;
export type TurnMoveOutcome = (typeof TURN_MOVE_OUTCOMES)[number];

// Established move resolution stored on a Turn document. The text is the move
// that was delivered to the GM in that Turn.
export interface TurnMove {
  id: string;
  pressureId: string;
  text: string;
  delivery: 1 | 2;
  outcome: TurnMoveOutcome;
  ack?: MoveAckOutcome;
}

export function cloneTurnMove(move: TurnMove): TurnMove {
  return {
    id: move.id,
    pressureId: move.pressureId,
    text: move.text,
    delivery: move.delivery,
    outcome: move.outcome,
    ...(move.ack !== undefined ? { ack: move.ack } : {}),
  };
}

export function moveIdFor(storyPoint: number, pressureId: string): string {
  return `move:${storyPoint}:${pressureId}`;
}

// A pressure is eligible at a new model Turn story point when it is active and
// either its cadence has elapsed since its last move or an accepted operation
// in the previous model Turn nudged it.
export function pressureEligibleForMove(pressure: WorldPressure, storyPoint: number): boolean {
  if (pressure.status !== "active") return false;
  if (storyPoint - pressure.lastMoveStoryPoint >= pressure.cadence) return true;
  return pressure.nudgedStoryPoint === storyPoint - 1;
}

function numericPressureId(id: string): number {
  const separator = id.indexOf(":");
  return separator === -1 ? Number.NaN : Number(id.slice(separator + 1));
}

export function eligiblePressuresForMove(
  pressures: readonly WorldPressure[],
  storyPoint: number,
): WorldPressure[] {
  return pressures
    .filter((pressure) => pressureEligibleForMove(pressure, storyPoint))
    .sort((left, right) => {
      const leftNumber = numericPressureId(left.id);
      const rightNumber = numericPressureId(right.id);
      if (leftNumber !== rightNumber) return leftNumber - rightNumber;
      return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
    });
}

export type MoveTurnKind = "opening" | "act" | "roll" | "back_off";

// The nearest non-correction ancestor used by selection spacing rules.
export interface MoveSkipFrom {
  kind: MoveTurnKind;
  moveShown: boolean;
  moveDelivered?: boolean;
  pushDelivered?: boolean;
}

export interface DeliveredMoveInput {
  parent: WorldSnapshot;
  storyPoint: number;
  rulesVersion: number;
  rules: RulesTable;
  seed?: string | null;
  sha256?: CheckSha256 | null;
  turnKind?: MoveTurnKind;
  skipFrom?: MoveSkipFrom | null;
  // Hold: select no new move and deliver no pending move this turn.
  moveHold: boolean;
}

export function shouldSkipMoveSelection(input: {
  turnKind?: MoveTurnKind;
  skipFrom?: MoveSkipFrom | null;
}): boolean {
  if (input.turnKind === "roll" || input.turnKind === "back_off") return true;
  const skipFrom = input.skipFrom ?? null;
  if (skipFrom === null) return false;
  return skipFrom.kind === "roll" || skipFrom.moveShown || skipFrom.pushDelivered === true;
}

export type DeliveredMoveResult =
  | { ok: true; move: PendingMove | null; selected: boolean }
  | { ok: false; code: "move.seed" | "move.sha256" };

// The move a non-opening model Turn delivers to the GM. An existing pending
// move is delivered unchanged. Otherwise selection runs only when no move is
// pending, Rules 2 does not skip it, and at least one pressure is eligible.
export function deliveredMoveForTurn(input: DeliveredMoveInput): DeliveredMoveResult {
  if (input.moveHold) return { ok: true, move: null, selected: false };
  if (input.parent.pendingMove !== null) {
    return { ok: true, move: clonePendingMove(input.parent.pendingMove), selected: false };
  }
  if (shouldSkipMoveSelection(input)) return { ok: true, move: null, selected: false };
  const eligible = eligiblePressuresForMove(input.parent.pressures, input.storyPoint);
  if (eligible.length === 0) return { ok: true, move: null, selected: false };
  if (typeof input.seed !== "string" || !RNG_KEY_PATTERN.test(input.seed)) {
    return { ok: false, code: "move.seed" };
  }
  if (typeof input.sha256 !== "function") {
    return { ok: false, code: "move.sha256" };
  }
  const material = `${input.seed}|move|${input.parent.rngKey}|${input.rulesVersion}`;
  const stream = createHashUint32Stream(material, input.sha256);
  const index = uniformInt(stream, eligible.length);
  const pressure = eligible[index] as WorldPressure;
  return {
    ok: true,
    selected: true,
    move: {
      id: moveIdFor(input.storyPoint, pressure.id),
      pressureId: pressure.id,
      text: pressureMoveFor(pressure),
      selectedStoryPoint: input.storyPoint,
      deliveries: 0,
    },
  };
}

export function deliveredMoveIdForTurn(input: DeliveredMoveInput): string | null {
  const delivered = deliveredMoveForTurn(input);
  if (!delivered.ok || delivered.move === null) return null;
  return delivered.move.id;
}

export interface PressureEffectState {
  pressures: WorldPressure[];
  carriedEvents: WorldCarriedEvent[];
  causeLog: WorldCauseLogEntry[];
  pendingMove: PendingMove | null;
}

// Deterministic carry cap: when the list is over the rules cap, drop the
// oldest carried event. A model Turn clears parent carry events before adding
// its own, so only a fixed-size rule can be reached.
export function pushCarriedEvent(
  state: PressureEffectState,
  rules: RulesTable,
  event: WorldCarriedEvent,
): void {
  state.carriedEvents.push(event);
  if (state.carriedEvents.length > rules.caps.carriedEvents) {
    state.carriedEvents.splice(0, state.carriedEvents.length - rules.caps.carriedEvents);
  }
}

export interface ClockAdvanceResult {
  advanced: boolean;
  triggered: boolean;
}

// Advances one pressure clock by exactly one segment. Active and dormant
// pressures are eligible; resolved and triggered pressures never advance or
// return. A full clock marks the pressure triggered, carries the stored
// consequence, and clears a pending move that named it. The cause log keeps
// its deterministic oldest-first cap.
export function advancePressureClock(
  state: PressureEffectState,
  input: {
    pressureId: string;
    storyPoint: number;
    ref: string;
    cause: WorldCauseLogCause;
    rules: RulesTable;
  },
): ClockAdvanceResult {
  const pressure = state.pressures.find((entry) => entry.id === input.pressureId);
  if (!pressure) return { advanced: false, triggered: false };
  if (pressure.status !== "active" && pressure.status !== "dormant") {
    return { advanced: false, triggered: false };
  }
  const segments = pressure.clock.segments;
  if (pressure.clock.filled >= segments) return { advanced: false, triggered: false };
  const filled = Math.min(segments, pressure.clock.filled + 1);
  pressure.clock = { segments, filled };
  state.causeLog.push({
    storyPoint: input.storyPoint,
    pressureId: pressure.id,
    ref: input.ref,
    cause: input.cause,
    filled,
    segments,
  });
  if (state.causeLog.length > input.rules.caps.causeLog) {
    state.causeLog.splice(0, state.causeLog.length - input.rules.caps.causeLog);
  }
  if (filled < segments) return { advanced: true, triggered: false };
  pressure.status = "triggered";
  pressure.recordsDormantAct = null;
  pushCarriedEvent(state, input.rules, {
    kind: "pressure_triggered",
    pressureId: pressure.id,
    consequence: pressure.consequence,
    storyPoint: input.storyPoint,
    ref: input.ref,
  });
  if (state.pendingMove !== null && state.pendingMove.pressureId === pressure.id) {
    state.pendingMove = null;
  }
  return { advanced: true, triggered: true };
}

export interface MoveAckInput {
  moveId: string;
  outcome: MoveAckOutcome;
}

// Applies the model's acknowledgment (or missing acknowledgment) for the move
// delivered in this Turn. A shown ack advances the pressure clock once and
// clears the move. Deferred or missing moves survive one committed
// delivery while their pressure is active; the second committed delivery
// records the move offscreen, advances the clock once, and clears it. If the
// pressure is resolved or triggered at resolution time the move is superseded:
// no clock, cause, or carry from the move, it is cleared, and a valid model ack
// is kept for traceability.
export function processMoveResolution(input: {
  state: PressureEffectState;
  delivered: PendingMove | null;
  ack: MoveAckInput | null;
  storyPoint: number;
  rules: RulesTable;
}): TurnMove | null {
  const delivered = input.delivered;
  if (!delivered) return null;
  const ack = input.ack !== null && input.ack.moveId === delivered.id ? input.ack : null;
  const ackOutcome = ack?.outcome ?? null;
  const delivery: 1 | 2 = delivered.deliveries === 0 ? 1 : 2;
  const pressure = input.state.pressures.find((entry) => entry.id === delivered.pressureId);
  if (!pressure || (pressure.status !== "active" && pressure.status !== "dormant")) {
    input.state.pendingMove = null;
    return {
      id: delivered.id,
      pressureId: delivered.pressureId,
      text: delivered.text,
      delivery,
      outcome: "superseded",
      ...(ackOutcome !== null ? { ack: ackOutcome } : {}),
    };
  }
  if (ackOutcome === "shown") {
    advancePressureClock(input.state, {
      pressureId: pressure.id,
      storyPoint: input.storyPoint,
      ref: delivered.id,
      cause: "move_shown",
      rules: input.rules,
    });
    pressure.lastMoveStoryPoint = input.storyPoint;
    input.state.pendingMove = null;
    return {
      id: delivered.id,
      pressureId: delivered.pressureId,
      text: delivered.text,
      delivery,
      outcome: "shown",
      ack: "shown",
    };
  }
  const deferred = ackOutcome === "deferred";
  const deliveries = delivered.deliveries + 1;
  if (deliveries >= input.rules.moveDeliveriesBeforeOffscreen) {
    advancePressureClock(input.state, {
      pressureId: pressure.id,
      storyPoint: input.storyPoint,
      ref: delivered.id,
      cause: "move_offscreen",
      rules: input.rules,
    });
    pressure.lastMoveStoryPoint = input.storyPoint;
    pushCarriedEvent(input.state, input.rules, {
      kind: "move_offscreen",
      pressureId: delivered.pressureId,
      text: delivered.text,
      storyPoint: input.storyPoint,
      ref: delivered.id,
    });
    input.state.pendingMove = null;
    return {
      id: delivered.id,
      pressureId: delivered.pressureId,
      text: delivered.text,
      delivery,
      outcome: "offscreen",
      ...(deferred ? { ack: "deferred" as const } : {}),
    };
  }
  // A pending move may stay pending only on an active pressure. A dormant
  // pressure cannot hold a pending move, so clear it defensively.
  if (pressure.status !== "active") {
    input.state.pendingMove = null;
    return {
      id: delivered.id,
      pressureId: delivered.pressureId,
      text: delivered.text,
      delivery,
      outcome: "superseded",
      ...(ackOutcome !== null ? { ack: ackOutcome } : {}),
    };
  }
  input.state.pendingMove = {
    id: delivered.id,
    pressureId: delivered.pressureId,
    text: delivered.text,
    selectedStoryPoint: delivered.selectedStoryPoint,
    deliveries: 1,
  };
  const outcome: TurnMoveOutcome = deferred ? "deferred" : "missing";
  return {
    id: delivered.id,
    pressureId: delivered.pressureId,
    text: delivered.text,
    delivery,
    outcome,
    ...(deferred ? { ack: "deferred" as const } : {}),
  };
}

// Reuses a stored Turn move outcome on a working pressure state. This is the
// pure stored-outcome copy used by regeneration (and later import checks)
// instead of re-running selection with a fresh acknowledgement. The clock,
// cause, carried-event, and pending-move effects follow the stored outcome, and
// the defensive no-resurrection guards match processMoveResolution.
export function applyStoredMoveOutcome(input: {
  state: PressureEffectState;
  stored: TurnMove;
  storyPoint: number;
  selectedStoryPoint: number;
  rules: RulesTable;
}): TurnMove {
  const { state, stored, storyPoint, rules } = input;
  const result = cloneTurnMove(stored);
  if (stored.outcome === "superseded") {
    state.pendingMove = null;
    return result;
  }
  const pressure = state.pressures.find((entry) => entry.id === stored.pressureId);
  const alive = pressure !== undefined && (pressure.status === "active" || pressure.status === "dormant");
  if (!alive) {
    state.pendingMove = null;
    return { ...result, outcome: "superseded" };
  }
  if (stored.outcome === "shown") {
    advancePressureClock(state, {
      pressureId: pressure.id,
      storyPoint,
      ref: stored.id,
      cause: "move_shown",
      rules,
    });
    pressure.lastMoveStoryPoint = storyPoint;
    state.pendingMove = null;
    return result;
  }
  if (stored.outcome === "offscreen") {
    advancePressureClock(state, {
      pressureId: pressure.id,
      storyPoint,
      ref: stored.id,
      cause: "move_offscreen",
      rules,
    });
    pressure.lastMoveStoryPoint = storyPoint;
    pushCarriedEvent(state, rules, {
      kind: "move_offscreen",
      pressureId: stored.pressureId,
      text: stored.text,
      storyPoint,
      ref: stored.id,
    });
    state.pendingMove = null;
    return result;
  }
  // Deferred or missing: the move survives only on an active pressure.
  if (pressure.status !== "active") {
    state.pendingMove = null;
    return { ...result, outcome: "superseded" };
  }
  state.pendingMove = {
    id: stored.id,
    pressureId: stored.pressureId,
    text: stored.text,
    selectedStoryPoint: input.selectedStoryPoint,
    deliveries: 1,
  };
  return result;
}
