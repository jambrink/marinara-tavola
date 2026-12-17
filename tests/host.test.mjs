import test from "node:test";
import assert from "node:assert/strict";
import { activate } from "../src/server/index.ts";
import { MAX_RAW_RESPONSE_CHARS } from "../src/server/probe-runner.ts";
import { createTavolaService } from "../src/server/service.ts";
import { registerTavolaRoutes } from "../src/server/routes.ts";
import {
  campaignBody,
  createFakeActivation,
  createFakeApp,
  createFakeDocuments,
  createFakeLanguageModels,
  createFakeLogger,
  defaultProbeResponse,
  turnListCalls,
  waitForJob,
  waitForOpeningJob,
} from "./fake-host.mjs";

async function setup(connectionDefinitions = { "conn-1": {} }) {
  const documents = createFakeDocuments();
  const models = createFakeLanguageModels(connectionDefinitions);
  const logger = createFakeLogger();
  const activation = createFakeActivation({
    documents: documents.store,
    languageModels: models.host,
    logger: logger.logger,
  });
  const cleanup = await activate(activation.context);
  return {
    documents,
    models,
    logger,
    activation,
    invoke: activation.fakeApp.invoke,
    cleanup,
  };
}

async function createCampaign(invoke, overrides = {}) {
  const response = await invoke("POST", "/campaigns", campaignBody(overrides));
  assert.equal(response.status, 201, JSON.stringify(response.body));
  return response.body;
}

test("activate registers routes under /api/tavola and campaign create, list, get work", async (t) => {
  const host = await setup();
  t.after(() => host.cleanup());
  assert.equal(host.activation.prefix(), "/api/tavola");
  assert.deepEqual(
    host.activation
      .routes()
      .map((route) => `${route.method} ${route.path}`)
      .sort(),
    [
      "GET /campaigns",
      "GET /campaigns/:id",
      "GET /campaigns/:id/backup",
      "GET /campaigns/:id/history",
      "GET /campaigns/:id/plans",
      "GET /campaigns/:id/turns/:turnId",
      "GET /connections/:connectionId",
      "GET /jobs/:jobId",
      "GET /probes/:jobId",
      "PATCH /campaigns/:id",
      "PATCH /campaigns/:id/save-points/:savePointId",
      "POST /campaigns",
      "POST /campaigns/:id/back-off",
      "POST /campaigns/:id/corrections",
      "POST /campaigns/:id/head",
      "POST /campaigns/:id/opening",
      "POST /campaigns/:id/probes",
      "POST /campaigns/:id/regenerate",
      "POST /campaigns/:id/roll",
      "POST /campaigns/:id/save-points",
      "POST /campaigns/:id/save-points/:savePointId/remove",
      "POST /campaigns/:id/turns",
      "POST /campaigns/import",
      "POST /jobs/:jobId/cancel",
      "POST /probes/:jobId/cancel",
    ],
  );

  const empty = await host.invoke("GET", "/campaigns");
  assert.equal(empty.status, 200);
  assert.deepEqual(empty.body, { campaigns: [] });

  const created = await createCampaign(host.invoke);
  assert.equal(created.revision, 1);
  assert.equal(created.campaign.schemaVersion, 3);
  assert.equal(Object.hasOwn(created.campaign, "seed"), false);
  assert.match(created.campaign.id, /^tavola:campaign:[0-9a-f-]{36}$/);
  assert.equal(created.campaign.title, "Flooded City");
  assert.equal(created.campaign.narratorConnectionId, "conn-1");

  const list = await host.invoke("GET", "/campaigns");
  assert.equal(list.status, 200);
  assert.equal(list.body.campaigns.length, 1);
  assert.equal(list.body.campaigns[0].id, created.campaign.id);
  assert.equal(list.body.campaigns[0].revision, 1);
  assert.equal(Object.hasOwn(list.body.campaigns[0], "premise"), false);

  const detail = await host.invoke("GET", `/campaigns/${created.campaign.id}`);
  assert.equal(detail.status, 200);
  assert.deepEqual(detail.body.campaign, created.campaign);
  assert.equal(detail.body.revision, 1);

  const missing = await host.invoke("GET", "/campaigns/tavola:campaign:00000000-0000-4000-8000-000000000099");
  assert.equal(missing.status, 404);
  const badId = await host.invoke("GET", "/campaigns/not-an-id");
  assert.equal(badId.status, 400);
});

test("duplicate create does not overwrite the existing document", async () => {
  const documents = createFakeDocuments();
  const models = createFakeLanguageModels({ "conn-1": {} });
  const logger = createFakeLogger();
  const fixedId = "00000000-0000-4000-8000-000000000001";
  const service = createTavolaService(
    { documents: documents.store, languageModels: models.host, logger: logger.logger },
    { randomUUID: () => fixedId, now: () => "2026-12-14T00:00:00.000Z" },
  );
  const fakeApp = createFakeApp();
  registerTavolaRoutes(fakeApp.app, service);
  try {
    const first = await fakeApp.invoke("POST", "/campaigns", campaignBody({ title: "Original" }));
    assert.equal(first.status, 201);
    const second = await fakeApp.invoke("POST", "/campaigns", campaignBody({ title: "Overwrite" }));
    assert.equal(second.status, 409);
    assert.equal(second.body.error, "conflict");
    assert.equal(documents.calls.create, 1);
    const detail = await fakeApp.invoke("GET", `/campaigns/${first.body.campaign.id}`);
    assert.equal(detail.status, 200);
    assert.equal(detail.body.campaign.title, "Original");
  } finally {
    service.dispose();
  }
});

test("patch checks expectedRevision and returns a conflict without overwriting", async (t) => {
  const host = await setup();
  t.after(() => host.cleanup());
  const created = await createCampaign(host.invoke);
  const id = created.campaign.id;

  const first = await host.invoke("PATCH", `/campaigns/${id}`, {
    expectedRevision: 1,
    title: "Newer title",
    tone: "grim",
  });
  assert.equal(first.status, 200);
  assert.equal(first.body.revision, 2);
  assert.equal(first.body.campaign.title, "Newer title");
  assert.equal(first.body.campaign.tone, "grim");

  const stale = await host.invoke("PATCH", `/campaigns/${id}`, {
    expectedRevision: 1,
    title: "Stale title",
  });
  assert.equal(stale.status, 409);
  assert.deepEqual(stale.body, { error: "conflict", currentRevision: 2 });
  assert.equal(host.documents.calls.update, 1);

  const detail = await host.invoke("GET", `/campaigns/${id}`);
  assert.equal(detail.body.revision, 2);
  assert.equal(detail.body.campaign.title, "Newer title");
  assert.equal(detail.body.campaign.tone, "grim");
});

