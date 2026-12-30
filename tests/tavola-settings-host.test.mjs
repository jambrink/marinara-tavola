import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_TAVOLA_SETTINGS } from "../src/core/settings.ts";
import { createCampaign, createHost, openCampaign } from "./host-kit.mjs";
import { writeCounts } from "./fake-host.mjs";

const SETTINGS_ID = "tavola:settings";

function settingsBody(overrides = {}) {
  return {
    expectedRevision: null,
    narratorConnectionId: "conn-narrator",
    planConnectionId: "conn-plan",
    recordsConnectionId: "conn-records",
    speakerConnectionId: "conn-speaker",
    imageConnectionId: "conn-image",
    storeRawModelOutput: true,
    paintAutomatically: false,
    portraits: "two",
    ...overrides,
  };
}

async function putSettings(host, overrides = {}) {
  const read = await host.invoke("GET", "/settings");
  assert.equal(read.status, 200, JSON.stringify(read.body));
  const response = await host.invoke("PUT", "/settings", {
    ...settingsBody(),
    ...overrides,
    expectedRevision: read.body.revision,
  });
  assert.equal(response.status, 200, JSON.stringify(response.body));
  return response.body;
}

// Creates a campaign, opens it, and exports its backup envelope.
async function exportEnvelope(host, overrides = {}) {
  const created = await createCampaign(host, overrides);
  const campaignId = created.campaign.id;
  await openCampaign(host, campaignId);
  const exported = await host.invoke("GET", `/campaigns/${campaignId}/backup`);
  assert.equal(exported.status, 200, JSON.stringify(exported.body));
  return { envelope: exported.body, campaignId };
}

test("import fills all five connection roles from the current Tavola defaults", async (t) => {
  const host = await createHost(t, {
    "conn-1": {},
    "conn-narrator": {},
    "conn-plan": {},
    "conn-records": {},
    "conn-speaker": {},
    "conn-image": {},
  });
  await putSettings(host);
  const { envelope } = await exportEnvelope(host, { narratorConnectionId: "conn-1" });
  // Backups carry no connection ids.
  assert.equal(envelope.campaign.narratorConnectionId, null);
  assert.equal(envelope.campaign.recordsConnectionId, null);
  assert.equal(envelope.campaign.planConnectionId, null);
  assert.equal(envelope.campaign.speakerConnectionId, null);
  assert.equal(envelope.campaign.imageConnectionId, null);

  const imported = await host.invoke("POST", "/campaigns/import", structuredClone(envelope));
  assert.equal(imported.status, 201, JSON.stringify(imported.body));
  assert.equal(imported.body.campaign.narratorConnectionId, "conn-narrator");
  assert.equal(imported.body.campaign.planConnectionId, "conn-plan");
  assert.equal(imported.body.campaign.recordsConnectionId, "conn-records");
  assert.equal(imported.body.campaign.speakerConnectionId, "conn-speaker");
  assert.equal(imported.body.campaign.imageConnectionId, "conn-image");
});

test("null defaults keep Same as Narrator and Speaker Off semantics on import", async (t) => {
  const host = await createHost(t, { "conn-1": {} });
  await putSettings(host, {
    narratorConnectionId: "conn-1",
    planConnectionId: null,
    recordsConnectionId: null,
    speakerConnectionId: null,
    imageConnectionId: null,
  });
  const { envelope } = await exportEnvelope(host);
  const imported = await host.invoke("POST", "/campaigns/import", structuredClone(envelope));
  assert.equal(imported.status, 201, JSON.stringify(imported.body));
  assert.equal(imported.body.campaign.narratorConnectionId, "conn-1");
  assert.equal(imported.body.campaign.planConnectionId, null);
  assert.equal(imported.body.campaign.recordsConnectionId, null);
  assert.equal(imported.body.campaign.speakerConnectionId, null);
  assert.equal(imported.body.campaign.imageConnectionId, null);
});

test("import with no settings document fills nothing and writes no settings document", async (t) => {
  const host = await createHost(t, { "conn-1": {} });
  const { envelope } = await exportEnvelope(host);
  const writesBefore = writeCounts(host.documents);
  const imported = await host.invoke("POST", "/campaigns/import", structuredClone(envelope));
  assert.equal(imported.status, 201, JSON.stringify(imported.body));
  assert.equal(imported.body.campaign.narratorConnectionId, null);
  assert.equal(imported.body.campaign.speakerConnectionId, null);
  assert.equal(host.documents.peek(SETTINGS_ID), null);
  const writesAfter = writeCounts(host.documents);
  // Only the imported campaign, progress, and turn documents were created.
  assert.equal(writesAfter.create - writesBefore.create >= 2, true);
  assert.equal(writesAfter.update - writesBefore.update >= 1, true);
  assert.equal(host.documents.peek(SETTINGS_ID), null);
});

test("import preserves the campaign's own Debug value against the defaults", async (t) => {
  const host = await createHost(t, { "conn-1": {} });
  await putSettings(host, { storeRawModelOutput: true });
  const created = await createCampaign(host, { storeRawModelOutput: false });
  const campaignId = created.campaign.id;
  await openCampaign(host, campaignId);
  const exported = await host.invoke("GET", `/campaigns/${campaignId}/backup`);
  assert.equal(exported.status, 200);
  assert.equal(exported.body.campaign.storeRawModelOutput, false);
  const imported = await host.invoke("POST", "/campaigns/import", structuredClone(exported.body));
  assert.equal(imported.status, 201, JSON.stringify(imported.body));
  assert.equal(imported.body.campaign.storeRawModelOutput, false);
});

