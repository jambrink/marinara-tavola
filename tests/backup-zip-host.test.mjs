import test from "node:test";
import assert from "node:assert/strict";
import { BACKUP_FORMAT } from "../src/core/backup.ts";
import { campaignArtFilePath } from "../src/core/art.ts";
import { validateCampaignDocument } from "../src/core/campaign.ts";
import { buildBackupZip, readBackupZip } from "../src/server/backup-zip.ts";
import { makeTestPng } from "../scripts/lib/png-fixture.mjs";
import {
  commitAct,
  createCampaign,
  createHost,
  decisionReply,
  fixedUuidSequence,
  openCampaign,
  openingRecordsReply,
  proseReply,
  recordsReply,
  scriptedChat,
} from "./host-kit.mjs";

const ASSET_ID = "123e4567-e89b-42d3-a456-426614174000";
const FIXED_NOW = "2026-01-02T03:04:05.000Z";

function queueChat() {
  const counters = { decision: 0, narrator: 0, records: 0 };
  return scriptedChat({
    decision: () => {
      counters.decision += 1;
      return decisionReply(null);
    },
    narrator: () => {
      counters.narrator += 1;
      return proseReply(counters.narrator === 1 ? "Rain falls on the river city." : "The ferryman waits.");
    },
    records: () => {
      counters.records += 1;
      return counters.records === 1 ? openingRecordsReply() : recordsReply();
    },
  });
}

async function updateStoredCampaign(host, campaignId, mutate) {
  const record = host.documents.peek(campaignId);
  assert.ok(record, "campaign record exists");
  const draft = structuredClone(record.data);
  const result = mutate(draft) ?? draft;
  const validated = validateCampaignDocument(result);
  assert.equal(validated.ok, true, JSON.stringify(validated.errors));
  const updated = await host.documents.store.update({
    id: record.id,
    packageId: "tavola",
    expectedRevision: record.revision,
    name: record.name,
    description: record.description,
    data: validated.value,
    updatedAt: new Date().toISOString(),
  });
  assert.ok(updated, "campaign CAS update succeeded");
  return updated;
}

// Creates a source host with one campaign: opening plus one act, a linked
// owner for the known NPC, a portrait asset with its assignment and file, a
// player owner, and a bookmark on the opening Turn.
async function seedArtCampaign(t) {
  const host = await createHost(
    t,
    { "conn-1": { chat: queueChat() } },
    { now: () => FIXED_NOW, randomUUID: fixedUuidSequence("aaaaaaaa-aaaa-4aaa-8aaa-") },
  );
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opened = await openCampaign(host, campaignId);
  const head = await commitAct(host, campaignId, "req-act-1", opened.requestId, {
    kind: "say",
    text: "Step one.",
  });
  const detail = await host.invoke("GET", `/campaigns/${campaignId}`);
  const knownNpc = detail.body.headTurn.stateAfter.npcs.find((npc) => npc.knownToPlayer === true);
  assert.ok(knownNpc, "opening introduces a known NPC");
  const png = makeTestPng(12, 10, [40, 90, 160]);
  await updateStoredCampaign(host, campaignId, (draft) => {
    draft.playerOwner = { kind: "character", id: "char-player" };
    draft.npcLinks = { [knownNpc.id]: { kind: "character", id: "char-ferryman" } };
    draft.art = {
      assets: [
        {
          id: ASSET_ID,
          kind: "portrait",
          path: campaignArtFilePath(campaignId, ASSET_ID, "image/png"),
          mime: "image/png",
          width: 12,
          height: 10,
          sourceTurnId: opened.turnId,
        },
      ],
      assignments: [
        {
          assetId: ASSET_ID,
          target: { kind: "person", id: knownNpc.id },
          atTurnId: opened.turnId,
        },
      ],
    };
  });
  await host.files.write(campaignArtFilePath(campaignId, ASSET_ID, "image/png"), png);
  const bookmark = await host.invoke("PATCH", `/campaigns/${campaignId}/turns/${opened.turnId}/bookmark`, {
    marked: true,
    expectedBookmarkRevision: null,
  });
  assert.equal(bookmark.status, 200, JSON.stringify(bookmark.body));
  return { host, campaignId, opened, head, knownNpcId: knownNpc.id, png };
}

