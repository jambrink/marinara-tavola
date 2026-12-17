import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { canonicalJson } from "../src/core/canonical.ts";
import {
  CHECK_BAND_LABELS,
  checkIdFor,
  checkTierFor,
  exactCheckDistribution,
  publicCheckView,
  publicPendingCheck,
  rollCheck,
  roundedBasisPointsFromBigInt,
  roundedPercentFromBigInt,
  sampleDice,
  validateCheckOffer,
  validatePendingCheck,
} from "../src/core/check.ts";
import { validateWorldSnapshot } from "../src/core/world.ts";
import { evaluateActResponse } from "../src/core/act.ts";
import { evaluateRollResponse, evaluateBackOffResponse } from "../src/core/check-turns.ts";
import { applyCorrection } from "../src/core/correction.ts";
import { validateModelResponse } from "../src/core/response.ts";
import { validateTurnDocument } from "../src/core/turn.ts";
import {
  BACK_OFF_INSTRUCTION,
  ROLL_INSTRUCTION,
  TRY_INSTRUCTION,
  buildActMessages,
  fitActMessages,
} from "../src/core/prompt.ts";

const NOW = "2026-12-15T00:00:00.000Z";
const SEED = "0123456789abcdef0123456789abcdef";
const OFFER_RNG = "aaaaaaaaaaaa1111bbbbbbbbbbbb2222";
const ACT_RNG = "cccccccccccc3333dddddddddddd4444";
const ROLL_RNG = "eeeeeeeeeeee5555ffffffffffff6666";
const TURN_ROOT_ID = "tavola:turn:00000000-0000-4000-8000-000000000002";
const TURN_ID = "tavola:turn:00000000-0000-4000-8000-000000000003";
const CAMPAIGN_ID = "tavola:campaign:00000000-0000-4000-8000-000000000001";
const OFFER = {
  count: 2,
  sides: 6,
  successAt: 10,
  costAt: 7,
  stake: "Cross the river",
  onCost: "Lose the map",
  onMiss: "The warden sees you",
  pressureId: "pressure:1",
};

function sha256Hex(value) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function makeSnapshot(overrides = {}) {
  return {
    schemaVersion: 1,
    rulesVersion: 1,
    storyPoint: 2,
    rngKey: OFFER_RNG,
    counters: { npc: 0, quest: 0, pressure: 2, fact: 0 },
    npcs: [],
    quests: [],
    facts: [],
    pressures: [
      {
        id: "pressure:1",
        name: "Lock Guild",
        goal: "Keep the gates closed.",
        nextMove: "Send a patrol.",
        sign: "Lanterns move.",
        consequence: "The lower district floods.",
        status: "active",
        clock: { segments: 4, filled: 0 },
        cadence: 3,
        lastMoveStoryPoint: 2,
        nudgedStoryPoint: null,
      },
      {
        id: "pressure:2",
        name: "Flood Tide",
        goal: "Rise before dawn.",
        nextMove: "Break the levee.",
        sign: "Water seeps.",
        consequence: "The docks sink.",
        status: "active",
        clock: { segments: 4, filled: 0 },
        cadence: 4,
        lastMoveStoryPoint: 2,
        nudgedStoryPoint: null,
      },
    ],
    scene: { location: "Dock", presentIds: [] },
    pendingCheck: null,
    pendingMove: null,
    carriedEvents: [],
    causeLog: [],
    ...overrides,
  };
}

function pendingFor(result, options = {}) {
  const storyPoint = options.storyPoint ?? 2;
  const rngKey = options.rngKey ?? OFFER_RNG;
  const offer = options.offer ?? OFFER;
  return {
    id: checkIdFor(storyPoint, rngKey),
    rulesVersion: 1,
    storyPoint,
    offer,
    result,
  };
}

function actRaw(overrides = {}) {
  return {
    beats: [{ kind: "narration", text: "The quay is quiet." }],
    recap: "The quay is quiet.",
    choices: [],
    changes: {},
    ...overrides,
  };
}

function modelInfo() {
  return {
    modelName: "fake-model",
    providerImplementation: "FakeProvider",
    usage: { promptTokens: 10, outputTokens: 20, reasoningTokens: null },
    latencyMs: 12,
    finishReason: "stop",
    repairAttempted: false,
    repairSucceeded: false,
  };
}

function collectKeys(value, found = []) {
  if (Array.isArray(value)) {
    for (const entry of value) collectKeys(entry, found);
    return found;
  }
  if (value && typeof value === "object") {
    for (const [key, entry] of Object.entries(value)) {
      found.push(key);
      collectKeys(entry, found);
    }
  }
  return found;
}

