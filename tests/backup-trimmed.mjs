import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { buildBackupEnvelope } from "../src/core/backup.ts";
import { canonicalJson } from "../src/core/canonical.ts";
import { evaluateActResponse } from "../src/core/act.ts";
import { evaluateRollResponse } from "../src/core/check-turns.ts";
import { evaluateOpeningResponse } from "../src/core/opening.ts";
import { applyCorrection } from "../src/core/correction.ts";
import {
  CLOSED_FACT_STUB_TEXT,
  CLOSED_QUEST_STUB_OBJECTIVE,
  CLOSED_QUEST_STUB_TITLE,
  fitSnapshotToBudget,
  recordIdsIn,
  snapshotBudgetCharacters,
} from "../src/core/budget.ts";
import { progressNodeFromTurn } from "../src/core/progress.ts";
import { copiedCheckForTarget, copiedMoveForTarget } from "../src/core/regenerate.ts";
import { validateTurnDocument } from "../src/core/turn.ts";
import { createEmptyWorldSnapshot } from "../src/core/world.ts";
import { padSnapshotNearBudget } from "./backup-padding.mjs";

const NOW = "2026-12-15T00:00:00.000Z";
const SEED = "0123456789abcdef0123456789abcdef";
const CAMPAIGN_ID = "tavola:campaign:00000000-0000-4000-8000-000000000001";
const TURN_IDS = [
  "tavola:turn:00000000-0000-4000-8000-000000000001",
  "tavola:turn:00000000-0000-4000-8000-000000000002",
  "tavola:turn:00000000-0000-4000-8000-000000000003",
  "tavola:turn:00000000-0000-4000-8000-000000000004",
  "tavola:turn:00000000-0000-4000-8000-000000000005",
];
const CHECK_OFFER = {
  count: 2,
  sides: 6,
  successAt: 10,
  costAt: 7,
  stake: "Cross the river",
  onCost: "Lose the map",
  onMiss: "The warden sees you",
  pressureId: "pressure:1",
};
export const PADDED_SNAPSHOT_TARGET = 159980;

function sha256Hex(value) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function hashTuple(tuple) {
  return sha256Hex(canonicalJson(tuple));
}

function rngKeyFor(seed, turnId) {
  return sha256Hex(`${seed}|turn|${turnId}`).slice(0, 32);
}

function modelInfo() {
  return {
    modelName: "fixture",
    providerImplementation: "fixture",
    usage: { promptTokens: null, outputTokens: null, reasoningTokens: null },
    latencyMs: 0,
    finishReason: "stop",
    repairAttempted: false,
    repairSucceeded: false,
  };
}

function openingRaw() {
  return {
    beats: [{ kind: "narration", text: "Rain falls on the river city." }],
    recap: "Rain falls on the river city.",
    choices: [{ kind: "say", text: "Ask the ferryman." }],
    changes: {
      npcs: [{ op: "create", ref: "new:npc:0", name: "Ferryman", role: "Guide" }],
      quests: [
        {
          op: "create",
          ref: "new:quest:0",
          title: "Find a boat",
          kind: "main",
          objective: "Get across the river.",
          giver: "new:npc:0",
        },
      ],
      facts: [{ op: "add", text: "The ferryman fears the Lock Guild." }],
      pressures: [
        {
          op: "create",
          ref: "new:pressure:0",
          name: "Lock Guild",
          goal: "Control the locks",
          nextMove: "Close the gates",
          sign: "Chains rattle",
          consequence: "The river is sealed.",
          actor: "new:npc:0",
        },
      ],
      scene: { location: "River dock", present: ["new:npc:0"] },
    },
  };
}

function actRaw(overrides = {}) {
  const { changes, ...rest } = overrides;
  return {
    beats: [{ kind: "narration", text: "The ferryman looks up." }],
    recap: "The ferryman answers.",
    choices: [{ kind: "say", text: "Wait." }],
    ...rest,
    changes: changes ?? { npcs: [], quests: [], facts: [], pressures: [] },
  };
}

function campaign() {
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
  };
}

function envelopeFor(turns, headTurn) {
  const progress = {
    schemaVersion: 1,
    campaignId: CAMPAIGN_ID,
    headTurnId: headTurn.id,
    nodes: turns.map((turn) => progressNodeFromTurn(turn)),
    inflight: null,
    interrupted: [],
    turnLost: null,
  };
  return buildBackupEnvelope({
    campaign: campaign(),
    progress,
    turns,
    exportedAt: NOW,
  });
}

