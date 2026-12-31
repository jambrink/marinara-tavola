import test from "node:test";
import assert from "node:assert/strict";
import { parseArtAutoView } from "../src/client/api.ts";
import {
  AUTO_COPY,
  automaticRunGate,
  automaticRunningCopy,
  autoStatusView,
  planAutomaticArtTargets,
} from "../src/client/art/auto-plan.ts";
import { ART_AUTO_CAPACITY_STOPPED_COPY } from "../src/core/art-auto.ts";
import { HEAD_SAVED_FULL_BODY_FAILED_COPY } from "../src/client/art/person-paint-run.ts";

const TURN_ID = "tavola:turn:00000000-0000-4000-8000-000000000002";
const AT = "2026-12-31T00:00:00.000Z";

// --- Fixtures --------------------------------------------------------------

const npc = (id, known = true) => ({ id, name: `Person ${id}`, knownToPlayer: known, status: "active" });
const turn = (over = {}) => ({
  id: TURN_ID,
  stateAfter: {
    scene: { location: "River Dock", presentIds: ["npc:1", "npc:2"], time: { day: 1, part: "morning" } },
    npcs: [npc("npc:1"), npc("npc:2"), npc("npc:3", false)],
    ...over.stateAfter,
  },
  ...over,
});
const artView = (over = {}) => ({
  turnId: TURN_ID,
  placeKey: "river dock",
  place: null,
  portraits: {},
  ...over,
});
const campaign = (over = {}) => ({ playerOwner: null, npcLinks: {}, ...over });
const portrait = (urls, figureUrls = []) => ({ urls, source: "assignment", faceFraming: null, figureUrls });

// --- API parsing -----------------------------------------------------------

test("parseArtAutoView accepts valid documents including every stop reason", () => {
  const base = { paintAutomatically: true, claims: [], stopped: null };
  for (const stopped of [
    null,
    { reason: "generation_failed", at: AT },
    { reason: "connection_lost", at: AT },
    { reason: "capacity_reached", at: AT },
  ]) {
    const result = parseArtAutoView({ artAuto: { ...base, stopped }, revision: 3 });
    assert.ok(result, JSON.stringify(stopped));
    assert.equal(result.revision, 3);
    assert.deepEqual(result.artAuto.stopped, stopped);
  }
  const withClaims = parseArtAutoView({
    artAuto: {
      ...base,
      claims: [
        { target: { kind: "person", id: "player" }, atTurnId: TURN_ID },
        { target: { kind: "place", placeKey: "river dock" }, atTurnId: TURN_ID },
      ],
    },
    revision: 1,
  });
  assert.ok(withClaims);
  assert.equal(withClaims.artAuto.claims.length, 2);
});

test("parseArtAutoView rejects malformed shapes", () => {
  const valid = { artAuto: { paintAutomatically: true, claims: [], stopped: null }, revision: 1 };
  const bad = [
    null,
    42,
    "x",
    [],
    {},
    { artAuto: null, revision: 1 },
    { artAuto: valid.artAuto },
    { artAuto: valid.artAuto, revision: "1" },
    { artAuto: valid.artAuto, revision: 1.5 },
    { artAuto: { ...valid.artAuto, paintAutomatically: "yes" }, revision: 1 },
    { artAuto: { ...valid.artAuto, claims: null }, revision: 1 },
    { artAuto: { ...valid.artAuto, claims: [{ target: null, atTurnId: TURN_ID }] }, revision: 1 },
    {
      artAuto: { ...valid.artAuto, claims: [{ target: { kind: "person" }, atTurnId: TURN_ID }] },
      revision: 1,
    },
    {
      artAuto: { ...valid.artAuto, claims: [{ target: { kind: "bad", id: "x" }, atTurnId: TURN_ID }] },
      revision: 1,
    },
    { artAuto: { ...valid.artAuto, claims: [{ target: { kind: "person", id: "player" } }] }, revision: 1 },
    { artAuto: { ...valid.artAuto, stopped: { reason: "unknown", at: AT } }, revision: 1 },
    { artAuto: { ...valid.artAuto, stopped: { reason: "generation_failed" } }, revision: 1 },
    { artAuto: { ...valid.artAuto, stopped: "stopped" }, revision: 1 },
  ];
  for (const input of bad) {
    assert.equal(parseArtAutoView(input), null, JSON.stringify(input).slice(0, 60));
  }
});

