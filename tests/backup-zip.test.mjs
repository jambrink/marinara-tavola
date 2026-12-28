import test from "node:test";
import assert from "node:assert/strict";
import { deflateRawSync } from "node:zlib";
import { BACKUP_MAX_BYTES, BACKUP_ZIP_TOTAL_MAX_BYTES, buildBackupEnvelope } from "../src/core/backup.ts";
import { ART_IMAGE_MAX_BYTES, campaignArtFilePath } from "../src/core/art.ts";
import {
  buildBackupZip,
  checkBackupZipManifest,
  classifyZipEntryName,
  readBackupZip,
  ZIP_READ_SLICE_BYTES,
} from "../src/server/backup-zip.ts";
import { crc32 } from "../scripts/lib/zip.mjs";
import { makeTestPng } from "../scripts/lib/png-fixture.mjs";

const ASSET_ID = "123e4567-e89b-42d3-a456-426614174000";
const ART_NAME = `art/${ASSET_ID}.png`;

function u16(value) {
  const bytes = new Uint8Array(2);
  new DataView(bytes.buffer).setUint16(0, value, true);
  return bytes;
}

function u32(value) {
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setUint32(0, value >>> 0, true);
  return bytes;
}

function concat(...parts) {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.byteLength, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}

// Minimal hand-rolled ZIP writer (stored or deflated entries) so tests can
// craft duplicate names, case collisions, path tricks, and lying headers that
// no normal ZIP tool produces. `declaredSize` lies about the uncompressed size
// in the local header; `method` 8 stores raw deflate data.
function craftZip(entries) {
  const encoder = new TextEncoder();
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const entry of entries) {
    const nameBytes = encoder.encode(entry.name);
    const data = entry.data;
    const method = entry.method ?? 0;
    const crc = crc32(data);
    const declared = entry.declaredSize ?? data.byteLength;
    const local = concat(
      u32(0x04034b50),
      u16(20),
      u16(0x0800),
      u16(method),
      u16(0),
      u16(0x21),
      u32(crc),
      u32(data.byteLength),
      u32(declared),
      u16(nameBytes.byteLength),
      u16(0),
      nameBytes,
      data,
    );
    locals.push(local);
    centrals.push(
      concat(
        u32(0x02014b50),
        u16(20),
        u16(20),
        u16(0x0800),
        u16(method),
        u16(0),
        u16(0x21),
        u32(crc),
        u32(data.byteLength),
        u32(declared),
        u16(nameBytes.byteLength),
        u16(0),
        u16(0),
        u16(0),
        u16(0),
        u32(0),
        u32(offset),
        nameBytes,
      ),
    );
    offset += local.byteLength;
  }
  const central = concat(...centrals);
  const end = concat(
    u32(0x06054b50),
    u16(0),
    u16(0),
    u16(entries.length),
    u16(entries.length),
    u32(central.byteLength),
    u32(offset),
    u16(0),
  );
  return concat(...locals, central, end);
}

const JSON_BYTES = new TextEncoder().encode('{"format":"tavola-campaign-backup"}');

test("buildBackupZip is deterministic and stamps the fixed 1980-01-01 date", () => {
  const entries = [
    { name: "campaign.json", data: JSON_BYTES, level: 6 },
    { name: ART_NAME, data: makeTestPng(8, 6), level: 0 },
  ];
  const first = buildBackupZip(entries);
  const second = buildBackupZip(entries);
  assert.deepEqual(first, second, "same inputs produce byte-identical ZIPs");
  // Local header layout: signature(4) version(2) flags(2) method(2) time(2) date(2).
  const view = new DataView(first.buffer, first.byteOffset, first.byteLength);
  assert.equal(view.getUint16(10, true), 0, "DOS time is midnight");
  assert.equal(view.getUint16(12, true), 0x21, "DOS date is 1980-01-01");
});

test("readBackupZip round-trips campaign.json and art entries", async () => {
  const png = makeTestPng(8, 6);
  const zip = buildBackupZip([
    { name: "campaign.json", data: JSON_BYTES, level: 6 },
    { name: ART_NAME, data: png, level: 0 },
    { name: "notes/readme.txt", data: new TextEncoder().encode("ignored"), level: 6 },
  ]);
  const read = await readBackupZip(zip);
  assert.equal(read.ok, true, JSON.stringify(read));
  assert.deepEqual(read.value.campaignJson, JSON_BYTES);
  assert.deepEqual(read.value.artEntries.get(ART_NAME), png);
  assert.equal(read.value.artEntries.size, 1, "unrelated safe entries are ignored");
});

