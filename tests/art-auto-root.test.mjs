import test from "node:test";
import assert from "node:assert/strict";

import {
  AUTO_COPY,
  artAutoEditBegin,
  artAutoEditDiscard,
  artAutoEditDirty,
  artAutoEditRebase,
  artAutoEditSaveConflict,
  artAutoEditSaveFailure,
  artAutoEditSaveStart,
  artAutoEditSaveSuccess,
  artAutoEditSetEnabled,
  artAutoResumeBlocked,
  artAutoResumeBody,
  artAutoSaveBody,
  autoArtAssetIds,
  autoArtViewAssetKey,
  autoArtViewForHeadTurn,
  autoHeadTurnForContext,
  autoScrollCompDecision,
  autoStatusAction,
  autoStatusLineModel,
  autoStoppedSettingsCopy,
  readingAnchorScrollCompensationPx,
} from "../src/client/art/auto-plan.ts";
import { createAutoControllerDeps } from "../src/client/art/auto-deps.ts";
import { AutomaticPaintController } from "../src/client/art/auto-controller.ts";
import { artAutoRequestCostCopy } from "../src/core/art-generation.ts";
import { ART_AUTO_REQUEST_COST_COPY_TWO, ART_REQUEST_COST_COPY } from "../src/core/art.ts";
import {
  tavaSettingsEditBegin,
  tavaSettingsEditSetPaintAutomatically,
  tavaSettingsSaveBody,
  tavaSettingsDirty,
} from "../src/client/pure.ts";

// Checkpoint C3b tests: the root context projection, the status line model,
// the scroll compensation rule, the settings edit/CAS state machines, the
// dependency builder wiring, and the controller-owned dialog gate. No browser,
// no network, no Engine; every dep is a fake.

const TURN_ID = "tavola:turn:00000000-0000-4000-8000-000000000002";
const CORRECTION_TURN_ID = "tavola:turn:00000000-0000-4000-8000-000000000099";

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

function artAutoView(over = {}) {
  return {
    artAuto: { paintAutomatically: true, claims: [], stopped: null, ...over.artAuto },
    revision: over.revision ?? 1,
  };
}

// --- Context projection -------------------------------------------------------

// Supplies both the v0.4.3 gate input (latestLiveTurnHidden) and the fixed
// gate input (exposed) so the test runs against both versions. Values are
// coherent: concealed means hidden on both; exposed-unread means hidden on
// v0.4.3 but exposed on the fix.
test("autoHeadTurnForContext gates on exposure, not read state", () => {
  const head = headTurn();
  const base = {
    isLiveView: true,
    liveActionReady: true,
    latestLiveTurnHidden: false,
    exposed: true,
    isHeadInstantStaged: false,
    headTurn: head,
  };
  assert.equal(autoHeadTurnForContext(base), head);
  assert.equal(autoHeadTurnForContext({ ...base, isLiveView: false }), null);
  assert.equal(autoHeadTurnForContext({ ...base, liveActionReady: false }), null);
  assert.equal(autoHeadTurnForContext({ ...base, isHeadInstantStaged: true }), null);
  assert.equal(autoHeadTurnForContext({ ...base, headTurn: null }), null);
  // Concealed on both versions: hidden and not exposed.
  assert.equal(autoHeadTurnForContext({ ...base, latestLiveTurnHidden: true, exposed: false }), null);
});

test("autoArtViewForHeadTurn supplies only the view whose turnId equals the exact head Turn id", () => {
  const head = headTurn();
  const matching = artView();
  const fetched = { [TURN_ID]: matching };
  assert.equal(
    autoArtViewForHeadTurn({ headTurnId: TURN_ID, artSourceTurnId: TURN_ID, fetchedBySource: fetched }),
    matching,
  );
  // No head Turn: nothing is supplied.
  assert.equal(
    autoArtViewForHeadTurn({ headTurnId: null, artSourceTurnId: TURN_ID, fetchedBySource: fetched }),
    null,
  );
  // No art-source id: nothing is supplied.
  assert.equal(
    autoArtViewForHeadTurn({ headTurnId: TURN_ID, artSourceTurnId: null, fetchedBySource: fetched }),
    null,
  );
  // The source id was never fetched: fail closed.
  assert.equal(
    autoArtViewForHeadTurn({
      headTurnId: TURN_ID,
      artSourceTurnId: "tavola:turn:missing",
      fetchedBySource: fetched,
    }),
    null,
  );
  // A stale view whose own turnId does not match the head Turn id: fail closed.
  const stale = artView({ turnId: "tavola:turn:00000000-0000-4000-8000-000000000077" });
  assert.equal(
    autoArtViewForHeadTurn({
      headTurnId: TURN_ID,
      artSourceTurnId: TURN_ID,
      fetchedBySource: { [TURN_ID]: stale },
    }),
    null,
  );
});

