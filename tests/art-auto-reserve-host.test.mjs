import test from "node:test";
import assert from "node:assert/strict";
import { ART_AUTO_CAPACITY_STOPPED_COPY, ART_AUTO_LIMITS } from "../src/core/art-auto.ts";
import { ART_LIMITS, campaignArtFilePath, placeKeyForLocation } from "../src/core/art.ts";
import { ROUTE_ERROR_CODES as C } from "../src/core/codes.ts";
import { makeTestPngDataUrl } from "../scripts/lib/png-fixture.mjs";
import { createFakeDocuments } from "./fake-host.mjs";
import {
  commitAct,
  commitCorrection,
  createCampaign,
  createHost,
  fixedUuidSequence,
  openCampaign,
} from "./host-kit.mjs";

const PNG_A = makeTestPngDataUrl(32, 20, [20, 120, 220]);
const PNG_B = makeTestPngDataUrl(40, 24, [220, 80, 30]);
const AT = "2026-12-31T00:00:00.000Z";
const artAutoId = (cid) => cid.replace("tavola:campaign:", "tavola:art-auto:");
const place = (location) => ({ kind: "place", placeKey: placeKeyForLocation(location) });
const person = (id) => ({ kind: "person", id });

async function seed(t, campaign = {}, options = {}) {
  const clock = { now: 1000 };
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
  const created = await createCampaign(host, { imageConnectionId: "image-model-1", ...campaign });
  const cid = created.campaign.id;
  const opened = await openCampaign(host, cid);
  const detail = await host.invoke("GET", `/campaigns/${cid}`);
  const auto = await host.invoke("GET", `/campaigns/${cid}/art-auto`);
  assert.equal(auto.body.artAuto.paintAutomatically, true);
  const npcs = detail.body.headTurn.stateAfter.npcs;
  return {
    host,
    clock,
    cid,
    turnId: opened.turnId,
    headRequestId: detail.body.progress.headRequestId,
    npcId: npcs.find((n) => n.knownToPlayer === true).id,
    location: detail.body.headTurn.stateAfter.scene.location,
  };
}

const reserve = (host, cid, body, mode) =>
  host.invoke("POST", `/campaigns/${cid}/art/jobs`, mode ? { ...body, mode } : body);
const autoReserve = (host, cid, body) => reserve(host, cid, body, "automatic");
const getAuto = async (host, cid) => (await host.invoke("GET", `/campaigns/${cid}/art-auto`)).body;

async function putAuto(host, cid, fields) {
  const cur = await getAuto(host, cid);
  const res = await host.invoke("PUT", `/campaigns/${cid}/art-auto`, {
    expectedRevision: cur.revision,
    paintAutomatically: cur.artAuto.paintAutomatically,
    stopped: cur.artAuto.stopped,
    ...fields,
  });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return res.body;
}

async function commit(host, cid, reserved, image = PNG_A) {
  const res = await host.invoke("POST", `/campaigns/${cid}/art/jobs/${reserved.body.jobId}/commit`, {
    image,
    expectedRevision: reserved.body.expectedRevision,
  });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  return res.body;
}

async function seedAutoDoc(host, cid, mutate) {
  const record = host.documents.peek(artAutoId(cid));
  const updated = await host.documents.store.update({
    id: record.id,
    packageId: "tavola",
    expectedRevision: record.revision,
    name: record.name,
    description: record.description,
    data: mutate(structuredClone(record.data)),
    updatedAt: new Date().toISOString(),
  });
  assert.ok(updated);
}

async function stripAutoDoc(host, cid) {
  const record = host.documents.peek(artAutoId(cid));
  assert.equal(await host.documents.store.remove("tavola", record.id, record.revision), true);
}

async function restart(t, host, prefix) {
  host.cleanup();
  return createHost(
    t,
    { "conn-1": {} },
    {
      documents: host.documents,
      files: host.files,
      randomArtUuid: fixedUuidSequence(prefix),
      artClock: () => 5000,
      artReservationTtlMs: 100,
    },
  );
}

