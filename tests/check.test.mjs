import test from "node:test";
import assert from "node:assert/strict";
import { SAVE_VERSION } from "../src/core/save-version.ts";
import {
  CHECK_BANDS,
  CHECK_TIERS,
  CHECK_TIER_TABLE,
  bandForTotal,
  checkIdFor,
  checkRollBonus,
  checkTierFor,
  exactCheckDistribution,
  isInstantOffer,
  isMissBand,
  publicCheckView,
  publicPendingCheck,
  rollActCheck,
  rollCheck,
  shiftedTier,
  validateCheckOffer,
  validatePendingCheck,
  wholeCheckPercents,
} from "../src/core/check.ts";
import { offerForCheckTier } from "../src/core/decision.ts";
import { sha256 } from "./hash.mjs";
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

test("check tiers are 1d20 rows and offer validation matches a tier exactly", () => {
  assert.deepEqual(CHECK_TIER_TABLE, {
    routine: { count: 1, sides: 20, successAt: 3, instant: true },
    easy: { count: 1, sides: 20, successAt: 6, instant: true },
    risky: { count: 1, sides: 20, successAt: 11, instant: false },
    hard: { count: 1, sides: 20, successAt: 14, instant: false },
    desperate: { count: 1, sides: 20, successAt: 17, instant: false },
  });
  assert.deepEqual([...CHECK_BANDS], ["critical_success", "success", "miss", "critical_miss"]);
  const validOffer = validateCheckOffer({
    count: 1,
    sides: 20,
    successAt: 11,
    baseTier: "risky",
    edge: null,
    stake: "Cross the gate",
    onMiss: "The guard sees you",
    backOff: "allowed",
    pressureId: "pressure:1",
  });
  assert.equal(validOffer.ok, true, JSON.stringify(validOffer.errors));
  assert.equal(checkTierFor(validOffer.value), "risky");
  assert.equal(validOffer.value.baseTier, "risky");
  assert.equal(validOffer.value.edge, null);
  assert.equal("costAt" in validOffer.value, false);
  assert.equal("onCost" in validOffer.value, false);
  assert.equal(validateCheckOffer({ ...validOffer.value, costAt: 7 }).ok, false);
  assert.equal(validateCheckOffer({ ...validOffer.value, onCost: "Lose the map" }).ok, false);
  assert.equal(validateCheckOffer({ ...validOffer.value, successAt: 12 }).ok, false);
  assert.equal(
    validateCheckOffer({
      ...validOffer.value,
      count: 0,
      sides: 1,
      successAt: 1,
      stake: "x".repeat(501),
    }).ok,
    false,
  );
  const result = rollCheck({
    seed: SEED,
    checkId: checkIdFor(2, RNG2),
    offer: validOffer.value,
    sha256,
  });
  assert.equal(result.dice.length, 1);
  assert.equal(result.band, bandForTotal(validOffer.value, result.total, result.dice));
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
  assert.equal(
    validatePendingCheck({
      ...pending,
      result: { ...result, band: result.total === 20 ? "success" : "critical_success" },
    }).ok,
    false,
  );
  const publicView = publicCheckView(pending);
  assert.equal(publicView.tier, "risky");
  assert.equal(publicView.baseTier, "risky");
  assert.equal(publicView.edge, null);
  assert.equal(publicView.stake, "Cross the gate");
  assert.equal("successAt" in publicView, false);
  assert.equal("pressureId" in publicView, false);
  assert.equal("onCost" in publicView, false);
  assert.equal(publicView.percent.success + publicView.percent.miss, 100);
});

