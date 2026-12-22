import test from "node:test";
import assert from "node:assert/strict";
import { SAVE_VERSION } from "../src/core/save-version.ts";
import { createHash } from "node:crypto";
import { buildNarratorMessages } from "../src/core/prompt.ts";
import { skipAncestor } from "../src/core/history.ts";
import { openingOutcome, actOutcome } from "./core-helpers.mjs";
import {
  applyStoredMoveOutcome,
  deliveredMoveForTurn,
  moveIdFor,
  processMoveResolution,
} from "../src/core/moves.ts";
import { RULES } from "../src/core/rules.ts";
import { createEmptyWorldSnapshot } from "../src/core/world.ts";

const SEED = "0123456789abcdef0123456789abcdef";
const RNG = "aaaaaaaaaaaa1111bbbbbbbbbbbb2222";
const NEXT_RNG = "cccccccccccc3333dddddddddddd4444";
const sha256 = (value) => createHash("sha256").update(value).digest("hex");

function records(overrides = {}) {
  return {
    recap: "The rain keeps falling.",
    usedComplication: false,
    scene: { location: "Dock", present: [] },
    npcs: [],
    quests: [],
    facts: [],
    pressures: [],
    suggestions: [],
    ...overrides,
  };
}

function pressure(overrides = {}) {
  return {
    id: "pressure:1",
    name: "Lock Guild",
    goal: "Keep the gates closed.",
    sign: "Lanterns move.",
    consequence: "The lower district floods.",
    status: "active",
    clock: { segments: 4, filled: 0 },
    cadence: 4,
    lastMoveStoryPoint: 1,
    nudgedStoryPoint: null,
    moves: ["Send a patrol.", "Close a gate.", "Seal the bridge.", "Flood the district."],
    triggerShown: false,
    recordsDormantAct: null,
    ...overrides,
  };
}

function snapshot(overrides = {}) {
  const base = createEmptyWorldSnapshot({
    rngKey: overrides.rngKey ?? RNG,
    storyPoint: overrides.storyPoint ?? 4,
    rulesVersion: SAVE_VERSION,
  });
  base.counters.pressure = 1;
  base.plan = {
    hook: "The locks stay shut.",
    opening: "Start at the dock.",
    threads: [],
    idleActs: 0,
    actCount: 0,
    lastReplanAttemptStoryPoint: null,
    planOutputExhaustedAct: null,
    chapter: 1,
    chapterStartAct: 0,
    story: 1,
    storyStartChapter: 1,
    storyChapters: 3,
    mainVacant: false,
    pendingChapterEnd: null,
    closeHow: null,
    closingDirectionAct: 0,
    finaleIdleActs: 0,
    mainConclusionDue: false,
  };
  base.pressures = overrides.pressures ?? [pressure()];
  base.scene = { location: "Dock", presentIds: [] };
  return {
    ...base,
    ...overrides,
  };
}

function evaluateAct(parent, raw = records(), options = {}) {
  return actOutcome({
    raw,
    probeId: options.probeId ?? "req-act",
    rngKey: options.rngKey ?? NEXT_RNG,
    parent,
    ...(options.storyPoint !== undefined ? { storyPoint: options.storyPoint } : {}),
    rulesVersion: SAVE_VERSION,
    seed: SEED,
    sha256,
    ...(options.skipFrom !== undefined ? { skipFrom: options.skipFrom } : {}),
    ...(options.moveHold !== undefined ? { moveHold: options.moveHold } : {}),
    ...(options.regeneration !== undefined ? { regeneration: options.regeneration } : {}),
  });
}

