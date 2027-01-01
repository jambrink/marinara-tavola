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
  // References are sent, so the likeness sentence appears; the head request
  // uses the shared square dimensions and the person negative prompt.
  assert.equal(
    response.body.request.appearance.includes(
      "A reference image of the same person is attached; keep the face and hair consistent with it.",
    ),
    true,
  );
  assert.deepEqual([response.body.request.width, response.body.request.height], [1024, 1024]);
  assert.equal(
    response.body.request.promptOverrides[0].negativePrompt,
    "character sheet, reference sheet, multiple views, turnaround, inset, collage, split panel, second person, text",
  );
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

const reservePerson = (host, campaignId, turnId, personId, extra = {}) =>
  host.invoke("POST", `/campaigns/${campaignId}/art/jobs`, {
    target: { kind: "person", id: personId },
    atTurnId: turnId,
    ...extra,
  });

async function commitReserved(host, campaignId, reserved, image) {
  const { jobId, expectedRevision } = reserved.body;
  const url = `/campaigns/${campaignId}/art/jobs/${jobId}/commit`;
  const committed = await host.invoke("POST", url, commitBody(image, expectedRevision));
  assert.equal(committed.status, 200, JSON.stringify(committed.body));
  return committed;
}

test("figure reservations request the binding shapes, validate the head reference, and commit figure assets", async (t) => {
  const { host, clock, campaignId, turnId, knownNpcId, location, headRequestId } = await seedArtCampaign(t);
  const modelCallsBefore = host.models.calls.length;
  // Invalid framing and reference combinations fail before any reservation is held.
  const person = { kind: "person", id: knownNpcId };
  const ref = "aaaaaaaa-0000-4000-8000-000000000000";
  const invalid = [
    { target: person, atTurnId: turnId, framing: "portrait" },
    { target: person, atTurnId: turnId, framing: "full-body" },
    { target: person, atTurnId: turnId, framing: "full-body", referenceAssetId: "not-a-uuid" },
    { target: person, atTurnId: turnId, referenceAssetId: ref },
    { target: person, atTurnId: turnId, framing: "three-quarter", referenceAssetId: ref },
    { target: targetPlace(location), atTurnId: turnId, framing: "three-quarter" },
  ];
  for (const body of invalid) {
    const response = await host.invoke("POST", `/campaigns/${campaignId}/art/jobs`, body);
    assert.equal(response.status, 400, JSON.stringify(body));
  }
  // One-image mode: a three-quarter request and commit (proves no refused body held a reservation).
  const tqReserve = await reservePerson(host, campaignId, turnId, knownNpcId, { framing: "three-quarter" });
  assert.equal(tqReserve.status, 201, JSON.stringify(tqReserve.body));
  const tqRequest = tqReserve.body.request;
  assert.deepEqual([tqRequest.name, tqRequest.width, tqRequest.height], ["tavola-figure", 768, 1152]);
  const tqCommit = await commitReserved(host, campaignId, tqReserve, PNG_A);
  assert.deepEqual([tqCommit.body.asset.kind, tqCommit.body.asset.framing], ["figure", "three-quarter"]);
  // Two-image mode: the legacy head portrait, then a full-body figure referencing it.
  const headReserve = await reservePerson(host, campaignId, turnId, knownNpcId);
  const head = await commitReserved(host, campaignId, headReserve, PNG_A);
  const headId = head.body.asset.id;
  assert.deepEqual([head.body.asset.kind, "framing" in head.body.asset], ["portrait", false]);
  const fullReserve = await reservePerson(host, campaignId, turnId, knownNpcId, {
    framing: "full-body",
    referenceAssetId: headId,
  });
  assert.equal(fullReserve.status, 201, JSON.stringify(fullReserve.body));
  const fullRequest = fullReserve.body.request;
  assert.deepEqual([fullRequest.height, fullRequest.referenceImages], [1344, [PNG_A.split(",")[1]]]);
  const fullCommit = await commitReserved(host, campaignId, fullReserve, PNG_B);
  assert.deepEqual([fullCommit.body.asset.kind, fullCommit.body.asset.framing], ["figure", "full-body"]);
  const assets = storedArt(host, campaignId).assets;
  assert.deepEqual([assets.length, assets.some((e) => e.id === headId && e.kind === "portrait")], [3, true]);
  // Projection: the newer head portrait is the face; the full-body figure leads the lightbox.
  const view = await host.invoke("GET", `/campaigns/${campaignId}/art?turnId=${turnId}`);
  const portrait = view.body.portraits[knownNpcId];
  assert.equal(portrait.faceFraming, "portrait");
  assert.ok(portrait.urls[0].endsWith(`/art/${headId}`));
  assert.ok(portrait.figureUrls[0].endsWith(`/art/${fullCommit.body.asset.id}`));
  // Reference validation: every invalid head fails clearly before any reservation.
  const placeReserve = await reservePlace(host, campaignId, turnId, location);
  const place = await commitReserved(host, campaignId, placeReserve, PNG_A);
  const playerReserve = await reservePerson(host, campaignId, turnId, "player");
  const playerHead = await commitReserved(host, campaignId, playerReserve, PNG_A);
  const headPath = campaignArtFilePath(campaignId, headId, "image/png");
  const headBytes = Buffer.from(PNG_A.split(",")[1], "base64");
  const pngBBytes = Buffer.from(PNG_B.split(",")[1], "base64");
  const jpegBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x20, 0x00, 0x30]);
  const artBefore = storedArt(host, campaignId);
  const reserveFull = (referenceAssetId, atTurnId = turnId) =>
    reservePerson(host, campaignId, atTurnId, knownNpcId, { framing: "full-body", referenceAssetId });
  const cases = [
    ["ffffffff-ffff-4fff-8fff-ffffffffffff", null, "reference_missing"],
    [place.body.asset.id, null, "reference_kind"],
    [playerHead.body.asset.id, null, "reference_target"],
    [headId, () => host.files.remove(headPath), "reference_unreadable"],
    [headId, () => host.files.write(headPath, new Uint8Array(8)), "reference_signature"],
    [headId, () => host.files.write(headPath, jpegBytes), "reference_signature"],
    [headId, () => host.files.write(headPath, pngBBytes), "reference_dimensions"],
    [headId, () => host.files.write(headPath, new Uint8Array(4 * 1024 * 1024 + 1)), "reference_too_large"],
  ];
  for (const [referenceAssetId, mutate, reason] of cases) {
    if (mutate) await mutate();
    const response = await reserveFull(referenceAssetId);
    assert.equal(response.status, 400, reason);
    assert.equal(response.body.error, ROUTE_ERROR_CODES.invalidInput);
    assert.equal(response.body.reason, reason);
    await host.files.write(headPath, headBytes);
  }
  // No paid call, no durable mutation, and no failure held a reservation.
  assert.equal(host.models.calls.length, modelCallsBefore);
  assert.deepEqual(storedArt(host, campaignId), artBefore);
  clock.now += 200;
  assert.equal((await reserveFull(headId)).status, 201, "no failure held a reservation");
  // Off-chain: a later-Turn head fails from the opening Turn and succeeds on its own chain.
  clock.now += 200; // the uncommitted reserve above holds the campaign until it expires
  const correction = await commitCorrection(host, campaignId, "req-fig-offchain", headRequestId, [
    { kind: "scene", changes: { location: "Lantern Annex" } },
  ]);
  assert.equal(correction.status, "committed", JSON.stringify(correction));
  const lateReserve = await reservePerson(host, campaignId, correction.turnId, knownNpcId);
  const lateHead = await commitReserved(host, campaignId, lateReserve, PNG_A);
  const offChain = await reserveFull(lateHead.body.asset.id, turnId);
  assert.deepEqual([offChain.status, offChain.body.reason], [400, "reference_off_chain"]);
  assert.equal((await reserveFull(lateHead.body.asset.id, correction.turnId)).status, 201);
});
