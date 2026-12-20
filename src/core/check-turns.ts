import type { Notice } from "./notices.ts";
import { reduceSnapshotResponse, type ReduceSnapshotResult, type ReduceSnapshotSuccess } from "./reducer.ts";
import type { ProbeResponse } from "./response.ts";
import type { MoveSkipFrom } from "./moves.ts";
import type { RegenerationPolicy } from "./regenerate.ts";
import type { WorldSnapshot } from "./world.ts";

export function reduceRollResponse(
  response: ProbeResponse,
  options: {
    rngKey: string;
    parent: WorldSnapshot;
    storyPoint?: number;
    rulesVersion?: number;
    notices?: readonly Notice[];
    checkId: string;
    seed?: string | null;
    sha256?: ((value: string) => string) | null;
    regeneration?: RegenerationPolicy;
    skipFrom?: MoveSkipFrom | null;
    parentChapterReplanPressureId?: string | null;
  },
): ReduceSnapshotResult {
  return reduceSnapshotResponse(response, {
    kind: "roll",
    rngKey: options.rngKey,
    parent: options.parent,
    ...(options.storyPoint !== undefined ? { storyPoint: options.storyPoint } : {}),
    ...(options.rulesVersion !== undefined ? { rulesVersion: options.rulesVersion } : {}),
    ...(options.notices !== undefined ? { notices: options.notices } : {}),
    ...(options.seed !== undefined ? { seed: options.seed } : {}),
    ...(options.sha256 !== undefined ? { sha256: options.sha256 } : {}),
    ...(options.regeneration !== undefined ? { regeneration: options.regeneration } : {}),
    ...(options.skipFrom !== undefined ? { skipFrom: options.skipFrom } : {}),
    ...(options.parentChapterReplanPressureId !== undefined
      ? { parentChapterReplanPressureId: options.parentChapterReplanPressureId }
      : {}),
    checkId: options.checkId,
  });
}

export function reduceBackOffResponse(
  response: ProbeResponse,
  options: {
    rngKey: string;
    parent: WorldSnapshot;
    storyPoint?: number;
    rulesVersion?: number;
    notices?: readonly Notice[];
    checkId: string;
    seed?: string | null;
    sha256?: ((value: string) => string) | null;
    regeneration?: RegenerationPolicy;
    skipFrom?: MoveSkipFrom | null;
    parentChapterReplanPressureId?: string | null;
  },
): ReduceSnapshotResult {
  return reduceSnapshotResponse(response, {
    kind: "back_off",
    rngKey: options.rngKey,
    parent: options.parent,
    ...(options.storyPoint !== undefined ? { storyPoint: options.storyPoint } : {}),
    ...(options.rulesVersion !== undefined ? { rulesVersion: options.rulesVersion } : {}),
    ...(options.notices !== undefined ? { notices: options.notices } : {}),
    ...(options.seed !== undefined ? { seed: options.seed } : {}),
    ...(options.sha256 !== undefined ? { sha256: options.sha256 } : {}),
    ...(options.regeneration !== undefined ? { regeneration: options.regeneration } : {}),
    ...(options.skipFrom !== undefined ? { skipFrom: options.skipFrom } : {}),
    ...(options.parentChapterReplanPressureId !== undefined
      ? { parentChapterReplanPressureId: options.parentChapterReplanPressureId }
      : {}),
    checkId: options.checkId,
  });
}

export type { ReduceSnapshotSuccess };
