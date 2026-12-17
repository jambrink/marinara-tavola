import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  BACKUP_ERROR_LIMIT,
  BACKUP_FORMAT,
  BACKUP_FORMAT_VERSION,
  buildBackupEnvelope,
  remapBackup,
  validateBackupEnvelope,
} from "../src/core/backup.ts";
import {
  canonicalJson,
  codePointLength,
  codePointsAtMost,
  truncateCodePoints,
} from "../src/core/canonical.ts";
import { checkIdFor } from "../src/core/check.ts";
import { evaluateOpeningResponse } from "../src/core/opening.ts";
import { evaluateActResponse } from "../src/core/act.ts";
import { evaluateRollResponse, evaluateBackOffResponse } from "../src/core/check-turns.ts";
import { applyCorrection, canonicalizeCorrectionEdits } from "../src/core/correction.ts";
import { copiedCheckForTarget, copiedMoveForTarget } from "../src/core/regenerate.ts";
import { progressNodeFromTurn, validateProgressDocument } from "../src/core/progress.ts";
import { validateTurnDocument } from "../src/core/turn.ts";
import { createEmptyWorldSnapshot, validateWorldSnapshot } from "../src/core/world.ts";

const NOW = "2026-12-15T00:00:00.000Z";
const SEED = "0123456789abcdef0123456789abcdef";
const CAMPAIGN_ID = "tavola:campaign:00000000-0000-4000-8000-000000000001";
const TURN_IDS = [
  "tavola:turn:00000000-0000-4000-8000-000000000001",
  "tavola:turn:00000000-0000-4000-8000-000000000010",
  "tavola:turn:00000000-0000-4000-8000-000000000003",
  "tavola:turn:00000000-0000-4000-8000-000000000004",
  "tavola:turn:00000000-0000-4000-8000-000000000005",
  "tavola:turn:00000000-0000-4000-8000-000000000006",
  "tavola:turn:00000000-0000-4000-8000-000000000007",
  "tavola:turn:00000000-0000-4000-8000-000000000008",
  "tavola:turn:00000000-0000-4000-8000-000000000009",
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

function sha256Hex(value) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function hashTuple(tuple) {
  return sha256Hex(canonicalJson(tuple));
}

function rngKeyFor(seed, turnId) {
  return sha256Hex(`${seed}|turn|${turnId}`).slice(0, 32);
}

function clone(value) {
  return structuredClone(value);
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

function openingTurn(turnId, requestId) {
  const rngKey = rngKeyFor(SEED, turnId);
  const outcome = evaluateOpeningResponse({
    raw: openingRaw(),
    probeId: requestId,
    rngKey,
    parent: createEmptyWorldSnapshot({ rngKey, storyPoint: 1, rulesVersion: 1 }),
    storyPoint: 1,
    rulesVersion: 1,
  });
  assert.equal(outcome.ok, true, JSON.stringify(outcome));
  const request = {
    kind: "opening",
    parentRequestId: null,
    expectedHeadRequestId: null,
    regenerateTargetRequestId: null,
    action: null,
  };
  const turn = {
    schemaVersion: 1,
    id: turnId,
    campaignId: CAMPAIGN_ID,
    parentId: null,
    kind: "opening",
    requestId,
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
    stateAfter: outcome.snapshot,
    createdAt: NOW,
  };
  const validation = validateTurnDocument(turn);
  assert.equal(validation.ok, true, JSON.stringify(validation));
  return validation.value;
}

function actTurn(input) {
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
    stateAfter: input.outcome.snapshot,
    createdAt: NOW,
  };
  const validation = validateTurnDocument(turn);
  assert.equal(validation.ok, true, JSON.stringify(validation));
  return validation.value;
}

function correctionTurn(input) {
  const parsed = canonicalizeCorrectionEdits(input.edits);
  assert.equal(parsed.ok, true, JSON.stringify(parsed));
  const request = {
    kind: "correction",
    parentRequestId: input.parentRequestId,
    expectedHeadRequestId: input.expectedHeadRequestId,
    regenerateTargetRequestId: null,
    edits: parsed.edits,
  };
  const applied = applyCorrection(input.parent.stateAfter, parsed.edits);
  assert.equal(applied.ok, true, JSON.stringify(applied));
  const turn = {
    schemaVersion: 1,
    id: input.id,
    campaignId: CAMPAIGN_ID,
    parentId: input.parentId,
    kind: "correction",
    requestId: input.requestId,
    requestHash: hashTuple(request),
    request,
    storyPoint: input.parent.storyPoint,
    rulesVersion: 1,
    response: {
      beats: [],
      recap: input.parent.response.recap,
      choices: [],
    },
    roll: null,
    backOff: null,
    move: null,
    operations: { npcs: [], quests: [], facts: [], pressures: [] },
    notices: [{ code: "correction_applied", path: "", message: "Player correction applied." }],
    model: null,
    stateAfter: applied.snapshot,
    createdAt: NOW,
  };
  const validation = validateTurnDocument(turn);
  assert.equal(validation.ok, true, JSON.stringify(validation));
  return validation.value;
}

function rollTurn(input) {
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
    stateAfter: input.outcome.snapshot,
    createdAt: NOW,
  };
  const validation = validateTurnDocument(turn);
  assert.equal(validation.ok, true, JSON.stringify(validation));
  return validation.value;
}

