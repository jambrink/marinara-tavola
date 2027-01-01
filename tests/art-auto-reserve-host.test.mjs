import test from "node:test";
import assert from "node:assert/strict";
import { ART_AUTO_CAPACITY_STOPPED_COPY, ART_AUTO_LIMITS } from "../src/core/art-auto.ts";
import { ART_LIMITS, campaignArtFilePath, placeKeyForLocation } from "../src/core/art.ts";
import { ROUTE_ERROR_CODES as C } from "../src/core/codes.ts";
import { makeTestPngDataUrl } from "../scripts/lib/png-fixture.mjs";
import { commitAct, commitCorrection, createFakeDocuments, fixedUuidSequence } from "./host-kit.mjs";
import { createCampaign, createHost, openCampaign } from "./host-kit.mjs";

const PNG_A = makeTestPngDataUrl(32, 20, [20, 120, 220]);
const PNG_B = makeTestPngDataUrl(40, 24, [220, 80, 30]);
const AT = "2026-12-31T00:00:00.000Z";
const CONN = { "conn-1": {} };
const UUID_A = "aaaaaaaa-0000-4000-8000-";
const UUID_B = "bbbbbbbb-0000-4000-8000-";
const RELOCATE = [{ kind: "scene", changes: { location: "Lantern Annex" } }];
const WALK = { kind: "do", text: "Walk the sibling line." };
const PLAYER_OWNER = { kind: "character", id: "char-player-1" };
const FAILED_STOP = { reason: "generation_failed", at: AT };
const LOST_STOP = { reason: "connection_lost", at: AT };
const INELIGIBLE = C.automaticTargetIneligible;
const artAutoId = (cid) => cid.replace("tavola:campaign:", "tavola:art-auto:");
const camp = (cid, path = "") => `/campaigns/${cid}${path}`;
const jobUrl = (cid, jobId, suffix = "") => `${camp(cid, "/art/jobs")}/${jobId}${suffix}`;
const place = (location) => ({ kind: "place", placeKey: placeKeyForLocation(location) });
const person = (id) => ({ kind: "person", id });
const artOptions = (clock, prefix, extra = {}) => ({
  randomArtUuid: fixedUuidSequence(prefix),
  artClock: () => clock.now,
  artReservationTtlMs: 100,
  ...extra,
});

const reserve = (host, cid, body, mode) =>
  host.invoke("POST", camp(cid, "/art/jobs"), mode ? { ...body, mode } : body);
const autoReserve = (host, cid, body) => reserve(host, cid, body, "automatic");
const getAuto = async (host, cid) => (await host.invoke("GET", camp(cid, "/art-auto"))).body;
const claims = async (host, cid) => (await getAuto(host, cid)).artAuto.claims;

function ok(res, status, fields = {}) {
  assert.equal(res.status, status, JSON.stringify(res.body));
  for (const [key, value] of Object.entries(fields)) assert.deepEqual(res.body[key], value, key);
  return res.body;
}

async function seed(t, campaign = {}, extra = {}) {
  const clock = { now: 1000 };
  const host = await createHost(t, CONN, artOptions(clock, UUID_A, extra));
  const cid = (await createCampaign(host, { imageConnectionId: "image-model-1", ...campaign })).campaign.id;
  const { turnId } = await openCampaign(host, cid);
  const detail = (await host.invoke("GET", camp(cid))).body;
  assert.equal((await getAuto(host, cid)).artAuto.paintAutomatically, true);
  const { headRequestId } = detail.progress;
  const state = detail.headTurn.stateAfter;
  const npcId = state.npcs.find((n) => n.knownToPlayer === true).id;
  return { host, clock, cid, turnId, headRequestId, npcId, location: state.scene.location };
}

async function putAuto(host, cid, fields) {
  const { revision, artAuto } = await getAuto(host, cid);
  const { paintAutomatically, stopped } = artAuto;
  const body = { expectedRevision: revision, paintAutomatically, stopped, ...fields };
  const res = await host.invoke("PUT", camp(cid, "/art-auto"), body);
  ok(res, 200);
  return res.body;
}

async function commit(host, cid, reserved, image = PNG_A) {
  const { jobId, expectedRevision } = reserved.body;
  const res = await host.invoke("POST", jobUrl(cid, jobId, "/commit"), { image, expectedRevision });
  ok(res, 200);
  return res.body;
}

