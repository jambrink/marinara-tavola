import test from "node:test";
import assert from "node:assert/strict";
import { SAVE_VERSION } from "../src/core/save-version.ts";
import { createCampaign, createHost, openCampaign } from "./host-kit.mjs";

const TURN_ID = "tavola:turn:00000000-0000-4000-8000-000000000002";
const SETTINGS_ID = "tavola:settings";
const NO_MODEL_CALLS = { resolve: 0, resolveForRequest: 0, chatComplete: 0, fitContext: 0 };

function artAutoIdFor(campaignId) {
  return campaignId.replace("tavola:campaign:", "tavola:art-auto:");
}

function expectEmptyDoc(host, campaignId, paintAutomatically) {
  const data = host.documents.peek(artAutoIdFor(campaignId)).data;
  assert.deepEqual(data, { paintAutomatically, claims: [], stopped: null });
}

function countCreates(host, id) {
  const log = host.documents.calls.callLog;
  return log.filter((entry) => entry.op === "create" && entry.id === id).length;
}

function faultSettingsRead(host) {
  host.documents.faults.add({ op: "getById", when: (i) => i.id === SETTINGS_ID, mode: "error", times: 99 });
}

function modelCallCounts(host) {
  const calls = host.models.calls;
  return {
    resolve: calls.resolve,
    resolveForRequest: calls.resolveForRequest,
    chatComplete: calls.chatComplete,
    fitContext: calls.fitContext,
  };
}

async function putSettings(host, overrides = {}) {
  const read = await host.invoke("GET", "/settings");
  assert.equal(read.status, 200, JSON.stringify(read.body));
  const response = await host.invoke("PUT", "/settings", {
    expectedRevision: read.body.revision,
    narratorConnectionId: null,
    planConnectionId: null,
    recordsConnectionId: null,
    speakerConnectionId: null,
    imageConnectionId: null,
    storeRawModelOutput: true,
    paintAutomatically: true,
    portraits: "one",
    ...overrides,
  });
  assert.equal(response.status, 200, JSON.stringify(response.body));
}

async function seedRawDoc(host, id, kind, data) {
  const now = new Date().toISOString();
  await host.documents.store.create({
    id,
    packageId: "tavola",
    kind,
    name: kind,
    description: "",
    data,
    createdAt: now,
    updatedAt: now,
  });
}

// Removes the per-campaign document directly to simulate a current-save
// campaign that predates it.
async function stripArtAuto(host, campaignId) {
  const record = host.documents.peek(artAutoIdFor(campaignId));
  assert.ok(record, "art-auto document exists");
  assert.equal(await host.documents.store.remove("tavola", record.id, record.revision), true);
}

// Seeds document state directly, bypassing the routes, the way the server
// reserve path will write claims and stopped records.
async function seedArtAuto(host, campaignId, mutate) {
  const id = artAutoIdFor(campaignId);
  const record = host.documents.peek(id);
  assert.ok(record, "art-auto document exists");
  const updated = await host.documents.store.update({
    id,
    packageId: "tavola",
    expectedRevision: record.revision,
    name: record.name,
    description: record.description,
    data: mutate(structuredClone(record.data)),
    updatedAt: new Date().toISOString(),
  });
  assert.ok(updated, "seed update succeeded");
  return updated;
}

// Rewrites a freshly created campaign record as an older-save campaign.
async function makeOlderCampaign(host) {
  const created = await createCampaign(host);
  const record = host.documents.peek(created.campaign.id);
  await host.documents.store.remove("tavola", record.id, record.revision);
  await seedRawDoc(host, record.id, "campaign", { ...record.data, schemaVersion: SAVE_VERSION - 1 });
  return created.campaign.id;
}

async function exportDraft(host, campaignId, zip = false) {
  const response = await host.invoke(
    "GET",
    `/campaigns/${campaignId}/backup${zip ? "?format=zip" : ""}`,
    undefined,
    zip ? { rawResponse: true } : {},
  );
  assert.equal(response.status, 200, "export status");
  return zip ? new Uint8Array(await response.response.arrayBuffer()) : response.body;
}

test("campaign creation copies the current Tavola default once, and later changes never mutate it", async (t) => {
  const withDefaults = await createHost(t, { "conn-1": {} });
  const created = await createCampaign(withDefaults);
  const doc = withDefaults.documents.peek(artAutoIdFor(created.campaign.id));
  assert.equal(doc.kind, "tavola-art-auto");
  assert.deepEqual(doc.data, { paintAutomatically: true, claims: [], stopped: null });

  const withSettings = await createHost(t, { "conn-1": {} });
  await putSettings(withSettings, { paintAutomatically: false });
  const created2 = await createCampaign(withSettings);
  const campaignId = created2.campaign.id;
  expectEmptyDoc(withSettings, campaignId, false);
  // A later default change never mutates the existing campaign's document.
  await putSettings(withSettings, { paintAutomatically: true });
  const read = await withSettings.invoke("GET", `/campaigns/${campaignId}/art-auto`);
  assert.equal(read.status, 200, JSON.stringify(read.body));
  assert.equal(read.body.artAuto.paintAutomatically, false);
  assert.equal(read.body.revision, 1);
  assert.equal(withSettings.documents.peek(artAutoIdFor(campaignId)).revision, 1);
  assert.deepEqual(modelCallCounts(withSettings), NO_MODEL_CALLS);
});