test("autoArtViewForHeadTurn honours correction-head source discipline", () => {
  // A correction head projects onto its base row; art is fetched with the
  // correction head id, and the view counts only when its turnId is that exact
  // correction head id (the supplied head Turn id).
  const correctionHead = headTurn({ id: CORRECTION_TURN_ID });
  const correctionView = artView({ turnId: CORRECTION_TURN_ID });
  const fetched = { [CORRECTION_TURN_ID]: correctionView, [TURN_ID]: artView() };
  assert.equal(
    autoArtViewForHeadTurn({
      headTurnId: correctionHead.id,
      artSourceTurnId: CORRECTION_TURN_ID,
      fetchedBySource: fetched,
    }),
    correctionView,
  );
  // The base row's own view (turnId = base id) never satisfies a correction head.
  assert.equal(
    autoArtViewForHeadTurn({
      headTurnId: correctionHead.id,
      artSourceTurnId: TURN_ID,
      fetchedBySource: fetched,
    }),
    null,
  );
});

// --- Status line model ---------------------------------------------------------

const statusBase = {
  target: { kind: "place", placeKey: "river dock" },
  personName: null,
  detail: null,
  startedAt: null,
};

test("autoStatusAction maps each status to its exact controller hold", () => {
  assert.equal(autoStatusAction({ kind: "ready_review", actionLabel: null }), "open-review");
  assert.equal(
    autoStatusAction({ kind: "generation_failed", actionLabel: AUTO_COPY.generationFailedAction }),
    "retry",
  );
  assert.equal(autoStatusAction({ kind: "halted", actionLabel: AUTO_COPY.retryAction }), "retry");
  assert.equal(
    autoStatusAction({ kind: "two_image_partial", actionLabel: AUTO_COPY.twoImagePartialAction }),
    "retry",
  );
  assert.equal(
    autoStatusAction({ kind: "commit_failed", actionLabel: AUTO_COPY.commitFailedAction }),
    "save-held",
  );
  assert.equal(
    autoStatusAction({ kind: "two_image_partial", actionLabel: AUTO_COPY.commitFailedAction }),
    "save-held",
  );
  assert.equal(autoStatusAction({ kind: "paused", actionLabel: AUTO_COPY.resumeAction }), "resume");
  // No action label never maps to an action, and connection/capacity copy has none.
  assert.equal(autoStatusAction({ kind: "connection_gone", actionLabel: null }), null);
  assert.equal(autoStatusAction({ kind: "capacity_stopped", actionLabel: null }), null);
  assert.equal(autoStatusAction({ kind: "paused", actionLabel: null }), null);
  assert.equal(autoStatusAction({ kind: "commit_failed", actionLabel: null }), null);
});

test("autoStatusLineModel keeps the controller's exact copy and recomputes only running elapsed", () => {
  // Running recomputes the real elapsed copy from the full record.
  const running = autoStatusLineModel(
    {
      ...statusBase,
      kind: "running",
      message: "Painting this place · 0:01",
      actionLabel: null,
      startedAt: 1_000,
    },
    62_000,
  );
  assert.equal(running.message, "Painting this place · 1:01");
  assert.equal(running.action, null);

  // A detailed partial-failure message survives verbatim; it is never rebuilt
  // from the kind alone.
  const partialMessage =
    "Your portrait was saved. The full-body painting failed. No automatic retry was made.";
  const partial = autoStatusLineModel(
    {
      ...statusBase,
      kind: "two_image_partial",
      message: partialMessage,
      actionLabel: AUTO_COPY.twoImagePartialAction,
      detail: "bounded cause",
    },
    0,
  );
  assert.equal(partial.message, partialMessage);
  assert.equal(partial.detail, "bounded cause");
  assert.equal(partial.action, "retry");
  assert.equal(partial.actionLabel, AUTO_COPY.twoImagePartialAction);

  // Ready review offers its own message as the button that opens the dialog.
  const review = autoStatusLineModel(
    { ...statusBase, kind: "ready_review", message: AUTO_COPY.readyToReview, actionLabel: null },
    0,
  );
  assert.equal(review.action, "open-review");
  assert.equal(review.actionLabel, AUTO_COPY.readyToReview);

  // Connection copy keeps its exact message and offers no action.
  const gone = autoStatusLineModel(
    { ...statusBase, kind: "connection_gone", message: AUTO_COPY.connectionGone, actionLabel: null },
    0,
  );
  assert.equal(gone.message, AUTO_COPY.connectionGone);
  assert.equal(gone.action, null);
  assert.equal(gone.actionLabel, null);
});

test("autoStoppedSettingsCopy maps each recorded reason to the exact settings copy", () => {
  assert.equal(
    autoStoppedSettingsCopy({ reason: "generation_failed", at: "2026-12-31T00:00:00.000Z" }),
    AUTO_COPY.stoppedSettings,
  );
  assert.equal(
    autoStoppedSettingsCopy({ reason: "connection_lost", at: "2026-12-31T00:00:00.000Z" }),
    AUTO_COPY.connectionGone,
  );
  assert.equal(
    autoStoppedSettingsCopy({ reason: "capacity_reached", at: "2026-12-31T00:00:00.000Z" }),
    AUTO_COPY.capacityStopped,
  );
});

