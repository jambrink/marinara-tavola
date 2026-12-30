import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_TAVOLA_SETTINGS } from "../src/core/settings.ts";
import { createCampaign, createHost, progressIdFor } from "./host-kit.mjs";
import { writeCounts } from "./fake-host.mjs";

const SETTINGS_ID = "tavola:settings";

function settingsBody(overrides = {}) {
  return {
    expectedRevision: null,
    narratorConnectionId: "conn-narrator",
    planConnectionId: null,
    recordsConnectionId: "conn-records",
    speakerConnectionId: "conn-speaker",
    imageConnectionId: "conn-image",
    storeRawModelOutput: false,
    paintAutomatically: false,
    portraits: "two",
    ...overrides,
  };
}

function modelCallCounts(host) {
  return {
    resolve: host.models.calls.resolve,
    resolveForRequest: host.models.calls.resolveForRequest,
    chatComplete: host.models.calls.chatComplete,
    fitContext: host.models.calls.fitContext,
  };
}

test("GET /settings returns the built-in defaults without writing when no document exists", async (t) => {
  const host = await createHost(t);
  const response = await host.invoke("GET", "/settings");
  assert.equal(response.status, 200, JSON.stringify(response.body));
  assert.deepEqual(response.body.settings, DEFAULT_TAVOLA_SETTINGS);
  assert.equal(response.body.revision, null);
  assert.deepEqual(writeCounts(host.documents), { create: 0, update: 0, remove: 0 });
  assert.equal(host.documents.peek(SETTINGS_ID), null);
  assert.deepEqual(modelCallCounts(host), {
    resolve: 0,
    resolveForRequest: 0,
    chatComplete: 0,
    fitContext: 0,
  });
});

test("PUT /settings creates the singleton and GET round-trips every field", async (t) => {
  const host = await createHost(t);
  const body = settingsBody();
  const created = await host.invoke("PUT", "/settings", body);
  assert.equal(created.status, 200, JSON.stringify(created.body));
  assert.equal(created.body.revision, 1);
  assert.deepEqual(created.body.settings, {
    narratorConnectionId: "conn-narrator",
    planConnectionId: null,
    recordsConnectionId: "conn-records",
    speakerConnectionId: "conn-speaker",
    imageConnectionId: "conn-image",
    storeRawModelOutput: false,
    paintAutomatically: false,
    portraits: "two",
  });
  const record = host.documents.peek(SETTINGS_ID);
  assert.equal(record.kind, "tavola-settings");
  assert.equal(record.revision, 1);
  assert.deepEqual(record.data, created.body.settings);
  const read = await host.invoke("GET", "/settings");
  assert.equal(read.status, 200);
  assert.equal(read.body.revision, 1);
  assert.deepEqual(read.body.settings, created.body.settings);
  assert.deepEqual(writeCounts(host.documents), { create: 1, update: 0, remove: 0 });
  assert.deepEqual(modelCallCounts(host), {
    resolve: 0,
    resolveForRequest: 0,
    chatComplete: 0,
    fitContext: 0,
  });
});

test("PUT /settings updates under CAS and reports the new revision", async (t) => {
  const host = await createHost(t);
  const created = await host.invoke("PUT", "/settings", settingsBody());
  assert.equal(created.status, 200);
  const updated = await host.invoke(
    "PUT",
    "/settings",
    settingsBody({
      expectedRevision: 1,
      narratorConnectionId: null,
      planConnectionId: "conn-plan",
      storeRawModelOutput: true,
      paintAutomatically: true,
      portraits: "one",
    }),
  );
  assert.equal(updated.status, 200, JSON.stringify(updated.body));
  assert.equal(updated.body.revision, 2);
  assert.equal(updated.body.settings.narratorConnectionId, null);
  assert.equal(updated.body.settings.planConnectionId, "conn-plan");
  assert.equal(updated.body.settings.portraits, "one");
  const read = await host.invoke("GET", "/settings");
  assert.equal(read.body.revision, 2);
  assert.deepEqual(read.body.settings, updated.body.settings);
  assert.equal(host.documents.peek(SETTINGS_ID).revision, 2);
  assert.deepEqual(writeCounts(host.documents), { create: 1, update: 1, remove: 0 });
});

