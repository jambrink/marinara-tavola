import test from "node:test";
import assert from "node:assert/strict";
import { SAVE_VERSION } from "../src/core/save-version.ts";
import {
  buildDecisionMessages,
  buildNarratorMessages,
  buildRecordsMessages,
  recentPresentNpcIds,
  buildGuidedProposeMessages,
  buildGuidedRefineMessages,
  buildPitchMessages,
  buildChapterReplanMessages,
  buildPlanMessages,
  buildReplanMessages,
  CHILD_SAFETY_RULE,
  DECISION_SYSTEM_TEXT,
  outcomeDirection,
  resultLabel,
  resultText,
  fitDecisionMessages,
  fitGuidedProposeMessages,
  fitGuidedRefineMessages,
  fitNarratorMessages,
  fitPitchMessages,
  fitPlanMessages,
  fitChapterReplanMessages,
  fitRecordsMessages,
  fitReplanMessages,
  fitSideMessages,
  CHAPTER_REPLAN_SYSTEM_TEXT,
  estimatePromptTokens,
  GUIDED_SYSTEM_TEXT,
  largestPromptCharacters,
  NARRATOR_AFTERMATH_SUFFIX,
  NARRATOR_SECOND_PERSON_RULE,
  NARRATOR_SYSTEM_TEMPLATE,
  WORLD_RESOLVES_ENDING,
  OPENING_LOCATION_HEADING,
  OPENING_SCENERY_HEADER,
  OPENING_SCENERY_RULE,
  openingSceneryIncluded,
  PITCH_SYSTEM_TEXT,
  PLAN_SYSTEM_TEXT,
  PROMPT_SYSTEM_CAPS,
  promptCharactersOf,
  RECORDS_CLOSED_THREAD_LINE,
  RECORDS_CLOSED_THREAD_LINE_PRE_APPROACH,
  RECORDS_SYSTEM_TEXT,
  REPAIR_PACKET_LIMITS,
  REPLAN_SYSTEM_TEXT,
  repairTurn,
  summarizePromptCuts,
  buildStoryPlanMessages,
  fitStoryPlanMessages,
  STORY_PLAN_SYSTEM_BLOCK,
  STORY_PLAN_SYSTEM_TEXT,
  truncateUtf16Units,
  UNKNOWN_PROMPT_TOKEN_BUDGET,
} from "../src/core/prompt.ts";
import {
  NEW_STORY_DIRECTION_PREFIX,
  NEW_STORY_DIRECTION_SUFFIX,
  newStoryDirectionText,
} from "../src/core/arcs.ts";
import { canonicalJson, codePointLength } from "../src/core/canonical.ts";
import { computeMaxTokens, pitchOutputTokenCap, promptTokenBudget } from "../src/core/prompt-base.ts";
import { carryingLine, createEmptyWorldSnapshot, recordsCarryingLine } from "../src/core/world.ts";
import { validateRecordsResponse, responseRequiresRepair } from "../src/core/response.ts";
import { NOTICE_CODES } from "../src/core/codes.ts";
import { SPEAKER_LABEL_LIMITS } from "../src/core/limits.ts";
import { SPEAKER_SYSTEM_TEXT } from "../src/core/speaker-labels.ts";
import { checkTierFields } from "./core-helpers.mjs";
import { sha256 } from "./hash.mjs";

const SEED = "0123456789abcdef0123456789abcdef";

function campaign(overrides = {}) {
  return {
    schemaVersion: SAVE_VERSION,
    id: "tavola:campaign:00000000-0000-4000-8000-000000000001",
    title: "Flooded City",
    premise: "A river city floods while the locks stay closed.",
    tone: "hopeful mystery",
    writingDirections: "Keep sentences short and concrete.",
    playerName: "Mira",
    playerDescription: "A ferry pilot.\nHook: Owes the guild a debt.\nDrives: Protect the lower district.",
    contentBoundaries: "No graphic harm.",
    recordsConnectionId: null,
    planConnectionId: null,
    speakerConnectionId: null,
    openingPlan: "A flooded quay where the lock guild holds the only key.",
    storeRawModelOutput: true,
    traits: null,
    narratorConnectionId: "conn-1",
    seed: SEED,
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
    createdAt: "2026-12-17T00:00:00.000Z",
    updatedAt: "2026-12-17T00:00:00.000Z",
    ...overrides,
  };
}