test("classifyZipEntryName rejects path tricks and ignores safe unrelated names", () => {
  const rejects = [
    "../evil.png",
    "a/../../b.png",
    "/absolute.png",
    "a\\backslash.png",
    "C:/drive.png",
    "c:relative.png",
    "art/../escape.png",
    "a/./b.png",
    "a//b.png",
    "art/x.png:stream",
    "bad\u0000name.png",
    "",
  ];
  for (const name of rejects) {
    assert.equal(classifyZipEntryName(name).kind, "reject", JSON.stringify(name));
  }
  assert.deepEqual(classifyZipEntryName("campaign.json"), { kind: "campaign_json" });
  assert.deepEqual(classifyZipEntryName(ART_NAME), {
    kind: "art",
    assetId: ASSET_ID,
    extension: "png",
  });
  const ignores = ["readme.txt", "art/", "extra/data.json", "Campaign.JSON", "art/not-a-uuid.png"];
  for (const name of ignores) {
    assert.equal(classifyZipEntryName(name).kind, "ignore", JSON.stringify(name));
  }
});

test("readBackupZip refuses non-ZIP bytes, corrupt archives, and missing campaign.json", async () => {
  const garbage = await readBackupZip(new TextEncoder().encode("this is not a zip file at all"));
  assert.equal(garbage.ok, false);
  assert.equal(garbage.code, "backup.zip_corrupt");

  const valid = buildBackupZip([{ name: "campaign.json", data: JSON_BYTES, level: 6 }]);
  // Truncation removes the end record (and possibly entry data): corrupt.
  const truncatedEnd = await readBackupZip(valid.slice(0, valid.byteLength - 12));
  assert.equal(truncatedEnd.ok, false);
  assert.equal(truncatedEnd.code, "backup.zip_corrupt");
  const truncatedMid = await readBackupZip(valid.slice(0, Math.floor(valid.byteLength / 2)));
  assert.equal(truncatedMid.ok, false);
  assert.equal(truncatedMid.code, "backup.zip_corrupt");

  const noJson = await readBackupZip(buildBackupZip([{ name: ART_NAME, data: makeTestPng(4, 4), level: 0 }]));
  assert.equal(noJson.ok, false);
  assert.equal(noJson.code, "backup.zip_missing_campaign_json");
});

test("readBackupZip refuses case-insensitive collisions and exact duplicate names", async () => {
  const collision = craftZip([
    { name: "campaign.json", data: JSON_BYTES },
    { name: "Campaign.JSON", data: JSON_BYTES },
  ]);
  const read = await readBackupZip(collision);
  assert.equal(read.ok, false);
  assert.equal(read.code, "backup.zip_entry_collision");

  const duplicate = craftZip([
    { name: "campaign.json", data: JSON_BYTES },
    { name: "campaign.json", data: JSON_BYTES },
  ]);
  const dupRead = await readBackupZip(duplicate);
  assert.equal(dupRead.ok, false);
  assert.equal(dupRead.code, "backup.zip_entry_collision");
});

test("readBackupZip refuses path-trick entries even beside a valid campaign.json", async () => {
  for (const badName of ["../evil.png", "/abs.png", "a\\b.png", "C:/x.png", "art/../x.png"]) {
    const zip = craftZip([
      { name: "campaign.json", data: JSON_BYTES },
      { name: badName, data: new Uint8Array([1, 2, 3]) },
    ]);
    const read = await readBackupZip(zip);
    assert.equal(read.ok, false, badName);
    assert.equal(read.code, "backup.zip_entry_path", badName);
  }
});