test("PUT /settings refuses a stale or wrong expectedRevision with the current revision", async (t) => {
  const host = await createHost(t);
  await host.invoke("PUT", "/settings", settingsBody());
  await host.invoke("PUT", "/settings", settingsBody({ expectedRevision: 1, portraits: "one" }));
  const stale = await host.invoke("PUT", "/settings", settingsBody({ expectedRevision: 1 }));
  assert.equal(stale.status, 409);
  assert.deepEqual(stale.body, { error: "conflict", currentRevision: 2 });
  const createWhenExists = await host.invoke("PUT", "/settings", settingsBody({ expectedRevision: null }));
  assert.equal(createWhenExists.status, 409);
  assert.deepEqual(createWhenExists.body, { error: "conflict", currentRevision: 2 });
  const read = await host.invoke("GET", "/settings");
  assert.equal(read.body.revision, 2);
  assert.equal(read.body.settings.portraits, "one");
  assert.deepEqual(writeCounts(host.documents), { create: 1, update: 1, remove: 0 });
});

test("PUT /settings refuses an update revision when no document exists", async (t) => {
  const host = await createHost(t);
  const response = await host.invoke("PUT", "/settings", settingsBody({ expectedRevision: 3 }));
  assert.equal(response.status, 409);
  assert.deepEqual(response.body, { error: "conflict", currentRevision: null });
  assert.deepEqual(writeCounts(host.documents), { create: 0, update: 0, remove: 0 });
  const read = await host.invoke("GET", "/settings");
  assert.equal(read.body.revision, null);
  assert.deepEqual(read.body.settings, DEFAULT_TAVOLA_SETTINGS);
});

test("PUT /settings validates body shape, bounds, and enums before any write", async (t) => {
  const host = await createHost(t);
  const cases = [
    { body: "nope", issues: [{ path: "", code: "input.type" }] },
    { body: 42, issues: [{ path: "", code: "input.type" }] },
    { body: null, issues: [{ path: "", code: "input.type" }] },
    { body: [1, 2], issues: [{ path: "", code: "input.type" }] },
    {
      body: settingsBody({ bogus: true }),
      issues: [{ path: "bogus", code: "unknown_key" }],
    },
    {
      body: settingsBody({ narratorConnectionId: "random" }),
      issues: [{ path: "narratorConnectionId", code: "narratorConnectionId.reserved" }],
    },
    {
      body: settingsBody({ imageConnectionId: "__local_sidecar__" }),
      issues: [{ path: "imageConnectionId", code: "imageConnectionId.reserved" }],
    },
    {
      body: settingsBody({ planConnectionId: "" }),
      issues: [{ path: "planConnectionId", code: "planConnectionId.required" }],
    },
    {
      body: settingsBody({ recordsConnectionId: "x".repeat(201) }),
      issues: [{ path: "recordsConnectionId", code: "recordsConnectionId.too_long" }],
    },
    {
      body: settingsBody({ speakerConnectionId: 42 }),
      issues: [{ path: "speakerConnectionId", code: "speakerConnectionId.type" }],
    },
    {
      body: settingsBody({ storeRawModelOutput: "yes" }),
      issues: [{ path: "storeRawModelOutput", code: "storeRawModelOutput.invalid" }],
    },
    {
      body: settingsBody({ paintAutomatically: null }),
      issues: [{ path: "paintAutomatically", code: "paintAutomatically.invalid" }],
    },
    {
      body: settingsBody({ portraits: "three" }),
      issues: [{ path: "portraits", code: "portraits.invalid" }],
    },
    {
      body: settingsBody({ expectedRevision: 0 }),
      issues: [{ path: "expectedRevision", code: "expectedRevision.invalid" }],
    },
    {
      body: settingsBody({ expectedRevision: "1" }),
      issues: [{ path: "expectedRevision", code: "expectedRevision.invalid" }],
    },
  ];
  const missingField = settingsBody();
  delete missingField.speakerConnectionId;
  cases.push({
    body: missingField,
    issues: [{ path: "speakerConnectionId", code: "speakerConnectionId.type" }],
  });
  const missingRevision = settingsBody();
  delete missingRevision.expectedRevision;
  cases.push({
    body: missingRevision,
    issues: [{ path: "expectedRevision", code: "expectedRevision.invalid" }],
  });
  for (const entry of cases) {
    const response = await host.invoke("PUT", "/settings", entry.body);
    assert.equal(response.status, 400, JSON.stringify(entry.body));
    assert.equal(response.body.error, "invalid_input", JSON.stringify(entry.body));
    assert.deepEqual(response.body.issues, entry.issues, JSON.stringify(entry.body));
  }
  assert.deepEqual(writeCounts(host.documents), { create: 0, update: 0, remove: 0 });
  assert.equal(host.documents.peek(SETTINGS_ID), null);
  assert.deepEqual(modelCallCounts(host), {
    resolve: 0,
    resolveForRequest: 0,
    chatComplete: 0,
    fitContext: 0,
  });
});