test("d20 boundaries, natural faces, and deterministic single-die rolls hold for every tier", () => {
  for (const tier of CHECK_TIERS) {
    const row = CHECK_TIER_TABLE[tier];
    const offer = checkTierFields(tier, { stake: "S", onMiss: "M" });
    assert.equal(bandForTotal(row, 1, [1]), "critical_miss", tier);
    assert.equal(bandForTotal(row, 20, [20]), "critical_success", tier);
    assert.equal(bandForTotal(row, row.successAt, [row.successAt]), "success", tier);
    assert.equal(bandForTotal(row, row.successAt - 1, [row.successAt - 1]), "miss", tier);
    assert.equal(isMissBand("miss"), true);
    assert.equal(isMissBand("critical_miss"), true);
    assert.equal(isMissBand("success"), false);
    assert.equal(isMissBand("critical_success"), false);
    assert.equal(CHECK_BANDS.includes("cost"), false);
    const rolled = rollActCheck({ seed: SEED, storyPoint: 2, rngKey: RNG2, offer, sha256 });
    assert.equal(rolled.result.dice.length, 1, tier);
    assert.ok(rolled.result.dice[0] >= 1 && rolled.result.dice[0] <= 20, tier);
    assert.equal(rolled.result.total, rolled.result.dice[0], tier);
    assert.equal(rolled.result.band, bandForTotal(row, rolled.result.dice[0], rolled.result.dice), tier);
    assert.deepEqual(rolled, rollActCheck({ seed: SEED, storyPoint: 2, rngKey: RNG2, offer, sha256 }));
  }
});

test("check offer validation and result validation reject mismatched tiers, edges, and natural bands", () => {
  const risky = checkTierFields("risky", { stake: "S", onMiss: "M" });
  assert.equal(validateCheckOffer({ ...risky, successAt: 12 }).ok, false);
  assert.equal(validateCheckOffer({ ...risky, baseTier: "hard" }).ok, false);
  assert.equal(
    validateCheckOffer({
      ...risky,
      baseTier: "hard",
      successAt: 11,
      edge: { label: "charm", kind: "strength" },
    }).ok,
    true,
  );
  assert.equal(
    validateCheckOffer({
      ...risky,
      baseTier: "easy",
      edge: { label: "brawling", kind: "weakness" },
    }).ok,
    true,
  );
  assert.equal(validateCheckOffer({ ...risky, edge: { label: "charm", kind: "strength" } }).ok, false);
  assert.equal(validateCheckOffer({ ...risky, edge: { label: "", kind: "strength" } }).ok, false);
  assert.equal(validateCheckOffer({ ...risky, edge: { label: "bad1", kind: "strength" } }).ok, false);
  assert.equal(validateCheckOffer({ ...risky, edge: { label: "charm", kind: "trait" } }).ok, false);
  assert.equal(shiftedTier("routine", "strength"), "routine");
  assert.equal(shiftedTier("desperate", "weakness"), "desperate");
  assert.equal(shiftedTier("risky", "strength"), "easy");
  assert.equal(shiftedTier("easy", "weakness"), "risky");
  assert.equal(shiftedTier("risky", null), "risky");

  const base = {
    id: checkIdFor(2, RNG2),
    rulesVersion: SAVE_VERSION,
    storyPoint: 2,
    offer: checkTierFields("risky", { stake: "S", onMiss: "M" }),
  };
  const validNatural = { dice: [20], total: 20, band: "critical_success" };
  assert.equal(validatePendingCheck({ ...base, result: validNatural }).ok, true);
  assert.equal(
    validatePendingCheck({ ...base, result: { dice: [20], total: 20, band: "success" } }).ok,
    false,
  );
  assert.equal(
    validatePendingCheck({
      ...base,
      result: { dice: [1], total: 1, band: "miss" },
    }).ok,
    false,
  );
  assert.equal(
    validatePendingCheck({
      ...base,
      result: { dice: [8], total: 8, band: "critical_success" },
    }).ok,
    false,
  );
  assert.equal(
    validatePendingCheck({
      ...base,
      result: { dice: [8], total: 8, band: "critical_miss" },
    }).ok,
    false,
  );
  assert.equal(validatePendingCheck({ ...base, result: { dice: [12], total: 12, band: "miss" } }).ok, false);
  // An instant base-tier offer (even shifted to a Risky target) never sits pending.
  const easyWeakened = offerForCheckTier({
    baseTier: "easy",
    edge: { label: "brawling", kind: "weakness" },
    stake: "S",
    onMiss: "M",
  });
  assert.equal(
    validatePendingCheck({
      ...base,
      offer: easyWeakened,
      result: { dice: [8], total: 8, band: "miss" },
    }).ok,
    false,
  );
  // A paused base-tier offer (even eased to an Easy target) stays valid pending.
  const riskyStrengthened = offerForCheckTier({
    baseTier: "risky",
    edge: { label: "charm", kind: "strength" },
    stake: "S",
    onMiss: "M",
    backOff: "none",
  });
  assert.equal(
    validatePendingCheck({
      ...base,
      offer: riskyStrengthened,
      result: { dice: [8], total: 8, band: "success" },
    }).ok,
    true,
  );
});

