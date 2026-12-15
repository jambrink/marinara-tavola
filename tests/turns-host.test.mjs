import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { canonicalJson, canonicalJsonLength } from "../src/core/canonical.ts";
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

  const tryAction = await startAct(host.invoke, campaignId, "req-try", "req-open", {
    kind: "try",
    text: "I force the lock.",
  });
  assert.equal(tryAction.status, 400);
  assert.equal(tryAction.body.error, "unsupported_action");
  assert.equal(host.models.calls.chatComplete, modelCalls);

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
    edits: [
      { kind: "npc", id: "npc:1", fields: ["summary"] },
      { kind: "pressure", id: "pressure:1", fields: ["goal", "status"] },
    ],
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
    edits: [
      { kind: "pressure", id: "pressure:1", fields: ["goal"] },
      { kind: "scene", fields: ["location"] },
    ],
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
    goal: "CORRECTION_SECRET_GOAL",
    nextMove: "SECRET_NEXT_MOVE",
    consequence: "SECRET_CONSEQUENCE",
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

test("turn host routes never list turn documents", () => {
  assert.deepEqual(turnListCalls, []);
});
