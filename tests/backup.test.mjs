import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  BACKUP_FORMAT,
  BACKUP_FORMAT_VERSION,
  buildBackupEnvelope,
  validateBackupEnvelope,
} from "../src/core/backup.ts";
import { canonicalJson } from "../src/core/canonical.ts";
import { CHECK_TIER_TABLE, checkIdFor, rollCheck } from "../src/core/check.ts";
import { openingOutcome, actOutcome, rollOutcome } from "./core-helpers.mjs";
import { progressNodeFromTurn } from "../src/core/progress.ts";
import { validateTurnDocument } from "../src/core/turn.ts";
import { createEmptyWorldSnapshot } from "../src/core/world.ts";

const NOW = "2026-12-15T00:00:00.000Z";
const SEED = "0123456789abcdef0123456789abcdef";
const CAMPAIGN_ID = "tavola:campaign:00000000-0000-4000-8000-000000000001";
const TURN_IDS = [
  "tavola:turn:00000000-0000-4000-8000-000000000001",
  "tavola:turn:00000000-0000-4000-8000-000000000002",
  "tavola:turn:00000000-0000-4000-8000-000000000003",
  "tavola:turn:00000000-0000-4000-8000-000000000004",
];
const RNG_OPEN = "aaaaaaaaaaaa1111bbbbbbbbbbbb2222";
const RNG_ACT = "cccccccccccc3333dddddddddddd4444";
const RNG_ROLL = "eeeeeeeeeeee5555ffffffffffff6666";
const sha256 = (value) => createHash("sha256").update(value, "utf8").digest("hex");
const hashTuple = (tuple) => sha256(canonicalJson(tuple));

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

function records(overrides = {}) {
  return {
    recap: "Rain falls.",
    usedComplication: false,
    scene: { location: "River dock", present: [] },
    npcs: [],
    quests: [],
    facts: [],
    pressures: [],
    suggestions: [],
    ...overrides,
  };
}

function campaignDoc() {
  return {
    schemaVersion: 4,
    id: CAMPAIGN_ID,
    title: "Flooded City",
    premise: "A river city floods.",
    tone: "hopeful mystery",
    writingDirections: "",
    playerName: "Mira",
    playerDescription: "A ferry pilot.",
    contentBoundaries: "",
    recordsConnectionId: null,
    openingPlan: "",
    narratorConnectionId: null,
    seed: SEED,
    rulesVersion: 2,
    lifecycle: "ready",
    savePoints: [],
    createdAt: NOW,
    updatedAt: NOW,
  };
}

