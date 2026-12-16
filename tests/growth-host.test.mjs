// Set TAVOLA_GROWTH_OUT to a JSON file path to write the growth fixture
// measurements. Set TAVOLA_GROWTH_BACKUP_OUT to a file path to write the
// serialized backup from the growth fixture. The test writes no files when
// these variables are unset. Use paths outside the repository.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { assertOutputOutsideRepository } from "../scripts/lib/raw-retention.mjs";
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
  waitForOpeningJob,
} from "./fake-host.mjs";

const FIXTURE_SEED = "0123456789abcdef0123456789abcdef";
const CHECK_OFFER = {
  count: 2,
  sides: 6,
  successAt: 10,
  costAt: 7,
  stake: "Hold the lock gate until the ferry is clear",
  onCost: "The map is swept away",
  onMiss: "The warden closes the passage",
};
const REGEN_STEPS = new Set([14, 28, 42, 56, 70, 84, 98, 112, 126, 140]);
const CORRECTION_STEPS = new Set([10, 35, 65, 95, 130]);
const TRY_STEPS = new Set([5, 20, 50, 75, 105, 119, 133, 145]);
const ROLL_STEPS = new Set([...TRY_STEPS].map((step) => step + 1));
const B_TURNS = 10;

const BEAT_OPENINGS = [
  "The river presses against the stone quay while lantern light breaks across the wet steps.",
  "A low bell sounds beneath the lock gate and the waiting crowd falls quiet to listen.",
  "Mira turns the cracked compass in her palm and counts the moored barges once more.",
  "Rain drifts in narrow sheets between the warehouses along the eastern channel.",
  "Behind the customs house a shutter rattles as footsteps move along the upper walkway.",
  "The lock keeper writes a careful line in the ledger before looking up at the sky.",
  "Somewhere past the bridge a cart wheel catches in the mud and stops the evening traffic.",
  "A thin mist curls over the water and hides the far end of the towpath.",
];

function fixedUuidSequence(start = 1) {
  let next = start - 1;
  return () => `00000000-0000-4000-8000-${String((next += 1)).padStart(12, "0")}`;
}

function fixedNowSequence() {
  let tick = 0;
  return () => new Date(Date.UTC(2026, 0, 1, 0, 0, 0) + (tick += 1) * 1000).toISOString();
}

function progressIdFor(campaignId) {
  return campaignId.replace("tavola:campaign:", "tavola:progress:");
}

function responseOk(parsed) {
  return { content: JSON.stringify(parsed), finishReason: "stop" };
}

function repeatToLength(prefix, length) {
  let text = prefix;
  while (text.length < length) text += ` ${prefix}`;
  return text.slice(0, length).trimEnd();
}

function beatText(step, beatIndex, variant) {
  const length = 280 + ((step * 53 + beatIndex * 31 + variant * 17) % 180);
  const source = BEAT_OPENINGS[(step + beatIndex + variant) % BEAT_OPENINGS.length];
  return repeatToLength(source, length);
}

function beatsFor(step, variant = 0, opening = false) {
  const count = opening ? 5 : 4 + ((step + variant) % 5);
  const beats = [];
  for (let index = 0; index < count; index += 1) {
    const kind = index % 4 === 2 ? "dialogue" : index % 5 === 4 ? "thought" : "narration";
    const beat = { kind, text: beatText(step, index, variant) };
    if (kind === "dialogue") beat.speaker = index % 2 === 0 ? "Mira" : "Ferryman";
    beats.push(beat);
  }
  return beats;
}

function recapFor(step, variant = 0) {
  return repeatToLength(
    `Step ${step}${variant ? ` variant ${variant}` : ""} closes on the flooded quay and a new decision at the lock gate.`,
    120,
  );
}

function choicesFor(step) {
  return [
    { kind: "say", text: `Ask the lock keeper about step ${step}.` },
    { kind: "do", text: `Check the mooring line after step ${step}.` },
  ];
}

function npcSummaryFor(step) {
  return repeatToLength(
    `Warden ${step} tracks the gate ledger, the tide marks, and every ferry that crosses after dusk.`,
    420,
  );
}

function factTextFor(step) {
  return repeatToLength(
    `Fact ${step} from the river watch: a sealed lock schedule names the ferry and the night watch.`,
    220,
  );
}

function questObjectiveFor(step) {
  return repeatToLength(`Carry word across the locked channel before the next watch at step ${step}.`, 240);
}

function growthChangesFor(step) {
  const changes = { npcs: [], quests: [], facts: [], pressures: [] };
  if (step % 11 === 0 && step <= 143) {
    changes.npcs.push({
      op: "create",
      ref: "new:npc:0",
      name: `Warden ${step}`,
      role: `Gate official ${step}`,
      summary: npcSummaryFor(step),
      appearance: repeatToLength("A rain-dark coat with brass buttons and a keeper's seal.", 300),
      speech: repeatToLength("Short sentences with the river in them.", 140),
      want: repeatToLength("Control the night ferry movement through the lock.", 220),
      nextAction: repeatToLength("Walk the quay and check the gate seals.", 240),
      status: "active",
    });
  }
  if (step % 17 === 0 && step <= 136) {
    const index = step / 17;
    changes.quests.push({
      op: "create",
      ref: "new:quest:0",
      title: `River errand ${step}`,
      kind: index % 2 === 0 ? "side" : "main",
      objective: questObjectiveFor(step),
      stakes: repeatToLength("The evening ferry waits for a clear gate.", 180),
    });
  }
  if (step % 3 === 0) {
    const fact = {
      op: "add",
      text: factTextFor(step),
      kind: step % 6 === 0 ? "revelation" : "other",
    };
    if (step % 9 === 0) fact.about = "npc:1";
    changes.facts.push(fact);
  }
  return changes;
}

