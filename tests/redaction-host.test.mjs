import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { activate } from "../src/server/index.ts";
import { checkIdFor } from "../src/core/check.ts";
import { canonicalJson } from "../src/core/canonical.ts";
import { progressNodeFromTurn } from "../src/core/progress.ts";
import { evaluateOpeningResponse } from "../src/core/opening.ts";
import { validateTurnDocument } from "../src/core/turn.ts";
import { createEmptyWorldSnapshot, validateWorldSnapshot } from "../src/core/world.ts";
import { progressDocumentIdForCampaign } from "../src/core/ids.ts";
import {
  createFakeActivation,
  createFakeDocuments,
  createFakeLanguageModels,
  createFakeLogger,
  waitForJob,
} from "./fake-host.mjs";

const NOW = "2026-12-15T00:00:00.000Z";
const SEED = "0123456789abcdef0123456789abcdef";
const CAMPAIGN_ID = "tavola:campaign:00000000-0000-4000-8000-000000000001";
const OPENING_TURN_ID = "tavola:turn:00000000-0000-4000-8000-000000000011";
const CORRECTION_TURN_ID = "tavola:turn:00000000-0000-4000-8000-000000000012";
const ACT_TURN_ID = "tavola:turn:00000000-0000-4000-8000-000000000013";
const OPENING_RNG = "aaaaaaaaaaaa1111bbbbbbbbbbbb2222";
const ACT_RNG = "cccccccccccc3333dddddddddddd4444";

const FIXTURE_PRESSURE_NAME = "FIXTURE_PRESSURE_NAME";
const FIXTURE_PRESSURE_NAME_TWO = "FIXTURE_PRESSURE_NAME_TWO";
const FIXTURE_GOAL = "FIXTURE_PRESSURE_GOAL";
const FIXTURE_GOAL_TWO = "FIXTURE_PRESSURE_GOAL_TWO";
const FIXTURE_CONSEQUENCE = "FIXTURE_PRESSURE_CONSEQUENCE";
const FIXTURE_CONSEQUENCE_TWO = "FIXTURE_PRESSURE_CONSEQUENCE_TWO";
const FIXTURE_MOVE_TEXT = "FIXTURE_MOVE_TEXT";
const FIXTURE_PENDING_MOVE_TEXT = "FIXTURE_PENDING_MOVE_TEXT";
const FIXTURE_NPC_WANT = "FIXTURE_NPC_WANT";
const FIXTURE_NPC_NEXT_ACTION = "FIXTURE_NPC_NEXT_ACTION";

const FORBIDDEN_FIELD_NAMES = [
  "pressures",
  "pendingMove",
  "causeLog",
  "pressureId",
  "nextMove",
  "goal",
  "consequence",
  "want",
  "nextAction",
];

const FORBIDDEN_KEYS = ["move", "carriedEvents"];

const FORBIDDEN_CHECK_KEYS = [
  "count",
  "sides",
  "successAt",
  "costAt",
  "formula",
  "denominator",
  "rulesVersion",
  "result",
];

const FIXTURE_PRESSURE_SIGN = "FIXTURE_PRESSURE_SIGN";
const FIXTURE_PRESSURE_SIGN_TWO = "FIXTURE_PRESSURE_SIGN_TWO";

const FIXTURE_HIDDEN_TEXTS = [
  FIXTURE_PRESSURE_NAME,
  FIXTURE_PRESSURE_NAME_TWO,
  FIXTURE_GOAL,
  FIXTURE_GOAL_TWO,
  FIXTURE_CONSEQUENCE,
  FIXTURE_CONSEQUENCE_TWO,
  FIXTURE_MOVE_TEXT,
  FIXTURE_PENDING_MOVE_TEXT,
  FIXTURE_PRESSURE_SIGN,
  FIXTURE_PRESSURE_SIGN_TWO,
  FIXTURE_NPC_WANT,
  FIXTURE_NPC_NEXT_ACTION,
];

