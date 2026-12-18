import test from "node:test";
import assert from "node:assert/strict";
import { CHILD_SAFETY_RULE } from "../src/core/prompt.ts";
import { waitForCondition, waitForJob, responseOk } from "./fake-host.mjs";
import {
  commitAct,
  commitCorrection,
  commitRegenerate,
  commitRoll,
  createCampaign,
  createHost,
  decisionCheckReply,
  decisionReply,
  openCampaign,
  openingRecordsReply,
  progressIdFor,
  proseReply,
  recordsReply,
  startAct,
  startRoll,
} from "./host-kit.mjs";

function kindForSystem(system) {
  if (system.startsWith("You decide one thing only")) return "decision";
  if (system.startsWith("You create a hidden story plan")) return "plan";
  if (system.startsWith("You revise the hidden live thread set")) return "replan";
  if (system.startsWith("You write one player-safe Story pitch")) return "pitch";
  if (system.startsWith("You help the player prepare")) return "guided";
  if (system.startsWith("You are the narrator and game master")) return "narrator";
  if (system.startsWith("You read one finished turn")) return "records";
  return "other";
}

function lastUser(messages) {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index]?.role === "user") return messages[index].content;
  }
  return "";
}

function makeChat(queues = {}) {
  const counts = { plan: 0, replan: 0, decision: 0, narrator: 0, records: 0 };
  const chat = (messages, options) => {
    const kind = kindForSystem(messages[0]?.content ?? "");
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
        /Write the opening scene/u.test(user) ? "Rain falls on the river city." : "The ferryman looks up.",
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
      },
      {
        title: "Side thread",
        objective: "Watch the tide.",
        lead: "A marked post",
        contact: "HIDDEN_SIDE_CONTACT",
        secret: "HIDDEN_SIDE_SECRET",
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
      },
      { title: "Broken side", objective: 3, lead: "Lead", secret: "Secret" },
      { title: "Side one", objective: "Objective one", lead: "Lead one", secret: "Secret one" },
      { title: "Side two", objective: "Objective two", lead: "Lead two", secret: "Secret two" },
      { title: "Side three", objective: "Objective three", lead: "Lead three", secret: "Secret three" },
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

  const planCalls = host.models.calls.chatInputs.filter(
    (call) => kindForSystem(call.messages[0].content) === "plan",
  );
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
        title: "Main".repeat(40).slice(0, 120),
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

  const narratorCall = host.models.calls.chatInputs.find(
    (call) => kindForSystem(call.messages[0].content) === "narrator",
  );
  const recordsCall = host.models.calls.chatInputs.find(
    (call) => kindForSystem(call.messages[0].content) === "records",
  );
  const narratorText = narratorCall.messages.map((message) => message.content).join("\n");
  assert.equal(narratorText.includes(pitch), false);
  assert.equal(narratorText.includes("the player read the pitch"), false);
  assert.equal(narratorText.includes("Story pitch:"), false);
  assert.match(narratorText, /Plan opening:\nYou stand at the river dock\./u);
  assert.match(narratorText, /The guild holds it\./u);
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
    host.models.calls.chatInputs.some((call) => kindForSystem(call.messages[0].content) === "decision"),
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
    (call) => kindForSystem(call.messages[0].content) === "plan",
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
    const planCalls = host.models.calls.chatInputs.filter(
      (call) => kindForSystem(call.messages[0].content) === "plan",
    );
    assert.equal(planCalls.length, scenario.expectedPlanCalls, scenario.name);
    assert.equal(
      host.models.calls.chatInputs.some((call) => kindForSystem(call.messages[0].content) === "narrator"),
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
    (call) => kindForSystem(call.messages[0].content) === "plan",
  ).length;
  assert.equal(planCallsBeforeRetry, 1);
  const retried = await openCampaign(host, campaignId, "req-retry-open");
  const retriedPlanCalls = host.models.calls.chatInputs.filter(
    (call) => kindForSystem(call.messages[0].content) === "plan",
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
    .filter((call) => kindForSystem(call.messages[0].content) === "narrator")
    .at(-1)
    .messages.map((message) => message.content)
    .join("\n");
  assert.equal(openingNarrator.includes(pitch), false);
  assert.match(openingNarrator, /Plan opening:\nYou stand at the river dock\./u);

  const target = host.documents.peek(opened.turnId).data;
  assert.equal(
    target.operations.quests.some((entry) => entry.origin === "thread_progress"),
    true,
  );
  assert.equal(counts.plan, 1);
  const planCallsBefore = host.models.calls.chatInputs.filter(
    (call) => kindForSystem(call.messages[0].content) === "plan",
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
    .filter((call) => kindForSystem(call.messages[0].content) === "narrator")
    .at(-1)
    .messages.map((message) => message.content)
    .join("\n");
  assert.equal(regenNarrator.includes(pitch), false);
  assert.match(regenNarrator, /Plan opening:\nYou stand at the river dock\./u);
  assert.match(regenNarrator, /Write the opening scene\./u);
  const planCallsAfter = host.models.calls.chatInputs.filter(
    (call) => kindForSystem(call.messages[0].content) === "plan",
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
      recordsReply({ recap: "Side closed.", closedThreads: ["thread:2"] }),
      recordsReply({ recap: "Next act." }),
    ],
  });
  const host = await createHost(t, { "conn-1": { chat } });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opening = await openCampaign(host, campaignId);
  const closeAct = await commitAct(host, campaignId, "req-close-side", opening.requestId, {
    kind: "do",
    text: "Close the side thread.",
  });
  const closedTurn = host.documents.peek(closeAct.turnId).data;
  assert.deepEqual(
    closedTurn.stateAfter.plan.threads.map((thread) => thread.id),
    ["thread:1"],
  );
  assert.equal(
    closedTurn.stateAfter.quests.some((quest) => quest.threadId === "thread:2"),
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
    host.models.calls.chatInputs.some((call) => kindForSystem(call.messages[0].content) === "replan"),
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
    assert.match(text, /Eligibility reason: no live threads\./u);
    assert.match(text, /CURRENT PLAYER ACTION \(Do\): Rebuild the plan\./u);
    assert.match(text, /Earlier actions:/u);
    assert.match(text, /Step one\./u);
    assert.match(text, /Step two\./u);
    assert.match(text, /Recent recaps:/u);
    assert.match(text, /Scene: River dock/u);
    assert.match(text, /Present: npc:1: Ferryman/u);
    return replanPending;
  };
  const decisionCall = () => decisionPending;
  const { chat, counts } = makeChat({
    plan: [responseOk(twoThreadPlan())],
    records: [
      openingRecordsReply(),
      recordsReply({ recap: "Step one." }),
      recordsReply({ recap: "Step two.", closedThreads: ["thread:1", "thread:2"] }),
      recordsReply({ recap: "New plan act." }),
    ],
    replan: [replanCall],
    decision: [decisionReply(null), decisionReply(null), decisionCall],
  });
  const host = await createHost(t, { "conn-1": { chat, maxContext: 20000, maxOutputTokens: 8192 } });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opening = await openCampaign(host, campaignId);
  const act1 = await commitAct(host, campaignId, "req-act-1", opening.requestId, {
    kind: "do",
    text: "Step one.",
  });
  const act2 = await commitAct(host, campaignId, "req-act-2", act1.requestId, {
    kind: "do",
    text: "Step two.",
  });
  assert.equal(host.documents.peek(act2.turnId).data.stateAfter.plan.threads.length, 0);
  const decisionCallsBefore = host.models.calls.chatInputs.filter(
    (call) => kindForSystem(call.messages[0].content) === "decision",
  ).length;

  const started = await startAct(host, campaignId, "req-act-3", act2.requestId, {
    kind: "do",
    text: "Rebuild the plan.",
  });
  assert.equal(started.status, 202, JSON.stringify(started.body));
  await waitForCondition(
    () => host.models.calls.chatInputs.some((call) => kindForSystem(call.messages[0].content) === "replan"),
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
        },
      ],
    }),
  );
  await waitForCondition(
    () =>
      host.models.calls.chatInputs.filter((call) => kindForSystem(call.messages[0].content) === "decision")
        .length > decisionCallsBefore,
    "decision call after replan",
  );
  const deciding = await host.invoke("GET", `/jobs/${started.body.jobId}`);
  assert.equal(deciding.body.phase, "deciding");
  resolveDecision(decisionReply(null));
  const settled = await waitForJob(host.invoke, started.body.jobId);
  assert.equal(settled.body.status, "committed", JSON.stringify(settled.body));
  const turn = host.documents.peek(started.body.turnId).data;
  assert.equal(turn.planCall.status, "replanned");
  assert.equal(turn.planCall.trigger, "no_thread");
  assert.equal(turn.planCall.failureCode, null);
  assert.ok(turn.planCall.model.promptCharacters > 0);
  assert.equal(turn.planCall.model.rawOutputs.length, 1);
  assert.equal(turn.planCall.model.rawOutputs[0].attempt, "first");
  assert.match(turn.planCall.model.rawOutputs[0].text, /"title":"New lead"/u);
  assert.ok(turn.timing.startedAt !== null && turn.timing.proseReadyAt !== null);
  assert.equal(Date.parse(turn.timing.startedAt) <= Date.parse(turn.timing.proseReadyAt), true);
  assert.equal(turn.stateAfter.plan.lastReplanAttemptStoryPoint, null);
  assert.equal(turn.stateAfter.plan.actCount, 3);
  assert.equal(turn.stateAfter.plan.threads.length, 1);
  assert.equal(turn.stateAfter.plan.threads[0].id, "thread:3");
  assert.equal(turn.stateAfter.plan.threads[0].title, "New lead");
  assert.deepEqual(turn.push, { threadId: "thread:3" }, "push may select a thread added by Replan");
  assert.equal(turn.stateAfter.plan.threads[0].pushes, 1);
  assert.equal(turn.stateAfter.plan.threads[0].inPlay, true);
  assert.equal(turn.stateAfter.counters.thread, 3);

  const calls = host.models.calls.chatInputs;
  const replanIndex = calls.findIndex((call) => kindForSystem(call.messages[0].content) === "replan");
  const decisionIndex = calls.findIndex(
    (call, index) => index > replanIndex && kindForSystem(call.messages[0].content) === "decision",
  );
  assert.ok(replanIndex >= 0 && decisionIndex > replanIndex, "Replan runs before Decision");
  const replanInput = calls[replanIndex];
  assert.equal(replanInput.maxTokens, 8192);
  assert.equal(replanInput.reasoningEffort, undefined);
  assert.equal(replanInput.messages[0].content.endsWith(CHILD_SAFETY_RULE), true);
  const decisionText = calls[decisionIndex].messages.map((message) => message.content).join("\n");
  assert.equal(decisionText.includes("New lead"), false, "Decision prompt gets no plan");
  const narratorText = calls
    .filter((call) => kindForSystem(call.messages[0].content) === "narrator")
    .at(-1)
    .messages.map((message) => message.content)
    .join("\n");
  assert.match(narratorText, /thread:3: New lead/u);
  const recordsText = calls
    .filter((call) => kindForSystem(call.messages[0].content) === "records")
    .at(-1)
    .messages.map((message) => message.content)
    .join("\n");
  assert.match(recordsText, /- thread:3: New lead/u);
  assert.equal(recordsText.includes("HIDDEN_NEW_SECRET"), false);
  assert.equal(counts.replan, 1);
});