// --- Scroll compensation --------------------------------------------------------

test("readingAnchorScrollCompensationPx compensates real shifts and ignores layout noise", () => {
  // A scene banner inserted above the reading line shifts the anchor down.
  assert.equal(readingAnchorScrollCompensationPx(140), 140);
  // Content removed above the anchor compensates upward.
  assert.equal(readingAnchorScrollCompensationPx(-64), -64);
  // Sub-pixel layout noise is ignored.
  assert.equal(readingAnchorScrollCompensationPx(0.5), 0);
  assert.equal(readingAnchorScrollCompensationPx(1), 0);
  assert.equal(readingAnchorScrollCompensationPx(0), 0);
  assert.equal(readingAnchorScrollCompensationPx(2, 4), 0);
  assert.equal(readingAnchorScrollCompensationPx(5, 4), 5);
});

// --- Campaign settings edit/CAS state -------------------------------------------

test("art-auto edit state stages, saves, conflicts, and discards without clearing stopped", () => {
  const stopped = { reason: "generation_failed", at: "2026-12-31T00:00:00.000Z" };
  const view = artAutoView({ artAuto: { paintAutomatically: false, stopped }, revision: 3 });
  let state = artAutoEditBegin(view);
  assert.equal(artAutoEditDirty(state), false);
  assert.equal(state.edit.paintAutomatically, false);

  state = artAutoEditSetEnabled(state, true);
  assert.equal(artAutoEditDirty(state), true);

  // The switch save carries the read stopped record unchanged: enabling alone
  // never clears a stop, and claims are never client-writable.
  const body = artAutoSaveBody(state);
  assert.deepEqual(body, { expectedRevision: 3, paintAutomatically: true, stopped });

  // Resume is the only path that sends stopped: null.
  assert.deepEqual(artAutoResumeBody(state), {
    expectedRevision: 3,
    paintAutomatically: false,
    stopped: null,
  });

  // Save start, then success rebases onto the saved document.
  state = artAutoEditSaveStart(state);
  assert.equal(state.status, "saving");
  const saved = artAutoView({ artAuto: { paintAutomatically: true, stopped: null }, revision: 4 });
  state = artAutoEditSaveSuccess(state, saved);
  assert.equal(state.status, "saved");
  assert.equal(state.read.revision, 4);
  assert.equal(artAutoEditDirty(state), false);

  // A failure keeps every edit.
  let failed = artAutoEditSetEnabled(artAutoEditBegin(view), true);
  failed = artAutoEditSaveFailure(failed, "network down");
  assert.equal(failed.status, "error");
  assert.equal(failed.edit.paintAutomatically, true);
  assert.equal(artAutoEditDirty(failed), true);

  // A conflict keeps every edit and names the current revision.
  let conflicted = artAutoEditSetEnabled(artAutoEditBegin(view), true);
  conflicted = artAutoEditSaveConflict(conflicted, 9);
  assert.equal(conflicted.status, "conflict");
  assert.equal(conflicted.currentRevision, 9);
  assert.equal(conflicted.edit.paintAutomatically, true);

  // Discard restores the read value; rebase replaces the whole state.
  const discarded = artAutoEditDiscard(conflicted);
  assert.equal(discarded.edit.paintAutomatically, false);
  assert.equal(discarded.status, "idle");
  const rebased = artAutoEditRebase(conflicted, saved);
  assert.equal(rebased.read.revision, 4);
  assert.equal(rebased.edit.paintAutomatically, true);
  assert.equal(rebased.status, "idle");
});

// --- Tavola-wide default edit ----------------------------------------------------

const tavaSettings = {
  narratorConnectionId: "narrator-1",
  planConnectionId: null,
  recordsConnectionId: null,
  speakerConnectionId: null,
  imageConnectionId: "image-1",
  storeRawModelOutput: true,
  paintAutomatically: true,
  portraits: "one",
};

test("tavaSettingsEditSetPaintAutomatically stages the default and Save preserves every other field", () => {
  let state = tavaSettingsEditBegin(tavaSettings, 7);
  assert.equal(tavaSettingsDirty(state), false);
  state = tavaSettingsEditSetPaintAutomatically(state, false);
  assert.equal(tavaSettingsDirty(state), true);
  assert.equal(state.edit.paintAutomatically, false);
  const body = tavaSettingsSaveBody(state);
  assert.equal(body.paintAutomatically, false);
  assert.equal(body.expectedRevision, 7);
  // Every other field keeps its read value.
  assert.equal(body.narratorConnectionId, "narrator-1");
  assert.equal(body.imageConnectionId, "image-1");
  assert.equal(body.portraits, "one");
  assert.equal(body.storeRawModelOutput, true);
});