test("a decided check offer pre-rolls from the tier and keeps an active pressure link", () => {
  const open = opening();
  const offer = checkTierFields("risky", {
    stake: "Force the lock",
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
  assert.equal(isMissBand(actMiss.snapshot.pendingCheck?.result.band ?? ""), true);
  assert.equal(actMiss.snapshot.pendingCheck?.result.band, "critical_miss");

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
    decidedCheck: checkTierFields("risky", { stake: "S", onMiss: "M" }),
  });
  assert.equal(outcome.ok, true);
  const applied = applyCorrection(outcome.snapshot, [
    { kind: "npc", id: "npc:1", changes: { summary: "Corrected." } },
  ]);
  assert.equal(applied.ok, true);
  assert.deepEqual(applied.snapshot.pendingCheck, outcome.snapshot.pendingCheck);
});

test("five check tiers expose exact two-bucket percents and instant flags", () => {
  const expected = {
    routine: { instant: true, percent: { success: 90, miss: 10 }, counts: [18, 2] },
    easy: { instant: true, percent: { success: 75, miss: 25 }, counts: [15, 5] },
    risky: { instant: false, percent: { success: 50, miss: 50 }, counts: [10, 10] },
    hard: { instant: false, percent: { success: 35, miss: 65 }, counts: [7, 13] },
    desperate: { instant: false, percent: { success: 20, miss: 80 }, counts: [4, 16] },
  };
  assert.deepEqual([...CHECK_TIERS], ["routine", "easy", "risky", "hard", "desperate"]);
  for (const tier of CHECK_TIERS) {
    const offer = checkTierFields(tier, { stake: "S", onMiss: "M" });
    assert.equal(CHECK_TIER_TABLE[tier].instant, expected[tier].instant, tier);
    assert.equal(isInstantOffer(offer), expected[tier].instant, tier);
    const distribution = exactCheckDistribution(offer);
    assert.equal(distribution.denominator, 20n, tier);
    assert.equal(distribution.success, BigInt(expected[tier].counts[0]), tier);
    assert.equal(distribution.miss, BigInt(expected[tier].counts[1]), tier);
    assert.deepEqual(wholeCheckPercents(distribution), expected[tier].percent, tier);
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
  const risky = checkTierFields("risky", { stake: "S", onMiss: "M" });
  const easy = checkTierFields("easy", { stake: "S", onMiss: "M" });
  const accepted = validateCheckOffer({ ...risky, onBackOff: "Lose the lantern." });
  assert.equal(accepted.ok, true, JSON.stringify(accepted));
  assert.equal(accepted.value.backOff, "allowed");
  assert.equal(accepted.value.onBackOff, "Lose the lantern.");
  assert.equal(validateCheckOffer({ ...risky, backOff: "none" }).ok, true);
  assert.equal(validateCheckOffer({ ...risky, backOff: "none", onBackOff: "Cost." }).ok, false);
  assert.equal(validateCheckOffer({ ...risky, onBackOff: "x".repeat(501) }).ok, false);
  assert.equal(validateCheckOffer({ ...risky, onBackOff: "" }).ok, false);
  const longRisky = checkTierFields("risky", {
    stake: "S".repeat(500),
    onMiss: "M".repeat(500),
    onBackOff: "C".repeat(500),
  });
  assert.equal(validateCheckOffer(longRisky).ok, true);
  assert.equal(validateCheckOffer({ ...longRisky, stake: "S".repeat(501) }).ok, false);
  assert.equal(validateCheckOffer({ ...longRisky, onMiss: "M".repeat(501) }).ok, false);
  assert.equal(validateCheckOffer({ ...longRisky, onBackOff: "C".repeat(501) }).ok, false);
  assert.equal(validateCheckOffer({ ...risky, backOff: "sometimes" }).ok, false);
  assert.equal(validateCheckOffer(easy).ok, true);
  assert.equal(validateCheckOffer({ ...easy, backOff: "none" }).ok, false);
  assert.equal(validateCheckOffer({ ...easy, onBackOff: "Cost." }).ok, false);
  assert.equal(validateCheckOffer({ ...risky, pressureId: "pressure:1" }).value.pressureId, "pressure:1");
});

test("rollActCheck derives the check id and rolls deterministically with the injected hash", () => {
  const offer = checkTierFields("easy", { stake: "S", onMiss: "M" });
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
    onMiss: "M",
    pressureId: "pressure:1",
  });
  const checkId = checkIdFor(3, RNG2);
  for (const band of ["critical_success", "success"]) {
    applyLinkedMissEffect(state, {
      checkId,
      offer,
      result: { dice: [band === "success" ? 10 : 20], total: band === "success" ? 10 : 20, band },
      storyPoint: 3,
      rules: RULES,
    });
    assert.deepEqual(state.pressures[0].clock, { segments: 4, filled: 1 }, band);
    assert.equal(state.causeLog.length, 0, band);
  }
  for (const result of [
    { dice: [5], total: 5, band: "miss" },
    { dice: [1], total: 1, band: "critical_miss" },
  ]) {
    const before = state.causeLog.length;
    applyLinkedMissEffect(state, {
      checkId,
      offer,
      result,
      storyPoint: 3,
      rules: RULES,
    });
    assert.equal(state.causeLog.length, before + 1, result.band);
    const entry = state.causeLog.at(-1);
    assert.deepEqual(entry, {
      storyPoint: 3,
      pressureId: "pressure:1",
      ref: checkId,
      cause: "check_miss",
      filled: 1 + before + 1,
      segments: 4,
    });
  }
  assert.equal(state.pressures[0].clock.filled, 3);
});

