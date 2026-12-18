import test from "node:test";
import assert from "node:assert/strict";
import {
  deriveReplanEligibility,
  isPushTurnEligible,
  isReplanGapSkip,
  openingPlanFromDraft,
  parsePlanResponse,
  parseReplanResponse,
  pressureFromDraft,
  protectedThreadIdsForColdReplan,
  selectPushThread,
  narratorVisiblePlanThreads,
} from "../src/core/plan.ts";
import {
  confirmGuidedSetup,
  parseGuidedProposal,
  parsePitchResponse,
  renderPitch,
  validateGuidedAnswers,
} from "../src/core/setup.ts";
import { RULES } from "../src/core/rules.ts";
import { canonicalJson } from "../src/core/canonical.ts";

const PITCH = "A flooded river city where the locks stay shut while the tide rises.";

function thread(overrides = {}) {
  return {
    title: "Open the river",
    objective: "Find who closed the locks.",
    lead: "The lock keeper's ledger.",
    contact: "The ferryman",
    secret: "The guild chair holds the only key.",
    ...overrides,
  };
}

function pressure(overrides = {}) {
  return {
    name: "Lock Guild",
    goal: "Seal the river",
    sign: "Chains rattle",
    consequence: "The lower district floods.",
    moves: ["Close one gate.", "Close two gates.", "Close three gates.", "Close all gates."],
    ...overrides,
  };
}

test("Plan salvage keeps the first raw thread as main and never promotes a later thread", () => {
  const badMain = parsePlanResponse(
    {
      hook: "Hook",
      opening: "Opening",
      threads: [{ title: "", objective: "Objective", lead: "Lead", secret: "Secret" }, thread()],
      pressures: [],
    },
    { pitch: PITCH },
  );
  assert.equal(badMain.ok, false);
  assert.ok(badMain.errors.some((entry) => entry.path === "threads[0]"));

  const salvaged = parsePlanResponse(
    {
      hook: "  ",
      opening: "You stand at the river dock.",
      threads: [
        thread({ title: "Main".repeat(40) }),
        { title: "Broken side", objective: 3, lead: "Lead", secret: "Secret" },
        thread({ title: "Side one" }),
        thread({ title: "Side two" }),
        thread({ title: "Side three" }),
      ],
      pressures: [
        pressure({ moves: ["one", "two", "three"] }),
        pressure({ name: "First valid" }),
        pressure({ name: "Second valid" }),
      ],
    },
    { pitch: PITCH },
  );
  assert.equal(salvaged.ok, true);
  assert.equal(salvaged.draft.threads.length, 3);
  assert.equal(salvaged.draft.threads[0].title, "Main".repeat(40).slice(0, 120));
  assert.deepEqual(
    salvaged.draft.threads.slice(1).map((entry) => entry.title),
    ["Side one", "Side two"],
  );
  assert.equal(salvaged.draft.pressures.length, 1);
  assert.equal(salvaged.draft.pressures[0].name, "First valid");
  assert.equal(salvaged.draft.hook, salvaged.draft.threads[0].objective);
  assert.equal(salvaged.draft.opening, "You stand at the river dock.");
  assert.match(salvaged.salvageSummary, /Plan salvage:/);
  assert.ok(salvaged.salvageSummary.length <= 300);

  for (const opening of ["", "   ", undefined, 3]) {
    const emptyOpening = parsePlanResponse(
      { hook: "Hook", opening, threads: [thread()], pressures: [] },
      { pitch: PITCH },
    );
    assert.equal(emptyOpening.ok, false, JSON.stringify(opening));
    assert.ok(
      emptyOpening.errors.some((entry) => entry.path === "opening" && entry.code === "plan.opening_required"),
      JSON.stringify(opening),
    );
  }
});

test("Plan salvage trims long model text at a word boundary and hard-cuts one token", () => {
  const longWords = `${"word ".repeat(300)}tail`;
  const longToken = "x".repeat(500);
  const result = parsePlanResponse(
    {
      hook: `  ${longWords}  `,
      opening: "Opening",
      threads: [{ ...thread(), title: longToken }],
      pressures: [pressure({ moves: ["a", "b", "c", longToken] })],
    },
    { pitch: PITCH },
  );
  assert.equal(result.ok, true);
  assert.ok(result.draft.hook.length <= 400);
  assert.equal(result.draft.hook.endsWith("tail"), false);
  assert.equal(result.draft.threads[0].title.length, 120);
  assert.equal(result.draft.threads[0].title, "x".repeat(120));
  assert.equal(result.draft.pressures[0].moves[3], "x".repeat(300));
});

