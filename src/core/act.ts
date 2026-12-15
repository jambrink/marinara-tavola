import type { ValidationIssue } from "./issues.ts";
import type { Notice } from "./notices.ts";
import { failureSemanticIssues, repairIssuesForOutcome } from "./opening.ts";
import {
  existingFromSnapshot,
  isStateCapacityFailure,
  reduceSnapshotResponse,
  type ReduceSnapshotFailure,
  type ReduceSnapshotSuccess,
} from "./reducer.ts";
import {
  validateModelResponse,
  type ExistingRecords,
  type ProbeResponse,
  type ValidatedChanges,
} from "./response.ts";
import { tagSemanticIssue } from "./semantic-effects.ts";
import type { WorldSnapshot } from "./world.ts";

export interface ActReduceOptions {
  rngKey: string;
  parent: WorldSnapshot;
  storyPoint?: number;
  rulesVersion?: number;
  notices?: readonly Notice[];
}

export type ActSuccess = ReduceSnapshotSuccess;
export type ActFailure = ReduceSnapshotFailure;
export type ActReduceResult = ActSuccess | ActFailure;

export function reduceAct(response: ProbeResponse, options: ActReduceOptions): ActReduceResult {
  return reduceSnapshotResponse(response, { ...options, kind: "act" });
}

export interface ActOutcomeOptions {
  raw: unknown;
  probeId: string;
  rngKey: string;
  parent: WorldSnapshot;
  storyPoint?: number;
  rulesVersion?: number;
  existing?: ExistingRecords;
}

export type ActOutcome =
  | {
      ok: true;
      response: ProbeResponse;
      snapshot: WorldSnapshot;
      operations: ValidatedChanges;
      notices: Notice[];
      semanticErrors: ValidationIssue[];
    }
  | {
      ok: false;
      failure: "format" | "response_semantic" | "state_capacity";
      formatErrors: ValidationIssue[];
      semanticErrors: ValidationIssue[];
      notices: Notice[];
      failureCodes: string[];
    };

export function actRepairIssues(outcome: Extract<ActOutcome, { ok: false }>): ValidationIssue[] {
  return repairIssuesForOutcome(outcome, "incomplete_response");
}

// Ordinary Act path: one validator, then the shared sequential reducer.
export function evaluateActResponse(options: ActOutcomeOptions): ActOutcome {
  const existing = options.existing ?? existingFromSnapshot(options.parent);
  const validation = validateModelResponse(options.raw, {
    probeId: options.probeId,
    opening: false,
    act: true,
    existing,
  });
  if (!validation.ok) {
    return {
      ok: false,
      failure: "format",
      formatErrors: validation.formatErrors,
      semanticErrors: validation.semanticErrors,
      notices: validation.notices,
      failureCodes: validation.formatErrors.map((entry) => entry.code),
    };
  }
  const reduced = reduceAct(validation.value, {
    rngKey: options.rngKey,
    parent: options.parent,
    ...(options.storyPoint !== undefined ? { storyPoint: options.storyPoint } : {}),
    ...(options.rulesVersion !== undefined ? { rulesVersion: options.rulesVersion } : {}),
    notices: validation.notices,
  });
  if (!reduced.ok) {
    return {
      ok: false,
      failure: isStateCapacityFailure(reduced) ? "state_capacity" : "response_semantic",
      formatErrors: [],
      semanticErrors: [
        ...validation.semanticErrors,
        ...reduced.reducerIssues,
        ...failureSemanticIssues(
          reduced.failureCodes,
          reduced.issues,
          "The turn response could not be committed.",
        ),
      ].map(tagSemanticIssue),
      notices: reduced.notices,
      failureCodes: reduced.failureCodes,
    };
  }
  return {
    ok: true,
    response: validation.value,
    snapshot: reduced.snapshot,
    operations: reduced.operations,
    notices: reduced.notices,
    semanticErrors: [...validation.semanticErrors, ...reduced.reducerIssues].map(tagSemanticIssue),
  };
}
