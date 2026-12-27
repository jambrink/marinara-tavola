import test from "node:test";
import assert from "node:assert/strict";
import { SAVE_VERSION } from "../src/core/save-version.ts";
import { sha256 } from "./hash.mjs";
import { openingOutcome, actOutcome } from "./core-helpers.mjs";
import { cloneWorldPlan } from "../src/core/arcs.ts";
import { pressureFromDraft } from "../src/core/plan.ts";
import { canonicalJsonLength } from "../src/core/canonical.ts";
import {
  fitSnapshotToBudget,
  pruneStorySnapshot,
  removeUnreferencedClosedFacts,
} from "../src/core/budget.ts";
import { RULES } from "../src/core/rules.ts";
import {
  createEmptyWorldSnapshot,
  isFinalStoryChapter,
  isSceneScopedFact,
  storyChapterOf,
  storyEnded,
  validateWorldSnapshot,
} from "../src/core/world.ts";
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
  const snapshot = createEmptyWorldSnapshot({ rngKey: RNG, storyPoint: 1, rulesVersion: SAVE_VERSION });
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
    rulesVersion: SAVE_VERSION,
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
    rulesVersion: SAVE_VERSION,
  });
  assert.equal(missing.ok, true, "a bad location falls back to Location not recorded");
  assert.equal(missing.snapshot.scene.location, "Location not recorded");

  const noScene = openingOutcome({
    raw: records({ scene: { location: "   ", present: [] } }),
    probeId: "req-open",
    rngKey: RNG,
    parent: emptySnapshot(),
    storyPoint: 1,
    rulesVersion: SAVE_VERSION,
  });
  assert.equal(noScene.ok, true);
  assert.equal(noScene.snapshot.scene.location, "Location not recorded");
});

test("opening Plan creates 0 to 1 pressure with cadence 4 and code-owned clocks and moves", () => {
  const plan = {
    mode: "opening",
    salvageSummary: "Plan salvage: 1 extra pressure dropped.",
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
  };
  const outcome = openingOutcome({
    raw: records(),
    probeId: "req-open",
    rngKey: RNG,
    parent: emptySnapshot(),
    storyPoint: 1,
    rulesVersion: SAVE_VERSION,
    plan,
  });
  assert.equal(outcome.ok, true, JSON.stringify(outcome));
  assert.deepEqual(
    outcome.snapshot.pressures.map((pressure) => ({
      id: pressure.id,
      cadence: pressure.cadence,
      status: pressure.status,
      clock: pressure.clock,
      lastMoveStoryPoint: pressure.lastMoveStoryPoint,
      nudgedStoryPoint: pressure.nudgedStoryPoint,
      recordsDormantAct: pressure.recordsDormantAct,
      moves: pressure.moves,
    })),
    [
      {
        id: "pressure:1",
        cadence: 4,
        status: "active",
        clock: { segments: 4, filled: 0 },
        lastMoveStoryPoint: 1,
        nudgedStoryPoint: null,
        recordsDormantAct: null,
        moves: ["Close one gate.", "Close two gates.", "Close three gates.", "Close all gates."],
      },
    ],
  );
  assert.equal(outcome.snapshot.counters.thread, 1);
  assert.equal(outcome.snapshot.plan.threads[0].id, "thread:1");
  assert.equal(outcome.snapshot.plan.threads[0].pushes, 0);
  assert.equal(outcome.snapshot.plan.threads[0].inPlay, false);
  assert.ok(outcome.notices.some((notice) => notice.code === "plan_salvaged" && notice.path === "plan"));
  assert.equal(outcome.operations.pressures[0].op, "create");
  assert.equal(outcome.operations.pressures[0].status, "active");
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
    rulesVersion: SAVE_VERSION,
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
    rulesVersion: SAVE_VERSION,
    seed: "0123456789abcdef0123456789abcdef",
    sha256,
  });
  assert.equal(act.ok, true, JSON.stringify(act));
  assert.equal(act.snapshot.npcs[0].name, "Odile");
  assert.equal(act.snapshot.npcs[0].knownToPlayer, true);
});

test("scene-scoped fact classification accepts only valid NPC or quest links for clues", () => {
  const context = {
    npcs: [{ id: "npc:1" }],
    quests: [{ id: "quest:1" }],
  };
  assert.equal(isSceneScopedFact({ kind: "scene" }, context), true);
  assert.equal(isSceneScopedFact({ kind: "clue" }, context), true);
  assert.equal(isSceneScopedFact({ kind: "clue", aboutId: "player" }, context), true);
  assert.equal(isSceneScopedFact({ kind: "clue", aboutId: "npc:99" }, context), true);
  assert.equal(isSceneScopedFact({ kind: "clue", aboutId: "quest:99" }, context), true);
  assert.equal(isSceneScopedFact({ kind: "clue", aboutId: "pressure:1" }, context), true);
  assert.equal(isSceneScopedFact({ kind: "clue", aboutId: "fact:1" }, context), true);
  assert.equal(isSceneScopedFact({ kind: "clue", aboutId: "npc:1" }, context), false);
  assert.equal(isSceneScopedFact({ kind: "clue", aboutId: "quest:1" }, context), false);
  assert.equal(isSceneScopedFact({ kind: "debt", aboutId: "npc:99" }, context), false);
});

test(`world snapshot schema requires knownToPlayer and records schema ${SAVE_VERSION}`, () => {
  const snap = emptySnapshot();
  assert.equal(validateWorldSnapshot(snap).ok, true);
  const bad = structuredClone(snap);
  delete bad.npcs;
  bad.npcs = [{ id: "npc:1", name: "X", status: "active" }];
  bad.counters.npc = 1;
  assert.equal(validateWorldSnapshot(bad).ok, false);
  for (const schemaVersion of [1, SAVE_VERSION - 1]) {
    assert.equal(validateWorldSnapshot({ ...snap, schemaVersion }).ok, false, `schema ${schemaVersion}`);
  }
  for (const rulesVersion of [1, SAVE_VERSION - 1]) {
    assert.equal(validateWorldSnapshot({ ...snap, rulesVersion }).ok, false, `rules ${rulesVersion}`);
  }
  const marked = structuredClone(snap);
  marked.storyPoint = 2;
  marked.plan.hook = "Hook";
  marked.plan.opening = "Opening";
  marked.plan.actCount = 1;
  marked.counters.pressure = 1;
  marked.pressures = [
    {
      ...pressureFromDraft(
        {
          name: "Lock Guild",
          goal: "Seal the river.",
          sign: "Chains rattle.",
          consequence: "Flood.",
          moves: ["One.", "Two.", "Three.", "Four."],
        },
        { id: "pressure:1", storyPoint: 1 },
      ),
      status: "dormant",
      recordsDormantAct: 1,
    },
  ];
  assert.equal(validateWorldSnapshot(marked).ok, true);
  marked.pressures[0].recordsDormantAct = 2;
  const future = validateWorldSnapshot(marked);
  assert.equal(future.ok, false);
  assert.ok(
    future.errors.some(
      (entry) =>
        entry.path === "pressures[0].recordsDormantAct" && entry.code === "pressure.recordsDormantAct",
    ),
    JSON.stringify(future.errors),
  );
});

