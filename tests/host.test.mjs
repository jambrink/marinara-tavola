import test from "node:test";
import assert from "node:assert/strict";
import { SAVE_VERSION } from "../src/core/save-version.ts";
import { activate } from "../src/server/index.ts";
import { CampaignQueue } from "../src/server/queue.ts";
import { recoverCampaignProgress } from "../src/server/recovery.ts";
import { CAMPAIGN_BODY_MAX_BYTES, createTavolaService } from "../src/server/service.ts";
import { tavolaWebRoutes } from "../src/server/routes.ts";
import { TavolaDocumentStore } from "../src/server/store.ts";
import { TurnClassificationCache } from "../src/server/turn-classification-cache.ts";
import {
  campaignBody,
  createFakeActivation,
  createFakeDocuments,
  createFakeLanguageModels,
  createFakeLogger,
  createFakeWebHost,
  turnListCalls,
  waitForCondition,
  waitForJob,
} from "./fake-host.mjs";
import { createHost, openCampaign } from "./host-kit.mjs";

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
      "GET /art/owners",
      "GET /campaigns",
      "GET /campaigns/:id",
      "GET /campaigns/:id/art",
      "GET /campaigns/:id/art-auto",
      "GET /campaigns/:id/art/:assetId",
      "GET /campaigns/:id/art/pool",
      "GET /campaigns/:id/backup",
      "GET /campaigns/:id/history",
      "GET /campaigns/:id/lines",
      "GET /campaigns/:id/plans",
      "GET /campaigns/:id/reader",
      "GET /campaigns/:id/turns/:turnId",
      "GET /campaigns/:id/turns/:turnId/bookmark",
      "GET /campaigns/:id/turns/:turnId/feedback",
      "GET /campaigns/:id/turns/:turnId/speaker-labels",
      "GET /connections/:connectionId",
      "GET /jobs/:jobId",
      "GET /settings",
      "GET /setup-jobs/:jobId",
      "PATCH /campaigns/:id",
      "PATCH /campaigns/:id/save-points/:savePointId",
      "PATCH /campaigns/:id/turns/:turnId/bookmark",
      "PATCH /campaigns/:id/turns/:turnId/feedback",
      "PATCH /campaigns/:id/turns/:turnId/speaker-labels",
      "POST /campaigns",
      "POST /campaigns/:id/art/assignments",
      "POST /campaigns/:id/art/jobs",
      "POST /campaigns/:id/art/jobs/:jobId/commit",
      "POST /campaigns/:id/art/jobs/:jobId/heartbeat",
      "POST /campaigns/:id/art/jobs/:jobId/release",
      "POST /campaigns/:id/back-off",
      "POST /campaigns/:id/corrections",
      "POST /campaigns/:id/head",
      "POST /campaigns/:id/lines",
      "POST /campaigns/:id/lines/:lineId/select",
      "POST /campaigns/:id/opening",
      "POST /campaigns/:id/regenerate",
      "POST /campaigns/:id/remove",
      "POST /campaigns/:id/roll",
      "POST /campaigns/:id/save-points",
      "POST /campaigns/:id/save-points/:savePointId/remove",
      "POST /campaigns/:id/turns",
      "POST /campaigns/:id/turns/:turnId/speaker-labels/ensure",
      "POST /campaigns/import",
      "POST /jobs/:jobId/cancel",
      "POST /setup-jobs/:jobId/cancel",
      "POST /setup-jobs/guided",
      "POST /setup-jobs/pitch",
      "PUT /campaigns/:id/art-auto",
      "PUT /settings",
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

