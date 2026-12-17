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
import { validateCampaignDocument } from "../src/core/campaign.ts";
import { checkIdFor, rollCheck } from "../src/core/check.ts";
import { evaluateOpeningResponse } from "../src/core/opening.ts";
import { evaluateActResponse } from "../src/core/act.ts";
import { evaluateRollResponse, evaluateBackOffResponse } from "../src/core/check-turns.ts";
import { applyCorrection, canonicalizeCorrectionEdits } from "../src/core/correction.ts";
import { copiedCheckForTarget, copiedMoveForTarget } from "../src/core/regenerate.ts";
import { progressNodeFromTurn, validateProgressDocument } from "../src/core/progress.ts";
import { validateTurnDocument } from "../src/core/turn.ts";
import { createEmptyWorldSnapshot, validateWorldSnapshot } from "../src/core/world.ts";
import {
  buildClosedRecordTrimmedEnvelope,
  buildTrimmedCorrectionEnvelope,
  buildTrimmedRegeneratedEnvelope,
} from "./backup-trimmed.mjs";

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

const EXPECTED_CODE_SETS = {
  format: ["backup.format"],
  "format version": ["backup.format_version"],
  "exported at": ["backup.exported_at"],
  "envelope extra key": ["unknown_key"],
  "campaign lifecycle": ["backup.campaign_lifecycle"],
  "campaign connection id": ["backup.connection_id"],
  "progress extra key": ["unknown_key"],
  "node lost marker": ["backup.node_lost"],
  "turn extra key": ["unknown_key"],
  "turn count": ["backup.turns_count"],
  "turn order id": [
    "backup.correction_copied",
    "backup.rng_key",
    "backup.turn_duplicate",
    "backup.turn_order",
  ],
  "turn campaign id": ["backup.turn_campaign"],
  "duplicate request id": ["node.request_duplicate", "parentId.unknown"],
  "node recap mismatch": ["backup.node_mismatch"],
  "parent order": [
    "backup.act_pending_check",
    "backup.move_delivery",
    "backup.move_effect",
    "backup.node_mismatch",
    "backup.parent_order",
    "backup.parent_request",
    "backup.regenerate_target",
    "backup.story_point",
  ],
  "opening parent": ["parentId.root", "parentId.unknown"],
  "save point turn": ["backup.save_point_turn"],
  "story point": ["backup.move_effect", "backup.story_point"],
  "version key": ["backup.node_mismatch", "backup.rng_key", "backup.version_key"],
  "rng key syntax": ["rngKey.invalid"],
  "correction rng key": [
    "backup.check_parent",
    "backup.correction_copied",
    "backup.correction_state",
    "backup.move_effect",
    "backup.node_mismatch",
    "backup.rng_key",
    "backup.version_key",
  ],
  "regenerate target correction": [
    "backup.copied_check",
    "backup.move_delivery",
    "backup.node_mismatch",
    "backup.regenerate_kind",
    "backup.regenerate_target",
  ],
  "regenerate target missing": ["backup.node_mismatch", "backup.regenerate_target"],
  "regenerate mutual cycle": ["backup.node_mismatch", "backup.regenerate_target"],
  "regenerate target appears later": ["backup.regenerate_target"],
  "regenerated after revealed check": ["backup.regenerate_revealed"],
  "regenerated rng key": ["backup.node_mismatch", "backup.rng_key", "backup.version_key"],
  "request hash": ["backup.node_mismatch", "backup.request_hash"],
  "parent request": ["backup.node_mismatch", "backup.parent_request"],
  "expected head ref": ["backup.node_mismatch", "backup.request_ref"],
  "regenerate action changed": ["backup.node_mismatch", "backup.regenerate_action"],
  "regenerate target kind": [
    "backup.copied_check",
    "backup.move_delivery",
    "backup.node_mismatch",
    "backup.regenerate_kind",
    "backup.regenerate_target",
  ],
  "correction nonexistent target": ["backup.correction_edits", "backup.node_mismatch"],
  "correction invalid transition": ["backup.correction_edits", "backup.node_mismatch"],
  "correction edits state mismatch": ["backup.correction_state"],
  "correction unrequested counter change": ["backup.correction_state"],
  "opening missing npc": ["no_npc"],
  "opening missing main quest": ["no_main_quest"],
  "opening missing active pressure": ["backup.opening_state", "no_active_pressure"],
  "opening zero beats": ["beats.count"],
  "opening missing scene location": ["scene.location.required"],
  "opening pressure dormant": ["backup.opening_state", "no_active_pressure"],
  "opening pressure resolved": ["backup.move_effect", "backup.opening_state", "no_active_pressure"],
  "opening pressure cadence": ["backup.opening_state", "backup.pressure_state"],
  "opening pressure clock": ["backup.move_effect", "backup.opening_state"],
  "opening pressure nudge": ["backup.move_delivery", "backup.opening_state"],
  "opening carried events": ["backup.opening_state"],
  "opening empty head": ["backup.head_turn"],
  "model pressure cadence": ["backup.pressure_state"],
  "model pressure nudge": ["backup.pressure_state"],
  "roll cause log emptied": ["backup.move_effect"],
  "correction copied check": ["backup.correction_copied", "backup.correction_state", "backup.roll_offer"],
  "correction copied clocks": ["backup.correction_copied", "backup.correction_state", "backup.move_effect"],
  "correction copied pending move": [
    "backup.correction_copied",
    "backup.correction_state",
    "backup.move_delivery",
    "backup.move_effect",
  ],
  "correction model block": ["model.invalid"],
  "offering check dice": [
    "backup.check_roll",
    "backup.copied_check",
    "backup.correction_copied",
    "backup.correction_state",
  ],
  "roll parent check": [
    "backup.check_parent",
    "backup.node_mismatch",
    "backup.regenerated_result",
    "backup.revealed_check",
  ],
  "roll result": ["backup.regenerated_result", "backup.roll_result"],
  "roll reveal": ["backup.node_mismatch", "backup.revealed_check"],
  "back off reveal": ["revealedCheckId.invalid"],
  "regenerated act check": ["backup.copied_check"],
  "regenerated roll result": ["backup.regenerated_result", "backup.roll_result"],
  "act pending check bypass": [
    "backup.act_pending_check",
    "backup.node_mismatch",
    "backup.regenerate_target",
    "backup.story_point",
  ],
  "deferred move pending text mismatch": [
    "backup.correction_copied",
    "backup.correction_state",
    "backup.move_delivery",
  ],
  "delivered move mismatch": ["backup.move_delivery", "backup.move_effect"],
  "regenerated move mismatch": ["backup.move_delivery"],
  "regenerated move effect": ["backup.move_effect"],
  "pending move deliveries": ["move.pending"],
  "rules version": ["rulesVersion.invalid", "stateAfter.rulesVersion"],
  "active fact cap": ["facts.cap"],
  "seed null with turns": ["backup.seed"],
  "seed invalid": ["seed.invalid"],
  "roll miss clock": ["backup.move_effect"],
  "roll miss cause": ["backup.move_effect"],
  "ordinary move clock": ["backup.correction_copied", "backup.correction_state", "backup.move_effect"],
  "ordinary move cause": ["backup.correction_state", "backup.move_effect"],
  "ordinary move outcome": [
    "backup.correction_copied",
    "backup.correction_state",
    "backup.move_delivery",
    "backup.move_effect",
  ],
  "ordinary roll move ack": ["backup.move_delivery", "backup.move_effect"],
};