test("opening Plan assigns monotonic thread ids and code-owned pressure data", () => {
  const parsed = parsePlanResponse(
    {
      hook: "Hidden truth",
      opening: "Start at the dock.",
      threads: [thread(), thread({ title: "Side A" }), thread({ title: "Side B" })],
      pressures: [pressure()],
    },
    { pitch: PITCH },
  );
  assert.equal(parsed.ok, true);
  const built = openingPlanFromDraft(parsed.draft, 4);
  assert.deepEqual(
    built.plan.threads.map((entry) => ({
      id: entry.id,
      progress: entry.lastProgressStoryPoint,
      act: entry.lastProgressAct,
      pushes: entry.pushes,
      inPlay: entry.inPlay,
    })),
    [
      { id: "thread:4", progress: 0, act: 0, pushes: 0, inPlay: false },
      { id: "thread:5", progress: 0, act: 0, pushes: 0, inPlay: false },
      { id: "thread:6", progress: 0, act: 0, pushes: 0, inPlay: false },
    ],
  );
  assert.equal(built.nextThreadCounter, 6);
  const worldPressure = pressureFromDraft(parsed.draft.pressures[0], {
    id: "pressure:1",
    storyPoint: 1,
    rules: RULES,
  });
  assert.deepEqual(worldPressure, {
    id: "pressure:1",
    name: "Lock Guild",
    goal: "Seal the river",
    sign: "Chains rattle",
    consequence: "The lower district floods.",
    status: "active",
    clock: { segments: 4, filled: 0 },
    cadence: 4,
    lastMoveStoryPoint: 1,
    nudgedStoryPoint: null,
    moves: ["Close one gate.", "Close two gates.", "Close three gates.", "Close all gates."],
  });
});

test("Replan eligibility derives from empty and cold threads only", () => {
  const basePlan = openingPlanFromDraft(
    {
      hook: "Hook",
      opening: "Opening",
      threads: [thread(), thread({ title: "Side" })],
      pressures: [],
    },
    1,
  ).plan;
  assert.deepEqual(deriveReplanEligibility({ ...basePlan, threads: [] }), {
    eligible: true,
    trigger: "no_thread",
  });
  assert.deepEqual(deriveReplanEligibility(basePlan), { eligible: false, trigger: null });
  const coldPlan = {
    ...basePlan,
    threads: [basePlan.threads[0], { ...basePlan.threads[1], pushes: 2 }],
  };
  assert.deepEqual(deriveReplanEligibility(coldPlan), { eligible: true, trigger: "cold" });
  assert.equal(isReplanGapSkip(10, 12), true);
  assert.equal(isReplanGapSkip(10, 13), false);
  assert.equal(isReplanGapSkip(null, 13), false);
});