test("detail load initializes a predating campaign once; concurrent loads converge", async (t) => {
  const host = await createHost(t, { "conn-1": {} });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  // Absent settings: the built-in default (On) is copied, and concurrent
  // loads converge on one create.
  await stripArtAuto(host, campaignId);
  host.documents.resetCalls();
  const [a, b] = await Promise.all([
    host.invoke("GET", `/campaigns/${campaignId}`),
    host.invoke("GET", `/campaigns/${campaignId}`),
  ]);
  assert.equal(a.status, 200, JSON.stringify(a.body));
  assert.equal(b.status, 200, JSON.stringify(b.body));
  assert.equal(countCreates(host, artAutoIdFor(campaignId)), 1, "concurrent loads converge on one create");
  expectEmptyDoc(host, campaignId, true);
  // A readable default is copied exactly once; later loads write nothing.
  await stripArtAuto(host, campaignId);
  await putSettings(host, { paintAutomatically: false });
  host.documents.resetCalls();
  const first = await host.invoke("GET", `/campaigns/${campaignId}`);
  assert.equal(first.status, 200, JSON.stringify(first.body));
  expectEmptyDoc(host, campaignId, false);
  assert.equal(countCreates(host, artAutoIdFor(campaignId)), 1, "exactly one initialization create");
  host.documents.resetCalls();
  assert.equal((await host.invoke("GET", `/campaigns/${campaignId}`)).status, 200);
  assert.equal(host.documents.calls.create, 0, "the second load writes nothing");
});

test("unreadable Tavola settings skip initialization; a later detail retries exactly once", async (t) => {
  const breaks = [
    ["malformed record", (host) => seedRawDoc(host, SETTINGS_ID, "tavola-settings", { bogus: true })],
    ["thrown read", (host) => faultSettingsRead(host)],
  ];
  const putBody = { expectedRevision: 1, paintAutomatically: true, stopped: null };
  // Unavailable phase, then recovery, against one campaign.
  const exercise = async (host, campaignId, label) => {
    const detail = () => host.invoke("GET", `/campaigns/${campaignId}`);
    const route = `/campaigns/${campaignId}/art-auto`;
    host.documents.resetCalls();
    assert.equal((await detail()).status, 200, `${label} detail`);
    assert.equal(host.documents.peek(artAutoIdFor(campaignId)), null, `${label} no write`);
    assert.equal(countCreates(host, artAutoIdFor(campaignId)), 0, `${label} no create`);
    for (const method of ["GET", "PUT"]) {
      const res = await host.invoke(method, route, method === "PUT" ? putBody : undefined);
      assert.equal(res.status, 500, `${label} ${method}`);
      assert.equal(res.body.error, "stored_invalid");
    }
    // Recovery: readable settings with default Off; a later detail copies it once.
    host.documents.faults.clear();
    const bad = host.documents.peek(SETTINGS_ID);
    if (bad) await host.documents.store.remove("tavola", bad.id, bad.revision);
    await putSettings(host, { paintAutomatically: false });
    host.documents.resetCalls();
    assert.equal((await detail()).status, 200, `${label} recovered`);
    expectEmptyDoc(host, campaignId, false);
    assert.equal(countCreates(host, artAutoIdFor(campaignId)), 1, `${label} one create`);
    host.documents.resetCalls();
    await detail();
    assert.equal(host.documents.calls.create, 0, `${label} stable`);
  };
  for (const [label, breakSettings] of breaks) {
    // New campaign: creation itself skips initialization while settings are unreadable.
    const fresh = await createHost(t, { "conn-1": {} });
    await breakSettings(fresh);
    const created = await createCampaign(fresh);
    const freshId = created.campaign.id;
    assert.equal(fresh.documents.peek(artAutoIdFor(freshId)), null, `${label} creation`);
    await exercise(fresh, freshId, `${label} new`);
    // Pre-existing campaign: the detail load skips and retries.
    const old = await createHost(t, { "conn-1": {} });
    const createdOld = await createCampaign(old);
    await stripArtAuto(old, createdOld.campaign.id);
    await breakSettings(old);
    await exercise(old, createdOld.campaign.id, `${label} existing`);
  }
});

