import test from "node:test";
import assert from "node:assert/strict";
import { SAVE_VERSION } from "../src/core/save-version.ts";
import { createHash } from "node:crypto";
import { isNodeInVersionGroup, skipAncestor, versionGroupForNode } from "../src/core/history.ts";
import { copiedActRollForTarget, copiedCheckForTarget, copiedMoveForTarget } from "../src/core/regenerate.ts";
import { applyStoredMoveOutcome, moveIdFor } from "../src/core/moves.ts";
import { CHECK_TIER_TABLE, checkIdFor, rollCheck } from "../src/core/check.ts";
import { RULES } from "../src/core/rules.ts";
import { checkTierFields } from "./core-helpers.mjs";

const SEED = "0123456789abcdef0123456789abcdef";
const RNG = "aaaaaaaaaaaa1111bbbbbbbbbbbb2222";
const sha256 = (value) => createHash("sha256").update(value).digest("hex");

test("version groups exclude corrections and include same-parent siblings", () => {
  const nodes = [
    { turnId: "a", parentId: "p", kind: "act", versionKey: RNG },
    { turnId: "b", parentId: "p", kind: "act", versionKey: RNG },
    { turnId: "c", parentId: "a", kind: "correction", versionKey: RNG },
    { turnId: "d", parentId: "p", kind: "act", versionKey: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" },
  ];
  assert.deepEqual(
    versionGroupForNode(nodes, nodes[0]).map((node) => node.turnId),
    ["a", "b"],
  );
  assert.equal(isNodeInVersionGroup(nodes, nodes[0], "b"), true);
  assert.equal(isNodeInVersionGroup(nodes, nodes[0], "c"), false);
  assert.equal(skipAncestor(nodes, "c")?.turnId, "a");
});

test("copied regeneration facts reuse the target check and stored move outcome", () => {
  const offer = checkTierFields("risky", { stake: "S", onCost: "C", onMiss: "M" });
  const pending = {
    id: checkIdFor(2, RNG),
    rulesVersion: SAVE_VERSION,
    storyPoint: 2,
    offer,
    result: rollCheck({ seed: SEED, checkId: checkIdFor(2, RNG), offer, sha256 }),
  };
  const target = {
    kind: "act",
    response: { prose: "P", recap: "R", suggestions: [], check: { ...offer } },
    stateAfter: { pendingCheck: pending },
    move: {
      id: moveIdFor(2, "pressure:1"),
      pressureId: "pressure:1",
      text: "Send a patrol.",
      delivery: 1,
      outcome: "shown",
      ack: "shown",
    },
  };
  assert.deepEqual(copiedCheckForTarget(target), pending);
  assert.deepEqual(copiedMoveForTarget(target), target.move);
  const noCheck = {
    ...target,
    response: { prose: "P", recap: "R", suggestions: [] },
    stateAfter: { pendingCheck: null },
  };
  assert.equal(copiedCheckForTarget(noCheck), null);
  assert.equal(copiedMoveForTarget({ ...target, kind: "opening" }), null);
  const state = {
    pressures: [
      {
        id: "pressure:1",
        name: "Lock Guild",
        goal: "Seal the river",
        nextMove: "Send a patrol.",
        sign: "Lanterns.",
        consequence: "Flood.",
        status: "active",
        clock: { segments: 4, filled: 0 },
        cadence: 4,
        lastMoveStoryPoint: 1,
        nudgedStoryPoint: null,
        recordsDormantAct: null,
      },
    ],
    carriedEvents: [],
    causeLog: [],
    pendingMove: null,
  };
  const copied = applyStoredMoveOutcome({
    state,
    stored: target.move,
    storyPoint: 3,
    selectedStoryPoint: 2,
    rules: RULES,
  });
  assert.equal(copied.outcome, "shown");
  assert.equal(state.pressures[0].clock.filled, 1);
  assert.equal(state.pendingMove, null);
});

test("copied regeneration facts include an instant act offer and roll", () => {
  const offer = checkTierFields("easy", { stake: "Lift the purse", onCost: "C", onMiss: "M" });
  const roll = {
    checkId: checkIdFor(2, RNG),
    dice: [3, 1, 1],
    total: 5,
    band: "miss",
  };
  const target = {
    kind: "act",
    response: { prose: "P", recap: "R", suggestions: [], check: offer },
    stateAfter: { pendingCheck: null },
    roll,
    move: null,
  };
  assert.deepEqual(copiedActRollForTarget(target), { offer, roll });
  assert.equal(copiedCheckForTarget(target), null);
  assert.equal(copiedActRollForTarget({ ...target, roll: null }), null);
  assert.equal(copiedActRollForTarget({ ...target, kind: "roll" }), null);
  assert.equal(
    copiedActRollForTarget({ ...target, response: { prose: "P", recap: "R", suggestions: [] } }),
    null,
  );
});
