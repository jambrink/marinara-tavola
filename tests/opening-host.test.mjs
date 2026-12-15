import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { canonicalJson } from "../src/core/canonical.ts";
import { createTavolaService } from "../src/server/service.ts";
import { registerTavolaRoutes } from "../src/server/routes.ts";
import {
  campaignBody,
  createFakeApp,
  createFakeDocuments,
  createFakeLanguageModels,
  createFakeLogger,
  defaultProbeResponse,
  turnListCalls,
  waitForJob,
  waitForOpeningJob,
} from "./fake-host.mjs";

const NOW = "2026-12-15T00:00:00.000Z";
const SEED = "0123456789abcdef0123456789abcdef";
const CAMPAIGN_ID = "tavola:campaign:00000000-0000-4000-8000-000000000001";
const TURN_ID = "tavola:turn:00000000-0000-4000-8000-000000000002";

const OPENING_TUPLE = {
  kind: "opening",
  parentRequestId: null,
  expectedHeadRequestId: null,
  regenerateTargetRequestId: null,
  action: null,
};
const OPENING_HASH = createHash("sha256").update(canonicalJson(OPENING_TUPLE), "utf8").digest("hex");

function expectedRngKey(seed, turnId) {
  return createHash("sha256").update(`${seed}|turn|${turnId}`, "utf8").digest("hex").slice(0, 32);
}

function progressIdFor(campaignId) {
  return campaignId.replace("tavola:campaign:", "tavola:progress:");
}

function openingBody(requestId, extra = {}) {
  return { requestId, expectedHeadRequestId: null, ...extra };
}

async function setup(connectionDefinitions = { "conn-1": {} }, options = {}) {
  const documents = createFakeDocuments();
  const models = createFakeLanguageModels(connectionDefinitions);
  const logger = createFakeLogger();
  const service = createTavolaService(
    { documents: documents.store, languageModels: models.host, logger: logger.logger },
    options,
  );
  const fakeApp = createFakeApp();
  registerTavolaRoutes(fakeApp.app, service);
  return {
    documents,
    models,
    logger,
    service,
    invoke: fakeApp.invoke,
    cleanup: () => service.dispose(),
  };
}

async function createCampaign(invoke, overrides = {}) {
  const response = await invoke("POST", "/campaigns", campaignBody(overrides));
  assert.equal(response.status, 201, JSON.stringify(response.body));
  return response.body;
}

function v1Document(overrides = {}) {
  return {
    schemaVersion: 1,
    id: CAMPAIGN_ID,
    title: "Flooded City",
    premise: "A river city floods while the locks stay closed.",
    tone: "hopeful mystery",
    playerName: "Mira",
    playerDescription: "A ferry pilot.",
    narratorConnectionId: "conn-1",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function v2Document(overrides = {}) {
  return {
    schemaVersion: 2,
    id: CAMPAIGN_ID,
    title: "Flooded City",
    premise: "A river city floods while the locks stay closed.",
    tone: "hopeful mystery",
    writingDirections: "",
    playerName: "Mira",
    playerDescription: "A ferry pilot.",
    contentSetting: "",
    contentLimits: "",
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

function progressDocument(overrides = {}) {
  return {
    schemaVersion: 1,
    campaignId: CAMPAIGN_ID,
    headTurnId: null,
    nodes: [],
    inflight: null,
    interrupted: [],
    turnLost: null,
    ...overrides,
  };
}

function progressNode(turnId, overrides = {}) {
  return {
    turnId,
    parentId: null,
    kind: "opening",
    requestId: "req-old",
    requestHash: OPENING_HASH,
    versionKey: "0123456789abcdef0123456789abcdef",
    storyPoint: 1,
    recap: "Old recap",
    createdAt: NOW,
    schemaVersion: 1,
    rulesVersion: 1,
    ...overrides,
  };
}

function progressInflight(requestId, turnId) {
  return {
    requestId,
    requestHash: OPENING_HASH,
    turnId,
    kind: "opening",
    parentId: null,
    guardHeadTurnId: null,
    regenerateTargetId: null,
    startedAt: NOW,
  };
}

async function waitForCondition(predicate, label, timeoutMs = 1500) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
  throw new Error(`Timeout waiting for ${label}`);
}

async function seedDocument(documents, input) {
  const record = await documents.store.create({
    id: input.id,
    packageId: "tavola",
    kind: input.kind,
    name: input.name ?? input.id,
    description: "",
    data: input.data,
    createdAt: input.createdAt ?? NOW,
    updatedAt: input.updatedAt ?? NOW,
  });
  documents.resetCalls();
  return record;
}

function writeCounts(documents) {
  return {
    create: documents.calls.create,
    update: documents.calls.update,
    remove: documents.calls.remove,
  };
}

function callCount(documents, op, predicate = () => true) {
  return documents.calls.callLog.filter((entry) => entry.op === op && predicate(entry)).length;
}

function recordsOfKind(documents, kind) {
  return [...documents.records.values()].filter((record) => record.kind === kind);
}

function hasKeyDeep(value, key) {
  if (Array.isArray(value)) return value.some((entry) => hasKeyDeep(entry, key));
  if (value && typeof value === "object") {
    if (Object.prototype.hasOwnProperty.call(value, key)) return true;
    return Object.values(value).some((entry) => hasKeyDeep(entry, key));
  }
  return false;
}

const HIDDEN_VIEW_KEYS = [
  "rngKey",
  "want",
  "nextAction",
  "goal",
  "nextMove",
  "consequence",
  "operations",
  "seed",
  "counters",
];

function hiddenKeyPaths(value, path = "") {
  const found = [];
  if (Array.isArray(value)) {
    value.forEach((entry, index) => {
      found.push(...hiddenKeyPaths(entry, `${path}[${index}]`));
    });
    return found;
  }
  if (value && typeof value === "object") {
    for (const key of Object.keys(value)) {
      const next = path ? `${path}.${key}` : key;
      if (HIDDEN_VIEW_KEYS.includes(key)) found.push(next);
      found.push(...hiddenKeyPaths(value[key], next));
    }
  }
  return found;
}

function assertPublicResponse(body, label) {
  assert.deepEqual(hiddenKeyPaths(body), [], `${label}: hidden internal keys in client response`);
}

function assertPublicSnapshot(view, label) {
  assert.ok(view && typeof view === "object", `${label}: public snapshot is an object`);
  assert.deepEqual(
    Object.keys(view).sort(),
    [
      "causeLog",
      "facts",
      "npcs",
      "pendingCheck",
      "pendingMove",
      "pressures",
      "quests",
      "rulesVersion",
      "scene",
      "schemaVersion",
      "storyPoint",
    ],
    `${label}: public snapshot keys`,
  );
  assert.equal(view.pendingCheck, null, `${label}: public snapshot has no pending check`);
  assert.equal(view.pendingMove, null, `${label}: public snapshot has no pending move`);
  assert.deepEqual(view.causeLog, [], `${label}: public snapshot has an empty cause log`);
  assert.equal(view.schemaVersion, 1, `${label}: snapshot schema version`);
  assert.equal(view.rulesVersion, 1, `${label}: snapshot rules version`);
  assert.equal(view.storyPoint, 1, `${label}: snapshot story point`);

  assert.equal(view.npcs.length, 1, `${label}: public NPC count`);
  const npc = view.npcs[0];
  assert.deepEqual(Object.keys(npc).sort(), ["id", "name", "role", "status"], `${label}: public NPC keys`);
  assert.equal(npc.id, "npc:1", `${label}: public NPC id`);
  assert.equal(npc.name, "Ferryman", `${label}: public NPC name`);
  assert.equal(npc.role, "Guide", `${label}: public NPC role`);
  assert.equal(npc.status, "active", `${label}: public NPC status`);

  assert.equal(view.quests.length, 1, `${label}: public quest count`);
  const quest = view.quests[0];
  assert.deepEqual(
    Object.keys(quest).sort(),
    ["giverId", "id", "involvedIds", "kind", "objective", "status", "title"],
    `${label}: public quest keys`,
  );
  assert.equal(quest.id, "quest:1", `${label}: public quest id`);
  assert.equal(quest.title, "Find a boat", `${label}: public quest title`);
  assert.equal(quest.kind, "main", `${label}: public quest kind`);
  assert.equal(quest.status, "active", `${label}: public quest status`);
  assert.equal(quest.objective, "Get across the river.", `${label}: public quest objective`);
  assert.equal(quest.giverId, "npc:1", `${label}: public quest giver`);
  assert.deepEqual(quest.involvedIds, [], `${label}: public quest involved ids`);

  assert.deepEqual(
    view.pressures.map((entry) => entry.id),
    ["pressure:1", "pressure:2"],
    `${label}: public pressure ids`,
  );
  for (const pressure of view.pressures) {
    assert.deepEqual(
      Object.keys(pressure).sort(),
      pressure.actorId === undefined
        ? ["cadence", "clock", "id", "name", "sign", "status"]
        : ["actorId", "cadence", "clock", "id", "name", "sign", "status"],
      `${label}: public pressure keys`,
    );
    assert.deepEqual(pressure.clock, { segments: 4, filled: 0 }, `${label}: public pressure clock`);
    assert.equal(pressure.status, "active", `${label}: public pressure status`);
  }
  assert.equal(view.pressures[0].actorId, "npc:1", `${label}: public pressure actor`);
  assert.equal(view.pressures[1].actorId, undefined, `${label}: public pressure actor omitted`);
  assert.equal(view.pressures[0].name, "Lock Guild", `${label}: public pressure name`);
  assert.equal(view.pressures[0].sign, "Chains rattle", `${label}: public pressure sign`);
  assert.equal(view.pressures[1].name, "Flood Tide", `${label}: public pressure name`);
  assert.equal(view.pressures[1].sign, "Water seeps through the stones.", `${label}: public pressure sign`);
  assert.deepEqual(
    view.pressures.map((entry) => entry.cadence),
    [3, 4],
    `${label}: public pressure cadence`,
  );

  assert.equal(view.facts.length, 1, `${label}: public fact count`);
  const fact = view.facts[0];
  assert.deepEqual(Object.keys(fact).sort(), ["id", "status", "text"], `${label}: public fact keys`);
  assert.equal(fact.id, "fact:1", `${label}: public fact id`);
  assert.equal(fact.text, "The ferryman fears the Lock Guild.", `${label}: public fact text`);
  assert.equal(fact.status, "active", `${label}: public fact status`);

  assert.deepEqual(view.scene, { location: "River dock", presentIds: ["npc:1"] }, `${label}: public scene`);
}

function withTimeout(promise, ms, label) {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error(`Timeout waiting for ${label}`)), ms)),
  ]);
}

