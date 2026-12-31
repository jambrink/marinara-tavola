import test from "node:test";
import assert from "node:assert/strict";

import {
  ART_LIMITS,
  campaignArtDirectory,
  campaignArtFilePath,
  checkArtAppendCapacity,
  placeKeyForLocation,
} from "../src/core/art.ts";
import { canonicalJsonLength } from "../src/core/canonical.ts";
import { buildTavolaScenePrompt, firstPublicScenePassage } from "../src/core/art-generation.ts";
import {
  ART_COMMIT_BODY_MAX_BYTES,
  decodeArtImageDataUrl,
  readArtImageDimensions,
} from "../src/server/art-image.ts";
import { ROUTE_ERROR_CODES } from "../src/core/codes.ts";
import { makeTestPng, makeTestPngDataUrl } from "../scripts/lib/png-fixture.mjs";
import { campaignBody, createFakeDocuments } from "./fake-host.mjs";
import {
  commitCorrection,
  createCampaign,
  createHost,
  fixedUuidSequence,
  openCampaign,
} from "./host-kit.mjs";

const PNG_A = makeTestPngDataUrl(32, 20, [20, 120, 220]);
const PNG_B = makeTestPngDataUrl(40, 24, [220, 80, 30]);

async function seedArtCampaign(t, options = {}) {
  const clock = { now: 1_000 };
  const host = await createHost(
    t,
    { "conn-1": {} },
    {
      randomArtUuid: fixedUuidSequence("aaaaaaaa-0000-4000-8000-"),
      artClock: () => clock.now,
      artReservationTtlMs: 100,
      ...options,
    },
  );
  const created = await createCampaign(host, { imageConnectionId: "image-model-1" });
  const campaignId = created.campaign.id;
  const opened = await openCampaign(host, campaignId);
  const detail = await host.invoke("GET", `/campaigns/${campaignId}`);
  const known = detail.body.headTurn.stateAfter.npcs.find((npc) => npc.knownToPlayer === true);
  return {
    host,
    clock,
    campaignId,
    revision: detail.body.revision,
    headRequestId: detail.body.progress.headRequestId,
    turnId: opened.turnId,
    knownNpcId: known.id,
    location: detail.body.headTurn.stateAfter.scene.location,
    prose: detail.body.headTurn.prose,
  };
}

function targetPlace(location) {
  return { kind: "place", placeKey: placeKeyForLocation(location) };
}

function storedArt(host, campaignId) {
  return host.documents.peek(campaignId).data.art;
}

async function reservePlace(host, campaignId, turnId, location = "River dock") {
  return host.invoke("POST", `/campaigns/${campaignId}/art/jobs`, {
    target: targetPlace(location),
    atTurnId: turnId,
  });
}

function commitBody(image, expectedRevision) {
  return { image, expectedRevision };
}

test("scene reservation returns Tavola's exact bounded request with no durable write or paid call", async (t) => {
  const { host, campaignId, turnId, revision, location, prose } = await seedArtCampaign(t);
  const updatesBefore = host.documents.calls.update;
  const modelCallsBefore = host.models.calls.length;
  const response = await reservePlace(host, campaignId, turnId, location);
  assert.equal(response.status, 201, JSON.stringify(response.body));
  assert.match(response.body.jobId, /^[0-9a-f-]{36}$/u);
  assert.match(response.body.assetId, /^[0-9a-f-]{36}$/u);
  assert.equal(response.body.expectedRevision, revision);
  assert.equal(host.documents.calls.update, updatesBefore);
  assert.equal(host.models.calls.length, modelCallsBefore);
  assert.equal(host.files.store.size, 0);

  const request = response.body.request;
  assert.equal(request.name, "tavola-scene");
  assert.equal(request.purpose, "background");
  assert.equal(request.appearance.length > 0, true);
  assert.deepEqual(request.promptOverrides, [
    {
      id: "background:tavola-scene",
      prompt: request.appearance,
      negativePrompt:
        "people, figures, faces, portraits, characters, text, captions, letters, words, logos, signs, signage",
    },
  ]);
  assert.equal(response.body.expectedPrompt, request.appearance);
  assert.equal(request.referenceImages, undefined);
  const campaign = host.documents.peek(campaignId).data;
  const expected = buildTavolaScenePrompt({
    premise: campaign.premise,
    tone: campaign.tone,
    writingDirections: campaign.writingDirections,
    artDirection: campaign.artDirection,
    location,
    firstPublicScenePassage: firstPublicScenePassage(prose),
  });
  assert.equal(request.appearance, expected, "server and pure builder emit the same complete prompt");
  assert.equal(request.promptOverrides[0].id, "background:tavola-scene");
  assert.ok(request.appearance.includes(`exactly this place: ${location}`));
  assert.ok(request.appearance.includes("Depict no people"));
  assert.ok(request.appearance.includes("Do not choose weather"));
  assert.ok(request.appearance.includes("temporally ambiguous illumination"));
  assert.ok(expected.includes("temporally ambiguous illumination"));

  const duplicate = await reservePlace(host, campaignId, turnId, location);
  assert.equal(duplicate.status, 409);
  assert.equal(duplicate.body.error, ROUTE_ERROR_CODES.busy);
  const bad = await host.invoke("POST", `/campaigns/${campaignId}/art/jobs`, {
    target: targetPlace(location),
    atTurnId: turnId,
    paid: true,
  });
  assert.equal(bad.status, 400);
});

