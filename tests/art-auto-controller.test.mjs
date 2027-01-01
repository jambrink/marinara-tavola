import test from "node:test";
import assert from "node:assert/strict";

import {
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
// where a test needs it. No browser, no network, no Engine. Every test that
// resolves a deferred late continuation waits for quiescence (no in-flight
// dep calls and stable state across rounds) before asserting, so a late
// continuation can never pass unobserved.

const TURN_ID = "tavola:turn:00000000-0000-4000-8000-000000000002";
const OTHER_TURN_ID = "tavola:turn:00000000-0000-4000-8000-000000000099";
const THIRD_TURN_ID = "tavola:turn:00000000-0000-4000-8000-000000000077";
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

// Waits until no dep call is in flight and the call counts plus the phase are
// stable across three rounds, so every late continuation has definitely run.
async function waitForQuiescence(rig, rounds = 100) {
  let last = null;
  let stable = 0;
  for (let index = 0; index < rounds; index += 1) {
    await new Promise((resolve) => setImmediate(resolve));
    const mark = `${rig.inflight()}:${JSON.stringify(Object.values(rig.calls).map((c) => c.length))}:${rig.controller.getState().phase}`;
    if (mark === last) {
      stable += 1;
      if (stable >= 3 && rig.inflight() === 0) return;
    } else {
      stable = 0;
      last = mark;
    }
  }
  assert.fail("quiescence was not reached");
}

// A rig whose only planned target is npc:1 in two-image (head + full-body) mode.
function twoImageRig(script = {}) {
  const rig = makeRig(script);
  rig.server.artView = onlyNpcArt();
  rig.live.portraitMode = { status: "ready", mode: "two" };
  return rig;
}

// Parks a one-reservation rig at a manual-dialog yield during the deferred
// free preview: the run holds its reservation, heartbeat stopped, no paid call.
async function yieldedRig() {
  const preview = deferred();
  const rig = makeRig({ oneReservation: true, previewDeferred: preview });
  rig.server.artView = onlyPlaceArt();
  rig.push();
  await waitFor(() => rig.calls.preview.length === 1);
  rig.push({ paintDialogOpen: true });
  preview.resolve();
  await waitForQuiescence(rig);
  return rig;
}

// --- Fixtures ---------------------------------------------------------------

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

const portrait = (urls, figureUrls = []) => ({ urls, source: "assignment", faceFraming: null, figureUrls });

// Context variants: which targets the planner binds.
function onlyPlaceArt() {
  return artView({ portraits: { player: portrait(["u"]), "npc:1": portrait(["u"]) } });
}
function onlyNpcArt(turnId = TURN_ID) {
  return artView({ turnId, place: { url: "/art/place" }, portraits: { player: portrait(["u"]) } });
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
    releaseAutomatic: [],
    preview: [],
    generate: [],
    commit: [],
    putArtAuto: [],
    refresh: [],
  };
  const timers = new Map();
  const claims = [];
  let timerHandle = 0;
  let jobCounter = 0;
  let active = 0;
  let maxActive = 0;
  let clockMs = 0;
  let inflight = 0;
  // One-reservation server emulation (the real ArtReservationBook holds one
  // unexpired reservation per campaign; a heartbeat slides the expiry and a
  // commit clears it). Gated on script.oneReservation.
  const book = { jobId: null, expiresAtMs: 0 };
  const bookBusy = () => script.oneReservation === true && book.jobId !== null && clockMs < book.expiresAtMs;
  const bookTake = (jobId) => {
    if (script.oneReservation === true) {
      book.jobId = jobId;
      book.expiresAtMs = clockMs + EXPIRES_MS;
    }
  };

  const track =
    (fn) =>
    async (...args) => {
      inflight += 1;
      try {
        return await fn(...args);
      } finally {
        inflight -= 1;
      }
    };

  const rig = {
    calls,
    timers,
    claims,
    inflight: () => inflight,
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

  const deferAt = (list, count) => (script[list] ?? []).includes(count);

  rig.deps = {
    reserveAutomatic: track(async (target, atTurnId, options) => {
      calls.reserveAuto.push({ target, atTurnId, options });
      if (script.reserveAutoError) throw script.reserveAutoError;
      if (deferAt("reserveAutoFailsAt", calls.reserveAuto.length)) throw new Error("reserve failed");
      if (script.alreadyClaimed) return { outcome: "already_claimed", claim: { target, atTurnId } };
      // Chain-scoped claim emulation matching the server rule: a person claim
      // counts only on its atTurnId chain; a place claim counts campaign-wide.
      // A full-body continuation reuses the person claim instead of matching it.
      if (options.framing !== "full-body") {
        const chain = script.chainOf ? script.chainOf(atTurnId) : new Set([atTurnId]);
        const match = claims.find((claim) =>
          claim.target.kind === "place"
            ? target.kind === "place" && claim.target.placeKey === target.placeKey
            : target.kind === "person" && claim.target.id === target.id && chain.has(claim.atTurnId),
        );
        if (match) return { outcome: "already_claimed", claim: match };
      }
      if (bookBusy()) {
        throw { mapped: { kind: "conflict", message: "A painting reservation is already active." } };
      }
      jobCounter += 1;
      const job = makeJob(jobCounter, assetKindFor(target, options));
      bookTake(job.jobId);
      if (options.framing !== "full-body") claims.push({ target, atTurnId });
      return { outcome: "reserved", job, claim: { target, atTurnId } };
    }),
    reserveManual: track(async (target, atTurnId, options) => {
      calls.reserveManual.push({ target, atTurnId, options });
      if (bookBusy()) {
        throw { mapped: { kind: "conflict", message: "A painting reservation is already active." } };
      }
      jobCounter += 1;
      const job = makeJob(jobCounter, assetKindFor(target, options));
      bookTake(job.jobId);
      return job;
    }),
    heartbeat: track(async (job) => {
      calls.heartbeat.push(job.jobId);
      if (rig.failHeartbeat) throw new Error("heartbeat failed");
      if (deferAt("heartbeatFailsAt", calls.heartbeat.length)) throw new Error("heartbeat failed");
      if (script.heartbeatDeferred && calls.heartbeat.length === 1) await script.heartbeatDeferred.promise;
      if (script.oneReservation === true) {
        if (book.jobId !== job.jobId || clockMs >= book.expiresAtMs) {
          throw new Error("This painting reservation expired.");
        }
        book.expiresAtMs = clockMs + EXPIRES_MS;
      }
    }),
    releaseAutomatic: track(async (job) => {
      calls.releaseAutomatic.push(job.jobId);
      if (script.releaseAutomaticError) throw script.releaseAutomaticError;
      if (script.releaseAutomaticDeferred && calls.releaseAutomatic.length === 1) {
        await script.releaseAutomaticDeferred.promise;
      }
      if (script.oneReservation === true && book.jobId === job.jobId) {
        book.jobId = null;
        book.expiresAtMs = 0;
      }
    }),
    preview: track(async (job) => {
      calls.preview.push(job.jobId);
      if (script.previewError) throw script.previewError;
      if (deferAt("previewFailsAt", calls.preview.length)) throw new Error("preview failed");
      if (script.previewDeferred && calls.preview.length === 1) await script.previewDeferred.promise;
      return { prompt: "stock preview" };
    }),
    generate: track(async (job) => {
      calls.generate.push(job.jobId);
      active += 1;
      maxActive = Math.max(maxActive, active);
      try {
        if (deferAt("generateFailsAt", calls.generate.length)) throw new Error("generation failed");
        const generateDeferreds = script.generateDeferreds ?? [];
        if (
          calls.generate.length <= generateDeferreds.length &&
          generateDeferreds[calls.generate.length - 1]
        ) {
          await generateDeferreds[calls.generate.length - 1].promise;
        }
        if (script.generateDeferred) return await script.generateDeferred.promise;
        return { image: `data:image/png;base64,${job.jobId}`, prompt: job.expectedPrompt };
      } finally {
        active -= 1;
      }
    }),
    commitAtRevision: track(async (job, image, revision) => {
      calls.commit.push({ jobId: job.jobId, image, revision });
      if (script.commitError) throw script.commitError;
      if (script.commitConflictsOnce && calls.commit.length === 1) {
        throw { mapped: { kind: "conflict", currentRevision: 9, message: "conflict" } };
      }
      if (deferAt("commitFailsAt", calls.commit.length)) throw new Error("commit failed");
      if (script.closeGateAfterCommit === calls.commit.length) {
        rig.live.paintDialogOpen = true;
        rig.push({});
      }
      if (script.changeHeadAfterCommit === calls.commit.length) {
        rig.live.headTurn = headTurn({ id: OTHER_TURN_ID });
        rig.server.artView = artView({
          turnId: OTHER_TURN_ID,
          place: { url: "/art/place" },
          portraits: { player: portrait(["u"]), "npc:1": portrait(["u"]) },
        });
        rig.push({});
      }
      if (script.changeConnectionAfterCommit === calls.commit.length) {
        rig.server.campaign = { ...rig.server.campaign, imageConnectionId: "image-2" };
        rig.push({});
      }
      if (script.oneReservation === true) {
        book.jobId = null;
        book.expiresAtMs = 0;
      }
      return {
        asset: { id: job.assetId, kind: job.assetKind, url: `/art/${job.assetId}` },
        revision,
      };
    }),
    putArtAuto: track(async (input) => {
      calls.putArtAuto.push(input);
      if (script.putArtAutoError) throw script.putArtAutoError;
      if (script.putArtAutoDeferred && calls.putArtAuto.length === 1) {
        await script.putArtAutoDeferred.promise;
      }
      if (script.putArtAutoConflictsOnce && calls.putArtAuto.length === 1) {
        throw { mapped: { kind: "conflict", currentRevision: 9, message: "conflict" } };
      }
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
    }),
    refresh: track(async (headTurnId) => {
      calls.refresh.push(headTurnId);
      // Snapshot the server state at call time so overlapping refreshes carry
      // distinct data and epoch fencing is observable.
      const snap = {
        campaignRevision: rig.server.campaignRevision,
        campaign: rig.server.campaign,
        artView: rig.server.artView,
        artAuto: rig.server.artAuto,
      };
      if (script.refreshError) throw script.refreshError;
      const deferreds = script.refreshDeferreds ?? [];
      if (calls.refresh.length <= deferreds.length) await deferreds[calls.refresh.length - 1].promise;
      return snap;
    }),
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

  rig.controller = new AutomaticPaintController("camp-1", rig.deps);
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
  assert.deepEqual(classifyAutoReserveFailure(mapped("busy")), { kind: "busy" });
  assert.deepEqual(classifyAutoReserveFailure(new Error("network")), { kind: "transient" });
  assert.deepEqual(classifyAutoReserveFailure(mapped("conflict", "conflict")), { kind: "transient" });
  assert.deepEqual(classifyAutoReserveFailure(null), { kind: "transient" });
});

test("gatePaused copy stays pinned to the exact player wording", () => {
  assert.equal(
    AUTO_COPY.gatePaused,
    "Automatic painting is paused while you paint or are away from the story. It continues when you return.",
  );
});

test("controller is campaign-scoped: the constructor binds the campaign id", async () => {
  const rig = makeRig();
  rig.push();
  await waitForQuiescence(rig);
  assert.equal(rig.controller.getState().campaignId, "camp-1");
});

test("queue runs targets in planner order, one in flight, heartbeat before each paid request", async () => {
  const rig = makeRig();
  rig.push();
  await waitFor(() => rig.calls.generate.length === 3 && rig.controller.getState().phase === "idle");
  await waitForQuiescence(rig);
  assert.deepEqual(
    rig.calls.reserveAuto.map((call) => call.target),
    [
      { kind: "place", placeKey: "river dock" },
      { kind: "person", id: "player" },
      { kind: "person", id: "npc:1" },
    ],
  );
  assert.equal(rig.maxActive(), 1, "one generation in flight across the whole queue");
  assert.deepEqual(rig.calls.heartbeat, rig.calls.generate);
  assert.equal(rig.calls.commit.length, 3);
  const state = rig.controller.getState();
  assert.equal(state.lastAnnouncement.message, "Painting ready.");
  assert.equal(state.lastAnnouncement.seq, 3);
  assert.ok(!state.lastAnnouncement.message.includes("Maren"));
  assert.deepEqual(state.targetStatuses, {}, "settled targets keep no status");
  // A context update re-plans but never re-schedules a settled target.
  rig.push();
  await waitForQuiescence(rig);
  assert.equal(rig.calls.reserveAuto.length, 3, "no repeated reserve for settled targets");
});

test("already_claimed and ineligible reserves skip the target with no stop and no spin", async () => {
  const claimed = makeRig({ alreadyClaimed: true });
  claimed.push();
  await waitForQuiescence(claimed);
  assert.equal(claimed.calls.generate.length, 0);
  assert.equal(claimed.calls.preview.length, 0);
  assert.equal(claimed.calls.putArtAuto.length, 0, "a skip records no stop");
  assert.equal(claimed.calls.reserveAuto.length, 3, "each planned target was tried once");
  assert.equal(claimed.controller.getState().phase, "idle");
  claimed.push();
  await waitForQuiescence(claimed);
  assert.equal(claimed.calls.reserveAuto.length, 3, "settled skips are not re-reserved");

  const ineligible = makeRig({
    reserveAutoError: {
      mapped: { code: "automatic_target_ineligible", kind: "request", message: "has art" },
    },
  });
  ineligible.push();
  await waitForQuiescence(ineligible);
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
  await waitForQuiescence(rig);
  assert.deepEqual(
    rig.calls.reserveAuto.map((call) => call.options),
    [
      { framing: null, referenceAssetId: null },
      { framing: "full-body", referenceAssetId: "asset-1" },
    ],
  );
  assert.deepEqual(rig.calls.generate, ["job-1", "job-2"]);
  assert.equal(rig.maxActive(), 1);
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
  // Moving inside Tavola (a context update) must not reset the parked review.
  rig.push({ paintDialogOpen: false });
  assert.equal(rig.controller.getState().phase, "ready_review");
  assert.equal(rig.controller.getState().review.prompt, "prompt-1");
  rig.controller.confirmReview();
  await waitFor(() => rig.controller.getState().phase === "idle");
  await waitForQuiescence(rig);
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
  await waitForQuiescence(rig);
  assert.equal(rig.calls.generate.length, 0);
  const reserves = rig.calls.reserveAuto.length;
  // Ordinary context updates keep the pause: no reserve spin.
  rig.push();
  rig.push({ lookArtShown: true });
  await waitForQuiescence(rig);
  assert.equal(rig.controller.getState().phase, "paused");
  assert.equal(rig.calls.reserveAuto.length, reserves, "no repeated reserve after a decline");
  // Resume clears the pause; the next target parks at its own review gate.
  await rig.controller.resume();
  await waitFor(() => rig.controller.getState().phase === "ready_review");
  assert.equal(rig.calls.reserveAuto.length, reserves + 1);
  assert.equal(rig.calls.generate.length, 0, "still no paid call without confirm");
});

test("generation failure records a durable stop, never auto-retries, and the manual retry clears it", async () => {
  const rig = makeRig({ generateFailsAt: [1] });
  rig.server.artView = onlyPlaceArt();
  rig.push();
  await waitFor(() => rig.controller.getState().phase === "stopped");
  await waitForQuiescence(rig);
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
  await waitForQuiescence(rig);
  assert.equal(rig.calls.reserveAuto.length, 1);
  // A reload-equivalent recreation reads the stopped document and runs nothing.
  const recreated = new AutomaticPaintController("camp-1", rig.deps);
  recreated.updateContext(rig.buildContext());
  await waitFor(() => recreated.getState().phase === "stopped");
  assert.equal(rig.calls.reserveAuto.length, 1, "recreation reserves nothing while stopped");
  // The user-driven retry re-drives the failed step only. The retained
  // reservation expired (clock past expiresAt), so a fresh MANUAL reserve is
  // made; success clears the stop explicitly.
  rig.advance(EXPIRES_MS + 1);
  await rig.controller.retryFailedStep();
  await waitFor(() => rig.controller.getState().phase === "idle");
  await waitForQuiescence(rig);
  assert.equal(rig.calls.reserveManual.length, 1, "expired reservation falls back to a manual reserve");
  assert.equal(rig.calls.reserveAuto.length, 1, "the retry did not re-reserve automatically");
  assert.equal(rig.calls.generate.length, 2);
  const lastPut = rig.calls.putArtAuto[rig.calls.putArtAuto.length - 1];
  assert.equal(lastPut.stopped, null, "successful user completion clears stopped explicitly");
  assert.equal(rig.controller.getState().failure, null);
  assert.equal(rig.controller.getState().lastAnnouncement.seq, 1);
});

test("full-body generation failure keeps the head and offers a full-body-only retry that reuses the job", async () => {
  const rig = makeRig({ generateFailsAt: [2] });
  rig.server.artView = onlyNpcArt();
  rig.live.portraitMode = { status: "ready", mode: "two" };
  rig.push();
  await waitFor(() => rig.controller.getState().phase === "stopped");
  await waitForQuiescence(rig);
  const state = rig.controller.getState();
  const status = state.targetStatuses[autoTargetKey({ kind: "person", id: "npc:1" })];
  assert.equal(status.kind, "two_image_partial");
  assert.ok(status.message.startsWith(HEAD_SAVED_FULL_BODY_FAILED_COPY));
  assert.equal(status.actionLabel, "Paint the full body");
  assert.equal(state.failure.headAssetId, "asset-1", "the committed head is kept");
  assert.equal(state.failure.stepIndex, 1);
  assert.deepEqual(rig.calls.putArtAuto[0].stopped.reason, "generation_failed");
  // Retry while the reservation is unexpired: the same automatic job is
  // re-driven for the full-body step only, with no new reserve.
  await rig.controller.retryFailedStep();
  await waitFor(() => rig.controller.getState().phase === "idle");
  await waitForQuiescence(rig);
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
  await waitForQuiescence(rig);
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
  rig.server.campaign = { ...rig.server.campaign, imageConnectionId: null };
  generation.reject(new Error("generation failed"));
  await waitFor(() => rig.controller.getState().phase === "stopped");
  await waitForQuiescence(rig);
  assert.deepEqual(rig.calls.putArtAuto[0].stopped.reason, "connection_lost");
  const status =
    rig.controller.getState().targetStatuses[autoTargetKey({ kind: "place", placeKey: "river dock" })];
  assert.equal(status.kind, "connection_gone");
});

test("capacity automatic_stopped is adopted from the server with no duplicate request", async () => {
  const rig = makeRig();
  rig.server.artView = onlyPlaceArt();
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
  await waitForQuiescence(rig);
  const state = rig.controller.getState();
  assert.equal(state.stopped.reason, "capacity_reached");
  assert.equal(state.notice.message, AUTO_COPY.capacityStopped);
  assert.equal(rig.calls.generate.length, 0);
  assert.equal(rig.calls.reserveAuto.length, 1, "no duplicate reserve");
  assert.equal(rig.calls.putArtAuto.length, 0, "adoption records nothing new");
});

test("an unadoptable server stop surfaces the notice on the status line and in the live region", async () => {
  const rig = makeRig({ refreshError: new Error("refresh failed") });
  rig.server.artView = onlyPlaceArt();
  // The server answers automatic_stopped, but the adoption refresh fails.
  rig.deps.reserveAutomatic = async (target, atTurnId, options) => {
    rig.calls.reserveAuto.push({ target, atTurnId, options });
    throw {
      mapped: { code: "automatic_stopped", kind: "request", message: "stopped" },
    };
  };
  rig.push();
  await waitFor(() => rig.controller.getState().notice?.kind === "adopt_failed");
  await waitForQuiescence(rig);
  const key = autoTargetKey({ kind: "place", placeKey: "river dock" });
  const state = rig.controller.getState();
  assert.equal(rig.calls.generate.length, 0, "no paid call against a stopped server");
  assert.equal(rig.calls.reserveAuto.length, 1, "no reserve spin after the failed adoption");
  assert.equal(state.phase, "idle", "the record cleared and nothing restarted");
  assert.equal(state.targetStatuses[key]?.message, AUTO_COPY.adoptRefreshFailed);
  assert.equal(state.targetStatuses[key]?.actionLabel, null);
  assert.equal(state.lastAnnouncement?.message, AUTO_COPY.adoptRefreshFailed);
});

test("a completion refresh failure surfaces the saved painting on the status line and in the live region", async () => {
  const rig = makeRig({ refreshError: new Error("refresh failed") });
  rig.server.artView = onlyPlaceArt();
  rig.push();
  await waitFor(() => rig.controller.getState().notice?.kind === "refresh_failed");
  await waitForQuiescence(rig);
  const key = autoTargetKey({ kind: "place", placeKey: "river dock" });
  const state = rig.controller.getState();
  // The painting committed before the refresh failed: the copy must stay honest.
  assert.equal(rig.calls.generate.length, 1);
  assert.equal(rig.calls.commit.length, 1, "the painting was saved before the refresh failed");
  assert.equal(state.phase, "idle");
  assert.equal(state.targetStatuses[key]?.message, AUTO_COPY.haltedRefresh);
  assert.equal(state.targetStatuses[key]?.actionLabel, null);
  assert.equal(state.lastAnnouncement?.message, AUTO_COPY.haltedRefresh);
});

test("commit CAS conflict retries the same job and bytes after a refresh, never a second generation", async () => {
  const rig = makeRig({ commitConflictsOnce: true });
  rig.server.artView = onlyPlaceArt();
  rig.server.campaignRevision = 9;
  rig.push();
  await waitFor(() => rig.controller.getState().phase === "idle");
  await waitForQuiescence(rig);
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
  const rig = makeRig({ commitFailsAt: [2] });
  rig.server.artView = onlyNpcArt();
  rig.live.portraitMode = { status: "ready", mode: "two" };
  rig.push();
  await waitFor(() => rig.controller.getState().phase === "held");
  await waitForQuiescence(rig);
  const state = rig.controller.getState();
  assert.equal(state.held.job.jobId, "job-2");
  assert.equal(state.held.image, "data:image/png;base64,job-2");
  assert.equal(state.held.headAssetId, "asset-1");
  const status = state.targetStatuses[autoTargetKey({ kind: "person", id: "npc:1" })];
  assert.equal(status.kind, "two_image_partial");
  assert.equal(status.actionLabel, "Save painting", "returned bytes offer Save, not a new request");
  assert.ok(status.message.startsWith(HEAD_SAVED_FULL_BODY_FAILED_COPY));
  assert.equal(rig.timerCount(), 0, "the heartbeat stops while held so the reservation frees at its TTL");
  assert.equal(rig.calls.putArtAuto.length, 0, "a commit failure records no stop");
  const generates = rig.calls.generate.length;
  await rig.controller.saveHeldPainting();
  await waitFor(() => rig.controller.getState().phase === "idle");
  await waitForQuiescence(rig);
  assert.equal(rig.calls.generate.length, generates, "Save made no new generation");
  const lastCommit = rig.calls.commit[rig.calls.commit.length - 1];
  assert.equal(lastCommit.jobId, "job-2", "Save committed the same job");
  assert.equal(lastCommit.image, "data:image/png;base64,job-2", "Save committed the same bytes");
  assert.equal(rig.controller.getState().lastAnnouncement.seq, 1);
  assert.equal(rig.timerCount(), 0, "heartbeat stopped after the save");
});

test("a recovered head continues to the full body through the same run (manual reserve)", async () => {
  const rig = makeRig({ commitFailsAt: [1] });
  rig.server.artView = onlyNpcArt();
  rig.live.portraitMode = { status: "ready", mode: "two" };
  rig.push();
  await waitFor(() => rig.controller.getState().phase === "held");
  const status = rig.controller.getState().targetStatuses[autoTargetKey({ kind: "person", id: "npc:1" })];
  assert.equal(status.kind, "commit_failed", "no head committed yet");
  assert.equal(status.actionLabel, "Save painting");
  await rig.controller.saveHeldPainting();
  await waitFor(() => rig.controller.getState().phase === "idle");
  await waitForQuiescence(rig);
  // The explicit recovery continues with a MANUAL full-body reserve naming the
  // recovered head (claims never block it; the server skips the stop check).
  assert.deepEqual(
    rig.calls.reserveAuto.map((call) => call.options),
    [{ framing: null, referenceAssetId: null }],
  );
  assert.equal(rig.calls.reserveManual.length, 1);
  assert.deepEqual(rig.calls.reserveManual[0].options, {
    framing: "full-body",
    referenceAssetId: "asset-1",
  });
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
  await waitForQuiescence(rig);
  assert.equal(rig.calls.commit.length, 1, "the started paid request settled honestly");
  assert.equal(rig.controller.getState().lastAnnouncement.seq, 1);
  assert.equal(rig.calls.reserveAuto.length, 1, "no next target while the dialog is open");
  // Reopening the gate lets the queue continue with the next planned target.
  rig.push({ paintDialogOpen: false });
  await waitFor(() => rig.calls.reserveAuto.length === 2);
});

test("Portraits read fails closed: person targets wait for a ready read, place targets never do", async () => {
  const rig = makeRig();
  rig.live.portraitMode = { status: "loading" };
  rig.push();
  await waitFor(() => rig.calls.generate.length === 1 && rig.controller.getState().phase === "idle");
  await waitForQuiescence(rig);
  assert.deepEqual(
    rig.calls.reserveAuto.map((call) => call.target),
    [{ kind: "place", placeKey: "river dock" }],
    "only the place ran while Portraits was unread",
  );
  rig.push({ portraitMode: { status: "error", message: "unreadable" } });
  await waitForQuiescence(rig);
  assert.equal(rig.calls.reserveAuto.length, 1, "an error read still runs no person target");
  rig.push({ portraitMode: { status: "ready", mode: "one" } });
  await waitFor(() => rig.calls.generate.length === 3 && rig.controller.getState().phase === "idle");
  await waitForQuiescence(rig);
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
  await waitForQuiescence(rig);
  assert.equal(rig.calls.reserveAuto.length, 0);
  rig.server.artView = artView({ turnId: OTHER_TURN_ID });
  rig.push({ headTurn: headTurn() });
  await waitForQuiescence(rig);
  assert.equal(rig.calls.reserveAuto.length, 0, "a turn-mismatched art read plans nothing");
  assert.equal(rig.calls.generate.length, 0);
});

test("transient reserve failure halts honestly with no durable stop and no loop", async () => {
  const rig = makeRig({ reserveAutoError: new Error("network down") });
  rig.server.artView = onlyPlaceArt();
  rig.push();
  await waitFor(() => rig.controller.getState().phase === "halted");
  await waitForQuiescence(rig);
  const state = rig.controller.getState();
  const status = state.targetStatuses[autoTargetKey({ kind: "place", placeKey: "river dock" })];
  assert.equal(status.kind, "halted");
  assert.equal(status.message, AUTO_COPY.haltedReserve);
  assert.equal(status.actionLabel, "Paint again");
  assert.equal(rig.calls.putArtAuto.length, 0, "no durable stop for a transient failure");
  rig.push();
  await waitForQuiescence(rig);
  assert.equal(rig.calls.reserveAuto.length, 1, "context updates never clear the halt (no loop)");
  // The explicit retry hook re-drives through a manual reserve and completes.
  rig.deps.reserveAutomatic = async () => {
    throw new Error("still down");
  };
  await rig.controller.retryFailedStep();
  await waitFor(() => rig.controller.getState().phase === "idle");
  await waitForQuiescence(rig);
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
  await waitForQuiescence(rig);
  const state = rig.controller.getState();
  assert.equal(state.held.image, "data:image/png;base64,held");
  const status = state.targetStatuses[autoTargetKey({ kind: "place", placeKey: "river dock" })];
  assert.equal(status.kind, "commit_failed");
  assert.equal(status.actionLabel, "Save painting");
  assert.equal(rig.calls.commit.length, 0, "the held bytes were not committed automatically");
  rig.failHeartbeat = false;
  await rig.controller.saveHeldPainting();
  await waitFor(() => rig.controller.getState().phase === "idle");
  await waitForQuiescence(rig);
  assert.equal(rig.calls.commit.length, 1);
  assert.equal(rig.calls.commit[0].image, "data:image/png;base64,held", "same bytes committed");
  assert.equal(rig.calls.generate.length, 1, "no new generation");
});

// --- Regression: pre-paid gates (review finding 2) ---------------------------

test("parked review gate closure on confirm: no paid call, automatic re-park on reopen", async () => {
  const rig = makeRig();
  rig.server.artView = onlyPlaceArt();
  rig.live.reviewBeforeSend = true;
  rig.push();
  await waitFor(() => rig.controller.getState().phase === "ready_review");
  rig.push({ paintDialogOpen: true });
  rig.controller.confirmReview();
  await waitForQuiescence(rig);
  assert.equal(rig.calls.generate.length, 0, "confirm against a closed gate makes no paid call");
  assert.equal(rig.controller.getState().phase, "paused");
  assert.equal(rig.controller.getState().notice.kind, "gate_closed");
  // Reopening continues automatically: the re-driven run parks at review again.
  rig.push({ paintDialogOpen: false });
  await waitFor(() => rig.controller.getState().phase === "ready_review");
  assert.equal(rig.calls.generate.length, 0, "the re-driven run parks at review again");
  rig.controller.confirmReview();
  await waitFor(() => rig.controller.getState().phase === "idle");
  await waitForQuiescence(rig);
  assert.deepEqual(rig.calls.generate, ["job-1"]);
  assert.equal(rig.calls.commit.length, 1);
});

test("inter-step gate closure between head and full body: no second reserve, head preserved", async () => {
  const rig = makeRig({ closeGateAfterCommit: 1 });
  rig.server.artView = onlyNpcArt();
  rig.live.portraitMode = { status: "ready", mode: "two" };
  rig.push();
  await waitForQuiescence(rig);
  assert.equal(rig.calls.commit.length, 1, "the head committed");
  assert.equal(rig.calls.generate.length, 1, "no full-body generation against the closed gate");
  assert.equal(rig.calls.reserveAuto.length, 1, "no full-body reserve against the closed gate");
  assert.equal(rig.controller.getState().phase, "paused");
  assert.equal(rig.controller.getState().notice.kind, "gate_closed");
  // Reopening continues automatically at the full-body step with the head reference.
  rig.push({ paintDialogOpen: false });
  await waitFor(() => rig.controller.getState().phase === "idle");
  await waitForQuiescence(rig);
  assert.equal(rig.calls.reserveAuto.length, 2);
  assert.deepEqual(rig.calls.reserveAuto[1].options, {
    framing: "full-body",
    referenceAssetId: "asset-1",
  });
  assert.equal(rig.calls.generate.length, 2);
  assert.equal(rig.calls.commit.length, 2);
  assert.equal(rig.controller.getState().lastAnnouncement.seq, 1);
});

// --- Regression: stale async merge (review finding 3) ------------------------

test("deferred refresh merges server fields into the latest context without restoring caller gates", async () => {
  const refresh = deferred();
  const rig = makeRig({ refreshDeferreds: [refresh] });
  rig.push();
  await waitFor(() => rig.calls.refresh.length === 1);
  // The player opens a manual dialog while the completion refresh is in flight.
  rig.push({ paintDialogOpen: true });
  refresh.resolve();
  await waitForQuiescence(rig);
  assert.equal(
    rig.calls.reserveAuto.length,
    1,
    "the newer caller gate was not reverted by the stale refresh",
  );
  assert.equal(rig.controller.getState().phase, "idle");
  rig.push({ paintDialogOpen: false });
  await waitFor(() => rig.calls.reserveAuto.length === 2);
});

test("refresh epoch fencing: an older overlapping refresh never overwrites a newer merge", async () => {
  const first = deferred();
  const second = deferred();
  const rig = makeRig({
    refreshDeferreds: [first, second],
    generateFailsAt: [1],
    putArtAutoError: new Error("put failed"),
  });
  rig.server.artView = onlyPlaceArt();
  rig.live.reviewBeforeSend = true;
  rig.push();
  await waitFor(() => rig.controller.getState().phase === "ready_review");
  // Resume starts refresh #1 (epoch 1), snapshotting the unstopped document.
  void rig.controller.resume();
  await waitFor(() => rig.calls.refresh.length === 1);
  // The newer read (refresh #2, started by the failed generation inside
  // connection confirmation) snapshots the capacity-stopped document.
  rig.server.artAuto = {
    artAuto: { paintAutomatically: true, claims: [], stopped: { reason: "capacity_reached", at: AT } },
    revision: 5,
  };
  rig.controller.confirmReview();
  await waitFor(() => rig.calls.refresh.length === 2);
  second.resolve();
  await waitFor(() => rig.controller.getState().stopped !== null);
  first.resolve();
  await waitForQuiescence(rig);
  const state = rig.controller.getState();
  assert.equal(state.stopped.reason, "capacity_reached", "the older refresh was discarded");
  assert.equal(state.phase, "stopped");
  assert.equal(rig.calls.generate.length, 1);
});

test("putArtAuto merge fencing: a late stop write never regresses a newer context", async () => {
  const put = deferred();
  const rig = makeRig({ generateFailsAt: [1], putArtAutoDeferred: put });
  rig.server.artView = onlyPlaceArt();
  rig.push();
  await waitFor(() => rig.calls.putArtAuto.length === 1);
  // A newer context push arrives while the stop write is in flight.
  rig.server.artAuto = {
    artAuto: { paintAutomatically: true, claims: [], stopped: null },
    revision: 5,
  };
  rig.push({});
  put.resolve();
  await waitForQuiescence(rig);
  const state = rig.controller.getState();
  assert.equal(state.stopped, null, "the late write was fenced out by the revision check");
  assert.equal(state.phase, "halted", "the record stays parked without a derived stop");
});

// --- Regression: wrong-job retry and occupancy (review findings 1 and 4) -----

test("two consecutive failures then retry: recovery is never inherited across targets", async () => {
  const rig = makeRig({ heartbeatFailsAt: [1], generateFailsAt: [1], reserveAutoFailsAt: [2] });
  // Place and player are planned; npc:1 already has art.
  rig.server.artView = artView({ portraits: { "npc:1": portrait(["u"]) } });
  rig.push();
  // Failure 1: the place run's pre-request heartbeat fails with its job retained.
  await waitFor(() => rig.controller.getState().phase === "halted");
  await waitForQuiescence(rig);
  assert.equal(rig.controller.getState().failure.job.jobId, "job-1");
  assert.equal(rig.controller.getState().failure.kind, "halted");
  // Resume re-drives the place job; its generation then fails (durable stop).
  await rig.controller.resume();
  await waitFor(() => rig.controller.getState().phase === "stopped");
  await waitForQuiescence(rig);
  assert.equal(rig.calls.putArtAuto[0].stopped.reason, "generation_failed");
  // Resume clears the stop and the pump moves to the player target, whose
  // reserve fails transiently with no job of its own.
  await rig.controller.resume();
  await waitFor(() => rig.controller.getState().phase === "halted");
  await waitForQuiescence(rig);
  const placeStatus =
    rig.controller.getState().targetStatuses[autoTargetKey({ kind: "place", placeKey: "river dock" })];
  assert.equal(placeStatus.kind, "generation_failed", "the failure line stays as history");
  assert.equal(placeStatus.actionLabel, null, "a cleared record leaves no dead action button");
  const failure = rig.controller.getState().failure;
  assert.equal(failure.target.id, "player");
  assert.equal(failure.job, null, "the player failure inherited no job from the place failure");
  // The retry reserves manually for the player and never re-drives job-1.
  await rig.controller.retryFailedStep();
  await waitFor(() => rig.controller.getState().phase === "idle");
  await waitForQuiescence(rig);
  assert.equal(rig.calls.reserveManual.length, 1);
  assert.equal(rig.calls.reserveManual[0].target.id, "player");
  assert.deepEqual(rig.calls.generate, ["job-1", "job-2"]);
});

test("Retry and Save are mutually exclusive with active work and with each other", async () => {
  // Parked held: Retry no-ops; two concurrent Saves produce one commit sequence.
  const held = makeRig({ commitFailsAt: [1] });
  held.server.artView = onlyPlaceArt();
  held.push();
  await waitFor(() => held.controller.getState().phase === "held");
  await waitForQuiescence(held);
  void held.controller.retryFailedStep();
  await waitForQuiescence(held);
  assert.equal(held.calls.reserveManual.length, 0, "Retry no-ops while held");
  assert.equal(held.calls.generate.length, 1);
  void held.controller.saveHeldPainting();
  void held.controller.saveHeldPainting();
  await waitFor(() => held.controller.getState().phase === "idle");
  await waitForQuiescence(held);
  assert.equal(held.calls.commit.length, 2, "exactly one Save commit sequence ran");
  assert.equal(held.calls.generate.length, 1, "no new generation");
  // Active run: both actions no-op.
  const generation = deferred();
  const running = makeRig({ generateDeferred: generation });
  running.push();
  await waitFor(() => running.calls.generate.length === 1);
  void running.controller.saveHeldPainting();
  void running.controller.retryFailedStep();
  generation.resolve({ image: "data:image/png;base64,x", prompt: "prompt-1" });
  await waitForQuiescence(running);
  assert.equal(running.calls.reserveManual.length, 0);
  assert.equal(running.calls.commit.length, 1, "the active run completed undisturbed");
});

test("failure handling keeps the run occupied through durable-stop work", async () => {
  const put = deferred();
  const rig = makeRig({ generateFailsAt: [1], putArtAutoDeferred: put });
  rig.server.artView = onlyPlaceArt();
  rig.push();
  await waitFor(() => rig.calls.putArtAuto.length === 1);
  // While the stop write is in flight the record still occupies the controller:
  // a context push must not start the next paid target.
  rig.push({});
  for (let index = 0; index < 10; index += 1) await new Promise((resolve) => setImmediate(resolve));
  assert.equal(rig.calls.reserveAuto.length, 1, "no next target started during stop recording");
  put.resolve();
  await waitForQuiescence(rig);
  assert.equal(rig.controller.getState().phase, "stopped");
  assert.equal(rig.calls.reserveAuto.length, 1);
});

// --- Regression: chain scope (review finding 5) ------------------------------

test("sibling line re-evaluates the same NPC id; the same chain stays claimed", async () => {
  const rig = makeRig({ chainOf: (id) => new Set([id]) });
  rig.server.artView = onlyNpcArt();
  rig.push();
  await waitFor(() => rig.controller.getState().phase === "idle");
  await waitForQuiescence(rig);
  assert.equal(rig.calls.reserveAuto.length, 1);
  assert.equal(rig.calls.generate.length, 1);
  // A sibling line head with the same NPC id (a different person): the
  // in-memory settled cache resets on the head change and the chain-scoped
  // server claim does not match, so the target is planned and painted again.
  rig.live.headTurn = headTurn({ id: OTHER_TURN_ID });
  rig.server.artView = onlyNpcArt(OTHER_TURN_ID);
  rig.push({});
  await waitFor(() => rig.calls.generate.length === 2);
  await waitForQuiescence(rig);
  assert.equal(rig.calls.reserveAuto.length, 2, "the sibling line re-planned the same NPC id");
  assert.equal(rig.calls.reserveAuto[1].atTurnId, OTHER_TURN_ID);
  // A descendant head on the SAME chain: the server claim matches and skips.
  rig.live.headTurn = headTurn({ id: THIRD_TURN_ID });
  rig.server.artView = onlyNpcArt(THIRD_TURN_ID);
  rig.deps.reserveAutomatic = (() => {
    const original = rig.deps.reserveAutomatic;
    return async (target, atTurnId, options) => {
      if (atTurnId === THIRD_TURN_ID) {
        rig.calls.reserveAuto.push({ target, atTurnId, options });
        return { outcome: "already_claimed", claim: { target, atTurnId: TURN_ID } };
      }
      return original(target, atTurnId, options);
    };
  })();
  rig.push({});
  await waitForQuiescence(rig);
  assert.equal(rig.calls.reserveAuto.length, 3, "the same-chain head tried the reserve once");
  assert.equal(rig.calls.generate.length, 2, "the chain-scoped claim suppressed the duplicate");
  assert.equal(rig.controller.getState().phase, "idle");
});

// --- Regression: partial-head copy (review finding 6) ------------------------

test("full-body reserve failure after a committed head uses the shared partial policy", async () => {
  const rig = makeRig({ reserveAutoFailsAt: [2] });
  rig.server.artView = onlyNpcArt();
  rig.live.portraitMode = { status: "ready", mode: "two" };
  rig.push();
  await waitFor(() => rig.controller.getState().phase === "halted");
  await waitForQuiescence(rig);
  const state = rig.controller.getState();
  const status = state.targetStatuses[autoTargetKey({ kind: "person", id: "npc:1" })];
  assert.equal(status.kind, "two_image_partial");
  assert.ok(status.message.startsWith(HEAD_SAVED_FULL_BODY_FAILED_COPY));
  assert.ok(!/unchanged/iu.test(status.message), "never claims existing art is unchanged");
  assert.equal(status.actionLabel, "Paint the full body");
  assert.equal(state.failure.headAssetId, "asset-1");
  assert.equal(state.failure.stepIndex, 1);
  assert.equal(rig.calls.putArtAuto.length, 0, "a transient reserve failure records no stop");
  // The retry continues at the full-body step with the head reference.
  await rig.controller.retryFailedStep();
  await waitFor(() => rig.controller.getState().phase === "idle");
  await waitForQuiescence(rig);
  assert.equal(rig.calls.reserveManual.length, 1);
  assert.deepEqual(rig.calls.reserveManual[0].options, {
    framing: "full-body",
    referenceAssetId: "asset-1",
  });
});

test("full-body preview failure after a committed head uses the shared partial policy", async () => {
  const rig = makeRig({ previewFailsAt: [2] });
  rig.server.artView = onlyNpcArt();
  rig.live.portraitMode = { status: "ready", mode: "two" };
  rig.push();
  await waitFor(() => rig.controller.getState().phase === "halted");
  await waitForQuiescence(rig);
  const state = rig.controller.getState();
  const status = state.targetStatuses[autoTargetKey({ kind: "person", id: "npc:1" })];
  assert.equal(status.kind, "two_image_partial");
  assert.ok(status.message.startsWith(HEAD_SAVED_FULL_BODY_FAILED_COPY));
  assert.ok(!/unchanged/iu.test(status.message));
  assert.equal(status.actionLabel, "Paint the full body");
  assert.equal(state.failure.headAssetId, "asset-1");
  assert.ok(state.failure.job !== null, "the full-body job is preserved for the retry");
  assert.equal(rig.calls.putArtAuto.length, 0, "a preview failure records no durable stop");
});

test("full-body connection failure after a committed head never claims art unchanged", async () => {
  const rig = makeRig();
  rig.server.artView = onlyNpcArt();
  rig.live.portraitMode = { status: "ready", mode: "two" };
  // The head reserve succeeds; only the full-body reserve sees the error.
  let reserves = 0;
  const base = rig.deps.reserveAutomatic;
  rig.deps.reserveAutomatic = async (target, atTurnId, options) => {
    reserves += 1;
    if (reserves === 2) {
      throw {
        mapped: { code: "connection_missing", kind: "request", message: "Choose an Image connection" },
      };
    }
    return base(target, atTurnId, options);
  };
  rig.push();
  await waitFor(() => rig.controller.getState().phase === "stopped");
  await waitForQuiescence(rig);
  const state = rig.controller.getState();
  const status = state.targetStatuses[autoTargetKey({ kind: "person", id: "npc:1" })];
  assert.equal(status.kind, "connection_gone");
  assert.ok(status.message.startsWith(HEAD_SAVED_FULL_BODY_FAILED_COPY));
  assert.ok(!/unchanged/iu.test(status.message));
  assert.equal(status.actionLabel, null);
  assert.equal(state.failure.headAssetId, "asset-1", "the committed head is preserved");
  assert.deepEqual(rig.calls.putArtAuto[0].stopped.reason, "connection_lost");
});

// --- Regression: permanent commit refusals (review finding 7) ----------------

test("permanent commit refusals offer no Save and preserve the committed head", async () => {
  for (const commitError of [
    { mapped: { kind: "validation", message: "invalid image" } },
    { mapped: { kind: "conflict", message: "target changed" } },
  ]) {
    const rig = makeRig();
    rig.server.artView = onlyNpcArt();
    rig.live.portraitMode = { status: "ready", mode: "two" };
    // The head commit succeeds; every full-body commit is refused permanently
    // (a conflict also exhausts the shared one-time CAS recovery).
    let commits = 0;
    const base = rig.deps.commitAtRevision;
    rig.deps.commitAtRevision = async (job, image, revision) => {
      commits += 1;
      if (commits >= 2) throw commitError;
      return base(job, image, revision);
    };
    rig.push();
    await waitFor(() => rig.controller.getState().phase === "halted");
    await waitForQuiescence(rig);
    const state = rig.controller.getState();
    assert.equal(state.held, null, "no held bytes are offered for a permanent refusal");
    assert.equal(state.failure.actionLabel, null, "no endless Save offering");
    assert.equal(state.failure.headAssetId, "asset-1", "the committed head is preserved");
    const status = state.targetStatuses[autoTargetKey({ kind: "person", id: "npc:1" })];
    assert.equal(status.actionLabel, null);
    assert.ok(status.message.startsWith(HEAD_SAVED_FULL_BODY_FAILED_COPY));
    // Save is a no-op against the parked halted record.
    const commitsBefore = rig.calls.commit.length;
    await rig.controller.saveHeldPainting();
    await waitForQuiescence(rig);
    assert.equal(rig.calls.commit.length, commitsBefore, "Save no-ops without held bytes");
  }
});

// --- Regression: stop recording and Resume (review finding 8) ----------------

test("stop CAS conflict retries once against the latest revision; a failed stop stays honest", async () => {
  const conflicted = makeRig({ generateFailsAt: [1], putArtAutoConflictsOnce: true });
  conflicted.server.artView = onlyPlaceArt();
  conflicted.push();
  await waitFor(() => conflicted.controller.getState().phase === "stopped");
  await waitForQuiescence(conflicted);
  assert.equal(conflicted.calls.putArtAuto.length, 2, "one CAS retry against the latest revision");
  assert.equal(conflicted.controller.getState().stopped.reason, "generation_failed");

  const failed = makeRig({ generateFailsAt: [1], putArtAutoError: new Error("put failed") });
  failed.server.artView = onlyPlaceArt();
  failed.push();
  await waitFor(() => failed.controller.getState().phase === "halted");
  await waitForQuiescence(failed);
  assert.equal(failed.controller.getState().notice.message, AUTO_COPY.stopUnrecorded);
  assert.equal(failed.controller.getState().stopped, null, "no stop was recorded");
  // The unrecorded stop is player-visible without erasing the parked failure:
  // the entry keeps the failure kind, message, retry action, and cause detail,
  // and carries the stop notice in its detail slot; the live region announces
  // the notice once.
  const failedState = failed.controller.getState();
  const failedKey = autoTargetKey({ kind: "place", placeKey: "river dock" });
  const failedStatus = failedState.targetStatuses[failedKey];
  assert.equal(failedStatus?.kind, "generation_failed", "the parked failure kind stays");
  assert.equal(failedStatus?.message, AUTO_COPY.generationFailed, "the parked failure message stays");
  assert.equal(failedStatus?.actionLabel, AUTO_COPY.generationFailedAction, "the retry action stays");
  assert.equal(
    failedStatus?.detail,
    `generation failed ${AUTO_COPY.stopUnrecorded}`,
    "the prior cause detail is preserved and the stop notice is appended",
  );
  assert.equal(failedState.lastAnnouncement?.message, AUTO_COPY.stopUnrecorded);
});

test("unsuccessful Resume keeps the stop recorded and starts nothing", async () => {
  const rig = makeRig({ putArtAutoError: new Error("put failed") });
  rig.server.artAuto = {
    artAuto: { paintAutomatically: true, claims: [], stopped: { reason: "capacity_reached", at: AT } },
    revision: 3,
  };
  rig.push();
  await waitFor(() => rig.controller.getState().phase === "stopped");
  await rig.controller.resume();
  await waitForQuiescence(rig);
  const state = rig.controller.getState();
  assert.equal(state.phase, "stopped");
  assert.equal(state.stopped.reason, "capacity_reached", "the stop stays recorded and visible");
  assert.equal(rig.calls.reserveAuto.length, 0, "nothing starts while the stop stands");
});

// --- Regression: quiescence-aware dispose (review finding 8) -----------------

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
  await waitForQuiescence(rig);
  assert.equal(rig.controller.getState().phase, "disposed");
  assert.equal(rig.calls.commit.length, 0, "a stale job never commits");
  assert.equal(rig.controller.getState().held, null, "a stale job never retains bytes");
  assert.equal(rig.controller.getState().lastAnnouncement, null);
  assert.deepEqual(rig.controller.getState().targetStatuses, {}, "no stale status line survives");

  // Disposing a parked review declines it: no paid call.
  const review = makeRig();
  review.live.reviewBeforeSend = true;
  review.push();
  await waitFor(() => review.controller.getState().phase === "ready_review");
  review.controller.dispose();
  await waitForQuiescence(review);
  assert.equal(review.controller.getState().phase, "disposed");
  assert.equal(review.calls.generate.length, 0);
});