function buildFixture() {
  const openingResult = openingOutcome({
    raw: records({
      scene: { location: "River dock", present: ["new:npc:0"] },
      npcs: [{ op: "create", ref: "new:npc:0", name: "Ferryman", knownToPlayer: true }],
      pressures: [
        {
          op: "create",
          ref: "new:pressure:0",
          name: "Lock Guild",
          goal: "Seal the river",
          nextMove: "Close the gates",
          sign: "Chains rattle",
          consequence: "The river is sealed.",
        },
      ],
    }),
    probeId: "req-open",
    rngKey: RNG_OPEN,
    parent: createEmptyWorldSnapshot({ rngKey: RNG_OPEN, storyPoint: 1, rulesVersion: 2 }),
    storyPoint: 1,
    rulesVersion: 2,
  });
  assert.equal(openingResult.ok, true, JSON.stringify(openingResult));
  const openingRequest = {
    kind: "opening",
    parentRequestId: null,
    expectedHeadRequestId: null,
    regenerateTargetRequestId: null,
    action: null,
  };
  const model = modelInfo();
  const openingTurn = validateTurnDocument({
    schemaVersion: 2,
    id: TURN_IDS[0],
    campaignId: CAMPAIGN_ID,
    parentId: null,
    kind: "opening",
    requestId: "req-open",
    requestHash: hashTuple(openingRequest),
    request: openingRequest,
    storyPoint: 1,
    rulesVersion: 2,
    response: {
      prose: "Rain falls on the river city.",
      recap: openingResult.response.recap,
      suggestions: openingResult.response.suggestions,
    },
    roll: null,
    backOff: null,
    move: null,
    operations: openingResult.operations,
    notices: openingResult.notices,
    model,
    records: { status: "applied", model, failureCode: null },
    checkDecision: null,
    timing: { requestedAt: NOW, startedAt: NOW, proseReadyAt: NOW },
    stateAfter: openingResult.snapshot,
    createdAt: NOW,
  });
  assert.equal(openingTurn.ok, true, JSON.stringify(openingTurn));

  const offer = {
    ...CHECK_TIER_TABLE.risky,
    stake: "Force the gate",
    onCost: "Lose the map",
    onMiss: "The guard sees you",
    pressureId: "pressure:1",
  };
  const actResult = actOutcome({
    raw: records({ recap: "You reach for the gate." }),
    probeId: "req-act",
    rngKey: RNG_ACT,
    parent: openingTurn.value.stateAfter,
    storyPoint: 2,
    rulesVersion: 2,
    seed: SEED,
    sha256,
    decidedCheck: offer,
  });
  assert.equal(actResult.ok, true, JSON.stringify(actResult));
  const actRequest = {
    kind: "act",
    parentRequestId: "req-open",
    expectedHeadRequestId: "req-open",
    regenerateTargetRequestId: null,
    action: { kind: "do", text: "Force the gate." },
  };
  const actTurn = validateTurnDocument({
    schemaVersion: 2,
    id: TURN_IDS[1],
    campaignId: CAMPAIGN_ID,
    parentId: TURN_IDS[0],
    kind: "act",
    requestId: "req-act",
    requestHash: hashTuple(actRequest),
    request: actRequest,
    storyPoint: 2,
    rulesVersion: 2,
    response: {
      prose: "You reach for the gate.",
      recap: actResult.response.recap,
      suggestions: [],
      check: actResult.response.check,
    },
    roll: null,
    backOff: null,
    move: null,
    operations: actResult.operations,
    notices: actResult.notices,
    model,
    records: { status: "applied", model, failureCode: null },
    checkDecision: { status: "check", model, failureCode: null },
    timing: { requestedAt: NOW, startedAt: NOW, proseReadyAt: NOW },
    stateAfter: actResult.snapshot,
    createdAt: NOW,
  });
  assert.equal(actTurn.ok, true, JSON.stringify(actTurn));

  const pending = actTurn.value.stateAfter.pendingCheck;
  const rollResult = rollOutcome({
    raw: records({ recap: "The roll resolves." }),
    probeId: "req-roll",
    rngKey: RNG_ROLL,
    parent: actTurn.value.stateAfter,
    storyPoint: 3,
    rulesVersion: 2,
    checkId: pending.id,
    seed: SEED,
    sha256,
  });
  assert.equal(rollResult.ok, true, JSON.stringify(rollResult));
  const rollRequest = {
    kind: "roll",
    parentRequestId: "req-act",
    expectedHeadRequestId: "req-act",
    regenerateTargetRequestId: null,
    checkId: pending.id,
  };
  const rollTurn = validateTurnDocument({
    schemaVersion: 2,
    id: TURN_IDS[2],
    campaignId: CAMPAIGN_ID,
    parentId: TURN_IDS[1],
    kind: "roll",
    requestId: "req-roll",
    requestHash: hashTuple(rollRequest),
    request: rollRequest,
    storyPoint: 3,
    rulesVersion: 2,
    response: {
      prose: "The roll resolves.",
      recap: rollResult.response.recap,
      suggestions: rollResult.response.suggestions,
      check: rollResult.response.check,
    },
    roll: rollResult.roll,
    backOff: null,
    move: rollResult.move,
    operations: rollResult.operations,
    notices: rollResult.notices,
    model,
    records: { status: "applied", model, failureCode: null },
    checkDecision: null,
    timing: { requestedAt: NOW, startedAt: NOW, proseReadyAt: NOW },
    stateAfter: rollResult.snapshot,
    createdAt: NOW,
  });
  assert.equal(rollTurn.ok, true, JSON.stringify(rollTurn));
  return { openingTurn: openingTurn.value, actTurn: actTurn.value, rollTurn: rollTurn.value };
}

