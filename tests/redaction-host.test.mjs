import test from "node:test";
import assert from "node:assert/strict";
import { OPENING_SCENERY_HEADER } from "../src/core/prompt.ts";
import { plansView, turnGmView, turnView } from "../src/server/views.ts";
import { validateTurnDocument } from "../src/core/turn.ts";
import {
  commitAct,
  commitCorrection,
  createCampaign,
  createHost,
  openCampaign,
  openingRecordsReply,
  proseReply,
  recordsReply,
  scriptedChat,
} from "./host-kit.mjs";
import { callKindOf, decisionCalls, narratorCalls, responseOk } from "./fake-host.mjs";

const HIDDEN_KEYS = [
  "plan",
  "threads",
  "operations",
  "planCall",
  "push",
  "model",
  "timing",
  "checkDecision",
  "records",
  "hook",
  "secret",
  "rawOutputs",
];

function hiddenKeyPaths(value, path = "", keys = HIDDEN_KEYS) {
  const found = [];
  if (Array.isArray(value)) {
    value.forEach((entry, index) => found.push(...hiddenKeyPaths(entry, `${path}[${index}]`, keys)));
    return found;
  }
  if (value && typeof value === "object") {
    for (const key of Object.keys(value)) {
      const next = path ? `${path}.${key}` : key;
      if (keys.includes(key)) found.push(next);
      found.push(...hiddenKeyPaths(value[key], next, keys));
    }
  }
  return found;
}

function planReply(threads) {
  return responseOk({
    hook: "HIDDEN_HOOK",
    opening: "You stand at the river dock.",
    threads,
    pressures: [
      {
        name: "Lock Guild",
        goal: "HIDDEN_PRESSURE_GOAL",
        sign: "HIDDEN_PRESSURE_SIGN",
        consequence: "HIDDEN_PRESSURE_CONSEQUENCE",
        moves: ["HIDDEN_MOVE_ONE", "HIDDEN_MOVE_TWO", "HIDDEN_MOVE_THREE", "HIDDEN_MOVE_FOUR"],
      },
    ],
  });
}

function baseThread(overrides = {}) {
  return {
    title: "Open the river",
    objective: "Find who closed the locks.",
    lead: "The lock keeper's ledger",
    contact: "HIDDEN_CONTACT",
    secret: "HIDDEN_MAIN_SECRET",
    turn: "HIDDEN_MAIN_TURN",
    conclusion: "HIDDEN_MAIN_CONCLUSION",
    ...overrides,
  };
}

