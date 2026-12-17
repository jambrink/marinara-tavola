import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { openingOutcome, actOutcome } from "./core-helpers.mjs";
import { createEmptyWorldSnapshot, validateWorldSnapshot } from "../src/core/world.ts";
import { validateTurnDocument } from "../src/core/turn.ts";
import { validateProgressDocument } from "../src/core/progress.ts";
import { readCampaign } from "../src/core/campaign.ts";

const NOW = "2026-12-15T00:00:00.000Z";
const RNG = "0123456789abcdef0123456789abcdef";

function records(overrides = {}) {
  return {
    recap: "Rain falls.",
    usedComplication: false,
    scene: { location: "River dock", present: [] },
    npcs: [],
    quests: [],
    facts: [],
    pressures: [],
    suggestions: [],
    ...overrides,
  };
}

function emptySnapshot() {
  const snapshot = createEmptyWorldSnapshot({ rngKey: RNG, storyPoint: 1, rulesVersion: 2 });
  snapshot.scene = { location: "River dock", presentIds: [] };
  return snapshot;
}

test("opening needs only a non-empty scene location and accepts zero pressures, NPCs, or quests", () => {
  const outcome = openingOutcome({
    raw: records(),
    probeId: "req-open",
    rngKey: RNG,
    parent: emptySnapshot(),
    storyPoint: 1,
    rulesVersion: 2,
  });
  assert.equal(outcome.ok, true, JSON.stringify(outcome));
  assert.equal(outcome.snapshot.pressures.length, 0);
  assert.equal(outcome.snapshot.npcs.length, 0);
  assert.equal(outcome.snapshot.quests.length, 0);
  assert.equal(outcome.snapshot.scene.location, "River dock");

  const missing = openingOutcome({
    raw: records({ scene: { location: "", present: [] } }),
    probeId: "req-open",
    rngKey: RNG,
    parent: emptySnapshot(),
    storyPoint: 1,
    rulesVersion: 2,
  });
  assert.equal(missing.ok, true, "a bad location falls back to Location not recorded");
  assert.equal(missing.snapshot.scene.location, "Location not recorded");

  const noScene = openingOutcome({
    raw: records({ scene: { location: "   ", present: [] } }),
    probeId: "req-open",
    rngKey: RNG,
    parent: emptySnapshot(),
    storyPoint: 1,
    rulesVersion: 2,
  });
  assert.equal(noScene.ok, true);
  assert.equal(noScene.snapshot.scene.location, "Location not recorded");
});

test("opening pressure creation accepts 0 to 3 pressures with cadence 4, 6, 8 and drops a fourth", () => {
  const pressures = Array.from({ length: 4 }, (_, index) => ({
    op: "create",
    ref: `new:pressure:${index}`,
    name: `Pressure ${index + 1}`,
    goal: "Goal",
    nextMove: "Move",
    sign: "Sign",
    consequence: "Consequence",
  }));
  const outcome = openingOutcome({
    raw: records({ pressures }),
    probeId: "req-open",
    rngKey: RNG,
    parent: emptySnapshot(),
    storyPoint: 1,
    rulesVersion: 2,
  });
  assert.equal(outcome.ok, true, JSON.stringify(outcome));
  assert.deepEqual(
    outcome.snapshot.pressures.map((pressure) => pressure.cadence),
    [4, 6, 8],
  );
  assert.ok(
    outcome.notices.some(
      (notice) => notice.code === "records_item_dropped" && notice.path === "records.pressures[3]",
    ),
  );
});

test("unknown NPCs store a description, rename when revealed, and keep knownToPlayer", () => {
  const opening = openingOutcome({
    raw: records({
      scene: { location: "River dock", present: ["new:npc:0"] },
      npcs: [
        {
          op: "create",
          ref: "new:npc:0",
          name: "A cloak in the mist",
          knownToPlayer: false,
          role: "Watcher",
        },
      ],
    }),
    probeId: "req-open",
    rngKey: RNG,
    parent: emptySnapshot(),
    storyPoint: 1,
    rulesVersion: 2,
  });
  assert.equal(opening.ok, true, JSON.stringify(opening));
  assert.equal(opening.snapshot.npcs[0].knownToPlayer, false);
  assert.equal(opening.snapshot.npcs[0].name, "A cloak in the mist");

  const act = actOutcome({
    raw: records({
      usedComplication: false,
      scene: { location: "River dock", present: ["npc:1"] },
      npcs: [
        {
          op: "update",
          id: "npc:1",
          changes: { name: "Odile", knownToPlayer: true },
        },
      ],
    }),
    probeId: "req-act",
    rngKey: "fedcba9876543210fedcba9876543210",
    parent: opening.snapshot,
    storyPoint: 2,
    rulesVersion: 2,
    seed: "0123456789abcdef0123456789abcdef",
    sha256: (value) => createHash("sha256").update(value).digest("hex"),
  });
  assert.equal(act.ok, true, JSON.stringify(act));
  assert.equal(act.snapshot.npcs[0].name, "Odile");
  assert.equal(act.snapshot.npcs[0].knownToPlayer, true);
});