test("an existing malformed document never blocks the story detail and is never overwritten", async (t) => {
  const host = await createHost(t, { "conn-1": {} });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const { turnId } = await openCampaign(host, campaignId);
  await stripArtAuto(host, campaignId);
  await seedRawDoc(host, artAutoIdFor(campaignId), "tavola-art-auto", { bogus: true });
  // The story detail opens normally with its head Turn readable.
  const detail = await host.invoke("GET", `/campaigns/${campaignId}`);
  assert.equal(detail.status, 200, JSON.stringify(detail.body));
  assert.equal(detail.body.campaign.id, campaignId);
  assert.equal(detail.body.progress.headTurnId, turnId);
  assert.ok(detail.body.headTurn, "the head Turn stays readable");
  // The art-auto routes keep failing closed with the honest error.
  const route = `/campaigns/${campaignId}/art-auto`;
  const attempts = [
    ["GET", undefined],
    ["PUT", { expectedRevision: 1, paintAutomatically: false, stopped: null }],
  ];
  for (const [method, body] of attempts) {
    const response = await host.invoke(method, route, body);
    assert.equal(response.status, 500, method);
    assert.equal(response.body.error, "stored_invalid", method);
  }
  // The malformed document is never overwritten or reset.
  assert.deepEqual(host.documents.peek(artAutoIdFor(campaignId)).data, { bogus: true });
});

test("JSON and story+art ZIP imports create the document Off with no claims regardless of the default", async (t) => {
  const source = await createHost(t, { "conn-1": {} });
  const created = await createCampaign(source);
  // A claimed, stopped source document must not travel into the backup.
  await seedArtAuto(source, created.campaign.id, (data) => ({
    ...data,
    claims: [{ target: { kind: "place", placeKey: "zzqclaimmarker" }, atTurnId: TURN_ID }],
    stopped: { reason: "generation_failed", at: "2026-12-31T00:00:00.000Z" },
  }));
  const envelope = await exportDraft(source, created.campaign.id);
  const zipBytes = await exportDraft(source, created.campaign.id, true);
  // Backups never carry the document, its claims, or its stopped state.
  const serialized = JSON.stringify(envelope);
  for (const marker of [
    "tavola-art-auto",
    "tavola:art-auto:",
    "paintAutomatically",
    "zzqclaimmarker",
    "generation_failed",
  ]) {
    assert.equal(serialized.includes(marker), false, marker);
  }

  const jsonTarget = await createHost(t, { "conn-1": {} });
  await putSettings(jsonTarget, { paintAutomatically: true });
  const imported = await jsonTarget.invoke("POST", "/campaigns/import", structuredClone(envelope));
  assert.equal(imported.status, 201, JSON.stringify(imported.body));
  expectEmptyDoc(jsonTarget, imported.body.campaign.id, false);
  assert.deepEqual(modelCallCounts(jsonTarget), NO_MODEL_CALLS);

  const zipTarget = await createHost(t, { "conn-1": {} });
  const zipImported = await zipTarget.invoke("POST", "/campaigns/import?format=zip", undefined, {
    rawBody: zipBytes,
  });
  assert.equal(zipImported.status, 201, JSON.stringify(zipImported.body));
  expectEmptyDoc(zipTarget, zipImported.body.campaign.id, false);

  // Import stays explicitly Off even while Tavola settings are unreadable.
  const brokenTarget = await createHost(t, { "conn-1": {} });
  await seedRawDoc(brokenTarget, SETTINGS_ID, "tavola-settings", { bogus: true });
  const brokenImport = await brokenTarget.invoke("POST", "/campaigns/import", structuredClone(envelope));
  assert.equal(brokenImport.status, 201, JSON.stringify(brokenImport.body));
  expectEmptyDoc(brokenTarget, brokenImport.body.campaign.id, false);
});

test("unsupported-campaign removal deletes the document, and refusal keeps it", async (t) => {
  const host = await createHost(t, { "conn-1": {} });
  // Creation wrote the document; the older-save rewrite keeps it in place.
  const olderId = await makeOlderCampaign(host);
  assert.ok(host.documents.peek(artAutoIdFor(olderId)), "the document exists");
  const removed = await host.invoke("POST", `/campaigns/${olderId}/remove`);
  assert.equal(removed.status, 200, JSON.stringify(removed.body));
  assert.equal(host.documents.peek(olderId), null);
  assert.equal(host.documents.peek(artAutoIdFor(olderId)), null, "the document is removed with the campaign");

  // An orphan document without a campaign record is removed too.
  const orphanId = "tavola:campaign:00000000-0000-4000-8000-000000000002";
  await seedRawDoc(host, artAutoIdFor(orphanId), "tavola-art-auto", {
    paintAutomatically: true,
    claims: [],
    stopped: null,
  });
  const orphanRemoved = await host.invoke("POST", `/campaigns/${orphanId}/remove`);
  assert.equal(orphanRemoved.status, 200, JSON.stringify(orphanRemoved.body));
  assert.equal(host.documents.peek(artAutoIdFor(orphanId)), null);

  // A supported current campaign refuses removal and keeps its document.
  const created = await createCampaign(host);
  const refused = await host.invoke("POST", `/campaigns/${created.campaign.id}/remove`);
  assert.equal(refused.status, 409);
  assert.equal(refused.body.error, "not_removable");
  assert.ok(host.documents.peek(artAutoIdFor(created.campaign.id)), "the document stays");
});