async function startOpening(invoke, campaignId, requestId) {
  return invoke("POST", `/campaigns/${campaignId}/opening`, openingBody(requestId));
}

function finishHost(t, host) {
  t.after(() => host.cleanup());
  return host;
}

test("v1 campaigns read and list without writes and first PATCH persists v2 once", async (t) => {
  const host = finishHost(t, await setup({ "conn-1": {}, "conn-2": {} }));
  await seedDocument(host.documents, {
    id: CAMPAIGN_ID,
    kind: "campaign",
    name: "Flooded City",
    data: v1Document(),
  });

  const detail = await host.invoke("GET", `/campaigns/${CAMPAIGN_ID}`);
  assert.equal(detail.status, 200);
  assert.equal(detail.body.campaign.schemaVersion, 2);
  assert.equal(Object.hasOwn(detail.body.campaign, "seed"), false);
  assert.equal(detail.body.campaign.id, CAMPAIGN_ID);
  assert.equal(detail.body.campaign.createdAt, "2026-01-01T00:00:00.000Z");
  assert.equal(detail.body.campaign.narratorConnectionId, "conn-1");
  assert.equal(detail.body.state, "draft");
  assert.deepEqual(writeCounts(host.documents), { create: 0, update: 0, remove: 0 });

  const list = await host.invoke("GET", "/campaigns");
  assert.equal(list.status, 200);
  assert.equal(list.body.campaigns.length, 1);
  assert.equal(list.body.campaigns[0].state, "draft");
  assert.equal(list.body.campaigns[0].latestRecap, null);
  assert.equal(list.body.campaigns[0].id, CAMPAIGN_ID);
  assert.deepEqual(writeCounts(host.documents), { create: 0, update: 0, remove: 0 });
  assert.equal(host.documents.peek(progressIdFor(CAMPAIGN_ID)), null);
  const storedV1 = host.documents.peek(CAMPAIGN_ID);
  assert.equal(storedV1.data.schemaVersion, 1);
  assert.equal(storedV1.revision, 1);

  const firstPatch = await host.invoke("PATCH", `/campaigns/${CAMPAIGN_ID}`, {
    expectedRevision: 1,
    narratorConnectionId: "conn-2",
  });
  assert.equal(firstPatch.status, 200, JSON.stringify(firstPatch.body));
  assert.equal(firstPatch.body.revision, 2);
  assert.equal(firstPatch.body.campaign.schemaVersion, 2);
  assert.equal(Object.hasOwn(firstPatch.body.campaign, "seed"), false);
  const afterFirst = host.documents.peek(CAMPAIGN_ID);
  assert.equal(afterFirst.data.schemaVersion, 2);
  assert.match(afterFirst.data.seed, /^[0-9a-f]{32}$/);
  assert.equal(afterFirst.data.id, CAMPAIGN_ID);
  assert.equal(afterFirst.data.createdAt, "2026-01-01T00:00:00.000Z");
  assert.equal(afterFirst.data.narratorConnectionId, "conn-2");
  const assignedSeed = afterFirst.data.seed;
  assert.equal(
    callCount(host.documents, "update", (entry) => entry.id === CAMPAIGN_ID),
    1,
  );
  assert.equal(
    host.documents.calls.callLog.find((entry) => entry.op === "update" && entry.id === CAMPAIGN_ID)
      .expectedRevision,
    1,
  );
  assert.equal(JSON.stringify(firstPatch.body).includes(assignedSeed), false);

  const secondPatch = await host.invoke("PATCH", `/campaigns/${CAMPAIGN_ID}`, {
    expectedRevision: 2,
    title: "Newer title",
  });
  assert.equal(secondPatch.status, 200);
  assert.equal(secondPatch.body.revision, 3);
  const afterSecond = host.documents.peek(CAMPAIGN_ID);
  assert.equal(afterSecond.data.seed, assignedSeed);
  assert.equal(afterSecond.data.title, "Newer title");
  assert.equal(afterSecond.data.id, CAMPAIGN_ID);
  assert.equal(afterSecond.data.createdAt, "2026-01-01T00:00:00.000Z");
  assert.equal(afterSecond.data.narratorConnectionId, "conn-2");
  assert.equal(JSON.stringify(secondPatch.body).includes(assignedSeed), false);
});

test("opening start on untouched v1 migrates and seeds once without exposing the seed", async (t) => {
  const host = finishHost(t, await setup());
  await seedDocument(host.documents, {
    id: CAMPAIGN_ID,
    kind: "campaign",
    name: "Flooded City",
    data: v1Document(),
  });

  const started = await startOpening(host.invoke, CAMPAIGN_ID, "req-v1");
  assert.equal(started.status, 202, JSON.stringify(started.body));
  assert.deepEqual(Object.keys(started.body).sort(), ["jobId", "requestId", "turnId"]);
  assert.equal(started.body.requestId, "req-v1");

  const settled = await waitForOpeningJob(host.invoke, started.body.jobId);
  assert.equal(settled.body.status, "committed");

  const stored = host.documents.peek(CAMPAIGN_ID);
  assert.equal(stored.data.schemaVersion, 2);
  assert.match(stored.data.seed, /^[0-9a-f]{32}$/);
  assert.equal(stored.data.id, CAMPAIGN_ID);
  assert.equal(stored.data.createdAt, "2026-01-01T00:00:00.000Z");
  assert.equal(stored.data.narratorConnectionId, "conn-1");
  const campaignUpdates = callCount(host.documents, "update", (entry) => entry.id === CAMPAIGN_ID);
  assert.equal(campaignUpdates, 1);
  const updateEntry = host.documents.calls.callLog.find(
    (entry) => entry.op === "update" && entry.id === CAMPAIGN_ID,
  );
  assert.equal(updateEntry.expectedRevision, 1);

  const detail = await host.invoke("GET", `/campaigns/${CAMPAIGN_ID}`);
  assert.equal(Object.hasOwn(detail.body.campaign, "seed"), false);
  const list = await host.invoke("GET", "/campaigns");
  assert.equal(Object.hasOwn(list.body.campaigns[0], "seed"), false);
  const job = await host.invoke("GET", `/jobs/${started.body.jobId}`);
  const turn = await host.invoke("GET", `/campaigns/${CAMPAIGN_ID}/turns/${started.body.turnId}`);
  assert.equal(turn.status, 200);
  for (const [label, response] of [
    ["start", started],
    ["job poll", settled],
    ["campaign detail", detail],
    ["campaign list", list],
    ["job view", job],
    ["turn GET", turn],
  ]) {
    assert.equal(JSON.stringify(response.body).includes(stored.data.seed), false);
    assert.equal(hasKeyDeep(response.body, "seed"), false);
    assertPublicResponse(response.body, label);
  }
});