test("offerForCheckTier applies edge shifts, clamps, and forced instant rules", () => {
  const rows = [
    {
      baseTier: "routine",
      edge: null,
      backOff: undefined,
      onBackOff: "Drop the coin.",
      wantTier: "routine",
      wantBackOff: "allowed",
      wantCost: undefined,
    },
    {
      baseTier: "easy",
      edge: null,
      backOff: "none",
      onBackOff: "Drop the coin.",
      wantTier: "easy",
      wantBackOff: "allowed",
      wantCost: undefined,
    },
    {
      baseTier: "risky",
      edge: null,
      backOff: "allowed",
      onBackOff: "Lose the deposit.",
      wantTier: "risky",
      wantBackOff: "allowed",
      wantCost: "Lose the deposit.",
    },
    {
      baseTier: "desperate",
      edge: null,
      backOff: "none",
      onBackOff: "Drop the coin.",
      wantTier: "desperate",
      wantBackOff: "none",
      wantCost: undefined,
    },
    {
      baseTier: "routine",
      edge: { label: "charm", kind: "strength" },
      backOff: "none",
      onBackOff: "Drop the coin.",
      wantTier: "routine",
      wantBackOff: "allowed",
      wantCost: undefined,
    },
    {
      baseTier: "desperate",
      edge: { label: "brawling", kind: "weakness" },
      backOff: "allowed",
      onBackOff: "Drop the coin.",
      wantTier: "desperate",
      wantBackOff: "allowed",
      wantCost: "Drop the coin.",
    },
    {
      baseTier: "risky",
      edge: { label: "charm", kind: "strength" },
      backOff: "none",
      onBackOff: "Drop the coin.",
      wantTier: "easy",
      wantBackOff: "none",
      wantCost: undefined,
    },
    {
      baseTier: "easy",
      edge: { label: "brawling", kind: "weakness" },
      backOff: "none",
      onBackOff: "Drop the coin.",
      wantTier: "risky",
      wantBackOff: "allowed",
      wantCost: undefined,
    },
    {
      baseTier: "risky",
      edge: { label: "charm", kind: "strength" },
      backOff: "allowed",
      onBackOff: "Lose the coin.",
      wantTier: "easy",
      wantBackOff: "allowed",
      wantCost: "Lose the coin.",
    },
    {
      baseTier: "easy",
      edge: { label: "brawling", kind: "weakness" },
      backOff: "allowed",
      onBackOff: "Lose the coin.",
      wantTier: "risky",
      wantBackOff: "allowed",
      wantCost: undefined,
    },
  ];
  for (const row of rows) {
    const offer = offerForCheckTier({
      baseTier: row.baseTier,
      edge: row.edge,
      stake: "S",
      onMiss: "M",
      ...(row.backOff !== undefined ? { backOff: row.backOff } : {}),
      onBackOff: row.onBackOff,
    });
    assert.equal(checkTierFor(offer), row.wantTier, row.baseTier);
    assert.equal(offer.baseTier, row.baseTier);
    assert.deepEqual(offer.edge, row.edge);
    assert.equal(offer.backOff, row.wantBackOff, row.baseTier);
    assert.equal(offer.onBackOff, row.wantCost, row.baseTier);
    assert.equal("onBackOff" in offer, row.wantCost !== undefined, row.baseTier);
    assert.equal(
      isInstantOffer(offer),
      row.baseTier === "routine" || row.baseTier === "easy",
      `instant follows baseTier ${row.baseTier}`,
    );
    const validated = validateCheckOffer(offer);
    assert.equal(validated.ok, true, `${row.baseTier}: ${JSON.stringify(validated.errors)}`);
  }
});