test("invalid and oversized inputs fail before document writes or model calls", async (t) => {
  const host = await setup();
  t.after(() => host.cleanup());

  const tooLongTitle = await host.invoke("POST", "/campaigns", campaignBody({ title: "x".repeat(121) }));
  assert.equal(tooLongTitle.status, 400);
  assert.equal(tooLongTitle.body.error, "invalid_input");
  assert.ok(
    tooLongTitle.body.issues.some((entry) => entry.path === "title" && entry.code === "title.too_long"),
  );
  assert.equal(host.documents.calls.create, 0);

  const unknownKey = await host.invoke("POST", "/campaigns", { ...campaignBody(), extra: 1 });
  assert.equal(unknownKey.status, 400);
  assert.ok(unknownKey.body.issues.some((entry) => entry.code === "unknown_key"));
  assert.equal(host.documents.calls.create, 0);

  const huge = await host.invoke("POST", "/campaigns", campaignBody({ premise: "x".repeat(40000) }));
  assert.equal(huge.status, 413);
  assert.equal(huge.body.error, "body_too_large");
  assert.equal(host.documents.calls.create, 0);

  const created = await createCampaign(host.invoke);
  const id = created.campaign.id;
  const writesBefore = { ...host.documents.calls };
  const modelBefore = { ...host.models.calls };
  const storedBefore = JSON.stringify(host.documents.records);

  const badPatch = await host.invoke("PATCH", `/campaigns/${id}`, {
    expectedRevision: 1,
    title: "x".repeat(121),
  });
  assert.equal(badPatch.status, 400);
  assert.equal(host.documents.calls.update, writesBefore.update);

  const missingRevision = await host.invoke("PATCH", `/campaigns/${id}`, { title: "Valid" });
  assert.equal(missingRevision.status, 400);
  assert.equal(host.documents.calls.update, writesBefore.update);

  const badActionKind = await host.invoke("POST", `/campaigns/${id}/probes`, {
    action: { kind: "shout", text: "Hello" },
  });
  assert.equal(badActionKind.status, 400);

  const longAction = await host.invoke("POST", `/campaigns/${id}/probes`, {
    action: { kind: "say", text: "x".repeat(2001) },
  });
  assert.equal(longAction.status, 400);

  const hugeProbe = await host.invoke("POST", `/campaigns/${id}/probes`, {
    action: { kind: "say", text: "Hello" },
    pad: "x".repeat(20000),
  });
  assert.equal(hugeProbe.status, 413);

  const invalidRequestId = await host.invoke("POST", `/campaigns/${id}/probes`, {
    action: { kind: "say", text: "Hello" },
    requestId: "invalid request id!",
  });
  assert.equal(invalidRequestId.status, 400);

  assert.deepEqual(host.documents.calls, writesBefore);
  assert.equal(JSON.stringify(host.documents.records), storedBefore);
  assert.deepEqual(host.models.calls.resolveRequests, modelBefore.resolveRequests);
  assert.equal(host.models.calls.resolveForRequest, modelBefore.resolveForRequest);
  assert.equal(host.models.calls.fitContext, modelBefore.fitContext);
  assert.equal(host.models.calls.chatComplete, modelBefore.chatComplete);
});

test("setup text over a field limit is rejected and never truncated", async (t) => {
  const host = await setup();
  t.after(() => host.cleanup());
  const overBuild = "b".repeat(2401);
  const overCreate = await host.invoke("POST", "/campaigns", campaignBody({ contentBoundaries: overBuild }));
  assert.equal(overCreate.status, 400, JSON.stringify(overCreate.body));
  assert.equal(overCreate.body.error, "invalid_input");
  assert.ok(
    overCreate.body.issues.some(
      (entry) => entry.path === "contentBoundaries" && entry.code === "contentBoundaries.too_long",
    ),
    JSON.stringify(overCreate.body.issues),
  );
  assert.equal(host.documents.calls.create, 0);

  const exact = "x".repeat(2389) + "\n\nTenchars!";
  assert.equal(exact.length, 2400);
  const created = await host.invoke("POST", "/campaigns", campaignBody({ contentBoundaries: exact }));
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.equal(created.body.campaign.contentBoundaries, exact);
  const id = created.body.campaign.id;
  assert.equal(host.documents.peek(id).data.contentBoundaries, exact);

  const writesBefore = host.documents.calls.update;
  const overPatch = await host.invoke("PATCH", `/campaigns/${id}`, {
    expectedRevision: 1,
    contentBoundaries: "y".repeat(2401),
  });
  assert.equal(overPatch.status, 400, JSON.stringify(overPatch.body));
  assert.ok(
    overPatch.body.issues.some(
      (entry) => entry.path === "contentBoundaries" && entry.code === "contentBoundaries.too_long",
    ),
  );
  const overTone = await host.invoke("PATCH", `/campaigns/${id}`, {
    expectedRevision: 1,
    tone: "t".repeat(1001),
  });
  assert.equal(overTone.status, 400, JSON.stringify(overTone.body));
  assert.ok(overTone.body.issues.some((entry) => entry.path === "tone" && entry.code === "tone.too_long"));
  assert.equal(host.documents.calls.update, writesBefore);
  const detail = await host.invoke("GET", `/campaigns/${id}`);
  assert.equal(detail.body.campaign.contentBoundaries, exact);
  assert.equal(detail.body.campaign.tone, "hopeful mystery");

  const longTone = await host.invoke("PATCH", `/campaigns/${id}`, {
    expectedRevision: 1,
    tone: "t".repeat(1000),
  });
  assert.equal(longTone.status, 200, JSON.stringify(longTone.body));
  assert.equal(longTone.body.campaign.tone, "t".repeat(1000));
});

test("maximum-length emoji campaign and probe inputs pass the byte caps", async (t) => {
  const connectionId = "x".repeat(200);
  const host = await setup({ [connectionId]: {} });
  t.after(() => host.cleanup());
  const emojiFields = {
    title: "😀".repeat(60),
    premise: "😀".repeat(2000),
    tone: "😀".repeat(60),
    playerName: "😀".repeat(40),
    playerDescription: "😀".repeat(1000),
    narratorConnectionId: connectionId,
  };
  const created = await host.invoke("POST", "/campaigns", emojiFields);
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.equal(created.body.campaign.title, emojiFields.title);
  assert.equal(created.body.campaign.premise, emojiFields.premise);
  assert.equal(created.body.campaign.playerDescription, emojiFields.playerDescription);
  const started = await host.invoke("POST", `/campaigns/${created.body.campaign.id}/probes`, {
    action: { kind: "say", text: "😀".repeat(1000) },
    requestId: "😀".repeat(40),
  });
  assert.equal(started.status, 400, "requestId must use the safe ASCII pattern");
  const startedProbe = await host.invoke("POST", `/campaigns/${created.body.campaign.id}/probes`, {
    action: { kind: "say", text: "😀".repeat(1000) },
  });
  assert.equal(startedProbe.status, 202, JSON.stringify(startedProbe.body));
  const settled = await waitForJob(host.invoke, startedProbe.body.jobId);
  assert.equal(settled.body.status, "succeeded");
});

test("the connections route returns the model name for a saved connection and unavailable for an unknown or reserved id", async (t) => {
  const host = await setup({ "conn-1": { model: "saved-model" }, "conn-2": { model: "second-model" } });
  t.after(() => host.cleanup());
  const saved = await host.invoke("GET", "/connections/conn-1");
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.deepEqual(saved.body, { model: "saved-model", available: true });
  const second = await host.invoke("GET", "/connections/conn-2");
  assert.deepEqual(second.body, { model: "second-model", available: true });
  const unknown = await host.invoke("GET", "/connections/conn-missing");
  assert.equal(unknown.status, 200, JSON.stringify(unknown.body));
  assert.deepEqual(unknown.body, { model: null, available: false });
  const blank = await host.invoke("GET", "/connections/%20");
  assert.equal(blank.status, 200, JSON.stringify(blank.body));
  assert.deepEqual(blank.body, { model: null, available: false });
  for (const reserved of ["random", "__local_sidecar__"]) {
    const reservedResponse = await host.invoke("GET", `/connections/${reserved}`);
    assert.equal(reservedResponse.status, 200, JSON.stringify(reservedResponse.body));
    assert.deepEqual(reservedResponse.body, { model: null, available: false });
  }
  for (const padded of [
    "%20random%20",
    "random%20",
    "%20__local_sidecar__",
    "%09random%09",
    "%20conn-1%20",
  ]) {
    const paddedResponse = await host.invoke("GET", `/connections/${padded}`);
    assert.equal(paddedResponse.status, 200, `${padded}: ${JSON.stringify(paddedResponse.body)}`);
    assert.deepEqual(
      paddedResponse.body,
      { model: null, available: false },
      `padded connection id ${padded} is unavailable without a model lookup`,
    );
  }
  assert.equal(host.models.calls.resolve, 3);
  assert.equal(host.documents.calls.create, 0);
  assert.equal(host.documents.calls.update, 0);
});