test("Replan failure keeps the old plan, stamps the gap, and skips within three points", async (t) => {
  const replanCalls = [];
  // The first fresh act after closure gets failing Replan output with one repair.
  const failingChat = makeChat({
    plan: [responseOk(defaultPlan())],
    records: [
      openingRecordsReply(),
      recordsReply({ recap: "Closure act.", closedThreads: ["thread:1"] }),
      recordsReply({ recap: "Failed replan act." }),
      recordsReply({ recap: "Gap act one." }),
      recordsReply({ recap: "Gap act two." }),
    ],
    replan: [
      () => {
        replanCalls.push("attempt");
        return { content: "not json", finishReason: "stop", usage: { promptTokens: 3, completionTokens: 4 } };
      },
    ],
  });
  const host2 = await createHost(t, {
    "conn-1": { chat: failingChat.chat, maxContext: 20000, maxOutputTokens: 8192 },
  });
  const created2 = await createCampaign(host2);
  const campaignId2 = created2.campaign.id;
  const opening2 = await openCampaign(host2, campaignId2);
  const closeAct = await commitAct(host2, campaignId2, "req-close-2", opening2.requestId, {
    kind: "do",
    text: "Close it.",
  });
  const failedAct = await commitAct(host2, campaignId2, "req-replan-fail", closeAct.requestId, {
    kind: "do",
    text: "Try to replan.",
  });
  const failedTurn = host2.documents.peek(failedAct.turnId).data;
  assert.equal(replanCalls.length, 2, "Replan gets one repair");
  assert.equal(failedTurn.planCall.status, "failed");
  assert.equal(failedTurn.planCall.trigger, "no_thread");
  assert.equal(failedTurn.planCall.failureCode, "format_invalid");
  assert.equal(failedTurn.planCall.model.repairAttempted, true);
  assert.equal(failedTurn.planCall.model.repairSucceeded, false);
  assert.deepEqual(failedTurn.planCall.model.rawOutputs, [
    { attempt: "first", text: "not json", truncated: false },
    { attempt: "repair", text: "not json", truncated: false },
  ]);
  assert.equal(failedTurn.stateAfter.plan.threads.length, 0, "the old plan stays");
  assert.equal(failedTurn.stateAfter.plan.lastReplanAttemptStoryPoint, 3);
  assert.equal(
    failedTurn.notices.some((notice) => notice.code === "plan_failed"),
    true,
  );
  const normalFailed = await host2.invoke("GET", `/campaigns/${campaignId2}/turns/${failedAct.turnId}`);
  assert.equal(
    normalFailed.body.turn.notices.some((notice) => notice.code === "plan_failed"),
    false,
  );
  const gmFailed = await host2.invoke("GET", `/campaigns/${campaignId2}/turns/${failedAct.turnId}?gm=1`);
  assert.equal(
    gmFailed.body.gm.notices.some((notice) => notice.code === "plan_failed"),
    true,
  );
  const replanCountAfterFailure = host2.models.calls.chatInputs.filter(
    (call) => kindForSystem(call.messages[0].content) === "replan",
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
    assert.equal(data.stateAfter.plan.lastReplanAttemptStoryPoint, 3);
  }
  const replanCountDuringGap = host2.models.calls.chatInputs.filter(
    (call) => kindForSystem(call.messages[0].content) === "replan",
  ).length;
  assert.equal(replanCountDuringGap, replanCountAfterFailure);
});