// --- Follow-up re-review: pre-paid currency (finding 1) ---------------------

test("head null or change before the paid request never re-drives the old reserved job", async () => {
  for (const where of ["preview", "review", "heartbeat"]) {
    for (const head of [null, OTHER_TURN_ID, "switch-off"]) {
      const point = deferred();
      const rig = makeRig({ [where + "Deferred"]: point });
      rig.server.artView = onlyPlaceArt();
      rig.live.reviewBeforeSend = where === "review";
      rig.push();
      if (where === "preview") {
        await waitFor(() => rig.calls.preview.length === 1);
      } else if (where === "heartbeat") {
        await waitFor(() => rig.calls.heartbeat.length === 1);
      } else {
        await waitFor(() => rig.controller.getState().phase === "ready_review");
      }
      if (head === "switch-off") rig.server.artAuto.artAuto.paintAutomatically = false;
      rig.push(head === "switch-off" ? {} : { headTurn: head === null ? null : headTurn({ id: head }) });
      if (where === "review") await rig.controller.confirmReview();
      else point.resolve();
      await waitForQuiescence(rig);
      const label = `${where} + head ${head}`;
      const notice = rig.controller.getState().notice;
      assert.equal(rig.calls.generate.length, 0, `${label}: no paid call`);
      assert.equal(rig.calls.commit.length, 0, `${label}: no commit`);
      assert.equal(rig.calls.reserveAuto.length, 1, `${label}: no new reserve`);
      assert.equal(rig.calls.putArtAuto.length, 0, `${label}: no durable stop`);
      assert.equal(rig.controller.getState().phase, "idle", `${label}: the run dropped`);
      assert.equal(notice?.kind ?? null, head === "switch-off" ? null : "head_changed", label);
      if (head !== "switch-off") assert.equal(notice.message, AUTO_COPY.headChangedAfterReview);
    }
  }
});