test("reservation uses longest MIME at the exact canonical boundary and refuses before a paid result", async (t) => {
  const { host, campaignId, turnId, location } = await seedArtCampaign(t);
  const existingAsset = {
    id: "bbbbbbbb-0000-4000-8000-000000000000",
    kind: "place",
    path: campaignArtFilePath(campaignId, "bbbbbbbb-0000-4000-8000-000000000000", "image/png"),
    mime: "image/png",
    width: 1,
    height: 1,
    sourceTurnId: turnId,
  };
  const newAssignment = {
    assetId: "00000000-0000-4000-8000-000000000000",
    target: targetPlace(location),
    atTurnId: turnId,
  };
  const prospective = (mime) => ({
    id: newAssignment.assetId,
    kind: "place",
    path: campaignArtFilePath(campaignId, newAssignment.assetId, mime),
    mime,
    width: ART_LIMITS.dimensionMax,
    height: ART_LIMITS.dimensionMax,
    sourceTurnId: turnId,
  });
  const art = { assets: [existingAsset], assignments: [] };
  const filler = (placeKey) => ({
    assetId: existingAsset.id,
    target: { kind: "place", placeKey },
    atTurnId: turnId,
  });
  const appendedLength = (candidate, mime) =>
    canonicalJsonLength({
      assets: [...candidate.assets, prospective(mime)],
      assignments: [...candidate.assignments, newAssignment],
    });

  // Fill valid append-only history until one final variable-length placeKey can
  // put the legacy PNG prospective append exactly at the canonical limit.
  let boundary = null;
  while (art.assignments.length < 498 && !boundary) {
    const baseLength = canonicalJsonLength(art);
    const delta = appendedLength(art, "image/png") - baseLength;
    const remaining = ART_LIMITS.canonicalCharsMax - baseLength - delta;
    if (remaining < 450) {
      for (let length = 1; length <= ART_LIMITS.placeKeyMax; length += 1) {
        const candidate = {
          assets: art.assets,
          assignments: [...art.assignments, filler("x".repeat(length))],
        };
        if (appendedLength(candidate, "image/png") === ART_LIMITS.canonicalCharsMax) {
          boundary = candidate;
          break;
        }
      }
      if (!boundary) {
        // If the remaining space is smaller than the shortest assignment, make
        // room by shortening one earlier filler rather than crossing the cap.
        const shortest = {
          assets: art.assets,
          assignments: [...art.assignments, filler("x")],
        };
        const shortestTotal = appendedLength(shortest, "image/png");
        if (shortestTotal <= ART_LIMITS.canonicalCharsMax) {
          // Every variable length fits, so the full assignment fits too. Keep
          // filling until the final variable assignment straddles the boundary.
          art.assignments.push(filler("x".repeat(ART_LIMITS.placeKeyMax)));
          continue;
        }
        const deficit = shortestTotal - ART_LIMITS.canonicalCharsMax;
        assert.ok(deficit > 0 && deficit <= ART_LIMITS.placeKeyMax && art.assignments.length > 0);
        art.assignments[0].target.placeKey = "x".repeat(ART_LIMITS.placeKeyMax - deficit);
        continue;
      }
      break;
    }
    art.assignments.push(filler("x".repeat(ART_LIMITS.placeKeyMax)));
  }
  assert.ok(boundary, "constructed exact PNG canonical boundary");
  assert.equal(
    checkArtAppendCapacity(boundary, { asset: prospective("image/png"), assignment: newAssignment }).ok,
    true,
  );
  assert.deepEqual(
    checkArtAppendCapacity(boundary, { asset: prospective("image/jpeg"), assignment: newAssignment }),
    {
      ok: false,
      code: "art_too_large",
      message:
        "This campaign's art records have reached their size limit. Existing art stays unchanged, but a new painting cannot be added.",
    },
  );

  const current = host.documents.peek(campaignId);
  const updated = await host.documents.store.update({
    ...current,
    data: { ...current.data, art: boundary },
    expectedRevision: current.revision,
  });
  assert.ok(updated);
  const response = await reservePlace(host, campaignId, turnId, location);
  assert.equal(response.status, 409, JSON.stringify(response.body));
  assert.equal(response.body.reason, "art_too_large", JSON.stringify(response.body));
  assert.equal(host.files.store.size, 0, "no paid image bytes can reach an impossible commit");
});