function planThread(id, overrides = {}) {
  return {
    id,
    title: `Thread ${id} title`,
    objective: `Thread ${id} objective`,
    lead: `Thread ${id} lead`,
    contact: `Thread ${id} contact`,
    secret: `Thread ${id} secret`,
    turn: `Thread ${id} turn`,
    conclusion: `Thread ${id} conclusion`,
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

function plan(overrides = {}) {
  return {
    hook: "Hidden hook text.",
    opening: "Opening situation text.",
    threads: [planThread("thread:1"), planThread("thread:2", { inPlay: true }), planThread("thread:3")],
    idleActs: 2,
    actCount: 4,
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

function snapshot(overrides = {}) {
  const base = createEmptyWorldSnapshot({ rngKey: SEED, storyPoint: 5, rulesVersion: SAVE_VERSION });
  base.counters = { npc: 1, quest: 2, pressure: 1, fact: 5, thread: 3 };
  base.plan = plan();
  base.npcs = [
    {
      id: "npc:1",
      name: "The ferryman",
      knownToPlayer: true,
      status: "active",
      role: "Guide",
    },
  ];
  base.quests = [
    {
      id: "quest:1",
      title: "Find a boat",
      kind: "main",
      status: "offered",
      objective: "Get across the river.",
      involvedIds: [],
      threadId: "thread:1",
      due: null,
      dueShownStoryPoint: null,
    },
  ];
  base.pressures = [
    {
      id: "pressure:1",
      name: "Lock Guild",
      goal: "SECRET_PRESSURE_GOAL",
      sign: "SECRET_PRESSURE_SIGN",
      consequence: "SECRET_PRESSURE_CONSEQUENCE",
      status: "active",
      clock: { segments: 4, filled: 1 },
      cadence: 4,
      lastMoveStoryPoint: 1,
      nudgedStoryPoint: null,
      moves: ["SECRET_MOVE_0", "SECRET_MOVE_1", "SECRET_MOVE_2", "SECRET_MOVE_3"],
      triggerShown: false,
      recordsDormantAct: null,
    },
  ];
  base.facts = [
    {
      id: "fact:1",
      text: "ACTIVE_SCENE_FACT",
      kind: "scene",
      status: "active",
      due: null,
      dueShownStoryPoint: null,
    },
    {
      id: "fact:2",
      text: "CLOSED_SCENE_FACT",
      kind: "scene",
      status: "closed",
      due: null,
      dueShownStoryPoint: null,
    },
    {
      id: "fact:3",
      text: "CLOSED_CLUE_FACT",
      kind: "clue",
      aboutId: "npc:1",
      status: "closed",
      due: null,
      dueShownStoryPoint: null,
    },
    {
      id: "fact:4",
      text: "Closed fact.",
      kind: "scene",
      status: "closed",
      due: null,
      dueShownStoryPoint: null,
    },
    {
      id: "fact:5",
      text: "CLOSED_UNLINKED_CLUE_FACT",
      kind: "clue",
      status: "closed",
      due: null,
      dueShownStoryPoint: null,
    },
  ];
  base.scene = { location: "River dock", presentIds: ["player", "npc:1"] };
  return { ...base, ...overrides };
}

const OFFER = {
  count: 1,
  sides: 20,
  successAt: 6,
  baseTier: "easy",
  edge: null,
  stake: "Cross the gate",
  onMiss: "The guard sees you",
};

function guidedCharacter(index) {
  return {
    name: `Character ${index}`,
    description:
      index === 2
        ? `Character ${index} description. ${"Detail ".repeat(60)}`
        : `Character ${index} description.`,
    hook: `Character ${index} hook.`,
    drive: `Character ${index} drive.`,
  };
}

function guidedProposal() {
  return {
    fields: {
      title: "Flooded City",
      premise: "A river city floods.",
      tone: "hopeful mystery",
      writingDirections: "Keep sentences short.",
    },
    characters: [guidedCharacter(1), guidedCharacter(2), guidedCharacter(3), guidedCharacter(4)],
    yourHook: "Keep the ferry afloat.",
    questions: [
      { text: "Question one?", options: ["A", "B", "C"] },
      { text: "Question two?", options: ["A", "B", "C"] },
      { text: "Question three?", options: ["A", "B", "C"] },
    ],
  };
}

function plannerInputs() {
  const campaignDoc = campaign({
    premise: "P".repeat(2500),
    tone: "T".repeat(900),
    writingDirections: "W".repeat(1500),
    playerDescription: `${"D".repeat(1800)}\nHook: Owes the guild a debt.\nDrives: Protect the lower district.`,
    contentBoundaries: "B".repeat(1200),
  });
  const parent = snapshot();
  return {
    planInput: { campaign: campaignDoc, pitch: "Saved pitch text." },
    replanInput: {
      campaign: campaignDoc,
      plan: plan(),
      trigger: "cold",
      protectedThreadIds: ["thread:1"],
      scene: {
        location: "River dock",
        present: [
          { id: "player", name: "Mira" },
          { id: "npc:1", name: "The ferryman" },
        ],
      },
      openQuests: [{ id: "quest:1", title: "Find a boat", status: "offered", threadId: "thread:1" }],
      recaps: [
        { storyPoint: 1, recap: "Recap one." },
        { storyPoint: 2, recap: "Recap two." },
        { storyPoint: 3, recap: "Recap three." },
        { storyPoint: 4, recap: "Recap four." },
      ],
      previousActions: [
        { kind: "say", text: "Earlier action one." },
        { kind: "do", text: "Earlier action two." },
      ],
      action: { kind: "do", text: "Current action." },
    },
    pitchInput: {
      campaign: campaignDoc,
      chosenCharacter: guidedCharacter(1),
      drivesLine: "Drives: Protect the lower district.",
      previousPitch: "Previous pitch ".repeat(80),
      feedback: "Feedback ".repeat(200),
    },
    proposeInput: {
      campaign: campaignDoc,
      request: "Request ".repeat(300),
    },
    refineInput: {
      campaign: campaignDoc,
      previous: guidedProposal(),
      selection: { characterIndex: 1 },
      answers: ["Answer one ".repeat(18), "Answer two ".repeat(18), "Answer three ".repeat(18)],
      feedback: "Feedback ".repeat(200),
    },
    recordsInput: {
      kind: "records",
      campaign: campaignDoc,
      snapshot: parent,
      opening: false,
      prose: "Rain falls on the river city.",
      action: { kind: "say", text: "Ask about the tides." },
      moveText: "The gate creaks.",
    },
    decisionInput: {
      kind: "decision",
      campaign: campaignDoc,
      snapshot: parent,
      recentTurns: [
        { storyPoint: 3, prose: "Older prose." },
        { storyPoint: 4, prose: "Newer prose." },
      ],
      action: { kind: "say", text: "Ask about the tides." },
    },
    narratorInput: {
      campaign: campaignDoc,
      snapshot: parent,
      opening: false,
      recentTurns: [
        {
          storyPoint: 4,
          action: { kind: "do", text: "Open the door." },
          prose: "The door opens.",
          recap: "Door.",
        },
      ],
      action: { kind: "say", text: "Ask about the tides." },
      checkOffer: OFFER,
    },
  };
}

function assertMeasured(fit) {
  assert.equal(fit.ok, true, JSON.stringify(fit));
  assert.equal(fit.characters, promptCharactersOf(fit.messages));
  assert.equal(fit.tokens, estimatePromptTokens(fit.messages));
  assert.equal(
    fit.characters,
    fit.messages.reduce((total, message) => total + message.content.length, 0),
  );
  assert.equal(fit.messages[0].role, "system");
  assert.equal(fit.messages[0].content.endsWith(CHILD_SAFETY_RULE), true);
}

test("all system and repair messages end with CHILD_SAFETY_RULE and respect their caps", () => {
  const systems = [
    ["narrator", NARRATOR_SYSTEM_TEMPLATE, PROMPT_SYSTEM_CAPS.narrator],
    ["records", RECORDS_SYSTEM_TEXT, PROMPT_SYSTEM_CAPS.records],
    ["decision", DECISION_SYSTEM_TEXT, PROMPT_SYSTEM_CAPS.decision],
    ["plan", PLAN_SYSTEM_TEXT, PROMPT_SYSTEM_CAPS.plan],
    ["replan", REPLAN_SYSTEM_TEXT, PROMPT_SYSTEM_CAPS.replan],
    ["chapterReplan", CHAPTER_REPLAN_SYSTEM_TEXT, PROMPT_SYSTEM_CAPS.chapterReplan],
    ["storyPlan", STORY_PLAN_SYSTEM_TEXT, PROMPT_SYSTEM_CAPS.storyPlan],
    ["pitch", PITCH_SYSTEM_TEXT, PROMPT_SYSTEM_CAPS.pitch],
    ["guided", GUIDED_SYSTEM_TEXT, PROMPT_SYSTEM_CAPS.guided],
  ];
  for (const [name, text, cap] of systems) {
    assert.ok(text.length <= cap, `${name} ${text.length} <= ${cap}`);
    assert.equal(text.endsWith(CHILD_SAFETY_RULE), true, name);
  }
  assert.equal(DECISION_SYSTEM_TEXT.length, 4119);
  assert.deepEqual(
    { ...PROMPT_SYSTEM_CAPS },
    {
      narrator: 6200,
      records: 7365,
      decision: 4150,
      plan: 4400,
      storyPlan: 5600,
      replan: 3500,
      chapterReplan: 4600,
      pitch: 2000,
      guided: 4000,
    },
  );
  assert.equal(PLAN_SYSTEM_TEXT.length, 4340);
  for (const description of [
    '"stake": "what your action tries to get, one short sentence"',
    '"onMiss": "what goes wrong and how the situation changes, one or two sentences"',
    '"edge": "listed strength or weakness, optional"',
  ]) {
    assert.ok(DECISION_SYSTEM_TEXT.includes(description), description);
  }
  assert.equal(DECISION_SYSTEM_TEXT.includes("onCost"), false);
  assert.equal(DECISION_SYSTEM_TEXT.includes("Rolls can be common"), false);
  for (const line of [
    "- Questions, small talk, compliments, looking, waiting, ordinary movement, routine preparation, and requests the person would grant anyway need no roll.",
    "- A social roll needs a deliberate try to change a resisting mind (persuade, lie, bluff, threaten, bargain, charm), with an outcome that changes something, even trust, standing, a promise, information, or access. Treat an evident bluff or cover story as persuasion.",
    "Pick the tier from what the player description and story show about the player character's skills, gear, help, and preparation, against the opposition and conditions, as if no listed strength or weakness applied:",
    "edge: then name the one listed strength or weakness that clearly applies to this action, copied exactly, or omit it. Code shifts the tier.",
    'onMiss: you do not get the stake, this approach closes, and the situation moves: you are driven off, held up, found out, or lose the moment while time passes or people act. Never only someone new at the same spot, "nothing happens", or "try again". There is no partial success. Never undo progress earned earlier unless it is the stake.',
  ]) {
    assert.equal(DECISION_SYSTEM_TEXT.includes(line), true, line);
  }
  assert.equal(
    PLAN_SYSTEM_TEXT.includes(
      "- traits (opening only): {strengths:[2-3 short labels], weakness?} from the player description only, such as charm, stealth, trickery. No numbers.",
    ),
    true,
  );
  assert.equal(PLAN_SYSTEM_TEXT.includes('"traits"?:{"strengths":[string],"weakness"?:string}'), true);
  const errors = Array.from({ length: 40 }, (_, index) => ({
    path: `field${index}`,
    code: "bad",
    message: "Bad.",
  }));
  for (const kind of ["decision", "records", "plan", "replan", "pitch", "guided"]) {
    const message = repairTurn(kind, "z".repeat(9000), errors);
    assert.equal(message.content.endsWith(CHILD_SAFETY_RULE), true, kind);
    const limits = REPAIR_PACKET_LIMITS[kind];
    assert.ok(message.content.length < limits.previousOutputMax + limits.errorTextMax + 500, kind);
  }
});

test("speaker system text keeps its own cap, exact length, and one closing safety rule", () => {
  // The speaker system cap is a separate constant and deliberately not part of
  // the PROMPT_SYSTEM_CAPS deepEqual above.
  assert.equal(SPEAKER_SYSTEM_TEXT.length, 845);
  assert.ok(SPEAKER_SYSTEM_TEXT.length <= SPEAKER_LABEL_LIMITS.systemCapUtf16);
  assert.equal(SPEAKER_SYSTEM_TEXT.endsWith(CHILD_SAFETY_RULE), true);
  assert.equal(SPEAKER_SYSTEM_TEXT.split(CHILD_SAFETY_RULE).length - 1, 1);
});

test("Plan-family system texts require a personal stake in every new or revised thread objective", () => {
  const stakeRule =
    "- Every new or revised thread states the player character's personal stake in its objective, drawn from the setup (background, goals, ties): something the player character wants, owes, fears, or lost.";
  const rows = [
    ["plan", PLAN_SYSTEM_TEXT, PROMPT_SYSTEM_CAPS.plan],
    ["replan", REPLAN_SYSTEM_TEXT, PROMPT_SYSTEM_CAPS.replan],
    ["chapterReplan", CHAPTER_REPLAN_SYSTEM_TEXT, PROMPT_SYSTEM_CAPS.chapterReplan],
  ];
  for (const [name, text, cap] of rows) {
    assert.ok(text.length <= cap, `${name} ${text.length} <= ${cap}`);
    assert.equal(text.includes(stakeRule), true, name);
    assert.equal(text.endsWith(CHILD_SAFETY_RULE), true, name);
    assert.equal(text.split(CHILD_SAFETY_RULE).length - 1, 1, name);
  }
});

test("chapter Replan requires a different next problem from the closing decision within its cap", () => {
  assert.ok(CHAPTER_REPLAN_SYSTEM_TEXT.length <= PROMPT_SYSTEM_CAPS.chapterReplan);
  assert.equal(CHAPTER_REPLAN_SYSTEM_TEXT.endsWith(CHILD_SAFETY_RULE), true);
  assert.match(
    CHAPTER_REPLAN_SYSTEM_TEXT,
    /The new main thread is a different problem that grows from the consequence of the last decision, not the open decision of the closing scene\./,
  );
  assert.match(
    CHAPTER_REPLAN_SYSTEM_TEXT,
    /Each conclusion names a decisive situation, the incompatible wants in it, and what refusal or escape changes/,
  );
  assert.match(
    CHAPTER_REPLAN_SYSTEM_TEXT,
    /Later entries keep, revise, or add side threads\. For an existing later entry, an id may omit any field\. An omitted or empty field keeps the old value, and an id-only entry keeps the thread's text\. A new side thread needs title, objective, lead, secret, turn, and conclusion\./,
  );
  assert.ok(NARRATOR_SYSTEM_TEMPLATE.length <= PROMPT_SYSTEM_CAPS.narrator);
  assert.ok(RECORDS_SYSTEM_TEXT.length <= PROMPT_SYSTEM_CAPS.records);
});

test("Narrator Say dialogue and Do narration stay separate within the system cap", () => {
  assert.ok(NARRATOR_SYSTEM_TEMPLATE.length <= PROMPT_SYSTEM_CAPS.narrator);
  assert.equal(NARRATOR_SYSTEM_TEMPLATE.length, 6168);
  assert.equal(NARRATOR_SYSTEM_TEMPLATE.endsWith(CHILD_SAFETY_RULE), true);
  assert.equal(
    NARRATOR_SYSTEM_TEMPLATE.split("\n").includes(
      "- On a Say turn, the player's words are already shown above your prose. Do not repeat or reword them; open with a short action beat or the reply, then result and world response.",
    ),
    true,
  );
  assert.equal(NARRATOR_SYSTEM_TEMPLATE.includes("quoted dialogue"), false);
  assert.match(
    NARRATOR_SYSTEM_TEMPLATE,
    /On a Do turn, narrate the declared action in one or two polished second-person sentences/,
  );
  assert.match(NARRATOR_SYSTEM_TEMPLATE, /Requested speech without exact words becomes a short quoted line/);
  assert.match(
    NARRATOR_SYSTEM_TEMPLATE,
    /A RESULT is established\. After a PLAYER ACTION, narrate the attempt briefly, then the result; otherwise start from it\. On a Back off, open with withdrawal\./,
  );
  assert.equal(NARRATOR_SYSTEM_TEMPLATE.includes("Add nothing beyond the declared action"), false);
  assert.equal(NARRATOR_SYSTEM_TEMPLATE.includes("On a Say or Do turn"), false);
});

test("Narrator system text forbids stating the player's options and stays within its cap", () => {
  assert.ok(NARRATOR_SYSTEM_TEMPLATE.length <= PROMPT_SYSTEM_CAPS.narrator);
  const rule =
    '- Never state the player\'s options in prose, as in "You can go up the hill or down the hill". Show possibilities in the scene instead, as in "the road forks here: the left fork climbs to the lighthouse, the right drops into town". Characters, signs, and notes may state choices directly.';
  assert.equal(NARRATOR_SYSTEM_TEMPLATE.split("\n").includes(rule), true);
  assert.equal(NARRATOR_SYSTEM_TEMPLATE.endsWith(`\n${CHILD_SAFETY_RULE}`), true);
  assert.equal(NARRATOR_SYSTEM_TEMPLATE.split(CHILD_SAFETY_RULE).length - 1, 1);
});

test("Plan system text names the exact opening spot and schedules the pitch offer later within its cap", () => {
  assert.ok(PLAN_SYSTEM_TEXT.length <= PROMPT_SYSTEM_CAPS.plan);
  assert.equal(PLAN_SYSTEM_TEXT.includes("the concrete reason they are at that spot"), true);
  assert.equal(PLAN_SYSTEM_TEXT.includes("comes later, when the player approaches"), true);
  assert.equal(
    PLAN_SYSTEM_TEXT.includes(
      "Keep every place name the Story pitch uses (town, region, landmarks) and set the opening there when the pitch names it; never rename a place the pitch already names.",
    ),
    true,
  );
  assert.equal(PLAN_SYSTEM_TEXT.split(CHILD_SAFETY_RULE).length - 1, 1);
  assert.equal(PLAN_SYSTEM_TEXT.endsWith(CHILD_SAFETY_RULE), true);
});

test("shared UTF-16 measurement uses actual JavaScript .length including non-BMP characters", () => {
  const emoji = "\u{1F600}";
  const text = `${emoji}${emoji}a`;
  assert.equal(text.length, 5);
  assert.equal(promptCharactersOf([{ role: "user", content: text }]), 5);
  assert.equal(
    largestPromptCharacters([[{ role: "user", content: "abc" }], [{ role: "user", content: text }], 4]),
    5,
  );
  const inputs = plannerInputs();
  const planFit = fitPlanMessages(
    {
      campaign: campaign({
        premise: emoji.repeat(2500),
        tone: emoji.repeat(100),
        writingDirections: emoji.repeat(100),
        playerDescription: `${emoji.repeat(900)}\nHook: ${emoji.repeat(100)}\nDrives: x`,
        contentBoundaries: emoji.repeat(300),
      }),
      pitch: emoji.repeat(300),
    },
    { maxTokens: UNKNOWN_PROMPT_TOKEN_BUDGET },
  );
  assertMeasured(planFit);
  assert.ok(planFit.messages.some((message) => message.content.includes(emoji.repeat(100))));
  const nonBmpCampaign = campaign({
    title: `${emoji.repeat(30)} City`,
    premise: emoji.repeat(400),
    tone: emoji.repeat(60),
    writingDirections: emoji.repeat(60),
    playerDescription: `${emoji.repeat(250)}\nHook: ${emoji.repeat(40)}\nDrives: ${emoji.repeat(40)}`,
    contentBoundaries: emoji.repeat(120),
  });
  const builderFits = [
    () => fitPlanMessages({ campaign: nonBmpCampaign, pitch: emoji.repeat(120) }),
    () => fitReplanMessages({ ...inputs.replanInput, campaign: nonBmpCampaign }),
    () => fitPitchMessages({ ...inputs.pitchInput, campaign: nonBmpCampaign }),
    () => fitGuidedProposeMessages({ ...inputs.proposeInput, campaign: nonBmpCampaign }),
    () => fitGuidedRefineMessages({ ...inputs.refineInput, campaign: nonBmpCampaign }),
    () =>
      fitDecisionMessages({
        ...inputs.decisionInput,
        campaign: nonBmpCampaign,
      }),
    () =>
      fitNarratorMessages({
        ...inputs.narratorInput,
        campaign: nonBmpCampaign,
      }),
    () =>
      fitRecordsMessages({
        ...inputs.recordsInput,
        campaign: nonBmpCampaign,
      }),
  ];
  for (const fit of builderFits) {
    const result = fit();
    assertMeasured(result);
    assert.ok(result.messages.some((message) => message.content.includes(emoji)));
  }
  assert.equal(truncateUtf16Units(`a${emoji}`, 2), "a");
  assert.equal(truncateUtf16Units(`${emoji}${emoji}`, 3), emoji);
  const emojiRepair = repairTurn("records", `a${emoji.repeat(3000)}`, []);
  assert.ok(emojiRepair.content.includes(`Previous reply:\na${emoji.repeat(1999)}\n\n${CHILD_SAFETY_RULE}`));
  assert.equal(
    /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(emojiRepair.content),
    false,
  );
  void canonicalJson;
});

test("fit table: every builder measures actual length, follows deterministic cut order, and has a capacity fallback", () => {
  const inputs = plannerInputs();
  const rows = [
    {
      name: "Plan",
      build: buildPlanMessages,
      fit: fitPlanMessages,
      input: inputs.planInput,
      firstCut: "plan:omit_writing_directions",
      fullCuts: [
        "plan:omit_writing_directions",
        "plan:compact_setup_1000",
        "plan:compact_setup_300",
        "plan:omit_description",
      ],
      assertFullCut: (text) => {
        assert.match(text, /Title: Flooded City/);
        assert.ok(text.includes("T".repeat(900)));
        assert.ok(text.includes("B".repeat(1200)));
        assert.ok(text.includes("Player: Mira"));
        assert.ok(text.includes("Hook: Owes the guild a debt."));
        assert.ok(text.includes("Drives: Protect the lower district."));
        assert.ok(text.includes("Saved Story pitch:\nSaved pitch text."));
        assert.equal(text.includes("W".repeat(20)), false);
        assert.equal(text.includes("P".repeat(20)), false);
        assert.equal(text.includes("D".repeat(20)), false);
      },
    },
    {
      name: "Replan",
      build: buildReplanMessages,
      fit: fitReplanMessages,
      input: inputs.replanInput,
      firstCut: "replan:drop_oldest_recap",
      fullCuts: [
        "replan:drop_oldest_recap",
        "replan:drop_oldest_recap",
        "replan:drop_oldest_recap",
        "replan:drop_oldest_recap",
        "replan:drop_older_action",
        "replan:drop_older_action",
        "replan:omit_linked_quests",
        "replan:omit_writing_directions",
        "replan:compact_setup_1000",
        "replan:compact_setup_300",
        "replan:omit_description",
        "replan:present_ids_only",
        "replan:omit_side_secret_contact",
        "replan:omit_main_secret",
        "replan:omit_main_contact",
        "replan:omit_main_turn",
        "replan:omit_main_conclusion",
      ],
      assertFullCut: (text) => {
        assert.match(text, /Eligibility reason: a cold thread\./);
        assert.match(text, /Protected thread ids to retain: thread:1\./);
        assert.ok(text.includes("Story hook:\nHidden hook text."));
        for (const id of ["thread:1", "thread:2", "thread:3"]) {
          assert.ok(
            text.includes(
              `- ${id}: Thread ${id} title | objective: Thread ${id} objective | lead: Thread ${id} lead`,
            ),
            id,
          );
        }
        assert.ok(text.includes("B".repeat(1200)));
        assert.ok(text.includes("Title: Flooded City"));
        assert.match(text, /CURRENT PLAYER ACTION \(Do\): Current action\./);
        assert.equal(text.includes("Recap one."), false);
        assert.equal(text.includes("Recap four."), false);
        assert.equal(text.includes("Earlier action one."), false);
        assert.equal(text.includes("Earlier action two."), false);
        assert.equal(text.includes("Linked open quests:"), false);
        assert.equal(text.includes("Find a boat"), false);
        for (const removed of [
          "Thread thread:1 secret",
          "Thread thread:1 contact",
          "Thread thread:1 turn",
          "Thread thread:1 conclusion",
          "Thread thread:2 secret",
          "W".repeat(20),
          "P".repeat(20),
          "D".repeat(20),
          "The ferryman",
        ]) {
          assert.equal(text.includes(removed), false, removed);
        }
      },
    },
    {
      name: "Pitch",
      build: buildPitchMessages,
      fit: fitPitchMessages,
      input: inputs.pitchInput,
      firstCut: "pitch:omit_writing_directions",
      fullCuts: [
        "pitch:omit_writing_directions",
        "pitch:compact_setup_1000",
        "pitch:compact_setup_300",
        "pitch:cut_previous_pitch_300",
        "pitch:omit_previous_pitch",
        "pitch:cut_feedback_500",
      ],
      assertFullCut: (text) => {
        assert.ok(text.includes("B".repeat(1200)));
        assert.ok(text.includes("Title: Flooded City"));
        assert.ok(text.includes("Chosen player character:"));
        assert.ok(text.includes("Name: Character 1"));
        assert.ok(text.includes("Hook: Character 1 hook."));
        assert.ok(text.includes("Drive: Character 1 drive."));
        assert.ok(text.includes("Chosen Drives:\nDrives: Protect the lower district."));
        assert.ok(text.includes("Hook: Owes the guild a debt."));
        assert.ok(text.includes("Drives: Protect the lower district."));
        assert.equal(text.includes("W".repeat(20)), false);
        assert.equal(text.includes("P".repeat(1000)), false);
        assert.equal(text.includes("D".repeat(400)), false);
        assert.equal(text.includes("Previous pitch:"), false);
        assert.equal(text.includes("Feedback ".repeat(200)), false);
        assert.ok(text.includes("Feedback ".repeat(50)));
      },
    },
    {
      name: "Guided Propose",
      build: buildGuidedProposeMessages,
      fit: fitGuidedProposeMessages,
      input: inputs.proposeInput,
      firstCut: "guided:omit_writing_directions",
      fullCuts: [
        "guided:omit_writing_directions",
        "guided:compact_setup_1000",
        "guided:compact_setup_300",
        "guided:cut_request_500",
      ],
      assertFullCut: (text) => {
        assert.ok(text.includes("Title: Flooded City"));
        assert.ok(text.includes("Tone: " + "T".repeat(900)));
        assert.ok(text.includes("Player: Mira"));
        assert.ok(text.includes("B".repeat(1200)));
        assert.ok(text.includes("Player request:"));
        assert.equal(text.includes("W".repeat(20)), false);
        assert.equal(text.includes("P".repeat(1000)), false);
        assert.equal(text.includes("Request ".repeat(300)), false);
        assert.ok(text.includes("Request ".repeat(50)));
      },
    },
    {
      name: "Guided Refine with all answers",
      build: buildGuidedRefineMessages,
      fit: fitGuidedRefineMessages,
      input: inputs.refineInput,
      firstCut: "guided:unselected_names_only",
      fullCuts: [
        "guided:unselected_names_only",
        "guided:omit_unselected_characters",
        "guided:omit_previous_writing_questions",
        "guided:compact_previous_current_premise_tone",
        "guided:cut_previous_selected_description_300",
        "guided:compact_current_fields",
        "guided:cut_feedback_500",
      ],
      assertFullCut: (text) => {
        assert.ok(text.includes("Selection: character 2 (Character 2)"));
        for (const answer of inputs.refineInput.answers) {
          assert.ok(text.includes(answer), answer.slice(0, 20));
        }
        assert.ok(text.includes("B".repeat(1200)));
        assert.ok(text.includes("Hook: Character 2 hook."));
        assert.ok(text.includes("Drive: Character 2 drive."));
        assert.equal(text.includes("Keep sentences short."), false);
        assert.equal(text.includes("Question one?"), false);
        assert.equal(text.includes("Character 1"), false);
        assert.equal(text.includes("Character 3"), false);
        assert.equal(text.includes("Character 4"), false);
        assert.equal(text.includes(guidedCharacter(2).description), false);
        assert.ok(text.includes("Detail Detail"));
        assert.equal(text.includes("W".repeat(20)), false);
        assert.equal(text.includes("P".repeat(400)), false);
        assert.equal(text.includes("D".repeat(400)), false);
        assert.equal(text.includes("Feedback ".repeat(200)), false);
        assert.ok(text.includes("Feedback ".repeat(50)));
      },
    },
    {
      name: "Decision",
      build: buildDecisionMessages,
      fit: (input, options) => fitSideMessages(input, options),
      input: inputs.decisionInput,
      firstCut: "side:omit_style_text",
      fullCuts: [
        "side:omit_style_text",
        "side:decision_drop_older_prose",
        "side:decision_drop_older_prose",
        "side:inactive_npc_stub",
        "side:inactive_npc_omit",
        "side:omit_closed",
        "side:drop_active_detail",
        "side:pressure_minimal",
        "side:omit_active_fact",
        "side:compact_present_npcs",
        "side:cut_objectives_120",
        "side:drop_quest_links",
        "side:omit_untied_quests",
      ],
      assertFirstFit: (fit) => {
        const text = fit.messages.map((message) => message.content).join("\n");
        assert.ok(text.includes("Newer prose."));
        assert.ok(text.includes("Older prose."));
        assert.equal(text.includes("Keep sentences short and concrete."), false);
        assert.equal(text.includes("Tone: "), false);
        assert.ok(text.includes("P".repeat(1000)));
        assert.ok(text.includes("D".repeat(1000)));
      },
      assertFullCut: (text) => {
        assert.match(text, /PLAYER ACTION \(Say\): Ask about the tides\./);
        assert.equal(text.includes("Older prose."), false);
        assert.equal(text.includes("Newer prose."), false);
        assert.equal(text.includes("Recent turns:"), false);
        assert.ok(text.includes("B".repeat(1200)));
        assert.equal(text.includes("CLOSED_SCENE_FACT"), false);
        assert.equal(text.includes("W".repeat(20)), false);
        assert.ok(text.includes("P".repeat(1000)));
        assert.ok(text.includes("D".repeat(1000)));
      },
    },
    {
      name: "Narrator including ROLL NEEDED",
      build: buildNarratorMessages,
      fit: (input, options) => fitNarratorMessages(input, options.maxTokens),
      input: inputs.narratorInput,
      firstCut: "narrator:plan_sides_floor",
      fullCuts: [
        "narrator:plan_sides_floor",
        "narrator:pressure_minimal",
        "narrator:omit_scene_fact",
        "narrator:quest_omit_offered",
      ],
      assertFullCut: (text) => {
        assert.match(text, /PLAYER ACTION \(Say\): Ask about the tides\./);
        assert.ok(text.includes("ROLL NEEDED: Cross the gate"));
        assert.ok(text.includes("Hook: Hidden hook text."));
        assert.ok(text.includes("- thread:1: Thread thread:1 title"));
        assert.equal(text.includes("lead: Thread thread:1 lead"), false);
        assert.ok(text.includes("- thread:2: Thread thread:2 title"));
        assert.equal(text.includes("Thread thread:3"), false);
        assert.ok(text.includes("Scene: River dock"));
        assert.ok(text.includes("The door opens."));
        assert.ok(text.includes("PLAYER ACTION (Do): Open the door."));
        assert.equal(text.includes("Thread thread:1 secret"), false);
        assert.ok(text.includes("W".repeat(1500)));
        assert.ok(text.includes("P".repeat(2000)));
        assert.equal(text.includes("ACTIVE_SCENE_FACT"), false);
        assert.equal(text.includes("CLOSED_SCENE_FACT"), false);
        assert.ok(text.includes("Lock Guild (active, progress 1/4): wants SECRET_PRESSURE_GOAL"));
      },
    },
    {
      name: "Records",
      build: buildRecordsMessages,
      fit: (input, options) => fitRecordsMessages(input, options),
      input: inputs.recordsInput,
      firstCut: "side:omit_style_text",
      fullCuts: [
        "side:omit_style_text",
        "side:inactive_npc_stub",
        "side:inactive_npc_omit",
        "side:omit_closed",
        "side:drop_active_detail",
        "side:pressure_minimal",
        "side:omit_active_fact",
        "side:compact_present_npcs",
        "side:cut_objectives_120",
        "side:drop_quest_links",
        "side:omit_untied_quests",
      ],
      assertFullCut: (text) => {
        assert.ok(text.includes("Rain falls on the river city."));
        assert.ok(text.includes("Player action (Say): Ask about the tides."));
        assert.ok(text.includes("Optional complication: The gate creaks."));
        assert.ok(text.includes("Live threads (lookup labels only):"));
        for (const id of ["thread:1", "thread:2"]) {
          assert.ok(text.includes(`${id}: Thread ${id} title`), id);
        }
        assert.equal(text.includes("thread:3: Thread thread:3 title"), false);
        assert.ok(text.includes("pressure:1: Lock Guild | active"));
        assert.equal(text.includes("SECRET_PRESSURE_GOAL"), false);
        assert.equal(text.includes("CLOSED_SCENE_FACT"), false);
        assert.equal(text.includes("CLOSED_UNLINKED_CLUE_FACT"), false);
        assert.equal(text.includes("CLOSED_CLUE_FACT"), false);
        assert.equal(text.includes("ACTIVE_SCENE_FACT"), false);
        assert.equal(text.includes("W".repeat(20)), false);
        assert.ok(text.includes("P".repeat(1000)));
        assert.ok(text.includes("D".repeat(1000)));
      },
    },
  ];
  for (const row of rows) {
    const initialMessages = row.build(row.input);
    const initialCharacters = promptCharactersOf(initialMessages);
    const initialTokens = estimatePromptTokens(initialMessages);
    const defaultFit = row.fit(row.input, { maxTokens: UNKNOWN_PROMPT_TOKEN_BUDGET });
    assertMeasured(defaultFit);
    const firstFit = row.fit(row.input, { maxTokens: initialTokens - 1 });
    assertMeasured(firstFit);
    assert.ok(firstFit.tokens < initialTokens, row.name);
    assert.equal(firstFit.cuts[0], row.firstCut, `${row.name} first cut`);
    if (row.assertFirstFit) row.assertFirstFit(firstFit);
    const impossible = row.fit(row.input, { maxTokens: 1 });
    assert.equal(impossible.ok, false, row.name);
    assert.equal(impossible.code, "prompt_capacity", row.name);
    assert.equal(impossible.tokens > 1, true, row.name);
    assert.ok(impossible.cuts.length > 0, row.name);
    assert.deepEqual(impossible.cuts, row.fullCuts, row.name);
    const tight = row.fit(row.input, { maxTokens: impossible.tokens });
    assertMeasured(tight);
    assert.deepEqual(tight.cuts, row.fullCuts.slice(0, tight.cuts.length), `${row.name} tight cuts`);
    const rendered = tight.messages.map((message) => message.content).join("\n");
    row.assertFullCut(rendered);
  }
  // Records keeps the saved opening pitch and live labels after cuts.
  const openingRecordsInput = {
    kind: "records",
    campaign: campaign({ openingPlan: "Saved pitch from campaign." }),
    snapshot: createEmptyWorldSnapshot({ rngKey: SEED, storyPoint: 1, rulesVersion: SAVE_VERSION }),
    opening: true,
    prose: "You stand on the quay.",
    openingPlan: "Saved pitch from campaign.",
    plan: plan(),
  };
  const openingImpossible = fitRecordsMessages(openingRecordsInput, { maxTokens: 1 });
  assert.equal(openingImpossible.ok, false);
  const openingTight = fitRecordsMessages(openingRecordsInput, {
    maxTokens: openingImpossible.tokens,
  });
  assertMeasured(openingTight);
  const openingRendered = openingTight.messages.map((message) => message.content).join("\n");
  assert.ok(openingRendered.includes("Story pitch:\nSaved pitch from campaign."));
  assert.ok(openingRendered.includes("Live threads (lookup labels only):"));
  assert.ok(openingRendered.includes("thread:1: Thread thread:1 title"));
  assert.ok(openingRendered.includes("You stand on the quay."));
  assert.equal(openingRendered.includes("Thread thread:1 secret"), false);

  // Records capacity with both closed-thread line variants at unknown context.
  // The pre-approach line (open/turned) is shorter; the approach-started line
  // (finale or finaleStarting) is longer. Both must fit the unknown-context budget.
  for (const variant of [
    { name: "pre-approach (open)", plan: plan({ threads: [planThread("thread:1", { stage: "open" })] }) },
    {
      name: "pre-approach (turned)",
      plan: plan({ threads: [planThread("thread:1", { stage: "turned", stageAct: 4 })] }),
    },
    {
      name: "approach-started (finale)",
      plan: plan({
        threads: [planThread("thread:1", { stage: "finale", stageAct: 8, conclusionDeliveredAct: 8 })],
      }),
    },
  ]) {
    const variantInput = {
      ...inputs.recordsInput,
      snapshot: { ...inputs.recordsInput.snapshot, plan: variant.plan },
      plan: variant.plan,
    };
    const variantMessages = buildRecordsMessages(variantInput);
    const variantTokens = estimatePromptTokens(variantMessages);
    const variantFit = fitRecordsMessages(variantInput, { maxTokens: UNKNOWN_PROMPT_TOKEN_BUDGET });
    assertMeasured(variantFit);
    assert.equal(variantFit.ok, true, `Records ${variant.name} fits unknown-context budget`);
    assert.ok(variantFit.tokens <= UNKNOWN_PROMPT_TOKEN_BUDGET, `Records ${variant.name} within budget`);
    // Also verify the impossible case still fails with prompt_capacity.
    const variantImpossible = fitRecordsMessages(variantInput, { maxTokens: 1 });
    assert.equal(variantImpossible.ok, false, `Records ${variant.name} impossible case`);
    assert.equal(variantImpossible.code, "prompt_capacity", `Records ${variant.name} impossible code`);
  }
  // The approach-started line is strictly longer than the pre-approach line.
  const preApproachLen = RECORDS_CLOSED_THREAD_LINE_PRE_APPROACH.length;
  const approachStartedLen = RECORDS_CLOSED_THREAD_LINE.length;
  assert.ok(approachStartedLen > preApproachLen, "approach-started line is longer than pre-approach");

  // The decision and Records side prompts include the second-person / check contract.
  const decisionMessages = buildDecisionMessages(inputs.decisionInput);
  assert.match(decisionMessages[0].content, /address the player character as you or your/);
  assert.match(decisionMessages[0].content, /"tier": "routine\|easy\|risky\|hard\|desperate"/);
  assert.match(decisionMessages[0].content, /"backOff": "allowed\|none"/);
  const narratorText = buildNarratorMessages(inputs.narratorInput)
    .map((message) => message.content)
    .join("\n");
  assert.match(narratorText, /ROLL NEEDED/);
});

function dueFactSideFixture() {
  const ordinaryText = `ORDINARY_FACT ${"ordinary detail ".repeat(200)}`;
  const dueText = `DUE_FACT ${"due detail ".repeat(30)}`;
  const state = snapshot({
    npcs: [
      { id: "npc:1", name: "The ferryman", knownToPlayer: true, status: "active", role: "Guide" },
      { id: "npc:2", name: "Absent patron", knownToPlayer: true, status: "active", role: "Patron" },
    ],
    quests: [
      // No giver and no involved ids: questUntied counts this quest as tied.
      {
        id: "quest:1",
        title: "Find a boat",
        kind: "main",
        status: "offered",
        objective: "Get across the river.",
        involvedIds: [],
        threadId: "thread:1",
        due: null,
        dueShownStoryPoint: null,
      },
      // Absent giver: untied, so it drops only at side:omit_untied_quests.
      {
        id: "quest:2",
        title: "Pay the patron",
        kind: "side",
        status: "offered",
        objective: "Pay what you owe.",
        giverId: "npc:2",
        involvedIds: [],
        due: { day: 5, part: "night" },
        dueShownStoryPoint: null,
      },
      // Present giver: tied, so it survives the untied quest cut.
      {
        id: "quest:3",
        title: "Ask the ferryman",
        kind: "side",
        status: "offered",
        objective: "Ask about the locks.",
        giverId: "npc:1",
        involvedIds: [],
        due: { day: 2, part: "morning" },
        dueShownStoryPoint: null,
      },
    ],
    facts: [
      {
        id: "fact:1",
        text: ordinaryText,
        kind: "scene",
        status: "active",
        due: null,
        dueShownStoryPoint: null,
      },
      {
        id: "fact:2",
        text: dueText,
        kind: "promise",
        status: "active",
        due: { day: 3, part: "evening" },
        dueShownStoryPoint: null,
      },
      {
        id: "fact:3",
        text: "CLOSED_FACT",
        kind: "scene",
        status: "closed",
        due: null,
        dueShownStoryPoint: null,
      },
    ],
  });
  const recordsInput = {
    kind: "records",
    campaign: campaign(),
    snapshot: state,
    opening: false,
    prose: "Rain falls on the river city.",
    action: { kind: "say", text: "Ask about the tides." },
  };
  const decisionInput = {
    kind: "decision",
    campaign: campaign(),
    snapshot: state,
    recentTurns: [
      { storyPoint: 3, prose: "Older prose." },
      { storyPoint: 4, prose: "Newer prose." },
    ],
    action: { kind: "say", text: "Ask about the tides." },
  };
  return { ordinaryText, dueText, state, recordsInput, decisionInput };
}

test("Records cut ladder protects due facts until the late side:omit_due_fact phase", () => {
  const { ordinaryText, dueText, state, recordsInput, decisionInput } = dueFactSideFixture();
  const rendered = (result) => result.messages.map((message) => message.content).join("\n");

  // Uncut behavior: both facts render, and a fitting budget changes nothing.
  const uncut = fitRecordsMessages(recordsInput, { maxTokens: 1_000_000 });
  assert.equal(uncut.ok, true);
  assert.deepEqual(uncut.cuts, []);
  assert.deepEqual(uncut.messages, buildRecordsMessages(recordsInput));
  const uncutText = rendered(uncut);
  assert.ok(uncutText.includes(ordinaryText));
  assert.ok(uncutText.includes(dueText));
  assert.ok(uncutText.includes("(due day 3, evening)"));

  // Full ladder order: the due fact drops after the objective cut and before
  // the quest-link cut, each late omission with its own code.
  const impossible = fitRecordsMessages(recordsInput, { maxTokens: 1 });
  assert.equal(impossible.ok, false);
  assert.deepEqual(impossible.cuts, [
    "side:omit_style_text",
    "side:inactive_npc_stub",
    "side:inactive_npc_omit",
    "side:omit_closed",
    "side:drop_active_detail",
    "side:pressure_minimal",
    "side:omit_active_fact",
    "side:omit_absent_npc",
    "side:compact_present_npcs",
    "side:cut_objectives_120",
    "side:omit_due_fact",
    "side:drop_quest_links",
    "side:omit_untied_quests",
  ]);

  // Largest budget that still applies one cut code. Cut prefixes grow as the
  // budget shrinks, so the predicate is monotone and the search is exact.
  const initialTokens = estimatePromptTokens(buildRecordsMessages(recordsInput));
  const budgetApplying = (code) => {
    let lo = 1;
    let hi = initialTokens;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (fitRecordsMessages(recordsInput, { maxTokens: mid }).cuts.includes(code)) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  };

  // Retention: at the early fact cut the ordinary fact drops while the due
  // fact and its due suffix stay visible.
  const earlyBudget = budgetApplying("side:omit_active_fact");
  const earlyState = fitRecordsMessages(recordsInput, { maxTokens: earlyBudget });
  assert.ok(earlyState.cuts.includes("side:omit_active_fact"));
  assert.equal(earlyState.cuts.includes("side:omit_due_fact"), false);
  const earlyText = rendered(earlyState);
  assert.equal(earlyText.includes(ordinaryText), false, "ordinary fact drops in the early phase");
  assert.ok(earlyText.includes(dueText), "due fact survives the early phase");
  assert.ok(earlyText.includes("(due day 3, evening)"), "due suffix survives the early phase");

  // Late cuts: the due fact drops only in the late phase, after the objective
  // cut and before the quest-link cut.
  const lateBudget = budgetApplying("side:omit_due_fact");
  assert.ok(lateBudget < earlyBudget, "the late phase needs a smaller budget than the early phase");
  const beforeLate = fitRecordsMessages(recordsInput, { maxTokens: lateBudget + 1 });
  assert.equal(beforeLate.cuts.includes("side:omit_due_fact"), false);
  assert.ok(rendered(beforeLate).includes(dueText), "due fact survives until the late phase");
  const lateState = fitRecordsMessages(recordsInput, { maxTokens: lateBudget });
  assert.equal(lateState.cuts.filter((code) => code === "side:omit_due_fact").length, 1);
  assert.ok(
    impossible.cuts.indexOf("side:omit_due_fact") > impossible.cuts.indexOf("side:cut_objectives_120"),
  );
  assert.ok(impossible.cuts.indexOf("side:omit_due_fact") < impossible.cuts.indexOf("side:drop_quest_links"));
  assert.equal(rendered(lateState).includes(dueText), false, "due fact drops in the late phase");

  // Quest fixture traps: the untied due quest drops only at its own step, and
  // the tied due quest and the link-free quest survive every cut.
  const untiedBudget = budgetApplying("side:omit_untied_quests");
  const beforeUntied = fitRecordsMessages(recordsInput, { maxTokens: untiedBudget + 1 });
  assert.ok(rendered(beforeUntied).includes("Pay the patron"), "untied due quest survives earlier cuts");
  const atUntied = fitRecordsMessages(recordsInput, { maxTokens: untiedBudget });
  assert.equal(
    rendered(atUntied).includes("Pay the patron"),
    false,
    "untied due quest drops at its own step",
  );
  const tight = fitRecordsMessages(recordsInput, { maxTokens: impossible.tokens });
  assert.equal(tight.ok, true);
  assert.deepEqual(tight.cuts, impossible.cuts);
  const tightText = rendered(tight);
  assert.ok(tightText.includes("Ask the ferryman"), "tied due quest survives every cut");
  assert.ok(tightText.includes("(due day 2, morning)"), "tied due quest keeps its due suffix");
  assert.ok(tightText.includes("Find a boat"), "quest with no links counts as tied and survives");

  // Cut summarization keeps the early and late fact codes as separate entries.
  assert.deepEqual(
    summarizePromptCuts(["side:omit_active_fact", "side:omit_active_fact", "side:omit_due_fact"]),
    ["side:omit_active_fact×2", "side:omit_due_fact×1"],
  );
  const summary = summarizePromptCuts(impossible.cuts);
  assert.ok(summary.includes("side:omit_active_fact×1"));
  assert.ok(summary.includes("side:omit_due_fact×1"));
  assert.ok(summary.indexOf("side:omit_active_fact×1") < summary.indexOf("side:omit_due_fact×1"));

  // Decision output and cuts stay byte-for-byte: every active fact drops in
  // the early phase in snapshot order, no late phase exists, and no due
  // suffix renders in decision mode.
  const impossibleDecision = fitSideMessages(decisionInput, { maxTokens: 1 });
  assert.equal(impossibleDecision.ok, false);
  assert.deepEqual(impossibleDecision.cuts, [
    "side:omit_style_text",
    "side:decision_drop_older_prose",
    "side:decision_drop_older_prose",
    "side:inactive_npc_stub",
    "side:inactive_npc_omit",
    "side:omit_closed",
    "side:drop_active_detail",
    "side:pressure_minimal",
    "side:omit_active_fact",
    "side:omit_active_fact",
    "side:omit_absent_npc",
    "side:compact_present_npcs",
    "side:cut_objectives_120",
    "side:drop_quest_links",
    "side:omit_untied_quests",
  ]);
  assert.equal(impossibleDecision.cuts.includes("side:omit_due_fact"), false);
  const tightDecision = fitSideMessages(decisionInput, { maxTokens: impossibleDecision.tokens });
  assert.equal(tightDecision.ok, true);
  const tightDecisionText = rendered(tightDecision);
  assert.equal(tightDecisionText.includes(ordinaryText), false);
  assert.equal(tightDecisionText.includes(dueText), false, "decision omits due facts in the early phase");
  assert.equal(tightDecisionText.includes("(due day "), false, "decision mode renders no due suffix");
  const uncutDecision = fitSideMessages(decisionInput, { maxTokens: 1_000_000 });
  assert.deepEqual(uncutDecision.cuts, []);
  assert.deepEqual(uncutDecision.messages, buildDecisionMessages(decisionInput));
  assert.equal(rendered(uncutDecision).includes("(due day "), false);
});

test("Decision user output matches the frozen main golden at uncut, intermediate, and fully cut states", () => {
  // Frozen golden evidence derived from the actual main implementation (commit
  // 36c61434cbb47d48fce510512ce90dbdb814c0d6) on 2026-12-26: main's src/core was
  // extracted with git archive and this exact fixture was run through its
  // fitSideMessages. The hashes below cover the USER messages only, so they pin
  // the Records due-fact refactor's Decision user output against main. The
  // pacing change to the Decision stake bullet intentionally replaces the
  // system text, so full-message hashes, token counts, and fit budgets move;
  // the user messages and the cut lists must not. The new system text is
  // pinned separately below. The intermediate budget is derived as the
  // largest one that still applies the first side:omit_active_fact cut, where
  // exactly one active fact has dropped; it moved from 2,341 on main because
  // the system text grew.
  const { decisionInput } = dueFactSideFixture();
  const hashMessages = (messages) => sha256(canonicalJson(messages));
  const userMessagesOf = (messages) => messages.filter((message) => message.role !== "system");
  const fullyCutCuts = [
    "side:omit_style_text",
    "side:decision_drop_older_prose",
    "side:decision_drop_older_prose",
    "side:inactive_npc_stub",
    "side:inactive_npc_omit",
    "side:omit_closed",
    "side:drop_active_detail",
    "side:pressure_minimal",
    "side:omit_active_fact",
    "side:omit_active_fact",
    "side:omit_absent_npc",
    "side:compact_present_npcs",
    "side:cut_objectives_120",
    "side:drop_quest_links",
    "side:omit_untied_quests",
  ];

  // The intentional system-text change: the exact new Decision system text.
  assert.equal(DECISION_SYSTEM_TEXT.length, 4119);
  assert.equal(
    sha256(DECISION_SYSTEM_TEXT),
    "1e17b4a76db571a6456a6f8b69841750a454a1a71c1f873526e7fd7d2eee2b83",
  );
  assert.ok(DECISION_SYSTEM_TEXT.length <= PROMPT_SYSTEM_CAPS.decision);

  const uncut = fitSideMessages(decisionInput, { maxTokens: 1_000_000 });
  assert.equal(uncut.ok, true);
  assert.deepEqual(uncut.cuts, []);
  assert.equal(uncut.messages[0].role, "system");
  assert.equal(uncut.messages[0].content, DECISION_SYSTEM_TEXT);
  // Tokens and characters include the new system text. Main measured 2,420
  // tokens and 8,529 characters with the old system text.
  assert.equal(uncut.tokens, 2518);
  assert.equal(uncut.characters, 8880);
  // Frozen from main: the user messages are byte-identical.
  assert.equal(
    hashMessages(userMessagesOf(uncut.messages)),
    "5ad417cce9f200b913bbe998d45ef3f09230effdcbd421f0e78f8c332e8fb665",
  );
  assert.equal(
    hashMessages(userMessagesOf(buildDecisionMessages(decisionInput))),
    "5ad417cce9f200b913bbe998d45ef3f09230effdcbd421f0e78f8c332e8fb665",
  );

  // Largest budget that still applies the first side:omit_active_fact cut.
  let low = 1;
  let high = uncut.tokens;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    const cuts = fitSideMessages(decisionInput, { maxTokens: mid }).cuts;
    if (cuts.includes("side:omit_active_fact")) low = mid;
    else high = mid - 1;
  }
  const intermediate = fitSideMessages(decisionInput, { maxTokens: low });
  assert.equal(intermediate.ok, true);
  assert.deepEqual(intermediate.cuts, [
    "side:omit_style_text",
    "side:decision_drop_older_prose",
    "side:decision_drop_older_prose",
    "side:inactive_npc_stub",
    "side:inactive_npc_omit",
    "side:omit_closed",
    "side:drop_active_detail",
    "side:pressure_minimal",
    "side:omit_active_fact",
  ]);
  assert.equal(intermediate.tokens, 1531);
  assert.equal(intermediate.characters, 5356);
  assert.equal(
    hashMessages(userMessagesOf(intermediate.messages)),
    "67799e60dc3944be490b310a780ab9a29616239dc8d2efda14185b479beef896",
  );

  const fullyCut = fitSideMessages(decisionInput, { maxTokens: 1 });
  assert.equal(fullyCut.ok, false);
  assert.deepEqual(fullyCut.cuts, fullyCutCuts);
  assert.equal(fullyCut.tokens, 1388);
  assert.equal(fullyCut.characters, 4844);

  const tight = fitSideMessages(decisionInput, { maxTokens: 1388 });
  assert.equal(tight.ok, true);
  assert.deepEqual(tight.cuts, fullyCutCuts);
  assert.equal(tight.tokens, 1388);
  assert.equal(tight.characters, 4844);
  assert.equal(tight.messages[0].content, DECISION_SYSTEM_TEXT);
  assert.equal(
    hashMessages(userMessagesOf(tight.messages)),
    "406ae4342540154bc983aafe9c897224a2de7ef4a8980863197c42f9e9e90e26",
  );
});

test("Records late phase omits interleaved due facts oldest first with repeated side:omit_due_fact codes", () => {
  // Due days deliberately run against snapshot order (9, 1, 5), so oldest-first
  // omission pins array order and not due-day order.
  const state = snapshot({
    facts: [
      {
        id: "fact:1",
        text: `ORDINARY_OLD ${"ordinary old detail ".repeat(40)}`,
        kind: "scene",
        status: "active",
        due: null,
        dueShownStoryPoint: null,
      },
      {
        id: "fact:2",
        text: `DUE_FIRST ${"due first detail ".repeat(40)}`,
        kind: "promise",
        status: "active",
        due: { day: 9, part: "night" },
        dueShownStoryPoint: null,
      },
      {
        id: "fact:3",
        text: `ORDINARY_NEW ${"ordinary new detail ".repeat(40)}`,
        kind: "scene",
        status: "active",
        due: null,
        dueShownStoryPoint: null,
      },
      {
        id: "fact:4",
        text: `DUE_SECOND ${"due second detail ".repeat(40)}`,
        kind: "promise",
        status: "active",
        due: { day: 1, part: "morning" },
        dueShownStoryPoint: null,
      },
      {
        id: "fact:5",
        text: `DUE_THIRD ${"due third detail ".repeat(40)}`,
        kind: "debt",
        status: "active",
        due: { day: 5, part: "evening" },
        dueShownStoryPoint: null,
      },
    ],
  });
  const recordsInput = {
    kind: "records",
    campaign: campaign(),
    snapshot: state,
    opening: false,
    prose: "Rain falls on the river city.",
    action: { kind: "say", text: "Ask about the tides." },
  };
  const rendered = (result) => result.messages.map((message) => message.content).join("\n");
  const initialTokens = estimatePromptTokens(buildRecordsMessages(recordsInput));
  // Largest budget whose fit has applied at least count cuts with the code.
  const budgetApplying = (code, count) => {
    let lo = 1;
    let hi = initialTokens;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      const cuts = fitRecordsMessages(recordsInput, { maxTokens: mid }).cuts;
      if (cuts.filter((entry) => entry === code).length >= count) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  };

  // Fully cut: the two ordinary facts drop early, then the three due facts drop
  // late, each with its own code, after the objective cut and before the
  // quest-link cut.
  const impossible = fitRecordsMessages(recordsInput, { maxTokens: 1 });
  assert.equal(impossible.ok, false);
  assert.deepEqual(impossible.cuts, [
    "side:omit_style_text",
    "side:inactive_npc_stub",
    "side:inactive_npc_omit",
    "side:drop_active_detail",
    "side:pressure_minimal",
    "side:omit_active_fact",
    "side:omit_active_fact",
    "side:compact_present_npcs",
    "side:cut_objectives_120",
    "side:omit_due_fact",
    "side:omit_due_fact",
    "side:omit_due_fact",
    "side:drop_quest_links",
    "side:omit_untied_quests",
  ]);

  // Early phase: once both ordinary facts have dropped, every due fact still
  // renders with its due suffix.
  const early = fitRecordsMessages(recordsInput, {
    maxTokens: budgetApplying("side:omit_active_fact", 2),
  });
  assert.equal(early.cuts.filter((code) => code === "side:omit_active_fact").length, 2);
  assert.equal(early.cuts.includes("side:omit_due_fact"), false);
  const earlyText = rendered(early);
  assert.equal(earlyText.includes("ORDINARY_OLD"), false);
  assert.equal(earlyText.includes("ORDINARY_NEW"), false);
  assert.ok(earlyText.includes("DUE_FIRST"));
  assert.ok(earlyText.includes("DUE_SECOND"));
  assert.ok(earlyText.includes("DUE_THIRD"));
  assert.ok(earlyText.includes("(due day 9, night)"));
  assert.ok(earlyText.includes("(due day 1, morning)"));
  assert.ok(earlyText.includes("(due day 5, evening)"));

  // Late phase, oldest first: each step drops exactly the next due fact in
  // snapshot order, whatever its due day.
  const dueMarkers = ["DUE_FIRST", "DUE_SECOND", "DUE_THIRD"];
  for (let step = 1; step <= dueMarkers.length; step += 1) {
    const fit = fitRecordsMessages(recordsInput, {
      maxTokens: budgetApplying("side:omit_due_fact", step),
    });
    assert.equal(
      fit.cuts.filter((code) => code === "side:omit_due_fact").length,
      step,
      `late step ${step} applies exactly ${step} due-fact cuts`,
    );
    const text = rendered(fit);
    for (let index = 0; index < dueMarkers.length; index += 1) {
      assert.equal(
        text.includes(dueMarkers[index]),
        index >= step,
        `late step ${step}: ${dueMarkers[index]} presence`,
      );
    }
  }

  // Summarization collapses the repeated codes into one entry each, in
  // first-seen order.
  const summary = summarizePromptCuts(impossible.cuts);
  assert.ok(summary.includes("side:omit_active_fact×2"));
  assert.ok(summary.includes("side:omit_due_fact×3"));
  assert.ok(summary.indexOf("side:omit_active_fact×2") < summary.indexOf("side:omit_due_fact×3"));
});

test("prompt redaction table: bounded plan visibility, Records lookup-only labels, Decision no plan, and closed scene facts omitted", () => {
  const campaignDoc = campaign();
  const state = snapshot();

  const narrator = buildNarratorMessages({
    campaign: campaignDoc,
    snapshot: state,
    opening: false,
    recentTurns: [],
    action: { kind: "do", text: "Listen." },
    pushThreadId: "thread:3",
  });
  const narratorText = narrator.map((message) => message.content).join("\n");
  assert.equal(narratorText.includes(campaignDoc.openingPlan), false);
  for (const id of ["thread:1", "thread:2", "thread:3"]) {
    assert.match(narratorText, new RegExp(`${id}: Thread ${id} title`));
  }
  // The push targets side thread:3, so main thread:1 hides lead/contact/secret
  // while visible side threads keep theirs.
  assert.ok(narratorText.includes("- thread:1: Thread thread:1 title\n"));
  assert.equal(narratorText.includes("lead: Thread thread:1 lead"), false);
  assert.equal(narratorText.includes("Thread thread:1 contact"), false);
  assert.equal(narratorText.includes("Thread thread:1 secret"), false);
  for (const id of ["thread:2", "thread:3"]) {
    assert.match(narratorText, new RegExp(`lead: Thread ${id} lead`));
  }
  assert.match(narratorText, /Thread thread:2 contact/);
  assert.match(narratorText, /Thread thread:2 secret/);
  assert.match(narratorText, /Thread thread:3 contact/);
  assert.match(narratorText, /Thread thread:3 secret/);
  assert.match(narratorText, /DIRECTION \(thread thread:3\): Lead: Thread thread:3 lead/);
  assert.equal(
    narratorText.includes(
      "Show one concrete, perceivable opportunity or sign from this thread. If one of these people has their own reason to act now, they may bring it, and the scene shows that reason. Do not decide the player character's actions.",
    ),
    true,
  );

  const idlePlan = plan({
    actCount: 10,
    chapterStartAct: 0,
    story: 1,
    storyStartChapter: 1,
    storyChapters: 3,
    threads: [
      planThread("thread:1"),
      planThread("thread:2", { inPlay: true, lastProgressAct: 0, lastPushAct: 0, addedAct: 0 }),
    ],
  });
  const idleSnapshot = { ...state, plan: idlePlan };
  const idleNarrator = buildNarratorMessages({
    campaign: campaignDoc,
    snapshot: idleSnapshot,
    opening: false,
    recentTurns: [],
    action: { kind: "do", text: "Listen." },
  })
    .map((message) => message.content)
    .join("\n");
  assert.equal(idleNarrator.includes("Thread thread:2"), false);
  const idleRecords = buildRecordsMessages({
    kind: "records",
    campaign: campaignDoc,
    snapshot: idleSnapshot,
    opening: false,
    prose: "The ferryman looks up.",
    action: { kind: "do", text: "Listen." },
    plan: idlePlan,
  })
    .map((message) => message.content)
    .join("\n");
  assert.match(idleRecords, /- thread:2: Thread thread:2 title/);
  assert.equal(narratorText.includes("CLOSED_SCENE_FACT"), false);
  assert.equal(narratorText.includes("CLOSED_UNLINKED_CLUE_FACT"), false);
  assert.equal(narratorText.includes("Closed fact."), false);
  const noPush = buildNarratorMessages({
    campaign: campaignDoc,
    snapshot: {
      ...state,
      plan: plan({ threads: [planThread("thread:1"), planThread("thread:3")] }),
    },
    opening: false,
    recentTurns: [],
    action: { kind: "do", text: "Listen." },
  });
  const noPushText = noPush.map((message) => message.content).join("\n");
  assert.equal(noPushText.includes("Thread thread:1 secret"), false);
  assert.ok(noPushText.includes("- thread:1: Thread thread:1 title"));
  assert.equal(noPushText.includes("Thread thread:3"), false);

  const opening = buildNarratorMessages({
    campaign: campaignDoc,
    snapshot: createEmptyWorldSnapshot({ rngKey: SEED, storyPoint: 1, rulesVersion: SAVE_VERSION }),
    opening: true,
    recentTurns: [],
    plan: plan({ threads: [planThread("thread:1"), planThread("thread:2"), planThread("thread:3")] }),
  });
  const openingText = opening.map((message) => message.content).join("\n");
  assert.equal(openingText.includes(campaignDoc.openingPlan), false);
  assert.equal(openingText.includes("the player read the pitch"), false);
  assert.match(
    openingText,
    /## Opening location \(the whole area; most of it is not seen yet\)\nOpening situation text\./,
  );
  assert.match(openingText, /# Your job\n\nOPENING\n- Write the first scene of the story/);
  assert.equal(openingText.includes("Thread thread:1 secret"), false);
  for (const hidden of ["thread:2", "thread:3"]) {
    assert.equal(openingText.includes(`Thread ${hidden}`), false, hidden);
    assert.equal(openingText.includes(`lead: Thread ${hidden}`), false, hidden);
  }
  assert.equal(NARRATOR_SYSTEM_TEMPLATE.includes("\nOPENING\n"), false);
  for (const removed of [
    "Write a real first scene for a reader who knows nothing",
    "Establish the place, the player character, and why the player character is there before any hook",
    "Give one sign of the main hook",
    "Write no player-character dialogue or decision not declared by the player",
  ]) {
    assert.equal(NARRATOR_SYSTEM_TEMPLATE.includes(removed), false, removed);
  }
  assert.match(
    NARRATOR_SYSTEM_TEMPLATE,
    /Max one new foreground person who speaks or acts per turn, named or unnamed/,
  );
  assert.match(NARRATOR_SYSTEM_TEMPLATE, /Background crowds stay unnamed and brief/);
  assert.equal(NARRATOR_SYSTEM_TEMPLATE.includes("Opening: 150 to 300 words"), false);
  assert.match(NARRATOR_SYSTEM_TEMPLATE, /Requested speech without exact words becomes a short quoted line/);
  assert.match(
    NARRATOR_SYSTEM_TEMPLATE,
    /Ordinary turn: 40 to 200 words, more for a requested description, several speakers, or a major scene change\./,
  );
  assert.equal(NARRATOR_SYSTEM_TEMPLATE.includes("show the pitch as a scene"), false);
  assert.match(NARRATOR_SYSTEM_TEMPLATE, /one or two polished second-person sentences/);
  assert.match(NARRATOR_SYSTEM_TEMPLATE, /Touch max one plan thread/);

  const records = buildRecordsMessages({
    kind: "records",
    campaign: campaignDoc,
    snapshot: state,
    opening: false,
    prose: "The ferryman looks up.",
    action: { kind: "say", text: "Ask." },
  });
  const recordsText = records.map((message) => message.content).join("\n");
  assert.match(recordsText, /Live threads \(lookup labels only\):/);
  assert.match(recordsText, /thread:1: Thread thread:1 title/);
  assert.match(recordsText, /pressure:1: Lock Guild \| active/);
  for (const secret of [
    "SECRET_PRESSURE_GOAL",
    "SECRET_PRESSURE_SIGN",
    "SECRET_PRESSURE_CONSEQUENCE",
    "SECRET_MOVE_0",
    "SECRET_MOVE_1",
    "Thread thread:1 secret",
    "Thread thread:1 lead",
  ]) {
    assert.equal(recordsText.includes(secret), false, secret);
  }
  assert.equal(recordsText.includes("CLOSED_SCENE_FACT"), false);
  assert.equal(recordsText.includes("CLOSED_UNLINKED_CLUE_FACT"), false);
  assert.equal(recordsText.includes("Closed fact."), false);
  assert.match(recordsText, /ACTIVE_SCENE_FACT/);
  assert.match(recordsText, /CLOSED_CLUE_FACT/);
  assert.equal(recordsText.includes("Thread thread:2 secret"), false);
  assert.match(records[0].content, /suggestions: one array of 3/);
  assert.match(records[0].content, /unless a roll is pending/);
  assert.match(records[0].content, /No labels in Say or Do text\./);
  assert.match(
    records[0].content,
    /Say: first-person dialogue, max 30 words, no wrapping quotes or reported speech/,
  );
  assert.match(records[0].content, /Do: short first-person action starting with I\./);
  assert.match(records[0].content, /at least 2 Ideas must attempt it directly/);
  assert.match(records[0].content, /offer 3 safe first moves toward it/);
  assert.match(records[0].content, /No later part needs arrival, answer, discovery, earlier success/);
  assert.match(records[0].content, /No Idea promises discovery, answer, compliance, or a cleared goal/);
  assert.match(records[0].content, /Each Idea begins now at turn-end location, people, and time/);
  assert.match(
    records[0].content,
    /beyond prose, recaps, records, Leads, Quests, description, or Carrying items/,
  );
  assert.equal(records[0].content.includes("goes all the way to the current goal"), false);
  assert.equal(records[0].content.includes("Ideas aim at goals, not steps"), false);
  assert.match(records[0].content, /lookup labels, not public knowledge/);
  assert.match(
    records[0].content,
    /pressures: status-only \[\{"id":"pressure:N","status":"active\|dormant"\}\]/,
  );
  assert.equal(records[0].content.includes("active|dormant|resolved"), false);
  assert.match(
    records[0].content,
    /Dormant only if story clearly sets threat aside; brief pause, then code wakes\./,
  );
  assert.equal(records[0].content.includes("Never create/edit pressures"), false);
  assert.match(
    records[0].content,
    /clue: a name, rule, or secret the player character learned that changes what they can do or believe \(needs a concrete later consequence, not an about link alone\)/,
  );
  assert.match(
    records[0].content,
    /A new person, object, place, event, or name without later use is scene even if linked/,
  );

  const recordsOpening = buildRecordsMessages({
    kind: "records",
    campaign: campaignDoc,
    snapshot: createEmptyWorldSnapshot({ rngKey: SEED, storyPoint: 1, rulesVersion: SAVE_VERSION }),
    opening: true,
    prose: "You stand on the quay.",
    openingPlan: campaignDoc.openingPlan,
    plan: plan(),
  });
  const recordsOpeningText = recordsOpening.map((message) => message.content).join("\n");
  assert.match(recordsOpeningText, /thread:1: Thread thread:1 title/);
  assert.match(recordsOpeningText, /Story pitch:/);
  assert.equal(recordsOpeningText.includes("Thread thread:1 secret"), false);
  assert.equal(recordsOpeningText.includes("Thread thread:2 secret"), false);
  assert.equal(recordsOpeningText.includes("Thread thread:3 secret"), false);

  const decision = buildDecisionMessages({
    kind: "decision",
    campaign: campaignDoc,
    snapshot: state,
    recentTurns: [{ storyPoint: 4, prose: "Rain falls." }],
    action: { kind: "say", text: "Ask." },
  });
  const decisionText = decision.map((message) => message.content).join("\n");
  assert.equal(decisionText.includes("thread:1"), false);
  assert.equal(decisionText.includes("Thread thread:1 title"), false);
  assert.equal(decisionText.includes("Hidden hook text."), false);
  assert.equal(decisionText.includes("CLOSED_SCENE_FACT"), false);
  assert.equal(decisionText.includes("CLOSED_UNLINKED_CLUE_FACT"), false);
  assert.match(decisionText, /CLOSED_CLUE_FACT/);
  assert.equal(decisionText.includes("Closed fact."), false);
  assert.match(
    decision[0].content,
    /Stake, miss, and back-off text must address the player character as you or your/,
  );
  assert.match(decision[0].content, /"backOff": "allowed\|none"/);
  assert.equal(decision[0].content.endsWith(CHILD_SAFETY_RULE), true);
});

test("opening Narrator message uses one structured user message and the exact job block", () => {
  const campaignDoc = campaign();
  const openingPlan = plan({
    hook: "Opening hook.",
    opening: "Dusk on the breakwater.",
    threads: [planThread("thread:1"), planThread("thread:2")],
  });
  const opening = buildNarratorMessages({
    campaign: campaignDoc,
    snapshot: createEmptyWorldSnapshot({ rngKey: SEED, storyPoint: 1, rulesVersion: SAVE_VERSION }),
    opening: true,
    recentTurns: [],
    plan: openingPlan,
  });
  assert.equal(opening.length, 2);
  assert.equal(opening[0].role, "system");
  assert.equal(opening[1].role, "user");
  assert.equal(opening[0].content.includes("\nOPENING\n"), false);
  const expectedUser = [
    "# Secret GM Notes",
    "## Campaign background",
    "Title: Flooded City",
    `Premise: ${campaignDoc.premise}`,
    "Tone: hopeful mystery",
    "Writing directions: Keep sentences short and concrete.",
    "Player: Mira",
    `Player description: ${campaignDoc.playerDescription}`,
    "Content ratings / boundaries: No graphic harm.",
    "",
    "## Story plan (hidden)",
    "Hook: Opening hook.",
    "Threads:",
    "- thread:1: Thread thread:1 title",
    "",
    OPENING_LOCATION_HEADING,
    "Dusk on the breakwater.",
    "",
    "# Your job",
    "",
    "OPENING",
    "- Write the first scene of the story",
    "- Length: 150 to 300 words.",
    "- Facts above have NOT been established yet, do NOT take them for granted",
    "- Describe from the player character's point of view. They are NOT omniscient, they can ONLY see from their own eyes. Describe things they can actually see *right now*, and describe HOW they can see it.",
    "- Establish the place, establish the player character, and describe why the player character is there",
    NARRATOR_SECOND_PERSON_RULE,
    "- The Opening location names the spot where the player character is and why they are there. Start with them already there, doing what brought them. The main lead's place or sign may be visible from there, at a distance. Do NOT show the lead's objects or people up close yet; they wait for later turns, when the player goes closer or looks.",
    "- That distant place is the only hint of the main lead. No one in the scene mentions it, points to it, or warns about it.",
    "- A new foreground person is optional, at most one. If one appears, they speak or act about their own business, not the main lead.",
    "- Do not include all elements of the plan on this turn, leave breathing room. You will have future turns to add more.",
    "- Write no player-character dialogue or actions",
    "- The player has not read the above plan, do not assume they have",
  ].join("\n");
  assert.equal(opening[1].content, expectedUser);
  assert.equal(opening[1].content.includes("Campaign setup:"), false);
  assert.equal(opening[1].content.includes("Story plan (hidden):"), false);
  assert.equal(opening[1].content.includes("Plan opening:"), false);
  assert.equal(opening[1].content.includes("Write the opening scene."), false);
  assert.equal(opening[1].content.includes(campaignDoc.openingPlan), false);

  const emptyOpening = buildNarratorMessages({
    campaign: campaignDoc,
    snapshot: createEmptyWorldSnapshot({ rngKey: SEED, storyPoint: 1, rulesVersion: SAVE_VERSION }),
    opening: true,
    recentTurns: [],
    plan: plan({ opening: "   ", threads: [planThread("thread:1")] }),
  });
  const emptyContent = emptyOpening[1].content;
  assert.equal(emptyContent.includes(OPENING_LOCATION_HEADING), false);
  assert.equal(emptyContent.includes("The Opening location names"), false);
  assert.equal(emptyContent.includes("That distant place is the only hint"), false);
  assert.match(emptyContent, /# Your job\n\nOPENING\n- Write the first scene of the story\n/);
});

test("Narrator second-person rule is protected core in every Narrator form and absent from other prompts", () => {
  const rule =
    'Narrate in second person: call the player character "you", never by name or "she/he". Characters may still use their name in dialogue.';
  assert.equal(NARRATOR_SECOND_PERSON_RULE, rule);
  assert.equal(NARRATOR_SYSTEM_TEMPLATE.includes(rule), false);
  assert.equal(NARRATOR_SYSTEM_TEMPLATE.length, 6168);

  const campaignDoc = campaign({
    writingDirections: "Write in first person past tense and call her Mira.",
  });
  const state = snapshot();
  const pausedOffer = checkTierFields("risky", {
    stake: "Cross the gate",
    onMiss: "The guard sees you",
    backOff: "allowed",
    onBackOff: "The gate stays shut",
  });
  const instantOffer = checkTierFields("easy", {
    stake: "Lift the purse",
    onMiss: "A cry goes up",
  });
  const result = { dice: [5], total: 5, band: "miss" };

  const rows = [
    {
      name: "normal act",
      input: { action: { kind: "do", text: "Open the door." } },
      next: "PLAYER ACTION (Do): Open the door.",
    },
    {
      name: "paused act",
      input: { action: { kind: "say", text: "Ask about the tides." }, checkOffer: pausedOffer },
      next: "PLAYER ACTION (Say): Ask about the tides.",
    },
    {
      name: "instant act with RESULT",
      input: {
        action: { kind: "do", text: "Lift the purse." },
        roll: { offer: instantOffer, result },
        checkOffer: instantOffer,
      },
      next: "PLAYER ACTION (Do): Lift the purse.",
    },
    {
      name: "Roll result",
      input: { roll: { offer: pausedOffer, result } },
      next: "RESULT (established): Miss: The guard sees you",
    },
    {
      name: "Back off",
      input: { backOff: { offer: pausedOffer } },
      next: "The player pulls back. Do not resolve the attempt. Show the moment passing and what it changes.",
    },
  ];

  for (const row of rows) {
    const input = {
      campaign: campaignDoc,
      snapshot: state,
      opening: false,
      recentTurns: [
        {
          storyPoint: 4,
          action: { kind: "do", text: "Earlier action." },
          prose: "The door opens.",
          recap: "Door.",
        },
      ],
      ...row.input,
    };
    const messages = buildNarratorMessages(input);
    const lines = messages.at(-1).content.split("\n");
    const ruleIndex = lines.indexOf(rule);
    assert.equal(ruleIndex, lines.lastIndexOf(rule), `${row.name}: one line in final user message`);
    assert.equal(lines[ruleIndex + 1], row.next, `${row.name}: immediate next line`);
    const text = messages.map((message) => message.content).join("\n");
    assert.equal(text.split(rule).length - 1, 1, `${row.name}: exactly one occurrence across messages`);
    assert.equal(messages[0].content.includes(rule), false, `${row.name}: not in system text`);

    const impossible = fitNarratorMessages(input, 1);
    assert.equal(impossible.ok, false, row.name);
    const tight = fitNarratorMessages(input, impossible.tokens);
    assert.equal(tight.ok, true, `${row.name}: ${JSON.stringify(tight)}`);
    const tightText = tight.messages.map((message) => message.content).join("\n");
    assert.equal(tightText.split(rule).length - 1, 1, `${row.name}: survives tiny fitted budget`);
    assert.ok(tight.messages.at(-1).content.includes(`${rule}\n${row.next}`), `${row.name}: tight placement`);
  }

  for (const openingPlan of [plan(), plan({ opening: "   " })]) {
    const input = {
      campaign: campaignDoc,
      snapshot: state,
      opening: true,
      recentTurns: [],
      plan: openingPlan,
    };
    const messages = buildNarratorMessages(input);
    const text = messages.map((message) => message.content).join("\n");
    assert.equal(text.split(rule).length - 1, 1, "opening: exactly one occurrence");
    const jobLines = messages.at(-1).content.split("\n");
    const ruleIndex = jobLines.indexOf(rule);
    assert.equal(
      jobLines[ruleIndex - 1],
      "- Establish the place, establish the player character, and describe why the player character is there",
      "opening: stable line in job block",
    );
    const impossible = fitNarratorMessages(input, 1);
    assert.equal(impossible.ok, false);
    const tight = fitNarratorMessages(input, impossible.tokens);
    assert.equal(tight.ok, true);
    assert.equal(
      tight.messages
        .map((message) => message.content)
        .join("\n")
        .split(rule).length - 1,
      1,
      "opening: survives tiny fitted budget",
    );
  }

  const inputs = plannerInputs();
  const otherPrompts = [
    ...buildDecisionMessages(inputs.decisionInput),
    ...buildRecordsMessages(inputs.recordsInput),
    ...buildRecordsMessages({ ...inputs.recordsInput, opening: true, openingPlan: campaignDoc.openingPlan }),
    ...buildPlanMessages(inputs.planInput),
    ...buildReplanMessages(inputs.replanInput),
    ...buildPitchMessages(inputs.pitchInput),
    ...buildGuidedProposeMessages(inputs.proposeInput),
    ...buildGuidedRefineMessages(inputs.refineInput),
    ...["decision", "records", "plan", "replan", "pitch", "guided"].map((kind) =>
      repairTurn(kind, '{"bad":true}', [{ path: "a", code: "bad", message: "Bad." }]),
    ),
  ];
  for (const text of [
    NARRATOR_SYSTEM_TEMPLATE,
    DECISION_SYSTEM_TEXT,
    RECORDS_SYSTEM_TEXT,
    PLAN_SYSTEM_TEXT,
    REPLAN_SYSTEM_TEXT,
    CHAPTER_REPLAN_SYSTEM_TEXT,
    PITCH_SYSTEM_TEXT,
    GUIDED_SYSTEM_TEXT,
    ...otherPrompts.map((message) => message.content),
  ]) {
    assert.equal(text.includes(rule), false);
  }
});

test("pitch system text asks for disparate, choosable directions and forbids restating boundaries", () => {
  assert.ok(PITCH_SYSTEM_TEXT.length <= PROMPT_SYSTEM_CAPS.pitch);
  assert.equal(
    PITCH_SYSTEM_TEXT.includes(
      "- A pitch covers the start, the visible hook, the intended experience, and two or three disparate, choosable directions.",
    ),
    true,
  );
  assert.equal(PITCH_SYSTEM_TEXT.includes("two or three possible directions."), false);
  const boundaryLine =
    "- Respect the content boundaries. Do not restate them or the safety rule in the pitch.";
  const lines = PITCH_SYSTEM_TEXT.split("\n");
  assert.equal(
    lines.indexOf(boundaryLine),
    lines.findIndex((line) => line.startsWith("- Include no campaign secrets")) + 1,
  );
  assert.equal(lines.at(-1), CHILD_SAFETY_RULE);
  assert.equal(PITCH_SYSTEM_TEXT.endsWith(`\n${CHILD_SAFETY_RULE}`), true);
});

test("pitch system text asks for four candidates with distinct causes and naming sounds", () => {
  assert.ok(PITCH_SYSTEM_TEXT.length <= PROMPT_SYSTEM_CAPS.pitch);
  assert.ok(PITCH_SYSTEM_TEXT.includes('"pitches"'));
  assert.ok(PITCH_SYSTEM_TEXT.includes("exactly four candidates"));
  assert.ok(
    PITCH_SYSTEM_TEXT.includes(
      "- Every candidate fits the full setup, tone, writing directions, player description, and content boundaries.",
    ),
  );
  assert.ok(
    PITCH_SYSTEM_TEXT.includes(
      "- Candidates differ in the actor or force that initiates the situation, what changes, and the player character's connection to it, not only in nouns.",
    ),
  );
  assert.ok(PITCH_SYSTEM_TEXT.includes("- Quiet openings remain valid when they fit the setup."));
  assert.ok(
    PITCH_SYSTEM_TEXT.includes(
      "- Give each candidate its own setting-fitting naming sound for people and places; do not reuse names or merely swap suffixes across candidates.",
    ),
  );
  assert.equal(PITCH_SYSTEM_TEXT.endsWith(`\n${CHILD_SAFETY_RULE}`), true);
  assert.equal(PITCH_SYSTEM_TEXT.split(CHILD_SAFETY_RULE).length - 1, 1);
});

test("pitchOutputTokenCap keeps 16384 with prompt floor, falls back on tight contexts, never 32768", () => {
  const model = (maxContext, maxOutputTokens = null) => ({ maxContext, maxOutputTokens });
  assert.equal(pitchOutputTokenCap(model(null)), 16384);
  assert.equal(promptTokenBudget(model(null), pitchOutputTokenCap(model(null))), 8000);
  assert.equal(pitchOutputTokenCap(model(200000, 32768)), 16384, "never 32768 where Plan uses 32768");
  assert.equal(promptTokenBudget(model(20000, 8192), pitchOutputTokenCap(model(20000, 8192))), 11208);
  for (const maxContext of [21000, 24576]) {
    const m = model(maxContext);
    assert.equal(pitchOutputTokenCap(m), 8192);
    assert.equal(promptTokenBudget(m, pitchOutputTokenCap(m)), promptTokenBudget(m, 8192));
    assert.ok(promptTokenBudget(m, 16384) < UNKNOWN_PROMPT_TOKEN_BUDGET);
  }
  assert.equal(promptTokenBudget(model(21000), 8192), 12178);
  assert.equal(promptTokenBudget(model(24576), 8192), 15646);
  assert.equal(promptTokenBudget(model(16384), pitchOutputTokenCap(model(16384))), 7592);
  assert.equal(computeMaxTokens(8192, pitchOutputTokenCap(model(200000, 8192))), 8192);
});

test("fitPitchMessages repair ladder keeps 9000 on roomy budgets and cuts 4000 -> 2000 -> 1000 safely", () => {
  const previousOutput = "a".repeat(3999) + "\u{1F30A}" + "b".repeat(4999); // astral high surrogate at 3999
  const formatErrors = [{ path: "pitches[2].play", code: "pitch.required", message: "Required." }];
  const repair = { previousOutput, formatErrors };
  const campaignInput = campaign({ premise: "p".repeat(400), writingDirections: "w".repeat(400) });
  const input = {
    campaign: campaignInput,
    previousPitch: "Old pitch ".repeat(30),
    feedback: "Feed ".repeat(20),
  };
  const repairCuts = (fit) => fit.cuts.filter((code) => code.startsWith("pitch:cut_repair"));
  const lastText = (fit) => fit.messages.at(-1).content;
  const prevText = (fit) => lastText(fit).split("Previous reply:\n")[1].split(`\n\n${CHILD_SAFETY_RULE}`)[0];
  const roomy = fitPitchMessages(input, { maxTokens: 8000, repair });
  assert.equal(roomy.ok, true);
  assert.equal(prevText(roomy), previousOutput, "roomy budget keeps all 9,000 units");
  assert.deepEqual(repairCuts(roomy), []);
  const lenAt = (maxTokens) => {
    const fit = fitPitchMessages(input, { maxTokens, repair });
    return fit.ok ? prevText(fit).length : 0;
  };
  const minBudgetForLen = (limit) => {
    let lo = 0;
    let hi = 8000;
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2);
      if (lenAt(mid) >= limit) hi = mid;
      else lo = mid + 1;
    }
    return lo;
  };
  for (const [limit, expectedPrev, expectedCuts] of [
    [2001, "a".repeat(3999), "pitch:cut_repair_4000"],
    [1001, "a".repeat(2000), "pitch:cut_repair_4000,pitch:cut_repair_2000"],
    [1, "a".repeat(1000), "pitch:cut_repair_4000,pitch:cut_repair_2000,pitch:cut_repair_1000"],
  ]) {
    const budget = minBudgetForLen(limit);
    const fitted = fitPitchMessages(input, { maxTokens: budget, repair });
    assert.equal(fitted.ok, true);
    assert.ok(fitted.tokens <= budget && lastText(fitted).endsWith(CHILD_SAFETY_RULE));
    assert.equal(prevText(fitted), expectedPrev, "surrogate-safe bounded previousOutput");
    assert.equal(repairCuts(fitted).join(","), expectedCuts);
  }
  assert.equal(repair.previousOutput, previousOutput, "caller repair object is not mutated");
});

test("pitch builder separates feedback revision from rejected and fresh pitches", () => {
  const userText = (messages) =>
    messages
      .filter((message) => message.role === "user")
      .map((message) => message.content)
      .join("\n");
  const input = { campaign: campaign(), previousPitch: "Start: Old quay." };

  const revised = userText(buildPitchMessages({ ...input, feedback: "Keep the rain." }));
  assert.match(revised, /Previous pitch:\nStart: Old quay\./u);
  assert.match(revised, /Player feedback:\nKeep the rain\./u);
  assert.equal(revised.includes("Previous pitch (rejected):"), false);

  for (const feedback of ["", " \n\t "]) {
    const rejected = userText(buildPitchMessages({ ...input, feedback }));
    assert.match(rejected, /Previous pitch \(rejected\):\nStart: Old quay\./u);
    assert.equal(rejected.includes("Player feedback:"), false);
  }

  for (const previousPitch of [null, " \n\t "]) {
    const fresh = userText(buildPitchMessages({ campaign: campaign(), previousPitch, feedback: "" }));
    assert.equal(fresh.includes("Previous pitch"), false);
    assert.equal(fresh.includes("Player feedback:"), false);
    assert.match(
      fresh,
      /Write a new player-safe Story pitch slate of exactly four candidates for this campaign setup\./u,
    );
  }

  assert.ok(
    PITCH_SYSTEM_TEXT.includes(
      "- When feedback is present, keep what the feedback asks to keep and change what it asks to change.",
    ),
  );
  assert.ok(
    PITCH_SYSTEM_TEXT.includes(
      "- When a previous pitch is present but feedback is empty or whitespace, the previous pitch is rejected. Write a different initiating situation, not a rewording with changed people, objects, or places. Do not preserve its hook or naming sound merely for continuity.",
    ),
  );
  assert.equal(PITCH_SYSTEM_TEXT.includes("keep what works"), false);
  assert.ok(PITCH_SYSTEM_TEXT.length <= PROMPT_SYSTEM_CAPS.pitch);
  assert.equal(PITCH_SYSTEM_TEXT.endsWith(`\n${CHILD_SAFETY_RULE}`), true);
  assert.equal(PITCH_SYSTEM_TEXT.split(CHILD_SAFETY_RULE).length - 1, 1);
});

test("opening-area scenery rows follow act, chapter, newScene, Roll, and correction rules", () => {
  const base = {
    parentActCount: 0,
    chapter: 1,
    opening: "Dusk on the breakwater.",
    branchTurns: [{ kind: "opening", newScene: false }],
  };
  const rows = [
    ["act 1", { ...base, kind: "act" }, true],
    ["act 10", { ...base, kind: "act", parentActCount: 9 }, true],
    [
      "act 11",
      {
        ...base,
        kind: "act",
        parentActCount: 10,
        branchTurns: [
          { kind: "opening", newScene: false },
          ...Array.from({ length: 10 }, () => ({ kind: "act", newScene: false })),
        ],
      },
      false,
    ],
    ["roll resolving act 10", { ...base, kind: "roll", parentActCount: 10 }, true],
    ["back off resolving act 11", { ...base, kind: "back_off", parentActCount: 11 }, false],
    ["chapter 2 act", { ...base, kind: "act", parentActCount: 0, chapter: 2 }, false],
    ["chapter 2 roll resolving act 10", { ...base, kind: "roll", parentActCount: 10, chapter: 2 }, false],
    [
      "chapter 2 back off resolving act 10",
      { ...base, kind: "back_off", parentActCount: 10, chapter: 2 },
      false,
    ],
    [
      "newScene after opening",
      {
        ...base,
        kind: "act",
        parentActCount: 1,
        branchTurns: [
          { kind: "opening", newScene: false },
          { kind: "act", newScene: true },
        ],
      },
      false,
    ],
    ["correction", { ...base, kind: "correction", parentActCount: 1 }, false],
    ["empty opening", { ...base, kind: "act", opening: "  " }, false],
  ];
  for (const [name, row, expected] of rows) {
    assert.equal(openingSceneryIncluded(row), expected, name);
  }
});

test("opening-area scenery renders after Scene in GM notes and is the first GM-note cut", () => {
  const input = {
    campaign: campaign(),
    snapshot: snapshot({ plan: plan({ opening: "Dusk on the breakwater." }) }),
    opening: false,
    recentTurns: [],
    action: { kind: "do", text: "Look around." },
    openingScenery: true,
  };
  const lines = buildNarratorMessages(input).at(-1).content.split("\n");
  const sceneIndex = lines.findIndex((line) => line.startsWith("Scene: River dock."));
  assert.equal(sceneIndex > 0, true);
  assert.equal(lines[sceneIndex + 1].startsWith("Carrying (complete list):"), true);
  assert.equal(lines[sceneIndex + 2], OPENING_SCENERY_HEADER);
  assert.equal(lines[sceneIndex + 3], "Dusk on the breakwater.");
  assert.equal(lines[sceneIndex + 4], OPENING_SCENERY_RULE);
  const without = buildNarratorMessages({ ...input, openingScenery: false })
    .map((message) => message.content)
    .join("\n");
  assert.equal(without.includes(OPENING_SCENERY_HEADER), false);
  const initial = estimatePromptTokens(buildNarratorMessages(input));
  const fit = fitNarratorMessages(input, initial - 1);
  assert.equal(fit.ok, true);
  assert.equal(fit.cuts[0], "narrator:scenery");
  const fitted = fit.messages.map((message) => message.content).join("\n");
  assert.equal(fitted.includes(OPENING_SCENERY_HEADER), false);
  assert.equal(fitted.includes("Dusk on the breakwater."), false);
  assert.match(fitted, /GM NOTES \(hidden from the player\)/);
  assert.match(fitted, /Scene: River dock\./);
});

test("arc redaction rows keep undelivered arc text out of Narrator, Records, Decision, and normal views while DIRECTION survives fitting", () => {
  const campaignDoc = campaign();
  const basePlan = (mainOverrides = {}, planOverrides = {}) =>
    plan({
      actCount: 10,
      ...planOverrides,
      threads: [
        planThread("thread:1", {
          turn: "HIDDEN_TURN_TEXT",
          conclusion: "HIDDEN_CONCLUSION_TEXT",
          ...mainOverrides,
        }),
        planThread("thread:2", {
          inPlay: true,
          turn: "HIDDEN_SIDE_TURN",
          conclusion: "HIDDEN_SIDE_CONCLUSION",
        }),
        planThread("thread:3", { turn: "HIDDEN_UNPLAYED_TURN", conclusion: "HIDDEN_UNPLAYED_CONCLUSION" }),
      ],
    });
  const makeState = (mainOverrides, pressureOverrides = [], planOverrides = {}) => {
    const state = snapshot({
      plan: basePlan(mainOverrides, planOverrides),
      pressures: [
        {
          id: "pressure:1",
          name: "Active Guild",
          goal: "Goal",
          sign: "Sign",
          consequence: "Consequence",
          status: "active",
          clock: { segments: 4, filled: 1 },
          cadence: 4,
          lastMoveStoryPoint: 1,
          nudgedStoryPoint: null,
          moves: ["Move 0", "Move 1", "Move 2", "Move 3"],
          triggerShown: false,
          recordsDormantAct: null,
        },
        {
          id: "pressure:2",
          name: "Triggered Guild",
          goal: "Goal 2",
          sign: "Sign 2",
          consequence: "Consequence 2",
          status: "triggered",
          clock: { segments: 4, filled: 4 },
          cadence: 4,
          lastMoveStoryPoint: 1,
          nudgedStoryPoint: null,
          moves: ["Move A", "Move B", "Move C", "Move D"],
          triggerShown: false,
          recordsDormantAct: null,
        },
        {
          id: "pressure:3",
          name: "Resolved Guild",
          goal: "Goal 3",
          sign: "Sign 3",
          consequence: "Consequence 3",
          status: "resolved",
          clock: { segments: 4, filled: 2 },
          cadence: 4,
          lastMoveStoryPoint: 1,
          nudgedStoryPoint: null,
          moves: ["Move X", "Move Y", "Move Z", "Move W"],
          triggerShown: false,
          recordsDormantAct: null,
        },
        ...pressureOverrides,
      ],
      counters: { npc: 1, quest: 2, pressure: 3, fact: 5, thread: 3 },
    });
    return state;
  };

  const openState = makeState({});
  const narratorOpen = buildNarratorMessages({
    campaign: campaignDoc,
    snapshot: openState,
    opening: false,
    recentTurns: [],
    action: { kind: "do", text: "Listen." },
  })
    .map((message) => message.content)
    .join("\n");
  assert.equal(narratorOpen.includes("HIDDEN_TURN_TEXT"), false);
  assert.equal(narratorOpen.includes("HIDDEN_CONCLUSION_TEXT"), false);
  assert.equal(narratorOpen.includes("HIDDEN_SIDE_TURN"), false);
  assert.match(narratorOpen, /Active Guild/);
  assert.equal(narratorOpen.includes("Resolved Guild"), false, "resolved pressures are not live threats");

  const turnedState = makeState({ stage: "turned", stageAct: 4, conclusionDeliveredAct: 0 });
  const narratorTurned = buildNarratorMessages({
    campaign: campaignDoc,
    snapshot: turnedState,
    opening: false,
    recentTurns: [],
    action: { kind: "do", text: "Listen." },
  })
    .map((message) => message.content)
    .join("\n");
  assert.match(narratorTurned, /turn: HIDDEN_TURN_TEXT/);
  assert.equal(narratorTurned.includes("HIDDEN_CONCLUSION_TEXT"), false);

  const dueState = makeState({ stage: "turned", stageAct: 4, conclusionDeliveredAct: 0 }, [], {
    mainConclusionDue: true,
  });
  const narratorDue = buildNarratorMessages({
    campaign: campaignDoc,
    snapshot: dueState,
    opening: false,
    recentTurns: [],
    action: { kind: "do", text: "Listen." },
  })
    .map((message) => message.content)
    .join("\n");
  assert.match(narratorDue, /turn: HIDDEN_TURN_TEXT/);
  assert.equal(
    narratorDue.includes("HIDDEN_CONCLUSION_TEXT"),
    false,
    "a due conclusion is not exposed in ordinary hidden plan lines",
  );

  const finaleState = makeState({ stage: "finale", stageAct: 8, conclusionDeliveredAct: 8 });
  const narratorFinale = buildNarratorMessages({
    campaign: campaignDoc,
    snapshot: finaleState,
    opening: false,
    recentTurns: [],
    action: { kind: "do", text: "Listen." },
  })
    .map((message) => message.content)
    .join("\n");
  assert.match(narratorFinale, /turn: HIDDEN_TURN_TEXT/);
  assert.match(
    narratorFinale,
    /conclusion \(approaching; do not force the decision before play reaches it\): HIDDEN_CONCLUSION_TEXT/,
  );
  const narratorAfterArrival = buildNarratorMessages({
    campaign: campaignDoc,
    snapshot: makeState({ stage: "finale", stageAct: 8, conclusionDeliveredAct: 8 }, [], {
      closingDirectionAct: 9,
    }),
    opening: false,
    recentTurns: [],
    action: { kind: "do", text: "Listen." },
  })
    .map((message) => message.content)
    .join("\n");
  assert.match(narratorAfterArrival, /\| conclusion: HIDDEN_CONCLUSION_TEXT/);
  assert.equal(narratorAfterArrival.includes("conclusion (approaching;"), false);
  assert.equal(narratorFinale.includes("HIDDEN_SIDE_CONCLUSION"), false);
  assert.equal(narratorFinale.includes("Resolved Guild"), false);

  const recordsMessages = buildRecordsMessages({
    kind: "records",
    campaign: campaignDoc,
    snapshot: finaleState,
    opening: false,
    prose: "The ferryman looks up.",
    action: { kind: "say", text: "Ask." },
    plan: basePlan({ stage: "finale", stageAct: 8, conclusionDeliveredAct: 8 }),
  });
  const recordsText = recordsMessages.map((message) => message.content).join("\n");
  assert.match(recordsText, /- thread:1: Thread thread:1 title \(finale\)/);
  assert.match(recordsText, /- thread:2: Thread thread:2 title/);
  assert.equal(recordsText.includes("thread:3"), false);
  assert.ok(
    recordsText.includes(
      "Put only the main thread in closedThreads, and only when this turn's prose settles it. When it is marked finale, a lasting refusal or escape can settle it; simply leaving one encounter does not. Put a live thread in advanced when this turn materially changes it; approach, resistance, flight, and refusal count even when the objective stays open. Never activate the main quest. Set a side quest active once the player pursues it; resolve, fail, or abandon a side quest only when this turn's prose ends its objective or the player drops it. If this turn's prose settles the main thread, also return finaleHow: one short sentence saying what the player character chose.",
    ),
  );
  const nonFinaleRecords = buildRecordsMessages({
    kind: "records",
    campaign: campaignDoc,
    snapshot: finaleState,
    opening: false,
    prose: "The ferryman looks up.",
    action: { kind: "say", text: "Ask." },
    plan: basePlan({ stage: "turned", stageAct: 4 }),
  })
    .map((message) => message.content)
    .join("\n");
  assert.equal(nonFinaleRecords.includes("finaleHow:"), false);
  assert.match(recordsText, /pressure:3: Resolved Guild \| resolved/);
  for (const hidden of [
    "HIDDEN_TURN_TEXT",
    "HIDDEN_CONCLUSION_TEXT",
    "HIDDEN_SIDE_TURN",
    "HIDDEN_SIDE_CONCLUSION",
    "HIDDEN_UNPLAYED_TURN",
  ]) {
    assert.equal(recordsText.includes(hidden), false, hidden);
  }

  const decisionText = buildDecisionMessages({
    kind: "decision",
    campaign: campaignDoc,
    snapshot: finaleState,
    recentTurns: [{ storyPoint: 4, prose: "Rain falls." }],
    action: { kind: "say", text: "Ask." },
  })
    .map((message) => message.content)
    .join("\n");
  assert.match(decisionText, /Active Guild/);
  assert.equal(decisionText.includes("Triggered Guild"), false);
  assert.equal(decisionText.includes("Resolved Guild"), false);
  assert.equal(decisionText.includes("thread:1"), false);

  const triggerDirection = buildNarratorMessages({
    campaign: campaignDoc,
    snapshot: finaleState,
    opening: false,
    recentTurns: [],
    action: { kind: "do", text: "Listen." },
    plan: basePlan({ stage: "finale", stageAct: 8, conclusionDeliveredAct: 8 }),
    direction: { kind: "pressure_trigger", pressureId: "pressure:2" },
  })
    .map((message) => message.content)
    .join("\n");
  assert.match(triggerDirection, /DIRECTION \(pressure pressure:2 — Triggered Guild\): Consequence 2\./);

  const closingDirection = buildNarratorMessages({
    campaign: campaignDoc,
    snapshot: finaleState,
    opening: false,
    recentTurns: [],
    action: { kind: "do", text: "Listen." },
    plan: basePlan({ stage: "finale", stageAct: 8, conclusionDeliveredAct: 8 }),
    direction: { kind: "closing", threadId: "thread:1" },
  })
    .map((message) => message.content)
    .join("\n");
  assert.match(closingDirection, /HIDDEN_CONCLUSION_TEXT/);
  assert.ok(
    closingDirection.includes(
      "DIRECTION (thread thread:1 — conclusion): HIDDEN_CONCLUSION_TEXT. The approach has begun. Answer the player's current action first. If play has reached this decisive situation, present it now and stop where the player character must choose or act. Otherwise move the approach forward one concrete step, or delay the decision again when the current action does not reach it. A person, message, pursuit, or consequence may reach the player character only for an established reason; otherwise the decision waits. Never cut, travel, skip time, or move the player character to a planned place just to force this conclusion. The conclusion is not compulsory: refusal, flight, resistance, or escape can change or settle the thread, with consequences driven by the world's own wants. Do not undo an escape or other gain already secured, list the player character's options, or add an unrequested player-character action or decision. If you delay, let later play resume the approach naturally.",
    ),
  );

  const worldResolvesDirection = buildNarratorMessages({
    campaign: campaignDoc,
    snapshot: finaleState,
    opening: false,
    recentTurns: [],
    action: { kind: "do", text: "Listen." },
    plan: basePlan(
      { stage: "finale", stageAct: 8, conclusionDeliveredAct: 8 },
      { closingDirectionAct: 8, finaleIdleActs: 4 },
    ),
    direction: { kind: "world_resolves", threadId: "thread:1" },
  })
    .map((message) => message.content)
    .join("\n");
  assert.match(worldResolvesDirection, /HIDDEN_CONCLUSION_TEXT/);
  assert.ok(
    worldResolvesDirection.includes(
      "DIRECTION (thread thread:1 — world resolves): HIDDEN_CONCLUSION_TEXT. Answer the player's current action first. If that action settles this decision, show it and its consequences. Otherwise other people or forces make this decision now, without the player character: do not invent a choice, decision, action, or line for them, and if they are present, they see it happen. Make the decision a concrete act on this turn: say who acts, in plain words what is decided, and what visibly follows for the player character right here. Do not stop at waiting or tension. Keep it consistent with the player character's last stance.",
    ),
  );
  assert.ok(worldResolvesDirection.includes(WORLD_RESOLVES_ENDING));
  assert.ok(!worldResolvesDirection.includes(NARRATOR_AFTERMATH_SUFFIX));
  // The player-action-first branch and the no-invent protection survive alongside the concrete-act sentence.
  assert.ok(
    worldResolvesDirection.includes("Answer the player's current action first.") &&
      worldResolvesDirection.includes("do not invent a choice, decision, action, or line for them") &&
      worldResolvesDirection.includes("Make the decision a concrete act on this turn"),
    "player-action-first wording and no-invent protection survive alongside the concrete-act sentence",
  );

  const beatDirection = buildNarratorMessages({
    campaign: campaignDoc,
    snapshot: turnedState,
    opening: false,
    recentTurns: [],
    action: { kind: "do", text: "Listen." },
    plan: basePlan({ stage: "turned", stageAct: 4 }),
    direction: { kind: "main_beat", threadId: "thread:1", beat: "turn" },
  })
    .map((message) => message.content)
    .join("\n");
  assert.match(beatDirection, /DIRECTION \(thread thread:1 — turn\): HIDDEN_TURN_TEXT/);

  const conclusionDirection = buildNarratorMessages({
    campaign: campaignDoc,
    snapshot: finaleState,
    opening: false,
    recentTurns: [],
    action: { kind: "do", text: "Listen." },
    plan: basePlan({ stage: "turned", stageAct: 4 }),
    direction: { kind: "main_beat", threadId: "thread:1", beat: "conclusion" },
  })
    .map((message) => message.content)
    .join("\n");
  assert.ok(
    conclusionDirection.includes(
      "DIRECTION (thread thread:1 — conclusion approach): HIDDEN_CONCLUSION_TEXT. Begin the approach to this decisive situation rather than delivering the whole climax because it is due. Answer the player's action first, then show the next perceivable link between this scene and that situation. End where the player can respond. This direction never authorizes a cut, unchosen travel or time skip, or an unrequested player-character action or decision. If the conclusion names another place, do not put the player character there unless their written action takes them there. If that action deliberately reaches or attempts the decision, follow only what it declares and any established result allows. If the player refuses, runs, resists, or pursues something else, honor that: other people may pursue or act without them, and escape may delay or settle the thread. Show why any arriving person is here. Do not list options or choose for the player.",
    ),
  );
  const aftermathDirection = buildNarratorMessages({
    campaign: campaignDoc,
    snapshot: finaleState,
    opening: false,
    recentTurns: [],
    action: { kind: "do", text: "Listen." },
    plan: basePlan(
      { stage: "finale", stageAct: 8, conclusionDeliveredAct: 8 },
      { mainVacant: true, pendingChapterEnd: "thread:1", closeHow: "You spared the heir." },
    ),
    direction: { kind: "aftermath" },
  })
    .map((message) => message.content)
    .join("\n");
  assert.match(
    aftermathDirection,
    /DIRECTION \(aftermath\): The player character settled it: You spared the heir\. Show one response from the people this choice touched, and what it sets in motion\. Do not reopen the decision or decide the player character's actions\. Then, if nothing here still needs the player character, cut: say how they leave this place and how much time passes \(hours, or days if nothing urgent remains\), and end where they are free to act\./,
  );
  const nullAftermathDirection = buildNarratorMessages({
    campaign: campaignDoc,
    snapshot: finaleState,
    opening: false,
    recentTurns: [],
    action: { kind: "do", text: "Listen." },
    plan: basePlan({
      stage: "finale",
      stageAct: 8,
      conclusionDeliveredAct: 8,
    }),
    direction: { kind: "aftermath" },
  })
    .map((message) => message.content)
    .join("\n");
  assert.match(
    nullAftermathDirection,
    /DIRECTION \(aftermath\): The player character just settled the main story\. Show one response from the people this choice touched, and what it sets in motion\. Do not reopen the decision or decide the player character's actions\. Then, if nothing here still needs the player character, cut: say how they leave this place and how much time passes \(hours, or days if nothing urgent remains\), and end where they are free to act\./,
  );

  const allDirectionText = [
    { kind: "pressure_trigger", pressureId: "pressure:2" },
    { kind: "pressure_trigger", pressureId: "pressure:missing" },
    { kind: "closing", threadId: "thread:1" },
    { kind: "closing", threadId: "thread:missing" },
    { kind: "world_resolves", threadId: "thread:1" },
    { kind: "world_resolves", threadId: "thread:missing" },
    { kind: "main_beat", threadId: "thread:1", beat: "turn" },
    { kind: "main_beat", threadId: "thread:1", beat: "conclusion" },
    { kind: "main_beat", threadId: "thread:missing", beat: "turn" },
    { kind: "main_beat", threadId: "thread:missing", beat: "conclusion" },
    { kind: "push", threadId: "thread:1" },
    { kind: "push", threadId: "thread:missing" },
  ]
    .map((direction) =>
      buildNarratorMessages({
        campaign: campaignDoc,
        snapshot: finaleState,
        opening: false,
        recentTurns: [],
        action: { kind: "do", text: "Listen." },
        plan: basePlan({ stage: "finale", stageAct: 8, conclusionDeliveredAct: 8 }),
        direction,
      })
        .map((message) => message.content)
        .join("\n"),
    )
    .join("\n");
  assert.equal(allDirectionText.includes("options open"), false);
  assert.equal(allDirectionText.includes("end the prose on the choice"), false);

  const fitInput = {
    campaign: campaignDoc,
    snapshot: openState,
    opening: false,
    recentTurns: [
      {
        storyPoint: 4,
        action: { kind: "do", text: "Open the door." },
        prose: "P".repeat(400),
        recap: "Door.",
      },
    ],
    action: { kind: "do", text: "Listen." },
    plan: basePlan({ stage: "turned", stageAct: 4 }),
    direction: { kind: "main_beat", threadId: "thread:1", beat: "turn" },
  };
  const initial = estimatePromptTokens(buildNarratorMessages(fitInput));
  const fitted = fitNarratorMessages(fitInput, initial - 1);
  assert.equal(fitted.ok, true, JSON.stringify(fitted));
  const fittedText = fitted.messages.map((message) => message.content).join("\n");
  assert.match(fittedText, /DIRECTION \(thread thread:1 — turn\): HIDDEN_TURN_TEXT/);

  const worldFitInput = {
    ...fitInput,
    plan: basePlan({ stage: "finale", stageAct: 8, conclusionDeliveredAct: 8 }),
    direction: { kind: "world_resolves", threadId: "thread:1" },
  };
  const initialWorld = estimatePromptTokens(buildNarratorMessages(worldFitInput));
  const fittedWorld = fitNarratorMessages(worldFitInput, initialWorld - 1);
  assert.equal(fittedWorld.ok, true, JSON.stringify(fittedWorld));
  const fittedWorldText = fittedWorld.messages.map((message) => message.content).join("\n");
  assert.match(fittedWorldText, /DIRECTION \(thread thread:1 — world resolves\): HIDDEN_CONCLUSION_TEXT/);
});

test("repair packets are bounded for Plan/Replan and Pitch/Guided families and fit with their builder", () => {
  const inputs = plannerInputs();
  const errors = [
    ...Array.from({ length: 40 }, (_, index) => ({
      path: `records.field${index}`,
      code: "schema.invalid",
      message: "Invalid.",
    })),
  ];
  const planRepair = repairTurn("plan", "x".repeat(9000), errors);
  assert.equal(planRepair.content.includes("x".repeat(4000)), true);
  assert.equal(planRepair.content.includes("x".repeat(4001)), false);
  assert.equal(
    planRepair.content.split("Format errors:")[1].split("Previous reply:")[0].trim().length <= 1200,
    true,
  );
  assert.equal(planRepair.content.endsWith(CHILD_SAFETY_RULE), true);
  const replanRepair = repairTurn("replan", "y".repeat(9000), errors);
  assert.equal(replanRepair.content.includes("y".repeat(4000)), true);
  assert.equal(replanRepair.content.includes("y".repeat(4001)), false);
  const pitchRepair = repairTurn("pitch", "z".repeat(12000), errors);
  assert.equal(pitchRepair.content.includes("z".repeat(9000)), true);
  assert.equal(pitchRepair.content.includes("z".repeat(9001)), false);
  const guidedRepair = repairTurn("guided", "z".repeat(5000), errors);
  assert.equal(guidedRepair.content.includes("z".repeat(2000)), true);
  assert.equal(guidedRepair.content.includes("z".repeat(2001)), false);

  for (const [name, fit, input] of [
    ["Plan", fitPlanMessages, inputs.planInput],
    ["Replan", fitReplanMessages, inputs.replanInput],
    ["Pitch", fitPitchMessages, inputs.pitchInput],
    ["Guided Propose", fitGuidedProposeMessages, inputs.proposeInput],
    ["Guided Refine", fitGuidedRefineMessages, inputs.refineInput],
  ]) {
    const fitResult = fit(input, {
      maxTokens: UNKNOWN_PROMPT_TOKEN_BUDGET,
      repair: { previousOutput: "bad output ".repeat(600), formatErrors: errors },
    });
    assertMeasured(fitResult);
    const last = fitResult.messages.at(-1);
    assert.match(last.content, /Previous reply:/, name);
    assert.equal(last.content.endsWith(CHILD_SAFETY_RULE), true, name);
    assert.ok(
      last.content.includes("bad output ".repeat(600)) || last.content.length <= 4000 + 1200 + 500,
      name,
    );
    const combined = fitResult.messages.map((message) => message.content).join("\n");
    if (name === "Pitch") {
      assert.match(combined, /Previous pitch:/);
      assert.match(combined, /Chosen player character:/);
    }
    if (name === "Guided Refine") {
      assert.match(combined, /All answers:/);
      assert.match(combined, /Answer one/);
      assert.match(combined, /Answer two/);
      assert.match(combined, /Answer three/);
      assert.match(combined, /Selection: character 2/);
    }
  }
  assert.equal(
    largestPromptCharacters([[{ role: "user", content: "short" }], [{ role: "user", content: "longer" }]]),
    6,
  );
});

test("Records system text names Carrying, time, and due and stays at the system cap", () => {
  assert.equal(RECORDS_SYSTEM_TEXT.length, 7365);
  assert.equal(PROMPT_SYSTEM_CAPS.records, 7365);
  // Source pin for the composed Records text: the exact UTF-16 length and
  // sha256 of the string in src/core/prompt.ts. The expected hash is a
  // literal here, so the test has no dependency on any external file.
  assert.equal(
    sha256(RECORDS_SYSTEM_TEXT),
    "40fdb0b9a2261de30cc25d99a5fae9d7c3c1662b4f86db2ba0bf8e7efbe232af",
  );
  assert.ok(RECORDS_SYSTEM_TEXT.length <= PROMPT_SYSTEM_CAPS.records);
  const recordsLines = RECORDS_SYSTEM_TEXT.split("\n");
  const sceneIndex = recordsLines.findIndex((line) => line.startsWith("- scene {location"));
  assert.equal(
    recordsLines[sceneIndex + 1],
    "- due {days,part} only on a promise/debt fact or quest when the prose names when it falls due: days ahead (0 = today), part it falls in; map hours and bells to the nearest part. None for vague or event-relative times.",
  );
  assert.equal(RECORDS_SYSTEM_TEXT.includes("facts add {op:add,text,kind,about?,due?}"), true);
  assert.equal(
    RECORDS_SYSTEM_TEXT.includes(
      "pressureId/threadId/due?}; update {op:update,id:quest:N,changes:{title/objective/stakes/status/pressureId/threadId/due}}",
    ),
    true,
  );
  assert.match(RECORDS_SYSTEM_TEXT, /advanced\/closedThreads\/finaleHow optional/);
  // Ideas rules: direct attempts on a present target, first moves toward an
  // absent one, no dependent chains, no promised results, turn-end grounding.
  assert.equal(
    RECORDS_SYSTEM_TEXT.includes(
      "Say: first-person dialogue, max 30 words, no wrapping quotes or reported speech, only to someone present within earshot; if none, use Do only. Do: short first-person action starting with I.",
    ),
    true,
  );
  assert.equal(RECORDS_SYSTEM_TEXT.includes("No labels in Say or Do text."), true);
  assert.equal(RECORDS_SYSTEM_TEXT.includes("Say Idea:"), false);
  assert.equal(RECORDS_SYSTEM_TEXT.includes("Do Idea:"), false);
  assert.match(RECORDS_SYSTEM_TEXT, /at least 2 Ideas must attempt it directly/);
  assert.match(RECORDS_SYSTEM_TEXT, /offer 3 safe first moves toward it/);
  assert.match(RECORDS_SYSTEM_TEXT, /No later part needs arrival, answer, discovery, earlier success/);
  assert.match(RECORDS_SYSTEM_TEXT, /No Idea promises discovery, answer, compliance, or a cleared goal/);
  assert.match(RECORDS_SYSTEM_TEXT, /Each Idea begins now at turn-end location, people, and time/);
  assert.match(RECORDS_SYSTEM_TEXT, /Add a quiet or sideways option when natural/);
  assert.equal(RECORDS_SYSTEM_TEXT.includes("goes all the way to the current goal"), false);
  assert.equal(RECORDS_SYSTEM_TEXT.includes("Ideas aim at goals, not steps"), false);
  assert.equal(RECORDS_SYSTEM_TEXT.includes("at most one is a next step"), false);
  assert.equal(RECORDS_SYSTEM_TEXT.includes("max one low-key"), false);
  // learned and Recap rules keep their word guidance.
  assert.match(RECORDS_SYSTEM_TEXT, /One plain sentence, max 18 words\./);
  assert.match(RECORDS_SYSTEM_TEXT, /Recap: 1-2 plain sentences, max 40 words, on what changed/);
  // The scene line keeps who is still present at turn end and drops leavers.
  assert.match(RECORDS_SYSTEM_TEXT, /present: only who is still present at turn end/);
  assert.match(RECORDS_SYSTEM_TEXT, /remove anyone the prose showed leaving/);
  assert.match(RECORDS_SYSTEM_TEXT, /unless a roll is pending/);
  assert.match(RECORDS_SYSTEM_TEXT, /Carrying items/);
  assert.match(RECORDS_SYSTEM_TEXT, /time \{part:morning\|afternoon\|evening\|night,days\?\}/);
  assert.match(RECORDS_SYSTEM_TEXT, /dice\/pressure clocks/);
  assert.match(RECORDS_SYSTEM_TEXT, /Max one new offered quest per turn/);
  assert.match(RECORDS_SYSTEM_TEXT, /Add max two lasting facts per turn/);
  assert.match(RECORDS_SYSTEM_TEXT, /scene: the default, used for most details/);
  assert.match(RECORDS_SYSTEM_TEXT, /days: nights passing this turn; omit if none\./);
  assert.equal(RECORDS_SYSTEM_TEXT.includes("total days passed"), false);
  assert.equal(recordsLines.at(-1), CHILD_SAFETY_RULE);
});

test("Records user message renders stored due times on open fact and quest lines only", () => {
  const state = snapshot();
  state.time = { day: 2, part: "morning" };
  state.facts[0].kind = "promise";
  state.facts[0].due = { day: 3, part: "evening" };
  state.quests[0].due = { day: 2, part: "night" };
  const recordsText = buildRecordsMessages({
    kind: "records",
    campaign: campaign(),
    snapshot: state,
    opening: false,
    prose: "Rain falls.",
    action: { kind: "say", text: "Ask about the debt." },
  })
    .map((message) => message.content)
    .join("\n");
  assert.equal(
    recordsText.includes("- fact:1 (active, promise): text ACTIVE_SCENE_FACT (due day 3, evening)"),
    true,
  );
  assert.equal(
    recordsText.includes(
      "- quest:1 (offered): Find a boat | Get across the river. | thread thread:1 (due day 2, night)",
    ),
    true,
  );
  const decisionText = buildDecisionMessages({
    kind: "decision",
    campaign: campaign(),
    snapshot: state,
    recentTurns: [],
    action: { kind: "say", text: "Ask about the debt." },
  })
    .map((message) => message.content)
    .join("\n");
  assert.equal(decisionText.includes("(due day "), false);
  const plainText = buildRecordsMessages({
    kind: "records",
    campaign: campaign(),
    snapshot: snapshot(),
    opening: false,
    prose: "Rain falls.",
    action: { kind: "say", text: "Ask about the debt." },
  })
    .map((message) => message.content)
    .join("\n");
  assert.equal(plainText.includes("(due day "), false);
});

test("due direction text is exact and the Narrator Next due note lists only the soonest open unshown item", () => {
  const state = snapshot();
  state.time = { day: 2, part: "morning" };
  state.facts[0].due = { day: 3, part: "evening" };
  state.facts[0].dueShownStoryPoint = null;
  state.quests[0].due = { day: 3, part: "morning" };
  state.quests[0].dueShownStoryPoint = null;
  const text = buildNarratorMessages({
    campaign: campaign(),
    snapshot: state,
    opening: false,
    recentTurns: [],
    action: { kind: "say", text: "Ask about the oath." },
    direction: { kind: "due", recordKind: "fact", recordId: "fact:1" },
  })
    .map((message) => message.content)
    .join("\n");
  assert.equal(
    text.includes(
      "DIRECTION (due): ACTIVE_SCENE_FACT, due day 3, evening. Show it coming due now where the player character is: the person it involves arrives or sends word, or the passed time shows a visible effect. Do not decide the player character's actions.",
    ),
    true,
  );
  assert.equal(text.includes("Next due: Find a boat, day 3, morning"), true);
  assert.equal(text.includes("Next due: ACTIVE_SCENE_FACT, day 3, evening"), false);

  const shownState = structuredClone(state);
  shownState.facts[0].dueShownStoryPoint = 5;
  shownState.quests[0].dueShownStoryPoint = 5;
  const noDueText = buildNarratorMessages({
    campaign: campaign(),
    snapshot: shownState,
    opening: false,
    recentTurns: [],
    action: { kind: "say", text: "Ask about the oath." },
  })
    .map((message) => message.content)
    .join("\n");
  assert.equal(noDueText.includes("Next due:"), false);

  const questDirection = buildNarratorMessages({
    campaign: campaign(),
    snapshot: state,
    opening: false,
    recentTurns: [],
    action: { kind: "say", text: "Ask about the oath." },
    direction: { kind: "due", recordKind: "quest", recordId: "quest:1" },
  })
    .map((message) => message.content)
    .join("\n");
  assert.equal(
    questDirection.includes(
      "DIRECTION (due): Find a boat, due day 3, morning. Show it coming due now where the player character is: the person it involves arrives or sends word, or the passed time shows a visible effect. Do not decide the player character's actions.",
    ),
    true,
  );
});

test("dice flow prompt blocks cover instant results, forced checks, back off cost, and Records facts", () => {
  const campaignDoc = campaign();
  const state = snapshot();
  const easyOffer = checkTierFields("easy", {
    stake: "Lift the purse",
    onMiss: "A cry goes up",
  });
  const result = { dice: [5], total: 5, band: "miss" };

  const instant = buildNarratorMessages({
    campaign: campaignDoc,
    snapshot: state,
    opening: false,
    recentTurns: [],
    action: { kind: "say", text: "Ask the keeper what two coppers buy." },
    roll: { offer: easyOffer, result },
    checkOffer: easyOffer,
  }).at(-1).content;
  assert.match(instant, /PLAYER ACTION \(Say\): Ask the keeper what two coppers buy\./);
  assert.match(instant, /RESULT \(established\): Miss: A cry goes up/);
  assert.match(instant, /Stake: Lift the purse/);
  assert.match(
    instant,
    /The check was already rolled\. Narrate the declared action and this outcome in one turn: the action happens, then this result\. The action does not achieve the stake\. On a miss, show the stated miss and nothing worse: add no other loss, revocation or setback\. Things the player holds or was granted stay as they are unless the miss names them\. This approach is now closed: show what changes because of the miss, so trying the same thing here no longer makes sense\. Move the player character elsewhere only if the stated miss says so\. End on the changed scene: any lead is something there the player character can notice or a person's own words, never your narration recalling advice or suggesting what to try\. Do not put a new person at the same spot\. Do not mention dice\./,
  );
  assert.equal(instant.includes("ROLL NEEDED"), false);

  const forcedOffer = checkTierFields("desperate", {
    stake: "Outrun the guard",
    onMiss: "Miss",
    backOff: "none",
  });
  const forced = buildNarratorMessages({
    campaign: campaignDoc,
    snapshot: state,
    opening: false,
    recentTurns: [],
    action: { kind: "do", text: "Run." },
    checkOffer: forcedOffer,
  }).at(-1).content;
  assert.match(forced, /ROLL NEEDED: Outrun the guard\./);
  assert.match(forced, /The danger is already in motion; the player cannot back away from it\./);

  const backOffer = checkTierFields("risky", {
    stake: "Slip past",
    onMiss: "Miss",
    backOff: "allowed",
    onBackOff: "The fence keeps your deposit.",
  });
  const backOff = buildNarratorMessages({
    campaign: campaignDoc,
    snapshot: state,
    opening: false,
    recentTurns: [],
    backOff: { offer: backOffer },
  }).at(-1).content;
  assert.match(backOff, /Cost of pulling back \(established\): The fence keeps your deposit\. Include it\./);
  const backOfferFree = checkTierFields("risky", {
    stake: "Slip past",
    onMiss: "Miss",
  });
  const backOffFree = buildNarratorMessages({
    campaign: campaignDoc,
    snapshot: state,
    opening: false,
    recentTurns: [],
    backOff: { offer: backOfferFree },
  }).at(-1).content;
  assert.equal(backOffFree.includes("Cost of pulling back"), false);

  const recordsInstant = buildRecordsMessages({
    kind: "records",
    campaign: campaignDoc,
    snapshot: state,
    opening: false,
    prose: "You lift the purse.",
    action: { kind: "do", text: "Lift the purse." },
    roll: { offer: easyOffer, result },
    rollInAct: true,
    checkPending: false,
    plan: state.plan,
  }).at(-1).content;
  assert.match(recordsInstant, /Turn type: act/);
  assert.match(recordsInstant, /Resolved check: Miss: A cry goes up\. Stake: Lift the purse/);
  assert.match(recordsInstant, /Suggest Ideas for what happens next as usual\./);
  assert.equal(recordsInstant.includes("A roll is pending"), false);

  const recordsBackOff = buildRecordsMessages({
    kind: "records",
    campaign: campaignDoc,
    snapshot: state,
    opening: false,
    prose: "You step back.",
    backOff: { offer: backOffer },
    checkPending: false,
    plan: state.plan,
  }).at(-1).content;
  assert.match(recordsBackOff, /The player backed off from the check\. Stake: Slip past/);
  assert.match(recordsBackOff, /Cost of pulling back \(established\): The fence keeps your deposit\./);
  const recordsBackOffFree = buildRecordsMessages({
    kind: "records",
    campaign: campaignDoc,
    snapshot: state,
    opening: false,
    prose: "You step back.",
    backOff: { offer: backOfferFree },
    checkPending: false,
    plan: state.plan,
  }).at(-1).content;
  assert.equal(recordsBackOffFree.includes("Cost of pulling back"), false);
});

test("d20 result labels, outcome directions, Records text, history labels, and hidden miss tails are exact", () => {
  const campaignDoc = campaign();
  const state = snapshot();
  const offer = checkTierFields("risky", {
    stake: "Lift the purse",
    onMiss: "A cry goes up",
    pressureId: "pressure:1",
  });
  const directions = {
    critical_success:
      "Achieve the stake within the action the player declared and stop where the player's words stop. Add only a critical benefit perceived or gained without another action: information, timing, or an advantage in plain view. On a search, give a better finding; never use it or move past the declared endpoint. A purpose phrase does not authorize another action; an explicitly declared goal or later action stays in scope. Add no new question, doubt, demand, or threat about what was won. Do not reveal a secret, resolve a quest, invent gear, cancel an established danger, or choose for the player. Information comes from this action in this scene. In your narration, end on the benefit: no recollection, forecast, or words attributed to someone who did not say them on screen.",
    success:
      "Achieve the stake within the action the player declared. Carry the action through to where the stake is secured, skipping the uneventful steps between, and end there. Stop where the player's words stop: a search for a route ends when the route is found, before the character uses it; a watch, listen, or question ends with what is perceived or learned. A purpose phrase does not authorize another action. An explicitly declared goal or later action stays in scope. Add no new question, doubt, demand, or threat about what was won, and nothing new in the way. No other character moves the player character or chooses for them.",
    miss: "The action does not achieve the stake. On a miss, show the stated miss and nothing worse: add no other loss, revocation or setback. Things the player holds or was granted stay as they are unless the miss names them. This approach is now closed: show what changes because of the miss, so trying the same thing here no longer makes sense. Move the player character elsewhere only if the stated miss says so. End on the changed scene: any lead is something there the player character can notice or a person's own words, never your narration recalling advice or suggesting what to try. Do not put a new person at the same spot.",
    critical_miss:
      "The action does not achieve the stake. On a critical miss, make that same stated miss sharper; add no other loss. This approach is now closed: show what changes because of the miss, so trying the same thing here no longer makes sense. Move the player character elsewhere only if the stated miss says so. End on the changed scene: any lead is something there the player character can notice or a person's own words, never your narration recalling advice or suggesting what to try. Do not put a new person at the same spot.",
  };
  const labels = {
    critical_success: "Critical success",
    success: "Success",
    miss: "Miss",
    critical_miss: "Critical miss",
  };
  const results = {
    critical_success: "Critical success",
    success: "Success",
    miss: "Miss: A cry goes up",
    critical_miss: "Critical miss: A cry goes up",
  };
  for (const band of ["critical_success", "success", "miss", "critical_miss"]) {
    assert.equal(resultLabel(band), labels[band], band);
    assert.equal(resultText(band, offer), results[band], band);
    assert.equal(outcomeDirection(band), directions[band], band);
    const result = { dice: [10], total: 10, band };
    const instant = buildNarratorMessages({
      campaign: campaignDoc,
      snapshot: state,
      opening: false,
      recentTurns: [],
      action: { kind: "do", text: "Lift the purse." },
      roll: { offer, result },
    }).at(-1).content;
    assert.ok(
      instant.includes(
        `PLAYER ACTION (Do): Lift the purse.\nRESULT (established): ${results[band]}\nStake: Lift the purse\nThe check was already rolled. Narrate the declared action and this outcome in one turn: the action happens, then this result. ${directions[band]} Do not mention dice.`,
      ),
      `instant ${band}`,
    );
    const roll = buildNarratorMessages({
      campaign: campaignDoc,
      snapshot: state,
      opening: false,
      recentTurns: [],
      roll: { offer, result },
    }).at(-1).content;
    assert.ok(
      roll.includes(
        `RESULT (established): ${results[band]}\nStake: Lift the purse\nNarrate the outcome. ${directions[band]} Do not mention dice.`,
      ),
      `roll ${band}`,
    );
    const records = buildRecordsMessages({
      kind: "records",
      campaign: campaignDoc,
      snapshot: state,
      opening: false,
      prose: "You lift the purse.",
      action: { kind: "do", text: "Lift the purse." },
      roll: { offer, result },
    }).at(-1).content;
    assert.ok(records.includes(`Resolved check: ${results[band]}. Stake: Lift the purse`), `records ${band}`);
    assert.equal(records.includes(directions[band]), false, `records no direction ${band}`);
    const history = buildNarratorMessages({
      campaign: campaignDoc,
      snapshot: state,
      opening: false,
      recentTurns: [
        {
          storyPoint: 4,
          prose: "Earlier prose.",
          recap: "Earlier recap.",
          rollBand: band,
        },
      ],
      action: { kind: "do", text: "Continue." },
    });
    assert.ok(
      history.some((message) => message.content === `RESULT (established): ${labels[band]}`),
      `history label ${band}`,
    );
    const tail = buildNarratorMessages({
      campaign: campaignDoc,
      snapshot: { ...state, pressures: state.pressures.map((p) => ({ ...p, status: "active" })) },
      opening: false,
      recentTurns: [],
      roll: { offer, result },
    }).at(-1).content;
    if (band === "miss" || band === "critical_miss") {
      assert.ok(tail.includes("Hidden Miss effect:"), `miss tail ${band}`);
    } else {
      assert.equal(tail.includes("Hidden Miss effect:"), false, `no miss tail ${band}`);
    }
  }

  const traitsDoc = campaign({
    traits: { strengths: ["charm", "stealth", "trickery"], weakness: "brawling" },
  });
  const decisionInput = {
    kind: "decision",
    campaign: traitsDoc,
    snapshot: state,
    recentTurns: [],
    action: { kind: "say", text: "Bluff the guard." },
  };
  const decisionText = buildDecisionMessages(decisionInput)
    .map((message) => message.content)
    .join("\n");
  assert.ok(
    decisionText.includes("Character traits: strengths: charm, stealth, trickery; weakness: brawling"),
  );
  const noneText = buildDecisionMessages({ ...decisionInput, campaign: campaign() })
    .map((message) => message.content)
    .join("\n");
  assert.ok(noneText.includes("Character traits: none"));
});

test("Secured and Missed lines render on non-opening turns, after the decision traits line, and stay out when empty", () => {
  const campaignDoc = campaign();
  const state = snapshot();
  const offer = checkTierFields("risky", {
    stake: "Force the gate",
    onMiss: "The guard sees you",
  });
  const successResult = { dice: [15], total: 15, band: "success" };
  const securedPrefix =
    "Secured this chapter (keep; do not take back, devalue, or threaten again unless the player character puts it at risk): ";
  const missedPrefix =
    "Missed in this scene (approach closed; if the player repeats it, show it still closed, not success): ";
  const decisionSecuredPrefix =
    "Secured this chapter (stay won unless the player character puts them at risk again): ";
  const decisionMissedPrefix =
    "Missed in this scene (no check on a listed approach unless the action tries a new approach or says what changed): ";
  const items = ["First secured", "Second secured", "Third secured"];
  const missedItems = ["Newest miss", "Older miss"];
  const build = (input) =>
    buildNarratorMessages({
      campaign: campaignDoc,
      snapshot: state,
      opening: false,
      recentTurns: [],
      ...input,
    }).at(-1).content;
  const forms = [
    ["no-check act", { action: { kind: "do", text: "Wait." } }],
    ["instant roll", { action: { kind: "do", text: "Push." }, roll: { offer, result: successResult } }],
    ["paused roll", { roll: { offer, result: successResult } }],
    ["back off", { backOff: { offer } }],
    ["check offer", { action: { kind: "do", text: "Push." }, checkOffer: offer }],
  ];
  for (const [name, input] of forms) {
    const text = build({ ...input, secured: items, missed: missedItems });
    const securedLine = `${securedPrefix}First secured; Second secured; Third secured`;
    const missedLine = `${missedPrefix}Newest miss; Older miss`;
    assert.equal(text.split(securedLine).length - 1, 1, name);
    assert.equal(text.split(missedLine).length - 1, 1, name);
    assert.ok(text.indexOf(securedLine) < text.indexOf(missedLine), name);
    const lines = text.split("\n");
    assert.ok(lines.includes(securedLine), `${name}: secured line is a full line`);
    assert.ok(lines.includes(missedLine), `${name}: missed line is a full line`);
  }

  const capped = build({
    action: { kind: "do", text: "Push the gate." },
    secured: ["Newest stake", "Second stake", "Third stake", "Fourth stake"],
    missed: ["Newest miss", "Second miss", "Third miss"],
  });
  assert.ok(capped.includes(`${securedPrefix}Newest stake; Second stake; Third stake`));
  assert.equal(capped.includes("Fourth stake"), false);
  assert.ok(capped.includes(`${missedPrefix}Newest miss; Second miss`));
  assert.equal(capped.includes("Third miss"), false);

  const longStake = `Keep ${"the long earned prize ".repeat(12)}`.trim();
  const bounded = build({
    action: { kind: "do", text: "Push the gate." },
    secured: [longStake],
    missed: [longStake],
  });
  for (const prefix of [securedPrefix, missedPrefix]) {
    const line = bounded.split("\n").find((entry) => entry.startsWith(prefix));
    assert.ok(line, prefix);
    const cut = line.slice(prefix.length);
    assert.ok([...cut].length <= 120, `bounded stake length ${[...cut].length}`);
    assert.ok([...cut].length >= 100, "stake keeps most of its 120 code points");
    assert.equal(cut.endsWith("…"), true);
    assert.equal(cut.trim(), cut);
  }

  for (const empty of [undefined, [], ["   "]]) {
    const text = build({
      action: { kind: "do", text: "Push the gate." },
      roll: { offer, result: successResult },
      ...(empty !== undefined ? { secured: empty, missed: empty } : {}),
    });
    assert.equal(text.includes("Secured this chapter"), false);
    assert.equal(text.includes("Missed in this scene"), false);
  }

  const opening = buildNarratorMessages({
    campaign: campaignDoc,
    snapshot: createEmptyWorldSnapshot({ rngKey: SEED, storyPoint: 1, rulesVersion: SAVE_VERSION }),
    opening: true,
    recentTurns: [],
    secured: items,
    missed: missedItems,
  })
    .map((message) => message.content)
    .join("\n");
  assert.equal(opening.includes("Secured this chapter"), false);
  assert.equal(opening.includes("Missed in this scene"), false);

  const recordsText = buildRecordsMessages({
    kind: "records",
    campaign: campaignDoc,
    snapshot: state,
    opening: false,
    prose: "The guard sees you.",
    action: { kind: "do", text: "Push the gate." },
    roll: { offer, result: successResult },
    plan: state.plan,
  })
    .map((message) => message.content)
    .join("\n");
  assert.equal(recordsText.includes("Secured this chapter"), false);
  assert.equal(recordsText.includes("Missed in this scene"), false);

  const decision = buildDecisionMessages({
    kind: "decision",
    campaign: campaignDoc,
    snapshot: state,
    recentTurns: [],
    action: { kind: "do", text: "Push the gate." },
    secured: items,
    missed: missedItems,
  });
  const decisionText = decision.map((message) => message.content).join("\n");
  assert.ok(decisionText.includes(`${decisionSecuredPrefix}First secured; Second secured; Third secured`));
  assert.ok(decisionText.includes(`${decisionMissedPrefix}Newest miss; Older miss`));
  const decisionUser = decision.at(-1).content;
  const traitsIndex = decisionUser.indexOf("Character traits:");
  const securedIndex = decisionUser.indexOf(decisionSecuredPrefix);
  const missedIndex = decisionUser.indexOf(decisionMissedPrefix);
  const actionIndex = decisionUser.indexOf("PLAYER ACTION (Do): Push the gate.");
  assert.ok(traitsIndex >= 0 && traitsIndex < securedIndex, "secured follows the traits line");
  assert.ok(securedIndex < missedIndex, "missed follows secured");
  assert.ok(missedIndex < actionIndex, "lines precede the player action");
  const decisionEmpty = buildDecisionMessages({
    kind: "decision",
    campaign: campaignDoc,
    snapshot: state,
    recentTurns: [],
    action: { kind: "do", text: "Push the gate." },
  })
    .map((message) => message.content)
    .join("\n");
  assert.equal(decisionEmpty.includes("Secured this chapter"), false);
  assert.equal(decisionEmpty.includes("Missed in this scene"), false);

  const fitLine = `${securedPrefix}First secured; Second secured; Third secured`;
  const fitInput = {
    campaign: campaignDoc,
    snapshot: state,
    opening: false,
    recentTurns: [],
    action: { kind: "do", text: "Push the gate." },
    roll: { offer, result: successResult },
    secured: items,
  };
  const impossible = fitNarratorMessages(fitInput, 1);
  assert.equal(impossible.ok, false, "impossible fit fails");
  const tight = fitNarratorMessages(fitInput, impossible.tokens);
  assert.equal(tight.ok, true, JSON.stringify(tight));
  const tightText = tight.messages.map((message) => message.content).join("\n");
  assert.equal(tightText.split(fitLine).length - 1, 1, "secured line survives tiny fitted budget");
  const initial = estimatePromptTokens(buildNarratorMessages(fitInput));
  const cutFit = fitNarratorMessages(fitInput, initial - 1);
  assert.equal(cutFit.ok, true, JSON.stringify(cutFit));
  assert.ok(cutFit.messages.at(-1).content.includes(fitLine), "secured line survives fitting cuts");
});

test("cornered suffix applies only to a miss-band result with an earlier scene miss", () => {
  const campaignDoc = campaign();
  const state = snapshot();
  const offer = checkTierFields("risky", {
    stake: "Force the gate",
    onMiss: "The guard sees you",
  });
  const cornered =
    " This is another miss in this scene. End the scene with this miss's stated result: the player character is driven off, taken, or slips away, and the story moves to a later moment. Say briefly how the player character gets there. No ally moves the player character or chooses the way out for them; only the stated miss does. The player character keeps everything already held.";
  const missPrefix =
    "Missed in this scene (approach closed; if the player repeats it, show it still closed, not success): ";
  for (const band of ["miss", "critical_miss"]) {
    const result = { dice: [2], total: 2, band };
    const direction = outcomeDirection(band);
    for (const form of ["instant", "roll"]) {
      const input = {
        campaign: campaignDoc,
        snapshot: state,
        opening: false,
        recentTurns: [],
        ...(form === "instant" ? { action: { kind: "do", text: "Push the gate." } } : {}),
        roll: { offer, result },
        missed: ["Closed approach"],
      };
      const plain = buildNarratorMessages({ ...input, cornered: false }).at(-1).content;
      assert.ok(plain.includes(`${direction} Do not mention dice.`), `${band} ${form}: plain direction`);
      assert.equal(plain.includes(cornered), false, `${band} ${form}: no cornered suffix on the first miss`);
      assert.ok(plain.split("\n").includes(`${missPrefix}Closed approach`), `${band} ${form}: missed line`);
      const corneredText = buildNarratorMessages({ ...input, cornered: true }).at(-1).content;
      assert.equal(
        corneredText.split(`${direction}${cornered}`).length - 1,
        1,
        `${band} ${form}: one cornered direction`,
      );
      assert.ok(
        corneredText.split("\n").includes(`${missPrefix}Closed approach`),
        `${band} ${form}: missed line`,
      );
    }
  }
  for (const band of ["success", "critical_success"]) {
    const result = { dice: [15], total: 15, band };
    const text = buildNarratorMessages({
      campaign: campaignDoc,
      snapshot: state,
      opening: false,
      recentTurns: [],
      action: { kind: "do", text: "Push the gate." },
      roll: { offer, result },
      cornered: true,
    }).at(-1).content;
    assert.equal(text.includes(cornered), false, band);
  }
});

test("Secured lines precede the narration instruction in instant and paused roll forms", () => {
  const campaignDoc = campaign();
  const state = snapshot();
  const offer = checkTierFields("risky", {
    stake: "Force the gate",
    onMiss: "The guard sees you",
  });
  const line =
    "Secured this chapter (keep; do not take back, devalue, or threaten again unless the player character puts it at risk): Keep the gate key";
  const oldContrary = [
    "Do not take away what the player character earned before this action unless the stake names it.",
    "make that setback worse",
    "do not add a second complication",
  ];
  for (const band of ["success", "critical_success", "miss", "critical_miss"]) {
    const result = { dice: [2], total: 2, band };
    const direction = outcomeDirection(band);
    for (const form of ["instant", "paused"]) {
      const prompt = buildNarratorMessages({
        campaign: campaignDoc,
        snapshot: state,
        opening: false,
        recentTurns: [],
        ...(form === "instant" ? { action: { kind: "do", text: "Push the gate." } } : {}),
        roll: { offer, result },
        secured: ["Keep the gate key"],
      }).at(-1).content;
      const lineIndex = prompt.indexOf(line);
      const directionIndex = prompt.indexOf(direction);
      assert.ok(lineIndex >= 0, `${band} ${form}: secured line present`);
      assert.ok(directionIndex >= 0, `${band} ${form}: direction present`);
      assert.ok(lineIndex < directionIndex, `${band} ${form}: secured line precedes direction`);
      assert.equal(prompt.split(line).length - 1, 1, `${band} ${form}: one secured line`);
      assert.equal(prompt.split(direction).length - 1, 1, `${band} ${form}: one direction`);
      const lines = prompt.split("\n");
      const lineLine = lines.find((entry) => entry.startsWith(line));
      const instructionLine = lines.find((entry) => entry.includes(direction));
      assert.ok(lineLine, `${band} ${form}: secured line is a full line`);
      assert.ok(instructionLine, `${band} ${form}: direction is on the instruction line`);
      assert.ok(
        instructionLine.startsWith(
          form === "instant" ? "The check was already rolled." : "Narrate the outcome.",
        ),
        `${band} ${form}: instruction contains direction`,
      );
      assert.equal(lineLine.includes(direction), false, `${band} ${form}: direction not in secured line`);
      for (const phrase of oldContrary) {
        assert.equal(prompt.includes(phrase), false, `${band} ${form}: old contrary absent: ${phrase}`);
      }
    }
  }
});

test("Decision recent turns render each stored player action before its prose", () => {
  const messages = buildDecisionMessages({
    kind: "decision",
    campaign: campaign(),
    snapshot: snapshot(),
    recentTurns: [
      {
        storyPoint: 3,
        action: { kind: "do", text: "Hide the ledger." },
        prose: "The guard watches the harbor.",
      },
      {
        storyPoint: 4,
        action: { kind: "say", text: "I was at the harbor all night." },
        prose: "The ferryman nods.",
      },
    ],
    action: { kind: "say", text: "Ask about the tide." },
  });
  const text = messages.map((message) => message.content).join("\n");
  const firstIndex = text.indexOf(
    "Turn 3:\nPLAYER ACTION (Do): Hide the ledger.\nThe guard watches the harbor.",
  );
  const coverIndex = text.indexOf(
    "Turn 4:\nPLAYER ACTION (Say): I was at the harbor all night.\nThe ferryman nods.",
  );
  assert.ok(firstIndex >= 0, text);
  assert.ok(coverIndex > firstIndex, text);
});

test("E1 pace system texts have exact lengths, line placement, and the child-safety rule last", () => {
  const lengths = [
    ["narrator", NARRATOR_SYSTEM_TEMPLATE.length, 6168],
    ["decision", DECISION_SYSTEM_TEXT.length, 4119],
    ["records", RECORDS_SYSTEM_TEXT.length, 7365],
    ["plan", PLAN_SYSTEM_TEXT.length, 4340],
    ["replan", REPLAN_SYSTEM_TEXT.length, 3128],
    ["chapterReplan", CHAPTER_REPLAN_SYSTEM_TEXT.length, 4514],
  ];
  for (const [name, actual, expected] of lengths) {
    assert.equal(actual, expected, name);
    assert.equal(
      actual <= PROMPT_SYSTEM_CAPS[name],
      true,
      `${name} ${actual} <= ${PROMPT_SYSTEM_CAPS[name]}`,
    );
  }
  for (const text of [
    NARRATOR_SYSTEM_TEMPLATE,
    DECISION_SYSTEM_TEXT,
    RECORDS_SYSTEM_TEXT,
    PLAN_SYSTEM_TEXT,
    REPLAN_SYSTEM_TEXT,
    CHAPTER_REPLAN_SYSTEM_TEXT,
  ]) {
    assert.equal(text.endsWith(CHILD_SAFETY_RULE), true);
    assert.equal(text.split(CHILD_SAFETY_RULE).length - 1, 1);
  }

  const decisionLines = DECISION_SYSTEM_TEXT.split("\n");
  const stakeLine =
    '- The stake is as far as the player\'s action reaches, in its own words: a named goal (get in, get past, get away, win the bargain) is one stake; a named step is that step. Write the stake as a present-tense sentence starting with "You", never an imperative or bare verb phrase. Searching, watching, listening, or asking settles the finding, observation, or answer, not the use of it; a purpose phrase such as "to find a way in" does not authorize entry. Explicitly declared later actions remain in scope. Steps toward a goal that nothing contests, or that only carry out a secured goal, need no roll. Judge a whole goal like one step; a longer action is not harder by itself.';
  const rollFitsIndex = decisionLines.findIndex((line) =>
    line.startsWith("A roll fits when the result is uncertain"),
  );
  assert.equal(decisionLines[rollFitsIndex + 1], stakeLine);
  assert.equal(
    decisionLines.includes("Do not default to risky. For routine and easy, keep the miss in proportion."),
    true,
  );
  assert.equal(
    decisionLines.includes(
      'onMiss: you do not get the stake, this approach closes, and the situation moves: you are driven off, held up, found out, or lose the moment while time passes or people act. Never only someone new at the same spot, "nothing happens", or "try again". There is no partial success. Never undo progress earned earlier unless it is the stake.',
    ),
    true,
  );
  assert.equal(
    RECORDS_SYSTEM_TEXT.includes(
      "An objective names the goal, not the step in hand; do not rewrite it to each step.",
    ),
    true,
  );
  assert.equal(
    RECORDS_SYSTEM_TEXT.includes(
      "If its person or thing is present at turn end, at least 2 Ideas must attempt it directly: engage, question, take, read, or use the target.",
    ),
    true,
  );
  assert.equal(
    RECORDS_SYSTEM_TEXT.includes(
      "If the target is absent, offer 3 safe first moves toward it, distinct and active.",
    ),
    true,
  );
  assert.equal(RECORDS_SYSTEM_TEXT.includes("goes all the way to the current goal"), false);

  const narratorLines = NARRATOR_SYSTEM_TEMPLATE.split("\n");
  const agencyIndex = narratorLines.findIndex((line) => line.startsWith("- Never add unrequested"));
  assert.equal(
    narratorLines[agencyIndex],
    "- Never add unrequested player-character dialogue, action, decision, scene change, travel, time skip, or invented items, abilities, background, commitments, except a cut (below). Stop where the player must decide. Answer questions without setting objectives.",
  );
  assert.equal(
    narratorLines[agencyIndex + 1],
    "- Cut: when the player character's goal is won or lost and nothing here still needs them, or they wait or repeat routine work, skip to the next moment that needs them: a due item, an arrival, a pressure, or the place or time they named. Say in a sentence or two how they get there and how much time passes. Steps one action bundles resolve as one. Between, only routine things happen: no choice, commitment, or loss for them.",
  );
  assert.equal(
    narratorLines.includes(
      "- Keep one place unless the player moves or you cut. Keep time, positions, and facts consistent. People who leave stay gone until they return.",
    ),
    true,
  );
  assert.equal(
    narratorLines.includes(
      '- End where the player can act: a person expects an answer, something is within reach, or a choice is visible. In your own narration, never tell the player what to do or whom to ask: no recalled advice or suggested next step, and recall only words said on screen. Characters may say what they think in their own voice. Do not end with "What do you do?" Do not end on a new obstacle to a goal the player just won.',
    ),
    true,
  );

  const secretRule =
    "- Only the main thread's secret adds an answer toward the hook. No secret may show that a win of the player character in this or the last chapter was someone else's plan or not needed, or turn a trusted person without a clue already in play.";
  const knowsRule =
    "- Never write a lead, turn, or conclusion in which a person asks for or lacks what the input says they know.";
  const replanLines = REPLAN_SYSTEM_TEXT.split("\n");
  const keepIndex = replanLines.findIndex((line) =>
    line.startsWith("- Keep the existing main thread first."),
  );
  assert.equal(replanLines[keepIndex + 1], secretRule);
  assert.equal(replanLines[keepIndex + 2], knowsRule);
  const chapterLines = CHAPTER_REPLAN_SYSTEM_TEXT.split("\n");
  const differentIndex = chapterLines.findIndex((line) =>
    line.startsWith("- The new main thread is a different problem"),
  );
  assert.equal(
    chapterLines[differentIndex - 1],
    "- To end an in-play side thread, list it in dropped with a one-sentence, player-safe outcome. An omitted side thread closes with no outcome.",
  );
  assert.equal(chapterLines[differentIndex - 3], secretRule);
  assert.equal(chapterLines[differentIndex - 2], knowsRule);
  assert.equal(
    chapterLines[differentIndex - 4],
    "- hook (optional): rewrite it as the current truth: what is answered, what is still open, and only times still ahead. Keep it to two or three sentences; drop settled parts. Never add an open question the old hook did not have. Omit it to keep the hook.",
  );
});

test("Narrator and Records show knows on present and named NPC lines and keep it out of the decision prompt", () => {
  const state = snapshot();
  state.npcs = [
    {
      id: "npc:1",
      name: "Mara",
      knownToPlayer: true,
      status: "active",
      knows: ["Nell's name", "the ledger proof"],
    },
    {
      id: "npc:2",
      name: "Tobin",
      knownToPlayer: true,
      status: "active",
      knows: ["ABSENT_KNOWS"],
    },
  ];
  state.scene = { location: "River dock", presentIds: ["player", "npc:1"] };
  const narrator = buildNarratorMessages({
    campaign: campaign(),
    snapshot: state,
    opening: false,
    recentTurns: [],
    action: { kind: "say", text: "Ask about the key." },
  })
    .map((message) => message.content)
    .join("\n");
  assert.match(narrator, /knows: Nell's name; the ledger proof/);
  assert.equal(narrator.includes("ABSENT_KNOWS"), false);
  const records = buildRecordsMessages({
    kind: "records",
    campaign: campaign(),
    snapshot: state,
    opening: false,
    prose: "Rain falls.",
    action: { kind: "say", text: "Ask about the key." },
  })
    .map((message) => message.content)
    .join("\n");
  assert.match(records, /knows: Nell's name; the ledger proof/);
  assert.equal(records.includes("ABSENT_KNOWS"), false);
  const decision = buildDecisionMessages({
    kind: "decision",
    campaign: campaign(),
    snapshot: state,
    recentTurns: [],
    action: { kind: "say", text: "Ask about the key." },
  })
    .map((message) => message.content)
    .join("\n");
  assert.equal(decision.includes("Nell's name"), false);
  assert.equal(decision.includes("ledger proof"), false);
});

test("Narrator and Records show knows for an absent NPC named in the action or parent prose", () => {
  const state = snapshot();
  state.npcs = [
    { id: "npc:1", name: "Tobin", knownToPlayer: true, status: "active" },
    {
      id: "npc:2",
      name: "Mara Quell",
      knownToPlayer: true,
      status: "active",
      knows: ["the ledger proof"],
    },
  ];
  state.scene = { location: "River dock", presentIds: ["player", "npc:1"] };
  const build = (actionText, parentProse = "") => ({
    narrator: buildNarratorMessages({
      campaign: campaign(),
      snapshot: state,
      opening: false,
      recentTurns:
        parentProse.length > 0
          ? [{ storyPoint: 4, action: { kind: "do", text: "Wait." }, prose: parentProse, recap: "" }]
          : [],
      action: { kind: "say", text: actionText },
    })
      .map((message) => message.content)
      .join("\n"),
    records: buildRecordsMessages({
      kind: "records",
      campaign: campaign(),
      snapshot: state,
      opening: false,
      prose: "Rain falls.",
      parentProse,
      action: { kind: "say", text: actionText },
    })
      .map((message) => message.content)
      .join("\n"),
    decision: buildDecisionMessages({
      kind: "decision",
      campaign: campaign(),
      snapshot: state,
      recentTurns: [{ storyPoint: 4, action: null, prose: parentProse }],
      action: { kind: "say", text: actionText },
    })
      .map((message) => message.content)
      .join("\n"),
  });
  const fromAction = build("Ask Mara about the ledger.");
  for (const text of [fromAction.narrator, fromAction.records]) {
    assert.match(text, /Mara Quell[^\n]*knows: the ledger proof/u);
  }
  assert.equal(fromAction.decision.includes("the ledger proof"), false);
  const fromProse = build("Wait.", "Mara Quell crosses the dock.");
  for (const text of [fromProse.narrator, fromProse.records]) {
    assert.match(text, /Mara Quell[^\n]*knows: the ledger proof/u);
  }
  assert.equal(fromProse.decision.includes("the ledger proof"), false);
});

test("knows matching uses whole words, full names, and a first word of at least 3 letters", () => {
  const state = snapshot();
  state.npcs = [
    { id: "npc:1", name: "Ann", knownToPlayer: true, status: "active", knows: ["ANN_SECRET"] },
    { id: "npc:2", name: "Mara Quell", knownToPlayer: true, status: "active", knows: ["MARA_SECRET"] },
    { id: "npc:3", name: "Al Brook", knownToPlayer: true, status: "active", knows: ["AL_SECRET"] },
  ];
  state.scene = { location: "River dock", presentIds: ["player"] };
  const texts = (actionText, parentProse = "") => [
    buildNarratorMessages({
      campaign: campaign(),
      snapshot: state,
      opening: false,
      recentTurns:
        parentProse.length > 0
          ? [{ storyPoint: 4, action: { kind: "do", text: "Wait." }, prose: parentProse, recap: "" }]
          : [],
      action: { kind: "say", text: actionText },
    })
      .map((message) => message.content)
      .join("\n"),
    buildRecordsMessages({
      kind: "records",
      campaign: campaign(),
      snapshot: state,
      opening: false,
      prose: "Rain falls.",
      parentProse,
      action: { kind: "say", text: actionText },
    })
      .map((message) => message.content)
      .join("\n"),
  ];
  for (const text of texts("Check the Annex and the planned route.", "The panel is intact.")) {
    assert.equal(text.includes("ANN_SECRET"), false);
    assert.equal(text.includes("MARA_SECRET"), false);
    assert.equal(text.includes("AL_SECRET"), false);
  }
  for (const text of texts("Ask ANN about the dock.", "Mara watches.")) {
    assert.match(text, /knows: ANN_SECRET/u);
    assert.match(text, /knows: MARA_SECRET/u);
    assert.equal(text.includes("AL_SECRET"), false);
  }
  for (const text of texts("Ask Al about the dock.")) {
    assert.equal(text.includes("AL_SECRET"), false);
  }
  for (const text of texts("Ask Al Brook about the dock.")) {
    assert.match(text, /knows: AL_SECRET/u);
  }
});

test("knows cap drops named NPC items before present NPC items", () => {
  const state = snapshot();
  const presentItems = Array.from({ length: 8 }, (_, index) => `present-${index}-${"p".repeat(50)}`);
  const namedItems = Array.from({ length: 8 }, (_, index) => `named-${index}-${"n".repeat(100)}`);
  state.npcs = [
    { id: "npc:1", name: "Tobin", knownToPlayer: true, status: "active", knows: presentItems },
    { id: "npc:2", name: "Mara Quell", knownToPlayer: true, status: "active", knows: namedItems },
  ];
  state.scene = { location: "River dock", presentIds: ["player", "npc:1"] };
  for (const text of [
    buildNarratorMessages({
      campaign: campaign(),
      snapshot: state,
      opening: false,
      recentTurns: [],
      action: { kind: "say", text: "Ask Mara about the dock." },
    })
      .map((message) => message.content)
      .join("\n"),
    buildRecordsMessages({
      kind: "records",
      campaign: campaign(),
      snapshot: state,
      opening: false,
      prose: "Rain falls.",
      action: { kind: "say", text: "Ask Mara about the dock." },
    })
      .map((message) => message.content)
      .join("\n"),
  ]) {
    assert.match(text, /present-0-/u);
    assert.match(text, /named-7-/u);
    assert.equal(text.includes("named-0-"), false);
    const knowsTexts = [...text.matchAll(/knows: ([^\n]*)/gu)].map((match) => match[1]);
    const total = knowsTexts.reduce((sum, entry) => sum + codePointLength(entry), 0);
    assert.ok(total <= 1000, `${total} <= 1000`);
  }
});

test("Narrator shows only the newest 2 knows items for a recent-present NPC and Records omits it", () => {
  const state = snapshot();
  state.npcs = [
    { id: "npc:1", name: "Tobin", knownToPlayer: true, status: "active" },
    {
      id: "npc:2",
      name: "Mara Quell",
      knownToPlayer: true,
      status: "active",
      knows: ["old-1", "old-2", "new-1", "new-2"],
    },
  ];
  state.scene = { location: "River dock", presentIds: ["player", "npc:1"] };
  const narrator = buildNarratorMessages({
    campaign: campaign(),
    snapshot: state,
    opening: false,
    recentTurns: [],
    action: { kind: "say", text: "Ask her ladyship about the dock." },
    recentPresentIds: ["player", "npc:1", "npc:2"],
  })
    .map((message) => message.content)
    .join("\n");
  assert.match(narrator, /Mara Quell[^\n]*knows: new-1; new-2/u);
  assert.equal(narrator.includes("old-1"), false);
  assert.equal(narrator.includes("old-2"), false);
  const records = buildRecordsMessages({
    kind: "records",
    campaign: campaign(),
    snapshot: state,
    opening: false,
    prose: "Rain falls.",
    action: { kind: "say", text: "Ask her ladyship about the dock." },
  })
    .map((message) => message.content)
    .join("\n");
  assert.equal(records.includes("new-1"), false);
  assert.equal(/Mara Quell[^\n]*knows:/u.test(records), false);
  const decision = buildDecisionMessages({
    kind: "decision",
    campaign: campaign(),
    snapshot: state,
    recentTurns: [],
    action: { kind: "say", text: "Ask her ladyship about the dock." },
  })
    .map((message) => message.content)
    .join("\n");
  assert.equal(decision.includes("new-1"), false);
});

test("recentPresentNpcIds includes the last 10 story Turns across a chapter end and stops beyond them", () => {
  const turns = [];
  for (let index = 1; index <= 12; index += 1) {
    turns.push({
      kind: "act",
      chapterEnd: null,
      stateAfter: { plan: { chapter: 1 }, scene: { presentIds: ["player", `npc:${index}`] } },
    });
  }
  turns.push({
    kind: "act",
    chapterEnd: 1,
    stateAfter: { plan: { chapter: 2 }, scene: { presentIds: ["player", "npc:100"] } },
  });
  turns.push({
    kind: "act",
    chapterEnd: null,
    stateAfter: { plan: { chapter: 2 }, scene: { presentIds: ["player", "npc:200"] } },
  });
  const ids = recentPresentNpcIds(turns, 2, ["player", "npc:300"]);
  assert.equal(ids.includes("player"), false);
  assert.equal(ids.includes("npc:300"), true);
  assert.equal(ids.includes("npc:200"), true);
  assert.equal(ids.includes("npc:100"), true, "a chapter-end turn in the 10-Turn window is included");
  for (let index = 5; index <= 12; index += 1) {
    assert.equal(ids.includes(`npc:${index}`), true, `npc:${index} is in the 10-Turn window`);
  }
  for (let index = 1; index <= 4; index += 1) {
    assert.equal(ids.includes(`npc:${index}`), false, `npc:${index} is beyond the 10-Turn window`);
  }
});

test("recentPresentNpcIds does not count corrections toward the 10-Turn window", () => {
  const turns = [];
  for (let index = 1; index <= 11; index += 1) {
    turns.push({
      kind: "act",
      chapterEnd: null,
      stateAfter: { plan: { chapter: 1 }, scene: { presentIds: ["player", `npc:${index}`] } },
    });
  }
  for (let index = 0; index < 5; index += 1) {
    turns.push({
      kind: "correction",
      chapterEnd: null,
      stateAfter: { plan: { chapter: 1 }, scene: { presentIds: ["player", `npc:corr-${index}`] } },
    });
  }
  turns.push({
    kind: "act",
    chapterEnd: 1,
    stateAfter: { plan: { chapter: 2 }, scene: { presentIds: ["player"] } },
  });
  turns.push({
    kind: "act",
    chapterEnd: null,
    stateAfter: { plan: { chapter: 2 }, scene: { presentIds: ["player", "npc:200"] } },
  });
  const ids = recentPresentNpcIds(turns, 2, ["player", "npc:300"]);
  assert.equal(ids.includes("npc:200"), true);
  for (let index = 4; index <= 11; index += 1) {
    assert.equal(ids.includes(`npc:${index}`), true, `npc:${index} stays in the 10 story Turns`);
  }
  for (let index = 1; index <= 3; index += 1) {
    assert.equal(ids.includes(`npc:${index}`), false, `npc:${index} falls past the 10 story Turns`);
  }
  assert.equal(
    ids.some((id) => id.startsWith("npc:corr-")),
    false,
  );
});

test("recentPresentNpcIds keeps a long current chapter beyond the 10-Turn window", () => {
  const turns = [];
  for (let index = 1; index <= 12; index += 1) {
    turns.push({
      kind: "act",
      chapterEnd: null,
      stateAfter: { plan: { chapter: 2 }, scene: { presentIds: ["player", `npc:${index}`] } },
    });
  }
  const ids = recentPresentNpcIds(turns, 2, ["player"]);
  for (let index = 1; index <= 12; index += 1) {
    assert.equal(ids.includes(`npc:${index}`), true, `npc:${index} is in the current chapter`);
  }
});

test("recentPresentNpcIds shows an NPC present 2 Turns before a parent that opens a new chapter", () => {
  const turns = [
    {
      kind: "act",
      chapterEnd: null,
      stateAfter: { plan: { chapter: 1 }, scene: { presentIds: ["player", "npc:1"] } },
    },
    {
      kind: "act",
      chapterEnd: null,
      stateAfter: { plan: { chapter: 1 }, scene: { presentIds: ["player", "npc:2"] } },
    },
    {
      kind: "act",
      chapterEnd: null,
      stateAfter: { plan: { chapter: 1 }, scene: { presentIds: ["player", "npc:3"] } },
    },
    {
      kind: "act",
      chapterEnd: 1,
      stateAfter: { plan: { chapter: 2 }, scene: { presentIds: ["player"] } },
    },
  ];
  const state = snapshot();
  state.npcs = [
    { id: "npc:1", name: "Tobin", knownToPlayer: true, status: "active" },
    {
      id: "npc:2",
      name: "Mara Quell",
      knownToPlayer: true,
      status: "active",
      knows: ["previous-chapter-a", "previous-chapter-b"],
    },
  ];
  state.scene = { location: "Upper stairs", presentIds: ["player"] };
  const narrator = buildNarratorMessages({
    campaign: campaign(),
    snapshot: state,
    opening: false,
    recentTurns: [],
    action: { kind: "say", text: "Ask her ladyship about the stairs." },
    recentPresentIds: recentPresentNpcIds(turns, 2, ["player"]),
  })
    .map((message) => message.content)
    .join("\n");
  assert.match(narrator, /Mara Quell[^\n]*knows: previous-chapter-a; previous-chapter-b/u);
});

test("Narrator knows cap drops recent-present items first, then named, then present", () => {
  const build = (state, actionText, recentPresentIds) =>
    buildNarratorMessages({
      campaign: campaign(),
      snapshot: state,
      opening: false,
      recentTurns: [],
      action: { kind: "say", text: actionText },
      recentPresentIds,
    })
      .map((message) => message.content)
      .join("\n");
  const small = snapshot();
  small.npcs = [
    {
      id: "npc:1",
      name: "Tobin",
      knownToPlayer: true,
      status: "active",
      knows: Array.from({ length: 5 }, (_, index) => `present-${index}-${"p".repeat(50)}`),
    },
    {
      id: "npc:2",
      name: "Mara Quell",
      knownToPlayer: true,
      status: "active",
      knows: Array.from({ length: 5 }, (_, index) => `named-${index}-${"n".repeat(100)}`),
    },
    {
      id: "npc:3",
      name: "Old Fisher",
      knownToPlayer: true,
      status: "active",
      knows: Array.from({ length: 2 }, (_, index) => `chapter-${index}-${"c".repeat(100)}`),
    },
  ];
  small.scene = { location: "River dock", presentIds: ["player", "npc:1"] };
  const chapterFirst = build(small, "Ask Mara about the dock.", ["player", "npc:1", "npc:3"]);
  assert.equal(chapterFirst.includes("chapter-0-"), false);
  assert.match(chapterFirst, /chapter-1-/u);
  assert.match(chapterFirst, /named-0-/u);
  assert.match(chapterFirst, /present-0-/u);

  const large = snapshot();
  large.npcs = [
    {
      id: "npc:1",
      name: "Tobin",
      knownToPlayer: true,
      status: "active",
      knows: Array.from({ length: 8 }, (_, index) => `present-${index}-${"p".repeat(50)}`),
    },
    {
      id: "npc:2",
      name: "Mara Quell",
      knownToPlayer: true,
      status: "active",
      knows: Array.from({ length: 8 }, (_, index) => `named-${index}-${"n".repeat(100)}`),
    },
    {
      id: "npc:3",
      name: "Old Fisher",
      knownToPlayer: true,
      status: "active",
      knows: Array.from({ length: 2 }, (_, index) => `chapter-${index}-${"c".repeat(100)}`),
    },
  ];
  large.scene = { location: "River dock", presentIds: ["player", "npc:1"] };
  const namedBeforePresent = build(large, "Ask Mara about the dock.", ["player", "npc:1", "npc:3"]);
  assert.equal(namedBeforePresent.includes("chapter-1-"), false);
  assert.match(namedBeforePresent, /named-7-/u);
  assert.equal(namedBeforePresent.includes("named-0-"), false);
  assert.match(namedBeforePresent, /present-0-/u);
  const knowsTexts = [...namedBeforePresent.matchAll(/knows: ([^\n]*)/gu)].map((match) => match[1]);
  const total = knowsTexts.reduce((sum, entry) => sum + codePointLength(entry), 0);
  assert.ok(total <= 1000, `${total} <= 1000`);
});

test("Narrator and Records cap total knows text at 1,000 code points and drop oldest items first", () => {
  const state = snapshot();
  const first = Array.from({ length: 8 }, (_, index) => `npc1-item-${index}-${"a".repeat(110)}`);
  const second = Array.from({ length: 8 }, (_, index) => `npc2-item-${index}-${"b".repeat(110)}`);
  state.npcs = [
    { id: "npc:1", name: "Mara", knownToPlayer: true, status: "active", knows: first },
    { id: "npc:2", name: "Tobin", knownToPlayer: true, status: "active", knows: second },
  ];
  state.scene = { location: "River dock", presentIds: ["player", "npc:1", "npc:2"] };
  for (const text of [
    buildNarratorMessages({
      campaign: campaign(),
      snapshot: state,
      opening: false,
      recentTurns: [],
      action: { kind: "say", text: "Ask about the key." },
    })
      .map((message) => message.content)
      .join("\n"),
    buildRecordsMessages({
      kind: "records",
      campaign: campaign(),
      snapshot: state,
      opening: false,
      prose: "Rain falls.",
      action: { kind: "say", text: "Ask about the key." },
    })
      .map((message) => message.content)
      .join("\n"),
  ]) {
    assert.equal(text.includes("npc1-item-0-"), false);
    assert.equal(text.includes("npc1-item-3-"), false);
    assert.match(text, /npc1-item-4-/);
    assert.equal(text.includes("npc2-item-0-"), false);
    assert.equal(text.includes("npc2-item-3-"), false);
    assert.match(text, /npc2-item-4-/);
    const rendered = [...text.matchAll(/knows: ([\s\S]*?)(?=\n|$)/gu)].map((match) =>
      match[1].replace(/npc\d-item-\d-/gu, "").trim(),
    );
    const knowsLength = rendered.reduce((total, entry) => total + codePointLength(entry), 0);
    assert.ok(knowsLength <= 1000, `${knowsLength} <= 1000`);
  }
});

function knowsReplanInput(npcs, planOverride = undefined) {
  return {
    campaign: campaign(),
    plan: planOverride ?? plan(),
    trigger: "cold",
    scene: {
      location: "River dock",
      present: [
        { id: "player", name: "Mira" },
        { id: "npc:2", name: "Present" },
      ],
    },
    npcs,
    openQuests: [],
    recaps: [
      { storyPoint: 1, recap: "Recap one." },
      { storyPoint: 2, recap: "Recap two." },
      { storyPoint: 3, recap: "Recap three." },
      { storyPoint: 4, recap: "Recap four." },
    ],
    previousActions: [
      { kind: "say", text: "Earlier action one." },
      { kind: "do", text: "Earlier action two." },
    ],
    action: { kind: "do", text: "Current action." },
  };
}

function knowsChapterReplanInput(npcs, planOverride = undefined) {
  return {
    campaign: campaign(),
    plan: planOverride ?? plan(),
    closing: { prose: "The main thread closes.", recap: "The main thread closes." },
    chapterNpcs: [],
    scene: {
      location: "River dock",
      present: [
        { id: "player", name: "Mira" },
        { id: "npc:2", name: "Present" },
      ],
    },
    npcs,
    openQuests: [],
    recaps: [
      { storyPoint: 1, recap: "Recap one." },
      { storyPoint: 2, recap: "Recap two." },
      { storyPoint: 3, recap: "Recap three." },
      { storyPoint: 4, recap: "Recap four." },
    ],
    previousActions: [
      { kind: "say", text: "Earlier action one." },
      { kind: "do", text: "Earlier action two." },
    ],
    action: { kind: "do", text: "Current action." },
  };
}

test("Replan and chapter Replan list what people know in present, contact, and highest-ID order", () => {
  const knowsPlan = plan({
    threads: [
      planThread("thread:1", { contact: "Contacted" }),
      planThread("thread:2", { contact: "Nobody" }),
    ],
  });
  const npcs = [
    { id: "npc:1", name: "Other One", knows: ["other one"] },
    { id: "npc:9", name: "Contacted", knows: ["contact fact"] },
    { id: "npc:2", name: "Present", knows: ["present fact"] },
    { id: "npc:7", name: "Highest", knows: ["highest fact"] },
    { id: "npc:5", name: "No Knows" },
  ];
  for (const messages of [
    buildReplanMessages(knowsReplanInput(npcs, knowsPlan)),
    buildChapterReplanMessages(knowsChapterReplanInput(npcs, knowsPlan)),
  ]) {
    const user = messages.at(-1).content;
    const headerIndex = user.indexOf("What people know (from records):\n");
    assert.ok(headerIndex >= 0, user);
    const sectionEnd = user.indexOf("\n\n", headerIndex);
    const section = user.slice(headerIndex, sectionEnd);
    assert.equal(
      section,
      [
        "What people know (from records):",
        "- Present: knows: present fact",
        "- Contacted: knows: contact fact",
        "- Highest: knows: highest fact",
        "- Other One: knows: other one",
      ].join("\n"),
    );
  }
  const many = Array.from({ length: 10 }, (_, index) => ({
    id: `npc:${index + 1}`,
    name: `Person ${index + 1}`,
    knows: [`fact ${index + 1}`],
  }));
  for (const user of [
    buildReplanMessages(knowsReplanInput(many, knowsPlan)).at(-1).content,
    buildChapterReplanMessages(knowsChapterReplanInput(many, knowsPlan)).at(-1).content,
  ]) {
    const headerIndex = user.indexOf("What people know (from records):\n");
    const sectionEnd = user.indexOf("\n\n", headerIndex);
    const section = user.slice(headerIndex, sectionEnd);
    assert.equal(section.split("\n").length, 9, "the header and at most 8 NPC lines");
    assert.equal(section.includes("- Person 10:"), true);
    assert.equal(section.includes("- Person 1:"), false);
  }
});

test("the Plan-family knows section keeps every present NPC's newest item when three present NPCs have 8 long items each", () => {
  const knowsPlan = plan();
  const names = ["Mara", "Tobin", "Nell"];
  const npcs = names.map((name, index) => ({
    id: `npc:${index + 1}`,
    name,
    knows: Array.from({ length: 8 }, (_, itemIndex) => `${name}-${itemIndex}-${"k".repeat(110)}`),
  }));
  const present = [
    { id: "player", name: "Mira" },
    ...names.map((name, index) => ({ id: `npc:${index + 1}`, name })),
  ];
  for (const [builder, baseInput] of [
    [buildReplanMessages, knowsReplanInput(npcs, knowsPlan)],
    [buildChapterReplanMessages, knowsChapterReplanInput(npcs, knowsPlan)],
  ]) {
    const user = builder({ ...baseInput, scene: { location: "River dock", present } }).at(-1).content;
    const headerIndex = user.indexOf("What people know (from records):");
    assert.ok(headerIndex >= 0);
    const sectionEnd = user.indexOf("\n\n", headerIndex);
    const section = user.slice(headerIndex, sectionEnd);
    assert.ok(codePointLength(section) <= 2000, `${codePointLength(section)} <= 2000`);
    for (const name of names) {
      assert.equal(section.includes(`- ${name}: knows: `), true, `${name} line stays`);
      assert.equal(section.includes(`${name}-7-`), true, `${name} newest item stays`);
      assert.equal(section.includes(`${name}-0-`), false, `${name} oldest item drops`);
    }
  }
});

test("the Plan-family knows section stays within 2,000 code points and drops after recaps and before thread detail", () => {
  const knowsPlan = plan();
  const big = Array.from({ length: 10 }, (_, index) => ({
    id: `npc:${index + 1}`,
    name: `Person ${index + 1}`,
    knows: Array.from({ length: 8 }, (_, itemIndex) => `${index + 1}-${itemIndex}-${"k".repeat(120)}`),
  }));
  for (const [builder, input] of [
    [buildReplanMessages, knowsReplanInput(big, knowsPlan)],
    [buildChapterReplanMessages, knowsChapterReplanInput(big, knowsPlan)],
  ]) {
    const user = builder(input).at(-1).content;
    const headerIndex = user.indexOf("What people know (from records):");
    assert.ok(headerIndex >= 0);
    const sectionEnd = user.indexOf("\n\n", headerIndex);
    const section = user.slice(headerIndex, sectionEnd);
    assert.ok(codePointLength(section) <= 2000, `${codePointLength(section)} <= 2000`);
    assert.ok(section.includes("10-7-"), "newest item of the highest ID stays");
    assert.equal(section.includes("10-0-"), false, "oldest items drop first");
    assert.equal(section.includes("1-0-"), false, "more than 8 NPCs are left out");
  }

  const replanFit = fitReplanMessages(knowsReplanInput(big, knowsPlan), { maxTokens: 1 });
  assert.equal(replanFit.ok, false);
  const replanCuts = replanFit.cuts;
  const replanKnows = replanCuts.indexOf("replan:omit_knows");
  const replanLastRecap = replanCuts.lastIndexOf("replan:drop_oldest_recap");
  const replanThreadDetail = replanCuts.findIndex(
    (cut) => cut === "replan:omit_side_secret_contact" || cut === "replan:omit_main_secret",
  );
  assert.ok(
    replanLastRecap >= 0 && replanKnows > replanLastRecap && replanThreadDetail > replanKnows,
    JSON.stringify(replanCuts),
  );

  const chapterFit = fitChapterReplanMessages(knowsChapterReplanInput(big, knowsPlan), {
    maxTokens: 1,
  });
  assert.equal(chapterFit.ok, false);
  const chapterCuts = chapterFit.cuts;
  const chapterKnows = chapterCuts.indexOf("chapter_replan:omit_knows");
  const chapterLastRecap = chapterCuts.lastIndexOf("chapter_replan:drop_oldest_recap");
  const chapterThreadDetail = chapterCuts.indexOf("chapter_replan:omit_thread_detail");
  assert.ok(
    chapterLastRecap >= 0 && chapterKnows > chapterLastRecap && chapterThreadDetail > chapterKnows,
    JSON.stringify(chapterCuts),
  );
});

test("Memory system texts place learned, the pressure rule, and the knows rule exactly", () => {
  const recordsLines = RECORDS_SYSTEM_TEXT.split("\n");
  const itemsIndex = recordsLines.findIndex((line) => line.startsWith("- Items need op."));
  assert.equal(
    recordsLines[itemsIndex + 1],
    "- learned (npc create or update): when an on-screen person learns a specific new fact or name, put it in learned, not summary or nextAction. Use learned only for what they could hear or see and did not already know, not for their own name or mere presence. One plain sentence, max 18 words. summary: their role and situation now, never what they learned.",
  );
  assert.equal(RECORDS_SYSTEM_TEXT.includes("want/nextAction/status/learned?}"), true);
  const pressureRule =
    "- A pressure's sign, moves, and consequence say what it does, never what it knows; none is only that someone watches or asks. A move happens away from the player character and takes time.";
  for (const text of [PLAN_SYSTEM_TEXT, CHAPTER_REPLAN_SYSTEM_TEXT]) {
    const lines = text.split("\n");
    const pressureIndex = lines.findIndex((line) => line.startsWith("- A pressure is a world force"));
    assert.equal(lines[pressureIndex + 1], pressureRule);
  }
  const knowsRule =
    "- Never write a lead, turn, or conclusion in which a person asks for or lacks what the input says they know.";
  const replanLines = REPLAN_SYSTEM_TEXT.split("\n");
  const replanSecretIndex = replanLines.findIndex((line) =>
    line.startsWith("- Only the main thread's secret"),
  );
  assert.equal(replanLines[replanSecretIndex + 1], knowsRule);
  const chapterLines = CHAPTER_REPLAN_SYSTEM_TEXT.split("\n");
  const chapterSecretIndex = chapterLines.findIndex((line) =>
    line.startsWith("- Only the main thread's secret"),
  );
  assert.equal(chapterLines[chapterSecretIndex + 1], knowsRule);
});

test("thread cast renders the People line in turn, conclusion, closing, and push directions and is omitted when empty", () => {
  const cast = [
    { name: "Mara", reason: "Holds the lock key" },
    { name: "Tobin", reason: "Waits by the ferry" },
  ];
  const mainPlan = plan({
    threads: [planThread("thread:1", { cast })],
  });
  const state = { ...snapshot(), plan: mainPlan };
  const base = {
    campaign: campaign(),
    snapshot: state,
    opening: false,
    recentTurns: [],
    action: { kind: "do", text: "Listen." },
    plan: mainPlan,
  };
  const narratorFor = (input) =>
    buildNarratorMessages(input)
      .map((message) => message.content)
      .join("\n");
  const people = "People: Mara — Holds the lock key; Tobin — Waits by the ferry. ";
  assert.equal(
    narratorFor({ ...base, direction: { kind: "main_beat", threadId: "thread:1", beat: "turn" } }).includes(
      `DIRECTION (thread thread:1 — turn): Thread thread:1 turn. ${people}Show this change of meaning now, where the player character is, through events they perceive.`,
    ),
    true,
  );
  assert.equal(
    narratorFor({
      ...base,
      direction: { kind: "main_beat", threadId: "thread:1", beat: "conclusion" },
    }).includes(
      `DIRECTION (thread thread:1 — conclusion approach): Thread thread:1 conclusion. ${people}Begin the approach to this decisive situation`,
    ),
    true,
  );
  assert.equal(
    narratorFor({ ...base, direction: { kind: "closing", threadId: "thread:1" } }).includes(
      `DIRECTION (thread thread:1 — conclusion): Thread thread:1 conclusion. ${people}The approach has begun.`,
    ),
    true,
  );
  assert.equal(
    narratorFor({ ...base, pushThreadId: "thread:1" }).includes(
      `DIRECTION (thread thread:1): Lead: Thread thread:1 lead. Contact: Thread thread:1 contact. ${people}Show one concrete, perceivable opportunity or sign from this thread. If one of these people has their own reason to act now, they may bring it, and the scene shows that reason. Do not decide the player character's actions.`,
    ),
    true,
  );

  const emptyPlan = plan({ threads: [planThread("thread:1")] });
  const emptyState = { ...snapshot(), plan: emptyPlan };
  const noPeople = narratorFor({
    ...base,
    snapshot: emptyState,
    plan: emptyPlan,
    direction: { kind: "closing", threadId: "thread:1" },
  });
  assert.equal(noPeople.includes("People: "), false);
  assert.equal(
    noPeople.includes(
      "DIRECTION (thread thread:1 — conclusion): Thread thread:1 conclusion. The approach has begun.",
    ),
    true,
  );
});

test("push adds up to two absent linked people with their own business, avoids duplicates, and caps the People line at four entries", () => {
  const pushPlan = plan({
    actCount: 10,
    threads: [
      planThread("thread:1"),
      planThread("thread:2", {
        inPlay: true,
        lead: "The side lead",
        contact: "npc:3",
        cast: [{ name: "Mara Vane", reason: "Keeps the gate" }],
      }),
    ],
  });
  const npcs = [
    { id: "npc:1", name: "Present One", knownToPlayer: true, status: "active", want: "Present want" },
    { id: "npc:2", name: "Mara Vane", knownToPlayer: true, status: "active", want: "Cast want" },
    {
      id: "npc:3",
      name: "Contact Person",
      knownToPlayer: true,
      status: "active",
      want: "Find the tide chart",
      nextAction: "Visit the lock",
    },
    { id: "npc:4", name: "Giver Person", knownToPlayer: true, status: "active", want: "Collect the toll" },
    { id: "npc:5", name: "Involved Person", knownToPlayer: true, status: "active", want: "Fifth want" },
    { id: "npc:6", name: "Quiet Person", knownToPlayer: true, status: "active" },
    { id: "npc:7", name: "Present Two", knownToPlayer: true, status: "active", want: "Present two want" },
  ];
  const quests = [
    {
      id: "quest:1",
      title: "Side work",
      kind: "side",
      status: "active",
      objective: "Try.",
      giverId: "npc:4",
      involvedIds: ["npc:5", "npc:6", "npc:7"],
      threadId: "thread:2",
      due: null,
      dueShownStoryPoint: null,
    },
  ];
  const state = {
    ...snapshot(),
    plan: pushPlan,
    npcs,
    quests,
    scene: { location: "River dock", presentIds: ["player", "npc:1", "npc:7"] },
  };
  const text = buildNarratorMessages({
    campaign: campaign(),
    snapshot: state,
    opening: false,
    recentTurns: [],
    action: { kind: "do", text: "Listen." },
    plan: pushPlan,
    pushThreadId: "thread:2",
  })
    .map((message) => message.content)
    .join("\n");
  const peopleLine =
    "People: Mara Vane — Keeps the gate; Contact Person — wants Find the tide chart; next: Visit the lock; Giver Person — wants Collect the toll. ";
  assert.equal(text.includes(`Contact: npc:3. ${peopleLine}Show one concrete`), true, text);
  assert.equal(text.includes("Involved Person —"), false);
  assert.equal(text.includes("Quiet Person —"), false);
  assert.equal(
    text.includes("Mara Vane — wants Cast want"),
    false,
    "a cast person resolved by name is not repeated as an absent person",
  );
  assert.equal(text.includes("Present One —"), false);

  const threeCastPlan = plan({
    actCount: 10,
    threads: [
      planThread("thread:1"),
      planThread("thread:2", {
        inPlay: true,
        lead: "The side lead",
        contact: "npc:3",
        cast: [
          { name: "Mara", reason: "Keeps the gate" },
          { name: "Tobin", reason: "Watches the river" },
          { name: "Nell", reason: "Holds the ledger" },
        ],
      }),
    ],
  });
  const cappedText = buildNarratorMessages({
    campaign: campaign(),
    snapshot: { ...state, plan: threeCastPlan },
    opening: false,
    recentTurns: [],
    action: { kind: "do", text: "Listen." },
    plan: threeCastPlan,
    pushThreadId: "thread:2",
  })
    .map((message) => message.content)
    .join("\n");
  assert.equal(
    cappedText.includes(
      "People: Mara — Keeps the gate; Tobin — Watches the river; Nell — Holds the ledger; Contact Person — wants Find the tide chart; next: Visit the lock. ",
    ),
    true,
  );
  assert.equal(cappedText.includes("Giver Person — wants Collect the toll. "), false);

  const longState = structuredClone(state);
  longState.npcs[2].want = "w".repeat(200);
  longState.npcs[2].nextAction = "n".repeat(200);
  longState.quests = [];
  const longText = buildNarratorMessages({
    campaign: campaign(),
    snapshot: longState,
    opening: false,
    recentTurns: [],
    action: { kind: "do", text: "Listen." },
    plan: pushPlan,
    pushThreadId: "thread:2",
  })
    .map((message) => message.content)
    .join("\n");
  assert.equal(
    longText.includes(`Contact Person — wants ${"w".repeat(120)}; next: ${"n".repeat(120)}. `),
    true,
  );
  assert.equal(longText.includes(`wants ${"w".repeat(121)}`), false);

  const closedQuestPlan = plan({
    actCount: 10,
    threads: [
      planThread("thread:1"),
      planThread("thread:2", { inPlay: true, lead: "The side lead", contact: undefined }),
    ],
  });
  const closedQuestText = buildNarratorMessages({
    campaign: campaign(),
    snapshot: {
      ...snapshot(),
      plan: closedQuestPlan,
      npcs: [
        { id: "npc:1", name: "Present One", knownToPlayer: true, status: "active" },
        {
          id: "npc:2",
          name: "Failed Person",
          knownToPlayer: true,
          status: "active",
          want: "Failed want",
        },
        {
          id: "npc:3",
          name: "Dormant Person",
          knownToPlayer: true,
          status: "inactive",
          want: "Dormant want",
        },
      ],
      quests: [
        {
          id: "quest:1",
          title: "Old work",
          kind: "side",
          status: "failed",
          objective: "Try.",
          giverId: "npc:2",
          involvedIds: [],
          threadId: "thread:2",
          due: null,
          dueShownStoryPoint: null,
        },
        {
          id: "quest:2",
          title: "Open work",
          kind: "side",
          status: "active",
          objective: "Try.",
          giverId: "npc:3",
          involvedIds: [],
          threadId: "thread:2",
          due: null,
          dueShownStoryPoint: null,
        },
      ],
      scene: { location: "River dock", presentIds: ["player", "npc:1"] },
    },
    opening: false,
    recentTurns: [],
    action: { kind: "do", text: "Listen." },
    plan: closedQuestPlan,
    pushThreadId: "thread:2",
  })
    .map((message) => message.content)
    .join("\n");
  assert.equal(closedQuestText.includes("Failed Person —"), false);
  assert.equal(closedQuestText.includes("Dormant Person —"), false);
  assert.equal(closedQuestText.includes("People: "), false);
});

test("Replan and chapter Replan render thread cast and the Absent people section in NPC ID order", () => {
  const castPlan = plan({
    threads: [
      planThread("thread:1", {
        cast: [{ name: "Mara", reason: "Holds the key", npcId: "npc:1" }],
      }),
      planThread("thread:2"),
    ],
  });
  const npcs = [
    { id: "npc:10", name: "Ten", status: "active", want: "Ten want" },
    { id: "npc:3", name: "Three", status: "active", nextAction: "Three next" },
    { id: "npc:1", name: "Present", status: "active", want: "Present want" },
    { id: "npc:2", name: "Two", want: "Two want" },
    { id: "npc:4", name: "Four", status: "inactive", want: "Four want", knows: ["fact"] },
    { id: "npc:5", name: "Five", status: "active", want: "Five want" },
    { id: "npc:6", name: "Six", status: "active", nextAction: "Six next" },
    { id: "npc:7", name: "Seven", status: "active", want: "Seven want" },
    { id: "npc:8", name: "Eight", status: "active", nextAction: "Eight next" },
    { id: "npc:9", name: "Nine", status: "active", want: "Nine want" },
  ];
  const openQuests = [
    {
      id: "quest:1",
      title: "Giver quest",
      status: "active",
      giverId: "npc:5",
      involvedIds: ["npc:6"],
    },
  ];
  const facts = [
    { text: "Owes the toll", kind: "promise", status: "active", aboutId: "npc:7" },
    { text: "Closed debt", kind: "debt", status: "closed", aboutId: "npc:9" },
  ];
  const present = [
    { id: "player", name: "Mira" },
    { id: "npc:1", name: "Present" },
  ];
  const users = [
    buildReplanMessages({
      ...knowsReplanInput(npcs, castPlan),
      scene: { location: "River dock", present },
      openQuests,
      facts,
    }),
    buildChapterReplanMessages({
      ...knowsChapterReplanInput(npcs, castPlan),
      scene: { location: "River dock", present },
      openQuests,
      facts,
    }),
  ];
  for (const messages of users) {
    const user = messages.at(-1).content;
    assert.equal(user.includes("cast: Mara — Holds the key [npc:1]"), true, user);
    const headerIndex = user.indexOf("Absent people with open business:\n");
    assert.ok(headerIndex >= 0, user);
    const sectionEnd = user.indexOf("\n\n", headerIndex);
    const section = user.slice(headerIndex, sectionEnd);
    assert.deepEqual(section.split("\n"), [
      "Absent people with open business:",
      "- npc:2: Two — wants Two want",
      "- npc:3: Three — next Three next",
      "- npc:5: Five — quest Giver quest; wants Five want",
      "- npc:6: Six — quest Giver quest; next Six next",
      "- npc:7: Seven — promise Owes the toll; wants Seven want",
      "- npc:8: Eight — next Eight next",
      "- npc:9: Nine — wants Nine want",
      "- npc:10: Ten — wants Ten want",
    ]);
  }

  const emptyInputs = [
    buildReplanMessages(knowsReplanInput([{ id: "npc:2", name: "Present" }], castPlan)),
    buildChapterReplanMessages(knowsChapterReplanInput([{ id: "npc:2", name: "Present" }], castPlan)),
  ];
  for (const messages of emptyInputs) {
    const user = messages.at(-1).content;
    assert.equal(user.includes("Absent people with open business:"), false);
  }

  const replanFit = fitReplanMessages(
    {
      ...knowsReplanInput(npcs, castPlan),
      scene: { location: "River dock", present },
      openQuests,
      facts,
    },
    { maxTokens: 1 },
  );
  const replanCuts = replanFit.cuts;
  assert.ok(
    replanCuts.indexOf("replan:omit_knows") < replanCuts.indexOf("replan:omit_absent_people") &&
      replanCuts.indexOf("replan:omit_absent_people") <
        replanCuts.findIndex(
          (cut) => cut === "replan:omit_side_secret_contact" || cut === "replan:omit_main_secret",
        ),
    JSON.stringify(replanCuts),
  );
  const chapterFit = fitChapterReplanMessages(
    {
      ...knowsChapterReplanInput(npcs, castPlan),
      scene: { location: "River dock", present },
      openQuests,
      facts,
    },
    { maxTokens: 1 },
  );
  const chapterCuts = chapterFit.cuts;
  assert.ok(
    chapterCuts.indexOf("chapter_replan:omit_knows") <
      chapterCuts.indexOf("chapter_replan:omit_absent_people") &&
      chapterCuts.indexOf("chapter_replan:omit_absent_people") <
        chapterCuts.indexOf("chapter_replan:omit_thread_detail"),
    JSON.stringify(chapterCuts),
  );
});

test("cast system texts place the rule, shape, and entrance line exactly", () => {
  const castRule =
    "- cast: 0-3 people per thread who drive its turn or conclusion, {name, reason, npcId?}: reason says where they are in this stretch of the story and why. Reuse a listed person before inventing one. The conclusion is a situation, not a place.";
  const shape = ',"cast"?:[{"name":string,"reason":string,"npcId"?:string}]';
  const planLines = PLAN_SYSTEM_TEXT.split("\n");
  const planNpcIndex = planLines.findIndex((line) => line.startsWith("- Do not create NPCs"));
  assert.equal(
    planLines[planNpcIndex - 1],
    "- storyChapters: 2 to 4, the chapter in which the hook is answered. The main thread's turn and conclusion are the road to that answer; later chapters pay it off and do not deepen it.",
  );
  assert.equal(planLines[planNpcIndex - 2], castRule);
  assert.equal(PLAN_SYSTEM_TEXT.includes(`"conclusion":string${shape}}`), true);
  const replanLines = REPLAN_SYSTEM_TEXT.split("\n");
  const replanTitlesIndex = replanLines.findIndex((line) => line.startsWith("- Keep titles and objectives"));
  assert.equal(replanLines[replanTitlesIndex - 1], castRule);
  assert.equal(REPLAN_SYSTEM_TEXT.includes(`"conclusion"?:string${shape}}]}`), true);
  const chapterLines = CHAPTER_REPLAN_SYSTEM_TEXT.split("\n");
  const chapterNpcIndex = chapterLines.findIndex((line) => line.startsWith("- Do not create NPCs"));
  assert.equal(chapterLines[chapterNpcIndex - 1], castRule);
  assert.equal(CHAPTER_REPLAN_SYSTEM_TEXT.includes(`"conclusion":string${shape}}`), true);
  const narratorLines = NARRATOR_SYSTEM_TEMPLATE.split("\n");
  const personIndex = narratorLines.findIndex((line) => line.startsWith("- Max one new foreground person"));
  assert.equal(
    narratorLines[personIndex + 1],
    "- A person may arrive suddenly, but show why they are at that place.",
  );
});

test("the knows section treats a thread cast link like a thread contact", () => {
  const castKnowsPlan = plan({
    threads: [
      planThread("thread:1"),
      planThread("thread:2", {
        contact: "Nobody",
        cast: [{ name: "Cast Linked", reason: "At the dock" }],
      }),
    ],
  });
  const npcs = [
    { id: "npc:1", name: "Lower", knows: ["lower fact"] },
    { id: "npc:5", name: "Cast Linked", knows: ["cast fact"] },
    { id: "npc:9", name: "Higher", knows: ["higher fact"] },
  ];
  for (const messages of [
    buildReplanMessages(knowsReplanInput(npcs, castKnowsPlan)),
    buildChapterReplanMessages(knowsChapterReplanInput(npcs, castKnowsPlan)),
  ]) {
    const user = messages.at(-1).content;
    const headerIndex = user.indexOf("What people know (from records):\n");
    const sectionEnd = user.indexOf("\n\n", headerIndex);
    const section = user.slice(headerIndex, sectionEnd);
    assert.deepEqual(section.split("\n"), [
      "What people know (from records):",
      "- Cast Linked: knows: cast fact",
      "- Higher: knows: higher fact",
      "- Lower: knows: lower fact",
    ]);
  }
});

test("chapter Replan prompt carries the story phase line and story choices", () => {
  const nonFinalInput = knowsChapterReplanInput(
    [],
    plan({ chapter: 2, storyStartChapter: 1, storyChapters: 3 }),
  );
  const nonFinal = buildChapterReplanMessages({
    ...nonFinalInput,
    storyChoices: [
      { chapter: 1, choice: "Opened the gate." },
      { chapter: 2, choice: "Left the gate open." },
    ],
  }).at(-1).content;
  assert.ok(nonFinal.includes("Chapter 2 of 3 in this story: the new main thread answers part of the hook."));
  assert.ok(
    nonFinal.includes(
      "Choices so far in this story: chapter 1: Opened the gate.; chapter 2: Left the gate open.",
    ),
  );
  const noChoices = buildChapterReplanMessages(nonFinalInput).at(-1).content;
  assert.equal(noChoices.includes("Choices so far in this story:"), false);
  const finalInput = knowsChapterReplanInput(
    [],
    plan({ chapter: 4, storyStartChapter: 2, storyChapters: 3 }),
  );
  const finalText = buildChapterReplanMessages(finalInput).at(-1).content;
  assert.ok(
    finalText.includes(
      "Final chapter of this story (3 of 3): the new main thread's conclusion answers the hook, and its secret is the hook's answer.",
    ),
  );
  assert.equal(finalText.includes("in this story: the new main thread answers part"), false);
});

test("story-end texts appear on aftermath, world_resolves, Roll, Back off, and instant-act paths", () => {
  const build = (input) =>
    buildNarratorMessages({
      campaign: campaign(),
      opening: false,
      recentTurns: [],
      ...input,
    })
      .map((message) => message.content)
      .join("\n");
  const finalPlan = (overrides = {}) =>
    plan({ chapter: 3, storyStartChapter: 1, storyChapters: 3, hook: "WHO_ANSWERED", ...overrides });
  const pendingPlan = finalPlan({
    mainVacant: true,
    pendingChapterEnd: "thread:1",
    closeHow: "You spared the heir.",
  });
  const pendingState = snapshot({ plan: pendingPlan });
  const aftermath = build({
    snapshot: pendingState,
    action: { kind: "do", text: "Wait." },
    plan: pendingPlan,
    direction: { kind: "aftermath" },
  });
  const storyEndDirection =
    "DIRECTION (story end): The player character settled it: You spared the heir. This ends the story. Show the answer to its central question (WHO_ANSWERED) through the people this choice touched and what it sets in motion. Then, if nothing here still needs the player character, cut forward: say where they go and how much time passes (days are fine), and end on a quiet moment where they are free to act. Do not start a new problem or decide the player character's actions.";
  assert.equal(aftermath.split(storyEndDirection).length - 1, 1);
  assert.equal(aftermath.includes("DIRECTION (aftermath)"), false);

  const storyEndLine =
    "STORY END: This turn ends the story. Show the answer to its central question (WHO_ANSWERED) through what happens now and the people it touches. Do not start a new problem or decide the player character's actions.";
  const worldResolvesPlan = finalPlan();
  const worldResolves = build({
    snapshot: snapshot({ plan: worldResolvesPlan }),
    action: { kind: "do", text: "Watch." },
    plan: worldResolvesPlan,
    direction: { kind: "world_resolves", threadId: "thread:1" },
  });
  assert.equal(worldResolves.split(storyEndLine).length - 1, 1);
  const midPlan = plan({
    chapter: 2,
    storyStartChapter: 1,
    storyChapters: 3,
    hook: "WHO_ANSWERED",
    mainVacant: true,
    pendingChapterEnd: "thread:1",
  });
  const midState = snapshot({ plan: midPlan });
  const midWorldResolves = build({
    snapshot: snapshot({
      plan: plan({ chapter: 2, storyStartChapter: 1, storyChapters: 3, hook: "WHO_ANSWERED" }),
    }),
    action: { kind: "do", text: "Watch." },
    plan: plan({ chapter: 2, storyStartChapter: 1, storyChapters: 3, hook: "WHO_ANSWERED" }),
    direction: { kind: "world_resolves", threadId: "thread:1" },
  });
  assert.equal(midWorldResolves.includes("STORY END:"), false);
  const result = { dice: [12], total: 12, band: "success" };
  const paths = [
    ["roll", { roll: { offer: OFFER, result } }],
    ["back_off", { backOff: { offer: OFFER } }],
    [
      "instant",
      { action: { kind: "do", text: "Cross." }, roll: { offer: OFFER, result }, checkOffer: OFFER },
    ],
  ];
  for (const [name, extra] of paths) {
    const text = build({ snapshot: pendingState, plan: pendingPlan, ...extra });
    assert.equal(text.split(storyEndLine).length - 1, 1, name);
  }
  const midRoll = build({
    snapshot: midState,
    plan: midPlan,
    roll: { offer: OFFER, result },
  });
  assert.equal(midRoll.includes("STORY END:"), false);
});

test("Story Plan system text keeps one child-safety line, exact lengths, and the new_story direction text", () => {
  assert.equal(STORY_PLAN_SYSTEM_BLOCK.length, 1154);
  assert.equal(STORY_PLAN_SYSTEM_TEXT.length, 5496);
  assert.ok(STORY_PLAN_SYSTEM_TEXT.length <= PROMPT_SYSTEM_CAPS.storyPlan);
  assert.equal(PLAN_SYSTEM_TEXT.split(CHILD_SAFETY_RULE).length - 1, 1);
  assert.equal(STORY_PLAN_SYSTEM_TEXT.split(CHILD_SAFETY_RULE).length - 1, 1);
  assert.equal(STORY_PLAN_SYSTEM_TEXT.endsWith(`\n\n${CHILD_SAFETY_RULE}`), true);
  const core = PLAN_SYSTEM_TEXT.slice(0, PLAN_SYSTEM_TEXT.length - CHILD_SAFETY_RULE.length - 2);
  assert.equal(STORY_PLAN_SYSTEM_TEXT, `${core}\n\n${STORY_PLAN_SYSTEM_BLOCK}\n\n${CHILD_SAFETY_RULE}`);
  assert.equal(STORY_PLAN_SYSTEM_TEXT.startsWith(core), true);
  assert.equal(STORY_PLAN_SYSTEM_BLOCK.startsWith("NEW STORY\n- The last story is complete."), true);
  const blockLines = STORY_PLAN_SYSTEM_BLOCK.split("\n");
  const growIndex = blockLines.findIndex((line) =>
    line.endsWith("the new main thread is a different problem."),
  );
  assert.equal(blockLines[growIndex + 1].startsWith("- opening is where the player character is"), true);
  const openingIndex = blockLines.findIndex((line) =>
    line.startsWith("- opening is where the player character is"),
  );
  assert.equal(
    blockLines[openingIndex + 1],
    "- The player character stays where the current action leaves them; the opening never moves them elsewhere.",
  );
  const peopleIndex = blockLines.findIndex((line) =>
    line.startsWith("- Reuse listed people before inventing new ones."),
  );
  assert.equal(blockLines[peopleIndex].endsWith("Open quests carry over."), true);
  assert.equal(STORY_PLAN_SYSTEM_BLOCK.includes("not an open quest from the last story"), false);
  assert.equal(STORY_PLAN_SYSTEM_BLOCK.includes("do not restate them as threads"), false);

  assert.equal(NEW_STORY_DIRECTION_PREFIX.length + NEW_STORY_DIRECTION_SUFFIX.length, 281);
  const exactDirection =
    "DIRECTION (new story): A new story begins. Answer the player's action first, where it leads. Then show the first sign of the new main thread from there, at a distance or passing by: OPENING_SIGN. Do not show its people or objects up close yet, and do not decide the player character's actions.";
  assert.equal(newStoryDirectionText("OPENING_SIGN"), exactDirection);
  assert.equal(exactDirection.length, 281 + "OPENING_SIGN".length);
  const storyPlan = plan({
    chapter: 4,
    story: 2,
    storyStartChapter: 4,
    storyChapters: 3,
    opening: "OPENING_SIGN",
    hook: "NEW_HOOK",
  });
  const narrator = buildNarratorMessages({
    campaign: campaign(),
    opening: false,
    recentTurns: [],
    snapshot: snapshot({ plan: storyPlan }),
    plan: storyPlan,
    action: { kind: "do", text: "Wait." },
    direction: { kind: "new_story" },
  })
    .map((message) => message.content)
    .join("\n");
  assert.equal(narrator.split(exactDirection).length - 1, 1);
  assert.equal(narrator.includes("DIRECTION (thread"), false);
  assert.equal(narrator.includes("STORY END:"), false);
});

test("Story Plan prompt renders the designed input order, limits, and cut ladder", () => {
  const storyPlan = plan({
    chapter: 4,
    story: 1,
    storyStartChapter: 1,
    storyChapters: 3,
    mainVacant: true,
    hook: "OLD_HOOK",
    threads: [
      planThread("thread:2", { title: "Old side", inPlay: true, secret: "OLD_SIDE_SECRET" }),
      planThread("thread:3", { title: "Old dormant", inPlay: false }),
    ],
  });
  const npcs = [
    { id: "npc:1", name: "Low", role: "Clerk", want: "Keep the ledger." },
    { id: "npc:4", name: "Guest", role: "Sailor", want: "Find a boat." },
    { id: "npc:5", name: "Giver", role: "Merchant", want: "Open the road." },
    { id: "npc:6", name: "Present One", role: "Guide", want: "Leave town.", knows: ["secret one"] },
    { id: "npc:7", name: "Present Two", role: "Guard", want: "Hold the gate.", knows: ["secret two"] },
    {
      id: "npc:8",
      name: "Inactive Person",
      status: "inactive",
      role: "Retired",
      want: "Rest.",
    },
    {
      id: "npc:9",
      name: "Stranger",
      knownToPlayer: false,
      status: "active",
      role: "Sailor",
      want: "Find work.",
    },
  ];
  const openQuests = [
    {
      id: "quest:1",
      title: "Open the road",
      status: "active",
      objective: "Clear the pass.",
      giverId: "npc:5",
      involvedIds: ["npc:5"],
    },
    { id: "quest:2", title: "Old done", status: "resolved", objective: "Done.", involvedIds: [] },
  ];
  const facts = [
    { id: "fact:1", text: "Scene clue.", kind: "clue", status: "active" },
    { id: "fact:2", text: "Trade clue.", kind: "clue", status: "active", aboutId: "npc:1" },
    { id: "fact:3", text: "Closed fact.", kind: "promise", status: "closed" },
    { id: "fact:4", text: "Carried knife.", kind: "possession", status: "active" },
    { id: "fact:5", text: "Old promise.", kind: "promise", status: "active", aboutId: "npc:5" },
    ...Array.from({ length: 18 }, (_, index) => ({
      id: `fact:${10 + index}`,
      text: `Promise ${index + 1}.`,
      kind: "promise",
      status: "active",
    })),
  ];
  const input = {
    campaign: campaign({ traits: { strengths: ["charm", "trickery"], weakness: null } }),
    plan: storyPlan,
    scene: {
      location: "River dock",
      present: [
        { id: "player", name: "Mira" },
        { id: "npc:6", name: "Present One" },
        { id: "npc:7", name: "Present Two" },
      ],
    },
    time: { day: 9, part: "evening" },
    npcs,
    facts,
    openQuests,
    storyChoices: [
      { chapter: 1, choice: "Opened the gate." },
      { chapter: 2, choice: "Left it open." },
    ],
    recaps: [
      { storyPoint: 37, recap: "Recap thirty-seven." },
      { storyPoint: 38, recap: "Recap thirty-eight." },
      { storyPoint: 39, recap: "Recap thirty-nine." },
      { storyPoint: 40, recap: "Recap forty." },
    ],
    action: { kind: "say", text: "What now?" },
  };
  const messages = buildStoryPlanMessages(input);
  assert.equal(messages[0].role, "system");
  assert.equal(messages[0].content, STORY_PLAN_SYSTEM_TEXT);
  assert.equal(messages[1].role, "user");
  assert.ok(messages[1].content.startsWith("Campaign setup:"));
  const user = messages.at(-1).content;
  const orderedParts = [
    "Character traits: strengths: charm, trickery; weakness: none",
    "Previous story hook:\nOLD_HOOK",
    "Choices in that story: chapter 1: Opened the gate.; chapter 2: Left it open.",
    [
      "Known people:",
      "- npc:6: Present One — role: Guide; wants Leave town.",
      "- npc:7: Present Two — role: Guard; wants Hold the gate.",
      "- npc:5: Giver — role: Merchant; wants Open the road.",
      "- npc:9: Stranger (not met) — role: Sailor; wants Find work.",
      "- npc:4: Guest — role: Sailor; wants Find a boat.",
      "- npc:1: Low — role: Clerk; wants Keep the ledger.",
    ].join("\n"),
    "What people know (from records):\n- Present Two: knows: secret two\n- Present One: knows: secret one",
    "Open quests:\n- quest:1: Open the road (active) | Clear the pass.",
    "Active lasting facts (newest 20):",
    "Carrying (complete list): Carried knife.",
    "Recent recaps:\n- 37: Recap thirty-seven.\n- 38: Recap thirty-eight.\n- 39: Recap thirty-nine.\n- 40: Recap forty.",
    "Time: Day 9, evening\nScene: River dock\nPresent: player: Mira, npc:6: Present One, npc:7: Present Two",
    "CURRENT PLAYER ACTION (Say): What now?",
  ];
  let lastIndex = -1;
  for (const part of orderedParts) {
    const index = user.indexOf(part);
    assert.ok(index > lastIndex, `${part} after ${lastIndex}`);
    lastIndex = index;
  }
  assert.equal(user.includes("Inactive Person"), false, "inactive NPCs are skipped");
  assert.equal(user.includes("- npc:8:"), false);
  assert.equal(user.includes("- scene: Scene clue."), false, "scene-scoped clues are omitted");
  assert.equal(user.includes("- promise: Closed fact."), false, "closed facts are omitted");
  assert.equal(
    user.includes("- possession: Carried knife."),
    false,
    "possession facts appear only in Carrying",
  );
  assert.equal(user.includes("- clue: Trade clue. (about npc:1)"), true);
  assert.equal(user.includes("- promise: Old promise. (about npc:5)"), true);
  assert.equal(user.includes("- promise: Promise 18."), true);
  const factsHeader = user.indexOf("Active lasting facts (newest 20):");
  const factsEnd = user.indexOf("\n\n", factsHeader);
  assert.equal(user.slice(factsHeader, factsEnd).split("\n").length, 21);
  const oldThreadsHeader = user.indexOf("Old side threads:");
  assert.ok(oldThreadsHeader >= 0 && oldThreadsHeader < user.indexOf("Recent recaps:"));
  const oldThreads = user.slice(oldThreadsHeader, user.indexOf("\n\n", oldThreadsHeader));
  assert.ok(oldThreads.includes("- thread:2: Old side"));
  assert.ok(oldThreads.includes("OLD_SIDE_SECRET"));
  assert.equal(oldThreads.includes("thread:3"), false, "non-in-play threads are omitted");
  assert.equal(user.includes("Old dormant"), false);

  const moreFacts = [
    ...facts,
    ...Array.from({ length: 10 }, (_, index) => ({
      id: `fact:${100 + index}`,
      text: `Newer ${index + 1}.`,
      kind: "promise",
      status: "active",
    })),
  ];
  const capped = buildStoryPlanMessages({ ...input, facts: moreFacts }).at(-1).content;
  const cappedHeader = capped.indexOf("Active lasting facts (newest 20):");
  const cappedSection = capped.slice(cappedHeader, capped.indexOf("\n\n", cappedHeader));
  assert.equal(cappedSection.split("\n").length, 21);
  assert.ok(cappedSection.includes("- promise: Newer 10."));
  assert.equal(cappedSection.includes("Old promise."), false, "the oldest lasting fact drops over 20");

  const fit = fitStoryPlanMessages(input, { maxTokens: 1 });
  assert.equal(fit.ok, false);
  const recapCut = fit.cuts.lastIndexOf("story_plan:drop_oldest_recap");
  const knowsCut = fit.cuts.indexOf("story_plan:omit_knows");
  const threadCut = fit.cuts.indexOf("story_plan:omit_thread_detail");
  assert.ok(recapCut >= 0 && knowsCut > recapCut && threadCut > knowsCut, JSON.stringify(fit.cuts));
  assert.ok(fitStoryPlanMessages(input, { maxTokens: 8000 }).ok);
});

const SAY_COVERED_REMINDER =
  "The player's words are already shown above your prose; do not write them again, in full or reworded.";
const CARRYING_SUFFIX = "Others see these only when shown or handled in front of them.";

test("Say reminder sits right after current Say actionLine in plain, paused, and instant branches only", () => {
  const campaignDoc = campaign();
  const state = snapshot();
  const pausedOffer = checkTierFields("risky", {
    stake: "Convince the keeper",
    onMiss: "The keeper refuses",
    backOff: "allowed",
    onBackOff: "The keeper closes the window",
  });
  const easyOffer = checkTierFields("easy", {
    stake: "Ask about the bell",
    onMiss: "A bystander frowns",
  });
  const baseInput = { campaign: campaignDoc, snapshot: state, opening: false, recentTurns: [] };

  // Plain Say.
  const plainAction = { kind: "say", text: "Ask about the bell." };
  const plainLines = buildNarratorMessages({ ...baseInput, action: plainAction })
    .at(-1)
    .content.split("\n");
  const plainActionIndex = plainLines.indexOf("PLAYER ACTION (Say): Ask about the bell.");
  assert.ok(plainActionIndex >= 0);
  assert.equal(plainLines[plainActionIndex + 1], SAY_COVERED_REMINDER);

  // Paused-offer Say: immediately after actionLine and before ROLL NEEDED.
  for (const backOff of ["allowed", "none"]) {
    const offer = { ...pausedOffer, backOff };
    const messages = buildNarratorMessages({
      ...baseInput,
      action: plainAction,
      checkOffer: offer,
    });
    const finalText = messages.at(-1).content;
    const lines = finalText.split("\n");
    const actionIndex = lines.indexOf("PLAYER ACTION (Say): Ask about the bell.");
    const rollIndex = lines.findIndex((line) => line.startsWith("ROLL NEEDED: Convince the keeper."));
    assert.ok(actionIndex >= 0 && rollIndex > actionIndex, `${backOff}: action before ROLL NEEDED`);
    assert.equal(lines[actionIndex + 1], SAY_COVERED_REMINDER, `${backOff}: reminder after action`);
    assert.equal(rollIndex, actionIndex + 3, `${backOff}: reminder sits before ROLL NEEDED`);
    assert.equal(lines[actionIndex + 2], "", `${backOff}: blank line before ROLL NEEDED`);
    assert.equal(finalText.split(SAY_COVERED_REMINDER).length - 1, 1, `${backOff}: one reminder`);
    assert.equal(messages[0].content.includes(SAY_COVERED_REMINDER), false);

    // Reminder stays in the never-cut final block.
    const impossible = fitNarratorMessages({ ...baseInput, action: plainAction, checkOffer: offer }, 1);
    assert.equal(impossible.ok, false);
    const tight = fitNarratorMessages(
      { ...baseInput, action: plainAction, checkOffer: offer },
      impossible.tokens,
    );
    assert.equal(tight.ok, true, `${backOff}: tight fit ok`);
    assert.ok(
      tight.messages
        .at(-1)
        .content.includes(`PLAYER ACTION (Say): Ask about the bell.\n${SAY_COVERED_REMINDER}`),
      `${backOff}: reminder survives tight fit`,
    );
  }

  // Instant-roll Say.
  const instantMessages = buildNarratorMessages({
    ...baseInput,
    action: plainAction,
    roll: { offer: easyOffer, result: { dice: [4], total: 4, band: "success" } },
    checkOffer: easyOffer,
  });
  const instantLines = instantMessages.at(-1).content.split("\n");
  const instantActionIndex = instantLines.indexOf("PLAYER ACTION (Say): Ask about the bell.");
  assert.ok(instantActionIndex >= 0);
  assert.equal(instantLines[instantActionIndex + 1], SAY_COVERED_REMINDER);
  assert.equal(instantLines[instantActionIndex + 2], "RESULT (established): Success");
  assert.equal(instantMessages.at(-1).content.includes("ROLL NEEDED"), false);

  // Never on Do (plain, paused, instant), Roll, Back off, opening, or a bare continue.
  const doAction = { kind: "do", text: "Ring the bell." };
  const nonSayInputs = [
    { ...baseInput, action: doAction },
    { ...baseInput, action: doAction, checkOffer: pausedOffer },
    {
      ...baseInput,
      action: doAction,
      roll: { offer: easyOffer, result: { dice: [4], total: 4, band: "success" } },
      checkOffer: easyOffer,
    },
    { ...baseInput, roll: { offer: pausedOffer, result: { dice: [2], total: 2, band: "miss" } } },
    { ...baseInput, backOff: { offer: pausedOffer } },
    {
      ...baseInput,
      opening: true,
      plan: state.plan,
      snapshot: createEmptyWorldSnapshot({ rngKey: SEED, storyPoint: 1, rulesVersion: SAVE_VERSION }),
    },
  ];
  for (const [index, input] of nonSayInputs.entries()) {
    const text = buildNarratorMessages(input)
      .map((message) => message.content)
      .join("\n");
    assert.equal(text.includes(SAY_COVERED_REMINDER), false, `non-Say case ${index} has no reminder`);
  }

  // Never in history: prior Say turns never gain the reminder, even on a current Say turn.
  const historySayTurns = [1, 2, 3, 4].map((storyPoint) => ({
    storyPoint,
    action: { kind: "say", text: `Earlier words ${storyPoint}.` },
    prose: `Earlier reply ${storyPoint}.`,
    recap: `Earlier recap ${storyPoint}.`,
  }));
  const doWithSayHistory = buildNarratorMessages({
    ...baseInput,
    recentTurns: historySayTurns,
    action: doAction,
  });
  assert.equal(
    doWithSayHistory
      .map((message) => message.content)
      .join("\n")
      .includes(SAY_COVERED_REMINDER),
    false,
    "history Say lines do not add reminders on a Do turn",
  );
  const sayWithSayHistory = buildNarratorMessages({
    ...baseInput,
    recentTurns: historySayTurns,
    action: plainAction,
  });
  assert.equal(
    sayWithSayHistory.filter((message) => message.content.includes(SAY_COVERED_REMINDER)).length,
    1,
    "reminder appears only once in final block",
  );
  assert.equal(sayWithSayHistory.at(-1).content.includes(SAY_COVERED_REMINDER), true);
  for (const message of sayWithSayHistory.slice(0, -1)) {
    assert.equal(message.content.includes(SAY_COVERED_REMINDER), false);
    if (message.content.startsWith("PLAYER ACTION (Say):")) {
      assert.match(message.content, /^PLAYER ACTION \(Say\): Earlier words \d+\.$/u);
    }
  }
});

test("knows: none recorded shows only on full-mode present NPCs with empty stored knows, never cap-trimmed or Records", () => {
  const campaignDoc = campaign();
  const trimmedStored = "k".repeat(120);
  const presentOtherItems = Array.from({ length: 8 }, (_, index) => `${index}-${"q".repeat(118)}`);
  const state = snapshot();
  state.npcs = [
    {
      id: "npc:1",
      name: "Tobin",
      knownToPlayer: true,
      status: "active",
      speech: "Gruff",
      want: "Keep the dock quiet",
      knows: [],
    },
    {
      id: "npc:2",
      name: "Mara",
      knownToPlayer: true,
      status: "active",
      // Omitted knows field entirely.
    },
    {
      id: "npc:4",
      name: "Sella",
      knownToPlayer: true,
      status: "active",
      // Present with 1 stored item, first in tier 2 so capKnowsLists trims it
      // to 0 rendered items and stops as soon as total drops under 1,000.
      knows: [trimmedStored],
    },
    {
      id: "npc:3",
      name: "Bram",
      knownToPlayer: true,
      status: "active",
      knows: ["Nell's name"],
    },
    {
      id: "npc:5",
      name: "Corin",
      knownToPlayer: true,
      status: "active",
      // Present with 8 long items so Sella's 120-point item must drop first.
      knows: presentOtherItems,
    },
    {
      id: "npc:6",
      name: "Dara",
      knownToPlayer: true,
      status: "active",
      // Absent but named in the current action; full mode, must not get the marker.
      knows: [],
    },
    {
      id: "npc:7",
      name: "Edda",
      knownToPlayer: true,
      status: "active",
      // Absent recent-present with empty knows; must not get the marker.
      knows: [],
    },
    {
      id: "npc:8",
      name: "Fenn",
      knownToPlayer: true,
      status: "inactive",
      // Inactive full-mode but absent NPC; must not get the marker.
    },
  ];
  // Tier-2 stored text is 120 + 2 + 11 + 974 = 1,107 code points. Dropping Sella's
  // 120-point item plus separator leaves 11 + 974 = 985, so only her list empties.
  state.scene = {
    location: "River dock",
    presentIds: ["player", "npc:1", "npc:2", "npc:3", "npc:4", "npc:5"],
  };
  const narrator = buildNarratorMessages({
    campaign: campaignDoc,
    snapshot: state,
    opening: false,
    recentTurns: [],
    action: { kind: "say", text: "Ask Dara about the ferry." },
    recentPresentIds: ["player", "npc:7"],
  }).at(-1).content;
  const peopleLines = narrator
    .split("\n")
    .filter((line) => line.startsWith("- ") && line.includes("status "));

  const lineFor = (name) => peopleLines.find((line) => line.startsWith(`- ${name} (`));
  const tobinLine = lineFor("Tobin");
  assert.ok(tobinLine);
  assert.ok(
    tobinLine.includes("speaks: Gruff; knows: none recorded; wants: Keep the dock quiet"),
    `Tobin marker in knows slot: ${tobinLine}`,
  );
  assert.equal(
    lineFor("Mara").includes("knows: none recorded"),
    true,
    "undefined stored knows on present NPC gets marker",
  );
  assert.equal(
    lineFor("Bram").includes("knows: Nell's name"),
    true,
    "present NPC with stored knows keeps them",
  );
  assert.equal(lineFor("Bram").includes("none recorded"), false);

  // npc:4's stored item was cap-trimmed to empty: its token is absent, yet it must NOT get the marker.
  assert.equal(narrator.includes(trimmedStored), false, "npc:4 item was trimmed by cap");
  assert.ok(lineFor("Corin").includes(presentOtherItems[7]), "npc:5 list still renders");
  assert.equal(lineFor("Sella").includes("knows:"), false, `trimmed list has no knows: ${lineFor("Sella")}`);
  assert.equal(lineFor("Sella").includes("none recorded"), false, "cap-trimmed list never gets marker");

  // Absent named, recent-present, and inactive NPCs never get the marker.
  for (const name of ["Dara", "Edda", "Fenn"]) {
    const line = lineFor(name);
    assert.ok(line, `${name} line present`);
    assert.equal(line.includes("none recorded"), false, `${name} is not present: no marker`);
  }
  assert.equal(
    peopleLines.filter((line) => line.includes("knows: none recorded")).length,
    2,
    "exactly the two present empty-knows NPCs get the marker",
  );

  // Records, Decision, and Replan user texts never show the marker.
  const records = buildRecordsMessages({
    kind: "records",
    campaign: campaignDoc,
    snapshot: state,
    opening: false,
    prose: "Rain falls.",
    action: { kind: "say", text: "Ask Dara about the ferry." },
  }).at(-1).content;
  assert.equal(records.includes("none recorded"), false, "Records never shows none recorded");
  assert.match(records, /knows: Nell's name/u, "Records still shows stored knows");

  const decision = buildDecisionMessages({
    kind: "decision",
    campaign: campaignDoc,
    snapshot: state,
    recentTurns: [],
    action: { kind: "say", text: "Ask Dara about the ferry." },
  }).at(-1).content;
  assert.equal(decision.includes("none recorded"), false, "Decision never shows none recorded");
});

test("Narrator Carrying suffix is on the same line after Scene and before scenery, and only in Narrator", () => {
  const campaignDoc = campaign();
  const state = snapshot({
    facts: [
      ...snapshot().facts,
      {
        id: "fact:6",
        text: "a brass lantern.",
        kind: "possession",
        status: "active",
        due: null,
        dueShownStoryPoint: null,
      },
      {
        id: "fact:7",
        text: "a coil of rope.",
        kind: "possession",
        status: "active",
        due: null,
        dueShownStoryPoint: null,
      },
    ],
  });
  const baseCarrying = carryingLine(state);
  const expectedNarratorCarrying = `${baseCarrying} ${CARRYING_SUFFIX}`;
  const input = {
    campaign: campaignDoc,
    snapshot: state,
    opening: false,
    recentTurns: [],
    action: { kind: "do", text: "Look around." },
    openingScenery: true,
  };
  const lines = buildNarratorMessages(input).at(-1).content.split("\n");
  const sceneIndex = lines.findIndex((line) => line.startsWith("Scene: River dock."));
  assert.ok(sceneIndex > 0);
  assert.equal(lines[sceneIndex + 1], expectedNarratorCarrying);
  assert.equal(lines[sceneIndex + 2], OPENING_SCENERY_HEADER, "no separate Carrying suffix line");
  assert.equal(lines.filter((line) => line.includes(CARRYING_SUFFIX)).length, 1);

  // Carrying line with its suffix is never-cut core.
  const impossible = fitNarratorMessages(input, 1);
  assert.equal(impossible.ok, false);
  const tight = fitNarratorMessages(input, impossible.tokens);
  assert.equal(tight.ok, true);
  assert.ok(tight.messages.at(-1).content.split("\n").includes(expectedNarratorCarrying));

  // Records keeps recordsCarryingLine without the Narrator suffix.
  const recordsLines = buildRecordsMessages({
    kind: "records",
    campaign: campaignDoc,
    snapshot: state,
    opening: false,
    prose: "You look around.",
    action: { kind: "do", text: "Look around." },
  })
    .at(-1)
    .content.split("\n");
  assert.ok(recordsLines.includes(recordsCarryingLine(state)));
  assert.equal(
    recordsLines.some((line) => line.includes(CARRYING_SUFFIX)),
    false,
  );

  // Decision keeps carryingLine without the Narrator suffix.
  const decisionLines = buildDecisionMessages({
    kind: "decision",
    campaign: campaignDoc,
    snapshot: state,
    recentTurns: [],
    action: { kind: "do", text: "Look around." },
  })
    .at(-1)
    .content.split("\n");
  assert.ok(decisionLines.includes(baseCarrying));
  assert.equal(
    decisionLines.some((line) => line.includes(CARRYING_SUFFIX)),
    false,
  );

  // Opening Narrator has no Carrying line or suffix.
  const openingText = buildNarratorMessages({
    campaign: campaignDoc,
    snapshot: createEmptyWorldSnapshot({ rngKey: SEED, storyPoint: 1, rulesVersion: SAVE_VERSION }),
    opening: true,
    recentTurns: [],
    plan: state.plan,
  }).at(-1).content;
  assert.equal(openingText.includes("Carrying (complete list)"), false);
  assert.equal(openingText.includes(CARRYING_SUFFIX), false);
});

test("Narration knowledge, ending, and Records rules match their exact text with safety rule last", () => {
  const knowledgeRule =
    "- Track who knows what. Each person knows their trade and past, common talk and news of their place, their knows list, what they see now, and what happened in front of them, including what they said; GM notes, Carrying, and Facts are not their knowledge. A person may voice a guess from something visible, as a guess; never sure knowledge of hidden things or events they did not witness. Outside dialogue, say what happens; avoid perhaps or maybe.";
  const endingRule =
    '- End where the player can act: a person expects an answer, something is within reach, or a choice is visible. In your own narration, never tell the player what to do or whom to ask: no recalled advice or suggested next step, and recall only words said on screen. Characters may say what they think in their own voice. Do not end with "What do you do?" Do not end on a new obstacle to a goal the player just won.';
  const narratorLines = NARRATOR_SYSTEM_TEMPLATE.split("\n");
  assert.ok(narratorLines.includes(knowledgeRule));
  assert.ok(narratorLines.includes(endingRule));
  assert.equal(NARRATOR_SYSTEM_TEMPLATE.includes("Knowledge spreads only when learned on screen."), false);
  assert.equal(narratorLines.at(-1), CHILD_SAFETY_RULE);
  assert.equal(NARRATOR_SYSTEM_TEMPLATE.split(CHILD_SAFETY_RULE).length - 1, 1);

  const recordsLines = RECORDS_SYSTEM_TEXT.split("\n");
  const closeFactsIndex = recordsLines.findIndex((line) => line.endsWith("Close resolved facts."));
  assert.ok(closeFactsIndex > 0);
  const claimRule =
    "- Record only what this story text shows. Recalled or offscreen words and knowledge add no established fact and no learned. Record a claim spoken or thought in this story text only as X says or X thinks, keeping the attribution in the same sentence, never as an unqualified fact.";
  assert.equal(recordsLines[closeFactsIndex + 1], claimRule);
  assert.equal(recordsLines.filter((line) => line === claimRule).length, 1);
  assert.equal(
    RECORDS_SYSTEM_TEXT.includes(
      "Narration that recalls or reports earlier or offscreen words or knowledge adds no fact or learned",
    ),
    false,
  );
  assert.ok(
    RECORDS_SYSTEM_TEXT.includes(
      "A bluff is speech, not truth. Seek an unknown answer without presuming one: a place or route known only by a name or guess is something to ask about or search for; travel to a place whose location the records or story text give is fine. No labels in Say or Do text.",
    ),
  );
  assert.equal(RECORDS_SYSTEM_TEXT.includes("requires asking present people or searching now"), false);
  assert.ok(
    recordsLines.includes(
      "- Always include every top-level key in the example: empty lists if unchanged, no extra keys. advanced/closedThreads/finaleHow optional, live ids only; omit empty; no origins/reasons.",
    ),
  );
  assert.equal(/sayCovered/iu.test(RECORDS_SYSTEM_TEXT), false);
  assert.equal(recordsLines.at(-1), CHILD_SAFETY_RULE);
  assert.equal(RECORDS_SYSTEM_TEXT.split(CHILD_SAFETY_RULE).length - 1, 1);

  // Added sentences use no character-count guidance.
  for (const added of [
    knowledgeRule,
    endingRule,
    SAY_COVERED_REMINDER,
    CARRYING_SUFFIX,
    recordsLines[closeFactsIndex + 1],
  ]) {
    assert.equal(/character count|code[- ]point count|\d+\s+characters\b/iu.test(added), false, added);
  }

  const changedScene =
    "End on the changed scene: any lead is something there the player character can notice or a person's own words, never your narration recalling advice or suggesting what to try. Do not put a new person at the same spot.";
  for (const band of ["miss", "critical_miss"]) {
    const direction = outcomeDirection(band);
    assert.ok(direction.endsWith(` ${changedScene}`), band);
    assert.equal(direction.includes("Leave a new way forward"), false, band);
  }
  assert.ok(
    outcomeDirection("critical_success").endsWith(
      " Information comes from this action in this scene. In your narration, end on the benefit: no recollection, forecast, or words attributed to someone who did not say them on screen.",
    ),
  );
  assert.equal(outcomeDirection("success").includes("In your narration, end on the benefit"), false);
});

test("Records parser drops raw sayCovered with records_item_dropped and never repairs for it", () => {
  const context = {
    probeId: "req-say-covered-cp1",
    opening: false,
    existing: { npcs: {}, quests: {}, pressures: {}, facts: {} },
    parentSceneLocation: "River dock",
    playerName: "Mira",
    checkPending: false,
  };
  const baseReply = {
    recap: "The ferryman answers.",
    usedComplication: false,
    scene: { location: "River dock" },
    npcs: [],
    quests: [],
    facts: [],
    pressures: [],
    suggestions: [],
  };
  for (const rawValue of [true, false, "true", 1, null]) {
    const result = validateRecordsResponse({ ...baseReply, sayCovered: rawValue }, context);
    assert.equal(result.ok, true, JSON.stringify(result.formatErrors));
    assert.equal(responseRequiresRepair(result), false);
    assert.equal("sayCovered" in result.value, false, `sayCovered stripped for ${String(rawValue)}`);
    assert.deepEqual(result.notices, [
      {
        code: NOTICE_CODES.recordsItemDropped,
        path: "records.sayCovered",
        message: "An unknown top-level field was removed.",
      },
    ]);
  }
});

test("Records validator maps raw advancedThreads alias only when canonical advanced is absent", () => {
  const context = {
    probeId: "req-advanced-alias",
    opening: false,
    existing: {
      npcs: {},
      quests: {},
      pressures: {},
      facts: {},
      threads: { "thread:1": {}, "thread:2": {} },
    },
    parentSceneLocation: "Vault door",
    playerName: "Mira",
    checkPending: false,
  };
  const baseReply = {
    recap: "Mira turns from the door and runs.",
    usedComplication: false,
    scene: { location: "Side street" },
    npcs: [],
    quests: [],
    facts: [],
    pressures: [],
    suggestions: [],
  };
  const aliasNotice = {
    code: NOTICE_CODES.recordsItemDropped,
    path: "records.advancedThreads",
    message: "An unknown top-level field was removed.",
  };
  const aliasNotices = (result) =>
    result.notices.filter((notice) => notice.path === "records.advancedThreads");

  // (a) advancedThreads alone supplies validated advanced ids and keeps the drop notice.
  {
    const result = validateRecordsResponse({ ...baseReply, advancedThreads: ["thread:1", "2"] }, context);
    assert.equal(result.ok, true, JSON.stringify(result.formatErrors));
    assert.equal(responseRequiresRepair(result), false);
    assert.deepEqual(result.value.changes.threads, {
      advanced: ["thread:1", "thread:2"],
      closed: [],
    });
    assert.deepEqual(aliasNotices(result), [aliasNotice]);
  }

  // (b) Canonical advanced plus alias: canonical wins, alias is dropped with notice, never merged.
  for (const [canonical, expected] of [
    [["thread:2"], ["thread:2"]],
    [[], []],
    [null, []],
  ]) {
    const result = validateRecordsResponse(
      { ...baseReply, advanced: canonical, advancedThreads: ["thread:1"] },
      context,
    );
    assert.equal(result.ok, true, JSON.stringify(result.formatErrors));
    assert.equal(responseRequiresRepair(result), false);
    assert.deepEqual(result.value.changes.threads, { advanced: expected, closed: [] });
    assert.deepEqual(aliasNotices(result), [aliasNotice]);
  }

  // (c) Unrelated unknown top-level keys (including raw `closed`) are still dropped and never mapped.
  for (const key of ["closed", "unrelatedThreadProgress"]) {
    const result = validateRecordsResponse({ ...baseReply, [key]: ["thread:1"] }, context);
    assert.equal(result.ok, true, JSON.stringify(result.formatErrors));
    assert.equal(responseRequiresRepair(result), false);
    assert.deepEqual(result.value.changes.threads, { advanced: [], closed: [] });
    assert.equal(key in result.value, false);
    assert.deepEqual(aliasNotices(result), []);
    assert.deepEqual(
      result.notices.filter((notice) => notice.path === `records.${key}`),
      [
        {
          code: NOTICE_CODES.recordsItemDropped,
          path: `records.${key}`,
          message: "An unknown top-level field was removed.",
        },
      ],
    );
  }
});

// ---------------------------------------------------------------------------
// Main plan detail gating on the Narrator main thread line.

const MAIN_B_TEST_TITLE = "The Copper Bell";
const MAIN_B_TEST_LEAD = "A lamp lighter saw a brass token near the ferry gate.";
const MAIN_B_TEST_CONTACT = "Sera Voss, relic merchant of the quay";
const MAIN_B_TEST_SECRET = "The bell tower hides a smuggler ledger.";
const MAIN_B_TEST_TURN = "The bell rings once before dawn.";
const MAIN_B_TEST_CONCLUSION = "The ferry master opens the locked boathouse.";
const SIDE_B_TEST_LINE =
  "- thread:2: Salt Market | lead: A chalk mark on the warehouse door. | contact: Bram Holt | secret: The warehouse holds contraband salt.";

function mainPlanDetailInput({ main = {}, planExtra = {}, snapshotExtra = {}, inputExtra = {} } = {}) {
  const mainThread = planThread("thread:1", {
    title: MAIN_B_TEST_TITLE,
    lead: MAIN_B_TEST_LEAD,
    contact: MAIN_B_TEST_CONTACT,
    secret: MAIN_B_TEST_SECRET,
    turn: MAIN_B_TEST_TURN,
    conclusion: MAIN_B_TEST_CONCLUSION,
    stage: "open",
    conclusionDeliveredAct: 0,
    inPlay: true,
    ...main,
  });
  const activePlan = plan({
    threads: [
      mainThread,
      planThread("thread:2", {
        title: "Salt Market",
        lead: "A chalk mark on the warehouse door.",
        contact: "Bram Holt",
        secret: "The warehouse holds contraband salt.",
        inPlay: true,
      }),
    ],
    ...planExtra,
  });
  const snap = snapshot({
    plan: activePlan,
    npcs: [
      { id: "npc:2", name: "Sera Voss", knownToPlayer: true, status: "active", role: "Merchant" },
      { id: "npc:3", name: "Bram Holt", knownToPlayer: true, status: "active", role: "Porter" },
    ],
    scene: { location: "Quay", presentIds: ["player", "npc:3"] },
    ...snapshotExtra,
  });
  return {
    campaign: campaign(),
    snapshot: snap,
    opening: false,
    recentTurns: [{ storyPoint: 4, prose: "Bram Holt counted crates by the stairs." }],
    action: { kind: "do", text: "I inspect the fountain rim." },
    plan: activePlan,
    ...inputExtra,
  };
}

function mainBConclusionPart(main, closingDirectionAct = 0) {
  const stage = main.stage ?? "open";
  const conclusionDeliveredAct = main.conclusionDeliveredAct ?? 0;
  if (conclusionDeliveredAct <= 0) return null;
  const label =
    stage === "finale" && closingDirectionAct === 0
      ? "conclusion (approaching; do not force the decision before play reaches it)"
      : "conclusion";
  return `${label}: ${main.conclusion ?? MAIN_B_TEST_CONCLUSION}`;
}

function mainBFullLine(main = {}, closingDirectionAct = 0) {
  const stage = main.stage ?? "open";
  const contact = Object.hasOwn(main, "contact") ? main.contact : MAIN_B_TEST_CONTACT;
  const parts = [`- thread:1: ${main.title ?? MAIN_B_TEST_TITLE}`, `lead: ${main.lead ?? MAIN_B_TEST_LEAD}`];
  if (contact !== undefined) parts.push(`contact: ${contact}`);
  parts.push(`secret: ${main.secret ?? MAIN_B_TEST_SECRET}`);
  if (stage === "turned" || stage === "finale") {
    parts.push(`turn: ${main.turn ?? MAIN_B_TEST_TURN}`);
  }
  const conclusionPart = mainBConclusionPart(main, closingDirectionAct);
  if (conclusionPart !== null) parts.push(conclusionPart);
  return parts.join(" | ");
}

function mainBHiddenLine(main = {}, closingDirectionAct = 0) {
  const stage = main.stage ?? "open";
  const parts = [`- thread:1: ${main.title ?? MAIN_B_TEST_TITLE}`];
  if (stage === "turned" || stage === "finale") {
    parts.push(`turn: ${main.turn ?? MAIN_B_TEST_TURN}`);
  }
  const conclusionPart = mainBConclusionPart(main, closingDirectionAct);
  if (conclusionPart !== null) parts.push(conclusionPart);
  return parts.join(" | ");
}

function promptLines(messages) {
  return messages.flatMap((message) => message.content.split("\n"));
}

function mainBLine(messages) {
  const lines = promptLines(messages).filter((line) => line.startsWith("- thread:1:"));
  assert.equal(lines.length, 1, `one main thread line expected, got ${JSON.stringify(lines)}`);
  return lines[0];
}

test("Narrator main detail gating hides main lead, contact, and secret when turn does not target main", () => {
  const input = mainPlanDetailInput({
    main: { stage: "finale", conclusionDeliveredAct: 3 },
  });
  const messages = buildNarratorMessages(input);
  const expectedHidden =
    "- thread:1: The Copper Bell | turn: The bell rings once before dawn. | conclusion (approaching; do not force the decision before play reaches it): The ferry master opens the locked boathouse.";
  assert.equal(mainBLine(messages), expectedHidden);
  assert.equal(mainBHiddenLine({ stage: "finale", conclusionDeliveredAct: 3 }), expectedHidden);
  assert.ok(promptLines(messages).includes(SIDE_B_TEST_LINE));
  assert.equal(messages[0].content, NARRATOR_SYSTEM_TEMPLATE);

  // Changing hidden fields to other strings changes no message content at all.
  const otherHiddenFields = buildNarratorMessages(
    mainPlanDetailInput({
      main: {
        stage: "finale",
        conclusionDeliveredAct: 3,
        lead: "A different unshown lamp lead entirely.",
        contact: "Unmatched stranger description",
        secret: "A completely different hidden ledger location.",
      },
    }),
  );
  assert.deepEqual(otherHiddenFields, messages);
});

test("Narrator main detail gating keeps main line when direction targets main thread", () => {
  const main = { stage: "finale", conclusionDeliveredAct: 2 };
  const fullLine = mainBFullLine(main);
  for (const direction of [
    { kind: "main_beat", threadId: "thread:1", beat: "turn" },
    { kind: "main_beat", threadId: "thread:1", beat: "conclusion" },
    { kind: "push", threadId: "thread:1" },
    { kind: "closing", threadId: "thread:1" },
    { kind: "world_resolves", threadId: "thread:1" },
  ]) {
    const input = mainPlanDetailInput({ main, inputExtra: { direction } });
    assert.equal(mainBLine(buildNarratorMessages(input)), fullLine, direction.kind);
  }
  const fallback = mainPlanDetailInput({
    main,
    inputExtra: { direction: null, pushThreadId: "thread:1" },
  });
  assert.equal(mainBLine(buildNarratorMessages(fallback)), fullLine);

  // An explicit side direction wins over the pushThreadId fallback.
  const explicitSideDirection = mainPlanDetailInput({
    main,
    inputExtra: { direction: { kind: "push", threadId: "thread:2" }, pushThreadId: "thread:1" },
  });
  assert.equal(mainBLine(buildNarratorMessages(explicitSideDirection)), mainBHiddenLine(main));
});

test("Narrator main detail gating does not keep main line for side or non-thread directions", () => {
  const main = { stage: "finale", conclusionDeliveredAct: 1 };
  for (const extra of [
    { direction: { kind: "push", threadId: "thread:2" }, pushThreadId: "thread:2" },
    { direction: { kind: "main_beat", threadId: "thread:2", beat: "turn" } },
    { direction: { kind: "pressure_trigger", pressureId: "pressure:1" } },
    { direction: { kind: "aftermath" } },
  ]) {
    const input = mainPlanDetailInput({ main, inputExtra: extra });
    const messages = buildNarratorMessages(input);
    assert.equal(mainBLine(messages), mainBHiddenLine(main));
    assert.equal(promptLines(messages).includes(MAIN_B_TEST_LEAD), false);
    assert.equal(promptLines(messages).includes(MAIN_B_TEST_SECRET), false);
    assert.ok(promptLines(messages).includes(SIDE_B_TEST_LINE));
  }
});

test("Narrator main detail gating contact matching and naming boundaries", () => {
  const main = { stage: "open" };
  const fullLine = mainBFullLine(main);

  // Full name or first name of the contact NPC in the action keeps the main line.
  for (const text of ["Where is Sera Voss today?", "I will ask Sera about the mark."]) {
    const input = mainPlanDetailInput({ main, inputExtra: { action: { kind: "say", text } } });
    assert.equal(mainBLine(buildNarratorMessages(input)), fullLine);
  }

  // Whole-word boundary blocks a longer word starting with the contact name.
  const boundary = mainPlanDetailInput({
    main,
    inputExtra: { action: { kind: "do", text: "I examine the Serass signboard." } },
  });
  assert.equal(mainBLine(buildNarratorMessages(boundary)), mainBHiddenLine(main));

  // contactMatchesNpc needs a full NPC name or NPC id in contact text.
  const shortContact = mainPlanDetailInput({
    main: { ...main, contact: "Sera" },
    inputExtra: { action: { kind: "do", text: "I ask Sera to come here." } },
  });
  assert.equal(mainBLine(buildNarratorMessages(shortContact)), mainBHiddenLine(main));

  const idContact = mainPlanDetailInput({
    main: { ...main, contact: "npc:2" },
    inputExtra: { action: { kind: "do", text: "I will find Sera Voss first." } },
  });
  assert.equal(mainBLine(buildNarratorMessages(idContact)), mainBFullLine({ ...main, contact: "npc:2" }));

  // Named in newest non-blank prose by storyPoint, even when recentTurns is unsorted.
  const inNewestProse = mainPlanDetailInput({
    main,
    inputExtra: {
      recentTurns: [
        { storyPoint: 4, prose: "Sera Voss closed the stall shutters." },
        { storyPoint: 5, prose: "   " },
        { storyPoint: 3, prose: "Bram Holt argued over bread." },
      ],
    },
  });
  assert.equal(mainBLine(buildNarratorMessages(inNewestProse)), fullLine);

  // Named only in older prose does not keep the main line.
  const inOlderProseOnly = mainPlanDetailInput({
    main,
    inputExtra: {
      recentTurns: [
        { storyPoint: 3, prose: "Sera Voss closed the stall shutters." },
        { storyPoint: 4, prose: "Bram Holt argued over bread and a cart rattled past." },
      ],
    },
  });
  assert.equal(mainBLine(buildNarratorMessages(inOlderProseOnly)), mainBHiddenLine(main));

  // Present contact NPC named in action still keeps.
  const presentState = mainPlanDetailInput({
    main,
    inputExtra: { action: { kind: "say", text: "Sera Voss, tell me about this token." } },
  });
  presentState.snapshot.scene.presentIds.push("npc:2");
  assert.equal(mainBLine(buildNarratorMessages(presentState)), fullLine);

  // Missing contact field hides when direction does not target main.
  const noContactMain = planThread("thread:1", {
    title: MAIN_B_TEST_TITLE,
    lead: MAIN_B_TEST_LEAD,
    secret: MAIN_B_TEST_SECRET,
    turn: MAIN_B_TEST_TURN,
    conclusion: MAIN_B_TEST_CONCLUSION,
    stage: "open",
    conclusionDeliveredAct: 0,
    inPlay: true,
  });
  delete noContactMain.contact;
  const noContactInput = {
    ...mainPlanDetailInput(),
    plan: { ...plan(), threads: [noContactMain] },
  };
  assert.equal(mainBLine(buildNarratorMessages(noContactInput)), `- thread:1: ${MAIN_B_TEST_TITLE}`);

  // A contact that matches another NPC does not listen for a different NPC name.
  const neutralProse = [{ storyPoint: 4, prose: "Rain taps against the shutters." }];
  const otherContact = mainPlanDetailInput({
    main: { ...main, contact: "Bram Holt at the quay" },
    inputExtra: {
      action: { kind: "do", text: "I wave to Sera Voss across the square." },
      recentTurns: neutralProse,
    },
  });
  assert.equal(mainBLine(buildNarratorMessages(otherContact)), mainBHiddenLine(main));
  const bramNamed = mainPlanDetailInput({
    main: { ...main, contact: "Bram Holt at the quay" },
    inputExtra: { action: { kind: "do", text: "I wave to Bram Holt across the square." } },
  });
  assert.equal(
    mainBLine(buildNarratorMessages(bramNamed)),
    mainBFullLine({ ...main, contact: "Bram Holt at the quay" }),
  );
});

test("Narrator main detail gating is a strict no-op while mainVacant is true", () => {
  const sideRenderedMainThread = `- thread:1: ${MAIN_B_TEST_TITLE} | lead: ${MAIN_B_TEST_LEAD} | contact: ${MAIN_B_TEST_CONTACT} | secret: ${MAIN_B_TEST_SECRET}`;
  const vacantInput = mainPlanDetailInput({
    planExtra: { mainVacant: true },
    inputExtra: { direction: null, pushThreadId: null },
  });
  assert.equal(mainBLine(buildNarratorMessages(vacantInput)), sideRenderedMainThread);

  // input.plan wins over snapshot.plan for the mainVacant check.
  const baseInput = mainPlanDetailInput();
  const overrideVacant = {
    ...baseInput,
    snapshot: { ...baseInput.snapshot, plan: { ...baseInput.snapshot.plan, mainVacant: false } },
    plan: { ...baseInput.plan, mainVacant: true },
  };
  assert.equal(mainBLine(buildNarratorMessages(overrideVacant)), sideRenderedMainThread);
});

test("Narrator main detail gating line variants and plan-floor cut behavior", () => {
  const openLine = `- thread:1: ${MAIN_B_TEST_TITLE}`;
  assert.equal(mainBLine(buildNarratorMessages(mainPlanDetailInput())), openLine);

  const pipeTurn = "First part | with separator inside turn text.";
  const pipeInput = mainPlanDetailInput({
    main: { stage: "turned", turn: pipeTurn },
  });
  assert.equal(
    mainBLine(buildNarratorMessages(pipeInput)),
    `- thread:1: ${MAIN_B_TEST_TITLE} | turn: ${pipeTurn}`,
  );

  const finaleMain = { stage: "finale", conclusionDeliveredAct: 2 };
  const hiddenInput = mainPlanDetailInput({ main: finaleMain });
  const fullFit = fitNarratorMessages(hiddenInput, estimatePromptTokens(buildNarratorMessages(hiddenInput)));
  assert.equal(fullFit.ok, true);
  assert.deepEqual(fullFit.cuts, []);
  assert.equal(mainBLine(fullFit.messages), mainBHiddenLine(finaleMain));
  assert.ok(promptLines(fullFit.messages).includes(SIDE_B_TEST_LINE));

  const impossible = fitNarratorMessages(hiddenInput, 1);
  assert.equal(impossible.ok, false);
  assert.ok(impossible.cuts.includes("narrator:plan_main_floor"));
  const tight = fitNarratorMessages(hiddenInput, impossible.tokens);
  assert.equal(tight.ok, true);
  assert.equal(tight.tokens, impossible.tokens);
  assert.equal(mainBLine(tight.messages), openLine);
  assert.ok(promptLines(tight.messages).includes(`Hook: Hidden hook text.`));
  assert.ok(promptLines(tight.messages).includes("- thread:2: Salt Market"));

  // Without turn or conclusion on a hidden main line, plan_main_floor has nothing to cut.
  const openInput = mainPlanDetailInput();
  const openImpossible = fitNarratorMessages(openInput, 1);
  assert.equal(openImpossible.cuts.includes("narrator:plan_main_floor"), false);
  assert.ok(openImpossible.cuts.includes("narrator:plan_sides_floor"));
  const openTight = fitNarratorMessages(openInput, openImpossible.tokens);
  assert.equal(openTight.ok, true);
  assert.equal(openTight.cuts.includes("narrator:plan_main_floor"), false);
  assert.equal(mainBLine(openTight.messages), openLine);

  // When direction targets main, main lead still survives the plan floor.
  const keepDirection = { kind: "main_beat", threadId: "thread:1", beat: "turn" };
  const keepInput = mainPlanDetailInput({ main: finaleMain, inputExtra: { direction: keepDirection } });
  const keepImpossible = fitNarratorMessages(keepInput, 1);
  assert.ok(keepImpossible.cuts.includes("narrator:plan_main_floor"));
  const keepTight = fitNarratorMessages(keepInput, keepImpossible.tokens);
  assert.equal(keepTight.ok, true);
  assert.equal(mainBLine(keepTight.messages), `- thread:1: ${MAIN_B_TEST_TITLE} | lead: ${MAIN_B_TEST_LEAD}`);
});

test("CP4 Records rules and world_resolves time line fit caps without removing CP3 wording or adding sayCovered", () => {
  const recordsLines = RECORDS_SYSTEM_TEXT.split("\n");
  const addedLines = [
    "- When state changes, close the fact it replaces in the same reply. Fact closes do not count against the 4-add fact limit.",
    "- Set scene.time whenever prose skips ahead through a wait, travel, or a routine cut, even without clock words.",
    "- Link a quest to the thread it serves: set threadId on quest create to that live thread's id, and set threadId on quest update when an existing quest starts to serve a live thread. Use only a live thread id from the prompt's live-thread list.",
    "- In scene.present, use new:npc:N only for a person created in this reply and npc:N from Current records for an existing NPC; new: refs do not carry to later turns.",
  ];
  for (const line of addedLines) {
    assert.equal(recordsLines.filter((entry) => entry === line).length, 1, line);
    assert.equal(/character count|code[- ]point count|\d+\s+characters\b/iu.test(line), false, line);
  }

  // Existing CP3 Records wording is untouched and sayCovered stays absent.
  for (const kept of [
    "present: only who is still present at turn end (player, exact npc:N, or new:npc:N from a create here)",
    "time {part:morning|afternoon|evening|night,days?} if prose shows time passing: part at turn end; days: nights passing this turn; omit if none.",
    "- Limits: 4 ops/kind, 12 total, 3 Ideas of one sentence each. Never send dice/pressure clocks/cadences/seeds/origins/reasons.",
  ]) {
    assert.equal(RECORDS_SYSTEM_TEXT.includes(kept), true, kept);
  }
  assert.equal(/sayCovered/iu.test(RECORDS_SYSTEM_TEXT), false);

  // Records cap is the exact final system length; Narrator cap stays 6,200.
  assert.equal(RECORDS_SYSTEM_TEXT.length, 7365);
  assert.equal(PROMPT_SYSTEM_CAPS.records, 7365);
  assert.equal(RECORDS_SYSTEM_TEXT.length, PROMPT_SYSTEM_CAPS.records);
  assert.equal(NARRATOR_SYSTEM_TEMPLATE.length, 6168);
  assert.equal(PROMPT_SYSTEM_CAPS.narrator, 6200);
  assert.equal(recordsLines.at(-1), CHILD_SAFETY_RULE);

  const worldPlan = plan({ chapter: 1, storyStartChapter: 1, storyChapters: 3 });
  const base = {
    campaign: campaign(),
    snapshot: snapshot({ plan: worldPlan }),
    plan: worldPlan,
    opening: false,
    recentTurns: [],
    action: { kind: "do", text: "Watch the harbor." },
  };
  const worldDirectionText = (threadId) =>
    buildNarratorMessages({ ...base, direction: { kind: "world_resolves", threadId } })
      .map((message) => message.content)
      .join("\n");
  const worldDirectionLine = (threadId) =>
    worldDirectionText(threadId)
      .split("\n")
      .find((line) => line.startsWith("DIRECTION"));
  for (const threadId of ["thread:1", "thread:missing"]) {
    const text = worldDirectionText(threadId);
    const line = worldDirectionLine(threadId);
    assert.ok(text.includes(WORLD_RESOLVES_ENDING), text.slice(-600));
    assert.ok(line.includes(WORLD_RESOLVES_ENDING), line);
    assert.ok(!line.includes(NARRATOR_AFTERMATH_SUFFIX), line);
    assert.ok(!line.includes("how much time passes"), line);
    assert.ok(!line.includes("how they leave this place"), line);
    assert.ok(!line.includes("cut: say how they leave"), line);
  }
});

test("beta.13 conclusion prompt texts have exact thread and fallback pins (design section 8 tests 8-11)", () => {
  const conclusion =
    "At the stone door, the stranger offers wealth for opening the seal and Tavia offers to destroy it; the player can open, break, or leave with it.";
  const turn = "The seal warms whenever the tower bell rings below the square.";
  const cast = [{ name: "Mara", reason: "Wants the seal destroyed" }];
  const people = "People: Mara — Wants the seal destroyed. ";

  const basePlan = plan({
    closingDirectionAct: 0,
    threads: [
      planThread("thread:1", {
        stage: "finale",
        stageAct: 8,
        conclusionDeliveredAct: 8,
        conclusion,
        turn,
        cast,
      }),
    ],
  });
  const baseSnapshot = snapshot({ plan: basePlan });
  const directionLine = (direction, planOverride = basePlan) =>
    buildNarratorMessages({
      campaign: campaign(),
      snapshot: { ...baseSnapshot, plan: planOverride },
      plan: planOverride,
      opening: false,
      recentTurns: [],
      action: { kind: "do", text: "Listen." },
      direction,
    })
      .at(-1)
      .content.split("\n")
      .find((line) => line.startsWith("DIRECTION"));

  const approachTail =
    "Begin the approach to this decisive situation rather than delivering the whole climax because it is due. Answer the player's action first, then show the next perceivable link between this scene and that situation. End where the player can respond. This direction never authorizes a cut, unchosen travel or time skip, or an unrequested player-character action or decision. If the conclusion names another place, do not put the player character there unless their written action takes them there. If that action deliberately reaches or attempts the decision, follow only what it declares and any established result allows. If the player refuses, runs, resists, or pursues something else, honor that: other people may pursue or act without them, and escape may delay or settle the thread. Show why any arriving person is here. Do not list options or choose for the player.";
  const arrivalTail =
    "The approach has begun. Answer the player's current action first. If play has reached this decisive situation, present it now and stop where the player character must choose or act. Otherwise move the approach forward one concrete step, or delay the decision again when the current action does not reach it. A person, message, pursuit, or consequence may reach the player character only for an established reason; otherwise the decision waits. Never cut, travel, skip time, or move the player character to a planned place just to force this conclusion. The conclusion is not compulsory: refusal, flight, resistance, or escape can change or settle the thread, with consequences driven by the world's own wants. Do not undo an escape or other gain already secured, list the player character's options, or add an unrequested player-character action or decision. If you delay, let later play resume the approach naturally.";
  const worldResolvesBody =
    "Answer the player's current action first. If that action settles this decision, show it and its consequences. Otherwise other people or forces make this decision now, without the player character: do not invent a choice, decision, action, or line for them, and if they are present, they see it happen. Make the decision a concrete act on this turn: say who acts, in plain words what is decided, and what visibly follows for the player character right here. Do not stop at waiting or tension. Keep it consistent with the player character's last stance.";
  const turnTail =
    "Show this change of meaning now, where the player character is, through events they perceive. Do not move them or cut forward in time. Do not decide the player character's actions.";

  assert.equal(
    directionLine({ kind: "main_beat", threadId: "thread:1", beat: "conclusion" }),
    `DIRECTION (thread thread:1 — conclusion approach): ${conclusion}. ${people}${approachTail}`,
  );
  assert.equal(
    directionLine({ kind: "main_beat", threadId: "thread:missing", beat: "conclusion" }),
    `DIRECTION: ${approachTail}`,
  );
  assert.equal(
    directionLine({ kind: "closing", threadId: "thread:1" }),
    `DIRECTION (thread thread:1 — conclusion): ${conclusion}. ${people}${arrivalTail}`,
  );
  assert.equal(directionLine({ kind: "closing", threadId: "thread:missing" }), `DIRECTION: ${arrivalTail}`);
  assert.equal(
    directionLine({ kind: "world_resolves", threadId: "thread:1" }),
    `DIRECTION (thread thread:1 — world resolves): ${conclusion}. ${worldResolvesBody}${WORLD_RESOLVES_ENDING}`,
  );
  assert.equal(
    directionLine({ kind: "world_resolves", threadId: "thread:missing" }),
    `DIRECTION (world resolves): ${worldResolvesBody}${WORLD_RESOLVES_ENDING}`,
  );
  assert.equal(
    directionLine({ kind: "main_beat", threadId: "thread:1", beat: "turn" }),
    `DIRECTION (thread thread:1 — turn): ${turn}. ${people}${turnTail}`,
  );
  assert.equal(
    directionLine({ kind: "main_beat", threadId: "thread:missing", beat: "turn" }),
    `DIRECTION: ${turnTail}`,
  );

  // Old one-reply conclusion wording and "finale" closing label are gone.
  const allNarratorDirections = [
    directionLine({ kind: "main_beat", threadId: "thread:1", beat: "conclusion" }),
    directionLine({ kind: "main_beat", threadId: "thread:missing", beat: "conclusion" }),
    directionLine({ kind: "closing", threadId: "thread:1" }),
    directionLine({ kind: "closing", threadId: "thread:missing" }),
  ].join("\n");
  assert.equal(allNarratorDirections.includes("Present this decisive situation"), false);
  assert.equal(allNarratorDirections.includes("Present the planned decisive situation"), false);
  assert.equal(allNarratorDirections.includes("— finale):"), false);

  // Narrator system rule immediately after the Cut rule.
  const narratorLines = NARRATOR_SYSTEM_TEMPLATE.split("\n");
  const cutIndex = narratorLines.findIndex((line) => line.startsWith("- Cut: "));
  assert.ok(cutIndex >= 0);
  assert.equal(
    narratorLines[cutIndex + 1],
    "- A planned conclusion never authorizes a cut to it, unchosen travel, or a player decision. Refusal, resistance, or escape may delay or settle it; the world answers through its own actions and consequences.",
  );
  assert.equal(narratorLines.at(-1), CHILD_SAFETY_RULE);

  // Plan-family secret shape rule and worked example in all four Plan texts.
  const secretShapeRule =
    "- Each secret is an answer, not another question. Each turn follows from that secret and changes what the thread means or what the player can do. Each conclusion names a decisive situation, the incompatible wants in it, and what refusal or escape changes; at least two outcomes remain possible and none is fixed. It may name a place, but never requires the player character to travel there or be present for other people to act.";
  const workedExample =
    '- Worked example: secret "The harbourmaster moved the harbor lamp to hide a second channel." turn "The lamp burns on the old reef, so the chart everyone trusts is false." conclusion "The harbourmaster offers to guide your boat through the second channel if you leave the reef light dark; if you refuse or sail away, he sends another crew and the false chart stays in use."';
  for (const text of [REPLAN_SYSTEM_TEXT, CHAPTER_REPLAN_SYSTEM_TEXT]) {
    assert.ok(text.split("\n").includes(secretShapeRule));
    assert.ok(text.split("\n").includes(workedExample));
  }
  for (const text of [PLAN_SYSTEM_TEXT, STORY_PLAN_SYSTEM_TEXT]) {
    assert.ok(
      text
        .split("\n")
        .includes(`- Each lead is a concrete person, place, notice, or object. ${secretShapeRule.slice(2)}`),
    );
    assert.ok(text.split("\n").includes(workedExample));
  }
  for (const text of [
    PLAN_SYSTEM_TEXT,
    REPLAN_SYSTEM_TEXT,
    CHAPTER_REPLAN_SYSTEM_TEXT,
    STORY_PLAN_SYSTEM_TEXT,
  ]) {
    assert.equal(text.includes("Each conclusion is a decisive situation with at least two outcomes"), false);
  }

  // Plan line label: approaching while finale and closingDirectionAct 0, plain conclusion after arrival, in both main branches.
  const mainLineFor = (planOverride, direction = null) =>
    buildNarratorMessages({
      campaign: campaign(),
      snapshot: { ...baseSnapshot, plan: planOverride },
      plan: planOverride,
      opening: false,
      recentTurns: [],
      action: { kind: "do", text: "Listen." },
      direction,
    })
      .flatMap((message) => message.content.split("\n"))
      .find((line) => line.startsWith("- thread:1:"));
  for (const closingDirectionAct of [0, 12]) {
    const activePlan = { ...basePlan, closingDirectionAct };
    const expectedSegment =
      closingDirectionAct === 0
        ? `conclusion (approaching; do not force the decision before play reaches it): ${conclusion}`
        : `conclusion: ${conclusion}`;
    const hiddenLine = mainLineFor(activePlan, { kind: "push", threadId: "thread:2" });
    assert.ok(hiddenLine.endsWith(`| ${expectedSegment}`), hiddenLine);
    assert.equal(hiddenLine.includes("lead:"), false);
    const fullLine = mainLineFor(activePlan, { kind: "closing", threadId: "thread:1" });
    assert.ok(fullLine.includes(`lead:`) && fullLine.endsWith(`| ${expectedSegment}`), fullLine);
  }

  // Records closed-thread line gated by story phase: pre-approach (open or
  // turned, approach not started) uses the published-beta.12 text; approach
  // started (the approach Turn via finaleStarting, or main stage finale) uses
  // the 0.4.0 advanced line plus the finaleHow sentence.
  const recordsClosedLinePreApproach =
    "Put only the main thread in closedThreads, and only when this turn's prose settles it. Never activate the main quest. Set a side quest active once the player pursues it; resolve, fail, or abandon a side quest only when this turn's prose ends its objective or the player drops it.";
  const recordsClosedLine =
    "Put only the main thread in closedThreads, and only when this turn's prose settles it. When it is marked finale, a lasting refusal or escape can settle it; simply leaving one encounter does not. Put a live thread in advanced when this turn materially changes it; approach, resistance, flight, and refusal count even when the objective stays open. Never activate the main quest. Set a side quest active once the player pursues it; resolve, fail, or abandon a side quest only when this turn's prose ends its objective or the player drops it.";
  const finaleHowSentence =
    " If this turn's prose settles the main thread, also return finaleHow: one short sentence saying what the player character chose.";
  const turnedPlan = plan({
    threads: [planThread("thread:1", { stage: "turned", stageAct: 4 })],
  });
  const openPlan = plan({
    threads: [planThread("thread:1", { stage: "open", stageAct: 0 })],
  });
  const recordsFor = (extra) =>
    buildRecordsMessages({
      kind: "records",
      campaign: campaign(),
      snapshot: { ...baseSnapshot, plan: turnedPlan },
      plan: turnedPlan,
      opening: false,
      prose: "Mara lowers her lantern.",
      action: { kind: "do", text: "Wait." },
      ...extra,
    })
      .map((message) => message.content)
      .join("\n");
  // Open stage, approach not started: beta.12 line, no finaleHow, no advanced sentence.
  const ordinaryOpen = recordsFor({
    plan: openPlan,
    snapshot: { ...baseSnapshot, plan: openPlan },
  });
  assert.ok(ordinaryOpen.includes(recordsClosedLinePreApproach));
  assert.equal(ordinaryOpen.includes(recordsClosedLine), false);
  assert.equal(ordinaryOpen.includes(finaleHowSentence), false);
  assert.equal(ordinaryOpen.includes("Put a live thread in advanced"), false);
  // Turned stage, approach not started: beta.12 line, no finaleHow, no advanced sentence.
  const ordinaryTurned = recordsFor({});
  assert.ok(ordinaryTurned.includes(recordsClosedLinePreApproach));
  assert.equal(ordinaryTurned.includes(recordsClosedLine), false);
  assert.equal(ordinaryTurned.includes(finaleHowSentence), false);
  assert.equal(ordinaryTurned.includes("Put a live thread in advanced"), false);
  assert.equal(ordinaryTurned.includes("- thread:1: Thread thread:1 title (finale)"), false);
  // Approach Turn itself (finaleStarting): 0.4.0 line + finaleHow, main labeled (finale).
  const startingFinale = recordsFor({ finaleStarting: true });
  assert.ok(startingFinale.includes("- thread:1: Thread thread:1 title (finale)"));
  assert.ok(startingFinale.includes(`${recordsClosedLine}${finaleHowSentence}`));
  assert.equal(startingFinale.includes(recordsClosedLinePreApproach), false);
  // Main already finale (approach started earlier): 0.4.0 line + finaleHow.
  const alreadyFinale = recordsFor({
    plan: basePlan,
    snapshot: { ...baseSnapshot, plan: basePlan },
  });
  assert.ok(alreadyFinale.includes(`${recordsClosedLine}${finaleHowSentence}`));
  assert.equal(alreadyFinale.includes(recordsClosedLinePreApproach), false);

  // System lengths and caps (design section 8 test 11).
  assert.equal(NARRATOR_SYSTEM_TEMPLATE.length, 6168);
  assert.ok(NARRATOR_SYSTEM_TEMPLATE.length <= 6200);
  assert.equal(PROMPT_SYSTEM_CAPS.narrator, 6200);
  assert.equal(PLAN_SYSTEM_TEXT.length, 4340);
  assert.ok(PLAN_SYSTEM_TEXT.length <= 4400);
  assert.equal(PROMPT_SYSTEM_CAPS.plan, 4400);
  assert.equal(REPLAN_SYSTEM_TEXT.length, 3128);
  assert.ok(REPLAN_SYSTEM_TEXT.length <= 3500);
  assert.equal(CHAPTER_REPLAN_SYSTEM_TEXT.length, 4514);
  assert.ok(CHAPTER_REPLAN_SYSTEM_TEXT.length <= 4600);
  assert.equal(PROMPT_SYSTEM_CAPS.chapterReplan, 4600);
  assert.equal(STORY_PLAN_SYSTEM_TEXT.length, 5496);
  assert.ok(STORY_PLAN_SYSTEM_TEXT.length <= 5600);
  assert.equal(PROMPT_SYSTEM_CAPS.storyPlan, 5600);
  assert.equal(RECORDS_SYSTEM_TEXT.length, 7365);
  assert.equal(PROMPT_SYSTEM_CAPS.records, 7365);
});

test("world_resolves directions end with the player in place and carry no cut/leave wording; ordinary aftermath keeps its suffix", () => {
  const cutLeavePhrases = [
    "cut: say how they leave",
    "how they leave this place",
    "how much time passes",
    "end where they are free to act",
  ];
  const directionLineOf = (input) =>
    buildNarratorMessages(input)
      .map((message) => message.content)
      .join("\n")
      .split("\n")
      .find((line) => line.startsWith("DIRECTION"));

  const finalePlan = plan({
    chapter: 1,
    storyStartChapter: 1,
    storyChapters: 3,
    threads: [
      planThread("thread:1", {
        stage: "finale",
        stageAct: 8,
        conclusionDeliveredAct: 8,
        conclusion: "The stranger offers wealth for the seal.",
      }),
    ],
    closingDirectionAct: 8,
    finaleIdleActs: 4,
  });
  const base = {
    campaign: campaign(),
    snapshot: snapshot({ plan: finalePlan }),
    plan: finalePlan,
    opening: false,
    recentTurns: [],
    action: { kind: "do", text: "Watch the door." },
  };

  // Both world_resolves forms: new ending present, no cut/leave wording.
  for (const threadId of ["thread:1", "thread:missing"]) {
    const line = directionLineOf({ ...base, direction: { kind: "world_resolves", threadId } });
    assert.ok(line.includes(WORLD_RESOLVES_ENDING), line);
    assert.ok(
      line.includes(
        "End with the player character where they are. Do not move them, pass time for them, or decide what they do next.",
      ),
      line,
    );
    for (const phrase of cutLeavePhrases) {
      assert.ok(!line.includes(phrase), `${threadId}: ${phrase} in: ${line}`);
    }
    assert.ok(!line.includes(NARRATOR_AFTERMATH_SUFFIX), line);
    // The no-invent body text is preserved exactly before the new ending.
    assert.ok(
      line.includes(
        "do not invent a choice, decision, action, or line for them, and if they are present, they see it happen. Make the decision a concrete act on this turn: say who acts, in plain words what is decided, and what visibly follows for the player character right here. Do not stop at waiting or tension. Keep it consistent with the player character's last stance.",
      ),
      line,
    );
  }

  // Ordinary player-close aftermath keeps its existing suffix unchanged.
  const aftermathPlan = plan({
    chapter: 1,
    storyStartChapter: 1,
    storyChapters: 3,
    mainVacant: true,
    pendingChapterEnd: "thread:1",
    closeHow: "You spared the heir.",
  });
  const aftermathLine = directionLineOf({
    campaign: campaign(),
    snapshot: snapshot({ plan: aftermathPlan }),
    plan: aftermathPlan,
    opening: false,
    recentTurns: [],
    action: { kind: "do", text: "Wait." },
    direction: { kind: "aftermath" },
  });
  assert.ok(aftermathLine.includes(NARRATOR_AFTERMATH_SUFFIX), aftermathLine);
  assert.ok(aftermathLine.includes("how they leave this place"), aftermathLine);
});