test("inter-step currency: a head change settles the head commit and reserves nothing more", async () => {
  const rig = twoImageRig({ changeHeadAfterCommit: 1 });
  rig.push();
  await waitForQuiescence(rig);
  assert.equal(rig.calls.commit.length, 1, "the started head commit settled honestly");
  assert.equal(rig.calls.generate.length, 1, "no full-body generation");
  assert.equal(rig.calls.reserveAuto.length, 1, "no full-body reserve after the head change");
  assert.equal(rig.calls.putArtAuto.length, 0, "a currency drop records no durable stop");
  assert.equal(rig.controller.getState().phase, "idle");
  assert.equal(rig.controller.getState().notice.kind, "head_changed");
  // The head-saved/full-body-skipped outcome is visible: a target status line
  // and a live-region announcement, not just the hidden notice.
  const status = rig.controller.getState().targetStatuses[autoTargetKey({ kind: "person", id: "npc:1" })];
  assert.equal(status.kind, "two_image_partial");
  assert.equal(status.message, AUTO_COPY.fullBodySkippedAfterHead);
  assert.equal(status.actionLabel, null);
  assert.equal(rig.controller.getState().lastAnnouncement.message, AUTO_COPY.fullBodySkippedAfterHead);
});

test("connection removal or replacement: distinct policies, and the retry never re-drives the old job", async () => {
  // Removal before the paid request: durable connection_lost stop, no paid call.
  for (const where of ["preview", "heartbeat"]) {
    const point = deferred();
    const rig = makeRig({ [where + "Deferred"]: point });
    rig.server.artView = onlyPlaceArt();
    rig.push();
    await waitFor(() => rig.calls[where].length === 1);
    rig.server.campaign = { ...rig.server.campaign, imageConnectionId: null };
    rig.push({});
    point.resolve();
    await waitFor(() => rig.controller.getState().phase === "stopped");
    await waitForQuiescence(rig);
    assert.equal(rig.calls.generate.length, 0, "no paid call after the connection was removed");
    assert.equal(rig.calls.commit.length, 0, "no commit after the connection was removed");
    assert.equal(rig.calls.putArtAuto[0].stopped.reason, "connection_lost");
  }
  // Replacement before the paid request: halt with no reusable job; the retry
  // re-bases onto the current connection and reserves fresh.
  for (const where of ["preview", "heartbeat"]) {
    const point = deferred();
    const rig = makeRig({ [where + "Deferred"]: point });
    rig.server.artView = onlyPlaceArt();
    rig.push();
    await waitFor(() => rig.calls[where].length === 1);
    rig.server.campaign = { ...rig.server.campaign, imageConnectionId: "image-2" };
    rig.push({});
    point.resolve();
    await waitFor(() => rig.controller.getState().phase === "halted");
    await waitForQuiescence(rig);
    const state = rig.controller.getState();
    const status = state.targetStatuses[autoTargetKey({ kind: "place", placeKey: "river dock" })];
    assert.equal(rig.calls.generate.length, 0, "the old connection's job never generates");
    assert.equal(rig.calls.commit.length, 0, "the old connection's job never commits");
    assert.equal(status.message, AUTO_COPY.haltedConnectionChanged);
    assert.equal(state.failure.job, null, "no reusable job across a connection change");
    assert.equal(rig.calls.putArtAuto.length, 0, "no durable stop for a settings change");
    await rig.controller.retryFailedStep();
    await waitFor(() => rig.controller.getState().phase === "idle");
    await waitForQuiescence(rig);
    assert.equal(rig.calls.reserveManual.length, 1);
    assert.deepEqual(rig.calls.generate, ["job-2"], "a fresh job on the new connection");
  }
  // Replacement inter-step after a committed head: the head commit settles,
  // the partial policy applies, and the retry continues the full body.
  {
    const rig = twoImageRig({ changeConnectionAfterCommit: 1 });
    rig.push();
    await waitFor(() => rig.controller.getState().phase === "halted");
    await waitForQuiescence(rig);
    const state = rig.controller.getState();
    const status = state.targetStatuses[autoTargetKey({ kind: "person", id: "npc:1" })];
    assert.equal(rig.calls.commit.length, 1, "the head commit settled honestly");
    assert.equal(rig.calls.reserveAuto.length, 1, "no full-body reserve on the old connection");
    assert.equal(status.kind, "two_image_partial");
    assert.ok(status.message.startsWith(HEAD_SAVED_FULL_BODY_FAILED_COPY));
    assert.ok(status.message.includes("connection changed"));
    assert.equal(status.actionLabel, "Paint the full body");
    assert.equal(state.failure.job, null, "the old connection's job is never re-driven");
    assert.equal(state.failure.headAssetId, "asset-1", "the committed head is preserved");
    assert.equal(rig.calls.putArtAuto.length, 0, "no durable stop for a settings change");
    await rig.controller.retryFailedStep();
    await waitFor(() => rig.controller.getState().phase === "idle");
    await waitForQuiescence(rig);
    assert.equal(rig.calls.reserveManual.length, 1);
    assert.deepEqual(rig.calls.reserveManual[0].options, {
      framing: "full-body",
      referenceAssetId: "asset-1",
    });
    assert.deepEqual(rig.calls.generate, ["job-1", "job-2"]);
  }
});