async function exportZip(host, campaignId) {
  const response = await host.invoke("GET", `/campaigns/${campaignId}/backup?format=zip`, undefined, {
    rawResponse: true,
  });
  assert.equal(response.status, 200, "zip export status");
  assert.equal(response.headers.get("content-type"), "application/zip");
  return new Uint8Array(await response.response.arrayBuffer());
}

function assertNoImportWrites(host, label) {
  assert.equal(host.documents.records.size, 0, `${label}: no documents written`);
  assert.equal(host.files.store.size, 0, `${label}: no files written`);
}

test("ZIP export delivers real ZIP bytes with the art manifest; JSON export still strips art", async (t) => {
  const { host, campaignId, png, knownNpcId } = await seedArtCampaign(t);

  const zipBytes = await exportZip(host, campaignId);
  const read = await readBackupZip(zipBytes);
  assert.equal(read.ok, true, JSON.stringify(read));
  const envelope = JSON.parse(new TextDecoder().decode(read.value.campaignJson));
  assert.equal(envelope.format, BACKUP_FORMAT);
  assert.equal(envelope.formatVersion, 16);
  assert.equal(envelope.campaign.art.assets.length, 1, "ZIP campaign.json declares the art manifest");
  assert.equal(envelope.campaign.art.assets[0].id, ASSET_ID);
  assert.equal(envelope.campaign.art.assignments.length, 1);
  assert.equal(envelope.campaign.imageConnectionId, null);
  assert.deepEqual(read.value.artEntries.get(`art/${ASSET_ID}.png`), png);

  // Deterministic: a fixed clock and id sequence export byte-identical ZIPs.
  const again = await exportZip(host, campaignId);
  assert.deepEqual(again, zipBytes, "same state exports byte-identical ZIP bytes");

  // The story-only JSON export keeps owner links but strips generated art.
  const json = await host.invoke("GET", `/campaigns/${campaignId}/backup`);
  assert.equal(json.status, 200);
  assert.deepEqual(json.body.campaign.art, { assets: [], assignments: [] });
  assert.deepEqual(json.body.campaign.npcLinks, {
    [knownNpcId]: { kind: "character", id: "char-ferryman" },
  });
  assert.deepEqual(json.body.campaign.playerOwner, { kind: "character", id: "char-player" });
});

test("ZIP export fails clearly when a declared art file is missing on disk", async (t) => {
  const { host, campaignId } = await seedArtCampaign(t);
  await host.files.remove(campaignArtFilePath(campaignId, ASSET_ID, "image/png"));
  const response = await host.invoke("GET", `/campaigns/${campaignId}/backup?format=zip`, undefined, {
    rawResponse: true,
  });
  assert.equal(response.status, 409);
  const body = JSON.parse(await response.response.text());
  assert.equal(body.error, "backup_incomplete");
});