test("automatic reserve claims durably; already-claimed and claim CAS miss fail closed", async (t) => {
  const { host, clock, cid, turnId, location } = await seed(t);
  const body = { target: place(location), atTurnId: turnId };
  // A claim CAS miss returns no request and holds no reservation.
  host.documents.faults.add({
    op: "update",
    mode: "null",
    times: 1,
    when: (input) => input.id === artAutoId(cid),
  });
  const missed = await autoReserve(host, cid, body);
  assert.equal(missed.status, 409, JSON.stringify(missed.body));
  assert.equal(missed.body.error, C.conflict);
  assert.equal(missed.body.jobId, undefined, "no unclaimed request");
  assert.equal((await getAuto(host, cid)).artAuto.claims.length, 0);
  assert.equal((await reserve(host, cid, body)).status, 201, "no reservation held by the miss");
  clock.now += 200;
  // The initial claim is durable under its own revision; the campaign never moves.
  const detailBefore = await host.invoke("GET", `/campaigns/${cid}`);
  const autoBefore = await getAuto(host, cid);
  const first = await autoReserve(host, cid, body);
  assert.equal(first.status, 201, JSON.stringify(first.body));
  assert.equal(first.body.mode, "automatic");
  assert.deepEqual(first.body.claim, { target: body.target, atTurnId: turnId });
  const after = await getAuto(host, cid);
  assert.equal(after.revision, autoBefore.revision + 1, "only the art-auto revision moved");
  assert.deepEqual(after.artAuto.claims, [first.body.claim]);
  const detailAfter = await host.invoke("GET", `/campaigns/${cid}`);
  assert.equal(detailAfter.body.revision, detailBefore.body.revision);
  // Already claimed: explicit outcome, no new reservation (a held one would answer busy).
  const second = await autoReserve(host, cid, body);
  assert.equal(second.status, 200, JSON.stringify(second.body));
  assert.equal(second.body.outcome, "already_claimed");
  assert.deepEqual(second.body.claim, first.body.claim);
  assert.equal(second.body.jobId, undefined);
  assert.equal((await getAuto(host, cid)).artAuto.claims.length, 1);
  // Manual Paint ignores claims and keeps its exact response shape.
  await commit(host, cid, first);
  const manual = await reserve(host, cid, body);
  assert.equal(manual.status, 201, JSON.stringify(manual.body));
  assert.equal(manual.body.mode, undefined);
  assert.equal((await getAuto(host, cid)).artAuto.claims.length, 1, "manual adds no claim");
});