test("heartbeat expiry permits replacement and restart loses the reservation without an asset", async (t) => {
  const seeded = await seedArtCampaign(t);
  const { host, clock, campaignId, turnId, location, revision } = seeded;
  const first = await reservePlace(host, campaignId, turnId, location);
  assert.equal(first.status, 201);
  clock.now += 50;
  const beat = await host.invoke(
    "POST",
    `/campaigns/${campaignId}/art/jobs/${first.body.jobId}/heartbeat`,
    {},
  );
  assert.equal(beat.status, 200, JSON.stringify(beat.body));
  clock.now += 99;
  const stillActive = await reservePlace(host, campaignId, turnId, location);
  assert.equal(stillActive.status, 409);
  clock.now += 2;
  const expiredBeat = await host.invoke(
    "POST",
    `/campaigns/${campaignId}/art/jobs/${first.body.jobId}/heartbeat`,
    {},
  );
  assert.equal(expiredBeat.status, 409);
  const replacement = await reservePlace(host, campaignId, turnId, location);
  assert.equal(replacement.status, 201, JSON.stringify(replacement.body));
  assert.notEqual(replacement.body.jobId, first.body.jobId);
  const oldCommit = await host.invoke(
    "POST",
    `/campaigns/${campaignId}/art/jobs/${first.body.jobId}/commit`,
    commitBody(PNG_A, revision),
  );
  assert.equal(oldCommit.status, 404);
  assert.equal(storedArt(host, campaignId).assets.length, 0);

  // A fresh service over the same documents/files models an Engine restart.
  host.cleanup();
  const restarted = await createHost(t, { "conn-1": {} }, { documents: host.documents, files: host.files });
  const afterRestart = await restarted.invoke(
    "POST",
    `/campaigns/${campaignId}/art/jobs/${replacement.body.jobId}/commit`,
    commitBody(PNG_A, replacement.body.expectedRevision),
  );
  assert.equal(afterRestart.status, 404);
  assert.equal(storedArt(restarted, campaignId).assets.length, 0);
  assert.equal(host.files.store.size, 0);
});

test("atomic commit is double-click safe, replays by job and payload hash, and rejects mismatched bytes", async (t) => {
  const { host, campaignId, turnId, location } = await seedArtCampaign(t);
  const reserved = await reservePlace(host, campaignId, turnId, location);
  const path = `/campaigns/${campaignId}/art/jobs/${reserved.body.jobId}/commit`;
  const input = commitBody(PNG_A, reserved.body.expectedRevision);
  const [left, right] = await Promise.all([
    host.invoke("POST", path, input),
    host.invoke("POST", path, input),
  ]);
  assert.equal(left.status, 200, JSON.stringify(left.body));
  assert.equal(right.status, 200, JSON.stringify(right.body));
  assert.deepEqual(left.body.asset, right.body.asset);
  assert.equal([left.body.replay, right.body.replay].filter(Boolean).length, 1);
  const art = storedArt(host, campaignId);
  assert.equal(art.assets.length, 1);
  assert.equal(art.assignments.length, 1);
  assert.equal(art.assets[0].width, 32);
  assert.equal(art.assets[0].height, 20);
  const finalPath = campaignArtFilePath(campaignId, left.body.asset.id, "image/png");
  assert.ok(host.files.store.has(finalPath));
  assert.equal(
    [...host.files.store.keys()].some((key) => key.endsWith(".tmp")),
    false,
  );

  const replay = await host.invoke("POST", path, commitBody(PNG_A, 1));
  assert.equal(replay.status, 200);
  assert.equal(replay.body.replay, true);
  assert.deepEqual(replay.body.asset, left.body.asset);
  assert.equal(storedArt(host, campaignId).assets.length, 1);
  const mismatch = await host.invoke("POST", path, commitBody(PNG_B, 1));
  assert.equal(mismatch.status, 409);
  assert.equal(mismatch.body.error, ROUTE_ERROR_CODES.requestMismatch);
  assert.equal(storedArt(host, campaignId).assets.length, 1);
  assert.deepEqual(host.files.store.get(finalPath), host.files.store.get(finalPath));
});

test("CAS conflict retains the pending file for same-job commit after refresh without repainting", async (t) => {
  const { host, campaignId, turnId, location } = await seedArtCampaign(t);
  const reserved = await reservePlace(host, campaignId, turnId, location);
  const path = `/campaigns/${campaignId}/art/jobs/${reserved.body.jobId}/commit`;
  host.documents.faults.add({
    op: "update",
    mode: "null",
    when: (input) => input.id === campaignId && input.expectedRevision === reserved.body.expectedRevision,
  });
  const conflict = await host.invoke("POST", path, commitBody(PNG_A, reserved.body.expectedRevision));
  assert.equal(conflict.status, 409, JSON.stringify(conflict.body));
  assert.equal(conflict.body.error, ROUTE_ERROR_CODES.conflict);
  assert.equal(storedArt(host, campaignId).assets.length, 0, "CAS miss adds no asset row");
  assert.equal(host.files.store.size, 1, "pending result remains in the campaign folder");

  const refreshed = await host.invoke("GET", `/campaigns/${campaignId}`);
  const committed = await host.invoke("POST", path, commitBody(PNG_A, refreshed.body.revision));
  assert.equal(committed.status, 200, JSON.stringify(committed.body));
  assert.equal(committed.body.replay, false);
  assert.equal(storedArt(host, campaignId).assets.length, 1);
  assert.equal(storedArt(host, campaignId).assignments.length, 1);
});