test("readBackupZip refuses oversize entries by declared size before decompressing", async () => {
  const oversizedArt = craftZip([
    { name: "campaign.json", data: JSON_BYTES },
    { name: ART_NAME, data: new Uint8Array(8), declaredSize: ART_IMAGE_MAX_BYTES + 1 },
  ]);
  const artRead = await readBackupZip(oversizedArt);
  assert.equal(artRead.ok, false);
  assert.equal(artRead.code, "backup.zip_entry_too_large");

  const oversizedJson = craftZip([
    { name: "campaign.json", data: JSON_BYTES, declaredSize: BACKUP_MAX_BYTES + 1 },
  ]);
  const jsonRead = await readBackupZip(oversizedJson);
  assert.equal(jsonRead.ok, false);
  assert.equal(jsonRead.code, "backup.zip_entry_too_large");

  const oversizedTotal = craftZip([
    { name: "campaign.json", data: JSON_BYTES },
    { name: "bomb.bin", data: new Uint8Array(8), declaredSize: BACKUP_ZIP_TOTAL_MAX_BYTES },
  ]);
  const totalRead = await readBackupZip(oversizedTotal);
  assert.equal(totalRead.ok, false);
  assert.equal(totalRead.code, "backup.zip_total_too_large");
});

test("readBackupZip counts actual decompressed bytes when declared sizes lie", async () => {
  // 30 MiB of zeros deflates to a tiny stream; the local header claims 1 KiB.
  // The art per-entry cap (24 MiB) must trip on actual bytes, not declarations.
  const huge = new Uint8Array(30 * 1024 * 1024);
  const compressed = deflateRawSync(huge);
  const zip = craftZip([
    { name: "campaign.json", data: JSON_BYTES },
    {
      name: ART_NAME,
      data: compressed,
      method: 8,
      declaredSize: 1024,
    },
  ]);
  const read = await readBackupZip(zip);
  assert.equal(read.ok, false);
  assert.equal(read.code, "backup.zip_entry_too_large");
});

test("readBackupZip refuses corrupt deflate streams", async () => {
  // A deflated entry whose compressed stream is cut short, inside an otherwise
  // well-formed archive (valid central directory and end record).
  const full = deflateRawSync(makeTestPng(32, 32));
  const partial = full.slice(0, Math.floor(full.byteLength / 2));
  const zip = craftZip([
    { name: "campaign.json", data: JSON_BYTES },
    { name: ART_NAME, data: partial, method: 8 },
  ]);
  const read = await readBackupZip(zip);
  assert.equal(read.ok, false);
  assert.equal(read.code, "backup.zip_corrupt");
});

// A bomb whose local and central headers both declare a tiny size while the
// compressed data expands far beyond the cap. `expanded` is the true
// uncompressed size; the read must stop after bounded work near the cap
// instead of inflating the whole bomb.
function lyingBomb(expandedBytes) {
  const expanded = new Uint8Array(expandedBytes);
  const compressed = deflateRawSync(expanded);
  return { expanded, compressed };
}

test("readBackupZip bounds inflation work near the cap when a declared size lies", async () => {
  const cap = 1024 * 1024;
  const bomb = lyingBomb(64 * 1024 * 1024);
  const zip = craftZip([
    {
      name: "campaign.json",
      data: bomb.compressed,
      method: 8,
      declaredSize: 1024,
    },
  ]);
  let measuredTotal = 0;
  const read = await readBackupZip(zip, {
    campaignJsonMaxBytes: cap,
    onEntryInflated: (_name, _entryBytes, totalBytes) => {
      measuredTotal = totalBytes;
    },
  });
  assert.equal(read.ok, false);
  assert.equal(read.code, "backup.zip_entry_too_large");
  // One slice of compressed input expands to about expandedBytes * slice /
  // compressedBytes; the read must stop within the cap plus about one slice
  // of expansion, not after inflating the whole bomb.
  const sliceExpansion = (bomb.expanded.byteLength * ZIP_READ_SLICE_BYTES) / bomb.compressed.byteLength;
  assert.ok(
    measuredTotal <= cap + sliceExpansion * 1.5,
    `inflated ${measuredTotal} bytes, cap ${cap}, slice expansion ${sliceExpansion}`,
  );
  assert.ok(
    measuredTotal < bomb.expanded.byteLength / 2,
    `inflated ${measuredTotal} of ${bomb.expanded.byteLength} bomb bytes`,
  );
});