test("Turn views redact hidden state and the GM view adds plan, planCall, push, operations, and metrics", async (t) => {
  const plan = planReply([
    baseThread(),
    baseThread({
      title: "Side thread",
      objective: "Watch the tide.",
      lead: "A marked post",
      contact: "HIDDEN_SIDE_CONTACT",
      secret: "HIDDEN_SIDE_SECRET",
    }),
  ]);
  const chat = scriptedChat({
    plan: () => plan,
    narrator: () => proseReply("The ferryman looks up."),
    records: (messages) => {
      const user = messages.at(-1)?.content ?? "";
      if (/Turn type:\s*opening/u.test(user)) return openingRecordsReply();
      return responseOk({
        recap: "The ferryman answers.",
        usedComplication: false,
        scene: { location: "River dock" },
        npcs: [],
        quests: [],
        facts: [],
        pressures: [],
        suggestions: [{ kind: "say", text: "The lock is cursed." }],
        advanced: ["thread:1"],
      });
    },
  });
  const host = await createHost(t, { "conn-1": { chat } });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opened = await openCampaign(host, campaignId);
  const act = await commitAct(host, campaignId, "req-act", opened.requestId, {
    kind: "say",
    text: "Ask about the lock.",
  });
  const stored = host.documents.peek(act.turnId).data;

  const hiddenNotices = [
    { code: "check_decision_failed", path: "checkDecision", message: "Played without a roll." },
    { code: "check_link_dropped", path: "checkDecision.pressureId", message: "Hidden link." },
    { code: "records_failed", path: "records", message: "Story saved." },
    { code: "records_item_dropped", path: "records.suggestions[0]", message: "Hidden item notice." },
    { code: "records_item_normalized", path: "records.scene", message: "Hidden normalization." },
    { code: "plan_salvaged", path: "plan", message: "Plan salvage: 1 optional item dropped." },
    { code: "plan_failed", path: "planCall", message: "The story plan was not revised." },
    { code: "chapter_replan_failed", path: "planCall", message: "The chapter Replan failed." },
    { code: "chapter_pressure_missing", path: "planCall", message: "The chapter has no pressure." },
    {
      code: "chapter_pressure_limit",
      path: "pressures",
      message: "The resolved pressure limit prevented a new chapter pressure.",
    },
    { code: "thread_closed", path: "quests.quest:1", message: "A quest link was removed." },
    { code: "thread_left_behind", path: "plan.threads.thread:2", message: "Left behind: The Side Road." },
    {
      code: "story_plan_failed",
      path: "planCall",
      message: "The new story plan failed. The next attempt waits for the normal gap.",
    },
    { code: "lead_cap_skipped", path: "quests", message: "Lead skipped." },
    { code: "scene_facts_closed", path: "facts", message: "Closed scene facts." },
    { code: "operation_rejected", path: "changes.facts[0]", message: "Rejected." },
    { code: "optional_ref_dropped", path: "changes.quests[0].giver", message: "Dropped link." },
  ];
  const crafted = structuredClone(stored);
  crafted.notices = hiddenNotices;
  crafted.model.rawOutputs = [{ attempt: "first", text: "HIDDEN_RAW_OUTPUT", truncated: false }];
  crafted.records.model.rawOutputs = [{ attempt: "first", text: "HIDDEN_RAW_RECORDS", truncated: false }];
  crafted.planCall = { status: "replanned", trigger: "no_thread", model: crafted.model, failureCode: null };
  crafted.push = { threadId: "thread:1" };
  crafted.direction = { kind: "push", threadId: "thread:1" };
  crafted.stateAfter.facts.push({
    id: "fact:99",
    text: "Closed scene fact.",
    kind: "scene",
    status: "closed",
    due: null,
    dueShownStoryPoint: null,
  });
  crafted.stateAfter.facts.push({
    id: "fact:100",
    text: "A lasting fact.",
    kind: "debt",
    status: "active",
    due: null,
    dueShownStoryPoint: null,
  });
  crafted.stateAfter.facts.push({
    id: "fact:101",
    text: "Closed unlinked clue.",
    kind: "clue",
    status: "closed",
    due: null,
    dueShownStoryPoint: null,
  });
  crafted.stateAfter.facts.push({
    id: "fact:102",
    text: "Closed linked clue.",
    kind: "clue",
    aboutId: "npc:1",
    status: "closed",
    due: null,
    dueShownStoryPoint: null,
  });
  crafted.stateAfter.counters.fact = 102;
  crafted.operations.facts.push({ op: "close", id: "fact:99", reason: "fact_cap" });
  crafted.operations.facts.push({ op: "close", id: "fact:102", reason: "chapter_end" });
  const validated = validateTurnDocument(crafted);
  assert.equal(validated.ok, true, JSON.stringify(validated.errors));
  const turn = validated.value;

  const view = turnView(turn);
  const normalBody = JSON.stringify(view);
  assert.equal(Object.hasOwn(view, "timing"), false);
  assert.equal(Object.hasOwn(view, "checkDecision"), false);
  assert.equal(Object.hasOwn(view, "records"), false);
  assert.equal(Object.hasOwn(view, "model"), false);
  assert.equal(Object.hasOwn(view, "planCall"), false);
  assert.equal(Object.hasOwn(view, "push"), false);
  assert.equal(Object.hasOwn(view, "direction"), false);
  assert.equal(Object.hasOwn(view, "chapterReplanCopy"), false);
  assert.equal(Object.hasOwn(view, "chapterEnd"), true);
  for (const forbidden of [
    "HIDDEN_HOOK",
    "HIDDEN_MAIN_SECRET",
    "HIDDEN_MAIN_TURN",
    "HIDDEN_MAIN_CONCLUSION",
    "HIDDEN_SIDE_SECRET",
    "HIDDEN_CONTACT",
    "HIDDEN_SIDE_CONTACT",
    "HIDDEN_PRESSURE_GOAL",
    "HIDDEN_PRESSURE_SIGN",
    "HIDDEN_PRESSURE_CONSEQUENCE",
    "HIDDEN_MOVE_ONE",
    "HIDDEN_RAW_OUTPUT",
    "HIDDEN_RAW_RECORDS",
    "threadId",
    "thread_progress",
    "thread_closed",
    "Closed scene fact.",
    "Closed unlinked clue.",
    "seed",
    "rngKey",
    "pressureId",
  ]) {
    assert.equal(normalBody.includes(forbidden), false, forbidden);
  }
  assert.deepEqual(
    view.notices.map((notice) => notice.code),
    ["check_decision_failed", "records_failed", "story_plan_failed"],
  );
  assert.deepEqual(
    hiddenKeyPaths(view).filter((path) => path !== "threads" && path !== "operations"),
    [],
  );
  assert.equal(
    turn.operations.facts.some(
      (entry) => entry.op === "close" && entry.id === "fact:99" && entry.reason === "fact_cap",
    ),
    true,
  );
  assert.equal(
    turn.operations.facts.some(
      (entry) => entry.op === "close" && entry.id === "fact:102" && entry.reason === "chapter_end",
    ),
    true,
  );
  assert.equal(
    view.stateAfter.facts.some((fact) => fact.id === "fact:99"),
    false,
    "a scene fact closed by fact_cap is hidden",
  );
  assert.equal(
    view.stateAfter.facts.some((fact) => fact.id === "fact:100"),
    true,
  );
  assert.equal(view.stateAfter.facts.find((fact) => fact.id === "fact:100").kind, "debt");
  assert.equal(
    view.stateAfter.facts.some((fact) => fact.id === "fact:101"),
    false,
  );
  const publicLinkedClue = view.stateAfter.facts.find((fact) => fact.id === "fact:102");
  assert.equal(publicLinkedClue.kind, "clue");
  assert.equal(publicLinkedClue.status, "closed", "a lasting clue closed by the chapter trim stays public");
  assert.equal("threadId" in view.stateAfter.quests[0], false);

  const gmPlanFacts = plansView(turn).facts;
  assert.equal(
    gmPlanFacts.some((fact) => fact.id === "fact:101" && fact.status === "closed"),
    true,
  );
  assert.equal(
    gmPlanFacts.some((fact) => fact.id === "fact:102" && fact.status === "closed"),
    true,
  );

  const gm = turnGmView(turn);
  assert.ok(gm.timing.requestedAt);
  assert.equal(gm.checkDecision.status, "none");
  assert.equal(gm.records.status, "applied");
  assert.equal(gm.notices.length, hiddenNotices.length);
  assert.ok(
    gm.notices.some(
      (notice) => notice.code === "thread_left_behind" && notice.message === "Left behind: The Side Road.",
    ),
    "thread_left_behind stays in the GM view",
  );
  assert.equal(gm.model.promptCharacters > 0, true);
  assert.equal(gm.checkDecision.model.promptCharacters > 0, true);
  assert.equal(gm.records.model.promptCharacters > 0, true);
  assert.equal(gm.model.promptTokenBudget, 6392);
  assert.ok(Array.isArray(gm.model.promptCuts));
  assert.ok(Array.isArray(gm.checkDecision.model.promptCuts));
  assert.ok(Array.isArray(gm.records.model.promptCuts));
  assert.equal(gm.planCall.status, "replanned");
  assert.equal(gm.planCall.model.promptCharacters > 0, true);
  assert.equal(typeof gm.planCall.model.promptTokenBudget, "number");
  assert.ok(Array.isArray(gm.planCall.model.promptCuts));
  assert.equal(gm.model.rawOutputs[0].text, "HIDDEN_RAW_OUTPUT");
  assert.equal(gm.records.model.rawOutputs[0].text, "HIDDEN_RAW_RECORDS");
  assert.equal(gm.planCall.model.rawOutputs[0].text, "HIDDEN_RAW_OUTPUT");
  assert.deepEqual(gm.push, { threadId: "thread:1" });
  assert.deepEqual(gm.operations.threads.advanced, ["thread:1"]);
  assert.ok(
    gm.operations.quests.some((entry) => entry.op === "create" && entry.origin === "thread_progress"),
  );
  assert.equal(gm.plan.hook, "HIDDEN_HOOK");
  assert.equal(gm.plan.threads[1].secret, "HIDDEN_SIDE_SECRET");
  assert.equal(gm.plan.threads[0].turn, "HIDDEN_MAIN_TURN");
  assert.equal(gm.plan.threads[0].conclusion, "HIDDEN_MAIN_CONCLUSION");
  assert.equal(gm.plan.threads[0].stage, "open");
  assert.deepEqual(gm.direction, { kind: "push", threadId: "thread:1" });
  assert.equal(gm.plan.chapter, 1);
  assert.equal(gm.plan.mainVacant, false);
  assert.equal(JSON.stringify(gm).includes("rngKey"), false);
  assert.equal(JSON.stringify(gm).includes("seed"), false);
});