function sha256Hex(value) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function hashTuple(tuple) {
  return sha256Hex(canonicalJson(tuple));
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
    beats: [{ kind: "narration", text: "Rain falls on the quay." }],
    recap: "Rain falls on the quay.",
    choices: [{ kind: "say", text: "Wait." }],
    changes: {
      npcs: [
        {
          op: "create",
          ref: "new:npc:0",
          name: "Ferryman",
          role: "Guide",
          want: FIXTURE_NPC_WANT,
          nextAction: FIXTURE_NPC_NEXT_ACTION,
        },
      ],
      quests: [
        {
          op: "create",
          ref: "new:quest:0",
          title: "Find a boat",
          kind: "main",
          objective: "Get across the river.",
          giver: "new:npc:0",
          pressureId: "new:pressure:0",
        },
      ],
      facts: [{ op: "add", text: "The ferryman fears the lock." }],
      pressures: [
        {
          op: "create",
          ref: "new:pressure:0",
          name: FIXTURE_PRESSURE_NAME,
          goal: FIXTURE_GOAL,
          nextMove: FIXTURE_MOVE_TEXT,
          sign: FIXTURE_PRESSURE_SIGN,
          consequence: FIXTURE_CONSEQUENCE,
          actor: "new:npc:0",
        },
        {
          op: "create",
          ref: "new:pressure:1",
          name: FIXTURE_PRESSURE_NAME_TWO,
          goal: FIXTURE_GOAL_TWO,
          nextMove: FIXTURE_PENDING_MOVE_TEXT,
          sign: FIXTURE_PRESSURE_SIGN_TWO,
          consequence: FIXTURE_CONSEQUENCE_TWO,
        },
      ],
      scene: { location: "River dock", present: ["new:npc:0"] },
    },
  };
}