test("PUT /settings refuses an over-size body before validation", async (t) => {
  const host = await createHost(t);
  const response = await host.invoke(
    "PUT",
    "/settings",
    settingsBody({ narratorConnectionId: "x".repeat(20000) }),
  );
  assert.equal(response.status, 413);
  assert.equal(response.body.error, "body_too_large");
  assert.deepEqual(writeCounts(host.documents), { create: 0, update: 0, remove: 0 });
});

test("settings writes leave campaign documents untouched and make no model calls", async (t) => {
  const host = await createHost(t);
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const beforeCampaign = host.documents.peek(campaignId);
  const beforeProgress = host.documents.peek(progressIdFor(campaignId));
  const beforeWrites = writeCounts(host.documents);
  const put = await host.invoke("PUT", "/settings", settingsBody());
  assert.equal(put.status, 200);
  const update = await host.invoke(
    "PUT",
    "/settings",
    settingsBody({ expectedRevision: 1, portraits: "one" }),
  );
  assert.equal(update.status, 200);
  assert.deepEqual(host.documents.peek(campaignId), beforeCampaign);
  assert.deepEqual(host.documents.peek(progressIdFor(campaignId)), beforeProgress);
  const list = await host.invoke("GET", "/campaigns");
  assert.equal(list.status, 200);
  assert.equal(list.body.campaigns[0].revision, beforeCampaign.revision);
  // Only the two settings writes happened.
  assert.deepEqual(writeCounts(host.documents), {
    create: beforeWrites.create + 1,
    update: beforeWrites.update + 1,
    remove: 0,
  });
  assert.deepEqual(modelCallCounts(host), {
    resolve: 0,
    resolveForRequest: 0,
    chatComplete: 0,
    fitContext: 0,
  });
});

test("story backups never include the Tavola-wide settings document", async (t) => {
  const host = await createHost(t);
  const created = await createCampaign(host);
  const put = await host.invoke(
    "PUT",
    "/settings",
    settingsBody({ imageConnectionId: "conn-settings-image", portraits: "two" }),
  );
  assert.equal(put.status, 200);
  const backup = await host.invoke("GET", `/campaigns/${created.campaign.id}/backup`);
  assert.equal(backup.status, 200, JSON.stringify(backup.body));
  const serialized = JSON.stringify(backup.body);
  assert.equal(serialized.includes("tavola-settings"), false);
  assert.equal(serialized.includes("tavola:settings"), false);
  // Settings-only values and fields stay out; the campaign's own connection
  // ids are cleared by the backup either way.
  assert.equal(serialized.includes("conn-settings-image"), false);
  assert.equal(serialized.includes("conn-speaker"), false);
  assert.equal(serialized.includes("paintAutomatically"), false);
  assert.equal(serialized.includes("portraits"), false);
});

test("settings routes keep the admin gate and refuse unauthorized requests", async (t) => {
  const host = await createHost(t);
  const get = await host.invoke("GET", "/settings", undefined, { authorized: false });
  assert.equal(get.status, 403);
  const put = await host.invoke("PUT", "/settings", settingsBody(), { authorized: false });
  assert.equal(put.status, 403);
  assert.deepEqual(writeCounts(host.documents), { create: 0, update: 0, remove: 0 });
  assert.equal(host.documents.peek(SETTINGS_ID), null);
});

test("an unreadable stored settings document fails closed on GET and PUT", async (t) => {
  const host = await createHost(t);
  await host.documents.store.create({
    id: SETTINGS_ID,
    packageId: "tavola",
    kind: "tavola-settings",
    name: "Tavola settings",
    description: "",
    data: { bogus: true },
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  });
  const get = await host.invoke("GET", "/settings");
  assert.equal(get.status, 500);
  assert.equal(get.body.error, "stored_invalid");
  const put = await host.invoke("PUT", "/settings", settingsBody());
  assert.equal(put.status, 500);
  assert.equal(put.body.error, "stored_invalid");
  // The corrupt record is still the only settings document; nothing overwrote it.
  assert.deepEqual(host.documents.peek(SETTINGS_ID).data, { bogus: true });
  assert.deepEqual(modelCallCounts(host), {
    resolve: 0,
    resolveForRequest: 0,
    chatComplete: 0,
    fitContext: 0,
  });
});
