import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { canonicalJson } from "../src/core/canonical.ts";
import { validateCampaignDocument, validateSavePointName, CAMPAIGN_LIMITS } from "../src/core/campaign.ts";
import { checkIdFor } from "../src/core/check.ts";
import { evaluateActResponse } from "../src/core/act.ts";
import { evaluateRollResponse, evaluateBackOffResponse } from "../src/core/check-turns.ts";
import { evaluateOpeningResponse } from "../src/core/opening.ts";
import {
  versionGroupForNode,
  isNodeInVersionGroup,
  targetCheckIdFor,
  targetCheckWasRevealed,
} from "../src/core/history.ts";
import { moveIdFor, applyStoredMoveOutcome } from "../src/core/moves.ts";
import { fitActMessages } from "../src/core/prompt.ts";
import { copiedCheckForTarget, copiedMoveForTarget } from "../src/core/regenerate.ts";
import { validateProgressDocument } from "../src/core/progress.ts";
import { validateTurnDocument } from "../src/core/turn.ts";
import { createEmptyWorldSnapshot, validateWorldSnapshot } from "../src/core/world.ts";

const NOW = "2026-12-15T00:00:00.000Z";
const SEED = "0123456789abcdef0123456789abcdef";
const CAMPAIGN_ID = "tavola:campaign:00000000-0000-4000-8000-000000000001";
const ROOT_TURN_ID = "tavola:turn:00000000-0000-4000-8000-000000000001";
const ACT_TURN_ID = "tavola:turn:00000000-0000-4000-8000-000000000002";
const ACT_TURN_B_ID = "tavola:turn:00000000-0000-4000-8000-000000000003";
const ROLL_TURN_ID = "tavola:turn:00000000-0000-4000-8000-000000000004";
const OFFER_RNG = "aaaaaaaaaaaa1111bbbbbbbbbbbb2222";
const ACT_RNG = "cccccccccccc3333dddddddddddd4444";
const ROLL_RNG = "eeeeeeeeeeee5555ffffffffffff6666";
const CHECK_OFFER = Object.freeze({
  count: 2,
  sides: 6,
  successAt: 10,
  costAt: 7,
  stake: "Cross the river",
  onCost: "Lose the map",
  onMiss: "The warden sees you",
});

function sha256Hex(value) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function basePressure(overrides = {}) {
  return {
    id: "pressure:1",
    name: "Lock Guild",
    goal: "Keep the gates closed.",
    nextMove: "Send a patrol.",
    sign: "Lanterns move.",
    consequence: "The lower district floods.",
    status: "active",
    clock: { segments: 4, filled: 0 },
    cadence: 99,
    lastMoveStoryPoint: 1,
    nudgedStoryPoint: null,
    ...overrides,
  };
}

function snapshotOf(overrides = {}) {
  const storyPoint = overrides.storyPoint ?? 1;
  const pressures = overrides.pressures ?? [basePressure()];
  const maxPressure = Math.max(0, ...pressures.map((entry) => Number(entry.id.slice(9))));
  const raw = {
    schemaVersion: 1,
    rulesVersion: 1,
    storyPoint,
    rngKey: overrides.rngKey ?? OFFER_RNG,
    counters: {
      npc: overrides.npcCount ?? 0,
      quest: overrides.questCount ?? 0,
      pressure: maxPressure,
      fact: overrides.factCount ?? 0,
    },
    npcs: overrides.npcs ?? [],
    quests: overrides.quests ?? [],
    pressures,
    facts: overrides.facts ?? [],
    scene: overrides.scene ?? { location: "Dock", presentIds: [] },
    pendingCheck: overrides.pendingCheck ?? null,
    pendingMove: overrides.pendingMove === undefined ? null : overrides.pendingMove,
    carriedEvents: overrides.carriedEvents ?? [],
    causeLog: overrides.causeLog ?? [],
  };
  const result = validateWorldSnapshot(raw);
  assert.equal(result.ok, true, JSON.stringify(result));
  return result.value;
}

function actRaw(overrides = {}) {
  const { changes, ...rest } = overrides;
  return {
    beats: [{ kind: "narration", text: "The rain keeps falling." }],
    recap: "Rain falls on the dock.",
    choices: [{ kind: "say", text: "Ask about the lock." }],
    ...rest,
    changes: changes ?? {},
  };
}

function evaluateAct(raw, parent, options = {}) {
  return evaluateActResponse({
    raw,
    probeId: options.probeId ?? "req-act-1",
    rngKey: options.rngKey ?? ACT_RNG,
    parent,
    storyPoint: options.storyPoint ?? parent.storyPoint + 1,
    rulesVersion: 1,
    seed: options.seed === undefined ? SEED : options.seed,
    sha256: options.sha256 === undefined ? sha256Hex : options.sha256,
    ...(options.actionKind !== undefined ? { actionKind: options.actionKind } : {}),
    ...(options.regeneration !== undefined ? { regeneration: options.regeneration } : {}),
  });
}