test("check offers enforce integer bounds, thresholds, text limits, and pressure ids", () => {
  const valid = validateCheckOffer(OFFER);
  assert.equal(valid.ok, true, JSON.stringify(valid));
  if (valid.ok) {
    assert.deepEqual(valid.value, OFFER);
    assert.equal(validatePendingCheck(pendingFor({ dice: [1, 1], total: 2, band: "miss" })).ok, true);
  }
  const omitted = validateCheckOffer({ ...OFFER, pressureId: "" });
  assert.equal(omitted.ok, true);
  assert.equal(Object.hasOwn(omitted.value, "pressureId"), false);
  const local = validateCheckOffer({ ...OFFER, pressureId: "new:pressure:0" });
  assert.equal(local.ok, true);
  const localDenied = validateCheckOffer(
    { ...OFFER, pressureId: "new:pressure:0" },
    { allowLocalPressure: false },
  );
  assert.equal(localDenied.ok, false);

  const cases = [
    [{ ...OFFER, count: 0 }, "check.count"],
    [{ ...OFFER, count: 13 }, "check.count"],
    [{ ...OFFER, count: 1.5 }, "check.count"],
    [{ ...OFFER, sides: 1 }, "check.sides"],
    [{ ...OFFER, sides: 101 }, "check.sides"],
    [{ ...OFFER, costAt: 2, successAt: 5 }, "check.thresholds"],
    [{ ...OFFER, costAt: 10, successAt: 10 }, "check.thresholds"],
    [{ ...OFFER, costAt: 7, successAt: 13 }, "check.thresholds"],
    [{ ...OFFER, successAt: 6 }, "check.thresholds"],
    [{ ...OFFER, stake: "   " }, "check.stake.required"],
    [{ ...OFFER, stake: "x".repeat(301) }, "check.stake.too_long"],
    [{ ...OFFER, onCost: "" }, "check.onCost.required"],
    [{ ...OFFER, onMiss: 5 }, "check.onMiss.required"],
    [{ ...OFFER, pressureId: "pressure:99x" }, "check.pressureId"],
    [{ ...OFFER, pressureId: 7 }, "check.pressureId"],
  ];
  for (const [input, code] of cases) {
    const result = validateCheckOffer(input);
    assert.equal(result.ok, false, JSON.stringify(input));
    assert.ok(
      result.errors.some((entry) => entry.code === code),
      `expected ${code} for ${JSON.stringify(input).slice(0, 120)}`,
    );
  }
});

test("exact distributions match brute force and keep exact BigInt totals", () => {
  function brute(count, sides, costAt, successAt) {
    let success = 0;
    let cost = 0;
    let miss = 0;
    const walk = (depth, sum) => {
      if (depth === count) {
        if (sum >= successAt) success += 1;
        else if (sum >= costAt) cost += 1;
        else miss += 1;
        return;
      }
      for (let face = 1; face <= sides; face += 1) walk(depth + 1, sum + face);
    };
    walk(0, 0);
    const denominator = sides ** count;
    return {
      denominator: BigInt(denominator),
      success: BigInt(success),
      cost: BigInt(cost),
      miss: BigInt(miss),
    };
  }
  for (const [count, sides, costAt, successAt] of [
    [1, 2, 1, 2],
    [2, 6, 7, 10],
    [3, 7, 8, 14],
  ]) {
    const expected = brute(count, sides, costAt, successAt);
    const actual = exactCheckDistribution({ count, sides, costAt, successAt });
    assert.deepEqual(actual, expected, `${count}d${sides}`);
    assert.equal(actual.denominator, BigInt(sides) ** BigInt(count));
  }

  const large = exactCheckDistribution({ count: 12, sides: 100, costAt: 650, successAt: 700 });
  assert.equal(large.denominator, 100n ** 12n);
  assert.equal(large.success + large.cost + large.miss, large.denominator);
  assert.ok(large.success > 0n && large.cost > 0n && large.miss > 0n);

  assert.equal(roundedPercentFromBigInt(1n, 6n), 17);
  assert.equal(roundedPercentFromBigInt(2n, 3n), 67);
  assert.equal(roundedBasisPointsFromBigInt(1n, 6n), 1667);

  const pending = pendingFor({ dice: [1, 1], total: 2, band: "miss" });
  const publicView = publicPendingCheck(pending);
  assert.deepEqual(Object.keys(publicView).sort(), ["id", "onCost", "onMiss", "percent", "stake", "tier"]);
  assert.equal(publicView.id, pending.id);
  assert.equal(publicView.tier, null, "a rules 1 offer has no tier");
  assert.equal(publicView.stake, OFFER.stake);
  assert.equal(publicView.onCost, OFFER.onCost);
  assert.equal(publicView.onMiss, OFFER.onMiss);
  const percentSum = publicView.percent.success + publicView.percent.cost + publicView.percent.miss;
  assert.ok(Math.abs(percentSum - 100) <= 1);
  assert.equal(percentSum, 100);
  assert.equal(Number.isInteger(publicView.percent.success), true);
  assert.equal(Number.isInteger(publicView.percent.cost), true);
  assert.equal(Number.isInteger(publicView.percent.miss), true);
  for (const removed of [
    "count",
    "sides",
    "successAt",
    "costAt",
    "formula",
    "denominator",
    "pressureId",
    "rulesVersion",
    "result",
    "dice",
    "total",
    "band",
  ]) {
    assert.equal(JSON.stringify(publicView).includes(`"${removed}"`), false, removed);
  }

  assert.equal(checkTierFor({ count: 3, sides: 6, successAt: 9, costAt: 6 }), "easy");
  assert.equal(checkTierFor({ count: 3, sides: 6, successAt: 11, costAt: 7 }), "risky");
  assert.equal(checkTierFor({ count: 3, sides: 6, successAt: 13, costAt: 9 }), "hard");
  const tierOffers = [
    { tier: "easy", successAt: 9, costAt: 6 },
    { tier: "risky", successAt: 11, costAt: 7 },
    { tier: "hard", successAt: 13, costAt: 9 },
  ];
  for (const entry of tierOffers) {
    const rulesOneView = publicCheckView({
      id: pending.id,
      offer: { ...OFFER, count: 3, sides: 6, successAt: entry.successAt, costAt: entry.costAt },
      rulesVersion: 1,
    });
    assert.equal(rulesOneView.tier, null, `rules 1 ${entry.tier} offer has tier null`);
    const rulesTwoView = publicCheckView({
      id: pending.id,
      offer: { ...OFFER, count: 3, sides: 6, successAt: entry.successAt, costAt: entry.costAt },
      rulesVersion: 2,
    });
    assert.equal(rulesTwoView.tier, entry.tier, `rules 2 ${entry.tier} offer has its tier`);
  }
  const risky = publicCheckView({
    id: pending.id,
    offer: { ...OFFER, count: 3, sides: 6, successAt: 11, costAt: 7 },
    rulesVersion: 2,
  });
  assert.equal(risky.tier, "risky");
  assert.deepEqual(risky.percent, { success: 50, cost: 41, miss: 9 });
  assert.deepEqual(CHECK_BAND_LABELS, {
    success: "Success",
    cost: "Partial success",
    miss: "Miss",
  });
});