function buildFixture() {
  const openingOutcome = evaluateOpeningResponse({
    raw: openingRaw(),
    probeId: "req-open",
    rngKey: OPENING_RNG,
    parent: createEmptyWorldSnapshot({ rngKey: OPENING_RNG, storyPoint: 1, rulesVersion: 1 }),
    storyPoint: 1,
    rulesVersion: 1,
  });
  assert.equal(openingOutcome.ok, true, JSON.stringify(openingOutcome));
  const openingSnapshot = openingOutcome.snapshot;
  const openingRequest = {
    kind: "opening",
    parentRequestId: null,
    expectedHeadRequestId: null,
    regenerateTargetRequestId: null,
    action: null,
  };
  const openingTurn = {
    schemaVersion: 1,
    id: OPENING_TURN_ID,
    campaignId: CAMPAIGN_ID,
    parentId: null,
    kind: "opening",
    requestId: "req-open",
    requestHash: hashTuple(openingRequest),
    request: openingRequest,
    storyPoint: 1,
    rulesVersion: 1,
    response: {
      beats: openingOutcome.response.beats,
      recap: openingOutcome.response.recap,
      choices: openingOutcome.response.choices,
    },
    roll: null,
    backOff: null,
    move: null,
    operations: openingOutcome.operations,
    notices: openingOutcome.notices,
    model: modelInfo(),
    stateAfter: openingSnapshot,
    createdAt: NOW,
  };
  const openingValidated = validateTurnDocument(openingTurn);
  assert.equal(openingValidated.ok, true, JSON.stringify(openingValidated));
  const opening = openingValidated.value;

  const checkOffer = {
    count: 3,
    sides: 6,
    successAt: 11,
    costAt: 7,
    stake: "FIXTURE_STAKE",
    onCost: "FIXTURE_COST",
    onMiss: "FIXTURE_MISS",
    pressureId: "pressure:2",
  };
  const pendingCheckId = checkIdFor(2, ACT_RNG);
  const pendingMoveId = "move:2:pressure:2";
  const actSnapshot = structuredClone(openingSnapshot);
  actSnapshot.storyPoint = 2;
  actSnapshot.rngKey = ACT_RNG;
  actSnapshot.pressures = actSnapshot.pressures.map((pressure) =>
    pressure.id === "pressure:1"
      ? {
          ...pressure,
          goal: FIXTURE_GOAL,
          sign: FIXTURE_PRESSURE_SIGN,
          nextMove: FIXTURE_MOVE_TEXT,
          consequence: FIXTURE_CONSEQUENCE,
          status: "triggered",
          clock: { segments: 4, filled: 4 },
          cadence: 3,
          lastMoveStoryPoint: 1,
          nudgedStoryPoint: null,
        }
      : {
          ...pressure,
          goal: FIXTURE_GOAL_TWO,
          sign: FIXTURE_PRESSURE_SIGN_TWO,
          nextMove: FIXTURE_PENDING_MOVE_TEXT,
          consequence: FIXTURE_CONSEQUENCE_TWO,
          status: "active",
          clock: { segments: 4, filled: 1 },
          cadence: 4,
          lastMoveStoryPoint: 1,
          nudgedStoryPoint: null,
        },
  );
  actSnapshot.npcs[0].want = FIXTURE_NPC_WANT;
  actSnapshot.npcs[0].nextAction = FIXTURE_NPC_NEXT_ACTION;
  actSnapshot.quests[0].pressureId = "pressure:1";
  actSnapshot.facts[0].aboutId = "pressure:1";
  actSnapshot.pendingCheck = {
    id: pendingCheckId,
    rulesVersion: 1,
    storyPoint: 2,
    offer: checkOffer,
    result: { dice: [1, 1, 1], total: 3, band: "miss" },
  };
  actSnapshot.pendingMove = {
    id: pendingMoveId,
    pressureId: "pressure:2",
    text: FIXTURE_PENDING_MOVE_TEXT,
    selectedStoryPoint: 2,
    deliveries: 1,
  };
  actSnapshot.carriedEvents = [
    {
      kind: "pressure_triggered",
      pressureId: "pressure:1",
      consequence: FIXTURE_CONSEQUENCE,
      storyPoint: 2,
      ref: pendingCheckId,
    },
  ];
  actSnapshot.causeLog = Array.from({ length: 12 }, (_, index) => ({
    storyPoint: 2,
    pressureId: "pressure:1",
    ref: pendingCheckId,
    cause: "check_miss",
    filled: Math.min(4, index + 1),
    segments: 4,
  }));
  const snapshotValidation = validateWorldSnapshot(actSnapshot);
  assert.equal(snapshotValidation.ok, true, JSON.stringify(snapshotValidation));

  const actRequest = {
    kind: "act",
    parentRequestId: "req-open",
    expectedHeadRequestId: "req-open",
    regenerateTargetRequestId: null,
    action: { kind: "try", text: "Try the river gate." },
  };
  const actTurn = {
    schemaVersion: 1,
    id: ACT_TURN_ID,
    campaignId: CAMPAIGN_ID,
    parentId: OPENING_TURN_ID,
    kind: "act",
    requestId: "req-act",
    requestHash: hashTuple(actRequest),
    request: actRequest,
    storyPoint: 2,
    rulesVersion: 1,
    response: {
      beats: [{ kind: "narration", text: "Rain falls on the quay." }],
      recap: "Rain falls.",
      choices: [{ kind: "say", text: "Wait." }],
      check: checkOffer,
    },
    roll: null,
    backOff: null,
    move: {
      id: pendingMoveId,
      pressureId: "pressure:2",
      text: FIXTURE_PENDING_MOVE_TEXT,
      delivery: 1,
      outcome: "missing",
    },
    operations: { npcs: [], quests: [], facts: [], pressures: [] },
    notices: [
      {
        code: "operation_rejected",
        path: "changes.pressures[0]",
        message: "Pressure creation is allowed only in the opening response.",
      },
      {
        code: "operation_rejected",
        path: "changes.pressures[0].changes.status",
        message: "This pressure status change is not valid.",
      },
      {
        code: "opening_single_pressure",
        path: "changes.pressures",
        message: "Pressure guidance.",
      },
      {
        code: "optional_ref_dropped",
        path: "check.pressureId",
        message: "An unknown optional reference was removed.",
      },
      {
        code: "move_ack_dropped",
        path: "moveAck",
        message: "An invalid world movement acknowledgement was removed.",
      },
      {
        code: "beat_rejected",
        path: "beats[0]",
        message: "A beat over the limit was removed.",
      },
    ],
    model: modelInfo(),
    stateAfter: actSnapshot,
    createdAt: NOW,
  };
  const actValidated = validateTurnDocument(actTurn);
  assert.equal(actValidated.ok, true, JSON.stringify(actValidated));
  const act = actValidated.value;

  const correctionRequest = {
    kind: "correction",
    parentRequestId: "req-open",
    expectedHeadRequestId: "req-open",
    regenerateTargetRequestId: null,
    edits: [
      {
        kind: "npc",
        id: "npc:1",
        changes: {
          summary: "Corrected ferryman summary.",
          want: FIXTURE_NPC_WANT,
          nextAction: FIXTURE_NPC_NEXT_ACTION,
        },
      },
      { kind: "quest", id: "quest:1", changes: { pressureId: "pressure:2" } },
      { kind: "pressure", id: "pressure:1", changes: { goal: "CORRECTION_GOAL" } },
    ],
  };
  const correctionTurn = {
    schemaVersion: 1,
    id: CORRECTION_TURN_ID,
    campaignId: CAMPAIGN_ID,
    parentId: OPENING_TURN_ID,
    kind: "correction",
    requestId: "req-corr",
    requestHash: hashTuple(correctionRequest),
    request: correctionRequest,
    storyPoint: 1,
    rulesVersion: 1,
    response: { beats: [], recap: "Rain falls on the quay.", choices: [] },
    roll: null,
    backOff: null,
    move: null,
    operations: { npcs: [], quests: [], facts: [], pressures: [] },
    notices: [{ code: "correction_applied", path: "", message: "Player correction applied." }],
    model: null,
    stateAfter: structuredClone(openingSnapshot),
    createdAt: NOW,
  };
  const correctionValidated = validateTurnDocument(correctionTurn);
  assert.equal(correctionValidated.ok, true, JSON.stringify(correctionValidated));
  const correction = correctionValidated.value;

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
    savePoints: [],
    createdAt: NOW,
    updatedAt: NOW,
  };
  const progress = {
    schemaVersion: 1,
    campaignId: CAMPAIGN_ID,
    headTurnId: ACT_TURN_ID,
    nodes: [progressNodeFromTurn(opening), progressNodeFromTurn(correction), progressNodeFromTurn(act)],
    inflight: null,
    interrupted: [],
    turnLost: null,
  };
  return {
    campaign,
    progress,
    turns: [opening, act, correction],
    checkOffer,
    pendingCheckId,
    pendingMoveId,
    actSnapshot,
  };
}

