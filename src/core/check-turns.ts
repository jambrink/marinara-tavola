import { cloneCheckOffer, type PendingCheck } from "./check.ts";
import { issue, type ValidationIssue } from "./issues.ts";
import type { Notice } from "./notices.ts";
import { failureSemanticIssues, repairIssuesForOutcome } from "./opening.ts";
import {
  existingFromSnapshot,
  isStateCapacityFailure,
  reduceSnapshotResponse,
  type ReduceSnapshotFailure,
  type ReduceSnapshotResult,
  type ReduceSnapshotSuccess,
} from "./reducer.ts";
import {
  responseSemanticFailures,
  validateModelResponse,
  type ExistingRecords,
  type ProbeResponse,
  type ValidatedChanges,
} from "./response.ts";
import { tagSemanticIssue } from "./semantic-effects.ts";
import type { TurnRoll } from "./turn.ts";
import type { WorldSnapshot } from "./world.ts";

export interface RollOutcomeOptions {
  raw: unknown;
  probeId: string;
  rngKey: string;
  parent: WorldSnapshot;
  checkId: string;
  storyPoint?: number;
  rulesVersion?: number;
  existing?: ExistingRecords;
}

export interface BackOffOutcomeOptions {
  raw: unknown;
  probeId: string;
  rngKey: string;
  parent: WorldSnapshot;
  checkId: string;
  storyPoint?: number;
  rulesVersion?: number;
  existing?: ExistingRecords;
}

export interface CheckTurnFailure {
  ok: false;
  failure: "format" | "response_semantic" | "state_capacity" | "invalid_request";
  formatErrors: ValidationIssue[];
  semanticErrors: ValidationIssue[];
  notices: Notice[];
  failureCodes: string[];
}

export type RollOutcome =
  | {
      ok: true;
      response: ProbeResponse;
      snapshot: WorldSnapshot;
      operations: ValidatedChanges;
      notices: Notice[];
      semanticErrors: ValidationIssue[];
      roll: TurnRoll;
    }
  | CheckTurnFailure;

export type BackOffOutcome =
  | {
      ok: true;
      response: ProbeResponse;
      snapshot: WorldSnapshot;
      operations: ValidatedChanges;
      notices: Notice[];
      semanticErrors: ValidationIssue[];
    }
  | CheckTurnFailure;

function noPendingCheck(checkId: string): CheckTurnFailure {
  const errors = [issue("checkId", "check.not_pending", "The request does not name the pending check.")].map(
    tagSemanticIssue,
  );
  return {
    ok: false,
    failure: "invalid_request",
    formatErrors: [],
    semanticErrors: errors,
    notices: [],
    failureCodes: ["check.not_pending"],
  };
}

function pendingCheckFor(parent: WorldSnapshot, checkId: string): PendingCheck | null {
  const pending = parent?.pendingCheck ?? null;
  if (!pending || pending.id !== checkId) return null;
  return pending;
}

