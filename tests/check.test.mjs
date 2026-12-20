import test from "node:test";
import assert from "node:assert/strict";
import { SAVE_VERSION } from "../src/core/save-version.ts";
import { createHash } from "node:crypto";
import {
  CHECK_TIER_TABLE,
  bandForTotal,
  checkIdFor,
  checkTierFor,
  publicCheckView,
  rollCheck,
  validateCheckOffer,
  validatePendingCheck,
} from "../src/core/check.ts";
import { openingOutcome, actOutcome, rollOutcome, backOffOutcome } from "./core-helpers.mjs";
import { applyCorrection } from "../src/core/correction.ts";
import { createEmptyWorldSnapshot } from "../src/core/world.ts";
import { validateTurnDocument } from "../src/core/turn.ts";
import { copiedCheckForTarget } from "../src/core/regenerate.ts";

const SEED = "0123456789abcdef0123456789abcdef";
const RNG = "0123456789abcdef0123456789abcdef";
const RNG2 = "fedcba9876543210fedcba9876543210";
const sha256 = (value) => createHash("sha256").update(value).digest("hex");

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

function opening() {
  const outcome = openingOutcome({
    raw: records({
      scene: { location: "River dock", present: ["new:npc:0"] },
      npcs: [{ op: "create", ref: "new:npc:0", name: "Warden", knownToPlayer: true }],
    }),
    probeId: "req-open",
    rngKey: RNG,
    parent: createEmptyWorldSnapshot({ rngKey: RNG, storyPoint: 1, rulesVersion: SAVE_VERSION }),
    storyPoint: 1,
    rulesVersion: SAVE_VERSION,
    plan: {
      mode: "opening",
      draft: {
        hook: "Main hook",
        opening: "Opening scene",
        threads: [
          {
            title: "Main thread",
            objective: "Main objective",
            lead: "Main lead",
            secret: "Main secret",
            turn: "Main turn",
            conclusion: "Main conclusion",
          },
        ],
        pressures: [
          {
            name: "Lock Guild",
            goal: "Seal the river",
            sign: "Chains rattle",
            consequence: "The river is sealed.",
            moves: ["Close one gate.", "Close two gates.", "Close three gates.", "Close all gates."],
          },
        ],
      },
    },
  });
  assert.equal(outcome.ok, true, JSON.stringify(outcome));
  return outcome;
}

test("check tiers, offer validation, pending validation, and public view hide thresholds", () => {
  assert.deepEqual(CHECK_TIER_TABLE, {
    easy: { count: 3, sides: 6, successAt: 9, costAt: 6 },
    risky: { count: 3, sides: 6, successAt: 11, costAt: 7 },
    hard: { count: 3, sides: 6, successAt: 13, costAt: 9 },
  });
  const validOffer = validateCheckOffer({
    count: 3,
    sides: 6,
    successAt: 11,
    costAt: 7,
    stake: "Cross the gate",
    onCost: "Lose the map",
    onMiss: "The guard sees you",
    pressureId: "pressure:1",
  });
  assert.equal(validOffer.ok, true);
  assert.equal(checkTierFor(validOffer.value), "risky");
  assert.equal(
    validateCheckOffer({
      ...validOffer.value,
      count: 0,
      sides: 1,
      successAt: 1,
      costAt: 0,
      stake: "x".repeat(301),
    }).ok,
    false,
  );
  const result = rollCheck({
    seed: SEED,
    checkId: checkIdFor(2, RNG2),
    offer: validOffer.value,
    sha256,
  });
  assert.equal(result.band, bandForTotal(validOffer.value, result.total));
  const pending = {
    id: checkIdFor(2, RNG2),
    rulesVersion: SAVE_VERSION,
    storyPoint: 2,
    offer: validOffer.value,
    result,
  };
  assert.equal(
    validatePendingCheck(pending, { storyPoint: 2, rngKey: RNG2, rulesVersion: SAVE_VERSION }).ok,
    true,
  );
  assert.equal(validatePendingCheck({ ...pending, rulesVersion: SAVE_VERSION - 1 }).ok, false);
  const publicView = publicCheckView(pending);
  assert.equal(publicView.tier, "risky");
  assert.equal(publicView.stake, "Cross the gate");
  assert.equal("successAt" in publicView, false);
  assert.equal("pressureId" in publicView, false);
  assert.equal(publicView.percent.success + publicView.percent.cost + publicView.percent.miss, 100);
});