function backOffTurn(input) {
  const request = {
    kind: "back_off",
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
    kind: "back_off",
    requestId: input.requestId,
    requestHash: hashTuple(request),
    request,
    storyPoint: input.storyPoint,
    rulesVersion: 1,
    response: {
      beats: input.outcome.response.beats,
      recap: input.outcome.response.recap,
      choices: input.outcome.response.choices,
    },
    roll: null,
    backOff: { checkId: input.checkId },
    move: input.outcome.move,
    operations: input.outcome.operations,
    notices: input.outcome.notices,
    model: modelInfo(),
    stateAfter: input.outcome.snapshot,
    createdAt: NOW,
  };
  const validation = validateTurnDocument(turn);
  assert.equal(validation.ok, true, JSON.stringify(validation));
  return validation.value;
}

function buildFixture() {
  const opening = openingTurn(TURN_IDS[0], "req-open");
  const nudgeOutcome = evaluateActResponse({
    raw: actRaw({
      recap: "Watch the quay.",
      changes: {
        npcs: [],
        quests: [],
        facts: [],
        pressures: [{ op: "update", id: "pressure:1", changes: { sign: "Chains rattle louder." } }],
      },
    }),
    probeId: "req-nudge",
    rngKey: rngKeyFor(SEED, TURN_IDS[8]),
    parent: opening.stateAfter,
    storyPoint: 2,
    rulesVersion: 1,
    actionKind: "say",
    seed: SEED,
    sha256: sha256Hex,
  });
  assert.equal(nudgeOutcome.ok, true, JSON.stringify(nudgeOutcome));
  const nudge = actTurn({
    id: TURN_IDS[8],
    parentId: opening.id,
    requestId: "req-nudge",
    parentRequestId: opening.requestId,
    expectedHeadRequestId: opening.requestId,
    action: { kind: "say", text: "Watch the quay." },
    storyPoint: 2,
    outcome: nudgeOutcome,
  });
  const tryOutcome = evaluateActResponse({
    raw: actRaw({
      recap: "Try gate.",
      check: { ...CHECK_OFFER },
      moveAck: { moveId: "move:3:pressure:1", outcome: "deferred" },
    }),
    probeId: "req-try-a",
    rngKey: rngKeyFor(SEED, TURN_IDS[1]),
    parent: nudge.stateAfter,
    storyPoint: 3,
    rulesVersion: 1,
    actionKind: "try",
    seed: SEED,
    sha256: sha256Hex,
  });
  assert.equal(tryOutcome.ok, true, JSON.stringify(tryOutcome));
  const tryAct = actTurn({
    id: TURN_IDS[1],
    parentId: nudge.id,
    requestId: "req-try-a",
    parentRequestId: nudge.requestId,
    expectedHeadRequestId: nudge.requestId,
    action: { kind: "try", text: "Force the gate." },
    storyPoint: 3,
    outcome: tryOutcome,
  });
  const correction = correctionTurn({
    id: TURN_IDS[2],
    parentId: tryAct.id,
    requestId: "req-corr-a",
    parentRequestId: tryAct.requestId,
    expectedHeadRequestId: tryAct.requestId,
    edits: [{ kind: "npc", id: "npc:1", changes: { summary: "Corrected." } }],
    parent: tryAct,
  });

  const pendingCheckId = correction.stateAfter.pendingCheck.id;
  const rollOutcome = evaluateRollResponse({
    raw: actRaw({ recap: "Roll resolves." }),
    probeId: "req-roll",
    rngKey: rngKeyFor(SEED, TURN_IDS[3]),
    parent: correction.stateAfter,
    storyPoint: 4,
    rulesVersion: 1,
    checkId: pendingCheckId,
    seed: SEED,
    sha256: sha256Hex,
  });
  assert.equal(rollOutcome.ok, true, JSON.stringify(rollOutcome));
  const roll = rollTurn({
    id: TURN_IDS[3],
    parentId: correction.id,
    requestId: "req-roll",
    parentRequestId: correction.requestId,
    expectedHeadRequestId: correction.requestId,
    checkId: pendingCheckId,
    storyPoint: 4,
    outcome: rollOutcome,
  });

  const regenRollOutcome = evaluateRollResponse({
    raw: actRaw({ recap: "Roll again." }),
    probeId: "req-roll-regen",
    rngKey: roll.stateAfter.rngKey,
    parent: correction.stateAfter,
    storyPoint: 4,
    rulesVersion: 1,
    checkId: pendingCheckId,
    seed: SEED,
    sha256: sha256Hex,
    regeneration: { storedMove: copiedMoveForTarget(roll) },
  });
  assert.equal(regenRollOutcome.ok, true, JSON.stringify(regenRollOutcome));
  const regenRoll = rollTurn({
    id: TURN_IDS[4],
    parentId: correction.id,
    requestId: "req-roll-regen",
    parentRequestId: correction.requestId,
    expectedHeadRequestId: roll.requestId,
    regenerateTargetRequestId: roll.requestId,
    checkId: pendingCheckId,
    storyPoint: 4,
    outcome: regenRollOutcome,
  });

  const backOffOutcome = evaluateBackOffResponse({
    raw: actRaw({ recap: "Back off." }),
    probeId: "req-backoff",
    rngKey: rngKeyFor(SEED, TURN_IDS[5]),
    parent: correction.stateAfter,
    storyPoint: 4,
    rulesVersion: 1,
    checkId: pendingCheckId,
    seed: SEED,
    sha256: sha256Hex,
  });
  assert.equal(backOffOutcome.ok, true, JSON.stringify(backOffOutcome));
  const backOff = backOffTurn({
    id: TURN_IDS[5],
    parentId: correction.id,
    requestId: "req-backoff",
    parentRequestId: correction.requestId,
    expectedHeadRequestId: correction.requestId,
    checkId: pendingCheckId,
    storyPoint: 4,
    outcome: backOffOutcome,
  });

  const regenBackOffOutcome = evaluateBackOffResponse({
    raw: actRaw({ recap: "Back off again." }),
    probeId: "req-backoff-regen",
    rngKey: backOff.stateAfter.rngKey,
    parent: correction.stateAfter,
    storyPoint: 4,
    rulesVersion: 1,
    checkId: pendingCheckId,
    seed: SEED,
    sha256: sha256Hex,
    regeneration: { storedMove: copiedMoveForTarget(backOff) },
  });
  assert.equal(regenBackOffOutcome.ok, true, JSON.stringify(regenBackOffOutcome));
  const regenBackOff = backOffTurn({
    id: TURN_IDS[6],
    parentId: correction.id,
    requestId: "req-backoff-regen",
    parentRequestId: correction.requestId,
    expectedHeadRequestId: backOff.requestId,
    regenerateTargetRequestId: backOff.requestId,
    checkId: pendingCheckId,
    storyPoint: 4,
    outcome: regenBackOffOutcome,
  });

  const regenActOutcome = evaluateActResponse({
    raw: actRaw({ recap: "Try again." }),
    probeId: "req-try-regen",
    rngKey: tryAct.stateAfter.rngKey,
    parent: nudge.stateAfter,
    storyPoint: 3,
    rulesVersion: 1,
    actionKind: "try",
    seed: SEED,
    sha256: sha256Hex,
    regeneration: {
      copiedCheck: copiedCheckForTarget(tryAct),
      storedMove: copiedMoveForTarget(tryAct),
    },
  });
  assert.equal(regenActOutcome.ok, true, JSON.stringify(regenActOutcome));
  const regenAct = actTurn({
    id: TURN_IDS[7],
    parentId: nudge.id,
    requestId: "req-try-regen",
    parentRequestId: nudge.requestId,
    expectedHeadRequestId: tryAct.requestId,
    regenerateTargetRequestId: tryAct.requestId,
    action: { kind: "try", text: "Force the gate." },
    storyPoint: 3,
    outcome: regenActOutcome,
  });

  const turns = [opening, nudge, tryAct, correction, regenAct, roll, regenRoll, backOff, regenBackOff];
  const nodes = turns.map((turn) => progressNodeFromTurn(turn));
  const progress = {
    schemaVersion: 1,
    campaignId: CAMPAIGN_ID,
    headTurnId: regenAct.id,
    nodes,
    inflight: null,
    interrupted: [],
    turnLost: null,
  };
  const campaign = {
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
    savePoints: [
      { id: "sp-1", name: "Gate", turnId: tryAct.id, createdAt: NOW },
      { id: "sp-2", name: "Roll", turnId: roll.id, createdAt: NOW },
    ],
    createdAt: NOW,
    updatedAt: NOW,
  };
  const envelope = buildBackupEnvelope({ campaign, progress, turns, exportedAt: NOW });
  return {
    envelope,
    campaign,
    progress,
    turns,
    opening,
    nudge,
    tryAct,
    correction,
    roll,
    regenRoll,
    backOff,
    regenBackOff,
    regenAct,
  };
}