test("rejection sampling skips the modulo-bias reject region and is deterministic", () => {
  // floor(2^32 / 6) * 6 = 4294967292. Values 4294967292..4294967295 are rejected.
  const values = [4294967292, 4294967295, 0, 5];
  let index = 0;
  assert.deepEqual(
    sampleDice(2, 6, () => values[index++]),
    [1, 6],
  );

  const checkId = checkIdFor(2, OFFER_RNG);
  const manualSource = (id) => {
    let block = 0;
    let offset = 8;
    let hex = "";
    return () => {
      if (offset >= 8) {
        hex = sha256Hex(`${SEED}|dice|${id}|${block}`);
        block += 1;
        offset = 0;
      }
      const value = parseInt(hex.slice(offset * 8, offset * 8 + 8), 16);
      offset += 1;
      return value;
    };
  };
  const dice = sampleDice(2, 6, manualSource(checkId));
  assert.deepEqual(dice, rollCheck({ seed: SEED, checkId, offer: OFFER, sha256: sha256Hex }).dice);
  const again = rollCheck({ seed: SEED, checkId, offer: OFFER, sha256: sha256Hex });
  assert.deepEqual(again, rollCheck({ seed: SEED, checkId, offer: OFFER, sha256: sha256Hex }));
  assert.equal(checkId, `check:2:${OFFER_RNG.slice(0, 12)}:0`);
  const other = rollCheck({
    seed: SEED,
    checkId: checkIdFor(3, ACT_RNG),
    offer: OFFER,
    sha256: sha256Hex,
  });
  assert.notDeepEqual(other.dice, again.dice);

  // Twelve dice cross the 8-uint32 boundary of one SHA-256 digest.
  const wideOffer = { ...OFFER, count: 12, sides: 100, costAt: 650, successAt: 700 };
  const wideDice = sampleDice(12, 100, manualSource(checkId));
  const wideRoll = rollCheck({ seed: SEED, checkId, offer: wideOffer, sha256: sha256Hex });
  assert.deepEqual(wideRoll.dice, wideDice);
  assert.equal(wideRoll.dice.length, 12);
  for (const die of wideRoll.dice) {
    assert.ok(Number.isInteger(die) && die >= 1 && die <= 100, `die ${die} is in range`);
  }
  assert.equal(
    wideRoll.total,
    wideRoll.dice.reduce((sum, die) => sum + die, 0),
  );
  assert.deepEqual(wideRoll, rollCheck({ seed: SEED, checkId, offer: wideOffer, sha256: sha256Hex }));
});

test("pending check schema validates full result consistency and pressure links", () => {
  const pending = pendingFor({ dice: [1, 1], total: 2, band: "miss" });
  const valid = makeSnapshot({ pendingCheck: pending });
  assert.equal(validateWorldSnapshot(valid).ok, true, JSON.stringify(validateWorldSnapshot(valid)));

  const badPendings = [
    { ...pending, id: "check:bad" },
    { ...pending, id: checkIdFor(2, ACT_RNG) },
    { ...pending, result: { ...pending.result, dice: [1] } },
    { ...pending, result: { dice: [1, 7], total: 8, band: "cost" } },
    { ...pending, result: { dice: [1, 1], total: 3, band: "miss" } },
    { ...pending, result: { dice: [6, 6], total: 12, band: "miss" } },
    { ...pending, offer: { ...OFFER, costAt: 2 } },
  ];
  for (const bad of badPendings) {
    const result = validateWorldSnapshot(makeSnapshot({ pendingCheck: bad }));
    assert.equal(result.ok, false, JSON.stringify(bad).slice(0, 120));
  }
  const inactive = makeSnapshot({
    pendingCheck: pending,
    pressures: makeSnapshot().pressures.map((entry) =>
      entry.id === "pressure:1" ? { ...entry, status: "resolved" } : entry,
    ),
  });
  assert.equal(validateWorldSnapshot(inactive).ok, false);

  const withLog = makeSnapshot({
    causeLog: [
      {
        storyPoint: 2,
        pressureId: "pressure:1",
        ref: checkIdFor(2, OFFER_RNG),
        cause: "check_miss",
        filled: 1,
        segments: 4,
      },
    ],
    carriedEvents: [
      {
        kind: "pressure_triggered",
        pressureId: "pressure:2",
        consequence: "The docks sink.",
        storyPoint: 2,
        ref: checkIdFor(2, OFFER_RNG),
      },
    ],
  });
  assert.equal(validateWorldSnapshot(withLog).ok, true, JSON.stringify(validateWorldSnapshot(withLog)));
  const badLog = makeSnapshot({
    causeLog: [{ ...withLog.causeLog[0], filled: 5 }],
    carriedEvents: [{ ...withLog.carriedEvents[0], kind: "other" }],
  });
  assert.equal(validateWorldSnapshot(badLog).ok, false);
});