test("failed import cleanup leaves no orphan document", async (t) => {
  const source = await createHost(t, { "conn-1": {} });
  const created = await createCampaign(source);
  const envelope = await exportDraft(source, created.campaign.id);
  const target = await createHost(t, { "conn-1": {} });
  target.documents.faults.add({
    op: "create",
    when: (input) => input.kind === "tavola-art-auto",
    mode: "error",
  });
  const imported = await target.invoke("POST", "/campaigns/import", structuredClone(envelope));
  assert.equal(imported.status, 500);
  assert.equal(imported.body.error, "import_failed");
  assert.equal(target.documents.records.size, 0, "no orphan document survives the failed import");
});

test("GET and PUT art-auto routes read, CAS-update, and preserve claims", async (t) => {
  const host = await createHost(t, { "conn-1": {} });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const route = `/campaigns/${campaignId}/art-auto`;
  const put = (body) => host.invoke("PUT", route, body);
  const read = await host.invoke("GET", route);
  assert.equal(read.status, 200, JSON.stringify(read.body));
  assert.deepEqual(read.body, {
    artAuto: { paintAutomatically: true, claims: [], stopped: null },
    revision: 1,
  });

  const updated = await put({ expectedRevision: 1, paintAutomatically: false, stopped: null });
  assert.equal(updated.status, 200, JSON.stringify(updated.body));
  assert.equal(updated.body.revision, 2);
  expectEmptyDoc(host, campaignId, false);

  const stale = await put({ expectedRevision: 1, paintAutomatically: true, stopped: null });
  assert.equal(stale.status, 409);
  assert.deepEqual(stale.body, { error: "conflict", currentRevision: 2 });

  const at = "2026-12-31T00:00:00.000Z";
  const badBodies = [
    [{ expectedRevision: 2, paintAutomatically: false, stopped: null, claims: [] }, "unknown_key"],
    [{ expectedRevision: 0, paintAutomatically: false, stopped: null }, "expectedRevision.invalid"],
    [{ expectedRevision: 2, paintAutomatically: "no", stopped: null }, "paintAutomatically.invalid"],
    [
      { expectedRevision: 2, paintAutomatically: false, stopped: { reason: "unknown", at } },
      "stopped.reason.invalid",
    ],
    [
      { expectedRevision: 2, paintAutomatically: false, stopped: { reason: "generation_failed", at: "bad" } },
      "timestamp.invalid",
    ],
  ];
  for (const [body, code] of badBodies) {
    const response = await put(body);
    assert.equal(response.status, 400, JSON.stringify(body));
    assert.equal(response.body.error, "invalid_input");
    assert.ok(
      response.body.issues.some((entry) => entry.code === code),
      code,
    );
  }
  assert.equal(host.documents.peek(artAutoIdFor(campaignId)).revision, 2, "refused bodies write nothing");

  assert.equal((await host.invoke("GET", "/campaigns/not-an-id/art-auto")).status, 400);
  const missing = await host.invoke(
    "GET",
    "/campaigns/tavola:campaign:00000000-0000-4000-8000-000000000099/art-auto",
  );
  assert.equal(missing.status, 404);

  // The switch keeps stored claims; Resume clears a seeded stopped record.
  const claim = { target: { kind: "person", id: "npc:1" }, atTurnId: TURN_ID };
  const stopped = { reason: "connection_lost", at };
  const seeded = await seedArtAuto(host, campaignId, (data) => ({ ...data, claims: [claim], stopped }));
  const toggled = await put({ expectedRevision: seeded.revision, paintAutomatically: false, stopped });
  assert.equal(toggled.status, 200, JSON.stringify(toggled.body));
  assert.deepEqual(toggled.body.artAuto.claims, [claim], "the switch keeps stored claims");
  const resumed = await put({
    expectedRevision: toggled.body.revision,
    paintAutomatically: true,
    stopped: null,
  });
  assert.equal(resumed.status, 200, JSON.stringify(resumed.body));
  assert.deepEqual(resumed.body.artAuto, { paintAutomatically: true, claims: [claim], stopped: null });
  assert.deepEqual(modelCallCounts(host), NO_MODEL_CALLS);
});
