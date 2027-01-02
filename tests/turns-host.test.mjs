import test from "node:test";
import assert from "node:assert/strict";
import { SAVE_VERSION } from "../src/core/save-version.ts";
import { sha256 } from "./hash.mjs";
import { callKindOf, decisionCalls, narratorCalls, waitForCondition, waitForJob } from "./fake-host.mjs";
import { canonicalJson, canonicalJsonLength } from "../src/core/canonical.ts";
import { CHECK_TIER_TABLE, checkIdFor, rollCheck } from "../src/core/check.ts";
import { RAW_OUTPUT_LIMITS } from "../src/core/limits.ts";
import { createEmptyWorldSnapshot, validateWorldSnapshot } from "../src/core/world.ts";
import { progressNodeFromTurn } from "../src/core/progress.ts";
import { validateTurnDocument } from "../src/core/turn.ts";
import { validateRecordsResponse } from "../src/core/response.ts";
import { extractJsonObject } from "../src/core/result.ts";
import {
  buildDecisionMessages,
  estimatePromptTokens,
  fitSideMessages,
  NARRATOR_PROMPT_CAPACITY_MESSAGE,
  repairTurn,
} from "../src/core/prompt.ts";
import { planOutputTokenCap, promptTokenBudget, recordsOutputTokenCap } from "../src/core/prompt-base.ts";
import { RULES } from "../src/core/rules.ts";
import {
  CAPACITY_ERROR_MESSAGE,
  GenerationError,
  PLAN_MAX_OUTPUT_TOKENS,
  REPAIR_FIT_ERROR_MESSAGE,
  computeMaxTokens,
  generateWithRepair,
} from "../src/server/generator.ts";
import { TurnPipeline } from "../src/server/turns.ts";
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
  responseOk,
  scriptedChat,
  startAct,
  startBackOff,
  startRegenerate,
  startRoll,
} from "./host-kit.mjs";

const NOW = "2026-12-17T00:00:00.000Z";
const SEED = "0123456789abcdef0123456789abcdef";

function queueChat(queues = {}) {
  const counters = { decision: 0, narrator: 0, records: 0 };
  const chat = (messages, options, callNumber) => {
    const kind = callKindOf(messages);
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
  const checkReply = decisionCheckReply({ tier: "risky", pressureId: "pressure:1" });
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

  const decisionPrompts = decisionCalls(host).map((call) =>
    call.messages.map((message) => message.content).join("\n"),
  );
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
  const doDecisionPrompt = decisionCalls(host)
    .at(-1)
    .messages.map((message) => message.content)
    .join("\n");
  assert.match(
    doDecisionPrompt,
    /Turn 2:\nPLAYER ACTION \(Say\): Ask about the tide\.\nYou ask about the tide\./,
  );
  const lastNarratorPrompt = narratorCalls(host)
    .at(-1)
    .messages.map((message) => message.content)
    .join("\n");
  assert.match(lastNarratorPrompt, /ROLL NEEDED: Force the gate/);
  assert.match(lastNarratorPrompt, /PLAYER ACTION \(Do\): Force the gate\./);
  assert.equal(/\b(?:npc|pressure|quest|fact):\d+\b/u.test(lastNarratorPrompt), false);
  assert.equal(/[{}]/.test(narratorCalls(host).at(-1).messages[0].content), false);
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
  const rollPrompt = narratorCalls(host)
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
  const backOffPrompt = narratorCalls(host)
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
      decision: [decisionReply({ tier: "risky", stake: "Ask The Guard a question", onMiss: "M" })],
      status: "check",
      offers: true,
      notice: null,
      rollNeeded: true,
      repair: false,
    },
    {
      name: "unknown tier",
      decision: [decisionReply({ tier: "legendary", stake: "S", onMiss: "M" })],
      status: "failed",
      offers: false,
      notice: "check_decision_failed",
      rollNeeded: false,
      repair: false,
    },
    {
      name: "empty text",
      decision: [decisionReply({ tier: "risky", stake: "", onMiss: "M" })],
      status: "failed",
      offers: false,
      notice: "check_decision_failed",
      rollNeeded: false,
      repair: false,
    },
    {
      name: "pressure id in text",
      decision: [decisionReply({ tier: "risky", stake: "Use pressure:1", onMiss: "M" })],
      status: "failed",
      offers: false,
      notice: "check_decision_failed",
      rollNeeded: false,
      repair: false,
    },
    {
      name: "inactive pressure link",
      decision: [decisionReply({ tier: "risky", stake: "Force", onMiss: "M", pressureId: "pressure:99" })],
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
        const baseTokens = estimatePromptTokens(buildDecisionMessages(input));
        const minimal = fitSideMessages(input, { maxTokens: 0 });
        assert.equal(minimal.ok, false);
        const repairTokens = estimatePromptTokens([
          repairTurn("decision", "{}", [
            { path: "check", code: "decision.check.missing", message: "Missing check." },
          ]),
        ]);
        assert.ok(minimal.tokens <= baseTokens, "all cuts shrink the first decision prompt");
        const targetBudget = Math.floor((minimal.tokens + minimal.tokens + repairTokens) / 2);
        assert.ok(targetBudget < minimal.tokens + repairTokens, "repair prompt stays over the tuned budget");
        definitions["conn-records"].maxContext = 1200 + 600 + targetBudget;
      },
      status: "failed",
      offers: false,
      notice: "check_decision_failed",
      rollNeeded: false,
      repair: false,
      failureCode: "format_invalid",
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
    if (entry.repair !== undefined) {
      assert.equal(turn.checkDecision.model?.repairAttempted ?? false, entry.repair, entry.name);
    }
    const lastPrompt = narratorCalls(host)
      .at(-1)
      .messages.map((message) => message.content)
      .join("\n");
    assert.equal(lastPrompt.includes("ROLL NEEDED:"), entry.rollNeeded, entry.name);
  }
});