test("a started paid request settles honestly across a head change", async () => {
  const generation = deferred();
  const rig = makeRig({ generateDeferred: generation });
  rig.server.artView = onlyPlaceArt();
  rig.push();
  await waitFor(() => rig.calls.generate.length === 1);
  rig.live.headTurn = headTurn({ id: OTHER_TURN_ID });
  rig.server.artView = artView({
    turnId: OTHER_TURN_ID,
    place: { url: "/art/place" },
    portraits: { player: portrait(["u"]), "npc:1": portrait(["u"]) },
  });
  rig.push({});
  generation.resolve({ image: "data:image/png;base64,late", prompt: "prompt-1" });
  await waitFor(() => rig.controller.getState().phase === "idle");
  await waitForQuiescence(rig);
  assert.equal(rig.calls.commit.length, 1, "the already-started paid request committed");
  assert.equal(rig.calls.generate.length, 1);
  assert.equal(rig.calls.reserveAuto.length, 1, "nothing new started at the new head");
  assert.equal(rig.controller.getState().lastAnnouncement.seq, 1);
});

test("retry after a head change never re-drives the old head's job: fresh manual reserve at the current head", async () => {
  const rig = makeRig({ generateFailsAt: [1] });
  rig.server.artView = onlyPlaceArt();
  rig.push();
  await waitFor(() => rig.controller.getState().phase === "stopped");
  await waitForQuiescence(rig);
  assert.equal(rig.controller.getState().failure.job.jobId, "job-1");
  // The player moves to a sibling head before retrying.
  rig.live.headTurn = headTurn({ id: OTHER_TURN_ID });
  rig.server.artView = artView({
    turnId: OTHER_TURN_ID,
    portraits: { player: portrait(["u"]), "npc:1": portrait(["u"]) },
  });
  rig.push({});
  await rig.controller.retryFailedStep();
  await waitFor(() => rig.controller.getState().phase === "idle");
  await waitForQuiescence(rig);
  // job-1 generated exactly once (its original head-A failure), never re-driven
  // on head B; the retry reserved fresh manually at the current head.
  assert.deepEqual(rig.calls.generate, ["job-1", "job-2"]);
  assert.equal(rig.calls.reserveManual.length, 1);
  assert.equal(rig.calls.reserveManual[0].atTurnId, OTHER_TURN_ID, "fresh reserve at the current head");
  assert.equal(rig.calls.commit[rig.calls.commit.length - 1].jobId, "job-2", "only the fresh job committed");
  assert.equal(rig.controller.getState().lastAnnouncement.seq, 1, "no false completion");
});