test("body, MIME, signature, and dimension checks keep old art and never trigger a retry", async (t) => {
  const { host, campaignId, turnId, location } = await seedArtCampaign(t);
  const routes = host.service ? (await import("../src/server/routes.ts")).tavolaWebRoutes(host.service) : [];
  const commitRoute = routes.find((route) => route.path === "/campaigns/:id/art/jobs/:jobId/commit");
  assert.equal(commitRoute.bodyLimit, ART_COMMIT_BODY_MAX_BYTES);
  assert.equal(ART_COMMIT_BODY_MAX_BYTES, 32 * 1024 * 1024);

  const reserved = await reservePlace(host, campaignId, turnId, location);
  const path = `/campaigns/${campaignId}/art/jobs/${reserved.body.jobId}/commit`;
  for (const mime of ["gif", "avif"]) {
    const response = await host.invoke("POST", path, {
      image: `data:image/${mime};base64,AAAA`,
      expectedRevision: reserved.body.expectedRevision,
    });
    assert.equal(response.status, 400);
    assert.equal(response.body.reason, "image_mime");
    assert.match(response.body.message, /no retry was made/u);
  }
  const tooLarge = await host.invoke("POST", path, {
    image: "x".repeat(ART_COMMIT_BODY_MAX_BYTES),
    expectedRevision: reserved.body.expectedRevision,
  });
  assert.equal(tooLarge.status, 413);

  const badPng = makeTestPng(4, 4);
  badPng[0] = 0;
  const signature = await host.invoke("POST", path, {
    image: `data:image/png;base64,${Buffer.from(badPng).toString("base64")}`,
    expectedRevision: reserved.body.expectedRevision,
  });
  assert.equal(signature.status, 400);
  assert.equal(signature.body.reason, "image_signature");

  const oversizedDimension = makeTestPng(4, 4);
  new DataView(oversizedDimension.buffer).setUint32(16, 8193, false);
  const dimensions = await host.invoke("POST", path, {
    image: `data:image/png;base64,${Buffer.from(oversizedDimension).toString("base64")}`,
    expectedRevision: reserved.body.expectedRevision,
  });
  assert.equal(dimensions.status, 400);
  assert.equal(dimensions.body.reason, "image_signature");
  assert.equal(storedArt(host, campaignId).assets.length, 0);

  const valid = await host.invoke("POST", path, commitBody(PNG_A, reserved.body.expectedRevision));
  assert.equal(valid.status, 200, JSON.stringify(valid.body));
  assert.equal(storedArt(host, campaignId).assets.length, 1);
});

test("project-owned JPEG and WebP readers accept bounded headers and reject malformed dimensions", () => {
  const jpeg = new Uint8Array(32);
  jpeg.set([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x20, 0x00, 0x30]);
  assert.deepEqual(readArtImageDimensions("image/jpeg", jpeg), { width: 48, height: 32 });
  const jpegData = `data:image/jpeg;base64,${Buffer.from(jpeg).toString("base64")}`;
  assert.equal(decodeArtImageDataUrl(jpegData).ok, true);

  const webp = new Uint8Array(38);
  webp.set([82, 73, 70, 70, 30, 0, 0, 0, 87, 69, 66, 80, 86, 80, 56, 88, 10, 0, 0, 0]);
  webp[24] = 47;
  webp[27] = 31;
  assert.deepEqual(readArtImageDimensions("image/webp", webp), { width: 48, height: 32 });
  const webpData = `data:image/webp;base64,${Buffer.from(webp).toString("base64")}`;
  assert.equal(decodeArtImageDataUrl(webpData).ok, true);
  webp[24] = 0xff;
  webp[25] = 0xff;
  webp[26] = 0xff;
  webp[27] = 0xff;
  webp[28] = 0xff;
  webp[29] = 0xff;
  assert.equal(readArtImageDimensions("image/webp", webp), null);
});

test("explicit assignment reuses an eligible place image first and sweep preserves referenced/reserved/other-campaign files", async (t) => {
  const { host, campaignId, turnId, location, headRequestId } = await seedArtCampaign(t);
  const reserved = await reservePlace(host, campaignId, turnId, location);
  const committed = await host.invoke(
    "POST",
    `/campaigns/${campaignId}/art/jobs/${reserved.body.jobId}/commit`,
    commitBody(PNG_A, reserved.body.expectedRevision),
  );
  assert.equal(committed.status, 200);
  const assetId = committed.body.asset.id;
  const registeredPath = campaignArtFilePath(campaignId, assetId, "image/png");
  const folder = campaignArtDirectory(campaignId);
  await host.files.write(`${folder}/orphan.png`, new Uint8Array([1]));
  await host.files.write("campaigns/another-campaign/art/keep.png", new Uint8Array([2]));

  const correction = await commitCorrection(host, campaignId, "req-art-new-place", headRequestId, [
    { kind: "scene", changes: { location: "Lantern Annex" } },
  ]);
  assert.equal(correction.status, "committed", JSON.stringify(correction));
  const newTurnId = correction.turnId;
  const afterCorrection = await host.invoke("GET", `/campaigns/${campaignId}`);
  const beforeAssign = storedArt(host, campaignId);
  assert.equal(beforeAssign.assignments.length, 1);
  const assigned = await host.invoke("POST", `/campaigns/${campaignId}/art/assignments`, {
    assetId,
    target: targetPlace("Lantern Annex"),
    atTurnId: newTurnId,
    expectedRevision: afterCorrection.body.revision,
  });
  assert.equal(assigned.status, 200, JSON.stringify(assigned.body));
  assert.equal(storedArt(host, campaignId).assignments.length, 2);
  assert.equal(storedArt(host, campaignId).assets.length, 1);
  assert.equal(host.files.store.has(`${folder}/orphan.png`), false, "unreferenced orphan swept after commit");
  assert.equal(host.files.store.has(registeredPath), true, "registered asset retained");
  assert.equal(host.files.store.has("campaigns/another-campaign/art/keep.png"), true);

  const pool = await host.invoke("GET", `/campaigns/${campaignId}/art/pool?kind=place&turnId=${newTurnId}`);
  assert.equal(pool.status, 200);
  assert.equal(pool.body.assets[0].id, assetId);
  assert.equal(pool.body.assets[0].placeKey, "lantern annex");
  assert.equal(pool.body.assets[0].current, true);

  // An active reservation's final and temporary names survive a campaign art load.
  const second = await reservePlace(host, campaignId, newTurnId, "Lantern Annex");
  assert.equal(second.status, 201);
  const reservedFinal = campaignArtFilePath(campaignId, second.body.assetId, "image/png");
  await host.files.write(reservedFinal, new Uint8Array([3]));
  await host.files.write(`${reservedFinal}.${second.body.jobId}.tmp`, new Uint8Array([4]));
  const loaded = await host.invoke("GET", `/campaigns/${campaignId}/art?turnId=${newTurnId}`);
  assert.equal(loaded.status, 200);
  assert.equal(host.files.store.has(reservedFinal), true);
  assert.equal(host.files.store.has(`${reservedFinal}.${second.body.jobId}.tmp`), true);
});