test("person claims follow the viewed Turn chain; place claims count campaign-wide", async (t) => {
  // An ancestor claim blocks the descendant; a descendant claim does not block the ancestor.
  {
    const { host, clock, cid, turnId, npcId, headRequestId } = await seed(t);
    const claimed = await autoReserve(host, cid, { target: person(npcId), atTurnId: turnId });
    assert.equal(claimed.status, 201);
    clock.now += 200;
    const correction = await commitCorrection(host, cid, "req-scope-a", headRequestId, [
      { kind: "scene", changes: { location: "Lantern Annex" } },
    ]);
    assert.equal(correction.status, "committed", JSON.stringify(correction));
    const blocked = await autoReserve(host, cid, {
      target: person(npcId),
      atTurnId: correction.turnId,
    });
    assert.equal(blocked.status, 200, JSON.stringify(blocked.body));
    assert.equal(blocked.body.outcome, "already_claimed");
    assert.deepEqual(blocked.body.claim, claimed.body.claim);
    const later = await autoReserve(host, cid, {
      target: person("player"),
      atTurnId: correction.turnId,
    });
    assert.equal(later.status, 201, JSON.stringify(later.body));
    clock.now += 200;
    const earlier = await autoReserve(host, cid, { target: person("player"), atTurnId: turnId });
    assert.equal(earlier.status, 201, JSON.stringify(earlier.body));
    assert.equal((await getAuto(host, cid)).artAuto.claims.length, 3);
  }
  // A sibling-line person claim does not block; a place claim counts campaign-wide across lines.
  {
    const { host, clock, cid, turnId, headRequestId, location } = await seed(t);
    const placeClaimed = await autoReserve(host, cid, { target: place(location), atTurnId: turnId });
    assert.equal(placeClaimed.status, 201);
    clock.now += 200;
    const correction = await commitCorrection(host, cid, "req-scope-b", headRequestId, [
      { kind: "scene", changes: { location: "Lantern Annex" } },
    ]);
    assert.equal(correction.status, "committed", JSON.stringify(correction));
    const claimed = await autoReserve(host, cid, {
      target: person("player"),
      atTurnId: correction.turnId,
    });
    assert.equal(claimed.status, 201, JSON.stringify(claimed.body));
    clock.now += 200;
    const beforeMove = await host.invoke("GET", `/campaigns/${cid}`);
    const moved = await host.invoke("POST", `/campaigns/${cid}/head`, {
      expectedHeadRequestId: beforeMove.body.progress.headRequestId,
      mode: "branch",
      turnId,
    });
    assert.equal(moved.status, 200, JSON.stringify(moved.body));
    const sibling = await commitAct(host, cid, "req-scope-sibling", headRequestId, {
      kind: "do",
      text: "Walk the sibling line.",
    });
    const onSibling = await autoReserve(host, cid, {
      target: person("player"),
      atTurnId: sibling.turnId,
    });
    assert.equal(onSibling.status, 201, JSON.stringify(onSibling.body));
    clock.now += 200;
    const placeOnSibling = await autoReserve(host, cid, {
      target: place(location),
      atTurnId: sibling.turnId,
    });
    assert.equal(placeOnSibling.status, 200, JSON.stringify(placeOnSibling.body));
    assert.equal(placeOnSibling.body.outcome, "already_claimed");
    assert.deepEqual(placeOnSibling.body.claim, placeClaimed.body.claim);
  }
});

test("two devices reserving concurrently yield one request and one claim that survives restart", async (t) => {
  const clock = { now: 1000 };
  const documents = createFakeDocuments();
  const hosts = [];
  for (const prefix of ["aaaaaaaa-0000-4000-8000-", "bbbbbbbb-0000-4000-8000-"]) {
    hosts.push(
      await createHost(
        t,
        { "conn-1": {} },
        {
          documents,
          randomArtUuid: fixedUuidSequence(prefix),
          artClock: () => clock.now,
          artReservationTtlMs: 100,
        },
      ),
    );
  }
  const [hostA, hostB] = hosts;
  const created = await createCampaign(hostA, { imageConnectionId: "image-model-1" });
  const cid = created.campaign.id;
  const opened = await openCampaign(hostA, cid);
  const detail = await hostA.invoke("GET", `/campaigns/${cid}`);
  const body = {
    target: place(detail.body.headTurn.stateAfter.scene.location),
    atTurnId: opened.turnId,
  };
  const npcId = detail.body.headTurn.stateAfter.npcs.find((n) => n.knownToPlayer === true).id;
  const [left, right] = await Promise.all([autoReserve(hostA, cid, body), autoReserve(hostB, cid, body)]);
  const statuses = [left.status, right.status].sort((a, b) => a - b);
  assert.deepEqual(statuses, [200, 201], JSON.stringify([left.body, right.body]));
  const won = left.status === 201 ? left : right;
  const skipped = left.status === 200 ? left : right;
  assert.equal(skipped.body.outcome, "already_claimed");
  assert.deepEqual(skipped.body.claim, won.body.claim);
  const auto = await getAuto(hostA, cid);
  assert.equal(auto.artAuto.claims.length, 1, "exactly one durable claim");
  assert.deepEqual(auto.artAuto.claims[0], won.body.claim);
  // A restart drops the in-memory reservations but keeps the durable claim.
  const restarted = await restart(t, hostA, "cccccccc-0000-4000-8000-");
  assert.deepEqual((await getAuto(restarted, cid)).artAuto.claims, [won.body.claim]);
  const again = await autoReserve(restarted, cid, body);
  assert.equal(again.status, 200, JSON.stringify(again.body));
  assert.equal(again.body.outcome, "already_claimed");
  const manual = await reserve(restarted, cid, { target: person(npcId), atTurnId: opened.turnId });
  assert.equal(manual.status, 201, "the old in-memory reservations are gone");
});