test("a fresh act with a decision check commits the pending check when Records fails", async (t) => {
  const { chat, counters } = queueChat({
    decision: [decisionCheckReply({ tier: "risky" })],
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
    decision: [decisionCheckReply({ tier: "risky", pressureId: "pressure:1" })],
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
  assert.ok(roll.response.suggestions.length > 0, "Roll Records failure provides fallback Ideas");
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
        decisionCheckReply({ tier: "risky", pressureId: "pressure:1" }),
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
        recordsReply({ recap: "Act three." }),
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
    assert.ok(regenTurn.response.suggestions.length > 0, `${targetKind}: fallback Ideas`);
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
        addedAct: 0,
        pushes: 0,
        inPlay: false,
      },
    ],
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
    snapshot.facts.push({
      id: `fact:${index}`,
      text: "f".repeat(300),
      kind: "condition",
      status: "active",
      due: null,
      dueShownStoryPoint: null,
    });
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
    promptTokenBudget: null,
    promptCuts: [],
    rawOutputs: [],
  };
  const openingTurn = {
    schemaVersion: SAVE_VERSION,
    id: "tavola:turn:00000000-0000-4000-8000-000000000002",
    campaignId: "tavola:campaign:00000000-0000-4000-8000-000000000001",
    parentId: null,
    kind: "opening",
    requestId: "req-seed-open",
    requestHash: sha256(canonicalJson(openingRequest)),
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
      turnAnnotations: [],
      lines: [],
      activeLineId: null,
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
  assert.ok(turn.response.suggestions.length > 0, "Records failure provides fallback Ideas");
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
    let chatCalls = 0;
    const model = {
      name: "FakeProvider",
      connectionId: "conn-1",
      model: "fake-model",
      maxContext: 20000,
      maxOutputTokens: 8192,
      chatComplete: async () => {
        chatCalls += 1;
        return { content: rawFirst, finishReason: "stop" };
      },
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
        assert.equal(error.code, "format_invalid", row.name);
        assert.equal(error.message, REPAIR_FIT_ERROR_MESSAGE, row.name);
        assert.equal(error.metrics?.repairAttempted, false, row.name);
        assert.equal(error.metrics?.repairSucceeded, false, row.name);
        assert.equal(chatCalls, 1, row.name);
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

test("planOutputTokenCap picks 32768 only when the 16384 prompt floor holds", () => {
  const large = { maxContext: 131072, maxOutputTokens: null };
  assert.equal(planOutputTokenCap(large), 32768);
  assert.equal(promptTokenBudget(large, planOutputTokenCap(large)), 94371);

  const small = { maxContext: 32000, maxOutputTokens: null };
  assert.equal(planOutputTokenCap(small), 16384);
  assert.equal(promptTokenBudget(small, planOutputTokenCap(small)), 14656);
  assert.equal(promptTokenBudget(small, planOutputTokenCap(small)), promptTokenBudget(small, 16384));

  const unknown = { maxContext: null, maxOutputTokens: null };
  assert.equal(planOutputTokenCap(unknown), 16384);
  assert.equal(promptTokenBudget(unknown, planOutputTokenCap(unknown)), 8000);

  // 50672 leaves 16383 prompt tokens; 50673 leaves 16384.
  assert.equal(promptTokenBudget({ maxContext: 50672, maxOutputTokens: null }, 32768), 16383);
  assert.equal(planOutputTokenCap({ maxContext: 50672, maxOutputTokens: null }), 16384);
  assert.equal(promptTokenBudget({ maxContext: 50673, maxOutputTokens: null }, 32768), 16384);
  assert.equal(planOutputTokenCap({ maxContext: 50673, maxOutputTokens: null }), 32768);

  // A smaller known output limit keeps the 32768 selection and clamps to it.
  const clamped = { maxContext: 32768, maxOutputTokens: 8192 };
  assert.equal(planOutputTokenCap(clamped), 32768);
  assert.equal(computeMaxTokens(clamped.maxOutputTokens, planOutputTokenCap(clamped)), 8192);
  assert.equal(promptTokenBudget(clamped, planOutputTokenCap(clamped)), 23592);

  // Records uses the Plan cap only when the 16384 prompt floor holds.
  assert.equal(recordsOutputTokenCap(unknown), 8192);
  assert.equal(recordsOutputTokenCap({ maxContext: 32768, maxOutputTokens: null }), 8192);
  assert.equal(recordsOutputTokenCap({ maxContext: 40000, maxOutputTokens: null }), 16384);
  assert.equal(recordsOutputTokenCap(large), 32768);
  assert.equal(recordsOutputTokenCap({ maxContext: 131072, maxOutputTokens: 8192 }), 32768);
  assert.equal(
    computeMaxTokens(8192, recordsOutputTokenCap({ maxContext: 131072, maxOutputTokens: 8192 })),
    8192,
  );
  assert.equal(promptTokenBudget(large, recordsOutputTokenCap(large)), 94371);
});

test("planOutputTokenCap falls back to 8192 when 16384 leaves under 8000 prompt tokens", () => {
  // Exact cap table: context -> [selected cap, prompt budget with that cap].
  const rows = [
    [16384, 8192, 7592],
    [16500, 8192, 7708],
    [16985, 8192, 8193],
    [20000, 8192, 11208],
    [24576, 8192, 15646],
    [25138, 8192, 16191],
    [25139, 16384, 8000],
    [32768, 16384, 15400],
  ];
  for (const [maxContext, cap, budget] of rows) {
    const model = { maxContext, maxOutputTokens: null };
    assert.equal(planOutputTokenCap(model), cap, `cap at context ${maxContext}`);
    assert.equal(promptTokenBudget(model, cap), budget, `budget at context ${maxContext}`);
  }

  // Floor sweep: 16,384 is never selected below the 8,000 prompt floor, and
  // the selected cap keeps at least 8,000 prompt tokens whenever the 8,192
  // reserve can provide them.
  for (let maxContext = 8192; maxContext <= 60000; maxContext += 1) {
    const model = { maxContext, maxOutputTokens: null };
    const cap = planOutputTokenCap(model);
    if (cap === 16384) {
      assert.ok(promptTokenBudget(model, 16384) >= 8000, `16384 floor at context ${maxContext}`);
    }
    if (promptTokenBudget(model, 8192) >= 8000) {
      assert.ok(promptTokenBudget(model, cap) >= 8000, `selected budget at context ${maxContext}`);
    }
  }
  // At 16,384 context the 8,192 reserve gives 7,592 prompt tokens, the most
  // any existing cap allows there.
  assert.equal(promptTokenBudget({ maxContext: 16384, maxOutputTokens: null }, 8192), 7592);

  // A known maxOutputTokens still clamps the selected cap, and clamping makes
  // the 16,384 and 8,192 budgets equal.
  const clamped = { maxContext: 25139, maxOutputTokens: 8192 };
  assert.equal(planOutputTokenCap(clamped), 16384);
  assert.equal(computeMaxTokens(clamped.maxOutputTokens, planOutputTokenCap(clamped)), 8192);
  assert.equal(promptTokenBudget(clamped, 16384), promptTokenBudget(clamped, 8192));
  const tightClamped = { maxContext: 16384, maxOutputTokens: 8192 };
  assert.equal(planOutputTokenCap(tightClamped), 8192);
  assert.equal(computeMaxTokens(tightClamped.maxOutputTokens, planOutputTokenCap(tightClamped)), 8192);

  // Records output cap is invariant across the new fallback boundary.
  assert.equal(recordsOutputTokenCap({ maxContext: 25138, maxOutputTokens: null }), 8192);
  assert.equal(recordsOutputTokenCap({ maxContext: 25139, maxOutputTokens: null }), 8192);
  assert.equal(recordsOutputTokenCap({ maxContext: 16384, maxOutputTokens: null }), 8192);
  assert.equal(recordsOutputTokenCap({ maxContext: 40000, maxOutputTokens: null }), 16384);
});

test("planOutputTokenCap keeps 16384 on an unknown context and clamps to a known maxOutputTokens", () => {
  // Unknown context (maxContext null) with a known output limit: the selected
  // Plan cap stays 16,384, computeMaxTokens clamps the actual request to the
  // known limit, and the prompt budget stays the 8,000-token unknown-context
  // floor. The three values are pinned together for every known limit.
  for (const maxOutputTokens of [1, 4096, 8192, 16384, 16385, 32768]) {
    const model = { maxContext: null, maxOutputTokens };
    const cap = planOutputTokenCap(model);
    assert.equal(cap, 16384, `selected cap at maxOutputTokens ${maxOutputTokens}`);
    assert.equal(
      computeMaxTokens(maxOutputTokens, cap),
      Math.min(16384, maxOutputTokens),
      `clamped request at maxOutputTokens ${maxOutputTokens}`,
    );
    assert.equal(promptTokenBudget(model, cap), 8000, `prompt budget at maxOutputTokens ${maxOutputTokens}`);
  }
});

test("a small-context opening Plan requests the 8192 output cap", async (t) => {
  const host = await createHost(t, { "conn-1": { maxContext: 16384, maxOutputTokens: null } });
  const created = await createCampaign(host);
  await openCampaign(host, created.campaign.id);
  const planCalls = host.models.calls.chatInputs.filter((call) => callKindOf(call.messages) === "plan");
  assert.equal(planCalls.length, 1);
  assert.equal(planCalls[0].maxTokens, 8192);
  // Records keeps its own 8,192 cap on the same small context.
  const recordsCalls = host.models.calls.chatInputs.filter((call) => callKindOf(call.messages) === "records");
  assert.equal(recordsCalls.length, 1);
  assert.equal(recordsCalls[0].maxTokens, 8192);
});

test("generateWithRepair detects empty or whitespace replies with raw output capture off", async () => {
  const runFailure = async (replies, captureRawOutput = false) => {
    let call = 0;
    const model = {
      name: "FakeProvider",
      connectionId: "conn-1",
      model: "fake-model",
      maxContext: 131072,
      maxOutputTokens: null,
      fitContext: (messages, options) => ({
        messages,
        maxTokens: options.maxTokens,
        estimatedTokensBefore: 100,
        estimatedTokensAfter: 100,
        trimmed: false,
      }),
      chatComplete: async () => {
        const reply = replies[Math.min(call, replies.length - 1)];
        call += 1;
        if (reply instanceof Error) throw reply;
        return reply;
      },
    };
    try {
      await generateWithRepair({
        model,
        signal: new AbortController().signal,
        outputTokenCap: 32768,
        captureRawOutput,
        buildFirstMessages: () => [{ role: "user", content: "first prompt" }],
        buildRepairMessages: () => [{ role: "user", content: "repair prompt" }],
        evaluate: () => ({ ok: true, value: "ok", semanticErrors: [] }),
      });
    } catch (error) {
      return error;
    }
    throw new Error("Expected generateWithRepair to fail.");
  };

  for (const first of ["", "   \n\t "]) {
    const error = await runFailure([{ content: first, finishReason: "stop" }]);
    assert.equal(error.code, "format_invalid");
    assert.equal(error.metrics.repairAttempted, true);
    assert.equal(error.metrics.noUsableText, true);
    assert.deepEqual(error.metrics.rawOutputs, []);
  }
  const capped = await runFailure([{ content: "", finishReason: "length" }]);
  assert.equal(capped.code, "capacity");
  assert.equal(capped.metrics.noUsableText, true);

  const invalidJson = await runFailure([{ content: "not json", finishReason: "stop" }]);
  assert.equal(invalidJson.code, "format_invalid");
  assert.equal(invalidJson.metrics.noUsableText, false);
  const providerFailure = await runFailure([new Error("offline")]);
  assert.equal(providerFailure.code, "provider_error");
  assert.equal(providerFailure.metrics.noUsableText, false);
});

function lastUserOf(messages) {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index]?.role === "user") return messages[index].content;
  }
  return "";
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

function fullThread(overrides = {}) {
  return {
    title: "Main thread",
    objective: "Find the key.",
    lead: "The ledger",
    contact: "The ferryman",
    secret: "Main secret.",
    turn: "Main turn.",
    conclusion: "Main conclusion.",
    ...overrides,
  };
}

function twoThreadPlanReply() {
  return {
    hook: "Hidden hook.",
    opening: "At the dock.",
    threads: [
      fullThread(),
      fullThread({
        title: "Side thread",
        objective: "Watch the tide.",
        lead: "A marked post",
        contact: "Side contact",
        secret: "Side secret.",
        turn: "Side turn.",
        conclusion: "Side conclusion.",
      }),
    ],
    pressures: [],
  };
}

test("a long campaign fitted at the full 16K budget passes the fake host fitContext gate", async (t) => {
  // Local fake gate written from the Capability API behavior: about four
  // characters per token, a small per-message overhead, and a context reserve
  // for the requested output. It trims and lowers output when the estimate is
  // over the context.
  const gateReserve = 500;
  const gateEstimate = (messages) =>
    messages.reduce((sum, message) => sum + 6 + Math.ceil(message.content.length / 4), 0);
  const makeGate =
    (maxContext, state) =>
    (messages, options = {}) => {
      const estimate = gateEstimate(messages);
      const requested = typeof options.maxTokens === "number" ? options.maxTokens : 8192;
      const available = maxContext - requested - gateReserve;
      if (estimate <= available) {
        state.checks += 1;
        return {
          messages,
          maxTokens: options.maxTokens,
          estimatedTokensBefore: estimate,
          estimatedTokensAfter: estimate,
          trimmed: false,
        };
      }
      state.rejections += 1;
      const trimmed = messages.slice(1);
      return {
        messages: trimmed,
        maxTokens: Math.max(1, requested - (estimate - available)),
        estimatedTokensBefore: estimate,
        estimatedTokensAfter: gateEstimate(trimmed),
        trimmed: true,
      };
    };
  const narratorGate = { checks: 0, rejections: 0 };
  const planningGate = { checks: 0, rejections: 0 };
  let recordsCalls = 0;
  const longProse = "The river city holds its breath as the lamps come on over the wet stone quay. "
    .repeat(13)
    .slice(0, 1200);
  const { chat } = queueChat({
    narrator: [proseReply(longProse)],
    records: [
      (messages) => {
        const user = [...messages].reverse().find((message) => message.role === "user")?.content ?? "";
        if (/Turn type:\s*opening/u.test(user)) return openingRecordsReply();
        recordsCalls += 1;
        return recordsReply({
          recap: `Recap ${recordsCalls}. ${"R".repeat(280)}`.slice(0, 300),
          facts: [
            {
              op: "add",
              text: `${String(recordsCalls).padStart(2, "0")} ${"F".repeat(297)}`.slice(0, 300),
              kind: "condition",
            },
            {
              op: "add",
              text: `${String(recordsCalls).padStart(2, "0")}B ${"G".repeat(296)}`.slice(0, 300),
              kind: "condition",
            },
          ],
        });
      },
    ],
  });
  const host = await createHost(t, {
    "conn-narrator": {
      chat,
      maxContext: 16384,
      maxOutputTokens: null,
      fit: makeGate(16384, narratorGate),
    },
    "conn-planning": {
      chat,
      maxContext: 32768,
      maxOutputTokens: null,
      fit: makeGate(32768, planningGate),
    },
  });
  const created = await createCampaign(host, {
    narratorConnectionId: "conn-narrator",
    planConnectionId: "conn-planning",
    title: "Long Campaign",
    premise: "P".repeat(2000),
    tone: "T".repeat(500),
    writingDirections: "W".repeat(2000),
    playerName: "Mira",
    playerDescription: "D".repeat(1500),
    contentBoundaries: "B".repeat(1200),
  });
  const campaignId = created.campaign.id;
  const opened = await openCampaign(host, campaignId);
  let headRequestId = opened.requestId;
  let lastTurnId = opened.turnId;
  for (let index = 0; index < 14; index += 1) {
    const turn = await commitAct(host, campaignId, `req-long-${index}`, headRequestId, {
      kind: "do",
      text: `Action ${index}.`,
    });
    headRequestId = turn.requestId;
    lastTurnId = turn.turnId;
  }
  const lastTurn = host.documents.peek(lastTurnId).data;
  assert.equal(lastTurn.model.promptTokenBudget, 7592);
  assert.ok(Array.isArray(lastTurn.model.promptCuts));
  assert.ok(lastTurn.model.promptCuts.length > 0, "the long prompt needed cuts");
  assert.equal(lastTurn.model.promptCuts.length <= 24, true);
  assert.equal(narratorGate.rejections, 0, "the fake host gate did not trim a fitted Narrator prompt");
  assert.ok(narratorGate.checks > 0);
  assert.equal(planningGate.rejections, 0, "the fake host gate did not trim a fitted Plan prompt");
  const narratorInputs = narratorCalls(host);
  assert.ok(narratorInputs.length > 14);
  assert.ok(gateEstimate(narratorInputs.at(-1).messages) <= 16384 - 8192 - gateReserve);
});

test("Narrator core over budget fails with prompt_capacity and the fixed message before any Narrator call", async (t) => {
  const host = await createHost(t, {
    "conn-1": {},
    "conn-small": { maxContext: 6000, maxOutputTokens: null },
  });
  const created = await createCampaign(host, {
    narratorConnectionId: "conn-small",
    planConnectionId: "conn-1",
  });
  const campaignId = created.campaign.id;
  const started = await host.invoke("POST", `/campaigns/${campaignId}/opening`, {
    requestId: "req-prompt-capacity",
    expectedHeadRequestId: null,
  });
  assert.equal(started.status, 202);
  await waitForCondition(
    () =>
      host.service.jobs.getJob(started.body.jobId)?.status === "failed" &&
      host.documents.peek(progressIdFor(campaignId)).data.inflight === null,
    "prompt capacity failure",
  );
  const job = host.service.jobs.getJob(started.body.jobId);
  assert.equal(job.error.code, "prompt_capacity");
  assert.equal(job.error.message, NARRATOR_PROMPT_CAPACITY_MESSAGE);
  const planCalls = host.models.calls.chatInputs.filter((call) => callKindOf(call.messages) === "plan");
  assert.equal(planCalls.length, 1, "earlier calls in the job may already have run");
  assert.equal(
    host.models.calls.chatInputs.some((call) => callKindOf(call.messages) === "narrator"),
    false,
    "no Narrator model call runs when the core is over budget",
  );
  assert.equal([...host.documents.records.values()].filter((record) => record.kind === "turn").length, 0);
});

test("Turn schema bounds promptTokenBudget and promptCuts", async (t) => {
  const { chat } = queueChat({});
  const host = await createHost(t, { "conn-1": { chat } });
  const created = await createCampaign(host);
  const opened = await openCampaign(host, created.campaign.id);
  const base = host.documents.peek(opened.turnId).data;
  assert.equal(typeof base.model.promptTokenBudget, "number");
  assert.ok(Array.isArray(base.model.promptCuts));
  const check = (mutate) => {
    const candidate = structuredClone(base);
    mutate(candidate);
    return validateTurnDocument(candidate);
  };
  assert.equal(check(() => {}).ok, true);
  assert.equal(
    check((turn) => {
      turn.model.promptTokenBudget = null;
    }).ok,
    true,
  );
  assert.equal(
    check((turn) => {
      turn.model.promptTokenBudget = -1;
    }).ok,
    false,
  );
  assert.equal(
    check((turn) => {
      turn.model.promptTokenBudget = 1.5;
    }).ok,
    false,
  );
  assert.equal(
    check((turn) => {
      delete turn.model.promptTokenBudget;
    }).ok,
    false,
  );
  assert.equal(
    check((turn) => {
      delete turn.model.promptCuts;
    }).ok,
    false,
  );
  assert.equal(
    check((turn) => {
      turn.model.promptCuts = Array.from({ length: 24 }, (_, index) => `c${index}`);
    }).ok,
    true,
  );
  assert.equal(
    check((turn) => {
      turn.model.promptCuts = Array.from({ length: 25 }, (_, index) => `c${index}`);
    }).ok,
    false,
  );
  assert.equal(
    check((turn) => {
      turn.model.promptCuts = ["x".repeat(60)];
    }).ok,
    true,
  );
  assert.equal(
    check((turn) => {
      turn.model.promptCuts = ["x".repeat(61)];
    }).ok,
    false,
  );
  assert.equal(
    check((turn) => {
      turn.model.promptCuts = [""];
    }).ok,
    false,
  );
  assert.equal(
    check((turn) => {
      turn.model.promptCuts = [123];
    }).ok,
    false,
  );
});

test("Planning connection runs opening, cold Replan, no-thread Replan, and chapter Replan calls", async (t) => {
  const chat = scriptedChat({
    plan: () => responseOk(twoThreadPlanReply()),
    replan: (messages) => {
      const text = messages.map((message) => message.content).join("\n");
      if (/Chapter Replan:/u.test(text)) {
        return responseOk({
          threads: [
            fullThread({
              title: "Next main",
              objective: "Follow the storm.",
              lead: "A harbor bell",
              secret: "Next secret.",
              turn: "Next turn.",
              conclusion: "Next conclusion.",
            }),
          ],
          pressures: [],
        });
      }
      if (/Eligibility reason: no live threads\./u.test(text)) {
        return responseOk({
          threads: [
            fullThread({
              title: "Fresh main",
              objective: "Find the key again.",
              lead: "A fresh clue",
              secret: "Fresh secret.",
              turn: "Fresh turn.",
              conclusion: "Fresh conclusion.",
            }),
          ],
        });
      }
      return responseOk({
        threads: [
          { id: "thread:1", title: "Main thread", objective: "Find the key.", lead: "The ledger" },
          { id: "thread:2", title: "Side thread", objective: "Watch the tide.", lead: "A marked post" },
        ],
      });
    },
    decision: () => decisionReply(null),
    narrator: (messages) =>
      proseReply(
        /^# Your job\n\nOPENING$/mu.test(lastUserOf(messages))
          ? "Rain falls on the river city."
          : "The story continues.",
      ),
    records: (messages) =>
      /Turn type:\s*opening/u.test(lastUserOf(messages))
        ? openingRecordsReply({
            npcs: [
              {
                op: "create",
                ref: "new:npc:0",
                name: "Ferryman",
                knownToPlayer: true,
                role: "Guide",
                learned: "KNOWS_CHAPTER_REPLAN",
              },
            ],
          })
        : recordsReply({ recap: "Turn." }),
  });
  const host = await createHost(t, {
    "conn-narrator": { chat, model: "narrator-model" },
    "conn-planning": { chat, model: "planning-model" },
    "conn-records": { chat, model: "records-model" },
  });
  const created = await createCampaign(host, {
    narratorConnectionId: "conn-narrator",
    planConnectionId: "conn-planning",
    recordsConnectionId: "conn-records",
  });
  const campaignId = created.campaign.id;

  const opened = await openCampaign(host, campaignId);
  const openingTurn = host.documents.peek(opened.turnId).data;
  const openingCalls = host.models.calls.chatInputs.slice();
  assert.deepEqual(
    openingCalls.map((call) => callKindOf(call.messages)),
    ["plan", "narrator", "records"],
  );
  assert.deepEqual(
    openingCalls.map((call) => call.connectionId),
    ["conn-planning", "conn-narrator", "conn-records"],
  );
  assert.equal(openingTurn.planCall.model.modelName, "planning-model");
  assert.equal(openingTurn.model.modelName, "narrator-model");
  assert.equal(openingTurn.records.model.modelName, "records-model");

  await updateStoredTurn(host, opened.turnId, (turn) => {
    const side = turn.stateAfter.plan.threads.find((thread) => thread.id === "thread:2");
    side.pushes = 2;
  });
  const beforeCold = host.models.calls.chatInputs.length;
  const coldAct = await commitAct(host, campaignId, "req-cold-plan", opened.requestId, {
    kind: "do",
    text: "Cold replan.",
  });
  const coldTurn = host.documents.peek(coldAct.turnId).data;
  assert.equal(coldTurn.planCall.status, "replanned");
  assert.equal(coldTurn.planCall.trigger, "cold");
  assert.equal(coldTurn.planCall.model.modelName, "planning-model");
  assert.equal(coldTurn.checkDecision.model.modelName, "records-model");
  assert.equal(coldTurn.model.modelName, "narrator-model");
  assert.equal(coldTurn.records.model.modelName, "records-model");
  const coldCalls = host.models.calls.chatInputs.slice(beforeCold);
  assert.deepEqual(
    coldCalls.map((call) => callKindOf(call.messages)),
    ["replan", "decision", "narrator", "records"],
  );
  assert.deepEqual(
    coldCalls.map((call) => call.connectionId),
    ["conn-planning", "conn-records", "conn-narrator", "conn-records"],
  );

  await updateStoredTurn(host, coldAct.turnId, (turn) => {
    turn.stateAfter.plan.threads = [];
    for (const quest of turn.stateAfter.quests) delete quest.threadId;
  });
  const beforeNoThread = host.models.calls.chatInputs.length;
  const noThreadAct = await commitAct(host, campaignId, "req-no-thread-plan", coldAct.requestId, {
    kind: "do",
    text: "No thread replan.",
  });
  const noThreadTurn = host.documents.peek(noThreadAct.turnId).data;
  assert.equal(noThreadTurn.planCall.status, "replanned");
  assert.equal(noThreadTurn.planCall.trigger, "no_thread");
  assert.equal(noThreadTurn.planCall.model.modelName, "planning-model");
  const noThreadCalls = host.models.calls.chatInputs.slice(beforeNoThread);
  assert.deepEqual(
    noThreadCalls.map((call) => callKindOf(call.messages)),
    ["replan", "decision", "narrator", "records"],
  );
  assert.deepEqual(
    noThreadCalls.map((call) => call.connectionId),
    ["conn-planning", "conn-records", "conn-narrator", "conn-records"],
  );

  await updateStoredTurn(host, noThreadAct.turnId, (turn) => {
    turn.stateAfter.plan.mainVacant = true;
  });
  const beforeChapter = host.models.calls.chatInputs.length;
  const chapterAct = await commitAct(host, campaignId, "req-chapter-plan", noThreadAct.requestId, {
    kind: "do",
    text: "Chapter replan.",
  });
  const chapterTurn = host.documents.peek(chapterAct.turnId).data;
  assert.equal(chapterTurn.planCall.status, "replanned");
  assert.equal(chapterTurn.planCall.trigger, "chapter");
  assert.equal(chapterTurn.planCall.model.modelName, "planning-model");
  assert.equal(chapterTurn.chapterReplanCopy?.mode, "replan");
  const chapterCalls = host.models.calls.chatInputs.slice(beforeChapter);
  assert.deepEqual(
    chapterCalls.map((call) => callKindOf(call.messages)),
    ["replan", "decision", "narrator", "records"],
  );
  assert.deepEqual(
    chapterCalls.map((call) => call.connectionId),
    ["conn-planning", "conn-records", "conn-narrator", "conn-records"],
  );
  const chapterReplanPrompt = chapterCalls[0].messages.map((message) => message.content).join("\n");
  assert.match(
    chapterReplanPrompt,
    /What people know \(from records\):\n- Ferryman: knows: KNOWS_CHAPTER_REPLAN/u,
  );
});

test("Planning unavailability blocks Plan-family admission without writes and skips optional roles", async (t) => {
  const openingPlan = twoThreadPlanReply();

  // A fresh opening resolves Planning before any write.
  const missingOpenChat = scriptedChat({
    plan: () => responseOk(openingPlan),
    narrator: () => proseReply("Rain falls."),
    records: () => openingRecordsReply(),
  });
  const missingOpenHost = await createHost(t, {
    "conn-1": { chat: missingOpenChat },
    "conn-records": { chat: missingOpenChat },
  });
  const missingOpen = await createCampaign(missingOpenHost, {
    planConnectionId: "missing-planning",
    recordsConnectionId: "conn-records",
  });
  missingOpenHost.documents.resetCalls();
  missingOpenHost.models.calls.chatInputs.length = 0;
  const failedOpening = await missingOpenHost.invoke(
    "POST",
    `/campaigns/${missingOpen.campaign.id}/opening`,
    { requestId: "req-open-missing-planning", expectedHeadRequestId: null },
  );
  assert.equal(failedOpening.status, 409, JSON.stringify(failedOpening.body));
  assert.equal(failedOpening.body.error, "connection_unavailable");
  assert.equal(
    failedOpening.body.message,
    "The selected Planning connection is not available. Choose another saved Connection.",
  );
  assert.deepEqual(
    {
      create: missingOpenHost.documents.calls.create,
      update: missingOpenHost.documents.calls.update,
      remove: missingOpenHost.documents.calls.remove,
    },
    { create: 0, update: 0, remove: 0 },
  );
  assert.equal(missingOpenHost.documents.peek(progressIdFor(missingOpen.campaign.id)), null);
  assert.equal(
    [...missingOpenHost.documents.records.values()].filter((record) => record.kind === "turn").length,
    0,
  );
  assert.equal(missingOpenHost.models.calls.chatComplete, 0);

  // Ordinary acts, Roll, and Back off never resolve Planning.
  const take = (queue) => {
    let index = 0;
    return () => queue[Math.min(index++, queue.length - 1)];
  };
  const optionalChat = scriptedChat({
    decision: take([
      decisionReply(null),
      decisionCheckReply({ tier: "risky" }),
      decisionCheckReply({ tier: "risky" }),
    ]),
    narrator: take([
      proseReply("Rain falls."),
      proseReply("Act one."),
      proseReply("Act two."),
      proseReply("Roll prose."),
      proseReply("Act three."),
      proseReply("Back off prose."),
    ]),
    records: take([
      openingRecordsReply(),
      recordsReply({ recap: "Act one." }),
      recordsReply({ recap: "Act two." }),
      recordsReply({ recap: "Roll." }),
      recordsReply({ recap: "Act three." }),
      recordsReply({ recap: "Back off." }),
    ]),
  });
  const optionalHost = await createHost(t, { "conn-1": { chat: optionalChat } });
  const optionalCampaign = await createCampaign(optionalHost);
  const optionalId = optionalCampaign.campaign.id;
  const optionalOpened = await openCampaign(optionalHost, optionalId);
  const patched = await optionalHost.invoke("PATCH", `/campaigns/${optionalId}`, {
    expectedRevision: optionalCampaign.revision,
    planConnectionId: "missing-planning",
  });
  assert.equal(patched.status, 200, JSON.stringify(patched.body));
  optionalHost.models.calls.resolveRequests.length = 0;
  optionalHost.models.calls.chatInputs.length = 0;
  const asked = await commitAct(optionalHost, optionalId, "req-ordinary", optionalOpened.requestId, {
    kind: "say",
    text: "Ask.",
  });
  const forcing = await commitAct(optionalHost, optionalId, "req-offer-1", asked.requestId, {
    kind: "do",
    text: "Force the gate.",
  });
  const pendingOne = optionalHost.documents.peek(forcing.turnId).data.stateAfter.pendingCheck;
  assert.ok(pendingOne, "ordinary check offer pending");
  await commitRoll(optionalHost, optionalId, "req-roll-optional", forcing.requestId, pendingOne.id);
  const second = await commitAct(optionalHost, optionalId, "req-offer-2", "req-roll-optional", {
    kind: "do",
    text: "Try again.",
  });
  const pendingTwo = optionalHost.documents.peek(second.turnId).data.stateAfter.pendingCheck;
  assert.ok(pendingTwo, "second check offer pending");
  await commitBackOff(optionalHost, optionalId, "req-backoff-optional", second.requestId, pendingTwo.id);
  assert.equal(
    optionalHost.models.calls.resolveRequests.some((request) => request.connectionId === "missing-planning"),
    false,
    "ordinary acts, Roll, and Back off never resolve Planning",
  );
  assert.equal(
    optionalHost.models.calls.chatInputs.some((call) =>
      ["plan", "replan"].includes(callKindOf(call.messages)),
    ),
    false,
    "ordinary acts, Roll, and Back off never make a Plan-family call",
  );

  // A Replan-eligible act returns 409 and writes nothing.
  const replanChat = scriptedChat({
    plan: () => responseOk(openingPlan),
    replan: () => responseOk({ threads: [fullThread()] }),
    decision: () => decisionReply(null),
    narrator: () => proseReply("The story continues."),
    records: () => openingRecordsReply(),
  });
  const replanHost = await createHost(t, { "conn-1": { chat: replanChat } });
  const replanCampaign = await createCampaign(replanHost);
  const replanId = replanCampaign.campaign.id;
  const replanOpened = await openCampaign(replanHost, replanId);
  await updateStoredTurn(replanHost, replanOpened.turnId, (turn) => {
    const side = turn.stateAfter.plan.threads.find((thread) => thread.id === "thread:2");
    side.pushes = 2;
  });
  const replanPatched = await replanHost.invoke("PATCH", `/campaigns/${replanId}`, {
    expectedRevision: replanCampaign.revision,
    planConnectionId: "missing-planning",
  });
  assert.equal(replanPatched.status, 200, JSON.stringify(replanPatched.body));
  replanHost.documents.resetCalls();
  replanHost.models.calls.chatComplete = 0;
  const blockedAct = await startAct(replanHost, replanId, "req-blocked-replan", replanOpened.requestId, {
    kind: "do",
    text: "Cold replan.",
  });
  assert.equal(blockedAct.status, 409, JSON.stringify(blockedAct.body));
  assert.equal(blockedAct.body.error, "connection_unavailable");
  assert.equal(
    blockedAct.body.message,
    "The selected Planning connection is not available. Choose another saved Connection.",
  );
  assert.deepEqual(
    {
      create: replanHost.documents.calls.create,
      update: replanHost.documents.calls.update,
      remove: replanHost.documents.calls.remove,
    },
    { create: 0, update: 0, remove: 0 },
  );
  assert.equal(replanHost.documents.peek(progressIdFor(replanId)).data.inflight, null);
  assert.equal(replanHost.documents.peek(progressIdFor(replanId)).data.headTurnId, replanOpened.turnId);
  assert.equal(replanHost.models.calls.chatComplete, 0);

  // A regenerated opening reuses its copied plan and never resolves Planning.
  const regenChat = scriptedChat({
    plan: () => responseOk(openingPlan),
    narrator: take([proseReply("Rain falls."), proseReply("Regenerated opening.")]),
    records: take([openingRecordsReply(), openingRecordsReply()]),
  });
  const regenHost = await createHost(t, { "conn-1": { chat: regenChat } });
  const regenCampaign = await createCampaign(regenHost);
  const regenId = regenCampaign.campaign.id;
  const regenOpened = await openCampaign(regenHost, regenId);
  const regenPatched = await regenHost.invoke("PATCH", `/campaigns/${regenId}`, {
    expectedRevision: regenCampaign.revision,
    planConnectionId: "missing-planning",
  });
  assert.equal(regenPatched.status, 200, JSON.stringify(regenPatched.body));
  regenHost.models.calls.resolveRequests.length = 0;
  regenHost.models.calls.chatInputs.length = 0;
  const regenOpening = await commitRegenerate(
    regenHost,
    regenId,
    "req-regen-opening-planning",
    regenOpened.turnId,
    regenOpened.requestId,
  );
  const regenOpeningTurn = regenHost.documents.peek(regenOpening.turnId).data;
  assert.deepEqual(regenOpeningTurn.planCall, {
    status: "copied",
    trigger: "opening",
    model: null,
    failureCode: null,
  });
  assert.equal(
    regenHost.models.calls.resolveRequests.some((request) => request.connectionId === "missing-planning"),
    false,
  );
  assert.deepEqual(
    regenHost.models.calls.chatInputs.map((call) => callKindOf(call.messages)),
    ["narrator", "records"],
  );

  // A regenerated chapter-Replan act reuses its copied plan and never resolves Planning.
  const chapterChat = scriptedChat({
    plan: () => responseOk(openingPlan),
    replan: () => responseOk({ threads: [fullThread({ title: "Next main" })], pressures: [] }),
    decision: () => decisionReply(null),
    narrator: () => proseReply("The story continues."),
    records: (messages) =>
      /Turn type:\s*opening/u.test(lastUserOf(messages)) ? openingRecordsReply() : recordsReply(),
  });
  const chapterHost = await createHost(t, { "conn-1": { chat: chapterChat } });
  const chapterCampaign = await createCampaign(chapterHost);
  const chapterId = chapterCampaign.campaign.id;
  const chapterOpened = await openCampaign(chapterHost, chapterId);
  await updateStoredTurn(chapterHost, chapterOpened.turnId, (turn) => {
    turn.stateAfter.plan.mainVacant = true;
  });
  const chapterAct = await commitAct(chapterHost, chapterId, "req-chapter-copy", chapterOpened.requestId, {
    kind: "do",
    text: "Chapter replan.",
  });
  const chapterActTurn = chapterHost.documents.peek(chapterAct.turnId).data;
  assert.equal(chapterActTurn.chapterReplanCopy?.mode, "replan");
  const chapterPatched = await chapterHost.invoke("PATCH", `/campaigns/${chapterId}`, {
    expectedRevision: chapterCampaign.revision,
    planConnectionId: "missing-planning",
  });
  assert.equal(chapterPatched.status, 200, JSON.stringify(chapterPatched.body));
  chapterHost.models.calls.resolveRequests.length = 0;
  chapterHost.models.calls.chatInputs.length = 0;
  const regenChapter = await commitRegenerate(
    chapterHost,
    chapterId,
    "req-regen-chapter-planning",
    chapterAct.turnId,
    chapterAct.requestId,
  );
  const regenChapterTurn = chapterHost.documents.peek(regenChapter.turnId).data;
  assert.equal(regenChapterTurn.planCall, null);
  assert.equal(regenChapterTurn.chapterReplanCopy?.mode, "replan");
  assert.equal(
    chapterHost.models.calls.resolveRequests.some((request) => request.connectionId === "missing-planning"),
    false,
  );
  assert.deepEqual(
    chapterHost.models.calls.chatInputs.map((call) => callKindOf(call.messages)),
    ["narrator", "records"],
  );
});

test("an instant easy act rolls once, shows the job roll before the Narrator call, and keeps Ideas and response.check", async (t) => {
  let releaseNarrator;
  const narratorGate = new Promise((resolve) => {
    releaseNarrator = resolve;
  });
  let narratorStarted = false;
  const { chat, counters } = queueChat({
    decision: [
      decisionCheckReply({
        tier: "easy",
        stake: "Lift the purse",
        onMiss: "A cry goes up",
        pressureId: "pressure:1",
      }),
    ],
    narrator: [
      proseReply("Rain falls on the river city."),
      () => {
        narratorStarted = true;
        return narratorGate;
      },
    ],
    records: [
      openingRecordsReply(),
      recordsReply({
        recap: "You lift the purse.",
        suggestions: [{ kind: "do", text: "Slip into the crowd." }],
      }),
    ],
  });
  const host = await createHost(t, { "conn-1": { chat } });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opened = await openCampaign(host, campaignId);
  const started = await startAct(host, campaignId, "req-instant-easy", opened.requestId, {
    kind: "do",
    text: "Lift the purse.",
  });
  assert.equal(started.status, 202, JSON.stringify(started.body));
  await waitForCondition(
    () => narratorStarted && host.service.jobs.getJob(started.body.jobId)?.roll !== undefined,
    "instant job roll before narrator",
  );
  const jobBefore = host.service.jobs.getJob(started.body.jobId);
  assert.equal(jobBefore.roll.tier, "easy");
  assert.equal(jobBefore.roll.flow, "instant");
  assert.equal(jobBefore.roll.stake, "Lift the purse");
  assert.match(jobBefore.roll.checkId, /^check:2:[0-9a-f]{12}:0$/);
  releaseNarrator(proseReply("You lift the purse."));
  await waitForCondition(
    () => host.service.jobs.getJob(started.body.jobId)?.status === "committed",
    "instant act commit",
  );
  const turn = host.documents.peek(started.body.turnId).data;
  assert.equal(counters.decision, 1, "one decision call for the instant act");
  assert.equal(turn.checkDecision.status, "check");
  assert.equal(turn.stateAfter.pendingCheck, null);
  assert.ok(turn.roll, "instant act stores its roll");
  assert.equal(turn.roll.checkId, checkIdFor(2, turn.stateAfter.rngKey));
  assert.deepEqual(jobBefore.roll.dice, turn.roll.dice, "the job roll matches the stored roll");
  assert.equal(turn.response.check.stake, "Lift the purse");
  assert.equal(turn.response.check.backOff, "allowed");
  assert.deepEqual(turn.response.suggestions, [{ kind: "do", text: "Slip into the crowd." }]);
  assert.equal(turn.direction, null);
  assert.equal(turn.push, null);
  const narratorPrompt = narratorCalls(host)
    .at(-1)
    .messages.map((message) => message.content)
    .join("\n");
  assert.match(narratorPrompt, /PLAYER ACTION \(Do\): Lift the purse\./);
  assert.match(narratorPrompt, /RESULT \(established\): /);
  assert.match(narratorPrompt, /Stake: Lift the purse/);
  assert.match(narratorPrompt, /The check was already rolled\./);
  assert.equal(narratorPrompt.includes("ROLL NEEDED:"), false);
  const recordsPrompt = host.models.calls.chatInputs
    .filter((call) => call.messages[0].content.startsWith("You read one finished turn"))
    .at(-1)
    .messages.map((message) => message.content)
    .join("\n");
  assert.match(recordsPrompt, /Turn type: act/);
  assert.match(recordsPrompt, /Resolved check: /);
  assert.match(recordsPrompt, /Stake: Lift the purse/);
  assert.match(recordsPrompt, /Suggest Ideas for what happens next as usual\./);
  assert.equal(recordsPrompt.includes("A roll is pending"), false);
  assert.equal(recordsPrompt.includes("Roll: "), false);
});

test("an instant act Records failure keeps roll and response.check with fallback Ideas", async (t) => {
  const { chat } = queueChat({
    decision: [decisionCheckReply({ tier: "routine", stake: "Lift the purse", onMiss: "M" })],
    narrator: [proseReply("Rain falls."), proseReply("You lift the purse.")],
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
  const act = await commitAct(host, campaignId, "req-instant-records-fail", opened.requestId, {
    kind: "do",
    text: "Lift the purse.",
  });
  const turn = host.documents.peek(act.turnId).data;
  assert.equal(turn.records.status, "failed");
  assert.equal(turn.stateAfter.pendingCheck, null);
  assert.ok(turn.roll);
  assert.equal(turn.roll.checkId, checkIdFor(2, turn.stateAfter.rngKey));
  assert.ok(turn.response.check);
  assert.equal(turn.response.check.stake, "Lift the purse");
  assert.equal(turn.response.check.backOff, "allowed");
  assert.deepEqual(
    turn.response.suggestions,
    [
      { kind: "say", text: "I ask Ferryman what they make of this." },
      { kind: "do", text: "I take a moment to look around and take stock." },
    ],
    "Records failure provides exact deterministic fallback Ideas",
  );
  assert.equal(turn.checkDecision.status, "check");
  assert.ok(turn.notices.some((notice) => notice.code === "records_failed"));
});

test("Records failure fallback Ideas omit unknown, absent, inactive, dead, and gone NPCs", async (t) => {
  const { chat } = queueChat({
    decision: [decisionReply(null)],
    narrator: [proseReply("Rain falls."), proseReply("You wait.")],
    records: [
      openingRecordsReply({
        scene: {
          location: "River dock",
          present: ["new:npc:0", "new:npc:1", "new:npc:2", "new:npc:3", "new:npc:4"],
        },
        npcs: [
          // The dead and gone NPCs come first so the exclusions are load-bearing:
          // without them the fallback would address the dead or gone person.
          { op: "create", ref: "new:npc:0", name: "Fallen guard", knownToPlayer: true, status: "dead" },
          { op: "create", ref: "new:npc:1", name: "Departed guide", knownToPlayer: true, status: "gone" },
          { op: "create", ref: "new:npc:2", name: "Ferryman", knownToPlayer: true, role: "Guide" },
          { op: "create", ref: "new:npc:3", name: "Stranger", knownToPlayer: false, role: "Watcher" },
          {
            op: "create",
            ref: "new:npc:4",
            name: "Guard",
            knownToPlayer: true,
            role: "Guard",
            status: "inactive",
          },
        ],
      }),
      { content: "not json", finishReason: "stop" },
      { content: "not json", finishReason: "stop" },
    ],
  });
  const host = await createHost(t, { "conn-1": { chat } });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opened = await openCampaign(host, campaignId);
  const act = await commitAct(host, campaignId, "req-fallback-no-eligible", opened.requestId, {
    kind: "do",
    text: "Wait.",
  });
  const turn = host.documents.peek(act.turnId).data;
  assert.equal(turn.records.status, "failed");
  // The known active Ferryman is the first eligible NPC in snapshot order; the
  // unknown Stranger and the inactive, dead, and gone NPCs must not leak into an Idea.
  assert.deepEqual(
    turn.response.suggestions,
    [
      { kind: "say", text: "I ask Ferryman what they make of this." },
      { kind: "do", text: "I take a moment to look around and take stock." },
    ],
    "unknown, inactive, dead, and gone NPCs never leak into fallback Ideas; the active NPC stays",
  );
  const suggestionText = turn.response.suggestions.map((s) => s.text).join(" ");
  assert.ok(!suggestionText.includes("Stranger"), "unknown NPC name absent from Ideas");
  assert.ok(!suggestionText.includes("Guard"), "inactive NPC name absent from Ideas");
  assert.ok(!suggestionText.includes("Fallen guard"), "dead NPC name absent from Ideas");
  assert.ok(!suggestionText.includes("Departed guide"), "gone NPC name absent from Ideas");
});

test("Records failure fallback Ideas with no eligible present NPC give only the Do Idea", async (t) => {
  const { chat } = queueChat({
    decision: [decisionReply(null)],
    narrator: [proseReply("Rain falls."), proseReply("You stand alone.")],
    records: [
      openingRecordsReply({
        scene: { location: "Empty dock", present: [] },
        npcs: [],
      }),
      { content: "not json", finishReason: "stop" },
      { content: "not json", finishReason: "stop" },
    ],
  });
  const host = await createHost(t, { "conn-1": { chat } });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opened = await openCampaign(host, campaignId);
  const act = await commitAct(host, campaignId, "req-fallback-no-npc", opened.requestId, {
    kind: "do",
    text: "Look around.",
  });
  const turn = host.documents.peek(act.turnId).data;
  assert.equal(turn.records.status, "failed");
  assert.deepEqual(
    turn.response.suggestions,
    [{ kind: "do", text: "I take a moment to look around and take stock." }],
    "no eligible NPC gives only the Do fallback Idea",
  );
});

test("a Roll job shows its roll at start", async (t) => {
  const { chat } = queueChat({
    decision: [decisionCheckReply({ tier: "risky" })],
    narrator: [
      proseReply("Rain falls."),
      proseReply("You stop at the gate."),
      proseReply("The gate swings open."),
    ],
    records: [openingRecordsReply(), recordsReply(), recordsReply({ recap: "It opens." })],
  });
  const host = await createHost(t, { "conn-1": { chat } });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opened = await openCampaign(host, campaignId);
  const act = await commitAct(host, campaignId, "req-roll-job-act", opened.requestId, {
    kind: "do",
    text: "Force the gate.",
  });
  const pending = host.documents.peek(act.turnId).data.stateAfter.pendingCheck;
  assert.ok(pending);
  const started = await host.invoke("POST", `/campaigns/${campaignId}/roll`, {
    requestId: "req-roll-job-view",
    expectedHeadRequestId: act.requestId,
    checkId: pending.id,
  });
  assert.equal(started.status, 202, JSON.stringify(started.body));
  const job = await host.invoke("GET", `/jobs/${started.body.jobId}`);
  assert.equal(job.status, 200);
  assert.equal(job.body.roll.checkId, pending.id);
  assert.equal(job.body.roll.flow, "paused");
  assert.equal(job.body.roll.tier, "risky");
  assert.equal(job.body.roll.stake, pending.offer.stake);
  assert.deepEqual(job.body.roll.dice, pending.result.dice);
  await waitForCondition(
    () => host.service.jobs.getJob(started.body.jobId)?.status === "committed",
    "roll job commit",
  );
});

test("regenerating an instant act copies the roll, makes no decision call, and applies the same linked Miss", async (t) => {
  const { chat, counters } = queueChat({
    decision: [
      decisionCheckReply({
        tier: "easy",
        stake: "Lift the purse",
        onMiss: "A cry goes up",
        pressureId: "pressure:1",
      }),
    ],
    narrator: [
      proseReply("Rain falls on the river city."),
      proseReply("The purse slips away."),
      proseReply("Regenerated purse prose."),
    ],
    records: [
      openingRecordsReply(),
      recordsReply({ recap: "The miss is recorded.", suggestions: [{ kind: "do", text: "Run." }] }),
      recordsReply({ recap: "Regenerated recap.", suggestions: [{ kind: "do", text: "Hide." }] }),
    ],
  });
  const host = await createHost(
    t,
    { "conn-1": { chat } },
    {
      randomSeed: () => "00000000000000000000000000000005",
      randomUUID: fixedUuidSequence(),
    },
  );
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opened = await openCampaign(host, campaignId);
  const act = await commitAct(host, campaignId, "req-instant-target", opened.requestId, {
    kind: "do",
    text: "Lift the purse.",
  });
  const target = host.documents.peek(act.turnId).data;
  assert.equal(target.roll.band, "miss");
  assert.equal(target.stateAfter.pressures[0].clock.filled, 1);
  const decisionsBefore = counters.decision;
  const started = await host.invoke("POST", `/campaigns/${campaignId}/regenerate`, {
    requestId: "req-instant-regen",
    targetTurnId: act.turnId,
    expectedHeadRequestId: act.requestId,
  });
  assert.equal(started.status, 202, JSON.stringify(started.body));
  const job = await host.invoke("GET", `/jobs/${started.body.jobId}`);
  assert.equal(job.status, 200);
  assert.ok(job.body.roll, "regeneration shows the copied roll at start");
  assert.equal(job.body.roll.flow, "instant");
  assert.equal(job.body.roll.checkId, target.roll.checkId);
  assert.deepEqual(job.body.roll.dice, target.roll.dice);
  await waitForCondition(
    () => host.service.jobs.getJob(started.body.jobId)?.status === "committed",
    "instant regeneration commit",
  );
  const regen = host.documents.peek(started.body.turnId).data;
  assert.equal(counters.decision, decisionsBefore, "instant regeneration skips the decision call");
  assert.equal(regen.checkDecision.status, "copied");
  assert.equal(regen.checkDecision.model, null);
  assert.equal(regen.stateAfter.pendingCheck, null);
  assert.deepEqual(regen.roll, target.roll);
  assert.equal(regen.response.check.stake, target.response.check.stake);
  assert.equal(regen.response.check.backOff, "allowed");
  assert.equal(regen.stateAfter.pressures[0].clock.filled, 1);
  assert.equal(regen.stateAfter.causeLog.at(-1).ref, target.roll.checkId);
  assert.equal(regen.stateAfter.causeLog.at(-1).cause, "check_miss");
  assert.deepEqual(regen.response.suggestions, [{ kind: "do", text: "Hide." }]);
  const narratorPrompt = narratorCalls(host)
    .at(-1)
    .messages.map((message) => message.content)
    .join("\n");
  assert.match(narratorPrompt, /RESULT \(established\): /);
  assert.match(narratorPrompt, /The check was already rolled\./);
  assert.equal(narratorPrompt.includes("ROLL NEEDED:"), false);
  const recordsPrompt = host.models.calls.chatInputs
    .filter((call) => call.messages[0].content.startsWith("You read one finished turn"))
    .at(-1)
    .messages.map((message) => message.content)
    .join("\n");
  assert.match(recordsPrompt, /Turn type: act/);
  assert.match(recordsPrompt, /Resolved check: /);
  assert.equal(recordsPrompt.includes("A roll is pending"), false);
});

test("a forced check shows Roll only, rejects Back off with 409, and exposes public pending fields", async (t) => {
  const { chat } = queueChat({
    decision: [
      decisionReply({
        tier: "desperate",
        stake: "Outrun the guard",
        onMiss: "Miss",
        backOff: "none",
      }),
    ],
    narrator: [proseReply("Rain falls."), proseReply("The guard spots you.")],
    records: [openingRecordsReply(), recordsReply()],
  });
  const host = await createHost(t, { "conn-1": { chat } });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opened = await openCampaign(host, campaignId);
  const act = await commitAct(host, campaignId, "req-forced", opened.requestId, {
    kind: "do",
    text: "Run past the guard.",
  });
  const turn = host.documents.peek(act.turnId).data;
  const pending = turn.stateAfter.pendingCheck;
  assert.ok(pending);
  assert.equal(pending.offer.backOff, "none");
  const narratorPrompt = narratorCalls(host)
    .at(-1)
    .messages.map((message) => message.content)
    .join("\n");
  assert.match(narratorPrompt, /ROLL NEEDED: Outrun the guard\./);
  assert.match(narratorPrompt, /The danger is already in motion; the player cannot back away from it\./);
  const writesBefore = {
    create: host.documents.calls.create,
    update: host.documents.calls.update,
    remove: host.documents.calls.remove,
  };
  const refused = await host.invoke("POST", `/campaigns/${campaignId}/back-off`, {
    requestId: "req-forced-back-off",
    expectedHeadRequestId: act.requestId,
    checkId: pending.id,
  });
  assert.equal(refused.status, 409, JSON.stringify(refused.body));
  assert.equal(refused.body.error, "back_off_not_allowed");
  assert.equal(refused.body.message, "This check cannot be avoided. Roll to resolve it.");
  assert.deepEqual(
    {
      create: host.documents.calls.create,
      update: host.documents.calls.update,
      remove: host.documents.calls.remove,
    },
    writesBefore,
    "a forced Back off writes nothing",
  );
  const detail = await host.invoke("GET", `/campaigns/${campaignId}`);
  assert.equal(detail.status, 200);
  const publicPending = detail.body.headTurn.stateAfter.pendingCheck;
  assert.equal(publicPending.backOff, "none");
  assert.equal(publicPending.onBackOff, undefined);
  const plans = await host.invoke("GET", `/campaigns/${campaignId}/plans`);
  assert.equal(plans.status, 200, JSON.stringify(plans.body));
  assert.equal(plans.body.pendingCheck.backOff, "none");
  assert.equal(plans.body.pendingCheck.onBackOff, null);
  const actRefused = await startAct(host, campaignId, "req-after-forced", act.requestId, {
    kind: "do",
    text: "Try another action.",
  });
  assert.equal(actRefused.status, 409, JSON.stringify(actRefused.body));
  assert.equal(actRefused.body.error, "check_pending");
  assert.equal(actRefused.body.message, "Resolve the pending check before playing another action.");
  assert.deepEqual(
    {
      create: host.documents.calls.create,
      update: host.documents.calls.update,
      remove: host.documents.calls.remove,
    },
    writesBefore,
    "a refused act on a pending check writes nothing",
  );
});

test("edge traits shift stored checks, routine Say offers drop with a debug notice, and turn views stay immutable", async (t) => {
  const { chat } = queueChat({
    decision: [
      decisionReply({ tier: "routine", stake: "Ask the keeper", onMiss: "M" }),
      decisionCheckReply({ tier: "risky", stake: "Bluff the keeper", onMiss: "M", edge: "CHARM" }),
      decisionCheckReply({
        tier: "easy",
        stake: "Wade the flooded stair",
        onMiss: "The surge sweeps you back",
        edge: "brawling",
        backOff: "none",
        onBackOff: "Lose the oar.",
      }),
      decisionCheckReply({
        tier: "risky",
        stake: "Outrun the keeper",
        onMiss: "M",
        edge: "archery",
        backOff: "none",
      }),
      decisionCheckReply({
        tier: "risky",
        stake: "Charm the keeper",
        onMiss: "M",
        edge: "Charm",
        backOff: "none",
        onBackOff: "Lose the coin.",
      }),
    ],
    narrator: [
      proseReply("Rain falls."),
      proseReply("You ask."),
      proseReply("You bluff."),
      proseReply("You run."),
      proseReply("The run ends."),
      proseReply("You charm the keeper."),
    ],
    records: [
      openingRecordsReply(),
      recordsReply(),
      recordsReply(),
      recordsReply(),
      recordsReply(),
      recordsReply(),
    ],
  });
  const host = await createHost(t, { "conn-1": { chat } });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const patched = await host.invoke("PATCH", `/campaigns/${campaignId}`, {
    expectedRevision: created.revision,
    traits: { strengths: ["charm", "stealth", "trickery"], weakness: "brawling" },
  });
  assert.equal(patched.status, 200, JSON.stringify(patched.body));
  const opened = await openCampaign(host, campaignId);

  const say = await commitAct(host, campaignId, "req-say-gate", opened.requestId, {
    kind: "say",
    text: "Ask the keeper about the gate.",
  });
  const sayTurn = host.documents.peek(say.turnId).data;
  assert.equal(sayTurn.checkDecision.status, "none");
  assert.equal(sayTurn.response.check, undefined);
  assert.equal(sayTurn.stateAfter.pendingCheck, null);
  assert.ok(sayTurn.notices.some((notice) => notice.code === "check_dropped"));
  const sayDetail = await host.invoke("GET", `/campaigns/${campaignId}`);
  assert.equal(
    sayDetail.body.headTurn.notices.some((notice) => notice.code === "check_dropped"),
    false,
  );
  assert.equal(sayDetail.body.headTurn.check, null);
  const sayGm = await host.invoke("GET", `/campaigns/${campaignId}/turns/${say.turnId}?gm=1`);
  assert.ok(sayGm.body.gm.notices.some((notice) => notice.code === "check_dropped"));
  const decisionPrompt = decisionCalls(host)
    .at(-1)
    .messages.map((message) => message.content)
    .join("\n");
  assert.ok(
    decisionPrompt.includes("Character traits: strengths: charm, stealth, trickery; weakness: brawling"),
  );

  // Binding base-tier rule, direction 1: Risky base with a strength eases the
  // target to Easy (6) and still PAUSES for Roll.
  const doTurn = await commitAct(host, campaignId, "req-edge-strength", say.requestId, {
    kind: "do",
    text: "Bluff the keeper.",
  });
  const doData = host.documents.peek(doTurn.turnId).data;
  assert.equal(doData.checkDecision.status, "check");
  assert.equal(doData.response.check.baseTier, "risky");
  assert.deepEqual(doData.response.check.edge, { label: "charm", kind: "strength" });
  assert.equal(doData.response.check.successAt, CHECK_TIER_TABLE.easy.successAt);
  assert.equal(doData.response.check.backOff, "allowed");
  assert.notEqual(doData.stateAfter.pendingCheck, null, "risky base pauses even at easy target");
  assert.equal(doData.roll, null, "paused risky base stores no act roll");
  const detail2 = await host.invoke("GET", `/campaigns/${campaignId}`);
  assert.equal(detail2.body.headTurn.check.tier, "easy");
  assert.equal(detail2.body.headTurn.check.baseTier, "risky");
  assert.deepEqual(detail2.body.headTurn.check.edge, { label: "charm", kind: "strength" });
  assert.deepEqual(detail2.body.headTurn.check.percent, { success: 75, miss: 25 });
  assert.equal("onCost" in detail2.body.headTurn.check, false);
  assert.ok(
    detail2.body.headTurn.stateAfter.pendingCheck !== null &&
      detail2.body.headTurn.check.id === detail2.body.headTurn.stateAfter.pendingCheck.id,
  );
  assert.deepEqual(detail2.body.headTurn.suggestions, [], "paused check offers no Ideas");
  const strengthRoll = await commitRoll(
    host,
    campaignId,
    "req-edge-strength-roll",
    doTurn.requestId,
    doData.stateAfter.pendingCheck.id,
  );
  assert.ok(strengthRoll.turnId);

  // Binding base-tier rule, direction 2: Easy base with a weakness hardens the
  // target to Risky (11) and still rolls INSTANTLY in the act.
  const easyWeak = await commitAct(host, campaignId, "req-edge-easy-weak", strengthRoll.requestId, {
    kind: "do",
    text: "Wade the flooded stair.",
  });
  const easyWeakData = host.documents.peek(easyWeak.turnId).data;
  assert.equal(easyWeakData.response.check.baseTier, "easy");
  assert.deepEqual(easyWeakData.response.check.edge, { label: "brawling", kind: "weakness" });
  assert.equal(easyWeakData.response.check.successAt, CHECK_TIER_TABLE.risky.successAt);
  assert.equal(easyWeakData.response.check.backOff, "allowed", "instant base cannot disallow Back off");
  assert.equal("onBackOff" in easyWeakData.response.check, false, "instant base carries no back-off cost");
  assert.equal(easyWeakData.stateAfter.pendingCheck, null, "easy base never leaves a pending check");
  assert.ok(easyWeakData.roll, "easy base hardened to risky target still rolls at once");
  const easyWeakDetail = await host.invoke("GET", `/campaigns/${campaignId}`);
  assert.equal(easyWeakDetail.body.headTurn.check.tier, "risky", "target tier stays shifted Risky");
  assert.equal(easyWeakDetail.body.headTurn.check.baseTier, "easy");
  assert.deepEqual(easyWeakDetail.body.headTurn.check.percent, { success: 50, miss: 50 });

  const unknownTurn = await commitAct(host, campaignId, "req-edge-unknown", easyWeak.requestId, {
    kind: "do",
    text: "Outrun the keeper.",
  });
  const unknownData = host.documents.peek(unknownTurn.turnId).data;
  assert.equal(unknownData.response.check.baseTier, "risky");
  assert.equal(unknownData.response.check.edge, null);
  assert.equal(unknownData.response.check.backOff, "none");
  assert.ok(unknownData.notices.some((notice) => notice.code === "check_edge_dropped"));
  assert.equal(
    unknownData.notices.some((notice) => notice.code === "check_decision_failed"),
    false,
  );
  const unknownDetail = await host.invoke("GET", `/campaigns/${campaignId}`);
  assert.equal(
    unknownDetail.body.headTurn.notices.some((notice) => notice.code === "check_edge_dropped"),
    false,
  );
  const unknownGm = await host.invoke("GET", `/campaigns/${campaignId}/turns/${unknownTurn.turnId}?gm=1`);
  assert.ok(unknownGm.body.gm.notices.some((notice) => notice.code === "check_edge_dropped"));

  const edgeRoll = await commitRoll(
    host,
    campaignId,
    "req-edge-roll",
    unknownTurn.requestId,
    unknownData.stateAfter.pendingCheck.id,
  );
  const forced = await commitAct(host, campaignId, "req-edge-forced", edgeRoll.requestId, {
    kind: "do",
    text: "Charm the keeper.",
  });
  const forcedData = host.documents.peek(forced.turnId).data;
  assert.equal(forcedData.response.check.baseTier, "risky");
  assert.deepEqual(forcedData.response.check.edge, { label: "charm", kind: "strength" });
  assert.equal(forcedData.response.check.successAt, CHECK_TIER_TABLE.easy.successAt);
  // Forced check on a paused base tier stays Roll-only even when eased to Easy target.
  assert.equal(forcedData.response.check.backOff, "none");
  assert.equal("onBackOff" in forcedData.response.check, false);
  assert.notEqual(forcedData.stateAfter.pendingCheck, null);
  assert.equal(forcedData.roll, null);
  const refusedBackOff = await host.invoke("POST", `/campaigns/${campaignId}/back-off`, {
    requestId: "req-edge-forced-backoff",
    expectedHeadRequestId: forced.requestId,
    checkId: forcedData.stateAfter.pendingCheck.id,
  });
  assert.equal(refusedBackOff.status, 409);
  assert.equal(refusedBackOff.body.error, "back_off_not_allowed");
  await commitRoll(
    host,
    campaignId,
    "req-edge-forced-roll",
    forced.requestId,
    forcedData.stateAfter.pendingCheck.id,
  );

  const latest = await host.invoke("GET", `/campaigns/${campaignId}`);
  const edit = await host.invoke("PATCH", `/campaigns/${campaignId}`, {
    expectedRevision: latest.body.revision,
    traits: { strengths: ["stealth"], weakness: "brawling" },
  });
  assert.equal(edit.status, 200, JSON.stringify(edit.body));
  const turnAfterEdit = await host.invoke("GET", `/campaigns/${campaignId}/turns/${doTurn.turnId}`);
  assert.equal(turnAfterEdit.status, 200);
  assert.deepEqual(turnAfterEdit.body.turn.check.edge, { label: "charm", kind: "strength" });
  assert.equal(turnAfterEdit.body.turn.check.baseTier, "risky");
});

test("chosen natural 20 sets the instant job roll before the Narrator call and regeneration keeps die and band", async (t) => {
  let releaseNarrator;
  const narratorGate = new Promise((resolve) => {
    releaseNarrator = resolve;
  });
  let narratorStarted = false;
  const { chat, counters } = queueChat({
    decision: [
      decisionCheckReply({
        tier: "easy",
        stake: "Lift the purse",
        onMiss: "A cry goes up",
        pressureId: "pressure:1",
      }),
    ],
    narrator: [
      proseReply("Rain falls."),
      () => {
        narratorStarted = true;
        return narratorGate;
      },
      proseReply("Regenerated prose."),
    ],
    records: [openingRecordsReply(), recordsReply(), recordsReply({ recap: "Regenerated." })],
  });
  const host = await createHost(
    t,
    { "conn-1": { chat } },
    { randomSeed: () => "0000000000000000000000000000000a", randomUUID: fixedUuidSequence() },
  );
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opened = await openCampaign(host, campaignId);
  const started = await startAct(host, campaignId, "req-natural-20", opened.requestId, {
    kind: "do",
    text: "Lift the purse.",
  });
  assert.equal(started.status, 202, JSON.stringify(started.body));
  await waitForCondition(
    () => narratorStarted && host.service.jobs.getJob(started.body.jobId)?.roll !== undefined,
    "natural 20 job roll before narrator",
  );
  const jobBefore = host.service.jobs.getJob(started.body.jobId);
  assert.deepEqual(jobBefore.roll.dice, [20]);
  assert.equal(jobBefore.roll.total, 20);
  assert.equal(jobBefore.roll.band, "critical_success");
  releaseNarrator(proseReply("You lift the purse."));
  await waitForCondition(
    () => host.service.jobs.getJob(started.body.jobId)?.status === "committed",
    "natural 20 commit",
  );
  const turn = host.documents.peek(started.body.turnId).data;
  assert.deepEqual(turn.roll.dice, [20]);
  assert.equal(turn.roll.total, 20);
  assert.equal(turn.roll.band, "critical_success");
  assert.equal(turn.response.check.baseTier, "easy");
  assert.equal(turn.response.check.edge, null);
  const narratorPrompt = narratorCalls(host)
    .at(-1)
    .messages.map((message) => message.content)
    .join("\n");
  assert.ok(narratorPrompt.includes("RESULT (established): Critical success"));
  assert.ok(narratorPrompt.includes("Achieve the stake within the action the player declared"));
  const decisionsBefore = counters.decision;
  const regen = await commitRegenerate(
    host,
    campaignId,
    "req-natural-20-regen",
    started.body.turnId,
    started.body.requestId,
  );
  const regenTurn = host.documents.peek(regen.turnId).data;
  assert.equal(counters.decision, decisionsBefore, "regeneration makes no decision call");
  assert.equal(regenTurn.checkDecision.status, "copied");
  assert.deepEqual(regenTurn.roll, turn.roll);
  assert.deepEqual(regenTurn.response.check.edge, null);
  assert.equal(regenTurn.roll.band, "critical_success");
});

test("chosen natural 1 on a paused check stores critical_miss and advances a linked pressure once", async (t) => {
  const { chat } = queueChat({
    decision: [decisionCheckReply({ tier: "risky", pressureId: "pressure:1" })],
    narrator: [proseReply("Rain falls."), proseReply("You stop at the gate."), proseReply("The gate holds.")],
    records: [openingRecordsReply(), recordsReply(), recordsReply({ recap: "The gate holds." })],
  });
  const host = await createHost(
    t,
    { "conn-1": { chat } },
    { randomSeed: () => "0000000000000000000000000000000c", randomUUID: fixedUuidSequence() },
  );
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opened = await openCampaign(host, campaignId);
  const act = await commitAct(host, campaignId, "req-natural-1", opened.requestId, {
    kind: "do",
    text: "Force the gate.",
  });
  const pending = host.documents.peek(act.turnId).data.stateAfter.pendingCheck;
  assert.deepEqual(pending.result, { dice: [1], total: 1, band: "critical_miss" });
  assert.equal(host.documents.peek(act.turnId).data.stateAfter.pressures[0].clock.filled, 0);
  const rollTurn = await commitRoll(host, campaignId, "req-natural-1-roll", act.requestId, pending.id);
  const roll = host.documents.peek(rollTurn.turnId).data;
  assert.equal(roll.roll.band, "critical_miss");
  assert.deepEqual(roll.roll.dice, [1]);
  assert.equal(roll.roll.total, 1);
  assert.equal(roll.stateAfter.pressures[0].clock.filled, 1);
  assert.equal(roll.stateAfter.causeLog.length, 1);
  assert.deepEqual(roll.stateAfter.causeLog[0], {
    storyPoint: 3,
    pressureId: "pressure:1",
    ref: pending.id,
    cause: "check_miss",
    filled: 1,
    segments: 4,
  });
});

test("Back off prompts and Records facts include onBackOff when present and omit it when absent", async (t) => {
  const { chat } = queueChat({
    decision: [
      decisionCheckReply({
        tier: "risky",
        stake: "Slip past the keeper",
        onMiss: "Miss",
        backOff: "allowed",
        onBackOff: "The fence keeps your deposit.",
      }),
      decisionCheckReply({ tier: "risky", stake: "Try the door", onMiss: "Miss" }),
    ],
    narrator: [
      proseReply("Rain falls."),
      proseReply("You reach the stair."),
      proseReply("You step back."),
      proseReply("You reach the door."),
      proseReply("You step back again."),
    ],
    records: [
      openingRecordsReply(),
      recordsReply(),
      recordsReply({ recap: "You stepped back." }),
      recordsReply(),
      recordsReply({ recap: "You stepped back again." }),
    ],
  });
  const host = await createHost(t, { "conn-1": { chat } });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opened = await openCampaign(host, campaignId);
  const first = await commitAct(host, campaignId, "req-backoff-one", opened.requestId, {
    kind: "do",
    text: "Slip past.",
  });
  const firstPending = host.documents.peek(first.turnId).data.stateAfter.pendingCheck;
  assert.equal(firstPending.offer.onBackOff, "The fence keeps your deposit.");
  const detail = await host.invoke("GET", `/campaigns/${campaignId}`);
  assert.equal(detail.body.headTurn.stateAfter.pendingCheck.backOff, "allowed");
  assert.equal(detail.body.headTurn.stateAfter.pendingCheck.onBackOff, "The fence keeps your deposit.");
  const plans = await host.invoke("GET", `/campaigns/${campaignId}/plans`);
  assert.equal(plans.body.pendingCheck.backOff, "allowed");
  assert.equal(plans.body.pendingCheck.onBackOff, "The fence keeps your deposit.");
  const backOne = await commitBackOff(
    host,
    campaignId,
    "req-backoff-one-resolve",
    first.requestId,
    firstPending.id,
  );
  const narratorOne = narratorCalls(host)
    .at(-1)
    .messages.map((message) => message.content)
    .join("\n");
  assert.match(
    narratorOne,
    /Cost of pulling back \(established\): The fence keeps your deposit\. Include it\./,
  );
  const recordsOne = host.models.calls.chatInputs
    .filter((call) => call.messages[0].content.startsWith("You read one finished turn"))
    .at(-1)
    .messages.map((message) => message.content)
    .join("\n");
  assert.match(recordsOne, /Cost of pulling back \(established\): The fence keeps your deposit\./);

  const second = await commitAct(host, campaignId, "req-backoff-two", backOne.requestId, {
    kind: "do",
    text: "Try the door.",
  });
  const secondPending = host.documents.peek(second.turnId).data.stateAfter.pendingCheck;
  assert.equal(secondPending.offer.onBackOff, undefined);
  await commitBackOff(host, campaignId, "req-backoff-two-resolve", second.requestId, secondPending.id);
  const narratorTwo = narratorCalls(host)
    .at(-1)
    .messages.map((message) => message.content)
    .join("\n");
  assert.equal(narratorTwo.includes("Cost of pulling back"), false);
  const recordsTwo = host.models.calls.chatInputs
    .filter((call) => call.messages[0].content.startsWith("You read one finished turn"))
    .at(-1)
    .messages.map((message) => message.content)
    .join("\n");
  assert.equal(recordsTwo.includes("Cost of pulling back"), false);
});

async function fillFinishedJobSlot(jobs, label, index) {
  const created = jobs.createTurnJob({
    jobId: `filler-job-${label}-${index}`,
    campaignId: `campaign-filler-${label}-${index}`,
    requestId: `filler-request-${label}-${index}`,
    requestHash: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    turnId: `tavola:turn:00000000-0000-4000-8000-${String(index + 900000).padStart(12, "0")}`,
    kind: "act",
    execute: async () => {},
  });
  assert.equal(created.ok, true, JSON.stringify(created));
  await created.promise;
}

// Records every Progress create/update for one campaign and how many carried a
// non-null inflight marker, so tests can tell pre-marker refusal apart from a
// write-then-cleanup refusal.
function watchProgressWrites(documents, campaignId) {
  const progressId = progressIdFor(campaignId);
  const stats = { writes: 0, inflightWrites: 0 };
  documents.hooks.beforeCreate = async (input) => {
    if (input.id !== progressId) return;
    stats.writes += 1;
    if (input.data?.inflight) stats.inflightWrites += 1;
  };
  documents.hooks.beforeUpdate = async (input) => {
    if (input.id !== progressId) return;
    stats.writes += 1;
    if (input.data?.inflight) stats.inflightWrites += 1;
  };
  return {
    stats,
    stop() {
      documents.hooks.beforeCreate = null;
      documents.hooks.beforeUpdate = null;
    },
  };
}

test("opening refuses full job capacity before writing an inflight marker and can retry the same request id", async (t) => {
  let clock = 1_000_000;
  const host = await createHost(
    t,
    { "conn-1": {} },
    { jobManagerOptions: { maxJobs: 1, ttlMs: 50, now: () => clock } },
  );
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  await host.invoke("GET", `/campaigns/${campaignId}`);
  await fillFinishedJobSlot(host.service.jobs, "open", 1);
  assert.equal(host.service.jobs.activeJobForCampaign(campaignId), null);
  assert.equal(host.service.jobs.checkCreateCapacity(campaignId, "fresh-job-id")?.code, "too_many_jobs");

  const progressId = progressIdFor(campaignId);
  const before = host.documents.peek(progressId);
  const watch = watchProgressWrites(host.documents, campaignId);
  const rejected = await host.invoke("POST", `/campaigns/${campaignId}/opening`, {
    requestId: "req-capacity-opening",
    expectedHeadRequestId: null,
  });
  watch.stop();

  assert.equal(rejected.status, 429, JSON.stringify(rejected.body));
  assert.equal(rejected.body.error, "busy");
  assert.equal(rejected.body.message, "Too many jobs. Try again after a job expires.");
  assert.deepEqual(watch.stats, { writes: 0, inflightWrites: 0 });
  assert.equal(host.documents.peek(progressId)?.revision ?? null, before?.revision ?? null);
  assert.equal(host.documents.peek(progressId)?.data?.inflight ?? null, null);
  assert.equal(host.service.jobs.findTurnJobByRequest(campaignId, "req-capacity-opening"), null);

  clock += 100;
  const opened = await openCampaign(host, campaignId, "req-capacity-opening");
  assert.equal(host.documents.peek(opened.turnId).data.kind, "opening");
});

test("act refuses full job capacity before writing an inflight marker and can retry the same request id", async (t) => {
  let clock = 1_000_000;
  const host = await createHost(
    t,
    { "conn-1": {} },
    { jobManagerOptions: { maxJobs: 2, ttlMs: 50, now: () => clock } },
  );
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opened = await openCampaign(host, campaignId);
  await host.invoke("GET", `/campaigns/${campaignId}`);
  await fillFinishedJobSlot(host.service.jobs, "act", 1);
  assert.equal(host.service.jobs.activeJobForCampaign(campaignId), null);

  const progressId = progressIdFor(campaignId);
  const before = host.documents.peek(progressId);
  const watch = watchProgressWrites(host.documents, campaignId);
  const rejected = await startAct(host, campaignId, "req-capacity-act", opened.requestId, {
    kind: "do",
    text: "Push the door.",
  });
  watch.stop();

  assert.equal(rejected.status, 429, JSON.stringify(rejected.body));
  assert.equal(rejected.body.error, "busy");
  assert.equal(rejected.body.message, "Too many jobs. Try again after a job expires.");
  assert.deepEqual(watch.stats, { writes: 0, inflightWrites: 0 });
  assert.equal(host.documents.peek(progressId).revision, before.revision);
  assert.equal(host.documents.peek(progressId).data.inflight, null);
  assert.equal(host.documents.peek(progressId).data.headTurnId, opened.turnId);
  assert.equal(host.service.jobs.findTurnJobByRequest(campaignId, "req-capacity-act"), null);

  clock += 100;
  const committed = await commitAct(host, campaignId, "req-capacity-act", opened.requestId, {
    kind: "do",
    text: "Push the door.",
  });
  assert.notEqual(committed.turnId, opened.turnId);
});

test("regenerate refuses full job capacity without rewinding head or writing inflight", async (t) => {
  let clock = 1_000_000;
  const host = await createHost(
    t,
    { "conn-1": {} },
    { jobManagerOptions: { maxJobs: 4, ttlMs: 50, now: () => clock } },
  );
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opened = await openCampaign(host, campaignId);
  const act1 = await commitAct(host, campaignId, "req-cap-regen-act1", opened.requestId, {
    kind: "say",
    text: "First line.",
  });
  const act2 = await commitAct(host, campaignId, "req-cap-regen-act2", act1.requestId, {
    kind: "do",
    text: "Second step.",
  });
  await host.invoke("GET", `/campaigns/${campaignId}`);
  await fillFinishedJobSlot(host.service.jobs, "regen", 1);
  assert.equal(host.service.jobs.activeJobForCampaign(campaignId), null);

  const progressId = progressIdFor(campaignId);
  const before = host.documents.peek(progressId);
  assert.equal(before.data.headTurnId, act2.turnId);
  const watch = watchProgressWrites(host.documents, campaignId);
  const rejected = await startRegenerate(
    host,
    campaignId,
    "req-capacity-regenerate",
    act1.turnId,
    act2.requestId,
  );
  watch.stop();

  assert.equal(rejected.status, 429, JSON.stringify(rejected.body));
  assert.equal(rejected.body.error, "busy");
  assert.equal(rejected.body.message, "Too many jobs. Try again after a job expires.");
  assert.deepEqual(watch.stats, { writes: 0, inflightWrites: 0 });
  assert.equal(host.documents.peek(progressId).revision, before.revision);
  assert.equal(host.documents.peek(progressId).data.inflight, null);
  assert.equal(host.documents.peek(progressId).data.headTurnId, act2.turnId);
  assert.equal(host.service.jobs.findTurnJobByRequest(campaignId, "req-capacity-regenerate"), null);

  clock += 100;
  const regen = await commitRegenerate(
    host,
    campaignId,
    "req-capacity-regenerate",
    act1.turnId,
    act2.requestId,
  );
  assert.equal(host.documents.peek(progressId).data.headTurnId, regen.turnId);
});

test("job capacity race during inflight write cleans up marker and restores head for act and regenerate", async (t) => {
  for (const mode of ["act", "regenerate"]) {
    const maxJobs = mode === "act" ? 2 : 4;
    const host = await createHost(t, { "conn-1": {} }, { jobManagerOptions: { maxJobs } });
    const created = await createCampaign(host);
    const campaignId = created.campaign.id;
    const opened = await openCampaign(host, campaignId);
    let targetTurnId = opened.turnId;
    let expectedHeadRequestId = opened.requestId;
    let expectedHeadTurnId = opened.turnId;
    if (mode === "regenerate") {
      const act1 = await commitAct(host, campaignId, `req-race-act1-${mode}`, opened.requestId, {
        kind: "say",
        text: "First.",
      });
      const act2 = await commitAct(host, campaignId, `req-race-act2-${mode}`, act1.requestId, {
        kind: "do",
        text: "Second.",
      });
      targetTurnId = act1.turnId;
      expectedHeadRequestId = act2.requestId;
      expectedHeadTurnId = act2.turnId;
    }

    const progressId = progressIdFor(campaignId);
    let inflightWritesDuringRace = 0;
    let injected = false;
    host.documents.hooks.beforeUpdate = async (input) => {
      if (input.id !== progressId || !input.data?.inflight) return;
      inflightWritesDuringRace += 1;
      if (injected) return;
      injected = true;
      // Occupy the last job slot while the inflight write is in flight.
      const filler = host.service.jobs.createTurnJob({
        jobId: `race-filler-${mode}`,
        campaignId: `race-filler-campaign-${mode}`,
        requestId: `race-filler-request-${mode}`,
        requestHash: "abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789",
        turnId: "tavola:turn:00000000-0000-4000-8000-000000009999",
        kind: "act",
        execute: async () => {},
      });
      assert.equal(filler.ok, true, JSON.stringify(filler));
    };

    const rejected =
      mode === "act"
        ? await startAct(host, campaignId, `req-race-${mode}`, expectedHeadRequestId, {
            kind: "do",
            text: "Try during race.",
          })
        : await startRegenerate(host, campaignId, `req-race-${mode}`, targetTurnId, expectedHeadRequestId);
    host.documents.hooks.beforeUpdate = null;

    assert.equal(rejected.status, 429, `${mode}: ${JSON.stringify(rejected.body)}`);
    assert.equal(rejected.body.error, "busy");
    assert.equal(inflightWritesDuringRace, 1, `${mode}: marker was written once before create failed`);
    const after = host.documents.peek(progressId).data;
    assert.equal(after.inflight, null, `${mode}: inflight marker cleared after race failure`);
    assert.equal(after.headTurnId, expectedHeadTurnId, `${mode}: head restored after race failure`);
  }
});

test("opening job capacity race during inflight write clears marker and can retry same request id", async (t) => {
  let clock = 1_000_000;
  const host = await createHost(
    t,
    { "conn-1": {} },
    { jobManagerOptions: { maxJobs: 1, ttlMs: 50, now: () => clock } },
  );
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const progressId = progressIdFor(campaignId);
  let inflightWritesDuringRace = 0;
  let injected = false;
  const onWrite = async (input) => {
    if (input.id !== progressId || !input.data?.inflight) return;
    inflightWritesDuringRace += 1;
    if (injected) return;
    injected = true;
    // Occupy the last job slot while the inflight write is in flight.
    const filler = host.service.jobs.createTurnJob({
      jobId: "race-filler-opening",
      campaignId: "race-filler-campaign-opening",
      requestId: "race-filler-request-opening",
      requestHash: "abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789",
      turnId: "tavola:turn:00000000-0000-4000-8000-000000009998",
      kind: "act",
      execute: async () => {},
    });
    assert.equal(filler.ok, true, JSON.stringify(filler));
  };
  host.documents.hooks.beforeCreate = onWrite;
  host.documents.hooks.beforeUpdate = onWrite;

  const rejected = await host.invoke("POST", `/campaigns/${campaignId}/opening`, {
    requestId: "req-race-opening",
    expectedHeadRequestId: null,
  });
  host.documents.hooks.beforeCreate = null;
  host.documents.hooks.beforeUpdate = null;

  assert.equal(rejected.status, 429, JSON.stringify(rejected.body));
  assert.equal(rejected.body.error, "busy");
  assert.equal(inflightWritesDuringRace, 1);
  const after = host.documents.peek(progressId).data;
  assert.equal(after.inflight, null, "inflight marker cleared after race failure");
  assert.equal(after.headTurnId, null, "opening race leaves head unset");
  assert.equal(host.service.jobs.findTurnJobByRequest(campaignId, "req-race-opening"), null);

  clock += 100;
  const opened = await openCampaign(host, campaignId, "req-race-opening");
  assert.equal(host.documents.peek(opened.turnId).data.kind, "opening");
});

test("roll and back off refuse full job capacity before writing inflight and keep pending check", async (t) => {
  let clock = 1_000_000;
  const { chat } = queueChat({ decision: [decisionCheckReply({ tier: "risky" })] });
  const host = await createHost(
    t,
    { "conn-1": { chat } },
    { jobManagerOptions: { maxJobs: 3, ttlMs: 50, now: () => clock } },
  );
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opened = await openCampaign(host, campaignId);
  const offering = await commitAct(host, campaignId, "req-cap-rb-offer", opened.requestId, {
    kind: "do",
    text: "Force the gate.",
  });
  const pending = host.documents.peek(offering.turnId).data.stateAfter.pendingCheck;
  assert.ok(pending, "risky check offer pauses for a decision");
  await host.invoke("GET", `/campaigns/${campaignId}`);
  await fillFinishedJobSlot(host.service.jobs, "roll-backoff", 1);
  assert.equal(host.service.jobs.activeJobForCampaign(campaignId), null);
  assert.equal(host.service.jobs.checkCreateCapacity(campaignId, "fresh-job-id")?.code, "too_many_jobs");

  const progressId = progressIdFor(campaignId);
  const watch = watchProgressWrites(host.documents, campaignId);
  const rejectedRoll = await startRoll(host, campaignId, "req-capacity-roll", offering.requestId, pending.id);
  const rejectedBackOff = await startBackOff(
    host,
    campaignId,
    "req-capacity-backoff",
    offering.requestId,
    pending.id,
  );
  watch.stop();

  for (const [label, rejected, requestId] of [
    ["roll", rejectedRoll, "req-capacity-roll"],
    ["back off", rejectedBackOff, "req-capacity-backoff"],
  ]) {
    assert.equal(rejected.status, 429, `${label}: ${JSON.stringify(rejected.body)}`);
    assert.equal(rejected.body.error, "busy");
    assert.equal(rejected.body.message, "Too many jobs. Try again after a job expires.");
    assert.equal(host.service.jobs.findTurnJobByRequest(campaignId, requestId), null);
  }
  assert.deepEqual(watch.stats, { writes: 0, inflightWrites: 0 });
  const progress = host.documents.peek(progressId).data;
  assert.equal(progress.inflight, null);
  assert.equal(progress.headTurnId, offering.turnId);
  assert.equal(progress.nodes.length, 2, "no Roll or Back off node added");

  clock += 100;
  const rolled = await commitRoll(host, campaignId, "req-capacity-roll", offering.requestId, pending.id);
  assert.equal(host.documents.peek(rolled.turnId).data.kind, "roll");
});

function planBoundaryContext(campaign, planModel) {
  const snapshot = createEmptyWorldSnapshot({
    rngKey: "0123456789abcdef0123456789abcdef",
    storyPoint: 2,
    rulesVersion: SAVE_VERSION,
  });
  snapshot.plan = { ...snapshot.plan, mainVacant: false, threads: [] };
  const ctx = {
    campaignId: campaign.id,
    campaign,
    parentSnapshot: snapshot,
    planModel,
    action: { kind: "do", text: "Test the plan boundary." },
    storyPoint: 2,
    pathNodes: [],
  };
  const history = { replanRecaps: [], replanPreviousActions: [], storyChoices: [] };
  return { ctx, history };
}

function planBoundarySteps(pipeline) {
  return [
    {
      name: "opening Plan",
      trigger: "opening",
      run: (ctx, signal, history, timing) => pipeline.runPlanStep(ctx, signal, timing),
    },
    {
      name: "Replan",
      trigger: "no_thread",
      run: (ctx, signal, history, timing) => pipeline.runReplanStep(ctx, signal, history, RULES, timing),
    },
    {
      name: "chapter Replan",
      trigger: "chapter",
      run: (ctx, signal, history, timing) =>
        pipeline.runChapterReplanStep(ctx, signal, history, RULES, timing),
    },
    {
      name: "Story Plan",
      trigger: "story",
      run: (ctx, signal, history, timing) => pipeline.runStoryPlanStep(ctx, signal, history, RULES, timing),
    },
  ];
}

test("Plan-family initial fit throws propagate before try while fit and generation failures fall back", async (t) => {
  const host = await createHost(t, { "conn-1": {} });
  const created = await createCampaign(host);
  const campaign = created.campaign;
  const pipeline = new TurnPipeline({
    store: null,
    queue: null,
    jobs: null,
    languageModels: null,
    logger: { info() {}, warn() {}, error() {}, debug() {} },
    now: () => NOW,
    uuid: () => "00000000-0000-4000-8000-000000000001",
    nextSeed: () => "0123456789abcdef0123456789abcdef",
  });
  const steps = planBoundarySteps(pipeline);
  const signal = new AbortController().signal;
  const boom = new Error("unexpected preparation failure");

  const budgetThrowModel = {
    get maxContext() {
      throw boom;
    },
    maxOutputTokens: 8192,
  };
  for (const step of steps) {
    const { ctx, history } = planBoundaryContext(campaign, budgetThrowModel);
    const timing = { startedAt: null };
    await assert.rejects(
      step.run(ctx, signal, history, timing),
      (error) => error === boom,
      `${step.name}: budget throw escapes step`,
    );
    assert.equal(timing.startedAt, null, `${step.name}: budget throw starts no timing`);
  }

  for (const step of steps) {
    const fitThrowCampaign = {
      ...campaign,
      get premise() {
        throw boom;
      },
    };
    const model = {
      name: "Fake",
      model: "fake",
      maxContext: 64_000,
      maxOutputTokens: 8192,
    };
    const { ctx, history } = planBoundaryContext(fitThrowCampaign, model);
    const timing = { startedAt: null };
    await assert.rejects(
      step.run(ctx, signal, history, timing),
      (error) => error === boom,
      `${step.name}: initial fit throw escapes step`,
    );
    assert.equal(timing.startedAt, null, `${step.name}: initial fit throw starts no timing`);
  }

  const passThroughFit = (messages, options) => ({
    messages,
    maxTokens: options?.maxTokens ?? 1,
    estimatedTokensBefore: 10,
    estimatedTokensAfter: 10,
    trimmed: false,
  });
  let tinyChatCalls = 0;
  const tinyModel = {
    name: "Fake",
    model: "fake",
    maxContext: 1000,
    maxOutputTokens: 800,
    fitContext: passThroughFit,
    chatComplete: async () => {
      tinyChatCalls += 1;
      throw new Error("tiny context must not reach chatComplete");
    },
  };
  for (const step of steps) {
    const { ctx, history } = planBoundaryContext(campaign, tinyModel);
    const timing = { startedAt: null };
    if (step.trigger === "opening") {
      await assert.rejects(
        step.run(ctx, signal, history, timing),
        (error) => error instanceof GenerationError && error.code === "capacity",
      );
    } else {
      const result = await step.run(ctx, signal, history, timing);
      assert.equal(result.planCall.status, "failed", step.name);
      assert.equal(result.planCall.trigger, step.trigger, step.name);
      assert.equal(result.planCall.failureCode, "capacity", step.name);
      assert.equal(result.planCall.model, null, step.name);
      if (step.trigger === "no_thread") {
        assert.equal(result.planOption.mode, "replan_failed");
        assert.equal(result.chapterReplanCopy, null);
      } else {
        assert.equal(result.chapterReplanCopy.mode, "failed", step.name);
      }
    }
    assert.equal(timing.startedAt, null, `${step.name}: capacity fit starts no timing`);
  }
  assert.equal(tinyChatCalls, 0, "initial fit failures make no model calls");

  const chatCallsByName = new Map();
  for (const step of steps) {
    const model = {
      name: "Fake",
      model: "fake",
      maxContext: 64_000,
      maxOutputTokens: 8192,
      fitContext: passThroughFit,
      chatComplete: async () => {
        chatCallsByName.set(step.name, (chatCallsByName.get(step.name) ?? 0) + 1);
        throw new Error("provider offline");
      },
    };
    const { ctx, history } = planBoundaryContext(campaign, model);
    const timing = { startedAt: null };
    if (step.trigger === "opening") {
      await assert.rejects(
        step.run(ctx, signal, history, timing),
        (error) => error instanceof GenerationError && error.code === "provider_error",
      );
    } else {
      const result = await step.run(ctx, signal, history, timing);
      assert.equal(result.planCall.status, "failed", step.name);
      assert.equal(result.planCall.failureCode, "provider_error", step.name);
      assert.ok(result.planCall.model !== null, `${step.name}: generation failure keeps model metrics`);
    }
    assert.equal(timing.startedAt, NOW, `${step.name}: timing started`);
    assert.equal(chatCallsByName.get(step.name), 1, `${step.name}: one model call before failure`);
  }
});

function progressPublicationWrite(progressId) {
  return (input, current) =>
    input.id === progressId &&
    input.data != null &&
    input.data.inflight === null &&
    current != null &&
    Array.isArray(input.data.nodes) &&
    Array.isArray(current.data ? current.data.nodes : null) &&
    input.data.nodes.length === current.data.nodes.length + 1;
}

function turnBodiesForRequest(host, requestId) {
  return [...host.documents.records.values()].filter(
    (record) => record.kind === "turn" && record.data.requestId === requestId,
  );
}

function progressNodesForRequest(host, progressId, requestId) {
  return host.documents.peek(progressId).data.nodes.filter((node) => node.requestId === requestId);
}

async function publicationHost(t) {
  const { chat } = queueChat();
  const host = await createHost(t, { "conn-1": { chat } });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opened = await openCampaign(host, campaignId);
  return { host, campaignId, opened, progressId: progressIdFor(campaignId) };
}

function failProgressRereadOnPublicationWrite(host, progressId, isPublicationWrite) {
  host.documents.hooks.beforeUpdate = async (input, current) => {
    if (isPublicationWrite(input, current)) {
      host.documents.faults.add({
        op: "getById",
        when: ({ id }) => id === progressId,
        mode: "error",
        times: 1,
      });
    }
  };
}

test("a landed Progress write that throws stays unverified and the same request id replays committed", async (t) => {
  const { host, campaignId, opened, progressId } = await publicationHost(t);
  const isPublicationWrite = progressPublicationWrite(progressId);
  host.documents.faults.add({ op: "update", when: isPublicationWrite, mode: "error_after_write", times: 1 });
  failProgressRereadOnPublicationWrite(host, progressId, isPublicationWrite);

  const action = { kind: "do", text: "Push the door." };
  const started = await startAct(host, campaignId, "req-pub-landed", opened.requestId, action);
  assert.equal(started.status, 202, JSON.stringify(started.body));
  await waitForJob(host.invoke, started.body.jobId);
  host.documents.hooks.beforeUpdate = null;
  const job = host.service.jobs.getJob(started.body.jobId);
  assert.equal(job.status, "failed");
  assert.equal(job.error.code, "publication_unverified");

  // The write landed before it threw, so the node is indexed and the marker is clear.
  assert.equal(host.documents.peek(progressId).data.inflight, null);
  assert.equal(host.documents.peek(progressId).data.headTurnId, started.body.turnId);
  assert.equal(progressNodesForRequest(host, progressId, "req-pub-landed").length, 1);
  assert.equal(turnBodiesForRequest(host, "req-pub-landed").length, 1);

  const callsBefore = host.models.calls.chatInputs.length;
  const replay = await startAct(host, campaignId, "req-pub-landed", opened.requestId, action);
  assert.equal(replay.status, 200, JSON.stringify(replay.body));
  assert.deepEqual(replay.body, { status: "committed", turnId: started.body.turnId });
  assert.equal(host.models.calls.chatInputs.length, callsBefore, "the replay makes no model calls");
  assert.equal(turnBodiesForRequest(host, "req-pub-landed").length, 1, "one Turn body");
  assert.equal(
    progressNodesForRequest(host, progressId, "req-pub-landed").length,
    1,
    "the node is indexed once",
  );
});

test("an unlanded Progress write with a failed re-read recovers as interrupted on the same request id", async (t) => {
  const { host, campaignId, opened, progressId } = await publicationHost(t);
  const isPublicationWrite = progressPublicationWrite(progressId);
  host.documents.faults.add({ op: "update", when: isPublicationWrite, mode: "error", times: 1 });
  failProgressRereadOnPublicationWrite(host, progressId, isPublicationWrite);

  const action = { kind: "do", text: "Push the door." };
  const started = await startAct(host, campaignId, "req-pub-unlanded", opened.requestId, action);
  assert.equal(started.status, 202, JSON.stringify(started.body));
  await waitForJob(host.invoke, started.body.jobId);
  host.documents.hooks.beforeUpdate = null;
  const job = host.service.jobs.getJob(started.body.jobId);
  assert.equal(job.status, "failed");
  assert.equal(job.error.code, "publication_unverified");

  // The write never landed, so the marker and the unindexed Turn body remain.
  assert.equal(host.documents.peek(progressId).data.inflight?.requestId, "req-pub-unlanded");
  assert.equal(progressNodesForRequest(host, progressId, "req-pub-unlanded").length, 0);
  assert.equal(turnBodiesForRequest(host, "req-pub-unlanded").length, 1);

  const callsBefore = host.models.calls.chatInputs.length;
  const replay = await startAct(host, campaignId, "req-pub-unlanded", opened.requestId, action);
  assert.equal(replay.status, 409, JSON.stringify(replay.body));
  assert.equal(replay.body.error, "interrupted");

  // Recovery decided the outcome: the marker is cleared, the request is recorded
  // as interrupted, and the unindexed Turn body is removed.
  const progress = host.documents.peek(progressId).data;
  assert.equal(progress.inflight, null);
  assert.equal(progress.interrupted.filter((entry) => entry.requestId === "req-pub-unlanded").length, 1);
  assert.equal(progressNodesForRequest(host, progressId, "req-pub-unlanded").length, 0);
  assert.equal(turnBodiesForRequest(host, "req-pub-unlanded").length, 0);
  assert.equal(host.models.calls.chatInputs.length, callsBefore, "the retry makes no model calls");
});

test("a Turn create that lands and then throws abandons the publication", async (t) => {
  const { host, campaignId, opened, progressId } = await publicationHost(t);
  host.documents.faults.add({
    op: "create",
    when: (input) => input.kind === "turn",
    mode: "error_after_write",
    times: 1,
  });

  const started = await startAct(host, campaignId, "req-pub-create", opened.requestId, {
    kind: "do",
    text: "Push the door.",
  });
  assert.equal(started.status, 202, JSON.stringify(started.body));
  await waitForJob(host.invoke, started.body.jobId);
  const job = host.service.jobs.getJob(started.body.jobId);
  assert.equal(job.status, "failed");
  assert.equal(job.error.code, "publication_failed");

  // Abandon removed the landed Turn body and cleared the marker.
  const progress = host.documents.peek(progressId).data;
  assert.equal(progress.inflight, null);
  assert.equal(progress.headTurnId, opened.turnId);
  assert.equal(progressNodesForRequest(host, progressId, "req-pub-create").length, 0);
  assert.equal(turnBodiesForRequest(host, "req-pub-create").length, 0);
});

test("a synchronous correction whose Turn create lands and then throws fails publication and cleans up", async (t) => {
  const { host, campaignId, opened, progressId } = await publicationHost(t);
  host.documents.faults.add({
    op: "create",
    when: (input) => input.kind === "turn",
    mode: "error_after_write",
    times: 1,
  });

  const callsBefore = host.models.calls.chatInputs.length;
  const first = await host.invoke("POST", `/campaigns/${campaignId}/corrections`, {
    requestId: "req-corr-create",
    expectedHeadRequestId: opened.requestId,
    edits: [{ kind: "npc", id: "npc:1", changes: { summary: "Corrected." } }],
  });
  assert.equal(first.status, 500, JSON.stringify(first.body));
  assert.equal(first.body.error, "publication_failed");

  // The create threw after the body landed, so abandon removed the body, the
  // node was never indexed, the marker is clear, and the head never moved.
  const progress = host.documents.peek(progressId).data;
  assert.equal(progress.inflight, null);
  assert.equal(progress.headTurnId, opened.turnId);
  assert.equal(progressNodesForRequest(host, progressId, "req-corr-create").length, 0);
  assert.equal(turnBodiesForRequest(host, "req-corr-create").length, 0);
  assert.equal(host.models.calls.chatInputs.length, callsBefore, "a correction makes no model calls");
});

test("a correction with an unverified landed write returns 503 and replays committed", async (t) => {
  const { host, campaignId, opened, progressId } = await publicationHost(t);
  const isPublicationWrite = progressPublicationWrite(progressId);
  host.documents.faults.add({ op: "update", when: isPublicationWrite, mode: "error_after_write", times: 1 });
  failProgressRereadOnPublicationWrite(host, progressId, isPublicationWrite);

  const body = {
    requestId: "req-corr-landed",
    expectedHeadRequestId: opened.requestId,
    edits: [{ kind: "npc", id: "npc:1", changes: { summary: "Corrected." } }],
  };
  const first = await host.invoke("POST", `/campaigns/${campaignId}/corrections`, body);
  host.documents.hooks.beforeUpdate = null;
  assert.equal(first.status, 503, JSON.stringify(first.body));
  assert.equal(first.body.error, "publication_unverified");
  assert.equal(first.body.retry, "same_request_id");

  // The write landed, so the node is indexed and the marker is clear.
  assert.equal(host.documents.peek(progressId).data.inflight, null);
  assert.equal(progressNodesForRequest(host, progressId, "req-corr-landed").length, 1);
  assert.equal(turnBodiesForRequest(host, "req-corr-landed").length, 1);

  const callsBefore = host.models.calls.chatInputs.length;
  const replay = await host.invoke("POST", `/campaigns/${campaignId}/corrections`, body);
  assert.equal(replay.status, 200, JSON.stringify(replay.body));
  assert.equal(replay.body.status, "committed");
  assert.equal(replay.body.turnId, turnBodiesForRequest(host, "req-corr-landed")[0].id);
  assert.equal(host.models.calls.chatInputs.length, callsBefore, "a correction makes no model calls");
  assert.equal(turnBodiesForRequest(host, "req-corr-landed").length, 1, "one Turn body");
  assert.equal(progressNodesForRequest(host, progressId, "req-corr-landed").length, 1);
});

test("a correction with an unlanded write and a clean re-read fails publication and cleans up", async (t) => {
  const { host, campaignId, opened, progressId } = await publicationHost(t);
  const isPublicationWrite = progressPublicationWrite(progressId);
  host.documents.faults.add({ op: "update", when: isPublicationWrite, mode: "error", times: 1 });

  const first = await host.invoke("POST", `/campaigns/${campaignId}/corrections`, {
    requestId: "req-corr-unlanded",
    expectedHeadRequestId: opened.requestId,
    edits: [{ kind: "npc", id: "npc:1", changes: { summary: "Corrected." } }],
  });
  assert.equal(first.status, 500, JSON.stringify(first.body));
  assert.equal(first.body.error, "publication_failed");

  // The verified absence abandoned the publication: no body, no node, no marker.
  const progress = host.documents.peek(progressId).data;
  assert.equal(progress.inflight, null);
  assert.equal(progress.headTurnId, opened.turnId);
  assert.equal(progressNodesForRequest(host, progressId, "req-corr-unlanded").length, 0);
  assert.equal(turnBodiesForRequest(host, "req-corr-unlanded").length, 0);
});

test("a correction with a null Progress write is rejected as a conflict and cleans up", async (t) => {
  const { host, campaignId, opened, progressId } = await publicationHost(t);
  const isPublicationWrite = progressPublicationWrite(progressId);
  host.documents.faults.add({ op: "update", when: isPublicationWrite, mode: "null", times: 1 });

  const first = await host.invoke("POST", `/campaigns/${campaignId}/corrections`, {
    requestId: "req-corr-null",
    expectedHeadRequestId: opened.requestId,
    edits: [{ kind: "npc", id: "npc:1", changes: { summary: "Corrected." } }],
  });
  assert.equal(first.status, 409, JSON.stringify(first.body));
  assert.equal(first.body.error, "conflict");

  const progress = host.documents.peek(progressId).data;
  assert.equal(progress.inflight, null);
  assert.equal(progress.headTurnId, opened.turnId);
  assert.equal(progressNodesForRequest(host, progressId, "req-corr-null").length, 0);
  assert.equal(turnBodiesForRequest(host, "req-corr-null").length, 0);
});

test("Records JSON extraction feeds exact parser feedback into the repair packet and keeps narrow quote fix local", async () => {
  const recordsObj = {
    recap: "The gate opens.",
    usedComplication: false,
    scene: { location: "River dock", present: ["player"] },
    npcs: [],
    quests: [],
    facts: [],
    pressures: [],
    suggestions: [],
  };
  const validText = JSON.stringify(recordsObj);
  const slipText = validText.replace('"usedComplication":false', '"usedComplication:false');
  assert.notEqual(slipText, validText);

  const evaluateRecords = (raw) => {
    const validation = validateRecordsResponse(raw, {
      probeId: "req-json-repair-cp4",
      opening: false,
      existing: { npcs: {}, quests: {}, pressures: {}, facts: {} },
      parentSceneLocation: "River dock",
      checkPending: false,
    });
    if (!validation.ok) {
      return {
        ok: false,
        failure: "format",
        formatErrors: validation.formatErrors,
        semanticErrors: validation.semanticErrors,
        repairIssues: validation.formatErrors,
      };
    }
    return { ok: true, value: validation.value, semanticErrors: validation.semanticErrors };
  };

  const runGenerator = (replies, evaluate = evaluateRecords) => {
    const calls = [];
    let index = 0;
    const model = {
      name: "FakeProvider",
      connectionId: "conn-records",
      model: "fake-records",
      maxContext: 100000,
      maxOutputTokens: 8192,
      chatComplete: async (messages) => {
        calls.push(messages);
        const content = replies[Math.min(index, replies.length - 1)];
        index += 1;
        return { content, finishReason: "stop" };
      },
      fitContext: (messages, options) => ({
        messages,
        maxTokens: options?.maxTokens,
        estimatedTokensBefore: 100,
        estimatedTokensAfter: 100,
        trimmed: false,
      }),
    };
    return {
      calls,
      promise: generateWithRepair({
        model,
        signal: new AbortController().signal,
        buildFirstMessages: () => [
          { role: "system", content: "Records system." },
          { role: "user", content: "Records user." },
        ],
        buildRepairMessages: ({ previousOutput, formatErrors }) => [
          { role: "system", content: "Records system." },
          repairTurn("records", previousOutput, formatErrors),
        ],
        evaluate,
      }),
    };
  };

  // The missing-quote slip parses and validates on the first try with no repair call.
  {
    const { calls, promise } = runGenerator([slipText]);
    const outcome = await promise;
    assert.equal(outcome.result.usedComplication, false);
    assert.equal(outcome.result.recap, "The gate opens.");
    assert.equal(outcome.metrics.repairAttempted, false);
    assert.equal(calls.length, 1);
  }

  // After the quote fix, the object still goes through full validation and normal repair.
  {
    const partial = '{"usedComplication:false}';
    const extracted = extractJsonObject(partial);
    assert.equal(extracted.ok, true);
    assert.equal(extracted.value.usedComplication, false);
    const { calls, promise } = runGenerator([partial, validText]);
    const outcome = await promise;
    assert.equal(outcome.result.recap, "The gate opens.");
    assert.equal(outcome.metrics.repairAttempted, true);
    assert.equal(outcome.metrics.repairSucceeded, true);
    assert.equal(calls.length, 2);
    const repairText = calls[1].map((message) => message.content).join("\n");
    assert.match(repairText, /records\.missing_key/u);
  }

  // A75 slip shape: an extra `}` closing the facts array early. No extra-brace fix runs.
  const withFact = JSON.stringify({
    ...recordsObj,
    facts: [{ op: "add", text: "The seal is pressed.", kind: "condition" }],
  });
  const a75Like = withFact.replace('"}],"pressures"', '"}}],"pressures"');
  assert.notEqual(a75Like, withFact);
  let parserMessage = "";
  try {
    JSON.parse(a75Like);
    assert.fail("a75Like must fail plain JSON.parse");
  } catch (error) {
    parserMessage = error.message.replace(/\s+/gu, " ").trim().slice(0, 200);
  }
  assert.match(parserMessage, /Expected ',' or '\]' after array element/u);
  assert.match(parserMessage, /position \d+/u);
  const positionText = /position \d+/u.exec(parserMessage)[0];

  // Both attempts malformed: exact parser message + position reaches repair packet,
  // only one repair runs, and the failure is the normal format_invalid path.
  {
    let evaluateCalls = 0;
    const countingEvaluate = (raw) => {
      evaluateCalls += 1;
      return evaluateRecords(raw);
    };
    const { calls, promise } = runGenerator([a75Like, a75Like], countingEvaluate);
    await assert.rejects(promise, (error) => {
      assert.ok(error instanceof GenerationError);
      assert.equal(error.code, "format_invalid");
      assert.equal(error.metrics?.repairAttempted, true);
      assert.equal(error.metrics?.repairSucceeded, false);
      return true;
    });
    assert.equal(calls.length, 2, "one first call and one repair call only");
    assert.equal(evaluateCalls, 0, "unparseable JSON never reaches full state validation");
    const repairMessages = calls[1];
    const repairUser = repairMessages[repairMessages.length - 1].content;
    const formatBlock = repairUser.split("Format errors:")[1].split("Previous reply:")[0];
    assert.ok(formatBlock.includes("json.not_json"), formatBlock);
    assert.ok(formatBlock.includes(parserMessage), formatBlock);
    assert.ok(formatBlock.includes(positionText), formatBlock);
    assert.equal(formatBlock.includes("The response is not a JSON object."), false, formatBlock);
    assert.ok(repairUser.includes("Previous reply:\n" + a75Like.slice(0, 500)));
  }

  // A75 first attempt followed by valid repair returns to the normal validated result.
  {
    let evaluateCalls = 0;
    const countingEvaluate = (raw) => {
      evaluateCalls += 1;
      return evaluateRecords(raw);
    };
    const { calls, promise } = runGenerator([a75Like, validText], countingEvaluate);
    const outcome = await promise;
    assert.equal(outcome.result.recap, "The gate opens.");
    assert.equal(outcome.metrics.repairAttempted, true);
    assert.equal(outcome.metrics.repairSucceeded, true);
    assert.equal(calls.length, 2);
    assert.equal(evaluateCalls, 1);
  }

  // Non-syntax failures and long parser messages stay bounded.
  assert.deepEqual(extractJsonObject(""), { ok: false, code: "empty" });
  assert.deepEqual(extractJsonObject("[]"), { ok: false, code: "not_object" });
  const huge = extractJsonObject(`{"${"x".repeat(5000)}`);
  assert.equal(huge.ok, false);
  assert.ok(huge.detail.length <= 200);
});