function actResponseFor(step, options = {}) {
  const variant = options.variant ?? 0;
  const response = {
    beats: beatsFor(step, variant, false),
    recap: recapFor(step, variant),
    choices: choicesFor(step),
    changes: growthChangesFor(step),
  };
  if (options.check === true) response.check = { ...CHECK_OFFER };
  return response;
}

function openingResponse() {
  const base = JSON.parse(defaultProbeResponse());
  return {
    ...base,
    beats: beatsFor(0, 0, true),
    recap: "The river city waits behind locked gates as a ferry pilot takes the first contract.",
    choices: choicesFor(0),
  };
}

function summarizeCalls(documents) {
  const calls = documents.calls.callLog;
  const readsOf = (prefix) =>
    calls.filter(
      (entry) => entry.op === "getById" && typeof entry.id === "string" && entry.id.startsWith(prefix),
    );
  const turnReadCalls = readsOf("tavola:turn:");
  const progressReadCalls = readsOf("tavola:progress:");
  const campaignReadCalls = readsOf("tavola:campaign:");
  const listCalls = calls.filter((entry) => entry.op === "list");
  return {
    listCalls: listCalls.length,
    listKinds: [...new Set(listCalls.map((entry) => entry.kind))].sort(),
    turnListCalls: listCalls.filter((entry) => entry.kind === "turn").length,
    campaignReads: campaignReadCalls.length,
    progressReads: progressReadCalls.length,
    turnReads: turnReadCalls.length,
    turnReadIds: turnReadCalls.map((entry) => entry.id),
    creates: calls.filter((entry) => entry.op === "create").length,
    updates: calls.filter((entry) => entry.op === "update").length,
    removes: calls.filter((entry) => entry.op === "remove").length,
    turnCreates: calls.filter((entry) => entry.op === "create" && entry.kind === "turn").length,
    progressCreates: calls.filter((entry) => entry.op === "create" && entry.kind === "progress").length,
    campaignCreates: calls.filter((entry) => entry.op === "create" && entry.kind === "campaign").length,
  };
}

function exposedReadCounts(summary) {
  return {
    campaignReads: summary.campaignReads,
    progressReads: summary.progressReads,
    turnReads: summary.turnReads,
    listCalls: summary.listCalls,
    turnListCalls: summary.turnListCalls,
  };
}

function canonicalBytes(value) {
  return Buffer.byteLength(canonicalJson(value), "utf8");
}

function turnBytesFor(documents, progress) {
  const lengths = [];
  for (const node of progress.nodes) {
    const record = documents.peek(node.turnId);
    assert.ok(record, `missing turn ${node.turnId}`);
    lengths.push(canonicalBytes(record.data));
  }
  lengths.sort((left, right) => left - right);
  const total = lengths.reduce((sum, value) => sum + value, 0);
  return {
    count: lengths.length,
    min: lengths[0],
    max: lengths[lengths.length - 1],
    avg: Math.round((total / lengths.length) * 100) / 100,
    total,
    sorted: lengths,
  };
}

function pathTurnIds(progress) {
  const byId = new Map(progress.nodes.map((node) => [node.turnId, node]));
  const ids = [];
  let cursor = progress.headTurnId;
  const seen = new Set();
  while (cursor !== null && !seen.has(cursor)) {
    seen.add(cursor);
    const node = byId.get(cursor);
    if (!node) break;
    ids.push(node.turnId);
    cursor = node.parentId;
  }
  return ids.reverse();
}

function headRequestIdFor(progress) {
  const node = progress.nodes.find((entry) => entry.turnId === progress.headTurnId);
  return node ? node.requestId : null;
}

function memorySnapshot() {
  const usage = process.memoryUsage();
  return {
    rss: usage.rss,
    heapTotal: usage.heapTotal,
    heapUsed: usage.heapUsed,
    external: usage.external,
    arrayBuffers: usage.arrayBuffers,
  };
}

function memoryDelta(before, after) {
  return {
    rss: after.rss - before.rss,
    heapTotal: after.heapTotal - before.heapTotal,
    heapUsed: after.heapUsed - before.heapUsed,
    external: after.external - before.external,
    arrayBuffers: after.arrayBuffers - before.arrayBuffers,
  };
}