test("reserved Engine pseudo connection ids are rejected before writes", async (t) => {
  const host = await setup();
  t.after(() => host.cleanup());
  for (const reserved of ["random", "__local_sidecar__"]) {
    const create = await host.invoke("POST", "/campaigns", campaignBody({ narratorConnectionId: reserved }));
    assert.equal(create.status, 400, `create ${reserved}`);
    assert.equal(create.body.error, "invalid_input");
    assert.ok(
      create.body.issues.some(
        (entry) => entry.path === "narratorConnectionId" && entry.code === "narratorConnectionId.reserved",
      ),
    );
    assert.equal(host.documents.calls.create, 0);
  }
  const created = await createCampaign(host.invoke);
  const writesBefore = host.documents.calls.update;
  for (const reserved of ["random", "__local_sidecar__"]) {
    const patch = await host.invoke("PATCH", `/campaigns/${created.campaign.id}`, {
      expectedRevision: 1,
      narratorConnectionId: reserved,
    });
    assert.equal(patch.status, 400, `patch ${reserved}`);
    assert.ok(
      patch.body.issues.some(
        (entry) => entry.path === "narratorConnectionId" && entry.code === "narratorConnectionId.reserved",
      ),
    );
  }
  assert.equal(host.documents.calls.update, writesBefore);
  const detail = await host.invoke("GET", `/campaigns/${created.campaign.id}`);
  assert.equal(detail.body.campaign.narratorConnectionId, "conn-1");
});

test("probe success returns validated beats and metrics without changing campaign documents", async (t) => {
  const host = await setup();
  t.after(() => host.cleanup());
  const created = await createCampaign(host.invoke);
  const id = created.campaign.id;
  const writesAfterCreate = { ...host.documents.calls };

  const started = await host.invoke("POST", `/campaigns/${id}/probes`, {
    action: { kind: "do", text: "I walk to the dock." },
    requestId: "req-1",
  });
  assert.equal(started.status, 202);
  assert.equal(typeof started.body.jobId, "string");

  const settled = await waitForJob(host.invoke, started.body.jobId);
  assert.equal(settled.status, 200);
  assert.equal(settled.body.status, "succeeded");
  assert.equal(settled.body.requestId, "req-1");
  const result = settled.body.result;
  assert.equal(result.beats[0].text, "Rain falls on the river city.");
  assert.equal(result.changes.npcs[0].id, "tavola:npc:req-1:0");
  assert.equal(result.changes.pressures[0].id, "tavola:pressure:req-1:1");
  assert.equal(result.changes.quests[0].id, "tavola:quest:req-1:2");
  assert.equal(result.changes.quests[0].giver, "tavola:npc:req-1:0");
  assert.equal(result.changes.facts[0].id, "tavola:fact:req-1:3");
  assert.equal(result.changes.pressures[0].actor, "tavola:npc:req-1:0");
  assert.deepEqual(result.changes.scene.present, ["tavola:npc:req-1:0"]);

  const metrics = settled.body.metrics;
  assert.equal(typeof metrics.latencyMs, "number");
  assert.ok(metrics.latencyMs >= 0);
  assert.equal(metrics.finishReason, "stop");
  assert.equal(metrics.promptTokens, 10);
  assert.equal(metrics.outputTokens, 20);
  assert.equal(metrics.reasoningTokens, null);
  assert.equal(metrics.reasoningTokenSource, "unavailable");
  assert.equal(metrics.reasoningEffort, null);
  assert.equal(metrics.mode, "opening");
  assert.equal(metrics.contextLimit, 8192);
  assert.equal(metrics.outputLimit, 1200);
  assert.equal(metrics.modelName, "fake-model");
  assert.equal(metrics.providerImplementation, "FakeProvider");
  assert.equal(metrics.unknownContextLimit, false);
  assert.equal(metrics.jsonParsedFirstPass, true);
  assert.equal(metrics.schemaValidFirstPass, true);
  assert.equal(metrics.strictCompliantFirstPass, true);
  assert.equal(metrics.repairAttempted, false);
  assert.equal(metrics.repairSucceeded, false);
  assert.equal(metrics.finalUsable, true);
  assert.equal(metrics.strictCompliantFinal, true);
  assert.equal(metrics.semanticViolationCount, 0);
  assert.equal(metrics.rejectedItemCount, 0);
  assert.equal(metrics.droppedFieldCount, 0);
  assert.equal(
    Object.values(metrics.rejectedItemCountByKind).every((value) => value === 0),
    true,
  );
  assert.deepEqual(metrics.semanticErrorCodes, []);
  assert.equal(metrics.capacityFailure, false);
  assert.deepEqual(settled.body.rawResponses, {
    first: defaultProbeResponse(),
    repair: null,
    truncated: { first: false, repair: false },
  });

  assert.deepEqual(host.models.calls.resolveRequests, [{ connectionId: "conn-1" }]);
  assert.equal(host.models.calls.fitContext, 1);
  assert.equal(host.models.calls.chatComplete, 1);
  assert.equal(host.models.calls.chatInputs[0].maxTokens, 1200);
  assert.deepEqual(host.models.calls.chatInputs[0].optionKeys, ["maxTokens", "signal"]);
  assert.equal(host.models.calls.chatInputs[0].reasoningEffort, undefined);
  assert.ok(host.models.calls.chatInputs[0].signal instanceof AbortSignal);

  assert.equal(host.documents.calls.create, writesAfterCreate.create);
  assert.equal(host.documents.calls.update, 0);
  const detail = await host.invoke("GET", `/campaigns/${id}`);
  assert.equal(detail.body.revision, 1);
  assert.equal(detail.body.campaign.updatedAt, created.campaign.updatedAt);
});

test("a format failure gets one repair call and can succeed", async (t) => {
  let calls = 0;
  const host = await setup({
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
  });
  t.after(() => host.cleanup());
  const created = await createCampaign(host.invoke);
  const started = await host.invoke("POST", `/campaigns/${created.campaign.id}/probes`, {
    action: { kind: "say", text: "Hello." },
    requestId: "repair-1",
  });
  const settled = await waitForJob(host.invoke, started.body.jobId);
  assert.equal(settled.body.status, "succeeded");
  assert.equal(settled.body.metrics.jsonParsedFirstPass, false);
  assert.equal(settled.body.metrics.schemaValidFirstPass, false);
  assert.equal(settled.body.metrics.strictCompliantFirstPass, false);
  assert.equal(settled.body.metrics.repairAttempted, true);
  assert.equal(settled.body.metrics.repairSucceeded, true);
  assert.equal(settled.body.metrics.finalUsable, true);
  assert.equal(settled.body.metrics.strictCompliantFinal, true);
  assert.equal(settled.body.metrics.promptTokens, 11);
  assert.equal(settled.body.metrics.outputTokens, 10);
  assert.equal(host.models.calls.chatComplete, 2);
  assert.equal(host.models.calls.fitContext, 2);
  assert.ok(settled.body.result.beats.length > 0);
  assert.ok(JSON.stringify(host.models.calls.chatInputs[1].messages).includes("This is not JSON."));
  assert.ok(JSON.stringify(host.models.calls.chatInputs[1].messages).includes("json.not_json"));
  assert.deepEqual(settled.body.rawResponses, {
    first: "This is not JSON.",
    repair: defaultProbeResponse(),
    truncated: { first: false, repair: false },
  });
});