// --- Target planner --------------------------------------------------------

test("planner returns no targets for a null head Turn (earlier page, unread, concealed)", () => {
  assert.deepEqual(planAutomaticArtTargets({ headTurn: null, artView: artView(), campaign: campaign() }), []);
});

test("planner binds in order: place, player, then present known people in Turn order", () => {
  assert.deepEqual(planAutomaticArtTargets({ headTurn: turn(), artView: artView(), campaign: campaign() }), [
    { kind: "place", placeKey: "river dock" },
    { kind: "person", id: "player" },
    { kind: "person", id: "npc:1" },
    { kind: "person", id: "npc:2" },
  ]);
});

test("planner suppresses targets that have art from any source, including full-body-only", () => {
  const cases = [
    // Place with a current painting.
    [artView({ place: { assetId: "a", url: "/x.png", width: 1, height: 1 } }), "place", null],
    // Player with face art.
    [artView({ portraits: { player: portrait(["/a.png"]) } }), "person", "player"],
    // Player with figure-only (full-body) art.
    [artView({ portraits: { player: portrait([], ["/b.png"]) } }), "person", "player"],
    // NPC with figure-only art.
    [artView({ portraits: { "npc:1": portrait([], ["/f.png"]) } }), "person", "npc:1"],
  ];
  for (const [view, kind, id] of cases) {
    const targets = planAutomaticArtTargets({ headTurn: turn(), artView: view, campaign: campaign() });
    assert.ok(!targets.some((t) => t.kind === kind && (id === null || t.id === id)), `${kind}:${id}`);
  }
});

test("planner excludes linked owners even when urls and figureUrls are empty", () => {
  const targets = planAutomaticArtTargets({
    headTurn: turn(),
    artView: artView({
      portraits: { player: portrait([]), "npc:1": portrait([]) },
    }),
    campaign: campaign({
      playerOwner: { kind: "character", id: "char-1" },
      npcLinks: { "npc:1": { kind: "persona", id: "p-1" } },
    }),
  });
  assert.ok(!targets.some((t) => t.id === "player"));
  assert.ok(!targets.some((t) => t.id === "npc:1"));
  assert.ok(
    targets.some((t) => t.id === "npc:2"),
    "unlinked npc:2 stays eligible",
  );
});

test("planner excludes unintroduced and not-present people", () => {
  // npc:3 is knownToPlayer: false.
  const t1 = planAutomaticArtTargets({ headTurn: turn(), artView: artView(), campaign: campaign() });
  assert.ok(!t1.some((t) => t.id === "npc:3"));
  // npc:2 is known but not in presentIds.
  const t2 = planAutomaticArtTargets({
    headTurn: turn({
      stateAfter: {
        scene: { location: "River Dock", presentIds: ["npc:1"], time: { day: 1, part: "morning" } },
        npcs: [npc("npc:1"), npc("npc:2")],
      },
    }),
    artView: artView(),
    campaign: campaign(),
  });
  assert.ok(!t2.some((t) => t.id === "npc:2"));
});

test("planner handles null artView and empty location", () => {
  const t1 = planAutomaticArtTargets({ headTurn: turn(), artView: null, campaign: campaign() });
  assert.ok(t1.some((t) => t.kind === "place"));
  assert.ok(t1.some((t) => t.id === "player"));
  const t2 = planAutomaticArtTargets({
    headTurn: turn({
      stateAfter: {
        scene: { location: "", presentIds: [], time: { day: 1, part: "morning" } },
        npcs: [],
      },
    }),
    artView: artView(),
    campaign: campaign(),
  });
  assert.ok(!t2.some((t) => t.kind === "place"));
});

// --- Run gate --------------------------------------------------------------

const GATE = {
  paintAutomatically: true,
  lookArtShown: true,
  imageConnectionId: "conn-1",
  engineCompatible: true,
  paintDialogOpen: false,
  isLivePlayPage: true,
  stopped: null,
};

test("run gate passes when every condition holds", () => {
  assert.deepEqual(automaticRunGate(GATE), { ok: true });
});

