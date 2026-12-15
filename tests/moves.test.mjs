import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { canonicalJson } from "../src/core/canonical.ts";
import { evaluateActResponse } from "../src/core/act.ts";
import { evaluateRollResponse } from "../src/core/check-turns.ts";
import { applyCorrection } from "../src/core/correction.ts";
import { evaluateOpeningResponse } from "../src/core/opening.ts";
import { validateModelResponse } from "../src/core/response.ts";
import { semanticEffectForIssue } from "../src/core/semantic-effects.ts";
import { validateTurnDocument } from "../src/core/turn.ts";
import { createEmptyWorldSnapshot, validateWorldSnapshot } from "../src/core/world.ts";
import { turnView } from "../src/server/views.ts";
import { RULES_V1, rulesForVersion } from "../src/core/rules.ts";
import {
  advancePressureClock,
  deliveredMoveForTurn,
  eligiblePressuresForMove,
  moveIdFor,
  pressureEligibleForMove,
  processMoveResolution,
  pushCarriedEvent,
  TURN_MOVE_OUTCOMES,
} from "../src/core/moves.ts";
import { checkIdFor, createHashUint32Stream, uniformInt } from "../src/core/check.ts";
import { buildActMessages, fitActMessages } from "../src/core/prompt.ts";

const NOW = "2026-12-15T00:00:00.000Z";
const SEED = "0123456789abcdef0123456789abcdef";
const RNG_KEY = "aaaaaaaaaaaa1111bbbbbbbbbbbb2222";
const NEXT_RNG = "cccccccccccc3333dddddddddddd4444";
const ROLL_RNG = "eeeeeeeeeeee5555ffffffffffff6666";
const CAMPAIGN_ID = "tavola:campaign:00000000-0000-4000-8000-000000000001";
const PARENT_TURN_ID = "tavola:turn:00000000-0000-4000-8000-000000000001";
const ACT_TURN_ID = "tavola:turn:00000000-0000-4000-8000-000000000002";