test("response check policy protects fields, resolves links, and requires try checks", () => {
  const existing = {
    pressures: { "pressure:1": { status: "resolved" }, "pressure:2": { status: "dormant" } },
  };
  const droppedLink = validateModelResponse(actRaw({ check: { ...OFFER, pressureId: "pressure:1" } }), {
    probeId: "req-1",
    opening: false,
    actionKind: "say",
    existing,
  });
  assert.equal(droppedLink.ok, true);
  if (droppedLink.ok) {
    assert.ok(droppedLink.value.check);
    assert.equal(droppedLink.value.check.pressureId, undefined);
    assert.ok(droppedLink.notices.some((entry) => entry.code === "optional_ref_dropped"));
    assert.ok(
      droppedLink.semanticErrors.some(
        (entry) => entry.code === "optional_ref_inactive" && entry.effect === "field_dropped",
      ),
    );
  }
  const dormantKept = validateModelResponse(actRaw({ check: { ...OFFER, pressureId: "pressure:2" } }), {
    probeId: "req-1",
    opening: false,
    actionKind: "say",
    existing,
  });
  assert.equal(dormantKept.ok, true);
  if (dormantKept.ok) assert.equal(dormantKept.value.check.pressureId, "pressure:2");

  const protectedCheck = validateModelResponse(
    actRaw({
      check: { ...OFFER, dice: [1, 1], total: 2, band: "miss", id: "check:2:aaaaaaaaaaaa:0" },
    }),
    { probeId: "req-1", opening: false, actionKind: "say" },
  );
  assert.equal(protectedCheck.ok, true);
  if (protectedCheck.ok) {
    assert.equal(protectedCheck.value.check, undefined);
    assert.ok(protectedCheck.notices.some((entry) => entry.code === "protected_field_rejected"));
    assert.ok(protectedCheck.notices.some((entry) => entry.code === "check_dropped"));
    assert.ok(protectedCheck.semanticErrors.some((entry) => entry.code === "check.invalid"));
  }
  const protectedTry = validateModelResponse(actRaw({ check: { ...OFFER, total: 9 } }), {
    probeId: "req-1",
    opening: false,
    actionKind: "try",
  });
  assert.equal(protectedTry.ok, true);
  if (protectedTry.ok) {
    assert.equal(protectedTry.value.check, undefined);
    assert.ok(
      protectedTry.semanticErrors.some(
        (entry) => entry.code === "try_check_required" && entry.effect === "response_failed",
      ),
    );
  }
  const unknownField = validateModelResponse(actRaw({ check: { ...OFFER, extra: "x" } }), {
    probeId: "req-1",
    opening: false,
    actionKind: "say",
  });
  assert.equal(unknownField.ok, true);
  if (unknownField.ok) {
    assert.ok(unknownField.value.check);
    assert.ok(unknownField.notices.some((entry) => entry.code === "unknown_field_dropped"));
  }
  const resolving = validateModelResponse(actRaw({ check: OFFER }), {
    probeId: "req-1",
    opening: false,
    actionKind: "say",
    turnKind: "roll",
  });
  assert.equal(resolving.ok, true);
  if (resolving.ok) {
    assert.equal(resolving.value.check, undefined);
    assert.ok(resolving.notices.some((entry) => entry.code === "roll_check_dropped"));
    assert.ok(resolving.semanticErrors.some((entry) => entry.code === "check.roll_dropped"));
  }
  const backOffing = validateModelResponse(
    actRaw({ check: { ...OFFER, dice: [1, 1], total: 2, band: "miss" } }),
    { probeId: "req-1", opening: false, turnKind: "back_off" },
  );
  assert.equal(backOffing.ok, true);
  if (backOffing.ok) {
    assert.equal(backOffing.value.check, undefined);
    assert.ok(backOffing.notices.some((entry) => entry.code === "back_off_check_dropped"));
    assert.ok(backOffing.semanticErrors.some((entry) => entry.code === "check.back_off_dropped"));
  }
  const openingCheck = validateModelResponse(actRaw({ check: OFFER }), {
    probeId: "req-1",
    opening: true,
  });
  assert.equal(openingCheck.ok, true);
  if (openingCheck.ok) {
    assert.equal(openingCheck.value.check, undefined);
    assert.ok(openingCheck.notices.some((entry) => entry.code === "opening_check_dropped"));
    assert.ok(
      openingCheck.semanticErrors.some(
        (entry) => entry.code === "check.opening_dropped" && entry.effect === "field_dropped",
      ),
    );
  }

  const activeExisting = {
    pressures: { "pressure:1": { status: "active" }, "pressure:2": { status: "active" } },
  };
  const postOpResolved = validateModelResponse(
    actRaw({
      check: { ...OFFER, pressureId: "pressure:1" },
      changes: { pressures: [{ op: "update", id: "pressure:1", changes: { status: "resolved" } }] },
    }),
    { probeId: "req-1", opening: false, actionKind: "say", existing: activeExisting },
  );
  assert.equal(postOpResolved.ok, true);
  if (postOpResolved.ok) {
    assert.ok(postOpResolved.value.check);
    assert.equal(postOpResolved.value.check.pressureId, undefined);
    assert.ok(
      postOpResolved.notices.some(
        (entry) => entry.code === "optional_ref_dropped" && entry.path === "check.pressureId",
      ),
    );
    assert.ok(
      postOpResolved.semanticErrors.some(
        (entry) => entry.code === "optional_ref_inactive" && entry.path === "check.pressureId",
      ),
    );
  }
  const postOpDormant = validateModelResponse(
    actRaw({
      check: { ...OFFER, pressureId: "pressure:1" },
      changes: { pressures: [{ op: "update", id: "pressure:1", changes: { status: "dormant" } }] },
    }),
    { probeId: "req-1", opening: false, actionKind: "say", existing: activeExisting },
  );
  assert.equal(postOpDormant.ok, true);
  if (postOpDormant.ok) {
    assert.equal(postOpDormant.value.check.pressureId, "pressure:1");
  }
});