test("readBackupZip bounds inflation across multiple entries with lying totals", async () => {
  const totalCap = 1024 * 1024;
  const bomb = lyingBomb(32 * 1024 * 1024);
  const secondArtName = "art/223e4567-e89b-42d3-a456-426614174000.png";
  // Both art entries declare 1 KiB, so the declared total stays tiny while
  // the actual expansion is far beyond the total cap.
  const zip = craftZip([
    { name: "campaign.json", data: JSON_BYTES },
    { name: ART_NAME, data: bomb.compressed, method: 8, declaredSize: 1024 },
    { name: secondArtName, data: bomb.compressed, method: 8, declaredSize: 1024 },
  ]);
  let measuredTotal = 0;
  const read = await readBackupZip(zip, {
    totalMaxBytes: totalCap,
    onEntryInflated: (_name, _entryBytes, totalBytes) => {
      measuredTotal = totalBytes;
    },
  });
  assert.equal(read.ok, false);
  assert.equal(read.code, "backup.zip_total_too_large");
  const sliceExpansion = (bomb.expanded.byteLength * ZIP_READ_SLICE_BYTES) / bomb.compressed.byteLength;
  assert.ok(
    measuredTotal <= totalCap + sliceExpansion * 1.5,
    `inflated ${measuredTotal} bytes, total cap ${totalCap}, slice expansion ${sliceExpansion}`,
  );
  assert.ok(
    measuredTotal < bomb.expanded.byteLength,
    `inflated ${measuredTotal} of ${bomb.expanded.byteLength} bomb bytes per entry`,
  );
});

test("checkBackupZipManifest requires every declared art file with matching bytes", () => {
  const png = makeTestPng(12, 10);
  const envelope = {
    campaign: {
      art: {
        assets: [
          {
            id: ASSET_ID,
            kind: "place",
            path: campaignArtFilePath(
              "tavola:campaign:00000000-0000-4000-8000-000000000001",
              ASSET_ID,
              "image/png",
            ),
            mime: "image/png",
            width: 12,
            height: 10,
            sourceTurnId: null,
          },
        ],
        assignments: [],
      },
    },
  };
  const ok = checkBackupZipManifest(envelope, new Map([[ART_NAME, png]]));
  assert.equal(ok.ok, true, JSON.stringify(ok));
  assert.deepEqual(ok.artFiles.get(ASSET_ID), png);

  const missing = checkBackupZipManifest(envelope, new Map());
  assert.equal(missing.ok, false);
  assert.equal(missing.code, "backup.zip_missing_art");

  const wrongBytes = checkBackupZipManifest(
    envelope,
    new Map([[ART_NAME, new TextEncoder().encode("not a png")]]),
  );
  assert.equal(wrongBytes.ok, false);
  assert.equal(wrongBytes.code, "backup.zip_art_mismatch");

  const wrongDimensions = checkBackupZipManifest(envelope, new Map([[ART_NAME, makeTestPng(9, 9)]]));
  assert.equal(wrongDimensions.ok, false);
  assert.equal(wrongDimensions.code, "backup.zip_art_mismatch");
});

test("buildBackupEnvelope includeArt keeps the manifest while story-only strips it", () => {
  // Minimal campaign shape: buildBackupEnvelope clones and clears connection
  // fields, so only the art handling differs between the two modes.
  const baseCampaign = {
    schemaVersion: 16,
    id: "tavola:campaign:00000000-0000-4000-8000-000000000001",
    title: "Art campaign",
    narratorConnectionId: "conn-1",
    recordsConnectionId: null,
    planConnectionId: null,
    speakerConnectionId: null,
    imageConnectionId: "img-1",
    lifecycle: "ready",
    seed: null,
    pitchHistory: [],
    traits: null,
    playerOwner: null,
    npcLinks: {},
    artDirection: "",
    art: {
      assets: [
        {
          id: ASSET_ID,
          kind: "place",
          path: campaignArtFilePath(
            "tavola:campaign:00000000-0000-4000-8000-000000000001",
            ASSET_ID,
            "image/png",
          ),
          mime: "image/png",
          width: 12,
          height: 10,
          sourceTurnId: null,
        },
      ],
      assignments: [],
    },
    savePoints: [],
    chapterSavePointSkips: [],
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
  const input = {
    campaign: baseCampaign,
    progress: null,
    turns: [],
    exportedAt: "2026-01-02T00:00:00.000Z",
  };
  const storyOnly = buildBackupEnvelope(input);
  assert.deepEqual(storyOnly.campaign.art, { assets: [], assignments: [] });
  assert.equal(storyOnly.campaign.imageConnectionId, null);
  const withArt = buildBackupEnvelope({ ...input, includeArt: true });
  assert.equal(withArt.campaign.art.assets.length, 1);
  assert.equal(withArt.campaign.art.assets[0].id, ASSET_ID);
  assert.equal(withArt.campaign.imageConnectionId, null);
});