test("Replan keeps and revises existing ids, preserves omitted optional text, initializes new threads, and closes unlisted threads", () => {
  const parent = {
    hook: "Hook",
    opening: "Opening",
    threads: [
      {
        id: "thread:1",
        title: "Main",
        objective: "Objective",
        lead: "Lead",
        contact: "Contact",
        secret: "Secret",
        lastProgressStoryPoint: 5,
        lastProgressAct: 2,
        pushes: 1,
        inPlay: true,
      },
      {
        id: "thread:2",
        title: "Side",
        objective: "Objective 2",
        lead: "Lead 2",
        secret: "Secret 2",
        lastProgressStoryPoint: 0,
        lastProgressAct: 0,
        pushes: 2,
        inPlay: false,
      },
    ],
    idleActs: 2,
    actCount: 3,
    lastReplanAttemptStoryPoint: 2,
  };
  const result = parseReplanResponse(
    {
      threads: [
        { id: "thread:1", title: "Main revised", objective: "Objective", lead: "Lead" },
        {
          title: "New side",
          objective: "New objective",
          lead: "New lead",
          secret: "New secret",
        },
      ],
    },
    {
      plan: parent,
      quests: [],
      counters: { npc: 0, quest: 0, pressure: 0, fact: 0, thread: 2 },
      trigger: "cold",
    },
  );
  assert.equal(result.ok, true, JSON.stringify(result));
  const applied = result.application;
  assert.deepEqual(applied.revisedIds, ["thread:1"]);
  assert.deepEqual(applied.newIds, ["thread:3"]);
  assert.deepEqual(applied.closedIds, ["thread:2"]);
  assert.equal(applied.plan.lastReplanAttemptStoryPoint, null);
  assert.equal(applied.nextThreadCounter, 3);
  const kept = applied.plan.threads[0];
  assert.equal(kept.id, "thread:1");
  assert.equal(kept.contact, "Contact");
  assert.equal(kept.secret, "Secret");
  assert.equal(kept.lastProgressStoryPoint, 5);
  assert.equal(kept.lastProgressAct, 2);
  assert.equal(kept.pushes, 0);
  assert.equal(kept.inPlay, true);
  const created = applied.plan.threads[1];
  assert.equal(created.id, "thread:3");
  assert.equal(created.lastProgressStoryPoint, 0);
  assert.equal(created.lastProgressAct, 0);
  assert.equal(created.pushes, 0);
  assert.equal(created.inPlay, false);
});

test("cold Replan protection retains open-quest and recently progressed threads", () => {
  const plan = {
    hook: "Hook",
    opening: "Opening",
    threads: [
      {
        id: "thread:1",
        title: "Quest thread",
        objective: "O",
        lead: "L",
        secret: "S",
        lastProgressStoryPoint: 0,
        lastProgressAct: 0,
        pushes: 2,
        inPlay: false,
      },
      {
        id: "thread:2",
        title: "Recent thread",
        objective: "O",
        lead: "L",
        secret: "S",
        lastProgressStoryPoint: 4,
        lastProgressAct: 4,
        pushes: 0,
        inPlay: false,
      },
      {
        id: "thread:3",
        title: "Old thread",
        objective: "O",
        lead: "L",
        secret: "S",
        lastProgressStoryPoint: 0,
        lastProgressAct: 0,
        pushes: 0,
        inPlay: false,
      },
    ],
    idleActs: 0,
    actCount: 10,
    lastReplanAttemptStoryPoint: null,
  };
  const protectedIds = protectedThreadIdsForColdReplan(plan, [
    { status: "offered", threadId: "thread:1" },
    { status: "resolved", threadId: "thread:3" },
  ]);
  assert.deepEqual([...protectedIds].sort(), ["thread:1", "thread:2"]);

  const context = {
    plan,
    quests: [{ status: "offered", threadId: "thread:1" }],
    counters: { npc: 0, quest: 1, pressure: 0, fact: 0, thread: 3 },
    trigger: "cold",
  };
  const omitted = parseReplanResponse(
    {
      threads: [
        { id: "thread:2", title: "Recent thread", objective: "O", lead: "L" },
        { title: "New", objective: "O", lead: "L", secret: "S" },
      ],
    },
    context,
  );
  assert.equal(omitted.ok, false);
  assert.ok(omitted.errors.some((entry) => entry.code === "replan.protected_thread"));

  const retained = parseReplanResponse(
    {
      threads: [
        { id: "thread:1", title: "Quest thread", objective: "O", lead: "L" },
        { id: "thread:2", title: "Recent thread", objective: "O", lead: "L" },
        { title: "New", objective: "O", lead: "L", secret: "S" },
      ],
    },
    context,
  );
  assert.equal(retained.ok, true);
  assert.deepEqual(retained.application.closedIds, ["thread:3"]);
  assert.deepEqual(retained.application.keptIds, ["thread:1", "thread:2"]);
});

test("Replan rejects unknown or duplicate ids and new threads without secrets", () => {
  const plan = openingPlanFromDraft(
    { hook: "Hook", opening: "Opening", threads: [thread()], pressures: [] },
    1,
  ).plan;
  const context = {
    plan,
    quests: [],
    counters: { npc: 0, quest: 0, pressure: 0, fact: 0, thread: 1 },
    trigger: "no_thread",
  };
  for (const raw of [
    { threads: [{ id: "thread:9", title: "T", objective: "O", lead: "L" }] },
    {
      threads: [
        { id: "thread:1", title: "T", objective: "O", lead: "L" },
        { id: "thread:1", title: "T", objective: "O", lead: "L" },
      ],
    },
    { threads: [{ title: "T", objective: "O", lead: "L" }] },
    { threads: [] },
  ]) {
    assert.equal(parseReplanResponse(raw, context).ok, false, JSON.stringify(raw));
  }
});

