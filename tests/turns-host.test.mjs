import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { canonicalJson, canonicalJsonLength } from "../src/core/canonical.ts";
import { checkIdFor, rollCheck } from "../src/core/check.ts";
import { validateTurnDocument } from "../src/core/turn.ts";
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
const OPENING_TUPLE = {
  kind: "opening",
  parentRequestId: null,
  expectedHeadRequestId: null,
  regenerateTargetRequestId: null,
  action: null,
};
const OPENING_HASH = createHash("sha256").update(canonicalJson(OPENING_TUPLE), "utf8").digest("hex");

function hashTuple(tuple) {
  return createHash("sha256").update(canonicalJson(tuple), "utf8").digest("hex");
}

function expectedRngKey(seed, turnId) {
  return createHash("sha256").update(`${seed}|turn|${turnId}`, "utf8").digest("hex").slice(0, 32);
}

function progressIdFor(campaignId) {
  return campaignId.replace("tavola:campaign:", "tavola:progress:");
}

function actBody(requestId, expectedHeadRequestId, action) {
  return { requestId, expectedHeadRequestId, action };
}

function responseOk(parsed) {
  return { content: JSON.stringify(parsed), finishReason: "stop" };
}

function openingResponse(overrides = {}) {
  return { ...JSON.parse(defaultProbeResponse()), ...overrides };
}

