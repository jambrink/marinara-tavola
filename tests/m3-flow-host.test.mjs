import test from "node:test";
import assert from "node:assert/strict";
import {
  CHILD_SAFETY_RULE,
  NARRATOR_AFTERMATH_SUFFIX,
  NARRATOR_STORY_END_PREFIX,
  OPENING_SCENERY_HEADER,
  outcomeDirection,
  RECORDS_FINALE_HOW_SENTENCE,
  WORLD_RESOLVES_ENDING,
} from "../src/core/prompt.ts";
import { carryingLine, storyEnded } from "../src/core/world.ts";
import { planOutputExhaustedNotice } from "../src/client/pure.ts";
import { estimatePromptTokens, planOutputTokenCap, promptTokenBudget } from "../src/core/prompt-base.ts";
import { computeMaxTokens, PLAN_MAX_OUTPUT_TOKENS } from "../src/server/generator.ts";
import { callKindOf, decisionCalls, waitForCondition, waitForJob, responseOk } from "./fake-host.mjs";
import {
  commitAct,
  commitBackOff,
  commitCorrection,
  commitRegenerate,
  commitRoll,
  createCampaign,
  createHost,
  decisionCheckReply,
  decisionReply,
  fixedUuidSequence,
  openCampaign,
  openingRecordsReply,
  progressIdFor,
  proseReply,
  recordsReply,
  startAct,
  startRoll,
  writeCounts,
} from "./host-kit.mjs";

function lastUser(messages) {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index]?.role === "user") return messages[index].content;
  }
  return "";
}

const SECURED_NARRATOR_PREFIX =
  "Secured this chapter (keep; do not take back, devalue, or threaten again unless the player character puts it at risk): ";
const SECURED_DECISION_PREFIX =
  "Secured this chapter (stay won unless the player character puts them at risk again): ";
const MISSED_NARRATOR_PREFIX =
  "Missed in this scene (approach closed; if the player repeats it, show it still closed, not success): ";
const MISSED_DECISION_PREFIX =
  "Missed in this scene (no check on a listed approach unless the action tries a new approach or says what changed): ";
const CORNERED_SUFFIX =
  " This is another miss in this scene. End the scene with this miss's stated result: the player character is driven off, taken, or slips away, and the story moves to a later moment. Say briefly how the player character gets there. No ally moves the player character or chooses the way out for them; only the stated miss does. The player character keeps everything already held.";

const seedFor = (tail) => tail.padStart(32, "0");

function kindPromptTexts(host, kind) {
  return host.models.calls.chatInputs
    .filter((call) => callKindOf(call.messages) === kind)
    .map((call) => call.messages.map((message) => message.content).join("\n"));
}

function narratorPromptTexts(host) {
  return kindPromptTexts(host, "narrator");
}

function prefixedLine(prompt, prefix) {
  const lines = prompt.split("\n").filter((line) => line.startsWith(prefix));
  assert.equal(lines.length, 1, prompt);
  return lines[0];
}

function securedLine(prompt) {
  return prefixedLine(prompt, SECURED_NARRATOR_PREFIX);
}

function missedLine(prompt) {
  return prefixedLine(prompt, MISSED_NARRATOR_PREFIX);
}

function securedDecisionLine(prompt) {
  return prefixedLine(prompt, SECURED_DECISION_PREFIX);
}

function makeChat(queues = {}) {
  const counts = { plan: 0, replan: 0, decision: 0, narrator: 0, records: 0 };
  const chat = (messages, options) => {
    const kind = callKindOf(messages);
    if (kind in counts) {
      const queue = queues[kind];
      if (Array.isArray(queue) && queue.length > 0) {
        const index = counts[kind];
        counts[kind] += 1;
        const entry = queue[Math.min(index, queue.length - 1)];
        return typeof entry === "function" ? entry(messages, options) : entry;
      }
      counts[kind] += 1;
    }
    if (kind === "decision") return decisionReply(null);
    if (kind === "plan") {
      return responseOk(defaultPlan());
    }
    if (kind === "replan") {
      return { content: "not json", finishReason: "stop" };
    }
    if (kind === "narrator") {
      const user = lastUser(messages);
      return proseReply(
        /^# Your job\n\nOPENING$/mu.test(user) ? "Rain falls on the river city." : "The ferryman looks up.",
      );
    }
    if (kind === "records") {
      return /Turn type:\s*opening/u.test(lastUser(messages))
        ? openingRecordsReply()
        : recordsReply({ recap: "The ferryman looks up." });
    }
    return { content: "{}", finishReason: "stop" };
  };
  return { chat, counts };
}

function autoFinaleRecords(options = {}) {
  const {
    openingReply = null,
    normalRecap = "The ferryman looks up.",
    closeRecap = "Chapter ends.",
    extraClosedThreadIds = [],
  } = options;
  return (messages) => {
    const user = messages.map((message) => message.content).join("\n");
    if (/Turn type:\s*opening/u.test(user)) {
      return openingReply ? openingReply(messages) : openingRecordsReply();
    }
    const finale = /- (thread:\d+): [^\n]*\(finale\)/u.exec(user);
    if (finale) {
      const closedThreads = [finale[1], ...extraClosedThreadIds.filter((id) => id !== finale[1])];
      return recordsReply({ recap: closeRecap, closedThreads, usedComplication: false });
    }
    return recordsReply({ recap: normalRecap });
  };
}

async function commitUntilChapterEnd(host, campaignId, head, prefix, options = {}) {
  const { maxActs = 80, actionText = "Continue.", startingIndex = 1 } = options;
  let current = head;
  for (let index = startingIndex; index < startingIndex + maxActs; index += 1) {
    const act = await commitAct(host, campaignId, `${prefix}-${index}`, current.requestId, {
      kind: "do",
      text: `${actionText} ${index}`,
    });
    const turn = host.documents.peek(act.turnId).data;
    if (turn.chapterEnd !== null) {
      return { act, turn, actsCommitted: index - startingIndex + 1 };
    }
    current = act;
  }
  throw new Error("Chapter did not end within the scripted act limit.");
}

function defaultPlan(overrides = {}) {
  return {
    hook: "HIDDEN_HOOK",
    opening: "You stand at the river dock.",
    threads: [
      {
        title: "Main thread",
        objective: "Find who closed the locks.",
        lead: "The lock keeper's ledger",
        contact: "The ferryman",
        secret: "HIDDEN_MAIN_SECRET",
        turn: "HIDDEN_MAIN_TURN",
        conclusion: "HIDDEN_MAIN_CONCLUSION",
      },
    ],
    pressures: [],
    ...overrides,
  };
}

function twoThreadPlan(overrides = {}) {
  return defaultPlan({
    threads: [
      {
        title: "Main thread",
        objective: "Find who closed the locks.",
        lead: "The lock keeper's ledger",
        contact: "The ferryman",
        secret: "HIDDEN_MAIN_SECRET",
        turn: "HIDDEN_MAIN_TURN",
        conclusion: "HIDDEN_MAIN_CONCLUSION",
      },
      {
        title: "Side thread",
        objective: "Watch the tide.",
        lead: "A marked post",
        contact: "HIDDEN_SIDE_CONTACT",
        secret: "HIDDEN_SIDE_SECRET",
        turn: "HIDDEN_SIDE_TURN",
        conclusion: "HIDDEN_SIDE_CONCLUSION",
      },
    ],
    ...overrides,
  });
}

function withPlanPressure(plan) {
  return {
    ...plan,
    pressures: [
      {
        name: "Lock Guild",
        goal: "Keep the locks closed",
        sign: "Chains rattle",
        consequence: "The lower district floods.",
        moves: ["Close one gate.", "Close two gates.", "Close three gates.", "Close all gates."],
      },
    ],
  };
}

function turnDocuments(host) {
  return [...host.documents.records.values()].filter((record) => record.kind === "turn");
}

async function updateStoredTurn(host, turnId, mutate) {
  const record = host.documents.peek(turnId);
  const data = structuredClone(record.data);
  mutate(data);
  const updated = await host.documents.store.update({
    id: turnId,
    packageId: "tavola",
    expectedRevision: record.revision,
    name: record.name,
    description: record.description,
    data,
    updatedAt: record.updatedAt,
  });
  assert.notEqual(updated, null, "stored turn fixture updated");
}

function messagesCharacters(messages) {
  return messages.reduce((total, message) => total + message.content.length, 0);
}

test("opening Plan salvage order commits code-owned threads and pressure with GM-only notices", async (t) => {
  const planRaw = {
    hook: "  ",
    opening: "You stand at the river dock.",
    threads: [
      {
        title: "Main".repeat(40),
        objective: "Find the key.",
        lead: "The ledger",
        contact: "The ferryman",
        secret: "The guild holds it.",
        turn: "Main turn",
        conclusion: "Main conclusion",
      },
      { title: "Broken side", objective: 3, lead: "Lead", secret: "Secret", turn: "T", conclusion: "C" },
      {
        title: "Side one",
        objective: "Objective one",
        lead: "Lead one",
        secret: "Secret one",
        turn: "Turn one",
        conclusion: "Conclusion one",
      },
      {
        title: "Side two",
        objective: "Objective two",
        lead: "Lead two",
        secret: "Secret two",
        turn: "Turn two",
        conclusion: "Conclusion two",
      },
      {
        title: "Side three",
        objective: "Objective three",
        lead: "Lead three",
        secret: "Secret three",
        turn: "Turn three",
        conclusion: "Conclusion three",
      },
    ],
    pressures: [
      { name: "Broken", goal: "G", sign: "S", consequence: "C", moves: ["one", "two", "three"] },
      {
        name: "First valid",
        goal: "Hold the locks",
        sign: "Chains rattle",
        consequence: "The lower district floods.",
        moves: ["One.", "Two.", "Three.", "Four."],
      },
      {
        name: "Second valid",
        goal: "G2",
        sign: "S2",
        consequence: "C2",
        moves: ["One.", "Two.", "Three.", "Four."],
      },
    ],
  };
  const pitch = "A flooded river city with a hidden key.";
  const { chat } = makeChat({
    plan: [responseOk(planRaw)],
    records: [
      openingRecordsReply({
        advanced: ["thread:1", "thread:2"],
        closedThreads: ["thread:3"],
      }),
    ],
  });
  const host = await createHost(t, { "conn-1": { chat, maxContext: 20000, maxOutputTokens: 8192 } });
  const created = await createCampaign(host, { openingPlan: pitch });
  const campaignId = created.campaign.id;
  const opened = await openCampaign(host, campaignId);
  const turn = host.documents.peek(opened.turnId).data;

  const planCalls = host.models.calls.chatInputs.filter((call) => callKindOf(call.messages) === "plan");
  assert.equal(planCalls.length, 1);
  assert.equal(planCalls[0].maxTokens, 8192);
  assert.equal(planCalls[0].reasoningEffort, undefined);
  assert.equal(planCalls[0].messages[0].content.endsWith(CHILD_SAFETY_RULE), true);
  assert.match(planCalls[0].messages.map((message) => message.content).join("\n"), new RegExp(pitch));
  assert.equal(turn.planCall.status, "created");
  assert.equal(turn.planCall.trigger, "opening");
  assert.equal(turn.planCall.model.promptCharacters, messagesCharacters(planCalls[0].messages));

  assert.equal(turn.stateAfter.plan.hook, "Find the key.");
  assert.equal(turn.stateAfter.plan.opening, "You stand at the river dock.");
  assert.deepEqual(
    turn.stateAfter.plan.threads.map((thread) => ({
      id: thread.id,
      title: thread.title,
      pushes: thread.pushes,
      inPlay: thread.inPlay,
      progress: thread.lastProgressStoryPoint,
      act: thread.lastProgressAct,
    })),
    [
      {
        id: "thread:1",
        title: `${"Main".repeat(40).slice(0, 119)}…`,
        pushes: 0,
        inPlay: false,
        progress: 0,
        act: 0,
      },
      { id: "thread:2", title: "Side one", pushes: 0, inPlay: false, progress: 0, act: 0 },
      { id: "thread:3", title: "Side two", pushes: 0, inPlay: false, progress: 0, act: 0 },
    ],
  );
  assert.equal(turn.stateAfter.plan.idleActs, 0);
  assert.equal(turn.stateAfter.plan.actCount, 0);
  assert.equal(turn.stateAfter.pressures.length, 1);
  const pressure = turn.stateAfter.pressures[0];
  assert.equal(pressure.id, "pressure:1");
  assert.equal(pressure.name, "First valid");
  assert.equal(pressure.status, "active");
  assert.equal(pressure.cadence, 4);
  assert.deepEqual(pressure.clock, { segments: 4, filled: 0 });
  assert.equal(pressure.lastMoveStoryPoint, 1);
  assert.equal(pressure.nudgedStoryPoint, null);
  assert.deepEqual(pressure.moves, ["One.", "Two.", "Three.", "Four."]);
  assert.deepEqual(turn.operations.pressures, [
    {
      op: "create",
      id: "pressure:1",
      name: "First valid",
      goal: "Hold the locks",
      sign: "Chains rattle",
      consequence: "The lower district floods.",
      moves: ["One.", "Two.", "Three.", "Four."],
      status: "active",
      clock: { segments: 4, filled: 0 },
      cadence: 4,
      lastMoveStoryPoint: 1,
      nudgedStoryPoint: null,
    },
  ]);
  assert.deepEqual(
    turn.operations.threads,
    { advanced: ["thread:1"], closed: [] },
    "opening closedThreads drops and only main advanced is recorded",
  );
  assert.equal(
    turn.operations.quests.some((entry) => entry.origin === "thread_progress"),
    true,
  );
  assert.equal(
    turn.notices.some((notice) => notice.code === "plan_salvaged"),
    true,
  );
  assert.equal(
    turn.notices.some(
      (notice) => notice.code === "records_item_dropped" && notice.path === "records.closedThreads",
    ),
    true,
  );
  assert.equal(
    turn.notices.some(
      (notice) => notice.code === "records_item_dropped" && notice.path === "records.advanced",
    ),
    true,
  );

  const normal = await host.invoke("GET", `/campaigns/${campaignId}/turns/${opened.turnId}`);
  assert.equal(normal.status, 200);
  assert.equal(normal.body.turn.notices.length, 0, "plan salvage and Records notices stay GM-only");
  const gm = await host.invoke("GET", `/campaigns/${campaignId}/turns/${opened.turnId}?gm=1`);
  assert.equal(gm.status, 200);
  assert.equal(
    gm.body.gm.notices.some((notice) => notice.code === "plan_salvaged"),
    true,
  );
  assert.equal(gm.body.gm.operations.threads.advanced.length, 1);

  const narratorCall = host.models.calls.chatInputs.find((call) => callKindOf(call.messages) === "narrator");
  const recordsCall = host.models.calls.chatInputs.find((call) => callKindOf(call.messages) === "records");
  const narratorText = narratorCall.messages.map((message) => message.content).join("\n");
  assert.equal(narratorText.includes(pitch), false);
  assert.equal(narratorText.includes("the player read the pitch"), false);
  assert.equal(narratorText.includes("Story pitch:"), false);
  assert.match(
    narratorText,
    /## Opening location \(the whole area; most of it is not seen yet\)\nYou stand at the river dock\./u,
  );
  assert.equal(narratorText.includes("The guild holds it."), false);
  assert.equal(narratorText.includes("lead: The ledger"), false);
  assert.equal(narratorText.includes("Secret one"), false);
  assert.equal(narratorText.includes("Secret two"), false);
  const recordsText = recordsCall.messages.map((message) => message.content).join("\n");
  assert.match(recordsText, /- thread:1: Main/u);
  assert.match(recordsText, new RegExp(pitch));
  assert.equal(recordsText.includes("The guild holds it."), false);
  assert.equal(recordsText.includes("Secret one"), false);
  assert.equal(recordsText.includes("Secret two"), false);
  assert.equal(turn.model.promptCharacters, messagesCharacters(narratorCall.messages));
  assert.equal(turn.records.model.promptCharacters, messagesCharacters(recordsCall.messages));
  assert.equal(
    host.models.calls.chatInputs.some((call) => callKindOf(call.messages) === "decision"),
    false,
  );
});

test("opening Plan repair, invalid main, provider, capacity, and Narrator failure retry semantics", async (t) => {
  let repairCount = 0;
  const repairChat = makeChat({
    plan: [
      () => {
        repairCount += 1;
        return repairCount === 1
          ? { content: "not json", finishReason: "stop", usage: { promptTokens: 5, completionTokens: 7 } }
          : {
              ...responseOk(defaultPlan()),
              usage: { promptTokens: 6, completionTokens: 8 },
            };
      },
    ],
  });
  const repairHost = await createHost(t, {
    "conn-1": { chat: repairChat.chat, maxContext: 20000, maxOutputTokens: 8192 },
  });
  const repairCreated = await createCampaign(repairHost);
  const repairOpen = await openCampaign(repairHost, repairCreated.campaign.id);
  const repaired = repairHost.documents.peek(repairOpen.turnId).data;
  assert.equal(repaired.planCall.model.repairAttempted, true);
  assert.equal(repaired.planCall.model.repairSucceeded, true);
  assert.equal(repaired.planCall.model.usage.promptTokens, 11);
  assert.equal(repaired.planCall.model.usage.outputTokens, 15);
  assert.deepEqual(
    repaired.planCall.model.rawOutputs.map((entry) => entry.attempt),
    ["first", "repair"],
  );
  const planInputs = repairHost.models.calls.chatInputs.filter(
    (call) => callKindOf(call.messages) === "plan",
  );
  assert.equal(planInputs.length, 2);
  assert.equal(
    repaired.planCall.model.promptCharacters,
    Math.max(...planInputs.map((call) => messagesCharacters(call.messages))),
  );
  const repairMessage = planInputs[1].messages.at(-1);
  assert.equal(repairMessage.content.endsWith(CHILD_SAFETY_RULE), true);
  assert.match(repairMessage.content, /Format errors:/u);
  assert.match(repairMessage.content, /Previous reply:/u);

  const invalidMain = (() => {
    const broken = defaultPlan();
    broken.threads = [
      { title: "", objective: "Objective", lead: "Lead", secret: "Secret" },
      broken.threads[0],
    ];
    return broken;
  })();
  for (const scenario of [
    {
      name: "invalid main after repair",
      plan: [responseOk(invalidMain)],
      expectedCode: "format_invalid",
      expectedPlanCalls: 2,
      narrator: [proseReply("Should not run.")],
    },
    {
      name: "Plan provider failure",
      plan: [
        () => {
          throw new Error("plan provider failed");
        },
      ],
      expectedCode: "provider_error",
      expectedPlanCalls: 1,
      narrator: [proseReply("Should not run.")],
    },
    {
      name: "empty Plan opening with a saved pitch",
      plan: [responseOk(defaultPlan({ opening: "   " }))],
      expectedCode: "format_invalid",
      expectedPlanCalls: 2,
      narrator: [proseReply("Should not run.")],
    },
  ]) {
    const { chat } = makeChat({ plan: scenario.plan, narrator: scenario.narrator });
    const host = await createHost(t, { "conn-1": { chat } });
    const created = await createCampaign(host);
    const campaignId = created.campaign.id;
    const started = await host.invoke("POST", `/campaigns/${campaignId}/opening`, {
      requestId: "req-plan-fail",
      expectedHeadRequestId: null,
    });
    assert.equal(started.status, 202, scenario.name);
    const settled = await waitForJob(host.invoke, started.body.jobId);
    assert.equal(settled.body.status, "failed", scenario.name);
    assert.equal(settled.body.error.code, scenario.expectedCode, scenario.name);
    assert.match(settled.body.error.message, /Retry plans the story again\./u, scenario.name);
    const planCalls = host.models.calls.chatInputs.filter((call) => callKindOf(call.messages) === "plan");
    assert.equal(planCalls.length, scenario.expectedPlanCalls, scenario.name);
    assert.equal(
      host.models.calls.chatInputs.some((call) => callKindOf(call.messages) === "narrator"),
      false,
      scenario.name,
    );
    assert.equal(turnDocuments(host).length, 0, scenario.name);
    assert.equal(host.documents.peek(progressIdFor(campaignId)).data.inflight, null, scenario.name);
  }

  const capacityHost = await createHost(t, { "conn-1": { maxContext: 500, maxOutputTokens: 8192 } });
  const capacityCampaign = await createCampaign(capacityHost);
  const capacityStarted = await capacityHost.invoke(
    "POST",
    `/campaigns/${capacityCampaign.campaign.id}/opening`,
    { requestId: "req-plan-capacity", expectedHeadRequestId: null },
  );
  const capacitySettled = await waitForJob(capacityHost.invoke, capacityStarted.body.jobId);
  assert.equal(capacitySettled.body.status, "failed");
  assert.equal(capacitySettled.body.error.code, "capacity");
  assert.match(capacitySettled.body.error.message, /Retry plans the story again\./u);
  assert.equal(capacityHost.models.calls.chatComplete, 0);
  assert.equal(turnDocuments(capacityHost).length, 0);

  const narratorAttempts = { narrator: 0 };
  const { chat } = makeChat({
    narrator: [
      () => {
        narratorAttempts.narrator += 1;
        throw new Error("narrator failed");
      },
      proseReply("Rain falls."),
    ],
  });
  const host = await createHost(t, { "conn-1": { chat } });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const failed = await host.invoke("POST", `/campaigns/${campaignId}/opening`, {
    requestId: "req-narrator-fail",
    expectedHeadRequestId: null,
  });
  const failedSettled = await waitForJob(host.invoke, failed.body.jobId);
  assert.equal(failedSettled.body.status, "failed");
  assert.equal(failedSettled.body.error.code, "provider_error");
  assert.match(failedSettled.body.error.message, /Retry plans the story again\./u);
  assert.equal(turnDocuments(host).length, 0);
  assert.equal(host.documents.peek(progressIdFor(campaignId)).data.inflight, null);
  const planCallsBeforeRetry = host.models.calls.chatInputs.filter(
    (call) => callKindOf(call.messages) === "plan",
  ).length;
  assert.equal(planCallsBeforeRetry, 1);
  const retried = await openCampaign(host, campaignId, "req-retry-open");
  const retriedPlanCalls = host.models.calls.chatInputs.filter(
    (call) => callKindOf(call.messages) === "plan",
  ).length;
  assert.equal(retriedPlanCalls, 2, "Retry plans the story again with no cached draft");
  assert.equal(host.documents.peek(retried.turnId).data.planCall.status, "created");
});