function progressFor(turns) {
  return {
    schemaVersion: 2,
    campaignId: CAMPAIGN_ID,
    headTurnId: turns.at(-1).id,
    nodes: turns.map((turn) => progressNodeFromTurn(turn)),
    inflight: null,
    interrupted: [],
    turnLost: null,
  };
}

function backupFor(turns) {
  return buildBackupEnvelope({
    campaign: campaignDoc(),
    progress: progressFor(turns),
    turns,
    exportedAt: NOW,
  });
}

test("backup format 3 round-trips a valid story tree through validation and remap clears connections", () => {
  const { openingTurn, actTurn, rollTurn } = buildFixture();
  const envelope = backupFor([openingTurn, actTurn, rollTurn]);
  assert.equal(envelope.format, BACKUP_FORMAT);
  assert.equal(envelope.formatVersion, BACKUP_FORMAT_VERSION);
  const validated = validateBackupEnvelope(envelope, { sha256 });
  assert.equal(validated.ok, true, JSON.stringify(validated));
  assert.equal(validated.value.turns.length, 3);
  const badConnection = structuredClone(envelope);
  badConnection.campaign.recordsConnectionId = "conn-records";
  assert.equal(validateBackupEnvelope(badConnection, { sha256 }).ok, false);
});

test("backup validation refuses older and newer formats without reading turns", () => {
  const { openingTurn } = buildFixture();
  const envelope = backupFor([openingTurn]);
  for (const formatVersion of [1, 2, 4]) {
    const result = validateBackupEnvelope({ ...envelope, formatVersion }, { sha256 });
    assert.equal(result.ok, false);
    assert.ok(result.errors.some((entry) => entry.path === "formatVersion"));
  }
});

