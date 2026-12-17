import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { turnGmView, turnView } from "../src/server/views.ts";
import { actOutcome, openingOutcome } from "./core-helpers.mjs";
import { CHECK_TIER_TABLE } from "../src/core/check.ts";
import { createEmptyWorldSnapshot } from "../src/core/world.ts";
import { validateTurnDocument } from "../src/core/turn.ts";
import {
  commitAct,
  createCampaign,
  createHost,
  decisionReply,
  openCampaign,
  proseReply,
  recordsReply,
  scriptedChat,
} from "./host-kit.mjs";

const RNG = "aaaaaaaaaaaa1111bbbbbbbbbbbb2222";
const RNG2 = "cccccccccccc3333dddddddddddd4444";
const SEED = "0123456789abcdef0123456789abcdef";

function hiddenKeyPaths(value, path = "", keys = []) {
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

test("Turn views redact hidden state and new notice fields, and the GM view adds new fields", () => {
  const opening = openingOutcome({
    raw: {
      recap: "Rain falls.",
      usedComplication: false,
      scene: { location: "River dock", present: ["new:npc:0"] },
      npcs: [
        {
          op: "create",
          ref: "new:npc:0",
          name: "Ferryman",
          knownToPlayer: true,
          role: "Guide",
          want: "HIDDEN_WANT",
          nextAction: "HIDDEN_NEXT",
        },
      ],
      quests: [],
      facts: [],
      pressures: [
        {
          op: "create",
          ref: "new:pressure:0",
          name: "HIDDEN_PRESSURE",
          goal: "HIDDEN_GOAL",
          nextMove: "HIDDEN_MOVE",
          sign: "HIDDEN_SIGN",
          consequence: "HIDDEN_CONSEQUENCE",
        },
      ],
      suggestions: [],
    },
    probeId: "req-open",
    rngKey: RNG,
    parent: createEmptyWorldSnapshot({ rngKey: RNG, storyPoint: 1, rulesVersion: 2 }),
    storyPoint: 1,
    rulesVersion: 2,
  });
  assert.equal(opening.ok, true);
  const offer = { ...CHECK_TIER_TABLE.easy, stake: "Force", onCost: "Cost", onMiss: "Miss" };
  const act = actOutcome({
    raw: {
      recap: "You reach.",
      usedComplication: false,
      scene: { location: "River dock", present: ["npc:1"] },
      npcs: [],
      quests: [],
      facts: [],
      pressures: [],
      suggestions: [{ kind: "say", text: "Ask." }],
    },
    probeId: "req-act",
    rngKey: RNG2,
    parent: opening.snapshot,
    storyPoint: 2,
    rulesVersion: 2,
    seed: SEED,
    sha256: (value) => createHash("sha256").update(value).digest("hex"),
    decidedCheck: offer,
  });
  assert.equal(act.ok, true);
  const model = {
    modelName: "fixture",
    providerImplementation: "fixture",
    usage: { promptTokens: 1, outputTokens: 2, reasoningTokens: null },
    latencyMs: 5,
    finishReason: "stop",
    repairAttempted: false,
    repairSucceeded: false,
  };
  const notices = [
    { code: "check_decision_failed", path: "checkDecision", message: "Played without a roll." },
    { code: "check_link_dropped", path: "checkDecision.pressureId", message: "Hidden link." },
    { code: "records_failed", path: "records", message: "Story saved." },
    { code: "records_item_dropped", path: "records.suggestions[0]", message: "Public item." },
    { code: "records_item_dropped", path: "records.pressures[0]", message: "Hidden pressure." },
    { code: "records_item_dropped", path: "records.usedComplication", message: "Hidden flag." },
    { code: "records_item_dropped", path: "records.npcs[0].want", message: "Hidden want." },
    { code: "records_item_dropped", path: "records.npcs[0].nextAction", message: "Hidden next." },
  ];
  const turnInput = {
    schemaVersion: 2,
    id: "tavola:turn:00000000-0000-4000-8000-000000000002",
    campaignId: "tavola:campaign:00000000-0000-4000-8000-000000000001",
    parentId: "tavola:turn:00000000-0000-4000-8000-000000000001",
    kind: "act",
    requestId: "req-act",
    requestHash: "a".repeat(64),
    request: {
      kind: "act",
      parentRequestId: "req-open",
      expectedHeadRequestId: "req-open",
      regenerateTargetRequestId: null,
      action: { kind: "do", text: "Force the gate." },
    },
    storyPoint: 2,
    rulesVersion: 2,
    response: {
      prose: "You reach.",
      recap: "You reach.",
      suggestions: [],
      check: act.response.check,
    },
    roll: null,
    backOff: null,
    move: null,
    operations: act.operations,
    notices,
    model,
    records: { status: "applied", model, failureCode: null },
    checkDecision: { status: "check", model, failureCode: null },
    timing: {
      requestedAt: "2026-12-17T00:00:00.000Z",
      startedAt: "2026-12-17T00:00:01.000Z",
      proseReadyAt: "2026-12-17T00:00:02.000Z",
    },
    stateAfter: act.snapshot,
    createdAt: "2026-12-17T00:00:03.000Z",
  };
  const validated = validateTurnDocument(turnInput);
  assert.equal(validated.ok, true, JSON.stringify(validated));
  const view = turnView(validated.value);
  const normalBody = JSON.stringify(view);
  assert.equal(Object.hasOwn(view, "timing"), false);
  assert.equal(Object.hasOwn(view, "checkDecision"), false);
  assert.equal(Object.hasOwn(view, "records"), false);
  for (const forbidden of [
    "HIDDEN_PRESSURE",
    "HIDDEN_GOAL",
    "HIDDEN_MOVE",
    "HIDDEN_SIGN",
    "HIDDEN_CONSEQUENCE",
    "HIDDEN_WANT",
    "HIDDEN_NEXT",
    "result",
    "seed",
    "rngKey",
    "pressureId",
  ]) {
    assert.equal(normalBody.includes(forbidden), false, forbidden);
  }
  assert.deepEqual(
    view.notices.map((notice) => notice.code),
    ["check_decision_failed", "records_failed", "records_item_dropped"],
  );
  assert.equal(
    view.notices.some((notice) => notice.message === "Hidden pressure."),
    false,
  );
  assert.deepEqual(view.suggestions, []);
  assert.equal(view.check.tier, "easy");
  assert.equal("successAt" in view.check, false);
  assert.equal(JSON.stringify(view.check).includes("pressureId"), false);
  assert.deepEqual(
    hiddenKeyPaths(view, "", ["pressures", "pendingMove", "causeLog", "want", "nextAction", "goal"]),
    [],
  );

  const gm = turnGmView(validated.value);
  assert.ok(gm.timing.requestedAt);
  assert.equal(gm.checkDecision.status, "check");
  assert.equal(gm.records.status, "applied");
  assert.equal(gm.notices.length, notices.length);
  assert.equal(
    gm.notices.some(
      (notice) => notice.code === "check_link_dropped" && notice.path === "checkDecision.pressureId",
    ),
    true,
  );
  assert.equal(
    gm.notices.some(
      (notice) => notice.path === "records.pressures[0]" && notice.message === "Hidden pressure.",
    ),
    true,
  );
  assert.equal(JSON.stringify(gm).includes("rngKey"), false);
  assert.equal(JSON.stringify(gm).includes("nextMove"), false);
  assert.equal(JSON.stringify(turnGmView(validated.value)).includes("HIDDEN"), false);
});

test("normal campaign and turn routes omit timing, checkDecision, records, and hidden state; gm=1 includes the new blocks", async (t) => {
  const chat = scriptedChat({
    decision: () => decisionReply(null),
    narrator: () => proseReply("The ferryman looks up."),
    records: () =>
      recordsReply({
        recap: "The ferryman looks up.",
        suggestions: [{ kind: "say", text: "Ask about the lock." }],
        pressures: [
          {
            op: "create",
            ref: "new:pressure:0",
            name: "Hidden pressure",
            goal: "Stay hidden",
            nextMove: "Wait",
            sign: "A chill",
            consequence: "Trouble",
          },
        ],
      }),
  });
  const host = await createHost(t, { "conn-1": { chat } });
  const created = await createCampaign(host);
  const campaignId = created.campaign.id;
  const opened = await openCampaign(host, campaignId);
  const act = await commitAct(host, campaignId, "req-act", opened.requestId, {
    kind: "say",
    text: "Ask about the lock.",
  });
  const detail = await host.invoke("GET", `/campaigns/${campaignId}`);
  assert.equal(detail.status, 200, JSON.stringify(detail.body));
  assert.equal(Object.hasOwn(detail.body.headTurn, "timing"), false);
  assert.equal(Object.hasOwn(detail.body.headTurn, "checkDecision"), false);
  assert.equal(Object.hasOwn(detail.body.headTurn, "records"), false);
  assert.equal(JSON.stringify(detail.body).includes("pressure:1"), false);
  const normalTurn = await host.invoke("GET", `/campaigns/${campaignId}/turns/${act.turnId}`);
  assert.equal(normalTurn.status, 200);
  assert.equal(Object.hasOwn(normalTurn.body.turn, "timing"), false);
  assert.equal(Object.hasOwn(normalTurn.body.turn, "checkDecision"), false);
  assert.equal(Object.hasOwn(normalTurn.body.turn, "records"), false);
  assert.equal(Object.hasOwn(normalTurn.body, "gm"), false);
  assert.equal(JSON.stringify(normalTurn.body).includes("pressureId"), false);
  assert.equal(JSON.stringify(normalTurn.body).includes('"result"'), false);
  assert.deepEqual(normalTurn.body.turn.suggestions, [{ kind: "say", text: "Ask about the lock." }]);
  assert.equal(
    normalTurn.body.turn.notices.some(
      (notice) =>
        notice.code === "records_item_dropped" &&
        notice.message === "Pressure creation is allowed only in the opening response.",
    ),
    false,
    "the hidden pressure notice stays out of the normal view",
  );

  const gmTurn = await host.invoke("GET", `/campaigns/${campaignId}/turns/${act.turnId}?gm=1`);
  assert.equal(gmTurn.status, 200);
  assert.equal(gmTurn.body.gm.checkDecision.status, "none");
  assert.equal(gmTurn.body.gm.records.status, "applied");
  assert.ok(gmTurn.body.gm.timing.startedAt);
  assert.equal(gmTurn.body.gm.timing.proseReadyAt !== null, true);
  const hiddenPressureNotice = gmTurn.body.gm.notices.find(
    (notice) => notice.path === "records.pressures[0]",
  );
  assert.deepEqual(hiddenPressureNotice, {
    code: "records_item_dropped",
    path: "records.pressures[0]",
    message: "Pressure creation is allowed only in the opening response.",
  });
  assert.equal(JSON.stringify(gmTurn.body.gm).includes("rngKey"), false);
  assert.equal(JSON.stringify(gmTurn.body.gm).includes("result"), false);
  assert.equal(JSON.stringify(gmTurn.body.gm).includes("seed"), false);
});
