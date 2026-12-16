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
  responseSemanticFailures,
  validateModelResponse,
  type ExistingRecords,
  type ProbeResponse,
  type ValidatedChanges,
} from "./response.ts";
import { tagSemanticIssue } from "./semantic-effects.ts";
import { cloneCheckOffer, type CheckSha256 } from "./check.ts";
import type { ChoiceKind } from "./limits.ts";
import { deliveredMoveIdForTurn, type TurnMove } from "./moves.ts";
import { regenerationCheckNotice, regenerationMoveAckNotice, type RegenerationPolicy } from "./regenerate.ts";
import { rulesForVersion, RULES_VERSION } from "./rules.ts";
import type { WorldSnapshot } from "./world.ts";

export interface ActReduceOptions {
  rngKey: string;
  parent: WorldSnapshot;
  storyPoint?: number;
  rulesVersion?: number;
  notices?: readonly Notice[];
  seed?: string | null;
  sha256?: CheckSha256;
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
  actionKind?: ChoiceKind;
  seed?: string | null;
  sha256?: CheckSha256;
  regeneration?: RegenerationPolicy;
}

export type ActOutcome =
  | {
      ok: true;
      response: ProbeResponse;
      snapshot: WorldSnapshot;
      operations: ValidatedChanges;
      notices: Notice[];
      semanticErrors: ValidationIssue[];
      move: TurnMove | null;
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
  const rulesVersion = options.rulesVersion ?? RULES_VERSION;
  const storyPoint = options.storyPoint ?? options.parent.storyPoint + 1;
  const rules = rulesForVersion(rulesVersion);
  const regeneration = options.regeneration;
  const copiedCheck = regeneration ? (regeneration.copiedCheck ?? null) : null;
  const storedMove = regeneration ? regeneration.storedMove : null;
  const deliveredMoveId =
    regeneration !== undefined
      ? (storedMove?.id ?? null)
      : rules && options.parent.schemaVersion === 1
        ? deliveredMoveIdForTurn({
            parent: options.parent,
            storyPoint,
            rulesVersion,
            rules,
            seed: options.seed ?? null,
            sha256: options.sha256 ?? null,
          })
        : null;
  const validation = validateModelResponse(options.raw, {
    probeId: options.probeId,
    opening: false,
    existing,
    deliveredMoveId,
    ...(options.actionKind !== undefined ? { actionKind: options.actionKind } : {}),
    ...(regeneration !== undefined && copiedCheck !== null ? { copiedCheckSatisfied: true } : {}),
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
  let responseValue: ProbeResponse = validation.value;
  const extraNotices: Notice[] = [];
  if (regeneration !== undefined) {
    if (validation.value.check !== undefined) {
      const notice = regenerationCheckNotice(validation.value.check, copiedCheck);
      if (notice) extraNotices.push(notice);
    }
    if (validation.value.moveAck !== undefined) {
      const notice = regenerationMoveAckNotice(validation.value.moveAck, storedMove);
      if (notice) extraNotices.push(notice);
    }
    const { check: _modelCheck, moveAck: _modelAck, ...rest } = validation.value;
    responseValue = copiedCheck !== null ? { ...rest, check: cloneCheckOffer(copiedCheck.offer) } : rest;
  }
  const noticesForReduce = [...validation.notices, ...extraNotices];
  const responseFailures = responseSemanticFailures(responseValue, {
    opening: false,
    ...(options.actionKind !== undefined ? { actionKind: options.actionKind } : {}),
  });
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
      notices: noticesForReduce,
      failureCodes,
    };
  }
  const reduced = reduceAct(responseValue, {
    rngKey: options.rngKey,
    parent: options.parent,
    ...(options.storyPoint !== undefined ? { storyPoint: options.storyPoint } : {}),
    ...(options.rulesVersion !== undefined ? { rulesVersion: options.rulesVersion } : {}),
    ...(options.seed !== undefined ? { seed: options.seed } : {}),
    ...(options.sha256 !== undefined ? { sha256: options.sha256 } : {}),
    notices: noticesForReduce,
    ...(regeneration !== undefined ? { regeneration } : {}),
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
    response: reduced.snapshot.pendingCheck
      ? { ...responseValue, check: reduced.snapshot.pendingCheck.offer }
      : responseValue,
    snapshot: reduced.snapshot,
    operations: reduced.operations,
    notices: reduced.notices,
    semanticErrors: [...validation.semanticErrors, ...reduced.reducerIssues].map(tagSemanticIssue),
    move: reduced.move,
  };
}