const FIXTURE = buildFixture();

function errorCodesFor(result) {
  return result.ok ? [] : [...new Set(result.errors.map((entry) => entry.code))].sort();
}

function assertCode(label, code, result) {
  assert.equal(result.ok, false, `${label} should fail validation`);
  assert.ok(
    errorCodesFor(result).includes(code),
    `${label}: expected code ${code}, got ${JSON.stringify(errorCodesFor(result))}`,
  );
  if (result.ok === false) assert.ok(result.errors.length <= BACKUP_ERROR_LIMIT, label);
}

function validate(env) {
  return validateBackupEnvelope(env, { sha256: sha256Hex });
}

test("backup envelope builds and validates with the complete tree", () => {
  const envelope = clone(FIXTURE.envelope);
  assert.equal(envelope.format, BACKUP_FORMAT);
  assert.equal(envelope.formatVersion, BACKUP_FORMAT_VERSION);
  assert.equal(envelope.campaign.narratorConnectionId, null);
  assert.equal(envelope.campaign.lifecycle, "ready");
  assert.equal(Object.hasOwn(envelope.progress, "inflight"), false);
  assert.equal(Object.hasOwn(envelope.progress, "interrupted"), false);
  assert.equal(Object.hasOwn(envelope.progress, "turnLost"), false);
  for (const node of envelope.progress.nodes) assert.equal(Object.hasOwn(node, "lost"), false);
  assert.equal(envelope.turns.length, envelope.progress.nodes.length);
  const result = validate(envelope);
  assert.equal(result.ok, true, JSON.stringify(result));
  if (result.ok) assert.equal(result.value.turns.length, FIXTURE.turns.length);
});

