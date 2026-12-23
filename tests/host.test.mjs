import test from "node:test";
import assert from "node:assert/strict";
import { SAVE_VERSION } from "../src/core/save-version.ts";
import { activate } from "../src/server/index.ts";
import { createTavolaService } from "../src/server/service.ts";
import { registerTavolaRoutes } from "../src/server/routes.ts";
import {
  campaignBody,
  createFakeActivation,
  createFakeApp,
  createFakeDocuments,
  createFakeLanguageModels,
  createFakeLogger,
  turnListCalls,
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
      "GET /setup-jobs/:jobId",
      "PATCH /campaigns/:id",
      "PATCH /campaigns/:id/save-points/:savePointId",
      "POST /campaigns",
      "POST /campaigns/:id/back-off",
      "POST /campaigns/:id/corrections",
      "POST /campaigns/:id/head",
      "POST /campaigns/:id/opening",
      "POST /campaigns/:id/regenerate",
      "POST /campaigns/:id/remove",
      "POST /campaigns/:id/roll",
      "POST /campaigns/:id/save-points",
      "POST /campaigns/:id/save-points/:savePointId/remove",
      "POST /campaigns/:id/turns",
      "POST /campaigns/import",
      "POST /jobs/:jobId/cancel",
      "POST /setup-jobs/:jobId/cancel",
      "POST /setup-jobs/guided",
      "POST /setup-jobs/pitch",
    ],
  );

  const empty = await host.invoke("GET", "/campaigns");
  assert.equal(empty.status, 200);
  assert.deepEqual(empty.body, { campaigns: [] });

  const created = await createCampaign(host.invoke);
  assert.equal(created.revision, 1);
  assert.equal(created.campaign.schemaVersion, SAVE_VERSION);
  assert.equal(created.campaign.rulesVersion, SAVE_VERSION);
  assert.equal(Object.hasOwn(created.campaign, "seed"), false);
  assert.match(created.campaign.id, /^tavola:campaign:[0-9a-f-]{36}$/);
  assert.equal(created.campaign.title, "Flooded City");
  assert.equal(created.campaign.narratorConnectionId, "conn-1");
  assert.equal(created.campaign.recordsConnectionId, null);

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
  for (const invalid of ["not-an-id", "tavola:campaign:bad"]) {
    const badRemove = await host.invoke("POST", `/campaigns/${invalid}/remove`);
    assert.equal(badRemove.status, 400, invalid);
    assert.equal(badRemove.body.error, "invalid_input", invalid);
    assert.deepEqual(badRemove.body.issues, [{ path: "id", code: "id.invalid" }], invalid);
  }
  assert.equal(host.documents.calls.remove, 0);
});

test("campaign create accepts an optional recordsConnectionId and rejects bad values", async (t) => {
  const host = await setup();
  t.after(() => host.cleanup());
  const created = await host.invoke(
    "POST",
    "/campaigns",
    campaignBody({ recordsConnectionId: "conn-records" }),
  );
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.equal(created.body.campaign.recordsConnectionId, "conn-records");
  const detail = await host.invoke("GET", `/campaigns/${created.body.campaign.id}`);
  assert.equal(detail.status, 200);
  assert.equal(detail.body.campaign.recordsConnectionId, "conn-records");
  const reserved = await host.invoke("POST", "/campaigns", campaignBody({ recordsConnectionId: "random" }));
  assert.equal(reserved.status, 400);
  assert.ok(
    reserved.body.issues.some(
      (entry) => entry.path === "recordsConnectionId" && entry.code === "recordsConnectionId.reserved",
    ),
  );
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
    recordsConnectionId: "conn-records",
    openingPlan: "Start at the east dock.",
  });
  assert.equal(first.status, 200);
  assert.equal(first.body.revision, 2);
  assert.equal(first.body.campaign.title, "Newer title");
  assert.equal(first.body.campaign.tone, "grim");
  assert.equal(first.body.campaign.recordsConnectionId, "conn-records");
  assert.equal(first.body.campaign.openingPlan, "Start at the east dock.");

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
  assert.equal(detail.body.campaign.recordsConnectionId, "conn-records");
  assert.equal(detail.body.campaign.openingPlan, "Start at the east dock.");

  const reserved = await host.invoke("PATCH", `/campaigns/${id}`, {
    expectedRevision: 2,
    recordsConnectionId: "random",
  });
  assert.equal(reserved.status, 400);
  assert.ok(
    reserved.body.issues.some(
      (entry) => entry.path === "recordsConnectionId" && entry.code === "recordsConnectionId.reserved",
    ),
  );
  const longPlan = await host.invoke("PATCH", `/campaigns/${id}`, {
    expectedRevision: 2,
    openingPlan: "p".repeat(2001),
  });
  assert.equal(longPlan.status, 400);
  assert.ok(longPlan.body.issues.some((entry) => entry.code === "openingPlan.too_long"));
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

  const badOpening = await host.invoke("POST", `/campaigns/${id}/opening`, {
    requestId: "invalid request id!",
    expectedHeadRequestId: null,
  });
  assert.equal(badOpening.status, 400);

  const hugeOpening = await host.invoke("POST", `/campaigns/${id}/opening`, {
    requestId: "req-huge",
    expectedHeadRequestId: null,
    pad: "x".repeat(20000),
  });
  assert.equal(hugeOpening.status, 413);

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

test("maximum-length emoji campaign inputs pass the byte caps", async (t) => {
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

test("unknown jobs return bounded errors", async (t) => {
  const host = await setup();
  t.after(() => host.cleanup());
  const missingJob = await host.invoke("GET", "/jobs/00000000-0000-4000-8000-000000000001");
  assert.equal(missingJob.status, 404);
  const missingJobCancel = await host.invoke("POST", "/jobs/00000000-0000-4000-8000-000000000001/cancel");
  assert.equal(missingJobCancel.status, 404);
  const badJob = await host.invoke("GET", "/jobs/bad job id!");
  assert.equal(badJob.status, 400);
});

test("host routes never list turn documents", () => {
  assert.deepEqual(turnListCalls, []);
});