function buildOpeningTurn(padding) {
  const snapshotTarget =
    padding === true ? PADDED_SNAPSHOT_TARGET : typeof padding === "number" ? padding : null;
  const rngKey = rngKeyFor(SEED, TURN_IDS[0]);
  const outcome = evaluateOpeningResponse({
    raw: openingRaw(),
    probeId: "req-open",
    rngKey,
    parent: createEmptyWorldSnapshot({ rngKey, storyPoint: 1, rulesVersion: 1 }),
    storyPoint: 1,
    rulesVersion: 1,
  });
  assert.equal(outcome.ok, true, JSON.stringify(outcome));
  const snapshot =
    snapshotTarget === null ? outcome.snapshot : padSnapshotNearBudget(outcome.snapshot, snapshotTarget, 0);
  const request = {
    kind: "opening",
    parentRequestId: null,
    expectedHeadRequestId: null,
    regenerateTargetRequestId: null,
    action: null,
  };
  const turn = {
    schemaVersion: 1,
    id: TURN_IDS[0],
    campaignId: CAMPAIGN_ID,
    parentId: null,
    kind: "opening",
    requestId: "req-open",
    requestHash: hashTuple(request),
    request,
    storyPoint: 1,
    rulesVersion: 1,
    response: {
      beats: outcome.response.beats,
      recap: outcome.response.recap,
      choices: outcome.response.choices,
    },
    roll: null,
    backOff: null,
    move: null,
    operations: outcome.operations,
    notices: outcome.notices,
    model: modelInfo(),
    stateAfter: snapshot,
    createdAt: NOW,
  };
  const validation = validateTurnDocument(turn);
  assert.equal(validation.ok, true, JSON.stringify(validation));
  return validation.value;
}

function buildActTurn(input) {
  const request = {
    kind: "act",
    parentRequestId: input.parentRequestId,
    expectedHeadRequestId: input.expectedHeadRequestId,
    regenerateTargetRequestId: input.regenerateTargetRequestId ?? null,
    action: input.action,
  };
  const turn = {
    schemaVersion: 1,
    id: input.id,
    campaignId: CAMPAIGN_ID,
    parentId: input.parentId,
    kind: "act",
    requestId: input.requestId,
    requestHash: hashTuple(request),
    request,
    storyPoint: input.storyPoint,
    rulesVersion: 1,
    response: {
      beats: input.outcome.response.beats,
      recap: input.outcome.response.recap,
      choices: input.outcome.response.choices,
      ...(input.outcome.response.check !== undefined ? { check: input.outcome.response.check } : {}),
    },
    roll: null,
    backOff: null,
    move: input.outcome.move,
    operations: input.outcome.operations,
    notices: input.outcome.notices,
    model: modelInfo(),
    stateAfter: input.stateAfter ?? input.outcome.snapshot,
    createdAt: NOW,
  };
  const validation = validateTurnDocument(turn);
  assert.equal(validation.ok, true, JSON.stringify(validation));
  return validation.value;
}

function buildRollTurn(input) {
  const request = {
    kind: "roll",
    parentRequestId: input.parentRequestId,
    expectedHeadRequestId: input.expectedHeadRequestId,
    regenerateTargetRequestId: input.regenerateTargetRequestId ?? null,
    checkId: input.checkId,
  };
  const turn = {
    schemaVersion: 1,
    id: input.id,
    campaignId: CAMPAIGN_ID,
    parentId: input.parentId,
    kind: "roll",
    requestId: input.requestId,
    requestHash: hashTuple(request),
    request,
    storyPoint: input.storyPoint,
    rulesVersion: 1,
    response: {
      beats: input.outcome.response.beats,
      recap: input.outcome.response.recap,
      choices: input.outcome.response.choices,
      ...(input.outcome.response.check !== undefined ? { check: input.outcome.response.check } : {}),
    },
    roll: input.outcome.roll,
    backOff: null,
    move: input.outcome.move,
    operations: input.outcome.operations,
    notices: input.outcome.notices,
    model: modelInfo(),
    stateAfter: input.stateAfter ?? input.outcome.snapshot,
    createdAt: NOW,
  };
  const validation = validateTurnDocument(turn);
  assert.equal(validation.ok, true, JSON.stringify(validation));
  return validation.value;
}