test("disabled, stopped, missing, and malformed states fail closed for automatic only", async (t) => {
  const { host, clock, cid, turnId, location } = await seed(t);
  const body = { target: place(location), atTurnId: turnId };
  await putAuto(host, cid, { paintAutomatically: false });
  const disabled = await autoReserve(host, cid, body);
  assert.equal(disabled.status, 409);
  assert.equal(disabled.body.error, C.automaticDisabled);
  clock.now += 200;
  await putAuto(host, cid, {
    paintAutomatically: true,
    stopped: { reason: "generation_failed", at: AT },
  });
  const stopped = await autoReserve(host, cid, body);
  assert.equal(stopped.status, 409);
  assert.equal(stopped.body.error, C.automaticStopped);
  assert.deepEqual(stopped.body.stopped, { reason: "generation_failed", at: AT });
  assert.equal(stopped.body.message, "Automatic painting stopped after a failed painting.");
  assert.equal((await getAuto(host, cid)).artAuto.claims.length, 0);
  assert.equal((await reserve(host, cid, body)).status, 201, "manual allowed while stopped");
  clock.now += 200;
  await stripAutoDoc(host, cid);
  const missing = await autoReserve(host, cid, body);
  assert.equal(missing.status, 409);
  assert.equal(missing.body.error, C.automaticUnavailable);
  clock.now += 200;
  const now = new Date().toISOString();
  await host.documents.store.create({
    id: artAutoId(cid),
    packageId: "tavola",
    kind: "tavola-art-auto",
    name: "Automatic painting",
    description: "",
    data: { paintAutomatically: "yes", claims: [], stopped: null },
    createdAt: now,
    updatedAt: now,
  });
  const malformed = await autoReserve(host, cid, body);
  assert.equal(malformed.status, 500);
  assert.equal(malformed.body.error, C.storedInvalid);
  assert.equal((await reserve(host, cid, { ...body, mode: "auto" })).status, 400);
  const unintroduced = await autoReserve(host, cid, { target: person("npc:99"), atTurnId: turnId });
  assert.equal(unintroduced.status, 400);
  assert.equal(unintroduced.body.error, C.invalidInput);
});

test("automatic refuses targets with existing art and linked owners; manual is unchanged", async (t) => {
  // Existing place and person art refuse automatic reserves.
  {
    const { host, cid, turnId, location, npcId } = await seed(t);
    const manualPlace = await reserve(host, cid, { target: place(location), atTurnId: turnId });
    assert.equal(manualPlace.status, 201);
    await commit(host, cid, manualPlace);
    const placeRefused = await autoReserve(host, cid, { target: place(location), atTurnId: turnId });
    assert.equal(placeRefused.status, 409);
    assert.equal(placeRefused.body.error, C.automaticTargetIneligible);
    assert.equal(placeRefused.body.reason, "has_art");
    const manualPerson = await reserve(host, cid, { target: person(npcId), atTurnId: turnId });
    assert.equal(manualPerson.status, 201);
    await commit(host, cid, manualPerson);
    const personRefused = await autoReserve(host, cid, { target: person(npcId), atTurnId: turnId });
    assert.equal(personRefused.status, 409);
    assert.equal(personRefused.body.reason, "has_art");
  }
  // Linked player and NPC owners are never automatic, even with no displayable image.
  {
    const { host, cid, turnId, npcId } = await seed(t, {
      playerOwner: { kind: "character", id: "char-player-1" },
    });
    const playerRefused = await autoReserve(host, cid, { target: person("player"), atTurnId: turnId });
    assert.equal(playerRefused.status, 409);
    assert.equal(playerRefused.body.reason, "linked_owner");
    const detail = await host.invoke("GET", `/campaigns/${cid}`);
    const patched = await host.invoke("PATCH", `/campaigns/${cid}`, {
      expectedRevision: detail.body.revision,
      npcLinks: { [npcId]: { kind: "character", id: "char-npc-1" } },
    });
    assert.equal(patched.status, 200, JSON.stringify(patched.body));
    const npcRefused = await autoReserve(host, cid, { target: person(npcId), atTurnId: turnId });
    assert.equal(npcRefused.status, 409);
    assert.equal(npcRefused.body.reason, "linked_owner");
  }
});