test("Replan treats empty optional text as omitted and still requires a new secret", () => {
  const baseThread = thread();
  const plan = openingPlanFromDraft(
    { hook: "Hook", opening: "Opening", threads: [baseThread], pressures: [] },
    1,
  ).plan;
  const context = {
    plan,
    quests: [],
    counters: { npc: 0, quest: 0, pressure: 0, fact: 0, thread: 1 },
    trigger: "no_thread",
  };
  const base = {
    id: "thread:1",
    title: baseThread.title,
    objective: baseThread.objective,
    lead: baseThread.lead,
  };
  const cases = [
    {
      name: "existing thread with whitespace contact preserves the old contact",
      raw: { threads: [{ ...base, contact: "   " }] },
      expectOk: true,
      check: (result) => {
        const kept = result.application.plan.threads[0];
        assert.equal(kept.contact, baseThread.contact);
        assert.equal(kept.secret, baseThread.secret);
        assert.deepEqual(result.application.keptIds, ["thread:1"]);
      },
    },
    {
      name: "existing thread with whitespace secret preserves the old secret",
      raw: { threads: [{ ...base, secret: " \t " }] },
      expectOk: true,
      check: (result) => {
        const kept = result.application.plan.threads[0];
        assert.equal(kept.secret, baseThread.secret);
        assert.equal(kept.contact, baseThread.contact);
        assert.deepEqual(result.application.keptIds, ["thread:1"]);
      },
    },
    {
      name: "new thread with whitespace contact omits contact",
      raw: { threads: [{ title: "New", objective: "O", lead: "L", contact: "  ", secret: "S" }] },
      expectOk: true,
      check: (result) => {
        const created = result.application.plan.threads[0];
        assert.equal(created.contact, undefined);
        assert.equal(created.secret, "S");
      },
    },
    {
      name: "new thread with whitespace secret fails",
      raw: { threads: [{ title: "New", objective: "O", lead: "L", secret: "  \t" }] },
      expectOk: false,
      errorCode: "replan.thread.secret_required",
    },
  ];
  for (const entry of cases) {
    const result = parseReplanResponse(entry.raw, context);
    assert.equal(result.ok, entry.expectOk, `${entry.name}: ${JSON.stringify(result)}`);
    if (entry.expectOk) entry.check(result);
    else
      assert.ok(
        result.errors.some((error) => error.code === entry.errorCode),
        entry.name,
      );
  }
});

test("push selection honors idle threshold, cold exclusion, progress ties, and suppression", () => {
  const plan = {
    hook: "Hook",
    opening: "Opening",
    threads: [
      {
        id: "thread:1",
        title: "A",
        objective: "O",
        lead: "L",
        secret: "S",
        lastProgressStoryPoint: 2,
        lastProgressAct: 1,
        pushes: 0,
        inPlay: false,
      },
      {
        id: "thread:2",
        title: "B",
        objective: "O",
        lead: "L",
        secret: "S",
        lastProgressStoryPoint: 2,
        lastProgressAct: 1,
        pushes: 0,
        inPlay: false,
      },
      {
        id: "thread:3",
        title: "Cold",
        objective: "O",
        lead: "L",
        secret: "S",
        lastProgressStoryPoint: 8,
        lastProgressAct: 2,
        pushes: 2,
        inPlay: false,
      },
    ],
    idleActs: 2,
    actCount: 3,
    lastReplanAttemptStoryPoint: null,
  };
  assert.equal(selectPushThread(plan)?.id, "thread:1");
  const none = isPushTurnEligible({
    kind: "act",
    parentIdleActs: 1,
    plan,
    hasCheckOffer: false,
    moveDelivered: false,
    ancestorMoveDelivered: false,
    pendingMoveOffer: false,
  });
  assert.equal(none, null);
  const selected = isPushTurnEligible({
    kind: "act",
    parentIdleActs: 2,
    plan,
    hasCheckOffer: false,
    moveDelivered: false,
    ancestorMoveDelivered: false,
    pendingMoveOffer: false,
  });
  assert.equal(selected?.id, "thread:1");
  for (const suppressed of [
    { kind: "opening" },
    { kind: "roll" },
    { kind: "back_off" },
    { kind: "correction" },
    { hasCheckOffer: true },
    { moveDelivered: true },
    { ancestorMoveDelivered: true },
    { pendingMoveOffer: true },
  ]) {
    assert.equal(
      isPushTurnEligible({
        kind: "act",
        parentIdleActs: 2,
        plan,
        hasCheckOffer: false,
        moveDelivered: false,
        ancestorMoveDelivered: false,
        pendingMoveOffer: false,
        ...suppressed,
      }),
      null,
      JSON.stringify(suppressed),
    );
  }
});

