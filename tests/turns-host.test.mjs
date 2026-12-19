import test from "node:test";
import assert from "node:assert/strict";
import { SAVE_VERSION } from "../src/core/save-version.ts";
import { createHash } from "node:crypto";
import { canonicalJson, canonicalJsonLength } from "../src/core/canonical.ts";
import { CHECK_TIER_TABLE, checkIdFor, rollCheck } from "../src/core/check.ts";
import { RAW_OUTPUT_LIMITS } from "../src/core/limits.ts";
import { createEmptyWorldSnapshot, validateWorldSnapshot } from "../src/core/world.ts";
import { progressNodeFromTurn } from "../src/core/progress.ts";
import { validateTurnDocument } from "../src/core/turn.ts";
import { buildDecisionMessages, fitSideMessages, repairTurn } from "../src/core/prompt.ts";
import {
  CAPACITY_ERROR_MESSAGE,
  GenerationError,
  PLAN_MAX_OUTPUT_TOKENS,
  computeMaxTokens,
  generateWithRepair,
} from "../src/server/generator.ts";
import { waitForCondition } from "./fake-host.mjs";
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
  scriptedChat,
  startAct,
} from "./host-kit.mjs";

const NOW = "2026-12-17T00:00:00.000Z";
const SEED = "0123456789abcdef0123456789abcdef";

function queueChat(queues = {}) {
  const counters = { decision: 0, narrator: 0, records: 0 };
  const chat = (messages, options, callNumber) => {
    const system = messages.find((message) => message.role === "system")?.content ?? "";
    const kind = system.startsWith("You decide one thing only")
      ? "decision"
      : system.startsWith("You are the narrator and game master")
        ? "narrator"
        : system.startsWith("You read one finished turn")
          ? "records"
          : "other";
    const queue = queues[kind];
    if (Array.isArray(queue) && queue.length > 0) {
      const index = counters[kind];
      counters[kind] += 1;
      const item = queue[Math.min(index, queue.length - 1)];
      return typeof item === "function" ? item(messages, options, callNumber) : item;
    }
    if (kind === "decision") return decisionReply(null);
    if (kind === "narrator") {
      const user = [...messages].reverse().find((message) => message.role === "user")?.content ?? "";
      return proseReply(
        /^# Your job\n\nOPENING$/mu.test(user) ? "Rain falls on the river city." : "The ferryman looks up.",
      );
    }
    if (kind === "records") {
      const user = [...messages].reverse().find((message) => message.role === "user")?.content ?? "";
      return /Turn type:\s*opening/u.test(user) ? openingRecordsReply() : recordsReply();
    }
    return undefined;
  };
  return { chat: scriptedChat({ decision: chat, narrator: chat, records: chat }), counters };
}

