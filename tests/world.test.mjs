import test from "node:test";
import assert from "node:assert/strict";
import {
  campaignView,
  prepareCampaignFirstMutation,
  readCampaign,
  validateCampaignDocument,
} from "../src/core/campaign.ts";
import {
  canonicalJson,
  canonicalJsonLength,
  tryCanonicalJson,
  withinCanonicalBudget,
} from "../src/core/canonical.ts";
import { evaluateOpeningResponse, reduceOpening } from "../src/core/opening.ts";
import { validateModelResponse } from "../src/core/response.ts";
import { validateProgressDocument } from "../src/core/progress.ts";
import { validateTurnDocument } from "../src/core/turn.ts";
import { RULES_V1, pressureCadenceForVersion } from "../src/core/rules.ts";
import { createEmptyWorldSnapshot, validateWorldSnapshot } from "../src/core/world.ts";

const NOW = "2026-12-15T00:00:00.000Z";
const CAMPAIGN_ID = "tavola:campaign:00000000-0000-4000-8000-000000000001";
const RNG_KEY = "0123456789abcdef0123456789abcdef";
const REQUEST_HASH = "a".repeat(64);

function v1Document(overrides = {}) {
  return {
    schemaVersion: 1,
    id: CAMPAIGN_ID,
    title: "Flooded City",
    premise: "A river city floods while the locks stay closed.",
    tone: "hopeful mystery",
    playerName: "Mira",
    playerDescription: "A ferry pilot.",
    narratorConnectionId: "conn-1",
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

function v2Document(overrides = {}) {
  return {
    schemaVersion: 2,
    id: CAMPAIGN_ID,
    title: "Flooded City",
    premise: "A river city floods while the locks stay closed.",
    tone: "hopeful mystery",
    writingDirections: "Keep the prose quiet and rain-soaked.",
    playerName: "Mira",
    playerDescription: "A ferry pilot.",
    contentSetting: "Mystery",
    contentLimits: "No graphic harm.",
    narratorConnectionId: "conn-1",
    seed: RNG_KEY,
    rulesVersion: 1,
    lifecycle: "ready",
    savePoints: [],
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

function openingResponse(overrides = {}) {
  const { changes: changeOverrides, ...topOverrides } = overrides;
  const changes = {
    npcs: [{ op: "create", ref: "new:npc:0", name: "Ferryman", role: "Guide", status: "active" }],
    quests: [
      {
        op: "create",
        ref: "new:quest:0",
        title: "Open the east lock",
        kind: "main",
        objective: "Find the lock key.",
        giver: "new:npc:0",
        involved: ["new:npc:0"],
        pressureId: "new:pressure:0",
      },
    ],
    facts: [
      { op: "add", text: "The ferryman fears the Lock Guild.", kind: "revelation", about: "new:npc:0" },
    ],
    pressures: [
      {
        op: "create",
        ref: "new:pressure:0",
        name: "Lock Guild",
        goal: "Keep the gates closed.",
        nextMove: "Send a patrol to the east dock.",
        sign: "Hooded lanterns move along the quay.",
        consequence: "The lower district floods.",
        actor: "new:npc:0",
      },
      {
        op: "create",
        ref: "new:pressure:1",
        name: "Flood Tide",
        goal: "Rise before dawn.",
        nextMove: "Break the lower levee.",
        sign: "Water seeps through the stones.",
        consequence: "The docks sink.",
      },
    ],
    scene: { location: "East dock", present: ["new:npc:0", "player"] },
    ...(changeOverrides ?? {}),
  };
  return {
    beats: [
      { kind: "narration", text: "Rain falls on the flooded river city." },
      { kind: "dialogue", speaker: "Ferryman", text: "The locks stay shut tonight." },
    ],
    recap: "The ferryman warns that the locks stay shut.",
    choices: [
      { kind: "say", text: "Ask about the lock key." },
      { kind: "do", text: "Check the east dock." },
    ],
    ...topOverrides,
    changes,
  };
}

function emptyParent() {
  return createEmptyWorldSnapshot({ rngKey: RNG_KEY, storyPoint: 1 });
}

function evaluate(raw, options = {}) {
  return evaluateOpeningResponse({
    raw,
    probeId: options.probeId ?? "req-1",
    rngKey: options.rngKey ?? RNG_KEY,
    parent: options.parent ?? emptyParent(),
    storyPoint: options.storyPoint ?? 1,
    rulesVersion: options.rulesVersion ?? 1,
    ...(options.existing !== undefined ? { existing: options.existing } : {}),
  });
}

test("v1 and v2 campaign documents migrate in memory without writes and views hide the seed", () => {
  const read = readCampaign(v1Document());
  assert.equal(read.ok, true);
  if (!read.ok) return;
  assert.equal(read.storedVersion, 1);
  assert.equal(read.needsPersist, true);
  assert.equal(read.campaign.schemaVersion, 3);
  assert.equal(read.campaign.seed, null);
  assert.equal(read.campaign.rulesVersion, 1);
  assert.equal(read.campaign.lifecycle, "ready");
  assert.deepEqual(read.campaign.savePoints, []);
  assert.equal(read.campaign.writingDirections, "");
  assert.equal(read.campaign.contentBoundaries, "");
  assert.equal(read.campaign.recordsConnectionId, null);
  assert.equal(read.campaign.openingPlan, "");
  assert.equal(read.campaign.id, CAMPAIGN_ID);
  assert.equal(read.campaign.narratorConnectionId, "conn-1");

  const view = campaignView(read.campaign);
  assert.equal(Object.hasOwn(view, "seed"), false);
  assert.equal(view.id, CAMPAIGN_ID);

  const v2 = readCampaign(v2Document());
  assert.equal(v2.ok, true);
  if (!v2.ok) return;
  assert.equal(v2.storedVersion, 2);
  assert.equal(v2.needsPersist, true);
  assert.equal(v2.campaign.schemaVersion, 3);
  assert.equal(v2.campaign.contentBoundaries, "Mystery\n\nNo graphic harm.");
  assert.equal(v2.campaign.recordsConnectionId, null);
  assert.equal(v2.campaign.openingPlan, "");
  assert.equal(v2.campaign.seed, RNG_KEY);
  assert.equal(v2.campaign.rulesVersion, 1);
  assert.equal(Object.hasOwn(campaignView(v2.campaign), "seed"), false);

  const newer = readCampaign(v2Document({ schemaVersion: 4 }));
  assert.equal(newer.ok, false);
  if (!newer.ok) assert.equal(newer.kind, "unsupported");

  const invalid = readCampaign(v2Document({ seed: null }));
  assert.equal(invalid.ok, false);
  if (!invalid.ok) assert.equal(invalid.kind, "invalid");

  const first = prepareCampaignFirstMutation(read.campaign, "ffffffffffffffffffffffffffffffff", NOW);
  assert.equal(first.seed, "ffffffffffffffffffffffffffffffff");
  assert.equal(first.schemaVersion, 3);
  assert.equal(first.id, CAMPAIGN_ID);
  assert.equal(first.createdAt, NOW);
  assert.equal(first.narratorConnectionId, "conn-1");
  const second = prepareCampaignFirstMutation(first, "11111111111111111111111111111111", NOW);
  assert.equal(second.seed, "ffffffffffffffffffffffffffffffff");
  assert.equal(validateCampaignDocument(first).ok, true);
  assert.equal(validateCampaignDocument({ ...first, seed: null }).ok, false);
  assert.equal(validateCampaignDocument(read.campaign).ok, false);
});

test("schema 2 content setting and limits merge into content boundaries for all empty combinations", () => {
  const combinations = [
    {
      label: "both empty",
      contentSetting: "",
      contentLimits: "",
      expected: "",
    },
    {
      label: "setting only",
      contentSetting: "Teen mystery.",
      contentLimits: "",
      expected: "Teen mystery.",
    },
    {
      label: "limits only",
      contentSetting: "",
      contentLimits: "No graphic harm.",
      expected: "No graphic harm.",
    },
    {
      label: "both non-empty",
      contentSetting: "Teen mystery.",
      contentLimits: "No graphic harm.",
      expected: "Teen mystery.\n\nNo graphic harm.",
    },
  ];
  for (const entry of combinations) {
    const result = readCampaign(
      v2Document({
        contentSetting: entry.contentSetting,
        contentLimits: entry.contentLimits,
      }),
    );
    assert.equal(result.ok, true, entry.label);
    if (!result.ok) continue;
    assert.equal(result.storedVersion, 2, entry.label);
    assert.equal(result.needsPersist, true, entry.label);
    assert.equal(result.campaign.schemaVersion, 3, entry.label);
    assert.equal(result.campaign.contentBoundaries, entry.expected, entry.label);
    assert.equal(result.campaign.recordsConnectionId, null, entry.label);
    assert.equal(result.campaign.openingPlan, "", entry.label);
    assert.equal(result.campaign.rulesVersion, 1, entry.label);
  }
});

test("campaign schema 3 accepts rules 1 or 2 and rejects new field limits over their code point bounds", () => {
  const base = {
    schemaVersion: 3,
    id: CAMPAIGN_ID,
    title: "Flooded City",
    premise: "A river city floods while the locks stay closed.",
    tone: "hopeful mystery",
    writingDirections: "",
    playerName: "Mira",
    playerDescription: "A ferry pilot.",
    contentBoundaries: "Teen mystery.\n\nNo graphic harm.",
    recordsConnectionId: null,
    openingPlan: "",
    narratorConnectionId: "conn-1",
    seed: RNG_KEY,
    rulesVersion: 1,
    lifecycle: "ready",
    savePoints: [],
    createdAt: NOW,
    updatedAt: NOW,
  };
  assert.equal(validateCampaignDocument(base).ok, true);
  assert.equal(validateCampaignDocument({ ...base, rulesVersion: 2 }).ok, true);
  assert.equal(validateCampaignDocument({ ...base, rulesVersion: 3 }).ok, false);
  assert.equal(validateCampaignDocument({ ...base, tone: "t".repeat(1000) }).ok, true);
  assert.equal(validateCampaignDocument({ ...base, tone: "t".repeat(1001) }).ok, false);
  assert.equal(validateCampaignDocument({ ...base, contentBoundaries: "b".repeat(2400) }).ok, true);
  assert.equal(validateCampaignDocument({ ...base, contentBoundaries: "b".repeat(2401) }).ok, false);
  assert.equal(validateCampaignDocument({ ...base, openingPlan: "p".repeat(4000) }).ok, true);
  assert.equal(validateCampaignDocument({ ...base, openingPlan: "p".repeat(4001) }).ok, false);
  assert.equal(validateCampaignDocument({ ...base, recordsConnectionId: "conn-records" }).ok, true);
  assert.equal(validateCampaignDocument({ ...base, recordsConnectionId: "random" }).ok, false);
});

test("opening snapshot uses counter ids, resolves local refs, assigns clocks and cadence, and has no document ids", () => {
  const outcome = evaluate(openingResponse());
  assert.equal(outcome.ok, true, JSON.stringify(outcome));
  if (!outcome.ok) return;
  const snapshot = outcome.snapshot;
  assert.equal(snapshot.schemaVersion, 1);
  assert.equal(snapshot.rulesVersion, 1);
  assert.equal(snapshot.storyPoint, 1);
  assert.equal(snapshot.rngKey, RNG_KEY);
  assert.deepEqual(snapshot.counters, { npc: 1, quest: 1, pressure: 2, fact: 1 });
  assert.equal(snapshot.npcs[0].id, "npc:1");
  assert.equal(snapshot.npcs[0].status, "active");
  assert.equal(snapshot.quests[0].id, "quest:1");
  assert.equal(snapshot.quests[0].status, "active");
  assert.equal(snapshot.quests[0].giverId, "npc:1");
  assert.deepEqual(snapshot.quests[0].involvedIds, ["npc:1"]);
  assert.equal(snapshot.quests[0].pressureId, "pressure:1");
  assert.equal(snapshot.pressures[0].id, "pressure:1");
  assert.equal(snapshot.pressures[0].actorId, "npc:1");
  assert.equal(snapshot.facts[0].id, "fact:1");
  assert.equal(snapshot.facts[0].aboutId, "npc:1");
  assert.deepEqual(snapshot.scene, { location: "East dock", presentIds: ["npc:1", "player"] });
  assert.equal(snapshot.pendingCheck, null);
  assert.equal(snapshot.pendingMove, null);
  assert.deepEqual(snapshot.carriedEvents, []);
  assert.deepEqual(snapshot.causeLog, []);

  for (const pressure of snapshot.pressures) {
    assert.deepEqual(pressure.clock, { segments: 4, filled: 0 });
    assert.equal(pressure.status, "active");
    assert.equal(pressure.lastMoveStoryPoint, 1);
    assert.equal(pressure.nudgedStoryPoint, null);
  }
  assert.deepEqual(
    snapshot.pressures.map((pressure) => pressure.cadence),
    [3, 4],
  );
  assert.equal(RULES_V1.clockSegments, 4);
  assert.equal(pressureCadenceForVersion(1, 0), 3);
  assert.equal(pressureCadenceForVersion(1, 3), 6);
  assert.equal(pressureCadenceForVersion(1, 4), null);

  assert.equal(outcome.operations.npcs[0].id, "npc:1");
  assert.equal(outcome.operations.pressures[0].id, "pressure:1");
  assert.equal(outcome.operations.quests[0].id, "quest:1");
  assert.equal(outcome.operations.quests[0].pressureId, "pressure:1");
  assert.equal(outcome.operations.facts[0].id, "fact:1");
  assert.deepEqual(outcome.operations.scene.present, ["npc:1", "player"]);

  const serialized = canonicalJson(snapshot);
  assert.equal(serialized.includes("tavola:"), false);
  assert.equal(serialized.includes(CAMPAIGN_ID), false);
  assert.equal(serialized.includes("req-1"), false);
  assert.equal(validateWorldSnapshot(snapshot).ok, true);
});

test("four accepted pressures get cadence 3, 4, 5, 6", () => {
  const raw = openingResponse({
    changes: {
      pressures: [0, 1, 2, 3].map((index) => ({
        op: "create",
        ref: `new:pressure:${index}`,
        name: `Pressure ${index}`,
        goal: "Goal",
        nextMove: "Move",
        sign: "Sign",
        consequence: "Consequence",
      })),
      quests: [
        {
          op: "create",
          ref: "new:quest:0",
          title: "Main",
          kind: "main",
          objective: "Objective",
        },
      ],
    },
  });
  const outcome = evaluate(raw);
  assert.equal(outcome.ok, true);
  if (!outcome.ok) return;
  assert.deepEqual(
    outcome.snapshot.pressures.map((pressure) => pressure.cadence),
    [3, 4, 5, 6],
  );
});

test("rejected creates consume no counter and dependent refs to them reject the update", () => {
  const raw = openingResponse({
    changes: {
      npcs: [
        { op: "create", ref: "new:npc:0", name: "x".repeat(81) },
        { op: "create", ref: "new:npc:1", name: "Ferryman" },
      ],
      quests: [
        {
          op: "create",
          ref: "new:quest:0",
          title: "Too long objective",
          kind: "main",
          objective: "x".repeat(301),
        },
        {
          op: "create",
          ref: "new:quest:1",
          title: "Open the east lock",
          kind: "main",
          objective: "Find the lock key.",
          pressureId: "new:pressure:0",
        },
        { op: "update", id: "new:quest:0", changes: { status: "active" } },
        { op: "update", id: "new:quest:1", changes: { status: "active" } },
      ],
      scene: { location: "East dock", present: ["new:npc:1"] },
    },
  });
  const outcome = evaluate(raw);
  assert.equal(outcome.ok, true, JSON.stringify(outcome));
  if (!outcome.ok) return;
  assert.deepEqual(outcome.snapshot.counters.npc, 1);
  assert.deepEqual(outcome.snapshot.counters.quest, 1);
  assert.equal(outcome.snapshot.npcs[0].id, "npc:1");
  assert.equal(outcome.snapshot.npcs[0].name, "Ferryman");
  assert.equal(outcome.snapshot.quests[0].id, "quest:1");
  assert.equal(outcome.snapshot.quests[0].status, "active");
  assert.equal(outcome.operations.quests.length, 2);
  assert.ok(
    outcome.semanticErrors.some(
      (entry) => entry.path === "changes.quests[2].id" && entry.code === "local_ref_unknown",
    ),
  );
  assert.ok(outcome.notices.some((entry) => entry.code === "operation_rejected"));
});

test("opening-created side quests start offered while main quests start active", () => {
  const raw = openingResponse({
    changes: {
      quests: [
        {
          op: "create",
          ref: "new:quest:0",
          title: "Open the lock",
          kind: "main",
          objective: "Find the key.",
        },
        {
          op: "create",
          ref: "new:quest:1",
          title: "Help the ferryman",
          kind: "side",
          objective: "Repair the boat.",
        },
      ],
    },
  });
  const outcome = evaluate(raw);
  assert.equal(outcome.ok, true, JSON.stringify(outcome));
  if (!outcome.ok) return;
  const main = outcome.snapshot.quests.find((quest) => quest.id === "quest:1");
  const side = outcome.snapshot.quests.find((quest) => quest.id === "quest:2");
  assert.equal(main.status, "active");
  assert.equal(side.status, "offered");
});

test("protected fields reject their operation and never apply", () => {
  const raw = openingResponse({
    changes: {
      npcs: [
        { op: "create", ref: "new:npc:0", name: "Ferryman", id: "npc:99", clock: 4 },
        { op: "create", ref: "new:npc:1", name: "Warden" },
      ],
      pressures: [
        {
          op: "create",
          ref: "new:pressure:0",
          name: "Lock Guild",
          goal: "Keep the gates closed.",
          nextMove: "Send a patrol.",
          sign: "Lanterns move.",
          consequence: "The district floods.",
          cadence: 1,
          clock: 1,
        },
        {
          op: "create",
          ref: "new:pressure:1",
          name: "Flood Tide",
          goal: "Rise.",
          nextMove: "Break the levee.",
          sign: "Water seeps.",
          consequence: "The docks sink.",
        },
      ],
      scene: { location: "East dock", present: ["new:npc:1"] },
    },
  });
  const outcome = evaluate(raw);
  assert.equal(outcome.ok, true, JSON.stringify(outcome));
  if (!outcome.ok) return;
  assert.equal(outcome.snapshot.npcs.length, 1);
  assert.equal(outcome.snapshot.npcs[0].name, "Warden");
  assert.equal(outcome.snapshot.npcs[0].id, "npc:1");
  assert.equal(outcome.snapshot.pressures.length, 1);
  assert.equal(outcome.snapshot.pressures[0].name, "Flood Tide");
  assert.equal(outcome.snapshot.pressures[0].cadence, 3);
  assert.deepEqual(outcome.snapshot.pressures[0].clock, { segments: 4, filled: 0 });
  assert.ok(
    outcome.semanticErrors.some(
      (entry) => entry.path === "changes.npcs[0].id" && entry.code === "protected_field",
    ),
  );
  assert.ok(outcome.notices.some((entry) => entry.code === "operation_rejected"));
});

test("optional refs drop with notices while the containing valid operation survives", () => {
  const raw = openingResponse({
    changes: {
      quests: [
        {
          op: "create",
          ref: "new:quest:0",
          title: "Find the key",
          kind: "main",
          objective: "Find the lock key.",
          giver: "new:npc:7",
          involved: ["new:npc:0", "npc:99"],
          pressureId: "pressure:99",
        },
      ],
      facts: [{ op: "add", text: "A rumor.", about: "" }],
      scene: { location: "East dock", present: ["new:npc:0", "npc:99", ""] },
    },
  });
  const outcome = evaluate(raw);
  assert.equal(outcome.ok, true, JSON.stringify(outcome));
  if (!outcome.ok) return;
  assert.equal(outcome.snapshot.quests[0].giverId, undefined);
  assert.deepEqual(outcome.snapshot.quests[0].involvedIds, ["npc:1"]);
  assert.equal(outcome.snapshot.quests[0].pressureId, undefined);
  assert.equal(outcome.snapshot.facts[0].aboutId, undefined);
  assert.deepEqual(outcome.snapshot.scene.presentIds, ["npc:1"]);
  assert.ok(outcome.notices.some((entry) => entry.code === "optional_ref_dropped"));
  assert.ok(outcome.notices.some((entry) => entry.code === "optional_ref_omitted"));
});

test("one pressure commits with a notice and zero pressures fail as incomplete", () => {
  const one = openingResponse({
    changes: {
      pressures: [
        {
          op: "create",
          ref: "new:pressure:0",
          name: "Lock Guild",
          goal: "Keep the gates closed.",
          nextMove: "Send a patrol.",
          sign: "Lanterns move.",
          consequence: "The district floods.",
          actor: "new:npc:0",
        },
      ],
    },
  });
  const outcome = evaluate(one);
  assert.equal(outcome.ok, true, JSON.stringify(outcome));
  if (!outcome.ok) return;
  assert.equal(outcome.snapshot.pressures.length, 1);
  assert.ok(outcome.notices.some((entry) => entry.code === "opening_single_pressure"));

  const zero = evaluate(openingResponse({ changes: { pressures: [] } }));
  assert.equal(zero.ok, false);
  if (zero.ok) return;
  assert.equal(zero.failure, "response_semantic");
  assert.ok(zero.failureCodes.includes("no_active_pressure"));
});

test("missing main quest, NPC, scene, or beats fails the opening", () => {
  const noNpc = evaluate(
    openingResponse({
      changes: {
        npcs: [],
        quests: [{ op: "create", ref: "new:quest:0", title: "Main", kind: "main", objective: "Objective" }],
        scene: { location: "East dock", present: [] },
      },
    }),
  );
  assert.equal(noNpc.ok, false);
  if (!noNpc.ok) assert.ok(noNpc.failureCodes.includes("no_npc"));

  const noMain = evaluate(
    openingResponse({
      changes: {
        quests: [{ op: "create", ref: "new:quest:0", title: "Side", kind: "side", objective: "Objective" }],
      },
    }),
  );
  assert.equal(noMain.ok, false);
  if (!noMain.ok) assert.ok(noMain.failureCodes.includes("no_main_quest"));

  const noScene = evaluate(openingResponse({ changes: { scene: undefined } }));
  assert.equal(noScene.ok, false);
  if (!noScene.ok) assert.ok(noScene.failureCodes.includes("no_scene_location"));

  const noBeats = evaluate(openingResponse({ beats: [{ kind: "narration", text: "x".repeat(2001) }] }));
  assert.equal(noBeats.ok, false);
  if (!noBeats.ok) assert.ok(noBeats.failureCodes.includes("zero_valid_beats"));
});

test("opening drops check and moveAck with notices", () => {
  const raw = openingResponse({
    check: {
      count: 2,
      sides: 6,
      successAt: 10,
      costAt: 7,
      stake: "Cross the river",
      onCost: "Lose the map",
      onMiss: "The warden sees you",
    },
    moveAck: { moveId: "move-1", outcome: "shown" },
  });
  const outcome = evaluate(raw);
  assert.equal(outcome.ok, true, JSON.stringify(outcome));
  if (!outcome.ok) return;
  assert.equal(outcome.response.check, undefined);
  assert.equal(outcome.response.moveAck, undefined);
  assert.ok(outcome.notices.some((entry) => entry.code === "opening_check_dropped"));
  assert.ok(outcome.notices.some((entry) => entry.code === "opening_move_ack_dropped"));
  assert.ok(outcome.semanticErrors.some((entry) => entry.code === "check.opening_dropped"));
  assert.ok(outcome.semanticErrors.some((entry) => entry.code === "moveAck.opening_dropped"));
});

test("expression-only beat survives, long recap truncates, and unknown fields drop", () => {
  const raw = openingResponse({
    beats: [{ kind: "narration", text: "A single beat.", expression: "x".repeat(41), note: "extra" }],
    recap: "r".repeat(301),
    choices: [{ kind: "say", text: "Go.", check: { count: 1 }, target: "x" }],
    changes: {
      ...openingResponse().changes,
      npcs: [{ op: "create", ref: "new:npc:0", name: "Ferryman", status: "active", note: "extra" }],
    },
  });
  const outcome = evaluate(raw);
  assert.equal(outcome.ok, true, JSON.stringify(outcome));
  if (!outcome.ok) return;
  assert.equal(outcome.response.beats.length, 1);
  assert.equal(outcome.response.beats[0].expression, undefined);
  assert.equal(outcome.response.recap.length, 300);
  assert.deepEqual(outcome.response.choices, [{ kind: "say", text: "Go." }]);
  assert.equal(outcome.snapshot.npcs.length, 1);
  assert.ok(outcome.semanticErrors.some((entry) => entry.code === "beat.expression_dropped"));
  assert.ok(outcome.semanticErrors.some((entry) => entry.code === "recap.truncated"));
  assert.ok(outcome.semanticErrors.some((entry) => entry.code === "operation_field_dropped"));
  assert.ok(outcome.notices.some((entry) => entry.code === "expression_dropped"));
  assert.ok(outcome.notices.some((entry) => entry.code === "recap_truncated"));
  assert.ok(outcome.notices.some((entry) => entry.code === "unknown_field_dropped"));
});

test("snapshot caps reject extra creates individually and validation still enforces caps", () => {
  const base = evaluate(openingResponse());
  assert.equal(base.ok, true);
  if (!base.ok) return;
  const fourPressures = evaluate(
    openingResponse({
      changes: {
        pressures: [0, 1, 2, 3].map((index) => ({
          op: "create",
          ref: `new:pressure:${index}`,
          name: `Pressure ${index}`,
          goal: "Goal",
          nextMove: "Move",
          sign: "Sign",
          consequence: "Consequence",
        })),
      },
    }),
  );
  assert.equal(fourPressures.ok, true);
  if (!fourPressures.ok) return;
  const parent = fourPressures.snapshot;
  const validated = validateModelResponse(
    openingResponse({
      changes: {
        pressures: [
          {
            op: "create",
            ref: "new:pressure:0",
            name: "Fifth",
            goal: "Goal",
            nextMove: "Move",
            sign: "Sign",
            consequence: "Consequence",
          },
        ],
      },
    }),
    {
      probeId: "req-2",
      opening: true,
      existing: {
        pressures: {
          "pressure:1": { status: "active" },
          "pressure:2": { status: "active" },
          "pressure:3": { status: "active" },
          "pressure:4": { status: "active" },
        },
      },
    },
  );
  assert.equal(validated.ok, true);
  if (!validated.ok) return;
  const reduced = reduceOpening(validated.value, { rngKey: RNG_KEY, parent });
  assert.equal(reduced.ok, true, JSON.stringify(reduced));
  if (!reduced.ok) return;
  assert.equal(reduced.snapshot.pressures.length, 4);
  assert.equal(reduced.snapshot.counters.pressure, 4);
  assert.deepEqual(reduced.operations.pressures, []);
  assert.ok(reduced.notices.some((entry) => entry.code === "operation_rejected"));
  assert.ok(
    reduced.reducerIssues.some(
      (entry) => entry.path === "changes.pressures[0]" && entry.code === "operation_rejected",
    ),
  );

  const tooManyNpcs = {
    ...base.snapshot,
    counters: { ...base.snapshot.counters, npc: 61 },
    npcs: Array.from({ length: 61 }, (_, index) => ({
      id: `npc:${index + 1}`,
      name: `Npc ${index}`,
      status: "active",
    })),
  };
  const validatedSnapshot = validateWorldSnapshot(tooManyNpcs);
  assert.equal(validatedSnapshot.ok, false);
  if (!validatedSnapshot.ok) assert.ok(validatedSnapshot.errors.some((entry) => entry.code === "npcs.cap"));
});

test("snapshot budget rejects oversized documents and canonical helpers are stable", () => {
  const base = evaluate(openingResponse());
  assert.equal(base.ok, true);
  if (!base.ok) return;
  const hugeNpcs = Array.from({ length: 60 }, (_, index) => ({
    id: `npc:${index + 1}`,
    name: "Name".repeat(20),
    role: "Role".repeat(30),
    summary: "S".repeat(600),
    appearance: "A".repeat(600),
    speech: "P".repeat(200),
    want: "W".repeat(300),
    nextAction: "N".repeat(300),
    status: "active",
  }));
  const hugeFacts = Array.from({ length: 120 }, (_, index) => ({
    id: `fact:${index + 1}`,
    text: "F".repeat(300),
    status: "active",
  }));
  const oversized = {
    ...base.snapshot,
    counters: { npc: 60, quest: 1, pressure: 2, fact: 120 },
    npcs: hugeNpcs,
    facts: hugeFacts,
    quests: base.snapshot.quests.map((quest) => ({
      ...quest,
      giverId: undefined,
      pressureId: "pressure:1",
      involvedIds: [],
    })),
    pressures: base.snapshot.pressures.map((pressure) => ({ ...pressure, actorId: undefined })),
    scene: { location: "Dock", presentIds: [] },
  };
  const result = validateWorldSnapshot(oversized);
  assert.equal(result.ok, false);
  if (!result.ok) assert.ok(result.errors.some((entry) => entry.code === "snapshot.too_large"));

  assert.equal(canonicalJson({ b: 1, a: { d: 2, c: [3, 2] } }), '{"a":{"c":[3,2],"d":2},"b":1}');
  assert.equal(
    canonicalJson({ a: { c: [3, 2], d: 2 }, b: 1 }),
    canonicalJson({ b: 1, a: { d: 2, c: [3, 2] } }),
  );
  assert.equal(tryCanonicalJson(Number.NaN).ok, false);
  assert.equal(tryCanonicalJson({ a: undefined }).ok, true);
  assert.equal(tryCanonicalJson({ a: undefined }).value, "{}");
  const cyclic = {};
  cyclic.self = cyclic;
  assert.equal(tryCanonicalJson(cyclic).ok, false);
  assert.equal(canonicalJsonLength({ a: "b" }), 9);
  assert.equal(withinCanonicalBudget({ a: "b" }, 9), true);
  assert.equal(withinCanonicalBudget({ a: "b" }, 8), false);
});

function validOpeningTurn(outcome) {
  return {
    schemaVersion: 1,
    id: "tavola:turn:00000000-0000-4000-8000-000000000002",
    campaignId: CAMPAIGN_ID,
    parentId: null,
    kind: "opening",
    requestId: "req-1",
    requestHash: REQUEST_HASH,
    request: {
      kind: "opening",
      parentRequestId: null,
      expectedHeadRequestId: null,
      regenerateTargetRequestId: null,
      action: null,
    },
    storyPoint: 1,
    rulesVersion: 1,
    response: {
      beats: outcome.response.beats,
      recap: outcome.response.recap,
      choices: outcome.response.choices,
    },
    roll: null,
    backOff: null,
    move: null,
    operations: outcome.operations,
    notices: outcome.notices,
    model: {
      modelName: "fake-model",
      providerImplementation: "FakeProvider",
      usage: { promptTokens: 10, outputTokens: 20, reasoningTokens: null },
      latencyMs: 12,
      finishReason: "stop",
      repairAttempted: false,
      repairSucceeded: false,
    },
    stateAfter: outcome.snapshot,
    createdAt: NOW,
  };
}

function validProgress() {
  return {
    schemaVersion: 1,
    campaignId: CAMPAIGN_ID,
    headTurnId: "tavola:turn:00000000-0000-4000-8000-000000000002",
    nodes: [
      {
        turnId: "tavola:turn:00000000-0000-4000-8000-000000000002",
        parentId: null,
        kind: "opening",
        requestId: "req-1",
        requestHash: REQUEST_HASH,
        versionKey: RNG_KEY,
        storyPoint: 1,
        recap: "The ferryman warns that the locks stay shut.",
        createdAt: NOW,
        schemaVersion: 1,
        rulesVersion: 1,
      },
    ],
    inflight: null,
    interrupted: [],
    turnLost: null,
  };
}

test("Turn schema 1 validates an opening turn and rejects malformed documents", () => {
  const outcome = evaluate(openingResponse());
  assert.equal(outcome.ok, true);
  if (!outcome.ok) return;
  const turn = validOpeningTurn(outcome);
  const valid = validateTurnDocument(turn);
  assert.equal(valid.ok, true, JSON.stringify(valid));

  const cases = [
    { ...turn, schemaVersion: 2 },
    { ...turn, id: "tavola:turn:not-a-uuid" },
    { ...turn, requestHash: "bad" },
    { ...turn, request: { ...turn.request, parentRequestId: "req-0" } },
    { ...turn, storyPoint: 2 },
    { ...turn, response: { ...turn.response, recap: "r".repeat(301) } },
    { ...turn, response: { ...turn.response, choices: [{ kind: "say", text: "Go.", check: {} }] } },
    { ...turn, notices: [{ code: "x", path: "p", message: "" }] },
    {
      ...turn,
      model: { ...turn.model, usage: { promptTokens: -1, outputTokens: 0, reasoningTokens: null } },
    },
    { ...turn, connectionId: "SECRET" },
    { ...turn, errorBody: "SECRET" },
    { ...turn, operations: { ...turn.operations, npcs: [{ op: "create", id: "npc:99", name: "X" }] } },
    { ...turn, stateAfter: { ...turn.stateAfter, rngKey: "short" } },
  ];
  for (const entry of cases) {
    const result = validateTurnDocument(entry);
    assert.equal(result.ok, false, JSON.stringify(entry).slice(0, 120));
  }
});

test("Progress schema 1 validates a draft or active document and rejects malformed documents", () => {
  const draft = {
    schemaVersion: 1,
    campaignId: CAMPAIGN_ID,
    headTurnId: null,
    nodes: [],
    inflight: null,
    interrupted: [],
    turnLost: null,
  };
  assert.equal(validateProgressDocument(draft).ok, true);
  const progress = validProgress();
  assert.equal(validateProgressDocument(progress).ok, true);

  const cases = [
    { ...draft, schemaVersion: 2 },
    { ...draft, campaignId: "bad" },
    { ...draft, headTurnId: "tavola:turn:00000000-0000-4000-8000-000000000099" },
    { ...draft, nodes: [progress.nodes[0], progress.nodes[0]] },
    { ...progress, nodes: [{ ...progress.nodes[0], versionKey: "xyz" }] },
    {
      ...progress,
      nodes: [{ ...progress.nodes[0], parentId: "tavola:turn:00000000-0000-4000-8000-000000000099" }],
    },
    {
      ...draft,
      interrupted: Array.from({ length: 17 }, (_, i) => ({
        requestId: `r-${i}`,
        requestHash: REQUEST_HASH,
        at: NOW,
      })),
    },
    {
      ...draft,
      inflight: {
        requestId: "r",
        requestHash: REQUEST_HASH,
        turnId: "bad",
        kind: "opening",
        parentId: null,
        guardHeadTurnId: null,
        regenerateTargetId: null,
        startedAt: NOW,
      },
    },
    { ...draft, turnLost: { at: NOW, lostTurnIds: ["bad"] } },
    { ...draft, unknown: true },
  ];
  for (const entry of cases) {
    assert.equal(validateProgressDocument(entry).ok, false, JSON.stringify(entry).slice(0, 120));
  }
});
