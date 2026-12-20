import test from "node:test";
import assert from "node:assert/strict";
import { SAVE_VERSION } from "../src/core/save-version.ts";
import {
  applyCampaignPatch,
  CAMPAIGN_LIMITS,
  CAMPAIGN_RULES_VERSION,
  CAMPAIGN_SCHEMA_VERSION,
  createCampaignDocument,
  validateCampaignCreateInput,
  validateCampaignDocument,
  validateCampaignPatchInput,
} from "../src/core/campaign.ts";
import { validateRecordsResponse } from "../src/core/response.ts";
import { RAW_OUTPUT_LIMITS } from "../src/core/limits.ts";
import { boundRawOutputText } from "../src/core/text.ts";
import { validateCheckDecision } from "../src/core/decision.ts";
import { CHECK_RULES_VERSION, CHECK_TIER_TABLE } from "../src/core/check.ts";
import { classifyCompletion, extractJsonObject, stripJsonFence } from "../src/core/result.ts";
import {
  buildDecisionMessages,
  buildNarratorMessages,
  buildRecordsMessages,
  CHILD_SAFETY_RULE,
  DECISION_SYSTEM_TEXT,
  fitNarratorMessages,
  fitSideMessages,
  NARRATOR_SYSTEM_TEMPLATE,
  normalizeNarratorProse,
  promptCharactersOf,
  PROMPT_SYSTEM_CAPS,
  recapFromProse,
  RECORDS_SYSTEM_TEXT,
  repairTurn,
  UNKNOWN_SIDE_PROMPT_CHARACTER_BUDGET,
} from "../src/core/prompt.ts";
import { createEmptyWorldSnapshot, carryingLine, WORLD_SCHEMA_VERSION } from "../src/core/world.ts";
import { PROGRESS_SCHEMA_VERSION } from "../src/core/progress.ts";
import { TURN_SCHEMA_VERSION } from "../src/core/turn.ts";
import { RULES_VERSION } from "../src/core/rules.ts";
import { BACKUP_FORMAT_VERSION, BACKUP_FORMAT_VERSIONS } from "../src/core/backup.ts";

const NOW = "2026-12-17T00:00:00.000Z";
const SEED = "0123456789abcdef0123456789abcdef";

test("all stored versions derive from SAVE_VERSION", () => {
  assert.equal(Number.isInteger(SAVE_VERSION), true);
  for (const version of [
    CAMPAIGN_SCHEMA_VERSION,
    CAMPAIGN_RULES_VERSION,
    PROGRESS_SCHEMA_VERSION,
    TURN_SCHEMA_VERSION,
    WORLD_SCHEMA_VERSION,
    RULES_VERSION,
    CHECK_RULES_VERSION,
    BACKUP_FORMAT_VERSION,
  ]) {
    assert.equal(version, SAVE_VERSION);
  }
  assert.deepEqual([...BACKUP_FORMAT_VERSIONS], [SAVE_VERSION]);
});