function createGrowthHost(t) {
  const documents = createFakeDocuments();
  const scripted = [];
  const models = createFakeLanguageModels({
    "conn-1": {
      maxContext: 32768,
      maxOutputTokens: 1200,
      chat: () => {
        const next = scripted.shift();
        if (typeof next !== "function") throw new Error("Unexpected scripted model call.");
        return responseOk(next());
      },
    },
  });
  const logger = createFakeLogger();
  const service = createTavolaService(
    { documents: documents.store, languageModels: models.host, logger: logger.logger },
    {
      randomUUID: fixedUuidSequence(),
      randomSeed: () => FIXTURE_SEED,
      now: fixedNowSequence(),
      jobManagerOptions: { maxJobs: 1000 },
    },
  );
  const fakeApp = createFakeApp();
  registerTavolaRoutes(fakeApp.app, service);
  t.after(() => service.dispose());
  return {
    documents,
    models,
    logger,
    service,
    invoke: fakeApp.invoke,
    routes: fakeApp.routes,
    scripted,
  };
}

function script(host, factory) {
  host.scripted.push(factory);
}

async function createCampaign(invoke, overrides = {}) {
  const response = await invoke("POST", "/campaigns", campaignBody(overrides));
  assert.equal(response.status, 201, JSON.stringify(response.body));
  return response.body;
}

async function openCampaign(host, campaignId, requestId) {
  const started = await host.invoke("POST", `/campaigns/${campaignId}/opening`, {
    requestId,
    expectedHeadRequestId: null,
  });
  assert.equal(started.status, 202, JSON.stringify(started.body));
  const settled = await waitForOpeningJob(host.invoke, started.body.jobId);
  assert.equal(settled.body.status, "committed", JSON.stringify(settled.body));
  return { requestId, turnId: started.body.turnId };
}

async function commitAct(host, campaignId, requestId, expectedHeadRequestId, action) {
  const started = await host.invoke("POST", `/campaigns/${campaignId}/turns`, {
    requestId,
    expectedHeadRequestId,
    action,
  });
  assert.equal(started.status, 202, JSON.stringify(started.body));
  const settled = await waitForOpeningJob(host.invoke, started.body.jobId);
  assert.equal(settled.body.status, "committed", JSON.stringify(settled.body));
  return { requestId, turnId: settled.body.turnId };
}

async function commitCorrection(host, campaignId, requestId, expectedHeadRequestId, edits) {
  const response = await host.invoke("POST", `/campaigns/${campaignId}/corrections`, {
    requestId,
    expectedHeadRequestId,
    edits,
  });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  assert.equal(response.body.status, "committed");
  return { requestId, turnId: response.body.turnId };
}

async function commitRegenerate(host, campaignId, requestId, targetTurnId, expectedHeadRequestId) {
  const started = await host.invoke("POST", `/campaigns/${campaignId}/regenerate`, {
    requestId,
    targetTurnId,
    expectedHeadRequestId,
  });
  assert.equal(started.status, 202, JSON.stringify(started.body));
  const settled = await waitForOpeningJob(host.invoke, started.body.jobId);
  assert.equal(settled.body.status, "committed", JSON.stringify(settled.body));
  return { requestId, turnId: settled.body.turnId };
}

async function commitRoll(host, campaignId, requestId, expectedHeadRequestId, checkId) {
  const started = await host.invoke("POST", `/campaigns/${campaignId}/roll`, {
    requestId,
    expectedHeadRequestId,
    checkId,
  });
  assert.equal(started.status, 202, JSON.stringify(started.body));
  const settled = await waitForOpeningJob(host.invoke, started.body.jobId);
  assert.equal(settled.body.status, "committed", JSON.stringify(settled.body));
  return { requestId, turnId: settled.body.turnId };
}

function actionFor(step, kind) {
  return { kind, text: `${kind === "try" ? "Try" : kind === "do" ? "Do" : "Say"} river step ${step}.` };
}