test("a decided check offer pre-rolls from the tier and keeps an active pressure link", () => {
  const open = opening();
  const offer = {
    ...CHECK_TIER_TABLE.risky,
    stake: "Force the lock",
    onCost: "Lose the map",
    onMiss: "The Warden sees you",
    pressureId: "pressure:1",
  };
  const act = actOutcome({
    raw: records({ recap: "You reach for the lock." }),
    probeId: "req-act",
    rngKey: RNG2,
    parent: open.snapshot,
    storyPoint: 2,
    rulesVersion: SAVE_VERSION,
    seed: SEED,
    sha256,
    decidedCheck: offer,
  });
  assert.equal(act.ok, true, JSON.stringify(act));
  assert.equal(act.response.check?.stake, "Force the lock");
  assert.equal(act.snapshot.pendingCheck?.id, checkIdFor(2, RNG2));
  assert.equal(act.snapshot.pendingCheck?.offer.pressureId, "pressure:1");
  assert.deepEqual(
    act.snapshot.pendingCheck?.result,
    rollCheck({
      seed: SEED,
      checkId: checkIdFor(2, RNG2),
      offer,
      sha256,
    }),
  );
});

test("an inactive pressure link drops only the link with a non-public notice code", () => {
  const open = opening();
  const parent = {
    ...open.snapshot,
    pressures: open.snapshot.pressures.map((pressure) => ({ ...pressure, status: "resolved" })),
  };
  const offer = {
    ...CHECK_TIER_TABLE.easy,
    stake: "Force the lock",
    onCost: "Cost",
    onMiss: "Miss",
    pressureId: "pressure:1",
  };
  const act = actOutcome({
    raw: records(),
    probeId: "req-act",
    rngKey: RNG2,
    parent,
    storyPoint: 2,
    rulesVersion: SAVE_VERSION,
    seed: SEED,
    sha256,
    decidedCheck: offer,
  });
  assert.equal(act.ok, true, JSON.stringify(act));
  assert.equal(act.snapshot.pendingCheck?.offer.pressureId, undefined);
  assert.ok(
    act.notices.some(
      (notice) => notice.code === "check_link_dropped" && notice.path === "checkDecision.pressureId",
    ),
  );
});

test("Roll reveals the pending result and applies a linked Miss; Back off clears it without dice", () => {
  const open = opening();
  const offer = {
    ...CHECK_TIER_TABLE.easy,
    stake: "Force the lock",
    onCost: "Cost",
    onMiss: "Miss",
    pressureId: "pressure:1",
  };
  const act = actOutcome({
    raw: records(),
    probeId: "req-act",
    rngKey: RNG2,
    parent: open.snapshot,
    storyPoint: 2,
    rulesVersion: SAVE_VERSION,
    seed: SEED,
    sha256,
    decidedCheck: offer,
  });
  assert.equal(act.ok, true);
  const pending = act.snapshot.pendingCheck;
  // Find a seed/checkId fixture whose stored result is a miss by choosing a miss seed.
  const missSeed = "00000000000000000000000000000002";
  const actMiss = actOutcome({
    raw: records(),
    probeId: "req-act-miss",
    rngKey: RNG2,
    parent: open.snapshot,
    storyPoint: 2,
    rulesVersion: SAVE_VERSION,
    seed: missSeed,
    sha256,
    decidedCheck: offer,
  });
  assert.equal(actMiss.ok, true);
  assert.equal(actMiss.snapshot.pendingCheck?.result.band, "miss");

  const roll = rollOutcome({
    raw: records({ usedComplication: false }),
    probeId: "req-roll",
    rngKey: "11111111111111111111111111111111",
    parent: act.snapshot,
    storyPoint: 3,
    rulesVersion: SAVE_VERSION,
    checkId: pending.id,
    seed: SEED,
    sha256,
  });
  assert.equal(roll.ok, true, JSON.stringify(roll));
  assert.equal(roll.roll.checkId, pending.id);
  assert.deepEqual(roll.roll.dice, pending.result.dice);
  assert.equal(roll.response.check?.stake, "Force the lock");
  assert.equal(roll.snapshot.pendingCheck, null);

  const rollMiss = rollOutcome({
    raw: records(),
    probeId: "req-roll-miss",
    rngKey: "22222222222222222222222222222222",
    parent: actMiss.snapshot,
    storyPoint: 3,
    rulesVersion: SAVE_VERSION,
    checkId: actMiss.snapshot.pendingCheck.id,
    seed: missSeed,
    sha256,
  });
  assert.equal(rollMiss.ok, true, JSON.stringify(rollMiss));
  assert.equal(rollMiss.snapshot.pressures[0].clock.filled, 1);

  const backOff = backOffOutcome({
    raw: records(),
    probeId: "req-back",
    rngKey: "33333333333333333333333333333333",
    parent: act.snapshot,
    storyPoint: 3,
    rulesVersion: SAVE_VERSION,
    checkId: pending.id,
    seed: SEED,
    sha256,
  });
  assert.equal(backOff.ok, true, JSON.stringify(backOff));
  assert.equal(backOff.snapshot.pendingCheck, null);
  assert.equal(backOff.response.check, undefined);
});