test("backup format 1 and 2 import and migrate schema 2 campaigns to content boundaries", () => {
  const format2 = clone(FIXTURE.envelope);
  const result2 = validate(format2);
  assert.equal(result2.ok, true, JSON.stringify(result2));
  if (result2.ok) {
    assert.equal(result2.value.formatVersion, 2);
    assert.equal(result2.value.campaign.schemaVersion, 3);
  }

  const format1 = clone(FIXTURE.envelope);
  format1.formatVersion = 1;
  const result1 = validate(format1);
  assert.equal(result1.ok, true, JSON.stringify(result1));
  if (result1.ok) assert.equal(result1.value.formatVersion, 1);

  const v2Backup = clone(FIXTURE.envelope);
  v2Backup.formatVersion = 1;
  const rawCampaign = v2Backup.campaign;
  v2Backup.campaign = {
    schemaVersion: 2,
    id: rawCampaign.id,
    title: rawCampaign.title,
    premise: rawCampaign.premise,
    tone: rawCampaign.tone,
    writingDirections: rawCampaign.writingDirections,
    playerName: rawCampaign.playerName,
    playerDescription: rawCampaign.playerDescription,
    contentSetting: "Teen mystery.",
    contentLimits: "No graphic harm.",
    narratorConnectionId: null,
    seed: rawCampaign.seed,
    rulesVersion: 1,
    lifecycle: "ready",
    savePoints: rawCampaign.savePoints,
    createdAt: rawCampaign.createdAt,
    updatedAt: rawCampaign.updatedAt,
  };
  const migrated = validate(v2Backup);
  assert.equal(migrated.ok, true, JSON.stringify(migrated));
  if (migrated.ok) {
    assert.equal(migrated.value.campaign.schemaVersion, 3);
    assert.equal(migrated.value.campaign.contentBoundaries, "Teen mystery.\n\nNo graphic harm.");
    assert.equal(migrated.value.campaign.recordsConnectionId, null);
    assert.equal(migrated.value.campaign.openingPlan, "");
    assert.equal(migrated.value.campaign.rulesVersion, 1);
  }

  const rules2 = clone(FIXTURE.envelope);
  rules2.campaign.rulesVersion = 2;
  const resultRules2 = validate(rules2);
  assert.equal(resultRules2.ok, true, JSON.stringify(resultRules2));
  if (resultRules2.ok) assert.equal(resultRules2.value.campaign.rulesVersion, 2);

  const badVersion = clone(FIXTURE.envelope);
  badVersion.formatVersion = 3;
  assertCode("format version", "backup.format_version", validate(badVersion));

  let turnNumber = 100;
  const remapped = remapBackup(
    {
      ...clone(FIXTURE.envelope),
      campaign: { ...clone(FIXTURE.envelope.campaign), recordsConnectionId: "conn-records" },
    },
    {
      newCampaignId: "tavola:campaign:00000000-0000-4000-8000-000000000099",
      newTurnId: () => `tavola:turn:00000000-0000-4000-8000-${String((turnNumber += 1)).padStart(12, "0")}`,
      now: NOW,
    },
  );
  assert.equal(remapped.campaign.recordsConnectionId, null);
});