test("raw campaign reads classify current, older, newer, and invalid without migration", () => {
  const current = {
    schemaVersion: SAVE_VERSION,
    id: "tavola:campaign:00000000-0000-4000-8000-000000000001",
    title: "Flooded City",
    premise: "A river city floods.",
    tone: "hopeful mystery",
    writingDirections: "",
    playerName: "Mira",
    playerDescription: "A ferry pilot.",
    contentBoundaries: "",
    recordsConnectionId: null,
    planConnectionId: null,
    speakerConnectionId: null,
    openingPlan: "",
    storeRawModelOutput: true,
    traits: null,
    narratorConnectionId: "conn-1",
    seed: RNG,
    rulesVersion: SAVE_VERSION,
    lifecycle: "ready",
    savePoints: [],
    chapterSavePointSkips: [],
    pitchHistory: [],
    playerOwner: null,
    npcLinks: {},
    imageConnectionId: null,
    artDirection: "",
    art: { assets: [], assignments: [] },
    createdAt: NOW,
    updatedAt: NOW,
  };
  assert.equal(readCampaign(current).ok, true);
  assert.equal(readCampaign({ ...current, schemaVersion: SAVE_VERSION - 1 }).kind, "older");
  assert.equal(readCampaign({ ...current, schemaVersion: SAVE_VERSION + 1 }).kind, "newer");
  assert.equal(readCampaign({ ...current, title: "" }).kind, "invalid");
});

test(`Turn and Progress schema ${SAVE_VERSION} validate a correction and its node`, () => {
  const snapshot = emptySnapshot();
  snapshot.storyPoint = 2;
  snapshot.plan = {
    hook: "Main hook",
    opening: "Opening scene",
    threads: [],
    idleActs: 1,
    actCount: 1,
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
  const request = {
    kind: "correction",
    parentRequestId: "req-open",
    expectedHeadRequestId: "req-open",
    regenerateTargetRequestId: null,
    edits: [{ kind: "npc", id: "npc:1", changes: { name: "Odile" } }],
  };
  const turn = {
    schemaVersion: SAVE_VERSION,
    id: "tavola:turn:00000000-0000-4000-8000-000000000002",
    campaignId: "tavola:campaign:00000000-0000-4000-8000-000000000001",
    parentId: "tavola:turn:00000000-0000-4000-8000-000000000001",
    kind: "correction",
    requestId: "req-corr",
    requestHash: "a".repeat(64),
    request,
    storyPoint: 2,
    rulesVersion: SAVE_VERSION,
    response: { prose: "", recap: "Recap.", suggestions: [] },
    roll: null,
    backOff: null,
    move: null,
    operations: { npcs: [], quests: [], facts: [], pressures: [], threads: { advanced: [], closed: [] } },
    notices: [],
    model: null,
    records: null,
    checkDecision: null,
    planCall: null,
    push: null,
    direction: null,
    chapterEnd: null,
    chapterCard: null,
    chapterReplanCopy: null,
    timing: { requestedAt: NOW, startedAt: null, proseReadyAt: null },
    stateAfter: snapshot,
    createdAt: NOW,
  };
  assert.equal(validateTurnDocument(turn).ok, true);
  const progress = {
    schemaVersion: SAVE_VERSION,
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
        schemaVersion: SAVE_VERSION,
        rulesVersion: SAVE_VERSION,
        offeredCheckId: null,
        revealedCheckId: null,
        chapterEnd: null,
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
        schemaVersion: SAVE_VERSION,
        rulesVersion: SAVE_VERSION,
        offeredCheckId: null,
        revealedCheckId: null,
        chapterEnd: null,
      },
    ],
    inflight: null,
    interrupted: [],
    turnLost: null,
    turnAnnotations: [],
    lines: [],
    activeLineId: null,
  };
  assert.equal(validateProgressDocument(progress).ok, true);
});

test("world snapshot validates planOutputExhaustedAct and cloneWorldPlan keeps it", () => {
  const snapshot = emptySnapshot();
  snapshot.plan.hook = "Hook";
  snapshot.plan.opening = "Opening";
  snapshot.plan.actCount = 3;
  assert.equal(snapshot.plan.planOutputExhaustedAct, null);
  snapshot.plan.planOutputExhaustedAct = 3;
  const validated = validateWorldSnapshot(snapshot);
  assert.equal(validated.ok, true, JSON.stringify(validated.errors));
  assert.equal(validated.value.plan.planOutputExhaustedAct, 3);
  assert.equal(cloneWorldPlan(validated.value.plan).planOutputExhaustedAct, 3);

  for (const bad of [-1, 4, 1.5, "1", undefined]) {
    const invalid = structuredClone(snapshot);
    if (bad === undefined) delete invalid.plan.planOutputExhaustedAct;
    else invalid.plan.planOutputExhaustedAct = bad;
    const result = validateWorldSnapshot(invalid);
    assert.equal(result.ok, false, `rejects ${String(bad)}`);
    assert.ok(result.errors.some((entry) => entry.path.startsWith("plan.planOutputExhaustedAct")));
  }
});