test("capacity fails closed at 500 claims and at the 200-asset cap with the exact copy", async (t) => {
  // 500 claims: the stop is recorded, nothing else mutates, no reservation is held.
  {
    const { host, cid, turnId, location } = await seed(t);
    await seedAutoDoc(host, cid, (data) => ({
      ...data,
      claims: Array.from({ length: ART_AUTO_LIMITS.claimsMax }, (_, index) => ({
        target: { kind: "place", placeKey: `place ${index}` },
        atTurnId: turnId,
      })),
    }));
    const before = await getAuto(host, cid);
    const body = { target: place(location), atTurnId: turnId };
    const refused = await autoReserve(host, cid, body);
    assert.equal(refused.status, 409, JSON.stringify(refused.body));
    assert.equal(refused.body.error, C.automaticStopped);
    assert.equal(refused.body.message, ART_AUTO_CAPACITY_STOPPED_COPY);
    assert.equal(refused.body.stopped.reason, "capacity_reached");
    const after = await getAuto(host, cid);
    assert.deepEqual(after.artAuto.claims, before.artAuto.claims, "no mutation beyond stopped");
    assert.equal(after.artAuto.paintAutomatically, before.artAuto.paintAutomatically);
    assert.equal(after.artAuto.stopped.reason, "capacity_reached");
    assert.equal((await reserve(host, cid, body)).status, 201, "no reservation held");
  }
  // 200 assets: the prospective asset refuses, existing art is preserved, manual keeps its error.
  {
    const { host, cid, turnId, location } = await seed(t);
    const record = host.documents.peek(cid);
    const assets = Array.from({ length: ART_LIMITS.assetsMax }, (_, index) => {
      const id = `eeeeeeee-0000-4000-8000-${String(index + 1).padStart(12, "0")}`;
      return {
        id,
        kind: "place",
        path: campaignArtFilePath(cid, id, "image/png"),
        mime: "image/png",
        width: 32,
        height: 20,
        sourceTurnId: null,
      };
    });
    const updated = await host.documents.store.update({
      id: cid,
      packageId: "tavola",
      expectedRevision: record.revision,
      name: record.name,
      description: record.description,
      data: { ...record.data, art: { assets, assignments: [] } },
      updatedAt: new Date().toISOString(),
    });
    assert.ok(updated, "seeded 200 assets");
    const body = { target: place(location), atTurnId: turnId };
    const refused = await autoReserve(host, cid, body);
    assert.equal(refused.status, 409, JSON.stringify(refused.body));
    assert.equal(refused.body.error, C.automaticStopped);
    assert.equal(refused.body.message, ART_AUTO_CAPACITY_STOPPED_COPY);
    assert.equal(refused.body.stopped.reason, "capacity_reached");
    const auto = await getAuto(host, cid);
    assert.equal(auto.artAuto.claims.length, 0, "no claim appended on capacity refusal");
    assert.equal(auto.artAuto.stopped.reason, "capacity_reached");
    const art = host.documents.peek(cid).data.art;
    assert.equal(art.assets.length, ART_LIMITS.assetsMax, "existing art preserved");
    assert.equal(art.assignments.length, 0);
    const manual = await reserve(host, cid, body);
    assert.equal(manual.status, 409);
    assert.equal(manual.body.error, C.conflict);
    assert.equal(manual.body.reason, "art_assets_full", "manual keeps its existing capacity error");
  }
});