test("backup validation rejects malformed structure and references with a bounded safe code", () => {
  const cases = [
    ["format", (env) => (env.format = "other"), "backup.format"],
    ["format version", (env) => (env.formatVersion = 3), "backup.format_version"],
    ["exported at", (env) => (env.exportedAt = "not a date"), "backup.exported_at"],
    ["envelope extra key", (env) => (env.extra = true), "unknown_key"],
    ["campaign lifecycle", (env) => (env.campaign.lifecycle = "importing"), "backup.campaign_lifecycle"],
    [
      "campaign connection id",
      (env) => (env.campaign.narratorConnectionId = "conn-x"),
      "backup.connection_id",
    ],
    [
      "campaign records connection id",
      (env) => (env.campaign.recordsConnectionId = "conn-records"),
      "backup.connection_id",
    ],
    ["progress extra key", (env) => (env.progress.inflight = null), "unknown_key"],
    ["node lost marker", (env) => (env.progress.nodes[2].lost = true), "backup.node_lost"],
    ["turn extra key", (env) => (env.turns[2].extra = true), "unknown_key"],
    ["turn count", (env) => env.turns.pop(), "backup.turns_count"],
    ["turn order id", (env) => (env.turns[2].id = TURN_IDS[7]), "backup.turn_order"],
    [
      "turn campaign id",
      (env) => (env.turns[2].campaignId = "tavola:campaign:11111111-1111-4111-8111-111111111111"),
      "backup.turn_campaign",
    ],
    [
      "duplicate request id",
      (env) => (env.progress.nodes[2].requestId = env.progress.nodes[0].requestId),
      "node.request_duplicate",
    ],
    ["node recap mismatch", (env) => (env.progress.nodes[2].recap = "Different."), "backup.node_mismatch"],
    [
      "parent order",
      (env) => (env.progress.nodes[2].parentId = env.progress.nodes[3].turnId),
      "backup.parent_order",
    ],
    ["opening parent", (env) => (env.progress.nodes[0].parentId = TURN_IDS[8]), "parentId.root"],
    [
      "save point turn",
      (env) => {
        env.campaign.savePoints[0].turnId = "tavola:turn:99999999-9999-4999-8999-999999999999";
      },
      "backup.save_point_turn",
    ],
    [
      "story point",
      (env) => {
        env.progress.nodes[6].storyPoint = 5;
        env.turns[6].storyPoint = 5;
        env.turns[6].stateAfter.storyPoint = 5;
      },
      "backup.story_point",
    ],
    ["version key", (env) => (env.progress.nodes[2].versionKey = "f".repeat(32)), "backup.version_key"],
    ["rng key syntax", (env) => (env.turns[0].stateAfter.rngKey = "short"), "rngKey.invalid"],
    [
      "correction rng key",
      (env) => {
        env.turns[3].stateAfter.rngKey = "f".repeat(32);
        env.turns[3].stateAfter.pendingCheck.id = checkIdFor(3, "f".repeat(32));
      },
      "backup.rng_key",
    ],
    [
      "regenerate target correction",
      (env) => {
        env.turns[4].request.regenerateTargetRequestId = env.turns[3].requestId;
        env.turns[4].requestHash = hashTuple(env.turns[4].request);
      },
      "backup.regenerate_target",
    ],
    [
      "regenerate target missing",
      (env) => {
        env.turns[4].request.regenerateTargetRequestId = "req-missing";
        env.turns[4].requestHash = hashTuple(env.turns[4].request);
      },
      "backup.regenerate_target",
    ],
    [
      "regenerate mutual cycle",
      (env) => {
        env.turns[2].request.regenerateTargetRequestId = env.turns[4].requestId;
        env.turns[2].requestHash = hashTuple(env.turns[2].request);
      },
      "backup.regenerate_target",
    ],
    [
      "regenerate target appears later",
      (env) => {
        const order = [0, 1, 4, 2, 3, 5, 6, 7, 8];
        env.progress.nodes = order.map((index) => env.progress.nodes[index]);
        env.turns = order.map((index) => env.turns[index]);
      },
      "backup.regenerate_target",
    ],
    [
      "regenerated after revealed check",
      (env) => {
        const order = [0, 1, 2, 3, 5, 4, 6, 7, 8];
        env.progress.nodes = order.map((index) => env.progress.nodes[index]);
        env.turns = order.map((index) => env.turns[index]);
      },
      "backup.regenerate_revealed",
    ],
    ["regenerated rng key", (env) => (env.turns[6].stateAfter.rngKey = "f".repeat(32)), "backup.rng_key"],
    ["request hash", (env) => (env.turns[2].requestHash = "0".repeat(64)), "backup.request_hash"],
    [
      "parent request",
      (env) => {
        env.turns[2].request.parentRequestId = env.turns[4].requestId;
        env.turns[2].requestHash = hashTuple(env.turns[2].request);
      },
      "backup.parent_request",
    ],
    [
      "expected head ref",
      (env) => {
        env.turns[2].request.expectedHeadRequestId = "req-missing";
        env.turns[2].requestHash = hashTuple(env.turns[2].request);
      },
      "backup.request_ref",
    ],
    [
      "regenerate action changed",
      (env) => {
        env.turns[4].request.action.text = "Changed.";
        env.turns[4].requestHash = hashTuple(env.turns[4].request);
      },
      "backup.regenerate_action",
    ],
    [
      "regenerate target kind",
      (env) => {
        env.turns[4].request.regenerateTargetRequestId = env.turns[0].requestId;
        env.turns[4].requestHash = hashTuple(env.turns[4].request);
      },
      "backup.regenerate_kind",
    ],
    [
      "correction nonexistent target",
      (env) => {
        env.turns[3].request.edits = [{ kind: "npc", id: "npc:99", changes: { summary: "X" } }];
        env.turns[3].requestHash = hashTuple(env.turns[3].request);
      },
      "backup.correction_edits",
    ],
    [
      "correction invalid transition",
      (env) => {
        env.turns[3].request.edits = [{ kind: "quest", id: "quest:1", changes: { status: "offered" } }];
        env.turns[3].requestHash = hashTuple(env.turns[3].request);
      },
      "backup.correction_edits",
    ],
    [
      "correction copied check",
      (env) => {
        env.turns[3].stateAfter.pendingCheck.offer.stake = "Changed.";
      },
      "backup.correction_copied",
    ],
    [
      "correction copied clocks",
      (env) => {
        env.turns[3].stateAfter.pressures[0].clock.filled = 2;
      },
      "backup.correction_copied",
    ],
    [
      "correction copied pending move",
      (env) => {
        env.turns[3].stateAfter.pendingMove.deliveries = 0;
      },
      "backup.correction_copied",
    ],
    ["correction model block", (env) => (env.turns[3].model = modelInfo()), "model.invalid"],
    [
      "roll parent check",
      (env) => {
        const otherId = checkIdFor(5, "f".repeat(32));
        env.turns[5].request.checkId = otherId;
        env.turns[5].roll.checkId = otherId;
        env.turns[5].requestHash = hashTuple(env.turns[5].request);
      },
      "backup.check_parent",
    ],
    [
      "roll reveal",
      (env) => {
        env.progress.nodes[5].revealedCheckId = checkIdFor(5, "f".repeat(32));
      },
      "backup.revealed_check",
    ],
    [
      "back off reveal",
      (env) => {
        env.progress.nodes[7].revealedCheckId = checkIdFor(5, "f".repeat(32));
      },
      "revealedCheckId.invalid",
    ],
    ["opening zero beats", (env) => (env.turns[0].response.beats = []), "beats.count"],
    [
      "opening missing scene location",
      (env) => (env.turns[0].stateAfter.scene.location = "   "),
      "scene.location.required",
    ],
    ["opening empty head", (env) => (env.progress.headTurnId = null), "backup.head_turn"],
    ["rules version", (env) => (env.turns[0].rulesVersion = 2), "rulesVersion.invalid"],
    [
      "active fact cap",
      (env) => {
        const snapshot = env.turns[0].stateAfter;
        snapshot.counters.fact = 121;
        snapshot.facts = Array.from({ length: 121 }, (_, index) => ({
          id: `fact:${index + 1}`,
          text: "Fact.",
          status: "active",
        }));
      },
      "facts.cap",
    ],
    ["seed null with turns", (env) => (env.campaign.seed = null), "backup.seed"],
    ["seed invalid", (env) => (env.campaign.seed = "not-a-seed"), "seed.invalid"],
  ];
  for (const [name, mutate, code] of cases) {
    const env = clone(FIXTURE.envelope);
    mutate(env);
    assertCode(name, code, validate(env));
  }
});