function errorCodesFor(result) {
  return result.ok ? [] : [...new Set(result.errors.map((entry) => entry.code))].sort();
}

function assertExactCodes(name, code, result) {
  const expected = [...(EXPECTED_CODE_SETS[name] ?? [code])].sort();
  assert.deepEqual(
    errorCodesFor(result),
    expected,
    `${name}: expected exact codes ${JSON.stringify(expected)}, got ${JSON.stringify(result.ok ? [] : result.errors)}`,
  );
}

function validate(env) {
  return validateBackupEnvelope(env, { sha256: sha256Hex });
}

test("backup envelope builds and validates with the complete CP5 tree", () => {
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
  assert.equal(result.ok && result.value.turns.length, FIXTURE.turns.length);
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
  const v2Campaign = {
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
  v2Backup.campaign = v2Campaign;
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
  const rejected = validate(badVersion);
  assert.equal(rejected.ok, false);
  if (!rejected.ok) {
    assert.ok(rejected.errors.some((entry) => entry.code === "backup.format_version"));
  }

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

test("backup validation rejects each invariant mutation with a bounded safe code", () => {
  const cases = [
    [
      "format",
      (env) => {
        env.format = "other";
      },
      "backup.format",
    ],
    [
      "format version",
      (env) => {
        env.formatVersion = 3;
      },
      "backup.format_version",
    ],
    [
      "exported at",
      (env) => {
        env.exportedAt = "not a date";
      },
      "backup.exported_at",
    ],
    [
      "envelope extra key",
      (env) => {
        env.extra = true;
      },
      "unknown_key",
    ],
    [
      "campaign lifecycle",
      (env) => {
        env.campaign.lifecycle = "importing";
      },
      "backup.campaign_lifecycle",
    ],
    [
      "campaign connection id",
      (env) => {
        env.campaign.narratorConnectionId = "conn-x";
      },
      "backup.connection_id",
    ],
    [
      "campaign records connection id",
      (env) => {
        env.campaign.recordsConnectionId = "conn-records";
      },
      "backup.connection_id",
    ],
    [
      "progress extra key",
      (env) => {
        env.progress.inflight = null;
      },
      "unknown_key",
    ],
    [
      "node lost marker",
      (env) => {
        env.progress.nodes[2].lost = true;
      },
      "backup.node_lost",
    ],
    [
      "turn extra key",
      (env) => {
        env.turns[2].extra = true;
      },
      "unknown_key",
    ],
    [
      "turn count",
      (env) => {
        env.turns.pop();
      },
      "backup.turns_count",
    ],
    [
      "turn order id",
      (env) => {
        env.turns[2].id = TURN_IDS[7];
      },
      "backup.turn_order",
    ],
    [
      "turn campaign id",
      (env) => {
        env.turns[2].campaignId = "tavola:campaign:11111111-1111-4111-8111-111111111111";
      },
      "backup.turn_campaign",
    ],
    [
      "duplicate request id",
      (env) => {
        env.progress.nodes[2].requestId = env.progress.nodes[0].requestId;
      },
      "node.request_duplicate",
    ],
    [
      "node recap mismatch",
      (env) => {
        env.progress.nodes[2].recap = "Different.";
      },
      "backup.node_mismatch",
    ],
    [
      "parent order",
      (env) => {
        env.progress.nodes[2].parentId = env.progress.nodes[3].turnId;
      },
      "backup.parent_order",
    ],
    [
      "opening parent",
      (env) => {
        env.progress.nodes[0].parentId = TURN_IDS[8];
      },
      "parentId.root",
    ],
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
    [
      "version key",
      (env) => {
        env.progress.nodes[2].versionKey = "f".repeat(32);
      },
      "backup.version_key",
    ],
    [
      "rng key syntax",
      (env) => {
        env.turns[0].stateAfter.rngKey = "short";
      },
      "rngKey.invalid",
    ],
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
    [
      "regenerated rng key",
      (env) => {
        env.turns[6].stateAfter.rngKey = "f".repeat(32);
      },
      "backup.rng_key",
    ],
    [
      "request hash",
      (env) => {
        env.turns[2].requestHash = "0".repeat(64);
      },
      "backup.request_hash",
    ],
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
      "backup.regenerate_target",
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
      "correction edits state mismatch",
      (env) => {
        env.turns[3].stateAfter.npcs[0].name = "Tampered.";
      },
      "backup.correction_state",
    ],
    [
      "correction unrequested counter change",
      (env) => {
        env.turns[3].stateAfter.counters.npc += 1;
      },
      "backup.correction_state",
    ],
    [
      "opening missing npc",
      (env) => {
        const snapshot = env.turns[0].stateAfter;
        snapshot.npcs = [];
        delete snapshot.quests[0].giverId;
        delete snapshot.pressures[0].actorId;
        snapshot.scene.presentIds = [];
        env.turns[0].operations = { npcs: [], quests: [], facts: [], pressures: [] };
      },
      "no_npc",
    ],
    [
      "opening missing main quest",
      (env) => {
        env.turns[0].stateAfter.quests = [];
        env.turns[0].operations = { npcs: [], quests: [], facts: [], pressures: [] };
      },
      "no_main_quest",
    ],
    [
      "opening missing active pressure",
      (env) => {
        env.turns[0].stateAfter.pressures[0].status = "dormant";
        env.turns[0].operations = { npcs: [], quests: [], facts: [], pressures: [] };
      },
      "no_active_pressure",
    ],
    [
      "opening zero beats",
      (env) => {
        env.turns[0].response.beats = [];
      },
      "beats.count",
    ],
    [
      "opening missing scene location",
      (env) => {
        env.turns[0].stateAfter.scene.location = "   ";
      },
      "scene.location.required",
    ],
    [
      "opening pressure dormant",
      (env) => {
        env.turns[0].stateAfter.pressures[0].status = "dormant";
      },
      "backup.opening_state",
    ],
    [
      "opening pressure resolved",
      (env) => {
        env.turns[0].stateAfter.pressures[0].status = "resolved";
      },
      "backup.opening_state",
    ],
    [
      "opening pressure cadence",
      (env) => {
        env.turns[0].stateAfter.pressures[0].cadence = 4;
      },
      "backup.opening_state",
    ],
    [
      "opening pressure clock",
      (env) => {
        env.turns[0].stateAfter.pressures[0].clock.filled = 1;
      },
      "backup.opening_state",
    ],
    [
      "opening pressure nudge",
      (env) => {
        env.turns[0].stateAfter.pressures[0].nudgedStoryPoint = 1;
      },
      "backup.opening_state",
    ],
    [
      "opening carried events",
      (env) => {
        env.turns[0].stateAfter.carriedEvents = [
          {
            kind: "pressure_triggered",
            pressureId: "pressure:1",
            consequence: "The river is sealed.",
            storyPoint: 1,
            ref: checkIdFor(1, env.turns[0].stateAfter.rngKey),
          },
        ];
      },
      "backup.opening_state",
    ],
    [
      "opening empty head",
      (env) => {
        env.progress.headTurnId = null;
      },
      "backup.head_turn",
    ],
    [
      "model pressure cadence",
      (env) => {
        env.turns[4].stateAfter.pressures[0].cadence = 9;
      },
      "backup.pressure_state",
    ],
    [
      "model pressure nudge",
      (env) => {
        env.turns[4].stateAfter.pressures[0].nudgedStoryPoint = 1;
      },
      "backup.pressure_state",
    ],
    [
      "roll cause log emptied",
      (env) => {
        env.turns[5].stateAfter.causeLog = [];
      },
      "backup.move_effect",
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
    [
      "correction model block",
      (env) => {
        env.turns[3].model = modelInfo();
      },
      "model.invalid",
    ],
    [
      "offering check dice",
      (env) => {
        const pending = env.turns[2].stateAfter.pendingCheck;
        const original = pending.result.dice;
        const next = [...original];
        next[0] = next[0] < 6 ? next[0] + 1 : next[0] - 1;
        const total = next.reduce((sum, value) => sum + value, 0);
        pending.result = {
          dice: next,
          total,
          band: total >= CHECK_OFFER.successAt ? "success" : total >= CHECK_OFFER.costAt ? "cost" : "miss",
        };
      },
      "backup.check_roll",
    ],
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
      "roll result",
      (env) => {
        const roll = env.turns[5].roll;
        roll.dice = [6, 6];
        roll.total = 12;
        roll.band = "success";
      },
      "backup.roll_result",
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
    [
      "regenerated act check",
      (env) => {
        env.turns[4].response.check.stake = "Changed.";
        env.turns[4].stateAfter.pendingCheck.offer.stake = "Changed.";
      },
      "backup.copied_check",
    ],
    [
      "regenerated roll result",
      (env) => {
        env.turns[6].roll.dice = [6, 6];
        env.turns[6].roll.total = 12;
        env.turns[6].roll.band = "success";
      },
      "backup.regenerated_result",
    ],
    [
      "act pending check bypass",
      (env) => {
        const forged = env.turns[4];
        forged.parentId = env.turns[3].id;
        env.progress.nodes[4].parentId = env.turns[3].id;
        forged.request.parentRequestId = env.turns[3].requestId;
        forged.request.expectedHeadRequestId = env.turns[3].requestId;
        forged.requestHash = hashTuple(forged.request);
      },
      "backup.act_pending_check",
    ],
    [
      "deferred move pending text mismatch",
      (env) => {
        env.turns[2].stateAfter.pendingMove.text = "Different.";
      },
      "backup.move_delivery",
    ],
    [
      "delivered move mismatch",
      (env) => {
        env.turns[5].move.id = "move:1:pressure:1";
      },
      "backup.move_delivery",
    ],
    [
      "regenerated move mismatch",
      (env) => {
        env.turns[6].move.outcome = "shown";
        env.turns[6].move.ack = "shown";
      },
      "backup.move_delivery",
    ],
    [
      "regenerated move effect",
      (env) => {
        env.turns[6].stateAfter.pressures[0].clock.filled += 1;
      },
      "backup.move_effect",
    ],
    [
      "pending move deliveries",
      (env) => {
        env.turns[2].stateAfter.pendingMove.deliveries = 0;
      },
      "move.pending",
    ],
    [
      "rules version",
      (env) => {
        env.turns[0].rulesVersion = 2;
      },
      "rulesVersion.invalid",
    ],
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
    [
      "seed null with turns",
      (env) => {
        env.campaign.seed = null;
      },
      "backup.seed",
    ],
    [
      "seed invalid",
      (env) => {
        env.campaign.seed = "not-a-seed";
      },
      "seed.invalid",
    ],
  ];
  for (const [name, mutate, code] of cases) {
    const env = clone(FIXTURE.envelope);
    mutate(env);
    const result = validate(env);
    assert.equal(result.ok, false, `${name} should fail validation`);
    assertExactCodes(name, code, result);
    if (result.ok === false) assert.ok(result.errors.length <= BACKUP_ERROR_LIMIT, name);
  }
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
  assert.ok(
    result.ok === false && result.errors.some((entry) => entry.code === "snapshot.too_large"),
    JSON.stringify(result.ok ? [] : result.errors),
  );

  // Misusing the closing exception: the edits claim a fact close, but the
  // stored snapshot is still larger than its parent and over budget.
  const closingEnv = clone(FIXTURE.envelope);
  closingEnv.turns[3].stateAfter = clone(snapshot);
  closingEnv.turns[3].request.edits = [{ kind: "fact", id: "fact:1", changes: { status: "closed" } }];
  closingEnv.turns[3].requestHash = hashTuple(closingEnv.turns[3].request);
  const closingResult = validate(closingEnv);
  assert.equal(closingResult.ok, false);
  assert.ok(
    closingResult.ok === false &&
      closingResult.errors.some((entry) => entry.code === "snapshot.too_large") &&
      closingResult.errors.some((entry) => entry.code === "backup.correction_state"),
    JSON.stringify(closingResult.ok ? [] : closingResult.errors),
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

test("backup remap rewrites document ids and preserves deterministic state", () => {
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

  // Import remaps Turn ids but keeps keys; the remapped envelope validates
  // without re-deriving rng keys from the new ids.
  const remappedEnvelope = buildBackupEnvelope({
    campaign: { ...remapped.campaign, lifecycle: "ready", narratorConnectionId: null },
    progress: remapped.progress,
    turns: remapped.turns,
    exportedAt: NOW,
  });
  const validated = validate(remappedEnvelope);
  assert.equal(validated.ok, true, JSON.stringify(validated));
});

test("backup validation accepts a legitimately trimmed correction and keeps it across remap", () => {
  const fixture = buildTrimmedCorrectionEnvelope();
  assert.ok(fixture.trimmedCauseEntries > 0);
  const result = validate(clone(fixture.envelope));
  assert.equal(result.ok, true, JSON.stringify(result.ok ? [] : result.errors));
  if (!result.ok) return;
  assert.equal(
    canonicalJson(result.value.turns[3].stateAfter.causeLog),
    canonicalJson(fixture.correction.stateAfter.causeLog),
  );
  let nextTurn = 0;
  const remapped = remapBackup(result.value, {
    newCampaignId: "tavola:campaign:cccccccc-cccc-4ccc-8ccc-cccccccccccc",
    newTurnId: () => `tavola:turn:dddddddd-dddd-4ddd-8ddd-${String((nextTurn += 1)).padStart(12, "0")}`,
    now: NOW,
  });
  const remappedEnvelope = buildBackupEnvelope({
    campaign: { ...remapped.campaign, lifecycle: "ready", narratorConnectionId: null },
    progress: remapped.progress,
    turns: remapped.turns,
    exportedAt: NOW,
  });
  const remappedResult = validate(remappedEnvelope);
  assert.equal(remappedResult.ok, true, JSON.stringify(remappedResult.ok ? [] : remappedResult.errors));
});

test("backup validation accepts a legitimately trimmed regenerated snapshot", () => {
  const fixture = buildTrimmedRegeneratedEnvelope();
  assert.ok(fixture.trimmedCauseEntries > 0);
  const result = validate(clone(fixture.envelope));
  assert.equal(result.ok, true, JSON.stringify(result.ok ? [] : result.errors));
  if (!result.ok) return;
  assert.equal(
    canonicalJson(result.value.turns[4].stateAfter.causeLog),
    canonicalJson(fixture.regenerated.stateAfter.causeLog),
  );
  assert.equal(canonicalJson(result.value.turns[4].move), canonicalJson(fixture.target.move));
});

test("backup validation accepts fits that empty the cause log and stub closed records", () => {
  let sawEmptiedCauseLog = false;
  let sawStubbedClosedRecords = false;
  for (const target of [158200, 158700, 159000, 159300, 159500, 159700]) {
    const fixture = buildClosedRecordTrimmedEnvelope(target);
    const result = validate(clone(fixture.envelope));
    assert.equal(result.ok, true, `target ${target}: ${JSON.stringify(result.ok ? [] : result.errors)}`);
    if (result.ok) {
      assert.equal(canonicalJson(result.value.turns[3].stateAfter), canonicalJson(fixture.act.stateAfter));
    }
    if (fixture.emptiedCauseLog) sawEmptiedCauseLog = true;
    if (fixture.stubbedClosedRecords) sawStubbedClosedRecords = true;
  }
  assert.equal(sawEmptiedCauseLog, true);
  assert.equal(sawStubbedClosedRecords, true);
});

test("backup validation rejects tampered ordinary Roll Miss and world-move effects", () => {
  const cases = [
    [
      "roll miss clock",
      (env) => {
        env.turns[5].stateAfter.pressures[0].clock.filled = 1;
      },
      "backup.move_effect",
    ],
    [
      "roll miss cause",
      (env) => {
        env.turns[5].stateAfter.causeLog = env.turns[5].stateAfter.causeLog.filter(
          (entry) => entry.cause !== "check_miss",
        );
      },
      "backup.move_effect",
    ],
    [
      "ordinary move clock",
      (env) => {
        env.turns[2].stateAfter.pressures[0].clock.filled = 1;
      },
      "backup.move_effect",
    ],
    [
      "ordinary move cause",
      (env) => {
        env.turns[2].stateAfter.causeLog = [
          {
            storyPoint: 3,
            pressureId: "pressure:1",
            ref: "move:3:pressure:1",
            cause: "move_offscreen",
            filled: 1,
            segments: 4,
          },
        ];
      },
      "backup.move_effect",
    ],
    [
      "ordinary move outcome",
      (env) => {
        env.turns[2].move.outcome = "shown";
        env.turns[2].move.ack = "shown";
        env.turns[2].stateAfter.pendingMove = null;
      },
      "backup.move_effect",
    ],
    [
      "ordinary roll move ack",
      (env) => {
        env.turns[5].move.outcome = "shown";
        env.turns[5].move.ack = "shown";
      },
      "backup.move_effect",
    ],
  ];
  for (const [name, mutate, code] of cases) {
    const env = clone(FIXTURE.envelope);
    mutate(env);
    const result = validate(env);
    assert.equal(result.ok, false, `${name} should fail validation`);
    assertExactCodes(name, code, result);
  }
});

function buildLinkedMissTriggerEnvelope() {
  const ids = {
    opening: "tavola:turn:00000000-0000-4000-8000-000000000201",
    try1: "tavola:turn:00000000-0000-4000-8000-000000000106",
    roll1: "tavola:turn:00000000-0000-4000-8000-000000000202",
    try2: "tavola:turn:00000000-0000-4000-8000-000000000101",
    roll2: "tavola:turn:00000000-0000-4000-8000-000000000203",
    try3: "tavola:turn:00000000-0000-4000-8000-000000000103",
    roll3: "tavola:turn:00000000-0000-4000-8000-000000000204",
  };
  const opening = openingTurn(ids.opening, "req-open");
  const try1Outcome = evaluateActResponse({
    raw: actRaw({
      recap: "Try one.",
      check: { ...CHECK_OFFER },
      changes: {
        npcs: [],
        quests: [],
        facts: [],
        pressures: [{ op: "update", id: "pressure:1", changes: { sign: "Chains rattle louder." } }],
      },
    }),
    probeId: "req-try-1",
    rngKey: rngKeyFor(SEED, ids.try1),
    parent: opening.stateAfter,
    storyPoint: 2,
    rulesVersion: 1,
    actionKind: "try",
    seed: SEED,
    sha256: sha256Hex,
  });
  assert.equal(try1Outcome.ok, true, JSON.stringify(try1Outcome));
  const try1 = actTurn({
    id: ids.try1,
    parentId: opening.id,
    requestId: "req-try-1",
    parentRequestId: opening.requestId,
    expectedHeadRequestId: opening.requestId,
    action: { kind: "try", text: "Try one." },
    storyPoint: 2,
    outcome: try1Outcome,
  });
  const roll1CheckId = try1.stateAfter.pendingCheck.id;
  const roll1Outcome = evaluateRollResponse({
    raw: actRaw({
      recap: "Roll one.",
      moveAck: { moveId: "move:3:pressure:1", outcome: "shown" },
    }),
    probeId: "req-roll-1",
    rngKey: rngKeyFor(SEED, ids.roll1),
    parent: try1.stateAfter,
    storyPoint: 3,
    rulesVersion: 1,
    checkId: roll1CheckId,
    seed: SEED,
    sha256: sha256Hex,
  });
  assert.equal(roll1Outcome.ok, true, JSON.stringify(roll1Outcome));
  assert.equal(roll1Outcome.roll.band, "miss");
  const roll1 = rollTurn({
    id: ids.roll1,
    parentId: try1.id,
    requestId: "req-roll-1",
    parentRequestId: try1.requestId,
    expectedHeadRequestId: try1.requestId,
    checkId: roll1CheckId,
    storyPoint: 3,
    outcome: roll1Outcome,
  });
  assert.equal(roll1.stateAfter.pressures[0].clock.filled, 2);

  const try2Outcome = evaluateActResponse({
    raw: actRaw({ recap: "Try two.", check: { ...CHECK_OFFER } }),
    probeId: "req-try-2",
    rngKey: rngKeyFor(SEED, ids.try2),
    parent: roll1.stateAfter,
    storyPoint: 4,
    rulesVersion: 1,
    actionKind: "try",
    seed: SEED,
    sha256: sha256Hex,
  });
  assert.equal(try2Outcome.ok, true, JSON.stringify(try2Outcome));
  const try2 = actTurn({
    id: ids.try2,
    parentId: roll1.id,
    requestId: "req-try-2",
    parentRequestId: roll1.requestId,
    expectedHeadRequestId: roll1.requestId,
    action: { kind: "try", text: "Try two." },
    storyPoint: 4,
    outcome: try2Outcome,
  });
  const roll2CheckId = try2.stateAfter.pendingCheck.id;
  const roll2Outcome = evaluateRollResponse({
    raw: actRaw({ recap: "Roll two." }),
    probeId: "req-roll-2",
    rngKey: rngKeyFor(SEED, ids.roll2),
    parent: try2.stateAfter,
    storyPoint: 5,
    rulesVersion: 1,
    checkId: roll2CheckId,
    seed: SEED,
    sha256: sha256Hex,
  });
  assert.equal(roll2Outcome.ok, true, JSON.stringify(roll2Outcome));
  assert.equal(roll2Outcome.roll.band, "miss");
  const roll2 = rollTurn({
    id: ids.roll2,
    parentId: try2.id,
    requestId: "req-roll-2",
    parentRequestId: try2.requestId,
    expectedHeadRequestId: try2.requestId,
    checkId: roll2CheckId,
    storyPoint: 5,
    outcome: roll2Outcome,
  });
  assert.equal(roll2.stateAfter.pressures[0].clock.filled, 3);

  const try3Outcome = evaluateActResponse({
    raw: actRaw({ recap: "Try three.", check: { ...CHECK_OFFER } }),
    probeId: "req-try-3",
    rngKey: rngKeyFor(SEED, ids.try3),
    parent: roll2.stateAfter,
    storyPoint: 6,
    rulesVersion: 1,
    actionKind: "try",
    seed: SEED,
    sha256: sha256Hex,
  });
  assert.equal(try3Outcome.ok, true, JSON.stringify(try3Outcome));
  const try3 = actTurn({
    id: ids.try3,
    parentId: roll2.id,
    requestId: "req-try-3",
    parentRequestId: roll2.requestId,
    expectedHeadRequestId: roll2.requestId,
    action: { kind: "try", text: "Try three." },
    storyPoint: 6,
    outcome: try3Outcome,
  });
  assert.deepEqual(try3.stateAfter.pendingMove && try3.stateAfter.pendingMove.id, "move:6:pressure:1");
  const roll3CheckId = try3.stateAfter.pendingCheck.id;
  const newConsequence = "The river is sealed beneath the lower gate.";
  const roll3Outcome = evaluateRollResponse({
    raw: actRaw({
      recap: "Roll three.",
      changes: {
        npcs: [],
        quests: [],
        facts: [],
        pressures: [{ op: "update", id: "pressure:1", changes: { consequence: newConsequence } }],
      },
    }),
    probeId: "req-roll-3",
    rngKey: rngKeyFor(SEED, ids.roll3),
    parent: try3.stateAfter,
    storyPoint: 7,
    rulesVersion: 1,
    checkId: roll3CheckId,
    seed: SEED,
    sha256: sha256Hex,
  });
  assert.equal(roll3Outcome.ok, true, JSON.stringify(roll3Outcome));
  assert.equal(roll3Outcome.roll.band, "miss");
  const roll3 = rollTurn({
    id: ids.roll3,
    parentId: try3.id,
    requestId: "req-roll-3",
    parentRequestId: try3.requestId,
    expectedHeadRequestId: try3.requestId,
    checkId: roll3CheckId,
    storyPoint: 7,
    outcome: roll3Outcome,
  });
  const pressure = roll3.stateAfter.pressures[0];
  assert.equal(pressure.status, "triggered");
  assert.deepEqual(pressure.clock, { segments: 4, filled: 4 });
  assert.equal(pressure.consequence, newConsequence);
  assert.deepEqual(roll3.stateAfter.carriedEvents, [
    {
      kind: "pressure_triggered",
      pressureId: "pressure:1",
      consequence: "The river is sealed.",
      storyPoint: 7,
      ref: roll3CheckId,
    },
  ]);
  const turns = [opening, try1, roll1, try2, roll2, try3, roll3];
  const progress = {
    schemaVersion: 1,
    campaignId: CAMPAIGN_ID,
    headTurnId: roll3.id,
    nodes: turns.map((turn) => progressNodeFromTurn(turn)),
    inflight: null,
    interrupted: [],
    turnLost: null,
  };
  const campaign = { ...clone(FIXTURE.campaign), savePoints: [] };
  return buildBackupEnvelope({ campaign, progress, turns, exportedAt: NOW });
}

test("a linked-Miss trigger followed by a model consequence edit validates", () => {
  const result = validate(buildLinkedMissTriggerEnvelope());
  assert.equal(result.ok, true, JSON.stringify(result.ok ? [] : result.errors));
});

function countingArray(entries) {
  let reads = 0;
  const array = new Proxy(entries, {
    get(target, property, receiver) {
      if (typeof property === "string" && /^(?:0|[1-9]\d*)$/u.test(property)) reads += 1;
      return Reflect.get(target, property, receiver);
    },
  });
  return { array, reads: () => reads };
}

test("backup validation stops at the error limit for oversized node, turn, and beat arrays", () => {
  const nodeCase = countingArray(new Array(200_000).fill(null));
  const nodeEnv = clone(FIXTURE.envelope);
  nodeEnv.progress.nodes = nodeCase.array;
  nodeEnv.turns = [];
  const nodeResult = validate(nodeEnv);
  assert.equal(nodeResult.ok, false);
  assert.ok(nodeResult.ok === false && nodeResult.errors.length <= BACKUP_ERROR_LIMIT);
  assert.ok(nodeResult.ok === false && nodeResult.errors.every((entry) => entry.code === "node.type"));
  assert.equal(nodeCase.reads(), BACKUP_ERROR_LIMIT);

  const turnCase = countingArray(new Array(200_000).fill({}));
  const turnEnv = clone(FIXTURE.envelope);
  turnEnv.turns = turnCase.array;
  const turnResult = validate(turnEnv);
  assert.equal(turnResult.ok, false);
  assert.ok(turnResult.ok === false && turnResult.errors.length <= BACKUP_ERROR_LIMIT);
  assert.equal(turnCase.reads(), 2);

  const beatCase = countingArray(new Array(200_000).fill({ kind: "narration", text: "Beat." }));
  const beatEnv = clone(FIXTURE.envelope);
  beatEnv.turns[0].response.beats = beatCase.array;
  const beatResult = validate(beatEnv);
  assert.equal(beatResult.ok, false);
  assert.ok(beatResult.ok === false && beatResult.errors.length <= BACKUP_ERROR_LIMIT);
  assert.ok(beatResult.ok === false && beatResult.errors.some((entry) => entry.code === "beats.count"));
  assert.equal(beatCase.reads(), 0);

  const worldSnapshot = clone(FIXTURE.turns[0].stateAfter);
  const worldRecords = countingArray(new Array(200_000).fill(null));
  worldSnapshot.rulesVersion = 2;
  worldSnapshot.npcs = worldRecords.array;
  const worldResult = validateWorldSnapshot(worldSnapshot, { errorLimit: 20 });
  assert.equal(worldResult.ok, false);
  assert.ok(
    worldResult.ok === false && worldResult.errors.some((entry) => entry.code === "rulesVersion.invalid"),
  );
  assert.equal(worldRecords.reads(), 0);
});

function withHugeUnknownKeys(base, count = 300_000) {
  const value = { ...base };
  for (let index = 0; index < count; index += 1) value[`extra_${index}`] = index;
  return value;
}

function countingUnknownKeyProxy(base, count = 300_000) {
  const keys = Object.keys(base);
  for (let index = 0; index < count; index += 1) keys.push(`extra_${index}`);
  let ownKeyCalls = 0;
  let descriptorReads = 0;
  let propertyReads = 0;
  const proxy = new Proxy(base, {
    ownKeys() {
      ownKeyCalls += 1;
      return keys;
    },
    getOwnPropertyDescriptor(target, property) {
      descriptorReads += 1;
      return (
        Reflect.getOwnPropertyDescriptor(target, property) ?? {
          value: 0,
          writable: true,
          enumerable: true,
          configurable: true,
        }
      );
    },
    get(target, property, receiver) {
      if (typeof property === "string") propertyReads += 1;
      return Reflect.get(target, property, receiver);
    },
  });
  return {
    proxy,
    ownKeyCalls: () => ownKeyCalls,
    descriptorReads: () => descriptorReads,
    propertyReads: () => propertyReads,
  };
}

test("campaign and save-point unknown-key validation stops with bounded key reads", () => {
  const campaignCase = countingUnknownKeyProxy(clone(FIXTURE.envelope.campaign));
  const campaignEnv = clone(FIXTURE.envelope);
  campaignEnv.campaign = campaignCase.proxy;
  let campaignResult;
  assert.doesNotThrow(() => {
    campaignResult = validate(campaignEnv);
  });
  assert.equal(campaignResult.ok, false);
  assert.ok(campaignResult.ok === false && campaignResult.errors.length <= BACKUP_ERROR_LIMIT);
  assert.equal(campaignCase.ownKeyCalls(), 1);
  assert.ok(
    campaignCase.descriptorReads() > 0 && campaignCase.descriptorReads() < 100,
    `campaign key reads ${campaignCase.descriptorReads()}`,
  );
  assert.ok(campaignCase.propertyReads() < 20, `campaign property reads ${campaignCase.propertyReads()}`);

  const saveEnv = clone(FIXTURE.envelope);
  const saveCase = countingUnknownKeyProxy({
    id: "save-huge",
    name: "Huge",
    turnId: saveEnv.progress.nodes[0].turnId,
    createdAt: saveEnv.campaign.createdAt,
  });
  saveEnv.campaign.savePoints = [saveCase.proxy];
  let saveResult;
  assert.doesNotThrow(() => {
    saveResult = validate(saveEnv);
  });
  assert.equal(saveResult.ok, false);
  assert.ok(saveResult.ok === false && saveResult.errors.length <= BACKUP_ERROR_LIMIT);
  assert.ok(saveResult.ok === false && saveResult.errors.some((entry) => entry.code === "unknown_key"));
  assert.equal(saveCase.ownKeyCalls(), 1);
  assert.ok(
    saveCase.descriptorReads() > 0 && saveCase.descriptorReads() < 100,
    `save-point key reads ${saveCase.descriptorReads()}`,
  );
});

test("carried events and cause log entries stop at the remaining field budget", () => {
  const carriedEnv = clone(FIXTURE.envelope);
  const carriedBase = carriedEnv.turns[5].stateAfter.carriedEvents[0];
  assert.ok(carriedBase);
  const carriedCase = countingUnknownKeyProxy(carriedBase);
  carriedEnv.turns[5].stateAfter.carriedEvents[0] = carriedCase.proxy;
  let carriedResult;
  assert.doesNotThrow(() => {
    carriedResult = validate(carriedEnv);
  });
  assert.equal(carriedResult.ok, false);
  assert.ok(carriedResult.ok === false && carriedResult.errors.length <= BACKUP_ERROR_LIMIT);
  assert.ok(
    carriedResult.ok === false &&
      carriedResult.errors.some((entry) => entry.code === "carriedEvents.invalid"),
  );
  assert.ok(
    carriedCase.descriptorReads() > 0 && carriedCase.descriptorReads() < 100,
    `carried key reads ${carriedCase.descriptorReads()}`,
  );

  const causeEnv = clone(FIXTURE.envelope);
  const causeBase = causeEnv.turns[5].stateAfter.causeLog[0];
  assert.ok(causeBase);
  const causeCase = countingUnknownKeyProxy(causeBase);
  causeEnv.turns[5].stateAfter.causeLog[0] = causeCase.proxy;
  let causeResult;
  assert.doesNotThrow(() => {
    causeResult = validate(causeEnv);
  });
  assert.equal(causeResult.ok, false);
  assert.ok(causeResult.ok === false && causeResult.errors.length <= BACKUP_ERROR_LIMIT);
  assert.ok(
    causeResult.ok === false && causeResult.errors.some((entry) => entry.code === "causeLog.invalid"),
  );
  assert.ok(
    causeCase.descriptorReads() > 0 && causeCase.descriptorReads() < 100,
    `cause key reads ${causeCase.descriptorReads()}`,
  );
});

test("correction edits validate against missing records with a bounded budget", () => {
  const edits = Array.from({ length: 3_000 }, (_, index) => ({
    kind: "npc",
    id: `npc:${1000 + index}`,
    changes: { summary: "X" },
  }));
  const env = clone(FIXTURE.envelope);
  env.turns[3].request.edits = edits;
  env.turns[3].requestHash = hashTuple(env.turns[3].request);
  env.progress.nodes[3].requestHash = env.turns[3].requestHash;
  const result = validate(env);
  assert.equal(result.ok, false);
  assert.ok(result.ok === false && result.errors.length <= BACKUP_ERROR_LIMIT);
  assert.ok(result.ok === false && result.errors.some((entry) => entry.code === "backup.correction_edits"));

  const reads = countingArray(edits);
  const applied = applyCorrection(FIXTURE.turns[2].stateAfter, reads.array, { errorLimit: 1 });
  assert.equal(applied.ok, false);
  if (!applied.ok) assert.equal(applied.errors.length, 1);
  assert.equal(reads.reads(), 1);
});

test("bounded save-point validation skips oversized lists and stops entry scans at the limit", () => {
  const oversizedReads = countingArray(new Array(200_000).fill(null));
  const oversizedEnv = clone(FIXTURE.envelope);
  oversizedEnv.campaign.savePoints = oversizedReads.array;
  const oversizedResult = validate(oversizedEnv);
  assert.equal(oversizedResult.ok, false);
  assert.ok(oversizedResult.ok === false && oversizedResult.errors.length <= BACKUP_ERROR_LIMIT);
  assert.ok(
    oversizedResult.ok === false &&
      oversizedResult.errors.some((entry) => entry.code === "savePoints.too_long"),
  );
  assert.equal(oversizedReads.reads(), 0);

  const entryReads = countingArray(new Array(100).fill(null));
  const entryEnv = clone(FIXTURE.envelope);
  entryEnv.campaign.savePoints = entryReads.array;
  const entryResult = validate(entryEnv);
  assert.equal(entryResult.ok, false);
  assert.ok(entryResult.ok === false && entryResult.errors.length <= BACKUP_ERROR_LIMIT);
  assert.ok(entryResult.ok === false && entryResult.errors.some((entry) => entry.code === "savePoint.type"));
  assert.ok(entryReads.reads() > 0 && entryReads.reads() < 100);
  assert.equal(entryReads.reads(), BACKUP_ERROR_LIMIT);

  const storedCampaign = clone(FIXTURE.envelope.campaign);
  const storedResult = validateCampaignDocument({
    ...storedCampaign,
    savePoints: new Array(101).fill(null),
  });
  assert.equal(storedResult.ok, false);
  if (!storedResult.ok) {
    assert.ok(storedResult.errors.some((entry) => entry.code === "savePoints.too_long"));
    assert.equal(storedResult.errors.filter((entry) => entry.code === "savePoint.type").length, 101);
  }
});

test("code point helpers count surrogate pairs and reject multi-megabyte recaps", () => {
  assert.equal(codePointLength("a😀b"), 3);
  assert.equal(codePointLength("😀😀"), 2);
  assert.equal(codePointLength("\uD83D"), 1);
  assert.equal(codePointLength("\uDE00"), 1);
  assert.equal(codePointLength("a\uD83Db"), 3);

  assert.equal(codePointsAtMost("a".repeat(300), 300), true);
  assert.equal(codePointsAtMost("a".repeat(301), 300), false);
  assert.equal(codePointsAtMost("😀".repeat(300), 300), true);
  assert.equal(codePointsAtMost("😀".repeat(301), 300), false);
  assert.equal(codePointsAtMost("😀", 1), true);
  assert.equal(codePointsAtMost("😀😀", 1), false);
  assert.equal(codePointsAtMost("a😀", 2), true);
  assert.equal(codePointsAtMost("", 0), true);
  assert.equal(codePointsAtMost("a", 0), false);

  assert.equal(truncateCodePoints("a😀b", 2), "a😀");
  assert.equal(truncateCodePoints("a😀b", 1), "a");
  assert.equal(truncateCodePoints("😀😀", 1), "😀");
  assert.equal(truncateCodePoints("abc", 5), "abc");
  assert.equal(truncateCodePoints("abc", 0), "");
  assert.equal(truncateCodePoints("\uD83Dx", 1), "\uD83D");
  assert.equal(truncateCodePoints("a\uD83D", 1), "a");

  const parityValues = ["", "a", "abc", "a😀b", "😀😀", "\uD83D"];
  const parityMaxima = [
    -3,
    -1,
    -0.5,
    -0,
    0,
    0.5,
    1,
    1.5,
    2,
    3,
    5,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    Number.NEGATIVE_INFINITY,
  ];
  for (const value of parityValues) {
    const points = Array.from(value);
    for (const max of parityMaxima) {
      assert.equal(
        codePointsAtMost(value, max),
        points.length <= max,
        `codePointsAtMost(${JSON.stringify(value)}, ${String(max)})`,
      );
      const expected = points.length <= max ? value : points.slice(0, max).join("");
      assert.equal(
        truncateCodePoints(value, max),
        expected,
        `truncateCodePoints(${JSON.stringify(value)}, ${String(max)})`,
      );
    }
  }

  const hugeRecap = "x".repeat(3_000_000);
  const pitch = "😀".repeat(1_000_000);
  const turnEnv = clone(FIXTURE.envelope);
  turnEnv.turns[2].response.recap = hugeRecap;
  const turnResult = validate(turnEnv);
  assert.equal(turnResult.ok, false);
  assert.ok(turnResult.ok === false && turnResult.errors.length <= BACKUP_ERROR_LIMIT);
  assert.ok(turnResult.ok === false && turnResult.errors.some((entry) => entry.code === "recap.invalid"));

  const progress = clone(FIXTURE.progress);
  progress.nodes[0].recap = pitch;
  const progressResult = validateProgressDocument(progress);
  assert.equal(progressResult.ok, false);
  assert.ok(progressResult.ok === false && progressResult.errors.length > 0);
  assert.ok(progressResult.errors.some((entry) => entry.code === "recap.invalid"));
});

test("backup validation bounds huge unknown-key objects and correction edits without throwing", () => {
  const expectBounded = (mutate) => {
    const env = clone(FIXTURE.envelope);
    mutate(env);
    let result;
    assert.doesNotThrow(() => {
      result = validate(env);
    });
    assert.equal(result.ok, false);
    if (!result.ok) assert.ok(result.errors.length <= BACKUP_ERROR_LIMIT);
  };
  expectBounded((env) => {
    env.turns[2].request = withHugeUnknownKeys(env.turns[2].request);
  });
  expectBounded((env) => {
    env.turns[2].model.usage = withHugeUnknownKeys(env.turns[2].model.usage);
  });
  expectBounded((env) => {
    env.turns[5].roll = withHugeUnknownKeys(env.turns[5].roll);
  });
  expectBounded((env) => {
    env.turns[3].request.edits = new Array(300_000).fill({
      kind: "scene",
      changes: { location: "Quay" },
    });
  });
  expectBounded((env) => {
    env.campaign.savePoints = new Array(300_000).fill(null);
  });
  expectBounded((env) => {
    env.campaign.savePoints = [
      withHugeUnknownKeys({
        id: "save-huge",
        name: "Huge",
        turnId: env.progress.nodes[0].turnId,
        createdAt: env.campaign.createdAt,
      }),
    ];
  });
  const zeroLimit = validateWorldSnapshot(
    createEmptyWorldSnapshot({ rngKey: "a".repeat(32), storyPoint: 1 }),
    { errorLimit: 0 },
  );
  assert.equal(zeroLimit.ok, false);
});

test("stored callers without an error limit still return every issue past the backup bound", () => {
  const turn = clone(FIXTURE.turns[2]);
  for (let index = 0; index < 25; index += 1) turn[`stored_extra_${index}`] = index;
  const result = validateTurnDocument(turn);
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.equal(result.errors.length, 25);
    assert.ok(result.errors.every((entry) => entry.code === "unknown_key"));
  }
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