test("main story flow: Say and Do decisions, Roll and Back off, Ideas by kind, correction, and timing", async (t) => {
  const checkReply = decisionCheckReply({ tier: "easy", pressureId: "pressure:1" });
  const { chat } = queueChat({
    decision: [decisionReply(null), checkReply, decisionCheckReply({ tier: "risky" })],
    narrator: [
      proseReply("Rain falls on the river city."),
      proseReply("You ask about the tide."),
      proseReply("You reach for the gate and stop at the moment of uncertainty."),
      proseReply("The gate swings open."),
      proseReply("You reach again and stop."),
      proseReply("You step back."),
    ],
    records: [
      openingRecordsReply(),
      recordsReply({
        recap: "You ask about the tide.",
        suggestions: [{ kind: "say", text: "The tide is turning." }],
      }),
      recordsReply({
        recap: "You reach for the gate.",
        suggestions: [{ kind: "say", text: "DROP THIS IDEA" }],
      }),
      recordsReply({ recap: "Roll resolves.", suggestions: [{ kind: "do", text: "Push the gate." }] }),
      recordsReply({ recap: "Second attempt." }),
      recordsReply({ recap: "You back off.", suggestions: [{ kind: "say", text: "Walk away." }] }),
    ],
  });
  const host = await createHost(t, { "conn-1": { chat } });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opened = await openCampaign(host, campaignId);
  const opening = host.documents.peek(opened.turnId).data;

  const sayTurn = await commitAct(host, campaignId, "req-say", opened.requestId, {
    kind: "say",
    text: "Ask about the tide.",
  });
  const say = host.documents.peek(sayTurn.turnId).data;
  assert.equal(say.checkDecision.status, "none");
  assert.notEqual(say.checkDecision.model, null);
  assert.equal(say.response.check, undefined);
  assert.equal(say.stateAfter.pendingCheck, null);
  assert.deepEqual(say.response.suggestions, [{ kind: "say", text: "The tide is turning." }]);
  assert.equal(say.records.status, "applied");
  assert.equal(
    say.timing.requestedAt && say.timing.startedAt && say.timing.proseReadyAt ? true : false,
    true,
  );

  const decisionPrompts = host.models.calls.chatInputs
    .filter((call) => call.messages[0].content.startsWith("You decide one thing only"))
    .map((call) => call.messages.map((message) => message.content).join("\n"));
  assert.match(decisionPrompts.at(-1), /Campaign setup:/);
  assert.match(decisionPrompts.at(-1), /Ask about the tide\./);
  assert.match(decisionPrompts.at(-1), /Current records \(use these exact ids/);
  assert.match(decisionPrompts.at(-1), /Rain falls on the river city\./);

  const doTurn = await commitAct(host, campaignId, "req-do", sayTurn.requestId, {
    kind: "do",
    text: "Force the gate.",
  });
  const doTurnData = host.documents.peek(doTurn.turnId).data;
  assert.equal(doTurnData.checkDecision.status, "check");
  assert.notEqual(doTurnData.checkDecision.model, null);
  assert.ok(doTurnData.response.check);
  assert.ok(doTurnData.stateAfter.pendingCheck);
  assert.equal(doTurnData.response.check.id, undefined);
  assert.deepEqual(doTurnData.response.suggestions, [], "Ideas are dropped on an act offering a check");
  const lastNarratorPrompt = host.models.calls.chatInputs
    .filter((call) => call.messages[0].content.startsWith("You are the narrator and game master"))
    .at(-1)
    .messages.map((message) => message.content)
    .join("\n");
  assert.match(lastNarratorPrompt, /ROLL NEEDED: Force the gate/);
  assert.match(lastNarratorPrompt, /PLAYER ACTION \(Do\): Force the gate\./);
  assert.equal(/\b(?:npc|pressure|quest|fact):\d+\b/u.test(lastNarratorPrompt), false);
  assert.equal(
    /[{}]/.test(
      host.models.calls.chatInputs
        .filter((call) => call.messages[0].content.startsWith("You are the narrator and game master"))
        .at(-1).messages[0].content,
    ),
    false,
  );
  const pendingCheck = doTurnData.stateAfter.pendingCheck;
  const recordsPrompt = host.models.calls.chatInputs
    .filter((call) => call.messages[0].content.startsWith("You read one finished turn"))
    .at(-1)
    .messages.map((message) => message.content)
    .join("\n");
  assert.match(recordsPrompt, /A roll is pending; the attempt has not happened yet\. Suggest no Ideas\./);
  assert.match(recordsPrompt, /You reach for the gate and stop at the moment of uncertainty\./);

  const rollTurn = await commitRoll(host, campaignId, "req-roll", doTurn.requestId, pendingCheck.id);
  const rollData = host.documents.peek(rollTurn.turnId).data;
  assert.equal(rollData.checkDecision, null);
  assert.equal(rollData.roll.checkId, pendingCheck.id);
  assert.deepEqual(rollData.roll.dice, pendingCheck.result.dice);
  assert.equal(rollData.roll.band, pendingCheck.result.band);
  assert.equal(rollData.response.check.stake, pendingCheck.offer.stake);
  assert.deepEqual(rollData.response.suggestions, [{ kind: "do", text: "Push the gate." }]);
  const rollPrompt = host.models.calls.chatInputs
    .filter((call) => call.messages[0].content.startsWith("You are the narrator and game master"))
    .at(-1)
    .messages.map((message) => message.content)
    .join("\n");
  assert.match(rollPrompt, /RESULT \(established\): /);
  assert.match(rollPrompt, /Stake: Force the gate/);
  assert.match(rollPrompt, /Do not mention dice\./);

  const doTurn2 = await commitAct(host, campaignId, "req-do-2", rollTurn.requestId, {
    kind: "do",
    text: "Reach again.",
  });
  const doTurn2Data = host.documents.peek(doTurn2.turnId).data;
  const secondPending = doTurn2Data.stateAfter.pendingCheck;
  assert.ok(secondPending);
  const backOffTurn = await commitBackOff(
    host,
    campaignId,
    "req-back-off",
    doTurn2.requestId,
    secondPending.id,
  );
  const backOffData = host.documents.peek(backOffTurn.turnId).data;
  assert.equal(backOffData.checkDecision, null);
  assert.equal(backOffData.response.check, undefined);
  assert.deepEqual(backOffData.response.suggestions, [{ kind: "say", text: "Walk away." }]);
  assert.equal(backOffData.stateAfter.pendingCheck, null);
  const backOffPrompt = host.models.calls.chatInputs
    .filter((call) => call.messages[0].content.startsWith("You are the narrator and game master"))
    .at(-1)
    .messages.map((message) => message.content)
    .join("\n");
  assert.match(
    backOffPrompt,
    /The player pulls back\. Do not resolve the attempt\. Show the moment passing and what it changes\./,
  );

  const callsBeforeCorrection = host.models.calls.chatComplete;
  const corrected = await commitCorrection(host, campaignId, "req-corr", backOffTurn.requestId, [
    { kind: "npc", id: "npc:1", changes: { summary: "Corrected." } },
  ]);
  assert.equal(corrected.status, "committed");
  assert.equal(host.models.calls.chatComplete, callsBeforeCorrection);
  const correctionTurn = host.documents.peek(corrected.turnId).data;
  assert.equal(correctionTurn.model, null);
  assert.equal(correctionTurn.records, null);
  assert.equal(correctionTurn.checkDecision, null);
  assert.equal(correctionTurn.timing.startedAt, null);
  assert.equal(correctionTurn.timing.proseReadyAt, null);
  assert.equal(correctionTurn.timing.requestedAt, correctionTurn.createdAt);

  const finalProgress = host.documents.peek(progressIdFor(campaignId)).data;
  assert.equal(finalProgress.nodes.length, 7);
  assert.equal(opening.stateAfter.npcs[0].knownToPlayer, true);
});

test("Check decision cases cover statuses, notices, repairs, stake guard, and ROLL NEEDED", async (t) => {
  const cases = [
    {
      name: "none",
      decision: [decisionReply(null)],
      status: "none",
      offers: false,
      notice: null,
      rollNeeded: false,
      repair: false,
    },
    {
      name: "check",
      decision: [
        decisionReply({ tier: "easy", stake: "Ask The Guard a question", onCost: "C", onMiss: "M" }),
      ],
      status: "check",
      offers: true,
      notice: null,
      rollNeeded: true,
      repair: false,
    },
    {
      name: "unknown tier",
      decision: [decisionReply({ tier: "legendary", stake: "S", onCost: "C", onMiss: "M" })],
      status: "failed",
      offers: false,
      notice: "check_decision_failed",
      rollNeeded: false,
      repair: false,
    },
    {
      name: "empty text",
      decision: [decisionReply({ tier: "easy", stake: "", onCost: "C", onMiss: "M" })],
      status: "failed",
      offers: false,
      notice: "check_decision_failed",
      rollNeeded: false,
      repair: false,
    },
    {
      name: "pressure id in text",
      decision: [decisionReply({ tier: "easy", stake: "Use pressure:1", onCost: "C", onMiss: "M" })],
      status: "failed",
      offers: false,
      notice: "check_decision_failed",
      rollNeeded: false,
      repair: false,
    },
    {
      name: "inactive pressure link",
      decision: [
        decisionReply({ tier: "easy", stake: "Force", onCost: "C", onMiss: "M", pressureId: "pressure:99" }),
      ],
      status: "check",
      offers: true,
      notice: "check_link_dropped",
      rollNeeded: true,
      repair: false,
      linkDropped: true,
    },
    {
      name: "shape failure repaired",
      decision: [{ content: "{}", finishReason: "stop" }, decisionReply(null)],
      status: "none",
      offers: false,
      notice: null,
      rollNeeded: false,
      repair: true,
    },
    {
      name: "shape failure twice",
      decision: [
        { content: "{}", finishReason: "stop" },
        { content: "{}", finishReason: "stop" },
      ],
      status: "failed",
      offers: false,
      notice: "check_decision_failed",
      rollNeeded: false,
      repair: true,
    },
    {
      name: "provider error",
      decision: [
        () => {
          throw new Error("decision provider failed");
        },
      ],
      status: "failed",
      offers: false,
      notice: "check_decision_failed",
      rollNeeded: false,
      repair: false,
      failureCode: "provider_error",
      modelPresent: true,
    },
    {
      name: "prompt capacity",
      decision: [decisionReply(null)],
      connections: {
        "conn-1": {},
        "conn-records": { maxContext: 300, maxOutputTokens: 1200 },
      },
      distinctRecords: true,
      status: "failed",
      offers: false,
      notice: "check_decision_failed",
      rollNeeded: false,
      repair: false,
      failureCode: "capacity",
      modelPresent: false,
    },
    {
      name: "repair capacity",
      decision: [{ content: "{}", finishReason: "stop" }],
      connections: {
        "conn-1": {},
        "conn-records": { maxContext: 8192, maxOutputTokens: 1200 },
      },
      distinctRecords: true,
      tuneAfterOpening: ({ host, definitions, campaignId, opened }) => {
        const campaignDoc = host.documents.peek(campaignId).data;
        const openingTurn = host.documents.peek(opened.turnId).data;
        const input = {
          kind: "decision",
          campaign: campaignDoc,
          snapshot: openingTurn.stateAfter,
          recentTurns: [{ storyPoint: openingTurn.storyPoint, prose: openingTurn.response.prose }],
          action: { kind: "do", text: "Try the lock." },
        };
        const baseChars = buildDecisionMessages(input).reduce(
          (total, message) => total + message.content.length,
          0,
        );
        const minimal = fitSideMessages(input, { maxCharacters: 0 });
        assert.equal(minimal.ok, false);
        const repairChars =
          minimal.characters +
          repairTurn("decision", "{}", [
            { path: "check", code: "decision.check.missing", message: "Missing check." },
          ]).content.length;
        assert.ok(minimal.characters <= baseChars, "all cuts shrink the first decision prompt");
        const targetBudget = Math.floor((minimal.characters + repairChars) / 2);
        definitions["conn-records"].maxContext = 1200 + Math.ceil(targetBudget / 3);
      },
      status: "failed",
      offers: false,
      notice: "check_decision_failed",
      rollNeeded: false,
      repair: true,
      failureCode: "capacity",
      modelPresent: true,
      expectedRawText: "{}",
    },
  ];
  for (const entry of cases) {
    const { chat } = queueChat({ decision: entry.decision });
    const connections = entry.connections ?? { "conn-1": {} };
    const definitions = {};
    for (const [connectionId, definition] of Object.entries(connections)) {
      definitions[connectionId] = { ...definition, chat };
    }
    const host = await createHost(t, definitions);
    const created = await createCampaign(
      host,
      entry.distinctRecords ? { recordsConnectionId: "conn-records" } : {},
    );
    const campaignId = created.campaign.id;
    const opened = await openCampaign(host, campaignId);
    if (entry.tuneAfterOpening) {
      entry.tuneAfterOpening({ host, definitions, campaignId, opened });
    }
    const started = await startAct(host, campaignId, "req-act", opened.requestId, {
      kind: "do",
      text: "Try the lock.",
    });
    assert.equal(started.status, 202, `${entry.name}: ${JSON.stringify(started.body)}`);
    await waitForCondition(
      () => host.service.jobs.getJob(started.body.jobId)?.status === "committed",
      "decision act commit",
    );
    const turn = host.documents.peek(started.body.turnId).data;
    assert.equal(turn.checkDecision.status, entry.status, entry.name);
    assert.equal(turn.response.check !== undefined, entry.offers, entry.name);
    assert.equal(turn.stateAfter.pendingCheck !== null, entry.offers, entry.name);
    if (entry.failureCode) {
      assert.equal(turn.checkDecision.failureCode, entry.failureCode, entry.name);
    }
    if (entry.modelPresent !== undefined) {
      assert.equal(turn.checkDecision.model !== null, entry.modelPresent, entry.name);
    }
    if (entry.expectedRawText !== undefined) {
      assert.equal(turn.checkDecision.model?.rawOutputs[0]?.attempt, "first", entry.name);
      assert.equal(turn.checkDecision.model?.rawOutputs[0]?.text, entry.expectedRawText, entry.name);
    }
    if (entry.notice) {
      assert.equal(
        turn.notices.some((notice) => notice.code === entry.notice),
        true,
        entry.name,
      );
    }
    if (entry.linkDropped) {
      assert.equal(
        turn.notices.some((notice) => notice.code === "check_link_dropped"),
        true,
      );
      assert.equal(turn.stateAfter.pendingCheck.offer.pressureId, undefined);
    }
    if (entry.status === "failed") {
      assert.equal(
        turn.notices.some((notice) => notice.code === "check_decision_failed"),
        true,
      );
      assert.equal(
        turn.notices.find((notice) => notice.code === "check_decision_failed").message,
        "The GM could not decide on a roll; this action was played without one",
      );
    }
    if (entry.repair) {
      assert.equal(turn.checkDecision.model?.repairAttempted, true, entry.name);
    }
    const narratorCalls = host.models.calls.chatInputs.filter((call) =>
      call.messages[0].content.startsWith("You are the narrator and game master"),
    );
    const lastPrompt = narratorCalls
      .at(-1)
      .messages.map((message) => message.content)
      .join("\n");
    assert.equal(lastPrompt.includes("ROLL NEEDED:"), entry.rollNeeded, entry.name);
  }
});

test("a fresh act with a decision check commits the pending check when Records fails", async (t) => {
  const { chat, counters } = queueChat({
    decision: [decisionCheckReply({ tier: "easy" })],
    narrator: [proseReply("Rain falls."), proseReply("Exact prose. Second sentence.")],
    records: [
      openingRecordsReply(),
      { content: "not json", finishReason: "stop" },
      { content: "not json", finishReason: "stop" },
    ],
  });
  const host = await createHost(t, { "conn-1": { chat } });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opened = await openCampaign(host, campaignId);
  const actTurn = await commitAct(host, campaignId, "req-fail-act", opened.requestId, {
    kind: "do",
    text: "Force the gate.",
  });
  const turn = host.documents.peek(actTurn.turnId).data;
  assert.equal(turn.response.prose, "Exact prose. Second sentence.");
  assert.equal(turn.response.recap, "Exact prose.");
  assert.deepEqual(turn.response.suggestions, []);
  assert.equal(turn.records.status, "failed");
  assert.equal(turn.records.failureCode, "format_invalid");
  assert.notEqual(turn.records.model, null);
  assert.equal(turn.checkDecision.status, "check");
  assert.equal(turn.checkDecision.model.repairAttempted, false);
  assert.ok(turn.response.check);
  assert.ok(turn.stateAfter.pendingCheck);
  assert.equal(turn.stateAfter.pendingCheck.offer.stake, "Force the gate");
  assert.equal(turn.stateAfter.npcs.length, 1, "no prose-derived records applied");
  assert.ok(turn.notices.some((notice) => notice.code === "records_failed"));
  assert.equal(counters.records, 3, "opening records 1 + act records with one repair 2");
  const callsBefore = host.models.calls.chatComplete;
  const replay = await host.invoke("POST", `/campaigns/${campaignId}/turns`, {
    requestId: "req-fail-act",
    expectedHeadRequestId: opened.requestId,
    action: { kind: "do", text: "Force the gate." },
  });
  assert.equal(replay.status, 200, JSON.stringify(replay.body));
  assert.equal(replay.body.status, "committed");
  assert.equal(host.models.calls.chatComplete, callsBefore);
});

test("a Roll Records failure still reveals the result and applies a linked Miss", async (t) => {
  const { chat } = queueChat({
    decision: [decisionCheckReply({ tier: "easy", pressureId: "pressure:1" })],
    narrator: [proseReply("Rain falls."), proseReply("You reach."), proseReply("The miss lands.")],
    records: [
      openingRecordsReply(),
      recordsReply(),
      { content: "not json", finishReason: "stop" },
      { content: "not json", finishReason: "stop" },
    ],
  });
  const host = await createHost(
    t,
    { "conn-1": { chat } },
    { randomSeed: () => "00000000000000000000000000000003", randomUUID: fixedUuidSequence() },
  );
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opened = await openCampaign(host, campaignId);
  const actTurn = await commitAct(host, campaignId, "req-act-miss", opened.requestId, {
    kind: "do",
    text: "Force the gate.",
  });
  const act = host.documents.peek(actTurn.turnId).data;
  const pending = act.stateAfter.pendingCheck;
  assert.equal(pending.result.band, "miss");
  const rollTurn = await commitRoll(host, campaignId, "req-roll-miss", actTurn.requestId, pending.id);
  const roll = host.documents.peek(rollTurn.turnId).data;
  assert.equal(roll.response.prose, "The miss lands.");
  assert.equal(roll.response.recap, "The miss lands.");
  assert.deepEqual(roll.response.suggestions, []);
  assert.equal(roll.records.status, "failed");
  assert.deepEqual(roll.roll.dice, pending.result.dice);
  assert.equal(roll.roll.total, pending.result.total);
  assert.equal(roll.roll.band, "miss");
  assert.equal(roll.response.check.stake, pending.offer.stake);
  assert.equal(roll.stateAfter.pressures[0].clock.filled, 1);
  assert.ok(roll.notices.some((notice) => notice.code === "records_failed"));

  const regen = await commitRegenerate(
    host,
    campaignId,
    "req-regen-roll",
    rollTurn.turnId,
    rollTurn.requestId,
  );
  const regenTurn = host.documents.peek(regen.turnId).data;
  assert.equal(regenTurn.request.regenerateTargetRequestId, roll.requestId);
  assert.deepEqual(regenTurn.roll, roll.roll);
  assert.equal(regenTurn.response.check.stake, roll.response.check.stake);
  assert.equal(regenTurn.stateAfter.rngKey, roll.stateAfter.rngKey);
});

test("Records failure during regeneration keeps copied move, Roll or Back off facts, check, and key", async (t) => {
  for (const targetKind of ["roll", "back_off"]) {
    const { chat } = queueChat({
      decision: [
        decisionReply(null),
        decisionReply(null),
        decisionReply(null),
        decisionCheckReply({ tier: "easy", pressureId: "pressure:1" }),
      ],
      narrator: [
        proseReply("Rain falls on the river city."),
        proseReply("Act one."),
        proseReply("Act two."),
        proseReply("Act three."),
        proseReply("Act four."),
        proseReply("The resolving turn."),
        proseReply(`Regenerated ${targetKind} prose.`),
      ],
      records: [
        openingRecordsReply(),
        recordsReply({ recap: "Act one.", advanced: ["thread:1"] }),
        recordsReply({ recap: "Act two.", advanced: ["thread:1"] }),
        recordsReply({ recap: "Act three.", advanced: ["thread:1"] }),
        recordsReply({ recap: "Act four." }),
        { content: "not json", finishReason: "stop" },
      ],
    });
    const host = await createHost(t, { "conn-1": { chat } });
    const created = await createCampaign(host);
    const campaignId = created.campaign.id;
    const opened = await openCampaign(host, campaignId);
    let head = opened;
    for (let index = 1; index <= 3; index += 1) {
      const turn = await commitAct(host, campaignId, `req-act-${index}`, head.requestId, {
        kind: "say",
        text: `Step ${index}.`,
      });
      head = turn;
    }
    const offering = await commitAct(host, campaignId, "req-act-4", head.requestId, {
      kind: "do",
      text: "Force the gate.",
    });
    const offeringTurn = host.documents.peek(offering.turnId).data;
    assert.ok(offeringTurn.stateAfter.pendingCheck, targetKind);
    assert.equal(offeringTurn.stateAfter.pendingMove?.deliveries, 1, targetKind);
    const pending = offeringTurn.stateAfter.pendingCheck;
    const target =
      targetKind === "roll"
        ? await commitRoll(host, campaignId, "req-target", offering.requestId, pending.id)
        : await commitBackOff(host, campaignId, "req-target", offering.requestId, pending.id);
    const targetTurn = host.documents.peek(target.turnId).data;
    assert.equal(targetTurn.records.status, "failed", targetKind);
    assert.equal(targetTurn.move?.outcome, "offscreen", targetKind);
    assert.equal(targetTurn.move?.delivery, 2, targetKind);
    if (targetKind === "roll") {
      assert.ok(targetTurn.roll, targetKind);
    } else {
      assert.deepEqual(targetTurn.backOff, { checkId: pending.id }, targetKind);
      assert.equal(targetTurn.roll, null, targetKind);
    }
    const regen = await commitRegenerate(
      host,
      campaignId,
      "req-regen-target",
      target.turnId,
      target.requestId,
    );
    const regenTurn = host.documents.peek(regen.turnId).data;
    assert.equal(regenTurn.request.regenerateTargetRequestId, target.requestId, targetKind);
    assert.equal(regenTurn.response.prose, `Regenerated ${targetKind} prose.`, targetKind);
    assert.equal(regenTurn.response.recap, `Regenerated ${targetKind} prose.`, targetKind);
    assert.deepEqual(regenTurn.response.suggestions, [], targetKind);
    assert.equal(regenTurn.records.status, "failed", targetKind);
    assert.deepEqual(regenTurn.move, targetTurn.move, targetKind);
    assert.equal(regenTurn.stateAfter.rngKey, targetTurn.stateAfter.rngKey, targetKind);
    assert.deepEqual(regenTurn.stateAfter.pendingCheck, null, targetKind);
    assert.deepEqual(
      regenTurn.stateAfter.pressures.map((pressure) => pressure.clock),
      targetTurn.stateAfter.pressures.map((pressure) => pressure.clock),
      targetKind,
    );
    if (targetKind === "roll") {
      assert.deepEqual(regenTurn.roll, targetTurn.roll, targetKind);
      assert.deepEqual(regenTurn.response.check, targetTurn.response.check, targetKind);
      assert.deepEqual(regenTurn.backOff, null, targetKind);
    } else {
      assert.deepEqual(regenTurn.backOff, targetTurn.backOff, targetKind);
      assert.equal(regenTurn.response.check, undefined, targetKind);
      assert.equal(regenTurn.roll, null, targetKind);
    }
  }
});

test("act regeneration copies the stored check or its absence and skips the decision call", async (t) => {
  const { chat, counters } = queueChat({
    decision: [decisionReply(null), decisionCheckReply({ tier: "risky" })],
    narrator: [
      proseReply("Rain falls."),
      proseReply("Plain prose."),
      proseReply("Regenerated plain prose."),
      proseReply("Original offer prose."),
      proseReply("Regenerated prose."),
    ],
    records: [
      openingRecordsReply(),
      recordsReply({ recap: "Plain recap." }),
      recordsReply({ recap: "Regenerated plain prose." }),
      recordsReply({ recap: "Original recap." }),
      { content: "not json", finishReason: "stop" },
      { content: "not json", finishReason: "stop" },
    ],
  });
  const host = await createHost(t, { "conn-1": { chat } });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opened = await openCampaign(host, campaignId);

  const plainAct = await commitAct(host, campaignId, "req-act-plain", opened.requestId, {
    kind: "say",
    text: "Ask.",
  });
  const plainTarget = host.documents.peek(plainAct.turnId).data;
  assert.equal(plainTarget.response.check, undefined);
  assert.equal(plainTarget.stateAfter.pendingCheck, null);
  const decisionCallsBeforePlainRegen = counters.decision;
  assert.equal(decisionCallsBeforePlainRegen, 1);
  const plainRegen = await commitRegenerate(
    host,
    campaignId,
    "req-regen-plain",
    plainAct.turnId,
    plainAct.requestId,
  );
  const plainRegenTurn = host.documents.peek(plainRegen.turnId).data;
  assert.equal(counters.decision, decisionCallsBeforePlainRegen, "regeneration skips the decision call");
  assert.equal(plainRegenTurn.request.regenerateTargetRequestId, plainTarget.requestId);
  assert.equal(plainRegenTurn.response.prose, "Regenerated plain prose.");
  assert.equal(plainRegenTurn.checkDecision.status, "copied");
  assert.equal(plainRegenTurn.checkDecision.model, null);
  assert.equal(plainRegenTurn.checkDecision.failureCode, null);
  assert.equal(plainRegenTurn.response.check, undefined, "the sibling adds no check");
  assert.equal(plainRegenTurn.stateAfter.pendingCheck, null, "the sibling has no pending check");

  const actTurn = await commitAct(host, campaignId, "req-act-check", plainRegen.requestId, {
    kind: "do",
    text: "Force the gate.",
  });
  const target = host.documents.peek(actTurn.turnId).data;
  const decisionCallsBefore = counters.decision;
  assert.equal(decisionCallsBefore, 2);
  const regen = await commitRegenerate(host, campaignId, "req-regen-act", actTurn.turnId, actTurn.requestId);
  const regenTurn = host.documents.peek(regen.turnId).data;
  assert.equal(counters.decision, decisionCallsBefore, "regeneration skips the decision call");
  assert.equal(regenTurn.request.regenerateTargetRequestId, target.requestId);
  assert.equal(regenTurn.response.prose, "Regenerated prose.");
  assert.equal(regenTurn.response.recap, "Regenerated prose.");
  assert.deepEqual(regenTurn.response.suggestions, []);
  assert.equal(regenTurn.checkDecision.status, "copied");
  assert.equal(regenTurn.checkDecision.model, null);
  assert.equal(regenTurn.checkDecision.failureCode, null);
  assert.deepEqual(regenTurn.stateAfter.pendingCheck, target.stateAfter.pendingCheck);
  assert.equal(regenTurn.response.check.stake, target.response.check.stake);
  assert.equal(regenTurn.records.status, "failed");
  assert.equal(regenTurn.stateAfter.rngKey, target.stateAfter.rngKey);
  assert.ok(regenTurn.notices.some((notice) => notice.code === "records_failed"));
});

test("a Records reducer failure takes the prose fallback with the parent records intact", async (t) => {
  const snapshot = createEmptyWorldSnapshot({
    rngKey: SEED,
    storyPoint: 1,
    rulesVersion: SAVE_VERSION,
  });
  snapshot.plan = {
    hook: "A hidden truth.",
    opening: "The dock at dawn.",
    threads: [
      {
        id: "thread:1",
        title: "Open the river",
        objective: "Find the key.",
        lead: "The ledger",
        secret: "The guild holds it.",
        turn: "The ledger names the guild.",
        conclusion: "The guild offers a bargain for the key.",
        stage: "open",
        stageAct: 0,
        lastPushAct: 0,
        conclusionDeliveredAct: 0,
        lastProgressStoryPoint: 0,
        lastProgressAct: 0,
        pushes: 0,
        inPlay: false,
      },
    ],
    idleActs: 0,
    actCount: 0,
    lastReplanAttemptStoryPoint: null,
    chapter: 1,
    chapterStartAct: 0,
    mainVacant: false,
    pendingChapterEnd: null,
    closingDirectionAct: 0,
    closingOpportunities: 0,
    mainConclusionDue: false,
  };
  snapshot.counters.thread = 1;
  snapshot.scene = { location: "The dock", presentIds: [] };
  snapshot.npcs = Array.from({ length: 60 }, (_, index) => ({
    id: `npc:${index + 1}`,
    name: "N".repeat(80),
    knownToPlayer: true,
    role: "r".repeat(120),
    summary: "s".repeat(600),
    appearance: "a".repeat(600),
    speech: "p".repeat(200),
    want: "w".repeat(300),
    nextAction: "n".repeat(300),
    status: "active",
  }));
  snapshot.counters.npc = 60;
  snapshot.facts = [];
  snapshot.counters.fact = 0;
  while (snapshot.facts.length < 119) {
    const index = snapshot.facts.length + 1;
    snapshot.facts.push({ id: `fact:${index}`, text: "f".repeat(300), kind: "condition", status: "active" });
    snapshot.counters.fact = index;
    const length = canonicalJsonLength(snapshot);
    if (length >= 159850) {
      const over = length - 159950;
      if (over > 0) {
        const fact = snapshot.facts.at(-1);
        fact.text = "f".repeat(Math.max(1, fact.text.length - over - 5));
      }
      break;
    }
  }
  assert.ok(canonicalJsonLength(snapshot) > 160000 - 360);
  const validatedSnapshot = validateWorldSnapshot(snapshot);
  assert.equal(validatedSnapshot.ok, true, JSON.stringify(validatedSnapshot.errors));
  assert.ok(canonicalJsonLength(validatedSnapshot.value) < 160000);

  const openingRequest = {
    kind: "opening",
    parentRequestId: null,
    expectedHeadRequestId: null,
    regenerateTargetRequestId: null,
    action: null,
  };
  const model = {
    modelName: "fixture",
    providerImplementation: "fixture",
    usage: { promptTokens: null, outputTokens: null, reasoningTokens: null },
    latencyMs: 0,
    finishReason: "stop",
    repairAttempted: false,
    repairSucceeded: false,
    promptCharacters: 100,
    rawOutputs: [],
  };
  const openingTurn = {
    schemaVersion: SAVE_VERSION,
    id: "tavola:turn:00000000-0000-4000-8000-000000000002",
    campaignId: "tavola:campaign:00000000-0000-4000-8000-000000000001",
    parentId: null,
    kind: "opening",
    requestId: "req-seed-open",
    requestHash: createHash("sha256").update(canonicalJson(openingRequest)).digest("hex"),
    request: openingRequest,
    storyPoint: 1,
    rulesVersion: SAVE_VERSION,
    response: { prose: "Opening.", recap: "Opening.", suggestions: [] },
    roll: null,
    backOff: null,
    move: null,
    operations: {
      npcs: [],
      quests: [],
      facts: [],
      pressures: [],
      threads: { advanced: [], closed: [] },
    },
    notices: [],
    model,
    records: { status: "applied", model, failureCode: null },
    checkDecision: null,
    planCall: { status: "created", trigger: "opening", model, failureCode: null },
    push: null,
    direction: null,
    chapterEnd: null,
    chapterCard: null,
    chapterReplanCopy: null,
    timing: { requestedAt: NOW, startedAt: NOW, proseReadyAt: NOW },
    stateAfter: validatedSnapshot.value,
    createdAt: NOW,
  };
  const validatedOpening = validateTurnDocument(openingTurn, { errorLimit: 2 });
  assert.equal(validatedOpening.ok, true, JSON.stringify(validatedOpening.errors));

  const { chat } = queueChat({
    decision: [decisionReply(null)],
    narrator: [proseReply("The record overflows. Extra.")],
    records: [
      recordsReply({
        recap: "The record overflows.",
        scene: { location: "The dock" },
        facts: [{ op: "add", text: "x".repeat(300), kind: "condition" }],
      }),
    ],
  });
  const host = await createHost(t, { "conn-1": { chat } });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  openingTurn.campaignId = campaignId;
  validatedOpening.value.campaignId = campaignId;
  const progressId = progressIdFor(campaignId);
  const openingRecord = await host.documents.store.create({
    id: openingTurn.id,
    packageId: "tavola",
    kind: "turn",
    name: openingTurn.id,
    description: "",
    data: validatedOpening.value,
    createdAt: NOW,
    updatedAt: NOW,
  });
  void openingRecord;
  await host.documents.store.create({
    id: progressId,
    packageId: "tavola",
    kind: "progress",
    name: progressId,
    description: "",
    data: {
      schemaVersion: SAVE_VERSION,
      campaignId,
      headTurnId: openingTurn.id,
      nodes: [progressNodeFromTurn(validatedOpening.value)],
      inflight: null,
      interrupted: [],
      turnLost: null,
    },
    createdAt: NOW,
    updatedAt: NOW,
  });
  const actTurn = await commitAct(host, campaignId, "req-overflow", "req-seed-open", {
    kind: "do",
    text: "Add a memory.",
  });
  const turn = host.documents.peek(actTurn.turnId).data;
  assert.equal(turn.response.prose, "The record overflows. Extra.");
  assert.equal(turn.response.recap, "The record overflows.");
  assert.deepEqual(turn.response.suggestions, []);
  assert.equal(turn.records.status, "failed");
  assert.equal(turn.records.failureCode, "snapshot_over_budget");
  assert.notEqual(turn.records.model, null);
  assert.ok(turn.notices.some((notice) => notice.code === "records_failed"));
  assert.equal(turn.stateAfter.facts.length, validatedSnapshot.value.facts.length);
  assert.deepEqual(turn.operations.facts, []);
});

test("an out-of-order clock still commits and records actual timing", async (t) => {
  let clock = Date.parse("2026-12-17T10:00:00.000Z");
  const chat = scriptedChat({
    narrator: () => {
      const reply = proseReply("Rain falls.");
      clock -= 60 * 60 * 1000;
      return reply;
    },
    records: () => {
      const reply = openingRecordsReply();
      clock -= 60 * 60 * 1000;
      return reply;
    },
  });
  const host = await createHost(t, { "conn-1": { chat } }, { now: () => new Date(clock++).toISOString() });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opened = await openCampaign(host, campaignId);
  const turn = host.documents.peek(opened.turnId).data;
  for (const key of ["requestedAt", "startedAt", "proseReadyAt"]) {
    assert.equal(Number.isNaN(Date.parse(turn.timing[key])), false, key);
  }
  assert.ok(Date.parse(turn.timing.proseReadyAt) <= Date.parse(turn.timing.startedAt));
  assert.equal(Number.isNaN(Date.parse(turn.createdAt)), false);
  const corrected = await commitCorrection(host, campaignId, "req-corr-clock", opened.requestId, [
    { kind: "npc", id: "npc:1", changes: { summary: "Clock test." } },
  ]);
  const correction = host.documents.peek(corrected.turnId).data;
  assert.equal(correction.timing.startedAt, null);
  assert.equal(correction.timing.proseReadyAt, null);
  assert.equal(correction.timing.requestedAt, correction.createdAt);
});

test("cancel during deciding aborts a fresh act and clears the marker", async (t) => {
  let resolveDecision;
  const decisionPending = new Promise((resolve) => {
    resolveDecision = resolve;
  });
  const { chat } = queueChat({
    decision: [() => decisionPending],
    narrator: [proseReply("Rain falls."), proseReply("Late.")],
    records: [openingRecordsReply()],
  });
  const host = await createHost(t, { "conn-1": { chat } });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opened = await openCampaign(host, campaignId);
  const started = await startAct(host, campaignId, "req-cancel-deciding", opened.requestId, {
    kind: "do",
    text: "Try.",
  });
  assert.equal(started.status, 202);
  await waitForCondition(() => host.models.calls.chatComplete >= 3, "decision call");
  const phase = await host.invoke("GET", `/jobs/${started.body.jobId}`);
  assert.equal(phase.body.phase, "deciding");
  const cancel = await host.invoke("POST", `/jobs/${started.body.jobId}/cancel`);
  assert.equal(cancel.status, 200, JSON.stringify(cancel.body));
  assert.equal(cancel.body.status, "cancelled");
  await waitForCondition(
    () => host.documents.peek(progressIdFor(campaignId)).data.inflight === null,
    "inflight clear after cancel",
  );
  assert.equal(host.documents.peek(progressIdFor(campaignId)).data.inflight, null);
  resolveDecision(decisionReply(null));
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal([...host.documents.records.values()].filter((record) => record.kind === "turn").length, 1);
});

test("Store raw model output defaults on, saves through PATCH, and off stores no raw output", async (t) => {
  const { chat } = queueChat({});
  const host = await createHost(t, { "conn-1": { chat } });
  const created = await createCampaign(host);
  assert.equal(created.campaign.storeRawModelOutput, true, "new campaigns default the setting on");
  const patched = await host.invoke("PATCH", `/campaigns/${created.campaign.id}`, {
    expectedRevision: created.revision,
    storeRawModelOutput: false,
  });
  assert.equal(patched.status, 200, JSON.stringify(patched.body));
  assert.equal(patched.body.campaign.storeRawModelOutput, false);
  const campaignId = created.campaign.id;
  const opened = await openCampaign(host, campaignId);
  const opening = host.documents.peek(opened.turnId).data;
  assert.deepEqual(opening.planCall.model.rawOutputs, []);
  assert.deepEqual(opening.model.rawOutputs, []);
  assert.deepEqual(opening.records.model.rawOutputs, []);
  const act = await commitAct(host, campaignId, "req-raw-off", opened.requestId, {
    kind: "say",
    text: "Ask about the lock.",
  });
  const turn = host.documents.peek(act.turnId).data;
  assert.deepEqual(turn.checkDecision.model.rawOutputs, []);
  assert.deepEqual(turn.model.rawOutputs, []);
  assert.deepEqual(turn.records.model.rawOutputs, []);
  const badPatch = await host.invoke("PATCH", `/campaigns/${campaignId}`, {
    expectedRevision: patched.body.revision,
    storeRawModelOutput: "no",
  });
  assert.equal(badPatch.status, 400);
});

test("act calls capture raw output per call and long text keeps the cap and marker", async (t) => {
  let narratorCalls = 0;
  const longProse = "x".repeat(RAW_OUTPUT_LIMITS.maxCodePoints + 500);
  const decision = decisionReply(null);
  const { chat } = queueChat({
    decision: [decision],
    narrator: [
      () => {
        narratorCalls += 1;
        return proseReply(narratorCalls === 1 ? "Rain falls on the river city." : longProse);
      },
    ],
    records: [openingRecordsReply(), recordsReply({ recap: "The ferryman answers." })],
  });
  const host = await createHost(t, { "conn-1": { chat } });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opened = await openCampaign(host, campaignId);
  const act = await commitAct(host, campaignId, "req-raw-act", opened.requestId, {
    kind: "say",
    text: "Ask about the lock.",
  });
  const turn = host.documents.peek(act.turnId).data;
  assert.deepEqual(turn.checkDecision.model.rawOutputs, [
    { attempt: "first", text: decision.content, truncated: false },
  ]);
  assert.equal(turn.model.rawOutputs.length, 1);
  assert.equal(turn.model.rawOutputs[0].attempt, "first");
  assert.equal(turn.model.rawOutputs[0].truncated, true);
  assert.equal(turn.response.prose, longProse, "story prose is not truncated for raw output");
  assert.equal([...turn.model.rawOutputs[0].text].length, RAW_OUTPUT_LIMITS.maxCodePoints);
  assert.equal(turn.model.rawOutputs[0].text.endsWith(RAW_OUTPUT_LIMITS.marker), true);
  assert.equal(turn.records.model.rawOutputs.length, 1);
  assert.equal(turn.records.model.rawOutputs[0].attempt, "first");
  assert.match(turn.records.model.rawOutputs[0].text, /"recap":"The ferryman answers\."/u);
});

test("repair prompt fit failures after a first response keep first attempt raw output", async () => {
  const rawFirst = "RAW_FIRST_ATTEMPT";
  const rows = [
    {
      name: "buildRepairMessages throws capacity",
      fitRepairTrimmed: false,
      buildRepairMessages: () => {
        throw new GenerationError("capacity", CAPACITY_ERROR_MESSAGE);
      },
    },
    {
      name: "repair prompt fit trims",
      fitRepairTrimmed: true,
      buildRepairMessages: () => [{ role: "user", content: "repair prompt" }],
    },
  ];
  for (const row of rows) {
    let fitCalls = 0;
    const model = {
      name: "FakeProvider",
      connectionId: "conn-1",
      model: "fake-model",
      maxContext: 20000,
      maxOutputTokens: 8192,
      chatComplete: async () => ({ content: rawFirst, finishReason: "stop" }),
      fitContext: (messages, options) => {
        fitCalls += 1;
        const trimmed = fitCalls > 1 && row.fitRepairTrimmed;
        return {
          messages,
          maxTokens: options?.maxTokens,
          estimatedTokensBefore: 100,
          estimatedTokensAfter: trimmed ? 90 : 100,
          trimmed,
        };
      },
    };
    await assert.rejects(
      generateWithRepair({
        model,
        signal: new AbortController().signal,
        captureRawOutput: true,
        buildFirstMessages: () => [{ role: "user", content: "first prompt" }],
        buildRepairMessages: () => row.buildRepairMessages(),
        evaluate: () => ({
          ok: false,
          failure: "format",
          formatErrors: [{ path: "", code: "test", message: "Test failure." }],
          semanticErrors: [],
          repairIssues: [{ path: "", code: "test", message: "Test failure." }],
        }),
      }),
      (error) => {
        assert.equal(error instanceof GenerationError, true, row.name);
        assert.equal(error.code, "capacity", row.name);
        assert.equal(error.message, CAPACITY_ERROR_MESSAGE, row.name);
        assert.equal(error.metrics?.repairAttempted, true, row.name);
        assert.deepEqual(
          error.metrics?.rawOutputs,
          [{ attempt: "first", text: rawFirst, truncated: false }],
          row.name,
        );
        return true;
      },
    );
  }
});

test("per-call output cap raises only that call's limit and unknown-context budget", async () => {
  assert.equal(computeMaxTokens(null), 8192);
  assert.equal(computeMaxTokens(null, PLAN_MAX_OUTPUT_TOKENS), PLAN_MAX_OUTPUT_TOKENS);
  assert.equal(computeMaxTokens(8192, PLAN_MAX_OUTPUT_TOKENS), 8192);
  const run = async (outputTokenCap, estimatedTokensBefore) => {
    const fitMaxTokens = [];
    const chatMaxTokens = [];
    const model = {
      name: "FakeProvider",
      connectionId: "conn-1",
      model: "fake-model",
      maxContext: null,
      maxOutputTokens: null,
      fitContext: (messages, options) => {
        fitMaxTokens.push(options?.maxTokens);
        return {
          messages,
          maxTokens: options?.maxTokens,
          estimatedTokensBefore,
          estimatedTokensAfter: estimatedTokensBefore,
          trimmed: false,
        };
      },
      chatComplete: async (_messages, options) => {
        chatMaxTokens.push(options?.maxTokens);
        return { content: "{}", finishReason: "stop" };
      },
    };
    const outcome = await generateWithRepair({
      model,
      signal: new AbortController().signal,
      ...(outputTokenCap === undefined ? {} : { outputTokenCap }),
      buildFirstMessages: () => [{ role: "user", content: "first prompt" }],
      buildRepairMessages: () => [{ role: "user", content: "repair prompt" }],
      evaluate: () => ({ ok: true, value: "ok", semanticErrors: [] }),
    });
    return { outcome, fitMaxTokens, chatMaxTokens };
  };

  const plan = await run(PLAN_MAX_OUTPUT_TOKENS, 8000);
  assert.equal(plan.outcome.result, "ok");
  assert.deepEqual(plan.fitMaxTokens, [16384]);
  assert.deepEqual(plan.chatMaxTokens, [16384]);
  await assert.rejects(
    run(PLAN_MAX_OUTPUT_TOKENS, 8001),
    (error) => error instanceof GenerationError && error.code === "capacity",
  );

  const turnCall = await run(undefined, 8000);
  assert.deepEqual(turnCall.fitMaxTokens, [8192]);
  assert.deepEqual(turnCall.chatMaxTokens, [8192]);
  await assert.rejects(
    run(undefined, 8001),
    (error) => error instanceof GenerationError && error.code === "capacity",
  );
});