test("probe raw responses stay on the probe view and are bounded", async (t) => {
  const longText = "x".repeat(MAX_RAW_RESPONSE_CHARS + 500);
  const host = await setup({
    "conn-1": {
      chat: () => ({ content: longText, finishReason: "stop" }),
    },
  });
  t.after(() => host.cleanup());
  const created = await createCampaign(host.invoke);
  const started = await host.invoke("POST", `/campaigns/${created.campaign.id}/probes`, {
    action: { kind: "say", text: "Hello." },
  });
  const settled = await waitForJob(host.invoke, started.body.jobId);
  assert.equal(settled.body.status, "failed");
  assert.equal(settled.body.error.code, "format_invalid");
  assert.equal(settled.body.rawResponses.first.length, MAX_RAW_RESPONSE_CHARS);
  assert.equal(settled.body.rawResponses.repair.length, MAX_RAW_RESPONSE_CHARS);
  assert.deepEqual(settled.body.rawResponses.truncated, { first: true, repair: true });
  const detail = await host.invoke("GET", `/campaigns/${created.campaign.id}`);
  assert.equal(JSON.stringify(detail.body).includes(longText), false);
  assert.equal(Object.hasOwn(detail.body, "rawResponses"), false);
});

test("a raw response cap boundary does not split a surrogate pair", async (t) => {
  const prefix = "a".repeat(MAX_RAW_RESPONSE_CHARS - 1);
  const content = `${prefix}\u{1f600}b`;
  const host = await setup({
    "conn-1": {
      chat: () => ({ content, finishReason: "stop" }),
    },
  });
  t.after(() => host.cleanup());
  const created = await createCampaign(host.invoke);
  const started = await host.invoke("POST", `/campaigns/${created.campaign.id}/probes`, {
    action: { kind: "say", text: "Hello." },
  });
  const settled = await waitForJob(host.invoke, started.body.jobId);
  assert.equal(settled.status, 200);
  assert.equal(settled.body.rawResponses.first, prefix);
  assert.equal(settled.body.rawResponses.first.length, MAX_RAW_RESPONSE_CHARS - 1);
  const lastCode = settled.body.rawResponses.first.charCodeAt(settled.body.rawResponses.first.length - 1);
  assert.equal(lastCode >= 0xd800 && lastCode <= 0xdbff, false);
  assert.deepEqual(settled.body.rawResponses.truncated, { first: true, repair: true });
});