test("world snapshot schema requires knownToPlayer and records schema 2", () => {
  const snap = emptySnapshot();
  assert.equal(validateWorldSnapshot(snap).ok, true);
  const bad = structuredClone(snap);
  delete bad.npcs;
  bad.npcs = [{ id: "npc:1", name: "X", status: "active" }];
  bad.counters.npc = 1;
  assert.equal(validateWorldSnapshot(bad).ok, false);
  assert.equal(validateWorldSnapshot({ ...snap, schemaVersion: 1 }).ok, false);
  assert.equal(validateWorldSnapshot({ ...snap, rulesVersion: 1 }).ok, false);
});

test("raw campaign reads classify current, older, newer, and invalid without migration", () => {
  const current = {
    schemaVersion: 4,
    id: "tavola:campaign:00000000-0000-4000-8000-000000000001",
    title: "Flooded City",
    premise: "A river city floods.",
    tone: "hopeful mystery",
    writingDirections: "",
    playerName: "Mira",
    playerDescription: "A ferry pilot.",
    contentBoundaries: "",
    recordsConnectionId: null,
    openingPlan: "",
    narratorConnectionId: "conn-1",
    seed: RNG,
    rulesVersion: 2,
    lifecycle: "ready",
    savePoints: [],
    createdAt: NOW,
    updatedAt: NOW,
  };
  assert.equal(readCampaign(current).ok, true);
  assert.equal(readCampaign({ ...current, schemaVersion: 3 }).kind, "older");
  assert.equal(readCampaign({ ...current, schemaVersion: 5 }).kind, "newer");
  assert.equal(readCampaign({ ...current, title: "" }).kind, "invalid");
});

test("Turn and Progress schema 2 validate a correction and its node", () => {
  const snapshot = emptySnapshot();
  snapshot.storyPoint = 2;
  const request = {
    kind: "correction",
    parentRequestId: "req-open",
    expectedHeadRequestId: "req-open",
    regenerateTargetRequestId: null,
    edits: [{ kind: "npc", id: "npc:1", changes: { name: "Odile" } }],
  };
  const turn = {
    schemaVersion: 2,
    id: "tavola:turn:00000000-0000-4000-8000-000000000002",
    campaignId: "tavola:campaign:00000000-0000-4000-8000-000000000001",
    parentId: "tavola:turn:00000000-0000-4000-8000-000000000001",
    kind: "correction",
    requestId: "req-corr",
    requestHash: "a".repeat(64),
    request,
    storyPoint: 2,
    rulesVersion: 2,
    response: { prose: "", recap: "Recap.", suggestions: [] },
    roll: null,
    backOff: null,
    move: null,
    operations: { npcs: [], quests: [], facts: [], pressures: [] },
    notices: [],
    model: null,
    records: null,
    checkDecision: null,
    timing: { requestedAt: NOW, startedAt: null, proseReadyAt: null },
    stateAfter: snapshot,
    createdAt: NOW,
  };
  assert.equal(validateTurnDocument(turn).ok, true);
  const progress = {
    schemaVersion: 2,
    campaignId: turn.campaignId,
    headTurnId: turn.id,
    nodes: [
      {
        turnId: turn.parentId,
        parentId: null,
        kind: "opening",
        requestId: "req-open",
        requestHash: "b".repeat(64),
        versionKey: RNG,
        storyPoint: 1,
        recap: "Opening.",
        createdAt: NOW,
        schemaVersion: 2,
        rulesVersion: 2,
        offeredCheckId: null,
        revealedCheckId: null,
      },
      {
        turnId: turn.id,
        parentId: turn.parentId,
        kind: "correction",
        requestId: turn.requestId,
        requestHash: turn.requestHash,
        versionKey: RNG,
        storyPoint: 2,
        recap: "Recap.",
        createdAt: NOW,
        schemaVersion: 2,
        rulesVersion: 2,
        offeredCheckId: null,
        revealedCheckId: null,
      },
    ],
    inflight: null,
    interrupted: [],
    turnLost: null,
  };
  assert.equal(validateProgressDocument(progress).ok, true);
});