test("portrait reservation includes up to four optional linked references and original portraits need none", async (t) => {
  const spriteBase64 = Buffer.from(makeTestPng(8, 8)).toString("base64");
  const sprites = {
    async resolve() {
      return { source: "reference", references: [{ handle: "one" }, { handle: "two" }] };
    },
    async read(_owner, handle) {
      return { base64: spriteBase64, mimeType: "image/png", transparent: false, handle };
    },
  };
  const resources = {
    async getCharacters(ids) {
      return ids.map((id) => ({ id, avatarPath: null, data: { name: "Linked" } }));
    },
  };
  const { host, campaignId, turnId, knownNpcId, revision } = await seedArtCampaign(t, { sprites, resources });
  // Link the known NPC through the ordinary Campaign patch.
  const linked = await host.invoke("PATCH", `/campaigns/${campaignId}`, {
    expectedRevision: revision,
    npcLinks: { [knownNpcId]: { kind: "character", id: "char-1" } },
  });
  assert.equal(linked.status, 200, JSON.stringify(linked.body));
  const response = await host.invoke("POST", `/campaigns/${campaignId}/art/jobs`, {
    target: { kind: "person", id: knownNpcId },
    atTurnId: turnId,
  });
  assert.equal(response.status, 201, JSON.stringify(response.body));
  assert.equal(response.body.request.purpose, "avatar");
  assert.equal(response.body.request.name, "tavola-portrait");
  assert.equal(response.body.request.referenceImages.length, 2);
  assert.equal(response.body.request.promptOverrides[0].id, "avatar:tavola-portrait");
  assert.equal(response.body.request.appearance.includes("likeness is not guaranteed"), true);
});

test("false-to-true correction reserves person Paint at the correction head and discloses hidden stored references", async (t) => {
  const spriteBase64 = Buffer.from(makeTestPng(8, 8)).toString("base64");
  const sprites = {
    async resolve() {
      return { source: "reference", references: [{ handle: "one" }, { handle: "two" }] };
    },
    async read(_owner, handle) {
      return { base64: spriteBase64, mimeType: "image/png", transparent: false, handle };
    },
  };
  const resources = {
    async getCharacters(ids) {
      return ids.map((id) => ({ id, avatarPath: null, data: { name: "Linked" } }));
    },
  };
  const { host, campaignId, turnId, knownNpcId, revision, headRequestId } = await seedArtCampaign(t, {
    sprites,
    resources,
  });
  const linked = await host.invoke("PATCH", `/campaigns/${campaignId}`, {
    expectedRevision: revision,
    npcLinks: { [knownNpcId]: { kind: "character", id: "char-1" } },
  });
  assert.equal(linked.status, 200, JSON.stringify(linked.body));

  const hidden = await commitCorrection(host, campaignId, "req-art-hide-known", headRequestId, [
    { kind: "npc", id: knownNpcId, changes: { knownToPlayer: false } },
  ]);
  assert.equal(hidden.turnId !== turnId, true);
  const hiddenDetail = await host.invoke("GET", `/campaigns/${campaignId}`);
  assert.equal(
    hiddenDetail.body.campaign.npcLinks[knownNpcId],
    undefined,
    "public projection hides the stored link",
  );
  assert.equal(
    host.documents.peek(campaignId).data.npcLinks[knownNpcId].id,
    "char-1",
    "hidden link remains stored",
  );

  const revealed = await commitCorrection(
    host,
    campaignId,
    "req-art-reveal-known",
    hiddenDetail.body.progress.headRequestId,
    [{ kind: "npc", id: knownNpcId, changes: { knownToPlayer: true } }],
  );
  const reserved = await host.invoke("POST", `/campaigns/${campaignId}/art/jobs`, {
    target: { kind: "person", id: knownNpcId },
    atTurnId: revealed.turnId,
  });
  assert.equal(reserved.status, 201, JSON.stringify(reserved.body));
  assert.equal(reserved.body.request.referenceImages.length, 2);
  assert.equal(reserved.body.request.name, "tavola-portrait");
});