test("world snapshot threads require addedAct from zero to the plan act count", () => {
  const snapshot = emptySnapshot();
  snapshot.plan.hook = "Hook";
  snapshot.plan.opening = "Opening";
  snapshot.plan.actCount = 1;
  snapshot.counters.thread = 1;
  snapshot.plan.threads = [
    {
      id: "thread:1",
      title: "Main",
      objective: "Objective",
      lead: "Lead",
      secret: "Secret",
      turn: "Turn",
      conclusion: "Conclusion",
      stage: "open",
      stageAct: 0,
      lastPushAct: 0,
      conclusionDeliveredAct: 0,
      lastProgressStoryPoint: 0,
      lastProgressAct: 0,
      addedAct: 0,
      pushes: 0,
      inPlay: false,
    },
  ];
  assert.equal(validateWorldSnapshot(snapshot).ok, true);
  const missing = structuredClone(snapshot);
  delete missing.plan.threads[0].addedAct;
  const missingResult = validateWorldSnapshot(missing);
  assert.equal(missingResult.ok, false);
  assert.ok(
    missingResult.errors.some(
      (entry) => entry.path === "plan.threads[0].addedAct" && entry.code === "thread.addedAct",
    ),
    JSON.stringify(missingResult.errors),
  );
  const negative = structuredClone(snapshot);
  negative.plan.threads[0].addedAct = -1;
  const negativeResult = validateWorldSnapshot(negative);
  assert.equal(negativeResult.ok, false);
  assert.ok(
    negativeResult.errors.some(
      (entry) => entry.path === "plan.threads[0].addedAct" && entry.code === "thread.addedAct",
    ),
    JSON.stringify(negativeResult.errors),
  );
  const future = structuredClone(snapshot);
  future.plan.threads[0].addedAct = 2;
  const futureResult = validateWorldSnapshot(future);
  assert.equal(futureResult.ok, false);
  assert.ok(
    futureResult.errors.some(
      (entry) => entry.path === "plan.threads[0].addedAct" && entry.code === "thread.addedAct",
    ),
    JSON.stringify(futureResult.errors),
  );
});

test("world snapshot time is required, validated, and survives budget cloning", () => {
  const snapshot = createEmptyWorldSnapshot({
    rngKey: RNG,
    storyPoint: 1,
    rulesVersion: SAVE_VERSION,
    location: "River dock",
    time: { day: 3, part: "evening" },
  });
  assert.equal(validateWorldSnapshot(snapshot).ok, true);
  const missing = structuredClone(snapshot);
  delete missing.time;
  const missingResult = validateWorldSnapshot(missing);
  assert.equal(missingResult.ok, false);
  assert.ok(missingResult.errors.some((entry) => entry.path === "time"));
  for (const bad of [
    { day: 0, part: "morning" },
    { day: 10000, part: "morning" },
    { day: 1, part: "noon" },
    { day: 1, part: "morning", extra: true },
  ]) {
    const candidate = structuredClone(snapshot);
    candidate.time = bad;
    assert.equal(validateWorldSnapshot(candidate).ok, false, JSON.stringify(bad));
  }
  const trimmable = structuredClone(snapshot);
  trimmable.facts = [
    {
      id: "fact:1",
      text: "A closed scene fact with text to trim. ".repeat(5),
      kind: "scene",
      status: "closed",
      due: null,
      dueShownStoryPoint: null,
    },
  ];
  trimmable.counters.fact = 1;
  const initialLength = canonicalJsonLength(trimmable);
  const fitted = fitSnapshotToBudget(trimmable, initialLength - 1);
  assert.equal(fitted.ok, true, JSON.stringify(fitted));
  assert.equal(fitted.trimmed, true);
  assert.deepEqual(fitted.snapshot.time, { day: 3, part: "evening" });
});

test("world snapshot requires due and dueShownStoryPoint on every fact and quest", () => {
  const snapshot = createEmptyWorldSnapshot({
    rngKey: RNG,
    storyPoint: 1,
    rulesVersion: SAVE_VERSION,
    location: "River dock",
  });
  snapshot.counters.fact = 1;
  snapshot.facts = [
    {
      id: "fact:1",
      text: "A promise.",
      kind: "promise",
      status: "active",
      due: { day: 3, part: "evening" },
      dueShownStoryPoint: null,
    },
  ];
  snapshot.counters.quest = 1;
  snapshot.quests = [
    {
      id: "quest:1",
      title: "A debt.",
      kind: "side",
      status: "active",
      objective: "Pay it.",
      involvedIds: [],
      due: { day: 2, part: "morning" },
      dueShownStoryPoint: null,
    },
  ];
  assert.equal(validateWorldSnapshot(snapshot).ok, true);

  const missingFactDue = structuredClone(snapshot);
  delete missingFactDue.facts[0].due;
  const missingFactDueResult = validateWorldSnapshot(missingFactDue);
  assert.equal(missingFactDueResult.ok, false);
  assert.ok(
    missingFactDueResult.errors.some((entry) => entry.code === "fact.due.required"),
    JSON.stringify(missingFactDueResult.errors),
  );

  const missingFactShown = structuredClone(snapshot);
  delete missingFactShown.facts[0].dueShownStoryPoint;
  const missingFactShownResult = validateWorldSnapshot(missingFactShown);
  assert.equal(missingFactShownResult.ok, false);
  assert.ok(
    missingFactShownResult.errors.some((entry) => entry.code === "fact.dueShownStoryPoint.required"),
    JSON.stringify(missingFactShownResult.errors),
  );

  const missingQuestDue = structuredClone(snapshot);
  delete missingQuestDue.quests[0].due;
  const missingQuestDueResult = validateWorldSnapshot(missingQuestDue);
  assert.equal(missingQuestDueResult.ok, false);
  assert.ok(
    missingQuestDueResult.errors.some((entry) => entry.code === "quest.due.required"),
    JSON.stringify(missingQuestDueResult.errors),
  );

  const missingQuestShown = structuredClone(snapshot);
  delete missingQuestShown.quests[0].dueShownStoryPoint;
  const missingQuestShownResult = validateWorldSnapshot(missingQuestShown);
  assert.equal(missingQuestShownResult.ok, false);
  assert.ok(
    missingQuestShownResult.errors.some((entry) => entry.code === "quest.dueShownStoryPoint.required"),
    JSON.stringify(missingQuestShownResult.errors),
  );

  for (const badDue of [
    { day: 0, part: "morning" },
    { day: 10000, part: "morning" },
    { day: 1, part: "noon" },
    "tomorrow",
  ]) {
    const bad = structuredClone(snapshot);
    bad.facts[0].due = badDue;
    assert.equal(validateWorldSnapshot(bad).ok, false, JSON.stringify(badDue));
  }
  const badShown = structuredClone(snapshot);
  badShown.quests[0].dueShownStoryPoint = 2;
  assert.equal(validateWorldSnapshot(badShown).ok, false);
});