test("Replan provider error keeps failed plan call model info on the committed Turn", async (t) => {
  const { chat } = makeChat({
    plan: [responseOk(twoThreadPlan())],
    records: [
      openingRecordsReply(),
      recordsReply({ recap: "Step one." }),
      recordsReply({ recap: "Step two.", closedThreads: ["thread:1", "thread:2"] }),
      recordsReply({ recap: "After failed replan." }),
    ],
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
  const act1 = await commitAct(host, campaignId, "req-replan-provider-1", opening.requestId, {
    kind: "do",
    text: "Step one.",
  });
  const act2 = await commitAct(host, campaignId, "req-replan-provider-2", act1.requestId, {
    kind: "do",
    text: "Step two.",
  });
  const failedAct = await commitAct(host, campaignId, "req-replan-provider-3", act2.requestId, {
    kind: "do",
    text: "Try to replan.",
  });
  const turn = host.documents.peek(failedAct.turnId).data;
  assert.equal(turn.planCall.status, "failed");
  assert.equal(turn.planCall.trigger, "no_thread");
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
        },
      ],
    }),
  ];
  const replanCalls = [];
  const { chat } = makeChat({
    plan: [responseOk(defaultPlan())],
    records: [
      openingRecordsReply(),
      recordsReply({ recap: "Close act.", closedThreads: ["thread:1"] }),
      recordsReply({ recap: "Fail act." }),
      recordsReply({ recap: "Gap 1." }),
      recordsReply({ recap: "Gap 2." }),
      recordsReply({ recap: "Recover act." }),
    ],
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
  const closeAct = await commitAct(host, campaignId, "req-close", opening.requestId, {
    kind: "do",
    text: "Close it.",
  });
  const failAct = await commitAct(host, campaignId, "req-fail", closeAct.requestId, {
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
  assert.equal(recovered.planCall.trigger, "no_thread");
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
    records: [openingRecordsReply(), recordsReply({ recap: "Close act.", closedThreads: ["thread:1"] })],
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
  const closeAct = await commitAct(host, campaignId, "req-close", opening.requestId, {
    kind: "do",
    text: "Close it.",
  });
  const turnsBefore = turnDocuments(host).length;
  const decisionCallsBefore = host.models.calls.chatInputs.filter(
    (call) => kindForSystem(call.messages[0].content) === "decision",
  ).length;
  const started = await startAct(host, campaignId, "req-cancel-replan", closeAct.requestId, {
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
        },
      ],
    }),
  );
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(turnDocuments(host).length, turnsBefore);
  assert.equal(
    host.models.calls.chatInputs.filter((call) => kindForSystem(call.messages[0].content) === "decision")
      .length,
    decisionCallsBefore,
  );
});