async function buildCampaignA(host) {
  const created = await createCampaign(host.invoke, { title: "Growth Fixture A" });
  const campaignId = created.campaign.id;
  script(host, openingResponse);
  const opened = await openCampaign(host, campaignId, "a-open");
  let headRequestId = opened.requestId;
  let lastTurnId = opened.turnId;
  let pendingCheckId = null;
  let actAt150Reads = null;
  for (let step = 1; step <= 150; step += 1) {
    if (TRY_STEPS.has(step)) {
      script(host, () => actResponseFor(step, { check: true }));
      const tried = await commitAct(host, campaignId, `a-try-${step}`, headRequestId, actionFor(step, "try"));
      const turn = host.documents.peek(tried.turnId).data;
      const pending = turn.stateAfter.pendingCheck;
      assert.ok(pending, `try step ${step} must offer a check`);
      pendingCheckId = pending.id;
      headRequestId = tried.requestId;
      lastTurnId = tried.turnId;
      continue;
    }
    if (ROLL_STEPS.has(step)) {
      assert.ok(pendingCheckId, `roll step ${step} needs a pending check`);
      script(host, () => actResponseFor(step));
      const rolled = await commitRoll(host, campaignId, `a-roll-${step}`, headRequestId, pendingCheckId);
      const turn = host.documents.peek(rolled.turnId).data;
      assert.equal(turn.kind, "roll");
      assert.ok(turn.roll && typeof turn.roll.total === "number");
      pendingCheckId = null;
      headRequestId = rolled.requestId;
      lastTurnId = rolled.turnId;
      continue;
    }
    if (CORRECTION_STEPS.has(step)) {
      const corrected = await commitCorrection(host, campaignId, `a-corr-${step}`, headRequestId, [
        {
          kind: "npc",
          id: "npc:1",
          changes: { summary: `Corrected ferryman notes at step ${step}.` },
        },
      ]);
      headRequestId = corrected.requestId;
      lastTurnId = corrected.turnId;
      continue;
    }
    if (REGEN_STEPS.has(step)) {
      script(host, () => actResponseFor(step, { variant: 0 }));
      const target = await commitAct(
        host,
        campaignId,
        `a-step-${step}`,
        headRequestId,
        actionFor(step, step % 2 === 0 ? "do" : "say"),
      );
      script(host, () => actResponseFor(step, { variant: 1 }));
      const sibling = await commitRegenerate(
        host,
        campaignId,
        `a-regen-${step}`,
        target.turnId,
        target.requestId,
      );
      headRequestId = sibling.requestId;
      lastTurnId = sibling.turnId;
      continue;
    }
    if (step === 150) host.documents.resetCalls();
    script(host, () => actResponseFor(step));
    const acted = await commitAct(
      host,
      campaignId,
      `a-step-${step}`,
      headRequestId,
      actionFor(step, step % 2 === 0 ? "do" : "say"),
    );
    if (step === 150) actAt150Reads = summarizeCalls(host.documents);
    headRequestId = acted.requestId;
    lastTurnId = acted.turnId;
  }
  return { campaignId, headRequestId, lastTurnId, actAt150Reads };
}

async function buildCampaignB(host) {
  const created = await createCampaign(host.invoke, { title: "Short Fixture B" });
  const campaignId = created.campaign.id;
  script(host, openingResponse);
  const opened = await openCampaign(host, campaignId, "b-open");
  let headRequestId = opened.requestId;
  let lastTurnId = opened.turnId;
  let actAt10Reads = null;
  for (let step = 1; step <= B_TURNS; step += 1) {
    if (step === B_TURNS) host.documents.resetCalls();
    script(host, () => actResponseFor(step));
    const acted = await commitAct(
      host,
      campaignId,
      `b-step-${step}`,
      headRequestId,
      actionFor(step, step % 2 === 0 ? "do" : "say"),
    );
    if (step === B_TURNS) actAt10Reads = summarizeCalls(host.documents);
    headRequestId = acted.requestId;
    lastTurnId = acted.turnId;
  }
  return { campaignId, headRequestId, lastTurnId, actAt10Reads };
}