async function setupFixture() {
  const fixture = buildFixture();
  const documents = createFakeDocuments();
  const models = createFakeLanguageModels({ "conn-1": {} });
  const logger = createFakeLogger();
  const activation = createFakeActivation({
    documents: documents.store,
    languageModels: models.host,
    logger: logger.logger,
  });
  const cleanup = await activate(activation.context);
  const invoke = activation.fakeApp.invoke;

  async function seed(kind, id, data, name = id) {
    await documents.store.create({
      id,
      packageId: "tavola",
      kind,
      name,
      description: "",
      data,
      createdAt: NOW,
      updatedAt: NOW,
    });
  }
  await seed("campaign", CAMPAIGN_ID, fixture.campaign, "Flooded City");
  await seed("progress", progressDocumentIdForCampaign(CAMPAIGN_ID), fixture.progress, "Progress");
  for (const turn of fixture.turns) {
    await seed("turn", turn.id, turn, turn.id);
  }
  documents.resetCalls();
  return { fixture, documents, models, activation, invoke, cleanup };
}

function collectKeys(value, path = "", found = []) {
  if (Array.isArray(value)) {
    value.forEach((entry, index) => collectKeys(entry, `${path}[${index}]`, found));
    return found;
  }
  if (value && typeof value === "object") {
    for (const key of Object.keys(value)) {
      const next = path ? `${path}.${key}` : key;
      found.push({ key, path: next, value: value[key] });
      collectKeys(value[key], next, found);
    }
  }
  return found;
}