export function buildTrimmedCorrectionEnvelope() {
  const opening = buildOpeningTurn(false);
  const tryOutcome = evaluateActResponse({
    raw: actRaw({
      recap: "Try gate.",
      check: { ...CHECK_OFFER },
    }),
    probeId: "req-try",
    rngKey: rngKeyFor(SEED, TURN_IDS[1]),
    parent: opening.stateAfter,
    storyPoint: 2,
    rulesVersion: 1,
    actionKind: "try",
    seed: SEED,
    sha256: sha256Hex,
  });
  assert.equal(tryOutcome.ok, true, JSON.stringify(tryOutcome));
  const tryTurn = buildActTurn({
    id: TURN_IDS[1],
    parentId: opening.id,
    requestId: "req-try",
    parentRequestId: opening.requestId,
    expectedHeadRequestId: opening.requestId,
    action: { kind: "try", text: "Force the gate." },
    storyPoint: 2,
    outcome: tryOutcome,
  });
  const pendingCheckId = tryTurn.stateAfter.pendingCheck.id;
  const rollRequest = {
    kind: "roll",
    parentRequestId: tryTurn.requestId,
    expectedHeadRequestId: tryTurn.requestId,
    regenerateTargetRequestId: null,
    checkId: pendingCheckId,
  };
  const rollOutcome = evaluateRollResponse({
    raw: actRaw({ recap: "Roll gate." }),
    probeId: "req-roll",
    rngKey: rngKeyFor(SEED, TURN_IDS[2]),
    parent: tryTurn.stateAfter,
    storyPoint: 3,
    rulesVersion: 1,
    checkId: pendingCheckId,
    seed: SEED,
    sha256: sha256Hex,
  });
  assert.equal(rollOutcome.ok, true, JSON.stringify(rollOutcome));
  assert.equal(rollOutcome.snapshot.causeLog.length, 1);
  const paddedParentSnapshot = padSnapshotNearBudget(rollOutcome.snapshot, PADDED_SNAPSHOT_TARGET, 1);
  const rollTurnBase = {
    schemaVersion: 1,
    id: TURN_IDS[2],
    campaignId: CAMPAIGN_ID,
    parentId: tryTurn.id,
    kind: "roll",
    requestId: "req-roll",
    requestHash: hashTuple(rollRequest),
    request: rollRequest,
    storyPoint: 3,
    rulesVersion: 1,
    response: {
      beats: rollOutcome.response.beats,
      recap: rollOutcome.response.recap,
      choices: rollOutcome.response.choices,
      ...(rollOutcome.response.check !== undefined ? { check: rollOutcome.response.check } : {}),
    },
    roll: rollOutcome.roll,
    backOff: null,
    move: rollOutcome.move,
    operations: rollOutcome.operations,
    notices: rollOutcome.notices,
    model: modelInfo(),
    stateAfter: paddedParentSnapshot,
    createdAt: NOW,
  };
  const parentValidation = validateTurnDocument(rollTurnBase);
  assert.equal(parentValidation.ok, true, JSON.stringify(parentValidation));
  const parentTurn = parentValidation.value;

  const edits = [{ kind: "npc", id: "npc:1", changes: { summary: "C".repeat(100) } }];
  const applyRequest = {
    kind: "correction",
    parentRequestId: parentTurn.requestId,
    expectedHeadRequestId: parentTurn.requestId,
    regenerateTargetRequestId: null,
    edits,
  };
  const applied = applyCorrection(parentTurn.stateAfter, edits);
  assert.equal(applied.ok, true, JSON.stringify(applied));
  const fitted = fitSnapshotToBudget(
    applied.snapshot,
    snapshotBudgetCharacters(applied.snapshot.rulesVersion),
    recordIdsIn(edits),
  );
  assert.equal(fitted.ok, true, JSON.stringify(fitted));
  assert.equal(fitted.ok && fitted.trimmed, true);
  const correctedSnapshot = fitted.ok ? fitted.snapshot : applied.snapshot;
  assert.ok(correctedSnapshot.causeLog.length < parentTurn.stateAfter.causeLog.length);
  const correctionTurn = {
    schemaVersion: 1,
    id: TURN_IDS[3],
    campaignId: CAMPAIGN_ID,
    parentId: parentTurn.id,
    kind: "correction",
    requestId: "req-correct",
    requestHash: hashTuple(applyRequest),
    request: applyRequest,
    storyPoint: parentTurn.storyPoint,
    rulesVersion: 1,
    response: { beats: [], recap: parentTurn.response.recap, choices: [] },
    roll: null,
    backOff: null,
    move: null,
    operations: { npcs: [], quests: [], facts: [], pressures: [] },
    notices: [{ code: "correction_applied", path: "", message: "Player correction applied." }],
    model: null,
    stateAfter: correctedSnapshot,
    createdAt: NOW,
  };
  const correctionValidation = validateTurnDocument(correctionTurn);
  assert.equal(correctionValidation.ok, true, JSON.stringify(correctionValidation));
  const correction = correctionValidation.value;
  const envelope = envelopeFor([opening, tryTurn, parentTurn, correction], correction);
  return {
    envelope,
    parent: parentTurn,
    correction,
    trimmedCauseEntries: parentTurn.stateAfter.causeLog.length - correction.stateAfter.causeLog.length,
  };
}