test("150-turn growth fixture keeps Turn reads bounded and records informational sizes", async (t) => {
  const host = createGrowthHost(t);
  const buildAStarted = performance.now();
  const campaignA = await buildCampaignA(host);
  const buildAMs = performance.now() - buildAStarted;
  const buildBStarted = performance.now();
  const campaignB = await buildCampaignB(host);
  const buildBMs = performance.now() - buildBStarted;

  const progressA = host.documents.peek(progressIdFor(campaignA.campaignId)).data;
  const progressB = host.documents.peek(progressIdFor(campaignB.campaignId)).data;
  const turnsA = [...host.documents.records.values()].filter(
    (record) => record.kind === "turn" && record.data.campaignId === campaignA.campaignId,
  );
  const turnsB = [...host.documents.records.values()].filter(
    (record) => record.kind === "turn" && record.data.campaignId === campaignB.campaignId,
  );
  const pathIdsA = pathTurnIds(progressA);
  const pathIdsB = pathTurnIds(progressB);

  assert.equal(progressA.nodes.length, 161);
  assert.equal(turnsA.length, 161);
  assert.equal(pathIdsA.length, 151);
  assert.equal(progressA.nodes.filter((node) => node.kind === "opening").length, 1);
  assert.equal(progressA.nodes.filter((node) => node.kind === "correction").length, 5);
  assert.equal(progressA.nodes.filter((node) => node.kind === "roll").length, 8);
  assert.equal(progressA.nodes.filter((node) => node.kind === "act").length, 147);
  assert.equal(turnsA.filter((record) => record.data.kind === "opening").length, 1);
  assert.equal(turnsA.filter((record) => record.data.kind === "correction").length, 5);
  assert.equal(turnsA.filter((record) => record.data.kind === "roll").length, 8);
  assert.equal(turnsA.filter((record) => record.data.kind === "act").length, 147);
  assert.equal(
    turnsA.filter((record) => typeof record.data.request.regenerateTargetRequestId === "string").length,
    10,
  );
  assert.equal(
    turnsA.filter((record) => {
      if (!record.data.requestId.startsWith("a-step-")) return false;
      return REGEN_STEPS.has(Number(record.data.requestId.slice("a-step-".length)));
    }).length,
    10,
  );
  assert.equal(progressB.nodes.length, 11);
  assert.equal(turnsB.length, 11);
  assert.equal(pathIdsB.length, 11);
  assert.equal(headRequestIdFor(progressA), campaignA.headRequestId);
  assert.equal(headRequestIdFor(progressB), campaignB.headRequestId);
  assert.deepEqual(turnListCalls, []);

  // One act on the 150-turn campaign and one on the 10-turn campaign read the
  // same small, bounded count of Turn documents.
  assert.deepEqual(exposedReadCounts(campaignA.actAt150Reads), exposedReadCounts(campaignB.actAt10Reads));
  assert.ok(campaignA.actAt150Reads.turnReads > 0);
  assert.ok(campaignA.actAt150Reads.turnReads <= 8);
  assert.ok(campaignA.actAt150Reads.progressReads <= 6);
  assert.ok(campaignA.actAt150Reads.campaignReads <= 2);

  // Open Play triggers first-touch lazy recovery (one Progress read and one
  // head Turn check) and then reads the Campaign, Progress, and head Turn once.
  host.documents.resetCalls();
  const openPlayStarted = performance.now();
  const openPlayResponse = await host.invoke("GET", `/campaigns/${campaignA.campaignId}`);
  const openPlayMs = performance.now() - openPlayStarted;
  assert.equal(openPlayResponse.status, 200, JSON.stringify(openPlayResponse.body));
  assert.equal(openPlayResponse.body.progress.nodeCount, 161);
  const openPlayReads = summarizeCalls(host.documents);
  assert.deepEqual(exposedReadCounts(openPlayReads), {
    campaignReads: 1,
    progressReads: 2,
    turnReads: 2,
    listCalls: 0,
    turnListCalls: 0,
  });
  host.documents.resetCalls();
  const warmOpenStarted = performance.now();
  const warmOpenResponse = await host.invoke("GET", `/campaigns/${campaignA.campaignId}`);
  const warmOpenMs = performance.now() - warmOpenStarted;
  assert.equal(warmOpenResponse.status, 200, JSON.stringify(warmOpenResponse.body));
  const warmOpenReads = summarizeCalls(host.documents);
  assert.deepEqual(exposedReadCounts(warmOpenReads), {
    campaignReads: 1,
    progressReads: 1,
    turnReads: 1,
    listCalls: 0,
    turnListCalls: 0,
  });

  // History builds from Progress and reads no Turn documents.
  host.documents.resetCalls();
  const historyStarted = performance.now();
  const historyResponse = await host.invoke("GET", `/campaigns/${campaignA.campaignId}/history`);
  const historyMs = performance.now() - historyStarted;
  assert.equal(historyResponse.status, 200, JSON.stringify(historyResponse.body));
  assert.equal(historyResponse.body.path.length, 151);
  assert.equal(historyResponse.body.versionGroups.filter((group) => group.versionCount === 2).length, 10);
  assert.ok(historyResponse.body.versionGroups.length >= 10);
  const historyReads = summarizeCalls(host.documents);
  assert.deepEqual(exposedReadCounts(historyReads), {
    campaignReads: 1,
    progressReads: 1,
    turnReads: 0,
    listCalls: 0,
    turnListCalls: 0,
  });

  // Export reads every indexed Turn exactly once and never lists Turns.
  host.documents.resetCalls();
  const exportMemoryBefore = memorySnapshot();
  const exportStarted = performance.now();
  const exportResponse = await host.invoke("GET", `/campaigns/${campaignA.campaignId}/backup`);
  const exportMs = performance.now() - exportStarted;
  const exportMemoryAfter = memorySnapshot();
  assert.equal(exportResponse.status, 200, JSON.stringify(exportResponse.body));
  const exportReads = summarizeCalls(host.documents);
  const indexedTurnIds = progressA.nodes.map((node) => node.turnId);
  assert.equal(exportReads.turnReads, 161);
  assert.equal(new Set(exportReads.turnReadIds).size, 161);
  assert.deepEqual([...exportReads.turnReadIds].sort(), [...indexedTurnIds].sort());
  assert.deepEqual(exposedReadCounts(exportReads), {
    campaignReads: 1,
    progressReads: 1,
    turnReads: 161,
    listCalls: 0,
    turnListCalls: 0,
  });
  const envelope = structuredClone(exportResponse.body);
  assert.equal(envelope.format, "tavola-campaign-backup");
  assert.equal(envelope.progress.nodes.length, 161);
  assert.equal(envelope.turns.length, 161);
  assert.equal(headRequestIdFor(envelope.progress), campaignA.headRequestId);
  const backupSerialized = JSON.stringify(envelope);
  const backupCanonical = canonicalJson(envelope);

  // Import writes Campaign, Progress, and each Turn, reads no existing Turn
  // documents, and preserves node count and head request id.
  host.documents.resetCalls();
  const importMemoryBefore = memorySnapshot();
  const importStarted = performance.now();
  const importResponse = await host.invoke("POST", "/campaigns/import", structuredClone(envelope));
  const importMs = performance.now() - importStarted;
  const importMemoryAfter = memorySnapshot();
  assert.equal(importResponse.status, 201, JSON.stringify(importResponse.body));
  const importedCampaignId = importResponse.body.campaign.id;
  assert.notEqual(importedCampaignId, campaignA.campaignId);
  const importReads = summarizeCalls(host.documents);
  assert.deepEqual(exposedReadCounts(importReads), {
    campaignReads: 1,
    progressReads: 0,
    turnReads: 0,
    listCalls: 0,
    turnListCalls: 0,
  });
  assert.equal(importReads.campaignCreates, 1);
  assert.equal(importReads.progressCreates, 1);
  assert.equal(importReads.turnCreates, 161);
  assert.equal(importReads.updates, 1);
  const progressC = host.documents.peek(progressIdFor(importedCampaignId)).data;
  assert.equal(progressC.nodes.length, 161);
  assert.equal(pathTurnIds(progressC).length, 151);
  assert.equal(headRequestIdFor(progressC), campaignA.headRequestId);
  assert.deepEqual(
    progressC.nodes.map((node) => node.requestId).sort(),
    progressA.nodes.map((node) => node.requestId).sort(),
  );
  assert.deepEqual(
    progressC.nodes.map((node) => node.kind).sort(),
    progressA.nodes.map((node) => node.kind).sort(),
  );

  // Inject a stale inflight marker and trigger lazy recovery through the real
  // detail route. Recovery walks known Turn ids only and never lists Turns.
  const progressRecordC = host.documents.peek(progressIdFor(importedCampaignId));
  const staleProgress = structuredClone(progressRecordC.data);
  staleProgress.inflight = {
    requestId: "c-stale",
    requestHash: "0".repeat(64),
    turnId: "tavola:turn:ffffffff-ffff-4fff-8fff-ffffffffffff",
    kind: "act",
    parentId: progressC.headTurnId,
    guardHeadTurnId: progressC.headTurnId,
    regenerateTargetId: null,
    startedAt: "2026-01-02T00:00:00.000Z",
  };
  const staleUpdated = await host.documents.store.update({
    id: progressIdFor(importedCampaignId),
    packageId: "tavola",
    expectedRevision: progressRecordC.revision,
    name: progressRecordC.name,
    description: "",
    data: staleProgress,
    updatedAt: "2026-01-02T00:00:00.000Z",
  });
  assert.ok(staleUpdated);
  host.documents.resetCalls();
  const recoveryStarted = performance.now();
  const recoveryResponse = await host.invoke("GET", `/campaigns/${importedCampaignId}`);
  const recoveryMs = performance.now() - recoveryStarted;
  assert.equal(recoveryResponse.status, 200, JSON.stringify(recoveryResponse.body));
  const recoveryReads = summarizeCalls(host.documents);
  assert.equal(recoveryReads.turnListCalls, 0);
  assert.ok(recoveryReads.turnReads <= 3, JSON.stringify(exposedReadCounts(recoveryReads)));
  assert.ok(recoveryReads.progressReads <= 4, JSON.stringify(exposedReadCounts(recoveryReads)));
  assert.equal(recoveryReads.listCalls, 0);
  const recoveredC = host.documents.peek(progressIdFor(importedCampaignId)).data;
  assert.equal(recoveredC.inflight, null);
  assert.equal(recoveredC.interrupted.length, 1);
  assert.equal(recoveredC.interrupted[0].requestId, "c-stale");
  assert.equal(recoveredC.nodes.length, 161);
  assert.equal(headRequestIdFor(recoveredC), campaignA.headRequestId);

  // History navigation on the imported campaign reads the target Turn by id.
  host.documents.resetCalls();
  const openingNodeC = recoveredC.nodes.find((node) => node.kind === "opening");
  const headMoveResponse = await host.invoke("POST", `/campaigns/${importedCampaignId}/head`, {
    expectedHeadRequestId: campaignA.headRequestId,
    mode: "branch",
    turnId: openingNodeC.turnId,
  });
  assert.equal(headMoveResponse.status, 200, JSON.stringify(headMoveResponse.body));
  assert.equal(headMoveResponse.body.headRequestId, openingNodeC.requestId);
  const headMoveReads = summarizeCalls(host.documents);
  assert.equal(headMoveReads.listCalls, 0);
  assert.equal(headMoveReads.turnListCalls, 0);
  assert.ok(headMoveReads.turnReads <= 2, JSON.stringify(exposedReadCounts(headMoveReads)));

  // Campaign list reads Progress and the head Turn for each campaign and never
  // lists Turn documents.
  host.documents.resetCalls();
  const listStarted = performance.now();
  const listResponse = await host.invoke("GET", "/campaigns");
  const listMs = performance.now() - listStarted;
  assert.equal(listResponse.status, 200, JSON.stringify(listResponse.body));
  assert.equal(listResponse.body.campaigns.length, 3);
  const listReads = summarizeCalls(host.documents);
  assert.deepEqual(exposedReadCounts(listReads), {
    campaignReads: 0,
    progressReads: 4,
    turnReads: 4,
    listCalls: 1,
    turnListCalls: 0,
  });
  assert.deepEqual(listReads.listKinds, ["campaign"]);
  host.documents.resetCalls();
  const secondListStarted = performance.now();
  const secondListResponse = await host.invoke("GET", "/campaigns");
  const secondListMs = performance.now() - secondListStarted;
  assert.equal(secondListResponse.status, 200);
  assert.equal(secondListResponse.body.campaigns.length, 3);
  const secondListReads = summarizeCalls(host.documents);
  assert.deepEqual(exposedReadCounts(secondListReads), {
    campaignReads: 0,
    progressReads: 3,
    turnReads: 3,
    listCalls: 1,
    turnListCalls: 0,
  });
  assert.deepEqual(turnListCalls, []);

  const campaignRecords = [...host.documents.records.values()].filter((record) => record.kind === "campaign");
  assert.equal(campaignRecords.length, 3);

  // Informational measurements only. They are emitted only when requested.
  const turnStatsA = turnBytesFor(host.documents, progressA);
  const turnStatsB = turnBytesFor(host.documents, progressB);
  const turnStatsC = turnBytesFor(host.documents, progressC);
  const firstPathTurnA = host.documents.peek(pathIdsA[0]).data;
  const firstActPathTurnA = host.documents.peek(pathIdsA[1]).data;
  const lastPathTurnA = host.documents.peek(pathIdsA[pathIdsA.length - 1]).data;
  const progressABytes = canonicalBytes(progressA);
  const progressBBytes = canonicalBytes(progressB);
  const progressCBytes = canonicalBytes(recoveredC);
  const campaignABytes = canonicalBytes(host.documents.peek(campaignA.campaignId).data);
  const campaignBBytes = canonicalBytes(host.documents.peek(campaignB.campaignId).data);
  const campaignCBytes = canonicalBytes(host.documents.peek(importedCampaignId).data);
  // Growth is reported from the measured opening and final snapshots. The
  // scripted fixture schedule is the expected value.
  const openingStateA = firstPathTurnA.stateAfter;
  const finalStateA = lastPathTurnA.stateAfter;
  let fixtureNpcCreates = 0;
  let fixtureQuestCreates = 0;
  let fixtureFactCreates = 0;
  for (let step = 1; step <= 150; step += 1) {
    const changes = growthChangesFor(step);
    fixtureNpcCreates += changes.npcs.filter((entry) => entry.op === "create").length;
    fixtureQuestCreates += changes.quests.filter((entry) => entry.op === "create").length;
    fixtureFactCreates += changes.facts.filter((entry) => entry.op === "add").length;
  }
  const measuredGrowth = {
    npcCreateEveryTurns: 11,
    npcCreates: finalStateA.npcs.length - openingStateA.npcs.length,
    finalNpcs: finalStateA.npcs.length,
    questCreateEveryTurns: 17,
    questCreates: finalStateA.quests.length - openingStateA.quests.length,
    finalQuests: finalStateA.quests.length,
    factAddEveryTurns: 3,
    factCreates: finalStateA.facts.length - openingStateA.facts.length,
    finalFacts: finalStateA.facts.length,
  };
  assert.deepEqual(
    {
      npcCreates: measuredGrowth.npcCreates,
      questCreates: measuredGrowth.questCreates,
      factCreates: measuredGrowth.factCreates,
    },
    {
      npcCreates: fixtureNpcCreates,
      questCreates: fixtureQuestCreates,
      factCreates: fixtureFactCreates,
    },
    "measured growth equals the scripted fixture schedule",
  );
  const measurements = {
    fixture: {
      seed: FIXTURE_SEED,
      campaignA: {
        openingTurns: 1,
        mainPathTurns: 150,
        finalPathLength: 151,
        regeneratedSteps: REGEN_STEPS.size,
        regeneratedAlternatives: 10,
        offPathRegenerateTargets: 10,
        correctionTurns: CORRECTION_STEPS.size,
        tryTurns: TRY_STEPS.size,
        rolledChecks: ROLL_STEPS.size,
        ordinaryActs: 119,
        turnDocuments: 161,
        progressNodes: 161,
      },
      campaignB: { openingTurns: 1, mainPathTurns: B_TURNS, turnDocuments: 11, progressNodes: 11 },
      campaignC: { importedFromA: true, turnDocuments: 161, progressNodes: 161 },
      scriptedResponseShape: {
        beatsPerTurn: "4-8 (opening 5)",
        beatCharacters: "280-459",
        recapCharacters: "120",
        choicesPerTurn: 2,
        openingRecords: { npcs: 1, quests: 1, pressures: 1, facts: 1 },
        growth: measuredGrowth,
      },
    },
    deterministic: {
      counts: {
        campaigns: 3,
        campaignA: {
          turnDocuments: turnsA.length,
          progressNodes: progressA.nodes.length,
          mainPathLength: pathIdsA.length,
          headRequestId: campaignA.headRequestId,
          headTurnId: campaignA.lastTurnId,
        },
        campaignB: {
          turnDocuments: turnsB.length,
          progressNodes: progressB.nodes.length,
          mainPathLength: pathIdsB.length,
          headRequestId: campaignB.headRequestId,
          headTurnId: campaignB.lastTurnId,
        },
        campaignC: {
          turnDocuments: turnStatsC.count,
          progressNodes: progressC.nodes.length,
          mainPathLength: pathTurnIds(progressC).length,
          headRequestId: headRequestIdFor(progressC),
        },
      },
      readCounts: {
        actAt150: exposedReadCounts(campaignA.actAt150Reads),
        actAt10: exposedReadCounts(campaignB.actAt10Reads),
        openPlay: exposedReadCounts(openPlayReads),
        warmOpenPlay: exposedReadCounts(warmOpenReads),
        history: exposedReadCounts(historyReads),
        export: exposedReadCounts(exportReads),
        import: exposedReadCounts(importReads),
        lazyRecovery: exposedReadCounts(recoveryReads),
        headMove: exposedReadCounts(headMoveReads),
        campaignList: exposedReadCounts(listReads),
        campaignListWarm: exposedReadCounts(secondListReads),
      },
      turnListCalls: turnListCalls.length,
    },
    informational: {
      label: "Informational only. Not asserted by the test.",
      note: "Bytes are canonical JSON UTF-8 bytes; fixture prose is ASCII so characters equal bytes. Timing and memory are from one fake-host Node process.",
      bytes: {
        campaignDocuments: {
          campaignA: campaignABytes,
          campaignB: campaignBBytes,
          campaignC: campaignCBytes,
        },
        progressDocuments: {
          campaignA: progressABytes,
          campaignB: progressBBytes,
          campaignC: progressCBytes,
        },
        turnDocuments: {
          campaignA: {
            count: turnStatsA.count,
            min: turnStatsA.min,
            avg: turnStatsA.avg,
            max: turnStatsA.max,
            total: turnStatsA.total,
          },
          campaignB: {
            count: turnStatsB.count,
            min: turnStatsB.min,
            avg: turnStatsB.avg,
            max: turnStatsB.max,
            total: turnStatsB.total,
          },
          campaignC: {
            count: turnStatsC.count,
            min: turnStatsC.min,
            avg: turnStatsC.avg,
            max: turnStatsC.max,
            total: turnStatsC.total,
          },
        },
        turnGrowthA: {
          opening: canonicalBytes(firstPathTurnA),
          firstAct: canonicalBytes(firstActPathTurnA),
          lastTurn: canonicalBytes(lastPathTurnA),
          finalPathStep: 150,
          snapshotNpcs: firstPathTurnA.stateAfter.npcs.length,
          finalNpcs: lastPathTurnA.stateAfter.npcs.length,
          snapshotFacts: firstPathTurnA.stateAfter.facts.length,
          finalFacts: lastPathTurnA.stateAfter.facts.length,
          snapshotQuests: firstPathTurnA.stateAfter.quests.length,
          finalQuests: lastPathTurnA.stateAfter.quests.length,
          snapshotCauseLog: lastPathTurnA.stateAfter.causeLog.length,
        },
        backup: {
          serializedBytes: Buffer.byteLength(backupSerialized, "utf8"),
          canonicalBytes: Buffer.byteLength(backupCanonical, "utf8"),
          turnCount: envelope.turns.length,
          nodeCount: envelope.progress.nodes.length,
        },
        campaignListCost: {
          campaigns: listResponse.body.campaigns.length,
          progressDocumentsLoaded: 3,
          progressBytesLoaded: progressABytes + progressBBytes + progressCBytes,
          responseBytes: Buffer.byteLength(JSON.stringify(listResponse.body), "utf8"),
          coldReads: exposedReadCounts(listReads),
          warmReads: exposedReadCounts(secondListReads),
        },
      },
      timingsMs: {
        buildCampaignA: Math.round(buildAMs * 100) / 100,
        buildCampaignB: Math.round(buildBMs * 100) / 100,
        openPlay: Math.round(openPlayMs * 100) / 100,
        warmOpenPlay: Math.round(warmOpenMs * 100) / 100,
        history: Math.round(historyMs * 100) / 100,
        export: Math.round(exportMs * 100) / 100,
        import: Math.round(importMs * 100) / 100,
        lazyRecovery: Math.round(recoveryMs * 100) / 100,
        campaignList: Math.round(listMs * 100) / 100,
        campaignListRepeat: Math.round(secondListMs * 100) / 100,
      },
      memory: {
        beforeExport: exportMemoryBefore,
        afterExport: exportMemoryAfter,
        exportDelta: memoryDelta(exportMemoryBefore, exportMemoryAfter),
        beforeImport: importMemoryBefore,
        afterImport: importMemoryAfter,
        importDelta: memoryDelta(importMemoryBefore, importMemoryAfter),
        peakRssObserved: Math.max(
          exportMemoryBefore.rss,
          exportMemoryAfter.rss,
          importMemoryBefore.rss,
          importMemoryAfter.rss,
        ),
      },
      modelCalls: host.models.calls.chatComplete,
      node: process.version,
    },
  };

  const outPath = process.env.TAVOLA_GROWTH_OUT;
  if (outPath) {
    const safeOutPath = await assertOutputOutsideRepository(outPath);
    await mkdir(path.dirname(safeOutPath), { recursive: true });
    await writeFile(safeOutPath, `${JSON.stringify(measurements, null, 2)}\n`, "utf8");
  }
  const backupOutPath = process.env.TAVOLA_GROWTH_BACKUP_OUT;
  if (backupOutPath) {
    const safeBackupOutPath = await assertOutputOutsideRepository(backupOutPath);
    await mkdir(path.dirname(safeBackupOutPath), { recursive: true });
    await writeFile(safeBackupOutPath, backupSerialized, "utf8");
  }
});