test("offering act rolls once with stable dice and stores the pending check", () => {
  const base = makeSnapshot();
  const validParent = validateWorldSnapshot({
    ...base,
    storyPoint: 2,
    rngKey: OFFER_RNG,
    counters: { npc: 0, quest: 0, pressure: 2, fact: 0 },
    pressures: base.pressures,
  });
  assert.equal(validParent.ok, true);
  const raw = actRaw({ check: { ...OFFER, pressureId: "pressure:1" } });
  const options = {
    raw,
    probeId: "req-act-1",
    rngKey: ACT_RNG,
    parent: validParent.value,
    storyPoint: 3,
    rulesVersion: 1,
    actionKind: "say",
    seed: SEED,
    sha256: sha256Hex,
  };
  const first = evaluateActResponse(options);
  const second = evaluateActResponse(options);
  assert.equal(first.ok, true, JSON.stringify(first));
  assert.equal(second.ok, true);
  if (!first.ok || !second.ok) return;
  assert.ok(first.snapshot.pendingCheck);
  assert.equal(canonicalJson(first.snapshot.pendingCheck), canonicalJson(second.snapshot.pendingCheck));
  assert.equal(first.snapshot.pendingCheck.id, checkIdFor(3, ACT_RNG));
  assert.deepEqual(
    first.snapshot.pendingCheck.result,
    rollCheck({
      seed: SEED,
      checkId: first.snapshot.pendingCheck.id,
      offer: first.snapshot.pendingCheck.offer,
      sha256: sha256Hex,
    }),
  );
  assert.equal(first.response.check.pressureId, "pressure:1");
});

test("roll reveals the stored result exactly, advances a linked miss once, and carries a full clock", () => {
  const missParent = makeSnapshot({
    pressures: [
      { ...makeSnapshot().pressures[0], clock: { segments: 4, filled: 1 } },
      makeSnapshot().pressures[1],
    ],
    pendingCheck: pendingFor({ dice: [1, 1], total: 2, band: "miss" }),
  });
  assert.equal(validateWorldSnapshot(missParent).ok, true, JSON.stringify(validateWorldSnapshot(missParent)));
  const roll = evaluateRollResponse({
    raw: actRaw({ check: { ...OFFER, successAt: 12, costAt: 6 } }),
    probeId: "req-roll-1",
    rngKey: ROLL_RNG,
    parent: missParent,
    checkId: missParent.pendingCheck.id,
  });
  assert.equal(roll.ok, true, JSON.stringify(roll));
  if (!roll.ok) return;
  assert.deepEqual(roll.roll, {
    checkId: missParent.pendingCheck.id,
    dice: [1, 1],
    total: 2,
    band: "miss",
  });
  assert.deepEqual(roll.response.check, OFFER);
  assert.ok(roll.notices.some((entry) => entry.code === "roll_check_dropped"));
  assert.ok(roll.semanticErrors.some((entry) => entry.code === "check.roll_dropped"));
  assert.equal(roll.snapshot.pendingCheck, null);
  assert.equal(roll.snapshot.storyPoint, 3);
  assert.equal(roll.snapshot.rngKey, ROLL_RNG);
  assert.deepEqual(roll.response.check, OFFER);
  const pressure1 = roll.snapshot.pressures.find((entry) => entry.id === "pressure:1");
  assert.equal(pressure1.clock.filled, 2);
  assert.equal(roll.snapshot.causeLog.length, 1);
  assert.deepEqual(roll.snapshot.causeLog[0], {
    storyPoint: 3,
    pressureId: "pressure:1",
    ref: missParent.pendingCheck.id,
    cause: "check_miss",
    filled: 2,
    segments: 4,
  });

  const fullParent = makeSnapshot({
    pressures: [
      { ...makeSnapshot().pressures[0], clock: { segments: 4, filled: 3 } },
      makeSnapshot().pressures[1],
    ],
    pendingCheck: pendingFor({ dice: [1, 1], total: 2, band: "miss" }),
  });
  const full = evaluateRollResponse({
    raw: actRaw(),
    probeId: "req-roll-2",
    rngKey: ROLL_RNG,
    parent: fullParent,
    checkId: fullParent.pendingCheck.id,
  });
  assert.equal(full.ok, true, JSON.stringify(full));
  if (!full.ok) return;
  const triggered = full.snapshot.pressures.find((entry) => entry.id === "pressure:1");
  assert.equal(triggered.status, "triggered");
  assert.equal(triggered.clock.filled, 4);
  assert.deepEqual(full.snapshot.carriedEvents, [
    {
      kind: "pressure_triggered",
      pressureId: "pressure:1",
      consequence: "The lower district floods.",
      storyPoint: 3,
      ref: fullParent.pendingCheck.id,
    },
  ]);

  const nextAct = evaluateActResponse({
    raw: actRaw(),
    probeId: "req-act-next",
    rngKey: ACT_RNG,
    parent: full.snapshot,
    storyPoint: 4,
    rulesVersion: 1,
    actionKind: "say",
    seed: SEED,
    sha256: sha256Hex,
  });
  assert.equal(nextAct.ok, true, JSON.stringify(nextAct));
  if (nextAct.ok) assert.deepEqual(nextAct.snapshot.carriedEvents, []);

  const dormantParent = makeSnapshot({
    pressures: [
      { ...makeSnapshot().pressures[0], status: "dormant", clock: { segments: 4, filled: 0 } },
      makeSnapshot().pressures[1],
    ],
    pendingCheck: pendingFor({ dice: [1, 1], total: 2, band: "miss" }),
  });
  const dormant = evaluateRollResponse({
    raw: actRaw(),
    probeId: "req-roll-dormant",
    rngKey: ROLL_RNG,
    parent: dormantParent,
    checkId: dormantParent.pendingCheck.id,
  });
  assert.equal(dormant.ok, true, JSON.stringify(dormant));
  if (dormant.ok) {
    assert.equal(dormant.snapshot.pressures[0].status, "dormant");
    assert.equal(dormant.snapshot.pressures[0].clock.filled, 1);
    assert.equal(dormant.snapshot.causeLog.length, 1);
  }
  for (const status of ["resolved", "triggered"]) {
    const inactiveParent = makeSnapshot({
      pressures: [
        {
          ...makeSnapshot().pressures[0],
          status,
          ...(status === "triggered" ? { clock: { segments: 4, filled: 4 } } : {}),
        },
        makeSnapshot().pressures[1],
      ],
      pendingCheck: pendingFor({ dice: [1, 1], total: 2, band: "miss" }),
    });
    const inactive = evaluateRollResponse({
      raw: actRaw(),
      probeId: `req-roll-${status}`,
      rngKey: ROLL_RNG,
      parent: inactiveParent,
      checkId: inactiveParent.pendingCheck.id,
    });
    assert.equal(inactive.ok, true, JSON.stringify(inactive));
    if (inactive.ok) {
      assert.equal(inactive.snapshot.pressures[0].status, status);
      assert.equal(inactive.snapshot.pressures[0].clock.filled, status === "triggered" ? 4 : 0);
      assert.deepEqual(inactive.snapshot.causeLog, []);
      assert.deepEqual(inactive.snapshot.carriedEvents, []);
    }
  }
});

