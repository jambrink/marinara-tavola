import test from "node:test";
import assert from "node:assert/strict";

import {
  AUTO_CONTROLLER_COPY,
  AutomaticPaintController,
  AutomaticTargetSkip,
  autoTargetKey,
  classifyAutoReserveFailure,
} from "../src/client/art/auto-controller.ts";
import { AUTO_COPY } from "../src/client/art/auto-plan.ts";
import { HEAD_SAVED_FULL_BODY_FAILED_COPY } from "../src/client/art/person-paint-run.ts";
import { ART_AUTO_CAPACITY_STOPPED_COPY } from "../src/core/art-auto.ts";

// Deterministic controller tests: every dep is a fake, the clock and the
// heartbeat timers are manual, and deferred promises hold paid work exactly
// where a test needs it. No browser, no network, no Engine.

const TURN_ID = "tavola:turn:00000000-0000-4000-8000-000000000002";
const OTHER_TURN_ID = "tavola:turn:00000000-0000-4000-8000-000000000099";
const AT = "2026-12-31T00:00:00.000Z";
const EXPIRES_MS = 60_000;

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function waitFor(condition, rounds = 200) {
  for (let index = 0; index < rounds; index += 1) {
    if (condition()) return;
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.ok(condition(), "condition was not met in time");
}

// --- Fixtures ---------------------------------------------------------------

const npc = (id, known = true) => ({ id, name: `Person ${id}`, knownToPlayer: known, status: "active" });
const portrait = (urls, figureUrls = []) => ({ urls, source: "assignment", faceFraming: null, figureUrls });

function headTurn(over = {}) {
  return {
    id: TURN_ID,
    stateAfter: {
      scene: { location: "River Dock", presentIds: ["npc:1"], time: { day: 1, part: "morning" } },
      npcs: [{ id: "npc:1", name: "Maren Ost", knownToPlayer: true, status: "active" }],
      ...over.stateAfter,
    },
    ...over,
  };
}

function artView(over = {}) {
  return { turnId: TURN_ID, placeKey: "river dock", place: null, portraits: {}, ...over };
}

// Context variants: which targets the planner binds.
function onlyPlaceArt() {
  return artView({ portraits: { player: portrait(["u"]), "npc:1": portrait(["u"]) } });
}
function onlyNpcArt() {
  return artView({ place: { url: "/art/place" }, portraits: { player: portrait(["u"]) } });
}

function makeJob(n, assetKind) {
  return {
    jobId: `job-${n}`,
    assetId: `asset-${n}`,
    expectedRevision: 1,
    request: {
      connectionId: "image-1",
      name: "tavola-scene",
      appearance: "p",
      purpose: "background",
      promptOverrides: [{ id: "background:tavola-scene", prompt: `prompt-${n}`, negativePrompt: "neg" }],
    },
    expectedPrompt: `prompt-${n}`,
    heartbeatAfterMs: 30_000,
    expiresAt: new Date(EXPIRES_MS).toISOString(),
    assetKind,
  };
}

function assetKindFor(target, options) {
  if (target.kind === "place") return "place";
  if (options.framing === "full-body") return "figure";
  if (options.framing === "three-quarter") return "figure";
  return "portrait";
}

// --- Rig ---------------------------------------------------------------------

function makeRig(script = {}) {
  const calls = {
    reserveAuto: [],
    reserveManual: [],
    heartbeat: [],
    preview: [],
    generate: [],
    commit: [],
    putArtAuto: [],
    refresh: [],
  };
  const timers = new Map();
  let timerHandle = 0;
  let jobCounter = 0;
  let active = 0;
  let maxActive = 0;
  let clockMs = 0;

  const rig = {
    calls,
    timers,
    maxActive: () => maxActive,
    timerCount: () => timers.size,
    beatAll: () => {
      for (const callback of [...timers.values()]) callback();
    },
    advance: (ms) => {
      clockMs += ms;
    },
    failHeartbeat: false,
    server: {
      campaignRevision: 1,
      campaign: { playerOwner: null, npcLinks: {}, imageConnectionId: "image-1" },
      artView: artView(),
      artAuto: { artAuto: { paintAutomatically: true, claims: [], stopped: null }, revision: 1 },
    },
    live: {
      headTurn: headTurn(),
      lookArtShown: true,
      engineCompatible: true,
      portraitMode: { status: "ready", mode: "one" },
      paintDialogOpen: false,
      isLivePlayPage: true,
      reviewBeforeSend: false,
    },
    buildContext() {
      return {
        campaignId: "camp-1",
        campaignRevision: rig.server.campaignRevision,
        headTurn: rig.live.headTurn,
        artView: rig.server.artView,
        campaign: rig.server.campaign,
        artAuto: rig.server.artAuto,
        lookArtShown: rig.live.lookArtShown,
        engineCompatible: rig.live.engineCompatible,
        portraitMode: rig.live.portraitMode,
        paintDialogOpen: rig.live.paintDialogOpen,
        isLivePlayPage: rig.live.isLivePlayPage,
        reviewBeforeSend: rig.live.reviewBeforeSend,
      };
    },
    push(over = {}) {
      Object.assign(rig.live, over);
      rig.controller.updateContext(rig.buildContext());
    },
  };

  rig.deps = {
    reserveAutomatic: async (target, atTurnId, options) => {
      calls.reserveAuto.push({ target, atTurnId, options });
      if (script.reserveAutoError) throw script.reserveAutoError;
      if (script.alreadyClaimed) return { outcome: "already_claimed", claim: { target, atTurnId } };
      jobCounter += 1;
      const job = makeJob(jobCounter, assetKindFor(target, options));
      return { outcome: "reserved", job, claim: { target, atTurnId } };
    },
    reserveManual: async (target, atTurnId, options) => {
      calls.reserveManual.push({ target, atTurnId, options });
      jobCounter += 1;
      return makeJob(jobCounter, assetKindFor(target, options));
    },
    heartbeat: async (job) => {
      calls.heartbeat.push(job.jobId);
      if (rig.failHeartbeat) throw new Error("heartbeat failed");
    },
    preview: async (job) => {
      calls.preview.push(job.jobId);
      if (script.previewError) throw script.previewError;
      return { prompt: "stock preview" };
    },
    generate: async (job) => {
      calls.generate.push(job.jobId);
      active += 1;
      maxActive = Math.max(maxActive, active);
      try {
        if (script.generateFailsAt === calls.generate.length) throw new Error("generation failed");
        if (script.generateDeferred) return await script.generateDeferred.promise;
        return { image: `data:image/png;base64,${job.jobId}`, prompt: job.expectedPrompt };
      } finally {
        active -= 1;
      }
    },
    commitAtRevision: async (job, image, revision) => {
      calls.commit.push({ jobId: job.jobId, image, revision });
      if (script.commitConflictsOnce && calls.commit.length === 1) {
        throw { mapped: { kind: "conflict", currentRevision: 9, message: "conflict" } };
      }
      if (script.commitFailsAt === calls.commit.length) throw new Error("commit failed");
      return {
        asset: { id: job.assetId, kind: job.assetKind, url: `/art/${job.assetId}` },
        revision,
      };
    },
    putArtAuto: async (input) => {
      calls.putArtAuto.push(input);
      if (script.putArtAutoError) throw script.putArtAutoError;
      const current = rig.server.artAuto;
      const next = {
        artAuto: {
          paintAutomatically: input.paintAutomatically,
          claims: current.artAuto.claims,
          stopped: input.stopped,
        },
        revision: current.revision + 1,
      };
      rig.server.artAuto = next;
      return next;
    },
    refresh: async (headTurnId) => {
      calls.refresh.push(headTurnId);
      if (script.refreshError) throw script.refreshError;
      return {
        campaignRevision: rig.server.campaignRevision,
        campaign: rig.server.campaign,
        artView: rig.server.artView,
        artAuto: rig.server.artAuto,
      };
    },
    now: () => new Date(clockMs).toISOString(),
    nowMs: () => clockMs,
    setInterval: (callback) => {
      timerHandle += 1;
      timers.set(timerHandle, callback);
      return timerHandle;
    },
    clearInterval: (handle) => {
      timers.delete(handle);
    },
  };

  rig.controller = new AutomaticPaintController(rig.deps);
  return rig;
}

// --- Tests -------------------------------------------------------------------

test("classifyAutoReserveFailure maps every structural signal", () => {
  const mapped = (code, kind = "request") => ({ mapped: { code, kind, message: "m" } });
  assert.deepEqual(classifyAutoReserveFailure(new AutomaticTargetSkip("already_claimed")), {
    kind: "skip",
    reason: "already_claimed",
  });
  assert.deepEqual(classifyAutoReserveFailure(mapped("automatic_target_ineligible")), {
    kind: "skip",
    reason: "ineligible",
  });
  assert.deepEqual(classifyAutoReserveFailure(mapped("automatic_stopped")), { kind: "adopt_stopped" });
  assert.deepEqual(classifyAutoReserveFailure(mapped("automatic_disabled")), { kind: "gate_closed" });
  assert.deepEqual(classifyAutoReserveFailure(mapped("automatic_unavailable")), { kind: "gate_closed" });
  assert.deepEqual(classifyAutoReserveFailure(mapped("connection_missing")), { kind: "connection_lost" });
  assert.deepEqual(classifyAutoReserveFailure(mapped(null, "connection_unavailable")), {
    kind: "connection_lost",
  });
  assert.deepEqual(classifyAutoReserveFailure(new Error("network")), { kind: "transient" });
  assert.deepEqual(classifyAutoReserveFailure(mapped("conflict", "conflict")), { kind: "transient" });
  assert.deepEqual(classifyAutoReserveFailure(null), { kind: "transient" });
});

test("queue runs targets in planner order, one in flight, heartbeat before each paid request", async () => {
  const rig = makeRig();
  rig.push();
  await waitFor(() => rig.calls.generate.length === 3 && rig.controller.getState().phase === "idle");
  // Planner order: place, player, then the introduced present person.
  assert.deepEqual(
    rig.calls.reserveAuto.map((call) => call.target),
    [
      { kind: "place", placeKey: "river dock" },
      { kind: "person", id: "player" },
      { kind: "person", id: "npc:1" },
    ],
  );
  assert.equal(rig.maxActive(), 1, "one generation in flight across the whole queue");
  // Heartbeat immediately before every paid request (background timers are
  // manual here, so these are exactly the pre-request heartbeats).
  assert.deepEqual(rig.calls.heartbeat, rig.calls.generate);
  assert.equal(rig.calls.commit.length, 3);
  // One generic announcement per completion; the copy never names a target.
  const state = rig.controller.getState();
  assert.equal(state.lastAnnouncement.message, "Painting ready.");
  assert.equal(state.lastAnnouncement.seq, 3);
  assert.ok(!state.lastAnnouncement.message.includes("Maren"));
  assert.ok(!state.lastAnnouncement.message.includes("river dock"));
  assert.deepEqual(state.targetStatuses, {}, "settled targets keep no status");
  // A context update re-plans but never re-schedules a settled target.
  rig.push();
  await waitFor(() => rig.controller.getState().phase === "idle");
  assert.equal(rig.calls.reserveAuto.length, 3, "no repeated reserve for settled targets");
});

test("already_claimed and ineligible reserves skip the target with no stop and no spin", async () => {
  const claimed = makeRig({ alreadyClaimed: true });
  claimed.push();
  await waitFor(() => claimed.controller.getState().phase === "idle");
  assert.equal(claimed.calls.generate.length, 0);
  assert.equal(claimed.calls.preview.length, 0);
  assert.equal(claimed.calls.putArtAuto.length, 0, "a skip records no stop");
  assert.equal(claimed.calls.reserveAuto.length, 3, "each planned target was tried once");
  claimed.push();
  await waitFor(() => claimed.controller.getState().phase === "idle");
  assert.equal(claimed.calls.reserveAuto.length, 3, "settled skips are not re-reserved");

  const ineligible = makeRig({
    reserveAutoError: {
      mapped: { code: "automatic_target_ineligible", kind: "request", message: "has art" },
    },
  });
  ineligible.push();
  await waitFor(() => ineligible.controller.getState().phase === "idle");
  assert.equal(ineligible.calls.generate.length, 0);
  assert.equal(ineligible.calls.putArtAuto.length, 0);
  assert.equal(ineligible.controller.getState().phase, "idle");
});

test("two-image person sequence reserves head then full body with the head reference, one in flight", async () => {
  const rig = makeRig();
  rig.server.artView = onlyNpcArt();
  rig.live.portraitMode = { status: "ready", mode: "two" };
  rig.push();
  await waitFor(() => rig.calls.generate.length === 2 && rig.controller.getState().phase === "idle");
  assert.deepEqual(
    rig.calls.reserveAuto.map((call) => call.options),
    [
      { framing: null, referenceAssetId: null },
      { framing: "full-body", referenceAssetId: "asset-1" },
    ],
  );
  assert.deepEqual(rig.calls.generate, ["job-1", "job-2"]);
  assert.equal(rig.maxActive(), 1, "one generation in flight across the two-image sequence");
  assert.deepEqual(rig.calls.heartbeat, ["job-1", "job-2"]);
  assert.equal(rig.controller.getState().lastAnnouncement.seq, 1);
});

test("review hold parks before the paid call with exact job and prompt; confirm proceeds", async () => {
  const rig = makeRig();
  rig.server.artView = onlyPlaceArt();
  rig.live.reviewBeforeSend = true;
  rig.push();
  await waitFor(() => rig.controller.getState().phase === "ready_review");
  const held = rig.controller.getState();
  assert.equal(rig.calls.generate.length, 0, "no paid call before explicit confirm");
  assert.equal(rig.calls.preview.length, 1, "the free preview ran");
  assert.equal(held.review.target.kind, "place");
  assert.equal(held.review.job.jobId, "job-1");
  assert.equal(held.review.prompt, "prompt-1");
  assert.equal(held.review.negativePrompt, "neg");
  assert.equal(held.targetStatuses[autoTargetKey(held.review.target)].kind, "ready_review");
  // Moving inside Tavola (a context update) must not reset the job/review state.
  rig.push({ paintDialogOpen: false });
  assert.equal(rig.controller.getState().review.job.jobId, "job-1");
  assert.equal(rig.controller.getState().phase, "ready_review");
  rig.controller.confirmReview();
  await waitFor(() => rig.controller.getState().phase === "idle");
  assert.deepEqual(rig.calls.generate, ["job-1"]);
  assert.equal(rig.calls.commit.length, 1);
  assert.equal(rig.controller.getState().lastAnnouncement.seq, 1);
});

test("declined review makes no paid call, parks the queue, and never spins", async () => {
  const rig = makeRig();
  rig.live.reviewBeforeSend = true;
  rig.push();
  await waitFor(() => rig.controller.getState().phase === "ready_review");
  rig.controller.declineReview();
  await waitFor(() => rig.controller.getState().phase === "paused");
  assert.equal(rig.calls.generate.length, 0);
  const reserves = rig.calls.reserveAuto.length;
  // Ordinary context updates keep the pause: no reserve spin.
  rig.push();
  rig.push({ lookArtShown: true });
  await waitFor(() => rig.controller.getState().phase === "paused");
  assert.equal(rig.calls.reserveAuto.length, reserves, "no repeated reserve after a decline");
  assert.equal(rig.calls.generate.length, 0);
  // Resume clears the pause; the next target parks at its own review gate.
  await rig.controller.resume();
  await waitFor(() => rig.controller.getState().phase === "ready_review");
  assert.equal(rig.calls.reserveAuto.length, reserves + 1);
  assert.equal(rig.calls.generate.length, 0, "still no paid call without confirm");
});

test("generation failure records a durable stop, never auto-retries, and the manual retry clears it", async () => {
  const rig = makeRig({ generateFailsAt: 1 });
  rig.server.artView = onlyPlaceArt();
  rig.push();
  await waitFor(() => rig.controller.getState().phase === "stopped");
  const state = rig.controller.getState();
  const status = state.targetStatuses[autoTargetKey({ kind: "place", placeKey: "river dock" })];
  assert.equal(status.kind, "generation_failed");
  assert.equal(status.message, AUTO_COPY.generationFailed);
  assert.equal(status.actionLabel, "Paint again");
  assert.equal(rig.calls.putArtAuto.length, 1);
  assert.deepEqual(rig.calls.putArtAuto[0].stopped, {
    reason: "generation_failed",
    at: new Date(0).toISOString(),
  });
  assert.equal(rig.calls.putArtAuto[0].paintAutomatically, true, "enabled state preserved");
  assert.equal("claims" in rig.calls.putArtAuto[0], false, "claims are never client-sent");
  // Context updates do not retry: no new reserve while stopped.
  rig.push();
  await waitFor(() => rig.controller.getState().phase === "stopped");
  assert.equal(rig.calls.reserveAuto.length, 1);
  // A reload-equivalent recreation reads the stopped document and runs nothing.
  const recreated = new AutomaticPaintController(rig.deps);
  recreated.updateContext(rig.buildContext());
  await waitFor(() => recreated.getState().phase === "stopped");
  assert.equal(rig.calls.reserveAuto.length, 1, "recreation reserves nothing while stopped");
  // The user-driven retry re-drives the failed step only. The retained
  // reservation expired (clock past expiresAt), so a fresh MANUAL reserve is
  // made; success clears the stop explicitly.
  rig.advance(EXPIRES_MS + 1);
  await rig.controller.retryFailedStep();
  await waitFor(() => rig.controller.getState().phase === "idle");
  assert.equal(rig.calls.reserveManual.length, 1, "expired reservation falls back to a manual reserve");
  assert.equal(rig.calls.reserveAuto.length, 1, "the retry did not re-reserve automatically");
  assert.equal(rig.calls.generate.length, 2);
  const lastPut = rig.calls.putArtAuto[rig.calls.putArtAuto.length - 1];
  assert.equal(lastPut.stopped, null, "successful user completion clears stopped explicitly");
  assert.equal(rig.controller.getState().failure, null);
  assert.equal(rig.controller.getState().lastAnnouncement.seq, 1);
});

test("full-body generation failure keeps the head and offers a full-body-only retry that reuses the job", async () => {
  const rig = makeRig({ generateFailsAt: 2 });
  rig.server.artView = onlyNpcArt();
  rig.live.portraitMode = { status: "ready", mode: "two" };
  rig.push();
  await waitFor(() => rig.controller.getState().phase === "stopped");
  const state = rig.controller.getState();
  const status = state.targetStatuses[autoTargetKey({ kind: "person", id: "npc:1" })];
  assert.equal(status.kind, "two_image_partial");
  assert.equal(status.message, HEAD_SAVED_FULL_BODY_FAILED_COPY);
  assert.equal(status.actionLabel, "Paint the full body");
  assert.equal(state.failure.headAssetId, "asset-1", "the committed head is kept");
  assert.equal(state.failure.stepIndex, 1);
  assert.deepEqual(rig.calls.putArtAuto[0].stopped.reason, "generation_failed");
  // Retry while the reservation is unexpired: the same automatic job is
  // re-driven for the full-body step only, with no new reserve.
  await rig.controller.retryFailedStep();
  await waitFor(() => rig.controller.getState().phase === "idle");
  assert.equal(rig.calls.reserveAuto.length, 2, "no new reserve during the reuse retry");
  assert.equal(rig.calls.reserveManual.length, 0);
  assert.deepEqual(rig.calls.generate, ["job-1", "job-2", "job-2"]);
  assert.equal(rig.controller.getState().failure, null);
  assert.equal(rig.calls.putArtAuto[rig.calls.putArtAuto.length - 1].stopped, null);
});

test("confirmed connection loss shows connectionGone and records connection_lost", async () => {
  const rig = makeRig({
    reserveAutoError: {
      mapped: { code: "connection_missing", kind: "request", message: "Choose an Image connection" },
    },
  });
  rig.server.artView = onlyPlaceArt();
  rig.push();
  await waitFor(() => rig.controller.getState().phase === "stopped");
  const state = rig.controller.getState();
  const status = state.targetStatuses[autoTargetKey({ kind: "place", placeKey: "river dock" })];
  assert.equal(status.kind, "connection_gone");
  assert.equal(status.message, AUTO_COPY.connectionGone);
  assert.deepEqual(rig.calls.putArtAuto[0].stopped.reason, "connection_lost");
  assert.equal(rig.calls.generate.length, 0);
});

test("a generate failure with the connection removed server-side is confirmed lost via refresh", async () => {
  const generation = deferred();
  const rig = makeRig({ generateDeferred: generation });
  rig.server.artView = onlyPlaceArt();
  rig.push();
  await waitFor(() => rig.calls.generate.length === 1);
  // The connection is removed while the paid request runs; the refresh read
  // after the failure confirms it, so the stop is connection_lost.
  rig.server.campaign = { ...rig.server.campaign, imageConnectionId: null };
  generation.reject(new Error("generation failed"));
  await waitFor(() => rig.controller.getState().phase === "stopped");
  assert.deepEqual(rig.calls.putArtAuto[0].stopped.reason, "connection_lost");
  const status =
    rig.controller.getState().targetStatuses[autoTargetKey({ kind: "place", placeKey: "river dock" })];
  assert.equal(status.kind, "connection_gone");
});

test("capacity automatic_stopped is adopted from the server with no duplicate request", async () => {
  const rig = makeRig();
  rig.server.artView = onlyPlaceArt();
  // Emulate the server: the reserve records the capacity stop durably, then
  // answers automatic_stopped; the client adopts the state through a refresh.
  rig.deps.reserveAutomatic = async (target, atTurnId, options) => {
    rig.calls.reserveAuto.push({ target, atTurnId, options });
    rig.server.artAuto = {
      artAuto: { paintAutomatically: true, claims: [], stopped: { reason: "capacity_reached", at: AT } },
      revision: 4,
    };
    throw {
      mapped: { code: "automatic_stopped", kind: "request", message: ART_AUTO_CAPACITY_STOPPED_COPY },
    };
  };
  rig.push();
  await waitFor(() => rig.controller.getState().phase === "stopped");
  const state = rig.controller.getState();
  assert.equal(state.stopped.reason, "capacity_reached");
  assert.equal(state.notice.message, AUTO_COPY.capacityStopped);
  assert.equal(rig.calls.generate.length, 0);
  assert.equal(rig.calls.reserveAuto.length, 1, "no duplicate reserve");
  assert.equal(rig.calls.putArtAuto.length, 0, "adoption records nothing new");
});

test("commit CAS conflict retries the same job and bytes after a refresh, never a second generation", async () => {
  const rig = makeRig({ commitConflictsOnce: true });
  rig.server.artView = onlyPlaceArt();
  rig.server.campaignRevision = 9;
  rig.push();
  await waitFor(() => rig.controller.getState().phase === "idle");
  assert.equal(rig.calls.generate.length, 1, "exactly one paid request");
  assert.equal(rig.calls.commit.length, 2);
  assert.equal(rig.calls.commit[0].jobId, rig.calls.commit[1].jobId, "same job");
  assert.equal(rig.calls.commit[0].image, rig.calls.commit[1].image, "same bytes");
  assert.deepEqual(
    rig.calls.commit.map((call) => call.revision),
    [1, 9],
    "CAS recovery committed at the refreshed revision",
  );
  assert.equal(rig.controller.getState().lastAnnouncement.seq, 1);
});

test("commit failure holds the exact job and bytes; Save commits them with no new generation", async () => {
  const rig = makeRig({ commitFailsAt: 2 });
  rig.server.artView = onlyNpcArt();
  rig.live.portraitMode = { status: "ready", mode: "two" };
  rig.push();
  await waitFor(() => rig.controller.getState().phase === "held");
  const state = rig.controller.getState();
  assert.equal(state.held.job.jobId, "job-2");
  assert.equal(state.held.image, "data:image/png;base64,job-2");
  assert.equal(state.held.headAssetId, "asset-1");
  const status = state.targetStatuses[autoTargetKey({ kind: "person", id: "npc:1" })];
  assert.equal(status.kind, "two_image_partial");
  assert.equal(status.actionLabel, "Save painting");
  assert.equal(rig.timerCount(), 1, "the heartbeat keeps the reservation alive while held");
  assert.equal(rig.calls.putArtAuto.length, 0, "a commit failure records no stop");
  const generates = rig.calls.generate.length;
  await rig.controller.saveHeldPainting();
  await waitFor(() => rig.controller.getState().phase === "idle");
  assert.equal(rig.calls.generate.length, generates, "Save made no new generation");
  const lastCommit = rig.calls.commit[rig.calls.commit.length - 1];
  assert.equal(lastCommit.jobId, "job-2", "Save committed the same job");
  assert.equal(lastCommit.image, "data:image/png;base64,job-2", "Save committed the same bytes");
  assert.equal(rig.controller.getState().lastAnnouncement.seq, 1);
  assert.equal(rig.timerCount(), 0, "heartbeat stopped after the save");
});

test("a recovered head continues to the full body through the same automatic run", async () => {
  const rig = makeRig({ commitFailsAt: 1 });
  rig.server.artView = onlyNpcArt();
  rig.live.portraitMode = { status: "ready", mode: "two" };
  rig.push();
  await waitFor(() => rig.controller.getState().phase === "held");
  const status = rig.controller.getState().targetStatuses[autoTargetKey({ kind: "person", id: "npc:1" })];
  assert.equal(status.kind, "commit_failed", "no head committed yet");
  assert.equal(status.actionLabel, "Save painting");
  await rig.controller.saveHeldPainting();
  await waitFor(() => rig.controller.getState().phase === "idle");
  // The saved head continued: a fresh automatic full-body reserve naming the
  // recovered head asset, one more generation, one completion announcement.
  assert.deepEqual(
    rig.calls.reserveAuto.map((call) => call.options),
    [
      { framing: null, referenceAssetId: null },
      { framing: "full-body", referenceAssetId: "asset-1" },
    ],
  );
  assert.equal(rig.calls.generate.length, 2);
  assert.equal(rig.controller.getState().lastAnnouncement.seq, 1);
});

test("gate close during paid work lets the request settle honestly and starts nothing new", async () => {
  const generation = deferred();
  const rig = makeRig({ generateDeferred: generation });
  rig.push();
  await waitFor(() => rig.calls.generate.length === 1);
  rig.push({ paintDialogOpen: true });
  generation.resolve({ image: "data:image/png;base64,late", prompt: "prompt-1" });
  await waitFor(() => rig.calls.commit.length === 1);
  await waitFor(() => rig.controller.getState().phase === "idle");
  assert.equal(rig.calls.commit.length, 1, "the started paid request settled honestly");
  assert.equal(rig.controller.getState().lastAnnouncement.seq, 1);
  assert.equal(rig.calls.reserveAuto.length, 1, "no next target while the dialog is open");
  // Reopening the gate lets the queue continue with the next planned target.
  rig.push({ paintDialogOpen: false });
  await waitFor(() => rig.calls.reserveAuto.length === 2);
});

test("dispose mid-generation makes the late result stale: no commit, no retain, no announcement", async () => {
  const generation = deferred();
  const rig = makeRig({ generateDeferred: generation });
  rig.server.artView = onlyPlaceArt();
  rig.push();
  await waitFor(() => rig.calls.generate.length === 1);
  assert.equal(rig.timerCount(), 1);
  rig.controller.dispose();
  assert.equal(rig.timerCount(), 0, "timers cleaned up on unmount");
  generation.resolve({ image: "data:image/png;base64,late", prompt: "prompt-1" });
  await waitFor(() => rig.controller.getState().phase === "disposed");
  assert.equal(rig.calls.commit.length, 0, "a stale job never commits");
  assert.equal(rig.controller.getState().held, null, "a stale job never retains bytes");
  assert.equal(rig.controller.getState().lastAnnouncement, null);

  // Disposing a parked review declines it: no paid call.
  const review = makeRig();
  review.live.reviewBeforeSend = true;
  review.push();
  await waitFor(() => review.controller.getState().phase === "ready_review");
  review.controller.dispose();
  await waitFor(() => review.controller.getState().phase === "disposed");
  assert.equal(review.calls.generate.length, 0);
});

test("a campaign switch drops all per-campaign state and drains the old run as stale", async () => {
  const generation = deferred();
  const rig = makeRig({ generateDeferred: generation });
  rig.push();
  await waitFor(() => rig.calls.generate.length === 1);
  rig.server.artAuto = {
    artAuto: { paintAutomatically: false, claims: [], stopped: null },
    revision: 2,
  };
  rig.push({ headTurn: headTurn({ id: OTHER_TURN_ID }) });
  rig.controller.updateContext({ ...rig.buildContext(), campaignId: "camp-2" });
  const switched = rig.controller.getState();
  assert.equal(switched.campaignId, "camp-2");
  assert.deepEqual(switched.targetStatuses, {}, "no cross-campaign status leakage");
  assert.equal(switched.failure, null);
  generation.resolve({ image: "data:image/png;base64,late", prompt: "prompt-1" });
  await waitFor(() => rig.controller.getState().phase === "idle");
  assert.equal(rig.calls.commit.length, 0, "the old campaign's run never commits");
  assert.equal(rig.calls.reserveAuto.length, 1, "the new campaign's gate (disabled) starts nothing");
});

test("Portraits read fails closed: person targets wait for a ready read, place targets never do", async () => {
  const rig = makeRig();
  rig.live.portraitMode = { status: "loading" };
  rig.push();
  await waitFor(() => rig.calls.generate.length === 1 && rig.controller.getState().phase === "idle");
  assert.deepEqual(
    rig.calls.reserveAuto.map((call) => call.target),
    [{ kind: "place", placeKey: "river dock" }],
    "only the place ran while Portraits was unread",
  );
  rig.push({ portraitMode: { status: "error", message: "unreadable" } });
  await waitFor(() => rig.controller.getState().phase === "idle");
  assert.equal(rig.calls.reserveAuto.length, 1, "an error read still runs no person target");
  rig.push({ portraitMode: { status: "ready", mode: "one" } });
  await waitFor(() => rig.calls.generate.length === 3 && rig.controller.getState().phase === "idle");
  assert.deepEqual(rig.calls.reserveAuto.map((call) => call.target).slice(1), [
    { kind: "person", id: "player" },
    { kind: "person", id: "npc:1" },
  ]);
});

test("null or stale art plans nothing: no reserve, preview, or paid call", async () => {
  const rig = makeRig();
  rig.push({ headTurn: null });
  rig.server.artView = null;
  rig.push();
  await waitFor(() => rig.controller.getState().phase === "idle");
  assert.equal(rig.calls.reserveAuto.length, 0);
  rig.server.artView = artView({ turnId: OTHER_TURN_ID });
  rig.push({ headTurn: headTurn() });
  await waitFor(() => rig.controller.getState().phase === "idle");
  assert.equal(rig.calls.reserveAuto.length, 0, "a turn-mismatched art read plans nothing");
  assert.equal(rig.calls.generate.length, 0);
});

test("transient reserve failure halts honestly with no durable stop and no loop", async () => {
  const rig = makeRig({ reserveAutoError: new Error("network down") });
  rig.server.artView = onlyPlaceArt();
  rig.push();
  await waitFor(() => rig.controller.getState().phase === "halted");
  const state = rig.controller.getState();
  const status = state.targetStatuses[autoTargetKey({ kind: "place", placeKey: "river dock" })];
  assert.equal(status.kind, "halted");
  assert.equal(status.message, AUTO_CONTROLLER_COPY.haltedReserve);
  assert.equal(status.actionLabel, "Paint again");
  assert.equal(rig.calls.putArtAuto.length, 0, "no durable stop for a transient failure");
  rig.push();
  await waitFor(() => rig.controller.getState().phase === "halted");
  assert.equal(rig.calls.reserveAuto.length, 1, "context updates never clear the halt (no loop)");
  // The explicit retry hook re-drives through a manual reserve and completes.
  rig.deps.reserveAutomatic = async () => {
    throw new Error("still down");
  };
  await rig.controller.retryFailedStep();
  await waitFor(() => rig.controller.getState().phase === "idle");
  assert.equal(rig.calls.reserveManual.length, 1);
  assert.equal(rig.calls.generate.length, 1);
  assert.equal(rig.controller.getState().failure, null);
});

test("background heartbeat failure during the paid request holds the returned bytes for Save", async () => {
  const generation = deferred();
  const rig = makeRig({ generateDeferred: generation });
  rig.server.artView = onlyPlaceArt();
  rig.push();
  await waitFor(() => rig.calls.generate.length === 1);
  rig.failHeartbeat = true;
  rig.beatAll();
  await waitFor(() => rig.timerCount() === 1);
  generation.resolve({ image: "data:image/png;base64,held", prompt: "prompt-1" });
  await waitFor(() => rig.controller.getState().phase === "held");
  const state = rig.controller.getState();
  assert.equal(state.held.image, "data:image/png;base64,held");
  const status = state.targetStatuses[autoTargetKey({ kind: "place", placeKey: "river dock" })];
  assert.equal(status.kind, "commit_failed");
  assert.equal(status.actionLabel, "Save painting");
  assert.equal(rig.calls.commit.length, 0, "the held bytes were not committed automatically");
  rig.failHeartbeat = false;
  await rig.controller.saveHeldPainting();
  await waitFor(() => rig.controller.getState().phase === "idle");
  assert.equal(rig.calls.commit.length, 1);
  assert.equal(rig.calls.commit[0].image, "data:image/png;base64,held", "same bytes committed");
  assert.equal(rig.calls.generate.length, 1, "no new generation");
});