test("artAutoRequestCostCopy matches the binding automatic disclosures", () => {
  assert.equal(artAutoRequestCostCopy("one"), ART_REQUEST_COST_COPY);
  assert.equal(artAutoRequestCostCopy("two"), ART_AUTO_REQUEST_COST_COPY_TWO);
  assert.equal(
    ART_AUTO_REQUEST_COST_COPY_TWO,
    "two requested images per person; the configured fallback connection may be tried once for each",
  );
});

// --- Dependency builder wiring ----------------------------------------------------

function fakeApi(over = {}) {
  const calls = {
    reserveAutomatic: [],
    reserveManual: [],
    heartbeat: [],
    preview: [],
    generate: [],
    commit: [],
    putArtAuto: [],
    getArtAuto: [],
    getCampaign: [],
    getCampaignArt: [],
  };
  const api = {
    calls,
    reserveAutomatic: async (...args) => {
      calls.reserveAutomatic.push(args);
      return { outcome: "reserved", job: { jobId: "job-1" }, claim: { target: args[1], atTurnId: args[2] } };
    },
    reserveManual: async (...args) => {
      calls.reserveManual.push(args);
      return { jobId: "job-2" };
    },
    heartbeat: async (...args) => {
      calls.heartbeat.push(args);
    },
    preview: async (...args) => {
      calls.preview.push(args);
      return { prompt: "p" };
    },
    generate: async (...args) => {
      calls.generate.push(args);
      return { image: "data:image/png;base64,x" };
    },
    commit: async (...args) => {
      calls.commit.push(args);
      return { asset: { id: "asset-1", kind: "place", url: "/art/asset-1" }, revision: args[3] };
    },
    putArtAuto: async (...args) => {
      calls.putArtAuto.push(args);
      return artAutoView({ revision: 2 });
    },
    getArtAuto: async (...args) => {
      calls.getArtAuto.push(args);
      if (over.artAutoError) throw over.artAutoError;
      return artAutoView();
    },
    getCampaign: async (...args) => {
      calls.getCampaign.push(args);
      return {
        revision: 5,
        campaign: {
          playerOwner: null,
          npcLinks: { "npc:1": { kind: "character", id: "c1" } },
          imageConnectionId: "image-1",
        },
      };
    },
    getCampaignArt: async (...args) => {
      calls.getCampaignArt.push(args);
      if (over.artError) throw over.artError;
      return artView();
    },
    ...over.api,
  };
  return api;
}

test("createAutoControllerDeps binds every dep to the one campaign and reports art-auto writes", async () => {
  const api = fakeApi();
  const reported = [];
  const deps = createAutoControllerDeps("camp-1", api, {
    onArtAuto: (view) => reported.push(view),
    now: () => "2026-12-31T00:00:00.000Z",
    nowMs: () => 42,
    setInterval: () => 1,
    clearInterval: () => {},
  });
  const target = { kind: "place", placeKey: "river dock" };
  const options = { framing: null, referenceAssetId: null };

  await deps.reserveAutomatic(target, TURN_ID, options);
  assert.deepEqual(api.calls.reserveAutomatic[0], ["camp-1", target, TURN_ID, options]);
  await deps.reserveManual(target, TURN_ID, options);
  assert.deepEqual(api.calls.reserveManual[0], ["camp-1", target, TURN_ID, options]);

  const job = { jobId: "job-9", request: { connectionId: "image-1" } };
  await deps.heartbeat(job);
  assert.deepEqual(api.calls.heartbeat[0], ["camp-1", "job-9"]);
  await deps.preview(job);
  assert.deepEqual(api.calls.preview[0], [job.request]);
  await deps.generate(job);
  assert.deepEqual(api.calls.generate[0], [job.request]);
  await deps.commitAtRevision(job, "data:image/png;base64,x", 11);
  assert.deepEqual(api.calls.commit[0], ["camp-1", "job-9", "data:image/png;base64,x", 11]);

  const saved = await deps.putArtAuto({ expectedRevision: 1, paintAutomatically: false, stopped: null });
  assert.deepEqual(api.calls.putArtAuto[0], [
    "camp-1",
    { expectedRevision: 1, paintAutomatically: false, stopped: null },
  ]);
  assert.equal(reported.at(-1), saved);

  assert.equal(deps.now(), "2026-12-31T00:00:00.000Z");
  assert.equal(deps.nowMs(), 42);
});