function assertNormalBodyRedacted(body, label) {
  const entries = collectKeys(body);
  const keys = entries.map((entry) => entry.key);
  for (const forbidden of [...FORBIDDEN_FIELD_NAMES, ...FORBIDDEN_KEYS]) {
    assert.equal(keys.includes(forbidden), false, `${label}: field name ${forbidden}`);
  }
  for (const entry of entries) {
    if ((entry.key === "pendingCheck" || entry.key === "check") && entry.value !== null) {
      assert.equal(typeof entry.value, "object", `${label}: ${entry.path} is an object`);
      const checkKeys = Object.keys(entry.value);
      for (const forbidden of FORBIDDEN_CHECK_KEYS) {
        assert.equal(checkKeys.includes(forbidden), false, `${label}: ${entry.path}.${forbidden}`);
      }
    }
  }
  const text = JSON.stringify(body);
  for (const forbidden of FORBIDDEN_FIELD_NAMES) {
    assert.equal(text.includes(forbidden), false, `${label}: text contains ${forbidden}`);
  }
  assert.equal(/pressure:\d+/u.test(text), false, `${label}: contains a pressure id`);
  for (const hidden of FIXTURE_HIDDEN_TEXTS) {
    assert.equal(text.includes(hidden), false, `${label}: contains ${hidden}`);
  }
}

test("every normal route redacts pressures, moves, cause log, check mechanics, and pressure corrections", async (t) => {
  const host = await setupFixture();
  t.after(() => host.cleanup());
  const { fixture, invoke } = host;

  const list = await invoke("GET", "/campaigns");
  const detail = await invoke("GET", `/campaigns/${CAMPAIGN_ID}`);
  const head = await invoke("POST", `/campaigns/${CAMPAIGN_ID}/head`, {
    expectedHeadRequestId: "req-act",
    mode: "version",
    turnId: ACT_TURN_ID,
  });
  const actTurn = await invoke("GET", `/campaigns/${CAMPAIGN_ID}/turns/${ACT_TURN_ID}`);
  const correctionTurn = await invoke("GET", `/campaigns/${CAMPAIGN_ID}/turns/${CORRECTION_TURN_ID}`);
  const history = await invoke("GET", `/campaigns/${CAMPAIGN_ID}/history`);
  const rollStart = await invoke("POST", `/campaigns/${CAMPAIGN_ID}/roll`, {
    requestId: "req-roll-redact",
    expectedHeadRequestId: "req-act",
    checkId: fixture.pendingCheckId,
  });
  assert.equal(rollStart.status, 202, JSON.stringify(rollStart.body));
  const job = await waitForJob(invoke, rollStart.body.jobId, 1500, "/jobs");

  const responses = [
    ["campaign list", list],
    ["campaign detail", detail],
    ["head move", head],
    ["act turn", actTurn],
    ["correction turn", correctionTurn],
    ["history", history],
    ["generic job", job],
  ];
  for (const [label, response] of responses) {
    assert.equal(response.status, 200, `${label}: ${JSON.stringify(response.body)}`);
    assertNormalBodyRedacted(response.body, label);
  }

  assert.equal(actTurn.body.turn.check.tier, null);
  assert.equal(
    actTurn.body.turn.check.percent.success +
      actTurn.body.turn.check.percent.cost +
      actTurn.body.turn.check.percent.miss,
    100,
  );
  assert.equal(actTurn.body.turn.stateAfter.pendingCheck.id, fixture.pendingCheckId);
  assert.equal(actTurn.body.turn.stateAfter.pendingCheck.tier, null);
  for (const notice of actTurn.body.turn.notices) {
    assert.equal("path" in notice, false, "normal notices have no path");
  }
  assert.ok(
    actTurn.body.turn.notices.some(
      (notice) => notice.code === "beat_rejected" && notice.message === "A beat over the limit was removed.",
    ),
  );
  assert.deepEqual(correctionTurn.body.turn.correction, {
    edits: [{ kind: "npc", id: "npc:1", fields: ["summary"] }],
  });
  assert.equal(JSON.stringify(correctionTurn.body).includes(FIXTURE_NPC_WANT), false);
  assert.equal(JSON.stringify(correctionTurn.body).includes(FIXTURE_NPC_NEXT_ACTION), false);
});

