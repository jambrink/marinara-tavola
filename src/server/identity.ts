import { createHash } from "node:crypto";
import { canonicalJson } from "../core/canonical.ts";
import { SAFE_REQUEST_ID_PATTERN } from "../core/limits.ts";
import type { TurnRequestTuple } from "../core/turn.ts";

export { SAFE_REQUEST_ID_PATTERN as REQUEST_ID_PATTERN };

export function isValidJobId(value: unknown): value is string {
  return typeof value === "string" && SAFE_REQUEST_ID_PATTERN.test(value);
}

export function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

export function openingRequestTuple(): TurnRequestTuple {
  return {
    kind: "opening",
    parentRequestId: null,
    expectedHeadRequestId: null,
    regenerateTargetRequestId: null,
    action: null,
  };
}

export function requestHashForTuple(tuple: TurnRequestTuple): string {
  return sha256Hex(canonicalJson(tuple));
}

export function deriveRngKey(seed: string, turnId: string): string {
  return sha256Hex(`${seed}|turn|${turnId}`).slice(0, 32);
}
