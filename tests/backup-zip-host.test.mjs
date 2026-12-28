import test from "node:test";
import assert from "node:assert/strict";
import { BACKUP_FORMAT } from "../src/core/backup.ts";
import { campaignArtFilePath } from "../src/core/art.ts";
import { validateCampaignDocument } from "../src/core/campaign.ts";
import { buildBackupZip, readBackupZip } from "../src/server/backup-zip.ts";
import { makeTestPng } from "../scripts/lib/png-fixture.mjs";
import { createFakeFiles } from "./fake-host.mjs";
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
async function seedArtCampaign(t, hostOptions = {}) {
  const host = await createHost(
    t,
    { "conn-1": { chat: queueChat() } },
    { now: () => FIXED_NOW, randomUUID: fixedUuidSequence("aaaaaaaa-aaaa-4aaa-8aaa-"), ...hostOptions },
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

function readU16(bytes, offset) {
  return bytes[offset] | (bytes[offset + 1] << 8);
}

function readU32(bytes, offset) {
  return (
    (bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24)) >>> 0
  );
}

function writeU16(bytes, offset, value) {
  bytes[offset] = value & 0xff;
  bytes[offset + 1] = (value >>> 8) & 0xff;
}

function writeU32(bytes, offset, value) {
  bytes[offset] = value & 0xff;
  bytes[offset + 1] = (value >>> 8) & 0xff;
  bytes[offset + 2] = (value >>> 16) & 0xff;
  bytes[offset + 3] = (value >>> 24) & 0xff;
}

function findEocd(bytes) {
  for (let pos = bytes.length - 22; pos >= Math.max(0, bytes.length - 22 - 65535); pos -= 1) {
    if (readU32(bytes, pos) === 0x06054b50 && pos + 22 + readU16(bytes, pos + 20) === bytes.length) {
      return pos;
    }
  }
  throw new Error("end record not found");
}

// Locates one central-directory record by its exact entry name bytes.
function findCentralRecord(bytes, nameBytes) {
  const eocd = findEocd(bytes);
  let pos = readU32(bytes, eocd + 16);
  while (pos < eocd) {
    const nameLength = readU16(bytes, pos + 28);
    const extraLength = readU16(bytes, pos + 30);
    const commentLength = readU16(bytes, pos + 32);
    const name = bytes.subarray(pos + 46, pos + 46 + nameLength);
    if (name.length === nameBytes.length && name.every((byte, index) => byte === nameBytes[index])) {
      return { recordPos: pos, localOffset: readU32(bytes, pos + 42) };
    }
    pos += 46 + nameLength + extraLength + commentLength;
  }
  throw new Error("central record not found");
}

test("ZIP import refuses central-directory and integrity failures with zero writes", async (t) => {
  const source = await seedArtCampaign(t);
  const zipBytes = await exportZip(source.host, source.campaignId);
  const artNameBytes = new TextEncoder().encode(`art/${ASSET_ID}.png`);

  const cases = [
    {
      label: "missing central directory",
      mutate: (bytes) => {
        const eocd = findEocd(bytes);
        writeU32(bytes, eocd + 12, 0);
        writeU32(bytes, eocd + 16, 0);
      },
      code: "backup.zip_corrupt",
    },
    {
      label: "inconsistent central directory",
      mutate: (bytes) => {
        const record = findCentralRecord(bytes, artNameBytes);
        writeU16(bytes, record.recordPos + 10, 99);
      },
      code: "backup.zip_corrupt",
    },
    {
      label: "CRC mismatch",
      mutate: (bytes) => {
        const record = findCentralRecord(bytes, artNameBytes);
        writeU32(bytes, record.recordPos + 16, readU32(bytes, record.recordPos + 16) ^ 0xffffffff);
      },
      code: "backup.zip_integrity",
    },
    {
      label: "stored art corruption",
      mutate: (bytes) => {
        const record = findCentralRecord(bytes, artNameBytes);
        const dataStart =
          record.localOffset +
          30 +
          readU16(bytes, record.localOffset + 26) +
          readU16(bytes, record.localOffset + 28);
        bytes[dataStart] = bytes[dataStart] ^ 0xff;
      },
      code: "backup.zip_integrity",
    },
  ];

  for (const entry of cases) {
    const mutated = zipBytes.slice();
    entry.mutate(mutated);
    const target = await createHost(t, { "conn-1": {} });
    const response = await target.invoke("POST", "/campaigns/import?format=zip", undefined, {
      rawBody: mutated,
    });
    assert.equal(response.status, 400, entry.label);
    assert.equal(response.body.error, "invalid_backup", entry.label);
    assert.equal(response.body.issues[0].code, entry.code, entry.label);
    assert.ok(response.body.message.length > 0, `${entry.label}: clear message`);
    assertNoImportWrites(target, entry.label);
  }
});

test("ZIP export and import honor the configured backup cap", async (t) => {
  // Over-cap host: the campaign envelope far exceeds the injected cap, so both
  // exports must refuse with that cap (export parity) and the ZIP import must
  // refuse the over-cap campaign.json with zero writes.
  const smallCap = 1024;
  const over = await seedArtCampaign(t, { backupMaxBytes: smallCap });
  const jsonExport = await over.host.invoke("GET", `/campaigns/${over.campaignId}/backup`);
  assert.equal(jsonExport.status, 413, "JSON export refuses over the configured cap");
  assert.equal(jsonExport.body.error, "backup_too_large");
  assert.equal(jsonExport.body.maxBytes, smallCap);
  const zipExport = await over.host.invoke(
    "GET",
    `/campaigns/${over.campaignId}/backup?format=zip`,
    undefined,
    {
      rawResponse: true,
    },
  );
  assert.equal(zipExport.status, 413, "ZIP export refuses over the configured cap too");
  const zipExportBody = JSON.parse(await zipExport.response.text());
  assert.equal(zipExportBody.error, "backup_too_large");
  assert.equal(zipExportBody.maxBytes, smallCap);

  // A valid archive exported under the default cap is refused on the over-cap
  // host at import, with zero writes, while the JSON import refuses as well.
  const defaultSource = await seedArtCampaign(t);
  const validZip = await exportZip(defaultSource.host, defaultSource.campaignId);
  const read = await readBackupZip(validZip);
  assert.equal(read.ok, true);
  const envelopeBytes = read.value.campaignJson.byteLength;
  assert.ok(envelopeBytes > smallCap, "envelope exceeds the small cap (non-vacuous)");
  const overTarget = await createHost(t, { "conn-1": {} }, { backupMaxBytes: smallCap });
  const zipImport = await overTarget.invoke("POST", "/campaigns/import?format=zip", undefined, {
    rawBody: validZip,
  });
  assert.equal(zipImport.status, 400);
  assert.equal(zipImport.body.error, "invalid_backup");
  assert.equal(zipImport.body.issues[0].code, "backup.zip_entry_too_large");
  assertNoImportWrites(overTarget, "over-cap ZIP import");
  const envelope = JSON.parse(new TextDecoder().decode(read.value.campaignJson));
  const jsonImport = await overTarget.invoke("POST", "/campaigns/import", envelope);
  assert.equal(jsonImport.status, 413, "JSON import refuses over the configured cap");
  assertNoImportWrites(overTarget, "over-cap JSON import");

  // Under-cap host: the same campaign exports and imports cleanly on both
  // formats when the configured cap covers the envelope.
  const bigCap = 4 * 1024 * 1024;
  assert.ok(envelopeBytes < bigCap, "envelope fits the big cap (non-vacuous)");
  const under = await seedArtCampaign(t, { backupMaxBytes: bigCap });
  const underJson = await under.host.invoke("GET", `/campaigns/${under.campaignId}/backup`);
  assert.equal(underJson.status, 200);
  const underZipBytes = await exportZip(under.host, under.campaignId);
  const underTarget = await createHost(t, { "conn-1": {} }, { backupMaxBytes: bigCap });
  const underImport = await underTarget.invoke("POST", "/campaigns/import?format=zip", undefined, {
    rawBody: underZipBytes,
  });
  assert.equal(underImport.status, 201, JSON.stringify(underImport.body));
});

test("ZIP import removes all new documents and art when a later art file write fails", async (t) => {
  // Source campaign with two art assets so the import writes more than one file.
  const source = await seedArtCampaign(t);
  const secondAssetId = "223e4567-e89b-42d3-a456-426614174000";
  const secondPng = makeTestPng(10, 8, [200, 120, 60]);
  await updateStoredCampaign(source.host, source.campaignId, (draft) => {
    draft.art.assets.push({
      id: secondAssetId,
      kind: "place",
      path: campaignArtFilePath(source.campaignId, secondAssetId, "image/png"),
      mime: "image/png",
      width: 10,
      height: 8,
      sourceTurnId: source.opened.turnId,
    });
    draft.art.assignments.push({
      assetId: secondAssetId,
      target: { kind: "place", placeKey: "harbor" },
      atTurnId: source.opened.turnId,
    });
  });
  await source.host.files.write(
    campaignArtFilePath(source.campaignId, secondAssetId, "image/png"),
    secondPng,
  );
  const zipBytes = await exportZip(source.host, source.campaignId);

  // Target host with a pre-existing campaign and a files facade whose second
  // write fails, injected during the later art file write.
  const baseFiles = createFakeFiles();
  let writes = 0;
  const failingFiles = {
    ...baseFiles,
    async write(path, data) {
      writes += 1;
      if (writes === 2) throw new Error("injected art write failure");
      return baseFiles.write(path, data);
    },
  };
  const target = await createHost(t, { "conn-1": {} }, { files: failingFiles });
  const other = await createCampaign(target);
  const otherBefore = await target.invoke("GET", `/campaigns/${other.campaign.id}`);
  assert.equal(otherBefore.status, 200);
  const documentsBefore = target.documents.records.size;
  const filesBefore = target.files.store.size;

  const response = await target.invoke("POST", "/campaigns/import?format=zip", undefined, {
    rawBody: zipBytes,
  });
  assert.equal(response.status, 500, JSON.stringify(response.body));
  assert.equal(response.body.error, "import_failed");
  assert.equal(writes, 2, "the later art write was attempted and failed");
  assert.equal(target.documents.records.size, documentsBefore, "no new documents remain after cleanup");
  assert.equal(target.files.store.size, filesBefore, "no new art files remain after cleanup");
  const otherAfter = await target.invoke("GET", `/campaigns/${other.campaign.id}`);
  assert.equal(otherAfter.status, 200, "the other campaign still reads");
  assert.equal(otherAfter.body.revision, otherBefore.body.revision, "the other campaign is untouched");
});

test("ZIP export of a campaign with no generated art produces a valid story-only archive", async (t) => {
  const host = await createHost(t, { "conn-1": {} });
  const { campaign } = await createCampaign(host);
  const campaignId = campaign.id;
  await openCampaign(host, campaignId);

  // The campaign has no generated art: art.assets and art.assignments are empty.
  const record = host.documents.peek(campaignId);
  assert.ok(record, "campaign record exists");
  assert.deepEqual(record.data.art, { assets: [], assignments: [] });

  const zipBytes = await exportZip(host, campaignId);
  const read = await readBackupZip(zipBytes);
  assert.equal(read.ok, true, JSON.stringify(read));

  // The archive carries only campaign.json with an empty art manifest.
  const envelope = JSON.parse(new TextDecoder().decode(read.value.campaignJson));
  assert.equal(envelope.format, BACKUP_FORMAT);
  assert.equal(envelope.formatVersion, 16);
  assert.deepEqual(envelope.campaign.art, { assets: [], assignments: [] });
  assert.equal(envelope.campaign.imageConnectionId, null);
  assert.equal(read.value.artEntries.size, 0, "no art entries in a no-art ZIP export");

  // The no-art ZIP round-trips through import on a fresh host.
  const target = await createHost(t, { "conn-1": {} });
  const importResponse = await target.invoke("POST", "/campaigns/import?format=zip", undefined, {
    rawBody: zipBytes,
  });
  assert.equal(importResponse.status, 201, JSON.stringify(importResponse.body));
  const importedId = importResponse.body?.campaign?.id;
  assert.ok(typeof importedId === "string" && importedId.startsWith("tavola:campaign:"));
  const importedRecord = target.documents.peek(importedId);
  assert.ok(importedRecord, "imported campaign record exists");
  assert.deepEqual(importedRecord.data.art, { assets: [], assignments: [] });
});
