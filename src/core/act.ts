import type { Notice } from "./notices.ts";
import { reduceSnapshotResponse, type ReduceSnapshotFailure, type ReduceSnapshotSuccess } from "./reducer.ts";
import type { ProbeResponse } from "./response.ts";
import type { CheckSha256 } from "./check.ts";
import type { MoveSkipFrom } from "./moves.ts";
import type { RegenerationPolicy } from "./regenerate.ts";
import type { WorldSnapshot } from "./world.ts";

export interface ActReduceOptions {
  rngKey: string;
  parent: WorldSnapshot;
  storyPoint?: number;
  rulesVersion?: number;
  notices?: readonly Notice[];
  seed?: string | null;
  sha256?: CheckSha256 | null;
  skipFrom?: MoveSkipFrom | null;
  regeneration?: RegenerationPolicy;
}

export type ActSuccess = ReduceSnapshotSuccess;
export type ActFailure = ReduceSnapshotFailure;
export type ActReduceResult = ActSuccess | ActFailure;

export function reduceAct(response: ProbeResponse, options: ActReduceOptions): ActReduceResult {
  return reduceSnapshotResponse(response, { ...options, kind: "act" });
}
