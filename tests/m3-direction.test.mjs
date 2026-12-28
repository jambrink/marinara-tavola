import test from "node:test";
import assert from "node:assert/strict";
import {
  deriveReplanEligibility,
  isPushTurnEligible,
  isReplanGapSkip,
  openingPlanFromDraft,
  parseChapterReplanResponse,
  parsePlanResponse,
  parseReplanResponse,
  parseStoryPlanResponse,
  pressureFromDraft,
  promoteSideToMain,
  protectedThreadIdsForColdReplan,
  selectPromotionThread,
  selectPushThread,
  narratorVisiblePlanThreads,
} from "../src/core/plan.ts";
import {
  buildChapterCardRecaps,
  chapterCardTitle,
  closingDirectionDue,
  mainBeatDue,
  mainBeatBackstopDue,
  MAIN_BEAT_BACKSTOP_ACTS,
  selectTurnDirection,
  worldResolvesDue,
} from "../src/core/arcs.ts";
import { reduceSnapshotResponse } from "../src/core/reducer.ts";
import { copiedChapterReplanForTarget, copiedDirectionForTarget } from "../src/core/regenerate.ts";
import { validateTurnDocument } from "../src/core/turn.ts";
import {
  createEmptyWorldSnapshot,
  storyChapterOf,
  storyEnded,
  validateWorldSnapshot,
} from "../src/core/world.ts";
import { worldStoryLine } from "../src/client/pure.ts";
import { SAVE_VERSION } from "../src/core/save-version.ts";
import {
  confirmGuidedSetup,
  GUIDED_LIMITS,
  PITCH_LIMITS,
  parseGuidedProposal,
  parsePitchResponse,
  renderPitch,
  validateGuidedAnswers,
} from "../src/core/setup.ts";
import { RULES } from "../src/core/rules.ts";
import { castNameStrictlyMatches, castNpcIdsForThread } from "../src/core/cast.ts";
import { canonicalJson, codePointLength } from "../src/core/canonical.ts";
import { firstModelTextSentenceEnd } from "../src/core/text.ts";
import { sha256 } from "./hash.mjs";
import { actOutcome, checkTierFields } from "./core-helpers.mjs";
import {
  applyCorrection,
  CORRECTION_PROTECTED_FIELDS,
  validateCorrectionEdits,
} from "../src/core/correction.ts";
import { PROBE_LIMITS } from "../src/core/limits.ts";

const PITCH = "A flooded river city where the locks stay shut while the tide rises.";