function campaign(overrides = {}) {
  return {
    schemaVersion: SAVE_VERSION,
    id: "tavola:campaign:00000000-0000-4000-8000-000000000001",
    title: "Flooded City",
    premise: "A river city floods while the locks stay closed.",
    tone: "hopeful mystery",
    writingDirections: "Keep sentences short.",
    playerName: "Mira",
    playerDescription: "A ferry pilot.",
    contentBoundaries: "No gore.",
    recordsConnectionId: null,
    planConnectionId: null,
    openingPlan: "Begin at the dock.",
    storeRawModelOutput: true,
    narratorConnectionId: "conn-1",
    seed: SEED,
    rulesVersion: SAVE_VERSION,
    lifecycle: "ready",
    savePoints: [],
    chapterSavePointSkips: [],
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

function recordsResponse(overrides = {}) {
  return {
    recap: "Rain falls on the river city.",
    usedComplication: false,
    scene: { location: "River dock", present: ["new:npc:0"] },
    npcs: [{ op: "create", ref: "new:npc:0", name: "Ferryman", knownToPlayer: true, role: "Guide" }],
    quests: [
      {
        op: "create",
        ref: "new:quest:0",
        title: "Find a boat",
        kind: "main",
        objective: "Get across the river.",
        giver: "new:npc:0",
      },
    ],
    facts: [{ op: "add", text: "The ferryman fears the guild.", kind: "condition" }],
    pressures: [],
    suggestions: [{ kind: "say", text: "Ask the ferryman." }],
    ...overrides,
  };
}

function snapshot({ npcs = 30, quests = 8, facts = 40, pressures = 3, present = 5 } = {}) {
  const base = createEmptyWorldSnapshot({
    rngKey: "0123456789abcdef0123456789abcdef",
    storyPoint: 12,
    rulesVersion: SAVE_VERSION,
  });
  base.counters = { npc: npcs, quest: quests, pressure: pressures, fact: facts, thread: 0 };
  base.plan = {
    hook: "The locks stay shut while the river rises.",
    opening: "Begin at the dock.",
    threads: [
      {
        id: "thread:1",
        title: "Open the river",
        objective: "Find who closed the locks.",
        lead: "The lock keeper's ledger.",
        contact: "The ferryman",
        secret: "The guild chair holds the only key.",
        turn: "The ledger points to the chair.",
        conclusion: "The chair offers a bargain for the key.",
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
    chapter: 1,
    chapterStartAct: 0,
    mainVacant: false,
    pendingChapterEnd: null,
    closingDirectionAct: 0,
    closingOpportunities: 0,
    mainConclusionDue: false,
  };
  base.counters.thread = 1;
  base.npcs = Array.from({ length: npcs }, (_, index) => ({
    id: `npc:${index + 1}`,
    name: `Person ${index + 1}`,
    knownToPlayer: index >= 5,
    role: "r".repeat(120),
    summary: "s".repeat(600),
    appearance: "a".repeat(600),
    speech: "p".repeat(200),
    want: "w".repeat(300),
    nextAction: "n".repeat(300),
    status: index < present ? "active" : index === npcs - 1 ? "gone" : "active",
  }));
  base.quests = Array.from({ length: quests }, (_, index) => ({
    id: `quest:${index + 1}`,
    title: "q".repeat(120),
    kind: "side",
    status: "active",
    objective: "o".repeat(300),
    stakes: "k".repeat(300),
    giverId: `npc:${(index % present) + 1}`,
    involvedIds: [`npc:${(index % present) + 1}`],
    pressureId: `pressure:${(index % pressures) + 1}`,
  }));
  base.facts = Array.from({ length: facts }, (_, index) => ({
    id: `fact:${index + 1}`,
    text: "f".repeat(300),
    kind: "condition",
    aboutId: "player",
    status: "active",
  }));
  base.pressures =
    pressures > 1
      ? []
      : Array.from({ length: pressures }, (_, index) => ({
          id: `pressure:${index + 1}`,
          name: "p".repeat(80),
          goal: "g".repeat(300),
          sign: "i".repeat(300),
          consequence: "c".repeat(400),
          status: "active",
          clock: { segments: 4, filled: 1 },
          cadence: 4,
          lastMoveStoryPoint: 10,
          nudgedStoryPoint: null,
          moves: ["m".repeat(300), "m".repeat(300), "m".repeat(300), "m".repeat(300)],
          triggerShown: false,
          recordsDormantAct: null,
        }));
  base.scene = {
    location: "L".repeat(200),
    presentIds: ["player", ...Array.from({ length: present }, (_, i) => `npc:${i + 1}`)],
  };
  return base;
}

test(`campaign schema ${SAVE_VERSION} PATCH accepts connections and openingPlan and rejects bad values`, () => {
  const created = createCampaignDocument({ id: campaign().id, data: campaign(), now: NOW, seed: SEED });
  assert.equal(validateCampaignDocument(created).ok, true);
  assert.equal(created.recordsConnectionId, null);
  assert.equal(created.planConnectionId, null);
  assert.equal(created.storeRawModelOutput, true);
  assert.equal(validateCampaignDocument({ ...created, storeRawModelOutput: "yes" }).ok, false);
  assert.equal(validateCampaignDocument({ ...created, planConnectionId: "random" }).ok, false);
  assert.equal(validateCampaignDocument({ ...created, planConnectionId: undefined }).ok, false);
  const createInput = {
    title: "Flooded City",
    premise: "A river city floods while the locks stay closed.",
    tone: "hopeful mystery",
    writingDirections: "",
    playerName: "Mira",
    playerDescription: "A ferry pilot.",
    contentBoundaries: "",
    narratorConnectionId: "conn-1",
  };
  const createdWithRecords = validateCampaignCreateInput({
    ...createInput,
    recordsConnectionId: "conn-records",
  });
  assert.equal(createdWithRecords.ok, true);
  assert.equal(createdWithRecords.value.recordsConnectionId, "conn-records");
  const createdWithPlanning = validateCampaignCreateInput({
    ...createInput,
    planConnectionId: "conn-planning",
  });
  assert.equal(createdWithPlanning.ok, true);
  assert.equal(createdWithPlanning.value.planConnectionId, "conn-planning");
  const createdDefaultRecords = validateCampaignCreateInput(createInput);
  assert.equal(createdDefaultRecords.ok, true);
  assert.equal(createdDefaultRecords.value.recordsConnectionId, null);
  assert.equal(createdDefaultRecords.value.planConnectionId, null);
  assert.equal(createdDefaultRecords.value.storeRawModelOutput, true);
  assert.equal(
    validateCampaignCreateInput({ ...createInput, storeRawModelOutput: false }).value.storeRawModelOutput,
    false,
  );
  assert.equal(validateCampaignCreateInput({ ...createInput, recordsConnectionId: "random" }).ok, false);
  assert.equal(validateCampaignCreateInput({ ...createInput, planConnectionId: "random" }).ok, false);
  assert.equal(
    validateCampaignCreateInput({ ...createInput, planConnectionId: "__local_sidecar__" }).ok,
    false,
  );
  assert.equal(validateCampaignCreateInput({ ...createInput, storeRawModelOutput: "no" }).ok, false);
  const valid = validateCampaignPatchInput({
    expectedRevision: 1,
    recordsConnectionId: "conn-records",
    planConnectionId: "conn-planning",
    openingPlan: "Start at the dock.",
    storeRawModelOutput: false,
  });
  assert.equal(valid.ok, true);
  const patched = applyCampaignPatch(created, valid.value.changes, NOW);
  assert.equal(patched.recordsConnectionId, "conn-records");
  assert.equal(patched.planConnectionId, "conn-planning");
  assert.equal(patched.openingPlan, "Start at the dock.");
  assert.equal(patched.storeRawModelOutput, false);
  assert.equal(validateCampaignPatchInput({ expectedRevision: 1, recordsConnectionId: "random" }).ok, false);
  assert.equal(validateCampaignPatchInput({ expectedRevision: 1, planConnectionId: "random" }).ok, false);
  assert.equal(validateCampaignPatchInput({ expectedRevision: 1, openingPlan: "x".repeat(1201) }).ok, false);
  assert.equal(validateCampaignPatchInput({ expectedRevision: 1, storeRawModelOutput: "no" }).ok, false);
  assert.equal(CAMPAIGN_LIMITS.openingPlanMax, 1200);
});

test("raw model output text bounding keeps the cap, marker, and truncated flag", () => {
  const short = boundRawOutputText("Short raw text.");
  assert.deepEqual(short, { text: "Short raw text.", truncated: false });
  const exact = boundRawOutputText("a".repeat(RAW_OUTPUT_LIMITS.maxCodePoints));
  assert.equal(exact.truncated, false);
  assert.equal(exact.text.length, RAW_OUTPUT_LIMITS.maxCodePoints);
  const long = boundRawOutputText("b".repeat(RAW_OUTPUT_LIMITS.maxCodePoints + 100));
  assert.equal(long.truncated, true);
  assert.equal([...long.text].length, RAW_OUTPUT_LIMITS.maxCodePoints);
  assert.equal(long.text.endsWith(RAW_OUTPUT_LIMITS.marker), true);
  assert.equal(
    boundRawOutputText("😀".repeat(RAW_OUTPUT_LIMITS.maxCodePoints + 1)).text.includes("\uFFFD"),
    false,
  );
});

test("Records validation resolves local references and keeps knownToPlayer", () => {
  const result = validateRecordsResponse(recordsResponse(), {
    probeId: "req-1",
    opening: true,
    existing: {},
  });
  assert.equal(result.ok, true);
  assert.equal(result.notices.length, 1);
  assert.equal(result.notices[0].code, "records_item_normalized");
  assert.equal(result.value.usedComplication, false);
  assert.equal(result.value.changes.npcs[0].knownToPlayer, true);
  assert.equal(result.value.changes.quests[0].giver, "tavola:npc:req-1:0");
  assert.deepEqual(result.value.changes.scene?.present, ["tavola:npc:req-1:0"]);
  assert.deepEqual(result.value.suggestions, [{ kind: "do", text: "Ask the ferryman." }]);
});

test("Records validation drops malformed items with notices while the rest commits", () => {
  const cases = [
    {
      name: "bad op",
      raw: recordsResponse({ npcs: [recordsResponse().npcs[0], { op: "explode" }] }),
      path: "records.npcs[1]",
      check: (value) => value.changes.npcs.length === 1,
    },
    {
      name: "NPC create without knownToPlayer",
      raw: recordsResponse({
        npcs: [{ op: "create", ref: "new:npc:0", name: "Ferryman", role: "Guide" }],
      }),
      path: "records.npcs[0]",
      check: (value) => value.changes.npcs.length === 0,
    },
    {
      name: "NPC create with non-boolean knownToPlayer",
      raw: recordsResponse({
        npcs: [{ op: "create", ref: "new:npc:0", name: "Ferryman", knownToPlayer: "yes" }],
      }),
      path: "records.npcs[0]",
      check: (value) => value.changes.npcs.length === 0,
    },
    {
      name: "check key",
      raw: { ...recordsResponse(), check: { tier: "easy" } },
      path: "records.check",
      check: (value) => value.check === undefined,
    },
    {
      name: "non-boolean usedComplication",
      raw: recordsResponse({ usedComplication: "yes" }),
      path: "records.usedComplication",
      check: (value) => value.usedComplication === false,
    },
    {
      name: "bad suggestion",
      raw: recordsResponse({
        suggestions: [
          { kind: "try", text: "Leap." },
          { kind: "do", text: "Wait." },
        ],
      }),
      path: "records.suggestions[0]",
      check: (value) => value.suggestions.length === 1 && value.suggestions[0].text === "Wait.",
    },
    {
      name: "pressure entry over the kind limit",
      raw: recordsResponse({
        pressures: ["pressure:1", "pressure:2", "pressure:3", "pressure:4"].map((id) => ({
          id,
          status: "active",
        })),
      }),
      path: "records.pressures[3]",
      check: (value) => value.changes.pressures.length === 0,
    },
    {
      name: "non-opening pressure create",
      raw: recordsResponse({
        pressures: [
          {
            op: "create",
            ref: "new:pressure:0",
            name: "Lock Guild",
            goal: "Control the locks",
            nextMove: "Close the gates",
            sign: "Chains rattle",
            consequence: "The river is sealed.",
          },
        ],
      }),
      opening: false,
      existing: { npcs: { "tavola:npc:req-1:0": { status: "active" } } },
      path: "records.pressures[0]",
      check: (value) => value.changes.pressures.length === 0,
    },
    {
      name: "bad scene location",
      raw: recordsResponse({ scene: { location: "", present: [] } }),
      opening: false,
      parentScene: "Old dock",
      path: "records.scene.location",
      check: (value) => value.changes.scene?.location === "Old dock",
    },
    {
      name: "unknown optional link keeps the op and drops only the link",
      raw: recordsResponse({
        quests: [
          {
            op: "create",
            ref: "new:quest:0",
            title: "Unlinked",
            kind: "side",
            objective: "Try.",
            giver: "npc:99",
          },
        ],
      }),
      path: "records.quests[0].giver",
      check: (value) => value.changes.quests.length === 1 && value.changes.quests[0].giver === undefined,
    },
  ];
  for (const entry of cases) {
    const result = validateRecordsResponse(entry.raw, {
      probeId: "req-1",
      opening: entry.opening ?? true,
      existing: entry.existing ?? {},
      ...(entry.parentScene !== undefined ? { parentSceneLocation: entry.parentScene } : {}),
    });
    assert.equal(result.ok, true, entry.name);
    assert.ok(
      result.notices.some((notice) => notice.code === "records_item_dropped" && notice.path === entry.path),
      `${entry.name}: ${JSON.stringify(result.notices)}`,
    );
    assert.equal(entry.check(result.value), true, entry.name);
  }
});

test("Records validation treats only root shape and missing top-level keys as repair failures", () => {
  assert.equal(validateRecordsResponse([], { probeId: "req", opening: true }).ok, false);
  const missing = recordsResponse();
  delete missing.suggestions;
  const result = validateRecordsResponse(missing, { probeId: "req", opening: true });
  assert.equal(result.ok, false);
  assert.equal(result.formatErrors[0].path, "suggestions");
});

test("Check decision validation covers check, none, failed rules, and shape repairs", () => {
  const valid = validateCheckDecision({
    check: { tier: "risky", stake: "Cross the gate", onCost: "Lose the map", onMiss: "The guard sees you" },
  });
  assert.equal(valid.ok, true);
  assert.equal(valid.status, "check");
  assert.deepEqual(valid.offer, {
    ...CHECK_TIER_TABLE.risky,
    stake: "Cross the gate",
    onCost: "Lose the map",
    onMiss: "The guard sees you",
  });
  assert.deepEqual(validateCheckDecision({ check: null }), { ok: true, status: "none" });
  for (const bad of [
    { check: { tier: "legendary", stake: "a", onCost: "b", onMiss: "c" } },
    { check: { tier: "easy", stake: "", onCost: "b", onMiss: "c" } },
    { check: { tier: "easy", stake: "x".repeat(301), onCost: "b", onMiss: "c" } },
    { check: { tier: "easy", stake: "Pressure pressure:1", onCost: "b", onMiss: "c" } },
  ]) {
    const result = validateCheckDecision(bad);
    assert.equal(result.ok, true);
    assert.equal(result.status, "failed");
  }
  const genericName = validateCheckDecision({
    check: { tier: "easy", stake: "Ask The Guard a question", onCost: "b", onMiss: "c" },
  });
  assert.equal(genericName.status, "check");
  assert.equal(validateCheckDecision({}).ok, false);
  assert.equal(validateCheckDecision({ check: [] }).ok, false);
  assert.equal(validateCheckDecision("not json").ok, false);
  const linkDropped = validateCheckDecision(
    {
      check: {
        tier: "easy",
        stake: "Cross",
        onCost: "Cost",
        onMiss: "Miss",
        pressureId: "pressure:2",
      },
    },
    { pressures: { "pressure:2": { status: "resolved" } } },
  );
  assert.equal(linkDropped.status, "check");
  assert.equal(linkDropped.linkDropped, true);
  assert.equal(linkDropped.offer.pressureId, undefined);
});

test("every system message ends with CHILD_SAFETY_RULE and stays under its cap", () => {
  const narrator = NARRATOR_SYSTEM_TEMPLATE.replaceAll("{player}", "Mira");
  assert.ok(narrator.length <= PROMPT_SYSTEM_CAPS.narrator);
  assert.ok(DECISION_SYSTEM_TEXT.length <= PROMPT_SYSTEM_CAPS.decision);
  assert.ok(RECORDS_SYSTEM_TEXT.length <= PROMPT_SYSTEM_CAPS.records);
  for (const text of [narrator, DECISION_SYSTEM_TEXT, RECORDS_SYSTEM_TEXT]) {
    assert.equal(text.endsWith(CHILD_SAFETY_RULE), true);
  }
  assert.match(narrator, /Never add unrequested player-character dialogue/);
  assert.match(narrator, /one concrete finding to act on/);
  assert.match(narrator, /state the exact amounts/);
  assert.match(narrator, /ROLL NEEDED/);
  assert.match(narrator, /Never quote them or name a hidden pressure/);
  assert.match(RECORDS_SYSTEM_TEXT, /Always include every top-level key/);
  assert.match(
    RECORDS_SYSTEM_TEXT,
    /In the opening, record carried items from the player description as possession facts/,
  );
  assert.match(
    RECORDS_SYSTEM_TEXT,
    /Close a possession fact only for the exact item the prose says was used up, broken, lost, sold, or given away/,
  );
  assert.match(RECORDS_SYSTEM_TEXT, /never for a different or untouched item/);
  assert.match(
    RECORDS_SYSTEM_TEXT,
    /close it and add a new possession fact for the exact remaining items and count/,
  );
  assert.match(
    RECORDS_SYSTEM_TEXT,
    /single-use item is spent, add a condition fact that it is spent and close its possession fact/,
  );
  assert.equal(RECORDS_SYSTEM_TEXT.includes("Close a possession fact when its item"), false);
  assert.match(
    RECORDS_SYSTEM_TEXT,
    /clue: a name, rule, or secret the player character learned that changes what they can do or believe/,
  );
  assert.match(
    RECORDS_SYSTEM_TEXT,
    /clue: a name, rule, or secret the player character learned that changes what they can do or believe \(needs a concrete later consequence, not an about link alone\)/,
  );
  assert.match(
    RECORDS_SYSTEM_TEXT,
    /A new person, object, place, event, or name without later use is scene even if linked/,
  );
  assert.equal(/\bat most \w+ clues?\b/iu.test(RECORDS_SYSTEM_TEXT), false);
  assert.match(RECORDS_SYSTEM_TEXT, /scene: the default kind, and most details are scene facts/);
  assert.match(
    RECORDS_SYSTEM_TEXT,
    /Add at most two lasting facts per turn, including the opening, only for later-turn consequences/,
  );
  assert.equal(/\b(?:revelation|other)\b/u.test(RECORDS_SYSTEM_TEXT), false);
  assert.match(DECISION_SYSTEM_TEXT, /Buying or paying at a posted price/);
  assert.match(DECISION_SYSTEM_TEXT, /counting exact change, need no roll/);
});

test("Records prompt and example match validator operation keys, op values, and local present refs", () => {
  for (const term of [
    "op:create",
    "op:update",
    "op:add",
    "op:close",
    "ref:new:npc:N",
    "ref:new:quest:N",
    "id:npc:N",
    "changes:{same fields}",
    "id:quest:N",
    "changes:{title/objective/stakes/status/pressureId/threadId}",
    "id:fact:N",
    "present: player, exact npc:N, or new:npc:N from a create here",
  ]) {
    assert.ok(RECORDS_SYSTEM_TEXT.includes(term), term);
  }
  const match = /Example: (\{[^\n]+\})\./u.exec(RECORDS_SYSTEM_TEXT);
  assert.ok(match, "Records example present");
  const example = JSON.parse(match[1]);
  for (const key of [
    "recap",
    "usedComplication",
    "scene",
    "npcs",
    "quests",
    "facts",
    "pressures",
    "suggestions",
  ]) {
    assert.ok(key in example, key);
  }
  assert.equal(example.npcs[0].op, "create");
  assert.equal(example.npcs[0].ref, "new:npc:1");
  assert.equal(example.facts[0].op, "add");
  assert.equal(example.scene.present[1], "new:npc:1");
  const validation = validateRecordsResponse(example, {
    probeId: "req-example",
    opening: false,
    existing: { npcs: {}, quests: {}, pressures: {}, facts: {} },
    parentSceneLocation: "Dock",
    playerName: "Mira",
    checkPending: false,
  });
  assert.equal(validation.ok, true, JSON.stringify(validation));
  assert.equal(validation.value.changes.npcs[0].op, "create");
  assert.equal(validation.value.changes.facts[0].op, "add");
});

test("Narrator hidden GM notes keep GM-only pressure and faction names unused until public", () => {
  assert.match(
    NARRATOR_SYSTEM_TEMPLATE,
    /GM-only pressure\/faction names stay unused until the exact name becomes public in the story, including after a move or trigger/u,
  );
  assert.match(NARRATOR_SYSTEM_TEMPLATE, /names in setup, pitch, or public prose stay allowed/u);
  assert.match(NARRATOR_SYSTEM_TEMPLATE, /Show only what the player perceives/u);
  assert.ok(NARRATOR_SYSTEM_TEMPLATE.length <= PROMPT_SYSTEM_CAPS.narrator);
  assert.equal(NARRATOR_SYSTEM_TEMPLATE.endsWith(CHILD_SAFETY_RULE), true);
});

test("prompt builders keep setup and safety placement, prompts, and repairs", () => {
  const campaignDoc = campaign();
  const state = snapshot({ npcs: 2, quests: 1, facts: 1, pressures: 1, present: 1 });
  const opening = buildNarratorMessages({
    campaign: campaignDoc,
    snapshot: createEmptyWorldSnapshot({
      rngKey: "0123456789abcdef0123456789abcdef",
      storyPoint: 1,
      rulesVersion: SAVE_VERSION,
    }),
    opening: true,
    recentTurns: [],
  });
  assert.equal(opening[0].role, "system");
  assert.equal(opening[0].content.endsWith(CHILD_SAFETY_RULE), true);
  assert.match(opening.at(-1).content, /# Your job\n\nOPENING\n- Write the first scene of the story/);
  assert.equal(
    opening
      .map((message) => message.content)
      .join("\n")
      .includes("Begin at the dock."),
    false,
  );

  const action = { kind: "say", text: "Ask about the tides." };
  const checkOffer = { ...CHECK_TIER_TABLE.easy, stake: "Learn the truth", onCost: "Cost", onMiss: "Miss" };
  const narrator = buildNarratorMessages({
    campaign: campaignDoc,
    snapshot: state,
    opening: false,
    recentTurns: [
      { storyPoint: 1, action: null, prose: "Rain falls.", recap: "Rain falls." },
      {
        storyPoint: 2,
        action: { kind: "do", text: "Open the door." },
        prose: "The door opens.",
        recap: "Door.",
      },
    ],
    action,
    checkOffer,
  });
  const narratorText = narrator.map((message) => message.content).join("\n");
  assert.match(narratorText, /ROLL NEEDED: Learn the truth/);
  assert.match(narratorText, /PLAYER ACTION \(Say\): Ask about the tides\./);
  assert.match(narratorText, /GM NOTES \(hidden from the player\)/);
  for (const system of [narrator[0].content, DECISION_SYSTEM_TEXT, RECORDS_SYSTEM_TEXT]) {
    assert.equal(system.includes("Flooded City"), false, "campaign text stays in user messages");
    assert.equal(system.includes("Mira"), false, "player text stays in user messages");
  }
  assert.equal(/[{}]/.test(narrator[0].content), false, "no JSON contract in the narrator system");
  assert.equal(/\b(?:npc|quest|pressure|fact):\d+\b/u.test(narratorText), false, "no record ids");
  assert.equal(/\bcheck:\d+/u.test(narratorText), false);
  assert.equal(JSON.stringify(narrator).includes("[]"), false);
  const noCheckNarrator = buildNarratorMessages({
    campaign: campaignDoc,
    snapshot: state,
    opening: false,
    recentTurns: [],
    action,
  });
  assert.equal(noCheckNarrator.at(-1).content.includes("ROLL NEEDED"), false);

  const rollNarrator = buildNarratorMessages({
    campaign: campaignDoc,
    snapshot: {
      ...state,
      pendingCheck: {
        id: "check:2:abcdef123456:0",
        rulesVersion: SAVE_VERSION,
        storyPoint: 2,
        offer: checkOffer,
        result: { dice: [1, 2, 3], total: 6, band: "miss" },
      },
    },
    opening: false,
    recentTurns: [],
    roll: { offer: checkOffer, result: { dice: [1, 2, 3], total: 6, band: "miss" } },
  });
  assert.match(rollNarrator.at(-1).content, /RESULT \(established\): Miss: Miss/);
  assert.match(rollNarrator.at(-1).content, /Stake: Learn the truth/);
  assert.match(rollNarrator.at(-1).content, /Do not mention dice\./);
  assert.equal(JSON.stringify(rollNarrator).includes("[1,2,3]"), false);
  const backOffNarrator = buildNarratorMessages({
    campaign: campaignDoc,
    snapshot: state,
    opening: false,
    recentTurns: [],
    backOff: { offer: checkOffer },
  });
  assert.match(
    backOffNarrator.at(-1).content,
    /The player pulls back\. Do not resolve the attempt\. Show the moment passing and what it changes\./,
  );

  const decisionInput = {
    kind: "decision",
    campaign: campaignDoc,
    snapshot: state,
    recentTurns: [
      { storyPoint: 1, prose: "First prose." },
      { storyPoint: 2, prose: "Second prose." },
    ],
    action,
  };
  const decision = buildDecisionMessages(decisionInput);
  assert.equal(decision.length, 3);
  assert.equal(decision[0].content, DECISION_SYSTEM_TEXT);
  assert.match(decision[1].content, /Title: Flooded City/);
  assert.match(decision[2].content, /First prose\./);
  assert.match(decision[2].content, /Second prose\./);
  assert.match(decision[2].content, /PLAYER ACTION \(Say\): Ask about the tides\./);

  const recordsInput = {
    kind: "records",
    campaign: campaignDoc,
    snapshot: state,
    opening: false,
    prose: "The ferryman looks up.",
    action,
    moveText: "The gate creaks.",
    checkPending: true,
  };
  const records = buildRecordsMessages(recordsInput);
  assert.equal(records[0].content, RECORDS_SYSTEM_TEXT);
  assert.match(records[1].content, /Campaign setup:/);
  assert.match(records[2].content, /Current records/);
  assert.match(records[2].content, /Optional complication: The gate creaks\./);
  assert.match(
    records[2].content,
    /A roll is pending; the attempt has not happened yet\. Suggest no Ideas\./,
  );
  assert.match(records[2].content, /The ferryman looks up\./);

  const errors = Array.from({ length: 25 }, (_, index) => ({
    path: `field${index}`,
    code: "bad",
    message: "Bad.",
  }));
  const recordsRepair = repairTurn("records", "x".repeat(6000), errors);
  assert.ok(recordsRepair.content.includes("x".repeat(4000)));
  assert.equal(recordsRepair.content.includes("x".repeat(4001)), false);
  assert.equal((recordsRepair.content.match(/^- /gmu) ?? []).length, 20);
  const decisionRepair = repairTurn("decision", "y".repeat(2000), errors);
  assert.ok(decisionRepair.content.includes("y".repeat(1000)));
  assert.equal(decisionRepair.content.includes("y".repeat(1001)), false);
});

test("Narrator notes label fact links without raw record ids", () => {
  const base = createEmptyWorldSnapshot({ rngKey: SEED, storyPoint: 2, rulesVersion: SAVE_VERSION });
  const state = {
    ...base,
    counters: { npc: 1, quest: 1, pressure: 1, fact: 3 },
    npcs: [{ id: "npc:1", name: "The ferryman", knownToPlayer: true, status: "active" }],
    quests: [
      {
        id: "quest:1",
        title: "Find a boat",
        kind: "side",
        status: "active",
        objective: "Get a boat.",
        giverId: "npc:1",
        involvedIds: [],
      },
    ],
    pressures: [
      {
        id: "pressure:1",
        name: "Lock Guild",
        goal: "Seal the river",
        sign: "Chains rattle",
        consequence: "The river is sealed.",
        status: "active",
        clock: { segments: 4, filled: 1 },
        cadence: 4,
        lastMoveStoryPoint: 1,
        nudgedStoryPoint: null,
        moves: ["Close one gate.", "Close two gates.", "Close three gates.", "Close all gates."],
        recordsDormantAct: null,
      },
    ],
    facts: [
      {
        id: "fact:1",
        text: "The key is under the third stair.",
        kind: "clue",
        aboutId: "quest:1",
        status: "active",
      },
      {
        id: "fact:2",
        text: "The guild meets at dawn.",
        kind: "condition",
        aboutId: "pressure:1",
        status: "active",
      },
      {
        id: "fact:3",
        text: "The ferryman holds the key.",
        kind: "condition",
        aboutId: "fact:1",
        status: "active",
      },
    ],
    scene: { location: "River dock", presentIds: ["player", "npc:1"] },
  };
  const narrator = buildNarratorMessages({
    campaign: campaign(),
    snapshot: state,
    opening: false,
    recentTurns: [],
    action: { kind: "say", text: "Ask about the key." },
  });
  const text = narrator.map((message) => message.content).join("\n");
  assert.equal(/\b(?:npc|quest|pressure|fact):\d+\b/u.test(text), false, "no stored record id");
  assert.match(text, /about Find a boat/u);
  assert.match(text, /about Lock Guild/u);
  assert.match(text, /about The key is under the third stair\./u);
  assert.match(narrator[0].content, /Never quote them or name a hidden pressure/u);
});

function capsCampaign() {
  return campaign({
    title: "T".repeat(120),
    premise: "P",
    tone: "O".repeat(1000),
    writingDirections: "",
    playerName: "N".repeat(80),
    playerDescription: "D",
    contentBoundaries: "B".repeat(2400),
  });
}

function capsSnapshot() {
  const cap = snapshot({ npcs: 12, quests: 20, facts: 0, pressures: 4, present: 12 });
  cap.npcs = cap.npcs.map((npc, index) => ({
    id: `npc:${index + 1}`,
    name: `N${String(index).padStart(2, "0")}${"x".repeat(70)}`,
    knownToPlayer: true,
    status: "active",
  }));
  cap.quests = cap.quests.map((quest) => ({
    id: quest.id,
    title: "t".repeat(120),
    kind: "side",
    status: "active",
    objective: "o".repeat(120),
    giverId: "npc:1",
    involvedIds: ["npc:1"],
  }));
  cap.pressures = cap.pressures.map((pressure) => ({
    ...pressure,
    name: "p".repeat(80),
    goal: "g".repeat(300),
    sign: "i",
    consequence: "c",
  }));
  return cap;
}

test("caps fixture renders within the shared prompt budget", () => {
  const state = capsSnapshot();
  const action = { kind: "do", text: "a".repeat(2000) };
  const decisionInput = {
    kind: "decision",
    campaign: capsCampaign(),
    snapshot: state,
    recentTurns: [],
    action,
  };
  const decision = buildDecisionMessages(decisionInput);
  const decisionChars = decision.reduce((total, message) => total + message.content.length, 0);
  assert.ok(decisionChars <= UNKNOWN_SIDE_PROMPT_CHARACTER_BUDGET);
  const decisionFit = fitSideMessages(decisionInput, {
    maxCharacters: UNKNOWN_SIDE_PROMPT_CHARACTER_BUDGET,
  });
  assert.equal(decisionFit.ok, true);
  assert.ok(decisionFit.characters <= UNKNOWN_SIDE_PROMPT_CHARACTER_BUDGET);
  const decisionRepairFit = fitSideMessages(decisionInput, {
    maxCharacters: UNKNOWN_SIDE_PROMPT_CHARACTER_BUDGET,
    repair: {
      previousOutput: "z".repeat(2000),
      formatErrors: Array.from({ length: 20 }, (_, i) => ({
        path: `f${i}`,
        code: "bad",
        message: "Bad.",
      })),
    },
  });
  assert.equal(decisionRepairFit.ok, true);
  assert.ok(decisionRepairFit.characters <= UNKNOWN_SIDE_PROMPT_CHARACTER_BUDGET);

  const recordsInput = {
    kind: "records",
    campaign: capsCampaign(),
    snapshot: state,
    opening: false,
    prose: "w ".repeat(1350),
    action,
    moveText: "m".repeat(300),
  };
  const records = buildRecordsMessages(recordsInput);
  const recordsChars = records.reduce((total, message) => total + message.content.length, 0);
  assert.ok(recordsChars <= UNKNOWN_SIDE_PROMPT_CHARACTER_BUDGET);
  const recordsFit = fitSideMessages(recordsInput, {
    maxCharacters: UNKNOWN_SIDE_PROMPT_CHARACTER_BUDGET,
  });
  assert.equal(recordsFit.ok, true);
  assert.ok(recordsFit.characters <= UNKNOWN_SIDE_PROMPT_CHARACTER_BUDGET);
  const cappedRepair = fitSideMessages(recordsInput, {
    maxCharacters: UNKNOWN_SIDE_PROMPT_CHARACTER_BUDGET,
    repair: {
      previousOutput: "z".repeat(4000),
      formatErrors: Array.from({ length: 20 }, (_, i) => ({
        path: `f${i}`,
        code: "bad",
        message: "Bad.",
      })),
    },
  });
  assert.equal(cappedRepair.ok, false, "a caps-case Records repair takes the fallback");

  const recordsRepairFit = fitSideMessages(recordsInput, {
    maxCharacters: UNKNOWN_SIDE_PROMPT_CHARACTER_BUDGET,
    repair: {
      previousOutput: "z".repeat(400),
      formatErrors: Array.from({ length: 20 }, (_, i) => ({
        path: `f${i}`,
        code: "bad",
        message: "Bad.",
      })),
    },
  });
  assert.equal(recordsRepairFit.ok, true, "a small Records repair still fits");
  for (const [name, fit] of [
    ["decision repair", decisionRepairFit],
    ["records repair", recordsRepairFit],
  ]) {
    assert.equal(fit.ok, true, name);
    assert.equal(fit.messages[0].role, "system", name);
    assert.equal(
      fit.messages[0].content.endsWith(CHILD_SAFETY_RULE),
      true,
      `${name} system message ends with CHILD_SAFETY_RULE`,
    );
    assert.match(fit.messages[1].content, /Campaign setup:/, `${name} keeps the setup block`);
    assert.ok(
      fit.messages[1].content.includes(`Title: ${"T".repeat(120)}`),
      `${name} keeps the campaign title`,
    );
    assert.ok(fit.messages.at(-1).content.includes("Previous reply:"), `${name} ends with the repair turn`);
  }

  const longProse = fitSideMessages(
    { ...recordsInput, prose: "w".repeat(11900) },
    {
      maxCharacters: UNKNOWN_SIDE_PROMPT_CHARACTER_BUDGET,
    },
  );
  assert.equal(longProse.ok, false, "near-max prose takes the Records fallback");

  const objectiveBoundaryState = structuredClone(state);
  objectiveBoundaryState.quests = objectiveBoundaryState.quests.map((quest) => ({
    ...quest,
    objective: "o".repeat(300),
  }));
  for (const boundaryInput of [
    { ...decisionInput, snapshot: objectiveBoundaryState },
    { ...recordsInput, snapshot: objectiveBoundaryState },
  ]) {
    const boundaryFit = fitSideMessages(boundaryInput, {
      maxCharacters: UNKNOWN_SIDE_PROMPT_CHARACTER_BUDGET,
    });
    assert.equal(boundaryFit.ok, true, `${boundaryInput.kind} objective boundary`);
    assert.ok(boundaryFit.characters <= UNKNOWN_SIDE_PROMPT_CHARACTER_BUDGET);
    assert.equal(boundaryFit.messages[0].content.endsWith(CHILD_SAFETY_RULE), true);
  }
});

test("realistic large campaign fits Narrator, decision, and Records prompts without steps 9 and 10", () => {
  const realisticProse =
    "Rain falls on the river city and turns the stone quay dark. The ferryman waits beside the mooring post with his hood pulled low, and the rope in his hands is wet and stiff. Across the water the lock gates stand shut, and a red lamp burns on the gatehouse wall. He says the guild closed the locks at dusk and that no boat may pass until morning. When you ask about the missing keel, he looks toward the warehouse roofs and says only that the lock keeper keeps a ledger in a tin box. A bell rings twice somewhere beyond the fog, and the workers on the dock stop to listen. The tide is still rising. It lifts the loose boards of the pier and sets the mooring chains knocking against the iron rings. The ferryman coils the rope, steps into his boat, and holds out one hand for the fare. He does not answer when you ask about the light in the gatehouse window. A gull cries once over the market square and then the only sound is water moving under the pilings. The morning market will open soon, and the road east stays closed.";
  const proseWords = realisticProse.split(/\s+/u).filter(Boolean).length;
  assert.ok(proseWords >= 190 && proseWords <= 210, `realistic prose word count ${proseWords}`);
  assert.ok(
    realisticProse.length >= 900 && realisticProse.length <= 1200,
    `realistic prose length ${realisticProse.length}`,
  );
  const campaignDoc = campaign({
    premise: "P".repeat(2000),
    tone: "O".repeat(500),
    writingDirections: "W".repeat(2000),
    playerDescription: "D".repeat(1000),
    contentBoundaries: "B".repeat(1200),
  });
  const state = snapshot({ npcs: 30, quests: 8, facts: 40, pressures: 3, present: 5 });
  const history = Array.from({ length: 4 }, (_, index) => ({
    storyPoint: index + 8,
    action: { kind: "do", text: "Open the door." },
    prose: realisticProse,
    recap: "Recap.",
  }));
  const narratorInput = {
    campaign: campaignDoc,
    snapshot: state,
    opening: false,
    recentTurns: history,
    olderRecaps: [{ storyPoint: 3, recap: "Older." }],
    action: { kind: "do", text: "Cross the yard." },
    moveText: "The gate creaks.",
  };
  assert.equal(
    state.quests.every((quest) => quest.objective.length === 300),
    true,
  );
  const narratorFit = fitNarratorMessages(narratorInput, UNKNOWN_SIDE_PROMPT_CHARACTER_BUDGET);
  assert.equal(narratorFit.ok, true);
  assert.equal(narratorFit.characters <= UNKNOWN_SIDE_PROMPT_CHARACTER_BUDGET, true);
  assert.equal(narratorFit.cuts.includes("narrator:notes_cut"), true);
  assert.equal(narratorFit.messages[0].content, NARRATOR_SYSTEM_TEMPLATE);
  assert.equal(narratorFit.messages[0].content.endsWith(CHILD_SAFETY_RULE), true);
  assert.equal(
    narratorFit.cuts.some((cut) => cut.startsWith("side:")),
    false,
    "the Narrator fit never uses side prompt cut names",
  );
  const narratorText = narratorFit.messages.map((m) => m.content).join("\n");
  assert.match(narratorText, /Title: Flooded City/);
  assert.match(narratorText, /Tone: /);
  assert.match(narratorText, /Campaign setup:/);
  assert.match(narratorText, /PLAYER ACTION \(Do\): Cross the yard\./);
  assert.match(narratorText, /Scene: /);
  assert.equal(
    narratorText.includes("o".repeat(300)),
    true,
    "tied 300-code-point quest objectives stay read",
  );
  const decisionFit = fitSideMessages(
    {
      kind: "decision",
      campaign: campaignDoc,
      snapshot: state,
      recentTurns: history.slice(-2).map((turn) => ({ storyPoint: turn.storyPoint, prose: turn.prose })),
      action: { kind: "say", text: "Ask." },
    },
    { maxCharacters: UNKNOWN_SIDE_PROMPT_CHARACTER_BUDGET },
  );
  const recordsFit = fitSideMessages(
    {
      kind: "records",
      campaign: campaignDoc,
      snapshot: state,
      opening: false,
      prose: realisticProse,
      action: { kind: "say", text: "Ask." },
    },
    { maxCharacters: UNKNOWN_SIDE_PROMPT_CHARACTER_BUDGET },
  );
  for (const [name, fit] of [
    ["decision", decisionFit],
    ["records", recordsFit],
  ]) {
    assert.equal(fit.ok, true, `${name}: ${JSON.stringify(fit)}`);
    assert.equal(fit.characters <= UNKNOWN_SIDE_PROMPT_CHARACTER_BUDGET, true, name);
    for (const cut of ["side:cut_setup_300", "side:omit_setup_fields", "side:omit_untied_quests"]) {
      assert.equal(fit.cuts.includes(cut), false, `${name} must not use ${cut}`);
    }
    assert.equal(
      fit.messages.some((message) => message.content.includes("o".repeat(300))),
      true,
      `${name} keeps the 300-code-point quest objective boundary`,
    );
  }
});

test("Narrator cut order moves turns to recaps then cuts notes while protecting never-cut parts", () => {
  const state = snapshot({ npcs: 30, quests: 8, facts: 40, pressures: 3, present: 5 });
  const input = {
    campaign: campaign({ premise: "P".repeat(4000), playerDescription: "D".repeat(2000) }),
    snapshot: state,
    opening: false,
    recentTurns: Array.from({ length: 4 }, (_, index) => ({
      storyPoint: index + 1,
      action: { kind: "say", text: "Action." },
      prose: "A".repeat(1800),
      recap: `Recap ${index + 1}.`,
    })),
    action: { kind: "say", text: "FINAL ACTION" },
  };
  const small = fitNarratorMessages(input, 12000);
  assert.equal(small.ok, true);
  assert.equal(small.cuts.includes("narrator:turn_to_recap"), true);
  const text = small.messages.map((m) => m.content).join("\n");
  assert.match(text, /FINAL ACTION/);
  assert.match(text, /Title: Flooded City/);
  assert.match(text, /Content ratings \/ boundaries:/);
  const recapInput = {
    campaign: campaign({ premise: "P".repeat(1000), playerDescription: "D".repeat(400) }),
    snapshot: snapshot({ npcs: 2, quests: 1, facts: 1, pressures: 1, present: 1 }),
    opening: false,
    recentTurns: Array.from({ length: 4 }, (_, index) => ({
      storyPoint: index + 1,
      action: { kind: "say", text: "Action." },
      prose: "A".repeat(1800),
      recap: `Recap ${index + 1}.`,
    })),
    action: { kind: "say", text: "FINAL ACTION" },
  };
  const withRecap = fitNarratorMessages(recapInput, 15000);
  assert.equal(withRecap.ok, true);
  assert.equal(withRecap.cuts.includes("narrator:turn_to_recap"), true);
  assert.match(withRecap.messages.map((m) => m.content).join("\n"), /Earlier story recaps:/);
  const impossible = fitNarratorMessages(input, 100);
  assert.equal(impossible.ok, false);
  assert.equal(impossible.code, "prompt_capacity");
});

test("prose normalization strips a stray table or fence, trims, and enforces bounds", () => {
  assert.deepEqual(normalizeNarratorProse("  The rain falls.   "), { ok: true, prose: "The rain falls." });
  assert.deepEqual(normalizeNarratorProse("The rain falls.\n\n[TABLE]\nSAY: hi"), {
    ok: true,
    prose: "The rain falls.",
  });
  assert.deepEqual(normalizeNarratorProse("The rain falls.\n```"), { ok: true, prose: "The rain falls." });
  assert.equal(normalizeNarratorProse("   ").ok, false);
  assert.equal(normalizeNarratorProse("x".repeat(12001)).ok, false);
  assert.equal(normalizeNarratorProse("x".repeat(12000)).ok, true);
  assert.equal(recapFromProse("One sentence. Two sentence."), "One sentence.");
  assert.equal(recapFromProse("x".repeat(400)).length, 300);
  const shortRepair = repairTurn("records", "short", []);
  assert.equal(shortRepair.content.includes("Previous reply:\nshort"), true);
  assert.equal(shortRepair.content.endsWith(CHILD_SAFETY_RULE), true);
});

test("JSON extraction and fence stripping stay strict", () => {
  assert.equal(stripJsonFence("```json\n{}\n```"), "{}");
  assert.equal(extractJsonObject('{"a":1}').ok, true);
  assert.equal(extractJsonObject("not json").ok, false);
  assert.equal(classifyCompletion("{}", "stop").kind, "ok");
  assert.equal(classifyCompletion("not json", "stop").kind, "format");
  assert.equal(classifyCompletion("{}", "length").kind, "capacity");
});

test("save and backup versions are 12 only", () => {
  assert.equal(SAVE_VERSION, 12);
  assert.equal(BACKUP_FORMAT_VERSION, 12);
  assert.deepEqual([...BACKUP_FORMAT_VERSIONS], [12]);
});

test("Carrying line is closed, code-built, and kept by Narrator, Records, and decision fits", () => {
  const empty = createEmptyWorldSnapshot({ rngKey: SEED, storyPoint: 3, rulesVersion: SAVE_VERSION });
  const state = {
    ...empty,
    scene: { location: "River dock", presentIds: ["player"] },
    time: { day: 2, part: "evening" },
    facts: [
      { id: "fact:1", text: "Lily carries a lockpick roll", kind: "possession", status: "active" },
      { id: "fact:2", text: "a dark cloak", kind: "possession", status: "active" },
      { id: "fact:3", text: "a glass marble", kind: "possession", status: "closed" },
      { id: "fact:4", text: "The ferryman watches.", kind: "scene", status: "active" },
    ],
  };
  assert.equal(
    carryingLine(state),
    "Carrying (complete list): Lily carries a lockpick roll; a dark cloak. Nothing else; anything not listed, including money, is not carried.",
  );
  assert.equal(
    carryingLine({ facts: [state.facts[2], state.facts[3]] }),
    "Carrying (complete list): nothing. Anything not listed, including money, is not carried.",
  );
  const campaignDoc = campaign();
  const narratorInput = {
    campaign: campaignDoc,
    snapshot: state,
    opening: false,
    recentTurns: Array.from({ length: 6 }, (_, index) => ({
      storyPoint: index + 1,
      prose: `Earlier prose ${index + 1}.`,
      recap: `Earlier recap ${index + 1}.`,
    })),
    action: { kind: "do", text: "Check the purse." },
  };
  const decisionInput = {
    kind: "decision",
    campaign: campaignDoc,
    snapshot: state,
    recentTurns: [{ storyPoint: 2, prose: "Prior prose." }],
    action: { kind: "do", text: "Check the purse." },
  };
  const recordsInput = {
    kind: "records",
    campaign: campaignDoc,
    snapshot: state,
    opening: false,
    prose: "You check the purse.",
    action: { kind: "do", text: "Check the purse." },
  };
  const narratorText = buildNarratorMessages(narratorInput)
    .map((message) => message.content)
    .join("\n");
  const decisionText = buildDecisionMessages(decisionInput)
    .map((message) => message.content)
    .join("\n");
  const recordsText = buildRecordsMessages(recordsInput)
    .map((message) => message.content)
    .join("\n");
  for (const text of [narratorText, decisionText, recordsText]) {
    assert.ok(text.includes(carryingLine(state)), "carrying line present");
    assert.ok(text.includes("Now: day 2, evening."), "time present");
    assert.equal((text.match(/Lily carries a lockpick roll/gu) ?? []).length, 1, "possession once");
    assert.equal(text.includes("a glass marble"), false, "closed possession left out");
    assert.ok(text.includes("The ferryman watches."), "other facts stay listed");
  }
  const narratorInitial = promptCharactersOf(buildNarratorMessages(narratorInput));
  const narratorFit = fitNarratorMessages(narratorInput, narratorInitial - 1);
  assert.equal(narratorFit.ok, true, JSON.stringify(narratorFit));
  const narratorFitted = narratorFit.messages.map((message) => message.content).join("\n");
  assert.ok(narratorFitted.includes(carryingLine(state)));
  assert.ok(narratorFitted.includes("Now: day 2, evening."));
  for (const [name, input, fit] of [
    [
      "decision",
      decisionInput,
      fitSideMessages(decisionInput, {
        maxCharacters: promptCharactersOf(buildDecisionMessages(decisionInput)) - 1,
      }),
    ],
    [
      "records",
      recordsInput,
      fitSideMessages(recordsInput, {
        maxCharacters: promptCharactersOf(buildRecordsMessages(recordsInput)) - 1,
      }),
    ],
  ]) {
    assert.equal(fit.ok, true, name);
    const fittedText = fit.messages.map((message) => message.content).join("\n");
    assert.ok(fittedText.includes(carryingLine(state)), `${name} carrying`);
    assert.ok(fittedText.includes("Now: day 2, evening."), `${name} time`);
  }
  const openingNarrator = buildNarratorMessages({
    campaign: campaignDoc,
    snapshot: empty,
    opening: true,
    recentTurns: [],
  })
    .map((message) => message.content)
    .join("\n");
  assert.equal(openingNarrator.includes("Carrying (complete list)"), false);
  const openingRecords = buildRecordsMessages({
    kind: "records",
    campaign: campaignDoc,
    snapshot: empty,
    opening: true,
    prose: "The dock wakes.",
  })
    .map((message) => message.content)
    .join("\n");
  assert.equal(openingRecords.includes("Carrying (complete list)"), false);
});
