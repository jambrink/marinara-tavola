// Test helpers that drive the production Records validator and the pure
// reduction APIs. They mirror the server's validation-then-reduction order.
import { CHECK_TIER_TABLE, cloneCheckOffer, isInstantOffer } from "../src/core/check.ts";
import { existingFromSnapshot, isStateCapacityFailure } from "../src/core/reducer.ts";
import { reduceOpening } from "../src/core/opening.ts";
import { reduceAct } from "../src/core/act.ts";
import { reduceRollResponse, reduceBackOffResponse } from "../src/core/check-turns.ts";
import { validateRecordsResponse } from "../src/core/response.ts";

export function checkTierFields(tier, overrides = {}) {
  const row = CHECK_TIER_TABLE[tier];
  return {
    count: row.count,
    sides: row.sides,
    successAt: row.successAt,
    baseTier: tier,
    edge: null,
    backOff: "allowed",
    ...overrides,
  };
}

const DEFAULT_OPENING_PLAN = {
  mode: "opening",
  draft: {
    hook: "Main hook",
    opening: "Opening scene",
    threads: [
      {
        title: "Main thread",
        objective: "Main objective",
        lead: "Main lead",
        secret: "Main secret",
        turn: "Main turn",
        conclusion: "Main conclusion",
      },
    ],
    pressures: [],
  },
};

function validate(raw, options, opening) {
  return validateRecordsResponse(raw, {
    probeId: options.probeId,
    opening,
    existing: options.existing ?? existingFromSnapshot(options.parent),
    parentSceneLocation: options.parent.scene?.location ?? "Location not recorded",
    parentTime: options.parent.time,
    ...(options.playerName !== undefined ? { playerName: options.playerName } : {}),
    ...(options.checkPending !== undefined ? { checkPending: options.checkPending } : {}),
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
    plan: options.plan ?? DEFAULT_OPENING_PLAN,
    ...(options.recordsFailed !== undefined ? { recordsFailed: options.recordsFailed } : {}),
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
    chapterEnd: reduced.chapterEnd,
  };
}

export { DEFAULT_OPENING_PLAN };

export function actOutcome(options) {
  const regeneration = options.regeneration;
  const copiedCheck = regeneration ? (regeneration.copiedCheck ?? null) : null;
  const checkPending =
    Boolean(copiedCheck) || Boolean(options.decidedCheck && !isInstantOffer(options.decidedCheck));
  const validation = validate(
    options.raw,
    { ...options, checkPending: options.checkPending ?? checkPending },
    false,
  );
  if (!validation.ok) return formatFailure(validation);
  let responseValue = validation.value;
  if (regeneration !== undefined) {
    if (copiedCheck !== null) {
      responseValue = { ...responseValue, check: cloneCheckOffer(copiedCheck.offer) };
    } else if (regeneration.copiedActRoll != null) {
      responseValue = { ...responseValue, check: cloneCheckOffer(regeneration.copiedActRoll.offer) };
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
    ...(options.plan !== undefined ? { plan: options.plan } : {}),
    ...(options.deliveredPushThreadId !== undefined
      ? { deliveredPushThreadId: options.deliveredPushThreadId }
      : {}),
    ...(options.direction !== undefined ? { direction: options.direction } : {}),
    ...(options.moveHold !== undefined ? { moveHold: options.moveHold } : {}),
    ...(options.recordsFailed !== undefined ? { recordsFailed: options.recordsFailed } : {}),
    notices: validation.notices,
  });
  if (!reduced.ok) return reduceFailure(reduced);
  const response = reduced.snapshot.pendingCheck
    ? { ...responseValue, check: reduced.snapshot.pendingCheck.offer, suggestions: [] }
    : reduced.resolvedOffer !== null
      ? { ...responseValue, check: reduced.resolvedOffer }
      : responseValue;
  return {
    ok: true,
    response,
    snapshot: reduced.snapshot,
    operations: reduced.operations,
    notices: reduced.notices,
    semanticErrors: validation.semanticErrors,
    move: reduced.move,
    chapterEnd: reduced.chapterEnd,
    chapterChoice: reduced.chapterChoice,
    roll: reduced.roll,
    resolvedOffer: reduced.resolvedOffer,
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
    ...(options.direction !== undefined ? { direction: options.direction } : {}),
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
    chapterEnd: reduced.chapterEnd,
    chapterChoice: reduced.chapterChoice,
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
    ...(options.direction !== undefined ? { direction: options.direction } : {}),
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
    chapterEnd: reduced.chapterEnd,
    chapterChoice: reduced.chapterChoice,
  };
}