test("createAutoControllerDeps refresh reads detail, exact-head art, and art-auto, and fails closed", async () => {
  const api = fakeApi();
  const reported = [];
  const deps = createAutoControllerDeps("camp-1", api, {
    onArtAuto: (view) => reported.push(view),
    setInterval: () => 1,
    clearInterval: () => {},
  });

  const fresh = await deps.refresh(TURN_ID);
  assert.deepEqual(api.calls.getCampaign[0], ["camp-1"]);
  assert.deepEqual(api.calls.getCampaignArt[0], ["camp-1", TURN_ID]);
  assert.deepEqual(api.calls.getArtAuto[0], ["camp-1"]);
  assert.equal(fresh.campaignRevision, 5);
  assert.deepEqual(fresh.campaign, {
    playerOwner: null,
    npcLinks: { "npc:1": { kind: "character", id: "c1" } },
    imageConnectionId: "image-1",
  });
  assert.equal(fresh.artView.turnId, TURN_ID);
  assert.equal(fresh.artAuto.artAuto.paintAutomatically, true);
  assert.equal(reported.at(-1), fresh.artAuto);

  // A null head Turn reads no art view at all.
  const noHead = await deps.refresh(null);
  assert.equal(noHead.artView, null);
  assert.equal(api.calls.getCampaignArt.length, 1);

  // A failed art read or art-auto read answers null (fail closed), never a guess.
  const failing = fakeApi({ artError: new Error("art down"), artAutoError: new Error("auto down") });
  const failDeps = createAutoControllerDeps("camp-1", failing, {
    onArtAuto: () => {},
    setInterval: () => 1,
    clearInterval: () => {},
  });
  const failFresh = await failDeps.refresh(TURN_ID);
  assert.equal(failFresh.artView, null);
  assert.equal(failFresh.artAuto, null);
});

// --- Controller-owned dialog gate and announcement discipline ---------------------

function makeJob(n) {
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
    expiresAt: new Date(60_000).toISOString(),
    assetKind: "place",
  };
}

// A minimal one-place-target rig with reviewBeforeSend on, so the run parks at
// ready review exactly where the controller-owned dialog gate matters.
function makeReviewRig() {
  const calls = { reserveAuto: [], preview: [], generate: [], commit: [], heartbeat: [], refresh: [] };
  let jobCounter = 0;
  const server = {
    campaignRevision: 1,
    campaign: { playerOwner: null, npcLinks: {}, imageConnectionId: "image-1" },
    artView: artView({
      portraits: {
        player: { urls: ["u"], source: "assignment", faceFraming: null, figureUrls: [] },
        "npc:1": { urls: ["u"], source: "assignment", faceFraming: null, figureUrls: [] },
      },
    }),
    artAuto: artAutoView(),
  };
  const live = {
    headTurn: headTurn(),
    lookArtShown: true,
    engineCompatible: true,
    portraitMode: { status: "ready", mode: "one" },
    paintDialogOpen: false,
    isLivePlayPage: true,
    reviewBeforeSend: true,
  };
  const rig = {
    calls,
    server,
    live,
    buildContext() {
      return {
        campaignRevision: server.campaignRevision,
        headTurn: live.headTurn,
        artView: server.artView,
        campaign: server.campaign,
        artAuto: server.artAuto,
        lookArtShown: live.lookArtShown,
        engineCompatible: live.engineCompatible,
        portraitMode: live.portraitMode,
        paintDialogOpen: live.paintDialogOpen,
        isLivePlayPage: live.isLivePlayPage,
        reviewBeforeSend: live.reviewBeforeSend,
      };
    },
    push(over = {}) {
      Object.assign(live, over);
      rig.controller.updateContext(rig.buildContext());
    },
  };
  rig.deps = {
    reserveAutomatic: async (target, atTurnId) => {
      calls.reserveAuto.push({ target, atTurnId });
      jobCounter += 1;
      return { outcome: "reserved", job: makeJob(jobCounter), claim: { target, atTurnId } };
    },
    reserveManual: async () => {
      throw new Error("not used");
    },
    heartbeat: async (job) => {
      calls.heartbeat.push(job.jobId);
    },
    preview: async (job) => {
      calls.preview.push(job.jobId);
      return { prompt: "stock" };
    },
    generate: async (job) => {
      calls.generate.push(job.jobId);
      return { image: `data:image/png;base64,${job.jobId}`, prompt: job.expectedPrompt };
    },
    commitAtRevision: async (job, image, revision) => {
      calls.commit.push({ jobId: job.jobId, image, revision });
      return { asset: { id: job.assetId, kind: "place", url: `/art/${job.assetId}` }, revision };
    },
    putArtAuto: async (input) => {
      const next = {
        artAuto: {
          ...server.artAuto.artAuto,
          paintAutomatically: input.paintAutomatically,
          stopped: input.stopped,
        },
        revision: server.artAuto.revision + 1,
      };
      server.artAuto = next;
      return next;
    },
    refresh: async (headTurnId) => {
      calls.refresh.push(headTurnId);
      return {
        campaignRevision: server.campaignRevision,
        campaign: server.campaign,
        artView: server.artView,
        artAuto: server.artAuto,
      };
    },
    now: () => "2026-12-31T00:00:00.000Z",
    nowMs: () => 0,
    setInterval: () => 1,
    clearInterval: () => {},
  };
  rig.controller = new AutomaticPaintController("camp-1", rig.deps);
  return rig;
}