function buildTryRollPrefix(opening, ids, requestPrefix) {
  const tryOutcome = evaluateActResponse({
    raw: actRaw({
      recap: "Try gate.",
      check: { ...CHECK_OFFER },
    }),
    probeId: `${requestPrefix}-try`,
    rngKey: rngKeyFor(SEED, ids.tryId),
    parent: opening.stateAfter,
    storyPoint: 2,
    rulesVersion: 1,
    actionKind: "try",
    seed: SEED,
    sha256: sha256Hex,
  });
  assert.equal(tryOutcome.ok, true, JSON.stringify(tryOutcome));
  const tryTurn = buildActTurn({
    id: ids.tryId,
    parentId: opening.id,
    requestId: `${requestPrefix}-try`,
    parentRequestId: opening.requestId,
    expectedHeadRequestId: opening.requestId,
    action: { kind: "try", text: "Force the gate." },
    storyPoint: 2,
    outcome: tryOutcome,
  });
  const pendingCheckId = tryTurn.stateAfter.pendingCheck.id;
  const rollOutcome = evaluateRollResponse({
    raw: actRaw({ recap: "Roll gate." }),
    probeId: `${requestPrefix}-roll`,
    rngKey: rngKeyFor(SEED, ids.rollId),
    parent: tryTurn.stateAfter,
    storyPoint: 3,
    rulesVersion: 1,
    checkId: pendingCheckId,
    seed: SEED,
    sha256: sha256Hex,
  });
  assert.equal(rollOutcome.ok, true, JSON.stringify(rollOutcome));
  return { tryTurn, rollOutcome, pendingCheckId };
}

export function buildClosedRecordTrimmedEnvelope(targetLength = 159500) {
  const opening = buildOpeningTurn(false);
  const { tryTurn, rollOutcome } = buildTryRollPrefix(
    opening,
    {
      tryId: TURN_IDS[1],
      rollId: TURN_IDS[2],
    },
    "req-closed",
  );
  const paddedRollSnapshot = padSnapshotNearBudget(rollOutcome.snapshot, targetLength, 1);
  const closedFacts = paddedRollSnapshot.facts.slice(-12);
  assert.equal(closedFacts.length, 12);
  for (const fact of closedFacts) fact.status = "closed";
  const rollTurn = buildRollTurn({
    id: TURN_IDS[2],
    parentId: tryTurn.id,
    requestId: "req-closed-roll",
    parentRequestId: tryTurn.requestId,
    expectedHeadRequestId: tryTurn.requestId,
    checkId: tryTurn.stateAfter.pendingCheck.id,
    storyPoint: 3,
    outcome: rollOutcome,
    stateAfter: paddedRollSnapshot,
  });
  const action = { kind: "say", text: "Look." };
  const outcome = evaluateActResponse({
    raw: actRaw({
      recap: "Closed records and moved.",
      moveAck: { moveId: "move:4:pressure:1", outcome: "shown" },
      changes: {
        npcs: [
          {
            op: "update",
            id: "npc:1",
            changes: {
              summary: "S".repeat(600),
              appearance: "A".repeat(600),
              want: "W".repeat(300),
            },
          },
        ],
        quests: [],
        facts: [],
        pressures: [],
      },
    }),
    probeId: "req-closed",
    rngKey: rngKeyFor(SEED, TURN_IDS[3]),
    parent: rollTurn.stateAfter,
    storyPoint: 4,
    rulesVersion: 1,
    actionKind: "say",
    seed: SEED,
    sha256: sha256Hex,
  });
  assert.equal(outcome.ok, true, JSON.stringify(outcome));
  const act = buildActTurn({
    id: TURN_IDS[3],
    parentId: rollTurn.id,
    requestId: "req-closed",
    parentRequestId: rollTurn.requestId,
    expectedHeadRequestId: rollTurn.requestId,
    action,
    storyPoint: 4,
    outcome,
  });
  const emptiedCauseLog = act.stateAfter.causeLog.length === 0;
  const stubbedClosedRecords =
    act.stateAfter.facts.some((fact) => fact.status === "closed" && fact.text === CLOSED_FACT_STUB_TEXT) ||
    act.stateAfter.quests.some(
      (quest) =>
        (quest.status === "resolved" || quest.status === "failed" || quest.status === "abandoned") &&
        quest.title === CLOSED_QUEST_STUB_TITLE &&
        quest.objective === CLOSED_QUEST_STUB_OBJECTIVE,
    );
  const envelope = envelopeFor([opening, tryTurn, rollTurn, act], act);
  return { envelope, opening, act, emptiedCauseLog, stubbedClosedRecords };
}