async function patchCampaign(host, cid, fields) {
  const { revision } = (await host.invoke("GET", camp(cid))).body;
  ok(await host.invoke("PATCH", camp(cid), { expectedRevision: revision, ...fields }), 200);
}

async function mutateDoc(host, id, mutate) {
  const record = host.documents.peek(id);
  const input = { ...record, expectedRevision: record.revision, updatedAt: new Date().toISOString() };
  assert.ok(await host.documents.store.update({ ...input, data: mutate(structuredClone(record.data)) }));
}

async function stripAutoDoc(host, cid) {
  const record = host.documents.peek(artAutoId(cid));
  assert.equal(await host.documents.store.remove("tavola", record.id, record.revision), true);
}

async function restart(t, host, prefix) {
  host.cleanup();
  const { documents, files } = host;
  return createHost(t, CONN, artOptions({ now: 5000 }, prefix, { documents, files }));
}

test("automatic reserve claims durably; CAS miss, already-claimed, and manual behave", async (t) => {
  const { host, clock, cid, turnId, location } = await seed(t);
  const body = { target: place(location), atTurnId: turnId };
  host.documents.faults.add({ op: "update", mode: "null", times: 1, when: (i) => i.id === artAutoId(cid) });
  ok(await autoReserve(host, cid, body), 409, { error: C.conflict, jobId: undefined });
  assert.deepEqual(await claims(host, cid), [], "the miss holds no claim");
  ok(await reserve(host, cid, body), 201); // the miss holds no reservation
  clock.now += 200;
  const detailBefore = (await host.invoke("GET", camp(cid))).body;
  const autoBefore = await getAuto(host, cid);
  const first = await autoReserve(host, cid, body);
  ok(first, 201, { mode: "automatic", claim: body });
  const claim = first.body.claim;
  const after = await getAuto(host, cid);
  assert.equal(after.revision, autoBefore.revision + 1, "only the art-auto revision moved");
  assert.deepEqual(after.artAuto.claims, [claim]);
  assert.equal((await host.invoke("GET", camp(cid))).body.revision, detailBefore.revision);
  ok(await autoReserve(host, cid, body), 200, { outcome: "already_claimed", claim, jobId: undefined });
  await commit(host, cid, first);
  ok(await reserve(host, cid, body), 201, { mode: undefined });
  assert.deepEqual(await claims(host, cid), [claim], "no duplicate claim; manual adds none");
});

test("person claims follow the viewed Turn chain; place claims count campaign-wide", async (t) => {
  {
    const { host, clock, cid, turnId, npcId, headRequestId } = await seed(t);
    const claimed = await autoReserve(host, cid, { target: person(npcId), atTurnId: turnId });
    ok(claimed, 201);
    clock.now += 200;
    const correction = await commitCorrection(host, cid, "req-scope-a", headRequestId, RELOCATE);
    const blocked = await autoReserve(host, cid, { target: person(npcId), atTurnId: correction.turnId });
    ok(blocked, 200, { outcome: "already_claimed", claim: claimed.body.claim });
    ok(await autoReserve(host, cid, { target: person("player"), atTurnId: correction.turnId }), 201);
    clock.now += 200;
    ok(await autoReserve(host, cid, { target: person("player"), atTurnId: turnId }), 201);
    assert.equal((await claims(host, cid)).length, 3);
  }
  {
    const { host, clock, cid, turnId, headRequestId, location } = await seed(t);
    const placeClaimed = await autoReserve(host, cid, { target: place(location), atTurnId: turnId });
    ok(placeClaimed, 201);
    clock.now += 200;
    const correction = await commitCorrection(host, cid, "req-scope-b", headRequestId, RELOCATE);
    ok(await autoReserve(host, cid, { target: person("player"), atTurnId: correction.turnId }), 201);
    clock.now += 200;
    const moveHead = (await host.invoke("GET", camp(cid))).body.progress.headRequestId;
    const headBody = { expectedHeadRequestId: moveHead, mode: "branch", turnId };
    ok(await host.invoke("POST", camp(cid, "/head"), headBody), 200);
    const sibling = await commitAct(host, cid, "req-scope-sibling", headRequestId, WALK);
    ok(await autoReserve(host, cid, { target: person("player"), atTurnId: sibling.turnId }), 201);
    clock.now += 200;
    const onSibling = await autoReserve(host, cid, { target: place(location), atTurnId: sibling.turnId });
    ok(onSibling, 200, { outcome: "already_claimed", claim: placeClaimed.body.claim });
  }
});