test("ZIP import round-trip restores displayed art, links, lines, and bookmarks with remapped ids", async (t) => {
  const source = await seedArtCampaign(t);
  const zipBytes = await exportZip(source.host, source.campaignId);

  const target = await createHost(t, { "conn-1": {} });
  const callsBefore = target.models.calls.chatComplete;
  const imported = await target.invoke("POST", "/campaigns/import?format=zip", undefined, {
    rawBody: zipBytes,
  });
  assert.equal(imported.status, 201, JSON.stringify(imported.body));
  assert.equal(target.models.calls.chatComplete, callsBefore, "import makes no model calls");
  const newId = imported.body.campaign.id;
  assert.notEqual(newId, source.campaignId);

  // Art files land under the new campaign directory with identical bytes.
  const newPath = campaignArtFilePath(newId, ASSET_ID, "image/png");
  const stored = await target.files.read(newPath);
  assert.deepEqual(stored, source.png, "art file bytes survive the round trip");

  // The stored campaign keeps the asset id, rebuilds the path, and remaps turns.
  const storedCampaign = target.documents.peek(newId).data;
  assert.equal(storedCampaign.art.assets.length, 1);
  assert.equal(storedCampaign.art.assets[0].id, ASSET_ID, "asset id stays stable");
  assert.equal(storedCampaign.art.assets[0].path, newPath);
  assert.deepEqual(storedCampaign.playerOwner, { kind: "character", id: "char-player" });
  assert.deepEqual(storedCampaign.npcLinks, {
    [source.knownNpcId]: { kind: "character", id: "char-ferryman" },
  });
  assert.notEqual(storedCampaign.art.assets[0].sourceTurnId, source.opened.turnId);
  assert.notEqual(storedCampaign.art.assignments[0].atTurnId, source.opened.turnId);

  // Turn references remap consistently: asset source and assignment turn point
  // at the imported copy of the source opening Turn.
  const importedTurns = [...target.documents.records.values()]
    .filter((record) => record.kind === "turn")
    .map((record) => record.data);
  const importedOpening = importedTurns.find((turn) => turn.requestId === source.opened.requestId);
  assert.ok(importedOpening, "opening turn imported");
  assert.equal(storedCampaign.art.assets[0].sourceTurnId, importedOpening.id);
  assert.equal(storedCampaign.art.assignments[0].atTurnId, importedOpening.id);

  // Bookmark annotation remaps to the imported opening Turn id.
  const progress = [...target.documents.records.values()].find((record) => record.kind === "progress").data;
  const bookmarked = progress.turnAnnotations.find((entry) => entry.bookmark !== undefined);
  assert.ok(bookmarked, "bookmark annotation imported");
  assert.equal(bookmarked.turnId, importedOpening.id);

  // Named lines remap fork/tip ids and keep the active line.
  assert.equal(progress.lines.length, 1);
  assert.equal(progress.lines[0].forkTurnId, importedOpening.id);
  assert.equal(progress.activeLineId, progress.lines[0].id);

  // The restored art displays through the art route on the imported head.
  const detail = await target.invoke("GET", `/campaigns/${newId}`);
  const headTurnId = detail.body.progress.headTurnId;
  const art = await target.invoke("GET", `/campaigns/${newId}/art?turnId=${encodeURIComponent(headTurnId)}`);
  assert.equal(art.status, 200, JSON.stringify(art.body));
  const portrait = art.body.portraits[source.knownNpcId];
  assert.ok(portrait, "portrait resolves for the known NPC");
  assert.equal(portrait.source, "assignment");
  assert.ok(portrait.urls[0].endsWith(`/art/${ASSET_ID}`), JSON.stringify(portrait.urls));
});

test("story-only JSON import refuses art-declaring envelopes and imports stripped ones", async (t) => {
  const source = await seedArtCampaign(t);
  const zipBytes = await exportZip(source.host, source.campaignId);
  const read = await readBackupZip(zipBytes);
  assert.equal(read.ok, true);
  const artEnvelope = JSON.parse(new TextDecoder().decode(read.value.campaignJson));

  const target = await createHost(t, { "conn-1": {} });
  const refused = await target.invoke("POST", "/campaigns/import", artEnvelope);
  assert.equal(refused.status, 400);
  assert.equal(refused.body.error, "invalid_backup");
  assert.equal(refused.body.issues[0].code, "backup.art_requires_zip");
  assert.match(refused.body.message, /ZIP/u);
  assertNoImportWrites(target, "art-declaring JSON import");

  // The story-only JSON export (art stripped) imports cleanly with links kept.
  const json = await source.host.invoke("GET", `/campaigns/${source.campaignId}/backup`);
  const imported = await target.invoke("POST", "/campaigns/import", structuredClone(json.body));
  assert.equal(imported.status, 201, JSON.stringify(imported.body));
  const stored = target.documents.peek(imported.body.campaign.id).data;
  assert.deepEqual(stored.art, { assets: [], assignments: [] }, "no dangling generated-art references");
  assert.deepEqual(stored.npcLinks, {
    [source.knownNpcId]: { kind: "character", id: "char-ferryman" },
  });
});