test("world snapshot knows bounds accept 8 items of 120 code points and refuse 9 items or a 121-code-point item", () => {
  const snapshot = emptySnapshot();
  snapshot.counters.npc = 1;
  const baseNpc = { id: "npc:1", name: "Mara", knownToPlayer: true, status: "active" };
  const valid = structuredClone(snapshot);
  valid.npcs = [{ ...baseNpc, knows: Array.from({ length: 8 }, (_, index) => `${index}`.padEnd(120, "k")) }];
  const validResult = validateWorldSnapshot(valid);
  assert.equal(validResult.ok, true, JSON.stringify(validResult.errors));
  assert.equal(validResult.value.npcs[0].knows.length, 8);

  const astral = structuredClone(snapshot);
  const astralEmoji = String.fromCodePoint(0x1f600);
  astral.npcs = [{ ...baseNpc, knows: [astralEmoji.repeat(120)] }];
  const astralResult = validateWorldSnapshot(astral);
  assert.equal(astralResult.ok, true, "120 code points count astral characters once");
  assert.equal(astralResult.value.npcs[0].knows[0], astralEmoji.repeat(120));

  const nine = structuredClone(snapshot);
  nine.npcs = [{ ...baseNpc, knows: ["1", "2", "3", "4", "5", "6", "7", "8", "9"] }];
  const nineResult = validateWorldSnapshot(nine);
  assert.equal(nineResult.ok, false);
  assert.ok(nineResult.errors.some((entry) => entry.code === "npc.knows.cap"));

  const long = structuredClone(snapshot);
  long.npcs = [{ ...baseNpc, knows: ["x".repeat(121)] }];
  const longResult = validateWorldSnapshot(long);
  assert.equal(longResult.ok, false);
  assert.ok(longResult.errors.some((entry) => entry.code === "npc.knows.item"));

  const tooMany = structuredClone(snapshot);
  tooMany.counters.npc = RULES.caps.npcs + 1;
  tooMany.npcs = Array.from({ length: RULES.caps.npcs + 1 }, (_, index) => ({
    id: `npc:${index + 1}`,
    name: `Person ${index + 1}`,
    knownToPlayer: true,
    status: "active",
  }));
  const capResult = validateWorldSnapshot(tooMany);
  assert.equal(capResult.ok, false);
  assert.ok(capResult.errors.some((entry) => entry.code === "npcs.cap"));
});