function actResponse(overrides = {}) {
  return {
    beats: [{ kind: "narration", text: "The ferryman looks up." }],
    recap: "The ferryman answers.",
    choices: [{ kind: "say", text: "Ask about the locks." }],
    changes: { npcs: [], quests: [], facts: [], pressures: [] },
    ...overrides,
  };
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

async function openCampaign(invoke, campaignId, requestId = "req-open") {
  const started = await invoke("POST", `/campaigns/${campaignId}/opening`, {
    requestId,
    expectedHeadRequestId: null,
  });
  assert.equal(started.status, 202, JSON.stringify(started.body));
  const settled = await waitForOpeningJob(invoke, started.body.jobId);
  assert.equal(settled.body.status, "committed", JSON.stringify(settled.body));
  return { jobId: started.body.jobId, turnId: started.body.turnId, requestId };
}

async function startAct(invoke, campaignId, requestId, expectedHeadRequestId, action) {
  return invoke("POST", `/campaigns/${campaignId}/turns`, actBody(requestId, expectedHeadRequestId, action));
}

async function commitAct(invoke, campaignId, requestId, expectedHeadRequestId, action) {
  const started = await startAct(invoke, campaignId, requestId, expectedHeadRequestId, action);
  assert.equal(started.status, 202, JSON.stringify(started.body));
  const settled = await waitForOpeningJob(invoke, started.body.jobId);
  assert.equal(settled.body.status, "committed", JSON.stringify(settled.body));
  return { jobId: started.body.jobId, turnId: started.body.turnId, requestId };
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

function assertNoHiddenKeys(body, label) {
  assert.deepEqual(hiddenKeyPaths(body), [], `${label}: hidden internal keys in normal response`);
}

function finishHost(t, host) {
  t.after(() => host.cleanup());
  return host;
}

const CHECK_OFFER = Object.freeze({
  count: 2,
  sides: 6,
  successAt: 10,
  costAt: 7,
  stake: "Cross the river",
  onCost: "Lose the map",
  onMiss: "The warden sees you",
});

const RESULT_VIEW_KEYS = ["result", "dice", "total", "band"];

function sha256Hex(value) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function fixedUuidSequence() {
  let next = 0;
  return () => `00000000-0000-4000-8000-${String((next += 1)).padStart(12, "0")}`;
}

function resolvingBody(requestId, expectedHeadRequestId, checkId) {
  return { requestId, expectedHeadRequestId, checkId };
}

function startRoll(invoke, campaignId, requestId, expectedHeadRequestId, checkId) {
  return invoke(
    "POST",
    `/campaigns/${campaignId}/roll`,
    resolvingBody(requestId, expectedHeadRequestId, checkId),
  );
}

function startBackOff(invoke, campaignId, requestId, expectedHeadRequestId, checkId) {
  return invoke(
    "POST",
    `/campaigns/${campaignId}/back-off`,
    resolvingBody(requestId, expectedHeadRequestId, checkId),
  );
}

function resultKeyPaths(value, path = "") {
  const found = [];
  if (Array.isArray(value)) {
    value.forEach((entry, index) => {
      found.push(...resultKeyPaths(entry, `${path}[${index}]`));
    });
    return found;
  }
  if (value && typeof value === "object") {
    for (const key of Object.keys(value)) {
      const next = path ? `${path}.${key}` : key;
      if (RESULT_VIEW_KEYS.includes(key)) found.push(next);
      found.push(...resultKeyPaths(value[key], next));
    }
  }
  return found;
}

function assertNoResultKeys(body, label) {
  assert.deepEqual(resultKeyPaths(body), [], `${label}: hidden check result keys in public response`);
}

function tryCheckResponse(offer = CHECK_OFFER) {
  return responseOk(actResponse({ check: { ...offer } }));
}

// Shared budget helper: commits an opening and a Try with an offered check.
async function hostAtPendingCheck(t, options = {}) {
  const {
    offer = CHECK_OFFER,
    after = [],
    tryRequestId = "req-try",
    tryText = "Force the lock.",
    serviceOptions = {},
    tryOverrides = {},
  } = options;
  const responses = [
    () => ({ content: defaultProbeResponse(), finishReason: "stop" }),
    () => responseOk(actResponse({ check: { ...offer }, ...tryOverrides })),
    ...after,
  ];
  let index = 0;
  const host = finishHost(
    t,
    await setup(
      {
        "conn-1": {
          chat: (messages, callOptions) => {
            const entry = responses[Math.min(index, responses.length - 1)];
            index += 1;
            return typeof entry === "function" ? entry(messages, callOptions, index) : entry;
          },
        },
      },
      serviceOptions,
    ),
  );
  const created = await createCampaign(host.invoke);
  const campaignId = created.campaign.id;
  const opened = await openCampaign(host.invoke, campaignId, "req-open");
  const tried = await commitAct(host.invoke, campaignId, tryRequestId, "req-open", {
    kind: "try",
    text: tryText,
  });
  const tryTurn = host.documents.peek(tried.turnId).data;
  const pendingCheck = tryTurn.stateAfter.pendingCheck;
  assert.ok(pendingCheck, "helper must reach a pending check");
  return {
    host,
    campaignId,
    opened,
    tried,
    tryTurn,
    pendingCheck,
    seed: host.documents.peek(campaignId).data.seed,
  };
}

function bigSnapshot(storyPoint, rngKey, targetLength) {
  const snapshot = {
    schemaVersion: 1,
    rulesVersion: 1,
    storyPoint,
    rngKey,
    counters: { npc: 0, quest: 0, pressure: 0, fact: 0 },
    npcs: [],
    quests: [],
    pressures: [],
    facts: [],
    scene: { location: "The dock", presentIds: [] },
    pendingCheck: null,
    pendingMove: null,
    carriedEvents: [],
    causeLog: [],
  };
  let npcCount = 0;
  while (npcCount < 60 && canonicalJsonLength(snapshot) < targetLength - 2500) {
    npcCount += 1;
    snapshot.npcs.push({
      id: `npc:${npcCount}`,
      name: `N${npcCount}`.padEnd(80, "n"),
      role: "r".repeat(120),
      summary: "s".repeat(600),
      appearance: "a".repeat(600),
      speech: "p".repeat(200),
      want: "w".repeat(300),
      nextAction: "n".repeat(300),
      status: "active",
    });
  }
  snapshot.counters.npc = npcCount;
  let factCount = 0;
  while (factCount < 120 && canonicalJsonLength(snapshot) < targetLength) {
    factCount += 1;
    snapshot.facts.push({
      id: `fact:${factCount}`,
      text: "f".repeat(300),
      status: "active",
    });
  }
  snapshot.counters.fact = factCount;
  return snapshot;
}

function openingTurnDocument(id, campaignId, snapshot) {
  return {
    schemaVersion: 1,
    id,
    campaignId,
    parentId: null,
    kind: "opening",
    requestId: "req-fixture-open",
    requestHash: OPENING_HASH,
    request: OPENING_TUPLE,
    storyPoint: 1,
    rulesVersion: 1,
    response: {
      beats: [{ kind: "narration", text: "Fixture." }],
      recap: "Fixture recap.",
      choices: [],
    },
    roll: null,
    backOff: null,
    move: null,
    operations: { npcs: [], quests: [], facts: [], pressures: [] },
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
    stateAfter: snapshot,
    createdAt: NOW,
  };
}

function correctionTurnDocument(id, campaignId, parentId, snapshot, edits) {
  const request = {
    kind: "correction",
    parentRequestId: "req-fixture-open",
    expectedHeadRequestId: "req-fixture-open",
    regenerateTargetRequestId: null,
    edits,
  };
  return {
    schemaVersion: 1,
    id,
    campaignId,
    parentId,
    kind: "correction",
    requestId: "req-fixture-head",
    requestHash: hashTuple(request),
    request,
    storyPoint: snapshot.storyPoint,
    rulesVersion: 1,
    response: { beats: [], recap: "Base recap.", choices: [] },
    roll: null,
    backOff: null,
    move: null,
    operations: { npcs: [], quests: [], facts: [], pressures: [] },
    notices: [],
    model: null,
    stateAfter: snapshot,
    createdAt: NOW,
  };
}

test("act request tuple, hash, prompt, and committed Turn/Progress shape", async (t) => {
  let calls = 0;
  const act = actResponse({
    changes: {
      npcs: [
        {
          op: "create",
          ref: "new:npc:0",
          name: "Warden",
          role: "Gate official",
          want: "Keep the lock closed.",
          nextAction: "Patrol the east quay.",
        },
      ],
      quests: [],
      facts: [],
      pressures: [],
    },
  });
  const host = finishHost(
    t,
    await setup({
      "conn-1": {
        chat: () => {
          calls += 1;
          return calls === 1 ? { content: defaultProbeResponse(), finishReason: "stop" } : responseOk(act);
        },
      },
    }),
  );
  const created = await createCampaign(host.invoke);
  const campaignId = created.campaign.id;
  const seed = host.documents.peek(campaignId).data.seed;
  const opened = await openCampaign(host.invoke, campaignId, "req-open");
  host.documents.resetCalls();

  const started = await startAct(host.invoke, campaignId, "req-act-1", "req-open", {
    kind: "say",
    text: "  Hello there.  ",
  });
  assert.equal(started.status, 202, JSON.stringify(started.body));
  assert.deepEqual(Object.keys(started.body).sort(), ["jobId", "requestId", "turnId"]);
  const settled = await waitForOpeningJob(host.invoke, started.body.jobId);
  assert.equal(settled.body.status, "committed");
  const turnId = started.body.turnId;
  assert.equal(settled.body.turnId, turnId);

  const job = await host.invoke("GET", `/jobs/${started.body.jobId}`);
  assert.equal(job.body.kind, "act");
  assert.equal(job.body.turnId, turnId);
  assert.equal(job.body.requestId, "req-act-1");

  const tuple = {
    kind: "act",
    parentRequestId: "req-open",
    expectedHeadRequestId: "req-open",
    regenerateTargetRequestId: null,
    action: { kind: "say", text: "Hello there." },
  };
  const tupleHash = hashTuple(tuple);
  const turn = host.documents.peek(turnId).data;
  assert.equal(turn.kind, "act");
  assert.equal(turn.parentId, opened.turnId);
  assert.equal(turn.storyPoint, 2);
  assert.deepEqual(turn.request, tuple);
  assert.equal(turn.requestHash, tupleHash);
  assert.equal(turn.requestId, "req-act-1");
  assert.equal(turn.response.beats[0].text, "The ferryman looks up.");
  assert.equal(turn.model.modelName, "fake-model");
  const rngKey = expectedRngKey(seed, turnId);
  assert.equal(turn.stateAfter.rngKey, rngKey);
  assert.equal(turn.stateAfter.storyPoint, 2);

  const progress = host.documents.peek(progressIdFor(campaignId)).data;
  assert.equal(progress.headTurnId, turnId);
  assert.equal(progress.nodes.length, 2);
  const node = progress.nodes[1];
  assert.equal(node.turnId, turnId);
  assert.equal(node.parentId, opened.turnId);
  assert.equal(node.kind, "act");
  assert.equal(node.requestId, "req-act-1");
  assert.equal(node.requestHash, tupleHash);
  assert.equal(node.versionKey, rngKey);
  assert.equal(node.storyPoint, 2);
  assert.equal(node.recap, act.recap);
  assert.equal(progress.inflight, null);

  const promptText = JSON.stringify(host.models.calls.chatInputs[1].messages);
  assert.ok(promptText.includes("Flooded City"));
  assert.ok(promptText.includes("Hello there."));
  assert.ok(promptText.includes("River dock"));
  assert.ok(promptText.includes("Rain falls on the river city."), "opening beat is in recent turns");
  assert.ok(promptText.includes("(Opening)"));
  assert.equal(promptText.includes("req-act-1"), false);
  assert.equal(promptText.includes(seed), false);
  assert.equal(promptText.includes("conn-1"), false);

  const detail = await host.invoke("GET", `/campaigns/${campaignId}`);
  assert.equal(detail.body.progress.headRequestId, "req-act-1");
  assert.equal(detail.body.headTurn.action.kind, "say");
  assert.equal(detail.body.headTurn.action.text, "Hello there.");
  assert.equal(detail.body.headTurn.correction, null);
  assert.equal(detail.body.headTurn.kind, "act");
  assertNoHiddenKeys(detail.body, "act campaign detail");
  assert.equal(
    callCount(host.documents, "list", (entry) => entry.kind === "turn"),
    0,
  );
});

test("act replay returns the live job, the committed Turn after eviction and restart, without model calls", async (t) => {
  let clock = Date.parse("2026-12-15T00:00:00.000Z");
  let resolveChat;
  const pending = new Promise((resolve) => {
    resolveChat = resolve;
  });
  let count = 0;
  const host = finishHost(
    t,
    await setup(
      {
        "conn-1": {
          chat: () => {
            count += 1;
            if (count === 1) return { content: defaultProbeResponse(), finishReason: "stop" };
            return pending;
          },
        },
      },
      { now: () => new Date(clock).toISOString(), jobManagerOptions: { ttlMs: 1000, now: () => clock } },
    ),
  );
  const created = await createCampaign(host.invoke);
  const campaignId = created.campaign.id;
  await openCampaign(host.invoke, campaignId, "req-open");
  const action = { kind: "do", text: "I check the gate." };
  const started = await startAct(host.invoke, campaignId, "req-act-replay", "req-open", action);
  assert.equal(started.status, 202);
  await waitForCondition(() => count === 2, "pending act call");
  const replayLive = await startAct(host.invoke, campaignId, "req-act-replay", "req-open", action);
  assert.equal(replayLive.status, 202);
  assert.deepEqual(replayLive.body, {
    jobId: started.body.jobId,
    turnId: started.body.turnId,
    requestId: "req-act-replay",
  });
  assert.equal(count, 2);

  const otherRequest = await startAct(host.invoke, campaignId, "req-other", "req-open", action);
  assert.equal(otherRequest.status, 409);
  assert.equal(otherRequest.body.error, "job_running");

  resolveChat(responseOk(actResponse()));
  const settled = await waitForOpeningJob(host.invoke, started.body.jobId);
  assert.equal(settled.body.status, "committed");
  const turnId = started.body.turnId;

  const replayCommitted = await startAct(host.invoke, campaignId, "req-act-replay", "req-open", action);
  assert.equal(replayCommitted.status, 200);
  assert.deepEqual(replayCommitted.body, { status: "committed", turnId });
  assert.equal(count, 2);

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
  const replayRestart = await app2.invoke(
    "POST",
    `/campaigns/${campaignId}/turns`,
    actBody("req-act-replay", "req-open", action),
  );
  assert.equal(replayRestart.status, 200);
  assert.deepEqual(replayRestart.body, { status: "committed", turnId });
  assert.equal(models2.calls.chatComplete, 0);

  clock += 2000;
  const evicted = await host.invoke("GET", `/jobs/${started.body.jobId}`);
  assert.equal(evicted.status, 404);
  const replayEvicted = await startAct(host.invoke, campaignId, "req-act-replay", "req-open", action);
  assert.equal(replayEvicted.status, 200);
  assert.deepEqual(replayEvicted.body, { status: "committed", turnId });
  assert.equal(count, 2);
});

test("act request mismatch, draft refusal, and head conflict fail before model or writes", async (t) => {
  const host = finishHost(t, await setup());
  const created = await createCampaign(host.invoke);
  const campaignId = created.campaign.id;
  host.documents.resetCalls();
  const draft = await startAct(host.invoke, campaignId, "req-draft", "req-none", {
    kind: "say",
    text: "Hello.",
  });
  assert.equal(draft.status, 409);
  assert.equal(draft.body.error, "no_opening");
  assert.equal(host.models.calls.chatComplete, 0);
  assert.deepEqual(writeCounts(host.documents), { create: 0, update: 0, remove: 0 });

  await openCampaign(host.invoke, campaignId, "req-open");
  const modelCalls = host.models.calls.chatComplete;
  const writesBefore = writeCounts(host.documents);
  const stale = await startAct(host.invoke, campaignId, "req-stale", "req-wrong", {
    kind: "say",
    text: "Hello.",
  });
  assert.equal(stale.status, 409);
  assert.equal(stale.body.error, "head_conflict");
  assert.equal(stale.body.headRequestId, "req-open");
  assert.match(stale.body.headTurnId, /^tavola:turn:/);
  assert.equal(host.models.calls.chatComplete, modelCalls);
  assert.deepEqual(writeCounts(host.documents), writesBefore);

  const badBody = await host.invoke("POST", `/campaigns/${campaignId}/turns`, {
    requestId: "req-bad",
    expectedHeadRequestId: "req-open",
    action: { kind: "say", text: "   " },
  });
  assert.equal(badBody.status, 400);
  assert.equal(badBody.body.error, "invalid_input");

  const committed = await commitAct(host.invoke, campaignId, "req-act-mismatch", "req-open", {
    kind: "say",
    text: "Hello.",
  });
  const afterCommitCalls = host.models.calls.chatComplete;
  const mismatch = await startAct(host.invoke, campaignId, "req-act-mismatch", "req-open", {
    kind: "say",
    text: "Goodbye.",
  });
  assert.equal(mismatch.status, 409);
  assert.equal(mismatch.body.error, "request_mismatch");
  assert.equal(host.models.calls.chatComplete, afterCommitCalls);
  assert.equal(host.documents.peek(progressIdFor(campaignId)).data.headTurnId, committed.turnId);
});

test("two ordinary Acts produce complete parent and child snapshots", async (t) => {
  const responses = [
    { content: defaultProbeResponse(), finishReason: "stop" },
    responseOk(
      actResponse({
        beats: [{ kind: "narration", text: "The warden steps forward." }],
        recap: "The warden joins the watch.",
        changes: {
          npcs: [
            { op: "create", ref: "new:npc:0", name: "Warden", role: "Gate official" },
            { op: "update", id: "npc:1", changes: { summary: "Now trusts the player." } },
          ],
          quests: [
            {
              op: "create",
              ref: "new:quest:0",
              title: "Escort the warden",
              kind: "side",
              objective: "Guide the warden to the lock.",
              giver: "new:npc:0",
              involved: ["new:npc:0", "npc:1"],
              pressureId: "pressure:1",
            },
          ],
          facts: [{ op: "add", text: "The warden owes a favor." }],
          pressures: [
            {
              op: "create",
              ref: "new:pressure:0",
              name: "Not allowed",
              goal: "g",
              nextMove: "m",
              sign: "s",
              consequence: "c",
            },
          ],
        },
      }),
    ),
    responseOk(
      actResponse({
        beats: [{ kind: "dialogue", speaker: "Warden", text: "We move at dawn." }],
        recap: "The plan is set.",
        choices: [],
        changes: {
          npcs: [{ op: "update", id: "npc:2", changes: { nextAction: "Open the east gate." } }],
          quests: [{ op: "update", id: "quest:2", changes: { objective: "Reach the lock before dawn." } }],
          facts: [{ op: "add", text: "The east gate is watched.", about: "quest:2" }],
          pressures: [{ op: "update", id: "pressure:1", changes: { nextMove: "Send the guards." } }],
        },
      }),
    ),
  ];
  let index = 0;
  const host = finishHost(t, await setup({ "conn-1": { chat: () => responses[index++] } }));
  const created = await createCampaign(host.invoke);
  const campaignId = created.campaign.id;
  const seed = host.documents.peek(campaignId).data.seed;
  const opened = await openCampaign(host.invoke, campaignId, "req-open");

  const act1Action = { kind: "do", text: "I ask the warden to help." };
  const act1 = await commitAct(host.invoke, campaignId, "req-act-1", "req-open", act1Action);
  const turn1 = host.documents.peek(act1.turnId).data;
  const openTurn = host.documents.peek(opened.turnId).data;
  assert.equal(turn1.storyPoint, 2);
  assert.equal(turn1.stateAfter.storyPoint, 2);
  assert.equal(turn1.parentId, opened.turnId);
  assert.equal(turn1.stateAfter.rngKey, expectedRngKey(seed, act1.turnId));
  assert.notEqual(turn1.stateAfter.rngKey, openTurn.stateAfter.rngKey);
  assert.equal(turn1.stateAfter.npcs.length, 2);
  assert.equal(turn1.stateAfter.npcs[1].id, "npc:2");
  assert.equal(turn1.stateAfter.npcs[1].name, "Warden");
  assert.equal(turn1.stateAfter.npcs[0].summary, "Now trusts the player.");
  assert.equal(turn1.stateAfter.quests.length, 2);
  assert.equal(turn1.stateAfter.quests[1].id, "quest:2");
  assert.equal(turn1.stateAfter.quests[1].giverId, "npc:2");
  assert.deepEqual(turn1.stateAfter.quests[1].involvedIds, ["npc:2", "npc:1"]);
  assert.equal(turn1.stateAfter.quests[1].pressureId, "pressure:1");
  assert.equal(turn1.stateAfter.facts.length, 2);
  assert.equal(turn1.stateAfter.facts[1].id, "fact:2");
  assert.equal(turn1.stateAfter.pressures.length, 1, "act pressure create is rejected");
  assert.ok(
    turn1.notices.some(
      (entry) => entry.code === "operation_rejected" && entry.path === "changes.pressures[0]",
    ),
    "rejected operation notice is persisted in the Turn",
  );
  assert.equal(turn1.stateAfter.counters.npc, 2);
  assert.equal(turn1.stateAfter.counters.quest, 2);
  assert.equal(turn1.stateAfter.counters.fact, 2);

  const act2Action = { kind: "say", text: "We leave before sunrise." };
  const act2 = await commitAct(host.invoke, campaignId, "req-act-2", "req-act-1", act2Action);
  const turn2 = host.documents.peek(act2.turnId).data;
  assert.equal(turn2.storyPoint, 3);
  assert.equal(turn2.stateAfter.storyPoint, 3);
  assert.equal(turn2.parentId, act1.turnId);
  assert.equal(turn2.stateAfter.rngKey, expectedRngKey(seed, act2.turnId));
  assert.notEqual(turn2.stateAfter.rngKey, turn1.stateAfter.rngKey);
  assert.deepEqual(
    turn2.stateAfter.npcs.map((entry) => entry.id),
    ["npc:1", "npc:2"],
  );
  assert.equal(turn2.stateAfter.npcs[1].nextAction, "Open the east gate.");
  assert.equal(turn2.stateAfter.quests[1].objective, "Reach the lock before dawn.");
  assert.equal(turn2.stateAfter.facts[2].aboutId, "quest:2");
  assert.equal(turn2.stateAfter.pressures[0].nextMove, "Send the guards.");
  assert.equal(turn2.stateAfter.counters.npc, 2);

  const progress = host.documents.peek(progressIdFor(campaignId)).data;
  assert.deepEqual(
    progress.nodes.map((node) => [node.kind, node.storyPoint, node.parentId]),
    [
      ["opening", 1, null],
      ["act", 2, opened.turnId],
      ["act", 3, act1.turnId],
    ],
  );
  assert.equal(progress.nodes[1].versionKey, turn1.stateAfter.rngKey);
  assert.equal(progress.nodes[2].versionKey, turn2.stateAfter.rngKey);

  const detail = await host.invoke("GET", `/campaigns/${campaignId}`);
  assert.equal(detail.body.progress.headTurnId, act2.turnId);
  assert.equal(detail.body.progress.headRequestId, "req-act-2");
  assert.equal(detail.body.state, "active");
  const list = await host.invoke("GET", "/campaigns");
  assert.equal(list.body.campaigns[0].latestRecap, "The plan is set.");
  assert.ok(Date.parse(list.body.campaigns[0].lastActivityAt) >= Date.parse(progress.nodes[2].createdAt));
});

test("act prompt includes only the current path and never lists Turn documents", async (t) => {
  const altTurnId = "tavola:turn:00000000-0000-4000-8000-000000000077";
  const responses = [
    { content: defaultProbeResponse(), finishReason: "stop" },
    responseOk(
      actResponse({
        beats: [{ kind: "narration", text: "CURRENT_PATH_BEAT" }],
        recap: "CURRENT_PATH_RECAP",
      }),
    ),
    responseOk(actResponse({ beats: [{ kind: "narration", text: "SECOND_BEAT" }], recap: "SECOND_RECAP" })),
  ];
  let index = 0;
  const host = finishHost(t, await setup({ "conn-1": { chat: () => responses[index++] } }));
  const created = await createCampaign(host.invoke);
  const campaignId = created.campaign.id;
  const opened = await openCampaign(host.invoke, campaignId, "req-open");
  const act1Action = { kind: "say", text: "Path action one." };
  const act1 = await commitAct(host.invoke, campaignId, "req-act-1", "req-open", act1Action);
  const act1Turn = host.documents.peek(act1.turnId).data;

  const altTuple = {
    kind: "act",
    parentRequestId: "req-open",
    expectedHeadRequestId: "req-open",
    regenerateTargetRequestId: null,
    action: { kind: "say", text: "ALTERNATIVE_ACTION" },
  };
  const altTurn = {
    ...act1Turn,
    id: altTurnId,
    requestId: "req-alt",
    requestHash: hashTuple(altTuple),
    request: altTuple,
    response: {
      beats: [{ kind: "narration", text: "ALTERNATIVE_BEAT" }],
      recap: "ALTERNATIVE_RECAP",
      choices: [],
    },
    createdAt: NOW,
  };
  await seedDocument(host.documents, { id: altTurnId, kind: "turn", data: altTurn });
  const progressRecord = host.documents.peek(progressIdFor(campaignId));
  const progress = progressRecord.data;
  progress.nodes.push({
    turnId: altTurnId,
    parentId: opened.turnId,
    kind: "act",
    requestId: "req-alt",
    requestHash: altTurn.requestHash,
    versionKey: "99999999999999999999999999999999",
    storyPoint: 2,
    recap: "ALTERNATIVE_RECAP",
    createdAt: NOW,
    schemaVersion: 1,
    rulesVersion: 1,
  });
  await host.documents.store.update({
    id: progressRecord.id,
    packageId: "tavola",
    expectedRevision: progressRecord.revision,
    name: progressRecord.name,
    description: "",
    data: progress,
    updatedAt: NOW,
  });
  host.documents.resetCalls();

  await commitAct(host.invoke, campaignId, "req-act-2", "req-act-1", {
    kind: "do",
    text: "Path action two.",
  });
  const promptText = JSON.stringify(host.models.calls.chatInputs[2].messages);
  assert.ok(promptText.includes("Path action one."));
  assert.ok(promptText.includes("CURRENT_PATH_BEAT"));
  assert.ok(promptText.includes("Path action two."));
  assert.equal(promptText.includes("ALTERNATIVE_BEAT"), false);
  assert.equal(promptText.includes("ALTERNATIVE_RECAP"), false);
  assert.equal(promptText.includes("ALTERNATIVE_ACTION"), false);
  assert.equal(
    callCount(host.documents, "list", (entry) => entry.kind === "turn"),
    0,
  );
  assert.equal(
    host.documents.calls.callLog.some((entry) => entry.op === "list"),
    false,
  );
});

test("act retries after failure and cancellation with a fresh request id", async (t) => {
  let calls = 0;
  let pendingResolve;
  let pending;
  const host = finishHost(
    t,
    await setup({
      "conn-1": {
        chat: () => {
          calls += 1;
          if (calls === 1) return { content: defaultProbeResponse(), finishReason: "stop" };
          if (calls <= 3) return { content: "not json", finishReason: "stop" };
          if (calls === 4) {
            pending = new Promise((resolve) => {
              pendingResolve = resolve;
            });
            return pending;
          }
          return responseOk(actResponse());
        },
      },
    }),
  );
  const created = await createCampaign(host.invoke);
  const campaignId = created.campaign.id;
  const opened = await openCampaign(host.invoke, campaignId, "req-open");
  const action = { kind: "say", text: "Try once." };

  const failedStart = await startAct(host.invoke, campaignId, "req-fail", "req-open", action);
  assert.equal(failedStart.status, 202);
  const failed = await waitForOpeningJob(host.invoke, failedStart.body.jobId);
  assert.equal(failed.body.status, "failed");
  assert.equal(failed.body.error.code, "format_invalid");
  assert.equal(host.models.calls.chatComplete, 3);
  assert.equal(recordsOfKind(host.documents, "turn").length, 1);
  assert.equal(host.documents.peek(progressIdFor(campaignId)).data.headTurnId, opened.turnId);
  assert.equal(host.documents.peek(progressIdFor(campaignId)).data.inflight, null);

  const replayFailed = await startAct(host.invoke, campaignId, "req-fail", "req-open", action);
  assert.equal(replayFailed.status, 200);
  assert.equal(replayFailed.body.status, "failed");
  assert.equal(replayFailed.body.jobId, failedStart.body.jobId);
  assert.equal(host.models.calls.chatComplete, 3);

  const cancelStart = await startAct(host.invoke, campaignId, "req-cancel", "req-open", action);
  assert.equal(cancelStart.status, 202);
  await waitForCondition(() => calls === 4, "cancel pending act call");
  const cancel = await host.invoke("POST", `/jobs/${cancelStart.body.jobId}/cancel`);
  assert.equal(cancel.status, 200);
  assert.equal(cancel.body.status, "cancelled");
  assert.equal(cancel.body.turnId, undefined);
  const afterCancel = host.documents.peek(progressIdFor(campaignId)).data;
  assert.equal(afterCancel.inflight, null);
  assert.equal(afterCancel.headTurnId, opened.turnId);
  pendingResolve(responseOk(actResponse()));
  await new Promise((resolve) => setTimeout(resolve, 25));
  assert.equal(recordsOfKind(host.documents, "turn").length, 1);
  assert.equal(
    JSON.stringify(host.documents.peek(progressIdFor(campaignId)).data),
    JSON.stringify(afterCancel),
  );

  const retry = await commitAct(host.invoke, campaignId, "req-fresh", "req-open", action);
  assert.equal(retry.turnId, host.documents.peek(progressIdFor(campaignId)).data.headTurnId);
  assert.equal(host.models.calls.chatComplete, 5);
  const progress = host.documents.peek(progressIdFor(campaignId)).data;
  assert.equal(progress.nodes.length, 2);
  assert.equal(progress.inflight, null);
});

test("act repair handles structural failures once and fails over-budget turns without moving the head", async (t) => {
  let calls = 0;
  const host = finishHost(
    t,
    await setup({
      "conn-1": {
        chat: () => {
          calls += 1;
          if (calls === 1) return { content: defaultProbeResponse(), finishReason: "stop" };
          if (calls === 2) return { content: "not json", finishReason: "stop" };
          return responseOk(actResponse());
        },
      },
    }),
  );
  const created = await createCampaign(host.invoke);
  const campaignId = created.campaign.id;
  await openCampaign(host.invoke, campaignId, "req-open");
  const acted = await commitAct(host.invoke, campaignId, "req-repair", "req-open", {
    kind: "say",
    text: "Repair me.",
  });
  assert.equal(host.models.calls.chatComplete, 3);
  const turn = host.documents.peek(acted.turnId).data;
  assert.equal(turn.model.repairAttempted, true);
  assert.equal(turn.model.repairSucceeded, true);

  const beats = Array.from({ length: 24 }, (_, index) => ({
    kind: "narration",
    text: `${index}`.padStart(4, "b").padEnd(2000, "x"),
  }));
  let budgetCalls = 0;
  const budgetHost = finishHost(
    t,
    await setup({
      "conn-1": {
        maxContext: 200000,
        maxOutputTokens: 1000,
        chat: () => {
          budgetCalls += 1;
          return responseOk(actResponse({ beats, recap: "Huge turn." }));
        },
      },
    }),
  );
  const budgetCreated = await createCampaign(budgetHost.invoke);
  const budgetCampaign = budgetCreated.campaign.id;
  const giftSnapshot = bigSnapshot(1, "abcdef0123456789abcdef0123456789", 158000);
  assert.ok(canonicalJsonLength(giftSnapshot) <= 160000);
  const headTurnId = "tavola:turn:00000000-0000-4000-8000-0000000000aa";
  const headTurn = openingTurnDocument(headTurnId, budgetCampaign, giftSnapshot);
  assert.equal(validateTurnDocument(headTurn).ok, true, JSON.stringify(validateTurnDocument(headTurn)));
  await seedDocument(budgetHost.documents, { id: headTurnId, kind: "turn", data: headTurn });
  await seedDocument(budgetHost.documents, {
    id: progressIdFor(budgetCampaign),
    kind: "progress",
    data: {
      schemaVersion: 1,
      campaignId: budgetCampaign,
      headTurnId,
      nodes: [
        {
          turnId: headTurnId,
          parentId: null,
          kind: "opening",
          requestId: "req-fixture-open",
          requestHash: OPENING_HASH,
          versionKey: giftSnapshot.rngKey,
          storyPoint: 1,
          recap: "Fixture recap.",
          createdAt: NOW,
          schemaVersion: 1,
          rulesVersion: 1,
        },
      ],
      inflight: null,
      interrupted: [],
      turnLost: null,
    },
  });
  const startsBefore = recordsOfKind(budgetHost.documents, "turn").length;
  const bigStart = await startAct(budgetHost.invoke, budgetCampaign, "req-over-budget", "req-fixture-open", {
    kind: "say",
    text: "Say a lot.",
  });
  assert.equal(bigStart.status, 202, JSON.stringify(bigStart.body));
  const bigSettled = await waitForOpeningJob(budgetHost.invoke, bigStart.body.jobId);
  assert.equal(bigSettled.body.status, "failed");
  assert.equal(bigSettled.body.error.code, "turn_over_budget");
  assert.equal(recordsOfKind(budgetHost.documents, "turn").length, startsBefore);
  const progressAfter = budgetHost.documents.peek(progressIdFor(budgetCampaign)).data;
  assert.equal(progressAfter.headTurnId, headTurnId);
  assert.equal(progressAfter.inflight, null);
  assert.equal(budgetCalls, 1);
});

test("act prompt capacity fails as a capacity error with no model call or Turn", async (t) => {
  const openedHost = finishHost(t, await setup({ "conn-1": {} }));
  const created = await createCampaign(openedHost.invoke);
  const campaignId = created.campaign.id;
  await openCampaign(openedHost.invoke, campaignId, "req-open");
  const progressBefore = openedHost.documents.peek(progressIdFor(campaignId)).data;
  // A tiny context window makes the fixed prompt contract too large to fit.
  const models = createFakeLanguageModels({
    "conn-1": {
      maxContext: 300,
      maxOutputTokens: 200,
      chat: () => ({ content: defaultProbeResponse(), finishReason: "stop" }),
    },
  });
  const logger = createFakeLogger();
  const service = createTavolaService({
    documents: openedHost.documents.store,
    languageModels: models.host,
    logger: logger.logger,
  });
  t.after(() => service.dispose());
  const app = createFakeApp();
  registerTavolaRoutes(app.app, service);
  const started = await startAct(app.invoke, campaignId, "req-capacity", "req-open", {
    kind: "say",
    text: "Will not fit.",
  });
  assert.equal(started.status, 202, JSON.stringify(started.body));
  const settled = await waitForOpeningJob(app.invoke, started.body.jobId);
  assert.equal(settled.body.status, "failed");
  assert.equal(settled.body.error.code, "capacity");
  assert.equal(models.calls.chatComplete, 0);
  assert.equal(recordsOfKind(openedHost.documents, "turn").length, 1);
  const progress = openedHost.documents.peek(progressIdFor(campaignId)).data;
  assert.equal(progress.inflight, null);
  assert.equal(progress.headTurnId, progressBefore.headTurnId);
  assert.equal(progress.nodes.length, 1);
});

test("act Turn create and Progress update faults leave the head unmoved and inflight cleared", async (t) => {
  let index = 0;
  const host = finishHost(
    t,
    await setup({
      "conn-1": {
        chat: () => {
          index += 1;
          return index === 1
            ? { content: defaultProbeResponse(), finishReason: "stop" }
            : responseOk(actResponse());
        },
      },
    }),
  );
  const created = await createCampaign(host.invoke);
  const campaignId = created.campaign.id;
  const opened = await openCampaign(host.invoke, campaignId, "req-open");
  const progressId = progressIdFor(campaignId);

  host.documents.faults.add({
    op: "create",
    when: (input) => input.kind === "turn" && input.data?.kind === "act",
    mode: "error_after_write",
    times: 1,
  });
  const firstStart = await startAct(host.invoke, campaignId, "req-create-fault", "req-open", {
    kind: "say",
    text: "Fail create.",
  });
  assert.equal(firstStart.status, 202);
  const firstSettled = await waitForOpeningJob(host.invoke, firstStart.body.jobId);
  assert.equal(firstSettled.body.status, "failed");
  assert.equal(firstSettled.body.error.code, "publication_failed");
  assert.equal(host.documents.peek(firstStart.body.turnId), null);
  let progress = host.documents.peek(progressId).data;
  assert.equal(progress.headTurnId, opened.turnId);
  assert.equal(progress.inflight, null);
  assert.equal(progress.nodes.length, 1);

  host.documents.faults.add({
    op: "update",
    when: (input) =>
      input.id === progressId &&
      input.data.inflight === null &&
      Array.isArray(input.data.nodes) &&
      input.data.nodes.length === 2,
    mode: "null",
    times: 1,
  });
  const secondStart = await startAct(host.invoke, campaignId, "req-publish-fault", "req-open", {
    kind: "say",
    text: "Fail publish.",
  });
  assert.equal(secondStart.status, 202);
  const secondSettled = await waitForOpeningJob(host.invoke, secondStart.body.jobId);
  assert.equal(secondSettled.body.status, "failed");
  assert.equal(secondSettled.body.error.code, "publication_failed");
  assert.equal(host.documents.peek(secondStart.body.turnId), null);
  progress = host.documents.peek(progressId).data;
  assert.equal(progress.headTurnId, opened.turnId);
  assert.equal(progress.inflight, null);
  assert.equal(progress.nodes.length, 1);
});

test("correction commits synchronously with no model call, inherited key and story point, and copied state", async (t) => {
  let calls = 0;
  const host = finishHost(
    t,
    await setup({
      "conn-1": {
        chat: () => {
          calls += 1;
          if (calls === 1) return { content: defaultProbeResponse(), finishReason: "stop" };
          return responseOk(
            actResponse({
              changes: {
                npcs: [],
                quests: [],
                facts: [],
                pressures: [{ op: "update", id: "pressure:1", changes: { nextMove: "Close the gates." } }],
              },
            }),
          );
        },
      },
    }),
  );
  const created = await createCampaign(host.invoke);
  const campaignId = created.campaign.id;
  await openCampaign(host.invoke, campaignId, "req-open");
  const act = await commitAct(host.invoke, campaignId, "req-act-1", "req-open", {
    kind: "say",
    text: "I listen.",
  });
  const parentTurn = host.documents.peek(act.turnId).data;
  const resolveCalls = host.models.calls.resolveForRequest;
  const chatCalls = host.models.calls.chatComplete;
  const fitCalls = host.models.calls.fitContext;
  const progressBefore = host.documents.peek(progressIdFor(campaignId)).data;
  const parentClock = JSON.stringify(parentTurn.stateAfter.pressures[0].clock);

  const edits = [
    { kind: "pressure", id: "pressure:1", changes: { goal: "SECRET_CORRECTION_GOAL", status: "active" } },
    { kind: "npc", id: "npc:1", changes: { summary: "Now a guide." } },
  ];
  const started = await host.invoke("POST", `/campaigns/${campaignId}/corrections`, {
    requestId: "req-corr-1",
    expectedHeadRequestId: "req-act-1",
    edits,
  });
  assert.equal(started.status, 200, JSON.stringify(started.body));
  assert.equal(started.body.status, "committed");
  const turnId = started.body.turnId;
  assert.equal(host.models.calls.resolveForRequest, resolveCalls);
  assert.equal(host.models.calls.chatComplete, chatCalls);
  assert.equal(host.models.calls.fitContext, fitCalls);

  const turn = host.documents.peek(turnId).data;
  assert.equal(turn.kind, "correction");
  assert.equal(turn.parentId, act.turnId);
  assert.equal(turn.storyPoint, parentTurn.storyPoint);
  assert.equal(turn.stateAfter.storyPoint, parentTurn.storyPoint);
  assert.equal(turn.stateAfter.rngKey, parentTurn.stateAfter.rngKey);
  assert.equal(turn.model, null);
  assert.deepEqual(turn.response.beats, []);
  assert.deepEqual(turn.response.choices, []);
  assert.equal(turn.response.recap, parentTurn.response.recap);
  assert.deepEqual(turn.operations, { npcs: [], quests: [], facts: [], pressures: [] });
  assert.ok(turn.notices.some((entry) => entry.code === "correction_applied"));
  assert.equal(turn.stateAfter.pressures[0].goal, "SECRET_CORRECTION_GOAL");
  assert.equal(turn.stateAfter.npcs[0].summary, "Now a guide.");
  assert.equal(JSON.stringify(turn.stateAfter.pressures[0].clock), parentClock);
  assert.equal(turn.stateAfter.pressures[0].cadence, parentTurn.stateAfter.pressures[0].cadence);
  assert.equal(turn.stateAfter.pendingCheck, parentTurn.stateAfter.pendingCheck);
  assert.equal(turn.stateAfter.pendingMove, parentTurn.stateAfter.pendingMove);
  assert.deepEqual(turn.stateAfter.carriedEvents, parentTurn.stateAfter.carriedEvents);

  const progress = host.documents.peek(progressIdFor(campaignId)).data;
  assert.equal(progress.headTurnId, turnId);
  assert.equal(progress.nodes.length, progressBefore.nodes.length + 1);
  const node = progress.nodes[progress.nodes.length - 1];
  assert.equal(node.kind, "correction");
  assert.equal(node.parentId, act.turnId);
  assert.equal(node.storyPoint, parentTurn.storyPoint);
  assert.equal(node.versionKey, parentTurn.stateAfter.rngKey);
  assert.equal(node.requestId, "req-corr-1");
  assert.equal(progress.inflight, null);

  const replay = await host.invoke("POST", `/campaigns/${campaignId}/corrections`, {
    requestId: "req-corr-1",
    expectedHeadRequestId: "req-act-1",
    edits: [...edits].reverse(),
  });
  assert.equal(replay.status, 200, "canonical edits replay equally");
  assert.deepEqual(replay.body, { status: "committed", turnId });
  assert.equal(host.models.calls.chatComplete, chatCalls);

  const mismatch = await host.invoke("POST", `/campaigns/${campaignId}/corrections`, {
    requestId: "req-corr-1",
    expectedHeadRequestId: "req-act-1",
    edits: [{ kind: "npc", id: "npc:1", changes: { summary: "Different." } }],
  });
  assert.equal(mismatch.status, 409);
  assert.equal(mismatch.body.error, "request_mismatch");

  const view = await host.invoke("GET", `/campaigns/${campaignId}/turns/${turnId}`);
  assert.equal(view.status, 200);
  assert.equal(view.body.turn.action, null);
  assert.deepEqual(view.body.turn.correction, {
    edits: [{ kind: "npc", id: "npc:1", fields: ["summary"] }],
  });
  assert.equal(JSON.stringify(view.body).includes("SECRET_CORRECTION_GOAL"), false);
});

test("correction rejects invalid edits with nothing written and refuses during a running job", async (t) => {
  let resolveChat;
  const pending = new Promise((resolve) => {
    resolveChat = resolve;
  });
  let calls = 0;
  const host = finishHost(
    t,
    await setup({
      "conn-1": {
        chat: () => {
          calls += 1;
          if (calls === 1) return { content: defaultProbeResponse(), finishReason: "stop" };
          return pending;
        },
      },
    }),
  );
  const created = await createCampaign(host.invoke);
  const campaignId = created.campaign.id;
  await openCampaign(host.invoke, campaignId, "req-open");
  const writesBefore = writeCounts(host.documents);
  const storedBefore = JSON.stringify([...host.documents.records.values()]);
  const resolveCalls = host.models.calls.resolveForRequest;

  const protectedEdit = await host.invoke("POST", `/campaigns/${campaignId}/corrections`, {
    requestId: "req-bad-protected",
    expectedHeadRequestId: "req-open",
    edits: [{ kind: "npc", id: "npc:1", changes: { clock: { filled: 4 } } }],
  });
  assert.equal(protectedEdit.status, 400);
  assert.equal(protectedEdit.body.error, "invalid_input");
  assert.ok(
    protectedEdit.body.issues.some((entry) => entry.code === "protected_field"),
    JSON.stringify(protectedEdit.body.issues),
  );
  const unknownField = await host.invoke("POST", `/campaigns/${campaignId}/corrections`, {
    requestId: "req-bad-field",
    expectedHeadRequestId: "req-open",
    edits: [{ kind: "npc", id: "npc:1", changes: { involved: ["npc:1"] } }],
  });
  assert.equal(unknownField.status, 400);
  assert.ok(unknownField.body.issues.some((entry) => entry.code === "unknown_field"));
  const unknownRecord = await host.invoke("POST", `/campaigns/${campaignId}/corrections`, {
    requestId: "req-bad-record",
    expectedHeadRequestId: "req-open",
    edits: [{ kind: "npc", id: "npc:99", changes: { summary: "Ghost." } }],
  });
  assert.equal(unknownRecord.status, 400);
  assert.ok(unknownRecord.body.issues.some((entry) => entry.code === "record_unknown"));
  const topLevelProtected = await host.invoke("POST", `/campaigns/${campaignId}/corrections`, {
    requestId: "req-bad-top",
    expectedHeadRequestId: "req-open",
    edits: [{ kind: "npc", id: "npc:1", changes: { summary: "Fine." }, rngKey: "a".repeat(32) }],
  });
  assert.equal(topLevelProtected.status, 400);
  assert.ok(topLevelProtected.body.issues.some((entry) => entry.code === "protected_field"));
  const headConflict = await host.invoke("POST", `/campaigns/${campaignId}/corrections`, {
    requestId: "req-bad-head",
    expectedHeadRequestId: "req-wrong",
    edits: [{ kind: "npc", id: "npc:1", changes: { summary: "Fine." } }],
  });
  assert.equal(headConflict.status, 409);
  assert.equal(headConflict.body.error, "head_conflict");
  assert.equal(host.models.calls.resolveForRequest, resolveCalls);
  assert.equal(host.models.calls.chatComplete, 1);
  assert.deepEqual(writeCounts(host.documents), writesBefore);
  assert.equal(JSON.stringify([...host.documents.records.values()]), storedBefore);

  const actStart = await startAct(host.invoke, campaignId, "req-running-act", "req-open", {
    kind: "say",
    text: "Hold still.",
  });
  assert.equal(actStart.status, 202);
  await waitForCondition(() => calls === 2, "running act call");
  const refused = await host.invoke("POST", `/campaigns/${campaignId}/corrections`, {
    requestId: "req-during-job",
    expectedHeadRequestId: "req-open",
    edits: [{ kind: "npc", id: "npc:1", changes: { summary: "No." } }],
  });
  assert.equal(refused.status, 409);
  assert.equal(refused.body.error, "job_running");
  assert.equal(host.models.calls.resolveForRequest, resolveCalls + 1, "only the act resolved a model");
  resolveChat({ content: defaultProbeResponse(), finishReason: "stop" });
  await waitForOpeningJob(host.invoke, actStart.body.jobId);
});

test("correction closing exception commits an over-budget closing correction", async (t) => {
  const host = finishHost(t, await setup());
  const created = await createCampaign(host.invoke);
  const campaignId = created.campaign.id;
  const parentTurnId = "tavola:turn:00000000-0000-4000-8000-0000000000b1";
  const headTurnId = "tavola:turn:00000000-0000-4000-8000-0000000000b2";
  const snapshot = bigSnapshot(1, "1234567890abcdef1234567890abcdef", 162000);
  snapshot.counters.fact = Math.max(snapshot.counters.fact, 1);
  if (snapshot.facts.length === 0) {
    snapshot.facts.push({ id: "fact:1", text: "Closable fact.", status: "active" });
  } else {
    snapshot.facts[0].status = "active";
  }
  const headTurn = correctionTurnDocument(headTurnId, campaignId, parentTurnId, snapshot, [
    { kind: "fact", id: snapshot.facts[0].id, changes: { status: "closed" } },
  ]);
  assert.equal(validateTurnDocument(headTurn).ok, true, JSON.stringify(validateTurnDocument(headTurn)));
  await seedDocument(host.documents, { id: headTurnId, kind: "turn", data: headTurn });
  await seedDocument(host.documents, {
    id: progressIdFor(campaignId),
    kind: "progress",
    data: {
      schemaVersion: 1,
      campaignId,
      headTurnId,
      nodes: [
        {
          turnId: parentTurnId,
          parentId: null,
          kind: "opening",
          requestId: "req-fixture-parent",
          requestHash: OPENING_HASH,
          versionKey: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          storyPoint: 1,
          recap: "Parent.",
          createdAt: NOW,
          schemaVersion: 1,
          rulesVersion: 1,
        },
        {
          turnId: headTurnId,
          parentId: parentTurnId,
          kind: "correction",
          requestId: "req-fixture-head",
          requestHash: headTurn.requestHash,
          versionKey: snapshot.rngKey,
          storyPoint: 1,
          recap: "Base recap.",
          createdAt: NOW,
          schemaVersion: 1,
          rulesVersion: 1,
        },
      ],
      inflight: null,
      interrupted: [],
      turnLost: null,
    },
  });
  const result = await host.invoke("POST", `/campaigns/${campaignId}/corrections`, {
    requestId: "req-closing",
    expectedHeadRequestId: "req-fixture-head",
    edits: [{ kind: "fact", id: snapshot.facts[0].id, changes: { status: "closed" } }],
  });
  assert.equal(result.status, 200, JSON.stringify(result.body));
  assert.equal(result.body.status, "committed");
  const committed = host.documents.peek(result.body.turnId).data;
  assert.equal(committed.stateAfter.facts[0].status, "closed");
  assert.equal(committed.stateAfter.rngKey, snapshot.rngKey);
  const progress = host.documents.peek(progressIdFor(campaignId)).data;
  assert.equal(progress.headTurnId, result.body.turnId);
  assert.equal(progress.nodes[progress.nodes.length - 1].versionKey, snapshot.rngKey);
});

test("public projections redact plans and the Show plans route reveals only the head snapshot plans", async (t) => {
  const responses = [
    { content: defaultProbeResponse(), finishReason: "stop" },
    responseOk(
      actResponse({
        changes: {
          npcs: [
            {
              op: "create",
              ref: "new:npc:0",
              name: "Watcher",
              want: "SECRET_WANT",
              nextAction: "SECRET_NEXT_ACTION",
            },
          ],
          quests: [],
          facts: [],
          pressures: [
            {
              op: "update",
              id: "pressure:1",
              changes: {
                goal: "SECRET_GOAL",
                nextMove: "SECRET_NEXT_MOVE",
                consequence: "SECRET_CONSEQUENCE",
              },
            },
          ],
        },
      }),
    ),
  ];
  let index = 0;
  const host = finishHost(t, await setup({ "conn-1": { chat: () => responses[index++] } }));
  const created = await createCampaign(host.invoke);
  const campaignId = created.campaign.id;
  const seed = host.documents.peek(campaignId).data.seed;
  const opened = await openCampaign(host.invoke, campaignId, "req-open");
  const acted = await commitAct(host.invoke, campaignId, "req-act-1", "req-open", {
    kind: "say",
    text: "Look around.",
  });
  const corrected = await host.invoke("POST", `/campaigns/${campaignId}/corrections`, {
    requestId: "req-corr-1",
    expectedHeadRequestId: "req-act-1",
    edits: [
      { kind: "pressure", id: "pressure:1", changes: { goal: "CORRECTION_SECRET_GOAL" } },
      { kind: "scene", changes: { location: "East quay" } },
    ],
  });
  assert.equal(corrected.status, 200, JSON.stringify(corrected.body));

  const openingView = await host.invoke("GET", `/campaigns/${campaignId}/turns/${opened.turnId}`);
  const actView = await host.invoke("GET", `/campaigns/${campaignId}/turns/${acted.turnId}`);
  const correctionView = await host.invoke("GET", `/campaigns/${campaignId}/turns/${corrected.body.turnId}`);
  const detail = await host.invoke("GET", `/campaigns/${campaignId}`);
  const list = await host.invoke("GET", "/campaigns");
  const job = await host.invoke("GET", `/jobs/${acted.jobId}`);
  assert.equal(openingView.body.turn.action, null);
  assert.equal(openingView.body.turn.correction, null);
  assert.deepEqual(actView.body.turn.action, { kind: "say", text: "Look around." });
  assert.equal(actView.body.turn.correction, null);
  assert.equal(correctionView.body.turn.action, null);
  assert.deepEqual(correctionView.body.turn.correction, {
    edits: [{ kind: "scene", fields: ["location"] }],
  });
  const responsesToCheck = [
    ["opening turn", openingView.body],
    ["act turn", actView.body],
    ["correction turn", correctionView.body],
    ["campaign detail", detail.body],
    ["campaign list", list.body],
    ["job view", job.body],
  ];
  for (const [label, body] of responsesToCheck) {
    assertNoHiddenKeys(body, label);
    const text = JSON.stringify(body);
    for (const secret of [
      seed,
      "SECRET_WANT",
      "SECRET_NEXT_ACTION",
      "SECRET_GOAL",
      "SECRET_NEXT_MOVE",
      "SECRET_CONSEQUENCE",
      "CORRECTION_SECRET_GOAL",
    ]) {
      assert.equal(text.includes(secret), false, `${label}: leaked ${secret}`);
    }
  }

  const plans = await host.invoke("GET", `/campaigns/${campaignId}/plans`);
  assert.equal(plans.status, 200, JSON.stringify(plans.body));
  assert.deepEqual(plans.body.headTurnId, corrected.body.turnId);
  assert.equal(plans.body.headRequestId, "req-corr-1");
  assert.deepEqual(
    plans.body.npcs.find((entry) => entry.id === "npc:2"),
    {
      id: "npc:2",
      want: "SECRET_WANT",
      nextAction: "SECRET_NEXT_ACTION",
    },
  );
  assert.deepEqual(plans.body.pressures[0], {
    id: "pressure:1",
    name: plans.body.pressures[0].name,
    goal: "CORRECTION_SECRET_GOAL",
    sign: plans.body.pressures[0].sign,
    nextMove: "SECRET_NEXT_MOVE",
    consequence: "SECRET_CONSEQUENCE",
    ...(plans.body.pressures[0].actorId !== undefined ? { actorId: plans.body.pressures[0].actorId } : {}),
    status: plans.body.pressures[0].status,
    clock: plans.body.pressures[0].clock,
    cadence: plans.body.pressures[0].cadence,
    lastMoveStoryPoint: plans.body.pressures[0].lastMoveStoryPoint,
    nudgedStoryPoint: plans.body.pressures[0].nudgedStoryPoint,
  });
  assert.equal(JSON.stringify(plans.body).includes(seed), false);
});

test("correction replay reports interrupted for a retained interrupted correction request", async (t) => {
  const host = finishHost(t, await setup());
  const created = await createCampaign(host.invoke);
  const campaignId = created.campaign.id;
  const opened = await openCampaign(host.invoke, campaignId, "req-open");
  const edits = [{ kind: "npc", id: "npc:1", changes: { summary: "Interrupted." } }];
  const tuple = {
    kind: "correction",
    parentRequestId: "req-open",
    expectedHeadRequestId: "req-open",
    regenerateTargetRequestId: null,
    edits,
  };
  const requestHash = hashTuple(tuple);
  const progressRecord = host.documents.peek(progressIdFor(campaignId));
  const progress = progressRecord.data;
  progress.interrupted.push({ requestId: "req-interrupted-corr", requestHash, at: NOW });
  await host.documents.store.update({
    id: progressRecord.id,
    packageId: "tavola",
    expectedRevision: progressRecord.revision,
    name: progressRecord.name,
    description: "",
    data: progress,
    updatedAt: NOW,
  });
  const replay = await host.invoke("POST", `/campaigns/${campaignId}/corrections`, {
    requestId: "req-interrupted-corr",
    expectedHeadRequestId: "req-open",
    edits,
  });
  assert.equal(replay.status, 409);
  assert.equal(replay.body.error, "interrupted");
  assert.equal(host.models.calls.chatComplete, 1);
  assert.equal(host.documents.peek(progressIdFor(campaignId)).data.headTurnId, opened.turnId);
});

test("act repair after a forced context cut does not re-include cut content", async (t) => {
  const hugeBeats = Array.from({ length: 24 }, (_, index) => ({
    kind: "narration",
    text:
      index === 0 ? `CUT_RECENT_MARKER ${"x".repeat(1000)}` : `${index}`.padStart(4, "b").padEnd(1000, "x"),
  }));
  let index = 0;
  const host = finishHost(
    t,
    await setup({
      "conn-1": {
        maxContext: 10000,
        maxOutputTokens: 1200,
        chat: () => {
          index += 1;
          if (index === 1) return { content: defaultProbeResponse(), finishReason: "stop" };
          if (index === 2) return responseOk(actResponse({ beats: hugeBeats, recap: "Huge first act." }));
          if (index === 3) return { content: "not json", finishReason: "stop" };
          return responseOk(actResponse({ recap: "Repaired second act." }));
        },
      },
    }),
  );
  const created = await createCampaign(host.invoke);
  const campaignId = created.campaign.id;
  await openCampaign(host.invoke, campaignId, "req-open");
  await commitAct(host.invoke, campaignId, "req-act-1", "req-open", { kind: "say", text: "First act." });
  const second = await startAct(host.invoke, campaignId, "req-act-2", "req-act-1", {
    kind: "say",
    text: "CURRENT_ACTION_AFTER_CUT",
  });
  assert.equal(second.status, 202, JSON.stringify(second.body));
  const settled = await waitForOpeningJob(host.invoke, second.body.jobId);
  assert.equal(settled.body.status, "committed", JSON.stringify(settled.body));
  assert.equal(host.models.calls.chatComplete, 4);
  const firstPrompt = JSON.stringify(host.models.calls.chatInputs[2].messages);
  const repairPrompt = JSON.stringify(host.models.calls.chatInputs[3].messages);
  assert.equal(firstPrompt.includes("CUT_RECENT_MARKER"), false);
  assert.equal(repairPrompt.includes("CUT_RECENT_MARKER"), false);
  assert.ok(repairPrompt.includes("not json"));
  assert.ok(repairPrompt.includes("CURRENT_ACTION_AFTER_CUT"));
  assert.ok(repairPrompt.includes("You are the Game Master"));
  assert.ok(repairPrompt.includes("Current records"));
});

test("a missing recent Turn body falls back to its Progress recap in the act prompt", async (t) => {
  const opening = openingResponse({
    beats: [{ kind: "narration", text: "OPENING_BEAT_TEXT" }],
    recap: "OPENING_FALLBACK_RECAP",
  });
  const responses = [
    responseOk(opening),
    responseOk(
      actResponse({
        beats: [{ kind: "narration", text: "ACT1_BODY_BEAT" }],
        recap: "ACT1_RECAP",
      }),
    ),
    responseOk(actResponse({ recap: "ACT2_RECAP" })),
  ];
  let index = 0;
  const host = finishHost(t, await setup({ "conn-1": { chat: () => responses[index++] } }));
  const created = await createCampaign(host.invoke);
  const campaignId = created.campaign.id;
  const opened = await openCampaign(host.invoke, campaignId, "req-open");
  await commitAct(host.invoke, campaignId, "req-act-1", "req-open", { kind: "say", text: "First." });
  const openingRecord = host.documents.peek(opened.turnId);
  await host.documents.store.remove("tavola", opened.turnId, openingRecord.revision);
  assert.equal(host.documents.peek(opened.turnId), null);

  const act2 = await commitAct(host.invoke, campaignId, "req-act-2", "req-act-1", {
    kind: "say",
    text: "Second.",
  });
  const promptText = JSON.stringify(host.models.calls.chatInputs[2].messages);
  assert.ok(promptText.includes("OPENING_FALLBACK_RECAP"));
  assert.ok(promptText.includes("ACT1_BODY_BEAT"));
  assert.equal(promptText.includes("OPENING_BEAT_TEXT"), false);
  assert.ok(host.documents.peek(act2.turnId));
  assert.equal(
    host.documents.calls.callLog.some((entry) => entry.op === "list"),
    false,
  );
});

test("correction whose Progress write lands but cannot be re-read keeps its Turn and replays as committed", async (t) => {
  let calls = 0;
  const host = finishHost(
    t,
    await setup({
      "conn-1": {
        chat: () => {
          calls += 1;
          return calls === 1
            ? { content: defaultProbeResponse(), finishReason: "stop" }
            : responseOk(actResponse());
        },
      },
    }),
  );
  const created = await createCampaign(host.invoke);
  const campaignId = created.campaign.id;
  await openCampaign(host.invoke, campaignId, "req-open");
  await commitAct(host.invoke, campaignId, "req-act-1", "req-open", { kind: "say", text: "I listen." });
  const progressId = progressIdFor(campaignId);
  const requestId = "req-corr-fault";
  const edits = [{ kind: "npc", id: "npc:1", changes: { summary: "Now a guide." } }];
  const landed = (nodes) => nodes.some((entry) => entry.requestId === requestId);

  // The Progress write stores the node, then throws. The re-read then fails too.
  host.documents.faults.add({
    op: "update",
    when: (input) => input.id === progressId && landed(input.data.nodes),
    mode: "error_after_write",
    times: 1,
  });
  host.documents.faults.add({
    op: "getById",
    when: (input, current) => input.id === progressId && current !== null && landed(current.data.nodes),
    mode: "error",
    times: 1,
  });
  const ambiguous = await host.invoke("POST", `/campaigns/${campaignId}/corrections`, {
    requestId,
    expectedHeadRequestId: "req-act-1",
    edits,
  });
  assert.equal(ambiguous.status, 503, JSON.stringify(ambiguous.body));
  assert.equal(ambiguous.body.error, "publication_unverified");
  assert.equal(ambiguous.body.retry, "same_request_id");

  const landedProgress = host.documents.peek(progressId).data;
  const node = landedProgress.nodes.find((entry) => entry.requestId === requestId);
  assert.ok(node, "the node landed");
  assert.equal(landedProgress.headTurnId, node.turnId);
  assert.equal(landedProgress.inflight, null);
  assert.ok(host.documents.peek(node.turnId), "the Turn body survives the ambiguous outcome");

  // The next admission finds the node and does not mark the head lost.
  const replay = await host.invoke("POST", `/campaigns/${campaignId}/corrections`, {
    requestId,
    expectedHeadRequestId: "req-act-1",
    edits,
  });
  assert.equal(replay.status, 200, JSON.stringify(replay.body));
  assert.deepEqual(replay.body, { status: "committed", turnId: node.turnId });
  const after = host.documents.peek(progressId).data;
  assert.equal(after.turnLost, null);
  assert.equal(after.headTurnId, node.turnId);
  assert.equal(after.nodes.find((entry) => entry.turnId === node.turnId).lost, undefined);
  assert.ok(host.documents.peek(node.turnId));
});

test("replay of a request whose committed Turn was lost returns turn_lost", async (t) => {
  const host = finishHost(t, await setup());
  const created = await createCampaign(host.invoke);
  const campaignId = created.campaign.id;
  const opened = await openCampaign(host.invoke, campaignId, "req-open");
  const turnRecord = host.documents.peek(opened.turnId);
  assert.ok(turnRecord);
  // Remove the committed body. The next admission marks its node lost.
  assert.equal(await host.documents.store.remove("tavola", opened.turnId, turnRecord.revision), true);

  const replay = await host.invoke("POST", `/campaigns/${campaignId}/opening`, {
    requestId: "req-open",
    expectedHeadRequestId: null,
  });
  assert.equal(replay.status, 409, JSON.stringify(replay.body));
  assert.equal(replay.body.error, "turn_lost");
  const progress = host.documents.peek(progressIdFor(campaignId)).data;
  assert.equal(progress.nodes[0].lost, true);
  assert.ok(progress.turnLost.lostTurnIds.includes(opened.turnId));
});

test("replay of a non-head committed Turn whose body was removed returns turn_lost", async (t) => {
  let calls = 0;
  const host = finishHost(
    t,
    await setup({
      "conn-1": {
        chat: () => {
          calls += 1;
          return calls === 1
            ? { content: defaultProbeResponse(), finishReason: "stop" }
            : responseOk(actResponse());
        },
      },
    }),
  );
  const created = await createCampaign(host.invoke);
  const campaignId = created.campaign.id;
  await openCampaign(host.invoke, campaignId, "req-open");
  const first = await commitAct(host.invoke, campaignId, "req-act-1", "req-open", {
    kind: "say",
    text: "First.",
  });
  await commitAct(host.invoke, campaignId, "req-act-2", "req-act-1", { kind: "say", text: "Second." });

  // The first act is no longer the head. Recovery walks only the head chain, so
  // only the replay check can see that its body is gone.
  const record = host.documents.peek(first.turnId);
  assert.equal(await host.documents.store.remove("tavola", first.turnId, record.revision), true);
  const replay = await startAct(host.invoke, campaignId, "req-act-1", "req-open", {
    kind: "say",
    text: "First.",
  });
  assert.equal(replay.status, 409, JSON.stringify(replay.body));
  assert.equal(replay.body.error, "turn_lost");
  assert.equal(host.models.calls.chatComplete, 3);
});

test("ambiguous correction whose Progress write did not land replays as interrupted", async (t) => {
  let calls = 0;
  const host = finishHost(
    t,
    await setup({
      "conn-1": {
        chat: () => {
          calls += 1;
          return calls === 1
            ? { content: defaultProbeResponse(), finishReason: "stop" }
            : responseOk(actResponse());
        },
      },
    }),
  );
  const created = await createCampaign(host.invoke);
  const campaignId = created.campaign.id;
  await openCampaign(host.invoke, campaignId, "req-open");
  const act = await commitAct(host.invoke, campaignId, "req-act-1", "req-open", {
    kind: "say",
    text: "I listen.",
  });
  const progressId = progressIdFor(campaignId);
  const requestId = "req-corr-unlanded";
  const edits = [{ kind: "npc", id: "npc:1", changes: { summary: "Never lands." } }];
  const send = () =>
    host.invoke("POST", `/campaigns/${campaignId}/corrections`, {
      requestId,
      expectedHeadRequestId: "req-act-1",
      edits,
    });

  // The node write throws before storing anything.
  host.documents.faults.add({
    op: "update",
    when: (input) =>
      input.id === progressId &&
      input.data.inflight === null &&
      input.data.nodes.some((entry) => entry.requestId === requestId),
    mode: "error",
    times: 1,
  });
  // The re-read after it also fails. Only the second read with this marker
  // counts: the first is the read that starts publication.
  let markerReads = 0;
  host.documents.faults.add({
    op: "getById",
    when: (input, current) => {
      if (input.id !== progressId || current?.data?.inflight?.requestId !== requestId) return false;
      markerReads += 1;
      return markerReads === 2;
    },
    mode: "error",
    times: 1,
  });
  const ambiguous = await send();
  assert.equal(ambiguous.status, 503, JSON.stringify(ambiguous.body));
  assert.equal(ambiguous.body.error, "publication_unverified");

  const pending = host.documents.peek(progressId).data;
  assert.equal(pending.inflight.requestId, requestId, "inflight marker is kept for recovery");
  assert.equal(
    pending.nodes.some((entry) => entry.requestId === requestId),
    false,
  );
  assert.equal(pending.headTurnId, act.turnId);
  const pendingTurnId = pending.inflight.turnId;
  assert.ok(host.documents.peek(pendingTurnId), "the unindexed Turn body is kept for recovery");

  // The next admission recovers the marker to interrupted and removes the body.
  const replay = await send();
  assert.equal(replay.status, 409, JSON.stringify(replay.body));
  assert.equal(replay.body.error, "interrupted");
  const after = host.documents.peek(progressId).data;
  assert.equal(after.inflight, null);
  assert.equal(after.headTurnId, act.turnId);
  assert.equal(after.nodes.length, 2);
  assert.ok(after.interrupted.some((entry) => entry.requestId === requestId));
  assert.equal(host.documents.peek(pendingTurnId), null);
});

// Near the budget edge: 60 full NPCs and active facts only, so an act that adds
// facts cannot be trimmed.
function nearBudgetSnapshot() {
  const npcs = Array.from({ length: 60 }, (_, index) => ({
    id: `npc:${index + 1}`,
    name: "N".repeat(80),
    role: "R".repeat(120),
    summary: "S".repeat(600),
    appearance: "A".repeat(600),
    speech: "P".repeat(200),
    want: "W".repeat(300),
    nextAction: "X".repeat(300),
    status: "active",
  }));
  const build = (factList) => ({
    schemaVersion: 1,
    rulesVersion: 1,
    storyPoint: 1,
    rngKey: "abcdef0123456789abcdef0123456789",
    counters: { npc: 60, quest: 1, pressure: 0, fact: factList.length },
    npcs,
    quests: [
      { id: "quest:1", title: "Main", kind: "main", status: "active", objective: "Do it.", involvedIds: [] },
    ],
    pressures: [],
    facts: factList,
    scene: { location: "Dock", presentIds: [] },
    pendingCheck: null,
    pendingMove: null,
    carriedEvents: [],
    causeLog: [],
  });
  const facts = [];
  let snapshot = build(facts);
  while (facts.length < 120) {
    const next = [...facts, { id: `fact:${facts.length + 1}`, text: "F".repeat(300), status: "active" }];
    const candidate = build(next);
    if (canonicalJsonLength(candidate) > 159200) break;
    facts.push(next[next.length - 1]);
    snapshot = candidate;
  }
  return snapshot;
}

test("an act whose new facts overflow a full snapshot fails as state_over_budget after one model call", async (t) => {
  const host = finishHost(
    t,
    await setup({
      "conn-1": {
        maxContext: 200000,
        maxOutputTokens: 1000,
        chat: () =>
          responseOk(
            actResponse({
              changes: {
                npcs: [],
                quests: [],
                pressures: [],
                facts: [1, 2, 3].map((index) => ({ op: "add", text: `${"G".repeat(298)}${index}` })),
              },
            }),
          ),
      },
    }),
  );
  const created = await createCampaign(host.invoke);
  const campaignId = created.campaign.id;
  const snapshot = nearBudgetSnapshot();
  assert.ok(canonicalJsonLength(snapshot) <= 160000);
  const headTurnId = "tavola:turn:00000000-0000-4000-8000-0000000000c1";
  const headTurn = openingTurnDocument(headTurnId, campaignId, snapshot);
  assert.equal(validateTurnDocument(headTurn).ok, true, JSON.stringify(validateTurnDocument(headTurn)));
  await seedDocument(host.documents, { id: headTurnId, kind: "turn", data: headTurn });
  await seedDocument(host.documents, {
    id: progressIdFor(campaignId),
    kind: "progress",
    data: {
      schemaVersion: 1,
      campaignId,
      headTurnId,
      nodes: [
        {
          turnId: headTurnId,
          parentId: null,
          kind: "opening",
          requestId: "req-fixture-open",
          requestHash: OPENING_HASH,
          versionKey: snapshot.rngKey,
          storyPoint: 1,
          recap: "Fixture recap.",
          createdAt: NOW,
          schemaVersion: 1,
          rulesVersion: 1,
        },
      ],
      inflight: null,
      interrupted: [],
      turnLost: null,
    },
  });
  const turnsBefore = recordsOfKind(host.documents, "turn").length;
  const started = await startAct(host.invoke, campaignId, "req-state-full", "req-fixture-open", {
    kind: "say",
    text: "Add more.",
  });
  assert.equal(started.status, 202, JSON.stringify(started.body));
  const settled = await waitForOpeningJob(host.invoke, started.body.jobId);
  assert.equal(settled.body.status, "failed");
  assert.equal(settled.body.error.code, "state_over_budget");
  assert.equal(host.models.calls.chatComplete, 1, "no repair call for a state failure");
  assert.equal(recordsOfKind(host.documents, "turn").length, turnsBefore, "no Turn is written");
  const progress = host.documents.peek(progressIdFor(campaignId)).data;
  assert.equal(progress.headTurnId, headTurnId);
  assert.equal(progress.inflight, null);
});

test("a zero-beat act response still gets one repair call", async (t) => {
  let calls = 0;
  const host = finishHost(
    t,
    await setup({
      "conn-1": {
        chat: () => {
          calls += 1;
          if (calls === 1) return { content: defaultProbeResponse(), finishReason: "stop" };
          return responseOk(calls === 2 ? actResponse({ beats: [] }) : actResponse());
        },
      },
    }),
  );
  const created = await createCampaign(host.invoke);
  const campaignId = created.campaign.id;
  await openCampaign(host.invoke, campaignId, "req-open");
  const acted = await commitAct(host.invoke, campaignId, "req-zero", "req-open", {
    kind: "say",
    text: "Wait.",
  });
  assert.equal(host.models.calls.chatComplete, 3);
  assert.equal(host.documents.peek(acted.turnId).data.model.repairSucceeded, true);
});

test("an act that moves the scene keeps presence unless it supplies present", async (t) => {
  const noChanges = { npcs: [], quests: [], facts: [], pressures: [] };
  const sceneResponse = (scene) => responseOk(actResponse({ changes: { ...noChanges, scene } }));
  const responses = [
    { content: defaultProbeResponse(), finishReason: "stop" },
    sceneResponse({ location: "Quay", present: ["npc:1"] }),
    sceneResponse({ location: "Pier" }),
    sceneResponse({ location: "Pier", present: [] }),
  ];
  let index = 0;
  const host = finishHost(t, await setup({ "conn-1": { chat: () => responses[index++] } }));
  const created = await createCampaign(host.invoke);
  const campaignId = created.campaign.id;
  await openCampaign(host.invoke, campaignId, "req-open");
  const first = await commitAct(host.invoke, campaignId, "req-scene-1", "req-open", {
    kind: "say",
    text: "Go.",
  });
  assert.deepEqual(host.documents.peek(first.turnId).data.stateAfter.scene, {
    location: "Quay",
    presentIds: ["npc:1"],
  });
  const second = await commitAct(host.invoke, campaignId, "req-scene-2", "req-scene-1", {
    kind: "say",
    text: "Look.",
  });
  assert.deepEqual(host.documents.peek(second.turnId).data.stateAfter.scene, {
    location: "Pier",
    presentIds: ["npc:1"],
  });
  const third = await commitAct(host.invoke, campaignId, "req-scene-3", "req-scene-2", {
    kind: "say",
    text: "Wait.",
  });
  assert.deepEqual(host.documents.peek(third.turnId).data.stateAfter.scene, {
    location: "Pier",
    presentIds: [],
  });
});

test("an unverified act whose Progress write landed replays as committed without a model call", async (t) => {
  let calls = 0;
  const host = finishHost(
    t,
    await setup({
      "conn-1": {
        chat: () => {
          calls += 1;
          return calls === 1
            ? { content: defaultProbeResponse(), finishReason: "stop" }
            : responseOk(actResponse());
        },
      },
    }),
  );
  const created = await createCampaign(host.invoke);
  const campaignId = created.campaign.id;
  await openCampaign(host.invoke, campaignId, "req-open");
  const progressId = progressIdFor(campaignId);
  const requestId = "req-act-landed";
  const action = { kind: "say", text: "Landed." };
  const landed = (nodes) => nodes.some((entry) => entry.requestId === requestId);
  host.documents.faults.add({
    op: "update",
    when: (input) => input.id === progressId && input.data.inflight === null && landed(input.data.nodes),
    mode: "error_after_write",
    times: 1,
  });
  host.documents.faults.add({
    op: "getById",
    when: (input, current) => input.id === progressId && current !== null && landed(current.data.nodes),
    mode: "error",
    times: 1,
  });
  const started = await startAct(host.invoke, campaignId, requestId, "req-open", action);
  assert.equal(started.status, 202, JSON.stringify(started.body));
  const settled = await waitForOpeningJob(host.invoke, started.body.jobId);
  assert.equal(settled.body.status, "failed");
  assert.equal(settled.body.error.code, "publication_unverified");

  const callsBefore = host.models.calls.chatComplete;
  const replay = await startAct(host.invoke, campaignId, requestId, "req-open", action);
  assert.equal(replay.status, 200, JSON.stringify(replay.body));
  assert.deepEqual(replay.body, { status: "committed", turnId: started.body.turnId });
  assert.equal(host.models.calls.chatComplete, callsBefore);
  assert.ok(host.documents.peek(started.body.turnId), "the committed Turn body exists");
});

test("an unverified act whose Progress write did not land replays as interrupted without a model call", async (t) => {
  let calls = 0;
  const host = finishHost(
    t,
    await setup({
      "conn-1": {
        chat: () => {
          calls += 1;
          return calls === 1
            ? { content: defaultProbeResponse(), finishReason: "stop" }
            : responseOk(actResponse());
        },
      },
    }),
  );
  const created = await createCampaign(host.invoke);
  const campaignId = created.campaign.id;
  const opened = await openCampaign(host.invoke, campaignId, "req-open");
  const progressId = progressIdFor(campaignId);
  const requestId = "req-act-unlanded";
  const action = { kind: "say", text: "Never lands." };
  const landed = (nodes) => nodes.some((entry) => entry.requestId === requestId);
  host.documents.faults.add({
    op: "update",
    when: (input) => input.id === progressId && input.data.inflight === null && landed(input.data.nodes),
    mode: "error",
    times: 1,
  });
  // Count only reads that see this request's marker: the first starts publication, the second is the re-read.
  let markerReads = 0;
  host.documents.faults.add({
    op: "getById",
    when: (input, current) => {
      if (input.id !== progressId || current?.data?.inflight?.requestId !== requestId) return false;
      markerReads += 1;
      return markerReads === 2;
    },
    mode: "error",
    times: 1,
  });
  const started = await startAct(host.invoke, campaignId, requestId, "req-open", action);
  assert.equal(started.status, 202, JSON.stringify(started.body));
  const settled = await waitForOpeningJob(host.invoke, started.body.jobId);
  assert.equal(settled.body.error.code, "publication_unverified");
  assert.equal(
    host.documents.peek(started.body.turnId) !== null,
    true,
    "the unindexed body waits for recovery",
  );

  const callsBefore = host.models.calls.chatComplete;
  const replay = await startAct(host.invoke, campaignId, requestId, "req-open", action);
  assert.equal(replay.status, 409, JSON.stringify(replay.body));
  assert.equal(replay.body.error, "interrupted");
  assert.equal(host.models.calls.chatComplete, callsBefore);
  assert.equal(host.documents.peek(started.body.turnId), null, "recovery removes the unindexed body");
  const progress = host.documents.peek(progressId).data;
  assert.equal(progress.inflight, null);
  assert.equal(progress.headTurnId, opened.turnId);
  assert.equal(progress.nodes.length, 1);
});

test("Try without a check repairs once and commits, or fails twice with no Turn", async (t) => {
  let repairCalls = 0;
  const repairResponses = [
    () => ({ content: defaultProbeResponse(), finishReason: "stop" }),
    () => responseOk(actResponse()),
    () => tryCheckResponse(),
  ];
  const repairHost = finishHost(
    t,
    await setup({
      "conn-1": {
        chat: () => {
          const entry = repairResponses[repairCalls];
          repairCalls += 1;
          return entry();
        },
      },
    }),
  );
  const created = await createCampaign(repairHost.invoke);
  const campaignId = created.campaign.id;
  await openCampaign(repairHost.invoke, campaignId, "req-open");
  const repaired = await commitAct(repairHost.invoke, campaignId, "req-try-repair", "req-open", {
    kind: "try",
    text: "Force the lock.",
  });
  assert.equal(repairHost.models.calls.chatComplete, 3, "one opening call and two Try calls");
  assert.equal(repairCalls, 3);
  const repairedTurn = repairHost.documents.peek(repaired.turnId).data;
  assert.equal(repairedTurn.kind, "act");
  assert.equal(repairedTurn.request.action.kind, "try");
  assert.ok(repairedTurn.stateAfter.pendingCheck);
  assert.equal(repairedTurn.model.repairAttempted, true);
  assert.equal(repairedTurn.model.repairSucceeded, true);

  let failCalls = 0;
  const failResponses = [
    () => ({ content: defaultProbeResponse(), finishReason: "stop" }),
    () => responseOk(actResponse()),
    () => responseOk(actResponse()),
  ];
  const failHost = finishHost(
    t,
    await setup({
      "conn-1": {
        chat: () => {
          const entry = failResponses[failCalls];
          failCalls += 1;
          return entry();
        },
      },
    }),
  );
  const failCreated = await createCampaign(failHost.invoke);
  const failCampaign = failCreated.campaign.id;
  const failOpened = await openCampaign(failHost.invoke, failCampaign, "req-open");
  const failed = await startAct(failHost.invoke, failCampaign, "req-try-fail", "req-open", {
    kind: "try",
    text: "Force the lock.",
  });
  assert.equal(failed.status, 202, JSON.stringify(failed.body));
  const settled = await waitForOpeningJob(failHost.invoke, failed.body.jobId);
  assert.equal(settled.body.status, "failed");
  assert.equal(settled.body.error.code, "semantic_invalid");
  assert.equal(failHost.models.calls.chatComplete, 3, "two Try calls after the opening");
  assert.equal(failCalls, 3);
  assert.equal(recordsOfKind(failHost.documents, "turn").length, 1);
  const progress = failHost.documents.peek(progressIdFor(failCampaign)).data;
  assert.equal(progress.headTurnId, failOpened.turnId);
  assert.equal(progress.inflight, null);
  assert.equal(progress.nodes.length, 1);
});

test("pending checks stay hidden in public views and corrections copy them byte-for-byte", async (t) => {
  const offer = { ...CHECK_OFFER, pressureId: "pressure:1" };
  const { host, campaignId, tried, tryTurn, pendingCheck, seed } = await hostAtPendingCheck(t, {
    offer,
  });
  assert.equal(tryTurn.storyPoint, 2);
  assert.equal(pendingCheck.id, `check:2:${tryTurn.stateAfter.rngKey.slice(0, 12)}:0`);
  assert.equal(pendingCheck.id, checkIdFor(2, tryTurn.stateAfter.rngKey));
  assert.deepEqual(
    pendingCheck.result,
    rollCheck({
      seed,
      checkId: pendingCheck.id,
      offer: pendingCheck.offer,
      sha256: sha256Hex,
    }),
  );
  const progress = host.documents.peek(progressIdFor(campaignId)).data;
  assert.equal(progress.nodes[1].offeredCheckId, pendingCheck.id);
  assert.equal(progress.nodes[1].revealedCheckId, null);

  const callsBefore = host.models.calls.chatComplete;
  const tryView = await host.invoke("GET", `/campaigns/${campaignId}/turns/${tried.turnId}`);
  const jobView = await host.invoke("GET", `/jobs/${tried.jobId}`);
  const detail = await host.invoke("GET", `/campaigns/${campaignId}`);
  const plans = await host.invoke("GET", `/campaigns/${campaignId}/plans`);
  const actReplay = await startAct(host.invoke, campaignId, "req-try", "req-open", {
    kind: "try",
    text: "Force the lock.",
  });
  for (const [label, response] of [
    ["try turn view", tryView],
    ["try job view", jobView],
    ["campaign detail", detail],
    ["show plans", plans],
    ["try replay", actReplay],
  ]) {
    assert.equal(response.status, 200, `${label}: ${JSON.stringify(response.body)}`);
    assertNoResultKeys(response.body, label);
    if (label !== "show plans") assertNoHiddenKeys(response.body, label);
  }
  const publicPending = detail.body.headTurn.stateAfter.pendingCheck;
  assert.ok(publicPending);
  assert.deepEqual(Object.keys(publicPending).sort(), ["id", "onCost", "onMiss", "percent", "stake", "tier"]);
  assert.equal(publicPending.id, pendingCheck.id);
  assert.equal(publicPending.tier, null);
  assert.equal(publicPending.stake, pendingCheck.offer.stake);
  assert.equal(publicPending.onCost, pendingCheck.offer.onCost);
  assert.equal(publicPending.onMiss, pendingCheck.offer.onMiss);
  const pendingPercent =
    publicPending.percent.success + publicPending.percent.cost + publicPending.percent.miss;
  assert.equal(Number.isInteger(publicPending.percent.success), true);
  assert.ok(Math.abs(pendingPercent - 100) <= 1);
  assert.deepEqual(tryView.body.turn.check, publicPending);
  assert.deepEqual(tryView.body.turn.stateAfter.pendingCheck, publicPending);

  const correctionBody = {
    requestId: "req-corr-pending",
    expectedHeadRequestId: "req-try",
    edits: [{ kind: "scene", changes: { location: "East quay" } }],
  };
  const corrected = await host.invoke("POST", `/campaigns/${campaignId}/corrections`, correctionBody);
  assert.equal(corrected.status, 200, JSON.stringify(corrected.body));
  assert.equal(host.models.calls.chatComplete, callsBefore);
  const correctedTurn = host.documents.peek(corrected.body.turnId).data;
  assert.equal(
    canonicalJson(correctedTurn.stateAfter.pendingCheck),
    canonicalJson(tryTurn.stateAfter.pendingCheck),
  );
  assert.equal(canonicalJson(correctedTurn.stateAfter.pendingCheck), canonicalJson(pendingCheck));
  const correctionReplay = await host.invoke("POST", `/campaigns/${campaignId}/corrections`, correctionBody);
  assert.equal(correctionReplay.status, 200, JSON.stringify(correctionReplay.body));
  assert.deepEqual(correctionReplay.body, { status: "committed", turnId: corrected.body.turnId });
  const correctedView = await host.invoke("GET", `/campaigns/${campaignId}/turns/${corrected.body.turnId}`);
  const detailAfter = await host.invoke("GET", `/campaigns/${campaignId}`);
  assert.equal(correctedView.body.turn.action, null, "correction head has no act action");
  assert.equal(
    correctedView.body.turn.checkAction,
    "Force the lock.",
    "correction head keeps the offering action",
  );
  assert.equal(detailAfter.body.headTurn.action, null, "detail correction head has no act action");
  assert.equal(
    detailAfter.body.headTurn.checkAction,
    "Force the lock.",
    "detail correction head keeps the offering action",
  );
  assert.equal(tryView.body.turn.checkAction, "Force the lock.", "offering Turn exposes its check action");
  for (const [label, response] of [
    ["correction start", corrected],
    ["correction replay", correctionReplay],
    ["correction turn view", correctedView],
    ["campaign detail after correction", detailAfter],
  ]) {
    assert.equal(response.status, 200, `${label}: ${JSON.stringify(response.body)}`);
    assertNoResultKeys(response.body, label);
    assertNoHiddenKeys(response.body, label);
  }
  assert.ok(correctedView.body.turn.stateAfter.pendingCheck);
  assert.equal(JSON.stringify(correctedView.body).includes(JSON.stringify(pendingCheck.result.dice)), false);

  const turnsBefore = recordsOfKind(host.documents, "turn").length;
  for (const status of ["resolved", "dormant"]) {
    const guarded = await host.invoke("POST", `/campaigns/${campaignId}/corrections`, {
      requestId: `req-guard-${status}`,
      expectedHeadRequestId: "req-corr-pending",
      edits: [{ kind: "pressure", id: "pressure:1", changes: { status } }],
    });
    assert.equal(guarded.status, 400, JSON.stringify(guarded.body));
    assert.equal(guarded.body.error, "invalid_input");
    assert.ok(guarded.body.issues.some((entry) => entry.code === "invalid_transition"));
  }
  assert.equal(recordsOfKind(host.documents, "turn").length, turnsBefore);
  assert.equal(host.documents.peek(progressIdFor(campaignId)).data.headTurnId, corrected.body.turnId);
  assert.equal(host.models.calls.chatComplete, callsBefore);
  assert.ok(host.documents.peek(tried.turnId).data.stateAfter.pendingCheck.result);
});

test("a correction preserves the pending result for a later Roll", async (t) => {
  const { host, campaignId, tryTurn, pendingCheck } = await hostAtPendingCheck(t, {
    after: [responseOk(actResponse())],
  });
  const corrected = await host.invoke("POST", `/campaigns/${campaignId}/corrections`, {
    requestId: "req-corr-roll",
    expectedHeadRequestId: "req-try",
    edits: [{ kind: "pressure", id: "pressure:1", changes: { goal: "Keep the quay closed." } }],
  });
  assert.equal(corrected.status, 200, JSON.stringify(corrected.body));
  const correctedTurn = host.documents.peek(corrected.body.turnId).data;
  assert.equal(canonicalJson(correctedTurn.stateAfter.pendingCheck), canonicalJson(pendingCheck));
  const rolled = await startRoll(
    host.invoke,
    campaignId,
    "req-roll-after-corr",
    "req-corr-roll",
    pendingCheck.id,
  );
  assert.equal(rolled.status, 202, JSON.stringify(rolled.body));
  const settled = await waitForOpeningJob(host.invoke, rolled.body.jobId);
  assert.equal(settled.body.status, "committed", JSON.stringify(settled.body));
  const rollTurn = host.documents.peek(rolled.body.turnId).data;
  assert.equal(rollTurn.parentId, corrected.body.turnId);
  assert.equal(rollTurn.storyPoint, tryTurn.storyPoint + 1);
  assert.deepEqual(rollTurn.roll, { checkId: pendingCheck.id, ...pendingCheck.result });
  assert.equal(rollTurn.stateAfter.pendingCheck, null);
  const rollView = await host.invoke("GET", `/campaigns/${campaignId}/turns/${rolled.body.turnId}`);
  assert.equal(rollView.status, 200, JSON.stringify(rollView.body));
  assertNoHiddenKeys(rollView.body, "roll after correction view");
  assert.deepEqual(rollView.body.turn.roll, rollTurn.roll);
});

test("an interrupted Back off replays as interrupted without revealing or rerolling", async (t) => {
  const { host, campaignId, tried, pendingCheck } = await hostAtPendingCheck(t);
  const requestId = "req-back-off-interrupted";
  const tuple = {
    kind: "back_off",
    parentRequestId: "req-try",
    expectedHeadRequestId: "req-try",
    regenerateTargetRequestId: null,
    checkId: pendingCheck.id,
  };
  const progressRecord = host.documents.peek(progressIdFor(campaignId));
  const progress = progressRecord.data;
  progress.inflight = {
    requestId,
    requestHash: hashTuple(tuple),
    turnId: "tavola:turn:00000000-0000-4000-8000-000000000099",
    kind: "back_off",
    parentId: tried.turnId,
    guardHeadTurnId: tried.turnId,
    regenerateTargetId: null,
    startedAt: NOW,
  };
  await host.documents.store.update({
    id: progressRecord.id,
    packageId: "tavola",
    expectedRevision: progressRecord.revision,
    name: progressRecord.name,
    description: "",
    data: progress,
    updatedAt: NOW,
  });
  const callsBefore = host.models.calls.chatComplete;
  const replay = await startBackOff(host.invoke, campaignId, requestId, "req-try", pendingCheck.id);
  assert.equal(replay.status, 409, JSON.stringify(replay.body));
  assert.equal(replay.body.error, "interrupted");
  assert.equal(host.models.calls.chatComplete, callsBefore);
  const after = host.documents.peek(progressIdFor(campaignId)).data;
  assert.equal(after.inflight, null);
  assert.equal(after.headTurnId, tried.turnId);
  assert.equal(
    after.nodes.some((node) => node.requestId === requestId),
    false,
  );
  assert.ok(after.interrupted.some((entry) => entry.requestId === requestId));
  const headTurn = host.documents.peek(tried.turnId).data;
  assert.equal(canonicalJson(headTurn.stateAfter.pendingCheck), canonicalJson(pendingCheck));
});

test("a pending check blocks Say, Do, and Try with check_pending and no writes or model calls", async (t) => {
  const { host, campaignId, tried, pendingCheck } = await hostAtPendingCheck(t);
  const callsBefore = host.models.calls.chatComplete;
  const writesBefore = writeCounts(host.documents);
  const turnsBefore = recordsOfKind(host.documents, "turn").length;
  const actions = [
    { kind: "say", text: "Wait." },
    { kind: "do", text: "Climb the wall." },
    { kind: "try", text: "Break the lock." },
  ];
  for (const action of actions) {
    const blocked = await startAct(host.invoke, campaignId, `req-blocked-${action.kind}`, "req-try", action);
    assert.equal(blocked.status, 409, JSON.stringify(blocked.body));
    assert.equal(blocked.body.error, "check_pending");
    assert.equal(blocked.body.checkId, pendingCheck.id);
  }
  assert.equal(host.models.calls.chatComplete, callsBefore);
  assert.deepEqual(writeCounts(host.documents), writesBefore);
  assert.equal(recordsOfKind(host.documents, "turn").length, turnsBefore);
  const progress = host.documents.peek(progressIdFor(campaignId)).data;
  assert.equal(progress.headTurnId, tried.turnId);
  assert.equal(progress.inflight, null);
});

test("Roll reveals the stored result once, replays after restart, and stays in the next prompt", async (t) => {
  const { host, campaignId, tried, pendingCheck, seed } = await hostAtPendingCheck(t, {
    after: [responseOk(actResponse()), responseOk(actResponse())],
  });
  const checkId = pendingCheck.id;
  const rollRequestId = "req-roll-1";
  const started = await startRoll(host.invoke, campaignId, rollRequestId, "req-try", checkId);
  assert.equal(started.status, 202, JSON.stringify(started.body));
  const settled = await waitForOpeningJob(host.invoke, started.body.jobId);
  assert.equal(settled.body.status, "committed", JSON.stringify(settled.body));
  assert.equal(host.models.calls.chatComplete, 3);
  const rollTurnId = started.body.turnId;
  const rollTurn = host.documents.peek(rollTurnId).data;
  const tuple = {
    kind: "roll",
    parentRequestId: "req-try",
    expectedHeadRequestId: "req-try",
    regenerateTargetRequestId: null,
    checkId,
  };
  assert.equal(rollTurn.kind, "roll");
  assert.equal(rollTurn.parentId, tried.turnId);
  assert.equal(rollTurn.storyPoint, 3);
  assert.equal(rollTurn.requestId, rollRequestId);
  assert.equal(rollTurn.requestHash, hashTuple(tuple));
  assert.deepEqual(rollTurn.request, tuple);
  assert.deepEqual(rollTurn.roll, { checkId, ...pendingCheck.result });
  assert.deepEqual(rollTurn.response.check, pendingCheck.offer);
  assert.equal(rollTurn.backOff, null);
  assert.equal(rollTurn.stateAfter.pendingCheck, null);
  assert.equal(rollTurn.stateAfter.rngKey, expectedRngKey(seed, rollTurnId));
  assert.equal(rollTurn.stateAfter.storyPoint, 3);
  const progress = host.documents.peek(progressIdFor(campaignId)).data;
  const rollNode = progress.nodes[progress.nodes.length - 1];
  assert.equal(progress.headTurnId, rollTurnId);
  assert.equal(rollNode.kind, "roll");
  assert.equal(rollNode.revealedCheckId, checkId);
  assert.equal(rollNode.offeredCheckId, null);

  const rollPrompt = host.models.calls.chatInputs[2].messages[1].content;
  assert.ok(rollPrompt.includes(`Revealed dice: ${pendingCheck.result.dice.join(", ")}`));
  assert.ok(rollPrompt.includes(`Total: ${pendingCheck.result.total}`));
  assert.ok(rollPrompt.includes("Stake: Cross the river"));

  const rollView = await host.invoke("GET", `/campaigns/${campaignId}/turns/${rollTurnId}`);
  assert.equal(rollView.status, 200);
  assertNoHiddenKeys(rollView.body, "roll turn view");
  assert.equal(rollView.body.turn.stateAfter.rngKey, undefined);
  assert.deepEqual(rollView.body.turn.roll, rollTurn.roll);
  assert.equal(rollView.body.turn.check.id, checkId);
  assert.equal(rollView.body.turn.check.tier, null);
  assert.equal(rollView.body.turn.check.stake, pendingCheck.offer.stake);
  assert.equal(rollView.body.turn.check.onCost, pendingCheck.offer.onCost);
  assert.equal(rollView.body.turn.check.onMiss, pendingCheck.offer.onMiss);
  assert.equal(typeof rollView.body.turn.check.percent.success, "number");
  assert.equal("offer" in rollView.body.turn.check, false);
  assert.equal(rollView.body.turn.roll.checkId, checkId);
  assert.equal(rollView.body.turn.backOff, null);
  assert.equal(rollView.body.turn.stateAfter.pendingCheck, null);

  const callsBeforeReplay = host.models.calls.chatComplete;
  const replay = await startRoll(host.invoke, campaignId, rollRequestId, "req-try", checkId);
  assert.equal(replay.status, 200, JSON.stringify(replay.body));
  assert.deepEqual(replay.body, { status: "committed", turnId: rollTurnId });
  assert.equal(host.models.calls.chatComplete, callsBeforeReplay);
  assert.equal(host.documents.peek(progressIdFor(campaignId)).data.nodes.length, progress.nodes.length);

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
  const restartReplay = await app2.invoke(
    "POST",
    `/campaigns/${campaignId}/roll`,
    resolvingBody(rollRequestId, "req-try", checkId),
  );
  assert.equal(restartReplay.status, 200, JSON.stringify(restartReplay.body));
  assert.deepEqual(restartReplay.body, { status: "committed", turnId: rollTurnId });
  assert.equal(models2.calls.chatComplete, 0);

  const staleHead = await startRoll(host.invoke, campaignId, "req-roll-late", "req-try", checkId);
  assert.equal(staleHead.status, 409);
  assert.equal(staleHead.body.error, "head_conflict");
  const sameHead = await startRoll(host.invoke, campaignId, "req-roll-late-2", rollRequestId, checkId);
  assert.equal(sameHead.status, 409);
  assert.equal(sameHead.body.error, "check_not_pending");
  assert.equal(host.models.calls.chatComplete, callsBeforeReplay);

  const nextAct = await commitAct(host.invoke, campaignId, "req-next", rollRequestId, {
    kind: "say",
    text: "Continue.",
  });
  const nextPrompt = host.models.calls.chatInputs[3].messages[1].content;
  assert.ok(nextPrompt.includes("(Roll)"));
  assert.ok(
    nextPrompt.includes(
      `Roll: dice ${pendingCheck.result.dice.join(", ")}. Total: ${pendingCheck.result.total}.`,
    ),
  );
  const nextTurn = host.documents.peek(nextAct.turnId).data;
  assert.equal(nextTurn.stateAfter.pendingCheck, null);
});

test("cancelling a running Roll keeps the pending check for a fresh Roll", async (t) => {
  let resolveLate;
  const late = new Promise((resolve) => {
    resolveLate = resolve;
  });
  const { host, campaignId, tried, pendingCheck } = await hostAtPendingCheck(t, {
    after: [() => late, responseOk(actResponse())],
  });
  const checkId = pendingCheck.id;
  const turnsBefore = recordsOfKind(host.documents, "turn").length;
  const started = await startRoll(host.invoke, campaignId, "req-roll-cancel", "req-try", checkId);
  assert.equal(started.status, 202, JSON.stringify(started.body));
  await waitForCondition(() => host.models.calls.chatComplete === 3, "pending roll call");
  const cancel = await host.invoke("POST", `/jobs/${started.body.jobId}/cancel`);
  assert.equal(cancel.status, 200, JSON.stringify(cancel.body));
  assert.equal(cancel.body.status, "cancelled");
  assert.equal(cancel.body.turnId, undefined);
  const afterCancel = host.documents.peek(progressIdFor(campaignId)).data;
  assert.equal(afterCancel.inflight, null);
  assert.equal(afterCancel.headTurnId, tried.turnId);
  assert.equal(recordsOfKind(host.documents, "turn").length, turnsBefore);
  resolveLate(responseOk(actResponse()));
  await new Promise((resolve) => setTimeout(resolve, 25));
  assert.equal(recordsOfKind(host.documents, "turn").length, turnsBefore);
  const afterLate = host.documents.peek(progressIdFor(campaignId)).data;
  assert.equal(JSON.stringify(afterLate), JSON.stringify(afterCancel));
  const headTurn = host.documents.peek(tried.turnId).data;
  assert.equal(canonicalJson(headTurn.stateAfter.pendingCheck), canonicalJson(pendingCheck));

  const fresh = await startRoll(host.invoke, campaignId, "req-roll-fresh", "req-try", checkId);
  assert.equal(fresh.status, 202, JSON.stringify(fresh.body));
  const settled = await waitForOpeningJob(host.invoke, fresh.body.jobId);
  assert.equal(settled.body.status, "committed", JSON.stringify(settled.body));
  const freshTurn = host.documents.peek(fresh.body.turnId).data;
  assert.deepEqual(freshTurn.roll, { checkId, ...pendingCheck.result });
  assert.equal(freshTurn.stateAfter.pendingCheck, null);
  assert.equal(host.documents.peek(progressIdFor(campaignId)).data.headTurnId, fresh.body.turnId);
});

test("Back off clears the pending check without revealing the abandoned result", async (t) => {
  const { host, campaignId, tried, tryTurn, pendingCheck, seed } = await hostAtPendingCheck(t, {
    after: [responseOk(actResponse())],
  });
  const checkId = pendingCheck.id;
  const parentBefore = canonicalJson(tryTurn.stateAfter.pendingCheck);
  const started = await startBackOff(host.invoke, campaignId, "req-back-off", "req-try", checkId);
  assert.equal(started.status, 202, JSON.stringify(started.body));
  const settled = await waitForOpeningJob(host.invoke, started.body.jobId);
  assert.equal(settled.body.status, "committed", JSON.stringify(settled.body));
  assert.equal(host.models.calls.chatComplete, 3);
  const turnId = started.body.turnId;
  const turn = host.documents.peek(turnId).data;
  const tuple = {
    kind: "back_off",
    parentRequestId: "req-try",
    expectedHeadRequestId: "req-try",
    regenerateTargetRequestId: null,
    checkId,
  };
  assert.equal(turn.kind, "back_off");
  assert.equal(turn.parentId, tried.turnId);
  assert.equal(turn.storyPoint, 3);
  assert.equal(turn.requestHash, hashTuple(tuple));
  assert.deepEqual(turn.request, tuple);
  assert.deepEqual(turn.backOff, { checkId });
  assert.equal(turn.roll, null);
  assert.equal(turn.response.check, undefined);
  assert.equal(turn.stateAfter.pendingCheck, null);
  assert.equal(turn.stateAfter.rngKey, expectedRngKey(seed, turnId));
  assertNoResultKeys(turn, "raw back off turn");
  for (const hidden of ['"dice"', '"total"', '"band"']) {
    assert.equal(JSON.stringify(turn).includes(hidden), false, `raw back off turn leaked ${hidden}`);
  }

  const promptUser = host.models.calls.chatInputs[2].messages[1].content;
  assert.ok(promptUser.includes(CHECK_OFFER.stake));
  assert.equal(
    /dice|total|band|outcome|revealed/i.test(promptUser),
    false,
    "back off prompt hides the abandoned result",
  );
  assert.equal(promptUser.includes(CHECK_OFFER.onCost), false);
  assert.equal(promptUser.includes(CHECK_OFFER.onMiss), false);

  const jobView = await host.invoke("GET", `/jobs/${started.body.jobId}`);
  const turnViewResponse = await host.invoke("GET", `/campaigns/${campaignId}/turns/${turnId}`);
  const replay = await startBackOff(host.invoke, campaignId, "req-back-off", "req-try", checkId);
  assert.equal(jobView.status, 200, JSON.stringify(jobView.body));
  assert.equal(turnViewResponse.status, 200, JSON.stringify(turnViewResponse.body));
  assert.equal(replay.status, 200, JSON.stringify(replay.body));
  assert.deepEqual(replay.body, { status: "committed", turnId });
  for (const [label, response] of [
    ["back off job view", jobView],
    ["back off turn view", turnViewResponse],
    ["back off replay", replay],
  ]) {
    assertNoResultKeys(response.body, label);
    assertNoHiddenKeys(response.body, label);
  }
  assert.equal(turnViewResponse.body.turn.kind, "back_off");
  assert.deepEqual(turnViewResponse.body.turn.backOff, { checkId });
  assert.equal(turnViewResponse.body.turn.roll, null);
  assert.equal(turnViewResponse.body.turn.check, null);
  assert.equal(turnViewResponse.body.turn.stateAfter.pendingCheck, null);
  assert.equal(host.models.calls.chatComplete, 3);
  const parentAfter = host.documents.peek(tried.turnId).data;
  assert.equal(canonicalJson(parentAfter.stateAfter.pendingCheck), parentBefore);
  assert.ok(parentAfter.stateAfter.pendingCheck.result);
});

test("a linked Miss advances the pressure clock once and carries a full-clock trigger to the next Act", async (t) => {
  const MISS_SEED = "cd1add4065f5d41ad528607ada1b2b35";
  const offer = { ...CHECK_OFFER, pressureId: "pressure:1" };
  const expectedCheckIds = [
    "check:2:89fef7183ef1:0",
    "check:4:5fe7ff078cff:0",
    "check:6:83adb7250779:0",
    "check:8:598cb3d56f38:0",
  ];
  const after = [responseOk(actResponse())];
  for (let cycle = 2; cycle <= 4; cycle += 1) {
    after.push(tryCheckResponse(offer));
    after.push(responseOk(actResponse()));
  }
  after.push(responseOk(actResponse()));
  const { host, campaignId, tried, pendingCheck } = await hostAtPendingCheck(t, {
    offer,
    after,
    tryRequestId: "req-try-1",
    serviceOptions: { randomUUID: fixedUuidSequence(), randomSeed: () => MISS_SEED },
  });
  assert.equal(pendingCheck.id, expectedCheckIds[0]);
  assert.equal(pendingCheck.result.band, "miss");

  let currentPending = pendingCheck;
  let headRequestId = "req-try-1";
  const filledByCycle = [1, 3, 4, 4];
  const statusByCycle = ["active", "active", "triggered", "triggered"];
  for (let cycle = 1; cycle <= 4; cycle += 1) {
    const rollRequestId = `req-roll-${cycle}`;
    const started = await startRoll(host.invoke, campaignId, rollRequestId, headRequestId, currentPending.id);
    assert.equal(started.status, 202, JSON.stringify(started.body));
    const settled = await waitForOpeningJob(host.invoke, started.body.jobId);
    assert.equal(settled.body.status, "committed", JSON.stringify(settled.body));
    const rollTurn = host.documents.peek(started.body.turnId).data;
    assert.equal(rollTurn.roll.band, "miss");
    const pressure = rollTurn.stateAfter.pressures.find((entry) => entry.id === "pressure:1");
    assert.equal(pressure.clock.filled, filledByCycle[cycle - 1]);
    assert.equal(pressure.status, statusByCycle[cycle - 1]);
    if (cycle === 1) {
      assert.deepEqual(rollTurn.stateAfter.causeLog, [
        {
          storyPoint: 3,
          pressureId: "pressure:1",
          ref: expectedCheckIds[0],
          cause: "check_miss",
          filled: 1,
          segments: 4,
        },
      ]);
      assert.equal(pressure.lastMoveStoryPoint, 1);
      assert.equal(rollTurn.move, null);
      assert.deepEqual(rollTurn.stateAfter.carriedEvents, []);
    } else if (cycle === 2) {
      assert.deepEqual(rollTurn.stateAfter.causeLog, [
        {
          storyPoint: 3,
          pressureId: "pressure:1",
          ref: expectedCheckIds[0],
          cause: "check_miss",
          filled: 1,
          segments: 4,
        },
        {
          storyPoint: 5,
          pressureId: "pressure:1",
          ref: expectedCheckIds[1],
          cause: "check_miss",
          filled: 2,
          segments: 4,
        },
        {
          storyPoint: 5,
          pressureId: "pressure:1",
          ref: "move:4:pressure:1",
          cause: "move_offscreen",
          filled: 3,
          segments: 4,
        },
      ]);
      assert.equal(pressure.lastMoveStoryPoint, 5);
      assert.deepEqual(rollTurn.move, {
        id: "move:4:pressure:1",
        pressureId: "pressure:1",
        text: "Close the gates",
        delivery: 2,
        outcome: "offscreen",
      });
      assert.deepEqual(rollTurn.stateAfter.carriedEvents, [
        {
          kind: "move_offscreen",
          pressureId: "pressure:1",
          text: "Close the gates",
          storyPoint: 5,
          ref: "move:4:pressure:1",
        },
      ]);
      assert.equal(rollTurn.stateAfter.pendingMove, null);
    } else if (cycle === 3) {
      assert.equal(rollTurn.stateAfter.causeLog.length, 4);
      assert.deepEqual(rollTurn.stateAfter.causeLog[3], {
        storyPoint: 7,
        pressureId: "pressure:1",
        ref: expectedCheckIds[2],
        cause: "check_miss",
        filled: 4,
        segments: 4,
      });
      assert.equal(pressure.lastMoveStoryPoint, 5);
      assert.equal(rollTurn.move, null);
      assert.deepEqual(rollTurn.stateAfter.carriedEvents, [
        {
          kind: "pressure_triggered",
          pressureId: "pressure:1",
          consequence: "The river is sealed.",
          storyPoint: 7,
          ref: expectedCheckIds[2],
        },
      ]);
      const triggeredView = await host.invoke("GET", `/campaigns/${campaignId}/turns/${started.body.turnId}`);
      assert.equal(triggeredView.status, 200, JSON.stringify(triggeredView.body));
      assert.equal("pressures" in triggeredView.body.turn.stateAfter, false);
      assert.equal("causeLog" in triggeredView.body.turn.stateAfter, false);
      assert.equal(JSON.stringify(triggeredView.body).includes("The river is sealed."), false);
      const triggeredPlans = await host.invoke("GET", `/campaigns/${campaignId}/plans`);
      assert.equal(triggeredPlans.status, 200, JSON.stringify(triggeredPlans.body));
      const planPressure = triggeredPlans.body.pressures.find((entry) => entry.id === "pressure:1");
      assert.equal(planPressure.status, "triggered");
      assert.equal(planPressure.consequence, "The river is sealed.");
      assert.deepEqual(triggeredPlans.body.causeLog, rollTurn.stateAfter.causeLog.slice(-10));
    } else {
      assert.equal(rollTurn.stateAfter.causeLog.length, 4);
      assert.equal(pressure.lastMoveStoryPoint, 5);
      assert.equal(rollTurn.move, null);
      assert.deepEqual(rollTurn.stateAfter.carriedEvents, []);
      assert.equal(rollTurn.stateAfter.pendingMove, null);
    }
    if (cycle < 4) {
      const nextTryRequestId = `req-try-${cycle + 1}`;
      const tryStarted = await startAct(host.invoke, campaignId, nextTryRequestId, rollRequestId, {
        kind: "try",
        text: `Try ${cycle + 1}.`,
      });
      assert.equal(tryStarted.status, 202, JSON.stringify(tryStarted.body));
      const trySettled = await waitForOpeningJob(host.invoke, tryStarted.body.jobId);
      assert.equal(trySettled.body.status, "committed", JSON.stringify(trySettled.body));
      const tryTurn = host.documents.peek(trySettled.body.turnId).data;
      currentPending = tryTurn.stateAfter.pendingCheck;
      assert.equal(currentPending.id, expectedCheckIds[cycle]);
      assert.deepEqual(
        currentPending.result,
        rollCheck({
          seed: MISS_SEED,
          checkId: currentPending.id,
          offer: currentPending.offer,
          sha256: sha256Hex,
        }),
      );
      assert.equal(currentPending.result.band, "miss");
      if (cycle === 1) {
        // Try 2 at story point 4 selects the pressure:1 world move.
        assert.ok(currentPending.offer.pressureId === "pressure:1");
        assert.deepEqual(tryTurn.move, {
          id: "move:4:pressure:1",
          pressureId: "pressure:1",
          text: "Close the gates",
          delivery: 1,
          outcome: "missing",
        });
        assert.deepEqual(tryTurn.stateAfter.pendingMove, {
          id: "move:4:pressure:1",
          pressureId: "pressure:1",
          text: "Close the gates",
          selectedStoryPoint: 4,
          deliveries: 1,
        });
        const try2Prompt = host.models.calls.chatInputs[3].messages[1].content;
        assert.ok(try2Prompt.includes("Move id: move:4:pressure:1"));
        assert.ok(try2Prompt.includes("Close the gates"));
      } else if (cycle === 2) {
        // Try 3 at story point 6 receives the offscreen event and clears it.
        assert.ok(currentPending.offer.pressureId === "pressure:1");
        assert.equal(tryTurn.move, null);
        assert.equal(tryTurn.stateAfter.pendingMove, null);
        assert.deepEqual(tryTurn.stateAfter.carriedEvents, []);
        const try3Prompt = host.models.calls.chatInputs[5].messages[1].content;
        assert.ok(try3Prompt.includes("move:4:pressure:1"));
        assert.ok(try3Prompt.includes("happened offscreen at story point 5: Close the gates"));
      } else {
        // Try 4 at story point 8 receives the trigger and loses the inactive link.
        assert.equal(currentPending.offer.pressureId, undefined);
        assert.equal(tryTurn.move, null);
        assert.deepEqual(tryTurn.stateAfter.carriedEvents, []);
        const try4Prompt = host.models.calls.chatInputs[7].messages[1].content;
        assert.ok(try4Prompt.includes("Pressure pressure:1 triggered at story point 7"));
        assert.ok(try4Prompt.includes("The river is sealed."));
      }
      headRequestId = nextTryRequestId;
    }
  }
  const nextAct = await commitAct(host.invoke, campaignId, "req-next", "req-roll-4", {
    kind: "say",
    text: "Face the flood.",
  });
  const nextPrompt = host.models.calls.chatInputs[9].messages[1].content;
  assert.equal(nextPrompt.includes("Carried events"), false);
  const nextTurn = host.documents.peek(nextAct.turnId).data;
  assert.deepEqual(nextTurn.stateAfter.carriedEvents, []);
  const triggered = nextTurn.stateAfter.pressures.find((entry) => entry.id === "pressure:1");
  assert.equal(triggered.status, "triggered");
  assert.equal(triggered.clock.filled, 4);
  assert.equal(recordsOfKind(host.documents, "turn").length, 10);
  assert.equal(tried.turnId, host.documents.peek(progressIdFor(campaignId)).data.nodes[1].turnId);
});

test("an unverified Roll whose Progress write landed replays as committed without a model call", async (t) => {
  const { host, campaignId, pendingCheck } = await hostAtPendingCheck(t, {
    after: [responseOk(actResponse())],
  });
  const progressId = progressIdFor(campaignId);
  const requestId = "req-roll-unverified";
  const checkId = pendingCheck.id;
  const landed = (nodes) => nodes.some((entry) => entry.requestId === requestId);
  host.documents.faults.add({
    op: "update",
    when: (input) => input.id === progressId && input.data.inflight === null && landed(input.data.nodes),
    mode: "error_after_write",
    times: 1,
  });
  host.documents.faults.add({
    op: "getById",
    when: (input, current) => input.id === progressId && current !== null && landed(current.data.nodes),
    mode: "error",
    times: 1,
  });
  const started = await startRoll(host.invoke, campaignId, requestId, "req-try", checkId);
  assert.equal(started.status, 202, JSON.stringify(started.body));
  const settled = await waitForOpeningJob(host.invoke, started.body.jobId);
  assert.equal(settled.body.status, "failed");
  assert.equal(settled.body.error.code, "publication_unverified");
  const callsBefore = host.models.calls.chatComplete;
  const replay = await startRoll(host.invoke, campaignId, requestId, "req-try", checkId);
  assert.equal(replay.status, 200, JSON.stringify(replay.body));
  assert.deepEqual(replay.body, { status: "committed", turnId: started.body.turnId });
  assert.equal(host.models.calls.chatComplete, callsBefore);
  assert.ok(host.documents.peek(started.body.turnId), "the committed Roll body exists");
  const progress = host.documents.peek(progressId).data;
  assert.equal(progress.headTurnId, started.body.turnId);
  assert.equal(progress.inflight, null);
});

test("a selected world move is delivered, acknowledged shown, and replayed without new selection or effects", async (t) => {
  let act3Prompt = "";
  let selectedMoveId = null;
  const host = finishHost(
    t,
    await setup({
      "conn-1": {
        chat: (messages, _options, callNumber) => {
          if (callNumber === 1) return { content: defaultProbeResponse(), finishReason: "stop" };
          if (callNumber <= 3) return responseOk(actResponse());
          act3Prompt = messages[messages.length - 1].content;
          const match = /Move id: (move:\d+:pressure:\d+)/u.exec(act3Prompt);
          selectedMoveId = match ? match[1] : null;
          return responseOk(
            actResponse({
              moveAck: { moveId: selectedMoveId, outcome: "shown" },
            }),
          );
        },
      },
    }),
  );
  const created = await createCampaign(host.invoke);
  const campaignId = created.campaign.id;
  await openCampaign(host.invoke, campaignId, "req-open");
  await commitAct(host.invoke, campaignId, "req-act-1", "req-open", { kind: "say", text: "One." });
  await commitAct(host.invoke, campaignId, "req-act-2", "req-act-1", { kind: "say", text: "Two." });
  const moved = await commitAct(host.invoke, campaignId, "req-act-3", "req-act-2", {
    kind: "say",
    text: "Three.",
  });
  assert.equal(selectedMoveId, "move:4:pressure:1");
  assert.equal(host.models.calls.chatComplete, 4);
  assert.ok(act3Prompt.includes("World move for this turn (established event):"));
  assert.ok(act3Prompt.includes("Move id: move:4:pressure:1"));
  assert.ok(act3Prompt.includes('"moveId": "move:4:pressure:1"'));
  assert.ok(act3Prompt.includes("Close the gates"));
  assert.ok(act3Prompt.includes("shown, changed, or deferred"));

  const turn = host.documents.peek(moved.turnId).data;
  assert.equal(turn.storyPoint, 4);
  assert.deepEqual(turn.move, {
    id: "move:4:pressure:1",
    pressureId: "pressure:1",
    text: "Close the gates",
    delivery: 1,
    outcome: "shown",
    ack: "shown",
  });
  const pressure = turn.stateAfter.pressures.find((entry) => entry.id === "pressure:1");
  assert.deepEqual(pressure.clock, { segments: 4, filled: 1 });
  assert.equal(pressure.lastMoveStoryPoint, 4);
  assert.equal(turn.stateAfter.pendingMove, null);
  assert.deepEqual(turn.stateAfter.carriedEvents, []);
  assert.deepEqual(turn.stateAfter.causeLog, [
    {
      storyPoint: 4,
      pressureId: "pressure:1",
      ref: "move:4:pressure:1",
      cause: "move_shown",
      filled: 1,
      segments: 4,
    },
  ]);

  const snapshotJson = canonicalJson(turn.stateAfter);
  const callsBeforeReplay = host.models.calls.chatComplete;
  const progressBeforeReplay = host.documents.peek(progressIdFor(campaignId)).data;
  const replay = await startAct(host.invoke, campaignId, "req-act-3", "req-act-2", {
    kind: "say",
    text: "Three.",
  });
  assert.equal(replay.status, 200, JSON.stringify(replay.body));
  assert.deepEqual(replay.body, { status: "committed", turnId: moved.turnId });
  assert.equal(host.models.calls.chatComplete, callsBeforeReplay);
  assert.equal(
    host.documents.peek(progressIdFor(campaignId)).data.nodes.length,
    progressBeforeReplay.nodes.length,
  );
  assert.equal(canonicalJson(host.documents.peek(moved.turnId).data.stateAfter), snapshotJson);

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
  const restartReplay = await app2.invoke(
    "POST",
    `/campaigns/${campaignId}/turns`,
    actBody("req-act-3", "req-act-2", { kind: "say", text: "Three." }),
  );
  assert.equal(restartReplay.status, 200, JSON.stringify(restartReplay.body));
  assert.deepEqual(restartReplay.body, { status: "committed", turnId: moved.turnId });
  assert.equal(models2.calls.chatComplete, 0);
  assert.equal(host.documents.peek(progressIdFor(campaignId)).data.headTurnId, moved.turnId);
  assert.equal(canonicalJson(host.documents.peek(moved.turnId).data.stateAfter), snapshotJson);

  const view = await host.invoke("GET", `/campaigns/${campaignId}/turns/${moved.turnId}`);
  assert.equal(view.status, 200, JSON.stringify(view.body));
  assert.equal(Object.hasOwn(view.body.turn, "move"), false);
  assert.equal("pendingMove" in view.body.turn.stateAfter, false);
  assert.equal("causeLog" in view.body.turn.stateAfter, false);
  assert.equal(JSON.stringify(view.body).includes("Close the gates"), false);
  const gmView = await host.invoke("GET", `/campaigns/${campaignId}/turns/${moved.turnId}?gm=1`);
  assert.equal(gmView.status, 200, JSON.stringify(gmView.body));
  assert.deepEqual(gmView.body.gm, {
    move: {
      id: "move:4:pressure:1",
      pressureId: "pressure:1",
      text: "Close the gates",
      delivery: 1,
      outcome: "shown",
      ack: "shown",
    },
  });
  assert.equal(JSON.stringify(gmView.body).includes("rngKey"), false);
  const plans = await host.invoke("GET", `/campaigns/${campaignId}/plans`);
  assert.equal(plans.status, 200, JSON.stringify(plans.body));
  assert.deepEqual(plans.body.causeLog, turn.stateAfter.causeLog);
  assert.deepEqual(plans.body.move, gmView.body.gm.move);
  assert.equal(
    callCount(host.documents, "list", (entry) => entry.kind === "turn"),
    0,
  );
});

test("a deferred move stays pending, is redacted in public views, survives a correction without a model call, and resolves offscreen", async (t) => {
  let act3Prompt = "";
  let act4Prompt = "";
  let selectedMoveId = null;
  const host = finishHost(
    t,
    await setup({
      "conn-1": {
        chat: (messages, _options, callNumber) => {
          if (callNumber === 1) return { content: defaultProbeResponse(), finishReason: "stop" };
          if (callNumber <= 3) return responseOk(actResponse());
          const user = messages[messages.length - 1].content;
          if (callNumber === 4) {
            act3Prompt = user;
            const match = /Move id: (move:\d+:pressure:\d+)/u.exec(user);
            selectedMoveId = match ? match[1] : null;
            return responseOk(
              actResponse({
                moveAck: { moveId: selectedMoveId, outcome: "deferred" },
              }),
            );
          }
          act4Prompt = user;
          return responseOk(actResponse());
        },
      },
    }),
  );
  const created = await createCampaign(host.invoke);
  const campaignId = created.campaign.id;
  await openCampaign(host.invoke, campaignId, "req-open");
  await commitAct(host.invoke, campaignId, "req-act-1", "req-open", { kind: "say", text: "One." });
  await commitAct(host.invoke, campaignId, "req-act-2", "req-act-1", { kind: "say", text: "Two." });
  const deferred = await commitAct(host.invoke, campaignId, "req-act-3", "req-act-2", {
    kind: "say",
    text: "Three.",
  });
  assert.equal(selectedMoveId, "move:4:pressure:1");
  assert.ok(act3Prompt.includes("Move id: move:4:pressure:1"));
  const act3Turn = host.documents.peek(deferred.turnId).data;
  assert.deepEqual(act3Turn.move, {
    id: "move:4:pressure:1",
    pressureId: "pressure:1",
    text: "Close the gates",
    delivery: 1,
    outcome: "deferred",
    ack: "deferred",
  });
  assert.deepEqual(act3Turn.stateAfter.pendingMove, {
    id: "move:4:pressure:1",
    pressureId: "pressure:1",
    text: "Close the gates",
    selectedStoryPoint: 4,
    deliveries: 1,
  });
  const act3Pressure = act3Turn.stateAfter.pressures.find((entry) => entry.id === "pressure:1");
  assert.deepEqual(act3Pressure.clock, { segments: 4, filled: 0 });
  assert.equal(act3Pressure.lastMoveStoryPoint, 1);
  assert.deepEqual(act3Turn.stateAfter.causeLog, []);
  assert.deepEqual(act3Turn.stateAfter.carriedEvents, []);

  const turnView = await host.invoke("GET", `/campaigns/${campaignId}/turns/${deferred.turnId}`);
  assert.equal(turnView.status, 200, JSON.stringify(turnView.body));
  assert.equal("pendingMove" in turnView.body.turn.stateAfter, false);
  assert.equal(Object.hasOwn(turnView.body.turn, "move"), false);
  assert.equal(JSON.stringify(turnView.body).includes("Close the gates"), false);
  assert.equal(JSON.stringify(turnView.body).includes("selectedStoryPoint"), false);
  assertNoHiddenKeys(turnView.body, "deferred move turn view");
  const detail = await host.invoke("GET", `/campaigns/${campaignId}`);
  assert.equal("pendingMove" in detail.body.headTurn.stateAfter, false);
  assert.equal(JSON.stringify(detail.body).includes("Close the gates"), false);
  assertNoHiddenKeys(detail.body, "deferred move campaign detail");
  const plans = await host.invoke("GET", `/campaigns/${campaignId}/plans`);
  assert.equal(plans.status, 200, JSON.stringify(plans.body));
  assert.deepEqual(plans.body.pendingMove, {
    id: "move:4:pressure:1",
    pressureId: "pressure:1",
    text: "Close the gates",
    selectedStoryPoint: 4,
    deliveries: 1,
  });
  assert.deepEqual(plans.body.move, {
    id: "move:4:pressure:1",
    pressureId: "pressure:1",
    text: "Close the gates",
    delivery: 1,
    outcome: "deferred",
    ack: "deferred",
  });

  const callsBeforeCorrection = host.models.calls.chatComplete;
  const corrected = await host.invoke("POST", `/campaigns/${campaignId}/corrections`, {
    requestId: "req-corr-move",
    expectedHeadRequestId: "req-act-3",
    edits: [{ kind: "npc", id: "npc:1", changes: { summary: "Changed." } }],
  });
  assert.equal(corrected.status, 200, JSON.stringify(corrected.body));
  assert.equal(host.models.calls.chatComplete, callsBeforeCorrection);
  const correctionTurn = host.documents.peek(corrected.body.turnId).data;
  assert.equal(correctionTurn.move, null);
  assert.equal(correctionTurn.stateAfter.storyPoint, act3Turn.storyPoint);
  assert.equal(correctionTurn.stateAfter.rngKey, act3Turn.stateAfter.rngKey);
  assert.equal(
    canonicalJson(correctionTurn.stateAfter.pendingMove),
    canonicalJson(act3Turn.stateAfter.pendingMove),
  );
  assert.equal(
    canonicalJson(correctionTurn.stateAfter.pressures),
    canonicalJson(act3Turn.stateAfter.pressures),
  );
  assert.equal(
    canonicalJson(correctionTurn.stateAfter.carriedEvents),
    canonicalJson(act3Turn.stateAfter.carriedEvents),
  );
  assert.equal(
    canonicalJson(correctionTurn.stateAfter.causeLog),
    canonicalJson(act3Turn.stateAfter.causeLog),
  );
  const correctionView = await host.invoke("GET", `/campaigns/${campaignId}/turns/${corrected.body.turnId}`);
  assert.equal(Object.hasOwn(correctionView.body.turn, "move"), false);
  assert.equal("pendingMove" in correctionView.body.turn.stateAfter, false);
  assert.equal(JSON.stringify(correctionView.body).includes("Close the gates"), false);
  const correctionGm = await host.invoke(
    "GET",
    `/campaigns/${campaignId}/turns/${corrected.body.turnId}?gm=1`,
  );
  assert.deepEqual(correctionGm.body.gm, { move: null });

  const offscreen = await commitAct(host.invoke, campaignId, "req-act-4", "req-corr-move", {
    kind: "say",
    text: "Wait.",
  });
  assert.ok(act4Prompt.includes("Move id: move:4:pressure:1"));
  assert.ok(act4Prompt.includes("Close the gates"));
  const act4Turn = host.documents.peek(offscreen.turnId).data;
  assert.equal(act4Turn.storyPoint, 5);
  assert.deepEqual(act4Turn.move, {
    id: "move:4:pressure:1",
    pressureId: "pressure:1",
    text: "Close the gates",
    delivery: 2,
    outcome: "offscreen",
  });
  assert.equal(act4Turn.stateAfter.pendingMove, null);
  const act4Pressure = act4Turn.stateAfter.pressures.find((entry) => entry.id === "pressure:1");
  assert.deepEqual(act4Pressure.clock, { segments: 4, filled: 1 });
  assert.equal(act4Pressure.lastMoveStoryPoint, 5);
  assert.deepEqual(act4Turn.stateAfter.causeLog, [
    {
      storyPoint: 5,
      pressureId: "pressure:1",
      ref: "move:4:pressure:1",
      cause: "move_offscreen",
      filled: 1,
      segments: 4,
    },
  ]);
  assert.deepEqual(act4Turn.stateAfter.carriedEvents, [
    {
      kind: "move_offscreen",
      pressureId: "pressure:1",
      text: "Close the gates",
      storyPoint: 5,
      ref: "move:4:pressure:1",
    },
  ]);
  const act4View = await host.invoke("GET", `/campaigns/${campaignId}/turns/${offscreen.turnId}`);
  assert.equal(Object.hasOwn(act4View.body.turn, "move"), false);
  assert.equal("causeLog" in act4View.body.turn.stateAfter, false);
  assert.equal("pendingMove" in act4View.body.turn.stateAfter, false);
  const act4Gm = await host.invoke("GET", `/campaigns/${campaignId}/turns/${offscreen.turnId}?gm=1`);
  assert.deepEqual(act4Gm.body.gm, {
    move: {
      id: "move:4:pressure:1",
      pressureId: "pressure:1",
      text: "Close the gates",
      delivery: 2,
      outcome: "offscreen",
    },
  });
  const plansAfter = await host.invoke("GET", `/campaigns/${campaignId}/plans`);
  assert.equal(plansAfter.body.pendingMove, null);
  assert.deepEqual(plansAfter.body.causeLog, act4Turn.stateAfter.causeLog);
  assert.equal(
    callCount(host.documents, "list", (entry) => entry.kind === "turn"),
    0,
  );
});

test("cancelling a move-carrying turn leaves the head and pending move unchanged", async (t) => {
  let resolveLate;
  const late = new Promise((resolve) => {
    resolveLate = resolve;
  });
  const host = finishHost(
    t,
    await setup({
      "conn-1": {
        chat: (_messages, _options, callNumber) => {
          if (callNumber === 1) return { content: defaultProbeResponse(), finishReason: "stop" };
          if (callNumber <= 3) return responseOk(actResponse());
          return late;
        },
      },
    }),
  );
  const created = await createCampaign(host.invoke);
  const campaignId = created.campaign.id;
  await openCampaign(host.invoke, campaignId, "req-open");
  await commitAct(host.invoke, campaignId, "req-act-1", "req-open", { kind: "say", text: "One." });
  await commitAct(host.invoke, campaignId, "req-act-2", "req-act-1", { kind: "say", text: "Two." });
  const progressBefore = host.documents.peek(progressIdFor(campaignId)).data;
  const headBefore = host.documents.peek(progressBefore.headTurnId).data;
  const turnsBefore = recordsOfKind(host.documents, "turn").length;
  const started = await startAct(host.invoke, campaignId, "req-act-cancel-move", "req-act-2", {
    kind: "say",
    text: "Three.",
  });
  assert.equal(started.status, 202, JSON.stringify(started.body));
  await waitForCondition(() => host.models.calls.chatComplete === 4, "pending move act call");
  const prompt = host.models.calls.chatInputs[3].messages[1].content;
  assert.ok(prompt.includes("Move id: move:4:pressure:1"));
  const cancel = await host.invoke("POST", `/jobs/${started.body.jobId}/cancel`);
  assert.equal(cancel.status, 200, JSON.stringify(cancel.body));
  assert.equal(cancel.body.status, "cancelled");
  const afterCancel = host.documents.peek(progressIdFor(campaignId)).data;
  assert.equal(afterCancel.inflight, null);
  assert.equal(afterCancel.headTurnId, progressBefore.headTurnId);
  assert.equal(afterCancel.nodes.length, progressBefore.nodes.length);
  assert.equal(recordsOfKind(host.documents, "turn").length, turnsBefore);
  const headAfter = host.documents.peek(afterCancel.headTurnId).data;
  assert.equal(headAfter.stateAfter.pendingMove, null);
  assert.equal(canonicalJson(headAfter.stateAfter), canonicalJson(headBefore.stateAfter));

  resolveLate(responseOk(actResponse({ moveAck: { moveId: "move:4:pressure:1", outcome: "shown" } })));
  await new Promise((resolve) => setTimeout(resolve, 25));
  const afterLate = host.documents.peek(progressIdFor(campaignId)).data;
  assert.equal(recordsOfKind(host.documents, "turn").length, turnsBefore);
  assert.equal(afterLate.headTurnId, progressBefore.headTurnId);
  assert.equal(afterLate.inflight, null);
  assert.equal(
    canonicalJson(host.documents.peek(afterLate.headTurnId).data.stateAfter),
    canonicalJson(headBefore.stateAfter),
  );
});

test("an unverified move-carrying publication leaves the head and pending move unchanged", async (t) => {
  let selectedMoveId = null;
  const host = finishHost(
    t,
    await setup({
      "conn-1": {
        chat: (messages, _options, callNumber) => {
          if (callNumber === 1) return { content: defaultProbeResponse(), finishReason: "stop" };
          if (callNumber <= 3) return responseOk(actResponse());
          const user = messages[messages.length - 1].content;
          const match = /Move id: (move:\d+:pressure:\d+)/u.exec(user);
          selectedMoveId = match ? match[1] : null;
          return responseOk(actResponse({ moveAck: { moveId: selectedMoveId, outcome: "shown" } }));
        },
      },
    }),
  );
  const created = await createCampaign(host.invoke);
  const campaignId = created.campaign.id;
  await openCampaign(host.invoke, campaignId, "req-open");
  await commitAct(host.invoke, campaignId, "req-act-1", "req-open", { kind: "say", text: "One." });
  await commitAct(host.invoke, campaignId, "req-act-2", "req-act-1", { kind: "say", text: "Two." });
  const progressId = progressIdFor(campaignId);
  const progressBefore = host.documents.peek(progressId).data;
  const headBefore = host.documents.peek(progressBefore.headTurnId).data;
  let updateFaultSeen = false;
  host.documents.faults.add({
    op: "update",
    when: (input) => {
      if (
        input.id === progressId &&
        input.data.inflight === null &&
        Array.isArray(input.data.nodes) &&
        input.data.nodes.length === progressBefore.nodes.length + 1
      ) {
        updateFaultSeen = true;
        return true;
      }
      return false;
    },
    mode: "error",
    times: 1,
  });
  host.documents.faults.add({
    op: "getById",
    when: (input) => updateFaultSeen && input.id === progressId,
    mode: "error",
    times: 1,
  });
  const started = await startAct(host.invoke, campaignId, "req-act-unverified-move", "req-act-2", {
    kind: "say",
    text: "Three.",
  });
  assert.equal(started.status, 202, JSON.stringify(started.body));
  const settled = await waitForOpeningJob(host.invoke, started.body.jobId);
  assert.equal(settled.body.status, "failed", JSON.stringify(settled.body));
  assert.equal(settled.body.error.code, "publication_unverified");
  assert.equal(selectedMoveId, "move:4:pressure:1");
  const progressAfter = host.documents.peek(progressId).data;
  assert.equal(progressAfter.headTurnId, progressBefore.headTurnId);
  assert.equal(progressAfter.nodes.length, progressBefore.nodes.length);
  const headAfter = host.documents.peek(progressAfter.headTurnId).data;
  assert.equal(headAfter.stateAfter.pendingMove, null);
  assert.equal(canonicalJson(headAfter.stateAfter), canonicalJson(headBefore.stateAfter));
  assert.equal(
    callCount(host.documents, "list", (entry) => entry.kind === "turn"),
    0,
  );
});

test("a landed unverified move-carrying publication replays as committed with the same move and no second effects", async (t) => {
  for (const outcome of ["shown", "deferred"]) {
    let selectedMoveId = null;
    const host = finishHost(
      t,
      await setup({
        "conn-1": {
          chat: (messages, _options, callNumber) => {
            if (callNumber === 1) return { content: defaultProbeResponse(), finishReason: "stop" };
            if (callNumber <= 3) return responseOk(actResponse());
            const user = messages[messages.length - 1].content;
            const match = /Move id: (move:\d+:pressure:\d+)/u.exec(user);
            selectedMoveId = match ? match[1] : null;
            return responseOk(actResponse({ moveAck: { moveId: selectedMoveId, outcome } }));
          },
        },
      }),
    );
    const created = await createCampaign(host.invoke);
    const campaignId = created.campaign.id;
    await openCampaign(host.invoke, campaignId, "req-open");
    await commitAct(host.invoke, campaignId, "req-act-1", "req-open", { kind: "say", text: "One." });
    await commitAct(host.invoke, campaignId, "req-act-2", "req-act-1", { kind: "say", text: "Two." });
    const progressId = progressIdFor(campaignId);
    const requestId = `req-act-landed-move-${outcome}`;
    const action = { kind: "say", text: "Three." };
    const landed = (nodes) => nodes.some((entry) => entry.requestId === requestId);
    host.documents.faults.add({
      op: "update",
      when: (input) => input.id === progressId && input.data.inflight === null && landed(input.data.nodes),
      mode: "error_after_write",
      times: 1,
    });
    host.documents.faults.add({
      op: "getById",
      when: (input, current) => input.id === progressId && current !== null && landed(current.data.nodes),
      mode: "error",
      times: 1,
    });
    const started = await startAct(host.invoke, campaignId, requestId, "req-act-2", action);
    assert.equal(started.status, 202, JSON.stringify(started.body));
    const settled = await waitForOpeningJob(host.invoke, started.body.jobId);
    assert.equal(settled.body.status, "failed", JSON.stringify(settled.body));
    assert.equal(settled.body.error.code, "publication_unverified");
    assert.equal(selectedMoveId, "move:4:pressure:1");
    const turnId = started.body.turnId;
    const turn = host.documents.peek(turnId).data;
    assert.deepEqual(turn.move, {
      id: "move:4:pressure:1",
      pressureId: "pressure:1",
      text: "Close the gates",
      delivery: 1,
      outcome,
      ack: outcome,
    });
    const stateJson = canonicalJson(turn.stateAfter);
    const causeCount = turn.stateAfter.causeLog.length;
    const pendingJson = canonicalJson(turn.stateAfter.pendingMove);
    const carryJson = canonicalJson(turn.stateAfter.carriedEvents);
    if (outcome === "shown") {
      assert.equal(causeCount, 1);
      assert.equal(turn.stateAfter.pendingMove, null);
      assert.deepEqual(turn.stateAfter.pressures[0].clock, { segments: 4, filled: 1 });
    } else {
      assert.equal(causeCount, 0);
      assert.deepEqual(turn.stateAfter.pendingMove, {
        id: "move:4:pressure:1",
        pressureId: "pressure:1",
        text: "Close the gates",
        selectedStoryPoint: 4,
        deliveries: 1,
      });
      assert.deepEqual(turn.stateAfter.pressures[0].clock, { segments: 4, filled: 0 });
    }
    const landedProgress = host.documents.peek(progressId).data;
    assert.equal(landedProgress.headTurnId, turnId);
    assert.ok(landed(landedProgress.nodes));
    const nodeCount = landedProgress.nodes.length;

    const callsBeforeReplay = host.models.calls.chatComplete;
    const replay = await startAct(host.invoke, campaignId, requestId, "req-act-2", action);
    assert.equal(replay.status, 200, JSON.stringify(replay.body));
    assert.deepEqual(replay.body, { status: "committed", turnId });
    assert.equal(host.models.calls.chatComplete, callsBeforeReplay);
    const replayedProgress = host.documents.peek(progressId).data;
    assert.equal(replayedProgress.nodes.length, nodeCount);
    assert.equal(replayedProgress.headTurnId, turnId);
    const replayedTurn = host.documents.peek(turnId).data;
    assert.deepEqual(replayedTurn, turn);
    assert.equal(canonicalJson(replayedTurn.stateAfter), stateJson);
    assert.equal(replayedTurn.stateAfter.causeLog.length, causeCount);
    assert.equal(canonicalJson(replayedTurn.stateAfter.pendingMove), pendingJson);
    assert.equal(canonicalJson(replayedTurn.stateAfter.carriedEvents), carryJson);
    assert.deepEqual(replayedTurn.move, turn.move);
    assert.equal(
      callCount(host.documents, "list", (entry) => entry.kind === "turn"),
      0,
    );
  }
});

test("a wrong-id moveAck commits after exactly one model call with no repair", async (t) => {
  let selectedMoveId = null;
  const host = finishHost(
    t,
    await setup({
      "conn-1": {
        chat: (messages, _options, callNumber) => {
          if (callNumber === 1) return { content: defaultProbeResponse(), finishReason: "stop" };
          if (callNumber <= 3) return responseOk(actResponse());
          const user = messages[messages.length - 1].content;
          const match = /Move id: (move:\d+:pressure:\d+)/u.exec(user);
          selectedMoveId = match ? match[1] : null;
          return responseOk(
            actResponse({
              moveAck: { moveId: "move:4:pressure:99", outcome: "shown" },
            }),
          );
        },
      },
    }),
  );
  const created = await createCampaign(host.invoke);
  const campaignId = created.campaign.id;
  await openCampaign(host.invoke, campaignId, "req-open");
  await commitAct(host.invoke, campaignId, "req-act-1", "req-open", { kind: "say", text: "One." });
  await commitAct(host.invoke, campaignId, "req-act-2", "req-act-1", { kind: "say", text: "Two." });
  const callsBefore = host.models.calls.chatComplete;
  const moved = await commitAct(host.invoke, campaignId, "req-act-3", "req-act-2", {
    kind: "say",
    text: "Three.",
  });
  assert.equal(selectedMoveId, "move:4:pressure:1");
  assert.equal(host.models.calls.chatComplete, callsBefore + 1, "one call, no repair");
  const turn = host.documents.peek(moved.turnId).data;
  assert.ok(turn.notices.some((notice) => notice.code === "move_ack_dropped"));
  assert.deepEqual(turn.move, {
    id: "move:4:pressure:1",
    pressureId: "pressure:1",
    text: "Close the gates",
    delivery: 1,
    outcome: "missing",
  });
  assert.deepEqual(turn.stateAfter.pressures[0].clock, { segments: 4, filled: 0 });
  assert.deepEqual(turn.stateAfter.causeLog, []);
  assert.deepEqual(turn.stateAfter.pendingMove, {
    id: "move:4:pressure:1",
    pressureId: "pressure:1",
    text: "Close the gates",
    selectedStoryPoint: 4,
    deliveries: 1,
  });
  assert.equal(
    callCount(host.documents, "list", (entry) => entry.kind === "turn"),
    0,
  );
});

test("turn host routes never list turn documents", () => {
  assert.deepEqual(turnListCalls, []);
});