test("ZIP import refuses older and newer format versions with zero writes", async (t) => {
  const source = await seedArtCampaign(t);
  const zipBytes = await exportZip(source.host, source.campaignId);
  const read = await readBackupZip(zipBytes);
  const envelope = JSON.parse(new TextDecoder().decode(read.value.campaignJson));

  for (const [version, expected] of [
    [15, "older"],
    [17, "newer"],
  ]) {
    const target = await createHost(t, { "conn-1": {} });
    const mutated = { ...envelope, formatVersion: version };
    const zip = buildBackupZip([
      { name: "campaign.json", data: new TextEncoder().encode(JSON.stringify(mutated)), level: 6 },
      ...[...read.value.artEntries.entries()].map(([name, data]) => ({ name, data, level: 0 })),
    ]);
    const response = await target.invoke("POST", "/campaigns/import?format=zip", undefined, {
      rawBody: zip,
    });
    assert.equal(response.status, 400, `format ${version}`);
    assert.equal(response.body.error, "backup_unsupported");
    assert.match(response.body.message, new RegExp(expected, "u"));
    assertNoImportWrites(target, `format ${version} import`);
  }
});

test("ZIP import failures write nothing: corrupt, missing art, collisions, path tricks, bad JSON", async (t) => {
  const source = await seedArtCampaign(t);
  const zipBytes = await exportZip(source.host, source.campaignId);
  const read = await readBackupZip(zipBytes);
  assert.equal(read.ok, true);
  const jsonBytes = read.value.campaignJson;
  const artEntries = [...read.value.artEntries.entries()].map(([name, data]) => ({ name, data, level: 0 }));

  const cases = [
    {
      label: "corrupt bytes",
      zip: new TextEncoder().encode("definitely not a zip archive"),
      code: "backup.zip_corrupt",
    },
    {
      label: "missing declared art",
      zip: buildBackupZip([{ name: "campaign.json", data: jsonBytes, level: 6 }]),
      code: "backup.zip_missing_art",
    },
    {
      label: "case collision",
      zip: buildBackupZip([
        { name: "campaign.json", data: jsonBytes, level: 6 },
        { name: "Campaign.JSON", data: jsonBytes, level: 6 },
        ...artEntries,
      ]),
      code: "backup.zip_entry_collision",
    },
    {
      label: "path trick",
      zip: buildBackupZip([
        { name: "campaign.json", data: jsonBytes, level: 6 },
        { name: "../evil.png", data: new Uint8Array([1]), level: 0 },
        ...artEntries,
      ]),
      code: "backup.zip_entry_path",
    },
    {
      label: "invalid campaign.json",
      zip: buildBackupZip([
        { name: "campaign.json", data: new TextEncoder().encode("not json"), level: 6 },
        ...artEntries,
      ]),
      code: "backup.zip_corrupt",
    },
    {
      label: "wrong art bytes",
      zip: buildBackupZip([
        { name: "campaign.json", data: jsonBytes, level: 6 },
        { name: `art/${ASSET_ID}.png`, data: new TextEncoder().encode("not a png"), level: 0 },
      ]),
      code: "backup.zip_art_mismatch",
    },
  ];

  for (const entry of cases) {
    const target = await createHost(t, { "conn-1": {} });
    const response = await target.invoke("POST", "/campaigns/import?format=zip", undefined, {
      rawBody: entry.zip,
    });
    assert.equal(response.status, 400, entry.label);
    assert.equal(response.body.error, "invalid_backup", entry.label);
    assert.equal(response.body.issues[0].code, entry.code, entry.label);
    assert.ok(response.body.message.length > 0, `${entry.label}: clear message`);
    assertNoImportWrites(target, entry.label);
  }
});