test("the two-image continuation reuses one claim; without the prior claim it fails closed", async (t) => {
  const { host, cid, turnId, npcId } = await seed(t);
  const target = person(npcId);
  const head = await autoReserve(host, cid, { target, atTurnId: turnId });
  assert.equal(head.status, 201, JSON.stringify(head.body));
  assert.equal((await getAuto(host, cid)).artAuto.claims.length, 1);
  const headCommitted = await commit(host, cid, head);
  const fullBody = {
    target,
    atTurnId: turnId,
    framing: "full-body",
    referenceAssetId: headCommitted.asset.id,
  };
  const full = await autoReserve(host, cid, fullBody);
  assert.equal(full.status, 201, JSON.stringify(full.body));
  assert.deepEqual(full.body.claim, head.body.claim, "the one existing claim is reused");
  assert.equal((await getAuto(host, cid)).artAuto.claims.length, 1, "no duplicate claim");
  assert.equal(full.body.request.name, "tavola-figure");
  assert.deepEqual(full.body.request.referenceImages, [PNG_A.split(",")[1]]);
  const fullCommitted = await commit(host, cid, full, PNG_B);
  assert.deepEqual([fullCommitted.asset.kind, fullCommitted.asset.framing], ["figure", "full-body"]);
  // The claim and the art survive a restart after commit; a repeat continuation fails closed.
  const restarted = await restart(t, host, "dddddddd-0000-4000-8000-");
  assert.deepEqual((await getAuto(restarted, cid)).artAuto.claims, [head.body.claim]);
  assert.equal(restarted.documents.peek(cid).data.art.assets.length, 2);
  const repeat = await autoReserve(restarted, cid, fullBody);
  assert.equal(repeat.status, 409, JSON.stringify(repeat.body));
  assert.equal(repeat.body.reason, "has_art", "a repeat continuation fails closed");
  // A manually painted head carries no claim, so the continuation refuses and keeps the head.
  const fresh = await seed(t);
  const freshTarget = person(fresh.npcId);
  const manualHead = await reserve(fresh.host, fresh.cid, {
    target: freshTarget,
    atTurnId: fresh.turnId,
  });
  assert.equal(manualHead.status, 201);
  const manualCommitted = await commit(fresh.host, fresh.cid, manualHead);
  const refused = await autoReserve(fresh.host, fresh.cid, {
    target: freshTarget,
    atTurnId: fresh.turnId,
    framing: "full-body",
    referenceAssetId: manualCommitted.asset.id,
  });
  assert.equal(refused.status, 409, JSON.stringify(refused.body));
  assert.equal(refused.body.error, C.automaticTargetIneligible);
  assert.equal(refused.body.reason, "claim_missing");
  assert.equal((await getAuto(fresh.host, fresh.cid)).artAuto.claims.length, 0);
  const manualAgain = await reserve(fresh.host, fresh.cid, {
    target: freshTarget,
    atTurnId: fresh.turnId,
  });
  assert.equal(manualAgain.status, 201, "head kept, no reservation held by the refusal");
});