test("opening commit writes one Turn and one Progress publish with the expected snapshot", async (t) => {
  const response = JSON.parse(defaultProbeResponse());
  response.changes.pressures.push({
    op: "create",
    ref: "new:pressure:1",
    name: "Flood Tide",
    goal: "Rise before dawn.",
    nextMove: "Break the lower levee.",
    sign: "Water seeps through the stones.",
    consequence: "The docks sink.",
  });
  const host = finishHost(
    t,
    await setup({
      "conn-1": {
        chat: () => ({
          content: JSON.stringify(response),
          finishReason: "stop",
          usage: { promptTokens: 11, completionTokens: 22, completionReasoningTokens: 5 },
        }),
      },
    }),
  );
  const created = await createCampaign(host.invoke);
  const campaignId = created.campaign.id;
  const seed = host.documents.peek(campaignId).data.seed;
  host.documents.resetCalls();

  const started = await startOpening(host.invoke, campaignId, "open-commit");
  assert.equal(started.status, 202, JSON.stringify(started.body));
  const { jobId, turnId } = started.body;
  assert.match(turnId, /^tavola:turn:[0-9a-f-]{36}$/);
  const settled = await waitForOpeningJob(host.invoke, jobId);
  assert.equal(settled.body.status, "committed");

  const job = await host.invoke("GET", `/jobs/${jobId}`);
  assert.equal(job.status, 200);
  assert.equal(job.body.jobId, jobId);
  assert.equal(job.body.campaignId, campaignId);
  assert.equal(job.body.requestId, "open-commit");
  assert.equal(job.body.kind, "opening");
  assert.equal(job.body.status, "committed");
  assert.equal(job.body.turnId, turnId);
  assert.equal(job.body.error, undefined);
  assert.equal(typeof job.body.elapsedMs, "number");
  assert.ok(job.body.elapsedMs >= 0);
  assert.equal(typeof job.body.startedAt, "string");
  assert.equal(Number.isNaN(Date.parse(job.body.startedAt)), false);

  assert.equal(
    callCount(host.documents, "create", (entry) => entry.kind === "turn"),
    1,
  );
  assert.equal(
    callCount(host.documents, "create", (entry) => entry.kind === "progress"),
    1,
  );
  assert.equal(
    callCount(host.documents, "update", (entry) => entry.id === progressIdFor(campaignId)),
    1,
  );
  assert.equal(
    callCount(host.documents, "update", (entry) => entry.id === campaignId),
    0,
  );

  const progressId = progressIdFor(campaignId);
  const progress = host.documents.peek(progressId).data;
  const rngKey = expectedRngKey(seed, turnId);
  assert.equal(progress.headTurnId, turnId);
  assert.equal(progress.nodes.length, 1);
  assert.equal(progress.nodes[0].turnId, turnId);
  assert.equal(progress.nodes[0].parentId, null);
  assert.equal(progress.nodes[0].kind, "opening");
  assert.equal(progress.nodes[0].requestId, "open-commit");
  assert.equal(progress.nodes[0].requestHash, OPENING_HASH);
  assert.equal(progress.nodes[0].versionKey, rngKey);
  assert.equal(progress.nodes[0].storyPoint, 1);
  assert.equal(progress.nodes[0].recap, response.recap);
  assert.equal(progress.nodes[0].lost, undefined);
  assert.equal(progress.inflight, null);
  assert.deepEqual(progress.interrupted, []);
  assert.equal(progress.turnLost, null);

  const turn = host.documents.peek(turnId).data;
  const snapshot = turn.stateAfter;
  assert.equal(turn.id, turnId);
  assert.equal(turn.campaignId, campaignId);
  assert.equal(turn.parentId, null);
  assert.equal(turn.kind, "opening");
  assert.equal(turn.requestId, "open-commit");
  assert.equal(turn.requestHash, OPENING_HASH);
  assert.deepEqual(turn.request, OPENING_TUPLE);
  assert.equal(turn.storyPoint, 1);
  assert.equal(turn.rulesVersion, 1);
  assert.deepEqual(turn.response.beats, response.beats);
  assert.equal(turn.response.recap, response.recap);
  assert.deepEqual(turn.response.choices, response.choices);
  assert.ok(Array.isArray(turn.notices));
  assert.equal(turn.model.modelName, "fake-model");
  assert.equal(turn.model.providerImplementation, "FakeProvider");
  assert.deepEqual(turn.model.usage, { promptTokens: 11, outputTokens: 22, reasoningTokens: 5 });
  assert.equal(turn.model.finishReason, "stop");
  assert.equal(turn.model.repairAttempted, false);
  assert.equal(turn.model.repairSucceeded, false);
  assert.equal(typeof turn.model.latencyMs, "number");
  assert.equal(snapshot.rngKey, rngKey);
  assert.equal(snapshot.storyPoint, 1);
  assert.equal(snapshot.rulesVersion, 1);
  assert.deepEqual(snapshot.counters, { npc: 1, quest: 1, pressure: 2, fact: 1 });
  assert.equal(snapshot.npcs[0].id, "npc:1");
  assert.equal(snapshot.npcs[0].status, "active");
  assert.equal(snapshot.quests[0].id, "quest:1");
  assert.equal(snapshot.quests[0].kind, "main");
  assert.equal(snapshot.quests[0].status, "active");
  assert.deepEqual(
    snapshot.pressures.map((entry) => entry.id),
    ["pressure:1", "pressure:2"],
  );
  assert.deepEqual(
    snapshot.pressures.map((entry) => entry.clock),
    [
      { segments: 4, filled: 0 },
      { segments: 4, filled: 0 },
    ],
  );
  assert.deepEqual(
    snapshot.pressures.map((entry) => entry.cadence),
    [3, 4],
  );
  assert.deepEqual(
    snapshot.pressures.map((entry) => entry.lastMoveStoryPoint),
    [1, 1],
  );
  assert.deepEqual(
    snapshot.pressures.map((entry) => entry.nudgedStoryPoint),
    [null, null],
  );
  assert.equal(snapshot.facts[0].id, "fact:1");
  assert.deepEqual(snapshot.scene, { location: "River dock", presentIds: ["npc:1"] });
  assert.equal(snapshot.pendingCheck, null);
  assert.equal(snapshot.pendingMove, null);
  assert.deepEqual(snapshot.carriedEvents, []);
  assert.deepEqual(snapshot.causeLog, []);
  const snapshotText = canonicalJson(snapshot);
  assert.equal(snapshotText.includes("tavola:"), false);
  assert.equal(snapshotText.includes(campaignId), false);
  assert.equal(snapshotText.includes(turnId), false);

  const turnDetail = await host.invoke("GET", `/campaigns/${campaignId}/turns/${turnId}`);
  assert.equal(turnDetail.status, 200);
  const view = turnDetail.body.turn;
  assert.equal(view.id, turnId);
  assert.equal(view.campaignId, campaignId);
  assert.equal(view.requestId, "open-commit");
  assert.deepEqual(view.beats, turn.response.beats);
  assert.equal(view.recap, turn.response.recap);
  assert.deepEqual(view.choices, turn.response.choices);
  assert.deepEqual(view.notices, turn.notices);
  assert.equal(Object.hasOwn(view, "operations"), false, "turn view has no operations");
  assertPublicSnapshot(view.stateAfter, "turn GET");
  assert.equal(view.storyPoint, 1);
  assert.equal(view.createdAt, turn.createdAt);
  assert.equal(view.model.modelName, "fake-model");
  const turnText = JSON.stringify(turnDetail.body);
  assert.equal(turnText.includes(seed), false);
  assert.equal(turnText.includes("conn-1"), false);
  assert.equal(turnText.includes("You are the Game Master"), false);
  assertPublicResponse(started.body, "start");
  assertPublicResponse(settled.body, "job poll");
  assertPublicResponse(job.body, "job view");
  assertPublicResponse(turnDetail.body, "turn GET");

  const detail = await host.invoke("GET", `/campaigns/${campaignId}`);
  assert.equal(detail.status, 200);
  assert.equal(detail.body.state, "active");
  assert.equal(Object.hasOwn(detail.body.campaign, "seed"), false);
  assert.equal(detail.body.progress.headTurnId, turnId);
  assert.equal(detail.body.progress.nodeCount, 1);
  assert.equal(detail.body.progress.inflightJobId, null);
  assert.equal(detail.body.progress.turnLost, null);
  assert.equal(detail.body.headTurn.id, turnId);
  assertPublicResponse(detail.body, "campaign detail");
  assertPublicSnapshot(detail.body.headTurn.stateAfter, "campaign detail headTurn");

  const list = await host.invoke("GET", "/campaigns");
  assert.equal(list.body.campaigns[0].state, "active");
  assert.equal(list.body.campaigns[0].latestRecap, response.recap);
  assertPublicResponse(list.body, "campaign list");

  const replay = await startOpening(host.invoke, campaignId, "open-commit");
  assert.equal(replay.status, 200);
  assert.deepEqual(replay.body, { status: "committed", turnId });
  assertPublicResponse(replay.body, "replay");
  assert.equal(host.models.calls.chatComplete, 1);

  const modelCalls = host.models.calls.chatComplete;
  const notDraft = await startOpening(host.invoke, campaignId, "open-second");
  assert.equal(notDraft.status, 409);
  assert.equal(notDraft.body.error, "not_draft");
  assert.equal(host.models.calls.chatComplete, modelCalls);

  const unindexedTurnId = "tavola:turn:00000000-0000-4000-8000-000000000099";
  await seedDocument(host.documents, {
    id: unindexedTurnId,
    kind: "turn",
    data: { ...turn, id: unindexedTurnId },
  });
  const unindexed = await host.invoke("GET", `/campaigns/${campaignId}/turns/${unindexedTurnId}`);
  assert.equal(unindexed.status, 404);

  const writesBeforeProbe = writeCounts(host.documents);
  const progressBeforeProbe = JSON.stringify(host.documents.peek(progressId).data);
  const startedProbe = await host.invoke("POST", `/campaigns/${campaignId}/probes`, {
    action: { kind: "do", text: "I wait." },
    mode: "turn",
  });
  assert.equal(startedProbe.status, 202);
  const settledProbe = await waitForJob(host.invoke, startedProbe.body.jobId);
  assert.equal(settledProbe.body.status, "succeeded");
  assert.equal(settledProbe.body.metrics.finalUsable, true);
  assert.deepEqual(writeCounts(host.documents), writesBeforeProbe);
  assert.equal(JSON.stringify(host.documents.peek(progressId).data), progressBeforeProbe);
  assert.equal(host.models.calls.chatComplete, modelCalls + 1);
});

test("structural and incomplete opening failures share one repair call", async (t) => {
  let calls = 0;
  const structuralHost = finishHost(
    t,
    await setup({
      "conn-1": {
        chat: () => {
          calls += 1;
          if (calls === 1) {
            return {
              content: "This is not JSON.",
              finishReason: "stop",
              usage: { promptTokens: 5, completionTokens: 2 },
            };
          }
          return {
            content: defaultProbeResponse(),
            finishReason: "stop",
            usage: { promptTokens: 6, completionTokens: 8 },
          };
        },
      },
    }),
  );
  const campaignA = await createCampaign(structuralHost.invoke);
  const startedA = await startOpening(structuralHost.invoke, campaignA.campaign.id, "req-repair-a");
  const settledA = await waitForOpeningJob(structuralHost.invoke, startedA.body.jobId);
  assert.equal(settledA.body.status, "committed");
  assert.equal(structuralHost.models.calls.chatComplete, 2);
  const turnA = structuralHost.documents.peek(startedA.body.turnId).data;
  assert.equal(turnA.model.repairAttempted, true);
  assert.equal(turnA.model.repairSucceeded, true);
  assert.equal(turnA.model.usage.promptTokens, 11);
  assert.equal(turnA.model.usage.outputTokens, 10);
  const progressA = structuralHost.documents.peek(progressIdFor(campaignA.campaign.id)).data;
  assert.equal(progressA.headTurnId, startedA.body.turnId);
  assert.equal(progressA.inflight, null);
  assert.ok(JSON.stringify(structuralHost.models.calls.chatInputs[1].messages).includes("This is not JSON."));

  let incompleteCalls = 0;
  const incompleteResponse = JSON.parse(defaultProbeResponse());
  incompleteResponse.changes.pressures = [];
  const incompleteHost = finishHost(
    t,
    await setup({
      "conn-1": {
        chat: () => {
          incompleteCalls += 1;
          return {
            content: incompleteCalls === 1 ? JSON.stringify(incompleteResponse) : defaultProbeResponse(),
            finishReason: "stop",
          };
        },
      },
    }),
  );
  const campaignB = await createCampaign(incompleteHost.invoke);
  const startedB = await startOpening(incompleteHost.invoke, campaignB.campaign.id, "req-repair-b");
  const settledB = await waitForOpeningJob(incompleteHost.invoke, startedB.body.jobId);
  assert.equal(settledB.body.status, "committed");
  assert.equal(incompleteHost.models.calls.chatComplete, 2);
  const turnB = incompleteHost.documents.peek(startedB.body.turnId).data;
  assert.equal(turnB.model.repairAttempted, true);
  assert.equal(turnB.model.repairSucceeded, true);
  assert.ok(
    JSON.stringify(incompleteHost.models.calls.chatInputs[1].messages).includes("no_active_pressure"),
  );
});

test("failed opening after repair leaves no Turn and clears inflight", async (t) => {
  const incomplete = JSON.parse(defaultProbeResponse());
  incomplete.changes.pressures = [];
  const semanticHost = finishHost(
    t,
    await setup({
      "conn-1": { chat: () => ({ content: JSON.stringify(incomplete), finishReason: "stop" }) },
    }),
  );
  const campaignA = await createCampaign(semanticHost.invoke);
  const startedA = await startOpening(semanticHost.invoke, campaignA.campaign.id, "req-fail-a");
  const settledA = await waitForOpeningJob(semanticHost.invoke, startedA.body.jobId);
  assert.equal(settledA.body.status, "failed");
  assert.equal(settledA.body.error.code, "semantic_invalid");
  assert.ok(settledA.body.error.message.length > 0 && settledA.body.error.message.length <= 300);
  assert.equal(semanticHost.models.calls.chatComplete, 2);
  assert.equal(recordsOfKind(semanticHost.documents, "turn").length, 0);
  const progressA = semanticHost.documents.peek(progressIdFor(campaignA.campaign.id)).data;
  assert.equal(progressA.inflight, null);
  assert.equal(progressA.nodes.length, 0);
  assert.equal(progressA.headTurnId, null);

  const formatHost = finishHost(
    t,
    await setup({
      "conn-1": { chat: () => ({ content: "still not json", finishReason: "stop" }) },
    }),
  );
  const campaignB = await createCampaign(formatHost.invoke);
  const startedB = await startOpening(formatHost.invoke, campaignB.campaign.id, "req-fail-b");
  const settledB = await waitForOpeningJob(formatHost.invoke, startedB.body.jobId);
  assert.equal(settledB.body.status, "failed");
  assert.equal(settledB.body.error.code, "format_invalid");
  assert.equal(formatHost.models.calls.chatComplete, 2);
  assert.equal(recordsOfKind(formatHost.documents, "turn").length, 0);
  const progressB = formatHost.documents.peek(progressIdFor(campaignB.campaign.id)).data;
  assert.equal(progressB.inflight, null);
  assert.equal(progressB.nodes.length, 0);
});