test("roll and back off can resolve or make dormant the linked pressure", () => {
  const rollParent = makeSnapshot({
    pendingCheck: pendingFor({ dice: [6, 6], total: 12, band: "success" }),
  });
  const roll = evaluateRollResponse({
    raw: actRaw({
      check: OFFER,
      changes: {
        pressures: [{ op: "update", id: "pressure:1", changes: { status: "resolved" } }],
      },
    }),
    probeId: "req-roll-linked-resolve",
    rngKey: ROLL_RNG,
    parent: rollParent,
    checkId: rollParent.pendingCheck.id,
  });
  assert.equal(roll.ok, true, JSON.stringify(roll));
  if (!roll.ok) return;
  assert.equal(roll.snapshot.pendingCheck, null);
  assert.equal(roll.snapshot.pressures.find((entry) => entry.id === "pressure:1")?.status, "resolved");
  assert.deepEqual(roll.operations.pressures, [
    { op: "update", id: "pressure:1", changes: { status: "resolved" } },
  ]);
  assert.deepEqual(roll.roll, {
    checkId: rollParent.pendingCheck.id,
    dice: [6, 6],
    total: 12,
    band: "success",
  });
  assert.equal(
    roll.notices.some((entry) => entry.code === "operation_rejected"),
    false,
  );
  assert.equal(
    roll.semanticErrors.some((entry) => entry.code === "invalid_transition"),
    false,
  );
  assert.equal(
    roll.notices.some((entry) => entry.code === "roll_check_dropped"),
    true,
  );
  assert.equal(
    roll.semanticErrors.some((entry) => entry.code === "check.roll_dropped"),
    true,
  );
  const rollValidation = validateWorldSnapshot(roll.snapshot);
  assert.equal(rollValidation.ok, true, JSON.stringify(rollValidation));

  const backOffParent = makeSnapshot({
    pendingCheck: pendingFor({ dice: [1, 1], total: 2, band: "miss" }),
  });
  const backOff = evaluateBackOffResponse({
    raw: actRaw({
      changes: {
        pressures: [{ op: "update", id: "pressure:1", changes: { status: "dormant" } }],
      },
    }),
    probeId: "req-back-off-linked-dormant",
    rngKey: ROLL_RNG,
    parent: backOffParent,
    checkId: backOffParent.pendingCheck.id,
  });
  assert.equal(backOff.ok, true, JSON.stringify(backOff));
  if (!backOff.ok) return;
  assert.equal(backOff.snapshot.pendingCheck, null);
  assert.equal(backOff.snapshot.pressures.find((entry) => entry.id === "pressure:1")?.status, "dormant");
  assert.deepEqual(backOff.operations.pressures, [
    { op: "update", id: "pressure:1", changes: { status: "dormant" } },
  ]);
  assert.equal(
    backOff.notices.some((entry) => entry.code === "operation_rejected"),
    false,
  );
  assert.equal(
    backOff.semanticErrors.some((entry) => entry.code === "invalid_transition"),
    false,
  );
  const backOffValidation = validateWorldSnapshot(backOff.snapshot);
  assert.equal(backOffValidation.ok, true, JSON.stringify(backOffValidation));
});

