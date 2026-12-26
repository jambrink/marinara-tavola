import {
  formatStoredRoll,
  type StoredRollFormat,
  type StoredRollFormatInput,
} from "../../core/roll-format.ts";
import type { ReaderTurnView } from "./types.ts";

// Reader page helpers shared by the play screen, copy, and Markdown export.
// Every roll line comes from the one shared stored-roll formatter, so the
// copied and exported values always match the screen exactly.

// The stored-roll formatter input for a reader Turn. An instant act Turn
// carries its check and roll on itself; a roll Turn joins its stored roll with
// the offering Turn's public check, resolved on the server or found on the same
// page. Returns null when the Turn has no stored roll.
export function rollFormatInputFor(
  turn: ReaderTurnView,
  pageTurns: readonly ReaderTurnView[],
): StoredRollFormatInput | null {
  const roll = turn.roll;
  if (roll === null) return null;
  let check = turn.check;
  if (check === null && turn.kind === "roll") {
    check = pageTurns.find((entry) => entry.check !== null && entry.check.id === roll.checkId)?.check ?? null;
  }
  return {
    dice: roll.dice,
    total: roll.total,
    band: roll.band,
    tier: check?.tier ?? null,
    baseTier: check?.baseTier ?? null,
    edge: check?.edge ?? null,
    backOff: check?.backOff ?? null,
    // Code rolls routine and easy checks inside the offering act; those turns
    // are act Turns that carry a stored roll.
    instant: turn.kind === "act",
  };
}

// The shared stored-roll format for a reader Turn, or null when the Turn has
// no stored roll. Screen, copy, and Markdown all render format.line.
export function formatReaderTurnRoll(
  turn: ReaderTurnView,
  pageTurns: readonly ReaderTurnView[],
): StoredRollFormat | null {
  const input = rollFormatInputFor(turn, pageTurns);
  return input === null ? null : formatStoredRoll(input);
}