test("checkRollBonus displayed math matches engine bands for all 20 faces x 5 tiers x 3 edge modes", () => {
  const edgeModes = [null, "strength", "weakness"];
  for (const baseTier of CHECK_TIERS) {
    for (const edgeKind of edgeModes) {
      const edge = edgeKind === null ? null : { label: "test", kind: edgeKind };
      const offer = offerForCheckTier({
        baseTier,
        edge,
        stake: "S",
        onMiss: "M",
      });
      const bonus = checkRollBonus(offer);
      const baseTarget = CHECK_TIER_TABLE[baseTier].successAt;
      const finalTarget = offer.successAt;

      // The bonus formula is base target minus final target.
      assert.equal(bonus, baseTarget - finalTarget, `${baseTier}/${edgeKind}`);

      for (let face = 1; face <= 20; face += 1) {
        const engineBand = bandForTotal(offer, face, [face]);
        let displayedBand;
        if (face === 20) {
          displayedBand = "critical_success";
        } else if (face === 1) {
          displayedBand = "critical_miss";
        } else if (bonus > 0) {
          // Strength: face + bonus >= baseTarget
          displayedBand = face + bonus >= baseTarget ? "success" : "miss";
        } else if (bonus < 0) {
          // Weakness: raw face >= finalTarget (the UI states the raw-die target)
          displayedBand = face >= finalTarget ? "success" : "miss";
        } else {
          // No shift: face >= finalTarget
          displayedBand = face >= finalTarget ? "success" : "miss";
        }
        assert.equal(
          displayedBand,
          engineBand,
          `${baseTier}/${edgeKind}/face ${face}: displayed ${displayedBand} vs engine ${engineBand} (bonus ${bonus}, base ${baseTarget}, final ${finalTarget})`,
        );
      }

      // Probabilities are unchanged: the offer itself is untouched by the display.
      const distribution = exactCheckDistribution(offer);
      assert.equal(
        distribution.success + distribution.miss,
        distribution.denominator,
        `${baseTier}/${edgeKind} distribution sums to denominator`,
      );
    }
  }
});