test("normal and GM routes follow the redaction table and prompt views stay minimal", async (t) => {
  const plan = planReply([
    baseThread(),
    baseThread({
      title: "Side thread",
      objective: "Watch the tide.",
      lead: "A marked post",
      contact: "HIDDEN_SIDE_CONTACT",
      secret: "HIDDEN_SIDE_SECRET",
    }),
  ]);
  const chat = scriptedChat({
    plan: () => plan,
    narrator: (messages) =>
      proseReply(
        /^# Your job\n\nOPENING$/mu.test(messages.at(-1)?.content ?? "")
          ? "Rain falls."
          : "The ferryman looks up.",
      ),
    records: (messages) => {
      const user = messages.at(-1)?.content ?? "";
      if (/Turn type:\s*opening/u.test(user)) {
        return openingRecordsReply({
          npcs: [
            {
              op: "create",
              ref: "new:npc:0",
              name: "Ferryman",
              knownToPlayer: true,
              role: "Guide",
              learned: "KNOWS_HIDDEN_TEST",
            },
          ],
          facts: [
            { op: "add", text: "The dock is slick.", kind: "scene" },
            { op: "add", text: "The tide is rising.", kind: "clue" },
            { op: "add", text: "A lasting clue.", kind: "clue", about: "new:npc:0" },
          ],
        });
      }
      return recordsReply({
        recap: "New scene.",
        scene: { location: "Upper stairs", newScene: true },
        facts: [],
        quests: [],
      });
    },
  });
  const host = await createHost(t, { "conn-1": { chat } });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opened = await openCampaign(host, campaignId);
  const act = await commitAct(host, campaignId, "req-act", opened.requestId, {
    kind: "say",
    text: "Climb the stairs.",
  });

  const detail = await host.invoke("GET", `/campaigns/${campaignId}`);
  assert.equal(detail.status, 200, JSON.stringify(detail.body));
  for (const key of ["timing", "checkDecision", "records", "model", "planCall", "push"]) {
    assert.equal(Object.hasOwn(detail.body.headTurn, key), false, key);
  }
  assert.equal(JSON.stringify(detail.body).includes("plane:"), false);
  assert.equal(JSON.stringify(detail.body).includes("HIDDEN_"), false);
  assert.equal(JSON.stringify(detail.body).includes("threadId"), false);
  assert.equal(JSON.stringify(detail.body).includes("The dock is slick."), false);
  assert.equal(JSON.stringify(detail.body).includes("The tide is rising."), false);
  assert.equal(JSON.stringify(detail.body).includes("A lasting clue."), true);
  assert.equal(JSON.stringify(detail.body).includes("KNOWS_HIDDEN_TEST"), false);
  assert.equal(
    detail.body.headTurn.stateAfter.npcs.every((npc) => !Object.hasOwn(npc, "knows")),
    true,
  );

  const normalTurn = await host.invoke("GET", `/campaigns/${campaignId}/turns/${act.turnId}`);
  assert.equal(normalTurn.status, 200);
  assert.equal(Object.hasOwn(normalTurn.body, "gm"), false);
  assert.equal(Object.hasOwn(normalTurn.body.turn, "model"), false);
  assert.equal(JSON.stringify(normalTurn.body).includes("HIDDEN_"), false);
  assert.equal(JSON.stringify(normalTurn.body).includes("rawOutputs"), false);
  assert.equal(JSON.stringify(normalTurn.body).includes("KNOWS_HIDDEN_TEST"), false);
  assert.equal(
    normalTurn.body.turn.stateAfter.npcs.every((npc) => !Object.hasOwn(npc, "knows")),
    true,
  );

  const gmTurn = await host.invoke("GET", `/campaigns/${campaignId}/turns/${act.turnId}?gm=1`);
  assert.equal(gmTurn.status, 200);
  assert.ok(gmTurn.body.gm.model.promptCharacters > 0);
  assert.equal(gmTurn.body.gm.model.rawOutputs[0].attempt, "first");
  assert.equal(gmTurn.body.gm.model.rawOutputs[0].text, "The ferryman looks up.");
  assert.equal(Object.hasOwn(gmTurn.body.gm, "planCall"), true);
  assert.equal(gmTurn.body.gm.planCall, null);
  assert.equal(Object.hasOwn(gmTurn.body.gm, "push"), true);
  assert.equal(gmTurn.body.gm.plan.hook, "HIDDEN_HOOK");
  assert.ok(gmTurn.body.gm.operations.threads);
  assert.equal(Array.isArray(gmTurn.body.gm.operations.facts), true);
  assert.equal(JSON.stringify(gmTurn.body.gm).includes("HIDDEN_SIDE_SECRET"), true);

  const plans = await host.invoke("GET", `/campaigns/${campaignId}/plans`);
  assert.equal(plans.status, 200, JSON.stringify(plans.body));
  assert.equal(plans.body.plan.hook, "HIDDEN_HOOK");
  const plansNpc = plans.body.npcs.find((npc) => npc.id === "npc:1");
  assert.deepEqual(plansNpc?.knows, ["KNOWS_HIDDEN_TEST"]);
  assert.equal(plans.body.pressures[0].moves.length, 4);
  assert.equal("nextMove" in plans.body.pressures[0], false);
  assert.equal("actorId" in plans.body.pressures[0], false);
  const closedScene = plans.body.facts.find((fact) => fact.text === "The dock is slick.");
  assert.ok(closedScene, "GM facts include closed scene facts");
  assert.equal(closedScene.status, "closed");
  const closedUnlinkedClue = plans.body.facts.find((fact) => fact.text === "The tide is rising.");
  assert.ok(closedUnlinkedClue, "GM facts include closed unlinked clues");
  assert.equal(closedUnlinkedClue.status, "closed");
  const lastingClue = plans.body.facts.find((fact) => fact.text === "A lasting clue.");
  assert.ok(lastingClue, "GM facts include linked clues");
  assert.equal(lastingClue.status, "active");
  assert.equal(
    plans.body.quests.every((quest) => "threadId" in quest),
    true,
  );

  const recordsPrompt = host.models.calls.chatInputs
    .filter((call) => callKindOf(call.messages) === "records")
    .at(-1)
    .messages.map((message) => message.content)
    .join("\n");
  assert.match(recordsPrompt, /- pressure:1: Lock Guild \| active/u);
  for (const hidden of [
    "HIDDEN_PRESSURE_GOAL",
    "HIDDEN_PRESSURE_SIGN",
    "HIDDEN_PRESSURE_CONSEQUENCE",
    "HIDDEN_MOVE_ONE",
    "HIDDEN_MAIN_SECRET",
    "HIDDEN_SIDE_SECRET",
    "HIDDEN_HOOK",
  ]) {
    assert.equal(recordsPrompt.includes(hidden), false, `Records prompt hides ${hidden}`);
  }
  assert.match(recordsPrompt, /- thread:1: Open the river/u);

  const openingNarrator = narratorCalls(host)
    .at(0)
    .messages.map((message) => message.content)
    .join("\n");
  assert.equal(openingNarrator.includes("HIDDEN_MAIN_SECRET"), false);
  assert.equal(openingNarrator.includes("HIDDEN_SIDE_SECRET"), false);
  assert.equal(openingNarrator.includes("A flooded river city where the locks stay closed"), false);
  assert.equal(openingNarrator.includes("the player read the pitch"), false);
  assert.match(
    openingNarrator,
    /## Opening location \(the whole area; most of it is not seen yet\)\nYou stand at the river dock\./u,
  );
  const actNarrator = narratorCalls(host)
    .at(-1)
    .messages.map((message) => message.content)
    .join("\n");
  assert.equal(actNarrator.includes(OPENING_SCENERY_HEADER), true);
  assert.match(actNarrator, /You stand at the river dock\./u);
  for (const body of [detail.body, normalTurn.body, gmTurn.body, plans.status === 200 ? plans.body : {}]) {
    assert.equal(
      JSON.stringify(body).includes(OPENING_SCENERY_HEADER),
      false,
      "scenery stays inside the Narrator prompt only",
    );
  }
  assert.equal(JSON.stringify(detail.body).includes("You stand at the river dock."), false);
  assert.equal(JSON.stringify(normalTurn.body).includes("You stand at the river dock."), false);

  const decisionPrompt = decisionCalls(host)
    .at(-1)
    .messages.map((message) => message.content)
    .join("\n");
  for (const hidden of ["HIDDEN_HOOK", "HIDDEN_MAIN_SECRET", "Story plan", "Live threads"]) {
    assert.equal(decisionPrompt.includes(hidden), false, `Decision prompt hides ${hidden}`);
  }
});