test("Rules selection skip covers Roll, Back off, a Roll ancestor, a shown ancestor move, and an ancestor push", () => {
  const parent = snapshot();
  const eligible = deliveredMoveForTurn({
    parent,
    storyPoint: 5,
    rulesVersion: SAVE_VERSION,
    rules: RULES,
    seed: SEED,
    sha256,
    turnKind: "act",
    skipFrom: { kind: "act", moveShown: false },
  });
  assert.equal(eligible.ok, true);
  assert.equal(eligible.move?.id, moveIdFor(5, "pressure:1"));
  for (const caseInput of [
    { turnKind: "roll", skipFrom: null },
    { turnKind: "back_off", skipFrom: null },
    { turnKind: "act", skipFrom: { kind: "roll", moveShown: false } },
    { turnKind: "act", skipFrom: { kind: "act", moveShown: true } },
    { turnKind: "act", skipFrom: { kind: "act", moveShown: false, pushDelivered: true } },
  ]) {
    const skipped = deliveredMoveForTurn({
      parent,
      storyPoint: 5,
      rulesVersion: SAVE_VERSION,
      rules: RULES,
      seed: SEED,
      sha256,
      ...caseInput,
    });
    assert.equal(skipped.ok, true);
    assert.equal(skipped.move, null);
    assert.equal(skipped.selected, false);
  }
  const nodes = [
    { turnId: "t1", parentId: null, kind: "opening" },
    { turnId: "t2", parentId: "t1", kind: "roll" },
    { turnId: "t3", parentId: "t2", kind: "correction" },
  ];
  assert.equal(skipAncestor(nodes, "t3")?.turnId, "t2");
  const skippedAcrossCorrection = deliveredMoveForTurn({
    parent,
    storyPoint: 5,
    rulesVersion: SAVE_VERSION,
    rules: RULES,
    seed: SEED,
    sha256,
    turnKind: "act",
    skipFrom: { kind: skipAncestor(nodes, "t3").kind, moveShown: false },
  });
  assert.equal(skippedAcrossCorrection.move, null);
});

test("a pending move gets its second offer even on a Roll Turn", () => {
  const pendingMove = {
    id: moveIdFor(4, "pressure:1"),
    pressureId: "pressure:1",
    text: "Send a patrol.",
    selectedStoryPoint: 4,
    deliveries: 1,
  };
  const parent = snapshot({ pendingMove });
  const result = deliveredMoveForTurn({
    parent,
    storyPoint: 5,
    rulesVersion: SAVE_VERSION,
    rules: RULES,
    seed: SEED,
    sha256,
    turnKind: "roll",
    skipFrom: null,
  });
  assert.equal(result.ok, true);
  assert.equal(result.move?.id, pendingMove.id);
  assert.equal(result.selected, false);
});

test("moveHold selects no move and delivers no pending move, and the reducer carries the pending move", () => {
  const pendingMove = {
    id: moveIdFor(4, "pressure:1"),
    pressureId: "pressure:1",
    text: "Send a patrol.",
    selectedStoryPoint: 4,
    deliveries: 1,
  };
  const eligibleParent = snapshot();
  const heldSelection = deliveredMoveForTurn({
    parent: eligibleParent,
    storyPoint: 5,
    rulesVersion: SAVE_VERSION,
    rules: RULES,
    seed: SEED,
    sha256,
    turnKind: "act",
    skipFrom: null,
    moveHold: true,
  });
  assert.deepEqual(heldSelection, { ok: true, move: null, selected: false });
  const unheldSelection = deliveredMoveForTurn({
    parent: eligibleParent,
    storyPoint: 5,
    rulesVersion: SAVE_VERSION,
    rules: RULES,
    seed: SEED,
    sha256,
    turnKind: "act",
    skipFrom: null,
    moveHold: false,
  });
  assert.equal(unheldSelection.ok, true);
  assert.equal(unheldSelection.selected, true);
  assert.notEqual(unheldSelection.move, null);

  const pendingParent = snapshot({ storyPoint: 5, pendingMove });
  const heldPending = deliveredMoveForTurn({
    parent: pendingParent,
    storyPoint: 6,
    rulesVersion: SAVE_VERSION,
    rules: RULES,
    seed: SEED,
    sha256,
    turnKind: "act",
    skipFrom: null,
    moveHold: true,
  });
  assert.deepEqual(heldPending, { ok: true, move: null, selected: false });
  const heldAct = evaluateAct(pendingParent, records({ usedComplication: false }), {
    moveHold: true,
  });
  assert.equal(heldAct.ok, true, JSON.stringify(heldAct));
  assert.equal(heldAct.move, null, "held act delivers no move");
  assert.deepEqual(heldAct.snapshot.pendingMove, pendingMove, "pending move is carried unchanged");
  const unheldAct = evaluateAct(pendingParent, records({ usedComplication: false }), {
    moveHold: false,
  });
  assert.equal(unheldAct.ok, true, JSON.stringify(unheldAct));
  assert.equal(unheldAct.move?.outcome, "offscreen", "the next unheld act delivers the pending move");
  assert.equal(unheldAct.snapshot.pendingMove, null);

  const heldSelectionAct = evaluateAct(eligibleParent, records({ usedComplication: false }), {
    moveHold: true,
  });
  assert.equal(heldSelectionAct.ok, true, JSON.stringify(heldSelectionAct));
  assert.equal(heldSelectionAct.move, null, "held act selects no new move");
  assert.equal(heldSelectionAct.snapshot.pendingMove, null);
});