test("a synthetic two-story snapshot with 70 NPCs, 8 knows items of 40 chars, 120 active facts, and one more story of closed facts fits the 160,000-character budget after Story Plan stub removal", () => {
  // Fixture sizes: 70 NPCs with average base fields of 700 to 750 characters
  // and 8 knows items of 40 characters each, 3 full threads with a full cast of
  // 3 entries each (60-character names and 200-character reasons), 12 quests,
  // 12 pressures, 120 active facts of 140 characters, and one extra story's
  // growth: 400 unreferenced closed-fact stubs plus 15 referenced closed facts.
  // Stubbing closed facts alone does not fit the 160,000-character budget;
  // Story Plan stub removal drops the unreferenced stubs and then it fits.
  assert.equal(RULES.caps.npcs, 70, "80 NPCs at these knows sizes do not fit the 160,000 budget");
  const itemLen = 40;
  const baseNpc = (id) => ({
    id: `npc:${id}`,
    name: `Person ${String(id).padStart(3, "0")} name`,
    knownToPlayer: true,
    role: "r".repeat(40),
    summary: "s".repeat(190),
    appearance: "a".repeat(140),
    speech: "p".repeat(64),
    want: "w".repeat(72),
    nextAction: "n".repeat(64),
    status: "active",
  });
  const baseLength = canonicalJsonLength(baseNpc(1));
  assert.ok(baseLength >= 700 && baseLength <= 750, `average NPC field size ${baseLength}`);
  const snapshot = createEmptyWorldSnapshot({
    rngKey: RNG,
    storyPoint: 195,
    rulesVersion: SAVE_VERSION,
    location: "The old customs house on the flooded quay",
    time: { day: 12, part: "evening" },
  });
  const activeFacts = 120;
  const unreferencedClosedFacts = 400;
  const referencedClosedFacts = 15;
  const closedFacts = unreferencedClosedFacts + referencedClosedFacts;
  snapshot.counters = {
    npc: RULES.caps.npcs,
    quest: 12,
    pressure: 12,
    fact: activeFacts + closedFacts,
    thread: 3,
  };
  snapshot.plan = {
    hook: "H".repeat(300),
    opening: "O".repeat(300),
    threads: [1, 2, 3].map((n) => ({
      id: `thread:${n}`,
      title: "T".repeat(70),
      objective: "O".repeat(280),
      lead: "L".repeat(280),
      contact: "C".repeat(60),
      secret: "S".repeat(380),
      turn: "U".repeat(280),
      conclusion: "N".repeat(280),
      cast: Array.from({ length: 3 }, (_, castIndex) => ({
        name: `C${n}${castIndex}`.padEnd(60, "x"),
        reason: `R${n}${castIndex}`.padEnd(200, "y"),
      })),
      stage: "open",
      stageAct: 0,
      lastPushAct: 0,
      conclusionDeliveredAct: 0,
      lastProgressStoryPoint: 0,
      lastProgressAct: 0,
      addedAct: 0,
      pushes: 0,
      inPlay: n === 1,
    })),
    idleActs: 1,
    actCount: 90,
    lastReplanAttemptStoryPoint: null,
    planOutputExhaustedAct: null,
    chapter: 2,
    chapterStartAct: 45,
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
  snapshot.npcs = Array.from({ length: RULES.caps.npcs }, (_, index) => ({
    ...baseNpc(index + 1),
    knows: Array.from({ length: 8 }, (_, knowsIndex) => `${knowsIndex}`.padEnd(itemLen, "k")),
  }));
  snapshot.quests = Array.from({ length: 12 }, (_, index) => ({
    id: `quest:${index + 1}`,
    title: `Quest title ${index + 1}`.padEnd(60, "q"),
    kind: index === 0 ? "main" : "side",
    status: index < 4 ? "offered" : "active",
    objective: "Q".repeat(200),
    stakes: "K".repeat(100),
    giverId: `npc:${(index % RULES.caps.npcs) + 1}`,
    involvedIds: [`npc:${(index % RULES.caps.npcs) + 1}`],
    ...(index < 4 ? { threadId: `thread:${(index % 3) + 1}` } : {}),
    due: null,
    dueShownStoryPoint: null,
  }));
  snapshot.pressures = Array.from({ length: 12 }, (_, index) => ({
    id: `pressure:${index + 1}`,
    name: `Pressure ${index + 1}`.padEnd(60, "p"),
    goal: "G".repeat(200),
    sign: "I".repeat(200),
    consequence: "C".repeat(300),
    status: "active",
    clock: { segments: 4, filled: 1 },
    cadence: 4,
    lastMoveStoryPoint: 12,
    nudgedStoryPoint: null,
    moves: ["M".repeat(200), "M".repeat(200), "M".repeat(200), "M".repeat(200)],
    triggerShown: false,
    recordsDormantAct: null,
  }));
  const facts = [];
  for (let index = 1; index <= activeFacts; index += 1) {
    // The first ten active facts reference closed facts kept across stories.
    const structuredFactRef =
      index <= 10 ? `fact:${activeFacts + unreferencedClosedFacts + index}` : undefined;
    facts.push({
      id: `fact:${index}`,
      text: "A".repeat(140),
      kind: index % 5 === 0 ? "clue" : index % 3 === 0 ? "promise" : "scene",
      ...(structuredFactRef !== undefined
        ? { aboutId: structuredFactRef }
        : index % 5 === 0
          ? { aboutId: `quest:${(index % 6) + 1}` }
          : {}),
      status: "active",
      due: null,
      dueShownStoryPoint: null,
    });
  }
  for (let index = 1; index <= unreferencedClosedFacts; index += 1) {
    facts.push({
      id: `fact:${activeFacts + index}`,
      text: "F".repeat(150),
      kind: "scene",
      status: "closed",
      due: null,
      dueShownStoryPoint: null,
    });
  }
  for (let index = 1; index <= referencedClosedFacts; index += 1) {
    const id = `fact:${activeFacts + unreferencedClosedFacts + index}`;
    facts.push({
      id,
      text: "R".repeat(150),
      kind: "clue",
      status: "closed",
      due: null,
      dueShownStoryPoint: null,
    });
  }
  // Five more closed facts stay referenced by exact fact:N tokens in quest text.
  for (let index = 0; index < 5; index += 1) {
    const quest = snapshot.quests[index];
    quest.title = `${quest.title} [fact:${activeFacts + unreferencedClosedFacts + 11 + index}]`;
  }
  snapshot.facts = facts;
  snapshot.scene = {
    location: "The old customs house on the flooded quay",
    presentIds: ["player", "npc:1", "npc:2", "npc:3"],
  };
  assert.ok(canonicalJsonLength(snapshot) > 160000, "the fixture starts over budget");
  const fittedBefore = fitSnapshotToBudget(snapshot);
  assert.equal(fittedBefore.ok, false, JSON.stringify(fittedBefore));
  assert.equal(fittedBefore.code, "snapshot_over_budget");
  const pruned = removeUnreferencedClosedFacts(snapshot);
  assert.equal(pruned.facts.length, activeFacts + referencedClosedFacts);
  assert.equal(snapshot.facts.length, activeFacts + closedFacts, "the parent snapshot stays unchanged");
  const fitted = fitSnapshotToBudget(pruned);
  assert.equal(fitted.ok, true, JSON.stringify(fitted));
  assert.ok(fitted.length <= 160000);
  assert.equal(fitted.snapshot.facts.length, activeFacts + referencedClosedFacts);
});

test("Story Plan stub removal drops unreferenced closed facts and keeps referenced ones", () => {
  const snapshot = createEmptyWorldSnapshot({
    rngKey: RNG,
    storyPoint: 50,
    rulesVersion: SAVE_VERSION,
  });
  snapshot.counters = { npc: 1, quest: 1, pressure: 0, fact: 12, thread: 0 };
  snapshot.npcs = [{ id: "npc:1", name: "Mara", knownToPlayer: true, status: "active" }];
  snapshot.quests = [
    {
      id: "quest:1",
      title: "Remember [fact:3].",
      kind: "side",
      status: "active",
      objective: "Hold the line.",
      involvedIds: [],
      due: null,
      dueShownStoryPoint: null,
    },
  ];
  snapshot.facts = [
    {
      id: "fact:1",
      text: "Unreferenced old fact.",
      kind: "scene",
      status: "closed",
      due: null,
      dueShownStoryPoint: null,
    },
    {
      id: "fact:2",
      text: "Kept by a structured link.",
      kind: "clue",
      status: "closed",
      due: null,
      dueShownStoryPoint: null,
    },
    {
      id: "fact:3",
      text: "Kept by quest text.",
      kind: "clue",
      status: "closed",
      due: null,
      dueShownStoryPoint: null,
    },
    {
      id: "fact:4",
      text: "Closed fact about a kept fact.",
      kind: "clue",
      aboutId: "fact:2",
      status: "closed",
      due: null,
      dueShownStoryPoint: null,
    },
    {
      id: "fact:5",
      text: "Closed fact about a removed fact.",
      kind: "clue",
      aboutId: "fact:1",
      status: "closed",
      due: null,
      dueShownStoryPoint: null,
    },
    {
      id: "fact:6",
      text: "Kept by active fact text.",
      kind: "clue",
      status: "closed",
      due: null,
      dueShownStoryPoint: null,
    },
    {
      id: "fact:7",
      text: "Unreferenced closed chain.",
      kind: "clue",
      aboutId: "fact:2",
      status: "closed",
      due: null,
      dueShownStoryPoint: null,
    },
    {
      id: "fact:8",
      text: "Active promise.",
      kind: "promise",
      status: "active",
      due: null,
      dueShownStoryPoint: null,
    },
    {
      id: "fact:9",
      text: "Active note about a past fact.",
      kind: "promise",
      aboutId: "fact:2",
      status: "active",
      due: null,
      dueShownStoryPoint: null,
    },
    {
      id: "fact:10",
      text: "Active note with a token [fact:6].",
      kind: "promise",
      status: "active",
      due: null,
      dueShownStoryPoint: null,
    },
    {
      id: "fact:11",
      text: "Active clue with a self token [fact:11].",
      kind: "clue",
      status: "active",
      due: null,
      dueShownStoryPoint: null,
    },
    {
      id: "fact:12",
      text: "Closed fact about an unkept fact.",
      kind: "clue",
      aboutId: "fact:7",
      status: "closed",
      due: null,
      dueShownStoryPoint: null,
    },
  ];
  snapshot.scene = { location: "Dock", presentIds: ["player"] };
  const pruned = removeUnreferencedClosedFacts(snapshot);
  assert.deepEqual(
    pruned.facts.map((fact) => fact.id),
    ["fact:2", "fact:3", "fact:6", "fact:8", "fact:9", "fact:10", "fact:11"],
  );
  assert.deepEqual(pruned.counters, snapshot.counters);
  assert.equal(snapshot.facts.length, 12);
  // A closed fact referenced by another removed fact does not keep it alive.
  assert.equal(
    pruned.facts.some((fact) => fact.id === "fact:7"),
    false,
  );
});

test("Story Plan pressure removal keeps cited resolved pressures and drops causeLog-only resolved ones with their entries", () => {
  const snapshot = createEmptyWorldSnapshot({
    rngKey: RNG,
    storyPoint: 50,
    rulesVersion: SAVE_VERSION,
  });
  snapshot.counters = { npc: 1, quest: 1, pressure: 8, fact: 1, thread: 1 };
  const pressureRecord = (id, status) => ({
    id,
    name: "Pressure",
    goal: "Goal",
    sign: "Sign",
    consequence: "Consequence",
    status,
    clock: { segments: 4, filled: status === "triggered" ? 4 : 1 },
    cadence: 4,
    lastMoveStoryPoint: 1,
    nudgedStoryPoint: null,
    moves: ["One.", "Two.", "Three.", "Four."],
    triggerShown: false,
    recordsDormantAct: null,
  });
  const causeEntry = (pressureId, storyPoint) => ({
    storyPoint,
    pressureId,
    ref: `move:${storyPoint}:${pressureId}`,
    cause: "move_shown",
    filled: 1,
    segments: 4,
  });
  snapshot.pressures = [
    pressureRecord("pressure:1", "resolved"),
    pressureRecord("pressure:2", "resolved"),
    pressureRecord("pressure:3", "resolved"),
    pressureRecord("pressure:4", "resolved"),
    pressureRecord("pressure:5", "resolved"),
    pressureRecord("pressure:6", "active"),
    pressureRecord("pressure:7", "dormant"),
    pressureRecord("pressure:8", "resolved"),
  ];
  snapshot.plan = {
    ...snapshot.plan,
    actCount: 1,
    threads: [
      {
        id: "thread:1",
        title: "Watch [pressure:5]",
        objective: "O",
        lead: "L",
        secret: "S",
        turn: "T",
        conclusion: "C",
        stage: "open",
        stageAct: 0,
        lastPushAct: 0,
        conclusionDeliveredAct: 0,
        lastProgressStoryPoint: 0,
        lastProgressAct: 0,
        addedAct: 0,
        pushes: 0,
        inPlay: false,
      },
    ],
  };
  snapshot.facts = [
    {
      id: "fact:1",
      text: "An old note.",
      kind: "clue",
      aboutId: "pressure:3",
      status: "active",
      due: null,
      dueShownStoryPoint: null,
    },
  ];
  snapshot.carriedEvents = [
    {
      kind: "pressure_triggered",
      pressureId: "pressure:2",
      consequence: "The harbor floods.",
      storyPoint: 50,
      ref: "move:50:pressure:2",
    },
  ];
  snapshot.pendingMove = {
    id: "move:50:pressure:4",
    pressureId: "pressure:4",
    text: "The tide rises.",
    selectedStoryPoint: 50,
    deliveries: 1,
  };
  snapshot.causeLog = [
    causeEntry("pressure:6", 49),
    causeEntry("pressure:1", 48),
    causeEntry("pressure:2", 47),
    causeEntry("pressure:8", 46),
    causeEntry("pressure:8", 45),
  ];
  snapshot.scene = { location: "Dock", presentIds: ["player"] };
  const pruned = pruneStorySnapshot(snapshot);
  assert.deepEqual(
    pruned.pressures.map((entry) => entry.id),
    ["pressure:2", "pressure:3", "pressure:4", "pressure:5", "pressure:6", "pressure:7"],
    "referenced resolved pressures and live ones stay; causeLog-only resolved ones go",
  );
  assert.deepEqual(
    pruned.causeLog.map((entry) => ({ pressureId: entry.pressureId, storyPoint: entry.storyPoint })),
    [
      { pressureId: "pressure:6", storyPoint: 49 },
      { pressureId: "pressure:2", storyPoint: 47 },
    ],
    "removed pressures take their causeLog entries and other entries keep their order",
  );
  assert.deepEqual(pruned.counters, snapshot.counters);
  assert.equal(snapshot.pressures.length, 8, "the parent snapshot stays unchanged");
  assert.equal(snapshot.causeLog.length, 5, "the parent causeLog stays unchanged");
});

test("world snapshot validation enforces thread cast bounds and existing NPC links", () => {
  const base = createEmptyWorldSnapshot({ rngKey: RNG, storyPoint: 2, rulesVersion: SAVE_VERSION });
  base.counters = { npc: 1, quest: 0, pressure: 0, fact: 0, thread: 1 };
  base.npcs = [{ id: "npc:1", name: "Mara", knownToPlayer: true, status: "active" }];
  base.plan = {
    ...base.plan,
    hook: "Hook",
    opening: "Opening",
    actCount: 1,
    threads: [
      {
        id: "thread:1",
        title: "T",
        objective: "O",
        lead: "L",
        secret: "S",
        turn: "T",
        conclusion: "C",
        cast: [{ name: "Mara", reason: "At the dock", npcId: "npc:1" }],
        stage: "open",
        stageAct: 0,
        lastPushAct: 0,
        conclusionDeliveredAct: 0,
        lastProgressStoryPoint: 0,
        lastProgressAct: 0,
        addedAct: 0,
        pushes: 0,
        inPlay: false,
      },
    ],
  };
  base.scene = { location: "Dock", presentIds: ["player"] };
  assert.equal(validateWorldSnapshot(base).ok, true);

  const cases = [
    ["four entries", Array.from({ length: 4 }, () => ({ name: "Mara", reason: "At the dock" }))],
    ["61-character name", [{ name: "x".repeat(61), reason: "At the dock" }]],
    ["201-character reason", [{ name: "Mara", reason: "y".repeat(201) }]],
    ["unknown npcId", [{ name: "Mara", reason: "At the dock", npcId: "npc:9" }]],
    ["blank name", [{ name: "   ", reason: "At the dock" }]],
  ];
  for (const [name, cast] of cases) {
    const candidate = structuredClone(base);
    candidate.plan.threads[0].cast = cast;
    const result = validateWorldSnapshot(candidate);
    assert.equal(result.ok, false, name);
  }
});

test("story chapter math derives from the global chapter and the story start", () => {
  const running = { chapter: 3, storyStartChapter: 1, storyChapters: 3, mainVacant: false };
  assert.equal(storyChapterOf(running), 3);
  assert.equal(isFinalStoryChapter(running), true);
  assert.equal(storyEnded(running), false);
  assert.equal(storyEnded({ ...running, mainVacant: true }), false);
  const ended = { chapter: 4, storyStartChapter: 1, storyChapters: 3, mainVacant: true };
  assert.equal(storyEnded(ended), true);
  assert.equal(storyChapterOf(ended), 4);
  assert.equal(storyChapterOf({ chapter: 5, storyStartChapter: 4 }), 2);
  assert.equal(isFinalStoryChapter({ chapter: 5, storyStartChapter: 4, storyChapters: 3 }), false);
  assert.equal(storyEnded({ ...ended, mainVacant: false }), false);
});

test("snapshot plan requires story, storyStartChapter, and storyChapters", () => {
  const base = emptySnapshot();
  assert.equal(base.plan.story, 1);
  assert.equal(base.plan.storyStartChapter, 1);
  assert.equal(base.plan.storyChapters, 3);
  assert.equal(validateWorldSnapshot(base).ok, true);
  for (const key of ["story", "storyStartChapter", "storyChapters"]) {
    const missing = structuredClone(base);
    delete missing.plan[key];
    const result = validateWorldSnapshot(missing);
    assert.equal(result.ok, false, key);
    assert.ok(
      result.errors.some((entry) => entry.path === `plan.${key}`),
      key,
    );
  }
  const cases = [
    ["story", 0],
    ["storyStartChapter", 2],
    ["storyStartChapter", 1.5],
    ["storyChapters", 1],
    ["storyChapters", 5],
  ];
  for (const [key, value] of cases) {
    const candidate = structuredClone(base);
    candidate.plan[key] = value;
    const result = validateWorldSnapshot(candidate);
    assert.equal(result.ok, false, `${key} ${value}`);
    assert.ok(
      result.errors.some((entry) => entry.path === `plan.${key}`),
      `${key} ${value}`,
    );
  }
});

function progressNodeAt(index, parentId, kind) {
  const turnId = `tavola:turn:00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
  return {
    turnId,
    parentId,
    kind,
    requestId: `req-${String(index).padStart(12, "0")}`,
    requestHash: "a".repeat(64),
    versionKey: RNG,
    storyPoint: index,
    recap: "Recap.",
    createdAt: NOW,
    schemaVersion: SAVE_VERSION,
    rulesVersion: SAVE_VERSION,
    offeredCheckId: null,
    revealedCheckId: null,
    chapterEnd: null,
  };
}

function progressDocWith(nodes, headTurnId) {
  return {
    schemaVersion: SAVE_VERSION,
    campaignId: "tavola:campaign:00000000-0000-4000-8000-000000000001",
    headTurnId,
    nodes,
    inflight: null,
    interrupted: [],
    turnLost: null,
    turnAnnotations: [],
    lines: [],
    activeLineId: null,
  };
}

test("progress validation rejects parent cycles and accepts deep acyclic chains", () => {
  const turnId = (index) => `tavola:turn:00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
  const opening = progressNodeAt(1, null, "opening");
  const act2 = progressNodeAt(2, turnId(1), "act");
  const act3 = progressNodeAt(3, turnId(2), "act");

  // A valid chain and a branching forest with a shared ancestor both pass.
  assert.equal(validateProgressDocument(progressDocWith([opening, act2, act3], turnId(3))).ok, true);
  const branch = progressNodeAt(4, turnId(1), "act");
  assert.equal(validateProgressDocument(progressDocWith([opening, act2, branch], turnId(4))).ok, true);

  // A self-parent cycle is rejected with the cycle issue.
  const self = progressNodeAt(2, turnId(2), "act");
  const selfResult = validateProgressDocument(progressDocWith([opening, self], turnId(2)));
  assert.equal(selfResult.ok, false);
  assert.ok(selfResult.errors.some((entry) => entry.code === "parentId.cycle"));

  // A two-node cycle is rejected.
  const cycleA = progressNodeAt(2, turnId(3), "act");
  const cycleB = progressNodeAt(3, turnId(2), "act");
  const cycleResult = validateProgressDocument(progressDocWith([opening, cycleA, cycleB], turnId(2)));
  assert.equal(cycleResult.ok, false);
  assert.ok(cycleResult.errors.some((entry) => entry.code === "parentId.cycle"));

  // An unknown parent still reports its own error.
  const unknown = progressNodeAt(2, turnId(99), "act");
  const unknownResult = validateProgressDocument(progressDocWith([opening, unknown], turnId(2)));
  assert.equal(unknownResult.ok, false);
  assert.ok(unknownResult.errors.some((entry) => entry.code === "parentId.unknown"));

  // A deep chain passes and a deep cycle is rejected without recursion.
  const depth = 10000;
  const chain = [progressNodeAt(1, null, "opening")];
  for (let index = 2; index <= depth; index += 1) {
    chain.push(progressNodeAt(index, turnId(index - 1), "act"));
  }
  assert.equal(validateProgressDocument(progressDocWith(chain, turnId(depth))).ok, true);
  const deepCycle = chain.slice();
  deepCycle[1] = progressNodeAt(2, turnId(depth), "act");
  const deepResult = validateProgressDocument(progressDocWith(deepCycle, turnId(depth)));
  assert.equal(deepResult.ok, false);
  assert.ok(deepResult.errors.some((entry) => entry.code === "parentId.cycle"));
});