function sha256Hex(value) {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

function basePressure(overrides = {}) {
  return {
    id: "pressure:1",
    name: "Lock Guild",
    goal: "Keep the gates closed.",
    nextMove: "Send a patrol.",
    sign: "Lanterns move.",
    consequence: "The lower district floods.",
    status: "active",
    clock: { segments: 4, filled: 0 },
    cadence: 3,
    lastMoveStoryPoint: 1,
    nudgedStoryPoint: null,
    ...overrides,
  };
}

function snapshotOf(overrides = {}) {
  const storyPoint = overrides.storyPoint ?? 2;
  const pressures = overrides.pressures ?? [basePressure()];
  const maxPressure = Math.max(0, ...pressures.map((entry) => Number(entry.id.slice(9))));
  const raw = {
    schemaVersion: 1,
    rulesVersion: 1,
    storyPoint,
    rngKey: overrides.rngKey ?? RNG_KEY,
    counters: {
      npc: overrides.npcCount ?? 0,
      quest: overrides.questCount ?? 0,
      pressure: maxPressure,
      fact: overrides.factCount ?? 0,
    },
    npcs: overrides.npcs ?? [],
    quests: overrides.quests ?? [],
    pressures,
    facts: overrides.facts ?? [],
    scene: overrides.scene ?? { location: "Dock", presentIds: [] },
    pendingCheck: overrides.pendingCheck ?? null,
    pendingMove: overrides.pendingMove === undefined ? null : overrides.pendingMove,
    carriedEvents: overrides.carriedEvents ?? [],
    causeLog: overrides.causeLog ?? [],
  };
  const result = validateWorldSnapshot(raw);
  assert.equal(result.ok, true, JSON.stringify(result));
  return result.value;
}

function actRaw(overrides = {}) {
  return {
    beats: [{ kind: "narration", text: "The rain keeps falling." }],
    recap: "Rain falls on the dock.",
    choices: [],
    changes: overrides.changes ?? {},
    ...overrides,
  };
}

function evaluateAct(raw, parent, options = {}) {
  return evaluateActResponse({
    raw,
    probeId: options.probeId ?? "req-act-1",
    rngKey: options.rngKey ?? NEXT_RNG,
    parent,
    ...(options.storyPoint !== undefined ? { storyPoint: options.storyPoint } : {}),
    rulesVersion: 1,
    seed: options.seed === undefined ? SEED : options.seed,
    sha256: options.sha256 === undefined ? sha256Hex : options.sha256,
    ...(options.actionKind !== undefined ? { actionKind: options.actionKind } : {}),
  });
}

function checkOffer(overrides = {}) {
  return {
    count: 2,
    sides: 6,
    successAt: 10,
    costAt: 7,
    stake: "Cross the river",
    onCost: "Lose the map",
    onMiss: "The warden sees you",
    pressureId: "pressure:1",
    ...overrides,
  };
}

function pendingMoveFor(pressureId, storyPoint, deliveries = 0, text = "Send a patrol.") {
  return {
    id: moveIdFor(storyPoint, pressureId),
    pressureId,
    text,
    selectedStoryPoint: storyPoint,
    deliveries,
  };
}

function expectedMovePick(material, eligibleCount) {
  const modulus = 0x1_0000_0000;
  const limit = Math.floor(modulus / eligibleCount) * eligibleCount;
  let blockIndex = 0;
  for (;;) {
    const block = sha256Hex(`${material}|${blockIndex}`);
    for (let index = 0; index < 8; index += 1) {
      const value = Number.parseInt(block.slice(index * 8, index * 8 + 8), 16);
      if (value >= limit) continue;
      return value % eligibleCount;
    }
    blockIndex += 1;
  }
}

// Eligibility and nudge tests.

test("pressure move eligibility uses cadence boundary and active status", () => {
  const pressure = basePressure({ cadence: 3, lastMoveStoryPoint: 1, nudgedStoryPoint: null });
  assert.equal(pressureEligibleForMove(pressure, 3), false, "story point 3 is two points after 1");
  assert.equal(pressureEligibleForMove(pressure, 4), true, "story point 4 reaches cadence 3");
  for (const status of ["dormant", "resolved", "triggered"]) {
    const inactive = {
      ...pressure,
      status,
      ...(status === "triggered" ? { clock: { segments: 4, filled: 4 } } : {}),
    };
    assert.equal(pressureEligibleForMove(inactive, 4), false, `${status} is ineligible`);
  }
  const nudged = basePressure({ cadence: 6, lastMoveStoryPoint: 1, nudgedStoryPoint: 4 });
  assert.equal(pressureEligibleForMove(nudged, 5), true, "nudged by the previous model Turn");
  assert.equal(pressureEligibleForMove(nudged, 6), false, "an old nudge does not carry forward");
  assert.deepEqual(
    eligiblePressuresForMove(
      [
        basePressure({ id: "pressure:10", nudgedStoryPoint: 2 }),
        basePressure({ id: "pressure:2", nudgedStoryPoint: 2 }),
        basePressure({ id: "pressure:1", nudgedStoryPoint: 2 }),
        basePressure({ id: "pressure:3", nudgedStoryPoint: null, cadence: 99 }),
      ],
      3,
    ).map((entry) => entry.id),
    ["pressure:1", "pressure:2", "pressure:10"],
  );
});

test("accepted pressure updates, actor facts, and quest status changes nudge a pressure; rejected ops and corrections do not", () => {
  const parent = snapshotOf({
    storyPoint: 2,
    npcCount: 1,
    questCount: 1,
    npcs: [{ id: "npc:1", name: "Warden", status: "active" }],
    quests: [
      {
        id: "quest:1",
        title: "Keep the gate",
        kind: "main",
        status: "active",
        objective: "Hold the lock.",
        involvedIds: [],
        pressureId: "pressure:1",
      },
    ],
    pressures: [basePressure({ actorId: "npc:1", cadence: 10 })],
  });

  const pressureUpdate = evaluateAct(
    actRaw({ changes: { pressures: [{ op: "update", id: "pressure:1", changes: { goal: "New goal." } }] } }),
    parent,
  );
  assert.equal(pressureUpdate.ok, true, JSON.stringify(pressureUpdate));
  if (pressureUpdate.ok) {
    assert.equal(pressureUpdate.snapshot.pressures[0].nudgedStoryPoint, 3);
    assert.equal(pressureUpdate.snapshot.pressures[0].lastMoveStoryPoint, 1);
    assert.equal(pressureUpdate.snapshot.pendingMove, null, "cadence 10 does not select yet");
  }

  const rejectedPressure = evaluateAct(
    actRaw({
      changes: { pressures: [{ op: "update", id: "pressure:99", changes: { goal: "Ghost." } }] },
    }),
    parent,
  );
  assert.equal(rejectedPressure.ok, true, JSON.stringify(rejectedPressure));
  if (rejectedPressure.ok) {
    assert.equal(rejectedPressure.snapshot.pressures[0].nudgedStoryPoint, null);
    assert.ok(rejectedPressure.notices.some((entry) => entry.code === "operation_rejected"));
  }

  const actorFact = evaluateAct(
    actRaw({ changes: { facts: [{ op: "add", text: "The warden is nervous.", about: "npc:1" }] } }),
    parent,
  );
  assert.equal(actorFact.ok, true, JSON.stringify(actorFact));
  if (actorFact.ok) assert.equal(actorFact.snapshot.pressures[0].nudgedStoryPoint, 3);

  const otherFact = evaluateAct(
    actRaw({ changes: { facts: [{ op: "add", text: "A loose oar." }] } }),
    parent,
  );
  assert.equal(otherFact.ok, true, JSON.stringify(otherFact));
  if (otherFact.ok) assert.equal(otherFact.snapshot.pressures[0].nudgedStoryPoint, null);

  const questUpdate = evaluateAct(
    actRaw({ changes: { quests: [{ op: "update", id: "quest:1", changes: { status: "resolved" } }] } }),
    parent,
  );
  assert.equal(questUpdate.ok, true, JSON.stringify(questUpdate));
  if (questUpdate.ok) assert.equal(questUpdate.snapshot.pressures[0].nudgedStoryPoint, 3);

  const sameQuestStatus = evaluateAct(
    actRaw({ changes: { quests: [{ op: "update", id: "quest:1", changes: { status: "active" } }] } }),
    parent,
  );
  assert.equal(sameQuestStatus.ok, true, JSON.stringify(sameQuestStatus));
  if (sameQuestStatus.ok) assert.equal(sameQuestStatus.snapshot.pressures[0].nudgedStoryPoint, null);

  const rejectedQuest = evaluateAct(
    actRaw({ changes: { quests: [{ op: "update", id: "quest:1", changes: { status: "active" } }] } }),
    snapshotOf({
      storyPoint: 2,
      npcCount: 1,
      questCount: 1,
      npcs: [{ id: "npc:1", name: "Warden", status: "active" }],
      quests: [
        {
          id: "quest:1",
          title: "Keep the gate",
          kind: "main",
          status: "resolved",
          objective: "Hold the lock.",
          involvedIds: [],
          pressureId: "pressure:1",
        },
      ],
      pressures: [basePressure({ actorId: "npc:1", cadence: 10 })],
    }),
  );
  assert.equal(rejectedQuest.ok, true, JSON.stringify(rejectedQuest));
  if (rejectedQuest.ok) {
    assert.equal(rejectedQuest.snapshot.pressures[0].nudgedStoryPoint, null);
    assert.ok(rejectedQuest.notices.some((entry) => entry.code === "operation_rejected"));
  }

  const facts = Array.from({ length: 120 }, (_, index) => ({
    id: `fact:${index + 1}`,
    text: `Fact ${index + 1}.`,
    status: "active",
  }));
  const cappedParent = snapshotOf({
    storyPoint: 2,
    npcCount: 1,
    npcs: [{ id: "npc:1", name: "Warden", status: "active" }],
    pressures: [basePressure({ actorId: "npc:1", cadence: 10 })],
    factCount: 120,
    facts,
  });
  const rejectedFact = evaluateAct(
    actRaw({ changes: { facts: [{ op: "add", text: "Too many.", about: "npc:1" }] } }),
    cappedParent,
  );
  assert.equal(rejectedFact.ok, true, JSON.stringify(rejectedFact));
  if (rejectedFact.ok) {
    assert.equal(rejectedFact.snapshot.pressures[0].nudgedStoryPoint, null);
    assert.equal(rejectedFact.snapshot.counters.fact, 120);
  }

  const selfParent = snapshotOf({
    storyPoint: 4,
    npcCount: 1,
    questCount: 2,
    npcs: [{ id: "npc:1", name: "Warden", status: "active" }],
    quests: [
      {
        id: "quest:1",
        title: "One",
        kind: "main",
        status: "active",
        objective: "Hold.",
        involvedIds: [],
        pressureId: "pressure:1",
      },
      {
        id: "quest:2",
        title: "Two",
        kind: "side",
        status: "active",
        objective: "Hold.",
        involvedIds: [],
        pressureId: "pressure:2",
      },
    ],
    pressures: [
      basePressure({
        id: "pressure:1",
        actorId: "npc:1",
        cadence: 10,
        lastMoveStoryPoint: 1,
        nudgedStoryPoint: 4,
      }),
      basePressure({
        id: "pressure:2",
        actorId: "npc:1",
        cadence: 99,
        lastMoveStoryPoint: 1,
        nudgedStoryPoint: null,
      }),
    ],
  });
  const delivered = deliveredMoveForTurn({
    parent: selfParent,
    storyPoint: 5,
    rulesVersion: 1,
    rules: RULES_V1,
    seed: SEED,
    sha256: sha256Hex,
  });
  assert.equal(delivered.ok && delivered.move?.id, "move:5:pressure:1");
  const selfNudgeCases = [
    {
      name: "pressure update on delivered",
      raw: actRaw({
        changes: { pressures: [{ op: "update", id: "pressure:1", changes: { goal: "New." } }] },
      }),
      expect: { "pressure:1": 4, "pressure:2": null },
    },
    {
      name: "pressure update on another pressure",
      raw: actRaw({
        changes: { pressures: [{ op: "update", id: "pressure:2", changes: { goal: "New." } }] },
      }),
      expect: { "pressure:1": 4, "pressure:2": 5 },
    },
    {
      name: "actor fact about the delivered pressure actor",
      raw: actRaw({ changes: { facts: [{ op: "add", text: "A rumor.", about: "npc:1" }] } }),
      expect: { "pressure:1": 4, "pressure:2": 5 },
    },
    {
      name: "quest status change linked to the delivered pressure",
      raw: actRaw({
        changes: { quests: [{ op: "update", id: "quest:1", changes: { status: "resolved" } }] },
      }),
      expect: { "pressure:1": 4, "pressure:2": null },
    },
    {
      name: "quest status change linked to another pressure",
      raw: actRaw({
        changes: { quests: [{ op: "update", id: "quest:2", changes: { status: "resolved" } }] },
      }),
      expect: { "pressure:1": 4, "pressure:2": 5 },
    },
  ];
  for (const entry of selfNudgeCases) {
    const outcome = evaluateAct(entry.raw, selfParent);
    assert.equal(outcome.ok, true, `${entry.name}: ${JSON.stringify(outcome)}`);
    if (!outcome.ok) continue;
    for (const [id, expected] of Object.entries(entry.expect)) {
      const pressure = outcome.snapshot.pressures.find((candidate) => candidate.id === id);
      assert.equal(pressure.nudgedStoryPoint, expected, `${entry.name}: ${id} nudge`);
    }
    assert.equal(
      pressureEligibleForMove(outcome.snapshot.pressures[0], 6),
      false,
      `${entry.name}: delivered pressure is not self-nudged into the next window`,
    );
  }

  const nudgedParent = snapshotOf({
    storyPoint: 2,
    pressures: [basePressure({ nudgedStoryPoint: 2 })],
  });
  const corrected = applyCorrection(nudgedParent, [
    { kind: "pressure", id: "pressure:1", changes: { goal: "Corrected goal." } },
    { kind: "scene", changes: { location: "New dock" } },
  ]);
  assert.equal(corrected.ok, true, JSON.stringify(corrected));
  if (corrected.ok) {
    assert.equal(corrected.snapshot.pressures[0].nudgedStoryPoint, 2);
    assert.equal(corrected.snapshot.pressures[0].lastMoveStoryPoint, 1);
    assert.equal(corrected.snapshot.storyPoint, 2);
  }
});

test("opening assigns initial move fields and never nudges or selects a move", () => {
  const empty = createEmptyWorldSnapshot({ rngKey: RNG_KEY, storyPoint: 1 });
  const outcome = evaluateOpeningResponse({
    raw: {
      beats: [{ kind: "narration", text: "Rain falls." }],
      recap: "Rain falls.",
      choices: [],
      changes: {
        npcs: [{ op: "create", ref: "new:npc:0", name: "Ferryman", status: "active" }],
        quests: [
          {
            op: "create",
            ref: "new:quest:0",
            title: "Open the lock",
            kind: "main",
            objective: "Find the key.",
            pressureId: "new:pressure:0",
          },
        ],
        facts: [{ op: "add", text: "The ferryman is afraid.", about: "new:npc:0" }],
        pressures: [
          {
            op: "create",
            ref: "new:pressure:0",
            name: "Lock Guild",
            goal: "Keep the gates closed.",
            nextMove: "Send a patrol.",
            sign: "Lanterns.",
            consequence: "The district floods.",
            actor: "new:npc:0",
          },
        ],
        scene: { location: "Dock", present: ["new:npc:0"] },
      },
    },
    probeId: "req-open",
    rngKey: RNG_KEY,
    parent: empty,
    storyPoint: 1,
    rulesVersion: 1,
  });
  assert.equal(outcome.ok, true, JSON.stringify(outcome));
  if (!outcome.ok) return;
  assert.equal(outcome.snapshot.pendingMove, null);
  assert.equal(outcome.move, null);
  assert.equal(outcome.snapshot.pressures[0].lastMoveStoryPoint, 1);
  assert.equal(outcome.snapshot.pressures[0].nudgedStoryPoint, null);
});

// Selection and determinism tests.

test("move selection is deterministic from seed, parent key, and rules version and uses the injected hash", () => {
  const pressures = [basePressure({ id: "pressure:1" }), basePressure({ id: "pressure:2" })];
  const parent = snapshotOf({ storyPoint: 4, pressures });
  const eligible = eligiblePressuresForMove(parent.pressures, 5);
  assert.equal(eligible.length, 2);
  const material = `${SEED}|move|${parent.rngKey}|1`;
  const expectedIndex = expectedMovePick(material, eligible.length);
  const expectedPressure = eligible[expectedIndex];

  const calls = [];
  const recordingSha = (value) => {
    calls.push(value);
    return sha256Hex(value);
  };
  const first = deliveredMoveForTurn({
    parent,
    storyPoint: 5,
    rulesVersion: 1,
    rules: RULES_V1,
    seed: SEED,
    sha256: recordingSha,
  });
  const second = deliveredMoveForTurn({
    parent,
    storyPoint: 5,
    rulesVersion: 1,
    rules: RULES_V1,
    seed: SEED,
    sha256: sha256Hex,
  });
  assert.equal(first.ok, true);
  assert.equal(second.ok, true);
  if (!first.ok || !second.ok || !first.move || !second.move) return;
  assert.equal(first.selected, true);
  assert.deepEqual(first.move, {
    id: `move:5:${expectedPressure.id}`,
    pressureId: expectedPressure.id,
    text: expectedPressure.nextMove,
    selectedStoryPoint: 5,
    deliveries: 0,
  });
  assert.deepEqual(first.move, second.move);
  assert.ok(calls.length >= 1);
  assert.equal(calls[0], `${material}|0`, "selection uses the documented material and block index");

  const injected = (prefix) => () => `${prefix}${"0".repeat(56)}`;
  const pickFirst = deliveredMoveForTurn({
    parent,
    storyPoint: 5,
    rulesVersion: 1,
    rules: RULES_V1,
    seed: SEED,
    sha256: injected("00000000"),
  });
  const pickSecond = deliveredMoveForTurn({
    parent,
    storyPoint: 5,
    rulesVersion: 1,
    rules: RULES_V1,
    seed: SEED,
    sha256: injected("00000001"),
  });
  assert.equal(pickFirst.ok && pickFirst.move?.pressureId, "pressure:1");
  assert.equal(pickSecond.ok && pickSecond.move?.pressureId, "pressure:2");

  let otherMove = null;
  for (let index = 1; index <= 16; index += 1) {
    const key = index.toString(16).padStart(32, "a");
    const otherParent = { ...parent, rngKey: key };
    const other = deliveredMoveForTurn({
      parent: otherParent,
      storyPoint: 5,
      rulesVersion: 1,
      rules: RULES_V1,
      seed: SEED,
      sha256: sha256Hex,
    });
    assert.equal(other.ok, true);
    if (other.ok && other.move && other.move.pressureId !== first.move.pressureId) {
      otherMove = other.move;
      break;
    }
  }
  assert.ok(otherMove, "a different parent rngKey can select a different move");
});

test("no selection runs while a move is pending, and opening or no eligible pressure selects nothing", () => {
  const pending = pendingMoveFor("pressure:1", 4, 1);
  const parent = snapshotOf({
    storyPoint: 4,
    pressures: [
      basePressure({ id: "pressure:1", nudgedStoryPoint: 4 }),
      basePressure({ id: "pressure:2", nudgedStoryPoint: 4 }),
    ],
    pendingMove: pending,
  });
  const delivered = deliveredMoveForTurn({
    parent,
    storyPoint: 5,
    rulesVersion: 1,
    rules: RULES_V1,
    seed: SEED,
    sha256: sha256Hex,
  });
  assert.equal(delivered.ok, true);
  if (!delivered.ok) return;
  assert.equal(delivered.selected, false);
  assert.deepEqual(delivered.move, pending);

  const ineligibleParent = snapshotOf({
    storyPoint: 2,
    pressures: [basePressure({ cadence: 10 })],
  });
  const none = deliveredMoveForTurn({
    parent: ineligibleParent,
    storyPoint: 3,
    rulesVersion: 1,
    rules: RULES_V1,
    seed: SEED,
    sha256: sha256Hex,
  });
  assert.deepEqual(none, { ok: true, move: null, selected: false });

  const eligibleParent = snapshotOf({
    storyPoint: 4,
    pressures: [basePressure({ nudgedStoryPoint: 4 })],
  });
  const missingSeed = deliveredMoveForTurn({
    parent: eligibleParent,
    storyPoint: 5,
    rulesVersion: 1,
    rules: RULES_V1,
    seed: null,
    sha256: sha256Hex,
  });
  assert.deepEqual(missingSeed, { ok: false, code: "move.seed" });
  const missingSha = deliveredMoveForTurn({
    parent: eligibleParent,
    storyPoint: 5,
    rulesVersion: 1,
    rules: RULES_V1,
    seed: SEED,
    sha256: null,
  });
  assert.deepEqual(missingSha, { ok: false, code: "move.sha256" });
  const actMissingSeed = evaluateAct(actRaw(), eligibleParent, { seed: null });
  assert.equal(actMissingSeed.ok, false);
  if (!actMissingSeed.ok) assert.ok(actMissingSeed.failureCodes.includes("move.seed"));
});

test("uniformInt uses unbiased rejection sampling over the shared uint32 stream", () => {
  const streamWith = (values) => {
    let index = 0;
    return () => values[index++];
  };
  const modulus = 0x1_0000_0000;
  const limit = Math.floor(modulus / 3) * 3;
  assert.equal(limit, 0xffffffff);
  assert.equal(
    uniformInt(streamWith([limit, limit - 1, 0]), 3),
    2,
    "a rejected value at the limit is skipped",
  );
  assert.equal(uniformInt(streamWith([0, 1, 2]), 3), 0);
  assert.equal(uniformInt(streamWith([2]), 3), 2);
  assert.throws(() => uniformInt(streamWith([1]), 0), /upper bound/);
  assert.throws(() => uniformInt(streamWith([-1]), 2), /uint32 source/);
  const source = createHashUint32Stream(`${SEED}|move|${RNG_KEY}|1`, sha256Hex);
  const first = source();
  assert.equal(first, Number.parseInt(sha256Hex(`${SEED}|move|${RNG_KEY}|1|0`).slice(0, 8), 16));
});

// Move acknowledgement, delivery, and offscreen tests.

function parentWithPending(options = {}) {
  const pressure = basePressure(options.pressureOverrides ?? {});
  const deliveries = options.deliveries ?? 0;
  const move = pendingMoveFor(
    pressure.id,
    options.selectedStoryPoint ?? 2,
    deliveries,
    options.text ?? pressure.nextMove,
  );
  return {
    snapshot: snapshotOf({
      storyPoint: options.storyPoint ?? 2,
      pressures: [pressure],
      pendingMove: move,
      pendingCheck: options.pendingCheck ?? null,
    }),
    move,
    pressure,
  };
}

test("shown and changed acknowledgements advance the clock once, set lastMoveStoryPoint, and clear the move", () => {
  for (const outcome of ["shown", "changed"]) {
    const { snapshot, move } = parentWithPending();
    const result = evaluateAct(actRaw({ moveAck: { moveId: move.id, outcome } }), snapshot);
    assert.equal(result.ok, true, JSON.stringify(result));
    if (!result.ok) continue;
    const pressure = result.snapshot.pressures[0];
    assert.deepEqual(pressure.clock, { segments: 4, filled: 1 });
    assert.equal(pressure.lastMoveStoryPoint, 3);
    assert.equal(pressure.nudgedStoryPoint, null);
    assert.equal(result.snapshot.pendingMove, null);
    assert.deepEqual(result.snapshot.causeLog, [
      {
        storyPoint: 3,
        pressureId: "pressure:1",
        ref: move.id,
        cause: outcome === "shown" ? "move_shown" : "move_changed",
        filled: 1,
        segments: 4,
      },
    ]);
    assert.deepEqual(result.snapshot.carriedEvents, []);
    assert.deepEqual(result.move, {
      id: move.id,
      pressureId: "pressure:1",
      text: move.text,
      delivery: 1,
      outcome,
      ack: outcome,
    });
    assert.deepEqual(result.response.moveAck, { moveId: move.id, outcome });
  }
});

test("deferred, missing, wrong, and malformed acknowledgements keep one pending delivery without repair", () => {
  const { snapshot, move } = parentWithPending();
  const cases = [
    { name: "deferred", ack: { moveId: move.id, outcome: "deferred" }, outcome: "deferred", code: null },
    { name: "missing", ack: undefined, outcome: "missing", code: null },
    {
      name: "wrong id",
      ack: { moveId: "move:2:pressure:9", outcome: "shown" },
      outcome: "missing",
      code: "moveAck.unknown",
      effect: "field_dropped",
      itemKind: null,
    },
    {
      name: "malformed string",
      ack: "shown",
      outcome: "missing",
      code: "moveAck.invalid",
      effect: "item_rejected",
      itemKind: "moveAck",
    },
    {
      name: "malformed outcome",
      ack: { moveId: move.id, outcome: "ignored" },
      outcome: "missing",
      code: "moveAck.outcome",
      effect: "item_rejected",
      itemKind: "moveAck",
    },
    {
      name: "malformed moveId",
      ack: { outcome: "shown" },
      outcome: "missing",
      code: "moveAck.moveId.required",
      effect: "item_rejected",
      itemKind: "moveAck",
    },
  ];
  for (const entry of cases) {
    const raw = actRaw(entry.ack === undefined ? {} : { moveAck: entry.ack });
    const result = evaluateAct(raw, snapshot);
    assert.equal(result.ok, true, `${entry.name}: ${JSON.stringify(result)}`);
    if (!result.ok) continue;
    assert.equal(result.snapshot.pressures[0].clock.filled, 0, `${entry.name} changes no clock`);
    assert.equal(result.snapshot.pressures[0].lastMoveStoryPoint, 1, `${entry.name} changes no last move`);
    assert.deepEqual(result.snapshot.causeLog, [], `${entry.name} adds no cause`);
    assert.deepEqual(result.snapshot.pendingMove, {
      id: move.id,
      pressureId: "pressure:1",
      text: move.text,
      selectedStoryPoint: 2,
      deliveries: 1,
    });
    assert.equal(result.move?.delivery, 1);
    assert.equal(result.move?.outcome, entry.outcome);
    if (entry.outcome === "deferred") assert.equal(result.move?.ack, "deferred");
    else assert.equal(result.move?.ack, undefined);
    if (entry.code) {
      assert.ok(
        result.semanticErrors.some(
          (issue) =>
            issue.code === entry.code &&
            issue.effect === entry.effect &&
            (issue.itemKind ?? null) === entry.itemKind,
        ),
        `${entry.name} has ${entry.code} with the expected semantic effect`,
      );
      assert.ok(result.notices.some((notice) => notice.code === "move_ack_dropped"));
    }
    assert.equal(
      result.semanticErrors.some((issue) => issue.effect === "response_failed"),
      false,
      `${entry.name} never needs repair`,
    );
  }
});

test("moveAck unknown and unexpected codes are field_dropped while legacy moveAck codes stay item_rejected", () => {
  assert.deepEqual(semanticEffectForIssue("moveAck", "moveAck.unexpected"), {
    effect: "field_dropped",
    itemKind: null,
  });
  assert.deepEqual(semanticEffectForIssue("moveAck.moveId", "moveAck.unknown"), {
    effect: "field_dropped",
    itemKind: null,
  });
  for (const [path, code] of [
    ["moveAck", "moveAck.invalid"],
    ["moveAck", "moveAck.outcome"],
    ["moveAck.moveId", "moveAck.moveId.required"],
    ["moveAck.moveId", "moveAck.moveId.too_short"],
    ["moveAck.moveId", "moveAck.moveId.too_long"],
  ]) {
    const effect = semanticEffectForIssue(path, code);
    assert.equal(effect.effect, "item_rejected", `${code} stays item_rejected for rescoring`);
    assert.notEqual(effect.effect, "response_failed");
    assert.equal(effect.itemKind, "moveAck");
  }
});

test("an acknowledgement with no delivered move is dropped visibly and changes nothing", () => {
  const parent = snapshotOf({
    storyPoint: 2,
    pressures: [basePressure({ cadence: 10 })],
  });
  const result = evaluateAct(actRaw({ moveAck: { moveId: "move:2:pressure:1", outcome: "shown" } }), parent);
  assert.equal(result.ok, true, JSON.stringify(result));
  if (!result.ok) return;
  assert.equal(result.move, null);
  assert.equal(result.response.moveAck, undefined);
  assert.equal(result.snapshot.pendingMove, null);
  assert.equal(result.snapshot.pressures[0].clock.filled, 0);
  assert.ok(result.notices.some((notice) => notice.code === "move_ack_dropped"));
  assert.ok(
    result.semanticErrors.some(
      (issue) => issue.code === "moveAck.unexpected" && issue.effect === "field_dropped",
    ),
  );
});

test("the second committed delivery records the move offscreen with one clock advance and a carried event", () => {
  for (const ack of [undefined, "deferred"]) {
    const { snapshot, move } = parentWithPending({ deliveries: 1 });
    const raw = actRaw(ack === undefined ? {} : { moveAck: { moveId: move.id, outcome: ack } });
    const result = evaluateAct(raw, snapshot);
    assert.equal(result.ok, true, JSON.stringify(result));
    if (!result.ok) continue;
    const pressure = result.snapshot.pressures[0];
    assert.deepEqual(pressure.clock, { segments: 4, filled: 1 });
    assert.equal(pressure.lastMoveStoryPoint, 3);
    assert.equal(result.snapshot.pendingMove, null);
    assert.deepEqual(result.snapshot.causeLog, [
      {
        storyPoint: 3,
        pressureId: "pressure:1",
        ref: move.id,
        cause: "move_offscreen",
        filled: 1,
        segments: 4,
      },
    ]);
    assert.deepEqual(result.snapshot.carriedEvents, [
      {
        kind: "move_offscreen",
        pressureId: "pressure:1",
        text: move.text,
        storyPoint: 3,
        ref: move.id,
      },
    ]);
    assert.deepEqual(result.move, {
      id: move.id,
      pressureId: "pressure:1",
      text: move.text,
      delivery: 2,
      outcome: "offscreen",
      ...(ack === "deferred" ? { ack: "deferred" } : {}),
    });
  }
});

test("a Roll Miss and a move in the same Turn each advance once, and a triggered pressure never advances again", () => {
  const offer = checkOffer();
  const pendingCheck = {
    id: checkIdFor(2, RNG_KEY),
    rulesVersion: 1,
    storyPoint: 2,
    offer,
    result: { dice: [1, 1], total: 2, band: "miss" },
  };
  const move = pendingMoveFor("pressure:1", 2, 0);

  const shownParent = snapshotOf({
    storyPoint: 2,
    pressures: [basePressure({ clock: { segments: 4, filled: 2 } })],
    pendingCheck,
    pendingMove: move,
  });
  const shown = evaluateRollResponse({
    raw: actRaw({ moveAck: { moveId: move.id, outcome: "shown" } }),
    probeId: "req-roll-1",
    rngKey: ROLL_RNG,
    parent: shownParent,
    checkId: pendingCheck.id,
    seed: SEED,
    sha256: sha256Hex,
  });
  assert.equal(shown.ok, true, JSON.stringify(shown));
  if (shown.ok) {
    const pressure = shown.snapshot.pressures[0];
    assert.equal(pressure.status, "triggered");
    assert.deepEqual(pressure.clock, { segments: 4, filled: 4 });
    assert.deepEqual(shown.snapshot.causeLog, [
      {
        storyPoint: 3,
        pressureId: "pressure:1",
        ref: pendingCheck.id,
        cause: "check_miss",
        filled: 3,
        segments: 4,
      },
      {
        storyPoint: 3,
        pressureId: "pressure:1",
        ref: move.id,
        cause: "move_shown",
        filled: 4,
        segments: 4,
      },
    ]);
    assert.deepEqual(shown.snapshot.carriedEvents, [
      {
        kind: "pressure_triggered",
        pressureId: "pressure:1",
        consequence: "The lower district floods.",
        storyPoint: 3,
        ref: move.id,
      },
    ]);
    assert.equal(shown.snapshot.pendingMove, null);
    assert.equal(shown.move?.outcome, "shown");
    assert.equal(shown.move?.ack, "shown");
  }

  const triggerParent = snapshotOf({
    storyPoint: 2,
    pressures: [basePressure({ clock: { segments: 4, filled: 3 } })],
    pendingCheck,
    pendingMove: move,
  });
  const triggeredFirst = evaluateRollResponse({
    raw: actRaw({ moveAck: { moveId: move.id, outcome: "changed" } }),
    probeId: "req-roll-2",
    rngKey: ROLL_RNG,
    parent: triggerParent,
    checkId: pendingCheck.id,
    seed: SEED,
    sha256: sha256Hex,
  });
  assert.equal(triggeredFirst.ok, true, JSON.stringify(triggeredFirst));
  if (triggeredFirst.ok) {
    const pressure = triggeredFirst.snapshot.pressures[0];
    assert.equal(pressure.status, "triggered");
    assert.deepEqual(pressure.clock, { segments: 4, filled: 4 });
    assert.equal(triggeredFirst.snapshot.causeLog.length, 1);
    assert.equal(triggeredFirst.snapshot.causeLog[0].cause, "check_miss");
    assert.equal(triggeredFirst.snapshot.causeLog[0].filled, 4);
    assert.equal(pressure.lastMoveStoryPoint, 1, "ineligible pressure skips move clock effects");
    assert.deepEqual(triggeredFirst.snapshot.carriedEvents, [
      {
        kind: "pressure_triggered",
        pressureId: "pressure:1",
        consequence: "The lower district floods.",
        storyPoint: 3,
        ref: pendingCheck.id,
      },
    ]);
    assert.equal(triggeredFirst.snapshot.pendingMove, null);
    assert.equal(triggeredFirst.move?.outcome, "superseded");
    assert.equal(triggeredFirst.move?.ack, "changed");
  }

  const offscreenTriggerParent = snapshotOf({
    storyPoint: 2,
    pressures: [basePressure({ clock: { segments: 4, filled: 3 } })],
    pendingCheck,
    pendingMove: pendingMoveFor("pressure:1", 2, 1),
  });
  const offscreenAfterTrigger = evaluateRollResponse({
    raw: actRaw(),
    probeId: "req-roll-3",
    rngKey: ROLL_RNG,
    parent: offscreenTriggerParent,
    checkId: pendingCheck.id,
    seed: SEED,
    sha256: sha256Hex,
  });
  assert.equal(offscreenAfterTrigger.ok, true, JSON.stringify(offscreenAfterTrigger));
  if (offscreenAfterTrigger.ok) {
    assert.equal(offscreenAfterTrigger.snapshot.causeLog.length, 1);
    assert.equal(offscreenAfterTrigger.snapshot.carriedEvents.length, 1);
    assert.equal(offscreenAfterTrigger.snapshot.carriedEvents[0].kind, "pressure_triggered");
    assert.equal(offscreenAfterTrigger.snapshot.pendingMove, null);
    assert.equal(offscreenAfterTrigger.move?.outcome, "superseded");
    assert.equal(offscreenAfterTrigger.move?.delivery, 2);
    assert.equal(offscreenAfterTrigger.move?.ack, undefined);
  }
});

test("a Roll Miss that fills the clock triggers before a resolving operation and the operation is rejected", () => {
  const offer = checkOffer();
  const pendingCheck = {
    id: checkIdFor(2, RNG_KEY),
    rulesVersion: 1,
    storyPoint: 2,
    offer,
    result: { dice: [1, 1], total: 2, band: "miss" },
  };
  const parent = snapshotOf({
    storyPoint: 2,
    pressures: [basePressure({ clock: { segments: 4, filled: 3 } })],
    pendingCheck,
  });
  const result = evaluateRollResponse({
    raw: actRaw({
      changes: {
        pressures: [{ op: "update", id: "pressure:1", changes: { status: "resolved" } }],
      },
    }),
    probeId: "req-roll-miss-trigger",
    rngKey: ROLL_RNG,
    parent,
    checkId: pendingCheck.id,
    seed: SEED,
    sha256: sha256Hex,
  });
  assert.equal(result.ok, true, JSON.stringify(result));
  if (!result.ok) return;
  const pressure = result.snapshot.pressures[0];
  assert.equal(pressure.status, "triggered");
  assert.deepEqual(pressure.clock, { segments: 4, filled: 4 });
  assert.deepEqual(result.operations.pressures, []);
  assert.ok(
    result.notices.some(
      (notice) =>
        notice.code === "operation_rejected" && notice.path === "changes.pressures[0].changes.status",
    ),
  );
  assert.ok(
    result.semanticErrors.some(
      (issue) => issue.path === "changes.pressures[0].changes.status" && issue.code === "invalid_transition",
    ),
  );
  assert.deepEqual(result.snapshot.causeLog, [
    {
      storyPoint: 3,
      pressureId: "pressure:1",
      ref: pendingCheck.id,
      cause: "check_miss",
      filled: 4,
      segments: 4,
    },
  ]);
  assert.deepEqual(result.snapshot.carriedEvents, [
    {
      kind: "pressure_triggered",
      pressureId: "pressure:1",
      consequence: "The lower district floods.",
      storyPoint: 3,
      ref: pendingCheck.id,
    },
  ]);
  assert.equal(result.snapshot.pendingMove, null);
});

test("pressure clock helper enforces one-step fills, terminal status, and deterministic caps", () => {
  const rules = RULES_V1;
  const state = {
    pressures: [basePressure({ clock: { segments: 4, filled: 3 } })],
    carriedEvents: [],
    causeLog: [],
    pendingMove: pendingMoveFor("pressure:1", 2, 0),
  };
  const first = advancePressureClock(state, {
    pressureId: "pressure:1",
    storyPoint: 5,
    ref: moveIdFor(4, "pressure:1"),
    cause: "move_changed",
    rules,
  });
  assert.deepEqual(first, { advanced: true, triggered: true });
  assert.equal(state.pressures[0].status, "triggered");
  assert.equal(state.pendingMove, null);
  assert.deepEqual(state.carriedEvents, [
    {
      kind: "pressure_triggered",
      pressureId: "pressure:1",
      consequence: "The lower district floods.",
      storyPoint: 5,
      ref: moveIdFor(4, "pressure:1"),
    },
  ]);
  for (const cause of ["check_miss", "move_shown", "move_offscreen"]) {
    const again = advancePressureClock(state, {
      pressureId: "pressure:1",
      storyPoint: 6,
      ref: cause === "check_miss" ? checkIdFor(2, RNG_KEY) : moveIdFor(5, "pressure:1"),
      cause,
      rules,
    });
    assert.deepEqual(again, { advanced: false, triggered: false });
  }
  assert.equal(state.causeLog.length, 1);

  const dormantState = {
    pressures: [
      basePressure({ id: "pressure:1", status: "dormant", clock: { segments: 4, filled: 0 } }),
      basePressure({ id: "pressure:2", status: "resolved" }),
    ],
    carriedEvents: [],
    causeLog: [],
    pendingMove: null,
  };
  assert.deepEqual(
    advancePressureClock(dormantState, {
      pressureId: "pressure:1",
      storyPoint: 3,
      ref: checkIdFor(2, RNG_KEY),
      cause: "check_miss",
      rules,
    }),
    { advanced: true, triggered: false },
  );
  assert.deepEqual(
    advancePressureClock(dormantState, {
      pressureId: "pressure:2",
      storyPoint: 3,
      ref: checkIdFor(2, RNG_KEY),
      cause: "check_miss",
      rules,
    }),
    { advanced: false, triggered: false },
  );

  const capped = {
    pressures: [basePressure({ clock: { segments: 4, filled: 0 } })],
    carriedEvents: [],
    causeLog: Array.from({ length: 200 }, (_, index) => ({
      storyPoint: 1,
      pressureId: "pressure:1",
      ref: checkIdFor(2, RNG_KEY),
      cause: "check_miss",
      filled: 1,
      segments: 4,
    })),
    pendingMove: null,
  };
  advancePressureClock(capped, {
    pressureId: "pressure:1",
    storyPoint: 4,
    ref: moveIdFor(3, "pressure:1"),
    cause: "move_shown",
    rules,
  });
  assert.equal(capped.causeLog.length, 200);
  assert.equal(capped.causeLog[199].storyPoint, 4);
  assert.equal(capped.causeLog[199].cause, "move_shown");

  const events = {
    pressures: [],
    carriedEvents: Array.from({ length: 8 }, (_, index) => ({
      kind: "pressure_triggered",
      pressureId: "pressure:1",
      consequence: `Event ${index + 1}`,
      storyPoint: 1,
      ref: checkIdFor(2, RNG_KEY),
    })),
    causeLog: [],
    pendingMove: null,
  };
  pushCarriedEvent(events, rules, {
    kind: "move_offscreen",
    pressureId: "pressure:1",
    text: "Newest.",
    storyPoint: 4,
    ref: moveIdFor(3, "pressure:1"),
  });
  assert.equal(events.carriedEvents.length, 8);
  assert.equal(events.carriedEvents[0].consequence, "Event 2");
  assert.equal(events.carriedEvents[7].kind, "move_offscreen");
});

test("direct move processing clears an ineligible pending move without resurrecting its pressure", () => {
  const state = {
    pressures: [basePressure({ status: "resolved" })],
    carriedEvents: [],
    causeLog: [],
    pendingMove: pendingMoveFor("pressure:1", 2, 0),
  };
  const result = processMoveResolution({
    state,
    delivered: state.pendingMove,
    ack: { moveId: state.pendingMove.id, outcome: "shown" },
    storyPoint: 3,
    rules: RULES_V1,
  });
  assert.equal(result.outcome, "superseded");
  assert.equal(result.ack, "shown");
  assert.equal(state.pressures[0].status, "resolved");
  assert.deepEqual(state.pressures[0].clock, { segments: 4, filled: 0 });
  assert.equal(state.pendingMove, null);
  assert.deepEqual(state.causeLog, []);
  assert.deepEqual(state.carriedEvents, []);
});

// Pending-move protection and correction tests.

test("a model or correction operation cannot resolve or make dormant the pressure of a pending move", () => {
  const { snapshot } = parentWithPending();
  for (const status of ["resolved", "dormant"]) {
    const model = evaluateAct(
      actRaw({ changes: { pressures: [{ op: "update", id: "pressure:1", changes: { status } }] } }),
      snapshot,
    );
    assert.equal(model.ok, true, JSON.stringify(model));
    if (model.ok) {
      assert.equal(model.snapshot.pressures[0].status, "active");
      assert.deepEqual(model.operations.pressures, []);
      assert.ok(
        model.notices.some(
          (notice) => notice.code === "operation_rejected" && notice.path.startsWith("changes.pressures[0]"),
        ),
      );
    }
    const corrected = applyCorrection(snapshot, [
      { kind: "pressure", id: "pressure:1", changes: { status } },
    ]);
    assert.equal(corrected.ok, false);
    if (!corrected.ok) {
      assert.ok(corrected.errors.some((entry) => entry.code === "invalid_transition"));
    }
  }
  // A different pressure that has no pending move can still be changed.
  const twoPressures = snapshotOf({
    storyPoint: 2,
    pressures: [basePressure(), basePressure({ id: "pressure:2" })],
    pendingMove: pendingMoveFor("pressure:1", 2, 0),
  });
  const other = evaluateAct(
    actRaw({ changes: { pressures: [{ op: "update", id: "pressure:2", changes: { status: "dormant" } }] } }),
    twoPressures,
  );
  assert.equal(other.ok, true, JSON.stringify(other));
  if (other.ok) assert.equal(other.snapshot.pressures[1].status, "dormant");
});

test("a freshly selected move protects its pressure from resolve or dormant operations", () => {
  const parent = snapshotOf({
    storyPoint: 4,
    pressures: [basePressure({ cadence: 10, lastMoveStoryPoint: 1, nudgedStoryPoint: 4 })],
  });
  const delivered = deliveredMoveForTurn({
    parent,
    storyPoint: 5,
    rulesVersion: 1,
    rules: RULES_V1,
    seed: SEED,
    sha256: sha256Hex,
  });
  assert.equal(delivered.ok, true);
  if (!delivered.ok || !delivered.move) return;
  const move = delivered.move;

  for (const ack of [null, "deferred"]) {
    const raw = actRaw({
      ...(ack === null ? {} : { moveAck: { moveId: move.id, outcome: ack } }),
      changes: {
        pressures: [{ op: "update", id: "pressure:1", changes: { status: "dormant" } }],
      },
    });
    const result = evaluateAct(raw, parent);
    assert.equal(result.ok, true, `${ack ?? "missing"}: ${JSON.stringify(result)}`);
    if (!result.ok) continue;
    assert.equal(result.snapshot.pressures[0].status, "active");
    assert.deepEqual(result.operations.pressures, []);
    assert.ok(
      result.notices.some(
        (notice) =>
          notice.code === "operation_rejected" && notice.path === "changes.pressures[0].changes.status",
      ),
    );
    assert.deepEqual(result.snapshot.pendingMove, {
      id: move.id,
      pressureId: "pressure:1",
      text: move.text,
      selectedStoryPoint: 5,
      deliveries: 1,
    });
    assert.equal(result.move?.delivery, 1);
    assert.equal(result.move?.outcome, ack === null ? "missing" : "deferred");
    assert.equal(result.snapshot.pressures[0].clock.filled, 0);
    assert.deepEqual(result.snapshot.causeLog, []);
  }

  const shown = evaluateAct(
    actRaw({
      moveAck: { moveId: move.id, outcome: "shown" },
      changes: {
        pressures: [{ op: "update", id: "pressure:1", changes: { status: "resolved" } }],
      },
    }),
    parent,
  );
  assert.equal(shown.ok, true, JSON.stringify(shown));
  if (shown.ok) {
    assert.equal(shown.snapshot.pressures[0].status, "active");
    assert.deepEqual(shown.operations.pressures, []);
    assert.ok(
      shown.notices.some(
        (notice) =>
          notice.code === "operation_rejected" && notice.path === "changes.pressures[0].changes.status",
      ),
    );
    assert.deepEqual(shown.snapshot.pressures[0].clock, { segments: 4, filled: 1 });
    assert.equal(shown.snapshot.pressures[0].lastMoveStoryPoint, 5);
    assert.deepEqual(shown.snapshot.causeLog, [
      {
        storyPoint: 5,
        pressureId: "pressure:1",
        ref: move.id,
        cause: "move_shown",
        filled: 1,
        segments: 4,
      },
    ]);
    assert.equal(shown.snapshot.pendingMove, null);
    assert.equal(shown.move?.outcome, "shown");
    assert.equal(shown.move?.ack, "shown");
  }
});

test("a freshly selected move protects its pressure over the Roll check-link allowance", () => {
  const check = {
    id: checkIdFor(4, RNG_KEY),
    rulesVersion: 1,
    storyPoint: 4,
    offer: checkOffer(),
    result: { dice: [6, 6], total: 12, band: "success" },
  };
  const parent = snapshotOf({
    storyPoint: 4,
    pressures: [basePressure({ cadence: 10, lastMoveStoryPoint: 1, nudgedStoryPoint: 4 })],
    pendingCheck: check,
  });
  const result = evaluateRollResponse({
    raw: actRaw({
      changes: {
        pressures: [{ op: "update", id: "pressure:1", changes: { status: "resolved" } }],
      },
    }),
    probeId: "req-roll-protect",
    rngKey: ROLL_RNG,
    parent,
    checkId: check.id,
    seed: SEED,
    sha256: sha256Hex,
  });
  assert.equal(result.ok, true, JSON.stringify(result));
  if (!result.ok) return;
  assert.equal(result.snapshot.pressures[0].status, "active");
  assert.deepEqual(result.operations.pressures, []);
  assert.ok(
    result.notices.some(
      (notice) =>
        notice.code === "operation_rejected" && notice.path === "changes.pressures[0].changes.status",
    ),
  );
  assert.deepEqual(result.snapshot.pendingMove, {
    id: "move:5:pressure:1",
    pressureId: "pressure:1",
    text: "Send a patrol.",
    selectedStoryPoint: 5,
    deliveries: 1,
  });
  assert.equal(result.move?.outcome, "missing");
});

test("protected move and clock fields are dropped from model output and rejected by corrections", () => {
  const parent = snapshotOf({ storyPoint: 2, pressures: [basePressure({ cadence: 10 })] });
  const protectedKeys = [
    "lastMoveStoryPoint",
    "nudgedStoryPoint",
    "pendingMove",
    "deliveries",
    "carriedEvents",
    "causeLog",
  ];
  for (const key of protectedKeys) {
    const validated = validateModelResponse(
      actRaw({
        changes: {
          pressures: [{ op: "update", id: "pressure:1", changes: { goal: "New.", [key]: 1 } }],
        },
      }),
      { probeId: "req-1", opening: false, existing: { pressures: { "pressure:1": { status: "active" } } } },
    );
    assert.equal(validated.ok, true, JSON.stringify(validated));
    if (!validated.ok) continue;
    assert.deepEqual(validated.value.changes.pressures, [], `${key} rejects the operation`);
    assert.ok(
      validated.semanticErrors.some((entry) => entry.code === "protected_field"),
      `${key} is protected`,
    );
    const corrected = applyCorrection(parent, [
      { kind: "pressure", id: "pressure:1", changes: { [key]: 1 } },
    ]);
    assert.equal(corrected.ok, false, `${key} correction is rejected`);
    if (!corrected.ok) {
      assert.ok(corrected.errors.some((entry) => entry.code === "protected_field"));
    }
  }
});

test("corrections copy move state byte-for-byte and never nudge or deliver", () => {
  const pending = pendingMoveFor("pressure:1", 2, 1);
  const parent = snapshotOf({
    storyPoint: 2,
    pressures: [basePressure({ clock: { segments: 4, filled: 2 }, nudgedStoryPoint: 2 })],
    pendingMove: pending,
    carriedEvents: [
      {
        kind: "move_offscreen",
        pressureId: "pressure:1",
        text: "Earlier move.",
        storyPoint: 2,
        ref: moveIdFor(2, "pressure:1"),
      },
    ],
    causeLog: [
      {
        storyPoint: 2,
        pressureId: "pressure:1",
        ref: moveIdFor(2, "pressure:1"),
        cause: "move_offscreen",
        filled: 2,
        segments: 4,
      },
    ],
    npcCount: 1,
    npcs: [{ id: "npc:1", name: "Ferryman", status: "active" }],
  });
  const corrected = applyCorrection(parent, [
    { kind: "npc", id: "npc:1", changes: { summary: "Changed." } },
    { kind: "pressure", id: "pressure:1", changes: { goal: "New goal." } },
  ]);
  assert.equal(corrected.ok, true, JSON.stringify(corrected));
  if (!corrected.ok) return;
  const child = corrected.snapshot;
  assert.equal(canonicalJson(child.pendingMove), canonicalJson(parent.pendingMove));
  assert.equal(canonicalJson(child.carriedEvents), canonicalJson(parent.carriedEvents));
  assert.equal(canonicalJson(child.causeLog), canonicalJson(parent.causeLog));
  assert.equal(canonicalJson(child.pressures[0].clock), canonicalJson(parent.pressures[0].clock));
  assert.equal(child.pressures[0].lastMoveStoryPoint, parent.pressures[0].lastMoveStoryPoint);
  assert.equal(child.pressures[0].nudgedStoryPoint, parent.pressures[0].nudgedStoryPoint);
  assert.equal(child.storyPoint, parent.storyPoint);
  assert.equal(child.rngKey, parent.rngKey);
  assert.equal(child.pressures[0].status, "active");
});

function validActTurnDoc(outcome, overrides = {}) {
  const request = {
    kind: "act",
    parentRequestId: "req-parent",
    expectedHeadRequestId: "req-parent",
    regenerateTargetRequestId: null,
    action: { kind: "say", text: "Wait." },
  };
  return {
    schemaVersion: 1,
    id: ACT_TURN_ID,
    campaignId: CAMPAIGN_ID,
    parentId: PARENT_TURN_ID,
    kind: "act",
    requestId: "req-act-move",
    requestHash: "b".repeat(64),
    request,
    storyPoint: outcome.snapshot.storyPoint,
    rulesVersion: 1,
    response: {
      beats: outcome.response.beats,
      recap: outcome.response.recap,
      choices: outcome.response.choices,
    },
    roll: null,
    backOff: null,
    move: outcome.move,
    operations: outcome.operations,
    notices: outcome.notices,
    model: {
      modelName: "fake-model",
      providerImplementation: "FakeProvider",
      usage: { promptTokens: 1, outputTokens: 1, reasoningTokens: null },
      latencyMs: 1,
      finishReason: "stop",
      repairAttempted: false,
      repairSucceeded: false,
    },
    stateAfter: outcome.snapshot,
    createdAt: NOW,
    ...overrides,
  };
}

test("Turn move validation enforces outcome cross-checks with pendingMove and superseded", () => {
  assert.ok(TURN_MOVE_OUTCOMES.includes("superseded"));
  const { snapshot, move } = parentWithPending();
  const deferredOutcome = evaluateAct(
    actRaw({ moveAck: { moveId: move.id, outcome: "deferred" } }),
    snapshot,
  );
  assert.equal(deferredOutcome.ok, true, JSON.stringify(deferredOutcome));
  if (!deferredOutcome.ok) return;
  const deferredTurn = validActTurnDoc(deferredOutcome);
  assert.equal(
    validateTurnDocument(deferredTurn).ok,
    true,
    JSON.stringify(validateTurnDocument(deferredTurn)),
  );

  const clearedPending = {
    ...deferredTurn,
    stateAfter: { ...deferredTurn.stateAfter, pendingMove: null },
  };
  const clearedResult = validateTurnDocument(clearedPending);
  assert.equal(clearedResult.ok, false);
  if (!clearedResult.ok) {
    assert.ok(clearedResult.errors.some((entry) => entry.code === "move.pending"));
  }
  const wrongDeliveries = {
    ...deferredTurn,
    stateAfter: {
      ...deferredTurn.stateAfter,
      pendingMove: { ...deferredTurn.stateAfter.pendingMove, deliveries: 0 },
    },
  };
  const deliveriesResult = validateTurnDocument(wrongDeliveries);
  assert.equal(deliveriesResult.ok, false);
  if (!deliveriesResult.ok) {
    assert.ok(deliveriesResult.errors.some((entry) => entry.code === "move.pending"));
  }
  const deferredDeliveryTwo = { ...deferredTurn, move: { ...deferredTurn.move, delivery: 2 } };
  assert.equal(validateTurnDocument(deferredDeliveryTwo).ok, false);

  const shownOutcome = evaluateAct(
    actRaw({ moveAck: { moveId: move.id, outcome: "shown" } }),
    parentWithPending().snapshot,
  );
  assert.equal(shownOutcome.ok, true, JSON.stringify(shownOutcome));
  if (!shownOutcome.ok) return;
  const shownTurn = validActTurnDoc(shownOutcome);
  assert.equal(validateTurnDocument(shownTurn).ok, true, JSON.stringify(validateTurnDocument(shownTurn)));
  const shownWithPending = { ...shownTurn, stateAfter: deferredTurn.stateAfter };
  const shownResult = validateTurnDocument(shownWithPending);
  assert.equal(shownResult.ok, false);
  if (!shownResult.ok) {
    assert.ok(shownResult.errors.some((entry) => entry.code === "move.pending"));
  }

  const supersededTurn = {
    ...shownTurn,
    move: { ...shownTurn.move, outcome: "superseded", ack: "shown" },
  };
  assert.equal(
    validateTurnDocument(supersededTurn).ok,
    true,
    JSON.stringify(validateTurnDocument(supersededTurn)),
  );
  const supersededWithPending = {
    ...deferredTurn,
    move: { ...deferredTurn.move, outcome: "superseded", ack: "deferred" },
  };
  const supersededResult = validateTurnDocument(supersededWithPending);
  assert.equal(supersededResult.ok, false);
  if (!supersededResult.ok) {
    assert.ok(supersededResult.errors.some((entry) => entry.code === "move.pending"));
  }
});

test("a model turn with move null cannot hold a pending move in stateAfter", () => {
  const { snapshot, move } = parentWithPending();
  const deferredOutcome = evaluateAct(
    actRaw({ moveAck: { moveId: move.id, outcome: "deferred" } }),
    snapshot,
  );
  assert.equal(deferredOutcome.ok, true, JSON.stringify(deferredOutcome));
  if (!deferredOutcome.ok) return;
  const deferredTurn = validActTurnDoc(deferredOutcome);
  assert.equal(validateTurnDocument(deferredTurn).ok, true);
  assert.ok(deferredTurn.stateAfter.pendingMove);

  const result = validateTurnDocument({ ...deferredTurn, move: null });
  assert.equal(result.ok, false);
  if (!result.ok) {
    assert.ok(result.errors.some((entry) => entry.path === "move" && entry.code === "move.pending"));
  }

  const noMoveParent = snapshotOf({
    storyPoint: 2,
    pressures: [basePressure({ cadence: 10 })],
  });
  const noMoveOutcome = evaluateAct(actRaw(), noMoveParent);
  assert.equal(noMoveOutcome.ok, true, JSON.stringify(noMoveOutcome));
  if (!noMoveOutcome.ok) return;
  assert.equal(noMoveOutcome.move, null);
  assert.equal(noMoveOutcome.snapshot.pendingMove, null);
  assert.equal(
    validateTurnDocument(validActTurnDoc(noMoveOutcome)).ok,
    true,
    JSON.stringify(validateTurnDocument(validActTurnDoc(noMoveOutcome))),
  );
});

test("public turn view reveals text only for shown and offscreen moves", () => {
  const { snapshot, move } = parentWithPending();
  const outcomes = {
    shown: evaluateAct(actRaw({ moveAck: { moveId: move.id, outcome: "shown" } }), snapshot),
    changed: evaluateAct(actRaw({ moveAck: { moveId: move.id, outcome: "changed" } }), snapshot),
    deferred: evaluateAct(actRaw({ moveAck: { moveId: move.id, outcome: "deferred" } }), snapshot),
    missing: evaluateAct(actRaw(), snapshot),
    offscreen: evaluateAct(actRaw(), parentWithPending({ deliveries: 1 }).snapshot),
  };
  for (const [outcome, result] of Object.entries(outcomes)) {
    assert.equal(result.ok, true, `${outcome}: ${JSON.stringify(result)}`);
  }
  const shownTurn = validActTurnDoc(outcomes.shown);
  const changedTurn = validActTurnDoc(outcomes.changed);
  const deferredTurn = validActTurnDoc(outcomes.deferred);
  const missingTurn = validActTurnDoc(outcomes.missing);
  const offscreenTurn = validActTurnDoc(outcomes.offscreen);
  const supersededTurn = {
    ...shownTurn,
    move: { ...shownTurn.move, outcome: "superseded", ack: "shown" },
  };
  const shownView = turnView(shownTurn).move;
  assert.equal(shownView.text, move.text);
  assert.equal(shownView.outcome, "shown");
  const offscreenView = turnView(offscreenTurn).move;
  assert.equal(offscreenView.text, move.text);
  assert.equal(offscreenView.outcome, "offscreen");
  for (const [label, turn] of [
    ["changed", changedTurn],
    ["deferred", deferredTurn],
    ["missing", missingTurn],
    ["superseded", supersededTurn],
  ]) {
    const view = turnView(turn);
    assert.equal(Object.hasOwn(view.move, "text"), false, `${label} hides move text`);
    assert.equal(view.move.id, move.id);
  }
  assert.equal(turnView(changedTurn).move.outcome, "changed");
  assert.equal(turnView(supersededTurn).move.outcome, "superseded");
  assert.equal(turnView(supersededTurn).move.ack, "shown");
  const deferredView = turnView(deferredTurn);
  assert.deepEqual(deferredView.stateAfter.pendingMove, {
    id: move.id,
    pressureId: "pressure:1",
    deliveries: 1,
  });
  assert.equal(JSON.stringify(deferredView).includes(move.text), false);
});

// Prompt cut protection for moves and carried consequences.

function campaignDoc() {
  return {
    schemaVersion: 2,
    id: "tavola:campaign:00000000-0000-4000-8000-000000000001",
    title: "Flooded City",
    premise: "A river city floods.",
    tone: "mystery",
    writingDirections: "",
    playerName: "Mira",
    playerDescription: "",
    contentSetting: "",
    contentLimits: "",
    narratorConnectionId: "conn-1",
    seed: SEED,
    rulesVersion: 1,
    lifecycle: "ready",
    savePoints: [],
    createdAt: NOW,
    updatedAt: NOW,
  };
}

test("prompt fitting never cuts the delivered move, carried consequences, action, or resolving check", () => {
  const snapshot = snapshotOf({
    storyPoint: 4,
    pressures: [basePressure({ cadence: 10 })],
    carriedEvents: [
      {
        kind: "pressure_triggered",
        pressureId: "pressure:1",
        consequence: "TRIGGERED_CONSEQUENCE_TEXT",
        storyPoint: 2,
        ref: checkIdFor(2, RNG_KEY),
      },
      {
        kind: "move_offscreen",
        pressureId: "pressure:1",
        text: "OFFSCREEN_MOVE_TEXT",
        storyPoint: 3,
        ref: moveIdFor(3, "pressure:1"),
      },
    ],
  });
  const move = pendingMoveFor("pressure:1", 4, 0, "DELIVERED_MOVE_TEXT");
  const input = {
    campaign: campaignDoc(),
    snapshot,
    pathRecaps: Array.from({ length: 8 }, (_, index) => ({
      storyPoint: index + 1,
      recap: `HUGE_RECAP_${index}_` + "r".repeat(500),
    })),
    recentTurns: Array.from({ length: 3 }, (_, index) => ({
      storyPoint: index + 2,
      action: { kind: "say", text: `Recent action ${index}.` },
      beats: [{ kind: "narration", text: `RECENT_TURN_${index}_` + "b".repeat(300) }],
    })),
    action: { kind: "say", text: "CURRENT_ACTION_TEXT" },
    carriedEvents: snapshot.carriedEvents,
    move,
  };
  const baseline = buildActMessages({
    ...input,
    pathRecaps: [],
    recentTurns: [],
  });
  const baselineLength = baseline.reduce((total, message) => total + message.content.length, 0);
  const fitted = fitActMessages(input, baselineLength);
  assert.equal(fitted.ok, true, JSON.stringify(fitted));
  if (!fitted.ok) return;
  assert.ok(fitted.cut.recapsDropped > 0);
  assert.ok(fitted.cut.recentTurnsDropped > 0);
  const user = fitted.messages[2].content;
  assert.equal(fitted.messages[0].content, baseline[0].content);
  assert.equal(fitted.messages[1].content, baseline[1].content);
  assert.ok(user.includes("CURRENT_ACTION_TEXT"));
  assert.ok(user.includes(`Move id: ${move.id}`));
  assert.ok(user.includes("DELIVERED_MOVE_TEXT"));
  assert.ok(user.includes(`"moveId": "${move.id}"`));
  assert.ok(user.includes("TRIGGERED_CONSEQUENCE_TEXT"));
  assert.ok(user.includes("OFFSCREEN_MOVE_TEXT"));
  assert.equal(user.includes("This is delivery 2 of 2"), false);
  const deliveryTwoPrompt = buildActMessages({
    ...input,
    pathRecaps: [],
    recentTurns: [],
    move: { ...move, deliveries: 1 },
  });
  assert.ok(
    deliveryTwoPrompt[2].content.includes(
      "This is delivery 2 of 2. If you do not show or change it now, it happens offscreen.",
    ),
  );

  const rollInput = {
    ...input,
    action: undefined,
    roll: {
      checkId: checkIdFor(2, RNG_KEY),
      offer: checkOffer({ pressureId: undefined }),
      result: { dice: [1, 1], total: 2, band: "miss" },
    },
  };
  const rollBaseline = buildActMessages({ ...rollInput, pathRecaps: [], recentTurns: [] });
  const rollLength = rollBaseline.reduce((total, message) => total + message.content.length, 0);
  const rollFitted = fitActMessages(rollInput, rollLength);
  assert.equal(rollFitted.ok, true, JSON.stringify(rollFitted));
  if (rollFitted.ok) {
    const rollUser = rollFitted.messages[2].content;
    assert.ok(rollUser.includes("Resolving check (established facts; do not change them):"));
    assert.ok(rollUser.includes("Revealed dice: 1, 1. Total: 2. Band: Miss."));
    assert.ok(rollUser.includes(`Move id: ${move.id}`));
    assert.ok(rollUser.includes("DELIVERED_MOVE_TEXT"));
    assert.ok(rollUser.includes("TRIGGERED_CONSEQUENCE_TEXT"));
  }
  assert.ok(TURN_MOVE_OUTCOMES.includes("offscreen"));
  assert.ok(TURN_MOVE_OUTCOMES.includes("superseded"));
  assert.ok(rulesForVersion(1).moveDeliveriesBeforeOffscreen === 2);
});
