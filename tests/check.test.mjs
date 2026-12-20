import test from "node:test";
import assert from "node:assert/strict";
import { SAVE_VERSION } from "../src/core/save-version.ts";
import { createHash } from "node:crypto";
import {
  CHECK_TIERS,
  CHECK_TIER_TABLE,
  bandForTotal,
  checkIdFor,
  checkTierFor,
  isInstantOffer,
  publicCheckView,
  publicPendingCheck,
  rollActCheck,
  rollCheck,
  validateCheckOffer,
  validatePendingCheck,
} from "../src/core/check.ts";
import { offerForCheckTier } from "../src/core/decision.ts";
import { checkTierFields, openingOutcome, actOutcome, rollOutcome, backOffOutcome } from "./core-helpers.mjs";
import { applyCorrection } from "../src/core/correction.ts";
import { createEmptyWorldSnapshot } from "../src/core/world.ts";
import { applyLinkedMissEffect } from "../src/core/reducer.ts";
import { pressureFromDraft } from "../src/core/plan.ts";
import { RULES } from "../src/core/rules.ts";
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
    routine: { count: 3, sides: 6, successAt: 7, costAt: 5, instant: true },
    easy: { count: 3, sides: 6, successAt: 9, costAt: 6, instant: true },
    risky: { count: 3, sides: 6, successAt: 11, costAt: 7, instant: false },
    hard: { count: 3, sides: 6, successAt: 13, costAt: 9, instant: false },
    desperate: { count: 3, sides: 6, successAt: 15, costAt: 11, instant: false },
  });
  const validOffer = validateCheckOffer({
    count: 3,
    sides: 6,
    successAt: 11,
    costAt: 7,
    stake: "Cross the gate",
    onCost: "Lose the map",
    onMiss: "The guard sees you",
    backOff: "allowed",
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
  const offer = checkTierFields("risky", {
    stake: "Force the lock",
    onCost: "Lose the map",
    onMiss: "The Warden sees you",
    pressureId: "pressure:1",
  });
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
  const offer = checkTierFields("risky", {
    stake: "Force the lock",
    onCost: "Cost",
    onMiss: "Miss",
    pressureId: "pressure:1",
  });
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
  const offer = checkTierFields("risky", {
    stake: "Force the lock",
    onCost: "Cost",
    onMiss: "Miss",
    pressureId: "pressure:1",
  });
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
  const offer = checkTierFields("risky", {
    stake: "Force the lock",
    onCost: "Cost",
    onMiss: "Miss",
  });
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
  const offer = checkTierFields("risky", {
    stake: "Force the lock",
    onCost: "Cost",
    onMiss: "Miss",
    pressureId: "pressure:1",
  });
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
    decidedCheck: checkTierFields("risky", { stake: "S", onCost: "C", onMiss: "M" }),
  });
  assert.equal(outcome.ok, true);
  const applied = applyCorrection(outcome.snapshot, [
    { kind: "npc", id: "npc:1", changes: { summary: "Corrected." } },
  ]);
  assert.equal(applied.ok, true);
  assert.deepEqual(applied.snapshot.pendingCheck, outcome.snapshot.pendingCheck);
});

test("five check tiers expose exact whole percents and instant flags", () => {
  const expected = {
    routine: { instant: true, percent: { success: 91, cost: 7, miss: 2 } },
    easy: { instant: true, percent: { success: 74, cost: 21, miss: 5 } },
    risky: { instant: false, percent: { success: 50, cost: 41, miss: 9 } },
    hard: { instant: false, percent: { success: 26, cost: 48, miss: 26 } },
    desperate: { instant: false, percent: { success: 9, cost: 41, miss: 50 } },
  };
  assert.deepEqual([...CHECK_TIERS], ["routine", "easy", "risky", "hard", "desperate"]);
  for (const tier of CHECK_TIERS) {
    const offer = checkTierFields(tier, { stake: "S", onCost: "C", onMiss: "M" });
    assert.equal(CHECK_TIER_TABLE[tier].instant, expected[tier].instant, tier);
    assert.equal(isInstantOffer(offer), expected[tier].instant, tier);
    const pending = {
      id: checkIdFor(2, RNG2),
      rulesVersion: SAVE_VERSION,
      storyPoint: 2,
      offer,
      result: rollCheck({ seed: SEED, checkId: checkIdFor(2, RNG2), offer, sha256 }),
    };
    assert.deepEqual(publicCheckView(pending).percent, expected[tier].percent, tier);
    assert.equal(publicPendingCheck(pending).tier, tier);
  }
});

