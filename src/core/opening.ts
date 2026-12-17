import type { Notice } from "./notices.ts";
import { reduceSnapshotResponse, type ReduceSnapshotFailure, type ReduceSnapshotSuccess } from "./reducer.ts";
import type { ProbeResponse } from "./response.ts";
import type { WorldSnapshot } from "./world.ts";

export interface OpeningReduceOptions {
  rngKey: string;
  parent: WorldSnapshot;
  storyPoint?: number;
  rulesVersion?: number;
  notices?: readonly Notice[];
}

export type OpeningSuccess = ReduceSnapshotSuccess;
export type OpeningFailure = ReduceSnapshotFailure;
export type OpeningReduceResult = OpeningSuccess | OpeningFailure;

export function reduceOpening(response: ProbeResponse, options: OpeningReduceOptions): OpeningReduceResult {
  return reduceSnapshotResponse(response, { ...options, kind: "opening" });
}