test("Narrator STORY PLAN thread visibility follows the drip-feed transition table", () => {
  const makePlan = ({ actCount = 0, main = {}, side1 = {}, side2 = {} } = {}) => ({
    hook: "Hook",
    opening: "Opening",
    threads: [
      {
        id: "thread:1",
        title: "Main",
        objective: "O",
        lead: "L",
        contact: "C",
        secret: "S",
        lastProgressStoryPoint: 0,
        lastProgressAct: 0,
        pushes: 0,
        inPlay: false,
        ...main,
      },
      {
        id: "thread:2",
        title: "Side one",
        objective: "O",
        lead: "L",
        contact: "C",
        secret: "S",
        lastProgressStoryPoint: 0,
        lastProgressAct: 0,
        pushes: 0,
        inPlay: false,
        ...side1,
      },
      {
        id: "thread:3",
        title: "Side two",
        objective: "O",
        lead: "L",
        contact: "C",
        secret: "S",
        lastProgressStoryPoint: 0,
        lastProgressAct: 0,
        pushes: 0,
        inPlay: false,
        ...side2,
      },
    ],
    idleActs: 0,
    actCount,
    lastReplanAttemptStoryPoint: null,
  });
  const rows = [
    { name: "opening", plan: makePlan(), expected: ["thread:1"] },
    { name: "early acts", plan: makePlan({ actCount: 4, main: { inPlay: true } }), expected: ["thread:1"] },
    { name: "main not in play", plan: makePlan({ actCount: 5 }), expected: ["thread:1"] },
    {
      name: "unlock at act 5",
      plan: makePlan({ actCount: 5, main: { inPlay: true } }),
      expected: ["thread:1", "thread:2", "thread:3"],
    },
    {
      name: "main cold",
      plan: makePlan({ main: { pushes: 2 } }),
      expected: ["thread:1", "thread:2", "thread:3"],
    },
    {
      name: "in-play side thread",
      plan: makePlan({ side2: { inPlay: true } }),
      expected: ["thread:1", "thread:3"],
    },
    {
      name: "pushed side thread",
      plan: makePlan(),
      pushThreadId: "thread:2",
      expected: ["thread:1", "thread:2"],
    },
  ];
  for (const row of rows) {
    assert.deepEqual(
      narratorVisiblePlanThreads(row.plan, row.pushThreadId).map((entry) => entry.id),
      row.expected,
      row.name,
    );
  }
});

test("Pitch parsing salvage keeps 2-3 directions and bounds rendered plain text", () => {
  const parsed = parsePitchResponse({
    start: "A flooded quay",
    hook: "The locks stay shut.",
    play: "Find who holds the key.",
    directions: ["Follow the ledger.", "Watch the tide.", "Confront the guild.", "Extra."],
  });
  assert.equal(parsed.ok, true);
  assert.equal(parsed.pitch.directions.length, 3);
  assert.deepEqual(parsed.warnings, ["Dropped 1 extra direction."]);
  assert.equal(parsed.rendered, renderPitch(parsed.pitch));
  assert.match(parsed.rendered, /Directions:/);
  assert.equal(parsed.rendered.length <= 1200, true);
  const invalidAndExtra = parsePitchResponse({
    start: "A flooded quay",
    hook: "The locks stay shut.",
    play: "Find who holds the key.",
    directions: ["One.", "", "Two.", "Three.", "Four.", "Five."],
  });
  assert.equal(invalidAndExtra.ok, true);
  assert.deepEqual(invalidAndExtra.warnings, ["Dropped 2 extra directions.", "Dropped 1 invalid direction."]);
  assert.equal(
    parsePitchResponse({
      start: "Start",
      hook: "Hook",
      play: "Play",
      directions: ["Only one."],
    }).ok,
    false,
  );
  assert.equal(
    parsePitchResponse({
      start: "x".repeat(400),
      hook: "y".repeat(400),
      play: "z".repeat(400),
      directions: ["a".repeat(400), "b".repeat(400), "c".repeat(400)],
    }).ok,
    false,
  );
});

