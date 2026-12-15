import { issue, type ValidationIssue } from "./issues.ts";
import type { Notice } from "./notices.ts";
import {
  existingFromSnapshot,
  failurePathForCode,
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

export interface OpeningOutcomeOptions {
  raw: unknown;
  probeId: string;
  rngKey: string;
  parent: WorldSnapshot;
  storyPoint?: number;
  rulesVersion?: number;
  existing?: ExistingRecords;
}

export type OpeningOutcome =
  | {
      ok: true;
      response: ProbeResponse;
      snapshot: WorldSnapshot;
      operations: ValidatedChanges;
      notices: Notice[];
      semanticErrors: ValidationIssue[];
      move: null;
    }
  | {
      ok: false;
      failure: "format" | "response_semantic" | "state_capacity";
      formatErrors: ValidationIssue[];
      semanticErrors: ValidationIssue[];
      notices: Notice[];
      failureCodes: string[];
    };

export function failureSemanticIssues(
  failureCodes: readonly string[],
  issues: readonly ValidationIssue[],
  message = "The opening response did not establish playable state.",
): ValidationIssue[] {
  const result = [...issues];
  const present = new Set(result.map((entry) => entry.code));
  for (const code of failureCodes) {
    if (present.has(code)) continue;
    result.push(issue(failurePathForCode(code), code, message));
    present.add(code);
  }
  return result;
}

export function repairIssuesForOutcome(
  outcome: {
    failure: string;
    formatErrors: ValidationIssue[];
    semanticErrors: ValidationIssue[];
    failureCodes: readonly string[];
  },
  fallbackCode: string,
): ValidationIssue[] {
  if (outcome.failure === "format") return [...outcome.formatErrors];
  const issues = outcome.semanticErrors.filter((entry) => entry.effect === "response_failed");
  const present = new Set(issues.map((entry) => entry.code));
  for (const code of outcome.failureCodes) {
    if (present.has(code)) continue;
    issues.push(issue(failurePathForCode(code), code, ""));
    present.add(code);
  }
  if (issues.length === 0) {
    issues.push(issue("", fallbackCode, ""));
  }
  return issues;
}

export function openingRepairIssues(outcome: Extract<OpeningOutcome, { ok: false }>): ValidationIssue[] {
  return repairIssuesForOutcome(outcome, "incomplete_opening");
}

// Shared opening path: one validator, then the pure reducer. The generator can
// call this and use the failure kind to decide whether the single repair runs.
export function evaluateOpeningResponse(options: OpeningOutcomeOptions): OpeningOutcome {
  const validation = validateModelResponse(options.raw, {
    probeId: options.probeId,
    opening: true,
    ...(options.existing !== undefined ? { existing: options.existing } : {}),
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
  const reduced = reduceOpening(validation.value, {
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
        ...failureSemanticIssues(reduced.failureCodes, reduced.issues),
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
    move: null,
  };
}

export { existingFromSnapshot };