test("manual commit and a new Image connection clear stopped; automatic commits and no-ops keep it", async (t) => {
  const { host, cid, turnId, location, npcId } = await seed(t);
  const patch = async (fields) => {
    const detail = await host.invoke("GET", `/campaigns/${cid}`);
    const res = await host.invoke("PATCH", `/campaigns/${cid}`, {
      expectedRevision: detail.body.revision,
      ...fields,
    });
    assert.equal(res.status, 200, JSON.stringify(res.body));
  };
  const auto = await autoReserve(host, cid, { target: place(location), atTurnId: turnId });
  assert.equal(auto.status, 201);
  await commit(host, cid, auto);
  // A successful manual commit clears a valid stop, preserving claims and enabled state.
  await putAuto(host, cid, { stopped: { reason: "generation_failed", at: AT } });
  const manual = await reserve(host, cid, { target: person(npcId), atTurnId: turnId });
  assert.equal(manual.status, 201);
  await commit(host, cid, manual, PNG_B);
  let after = await getAuto(host, cid);
  assert.equal(after.artAuto.stopped, null, "manual commit cleared the stop");
  assert.equal(after.artAuto.paintAutomatically, true);
  assert.deepEqual(after.artAuto.claims, [auto.body.claim], "claims preserved");
  // Same-job replay duplicates no writes.
  const revisionAfterClear = after.revision;
  const replay = await host.invoke("POST", `/campaigns/${cid}/art/jobs/${manual.body.jobId}/commit`, {
    image: PNG_B,
    expectedRevision: 1,
  });
  assert.equal(replay.status, 200);
  assert.equal(replay.body.replay, true);
  assert.equal((await getAuto(host, cid)).revision, revisionAfterClear, "replay wrote nothing");
  assert.equal(host.documents.peek(cid).data.art.assets.length, 2, "replay added no art");
  // An automatic commit never uses the manual-recovery rule.
  const autoPlayer = await autoReserve(host, cid, { target: person("player"), atTurnId: turnId });
  assert.equal(autoPlayer.status, 201);
  await putAuto(host, cid, { stopped: { reason: "generation_failed", at: AT } });
  await commit(host, cid, autoPlayer);
  after = await getAuto(host, cid);
  assert.deepEqual(after.artAuto.stopped, { reason: "generation_failed", at: AT });
  // A different non-null Image connection clears the stop; no-ops preserve it.
  await patch({ imageConnectionId: "image-model-2" });
  after = await getAuto(host, cid);
  assert.equal(after.artAuto.stopped, null, "a different non-null connection cleared the stop");
  assert.equal(after.artAuto.claims.length, 2, "claims preserved");
  await putAuto(host, cid, { stopped: { reason: "connection_lost", at: AT } });
  await patch({ imageConnectionId: "image-model-2" });
  assert.deepEqual((await getAuto(host, cid)).artAuto.stopped, { reason: "connection_lost", at: AT });
  await patch({ imageConnectionId: null });
  assert.deepEqual((await getAuto(host, cid)).artAuto.stopped, { reason: "connection_lost", at: AT });
  await patch({ artDirection: "Muted watercolour washes." });
  assert.deepEqual((await getAuto(host, cid)).artAuto.stopped, { reason: "connection_lost", at: AT });
  // Toggling the switch alone keeps the stop; Resume is an explicit stopped:null.
  const toggled = await putAuto(host, cid, { paintAutomatically: false });
  assert.deepEqual(toggled.artAuto.stopped, { reason: "connection_lost", at: AT });
  const resumed = await putAuto(host, cid, { paintAutomatically: true, stopped: null });
  assert.equal(resumed.artAuto.stopped, null);
  assert.equal(resumed.artAuto.claims.length, 2, "claims preserved through PUT");
  // Restore a connection (the null patch above cleared it) before the manual commit.
  await patch({ imageConnectionId: "image-model-2" });
  // A missing document never blocks a manual commit and is not re-initialized by it.
  await stripAutoDoc(host, cid);
  const manualPlace = await reserve(host, cid, { target: place(location), atTurnId: turnId });
  assert.equal(manualPlace.status, 201);
  await commit(host, cid, manualPlace);
  assert.equal(host.documents.peek(cid).data.art.assets.length, 4);
  assert.equal(host.documents.peek(artAutoId(cid)), null, "commit did not initialize the document");
});