// --- Follow-up re-review: ordinary gates continue automatically (finding 2) --

test("ordinary gate reopening continues automatically with no Resume and no durable stop", async () => {
  // The navigation gates from the binding run-gate list: Art hidden in Look
  // (lookArtShown) and leaving the live Play page (isLivePlayPage). The
  // paintAutomatically settings switch is a deliberate player action, not an
  // ordinary gate: it drops the run honestly, and the server claims it
  // recorded at reserve are never removed, so re-enabling cannot repaint the
  // dropped target (the re-plan answers already_claimed).
  for (const [gate, where] of [
    ["lookArtShown", "preview"],
    ["isLivePlayPage", "preview"],
    ["isLivePlayPage", "heartbeat"],
  ]) {
    const point = deferred();
    const rig = makeRig({ [where + "Deferred"]: point });
    rig.server.artView = onlyPlaceArt();
    rig.push();
    await waitFor(() => rig.calls[where].length === 1);
    rig.push({ [gate]: false });
    point.resolve();
    await waitForQuiescence(rig);
    assert.equal(rig.calls.generate.length, 0, `${gate}@${where}: no paid call against the closed gate`);
    assert.equal(rig.calls.commit.length, 0, `${gate}@${where}: no commit against the closed gate`);
    assert.equal(rig.calls.putArtAuto.length, 0, `${gate}@${where}: no durable stop`);
    // The gate parks the run and keeps the reservation heartbeat; reopening
    // continues AUTOMATICALLY, re-driving the preserved job. No Resume call.
    assert.equal(rig.controller.getState().phase, "paused", `${gate}@${where}: parked`);
    assert.equal(rig.controller.getState().notice.kind, "gate_closed");
    assert.equal(rig.timerCount(), 1, `${gate}@${where}: a non-dialog gate keeps the heartbeat`);
    rig.push({ [gate]: true });
    await waitFor(() => rig.controller.getState().phase === "idle");
    await waitForQuiescence(rig);
    assert.equal(rig.calls.reserveAuto.length, 1, `${gate}@${where}: the preserved job was re-driven`);
    assert.deepEqual(rig.calls.generate, ["job-1"]);
    assert.equal(rig.calls.commit.length, 1, `${gate}@${where}: completed without any Resume call`);
  }
});