test("two devices reserving concurrently yield one request and one claim that survives restart", async (t) => {
  const clock = { now: 1000 };
  const documents = createFakeDocuments();
  const makeHost = (prefix) => createHost(t, CONN, artOptions(clock, prefix, { documents }));
  const [hostA, hostB] = await Promise.all([makeHost(UUID_A), makeHost(UUID_B)]);
  const cid = (await createCampaign(hostA, { imageConnectionId: "image-model-1" })).campaign.id;
  const { turnId } = await openCampaign(hostA, cid);
  const state = (await hostA.invoke("GET", camp(cid))).body.headTurn.stateAfter;
  const body = { target: place(state.scene.location), atTurnId: turnId };
  const npcId = state.npcs.find((n) => n.knownToPlayer === true).id;
  const [left, right] = await Promise.all([autoReserve(hostA, cid, body), autoReserve(hostB, cid, body)]);
  const statuses = [left.status, right.status].sort((a, b) => a - b);
  assert.deepEqual(statuses, [200, 201], JSON.stringify([left.body, right.body]));
  const won = left.status === 201 ? left : right;
  ok(left.status === 200 ? left : right, 200, { outcome: "already_claimed", claim: won.body.claim });
  assert.deepEqual(await claims(hostA, cid), [won.body.claim], "exactly one durable claim");
  const restarted = await restart(t, hostA, "cccccccc-0000-4000-8000-");
  assert.deepEqual(await claims(restarted, cid), [won.body.claim], "the claim survives restart");
  ok(await autoReserve(restarted, cid, body), 200, { outcome: "already_claimed" });
  ok(await reserve(restarted, cid, { target: person(npcId), atTurnId: turnId }), 201); // reservations are gone
});

test("disabled, stopped, missing, and malformed states fail closed for automatic only", async (t) => {
  const { host, clock, cid, turnId, location } = await seed(t);
  const body = { target: place(location), atTurnId: turnId };
  await putAuto(host, cid, { paintAutomatically: false });
  ok(await autoReserve(host, cid, body), 409, { error: C.automaticDisabled });
  clock.now += 200;
  await putAuto(host, cid, { paintAutomatically: true, stopped: FAILED_STOP });
  const stoppedRes = await autoReserve(host, cid, body);
  ok(stoppedRes, 409, { error: C.automaticStopped, stopped: FAILED_STOP });
  assert.equal(stoppedRes.body.message, "Automatic painting stopped after a failed painting.");
  assert.deepEqual(await claims(host, cid), []);
  ok(await reserve(host, cid, body), 201); // manual allowed while stopped
  clock.now += 200;
  await stripAutoDoc(host, cid);
  ok(await autoReserve(host, cid, body), 409, { error: C.automaticUnavailable });
  clock.now += 200;
  const badData = { paintAutomatically: "yes", claims: [], stopped: null };
  await host.documents.store.create({ id: artAutoId(cid), packageId: "tavola", data: badData });
  ok(await autoReserve(host, cid, body), 500, { error: C.storedInvalid });
  // The malformed auxiliary document never blocks the story detail, and only
  // automatic painting is unavailable: a manual reserve still succeeds.
  const detail = await host.invoke("GET", camp(cid));
  ok(detail, 200);
  assert.ok(detail.body.headTurn, "the head Turn stays readable");
  ok(await reserve(host, cid, body), 201);
  ok(await reserve(host, cid, { ...body, mode: "auto" }), 400);
  const unknownBody = { target: person("npc:99"), atTurnId: turnId };
  ok(await autoReserve(host, cid, unknownBody), 400, { error: C.invalidInput });
});