test("Turn invariants reject wrong checkDecision, records, model, and response combinations in Turns and backups", () => {
  const { openingTurn, actTurn, rollTurn } = buildFixture();
  const cases = [
    {
      name: "fresh act checkDecision check without offer",
      base: actTurn,
      path: "checkDecision.status",
      code: "checkDecision.check_missing",
      mutate: (turn) => {
        delete turn.response.check;
        turn.stateAfter.pendingCheck = null;
      },
    },
    {
      name: "fresh act checkDecision copied",
      base: actTurn,
      path: "checkDecision.status",
      code: "checkDecision.copied",
      mutate: (turn) => {
        turn.checkDecision = { status: "copied", model: null, failureCode: null };
      },
    },
    {
      name: "opening carries checkDecision",
      base: openingTurn,
      path: "checkDecision",
      code: "checkDecision.unexpected",
      mutate: (turn) => {
        turn.checkDecision = { status: "none", model: modelInfo(), failureCode: null };
      },
    },
    {
      name: "non-act carries checkDecision",
      base: rollTurn,
      path: "checkDecision",
      code: "checkDecision.unexpected",
      mutate: (turn) => {
        turn.checkDecision = { status: "none", model: modelInfo(), failureCode: null };
      },
    },
    {
      name: "non-correction missing records",
      base: actTurn,
      path: "records",
      code: "records.required",
      mutate: (turn) => {
        turn.records = null;
      },
    },
    {
      name: "correction carries records",
      base: openingTurn,
      path: "records",
      code: "records.unexpected",
      mutate: (turn) => {
        turn.kind = "correction";
        turn.parentId = TURN_IDS[1];
        turn.request = {
          kind: "correction",
          parentRequestId: "req-open",
          expectedHeadRequestId: "req-open",
          regenerateTargetRequestId: null,
          edits: [{ kind: "npc", id: "npc:1", changes: { summary: "x" } }],
        };
      },
    },
    {
      name: "applied records with null model",
      base: actTurn,
      path: "records.model",
      code: "records.model",
      mutate: (turn) => {
        turn.records = { status: "applied", model: null, failureCode: null };
      },
    },
    {
      name: "failed records without failureCode",
      base: actTurn,
      path: "records.failureCode",
      code: "failureCode.required",
      mutate: (turn) => {
        turn.records = { status: "failed", model: null, failureCode: null };
      },
    },
    {
      name: "non-correction empty prose",
      base: actTurn,
      path: "response.prose",
      code: "prose.required",
      mutate: (turn) => {
        delete turn.response.check;
        turn.stateAfter.pendingCheck = null;
        turn.checkDecision = { status: "none", model: modelInfo(), failureCode: null };
        turn.response.prose = "";
      },
    },
    {
      name: "non-correction oversized prose",
      base: actTurn,
      path: "response.prose",
      code: "prose.too_long",
      mutate: (turn) => {
        turn.response.prose = "x".repeat(12001);
      },
    },
    {
      name: "offering act with suggestions",
      base: actTurn,
      path: "response.suggestions",
      code: "suggestions.check_offer",
      mutate: (turn) => {
        turn.response.suggestions = [{ kind: "say", text: "Wait." }];
      },
    },
    {
      name: "too many suggestions",
      base: rollTurn,
      path: "response.suggestions",
      code: "suggestions.count",
      mutate: (turn) => {
        turn.response.suggestions = Array.from({ length: 4 }, () => ({ kind: "do", text: "Wait." }));
      },
    },
    {
      name: "roll without response check",
      base: rollTurn,
      path: "response.check",
      code: "check.required",
      mutate: (turn) => {
        delete turn.response.check;
      },
    },
    {
      name: "back off carries a check",
      base: rollTurn,
      path: "response.check",
      code: "check.unexpected",
      mutate: (turn) => {
        turn.kind = "back_off";
        turn.roll = null;
        turn.backOff = { checkId: turn.request.checkId };
        turn.request = { ...turn.request, kind: "back_off" };
      },
    },
    {
      name: "correction has non-null model",
      base: rollTurn,
      path: "model",
      code: "model.invalid",
      mutate: (turn) => {
        turn.kind = "correction";
        turn.parentId = TURN_IDS[1];
        turn.roll = null;
        turn.response = { prose: "", recap: "R", suggestions: [] };
        turn.model = modelInfo();
        turn.records = null;
        turn.checkDecision = null;
        turn.timing = { requestedAt: NOW, startedAt: null, proseReadyAt: null };
        turn.request = {
          kind: "correction",
          parentRequestId: "req-act",
          expectedHeadRequestId: "req-act",
          regenerateTargetRequestId: null,
          edits: [{ kind: "npc", id: "npc:1", changes: { summary: "x" } }],
        };
      },
    },
    {
      name: "timing is not ISO",
      base: actTurn,
      path: "timing.requestedAt",
      code: "timing.requestedAt",
      mutate: (turn) => {
        turn.timing = { requestedAt: "not-a-date", startedAt: NOW, proseReadyAt: NOW };
      },
    },
  ];
  for (const entry of cases) {
    const mutated = structuredClone(entry.base);
    entry.mutate(mutated);
    const turnResult = validateTurnDocument(mutated);
    assert.equal(turnResult.ok, false, entry.name);
    assert.ok(
      turnResult.errors.some((issue) => issue.path === entry.path && issue.code === entry.code),
      `${entry.name}: turn ${JSON.stringify(turnResult.errors)}`,
    );
    const turns = [
      entry.base.id === TURN_IDS[0] ? mutated : openingTurn,
      entry.base.id === TURN_IDS[1] ? mutated : actTurn,
      entry.base.id === TURN_IDS[2] ? mutated : rollTurn,
    ];
    const index = turns.findIndex((turn) => turn.id === entry.base.id);
    const envelope = backupFor(turns);
    const backupResult = validateBackupEnvelope(envelope, { sha256 });
    assert.equal(backupResult.ok, false, `${entry.name}: backup`);
    assert.ok(
      backupResult.errors.some((issue) => issue.path === `turns[${index}]` && issue.code === entry.code),
      `${entry.name}: backup ${JSON.stringify(backupResult.errors)}`,
    );
  }
});