test("backup validation rejects an act after a pending check", () => {
  const actAfterCheck = clone(FIXTURE.envelope);
  const forged = actAfterCheck.turns[4];
  forged.parentId = actAfterCheck.turns[3].id;
  actAfterCheck.progress.nodes[4].parentId = actAfterCheck.turns[3].id;
  forged.request.parentRequestId = actAfterCheck.turns[3].requestId;
  forged.request.expectedHeadRequestId = actAfterCheck.turns[3].requestId;
  forged.requestHash = hashTuple(forged.request);
  assertCode("act after pending check", "backup.act_pending_check", validate(actAfterCheck));
});

test("backup validation rejects an opening with a pending move", () => {
  const openingPendingMove = clone(FIXTURE.envelope);
  openingPendingMove.turns[0].stateAfter.pendingMove = {
    id: "move:1:pressure:1",
    pressureId: "pressure:1",
    text: "Close the gates",
    selectedStoryPoint: 1,
    deliveries: 0,
  };
  assertCode("opening pending move", "backup.move_delivery", validate(openingPendingMove));
});

test("a correction snapshot over budget fails import validation", () => {
  const env = clone(FIXTURE.envelope);
  const snapshot = env.turns[3].stateAfter;
  const long = "x".repeat(600);
  snapshot.counters.npc = 60;
  snapshot.npcs = Array.from({ length: 60 }, (_, index) => ({
    id: `npc:${index + 1}`,
    name: "N".repeat(80),
    role: "R".repeat(120),
    summary: long,
    appearance: long,
    speech: "S".repeat(200),
    want: "W".repeat(300),
    nextAction: "A".repeat(300),
    status: "T".repeat(120),
  }));
  snapshot.counters.fact = 120;
  snapshot.facts = Array.from({ length: 120 }, (_, index) => ({
    id: `fact:${index + 1}`,
    text: "F".repeat(300),
    status: "active",
  }));
  const result = validate(env);
  assert.equal(result.ok, false);
  assert.ok(result.ok === false && result.errors.some((entry) => entry.code === "snapshot.too_large"));

  // Misusing the closing exception: the edits claim a fact close, but the
  // stored snapshot is still larger than its parent and over budget.
  const closingEnv = clone(FIXTURE.envelope);
  closingEnv.turns[3].stateAfter = clone(snapshot);
  closingEnv.turns[3].request.edits = [{ kind: "fact", id: "fact:1", changes: { status: "closed" } }];
  closingEnv.turns[3].requestHash = hashTuple(closingEnv.turns[3].request);
  const closingResult = validate(closingEnv);
  assert.equal(closingResult.ok, false);
  assert.ok(
    closingResult.ok === false && closingResult.errors.some((entry) => entry.code === "snapshot.too_large"),
  );
});