// ---------- item 9 checkpoint A: figure reservations and the full-body reference ----------

function reservePerson(host, campaignId, turnId, personId, extra = {}) {
  return host.invoke("POST", `/campaigns/${campaignId}/art/jobs`, {
    target: { kind: "person", id: personId },
    atTurnId: turnId,
    ...extra,
  });
}

async function commitReserved(host, campaignId, reserved, image) {
  return host.invoke(
    "POST",
    `/campaigns/${campaignId}/art/jobs/${reserved.body.jobId}/commit`,
    commitBody(image, reserved.body.expectedRevision),
  );
}

test("three-quarter figure reservation requests 768x1152 and commits a figure asset with framing", async (t) => {
  const { host, campaignId, turnId, knownNpcId } = await seedArtCampaign(t);
  const modelCallsBefore = host.models.calls.length;
  const reserved = await reservePerson(host, campaignId, turnId, knownNpcId, {
    framing: "three-quarter",
  });
  assert.equal(reserved.status, 201, JSON.stringify(reserved.body));
  assert.equal(host.models.calls.length, modelCallsBefore, "reserve makes no model call");
  const request = reserved.body.request;
  assert.equal(request.name, "tavola-figure");
  assert.equal(request.purpose, "avatar");
  assert.equal(request.width, 768);
  assert.equal(request.height, 1152);
  assert.deepEqual(request.promptOverrides, [{ id: "avatar:tavola-figure", prompt: request.appearance }]);
  assert.equal(reserved.body.expectedPrompt, request.appearance);
  assert.ok(request.appearance.includes("head to about the knees"));
  assert.ok(request.appearance.includes("near the top of the image"));
  assert.ok(request.appearance.includes("centred horizontally"));
  assert.ok(request.appearance.includes("unobscured"));
  assert.equal(request.referenceImages, undefined, "no linked owner means no references");

  const committed = await commitReserved(host, campaignId, reserved, PNG_A);
  assert.equal(committed.status, 200, JSON.stringify(committed.body));
  assert.equal(committed.body.asset.kind, "figure");
  assert.equal(committed.body.asset.framing, "three-quarter");
  const art = storedArt(host, campaignId);
  assert.equal(art.assets.length, 1);
  assert.equal(art.assets[0].kind, "figure");
  assert.equal(art.assets[0].framing, "three-quarter");
  assert.equal(art.assignments.length, 1);
  assert.deepEqual(art.assignments[0].target, { kind: "person", id: knownNpcId });

  // The public projection treats the three-quarter figure as the face.
  const view = await host.invoke("GET", `/campaigns/${campaignId}/art?turnId=${turnId}`);
  assert.equal(view.status, 200, JSON.stringify(view.body));
  const portrait = view.body.portraits[knownNpcId];
  assert.equal(portrait.source, "assignment");
  assert.equal(portrait.faceFraming, "three-quarter");
  assert.equal(portrait.urls.length, 1);
  assert.ok(portrait.urls[0].endsWith(`/art/${committed.body.asset.id}`));
  assert.deepEqual(portrait.figureUrls, portrait.urls);
});

test("reserve refuses invalid framing and reference combinations before holding a reservation", async (t) => {
  const { host, campaignId, turnId, knownNpcId, location } = await seedArtCampaign(t);
  const post = (body) => host.invoke("POST", `/campaigns/${campaignId}/art/jobs`, body);
  const person = { kind: "person", id: knownNpcId };
  const cases = [
    [{ target: person, atTurnId: turnId, framing: "portrait" }, "unknown framing value"],
    [{ target: person, atTurnId: turnId, framing: "full-body" }, "full-body without reference"],
    [
      { target: person, atTurnId: turnId, framing: "full-body", referenceAssetId: "not-a-uuid" },
      "malformed reference id",
    ],
    [
      {
        target: person,
        atTurnId: turnId,
        referenceAssetId: "aaaaaaaa-0000-4000-8000-000000000000",
      },
      "reference without full-body framing",
    ],
    [
      {
        target: person,
        atTurnId: turnId,
        framing: "three-quarter",
        referenceAssetId: "aaaaaaaa-0000-4000-8000-000000000000",
      },
      "reference with three-quarter framing",
    ],
    [
      { target: targetPlace(location), atTurnId: turnId, framing: "three-quarter" },
      "framing on a place target",
    ],
    [{ target: person, atTurnId: turnId, framing: "three-quarter", paid: true }, "unknown key"],
  ];
  for (const [body, label] of cases) {
    const response = await post(body);
    assert.equal(response.status, 400, `${label}: ${JSON.stringify(response.body)}`);
  }
  // None of the refused bodies held a reservation: a valid reserve still succeeds.
  const ok = await reservePerson(host, campaignId, turnId, knownNpcId, {
    framing: "three-quarter",
  });
  assert.equal(ok.status, 201, JSON.stringify(ok.body));
});