test("a manual-dialog yield frees the one server reservation at its TTL (bounded)", async () => {
  const rig = await yieldedRig();
  assert.equal(rig.controller.getState().phase, "paused");
  assert.equal(rig.controller.getState().notice.kind, "gate_closed");
  assert.equal(rig.calls.generate.length, 0, "no paid request after the gate closed");
  assert.equal(rig.calls.commit.length, 0);
  assert.equal(rig.timerCount(), 0, "the yield stops the pre-paid heartbeat");
  // The real server holds ONE reservation per campaign: a manual Paint reserve
  // is busy while the yielded automatic reservation is unexpired.
  const target = { kind: "place", placeKey: "river dock" };
  const options = { framing: null, referenceAssetId: null };
  await assert.rejects(rig.deps.reserveManual(target, TURN_ID, options), (cause) => {
    return cause?.mapped?.kind === "conflict";
  });
  // Bounded: at the reservation's normal TTL the manual reserve succeeds — no
  // heartbeat keeps the automatic reservation alive forever.
  rig.advance(EXPIRES_MS + 1);
  const manual = await rig.deps.reserveManual(target, TURN_ID, options);
  assert.equal(manual.jobId, "job-2");
  assert.equal(rig.calls.putArtAuto.length, 0, "the yield records no durable stop");
});

test("auto-continue after a manual-dialog yield: within TTL it completes; past TTL it halts honestly and retry completes", async () => {
  // Within the reservation TTL the re-driven job's heartbeat still holds.
  {
    const rig = await yieldedRig();
    rig.push({ paintDialogOpen: false });
    await waitFor(() => rig.controller.getState().phase === "idle");
    await waitForQuiescence(rig);
    assert.deepEqual(rig.calls.generate, ["job-1"], "the preserved job completed within its TTL");
    assert.equal(rig.calls.reserveAuto.length, 1, "no new reserve");
    assert.equal(rig.calls.commit.length, 1);
    assert.equal(rig.calls.putArtAuto.length, 0);
  }
  // Past the TTL the reservation is gone: the continuation halts honestly with
  // no paid call, and the explicit retry reserves fresh and completes.
  {
    const rig = await yieldedRig();
    rig.advance(EXPIRES_MS + 1);
    rig.push({ paintDialogOpen: false });
    await waitFor(() => rig.controller.getState().phase === "halted");
    await waitForQuiescence(rig);
    const status =
      rig.controller.getState().targetStatuses[autoTargetKey({ kind: "place", placeKey: "river dock" })];
    assert.equal(status.message, AUTO_COPY.haltedHeartbeat);
    assert.equal(status.actionLabel, "Paint again");
    assert.equal(rig.calls.generate.length, 0, "no paid call after the reservation expired");
    assert.equal(rig.calls.putArtAuto.length, 0, "a transient expiry records no durable stop");
    assert.equal(rig.timerCount(), 0);
    await rig.controller.retryFailedStep();
    await waitFor(() => rig.controller.getState().phase === "idle");
    await waitForQuiescence(rig);
    assert.equal(rig.calls.reserveManual.length, 1, "the retry reserves fresh");
    assert.deepEqual(rig.calls.generate, ["job-2"]);
    assert.equal(rig.calls.commit.length, 1);
  }
});

// --- Follow-up re-review: unified completion tail clears the stop (finding 3) -

test("retry then commit failure then Save clears the durable stop (place)", async () => {
  const rig = makeRig({ generateFailsAt: [1], commitFailsAt: [1] });
  rig.server.artView = onlyPlaceArt();
  rig.push();
  await waitFor(() => rig.controller.getState().phase === "stopped");
  await waitForQuiescence(rig);
  assert.equal(rig.calls.putArtAuto[0].stopped.reason, "generation_failed");
  // The explicit retry re-drives the retained job under the stop-gate exemption.
  await rig.controller.retryFailedStep();
  await waitFor(() => rig.controller.getState().phase === "held");
  await waitForQuiescence(rig);
  assert.equal(rig.calls.reserveManual.length, 0, "the unexpired reservation was reused");
  assert.equal(rig.calls.generate.length, 2);
  assert.equal(rig.calls.putArtAuto.length, 1, "the commit failure records no new stop");
  const key = autoTargetKey({ kind: "place", placeKey: "river dock" });
  assert.equal(rig.controller.getState().targetStatuses[key].actionLabel, "Save painting");
  // Save commits the same bytes; the unified completion tail clears the stop.
  await rig.controller.saveHeldPainting();
  await waitFor(() => rig.controller.getState().phase === "idle");
  await waitForQuiescence(rig);
  assert.equal(rig.calls.commit.length, 2);
  assert.equal(rig.calls.generate.length, 2, "Save made no new generation");
  const puts = rig.calls.putArtAuto;
  assert.equal(puts.length, 2);
  assert.equal(puts[1].stopped, null, "the successful Save cleared the durable stop");
  assert.equal(rig.controller.getState().lastAnnouncement.seq, 1);
});

test("retry then head commit failure then Save continues the full body and clears the stop", async () => {
  const rig = twoImageRig({ generateFailsAt: [1], commitFailsAt: [1] });
  rig.push();
  await waitFor(() => rig.controller.getState().phase === "stopped");
  await waitForQuiescence(rig);
  assert.equal(rig.calls.putArtAuto[0].stopped.reason, "generation_failed");
  // Retry re-drives the retained head job; its commit then fails, holding the
  // returned head bytes for Save.
  await rig.controller.retryFailedStep();
  await waitFor(() => rig.controller.getState().phase === "held");
  await waitForQuiescence(rig);
  assert.equal(rig.controller.getState().held.job.jobId, "job-1");
  // Save commits the head; the same run continues to the full body with a
  // MANUAL reserve naming the recovered head, and the completion tail clears
  // the durable stop.
  await rig.controller.saveHeldPainting();
  await waitFor(() => rig.controller.getState().phase === "idle");
  await waitForQuiescence(rig);
  assert.equal(rig.calls.reserveManual.length, 1);
  assert.deepEqual(rig.calls.reserveManual[0].options, {
    framing: "full-body",
    referenceAssetId: "asset-1",
  });
  assert.deepEqual(rig.calls.generate, ["job-1", "job-1", "job-2"]);
  assert.equal(rig.calls.commit.length, 3);
  const puts = rig.calls.putArtAuto;
  assert.equal(puts.length, 2);
  assert.equal(puts[1].stopped, null, "the successful head-continuation Save cleared the stop");
  assert.equal(rig.controller.getState().lastAnnouncement.seq, 1);
});