test("regenerating a held act carries the parent pending move unchanged", () => {
  const pendingMove = {
    id: moveIdFor(4, "pressure:1"),
    pressureId: "pressure:1",
    text: "Send a patrol.",
    selectedStoryPoint: 4,
    deliveries: 1,
  };
  const parent = snapshot({ storyPoint: 5, pendingMove });
  const regenerated = evaluateAct(parent, records({ usedComplication: false }), {
    regeneration: { storedMove: null },
  });
  assert.equal(regenerated.ok, true, JSON.stringify(regenerated));
  assert.equal(regenerated.move, null, "the held regeneration stores no move");
  assert.deepEqual(regenerated.snapshot.pendingMove, pendingMove);
  assert.notEqual(regenerated.snapshot.pendingMove, parent.pendingMove, "the carried move is a clone");

  const withoutPending = evaluateAct(snapshot({ storyPoint: 5 }), records({ usedComplication: false }), {
    regeneration: { storedMove: null },
  });
  assert.equal(withoutPending.ok, true, JSON.stringify(withoutPending));
  assert.equal(withoutPending.move, null);
  assert.equal(withoutPending.snapshot.pendingMove, null);
});

test("usedComplication drives shown, deferred, and offscreen outcomes with clocks and carried events", () => {
  const parent = snapshot();
  const shown = evaluateAct(parent, records({ usedComplication: true }));
  assert.equal(shown.ok, true, JSON.stringify(shown));
  assert.equal(shown.move?.outcome, "shown");
  assert.equal(shown.snapshot.pressures[0].clock.filled, 1);
  assert.equal(shown.snapshot.pendingMove, null);

  const first = evaluateAct(parent, records({ usedComplication: false }));
  assert.equal(first.ok, true, JSON.stringify(first));
  assert.equal(first.move?.outcome, "deferred");
  assert.equal(first.move?.delivery, 1);
  assert.equal(first.move?.text, "Send a patrol.");
  assert.equal(first.snapshot.pressures[0].clock.filled, 0);
  assert.equal(first.snapshot.pendingMove?.deliveries, 1);

  const secondParent = snapshot({
    storyPoint: 5,
    pendingMove: {
      id: moveIdFor(4, "pressure:1"),
      pressureId: "pressure:1",
      text: "Send a patrol.",
      selectedStoryPoint: 4,
      deliveries: 1,
    },
  });
  const second = evaluateAct(secondParent, records({ usedComplication: false }));
  assert.equal(second.ok, true, JSON.stringify(second));
  assert.equal(second.move?.outcome, "offscreen");
  assert.equal(second.snapshot.pressures[0].clock.filled, 1);
  assert.equal(second.snapshot.pendingMove, null);
  assert.ok(second.snapshot.causeLog.some((entry) => entry.cause === "move_offscreen"));
  assert.ok(second.snapshot.carriedEvents.some((event) => event.kind === "move_offscreen"));
});