test("full-body reserve refuses missing, wrong-kind, and wrong-target references with no paid call", async (t) => {
  const { host, campaignId, turnId, knownNpcId, location } = await seedArtCampaign(t);
  const modelCallsBefore = host.models.calls.length;

  // Commit a head portrait for the known NPC, a place painting, and a player
  // portrait through the real reserve/commit flow.
  const head = await reservePerson(host, campaignId, turnId, knownNpcId);
  assert.equal(head.status, 201);
  const headCommit = await commitReserved(host, campaignId, head, PNG_A);
  assert.equal(headCommit.status, 200);
  const headAssetId = headCommit.body.asset.id;
  assert.equal(headCommit.body.asset.kind, "portrait");
  assert.equal("framing" in headCommit.body.asset, false);

  const place = await reservePlace(host, campaignId, turnId, location);
  assert.equal(place.status, 201);
  const placeCommit = await commitReserved(host, campaignId, place, PNG_A);
  assert.equal(placeCommit.status, 200);
  const placeAssetId = placeCommit.body.asset.id;

  const playerHead = await reservePerson(host, campaignId, turnId, "player");
  assert.equal(playerHead.status, 201);
  const playerCommit = await commitReserved(host, campaignId, playerHead, PNG_A);
  assert.equal(playerCommit.status, 200);
  const playerHeadAssetId = playerCommit.body.asset.id;

  const artBefore = storedArt(host, campaignId);
  const fullBody = (referenceAssetId) =>
    reservePerson(host, campaignId, turnId, knownNpcId, {
      framing: "full-body",
      referenceAssetId,
    });

  const missing = await fullBody("ffffffff-ffff-4fff-8fff-ffffffffffff");
  assert.equal(missing.status, 400);
  assert.equal(missing.body.error, ROUTE_ERROR_CODES.invalidInput);
  assert.equal(missing.body.reason, "reference_missing");

  const wrongKind = await fullBody(placeAssetId);
  assert.equal(wrongKind.status, 400);
  assert.equal(wrongKind.body.reason, "reference_kind");

  const wrongTarget = await fullBody(playerHeadAssetId);
  assert.equal(wrongTarget.status, 400);
  assert.equal(wrongTarget.body.reason, "reference_target");

  // No paid call, no durable write, and the head asset and assignment are untouched.
  assert.equal(host.models.calls.length, modelCallsBefore);
  assert.deepEqual(storedArt(host, campaignId), artBefore);
  // No failure held a reservation: a valid reserve still succeeds.
  const ok = await reservePerson(host, campaignId, turnId, knownNpcId, {
    framing: "three-quarter",
  });
  assert.equal(ok.status, 201, JSON.stringify(ok.body));
});

test("full-body reserve refuses an off-chain reference assignment and keeps the head", async (t) => {
  const { host, campaignId, turnId, knownNpcId, headRequestId } = await seedArtCampaign(t);
  // A correction Turn below the opening; the head is painted at that Turn.
  const correction = await commitCorrection(host, campaignId, "req-fig-offchain", headRequestId, [
    { kind: "scene", changes: { location: "Lantern Annex" } },
  ]);
  assert.equal(correction.status, "committed", JSON.stringify(correction));
  const laterTurnId = correction.turnId;
  const head = await reservePerson(host, campaignId, laterTurnId, knownNpcId);
  assert.equal(head.status, 201, JSON.stringify(head.body));
  const headCommit = await commitReserved(host, campaignId, head, PNG_A);
  assert.equal(headCommit.status, 200);
  const headAssetId = headCommit.body.asset.id;

  // Viewed at the opening Turn, the head's only assignment is off-chain.
  const offChain = await reservePerson(host, campaignId, turnId, knownNpcId, {
    framing: "full-body",
    referenceAssetId: headAssetId,
  });
  assert.equal(offChain.status, 400, JSON.stringify(offChain.body));
  assert.equal(offChain.body.reason, "reference_off_chain");
  const art = storedArt(host, campaignId);
  assert.equal(art.assets.length, 1);
  assert.equal(art.assets[0].id, headAssetId);
  assert.equal(art.assignments.length, 1);

  // Viewed at the correction Turn the same reference is on-chain and succeeds.
  const onChain = await reservePerson(host, campaignId, laterTurnId, knownNpcId, {
    framing: "full-body",
    referenceAssetId: headAssetId,
  });
  assert.equal(onChain.status, 201, JSON.stringify(onChain.body));
});