function failureFromReduced(
  validation: { semanticErrors: ValidationIssue[] },
  reduced: ReduceSnapshotFailure,
): CheckTurnFailure {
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

export function reduceRollResponse(
  response: ProbeResponse,
  options: {
    rngKey: string;
    parent: WorldSnapshot;
    storyPoint?: number;
    rulesVersion?: number;
    notices?: readonly Notice[];
    checkId: string;
  },
): ReduceSnapshotResult {
  return reduceSnapshotResponse(response, {
    kind: "roll",
    rngKey: options.rngKey,
    parent: options.parent,
    ...(options.storyPoint !== undefined ? { storyPoint: options.storyPoint } : {}),
    ...(options.rulesVersion !== undefined ? { rulesVersion: options.rulesVersion } : {}),
    ...(options.notices !== undefined ? { notices: options.notices } : {}),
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
  },
): ReduceSnapshotResult {
  return reduceSnapshotResponse(response, {
    kind: "back_off",
    rngKey: options.rngKey,
    parent: options.parent,
    ...(options.storyPoint !== undefined ? { storyPoint: options.storyPoint } : {}),
    ...(options.rulesVersion !== undefined ? { rulesVersion: options.rulesVersion } : {}),
    ...(options.notices !== undefined ? { notices: options.notices } : {}),
    checkId: options.checkId,
  });
}

export function evaluateRollResponse(options: RollOutcomeOptions): RollOutcome {
  const pending = pendingCheckFor(options.parent, options.checkId);
  if (!pending) return noPendingCheck(options.checkId);
  const existing = options.existing ?? existingFromSnapshot(options.parent);
  const validation = validateModelResponse(options.raw, {
    probeId: options.probeId,
    opening: false,
    act: true,
    turnKind: "roll",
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
  const responseFailures = responseSemanticFailures(validation.value, { opening: false });
  if (responseFailures.length > 0) {
    const failureCodes = responseFailures.map((entry) => entry.code);
    return {
      ok: false,
      failure: "response_semantic",
      formatErrors: [],
      semanticErrors: failureSemanticIssues(
        failureCodes,
        validation.semanticErrors,
        "The turn response could not be committed.",
      ).map(tagSemanticIssue),
      notices: validation.notices,
      failureCodes,
    };
  }
  const reduced = reduceRollResponse(validation.value, {
    rngKey: options.rngKey,
    parent: options.parent,
    ...(options.storyPoint !== undefined ? { storyPoint: options.storyPoint } : {}),
    ...(options.rulesVersion !== undefined ? { rulesVersion: options.rulesVersion } : {}),
    notices: validation.notices,
    checkId: options.checkId,
  });
  if (!reduced.ok) return failureFromReduced(validation, reduced);
  const roll: TurnRoll = {
    checkId: pending.id,
    dice: [...pending.result.dice],
    total: pending.result.total,
    band: pending.result.band,
  };
  return {
    ok: true,
    response: { ...validation.value, check: cloneCheckOffer(pending.offer) },
    snapshot: reduced.snapshot,
    operations: reduced.operations,
    notices: reduced.notices,
    semanticErrors: [...validation.semanticErrors, ...reduced.reducerIssues].map(tagSemanticIssue),
    roll,
  };
}

export function evaluateBackOffResponse(options: BackOffOutcomeOptions): BackOffOutcome {
  const pending = pendingCheckFor(options.parent, options.checkId);
  if (!pending) return noPendingCheck(options.checkId);
  const existing = options.existing ?? existingFromSnapshot(options.parent);
  const validation = validateModelResponse(options.raw, {
    probeId: options.probeId,
    opening: false,
    act: true,
    turnKind: "back_off",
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
  const responseFailures = responseSemanticFailures(validation.value, { opening: false });
  if (responseFailures.length > 0) {
    const failureCodes = responseFailures.map((entry) => entry.code);
    return {
      ok: false,
      failure: "response_semantic",
      formatErrors: [],
      semanticErrors: failureSemanticIssues(
        failureCodes,
        validation.semanticErrors,
        "The turn response could not be committed.",
      ).map(tagSemanticIssue),
      notices: validation.notices,
      failureCodes,
    };
  }
  const reduced = reduceBackOffResponse(validation.value, {
    rngKey: options.rngKey,
    parent: options.parent,
    ...(options.storyPoint !== undefined ? { storyPoint: options.storyPoint } : {}),
    ...(options.rulesVersion !== undefined ? { rulesVersion: options.rulesVersion } : {}),
    notices: validation.notices,
    checkId: options.checkId,
  });
  if (!reduced.ok) return failureFromReduced(validation, reduced);
  return {
    ok: true,
    response: validation.value,
    snapshot: reduced.snapshot,
    operations: reduced.operations,
    notices: reduced.notices,
    semanticErrors: [...validation.semanticErrors, ...reduced.reducerIssues].map(tagSemanticIssue),
  };
}

export function rollRepairIssues(outcome: CheckTurnFailure): ValidationIssue[] {
  if (outcome.failure === "invalid_request") return [];
  return repairIssuesForOutcome(outcome, "incomplete_response");
}

export function backOffRepairIssues(outcome: CheckTurnFailure): ValidationIssue[] {
  if (outcome.failure === "invalid_request") return [];
  return repairIssuesForOutcome(outcome, "incomplete_response");
}

export type { ReduceSnapshotSuccess };