test("empty draft backups export null seed and import generates a seed", () => {
  const campaign = {
    ...clone(FIXTURE.campaign),
    seed: null,
    narratorConnectionId: null,
    savePoints: [],
  };
  const envelope = buildBackupEnvelope({
    campaign,
    progress: null,
    turns: [],
    exportedAt: NOW,
  });
  assert.deepEqual(envelope.progress, { schemaVersion: 1, headTurnId: null, nodes: [] });
  assert.equal(envelope.campaign.seed, null);
  const result = validate(envelope);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.ok && result.value.campaign.seed, null);

  const newCampaignId = "tavola:campaign:22222222-2222-4222-8222-222222222222";
  const seed = "fedcba9876543210fedcba9876543210";
  let generated = 0;
  const remapped = remapBackup(result.ok ? result.value : envelope, {
    newCampaignId,
    newTurnId: () => {
      generated += 1;
      return `tavola:turn:33333333-3333-4333-8333-${String(generated).padStart(12, "0")}`;
    },
    seed,
    now: NOW,
  });
  assert.equal(generated, 0);
  assert.equal(remapped.progress, null);
  assert.deepEqual(remapped.turns, []);
  assert.equal(remapped.campaign.id, newCampaignId);
  assert.equal(remapped.campaign.seed, seed);
  assert.equal(remapped.campaign.lifecycle, "importing");
  assert.equal(remapped.campaign.narratorConnectionId, null);
  assert.equal(remapped.campaign.createdAt, FIXTURE.campaign.createdAt);

  assert.throws(() =>
    remapBackup(result.ok ? result.value : envelope, {
      newCampaignId,
      newTurnId: () => newCampaignId,
      now: NOW,
    }),
  );
});

test("backup remap rewrites document ids and preserves stored state", () => {
  const result = validate(clone(FIXTURE.envelope));
  assert.equal(result.ok, true, JSON.stringify(result));
  if (!result.ok) return;
  const newCampaignId = "tavola:campaign:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const newTurnIds = FIXTURE.turns.map(
    (_, index) => `tavola:turn:bbbbbbbb-bbbb-4bbb-8bbb-${String(index + 1).padStart(12, "0")}`,
  );
  let nextTurn = 0;
  const remapped = remapBackup(result.value, {
    newCampaignId,
    newTurnId: () => newTurnIds[nextTurn++],
    now: "2026-12-16T00:00:00.000Z",
  });
  assert.equal(remapped.campaign.id, newCampaignId);
  assert.equal(remapped.campaign.narratorConnectionId, null);
  assert.equal(remapped.campaign.lifecycle, "importing");
  assert.equal(remapped.campaign.seed, SEED);
  assert.equal(remapped.campaign.createdAt, FIXTURE.campaign.createdAt);
  assert.equal(remapped.campaign.updatedAt, "2026-12-16T00:00:00.000Z");
  assert.equal(remapped.campaign.savePoints.length, 2);
  assert.equal(remapped.campaign.savePoints[0].id, "sp-1");
  assert.equal(remapped.campaign.savePoints[0].name, "Gate");
  assert.equal(remapped.campaign.savePoints[0].createdAt, NOW);
  assert.equal(remapped.campaign.savePoints[0].turnId, newTurnIds[2]);
  assert.equal(remapped.campaign.savePoints[1].turnId, newTurnIds[5]);
  assert.ok(remapped.progress);
  assert.equal(remapped.progress.campaignId, newCampaignId);
  assert.equal(remapped.progress.headTurnId, newTurnIds[4]);
  assert.equal(remapped.progress.inflight, null);
  assert.deepEqual(remapped.progress.interrupted, []);
  assert.equal(remapped.progress.turnLost, null);
  assert.equal(remapped.turns.length, FIXTURE.turns.length);
  remapped.turns.forEach((turn, index) => {
    const original = FIXTURE.turns[index];
    const node = remapped.progress.nodes[index];
    assert.equal(turn.id, newTurnIds[index]);
    assert.equal(turn.campaignId, newCampaignId);
    assert.equal(
      turn.parentId,
      original.parentId === null
        ? null
        : newTurnIds[FIXTURE.turns.findIndex((entry) => entry.id === original.parentId)],
    );
    assert.equal(node.turnId, newTurnIds[index]);
    assert.equal(node.parentId, turn.parentId);
    assert.equal(turn.stateAfter.rngKey, original.stateAfter.rngKey);
    assert.equal(node.versionKey, original.stateAfter.rngKey);
    assert.equal(turn.requestId, original.requestId);
    assert.equal(turn.requestHash, original.requestHash);
    assert.equal(canonicalJson(turn.request), canonicalJson(original.request));
    assert.equal(canonicalJson(turn.stateAfter), canonicalJson(original.stateAfter));
    assert.equal(turn.storyPoint, original.storyPoint);
    assert.equal(turn.createdAt, original.createdAt);
  });
  const serialized = JSON.stringify(remapped);
  assert.equal(serialized.includes(CAMPAIGN_ID), false);
  for (const oldId of TURN_IDS) assert.equal(serialized.includes(oldId), false);

  const remappedEnvelope = buildBackupEnvelope({
    campaign: { ...remapped.campaign, lifecycle: "ready", narratorConnectionId: null },
    progress: remapped.progress,
    turns: remapped.turns,
    exportedAt: NOW,
  });
  const validated = validate(remappedEnvelope);
  assert.equal(validated.ok, true, JSON.stringify(validated));
});