test("full-body reserve refuses unreadable, wrong-signature, mismatched, and oversized reference bytes", async (t) => {
  const { host, campaignId, turnId, knownNpcId } = await seedArtCampaign(t);
  const modelCallsBefore = host.models.calls.length;
  const head = await reservePerson(host, campaignId, turnId, knownNpcId);
  assert.equal(head.status, 201);
  const headCommit = await commitReserved(host, campaignId, head, PNG_A);
  assert.equal(headCommit.status, 200);
  const headAssetId = headCommit.body.asset.id;
  const headPath = campaignArtFilePath(campaignId, headAssetId, "image/png");
  const headBytes = Buffer.from(PNG_A.split(",")[1], "base64");
  assert.equal(Buffer.from(host.files.store.get(headPath)).toString("base64"), headBytes.toString("base64"));

  const fullBody = () =>
    reservePerson(host, campaignId, turnId, knownNpcId, {
      framing: "full-body",
      referenceAssetId: headAssetId,
    });
  const artBefore = storedArt(host, campaignId);

  // Unreadable: the registered file is gone.
  await host.files.remove(headPath);
  const unreadable = await fullBody();
  assert.equal(unreadable.status, 400);
  assert.equal(unreadable.body.reason, "reference_unreadable");

  // Wrong signature: the file no longer matches its registered PNG MIME.
  await host.files.write(headPath, new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]));
  const badSignature = await fullBody();
  assert.equal(badSignature.status, 400);
  assert.equal(badSignature.body.reason, "reference_signature");

  // Wrong MIME bytes: a real JPEG where a PNG is registered.
  const jpeg = new Uint8Array(32);
  jpeg.set([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x20, 0x00, 0x30]);
  await host.files.write(headPath, jpeg);
  const wrongMime = await fullBody();
  assert.equal(wrongMime.status, 400);
  assert.equal(wrongMime.body.reason, "reference_signature");

  // Dimension mismatch: a valid PNG whose size differs from the registered row.
  await host.files.write(headPath, Buffer.from(PNG_B.split(",")[1], "base64"));
  const mismatched = await fullBody();
  assert.equal(mismatched.status, 400);
  assert.equal(mismatched.body.reason, "reference_dimensions");

  // Oversized: over the per-reference byte bound.
  await host.files.write(headPath, new Uint8Array(4 * 1024 * 1024 + 1));
  const oversized = await fullBody();
  assert.equal(oversized.status, 400);
  assert.equal(oversized.body.reason, "reference_too_large");

  // No paid call and no durable write through every failure; the head is intact.
  assert.equal(host.models.calls.length, modelCallsBefore);
  assert.deepEqual(storedArt(host, campaignId), artBefore);

  // Restoring the exact committed bytes makes the same reserve succeed.
  await host.files.write(headPath, headBytes);
  const ok = await fullBody();
  assert.equal(ok.status, 201, JSON.stringify(ok.body));
});

test("full-body reservation reads the committed head into referenceImages and commits a full-body figure", async (t) => {
  const { host, campaignId, turnId, knownNpcId } = await seedArtCampaign(t);
  const head = await reservePerson(host, campaignId, turnId, knownNpcId);
  assert.equal(head.status, 201);
  assert.equal(head.body.request.width, 768);
  assert.equal(head.body.request.height, 960);
  assert.equal(head.body.request.name, "tavola-portrait");
  const headCommit = await commitReserved(host, campaignId, head, PNG_A);
  assert.equal(headCommit.status, 200);
  const headAssetId = headCommit.body.asset.id;

  const reserved = await reservePerson(host, campaignId, turnId, knownNpcId, {
    framing: "full-body",
    referenceAssetId: headAssetId,
  });
  assert.equal(reserved.status, 201, JSON.stringify(reserved.body));
  const request = reserved.body.request;
  assert.equal(request.name, "tavola-figure");
  assert.equal(request.width, 768);
  assert.equal(request.height, 1344);
  assert.deepEqual(request.promptOverrides, [{ id: "avatar:tavola-figure", prompt: request.appearance }]);
  assert.equal(reserved.body.expectedPrompt, request.appearance);
  assert.ok(request.appearance.includes("from head to feet"));
  assert.ok(request.appearance.includes("keep the face and hair consistent with it"));
  // The reference is the exact committed head bytes, base64-encoded.
  assert.deepEqual(request.referenceImages, [PNG_A.split(",")[1]]);

  const committed = await commitReserved(host, campaignId, reserved, PNG_B);
  assert.equal(committed.status, 200, JSON.stringify(committed.body));
  assert.equal(committed.body.asset.kind, "figure");
  assert.equal(committed.body.asset.framing, "full-body");
  const art = storedArt(host, campaignId);
  assert.equal(art.assets.length, 2);
  assert.equal(art.assignments.length, 2);
  // The head asset and its assignment survive the full-body commit.
  const headAsset = art.assets.find((entry) => entry.id === headAssetId);
  assert.equal(headAsset.kind, "portrait");
  assert.ok(art.assignments.some((entry) => entry.assetId === headAssetId));

  // Projection: the head portrait stays the face; the full-body figure leads
  // the lightbox candidates.
  const view = await host.invoke("GET", `/campaigns/${campaignId}/art?turnId=${turnId}`);
  assert.equal(view.status, 200);
  const portrait = view.body.portraits[knownNpcId];
  assert.equal(portrait.source, "assignment");
  assert.equal(portrait.faceFraming, "portrait");
  assert.equal(portrait.urls.length, 1);
  assert.ok(portrait.urls[0].endsWith(`/art/${headAssetId}`));
  assert.equal(portrait.figureUrls.length, 2);
  assert.ok(portrait.figureUrls[0].endsWith(`/art/${committed.body.asset.id}`));
  assert.equal(portrait.figureUrls[1], portrait.urls[0]);
});