test("Guided parsing drops malformed items with bounded warnings and requires 3 characters and 2 questions", () => {
  const character = (index) => ({
    name: `Char ${index}`,
    description: "A ferry pilot.",
    hook: "Owes the guild a debt.",
    drive: "Protect the lower district.",
  });
  const question = (index) => ({
    text: `Question ${index}?`,
    options: ["One", "Two", "Three"],
  });
  const raw = {
    fields: {
      title: "Flooded City",
      premise: "A river city floods.",
      tone: "hopeful mystery",
      contentBoundaries: "No gore.",
    },
    characters: [
      character(1),
      character(2),
      { name: "Bad", description: "x".repeat(601) },
      character(3),
      character(4),
      character(5),
    ],
    yourHook: "Find the missing keel.",
    questions: [question(1), { text: "Broken?", options: ["A", "B"] }, question(2), question(3), question(4)],
  };
  const parsed = parseGuidedProposal(raw);
  assert.equal(parsed.ok, true, JSON.stringify(parsed));
  assert.equal(parsed.proposal.characters.length, 4);
  assert.equal(parsed.proposal.questions.length, 3);
  assert.equal(parsed.proposal.fields.contentBoundaries, undefined);
  assert.ok(parsed.warnings.length <= 10);
  assert.ok(parsed.warnings.some((warning) => warning.includes("contentBoundaries")));
  assert.equal(
    parseGuidedProposal({
      characters: [character(1), character(2)],
      questions: [question(1), question(2)],
    }).ok,
    false,
  );
});

test("Guided Confirm composes Hook and one Drives line without saving and rejects an over-limit composition", () => {
  const proposal = {
    fields: { title: "Flooded City", premise: "A river city floods.", tone: "hopeful mystery" },
    characters: [
      {
        name: "Mira",
        description: "A ferry pilot.",
        hook: "Owes the guild a debt.",
        drive: "Protect the lower district.",
      },
    ],
    yourHook: "Keep the ferry afloat.",
    questions: [],
  };
  const current = {
    title: "Draft",
    premise: "Draft premise",
    tone: "Draft tone",
    writingDirections: "",
    playerName: "Old Name",
    playerDescription: "Old description.",
  };
  const selected = confirmGuidedSetup({
    current,
    proposal,
    selection: { characterIndex: 0 },
    answers: ["Help the neighbors.", "Never abandon a passenger."],
  });
  assert.equal(selected.ok, true, JSON.stringify(selected));
  assert.equal(selected.fields.playerName, "Mira");
  assert.equal(
    selected.fields.playerDescription,
    "A ferry pilot.\nHook: Owes the guild a debt.\nDrives: Protect the lower district.; Help the neighbors.; Never abandon a passenger.",
  );
  const keepMine = confirmGuidedSetup({
    current,
    proposal,
    selection: { keepMine: true },
    answers: ["Stay calm."],
  });
  assert.equal(keepMine.fields.playerName, "Old Name");
  assert.match(keepMine.fields.playerDescription, /Old description\./);
  assert.match(keepMine.fields.playerDescription, /Drives: Stay calm\./);
  assert.equal(
    confirmGuidedSetup({
      current: { ...current, playerDescription: "D".repeat(1950) },
      proposal,
      selection: { keepMine: true },
      answers: ["A".repeat(200)],
    }).ok,
    false,
  );
  assert.equal(validateGuidedAnswers(["a", "b", "c"]).ok, true);
  assert.equal(validateGuidedAnswers(["a"]).ok, false);
  assert.equal(validateGuidedAnswers(["a", "b".repeat(201)]).ok, false);
  assert.equal(canonicalJson(selected.fields).includes("openingPlan"), false);
});