function thread(overrides = {}) {
  return {
    title: "Open the river",
    objective: "Find who closed the locks.",
    lead: "The lock keeper's ledger.",
    contact: "The ferryman",
    secret: "The guild chair holds the only key.",
    turn: "The ledger names the guild chair.",
    conclusion: "The guild chair offers a bargain for the key.",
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
  assert.equal(salvaged.draft.threads[0].title, `${"Main".repeat(40).slice(0, 119)}…`);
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

test("Plan salvage trims long model text at a word boundary with an ellipsis and ellipsizes one token", () => {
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
  assert.equal(result.draft.hook.endsWith("word…"), true);
  assert.equal(result.draft.threads[0].title.length, 120);
  assert.equal(result.draft.threads[0].title, `${"x".repeat(119)}…`);
  assert.equal(result.draft.pressures[0].moves[3], `${"x".repeat(299)}…`);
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
    triggerShown: false,
    recordsDormantAct: null,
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
  assert.deepEqual(
    deriveReplanEligibility({
      ...basePlan,
      threads: [],
      mainVacant: true,
      pendingChapterEnd: "thread:2",
      closeHow: "Choice.",
    }),
    { eligible: false, trigger: null },
  );
  assert.equal(isReplanGapSkip(10, 12), true);
  assert.equal(isReplanGapSkip(10, 13), false);
  assert.equal(isReplanGapSkip(null, 13), false);
});

test("Replan and chapter Replan accept a bare numeric thread id only when thread:N exists", () => {
  const basePlan = openingPlanFromDraft(
    {
      hook: "Hook",
      opening: "Opening",
      threads: [thread(), thread({ title: "Side" })],
      pressures: [],
    },
    1,
  ).plan;
  const context = {
    plan: basePlan,
    quests: [],
    counters: { npc: 0, quest: 0, pressure: 0, fact: 0, thread: 2 },
    actCount: 3,
    trigger: "cold",
    rules: RULES,
  };
  for (const rawId of ["2", 2]) {
    const parsed = parseReplanResponse(
      { threads: [{ id: rawId, title: "Side", objective: "Objective", lead: "Lead" }] },
      context,
    );
    assert.equal(parsed.ok, true, JSON.stringify(parsed));
    assert.deepEqual(
      parsed.application.plan.threads.map((entry) => entry.id),
      ["thread:1", "thread:2"],
    );
  }
  const missing = parseReplanResponse(
    { threads: [{ id: "9", title: "Missing", objective: "Objective", lead: "Lead" }] },
    context,
  );
  assert.equal(missing.ok, false);
  assert.ok(missing.errors.some((entry) => entry.code === "replan.thread.id"));

  const inPlayPlan = {
    ...basePlan,
    threads: [basePlan.threads[0], { ...basePlan.threads[1], inPlay: true }],
  };
  const chapter = parseChapterReplanResponse(
    {
      threads: [
        {
          id: "2",
          title: "Reused main",
          objective: "Objective",
          lead: "Lead",
          secret: "Secret",
          turn: "Turn",
          conclusion: "Conclusion",
        },
      ],
    },
    {
      plan: inPlayPlan,
      counters: { npc: 0, quest: 0, pressure: 0, fact: 0, thread: 2 },
      actCount: 3,
      rules: RULES,
    },
  );
  assert.equal(chapter.ok, true, JSON.stringify(chapter));
  assert.equal(chapter.application.reusedMainId, "thread:2");
  const chapterMissing = parseChapterReplanResponse(
    {
      threads: [
        {
          id: "9",
          title: "Reused main",
          objective: "Objective",
          lead: "Lead",
          secret: "Secret",
          turn: "Turn",
          conclusion: "Conclusion",
        },
      ],
    },
    {
      plan: inPlayPlan,
      counters: { npc: 0, quest: 0, pressure: 0, fact: 0, thread: 2 },
      actCount: 3,
      rules: RULES,
    },
  );
  assert.equal(chapterMissing.ok, true, JSON.stringify(chapterMissing));
  assert.equal(chapterMissing.application.reusedMainId, null);
  assert.equal(chapterMissing.application.plan.threads[0].id, "thread:3");
  assert.deepEqual(chapterMissing.application.newIds, ["thread:3"]);
  assert.ok(
    chapterMissing.application.notices.some(
      (notice) => notice.code === "chapter_main_id_ignored" && notice.path === "threads[0].id",
    ),
  );
});

test("chapter Replan ignores a main id that is not an in-play side and assigns a new code id", () => {
  const parentPlan = arcPlan({
    actCount: 10,
    chapter: 2,
    mainVacant: true,
    threads: [
      fullThread({ id: "thread:2", title: "In-play side", inPlay: true }),
      fullThread({ id: "thread:3", title: "Unplayed side", inPlay: false }),
    ],
  });
  const context = {
    plan: parentPlan,
    counters: { npc: 0, quest: 0, pressure: 0, fact: 0, thread: 3 },
    actCount: 11,
    rules: RULES,
  };
  const mainReply = (id) => ({
    threads: [
      {
        id,
        title: "Next main",
        objective: "Next objective",
        lead: "Next lead",
        secret: "Next secret",
        turn: "Next turn",
        conclusion: "Next conclusion",
      },
    ],
  });
  const ignoredRows = [
    ["unknown id", "thread:9"],
    ["old closed main id", "thread:1"],
    ["not in-play side id", "thread:3"],
  ];
  for (const [name, id] of ignoredRows) {
    const parsed = parseChapterReplanResponse(mainReply(id), context);
    assert.equal(parsed.ok, true, `${name}: ${JSON.stringify(parsed)}`);
    assert.equal(parsed.application.reusedMainId, null, name);
    assert.equal(parsed.application.plan.threads[0].id, "thread:4", name);
    assert.deepEqual(parsed.application.newIds, ["thread:4"], name);
    assert.ok(
      parsed.application.notices.some((notice) => notice.code === "chapter_main_id_ignored"),
      name,
    );
  }
  const reused = parseChapterReplanResponse(mainReply("thread:2"), context);
  assert.equal(reused.ok, true, JSON.stringify(reused));
  assert.equal(reused.application.reusedMainId, "thread:2");
  assert.equal(reused.application.plan.threads[0].id, "thread:2");
  assert.deepEqual(reused.application.newIds, []);
  assert.equal(
    reused.application.notices.some((notice) => notice.code === "chapter_main_id_ignored"),
    false,
  );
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
        turn: "Turn",
        conclusion: "Conclusion",
        stage: "open",
        stageAct: 0,
        lastPushAct: 0,
        conclusionDeliveredAct: 0,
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
        turn: "Turn 2",
        conclusion: "Conclusion 2",
        stage: "open",
        stageAct: 0,
        lastPushAct: 0,
        conclusionDeliveredAct: 0,
        lastProgressStoryPoint: 0,
        lastProgressAct: 0,
        addedAct: 0,
        pushes: 2,
        inPlay: false,
      },
    ],
    idleActs: 2,
    actCount: 3,
    lastReplanAttemptStoryPoint: 2,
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
  const result = parseReplanResponse(
    {
      threads: [
        { id: "thread:1", title: "Main revised", objective: "Objective", lead: "Lead" },
        {
          title: "New side",
          objective: "New objective",
          lead: "New lead",
          secret: "New secret",
          turn: "New turn",
          conclusion: "New conclusion",
        },
      ],
    },
    {
      plan: parent,
      quests: [],
      counters: { npc: 0, quest: 0, pressure: 0, fact: 0, thread: 2 },
      actCount: 4,
      trigger: "cold",
    },
  );
  assert.equal(result.ok, true, JSON.stringify(result));
  const applied = result.application;
  assert.deepEqual(applied.revisedIds, []);
  assert.deepEqual(applied.keptIds, ["thread:1"]);
  assert.deepEqual(applied.newIds, ["thread:3"]);
  assert.deepEqual(applied.closedIds, ["thread:2"]);
  assert.equal(applied.plan.lastReplanAttemptStoryPoint, null);
  assert.equal(applied.nextThreadCounter, 3);
  const kept = applied.plan.threads[0];
  assert.equal(kept.id, "thread:1");
  assert.equal(kept.title, "Main");
  assert.equal(kept.contact, "Contact");
  assert.equal(kept.secret, "Secret");
  assert.equal(kept.lastProgressStoryPoint, 5);
  assert.equal(kept.lastProgressAct, 2);
  assert.equal(kept.pushes, 0);
  assert.equal(kept.inPlay, true);
  const created = applied.plan.threads[1];
  assert.equal(created.id, "thread:3");
  assert.equal(created.turn, "New turn");
  assert.equal(created.conclusion, "New conclusion");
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
        turn: "T",
        conclusion: "C",
        stage: "open",
        stageAct: 0,
        lastPushAct: 0,
        conclusionDeliveredAct: 0,
        lastProgressStoryPoint: 0,
        lastProgressAct: 0,
        addedAct: 0,
        pushes: 2,
        inPlay: false,
      },
      {
        id: "thread:2",
        title: "Recent thread",
        objective: "O",
        lead: "L",
        secret: "S",
        turn: "T",
        conclusion: "C",
        stage: "open",
        stageAct: 0,
        lastPushAct: 0,
        conclusionDeliveredAct: 0,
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
    idleActs: 0,
    actCount: 10,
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
  const protectedIds = protectedThreadIdsForColdReplan(plan, [
    { status: "offered", threadId: "thread:1" },
    { status: "resolved", threadId: "thread:3" },
  ]);
  assert.deepEqual([...protectedIds].sort(), ["thread:1", "thread:2"]);

  const context = {
    plan,
    quests: [{ status: "offered", threadId: "thread:1" }],
    counters: { npc: 0, quest: 1, pressure: 0, fact: 0, thread: 3 },
    actCount: 11,
    trigger: "cold",
  };
  const omitted = parseReplanResponse(
    {
      threads: [
        { id: "thread:2", title: "Recent thread", objective: "O", lead: "L" },
        { title: "New", objective: "O", lead: "L", secret: "S", turn: "T", conclusion: "C" },
      ],
    },
    context,
  );
  assert.equal(omitted.ok, true, JSON.stringify(omitted));
  assert.equal(omitted.application.plan.threads[0].id, "thread:1");
  assert.deepEqual(omitted.application.reinsertedIds, ["thread:1"]);
  assert.deepEqual(omitted.application.closedIds, ["thread:3"]);

  const retained = parseReplanResponse(
    {
      threads: [
        { id: "thread:1", title: "Quest thread", objective: "O", lead: "L" },
        { id: "thread:2", title: "Recent thread", objective: "O", lead: "L" },
        { title: "New", objective: "O", lead: "L", secret: "S", turn: "T", conclusion: "C" },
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
    actCount: 1,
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
    actCount: 1,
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
      raw: {
        threads: [
          { title: "New", objective: "O", lead: "L", contact: "  ", secret: "S", turn: "T", conclusion: "C" },
        ],
      },
      expectOk: true,
      check: (result) => {
        const created = result.application.plan.threads.find((entry) => entry.title === "New");
        assert.ok(created);
        assert.equal(created.contact, undefined);
        assert.equal(created.secret, "S");
      },
    },
    {
      name: "new thread with whitespace secret fails",
      raw: {
        threads: [{ title: "New", objective: "O", lead: "L", secret: "  \t", turn: "T", conclusion: "C" }],
      },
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
        turn: "T",
        conclusion: "C",
        stage: "open",
        stageAct: 0,
        lastPushAct: 0,
        conclusionDeliveredAct: 0,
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
        turn: "T",
        conclusion: "C",
        stage: "open",
        stageAct: 0,
        lastPushAct: 0,
        conclusionDeliveredAct: 0,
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
        turn: "T",
        conclusion: "C",
        stage: "open",
        stageAct: 0,
        lastPushAct: 0,
        conclusionDeliveredAct: 0,
        lastProgressStoryPoint: 8,
        lastProgressAct: 2,
        pushes: 2,
        inPlay: false,
      },
    ],
    idleActs: 2,
    actCount: 3,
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
  const makePlan = ({ actCount = 0, chapterStartAct = 0, main = {}, side1 = {}, side2 = {} } = {}) => ({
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
        ...main,
      },
      {
        id: "thread:2",
        title: "Side one",
        objective: "O",
        lead: "L",
        contact: "C",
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
        ...side1,
      },
      {
        id: "thread:3",
        title: "Side two",
        objective: "O",
        lead: "L",
        contact: "C",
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
        ...side2,
      },
    ],
    idleActs: 0,
    actCount,
    lastReplanAttemptStoryPoint: null,
    planOutputExhaustedAct: null,
    chapter: 1,
    chapterStartAct,
    story: 1,
    storyStartChapter: 1,
    storyChapters: 3,
    mainVacant: false,
    pendingChapterEnd: null,
    closeHow: null,
    closingDirectionAct: 0,
    finaleIdleActs: 0,
    mainConclusionDue: false,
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
      name: "pushes alone do not unlock sides",
      plan: makePlan({ main: { pushes: 2 } }),
      expected: ["thread:1"],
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
    {
      name: "in-play side idle for 8 acts is hidden",
      plan: makePlan({ actCount: 10, side1: { inPlay: true, lastProgressAct: 2 } }),
      expected: ["thread:1"],
    },
    {
      name: "in-play side with progress 7 acts back is visible",
      plan: makePlan({ actCount: 10, side1: { inPlay: true, lastProgressAct: 3 } }),
      expected: ["thread:1", "thread:2"],
    },
    {
      name: "the pushed idle side thread stays visible",
      plan: makePlan({ actCount: 10, side1: { inPlay: true, lastProgressAct: 2 } }),
      pushThreadId: "thread:2",
      expected: ["thread:1", "thread:2"],
    },
    {
      name: "a recent push keeps an idle side thread visible",
      plan: makePlan({ actCount: 10, side1: { inPlay: true, lastPushAct: 5 } }),
      expected: ["thread:1", "thread:2"],
    },
    {
      name: "a side kept at chapter start stays visible for 7 acts",
      plan: makePlan({ actCount: 12, chapterStartAct: 5, side1: { inPlay: true } }),
      expected: ["thread:1", "thread:2"],
    },
    {
      name: "a side kept at chapter start hides after 8 acts",
      plan: makePlan({ actCount: 13, chapterStartAct: 5, side1: { inPlay: true } }),
      expected: ["thread:1"],
    },
    {
      name: "a cold Replan side added mid-chapter stays visible for 7 acts",
      plan: makePlan({
        actCount: 19,
        chapterStartAct: 2,
        main: { inPlay: true },
        side1: { addedAct: 12 },
      }),
      expected: ["thread:1", "thread:2"],
    },
    {
      name: "a cold Replan side added mid-chapter hides after 8 acts",
      plan: makePlan({
        actCount: 20,
        chapterStartAct: 2,
        main: { inPlay: true },
        side1: { addedAct: 12 },
      }),
      expected: ["thread:1"],
    },
    {
      name: "the main thread is never hidden by idleness",
      plan: makePlan({ actCount: 50, main: { inPlay: true } }),
      expected: ["thread:1"],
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

function fixedLengthText(length, word = "word", punctuation = "") {
  const unit = `${word} `;
  let text = unit.repeat(Math.ceil(length / unit.length)).slice(0, length - punctuation.length);
  if (text.endsWith(" ")) text = `${text.slice(0, -1)}x`;
  if (text.length < length - punctuation.length) {
    text += "x".repeat(length - punctuation.length - text.length);
  }
  return `${text}${punctuation}`;
}

function assertPitchFitKeepsParts(parsed, input, { requireHalf = true } = {}) {
  assert.equal(parsed.ok, true, JSON.stringify(parsed));
  assert.ok(codePointLength(parsed.rendered) <= PITCH_LIMITS.renderedMax);
  assert.equal(parsed.rendered, renderPitch(parsed.pitch));
  for (const key of ["start", "hook", "play"]) {
    const length = codePointLength(parsed.pitch[key]);
    assert.ok(length > 0, `${key} is not empty`);
    if (requireHalf) {
      assert.ok(
        length >= Math.ceil(codePointLength(input[key]) / 2),
        `${key} ${length} keeps at least half of ${codePointLength(input[key])}`,
      );
    }
  }
  assert.deepEqual(parsed.warnings, ["Shortened the Story pitch to fit its limit."]);
}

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
  assert.equal(parsed.rendered.length <= 2000, true);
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
  const overTotal = parsePitchResponse({
    start: "x".repeat(600),
    hook: "y".repeat(600),
    play: "z".repeat(600),
    directions: ["a".repeat(600), "b".repeat(600), "c".repeat(600)],
  });
  assert.equal(overTotal.ok, false);
  assert.ok(overTotal.errors.some((entry) => entry.code === "pitch.too_long"));
});

test("a 1700-code-point pitch is accepted without a cut", () => {
  const longPart = (label) =>
    Array.from({ length: 11 }, (_, index) => `${label} sentence ${index + 1} holds the harbor gate.`).join(
      " ",
    );
  const directions = [1, 2, 3].map(
    (index) =>
      `Direction ${index} follows the river road past the old mill and the ferry landing before dawn breaks. It climbs toward the ridge at first light.`,
  );
  const input = {
    start: longPart("Start"),
    hook: longPart("Hook"),
    play: longPart("Play"),
    directions,
  };
  const before = renderPitch(input);
  assert.ok(codePointLength(before) >= 1600 && codePointLength(before) <= 1800);
  const parsed = parsePitchResponse(input);
  assert.equal(parsed.ok, true, JSON.stringify(parsed));
  assert.equal(parsed.rendered, before);
  assert.deepEqual(parsed.pitch, input);
  assert.deepEqual(parsed.warnings, []);
});

test("a 2300-code-point pitch fits by cutting parts at sentence ends and keeps all parts", () => {
  // Shorter sentences keep every part under the 600-code-point part bound.
  const longPart = (label) =>
    Array.from({ length: 14 }, (_, index) => `${label} sentence ${index + 1} holds the harbor gate.`).join(
      " ",
    );
  const directions = [1, 2, 3].map(
    (index) =>
      `Direction ${index} follows the river road past the old mill and the ferry landing before dawn breaks. It climbs toward the ridge at first light. It waits there for the morning ferry.`,
  );
  const input = {
    start: longPart("Start"),
    hook: longPart("Hook"),
    play: longPart("Play"),
    directions,
  };
  const before = renderPitch(input);
  assert.ok(codePointLength(before) >= 2200 && codePointLength(before) <= 2400);
  const parsed = parsePitchResponse(input);
  assert.equal(parsed.ok, true, JSON.stringify(parsed));
  assert.ok(codePointLength(parsed.rendered) <= 2000);
  assert.equal(parsed.rendered, renderPitch(parsed.pitch));
  const reductions = ["start", "hook", "play"].map(
    (key) => codePointLength(input[key]) - codePointLength(parsed.pitch[key]),
  );
  for (const key of ["start", "hook", "play"]) {
    assert.ok(parsed.pitch[key].length > 0, key);
    assert.equal(parsed.pitch[key].endsWith("."), true, key);
    assert.ok(parsed.pitch[key].length < input[key].length, `${key} was cut`);
  }
  assert.ok(Math.max(...reductions) - Math.min(...reductions) <= 20, "the cut spreads across the parts");
  assert.deepEqual(parsed.pitch.directions, directions);
  assert.ok(parsed.warnings.includes("Shortened the Story pitch to fit its limit."));
});

test("a single-sentence pitch fits by word-cutting parts and keeps at least half of each", () => {
  const input = {
    start: fixedLengthText(420, "word", "."),
    hook: fixedLengthText(420, "word", "."),
    play: fixedLengthText(420, "word", "."),
    directions: [fixedLengthText(250, "dir"), fixedLengthText(250, "dir"), fixedLengthText(250, "dir")],
  };
  assert.ok(codePointLength(renderPitch(input)) > 2000);
  const parsed = parsePitchResponse(input);
  assertPitchFitKeepsParts(parsed, input);
  for (const key of ["start", "hook", "play"]) {
    assert.ok(parsed.pitch[key].length < input[key].length, `${key} was word-cut`);
  }
  assert.deepEqual(parsed.pitch.directions, input.directions);
});

test("pitch fitting spreads cuts for the review probe shapes", () => {
  const probes = [
    {
      name: "three 400-code-point sentences with 300-code-point directions",
      input: {
        start: fixedLengthText(400, "word", "."),
        hook: fixedLengthText(400, "word", "."),
        play: fixedLengthText(400, "word", "."),
        directions: [fixedLengthText(300, "dir"), fixedLengthText(300, "dir"), fixedLengthText(300, "dir")],
      },
    },
    {
      name: "three 560-code-point sentences with 143-code-point directions",
      input: {
        start: fixedLengthText(560, "word", "."),
        hook: fixedLengthText(560, "word", "."),
        play: fixedLengthText(560, "word", "."),
        directions: [fixedLengthText(143, "dir"), fixedLengthText(143, "dir"), fixedLengthText(143, "dir")],
      },
    },
    {
      name: "three 560-code-point run-on parts with 330-code-point directions",
      input: {
        start: fixedLengthText(560, "word"),
        hook: fixedLengthText(560, "word"),
        play: fixedLengthText(560, "word"),
        directions: [fixedLengthText(330, "dir"), fixedLengthText(330, "dir"), fixedLengthText(330, "dir")],
      },
    },
  ];
  for (const probe of probes) {
    const parsed = parsePitchResponse(probe.input);
    assertPitchFitKeepsParts(parsed, probe.input);
    assert.deepEqual(parsed.pitch.directions, probe.input.directions, probe.name);
  }
});

test("pitch fitting shapes (a) to (c) spread the cut and keep parts whole", () => {
  // (a) Three one-sentence parts and short directions.
  const aInput = {
    start: fixedLengthText(600, "word", "."),
    hook: fixedLengthText(600, "word", "."),
    play: fixedLengthText(600, "word", "."),
    directions: [fixedLengthText(120, "dir"), fixedLengthText(120, "dir"), fixedLengthText(120, "dir")],
  };
  const aParsed = parsePitchResponse(aInput);
  assertPitchFitKeepsParts(aParsed, aInput);
  assert.deepEqual(aParsed.pitch.directions, aInput.directions);

  // (b) One long part and two short two-sentence parts.
  const shortPart = "One short sentence. Another short sentence.";
  const bInput = {
    start: fixedLengthText(600, "long", "."),
    hook: shortPart,
    play: shortPart,
    directions: [fixedLengthText(500, "dir"), fixedLengthText(500, "dir"), fixedLengthText(500, "dir")],
  };
  const bParsed = parsePitchResponse(bInput);
  assertPitchFitKeepsParts(bParsed, bInput, { requireHalf: false });
  assert.ok(
    bInput.start.length - bParsed.pitch.start.length >
      bInput.hook.length - bParsed.pitch.hook.length + (bInput.play.length - bParsed.pitch.play.length),
    "the long part gives most of the cut",
  );
  assert.equal(bParsed.pitch.hook, "One short sentence.");
  assert.equal(bParsed.pitch.play, "One short sentence.");
  assert.deepEqual(bParsed.pitch.directions, bInput.directions);

  // (c) Many short sentences with an overflow of about 50.
  const sentence = "The harbor bell rings at dawn.";
  const manyShortSentences = Array.from({ length: 19 }, () => sentence).join(" ");
  const cInput = {
    start: manyShortSentences,
    hook: manyShortSentences,
    play: manyShortSentences,
    directions: [fixedLengthText(80, "dir"), fixedLengthText(80, "dir"), fixedLengthText(80, "dir")],
  };
  const beforeSentences = 57;
  assert.ok(codePointLength(renderPitch(cInput)) > 2000);
  assert.ok(codePointLength(renderPitch(cInput)) <= 2050);
  const cParsed = parsePitchResponse(cInput);
  assertPitchFitKeepsParts(cParsed, cInput);
  const afterSentences = ["start", "hook", "play"].reduce(
    (total, key) => total + (cParsed.pitch[key].match(/\./gu) ?? []).length,
    0,
  );
  assert.ok(beforeSentences - afterSentences <= 2, "only one or two sentences are removed");
  assert.deepEqual(cParsed.pitch.directions, cInput.directions);
});

test("pitch fitting cuts at the first word boundary at or above the floor", () => {
  const cases = [
    {
      name: "run-on start with short parts and long run-on directions",
      input: {
        start: fixedLengthText(560, "word"),
        hook: "h",
        play: "p",
        directions: [fixedLengthText(600, "dir"), fixedLengthText(600, "dir"), fixedLengthText(600, "dir")],
      },
    },
    {
      name: "single-sentence start with short two-sentence parts and long run-on directions",
      input: {
        start: fixedLengthText(560, "word", "."),
        hook: "One. Two.",
        play: "Three. Four.",
        directions: [fixedLengthText(600, "dir"), fixedLengthText(600, "dir"), fixedLengthText(600, "dir")],
      },
    },
    {
      name: "three run-on parts with long run-on directions",
      input: {
        start: fixedLengthText(560, "word"),
        hook: fixedLengthText(560, "word"),
        play: fixedLengthText(560, "word"),
        directions: [fixedLengthText(400, "dir"), fixedLengthText(400, "dir"), fixedLengthText(400, "dir")],
      },
    },
    {
      name: "three single-sentence parts with long run-on directions",
      input: {
        start: fixedLengthText(560, "word", "."),
        hook: fixedLengthText(560, "word", "."),
        play: fixedLengthText(560, "word", "."),
        directions: [fixedLengthText(400, "dir"), fixedLengthText(400, "dir"), fixedLengthText(400, "dir")],
      },
    },
  ];
  for (const row of cases) {
    assert.ok(codePointLength(renderPitch(row.input)) > PITCH_LIMITS.renderedMax, row.name);
    const parsed = parsePitchResponse(row.input);
    assert.equal(parsed.ok, true, `${row.name}: ${JSON.stringify(parsed)}`);
    assert.ok(codePointLength(parsed.rendered) <= PITCH_LIMITS.renderedMax, row.name);
    assert.equal(parsed.rendered, renderPitch(parsed.pitch), row.name);
    for (const key of ["start", "hook", "play"]) {
      const original = row.input[key];
      const firstEnd = firstModelTextSentenceEnd(original);
      const firstSentenceLength =
        firstEnd > 0 ? codePointLength(original.slice(0, firstEnd)) : codePointLength(original);
      const floor = Math.min(firstSentenceLength, Math.ceil(codePointLength(original) / 2));
      const length = codePointLength(parsed.pitch[key]);
      assert.ok(length >= floor, `${row.name}: ${key} ${length} keeps the floor ${floor}`);
    }
    for (let index = 0; index < row.input.directions.length; index += 1) {
      const floor = Math.ceil(codePointLength(row.input.directions[index]) / 2);
      const length = codePointLength(parsed.pitch.directions[index]);
      assert.ok(length >= floor, `${row.name}: direction ${index + 1} ${length} keeps the floor ${floor}`);
    }
    assert.ok(parsed.warnings.includes("Shortened the Story pitch to fit its limit."), row.name);
  }
});

test("(d) a pitch that still cannot fit after cuts repairs", () => {
  const parsed = parsePitchResponse({
    start: "x".repeat(600),
    hook: "y".repeat(600),
    play: "z".repeat(600),
    directions: ["a".repeat(600), "b".repeat(600), "c".repeat(600)],
  });
  assert.equal(parsed.ok, false);
  assert.ok(
    parsed.errors.some(
      (entry) =>
        entry.code === "pitch.too_long" &&
        entry.message ===
          "Shorten each pitch part to two or three sentences and each direction to one short sentence.",
    ),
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

test("Guided parsing cuts overlong fields and keeps the item", () => {
  const character = (overrides) => ({
    name: "Mira",
    description: "A ferry pilot.",
    hook: "Owes the guild a debt.",
    drive: "Protect the lower district.",
    ...overrides,
  });
  const question = (overrides) => ({
    text: "What do you value?",
    options: ["One", "Two", "Three"],
    ...overrides,
  });
  const parsed = parseGuidedProposal({
    characters: [
      character({
        name: `${"Long ".repeat(20)}name`,
        description: `${"Detail ".repeat(100)}tail`,
        hook: "Owes a debt. ".repeat(25).trimEnd(),
        drive: `${"drive ".repeat(50)}tail`,
      }),
      character(),
      character(),
    ],
    yourHook: "Keep the ferry afloat. ".repeat(16).trimEnd(),
    questions: [
      question({
        text: `${"word ".repeat(60)}tail`,
        options: [`${"option ".repeat(40)}tail`, "Two", "Three"],
      }),
      question(),
    ],
  });
  assert.equal(parsed.ok, true, JSON.stringify(parsed));
  const cut = parsed.proposal.characters[0];
  assert.equal(cut.name, `${"Long ".repeat(16)}`.trimEnd());
  assert.equal(cut.description, `${"Detail ".repeat(85)}`.trimEnd());
  assert.ok(codePointLength(cut.hook) <= 300);
  assert.ok(cut.hook.endsWith("Owes a debt."));
  assert.equal(cut.drive, `${"drive ".repeat(33)}`.trimEnd());
  assert.ok(codePointLength(parsed.proposal.yourHook) <= 300);
  assert.ok(parsed.proposal.yourHook.endsWith("Keep the ferry afloat."));
  assert.ok(codePointLength(parsed.proposal.questions[0].text) <= 240);
  assert.ok(codePointLength(parsed.proposal.questions[0].options[0]) <= 200);
  assert.ok(parsed.warnings.some((warning) => warning.startsWith("Shortened character 1")));
  assert.ok(parsed.warnings.some((warning) => warning.startsWith("Shortened question 1")));
  assert.ok(parsed.warnings.includes("Shortened yourHook to its limit."));
});

test("Guided parsing orders drop and extra warnings before cut warnings and skips cuts for extra items", () => {
  const longDescription = `${"Detail ".repeat(100)}tail`;
  const character = (index, overrides = {}) => ({
    name: `Char ${index}`,
    description: longDescription,
    hook: "Owes a debt.",
    drive: "Protects the dock.",
    ...overrides,
  });
  const parsed = parseGuidedProposal({
    fields: {
      title: "Flooded City",
      premise: "A river city floods.",
      tone: "hopeful mystery",
      contentBoundaries: "No gore.",
    },
    characters: [
      character(1),
      character(2),
      { name: "Invalid", description: longDescription },
      character(3),
      character(4),
      character(5),
    ],
    questions: [
      { text: "What do you value?", options: ["One", "Two", "Three"] },
      { text: "What do you fear?", options: ["One", "Two", "Three"] },
    ],
  });
  assert.equal(parsed.ok, true, JSON.stringify(parsed));
  assert.deepEqual(
    parsed.proposal.characters.map((entry) => entry.name),
    ["Char 1", "Char 2", "Char 3", "Char 4"],
  );
  assert.deepEqual(parsed.warnings, [
    "Ignored forbidden proposal field contentBoundaries.",
    "Dropped 1 invalid character.",
    "Dropped 1 extra character.",
    "Shortened character 1 description to its limit.",
    "Shortened character 2 description to its limit.",
    "Shortened character 4 description to its limit.",
    "Shortened character 5 description to its limit.",
  ]);
  assert.equal(
    parsed.warnings.some((warning) => warning.includes("character 3")),
    false,
  );
  assert.equal(
    parsed.warnings.some((warning) => warning.includes("character 6")),
    false,
  );
});

test("Guided parsing drops a character whose name has no word boundary over the limit", () => {
  const character = (index) => ({
    name: `Char ${index}`,
    description: "A ferry pilot.",
    hook: "Owes a debt.",
    drive: "Protects the dock.",
  });
  const parsed = parseGuidedProposal({
    characters: [
      { ...character(1), name: "x".repeat(GUIDED_LIMITS.nameMax + 1) },
      character(2),
      character(3),
      character(4),
    ],
    questions: [
      { text: "What do you value?", options: ["One", "Two", "Three"] },
      { text: "What do you fear?", options: ["One", "Two", "Three"] },
    ],
  });
  assert.equal(parsed.ok, true, JSON.stringify(parsed));
  assert.deepEqual(
    parsed.proposal.characters.map((entry) => entry.name),
    ["Char 2", "Char 3", "Char 4"],
  );
  assert.deepEqual(parsed.warnings, ["Dropped 1 invalid character."]);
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

// ---------------------------------------------------------------------------
// Story arcs: direction table, stage clock, closure, chapters, Replan enforcement

const ARC_SEED = "0123456789abcdef0123456789abcdef";
const ARC_RNG = "aaaaaaaaaaaa1111bbbbbbbbbbbb2222";

function fullThread(overrides = {}) {
  return {
    id: "thread:1",
    title: "Main thread",
    objective: "Main objective",
    lead: "Main lead",
    contact: "Main contact",
    secret: "Main secret",
    turn: "Main turn",
    conclusion: "Main conclusion",
    stage: "open",
    stageAct: 0,
    lastPushAct: 0,
    conclusionDeliveredAct: 0,
    lastProgressStoryPoint: 0,
    lastProgressAct: 0,
    addedAct: 0,
    pushes: 0,
    inPlay: false,
    ...overrides,
  };
}

function arcPlan(overrides = {}) {
  return {
    hook: "Hidden hook.",
    opening: "Opening scene.",
    threads: [fullThread()],
    idleActs: 0,
    actCount: 5,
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
    ...overrides,
  };
}

function arcPressure(overrides = {}) {
  return {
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
    moves: ["One.", "Two.", "Three.", "Four."],
    triggerShown: false,
    recordsDormantAct: null,
    ...overrides,
  };
}

function arcSnapshot(plan, overrides = {}) {
  const base = createEmptyWorldSnapshot({
    rngKey: ARC_RNG,
    storyPoint: overrides.storyPoint ?? 5,
    rulesVersion: SAVE_VERSION,
  });
  const threadNumbers = plan.threads
    .map((entry) => Number(String(entry.id).slice("thread:".length)))
    .filter((value) => Number.isFinite(value));
  base.counters = {
    npc: 0,
    quest: 0,
    pressure: 0,
    fact: 0,
    thread: threadNumbers.length > 0 ? Math.max(...threadNumbers) : 0,
    ...(overrides.counters ?? {}),
  };
  base.plan = plan;
  base.scene = { location: "Dock", presentIds: ["player"] };
  return { ...base, ...overrides, counters: base.counters };
}

function arcResponse({ changes = {}, ...rest } = {}) {
  return {
    recap: "Recap.",
    suggestions: [],
    usedComplication: false,
    ...rest,
    changes: {
      npcs: [],
      quests: [],
      facts: [],
      pressures: [],
      threads: { advanced: [], closed: [] },
      ...changes,
    },
  };
}

function reduceArc(parent, response = arcResponse(), options = {}) {
  return reduceSnapshotResponse(response, {
    kind: options.kind ?? "act",
    rngKey: options.rngKey ?? ARC_RNG,
    parent,
    storyPoint: parent.storyPoint + 1,
    rulesVersion: SAVE_VERSION,
    seed: ARC_SEED,
    sha256,
    ...options,
  });
}

function runFinaleIdleActs(start, count, { presentId = null, pushActs = [] } = {}) {
  let head = start;
  for (let index = 1; index <= count; index += 1) {
    const push = pushActs.includes(index);
    const direction = push ? { kind: "push", threadId: head.plan.threads[0].id } : undefined;
    const next = reduceArc(head, arcResponse(), direction === undefined ? {} : { direction });
    assert.equal(next.ok, true, JSON.stringify(next));
    assert.equal(next.chapterEnd, null);
    assert.equal(next.snapshot.plan.finaleIdleActs, index);
    if (push) {
      assert.equal(next.snapshot.plan.threads[0].lastPushAct, next.snapshot.plan.actCount);
    }
    if (presentId !== null) {
      assert.equal(next.snapshot.scene.presentIds.includes(presentId), true);
    }
    head = next.snapshot;
  }
  return head;
}

const ARC_OFFER = {
  count: 1,
  sides: 20,
  successAt: 11,
  baseTier: "risky",
  edge: null,
  stake: "Cross the gate",
  onMiss: "The guard sees you",
  backOff: "allowed",
};

test("direction table priority, eligibility, boundaries, and push rotation", () => {
  const finaleThread = fullThread({
    stage: "finale",
    stageAct: 22,
    conclusionDeliveredAct: 22,
  });
  const finalePlan = arcPlan({ threads: [finaleThread], actCount: 29 });
  const trigger = arcPressure({ status: "triggered", triggerShown: false });
  const base = {
    kind: "act",
    plan: finalePlan,
    pressures: [trigger],
    actCount: 30,
    parentIdleActs: 2,
    hasCheckOffer: false,
    moveDelivered: false,
    ancestorMoveDelivered: false,
    pendingMoveOffer: false,
  };
  assert.deepEqual(selectTurnDirection(base), { kind: "pressure_trigger", pressureId: "pressure:1" });
  assert.deepEqual(selectTurnDirection({ ...base, pressures: [{ ...trigger, triggerShown: true }] }), {
    kind: "closing",
    threadId: "thread:1",
  });
  const closingDone = arcPlan({
    threads: [finaleThread],
    actCount: 29,
    closingDirectionAct: 30,
    finaleIdleActs: 0,
  });
  assert.equal(
    selectTurnDirection({ ...base, plan: closingDone, pressures: [{ ...trigger, triggerShown: true }] }),
    null,
    "a finale-only plan never pushes the finale main's stale opening lead",
  );
  assert.deepEqual(
    selectTurnDirection({
      ...base,
      plan: arcPlan({
        threads: [finaleThread, fullThread({ id: "thread:2", title: "Side", lastPushAct: 0 })],
        actCount: 29,
        closingDirectionAct: 30,
        finaleIdleActs: 0,
      }),
      pressures: [{ ...trigger, triggerShown: true }],
    }),
    { kind: "push", threadId: "thread:2" },
    "side threads can still push while the main is in finale",
  );
  const resolvedDue = arcPlan({
    threads: [finaleThread],
    actCount: 32,
    closingDirectionAct: 30,
    finaleIdleActs: 4,
  });
  assert.deepEqual(selectTurnDirection({ ...base, plan: resolvedDue, pressures: [], actCount: 33 }), {
    kind: "world_resolves",
    threadId: "thread:1",
  });
  assert.deepEqual(selectTurnDirection({ ...base, plan: resolvedDue, actCount: 33 }), {
    kind: "pressure_trigger",
    pressureId: "pressure:1",
  });
  assert.equal(
    selectTurnDirection({ ...base, plan: resolvedDue, actCount: 33, kind: "roll", pressures: [] }),
    null,
  );
  assert.equal(selectTurnDirection({ ...base, plan: resolvedDue, actCount: 33, hasCheckOffer: true }), null);
  assert.equal(selectTurnDirection({ ...base, plan: resolvedDue, actCount: 33, moveDelivered: true }), null);
  assert.equal(selectTurnDirection({ ...base, plan: resolvedDue, actCount: 33, kind: "back_off" }), null);
  assert.equal(worldResolvesDue(resolvedDue)?.id, "thread:1");
  assert.equal(
    worldResolvesDue(arcPlan({ threads: [finaleThread], closingDirectionAct: 30, finaleIdleActs: 3 })),
    null,
  );
  assert.deepEqual(selectTurnDirection({ ...base, kind: "roll" }), {
    kind: "pressure_trigger",
    pressureId: "pressure:1",
  });
  assert.deepEqual(selectTurnDirection({ ...base, plan: closingDone, kind: "roll", pressures: [] }), null);

  const openPlan = arcPlan({ threads: [fullThread({ stageAct: 0 })], actCount: 11 });
  const beatBase = { ...base, plan: openPlan, pressures: [], actCount: 12 };
  assert.deepEqual(selectTurnDirection(beatBase), {
    kind: "main_beat",
    threadId: "thread:1",
    beat: "turn",
  });
  assert.equal(selectTurnDirection({ ...beatBase, hasCheckOffer: true }), null);
  assert.equal(selectTurnDirection({ ...beatBase, moveDelivered: true }), null);
  assert.equal(selectTurnDirection({ ...beatBase, kind: "roll" }), null);
  assert.equal(selectTurnDirection({ ...beatBase, kind: "back_off" }), null);
  assert.equal(selectTurnDirection({ ...beatBase, kind: "correction" }), null);
  assert.equal(selectTurnDirection({ ...beatBase, kind: "opening" }), null);
  assert.equal(selectTurnDirection({ ...base, hasCheckOffer: true }), null, "trigger waits on a check offer");

  const openPlan30 = arcPlan({ threads: [fullThread({ stageAct: 0 })], actCount: 29 });
  assert.equal(mainBeatDue(openPlan30, 11), null);
  assert.equal(mainBeatDue(arcPlan({ threads: [fullThread({ stageAct: 0 })], actCount: 11 }), 12), "turn");
  const turnedPlan = arcPlan({
    threads: [fullThread({ stage: "turned", stageAct: 12 })],
    actCount: 21,
  });
  assert.equal(mainBeatDue(turnedPlan, 21), null);
  assert.equal(mainBeatDue(turnedPlan, 22), "conclusion");
  assert.equal(mainBeatDue(finalePlan, 40), null);

  assert.equal(closingDirectionDue(finalePlan, 23), null);
  assert.equal(closingDirectionDue(finalePlan, 24)?.id, "thread:1");
  assert.equal(closingDirectionDue(closingDone, 31), null);
  assert.equal(
    closingDirectionDue(
      arcPlan({ threads: [fullThread({ stage: "finale", conclusionDeliveredAct: 0 })], actCount: 40 }),
      40,
    ),
    null,
    "the safety net waits for a delivered conclusion",
  );

  const rotation = arcPlan({
    actCount: 20,
    threads: [
      fullThread({ id: "thread:1", lastPushAct: 5, pushes: 1 }),
      fullThread({ id: "thread:2", title: "Side A", lastPushAct: 0 }),
      fullThread({
        id: "thread:3",
        title: "Side B",
        lastPushAct: 3,
        pushes: 1,
      }),
    ],
  });
  assert.equal(selectPushThread(rotation)?.id, "thread:2");
  assert.equal(
    selectPushThread(
      arcPlan({
        actCount: 20,
        threads: [
          fullThread({ id: "thread:1", lastPushAct: 5, pushes: 1 }),
          fullThread({ id: "thread:2", title: "Side A", lastPushAct: 4 }),
          fullThread({ id: "thread:3", title: "Side B", lastPushAct: 2, pushes: 2 }),
        ],
      }),
    )?.id,
    "thread:2",
    "a cold side is excluded and the oldest non-cold side wins",
  );
});

test("a deferred direction changes no state and a main beat rides the main push", () => {
  const triggeredParent = arcSnapshot(
    arcPlan({
      threads: [fullThread({ stage: "finale", stageAct: 4, conclusionDeliveredAct: 4 })],
      actCount: 5,
    }),
    {
      pressures: [arcPressure({ status: "triggered", clock: { segments: 4, filled: 4 } })],
      storyPoint: 5,
      counters: { pressure: 1 },
    },
  );
  const deferred = reduceArc(triggeredParent, arcResponse());
  assert.equal(deferred.ok, true, JSON.stringify(deferred));
  assert.equal(deferred.snapshot.pressures[0].triggerShown, false);
  assert.equal(deferred.snapshot.plan.finaleIdleActs, 0);
  assert.equal(deferred.snapshot.plan.mainConclusionDue, false);
  assert.equal(deferred.chapterEnd, null);

  const beatParent = arcSnapshot(
    arcPlan({ idleActs: 2, actCount: 11, threads: [fullThread({ stageAct: 0 })] }),
    { storyPoint: 11 },
  );
  const beat = reduceArc(beatParent, arcResponse(), {
    direction: { kind: "main_beat", threadId: "thread:1", beat: "turn" },
  });
  assert.equal(beat.ok, true, JSON.stringify(beat));
  const main = beat.snapshot.plan.threads[0];
  assert.equal(main.stage, "turned");
  assert.equal(main.stageAct, 12);
  assert.equal(main.pushes, 0);

  const beatWithSideProgress = reduceArc(
    arcSnapshot(
      arcPlan({
        idleActs: 2,
        actCount: 11,
        threads: [fullThread({ stageAct: 0 }), fullThread({ id: "thread:2", title: "Side", inPlay: true })],
      }),
      { storyPoint: 11 },
    ),
    arcResponse({ changes: { threads: { advanced: ["thread:2"], closed: [] } } }),
    { direction: { kind: "main_beat", threadId: "thread:1", beat: "turn" } },
  );
  assert.equal(beatWithSideProgress.ok, true, JSON.stringify(beatWithSideProgress));
  assert.equal(beatWithSideProgress.snapshot.plan.threads[0].pushes, 0);
  assert.equal(beatWithSideProgress.snapshot.plan.threads[0].stage, "turned");
  assert.equal(beatWithSideProgress.snapshot.plan.threads[1].lastProgressStoryPoint, 12);
  assert.equal(main.lastPushAct, 12);
  assert.equal(main.inPlay, true);
  assert.equal(beat.chapterEnd, null);

  const coldMainParent = arcSnapshot(
    arcPlan({ idleActs: 2, actCount: 3, threads: [fullThread({ pushes: 1, inPlay: true })] }),
    { storyPoint: 3 },
  );
  const cold = reduceArc(coldMainParent, arcResponse(), {
    direction: { kind: "push", threadId: "thread:1" },
  });
  assert.equal(cold.ok, true, JSON.stringify(cold));
  assert.equal(cold.snapshot.plan.threads[0].pushes, 0, "cold main resets pushes");
  assert.equal(cold.snapshot.plan.threads[0].lastPushAct, 4);
  assert.equal(cold.snapshot.plan.threads[0].inPlay, true);
});

test("closing direction starts an idle count, a player close opens an aftermath turn, and paused-check closes are ignored", () => {
  const parent = arcSnapshot(
    arcPlan({
      threads: [fullThread({ stage: "finale", stageAct: 22, conclusionDeliveredAct: 22 })],
      actCount: 29,
    }),
    { storyPoint: 30 },
  );
  const closing = reduceArc(parent, arcResponse(), {
    direction: { kind: "closing", threadId: "thread:1" },
  });
  assert.equal(closing.ok, true, JSON.stringify(closing));
  assert.equal(closing.chapterEnd, null);
  assert.equal(closing.snapshot.plan.closingDirectionAct, 30);
  assert.equal(closing.snapshot.plan.finaleIdleActs, 0);
  assert.equal(closing.snapshot.plan.threads[0].stage, "finale");

  let idle = closing;
  for (let count = 1; count <= 4; count += 1) {
    idle = reduceArc(idle.snapshot, arcResponse());
    assert.equal(idle.ok, true, JSON.stringify(idle));
    assert.equal(idle.chapterEnd, null);
    assert.equal(idle.snapshot.plan.finaleIdleActs, count);
    assert.equal(idle.snapshot.plan.threads.length, 1);
  }
  assert.deepEqual(
    selectTurnDirection({
      kind: "act",
      plan: idle.snapshot.plan,
      pressures: [],
      actCount: idle.snapshot.plan.actCount + 1,
      parentIdleActs: 2,
      hasCheckOffer: false,
      moveDelivered: false,
      ancestorMoveDelivered: false,
      pendingMoveOffer: false,
    }),
    { kind: "world_resolves", threadId: "thread:1" },
  );

  for (const idleBefore of [0, 1]) {
    const closeParent = arcSnapshot(
      arcPlan({
        threads: [fullThread({ stage: "finale", stageAct: 22, conclusionDeliveredAct: 22 })],
        actCount: 30,
        closingDirectionAct: 30,
        finaleIdleActs: idleBefore,
      }),
      { storyPoint: 31 },
    );
    const closed = reduceArc(
      closeParent,
      arcResponse({
        recap: "You settle it.",
        finaleHow: "You spared the heir.",
        changes: { threads: { advanced: [], closed: ["thread:1"] } },
      }),
    );
    assert.equal(closed.ok, true, JSON.stringify(closed));
    assert.equal(closed.chapterEnd, null, "a player close does not end the chapter on that turn");
    assert.equal(closed.snapshot.plan.chapter, 1);
    assert.equal(closed.snapshot.plan.mainVacant, true);
    assert.equal(closed.snapshot.plan.pendingChapterEnd, "thread:1");
    assert.equal(closed.snapshot.plan.closeHow, "You spared the heir.");
    assert.equal(closed.snapshot.plan.threads.length, 0);
    assert.deepEqual(
      selectTurnDirection({
        kind: "act",
        plan: closed.snapshot.plan,
        pressures: [],
        actCount: closed.snapshot.plan.actCount + 1,
        parentIdleActs: 2,
        hasCheckOffer: false,
        moveDelivered: false,
        ancestorMoveDelivered: false,
        pendingMoveOffer: false,
      }),
      { kind: "aftermath" },
    );
    const aftermath = reduceArc(closed.snapshot, arcResponse(), { direction: { kind: "aftermath" } });
    assert.equal(aftermath.ok, true, JSON.stringify(aftermath));
    assert.equal(aftermath.chapterEnd, 1);
    assert.equal(aftermath.snapshot.plan.chapter, 2);
    assert.equal(aftermath.snapshot.plan.pendingChapterEnd, null);
    assert.equal(aftermath.snapshot.plan.closeHow, null);
    assert.equal(aftermath.snapshot.plan.mainVacant, true);
  }

  const pendingParent = arcSnapshot(
    arcPlan({
      threads: [fullThread({ stage: "finale", stageAct: 22, conclusionDeliveredAct: 22 })],
      actCount: 30,
      closingDirectionAct: 30,
      finaleIdleActs: 0,
    }),
    { storyPoint: 31 },
  );
  const pendingClose = reduceArc(
    pendingParent,
    arcResponse({
      check: { ...ARC_OFFER },
      changes: { threads: { advanced: [], closed: ["thread:1"] } },
    }),
  );
  assert.equal(pendingClose.ok, true, JSON.stringify(pendingClose));
  assert.equal(pendingClose.chapterEnd, null);
  assert.equal(pendingClose.snapshot.plan.pendingChapterEnd, null, "a paused-check close is ignored");
  assert.equal(pendingClose.snapshot.plan.mainVacant, false);
  assert.equal(pendingClose.snapshot.plan.closeHow, null);
  assert.equal(pendingClose.snapshot.plan.finaleIdleActs, 0);
  assert.equal(pendingClose.snapshot.plan.threads.length, 1);
  assert.ok(pendingClose.notices.some((notice) => notice.code === "main_close_ignored"));
  assert.ok(pendingClose.snapshot.pendingCheck);
});

test("check offers, Rolls, Back off, and pressure-move turns do not consume eligible fresh-act opportunities", () => {
  const thresholdPlan = arcPlan({
    threads: [fullThread({ stage: "finale", stageAct: 22, conclusionDeliveredAct: 22 })],
    actCount: 30,
    closingDirectionAct: 30,
    finaleIdleActs: 0,
  });
  const parent = arcSnapshot(thresholdPlan, {
    storyPoint: 31,
    pressures: [arcPressure({ lastMoveStoryPoint: 31 })],
    counters: { pressure: 1 },
  });
  const offer = reduceArc(parent, arcResponse({ check: { ...ARC_OFFER } }));
  assert.equal(offer.ok, true, JSON.stringify(offer));
  assert.equal(offer.chapterEnd, null);
  assert.equal(offer.snapshot.plan.finaleIdleActs, 0);
  assert.equal(offer.snapshot.plan.threads.length, 1);
  assert.ok(offer.snapshot.pendingCheck);
  const roll = reduceArc(offer.snapshot, arcResponse(), {
    kind: "roll",
    checkId: offer.snapshot.pendingCheck.id,
  });
  assert.equal(roll.ok, true, JSON.stringify(roll));
  assert.equal(roll.chapterEnd, null, "a Roll is not a fresh-act opportunity and does not close");
  assert.equal(roll.snapshot.plan.finaleIdleActs, 0);
  assert.equal(roll.snapshot.plan.threads.length, 1);
  const backOffParent = arcSnapshot(thresholdPlan, {
    storyPoint: 32,
    pressures: [arcPressure({ lastMoveStoryPoint: 31 })],
    counters: { pressure: 1 },
    pendingCheck: offer.snapshot.pendingCheck,
  });
  const backOff = reduceArc(backOffParent, arcResponse(), {
    kind: "back_off",
    checkId: offer.snapshot.pendingCheck.id,
  });
  assert.equal(backOff.ok, true, JSON.stringify(backOff));
  assert.equal(backOff.chapterEnd, null);
  assert.equal(backOff.snapshot.plan.finaleIdleActs, 0);
  assert.equal(backOff.snapshot.plan.threads.length, 1);

  const moveParent = arcSnapshot(thresholdPlan, {
    storyPoint: 31,
    pressures: [arcPressure({ lastMoveStoryPoint: 31 })],
    counters: { pressure: 1 },
    pendingMove: {
      id: "move:31:pressure:1",
      pressureId: "pressure:1",
      text: "One.",
      selectedStoryPoint: 31,
      deliveries: 0,
    },
  });
  const moveTurn = reduceArc(moveParent, arcResponse());
  assert.equal(moveTurn.ok, true, JSON.stringify(moveTurn));
  assert.equal(moveTurn.chapterEnd, null);
  assert.equal(moveTurn.snapshot.plan.finaleIdleActs, 0);
  assert.notEqual(moveTurn.move, null, "the pressure move was delivered");
  const freshAct = reduceArc(parent, arcResponse());
  assert.equal(freshAct.ok, true, JSON.stringify(freshAct));
  assert.equal(freshAct.snapshot.plan.finaleIdleActs, 1);
  assert.equal(freshAct.chapterEnd, null);
});

test("finale idle acts count consecutive idle fresh acts, hold on failures and checks, reset on main progress, and resolve the world at four", () => {
  const closingParent = arcSnapshot(
    arcPlan({
      threads: [fullThread({ stage: "finale", stageAct: 22, conclusionDeliveredAct: 22 })],
      actCount: 29,
    }),
    { storyPoint: 30 },
  );
  const closing = reduceArc(closingParent, arcResponse(), {
    direction: { kind: "closing", threadId: "thread:1" },
  });
  assert.equal(closing.ok, true, JSON.stringify(closing));
  assert.equal(closing.snapshot.plan.finaleIdleActs, 0);
  const recordsFailure = reduceArc(closing.snapshot, arcResponse(), { recordsFailed: true });
  assert.equal(recordsFailure.ok, true, JSON.stringify(recordsFailure));
  assert.equal(recordsFailure.snapshot.plan.finaleIdleActs, 0);
  assert.equal(recordsFailure.chapterEnd, null);
  const nextFresh = reduceArc(recordsFailure.snapshot, arcResponse());
  assert.equal(nextFresh.ok, true, JSON.stringify(nextFresh));
  assert.equal(
    nextFresh.snapshot.plan.finaleIdleActs,
    1,
    "the first idle act does not select world_resolves",
  );
  assert.notEqual(
    selectTurnDirection({
      kind: "act",
      plan: nextFresh.snapshot.plan,
      pressures: [],
      actCount: nextFresh.snapshot.plan.actCount + 1,
      parentIdleActs: 2,
      hasCheckOffer: false,
      moveDelivered: false,
      ancestorMoveDelivered: false,
      pendingMoveOffer: false,
    })?.kind,
    "world_resolves",
  );

  const finaleBase = arcPlan({
    threads: [fullThread({ stage: "finale", stageAct: 22, conclusionDeliveredAct: 22 })],
    actCount: 30,
    closingDirectionAct: 30,
    finaleIdleActs: 2,
  });
  const progressed = reduceArc(
    arcSnapshot(finaleBase, { storyPoint: 31 }),
    arcResponse({ changes: { threads: { advanced: ["thread:1"], closed: [] } } }),
  );
  assert.equal(progressed.ok, true, JSON.stringify(progressed));
  assert.equal(progressed.snapshot.plan.finaleIdleActs, 0, "main progress resets the counter");

  const linkedParent = arcSnapshot(finaleBase, {
    storyPoint: 31,
    counters: { npc: 2, quest: 1 },
    npcs: [
      { id: "npc:1", name: "Giver", knownToPlayer: true, status: "active" },
      { id: "npc:2", name: "Involved", knownToPlayer: true, status: "active" },
    ],
    quests: [
      {
        id: "quest:1",
        title: "Main link",
        kind: "side",
        status: "active",
        objective: "Try.",
        giverId: "npc:1",
        involvedIds: ["npc:2"],
        threadId: "thread:1",
        due: null,
        dueShownStoryPoint: null,
      },
    ],
  });
  linkedParent.scene = { location: "Dock", presentIds: ["player", "npc:1"] };
  const giverPresent = reduceArc(linkedParent, arcResponse());
  assert.equal(giverPresent.ok, true, JSON.stringify(giverPresent));
  assert.equal(
    giverPresent.snapshot.plan.finaleIdleActs,
    3,
    "a present main quest giver does not reset the counter",
  );
  const involvedParent = structuredClone(linkedParent);
  involvedParent.scene = { location: "Dock", presentIds: ["player", "npc:2"] };
  const involvedPresent = reduceArc(involvedParent, arcResponse());
  assert.equal(involvedPresent.ok, true, JSON.stringify(involvedPresent));
  assert.equal(
    involvedPresent.snapshot.plan.finaleIdleActs,
    3,
    "a present involved person does not reset the counter",
  );
  const unrelatedParent = structuredClone(linkedParent);
  unrelatedParent.scene = { location: "Dock", presentIds: ["player", "npc:2"] };
  unrelatedParent.quests[0].threadId = "thread:2";
  unrelatedParent.plan.threads.push(fullThread({ id: "thread:2", title: "Side" }));
  unrelatedParent.counters.thread = 2;
  const unrelatedPresent = reduceArc(unrelatedParent, arcResponse());
  assert.equal(unrelatedPresent.ok, true, JSON.stringify(unrelatedPresent));
  assert.equal(unrelatedPresent.snapshot.plan.finaleIdleActs, 3);

  const checksParent = arcSnapshot(finaleBase, { storyPoint: 31 });
  const offer = reduceArc(checksParent, arcResponse({ check: { ...ARC_OFFER } }));
  assert.equal(offer.ok, true, JSON.stringify(offer));
  assert.equal(offer.snapshot.plan.finaleIdleActs, 2);
  const roll = reduceArc(offer.snapshot, arcResponse(), {
    kind: "roll",
    checkId: offer.snapshot.pendingCheck.id,
  });
  assert.equal(roll.ok, true, JSON.stringify(roll));
  assert.equal(roll.snapshot.plan.finaleIdleActs, 2);
  const backOffParent = arcSnapshot(finaleBase, {
    storyPoint: 31,
    pendingCheck: offer.snapshot.pendingCheck,
  });
  const backOff = reduceArc(backOffParent, arcResponse(), {
    kind: "back_off",
    checkId: offer.snapshot.pendingCheck.id,
  });
  assert.equal(backOff.ok, true, JSON.stringify(backOff));
  assert.equal(backOff.snapshot.plan.finaleIdleActs, 2);

  const head = runFinaleIdleActs(closing.snapshot, 4);
  assert.deepEqual(
    selectTurnDirection({
      kind: "act",
      plan: head.plan,
      pressures: [],
      actCount: head.plan.actCount + 1,
      parentIdleActs: 2,
      hasCheckOffer: false,
      moveDelivered: false,
      ancestorMoveDelivered: false,
      pendingMoveOffer: false,
    }),
    { kind: "world_resolves", threadId: "thread:1" },
  );
  const worldResolves = reduceArc(head, arcResponse(), {
    direction: { kind: "world_resolves", threadId: "thread:1" },
  });
  assert.equal(worldResolves.ok, true, JSON.stringify(worldResolves));
  assert.equal(worldResolves.chapterEnd, 1);
  assert.equal(worldResolves.snapshot.plan.closeHow, null);
  assert.equal(worldResolves.snapshot.plan.pendingChapterEnd, null);

  const pendingPlan = arcPlan({
    actCount: 4,
    mainVacant: true,
    pendingChapterEnd: "thread:1",
    closeHow: "Choice.",
    threads: [],
  });
  const pendingParent = arcSnapshot(pendingPlan, {
    storyPoint: 5,
    pressures: [arcPressure({ status: "triggered", clock: { segments: 4, filled: 4 } })],
    counters: { pressure: 1 },
  });
  const triggered = selectTurnDirection({
    kind: "act",
    plan: pendingPlan,
    pressures: pendingParent.pressures,
    actCount: 5,
    parentIdleActs: 0,
    hasCheckOffer: false,
    moveDelivered: false,
    ancestorMoveDelivered: false,
    pendingMoveOffer: false,
  });
  assert.deepEqual(triggered, { kind: "pressure_trigger", pressureId: "pressure:1" });
  const triggerTurn = reduceArc(pendingParent, arcResponse(), { direction: triggered });
  assert.equal(triggerTurn.ok, true, JSON.stringify(triggerTurn));
  assert.equal(triggerTurn.chapterEnd, null);
  assert.equal(triggerTurn.snapshot.plan.pendingChapterEnd, "thread:1");
  assert.equal(triggerTurn.snapshot.plan.closeHow, "Choice.");
  assert.deepEqual(
    selectTurnDirection({
      kind: "act",
      plan: triggerTurn.snapshot.plan,
      pressures: triggerTurn.snapshot.pressures,
      actCount: triggerTurn.snapshot.plan.actCount + 1,
      parentIdleActs: 0,
      hasCheckOffer: false,
      moveDelivered: false,
      ancestorMoveDelivered: false,
      pendingMoveOffer: false,
    }),
    { kind: "aftermath" },
  );
  const aftermath = reduceArc(triggerTurn.snapshot, arcResponse(), {
    direction: { kind: "aftermath" },
  });
  assert.equal(aftermath.ok, true, JSON.stringify(aftermath));
  assert.equal(aftermath.chapterEnd, 1);
  assert.equal(aftermath.snapshot.plan.pendingChapterEnd, null);
  assert.equal(aftermath.snapshot.plan.closeHow, null);
});

test("player close stores finaleHow or a bounded recap fallback and ignores Back off closes", () => {
  const closeParent = arcSnapshot(
    arcPlan({
      threads: [fullThread({ stage: "finale", stageAct: 22, conclusionDeliveredAct: 22 })],
      actCount: 30,
      closingDirectionAct: 30,
    }),
    { storyPoint: 31 },
  );
  const withHow = reduceArc(
    closeParent,
    arcResponse({
      recap: "You settle it.",
      finaleHow: "You spared the heir.",
      changes: { threads: { advanced: [], closed: ["thread:1"] } },
    }),
  );
  assert.equal(withHow.ok, true, JSON.stringify(withHow));
  assert.equal(withHow.snapshot.plan.pendingChapterEnd, "thread:1");
  assert.equal(withHow.snapshot.plan.closeHow, "You spared the heir.");
  const longRecap = "R".repeat(250);
  const withRecap = reduceArc(
    structuredClone(closeParent),
    arcResponse({
      recap: longRecap,
      changes: { threads: { advanced: [], closed: ["thread:1"] } },
    }),
  );
  assert.equal(withRecap.ok, true, JSON.stringify(withRecap));
  assert.equal(withRecap.snapshot.plan.closeHow.length, 200);
  assert.equal(withRecap.snapshot.plan.closeHow, "R".repeat(200));
  const wordRecap = `${"word ".repeat(60)}tail`;
  const withWordRecap = reduceArc(
    structuredClone(closeParent),
    arcResponse({
      recap: wordRecap,
      changes: { threads: { advanced: [], closed: ["thread:1"] } },
    }),
  );
  assert.equal(withWordRecap.ok, true, JSON.stringify(withWordRecap));
  assert.equal(withWordRecap.snapshot.plan.closeHow, `${"word ".repeat(40)}`.trimEnd());
  assert.ok(withWordRecap.snapshot.plan.closeHow.length <= 200);
  const quotedRecap = `\u201c${"waves ".repeat(45)}end.`;
  const withQuotedRecap = reduceArc(
    structuredClone(closeParent),
    arcResponse({
      recap: quotedRecap,
      changes: { threads: { advanced: [], closed: ["thread:1"] } },
    }),
  );
  assert.equal(withQuotedRecap.ok, true, JSON.stringify(withQuotedRecap));
  assert.equal(codePointLength(quotedRecap), 275);
  assert.equal(withQuotedRecap.snapshot.plan.closeHow, quotedRecap.slice(0, 198));
  assert.equal(codePointLength(withQuotedRecap.snapshot.plan.closeHow), 198);
  assert.ok(quotedRecap.startsWith(`${withQuotedRecap.snapshot.plan.closeHow} `));
  const periodRecap = "One. ".repeat(50);
  const withPeriodRecap = reduceArc(
    structuredClone(closeParent),
    arcResponse({
      recap: periodRecap,
      changes: { threads: { advanced: [], closed: ["thread:1"] } },
    }),
  );
  assert.equal(withPeriodRecap.snapshot.plan.closeHow, `${"One. ".repeat(40)}`.trimEnd());
  assert.equal(withPeriodRecap.snapshot.plan.closeHow.endsWith("."), true);
  const withNothing = reduceArc(
    structuredClone(closeParent),
    arcResponse({
      recap: "",
      changes: { threads: { advanced: [], closed: ["thread:1"] } },
    }),
  );
  assert.equal(withNothing.ok, true, JSON.stringify(withNothing));
  assert.equal(withNothing.snapshot.plan.closeHow, null);

  const offerParent = arcSnapshot(
    arcPlan({
      threads: [fullThread({ stage: "finale", stageAct: 22, conclusionDeliveredAct: 22 })],
      actCount: 30,
      closingDirectionAct: 30,
    }),
    { storyPoint: 31 },
  );
  const offerTurn = reduceArc(offerParent, arcResponse({ check: { ...ARC_OFFER } }));
  assert.equal(offerTurn.ok, true, JSON.stringify(offerTurn));
  const backOff = reduceArc(
    arcSnapshot(structuredClone(offerParent.plan), {
      storyPoint: 31,
      pendingCheck: offerTurn.snapshot.pendingCheck,
    }),
    arcResponse({ changes: { threads: { advanced: [], closed: ["thread:1"] } } }),
    { kind: "back_off", checkId: offerTurn.snapshot.pendingCheck.id },
  );
  assert.equal(backOff.ok, true, JSON.stringify(backOff));
  assert.equal(backOff.snapshot.plan.mainVacant, false);
  assert.equal(backOff.snapshot.plan.pendingChapterEnd, null);
  assert.equal(backOff.snapshot.plan.closeHow, null);
  assert.ok(backOff.notices.some((notice) => notice.code === "main_close_ignored"));
});

test("a pending chapter end ends on a Roll, a Back off, or an instant check act with no direction", () => {
  const pendingParent = () => {
    const plan = arcPlan({
      actCount: 4,
      mainVacant: true,
      pendingChapterEnd: "thread:1",
      closeHow: "Choice.",
      threads: [],
    });
    return arcSnapshot(plan, { storyPoint: 5 });
  };
  const offerParent = pendingParent();
  const offerTurn = reduceArc(offerParent, arcResponse({ check: { ...ARC_OFFER } }));
  assert.equal(offerTurn.ok, true, JSON.stringify(offerTurn));
  assert.equal(offerTurn.chapterEnd, null);
  assert.equal(offerTurn.snapshot.plan.pendingChapterEnd, "thread:1");
  const roll = reduceArc(offerTurn.snapshot, arcResponse(), {
    kind: "roll",
    checkId: offerTurn.snapshot.pendingCheck.id,
  });
  assert.equal(roll.ok, true, JSON.stringify(roll));
  assert.equal(roll.chapterEnd, 1);
  assert.equal(roll.snapshot.plan.pendingChapterEnd, null);
  assert.equal(roll.snapshot.plan.closeHow, null);
  const backOff = reduceArc(offerTurn.snapshot, arcResponse(), {
    kind: "back_off",
    checkId: offerTurn.snapshot.pendingCheck.id,
  });
  assert.equal(backOff.ok, true, JSON.stringify(backOff));
  assert.equal(backOff.chapterEnd, 1);
  assert.equal(backOff.snapshot.plan.pendingChapterEnd, null);
  assert.equal(backOff.snapshot.plan.closeHow, null);

  const instantOffer = checkTierFields("easy", { stake: "Finish", onMiss: "Miss" });
  const instant = reduceArc(pendingParent(), arcResponse({ check: instantOffer }));
  assert.equal(instant.ok, true, JSON.stringify(instant));
  assert.equal(instant.chapterEnd, 1);
  assert.equal(instant.snapshot.plan.pendingChapterEnd, null);
  assert.equal(instant.snapshot.plan.closeHow, null);
});

test("world_resolves closes the main even when Records fails, resolves the pressure, and defers through a pending check", () => {
  const parent = arcSnapshot(
    arcPlan({
      threads: [fullThread({ stage: "finale", stageAct: 22, conclusionDeliveredAct: 22 })],
      actCount: 32,
      closingDirectionAct: 30,
      finaleIdleActs: 4,
    }),
    {
      storyPoint: 33,
      pressures: [arcPressure({ lastMoveStoryPoint: 31 })],
      counters: { pressure: 1 },
    },
  );
  const failedRecords = reduceArc(parent, arcResponse(), {
    direction: { kind: "world_resolves", threadId: "thread:1" },
    recordsFailed: true,
    notices: [],
  });
  assert.equal(failedRecords.ok, true, JSON.stringify(failedRecords));
  assert.equal(failedRecords.chapterEnd, 1);
  assert.equal(failedRecords.snapshot.plan.chapter, 2);
  assert.equal(failedRecords.snapshot.plan.mainVacant, true);
  assert.equal(failedRecords.snapshot.plan.threads.length, 0);
  assert.equal(failedRecords.snapshot.plan.finaleIdleActs, 0);
  assert.equal(failedRecords.snapshot.pressures[0].status, "resolved");
  assert.ok(failedRecords.notices.some((notice) => notice.code === "world_resolves"));

  const pending = reduceArc(parent, arcResponse({ check: { ...ARC_OFFER } }), {
    direction: { kind: "world_resolves", threadId: "thread:1" },
  });
  assert.equal(pending.ok, true, JSON.stringify(pending));
  assert.equal(pending.chapterEnd, null);
  assert.equal(pending.snapshot.plan.mainVacant, true);
  assert.equal(pending.snapshot.plan.pendingChapterEnd, "thread:1");
  assert.equal(pending.snapshot.pressures[0].status, "active");
  const roll = reduceArc(pending.snapshot, arcResponse(), {
    kind: "roll",
    checkId: pending.snapshot.pendingCheck.id,
  });
  assert.equal(roll.ok, true, JSON.stringify(roll));
  assert.equal(roll.chapterEnd, 1);
  assert.equal(roll.snapshot.plan.pendingChapterEnd, null);
  assert.equal(roll.snapshot.pressures[0].status, "resolved");
  const after = reduceArc(roll.snapshot, arcResponse());
  assert.equal(after.ok, true, JSON.stringify(after));
  assert.equal(after.chapterEnd, null, "no double chapter end");
});

test("closure table covers explicit Records close at each stage, terminal quests at parent finale, pending-check deferral, and Records failure", () => {
  for (const stage of ["open", "turned", "finale"]) {
    const thread = fullThread({
      stage,
      stageAct: stage === "open" ? 0 : 2,
      conclusionDeliveredAct: stage === "finale" ? 4 : 0,
    });
    const parent = arcSnapshot(arcPlan({ threads: [thread], actCount: 5 }), { storyPoint: 6 });
    const reduced = reduceArc(
      parent,
      arcResponse({ changes: { threads: { advanced: [], closed: ["thread:1"] } } }),
    );
    assert.equal(reduced.ok, true, `${stage}: ${JSON.stringify(reduced)}`);
    if (stage === "open") {
      assert.equal(reduced.chapterEnd, null, "an early Records close at open is ignored");
      assert.equal(reduced.snapshot.plan.mainVacant, false);
      assert.equal(reduced.snapshot.plan.threads.length, 1);
      assert.equal(reduced.snapshot.plan.mainConclusionDue, false);
      assert.ok(reduced.notices.some((notice) => notice.code === "main_close_ignored"));
    } else if (stage === "turned") {
      assert.equal(reduced.chapterEnd, null, "an early Records close at turned waits for the conclusion");
      assert.equal(reduced.snapshot.plan.mainVacant, false);
      assert.equal(reduced.snapshot.plan.threads.length, 1);
      assert.equal(reduced.snapshot.plan.mainConclusionDue, true);
      assert.ok(reduced.notices.some((notice) => notice.code === "main_conclusion_due"));
      assert.equal(mainBeatDue(reduced.snapshot.plan, reduced.snapshot.plan.actCount + 1), "conclusion");
      const conclusionBeat = reduceArc(reduced.snapshot, arcResponse(), {
        direction: { kind: "main_beat", threadId: "thread:1", beat: "conclusion" },
      });
      assert.equal(conclusionBeat.ok, true, JSON.stringify(conclusionBeat));
      assert.equal(conclusionBeat.chapterEnd, null);
      assert.equal(conclusionBeat.snapshot.plan.mainConclusionDue, false);
      assert.equal(conclusionBeat.snapshot.plan.threads[0].stage, "finale");
      assert.equal(conclusionBeat.snapshot.plan.threads[0].conclusionDeliveredAct, 7);
    } else {
      assert.equal(reduced.chapterEnd, null, "a player close waits for the aftermath turn");
      assert.equal(reduced.snapshot.plan.chapter, 1, stage);
      assert.equal(reduced.snapshot.plan.mainVacant, true, stage);
      assert.equal(reduced.snapshot.plan.pendingChapterEnd, "thread:1", stage);
      assert.equal(reduced.snapshot.plan.closeHow, "Recap.", stage);
      assert.equal(reduced.snapshot.plan.threads.length, 0, stage);
      const aftermath = reduceArc(reduced.snapshot, arcResponse(), {
        direction: { kind: "aftermath" },
      });
      assert.equal(aftermath.ok, true, JSON.stringify(aftermath));
      assert.equal(aftermath.chapterEnd, 1, stage);
      assert.equal(aftermath.snapshot.plan.chapter, 2, stage);
      assert.equal(aftermath.snapshot.plan.pendingChapterEnd, null, stage);
      assert.equal(aftermath.snapshot.plan.closeHow, null, stage);
    }
  }

  for (const stage of ["open", "turned", "finale"]) {
    const thread = fullThread({
      stage,
      stageAct: stage === "open" ? 0 : 2,
      conclusionDeliveredAct: stage === "finale" ? 4 : 0,
    });
    const parent = arcSnapshot(arcPlan({ threads: [thread], actCount: 5 }), {
      storyPoint: 6,
      counters: { quest: 1 },
      quests: [
        {
          id: "quest:1",
          title: "Linked quest",
          kind: "side",
          status: "active",
          objective: "Finish.",
          involvedIds: [],
          threadId: "thread:1",
          due: null,
          dueShownStoryPoint: null,
        },
      ],
    });
    const reduced = reduceArc(
      parent,
      arcResponse({ changes: { quests: [{ op: "update", id: "quest:1", changes: { status: "failed" } }] } }),
    );
    assert.equal(reduced.ok, true, `${stage}: ${JSON.stringify(reduced)}`);
    if (stage === "finale") {
      assert.equal(reduced.chapterEnd, null);
      assert.equal(reduced.snapshot.plan.threads.length, 0);
      assert.equal(reduced.snapshot.plan.pendingChapterEnd, "thread:1");
      assert.equal(reduced.snapshot.quests[0].threadId, "thread:1");
      const aftermath = reduceArc(reduced.snapshot, arcResponse(), {
        direction: { kind: "aftermath" },
      });
      assert.equal(aftermath.ok, true, JSON.stringify(aftermath));
      assert.equal(aftermath.chapterEnd, 1);
      assert.equal(aftermath.snapshot.plan.pendingChapterEnd, null);
      assert.equal(aftermath.snapshot.plan.closeHow, null);
      assert.equal(aftermath.snapshot.quests[0].threadId, undefined);
    } else {
      assert.equal(reduced.chapterEnd, null, `terminal quest does not close main at ${stage}`);
      assert.equal(reduced.snapshot.plan.threads.length, 1);
      assert.equal(reduced.snapshot.quests[0].threadId, "thread:1");
    }
  }

  const mainAndSide = arcPlan({
    threads: [
      fullThread({ stage: "finale", stageAct: 2, conclusionDeliveredAct: 4 }),
      fullThread({ id: "thread:2", title: "Side thread" }),
    ],
    actCount: 5,
  });
  const pendingParent = arcSnapshot(mainAndSide, { storyPoint: 6 });
  const pendingClose = reduceArc(
    pendingParent,
    arcResponse({
      check: { ...ARC_OFFER },
      changes: { threads: { advanced: [], closed: ["thread:1"] } },
    }),
  );
  assert.equal(pendingClose.ok, true, JSON.stringify(pendingClose));
  assert.equal(pendingClose.chapterEnd, null);
  assert.equal(pendingClose.snapshot.plan.mainVacant, false);
  assert.equal(pendingClose.snapshot.plan.pendingChapterEnd, null);
  assert.equal(pendingClose.snapshot.plan.chapter, 1);
  assert.equal(
    pendingClose.notices.some((notice) => notice.code === "main_close_ignored"),
    true,
  );
  assert.deepEqual(
    pendingClose.snapshot.plan.threads.map((entry) => entry.id),
    ["thread:1", "thread:2"],
  );
  const pendingRoll = reduceArc(pendingClose.snapshot, arcResponse(), {
    kind: "roll",
    checkId: pendingClose.snapshot.pendingCheck.id,
  });
  assert.equal(pendingRoll.ok, true, JSON.stringify(pendingRoll));
  assert.equal(pendingRoll.chapterEnd, null);
  assert.equal(pendingRoll.snapshot.plan.chapter, 1);
  assert.equal(pendingRoll.snapshot.plan.mainVacant, false);
  assert.deepEqual(
    pendingRoll.snapshot.plan.threads.map((entry) => entry.id),
    ["thread:1", "thread:2"],
  );

  const turnedRows = [
    {
      name: "paused check",
      run: (parent) =>
        reduceArc(
          parent,
          arcResponse({
            check: { ...ARC_OFFER },
            changes: { threads: { advanced: [], closed: ["thread:1"] } },
          }),
        ),
    },
    {
      name: "Back off",
      run: (parent) => {
        const offer = reduceArc(parent, arcResponse({ check: { ...ARC_OFFER } }));
        assert.equal(offer.ok, true, JSON.stringify(offer));
        const backOffParent = {
          ...arcSnapshot(structuredClone(parent.plan), { storyPoint: parent.storyPoint }),
          pendingCheck: offer.snapshot.pendingCheck,
        };
        return reduceArc(
          backOffParent,
          arcResponse({ changes: { threads: { advanced: [], closed: ["thread:1"] } } }),
          { kind: "back_off", checkId: offer.snapshot.pendingCheck.id },
        );
      },
    },
  ];
  for (const row of turnedRows) {
    const parent = arcSnapshot(
      arcPlan({
        threads: [fullThread({ stage: "turned", stageAct: 2 })],
        actCount: 5,
      }),
      { storyPoint: 6 },
    );
    const reduced = row.run(parent);
    assert.equal(reduced.ok, true, `${row.name}: ${JSON.stringify(reduced)}`);
    assert.equal(reduced.chapterEnd, null, row.name);
    assert.equal(reduced.snapshot.plan.chapter, 1, row.name);
    assert.equal(reduced.snapshot.plan.mainVacant, false, row.name);
    assert.equal(reduced.snapshot.plan.pendingChapterEnd, null, row.name);
    assert.equal(reduced.snapshot.plan.closeHow, null, row.name);
    assert.equal(reduced.snapshot.plan.mainConclusionDue, true, row.name);
    assert.deepEqual(
      reduced.snapshot.plan.threads.map((entry) => entry.id),
      ["thread:1"],
      row.name,
    );
    assert.ok(
      reduced.notices.some((notice) => notice.code === "main_conclusion_due"),
      row.name,
    );
  }

  const failureParent = arcSnapshot(
    arcPlan({
      threads: [fullThread({ stage: "finale", stageAct: 22, conclusionDeliveredAct: 22 })],
      actCount: 30,
      closingDirectionAct: 30,
      finaleIdleActs: 4,
    }),
    {
      storyPoint: 30,
      pressures: [arcPressure({ lastMoveStoryPoint: 30 })],
      counters: { pressure: 1 },
    },
  );
  const failure = reduceArc(failureParent, arcResponse(), {
    direction: { kind: "world_resolves", threadId: "thread:1" },
    recordsFailed: true,
    notices: [],
  });
  assert.equal(failure.ok, true, JSON.stringify(failure));
  assert.equal(failure.chapterEnd, 1);
  assert.equal(failure.snapshot.plan.mainVacant, true);
  assert.equal(failure.snapshot.pressures[0].status, "resolved");
});

test("chapter end resolves the pressure, drops a pending move, and closes clues linked to the closed main", () => {
  const parent = arcSnapshot(
    arcPlan({
      actCount: 5,
      threads: [fullThread({ stage: "finale", stageAct: 2, conclusionDeliveredAct: 4 })],
    }),
    {
      storyPoint: 5,
      pressures: [arcPressure({ lastMoveStoryPoint: 1 })],
      counters: { pressure: 1, quest: 1, fact: 1 },
      quests: [
        {
          id: "quest:1",
          title: "Linked",
          kind: "side",
          status: "active",
          objective: "Try.",
          involvedIds: [],
          threadId: "thread:1",
          due: null,
          dueShownStoryPoint: null,
        },
      ],
      facts: [
        {
          id: "fact:1",
          text: "A clue about the linked quest.",
          kind: "clue",
          aboutId: "quest:1",
          status: "active",
          due: null,
          dueShownStoryPoint: null,
        },
      ],
    },
  );
  const reduced = reduceArc(
    parent,
    arcResponse({ usedComplication: false, changes: { threads: { advanced: [], closed: ["thread:1"] } } }),
    { direction: { kind: "world_resolves", threadId: "thread:1" } },
  );
  assert.equal(reduced.ok, true, JSON.stringify(reduced));
  assert.equal(reduced.chapterEnd, 1);
  assert.equal(reduced.snapshot.plan.pendingChapterEnd, null);
  assert.equal(reduced.snapshot.plan.closeHow, null);
  assert.equal(reduced.snapshot.pressures[0].status, "resolved");
  assert.equal(reduced.snapshot.pendingMove, null);
  assert.equal(reduced.move.outcome, "superseded");
  assert.equal(reduced.snapshot.facts[0].status, "closed");
  assert.ok(reduced.notices.some((notice) => notice.code === "chapter_pending_move_dropped"));
  assert.ok(reduced.notices.some((notice) => notice.code === "chapter_facts_closed"));
  assert.ok(
    reduced.operations.pressures.some(
      (entry) => entry.op === "update" && entry.id === "pressure:1" && entry.changes.status === "resolved",
    ),
  );
  assert.ok(
    reduced.operations.facts.some(
      (entry) => entry.op === "close" && entry.id === "fact:1" && entry.reason === "chapter_end",
    ),
  );
});

test("clue facts stay active through a deferred chapter end and close once at the Roll, clearing the failed Replan stamp", () => {
  const parent = arcSnapshot(
    arcPlan({
      actCount: 5,
      lastReplanAttemptStoryPoint: 4,
      planOutputExhaustedAct: null,
      threads: [fullThread({ stage: "finale", stageAct: 2, conclusionDeliveredAct: 4 })],
    }),
    {
      storyPoint: 5,
      counters: { quest: 1, fact: 1 },
      quests: [
        {
          id: "quest:1",
          title: "Linked",
          kind: "side",
          status: "active",
          objective: "Try.",
          involvedIds: [],
          threadId: "thread:1",
          due: null,
          dueShownStoryPoint: null,
        },
      ],
      facts: [
        {
          id: "fact:1",
          text: "A clue about the linked quest.",
          kind: "clue",
          aboutId: "quest:1",
          status: "active",
          due: null,
          dueShownStoryPoint: null,
        },
      ],
    },
  );
  const closed = reduceArc(
    parent,
    arcResponse({ recap: "Settled.", changes: { threads: { advanced: [], closed: ["thread:1"] } } }),
  );
  assert.equal(closed.ok, true, JSON.stringify(closed));
  assert.equal(closed.chapterEnd, null);
  assert.equal(closed.snapshot.plan.pendingChapterEnd, "thread:1");
  assert.equal(closed.snapshot.quests[0].threadId, "thread:1");
  assert.equal(closed.snapshot.facts[0].status, "active");
  assert.equal(
    closed.operations.facts.some((entry) => entry.op === "close"),
    false,
  );
  assert.equal(closed.snapshot.plan.lastReplanAttemptStoryPoint, 4);
  const pending = reduceArc(closed.snapshot, arcResponse({ check: { ...ARC_OFFER } }));
  assert.equal(pending.ok, true, JSON.stringify(pending));
  assert.equal(pending.chapterEnd, null);
  assert.equal(pending.snapshot.plan.pendingChapterEnd, "thread:1");
  assert.equal(pending.snapshot.quests[0].threadId, "thread:1");
  assert.equal(pending.snapshot.facts[0].status, "active");
  assert.equal(pending.snapshot.plan.lastReplanAttemptStoryPoint, 4);
  const roll = reduceArc(pending.snapshot, arcResponse(), {
    kind: "roll",
    checkId: pending.snapshot.pendingCheck.id,
  });
  assert.equal(roll.ok, true, JSON.stringify(roll));
  assert.equal(roll.chapterEnd, 1);
  assert.equal(roll.snapshot.plan.pendingChapterEnd, null);
  assert.equal(roll.snapshot.plan.closeHow, null);
  assert.equal(roll.snapshot.plan.lastReplanAttemptStoryPoint, null);
  assert.equal(roll.snapshot.quests[0].threadId, undefined);
  assert.equal(roll.snapshot.facts[0].status, "closed");
  assert.deepEqual(
    roll.operations.facts.filter((entry) => entry.op === "close" && entry.id === "fact:1"),
    [{ op: "close", id: "fact:1", reason: "chapter_end" }],
  );
  const after = reduceArc(roll.snapshot, arcResponse());
  assert.equal(after.ok, true, JSON.stringify(after));
  assert.equal(after.chapterEnd, null);
  assert.equal(
    after.operations.facts.some((entry) => entry.op === "close"),
    false,
  );
});

test("chapter-end move drops leave a valid Turn for deferred and missing stored outcomes", () => {
  const parent = () => {
    const snapshot = arcSnapshot(
      arcPlan({
        actCount: 4,
        mainVacant: true,
        pendingChapterEnd: "thread:1",
        closeHow: "Choice.",
        threads: [],
      }),
      {
        storyPoint: 5,
        pressures: [arcPressure({ lastMoveStoryPoint: 1 })],
        counters: { pressure: 1 },
      },
    );
    snapshot.pendingMove = {
      id: "move:5:pressure:1",
      pressureId: "pressure:1",
      text: "One.",
      selectedStoryPoint: 5,
      deliveries: 0,
    };
    return snapshot;
  };
  const easy = checkTierFields("easy", { stake: "Finish", onMiss: "Miss" });
  const rawRecords = {
    recap: "Recap.",
    usedComplication: false,
    scene: { location: "Dock", present: ["player"] },
    npcs: [],
    quests: [],
    facts: [],
    pressures: [],
    suggestions: [],
  };
  const now = "2026-12-17T00:00:00.000Z";
  const model = {
    modelName: "fixture",
    providerImplementation: "fixture",
    usage: { promptTokens: null, outputTokens: null, reasoningTokens: null },
    latencyMs: 0,
    finishReason: "stop",
    repairAttempted: false,
    repairSucceeded: false,
    promptCharacters: 0,
    promptTokenBudget: null,
    promptCuts: [],
    rawOutputs: [],
  };
  const validateReduced = (reduced, expectedOutcome) => {
    assert.equal(reduced.ok, true, JSON.stringify(reduced));
    assert.equal(reduced.move?.outcome, expectedOutcome);
    assert.equal(reduced.snapshot.pendingMove, null);
    assert.equal(reduced.chapterEnd, 1);
    assert.equal(reduced.snapshot.plan.pendingChapterEnd, null);
    assert.equal(reduced.snapshot.plan.closeHow, null);
    const request = {
      kind: "act",
      parentRequestId: "req-parent",
      expectedHeadRequestId: "req-parent",
      regenerateTargetRequestId: null,
      action: { kind: "do", text: "Finish the chapter." },
    };
    const turn = {
      schemaVersion: SAVE_VERSION,
      id: "tavola:turn:00000000-0000-4000-8000-000000000003",
      campaignId: "tavola:campaign:00000000-0000-4000-8000-000000000001",
      parentId: "tavola:turn:00000000-0000-4000-8000-000000000002",
      kind: "act",
      requestId: "req-act",
      requestHash: sha256(canonicalJson(request)),
      request,
      storyPoint: reduced.snapshot.storyPoint,
      rulesVersion: SAVE_VERSION,
      response: {
        prose: "Prose.",
        recap: "Recap.",
        suggestions: [],
        check: reduced.response.check,
      },
      roll: reduced.roll,
      backOff: null,
      move: reduced.move,
      operations: reduced.operations,
      notices: reduced.notices,
      model,
      records: { status: "applied", model, failureCode: null },
      checkDecision: { status: "check", model, failureCode: null },
      planCall: null,
      push: null,
      direction: null,
      chapterEnd: reduced.chapterEnd,
      chapterCard: {
        chapter: reduced.chapterEnd,
        story: 1,
        storyChapter: reduced.chapterEnd,
        storyEnd: false,
        recaps: ["Recap."],
        choice: "Choice.",
      },
      chapterReplanCopy: null,
      timing: { requestedAt: now, startedAt: now, proseReadyAt: now },
      stateAfter: reduced.snapshot,
      createdAt: now,
    };
    const validated = validateTurnDocument(turn);
    assert.equal(validated.ok, true, JSON.stringify(validated.errors));
  };

  const target = actOutcome({
    raw: rawRecords,
    probeId: "req-chapter-move",
    rngKey: ARC_RNG,
    parent: parent(),
    storyPoint: 6,
    rulesVersion: SAVE_VERSION,
    seed: ARC_SEED,
    sha256,
    decidedCheck: easy,
  });
  validateReduced(target, "superseded");
  const regenerated = actOutcome({
    raw: rawRecords,
    probeId: "req-chapter-move-copy",
    rngKey: ARC_RNG,
    parent: parent(),
    storyPoint: 6,
    rulesVersion: SAVE_VERSION,
    seed: ARC_SEED,
    sha256,
    regeneration: {
      copiedCheck: null,
      copiedActRoll: { offer: target.response.check, roll: target.roll },
      storedMove: {
        id: "move:5:pressure:1",
        pressureId: "pressure:1",
        text: "One.",
        delivery: 1,
        outcome: "missing",
      },
    },
  });
  validateReduced(regenerated, "superseded");
});

test("world_resolves direction and new plan state survive validation, regeneration, branch copies, and chapter start resets", () => {
  const parentPlan = arcPlan({
    threads: [fullThread({ stage: "finale", stageAct: 22, conclusionDeliveredAct: 22 })],
    actCount: 32,
    closingDirectionAct: 30,
    finaleIdleActs: 4,
  });
  const parent = arcSnapshot(parentPlan, { storyPoint: 33 });
  const first = reduceArc(parent, arcResponse(), {
    direction: { kind: "world_resolves", threadId: "thread:1" },
  });
  assert.equal(first.ok, true, JSON.stringify(first));
  assert.equal(first.chapterEnd, 1);
  const regenerated = reduceArc(parent, arcResponse(), {
    direction: { kind: "world_resolves", threadId: "thread:1" },
    regeneration: { copiedCheck: null, storedMove: null },
  });
  assert.equal(regenerated.ok, true, JSON.stringify(regenerated));
  assert.deepEqual(regenerated.snapshot, first.snapshot, "regeneration is deterministic for world_resolves");

  const branchParent = arcSnapshot(
    arcPlan({
      threads: [fullThread({ stage: "finale", stageAct: 22, conclusionDeliveredAct: 22 })],
      actCount: 31,
      closingDirectionAct: 30,
      finaleIdleActs: 3,
    }),
    { storyPoint: 31 },
  );
  const branchA = reduceArc(structuredClone(branchParent), arcResponse());
  const branchB = reduceArc(structuredClone(branchParent), arcResponse());
  assert.equal(branchA.ok, true, JSON.stringify(branchA));
  assert.deepEqual(branchA.snapshot, branchB.snapshot);
  assert.equal(branchA.snapshot.plan.finaleIdleActs, 4);

  const backupSnapshot = JSON.parse(JSON.stringify(first.snapshot));
  assert.equal(validateWorldSnapshot(backupSnapshot).ok, true, "backup snapshot keeps the new plan state");
  const invalidBackup = JSON.parse(JSON.stringify(first.snapshot));
  invalidBackup.plan.finaleIdleActs = 5;
  assert.equal(validateWorldSnapshot(invalidBackup).ok, false);

  const now = "2026-12-17T00:00:00.000Z";
  const model = {
    modelName: "fixture",
    providerImplementation: "fixture",
    usage: { promptTokens: null, outputTokens: null, reasoningTokens: null },
    latencyMs: 0,
    finishReason: "stop",
    repairAttempted: false,
    repairSucceeded: false,
    promptCharacters: 0,
    promptTokenBudget: null,
    promptCuts: [],
    rawOutputs: [],
  };
  const request = {
    kind: "act",
    parentRequestId: "req-parent",
    expectedHeadRequestId: "req-parent",
    regenerateTargetRequestId: null,
    action: { kind: "do", text: "Let the world decide." },
  };
  const turn = {
    schemaVersion: SAVE_VERSION,
    id: "tavola:turn:00000000-0000-4000-8000-000000000003",
    campaignId: "tavola:campaign:00000000-0000-4000-8000-000000000001",
    parentId: "tavola:turn:00000000-0000-4000-8000-000000000002",
    kind: "act",
    requestId: "req-act",
    requestHash: sha256(canonicalJson(request)),
    request,
    storyPoint: first.snapshot.storyPoint,
    rulesVersion: SAVE_VERSION,
    response: { prose: "Prose.", recap: "Recap.", suggestions: [] },
    roll: null,
    backOff: null,
    move: first.move,
    operations: first.operations,
    notices: first.notices,
    model,
    records: { status: "applied", model, failureCode: null },
    checkDecision: { status: "none", model, failureCode: null },
    planCall: null,
    push: null,
    direction: { kind: "world_resolves", threadId: "thread:1" },
    chapterEnd: first.chapterEnd,
    chapterCard: {
      chapter: first.chapterEnd,
      story: 1,
      storyChapter: first.chapterEnd,
      storyEnd: false,
      recaps: ["Recap."],
      choice: null,
    },
    chapterReplanCopy: null,
    timing: { requestedAt: now, startedAt: now, proseReadyAt: now },
    stateAfter: first.snapshot,
    createdAt: now,
  };
  const validatedTurn = validateTurnDocument(turn);
  assert.equal(validatedTurn.ok, true, JSON.stringify(validatedTurn.errors));

  const stalePlan = arcPlan({
    mainVacant: true,
    closingDirectionAct: 10,
    finaleIdleActs: 4,
    mainConclusionDue: true,
    threads: [fullThread({ id: "thread:2", title: "In-play side", inPlay: true })],
  });
  const chapterReset = parseChapterReplanResponse(
    {
      threads: [
        {
          title: "Next main",
          objective: "Next objective",
          lead: "Next lead",
          secret: "Next secret",
          turn: "Next turn",
          conclusion: "Next conclusion",
        },
      ],
    },
    {
      plan: stalePlan,
      counters: { npc: 0, quest: 0, pressure: 0, fact: 0, thread: 2 },
      actCount: 11,
      rules: RULES,
    },
  );
  assert.equal(chapterReset.ok, true, JSON.stringify(chapterReset));
  assert.equal(chapterReset.application.plan.closingDirectionAct, 0);
  assert.equal(chapterReset.application.plan.finaleIdleActs, 0);
  assert.equal(chapterReset.application.plan.mainConclusionDue, false);
  const promoted = promoteSideToMain(stalePlan, "thread:2", 11);
  assert.equal(promoted.promoted, true);
  assert.equal(promoted.plan.closingDirectionAct, 0);
  assert.equal(promoted.plan.finaleIdleActs, 0);
  assert.equal(promoted.plan.mainConclusionDue, false);
});

test("Replan reinsertion drops new threads first and keeps the main and in-play sides", () => {
  const parentPlan = arcPlan({
    actCount: 10,
    threads: [
      fullThread(),
      fullThread({ id: "thread:2", title: "Side A", inPlay: true }),
      fullThread({ id: "thread:3", title: "Side B", inPlay: true }),
    ],
  });
  const parsed = parseReplanResponse(
    {
      threads: [
        { id: "thread:1", title: "Main thread", objective: "Main objective", lead: "Main lead" },
        {
          title: "New side",
          objective: "New objective",
          lead: "New lead",
          secret: "New secret",
          turn: "New turn",
          conclusion: "New conclusion",
        },
        { id: "thread:2", title: "Side A", objective: "Side A objective", lead: "Side A lead" },
      ],
    },
    {
      plan: parentPlan,
      quests: [],
      counters: { npc: 0, quest: 0, pressure: 0, fact: 0, thread: 3 },
      actCount: 11,
      trigger: "cold",
      rules: RULES,
    },
  );
  assert.equal(parsed.ok, true, JSON.stringify(parsed));
  assert.deepEqual(
    parsed.application.plan.threads.map((entry) => entry.id),
    ["thread:1", "thread:2", "thread:3"],
  );
  assert.deepEqual(parsed.application.newIds, []);
  assert.deepEqual(parsed.application.closedIds, []);
  assert.deepEqual(parsed.application.reinsertedIds, ["thread:3"]);
});

test("Replan enforcement keeps the main at index 0, locks its title and arcs, and restores an omitted in-play side with a notice", () => {
  const parentPlan = arcPlan({
    actCount: 10,
    idleActs: 2,
    threads: [
      fullThread({ objective: "Old objective", lastProgressAct: 2, inPlay: true }),
      fullThread({ id: "thread:2", title: "Side", objective: "Side objective", inPlay: true }),
      fullThread({ id: "thread:3", title: "Other side", objective: "Other objective", inPlay: true }),
    ],
  });
  const parsed = parseReplanResponse(
    {
      threads: [
        { id: "thread:2", title: "Side", objective: "Side objective", lead: "Main lead" },
        {
          id: "thread:1",
          title: "Edited title",
          objective: "New objective",
          lead: "New lead",
          secret: "Edited secret",
          turn: "Edited turn",
          conclusion: "Edited conclusion",
        },
      ],
    },
    {
      plan: parentPlan,
      quests: [],
      counters: { npc: 0, quest: 0, pressure: 0, fact: 0, thread: 3 },
      actCount: 11,
      trigger: "cold",
      rules: RULES,
    },
  );
  assert.equal(parsed.ok, true, JSON.stringify(parsed));
  const main = parsed.application.plan.threads[0];
  assert.equal(main.id, "thread:1");
  assert.equal(main.title, "Main thread");
  assert.equal(main.objective, "New objective");
  assert.equal(main.secret, "Main secret");
  assert.equal(main.turn, "Main turn");
  assert.equal(main.conclusion, "Main conclusion");
  assert.deepEqual(
    parsed.application.plan.threads.map((entry) => entry.id),
    ["thread:1", "thread:2", "thread:3"],
  );
  assert.deepEqual(parsed.application.reinsertedIds, ["thread:3"]);
  assert.deepEqual(parsed.application.closedIds, []);

  const parent = arcSnapshot(parentPlan, { storyPoint: 10 });
  const reduced = reduceArc(parent, arcResponse(), {
    plan: { mode: "replan", application: parsed.application },
  });
  assert.equal(reduced.ok, true, JSON.stringify(reduced));
  assert.ok(reduced.notices.some((notice) => notice.code === "replan_thread_restored"));
  assert.equal(reduced.snapshot.plan.threads[0].id, "thread:1");
});

test("chapter Replan parser reuses an in-play side, restarts it at open, and reports missing pressure", () => {
  const parentPlan = arcPlan({
    actCount: 10,
    mainVacant: true,
    threads: [
      fullThread({ id: "thread:2", title: "In-play side", inPlay: true, stage: "turned", stageAct: 4 }),
      fullThread({ id: "thread:3", title: "Unplayed side", inPlay: false }),
    ],
  });
  const context = {
    plan: parentPlan,
    counters: { npc: 0, quest: 0, pressure: 0, fact: 0, thread: 3 },
    actCount: 11,
    rules: RULES,
  };
  const reused = parseChapterReplanResponse(
    {
      threads: [
        {
          id: "thread:2",
          title: "Next main",
          objective: "Next objective",
          lead: "Next lead",
          secret: "Next secret",
          turn: "Next turn",
          conclusion: "Next conclusion",
        },
      ],
    },
    context,
  );
  assert.equal(reused.ok, true, JSON.stringify(reused));
  const plan = reused.application.plan;
  assert.equal(reused.application.reusedMainId, "thread:2");
  assert.equal(plan.mainVacant, false);
  assert.equal(plan.chapterStartAct, 11);
  const main = plan.threads[0];
  assert.equal(main.id, "thread:2");
  assert.equal(main.stage, "open");
  assert.equal(main.stageAct, 11);
  assert.equal(main.conclusionDeliveredAct, 0);
  assert.equal(main.inPlay, true);
  assert.deepEqual(reused.application.closedIds, ["thread:3"]);
  assert.equal(reused.application.pressure, null);
  assert.equal(reused.application.pressureMissing, true);

  const fresh = parseChapterReplanResponse(
    {
      threads: [
        {
          title: "New main",
          objective: "Find the answer.",
          lead: "A clue",
          secret: "Hidden answer.",
          turn: "The clue changes meaning.",
          conclusion: "Choose one of two offers.",
        },
      ],
      pressures: [
        {
          name: "New pressure",
          goal: "Close the harbor",
          sign: "Bells ring",
          consequence: "The harbor closes.",
          moves: ["One.", "Two.", "Three.", "Four."],
        },
      ],
    },
    context,
  );
  assert.equal(fresh.ok, true, JSON.stringify(fresh));
  assert.equal(fresh.application.plan.threads[0].id, "thread:4");
  assert.equal(fresh.application.pressureMissing, false);
  assert.equal(fresh.application.pressure?.name, "New pressure");
  assert.deepEqual(fresh.application.closedIds, ["thread:2", "thread:3"]);

  const notInPlay = parseChapterReplanResponse(
    {
      threads: [
        {
          id: "thread:3",
          title: "Bad main",
          objective: "Objective",
          lead: "Lead",
          secret: "Secret",
          turn: "Turn",
          conclusion: "Conclusion",
        },
      ],
    },
    context,
  );
  assert.equal(notInPlay.ok, true, JSON.stringify(notInPlay));
  assert.equal(notInPlay.application.reusedMainId, null);
  assert.equal(notInPlay.application.plan.threads[0].id, "thread:4");
  assert.ok(
    notInPlay.application.notices.some((notice) => notice.code === "chapter_main_id_ignored"),
    "a non-in-play id is ignored and the main gets a new code id",
  );
});

test("chapter Replan retains id-only and partial existing side threads with cold Replan field merging", () => {
  const plan = arcPlan({
    actCount: 10,
    mainVacant: true,
    threads: [
      fullThread({
        id: "thread:2",
        title: "Lanternwatch contracts",
        objective: "Old objective two",
        lead: "Old lead two",
        contact: "Old contact two",
        secret: "Old secret two",
        turn: "Old turn two",
        conclusion: "Old conclusion two",
        stage: "turned",
        stageAct: 5,
        lastPushAct: 6,
        conclusionDeliveredAct: 4,
        lastProgressStoryPoint: 7,
        lastProgressAct: 8,
        pushes: 2,
        inPlay: true,
      }),
      fullThread({
        id: "thread:3",
        title: "Borrowed signet",
        objective: "Old objective three",
        lead: "Old lead three",
        stage: "open",
        stageAct: 3,
        lastPushAct: 4,
        lastProgressStoryPoint: 5,
        lastProgressAct: 6,
        pushes: 1,
        inPlay: true,
      }),
    ],
  });
  const context = {
    plan,
    counters: { npc: 0, quest: 0, pressure: 0, fact: 0, thread: 3 },
    actCount: 11,
    rules: RULES,
  };
  const main = {
    title: "Next main",
    objective: "Next objective",
    lead: "Next lead",
    secret: "Next secret",
    turn: "Next turn",
    conclusion: "Next conclusion",
  };
  const rows = [
    {
      name: "id-only sides keep old values",
      sides: [{ id: "thread:2" }, { id: "thread:3" }],
      check: (threads) => {
        assert.equal(threads[1].id, "thread:2");
        assert.equal(threads[1].title, "Lanternwatch contracts");
        assert.equal(threads[1].objective, "Old objective two");
        assert.equal(threads[1].lead, "Old lead two");
        assert.equal(threads[1].contact, "Old contact two");
        assert.equal(threads[1].secret, "Old secret two");
        assert.equal(threads[1].turn, "Old turn two");
        assert.equal(threads[1].conclusion, "Old conclusion two");
        assert.equal(threads[1].inPlay, true);
        assert.equal(threads[1].stage, "turned");
        assert.equal(threads[1].stageAct, 5);
        assert.equal(threads[1].lastPushAct, 6);
        assert.equal(threads[1].conclusionDeliveredAct, 4);
        assert.equal(threads[1].lastProgressStoryPoint, 7);
        assert.equal(threads[1].lastProgressAct, 8);
        assert.equal(threads[1].pushes, 0);
        assert.equal(threads[2].id, "thread:3");
        assert.equal(threads[2].title, "Borrowed signet");
        assert.equal(threads[2].objective, "Old objective three");
        assert.equal(threads[2].stage, "open");
        assert.equal(threads[2].stageAct, 3);
        assert.equal(threads[2].lastPushAct, 4);
        assert.equal(threads[2].lastProgressStoryPoint, 5);
        assert.equal(threads[2].lastProgressAct, 6);
        assert.equal(threads[2].pushes, 0);
      },
    },
    {
      name: "sides with objective and lead but no title survive and keep the title",
      sides: [
        { id: "thread:2", objective: "New objective two", lead: "New lead two" },
        { id: "thread:3", objective: "New objective three", lead: "New lead three" },
      ],
      check: (threads) => {
        assert.equal(threads[1].title, "Lanternwatch contracts");
        assert.equal(threads[1].objective, "New objective two");
        assert.equal(threads[1].lead, "New lead two");
        assert.equal(threads[1].contact, "Old contact two");
        assert.equal(threads[1].secret, "Old secret two");
        assert.equal(threads[1].turn, "Old turn two");
        assert.equal(threads[1].conclusion, "Old conclusion two");
        assert.equal(threads[1].stage, "turned");
        assert.equal(threads[1].stageAct, 5);
        assert.equal(threads[1].lastPushAct, 6);
        assert.equal(threads[1].lastProgressStoryPoint, 7);
        assert.equal(threads[1].lastProgressAct, 8);
        assert.equal(threads[1].pushes, 0);
        assert.equal(threads[2].title, "Borrowed signet");
        assert.equal(threads[2].objective, "New objective three");
        assert.equal(threads[2].lead, "New lead three");
        assert.equal(threads[2].stage, "open");
        assert.equal(threads[2].stageAct, 3);
        assert.equal(threads[2].lastPushAct, 4);
        assert.equal(threads[2].lastProgressStoryPoint, 5);
        assert.equal(threads[2].lastProgressAct, 6);
        assert.equal(threads[2].pushes, 0);
      },
    },
    {
      name: "given optional text updates and empty or omitted text keeps the old value",
      sides: [
        { id: "thread:2", secret: "New secret two", contact: "  " },
        { id: "thread:3", title: "New title three", conclusion: "New conclusion three" },
      ],
      check: (threads) => {
        assert.equal(threads[1].title, "Lanternwatch contracts");
        assert.equal(threads[1].contact, "Old contact two");
        assert.equal(threads[1].secret, "New secret two");
        assert.equal(threads[1].turn, "Old turn two");
        assert.equal(threads[2].title, "New title three");
        assert.equal(threads[2].objective, "Old objective three");
        assert.equal(threads[2].conclusion, "New conclusion three");
      },
    },
  ];
  for (const row of rows) {
    const parsed = parseChapterReplanResponse({ threads: [main, ...row.sides] }, context);
    assert.equal(parsed.ok, true, `${row.name}: ${JSON.stringify(parsed)}`);
    assert.deepEqual(parsed.application.closedIds, [], row.name);
    assert.deepEqual(
      parsed.application.plan.threads.map((entry) => entry.id),
      ["thread:4", "thread:2", "thread:3"],
      row.name,
    );
    row.check(parsed.application.plan.threads);
  }

  const unknown = parseChapterReplanResponse(
    { threads: [main, { id: "thread:99" }, { id: "thread:2" }] },
    context,
  );
  assert.equal(unknown.ok, true, JSON.stringify(unknown));
  assert.deepEqual(
    unknown.application.plan.threads.map((entry) => entry.id),
    ["thread:4", "thread:2"],
  );
  assert.deepEqual(unknown.application.newIds, ["thread:4"]);
  assert.deepEqual(unknown.application.closedIds, ["thread:3"]);

  const incomplete = parseChapterReplanResponse(
    {
      threads: [
        main,
        { title: "New side without secret", objective: "O", lead: "L", turn: "T", conclusion: "C" },
        { id: "thread:3", title: 7 },
      ],
    },
    context,
  );
  assert.equal(incomplete.ok, true, JSON.stringify(incomplete));
  assert.deepEqual(
    incomplete.application.plan.threads.map((entry) => entry.id),
    ["thread:4"],
  );
  assert.deepEqual(incomplete.application.newIds, ["thread:4"]);
  assert.deepEqual(incomplete.application.closedIds, ["thread:2", "thread:3"]);
});

test("chapter Replan copy applies pressure, notices, and the chapter start transition; promotion fallback picks the most recently pushed side", () => {
  const parentPlan = arcPlan({
    actCount: 10,
    mainVacant: true,
    threads: [
      fullThread({ id: "thread:2", title: "Side A", inPlay: true, lastPushAct: 4, pushes: 1 }),
      fullThread({ id: "thread:3", title: "Side B", inPlay: true, lastPushAct: 8, pushes: 2 }),
    ],
  });
  const parent = arcSnapshot(parentPlan, { storyPoint: 10, counters: { pressure: 0, thread: 3 } });
  const promoted = promoteSideToMain(parentPlan, "thread:3", 11);
  assert.equal(promoted.promoted, true);
  assert.equal(promoted.plan.threads[0].id, "thread:3");
  assert.equal(promoted.plan.threads[0].stage, "open");
  assert.equal(promoted.plan.threads[0].stageAct, 11);
  assert.equal(promoted.plan.mainVacant, false);
  assert.equal(promoted.plan.chapterStartAct, 11);
  assert.equal(selectPromotionThread(parentPlan)?.id, "thread:3");

  const copyPlan = {
    ...promoted.plan,
    threads: promoted.plan.threads.map((entry) => ({ ...entry })),
  };
  const copy = {
    mode: "promote",
    plan: copyPlan,
    nextThreadCounter: 3,
    closedIds: [],
    pressureCreate: null,
    pressureNotice: null,
    dropped: [],
  };
  const reduced = reduceArc(parent, arcResponse(), {
    plan: { mode: "chapter_replan", copy },
  });
  assert.equal(reduced.ok, true, JSON.stringify(reduced));
  assert.equal(reduced.snapshot.plan.mainVacant, false);
  assert.equal(reduced.snapshot.plan.threads[0].id, "thread:3");
  assert.equal(reduced.snapshot.plan.chapterStartAct, 11);
  assert.ok(reduced.notices.some((notice) => notice.code === "chapter_replan_failed"));

  const replanParent = arcSnapshot(
    arcPlan({ actCount: 10, mainVacant: true, threads: [fullThread({ id: "thread:2", inPlay: true })] }),
    { storyPoint: 10, counters: { pressure: 1, thread: 2 }, pressures: [arcPressure()] },
  );
  const replanPlan = arcPlan({
    actCount: 10,
    chapter: 2,
    mainVacant: false,
    chapterStartAct: 11,
    story: 1,
    storyStartChapter: 1,
    storyChapters: 3,
    threads: [
      fullThread({
        id: "thread:3",
        title: "New chapter main",
        stage: "open",
        stageAct: 11,
        inPlay: false,
      }),
    ],
  });
  const pressureOp = {
    op: "create",
    id: "pressure:2",
    name: "Chapter two pressure",
    goal: "Goal",
    sign: "Sign",
    consequence: "Consequence",
    moves: ["One.", "Two.", "Three.", "Four."],
    status: "active",
    clock: { segments: 4, filled: 0 },
    cadence: 4,
    lastMoveStoryPoint: 11,
    nudgedStoryPoint: null,
  };
  const created = reduceArc(replanParent, arcResponse(), {
    plan: {
      mode: "chapter_replan",
      copy: {
        mode: "replan",
        plan: replanPlan,
        nextThreadCounter: 3,
        closedIds: ["thread:2"],
        pressureCreate: pressureOp,
        pressureNotice: null,
        dropped: [],
      },
    },
  });
  assert.equal(created.ok, true, JSON.stringify(created));
  assert.equal(created.snapshot.pressures.length, 2);
  assert.equal(created.snapshot.pressures[1].id, "pressure:2");
  assert.equal(created.snapshot.pressures[1].triggerShown, false);
  assert.equal(created.snapshot.plan.threads[0].id, "thread:3");
  assert.equal(created.snapshot.plan.chapter, 2);
  assert.ok(created.operations.pressures.some((entry) => entry.op === "create" && entry.id === "pressure:2"));

  const missing = reduceArc(replanParent, arcResponse(), {
    plan: {
      mode: "chapter_replan",
      copy: {
        mode: "replan",
        plan: replanPlan,
        nextThreadCounter: 3,
        closedIds: [],
        pressureCreate: null,
        pressureNotice: "missing",
        dropped: [],
      },
    },
  });
  assert.equal(missing.ok, true, JSON.stringify(missing));
  assert.ok(missing.notices.some((notice) => notice.code === "chapter_pressure_missing"));

  const resolvedPressures = Array.from({ length: 12 }, (_, index) =>
    arcPressure({
      id: `pressure:${index + 1}`,
      status: "resolved",
      lastMoveStoryPoint: 10,
    }),
  );
  const limitParent = arcSnapshot(
    arcPlan({
      actCount: 10,
      chapter: 2,
      mainVacant: true,
      threads: [fullThread({ id: "thread:2", inPlay: true })],
    }),
    {
      storyPoint: 10,
      counters: { pressure: 12, thread: 2 },
      pressures: resolvedPressures,
    },
  );
  const limit = reduceArc(limitParent, arcResponse(), {
    plan: {
      mode: "chapter_replan",
      copy: {
        mode: "replan",
        plan: replanPlan,
        nextThreadCounter: 3,
        closedIds: [],
        pressureCreate: { ...pressureOp, id: "pressure:13", lastMoveStoryPoint: 11 },
        pressureNotice: "limit",
        dropped: [],
      },
    },
  });
  assert.equal(limit.ok, true, JSON.stringify(limit));
  assert.equal(limit.snapshot.pressures.length, 12);
  assert.ok(limit.notices.some((notice) => notice.code === "chapter_pressure_limit"));
});

test("chapter card recaps take at most four public recaps and skip missing or duplicate entries", () => {
  assert.deepEqual(
    buildChapterCardRecaps([
      { key: "first", recap: "First act." },
      { key: "turn", recap: "Turn act." },
      { key: "missing", recap: "   " },
      { key: "closing", recap: "Closing act." },
    ]),
    ["First act.", "Turn act.", "Closing act."],
  );
  assert.deepEqual(
    buildChapterCardRecaps([
      { key: "first", recap: "First act." },
      { key: "first", recap: "First act again." },
      { key: "turn", recap: "Turn act." },
      { key: "conclusion", recap: "Conclusion act." },
      { key: "closing", recap: "Closing act." },
      { key: "extra", recap: "Extra act." },
    ]),
    ["First act.", "Turn act.", "Conclusion act.", "Closing act."],
  );
});

test("plan builders set addedAct for opening, kept, cold Replan, and chapter Replan threads, and snapshots validate its range", () => {
  const opening = openingPlanFromDraft(
    { hook: "Hook", opening: "Opening", threads: [thread(), thread({ title: "Side" })], pressures: [] },
    1,
  ).plan;
  assert.deepEqual(
    opening.threads.map((entry) => entry.addedAct),
    [0, 0],
  );

  const coldParent = structuredClone(opening);
  coldParent.actCount = 8;
  coldParent.threads[0].addedAct = 2;
  coldParent.threads[1].addedAct = 3;
  const cold = parseReplanResponse(
    {
      threads: [
        { id: "thread:1", title: "Open the river", objective: "Find who closed the locks.", lead: "Lead" },
        {
          title: "New side",
          objective: "New objective",
          lead: "New lead",
          secret: "New secret",
          turn: "New turn",
          conclusion: "New conclusion",
        },
      ],
    },
    {
      plan: coldParent,
      quests: [],
      counters: { npc: 0, quest: 0, pressure: 0, fact: 0, thread: 2 },
      actCount: 9,
      trigger: "cold",
      rules: RULES,
    },
  );
  assert.equal(cold.ok, true, JSON.stringify(cold));
  assert.equal(cold.application.plan.threads[0].id, "thread:1");
  assert.equal(cold.application.plan.threads[0].addedAct, 2);
  assert.equal(cold.application.plan.threads[1].addedAct, 9);

  const chapterParent = arcPlan({
    actCount: 11,
    mainVacant: true,
    threads: [
      fullThread({ id: "thread:2", title: "Side two", inPlay: true, addedAct: 2 }),
      fullThread({ id: "thread:3", title: "Side three", inPlay: true, addedAct: 3 }),
    ],
  });
  const chapterContext = {
    plan: chapterParent,
    counters: { npc: 0, quest: 0, pressure: 0, fact: 0, thread: 3 },
    actCount: 12,
    rules: RULES,
  };
  const reused = parseChapterReplanResponse(
    {
      threads: [
        {
          id: "thread:2",
          title: "Next main",
          objective: "Next objective",
          lead: "Next lead",
          secret: "Next secret",
          turn: "Next turn",
          conclusion: "Next conclusion",
        },
        { id: "thread:3" },
      ],
    },
    chapterContext,
  );
  assert.equal(reused.ok, true, JSON.stringify(reused));
  assert.equal(reused.application.plan.threads[0].id, "thread:2");
  assert.equal(reused.application.plan.threads[0].addedAct, 2);
  assert.equal(reused.application.plan.threads[1].id, "thread:3");
  assert.equal(reused.application.plan.threads[1].addedAct, 3);

  const fresh = parseChapterReplanResponse(
    {
      threads: [
        {
          title: "New main",
          objective: "Next objective",
          lead: "Next lead",
          secret: "Next secret",
          turn: "Next turn",
          conclusion: "Next conclusion",
        },
        { id: "thread:3" },
        {
          title: "New side",
          objective: "Side objective",
          lead: "Side lead",
          secret: "Side secret",
          turn: "Side turn",
          conclusion: "Side conclusion",
        },
      ],
    },
    chapterContext,
  );
  assert.equal(fresh.ok, true, JSON.stringify(fresh));
  assert.deepEqual(
    fresh.application.plan.threads.map((entry) => [entry.id, entry.addedAct]),
    [
      ["thread:4", 12],
      ["thread:3", 3],
      ["thread:5", 12],
    ],
  );
  assert.equal(promoteSideToMain(chapterParent, "thread:3", 12).plan.threads[0].addedAct, 3);

  const snapshot = arcSnapshot(opening);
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
  future.plan.actCount = 1;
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

test("chapter end trims lasting clues to the newest 40, closes linked old clues once, and leaves scene clues and other kinds", () => {
  const facts = [
    ...Array.from({ length: 60 }, (_, index) => ({
      id: `fact:${index + 1}`,
      text: `Lasting clue ${index + 1}.`,
      kind: "clue",
      aboutId: index === 0 ? "quest:1" : "quest:2",
      status: "active",
      due: null,
      dueShownStoryPoint: null,
    })),
    {
      id: "fact:61",
      text: "Scene clue.",
      kind: "clue",
      status: "active",
      due: null,
      dueShownStoryPoint: null,
    },
    {
      id: "fact:62",
      text: "Player clue.",
      kind: "clue",
      aboutId: "player",
      status: "active",
      due: null,
      dueShownStoryPoint: null,
    },
    {
      id: "fact:63",
      text: "Scene detail.",
      kind: "scene",
      status: "active",
      due: null,
      dueShownStoryPoint: null,
    },
    { id: "fact:64", text: "Debt.", kind: "debt", status: "active", due: null, dueShownStoryPoint: null },
    {
      id: "fact:65",
      text: "Promise.",
      kind: "promise",
      status: "active",
      due: null,
      dueShownStoryPoint: null,
    },
    {
      id: "fact:66",
      text: "Possession.",
      kind: "possession",
      status: "active",
      due: null,
      dueShownStoryPoint: null,
    },
    { id: "fact:67", text: "Injury.", kind: "injury", status: "active", due: null, dueShownStoryPoint: null },
    {
      id: "fact:68",
      text: "Condition.",
      kind: "condition",
      status: "active",
      due: null,
      dueShownStoryPoint: null,
    },
  ];
  const parent = arcSnapshot(
    arcPlan({
      actCount: 5,
      threads: [fullThread({ stage: "finale", stageAct: 2, conclusionDeliveredAct: 4 })],
    }),
    {
      storyPoint: 5,
      counters: { quest: 2, fact: 68 },
      quests: [
        {
          id: "quest:1",
          title: "Linked",
          kind: "side",
          status: "active",
          objective: "Try.",
          involvedIds: [],
          threadId: "thread:1",
          due: null,
          dueShownStoryPoint: null,
        },
        {
          id: "quest:2",
          title: "Unlinked",
          kind: "side",
          status: "active",
          objective: "Try.",
          involvedIds: [],
          due: null,
          dueShownStoryPoint: null,
        },
      ],
      facts,
    },
  );
  const closed = reduceArc(
    parent,
    arcResponse({ usedComplication: false, changes: { threads: { advanced: [], closed: ["thread:1"] } } }),
  );
  assert.equal(closed.ok, true, JSON.stringify(closed));
  assert.equal(closed.chapterEnd, null);
  const reduced = reduceArc(closed.snapshot, arcResponse(), { direction: { kind: "aftermath" } });
  assert.equal(reduced.ok, true, JSON.stringify(reduced));
  assert.equal(reduced.chapterEnd, 1);
  const snapshot = reduced.snapshot;
  const activeLasting = snapshot.facts.filter(
    (fact) =>
      fact.status === "active" &&
      fact.kind === "clue" &&
      (fact.aboutId === "npc:1" || fact.aboutId === "quest:1" || fact.aboutId === "quest:2"),
  );
  assert.equal(activeLasting.length, 40);
  assert.deepEqual(
    activeLasting.map((fact) => fact.id),
    Array.from({ length: 40 }, (_, index) => `fact:${index + 21}`),
  );
  for (let index = 1; index <= 20; index += 1) {
    assert.equal(snapshot.facts.find((fact) => fact.id === `fact:${index}`).status, "closed");
  }
  for (const id of ["fact:61", "fact:62", "fact:63", "fact:64", "fact:65", "fact:66", "fact:67", "fact:68"]) {
    assert.equal(snapshot.facts.find((fact) => fact.id === id).status, "active", id);
  }
  const chapterCloses = reduced.operations.facts.filter(
    (entry) => entry.op === "close" && entry.reason === "chapter_end",
  );
  assert.equal(chapterCloses.length, 20);
  assert.equal(new Set(chapterCloses.map((entry) => entry.id)).size, 20);
  assert.equal(chapterCloses.filter((entry) => entry.id === "fact:1").length, 1);
  const notices = reduced.notices.filter((notice) => notice.code === "chapter_facts_closed");
  assert.equal(notices.length, 1);
  assert.equal(notices[0].message, "Closed 20 clue facts at the chapter end.");
  assert.equal(snapshot.quests.find((quest) => quest.id === "quest:1").threadId, undefined);

  const unlinkedParent = arcSnapshot(
    arcPlan({
      actCount: 5,
      threads: [fullThread({ stage: "finale", stageAct: 2, conclusionDeliveredAct: 4 })],
    }),
    {
      storyPoint: 5,
      counters: { npc: 1, fact: 45 },
      npcs: [{ id: "npc:1", name: "Ferryman", knownToPlayer: true, status: "active" }],
      facts: Array.from({ length: 45 }, (_, index) => ({
        id: `fact:${index + 1}`,
        text: `Lasting clue ${index + 1}.`,
        kind: "clue",
        aboutId: "npc:1",
        status: "active",
        due: null,
        dueShownStoryPoint: null,
      })),
    },
  );
  const unlinkedClosed = reduceArc(
    unlinkedParent,
    arcResponse({ usedComplication: false, changes: { threads: { advanced: [], closed: ["thread:1"] } } }),
  );
  assert.equal(unlinkedClosed.ok, true, JSON.stringify(unlinkedClosed));
  assert.equal(unlinkedClosed.chapterEnd, null);
  const trimmed = reduceArc(unlinkedClosed.snapshot, arcResponse(), {
    direction: { kind: "aftermath" },
  });
  assert.equal(trimmed.ok, true, JSON.stringify(trimmed));
  assert.equal(trimmed.chapterEnd, 1);
  assert.equal(trimmed.snapshot.quests.length, 0);
  assert.equal(
    trimmed.snapshot.facts.filter((fact) => fact.status === "active" && fact.kind === "clue").length,
    40,
  );
  for (let index = 1; index <= 5; index += 1) {
    assert.equal(trimmed.snapshot.facts.find((fact) => fact.id === `fact:${index}`).status, "closed");
  }
  const unlinkedNotice = trimmed.notices.filter((notice) => notice.code === "chapter_facts_closed");
  assert.equal(unlinkedNotice.length, 1);
  assert.equal(unlinkedNotice[0].message, "Closed 5 clue facts at the chapter end.");
});

test("chapter-end clue trim waits for a deferred chapter end until the Roll", () => {
  const parent = arcSnapshot(
    arcPlan({
      actCount: 5,
      threads: [fullThread({ stage: "finale", stageAct: 2, conclusionDeliveredAct: 4 })],
    }),
    {
      storyPoint: 5,
      counters: { npc: 1, fact: 45 },
      npcs: [{ id: "npc:1", name: "Ferryman", knownToPlayer: true, status: "active" }],
      facts: Array.from({ length: 45 }, (_, index) => ({
        id: `fact:${index + 1}`,
        text: `Lasting clue ${index + 1}.`,
        kind: "clue",
        aboutId: "npc:1",
        status: "active",
        due: null,
        dueShownStoryPoint: null,
      })),
    },
  );
  const closed = reduceArc(
    parent,
    arcResponse({ changes: { threads: { advanced: [], closed: ["thread:1"] } } }),
  );
  assert.equal(closed.ok, true, JSON.stringify(closed));
  assert.equal(closed.chapterEnd, null);
  assert.equal(closed.snapshot.plan.pendingChapterEnd, "thread:1");
  const pending = reduceArc(closed.snapshot, arcResponse({ check: { ...ARC_OFFER } }));
  assert.equal(pending.ok, true, JSON.stringify(pending));
  assert.equal(pending.chapterEnd, null);
  assert.equal(pending.snapshot.plan.pendingChapterEnd, "thread:1");
  assert.equal(pending.snapshot.facts.filter((fact) => fact.status === "active").length, 45);
  assert.equal(
    pending.operations.facts.some((entry) => entry.op === "close"),
    false,
  );
  assert.equal(
    pending.notices.some((notice) => notice.code === "chapter_facts_closed"),
    false,
  );
  const roll = reduceArc(pending.snapshot, arcResponse(), {
    kind: "roll",
    checkId: pending.snapshot.pendingCheck.id,
  });
  assert.equal(roll.ok, true, JSON.stringify(roll));
  assert.equal(roll.chapterEnd, 1);
  assert.equal(roll.snapshot.facts.filter((fact) => fact.status === "active").length, 40);
  assert.equal(
    roll.operations.facts.filter((entry) => entry.op === "close" && entry.reason === "chapter_end").length,
    5,
  );
  const notices = roll.notices.filter((notice) => notice.code === "chapter_facts_closed");
  assert.equal(notices.length, 1);
  assert.equal(notices[0].message, "Closed 5 clue facts at the chapter end.");
});

test("holdAfterWin skips main_beat and push but keeps every other direction", () => {
  const base = {
    kind: "act",
    plan: arcPlan({ threads: [fullThread({ stageAct: 0 })], actCount: 5 }),
    pressures: [],
    actCount: 6,
    parentIdleActs: 2,
    hasCheckOffer: false,
    moveDelivered: false,
    ancestorMoveDelivered: false,
    pendingMoveOffer: false,
  };
  assert.deepEqual(selectTurnDirection(base), { kind: "push", threadId: "thread:1" });
  assert.equal(selectTurnDirection({ ...base, holdAfterWin: true }), null);

  const beatBase = {
    ...base,
    plan: arcPlan({ threads: [fullThread({ stageAct: 0 })], actCount: 11 }),
    actCount: 12,
  };
  assert.deepEqual(selectTurnDirection(beatBase), {
    kind: "main_beat",
    threadId: "thread:1",
    beat: "turn",
  });
  assert.equal(selectTurnDirection({ ...beatBase, holdAfterWin: true }), null);

  const trigger = arcPressure({ status: "triggered", triggerShown: false });
  assert.deepEqual(selectTurnDirection({ ...base, pressures: [trigger], holdAfterWin: true }), {
    kind: "pressure_trigger",
    pressureId: "pressure:1",
  });
  assert.deepEqual(
    selectTurnDirection({
      ...base,
      plan: arcPlan({ pendingChapterEnd: "thread:1" }),
      holdAfterWin: true,
    }),
    { kind: "aftermath" },
  );
  const finaleThread = fullThread({
    stage: "finale",
    stageAct: 22,
    conclusionDeliveredAct: 22,
  });
  assert.deepEqual(
    selectTurnDirection({
      ...base,
      plan: arcPlan({ threads: [finaleThread], actCount: 29 }),
      actCount: 30,
      holdAfterWin: true,
    }),
    { kind: "closing", threadId: "thread:1" },
  );
  assert.deepEqual(
    selectTurnDirection({
      ...base,
      plan: arcPlan({
        threads: [finaleThread],
        actCount: 32,
        closingDirectionAct: 30,
        finaleIdleActs: 4,
      }),
      actCount: 33,
      holdAfterWin: true,
    }),
    { kind: "world_resolves", threadId: "thread:1" },
  );
});

test("main-beat backstop fires 8 acts past the time-driven due point over closed push gates", () => {
  assert.equal(MAIN_BEAT_BACKSTOP_ACTS, 8);
  const base = {
    kind: "act",
    pressures: [],
    hasCheckOffer: false,
    moveDelivered: false,
    ancestorMoveDelivered: false,
    pendingMoveOffer: false,
  };

  // --- Open-stage turn beat: due at stageAct + 12, backstop at +20 ---
  // +7 past due (actCount 19, stageAct 0): backstop not yet, push gates closed -> null
  const openAt19 = arcPlan({ threads: [fullThread({ stage: "open", stageAct: 0 })], actCount: 18 });
  assert.equal(mainBeatBackstopDue(openAt19, 19), null);
  assert.equal(
    selectTurnDirection({
      ...base,
      plan: openAt19,
      actCount: 19,
      parentIdleActs: 0,
      holdAfterWin: true,
    }),
    null,
    "+7 past due with holdAfterWin: backstop has not reached +8",
  );
  // +8 past due (actCount 20, stageAct 0): backstop fires even with every push gate closed
  const openAt20 = arcPlan({ threads: [fullThread({ stage: "open", stageAct: 0 })], actCount: 19 });
  assert.equal(mainBeatBackstopDue(openAt20, 20), "turn");
  assert.deepEqual(
    selectTurnDirection({
      ...base,
      plan: openAt20,
      actCount: 20,
      parentIdleActs: 0,
      holdAfterWin: true,
      ancestorMoveDelivered: true,
      pendingMoveOffer: true,
    }),
    { kind: "main_beat", threadId: "thread:1", beat: "turn" },
    "+8 past due: backstop overrides holdAfterWin, idle-count, ancestor-move, pending-move",
  );
  // Backstop still requires an eligible fresh act
  assert.equal(
    selectTurnDirection({ ...base, plan: openAt20, actCount: 20, hasCheckOffer: true }),
    null,
    "backstop waits on a check offer",
  );
  assert.equal(
    selectTurnDirection({ ...base, plan: openAt20, actCount: 20, moveDelivered: true }),
    null,
    "backstop waits on a delivered move",
  );
  assert.equal(
    selectTurnDirection({ ...base, plan: openAt20, actCount: 20, kind: "roll" }),
    null,
    "backstop needs a fresh act, not a roll",
  );

  // --- Turned-stage conclusion approach: due at stageAct + 10, backstop at +18 ---
  const turnedAt17 = arcPlan({
    threads: [fullThread({ stage: "turned", stageAct: 0 })],
    actCount: 16,
  });
  assert.equal(mainBeatBackstopDue(turnedAt17, 17), null);
  assert.equal(
    selectTurnDirection({
      ...base,
      plan: turnedAt17,
      actCount: 17,
      parentIdleActs: 0,
      holdAfterWin: true,
    }),
    null,
    "+7 past time-driven due with holdAfterWin: backstop has not reached +8",
  );
  const turnedAt18 = arcPlan({
    threads: [fullThread({ stage: "turned", stageAct: 0 })],
    actCount: 17,
  });
  assert.equal(mainBeatBackstopDue(turnedAt18, 18), "conclusion");
  assert.deepEqual(
    selectTurnDirection({
      ...base,
      plan: turnedAt18,
      actCount: 18,
      parentIdleActs: 0,
      holdAfterWin: true,
      ancestorMoveDelivered: true,
      pendingMoveOffer: true,
    }),
    { kind: "main_beat", threadId: "thread:1", beat: "conclusion" },
    "+8 past time-driven due: backstop fires the conclusion approach over closed push gates",
  );

  // --- Higher-priority directions still win over the backstop ---
  const trigger = arcPressure({ status: "triggered", triggerShown: false });
  assert.deepEqual(
    selectTurnDirection({ ...base, plan: openAt20, actCount: 20, pressures: [trigger] }),
    { kind: "pressure_trigger", pressureId: "pressure:1" },
    "pressure_trigger beats the backstop",
  );
  assert.deepEqual(
    selectTurnDirection({
      ...base,
      plan: { ...openAt20, pendingChapterEnd: "thread:1" },
      actCount: 20,
    }),
    { kind: "aftermath" },
    "aftermath beats the backstop",
  );
  // due beats the backstop
  assert.deepEqual(
    selectTurnDirection({
      ...base,
      plan: openAt20,
      actCount: 20,
      time: { day: 2, part: "morning" },
      facts: [dueFact("fact:1", { day: 1, part: "evening" })],
      quests: [],
    }),
    { kind: "due", recordKind: "fact", recordId: "fact:1" },
    "due beats the backstop",
  );

  // --- Backstop does not fire ordinary pushes ---
  const noBeatDue = arcPlan({
    threads: [fullThread({ stage: "open", stageAct: 19 })],
    actCount: 19,
  });
  // actCount 20 - stageAct 19 = 1, far from any due point; push gates closed -> null
  assert.equal(
    selectTurnDirection({
      ...base,
      plan: noBeatDue,
      actCount: 20,
      parentIdleActs: 0,
      holdAfterWin: true,
    }),
    null,
    "backstop never fires an ordinary push",
  );

  // --- mainConclusionDue flag: conservative clock is the time-driven due point ---
  // mainConclusionDue true at actCount 5 (stageAct 0): normal push path handles it.
  // Backstop still keys off stageAct + mainConclusionBeatActs + 8 = 18, not the flag.
  const flagEarly = arcPlan({
    threads: [fullThread({ stage: "turned", stageAct: 0 })],
    actCount: 4,
    mainConclusionDue: true,
  });
  assert.equal(mainBeatBackstopDue(flagEarly, 5), null, "flag set early: backstop still waits for +18");
  assert.equal(mainBeatDue(flagEarly, 5), "conclusion", "flag makes the beat due via the normal path");
});

test("open-stage advanced flood still produces the turn beat and approach within backstop bounds", () => {
  // Simulates the soak finding: Records marks a thread advanced on every act
  // while main is open, which sets holdAfterWin and resets idleActs, closing
  // the push path. The backstop must still fire the turn beat by act 20 and
  // the approach within 18 acts of the turn beat.
  const base = {
    kind: "act",
    pressures: [],
    hasCheckOffer: false,
    moveDelivered: false,
    ancestorMoveDelivered: false,
    pendingMoveOffer: false,
  };

  // Every act from 1 to 19: advanced flood keeps holdAfterWin true and
  // parentIdleActs at 0, so the normal push path never fires the due turn beat.
  for (let actCount = 13; actCount <= 19; actCount += 1) {
    const plan = arcPlan({
      threads: [fullThread({ stage: "open", stageAct: 0 })],
      actCount: actCount - 1,
    });
    assert.equal(
      selectTurnDirection({
        ...base,
        plan,
        actCount,
        parentIdleActs: 0,
        holdAfterWin: true,
      }),
      null,
      `act ${actCount}: advanced flood blocks the normal push path`,
    );
  }
  // Act 20: backstop fires the turn beat despite the flood.
  const planAt20 = arcPlan({
    threads: [fullThread({ stage: "open", stageAct: 0 })],
    actCount: 19,
  });
  assert.deepEqual(
    selectTurnDirection({
      ...base,
      plan: planAt20,
      actCount: 20,
      parentIdleActs: 0,
      holdAfterWin: true,
    }),
    { kind: "main_beat", threadId: "thread:1", beat: "turn" },
    "act 20: backstop fires the turn beat over the advanced flood",
  );

  // After the turn beat lands at act 20, main is turned with stageAct 20.
  // The approach is due at stageAct + 10 = 30, backstop at stageAct + 18 = 38.
  // Flood continues: acts 30-37 blocked by push gates, act 38 backstop fires.
  for (let actCount = 30; actCount <= 37; actCount += 1) {
    const plan = arcPlan({
      threads: [fullThread({ stage: "turned", stageAct: 20 })],
      actCount: actCount - 1,
    });
    assert.equal(
      selectTurnDirection({
        ...base,
        plan,
        actCount,
        parentIdleActs: 0,
        holdAfterWin: true,
      }),
      null,
      `act ${actCount}: flood blocks the approach through the normal push path`,
    );
  }
  const planAt38 = arcPlan({
    threads: [fullThread({ stage: "turned", stageAct: 20 })],
    actCount: 37,
  });
  assert.deepEqual(
    selectTurnDirection({
      ...base,
      plan: planAt38,
      actCount: 38,
      parentIdleActs: 0,
      holdAfterWin: true,
    }),
    { kind: "main_beat", threadId: "thread:1", beat: "conclusion" },
    "act 38: backstop fires the conclusion approach over the continued flood",
  );
});

function dueFact(id, due, overrides = {}) {
  return {
    id,
    text: `Fact ${id}.`,
    kind: "promise",
    status: "active",
    due,
    dueShownStoryPoint: null,
    ...overrides,
  };
}

function dueQuest(id, due, overrides = {}) {
  return {
    id,
    title: `Quest ${id}.`,
    kind: "side",
    status: "active",
    objective: "Finish it.",
    involvedIds: [],
    due,
    dueShownStoryPoint: null,
    ...overrides,
  };
}

test("due direction priority, eligibility, ordering, overdue, closed, shown, and hold", () => {
  const openPlan = arcPlan({ threads: [fullThread({ stageAct: 0 })], actCount: 5 });
  const quietBase = {
    kind: "act",
    plan: arcPlan({ threads: [fullThread({ stageAct: 0 })], actCount: 0 }),
    pressures: [],
    actCount: 1,
    parentIdleActs: 0,
    hasCheckOffer: false,
    moveDelivered: false,
    ancestorMoveDelivered: false,
    pendingMoveOffer: false,
  };
  assert.equal(selectTurnDirection(quietBase), null);
  const now = { day: 2, part: "morning" };
  const overdue = { day: 1, part: "evening" };
  const future = { day: 3, part: "morning" };

  assert.deepEqual(
    selectTurnDirection({
      ...quietBase,
      time: now,
      facts: [dueFact("fact:1", overdue)],
      quests: [],
    }),
    { kind: "due", recordKind: "fact", recordId: "fact:1" },
  );
  assert.deepEqual(
    selectTurnDirection({
      ...quietBase,
      time: now,
      facts: [],
      quests: [dueQuest("quest:1", now)],
    }),
    { kind: "due", recordKind: "quest", recordId: "quest:1" },
  );
  assert.equal(
    selectTurnDirection({
      ...quietBase,
      time: now,
      facts: [dueFact("fact:1", future)],
      quests: [],
    }),
    null,
  );
  assert.equal(
    selectTurnDirection({
      ...quietBase,
      time: now,
      facts: [dueFact("fact:1", overdue, { status: "closed" })],
      quests: [],
    }),
    null,
  );
  assert.equal(
    selectTurnDirection({
      ...quietBase,
      time: now,
      facts: [],
      quests: [dueQuest("quest:1", overdue, { status: "resolved" })],
    }),
    null,
  );
  assert.equal(
    selectTurnDirection({
      ...quietBase,
      time: now,
      facts: [dueFact("fact:1", overdue, { dueShownStoryPoint: 3 })],
      quests: [],
    }),
    null,
  );

  const base = {
    kind: "act",
    plan: openPlan,
    pressures: [],
    actCount: 6,
    parentIdleActs: 2,
    hasCheckOffer: false,
    moveDelivered: false,
    ancestorMoveDelivered: false,
    pendingMoveOffer: false,
    time: now,
    facts: [dueFact("fact:1", overdue)],
    quests: [],
  };
  assert.deepEqual(selectTurnDirection(base), {
    kind: "due",
    recordKind: "fact",
    recordId: "fact:1",
  });
  assert.deepEqual(selectTurnDirection({ ...base, holdAfterWin: true }), {
    kind: "due",
    recordKind: "fact",
    recordId: "fact:1",
  });
  assert.equal(selectTurnDirection({ ...base, hasCheckOffer: true }), null);
  assert.equal(selectTurnDirection({ ...base, moveDelivered: true }), null);
  assert.equal(selectTurnDirection({ ...base, kind: "roll" }), null);
  assert.equal(selectTurnDirection({ ...base, kind: "back_off" }), null);
  assert.equal(selectTurnDirection({ ...base, kind: "correction" }), null);
  assert.equal(selectTurnDirection({ ...base, kind: "opening" }), null);

  const beatBase = {
    ...base,
    plan: arcPlan({ threads: [fullThread({ stageAct: 0 })], actCount: 11 }),
    actCount: 12,
  };
  assert.deepEqual(selectTurnDirection(beatBase), {
    kind: "due",
    recordKind: "fact",
    recordId: "fact:1",
  });

  const trigger = arcPressure({ status: "triggered", triggerShown: false });
  assert.deepEqual(selectTurnDirection({ ...base, pressures: [trigger] }), {
    kind: "pressure_trigger",
    pressureId: "pressure:1",
  });
  assert.deepEqual(selectTurnDirection({ ...base, plan: arcPlan({ pendingChapterEnd: "thread:1" }) }), {
    kind: "aftermath",
  });
  const finaleThread = fullThread({
    stage: "finale",
    stageAct: 22,
    conclusionDeliveredAct: 22,
  });
  assert.deepEqual(
    selectTurnDirection({
      ...base,
      plan: arcPlan({ threads: [finaleThread], actCount: 29 }),
      actCount: 30,
    }),
    { kind: "closing", threadId: "thread:1" },
  );
  assert.deepEqual(
    selectTurnDirection({
      ...base,
      plan: arcPlan({
        threads: [finaleThread],
        actCount: 32,
        closingDirectionAct: 30,
        finaleIdleActs: 4,
      }),
      actCount: 33,
    }),
    { kind: "world_resolves", threadId: "thread:1" },
  );

  const parent = arcSnapshot(arcPlan({ threads: [fullThread({ stageAct: 0 })], actCount: 5 }), {
    storyPoint: 5,
    time: now,
    counters: { fact: 2, quest: 1 },
    facts: [dueFact("fact:2", now), dueFact("fact:1", now)],
    quests: [dueQuest("quest:1", overdue)],
  });
  const firstDirection = selectTurnDirection({
    ...quietBase,
    plan: parent.plan,
    actCount: 6,
    parentIdleActs: 0,
    time: parent.time,
    facts: parent.facts,
    quests: parent.quests,
  });
  assert.deepEqual(firstDirection, { kind: "due", recordKind: "quest", recordId: "quest:1" });
  const firstAct = reduceArc(parent, arcResponse(), { direction: firstDirection });
  assert.equal(firstAct.ok, true, JSON.stringify(firstAct));
  assert.equal(firstAct.snapshot.quests[0].dueShownStoryPoint, 6);
  const secondDirection = selectTurnDirection({
    ...quietBase,
    plan: firstAct.snapshot.plan,
    actCount: 6,
    parentIdleActs: 0,
    time: firstAct.snapshot.time,
    facts: firstAct.snapshot.facts,
    quests: firstAct.snapshot.quests,
  });
  assert.deepEqual(secondDirection, { kind: "due", recordKind: "fact", recordId: "fact:1" });
  const secondAct = reduceArc(firstAct.snapshot, arcResponse(), { direction: secondDirection });
  assert.equal(secondAct.ok, true, JSON.stringify(secondAct));
  assert.equal(secondAct.snapshot.facts.find((entry) => entry.id === "fact:1").dueShownStoryPoint, 7);
  const thirdDirection = selectTurnDirection({
    ...quietBase,
    plan: secondAct.snapshot.plan,
    actCount: 6,
    parentIdleActs: 0,
    time: secondAct.snapshot.time,
    facts: secondAct.snapshot.facts,
    quests: secondAct.snapshot.quests,
  });
  assert.deepEqual(thirdDirection, { kind: "due", recordKind: "fact", recordId: "fact:2" });

  const regenerated = reduceArc(parent, arcResponse(), {
    direction: { kind: "due", recordKind: "quest", recordId: "quest:1" },
    regeneration: { copiedCheck: null, storedMove: null },
  });
  assert.equal(regenerated.ok, true, JSON.stringify(regenerated));
  assert.deepEqual(regenerated.snapshot, firstAct.snapshot);
});

test("due items survive a chapter end and due directions validate against the parent snapshot", () => {
  const parent = arcSnapshot(
    arcPlan({
      actCount: 5,
      mainVacant: true,
      pendingChapterEnd: "thread:1",
      closeHow: "Choice.",
      threads: [],
    }),
    {
      storyPoint: 5,
      time: { day: 2, part: "morning" },
      counters: { quest: 1, fact: 1 },
      quests: [dueQuest("quest:1", { day: 2, part: "morning" }, { threadId: "thread:1" })],
      facts: [dueFact("fact:1", { day: 2, part: "morning" })],
    },
  );
  const ended = reduceArc(parent, arcResponse(), { direction: { kind: "aftermath" } });
  assert.equal(ended.ok, true, JSON.stringify(ended));
  assert.equal(ended.chapterEnd, 1);
  assert.deepEqual(ended.snapshot.facts[0].due, { day: 2, part: "morning" });
  assert.equal(ended.snapshot.facts[0].dueShownStoryPoint, null);
  assert.deepEqual(ended.snapshot.quests[0].due, { day: 2, part: "morning" });
  assert.equal(ended.snapshot.quests[0].dueShownStoryPoint, null);
  assert.equal(ended.snapshot.quests[0].threadId, undefined);

  const dueParent = arcSnapshot(arcPlan({ threads: [fullThread({ stageAct: 0 })], actCount: 5 }), {
    storyPoint: 5,
    time: { day: 2, part: "morning" },
    counters: { fact: 1 },
    facts: [dueFact("fact:1", { day: 2, part: "morning" })],
  });
  const direction = { kind: "due", recordKind: "fact", recordId: "fact:1" };
  const first = reduceArc(dueParent, arcResponse(), { direction });
  assert.equal(first.ok, true, JSON.stringify(first));
  assert.equal(first.snapshot.facts[0].dueShownStoryPoint, 6);

  const failedRecords = reduceArc(dueParent, arcResponse(), {
    direction,
    recordsFailed: true,
  });
  assert.equal(failedRecords.ok, true, JSON.stringify(failedRecords));
  assert.equal(failedRecords.snapshot.facts[0].dueShownStoryPoint, 6);

  const now = "2026-12-17T00:00:00.000Z";
  const model = {
    modelName: "fixture",
    providerImplementation: "fixture",
    usage: { promptTokens: null, outputTokens: null, reasoningTokens: null },
    latencyMs: 0,
    finishReason: "stop",
    repairAttempted: false,
    repairSucceeded: false,
    promptCharacters: 0,
    promptTokenBudget: null,
    promptCuts: [],
    rawOutputs: [],
  };
  const request = {
    kind: "act",
    parentRequestId: "req-parent",
    expectedHeadRequestId: "req-parent",
    regenerateTargetRequestId: null,
    action: { kind: "do", text: "Wait." },
  };
  const turn = {
    schemaVersion: SAVE_VERSION,
    id: "tavola:turn:00000000-0000-4000-8000-000000000003",
    campaignId: "tavola:campaign:00000000-0000-4000-8000-000000000001",
    parentId: "tavola:turn:00000000-0000-4000-8000-000000000002",
    kind: "act",
    requestId: "req-act",
    requestHash: sha256(canonicalJson(request)),
    request,
    storyPoint: first.snapshot.storyPoint,
    rulesVersion: SAVE_VERSION,
    response: { prose: "Prose.", recap: "Recap.", suggestions: [] },
    roll: null,
    backOff: null,
    move: first.move,
    operations: first.operations,
    notices: first.notices,
    model,
    records: { status: "applied", model, failureCode: null },
    checkDecision: { status: "none", model, failureCode: null },
    planCall: null,
    push: null,
    direction,
    chapterEnd: first.chapterEnd,
    chapterCard: null,
    chapterReplanCopy: null,
    timing: { requestedAt: now, startedAt: now, proseReadyAt: now },
    stateAfter: first.snapshot,
    createdAt: now,
  };
  const valid = validateTurnDocument(turn, { parentSnapshot: dueParent });
  assert.equal(valid.ok, true, JSON.stringify(valid.errors));

  const copiedDirection = copiedDirectionForTarget(turn);
  assert.deepEqual(copiedDirection, direction);
  assert.notEqual(copiedDirection, direction);
  assert.equal(
    copiedDirectionForTarget({ ...turn, direction: { kind: "push", threadId: "thread:1" } }),
    null,
  );
  const regenerationPolicy = { storedMove: null, storedDirection: copiedDirection };
  const regenerated = reduceArc(dueParent, arcResponse(), {
    direction: regenerationPolicy.storedDirection,
    regeneration: {
      copiedCheck: null,
      storedMove: regenerationPolicy.storedMove,
      storedDirection: regenerationPolicy.storedDirection,
    },
  });
  assert.equal(regenerated.ok, true, JSON.stringify(regenerated));
  assert.deepEqual(regenerated.snapshot, first.snapshot);
  assert.equal(regenerated.snapshot.facts[0].dueShownStoryPoint, 6);

  const notDueParent = structuredClone(dueParent);
  notDueParent.time = { day: 1, part: "morning" };
  assert.equal(validateTurnDocument(turn, { parentSnapshot: notDueParent }).ok, false);
  const closedParent = structuredClone(dueParent);
  closedParent.facts[0].status = "closed";
  assert.equal(validateTurnDocument(turn, { parentSnapshot: closedParent }).ok, false);
  const shownParent = structuredClone(dueParent);
  shownParent.facts[0].dueShownStoryPoint = 4;
  assert.equal(validateTurnDocument(turn, { parentSnapshot: shownParent }).ok, false);
  const missingParent = structuredClone(dueParent);
  missingParent.facts = [];
  missingParent.counters.fact = 0;
  assert.equal(validateTurnDocument(turn, { parentSnapshot: missingParent }).ok, false);
});

test("Plan-family cast parsing is lenient, trims, caps at 3, drops unknown npcId fields, and never repairs", () => {
  const npcs = [
    { id: "npc:1", name: "Tobin" },
    { id: "npc:2", name: "Mara" },
  ];
  const parsed = parsePlanResponse(
    {
      hook: "Hook",
      opening: "Opening",
      threads: [
        thread({
          cast: [
            { name: "  Mara  ", reason: "  Holds the key  ", npcId: "npc:2" },
            { name: "", reason: "Empty name" },
            { name: "No reason" },
            "bad",
            { name: "Nell", reason: "Waits by the ferry", npcId: "npc:9" },
            { name: "Fourth", reason: "Extra valid" },
            { name: "Cora", reason: "Over the cap" },
          ],
        }),
      ],
      pressures: [],
    },
    { pitch: PITCH, npcs },
  );
  assert.equal(parsed.ok, true, JSON.stringify(parsed));
  assert.deepEqual(parsed.draft.threads[0].cast, [
    { name: "Mara", reason: "Holds the key", npcId: "npc:2" },
    { name: "Nell", reason: "Waits by the ferry" },
    { name: "Fourth", reason: "Extra valid" },
  ]);
  assert.equal(parsed.castNotices.length, 1);
  assert.equal(parsed.castNotices[0].code, "cast_dropped");
  assert.equal(parsed.castNotices[0].path, "threads[0].cast");
  assert.match(parsed.castNotices[0].message, /3 invalid entries/);
  assert.match(parsed.castNotices[0].message, /1 extra entry/);
  assert.match(parsed.castNotices[0].message, /1 NPC link/);

  const missing = parsePlanResponse(
    { hook: "Hook", opening: "Opening", threads: [thread()], pressures: [] },
    { pitch: PITCH },
  );
  assert.equal(missing.ok, true);
  assert.equal(missing.draft.threads[0].cast, undefined);
  assert.equal(missing.castNotices.length, 0);

  const side = parsePlanResponse(
    {
      hook: "Hook",
      opening: "Opening",
      threads: [
        thread(),
        thread({
          title: "Side",
          cast: [{ name: "Tobin", reason: "At the lock", npcId: "npc:1" }],
        }),
      ],
      pressures: [],
    },
    { pitch: PITCH, npcs },
  );
  assert.equal(side.ok, true);
  assert.deepEqual(side.draft.threads[1].cast, [{ name: "Tobin", reason: "At the lock", npcId: "npc:1" }]);
});

test("cold Replan freezes the main cast and revises or keeps side casts; chapter Replan sets new casts", () => {
  const mainCast = [{ name: "Mara", reason: "Main reason" }];
  const sideOld = [{ name: "Tobin", reason: "Old side reason" }];
  const keptOld = [{ name: "Nell", reason: "Kept side reason" }];
  const parentPlan = arcPlan({
    actCount: 3,
    threads: [
      fullThread({ id: "thread:1", cast: mainCast }),
      fullThread({ id: "thread:2", inPlay: true, cast: sideOld }),
      fullThread({ id: "thread:3", inPlay: true, cast: keptOld }),
    ],
  });
  const cold = parseReplanResponse(
    {
      threads: [
        {
          id: "thread:1",
          title: "Changed main",
          objective: "Objective",
          lead: "Lead",
          cast: [{ name: "Wrong", reason: "Frozen" }],
        },
        {
          id: "thread:2",
          title: "Side 2",
          objective: "Objective",
          lead: "Lead",
          cast: [
            { name: "Replaced", reason: "New side reason", npcId: "npc:1" },
            { name: "Unknown link", reason: "Drops the id", npcId: "npc:9" },
          ],
        },
        {
          id: "thread:3",
          title: "Side 3",
          objective: "Objective",
          lead: "Lead",
        },
      ],
    },
    {
      plan: parentPlan,
      quests: [],
      counters: { npc: 1, quest: 0, pressure: 0, fact: 0, thread: 3 },
      actCount: 4,
      trigger: "cold",
      npcs: [{ id: "npc:1", name: "Replaced Keeper" }],
    },
  );
  assert.equal(cold.ok, true, JSON.stringify(cold));
  const coldThreads = cold.application.plan.threads;
  assert.deepEqual(coldThreads[0].cast, mainCast);
  assert.equal(coldThreads[0].title, "Main thread");
  assert.deepEqual(coldThreads[1].cast, [
    { name: "Replaced", reason: "New side reason", npcId: "npc:1" },
    { name: "Unknown link", reason: "Drops the id" },
  ]);
  assert.deepEqual(coldThreads[2].cast, keptOld);
  assert.equal(cold.application.notices.length, 1);
  assert.equal(cold.application.notices[0].code, "cast_dropped");

  const chapterParent = arcPlan({
    mainVacant: true,
    actCount: 5,
    threads: [
      fullThread({ id: "thread:2", inPlay: true, cast: [{ name: "Old main", reason: "Old" }] }),
      fullThread({ id: "thread:3", inPlay: true, cast: [{ name: "Old side", reason: "Old" }] }),
    ],
  });
  const chapter = parseChapterReplanResponse(
    {
      threads: [
        {
          id: "thread:2",
          title: "New main",
          objective: "Objective",
          lead: "Lead",
          secret: "Secret",
          turn: "Turn",
          conclusion: "Conclusion",
          cast: [{ name: "New main face", reason: "Leads the chapter", npcId: "npc:1" }],
        },
        {
          id: "thread:3",
          cast: [{ name: "New side face", reason: "Revises the side" }],
        },
        {
          title: "New side",
          objective: "Objective",
          lead: "Lead",
          secret: "Secret",
          turn: "Turn",
          conclusion: "Conclusion",
          cast: [{ name: "Fresh face", reason: "At the gate" }],
        },
      ],
      pressures: [],
    },
    {
      plan: chapterParent,
      counters: { npc: 1, quest: 0, pressure: 0, fact: 0, thread: 3 },
      actCount: 6,
      npcs: [{ id: "npc:1", name: "New main face" }],
    },
  );
  assert.equal(chapter.ok, true, JSON.stringify(chapter));
  const chapterThreads = chapter.application.plan.threads;
  assert.deepEqual(chapterThreads[0].cast, [
    { name: "New main face", reason: "Leads the chapter", npcId: "npc:1" },
  ]);
  assert.deepEqual(chapterThreads[1].cast, [{ name: "New side face", reason: "Revises the side" }]);
  assert.equal(chapterThreads[2].id, "thread:4");
  assert.deepEqual(chapterThreads[2].cast, [{ name: "Fresh face", reason: "At the gate" }]);
  assert.equal(chapterThreads[0].title, "New main");
});

test("four idle fresh acts after a closing with a present main-cast NPC make world_resolves due", () => {
  const plan = arcPlan({
    threads: [
      fullThread({
        id: "thread:1",
        stage: "finale",
        stageAct: 22,
        conclusionDeliveredAct: 22,
        cast: [{ name: "Mara", reason: "At the dock", npcId: "npc:1" }],
      }),
    ],
    actCount: 29,
  });
  const npcs = [{ id: "npc:1", name: "Mara", knownToPlayer: true, status: "active" }];
  const parent = arcSnapshot(plan, {
    storyPoint: 30,
    counters: { npc: 1 },
    npcs,
    scene: { location: "Dock", presentIds: ["player", "npc:1"] },
  });
  const closing = reduceArc(parent, arcResponse(), {
    direction: { kind: "closing", threadId: "thread:1" },
  });
  assert.equal(closing.ok, true, JSON.stringify(closing));
  assert.equal(closing.snapshot.plan.finaleIdleActs, 0);
  const head = runFinaleIdleActs(closing.snapshot, 4, { presentId: "npc:1" });
  assert.deepEqual(
    selectTurnDirection({
      kind: "act",
      plan: head.plan,
      pressures: [],
      actCount: head.plan.actCount + 1,
      parentIdleActs: 2,
      hasCheckOffer: false,
      moveDelivered: false,
      ancestorMoveDelivered: false,
      pendingMoveOffer: false,
    }),
    { kind: "world_resolves", threadId: "thread:1" },
  );
  const resolved = reduceArc(head, arcResponse(), {
    direction: { kind: "world_resolves", threadId: "thread:1" },
  });
  assert.equal(resolved.ok, true, JSON.stringify(resolved));
  assert.equal(resolved.chapterEnd, 1);
  assert.equal(resolved.snapshot.plan.mainVacant, true);
});

test("four idle fresh acts after a closing with a present main-linked quest giver make world_resolves due", () => {
  const plan = arcPlan({
    threads: [fullThread({ id: "thread:1", stage: "finale", stageAct: 22, conclusionDeliveredAct: 22 })],
    actCount: 29,
  });
  const parent = arcSnapshot(plan, {
    storyPoint: 30,
    counters: { npc: 1, quest: 1 },
    npcs: [{ id: "npc:1", name: "Giver", knownToPlayer: true, status: "active" }],
    quests: [
      {
        id: "quest:1",
        title: "Main link",
        kind: "side",
        status: "active",
        objective: "Try.",
        giverId: "npc:1",
        involvedIds: [],
        threadId: "thread:1",
        due: null,
        dueShownStoryPoint: null,
      },
    ],
    scene: { location: "Dock", presentIds: ["player", "npc:1"] },
  });
  const closing = reduceArc(parent, arcResponse(), {
    direction: { kind: "closing", threadId: "thread:1" },
  });
  assert.equal(closing.ok, true, JSON.stringify(closing));
  assert.equal(closing.snapshot.plan.finaleIdleActs, 0);
  const head = runFinaleIdleActs(closing.snapshot, 4, { presentId: "npc:1" });
  assert.deepEqual(
    selectTurnDirection({
      kind: "act",
      plan: head.plan,
      pressures: [],
      actCount: head.plan.actCount + 1,
      parentIdleActs: 2,
      hasCheckOffer: false,
      moveDelivered: false,
      ancestorMoveDelivered: false,
      pendingMoveOffer: false,
    }),
    { kind: "world_resolves", threadId: "thread:1" },
  );
  const resolved = reduceArc(head, arcResponse(), {
    direction: { kind: "world_resolves", threadId: "thread:1" },
  });
  assert.equal(resolved.ok, true, JSON.stringify(resolved));
  assert.equal(resolved.chapterEnd, 1);
  assert.equal(resolved.snapshot.plan.mainVacant, true);
});

test("pushes on the main thread do not reset the finale idle count with a present main-cast NPC", () => {
  const plan = arcPlan({
    threads: [
      fullThread({
        id: "thread:1",
        stage: "finale",
        stageAct: 22,
        conclusionDeliveredAct: 22,
        cast: [{ name: "Mara", reason: "At the dock", npcId: "npc:1" }],
      }),
    ],
    actCount: 29,
  });
  const npcs = [{ id: "npc:1", name: "Mara", knownToPlayer: true, status: "active" }];
  const parent = arcSnapshot(plan, {
    storyPoint: 30,
    counters: { npc: 1 },
    npcs,
    scene: { location: "Dock", presentIds: ["player", "npc:1"] },
  });
  const closing = reduceArc(parent, arcResponse(), {
    direction: { kind: "closing", threadId: "thread:1" },
  });
  assert.equal(closing.ok, true, JSON.stringify(closing));
  assert.equal(closing.snapshot.plan.finaleIdleActs, 0);
  const head = runFinaleIdleActs(closing.snapshot, 4, {
    presentId: "npc:1",
    pushActs: [2, 4],
  });
  assert.deepEqual(
    selectTurnDirection({
      kind: "act",
      plan: head.plan,
      pressures: [],
      actCount: head.plan.actCount + 1,
      parentIdleActs: 2,
      hasCheckOffer: false,
      moveDelivered: false,
      ancestorMoveDelivered: false,
      pendingMoveOffer: false,
    }),
    { kind: "world_resolves", threadId: "thread:1" },
  );
  const resolved = reduceArc(head, arcResponse(), {
    direction: { kind: "world_resolves", threadId: "thread:1" },
  });
  assert.equal(resolved.ok, true, JSON.stringify(resolved));
  assert.equal(resolved.chapterEnd, 1);
  assert.equal(resolved.snapshot.plan.mainVacant, true);
});

test("present main-linked NPCs do not reset the finale idle count", () => {
  const plan = arcPlan({
    threads: [
      fullThread({
        id: "thread:1",
        stage: "finale",
        stageAct: 22,
        conclusionDeliveredAct: 22,
        cast: [{ name: "Mara", reason: "At the dock", npcId: "npc:1" }],
      }),
    ],
    actCount: 30,
    closingDirectionAct: 30,
    finaleIdleActs: 2,
  });
  const npcs = [{ id: "npc:1", name: "Mara", knownToPlayer: true, status: "active" }];
  const presentParent = arcSnapshot(plan, {
    storyPoint: 31,
    counters: { npc: 1 },
    npcs,
    scene: { location: "Dock", presentIds: ["player", "npc:1"] },
  });
  const present = reduceArc(presentParent, arcResponse());
  assert.equal(present.ok, true, JSON.stringify(present));
  assert.equal(present.snapshot.plan.finaleIdleActs, 3);
  const absentParent = arcSnapshot(plan, {
    storyPoint: 31,
    counters: { npc: 1 },
    npcs,
    scene: { location: "Dock", presentIds: ["player"] },
  });
  const absent = reduceArc(absentParent, arcResponse());
  assert.equal(absent.ok, true, JSON.stringify(absent));
  assert.equal(absent.snapshot.plan.finaleIdleActs, 3);
  const namedPlan = structuredClone(plan);
  namedPlan.threads[0].cast = [{ name: "Mara", reason: "At the dock" }];
  const namedPresent = reduceArc(
    arcSnapshot(namedPlan, {
      storyPoint: 31,
      counters: { npc: 1 },
      npcs,
      scene: { location: "Dock", presentIds: ["player", "npc:1"] },
    }),
    arcResponse(),
  );
  assert.equal(namedPresent.ok, true, JSON.stringify(namedPresent));
  assert.equal(namedPresent.snapshot.plan.finaleIdleActs, 3);
  const nearNamePlan = structuredClone(plan);
  nearNamePlan.threads[0].cast = [{ name: "the innkeeper's daughter", reason: "At the inn" }];
  const nearName = reduceArc(
    arcSnapshot(nearNamePlan, {
      storyPoint: 31,
      counters: { npc: 1 },
      npcs: [{ id: "npc:1", name: "Innkeeper", knownToPlayer: true, status: "active" }],
      scene: { location: "Dock", presentIds: ["player", "npc:1"] },
    }),
    arcResponse(),
  );
  assert.equal(nearName.ok, true, JSON.stringify(nearName));
  assert.equal(nearName.snapshot.plan.finaleIdleActs, 3);
});

test("cast npc links normalize bare numbers and require a matching NPC name", () => {
  const npcs = [
    { id: "npc:5", name: "Woman in the green hood with a basket" },
    { id: "npc:9", name: "Tobin" },
    { id: "npc:11", name: "Tobin" },
    { id: "npc:12", name: "Mina the baker" },
    { id: "npc:13", name: "the boatman" },
  ];
  const parseOne = (cast) =>
    parsePlanResponse(
      {
        hook: "Hook",
        opening: "Opening",
        threads: [thread({ cast })],
        pressures: [],
      },
      { pitch: PITCH, npcs },
    );

  const numericString = parseOne([{ name: "Tobin", reason: "At the lock", npcId: "11" }]);
  assert.equal(numericString.ok, true);
  assert.deepEqual(numericString.draft.threads[0].cast, [
    { name: "Tobin", reason: "At the lock", npcId: "npc:11" },
  ]);
  assert.equal(numericString.castNotices.length, 0);

  const numericNumber = parseOne([{ name: "Tobin", reason: "At the lock", npcId: 11 }]);
  assert.equal(numericNumber.ok, true);
  assert.deepEqual(numericNumber.draft.threads[0].cast, [
    { name: "Tobin", reason: "At the lock", npcId: "npc:11" },
  ]);
  assert.equal(numericNumber.castNotices.length, 0);

  const unknownNumeric = parseOne([{ name: "Tobin", reason: "At the lock", npcId: "42" }]);
  assert.equal(unknownNumeric.ok, true);
  assert.deepEqual(unknownNumeric.draft.threads[0].cast, [{ name: "Tobin", reason: "At the lock" }]);
  assert.equal(unknownNumeric.castNotices.length, 1);
  assert.equal(unknownNumeric.castNotices[0].code, "cast_dropped");
  assert.equal(unknownNumeric.castNotices[0].path, "threads[0].cast");
  assert.match(unknownNumeric.castNotices[0].message, /1 NPC link/);

  const mismatch = parseOne([{ name: "Mara Prue", reason: "At the lock", npcId: "npc:9" }]);
  assert.equal(mismatch.ok, true);
  assert.deepEqual(mismatch.draft.threads[0].cast, [{ name: "Mara Prue", reason: "At the lock" }]);
  assert.equal(mismatch.castNotices.length, 1);
  assert.equal(mismatch.castNotices[0].path, "threads[0].cast");

  const descriptive = parseOne([
    { name: "the woman in the green hood", reason: "At the lock", npcId: "npc:5" },
  ]);
  assert.equal(descriptive.ok, true);
  assert.deepEqual(descriptive.draft.threads[0].cast, [
    { name: "the woman in the green hood", reason: "At the lock", npcId: "npc:5" },
  ]);
  assert.equal(descriptive.castNotices.length, 0);

  for (const [name, npcId] of [
    ["Mi", "npc:12"],
    ["Bo", "npc:13"],
  ]) {
    const shortName = parseOne([{ name, reason: "At the lock", npcId }]);
    assert.equal(shortName.ok, true);
    assert.deepEqual(shortName.draft.threads[0].cast, [{ name, reason: "At the lock" }], name);
    assert.equal(shortName.castNotices.length, 1, name);
  }
});

test("cast text truncates at 60 and 200 code points and junk casts emit one bounded notice", () => {
  const parseOne = (cast) =>
    parsePlanResponse(
      {
        hook: "Hook",
        opening: "Opening",
        threads: [thread({ cast })],
        pressures: [],
      },
      { pitch: PITCH },
    );

  const truncated = parseOne([{ name: "n".repeat(80), reason: "r".repeat(250) }]);
  assert.equal(truncated.ok, true);
  const entry = truncated.draft.threads[0].cast[0];
  assert.equal(entry.name.length, 60);
  assert.equal(entry.name.endsWith("…"), true);
  assert.equal(entry.reason.length, 200);
  assert.equal(entry.reason.endsWith("…"), true);
  assert.equal(truncated.castNotices.length, 0);

  const junk = parseOne(Array.from({ length: 80 }, () => "junk"));
  assert.equal(junk.ok, true);
  assert.equal(junk.draft.threads[0].cast, undefined);
  assert.equal(junk.castNotices.length, 1);
  assert.equal(junk.castNotices[0].code, "cast_dropped");
  assert.equal(junk.castNotices[0].path, "threads[0].cast");
  assert.match(junk.castNotices[0].message, /80 invalid entries/);

  const fiveThreads = parsePlanResponse(
    {
      hook: "Hook",
      opening: "Opening",
      threads: [
        thread({ cast: ["junk"] }),
        thread({ title: "Side one", cast: ["junk"] }),
        thread({ title: "Side two", cast: ["junk"] }),
        thread({ title: "Side three", cast: ["junk"] }),
        thread({ title: "Side four", cast: ["junk"] }),
      ],
      pressures: [],
    },
    { pitch: PITCH },
  );
  assert.equal(fiveThreads.ok, true);
  assert.equal(fiveThreads.draft.threads.length, 3);
  assert.equal(fiveThreads.castNotices.length, 3);
  assert.deepEqual(
    fiveThreads.castNotices.map((entry) => entry.path),
    ["threads[0].cast", "threads[1].cast", "threads[2].cast"],
  );
});

test("a side cast drops when Replan changes its turn or conclusion without a cast", () => {
  const oldCast = [{ name: "Tobin", reason: "Old side reason" }];
  const coldParent = arcPlan({
    actCount: 3,
    threads: [fullThread({ id: "thread:1" }), fullThread({ id: "thread:2", inPlay: true, cast: oldCast })],
  });
  const cold = parseReplanResponse(
    {
      threads: [
        { id: "thread:1", title: "Main", objective: "Objective", lead: "Lead" },
        {
          id: "thread:2",
          title: "Side 2",
          objective: "Objective",
          lead: "Lead",
          turn: "New side turn",
        },
      ],
    },
    {
      plan: coldParent,
      quests: [],
      counters: { npc: 1, quest: 0, pressure: 0, fact: 0, thread: 2 },
      actCount: 4,
      trigger: "cold",
      npcs: [{ id: "npc:1", name: "Tobin" }],
    },
  );
  assert.equal(cold.ok, true, JSON.stringify(cold));
  assert.equal(cold.application.plan.threads[1].cast, undefined);
  assert.equal(cold.application.notices.length, 1);
  assert.equal(cold.application.notices[0].code, "cast_dropped");
  assert.equal(cold.application.notices[0].path, "threads[1].cast");
  assert.match(cold.application.notices[0].message, /old cast dropped after side text change/);

  const chapterParent = arcPlan({
    mainVacant: true,
    actCount: 5,
    threads: [
      fullThread({ id: "thread:2", inPlay: true }),
      fullThread({ id: "thread:3", inPlay: true, cast: oldCast }),
    ],
  });
  const chapterMain = {
    id: "thread:2",
    title: "New main",
    objective: "Objective",
    lead: "Lead",
    secret: "Secret",
    turn: "Turn",
    conclusion: "Conclusion",
  };
  const chapterContext = {
    plan: chapterParent,
    counters: { npc: 1, quest: 0, pressure: 0, fact: 0, thread: 3 },
    actCount: 6,
    npcs: [{ id: "npc:1", name: "Tobin" }],
  };
  const chapter = parseChapterReplanResponse(
    {
      threads: [chapterMain, { id: "thread:3", conclusion: "New side conclusion" }],
      pressures: [],
    },
    chapterContext,
  );
  assert.equal(chapter.ok, true, JSON.stringify(chapter));
  assert.equal(chapter.application.plan.threads[1].cast, undefined);
  const castNotices = chapter.application.notices.filter((notice) => notice.path === "threads[1].cast");
  assert.equal(castNotices.length, 1);
  assert.match(castNotices[0].message, /old cast dropped after side text change/);

  for (const change of [{ objective: "New side objective" }, { lead: "New side lead" }]) {
    const kept = parseChapterReplanResponse(
      {
        threads: [chapterMain, { id: "thread:3", ...change }],
        pressures: [],
      },
      chapterContext,
    );
    assert.equal(kept.ok, true, JSON.stringify(kept));
    const side = kept.application.plan.threads[1];
    assert.deepEqual(side.cast, oldCast);
    if ("objective" in change) assert.equal(side.objective, change.objective);
    if ("lead" in change) assert.equal(side.lead, change.lead);
    assert.equal(
      kept.application.notices.some((notice) => notice.path === "threads[1].cast"),
      false,
    );
    assert.ok(kept.application.notices.every((notice) => notice.code === "chapter_hook_ignored"));
  }
});

test("castNpcIdsForThread resolves unique strict names, strips articles, and keeps stored ids", () => {
  const npcs = [
    { id: "npc:1", name: "Vera Vane" },
    { id: "npc:2", name: "Woman in the green hood" },
    { id: "npc:3", name: "Twin" },
    { id: "npc:4", name: "Twin" },
    { id: "npc:5", name: "Mina the baker" },
  ];
  const resolved = castNpcIdsForThread(
    {
      cast: [
        { name: "Vera", reason: "At the dock" },
        { name: "the woman in the green hood", reason: "At the dock" },
        { name: "Twin", reason: "At the dock" },
        { name: "Twin", reason: "At the dock", npcId: "npc:3" },
        { name: "Mi", reason: "At the dock" },
      ],
    },
    npcs,
  );
  assert.deepEqual(resolved, ["npc:1", "npc:2", null, "npc:3", null]);
  assert.equal(castNameStrictlyMatches("the innkeeper's daughter", "Innkeeper"), false);
  assert.equal(castNameStrictlyMatches("Sal's brother", "Sal"), false);
  assert.equal(castNameStrictlyMatches("the innkeeper's daughter", "Innkeeper"), false);
});

test("opening Plan stores storyChapters and invalid values give 3", () => {
  const rows = [
    [2, 2],
    [4, 4],
    [1, 3],
    [5, 3],
    ["3", 3],
    [3.5, 3],
    [undefined, 3],
  ];
  for (const [value, expected] of rows) {
    const parsed = parsePlanResponse(
      { hook: "Hook", opening: "Opening", storyChapters: value, threads: [thread()], pressures: [] },
      { pitch: PITCH },
    );
    assert.equal(parsed.ok, true, JSON.stringify(parsed));
    assert.equal(parsed.draft.storyChapters, expected, String(value));
    const built = openingPlanFromDraft(parsed.draft, 1);
    assert.equal(built.plan.story, 1);
    assert.equal(built.plan.storyStartChapter, 1);
    assert.equal(built.plan.storyChapters, expected, String(value));
  }
});

test("chapter Replan rewrites or keeps the hook, and cold Replan ignores the hook", () => {
  const parent = arcPlan({
    chapter: 2,
    mainVacant: true,
    threads: [fullThread({ id: "thread:2", title: "The Side Road", inPlay: true })],
  });
  const context = {
    plan: parent,
    counters: { npc: 0, quest: 0, pressure: 0, fact: 0, thread: 2 },
    actCount: 6,
  };
  const main = {
    title: "New main",
    objective: "Objective",
    lead: "Lead",
    secret: "Secret",
    turn: "Turn",
    conclusion: "Conclusion",
  };
  const rewritten = parseChapterReplanResponse(
    { hook: "The lock is open and the debt remains.", threads: [main], pressures: [] },
    context,
  );
  assert.equal(rewritten.ok, true, JSON.stringify(rewritten));
  assert.equal(rewritten.application.plan.hook, "The lock is open and the debt remains.");
  assert.equal(
    rewritten.application.notices.some((notice) => notice.code === "chapter_hook_ignored"),
    false,
  );
  for (const hook of [undefined, "", "   ", "x".repeat(601), 7]) {
    const kept = parseChapterReplanResponse({ hook, threads: [main], pressures: [] }, context);
    assert.equal(kept.ok, true, JSON.stringify(kept));
    assert.equal(kept.application.plan.hook, parent.hook);
    assert.ok(
      kept.application.notices.some(
        (notice) => notice.code === "chapter_hook_ignored" && notice.path === "hook",
      ),
    );
  }

  const exact = "H".repeat(600);
  const exactParsed = parseChapterReplanResponse({ hook: exact, threads: [main], pressures: [] }, context);
  assert.equal(exactParsed.ok, true, JSON.stringify(exactParsed));
  assert.equal(exactParsed.application.plan.hook, exact);
  assert.equal(
    exactParsed.application.notices.some((notice) => notice.code === "chapter_hook_cut"),
    false,
  );
  assert.equal(
    exactParsed.application.notices.some((notice) => notice.code === "chapter_hook_ignored"),
    false,
  );

  const sentenceA = `${"A".repeat(200)}. `;
  const sentenceB = `${"B".repeat(300)}! `;
  const sentenceHook = `${sentenceA}${sentenceB}${"C".repeat(150)}?`;
  assert.ok(codePointLength(sentenceHook) > 600);
  const sentenceParsed = parseChapterReplanResponse(
    { hook: sentenceHook, threads: [main], pressures: [] },
    context,
  );
  assert.equal(sentenceParsed.ok, true, JSON.stringify(sentenceParsed));
  assert.equal(sentenceParsed.application.plan.hook, `${sentenceA}${sentenceB}`.trimEnd());
  assert.ok(
    sentenceParsed.application.notices.some(
      (notice) => notice.code === "chapter_hook_cut" && notice.path === "hook",
    ),
  );

  const wordHook = `${"word ".repeat(119)}tail, ${"x".repeat(50)}`;
  assert.ok(codePointLength(wordHook) > 600);
  const wordParsed = parseChapterReplanResponse({ hook: wordHook, threads: [main], pressures: [] }, context);
  assert.equal(wordParsed.ok, true, JSON.stringify(wordParsed));
  assert.equal(wordParsed.application.plan.hook, `${"word ".repeat(119)}tail`);
  assert.ok(
    wordParsed.application.notices.some(
      (notice) => notice.code === "chapter_hook_cut" && notice.path === "hook",
    ),
  );

  const coldParent = arcPlan({
    chapter: 1,
    actCount: 5,
    threads: [fullThread({ id: "thread:1", title: "Cold main", inPlay: true })],
  });
  const coldThread = coldParent.threads[0];
  const cold = parseReplanResponse(
    {
      hook: "A cold Replan must not set this.",
      threads: [
        { id: "thread:1", title: coldThread.title, objective: coldThread.objective, lead: coldThread.lead },
      ],
    },
    {
      plan: coldParent,
      quests: [],
      counters: { npc: 0, quest: 0, pressure: 0, fact: 0, thread: 1 },
      actCount: 6,
      trigger: "cold",
    },
  );
  assert.equal(cold.ok, true, JSON.stringify(cold));
  assert.equal(cold.application.plan.hook, coldParent.hook);
});

test("chapter Replan left-behind notices use dropped outcomes and ignore invalid entries", () => {
  // Real chapter Replan state: the closed main is already removed, so index 0
  // is a real side thread.
  const parentPlan = arcPlan({
    chapter: 2,
    mainVacant: true,
    threads: [
      fullThread({ id: "thread:2", title: "The Side Road", inPlay: true }),
      fullThread({ id: "thread:3", title: "The Inn", inPlay: true }),
      fullThread({ id: "thread:4", title: "The Quiet Loft", inPlay: false }),
    ],
  });
  const context = {
    plan: parentPlan,
    counters: { npc: 0, quest: 0, pressure: 0, fact: 0, thread: 4 },
    actCount: 6,
  };
  const main = {
    title: "New main",
    objective: "Objective",
    lead: "Lead",
    secret: "Secret",
    turn: "Turn",
    conclusion: "Conclusion",
  };
  const reduceCopy = (application, copyOverride = undefined) => {
    const copy = copyOverride ?? {
      mode: "replan",
      plan: application.plan,
      nextThreadCounter: application.nextThreadCounter,
      closedIds: application.closedIds,
      pressureCreate: null,
      pressureNotice: "missing",
      dropped: application.dropped,
    };
    return reduceArc(arcSnapshot(parentPlan, { storyPoint: 5, counters: { thread: 4 } }), arcResponse(), {
      plan: { mode: "chapter_replan", copy },
    });
  };
  const leftBehindMessages = (reduced) =>
    reduced.notices.filter((notice) => notice.code === "thread_left_behind").map((notice) => notice.message);

  const parsed = parseChapterReplanResponse(
    {
      threads: [main],
      pressures: [],
      dropped: [
        { id: "thread:2", outcome: "The road floods." },
        { id: "thread:3" },
        { id: "thread:9", outcome: "Not a thread." },
        { id: "thread:4", outcome: "Not in play." },
        { id: "thread:2", outcome: "Repeat." },
      ],
    },
    context,
  );
  assert.equal(parsed.ok, true, JSON.stringify(parsed));
  assert.deepEqual(parsed.application.closedIds, ["thread:2", "thread:3", "thread:4"]);
  assert.deepEqual(parsed.application.dropped, [
    { id: "thread:2", outcome: "The road floods." },
    { id: "thread:3", outcome: null },
  ]);
  assert.equal(
    parsed.application.notices.some((notice) => notice.code === "thread_left_behind"),
    false,
    "left-behind notices are emitted by the reducer from the stored copy",
  );
  const ignored = parsed.application.notices.filter((notice) => notice.code === "chapter_dropped_ignored");
  assert.deepEqual(
    ignored.map((notice) => notice.path),
    ["dropped[2]", "dropped[3]", "dropped[4]"],
  );
  const reduced = reduceCopy(parsed.application);
  assert.equal(reduced.ok, true, JSON.stringify(reduced));
  assert.deepEqual(leftBehindMessages(reduced), [
    "Left behind: The Side Road: The road floods.",
    "Left behind: The Inn.",
  ]);
  assert.equal(
    reduced.notices.some((notice) => notice.message.includes("The Quiet Loft")),
    false,
  );

  // Both side threads at index 0 and 1 omitted: both close with plain notices.
  const omitted = parseChapterReplanResponse({ threads: [main], pressures: [] }, context);
  assert.equal(omitted.ok, true, JSON.stringify(omitted));
  assert.deepEqual(omitted.application.dropped, []);
  assert.deepEqual(omitted.application.closedIds, ["thread:2", "thread:3", "thread:4"]);
  const reducedOmitted = reduceCopy(omitted.application);
  assert.equal(reducedOmitted.ok, true, JSON.stringify(reducedOmitted));
  assert.deepEqual(leftBehindMessages(reducedOmitted), [
    "Left behind: The Side Road.",
    "Left behind: The Inn.",
  ]);

  const kept = parseChapterReplanResponse(
    {
      threads: [main, { id: "thread:2" }],
      pressures: [],
      dropped: [{ id: "thread:2", outcome: "Should not appear." }],
    },
    context,
  );
  assert.equal(kept.ok, true, JSON.stringify(kept));
  assert.equal(kept.application.plan.threads[1].id, "thread:2");
  assert.deepEqual(kept.application.dropped, []);
  assert.deepEqual(kept.application.closedIds, ["thread:3", "thread:4"]);
  assert.ok(
    kept.application.notices.some(
      (notice) => notice.code === "chapter_dropped_ignored" && notice.path === "dropped[0]",
    ),
  );
  const reducedKept = reduceCopy(kept.application);
  assert.equal(reducedKept.ok, true, JSON.stringify(reducedKept));
  assert.deepEqual(leftBehindMessages(reducedKept), ["Left behind: The Inn."]);

  // Regeneration reuses the stored chapter copy and emits the same notices.
  const storedCopy = {
    mode: "replan",
    plan: parsed.application.plan,
    nextThreadCounter: parsed.application.nextThreadCounter,
    closedIds: parsed.application.closedIds,
    pressureCreate: null,
    pressureNotice: "missing",
    dropped: parsed.application.dropped,
  };
  const copied = copiedChapterReplanForTarget({ kind: "act", chapterReplanCopy: storedCopy });
  assert.deepEqual(copied.dropped, storedCopy.dropped);
  assert.notEqual(copied.dropped, storedCopy.dropped);
  const regenerated = reduceArc(
    arcSnapshot(parentPlan, { storyPoint: 5, counters: { thread: 4 } }),
    arcResponse(),
    {
      plan: { mode: "chapter_replan", copy: copied },
      regeneration: { copiedCheck: null, storedMove: null },
    },
  );
  assert.equal(regenerated.ok, true, JSON.stringify(regenerated));
  assert.deepEqual(leftBehindMessages(regenerated), leftBehindMessages(reduced));
});

test("a story end skips the chapter Replan and waits for the story slot", () => {
  assert.equal(deriveReplanEligibility(arcPlan({ mainVacant: true, chapter: 3 })).trigger, "chapter");
  assert.deepEqual(deriveReplanEligibility(arcPlan({ mainVacant: true, chapter: 4 })), {
    eligible: true,
    trigger: "story",
  });
  assert.equal(
    deriveReplanEligibility(arcPlan({ mainVacant: true, chapter: 4, storyChapters: 4 })).trigger,
    "chapter",
  );
  assert.deepEqual(
    deriveReplanEligibility(arcPlan({ mainVacant: true, chapter: 4, pendingChapterEnd: "thread:1" })),
    { eligible: false, trigger: null },
  );
});

function storyPlanReply(overrides = {}) {
  return {
    hook: "Second hook.",
    opening: "A bell rings across the water.",
    storyChapters: 3,
    threads: [
      {
        title: "New main",
        objective: "Follow the bell.",
        lead: "A bell tower",
        secret: "Hidden bell secret.",
        turn: "The bell is answered.",
        conclusion: "The keeper offers a choice.",
      },
    ],
    pressures: [],
    ...overrides,
  };
}

function storyEndedParent(overrides = {}) {
  return arcPlan({
    actCount: 40,
    chapter: 4,
    story: 1,
    storyStartChapter: 1,
    storyChapters: 3,
    mainVacant: true,
    threads: [
      fullThread({ id: "thread:2", title: "The Side Road", inPlay: true }),
      fullThread({ id: "thread:3", title: "The Inn", inPlay: true }),
      fullThread({ id: "thread:4", title: "The Quiet Loft", inPlay: false }),
    ],
    ...overrides,
  });
}

function storyParseContext(parent, overrides = {}) {
  return {
    plan: parent,
    counters: { npc: 1, quest: 1, pressure: 1, fact: 4, thread: 4 },
    actCount: parent.actCount + 1,
    npcs: [{ id: "npc:1", name: "Mara" }],
    ...overrides,
  };
}

test("Story Plan parser assigns new threads, applies story counters, and validates dropped entries", () => {
  const parent = storyEndedParent({ lastReplanAttemptStoryPoint: 9, planOutputExhaustedAct: 10 });
  const parsed = parseStoryPlanResponse(
    storyPlanReply({
      storyChapters: 2,
      threads: [
        storyPlanReply().threads[0],
        { title: "Side one", objective: "O", lead: "L", secret: "S", turn: "T", conclusion: "C" },
        { title: "Side two", objective: "O", lead: "L", secret: "S", turn: "T", conclusion: "C" },
        { title: "Extra", objective: "O", lead: "L", secret: "S", turn: "T", conclusion: "C" },
      ],
      pressures: [
        {
          name: "Storm",
          goal: "Break the wall.",
          sign: "The sky turns green.",
          consequence: "The harbor floods.",
          moves: ["Rain.", "Crack.", "Quay floods.", "Harbor floods."],
        },
      ],
      traits: { strengths: ["charm"], weakness: "pride" },
      dropped: [
        { id: "thread:2", outcome: "  The road   floods.  " },
        { id: "thread:3" },
        { id: "thread:9", outcome: "Missing." },
        { id: "thread:4", outcome: "Not in play." },
        { id: "thread:2", outcome: "Repeat." },
      ],
    }),
    storyParseContext(parent),
  );
  assert.equal(parsed.ok, true, JSON.stringify(parsed));
  const app = parsed.application;
  assert.equal(app.plan.story, 2);
  assert.equal(app.plan.storyStartChapter, 4);
  assert.equal(app.plan.storyChapters, 2);
  assert.equal(app.plan.chapter, 4);
  assert.equal(app.plan.hook, "Second hook.");
  assert.equal(app.plan.opening, "A bell rings across the water.");
  assert.equal(app.plan.mainVacant, false);
  assert.equal(app.plan.chapterStartAct, 41);
  assert.equal(app.plan.lastReplanAttemptStoryPoint, null);
  assert.equal(app.plan.planOutputExhaustedAct, null);
  assert.deepEqual(
    app.plan.threads.map((entry) => ({
      id: entry.id,
      title: entry.title,
      stageAct: entry.stageAct,
      addedAct: entry.addedAct,
      inPlay: entry.inPlay,
    })),
    [
      { id: "thread:5", title: "New main", stageAct: 41, addedAct: 41, inPlay: false },
      { id: "thread:6", title: "Side one", stageAct: 41, addedAct: 41, inPlay: false },
      { id: "thread:7", title: "Side two", stageAct: 41, addedAct: 41, inPlay: false },
    ],
  );
  assert.equal(app.nextThreadCounter, 7);
  assert.deepEqual(app.closedIds, ["thread:2", "thread:3", "thread:4"]);
  assert.deepEqual(app.newIds, ["thread:5", "thread:6", "thread:7"]);
  assert.deepEqual(app.dropped, [
    { id: "thread:2", outcome: "The road floods." },
    { id: "thread:3", outcome: null },
  ]);
  assert.equal(app.pressure?.name, "Storm");
  assert.equal(app.pressureMissing, false);
  assert.deepEqual(
    app.notices.map((notice) => `${notice.code}:${notice.path}`),
    [
      "story_dropped_ignored:dropped[2]",
      "story_dropped_ignored:dropped[3]",
      "story_dropped_ignored:dropped[4]",
    ],
  );

  const withIds = parseStoryPlanResponse(
    storyPlanReply({
      threads: [
        { ...storyPlanReply().threads[0], id: "thread:2" },
        {
          id: "thread:99",
          title: "Side one",
          objective: "O",
          lead: "L",
          secret: "S",
          turn: "T",
          conclusion: "C",
        },
      ],
    }),
    storyParseContext(parent),
  );
  assert.equal(withIds.ok, true, JSON.stringify(withIds));
  assert.deepEqual(
    withIds.application.plan.threads.map((entry) => entry.id),
    ["thread:5", "thread:6"],
    "model-supplied Story Plan ids are ignored and threads get fresh code ids",
  );
  assert.equal(
    withIds.application.notices.some((notice) => notice.code === "chapter_main_id_ignored"),
    false,
  );

  for (const value of [1, 5, "3", 3.5, undefined]) {
    const parsedChapters = parseStoryPlanResponse(
      storyPlanReply({ storyChapters: value }),
      storyParseContext(parent),
    );
    assert.equal(parsedChapters.ok, true, String(value));
    assert.equal(parsedChapters.application.plan.storyChapters, 3, String(value));
  }
  const noPressure = parseStoryPlanResponse(storyPlanReply(), storyParseContext(parent));
  assert.equal(noPressure.ok, true);
  assert.equal(noPressure.application.pressure, null);
  assert.equal(noPressure.application.pressureMissing, true);

  const noHook = parseStoryPlanResponse(storyPlanReply({ hook: "  " }), storyParseContext(parent));
  assert.equal(noHook.ok, false);
  assert.ok(
    noHook.errors.some(
      (entry) => entry.path === "hook" && entry.message === "Make the hook two or three sentences.",
    ),
  );
  const noOpening = parseStoryPlanResponse(storyPlanReply({ opening: 7 }), storyParseContext(parent));
  assert.equal(noOpening.ok, false);
  assert.ok(
    noOpening.errors.some(
      (entry) => entry.path === "opening" && entry.message === "Shorten the opening to one short paragraph.",
    ),
  );
  for (const field of ["hook", "opening"]) {
    const atLimit = parseStoryPlanResponse(
      storyPlanReply({ [field]: "x".repeat(400) }),
      storyParseContext(parent),
    );
    assert.equal(atLimit.ok, true, `${field} 400 accepted`);
    const overLimit = parseStoryPlanResponse(
      storyPlanReply({ [field]: "x".repeat(401) }),
      storyParseContext(parent),
    );
    assert.equal(overLimit.ok, false, `${field} 401 rejected`);
    assert.ok(
      overLimit.errors.some((entry) => entry.path === field && entry.code === `story_plan.${field}`),
      JSON.stringify(overLimit.errors),
    );
  }
  const longHook = "The old lock is open. ".repeat(20);
  const cutHook = parseStoryPlanResponse(storyPlanReply({ hook: longHook }), storyParseContext(parent));
  assert.equal(cutHook.ok, true, JSON.stringify(cutHook));
  assert.equal(cutHook.application.plan.hook, "The old lock is open. ".repeat(18).trimEnd());
  assert.ok(
    cutHook.application.notices.some((notice) => notice.code === "story_plan_cut" && notice.path === "hook"),
  );
  const longOpening = `${"word ".repeat(90)}tail`;
  const cutOpening = parseStoryPlanResponse(
    storyPlanReply({ opening: longOpening }),
    storyParseContext(parent),
  );
  assert.equal(cutOpening.ok, true, JSON.stringify(cutOpening));
  assert.equal(cutOpening.application.plan.opening, `${"word ".repeat(80)}`.trimEnd());
  assert.ok(
    cutOpening.application.notices.some(
      (notice) => notice.code === "story_plan_cut" && notice.path === "opening",
    ),
  );
  const badMain = parseStoryPlanResponse(
    storyPlanReply({ threads: [{ title: "Broken" }] }),
    storyParseContext(parent),
  );
  assert.equal(badMain.ok, false);
  assert.ok(badMain.errors.some((entry) => entry.path === "threads[0]"));
});

test("Story Plan copy applies counters, closures, left-behind notices, pressure notices, and stub removal", () => {
  const parentPlan = storyEndedParent({ actCount: 5 });
  const parent = arcSnapshot(parentPlan, {
    storyPoint: 5,
    counters: { npc: 1, quest: 1, pressure: 1, fact: 4, thread: 4 },
    npcs: [{ id: "npc:1", name: "Mara", knownToPlayer: true, status: "active" }],
    quests: [
      {
        id: "quest:1",
        title: "Keep the road open",
        kind: "side",
        status: "active",
        objective: "Hold it [fact:3].",
        giverId: "npc:1",
        involvedIds: ["npc:1"],
        threadId: "thread:2",
        due: null,
        dueShownStoryPoint: null,
      },
    ],
    pressures: [arcPressure()],
    facts: [
      {
        id: "fact:1",
        text: "An old closed fact.",
        kind: "scene",
        status: "closed",
        due: null,
        dueShownStoryPoint: null,
      },
      {
        id: "fact:2",
        text: "Closed fact kept by a link.",
        kind: "clue",
        status: "closed",
        due: null,
        dueShownStoryPoint: null,
      },
      {
        id: "fact:3",
        text: "Closed fact kept by text.",
        kind: "clue",
        status: "closed",
        due: null,
        dueShownStoryPoint: null,
      },
      {
        id: "fact:4",
        text: "Active fact.",
        kind: "promise",
        aboutId: "fact:2",
        status: "active",
        due: null,
        dueShownStoryPoint: null,
      },
    ],
  });
  assert.equal(validateWorldSnapshot(parent).ok, true);
  const parsed = parseStoryPlanResponse(
    storyPlanReply({
      pressures: [
        {
          name: "Storm",
          goal: "Break the wall.",
          sign: "The sky turns green.",
          consequence: "The harbor floods.",
          moves: ["Rain.", "Crack.", "Quay floods.", "Harbor floods."],
        },
      ],
      dropped: [{ id: "thread:2", outcome: "The road floods." }, { id: "thread:3" }],
    }),
    storyParseContext(parentPlan, { counters: parent.counters }),
  );
  assert.equal(parsed.ok, true, JSON.stringify(parsed));
  const app = parsed.application;
  const copy = {
    mode: "story",
    plan: app.plan,
    nextThreadCounter: app.nextThreadCounter,
    closedIds: app.closedIds,
    pressureCreate: {
      op: "create",
      id: "pressure:2",
      name: "Storm",
      goal: "Break the wall.",
      sign: "The sky turns green.",
      consequence: "The harbor floods.",
      moves: ["Rain.", "Crack.", "Quay floods.", "Harbor floods."],
      status: "active",
      clock: { segments: 4, filled: 0 },
      cadence: 4,
      lastMoveStoryPoint: 6,
      nudgedStoryPoint: null,
    },
    pressureNotice: null,
    dropped: app.dropped,
  };
  const reduced = reduceArc(parent, arcResponse(), { plan: { mode: "chapter_replan", copy } });
  assert.equal(reduced.ok, true, JSON.stringify(reduced));
  const plan = reduced.snapshot.plan;
  assert.equal(plan.story, 2);
  assert.equal(plan.storyStartChapter, 4);
  assert.equal(plan.storyChapters, 3);
  assert.equal(plan.chapter, 4);
  assert.equal(plan.mainVacant, false);
  assert.equal(plan.chapterStartAct, 6);
  assert.equal(plan.lastReplanAttemptStoryPoint, null);
  assert.equal(plan.planOutputExhaustedAct, null);
  assert.equal(storyChapterOf(plan), 1);
  assert.equal(plan.threads[0].id, "thread:5");
  assert.equal(plan.threads[0].stageAct, 6);
  assert.equal(chapterCardTitle(plan.story, storyChapterOf(plan)), "Story 2 · Chapter 1");
  assert.equal(reduced.snapshot.counters.thread, 5);
  assert.equal(reduced.snapshot.counters.fact, 4);
  assert.deepEqual(reduced.operations.threads.closed, ["thread:2", "thread:3", "thread:4"]);
  assert.equal(reduced.snapshot.quests[0].threadId, undefined);
  assert.equal(reduced.snapshot.quests[0].status, "abandoned");
  assert.ok(
    reduced.operations.quests.some(
      (entry) => entry.op === "update" && entry.id === "quest:1" && entry.changes.threadId === null,
    ),
  );
  assert.equal(reduced.snapshot.pressures.length, 2);
  assert.equal(reduced.snapshot.pressures[1].id, "pressure:2");
  assert.ok(
    reduced.notices.some(
      (notice) =>
        notice.code === "thread_left_behind" &&
        notice.message === "Left behind: The Side Road: The road floods.",
    ),
  );
  assert.ok(
    reduced.notices.some(
      (notice) => notice.code === "thread_left_behind" && notice.message === "Left behind: The Inn.",
    ),
  );
  assert.equal(
    reduced.notices.some((notice) => notice.message.includes("The Quiet Loft")),
    false,
    "a non-in-play thread gets no left-behind notice",
  );
  assert.deepEqual(
    reduced.snapshot.facts.map((fact) => fact.id),
    ["fact:2", "fact:3", "fact:4"],
  );

  const parentWith12 = arcSnapshot(parentPlan, {
    storyPoint: 5,
    counters: { npc: 1, quest: 1, pressure: 12, fact: 4, thread: 4 },
    npcs: parent.npcs,
    quests: parent.quests,
    pressures: Array.from({ length: 12 }, (_, index) =>
      arcPressure({ id: `pressure:${index + 1}`, status: "active" }),
    ),
    facts: parent.facts,
  });
  const limit = reduceArc(parentWith12, arcResponse(), {
    plan: {
      mode: "chapter_replan",
      copy: {
        ...copy,
        pressureCreate: null,
        pressureNotice: "limit",
        plan: { ...app.plan },
      },
    },
  });
  assert.equal(limit.ok, true, JSON.stringify(limit));
  assert.equal(limit.snapshot.pressures.length, 12);
  assert.ok(limit.notices.some((notice) => notice.code === "chapter_pressure_limit"));
  const missing = reduceArc(parent, arcResponse(), {
    plan: {
      mode: "chapter_replan",
      copy: { ...copy, pressureCreate: null, pressureNotice: "missing", plan: { ...app.plan } },
    },
  });
  assert.equal(missing.ok, true, JSON.stringify(missing));
  assert.ok(missing.notices.some((notice) => notice.code === "chapter_pressure_missing"));
});

test("Story Plan removes unreferenced resolved pressures before the pressure cap check", () => {
  const parentPlan = storyEndedParent({ actCount: 40 });
  const parent = arcSnapshot(parentPlan, {
    storyPoint: 40,
    counters: { npc: 1, quest: 1, pressure: 4, fact: 1, thread: 4 },
    pressures: [
      arcPressure({ id: "pressure:1", status: "resolved" }),
      arcPressure({ id: "pressure:2", status: "resolved" }),
      arcPressure({ id: "pressure:3", status: "active" }),
      arcPressure({ id: "pressure:4", status: "resolved" }),
    ],
    facts: [
      {
        id: "fact:1",
        text: "An old note about [pressure:2].",
        kind: "clue",
        status: "active",
        due: null,
        dueShownStoryPoint: null,
      },
    ],
    quests: [
      {
        id: "quest:1",
        title: "Keep the harbor",
        kind: "side",
        status: "active",
        objective: "Hold it.",
        involvedIds: [],
        pressureId: "pressure:4",
        due: null,
        dueShownStoryPoint: null,
      },
    ],
  });
  assert.equal(validateWorldSnapshot(parent).ok, true);
  const parsed = parseStoryPlanResponse(
    storyPlanReply(),
    storyParseContext(parentPlan, { counters: parent.counters }),
  );
  assert.equal(parsed.ok, true, JSON.stringify(parsed));
  const app = parsed.application;
  const copy = {
    mode: "story",
    plan: app.plan,
    nextThreadCounter: app.nextThreadCounter,
    closedIds: app.closedIds,
    pressureCreate: null,
    pressureNotice: null,
    dropped: app.dropped,
  };
  const reduced = reduceArc(parent, arcResponse(), { plan: { mode: "chapter_replan", copy } });
  assert.equal(reduced.ok, true, JSON.stringify(reduced));
  assert.deepEqual(
    reduced.snapshot.pressures.map((entry) => entry.id),
    ["pressure:2", "pressure:3", "pressure:4"],
    "the unreferenced resolved pressure is removed; referenced and active ones stay",
  );
  assert.deepEqual(reduced.snapshot.counters, { ...parent.counters, thread: 5 });
  assert.equal(
    reduced.snapshot.counters.pressure,
    parent.counters.pressure,
    "the pressure counter is unchanged",
  );
  assert.equal(parent.pressures.length, 4, "the parent snapshot stays unchanged");
  assert.equal(reduced.snapshot.facts[0].id, "fact:1");

  const twelvePressures = Array.from({ length: 12 }, (_, index) =>
    arcPressure({ id: `pressure:${index + 1}`, status: index >= 10 ? "resolved" : "active" }),
  );
  const parentWith12 = arcSnapshot(parentPlan, {
    storyPoint: 40,
    counters: { npc: 1, quest: 1, pressure: 12, fact: 0, thread: 4 },
    pressures: twelvePressures,
    facts: [],
    quests: [],
  });
  assert.equal(validateWorldSnapshot(parentWith12).ok, true);
  const storm = {
    name: "Storm",
    goal: "Break the wall.",
    sign: "The sky turns green.",
    consequence: "The harbor floods.",
    moves: ["Rain.", "Crack.", "Quay floods.", "Harbor floods."],
  };
  const parsed12 = parseStoryPlanResponse(
    storyPlanReply({ pressures: [storm] }),
    storyParseContext(parentPlan, { counters: parentWith12.counters }),
  );
  assert.equal(parsed12.ok, true, JSON.stringify(parsed12));
  const app12 = parsed12.application;
  const reduced12 = reduceArc(parentWith12, arcResponse(), {
    plan: {
      mode: "chapter_replan",
      copy: {
        mode: "story",
        plan: app12.plan,
        nextThreadCounter: app12.nextThreadCounter,
        closedIds: app12.closedIds,
        pressureCreate: {
          op: "create",
          id: "pressure:13",
          name: storm.name,
          goal: storm.goal,
          sign: storm.sign,
          consequence: storm.consequence,
          moves: [...storm.moves],
          status: "active",
          clock: { segments: 4, filled: 0 },
          cadence: 4,
          lastMoveStoryPoint: 41,
          nudgedStoryPoint: null,
        },
        pressureNotice: null,
        dropped: app12.dropped,
      },
    },
  });
  assert.equal(reduced12.ok, true, JSON.stringify(reduced12));
  assert.equal(reduced12.snapshot.pressures.length, 11);
  assert.equal(reduced12.snapshot.pressures.filter((entry) => entry.id === "pressure:13").length, 1);
  assert.equal(reduced12.snapshot.counters.pressure, 13);
  assert.equal(
    reduced12.notices.some((notice) => notice.code === "chapter_pressure_limit"),
    false,
    "two removed resolved pressures free room for the new story pressure",
  );
});

test("failed Story Plan keeps the ended story, stamps the gap, and retries after three story points", () => {
  const parentPlan = storyEndedParent({ actCount: 8 });
  const parent = arcSnapshot(parentPlan, {
    storyPoint: 8,
    counters: { quest: 1, thread: 4 },
    quests: [
      {
        id: "quest:1",
        title: "Old quest",
        kind: "side",
        status: "active",
        objective: "Finish.",
        involvedIds: [],
        threadId: "thread:2",
        due: null,
        dueShownStoryPoint: null,
      },
    ],
  });
  const failedPlan = {
    ...structuredClone(parentPlan),
    lastReplanAttemptStoryPoint: null,
    planOutputExhaustedAct: 9,
  };
  const copy = {
    mode: "failed",
    plan: failedPlan,
    nextThreadCounter: 4,
    closedIds: [],
    pressureCreate: null,
    pressureNotice: null,
    dropped: [],
  };
  const failed = reduceArc(parent, arcResponse(), { plan: { mode: "chapter_replan", copy } });
  assert.equal(failed.ok, true, JSON.stringify(failed));
  const plan = failed.snapshot.plan;
  assert.equal(plan.story, 1);
  assert.equal(plan.chapter, 4);
  assert.equal(plan.storyStartChapter, 1);
  assert.equal(plan.storyChapters, 3);
  assert.equal(plan.mainVacant, true);
  assert.deepEqual(
    plan.threads.map((thread) => thread.id),
    ["thread:2", "thread:3", "thread:4"],
    "a failed Story Plan keeps the old side threads in play",
  );
  assert.equal(storyEnded(plan), true);
  assert.equal(storyChapterOf(plan), 4);
  assert.equal(plan.lastReplanAttemptStoryPoint, 9);
  assert.equal(plan.planOutputExhaustedAct, 9);
  assert.deepEqual(failed.operations.threads.closed, []);
  assert.equal(failed.snapshot.quests[0].threadId, "thread:2");
  assert.equal(
    failed.notices.some((notice) => notice.code === "thread_left_behind"),
    false,
    "the failure emits no left-behind notices",
  );
  assert.equal(
    worldStoryLine({
      story: {
        number: plan.story,
        chapter: plan.storyChapters,
        chapters: plan.storyChapters,
        ended: storyEnded(plan),
      },
    }),
    "Story 1 complete. Your next action starts a new story.",
  );
  const failureNotice = failed.notices.find((notice) => notice.code === "story_plan_failed");
  assert.equal(
    failureNotice?.message,
    "The new story plan failed. The next attempt waits for the normal gap.",
  );
  assert.equal(
    failed.notices.some((notice) => notice.code === "chapter_replan_failed"),
    false,
  );
  assert.deepEqual(deriveReplanEligibility(plan), { eligible: true, trigger: "story" });
  assert.equal(isReplanGapSkip(plan.lastReplanAttemptStoryPoint, 11), true);
  assert.equal(isReplanGapSkip(plan.lastReplanAttemptStoryPoint, 12), false);

  const plainFailed = reduceArc(parent, arcResponse(), {
    plan: {
      mode: "chapter_replan",
      copy: { ...copy, plan: structuredClone(parentPlan) },
    },
  });
  assert.equal(plainFailed.ok, true, JSON.stringify(plainFailed));
  assert.equal(plainFailed.snapshot.plan.planOutputExhaustedAct, null);
  assert.equal(plainFailed.snapshot.plan.lastReplanAttemptStoryPoint, 9);

  // Retry after the 3-story-point gap closes the kept side threads with visible
  // left-behind notices.
  const retryParent = { ...failed.snapshot, storyPoint: 11 };
  const retryParsed = parseStoryPlanResponse(
    storyPlanReply({
      dropped: [{ id: "thread:2", outcome: "The road floods." }, { id: "thread:3" }],
    }),
    storyParseContext(retryParent.plan, {
      counters: retryParent.counters,
      actCount: retryParent.plan.actCount + 1,
    }),
  );
  assert.equal(retryParsed.ok, true, JSON.stringify(retryParsed));
  const retryApp = retryParsed.application;
  assert.deepEqual(retryApp.closedIds, ["thread:2", "thread:3", "thread:4"]);
  const retried = reduceArc(retryParent, arcResponse(), {
    plan: {
      mode: "chapter_replan",
      copy: {
        mode: "story",
        plan: retryApp.plan,
        nextThreadCounter: retryApp.nextThreadCounter,
        closedIds: retryApp.closedIds,
        pressureCreate: null,
        pressureNotice: "missing",
        dropped: retryApp.dropped,
      },
    },
  });
  assert.equal(retried.ok, true, JSON.stringify(retried));
  assert.equal(retried.snapshot.plan.story, 2);
  assert.equal(retried.snapshot.plan.chapter, 4);
  assert.equal(storyChapterOf(retried.snapshot.plan), 1);
  assert.equal(retried.snapshot.plan.lastReplanAttemptStoryPoint, null);
  assert.equal(retried.snapshot.plan.planOutputExhaustedAct, null);
  assert.deepEqual(retried.operations.threads.closed, ["thread:2", "thread:3", "thread:4"]);
  assert.equal(retried.snapshot.quests[0].threadId, undefined);
  assert.deepEqual(
    retried.notices.filter((notice) => notice.code === "thread_left_behind").map((notice) => notice.message),
    ["Left behind: The Side Road: The road floods.", "Left behind: The Inn."],
  );
});

test("new_story direction priority, parse, and story copy validation", () => {
  const storyPlan = arcPlan({
    chapter: 4,
    story: 2,
    storyStartChapter: 4,
    storyChapters: 3,
    actCount: 6,
    threads: [fullThread({ id: "thread:5", title: "New main", stageAct: 6 })],
  });
  const base = {
    kind: "act",
    plan: storyPlan,
    pressures: [],
    actCount: 7,
    parentIdleActs: 0,
    hasCheckOffer: false,
    moveDelivered: false,
    ancestorMoveDelivered: false,
    pendingMoveOffer: false,
    storyPlanApplied: true,
  };
  assert.deepEqual(selectTurnDirection(base), { kind: "new_story" });
  assert.equal(selectTurnDirection({ ...base, storyPlanApplied: false }), null);
  assert.equal(selectTurnDirection({ ...base, hasCheckOffer: true }), null);
  assert.equal(selectTurnDirection({ ...base, moveDelivered: true }), null);
  assert.equal(selectTurnDirection({ ...base, kind: "roll" }), null);
  assert.deepEqual(
    selectTurnDirection({ ...base, pressures: [arcPressure({ status: "triggered", triggerShown: false })] }),
    { kind: "pressure_trigger", pressureId: "pressure:1" },
  );
  assert.deepEqual(
    selectTurnDirection({ ...base, plan: arcPlan({ ...storyPlan, pendingChapterEnd: "thread:5" }) }),
    { kind: "aftermath" },
  );
  assert.deepEqual(
    selectTurnDirection({
      ...base,
      time: { day: 2, part: "morning" },
      facts: [dueFact("fact:1", { day: 1, part: "morning" })],
      quests: [],
    }),
    { kind: "new_story" },
  );
  const beatPlan = arcPlan({ actCount: 11, threads: [fullThread({ stageAct: 0 })] });
  assert.deepEqual(selectTurnDirection({ ...base, plan: beatPlan, actCount: 12, parentIdleActs: 2 }), {
    kind: "new_story",
  });
  assert.deepEqual(
    selectTurnDirection({
      ...base,
      plan: beatPlan,
      actCount: 12,
      parentIdleActs: 2,
      storyPlanApplied: false,
    }),
    { kind: "main_beat", threadId: "thread:1", beat: "turn" },
  );
  const finalePlan = arcPlan({
    actCount: 29,
    threads: [fullThread({ stage: "finale", stageAct: 22, conclusionDeliveredAct: 22 })],
  });
  assert.deepEqual(selectTurnDirection({ ...base, plan: finalePlan, actCount: 30 }), {
    kind: "closing",
    threadId: "thread:1",
  });
  const resolvedPlan = arcPlan({
    actCount: 32,
    closingDirectionAct: 30,
    finaleIdleActs: 4,
    threads: [fullThread({ stage: "finale", stageAct: 22, conclusionDeliveredAct: 22 })],
  });
  assert.deepEqual(selectTurnDirection({ ...base, plan: resolvedPlan, actCount: 33 }), {
    kind: "world_resolves",
    threadId: "thread:1",
  });

  // Turn validation of the Story Plan act and its new_story direction.
  const parentPlan = storyEndedParent({ actCount: 5 });
  const parent = arcSnapshot(parentPlan, {
    storyPoint: 5,
    counters: { pressure: 1, thread: 4 },
    pressures: [arcPressure({ id: "pressure:1", status: "resolved" })],
  });
  assert.equal(validateWorldSnapshot(parent).ok, true);
  const parsed = parseStoryPlanResponse(
    storyPlanReply(),
    storyParseContext(parentPlan, { counters: parent.counters }),
  );
  assert.equal(parsed.ok, true, JSON.stringify(parsed));
  const app = parsed.application;
  const copy = {
    mode: "story",
    plan: app.plan,
    nextThreadCounter: app.nextThreadCounter,
    closedIds: app.closedIds,
    pressureCreate: null,
    pressureNotice: "missing",
    dropped: app.dropped,
  };
  const direction = { kind: "new_story" };
  const reduced = reduceArc(parent, arcResponse(), {
    plan: { mode: "chapter_replan", copy },
    direction,
  });
  assert.equal(reduced.ok, true, JSON.stringify(reduced));
  assert.deepEqual(reduced.snapshot.pressures, [], "the unreferenced resolved pressure is removed");
  const now = "2026-12-17T00:00:00.000Z";
  const model = {
    modelName: "fixture",
    providerImplementation: "fixture",
    usage: { promptTokens: null, outputTokens: null, reasoningTokens: null },
    latencyMs: 0,
    finishReason: "stop",
    repairAttempted: false,
    repairSucceeded: false,
    promptCharacters: 0,
    promptTokenBudget: null,
    promptCuts: [],
    rawOutputs: [],
  };
  const makeTurn = (overrides = {}) => {
    const request = {
      kind: "act",
      parentRequestId: "req-parent",
      expectedHeadRequestId: "req-parent",
      regenerateTargetRequestId: null,
      action: { kind: "do", text: "Begin again." },
      ...(overrides.request ?? {}),
    };
    return {
      schemaVersion: SAVE_VERSION,
      id: "tavola:turn:00000000-0000-4000-8000-000000000003",
      campaignId: "tavola:campaign:00000000-0000-4000-8000-000000000001",
      parentId: "tavola:turn:00000000-0000-4000-8000-000000000002",
      kind: "act",
      requestId: "req-story",
      requestHash: sha256(canonicalJson(request)),
      request,
      storyPoint: reduced.snapshot.storyPoint,
      rulesVersion: SAVE_VERSION,
      response: { prose: "Prose.", recap: "Recap.", suggestions: [] },
      roll: null,
      backOff: null,
      move: null,
      operations: reduced.operations,
      notices: reduced.notices,
      model,
      records: { status: "applied", model, failureCode: null },
      checkDecision: { status: "none", model, failureCode: null },
      planCall: { status: "replanned", trigger: "story", model, failureCode: null },
      push: null,
      direction,
      chapterEnd: null,
      chapterCard: null,
      chapterReplanCopy: copy,
      timing: { requestedAt: now, startedAt: now, proseReadyAt: now },
      stateAfter: reduced.snapshot,
      createdAt: now,
      ...overrides.fields,
    };
  };
  const turn = makeTurn();
  const valid = validateTurnDocument(turn, { parentSnapshot: parent });
  assert.equal(valid.ok, true, JSON.stringify(valid.errors));
  const nonStoryRemoval = validateTurnDocument(
    makeTurn({
      fields: {
        planCall: { status: "replanned", trigger: "chapter", model, failureCode: null },
        chapterReplanCopy: { ...copy, mode: "replan" },
      },
    }),
    { parentSnapshot: parent },
  );
  assert.equal(nonStoryRemoval.ok, false);
  assert.ok(
    nonStoryRemoval.errors.some(
      (entry) => entry.path === "stateAfter.pressures" && entry.code === "pressure.removed",
    ),
    "pressure removal is accepted only on a Story Plan copy",
  );
  const activeParent = arcSnapshot(parentPlan, {
    storyPoint: 5,
    counters: { pressure: 1, thread: 4 },
    pressures: [arcPressure({ id: "pressure:1", status: "active" })],
  });
  const activeRemoval = validateTurnDocument(turn, { parentSnapshot: activeParent });
  assert.equal(activeRemoval.ok, false);
  assert.ok(
    activeRemoval.errors.some(
      (entry) => entry.path === "stateAfter.pressures" && entry.code === "pressure.removed",
    ),
    "a Story Plan copy removes only resolved pressures",
  );
  assert.equal(
    validateTurnDocument(turn, { parentSnapshot: arcSnapshot(arcPlan({ chapter: 4 })) }).ok,
    false,
  );
  assert.equal(
    validateTurnDocument(makeTurn({ fields: { direction: { kind: "new_story", threadId: "thread:5" } } }), {
      parentSnapshot: parent,
    }).ok,
    false,
  );
  assert.equal(
    validateTurnDocument(makeTurn({ fields: { direction: null, chapterReplanCopy: null } }), {
      parentSnapshot: parent,
    }).ok,
    false,
    "a story plan call needs its copy",
  );
  assert.equal(
    validateTurnDocument(
      makeTurn({
        fields: { planCall: { status: "failed", trigger: "story", model, failureCode: "provider_error" } },
      }),
      { parentSnapshot: parent },
    ).ok,
    false,
    "a story copy needs a successful story plan call",
  );
  assert.equal(
    validateTurnDocument(
      makeTurn({
        fields: {
          stateAfter: {
            ...reduced.snapshot,
            plan: { ...reduced.snapshot.plan, lastReplanAttemptStoryPoint: 6 },
          },
        },
      }),
      { parentSnapshot: parent },
    ).ok,
    false,
    "a story copy clears the failure timestamp",
  );
  assert.equal(
    validateTurnDocument(
      makeTurn({ fields: { chapterReplanCopy: { ...copy, dropped: [{ id: "thread:9", outcome: null }] } } }),
      { parentSnapshot: parent },
    ).ok,
    false,
    "a dropped entry must be in closedIds",
  );
  const regenerated = makeTurn({
    request: { regenerateTargetRequestId: "req-parent" },
    fields: {
      planCall: null,
      checkDecision: { status: "copied", model: null, failureCode: null },
      requestId: "req-story-regen",
      id: "tavola:turn:00000000-0000-4000-8000-000000000004",
    },
  });
  // The helper spreads overrides.request only into the tuple; rebuild hash for it.
  assert.equal(regenerated.request.regenerateTargetRequestId, "req-parent");
  delete regenerated.requestHash;
  regenerated.requestHash = sha256(canonicalJson(regenerated.request));
  const regenValid = validateTurnDocument(regenerated, { parentSnapshot: parent });
  assert.equal(regenValid.ok, true, JSON.stringify(regenValid.errors));
  const copied = copiedChapterReplanForTarget(valid.value);
  assert.equal(copied.mode, "story");
  assert.deepEqual(copied.dropped, copy.dropped);
  assert.notEqual(copied.dropped, copy.dropped);
  assert.notEqual(copied.plan, copy.plan);
});

function linkedQuestFor(id, status, threadId = "thread:1") {
  return {
    id,
    title: `Quest ${id}`,
    kind: "side",
    status,
    objective: "Finish the task.",
    involvedIds: [],
    threadId,
    due: null,
    dueShownStoryPoint: null,
  };
}

function finaleMainParent(quests, extraThreads = []) {
  return arcSnapshot(
    arcPlan({
      actCount: 33,
      threads: [fullThread({ stage: "finale", stageAct: 30, conclusionDeliveredAct: 30 }), ...extraThreads],
    }),
    {
      storyPoint: 33,
      counters: {
        quest: Math.max(0, ...quests.map((quest) => Number(quest.id.slice("quest:".length)))),
        thread: 1 + extraThreads.length,
      },
      quests,
    },
  );
}

test("main terminalClosed needs a linked quest closed this turn and never uses recap for automatic close", () => {
  // B A34 shape: main already at finale, both linked quests resolved in earlier turns,
  // Records proposes no quest close, no closedThreads, and no finaleHow; recap is not a choice.
  const a34Parent = finaleMainParent([
    linkedQuestFor("quest:1", "resolved"),
    linkedQuestFor("quest:2", "resolved"),
  ]);
  const a34 = reduceArc(
    a34Parent,
    arcResponse({ recap: "The harbor keeper lays out two terms and waits for an answer." }),
  );
  assert.equal(a34.ok, true, JSON.stringify(a34));
  assert.equal(a34.chapterEnd, null);
  assert.equal(a34.snapshot.plan.mainVacant, false);
  assert.deepEqual(
    a34.snapshot.plan.threads.map((thread) => thread.id),
    ["thread:1"],
  );
  assert.equal(a34.snapshot.plan.pendingChapterEnd, null);
  assert.equal(a34.snapshot.plan.closeHow, null);
  assert.deepEqual(a34.operations.threads.closed, []);
  assert.equal(validateWorldSnapshot(a34.snapshot).ok, true);

  // Side threads keep the prior terminal rule: a side thread whose linked quests closed
  // earlier still closes without a same-turn quest close, without touching the main.
  const sideParent = finaleMainParent(
    [linkedQuestFor("quest:3", "resolved", "thread:2")],
    [fullThread({ id: "thread:2", title: "Side thread", stage: "open" })],
  );
  const sideClose = reduceArc(sideParent, arcResponse({ recap: "Nothing settled for main." }));
  assert.equal(sideClose.ok, true, JSON.stringify(sideClose));
  assert.deepEqual(
    sideClose.snapshot.plan.threads.map((thread) => thread.id),
    ["thread:1"],
  );
  assert.equal(sideClose.snapshot.plan.mainVacant, false);
  assert.equal(sideClose.chapterEnd, null);

  // A linked quest that closes in THIS turn still terminal-closes the finale main,
  // but terminal-only close stores closeHow null instead of the recap.
  const closingParent = finaleMainParent([
    linkedQuestFor("quest:1", "resolved"),
    linkedQuestFor("quest:2", "active"),
  ]);
  const terminalResponse = arcResponse({
    recap: "You sealed the bargain and turned away from the desk.",
    changes: { quests: [{ op: "update", id: "quest:2", changes: { status: "resolved" } }] },
  });
  const terminal = reduceArc(closingParent, terminalResponse);
  assert.equal(terminal.ok, true, JSON.stringify(terminal));
  assert.equal(terminal.chapterEnd, null);
  assert.equal(terminal.snapshot.plan.mainVacant, true);
  assert.equal(terminal.snapshot.plan.pendingChapterEnd, "thread:1");
  assert.equal(terminal.snapshot.plan.closeHow, null, "terminal-only close never stores recap");
  assert.deepEqual(terminal.operations.threads.closed, ["thread:1"]);
  assert.equal(validateWorldSnapshot(terminal.snapshot).ok, true);

  const regenerated = reduceArc(closingParent, terminalResponse, {
    regeneration: { copiedCheck: null, storedMove: null },
  });
  assert.equal(regenerated.ok, true, JSON.stringify(regenerated));
  assert.deepEqual(regenerated.snapshot.plan.closeHow, terminal.snapshot.plan.closeHow);
  assert.deepEqual(regenerated.snapshot.plan.pendingChapterEnd, "thread:1");
  assert.deepEqual(regenerated.chapterEnd, terminal.chapterEnd);

  // A supplied finaleHow is non-recap support that remains allowed.
  const withHow = reduceArc(closingParent, { ...terminalResponse, finaleHow: "You sealed the bargain." });
  assert.equal(withHow.ok, true, JSON.stringify(withHow));
  assert.equal(withHow.snapshot.plan.closeHow, "You sealed the bargain.");

  // Explicit Records close keeps its existing recap fallback and finaleHow behavior.
  const explicit = reduceArc(
    a34Parent,
    arcResponse({
      recap: "You settle the main thread yourself.",
      changes: { threads: { advanced: [], closed: ["thread:1"] } },
    }),
  );
  assert.equal(explicit.ok, true, JSON.stringify(explicit));
  assert.equal(explicit.snapshot.plan.pendingChapterEnd, "thread:1");
  assert.equal(explicit.snapshot.plan.closeHow, "You settle the main thread yourself.");
  assert.equal(validateWorldSnapshot(explicit.snapshot).ok, true);

  // Deferred through a later paused-check offer, then Roll or Back off: closeHow stays null
  // and the chapter ends cleanly with a valid world snapshot.
  const offerAct = reduceArc(terminal.snapshot, arcResponse({ check: { ...ARC_OFFER } }));
  assert.equal(offerAct.ok, true, JSON.stringify(offerAct));
  assert.equal(offerAct.chapterEnd, null);
  assert.equal(offerAct.snapshot.plan.pendingChapterEnd, "thread:1");
  assert.equal(offerAct.snapshot.plan.closeHow, null);
  assert.equal(validateWorldSnapshot(offerAct.snapshot).ok, true);
  for (const kind of ["roll", "back_off"]) {
    const resolved = reduceArc(offerAct.snapshot, arcResponse(), {
      kind,
      checkId: offerAct.snapshot.pendingCheck.id,
    });
    assert.equal(resolved.ok, true, JSON.stringify(resolved));
    assert.equal(resolved.chapterEnd, 1, kind);
    assert.equal(resolved.snapshot.plan.pendingChapterEnd, null, kind);
    assert.equal(resolved.snapshot.plan.closeHow, null, kind);
    assert.equal(validateWorldSnapshot(resolved.snapshot).ok, true, kind);
  }

  // A same-turn linked quest close on a paused-check offering act still ignores main close.
  const pausedClose = reduceArc(
    closingParent,
    arcResponse({
      check: { ...ARC_OFFER },
      changes: { quests: [{ op: "update", id: "quest:2", changes: { status: "resolved" } }] },
    }),
  );
  assert.equal(pausedClose.ok, true, JSON.stringify(pausedClose));
  assert.equal(pausedClose.snapshot.plan.mainVacant, false);
  assert.equal(pausedClose.snapshot.plan.closeHow, null);
  assert.ok(pausedClose.notices.some((notice) => notice.code === "main_close_ignored"));
});

test("world_resolves direction never ticks the clock automatically when Records omits time", () => {
  const parent = finaleMainParent([linkedQuestFor("quest:1", "resolved")]);
  parent.time = { day: 1, part: "evening" };
  const closed = reduceArc(parent, arcResponse({ recap: "The world settles the question." }), {
    direction: { kind: "world_resolves", threadId: "thread:1" },
  });
  assert.equal(closed.ok, true, JSON.stringify(closed));
  assert.equal(closed.chapterEnd, 1);
  assert.deepEqual(closed.snapshot.time, { day: 1, part: "evening" });
  assert.equal(closed.snapshot.plan.closeHow, null);
});

test("chapter Replan promote copy emits the plain public notice only for side promotion", () => {
  const parent = arcSnapshot(
    arcPlan({
      actCount: 5,
      threads: [
        fullThread({ id: "thread:1" }),
        fullThread({ id: "thread:2", title: "Side tide road", inPlay: true }),
      ],
    }),
    { storyPoint: 5, counters: { thread: 2 } },
  );
  const promoted = promoteSideToMain(parent.plan, "thread:2", 6).plan;
  const promoteCopy = {
    mode: "promote",
    plan: promoted,
    nextThreadCounter: 2,
    closedIds: [],
    pressureCreate: null,
    pressureNotice: null,
    dropped: [],
  };
  const promotedResult = reduceArc(parent, arcResponse(), {
    plan: { mode: "chapter_replan", copy: promoteCopy },
  });
  assert.equal(promotedResult.ok, true, JSON.stringify(promotedResult));
  const publicNotices = promotedResult.notices.filter((notice) => notice.code === "chapter_replan_promoted");
  assert.equal(publicNotices.length, 1);
  assert.equal(publicNotices[0].message.length <= 300, true);
  assert.ok(!publicNotices[0].message.includes("thread:"));
  assert.ok(!publicNotices[0].message.includes("Replan"));

  const failedPlan = { ...parent.plan, threads: parent.plan.threads.map((t) => ({ ...t })) };
  const failedCopy = { ...promoteCopy, mode: "failed", plan: failedPlan };
  const failedResult = reduceArc(parent, arcResponse(), {
    plan: { mode: "chapter_replan", copy: failedCopy },
  });
  assert.equal(failedResult.ok, true, JSON.stringify(failedResult));
  assert.equal(
    failedResult.notices.some((notice) => notice.code === "chapter_replan_promoted"),
    false,
  );
  assert.equal(
    failedResult.notices.some((notice) => notice.code === "chapter_replan_failed"),
    true,
  );
});

// ---------------------------------------------------------------------------
// Beta.13 conclusion timing, holds, limits, and player closes (design section 8)
// ---------------------------------------------------------------------------

const BETA13_NOW = "2026-12-17T00:00:00.000Z";

function beta13Model() {
  return {
    modelName: "fixture",
    providerImplementation: "fixture",
    usage: { promptTokens: null, outputTokens: null, reasoningTokens: null },
    latencyMs: 0,
    finishReason: "stop",
    repairAttempted: false,
    repairSucceeded: false,
    promptCharacters: 0,
    promptTokenBudget: null,
    promptCuts: [],
    rawOutputs: [],
  };
}

let beta13TurnCounter = 0;

// Mirrors publishModelTurn in src/server/turns.ts for act Turns, including the
// chapter card choice rule (immediate world_resolves override or parent closeHow).
function actTurnFromOutcome(parent, outcome, direction, overrides = {}) {
  beta13TurnCounter += 1;
  const suffix = String(beta13TurnCounter).padStart(12, "0");
  const model = beta13Model();
  const request = {
    kind: "act",
    parentRequestId: "req-parent",
    expectedHeadRequestId: "req-parent",
    regenerateTargetRequestId: null,
    action: { kind: "do", text: "Act on the conclusion." },
    ...(overrides.request ?? {}),
  };
  const cardChapterEnd = outcome.chapterEnd;
  const chapterCard =
    cardChapterEnd === null
      ? null
      : {
          chapter: cardChapterEnd,
          story: parent.plan.story,
          storyChapter: cardChapterEnd - parent.plan.storyStartChapter + 1,
          storyEnd: cardChapterEnd - parent.plan.storyStartChapter + 1 >= parent.plan.storyChapters,
          recaps: outcome.response.recap.trim().length > 0 ? [outcome.response.recap] : [],
          choice:
            outcome.chapterChoice ?? (parent.plan.pendingChapterEnd !== null ? parent.plan.closeHow : null),
        };
  const turn = {
    schemaVersion: SAVE_VERSION,
    id: `tavola:turn:00000000-0000-4000-8000-${suffix}`,
    campaignId: "tavola:campaign:00000000-0000-4000-8000-000000000099",
    parentId: "tavola:turn:00000000-0000-4000-8000-000000000001",
    kind: "act",
    requestId: `req-beta13-${beta13TurnCounter}`,
    requestHash: sha256(canonicalJson(request)),
    request,
    storyPoint: outcome.snapshot.storyPoint,
    rulesVersion: SAVE_VERSION,
    response: {
      prose: "Prose.",
      recap: outcome.response.recap,
      suggestions: outcome.response.suggestions,
      ...(outcome.response.check !== undefined ? { check: outcome.response.check } : {}),
    },
    roll: outcome.roll ?? null,
    backOff: null,
    move: outcome.move ?? null,
    operations: outcome.operations,
    notices: outcome.notices,
    model,
    records: { status: "applied", model, failureCode: null },
    checkDecision: {
      status: outcome.response.check !== undefined ? "check" : "none",
      model,
      failureCode: null,
    },
    planCall: null,
    push:
      direction !== null && (direction.kind === "push" || direction.kind === "main_beat")
        ? { threadId: direction.threadId }
        : null,
    direction,
    chapterEnd: outcome.chapterEnd,
    chapterCard,
    chapterReplanCopy: null,
    timing: { requestedAt: BETA13_NOW, startedAt: BETA13_NOW, proseReadyAt: BETA13_NOW },
    stateAfter: outcome.snapshot,
    createdAt: BETA13_NOW,
    ...(overrides.turn ?? {}),
  };
  return turn;
}

function beta13RawRecords(overrides = {}) {
  return {
    recap: "The harbor settles.",
    usedComplication: false,
    scene: { location: "Dock" },
    npcs: [],
    quests: [],
    facts: [],
    pressures: [],
    suggestions: [],
    ...overrides,
  };
}

function beta13Select(parent, extra = {}) {
  return selectTurnDirection({
    kind: "act",
    plan: parent.plan,
    pressures: parent.pressures,
    actCount: parent.plan.actCount + 1,
    parentIdleActs: parent.plan.idleActs,
    hasCheckOffer: false,
    moveDelivered: false,
    ancestorMoveDelivered: false,
    pendingMoveOffer: false,
    ...extra,
  });
}

test("beta.13 test 1: approach keeps 10-act gate, push-path gate, combined win hold, and actCount timing", () => {
  const turnedMain = (stageAct, extra = {}) => fullThread({ stage: "turned", stageAct, ...extra });
  const quietParent = (actCount, mainExtra = {}, planExtra = {}) =>
    arcSnapshot(arcPlan({ actCount, idleActs: 2, threads: [turnedMain(12, mainExtra)], ...planExtra }), {
      storyPoint: actCount + 1,
    });

  assert.equal(RULES.direction.mainConclusionBeatActs, 10);
  const beforeGate = quietParent(20); // next fresh act is 21, only 9 acts after stageAct 12
  assert.equal(mainBeatDue(beforeGate.plan, 21), null);
  assert.notEqual(beta13Select(beforeGate)?.beat, "conclusion");
  const atGate = quietParent(21); // next fresh act is act 22 = stageAct 12 + 10
  assert.equal(mainBeatDue(atGate.plan, 22), "conclusion");
  assert.deepEqual(beta13Select(atGate), {
    kind: "main_beat",
    threadId: "thread:1",
    beat: "conclusion",
  });
  const dueBeforeClock = quietParent(13, {}, { mainConclusionDue: true });
  assert.equal(mainBeatDue(dueBeforeClock.plan, 14), "conclusion");
  assert.deepEqual(beta13Select(dueBeforeClock), {
    kind: "main_beat",
    threadId: "thread:1",
    beat: "conclusion",
  });

  // Push path requires parentIdleActs >= idleActsBeforePush - 1 (2).
  assert.equal(RULES.direction.idleActsBeforePush - 1, 2);
  const lowIdle = quietParent(21, {}, { idleActs: 1 });
  assert.notEqual(beta13Select(lowIdle)?.beat, "conclusion");
  const idleTwo = quietParent(21, {}, { idleActs: 2 });
  assert.equal(beta13Select(idleTwo)?.beat, "conclusion");
  assert.equal(beta13Select(idleTwo, { parentIdleActs: 1 }), null);

  // Combined holdAfterWin holds the approach whatever arrivalHold is.
  for (const arrivalHold of [false, true]) {
    assert.equal(beta13Select(idleTwo, { holdAfterWin: true, arrivalHold }), null);
  }

  // Push path and fresh-act gates.
  for (const extra of [
    { hasCheckOffer: true },
    { moveDelivered: true },
    { ancestorMoveDelivered: true },
    { pendingMoveOffer: true },
    { kind: "roll" },
    { kind: "back_off" },
    { kind: "correction" },
    { kind: "opening" },
  ]) {
    const direction = beta13Select(idleTwo, extra);
    assert.notEqual(direction?.kind, "main_beat", JSON.stringify(extra));
    assert.notEqual(direction?.kind, "push", JSON.stringify(extra));
  }
  // A triggered pressure may ride a Roll, never a conclusion approach.
  const triggered = arcPressure({ status: "triggered", triggerShown: false });
  const rollTrigger = selectTurnDirection({
    kind: "roll",
    plan: idleTwo.plan,
    pressures: [triggered],
    actCount: idleTwo.plan.actCount,
    parentIdleActs: 2,
    hasCheckOffer: false,
    moveDelivered: false,
    ancestorMoveDelivered: false,
    pendingMoveOffer: false,
  });
  assert.deepEqual(rollTrigger, { kind: "pressure_trigger", pressureId: "pressure:1" });

  // Only fresh act Turns advance actCount; Roll and Back off do not.
  const actAdvanced = reduceArc(idleTwo, arcResponse());
  assert.equal(actAdvanced.ok, true, JSON.stringify(actAdvanced));
  assert.equal(actAdvanced.snapshot.plan.actCount, idleTwo.plan.actCount + 1);

  const offer = reduceArc(idleTwo, arcResponse({ check: { ...ARC_OFFER } }));
  assert.equal(offer.ok, true, JSON.stringify(offer));
  assert.equal(offer.snapshot.plan.actCount, idleTwo.plan.actCount + 1, "offering fresh act counts");
  const roll = reduceArc(offer.snapshot, arcResponse(), {
    kind: "roll",
    checkId: offer.snapshot.pendingCheck.id,
  });
  assert.equal(roll.ok, true, JSON.stringify(roll));
  assert.equal(roll.snapshot.plan.actCount, offer.snapshot.plan.actCount, "Roll adds no act");
  const backOff = reduceArc(offer.snapshot, arcResponse(), {
    kind: "back_off",
    checkId: offer.snapshot.pendingCheck.id,
  });
  assert.equal(backOff.ok, true, JSON.stringify(backOff));
  assert.equal(backOff.snapshot.plan.actCount, offer.snapshot.plan.actCount, "Back off adds no act");
});

test("beta.13 test 2: arrival N+1/N+2, bounded narrow arrivalHold, progress never holds, defers", () => {
  const approachAct = 20;
  const planAt = (actCount, planExtra = {}) =>
    arcPlan({
      actCount,
      threads: [fullThread({ stage: "finale", stageAct: approachAct, conclusionDeliveredAct: approachAct })],
      ...planExtra,
    });
  const selectAt = (actCount, extra = {}) =>
    selectTurnDirection({
      kind: "act",
      plan: planAt(actCount - 1),
      pressures: [],
      actCount,
      parentIdleActs: 0,
      hasCheckOffer: false,
      moveDelivered: false,
      ancestorMoveDelivered: false,
      pendingMoveOffer: false,
      ...extra,
    });

  assert.equal(RULES.direction.closingDirectionActs, 2);
  assert.equal(RULES.direction.arrivalHoldUntilActs, 3);
  assert.equal(selectAt(approachAct + 1), null, "N+1 gives no closing (the free turn)");
  assert.deepEqual(selectAt(approachAct + 2), { kind: "closing", threadId: "thread:1" });

  // Single win hold at N+2 defers to N+3.
  assert.equal(selectAt(approachAct + 2, { arrivalHold: true, holdAfterWin: true }), null);
  assert.deepEqual(selectAt(approachAct + 3, { arrivalHold: false }), {
    kind: "closing",
    threadId: "thread:1",
  });
  // Holds at N+2 and N+3 still force arrival at N+4.
  assert.equal(selectAt(approachAct + 2, { arrivalHold: true }), null);
  assert.equal(selectAt(approachAct + 3, { arrivalHold: true }), null);
  assert.deepEqual(selectAt(approachAct + 4, { arrivalHold: true, holdAfterWin: true }), {
    kind: "closing",
    threadId: "thread:1",
  });

  // Combined holdAfterWin from thread progress or main close never holds arrival.
  for (const actCount of [approachAct + 2, approachAct + 3, approachAct + 4]) {
    assert.deepEqual(selectAt(actCount, { holdAfterWin: true, arrivalHold: false }), {
      kind: "closing",
      threadId: "thread:1",
    });
  }

  // Check offers, delivered moves, Roll, Back off, correction, and higher priority defer.
  const trigger = arcPressure({ status: "triggered", triggerShown: false });
  for (const extra of [
    { hasCheckOffer: true },
    { moveDelivered: true },
    { kind: "roll" },
    { kind: "back_off" },
    { kind: "correction" },
  ]) {
    assert.equal(selectAt(approachAct + 2, extra), null, JSON.stringify(extra));
  }
  assert.deepEqual(
    selectAt(approachAct + 2, { pressures: [trigger] }),
    { kind: "pressure_trigger", pressureId: "pressure:1" },
    "pressure trigger has priority over arrival",
  );
  // After a deferred N+2 (check offer or pressure), the first eligible unheld act gets arrival.
  assert.deepEqual(selectAt(approachAct + 3), { kind: "closing", threadId: "thread:1" });

  // If the main closes first, no arrival comes.
  const closedMainPlan = arcPlan({ mainVacant: true, threads: [], actCount: approachAct + 3 });
  assert.equal(closingDirectionDue(closedMainPlan, approachAct + 4), null);
  assert.equal(
    selectTurnDirection({
      kind: "act",
      plan: closedMainPlan,
      pressures: [],
      actCount: approachAct + 4,
      parentIdleActs: 0,
      hasCheckOffer: false,
      moveDelivered: false,
      ancestorMoveDelivered: false,
      pendingMoveOffer: false,
    }),
    null,
  );

  // Reducer effect and arrivalHold not holding world_resolves / aftermath / due.
  const arrivalParent = arcSnapshot(planAt(approachAct + 1), { storyPoint: 20 });
  const arrival = reduceArc(arrivalParent, arcResponse(), {
    direction: { kind: "closing", threadId: "thread:1" },
  });
  assert.equal(arrival.ok, true, JSON.stringify(arrival));
  assert.equal(arrival.snapshot.plan.closingDirectionAct, approachAct + 2);
  assert.equal(arrival.snapshot.plan.finaleIdleActs, 0);
  assert.equal(closingDirectionDue(arrival.snapshot.plan, approachAct + 4, RULES, false), null);
  // A win in the turn AFTER arrival (arrivalHold true) cannot hold anything or close again.
  assert.equal(
    selectTurnDirection({
      kind: "act",
      plan: arrival.snapshot.plan,
      pressures: [],
      actCount: arrival.snapshot.plan.actCount + 1,
      parentIdleActs: 0,
      hasCheckOffer: false,
      moveDelivered: false,
      ancestorMoveDelivered: false,
      pendingMoveOffer: false,
      arrivalHold: true,
      holdAfterWin: true,
    }),
    null,
  );
});

test("beta.13 test 3: world_resolves idle/limit boundaries, never held, exact DoD counter semantics", () => {
  assert.equal(RULES.direction.finaleLimitActs, 12);
  const closingAct = 30;
  const finalePlan = (extra = {}) =>
    arcPlan({
      actCount: 34,
      closingDirectionAct: closingAct,
      finaleIdleActs: 0,
      threads: [fullThread({ stage: "finale", stageAct: 22, conclusionDeliveredAct: 22 })],
      ...extra,
    });
  const dueInput = (plan, actCount, extra = {}) => ({
    kind: "act",
    plan,
    pressures: [],
    actCount,
    parentIdleActs: 0,
    hasCheckOffer: false,
    moveDelivered: false,
    ancestorMoveDelivered: false,
    pendingMoveOffer: false,
    ...extra,
  });

  // Idle 4 boundary.
  const idle4 = finalePlan({ actCount: 34, finaleIdleActs: 4 });
  assert.equal(worldResolvesDue(idle4, 35)?.id, "thread:1");
  assert.deepEqual(selectTurnDirection(dueInput(idle4, 35)), {
    kind: "world_resolves",
    threadId: "thread:1",
  });
  // 12-limit boundary at 12 with idle 0, and not at 11 with idle 3.
  const at12 = finalePlan({ actCount: 41, finaleIdleActs: 0 });
  assert.equal(42 - closingAct, 12);
  assert.equal(worldResolvesDue(at12, 42)?.id, "thread:1");
  assert.deepEqual(selectTurnDirection(dueInput(at12, 42)), {
    kind: "world_resolves",
    threadId: "thread:1",
  });
  assert.equal(worldResolvesDue(at12, 41), null);
  const idle3at11 = finalePlan({ actCount: 40, finaleIdleActs: 3 });
  assert.equal(worldResolvesDue(idle3at11, 41), null);
  assert.equal(selectTurnDirection(dueInput(idle3at11, 41)), null);

  // Never due before closing direction, or after main closes.
  assert.equal(worldResolvesDue(finalePlan({ closingDirectionAct: 0, finaleIdleActs: 4 }), 50), null);
  assert.equal(worldResolvesDue(arcPlan({ mainVacant: true, threads: [] }), 50), null);
  assert.equal(
    selectTurnDirection(dueInput(arcPlan({ mainVacant: true, threads: [] }), 50)),
    null,
    "main already closed: no world_resolves",
  );

  // No hold blocks world_resolves (neither holdAfterWin nor arrivalHold).
  for (const plan of [idle4, at12]) {
    const actCount = plan === idle4 ? 35 : 42;
    for (const holds of [
      { holdAfterWin: true },
      { arrivalHold: true },
      { holdAfterWin: true, arrivalHold: true },
    ]) {
      assert.deepEqual(selectTurnDirection(dueInput(plan, actCount, holds)), {
        kind: "world_resolves",
        threadId: "thread:1",
      });
    }
  }

  // Priority: pressure_trigger beats world_resolves, world_resolves beats due and push.
  const trigger = arcPressure({
    status: "triggered",
    triggerShown: false,
    clock: { segments: 4, filled: 4 },
  });
  assert.deepEqual(selectTurnDirection(dueInput(at12, 42, { pressures: [trigger] })), {
    kind: "pressure_trigger",
    pressureId: "pressure:1",
  });
  const dueTime = { day: 3, part: "morning" };
  assert.deepEqual(
    selectTurnDirection(
      dueInput(at12, 42, {
        parentIdleActs: 2,
        time: dueTime,
        facts: [dueFact("fact:1", dueTime)],
        quests: [],
      }),
    ),
    { kind: "world_resolves", threadId: "thread:1" },
    "world_resolves outranks due and push",
  );

  // Exact DoD counter semantics: ineligible fresh acts still increment actCount,
  // and deferral on the due act makes world_resolves run on the next eligible act.
  const baseParent = arcSnapshot(
    arcPlan({
      actCount: 22,
      closingDirectionAct: 22,
      finaleIdleActs: 0,
      threads: [fullThread({ stage: "finale", stageAct: 20, conclusionDeliveredAct: 20 })],
    }),
    { storyPoint: 21 },
  );
  // Ineligible check-offer act from actCount 22 to 23: no direction, actCount advances.
  assert.equal(beta13Select(baseParent, { hasCheckOffer: true }), null);
  const offerTurn = reduceArc(baseParent, arcResponse({ check: { ...ARC_OFFER } }));
  assert.equal(offerTurn.ok, true, JSON.stringify(offerTurn));
  assert.equal(offerTurn.snapshot.plan.actCount, 23, "ineligible fresh act still increments actCount");
  assert.equal(offerTurn.chapterEnd, null);
  // A Roll resolving that check also adds no act and selects no world_resolves.
  const rollTurn = reduceArc(offerTurn.snapshot, arcResponse(), {
    kind: "roll",
    checkId: offerTurn.snapshot.pendingCheck.id,
  });
  assert.equal(rollTurn.ok, true, JSON.stringify(rollTurn));
  assert.equal(rollTurn.snapshot.plan.actCount, 23);

  // Parent at actCount 33 with closingDirectionAct 22: input actCount 34 is delta 12.
  const nearLimitParent = arcSnapshot(
    arcPlan({
      actCount: 33,
      closingDirectionAct: 22,
      finaleIdleActs: 0,
      threads: [fullThread({ stage: "finale", stageAct: 20, conclusionDeliveredAct: 20 })],
    }),
    { storyPoint: 33 },
  );
  assert.equal(selectTurnDirection(dueInput(nearLimitParent.plan, 33)), null, "delta 11 is not due");
  assert.deepEqual(selectTurnDirection(dueInput(nearLimitParent.plan, 34)), {
    kind: "world_resolves",
    threadId: "thread:1",
  });
  // Deferred at delta 12 by a check offer: ineligible fresh act advances actCount to 34.
  assert.equal(
    selectTurnDirection(dueInput(nearLimitParent.plan, 34, { hasCheckOffer: true })),
    null,
    "check offer defers even when the limit is due",
  );
  const deferredByOffer = reduceArc(nearLimitParent, arcResponse({ check: { ...ARC_OFFER } }));
  assert.equal(deferredByOffer.ok, true, JSON.stringify(deferredByOffer));
  assert.equal(deferredByOffer.chapterEnd, null);
  assert.equal(deferredByOffer.snapshot.plan.actCount, 34);
  const resolveRoll = reduceArc(deferredByOffer.snapshot, arcResponse(), {
    kind: "roll",
    checkId: deferredByOffer.snapshot.pendingCheck.id,
  });
  assert.equal(resolveRoll.ok, true, JSON.stringify(resolveRoll));
  assert.equal(resolveRoll.snapshot.plan.actCount, 34, "Roll does not advance actCount");
  // First eligible fresh act after deferral has actCount 35: delta is 13, still >= 12, so it selects.
  assert.deepEqual(nearLimitFresh(selectTurnDirection, resolveRoll.snapshot), {
    kind: "world_resolves",
    threadId: "thread:1",
  });
  // And when a pressure trigger outranks at the exact due act, world_resolves follows on the next eligible act.
  const triggerAtLimit = selectTurnDirection(dueInput(nearLimitParent.plan, 34, { pressures: [trigger] }));
  assert.deepEqual(triggerAtLimit, { kind: "pressure_trigger", pressureId: "pressure:1" });
  const triggerTurn = reduceArc(
    arcSnapshot(nearLimitParent.plan, {
      storyPoint: 33,
      pressures: [trigger],
      counters: { pressure: 1 },
    }),
    arcResponse(),
    { direction: triggerAtLimit },
  );
  assert.equal(triggerTurn.ok, true, JSON.stringify(triggerTurn));
  assert.deepEqual(
    beta13Select(triggerTurn.snapshot),
    { kind: "world_resolves", threadId: "thread:1" },
    "first eligible fresh act after higher-priority trigger still selects world_resolves",
  );
});

function nearLimitFresh(selectFn, snapshot) {
  return selectFn({
    kind: "act",
    plan: snapshot.plan,
    pressures: snapshot.pressures,
    actCount: snapshot.plan.actCount + 1,
    parentIdleActs: snapshot.plan.idleActs,
    hasCheckOffer: false,
    moveDelivered: false,
    ancestorMoveDelivered: false,
    pendingMoveOffer: false,
  });
}

let beta13ProbeSeq = 0;

// Parent due for world_resolves by ONLY four idle acts ("idle") or ONLY the
// 12-act limit ("limit"), optionally on the final story chapter.
function beta13WorldResolvesParent(mode, { finalChapter = false, withQuests = false } = {}) {
  const closingAct = 30;
  const idleMode = mode === "idle";
  const parentActCount = idleMode ? 34 : 41; // next fresh act is 35 (delta 5) or 42 (delta 12)
  const plan = arcPlan({
    actCount: parentActCount,
    chapter: finalChapter ? 2 : 1,
    story: 1,
    storyStartChapter: 1,
    storyChapters: finalChapter ? 2 : 3,
    closingDirectionAct: closingAct,
    finaleIdleActs: idleMode ? 4 : 0,
    threads: [fullThread({ stage: "finale", stageAct: 22, conclusionDeliveredAct: 22 })],
  });
  const quests = withQuests
    ? [linkedQuestFor("quest:1", "resolved"), linkedQuestFor("quest:2", "active")]
    : [];
  return arcSnapshot(plan, {
    storyPoint: parentActCount + 1,
    counters: { quest: quests.length, thread: 1 },
    quests,
  });
}

test("beta.13 test 3a: world_resolves player choice vs world close at 4-idle and 12-limit turns", () => {
  for (const mode of ["idle", "limit"]) {
    const label = `(${mode})`;
    const direction = { kind: "world_resolves", threadId: "thread:1" };
    const runDue = (parent, rawOverrides, runOpts = {}) => {
      const selected = beta13Select(parent);
      if (runOpts.checkSelection !== false) {
        assert.deepEqual(selected, direction, `${label} parent selects world_resolves`);
      }
      const useDirection = runOpts.direction !== undefined ? runOpts.direction : selected;
      const outcome = actOutcome({
        raw: beta13RawRecords(rawOverrides),
        probeId: `req-3a-${(beta13ProbeSeq += 1)}`,
        rngKey: ARC_RNG,
        parent,
        storyPoint: parent.storyPoint + 1,
        rulesVersion: SAVE_VERSION,
        seed: ARC_SEED,
        sha256,
        ...(useDirection !== null && useDirection !== undefined ? { direction: useDirection } : {}),
        ...(runOpts.decidedCheck !== undefined ? { decidedCheck: runOpts.decidedCheck } : {}),
        ...(runOpts.recordsFailed !== undefined ? { recordsFailed: runOpts.recordsFailed } : {}),
      });
      assert.equal(outcome.ok, true, `${label}: ${JSON.stringify(outcome)}`);
      return outcome;
    };

    const assertImmediatePlayerClose = (outcome, parent, useDirection, expectedChoice) => {
      assert.equal(outcome.chapterEnd, parent.plan.chapter, `${label} chapter ends on this turn`);
      assert.equal(outcome.snapshot.plan.chapter, parent.plan.chapter + 1, `${label} chapter counter`);
      assert.equal(outcome.chapterChoice, expectedChoice, `${label} chapter choice from finaleHow`);
      assert.notEqual(expectedChoice, null);
      assert.equal(outcome.snapshot.plan.pendingChapterEnd, null, `${label} no pendingChapterEnd`);
      assert.equal(outcome.snapshot.plan.closeHow, null, `${label} no stored closeHow`);
      assert.equal(outcome.snapshot.plan.mainVacant, true);
      assert.ok(outcome.operations.threads.closed.includes("thread:1"));
      assert.equal(
        outcome.notices.some((notice) => notice.code === "world_resolves"),
        false,
        `${label} no world_resolves notice on player choice`,
      );
      const turn = actTurnFromOutcome(parent, outcome, useDirection);
      assert.equal(turn.chapterCard.choice, expectedChoice);
      assert.equal(
        turn.chapterCard.storyEnd,
        storyEnded(outcome.snapshot.plan),
        `${label} card storyEnd matches ended state`,
      );
      for (const opts of [{ parentSnapshot: parent }, {}]) {
        const validated = validateTurnDocument(turn, opts);
        assert.equal(validated.ok, true, `${label}: ${JSON.stringify(validated.errors)}`);
      }
      // No next-act aftermath and no second chapter end.
      const nextDirection = beta13Select(outcome.snapshot);
      assert.notEqual(nextDirection?.kind, "aftermath", `${label} next act has no aftermath direction`);
      const next = reduceArc(outcome.snapshot, arcResponse(), {
        direction: nextDirection ?? undefined,
      });
      assert.equal(next.ok, true, JSON.stringify(next));
      assert.equal(next.chapterEnd, null, `${label} next act does not end the chapter again`);
      return turn;
    };

    const assertImmediateWorldClose = (outcome, parent, useDirection) => {
      assert.equal(outcome.chapterEnd, parent.plan.chapter, `${label} world close ends chapter now`);
      assert.equal(outcome.snapshot.plan.chapter, parent.plan.chapter + 1);
      assert.equal(outcome.chapterChoice, null, `${label} world close card choice null`);
      assert.equal(outcome.snapshot.plan.pendingChapterEnd, null);
      assert.equal(outcome.snapshot.plan.closeHow, null);
      assert.equal(outcome.snapshot.plan.mainVacant, true);
      assert.ok(outcome.notices.some((notice) => notice.code === "world_resolves"));
      const turn = actTurnFromOutcome(parent, outcome, useDirection);
      assert.equal(turn.chapterCard.choice, null);
      for (const opts of [{ parentSnapshot: parent }, {}]) {
        const validated = validateTurnDocument(turn, opts);
        assert.equal(validated.ok, true, `${label}: ${JSON.stringify(validated.errors)}`);
      }
      const nextDirection = beta13Select(outcome.snapshot);
      assert.notEqual(nextDirection?.kind, "aftermath", `${label} no world-close aftermath`);
      const next = reduceArc(outcome.snapshot, arcResponse(), {
        direction: nextDirection ?? undefined,
      });
      assert.equal(next.chapterEnd, null);
      return turn;
    };

    // 1. Explicit close + non-empty finaleHow: decisive action and lasting escape.
    const decisiveParent = beta13WorldResolvesParent(mode);
    const decisiveHow = "You refuse the shade and keep the disc.";
    const decisive = runDue(decisiveParent, {
      recap: "A separate recap that must not become the choice.",
      closedThreads: ["thread:1"],
      finaleHow: decisiveHow,
    });
    assertImmediatePlayerClose(decisive, decisiveParent, direction, decisiveHow);

    const escapeHow = "You escape down the side streets and never go back to the vault.";
    const escapeParent = beta13WorldResolvesParent(mode);
    const escape = runDue(escapeParent, {
      recap: "Distant bells ring over the harbor.",
      closedThreads: ["thread:1"],
      finaleHow: escapeHow,
    });
    assertImmediatePlayerClose(escape, escapeParent, direction, escapeHow);

    // Long finaleHow is cut to closeHowMax under existing cut rules.
    const longHow = "You refuse the shade and walk away with the disc. ".repeat(8).trim();
    assert.ok(codePointLength(longHow) > PROBE_LIMITS.closeHowMax);
    const longHowOutcome = runDue(beta13WorldResolvesParent(mode), {
      closedThreads: ["thread:1"],
      finaleHow: longHow,
    });
    assert.ok(longHowOutcome.chapterChoice !== null);
    assert.ok(codePointLength(longHowOutcome.chapterChoice) <= PROBE_LIMITS.closeHowMax);
    assertImmediatePlayerClose(
      longHowOutcome,
      beta13WorldResolvesParent(mode),
      direction,
      longHowOutcome.chapterChoice,
    );

    // 2. Terminal linked quest + explicit close + finaleHow -> same player choice.
    const questPlusExplicitParent = beta13WorldResolvesParent(mode, { withQuests: true });
    const questPlusExplicitHow = "You finish the quest and refuse the offer.";
    const questPlusExplicit = runDue(questPlusExplicitParent, {
      recap: "Recap not used.",
      closedThreads: ["thread:1"],
      finaleHow: questPlusExplicitHow,
      quests: [{ op: "update", id: "quest:2", changes: { status: "resolved" } }],
    });
    assertImmediatePlayerClose(questPlusExplicit, questPlusExplicitParent, direction, questPlusExplicitHow);
    assert.equal(
      questPlusExplicit.snapshot.quests.find((quest) => quest.id === "quest:2")?.threadId,
      undefined,
      "chapter end unlinks quests from the closed main",
    );

    // 3. World close variants: terminal alone (with or without finaleHow), explicit
    // without finaleHow, whitespace finaleHow, and no close.
    const terminalOnly = runDue(beta13WorldResolvesParent(mode, { withQuests: true }), {
      recap: "Someone else completes the last task.",
      quests: [{ op: "update", id: "quest:2", changes: { status: "resolved" } }],
    });
    assertImmediateWorldClose(terminalOnly, beta13WorldResolvesParent(mode, { withQuests: true }), direction);

    const terminalWithHowOnly = runDue(beta13WorldResolvesParent(mode, { withQuests: true }), {
      recap: "Other hands close the matter.",
      finaleHow: "Other people settled it.",
      quests: [{ op: "update", id: "quest:2", changes: { status: "resolved" } }],
    });
    assertImmediateWorldClose(
      terminalWithHowOnly,
      beta13WorldResolvesParent(mode, { withQuests: true }),
      direction,
    );

    const explicitNoHow = runDue(beta13WorldResolvesParent(mode), {
      recap: "An explicit close recap that must not become a world close choice.",
      closedThreads: ["thread:1"],
    });
    assertImmediateWorldClose(explicitNoHow, beta13WorldResolvesParent(mode), direction);

    const whitespaceHow = runDue(beta13WorldResolvesParent(mode), {
      recap: "Whitespace finaleHow is omitted by Records validation.",
      closedThreads: ["thread:1"],
      finaleHow: "   ",
    });
    assertImmediateWorldClose(whitespaceHow, beta13WorldResolvesParent(mode), direction);
    const rawWhitespace = reduceArc(
      beta13WorldResolvesParent(mode),
      arcResponse({
        recap: "Recap.",
        finaleHow: "   ",
        changes: { threads: { advanced: [], closed: ["thread:1"] } },
      }),
      { direction },
    );
    assert.equal(rawWhitespace.ok, true, JSON.stringify(rawWhitespace));
    assert.equal(rawWhitespace.chapterChoice, null, "reducer trims whitespace finaleHow");
    assert.equal(rawWhitespace.chapterEnd, 1);

    const noClose = runDue(beta13WorldResolvesParent(mode), { recap: "Nothing settles for you." });
    const noCloseWorldTurn = assertImmediateWorldClose(noClose, beta13WorldResolvesParent(mode), direction);

    // Records failure on a due world_resolves turn is still a world close.
    const failedRecords = runDue(
      beta13WorldResolvesParent(mode),
      { closedThreads: ["thread:1"], finaleHow: "Ignored on failure." },
      { recordsFailed: true },
    );
    assertImmediateWorldClose(failedRecords, beta13WorldResolvesParent(mode), direction);

    // 4. Invalid chapter card variants are refused by the Turn validator.
    const decisiveTurn = actTurnFromOutcome(decisiveParent, decisive, direction);
    assert.ok(decisiveTurn.chapterCard.choice !== null);
    const expectChoiceRefused = (mutate, parentOpt = decisiveParent, code = null) => {
      const candidate = structuredClone(decisiveTurn);
      mutate(candidate);
      const opts = parentOpt === null ? {} : { parentSnapshot: parentOpt };
      const result = validateTurnDocument(candidate, opts);
      assert.equal(result.ok, false, `${label} invalid world_resolves choice accepted`);
      if (code !== null && result.ok === false) {
        assert.ok(
          result.errors.some((entry) => entry.code === code),
          `${label} expected error ${code}: ${JSON.stringify(result.errors)}`,
        );
      }
    };
    // A world-close card (choice null) is always fine, even from a player-choice Turn.
    const nullChoiceCandidate = structuredClone(decisiveTurn);
    nullChoiceCandidate.chapterCard.choice = null;
    assert.equal(validateTurnDocument(nullChoiceCandidate, { parentSnapshot: decisiveParent }).ok, true);
    // On a stored Turn, chapterCard.choice itself is the non-empty finaleHow text
    // for this branch. It must stay a non-blank string within closeHowMax.
    // Non-null choice on a world-close Turn (has world_resolves notice) is refused,
    // checked directly on a real world-close Turn too.
    for (const withParent of [true, false]) {
      const forgedWorldCard = structuredClone(noCloseWorldTurn);
      forgedWorldCard.chapterCard.choice = "Forged on world close.";
      const check = validateTurnDocument(
        forgedWorldCard,
        withParent ? { parentSnapshot: beta13WorldResolvesParent(mode) } : {},
      );
      assert.equal(check.ok, false);
      assert.ok(check.errors.some((entry) => entry.code === "chapterCard.choice_world_resolves"));
    }
    expectChoiceRefused((turn) => {
      turn.operations.threads.closed = [];
    });
    expectChoiceRefused((turn) => {
      turn.operations.threads.closed = ["thread:2"];
    });
    expectChoiceRefused((turn) => {
      turn.chapterCard.choice = "   ";
    });
    expectChoiceRefused((turn) => {
      turn.chapterCard.choice = "x".repeat(PROBE_LIMITS.closeHowMax + 1);
    });
    expectChoiceRefused((turn) => {
      turn.stateAfter.plan.pendingChapterEnd = "thread:1";
    });
    expectChoiceRefused(
      (turn) => {
        turn.notices.push({
          code: "world_resolves",
          path: "plan.threads",
          message: "The world resolved the main thread without the player character.",
        });
      },
      decisiveParent,
      "chapterCard.choice_world_resolves",
    );
    // Wrong parent main in parentSnapshot is refused.
    const otherParent = beta13WorldResolvesParent(mode);
    otherParent.plan.threads = [
      fullThread({ id: "thread:2", stage: "finale", conclusionDeliveredAct: 22, stageAct: 22 }),
      ...otherParent.plan.threads,
    ];
    otherParent.counters.thread = 2;
    expectChoiceRefused(() => {}, otherParent);
    const vacantParent = structuredClone(beta13WorldResolvesParent(mode));
    vacantParent.plan.mainVacant = true;
    expectChoiceRefused(() => {}, vacantParent);
    // Chapter/story counter invariants still hold on these cards.
    expectChoiceRefused((turn) => {
      turn.chapterCard.storyEnd = !turn.chapterCard.storyEnd;
    });
    expectChoiceRefused((turn) => {
      turn.chapterCard.chapter = turn.chapterEnd + 1;
    });
    expectChoiceRefused((turn) => {
      turn.chapterCard.storyChapter = turn.chapterCard.storyChapter + 1;
    });

    // 5. Back off and paused-check protections block the player's choice.
    const dueParent = beta13WorldResolvesParent(mode);
    assert.equal(beta13Select(dueParent, { hasCheckOffer: true }), null, "check offer defers step");
    assert.equal(beta13Select(dueParent, { kind: "back_off" }), null, "Back off carries no step");

    // Production selection path: check offer defers world_resolves and ignores close.
    const pausedOfferAct = reduceArc(
      dueParent,
      arcResponse({
        check: { ...ARC_OFFER },
        finaleHow: "Late close during offer.",
        changes: { threads: { advanced: [], closed: ["thread:1"] } },
      }),
      { direction: beta13Select(dueParent, { hasCheckOffer: true }) },
    );
    assert.equal(pausedOfferAct.ok, true, JSON.stringify(pausedOfferAct));
    assert.equal(pausedOfferAct.snapshot.plan.mainVacant, false);
    assert.equal(pausedOfferAct.chapterEnd, null);
    assert.equal(pausedOfferAct.snapshot.plan.closeHow, null);
    assert.ok(pausedOfferAct.notices.some((notice) => notice.code === "main_close_ignored"));
    const rollAfterOffer = reduceArc(pausedOfferAct.snapshot, arcResponse(), {
      kind: "roll",
      checkId: pausedOfferAct.snapshot.pendingCheck.id,
    });
    assert.equal(rollAfterOffer.ok, true, JSON.stringify(rollAfterOffer));
    assert.equal(rollAfterOffer.chapterEnd, null, "blocked close did not pend a chapter end");
    assert.equal(rollAfterOffer.snapshot.plan.mainVacant, false);
    assert.deepEqual(beta13Select(rollAfterOffer.snapshot), direction, "step still due after check");

    // Direct reducer path: forced direction on a paused-check act still takes no player choice.
    const forcedPending = reduceArc(
      dueParent,
      arcResponse({
        check: { ...ARC_OFFER },
        finaleHow: "Late close forced with direction.",
        changes: { threads: { advanced: [], closed: ["thread:1"] } },
      }),
      { direction },
    );
    assert.equal(forcedPending.ok, true, JSON.stringify(forcedPending));
    assert.equal(forcedPending.chapterChoice, null);
    assert.equal(forcedPending.snapshot.plan.closeHow, null);
    assert.ok(forcedPending.notices.some((notice) => notice.code === "world_resolves"));
    if (forcedPending.snapshot.pendingCheck !== null) {
      const forcedRoll = reduceArc(forcedPending.snapshot, arcResponse(), {
        kind: "roll",
        checkId: forcedPending.snapshot.pendingCheck.id,
      });
      assert.equal(forcedRoll.chapterEnd, 1);
      assert.equal(forcedRoll.chapterChoice, null);
      assert.equal(forcedRoll.snapshot.plan.closeHow, null);
    }

    // Back off protection: both with no direction and with a synthetic forced direction.
    const offerForBackOff = reduceArc(dueParent, arcResponse({ check: { ...ARC_OFFER } }));
    assert.equal(offerForBackOff.ok, true, JSON.stringify(offerForBackOff));
    const pendingCheckId = offerForBackOff.snapshot.pendingCheck.id;
    const backOffPlain = reduceArc(
      offerForBackOff.snapshot,
      arcResponse({
        finaleHow: "Escape on Back off.",
        changes: { threads: { advanced: [], closed: ["thread:1"] } },
      }),
      { kind: "back_off", checkId: pendingCheckId, direction: null },
    );
    assert.equal(backOffPlain.ok, true, JSON.stringify(backOffPlain));
    assert.equal(backOffPlain.snapshot.plan.mainVacant, false);
    assert.equal(backOffPlain.snapshot.plan.pendingChapterEnd, null);
    assert.equal(backOffPlain.snapshot.plan.closeHow, null);
    assert.equal(backOffPlain.chapterEnd, null);
    assert.ok(backOffPlain.notices.some((notice) => notice.code === "main_close_ignored"));

    const backOffForced = reduceArc(
      offerForBackOff.snapshot,
      arcResponse({
        finaleHow: "Escape on forced Back off.",
        changes: { threads: { advanced: [], closed: ["thread:1"] } },
      }),
      { kind: "back_off", checkId: pendingCheckId, direction },
    );
    assert.equal(backOffForced.ok, true, JSON.stringify(backOffForced));
    assert.equal(backOffForced.chapterChoice, null, "Back off never records the player's finale choice");
    assert.equal(backOffForced.snapshot.plan.closeHow, null);

    // 6. Final chapter: both branches end the story at once on this turn, card matches
    // story counters, and the next act is Story Plan (not aftermath).
    for (const branch of ["player", "world"]) {
      const finalParent = beta13WorldResolvesParent(mode, { finalChapter: true });
      const finalHow = "You answer the story on your own terms.";
      const finalOutcome = runDue(
        finalParent,
        branch === "player"
          ? { recap: "Final recap.", closedThreads: ["thread:1"], finaleHow: finalHow }
          : { recap: "The harbor decides." },
      );
      assert.equal(finalOutcome.chapterEnd, 2, `${label} ${branch} immediate story chapter end`);
      assert.equal(finalOutcome.snapshot.plan.chapter, 3);
      assert.equal(finalOutcome.snapshot.plan.story, 1);
      assert.equal(finalOutcome.snapshot.plan.storyStartChapter, 1);
      assert.equal(storyEnded(finalOutcome.snapshot.plan), true);
      assert.equal(finalOutcome.snapshot.plan.pendingChapterEnd, null);
      assert.equal(finalOutcome.snapshot.plan.closeHow, null);
      assert.equal(finalOutcome.chapterChoice, branch === "player" ? finalHow : null);
      if (branch === "player") {
        assert.equal(
          finalOutcome.notices.some((n) => n.code === "world_resolves"),
          false,
        );
      } else {
        assert.equal(
          finalOutcome.notices.some((n) => n.code === "world_resolves"),
          true,
        );
      }
      const finalTurn = actTurnFromOutcome(finalParent, finalOutcome, direction);
      assert.equal(finalTurn.chapterCard.storyEnd, true);
      assert.equal(finalTurn.chapterCard.storyChapter, 2);
      assert.equal(finalTurn.chapterCard.choice, branch === "player" ? finalHow : null);
      const finalValidated = validateTurnDocument(finalTurn, { parentSnapshot: finalParent });
      assert.equal(finalValidated.ok, true, JSON.stringify(finalValidated.errors));

      assert.deepEqual(deriveReplanEligibility(finalOutcome.snapshot.plan), {
        eligible: true,
        trigger: "story",
      });
      const nextDirection = beta13Select(finalOutcome.snapshot);
      assert.notEqual(nextDirection?.kind, "aftermath");
      assert.notEqual(nextDirection?.kind, "world_resolves");
    }
  }
});

function beta13ApproachParent({
  stage = "turned",
  mainConclusionDue = false,
  withQuests = false,
  actCount = 21,
} = {}) {
  const main = fullThread({
    id: "thread:1",
    stage,
    stageAct: stage === "turned" ? 10 : stage === "finale" ? 5 : 0,
    conclusionDeliveredAct: stage === "finale" ? 5 : 0,
  });
  const plan = arcPlan({
    actCount,
    idleActs: 2,
    mainConclusionDue,
    threads: [main],
  });
  const quests = withQuests ? [linkedQuestFor("quest:1", "active")] : [];
  return arcSnapshot(plan, {
    storyPoint: actCount + 1,
    counters: { quest: quests.length, thread: 1 },
    quests,
  });
}

test("beta.13 test 4: startsFinale explicit and terminal closes, early-stage controls, protections", () => {
  const approachDirection = { kind: "main_beat", threadId: "thread:1", beat: "conclusion" };

  // Approach direction really is selected from the turned parent.
  const approachBase = beta13ApproachParent({ stage: "turned" });
  assert.deepEqual(beta13Select(approachBase), approachDirection);

  const runApproach = (parent, rawOverrides, direction = beta13Select(parent), extraOpts = {}) => {
    const outcome = actOutcome({
      raw: beta13RawRecords(rawOverrides),
      probeId: `req-4-${(beta13ProbeSeq += 1)}`,
      rngKey: ARC_RNG,
      parent,
      storyPoint: parent.storyPoint + 1,
      rulesVersion: SAVE_VERSION,
      seed: ARC_SEED,
      sha256,
      ...(direction !== null ? { direction } : {}),
      ...extraOpts,
    });
    assert.equal(outcome.ok, true, JSON.stringify(outcome));
    return outcome;
  };

  // 1. Explicit close on the approach turn gives a player close and aftermath next act.
  const explicitHow = "You refuse the shade and close the vault road.";
  const explicit = runApproach(approachBase, {
    recap: "Recap that is not used while finaleHow exists.",
    closedThreads: ["thread:1"],
    finaleHow: explicitHow,
  });
  assert.equal(explicit.chapterEnd, null, "startsFinale close waits for the aftermath turn");
  assert.equal(explicit.snapshot.plan.chapter, 1);
  assert.equal(explicit.snapshot.plan.mainVacant, true);
  assert.equal(explicit.snapshot.plan.pendingChapterEnd, "thread:1");
  assert.equal(explicit.snapshot.plan.closeHow, explicitHow);
  assert.equal(explicit.snapshot.plan.mainConclusionDue, false);
  assert.equal(explicit.snapshot.plan.closingDirectionAct, 0);
  assert.deepEqual(explicit.snapshot.plan.threads, []);
  assert.deepEqual(explicit.operations.threads.closed, ["thread:1"]);
  assert.equal(
    explicit.notices.some((n) => n.code === "main_conclusion_due"),
    false,
  );
  assert.equal(
    explicit.notices.some((n) => n.code === "main_close_ignored"),
    false,
  );

  const explicitTurn = actTurnFromOutcome(approachBase, explicit, approachDirection);
  assert.equal(explicitTurn.push.threadId, "thread:1");
  for (const opts of [{ parentSnapshot: approachBase }, {}]) {
    const validated = validateTurnDocument(explicitTurn, opts);
    assert.equal(validated.ok, true, JSON.stringify(validated.errors));
  }

  const nextDirAfterExplicit = beta13Select(explicit.snapshot);
  assert.deepEqual(nextDirAfterExplicit, { kind: "aftermath" });
  const afterExplicit = runApproach(explicit.snapshot, { recap: "Aftermath recap." }, nextDirAfterExplicit);
  assert.equal(afterExplicit.chapterEnd, 1);
  assert.equal(afterExplicit.snapshot.plan.chapter, 2);
  assert.equal(afterExplicit.snapshot.plan.pendingChapterEnd, null);
  assert.equal(afterExplicit.snapshot.plan.closeHow, null);
  const afterExplicitTurn = actTurnFromOutcome(explicit.snapshot, afterExplicit, nextDirAfterExplicit);
  assert.equal(afterExplicitTurn.chapterCard.choice, explicitHow, "card carries stored closeHow");
  assert.equal(validateTurnDocument(afterExplicitTurn, { parentSnapshot: explicit.snapshot }).ok, true);

  // Explicit close without finaleHow uses recap fallback under existing mainCloseHow rules.
  const recapClose = runApproach(approachBase, {
    recap: "You settle it in your own words.",
    closedThreads: ["thread:1"],
  });
  assert.equal(recapClose.snapshot.plan.closeHow, "You settle it in your own words.");
  assert.equal(recapClose.snapshot.plan.pendingChapterEnd, "thread:1");
  assert.equal(recapClose.snapshot.plan.mainConclusionDue, false);

  // 2. Same-turn terminal linked-quest close on the approach turn.
  const terminalHow = "You close the ferry gate yourself.";
  const terminalWithHow = runApproach(beta13ApproachParent({ withQuests: true }), {
    recap: "Terminal recap not used.",
    finaleHow: terminalHow,
    quests: [{ op: "update", id: "quest:1", changes: { status: "resolved" } }],
  });
  assert.equal(terminalWithHow.chapterEnd, null);
  assert.equal(terminalWithHow.snapshot.plan.mainVacant, true);
  assert.equal(terminalWithHow.snapshot.plan.pendingChapterEnd, "thread:1");
  assert.equal(terminalWithHow.snapshot.plan.closeHow, terminalHow);
  assert.equal(terminalWithHow.snapshot.plan.mainConclusionDue, false);
  assert.deepEqual(terminalWithHow.operations.threads.closed, ["thread:1"]);
  assert.equal(
    validateTurnDocument(
      actTurnFromOutcome(beta13ApproachParent({ withQuests: true }), terminalWithHow, approachDirection),
      { parentSnapshot: beta13ApproachParent({ withQuests: true }) },
    ).ok,
    true,
  );

  const terminalNoHow = runApproach(beta13ApproachParent({ withQuests: true }), {
    recap: "A recap never used for an automatic terminal close.",
    quests: [{ op: "update", id: "quest:1", changes: { status: "resolved" } }],
  });
  assert.equal(terminalNoHow.snapshot.plan.mainVacant, true);
  assert.equal(terminalNoHow.snapshot.plan.pendingChapterEnd, "thread:1");
  assert.equal(terminalNoHow.snapshot.plan.closeHow, null, "terminal-only close never stores recap");
  assert.equal(terminalNoHow.snapshot.plan.mainConclusionDue, false);
  assert.equal(beta13Select(terminalNoHow.snapshot)?.kind, "aftermath");

  // A quest closed in an earlier turn does not close main on the approach turn.
  const earlierQuestParent = arcSnapshot(
    arcPlan({
      actCount: 21,
      idleActs: 2,
      threads: [fullThread({ stage: "turned", stageAct: 10 })],
    }),
    {
      storyPoint: 22,
      counters: { quest: 1, thread: 1 },
      quests: [linkedQuestFor("quest:1", "resolved")],
    },
  );
  assert.deepEqual(beta13Select(earlierQuestParent), approachDirection);
  const noSameTurnQuestClose = reduceArc(earlierQuestParent, arcResponse(), {
    direction: approachDirection,
  });
  assert.equal(noSameTurnQuestClose.ok, true, JSON.stringify(noSameTurnQuestClose));
  assert.equal(noSameTurnQuestClose.snapshot.plan.mainVacant, false);
  assert.equal(noSameTurnQuestClose.snapshot.plan.pendingChapterEnd, null);
  assert.equal(noSameTurnQuestClose.snapshot.plan.threads[0].stage, "finale");
  assert.equal(noSameTurnQuestClose.snapshot.plan.threads[0].conclusionDeliveredAct, 22);

  // 3. Early closes at open, or at turned without the approach direction, keep beta.12.
  for (const stage of ["open", "turned"]) {
    const parent = beta13ApproachParent({ stage });
    // No direction (ordinary act without approach) and non-conclusion directions.
    const nonApproachDirections =
      stage === "open"
        ? [null, { kind: "push", threadId: "thread:1" }, approachDirection]
        : [
            null,
            { kind: "push", threadId: "thread:1" },
            { kind: "main_beat", threadId: "thread:1", beat: "turn" },
          ];
    for (const dir of nonApproachDirections) {
      const closed = runApproach(
        parent,
        {
          recap: "Early close attempt.",
          closedThreads: ["thread:1"],
          finaleHow: "Early finaleHow.",
        },
        dir,
      );
      assert.equal(closed.snapshot.plan.mainVacant, false, `${stage} ${JSON.stringify(dir)}`);
      assert.equal(closed.snapshot.plan.pendingChapterEnd, null);
      assert.equal(closed.snapshot.plan.closeHow, null);
      assert.equal(closed.snapshot.plan.threads.length, 1);
      assert.equal(closed.chapterEnd, null);
      if (stage === "open") {
        assert.equal(closed.snapshot.plan.mainConclusionDue, false);
        assert.ok(closed.notices.some((n) => n.code === "main_close_ignored"));
      } else {
        assert.equal(closed.snapshot.plan.mainConclusionDue, true);
        assert.ok(closed.notices.some((n) => n.code === "main_conclusion_due"));
      }
    }
    // Same-turn terminal quest close without approach never closes main at open/turned.
    const terminalEarly = runApproach(
      beta13ApproachParent({ stage, withQuests: true }),
      {
        recap: "Quest ends early.",
        quests: [{ op: "update", id: "quest:1", changes: { status: "resolved" } }],
      },
      null,
    );
    assert.equal(terminalEarly.snapshot.plan.mainVacant, false, `${stage} terminal-only early close`);
    assert.equal(terminalEarly.snapshot.plan.mainConclusionDue, false);
  }

  // Beta.12 mainConclusionDue path still works when turned closes earlier without the beat:
  const earlyTurnedClose = runApproach(
    beta13ApproachParent({ stage: "turned" }),
    {
      recap: "Early close.",
      closedThreads: ["thread:1"],
    },
    null,
  );
  assert.equal(earlyTurnedClose.snapshot.plan.mainConclusionDue, true);
  // Later conclusion beat without a new close starts finale and clears mainConclusionDue.
  const approachAfterDue = reduceArc(earlyTurnedClose.snapshot, arcResponse(), {
    direction: approachDirection,
  });
  assert.equal(approachAfterDue.ok, true, JSON.stringify(approachAfterDue));
  assert.equal(approachAfterDue.snapshot.plan.mainConclusionDue, false);
  assert.equal(approachAfterDue.snapshot.plan.threads[0].stage, "finale");

  // 4. Back off and paused check still block a startsFinale close.
  const risky = checkTierFields("risky", { stake: "Cross the gate", onMiss: "The guard sees you" });
  const pausedApproach = runApproach(
    approachBase,
    {
      recap: "Paused on approach.",
      closedThreads: ["thread:1"],
      finaleHow: "Should be blocked.",
    },
    approachDirection,
    { decidedCheck: risky },
  );
  assert.equal(pausedApproach.snapshot.plan.mainVacant, false, "paused check blocks startsFinale close");
  assert.equal(pausedApproach.snapshot.plan.pendingChapterEnd, null);
  assert.equal(pausedApproach.snapshot.plan.closeHow, null);
  assert.equal(pausedApproach.chapterEnd, null);
  assert.equal(pausedApproach.snapshot.plan.mainConclusionDue, false);
  assert.ok(pausedApproach.notices.some((n) => n.code === "main_close_ignored"));
  assert.equal(
    pausedApproach.notices.some((n) => n.code === "main_conclusion_due"),
    false,
  );

  const offerOnTurned = reduceArc(approachBase, arcResponse({ check: { ...ARC_OFFER } }));
  assert.equal(offerOnTurned.ok, true, JSON.stringify(offerOnTurned));
  const backoffDirection = beta13Select(offerOnTurned.snapshot, { kind: "back_off" });
  assert.equal(backoffDirection, null, "Back off turns select no approach direction");
  for (const dir of [backoffDirection, approachDirection]) {
    const backoff = reduceArc(
      offerOnTurned.snapshot,
      arcResponse({
        recap: "Back off close attempt.",
        finaleHow: "Blocked finaleHow.",
        changes: { threads: { advanced: [], closed: ["thread:1"] } },
      }),
      { kind: "back_off", checkId: offerOnTurned.snapshot.pendingCheck.id, direction: dir },
    );
    assert.equal(backoff.ok, true, JSON.stringify(backoff));
    assert.equal(backoff.snapshot.plan.mainVacant, false);
    assert.equal(backoff.snapshot.plan.pendingChapterEnd, null);
    assert.equal(backoff.snapshot.plan.closeHow, null);
    assert.equal(backoff.chapterEnd, null);
  }
});

test("beta.13 test 5: selectPushThread skips finale main and side threads still push", () => {
  const finaleMain = fullThread({
    id: "thread:1",
    stage: "finale",
    stageAct: 20,
    conclusionDeliveredAct: 0,
    pushes: 0,
    lastPushAct: 0,
  });
  const finaleOnlyPlan = arcPlan({ threads: [finaleMain], actCount: 20, idleActs: 3 });
  assert.equal(selectPushThread(finaleOnlyPlan), null);
  assert.equal(
    isPushTurnEligible({
      kind: "act",
      parentIdleActs: 2,
      plan: finaleOnlyPlan,
      hasCheckOffer: false,
      moveDelivered: false,
      ancestorMoveDelivered: false,
      pendingMoveOffer: false,
    }),
    null,
  );
  assert.equal(beta13Select(arcSnapshot(finaleOnlyPlan, { storyPoint: 20 }), { parentIdleActs: 2 }), null);

  // Finale main never selected even when every side thread is cold.
  const coldSide = fullThread({
    id: "thread:2",
    title: "Cold side",
    stage: "open",
    inPlay: true,
    pushes: 2,
    lastPushAct: 2,
  });
  const coldSidePlan = arcPlan({ threads: [finaleMain, coldSide], actCount: 20, idleActs: 3 });
  assert.equal(selectPushThread(coldSidePlan), null);
  assert.equal(beta13Select(arcSnapshot(coldSidePlan, { storyPoint: 20 }), { parentIdleActs: 2 }), null);

  // With a non-cold side thread, the side thread is pushed, even after arrival.
  const liveSide = fullThread({
    id: "thread:2",
    title: "Live side",
    stage: "open",
    inPlay: true,
    pushes: 1,
    lastPushAct: 5,
  });
  const afterArrivalPlan = arcPlan({
    threads: [{ ...finaleMain, conclusionDeliveredAct: 20 }, liveSide],
    actCount: 22,
    closingDirectionAct: 22,
    finaleIdleActs: 1,
    idleActs: 2,
  });
  assert.equal(selectPushThread(afterArrivalPlan)?.id, "thread:2");
  assert.deepEqual(beta13Select(arcSnapshot(afterArrivalPlan, { storyPoint: 22 }), { parentIdleActs: 2 }), {
    kind: "push",
    threadId: "thread:2",
  });

  // mainVacant means there is no main thread, so a stage-finale side thread is not a main.
  const vacantSidePlan = arcPlan({
    mainVacant: true,
    pendingChapterEnd: null,
    threads: [fullThread({ id: "thread:2", stage: "finale", pushes: 0, lastPushAct: 0 })],
    actCount: 10,
  });
  assert.equal(selectPushThread(vacantSidePlan)?.id, "thread:2");
});

test("beta.13 test 6: scripted chapter schedules: turn, approach, +2 arrival, idle and +12 limit", () => {
  const runSchedule = ({ advanceAfterApproach }) => {
    let parent = arcSnapshot(
      arcPlan({
        actCount: 0,
        idleActs: 0,
        threads: [fullThread({ stage: "open", stageAct: 0, pushes: 0, lastPushAct: 0 })],
      }),
      { storyPoint: 1 },
    );
    const trace = [];
    let prevHoldAfterWin = false;
    for (let step = 0; step < 70; step += 1) {
      const main = parent.plan.mainVacant ? null : parent.plan.threads[0];
      const markAdvanced = advanceAfterApproach && main !== null && main.stage === "finale";
      const direction = selectTurnDirection({
        kind: "act",
        plan: parent.plan,
        pressures: parent.pressures,
        actCount: parent.plan.actCount + 1,
        parentIdleActs: parent.plan.idleActs,
        hasCheckOffer: false,
        moveDelivered: false,
        ancestorMoveDelivered: false,
        pendingMoveOffer: false,
        holdAfterWin: prevHoldAfterWin,
        arrivalHold: false,
      });
      const response = markAdvanced
        ? arcResponse({ changes: { threads: { advanced: ["thread:1"], closed: [] } } })
        : arcResponse();
      const reduced = reduceArc(parent, response, { direction: direction ?? undefined });
      assert.equal(reduced.ok, true, JSON.stringify(reduced));
      trace.push({
        act: reduced.snapshot.plan.actCount,
        direction,
        chapterEnd: reduced.chapterEnd,
        finaleIdleActs: reduced.snapshot.plan.finaleIdleActs,
        closingDirectionAct: reduced.snapshot.plan.closingDirectionAct,
        holdAfterWin: prevHoldAfterWin,
      });
      prevHoldAfterWin = reduced.operations.threads.advanced.length > 0;
      parent = reduced.snapshot;
      if (reduced.chapterEnd !== null) break;
    }
    return trace;
  };

  // Idle schedule: turn, approach, +2 arrival, 4 idle acts, world_resolves on the next act.
  const idleTrace = runSchedule({ advanceAfterApproach: false });
  const turnBeat = idleTrace.find((t) => t.direction?.kind === "main_beat" && t.direction.beat === "turn");
  assert.ok(turnBeat, "turn beat ran");
  assert.ok(turnBeat.act >= 12);
  const approach = idleTrace.find(
    (t) => t.direction?.kind === "main_beat" && t.direction.beat === "conclusion",
  );
  assert.ok(approach, "approach ran");
  assert.ok(approach.act - turnBeat.act >= 10, "approach is at least 10 acts after turn");
  const arrival = idleTrace.find((t) => t.direction?.kind === "closing");
  assert.ok(arrival, "arrival ran");
  const N = approach.act;
  const A = arrival.act;
  assert.equal(A, N + 2, "arrival comes at exactly N+2");
  assert.equal(arrival.closingDirectionAct, A);
  const freeAct = idleTrace.find((t) => t.act === N + 1);
  assert.equal(freeAct.direction, null, "free turn at N+1 has no direction");
  for (let offset = 1; offset <= 4; offset += 1) {
    const idleEntry = idleTrace.find((t) => t.act === A + offset);
    assert.equal(idleEntry.finaleIdleActs, offset, `idle act ${offset} count`);
    assert.equal(idleEntry.direction, null, `idle act ${offset} has no main step`);
  }
  const worldTurn = idleTrace.at(-1);
  assert.equal(worldTurn.act, A + 5, "world_resolves on the act after 4 idle acts (A+5)");
  assert.deepEqual(worldTurn.direction, { kind: "world_resolves", threadId: "thread:1" });
  assert.equal(worldTurn.chapterEnd, 1, "world_resolves ends chapter on its own turn");
  assert.equal(idleTrace.filter((t) => t.direction?.kind === "world_resolves").length, 1);

  // Consecutive advanced every act from N+1: arrival still at N+2, world_resolves at A+12.
  const progressTrace = runSchedule({ advanceAfterApproach: true });
  const pApproach = progressTrace.find(
    (t) => t.direction?.kind === "main_beat" && t.direction.beat === "conclusion",
  );
  assert.ok(pApproach);
  const pArrival = progressTrace.find((t) => t.direction?.kind === "closing");
  assert.ok(pArrival, "arrival is not held by consecutive advanced");
  assert.equal(pArrival.act, pApproach.act + 2, "arrival at N+2 despite progress on N+1");
  assert.equal(pArrival.holdAfterWin, true, "progress set combined holdAfterWin on the arrival turn");
  assert.equal(pArrival.closingDirectionAct, pArrival.act);
  const pA = pArrival.act;
  for (let act = pA + 1; act <= pA + 11; act += 1) {
    const entry = progressTrace.find((t) => t.act === act);
    assert.ok(entry, `act ${act} ran`);
    assert.notEqual(entry.direction?.kind, "world_resolves", `no world_resolves before A+12 at ${act}`);
    assert.equal(entry.finaleIdleActs, 0, `advanced on act ${act} keeps idle count at 0`);
  }
  const pWorld = progressTrace.at(-1);
  assert.equal(pWorld.act, pA + 12, "world_resolves selected at arrival + 12");
  assert.equal(pWorld.act - pA, 12);
  assert.deepEqual(pWorld.direction, { kind: "world_resolves", threadId: "thread:1" });
  assert.equal(pWorld.chapterEnd, 1);
});

test("beta.13 test 7: regeneration and corrections keep schedule; copies reset markers", () => {
  const approachParent = beta13ApproachParent({ stage: "turned" });
  const approachDir = beta13Select(approachParent);

  // Regenerating the approach (with and without a startsFinale close) matches.
  for (const raw of [
    arcResponse(),
    arcResponse({
      recap: "Close on approach.",
      finaleHow: "You decide on the approach.",
      changes: { threads: { advanced: [], closed: ["thread:1"] } },
    }),
  ]) {
    const dir = beta13Select(approachParent);
    assert.deepEqual(dir, approachDir);
    const first = reduceArc(approachParent, raw, { direction: dir });
    const regenerated = reduceArc(approachParent, raw, {
      direction: beta13Select(approachParent),
      regeneration: { copiedCheck: null, storedMove: null },
    });
    assert.equal(first.ok, true, JSON.stringify(first));
    assert.equal(regenerated.ok, true, JSON.stringify(regenerated));
    assert.deepEqual(regenerated.snapshot, first.snapshot);
    assert.deepEqual(regenerated.operations, first.operations);
    assert.equal(regenerated.chapterEnd, first.chapterEnd);
  }

  // Regenerating arrival and free act keeps schedule.
  const arrivalParent = arcSnapshot(
    arcPlan({
      actCount: 21,
      threads: [fullThread({ stage: "finale", stageAct: 20, conclusionDeliveredAct: 20 })],
    }),
    { storyPoint: 21 },
  );
  const arrivalDir = beta13Select(arrivalParent);
  assert.deepEqual(arrivalDir, { kind: "closing", threadId: "thread:1" });
  const arrivalFirst = reduceArc(arrivalParent, arcResponse(), { direction: arrivalDir });
  const arrivalRegen = reduceArc(arrivalParent, arcResponse(), {
    direction: beta13Select(arrivalParent),
    regeneration: { copiedCheck: null, storedMove: null },
  });
  assert.deepEqual(arrivalRegen.snapshot, arrivalFirst.snapshot);

  const freeParent = arcSnapshot(
    arcPlan({
      actCount: 20,
      threads: [fullThread({ stage: "finale", stageAct: 20, conclusionDeliveredAct: 20 })],
    }),
    { storyPoint: 20 },
  );
  assert.equal(beta13Select(freeParent), null);
  const freeRegen = reduceArc(freeParent, arcResponse(), {
    direction: beta13Select(freeParent),
    regeneration: { copiedCheck: null, storedMove: null },
  });
  assert.equal(freeRegen.snapshot.plan.closingDirectionAct, 0);
  assert.equal(freeRegen.snapshot.plan.threads[0].conclusionDeliveredAct, 20);

  // Regenerating a world_resolves player-choice turn reproduces choice and immediate end.
  const wrParent = beta13WorldResolvesParent("limit");
  const wrDir = beta13Select(wrParent);
  const wrRaw = arcResponse({
    recap: "Recap.",
    finaleHow: "You close it on the last turn.",
    changes: { threads: { advanced: [], closed: ["thread:1"] } },
  });
  const wrFirst = reduceArc(wrParent, wrRaw, { direction: wrDir });
  const wrRegen = reduceArc(wrParent, wrRaw, {
    direction: beta13Select(wrParent),
    regeneration: { copiedCheck: null, storedMove: null },
  });
  assert.equal(wrFirst.chapterEnd, 1);
  assert.equal(wrFirst.chapterChoice, "You close it on the last turn.");
  assert.deepEqual(wrRegen.snapshot, wrFirst.snapshot);
  assert.equal(wrRegen.chapterChoice, wrFirst.chapterChoice);
  assert.equal(wrRegen.chapterEnd, wrFirst.chapterEnd);

  // Corrections carry no direction, cannot edit stage or markers, and keep schedule.
  for (const parent of [approachParent, arrivalParent, arcSnapshot(wrParent.plan)]) {
    assert.equal(beta13Select(parent, { kind: "correction" }), null);
  }
  for (const key of [
    "actCount",
    "stage",
    "stageAct",
    "conclusionDeliveredAct",
    "closingDirectionAct",
    "finaleIdleActs",
    "mainConclusionDue",
    "pendingChapterEnd",
    "closeHow",
  ]) {
    assert.equal(CORRECTION_PROTECTED_FIELDS.has(key), true, `${key} protected from corrections`);
  }
  const protectedEdit = validateCorrectionEdits(
    [
      {
        kind: "scene",
        changes: { location: "Parade square", stage: "finale", closingDirectionAct: 3 },
      },
    ],
    arrivalParent,
  );
  assert.equal(protectedEdit.ok, false);
  if (!protectedEdit.ok) {
    assert.ok(
      protectedEdit.errors.filter((entry) => entry.code === "protected_field").length >= 2,
      JSON.stringify(protectedEdit.errors),
    );
  }

  const correctedArrival = applyCorrection(arrivalParent, [
    { kind: "scene", changes: { location: "Parade square", day: 2, part: "evening" } },
  ]);
  assert.equal(correctedArrival.ok, true, JSON.stringify(correctedArrival));
  assert.equal(correctedArrival.snapshot.scene.location, "Parade square");
  assert.equal(correctedArrival.snapshot.plan.actCount, arrivalParent.plan.actCount);
  assert.equal(correctedArrival.snapshot.plan.closingDirectionAct, 0);
  assert.equal(
    correctedArrival.snapshot.plan.threads[0].conclusionDeliveredAct,
    arrivalParent.plan.threads[0].conclusionDeliveredAct,
  );
  assert.deepEqual(beta13Select(correctedArrival.snapshot), arrivalDir, "next step still arrival");

  // Chapter Replan copy resets markers and starts the new main at open.
  const stalePlan = arcPlan({
    mainVacant: true,
    closingDirectionAct: 10,
    finaleIdleActs: 4,
    mainConclusionDue: true,
    actCount: 10,
    threads: [fullThread({ id: "thread:2", title: "In-play side", inPlay: true })],
  });
  const chapterReset = parseChapterReplanResponse(
    {
      threads: [
        {
          title: "Next main",
          objective: "Next objective",
          lead: "Next lead",
          secret: "Next secret",
          turn: "Next turn",
          conclusion: "Next conclusion",
        },
      ],
    },
    {
      plan: stalePlan,
      counters: { npc: 0, quest: 0, pressure: 0, fact: 0, thread: 2 },
      actCount: 11,
      rules: RULES,
    },
  );
  assert.equal(chapterReset.ok, true, JSON.stringify(chapterReset));
  const chapterApp = chapterReset.application;
  const chapterCopy = {
    mode: "replan",
    plan: chapterApp.plan,
    nextThreadCounter: chapterApp.nextThreadCounter,
    closedIds: chapterApp.closedIds,
    pressureCreate: null,
    pressureNotice: "missing",
    dropped: chapterApp.dropped ?? [],
  };
  const chapterParent = arcSnapshot(stalePlan, { storyPoint: 10 });
  const chapterReduced = reduceArc(chapterParent, arcResponse(), {
    plan: { mode: "chapter_replan", copy: chapterCopy },
  });
  assert.equal(chapterReduced.ok, true, JSON.stringify(chapterReduced));
  assert.equal(chapterReduced.snapshot.plan.closingDirectionAct, 0);
  assert.equal(chapterReduced.snapshot.plan.finaleIdleActs, 0);
  assert.equal(chapterReduced.snapshot.plan.mainConclusionDue, false);
  assert.equal(chapterReduced.snapshot.plan.mainVacant, false);
  const freshMain = chapterReduced.snapshot.plan.threads[0];
  assert.equal(freshMain.stage, "open");
  assert.equal(freshMain.conclusionDeliveredAct, 0);
  assert.equal(freshMain.stageAct, chapterReduced.snapshot.plan.actCount);
  assert.equal(
    closingDirectionDue(chapterReduced.snapshot.plan, chapterReduced.snapshot.plan.actCount + 2),
    null,
  );
  assert.equal(
    worldResolvesDue(chapterReduced.snapshot.plan, chapterReduced.snapshot.plan.actCount + 12),
    null,
  );

  // Story Plan copy also resets markers and starts the new main at open.
  const endedPlan = storyEndedParent({
    actCount: 40,
    closingDirectionAct: 35,
    finaleIdleActs: 4,
    mainConclusionDue: true,
  });
  const storyParent = arcSnapshot(endedPlan, { storyPoint: 40, counters: { thread: 4 } });
  const storyParsed = parseStoryPlanResponse(
    storyPlanReply(),
    storyParseContext(endedPlan, { counters: storyParent.counters }),
  );
  assert.equal(storyParsed.ok, true, JSON.stringify(storyParsed));
  const storyApp = storyParsed.application;
  const storyCopy = {
    mode: "story",
    plan: storyApp.plan,
    nextThreadCounter: storyApp.nextThreadCounter,
    closedIds: storyApp.closedIds,
    pressureCreate: null,
    pressureNotice: "missing",
    dropped: storyApp.dropped,
  };
  const storyReduced = reduceArc(storyParent, arcResponse(), {
    plan: { mode: "chapter_replan", copy: storyCopy },
    direction: { kind: "new_story" },
  });
  assert.equal(storyReduced.ok, true, JSON.stringify(storyReduced));
  assert.equal(storyReduced.snapshot.plan.closingDirectionAct, 0);
  assert.equal(storyReduced.snapshot.plan.finaleIdleActs, 0);
  assert.equal(storyReduced.snapshot.plan.mainConclusionDue, false);
  assert.equal(storyReduced.snapshot.plan.mainVacant, false);
  assert.equal(storyReduced.snapshot.plan.story, endedPlan.story + 1);
  const storyMain = storyReduced.snapshot.plan.threads[0];
  assert.equal(storyMain.stage, "open");
  assert.equal(storyMain.conclusionDeliveredAct, 0);
  assert.equal(storyMain.stageAct, storyReduced.snapshot.plan.actCount);
});