test("backup validation stops at the error limit for oversized arrays", () => {
  const nodeEnv = clone(FIXTURE.envelope);
  nodeEnv.progress.nodes = new Array(BACKUP_ERROR_LIMIT + 10).fill(null);
  nodeEnv.turns = [];
  const nodeResult = validate(nodeEnv);
  assert.equal(nodeResult.ok, false);
  assert.ok(nodeResult.ok === false && nodeResult.errors.length <= BACKUP_ERROR_LIMIT);

  const turnEnv = clone(FIXTURE.envelope);
  turnEnv.turns = new Array(BACKUP_ERROR_LIMIT + 10).fill({});
  const turnResult = validate(turnEnv);
  assert.equal(turnResult.ok, false);
  assert.ok(turnResult.ok === false && turnResult.errors.length <= BACKUP_ERROR_LIMIT);

  const beatEnv = clone(FIXTURE.envelope);
  beatEnv.turns[0].response.beats = new Array(BACKUP_ERROR_LIMIT + 10).fill({
    kind: "narration",
    text: "Beat.",
  });
  const beatResult = validate(beatEnv);
  assert.equal(beatResult.ok, false);
  assert.ok(beatResult.ok === false && beatResult.errors.length <= BACKUP_ERROR_LIMIT);
});

test("code point helpers count surrogate pairs and reject a large recap", () => {
  assert.equal(codePointLength("a\uD83D\uDE00b"), 3);
  assert.equal(codePointLength("\uD83D\uDE00\uD83D\uDE00"), 2);
  assert.equal(codePointLength("\uD83D"), 1);
  assert.equal(codePointLength("\uDE00"), 1);
  assert.equal(codePointLength("a\uD83Db"), 3);
  assert.equal(codePointsAtMost("a".repeat(300), 300), true);
  assert.equal(codePointsAtMost("a".repeat(301), 300), false);
  assert.equal(codePointsAtMost("\uD83D\uDE00".repeat(301), 300), false);
  assert.equal(truncateCodePoints("a\uD83D\uDE00b", 2), "a\uD83D\uDE00");
  assert.equal(truncateCodePoints("abc", 0), "");
  assert.equal(truncateCodePoints("\uD83Dx", 1), "\uD83D");

  const turnEnv = clone(FIXTURE.envelope);
  turnEnv.turns[2].response.recap = "x".repeat(2_000_000);
  assertCode("large recap", "recap.invalid", validate(turnEnv));

  const progress = clone(FIXTURE.progress);
  progress.nodes[0].recap = "x".repeat(2_000_000);
  const progressResult = validateProgressDocument(progress);
  assert.equal(progressResult.ok, false);
  if (!progressResult.ok) assert.ok(progressResult.errors.some((entry) => entry.code === "recap.invalid"));
});

test("backup validation errors are bounded and never echo stored content", () => {
  const env = clone(FIXTURE.envelope);
  env["SECRET_MARKER_KEY"] = "SECRET_MARKER_VALUE";
  env.campaign.title = "SECRET_MARKER_TITLE";
  env.turns[3].request.edits = [
    {
      kind: "npc",
      id: "npc:1",
      changes: { SECRET_MARKER_EDIT_FIELD: "SECRET_MARKER_EDIT_VALUE" },
    },
  ];
  env.turns = Array.from({ length: 30 }, (_, index) => ({
    schemaVersion: 1,
    id: `SECRET_MARKER_TURN_${index}`,
    extra: "SECRET_MARKER_FIELD",
  }));
  const result = validate(env);
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.ok(result.errors.length > 0);
  assert.ok(result.errors.length <= BACKUP_ERROR_LIMIT);
  const serialized = JSON.stringify(result.errors);
  assert.equal(serialized.includes("SECRET_MARKER"), false);
  for (const entry of result.errors) {
    assert.ok(entry.path.length <= 120);
    assert.ok(entry.code.length > 0 && entry.code.length <= 80);
    assert.ok(entry.message.length > 0 && entry.message.length <= 300);
  }
});