test("automatic refuses targets with existing art and linked owners; manual is unchanged", async (t) => {
  {
    const { host, cid, turnId, location, npcId } = await seed(t);
    const placeBody = { target: place(location), atTurnId: turnId };
    const personBody = { target: person(npcId), atTurnId: turnId };
    const manualPlace = await reserve(host, cid, placeBody);
    ok(manualPlace, 201);
    await commit(host, cid, manualPlace);
    ok(await autoReserve(host, cid, placeBody), 409, { error: INELIGIBLE, reason: "has_art" });
    const manualPerson = await reserve(host, cid, personBody);
    ok(manualPerson, 201);
    await commit(host, cid, manualPerson);
    ok(await autoReserve(host, cid, personBody), 409, { reason: "has_art" });
  }
  {
    const { host, cid, turnId, npcId } = await seed(t, { playerOwner: PLAYER_OWNER });
    const playerBody = { target: person("player"), atTurnId: turnId };
    const npcBody = { target: person(npcId), atTurnId: turnId };
    ok(await autoReserve(host, cid, playerBody), 409, { reason: "linked_owner" });
    const npcLink = { kind: "character", id: "char-npc-1" };
    await patchCampaign(host, cid, { npcLinks: { [npcId]: npcLink } });
    ok(await autoReserve(host, cid, npcBody), 409, { reason: "linked_owner" });
  }
});

test("capacity fails closed at 500 claims and at the 200-asset cap with the exact copy", async (t) => {
  {
    const { host, cid, turnId, location } = await seed(t);
    const claimAt = (i) => ({ target: { kind: "place", placeKey: `place ${i}` }, atTurnId: turnId });
    const fullClaims = Array.from({ length: ART_AUTO_LIMITS.claimsMax }, (_, i) => claimAt(i));
    await mutateDoc(host, artAutoId(cid), (data) => ({ ...data, claims: fullClaims }));
    const before = await getAuto(host, cid);
    const body = { target: place(location), atTurnId: turnId };
    const refused = await autoReserve(host, cid, body);
    ok(refused, 409, { error: C.automaticStopped, message: ART_AUTO_CAPACITY_STOPPED_COPY });
    assert.equal(refused.body.stopped.reason, "capacity_reached");
    const after = await getAuto(host, cid);
    assert.deepEqual(after.artAuto.claims, before.artAuto.claims, "no mutation beyond the stop");
    assert.equal(after.artAuto.paintAutomatically, before.artAuto.paintAutomatically);
    assert.equal(after.artAuto.stopped.reason, "capacity_reached");
    ok(await reserve(host, cid, body), 201); // no reservation held
  }
  {
    const { host, cid, turnId, location } = await seed(t);
    const assets = Array.from({ length: ART_LIMITS.assetsMax }, (_, i) => {
      const id = `eeeeeeee-0000-4000-8000-${String(i + 1).padStart(12, "0")}`;
      const base = { kind: "place", mime: "image/png", width: 32, height: 20, sourceTurnId: null };
      return { ...base, id, path: campaignArtFilePath(cid, id, "image/png") };
    });
    await mutateDoc(host, cid, (data) => ({ ...data, art: { assets, assignments: [] } }));
    const body = { target: place(location), atTurnId: turnId };
    const refused = await autoReserve(host, cid, body);
    ok(refused, 409, { error: C.automaticStopped, message: ART_AUTO_CAPACITY_STOPPED_COPY });
    assert.equal(refused.body.stopped.reason, "capacity_reached");
    const auto = await getAuto(host, cid);
    assert.deepEqual(auto.artAuto.claims, [], "no claim appended on capacity refusal");
    assert.equal(auto.artAuto.stopped.reason, "capacity_reached");
    const art = host.documents.peek(cid).data.art;
    assert.deepEqual([art.assets.length, art.assignments.length], [ART_LIMITS.assetsMax, 0]);
    ok(await reserve(host, cid, body), 409, { error: C.conflict, reason: "art_assets_full" });
  }
});