test("the generic job view omits raw responses and the probe cancel view returns the probe view", async (t) => {
  // Turn and opening jobs use GET /jobs/:jobId. That generic JobView has no
  // metrics, result, or rawResponses keys.
  const openHost = await setup();
  t.after(() => openHost.cleanup());
  const openedCampaign = await createCampaign(openHost.invoke);
  const opened = await openHost.invoke("POST", `/campaigns/${openedCampaign.campaign.id}/opening`, {
    requestId: "req-generic-job-view",
    expectedHeadRequestId: null,
  });
  assert.equal(opened.status, 202, JSON.stringify(opened.body));
  const openingJob = await waitForOpeningJob(openHost.invoke, opened.body.jobId);
  assert.equal(openingJob.status, 200);
  assert.equal(openingJob.body.kind, "opening");
  assert.equal(openingJob.body.status, "committed");
  assert.equal(Object.hasOwn(openingJob.body, "rawResponses"), false);
  assert.equal(Object.hasOwn(openingJob.body, "metrics"), false);
  assert.equal(Object.hasOwn(openingJob.body, "result"), false);

  // POST /probes/:jobId/cancel is a privileged probe route. It returns the same
  // ProbeJobView shape as GET /probes/:jobId, with rawResponses always present
  // as { first, repair, truncated } and no result on a cancelled job.
  let resolveChat;
  const pending = new Promise((resolve) => {
    resolveChat = resolve;
  });
  const probeHost = await setup({ "conn-1": { chat: () => pending } });
  t.after(() => probeHost.cleanup());
  const probeCampaign = await createCampaign(probeHost.invoke);
  const started = await probeHost.invoke("POST", `/campaigns/${probeCampaign.campaign.id}/probes`, {
    action: { kind: "say", text: "Hello." },
  });
  assert.equal(started.status, 202);
  const deadline = Date.now() + 500;
  while (probeHost.models.calls.chatComplete < 1 && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
  assert.equal(probeHost.models.calls.chatComplete, 1);
  const cancelled = await probeHost.invoke("POST", `/probes/${started.body.jobId}/cancel`);
  assert.equal(cancelled.status, 200);
  assert.deepEqual(Object.keys(cancelled.body).sort(), [
    "campaignId",
    "error",
    "finishedAt",
    "jobId",
    "metrics",
    "rawResponses",
    "requestId",
    "startedAt",
    "status",
  ]);
  assert.equal(cancelled.body.status, "cancelled");
  assert.deepEqual(cancelled.body.rawResponses, {
    first: null,
    repair: null,
    truncated: { first: false, repair: false },
  });
  assert.equal(cancelled.body.result, undefined);
  const genericProbeJob = await probeHost.invoke("GET", `/jobs/${started.body.jobId}`);
  assert.equal(genericProbeJob.status, 200);
  assert.equal(Object.hasOwn(genericProbeJob.body, "rawResponses"), false);
  resolveChat({
    content: defaultProbeResponse(),
    finishReason: "stop",
    usage: { promptTokens: 1, completionTokens: 1 },
  });
  await new Promise((resolve) => setTimeout(resolve, 30));
});

test("a raw response exactly at the 64 Ki limit is not marked truncated", async (t) => {
  const base = defaultProbeResponse();
  const padded = base + " ".repeat(MAX_RAW_RESPONSE_CHARS - base.length);
  assert.equal(padded.length, MAX_RAW_RESPONSE_CHARS);
  const host = await setup({
    "conn-1": {
      chat: () => ({ content: padded, finishReason: "stop" }),
    },
  });
  t.after(() => host.cleanup());
  const created = await createCampaign(host.invoke);
  const started = await host.invoke("POST", `/campaigns/${created.campaign.id}/probes`, {
    action: { kind: "say", text: "Hello." },
  });
  const settled = await waitForJob(host.invoke, started.body.jobId);
  assert.equal(settled.body.status, "succeeded", JSON.stringify(settled.body.error));
  assert.equal(settled.body.rawResponses.first.length, MAX_RAW_RESPONSE_CHARS);
  assert.deepEqual(settled.body.rawResponses.truncated, { first: false, repair: false });
});

test("a failed repair fails the job with format_invalid", async (t) => {
  const host = await setup({
    "conn-1": {
      chat: () => ({ content: "still not json", finishReason: "stop" }),
    },
  });
  t.after(() => host.cleanup());
  const created = await createCampaign(host.invoke);
  const started = await host.invoke("POST", `/campaigns/${created.campaign.id}/probes`, {
    action: { kind: "say", text: "Hello." },
  });
  const settled = await waitForJob(host.invoke, started.body.jobId);
  assert.equal(settled.body.status, "failed");
  assert.equal(settled.body.error.code, "format_invalid");
  assert.equal(settled.body.result, undefined);
  assert.equal(settled.body.metrics.jsonParsedFirstPass, false);
  assert.equal(settled.body.metrics.schemaValidFirstPass, false);
  assert.equal(settled.body.metrics.strictCompliantFirstPass, false);
  assert.equal(settled.body.metrics.repairAttempted, true);
  assert.equal(settled.body.metrics.repairSucceeded, false);
  assert.equal(settled.body.metrics.finalUsable, false);
  assert.equal(settled.body.metrics.strictCompliantFinal, false);
  assert.equal(host.models.calls.chatComplete, 2);
});

test("semantic errors are counted and do not trigger repair or fail the probe", async (t) => {
  const bad = JSON.parse(defaultProbeResponse());
  bad.changes.npcs = [
    { op: "create", ref: "new:npc:0", name: "Ferryman", id: "tavola:npc:model-supplied" },
    { op: "create", ref: "new:npc:1", name: "Warden" },
  ];
  bad.changes.quests = [
    {
      op: "create",
      ref: "new:quest:0",
      title: "Find a boat",
      kind: "main",
      objective: "Get across the river.",
      giver: "new:npc:1",
    },
  ];
  bad.changes.pressures = [
    {
      op: "create",
      ref: "new:pressure:0",
      name: "Lock Guild",
      goal: "Control the locks",
      nextMove: "Close the gates",
      sign: "Chains rattle",
      consequence: "The river is sealed.",
      actor: "new:npc:1",
    },
  ];
  const host = await setup({
    "conn-1": {
      chat: () => ({ content: JSON.stringify(bad), finishReason: "stop" }),
    },
  });
  t.after(() => host.cleanup());
  const created = await createCampaign(host.invoke);
  const started = await host.invoke("POST", `/campaigns/${created.campaign.id}/probes`, {
    action: { kind: "do", text: "I wait." },
  });
  const settled = await waitForJob(host.invoke, started.body.jobId);
  assert.equal(settled.body.status, "succeeded");
  assert.equal(settled.body.metrics.jsonParsedFirstPass, true);
  assert.equal(settled.body.metrics.schemaValidFirstPass, true);
  assert.equal(settled.body.metrics.strictCompliantFirstPass, false);
  assert.equal(settled.body.metrics.repairAttempted, false);
  assert.equal(settled.body.metrics.finalUsable, true);
  assert.equal(settled.body.metrics.strictCompliantFinal, false);
  assert.equal(settled.body.metrics.semanticViolationCount, 2);
  assert.equal(settled.body.metrics.rejectedItemCount, 1);
  assert.equal(settled.body.metrics.rejectedItemCountByKind.npc_op, 1);
  assert.equal(settled.body.metrics.rejectedItemCountByKind.scene, 0);
  assert.equal(settled.body.metrics.droppedFieldCount, 1);
  assert.deepEqual(settled.body.metrics.semanticErrorCodes, [
    {
      path: "changes.npcs[0].id",
      code: "protected_field",
      refShape: "other",
      effect: "item_rejected",
      itemKind: "npc_op",
    },
    {
      path: "changes.scene.present[0]",
      code: "optional_ref_unknown",
      refShape: "new_ref_in_range",
      effect: "field_dropped",
      itemKind: null,
    },
  ]);
  assert.equal(host.models.calls.chatComplete, 1);
  assert.equal(settled.body.result.changes.npcs.length, 1);
  assert.equal(settled.body.result.changes.npcs[0].name, "Warden");
  assert.equal(settled.body.result.changes.scene.location, "River dock");
  assert.deepEqual(settled.body.result.changes.scene.present, []);
});

test("semantic error codes are bounded and carry only path, code, refShape, effect, and itemKind", async (t) => {
  const bad = {
    beats: [
      { kind: "narration", text: "Valid beat." },
      ...Array.from({ length: 23 }, () => ({ kind: "narration", text: "x".repeat(2001) })),
    ],
    recap: "Recap.",
    choices: [{ kind: "say", text: "x".repeat(241) }],
    check: {
      count: 2,
      sides: 6,
      costAt: 2,
      successAt: 13,
      stake: "S",
      onCost: "C",
      onMiss: "M",
    },
    changes: { npcs: [], quests: [], facts: [], pressures: [] },
  };
  const host = await setup({
    "conn-1": {
      chat: () => ({ content: JSON.stringify(bad), finishReason: "stop" }),
    },
  });
  t.after(() => host.cleanup());
  const created = await createCampaign(host.invoke);
  const started = await host.invoke("POST", `/campaigns/${created.campaign.id}/probes`, {
    action: { kind: "do", text: "I wait." },
    mode: "turn",
  });
  const settled = await waitForJob(host.invoke, started.body.jobId);
  assert.equal(settled.body.status, "succeeded");
  const codes = settled.body.metrics.semanticErrorCodes;
  assert.equal(settled.body.metrics.semanticViolationCount, 25);
  assert.equal(codes.length, 24);
  for (const entry of codes) {
    assert.deepEqual(Object.keys(entry).sort(), ["code", "effect", "itemKind", "path", "refShape"]);
    assert.equal(typeof entry.path, "string");
    assert.equal(typeof entry.code, "string");
    assert.equal(typeof entry.refShape, "string");
    assert.equal(entry.effect, "item_rejected");
  }
  assert.equal(codes[0].itemKind, "beat");
  assert.equal(codes[22].itemKind, "beat");
  assert.equal(codes[23].path, "choices[0].text");
  assert.equal(codes[23].itemKind, "choice");
  assert.equal(settled.body.metrics.rejectedItemCount, 25);
  assert.equal(settled.body.metrics.rejectedItemCountByKind.beat, 23);
  assert.equal(settled.body.metrics.rejectedItemCountByKind.choice, 1);
  assert.equal(settled.body.metrics.rejectedItemCountByKind.check, 1);
  assert.equal(settled.body.metrics.droppedFieldCount, 0);
  assert.equal(settled.body.metrics.strictCompliantFinal, false);
  const metricsText = JSON.stringify(settled.body.metrics);
  assert.ok(!metricsText.includes("The value must not be empty."));
  assert.ok(!metricsText.includes("must not be empty"));
});

test("a response with every beat rejected gets one repair and fails with semantic_invalid", async (t) => {
  const bad = JSON.parse(defaultProbeResponse());
  bad.beats = [{ kind: "narration", text: "x".repeat(2001) }];
  const host = await setup({
    "conn-1": {
      chat: () => ({ content: JSON.stringify(bad), finishReason: "stop" }),
    },
  });
  t.after(() => host.cleanup());
  const created = await createCampaign(host.invoke);
  const started = await host.invoke("POST", `/campaigns/${created.campaign.id}/probes`, {
    action: { kind: "do", text: "I wait." },
  });
  const settled = await waitForJob(host.invoke, started.body.jobId);
  assert.equal(settled.body.status, "failed");
  assert.equal(settled.body.error.code, "semantic_invalid");
  assert.ok(settled.body.error.message.length > 0 && settled.body.error.message.length <= 300);
  assert.equal(settled.body.result, undefined);
  assert.equal(settled.body.metrics.jsonParsedFirstPass, true);
  assert.equal(settled.body.metrics.schemaValidFirstPass, true);
  assert.equal(settled.body.metrics.strictCompliantFirstPass, false);
  assert.equal(settled.body.metrics.finalUsable, false);
  assert.equal(settled.body.metrics.strictCompliantFinal, false);
  assert.equal(settled.body.metrics.repairAttempted, true);
  assert.equal(settled.body.metrics.repairSucceeded, false);
  assert.equal(settled.body.metrics.semanticViolationCount, 3);
  assert.equal(settled.body.metrics.rejectedItemCount, 1);
  assert.equal(settled.body.metrics.rejectedItemCountByKind.beat, 1);
  assert.ok(
    settled.body.metrics.semanticErrorCodes.some(
      (entry) =>
        entry.code === "semantic_invalid" && entry.effect === "response_failed" && entry.itemKind === null,
    ),
  );
  assert.ok(
    settled.body.metrics.semanticErrorCodes.some(
      (entry) =>
        entry.code === "zero_valid_beats" &&
        entry.path === "beats" &&
        entry.effect === "response_failed" &&
        entry.itemKind === null,
    ),
  );
  assert.equal(host.models.calls.chatComplete, 2);
});

test("a provider decline finish reason fails with provider_declined and no repair", async (t) => {
  const host = await setup({
    "conn-1": {
      chat: () => ({ content: "not json", finishReason: "content_filter" }),
    },
  });
  t.after(() => host.cleanup());
  const created = await createCampaign(host.invoke);
  const started = await host.invoke("POST", `/campaigns/${created.campaign.id}/probes`, {
    action: { kind: "do", text: "I wait." },
  });
  const settled = await waitForJob(host.invoke, started.body.jobId);
  assert.equal(settled.body.status, "failed");
  assert.equal(settled.body.error.code, "provider_declined");
  assert.equal(settled.body.metrics.finishReason, "content_filter");
  assert.equal(settled.body.metrics.finalUsable, false);
  assert.equal(settled.body.metrics.repairAttempted, false);
  assert.equal(host.models.calls.chatComplete, 1);
});

test("reportInternalError logs only an error name", () => {
  const documents = createFakeDocuments();
  const models = createFakeLanguageModels();
  const captured = [];
  const logger = {
    debug() {},
    info() {},
    warn() {},
    error(error, message, ...args) {
      captured.push({ error, message, args });
    },
  };
  const service = createTavolaService({
    documents: documents.store,
    languageModels: models.host,
    logger,
  });
  class RouteBoomError extends Error {
    constructor() {
      super("SENSITIVE_ROUTE_DATA");
      this.name = "RouteBoomError";
    }
  }
  service.reportInternalError(new RouteBoomError());
  service.reportInternalError(new Error("OTHER_SENSITIVE_DATA"));
  service.dispose();
  const text = JSON.stringify(
    captured.map((entry) => ({
      errorName: typeof entry.error === "string" ? entry.error : entry.error?.name,
      message: entry.message,
      args: entry.args,
    })),
  );
  assert.ok(text.includes("RouteBoomError"));
  assert.equal(text.includes("SENSITIVE_ROUTE_DATA"), false);
  assert.equal(text.includes("OTHER_SENSITIVE_DATA"), false);
});

test("mode is validated on probe start and defaults to opening", async (t) => {
  const host = await setup();
  t.after(() => host.cleanup());
  const created = await createCampaign(host.invoke);
  const id = created.campaign.id;

  const badMode = await host.invoke("POST", `/campaigns/${id}/probes`, {
    action: { kind: "say", text: "Hello." },
    mode: "battle",
  });
  assert.equal(badMode.status, 400);
  assert.ok(badMode.body.issues.some((entry) => entry.path === "mode" && entry.code === "mode.invalid"));
  assert.equal(host.models.calls.chatComplete, 0);
  assert.equal(host.models.calls.fitContext, 0);
  assert.equal(host.models.calls.resolveForRequest, 0);

  const wrongType = await host.invoke("POST", `/campaigns/${id}/probes`, {
    action: { kind: "say", text: "Hello." },
    mode: true,
  });
  assert.equal(wrongType.status, 400);

  const onCampaign = await host.invoke("POST", "/campaigns", { ...campaignBody(), mode: "turn" });
  assert.equal(onCampaign.status, 400);
  assert.ok(onCampaign.body.issues.some((entry) => entry.code === "unknown_key"));
  assert.equal(host.models.calls.chatComplete, 0);

  const started = await host.invoke("POST", `/campaigns/${id}/probes`, {
    action: { kind: "say", text: "Hello." },
  });
  const settled = await waitForJob(host.invoke, started.body.jobId);
  assert.equal(settled.body.status, "succeeded");
  assert.equal(settled.body.metrics.mode, "opening");
  assert.ok(JSON.stringify(host.models.calls.chatInputs[0].messages).includes("Current records: none."));
});

test("turn mode includes the proof scene and validates fixture ids and the player token", async (t) => {
  const turnResponse = {
    beats: [{ kind: "narration", text: "The ferryman nods." }],
    recap: "The ferryman agrees to help.",
    choices: [],
    check: {
      count: 2,
      sides: 6,
      successAt: 10,
      costAt: 7,
      stake: "Force the gate",
      onCost: "The warden notices",
      onMiss: "The gate holds",
      pressureId: "pressure:1",
    },
    changes: {
      npcs: [{ op: "update", id: "npc:1", changes: { want: "Find the key.", status: "active" } }],
      quests: [{ op: "update", id: "quest:1", changes: { objective: "Open the east gate before dawn." } }],
      facts: [
        { op: "add", text: "The ferryman trusts the player.", kind: "promise", about: "player" },
        { op: "add", text: "The warden watches the dock.", kind: "revelation", about: "npc:2" },
        { op: "add", text: "The quest is urgent.", about: "quest:1" },
        { op: "add", text: "The old fact matters.", about: "fact:1" },
      ],
      pressures: [{ op: "update", id: "pressure:1", changes: { nextMove: "Close the quay." } }],
      scene: { location: "East dock", present: ["npc:1", "player"] },
    },
  };
  const host = await setup({
    "conn-1": {
      chat: () => ({ content: JSON.stringify(turnResponse), finishReason: "stop" }),
    },
  });
  t.after(() => host.cleanup());
  const created = await createCampaign(host.invoke);
  const started = await host.invoke("POST", `/campaigns/${created.campaign.id}/probes`, {
    action: { kind: "do", text: "I promise to help." },
    mode: "turn",
  });
  assert.equal(started.status, 202);
  const settled = await waitForJob(host.invoke, started.body.jobId);
  assert.equal(settled.body.status, "succeeded");
  assert.equal(settled.body.metrics.mode, "turn");
  assert.equal(settled.body.metrics.jsonParsedFirstPass, true);
  assert.equal(settled.body.metrics.schemaValidFirstPass, true);
  assert.equal(settled.body.metrics.strictCompliantFirstPass, true);
  assert.equal(settled.body.metrics.finalUsable, true);
  assert.equal(settled.body.metrics.strictCompliantFinal, true);
  assert.equal(settled.body.metrics.semanticViolationCount, 0);
  assert.equal(settled.body.metrics.rejectedItemCount, 0);
  assert.equal(settled.body.metrics.droppedFieldCount, 0);
  assert.deepEqual(settled.body.metrics.semanticErrorCodes, []);
  assert.equal(settled.body.result.changes.npcs[0].id, "npc:1");
  assert.equal(settled.body.result.changes.quests[0].id, "quest:1");
  assert.equal(settled.body.result.changes.pressures[0].id, "pressure:1");
  assert.equal(settled.body.result.changes.facts[0].about, "player");
  assert.equal(settled.body.result.changes.facts[3].about, "fact:1");
  assert.equal(settled.body.result.check.pressureId, "pressure:1");
  assert.deepEqual(settled.body.result.changes.scene.present, ["npc:1", "player"]);
  const promptText = JSON.stringify(host.models.calls.chatInputs[0].messages);
  assert.ok(promptText.includes("Current records"));
  assert.ok(promptText.includes("Ferryman"));
  assert.ok(promptText.includes("npc:1"));
  assert.ok(promptText.includes("quest:1"));
  assert.ok(promptText.includes("pressure:1"));
  assert.ok(promptText.includes("fact:1"));
  assert.ok(promptText.includes("player"));

  const pressureCreate = {
    beats: [{ kind: "narration", text: "A new pressure rises." }],
    recap: "A new pressure rises.",
    choices: [],
    changes: {
      npcs: [],
      quests: [],
      facts: [],
      pressures: [
        {
          op: "create",
          ref: "new:pressure:0",
          name: "Flood",
          goal: "Rise",
          nextMove: "Overflow",
          sign: "Water",
          consequence: "Flooding",
        },
      ],
    },
  };
  const host2 = await setup({
    "conn-1": {
      chat: () => ({ content: JSON.stringify(pressureCreate), finishReason: "stop" }),
    },
  });
  t.after(() => host2.cleanup());
  const created2 = await createCampaign(host2.invoke);
  const started2 = await host2.invoke("POST", `/campaigns/${created2.campaign.id}/probes`, {
    action: { kind: "do", text: "I wait." },
    mode: "turn",
  });
  const settled2 = await waitForJob(host2.invoke, started2.body.jobId);
  assert.equal(settled2.body.status, "succeeded");
  assert.equal(settled2.body.metrics.strictCompliantFirstPass, false);
  assert.equal(settled2.body.metrics.finalUsable, true);
  assert.equal(settled2.body.metrics.strictCompliantFinal, false);
  assert.equal(settled2.body.metrics.semanticViolationCount, 1);
  assert.equal(settled2.body.metrics.rejectedItemCountByKind.pressure_op, 1);
  assert.ok(
    settled2.body.metrics.semanticErrorCodes.some(
      (entry) =>
        entry.code === "pressure.opening_only" &&
        entry.refShape === "other" &&
        entry.effect === "item_rejected" &&
        entry.itemKind === "pressure_op",
    ),
  );
  assert.equal(settled2.body.result.changes.pressures.length, 0);
});

test("reasoning tokens sum across first and repair calls during a repair", async (t) => {
  let calls = 0;
  const host = await setup({
    "conn-1": {
      chat: () => {
        calls += 1;
        if (calls === 1) {
          return {
            content: "This is not JSON.",
            finishReason: "stop",
            usage: { promptTokens: 5, completionTokens: 2, completionReasoningTokens: 4 },
          };
        }
        return {
          content: defaultProbeResponse(),
          finishReason: "stop",
          usage: { promptTokens: 6, completionTokens: 8, completionReasoningTokens: 6 },
        };
      },
    },
  });
  t.after(() => host.cleanup());
  const created = await createCampaign(host.invoke);
  const started = await host.invoke("POST", `/campaigns/${created.campaign.id}/probes`, {
    action: { kind: "say", text: "Hello." },
  });
  const settled = await waitForJob(host.invoke, started.body.jobId);
  assert.equal(settled.body.status, "succeeded");
  assert.equal(settled.body.metrics.reasoningTokens, 10);
  assert.equal(settled.body.metrics.reasoningTokenSource, "facade_usage");
  assert.equal(settled.body.metrics.promptTokens, 11);
  assert.equal(settled.body.metrics.outputTokens, 10);
});

test("reasoningEffort is validated on probe start only and forwarded to chatComplete", async (t) => {
  const host = await setup();
  t.after(() => host.cleanup());
  const created = await createCampaign(host.invoke);
  const id = created.campaign.id;

  const bad = await host.invoke("POST", `/campaigns/${id}/probes`, {
    action: { kind: "say", text: "Hello." },
    reasoningEffort: "ultra",
  });
  assert.equal(bad.status, 400);
  assert.ok(
    bad.body.issues.some(
      (entry) => entry.path === "reasoningEffort" && entry.code === "reasoningEffort.invalid",
    ),
  );
  assert.equal(host.models.calls.chatComplete, 0);
  assert.equal(host.models.calls.fitContext, 0);
  assert.equal(host.models.calls.resolveForRequest, 0);

  const wrongType = await host.invoke("POST", `/campaigns/${id}/probes`, {
    action: { kind: "say", text: "Hello." },
    reasoningEffort: 5,
  });
  assert.equal(wrongType.status, 400);

  const onCampaign = await host.invoke("POST", "/campaigns", {
    ...campaignBody(),
    reasoningEffort: "low",
  });
  assert.equal(onCampaign.status, 400);
  assert.ok(onCampaign.body.issues.some((entry) => entry.code === "unknown_key"));
  assert.equal(host.models.calls.chatComplete, 0);

  const started = await host.invoke("POST", `/campaigns/${id}/probes`, {
    action: { kind: "say", text: "Hello." },
    reasoningEffort: "low",
  });
  assert.equal(started.status, 202);
  const settled = await waitForJob(host.invoke, started.body.jobId);
  assert.equal(settled.body.status, "succeeded");
  assert.equal(settled.body.metrics.reasoningEffort, "low");
  assert.equal(host.models.calls.chatInputs[0].reasoningEffort, "low");
  assert.ok(host.models.calls.chatInputs[0].optionKeys.includes("reasoningEffort"));
});

test("output cap uses 8192 tokens when the model does not report a lower maxOutputTokens", async (t) => {
  const host = await setup({
    "conn-1": { maxContext: 32768, maxOutputTokens: null },
    "conn-2": { maxContext: 32768, maxOutputTokens: 32768 },
  });
  t.after(() => host.cleanup());
  const first = await createCampaign(host.invoke, { narratorConnectionId: "conn-1" });
  const startedFirst = await host.invoke("POST", `/campaigns/${first.campaign.id}/probes`, {
    action: { kind: "say", text: "Hello." },
  });
  const settledFirst = await waitForJob(host.invoke, startedFirst.body.jobId);
  assert.equal(settledFirst.body.metrics.outputLimit, 8192);
  assert.equal(host.models.calls.chatInputs[0].maxTokens, 8192);

  const second = await createCampaign(host.invoke, { narratorConnectionId: "conn-2" });
  const startedSecond = await host.invoke("POST", `/campaigns/${second.campaign.id}/probes`, {
    action: { kind: "say", text: "Hello." },
  });
  const settledSecond = await waitForJob(host.invoke, startedSecond.body.jobId);
  assert.equal(settledSecond.body.metrics.outputLimit, 8192);
  assert.equal(host.models.calls.chatInputs[1].maxTokens, 8192);
});

test("output-token truncation is a capacity failure with no repair call", async (t) => {
  const host = await setup({
    "conn-1": {
      chat: () => ({
        content: defaultProbeResponse(),
        finishReason: "length",
        usage: { promptTokens: 7, completionTokens: 3, completionReasoningTokens: 5 },
      }),
    },
  });
  t.after(() => host.cleanup());
  const created = await createCampaign(host.invoke);
  const started = await host.invoke("POST", `/campaigns/${created.campaign.id}/probes`, {
    action: { kind: "do", text: "I run." },
  });
  const settled = await waitForJob(host.invoke, started.body.jobId);
  assert.equal(settled.body.status, "failed");
  assert.equal(settled.body.error.code, "capacity");
  assert.equal(settled.body.metrics.capacityFailure, true);
  assert.equal(settled.body.metrics.repairAttempted, false);
  assert.equal(settled.body.metrics.finishReason, "length");
  assert.equal(settled.body.metrics.promptTokens, 7);
  assert.equal(settled.body.metrics.outputTokens, 3);
  assert.equal(settled.body.metrics.reasoningTokens, 5);
  assert.equal(settled.body.metrics.reasoningTokenSource, "facade_usage");
  assert.equal(host.models.calls.chatComplete, 1);
  assert.equal(host.models.calls.fitContext, 1);
});

test("engine context trimming is a capacity failure before the model call", async (t) => {
  const host = await setup({
    "conn-1": {
      fit: (messages, options) => ({
        messages: messages.slice(0, 1),
        maxTokens: options.maxTokens,
        estimatedTokensBefore: 9000,
        estimatedTokensAfter: 1000,
        trimmed: true,
      }),
    },
  });
  t.after(() => host.cleanup());
  const created = await createCampaign(host.invoke);
  const started = await host.invoke("POST", `/campaigns/${created.campaign.id}/probes`, {
    action: { kind: "do", text: "I run." },
  });
  const settled = await waitForJob(host.invoke, started.body.jobId);
  assert.equal(settled.body.status, "failed");
  assert.equal(settled.body.error.code, "capacity");
  assert.equal(settled.body.metrics.capacityFailure, true);
  assert.equal(host.models.calls.chatComplete, 0);
  assert.equal(host.models.calls.fitContext, 1);
});

test("unknown context limits use the conservative budget and flag it in metrics", async (t) => {
  const okHost = await setup({ "conn-1": { maxContext: null } });
  t.after(() => okHost.cleanup());
  const created = await createCampaign(okHost.invoke);
  const started = await okHost.invoke("POST", `/campaigns/${created.campaign.id}/probes`, {
    action: { kind: "say", text: "Hello." },
  });
  const settled = await waitForJob(okHost.invoke, started.body.jobId);
  assert.equal(settled.body.status, "succeeded");
  assert.equal(settled.body.metrics.unknownContextLimit, true);
  assert.equal(settled.body.metrics.contextLimit, null);
  assert.equal(okHost.models.calls.chatComplete, 1);

  const overHost = await setup({
    "conn-1": {
      maxContext: null,
      fit: (messages, options) => ({
        messages,
        maxTokens: options.maxTokens,
        estimatedTokensBefore: 20000,
        estimatedTokensAfter: 20000,
        trimmed: false,
      }),
    },
  });
  t.after(() => overHost.cleanup());
  const createdOver = await createCampaign(overHost.invoke);
  const startedOver = await overHost.invoke("POST", `/campaigns/${createdOver.campaign.id}/probes`, {
    action: { kind: "say", text: "Hello." },
  });
  const settledOver = await waitForJob(overHost.invoke, startedOver.body.jobId);
  assert.equal(settledOver.body.status, "failed");
  assert.equal(settledOver.body.error.code, "capacity");
  assert.equal(settledOver.body.metrics.unknownContextLimit, true);
  assert.equal(settledOver.body.metrics.capacityFailure, true);
  assert.equal(overHost.models.calls.chatComplete, 0);
});

test("one foreground job per campaign, cancel stops the job, and a late reply is ignored", async (t) => {
  let resolveChat;
  const pending = new Promise((resolve) => {
    resolveChat = resolve;
  });
  const host = await setup({
    "conn-1": {
      chat: () => pending,
    },
  });
  t.after(() => host.cleanup());
  const created = await createCampaign(host.invoke);
  const id = created.campaign.id;
  const started = await host.invoke("POST", `/campaigns/${id}/probes`, {
    action: { kind: "do", text: "I wait." },
  });
  assert.equal(started.status, 202);
  const deadline = Date.now() + 500;
  while (host.models.calls.chatComplete < 1 && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
  assert.equal(host.models.calls.chatComplete, 1);

  const second = await host.invoke("POST", `/campaigns/${id}/probes`, {
    action: { kind: "do", text: "Again." },
  });
  assert.equal(second.status, 409);
  assert.equal(second.body.error, "job_running");
  assert.equal(second.body.jobId, started.body.jobId);

  const cancelled = await host.invoke("POST", `/probes/${started.body.jobId}/cancel`);
  assert.equal(cancelled.status, 200);
  assert.equal(cancelled.body.status, "cancelled");
  assert.equal(cancelled.body.error.code, "cancelled");

  resolveChat({
    content: defaultProbeResponse(),
    finishReason: "stop",
    usage: { promptTokens: 1, completionTokens: 1 },
  });
  await new Promise((resolve) => setTimeout(resolve, 30));

  const after = await host.invoke("GET", `/probes/${started.body.jobId}`);
  assert.equal(after.body.status, "cancelled");
  assert.equal(after.body.result, undefined);
  assert.equal(after.body.metrics.promptTokens, null);
  assert.equal(host.documents.calls.update, 0);
  const detail = await host.invoke("GET", `/campaigns/${id}`);
  assert.equal(detail.body.revision, 1);
});

test("missing, disabled, and incompatible connections return clear bounded errors", async (t) => {
  const host = await setup({
    "conn-disabled": { resolveError: "This connection is disabled." },
    "conn-incompatible": { resolveError: "This connection is incompatible with the requested model." },
  });
  t.after(() => host.cleanup());
  const created = await createCampaign(host.invoke, { narratorConnectionId: null });
  const id = created.campaign.id;

  const missing = await host.invoke("POST", `/campaigns/${id}/probes`, {
    action: { kind: "say", text: "Hello." },
  });
  assert.equal(missing.status, 400);
  assert.equal(missing.body.error, "connection_missing");
  assert.equal(host.models.calls.resolveForRequest, 0);
  assert.equal(host.models.calls.chatComplete, 0);

  const setDisabled = await host.invoke("PATCH", `/campaigns/${id}`, {
    expectedRevision: 1,
    narratorConnectionId: "conn-disabled",
  });
  assert.equal(setDisabled.status, 200);
  const disabled = await host.invoke("POST", `/campaigns/${id}/probes`, {
    action: { kind: "say", text: "Hello." },
  });
  assert.equal(disabled.status, 409);
  assert.equal(disabled.body.error, "connection_unavailable");
  assert.match(disabled.body.message, /not available/);
  assert.equal(host.models.calls.resolveForRequest, 1);
  assert.equal(host.models.calls.chatComplete, 0);

  const setIncompatible = await host.invoke("PATCH", `/campaigns/${id}`, {
    expectedRevision: 2,
    narratorConnectionId: "conn-incompatible",
  });
  assert.equal(setIncompatible.status, 200);
  const incompatible = await host.invoke("POST", `/campaigns/${id}/probes`, {
    action: { kind: "say", text: "Hello." },
  });
  assert.equal(incompatible.status, 409);
  assert.equal(incompatible.body.error, "connection_unavailable");
  assert.equal(host.models.calls.resolveForRequest, 2);
  assert.equal(host.models.calls.chatComplete, 0);
});

test("job status and logs omit credentials, prompt text, and prose in metrics", async (t) => {
  const host = await setup({
    "conn-1": {
      chat: () => ({
        content: JSON.stringify({
          beats: [{ kind: "narration", text: "BEAT_PROSE_ONLY" }],
          recap: "RECAP_PROSE_ONLY",
          choices: [],
          changes: { npcs: [], quests: [], facts: [], pressures: [] },
        }),
        finishReason: "stop",
      }),
    },
  });
  t.after(() => host.cleanup());
  const created = await createCampaign(host.invoke, {
    premise: "PREMISE_SECRET_123 is the premise.",
  });
  const id = created.campaign.id;
  const started = await host.invoke("POST", `/campaigns/${id}/probes`, {
    action: { kind: "do", text: "ACTION_SECRET_456" },
    mode: "turn",
  });
  const settled = await waitForJob(host.invoke, started.body.jobId);
  assert.equal(settled.body.status, "succeeded");
  const statusText = JSON.stringify(settled.body);
  assert.ok(!statusText.includes("PREMISE_SECRET_123"));
  assert.ok(!statusText.includes("ACTION_SECRET_456"));
  assert.ok(!JSON.stringify(settled.body.metrics).includes("BEAT_PROSE_ONLY"));
  assert.ok(!JSON.stringify(settled.body.metrics).includes("RECAP_PROSE_ONLY"));
  assert.ok(settled.body.result.beats[0].text.includes("BEAT_PROSE_ONLY"));
  const logsText = JSON.stringify(host.logger.lines);
  assert.ok(!logsText.includes("PREMISE_SECRET_123"));
  assert.ok(!logsText.includes("ACTION_SECRET_456"));
  assert.ok(!logsText.includes("BEAT_PROSE_ONLY"));
  assert.equal(host.models.calls.chatComplete, 1);

  const removedEval = await host.invoke("POST", "/eval/probe", {
    campaignId: id,
    action: { kind: "do", text: "ACTION_SECRET_789" },
  });
  assert.equal(removedEval.status, 404);
  assert.equal(host.models.calls.chatComplete, 1);
});

test("unknown jobs return bounded errors", async (t) => {
  const host = await setup();
  t.after(() => host.cleanup());
  const missing = await host.invoke("GET", "/probes/00000000-0000-4000-8000-000000000001");
  assert.equal(missing.status, 404);
  const missingCancel = await host.invoke("POST", "/probes/00000000-0000-4000-8000-000000000001/cancel");
  assert.equal(missingCancel.status, 404);
  const badId = await host.invoke("GET", "/probes/bad job id!");
  assert.equal(badId.status, 400);
  const missingJob = await host.invoke("GET", "/jobs/00000000-0000-4000-8000-000000000001");
  assert.equal(missingJob.status, 404);
  const missingJobCancel = await host.invoke("POST", "/jobs/00000000-0000-4000-8000-000000000001/cancel");
  assert.equal(missingJobCancel.status, 404);
});

test("host routes never list turn documents", () => {
  assert.deepEqual(turnListCalls, []);
});