test("duplicate create does not overwrite the existing document", async (t) => {
  const fixedId = "00000000-0000-4000-8000-000000000001";
  const host = await createHost(
    t,
    { "conn-1": {} },
    { randomUUID: () => fixedId, now: () => "2026-12-14T00:00:00.000Z" },
  );
  const first = await host.invoke("POST", "/campaigns", campaignBody({ title: "Original" }));
  assert.equal(first.status, 201);
  const second = await host.invoke("POST", "/campaigns", campaignBody({ title: "Overwrite" }));
  assert.equal(second.status, 409);
  assert.equal(second.body.error, "conflict");
  // The first create wrote the Campaign and its automatic-painting document;
  // the duplicate refused before any write.
  assert.equal(host.documents.calls.create, 2);
  const detail = await host.invoke("GET", `/campaigns/${first.body.campaign.id}`);
  assert.equal(detail.status, 200);
  assert.equal(detail.body.campaign.title, "Original");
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

  const huge = await host.invoke(
    "POST",
    "/campaigns",
    campaignBody({ premise: "x".repeat(CAMPAIGN_BODY_MAX_BYTES + 100) }),
  );
  assert.equal(huge.status, 413);
  assert.equal(huge.body.error, "body_too_large");
  assert.equal(host.documents.calls.create, 0);

  const created = await createCampaign(host.invoke);
  const id = created.campaign.id;
  const hugePatch = await host.invoke("PATCH", `/campaigns/${id}`, {
    expectedRevision: 1,
    premise: "x".repeat(CAMPAIGN_BODY_MAX_BYTES + 100),
  });
  assert.equal(hugePatch.status, 413);
  assert.equal(hugePatch.body.error, "body_too_large");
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

test("waitForCondition awaits an async predicate before returning", async () => {
  let calls = 0;
  await waitForCondition(
    async () => {
      calls += 1;
      return calls >= 3;
    },
    "third predicate call",
    1000,
  );
  assert.equal(calls, 3);
});

test("waitForCondition keeps waiting while an async predicate is pending", async () => {
  let calls = 0;
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  let returned = false;
  const waiting = waitForCondition(
    async () => {
      calls += 1;
      if (calls > 1) await gate;
      return calls > 1;
    },
    "gated predicate",
    1000,
  ).then(() => {
    returned = true;
  });
  for (let i = 0; i < 100 && calls < 2; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
  assert.equal(calls, 2, "the helper polls again after a false async result");
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(returned, false, "the helper waits while the predicate promise is pending");
  release();
  await waiting;
  assert.equal(returned, true);
});

test("waitForCondition throws after the timeout when an async predicate never passes", async () => {
  await assert.rejects(
    waitForCondition(async () => false, "never-true predicate", 30),
    /Timeout waiting for never-true predicate/,
  );
});

test("host routes never list turn documents", () => {
  assert.deepEqual(turnListCalls, []);
});

test("recovery stops at a cyclic Progress read and leaves the head unchanged", async () => {
  // The Progress validator rejects parent cycles, so a stored document never
  // reaches recovery with one. This mock store bypasses validation on read to
  // exercise the defensive visited-set branch in the recovery walk directly.
  const now = "2026-12-15T00:00:00.000Z";
  const campaignId = "tavola:campaign:00000000-0000-4000-8000-000000000001";
  const turnId = (suffix) => `tavola:turn:00000000-0000-4000-8000-0000000000${suffix}`;
  const node = (suffix, parentId) => ({
    turnId: turnId(suffix),
    parentId,
    kind: "act",
    requestId: `req-0000000000${suffix}`,
    requestHash: "a".repeat(64),
    versionKey: "0123456789abcdef0123456789abcdef",
    storyPoint: 1,
    recap: "Recap.",
    createdAt: now,
    schemaVersion: SAVE_VERSION,
    rulesVersion: SAVE_VERSION,
    offeredCheckId: null,
    revealedCheckId: null,
    chapterEnd: null,
  });
  // A two-node parent cycle: a points at b and b points back at a.
  const cyclic = {
    schemaVersion: SAVE_VERSION,
    campaignId,
    headTurnId: turnId("0a"),
    nodes: [node("0a", turnId("0b")), node("0b", turnId("0a"))],
    inflight: null,
    interrupted: [],
    turnLost: null,
    turnAnnotations: [],
    lines: [],
    activeLineId: null,
  };
  const record = {
    id: "tavola:progress:00000000-0000-4000-8000-000000000001",
    packageId: "tavola",
    kind: "progress",
    name: "Progress",
    description: "",
    data: cyclic,
    revision: 1,
    createdAt: now,
    updatedAt: now,
  };
  const readTurnIds = [];
  const writes = [];
  const store = {
    async readProgress(id) {
      assert.equal(id, campaignId);
      return { ok: true, record, progress: cyclic };
    },
    async readTurn(id) {
      readTurnIds.push(id);
      return { ok: false, reason: "not_found" };
    },
    async updateProgress(progress) {
      writes.push(progress);
      return { ...record, data: progress, revision: record.revision + 1 };
    },
    async removeTurnById() {
      throw new Error("no inflight marker, so no Turn removal is expected");
    },
  };
  const jobs = { liveTurnJob: () => null };
  const outcome = await recoverCampaignProgress(
    store,
    jobs,
    { id: campaignId, lifecycle: "ready" },
    () => now,
  );

  assert.equal(outcome.ok, true);
  assert.equal(outcome.changed, true);
  // Termination: the classification walk and the recovery walk each read the
  // two cyclic Turns exactly once. Without the visited set the recovery walk
  // would never return.
  assert.deepEqual(readTurnIds, [turnId("0a"), turnId("0b"), turnId("0a"), turnId("0b")]);
  // The walk marked both cyclic nodes lost but never moved the head.
  assert.equal(outcome.progress.headTurnId, turnId("0a"));
  assert.deepEqual(
    outcome.progress.nodes.map((entry) => entry.lost),
    [true, true],
  );
  assert.deepEqual(outcome.progress.turnLost.lostTurnIds, [turnId("0a"), turnId("0b")]);
  // The single write keeps the original head, so a cyclic read can never
  // repoint the campaign.
  assert.equal(writes.length, 1);
  assert.equal(writes[0].headTurnId, turnId("0a"));
});

test("recovery keeps turn annotations byte-for-byte through stale inflight and lost-node discovery", async () => {
  const now = "2026-12-15T00:00:00.000Z";
  const campaignId = "tavola:campaign:00000000-0000-4000-8000-000000000001";
  const turnId = (suffix) => `tavola:turn:00000000-0000-4000-8000-0000000000${suffix}`;
  const node = (suffix, parentId, kind = "act") => ({
    turnId: turnId(suffix),
    parentId,
    kind,
    requestId: `req-0000000000${suffix}`,
    requestHash: "a".repeat(64),
    versionKey: "0123456789abcdef0123456789abcdef",
    storyPoint: 1,
    recap: "Recap.",
    createdAt: now,
    schemaVersion: SAVE_VERSION,
    rulesVersion: SAVE_VERSION,
    offeredCheckId: null,
    revealedCheckId: null,
    chapterEnd: null,
  });
  const annotations = [
    {
      turnId: turnId("0a"),
      feedback: { rating: "up", note: "Line one.\nLine two \u{1F31F}", feedbackRevision: 4 },
    },
    {
      turnId: turnId("0b"),
      speaker: {
        status: "ready",
        quotes: [
          { q: 1, speaker: "npc:1", origin: "model" },
          { q: 2, speaker: "you", origin: "player" },
        ],
        failureCode: null,
        updatedAt: now,
      },
    },
  ];
  const progress = {
    schemaVersion: SAVE_VERSION,
    campaignId,
    headTurnId: turnId("0b"),
    nodes: [node("0a", null, "opening"), node("0b", turnId("0a"))],
    // A stale inflight marker for a Turn that was never indexed.
    inflight: {
      requestId: "req-stale-0001",
      requestHash: "b".repeat(64),
      turnId: turnId("0c"),
      kind: "act",
      parentId: turnId("0b"),
      guardHeadTurnId: null,
      regenerateTargetId: null,
      startedAt: now,
    },
    interrupted: [],
    turnLost: null,
    turnAnnotations: annotations,
    lines: [],
    activeLineId: null,
  };
  const record = {
    id: "tavola:progress:00000000-0000-4000-8000-000000000001",
    packageId: "tavola",
    kind: "progress",
    name: "Progress",
    description: "",
    data: progress,
    revision: 1,
    createdAt: now,
    updatedAt: now,
  };
  const writes = [];
  const removedTurnIds = [];
  const store = {
    async readProgress(id) {
      assert.equal(id, campaignId);
      return { ok: true, record, progress };
    },
    async readTurn(id) {
      // The head Turn body is missing; its parent opening Turn loads.
      if (id === turnId("0a")) return { ok: true, turn: { campaignId } };
      return { ok: false, reason: "not_found" };
    },
    async updateProgress(next) {
      writes.push(next);
      return { ...record, data: next, revision: record.revision + 1 };
    },
    async removeTurnById(id) {
      removedTurnIds.push(id);
    },
  };
  const jobs = { liveTurnJob: () => null };
  const outcome = await recoverCampaignProgress(
    store,
    jobs,
    { id: campaignId, lifecycle: "ready" },
    () => now,
  );

  assert.equal(outcome.ok, true);
  assert.equal(outcome.changed, true);
  assert.equal(writes.length, 1);
  const written = writes[0];
  // The stale marker clears, the unindexed inflight Turn removal is attempted,
  // and the missing head body marks its node lost and moves the head back.
  assert.equal(written.inflight, null);
  assert.deepEqual(removedTurnIds, [turnId("0c")]);
  assert.equal(written.interrupted.length, 1);
  assert.equal(written.interrupted[0].requestId, "req-stale-0001");
  assert.equal(written.nodes[1].lost, true);
  assert.equal(written.headTurnId, turnId("0a"));
  // Both annotation parts survive the clone and the transform byte-for-byte.
  assert.deepEqual(written.turnAnnotations, annotations);
  assert.equal(JSON.stringify(written.turnAnnotations), JSON.stringify(annotations));
});

test("non-admin requests are refused with 403 before the handler on every route", async (t) => {
  const documents = createFakeDocuments();
  const models = createFakeLanguageModels({ "conn-1": {} });
  const logger = createFakeLogger();
  const service = createTavolaService({
    documents: documents.store,
    languageModels: models.host,
    logger: logger.logger,
  });
  t.after(() => service.dispose());

  // The fake host simulates the Engine's requirePrivilegedAccess onRequest gate:
  // when authorized is false, every non-media route is refused with 403 before
  // its handler runs, exactly as the Engine refuses a request that has neither
  // a sign-in session, loopback ownership, nor the admin secret.
  const fakeHost = createFakeWebHost({ authorized: false });
  await fakeHost.registerRoutes(tavolaWebRoutes(service), { prefix: "/api/tavola" });

  const routes = fakeHost.routes();
  assert.ok(routes.length > 0, "expected routes to be registered");

  // Route-wide coverage: every non-media route must refuse a non-admin request.
  // Only the explicit art image media GET route may opt into Engine media-file
  // access (media: true) for direct <img> display on admin-secret devices.
  const mediaRoutes = routes.filter((route) => route.media === true);
  assert.deepEqual(
    mediaRoutes.map((route) => `${route.method} ${route.path}`),
    ["GET /campaigns/:id/art/:assetId"],
    "only the registered art image GET route may use media: true",
  );
  let nonMediaHandlersBefore = 0;
  for (const route of routes) {
    const url = route.path.replace(/:([^/]+)/gu, "00000000-0000-4000-8000-000000000001");
    if (route.media === true) {
      // Engine media access skips the package admin gate, so the handler runs
      // and must serve only registered campaign art (404 for unknown ids) with
      // zero document writes.
      const mediaResult = await fakeHost.invoke(route.method, url, {});
      assert.ok(
        mediaResult.status === 400 || mediaResult.status === 404,
        `unknown media asset must be refused (400 or 404), got ${mediaResult.status}`,
      );
      continue;
    }
    nonMediaHandlersBefore = fakeHost.handlerCalls();
    const result = await fakeHost.invoke(route.method, url, {});
    assert.equal(
      result.status,
      403,
      `${route.method} ${route.path} must refuse a non-admin request with 403, got ${result.status}`,
    );
    assert.equal(fakeHost.handlerCalls(), nonMediaHandlersBefore, "non-media handler must not run");
  }

  // Only the media route handler executed above; no document was written.
  assert.equal(
    fakeHost.handlerCalls(),
    mediaRoutes.length,
    "no non-media route handler may run for a non-admin request",
  );
  assert.equal(documents.calls.create, 0);
  assert.equal(documents.calls.update, 0);
  assert.equal(documents.calls.remove, 0);
  assert.equal(models.calls.resolveForRequest, 0);
  assert.equal(models.calls.chatComplete, 0);

  // Sanity: the same routes work when authorized, proving the 403 above is the
  // gate and not a broken route table.
  const authorizedDocs = createFakeDocuments();
  const authorizedHost = createFakeWebHost({ authorized: true });
  const service2 = createTavolaService({
    documents: authorizedDocs.store,
    languageModels: createFakeLanguageModels({ "conn-1": {} }).host,
    logger: createFakeLogger().logger,
  });
  t.after(() => service2.dispose());
  await authorizedHost.registerRoutes(tavolaWebRoutes(service2), { prefix: "/api/tavola" });
  const list = await authorizedHost.invoke("GET", "/campaigns");
  assert.equal(list.status, 200, "authorized requests must reach the handler");
  assert.ok(authorizedHost.handlerCalls() > 0);
});

test("repeated query values keep the Fastify array behavior: ?gm=1&gm=0 is not GM", async (t) => {
  const host = await setup();
  t.after(() => host.cleanup());
  const created = await createCampaign(host.invoke);
  const id = created.campaign.id;

  // Open the campaign so a Turn exists to read.
  const opened = await host.invoke("POST", `/campaigns/${id}/opening`, {
    requestId: "req-open-gm-test",
    expectedHeadRequestId: null,
  });
  assert.equal(opened.status, 202, JSON.stringify(opened.body));
  const settled = await waitForJob(host.invoke, opened.body.jobId);
  assert.equal(settled.body.status, "committed", JSON.stringify(settled.body));
  const turnId = opened.body.turnId;

  // Single ?gm=1 shows the GM view.
  const gm = await host.invoke("GET", `/campaigns/${id}/turns/${turnId}?gm=1`);
  assert.equal(gm.status, 200, JSON.stringify(gm.body));
  assert.ok(gm.body.gm, "single ?gm=1 must include the GM view");

  // Repeated ?gm=1&gm=0 must NOT show the GM view. Fastify passed an array for
  // a repeated key, and ["1","0"] === "1" is false. Collapsing to the first
  // value would wrongly turn this into a GM request.
  const repeated = await host.invoke("GET", `/campaigns/${id}/turns/${turnId}?gm=1&gm=0`);
  assert.equal(repeated.status, 200, JSON.stringify(repeated.body));
  assert.equal(
    repeated.body.gm,
    undefined,
    'repeated ?gm=1&gm=0 must not include the GM view (array !== "1")',
  );

  // Repeated ?gm=0&gm=1 must also not show the GM view.
  const repeatedReverse = await host.invoke("GET", `/campaigns/${id}/turns/${turnId}?gm=0&gm=1`);
  assert.equal(repeatedReverse.status, 200, JSON.stringify(repeatedReverse.body));
  assert.equal(repeatedReverse.body.gm, undefined);

  // No query at all must not show the GM view.
  const plain = await host.invoke("GET", `/campaigns/${id}/turns/${turnId}`);
  assert.equal(plain.status, 200, JSON.stringify(plain.body));
  assert.equal(plain.body.gm, undefined);
});

test("activate refuses an Engine without api.registerRoutes", async () => {
  const documents = createFakeDocuments();
  const models = createFakeLanguageModels({ "conn-1": {} });
  const logger = createFakeLogger();
  const context = {
    package: { id: "tavola", version: "0.1.0" },
    dataDir: ".scratch",
    api: {
      runtime: {
        persistence: { documents: documents.store },
        languageModels: models.host,
        logger: logger.logger,
      },
      // No registerRoutes: simulates an Engine older than Capability API 1.866.
      files: {},
    },
  };
  await assert.rejects(() => activate(context), /web route registration/u);
});

test("activate refuses an Engine without api.files", async () => {
  const documents = createFakeDocuments();
  const models = createFakeLanguageModels({ "conn-1": {} });
  const logger = createFakeLogger();
  const context = {
    package: { id: "tavola", version: "0.1.0" },
    dataDir: ".scratch",
    api: {
      runtime: {
        persistence: { documents: documents.store },
        languageModels: models.host,
        logger: logger.logger,
      },
      registerRoutes: async () => () => {},
      // No files: simulates an Engine older than Capability API 1.866.
    },
  };
  await assert.rejects(() => activate(context), /package files/u);
});

test("Turn classification cache uses a bounded LRU and invalidates every revision", () => {
  const cache = new TurnClassificationCache(2);
  const valid = { ok: true };
  const older = { ok: false, reason: "older", schemaVersion: SAVE_VERSION - 1, errors: [] };
  cache.set("turn-a", 1, valid);
  cache.set("turn-b", 1, older);
  assert.equal(cache.size, 2);
  assert.deepEqual(cache.get("turn-a", 1), valid);
  cache.set("turn-c", 1, valid);
  assert.equal(cache.has("turn-b", 1), false, "the least recently used entry is evicted");
  assert.equal(cache.has("turn-a", 1), true);
  assert.equal(cache.has("turn-c", 1), true);
  assert.equal(cache.size, 2);

  cache.set("turn-a", 2, older);
  cache.invalidate("turn-a");
  assert.equal(cache.has("turn-a", 1), false);
  assert.equal(cache.has("turn-a", 2), false);
  assert.equal(cache.has("turn-c", 1), true, "invalidation is scoped to one Turn id");

  const errorCache = new TurnClassificationCache(1);
  errorCache.set("turn-error", 1, {
    ok: false,
    reason: "invalid",
    schemaVersion: null,
    errors: [{ path: "response", code: "invalid", message: "original" }],
  });
  const first = errorCache.get("turn-error", 1);
  first.errors[0].message = "changed by a caller";
  assert.equal(errorCache.get("turn-error", 1).errors[0].message, "original");
  errorCache.clear();
  assert.equal(errorCache.size, 0);
});

test("classification-only Turn reads match full reads across outcomes and revisions", async (t) => {
  const host = await createHost(t, { "conn-1": {} });
  const created = await createCampaign(host.invoke);
  const opened = await openCampaign(host, created.campaign.id);
  const store = new TavolaDocumentStore(host.documents.store);
  const turnId = opened.turnId;
  const valid = host.documents.peek(turnId).data;
  const projection = (read) => {
    if (read.ok) return { ok: true };
    if (read.reason === "not_found") return { ok: false, reason: "not_found" };
    return {
      ok: false,
      reason: read.reason,
      schemaVersion: read.schemaVersion,
      errors: read.errors,
    };
  };
  const assertSame = async () => {
    const full = await store.readTurn(turnId);
    const cold = await store.readTurn(turnId, { classificationOnly: true });
    const warm = await store.readTurn(turnId, { classificationOnly: true });
    assert.deepEqual(cold, projection(full));
    assert.deepEqual(warm, cold);
    return { full, cold, warm };
  };
  const update = async (data) => {
    const record = host.documents.peek(turnId);
    const saved = await host.documents.store.update({
      id: turnId,
      packageId: "tavola",
      expectedRevision: record.revision,
      name: record.name,
      description: record.description,
      data,
      updatedAt: new Date().toISOString(),
    });
    assert.ok(saved, "the fake Turn revision advances");
  };

  const validRead = await assertSame();
  assert.equal(validRead.cold.ok, true);
  assert.equal(Object.prototype.hasOwnProperty.call(validRead.cold, "turn"), false);

  await update({ ...valid, schemaVersion: SAVE_VERSION - 1 });
  const older = await assertSame();
  assert.equal(older.cold.reason, "older");
  assert.equal(older.cold.schemaVersion, SAVE_VERSION - 1);

  await update({ ...valid, schemaVersion: SAVE_VERSION + 1 });
  const newer = await assertSame();
  assert.equal(newer.cold.reason, "newer");
  assert.equal(newer.cold.schemaVersion, SAVE_VERSION + 1);

  await update({ ...valid, response: { ...valid.response, prose: "" } });
  const invalid = await assertSame();
  assert.equal(invalid.cold.reason, "invalid");
  assert.ok(invalid.cold.errors.length > 0);
  const expectedMessage = invalid.warm.errors[0].message;
  invalid.cold.errors[0].message = "changed by a caller";
  const afterMutation = await store.readTurn(turnId, { classificationOnly: true });
  assert.equal(afterMutation.errors[0].message, expectedMessage, "cached errors are copies");

  assert.equal(await store.removeTurnById(turnId), true);
  const missingFull = await store.readTurn(turnId);
  const missing = await store.readTurn(turnId, { classificationOnly: true });
  assert.deepEqual(missing, projection(missingFull));
  assert.equal(missing.reason, "not_found");

  const recovered = await recoverCampaignProgress(
    store,
    host.service.jobs,
    host.documents.peek(created.campaign.id).data,
    () => "2026-12-29T00:00:00.000Z",
  );
  assert.equal(recovered.ok, true, JSON.stringify(recovered));
  assert.equal(recovered.changed, true);
  assert.ok(recovered.progress);
  assert.equal(
    recovered.progress.nodes.find((node) => node.turnId === turnId)?.lost,
    true,
    "a missing body takes the existing lost-node recovery path",
  );
});

test("Turn and campaign removal invalidate same-revision classifications", async (t) => {
  const host = await createHost(t, { "conn-1": {} });
  const created = await createCampaign(host.invoke);
  const opened = await openCampaign(host, created.campaign.id);
  const store = new TavolaDocumentStore(host.documents.store);
  const turnId = opened.turnId;
  const valid = host.documents.peek(turnId).data;
  const original = host.documents.peek(turnId);
  assert.equal(original.revision, 1, "the fixture starts at the revision used by the cache key");
  const writeRaw = async (data) => {
    const current = host.documents.peek(turnId);
    if (current) {
      assert.equal(await host.documents.store.remove("tavola", turnId, current.revision), true);
    }
    await host.documents.store.create({
      id: turnId,
      packageId: "tavola",
      kind: "turn",
      name: turnId,
      description: "",
      data,
      createdAt: data.createdAt,
      updatedAt: data.createdAt,
    });
  };

  assert.deepEqual(await store.readTurn(turnId, { classificationOnly: true }), { ok: true });
  assert.equal(await store.removeTurnById(turnId), true);
  await writeRaw({ ...valid, schemaVersion: SAVE_VERSION - 1 });
  const older = await store.readTurn(turnId, { classificationOnly: true });
  assert.equal(older.reason, "older", "Turn removal prevents a same-revision stale hit");

  assert.equal(await store.removeCampaign(created.campaign.id), true);
  await writeRaw(valid);
  assert.deepEqual(
    await store.readTurn(turnId, { classificationOnly: true }),
    { ok: true },
    "campaign removal clears classifications for every Turn revision",
  );
});

test("campaign queue isolates a rejected task so later tasks still run", async () => {
  const queue = new CampaignQueue();
  const order = [];
  const first = queue.run("camp-a", () => {
    order.push("first");
    throw new Error("boom");
  });
  const second = queue.run("camp-a", () => {
    order.push("second");
  });
  await assert.rejects(first, /boom/);
  await second;
  assert.deepEqual(order, ["first", "second"]);
  // The rejection did not poison the chain: a later task runs immediately.
  await queue.run("camp-a", () => {
    order.push("third");
  });
  assert.deepEqual(order, ["first", "second", "third"]);
});

test("campaign queue drops settled chains by tail identity without growing", async () => {
  const queue = new CampaignQueue();
  // The chains map is private state, read here only to assert cleanup.
  const chains = queue.chains;
  // One macrotask drains every pending microtask, so a settled tail's cleanup
  // has run by the time this resolves.
  const flush = () => new Promise((resolve) => setImmediate(resolve));

  // A settled chain is removed once its tail settles.
  await queue.run("camp-a", () => {});
  await flush();
  assert.equal(chains.has("camp-a"), false, "the settled chain is removed");

  // A superseded tail's settlement does not remove the newer chain.
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const first = queue.run("camp-b", () => {});
  const staleTail = chains.get("camp-b");
  const second = queue.run("camp-b", () => gate);
  const liveTail = chains.get("camp-b");
  assert.notEqual(staleTail, liveTail);
  await first;
  // The stale tail's cleanup was registered before this await, so it has run.
  await staleTail;
  assert.equal(chains.get("camp-b"), liveTail, "the newer chain survives the stale cleanup");
  release();
  await second;
  await flush();
  assert.equal(chains.has("camp-b"), false, "the newer chain is removed once it settles");

  // Sequential runs across many campaigns leave no growth behind.
  for (let index = 0; index < 24; index += 1) {
    await queue.run(`camp-${index}`, () => {});
  }
  await flush();
  assert.equal(chains.size, 0, "no chain survives its settlement");
});