test("Guided Confirm applies proposed player fields, keepMine composes on them, and a selected character overrides them", () => {
  const proposal = {
    fields: {
      title: "Flooded City",
      premise: "A river city floods.",
      tone: "hopeful mystery",
      playerName: "Proposed Name",
      playerDescription: "Proposed base description.",
    },
    characters: [
      {
        name: "Mira",
        description: "A ferry pilot.",
        hook: "Owes the guild a debt.",
        drive: "Protect the lower district.",
      },
    ],
    yourHook: "Keep the ferry afloat.",
    questions: [],
  };
  const current = {
    title: "Draft",
    premise: "Draft premise",
    tone: "Draft tone",
    writingDirections: "",
    playerName: "Old Name",
    playerDescription: "Old description.",
  };
  const keepMine = confirmGuidedSetup({
    current,
    proposal,
    selection: { keepMine: true },
    answers: ["Stay calm.", "Help others."],
  });
  assert.equal(keepMine.ok, true, JSON.stringify(keepMine));
  assert.equal(keepMine.fields.playerName, "Proposed Name");
  assert.equal(
    keepMine.fields.playerDescription,
    "Proposed base description.\nHook: Keep the ferry afloat.\nDrives: Stay calm.; Help others.",
  );
  const selected = confirmGuidedSetup({
    current,
    proposal,
    selection: { characterIndex: 0 },
    answers: ["Stay calm.", "Help others."],
  });
  assert.equal(selected.ok, true, JSON.stringify(selected));
  assert.equal(selected.fields.playerName, "Mira");
  assert.equal(
    selected.fields.playerDescription,
    "A ferry pilot.\nHook: Owes the guild a debt.\nDrives: Protect the lower district.; Stay calm.; Help others.",
  );
});

test("Guided Confirm keepMine keeps existing Hook and Drives when the proposal and answers supply no replacement", () => {
  const proposal = {
    fields: { title: "Flooded City", premise: "A river city floods.", tone: "hopeful mystery" },
    characters: [
      {
        name: "Mira",
        description: "A ferry pilot.",
        hook: "Owes the guild a debt.",
        drive: "Protect the lower district.",
      },
    ],
    questions: [],
  };
  const current = {
    title: "Draft",
    premise: "Draft premise",
    tone: "Draft tone",
    writingDirections: "",
    playerName: "Old Name",
    playerDescription: "A dock hand.\nHook: Find my sister.\nDrives: Keep the ferry afloat.",
  };

  const blank = confirmGuidedSetup({
    current,
    proposal,
    selection: { keepMine: true },
    answers: ["", "   "],
  });
  assert.equal(blank.ok, true, JSON.stringify(blank));
  assert.equal(
    blank.fields.playerDescription,
    "A dock hand.\nHook: Find my sister.\nDrives: Keep the ferry afloat.",
  );

  const partial = confirmGuidedSetup({
    current,
    proposal,
    selection: { keepMine: true },
    answers: ["Help the neighbors.", ""],
  });
  assert.equal(partial.ok, true, JSON.stringify(partial));
  assert.equal(
    partial.fields.playerDescription,
    "A dock hand.\nHook: Find my sister.\nDrives: Keep the ferry afloat.; Help the neighbors.",
  );
  assert.equal(partial.fields.playerDescription.match(/^Hook:/gmu)?.length, 1);
  assert.equal(partial.fields.playerDescription.match(/^Drives:/gmu)?.length, 1);

  const replaced = confirmGuidedSetup({
    current,
    proposal: { ...proposal, yourHook: "Keep the ferry afloat." },
    selection: { keepMine: true },
    answers: ["Help the neighbors.", "Never abandon a passenger."],
  });
  assert.equal(replaced.ok, true, JSON.stringify(replaced));
  assert.equal(
    replaced.fields.playerDescription,
    "A dock hand.\nHook: Keep the ferry afloat.\nDrives: Keep the ferry afloat.; Help the neighbors.; Never abandon a passenger.",
  );
  assert.equal(replaced.fields.playerDescription.includes("Find my sister."), false);
  assert.equal(replaced.fields.playerDescription.match(/^Hook:/gmu)?.length, 1);
  assert.equal(replaced.fields.playerDescription.match(/^Drives:/gmu)?.length, 1);
});
