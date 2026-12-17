// Test helpers that drive the production Records validator and the pure
// reduction APIs. They mirror the server's validation-then-reduction order.
import { cloneCheckOffer } from "../src/core/check.ts";
import { existingFromSnapshot, isStateCapacityFailure } from "../src/core/reducer.ts";
import { reduceOpening } from "../src/core/opening.ts";
import { reduceAct } from "../src/core/act.ts";
import { reduceRollResponse, reduceBackOffResponse } from "../src/core/check-turns.ts";
import { validateRecordsResponse } from "../src/core/response.ts";

function validate(raw, options, opening) {
  return validateRecordsResponse(raw, {
    probeId: options.probeId,
    opening,
    existing: options.existing ?? existingFromSnapshot(options.parent),
    parentSceneLocation: options.parent.scene?.location ?? "Location not recorded",
  });
}

function formatFailure(validation) {
  return {
    ok: false,
    failure: "format",
    formatErrors: validation.formatErrors,
    semanticErrors: validation.semanticErrors,
    notices: validation.notices,
    failureCodes: validation.formatErrors.map((entry) => entry.code),
  };
}

function reduceFailure(reduced) {
  return {
    ok: false,
    failure: isStateCapacityFailure(reduced) ? "state_capacity" : "response_semantic",
    formatErrors: [],
    semanticErrors: reduced.reducerIssues,
    notices: reduced.notices,
    failureCodes: reduced.failureCodes,
  };
}

export function openingOutcome(options) {
  const validation = validate(options.raw, options, true);
  if (!validation.ok) return formatFailure(validation);
  const reduced = reduceOpening(validation.value, {
    rngKey: options.rngKey,
    parent: options.parent,
    ...(options.storyPoint !== undefined ? { storyPoint: options.storyPoint } : {}),
    ...(options.rulesVersion !== undefined ? { rulesVersion: options.rulesVersion } : {}),
    notices: validation.notices,
  });
  if (!reduced.ok) return reduceFailure(reduced);
  return {
    ok: true,
    response: validation.value,
    snapshot: reduced.snapshot,
    operations: reduced.operations,
    notices: reduced.notices,
    semanticErrors: validation.semanticErrors,
    move: null,
  };
}

export function actOutcome(options) {
  const validation = validate(options.raw, options, false);
  if (!validation.ok) return formatFailure(validation);
  const regeneration = options.regeneration;
  const copiedCheck = regeneration ? (regeneration.copiedCheck ?? null) : null;
  let responseValue = validation.value;
  if (regeneration !== undefined) {
    if (copiedCheck !== null) {
      responseValue = { ...responseValue, check: cloneCheckOffer(copiedCheck.offer) };
    }
  } else if (options.decidedCheck) {
    responseValue = { ...responseValue, check: cloneCheckOffer(options.decidedCheck) };
  }
  const reduced = reduceAct(responseValue, {
    rngKey: options.rngKey,
    parent: options.parent,
    ...(options.storyPoint !== undefined ? { storyPoint: options.storyPoint } : {}),
    ...(options.rulesVersion !== undefined ? { rulesVersion: options.rulesVersion } : {}),
    ...(options.seed !== undefined ? { seed: options.seed } : {}),
    ...(options.sha256 !== undefined ? { sha256: options.sha256 } : {}),
    ...(options.skipFrom !== undefined ? { skipFrom: options.skipFrom } : {}),
    ...(regeneration !== undefined ? { regeneration } : {}),
    notices: validation.notices,
  });
  if (!reduced.ok) return reduceFailure(reduced);
  const response = reduced.snapshot.pendingCheck
    ? { ...responseValue, check: reduced.snapshot.pendingCheck.offer }
    : responseValue;
  return {
    ok: true,
    response,
    snapshot: reduced.snapshot,
    operations: reduced.operations,
    notices: reduced.notices,
    semanticErrors: validation.semanticErrors,
    move: reduced.move,
  };
}

export function rollOutcome(options) {
  const pending = options.parent.pendingCheck ?? null;
  if (!pending || pending.id !== options.checkId) {
    return {
      ok: false,
      failure: "invalid_request",
      formatErrors: [],
      semanticErrors: [],
      notices: [],
      failureCodes: ["check.not_pending"],
    };
  }
  const validation = validate(options.raw, options, false);
  if (!validation.ok) return formatFailure(validation);
  const responseValue = { ...validation.value, check: cloneCheckOffer(pending.offer) };
  const reduced = reduceRollResponse(responseValue, {
    rngKey: options.rngKey,
    parent: options.parent,
    ...(options.storyPoint !== undefined ? { storyPoint: options.storyPoint } : {}),
    ...(options.rulesVersion !== undefined ? { rulesVersion: options.rulesVersion } : {}),
    ...(options.seed !== undefined ? { seed: options.seed } : {}),
    ...(options.sha256 !== undefined ? { sha256: options.sha256 } : {}),
    ...(options.regeneration !== undefined ? { regeneration: options.regeneration } : {}),
    ...(options.skipFrom !== undefined ? { skipFrom: options.skipFrom } : {}),
    notices: validation.notices,
    checkId: options.checkId,
  });
  if (!reduced.ok) return reduceFailure(reduced);
  const roll = {
    checkId: pending.id,
    dice: [...pending.result.dice],
    total: pending.result.total,
    band: pending.result.band,
  };
  return {
    ok: true,
    response: responseValue,
    snapshot: reduced.snapshot,
    operations: reduced.operations,
    notices: reduced.notices,
    semanticErrors: validation.semanticErrors,
    roll,
    move: reduced.move,
  };
}

export function backOffOutcome(options) {
  const pending = options.parent.pendingCheck ?? null;
  if (!pending || pending.id !== options.checkId) {
    return {
      ok: false,
      failure: "invalid_request",
      formatErrors: [],
      semanticErrors: [],
      notices: [],
      failureCodes: ["check.not_pending"],
    };
  }
  const validation = validate(options.raw, options, false);
  if (!validation.ok) return formatFailure(validation);
  const responseValue = validation.value;
  const reduced = reduceBackOffResponse(responseValue, {
    rngKey: options.rngKey,
    parent: options.parent,
    ...(options.storyPoint !== undefined ? { storyPoint: options.storyPoint } : {}),
    ...(options.rulesVersion !== undefined ? { rulesVersion: options.rulesVersion } : {}),
    ...(options.seed !== undefined ? { seed: options.seed } : {}),
    ...(options.sha256 !== undefined ? { sha256: options.sha256 } : {}),
    ...(options.regeneration !== undefined ? { regeneration: options.regeneration } : {}),
    ...(options.skipFrom !== undefined ? { skipFrom: options.skipFrom } : {}),
    notices: validation.notices,
    checkId: options.checkId,
  });
  if (!reduced.ok) return reduceFailure(reduced);
  return {
    ok: true,
    response: responseValue,
    snapshot: reduced.snapshot,
    operations: reduced.operations,
    notices: reduced.notices,
    semanticErrors: validation.semanticErrors,
    move: reduced.move,
  };
}