test("run gate returns each skip reason in binding order", () => {
  const cases = [
    [{ paintAutomatically: false }, "disabled"],
    [{ lookArtShown: false }, "art_hidden"],
    [{ imageConnectionId: null }, "no_connection"],
    [{ imageConnectionId: "" }, "no_connection"],
    [{ engineCompatible: false }, "engine_incompatible"],
    [{ paintDialogOpen: true }, "dialog_open"],
    [{ isLivePlayPage: false }, "not_live_page"],
    [{ stopped: { reason: "generation_failed", at: AT } }, "stopped"],
  ];
  for (const [over, reason] of cases) {
    assert.deepEqual(automaticRunGate({ ...GATE, ...over }), { ok: false, reason }, reason);
  }
  // First failing gate wins in design order.
  assert.deepEqual(automaticRunGate({ ...GATE, paintAutomatically: false, lookArtShown: false }), {
    ok: false,
    reason: "disabled",
  });
  assert.deepEqual(automaticRunGate({ ...GATE, imageConnectionId: null, engineCompatible: false }), {
    ok: false,
    reason: "no_connection",
  });
});

// --- Status and copy -------------------------------------------------------

test("status copy matches the exact design strings", () => {
  assert.equal(AUTO_COPY.readyToReview, "Painting ready to review");
  assert.equal(AUTO_COPY.doneAnnouncement, "Painting ready.");
  assert.equal(AUTO_COPY.generationFailed, "Painting failed. The story and existing art are unchanged.");
  assert.equal(AUTO_COPY.generationFailedAction, "Paint again");
  assert.equal(AUTO_COPY.commitFailed, "The painting came back but was not saved.");
  assert.equal(AUTO_COPY.commitFailedAction, "Save painting");
  assert.equal(AUTO_COPY.twoImagePartial, HEAD_SAVED_FULL_BODY_FAILED_COPY);
  assert.equal(AUTO_COPY.twoImagePartialAction, "Paint the full body");
  assert.equal(
    AUTO_COPY.connectionGone,
    "The Image connection is unavailable. Choose another in Campaign settings. Existing art is unchanged.",
  );
  assert.equal(AUTO_COPY.capacityStopped, ART_AUTO_CAPACITY_STOPPED_COPY);
  assert.equal(AUTO_COPY.noConnectionSettings, "Automatic painting needs an Image connection.");
  assert.equal(AUTO_COPY.stoppedSettings, "Automatic painting stopped after a failed painting.");
  assert.equal(AUTO_COPY.resumeAction, "Resume");
  assert.equal(
    AUTO_COPY.importPolicy,
    "Automatic painting is off for imported campaigns. Turning it on may repaint places or people whose earlier automatic painting failed.",
  );
});

test("running copy names the target and formats elapsed time", () => {
  const cases = [
    [{ kind: "place", placeKey: "river dock" }, null, 0, "Painting this place · 0:00"],
    [{ kind: "person", id: "player" }, null, 41_000, "Painting you · 0:41"],
    [{ kind: "person", id: "npc:1" }, "Maren Ost", 65_000, "Painting Maren Ost · 1:05"],
    [{ kind: "person", id: "npc:1" }, null, 5000, "Painting this person · 0:05"],
    [{ kind: "place", placeKey: "x" }, null, 3_661_000, "Painting this place · 1:01:01"],
  ];
  for (const [target, personName, elapsedMs, expected] of cases) {
    assert.equal(automaticRunningCopy({ target, personName, elapsedMs }), expected);
  }
});

test("autoStatusView maps every status kind to copy and action", () => {
  const cases = [
    ["ready_review", AUTO_COPY.readyToReview, null],
    ["done", AUTO_COPY.doneAnnouncement, null],
    ["generation_failed", AUTO_COPY.generationFailed, "Paint again"],
    ["commit_failed", AUTO_COPY.commitFailed, "Save painting"],
    ["two_image_partial", AUTO_COPY.twoImagePartial, "Paint the full body"],
    ["connection_gone", AUTO_COPY.connectionGone, null],
    ["capacity_stopped", AUTO_COPY.capacityStopped, null],
  ];
  for (const [kind, message, actionLabel] of cases) {
    const view = autoStatusView(kind);
    assert.equal(view.kind, kind);
    assert.equal(view.message, message, kind);
    assert.equal(view.actionLabel, actionLabel, kind);
  }
  const running = autoStatusView("running", { target: { kind: "person", id: "player" }, elapsedMs: 2000 });
  assert.equal(running.message, "Painting you · 0:02");
  assert.equal(running.actionLabel, null);
});