test("the GM notes route and gm=1 return the head and turn hidden data without result, seed, or rngKey", async (t) => {
  const host = await setupFixture();
  t.after(() => host.cleanup());
  const { fixture, invoke } = host;

  const plans = await invoke("GET", `/campaigns/${CAMPAIGN_ID}/plans`);
  assert.equal(plans.status, 200, JSON.stringify(plans.body));
  assert.equal(plans.body.headTurnId, ACT_TURN_ID);
  assert.equal(plans.body.headRequestId, "req-act");
  assert.deepEqual(
    plans.body.npcs.find((entry) => entry.id === "npc:1"),
    { id: "npc:1", want: FIXTURE_NPC_WANT, nextAction: FIXTURE_NPC_NEXT_ACTION },
  );
  const pressureOne = plans.body.pressures.find((entry) => entry.id === "pressure:1");
  assert.deepEqual(pressureOne, {
    id: "pressure:1",
    name: FIXTURE_PRESSURE_NAME,
    goal: FIXTURE_GOAL,
    sign: FIXTURE_PRESSURE_SIGN,
    nextMove: FIXTURE_MOVE_TEXT,
    consequence: FIXTURE_CONSEQUENCE,
    actorId: "npc:1",
    status: "triggered",
    clock: { segments: 4, filled: 4 },
    cadence: 3,
    lastMoveStoryPoint: 1,
    nudgedStoryPoint: null,
  });
  const pressureTwo = plans.body.pressures.find((entry) => entry.id === "pressure:2");
  assert.equal(pressureTwo.goal, FIXTURE_GOAL_TWO);
  assert.equal(pressureTwo.sign, FIXTURE_PRESSURE_SIGN_TWO);
  assert.equal(pressureTwo.nextMove, FIXTURE_PENDING_MOVE_TEXT);
  assert.equal(pressureTwo.consequence, FIXTURE_CONSEQUENCE_TWO);
  assert.equal(pressureTwo.status, "active");
  assert.deepEqual(pressureTwo.clock, { segments: 4, filled: 1 });
  assert.deepEqual(plans.body.pendingMove, {
    id: fixture.pendingMoveId,
    pressureId: "pressure:2",
    text: FIXTURE_PENDING_MOVE_TEXT,
    selectedStoryPoint: 2,
    deliveries: 1,
  });
  assert.deepEqual(plans.body.move, {
    id: fixture.pendingMoveId,
    pressureId: "pressure:2",
    text: FIXTURE_PENDING_MOVE_TEXT,
    delivery: 1,
    outcome: "missing",
  });
  assert.deepEqual(plans.body.causeLog, fixture.actSnapshot.causeLog.slice(-10));
  assert.deepEqual(plans.body.carriedEvents, fixture.actSnapshot.carriedEvents);
  assert.deepEqual(plans.body.quests, [{ id: "quest:1", pressureId: "pressure:1" }]);
  assert.deepEqual(plans.body.pendingCheck, {
    id: fixture.pendingCheckId,
    tier: null,
    count: 3,
    sides: 6,
    thresholds: { successAt: 11, costAt: 7 },
    pressureId: "pressure:2",
  });

  const gmTurn = await invoke("GET", `/campaigns/${CAMPAIGN_ID}/turns/${ACT_TURN_ID}?gm=1`);
  assert.equal(gmTurn.status, 200, JSON.stringify(gmTurn.body));
  assert.deepEqual(gmTurn.body.gm, {
    move: {
      id: fixture.pendingMoveId,
      pressureId: "pressure:2",
      text: FIXTURE_PENDING_MOVE_TEXT,
      delivery: 1,
      outcome: "missing",
    },
  });
  const normalTurn = await invoke("GET", `/campaigns/${CAMPAIGN_ID}/turns/${ACT_TURN_ID}`);
  assert.equal(Object.hasOwn(normalTurn.body, "gm"), false);
  const wrongQuery = await invoke("GET", `/campaigns/${CAMPAIGN_ID}/turns/${ACT_TURN_ID}?gm=0`);
  assert.equal(Object.hasOwn(wrongQuery.body, "gm"), false);

  for (const [label, body] of [
    ["plans", plans.body],
    ["gm turn", gmTurn.body],
  ]) {
    const keys = collectKeys(body).map((entry) => entry.key);
    for (const forbidden of ["seed", "rngKey", "result", "dice", "total", "band"]) {
      assert.equal(keys.includes(forbidden), false, `${label}: key ${forbidden}`);
    }
  }
});