test("correction receipts hide GM field values and show public new values", async (t) => {
  const chat = scriptedChat({
    narrator: () => proseReply("The ferryman looks up."),
    records: (messages) => {
      const user = messages.at(-1)?.content ?? "";
      if (/Turn type:\s*opening/u.test(user)) return openingRecordsReply();
      return recordsReply();
    },
  });
  const host = await createHost(t, { "conn-1": { chat } });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opened = await openCampaign(host, campaignId);

  const SENTINEL_WANT = "SENTINEL_HIDDEN_WANT_xyz";
  const SENTINEL_KNOWS = "SENTINEL_HIDDEN_KNOWS_xyz";
  const PUBLIC_SUMMARY = "The ferryman now trusts the player.";

  const correction = await commitCorrection(host, campaignId, "req-corr", opened.requestId, [
    {
      kind: "npc",
      id: "npc:1",
      changes: {
        summary: PUBLIC_SUMMARY,
        want: SENTINEL_WANT,
        knows: [SENTINEL_KNOWS],
      },
    },
  ]);
  assert.equal(correction.status, "committed", JSON.stringify(correction));

  const turnResponse = await host.invoke("GET", `/campaigns/${campaignId}/turns/${correction.turnId}`);
  assert.equal(turnResponse.status, 200, JSON.stringify(turnResponse.body));
  const view = turnResponse.body.turn;
  const serialized = JSON.stringify(view);

  // Hidden GM field values never appear in the public correction DTO.
  assert.equal(serialized.includes(SENTINEL_WANT), false, "want sentinel stays hidden");
  assert.equal(serialized.includes(SENTINEL_KNOWS), false, "knows sentinel stays hidden");

  // The public value appears with its human label and record label.
  assert.equal(serialized.includes(PUBLIC_SUMMARY), true, "public summary value is present");

  const correctionView = view.correction;
  assert.equal(correctionView.edits.length, 1, "one public edit");
  assert.equal(correctionView.edits[0].recordLabel, "Ferryman", "record label is the plain name");
  assert.equal(
    correctionView.edits[0].recordLabel.includes("npc:1"),
    false,
    "record label has no raw NPC id",
  );
  assert.deepEqual(correctionView.edits[0].values, [
    { field: "summary", label: "Summary", text: PUBLIC_SUMMARY },
  ]);
  assert.deepEqual(correctionView.edits[0].fields, ["summary"], "fields lists only public fields");
  for (const value of correctionView.edits[0].values) {
    assert.equal(value.text.includes("npc:1"), false, `value text for ${value.field} has no raw id`);
  }
});