test("capacity, provider decline, and cancel bypass repair", async (t) => {
  const capacityHost = finishHost(
    t,
    await setup({
      "conn-1": { chat: () => ({ content: defaultProbeResponse(), finishReason: "length" }) },
    }),
  );
  const campaignA = await createCampaign(capacityHost.invoke);
  const startedA = await startOpening(capacityHost.invoke, campaignA.campaign.id, "req-cap");
  const settledA = await waitForOpeningJob(capacityHost.invoke, startedA.body.jobId);
  assert.equal(settledA.body.status, "failed");
  assert.equal(settledA.body.error.code, "capacity");
  assert.equal(capacityHost.models.calls.chatComplete, 1);
  assert.equal(recordsOfKind(capacityHost.documents, "turn").length, 0);
  assert.equal(capacityHost.documents.peek(progressIdFor(campaignA.campaign.id)).data.inflight, null);

  const declineHost = finishHost(
    t,
    await setup({
      "conn-1": { chat: () => ({ content: "not json", finishReason: "content_filter" }) },
    }),
  );
  const campaignB = await createCampaign(declineHost.invoke);
  const startedB = await startOpening(declineHost.invoke, campaignB.campaign.id, "req-dec");
  const settledB = await waitForOpeningJob(declineHost.invoke, startedB.body.jobId);
  assert.equal(settledB.body.status, "failed");
  assert.equal(settledB.body.error.code, "provider_declined");
  assert.equal(declineHost.models.calls.chatComplete, 1);
  assert.equal(recordsOfKind(declineHost.documents, "turn").length, 0);
  assert.equal(declineHost.documents.peek(progressIdFor(campaignB.campaign.id)).data.inflight, null);

  const errorHost = finishHost(
    t,
    await setup({
      "conn-1": {
        chat: () => {
          throw new Error("provider transport failed");
        },
      },
    }),
  );
  const campaignC = await createCampaign(errorHost.invoke);
  const startedC = await startOpening(errorHost.invoke, campaignC.campaign.id, "req-err");
  const settledC = await waitForOpeningJob(errorHost.invoke, startedC.body.jobId);
  assert.equal(settledC.body.status, "failed");
  assert.equal(settledC.body.error.code, "provider_error");
  assert.equal(errorHost.models.calls.chatComplete, 1);
  assert.equal(recordsOfKind(errorHost.documents, "turn").length, 0);
  assert.equal(errorHost.documents.peek(progressIdFor(campaignC.campaign.id)).data.inflight, null);
});