test("the two-image continuation reuses one claim; without the prior claim it fails closed", async (t) => {
  const { host, cid, turnId, npcId } = await seed(t);
  const target = person(npcId);
  const head = await autoReserve(host, cid, { target, atTurnId: turnId });
  ok(head, 201);
  assert.equal((await claims(host, cid)).length, 1);
  const headAssetId = (await commit(host, cid, head)).asset.id;
  const fullBody = { target, atTurnId: turnId, framing: "full-body", referenceAssetId: headAssetId };
  const full = await autoReserve(host, cid, fullBody);
  ok(full, 201, { claim: head.body.claim });
  assert.equal(full.body.request.name, "tavola-figure");
  assert.deepEqual(full.body.request.referenceImages, [PNG_A.split(",")[1]]);
  const fullCommitted = await commit(host, cid, full, PNG_B);
  assert.deepEqual([fullCommitted.asset.kind, fullCommitted.asset.framing], ["figure", "full-body"]);
  const restarted = await restart(t, host, "dddddddd-0000-4000-8000-");
  assert.deepEqual(await claims(restarted, cid), [head.body.claim], "still exactly one claim");
  assert.equal(restarted.documents.peek(cid).data.art.assets.length, 2);
  ok(await autoReserve(restarted, cid, fullBody), 409, { reason: "has_art" });
  const fresh = await seed(t);
  const freshBody = { target: person(fresh.npcId), atTurnId: fresh.turnId };
  const manualHead = await reserve(fresh.host, fresh.cid, freshBody);
  ok(manualHead, 201);
  const manualAssetId = (await commit(fresh.host, fresh.cid, manualHead)).asset.id;
  const continuation = { ...freshBody, framing: "full-body", referenceAssetId: manualAssetId };
  const refused = await autoReserve(fresh.host, fresh.cid, continuation);
  ok(refused, 409, { error: INELIGIBLE, reason: "claim_missing" });
  assert.deepEqual(await claims(fresh.host, fresh.cid), []);
  ok(await reserve(fresh.host, fresh.cid, freshBody), 201); // head kept, no reservation held
});

test("manual commit and a new Image connection clear stopped; automatic commits and no-ops keep it", async (t) => {
  const { host, cid, turnId, location, npcId } = await seed(t);
  const stop = (stopped) => putAuto(host, cid, { stopped });
  const auto = await autoReserve(host, cid, { target: place(location), atTurnId: turnId });
  ok(auto, 201);
  await commit(host, cid, auto);
  await stop(FAILED_STOP);
  const manual = await reserve(host, cid, { target: person(npcId), atTurnId: turnId });
  ok(manual, 201);
  await commit(host, cid, manual, PNG_B);
  let after = await getAuto(host, cid);
  assert.deepEqual([after.artAuto.stopped, after.artAuto.paintAutomatically], [null, true]);
  assert.deepEqual(after.artAuto.claims, [auto.body.claim], "claims preserved");
  const replayBody = { image: PNG_B, expectedRevision: 1 };
  ok(await host.invoke("POST", jobUrl(cid, manual.body.jobId, "/commit"), replayBody), 200, { replay: true });
  assert.equal((await getAuto(host, cid)).revision, after.revision, "replay wrote nothing");
  assert.equal(host.documents.peek(cid).data.art.assets.length, 2, "replay added no art");
  const autoPlayer = await autoReserve(host, cid, { target: person("player"), atTurnId: turnId });
  ok(autoPlayer, 201);
  await stop(FAILED_STOP);
  await commit(host, cid, autoPlayer);
  assert.deepEqual((await getAuto(host, cid)).artAuto.stopped, FAILED_STOP);
  await patchCampaign(host, cid, { imageConnectionId: "image-model-2" });
  after = await getAuto(host, cid);
  assert.deepEqual([after.artAuto.stopped, after.artAuto.claims.length], [null, 2]);
  await stop(LOST_STOP);
  for (const fields of [
    { imageConnectionId: "image-model-2" },
    { imageConnectionId: null },
    { artDirection: "Muted watercolour washes." },
  ]) {
    await patchCampaign(host, cid, fields);
    assert.deepEqual((await getAuto(host, cid)).artAuto.stopped, LOST_STOP, JSON.stringify(fields));
  }
  const toggled = await putAuto(host, cid, { paintAutomatically: false });
  assert.deepEqual(toggled.artAuto.stopped, LOST_STOP);
  const resumed = await putAuto(host, cid, { paintAutomatically: true, stopped: null });
  assert.deepEqual([resumed.artAuto.stopped, resumed.artAuto.claims.length], [null, 2]);
  await patchCampaign(host, cid, { imageConnectionId: "image-model-2" });
  await stripAutoDoc(host, cid);
  const manualPlace = await reserve(host, cid, { target: place(location), atTurnId: turnId });
  ok(manualPlace, 201);
  await commit(host, cid, manualPlace);
  assert.equal(host.documents.peek(cid).data.art.assets.length, 4);
  assert.equal(host.documents.peek(artAutoId(cid)), null, "commit did not initialize the document");
});