test("cold Replan protects open-quest and recent threads, honors the gap, and never runs on regeneration", async (t) => {
  const plan = twoThreadPlan();
  const openingRecords = openingRecordsReply({
    quests: [
      {
        op: "create",
        ref: "new:quest:0",
        title: "Find a boat",
        kind: "main",
        objective: "Get across the river.",
        giver: "new:npc:0",
        threadId: "thread:1",
      },
    ],
  });
  const recordsQueue = [openingRecords];
  for (let index = 1; index <= 5; index += 1) {
    recordsQueue.push(recordsReply({ recap: `Idle ${index}.` }));
  }
  // Act 6 advances thread 2 while delivering the second push to cold thread 1.
  recordsQueue.push(recordsReply({ recap: "Cold act.", advanced: ["thread:2"] }));
  recordsQueue.push(recordsReply({ recap: "Cold failed replan." }));
  recordsQueue.push(recordsReply({ recap: "Cold gap one." }));
  recordsQueue.push(recordsReply({ recap: "Cold gap two." }));
  recordsQueue.push(recordsReply({ recap: "Cold recovered." }));
  const replanInputs = [];
  const replanResponses = [
    // Omits protected thread 1.
    {
      threads: [
        { id: "thread:2", title: "Side thread", objective: "Watch the tide.", lead: "A marked post" },
      ],
    },
    // Repair also omits protected thread 1.
    {
      threads: [
        { id: "thread:2", title: "Side thread", objective: "Watch the tide.", lead: "A marked post" },
      ],
    },
    // Success retains protected thread 1 and revises it.
    {
      threads: [
        {
          id: "thread:1",
          title: "Main revised",
          objective: "Find who closed the locks.",
          lead: "The lock keeper's ledger",
          contact: "The ferryman",
        },
        { id: "thread:2", title: "Side thread", objective: "Watch the tide.", lead: "A marked post" },
      ],
    },
  ];
  const { chat } = makeChat({
    plan: [responseOk(plan)],
    records: recordsQueue,
    replan: [
      (messages) => {
        replanInputs.push(messages);
        const index = Math.min(replanInputs.length - 1, replanResponses.length - 1);
        return responseOk(replanResponses[index]);
      },
    ],
  });
  const host = await createHost(t, { "conn-1": { chat } });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  let head = await openCampaign(host, campaignId);
  for (let index = 1; index <= 5; index += 1) {
    head = await commitAct(host, campaignId, `req-idle-${index}`, head.requestId, {
      kind: "do",
      text: `Idle ${index}.`,
    });
  }
  const coldAct = await commitAct(host, campaignId, "req-cold", head.requestId, {
    kind: "do",
    text: "Cold act.",
  });
  const coldTurn = host.documents.peek(coldAct.turnId).data;
  assert.equal(coldTurn.stateAfter.plan.threads[0].pushes, 2, "thread 1 becomes cold");
  assert.equal(coldTurn.stateAfter.plan.threads[1].lastProgressAct, 6, "thread 2 progressed recently");
  assert.equal(
    coldTurn.stateAfter.quests.some((quest) => quest.threadId === "thread:1"),
    true,
  );

  const failedAct = await commitAct(host, campaignId, "req-cold-failed", coldAct.requestId, {
    kind: "do",
    text: "Try cold replan.",
  });
  const failedTurn = host.documents.peek(failedAct.turnId).data;
  assert.equal(replanInputs.length, 2, "invalid protected-thread draft gets one repair");
  const firstReplanText = replanInputs[0].map((message) => message.content).join("\n");
  assert.match(firstReplanText, /Eligibility reason: a cold thread\./u);
  assert.match(firstReplanText, /Protected thread ids to retain: thread:1, thread:2\./u);
  assert.match(firstReplanText, /Linked open quests:/u);
  assert.match(firstReplanText, /- quest:1: Find a boat \(offered, thread:1\)/u);
  assert.match(firstReplanText, /Recent recaps:/u);
  assert.match(firstReplanText, /Idle 3\./u);
  assert.equal(firstReplanText.includes("- 2: Idle 1."), false, "recaps are limited to about four");
  const recapSection = firstReplanText.split("Recent recaps:\n")[1]?.split("\n\n")[0] ?? "";
  assert.deepEqual(recapSection.split("\n"), [
    "- 4: Idle 3.",
    "- 5: Idle 4.",
    "- 6: Idle 5.",
    "- 7: Cold act.",
  ]);
  assert.match(firstReplanText, /CURRENT PLAYER ACTION \(Do\): Try cold replan\./u);
  assert.match(firstReplanText, /Earlier actions:/u);
  assert.match(firstReplanText, /Do: Idle 5\./u);
  assert.equal(failedTurn.planCall.status, "failed");
  assert.equal(failedTurn.planCall.trigger, "cold");
  assert.equal(failedTurn.stateAfter.plan.lastReplanAttemptStoryPoint, 8);
  assert.equal(failedTurn.stateAfter.plan.threads[0].pushes, 2);

  const gap1 = await commitAct(host, campaignId, "req-cold-gap-1", failedAct.requestId, {
    kind: "do",
    text: "Wait cold one.",
  });
  const gap2 = await commitAct(host, campaignId, "req-cold-gap-2", gap1.requestId, {
    kind: "do",
    text: "Wait cold two.",
  });
  assert.equal(host.documents.peek(gap1.turnId).data.planCall, null);
  assert.equal(host.documents.peek(gap2.turnId).data.planCall, null);
  assert.equal(replanInputs.length, 2, "gap skips make no Replan call");

  const recovered = await commitAct(host, campaignId, "req-cold-recovered", gap2.requestId, {
    kind: "do",
    text: "Recover cold.",
  });
  const recoveredTurn = host.documents.peek(recovered.turnId).data;
  assert.equal(replanInputs.length, 3);
  assert.equal(recoveredTurn.planCall.status, "replanned");
  assert.equal(recoveredTurn.planCall.trigger, "cold");
  assert.equal(recoveredTurn.planCall.failureCode, null);
  assert.equal(recoveredTurn.stateAfter.plan.lastReplanAttemptStoryPoint, null);
  assert.equal(recoveredTurn.stateAfter.plan.threads[0].title, "Main revised");
  assert.equal(recoveredTurn.stateAfter.plan.threads[0].pushes, 0);
  assert.equal(recoveredTurn.stateAfter.plan.threads[1].pushes, 0);
  assert.equal(
    recoveredTurn.stateAfter.quests.some((quest) => quest.threadId === "thread:1"),
    true,
    "protected open quest link stays",
  );

  const replanCallsBeforeRegen = replanInputs.length;
  const regen = await commitRegenerate(
    host,
    campaignId,
    "req-regen-recovered",
    recovered.turnId,
    recovered.requestId,
  );
  const regenTurn = host.documents.peek(regen.turnId).data;
  assert.equal(replanInputs.length, replanCallsBeforeRegen, "regeneration makes no Replan call");
  assert.equal(regenTurn.planCall, null);
  assert.equal(regenTurn.stateAfter.plan.threads[0].title, "Main thread");
  assert.equal(regenTurn.stateAfter.plan.lastReplanAttemptStoryPoint, 8);
  assert.equal(replanInputs.length >= 1, true);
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
    .filter((call) => kindForSystem(call.messages[0].content) === "narrator")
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
    decision: [decisionReply(null), decisionReply(null), decisionCheckReply({ tier: "easy" })],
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
  assert.deepEqual(turn.response.suggestions, []);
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

test("ROLL and Back off suppress push, and cancelling during deciding leaves no Turn", async (t) => {
  let resolveDecision;
  const pendingDecision = new Promise((resolve) => {
    resolveDecision = resolve;
  });
  const { chat } = makeChat({
    plan: [responseOk(defaultPlan())],
    records: [openingRecordsReply(), recordsReply(), recordsReply()],
    decision: [decisionCheckReply({ tier: "easy" }), () => pendingDecision],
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
        (call) =>
          kindForSystem(call.messages[0].content) === "decision" && messagesCharacters(call.messages) > 0,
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