function actTurnDocument(input) {
  const outcome = input.outcome;
  return {
    schemaVersion: 1,
    id: input.id,
    campaignId: CAMPAIGN_ID,
    parentId: input.parentId,
    kind: "act",
    requestId: input.requestId,
    requestHash: "a".repeat(64),
    request: {
      kind: "act",
      parentRequestId: input.parentRequestId,
      expectedHeadRequestId: input.parentRequestId,
      regenerateTargetRequestId: null,
      action: input.action,
    },
    storyPoint: input.storyPoint,
    rulesVersion: 1,
    response: {
      beats: outcome.response.beats,
      recap: outcome.response.recap,
      choices: outcome.response.choices,
      ...(outcome.response.check !== undefined ? { check: outcome.response.check } : {}),
    },
    roll: null,
    backOff: null,
    move: outcome.move,
    operations: outcome.operations,
    notices: outcome.notices,
    model: {
      modelName: "fixture",
      providerImplementation: "fixture",
      usage: { promptTokens: null, outputTokens: null, reasoningTokens: null },
      latencyMs: 0,
      finishReason: "stop",
      repairAttempted: false,
      repairSucceeded: false,
    },
    stateAfter: outcome.snapshot,
    createdAt: NOW,
  };
}

function baseCampaign(overrides = {}) {
  return {
    schemaVersion: 3,
    id: CAMPAIGN_ID,
    title: "Flooded City",
    premise: "A river city floods while the locks stay closed.",
    tone: "hopeful mystery",
    writingDirections: "",
    playerName: "Mira",
    playerDescription: "A ferry pilot.",
    contentBoundaries: "",
    recordsConnectionId: null,
    openingPlan: "",
    narratorConnectionId: "conn-1",
    seed: SEED,
    rulesVersion: 1,
    lifecycle: "ready",
    savePoints: [],
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

test("version groups exclude corrections and the global revealed guard covers other branches", () => {
  const checkId = checkIdFor(2, ACT_RNG);
  const nodes = [
    {
      turnId: ROOT_TURN_ID,
      parentId: null,
      kind: "opening",
      requestId: "req-open",
      requestHash: "a".repeat(64),
      versionKey: OFFER_RNG,
      storyPoint: 1,
      recap: "Opening.",
      createdAt: NOW,
      schemaVersion: 1,
      rulesVersion: 1,
      offeredCheckId: null,
      revealedCheckId: null,
    },
    {
      turnId: ACT_TURN_ID,
      parentId: ROOT_TURN_ID,
      kind: "act",
      requestId: "req-act-1",
      requestHash: "b".repeat(64),
      versionKey: ACT_RNG,
      storyPoint: 2,
      recap: "Act one.",
      createdAt: NOW,
      schemaVersion: 1,
      rulesVersion: 1,
      offeredCheckId: checkId,
      revealedCheckId: null,
    },
    {
      turnId: ACT_TURN_B_ID,
      parentId: ROOT_TURN_ID,
      kind: "act",
      requestId: "req-act-2",
      requestHash: "c".repeat(64),
      versionKey: ACT_RNG,
      storyPoint: 2,
      recap: "Act one again.",
      createdAt: NOW,
      schemaVersion: 1,
      rulesVersion: 1,
      offeredCheckId: checkId,
      revealedCheckId: null,
    },
    {
      turnId: "tavola:turn:00000000-0000-4000-8000-000000000005",
      parentId: ACT_TURN_ID,
      kind: "correction",
      requestId: "req-corr",
      requestHash: "d".repeat(64),
      versionKey: ACT_RNG,
      storyPoint: 2,
      recap: "Corrected.",
      createdAt: NOW,
      schemaVersion: 1,
      rulesVersion: 1,
      offeredCheckId: null,
      revealedCheckId: null,
    },
    {
      turnId: ROLL_TURN_ID,
      parentId: ACT_TURN_ID,
      kind: "roll",
      requestId: "req-roll",
      requestHash: "e".repeat(64),
      versionKey: ROLL_RNG,
      storyPoint: 3,
      recap: "Rolled.",
      createdAt: NOW,
      schemaVersion: 1,
      rulesVersion: 1,
      offeredCheckId: null,
      revealedCheckId: checkId,
    },
  ];
  assert.deepEqual(
    versionGroupForNode(nodes, nodes[1]).map((node) => node.turnId),
    [ACT_TURN_ID, ACT_TURN_B_ID],
  );
  assert.equal(isNodeInVersionGroup(nodes, nodes[1], ACT_TURN_B_ID), true);
  assert.equal(
    isNodeInVersionGroup(nodes, nodes[1], "tavola:turn:00000000-0000-4000-8000-000000000005"),
    false,
    "corrections are not versions",
  );
  assert.equal(targetCheckIdFor(nodes[1]), checkId);
  assert.equal(targetCheckWasRevealed(nodes, nodes[1]), true);
  assert.equal(targetCheckWasRevealed(nodes, nodes[2]), true);
  assert.equal(
    targetCheckWasRevealed(nodes, { storyPoint: 2, versionKey: ROLL_RNG }),
    false,
    "an unrelated key is not blocked",
  );
});

test("schemas accept regenerate request tuples and progress inflight target ids", () => {
  const opening = evaluateOpeningResponse({
    raw: {
      beats: [{ kind: "narration", text: "Rain falls." }],
      recap: "Rain falls.",
      choices: [],
      changes: {
        npcs: [{ op: "create", ref: "new:npc:0", name: "Ferryman", status: "active" }],
        quests: [
          {
            op: "create",
            ref: "new:quest:0",
            title: "Find a boat",
            kind: "main",
            objective: "Cross.",
            giver: "new:npc:0",
          },
        ],
        facts: [],
        pressures: [
          {
            op: "create",
            ref: "new:pressure:0",
            name: "Lock Guild",
            goal: "Close gates.",
            nextMove: "Close them.",
            sign: "Chains.",
            consequence: "Flood.",
          },
        ],
        scene: { location: "Dock", present: ["new:npc:0"] },
      },
    },
    probeId: "req-open",
    rngKey: OFFER_RNG,
    parent: createEmptyWorldSnapshot({ rngKey: OFFER_RNG, storyPoint: 1 }),
    storyPoint: 1,
    rulesVersion: 1,
  });
  assert.equal(opening.ok, true, JSON.stringify(opening));
  if (!opening.ok) return;
  const openingTurn = {
    schemaVersion: 1,
    id: ROOT_TURN_ID,
    campaignId: CAMPAIGN_ID,
    parentId: null,
    kind: "opening",
    requestId: "req-open-2",
    requestHash: "a".repeat(64),
    request: {
      kind: "opening",
      parentRequestId: null,
      expectedHeadRequestId: "req-head-1",
      regenerateTargetRequestId: "req-open-1",
      action: null,
    },
    storyPoint: 1,
    rulesVersion: 1,
    response: {
      beats: opening.response.beats,
      recap: opening.response.recap,
      choices: opening.response.choices,
    },
    roll: null,
    backOff: null,
    move: null,
    operations: opening.operations,
    notices: [],
    model: {
      modelName: "fixture",
      providerImplementation: "fixture",
      usage: { promptTokens: null, outputTokens: null, reasoningTokens: null },
      latencyMs: 0,
      finishReason: "stop",
      repairAttempted: false,
      repairSucceeded: false,
    },
    stateAfter: opening.snapshot,
    createdAt: NOW,
  };
  assert.equal(validateTurnDocument(openingTurn).ok, true, JSON.stringify(validateTurnDocument(openingTurn)));
  assert.equal(
    validateTurnDocument({
      ...openingTurn,
      request: {
        ...openingTurn.request,
        expectedHeadRequestId: "req-head-1",
        regenerateTargetRequestId: null,
      },
    }).ok,
    false,
    "a non-regenerated opening cannot carry an expected head",
  );
  assert.equal(
    validateTurnDocument({
      ...openingTurn,
      request: {
        ...openingTurn.request,
        expectedHeadRequestId: null,
        regenerateTargetRequestId: "req-open-1",
      },
    }).ok,
    false,
  );

  const actRegen = {
    kind: "act",
    parentRequestId: "req-open",
    expectedHeadRequestId: "req-head-1",
    regenerateTargetRequestId: "req-act-old",
    action: { kind: "say", text: "Try again." },
  };
  const actTurn = {
    ...openingTurn,
    id: ACT_TURN_ID,
    parentId: ROOT_TURN_ID,
    kind: "act",
    requestId: "req-act-new",
    request: actRegen,
    storyPoint: 2,
    stateAfter: snapshotOf({ storyPoint: 2, pressures: [basePressure()] }),
  };
  // The parent snapshot must be a valid opening snapshot; use one for the schema check.
  const actOutcome = evaluateAct(actRaw(), opening.snapshot, { rngKey: ACT_RNG });
  assert.equal(actOutcome.ok, true, JSON.stringify(actOutcome));
  if (!actOutcome.ok) return;
  const validActTurn = {
    ...actTurnDocument({
      id: ACT_TURN_ID,
      parentId: ROOT_TURN_ID,
      campaignId: CAMPAIGN_ID,
      requestId: "req-act-new",
      parentRequestId: "req-open",
      action: { kind: "say", text: "Try again." },
      storyPoint: 2,
      outcome: actOutcome,
    }),
    request: actRegen,
  };
  assert.equal(
    validateTurnDocument(validActTurn).ok,
    true,
    JSON.stringify(validateTurnDocument(validActTurn)),
  );

  const progress = {
    schemaVersion: 1,
    campaignId: CAMPAIGN_ID,
    headTurnId: ROOT_TURN_ID,
    nodes: [
      {
        turnId: ROOT_TURN_ID,
        parentId: null,
        kind: "opening",
        requestId: "req-open-1",
        requestHash: "a".repeat(64),
        versionKey: OFFER_RNG,
        storyPoint: 1,
        recap: "Opening.",
        createdAt: NOW,
        schemaVersion: 1,
        rulesVersion: 1,
      },
    ],
    inflight: {
      requestId: "req-regen",
      requestHash: "b".repeat(64),
      turnId: ACT_TURN_ID,
      kind: "opening",
      parentId: null,
      guardHeadTurnId: ROOT_TURN_ID,
      regenerateTargetId: ROOT_TURN_ID,
      startedAt: NOW,
    },
    interrupted: [],
    turnLost: null,
  };
  assert.equal(
    validateProgressDocument(progress).ok,
    true,
    JSON.stringify(validateProgressDocument(progress)),
  );
  assert.equal(
    validateProgressDocument({
      ...progress,
      inflight: { ...progress.inflight, regenerateTargetId: "not-a-turn" },
    }).ok,
    false,
  );
});

test("copied check copies offer, dice, and band and ignores a different model check", () => {
  const parent = snapshotOf({ storyPoint: 1, pressures: [basePressure()] });
  const targetOutcome = evaluateAct(actRaw({ check: { ...CHECK_OFFER, pressureId: "pressure:1" } }), parent, {
    actionKind: "try",
  });
  assert.equal(targetOutcome.ok, true, JSON.stringify(targetOutcome));
  if (!targetOutcome.ok) return;
  const pending = targetOutcome.snapshot.pendingCheck;
  assert.ok(pending);
  const targetTurn = actTurnDocument({
    id: ACT_TURN_ID,
    parentId: ROOT_TURN_ID,
    campaignId: CAMPAIGN_ID,
    requestId: "req-try",
    parentRequestId: "req-open",
    action: { kind: "try", text: "Force the lock." },
    storyPoint: 2,
    outcome: targetOutcome,
  });
  assert.equal(validateTurnDocument(targetTurn).ok, true, JSON.stringify(validateTurnDocument(targetTurn)));
  const copied = copiedCheckForTarget(targetTurn);
  assert.ok(copied);
  assert.equal(copied.id, pending.id);
  assert.deepEqual(copied.result, pending.result);

  // Missing model check still satisfies Try because the copied check applies.
  const missingCheck = evaluateAct(actRaw({ recap: "New prose." }), parent, {
    actionKind: "try",
    regeneration: { copiedCheck: copied, storedMove: null },
  });
  assert.equal(missingCheck.ok, true, JSON.stringify(missingCheck));
  if (missingCheck.ok) {
    assert.deepEqual(missingCheck.snapshot.pendingCheck, pending);
    assert.deepEqual(missingCheck.response.check, pending.offer);
  }

  // A different model check is ignored with a notice; the stored check wins.
  const different = evaluateAct(
    actRaw({
      recap: "Different prose.",
      check: { ...CHECK_OFFER, stake: "A different stake" },
    }),
    parent,
    {
      actionKind: "try",
      regeneration: { copiedCheck: copied, storedMove: null },
    },
  );
  assert.equal(different.ok, true, JSON.stringify(different));
  if (different.ok) {
    assert.deepEqual(different.snapshot.pendingCheck, pending);
    assert.ok(different.notices.some((entry) => entry.code === "regenerate_check_ignored"));
  }

  // An optional pressure link is re-resolved after record operations and dropped alone.
  const linkDropped = evaluateAct(
    actRaw({
      changes: { pressures: [{ op: "update", id: "pressure:1", changes: { status: "resolved" } }] },
    }),
    parent,
    {
      actionKind: "try",
      regeneration: { copiedCheck: copied, storedMove: null },
    },
  );
  assert.equal(linkDropped.ok, true, JSON.stringify(linkDropped));
  if (linkDropped.ok) {
    const stored = linkDropped.snapshot.pendingCheck;
    assert.ok(stored);
    assert.equal(stored.id, pending.id);
    assert.deepEqual(stored.result, pending.result, "band and dice copy even when the link drops");
    assert.equal("pressureId" in stored.offer, false);
    assert.ok(linkDropped.notices.some((entry) => entry.code === "optional_ref_dropped"));
  }
});

test("a target with no check cannot add one on regeneration", () => {
  const parent = snapshotOf({ storyPoint: 1, pressures: [basePressure()] });
  const targetOutcome = evaluateAct(actRaw(), parent, { actionKind: "say" });
  assert.equal(targetOutcome.ok, true, JSON.stringify(targetOutcome));
  if (!targetOutcome.ok) return;
  const targetTurn = actTurnDocument({
    id: ACT_TURN_ID,
    parentId: ROOT_TURN_ID,
    campaignId: CAMPAIGN_ID,
    requestId: "req-say",
    parentRequestId: "req-open",
    action: { kind: "say", text: "Ask." },
    storyPoint: 2,
    outcome: targetOutcome,
  });
  assert.equal(copiedCheckForTarget(targetTurn), null);
  const outcome = evaluateAct(actRaw({ check: { ...CHECK_OFFER } }), parent, {
    actionKind: "say",
    regeneration: { copiedCheck: null, storedMove: null },
  });
  assert.equal(outcome.ok, true, JSON.stringify(outcome));
  if (outcome.ok) {
    assert.equal(outcome.snapshot.pendingCheck, null);
    assert.equal(outcome.response.check, undefined);
    assert.ok(outcome.notices.some((entry) => entry.code === "regenerate_check_ignored"));
  }
});

test("copied move reuses the stored outcome once and ignores a conflicting acknowledgement", () => {
  const parent = snapshotOf({
    storyPoint: 1,
    pressures: [basePressure({ cadence: 1, lastMoveStoryPoint: 1 })],
  });
  const selectedId = moveIdFor(2, "pressure:1");
  const targetOutcome = evaluateAct(actRaw({ moveAck: { moveId: selectedId, outcome: "shown" } }), parent);
  assert.equal(targetOutcome.ok, true, JSON.stringify(targetOutcome));
  if (!targetOutcome.ok) return;
  assert.deepEqual(targetOutcome.move, {
    id: selectedId,
    pressureId: "pressure:1",
    text: "Send a patrol.",
    delivery: 1,
    outcome: "shown",
    ack: "shown",
  });
  const targetTurn = actTurnDocument({
    id: ACT_TURN_ID,
    parentId: ROOT_TURN_ID,
    campaignId: CAMPAIGN_ID,
    requestId: "req-act-1",
    parentRequestId: "req-open",
    action: { kind: "say", text: "Ask." },
    storyPoint: 2,
    outcome: targetOutcome,
  });
  assert.equal(validateTurnDocument(targetTurn).ok, true, JSON.stringify(validateTurnDocument(targetTurn)));
  const storedMove = copiedMoveForTarget(targetTurn);
  assert.deepEqual(storedMove, targetOutcome.move);
  const parentBefore = canonicalJson(parent);

  const regenerated = evaluateAct(
    actRaw({
      recap: "A different telling.",
      moveAck: { moveId: selectedId, outcome: "deferred" },
    }),
    parent,
    { regeneration: { copiedCheck: null, storedMove } },
  );
  assert.equal(regenerated.ok, true, JSON.stringify(regenerated));
  if (!regenerated.ok) return;
  assert.equal(canonicalJson(parent), parentBefore, "the parent snapshot is never mutated");
  assert.deepEqual(regenerated.move, storedMove);
  assert.equal(regenerated.snapshot.pressures[0].clock.filled, 1, "the clock advances once, not twice");
  assert.deepEqual(regenerated.snapshot.causeLog, targetOutcome.snapshot.causeLog);
  assert.equal(regenerated.snapshot.pendingMove, null);
  assert.equal(canonicalJson(regenerated.snapshot), canonicalJson(targetOutcome.snapshot));
  assert.ok(regenerated.notices.some((entry) => entry.code === "regenerate_move_ack_ignored"));

  // Deferred moves keep one pending delivery and reuse that outcome even if the model claims shown.
  const deferredTarget = evaluateAct(
    actRaw({ moveAck: { moveId: selectedId, outcome: "deferred" } }),
    parent,
  );
  assert.equal(deferredTarget.ok, true, JSON.stringify(deferredTarget));
  if (!deferredTarget.ok) return;
  assert.equal(deferredTarget.snapshot.pendingMove.deliveries, 1);
  const deferredRegen = evaluateAct(actRaw({ moveAck: { moveId: selectedId, outcome: "shown" } }), parent, {
    regeneration: { copiedCheck: null, storedMove: deferredTarget.move },
  });
  assert.equal(deferredRegen.ok, true, JSON.stringify(deferredRegen));
  if (deferredRegen.ok) {
    assert.deepEqual(deferredRegen.move, deferredTarget.move);
    assert.equal(deferredRegen.snapshot.pendingMove.deliveries, 1);
    assert.equal(canonicalJson(deferredRegen.snapshot), canonicalJson(deferredTarget.snapshot));
    assert.ok(deferredRegen.notices.some((entry) => entry.code === "regenerate_move_ack_ignored"));
  }
});

test("a target with no move cannot select or deliver one on regeneration", () => {
  const parent = snapshotOf({
    storyPoint: 1,
    pressures: [basePressure({ cadence: 1, lastMoveStoryPoint: 1 })],
  });
  // The parent would select a move at story point 2, but the stored target had none.
  const outcome = evaluateAct(
    actRaw({ moveAck: { moveId: moveIdFor(2, "pressure:1"), outcome: "shown" } }),
    parent,
    { regeneration: { copiedCheck: null, storedMove: null } },
  );
  assert.equal(outcome.ok, true, JSON.stringify(outcome));
  if (!outcome.ok) return;
  assert.equal(outcome.move, null);
  assert.equal(outcome.snapshot.pendingMove, null);
  assert.equal(outcome.snapshot.pressures[0].clock.filled, 0);
  assert.deepEqual(outcome.snapshot.causeLog, []);
  assert.ok(outcome.notices.some((entry) => entry.code === "move_ack_dropped"));
});

test("roll and back off regeneration reproduce the parent check resolution exactly", () => {
  const checkId = checkIdFor(2, OFFER_RNG);
  const parent = snapshotOf({
    storyPoint: 2,
    rngKey: OFFER_RNG,
    pressures: [basePressure({ clock: { segments: 4, filled: 0 } })],
    pendingCheck: {
      id: checkId,
      rulesVersion: 1,
      storyPoint: 2,
      offer: { ...CHECK_OFFER, pressureId: "pressure:1" },
      result: { dice: [1, 1], total: 2, band: "miss" },
    },
  });
  const parentBefore = canonicalJson(parent);
  const rollRaw = actRaw({ recap: "The roll resolves." });
  const targetRoll = evaluateRollResponse({
    raw: rollRaw,
    probeId: "req-roll",
    rngKey: ROLL_RNG,
    parent,
    storyPoint: 3,
    rulesVersion: 1,
    checkId,
    seed: SEED,
    sha256: sha256Hex,
  });
  assert.equal(targetRoll.ok, true, JSON.stringify(targetRoll));
  if (!targetRoll.ok) return;
  assert.deepEqual(targetRoll.roll, { checkId, dice: [1, 1], total: 2, band: "miss" });
  assert.equal(targetRoll.snapshot.pendingCheck, null);
  assert.equal(targetRoll.snapshot.pressures[0].clock.filled, 1);
  assert.equal(targetRoll.snapshot.causeLog.length, 1);
  assert.equal(targetRoll.snapshot.causeLog[0].cause, "check_miss");

  const regeneratedRoll = evaluateRollResponse({
    raw: actRaw({ recap: "A new roll telling." }),
    probeId: "req-roll-2",
    rngKey: ROLL_RNG,
    parent,
    storyPoint: 3,
    rulesVersion: 1,
    checkId,
    seed: SEED,
    sha256: sha256Hex,
    regeneration: { storedMove: null },
  });
  assert.equal(regeneratedRoll.ok, true, JSON.stringify(regeneratedRoll));
  if (regeneratedRoll.ok) {
    assert.deepEqual(regeneratedRoll.roll, targetRoll.roll);
    assert.equal(regeneratedRoll.snapshot.pressures[0].clock.filled, 1, "the Miss advances once");
    assert.deepEqual(regeneratedRoll.snapshot.causeLog, targetRoll.snapshot.causeLog);
    assert.equal(canonicalJson(regeneratedRoll.snapshot), canonicalJson(targetRoll.snapshot));
  }

  const backOffTarget = evaluateBackOffResponse({
    raw: actRaw({ recap: "They withdraw." }),
    probeId: "req-back-off",
    rngKey: ROLL_RNG,
    parent,
    storyPoint: 3,
    rulesVersion: 1,
    checkId,
    seed: SEED,
    sha256: sha256Hex,
  });
  assert.equal(backOffTarget.ok, true, JSON.stringify(backOffTarget));
  if (!backOffTarget.ok) return;
  assert.equal("roll" in backOffTarget, false);
  assert.equal(backOffTarget.snapshot.pendingCheck, null);
  assert.equal(backOffTarget.snapshot.pressures[0].clock.filled, 0);
  const regeneratedBackOff = evaluateBackOffResponse({
    raw: actRaw({ recap: "They withdraw differently." }),
    probeId: "req-back-off-2",
    rngKey: ROLL_RNG,
    parent,
    storyPoint: 3,
    rulesVersion: 1,
    checkId,
    seed: SEED,
    sha256: sha256Hex,
    regeneration: { storedMove: null },
  });
  assert.equal(regeneratedBackOff.ok, true, JSON.stringify(regeneratedBackOff));
  if (regeneratedBackOff.ok) {
    assert.equal("roll" in regeneratedBackOff, false, "back off never reveals a result");
    assert.equal(regeneratedBackOff.snapshot.pendingCheck, null);
    assert.equal(regeneratedBackOff.snapshot.pressures[0].clock.filled, 0);
    assert.equal(canonicalJson(regeneratedBackOff.snapshot), canonicalJson(backOffTarget.snapshot));
    assert.equal(JSON.stringify(regeneratedBackOff).includes("dice"), false);
  }
  assert.equal(canonicalJson(parent), parentBefore, "the parent snapshot is never mutated");
});

test("roll regeneration reuses the stored move outcome with the Miss effect exactly once", () => {
  const checkId = checkIdFor(2, OFFER_RNG);
  const parent = snapshotOf({
    storyPoint: 2,
    rngKey: OFFER_RNG,
    pressures: [basePressure({ cadence: 1, lastMoveStoryPoint: 1 })],
    pendingCheck: {
      id: checkId,
      rulesVersion: 1,
      storyPoint: 2,
      offer: { ...CHECK_OFFER, pressureId: "pressure:1" },
      result: { dice: [1, 1], total: 2, band: "miss" },
    },
  });
  const moveId = moveIdFor(3, "pressure:1");
  const target = evaluateRollResponse({
    raw: actRaw({ moveAck: { moveId, outcome: "shown" } }),
    probeId: "req-roll",
    rngKey: ROLL_RNG,
    parent,
    storyPoint: 3,
    rulesVersion: 1,
    checkId,
    seed: SEED,
    sha256: sha256Hex,
  });
  assert.equal(target.ok, true, JSON.stringify(target));
  if (!target.ok) return;
  assert.deepEqual(target.move, {
    id: moveId,
    pressureId: "pressure:1",
    text: "Send a patrol.",
    delivery: 1,
    outcome: "shown",
    ack: "shown",
  });
  assert.equal(target.snapshot.pressures[0].clock.filled, 2);
  assert.deepEqual(
    target.snapshot.causeLog.map((entry) => entry.cause),
    ["check_miss", "move_shown"],
  );
  const regenerated = evaluateRollResponse({
    raw: actRaw({ moveAck: { moveId, outcome: "deferred" } }),
    probeId: "req-roll-2",
    rngKey: ROLL_RNG,
    parent,
    storyPoint: 3,
    rulesVersion: 1,
    checkId,
    seed: SEED,
    sha256: sha256Hex,
    regeneration: { storedMove: target.move },
  });
  assert.equal(regenerated.ok, true, JSON.stringify(regenerated));
  if (regenerated.ok) {
    assert.deepEqual(regenerated.move, target.move);
    assert.equal(regenerated.snapshot.pressures[0].clock.filled, 2, "one Miss plus one shown move");
    assert.deepEqual(regenerated.snapshot.causeLog, target.snapshot.causeLog);
    assert.equal(canonicalJson(regenerated.snapshot), canonicalJson(target.snapshot));
    assert.ok(regenerated.notices.some((entry) => entry.code === "regenerate_move_ack_ignored"));
  }
});

test("copied regeneration facts survive prompt cutting", () => {
  const parent = snapshotOf({ storyPoint: 1, pressures: [basePressure({ cadence: 1 })] });
  const campaign = { ...baseCampaign() };
  const input = {
    campaign,
    snapshot: parent,
    pathRecaps: Array.from({ length: 12 }, (_, index) => ({
      storyPoint: index + 1,
      recap: `R${index} ${"r".repeat(900)}`,
    })),
    recentTurns: [],
    action: { kind: "try", text: "Force the lock." },
    regeneration: {
      check: CHECK_OFFER,
      move: {
        id: moveIdFor(2, "pressure:1"),
        pressureId: "pressure:1",
        text: "Send a patrol.",
        delivery: 1,
        outcome: "shown",
        ack: "shown",
      },
    },
  };
  const fitted = fitActMessages(input, 7000);
  assert.equal(fitted.ok, true, JSON.stringify(fitted));
  if (!fitted.ok) return;
  const text = JSON.stringify(fitted.messages);
  assert.ok(text.includes("Regeneration facts"));
  assert.ok(text.includes("Copied check offer"));
  assert.ok(text.includes("Copied world-move outcome"));
  assert.ok(text.includes("Use nextMove for a pressure's next action"));
  assert.ok(text.includes("new:npc:N and new:quest:N"));
  assert.ok(text.includes("Do not decide the outcome in the beats"));
  assert.ok(fitted.cut.recapsDropped > 0);
});

test("second-delivery regeneration reuses offscreen and shown move outcomes", () => {
  const pendingMove = {
    id: moveIdFor(2, "pressure:1"),
    pressureId: "pressure:1",
    text: "Send a patrol.",
    selectedStoryPoint: 2,
    deliveries: 1,
  };
  const parent = snapshotOf({
    storyPoint: 2,
    pressures: [basePressure({ clock: { segments: 4, filled: 1 }, cadence: 99 })],
    pendingMove,
  });
  assert.equal(parent.pendingMove.deliveries, 1);

  const targetOffscreen = evaluateAct(actRaw(), parent, { rngKey: ACT_RNG, storyPoint: 3 });
  assert.equal(targetOffscreen.ok, true, JSON.stringify(targetOffscreen));
  if (!targetOffscreen.ok) return;
  assert.deepEqual(targetOffscreen.move, {
    id: pendingMove.id,
    pressureId: "pressure:1",
    text: "Send a patrol.",
    delivery: 2,
    outcome: "offscreen",
  });
  assert.equal(targetOffscreen.snapshot.pressures[0].clock.filled, 2);
  assert.deepEqual(
    targetOffscreen.snapshot.causeLog.map((entry) => [entry.cause, entry.filled, entry.ref]),
    [["move_offscreen", 2, pendingMove.id]],
  );
  assert.equal(targetOffscreen.snapshot.carriedEvents.length, 1);
  assert.equal(targetOffscreen.snapshot.carriedEvents[0].kind, "move_offscreen");
  assert.equal(targetOffscreen.snapshot.pendingMove, null);

  const regenOffscreen = evaluateAct(
    actRaw({ moveAck: { moveId: pendingMove.id, outcome: "shown" } }),
    parent,
    {
      rngKey: ACT_RNG,
      storyPoint: 3,
      regeneration: { copiedCheck: null, storedMove: targetOffscreen.move },
    },
  );
  assert.equal(regenOffscreen.ok, true, JSON.stringify(regenOffscreen));
  if (regenOffscreen.ok) {
    assert.deepEqual(regenOffscreen.move, targetOffscreen.move);
    assert.equal(regenOffscreen.snapshot.pressures[0].clock.filled, 2, "offscreen advances once");
    assert.deepEqual(regenOffscreen.snapshot.causeLog, targetOffscreen.snapshot.causeLog);
    assert.deepEqual(regenOffscreen.snapshot.carriedEvents, targetOffscreen.snapshot.carriedEvents);
    assert.equal(canonicalJson(regenOffscreen.snapshot), canonicalJson(targetOffscreen.snapshot));
    assert.ok(regenOffscreen.notices.some((entry) => entry.code === "regenerate_move_ack_ignored"));
  }

  const targetShown = evaluateAct(actRaw({ moveAck: { moveId: pendingMove.id, outcome: "shown" } }), parent, {
    rngKey: ACT_RNG,
    storyPoint: 3,
  });
  assert.equal(targetShown.ok, true, JSON.stringify(targetShown));
  if (!targetShown.ok) return;
  assert.deepEqual(targetShown.move, {
    id: pendingMove.id,
    pressureId: "pressure:1",
    text: "Send a patrol.",
    delivery: 2,
    outcome: "shown",
    ack: "shown",
  });
  assert.equal(targetShown.snapshot.pressures[0].clock.filled, 2);
  assert.deepEqual(
    targetShown.snapshot.causeLog.map((entry) => entry.cause),
    ["move_shown"],
  );
  assert.deepEqual(targetShown.snapshot.carriedEvents, []);

  const regenShown = evaluateAct(actRaw(), parent, {
    rngKey: ACT_RNG,
    storyPoint: 3,
    regeneration: { copiedCheck: null, storedMove: targetShown.move },
  });
  assert.equal(regenShown.ok, true, JSON.stringify(regenShown));
  if (regenShown.ok) {
    assert.deepEqual(regenShown.move, targetShown.move);
    assert.equal(regenShown.snapshot.pressures[0].clock.filled, 2, "shown advances once");
    assert.deepEqual(regenShown.snapshot.causeLog, targetShown.snapshot.causeLog);
    assert.equal(canonicalJson(regenShown.snapshot), canonicalJson(targetShown.snapshot));
  }
});

test("a superseded stored move after a linked Miss is reused without extra effects", () => {
  const checkId = checkIdFor(2, OFFER_RNG);
  const pendingMoveId = moveIdFor(2, "pressure:1");
  const parent = snapshotOf({
    storyPoint: 2,
    rngKey: OFFER_RNG,
    pressures: [basePressure({ clock: { segments: 4, filled: 3 }, cadence: 99 })],
    pendingMove: {
      id: pendingMoveId,
      pressureId: "pressure:1",
      text: "Send a patrol.",
      selectedStoryPoint: 2,
      deliveries: 1,
    },
    pendingCheck: {
      id: checkId,
      rulesVersion: 1,
      storyPoint: 2,
      offer: { ...CHECK_OFFER, pressureId: "pressure:1" },
      result: { dice: [1, 1], total: 2, band: "miss" },
    },
  });
  const target = evaluateRollResponse({
    raw: actRaw({ moveAck: { moveId: pendingMoveId, outcome: "shown" } }),
    probeId: "req-roll",
    rngKey: ROLL_RNG,
    parent,
    storyPoint: 3,
    rulesVersion: 1,
    checkId,
    seed: SEED,
    sha256: sha256Hex,
  });
  assert.equal(target.ok, true, JSON.stringify(target));
  if (!target.ok) return;
  assert.deepEqual(target.move, {
    id: pendingMoveId,
    pressureId: "pressure:1",
    text: "Send a patrol.",
    delivery: 2,
    outcome: "superseded",
    ack: "shown",
  });
  const pressure = target.snapshot.pressures[0];
  assert.equal(pressure.status, "triggered");
  assert.equal(pressure.clock.filled, 4);
  assert.deepEqual(
    target.snapshot.causeLog.map((entry) => entry.cause),
    ["check_miss"],
  );
  assert.deepEqual(
    target.snapshot.carriedEvents.map((entry) => entry.kind),
    ["pressure_triggered"],
  );

  const regenerated = evaluateRollResponse({
    raw: actRaw({ recap: "Retold roll." }),
    probeId: "req-roll-2",
    rngKey: ROLL_RNG,
    parent,
    storyPoint: 3,
    rulesVersion: 1,
    checkId,
    seed: SEED,
    sha256: sha256Hex,
    regeneration: { storedMove: target.move },
  });
  assert.equal(regenerated.ok, true, JSON.stringify(regenerated));
  if (regenerated.ok) {
    assert.deepEqual(regenerated.move, target.move);
    assert.equal(regenerated.snapshot.pressures[0].status, "triggered");
    assert.equal(regenerated.snapshot.pressures[0].clock.filled, 4, "the trigger is not repeated");
    assert.deepEqual(regenerated.snapshot.causeLog, target.snapshot.causeLog);
    assert.deepEqual(regenerated.snapshot.carriedEvents, target.snapshot.carriedEvents);
    assert.equal(canonicalJson(regenerated.snapshot), canonicalJson(target.snapshot));
  }
});

test("stored move effect guards no-resurrection and preserves causes", () => {
  const parent = snapshotOf({
    storyPoint: 2,
    pressures: [basePressure({ clock: { segments: 4, filled: 1 }, cadence: 1, lastMoveStoryPoint: 1 })],
  });
  const state = {
    pressures: parent.pressures.map((entry) => ({ ...entry, clock: { ...entry.clock } })),
    carriedEvents: [],
    causeLog: parent.causeLog.map((entry) => ({ ...entry })),
    pendingMove: null,
  };
  const stored = {
    id: moveIdFor(2, "pressure:1"),
    pressureId: "pressure:1",
    text: "Send a patrol.",
    delivery: 1,
    outcome: "shown",
    ack: "shown",
  };
  const result = applyStoredMoveOutcome({
    state,
    stored,
    storyPoint: 2,
    selectedStoryPoint: 2,
    rules: { caps: { carriedEvents: 8, causeLog: 200 } },
  });
  assert.deepEqual(result, stored);
  assert.equal(state.pressures[0].clock.filled, 2);
  assert.equal(state.causeLog.length, 1);
  assert.equal(state.causeLog[0].ref, stored.id);
  assert.equal(state.pendingMove, null);
});

test("save point name and count validation uses trimmed names of 1 to 80 and allows duplicates", () => {
  const trimmed = validateSavePointName("  Gate  ");
  assert.equal(trimmed.ok, true);
  if (trimmed.ok) assert.equal(trimmed.name, "Gate");
  assert.equal(validateSavePointName("   ").ok, false);
  assert.equal(validateSavePointName("x".repeat(81)).ok, false);
  assert.equal(validateSavePointName("x".repeat(80)).ok, true);
  assert.equal(CAMPAIGN_LIMITS.savePointsMax, 100);
  const savePoints = Array.from({ length: 100 }, (_, index) => ({
    id: `tavola:savepoint:${String(index).padStart(12, "0")}`,
    name: "Same name",
    turnId: ROOT_TURN_ID,
    createdAt: NOW,
  }));
  assert.equal(validateCampaignDocument(baseCampaign({ savePoints })).ok, true);
  const tooMany = validateCampaignDocument(
    baseCampaign({
      savePoints: [...savePoints, { ...savePoints[0], id: "tavola:savepoint:extra" }],
    }),
  );
  assert.equal(tooMany.ok, false);
  if (!tooMany.ok) {
    assert.ok(tooMany.errors.some((entry) => entry.code === "savePoints.too_long"));
  }
  const overlongName = validateCampaignDocument(
    baseCampaign({
      savePoints: [{ ...savePoints[0], name: "x".repeat(81) }],
    }),
  );
  assert.equal(overlongName.ok, false);
  const untrimmed = validateCampaignDocument(
    baseCampaign({
      savePoints: [{ ...savePoints[0], name: " Gate " }],
    }),
  );
  assert.equal(untrimmed.ok, false);
  if (!untrimmed.ok) {
    assert.ok(untrimmed.errors.some((entry) => entry.code === "savePoint.name.untrimmed"));
  }
});