test("back off clears the check without revealing dice and correction copies pending check byte-for-byte", () => {
  const parent = makeSnapshot({
    pendingCheck: pendingFor({ dice: [1, 1], total: 2, band: "miss" }),
  });
  const parentBefore = JSON.parse(JSON.stringify(parent));
  const backOff = evaluateBackOffResponse({
    raw: actRaw(),
    probeId: "req-backoff",
    rngKey: ROLL_RNG,
    parent,
    checkId: parent.pendingCheck.id,
  });
  assert.equal(backOff.ok, true, JSON.stringify(backOff));
  assert.deepEqual(parent, parentBefore);
  if (!backOff.ok) return;
  assert.equal(backOff.snapshot.pendingCheck, null);
  assert.equal(backOff.response.check, undefined);
  assert.deepEqual(backOff.snapshot.carriedEvents, []);
  const keys = new Set(collectKeys({ response: backOff.response, snapshot: backOff.snapshot }));
  for (const hidden of ["dice", "total", "band", "result"]) {
    assert.equal(keys.has(hidden), false, `back off data leaked ${hidden}`);
  }
  assert.equal(backOff.response.recap.includes("check:"), false);

  const backOffWithCheck = evaluateBackOffResponse({
    raw: actRaw({ check: { ...OFFER, dice: [1, 1], total: 2, band: "miss" } }),
    probeId: "req-backoff-check",
    rngKey: ROLL_RNG,
    parent,
    checkId: parent.pendingCheck.id,
  });
  assert.equal(backOffWithCheck.ok, true, JSON.stringify(backOffWithCheck));
  if (backOffWithCheck.ok) {
    assert.equal(backOffWithCheck.response.check, undefined);
    assert.equal(backOffWithCheck.snapshot.pendingCheck, null);
    assert.ok(backOffWithCheck.notices.some((entry) => entry.code === "back_off_check_dropped"));
    const keys = new Set(
      collectKeys({ response: backOffWithCheck.response, snapshot: backOffWithCheck.snapshot }),
    );
    for (const hidden of ["dice", "total", "band", "result"]) {
      assert.equal(keys.has(hidden), false, `back off check drop leaked ${hidden}`);
    }
  }

  const carriedParent = validateWorldSnapshot(
    makeSnapshot({
      pressures: [
        makeSnapshot().pressures[0],
        { ...makeSnapshot().pressures[1], status: "triggered", clock: { segments: 4, filled: 4 } },
      ],
      carriedEvents: [
        {
          kind: "pressure_triggered",
          pressureId: "pressure:2",
          consequence: "The docks sink.",
          storyPoint: 2,
          ref: checkIdFor(2, OFFER_RNG),
        },
      ],
      pendingCheck: pendingFor({ dice: [1, 1], total: 2, band: "miss" }),
    }),
  );
  assert.equal(carriedParent.ok, true, JSON.stringify(carriedParent));
  const correction = applyCorrection(carriedParent.value, [
    { kind: "pressure", id: "pressure:2", changes: { goal: "Rise faster." } },
  ]);
  assert.equal(correction.ok, true, JSON.stringify(correction));
  if (correction.ok) {
    assert.equal(
      canonicalJson(correction.snapshot.pendingCheck),
      canonicalJson(carriedParent.value.pendingCheck),
    );
    assert.equal(
      canonicalJson(correction.snapshot.carriedEvents),
      canonicalJson(carriedParent.value.carriedEvents),
    );
  }
  for (const status of ["resolved", "dormant"]) {
    const guarded = applyCorrection(carriedParent.value, [
      { kind: "pressure", id: "pressure:1", changes: { status } },
    ]);
    assert.equal(guarded.ok, false);
    if (!guarded.ok) {
      assert.ok(guarded.errors.some((entry) => entry.code === "invalid_transition"));
    }
  }
});

test("Turn schema validates act offers, roll reveals, and back off turns", () => {
  const parent = makeSnapshot({
    pressures: [
      { ...makeSnapshot().pressures[0], clock: { segments: 4, filled: 1 } },
      makeSnapshot().pressures[1],
    ],
    pendingCheck: pendingFor({ dice: [1, 1], total: 2, band: "miss" }),
  });
  const rollOutcome = evaluateRollResponse({
    raw: actRaw(),
    probeId: "req-roll",
    rngKey: ROLL_RNG,
    parent,
    checkId: parent.pendingCheck.id,
  });
  assert.equal(rollOutcome.ok, true);
  if (!rollOutcome.ok) return;
  const rollTurn = {
    schemaVersion: 1,
    id: TURN_ID,
    campaignId: CAMPAIGN_ID,
    parentId: TURN_ROOT_ID,
    kind: "roll",
    requestId: "req-roll",
    requestHash: "a".repeat(64),
    request: {
      kind: "roll",
      parentRequestId: "req-open",
      expectedHeadRequestId: "req-open",
      regenerateTargetRequestId: null,
      checkId: parent.pendingCheck.id,
    },
    storyPoint: 3,
    rulesVersion: 1,
    response: {
      beats: rollOutcome.response.beats,
      recap: rollOutcome.response.recap,
      choices: rollOutcome.response.choices,
      check: rollOutcome.response.check,
    },
    roll: rollOutcome.roll,
    backOff: null,
    move: null,
    operations: rollOutcome.operations,
    notices: rollOutcome.notices,
    model: modelInfo(),
    stateAfter: rollOutcome.snapshot,
    createdAt: NOW,
  };
  assert.equal(validateTurnDocument(rollTurn).ok, true, JSON.stringify(validateTurnDocument(rollTurn)));
  assert.equal(validateTurnDocument({ ...rollTurn, roll: { ...rollTurn.roll, total: 3 } }).ok, false);
  assert.equal(validateTurnDocument({ ...rollTurn, roll: { ...rollTurn.roll, band: "success" } }).ok, false);

  const backOffOutcome = evaluateBackOffResponse({
    raw: actRaw(),
    probeId: "req-back-off",
    rngKey: ROLL_RNG,
    parent,
    checkId: parent.pendingCheck.id,
  });
  assert.equal(backOffOutcome.ok, true);
  if (!backOffOutcome.ok) return;
  const backOffTurn = {
    schemaVersion: 1,
    id: TURN_ID,
    campaignId: CAMPAIGN_ID,
    parentId: TURN_ROOT_ID,
    kind: "back_off",
    requestId: "req-back-off",
    requestHash: "b".repeat(64),
    request: {
      kind: "back_off",
      parentRequestId: "req-open",
      expectedHeadRequestId: "req-open",
      regenerateTargetRequestId: null,
      checkId: parent.pendingCheck.id,
    },
    storyPoint: 3,
    rulesVersion: 1,
    response: {
      beats: backOffOutcome.response.beats,
      recap: backOffOutcome.response.recap,
      choices: backOffOutcome.response.choices,
    },
    roll: null,
    backOff: { checkId: parent.pendingCheck.id },
    move: null,
    operations: backOffOutcome.operations,
    notices: backOffOutcome.notices,
    model: modelInfo(),
    stateAfter: backOffOutcome.snapshot,
    createdAt: NOW,
  };
  assert.equal(validateTurnDocument(backOffTurn).ok, true, JSON.stringify(validateTurnDocument(backOffTurn)));
  assert.equal(
    validateTurnDocument({ ...backOffTurn, response: { ...backOffTurn.response, check: OFFER } }).ok,
    false,
  );
  assert.equal(
    validateTurnDocument({
      ...backOffTurn,
      roll: { checkId: parent.pendingCheck.id, dice: [1, 1], total: 2, band: "miss" },
    }).ok,
    false,
  );
});