async function waitFor(condition, rounds = 200) {
  for (let index = 0; index < rounds; index += 1) {
    if (condition()) return;
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.ok(condition(), "condition was not met in time");
}

test("the controller-owned review dialog never closes its own run gate", async () => {
  const rig = makeReviewRig();
  rig.push();
  await waitFor(() => rig.controller.getState().phase === "ready_review");
  const parked = rig.controller.getState();
  assert.equal(parked.review.prompt, "prompt-1");
  assert.equal(rig.calls.generate.length, 0);

  // Context pushes with paintDialogOpen false (the controller-owned dialog is
  // open, which is not a manual dialog) keep the review parked and intact.
  rig.push({});
  rig.push({});
  await waitFor(() => rig.calls.preview.length === 1);
  const still = rig.controller.getState();
  assert.equal(still.phase, "ready_review");
  assert.equal(still.review.prompt, "prompt-1");
  assert.equal(still.review.job.jobId, "job-1");
  assert.equal(rig.calls.generate.length, 0);
  assert.equal(rig.calls.reserveAuto.length, 1);

  // Confirm calls the exact controller hold: the run continues to the paid
  // request with no second reserve or preview.
  rig.controller.confirmReview();
  await waitFor(() => rig.controller.getState().phase === "idle");
  assert.equal(rig.calls.generate.length, 1);
  assert.equal(rig.calls.commit.length, 1);
  assert.equal(rig.calls.reserveAuto.length, 1);
  assert.equal(rig.calls.preview.length, 1);
});

test("decline parks the review with no paid call and one announcement per completion", async () => {
  const rig = makeReviewRig();
  rig.push();
  await waitFor(() => rig.controller.getState().phase === "ready_review");
  rig.controller.declineReview();
  await waitFor(() => rig.controller.getState().phase === "paused");
  assert.equal(rig.calls.generate.length, 0);
  assert.equal(rig.controller.getState().lastAnnouncement, null);

  // A second rig completes once: exactly one announcement with seq 1, and
  // re-pushing the same context never starts a duplicate run or announcement.
  const done = makeReviewRig();
  done.live.reviewBeforeSend = false;
  done.push();
  await waitFor(() => done.controller.getState().phase === "idle" && done.calls.commit.length === 1);
  const state = done.controller.getState();
  assert.equal(state.lastAnnouncement.seq, 1);
  assert.equal(state.lastAnnouncement.message, "Painting ready.");
  done.push({});
  done.push({});
  await waitFor(() => done.calls.refresh.length >= 1);
  assert.equal(done.calls.reserveAuto.length, 1);
  assert.equal(done.controller.getState().lastAnnouncement.seq, 1);
});

// --- Completion art identity and scroll-compensation lifecycle (follow-up) ----

test("autoArtAssetIds and autoArtViewAssetKey identify the exact art a Turn renders", () => {
  const view = artView({
    place: { assetId: "asset-place-1", url: "/art/asset-place-1", width: 1024, height: 640 },
    portraits: {
      "npc:1": { urls: ["/art/asset-portrait-1"], source: "assignment", faceFraming: null, figureUrls: [] },
      player: { urls: ["/art/asset-portrait-0"], source: "assignment", faceFraming: null, figureUrls: [] },
    },
  });
  // Ordered by person id, so two reads of the same art produce the same key.
  assert.deepEqual(autoArtAssetIds(view), [
    "asset-place-1",
    "/art/asset-portrait-1",
    "/art/asset-portrait-0",
  ]);
  assert.equal(autoArtViewAssetKey(view), autoArtViewAssetKey({ ...view, portraits: { ...view.portraits } }));
  assert.equal(autoArtViewAssetKey(null), null);
  assert.deepEqual(autoArtAssetIds(null), []);
  // A completion that installs a new place asset changes the key.
  const painted = {
    ...view,
    place: { assetId: "asset-place-2", url: "/art/asset-place-2", width: 1024, height: 640 },
  };
  assert.notEqual(autoArtViewAssetKey(painted), autoArtViewAssetKey(view));
});

test("autoScrollCompDecision stays armed through an old art entry and applies once on the changed view", () => {
  const comp = {
    beforeTop: 100,
    beforeArtKey: "asset-place-1",
    beforeAssetIds: ["asset-place-1"],
    turnId: TURN_ID,
  };
  // The pre-painting art view already exists: the capture stays armed (wait);
  // it is NOT cleared merely because an old entry exists.
  assert.deepEqual(
    autoScrollCompDecision(comp, {
      anchorConnected: true,
      anchorTopNow: 100,
      currentTurnId: TURN_ID,
      currentArtKey: "asset-place-1",
    }),
    { status: "wait", deltaPx: 0 },
  );
  // Layout noise inside the dead zone still waits while the art is unchanged.
  assert.deepEqual(
    autoScrollCompDecision(comp, {
      anchorConnected: true,
      anchorTopNow: 100.5,
      currentTurnId: TURN_ID,
      currentArtKey: "asset-place-1",
    }),
    { status: "wait", deltaPx: 0 },
  );
  // A transient unavailable art view (the revision-keyed cache resets to empty
  // while the post-completion refetch is in flight) is not an installed change:
  // the capture stays armed instead of being consumed with zero inserted ids.
  assert.deepEqual(
    autoScrollCompDecision(comp, {
      anchorConnected: true,
      anchorTopNow: 100,
      currentTurnId: TURN_ID,
      currentArtKey: null,
    }),
    { status: "wait", deltaPx: 0 },
  );
  // The post-completion refresh installs a CHANGED art view and the laid-out
  // anchor has shifted: apply the delta exactly once.
  assert.deepEqual(
    autoScrollCompDecision(comp, {
      anchorConnected: true,
      anchorTopNow: 340,
      currentTurnId: TURN_ID,
      currentArtKey: "asset-place-2",
    }),
    { status: "apply", deltaPx: 240 },
  );
  // A dead-zone shift on the changed view still completes with zero delta.
  assert.deepEqual(
    autoScrollCompDecision(comp, {
      anchorConnected: true,
      anchorTopNow: 100.5,
      currentTurnId: TURN_ID,
      currentArtKey: "asset-place-2",
    }),
    { status: "apply", deltaPx: 0 },
  );
  // The anchor left the document, or the head Turn changed: drop the capture.
  assert.deepEqual(
    autoScrollCompDecision(comp, {
      anchorConnected: false,
      anchorTopNow: 340,
      currentTurnId: TURN_ID,
      currentArtKey: "asset-place-2",
    }),
    { status: "drop", deltaPx: 0 },
  );
  assert.deepEqual(
    autoScrollCompDecision(comp, {
      anchorConnected: true,
      anchorTopNow: 340,
      currentTurnId: CORRECTION_TURN_ID,
      currentArtKey: "asset-place-2",
    }),
    { status: "drop", deltaPx: 0 },
  );
});

test("artAutoResumeBlocked requires Save or Discard before Resume on a dirty edit", () => {
  const stopped = artAutoView({
    artAuto: { stopped: { reason: "generation_failed", at: "2026-12-31T00:00:00.000Z" } },
  });
  const clean = artAutoEditBegin(stopped);
  assert.equal(artAutoResumeBlocked(clean, false), false);
  // A staged switch edit blocks Resume until it is saved or discarded.
  const dirty = artAutoEditSetEnabled(clean, false);
  assert.equal(artAutoEditDirty(dirty), true);
  assert.equal(artAutoResumeBlocked(dirty, false), true);
  // Discard clears the block; a conflict, a saving state, or busy blocks too.
  assert.equal(artAutoResumeBlocked(artAutoEditDiscard(dirty), false), false);
  assert.equal(artAutoResumeBlocked(artAutoEditSaveConflict(dirty, 7), false), true);
  assert.equal(artAutoResumeBlocked(artAutoEditSaveStart(clean), false), true);
  assert.equal(artAutoResumeBlocked(clean, true), true);
});

// --- External stop-clear reconciliation (follow-up) ---------------------------

test("an external stop clear after a connection save reconciles the parked failure with no new work in Settings", async () => {
  const rig = makeReviewRig();
  rig.live.reviewBeforeSend = false;
  // A second, un-settled target (npc:1 has no portrait) so Back to story can
  // show the pump continuing on the new connection.
  rig.server.artView = artView({
    portraits: { player: { urls: ["u"], source: "assignment", faceFraming: null, figureUrls: [] } },
  });
  rig.deps.generate = async (job) => {
    rig.calls.generate.push(job.jobId);
    throw new Error("scripted generation failure");
  };
  rig.push();
  await waitFor(() => rig.controller.getState().phase === "stopped");
  // The failure recorded its durable stop through the art-auto CAS.
  assert.equal(rig.server.artAuto.artAuto.stopped?.reason, "generation_failed");
  assert.equal(rig.calls.reserveAuto.length, 1);
  assert.equal(rig.controller.getState().targetStatuses["place:river dock"]?.kind, "generation_failed");

  // The player saves a different Image connection in Campaign settings: the
  // server clears the stop, and the re-read push carries stopped null while
  // the Settings page gate is closed.
  rig.server.campaign = { ...rig.server.campaign, imageConnectionId: "image-2" };
  rig.server.artAuto = artAutoView({ artAuto: { stopped: null }, revision: rig.server.artAuto.revision + 1 });
  rig.push({ isLivePlayPage: false });
  await waitFor(() => rig.controller.getState().phase === "idle");
  // The parked durable failure reconciled: the record cleared, its history
  // line stays without an action, and NO new work started in Settings.
  assert.equal(rig.calls.reserveAuto.length, 1);
  assert.equal(rig.calls.generate.length, 1);
  assert.equal(rig.controller.getState().targetStatuses["place:river dock"]?.actionLabel, null);

  // Back to story: the pump re-plans against the current claims and continues
  // with the remaining un-settled target on the new connection.
  rig.deps.generate = async (job) => {
    rig.calls.generate.push(job.jobId);
    return { image: `data:image/png;base64,${job.jobId}`, prompt: job.expectedPrompt };
  };
  rig.push({ isLivePlayPage: true });
  await waitFor(() => rig.calls.reserveAuto.length === 2);
  assert.deepEqual(rig.calls.reserveAuto[1].target, { kind: "person", id: "npc:1" });
  await waitFor(() => rig.calls.commit.length === 1);
});

test("an external stop clear after a manual painting reconciles the parked failure without repainting the satisfied target", async () => {
  const rig = makeReviewRig();
  rig.live.reviewBeforeSend = false;
  // A second, un-settled target (npc:1 has no portrait) so the pump has
  // remaining work after the manual painting satisfied the place.
  rig.server.artView = artView({
    portraits: { player: { urls: ["u"], source: "assignment", faceFraming: null, figureUrls: [] } },
  });
  rig.deps.generate = async (job) => {
    rig.calls.generate.push(job.jobId);
    throw new Error("scripted generation failure");
  };
  rig.push();
  await waitFor(() => rig.controller.getState().phase === "stopped");
  assert.equal(rig.server.artAuto.artAuto.stopped?.reason, "generation_failed");
  assert.equal(rig.calls.reserveAuto.length, 1);

  // The player paints the place manually: the commit installs the art and the
  // server clears the stop; the re-read push arrives on the live play page.
  rig.server.artView = artView({
    place: { assetId: "asset-manual", url: "/art/asset-manual", width: 1024, height: 640 },
    portraits: { player: { urls: ["u"], source: "assignment", faceFraming: null, figureUrls: [] } },
  });
  rig.server.campaignRevision += 1;
  rig.server.artAuto = artAutoView({ artAuto: { stopped: null }, revision: rig.server.artAuto.revision + 1 });
  rig.deps.generate = async (job) => {
    rig.calls.generate.push(job.jobId);
    return { image: `data:image/png;base64,${job.jobId}`, prompt: job.expectedPrompt };
  };
  rig.push({});
  // The parked durable failure reconciled and the pump continued with the
  // remaining un-settled target; the manually painted place is NOT repainted.
  await waitFor(() => rig.calls.commit.length === 1);
  assert.equal(rig.calls.reserveAuto.length, 2);
  assert.deepEqual(rig.calls.reserveAuto[1].target, { kind: "person", id: "npc:1" });
  assert.equal(rig.calls.generate.length, 2);
});

// --- Regression: exposure gates planning, not read state ---
// Runnable against v0.4.3 (latestLiveTurnHidden gate) and the fix (exposed
// input). Both flags are supplied with coherent values. The exposed-unread
// case fails on v0.4.3 (hidden gate returns null, no reserve) and passes on
// the fix. The concealed-unread case produces no reserve on both.

test("exposed unread head reserves the new place; concealed unread head does not", async () => {
  const rig = makeReviewRig();
  rig.live.reviewBeforeSend = false;
  const p = { urls: ["u"], source: "assignment", faceFraming: null, figureUrls: [] };
  rig.server.artView = artView({
    place: { assetId: "a", url: "/art/a", width: 1, height: 1 },
    portraits: { player: p, "npc:1": p },
  });
  rig.push();
  await waitFor(() => rig.controller.getState().phase === "idle");
  assert.equal(rig.calls.reserveAuto.length, 0);

  // Exact repro: old place already painted, new committed Do Turn changes
  // location, Play stays open. The new place reserves once exposed.
  const id = "tavola:turn:00000000-0000-4000-8000-00000000000b";
  const head = headTurn({
    id,
    stateAfter: {
      scene: { location: "Harbormaster Office", presentIds: [], time: { day: 1, part: "morning" } },
      npcs: [],
    },
  });
  rig.server.campaignRevision += 1;
  rig.server.artView = artView({
    turnId: id,
    placeKey: "harbormaster office",
    place: null,
    portraits: { player: p },
  });
  const gate = (latestLiveTurnHidden, exposed) =>
    autoHeadTurnForContext({
      isLiveView: true,
      liveActionReady: true,
      latestLiveTurnHidden,
      exposed,
      isHeadInstantStaged: false,
      headTurn: head,
    });

  // Concealed unread head (reading position on older Turn): no reserve on
  // either version. Hidden on v0.4.3, not exposed on the fix.
  rig.live.headTurn = gate(true, false);
  rig.push();
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
  assert.equal(rig.calls.reserveAuto.length, 0);
  assert.equal(rig.calls.generate.length, 0);
  assert.deepEqual(rig.controller.getState().targetStatuses, {});

  // Exposed unread head (reading position on the latest Turn): hidden on
  // v0.4.3 so the gate returns null and no reserve happens — the original
  // bug. On the fix the gate returns the head and the place reserves.
  rig.live.headTurn = gate(true, true);
  rig.push();
  await waitFor(() => rig.calls.reserveAuto.length === 1, 100);
  assert.deepEqual(rig.calls.reserveAuto[0].target, { kind: "place", placeKey: "harbormaster office" });
  await waitFor(() => rig.calls.commit.length === 1, 100);
});