test("an unreadable settings document leaves import fields empty instead of guessing", async (t) => {
  const host = await createHost(t, { "conn-1": {} });
  await putSettings(host, { narratorConnectionId: "conn-1" });
  // Corrupt the stored settings document so validation fails on read.
  const record = [...host.documents.records.values()].find((entry) => entry.id === SETTINGS_ID);
  assert.ok(record);
  record.data = { ...record.data, portraits: "three" };
  const read = await host.invoke("GET", "/settings");
  assert.equal(read.status, 500);
  const { envelope } = await exportEnvelope(host);
  const imported = await host.invoke("POST", "/campaigns/import", structuredClone(envelope));
  assert.equal(imported.status, 201, JSON.stringify(imported.body));
  assert.equal(imported.body.campaign.narratorConnectionId, null);
  assert.equal(imported.body.campaign.planConnectionId, null);
  assert.equal(imported.body.campaign.recordsConnectionId, null);
  assert.equal(imported.body.campaign.speakerConnectionId, null);
  assert.equal(imported.body.campaign.imageConnectionId, null);
});

test("changing defaults never alters an existing campaign", async (t) => {
  const host = await createHost(t, { "conn-1": {}, "conn-2": {} });
  const created = await createCampaign(host, { narratorConnectionId: "conn-1" });
  const campaignId = created.campaign.id;
  await openCampaign(host, campaignId);
  const before = await host.invoke("GET", `/campaigns/${campaignId}`);
  assert.equal(before.status, 200);
  const revisionBefore = before.body.revision;

  await putSettings(host, {
    narratorConnectionId: "conn-2",
    planConnectionId: "conn-2",
    recordsConnectionId: "conn-2",
    speakerConnectionId: "conn-2",
    imageConnectionId: "conn-2",
    storeRawModelOutput: false,
  });

  const after = await host.invoke("GET", `/campaigns/${campaignId}`);
  assert.equal(after.status, 200);
  assert.equal(after.body.revision, revisionBefore);
  assert.equal(after.body.campaign.narratorConnectionId, "conn-1");
  assert.equal(after.body.campaign.planConnectionId, null);
  assert.equal(after.body.campaign.recordsConnectionId, null);
  assert.equal(after.body.campaign.speakerConnectionId, null);
  assert.equal(after.body.campaign.storeRawModelOutput, true);
});

test("backups carry no defaults document and import writes none", async (t) => {
  const host = await createHost(t, { "conn-1": {} });
  await putSettings(host, { narratorConnectionId: "conn-1" });
  const { envelope } = await exportEnvelope(host);
  const serialized = JSON.stringify(envelope);
  assert.equal(serialized.includes("tavola-settings"), false);
  assert.equal(serialized.includes(SETTINGS_ID), false);
  assert.equal(serialized.includes("paintAutomatically"), false);
  assert.equal(serialized.includes("portraits"), false);
  const settingsBefore = host.documents.peek(SETTINGS_ID);
  const imported = await host.invoke("POST", "/campaigns/import", structuredClone(envelope));
  assert.equal(imported.status, 201, JSON.stringify(imported.body));
  const settingsAfter = host.documents.peek(SETTINGS_ID);
  assert.deepEqual(settingsAfter, settingsBefore);
  assert.equal(settingsAfter.revision, settingsBefore.revision);
});

test("connection-refusal validation still refuses backups that carry connection ids", async (t) => {
  const host = await createHost(t, { "conn-1": {} });
  await putSettings(host, { narratorConnectionId: "conn-1" });
  const { envelope } = await exportEnvelope(host);
  const carrying = structuredClone(envelope);
  carrying.campaign.narratorConnectionId = "conn-1";
  const refused = await host.invoke("POST", "/campaigns/import", carrying);
  assert.equal(refused.status, 400);
  assert.equal(refused.body.error, "invalid_backup");
  const carryingSpeaker = structuredClone(envelope);
  carryingSpeaker.campaign.speakerConnectionId = "conn-1";
  const refusedSpeaker = await host.invoke("POST", "/campaigns/import", carryingSpeaker);
  assert.equal(refusedSpeaker.status, 400);
});

test("POST /campaigns accepts a speaker connection id", async (t) => {
  const host = await createHost(t, { "conn-1": {}, "conn-speaker": {} });
  const created = await createCampaign(host, {
    narratorConnectionId: "conn-1",
    speakerConnectionId: "conn-speaker",
  });
  assert.equal(created.campaign.speakerConnectionId, "conn-speaker");
  const detail = await host.invoke("GET", `/campaigns/${created.campaign.id}`);
  assert.equal(detail.status, 200);
  assert.equal(detail.body.campaign.speakerConnectionId, "conn-speaker");
});

test("GET /settings still returns built-in defaults without writing", async (t) => {
  const host = await createHost(t);
  const response = await host.invoke("GET", "/settings");
  assert.equal(response.status, 200);
  assert.deepEqual(response.body.settings, DEFAULT_TAVOLA_SETTINGS);
  assert.equal(response.body.revision, null);
  assert.deepEqual(writeCounts(host.documents), { create: 0, update: 0, remove: 0 });
});