test("a Records failure (usedComplication false) counts as a decline", () => {
  const parent = snapshot({
    storyPoint: 5,
    pendingMove: {
      id: moveIdFor(4, "pressure:1"),
      pressureId: "pressure:1",
      text: "Send a patrol.",
      selectedStoryPoint: 4,
      deliveries: 1,
    },
  });
  const emptyFailure = evaluateAct(parent, records({ usedComplication: false }));
  assert.equal(emptyFailure.ok, true);
  assert.equal(emptyFailure.move?.outcome, "offscreen");
  assert.equal(emptyFailure.snapshot.pendingMove, null);
});

test("carried offscreen facts appear in the next GM notes and clear after that Turn", () => {
  const parent = snapshot({
    carriedEvents: [
      {
        kind: "move_offscreen",
        pressureId: "pressure:1",
        text: "The patrol marches at dawn.",
        storyPoint: 4,
        ref: moveIdFor(4, "pressure:1"),
      },
    ],
  });
  const prompt = buildNarratorMessages({
    campaign: {
      title: "Flooded City",
      premise: "A river city floods.",
      tone: "hopeful mystery",
      writingDirections: "",
      playerName: "Mira",
      playerDescription: "A ferry pilot.",
      contentBoundaries: "",
      openingPlan: "",
    },
    snapshot: parent,
    opening: false,
    recentTurns: [],
    action: { kind: "do", text: "Listen." },
  });
  const text = prompt.map((message) => message.content).join("\n");
  assert.match(text, /This happened offscreen and is established: The patrol marches at dawn\./);
  assert.match(text, /Reveal it or its effects when it fits the scene; do not force it in\./);
  const after = evaluateAct(parent, records());
  assert.equal(after.ok, true);
  assert.deepEqual(after.snapshot.carriedEvents, []);
  const nextPrompt = buildNarratorMessages({
    campaign: {
      title: "Flooded City",
      premise: "A river city floods.",
      tone: "hopeful mystery",
      writingDirections: "",
      playerName: "Mira",
      playerDescription: "A ferry pilot.",
      contentBoundaries: "",
      openingPlan: "",
    },
    snapshot: after.snapshot,
    opening: false,
    recentTurns: [],
    action: { kind: "do", text: "Listen again." },
  });
  assert.equal(
    nextPrompt
      .map((message) => message.content)
      .join("\n")
      .includes("The patrol marches at dawn."),
    false,
  );
});

test("processMoveResolution and stored regeneration outcomes stay deterministic", () => {
  const state = {
    pressures: [pressure({ lastMoveStoryPoint: 1 })],
    carriedEvents: [],
    causeLog: [],
    pendingMove: null,
  };
  const delivered = {
    id: moveIdFor(5, "pressure:1"),
    pressureId: "pressure:1",
    text: "Send a patrol.",
    selectedStoryPoint: 5,
    deliveries: 0,
  };
  const deferred = processMoveResolution({
    state,
    delivered,
    ack: { moveId: delivered.id, outcome: "deferred" },
    storyPoint: 5,
    rules: RULES,
  });
  assert.equal(deferred?.outcome, "deferred");
  assert.equal(state.pendingMove?.deliveries, 1);
  const offscreen = processMoveResolution({
    state,
    delivered: state.pendingMove,
    ack: { moveId: delivered.id, outcome: "deferred" },
    storyPoint: 6,
    rules: RULES,
  });
  assert.equal(offscreen?.outcome, "offscreen");
  assert.ok(state.carriedEvents.some((event) => event.kind === "move_offscreen"));

  const regenState = {
    pressures: [pressure()],
    carriedEvents: [],
    causeLog: [],
    pendingMove: null,
  };
  const stored = {
    id: moveIdFor(5, "pressure:1"),
    pressureId: "pressure:1",
    text: "Send a patrol.",
    delivery: 1,
    outcome: "shown",
    ack: "shown",
  };
  const copied = applyStoredMoveOutcome({
    state: regenState,
    stored,
    storyPoint: 6,
    selectedStoryPoint: 5,
    rules: RULES,
  });
  assert.equal(copied.outcome, "shown");
  assert.equal(regenState.pressures[0].clock.filled, 1);
  assert.equal(regenState.pendingMove, null);
});