test("progress validation requires turnAnnotations and enforces its shared structural rules", () => {
  const turnId = (index) => `tavola:turn:00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
  const opening = progressNodeAt(1, null, "opening");
  const act2 = progressNodeAt(2, turnId(1), "act");
  const base = () => progressDocWith([opening, act2], turnId(2));
  const feedbackOf = (overrides = {}) => ({
    rating: "up",
    note: null,
    feedbackRevision: 1,
    ...overrides,
  });

  // A missing or non-array collection is invalid and is never defaulted.
  const missing = base();
  delete missing.turnAnnotations;
  const missingResult = validateProgressDocument(missing);
  assert.equal(missingResult.ok, false);
  assert.ok(missingResult.errors.some((entry) => entry.code === "turnAnnotations.type"));
  assert.equal(validateProgressDocument({ ...base(), turnAnnotations: null }).ok, false);
  assert.equal(validateProgressDocument({ ...base(), turnAnnotations: {} }).ok, false);

  // A valid collection with both parts round-trips through deep-parsed copies.
  const note = "Line one.\nLine two \u{1F31F}";
  const feedback = { rating: "down", note, feedbackRevision: 3 };
  const speaker = {
    status: "ready",
    quotes: [
      { q: 1, speaker: "npc:1", origin: "model" },
      { q: 2, speaker: "you", origin: "player" },
    ],
    failureCode: null,
    updatedAt: NOW,
  };
  const validResult = validateProgressDocument({
    ...base(),
    turnAnnotations: [
      { turnId: turnId(1), feedback },
      { turnId: turnId(2), speaker },
    ],
  });
  assert.equal(validResult.ok, true, JSON.stringify(validResult.errors));
  assert.deepEqual(validResult.value.turnAnnotations, [
    { turnId: turnId(1), feedback },
    { turnId: turnId(2), speaker },
  ]);
  assert.notEqual(validResult.value.turnAnnotations[0].feedback, feedback);
  assert.notEqual(validResult.value.turnAnnotations[1].speaker.quotes, speaker.quotes);
  assert.notEqual(validResult.value.turnAnnotations[1].speaker.quotes[0], speaker.quotes[0]);

  // A stored feedback object with both values null is invalid.
  const bothNullResult = validateProgressDocument({
    ...base(),
    turnAnnotations: [{ turnId: turnId(1), feedback: { rating: null, note: null, feedbackRevision: 1 } }],
  });
  assert.equal(bothNullResult.ok, false);
  assert.ok(bothNullResult.errors.some((entry) => entry.code === "feedback.empty"));

  // Blank and over-limit notes are rejected without truncation.
  assert.equal(
    validateProgressDocument({
      ...base(),
      turnAnnotations: [{ turnId: turnId(1), feedback: feedbackOf({ note: "   " }) }],
    }).ok,
    false,
  );
  assert.equal(
    validateProgressDocument({
      ...base(),
      turnAnnotations: [{ turnId: turnId(1), feedback: feedbackOf({ note: "x".repeat(501) }) }],
    }).ok,
    false,
  );
  // 500 astral code points pass the code-point check but consume 1,000 UTF-16
  // units of the shared canonical bound. The two units are intentional.
  const astralNote = "\u{1F31F}".repeat(500);
  assert.equal(astralNote.length, 1000);
  assert.equal(
    validateProgressDocument({
      ...base(),
      turnAnnotations: [{ turnId: turnId(1), feedback: feedbackOf({ note: astralNote }) }],
    }).ok,
    true,
  );

  // Duplicate ids, a record with neither part, and more records than nodes fail.
  const duplicateResult = validateProgressDocument({
    ...base(),
    turnAnnotations: [
      { turnId: turnId(1), feedback: feedbackOf() },
      { turnId: turnId(1), feedback: feedbackOf({ rating: "down" }) },
    ],
  });
  assert.equal(duplicateResult.ok, false);
  assert.ok(duplicateResult.errors.some((entry) => entry.code === "turnId.duplicate"));
  assert.equal(validateProgressDocument({ ...base(), turnAnnotations: [{ turnId: turnId(1) }] }).ok, false);
  const tooManyResult = validateProgressDocument({
    ...base(),
    turnAnnotations: [
      { turnId: turnId(1), feedback: feedbackOf() },
      { turnId: turnId(2), feedback: feedbackOf() },
      { turnId: turnId(3), feedback: feedbackOf() },
    ],
  });
  assert.equal(tooManyResult.ok, false);
  assert.ok(tooManyResult.errors.some((entry) => entry.code === "turnAnnotations.too_many"));

  // Speaker structural rules: status and failure-code pairing, quote order,
  // canonical tokens, and origins. Turn-aware coverage checks are not here.
  const speakerOf = (overrides = {}) => ({
    status: "ready",
    quotes: [{ q: 1, speaker: "you", origin: "model" }],
    failureCode: null,
    updatedAt: NOW,
    ...overrides,
  });
  const withSpeaker = (speakerValue) =>
    validateProgressDocument({
      ...base(),
      turnAnnotations: [{ turnId: turnId(1), speaker: speakerValue }],
    });
  assert.equal(withSpeaker(speakerOf({ status: "failed", failureCode: "invalid_response" })).ok, false);
  assert.equal(withSpeaker(speakerOf({ quotes: [] })).ok, false);
  assert.equal(
    withSpeaker(
      speakerOf({
        status: "failed",
        quotes: [{ q: 1, speaker: "you", origin: "model" }],
        failureCode: "invalid_response",
      }),
    ).ok,
    false,
  );
  assert.equal(withSpeaker(speakerOf({ failureCode: "invalid_response" })).ok, false);
  const badOrderResult = withSpeaker(
    speakerOf({
      quotes: [
        { q: 2, speaker: "you", origin: "model" },
        { q: 1, speaker: "npc:1", origin: "player" },
      ],
    }),
  );
  assert.equal(badOrderResult.ok, false);
  assert.ok(badOrderResult.errors.some((entry) => entry.code === "q.order"));
  assert.equal(withSpeaker(speakerOf({ quotes: [{ q: 1, speaker: "npc:1x", origin: "model" }] })).ok, false);
  assert.equal(withSpeaker(speakerOf({ quotes: [{ q: 1, speaker: "you", origin: "system" }] })).ok, false);
  assert.equal(withSpeaker(speakerOf({ updatedAt: "not a date" })).ok, false);
  assert.equal(
    withSpeaker({ status: "failed", quotes: [], failureCode: "prompt_capacity", updatedAt: NOW }).ok,
    true,
  );

  // The shared canonical bound rejects an over-large collection and accepts
  // one just under it. The count rule still caps records at nodes.length.
  const chainOf = (count) => {
    const nodes = [progressNodeAt(1, null, "opening")];
    for (let index = 2; index <= count; index += 1) {
      nodes.push(progressNodeAt(index, turnId(index - 1), "act"));
    }
    return nodes;
  };
  const annotationsFor = (nodes) =>
    nodes.map((node) => ({
      turnId: node.turnId,
      feedback: feedbackOf({ note: "z".repeat(500) }),
    }));
  const underNodes = chainOf(400);
  const underAnnotations = annotationsFor(underNodes);
  assert.ok(canonicalJsonLength(underAnnotations) <= 262144);
  assert.equal(
    validateProgressDocument({
      ...progressDocWith(underNodes, turnId(400)),
      turnAnnotations: underAnnotations,
    }).ok,
    true,
  );
  const overNodes = chainOf(500);
  const overAnnotations = annotationsFor(overNodes);
  assert.ok(canonicalJsonLength(overAnnotations) > 262144);
  const overResult = validateProgressDocument({
    ...progressDocWith(overNodes, turnId(500)),
    turnAnnotations: overAnnotations,
  });
  assert.equal(overResult.ok, false);
  assert.ok(overResult.errors.some((entry) => entry.code === "turnAnnotations.too_large"));
});