test("prompts give established roll facts, hide them on back off, and never cut carried events", () => {
  const campaign = {
    schemaVersion: 3,
    id: CAMPAIGN_ID,
    title: "Flooded City",
    premise: "A river city floods.",
    tone: "mystery",
    writingDirections: "",
    playerName: "Mira",
    playerDescription: "",
    contentBoundaries: "",
    recordsConnectionId: null,
    openingPlan: "",
    narratorConnectionId: "conn-1",
    seed: SEED,
    rulesVersion: 1,
    lifecycle: "ready",
    savePoints: [],
    createdAt: NOW,
    updatedAt: NOW,
  };
  const snapshot = validateWorldSnapshot(
    makeSnapshot({
      pressures: [
        { ...makeSnapshot().pressures[0], clock: { segments: 4, filled: 3 } },
        makeSnapshot().pressures[1],
      ],
      carriedEvents: [
        {
          kind: "pressure_triggered",
          pressureId: "pressure:2",
          consequence: "FLOOD_EVENT_TEXT",
          storyPoint: 2,
          ref: checkIdFor(2, OFFER_RNG),
        },
      ],
    }),
  );
  assert.equal(snapshot.ok, true);
  const base = {
    campaign,
    snapshot: snapshot.value,
    pathRecaps: [],
    recentTurns: [],
  };

  const tryMessages = buildActMessages({
    ...base,
    action: { kind: "try", text: "Force the lock." },
  });
  assert.ok(tryMessages[1].content.includes(TRY_INSTRUCTION));
  assert.ok(tryMessages[1].content.includes("top-level check"));
  assert.ok(tryMessages[1].content.includes("FLOOD_EVENT_TEXT"));

  const missPrompt = buildActMessages({
    ...base,
    roll: {
      checkId: checkIdFor(2, OFFER_RNG),
      offer: OFFER,
      result: { dice: [1, 1], total: 2, band: "miss" },
    },
  });
  const missUser = missPrompt[1].content;
  assert.ok(missUser.includes("1, 1"));
  assert.ok(missUser.includes("Total: 2"));
  assert.ok(missUser.includes("Band: Miss"));
  assert.ok(missUser.includes(OFFER.stake));
  assert.ok(missUser.includes(OFFER.onMiss));
  assert.ok(missUser.includes("from 3/4 to 4/4"));
  assert.ok(missUser.includes("triggers"));
  assert.ok(missUser.includes("The lower district floods."));
  assert.ok(missUser.includes(ROLL_INSTRUCTION));

  const costPrompt = buildActMessages({
    ...base,
    roll: {
      checkId: checkIdFor(2, OFFER_RNG),
      offer: OFFER,
      result: { dice: [3, 4], total: 7, band: "cost" },
    },
  });
  assert.ok(costPrompt[1].content.includes(`You must include the declared cost: ${OFFER.onCost}`));

  const backOffPrompt = buildActMessages({
    ...base,
    carriedEvents: [],
    snapshot: validateWorldSnapshot(makeSnapshot()).value,
    backOff: { checkId: checkIdFor(2, OFFER_RNG), offer: OFFER },
  });
  const backOffUser = backOffPrompt[1].content;
  assert.ok(backOffUser.includes(OFFER.stake));
  assert.ok(backOffUser.includes(BACK_OFF_INSTRUCTION));
  assert.equal(/dice|total|band|outcome|revealed/i.test(backOffUser), false);
  assert.equal(backOffUser.includes(OFFER.onCost), false);
  assert.equal(backOffUser.includes(OFFER.onMiss), false);

  const hugeRecaps = Array.from({ length: 8 }, (_, index) => ({
    storyPoint: index + 1,
    recap: `OLD_RECAP_${index} ${"r".repeat(400)}`,
  }));
  const noRecaps = fitActMessages(
    { ...base, pathRecaps: [], action: { kind: "say", text: "Wait." } },
    10_000_000,
  );
  assert.equal(noRecaps.ok, true);
  if (noRecaps.ok) {
    const fitted = fitActMessages(
      { ...base, pathRecaps: hugeRecaps, action: { kind: "say", text: "Wait." } },
      noRecaps.characters,
    );
    assert.equal(fitted.ok, true);
    if (fitted.ok) {
      assert.ok(fitted.cut.recapsDropped > 0);
      assert.ok(fitted.messages[1].content.includes("FLOOD_EVENT_TEXT"));
    }
    const rollBase = {
      ...base,
      roll: {
        checkId: checkIdFor(2, OFFER_RNG),
        offer: OFFER,
        result: { dice: [1, 1], total: 2, band: "miss" },
      },
    };
    const rollNoRecaps = fitActMessages({ ...rollBase, pathRecaps: [] }, 10_000_000);
    assert.equal(rollNoRecaps.ok, true);
    if (rollNoRecaps.ok) {
      const rollFitted = fitActMessages({ ...rollBase, pathRecaps: hugeRecaps }, rollNoRecaps.characters);
      assert.equal(rollFitted.ok, true);
      if (rollFitted.ok) {
        assert.ok(rollFitted.cut.recapsDropped > 0);
        assert.ok(rollFitted.messages[1].content.includes("Revealed dice"));
        assert.ok(rollFitted.messages[1].content.includes("FLOOD_EVENT_TEXT"));
      }
    }
  }
});