export function buildTrimmedRegeneratedEnvelope() {
  const opening = buildOpeningTurn(false);
  const { tryTurn, rollOutcome } = buildTryRollPrefix(
    opening,
    {
      tryId: TURN_IDS[1],
      rollId: TURN_IDS[2],
    },
    "req-trimmed",
  );
  const paddedRollSnapshot = padSnapshotNearBudget(rollOutcome.snapshot, PADDED_SNAPSHOT_TARGET, 1);
  const rollTurn = buildRollTurn({
    id: TURN_IDS[2],
    parentId: tryTurn.id,
    requestId: "req-trimmed-roll",
    parentRequestId: tryTurn.requestId,
    expectedHeadRequestId: tryTurn.requestId,
    checkId: tryTurn.stateAfter.pendingCheck.id,
    storyPoint: 3,
    outcome: rollOutcome,
    stateAfter: paddedRollSnapshot,
  });
  const action = { kind: "say", text: "Look." };
  const targetOutcome = evaluateActResponse({
    raw: actRaw({
      recap: "Target show.",
      moveAck: { moveId: "move:4:pressure:1", outcome: "shown" },
    }),
    probeId: "req-target",
    rngKey: rngKeyFor(SEED, TURN_IDS[3]),
    parent: rollTurn.stateAfter,
    storyPoint: 4,
    rulesVersion: 1,
    actionKind: "say",
    seed: SEED,
    sha256: sha256Hex,
  });
  assert.equal(targetOutcome.ok, true, JSON.stringify(targetOutcome));
  const target = buildActTurn({
    id: TURN_IDS[3],
    parentId: rollTurn.id,
    requestId: "req-target",
    parentRequestId: rollTurn.requestId,
    expectedHeadRequestId: rollTurn.requestId,
    action,
    storyPoint: 4,
    outcome: targetOutcome,
  });
  assert.equal(
    target.stateAfter.causeLog.length,
    rollTurn.stateAfter.causeLog.length,
    "one appended cause entry is offset by trimming one oldest entry",
  );

  const regenOutcome = evaluateActResponse({
    raw: actRaw({
      recap: "Regenerated show.",
      moveAck: { moveId: "move:4:pressure:1", outcome: "changed" },
    }),
    probeId: "req-regen",
    rngKey: target.stateAfter.rngKey,
    parent: rollTurn.stateAfter,
    storyPoint: 4,
    rulesVersion: 1,
    actionKind: "say",
    seed: SEED,
    sha256: sha256Hex,
    regeneration: {
      copiedCheck: copiedCheckForTarget(target),
      storedMove: copiedMoveForTarget(target),
    },
  });
  assert.equal(regenOutcome.ok, true, JSON.stringify(regenOutcome));
  const regenerated = buildActTurn({
    id: TURN_IDS[4],
    parentId: rollTurn.id,
    requestId: "req-regen",
    parentRequestId: rollTurn.requestId,
    expectedHeadRequestId: target.requestId,
    regenerateTargetRequestId: target.requestId,
    action,
    storyPoint: 4,
    outcome: regenOutcome,
  });
  assert.equal(canonicalJson(regenerated.move), canonicalJson(target.move));
  assert.equal(canonicalJson(regenerated.stateAfter.causeLog), canonicalJson(target.stateAfter.causeLog));
  const trimmedCauseEntries =
    rollTurn.stateAfter.causeLog.length + 1 - regenerated.stateAfter.causeLog.length;
  assert.ok(trimmedCauseEntries > 0);
  const envelope = envelopeFor([opening, tryTurn, rollTurn, target, regenerated], regenerated);
  return {
    envelope,
    opening,
    target,
    regenerated,
    trimmedCauseEntries,
  };
}