test("opening regeneration copies plan and pressure without plan calls or replaying old Records effects", async (t) => {
  const plan = withPlanPressure(twoThreadPlan());
  const { chat, counts } = makeChat({
    plan: [responseOk(plan)],
    records: [
      openingRecordsReply({ advanced: ["thread:1"] }),
      openingRecordsReply({ scene: { location: "New dock", present: ["new:npc:0"] } }),
    ],
  });
  const host = await createHost(t, { "conn-1": { chat } });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const pitch = created.campaign.openingPlan;
  const opened = await openCampaign(host, campaignId, "req-open");
  const openingNarrator = host.models.calls.chatInputs
    .filter((call) => callKindOf(call.messages) === "narrator")
    .at(-1)
    .messages.map((message) => message.content)
    .join("\n");
  assert.equal(openingNarrator.includes(pitch), false);
  assert.match(
    openingNarrator,
    /## Opening location \(the whole area; most of it is not seen yet\)\nYou stand at the river dock\./u,
  );

  const target = host.documents.peek(opened.turnId).data;
  assert.equal(
    target.operations.quests.some((entry) => entry.origin === "thread_progress"),
    true,
  );
  assert.equal(counts.plan, 1);
  const planCallsBefore = host.models.calls.chatInputs.filter(
    (call) => callKindOf(call.messages) === "plan",
  ).length;
  const regen = await commitRegenerate(
    host,
    campaignId,
    "req-regen-opening",
    opened.turnId,
    opened.requestId,
  );
  const regenTurn = host.documents.peek(regen.turnId).data;
  const regenNarrator = host.models.calls.chatInputs
    .filter((call) => callKindOf(call.messages) === "narrator")
    .at(-1)
    .messages.map((message) => message.content)
    .join("\n");
  assert.equal(regenNarrator.includes(pitch), false);
  assert.match(
    regenNarrator,
    /## Opening location \(the whole area; most of it is not seen yet\)\nYou stand at the river dock\./u,
  );
  assert.match(regenNarrator, /# Your job\n\nOPENING\n- Write the first scene of the story/u);
  const planCallsAfter = host.models.calls.chatInputs.filter(
    (call) => callKindOf(call.messages) === "plan",
  ).length;
  assert.equal(planCallsAfter, planCallsBefore, "regenerated opening makes no Plan call");
  assert.deepEqual(regenTurn.planCall, {
    status: "copied",
    trigger: "opening",
    model: null,
    failureCode: null,
  });
  assert.deepEqual(regenTurn.stateAfter.plan, target.stateAfter.plan);
  assert.deepEqual(regenTurn.stateAfter.pressures, target.stateAfter.pressures);
  assert.deepEqual(regenTurn.operations.pressures, target.operations.pressures);
  assert.equal(
    regenTurn.operations.quests.some((entry) => entry.origin === "thread_progress"),
    false,
    "old Records thread effects are not replayed",
  );
  assert.equal(regenTurn.operations.threads.advanced.length, 0);
  assert.equal(regenTurn.stateAfter.scene.location, "New dock");
});

test("closing a side thread does not trigger Replan while a non-cold thread remains", async (t) => {
  const { chat, counts } = makeChat({
    plan: [responseOk(twoThreadPlan())],
    records: [
      openingRecordsReply(),
      recordsReply({
        recap: "A side lead appears.",
        quests: [
          {
            op: "create",
            ref: "new:quest:0",
            title: "Watch the tide",
            kind: "side",
            status: "offered",
            objective: "Watch the tide.",
            threadId: "thread:2",
          },
        ],
      }),
      recordsReply({
        recap: "Side closed.",
        quests: [{ op: "update", id: "quest:2", changes: { status: "abandoned" } }],
      }),
      recordsReply({ recap: "Next act." }),
    ],
  });
  const host = await createHost(t, { "conn-1": { chat } });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opening = await openCampaign(host, campaignId);
  const leadAct = await commitAct(host, campaignId, "req-side-lead", opening.requestId, {
    kind: "do",
    text: "Pick up the side lead.",
  });
  const leadTurn = host.documents.peek(leadAct.turnId).data;
  assert.equal(leadTurn.stateAfter.quests.find((quest) => quest.id === "quest:2").threadId, "thread:2");
  const closeAct = await commitAct(host, campaignId, "req-close-side", leadAct.requestId, {
    kind: "do",
    text: "Close the side thread.",
  });
  const closedTurn = host.documents.peek(closeAct.turnId).data;
  assert.deepEqual(
    closedTurn.stateAfter.plan.threads.map((thread) => thread.id),
    ["thread:1"],
  );
  assert.equal(closedTurn.stateAfter.quests.find((quest) => quest.id === "quest:2").status, "abandoned");
  assert.equal(
    closedTurn.stateAfter.quests.some((quest) => quest.threadId === "thread:2"),
    false,
  );
  assert.equal(
    closedTurn.notices.some((notice) => notice.code === "side_close_ignored"),
    false,
  );
  const next = await commitAct(host, campaignId, "req-after-side", closeAct.requestId, {
    kind: "do",
    text: "Continue.",
  });
  const nextTurn = host.documents.peek(next.turnId).data;
  assert.equal(nextTurn.planCall, null, "a side closure alone never requests Replan");
  assert.equal(counts.replan, 0);
  assert.equal(
    host.models.calls.chatInputs.some((call) => callKindOf(call.messages) === "replan"),
    false,
  );
});

test("a fresh act runs derived Replan before Decision under the planning label and applies the live set", async (t) => {
  let resolveReplan;
  const replanPending = new Promise((resolve) => {
    resolveReplan = resolve;
  });
  let resolveDecision;
  const decisionPending = new Promise((resolve) => {
    resolveDecision = resolve;
  });
  const replanCall = (messages) => {
    const text = messages.map((message) => message.content).join("\n");
    assert.match(text, /Chapter Replan:/u);
    assert.match(text, /Closing turn:/u);
    assert.match(text, /CURRENT PLAYER ACTION \(Do\): Rebuild the plan\./u);
    assert.match(text, /Earlier actions:/u);
    assert.match(text, /Step two\./u);
    assert.match(text, /Recent recaps:/u);
    assert.match(text, /Scene: River dock/u);
    assert.match(text, /Present: npc:1: Ferryman/u);
    return replanPending;
  };
  const decisionCall = () => decisionPending;
  const fitMaxTokens = [];
  const { chat, counts } = makeChat({
    plan: [responseOk(twoThreadPlan())],
    records: [autoFinaleRecords({ closeRecap: "Chapter ends." })],
    replan: [replanCall],
    decision: [
      (messages) =>
        /PLAYER ACTION \(Do\): Rebuild the plan\./u.test(lastUser(messages))
          ? decisionCall()
          : decisionReply(null),
    ],
  });
  const host = await createHost(t, {
    "conn-1": {
      chat,
      maxContext: 32768,
      maxOutputTokens: null,
      fit: (messages, options) => {
        fitMaxTokens.push(options?.maxTokens);
        return {
          messages,
          maxTokens: options?.maxTokens,
          estimatedTokensBefore: 120,
          estimatedTokensAfter: 120,
          trimmed: false,
        };
      },
    },
  });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opening = await openCampaign(host, campaignId);
  const closedChapter = await commitUntilChapterEnd(host, campaignId, opening, "req-act", {
    actionText: "Step two.",
  });
  const closedTurn = closedChapter.turn;
  assert.ok(closedTurn.stateAfter.plan.threads.every((thread) => thread.id !== "thread:1"));
  assert.equal(closedTurn.chapterEnd, 1);
  assert.equal(closedTurn.stateAfter.plan.mainVacant, true);
  assert.equal(closedTurn.stateAfter.plan.chapter, 2);
  const decisionCallsBefore = decisionCalls(host).length;
  const fitCountBeforeReplan = fitMaxTokens.length;
  const nextActCount = closedTurn.stateAfter.plan.actCount + 1;

  const started = await startAct(host, campaignId, "req-act-3-replan", closedChapter.act.requestId, {
    kind: "do",
    text: "Rebuild the plan.",
  });
  assert.equal(started.status, 202, JSON.stringify(started.body));
  await waitForCondition(
    () => host.models.calls.chatInputs.some((call) => callKindOf(call.messages) === "replan"),
    "replan call",
  );
  const planning = await host.invoke("GET", `/jobs/${started.body.jobId}`);
  assert.equal(planning.body.phase, "planning");
  assert.equal(planning.body.phaseLabel, "Planning the story");
  resolveReplan(
    responseOk({
      threads: [
        {
          title: "New lead",
          objective: "Follow the rumor.",
          lead: "A torn notice",
          contact: "The ferryman",
          secret: "HIDDEN_NEW_SECRET",
          turn: "HIDDEN_NEW_TURN",
          conclusion: "HIDDEN_NEW_CONCLUSION",
        },
      ],
    }),
  );
  await waitForCondition(
    () => decisionCalls(host).length > decisionCallsBefore,
    "decision call after replan",
  );
  const deciding = await host.invoke("GET", `/jobs/${started.body.jobId}`);
  assert.equal(deciding.body.phase, "deciding");
  resolveDecision(decisionReply(null));
  const settled = await waitForJob(host.invoke, started.body.jobId);
  assert.equal(settled.body.status, "committed", JSON.stringify(settled.body));
  const turn = host.documents.peek(started.body.turnId).data;
  assert.equal(turn.planCall.status, "replanned");
  assert.equal(turn.planCall.trigger, "chapter");
  assert.equal(turn.planCall.failureCode, null);
  assert.ok(turn.planCall.model.promptCharacters > 0);
  assert.equal(turn.planCall.model.rawOutputs.length, 1);
  assert.equal(turn.planCall.model.rawOutputs[0].attempt, "first");
  assert.match(turn.planCall.model.rawOutputs[0].text, /"title":"New lead"/u);
  assert.ok(turn.timing.startedAt !== null && turn.timing.proseReadyAt !== null);
  assert.equal(Date.parse(turn.timing.startedAt) <= Date.parse(turn.timing.proseReadyAt), true);
  assert.equal(turn.stateAfter.plan.lastReplanAttemptStoryPoint, null);
  assert.equal(turn.stateAfter.plan.actCount, nextActCount);
  assert.equal(turn.stateAfter.plan.threads.length, 1);
  assert.equal(turn.stateAfter.plan.threads[0].id, "thread:3");
  assert.equal(turn.stateAfter.plan.threads[0].title, "New lead");
  assert.equal(turn.stateAfter.plan.mainVacant, false);
  assert.equal(turn.stateAfter.plan.chapter, 2);
  assert.equal(turn.stateAfter.plan.chapterStartAct, nextActCount);
  assert.equal(turn.stateAfter.plan.threads[0].stage, "open");
  assert.equal(turn.stateAfter.plan.threads[0].stageAct, nextActCount);
  assert.equal(turn.chapterReplanCopy !== null, true);
  assert.ok(
    turn.direction === null || (turn.direction.kind === "push" && turn.direction.threadId === "thread:3"),
  );
  if (turn.push !== null) {
    assert.deepEqual(turn.push, { threadId: "thread:3" }, "push may select a thread added by chapter Replan");
  }
  assert.ok(turn.stateAfter.plan.threads[0].pushes <= 1);
  assert.equal(turn.stateAfter.counters.thread, 3);

  const calls = host.models.calls.chatInputs;
  const replanIndex = calls.findIndex((call) => callKindOf(call.messages) === "replan");
  const decisionIndex = calls.findIndex(
    (call, index) => index > replanIndex && callKindOf(call.messages) === "decision",
  );
  assert.ok(replanIndex >= 0 && decisionIndex > replanIndex, "Replan runs before Decision");
  const replanInput = calls[replanIndex];
  assert.equal(replanInput.maxTokens, PLAN_MAX_OUTPUT_TOKENS);
  assert.equal(fitMaxTokens[fitCountBeforeReplan], PLAN_MAX_OUTPUT_TOKENS);
  assert.ok(
    estimatePromptTokens(replanInput.messages) <=
      promptTokenBudget({ maxContext: 32768, maxOutputTokens: null }, PLAN_MAX_OUTPUT_TOKENS),
  );
  for (const call of calls) {
    const kind = callKindOf(call.messages);
    assert.equal(
      call.maxTokens,
      kind === "plan" || kind === "replan" ? PLAN_MAX_OUTPUT_TOKENS : 8192,
      `${kind} call keeps its output allowance`,
    );
  }
  assert.equal(calls[decisionIndex].maxTokens, 8192);
  assert.equal(replanInput.reasoningEffort, undefined);
  assert.equal(replanInput.messages[0].content.endsWith(CHILD_SAFETY_RULE), true);
  const decisionText = calls[decisionIndex].messages.map((message) => message.content).join("\n");
  assert.equal(decisionText.includes("New lead"), false, "Decision prompt gets no plan");
  const narratorText = calls
    .filter((call) => callKindOf(call.messages) === "narrator")
    .at(-1)
    .messages.map((message) => message.content)
    .join("\n");
  assert.match(narratorText, /thread:3: New lead/u);
  const recordsText = calls
    .filter((call) => callKindOf(call.messages) === "records")
    .at(-1)
    .messages.map((message) => message.content)
    .join("\n");
  assert.match(recordsText, /- thread:3: New lead/u);
  assert.equal(recordsText.includes("HIDDEN_NEW_SECRET"), false);
  assert.equal(recordsText.includes("HIDDEN_NEW_TURN"), false);
  assert.equal(recordsText.includes("HIDDEN_NEW_CONCLUSION"), false);
  const chapterReplanCalls = host.models.calls.chatInputs.filter((call) =>
    call.messages[0].content.startsWith("You begin the next chapter"),
  ).length;
  assert.equal(chapterReplanCalls, 1);
  assert.ok(counts.replan >= 1);
});

test("Opening Plan uses the larger Plan-only output allowance and its matching prompt budget", async (t) => {
  const { chat } = makeChat({
    plan: [responseOk(defaultPlan())],
    records: [openingRecordsReply()],
  });
  const fitMaxTokens = [];
  const host = await createHost(t, {
    "conn-1": {
      chat,
      maxContext: 32768,
      maxOutputTokens: null,
      fit: (messages, options) => {
        fitMaxTokens.push(options?.maxTokens);
        return {
          messages,
          maxTokens: options?.maxTokens,
          estimatedTokensBefore: 120,
          estimatedTokensAfter: 120,
          trimmed: false,
        };
      },
    },
  });
  const pitch = "A flooded river city with a hidden key.";
  const created = await createCampaign(host, { openingPlan: pitch });
  const opened = await openCampaign(host, created.campaign.id);
  const turn = host.documents.peek(opened.turnId).data;
  const callFor = (kind) => host.models.calls.chatInputs.find((call) => callKindOf(call.messages) === kind);
  const planCall = callFor("plan");
  const narratorCall = callFor("narrator");
  const recordsCall = callFor("records");
  assert.equal(planCall.maxTokens, PLAN_MAX_OUTPUT_TOKENS);
  assert.equal(planCall.maxTokens, 16384);
  assert.equal(narratorCall.maxTokens, 8192);
  assert.equal(recordsCall.maxTokens, 8192);
  assert.deepEqual(fitMaxTokens, [16384, 8192, 8192]);

  const model = { maxContext: 32768, maxOutputTokens: null };
  assert.equal(computeMaxTokens(null), 8192);
  assert.equal(computeMaxTokens(null, PLAN_MAX_OUTPUT_TOKENS), 16384);
  assert.equal(computeMaxTokens(8192, PLAN_MAX_OUTPUT_TOKENS), 8192);
  assert.equal(promptTokenBudget(model), 23592);
  assert.equal(promptTokenBudget(model, PLAN_MAX_OUTPUT_TOKENS), 15400);
  assert.equal(promptTokenBudget({ maxContext: null, maxOutputTokens: null }, PLAN_MAX_OUTPUT_TOKENS), 8000);
  assert.ok(estimatePromptTokens(planCall.messages) <= promptTokenBudget(model, PLAN_MAX_OUTPUT_TOKENS));
  assert.equal(turn.planCall.trigger, "opening");
  assert.equal(turn.planCall.model.promptCharacters, messagesCharacters(planCall.messages));
});

test("opening Plan, cold Replan, and chapter Replan share the large-context output cap", async (t) => {
  const { chat } = makeChat({
    plan: [responseOk(twoThreadPlan())],
    records: [autoFinaleRecords({ closeRecap: "Chapter one ends." })],
    replan: [
      (messages) => {
        const text = messages.map((message) => message.content).join("\n");
        if (/Chapter Replan:/u.test(text)) {
          return responseOk({
            threads: [
              {
                title: "Chapter two main",
                objective: "Follow the tide bell.",
                lead: "A harbor keeper",
                secret: "HIDDEN_NEXT_SECRET",
                turn: "HIDDEN_NEXT_TURN",
                conclusion: "HIDDEN_NEXT_CONCLUSION",
              },
            ],
          });
        }
        return responseOk({
          threads: [
            {
              id: "thread:1",
              title: "Main thread",
              objective: "Find who closed the locks.",
              lead: "The lock keeper's ledger",
            },
            {
              id: "thread:2",
              title: "Side thread",
              objective: "Watch the tide.",
              lead: "A marked post",
            },
          ],
        });
      },
    ],
  });
  const host = await createHost(t, {
    "conn-1": { chat, maxContext: 131072, maxOutputTokens: null },
  });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opening = await openCampaign(host, campaignId);
  const openingTurn = host.documents.peek(opening.turnId).data;
  const expectedCap = planOutputTokenCap({ maxContext: 131072, maxOutputTokens: null });
  const expectedBudget = promptTokenBudget({ maxContext: 131072, maxOutputTokens: null }, expectedCap);
  assert.equal(expectedCap, 32768);
  assert.equal(expectedBudget, 94371);

  await updateStoredTurn(host, opening.turnId, (turn) => {
    turn.stateAfter.plan.threads[1].pushes = 2;
  });
  const coldAct = await commitAct(host, campaignId, "req-cap-cold", opening.requestId, {
    kind: "do",
    text: "Trigger a cold Replan.",
  });
  await updateStoredTurn(host, coldAct.turnId, (turn) => {
    turn.stateAfter.plan.threads[0].stage = "finale";
  });
  const closed = await commitAct(host, campaignId, "req-cap-close", coldAct.requestId, {
    kind: "do",
    text: "Close chapter one.",
  });
  assert.equal(closed.turnId.startsWith("tavola:turn:"), true);
  const closedTurn = host.documents.peek(closed.turnId).data;
  assert.equal(closedTurn.chapterEnd, null);
  assert.equal(closedTurn.stateAfter.plan.pendingChapterEnd, "thread:1");
  const aftermath = await commitAct(host, campaignId, "req-cap-aftermath", closed.requestId, {
    kind: "do",
    text: "Aftermath.",
  });
  assert.equal(host.documents.peek(aftermath.turnId).data.chapterEnd, 1);
  const chapterAct = await commitAct(host, campaignId, "req-cap-chapter", aftermath.requestId, {
    kind: "do",
    text: "Start chapter two.",
  });
  const chapterTurn = host.documents.peek(chapterAct.turnId).data;
  assert.equal(chapterTurn.planCall.trigger, "chapter");

  const planCalls = host.models.calls.chatInputs.filter((call) => callKindOf(call.messages) === "plan");
  const replanCalls = host.models.calls.chatInputs.filter((call) => callKindOf(call.messages) === "replan");
  assert.equal(planCalls.length, 1);
  assert.equal(replanCalls.length, 2);
  for (const call of [...planCalls, ...replanCalls]) {
    assert.equal(call.maxTokens, 32768);
  }
  assert.equal(openingTurn.planCall.model.promptTokenBudget, expectedBudget);
  assert.equal(chapterTurn.planCall.model.promptTokenBudget, expectedBudget);
});

test("Records uses the large-context output cap and retries once only for an empty reply after output exhaustion", async (t) => {
  const { chat } = makeChat({
    plan: [responseOk(defaultPlan())],
    decision: [decisionReply(null)],
    narrator: [proseReply("The ferryman looks up."), proseReply("The ferryman looks up.")],
    records: [
      openingRecordsReply(),
      { content: "   ", finishReason: "length" },
      recordsReply({ recap: "Retried." }),
    ],
  });
  const host = await createHost(t, { "conn-1": { chat, maxContext: 131072, maxOutputTokens: null } });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opening = await openCampaign(host, campaignId);
  const act = await commitAct(host, campaignId, "req-records-retry", opening.requestId, {
    kind: "do",
    text: "Try the records call.",
  });
  const turn = host.documents.peek(act.turnId).data;
  assert.equal(turn.records.status, "applied");
  assert.equal(turn.response.recap, "Retried.");
  const recordsCalls = host.models.calls.chatInputs.filter((call) => callKindOf(call.messages) === "records");
  assert.equal(recordsCalls.length, 3, "opening plus one empty failure and its retry");
  assert.equal(recordsCalls[0].maxTokens, 32768);
  assert.equal(recordsCalls[1].maxTokens, 32768);
  assert.equal(recordsCalls[2].maxTokens, 32768);

  const noRetry = makeChat({
    plan: [responseOk(defaultPlan())],
    decision: [decisionReply(null)],
    narrator: [proseReply("The ferryman looks up.")],
    records: [
      openingRecordsReply(),
      { content: '{"recap":', finishReason: "length" },
      recordsReply({ recap: "Not used." }),
    ],
  });
  const noRetryHost = await createHost(t, {
    "conn-1": { chat: noRetry.chat, maxContext: 131072, maxOutputTokens: null },
  });
  const noRetryCreated = await createCampaign(noRetryHost);
  const noRetryOpening = await openCampaign(noRetryHost, noRetryCreated.campaign.id);
  const failedAct = await commitAct(
    noRetryHost,
    noRetryCreated.campaign.id,
    "req-records-no-retry",
    noRetryOpening.requestId,
    {
      kind: "do",
      text: "Fail with truncated text.",
    },
  );
  const failedTurn = noRetryHost.documents.peek(failedAct.turnId).data;
  assert.equal(failedTurn.records.status, "failed");
  assert.equal(failedTurn.records.failureCode, "capacity");
  const failedRecordsCalls = noRetryHost.models.calls.chatInputs.filter(
    (call) => callKindOf(call.messages) === "records",
  );
  assert.equal(failedRecordsCalls.length, 2, "a non-empty capacity failure makes no retry");
});

test("cold Replan with no usable text pauses 8 acts, persists the notice, and chapter success clears both", async (t) => {
  let coldReplies = 0;
  const { chat } = makeChat({
    plan: [responseOk(twoThreadPlan())],
    records: [autoFinaleRecords({ closeRecap: "Chapter one ends." })],
    replan: [
      (messages) => {
        const text = messages.map((message) => message.content).join("\n");
        if (/Chapter Replan:/u.test(text)) {
          return responseOk({
            threads: [
              {
                title: "Chapter two main",
                objective: "Follow the tide bell.",
                lead: "A harbor keeper",
                secret: "HIDDEN_NEXT_SECRET",
                turn: "HIDDEN_NEXT_TURN",
                conclusion: "HIDDEN_NEXT_CONCLUSION",
              },
            ],
          });
        }
        coldReplies += 1;
        if (coldReplies <= 2) return { content: "  \n ", finishReason: "stop" };
        if (coldReplies <= 4) return { content: "not json", finishReason: "stop" };
        return responseOk({ threads: [{ id: "thread:1" }] });
      },
    ],
  });
  const host = await createHost(t, {
    "conn-1": { chat, maxContext: 32768, maxOutputTokens: null },
    "conn-planning": { chat, maxContext: 32768, maxOutputTokens: null },
  });
  const created = await createCampaign(host, {
    storeRawModelOutput: false,
    planConnectionId: "conn-planning",
  });
  const campaignId = created.campaign.id;
  const opening = await openCampaign(host, campaignId);
  assert.equal(host.documents.peek(opening.turnId).data.stateAfter.planOutputExhausted, undefined);
  await updateStoredTurn(host, opening.turnId, (turn) => {
    turn.stateAfter.plan.threads[1].pushes = 2;
  });

  const failedAct = await commitAct(host, campaignId, "req-empty-cold", opening.requestId, {
    kind: "do",
    text: "Trigger a failing cold Replan.",
  });
  const failedTurn = host.documents.peek(failedAct.turnId).data;
  assert.equal(coldReplies, 2, "empty cold Replan used one repair call");
  assert.equal(failedTurn.planCall.status, "failed");
  assert.equal(failedTurn.planCall.trigger, "cold");
  assert.equal(failedTurn.planCall.failureCode, "output_exhausted");
  assert.deepEqual(failedTurn.planCall.model.rawOutputs, [], "Debug off stores no raw output");
  assert.equal(failedTurn.stateAfter.plan.planOutputExhaustedAct, failedTurn.stateAfter.plan.actCount);
  const publicFailed = await host.invoke("GET", `/campaigns/${campaignId}/turns/${failedAct.turnId}`);
  assert.equal(publicFailed.body.turn.stateAfter.planOutputExhausted, true);
  assert.equal(JSON.stringify(publicFailed.body.turn).includes("HIDDEN_MAIN_SECRET"), false);
  const planningResolvesAfterFailure = host.models.calls.resolveRequests.filter(
    (entry) => entry.connectionId === "conn-planning",
  ).length;
  assert.equal(planningResolvesAfterFailure, 2);

  let head = failedAct;
  for (let index = 1; index <= 8; index += 1) {
    head = await commitAct(host, campaignId, `req-pause-${index}`, head.requestId, {
      kind: "do",
      text: `Paused act ${index}.`,
    });
    const turn = host.documents.peek(head.turnId).data;
    assert.equal(turn.planCall, null, `cold Replan skipped on following act ${index}`);
    assert.equal(turn.stateAfter.plan.planOutputExhaustedAct, failedTurn.stateAfter.plan.actCount);
  }
  assert.equal(coldReplies, 2, "no cold Replan call during the 8 paused acts");
  assert.equal(
    host.models.calls.resolveRequests.filter((entry) => entry.connectionId === "conn-planning").length,
    planningResolvesAfterFailure,
    "paused acts never resolve the Planning connection",
  );
  const detailDuringPause = await host.invoke("GET", `/campaigns/${campaignId}`);
  assert.equal(detailDuringPause.body.headTurn.stateAfter.planOutputExhausted, true);

  // Regenerating the failed act and branching before it keep their own snapshots.
  const regenerated = await commitRegenerate(
    host,
    campaignId,
    "req-regen-empty-cold",
    failedAct.turnId,
    head.requestId,
  );
  const regeneratedTurn = host.documents.peek(regenerated.turnId).data;
  assert.equal(regeneratedTurn.planCall, null);
  assert.equal(regeneratedTurn.stateAfter.plan.planOutputExhaustedAct, failedTurn.stateAfter.plan.actCount);
  const detailAfterRegen = await host.invoke("GET", `/campaigns/${campaignId}`);
  assert.equal(detailAfterRegen.body.headTurn.stateAfter.planOutputExhausted, true);
  const branched = await host.invoke("POST", `/campaigns/${campaignId}/head`, {
    expectedHeadRequestId: regenerated.requestId,
    mode: "branch",
    turnId: opening.turnId,
  });
  assert.equal(branched.status, 200);
  assert.equal(branched.body.headTurn.stateAfter.planOutputExhausted, false);
  const restored = await host.invoke("POST", `/campaigns/${campaignId}/head`, {
    expectedHeadRequestId: branched.body.headRequestId,
    mode: "branch",
    turnId: head.turnId,
  });
  assert.equal(restored.status, 200);
  assert.equal(restored.body.headTurn.stateAfter.planOutputExhausted, true);

  // Act 9 after the failure retries the cold Replan with a non-empty format failure.
  const retryAct = await commitAct(host, campaignId, "req-pause-retry", restored.body.headRequestId, {
    kind: "do",
    text: "Retry cold Replan after 8 acts.",
  });
  const retryTurn = host.documents.peek(retryAct.turnId).data;
  assert.equal(retryTurn.planCall.status, "failed");
  assert.equal(retryTurn.planCall.trigger, "cold");
  assert.equal(retryTurn.planCall.failureCode, "format_invalid");
  assert.equal(coldReplies, 4);
  assert.equal(retryTurn.stateAfter.plan.planOutputExhaustedAct, failedTurn.stateAfter.plan.actCount);
  const detailAfterOtherFailure = await host.invoke("GET", `/campaigns/${campaignId}`);
  assert.equal(detailAfterOtherFailure.body.headTurn.stateAfter.planOutputExhausted, true);

  // Closing the main thread during the pause still runs the chapter Replan, and
  // that success clears the notice and the cold pause.
  await updateStoredTurn(host, retryAct.turnId, (turn) => {
    turn.stateAfter.plan.threads[0].stage = "finale";
  });
  const closed = await commitAct(host, campaignId, "req-pause-close", retryAct.requestId, {
    kind: "do",
    text: "Close chapter one.",
  });
  const aftermath = await commitAct(host, campaignId, "req-pause-aftermath", closed.requestId, {
    kind: "do",
    text: "Aftermath.",
  });
  assert.equal(host.documents.peek(aftermath.turnId).data.chapterEnd, 1);
  const chapterAct = await commitAct(host, campaignId, "req-pause-chapter", aftermath.requestId, {
    kind: "do",
    text: "Start chapter two.",
  });
  const chapterTurn = host.documents.peek(chapterAct.turnId).data;
  assert.equal(chapterTurn.planCall.status, "replanned");
  assert.equal(chapterTurn.planCall.trigger, "chapter");
  assert.equal(chapterTurn.stateAfter.plan.planOutputExhaustedAct, null);
  const detailAfterSuccess = await host.invoke("GET", `/campaigns/${campaignId}`);
  assert.equal(detailAfterSuccess.body.headTurn.stateAfter.planOutputExhausted, false);
  assert.equal(
    host.models.calls.resolveRequests.filter((entry) => entry.connectionId === "conn-planning").length,
    planningResolvesAfterFailure + 2,
    "the post-pause retry and the chapter Replan resolve Planning",
  );
});

test("chapter Replan with no usable text stamps the notice through promotion and regeneration", async (t) => {
  const { chat } = makeChat({
    plan: [responseOk(twoThreadPlan())],
    records: [autoFinaleRecords({ closeRecap: "Chapter one ends." })],
    replan: [{ content: "", finishReason: "length" }],
  });
  const host = await createHost(t, { "conn-1": { chat } });
  const created = await createCampaign(host, { storeRawModelOutput: false });
  const campaignId = created.campaign.id;
  const opening = await openCampaign(host, campaignId);
  const closed = await commitUntilChapterEnd(host, campaignId, opening, "req-empty-chapter-close");
  const failedAct = await commitAct(host, campaignId, "req-empty-chapter", closed.act.requestId, {
    kind: "do",
    text: "Begin chapter two.",
  });
  const failedTurn = host.documents.peek(failedAct.turnId).data;
  assert.equal(failedTurn.planCall.status, "failed");
  assert.equal(failedTurn.planCall.trigger, "chapter");
  assert.equal(failedTurn.planCall.failureCode, "output_exhausted");
  assert.equal(failedTurn.chapterReplanCopy.mode, "promote");
  assert.equal(failedTurn.stateAfter.plan.planOutputExhaustedAct, failedTurn.stateAfter.plan.actCount);
  const detail = await host.invoke("GET", `/campaigns/${campaignId}`);
  assert.equal(detail.body.headTurn.stateAfter.planOutputExhausted, true);

  const regenerated = await commitRegenerate(
    host,
    campaignId,
    "req-regen-empty-chapter",
    failedAct.turnId,
    failedAct.requestId,
  );
  const regeneratedTurn = host.documents.peek(regenerated.turnId).data;
  assert.equal(regeneratedTurn.chapterReplanCopy.mode, "promote");
  assert.equal(regeneratedTurn.stateAfter.plan.planOutputExhaustedAct, failedTurn.stateAfter.plan.actCount);
});

test("Records closes an opening possession fact by id and the next Carrying list omits it", async (t) => {
  const recordsPrompts = [];
  const { chat } = makeChat({
    plan: [responseOk(defaultPlan())],
    records: [
      openingRecordsReply({
        facts: [
          { op: "add", text: "Mira carries two copper coins.", kind: "possession", about: "player" },
          { op: "add", text: "Mira carries a glass marble.", kind: "possession", about: "player" },
        ],
      }),
      (messages) => {
        recordsPrompts.push(messages.map((message) => message.content).join("\n"));
        return recordsReply({ recap: "Mira pays one coin.", facts: [{ op: "close", id: "fact:1" }] });
      },
      (messages) => {
        recordsPrompts.push(messages.map((message) => message.content).join("\n"));
        return recordsReply({ recap: "Mira keeps the marble." });
      },
    ],
  });
  const host = await createHost(t, { "conn-1": { chat } });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opening = await openCampaign(host, campaignId);
  const paid = await commitAct(host, campaignId, "req-pay-coin", opening.requestId, {
    kind: "do",
    text: "Pay one copper coin.",
  });
  const paidTurn = host.documents.peek(paid.turnId).data;
  assert.equal(paidTurn.records.status, "applied");
  assert.ok(recordsPrompts[0].includes("[fact:1] Mira carries two copper coins."));
  assert.ok(recordsPrompts[0].includes("[fact:2] Mira carries a glass marble."));
  const afterPaid = await host.invoke("GET", `/campaigns/${campaignId}`);
  assert.deepEqual(
    afterPaid.body.headTurn.stateAfter.facts.map((fact) => [fact.id, fact.status]),
    [
      ["fact:1", "closed"],
      ["fact:2", "active"],
    ],
  );
  assert.equal(carryingLine(paidTurn.stateAfter).includes("two copper coins"), false);
  assert.ok(carryingLine(paidTurn.stateAfter).includes("Mira carries a glass marble."));
  await commitAct(host, campaignId, "req-after-pay", paid.requestId, {
    kind: "do",
    text: "Keep walking.",
  });
  assert.equal(recordsPrompts[1].includes("fact:1"), false);
  assert.equal(recordsPrompts[1].includes("two copper coins"), false);
  assert.ok(recordsPrompts[1].includes("[fact:2] Mira carries a glass marble."));
});

test("regenerating a successful cold Replan after a parent exhaustion keeps the notice cleared", async (t) => {
  let coldCalls = 0;
  const { chat } = makeChat({
    plan: [responseOk(twoThreadPlan())],
    replan: [
      () => {
        coldCalls += 1;
        if (coldCalls === 1) return { content: "", finishReason: "length" };
        return responseOk({
          threads: [
            {
              id: "thread:1",
              title: "Main thread",
              objective: "Find who closed the locks.",
              lead: "The lock keeper's ledger",
            },
            {
              id: "thread:2",
              title: "Side thread",
              objective: "Watch the tide.",
              lead: "A marked post",
            },
          ],
        });
      },
    ],
  });
  const host = await createHost(t, { "conn-1": { chat } });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opening = await openCampaign(host, campaignId);
  await updateStoredTurn(host, opening.turnId, (turn) => {
    turn.stateAfter.plan.threads[1].pushes = 2;
  });
  const failedAct = await commitAct(host, campaignId, "req-clear-fail", opening.requestId, {
    kind: "do",
    text: "Fail a cold Replan.",
  });
  assert.equal(host.documents.peek(failedAct.turnId).data.stateAfter.plan.planOutputExhaustedAct, 1);
  let head = failedAct;
  for (let index = 0; index < 8; index += 1) {
    head = await commitAct(host, campaignId, `req-clear-gap-${index}`, head.requestId, {
      kind: "do",
      text: "Wait through the pause.",
    });
    assert.equal(host.documents.peek(head.turnId).data.planCall, null);
  }
  const succeeded = await commitAct(host, campaignId, "req-clear-success", head.requestId, {
    kind: "do",
    text: "Succeed at cold Replan.",
  });
  const succeededTurn = host.documents.peek(succeeded.turnId).data;
  assert.equal(succeededTurn.planCall.status, "replanned");
  assert.equal(succeededTurn.stateAfter.plan.planOutputExhaustedAct, null);

  const regenerated = await commitRegenerate(
    host,
    campaignId,
    "req-regen-clear-success",
    succeeded.turnId,
    succeeded.requestId,
  );
  const regeneratedTurn = host.documents.peek(regenerated.turnId).data;
  assert.equal(regeneratedTurn.planCall, null);
  assert.equal(regeneratedTurn.stateAfter.plan.planOutputExhaustedAct, null);
  const detail = await host.invoke("GET", `/campaigns/${campaignId}`);
  assert.equal(detail.body.headTurn.stateAfter.planOutputExhausted, false);

  await updateStoredTurn(host, regenerated.turnId, (turn) => {
    turn.stateAfter.plan.threads[1].pushes = 2;
  });
  const next = await commitAct(host, campaignId, "req-after-clear-success", regenerated.requestId, {
    kind: "do",
    text: "Cold Replan runs without a pause.",
  });
  assert.equal(coldCalls, 3);
  assert.equal(host.documents.peek(next.turnId).data.planCall.status, "replanned");
});

test("Replan failure keeps the old plan, stamps the gap, and skips within three points", async (t) => {
  const replanCalls = [];
  // The first fresh act after closure gets failing Replan output with one repair.
  const failingChat = makeChat({
    plan: [responseOk(defaultPlan())],
    records: [autoFinaleRecords({ closeRecap: "Closure act." })],
    replan: [
      () => {
        replanCalls.push("attempt");
        return { content: "not json", finishReason: "stop", usage: { promptTokens: 3, completionTokens: 4 } };
      },
    ],
  });
  const host2 = await createHost(t, {
    "conn-1": { chat: failingChat.chat, maxContext: 32768, maxOutputTokens: null },
  });
  const created2 = await createCampaign(host2);
  const campaignId2 = created2.campaign.id;
  const opening2 = await openCampaign(host2, campaignId2);
  const closedChapter = await commitUntilChapterEnd(host2, campaignId2, opening2, "req-close-2");
  assert.equal(closedChapter.turn.chapterEnd, 1);
  const failedAct = await commitAct(host2, campaignId2, "req-replan-fail", closedChapter.act.requestId, {
    kind: "do",
    text: "Try to replan.",
  });
  const failedTurn = host2.documents.peek(failedAct.turnId).data;
  assert.equal(replanCalls.length, 2, "Chapter Replan gets one repair");
  const replanChatCalls = host2.models.calls.chatInputs.filter(
    (call) => callKindOf(call.messages) === "replan",
  );
  assert.equal(replanChatCalls.length, 2);
  assert.deepEqual(
    replanChatCalls.map((call) => call.maxTokens),
    [PLAN_MAX_OUTPUT_TOKENS, PLAN_MAX_OUTPUT_TOKENS],
    "chapter Replan first and repair attempts keep the Plan-family cap",
  );
  assert.equal(failedTurn.planCall.status, "failed");
  assert.equal(failedTurn.planCall.trigger, "chapter");
  assert.equal(failedTurn.planCall.failureCode, "format_invalid");
  assert.equal(failedTurn.planCall.model.repairAttempted, true);
  assert.equal(failedTurn.planCall.model.repairSucceeded, false);
  assert.deepEqual(failedTurn.planCall.model.rawOutputs, [
    { attempt: "first", text: "not json", truncated: false },
    { attempt: "repair", text: "not json", truncated: false },
  ]);
  assert.equal(failedTurn.stateAfter.plan.threads.length, 0, "the old plan stays");
  assert.equal(failedTurn.stateAfter.plan.lastReplanAttemptStoryPoint, failedTurn.storyPoint);
  assert.equal(failedTurn.stateAfter.plan.mainVacant, true);
  assert.equal(
    failedTurn.notices.some((notice) => notice.code === "chapter_replan_failed"),
    true,
  );
  const normalFailed = await host2.invoke("GET", `/campaigns/${campaignId2}/turns/${failedAct.turnId}`);
  assert.equal(
    normalFailed.body.turn.notices.some((notice) => notice.code === "chapter_replan_failed"),
    false,
  );
  const gmFailed = await host2.invoke("GET", `/campaigns/${campaignId2}/turns/${failedAct.turnId}?gm=1`);
  assert.equal(
    gmFailed.body.gm.notices.some((notice) => notice.code === "chapter_replan_failed"),
    true,
  );
  const replanCountAfterFailure = host2.models.calls.chatInputs.filter(
    (call) => callKindOf(call.messages) === "replan",
  ).length;

  const gapOne = await commitAct(host2, campaignId2, "req-gap-1", failedAct.requestId, {
    kind: "do",
    text: "Wait one.",
  });
  const gapTwo = await commitAct(host2, campaignId2, "req-gap-2", gapOne.requestId, {
    kind: "do",
    text: "Wait two.",
  });
  for (const turn of [gapOne, gapTwo]) {
    const data = host2.documents.peek(turn.turnId).data;
    assert.equal(data.planCall, null, "gap skip makes no Replan call");
    assert.equal(data.stateAfter.plan.lastReplanAttemptStoryPoint, failedTurn.storyPoint);
  }
  const replanCountDuringGap = host2.models.calls.chatInputs.filter(
    (call) => callKindOf(call.messages) === "replan",
  ).length;
  assert.equal(replanCountDuringGap, replanCountAfterFailure);
});

test("Replan provider error keeps failed plan call model info on the committed Turn", async (t) => {
  const { chat } = makeChat({
    plan: [responseOk(twoThreadPlan())],
    records: [autoFinaleRecords()],
    replan: [
      () => {
        throw new Error("replan provider failed");
      },
    ],
  });
  const host = await createHost(t, {
    "conn-1": { chat, maxContext: 20000, maxOutputTokens: 8192 },
  });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opening = await openCampaign(host, campaignId);
  const closedChapter = await commitUntilChapterEnd(host, campaignId, opening, "req-replan-provider");
  assert.equal(closedChapter.turn.chapterEnd, 1);
  const failedAct = await commitAct(
    host,
    campaignId,
    "req-replan-provider-3-fail",
    closedChapter.act.requestId,
    { kind: "do", text: "Try to replan." },
  );
  const turn = host.documents.peek(failedAct.turnId).data;
  assert.equal(turn.planCall.status, "failed");
  assert.equal(turn.planCall.trigger, "chapter");
  assert.equal(turn.planCall.failureCode, "provider_error");
  assert.notEqual(turn.planCall.model, null);
  assert.deepEqual(turn.planCall.model.rawOutputs, []);
  assert.notEqual(turn.planCall.model.modelName, "");
});

test("Replan recovers after the gap with a new live thread", async (t) => {
  const replanResults = [
    { content: "not json", finishReason: "stop" },
    { content: "not json", finishReason: "stop" },
    responseOk({
      threads: [
        {
          title: "Recovered thread",
          objective: "Act on the clue.",
          lead: "A dock notice",
          secret: "HIDDEN_RECOVERED_SECRET",
          turn: "HIDDEN_RECOVERED_TURN",
          conclusion: "HIDDEN_RECOVERED_CONCLUSION",
        },
      ],
    }),
  ];
  const replanCalls = [];
  const { chat } = makeChat({
    plan: [responseOk(defaultPlan())],
    records: [autoFinaleRecords({ closeRecap: "Close act." })],
    replan: [
      () => {
        replanCalls.push("call");
        return replanResults[Math.min(replanCalls.length - 1, replanResults.length - 1)];
      },
    ],
  });
  const host = await createHost(t, {
    "conn-1": { chat, maxContext: 20000, maxOutputTokens: 8192 },
  });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opening = await openCampaign(host, campaignId);
  const closedChapter = await commitUntilChapterEnd(host, campaignId, opening, "req-close");
  assert.equal(closedChapter.turn.chapterEnd, 1);
  const failAct = await commitAct(host, campaignId, "req-fail", closedChapter.act.requestId, {
    kind: "do",
    text: "Fail.",
  });
  assert.equal(failAct.turnId.startsWith("tavola:turn:"), true);
  assert.equal(host.documents.peek(failAct.turnId).data.planCall.status, "failed");
  const gap1 = await commitAct(host, campaignId, "req-gap-1", failAct.requestId, {
    kind: "do",
    text: "Gap one.",
  });
  const gap2 = await commitAct(host, campaignId, "req-gap-2", gap1.requestId, {
    kind: "do",
    text: "Gap two.",
  });
  assert.equal(host.documents.peek(gap2.turnId).data.planCall, null);
  const recoverAct = await commitAct(host, campaignId, "req-recover", gap2.requestId, {
    kind: "do",
    text: "Recover.",
  });
  const recovered = host.documents.peek(recoverAct.turnId).data;
  assert.equal(replanCalls.length, 3, "failed attempt 2 calls, then gap skips, then success 1 call");
  assert.equal(recovered.planCall.status, "replanned");
  assert.equal(recovered.planCall.trigger, "chapter");
  assert.equal(recovered.stateAfter.plan.lastReplanAttemptStoryPoint, null);
  assert.equal(recovered.stateAfter.plan.threads[0].title, "Recovered thread");
  assert.equal(recovered.stateAfter.plan.threads[0].id, "thread:2");
});

test("cancel during Replan planning writes no Turn and clears the inflight marker", async (t) => {
  let resolveReplan;
  const pending = new Promise((resolve) => {
    resolveReplan = resolve;
  });
  let replanSeen = false;
  const { chat } = makeChat({
    plan: [responseOk(defaultPlan())],
    records: [autoFinaleRecords({ closeRecap: "Close act." })],
    replan: [
      () => {
        replanSeen = true;
        return pending;
      },
    ],
  });
  const host = await createHost(t, { "conn-1": { chat } });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opening = await openCampaign(host, campaignId);
  const closedChapter = await commitUntilChapterEnd(host, campaignId, opening, "req-close");
  assert.equal(closedChapter.turn.chapterEnd, 1);
  const turnsBefore = turnDocuments(host).length;
  const decisionCallsBefore = decisionCalls(host).length;
  const started = await startAct(host, campaignId, "req-cancel-replan", closedChapter.act.requestId, {
    kind: "do",
    text: "Replan then cancel.",
  });
  assert.equal(started.status, 202);
  await waitForCondition(() => replanSeen, "replan call");
  const phase = await host.invoke("GET", `/jobs/${started.body.jobId}`);
  assert.equal(phase.body.phase, "planning");
  assert.equal(phase.body.phaseLabel, "Planning the story");
  const cancel = await host.invoke("POST", `/jobs/${started.body.jobId}/cancel`);
  assert.equal(cancel.status, 200, JSON.stringify(cancel.body));
  assert.equal(cancel.body.status, "cancelled");
  await waitForCondition(
    () => host.documents.peek(progressIdFor(campaignId)).data.inflight === null,
    "inflight clear",
  );
  resolveReplan(
    responseOk({
      threads: [
        {
          title: "Late thread",
          objective: "Objective.",
          lead: "Lead.",
          secret: "Secret.",
          turn: "Turn.",
          conclusion: "Conclusion.",
        },
      ],
    }),
  );
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(turnDocuments(host).length, turnsBefore);
  assert.equal(decisionCalls(host).length, decisionCallsBefore);
});

test("main cold is absorbed and cold Replan keeps the main while restoring an omitted in-play side", async (t) => {
  const plan = twoThreadPlan();
  const recordsQueue = [openingRecordsReply()];
  for (let index = 1; index <= 16; index += 1) {
    recordsQueue.push(recordsReply({ recap: `Turn ${index}.` }));
  }
  const replanInputs = [];
  const fitMaxTokens = [];
  const { chat, counts } = makeChat({
    plan: [responseOk(plan)],
    records: recordsQueue,
    replan: [
      (messages) => {
        replanInputs.push(messages);
        return responseOk({
          threads: [
            {
              id: "thread:1",
              title: "Main revised",
              objective: "Find who closed the locks.",
              lead: "The lock keeper's ledger",
              contact: "The ferryman",
            },
          ],
        });
      },
    ],
  });
  const host = await createHost(t, {
    "conn-1": {
      chat,
      maxContext: 32768,
      maxOutputTokens: null,
      fit: (messages, options) => {
        fitMaxTokens.push(options?.maxTokens);
        return {
          messages,
          maxTokens: options?.maxTokens,
          estimatedTokensBefore: 120,
          estimatedTokensAfter: 120,
          trimmed: false,
        };
      },
    },
  });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  let head = await openCampaign(host, campaignId);
  for (let index = 1; index <= 15; index += 1) {
    head = await commitAct(host, campaignId, `req-cold-${index}`, head.requestId, {
      kind: "do",
      text: `Turn ${index}.`,
    });
    const turn = host.documents.peek(head.turnId).data;
    if (index === 3) {
      assert.deepEqual(turn.push, { threadId: "thread:1" });
      assert.deepEqual(turn.direction, { kind: "push", threadId: "thread:1" });
    }
    if (index === 6) {
      assert.deepEqual(turn.push, { threadId: "thread:2" }, "never-pushed side comes before the pushed main");
    }
    if (index === 9) {
      assert.deepEqual(turn.push, { threadId: "thread:1" });
      assert.equal(turn.stateAfter.plan.threads[0].pushes, 0, "cold main resets pushes");
      assert.equal(turn.stateAfter.plan.threads[0].lastPushAct, 9);
      assert.equal(turn.planCall, null, "cold main causes no Replan");
    }
    if (index === 12) {
      assert.deepEqual(turn.direction, { kind: "main_beat", threadId: "thread:1", beat: "turn" });
      assert.equal(turn.stateAfter.plan.threads[0].stage, "turned", "the 12-act beat rides the push");
      assert.equal(turn.stateAfter.plan.threads[0].stageAct, 12);
    }
    if (index === 15) {
      assert.deepEqual(turn.push, { threadId: "thread:2" });
      assert.equal(turn.stateAfter.plan.threads[1].pushes, 2, "side becomes cold");
    }
  }
  assert.equal(counts.replan, 0, "a cold main never triggers Replan");

  const fitBeforeColdReplan = fitMaxTokens.length;
  const coldAct = await commitAct(host, campaignId, "req-cold-replan", head.requestId, {
    kind: "do",
    text: "Cold side replan.",
  });
  const coldTurn = host.documents.peek(coldAct.turnId).data;
  assert.equal(replanInputs.length, 1);
  const coldReplanCall = host.models.calls.chatInputs.find((call) => callKindOf(call.messages) === "replan");
  assert.equal(coldReplanCall.maxTokens, PLAN_MAX_OUTPUT_TOKENS);
  assert.equal(fitMaxTokens[fitBeforeColdReplan], PLAN_MAX_OUTPUT_TOKENS);
  assert.ok(
    estimatePromptTokens(coldReplanCall.messages) <=
      promptTokenBudget({ maxContext: 32768, maxOutputTokens: null }, PLAN_MAX_OUTPUT_TOKENS),
  );
  const replanText = replanInputs[0].map((message) => message.content).join("\n");
  assert.match(replanText, /Eligibility reason: a cold thread\./u);
  assert.equal(coldTurn.planCall.status, "replanned");
  assert.equal(coldTurn.planCall.trigger, "cold");
  assert.equal(coldTurn.stateAfter.plan.threads[0].id, "thread:1");
  assert.equal(coldTurn.stateAfter.plan.threads[0].title, "Main thread", "main title edits are ignored");
  assert.equal(
    coldTurn.stateAfter.plan.threads.some((thread) => thread.id === "thread:2"),
    true,
  );
  assert.equal(coldTurn.stateAfter.plan.threads[1].inPlay, true);
  assert.equal(
    coldTurn.notices.some((notice) => notice.code === "replan_thread_restored"),
    true,
  );
});

test("push follows progress selection and is spaced from moves and check offers", async (t) => {
  const { chat } = makeChat({
    plan: [responseOk(withPlanPressure(defaultPlan()))],
    records: [openingRecordsReply(), ...Array.from({ length: 8 }, () => recordsReply({ recap: "Turn." }))],
  });
  const host = await createHost(t, { "conn-1": { chat } });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opening = await openCampaign(host, campaignId);
  assert.equal(host.documents.peek(opening.turnId).data.push, null);

  const pushNarratorPrompts = [];
  const act1 = await commitAct(host, campaignId, "req-p-1", opening.requestId, {
    kind: "do",
    text: "Wait one.",
  });
  const turn1 = host.documents.peek(act1.turnId).data;
  assert.equal(turn1.push, null);
  const act2 = await commitAct(host, campaignId, "req-p-2", act1.requestId, {
    kind: "do",
    text: "Wait two.",
  });
  const act3 = await commitAct(host, campaignId, "req-p-3", act2.requestId, {
    kind: "do",
    text: "Wait three.",
  });
  const turn3 = host.documents.peek(act3.turnId).data;
  assert.deepEqual(turn3.push, { threadId: "thread:1" });
  assert.equal(turn3.move, null);
  const pushPrompt = host.models.calls.chatInputs
    .filter((call) => callKindOf(call.messages) === "narrator")
    .at(-1)
    .messages.map((message) => message.content)
    .join("\n");
  pushNarratorPrompts.push(pushPrompt);
  assert.match(pushPrompt, /DIRECTION \(thread thread:1\): Lead: The lock keeper's ledger/u);
  assert.match(pushPrompt, /Contact: The ferryman/u);
  assert.match(pushPrompt, /Show one concrete, perceivable opportunity or sign/u);

  // A correction between the push and the next act does not reset move or
  // push spacing: skip ancestor lookup crosses the correction to act 3.
  const corrected = await commitCorrection(host, campaignId, "req-p-corr", act3.requestId, [
    { kind: "scene", changes: { location: "Dock office" } },
  ]);
  assert.equal(corrected.status, "committed");
  const correctedTurn = host.documents.peek(corrected.turnId).data;
  assert.equal(correctedTurn.kind, "correction");
  assert.equal(correctedTurn.move, null);
  assert.equal(correctedTurn.push, null);
  assert.equal(correctedTurn.stateAfter.plan.threads[0].pushes, 1);
  assert.equal(correctedTurn.stateAfter.plan.idleActs, 0);

  // Act 4 is the next model Turn after a push: move selection skips even
  // though the pressure cadence would allow a move.
  const act4 = await commitAct(host, campaignId, "req-p-4", "req-p-corr", {
    kind: "do",
    text: "Wait four.",
  });
  const turn4 = host.documents.peek(act4.turnId).data;
  assert.equal(turn4.move, null);
  assert.equal(turn4.stateAfter.pendingMove, null);
  assert.equal(turn4.push, null);

  // Act 5 delivers a new move; push is suppressed by the delivered move.
  const act5 = await commitAct(host, campaignId, "req-p-5", act4.requestId, {
    kind: "do",
    text: "Wait five.",
  });
  const turn5 = host.documents.peek(act5.turnId).data;
  assert.notEqual(turn5.move, null);
  assert.equal(turn5.push, null);

  // Act 6 delivers the pending move again; push is also suppressed by the
  // pending offer and the ancestor move.
  const act6 = await commitAct(host, campaignId, "req-p-6", act5.requestId, {
    kind: "do",
    text: "Wait six.",
  });
  const turn6 = host.documents.peek(act6.turnId).data;
  assert.notEqual(turn6.move, null);
  assert.equal(turn6.push, null);

  // Act 7 has an ancestor move, so push is suppressed even though idle >= 2.
  const act7 = await commitAct(host, campaignId, "req-p-7", act6.requestId, {
    kind: "do",
    text: "Wait seven.",
  });
  const turn7 = host.documents.peek(act7.turnId).data;
  assert.equal(turn7.push, null);

  // Check offer suppresses push.
  const { chat: checkChat } = makeChat({
    plan: [responseOk(withPlanPressure(defaultPlan()))],
    records: [openingRecordsReply(), recordsReply(), recordsReply(), recordsReply()],
    decision: [decisionReply(null), decisionReply(null), decisionCheckReply({ tier: "risky" })],
  });
  const checkHost = await createHost(t, { "conn-1": { chat: checkChat } });
  const checkCreated = await createCampaign(checkHost);
  const checkCampaign = checkCreated.campaign.id;
  const checkOpening = await openCampaign(checkHost, checkCampaign);
  const c1 = await commitAct(checkHost, checkCampaign, "req-c-1", checkOpening.requestId, {
    kind: "do",
    text: "One.",
  });
  const c2 = await commitAct(checkHost, checkCampaign, "req-c-2", c1.requestId, {
    kind: "do",
    text: "Two.",
  });
  const c3 = await commitAct(checkHost, checkCampaign, "req-c-3", c2.requestId, {
    kind: "do",
    text: "Offer a check.",
  });
  const c3Turn = checkHost.documents.peek(c3.turnId).data;
  assert.ok(c3Turn.response.check);
  assert.equal(c3Turn.push, null);
  const roll = await commitRoll(
    checkHost,
    checkCampaign,
    "req-c-roll",
    c3.requestId,
    c3Turn.stateAfter.pendingCheck.id,
  );
  const rollTurn = checkHost.documents.peek(roll.turnId).data;
  assert.equal(rollTurn.push, null);
  assert.equal(rollTurn.planCall, null);
});

test("Records failure preserves exact prose while a code-owned push still commits", async (t) => {
  const { chat } = makeChat({
    plan: [responseOk(defaultPlan())],
    records: [
      openingRecordsReply(),
      recordsReply({ recap: "First idle." }),
      recordsReply({ recap: "Second idle." }),
      { content: "not json", finishReason: "stop" },
    ],
  });
  const host = await createHost(t, { "conn-1": { chat } });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opening = await openCampaign(host, campaignId);
  const act1 = await commitAct(host, campaignId, "req-rf-1", opening.requestId, {
    kind: "do",
    text: "Wait one.",
  });
  const act2 = await commitAct(host, campaignId, "req-rf-2", act1.requestId, {
    kind: "do",
    text: "Wait two.",
  });
  const started = await host.invoke("POST", `/campaigns/${campaignId}/turns`, {
    requestId: "req-rf-3",
    expectedHeadRequestId: act2.requestId,
    action: { kind: "do", text: "Wait three." },
  });
  assert.equal(started.status, 202);
  const settled = await waitForJob(host.invoke, started.body.jobId);
  assert.equal(settled.body.status, "committed");
  const turn = host.documents.peek(started.body.turnId).data;
  assert.equal(turn.response.prose, "The ferryman looks up.");
  assert.equal(turn.records.status, "failed");
  assert.equal(turn.records.failureCode, "format_invalid");
  assert.ok(turn.response.suggestions.length > 0, "Records failure provides fallback Ideas");
  assert.deepEqual(turn.push, { threadId: "thread:1" });
  assert.equal(turn.stateAfter.plan.threads[0].pushes, 1);
  assert.equal(turn.stateAfter.plan.threads[0].inPlay, true);
  assert.equal(turn.stateAfter.plan.idleActs, 0);
  assert.deepEqual(turn.operations.threads, { advanced: [], closed: [] });
  assert.equal(
    turn.notices.some((notice) => notice.code === "records_failed"),
    true,
  );
});

test("regenerating a Records-failure turn runs Records again and restores normal Ideas", async (t) => {
  const { chat } = makeChat({
    plan: [responseOk(defaultPlan())],
    records: [
      openingRecordsReply(),
      recordsReply({ recap: "First idle." }),
      recordsReply({ recap: "Second idle." }),
      // The format failure is repeated so the one repair attempt also fails.
      { content: "not json", finishReason: "stop" },
      { content: "not json", finishReason: "stop" },
      recordsReply({
        recap: "Recovered.",
        suggestions: [
          { kind: "say", text: "I ask the ferryman about the road." },
          { kind: "do", text: "I study the dock." },
        ],
      }),
    ],
  });
  const host = await createHost(t, { "conn-1": { chat } });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opening = await openCampaign(host, campaignId);
  const act1 = await commitAct(host, campaignId, "req-recovery-1", opening.requestId, {
    kind: "do",
    text: "Wait one.",
  });
  const act2 = await commitAct(host, campaignId, "req-recovery-2", act1.requestId, {
    kind: "do",
    text: "Wait two.",
  });

  // The third act fails Records and commits with fallback Ideas.
  const started = await host.invoke("POST", `/campaigns/${campaignId}/turns`, {
    requestId: "req-recovery-3",
    expectedHeadRequestId: act2.requestId,
    action: { kind: "do", text: "Wait three." },
  });
  assert.equal(started.status, 202);
  const settled = await waitForJob(host.invoke, started.body.jobId);
  assert.equal(settled.body.status, "committed");
  const failedTurn = host.documents.peek(started.body.turnId).data;
  assert.equal(failedTurn.records.status, "failed");
  assert.ok(failedTurn.response.suggestions.length > 0, "fallback Ideas are present");
  assert.equal(
    failedTurn.notices.some((notice) => notice.code === "records_failed"),
    true,
  );

  // Regenerating the failed turn re-runs Records. The scripted reply now
  // succeeds, so the regenerated turn carries normal GM Ideas and no
  // records_failed notice.
  const regenerated = await commitRegenerate(
    host,
    campaignId,
    "req-recovery-regen",
    started.body.turnId,
    "req-recovery-3",
  );
  const regeneratedTurn = host.documents.peek(regenerated.turnId).data;
  assert.equal(regeneratedTurn.records.status, "applied");
  assert.equal(
    regeneratedTurn.notices.some((notice) => notice.code === "records_failed"),
    false,
  );
  assert.deepEqual(
    regeneratedTurn.response.suggestions.map((entry) => entry.text),
    ["I ask the ferryman about the road.", "I study the dock."],
  );
});

test("ROLL and Back off suppress push, and cancelling during deciding leaves no Turn", async (t) => {
  let resolveDecision;
  const pendingDecision = new Promise((resolve) => {
    resolveDecision = resolve;
  });
  const { chat } = makeChat({
    plan: [responseOk(defaultPlan())],
    records: [openingRecordsReply(), recordsReply(), recordsReply()],
    decision: [decisionCheckReply({ tier: "risky" }), () => pendingDecision],
  });
  const host = await createHost(t, { "conn-1": { chat } });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opening = await openCampaign(host, campaignId);
  const act = await commitAct(host, campaignId, "req-check", opening.requestId, {
    kind: "do",
    text: "Force the gate.",
  });
  const actTurn = host.documents.peek(act.turnId).data;
  const pending = actTurn.stateAfter.pendingCheck;
  assert.ok(pending);
  const rollStarted = await startRoll(host, campaignId, "req-roll", act.requestId, pending.id);
  assert.equal(rollStarted.status, 202);
  const rollSettled = await waitForJob(host.invoke, rollStarted.body.jobId);
  assert.equal(rollSettled.body.status, "committed");
  const rollTurn = host.documents.peek(rollStarted.body.turnId).data;
  assert.equal(rollTurn.push, null);
  assert.equal(rollTurn.planCall, null);

  const nextStarted = await startAct(host, campaignId, "req-cancel-deciding", rollStarted.body.requestId, {
    kind: "do",
    text: "Try again.",
  });
  assert.equal(nextStarted.status, 202);
  await waitForCondition(
    () =>
      host.models.calls.chatInputs.some(
        (call) => callKindOf(call.messages) === "decision" && messagesCharacters(call.messages) > 0,
      ),
    "deciding call",
  );
  const running = await host.invoke("GET", `/jobs/${nextStarted.body.jobId}`);
  assert.equal(running.body.phase, "deciding");
  const cancel = await host.invoke("POST", `/jobs/${nextStarted.body.jobId}/cancel`);
  assert.equal(cancel.status, 200);
  assert.equal(cancel.body.status, "cancelled");
  await waitForCondition(
    () => host.documents.peek(progressIdFor(campaignId)).data.inflight === null,
    "inflight clear after cancel",
  );
  resolveDecision(decisionReply(null));
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(turnDocuments(host).length, 3, "opening, act, roll only");
});

test("opening-area scenery follows the active branch: acts 1 to 10, Rolls, and Back off include it; act 11 and a newScene omit it", async (t) => {
  let decisionCount = 0;
  const decision = () => {
    decisionCount += 1;
    return decisionCount === 9 || decisionCount === 10
      ? decisionCheckReply({ tier: "risky" })
      : decisionReply(null);
  };
  const narrator = () => proseReply("The ferryman looks up.");
  const records = (messages) =>
    /Turn type:\s*opening/u.test(lastUser(messages)) ? openingRecordsReply() : recordsReply();
  const { chat } = makeChat({
    decision: [decision],
    narrator: [narrator],
    records: [records],
  });
  const host = await createHost(t, { "conn-1": { chat, maxContext: 20000, maxOutputTokens: 8192 } });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  let head = await openCampaign(host, campaignId);
  const narratorText = () =>
    host.models.calls.chatInputs
      .filter((call) => callKindOf(call.messages) === "narrator")
      .at(-1)
      .messages.map((message) => message.content)
      .join("\n");
  assert.equal(narratorText().includes(OPENING_SCENERY_HEADER), false, "opening has no scenery");
  for (let act = 1; act <= 8; act += 1) {
    head = await commitAct(host, campaignId, `req-scenery-${act}`, head.requestId, {
      kind: "do",
      text: `Act ${act}.`,
    });
    assert.equal(narratorText().includes(OPENING_SCENERY_HEADER), true, `act ${act} scenery`);
    assert.match(narratorText(), /You stand at the river dock\./);
  }
  const act9 = await commitAct(host, campaignId, "req-scenery-9", head.requestId, {
    kind: "do",
    text: "Act 9.",
  });
  assert.equal(narratorText().includes(OPENING_SCENERY_HEADER), true, "act 9 scenery");
  const pending9 = host.documents.peek(act9.turnId).data.stateAfter.pendingCheck;
  assert.notEqual(pending9, null, "act 9 offers a check");
  const backOff = await commitBackOff(host, campaignId, "req-scenery-back-off", act9.requestId, pending9.id);
  assert.match(narratorText(), /The player pulls back\./);
  assert.equal(narratorText().includes(OPENING_SCENERY_HEADER), true, "Back off uses act 9");
  const act10 = await commitAct(host, campaignId, "req-scenery-10", backOff.requestId, {
    kind: "do",
    text: "Act 10.",
  });
  assert.equal(narratorText().includes(OPENING_SCENERY_HEADER), true, "act 10 scenery");
  const pending10 = host.documents.peek(act10.turnId).data.stateAfter.pendingCheck;
  assert.notEqual(pending10, null, "act 10 offers a check");
  const roll = await commitRoll(host, campaignId, "req-scenery-roll", act10.requestId, pending10.id);
  assert.match(narratorText(), /RESULT \(established\)/);
  assert.equal(narratorText().includes(OPENING_SCENERY_HEADER), true, "Roll uses act 10");
  const act11 = await commitAct(host, campaignId, "req-scenery-11", roll.requestId, {
    kind: "do",
    text: "Act 11.",
  });
  assert.notEqual(act11.turnId, null);
  assert.equal(narratorText().includes(OPENING_SCENERY_HEADER), false, "act 11 omits scenery");
  assert.equal(narratorText().includes("You stand at the river dock."), false);
});

test("chapter 2 omits opening-area scenery when chapter 1 closes in the first ten acts", async (t) => {
  const { chat } = makeChat({
    plan: [responseOk(defaultPlan())],
    decision: [decisionReply(null)],
    narrator: [
      proseReply("Rain falls on the river city."),
      proseReply("The chapter closes."),
      proseReply("The world answers."),
      proseReply("The next chapter begins."),
    ],
    records: [
      openingRecordsReply(),
      recordsReply({ recap: "The main thread is resolved.", closedThreads: ["thread:1"] }),
      recordsReply({ recap: "The world answers." }),
      recordsReply({ recap: "Chapter two opens." }),
    ],
    replan: [
      responseOk({
        threads: [
          {
            title: "Next chapter main",
            objective: "Follow the next clue.",
            lead: "A fresh clue",
            secret: "HIDDEN_NEXT_SECRET",
            turn: "HIDDEN_NEXT_TURN",
            conclusion: "HIDDEN_NEXT_CONCLUSION",
          },
        ],
        pressures: [],
      }),
    ],
  });
  const host = await createHost(t, { "conn-1": { chat } });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opening = await openCampaign(host, campaignId);
  // Put the main thread at its finale stage so the Records close applies on act 1
  // and chapter 2 starts inside the act-1-to-10 window.
  const openingRecord = host.documents.peek(opening.turnId);
  const openingData = structuredClone(openingRecord.data);
  openingData.stateAfter.plan.threads[0].stage = "finale";
  const updatedOpening = await host.documents.store.update({
    id: opening.turnId,
    packageId: "tavola",
    expectedRevision: openingRecord.revision,
    name: openingRecord.name,
    description: openingRecord.description,
    data: openingData,
    updatedAt: openingRecord.updatedAt,
  });
  assert.notEqual(updatedOpening, null);
  const narratorText = () =>
    host.models.calls.chatInputs
      .filter((call) => callKindOf(call.messages) === "narrator")
      .at(-1)
      .messages.map((message) => message.content)
      .join("\n");
  const closingAct = await commitAct(host, campaignId, "req-early-chapter-close", opening.requestId, {
    kind: "do",
    text: "Resolve the main thread.",
  });
  const closingTurn = host.documents.peek(closingAct.turnId).data;
  assert.equal(closingTurn.chapterEnd, null, "a Records close waits for the aftermath turn");
  assert.equal(closingTurn.stateAfter.plan.pendingChapterEnd, "thread:1");
  assert.equal(closingTurn.stateAfter.plan.mainVacant, true);
  const aftermathAct = await commitAct(
    host,
    campaignId,
    "req-early-chapter-aftermath",
    closingAct.requestId,
    {
      kind: "do",
      text: "Answer the close.",
    },
  );
  const aftermathTurn = host.documents.peek(aftermathAct.turnId).data;
  assert.equal(aftermathTurn.chapterEnd, 1, "chapter 1 closed on the aftermath turn");
  assert.equal(aftermathTurn.chapterCard.choice, "The main thread is resolved.");
  assert.equal(aftermathTurn.stateAfter.plan.chapter, 2);
  assert.equal(aftermathTurn.stateAfter.plan.mainVacant, true);
  assert.ok(aftermathTurn.stateAfter.plan.actCount <= 10, "chapter 1 closed inside the scenery window");
  const parentActCount = aftermathTurn.stateAfter.plan.actCount;
  const chapterTwo = await commitAct(host, campaignId, "req-early-chapter-two", aftermathAct.requestId, {
    kind: "do",
    text: "Begin chapter 2.",
  });
  const chapterTwoTurn = host.documents.peek(chapterTwo.turnId).data;
  assert.equal(chapterTwoTurn.planCall?.trigger, "chapter");
  assert.equal(chapterTwoTurn.stateAfter.plan.chapter, 2);
  assert.equal(chapterTwoTurn.stateAfter.plan.actCount, parentActCount + 1);
  assert.ok(parentActCount <= 10, "chapter-2 parent act count stays inside the scenery window");
  assert.equal(
    narratorText().includes(OPENING_SCENERY_HEADER),
    false,
    "chapter 2 omits scenery because chapter != 1",
  );
});

test("host Roll on a chapter Replan act gets the parent chapter pressure id into reducer options", async (t) => {
  const replanBlocked = "A pressure created by the current chapter Replan cannot change status yet.";
  const records = (messages) => {
    const user = messages.map((message) => message.content).join("\n");
    if (/Turn type:\s*opening/u.test(user)) return openingRecordsReply();
    if (/Turn type:\s*(roll|back off)/u.test(user)) {
      return recordsReply({ pressures: [{ id: "pressure:1", status: "dormant" }] });
    }
    if (/- thread:1: Main thread \(finale\)/u.test(user)) {
      return recordsReply({ recap: "Chapter ends.", closedThreads: ["thread:1"], usedComplication: false });
    }
    return recordsReply({ recap: "The ferryman answers." });
  };
  const decision = (messages) => {
    const text = messages.map((message) => message.content).join("\n");
    return text.includes("PLAYER ACTION (Do): Begin chapter 2.")
      ? decisionCheckReply({ tier: "risky" })
      : decisionReply(null);
  };
  const replan = (messages) => {
    const text = messages.map((message) => message.content).join("\n");
    if (!/Chapter Replan:/u.test(text)) return { content: "not json", finishReason: "stop" };
    return responseOk({
      threads: [
        {
          title: "Next chapter main",
          objective: "Follow the storm.",
          lead: "A harbor bell",
          secret: "HIDDEN_NEXT_SECRET",
          turn: "HIDDEN_NEXT_TURN",
          conclusion: "HIDDEN_NEXT_CONCLUSION",
        },
      ],
      pressures: [
        {
          name: "Harbor Storm",
          goal: "Break the harbor wall.",
          sign: "The sky turns green.",
          consequence: "The harbor floods.",
          moves: ["Rain falls.", "The wall cracks.", "The quay floods.", "The harbor floods."],
        },
      ],
    });
  };
  const { chat } = makeChat({
    plan: [responseOk(defaultPlan())],
    decision: [decision],
    records: [records],
    replan: [replan],
  });
  const host = await createHost(t, { "conn-1": { chat, maxContext: 20000, maxOutputTokens: 8192 } });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opening = await openCampaign(host, campaignId);
  const openingRecord = host.documents.peek(opening.turnId);
  const openingData = structuredClone(openingRecord.data);
  openingData.stateAfter.plan.threads[0].stage = "finale";
  const updatedOpening = await host.documents.store.update({
    id: opening.turnId,
    packageId: "tavola",
    expectedRevision: openingRecord.revision,
    name: openingRecord.name,
    description: openingRecord.description,
    data: openingData,
    updatedAt: openingRecord.updatedAt,
  });
  assert.notEqual(updatedOpening, null);
  const closing = await commitAct(host, campaignId, "req-wire-chapter-close", opening.requestId, {
    kind: "do",
    text: "Close the main thread.",
  });
  assert.equal(host.documents.peek(closing.turnId).data.chapterEnd, null);
  const aftermath = await commitAct(host, campaignId, "req-wire-chapter-aftermath", closing.requestId, {
    kind: "do",
    text: "Aftermath.",
  });
  assert.equal(host.documents.peek(aftermath.turnId).data.chapterEnd, 1);
  const chapterAct = await commitAct(host, campaignId, "req-wire-chapter-act", aftermath.requestId, {
    kind: "do",
    text: "Begin chapter 2.",
  });
  const chapterTurn = host.documents.peek(chapterAct.turnId).data;
  assert.equal(chapterTurn.chapterReplanCopy?.mode, "replan");
  assert.equal(chapterTurn.chapterReplanCopy?.pressureCreate?.id, "pressure:1");
  const pending = chapterTurn.stateAfter.pendingCheck;
  assert.notEqual(pending, null);
  assert.equal(pending.offer.pressureId ?? null, null);
  const rolled = await commitRoll(host, campaignId, "req-wire-roll", chapterAct.requestId, pending.id);
  const rollTurn = host.documents.peek(rolled.turnId).data;
  assert.equal(rollTurn.stateAfter.pressures[0].status, "active");
  assert.ok(
    rollTurn.notices.some(
      (notice) => notice.code === "operation_rejected" && notice.message === replanBlocked,
    ),
    JSON.stringify(rollTurn.notices),
  );
});

async function setupChapterReplanCheck(t, resolvingRecords) {
  const replanCalls = [];
  const records = (messages) => {
    const user = messages.map((message) => message.content).join("\n");
    if (/Turn type:\s*opening/u.test(user)) return openingRecordsReply();
    if (/Turn type:\s*(roll|back off)/u.test(user)) return resolvingRecords();
    if (/- thread:1: Main thread \(finale\)/u.test(user)) {
      return recordsReply({ recap: "Chapter ends.", closedThreads: ["thread:1"], usedComplication: false });
    }
    return recordsReply({ recap: "The ferryman answers." });
  };
  const decision = (messages) => {
    const text = messages.map((message) => message.content).join("\n");
    return text.includes("PLAYER ACTION (Do): Begin chapter 2.")
      ? decisionCheckReply({ tier: "risky" })
      : decisionReply(null);
  };
  const replan = (messages) => {
    replanCalls.push(messages);
    const text = messages.map((message) => message.content).join("\n");
    if (!/Chapter Replan:/u.test(text)) return { content: "not json", finishReason: "stop" };
    return responseOk({
      threads: [
        {
          title: "Next chapter main",
          objective: "Follow the storm.",
          lead: "A harbor bell",
          secret: "HIDDEN_NEXT_SECRET",
          turn: "HIDDEN_NEXT_TURN",
          conclusion: "HIDDEN_NEXT_CONCLUSION",
        },
      ],
      pressures: [
        {
          name: "Harbor Storm",
          goal: "Break the harbor wall.",
          sign: "The sky turns green.",
          consequence: "The harbor floods.",
          moves: ["Rain falls.", "The wall cracks.", "The quay floods.", "The harbor floods."],
        },
      ],
    });
  };
  const { chat, counts } = makeChat({
    plan: [responseOk(defaultPlan())],
    decision: [decision],
    records: [records],
    replan: [replan],
  });
  const host = await createHost(t, { "conn-1": { chat, maxContext: 20000, maxOutputTokens: 8192 } });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opening = await openCampaign(host, campaignId);
  const openingRecord = host.documents.peek(opening.turnId);
  const openingData = structuredClone(openingRecord.data);
  openingData.stateAfter.plan.threads[0].stage = "finale";
  const updatedOpening = await host.documents.store.update({
    id: opening.turnId,
    packageId: "tavola",
    expectedRevision: openingRecord.revision,
    name: openingRecord.name,
    description: openingRecord.description,
    data: openingData,
    updatedAt: openingRecord.updatedAt,
  });
  assert.notEqual(updatedOpening, null);
  const closing = await commitAct(host, campaignId, "req-close-chapter", opening.requestId, {
    kind: "do",
    text: "Close the main thread.",
  });
  assert.equal(host.documents.peek(closing.turnId).data.chapterEnd, null);
  const aftermath = await commitAct(host, campaignId, "req-chapter-aftermath", closing.requestId, {
    kind: "do",
    text: "Aftermath.",
  });
  assert.equal(host.documents.peek(aftermath.turnId).data.chapterEnd, 1);
  const chapterAct = await commitAct(host, campaignId, "req-chapter-act", aftermath.requestId, {
    kind: "do",
    text: "Begin chapter 2.",
  });
  const chapterTurn = host.documents.peek(chapterAct.turnId).data;
  assert.equal(chapterTurn.chapterReplanCopy?.mode, "replan");
  assert.equal(chapterTurn.chapterReplanCopy?.pressureCreate?.id, "pressure:1");
  const pending = chapterTurn.stateAfter.pendingCheck;
  assert.notEqual(pending, null);
  assert.equal(pending.offer.pressureId ?? null, null);
  assert.equal(replanCalls.length, 1);
  return { host, campaignId, chapterAct, pending, counts, replanCalls };
}

test("chapter Replan pressure guard survives a correction before Roll, Back off, and a regenerated Roll", async (t) => {
  const replanBlocked = "A pressure created by the current chapter Replan cannot change status yet.";
  const resolvingRecords = () => recordsReply({ pressures: [{ id: "pressure:1", status: "dormant" }] });
  for (const kind of ["roll", "back_off"]) {
    const { host, campaignId, chapterAct, pending, counts, replanCalls } = await setupChapterReplanCheck(
      t,
      resolvingRecords,
    );
    const firstCorrectionId = `req-corr-${kind}`;
    const firstCorrected = await commitCorrection(host, campaignId, firstCorrectionId, chapterAct.requestId, [
      { kind: "scene", changes: { location: "Dock office" } },
    ]);
    assert.equal(firstCorrected.status, "committed", kind);
    const firstCorrectionTurn = host.documents.peek(firstCorrected.turnId).data;
    assert.equal(firstCorrectionTurn.kind, "correction", kind);
    assert.equal(firstCorrectionTurn.chapterReplanCopy, null, kind);
    assert.equal(firstCorrectionTurn.stateAfter.pendingCheck?.id, pending.id, kind);
    const correctionId = `req-corr-chain-${kind}`;
    const corrected = await commitCorrection(host, campaignId, correctionId, firstCorrectionId, [
      { kind: "scene", changes: { location: "The lock office" } },
    ]);
    assert.equal(corrected.status, "committed", kind);
    const correctionTurn = host.documents.peek(corrected.turnId).data;
    assert.equal(correctionTurn.kind, "correction", kind);
    assert.equal(correctionTurn.parentId, firstCorrected.turnId, kind);
    assert.equal(correctionTurn.chapterReplanCopy, null, kind);
    assert.equal(correctionTurn.stateAfter.pendingCheck?.id, pending.id, kind);
    const replanBefore = counts.replan;
    const decisionBefore = counts.decision;
    const resolving =
      kind === "roll"
        ? await commitRoll(host, campaignId, "req-resolve-roll", correctionId, pending.id)
        : await commitBackOff(host, campaignId, "req-resolve-back-off", correctionId, pending.id);
    const resolvingTurn = host.documents.peek(resolving.turnId).data;
    assert.equal(resolvingTurn.kind, kind, kind);
    assert.equal(resolvingTurn.parentId, corrected.turnId, kind);
    assert.equal(resolvingTurn.stateAfter.pendingCheck, null, kind);
    assert.equal(counts.replan, replanBefore, `${kind} makes no new Planning call`);
    assert.equal(counts.decision, decisionBefore, `${kind} makes no new decision call`);
    assert.equal(replanCalls.length, 1, kind);
    const resolvingRejections = resolvingTurn.notices.filter(
      (notice) => notice.code === "operation_rejected",
    );
    assert.equal(resolvingRejections.length, 1, `${kind} blocks only the chapter Replan pressure`);
    assert.ok(
      resolvingRejections.some(
        (notice) => notice.path === "changes.pressures[0].changes.status" && notice.message === replanBlocked,
      ),
      `${kind} rejects the chapter Replan pressure dormancy: ${JSON.stringify(resolvingTurn.notices)}`,
    );
    assert.deepEqual(resolvingTurn.operations.pressures, [], kind);
    const chapterPressure = resolvingTurn.stateAfter.pressures.find((entry) => entry.id === "pressure:1");
    assert.equal(chapterPressure?.status, "active", kind);
    assert.equal(chapterPressure?.recordsDormantAct, null, kind);
    if (kind !== "roll") continue;
    const regen = await commitRegenerate(
      host,
      campaignId,
      "req-regen-corrected-roll",
      resolving.turnId,
      resolving.requestId,
    );
    const regenTurn = host.documents.peek(regen.turnId).data;
    assert.equal(regenTurn.request.regenerateTargetRequestId, resolving.requestId);
    assert.equal(regenTurn.planCall, null);
    assert.equal(regenTurn.chapterReplanCopy, null);
    assert.equal(counts.replan, replanBefore, "regenerated Roll makes no Planning call");
    assert.equal(counts.decision, decisionBefore, "regenerated Roll makes no decision call");
    const regenRejections = regenTurn.notices.filter((notice) => notice.code === "operation_rejected");
    assert.equal(regenRejections.length, 1, "regenerated Roll blocks only the chapter Replan pressure");
    assert.ok(
      regenRejections.some(
        (notice) => notice.path === "changes.pressures[0].changes.status" && notice.message === replanBlocked,
      ),
      `regenerated Roll rejects the chapter Replan pressure dormancy: ${JSON.stringify(regenTurn.notices)}`,
    );
    assert.deepEqual(regenTurn.operations.pressures, []);
    const regenPressure = regenTurn.stateAfter.pressures.find((entry) => entry.id === "pressure:1");
    assert.equal(regenPressure?.status, "active");
    assert.equal(regenPressure?.recordsDormantAct, null);
  }
});

test("a failed ancestor read stops Roll before any write or model call", async (t) => {
  const { host, campaignId, chapterAct, pending, counts } = await setupChapterReplanCheck(t, () =>
    recordsReply({ pressures: [{ id: "pressure:1", status: "dormant" }] }),
  );
  const firstCorrection = await commitCorrection(
    host,
    campaignId,
    "req-ancestor-corr",
    chapterAct.requestId,
    [{ kind: "scene", changes: { location: "Dock office" } }],
  );
  assert.equal(firstCorrection.status, "committed");
  const corrected = await commitCorrection(host, campaignId, "req-ancestor-corr-chain", "req-ancestor-corr", [
    { kind: "scene", changes: { location: "The lock office" } },
  ]);
  assert.equal(corrected.status, "committed");
  assert.equal(host.documents.peek(corrected.turnId).data.kind, "correction");
  // Recovery also reads the ancestor. Arm the fault only for the admission
  // ancestor read that directly follows the head Turn read.
  let previousId = null;
  let ancestorReadArmed = false;
  host.documents.hooks.beforeGetById = async (input) => {
    if (input.packageId !== "tavola") return;
    if (previousId === corrected.turnId && input.id === chapterAct.turnId) ancestorReadArmed = true;
    previousId = input.id;
  };
  host.documents.faults.add({
    op: "getById",
    when: (input) => ancestorReadArmed && input.packageId === "tavola" && input.id === chapterAct.turnId,
    mode: "error",
    times: 1,
  });
  const writesBefore = writeCounts(host.documents);
  const modelBefore = { ...counts };
  const progressBefore = host.documents.peek(progressIdFor(campaignId));
  const headBefore = host.documents.peek(corrected.turnId);
  const refused = await startRoll(
    host,
    campaignId,
    "req-ancestor-fail-roll",
    "req-ancestor-corr-chain",
    pending.id,
  );
  assert.equal(refused.status, 500, JSON.stringify(refused.body));
  assert.equal(refused.body.error, "internal");
  assert.equal(refused.body.message, "The stored turn could not be checked.");
  assert.deepEqual(writeCounts(host.documents), writesBefore);
  assert.deepEqual(host.documents.peek(progressIdFor(campaignId)), progressBefore);
  assert.deepEqual(host.documents.peek(corrected.turnId), headBefore);
  assert.deepEqual(counts, modelBefore);
  const reread = await host.documents.store.getById("tavola", chapterAct.turnId);
  assert.equal(reread?.data.chapterReplanCopy?.pressureCreate?.id, "pressure:1");
});

test("an unreadable active-branch ancestor suppresses opening-area scenery while history loading continues", async (t) => {
  const { chat } = makeChat({
    records: [openingRecordsReply(), recordsReply({ recap: "One." }), recordsReply({ recap: "Two." })],
  });
  const host = await createHost(t, { "conn-1": { chat } });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opening = await openCampaign(host, campaignId);
  const narratorText = () =>
    host.models.calls.chatInputs
      .filter((call) => callKindOf(call.messages) === "narrator")
      .at(-1)
      .messages.map((message) => message.content)
      .join("\n");
  const act1 = await commitAct(host, campaignId, "req-unreadable-1", opening.requestId, {
    kind: "do",
    text: "First.",
  });
  assert.equal(narratorText().includes(OPENING_SCENERY_HEADER), true, "act 1 scenery");
  // Fail this ancestor only after admission loaded the head Turn and before the
  // prompt history read path runs.
  const originalResolve = host.models.host.resolveForRequest;
  host.models.host.resolveForRequest = async (request) => {
    const resolved = await originalResolve.call(host.models.host, request);
    host.documents.hooks.beforeGetById = async (input) => {
      if (input.packageId === "tavola" && input.id === act1.turnId) {
        throw new Error("Injected unreadable Turn.");
      }
    };
    return resolved;
  };
  const act2 = await commitAct(host, campaignId, "req-unreadable-2", act1.requestId, {
    kind: "do",
    text: "Second.",
  });
  const act2Turn = host.documents.peek(act2.turnId).data;
  assert.equal(act2Turn.response.prose, "The ferryman looks up.");
  assert.equal(narratorText().includes(OPENING_SCENERY_HEADER), false, "unreadable ancestor hides scenery");
  assert.equal(narratorText().includes("You stand at the river dock."), false);
});

test("a committed newScene after the opening ends opening-area scenery", async (t) => {
  const { chat } = makeChat({
    records: [
      openingRecordsReply(),
      recordsReply({
        scene: { location: "New dock", present: ["player"], newScene: true },
      }),
      recordsReply(),
    ],
  });
  const host = await createHost(t, { "conn-1": { chat } });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opening = await openCampaign(host, campaignId);
  const narratorText = () =>
    host.models.calls.chatInputs
      .filter((call) => callKindOf(call.messages) === "narrator")
      .at(-1)
      .messages.map((message) => message.content)
      .join("\n");
  const act1 = await commitAct(host, campaignId, "req-new-scene-1", opening.requestId, {
    kind: "do",
    text: "Cross the dock.",
  });
  assert.equal(narratorText().includes(OPENING_SCENERY_HEADER), true, "act 1 scenery");
  assert.equal(
    host.documents.peek(act1.turnId).data.operations.scene?.newScene,
    true,
    "act 1 Records marks a new scene",
  );
  await commitAct(host, campaignId, "req-new-scene-2", act1.requestId, {
    kind: "do",
    text: "Keep walking.",
  });
  assert.equal(narratorText().includes(OPENING_SCENERY_HEADER), false, "newScene ends scenery");
});

test("a scripted host flow runs through two chapters with cards, pressure replacement, History markers, world_resolves, and a regenerated chapter Replan act", async (t) => {
  const WORLD_RESOLVES_PROSE = "The harbor resolves without you.";
  const plan = withPlanPressure(defaultPlan());
  const replanCalls = [];
  const records = (messages) => {
    const user = messages.map((message) => message.content).join("\n");
    if (/Turn type:\s*opening/u.test(user)) return openingRecordsReply();
    if (user.includes(WORLD_RESOLVES_PROSE)) {
      return { content: "not json", finishReason: "stop" };
    }
    if (/- thread:1: Main thread \(finale\)/u.test(user)) {
      return recordsReply({ recap: "Chapter one ends.", closedThreads: ["thread:1"] });
    }
    return recordsReply({ recap: "The ferryman looks up." });
  };
  const narrator = (messages) => {
    const user = lastUser(messages);
    if (/^# Your job\n\nOPENING$/mu.test(user)) return proseReply("Rain falls on the river city.");
    if (/DIRECTION \(thread thread:2 — world resolves\)/u.test(user)) {
      return proseReply(WORLD_RESOLVES_PROSE);
    }
    return proseReply("The ferryman looks up.");
  };
  const { chat } = makeChat({
    plan: [responseOk(plan)],
    records: [records],
    narrator: [narrator],
    decision: [decisionReply(null)],
    replan: [
      (messages) => {
        replanCalls.push(messages);
        return responseOk({
          threads: [
            {
              title: "Next chapter main",
              objective: "Follow the storm.",
              lead: "A harbor bell",
              contact: "The ferryman",
              secret: "HIDDEN_NEXT_SECRET",
              turn: "HIDDEN_NEXT_TURN",
              conclusion: "HIDDEN_NEXT_CONCLUSION",
            },
          ],
          pressures: [
            {
              name: "Harbor Storm",
              goal: "Break the harbor wall.",
              sign: "The sky turns green.",
              consequence: "The harbor floods.",
              moves: ["Rain falls.", "The wall cracks.", "The quay floods.", "The harbor floods."],
            },
          ],
        });
      },
    ],
  });
  const host = await createHost(t, { "conn-1": { chat, maxContext: 20000, maxOutputTokens: 8192 } });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opening = await openCampaign(host, campaignId);
  const openingTurn = host.documents.peek(opening.turnId).data;
  assert.equal(openingTurn.stateAfter.pressures[0].status, "active");
  assert.equal(openingTurn.stateAfter.pressures[0].name, "Lock Guild");

  const chapterOneChapter = await commitUntilChapterEnd(host, campaignId, opening, "req-chapter-1", {
    actionText: "Finish chapter one.",
  });
  const chapterOne = chapterOneChapter.act;
  const chapterOneTurn = chapterOneChapter.turn;
  assert.equal(chapterOneTurn.chapterEnd, 1);
  assert.equal(chapterOneTurn.stateAfter.plan.chapter, 2);
  assert.equal(chapterOneTurn.stateAfter.plan.mainVacant, true);
  assert.equal(chapterOneTurn.stateAfter.plan.threads.length, 0);
  assert.equal(chapterOneTurn.stateAfter.pressures[0].status, "resolved");
  assert.equal(chapterOneTurn.chapterCard.chapter, 1);
  assert.equal(chapterOneTurn.chapterCard.story, 1);
  assert.equal(chapterOneTurn.chapterCard.storyChapter, 1);
  assert.equal(chapterOneTurn.chapterCard.storyEnd, false);
  assert.ok(chapterOneTurn.chapterCard.recaps.length >= 1 && chapterOneTurn.chapterCard.recaps.length <= 4);
  assert.equal(chapterOneTurn.chapterCard.choice, "Chapter one ends.");
  assert.equal(JSON.stringify(chapterOneTurn.chapterCard).includes("Main thread"), false);
  const normalOne = await host.invoke("GET", `/campaigns/${campaignId}/turns/${chapterOne.turnId}`);
  assert.equal(normalOne.status, 200);
  assert.equal(normalOne.body.turn.chapterEnd, 1);
  assert.equal(normalOne.body.turn.chapterCard.title, "Story 1 · Chapter 1");
  assert.equal(normalOne.body.turn.chapterCard.story, 1);
  assert.equal(normalOne.body.turn.chapterCard.storyChapter, 1);
  assert.equal(normalOne.body.turn.chapterCard.storyEnd, false);
  assert.deepEqual(normalOne.body.turn.stateAfter.story, {
    number: 1,
    chapter: 2,
    chapters: 3,
    ended: false,
  });
  assert.equal(normalOne.body.turn.chapterCard.choice, "Chapter one ends.");
  assert.deepEqual(normalOne.body.turn.chapterCard.recaps, chapterOneTurn.chapterCard.recaps);
  assert.equal(JSON.stringify(normalOne.body.turn).includes("HIDDEN"), false);
  let campaignDoc = host.documents.peek(campaignId).data;
  const chapterOneSave = campaignDoc.savePoints.find((entry) => entry.turnId === chapterOne.turnId);
  assert.equal(chapterOneSave?.name, "Chapter 1");

  const chapterTwo = await commitAct(host, campaignId, "req-chapter-2", chapterOne.requestId, {
    kind: "do",
    text: "Begin chapter two.",
  });
  const chapterTwoTurn = host.documents.peek(chapterTwo.turnId).data;
  assert.equal(replanCalls.length, 1);
  const replanText = replanCalls[0].map((message) => message.content).join("\n");
  assert.match(replanText, /Chapter Replan:/);
  assert.match(replanText, /Recap: The ferryman looks up\./);
  assert.match(replanText, /The ferryman looks up\./);
  assert.match(replanText, /- npc:1: Ferryman/);
  assert.equal(replanText.includes("HIDDEN_NEXT_SECRET"), false, "chapter Replan input has no next arcs");
  assert.equal(chapterTwoTurn.planCall.status, "replanned");
  assert.equal(chapterTwoTurn.planCall.trigger, "chapter");
  assert.equal(chapterTwoTurn.chapterReplanCopy?.mode, "replan");
  assert.equal(chapterTwoTurn.stateAfter.plan.chapter, 2);
  assert.equal(chapterTwoTurn.stateAfter.plan.mainVacant, false);
  const chapterTwoStartAct = chapterOneTurn.stateAfter.plan.actCount + 1;
  assert.equal(chapterTwoTurn.stateAfter.plan.chapterStartAct, chapterTwoStartAct);
  assert.equal(chapterTwoTurn.stateAfter.plan.threads[0].id, "thread:2");
  assert.equal(chapterTwoTurn.stateAfter.plan.threads[0].title, "Next chapter main");
  assert.equal(chapterTwoTurn.stateAfter.plan.threads[0].stage, "open");
  assert.equal(chapterTwoTurn.stateAfter.plan.threads[0].stageAct, chapterTwoStartAct);
  assert.equal(chapterTwoTurn.stateAfter.plan.finaleIdleActs, 0);
  assert.equal(chapterTwoTurn.stateAfter.plan.mainConclusionDue, false);
  assert.deepEqual(
    chapterTwoTurn.stateAfter.pressures.map((entry) => ({
      id: entry.id,
      name: entry.name,
      status: entry.status,
    })),
    [
      { id: "pressure:1", name: "Lock Guild", status: "resolved" },
      { id: "pressure:2", name: "Harbor Storm", status: "active" },
    ],
  );
  const normalTwo = await host.invoke("GET", `/campaigns/${campaignId}/turns/${chapterTwo.turnId}`);
  assert.equal(JSON.stringify(normalTwo.body.turn).includes("HIDDEN_NEXT"), false);
  const gmTwo = await host.invoke("GET", `/campaigns/${campaignId}/turns/${chapterTwo.turnId}?gm=1`);
  assert.equal(gmTwo.body.gm.plan.threads[0].turn, "HIDDEN_NEXT_TURN");
  assert.equal(gmTwo.body.gm.plan.threads[0].conclusion, "HIDDEN_NEXT_CONCLUSION");
  assert.equal(gmTwo.body.gm.plan.chapterStartAct, chapterTwoStartAct);
  assert.equal(gmTwo.body.gm.plan.mainVacant, false);
  assert.equal(gmTwo.body.gm.plan.finaleIdleActs, 0);
  assert.notEqual(gmTwo.body.gm.chapterReplanCopy, null);
  const replanCallsBeforeRegen = replanCalls.length;
  const regenerated = await commitRegenerate(
    host,
    campaignId,
    "req-chapter-2-regen",
    chapterTwo.turnId,
    chapterTwo.requestId,
  );
  const regenTurn = host.documents.peek(regenerated.turnId).data;
  assert.equal(replanCalls.length, replanCallsBeforeRegen, "regenerated chapter Replan makes no new call");
  assert.equal(regenTurn.planCall, null);
  assert.equal(regenTurn.chapterReplanCopy?.mode, "replan");
  assert.deepEqual(regenTurn.stateAfter.plan, chapterTwoTurn.stateAfter.plan);
  assert.deepEqual(
    regenTurn.stateAfter.pressures.map((entry) => entry.id),
    ["pressure:1", "pressure:2"],
  );
  assert.deepEqual(regenTurn.operations.pressures, chapterTwoTurn.operations.pressures);

  let head = regenerated;
  let chapterTwoEndTurn = null;
  let closingDirectionSeen = false;
  for (let index = 1; index <= 80; index += 1) {
    const act = await commitAct(host, campaignId, `req-chapter-2-act-${index}`, head.requestId, {
      kind: "do",
      text: `Chapter two act ${index}.`,
    });
    const turn = host.documents.peek(act.turnId).data;
    if (turn.direction?.kind === "closing") {
      closingDirectionSeen = true;
      assert.equal(turn.direction.threadId, "thread:2");
    }
    head = act;
    if (turn.direction?.kind === "world_resolves") {
      chapterTwoEndTurn = turn;
      break;
    }
  }
  assert.equal(closingDirectionSeen, true, "the closing direction was sent once");
  assert.ok(chapterTwoEndTurn !== null, "world_resolves direction was sent");
  assert.deepEqual(chapterTwoEndTurn.direction, { kind: "world_resolves", threadId: "thread:2" });
  assert.equal(chapterTwoEndTurn.chapterEnd, 2);
  assert.equal(chapterTwoEndTurn.records.status, "failed", "Records failure does not stop world_resolves");
  assert.equal(chapterTwoEndTurn.response.prose, WORLD_RESOLVES_PROSE);
  assert.equal(chapterTwoEndTurn.response.recap, WORLD_RESOLVES_PROSE);
  assert.equal(chapterTwoEndTurn.stateAfter.plan.chapter, 3);
  assert.equal(chapterTwoEndTurn.stateAfter.plan.mainVacant, true);
  assert.equal(chapterTwoEndTurn.stateAfter.plan.finaleIdleActs, 0);
  assert.equal(chapterTwoEndTurn.stateAfter.pressures[0].status, "resolved");
  assert.equal(chapterTwoEndTurn.stateAfter.pressures[1].status, "resolved");
  assert.equal(chapterTwoEndTurn.chapterCard.chapter, 2);
  assert.ok(
    chapterTwoEndTurn.chapterCard.recaps.length >= 1 && chapterTwoEndTurn.chapterCard.recaps.length <= 4,
  );
  assert.equal(chapterTwoEndTurn.chapterCard.recaps.at(-1), WORLD_RESOLVES_PROSE);
  assert.equal(JSON.stringify(chapterTwoEndTurn.chapterCard).includes("Next chapter main"), false);
  const gmEnd = await host.invoke("GET", `/campaigns/${campaignId}/turns/${chapterTwoEndTurn.id}?gm=1`);
  assert.equal(gmEnd.status, 200);
  assert.deepEqual(gmEnd.body.gm.direction, { kind: "world_resolves", threadId: "thread:2" });
  assert.equal(gmEnd.body.gm.plan.finaleIdleActs, 0);
  assert.equal(gmEnd.body.gm.plan.closingDirectionAct > 0, true);
  assert.equal(
    gmEnd.body.gm.notices.some((notice) => notice.code === "world_resolves"),
    true,
  );
  campaignDoc = host.documents.peek(campaignId).data;
  assert.deepEqual(
    campaignDoc.savePoints.map((entry) => ({ name: entry.name, turnId: entry.turnId })),
    [
      { name: "Chapter 1", turnId: chapterOne.turnId },
      { name: "Chapter 2", turnId: chapterTwoEndTurn.id },
    ],
  );
  const history = await host.invoke("GET", `/campaigns/${campaignId}/history`);
  assert.equal(history.status, 200);
  const pathMarkers = history.body.path
    .filter((node) => node.chapterEnd !== null && node.chapterEnd !== undefined)
    .map((node) => ({ turnId: node.turnId, chapterEnd: node.chapterEnd }));
  assert.deepEqual(pathMarkers, [
    { turnId: chapterOne.turnId, chapterEnd: 1 },
    { turnId: chapterTwoEndTurn.id, chapterEnd: 2 },
  ]);
});

test("a present companion linked to the finale main thread does not hold the idle count", async (t) => {
  const WORLD_RESOLVES_PROSE = "The harbor resolves without you.";
  const plan = withPlanPressure(defaultPlan());
  const records = (messages) => {
    const user = messages.map((message) => message.content).join("\n");
    if (/Turn type:\s*opening/u.test(user)) return openingRecordsReply();
    if (user.includes(WORLD_RESOLVES_PROSE)) {
      return { content: "not json", finishReason: "stop" };
    }
    if (/- thread:1: Main thread \(finale\)/u.test(user)) {
      return recordsReply({ recap: "Chapter one ends.", closedThreads: ["thread:1"] });
    }
    // Keep the Ferryman present next to the player on every later act.
    return recordsReply({
      recap: "The ferryman looks up.",
      scene: { location: "River dock", present: ["player", "npc:1"] },
    });
  };
  const narrator = (messages) => {
    const user = lastUser(messages);
    if (/^# Your job\n\nOPENING$/mu.test(user)) return proseReply("Rain falls on the river city.");
    if (/DIRECTION \(thread thread:2 — world resolves\)/u.test(user)) {
      return proseReply(WORLD_RESOLVES_PROSE);
    }
    return proseReply("The ferryman looks up.");
  };
  const { chat } = makeChat({
    plan: [responseOk(plan)],
    records: [records],
    narrator: [narrator],
    decision: [decisionReply(null)],
    replan: [
      () =>
        responseOk({
          threads: [
            {
              title: "Next chapter main",
              objective: "Follow the storm.",
              lead: "A harbor bell",
              contact: "The ferryman",
              secret: "HIDDEN_NEXT_SECRET",
              turn: "HIDDEN_NEXT_TURN",
              conclusion: "HIDDEN_NEXT_CONCLUSION",
              cast: [{ name: "Ferryman", reason: "He knows the harbor chains.", npcId: "npc:1" }],
            },
          ],
          pressures: [
            {
              name: "Harbor Storm",
              goal: "Break the harbor wall.",
              sign: "The sky turns green.",
              consequence: "The harbor floods.",
              moves: ["Rain falls.", "The wall cracks.", "The quay floods.", "The harbor floods."],
            },
          ],
        }),
    ],
  });
  // Fixed seed and ids keep the scripted pressure timeline deterministic. The
  // chapter runs more acts than the default job cap holds.
  const host = await createHost(
    t,
    { "conn-1": { chat, maxContext: 20000, maxOutputTokens: 8192 } },
    {
      randomSeed: () => "00000000000000000000000000000003",
      randomUUID: fixedUuidSequence(),
      jobManagerOptions: { maxJobs: 256 },
    },
  );
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opening = await openCampaign(host, campaignId);
  const chapterOneChapter = await commitUntilChapterEnd(host, campaignId, opening, "req-companion-ch1", {
    actionText: "Finish chapter one.",
  });
  const chapterTwo = await commitAct(host, campaignId, "req-companion-ch2", chapterOneChapter.act.requestId, {
    kind: "do",
    text: "Begin chapter two.",
  });
  const chapterTwoTurn = host.documents.peek(chapterTwo.turnId).data;
  // The cast link survives parsing and names the present Ferryman.
  assert.deepEqual(chapterTwoTurn.stateAfter.plan.threads[0].cast, [
    { name: "Ferryman", reason: "He knows the harbor chains.", npcId: "npc:1" },
  ]);

  // The scripted pressure fills two clock segments by act 11 and would trigger
  // before the closing direction. A player correction pauses it at act 13 and
  // wakes it at act 30, so its moves land inside the finale count window.
  let head = chapterTwo;
  let closingSeen = false;
  let previousCount = 0;
  let moveDeliveringActs = 0;
  let worldResolvesTurn = null;
  for (let index = 1; index <= 80; index += 1) {
    if (index === 13 || index === 30) {
      const status = index === 13 ? "dormant" : "active";
      const correction = await commitCorrection(
        host,
        campaignId,
        `req-companion-fix-${index}`,
        head.requestId,
        [{ kind: "pressure", id: "pressure:2", changes: { status } }],
      );
      head = { requestId: `req-companion-fix-${index}`, turnId: correction.turnId };
      continue;
    }
    const act = await commitAct(host, campaignId, `req-companion-act-${index}`, head.requestId, {
      kind: "do",
      text: `Chapter two act ${index}.`,
    });
    const turn = host.documents.peek(act.turnId).data;
    if (turn.direction?.kind === "world_resolves") {
      worldResolvesTurn = turn;
      break;
    }
    if (turn.direction?.kind === "closing") {
      closingSeen = true;
      previousCount = turn.stateAfter.plan.finaleIdleActs;
      assert.equal(previousCount, 0, "the closing direction resets the idle count");
      head = act;
      continue;
    }
    if (closingSeen) {
      const count = turn.stateAfter.plan.finaleIdleActs;
      const deliveredMove = turn.move !== null;
      const recordsFailed = turn.records.status === "failed";
      if (deliveredMove || recordsFailed) {
        assert.equal(count, previousCount, "an ineligible act leaves the idle count unchanged");
        if (deliveredMove) moveDeliveringActs += 1;
      } else {
        assert.equal(count, Math.min(4, previousCount + 1), "an eligible act raises the idle count by one");
      }
      assert.ok(count >= previousCount, "the idle count never decreases");
      assert.ok(
        turn.stateAfter.scene.presentIds.includes("npc:1"),
        "the linked companion stays present while the count rises",
      );
      previousCount = count;
    }
    head = act;
  }
  assert.equal(closingSeen, true, "the closing direction was sent");
  assert.ok(moveDeliveringActs >= 1, "a pressure move act inside the window kept the count unchanged");
  assert.ok(worldResolvesTurn !== null, "world_resolves ended chapter two with the companion present");
  assert.deepEqual(worldResolvesTurn.direction, { kind: "world_resolves", threadId: "thread:2" });
  assert.equal(worldResolvesTurn.chapterEnd, 2);
  assert.equal(worldResolvesTurn.stateAfter.plan.mainVacant, true);
  assert.equal(worldResolvesTurn.stateAfter.plan.finaleIdleActs, 0);
  assert.equal(worldResolvesTurn.records.status, "failed", "Records failure does not stop world_resolves");
  assert.equal(worldResolvesTurn.response.prose, WORLD_RESOLVES_PROSE);
});

test("a chapter end that drops a deferred pending move commits a valid Turn", async (t) => {
  const records = (messages) => {
    const user = messages.map((message) => message.content).join("\n");
    if (/Turn type:\s*opening/u.test(user)) return openingRecordsReply();
    const finale = /- thread:1: [^\n]*\(finale\)/u.test(user);
    const pressureActive = /- pressure:1: Lock Guild \| active/u.test(user);
    if (finale) {
      if (pressureActive && /Optional complication:/u.test(user)) {
        return recordsReply({
          recap: "Chapter one ends.",
          closedThreads: ["thread:1"],
          usedComplication: false,
        });
      }
      if (!pressureActive) {
        return recordsReply({
          recap: "The ferryman looks up.",
          pressures: [{ id: "pressure:1", status: "active" }],
        });
      }
      return recordsReply({ recap: "The ferryman looks up." });
    }
    if (pressureActive) {
      return recordsReply({
        recap: "The ferryman looks up.",
        pressures: [{ id: "pressure:1", status: "dormant" }],
      });
    }
    return recordsReply({ recap: "The ferryman looks up." });
  };
  const { chat } = makeChat({
    plan: [responseOk(withPlanPressure(defaultPlan()))],
    records: [records],
    decision: [decisionReply(null)],
  });
  const host = await createHost(t, { "conn-1": { chat } });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opening = await openCampaign(host, campaignId);
  let head = opening;
  let closedTurn = null;
  let chapterEndTurn = null;
  for (let index = 1; index <= 80; index += 1) {
    const act = await commitAct(host, campaignId, `req-move-${index}`, head.requestId, {
      kind: "do",
      text: `Continue ${index}.`,
    });
    const turn = host.documents.peek(act.turnId).data;
    if (turn.stateAfter.plan.pendingChapterEnd !== null && closedTurn === null) closedTurn = turn;
    head = act;
    if (turn.chapterEnd !== null) {
      chapterEndTurn = turn;
      break;
    }
  }
  assert.notEqual(closedTurn, null, "a player close opened a pending chapter end");
  assert.equal(closedTurn.chapterEnd, null);
  assert.equal(closedTurn.stateAfter.plan.pendingChapterEnd, "thread:1");
  assert.notEqual(closedTurn.move, null, "the closing act delivered a deferred move");
  assert.notEqual(chapterEndTurn, null, "the chapter ended on a later turn");
  assert.equal(chapterEndTurn.chapterEnd, 1);
  assert.equal(chapterEndTurn.stateAfter.plan.pendingChapterEnd, null);
  assert.equal(chapterEndTurn.stateAfter.pendingMove, null);
  assert.equal(chapterEndTurn.stateAfter.pressures[0].status, "resolved");
});

test("chapter Replan failure with no side retries after the gap, and failure with a side promotes it", async (t) => {
  const { chat, counts } = makeChat({
    plan: [responseOk(twoThreadPlan())],
    records: [autoFinaleRecords({ closeRecap: "Close main." })],
    replan: [
      (messages) => {
        const text = messages.map((message) => message.content).join("\n");
        if (/Chapter Replan:/u.test(text)) return responseOk({ threads: [{ title: "Broken" }] });
        return responseOk({
          threads: [
            {
              id: "thread:1",
              title: "Main thread",
              objective: "Find who closed the locks.",
              lead: "The lock keeper's ledger",
            },
            {
              id: "thread:2",
              title: "Side thread",
              objective: "Watch the tide.",
              lead: "A marked post",
            },
          ],
        });
      },
    ],
  });
  const host = await createHost(t, { "conn-1": { chat, maxContext: 20000, maxOutputTokens: 8192 } });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opening = await openCampaign(host, campaignId);
  const closedChapter = await commitUntilChapterEnd(host, campaignId, opening, "req-close-promote");
  assert.equal(closedChapter.turn.chapterEnd, 1);
  const promotedAct = await commitAct(host, campaignId, "req-promote", closedChapter.act.requestId, {
    kind: "do",
    text: "Try chapter Replan.",
  });
  const promotedTurn = host.documents.peek(promotedAct.turnId).data;
  assert.equal(promotedTurn.planCall.status, "failed");
  assert.equal(promotedTurn.planCall.trigger, "chapter");
  assert.equal(promotedTurn.stateAfter.plan.mainVacant, false);
  assert.equal(promotedTurn.stateAfter.plan.threads[0].id, "thread:2");
  assert.equal(promotedTurn.stateAfter.plan.threads[0].stage, "open");
  assert.equal(promotedTurn.stateAfter.plan.chapterStartAct, closedChapter.turn.stateAfter.plan.actCount + 1);
  assert.equal(promotedTurn.stateAfter.plan.lastReplanAttemptStoryPoint, null);
  assert.equal(
    promotedTurn.notices.some((notice) => notice.code === "chapter_replan_failed"),
    true,
  );
  const chapterReplanCallCount = host.models.calls.chatInputs.filter(
    (call) =>
      callKindOf(call.messages) === "replan" &&
      call.messages.some((message) => message.content.includes("Chapter Replan:")),
  ).length;
  assert.equal(chapterReplanCallCount, 2, "failed chapter Replan gets one repair");
  assert.ok(counts.replan >= 2);
  const nextAct = await commitAct(host, campaignId, "req-after-promote", promotedAct.requestId, {
    kind: "do",
    text: "Continue.",
  });
  assert.equal(host.documents.peek(nextAct.turnId).data.planCall, null);

  const failing = makeChat({
    plan: [responseOk(defaultPlan())],
    records: [autoFinaleRecords({ closeRecap: "Close only main." })],
    replan: [{ content: "not json", finishReason: "stop" }],
  });
  const host2 = await createHost(t, { "conn-1": { chat: failing.chat } });
  const created2 = await createCampaign(host2);
  const campaignId2 = created2.campaign.id;
  const opening2 = await openCampaign(host2, campaignId2);
  const closedChapter2 = await commitUntilChapterEnd(host2, campaignId2, opening2, "req-close-two");
  assert.equal(closedChapter2.turn.chapterEnd, 1);
  const failed = await commitAct(host2, campaignId2, "req-fail-two", closedChapter2.act.requestId, {
    kind: "do",
    text: "Fail chapter Replan.",
  });
  const failedTurn = host2.documents.peek(failed.turnId).data;
  assert.equal(failedTurn.planCall.status, "failed");
  assert.equal(failedTurn.planCall.trigger, "chapter");
  assert.equal(failedTurn.stateAfter.plan.mainVacant, true);
  assert.equal(failedTurn.stateAfter.plan.threads.length, 0);
  assert.equal(failedTurn.stateAfter.plan.lastReplanAttemptStoryPoint, failedTurn.storyPoint);
  const gap = await commitAct(host2, campaignId2, "req-gap-two", failed.requestId, {
    kind: "do",
    text: "Gap one.",
  });
  assert.equal(host2.documents.peek(gap.turnId).data.planCall, null);
  assert.equal(failing.counts.replan, 2, "one failed attempt with repair");
});

test("a stale failed cold Replan does not suppress the chapter Replan after main closure", async (t) => {
  const chapterReplanCalls = [];
  const { chat } = makeChat({
    plan: [responseOk(twoThreadPlan())],
    records: [autoFinaleRecords({ closeRecap: "Chapter two starts." })],
    decision: [decisionReply(null)],
    replan: [
      (messages) => {
        const text = messages.map((message) => message.content).join("\n");
        if (/Chapter Replan:/u.test(text)) {
          chapterReplanCalls.push(messages);
          return responseOk({
            threads: [
              {
                title: "Next chapter main",
                objective: "Follow the storm.",
                lead: "A harbor bell",
                secret: "HIDDEN_NEXT_SECRET",
                turn: "HIDDEN_NEXT_TURN",
                conclusion: "HIDDEN_NEXT_CONCLUSION",
              },
            ],
          });
        }
        return { content: "not json", finishReason: "stop" };
      },
    ],
  });
  const host = await createHost(t, { "conn-1": { chat } });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opening = await openCampaign(host, campaignId);
  const closedChapter = await commitUntilChapterEnd(host, campaignId, opening, "req-cold");
  const closedTurn = closedChapter.turn;
  assert.ok(
    turnDocuments(host).some(
      (turn) => turn.data.planCall?.status === "failed" && turn.data.planCall.trigger === "cold",
    ),
    "a cold Replan failed before the chapter closed",
  );
  assert.equal(closedTurn.chapterEnd, 1);
  assert.equal(closedTurn.stateAfter.plan.lastReplanAttemptStoryPoint, null);
  const next = await commitAct(host, campaignId, "req-cold-chapter", closedChapter.act.requestId, {
    kind: "do",
    text: "Begin chapter two.",
  });
  const nextTurn = host.documents.peek(next.turnId).data;
  assert.equal(nextTurn.planCall?.status, "replanned");
  assert.equal(nextTurn.planCall?.trigger, "chapter");
  assert.equal(nextTurn.stateAfter.plan.mainVacant, false);
  assert.equal(nextTurn.stateAfter.plan.chapter, 2);
  assert.equal(chapterReplanCalls.length, 1);
});

test("chapter save point is skipped with a visible notice at the cap and on a write conflict, and removal shows no false skip", async (t) => {
  const prepared = async (t, mutate) => {
    const { chat } = makeChat({
      plan: [responseOk(defaultPlan())],
      records: [autoFinaleRecords({ closeRecap: "Chapter ends." })],
    });
    const host = await createHost(t, { "conn-1": { chat } });
    const created = await createCampaign(host);
    const campaignId = created.campaign.id;
    const opening = await openCampaign(host, campaignId);
    await mutate(host, campaignId, opening);
    return { host, campaignId, opening };
  };

  const atCap = await prepared(t, async (host, campaignId, opening) => {
    const record = host.documents.peek(campaignId);
    const savePoints = Array.from({ length: 100 }, (_, index) => ({
      id: `tavola:savepoint:cap-${index}`,
      name: `Point ${index + 1}`,
      turnId: opening.turnId,
      createdAt: "2026-12-18T00:00:00.000Z",
    }));
    const saved = await host.documents.store.update({
      id: campaignId,
      packageId: "tavola",
      expectedRevision: record.revision,
      name: record.name,
      description: record.description,
      data: { ...record.data, savePoints },
      updatedAt: "2026-12-18T00:00:00.000Z",
    });
    assert.notEqual(saved, null);
  });
  const cappedChapter = await commitUntilChapterEnd(
    atCap.host,
    atCap.campaignId,
    atCap.opening,
    "req-cap-act",
    { actionText: "End at cap." },
  );
  const cappedAct = cappedChapter.act;
  const cappedTurn = cappedChapter.turn;
  assert.equal(cappedTurn.chapterEnd, 1);
  const cappedView = await atCap.host.invoke(
    "GET",
    `/campaigns/${atCap.campaignId}/turns/${cappedAct.turnId}`,
  );
  assert.equal(
    cappedView.body.turn.notices.some((notice) => notice.code === "chapter_save_point_skipped"),
    true,
  );
  assert.equal(atCap.host.documents.peek(atCap.campaignId).data.savePoints.length, 100);

  const conflict = await prepared(t, async (host, campaignId) => {
    host.documents.faults.add({
      op: "update",
      when: (input) => input.packageId === "tavola" && input.id === campaignId,
      mode: "null",
      times: 1,
    });
  });
  const conflictChapter = await commitUntilChapterEnd(
    conflict.host,
    conflict.campaignId,
    conflict.opening,
    "req-conflict-act",
    { actionText: "End on conflict." },
  );
  const conflictAct = conflictChapter.act;
  const conflictTurn = conflictChapter.turn;
  assert.equal(conflictTurn.chapterEnd, 1);
  const conflictView = await conflict.host.invoke(
    "GET",
    `/campaigns/${conflict.campaignId}/turns/${conflictAct.turnId}`,
  );
  assert.equal(
    conflictView.body.turn.notices.some((notice) => notice.code === "chapter_save_point_skipped"),
    true,
  );
  assert.equal(conflict.host.documents.peek(conflict.campaignId).data.savePoints.length, 0);

  const removed = await prepared(t, async () => {});
  const removedChapter = await commitUntilChapterEnd(
    removed.host,
    removed.campaignId,
    removed.opening,
    "req-removed-act",
    { actionText: "End with a save point." },
  );
  const removedAct = removedChapter.act;
  const campaignWithSave = removed.host.documents.peek(removed.campaignId);
  assert.equal(campaignWithSave.data.savePoints.length, 1);
  const savePoint = campaignWithSave.data.savePoints[0];
  assert.equal(savePoint.name, "Chapter 1");
  const remove = await removed.host.invoke(
    "POST",
    `/campaigns/${removed.campaignId}/save-points/${savePoint.id}/remove`,
    { expectedRevision: campaignWithSave.revision },
  );
  assert.equal(remove.status, 200, JSON.stringify(remove.body));
  assert.equal(remove.body.campaign.savePoints.length, 0);
  const removedView = await removed.host.invoke(
    "GET",
    `/campaigns/${removed.campaignId}/turns/${removedAct.turnId}`,
  );
  assert.equal(
    removedView.body.turn.notices.some((notice) => notice.code === "chapter_save_point_skipped"),
    false,
  );
});

test("stored instant successes render Secured lines on every later act and regeneration repeats them", async (t) => {
  const seed = "00000000000000000000000000000000";
  const stakes = ["Earned A", "Earned B", "Earned C", "Earned D", "Current stake"];
  const { chat } = makeChat({
    decision: stakes.map((stake) =>
      decisionCheckReply({ tier: "easy", stake, onMiss: "The attempt fails." }),
    ),
  });
  const host = await createHost(
    t,
    { "conn-1": { chat } },
    { randomSeed: () => seed, randomUUID: fixedUuidSequence() },
  );
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opening = await openCampaign(host, campaignId);
  let head = opening;
  const turns = [];
  for (let index = 0; index < stakes.length; index += 1) {
    const act = await commitAct(host, campaignId, `req-earned-instant-${index + 1}`, head.requestId, {
      kind: "do",
      text: `Try stake ${index + 1}.`,
    });
    const turn = host.documents.peek(act.turnId).data;
    turns.push(turn);
    head = act;
  }
  for (const turn of turns.slice(0, 4)) {
    assert.ok(turn.roll && ["success", "critical_success"].includes(turn.roll.band));
  }
  const missTurn = turns[4];
  assert.ok(missTurn.roll && ["miss", "critical_miss"].includes(missTurn.roll.band));

  const prompts = narratorPromptTexts(host);
  assert.equal(prompts.length, 6);
  assert.equal(prompts[0].includes("Secured this chapter"), false, "the opening has no Secured line");
  assert.equal(prompts[1].includes("Secured this chapter"), false, "no stake is secured before act 1");
  assert.equal(securedLine(prompts[2]), `${SECURED_NARRATOR_PREFIX}Earned A`);
  assert.equal(securedLine(prompts[3]), `${SECURED_NARRATOR_PREFIX}Earned B; Earned A`);
  assert.equal(securedLine(prompts[4]), `${SECURED_NARRATOR_PREFIX}Earned C; Earned B; Earned A`);
  const missPrompt = prompts[5];
  assert.equal(securedLine(missPrompt), `${SECURED_NARRATOR_PREFIX}Earned D; Earned C; Earned B`);
  assert.equal(missPrompt.includes("Earned A"), false, "fourth-oldest stake is omitted");
  assert.equal(missPrompt.includes(`Stake: Current stake`), true);
  assert.equal(securedLine(missPrompt).includes("Current stake"), false, "current check is excluded");
  for (const prompt of prompts) {
    assert.equal(prompt.includes("Missed in this scene"), false);
  }

  const decisions = kindPromptTexts(host, "decision");
  assert.equal(decisions.length, 5);
  assert.equal(decisions[0].includes("Secured this chapter"), false);
  assert.equal(securedDecisionLine(decisions[1]), `${SECURED_DECISION_PREFIX}Earned A`);
  assert.equal(securedDecisionLine(decisions[4]), `${SECURED_DECISION_PREFIX}Earned D; Earned C; Earned B`);

  const allStored = JSON.stringify([...host.documents.records.values()].map((record) => record.data));
  assert.equal(allStored.includes("Secured this chapter"), false, "no durable secured state");

  const regenerated = await commitRegenerate(
    host,
    campaignId,
    "req-earned-instant-regen",
    missTurn.id,
    missTurn.requestId,
  );
  const regeneratedPrompt = narratorPromptTexts(host).at(-1);
  assert.equal(securedLine(regeneratedPrompt), securedLine(missPrompt));
  const regeneratedTurn = host.documents.peek(regenerated.turnId).data;
  assert.deepEqual(Object.keys(regeneratedTurn).sort(), Object.keys(missTurn).sort());
  assert.deepEqual(regeneratedTurn.roll, missTurn.roll);
  assert.equal(
    JSON.stringify([...host.documents.records.values()].map((record) => record.data)).includes(
      "Secured this chapter",
    ),
    false,
    "regeneration stores no secured state",
  );
});

test("stored paused Roll successes render Secured lines on offer and Roll turns and exclude the offering check", async (t) => {
  const seed = "00000000000000000000000000000002";
  const stakes = ["Paused A", "Paused B", "Paused current"];
  const { chat } = makeChat({
    decision: stakes.map((stake) =>
      decisionCheckReply({ tier: "risky", stake, onMiss: "The attempt fails." }),
    ),
  });
  const host = await createHost(
    t,
    { "conn-1": { chat } },
    { randomSeed: () => seed, randomUUID: fixedUuidSequence() },
  );
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opening = await openCampaign(host, campaignId);
  let head = opening;
  const rolls = [];
  for (let index = 0; index < stakes.length; index += 1) {
    const offerAct = await commitAct(host, campaignId, `req-earned-paused-${index + 1}`, head.requestId, {
      kind: "do",
      text: `Attempt stake ${index + 1}.`,
    });
    const offeringTurn = host.documents.peek(offerAct.turnId).data;
    const pending = offeringTurn.stateAfter.pendingCheck;
    assert.ok(pending);
    const roll = await commitRoll(
      host,
      campaignId,
      `req-earned-paused-roll-${index + 1}`,
      offerAct.requestId,
      pending.id,
    );
    const rollTurn = host.documents.peek(roll.turnId).data;
    rolls.push(rollTurn);
    head = roll;
  }
  for (const turn of rolls.slice(0, 2)) {
    assert.ok(turn.roll && ["success", "critical_success"].includes(turn.roll.band));
  }
  assert.ok(rolls[2].roll && ["miss", "critical_miss"].includes(rolls[2].roll.band));
  assert.equal(rolls[0].response.check?.stake, "Paused A");

  const prompts = narratorPromptTexts(host);
  assert.equal(prompts.length, 7);
  const offerPrompts = prompts.filter((prompt) => prompt.includes("ROLL NEEDED:"));
  assert.equal(offerPrompts.length, 3);
  assert.equal(prompts[0].includes("Secured this chapter"), false, "opening");
  assert.equal(prompts[1].includes("Secured this chapter"), false, "first offer has no secured stake");
  assert.equal(prompts[2].includes("Secured this chapter"), false, "first Roll has no secured stake");
  assert.equal(securedLine(prompts[3]), `${SECURED_NARRATOR_PREFIX}Paused A`);
  assert.equal(securedLine(prompts[4]), `${SECURED_NARRATOR_PREFIX}Paused A`);
  assert.equal(securedLine(prompts[5]), `${SECURED_NARRATOR_PREFIX}Paused B; Paused A`);
  const missPrompt = prompts[6];
  assert.equal(securedLine(missPrompt), `${SECURED_NARRATOR_PREFIX}Paused B; Paused A`);
  assert.equal(securedLine(missPrompt).includes("Paused current"), false, "offering check is excluded");
  assert.ok(missPrompt.includes("Stake: Paused current"));
  for (const prompt of prompts) {
    assert.equal(prompt.includes("Missed in this scene"), false);
  }
});

test("Secured lines stop at the chapter boundary and follow the current head path", async (t) => {
  const chapterSeed = "00000000000000000000000000000002";
  const chapterChat = makeChat({
    plan: [responseOk(defaultPlan())],
    decision: [
      decisionCheckReply({ tier: "easy", stake: "Chapter one earned", onMiss: "It fails." }),
      decisionReply(null),
      decisionReply(null),
      decisionCheckReply({ tier: "easy", stake: "Chapter two current", onMiss: "It fails." }),
    ],
    replan: [
      responseOk({
        threads: [
          {
            title: "Chapter two main",
            objective: "Follow the next clue.",
            lead: "A fresh clue",
            secret: "HIDDEN_NEXT_SECRET",
            turn: "HIDDEN_NEXT_TURN",
            conclusion: "HIDDEN_NEXT_CONCLUSION",
          },
        ],
        pressures: [],
      }),
    ],
    records: [
      openingRecordsReply(),
      recordsReply({ recap: "Chapter one keeps the win." }),
      recordsReply({ recap: "The main thread is resolved.", closedThreads: ["thread:1"] }),
      recordsReply({ recap: "The world answers." }),
      recordsReply({ recap: "Chapter two continues." }),
    ],
  });
  const chapterHost = await createHost(
    t,
    { "conn-1": { chat: chapterChat.chat } },
    { randomSeed: () => chapterSeed, randomUUID: fixedUuidSequence() },
  );
  const chapterCreated = await createCampaign(chapterHost);
  const chapterId = chapterCreated.campaign.id;
  const chapterOpening = await openCampaign(chapterHost, chapterId);
  await updateStoredTurn(chapterHost, chapterOpening.turnId, (turn) => {
    turn.stateAfter.plan.threads[0].stage = "finale";
  });
  const chapterOneWin = await commitAct(
    chapterHost,
    chapterId,
    "req-earned-chapter-one",
    chapterOpening.requestId,
    { kind: "do", text: "Keep the chapter one win." },
  );
  const chapterOneTurn = chapterHost.documents.peek(chapterOneWin.turnId).data;
  assert.ok(["success", "critical_success"].includes(chapterOneTurn.roll.band));
  const closing = await commitAct(chapterHost, chapterId, "req-earned-close", chapterOneWin.requestId, {
    kind: "do",
    text: "Resolve the main thread.",
  });
  assert.equal(chapterHost.documents.peek(closing.turnId).data.stateAfter.plan.pendingChapterEnd, "thread:1");
  const aftermath = await commitAct(chapterHost, chapterId, "req-earned-aftermath", closing.requestId, {
    kind: "do",
    text: "Answer the close.",
  });
  const aftermathTurn = chapterHost.documents.peek(aftermath.turnId).data;
  assert.equal(aftermathTurn.chapterEnd, 1);
  assert.equal(aftermathTurn.stateAfter.plan.chapter, 2);
  assert.deepEqual(aftermathTurn.direction, { kind: "aftermath" }, "aftermath still fires during the hold");
  const chapterTwoMiss = await commitAct(
    chapterHost,
    chapterId,
    "req-earned-chapter-two",
    aftermath.requestId,
    { kind: "do", text: "Try in chapter two." },
  );
  const chapterTwoTurn = chapterHost.documents.peek(chapterTwoMiss.turnId).data;
  assert.ok(["miss", "critical_miss"].includes(chapterTwoTurn.roll.band));
  const chapterPrompts = narratorPromptTexts(chapterHost);
  assert.equal(chapterPrompts[0].includes("Secured this chapter"), false);
  assert.equal(chapterPrompts[1].includes("Secured this chapter"), false);
  assert.equal(securedLine(chapterPrompts[2]), `${SECURED_NARRATOR_PREFIX}Chapter one earned`);
  assert.equal(securedLine(chapterPrompts[3]), `${SECURED_NARRATOR_PREFIX}Chapter one earned`);
  const chapterTwoPrompt = chapterPrompts.at(-1);
  assert.equal(chapterTwoPrompt.includes("Secured this chapter"), false);
  assert.ok(chapterTwoPrompt.includes("Stake: Chapter two current"));

  const branchSeed = "00000000000000000000000000000000";
  const branchChat = makeChat({
    decision: [
      decisionCheckReply({ tier: "easy", stake: "Shared win", onMiss: "It fails." }),
      decisionCheckReply({ tier: "easy", stake: "Abandoned win", onMiss: "It fails." }),
      decisionCheckReply({ tier: "easy", stake: "Live win", onMiss: "It fails." }),
      decisionCheckReply({ tier: "easy", stake: "Branch current", onMiss: "It fails." }),
    ],
  });
  const branchHost = await createHost(
    t,
    { "conn-1": { chat: branchChat.chat } },
    { randomSeed: () => branchSeed, randomUUID: fixedUuidSequence() },
  );
  const branchCreated = await createCampaign(branchHost);
  const branchId = branchCreated.campaign.id;
  const branchOpening = await openCampaign(branchHost, branchId);
  const shared = await commitAct(branchHost, branchId, "req-branch-shared", branchOpening.requestId, {
    kind: "do",
    text: "Win shared.",
  });
  const abandoned = await commitAct(branchHost, branchId, "req-branch-abandoned", shared.requestId, {
    kind: "do",
    text: "Win abandoned.",
  });
  const abandonedTurn = branchHost.documents.peek(abandoned.turnId).data;
  assert.ok(["success", "critical_success"].includes(abandonedTurn.roll.band));
  const regeneratedShared = await commitRegenerate(
    branchHost,
    branchId,
    "req-branch-regen",
    shared.turnId,
    abandoned.requestId,
  );
  const live = await commitAct(branchHost, branchId, "req-branch-live", regeneratedShared.requestId, {
    kind: "do",
    text: "Win live.",
  });
  const liveTurn = branchHost.documents.peek(live.turnId).data;
  assert.ok(["success", "critical_success"].includes(liveTurn.roll.band));
  const branchMiss = await commitAct(branchHost, branchId, "req-branch-miss", live.requestId, {
    kind: "do",
    text: "Try branch current.",
  });
  const branchMissTurn = branchHost.documents.peek(branchMiss.turnId).data;
  assert.ok(["miss", "critical_miss"].includes(branchMissTurn.roll.band));
  const branchPrompt = narratorPromptTexts(branchHost).at(-1);
  assert.equal(securedLine(branchPrompt), `${SECURED_NARRATOR_PREFIX}Live win; Shared win`);
  assert.equal(branchPrompt.includes("Abandoned win"), false, "alternate branch stake is excluded");
  assert.equal(branchHost.documents.peek(abandoned.turnId) !== null, true);
});

test("Missed lines and the cornered suffix apply in one scene and a success does not reset the window", async (t) => {
  const { chat } = makeChat({
    decision: [
      decisionCheckReply({ tier: "easy", stake: "First miss", onMiss: "It closes." }),
      decisionCheckReply({ tier: "easy", stake: "Middle win", onMiss: "It closes." }),
      decisionCheckReply({ tier: "easy", stake: "Second miss", onMiss: "It closes." }),
    ],
  });
  const host = await createHost(
    t,
    { "conn-1": { chat } },
    { randomSeed: () => seedFor("31"), randomUUID: fixedUuidSequence() },
  );
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opening = await openCampaign(host, campaignId);
  let head = opening;
  const acts = [];
  for (let index = 0; index < 3; index += 1) {
    const act = await commitAct(host, campaignId, `req-miss-window-${index + 1}`, head.requestId, {
      kind: "do",
      text: `Try stake ${index + 1}.`,
    });
    acts.push(host.documents.peek(act.turnId).data);
    head = act;
  }
  assert.equal(acts[0].roll.band, "miss");
  assert.ok(["success", "critical_success"].includes(acts[1].roll.band));
  assert.equal(acts[2].roll.band, "miss");

  const prompts = narratorPromptTexts(host);
  assert.equal(prompts.length, 4);
  assert.equal(prompts[0].includes("Missed in this scene"), false, "opening has no Missed line");
  assert.equal(prompts[1].includes("Missed in this scene"), false, "first miss has no earlier miss");
  assert.equal(prompts[1].includes(CORNERED_SUFFIX), false, "first miss is not cornered");
  assert.ok(prompts[1].includes("Stake: First miss"));
  assert.equal(missedLine(prompts[2]), `${MISSED_NARRATOR_PREFIX}First miss`);
  assert.equal(prompts[2].includes(CORNERED_SUFFIX), false, "a success is not cornered");
  assert.equal(
    missedLine(prompts[3]),
    `${MISSED_NARRATOR_PREFIX}First miss`,
    "a success does not reset the scene window",
  );
  assert.equal(prompts[3].split(CORNERED_SUFFIX).length - 1, 1, "the second miss is cornered");
  assert.ok(
    prompts[3].includes(`${outcomeDirection(acts[2].roll.band)}${CORNERED_SUFFIX}`),
    "cornered appends to the miss outcome direction",
  );
  assert.equal(prompts[3].includes("Second miss"), true, "the current stake is shown");

  const decisions = kindPromptTexts(host, "decision");
  assert.equal(decisions.length, 3);
  assert.equal(decisions[0].includes("Missed in this scene"), false);
  assert.ok(decisions[1].split("\n").includes(`${MISSED_DECISION_PREFIX}First miss`));
  assert.ok(
    decisions[2].split("\n").includes(`${MISSED_DECISION_PREFIX}First miss`),
    "decision window keeps the miss across a success",
  );

  const missTurn = acts[2];
  const regenerated = await commitRegenerate(
    host,
    campaignId,
    "req-miss-window-regen",
    head.turnId,
    head.requestId,
  );
  const regenPrompt = narratorPromptTexts(host).at(-1);
  assert.equal(missedLine(regenPrompt), missedLine(prompts[3]));
  assert.equal(regenPrompt.split(CORNERED_SUFFIX).length - 1, 1, "regeneration repeats the cornered suffix");
  const regeneratedTurn = host.documents.peek(regenerated.turnId).data;
  assert.deepEqual(Object.keys(regeneratedTurn).sort(), Object.keys(missTurn).sort());
  assert.equal(
    JSON.stringify([...host.documents.records.values()].map((record) => record.data)).includes(
      "Missed in this scene",
    ),
    false,
    "the Missed window is derived and stores no state",
  );
});

test("the Missed window resets on a new scene, a time change, and a chapter end", async (t) => {
  const runThree = async (records) => {
    const { chat } = makeChat({
      decision: ["Try one", "Try two", "Try three"].map((stake) =>
        decisionCheckReply({ tier: "easy", stake, onMiss: "It closes." }),
      ),
      records,
    });
    const host = await createHost(
      t,
      { "conn-1": { chat } },
      { randomSeed: () => seedFor("31"), randomUUID: fixedUuidSequence() },
    );
    const created = await createCampaign(host);
    const campaignId = created.campaign.id;
    const opening = await openCampaign(host, campaignId);
    let head = opening;
    const acts = [];
    for (let index = 0; index < 3; index += 1) {
      const act = await commitAct(host, campaignId, `req-reset-${index + 1}`, head.requestId, {
        kind: "do",
        text: `Try ${index + 1}.`,
      });
      acts.push(host.documents.peek(act.turnId).data);
      head = act;
    }
    return {
      acts,
      prompts: narratorPromptTexts(host),
      decisions: kindPromptTexts(host, "decision"),
    };
  };

  const newScene = await runThree([
    openingRecordsReply(),
    recordsReply({ recap: "One." }),
    recordsReply({
      recap: "Two.",
      scene: { location: "Courtyard", present: ["player"], newScene: true },
    }),
    recordsReply({ recap: "Three." }),
  ]);
  assert.equal(newScene.acts[0].roll.band, "miss");
  assert.equal(newScene.acts[1].operations.scene?.newScene, true);
  assert.equal(newScene.acts[2].roll.band, "miss");
  assert.equal(missedLine(newScene.prompts[2]), `${MISSED_NARRATOR_PREFIX}Try one`);
  assert.equal(newScene.prompts[3].includes("Missed in this scene"), false, "newScene resets the window");
  assert.equal(newScene.prompts[3].includes(CORNERED_SUFFIX), false, "newScene clears cornered");
  assert.equal(newScene.decisions[2].includes("Missed in this scene"), false);

  const timeChange = await runThree([
    openingRecordsReply(),
    recordsReply({ recap: "One." }),
    recordsReply({
      recap: "Two.",
      scene: { location: "River dock", time: { part: "evening" } },
    }),
    recordsReply({ recap: "Three." }),
  ]);
  assert.equal(timeChange.acts[2].roll.band, "miss");
  assert.equal(timeChange.acts[1].stateAfter.time.part, "evening");
  assert.equal(missedLine(timeChange.prompts[2]), `${MISSED_NARRATOR_PREFIX}Try one`);
  assert.equal(
    timeChange.prompts[3].includes("Missed in this scene"),
    false,
    "a time change resets the window",
  );
  assert.equal(timeChange.prompts[3].includes(CORNERED_SUFFIX), false, "a time change clears cornered");
  assert.equal(timeChange.decisions[2].includes("Missed in this scene"), false);

  const chapterChat = makeChat({
    plan: [responseOk(defaultPlan())],
    decision: [
      decisionCheckReply({ tier: "easy", stake: "Chapter one try", onMiss: "It closes." }),
      decisionReply(null),
      decisionReply(null),
      decisionCheckReply({ tier: "easy", stake: "Chapter two try", onMiss: "It closes." }),
    ],
    replan: [
      responseOk({
        threads: [
          {
            title: "Chapter two main",
            objective: "Follow the next clue.",
            lead: "A fresh clue",
            secret: "HIDDEN_NEXT_SECRET",
            turn: "HIDDEN_NEXT_TURN",
            conclusion: "HIDDEN_NEXT_CONCLUSION",
          },
        ],
        pressures: [],
      }),
    ],
    records: [
      openingRecordsReply(),
      recordsReply({ recap: "One." }),
      recordsReply({ recap: "Two.", closedThreads: ["thread:1"] }),
      recordsReply({ recap: "Three." }),
      recordsReply({ recap: "Four." }),
    ],
  });
  const chapterHost = await createHost(
    t,
    { "conn-1": { chat: chapterChat.chat } },
    { randomSeed: () => seedFor("d"), randomUUID: fixedUuidSequence() },
  );
  const chapterCreated = await createCampaign(chapterHost);
  const chapterId = chapterCreated.campaign.id;
  const chapterOpening = await openCampaign(chapterHost, chapterId);
  const first = await commitAct(chapterHost, chapterId, "req-miss-chapter-1", chapterOpening.requestId, {
    kind: "do",
    text: "Try in chapter one.",
  });
  const firstTurn = chapterHost.documents.peek(first.turnId).data;
  assert.equal(firstTurn.roll.band, "miss");
  await updateStoredTurn(chapterHost, first.turnId, (turn) => {
    turn.stateAfter.plan.threads[0].stage = "finale";
  });
  const closing = await commitAct(chapterHost, chapterId, "req-miss-chapter-close", first.requestId, {
    kind: "do",
    text: "Resolve the main thread.",
  });
  const aftermath = await commitAct(chapterHost, chapterId, "req-miss-chapter-aftermath", closing.requestId, {
    kind: "do",
    text: "Answer the close.",
  });
  const aftermathTurn = chapterHost.documents.peek(aftermath.turnId).data;
  assert.equal(aftermathTurn.chapterEnd, 1);
  const second = await commitAct(chapterHost, chapterId, "req-miss-chapter-2", aftermath.requestId, {
    kind: "do",
    text: "Try in chapter two.",
  });
  const secondTurn = chapterHost.documents.peek(second.turnId).data;
  assert.equal(secondTurn.roll.band, "miss");
  assert.equal(secondTurn.stateAfter.plan.chapter, 2);
  const chapterPrompts = narratorPromptTexts(chapterHost);
  assert.equal(missedLine(chapterPrompts[2]), `${MISSED_NARRATOR_PREFIX}Chapter one try`);
  assert.equal(missedLine(chapterPrompts[3]), `${MISSED_NARRATOR_PREFIX}Chapter one try`);
  const chapterTwoPrompt = chapterPrompts[4];
  assert.equal(chapterTwoPrompt.includes("Missed in this scene"), false, "chapter end resets the window");
  assert.equal(chapterTwoPrompt.includes(CORNERED_SUFFIX), false, "chapter end clears cornered");
  const chapterDecisions = kindPromptTexts(chapterHost, "decision");
  assert.equal(chapterDecisions[3].includes("Missed in this scene"), false);
});

test("cornered applies on the Roll path and after a success in one scene", async (t) => {
  const { chat } = makeChat({
    decision: ["Roll one", "Roll two", "Roll three"].map((stake) =>
      decisionCheckReply({ tier: "risky", stake, onMiss: "It closes." }),
    ),
  });
  const host = await createHost(
    t,
    { "conn-1": { chat } },
    { randomSeed: () => seedFor("5"), randomUUID: fixedUuidSequence() },
  );
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opening = await openCampaign(host, campaignId);
  let head = opening;
  const rolls = [];
  for (let index = 0; index < 3; index += 1) {
    const offer = await commitAct(host, campaignId, `req-roll-window-offer-${index + 1}`, head.requestId, {
      kind: "do",
      text: `Attempt ${index + 1}.`,
    });
    const offeringTurn = host.documents.peek(offer.turnId).data;
    const pending = offeringTurn.stateAfter.pendingCheck;
    assert.ok(pending);
    const roll = await commitRoll(
      host,
      campaignId,
      `req-roll-window-roll-${index + 1}`,
      offer.requestId,
      pending.id,
    );
    rolls.push(host.documents.peek(roll.turnId).data);
    head = roll;
  }
  assert.equal(rolls[0].roll.band, "miss");
  assert.ok(["success", "critical_success"].includes(rolls[1].roll.band));
  assert.equal(rolls[2].roll.band, "miss");
  assert.equal(rolls[0].response.check?.stake, "Roll one");
  assert.equal(rolls[1].response.check?.stake, "Roll two");

  const prompts = narratorPromptTexts(host);
  assert.equal(prompts.length, 7);
  assert.equal(prompts[2].includes("Missed in this scene"), false, "first Roll miss is not cornered");
  assert.equal(prompts[2].includes(CORNERED_SUFFIX), false);
  assert.equal(missedLine(prompts[3]), `${MISSED_NARRATOR_PREFIX}Roll one`);
  assert.equal(prompts[3].includes(CORNERED_SUFFIX), false);
  assert.equal(missedLine(prompts[4]), `${MISSED_NARRATOR_PREFIX}Roll one`);
  assert.equal(prompts[4].includes(CORNERED_SUFFIX), false, "a Roll success is not cornered");
  assert.equal(missedLine(prompts[5]), `${MISSED_NARRATOR_PREFIX}Roll one`);
  assert.equal(missedLine(prompts[6]), `${MISSED_NARRATOR_PREFIX}Roll one`);
  assert.equal(prompts[6].includes("Roll three"), true, "the current stake is shown");
  assert.equal(prompts[6].split(CORNERED_SUFFIX).length - 1, 1, "second Roll miss is cornered");
  assert.ok(prompts[6].includes(`${outcomeDirection(rolls[2].roll.band)}${CORNERED_SUFFIX}`));
  const decisions = kindPromptTexts(host, "decision");
  assert.equal(decisions[0].includes("Missed in this scene"), false);
  assert.ok(decisions[1].split("\n").includes(`${MISSED_DECISION_PREFIX}Roll one`));
  assert.ok(decisions[2].split("\n").includes(`${MISSED_DECISION_PREFIX}Roll one`));

  await commitRegenerate(host, campaignId, "req-roll-window-regen", rolls[2].id, rolls[2].requestId);
  const regenPrompt = narratorPromptTexts(host).at(-1);
  assert.equal(missedLine(regenPrompt), `${MISSED_NARRATOR_PREFIX}Roll one`);
  assert.equal(regenPrompt.split(CORNERED_SUFFIX).length - 1, 1);
});

test("hold after an instant success skips push and move selection until the next unheld act", async (t) => {
  const { chat } = makeChat({
    plan: [responseOk(withPlanPressure(defaultPlan()))],
    decision: [
      decisionReply(null),
      decisionReply(null),
      decisionReply(null),
      decisionReply(null),
      decisionCheckReply({ tier: "easy", stake: "Win it", onMiss: "It closes." }),
      decisionReply(null),
      decisionReply(null),
    ],
  });
  const host = await createHost(
    t,
    { "conn-1": { chat } },
    { randomSeed: () => seedFor("a"), randomUUID: fixedUuidSequence() },
  );
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opening = await openCampaign(host, campaignId);
  let head = opening;
  const turns = [];
  for (let index = 0; index < 7; index += 1) {
    const act = await commitAct(host, campaignId, `req-hold-act-${index + 1}`, head.requestId, {
      kind: "do",
      text: `Act ${index + 1}.`,
    });
    turns.push(host.documents.peek(act.turnId).data);
    head = act;
  }
  assert.deepEqual(turns[2].push, { threadId: "thread:1" });
  assert.equal(turns[3].move, null, "an ancestor push skips move selection");
  assert.equal(turns[3].stateAfter.pendingMove, null);
  assert.ok(["success", "critical_success"].includes(turns[4].roll.band));
  assert.equal(turns[4].move, null, "the instant-success act selects no move");
  assert.equal(turns[4].stateAfter.pendingMove, null);
  assert.equal(turns[5].move, null, "the next act holds the move");
  assert.equal(turns[5].push, null, "the next act holds the push");
  assert.equal(turns[5].direction, null);
  assert.equal(turns[5].stateAfter.pendingMove, null);
  assert.notEqual(turns[6].move, null, "the next unheld act selects a move");
  const prompts = narratorPromptTexts(host);
  assert.equal(prompts.length, 8);
  assert.equal(prompts[5].includes("Optional complication"), false);
  assert.equal(prompts[6].includes("Optional complication"), false);
  assert.ok(
    prompts[7].includes(`Optional complication (use it only if the scene has room): ${turns[6].move.text}`),
    "the prompt and the stored move agree",
  );
});

test("a pending move is carried across an instant-success act and delivered on the next unheld act", async (t) => {
  const { chat } = makeChat({
    plan: [responseOk(withPlanPressure(defaultPlan()))],
    decision: [
      decisionReply(null),
      decisionReply(null),
      decisionReply(null),
      decisionReply(null),
      decisionCheckReply({ tier: "easy", stake: "Win it", onMiss: "It closes." }),
      decisionReply(null),
      decisionReply(null),
    ],
    records: [
      openingRecordsReply(),
      recordsReply({ recap: "One.", advanced: ["thread:1"] }),
      recordsReply({ recap: "Two." }),
      recordsReply({ recap: "Three." }),
      recordsReply({ recap: "Four." }),
      recordsReply({ recap: "Five." }),
      recordsReply({ recap: "Six." }),
      recordsReply({ recap: "Seven." }),
    ],
  });
  const host = await createHost(
    t,
    { "conn-1": { chat } },
    { randomSeed: () => seedFor("a"), randomUUID: fixedUuidSequence() },
  );
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opening = await openCampaign(host, campaignId);
  let head = opening;
  const turns = [];
  for (let index = 0; index < 7; index += 1) {
    const act = await commitAct(host, campaignId, `req-carry-act-${index + 1}`, head.requestId, {
      kind: "do",
      text: `Act ${index + 1}.`,
    });
    turns.push(host.documents.peek(act.turnId).data);
    head = act;
  }
  const carrying = turns[3].stateAfter.pendingMove;
  assert.notEqual(turns[3].move, null, "act 4 selects a move");
  assert.notEqual(carrying, null);
  assert.equal(carrying.deliveries, 1);
  assert.ok(["success", "critical_success"].includes(turns[4].roll.band));
  assert.equal(turns[4].move, null, "the instant-success act delivers no move");
  assert.deepEqual(turns[4].stateAfter.pendingMove, carrying, "the pending move is carried");
  assert.equal(turns[5].move, null, "the next held act delivers no move");
  assert.deepEqual(turns[5].stateAfter.pendingMove, carrying, "the pending move is still carried");
  assert.equal(turns[6].move.outcome, "offscreen", "the next unheld act delivers the pending move");
  assert.equal(turns[6].move.delivery, 2);
  assert.equal(turns[6].stateAfter.pendingMove, null);
  assert.equal(turns[6].stateAfter.pressures[0].clock.filled, 1);
  const prompts = narratorPromptTexts(host);
  assert.ok(
    prompts[4].includes(`Optional complication (use it only if the scene has room): ${turns[3].move.text}`),
  );
  assert.equal(
    prompts[5].includes("Optional complication"),
    false,
    "the instant-success prompt carries no move",
  );
  assert.equal(prompts[6].includes("Optional complication"), false);
  assert.ok(
    prompts[7].includes(`Optional complication (use it only if the scene has room): ${turns[6].move.text}`),
    "the prompt and the stored move agree",
  );

  const callsBefore = host.models.calls.chatComplete;
  const replay = await host.invoke("POST", `/campaigns/${campaignId}/turns`, {
    requestId: "req-carry-act-7",
    expectedHeadRequestId: "req-carry-act-6",
    action: { kind: "do", text: "Act 7." },
  });
  assert.equal(replay.status, 200, JSON.stringify(replay.body));
  assert.equal(replay.body.status, "committed");
  assert.equal(host.models.calls.chatComplete, callsBefore);

  const regenerated = await commitRegenerate(
    host,
    campaignId,
    "req-carry-regen",
    turns[4].id,
    head.requestId,
  );
  const regeneratedTurn = host.documents.peek(regenerated.turnId).data;
  assert.equal(regeneratedTurn.move, null, "the regenerated held act keeps a null move");
  assert.deepEqual(
    regeneratedTurn.stateAfter.pendingMove,
    carrying,
    "the regenerated held act keeps the parent pending move",
  );
  assert.deepEqual(regeneratedTurn.roll, turns[4].roll);
  assert.equal(narratorPromptTexts(host).at(-1).includes("Optional complication"), false);
});

test("hold after a resolved quest skips push on the next act", async (t) => {
  const { chat } = makeChat({
    plan: [responseOk(defaultPlan())],
    decision: [decisionReply(null), decisionReply(null), decisionReply(null), decisionReply(null)],
    records: [
      openingRecordsReply(),
      recordsReply({
        recap: "Accept.",
        quests: [{ op: "update", id: "quest:1", changes: { status: "active" } }],
      }),
      recordsReply({
        recap: "Done.",
        quests: [{ op: "update", id: "quest:1", changes: { status: "resolved" } }],
      }),
      recordsReply({ recap: "Next." }),
      recordsReply({ recap: "Later." }),
    ],
  });
  const host = await createHost(t, { "conn-1": { chat } });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opening = await openCampaign(host, campaignId);
  let head = opening;
  const turns = [];
  for (let index = 0; index < 4; index += 1) {
    const act = await commitAct(host, campaignId, `req-quest-hold-${index + 1}`, head.requestId, {
      kind: "do",
      text: `Step ${index + 1}.`,
    });
    turns.push(host.documents.peek(act.turnId).data);
    head = act;
  }
  assert.equal(turns[0].roll, null);
  assert.equal(
    turns[1].operations.quests.some((entry) => entry.op === "update" && entry.changes.status === "resolved"),
    true,
  );
  assert.equal(turns[1].roll, null, "the quest resolved without a roll");
  assert.equal(turns[2].push, null, "the act after the resolved quest holds push");
  assert.equal(turns[2].direction, null);
  assert.equal(turns[2].move, null);
  assert.deepEqual(turns[3].push, { threadId: "thread:1" });
});

test("a pressure trigger fires during the hold after an instant success", async (t) => {
  const { chat } = makeChat({
    plan: [responseOk(withPlanPressure(defaultPlan()))],
    decision: [
      decisionCheckReply({ tier: "easy", stake: "Win it", onMiss: "It closes." }),
      decisionReply(null),
    ],
  });
  const host = await createHost(
    t,
    { "conn-1": { chat } },
    { randomSeed: () => seedFor("a"), randomUUID: fixedUuidSequence() },
  );
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opening = await openCampaign(host, campaignId);
  const first = await commitAct(host, campaignId, "req-trigger-hold-1", opening.requestId, {
    kind: "do",
    text: "Win the stake.",
  });
  const firstTurn = host.documents.peek(first.turnId).data;
  assert.ok(["success", "critical_success"].includes(firstTurn.roll.band));
  await updateStoredTurn(host, first.turnId, (turn) => {
    const pressure = turn.stateAfter.pressures[0];
    pressure.status = "triggered";
    pressure.clock = { segments: 4, filled: 4 };
    pressure.triggerShown = false;
  });
  const next = await commitAct(host, campaignId, "req-trigger-hold-2", first.requestId, {
    kind: "do",
    text: "Keep going.",
  });
  const nextTurn = host.documents.peek(next.turnId).data;
  assert.deepEqual(nextTurn.direction, { kind: "pressure_trigger", pressureId: "pressure:1" });
  assert.equal(nextTurn.move, null, "the hold still selects no move");
  assert.equal(nextTurn.stateAfter.pendingMove, null);
  assert.equal(nextTurn.stateAfter.pressures[0].triggerShown, true);
  const prompt = narratorPromptTexts(host).at(-1);
  assert.ok(prompt.includes("DIRECTION (pressure pressure:1"));
  assert.ok(prompt.includes("The lower district floods."));
});

test("opening thread progress never holds act 1", async (t) => {
  const { chat } = makeChat({
    plan: [responseOk(withPlanPressure(defaultPlan()))],
    decision: [decisionReply(null)],
    records: [openingRecordsReply({ advanced: ["thread:1"] }), recordsReply({ recap: "One." })],
  });
  const host = await createHost(
    t,
    { "conn-1": { chat } },
    { randomSeed: () => seedFor("0"), randomUUID: fixedUuidSequence() },
  );
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opening = await openCampaign(host, campaignId);
  const openingTurn = host.documents.peek(opening.turnId).data;
  assert.equal(openingTurn.operations.threads.advanced.includes("thread:1"), true);
  await updateStoredTurn(host, opening.turnId, (turn) => {
    turn.stateAfter.pressures[0].nudgedStoryPoint = 1;
  });
  const act = await commitAct(host, campaignId, "req-opening-hold-1", opening.requestId, {
    kind: "do",
    text: "Act one.",
  });
  const actTurn = host.documents.peek(act.turnId).data;
  assert.notEqual(actTurn.move, null, "act 1 is not held by opening thread progress");
  assert.ok(["deferred", "missing", "shown"].includes(actTurn.move.outcome));
});

test("thread progress holds the next act move", async (t) => {
  const { chat } = makeChat({
    plan: [responseOk(withPlanPressure(defaultPlan()))],
    decision: [decisionReply(null), decisionReply(null)],
    records: [
      openingRecordsReply(),
      recordsReply({ recap: "One.", advanced: ["thread:1"] }),
      recordsReply({ recap: "Two." }),
    ],
  });
  const host = await createHost(
    t,
    { "conn-1": { chat } },
    { randomSeed: () => seedFor("0"), randomUUID: fixedUuidSequence() },
  );
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opening = await openCampaign(host, campaignId);
  const first = await commitAct(host, campaignId, "req-thread-hold-1", opening.requestId, {
    kind: "do",
    text: "Advance the thread.",
  });
  const firstTurn = host.documents.peek(first.turnId).data;
  assert.equal(firstTurn.operations.threads.advanced.includes("thread:1"), true);
  await updateStoredTurn(host, first.turnId, (turn) => {
    turn.stateAfter.pressures[0].nudgedStoryPoint = 2;
  });
  const second = await commitAct(host, campaignId, "req-thread-hold-2", first.requestId, {
    kind: "do",
    text: "Next act.",
  });
  const secondTurn = host.documents.peek(second.turnId).data;
  assert.equal(secondTurn.move, null, "thread progress holds move selection");
  assert.equal(secondTurn.stateAfter.pendingMove, null);
  assert.equal(narratorPromptTexts(host).at(-1).includes("Optional complication"), false);
});

test("hold after a player main-thread close skips the aftermath act move", async (t) => {
  const { chat } = makeChat({
    plan: [responseOk(withPlanPressure(defaultPlan()))],
    decision: [decisionReply(null), decisionReply(null)],
    records: [
      openingRecordsReply(),
      recordsReply({ recap: "Close main.", closedThreads: ["thread:1"] }),
      recordsReply({ recap: "Aftermath." }),
    ],
  });
  const host = await createHost(
    t,
    { "conn-1": { chat } },
    { randomSeed: () => seedFor("0"), randomUUID: fixedUuidSequence() },
  );
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opening = await openCampaign(host, campaignId);
  await updateStoredTurn(host, opening.turnId, (turn) => {
    turn.stateAfter.plan.threads[0].stage = "finale";
  });
  const closing = await commitAct(host, campaignId, "req-close-hold-1", opening.requestId, {
    kind: "do",
    text: "Close the main thread.",
  });
  const closingTurn = host.documents.peek(closing.turnId).data;
  assert.equal(closingTurn.stateAfter.plan.pendingChapterEnd, "thread:1");
  assert.equal(closingTurn.move, null);
  await updateStoredTurn(host, closing.turnId, (turn) => {
    turn.stateAfter.pressures[0].nudgedStoryPoint = 2;
  });
  const aftermath = await commitAct(host, campaignId, "req-close-hold-2", closing.requestId, {
    kind: "do",
    text: "Aftermath.",
  });
  const aftermathTurn = host.documents.peek(aftermath.turnId).data;
  assert.deepEqual(aftermathTurn.direction, { kind: "aftermath" });
  assert.equal(aftermathTurn.chapterEnd, 1);
  assert.equal(aftermathTurn.move, null, "the hold after a player close selects no move");
  assert.equal(aftermathTurn.stateAfter.pendingMove, null);
  assert.equal(narratorPromptTexts(host).at(-1).includes("Optional complication"), false);
});

test("no hold after a world_resolves close", async (t) => {
  const { chat } = makeChat({
    plan: [responseOk(withPlanPressure(defaultPlan()))],
    decision: [decisionReply(null), decisionReply(null), decisionReply(null)],
    replan: [
      responseOk({
        threads: [
          {
            title: "Chapter two main",
            objective: "Follow the next clue.",
            lead: "A fresh clue",
            secret: "HIDDEN_NEXT_SECRET",
            turn: "HIDDEN_NEXT_TURN",
            conclusion: "HIDDEN_NEXT_CONCLUSION",
          },
        ],
        pressures: [],
      }),
    ],
    records: [
      openingRecordsReply(),
      recordsReply({ recap: "One." }),
      recordsReply({ recap: "World resolves." }),
      recordsReply({ recap: "New chapter." }),
    ],
  });
  const host = await createHost(
    t,
    { "conn-1": { chat } },
    { randomSeed: () => seedFor("0"), randomUUID: fixedUuidSequence() },
  );
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opening = await openCampaign(host, campaignId);
  const first = await commitAct(host, campaignId, "req-world-hold-0", opening.requestId, {
    kind: "do",
    text: "First act.",
  });
  await updateStoredTurn(host, first.turnId, (turn) => {
    turn.stateAfter.plan.threads[0].stage = "finale";
    turn.stateAfter.plan.threads[0].conclusionDeliveredAct = 1;
    turn.stateAfter.plan.closingDirectionAct = 1;
    turn.stateAfter.plan.finaleIdleActs = 4;
  });
  const resolved = await commitAct(host, campaignId, "req-world-hold-1", first.requestId, {
    kind: "do",
    text: "Resolve without the player.",
  });
  const resolvedTurn = host.documents.peek(resolved.turnId).data;
  assert.deepEqual(resolvedTurn.direction, { kind: "world_resolves", threadId: "thread:1" });
  assert.equal(resolvedTurn.chapterEnd, 1);
  assert.equal(resolvedTurn.stateAfter.plan.pendingChapterEnd, null);
  await updateStoredTurn(host, resolved.turnId, (turn) => {
    const pressure = turn.stateAfter.pressures[0];
    pressure.status = "active";
    pressure.clock = { segments: 4, filled: 0 };
    pressure.recordsDormantAct = null;
    pressure.nudgedStoryPoint = 3;
  });
  const next = await commitAct(host, campaignId, "req-world-hold-2", resolved.requestId, {
    kind: "do",
    text: "Begin the next chapter.",
  });
  const nextTurn = host.documents.peek(next.turnId).data;
  assert.notEqual(nextTurn.move, null, "a world_resolves close does not hold the next act");
  assert.equal(narratorPromptTexts(host).at(-1).includes("Optional complication"), true);
});

test("a scene correction that changes time resets the Missed window", async (t) => {
  const { chat } = makeChat({
    decision: [
      decisionCheckReply({ tier: "easy", stake: "Try first", onMiss: "It closes." }),
      decisionReply(null),
    ],
    records: [openingRecordsReply(), recordsReply({ recap: "One." }), recordsReply({ recap: "Two." })],
  });
  const host = await createHost(
    t,
    { "conn-1": { chat } },
    { randomSeed: () => seedFor("31"), randomUUID: fixedUuidSequence() },
  );
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opening = await openCampaign(host, campaignId);
  const first = await commitAct(host, campaignId, "req-corr-time-1", opening.requestId, {
    kind: "do",
    text: "Try first.",
  });
  const firstTurn = host.documents.peek(first.turnId).data;
  assert.equal(firstTurn.roll.band, "miss");
  const correction = await commitCorrection(host, campaignId, "req-corr-time", first.requestId, [
    { kind: "scene", changes: { part: "evening" } },
  ]);
  const correctionTurn = host.documents.peek(correction.turnId).data;
  assert.equal(correctionTurn.kind, "correction");
  assert.equal(correctionTurn.stateAfter.time.part, "evening");
  await commitAct(host, campaignId, "req-corr-time-2", "req-corr-time", {
    kind: "do",
    text: "After the time correction.",
  });
  const prompts = narratorPromptTexts(host);
  assert.equal(prompts[2].includes("Missed in this scene"), false, "the time correction resets the window");
  assert.equal(prompts[2].includes(CORNERED_SUFFIX), false);
  const decisions = kindPromptTexts(host, "decision");
  assert.equal(decisions[1].includes("Missed in this scene"), false);
});

test("the hold skips back over a correction to the story Turn", async (t) => {
  const { chat } = makeChat({
    plan: [responseOk(withPlanPressure(defaultPlan()))],
    decision: [
      decisionCheckReply({ tier: "easy", stake: "Win it", onMiss: "It closes." }),
      decisionReply(null),
    ],
    records: [openingRecordsReply(), recordsReply({ recap: "One." }), recordsReply({ recap: "Two." })],
  });
  const host = await createHost(
    t,
    { "conn-1": { chat } },
    { randomSeed: () => seedFor("a"), randomUUID: fixedUuidSequence() },
  );
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opening = await openCampaign(host, campaignId);
  const win = await commitAct(host, campaignId, "req-hold-corr-1", opening.requestId, {
    kind: "do",
    text: "Win the stake.",
  });
  const winTurn = host.documents.peek(win.turnId).data;
  assert.ok(["success", "critical_success"].includes(winTurn.roll.band));
  await updateStoredTurn(host, win.turnId, (turn) => {
    turn.stateAfter.pressures[0].nudgedStoryPoint = 2;
  });
  const correction = await commitCorrection(host, campaignId, "req-hold-corr", win.requestId, [
    { kind: "scene", changes: { location: "Dock office" } },
  ]);
  const correctionTurn = host.documents.peek(correction.turnId).data;
  assert.equal(correctionTurn.kind, "correction");
  assert.equal(correctionTurn.stateAfter.pressures[0].nudgedStoryPoint, 2);
  const next = await commitAct(host, campaignId, "req-hold-corr-2", "req-hold-corr", {
    kind: "do",
    text: "Next act.",
  });
  const nextTurn = host.documents.peek(next.turnId).data;
  assert.equal(nextTurn.move, null, "the hold crosses the correction to the winning act");
  assert.equal(nextTurn.stateAfter.pendingMove, null);
  assert.equal(narratorPromptTexts(host).at(-1).includes("Optional complication"), false);
});

test("a Records-failed Turn inside the scene window still counts its miss", async (t) => {
  const { chat } = makeChat({
    decision: [
      decisionCheckReply({ tier: "easy", stake: "Try first", onMiss: "It closes." }),
      decisionReply(null),
    ],
    records: [
      openingRecordsReply(),
      { content: "not json", finishReason: "stop" },
      { content: "not json", finishReason: "stop" },
      recordsReply({ recap: "Two." }),
      recordsReply({ recap: "Two." }),
    ],
  });
  const host = await createHost(
    t,
    { "conn-1": { chat } },
    { randomSeed: () => seedFor("31"), randomUUID: fixedUuidSequence() },
  );
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opening = await openCampaign(host, campaignId);
  const failed = await commitAct(host, campaignId, "req-failed-window-1", opening.requestId, {
    kind: "do",
    text: "Try first.",
  });
  const failedTurn = host.documents.peek(failed.turnId).data;
  assert.equal(failedTurn.records.status, "failed");
  assert.equal(failedTurn.roll.band, "miss");
  assert.equal(failedTurn.response.check?.stake, "Try first");
  await commitAct(host, campaignId, "req-failed-window-2", failed.requestId, {
    kind: "do",
    text: "Next act.",
  });
  const prompts = narratorPromptTexts(host);
  assert.equal(missedLine(prompts[2]), `${MISSED_NARRATOR_PREFIX}Try first`);
  const decisions = kindPromptTexts(host, "decision");
  assert.ok(decisions[1].split("\n").includes(`${MISSED_DECISION_PREFIX}Try first`));
});

test("a chapter end during a hold drops the carried pending move with a notice", async (t) => {
  const { chat } = makeChat({
    plan: [responseOk(withPlanPressure(defaultPlan()))],
    decision: [decisionReply(null), decisionReply(null), decisionReply(null)],
    records: [
      openingRecordsReply(),
      recordsReply({ recap: "One.", advanced: ["thread:1"] }),
      recordsReply({ recap: "Two.", closedThreads: ["thread:1"] }),
      recordsReply({ recap: "Three." }),
    ],
  });
  const host = await createHost(
    t,
    { "conn-1": { chat } },
    { randomSeed: () => seedFor("0"), randomUUID: fixedUuidSequence() },
  );
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opening = await openCampaign(host, campaignId);
  await updateStoredTurn(host, opening.turnId, (turn) => {
    turn.stateAfter.plan.threads[0].stage = "finale";
    turn.stateAfter.pressures[0].nudgedStoryPoint = 1;
  });
  const first = await commitAct(host, campaignId, "req-hold-drop-1", opening.requestId, {
    kind: "do",
    text: "Advance and select a move.",
  });
  const firstTurn = host.documents.peek(first.turnId).data;
  assert.notEqual(firstTurn.stateAfter.pendingMove, null);
  const carrying = firstTurn.stateAfter.pendingMove;
  const closing = await commitAct(host, campaignId, "req-hold-drop-2", first.requestId, {
    kind: "do",
    text: "Close the main thread.",
  });
  const closingTurn = host.documents.peek(closing.turnId).data;
  assert.deepEqual(closingTurn.stateAfter.pendingMove, carrying, "the held act keeps the pending move");
  assert.equal(closingTurn.stateAfter.plan.pendingChapterEnd, "thread:1");
  const end = await commitAct(host, campaignId, "req-hold-drop-3", closing.requestId, {
    kind: "do",
    text: "Aftermath.",
  });
  const endTurn = host.documents.peek(end.turnId).data;
  assert.deepEqual(endTurn.direction, { kind: "aftermath" });
  assert.equal(endTurn.chapterEnd, 1);
  assert.equal(endTurn.move, null);
  assert.equal(endTurn.stateAfter.pendingMove, null);
  assert.ok(
    endTurn.notices.some((notice) => notice.code === "chapter_pending_move_dropped"),
    JSON.stringify(endTurn.notices),
  );
});

test("a due item fires on the next eligible act, shows its direction, and stamps its story point", async (t) => {
  const dueChat = makeChat({
    plan: [responseOk(defaultPlan())],
    decision: [decisionReply(null), decisionReply(null), decisionReply(null)],
    records: [
      openingRecordsReply({
        facts: [
          {
            op: "add",
            text: "Bring the lantern",
            kind: "promise",
            due: { days: 0, part: "morning" },
          },
        ],
      }),
      recordsReply({ recap: "The lantern is due." }),
      recordsReply({ recap: "The next act." }),
    ],
  });
  const dueHost = await createHost(
    t,
    { "conn-1": { chat: dueChat.chat } },
    {
      randomSeed: () => "00000000000000000000000000000005",
      randomUUID: fixedUuidSequence(),
    },
  );
  const dueCreated = await createCampaign(dueHost);
  const dueId = dueCreated.campaign.id;
  const dueOpening = await openCampaign(dueHost, dueId);
  const openedTurn = dueHost.documents.peek(dueOpening.turnId).data;
  const openedFact = openedTurn.stateAfter.facts.find((fact) => fact.text === "Bring the lantern");
  assert.deepEqual(openedFact.due, { day: 1, part: "morning" });
  assert.equal(openedFact.dueShownStoryPoint, null);

  const dueAct = await commitAct(dueHost, dueId, "req-due-act", dueOpening.requestId, {
    kind: "do",
    text: "Wait by the dock.",
  });
  const dueTurn = dueHost.documents.peek(dueAct.turnId).data;
  assert.deepEqual(dueTurn.direction, {
    kind: "due",
    recordKind: "fact",
    recordId: openedFact.id,
  });
  assert.equal(dueTurn.stateAfter.facts.find((fact) => fact.id === openedFact.id).dueShownStoryPoint, 2);
  const prompts = narratorPromptTexts(dueHost);
  assert.equal(prompts.length, 2);
  assert.ok(prompts[1].includes("Next due: Bring the lantern, day 1, morning"), prompts[1]);
  assert.ok(
    prompts[1].includes(
      "DIRECTION (due): Bring the lantern, due day 1, morning. Show it coming due now where the player character is: the person it involves arrives or sends word, or the passed time shows a visible effect. Do not decide the player character's actions.",
    ),
    prompts[1],
  );

  const afterAct = await commitAct(dueHost, dueId, "req-after-due", dueAct.requestId, {
    kind: "do",
    text: "Keep moving.",
  });
  const afterTurn = dueHost.documents.peek(afterAct.turnId).data;
  assert.equal(afterTurn.direction, null);
  const afterPrompts = narratorPromptTexts(dueHost);
  assert.equal(afterPrompts.length, 3);
  assert.equal(afterPrompts[2].includes("Next due:"), false);
});

test("the Narrator receives recent-present ids and shows knows after an NPC leaves the scene", async (t) => {
  const { chat } = makeChat({
    plan: [responseOk(defaultPlan())],
    narrator: [
      proseReply("Rain falls."),
      proseReply("You climb the stairs."),
      proseReply("The dock is quiet."),
    ],
    records: [
      openingRecordsReply({
        npcs: [
          {
            op: "create",
            ref: "new:npc:0",
            name: "Ferryman",
            knownToPlayer: true,
            role: "Guide",
            learned: "CHAPTER_TIER_KNOWS",
          },
        ],
      }),
      recordsReply({
        recap: "The ferryman leaves the dock.",
        scene: { location: "Upper stairs", present: [] },
      }),
      recordsReply({ recap: "The dock is quiet." }),
    ],
  });
  const host = await createHost(t, { "conn-1": { chat } });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opening = await openCampaign(host, campaignId);
  const firstAct = await commitAct(host, campaignId, "req-chapter-tier-1", opening.requestId, {
    kind: "do",
    text: "Leave the dock.",
  });
  await commitAct(host, campaignId, "req-chapter-tier-2", firstAct.requestId, {
    kind: "do",
    text: "Wait here.",
  });
  const narratorPrompts = narratorPromptTexts(host);
  assert.equal(narratorPrompts.length, 3);
  assert.equal(narratorPrompts[0].includes("CHAPTER_TIER_KNOWS"), false);
  assert.match(narratorPrompts[2], /Ferryman[^\n]*knows: CHAPTER_TIER_KNOWS/u);
  const recordsPrompts = kindPromptTexts(host, "records");
  assert.equal(recordsPrompts.at(-1).includes("CHAPTER_TIER_KNOWS"), false);
});

test("a scripted host flow runs a Story Plan after story end with the new_story direction and regenerates it without a Plan call", async (t) => {
  const plan = defaultPlan({ storyChapters: 2 });
  const planCalls = [];
  const replanCalls = [];
  const storyPlanRaw = {
    hook: "HIDDEN_STORY_TWO_HOOK",
    opening: "A bell rings across the water.",
    storyChapters: 3,
    threads: [
      {
        title: "Second story main",
        objective: "Follow the bell.",
        lead: "A bell tower",
        contact: "The ferryman",
        secret: "HIDDEN_STORY_TWO_SECRET",
        turn: "HIDDEN_STORY_TWO_TURN",
        conclusion: "HIDDEN_STORY_TWO_CONCLUSION",
      },
    ],
    pressures: [],
    dropped: [],
  };
  const records = autoFinaleRecords({
    normalRecap: "The ferryman looks up.",
    closeRecap: "The chapter ends.",
  });
  const narrator = (messages) => {
    const user = lastUser(messages);
    if (/^# Your job\n\nOPENING$/mu.test(user)) return proseReply("Rain falls on the river city.");
    if (user.includes("DIRECTION (new story):")) return proseReply("A new story begins.");
    return proseReply("The ferryman looks up.");
  };
  const { chat } = makeChat({
    plan: [
      responseOk(plan),
      (messages) => {
        planCalls.push(messages);
        return responseOk(storyPlanRaw);
      },
    ],
    replan: [
      (messages) => {
        replanCalls.push(messages);
        return responseOk({
          threads: [
            {
              title: "Chapter two main",
              objective: "Follow the storm.",
              lead: "A harbor bell",
              contact: "The ferryman",
              secret: "HIDDEN_CHAPTER_TWO_SECRET",
              turn: "HIDDEN_CHAPTER_TWO_TURN",
              conclusion: "HIDDEN_CHAPTER_TWO_CONCLUSION",
            },
          ],
          pressures: [],
        });
      },
    ],
    records: [records],
    narrator: [narrator],
    decision: [decisionReply(null)],
  });
  const host = await createHost(t, { "conn-1": { chat, maxContext: 20000, maxOutputTokens: 8192 } });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opening = await openCampaign(host, campaignId);

  const chapterOne = await commitUntilChapterEnd(host, campaignId, opening, "req-s1-c1", {
    actionText: "Finish chapter one.",
  });
  assert.equal(chapterOne.turn.chapterEnd, 1);
  assert.equal(chapterOne.turn.chapterCard.storyEnd, false);
  assert.equal(chapterOne.turn.stateAfter.plan.chapter, 2);
  assert.equal(chapterOne.turn.stateAfter.plan.mainVacant, true);
  assert.equal(storyEnded(chapterOne.turn.stateAfter.plan), false);

  const chapterTwoStart = await commitAct(host, campaignId, "req-s1-c2", chapterOne.act.requestId, {
    kind: "do",
    text: "Begin chapter two.",
  });
  const chapterTwoStartTurn = host.documents.peek(chapterTwoStart.turnId).data;
  assert.equal(replanCalls.length, 1);
  assert.equal(chapterTwoStartTurn.planCall.trigger, "chapter");
  assert.equal(chapterTwoStartTurn.chapterReplanCopy?.mode, "replan");

  const chapterTwo = await commitUntilChapterEnd(host, campaignId, chapterTwoStart, "req-s1-c2-end", {
    actionText: "Finish chapter two.",
  });
  assert.equal(chapterTwo.turn.chapterEnd, 2);
  assert.equal(chapterTwo.turn.chapterCard.storyChapter, 2);
  assert.equal(chapterTwo.turn.chapterCard.storyEnd, true);
  assert.equal(chapterTwo.turn.stateAfter.plan.chapter, 3);
  assert.equal(chapterTwo.turn.stateAfter.plan.mainVacant, true);
  assert.equal(storyEnded(chapterTwo.turn.stateAfter.plan), true);
  const endedView = await host.invoke("GET", `/campaigns/${campaignId}/turns/${chapterTwo.act.turnId}`);
  assert.equal(endedView.status, 200);
  assert.deepEqual(endedView.body.turn.stateAfter.story, {
    number: 1,
    chapter: 2,
    chapters: 2,
    ended: true,
  });
  assert.equal(planCalls.length, 0);

  const storyAct = await commitAct(host, campaignId, "req-story", chapterTwo.act.requestId, {
    kind: "do",
    text: "Begin a new story.",
  });
  const storyTurn = host.documents.peek(storyAct.turnId).data;
  assert.equal(planCalls.length, 1);
  const storyPromptText = planCalls[0].map((message) => message.content).join("\n");
  assert.match(storyPromptText, /Previous story hook:/);
  assert.match(storyPromptText, /Choices in that story:/);
  assert.equal(storyTurn.planCall.status, "replanned");
  assert.equal(storyTurn.planCall.trigger, "story");
  assert.equal(storyTurn.chapterReplanCopy?.mode, "story");
  assert.equal(storyTurn.stateAfter.plan.story, 2);
  assert.equal(storyTurn.stateAfter.plan.storyStartChapter, 3);
  assert.equal(storyTurn.stateAfter.plan.storyChapters, 3);
  assert.equal(storyTurn.stateAfter.plan.chapter, 3);
  assert.equal(storyTurn.stateAfter.plan.mainVacant, false);
  assert.equal(storyTurn.stateAfter.plan.threads[0].title, "Second story main");
  assert.equal(storyTurn.stateAfter.plan.threads[0].id, "thread:3");
  assert.deepEqual(storyTurn.direction, { kind: "new_story" });
  const storyView = await host.invoke("GET", `/campaigns/${campaignId}/turns/${storyAct.turnId}`);
  assert.equal(storyView.status, 200);
  assert.deepEqual(storyView.body.turn.stateAfter.story, {
    number: 2,
    chapter: 1,
    chapters: 3,
    ended: false,
  });
  assert.equal(JSON.stringify(storyView.body.turn).includes("HIDDEN_STORY_TWO"), false);
  const narratorCalls = narratorPromptTexts(host);
  assert.ok(
    narratorCalls.some(
      (text) => text.includes("DIRECTION (new story):") && text.includes("A bell rings across the water."),
    ),
  );
  const gmStory = await host.invoke("GET", `/campaigns/${campaignId}/turns/${storyAct.turnId}?gm=1`);
  assert.equal(gmStory.status, 200);
  assert.equal(gmStory.body.gm.plan.story, 2);
  assert.equal(gmStory.body.gm.chapterReplanCopy.mode, "story");

  const regenerated = await commitRegenerate(
    host,
    campaignId,
    "req-story-regen",
    storyTurn.id,
    storyTurn.requestId,
  );
  const regenTurn = host.documents.peek(regenerated.turnId).data;
  assert.equal(planCalls.length, 1, "regenerated Story Plan act makes no Plan call");
  assert.equal(regenTurn.planCall, null);
  assert.equal(regenTurn.chapterReplanCopy?.mode, "story");
  assert.deepEqual(regenTurn.stateAfter.plan, storyTurn.stateAfter.plan);
  assert.deepEqual(regenTurn.direction, { kind: "new_story" });
});

test("a Story Plan frees causeLog-only resolved pressure slots and survives a backup round trip", async (t) => {
  const plan = defaultPlan({ storyChapters: 2 });
  const planCalls = [];
  const storyPlanRaw = {
    hook: "HIDDEN_STORY_TWO_HOOK",
    opening: "A bell rings across the water.",
    storyChapters: 3,
    threads: [
      {
        title: "Second story main",
        objective: "Follow the bell.",
        lead: "A bell tower",
        contact: "The ferryman",
        secret: "HIDDEN_STORY_TWO_SECRET",
        turn: "HIDDEN_STORY_TWO_TURN",
        conclusion: "HIDDEN_STORY_TWO_CONCLUSION",
      },
    ],
    pressures: [
      {
        name: "NEW_STORY_PRESSURE",
        goal: "Flood the lower town.",
        sign: "The river rises.",
        consequence: "The lower town floods.",
        moves: ["Rain falls.", "The quay floods.", "The bridge closes.", "The lower town floods."],
      },
    ],
    dropped: [],
  };
  const records = autoFinaleRecords({
    normalRecap: "The ferryman looks up.",
    closeRecap: "The chapter ends.",
  });
  const narrator = (messages) => {
    const user = lastUser(messages);
    if (/^# Your job\n\nOPENING$/mu.test(user)) return proseReply("Rain falls on the river city.");
    if (user.includes("DIRECTION (new story):")) return proseReply("A new story begins.");
    return proseReply("The ferryman looks up.");
  };
  const { chat } = makeChat({
    plan: [
      responseOk(plan),
      (messages) => {
        planCalls.push(messages);
        return responseOk(storyPlanRaw);
      },
    ],
    replan: [
      () =>
        responseOk({
          threads: [
            {
              title: "Chapter two main",
              objective: "Follow the storm.",
              lead: "A harbor bell",
              contact: "The ferryman",
              secret: "HIDDEN_CHAPTER_TWO_SECRET",
              turn: "HIDDEN_CHAPTER_TWO_TURN",
              conclusion: "HIDDEN_CHAPTER_TWO_CONCLUSION",
            },
          ],
          pressures: [],
        }),
    ],
    records: [records],
    narrator: [narrator],
    decision: [decisionReply(null)],
  });
  const host = await createHost(t, { "conn-1": { chat, maxContext: 20000, maxOutputTokens: 8192 } });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opening = await openCampaign(host, campaignId);
  const chapterOne = await commitUntilChapterEnd(host, campaignId, opening, "req-slot-c1", {
    actionText: "Finish chapter one.",
  });
  const chapterTwoStart = await commitAct(host, campaignId, "req-slot-c2", chapterOne.act.requestId, {
    kind: "do",
    text: "Begin chapter two.",
  });
  const chapterTwo = await commitUntilChapterEnd(host, campaignId, chapterTwoStart, "req-slot-c2-end", {
    actionText: "Finish chapter two.",
  });
  assert.equal(chapterTwo.turn.chapterEnd, 2);
  assert.equal(storyEnded(chapterTwo.turn.stateAfter.plan), true);

  const headRecord = host.documents.peek(chapterTwo.act.turnId);
  const headData = structuredClone(headRecord.data);
  const headSnapshot = headData.stateAfter;
  const headStoryPoint = headSnapshot.storyPoint;
  const pressureRecord = (index, status) => ({
    id: `pressure:${index}`,
    name:
      index === 11
        ? "REMOVED_TIDE_PRESSURE"
        : index === 12
          ? "REMOVED_FOG_PRESSURE"
          : `Kept pressure ${index}`,
    goal: "Goal",
    sign: "Sign",
    consequence: "Consequence",
    status,
    clock: { segments: 4, filled: 1 },
    cadence: 4,
    lastMoveStoryPoint: headStoryPoint,
    nudgedStoryPoint: null,
    moves: ["One.", "Two.", "Three.", "Four."],
    triggerShown: false,
    recordsDormantAct: null,
  });
  headSnapshot.counters.pressure = 12;
  headSnapshot.pressures = Array.from({ length: 12 }, (_, index) =>
    pressureRecord(index + 1, index + 1 >= 11 ? "resolved" : "active"),
  );
  headSnapshot.causeLog = [1, 11, 12].map((index) => ({
    storyPoint: headStoryPoint,
    pressureId: `pressure:${index}`,
    ref: `move:${headStoryPoint}:pressure:${index}`,
    cause: "move_shown",
    filled: 1,
    segments: 4,
  }));
  const updatedHead = await host.documents.store.update({
    id: chapterTwo.act.turnId,
    packageId: "tavola",
    expectedRevision: headRecord.revision,
    name: headRecord.name,
    description: headRecord.description,
    data: headData,
    updatedAt: headRecord.updatedAt,
  });
  assert.notEqual(updatedHead, null);

  const storyAct = await commitAct(host, campaignId, "req-slot-story", chapterTwo.act.requestId, {
    kind: "do",
    text: "Begin a new story.",
  });
  assert.equal(planCalls.length, 1);
  const storyTurn = host.documents.peek(storyAct.turnId).data;
  assert.equal(storyTurn.planCall.status, "replanned");
  assert.equal(storyTurn.planCall.trigger, "story");
  assert.equal(storyTurn.chapterReplanCopy?.mode, "story");
  assert.equal(storyTurn.chapterReplanCopy?.pressureCreate?.id, "pressure:13");
  assert.equal(storyTurn.chapterReplanCopy?.pressureNotice, null);
  const storyState = storyTurn.stateAfter;
  assert.deepEqual(
    storyState.pressures.map((entry) => entry.id),
    [
      "pressure:1",
      "pressure:2",
      "pressure:3",
      "pressure:4",
      "pressure:5",
      "pressure:6",
      "pressure:7",
      "pressure:8",
      "pressure:9",
      "pressure:10",
      "pressure:13",
    ],
  );
  assert.equal(storyState.pressures.find((entry) => entry.id === "pressure:13")?.name, "NEW_STORY_PRESSURE");
  assert.equal(
    storyState.causeLog.some(
      (entry) => entry.pressureId === "pressure:11" || entry.pressureId === "pressure:12",
    ),
    false,
  );
  assert.deepEqual(
    storyState.causeLog.map((entry) => entry.pressureId),
    ["pressure:1"],
  );
  assert.equal(storyState.counters.pressure, 13);
  assert.equal(
    storyTurn.notices.some((notice) => notice.code === "chapter_pressure_limit"),
    false,
  );
  const narratorPrompt = narratorPromptTexts(host).at(-1);
  assert.equal(narratorPrompt.includes("REMOVED_TIDE_PRESSURE"), false);
  assert.equal(narratorPrompt.includes("REMOVED_FOG_PRESSURE"), false);
  assert.equal(narratorPrompt.includes("NEW_STORY_PRESSURE"), true);

  const exported = await host.invoke("GET", `/campaigns/${campaignId}/backup`);
  assert.equal(exported.status, 200, JSON.stringify(exported.body));
  const targetHost = await createHost(t, { "conn-1": {} });
  const imported = await targetHost.invoke("POST", "/campaigns/import", structuredClone(exported.body));
  assert.equal(imported.status, 201, JSON.stringify(imported.body));
  const importedStoryTurn = [...targetHost.documents.records.values()]
    .filter((record) => record.kind === "turn")
    .map((record) => record.data)
    .find((turn) => turn.requestId === "req-slot-story");
  assert.deepEqual(
    importedStoryTurn.stateAfter.pressures.map((entry) => entry.id),
    storyState.pressures.map((entry) => entry.id),
  );
  assert.deepEqual(
    importedStoryTurn.stateAfter.causeLog.map((entry) => entry.pressureId),
    ["pressure:1"],
  );
});

test("a regenerated chapter Replan act keeps the same left-behind notices from the stored copy", async (t) => {
  const plan = twoThreadPlan();
  const replanCalls = [];
  const records = autoFinaleRecords({
    normalRecap: "The ferryman looks up.",
    closeRecap: "Chapter one ends.",
  });
  const replan = (messages) => {
    replanCalls.push(messages);
    const text = messages.map((message) => message.content).join("\n");
    if (!/Chapter Replan:/u.test(text)) return { content: "not json", finishReason: "stop" };
    return responseOk({
      threads: [
        {
          title: "Next chapter main",
          objective: "Follow the storm.",
          lead: "A harbor bell",
          contact: "The ferryman",
          secret: "HIDDEN_NEXT_SECRET",
          turn: "HIDDEN_NEXT_TURN",
          conclusion: "HIDDEN_NEXT_CONCLUSION",
        },
      ],
      pressures: [],
      dropped: [{ id: "thread:2", outcome: "The side road closes." }],
    });
  };
  const narrator = (messages) =>
    proseReply(
      /^# Your job\n\nOPENING$/mu.test(lastUser(messages))
        ? "Rain falls on the river city."
        : "The ferryman looks up.",
    );
  const { chat, counts } = makeChat({
    plan: [responseOk(plan)],
    replan: [replan],
    records: [records],
    narrator: [narrator],
    decision: [decisionReply(null)],
  });
  const host = await createHost(t, { "conn-1": { chat, maxContext: 20000, maxOutputTokens: 8192 } });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opening = await openCampaign(host, campaignId);
  const openingRecord = host.documents.peek(opening.turnId);
  const openingData = structuredClone(openingRecord.data);
  openingData.stateAfter.plan.threads[0].stage = "finale";
  openingData.stateAfter.plan.threads[1].inPlay = true;
  const updatedOpening = await host.documents.store.update({
    id: opening.turnId,
    packageId: "tavola",
    expectedRevision: openingRecord.revision,
    name: openingRecord.name,
    description: openingRecord.description,
    data: openingData,
    updatedAt: openingRecord.updatedAt,
  });
  assert.notEqual(updatedOpening, null);

  const closing = await commitAct(host, campaignId, "req-drop-close", opening.requestId, {
    kind: "do",
    text: "Close the main thread.",
  });
  assert.equal(host.documents.peek(closing.turnId).data.chapterEnd, null);
  const aftermath = await commitAct(host, campaignId, "req-drop-aftermath", closing.requestId, {
    kind: "do",
    text: "Aftermath.",
  });
  assert.equal(host.documents.peek(aftermath.turnId).data.chapterEnd, 1);
  const chapterAct = await commitAct(host, campaignId, "req-drop-chapter", aftermath.requestId, {
    kind: "do",
    text: "Begin chapter 2.",
  });
  const chapterTurn = host.documents.peek(chapterAct.turnId).data;
  assert.equal(chapterTurn.chapterReplanCopy?.mode, "replan");
  assert.deepEqual(chapterTurn.chapterReplanCopy?.dropped, [
    { id: "thread:2", outcome: "The side road closes." },
  ]);
  const originalNotices = chapterTurn.notices
    .filter((notice) => notice.code === "thread_left_behind")
    .map((notice) => notice.message);
  assert.deepEqual(originalNotices, ["Left behind: Side thread: The side road closes."]);
  assert.equal(replanCalls.length, 1);

  const regenerated = await commitRegenerate(
    host,
    campaignId,
    "req-drop-regen",
    chapterTurn.id,
    chapterTurn.requestId,
  );
  const regenTurn = host.documents.peek(regenerated.turnId).data;
  assert.equal(counts.replan, 1, "regenerated chapter Replan makes no new call");
  assert.equal(regenTurn.planCall, null);
  assert.deepEqual(
    regenTurn.notices
      .filter((notice) => notice.code === "thread_left_behind")
      .map((notice) => notice.message),
    originalNotices,
  );
});

test("a Roll or Back off resolving a deferred chapter end in the final story chapter sends STORY END once and marks storyEnd", async (t) => {
  for (const kind of ["roll", "back_off"]) {
    const records = (messages) => {
      const user = messages.map((message) => message.content).join("\n");
      if (/Turn type:\s*opening/u.test(user)) return openingRecordsReply();
      if (/Turn type:\s*(roll|back off)/u.test(user)) {
        return recordsReply({ recap: "The end resolves." });
      }
      const finale = /- (thread:\d+): [^\n]*\(finale\)/u.exec(user);
      if (finale) {
        return recordsReply({
          recap: "The chapter ends.",
          closedThreads: [finale[1]],
          usedComplication: false,
        });
      }
      return recordsReply({ recap: "The ferryman answers." });
    };
    const decision = (messages) => {
      const text = messages.map((message) => message.content).join("\n");
      return text.includes("PLAYER ACTION (Do): Start the final check.")
        ? decisionCheckReply({ tier: "risky" })
        : decisionReply(null);
    };
    const replan = (messages) => {
      const text = messages.map((message) => message.content).join("\n");
      if (!/Chapter Replan:/u.test(text)) return { content: "not json", finishReason: "stop" };
      return responseOk({
        threads: [
          {
            title: "Final main",
            objective: "Answer the hook.",
            lead: "A bell tower",
            contact: "The ferryman",
            secret: "HIDDEN_FINAL_SECRET",
            turn: "HIDDEN_FINAL_TURN",
            conclusion: "HIDDEN_FINAL_CONCLUSION",
          },
        ],
        pressures: [],
      });
    };
    const narrator = (messages) =>
      proseReply(
        /^# Your job\n\nOPENING$/mu.test(lastUser(messages))
          ? "Rain falls on the river city."
          : "The story goes on.",
      );
    const { chat } = makeChat({
      plan: [responseOk(defaultPlan({ storyChapters: 2 }))],
      replan: [replan],
      records: [records],
      decision: [decision],
      narrator: [narrator],
    });
    const host = await createHost(t, {
      "conn-1": { chat, maxContext: 20000, maxOutputTokens: 8192 },
    });
    const created = await createCampaign(host);
    const campaignId = created.campaign.id;
    const opening = await openCampaign(host, campaignId);
    const openingRecord = host.documents.peek(opening.turnId);
    const openingData = structuredClone(openingRecord.data);
    openingData.stateAfter.plan.threads[0].stage = "finale";
    const updatedOpening = await host.documents.store.update({
      id: opening.turnId,
      packageId: "tavola",
      expectedRevision: openingRecord.revision,
      name: openingRecord.name,
      description: openingRecord.description,
      data: openingData,
      updatedAt: openingRecord.updatedAt,
    });
    assert.notEqual(updatedOpening, null, kind);

    const closing = await commitAct(host, campaignId, `req-defer-close-${kind}`, opening.requestId, {
      kind: "do",
      text: "Close the first chapter.",
    });
    assert.equal(host.documents.peek(closing.turnId).data.chapterEnd, null, kind);
    const aftermath = await commitAct(host, campaignId, `req-defer-aftermath-${kind}`, closing.requestId, {
      kind: "do",
      text: "Aftermath.",
    });
    assert.equal(host.documents.peek(aftermath.turnId).data.chapterEnd, 1, kind);
    const chapterAct = await commitAct(host, campaignId, `req-defer-chapter-${kind}`, aftermath.requestId, {
      kind: "do",
      text: "Begin chapter two.",
    });
    const chapterTurn = host.documents.peek(chapterAct.turnId).data;
    assert.equal(chapterTurn.chapterReplanCopy?.mode, "replan", kind);
    assert.equal(chapterTurn.stateAfter.plan.storyChapters, 2, kind);

    await updateStoredTurn(host, chapterAct.turnId, (turn) => {
      turn.stateAfter.plan.threads[0].stage = "finale";
    });
    const closeFinal = await commitAct(
      host,
      campaignId,
      `req-defer-final-close-${kind}`,
      chapterAct.requestId,
      { kind: "do", text: "Close the final thread." },
    );
    const closeFinalTurn = host.documents.peek(closeFinal.turnId).data;
    assert.equal(closeFinalTurn.chapterEnd, null, kind);
    assert.equal(closeFinalTurn.stateAfter.plan.pendingChapterEnd, "thread:2", kind);
    const checkAct = await commitAct(host, campaignId, `req-defer-check-${kind}`, closeFinal.requestId, {
      kind: "do",
      text: "Start the final check.",
    });
    const checkTurn = host.documents.peek(checkAct.turnId).data;
    assert.equal(checkTurn.chapterEnd, null, kind);
    assert.equal(checkTurn.stateAfter.plan.pendingChapterEnd, "thread:2", kind);
    const pending = checkTurn.stateAfter.pendingCheck;
    assert.notEqual(pending, null, kind);
    const narratorBefore = narratorPromptTexts(host).length;
    const resolved =
      kind === "roll"
        ? await commitRoll(host, campaignId, `req-defer-roll-${kind}`, checkAct.requestId, pending.id)
        : await commitBackOff(host, campaignId, `req-defer-backoff-${kind}`, checkAct.requestId, pending.id);
    const resolvedTurn = host.documents.peek(resolved.turnId).data;
    assert.equal(resolvedTurn.chapterEnd, 2, kind);
    assert.equal(resolvedTurn.chapterCard?.story, 1, kind);
    assert.equal(resolvedTurn.chapterCard?.storyChapter, 2, kind);
    assert.equal(resolvedTurn.chapterCard?.storyEnd, true, kind);
    const narratorCalls = narratorPromptTexts(host);
    assert.equal(narratorCalls.length, narratorBefore + 1, kind);
    const resolvingPrompt = narratorCalls.at(-1);
    assert.equal(resolvingPrompt.split("STORY END:").length - 1, 1, kind);
    assert.match(
      resolvingPrompt,
      /STORY END: This turn ends the story\. Show the answer to its central question \(HIDDEN_HOOK\)/u,
      kind,
    );
  }
});

test("chapter Replan length truncation with text shows output-exhausted Play line and public promotion notice", async (t) => {
  let chapterReplanCalls = 0;
  const { chat } = makeChat({
    plan: [responseOk(twoThreadPlan())],
    records: [autoFinaleRecords({ closeRecap: "Chapter one ends." })],
    replan: [
      (messages) => {
        const text = messages.map((message) => message.content).join("\n");
        if (/Chapter Replan:/u.test(text)) {
          chapterReplanCalls += 1;
          return {
            content: '{"threads":[{"title":"Cut off hidden arc","objective":"HIDDEN_TRUNCATED_ARC_TEXT',
            finishReason: "length",
          };
        }
        return responseOk({ threads: [{ id: "thread:2" }] });
      },
    ],
  });
  const host = await createHost(t, { "conn-1": { chat, maxContext: 20000, maxOutputTokens: 8192 } });
  const created = await createCampaign(host, { storeRawModelOutput: true });
  const campaignId = created.campaign.id;
  const opening = await openCampaign(host, campaignId);
  const closed = await commitUntilChapterEnd(host, campaignId, opening, "req-len-close");
  assert.equal(closed.turn.chapterEnd, 1);

  const promotedAct = await commitAct(host, campaignId, "req-len-promote", closed.act.requestId, {
    kind: "do",
    text: "Begin chapter two.",
  });
  const promotedTurn = host.documents.peek(promotedAct.turnId).data;
  assert.equal(chapterReplanCalls, 1, "length capacity aborts without a repair call");
  assert.equal(promotedTurn.planCall.status, "failed");
  assert.equal(promotedTurn.planCall.trigger, "chapter");
  assert.equal(promotedTurn.planCall.failureCode, "output_exhausted");
  assert.equal(promotedTurn.planCall.model.finishReason, "length");
  assert.equal(promotedTurn.planCall.model.repairAttempted, false);
  assert.equal(promotedTurn.chapterReplanCopy.mode, "promote");
  assert.equal(promotedTurn.stateAfter.plan.mainVacant, false);
  assert.equal(promotedTurn.stateAfter.plan.threads[0].id, "thread:2");
  assert.equal(promotedTurn.stateAfter.plan.planOutputExhaustedAct, promotedTurn.stateAfter.plan.actCount);
  assert.equal(promotedTurn.notices.filter((n) => n.code === "chapter_replan_promoted").length, 1);
  assert.equal(promotedTurn.notices.filter((n) => n.code === "chapter_replan_failed").length, 1);

  const expectedNotice = {
    code: "chapter_replan_promoted",
    message: "The next chapter plan failed, so an existing side goal now leads the story for now.",
  };
  const normal = await host.invoke("GET", `/campaigns/${campaignId}/turns/${promotedAct.turnId}`);
  assert.equal(normal.status, 200);
  assert.equal(normal.body.turn.stateAfter.planOutputExhausted, true);
  assert.deepEqual(planOutputExhaustedNotice(normal.body.turn.stateAfter), {
    code: "plan_output_exhausted",
    message:
      "The story director could not refresh: the model ran out of output. Try a different Plan model in Settings.",
  });
  const publicPromotion = normal.body.turn.notices.filter((n) => n.code === "chapter_replan_promoted");
  assert.deepEqual(publicPromotion, [expectedNotice]);
  assert.deepEqual(Object.keys(publicPromotion[0]).sort(), ["code", "message"]);
  assert.equal(
    normal.body.turn.notices.some((n) => n.code === "chapter_replan_failed"),
    false,
  );
  const publicNoticesJson = JSON.stringify(normal.body.turn.notices);
  for (const hidden of ["thread:", "HIDDEN_", "Cut off hidden arc", "length", "capacity", "token"]) {
    assert.equal(publicNoticesJson.includes(hidden), false, hidden);
  }

  const gm = await host.invoke("GET", `/campaigns/${campaignId}/turns/${promotedAct.turnId}?gm=1`);
  assert.equal(gm.status, 200);
  assert.equal(
    gm.body.gm.notices.some((n) => n.code === "chapter_replan_failed"),
    true,
  );
  assert.equal(
    gm.body.gm.notices.some((n) => n.code === "chapter_replan_promoted"),
    true,
  );

  // Regeneration reuses the stored promote copy and keeps one public notice and the marker.
  const regenerated = await commitRegenerate(
    host,
    campaignId,
    "req-regen-len-promote",
    promotedAct.turnId,
    promotedAct.requestId,
  );
  const regenStored = host.documents.peek(regenerated.turnId).data;
  assert.equal(regenStored.chapterReplanCopy.mode, "promote");
  assert.equal(regenStored.stateAfter.plan.planOutputExhaustedAct, promotedTurn.stateAfter.plan.actCount);
  const regenNormal = await host.invoke("GET", `/campaigns/${campaignId}/turns/${regenerated.turnId}`);
  assert.equal(regenNormal.body.turn.stateAfter.planOutputExhausted, true);
  assert.deepEqual(
    regenNormal.body.turn.notices.filter((n) => n.code === "chapter_replan_promoted"),
    [expectedNotice],
  );
  assert.equal(
    regenNormal.body.turn.notices.some((n) => n.code === "chapter_replan_failed"),
    false,
  );

  // Backup export and import round-trip accepts the non-empty length exhaustion and public notice.
  const exported = await host.invoke("GET", `/campaigns/${campaignId}/backup`);
  assert.equal(exported.status, 200, JSON.stringify(exported.body).slice(0, 200));
  const target = await createHost(t, { "conn-1": {} });
  const imported = await target.invoke("POST", "/campaigns/import", structuredClone(exported.body));
  assert.equal(imported.status, 201, JSON.stringify(imported.body).slice(0, 300));
});

test("chapter Replan promotion notice is public on non-length failure and absent without promotion", async (t) => {
  const failingReplan = (messages) => {
    const text = messages.map((message) => message.content).join("\n");
    if (/Chapter Replan:/u.test(text)) return responseOk({ threads: [{ title: "Broken" }] });
    return responseOk({
      threads: [
        { id: "thread:1", title: "Main thread", objective: "Find locks.", lead: "Ledger" },
        { id: "thread:2", title: "Side thread", objective: "Watch tide.", lead: "Post" },
      ],
    });
  };
  {
    const { chat } = makeChat({
      plan: [responseOk(twoThreadPlan())],
      records: [autoFinaleRecords({ closeRecap: "Close main." })],
      replan: [failingReplan],
    });
    const host = await createHost(t, { "conn-1": { chat } });
    const created = await createCampaign(host, { storeRawModelOutput: false });
    const campaignId = created.campaign.id;
    const opening = await openCampaign(host, campaignId);
    const closed = await commitUntilChapterEnd(host, campaignId, opening, "req-fmt-close");
    const promotedAct = await commitAct(host, campaignId, "req-fmt-promote", closed.act.requestId, {
      kind: "do",
      text: "Begin chapter two.",
    });
    const stored = host.documents.peek(promotedAct.turnId).data;
    assert.equal(stored.planCall.failureCode, "format_invalid");
    assert.equal(stored.chapterReplanCopy.mode, "promote");
    const normal = await host.invoke("GET", `/campaigns/${campaignId}/turns/${promotedAct.turnId}`);
    assert.equal(normal.body.turn.stateAfter.planOutputExhausted, false);
    assert.equal(normal.body.turn.notices.filter((n) => n.code === "chapter_replan_promoted").length, 1);
    assert.equal(
      normal.body.turn.notices.some((n) => n.code === "chapter_replan_failed"),
      false,
    );
  }
  {
    const { chat } = makeChat({
      plan: [responseOk(defaultPlan())],
      records: [autoFinaleRecords({ closeRecap: "Close main." })],
      replan: [failingReplan],
    });
    const host = await createHost(t, { "conn-1": { chat } });
    const created = await createCampaign(host, { storeRawModelOutput: false });
    const campaignId = created.campaign.id;
    const opening = await openCampaign(host, campaignId);
    const closed = await commitUntilChapterEnd(host, campaignId, opening, "req-noside-close");
    const failedAct = await commitAct(host, campaignId, "req-noside-fail", closed.act.requestId, {
      kind: "do",
      text: "Begin chapter two without sides.",
    });
    const stored = host.documents.peek(failedAct.turnId).data;
    assert.equal(stored.planCall.failureCode, "format_invalid");
    assert.equal(stored.chapterReplanCopy.mode, "failed");
    const normal = await host.invoke("GET", `/campaigns/${campaignId}/turns/${failedAct.turnId}`);
    assert.equal(
      normal.body.turn.notices.some((n) => n.code === "chapter_replan_promoted"),
      false,
    );
    assert.equal(
      normal.body.turn.notices.some((n) => n.code === "chapter_replan_failed"),
      false,
    );
  }
});

test("terminal-only main close stores no recap closeHow or card choice and B A34 does not close", async (t) => {
  const linkedQuests = [
    {
      op: "create",
      ref: "new:quest:0",
      title: "First linked task",
      kind: "side",
      objective: "Finish the first task.",
      status: "active",
      threadId: "thread:1",
    },
    {
      op: "create",
      ref: "new:quest:1",
      title: "Second linked task",
      kind: "side",
      objective: "Finish the second task.",
      status: "active",
      threadId: "thread:1",
    },
  ];
  const { chat } = makeChat({
    plan: [responseOk(defaultPlan())],
    decision: [decisionReply(null)],
    records: [
      (messages) => {
        const text = messages.map((message) => message.content).join("\n");
        if (/Turn type:\s*opening/u.test(text)) {
          return openingRecordsReply({
            npcs: [],
            scene: { location: "River dock", present: ["player"] },
            quests: linkedQuests,
          });
        }
        if (text.includes("Resolve early linked jobs")) {
          return recordsReply({
            recap: "Both linked tasks resolved earlier.",
            quests: [
              { op: "update", id: "quest:1", changes: { status: "resolved" } },
              { op: "update", id: "quest:2", changes: { status: "resolved" } },
            ],
          });
        }
        if (text.includes("Unanswered offer step")) {
          return recordsReply({ recap: "An offer is laid out with no answer yet.", quests: [] });
        }
        if (text.includes("Open one new linked job")) {
          return recordsReply({
            recap: "A fresh linked task appears.",
            quests: [
              {
                op: "create",
                ref: "new:quest:9",
                title: "Third linked task",
                kind: "side",
                objective: "Finish the third task.",
                status: "active",
                threadId: "thread:1",
              },
            ],
          });
        }
        if (text.includes("Close third linked job now")) {
          return recordsReply({
            recap: "A clerk stamps a ledger while bystanders argue.",
            quests: [{ op: "update", id: "quest:3", changes: { status: "resolved" } }],
          });
        }
        return recordsReply({ recap: "Time moves on in the city.", quests: [] });
      },
    ],
  });
  const host = await createHost(t, { "conn-1": { chat } });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opening = await openCampaign(host, campaignId);

  const act1 = await commitAct(host, campaignId, "req-tl-a1", opening.requestId, {
    kind: "do",
    text: "Resolve early linked jobs.",
  });
  await updateStoredTurn(host, act1.turnId, (turn) => {
    turn.stateAfter.plan.threads[0].stage = "finale";
    turn.stateAfter.plan.threads[0].conclusionDeliveredAct = turn.stateAfter.plan.actCount;
  });

  // B A34 shape: main at finale, both linked quests closed in earlier turns, no close now.
  const act2 = await commitAct(host, campaignId, "req-tl-a2", act1.requestId, {
    kind: "do",
    text: "Unanswered offer step.",
  });
  const act2Turn = host.documents.peek(act2.turnId).data;
  assert.equal(act2Turn.chapterEnd, null);
  assert.equal(act2Turn.stateAfter.plan.mainVacant, false);
  assert.deepEqual(
    act2Turn.stateAfter.plan.threads.map((thread) => thread.id),
    ["thread:1"],
  );
  assert.equal(act2Turn.stateAfter.plan.pendingChapterEnd, null);
  assert.equal(act2Turn.stateAfter.plan.closeHow, null);
  assert.deepEqual(act2Turn.operations.threads.closed, []);

  // A new linked quest opens and then closes in its own turn: terminal-only main close.
  const act3 = await commitAct(host, campaignId, "req-tl-a3", act2.requestId, {
    kind: "do",
    text: "Open one new linked job.",
  });
  assert.equal(
    host.documents.peek(act3.turnId).data.stateAfter.quests.find((q) => q.id === "quest:3")?.status,
    "active",
  );
  const act4 = await commitAct(host, campaignId, "req-tl-a4", act3.requestId, {
    kind: "do",
    text: "Close third linked job now.",
  });
  const act4Turn = host.documents.peek(act4.turnId).data;
  assert.equal(act4Turn.chapterEnd, null);
  assert.equal(act4Turn.stateAfter.plan.mainVacant, true);
  assert.equal(act4Turn.stateAfter.plan.pendingChapterEnd, "thread:1");
  assert.equal(act4Turn.stateAfter.plan.closeHow, null);
  assert.ok(act4Turn.response.recap.length > 0, "recap stays on the Turn without becoming closeHow");

  const regen4 = await commitRegenerate(host, campaignId, "req-tl-regen-a4", act4.turnId, act4.requestId);
  const regen4Turn = host.documents.peek(regen4.turnId).data;
  assert.equal(regen4Turn.chapterEnd, null);
  assert.equal(regen4Turn.stateAfter.plan.closeHow, null);
  assert.equal(regen4Turn.stateAfter.plan.pendingChapterEnd, "thread:1");

  const beforeNarratorCount = kindPromptTexts(host, "narrator").length;
  const ended = await commitUntilChapterEnd(host, campaignId, regen4, "req-tl-aftermath");
  assert.equal(ended.turn.chapterEnd, 1);
  assert.equal(ended.turn.chapterCard.choice, null);
  const afterNarratorPrompts = kindPromptTexts(host, "narrator").slice(beforeNarratorCount);
  assert.ok(afterNarratorPrompts.length > 0);
  assert.ok(
    afterNarratorPrompts.some((prompt) =>
      prompt.includes("The player character just settled the main story."),
    ),
    "neutral aftermath line is used when closeHow is null",
  );
  assert.ok(
    afterNarratorPrompts.every(
      (prompt) => !prompt.includes("The player character settled it: A clerk stamps a ledger"),
    ),
    "recap never appears as the settled choice",
  );
  const endedNormal = await host.invoke("GET", `/campaigns/${campaignId}/turns/${ended.act.turnId}`);
  assert.equal(endedNormal.body.turn.chapterCard.choice, null);
});

test("explicit Records main close still records recap choice on the chapter card", async (t) => {
  const { chat } = makeChat({
    plan: [responseOk(defaultPlan())],
    decision: [decisionReply(null)],
    records: [
      (messages) => {
        const text = messages.map((message) => message.content).join("\n");
        if (/Turn type:\s*opening/u.test(text)) return openingRecordsReply();
        if (text.includes("Explicit finale close")) {
          return recordsReply({
            recap: "You paid the ferryman's price in full.",
            closedThreads: ["thread:1"],
          });
        }
        return recordsReply({ recap: "The river carries on.", quests: [] });
      },
    ],
  });
  const host = await createHost(t, { "conn-1": { chat } });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opening = await openCampaign(host, campaignId);
  await updateStoredTurn(host, opening.turnId, (turn) => {
    turn.stateAfter.plan.threads[0].stage = "finale";
    turn.stateAfter.plan.threads[0].conclusionDeliveredAct = 0;
  });
  const closed = await commitAct(host, campaignId, "req-explicit-close", opening.requestId, {
    kind: "do",
    text: "Explicit finale close.",
  });
  const closedTurn = host.documents.peek(closed.turnId).data;
  assert.equal(closedTurn.stateAfter.plan.pendingChapterEnd, "thread:1");
  assert.equal(closedTurn.stateAfter.plan.closeHow, "You paid the ferryman's price in full.");
  const ended = await commitUntilChapterEnd(host, campaignId, closed, "req-explicit-after");
  assert.equal(ended.turn.chapterEnd, 1);
  assert.equal(ended.turn.chapterCard.choice, "You paid the ferryman's price in full.");
});

// ---------------------------------------------------------------------------
// Beta.13 conclusion host flows (design section 8 tests 2a, 3a, and startsFinale)
// ---------------------------------------------------------------------------

test("beta.13 test 2a host: consecutive Records advanced on main still arrives at N+2 and resolves at arrival+12", async (t) => {
  const { chat } = makeChat({
    plan: [responseOk(defaultPlan())],
    decision: [decisionReply(null)],
    records: [
      openingRecordsReply(),
      (messages) => {
        const user = messages.map((message) => message.content).join("\n");
        if (/Turn type:\s*opening/u.test(user)) return openingRecordsReply();
        // Material thread progress on every act after the opening, including the approach and arrival.
        return recordsReply({
          recap: "The player presses forward and changes the main thread.",
          advanced: ["thread:1"],
        });
      },
    ],
  });
  const host = await createHost(
    t,
    { "conn-1": { chat, maxContext: 20000, maxOutputTokens: 8192 } },
    { randomSeed: () => seedFor("0"), randomUUID: fixedUuidSequence(), jobManagerOptions: { maxJobs: 256 } },
  );
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opening = await openCampaign(host, campaignId);
  await updateStoredTurn(host, opening.turnId, (turn) => {
    turn.stateAfter.plan.actCount = 11;
    turn.stateAfter.plan.idleActs = 2;
    turn.stateAfter.plan.threads[0].stage = "turned";
    turn.stateAfter.plan.threads[0].stageAct = 1;
    turn.stateAfter.plan.threads[0].conclusionDeliveredAct = 0;
  });

  const approach = await commitAct(host, campaignId, "req-2a-approach", opening.requestId, {
    kind: "do",
    text: "Pursue the main thread.",
  });
  const approachTurn = host.documents.peek(approach.turnId).data;
  assert.deepEqual(approachTurn.direction, {
    kind: "main_beat",
    threadId: "thread:1",
    beat: "conclusion",
  });
  const N = approachTurn.stateAfter.plan.threads[0].conclusionDeliveredAct;
  assert.equal(N, 12);
  assert.equal(approachTurn.stateAfter.plan.actCount, N);
  assert.equal(approachTurn.stateAfter.plan.threads[0].stage, "finale");
  assert.equal(approachTurn.stateAfter.plan.closingDirectionAct, 0);

  // N+1: free turn for arrival (arrival is not due at N+1); Records advances main again.
  const n1 = await commitAct(host, campaignId, "req-2a-n1", approach.requestId, {
    kind: "do",
    text: "Press closer.",
  });
  const n1Turn = host.documents.peek(n1.turnId).data;
  assert.equal(n1Turn.stateAfter.plan.actCount, N + 1);
  assert.notEqual(n1Turn.direction?.kind, "closing", "N+1 has no arrival");
  assert.deepEqual(n1Turn.operations.threads.advanced, ["thread:1"]);
  assert.equal(n1Turn.stateAfter.plan.closingDirectionAct, 0);

  // N+2: despite N+1's advanced setting holdAfterWin in turns.ts and N+2 advancing again, arrival fires.
  const n2 = await commitAct(host, campaignId, "req-2a-n2", n1.requestId, {
    kind: "do",
    text: "Push further.",
  });
  const n2Turn = host.documents.peek(n2.turnId).data;
  assert.deepEqual(n2Turn.direction, { kind: "closing", threadId: "thread:1" });
  assert.deepEqual(n2Turn.operations.threads.advanced, ["thread:1"]);
  const A = n2Turn.stateAfter.plan.closingDirectionAct;
  assert.equal(A, N + 2);
  assert.ok(A > 0, "closingDirectionAct is nonzero");
  assert.equal(n2Turn.stateAfter.plan.actCount, A);
  assert.equal(n2Turn.stateAfter.plan.finaleIdleActs, 0);

  // Keep advancing main on every act: idle stays 0, so only the 12-act limit can resolve it.
  let head = n2;
  let resolvesTurn = null;
  for (let index = 1; index <= 16; index += 1) {
    const act = await commitAct(host, campaignId, `req-2a-after-${index}`, head.requestId, {
      kind: "do",
      text: `Keep struggling ${index}.`,
    });
    const turn = host.documents.peek(act.turnId).data;
    head = act;
    if (turn.direction?.kind === "world_resolves") {
      resolvesTurn = turn;
      break;
    }
    assert.notEqual(turn.direction?.kind, "closing", "no second arrival while limit waits");
    assert.equal(turn.chapterEnd, null, `chapter still open before A+12 (act ${index})`);
    assert.deepEqual(turn.operations.threads.advanced, ["thread:1"]);
    assert.equal(turn.stateAfter.plan.finaleIdleActs, 0, "progress resets idle count on every act");
    assert.equal(turn.stateAfter.plan.actCount, A + index);
  }
  assert.ok(resolvesTurn !== null, "world_resolves fired under consecutive advanced");
  assert.deepEqual(resolvesTurn.direction, { kind: "world_resolves", threadId: "thread:1" });
  assert.equal(
    resolvesTurn.stateAfter.plan.actCount,
    A + 12,
    "world_resolves at exact arrival + 12 actCount",
  );
  assert.equal(resolvesTurn.stateAfter.plan.actCount - A, 12);
  assert.equal(resolvesTurn.stateAfter.plan.closingDirectionAct, A);
  assert.equal(resolvesTurn.chapterEnd, 1, "world_resolves ends the chapter immediately");
  assert.equal(resolvesTurn.chapterCard.choice, null);
  assert.ok(resolvesTurn.notices.some((notice) => notice.code === "world_resolves"));
});

test("beta.13 test 2 arrivalHold host: resolved-quest wins hold arrival at N+2/N+3 but never at N+4", async (t) => {
  let actNumber = 0;
  const records = (messages) => {
    const user = messages.map((message) => message.content).join("\n");
    if (/Turn type:\s*opening/u.test(user)) {
      return recordsReply({
        recap: "Three jobs open.",
        quests: [
          {
            op: "create",
            ref: "new:quest:0",
            title: "Job one",
            kind: "side",
            status: "active",
            objective: "One.",
          },
          {
            op: "create",
            ref: "new:quest:1",
            title: "Job two",
            kind: "side",
            status: "active",
            objective: "Two.",
          },
          {
            op: "create",
            ref: "new:quest:2",
            title: "Job three",
            kind: "side",
            status: "active",
            objective: "Three.",
          },
        ],
      });
    }
    actNumber += 1;
    // Act 1 is approach N; acts N+1, N+2, N+3 resolve a fresh quest each (arrivalHold on N+2, N+3, N+4).
    const resolveIds = { 2: "quest:1", 3: "quest:2", 4: "quest:3" };
    const questId = resolveIds[actNumber];
    return recordsReply({
      recap: questId ? `Quest ${questId} resolves.` : "No new win.",
      ...(questId ? { quests: [{ op: "update", id: questId, changes: { status: "resolved" } }] } : {}),
    });
  };
  const { chat } = makeChat({
    plan: [responseOk(defaultPlan())],
    decision: [decisionReply(null)],
    records: [records],
  });
  const host = await createHost(
    t,
    { "conn-1": { chat, maxContext: 20000, maxOutputTokens: 8192 } },
    { randomSeed: () => seedFor("0"), randomUUID: fixedUuidSequence() },
  );
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opening = await openCampaign(host, campaignId);
  await updateStoredTurn(host, opening.turnId, (turn) => {
    turn.stateAfter.plan.actCount = 11;
    turn.stateAfter.plan.idleActs = 2;
    turn.stateAfter.plan.threads[0].stage = "turned";
    turn.stateAfter.plan.threads[0].stageAct = 1;
  });

  let head = opening;
  const turns = [];
  for (let index = 0; index < 5; index += 1) {
    const act = await commitAct(host, campaignId, `req-ah-${index}`, head.requestId, {
      kind: "do",
      text: `Arrival hold probe ${index}.`,
    });
    head = act;
    turns.push(host.documents.peek(act.turnId).data);
  }
  const [approachTurn, n1, n2, n3, n4] = turns;
  assert.equal(approachTurn.direction?.beat, "conclusion");
  const N = approachTurn.stateAfter.plan.threads[0].conclusionDeliveredAct;
  assert.equal(N, 12);
  assert.equal(n1.stateAfter.plan.actCount, N + 1);
  assert.equal(
    n1.operations.quests.some((op) => op.id === "quest:1" && op.changes?.status === "resolved"),
    true,
  );
  assert.notEqual(n2.direction?.kind, "closing", "arrivalHold from quest win holds arrival at N+2");
  assert.equal(n2.stateAfter.plan.closingDirectionAct, 0);
  assert.notEqual(n3.direction?.kind, "closing", "arrivalHold from second quest win holds arrival at N+3");
  assert.equal(n3.stateAfter.plan.closingDirectionAct, 0);
  assert.deepEqual(n4.direction, { kind: "closing", threadId: "thread:1" }, "arrivalHold cannot hold at N+4");
  assert.equal(n4.stateAfter.plan.closingDirectionAct, N + 4);
});

test("beta.13 test 3a host: world_resolves player choice and world close at 4-idle and 12-limit (non-final chapters)", async (t) => {
  const cases = [
    {
      name: "decisive explicit with finaleHow",
      branch: "player",
      raw: {
        closedThreads: ["thread:1"],
        finaleHow: "You refuse the shade and keep the disc.",
        recap: "A different recap not used as choice.",
      },
      expectedChoice: "You refuse the shade and keep the disc.",
    },
    {
      name: "lasting escape with finaleHow",
      branch: "player",
      raw: {
        closedThreads: ["thread:1"],
        finaleHow: "You flee the square and escape downriver.",
        recap: "Harbor water.",
      },
      expectedChoice: "You flee the square and escape downriver.",
    },
    {
      name: "terminal quest plus explicit and finaleHow",
      branch: "player",
      withQuest: true,
      raw: {
        closedThreads: ["thread:1"],
        finaleHow: "You end the linked task and refuse.",
        quests: [{ op: "update", id: "quest:1", changes: { status: "resolved" } }],
      },
      expectedChoice: "You end the linked task and refuse.",
    },
    {
      name: "terminal quest with finaleHow only stays world",
      branch: "world",
      withQuest: true,
      raw: {
        finaleHow: "Claimed by the world.",
        quests: [{ op: "update", id: "quest:1", changes: { status: "resolved" } }],
      },
      expectedChoice: null,
    },
    {
      name: "explicit without finaleHow stays world",
      branch: "world",
      raw: { closedThreads: ["thread:1"], recap: "Recap not used on world close." },
      expectedChoice: null,
    },
    {
      name: "no close is world",
      branch: "world",
      raw: {},
      expectedChoice: null,
    },
  ];

  for (const mode of ["idle", "limit"]) {
    for (const entry of cases) {
      const label = `${mode}/${entry.name}`;
      const replanCalls = [];
      const { chat } = makeChat({
        plan: [responseOk(defaultPlan({ storyChapters: 3 }))],
        decision: [decisionReply(null)],
        records: [
          openingRecordsReply(),
          () => recordsReply({ recap: "The moment resolves.", usedComplication: false, ...entry.raw }),
        ],
        narrator: [
          (messages) => {
            const user = lastUser(messages);
            if (/^# Your job\n\nOPENING$/mu.test(user)) return proseReply("Rain falls on the river city.");
            if (user.includes("world resolves")) return proseReply("The harbor answers and time moves on.");
            return proseReply("Life in the harbor goes on.");
          },
        ],
        replan: [
          (messages) => {
            replanCalls.push(messages);
            return responseOk({
              threads: [
                {
                  title: "Second chapter main",
                  objective: "Follow the next sign.",
                  lead: "A harbor bell",
                  secret: "HIDDEN_S2_SECRET",
                  turn: "HIDDEN_S2_TURN",
                  conclusion: "HIDDEN_S2_CONCLUSION",
                },
              ],
              pressures: [],
            });
          },
        ],
      });
      const host = await createHost(
        t,
        { "conn-1": { chat, maxContext: 20000, maxOutputTokens: 8192 } },
        { randomSeed: () => seedFor("1"), randomUUID: fixedUuidSequence() },
      );
      const created = await createCampaign(host);
      const campaignId = created.campaign.id;
      const opening = await openCampaign(host, campaignId);
      await updateStoredTurn(host, opening.turnId, (turn) => {
        turn.stateAfter.plan.actCount = mode === "idle" ? 34 : 41;
        turn.stateAfter.plan.closingDirectionAct = 30;
        turn.stateAfter.plan.finaleIdleActs = mode === "idle" ? 4 : 0;
        turn.stateAfter.plan.threads[0].stage = "finale";
        turn.stateAfter.plan.threads[0].stageAct = 22;
        turn.stateAfter.plan.threads[0].conclusionDeliveredAct = 22;
        if (entry.withQuest) {
          turn.stateAfter.counters.quest = 1;
          turn.stateAfter.quests = [
            {
              id: "quest:1",
              title: "Linked quest",
              kind: "side",
              status: "active",
              objective: "Finish it.",
              involvedIds: [],
              threadId: "thread:1",
              due: null,
              dueShownStoryPoint: null,
            },
          ];
        }
      });

      const narratorBefore = narratorPromptTexts(host).length;
      const firstAct = await commitAct(host, campaignId, `req-3a-${mode}`, opening.requestId, {
        kind: "do",
        text: entry.branch === "player" ? "I act to settle this myself." : "I watch from the side.",
      });
      const firstTurn = host.documents.peek(firstAct.turnId).data;
      assert.deepEqual(firstTurn.direction, { kind: "world_resolves", threadId: "thread:1" }, label);
      assert.equal(firstTurn.chapterEnd, 1, `${label}: chapter ends on this turn`);
      assert.equal(firstTurn.stateAfter.plan.chapter, 2, label);
      assert.equal(firstTurn.stateAfter.plan.mainVacant, true, label);
      assert.equal(firstTurn.stateAfter.plan.pendingChapterEnd, null, `${label}: no pendingChapterEnd`);
      assert.equal(firstTurn.stateAfter.plan.closeHow, null, `${label}: no stored closeHow`);
      assert.equal(firstTurn.chapterCard.choice, entry.expectedChoice, label);
      assert.equal(firstTurn.chapterCard.storyEnd, false, label);
      assert.equal(
        firstTurn.notices.some((notice) => notice.code === "world_resolves"),
        entry.branch === "world",
        `${label}: world_resolves notice only on world close`,
      );
      const firstNarratorPrompts = narratorPromptTexts(host).slice(narratorBefore);
      assert.equal(firstNarratorPrompts.length, 1, label);
      assert.ok(firstNarratorPrompts[0].includes("DIRECTION (thread thread:1 — world resolves)"), label);
      assert.ok(firstNarratorPrompts[0].includes(WORLD_RESOLVES_ENDING), label);
      assert.ok(!firstNarratorPrompts[0].includes(NARRATOR_AFTERMATH_SUFFIX), label);

      // Next act: no aftermath and no second chapter end (chapter Replan opens chapter 2 instead).
      const narratorBeforeNext = narratorPromptTexts(host).length;
      const nextAct = await commitAct(host, campaignId, `req-3a-${mode}-next`, firstAct.requestId, {
        kind: "do",
        text: "Continue into the next chapter.",
      });
      const nextTurn = host.documents.peek(nextAct.turnId).data;
      assert.notEqual(nextTurn.direction?.kind, "aftermath", `${label}: no next-act aftermath`);
      assert.equal(nextTurn.chapterEnd, null, `${label}: no next-act chapter end`);
      assert.notEqual(replanCalls.length, 0, `${label}: chapter Replan runs on the next act`);
      assert.equal(nextTurn.planCall?.trigger, "chapter", label);
      const nextNarratorPrompts = narratorPromptTexts(host).slice(narratorBeforeNext);
      assert.ok(
        nextNarratorPrompts.every((prompt) => !prompt.includes("DIRECTION (aftermath)")),
        `${label}: no aftermath prompt on next act`,
      );
    }
  }
});

test("beta.13 test 3a host: paused check on a due world_resolves act defers and blocks player close", async (t) => {
  for (const mode of ["idle", "limit"]) {
    const { chat } = makeChat({
      plan: [responseOk(defaultPlan())],
      decision: [
        decisionCheckReply({ tier: "risky", stake: "Intervene in time", onMiss: "The chance is gone." }),
        decisionReply(null),
        decisionReply(null),
      ],
      records: [
        openingRecordsReply(),
        recordsReply({
          recap: "The attempt pauses.",
          closedThreads: ["thread:1"],
          finaleHow: "I intervene before it is too late.",
        }),
        recordsReply({ recap: "The roll lands." }),
        recordsReply({ recap: "The world moves on." }),
      ],
    });
    const host = await createHost(
      t,
      { "conn-1": { chat, maxContext: 20000, maxOutputTokens: 8192 } },
      { randomSeed: () => seedFor("2"), randomUUID: fixedUuidSequence() },
    );
    const created = await createCampaign(host);
    const campaignId = created.campaign.id;
    const opening = await openCampaign(host, campaignId);
    await updateStoredTurn(host, opening.turnId, (turn) => {
      turn.stateAfter.plan.actCount = mode === "idle" ? 34 : 41;
      turn.stateAfter.plan.closingDirectionAct = 30;
      turn.stateAfter.plan.finaleIdleActs = mode === "idle" ? 4 : 0;
      turn.stateAfter.plan.threads[0].stage = "finale";
      turn.stateAfter.plan.threads[0].stageAct = 22;
      turn.stateAfter.plan.threads[0].conclusionDeliveredAct = 22;
    });

    const offerAct = await commitAct(host, campaignId, `req-3a-pc-${mode}-offer`, opening.requestId, {
      kind: "do",
      text: "Try to intervene.",
    });
    const offerTurn = host.documents.peek(offerAct.turnId).data;
    assert.equal(offerTurn.direction, null, "check offer defers world_resolves direction");
    assert.notEqual(offerTurn.stateAfter.pendingCheck, null, "check is paused");
    assert.equal(offerTurn.stateAfter.plan.mainVacant, false, "paused check blocks main close");
    assert.equal(offerTurn.stateAfter.plan.pendingChapterEnd, null);
    assert.equal(offerTurn.stateAfter.plan.closeHow, null);
    assert.equal(offerTurn.chapterEnd, null);

    const roll = await commitRoll(
      host,
      campaignId,
      `req-3a-pc-${mode}-roll`,
      offerAct.requestId,
      offerTurn.stateAfter.pendingCheck.id,
    );
    const rollTurn = host.documents.peek(roll.turnId).data;
    assert.equal(rollTurn.chapterEnd, null, "no pending chapter end from blocked close");
    assert.equal(rollTurn.stateAfter.plan.mainVacant, false);

    const nextAct = await commitAct(host, campaignId, `req-3a-pc-${mode}-after`, roll.requestId, {
      kind: "do",
      text: "See what the world does.",
    });
    const nextTurn = host.documents.peek(nextAct.turnId).data;
    assert.deepEqual(
      nextTurn.direction,
      { kind: "world_resolves", threadId: "thread:1" },
      "world_resolves still comes on the next eligible fresh act",
    );
    assert.equal(nextTurn.chapterEnd, 1);
  }
});

test("beta.13 test 3a host: final chapter world_resolves player and world branches give exactly one story end and next-act Story Plan", async (t) => {
  for (const mode of ["idle", "limit"]) {
    for (const branch of ["player", "world"]) {
      const label = `${mode}/${branch}`;
      const planCalls = [];
      const replanCalls = [];
      const storyPlanRaw = {
        hook: "HIDDEN_NEW_STORY_HOOK",
        opening: "A fresh bell rings over a calm harbor.",
        storyChapters: 3,
        threads: [
          {
            title: "Next story main",
            objective: "Follow the new bell.",
            lead: "A bell tower",
            secret: "HIDDEN_NEW_SECRET",
            turn: "HIDDEN_NEW_TURN",
            conclusion: "HIDDEN_NEW_CONCLUSION",
          },
        ],
        pressures: [],
      };
      const finaleHow = "You give your own answer at the last moment.";
      const { chat } = makeChat({
        plan: [
          responseOk(defaultPlan({ storyChapters: 2 })),
          (messages) => {
            planCalls.push(messages);
            return responseOk(storyPlanRaw);
          },
        ],
        replan: [
          (messages) => {
            replanCalls.push(messages);
            return responseOk({ threads: [], pressures: [] });
          },
        ],
        decision: [decisionReply(null)],
        records: [
          openingRecordsReply(),
          () =>
            branch === "player"
              ? recordsReply({ recap: "Player recap.", closedThreads: ["thread:1"], finaleHow })
              : recordsReply({ recap: "World settles it." }),
        ],
        narrator: [
          (messages) => {
            const user = lastUser(messages);
            if (/^# Your job\n\nOPENING$/mu.test(user)) return proseReply("Rain falls on the river city.");
            if (user.includes("DIRECTION (new story):")) return proseReply("A new story begins at dawn.");
            return proseReply("The final answer is spoken and the harbor falls quiet.");
          },
        ],
      });
      const host = await createHost(
        t,
        { "conn-1": { chat, maxContext: 20000, maxOutputTokens: 8192 } },
        { randomSeed: () => seedFor("3"), randomUUID: fixedUuidSequence() },
      );
      const created = await createCampaign(host);
      const campaignId = created.campaign.id;
      const opening = await openCampaign(host, campaignId);
      await updateStoredTurn(host, opening.turnId, (turn) => {
        turn.stateAfter.plan.chapter = 2;
        turn.stateAfter.plan.storyStartChapter = 1;
        turn.stateAfter.plan.storyChapters = 2;
        turn.stateAfter.plan.actCount = mode === "idle" ? 34 : 41;
        turn.stateAfter.plan.closingDirectionAct = 30;
        turn.stateAfter.plan.finaleIdleActs = mode === "idle" ? 4 : 0;
        turn.stateAfter.plan.threads[0].stage = "finale";
        turn.stateAfter.plan.threads[0].stageAct = 22;
        turn.stateAfter.plan.threads[0].conclusionDeliveredAct = 22;
      });

      const narratorBefore = narratorPromptTexts(host).length;
      const firstAct = await commitAct(host, campaignId, `req-final-${mode}-${branch}`, opening.requestId, {
        kind: "do",
        text: branch === "player" ? "I decide for myself." : "I leave it to the world.",
      });
      const firstTurn = host.documents.peek(firstAct.turnId).data;
      assert.deepEqual(firstTurn.direction, { kind: "world_resolves", threadId: "thread:1" }, label);
      assert.equal(firstTurn.chapterEnd, 2, `${label}: story chapter ends on this turn`);
      assert.equal(firstTurn.stateAfter.plan.chapter, 3, label);
      assert.equal(storyEnded(firstTurn.stateAfter.plan), true, `${label}: story ended immediately`);
      assert.equal(firstTurn.stateAfter.plan.pendingChapterEnd, null, label);
      assert.equal(firstTurn.stateAfter.plan.closeHow, null, label);
      assert.equal(firstTurn.chapterCard.storyEnd, true, label);
      assert.equal(firstTurn.chapterCard.storyChapter, 2, label);
      assert.equal(firstTurn.chapterCard.choice, branch === "player" ? finaleHow : null, label);
      assert.equal(
        firstTurn.notices.some((notice) => notice.code === "world_resolves"),
        branch === "world",
        label,
      );

      const firstNarratorPrompts = narratorPromptTexts(host).slice(narratorBefore);
      assert.equal(firstNarratorPrompts.length, 1, label);
      const storyEndLineCount = (text) => text.split(NARRATOR_STORY_END_PREFIX).length - 1;
      assert.equal(storyEndLineCount(firstNarratorPrompts[0]), 1, `${label}: one STORY END line on turn`);
      assert.equal(firstNarratorPrompts[0].includes("DIRECTION (story end)"), false, label);
      assert.equal(firstNarratorPrompts[0].includes("DIRECTION (aftermath)"), false, label);

      // Next act: Story Plan in the chapter slot with new_story, never a story-end aftermath.
      const narratorBeforeNext = narratorPromptTexts(host).length;
      const storyAct = await commitAct(
        host,
        campaignId,
        `req-final-next-${mode}-${branch}`,
        firstAct.requestId,
        {
          kind: "do",
          text: "Start whatever comes next.",
        },
      );
      const storyTurn = host.documents.peek(storyAct.turnId).data;
      assert.equal(storyTurn.planCall?.trigger, "story", label);
      assert.equal(storyTurn.planCall?.status, "replanned", label);
      assert.equal(storyTurn.chapterReplanCopy?.mode, "story", label);
      assert.deepEqual(storyTurn.direction, { kind: "new_story" }, label);
      assert.equal(storyTurn.chapterEnd, null, label);
      assert.equal(storyTurn.stateAfter.plan.story, 2, label);
      assert.equal(storyEnded(storyTurn.stateAfter.plan), false, label);
      assert.equal(storyTurn.stateAfter.plan.mainVacant, false, label);
      assert.equal(planCalls.length, 1, label);
      assert.equal(replanCalls.length, 0, `${label}: no chapter Replan ran`);

      const nextNarratorPrompts = narratorPromptTexts(host).slice(narratorBeforeNext);
      assert.equal(nextNarratorPrompts.length, 1, label);
      assert.equal(storyEndLineCount(nextNarratorPrompts[0]), 0, `${label}: no STORY END on next act`);
      assert.equal(nextNarratorPrompts[0].includes("DIRECTION (story end)"), false, label);
      assert.equal(nextNarratorPrompts[0].includes("DIRECTION (aftermath)"), false, label);
      assert.ok(nextNarratorPrompts[0].includes("DIRECTION (new story):"), label);

      // Across the whole campaign, exactly one Narrator prompt carried story-end text.
      assert.equal(
        narratorPromptTexts(host).filter((prompt) => storyEndLineCount(prompt) > 0).length,
        1,
        `${label}: exactly one story-end Narrator presentation in the campaign`,
      );
    }
  }
});

test("beta.13 host: startsFinale wires Records finaleStarting label and finaleHow sentence and resolves via aftermath", async (t) => {
  const variants = [
    {
      name: "explicit finaleHow",
      raw: { closedThreads: ["thread:1"], finaleHow: "You refuse the vault bargain." },
      expectedHow: "You refuse the vault bargain.",
    },
    {
      name: "explicit recap fallback",
      raw: { closedThreads: ["thread:1"] },
      expectedHow: "Close recap on approach.",
    },
    {
      name: "terminal quest with finaleHow",
      withQuest: true,
      raw: {
        finaleHow: "You finish the gate task yourself.",
        quests: [{ op: "update", id: "quest:1", changes: { status: "resolved" } }],
      },
      expectedHow: "You finish the gate task yourself.",
    },
    {
      name: "terminal quest without finaleHow",
      withQuest: true,
      raw: { quests: [{ op: "update", id: "quest:1", changes: { status: "resolved" } }] },
      expectedHow: null,
    },
  ];
  for (let variantIndex = 0; variantIndex < variants.length; variantIndex += 1) {
    const variant = variants[variantIndex];
    const label = variant.name;
    const tag = `v${variantIndex}`;
    const recordsPrompts = [];
    const records = (messages) => {
      const user = messages.map((message) => message.content).join("\n");
      if (/Turn type:\s*opening/u.test(user)) return openingRecordsReply();
      recordsPrompts.push(user);
      return recordsReply({ recap: "Close recap on approach.", usedComplication: false, ...variant.raw });
    };
    const { chat } = makeChat({
      plan: [responseOk(defaultPlan({ storyChapters: 3 }))],
      decision: [decisionReply(null)],
      records: [records],
    });
    const host = await createHost(
      t,
      { "conn-1": { chat, maxContext: 20000, maxOutputTokens: 8192 } },
      { randomSeed: () => seedFor("4"), randomUUID: fixedUuidSequence() },
    );
    const created = await createCampaign(host);
    const campaignId = created.campaign.id;
    const opening = await openCampaign(host, campaignId);
    await updateStoredTurn(host, opening.turnId, (turn) => {
      turn.stateAfter.plan.actCount = 11;
      turn.stateAfter.plan.idleActs = 2;
      turn.stateAfter.plan.threads[0].stage = "turned";
      turn.stateAfter.plan.threads[0].stageAct = 1;
      turn.stateAfter.plan.threads[0].conclusionDeliveredAct = 0;
      if (variant.withQuest) {
        turn.stateAfter.counters.quest = 1;
        turn.stateAfter.quests = [
          {
            id: "quest:1",
            title: "Linked approach quest",
            kind: "side",
            status: "active",
            objective: "Close the gate.",
            involvedIds: [],
            threadId: "thread:1",
            due: null,
            dueShownStoryPoint: null,
          },
        ];
      }
    });

    const approach = await commitAct(host, campaignId, `req-sf-${tag}`, opening.requestId, {
      kind: "do",
      text: "Answer the offer on my terms.",
    });
    const approachTurn = host.documents.peek(approach.turnId).data;
    const approachDir = { kind: "main_beat", threadId: "thread:1", beat: "conclusion" };
    assert.deepEqual(approachTurn.direction, approachDir, label);
    assert.equal(recordsPrompts.length, 1, label);
    assert.ok(recordsPrompts[0].includes("- thread:1: Main thread (finale)"), `${label}: Records label`);
    assert.ok(recordsPrompts[0].includes(RECORDS_FINALE_HOW_SENTENCE), `${label}: finaleHow sentence`);
    assert.equal(approachTurn.chapterEnd, null, label);
    assert.equal(approachTurn.stateAfter.plan.mainVacant, true, label);
    assert.equal(approachTurn.stateAfter.plan.pendingChapterEnd, "thread:1", label);
    assert.equal(approachTurn.stateAfter.plan.closeHow, variant.expectedHow, label);
    assert.equal(approachTurn.stateAfter.plan.mainConclusionDue, false, label);

    // Regeneration of the approach re-derives the same direction and finaleStarting Records prompt.
    const regen = await commitRegenerate(
      host,
      campaignId,
      `req-sf-regen-${tag}`,
      approachTurn.id,
      approachTurn.requestId,
    );
    const regenTurn = host.documents.peek(regen.turnId).data;
    assert.deepEqual(regenTurn.direction, approachDir, label);
    assert.equal(recordsPrompts.length, 2, label);
    assert.ok(recordsPrompts[1].includes("- thread:1: Main thread (finale)"), label);
    assert.ok(recordsPrompts[1].includes(RECORDS_FINALE_HOW_SENTENCE), label);
    assert.equal(regenTurn.stateAfter.plan.closeHow, variant.expectedHow, label);
    assert.equal(regenTurn.stateAfter.plan.pendingChapterEnd, "thread:1", label);
    assert.equal(regenTurn.stateAfter.plan.mainConclusionDue, false, label);

    // Next act after regeneration runs aftermath and ends the chapter with closeHow on the card.
    const aftermath = await commitAct(host, campaignId, `req-sf-after-${tag}`, regen.requestId, {
      kind: "do",
      text: "Watch what follows.",
    });
    const aftermathTurn = host.documents.peek(aftermath.turnId).data;
    assert.deepEqual(aftermathTurn.direction, { kind: "aftermath" }, label);
    assert.equal(aftermathTurn.chapterEnd, 1, label);
    assert.equal(aftermathTurn.chapterCard.choice, variant.expectedHow, label);
    assert.equal(aftermathTurn.stateAfter.plan.pendingChapterEnd, null, label);
  }

  // Control: ordinary turned WITHOUT the approach direction has no (finale) label, no
  // finaleHow sentence, and keeps beta.12 mainConclusionDue handling.
  const controlRecordsPrompts = [];
  const controlChat = makeChat({
    plan: [responseOk(defaultPlan())],
    decision: [decisionReply(null)],
    records: [
      openingRecordsReply(),
      (messages) => {
        controlRecordsPrompts.push(messages.map((message) => message.content).join("\n"));
        return recordsReply({
          recap: "Early close attempt.",
          closedThreads: ["thread:1"],
          finaleHow: "Too early.",
        });
      },
    ],
  });
  const controlHost = await createHost(t, { "conn-1": { chat: controlChat.chat } });
  const controlCreated = await createCampaign(controlHost);
  const controlOpening = await openCampaign(controlHost, controlCreated.campaign.id);
  await updateStoredTurn(controlHost, controlOpening.turnId, (turn) => {
    turn.stateAfter.plan.actCount = 13;
    turn.stateAfter.plan.idleActs = 0; // push path not eligible -> no main beat approach this act
    turn.stateAfter.plan.threads[0].stage = "turned";
    turn.stateAfter.plan.threads[0].stageAct = 12;
  });
  const earlyAct = await commitAct(
    controlHost,
    controlCreated.campaign.id,
    "req-sf-early-control",
    controlOpening.requestId,
    { kind: "do", text: "Try to end it early." },
  );
  const earlyTurn = controlHost.documents.peek(earlyAct.turnId).data;
  assert.notEqual(earlyTurn.direction?.beat, "conclusion");
  assert.equal(controlRecordsPrompts.length, 1);
  assert.equal(controlRecordsPrompts[0].includes(RECORDS_FINALE_HOW_SENTENCE), false);
  assert.equal(controlRecordsPrompts[0].includes("(finale)"), false);
  assert.equal(earlyTurn.stateAfter.plan.mainVacant, false);
  assert.equal(earlyTurn.stateAfter.plan.mainConclusionDue, true);
  assert.equal(earlyTurn.stateAfter.plan.closeHow, null);
  assert.ok(earlyTurn.notices.some((notice) => notice.code === "main_conclusion_due"));
});

test("open-stage advanced flood host: backstop fires the turn beat at +8 past due over the server hold/idle interaction", async (t) => {
  // Records marks the main thread advanced on every act. Each accepted
  // advanced sets holdAfterWin on the next act (turns.ts reads the parent
  // turn's operations.threads.advanced) and resets plan.idleActs to 0, so the
  // push path stays closed. The backstop must still fire the due turn beat.
  const { chat } = makeChat({
    plan: [responseOk(defaultPlan())],
    decision: [decisionReply(null)],
    records: [
      openingRecordsReply(),
      (messages) => {
        const user = messages.map((message) => message.content).join("\n");
        if (/Turn type:\s*opening/u.test(user)) return openingRecordsReply();
        return recordsReply({
          recap: "The player presses forward and changes the main thread.",
          advanced: ["thread:1"],
        });
      },
    ],
  });
  const host = await createHost(
    t,
    { "conn-1": { chat, maxContext: 20000, maxOutputTokens: 8192 } },
    { randomSeed: () => seedFor("0"), randomUUID: fixedUuidSequence(), jobManagerOptions: { maxJobs: 256 } },
  );
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opening = await openCampaign(host, campaignId);

  // Fast-forward to actCount 18 with main still open at stageAct 0 and idle 0.
  await updateStoredTurn(host, opening.turnId, (turn) => {
    turn.stateAfter.plan.actCount = 18;
    turn.stateAfter.plan.idleActs = 0;
    turn.stateAfter.plan.threads[0].stage = "open";
    turn.stateAfter.plan.threads[0].stageAct = 0;
  });

  // Act 19: parent idleActs 0 blocks the push path; backstop is at +7 (19 < 20).
  const act19 = await commitAct(host, campaignId, "req-flood-19", opening.requestId, {
    kind: "do",
    text: "Press forward 19.",
  });
  const turn19 = host.documents.peek(act19.turnId).data;
  assert.equal(turn19.stateAfter.plan.actCount, 19);
  assert.equal(turn19.direction, null, "act 19: push path closed by idle 0, backstop not yet at +8");
  assert.deepEqual(turn19.operations.threads.advanced, ["thread:1"]);
  assert.equal(turn19.stateAfter.plan.idleActs, 0, "accepted advanced resets idleActs to 0");

  // Act 20: parent (act 19) has advanced -> holdAfterWin true; idleActs 0.
  // actCount 20 - stageAct 0 = 20 >= mainTurnBeatActs(12) + 8 -> backstop fires.
  const act20 = await commitAct(host, campaignId, "req-flood-20", act19.requestId, {
    kind: "do",
    text: "Press forward 20.",
  });
  const turn20 = host.documents.peek(act20.turnId).data;
  assert.equal(turn20.stateAfter.plan.actCount, 20);
  assert.deepEqual(
    turn20.direction,
    { kind: "main_beat", threadId: "thread:1", beat: "turn" },
    "act 20: backstop fires the turn beat over holdAfterWin and idle 0",
  );
  assert.equal(turn20.stateAfter.plan.threads[0].stage, "turned");
  assert.equal(turn20.stateAfter.plan.threads[0].stageAct, 20);
});