// --- Follow-up re-review: returned-byte action copy (finding 4) --------------

test("partial heartbeat-held bytes and a failed Save keep the exact Save painting label", async () => {
  const key = autoTargetKey({ kind: "person", id: "npc:1" });
  // Heartbeat-held full-body bytes after a committed head.
  {
    const fullBody = deferred();
    const rig = twoImageRig({ generateDeferreds: [null, fullBody], heartbeatFailsAt: [3] });
    rig.push();
    await waitFor(() => rig.calls.generate.length === 2);
    rig.beatAll();
    await waitFor(() => rig.calls.heartbeat.length === 3);
    fullBody.resolve();
    await waitFor(() => rig.controller.getState().phase === "held");
    await waitForQuiescence(rig);
    const status = rig.controller.getState().targetStatuses[key];
    assert.equal(status.actionLabel, "Save painting");
    assert.ok(status.message.includes("preserved for explicit same-image recovery"));
  }
  // A failed Save (transient) keeps the same label and the same bytes.
  {
    const rig = twoImageRig({ commitFailsAt: [2, 3] });
    rig.push();
    await waitFor(() => rig.controller.getState().phase === "held");
    await waitForQuiescence(rig);
    const image = rig.controller.getState().held.image;
    await rig.controller.saveHeldPainting();
    await waitForQuiescence(rig);
    assert.equal(rig.controller.getState().phase, "held", "a transient Save failure stays held");
    assert.equal(rig.controller.getState().held.image, image, "the same bytes are kept");
    const status = rig.controller.getState().targetStatuses[key];
    assert.equal(status.kind, "two_image_partial");
    assert.equal(status.actionLabel, "Save painting", "the label survives a failed Save");
    await rig.controller.saveHeldPainting();
    await waitFor(() => rig.controller.getState().phase === "idle");
    await waitForQuiescence(rig);
    assert.equal(rig.calls.commit.length, 4);
    assert.equal(rig.calls.generate.length, 2, "no new generation across the Saves");
  }
});

// --- Follow-up re-review: partial prompt-mismatch wording (finding 5) --------

test("a partial prompt mismatch discards the returned bytes with partial-specific wording", async () => {
  const rig = twoImageRig();
  const baseGenerate = rig.deps.generate;
  rig.deps.generate = async (job) => {
    const result = await baseGenerate(job);
    if (rig.calls.generate.length === 2) {
      return { ...result, prompt: "a substitute prompt the job did not ask for" };
    }
    return result;
  };
  rig.push();
  await waitFor(() => rig.controller.getState().phase === "stopped");
  await waitForQuiescence(rig);
  const state = rig.controller.getState();
  const status = state.targetStatuses[autoTargetKey({ kind: "person", id: "npc:1" })];
  assert.equal(status.kind, "two_image_partial");
  assert.ok(status.message.startsWith(HEAD_SAVED_FULL_BODY_FAILED_COPY));
  assert.ok(status.message.includes("discarded"), "says the returned bytes were discarded");
  assert.ok(status.message.includes("saved head is kept"));
  assert.equal(status.detail, null, "the unsafe shared cause is suppressed for a partial mismatch");
  const rendered = `${status.message} ${status.detail ?? ""}`;
  assert.ok(!/unchanged/iu.test(rendered), "no unchanged claim in message or detail");
  // The shared display policy offers no same-bytes Save for destroyed bytes.
  assert.equal(status.actionLabel, null);
  assert.equal(state.held, null, "mismatched bytes are never retained for Save");
  assert.equal(rig.calls.commit.length, 1, "only the head committed");
  assert.equal(rig.calls.putArtAuto[0].stopped.reason, "generation_failed");
});

// --- Parked jobs must not block manual Paint forever ---

test("ready_review parks with the heartbeat stopped; the reservation frees at its TTL for manual Paint", async () => {
  const rig = makeRig({ oneReservation: true });
  rig.server.artView = onlyPlaceArt();
  rig.live.reviewBeforeSend = true;
  rig.push();
  await waitFor(() => rig.controller.getState().phase === "ready_review");
  await waitForQuiescence(rig);
  // The heartbeat stopped while parked: the one-reservation server frees up at
  // the normal TTL, never held forever by the parked review.
  assert.equal(rig.timerCount(), 0, "no heartbeat while parked at ready_review");
  // A manual Paint reserve for another target is busy only until the TTL.
  const target = { kind: "person", id: "player" };
  const options = { framing: null, referenceAssetId: null };
  await assert.rejects(rig.deps.reserveManual(target, TURN_ID, options), (cause) => {
    return cause?.mapped?.kind === "conflict";
  });
  rig.advance(EXPIRES_MS + 1);
  const manual = await rig.deps.reserveManual(target, TURN_ID, options);
  assert.equal(manual.jobId, "job-2", "manual Paint proceeds at the normal bounded TTL");
});

test("held parks with the heartbeat stopped; Save revalidates and commits the same bytes", async () => {
  const rig = makeRig({ commitFailsAt: [1], oneReservation: true });
  rig.server.artView = onlyPlaceArt();
  rig.push();
  await waitFor(() => rig.controller.getState().phase === "held");
  await waitForQuiescence(rig);
  assert.equal(rig.timerCount(), 0, "no heartbeat while held");
  // Save revalidates with a fresh heartbeat (the reservation is still within
  // its TTL) and commits the retained bytes against the same job.
  await rig.controller.saveHeldPainting();
  await waitFor(() => rig.controller.getState().phase === "idle");
  await waitForQuiescence(rig);
  assert.equal(rig.calls.generate.length, 1, "Save made no new generation");
  const lastCommit = rig.calls.commit[rig.calls.commit.length - 1];
  assert.equal(lastCommit.jobId, "job-1", "Save committed the same job");
  assert.equal(lastCommit.image, "data:image/png;base64,job-1", "Save committed the same bytes");
});

test("Confirm with an expired reservation starts a fresh MANUAL run: one paid call, no duplicate", async () => {
  const rig = makeRig({ oneReservation: true });
  rig.server.artView = onlyPlaceArt();
  rig.live.reviewBeforeSend = true;
  rig.push();
  await waitFor(() => rig.controller.getState().phase === "ready_review");
  await waitForQuiescence(rig);
  assert.equal(rig.timerCount(), 0, "heartbeat stopped while parked");
  // Let the reservation expire at its TTL while the review is parked.
  rig.advance(EXPIRES_MS + 1);
  // Confirm revalidates: the heartbeat fails (expired), so the old run stops
  // and a fresh MANUAL run starts for the same target.
  await rig.controller.confirmReview();
  // The fresh run re-parks at review (reviewBeforeSend is still on).
  await waitFor(() => rig.controller.getState().phase === "ready_review");
  await waitForQuiescence(rig);
  assert.equal(rig.calls.reserveManual.length, 1, "a fresh MANUAL reservation was made");
  assert.equal(rig.calls.generate.length, 0, "no paid call before the second confirm");
  // The expired-attempt outcome reached the player through the live region
  // (the fresh run has already taken over the target's status line).
  assert.equal(rig.controller.getState().lastAnnouncement?.message, AUTO_COPY.reservationExpired);
  // The second confirm proceeds with the fresh reservation: exactly one paid call.
  await rig.controller.confirmReview();
  await waitFor(() => rig.controller.getState().phase === "idle");
  await waitForQuiescence(rig);
  assert.equal(rig.calls.generate.length, 1, "exactly one paid request across both confirms");
  assert.equal(rig.calls.commit.length, 1);
});

test("Save with an expired reservation takes a fresh MANUAL reserve and commits the retained bytes", async () => {
  const rig = makeRig({ commitFailsAt: [1], oneReservation: true });
  rig.server.artView = onlyPlaceArt();
  rig.push();
  await waitFor(() => rig.controller.getState().phase === "held");
  await waitForQuiescence(rig);
  const heldImage = rig.controller.getState().held.image;
  // Let the reservation expire while held.
  rig.advance(EXPIRES_MS + 1);
  // Hold the fresh-reserve commit in flight so the surfaced notice is observable.
  const commitGate = deferred();
  const baseCommit = rig.deps.commitAtRevision;
  let commits = 0;
  rig.deps.commitAtRevision = async (job, image, revision) => {
    commits += 1;
    if (commits === 1) await commitGate.promise;
    return baseCommit(job, image, revision);
  };
  // Save revalidates: the heartbeat fails (expired), so a fresh MANUAL reserve
  // is made and the SAME retained bytes are committed against it.
  // Record every emitted snapshot so delivery through the view seam (emit +
  // subscribe) is proven, not only direct getState reads.
  const emitted = [];
  const unsubscribe = rig.controller.subscribe(() => {
    emitted.push(rig.controller.getState());
  });
  const saving = rig.controller.saveHeldPainting();
  await waitFor(() => commits === 1);
  // While the fresh-reserve commit is in flight, the expired-attempt notice is
  // player-visible on the target's status line and in the live region.
  const key = autoTargetKey({ kind: "place", placeKey: "river dock" });
  const midState = rig.controller.getState();
  assert.equal(midState.notice?.kind, "reservation_expired");
  assert.equal(midState.targetStatuses[key]?.message, AUTO_COPY.reservationExpired);
  assert.equal(midState.lastAnnouncement?.message, AUTO_COPY.reservationExpired);
  commitGate.resolve();
  await saving;
  await waitFor(() => rig.controller.getState().phase === "idle");
  await waitForQuiescence(rig);
  assert.equal(rig.calls.reserveManual.length, 1, "a fresh MANUAL reservation was made");
  assert.equal(rig.calls.generate.length, 1, "no new generation: the paid image is preserved");
  const lastCommit = rig.calls.commit[rig.calls.commit.length - 1];
  assert.equal(lastCommit.image, heldImage, "the same retained bytes were committed");
  assert.notEqual(lastCommit.jobId, "job-1", "committed against the fresh job");
  // Delivery through the view seam: at least one EMITTED snapshot carried the
  // notice on the status line and in the live region before the completion
  // erased both (a direct getState read alone would not prove this).
  unsubscribe();
  assert.ok(
    emitted.some(
      (snapshot) =>
        snapshot.targetStatuses[key]?.message === AUTO_COPY.reservationExpired &&
        snapshot.lastAnnouncement?.message === AUTO_COPY.reservationExpired,
    ),
    "an emitted snapshot delivered the notice on the status line and in the live region",
  );
});

// --- Transient errors must not halt the session forever ---

test("a byte-less halted record clears on a head change and the pump re-plans", async () => {
  const rig = makeRig({ reserveAutoError: new Error("network down") });
  rig.server.artView = onlyPlaceArt();
  rig.push();
  await waitFor(() => rig.controller.getState().phase === "halted");
  await waitForQuiescence(rig);
  assert.equal(rig.calls.putArtAuto.length, 0, "no durable stop for a transient failure");
  // The halt status stays as honest history.
  const key = autoTargetKey({ kind: "place", placeKey: "river dock" });
  assert.equal(rig.controller.getState().targetStatuses[key].kind, "halted");
  // A head change clears the byte-less halted record and re-plans. Replace the
  // failing reserve so the re-plan succeeds.
  rig.deps.reserveAutomatic = async (target, atTurnId, options) => {
    rig.calls.reserveAuto.push({ target, atTurnId, options });
    return {
      outcome: "reserved",
      job: makeJob(99, "place"),
      claim: { target, atTurnId },
    };
  };
  rig.live.headTurn = headTurn({ id: OTHER_TURN_ID });
  rig.server.artView = artView({
    turnId: OTHER_TURN_ID,
    place: null,
    portraits: { player: portrait(["u"]), "npc:1": portrait(["u"]) },
  });
  rig.push({});
  await waitFor(() => rig.controller.getState().phase === "idle");
  await waitForQuiescence(rig);
  assert.equal(rig.calls.generate.length, 1, "the pump re-planned under the new head");
});