test("check offer validation covers backOff and onBackOff for stored offers", () => {
  const risky = checkTierFields("risky", { stake: "S", onCost: "C", onMiss: "M" });
  const easy = checkTierFields("easy", { stake: "S", onCost: "C", onMiss: "M" });
  const accepted = validateCheckOffer({ ...risky, onBackOff: "Lose the lantern." });
  assert.equal(accepted.ok, true, JSON.stringify(accepted));
  assert.equal(accepted.value.backOff, "allowed");
  assert.equal(accepted.value.onBackOff, "Lose the lantern.");
  assert.equal(validateCheckOffer({ ...risky, backOff: "none" }).ok, true);
  assert.equal(validateCheckOffer({ ...risky, backOff: "none", onBackOff: "Cost." }).ok, false);
  assert.equal(validateCheckOffer({ ...risky, onBackOff: "x".repeat(301) }).ok, false);
  assert.equal(validateCheckOffer({ ...risky, onBackOff: "" }).ok, false);
  assert.equal(validateCheckOffer({ ...risky, backOff: "sometimes" }).ok, false);
  assert.equal(validateCheckOffer(easy).ok, true);
  assert.equal(validateCheckOffer({ ...easy, backOff: "none" }).ok, false);
  assert.equal(validateCheckOffer({ ...easy, onBackOff: "Cost." }).ok, false);
  assert.equal(validateCheckOffer({ ...risky, pressureId: "pressure:1" }).value.pressureId, "pressure:1");
});

test("rollActCheck derives the check id and rolls deterministically with the injected hash", () => {
  const offer = checkTierFields("easy", { stake: "S", onCost: "C", onMiss: "M" });
  let hashCalls = 0;
  const countingHash = (value) => {
    hashCalls += 1;
    return sha256(value);
  };
  const first = rollActCheck({
    seed: SEED,
    storyPoint: 2,
    rngKey: RNG2,
    offer,
    sha256: countingHash,
  });
  const second = rollActCheck({ seed: SEED, storyPoint: 2, rngKey: RNG2, offer, sha256 });
  assert.equal(first.checkId, checkIdFor(2, RNG2));
  assert.deepEqual(first, second);
  assert.deepEqual(first.result, rollCheck({ seed: SEED, checkId: first.checkId, offer, sha256 }));
  assert.ok(hashCalls > 0);
});

test("applyLinkedMissEffect advances the linked pressure once with the check id as ref", () => {
  const pressure = pressureFromDraft(
    {
      name: "Lock Guild",
      goal: "Seal the river",
      sign: "Chains rattle",
      consequence: "The river is sealed.",
      moves: ["One.", "Two.", "Three.", "Four."],
    },
    { id: "pressure:1", storyPoint: 2 },
  );
  const state = {
    pressures: [{ ...pressure, clock: { segments: 4, filled: 1 } }],
    carriedEvents: [],
    causeLog: [],
    pendingMove: null,
  };
  const offer = checkTierFields("easy", {
    stake: "S",
    onCost: "C",
    onMiss: "M",
    pressureId: "pressure:1",
  });
  const checkId = checkIdFor(3, RNG2);
  applyLinkedMissEffect(state, {
    checkId,
    offer,
    result: { dice: [1, 1, 1], total: 3, band: "miss" },
    storyPoint: 3,
    rules: RULES,
  });
  assert.deepEqual(state.pressures[0].clock, { segments: 4, filled: 2 });
  assert.equal(state.causeLog.length, 1);
  assert.deepEqual(state.causeLog[0], {
    storyPoint: 3,
    pressureId: "pressure:1",
    ref: checkId,
    cause: "check_miss",
    filled: 2,
    segments: 4,
  });
  applyLinkedMissEffect(state, {
    checkId,
    offer,
    result: { dice: [6, 6, 6], total: 18, band: "success" },
    storyPoint: 3,
    rules: RULES,
  });
  assert.deepEqual(state.pressures[0].clock, { segments: 4, filled: 2 });
});

test("offerForCheckTier omits onBackOff on instant offers and keeps paused values", () => {
  const rows = [
    {
      tier: "routine",
      backOff: undefined,
      onBackOff: "Drop the coin.",
      wantBackOff: "allowed",
      wantCost: undefined,
    },
    {
      tier: "easy",
      backOff: "none",
      onBackOff: "Drop the coin.",
      wantBackOff: "allowed",
      wantCost: undefined,
    },
    {
      tier: "risky",
      backOff: "allowed",
      onBackOff: "Lose the deposit.",
      wantBackOff: "allowed",
      wantCost: "Lose the deposit.",
    },
    {
      tier: "desperate",
      backOff: "none",
      onBackOff: "Drop the coin.",
      wantBackOff: "none",
      wantCost: undefined,
    },
  ];
  for (const row of rows) {
    const offer = offerForCheckTier({
      tier: row.tier,
      stake: "S",
      onCost: "C",
      onMiss: "M",
      ...(row.backOff !== undefined ? { backOff: row.backOff } : {}),
      onBackOff: row.onBackOff,
    });
    assert.equal(offer.backOff, row.wantBackOff, row.tier);
    assert.equal(offer.onBackOff, row.wantCost, row.tier);
    assert.equal("onBackOff" in offer, row.wantCost !== undefined, row.tier);
    const validated = validateCheckOffer(offer);
    assert.equal(validated.ok, true, `${row.tier}: ${JSON.stringify(validated.errors)}`);
  }
});