test("replay returns the same running job, then the committed Turn, and never moves the head", async (t) => {
  let resolveChat;
  const pending = new Promise((resolve) => {
    resolveChat = resolve;
  });
  const host = finishHost(t, await setup({ "conn-1": { chat: () => pending } }));
  const created = await createCampaign(host.invoke);
  const campaignId = created.campaign.id;

  const started = await startOpening(host.invoke, campaignId, "req-run");
  assert.equal(started.status, 202);
  const { jobId, turnId } = started.body;
  const deadline = Date.now() + 500;
  while (host.models.calls.chatComplete < 1 && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
  assert.equal(host.models.calls.chatComplete, 1);

  const replayRunning = await startOpening(host.invoke, campaignId, "req-run");
  assert.equal(replayRunning.status, 202);
  assert.deepEqual(replayRunning.body, { jobId, turnId, requestId: "req-run" });
  assert.equal(host.models.calls.chatComplete, 1);

  const otherRequest = await startOpening(host.invoke, campaignId, "req-other");
  assert.equal(otherRequest.status, 409);
  assert.equal(otherRequest.body.error, "job_running");
  assert.equal(otherRequest.body.jobId, jobId);
  assert.equal(host.models.calls.chatComplete, 1);

  resolveChat({ content: defaultProbeResponse(), finishReason: "stop" });
  const settled = await waitForOpeningJob(host.invoke, jobId);
  assert.equal(settled.body.status, "committed");
  assert.equal(settled.body.turnId, turnId);

  const progressBefore = JSON.stringify(host.documents.peek(progressIdFor(campaignId)).data);
  const updatesBefore = writeCounts(host.documents);
  const replayCommitted = await startOpening(host.invoke, campaignId, "req-run");
  assert.equal(replayCommitted.status, 200);
  assert.deepEqual(replayCommitted.body, { status: "committed", turnId });
  assertPublicResponse(replayCommitted.body, "replay committed");
  assert.equal(host.models.calls.chatComplete, 1);
  assert.equal(JSON.stringify(host.documents.peek(progressIdFor(campaignId)).data), progressBefore);
  assert.deepEqual(writeCounts(host.documents), updatesBefore);

  const models2 = createFakeLanguageModels({ "conn-1": {} });
  const logger2 = createFakeLogger();
  const service2 = createTavolaService({
    documents: host.documents.store,
    languageModels: models2.host,
    logger: logger2.logger,
  });
  t.after(() => service2.dispose());
  const app2 = createFakeApp();
  registerTavolaRoutes(app2.app, service2);
  const replayRestart = await app2.invoke("POST", `/campaigns/${campaignId}/opening`, openingBody("req-run"));
  assert.equal(replayRestart.status, 200);
  assert.deepEqual(replayRestart.body, { status: "committed", turnId });
  assertPublicResponse(replayRestart.body, "replay after restart");
  assert.equal(models2.calls.chatComplete, 0);
  assert.equal(JSON.stringify(host.documents.peek(progressIdFor(campaignId)).data), progressBefore);
  assert.deepEqual(writeCounts(host.documents), updatesBefore);
});

test("replay after job TTL eviction returns the committed Turn", async (t) => {
  let clock = Date.parse("2026-12-15T00:00:00.000Z");
  const host = finishHost(
    t,
    await setup(
      { "conn-1": {} },
      {
        now: () => new Date(clock).toISOString(),
        jobManagerOptions: { ttlMs: 1000, now: () => clock },
      },
    ),
  );
  const created = await createCampaign(host.invoke);
  const campaignId = created.campaign.id;
  const started = await startOpening(host.invoke, campaignId, "req-ttl");
  const settled = await waitForOpeningJob(host.invoke, started.body.jobId);
  assert.equal(settled.body.status, "committed");
  assert.equal(settled.body.elapsedMs, 0);
  assert.equal((await host.invoke("GET", `/jobs/${started.body.jobId}`)).status, 200);

  clock += 2000;
  const evicted = await host.invoke("GET", `/jobs/${started.body.jobId}`);
  assert.equal(evicted.status, 404);
  const updatesBefore = writeCounts(host.documents);
  const replay = await startOpening(host.invoke, campaignId, "req-ttl");
  assert.equal(replay.status, 200);
  assert.deepEqual(replay.body, { status: "committed", turnId: started.body.turnId });
  assert.equal(host.models.calls.chatComplete, 1);
  assert.deepEqual(writeCounts(host.documents), updatesBefore);
  assert.equal(host.documents.peek(progressIdFor(campaignId)).data.headTurnId, started.body.turnId);
});

test("request hash mismatches and interrupted requests are rejected without a model call", async (t) => {
  const host = finishHost(t, await setup());
  await seedDocument(host.documents, {
    id: CAMPAIGN_ID,
    kind: "campaign",
    name: "Flooded City",
    data: v2Document(),
  });
  await seedDocument(host.documents, {
    id: progressIdFor(CAMPAIGN_ID),
    kind: "progress",
    data: progressDocument({
      interrupted: [
        { requestId: "req-mismatch", requestHash: "b".repeat(64), at: NOW },
        { requestId: "req-interrupted", requestHash: OPENING_HASH, at: NOW },
      ],
    }),
  });

  const mismatch = await startOpening(host.invoke, CAMPAIGN_ID, "req-mismatch");
  assert.equal(mismatch.status, 409);
  assert.equal(mismatch.body.error, "request_mismatch");
  const interrupted = await startOpening(host.invoke, CAMPAIGN_ID, "req-interrupted");
  assert.equal(interrupted.status, 409);
  assert.equal(interrupted.body.error, "interrupted");
  assert.equal(host.models.calls.chatComplete, 0);
  assert.equal(host.models.calls.resolveForRequest, 0);
});

test("failed and cancelled openings retry with a fresh request id", async (t) => {
  let calls = 0;
  const host = finishHost(
    t,
    await setup({
      "conn-1": {
        chat: () => {
          calls += 1;
          if (calls <= 2) return { content: "not json", finishReason: "stop" };
          return { content: defaultProbeResponse(), finishReason: "stop" };
        },
      },
    }),
  );
  const created = await createCampaign(host.invoke);
  const campaignId = created.campaign.id;
  const failedStart = await startOpening(host.invoke, campaignId, "req-first");
  const failed = await waitForOpeningJob(host.invoke, failedStart.body.jobId);
  assert.equal(failed.body.status, "failed");
  assert.equal(failed.body.error.code, "format_invalid");
  assert.equal(host.models.calls.chatComplete, 2);

  const failedReplay = await startOpening(host.invoke, campaignId, "req-first");
  assert.equal(failedReplay.status, 200);
  assert.equal(failedReplay.body.status, "failed");
  assert.equal(failedReplay.body.jobId, failedStart.body.jobId);
  assert.equal(host.models.calls.chatComplete, 2);

  const retry = await startOpening(host.invoke, campaignId, "req-fresh");
  assert.equal(retry.status, 202);
  const committed = await waitForOpeningJob(host.invoke, retry.body.jobId);
  assert.equal(committed.body.status, "committed");
  assert.equal(host.models.calls.chatComplete, 3);
  const progress = host.documents.peek(progressIdFor(campaignId)).data;
  assert.equal(progress.headTurnId, retry.body.turnId);
  assert.equal(progress.nodes.length, 1);
  assert.equal(progress.inflight, null);
  assert.deepEqual(progress.interrupted, []);
});

test("cancel while running clears inflight, removes no Turn, and ignores a late reply", async (t) => {
  let resolveFirst;
  const firstPending = new Promise((resolve) => {
    resolveFirst = resolve;
  });
  let calls = 0;
  const host = finishHost(
    t,
    await setup({
      "conn-1": {
        chat: () => {
          calls += 1;
          if (calls === 1) return firstPending;
          return { content: defaultProbeResponse(), finishReason: "stop" };
        },
      },
    }),
  );
  const created = await createCampaign(host.invoke);
  const campaignId = created.campaign.id;
  const started = await startOpening(host.invoke, campaignId, "req-cancel");
  assert.equal(started.status, 202);
  const deadline = Date.now() + 500;
  while (host.models.calls.chatComplete < 1 && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
  assert.equal(host.models.calls.chatComplete, 1);
  assert.equal(host.documents.peek(progressIdFor(campaignId)).data.inflight.requestId, "req-cancel");

  const cancelResponse = await host.invoke("POST", `/jobs/${started.body.jobId}/cancel`);
  assert.equal(cancelResponse.status, 200);
  assert.equal(cancelResponse.body.status, "cancelled");
  assert.equal(cancelResponse.body.error.code, "cancelled");
  assert.equal(cancelResponse.body.turnId, undefined);
  const progressAfterCancel = host.documents.peek(progressIdFor(campaignId)).data;
  assert.equal(progressAfterCancel.inflight, null);
  assert.equal(progressAfterCancel.nodes.length, 0);
  assert.equal(progressAfterCancel.headTurnId, null);
  assert.equal(recordsOfKind(host.documents, "turn").length, 0);

  resolveFirst({ content: defaultProbeResponse(), finishReason: "stop" });
  await new Promise((resolve) => setTimeout(resolve, 30));
  const later = await host.invoke("GET", `/jobs/${started.body.jobId}`);
  assert.equal(later.body.status, "cancelled");
  assert.equal(later.body.turnId, undefined);
  assert.equal(recordsOfKind(host.documents, "turn").length, 0);
  assert.equal(
    JSON.stringify(host.documents.peek(progressIdFor(campaignId)).data),
    JSON.stringify(progressAfterCancel),
  );
  assert.equal(host.models.calls.chatComplete, 1);

  const retry = await startOpening(host.invoke, campaignId, "req-after-cancel");
  assert.equal(retry.status, 202);
  const committed = await waitForOpeningJob(host.invoke, retry.body.jobId);
  assert.equal(committed.body.status, "committed");
  assert.equal(committed.body.turnId, retry.body.turnId);
  assert.equal(host.documents.peek(progressIdFor(campaignId)).data.headTurnId, retry.body.turnId);
});

test("cancel during committing is refused and the commit completes", async (t) => {
  const host = finishHost(t, await setup());
  const created = await createCampaign(host.invoke);
  const campaignId = created.campaign.id;
  const progressId = progressIdFor(campaignId);
  let releaseGate;
  const gate = new Promise((resolve) => {
    releaseGate = resolve;
  });
  let reachedResolve;
  const reached = new Promise((resolve) => {
    reachedResolve = resolve;
  });
  let paused = false;
  host.documents.hooks.beforeUpdate = async (input) => {
    if (
      !paused &&
      input.id === progressId &&
      input.data.inflight === null &&
      Array.isArray(input.data.nodes) &&
      input.data.nodes.length === 1
    ) {
      paused = true;
      reachedResolve();
      await gate;
    }
  };

  const started = await startOpening(host.invoke, campaignId, "req-commit-race");
  assert.equal(started.status, 202);
  await withTimeout(reached, 1000, "commit publication pause");
  const jobWhileCommitting = await host.invoke("GET", `/jobs/${started.body.jobId}`);
  assert.equal(jobWhileCommitting.body.status, "committing");

  const refused = await host.invoke("POST", `/jobs/${started.body.jobId}/cancel`);
  assert.equal(refused.status, 200);
  assert.equal(refused.body.status, "committing");
  assert.equal(refused.body.error, undefined);

  releaseGate();
  const settled = await waitForOpeningJob(host.invoke, started.body.jobId);
  assert.equal(settled.body.status, "committed");
  assert.equal(settled.body.turnId, started.body.turnId);
  const progress = host.documents.peek(progressId).data;
  assert.equal(progress.headTurnId, started.body.turnId);
  assert.equal(progress.inflight, null);
  assert.ok(host.documents.peek(started.body.turnId));
});

test("publication failure removes the Turn and clears inflight while keeping the head", async (t) => {
  const host = finishHost(t, await setup());
  const created = await createCampaign(host.invoke);
  const campaignId = created.campaign.id;
  const progressId = progressIdFor(campaignId);
  host.documents.faults.add({
    op: "update",
    when: (input) =>
      input.id === progressId &&
      input.data.inflight === null &&
      Array.isArray(input.data.nodes) &&
      input.data.nodes.length === 1,
    mode: "null",
    times: 1,
  });

  const started = await startOpening(host.invoke, campaignId, "req-publish-fail");
  assert.equal(started.status, 202);
  const settled = await waitForOpeningJob(host.invoke, started.body.jobId);
  assert.equal(settled.body.status, "failed");
  assert.equal(settled.body.error.code, "publication_failed");
  assert.equal(recordsOfKind(host.documents, "turn").length, 0);
  assert.equal(
    callCount(host.documents, "create", (entry) => entry.kind === "turn"),
    1,
  );
  assert.equal(
    callCount(host.documents, "remove", (entry) => entry.id === started.body.turnId),
    1,
  );
  const progress = host.documents.peek(progressId).data;
  assert.equal(progress.headTurnId, null);
  assert.equal(progress.nodes.length, 0);
  assert.equal(progress.inflight, null);
});

test("a Turn create error after write removes the Turn and clears inflight", async (t) => {
  const host = finishHost(t, await setup());
  const created = await createCampaign(host.invoke);
  const campaignId = created.campaign.id;
  const progressId = progressIdFor(campaignId);
  host.documents.faults.add({
    op: "create",
    when: (input) => input.kind === "turn",
    mode: "error_after_write",
    times: 1,
  });

  const started = await startOpening(host.invoke, campaignId, "req-create-after-write");
  assert.equal(started.status, 202, JSON.stringify(started.body));
  const settled = await waitForOpeningJob(host.invoke, started.body.jobId);
  assert.equal(settled.body.status, "failed");
  assert.equal(settled.body.error.code, "publication_failed");
  assert.equal(
    callCount(host.documents, "create", (entry) => entry.kind === "turn"),
    1,
  );
  assert.equal(
    callCount(host.documents, "remove", (entry) => entry.id === started.body.turnId),
    1,
    "cleanup removes the stored Turn by known id",
  );
  assert.equal(host.documents.peek(started.body.turnId), null, "stored Turn is removed");
  assert.equal(recordsOfKind(host.documents, "turn").length, 0);
  const progress = host.documents.peek(progressId).data;
  assert.equal(progress.headTurnId, null, "head is unchanged");
  assert.equal(progress.nodes.length, 0);
  assert.equal(progress.inflight, null, "inflight is cleared");
  assert.deepEqual(progress.interrupted, []);
});

test("an inflight-clear failure is recovered at the next admission", async (t) => {
  let calls = 0;
  const host = finishHost(
    t,
    await setup({
      "conn-1": {
        chat: () => {
          calls += 1;
          if (calls <= 2) return { content: "not json", finishReason: "stop" };
          return { content: defaultProbeResponse(), finishReason: "stop" };
        },
      },
    }),
  );
  const created = await createCampaign(host.invoke);
  const campaignId = created.campaign.id;
  const progressId = progressIdFor(campaignId);
  host.documents.faults.add({
    op: "update",
    when: (input) =>
      input.id === progressId &&
      input.data.inflight === null &&
      Array.isArray(input.data.nodes) &&
      input.data.nodes.length === 0,
    mode: "null",
    times: 2,
  });

  const started = await startOpening(host.invoke, campaignId, "req-clear-fail");
  const failed = await waitForOpeningJob(host.invoke, started.body.jobId);
  assert.equal(failed.body.status, "failed");
  assert.equal(failed.body.error.code, "format_invalid");
  assert.equal(host.models.calls.chatComplete, 2);
  const stuck = host.documents.peek(progressId).data;
  assert.equal(stuck.inflight.requestId, "req-clear-fail");

  const next = await startOpening(host.invoke, campaignId, "req-next");
  assert.equal(next.status, 202, JSON.stringify(next.body));
  const committed = await waitForOpeningJob(host.invoke, next.body.jobId);
  assert.equal(committed.body.status, "committed");
  assert.equal(host.models.calls.chatComplete, 3);
  const progress = host.documents.peek(progressId).data;
  assert.equal(progress.inflight, null);
  assert.equal(progress.headTurnId, next.body.turnId);
  assert.equal(progress.nodes.length, 1);
  assert.deepEqual(progress.interrupted, [
    { requestId: "req-clear-fail", requestHash: OPENING_HASH, at: progress.interrupted[0].at },
  ]);
  const replayOldInMemory = await startOpening(host.invoke, campaignId, "req-clear-fail");
  assert.equal(replayOldInMemory.status, 200);
  assert.equal(replayOldInMemory.body.status, "failed");
  assert.equal(host.models.calls.chatComplete, 3);

  const models2 = createFakeLanguageModels({ "conn-1": {} });
  const logger2 = createFakeLogger();
  const service2 = createTavolaService({
    documents: host.documents.store,
    languageModels: models2.host,
    logger: logger2.logger,
  });
  t.after(() => service2.dispose());
  const app2 = createFakeApp();
  registerTavolaRoutes(app2.app, service2);
  const replayOldRestart = await app2.invoke(
    "POST",
    `/campaigns/${campaignId}/opening`,
    openingBody("req-clear-fail"),
  );
  assert.equal(replayOldRestart.status, 409);
  assert.equal(replayOldRestart.body.error, "interrupted");
  assert.equal(models2.calls.chatComplete, 0);
});

test("stale inflight on a fresh service instance becomes interrupted and removes the known Turn", async (t) => {
  const host = finishHost(t, await setup());
  await seedDocument(host.documents, {
    id: CAMPAIGN_ID,
    kind: "campaign",
    name: "Flooded City",
    data: v2Document(),
  });
  await seedDocument(host.documents, {
    id: TURN_ID,
    kind: "turn",
    data: { placeholder: true },
  });
  const priorInterrupted = Array.from({ length: 16 }, (_, index) => ({
    requestId: `old-${index}`,
    requestHash: OPENING_HASH,
    at: NOW,
  }));
  await seedDocument(host.documents, {
    id: progressIdFor(CAMPAIGN_ID),
    kind: "progress",
    data: progressDocument({
      inflight: {
        requestId: "req-stale",
        requestHash: OPENING_HASH,
        turnId: TURN_ID,
        kind: "opening",
        parentId: null,
        guardHeadTurnId: null,
        regenerateTargetId: null,
        startedAt: NOW,
      },
      interrupted: priorInterrupted,
    }),
  });

  const detail = await host.invoke("GET", `/campaigns/${CAMPAIGN_ID}`);
  assert.equal(detail.status, 200);
  assert.equal(detail.body.state, "draft");
  assert.equal(detail.body.progress.headTurnId, null);
  assert.equal(detail.body.progress.nodeCount, 0);
  const progress = host.documents.peek(progressIdFor(CAMPAIGN_ID)).data;
  assert.equal(progress.inflight, null);
  assert.equal(progress.interrupted.length, 16);
  assert.equal(progress.interrupted[0].requestId, "old-1");
  assert.deepEqual(progress.interrupted[15], {
    requestId: "req-stale",
    requestHash: OPENING_HASH,
    at: progress.interrupted[15].at,
  });
  assert.equal(host.documents.peek(TURN_ID), null);

  const replay = await startOpening(host.invoke, CAMPAIGN_ID, "req-stale");
  assert.equal(replay.status, 409);
  assert.equal(replay.body.error, "interrupted");
  assert.equal(host.models.calls.chatComplete, 0);

  const freshStarted = await startOpening(host.invoke, CAMPAIGN_ID, "req-fresh-root");
  assert.equal(freshStarted.status, 202);
  const committed = await waitForOpeningJob(host.invoke, freshStarted.body.jobId);
  assert.equal(committed.body.status, "committed");
});

test("missing head body marks the node lost and never selects a dangling head", async (t) => {
  const host = finishHost(t, await setup());
  await seedDocument(host.documents, {
    id: CAMPAIGN_ID,
    kind: "campaign",
    name: "Flooded City",
    data: v2Document(),
  });
  await seedDocument(host.documents, {
    id: progressIdFor(CAMPAIGN_ID),
    kind: "progress",
    data: progressDocument({
      headTurnId: TURN_ID,
      nodes: [
        {
          turnId: TURN_ID,
          parentId: null,
          kind: "opening",
          requestId: "req-old",
          requestHash: OPENING_HASH,
          versionKey: "0123456789abcdef0123456789abcdef",
          storyPoint: 1,
          recap: "Old recap",
          createdAt: NOW,
          schemaVersion: 1,
          rulesVersion: 1,
        },
      ],
    }),
  });

  const detail = await host.invoke("GET", `/campaigns/${CAMPAIGN_ID}`);
  assert.equal(detail.status, 200);
  assert.equal(detail.body.state, "active");
  assert.equal(detail.body.progress.headTurnId, null);
  assert.equal(detail.body.progress.nodeCount, 1);
  assert.equal(detail.body.headTurn, null);
  assert.ok(detail.body.progress.turnLost);
  assert.deepEqual(detail.body.progress.turnLost.lostTurnIds, [TURN_ID]);
  const progress = host.documents.peek(progressIdFor(CAMPAIGN_ID)).data;
  assert.equal(progress.headTurnId, null);
  assert.equal(progress.nodes[0].lost, true);
  assert.deepEqual(progress.turnLost.lostTurnIds, [TURN_ID]);

  const oldTurn = await host.invoke("GET", `/campaigns/${CAMPAIGN_ID}/turns/${TURN_ID}`);
  assert.equal(oldTurn.status, 404);

  const started = await startOpening(host.invoke, CAMPAIGN_ID, "req-new-root");
  assert.equal(started.status, 202, JSON.stringify(started.body));
  const committed = await waitForOpeningJob(host.invoke, started.body.jobId);
  assert.equal(committed.body.status, "committed");
  const nextProgress = host.documents.peek(progressIdFor(CAMPAIGN_ID)).data;
  assert.equal(nextProgress.headTurnId, started.body.turnId);
  assert.notEqual(nextProgress.headTurnId, TURN_ID);
  assert.equal(nextProgress.nodes.length, 2);
  assert.equal(nextProgress.nodes[0].lost, true);
  assert.equal(nextProgress.nodes[1].turnId, started.body.turnId);
  assert.deepEqual(nextProgress.turnLost.lostTurnIds, [TURN_ID]);
});

test("settings and Connection PATCH during a running opening succeeds and the opening still commits", async (t) => {
  let resolveChat;
  const pending = new Promise((resolve) => {
    resolveChat = resolve;
  });
  const host = finishHost(t, await setup({ "conn-1": { chat: () => pending }, "conn-2": {} }));
  const created = await createCampaign(host.invoke);
  const campaignId = created.campaign.id;
  const started = await startOpening(host.invoke, campaignId, "req-settings");
  assert.equal(started.status, 202);
  const deadline = Date.now() + 500;
  while (host.models.calls.chatComplete < 1 && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
  assert.equal(host.models.calls.chatComplete, 1);

  const runningDetail = await host.invoke("GET", `/campaigns/${campaignId}`);
  assert.equal(runningDetail.status, 200);
  assert.equal(runningDetail.body.state, "running");
  assert.equal(runningDetail.body.progress.inflightJobId, started.body.jobId);
  const probeDuringOpening = await host.invoke("POST", `/campaigns/${campaignId}/probes`, {
    action: { kind: "do", text: "I wait." },
  });
  assert.equal(probeDuringOpening.status, 409);
  assert.equal(probeDuringOpening.body.error, "job_running");
  assert.equal(probeDuringOpening.body.jobId, started.body.jobId);

  const patch = await host.invoke("PATCH", `/campaigns/${campaignId}`, {
    expectedRevision: 1,
    tone: "grim horror",
    narratorConnectionId: "conn-2",
  });
  assert.equal(patch.status, 200, JSON.stringify(patch.body));
  assert.equal(patch.body.revision, 2);
  assert.equal(patch.body.campaign.tone, "grim horror");
  assert.equal(patch.body.campaign.narratorConnectionId, "conn-2");

  resolveChat({ content: defaultProbeResponse(), finishReason: "stop" });
  const settled = await waitForOpeningJob(host.invoke, started.body.jobId);
  assert.equal(settled.body.status, "committed");
  const progress = host.documents.peek(progressIdFor(campaignId)).data;
  assert.equal(progress.headTurnId, started.body.turnId);
  assert.equal(progress.inflight, null);
  assert.ok(host.documents.peek(started.body.turnId));
  const storedCampaign = host.documents.peek(campaignId).data;
  assert.equal(storedCampaign.tone, "grim horror");
  assert.equal(storedCampaign.narratorConnectionId, "conn-2");
  assert.equal(storedCampaign.seed, host.documents.peek(campaignId).data.seed);
  const firstPrompt = JSON.stringify(host.models.calls.chatInputs[0].messages);
  assert.ok(firstPrompt.includes("hopeful mystery"));
  assert.equal(firstPrompt.includes("grim horror"), false);
});

test("campaign invalid and unsupported documents stay visible as rows and details", async (t) => {
  const host = finishHost(t, await setup());
  const invalidId = "tavola:campaign:00000000-0000-4000-8000-000000000011";
  const unsupportedId = "tavola:campaign:00000000-0000-4000-8000-000000000012";
  await seedDocument(host.documents, {
    id: invalidId,
    kind: "campaign",
    name: "Broken",
    data: { schemaVersion: 2, id: invalidId, title: "" },
  });
  await seedDocument(host.documents, {
    id: unsupportedId,
    kind: "campaign",
    name: "Future",
    data: { schemaVersion: 3, id: unsupportedId, title: "Future" },
  });
  await seedDocument(host.documents, {
    id: CAMPAIGN_ID,
    kind: "campaign",
    name: "Flooded City",
    data: v2Document(),
  });

  const list = await host.invoke("GET", "/campaigns");
  assert.equal(list.status, 200);
  const byId = new Map(list.body.campaigns.map((row) => [row.id, row]));
  assert.equal(byId.get(invalidId).state, "invalid");
  assert.equal(byId.get(unsupportedId).state, "unsupported");
  assert.equal(byId.get(CAMPAIGN_ID).state, "draft");

  const invalidDetail = await host.invoke("GET", `/campaigns/${invalidId}`);
  assert.equal(invalidDetail.status, 200);
  assert.equal(invalidDetail.body.state, "invalid");
  assert.equal(invalidDetail.body.campaign, null);
  const unsupportedDetail = await host.invoke("GET", `/campaigns/${unsupportedId}`);
  assert.equal(unsupportedDetail.status, 200);
  assert.equal(unsupportedDetail.body.state, "unsupported");
  assert.equal(unsupportedDetail.body.campaign, null);
});

test("opening validation and connection errors fail before document writes", async (t) => {
  const host = finishHost(
    t,
    await setup({ "conn-disabled": { resolveError: "This connection is disabled." } }),
  );
  const detached = await createCampaign(host.invoke, { narratorConnectionId: null });
  const detachedId = detached.campaign.id;
  host.documents.resetCalls();
  const missingConnection = await startOpening(host.invoke, detachedId, "req-no-conn");
  assert.equal(missingConnection.status, 400);
  assert.equal(missingConnection.body.error, "connection_missing");
  assert.equal(host.documents.peek(progressIdFor(detachedId)), null);
  assert.deepEqual(writeCounts(host.documents), { create: 0, update: 0, remove: 0 });
  assert.equal(host.models.calls.chatComplete, 0);

  const setDisabled = await host.invoke("PATCH", `/campaigns/${detachedId}`, {
    expectedRevision: 1,
    narratorConnectionId: "conn-disabled",
  });
  assert.equal(setDisabled.status, 200);
  const disabled = await startOpening(host.invoke, detachedId, "req-disabled");
  assert.equal(disabled.status, 409);
  assert.equal(disabled.body.error, "connection_unavailable");
  assert.equal(host.documents.peek(progressIdFor(detachedId)), null);
  assert.equal(host.models.calls.chatComplete, 0);

  const created = await createCampaign(host.invoke);
  const campaignId = created.campaign.id;
  const writesBefore = writeCounts(host.documents);
  const badRequestId = await host.invoke("POST", `/campaigns/${campaignId}/opening`, openingBody("bad id!"));
  assert.equal(badRequestId.status, 400);
  const badHead = await host.invoke("POST", `/campaigns/${campaignId}/opening`, {
    requestId: "req-bad-head",
    expectedHeadRequestId: "tavola:turn:00000000-0000-4000-8000-000000000002",
  });
  assert.equal(badHead.status, 400);
  const unknownKey = await host.invoke(
    "POST",
    `/campaigns/${campaignId}/opening`,
    openingBody("req-unknown", { extra: true }),
  );
  assert.equal(unknownKey.status, 400);
  const huge = await host.invoke(
    "POST",
    `/campaigns/${campaignId}/opening`,
    openingBody("req-huge", { pad: "x".repeat(20000) }),
  );
  assert.equal(huge.status, 413);
  assert.equal(huge.body.error, "body_too_large");
  assert.deepEqual(writeCounts(host.documents), writesBefore);
  assert.equal(host.models.calls.chatComplete, 0);
});

test("publication update error after write is treated as committed", async (t) => {
  const host = finishHost(t, await setup());
  const created = await createCampaign(host.invoke);
  const campaignId = created.campaign.id;
  const progressId = progressIdFor(campaignId);
  host.documents.faults.add({
    op: "update",
    when: (input) =>
      input.id === progressId &&
      input.data.inflight === null &&
      Array.isArray(input.data.nodes) &&
      input.data.nodes.length === 1,
    mode: "error_after_write",
    times: 1,
  });

  const started = await startOpening(host.invoke, campaignId, "req-error-after-write");
  assert.equal(started.status, 202);
  const settled = await waitForOpeningJob(host.invoke, started.body.jobId);
  assert.equal(settled.body.status, "committed");
  assert.equal(settled.body.turnId, started.body.turnId);
  const progress = host.documents.peek(progressId).data;
  assert.equal(progress.headTurnId, started.body.turnId);
  assert.equal(progress.nodes.length, 1);
  assert.equal(progress.nodes[0].turnId, started.body.turnId);
  assert.equal(progress.inflight, null);
  assert.ok(host.documents.peek(started.body.turnId));
  assert.equal(
    callCount(host.documents, "remove", (entry) => entry.id === started.body.turnId),
    0,
  );
});

test("publication re-read failure keeps the Turn and leaves inflight for recovery", async (t) => {
  const host = finishHost(t, await setup());
  const created = await createCampaign(host.invoke);
  const campaignId = created.campaign.id;
  const progressId = progressIdFor(campaignId);
  let armed = false;
  host.documents.hooks.beforeUpdate = async (input) => {
    if (
      !armed &&
      input.id === progressId &&
      input.data.inflight === null &&
      Array.isArray(input.data.nodes) &&
      input.data.nodes.length === 1
    ) {
      armed = true;
      host.documents.faults.add({
        op: "getById",
        when: (getInput, current) =>
          getInput.id === progressId && current?.data?.inflight?.requestId === "req-reread-fail",
        mode: "error",
        times: 1,
      });
    }
  };
  host.documents.faults.add({
    op: "update",
    when: (input) =>
      input.id === progressId &&
      input.data.inflight === null &&
      Array.isArray(input.data.nodes) &&
      input.data.nodes.length === 1,
    mode: "error",
    times: 1,
  });

  const started = await startOpening(host.invoke, campaignId, "req-reread-fail");
  assert.equal(started.status, 202);
  const settled = await waitForOpeningJob(host.invoke, started.body.jobId);
  assert.equal(settled.body.status, "failed");
  assert.equal(settled.body.error.code, "publication_unverified");
  assert.ok(host.documents.peek(started.body.turnId), "Turn is kept when Progress cannot be verified");
  const during = host.documents.peek(progressId).data;
  assert.equal(during.inflight.requestId, "req-reread-fail");
  assert.equal(during.nodes.length, 0);
  assert.equal(during.headTurnId, null);

  const detail = await host.invoke("GET", `/campaigns/${campaignId}`);
  assert.equal(detail.status, 200);
  const after = host.documents.peek(progressId).data;
  assert.equal(after.inflight, null);
  assert.equal(after.nodes.length, 0);
  assert.deepEqual(
    after.interrupted.map((entry) => entry.requestId),
    ["req-reread-fail"],
  );
  assert.equal(host.documents.peek(started.body.turnId), null);
});

test("a durable committed Progress node wins over a failed publication job on replay", async (t) => {
  const host = finishHost(t, await setup());
  const created = await createCampaign(host.invoke);
  const campaignId = created.campaign.id;
  const progressId = progressIdFor(campaignId);
  const requestId = "req-durable-wins";
  let armed = false;
  host.documents.hooks.beforeUpdate = async (input) => {
    if (
      !armed &&
      input.id === progressId &&
      input.data.inflight === null &&
      Array.isArray(input.data.nodes) &&
      input.data.nodes.length === 1
    ) {
      armed = true;
      host.documents.faults.add({
        op: "getById",
        when: (getInput, current) =>
          getInput.id === progressId &&
          Array.isArray(current?.data?.nodes) &&
          current.data.nodes.some((node) => node.requestId === requestId),
        mode: "error",
        times: 1,
      });
    }
  };
  host.documents.faults.add({
    op: "update",
    when: (input) =>
      input.id === progressId &&
      input.data.inflight === null &&
      Array.isArray(input.data.nodes) &&
      input.data.nodes.length === 1,
    mode: "error_after_write",
    times: 1,
  });

  const started = await startOpening(host.invoke, campaignId, requestId);
  assert.equal(started.status, 202, JSON.stringify(started.body));
  const { jobId, turnId } = started.body;
  const settled = await waitForOpeningJob(host.invoke, jobId);
  assert.equal(settled.body.status, "failed");
  assert.equal(settled.body.error.code, "publication_unverified");
  assert.equal(host.models.calls.chatComplete, 1);

  const progressAfterWrite = host.documents.peek(progressId).data;
  assert.equal(progressAfterWrite.headTurnId, turnId);
  assert.equal(progressAfterWrite.nodes.length, 1);
  assert.equal(progressAfterWrite.nodes[0].turnId, turnId);
  assert.equal(progressAfterWrite.nodes[0].requestId, requestId);
  assert.equal(progressAfterWrite.inflight, null);
  assert.ok(host.documents.peek(turnId), "Turn document is kept when the Progress write may have landed");
  assert.equal(
    callCount(host.documents, "remove", (entry) => entry.id === turnId),
    0,
    "ambiguous publication never removes the Turn",
  );

  const replay = await startOpening(host.invoke, campaignId, requestId);
  assert.equal(replay.status, 200, JSON.stringify(replay.body));
  assert.deepEqual(replay.body, { status: "committed", turnId });
  assertPublicResponse(replay.body, "replay committed");
  assert.equal(host.models.calls.chatComplete, 1, "replay makes no model call");
  assert.ok(host.documents.peek(turnId), "Turn document still exists after replay");
  const progressAfterReplay = host.documents.peek(progressId).data;
  assert.equal(progressAfterReplay.headTurnId, turnId);
  assert.equal(progressAfterReplay.nodes.length, 1);
  assert.equal(JSON.stringify(progressAfterReplay), JSON.stringify(progressAfterWrite));
});

test("a publication that lost its inflight marker adds no node and removes the Turn", async (t) => {
  const host = finishHost(t, await setup());
  const created = await createCampaign(host.invoke);
  const campaignId = created.campaign.id;
  const progressId = progressIdFor(campaignId);
  let releaseGate;
  const gate = new Promise((resolve) => {
    releaseGate = resolve;
  });
  let reachedResolve;
  const reached = new Promise((resolve) => {
    reachedResolve = resolve;
  });
  let paused = false;
  host.documents.hooks.beforeCreate = async (input) => {
    if (!paused && input.kind === "turn") {
      paused = true;
      reachedResolve();
      await gate;
    }
  };

  const started = await startOpening(host.invoke, campaignId, "req-owner");
  assert.equal(started.status, 202);
  await withTimeout(reached, 1000, "paused Turn create");
  const committing = await host.invoke("GET", `/jobs/${started.body.jobId}`);
  assert.equal(committing.body.status, "committing");

  host.service.dispose();
  const modelsB = createFakeLanguageModels({ "conn-1": {} });
  const loggerB = createFakeLogger();
  const serviceB = createTavolaService({
    documents: host.documents.store,
    languageModels: modelsB.host,
    logger: loggerB.logger,
  });
  t.after(() => serviceB.dispose());
  const appB = createFakeApp();
  registerTavolaRoutes(appB.app, serviceB);
  const detail = await appB.invoke("GET", `/campaigns/${campaignId}`);
  assert.equal(detail.status, 200);
  const recovered = host.documents.peek(progressId).data;
  assert.equal(recovered.inflight, null);
  assert.equal(recovered.headTurnId, null);
  assert.equal(recovered.nodes.length, 0);
  assert.deepEqual(
    recovered.interrupted.map((entry) => entry.requestId),
    ["req-owner"],
  );

  releaseGate();
  await waitForCondition(
    () =>
      host.documents.peek(started.body.turnId) === null &&
      callCount(host.documents, "remove", (entry) => entry.id === started.body.turnId) >= 1,
    "Turn removal after ownership loss",
  );
  const finalProgress = host.documents.peek(progressId).data;
  assert.equal(finalProgress.headTurnId, null);
  assert.equal(finalProgress.nodes.length, 0);
  assert.equal(finalProgress.inflight, null);
  assert.deepEqual(
    finalProgress.interrupted.map((entry) => entry.requestId),
    ["req-owner"],
  );
});

test("incomplete opening first pass is not strict compliant and triggers one repair", async (t) => {
  let calls = 0;
  const incomplete = JSON.parse(defaultProbeResponse());
  incomplete.changes.pressures = [];
  const host = finishHost(
    t,
    await setup({
      "conn-1": {
        chat: () => {
          calls += 1;
          return {
            content: calls === 1 ? JSON.stringify(incomplete) : defaultProbeResponse(),
            finishReason: "stop",
          };
        },
      },
    }),
  );
  const created = await createCampaign(host.invoke);
  const first = await host.invoke("POST", `/campaigns/${created.campaign.id}/probes`, {
    action: { kind: "do", text: "I wait." },
  });
  assert.equal(first.status, 202);
  const settled = await waitForJob(host.invoke, first.body.jobId);
  assert.equal(settled.body.status, "succeeded");
  assert.equal(settled.body.metrics.schemaValidFirstPass, true);
  assert.equal(settled.body.metrics.strictCompliantFirstPass, false);
  assert.equal(settled.body.metrics.repairAttempted, true);
  assert.equal(settled.body.metrics.repairSucceeded, true);
  assert.equal(settled.body.metrics.strictCompliantFinal, true);
  assert.equal(host.models.calls.chatComplete, 2);
  assert.ok(JSON.stringify(host.models.calls.chatInputs[1].messages).includes("no_active_pressure"));

  const failingHost = finishHost(
    t,
    await setup({
      "conn-1": { chat: () => ({ content: JSON.stringify(incomplete), finishReason: "stop" }) },
    }),
  );
  const failedCampaign = await createCampaign(failingHost.invoke);
  const failedStart = await failingHost.invoke("POST", `/campaigns/${failedCampaign.campaign.id}/probes`, {
    action: { kind: "do", text: "I wait." },
  });
  const failed = await waitForJob(failingHost.invoke, failedStart.body.jobId);
  assert.equal(failed.body.status, "failed");
  assert.equal(failed.body.error.code, "semantic_invalid");
  assert.equal(failed.body.metrics.strictCompliantFirstPass, false);
  assert.equal(failed.body.metrics.repairAttempted, true);
  assert.equal(failed.body.metrics.repairSucceeded, false);
  assert.equal(failed.body.metrics.strictCompliantFinal, false);
  assert.ok(
    failed.body.metrics.semanticErrorCodes.some(
      (entry) =>
        entry.code === "no_active_pressure" && entry.effect === "response_failed" && entry.itemKind === null,
    ),
  );
});

test("publication failure cleanup survives a Turn lookup error", async (t) => {
  const host = finishHost(t, await setup());
  const created = await createCampaign(host.invoke);
  const campaignId = created.campaign.id;
  const progressId = progressIdFor(campaignId);
  let turnId = null;
  host.documents.hooks.beforeCreate = async (input) => {
    if (input.kind === "turn" && turnId === null) {
      turnId = input.id;
      host.documents.faults.add({
        op: "getById",
        when: (getInput) => getInput.id === turnId,
        mode: "error",
        times: 1,
      });
    }
  };
  host.documents.faults.add({
    op: "update",
    when: (input) =>
      input.id === progressId &&
      input.data.inflight === null &&
      Array.isArray(input.data.nodes) &&
      input.data.nodes.length === 1,
    mode: "null",
    times: 1,
  });

  const started = await startOpening(host.invoke, campaignId, "req-cleanup-error");
  assert.equal(started.status, 202);
  const settled = await waitForOpeningJob(host.invoke, started.body.jobId);
  assert.equal(settled.body.status, "failed");
  assert.equal(settled.body.error.code, "publication_failed");
  const progress = host.documents.peek(progressId).data;
  assert.equal(progress.inflight, null);
  assert.equal(progress.nodes.length, 0);
  assert.equal(progress.headTurnId, null);
  assert.ok(host.documents.peek(started.body.turnId));
});

test("failure marks the job before the inflight clear so cancel cannot flip it", async (t) => {
  const host = finishHost(
    t,
    await setup({
      "conn-1": { chat: () => ({ content: "not json", finishReason: "stop" }) },
    }),
  );
  const created = await createCampaign(host.invoke);
  const campaignId = created.campaign.id;
  const progressId = progressIdFor(campaignId);
  let releaseGate;
  const gate = new Promise((resolve) => {
    releaseGate = resolve;
  });
  let reachedResolve;
  const reached = new Promise((resolve) => {
    reachedResolve = resolve;
  });
  let paused = false;
  host.documents.hooks.beforeUpdate = async (input) => {
    if (
      !paused &&
      input.id === progressId &&
      input.data.inflight === null &&
      Array.isArray(input.data.nodes) &&
      input.data.nodes.length === 0
    ) {
      paused = true;
      reachedResolve();
      await gate;
    }
  };

  const started = await startOpening(host.invoke, campaignId, "req-fail-order");
  assert.equal(started.status, 202);
  await withTimeout(reached, 1000, "paused inflight clear");
  const failedJob = await host.invoke("GET", `/jobs/${started.body.jobId}`);
  assert.equal(failedJob.body.status, "failed");
  assert.equal(failedJob.body.error.code, "format_invalid");
  const cancelAttempt = await host.invoke("POST", `/jobs/${started.body.jobId}/cancel`);
  assert.equal(cancelAttempt.status, 200);
  assert.equal(cancelAttempt.body.status, "failed");
  assert.equal(cancelAttempt.body.error.code, "format_invalid");
  releaseGate();
  await waitForCondition(
    () => host.documents.peek(progressId).data.inflight === null,
    "inflight clear after failure",
  );
  const finalJob = await host.invoke("GET", `/jobs/${started.body.jobId}`);
  assert.equal(finalJob.body.status, "failed");
});

test("a head Turn body that fails validation stays head and reports invalid state", async (t) => {
  const host = finishHost(t, await setup());
  await seedDocument(host.documents, {
    id: CAMPAIGN_ID,
    kind: "campaign",
    name: "Flooded City",
    data: v2Document(),
  });
  await seedDocument(host.documents, {
    id: TURN_ID,
    kind: "turn",
    data: { placeholder: true },
  });
  await seedDocument(host.documents, {
    id: progressIdFor(CAMPAIGN_ID),
    kind: "progress",
    data: progressDocument({
      headTurnId: TURN_ID,
      nodes: [progressNode(TURN_ID)],
    }),
  });

  const detail = await host.invoke("GET", `/campaigns/${CAMPAIGN_ID}`);
  assert.equal(detail.status, 200);
  assert.equal(detail.body.state, "invalid");
  assert.equal(detail.body.progress.headTurnId, TURN_ID);
  assert.equal(detail.body.progress.nodeCount, 1);
  assert.equal(detail.body.progress.turnLost, null);
  assert.equal(detail.body.headTurn, null);
  const stored = host.documents.peek(progressIdFor(CAMPAIGN_ID)).data;
  assert.equal(stored.headTurnId, TURN_ID);
  assert.equal(stored.nodes[0].lost, undefined);
  assert.equal(stored.turnLost, null);

  const list = await host.invoke("GET", "/campaigns");
  assert.equal(list.status, 200);
  assert.equal(list.body.campaigns[0].state, "invalid");
  assert.deepEqual(writeCounts(host.documents), { create: 0, update: 0, remove: 0 });
});

test("transient getById errors during stale recovery do not break list or admission", async (t) => {
  const host = finishHost(t, await setup());
  const otherCampaign = "tavola:campaign:00000000-0000-4000-8000-000000000021";
  const admissionCampaign = "tavola:campaign:00000000-0000-4000-8000-000000000022";
  const turnA = "tavola:turn:00000000-0000-4000-8000-000000000031";
  const turnOther = "tavola:turn:00000000-0000-4000-8000-000000000032";
  const turnAdmission = "tavola:turn:00000000-0000-4000-8000-000000000033";
  await seedDocument(host.documents, {
    id: CAMPAIGN_ID,
    kind: "campaign",
    name: "Flooded City",
    data: v2Document(),
  });
  await seedDocument(host.documents, {
    id: progressIdFor(CAMPAIGN_ID),
    kind: "progress",
    data: progressDocument({ inflight: progressInflight("req-stale-a", turnA) }),
  });
  await seedDocument(host.documents, {
    id: otherCampaign,
    kind: "campaign",
    name: "Other City",
    data: v2Document({ id: otherCampaign }),
  });
  await seedDocument(host.documents, {
    id: progressIdFor(otherCampaign),
    kind: "progress",
    data: progressDocument({
      campaignId: otherCampaign,
      inflight: progressInflight("req-stale-other", turnOther),
    }),
  });
  host.documents.faults.add({
    op: "getById",
    when: (input) => input.id === turnA || input.id === turnOther,
    mode: "error",
    times: 2,
  });

  const list = await host.invoke("GET", "/campaigns");
  assert.equal(list.status, 200);
  const rows = new Map(list.body.campaigns.map((row) => [row.id, row]));
  assert.equal(rows.get(CAMPAIGN_ID).state, "draft");
  assert.equal(rows.get(otherCampaign).state, "draft");
  const recoveredA = host.documents.peek(progressIdFor(CAMPAIGN_ID)).data;
  assert.equal(recoveredA.inflight, null);
  assert.deepEqual(
    recoveredA.interrupted.map((entry) => entry.requestId),
    ["req-stale-a"],
  );

  await seedDocument(host.documents, {
    id: admissionCampaign,
    kind: "campaign",
    name: "Admission City",
    data: v2Document({ id: admissionCampaign }),
  });
  await seedDocument(host.documents, {
    id: progressIdFor(admissionCampaign),
    kind: "progress",
    data: progressDocument({
      campaignId: admissionCampaign,
      inflight: progressInflight("req-stale-admission", turnAdmission),
    }),
  });
  host.documents.faults.add({
    op: "getById",
    when: (input) => input.id === turnAdmission,
    mode: "error",
    times: 1,
  });

  const started = await startOpening(host.invoke, admissionCampaign, "req-after-transient");
  assert.equal(started.status, 202, JSON.stringify(started.body));
  const committed = await waitForOpeningJob(host.invoke, started.body.jobId);
  assert.equal(committed.body.status, "committed");
  const recoveredAdmission = host.documents.peek(progressIdFor(admissionCampaign)).data;
  assert.equal(recoveredAdmission.inflight, null);
  assert.equal(recoveredAdmission.headTurnId, started.body.turnId);
  assert.equal(recoveredAdmission.nodes.length, 1);
  assert.deepEqual(
    recoveredAdmission.interrupted.map((entry) => entry.requestId),
    ["req-stale-admission"],
  );
});

test("stale inflight does not remove a Turn that is already indexed", async (t) => {
  const host = finishHost(t, await setup());
  await seedDocument(host.documents, {
    id: CAMPAIGN_ID,
    kind: "campaign",
    name: "Flooded City",
    data: v2Document(),
  });
  await seedDocument(host.documents, {
    id: TURN_ID,
    kind: "turn",
    data: { placeholder: true },
  });
  await seedDocument(host.documents, {
    id: progressIdFor(CAMPAIGN_ID),
    kind: "progress",
    data: progressDocument({
      nodes: [progressNode(TURN_ID)],
      inflight: progressInflight("req-indexed", TURN_ID),
    }),
  });

  const detail = await host.invoke("GET", `/campaigns/${CAMPAIGN_ID}`);
  assert.equal(detail.status, 200);
  const progress = host.documents.peek(progressIdFor(CAMPAIGN_ID)).data;
  assert.equal(progress.inflight, null);
  assert.equal(progress.headTurnId, null);
  assert.equal(progress.nodes.length, 1);
  assert.equal(progress.nodes[0].lost, undefined);
  assert.deepEqual(
    progress.interrupted.map((entry) => entry.requestId),
    ["req-indexed"],
  );
  assert.notEqual(host.documents.peek(TURN_ID), null);
});

test("opening routes never list turn documents", () => {
  assert.deepEqual(turnListCalls, []);
});