test("a regenerated act copies the target check state and its offer, dice, and result", () => {
  const open = opening();
  const offer = {
    ...CHECK_TIER_TABLE.risky,
    stake: "Force the lock",
    onCost: "Cost",
    onMiss: "Miss",
  };
  const outcome = actOutcome({
    raw: records(),
    probeId: "req-act",
    rngKey: RNG2,
    parent: open.snapshot,
    storyPoint: 2,
    rulesVersion: SAVE_VERSION,
    seed: SEED,
    sha256,
    decidedCheck: offer,
  });
  assert.equal(outcome.ok, true);
  const pending = outcome.snapshot.pendingCheck;
  const target = {
    kind: "act",
    response: { prose: "P", recap: "R", suggestions: [], check: outcome.response.check },
    stateAfter: outcome.snapshot,
    move: null,
  };
  const copied = copiedCheckForTarget(target);
  assert.deepEqual(copied, pending);
  const regenerated = actOutcome({
    raw: records({ recap: "New prose." }),
    probeId: "req-regen",
    rngKey: RNG2,
    parent: open.snapshot,
    storyPoint: 2,
    rulesVersion: SAVE_VERSION,
    seed: SEED,
    sha256,
    regeneration: { copiedCheck: copied, storedMove: null },
  });
  assert.equal(regenerated.ok, true, JSON.stringify(regenerated));
  assert.deepEqual(regenerated.snapshot.pendingCheck, pending);
  assert.equal(regenerated.response.check?.stake, "Force the lock");
  assert.equal(regenerated.response.recap, "New prose.");
  // A target with no check cannot add one.
  const noCheck = actOutcome({
    raw: records(),
    probeId: "req-regen-2",
    rngKey: RNG2,
    parent: open.snapshot,
    storyPoint: 2,
    rulesVersion: SAVE_VERSION,
    seed: SEED,
    sha256,
    regeneration: { copiedCheck: null, storedMove: null },
  });
  assert.equal(noCheck.ok, true);
  assert.equal(noCheck.snapshot.pendingCheck, null);
  assert.equal(noCheck.response.check, undefined);
});

test("a regenerated act keeps the copied pressure link and does not freeze unrelated records", () => {
  const open = opening();
  const offer = {
    ...CHECK_TIER_TABLE.risky,
    stake: "Force the lock",
    onCost: "Cost",
    onMiss: "Miss",
    pressureId: "pressure:1",
  };
  const outcome = actOutcome({
    raw: records(),
    probeId: "req-act",
    rngKey: RNG2,
    parent: open.snapshot,
    storyPoint: 2,
    rulesVersion: SAVE_VERSION,
    seed: SEED,
    sha256,
    decidedCheck: offer,
  });
  assert.equal(outcome.ok, true, JSON.stringify(outcome));
  const pending = outcome.snapshot.pendingCheck;
  const target = {
    kind: "act",
    response: { prose: "P", recap: "R", suggestions: [], check: outcome.response.check },
    stateAfter: outcome.snapshot,
    move: null,
  };
  const copied = copiedCheckForTarget(target);
  for (const status of ["resolved", "dormant"]) {
    const regenerated = actOutcome({
      raw: records({
        pressures: [{ id: "pressure:1", status }],
        facts: [{ op: "add", text: "Unrelated fact.", kind: "condition" }],
      }),
      probeId: "req-regen",
      rngKey: RNG2,
      parent: open.snapshot,
      storyPoint: 2,
      rulesVersion: SAVE_VERSION,
      seed: SEED,
      sha256,
      regeneration: { copiedCheck: copied, storedMove: null },
    });
    assert.equal(regenerated.ok, true, `${status}: ${JSON.stringify(regenerated)}`);
    assert.deepEqual(regenerated.snapshot.pendingCheck, pending, status);
    assert.equal(regenerated.snapshot.pendingCheck.offer.pressureId, "pressure:1", status);
    assert.equal(regenerated.snapshot.pressures[0].status, "active", status);
    assert.equal(regenerated.snapshot.facts[0].text, "Unrelated fact.", status);
  }
});

test("corrections preserve a pending check byte-for-byte", () => {
  const open = opening();
  const outcome = actOutcome({
    raw: records(),
    probeId: "req-act",
    rngKey: RNG2,
    parent: open.snapshot,
    storyPoint: 2,
    rulesVersion: SAVE_VERSION,
    seed: SEED,
    sha256,
    decidedCheck: { ...CHECK_TIER_TABLE.easy, stake: "S", onCost: "C", onMiss: "M" },
  });
  assert.equal(outcome.ok, true);
  const applied = applyCorrection(outcome.snapshot, [
    { kind: "npc", id: "npc:1", changes: { summary: "Corrected." } },
  ]);
  assert.equal(applied.ok, true);
  assert.deepEqual(applied.snapshot.pendingCheck, outcome.snapshot.pendingCheck);
});