test("a busy second tab skips the target instead of halting the session", async () => {
  const rig = makeRig();
  rig.server.artView = onlyPlaceArt();
  // Every reserve gets busy: a second tab holds the one campaign reservation.
  rig.deps.reserveAutomatic = async (target, atTurnId, options) => {
    rig.calls.reserveAuto.push({ target, atTurnId, options });
    throw {
      mapped: { code: "busy", kind: "request", message: "Another painting is already reserved." },
    };
  };
  rig.push();
  await waitForQuiescence(rig);
  // The busy target was skipped, not halted: the phase is idle, not halted.
  assert.equal(rig.controller.getState().phase, "idle");
  assert.equal(rig.controller.getState().notice.kind, "busy_skipped");
  assert.equal(rig.calls.putArtAuto.length, 0, "a busy skip records no durable stop");
  assert.equal(rig.calls.generate.length, 0, "no paid call against a busy reservation");
  // The busy notice is visible through the live region.
  assert.equal(rig.controller.getState().lastAnnouncement.message, AUTO_COPY.busySkipped);
  // A context update re-plans but the settled cache suppresses a re-reserve
  // within the same head: no loop.
  const reserves = rig.calls.reserveAuto.length;
  rig.push({});
  await waitForQuiescence(rig);
  assert.equal(rig.calls.reserveAuto.length, reserves, "no reserve spin within the same head");
});

// --- Preserve paid images when leaving Play ---

test("detach during a paid generate lets the commit finish and starts no next target", async () => {
  const generation = deferred();
  const rig = makeRig({ generateDeferred: generation });
  rig.server.artView = onlyPlaceArt();
  rig.push();
  await waitFor(() => rig.calls.generate.length === 1);
  // Navigate away (PlayView unmounts) while the paid request is in flight.
  rig.controller.detach();
  // The in-flight paid request still completes and commits.
  generation.resolve({ image: "data:image/png;base64,late", prompt: "prompt-1" });
  await waitForQuiescence(rig);
  assert.equal(rig.calls.commit.length, 1, "the in-flight paid request committed after detach");
  assert.equal(rig.calls.generate.length, 1, "no duplicate paid call");
  assert.equal(rig.calls.reserveAuto.length, 1, "no next target started after detach");
  assert.equal(rig.controller.getState().phase, "disposed", "fully disposed after the commit settled");
});

test("detach during a non-paid state disposes immediately", async () => {
  // Parked at ready_review: no paid call in flight.
  const review = makeRig();
  review.server.artView = onlyPlaceArt();
  review.live.reviewBeforeSend = true;
  review.push();
  await waitFor(() => review.controller.getState().phase === "ready_review");
  review.controller.detach();
  await waitForQuiescence(review);
  assert.equal(review.controller.getState().phase, "disposed");
  assert.equal(review.calls.generate.length, 0, "no paid call from a parked review");

  // Byte-less halted: no paid call in flight.
  const halted = makeRig({ reserveAutoError: new Error("network down") });
  halted.server.artView = onlyPlaceArt();
  halted.push();
  await waitFor(() => halted.controller.getState().phase === "halted");
  halted.controller.detach();
  await waitForQuiescence(halted);
  assert.equal(halted.controller.getState().phase, "disposed");
});

// --- Safe release of byte-less automatic reservations on head change --------

test("head change releases the byte-less reservation before re-planning: next reserve succeeds, not busy", async () => {
  const rig = makeRig({ oneReservation: true });
  // Two targets: place and player. The place parks at ready_review holding the
  // one reservation; the player is next in the queue.
  rig.server.artView = artView({ portraits: { "npc:1": portrait(["u"]) } });
  rig.live.reviewBeforeSend = true;
  rig.push();
  await waitFor(() => rig.controller.getState().phase === "ready_review");
  await waitForQuiescence(rig);
  assert.equal(rig.calls.releaseAutomatic.length, 0, "no release before the head change");
  // A new Turn arrives. The parked ready_review record is byte-less: the
  // controller releases its automatic reservation before re-planning.
  rig.live.reviewBeforeSend = false;
  rig.live.headTurn = headTurn({ id: OTHER_TURN_ID });
  rig.server.artView = artView({
    turnId: OTHER_TURN_ID,
    portraits: { "npc:1": portrait(["u"]) },
  });
  rig.push({});
  await waitFor(() => rig.controller.getState().phase === "idle");
  await waitForQuiescence(rig);
  // The release happened exactly once for the parked job.
  assert.equal(rig.calls.releaseAutomatic.length, 1, "the byte-less reservation was released");
  assert.equal(rig.calls.releaseAutomatic[0], "job-1");
  // The next target's reserve succeeded (not busy) because the release freed
  // the one-reservation slot before the pump re-planned.
  assert.ok(rig.calls.reserveAuto.length >= 2, "the next target reserved after the release");
  const busyErrors = rig.calls.reserveAuto.filter((call) => call.error?.mapped?.code === "busy");
  assert.equal(busyErrors.length, 0, "no reserve hit busy after the release");
});

test("deferred release blocks the pump until it settles: no reserve before release completes", async () => {
  const releaseDeferred = deferred();
  const rig = makeRig({ oneReservation: true, releaseAutomaticDeferred: releaseDeferred });
  rig.server.artView = artView({ portraits: { "npc:1": portrait(["u"]) } });
  rig.live.reviewBeforeSend = true;
  rig.push();
  await waitFor(() => rig.controller.getState().phase === "ready_review");
  await waitForQuiescence(rig);
  const reservesBefore = rig.calls.reserveAuto.length;
  // Head change starts the release but it is deferred.
  rig.live.reviewBeforeSend = false;
  rig.live.headTurn = headTurn({ id: OTHER_TURN_ID });
  rig.server.artView = artView({
    turnId: OTHER_TURN_ID,
    portraits: { "npc:1": portrait(["u"]) },
  });
  rig.push({});
  // Let several microtask rounds pass: the pump must NOT start a new reserve
  // while the release is still in flight.
  for (let index = 0; index < 20; index += 1) await new Promise((resolve) => setImmediate(resolve));
  assert.equal(rig.calls.reserveAuto.length, reservesBefore, "no new reserve while the release is in flight");
  assert.equal(rig.calls.releaseAutomatic.length, 1, "the release was started");
  // The release completes: the pump re-plans and the next reserve succeeds.
  releaseDeferred.resolve();
  await waitFor(() => rig.controller.getState().phase === "idle");
  await waitForQuiescence(rig);
  assert.ok(rig.calls.reserveAuto.length > reservesBefore, "the pump re-planned after the release");
});

test("release failure fails closed: record clears with status history but no pump, no new paid work", async () => {
  const rig = makeRig({
    oneReservation: true,
    releaseAutomaticError: new Error("release failed"),
  });
  rig.server.artView = artView({ portraits: { "npc:1": portrait(["u"]) } });
  rig.live.reviewBeforeSend = true;
  rig.push();
  await waitFor(() => rig.controller.getState().phase === "ready_review");
  await waitForQuiescence(rig);
  const reservesBefore = rig.calls.reserveAuto.length;
  // Head change: the release fails. The record clears but the pump does not
  // start more paid work.
  rig.live.reviewBeforeSend = false;
  rig.live.headTurn = headTurn({ id: OTHER_TURN_ID });
  rig.server.artView = artView({
    turnId: OTHER_TURN_ID,
    portraits: { "npc:1": portrait(["u"]) },
  });
  rig.push({});
  await waitForQuiescence(rig);
  assert.equal(rig.calls.releaseAutomatic.length, 1, "the release was attempted");
  assert.equal(rig.controller.getState().phase, "idle", "the record cleared");
  assert.equal(
    rig.calls.reserveAuto.length,
    reservesBefore,
    "no new reserve after a failed release (fail closed)",
  );
  assert.equal(rig.calls.generate.length, 0, "no paid work after a failed release");
  // The head_changed notice is still visible.
  assert.equal(rig.controller.getState().notice?.kind, "head_changed");
});

test("paused status history survives clearCurrent when record.failure is null", async () => {
  // A gate-closed pause has no FailureRecord; clearCurrent(record, true) must
  // still preserve the visible paused status with the action removed.
  const preview = deferred();
  const rig = makeRig({ previewDeferred: preview });
  rig.server.artView = onlyPlaceArt();
  rig.push();
  await waitFor(() => rig.calls.preview.length === 1);
  rig.push({ paintDialogOpen: true });
  preview.resolve();
  await waitFor(() => rig.controller.getState().phase === "paused");
  await waitForQuiescence(rig);
  const key = autoTargetKey({ kind: "place", placeKey: "river dock" });
  const pausedStatus = rig.controller.getState().targetStatuses[key];
  assert.equal(pausedStatus.kind, "paused");
  // Head change clears the byte-less paused record. The paused status stays
  // as history with the action label stripped.
  rig.live.headTurn = headTurn({ id: OTHER_TURN_ID });
  rig.server.artView = artView({
    turnId: OTHER_TURN_ID,
    place: { url: "/art/place" },
    portraits: { player: portrait(["u"]), "npc:1": portrait(["u"]) },
  });
  rig.push({});
  await waitForQuiescence(rig);
  const historyStatus = rig.controller.getState().targetStatuses[key];
  assert.equal(historyStatus?.kind, "paused", "the paused status survives as history");
  assert.equal(historyStatus?.actionLabel, null, "the action label is stripped");
});

// --- Save transient commit failure keeps the heartbeat stopped ---------------

test("Save transient commit failure after revalidation leaves held with heartbeat stopped; next Save retries same bytes", async () => {
  const rig = makeRig({ commitFailsAt: [1, 2], oneReservation: true });
  rig.server.artView = onlyPlaceArt();
  rig.push();
  await waitFor(() => rig.controller.getState().phase === "held");
  await waitForQuiescence(rig);
  assert.equal(rig.timerCount(), 0, "heartbeat stopped while held");
  const heldImage = rig.controller.getState().held.image;
  // First Save: revalidation heartbeat succeeds, but the commit fails
  // transiently. The record returns to held through parkHeld, which stops the
  // heartbeat again.
  await rig.controller.saveHeldPainting();
  await waitFor(() => rig.controller.getState().phase === "held");
  await waitForQuiescence(rig);
  assert.equal(rig.timerCount(), 0, "heartbeat stopped after the failed Save (not restarted)");
  assert.equal(rig.controller.getState().held.image, heldImage, "same bytes retained");
  assert.equal(rig.calls.generate.length, 1, "no new generation across the failed Save");
  // Second Save: revalidates and commits the same bytes with no generation.
  await rig.controller.saveHeldPainting();
  await waitFor(() => rig.controller.getState().phase === "idle");
  await waitForQuiescence(rig);
  assert.equal(rig.calls.generate.length, 1, "still no new generation");
  const lastCommit = rig.calls.commit[rig.calls.commit.length - 1];
  assert.equal(lastCommit.image, heldImage, "the same bytes were committed");
});