test("a busy automatic reserve writes no claim; a failed claim append discards its new reservation", async (t) => {
  const { host, clock, cid, turnId, location } = await seed(t);
  const body = { target: place(location), atTurnId: turnId };
  // A held manual reservation makes the automatic reserve busy with no claim
  // write; after its normal expiry the same target reserves with one claim.
  ok(await reserve(host, cid, body), 201);
  const before = await getAuto(host, cid);
  ok(await autoReserve(host, cid, body), 409, { error: C.busy });
  assert.deepEqual(await getAuto(host, cid), before);
  clock.now += 200;
  const won = await autoReserve(host, cid, body);
  ok(won, 201, { mode: "automatic" });
  assert.deepEqual(await claims(host, cid), [won.body.claim]);
  // A claim CAS failure discards the new unreturned reservation: an immediate
  // manual reserve succeeds instead of hitting the leaked reservation as busy.
  const other = { target: person("player"), atTurnId: turnId };
  clock.now += 200;
  host.documents.faults.add({ op: "update", mode: "null", times: 1, when: (i) => i.id === artAutoId(cid) });
  ok(await autoReserve(host, cid, other), 409, { error: C.conflict });
  assert.deepEqual(await claims(host, cid), [won.body.claim]);
  ok(await reserve(host, cid, other), 201);
});

test("a thrown claim append writes no claim, fails honestly, and discards its new reservation", async (t) => {
  const { host, cid, turnId, location } = await seed(t);
  const body = { target: place(location), atTurnId: turnId };
  // A thrown updateArtAuto (host error) during the claim append is distinct
  // from the CAS-null miss above: no claim is written, the route maps the
  // failure honestly, and the new unreturned reservation is discarded so an
  // immediate manual reserve is not busy.
  host.documents.faults.add({ op: "update", mode: "error", times: 1, when: (i) => i.id === artAutoId(cid) });
  ok(await autoReserve(host, cid, body), 500, { error: C.internal });
  assert.deepEqual(await claims(host, cid), [], "the thrown append wrote no claim");
  // The discarded reservation blocks nothing: an immediate manual reserve wins.
  ok(await reserve(host, cid, body), 201);
});

test("release frees a byte-less automatic reservation immediately; manual and paid rows are refused", async (t) => {
  const { host, clock, cid, turnId, location, npcId } = await seed(t);
  const placeBody = { target: place(location), atTurnId: turnId };
  const npcBody = { target: person(npcId), atTurnId: turnId };

  // A byte-less automatic reservation releases immediately: the next reserve
  // succeeds without waiting for the TTL.
  const auto = await autoReserve(host, cid, placeBody);
  ok(auto, 201, { mode: "automatic" });
  const autoJobId = auto.body.jobId;
  const claimsBefore = await claims(host, cid);
  assert.equal(claimsBefore.length, 1, "the automatic claim was recorded");
  ok(await host.invoke("POST", jobUrl(cid, autoJobId, "/release"), {}), 200, { released: true });
  // Claims are append-only and unchanged by the release.
  assert.deepEqual(await claims(host, cid), claimsBefore, "claims unchanged by release");
  // The slot is free: an immediate manual reserve succeeds (not busy).
  const manual = await reserve(host, cid, { target: person("player"), atTurnId: turnId });
  ok(manual, 201);

  // A manual reservation is refused: the release seam is automatic-only.
  const manualJobId = manual.body.jobId;
  ok(await host.invoke("POST", jobUrl(cid, manualJobId, "/release"), {}), 409, { error: C.conflict });

  // Let the manual reservation expire, then reserve a different automatic
  // target (the place claim from above still matches the place target).
  clock.now += 200;
  const auto2 = await autoReserve(host, cid, npcBody);
  ok(auto2, 201, { mode: "automatic" });
  const auto2JobId = auto2.body.jobId;
  // Commit moves the row past "reserved"; release is then refused.
  const commitRes = await host.invoke("POST", jobUrl(cid, auto2JobId, "/commit"), {
    image: PNG_A,
    expectedRevision: auto2.body.expectedRevision,
  });
  ok(commitRes, 200);
  ok(await host.invoke("POST", jobUrl(cid, auto2JobId, "/release"), {}), 409, { error: C.conflict });

  // An unknown job id is refused honestly.
  ok(await host.invoke("POST", jobUrl(cid, "aaaaaaaa-0000-4000-8000-ffffffffffff", "/release"), {}), 409, {
    error: C.conflict,
  });
});
