import test from "node:test";
import assert from "node:assert/strict";
import { SAVE_VERSION } from "../src/core/save-version.ts";
import {
  applyCampaignPatch,
  CAMPAIGN_LIMITS,
  CAMPAIGN_RULES_VERSION,
  CAMPAIGN_SCHEMA_VERSION,
  campaignView,
  createCampaignDocument,
  validateCampaignCreateInput,
  validateCampaignDocument,
  validateCampaignPatchInput,
} from "../src/core/campaign.ts";
import { canonicalJson } from "../src/core/canonical.ts";
import { validateRecordsResponse } from "../src/core/response.ts";
import { PITCH_HISTORY_LIMITS, RAW_OUTPUT_LIMITS } from "../src/core/limits.ts";
import {
  boundRawOutputText,
  cutModelTextAtSentenceEnd,
  cutModelTextAtWordBoundary,
  firstModelTextSentenceEnd,
  trimAndTruncateModelText,
  truncateModelText,
} from "../src/core/text.ts";
import { validateCheckDecision } from "../src/core/decision.ts";
import { CHECK_RULES_VERSION, CHECK_TIER_TABLE, isInstantOffer, shiftedTier } from "../src/core/check.ts";
import { parsePlanResponse, threadLeftBehindMessage } from "../src/core/plan.ts";
import {
  matchTraitEdge,
  parsePlanTraits,
  traitsLineText,
  validateCampaignTraits,
} from "../src/core/traits.ts";
import { classifyCompletion, extractJsonObject, stripJsonFence } from "../src/core/result.ts";
import {
  buildDecisionMessages,
  buildNarratorMessages,
  buildRecordsMessages,
  CHILD_SAFETY_RULE,
  DECISION_SYSTEM_TEXT,
  estimatePromptTextTokens,
  estimatePromptTokens,
  fitNarratorMessages,
  fitSideMessages,
  NARRATOR_PROMPT_CAPACITY_MESSAGE,
  NARRATOR_RECAP_FLOOR,
  NARRATOR_RECAP_MAX,
  NARRATOR_SECOND_PERSON_RULE,
  NARRATOR_SYSTEM_TEMPLATE,
  normalizeNarratorProse,
  OPENING_LOCATION_HEADING,
  promptCharactersOf,
  promptTokenBudget,
  PROMPT_SYSTEM_CAPS,
  recapFromProse,
  RECORDS_SYSTEM_TEXT,
  repairTurn,
  UNKNOWN_PROMPT_TOKEN_BUDGET,
} from "../src/core/prompt.ts";
import {
  createEmptyWorldSnapshot,
  carryingLine,
  recordsCarryingLine,
  WORLD_SCHEMA_VERSION,
} from "../src/core/world.ts";
import { PROGRESS_SCHEMA_VERSION } from "../src/core/progress.ts";
import { TURN_SCHEMA_VERSION } from "../src/core/turn.ts";
import { RULES_VERSION } from "../src/core/rules.ts";
import { BACKUP_FORMAT_VERSION, BACKUP_FORMAT_VERSIONS } from "../src/core/backup.ts";
import { checkTierFields } from "./core-helpers.mjs";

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
    speakerConnectionId: null,
    openingPlan: "Begin at the dock.",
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
    due: null,
    dueShownStoryPoint: null,
  }));
  base.facts = Array.from({ length: facts }, (_, index) => ({
    id: `fact:${index + 1}`,
    text: "f".repeat(300),
    kind: "condition",
    aboutId: "player",
    status: "active",
    due: null,
    dueShownStoryPoint: null,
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
  assert.equal(validateCampaignPatchInput({ expectedRevision: 1, openingPlan: "x".repeat(2001) }).ok, false);
  assert.equal(validateCampaignPatchInput({ expectedRevision: 1, openingPlan: "x".repeat(2000) }).ok, true);
  assert.equal(validateCampaignPatchInput({ expectedRevision: 1, storeRawModelOutput: "no" }).ok, false);
  assert.equal(CAMPAIGN_LIMITS.openingPlanMax, 2000);
});

test("campaign pitch history defaults empty, stays out of views and inputs, and enforces entry and size bounds", () => {
  const created = createCampaignDocument({ id: campaign().id, data: campaign(), now: NOW, seed: SEED });
  assert.deepEqual(created.pitchHistory, []);
  const view = campaignView(created);
  assert.equal("pitchHistory" in view, false);
  assert.equal("seed" in view, false);
  const model = (overrides = {}) => ({
    modelName: "pitch-model",
    providerImplementation: "fixture",
    usage: { promptTokens: 10, outputTokens: 20, reasoningTokens: null },
    latencyMs: 5,
    finishReason: "stop",
    repairAttempted: false,
    repairSucceeded: false,
    promptCharacters: 100,
    promptTokenBudget: 7592,
    promptCuts: [],
    rawOutputs: [{ attempt: "first", text: "RAW_PITCH_OUTPUT", truncated: false }],
    ...overrides,
  });
  const entry = (overrides = {}) => ({
    at: NOW,
    notes: "",
    pitch: "Start: A flooded quay.",
    model: model(),
    ...overrides,
  });
  assert.equal(validateCampaignDocument({ ...created, pitchHistory: [entry()] }).ok, true);
  assert.equal(
    validateCampaignDocument({
      ...created,
      pitchHistory: [entry({ notes: "Keep the tide." })],
    }).ok,
    true,
  );
  assert.equal(
    validateCampaignDocument({ ...created, pitchHistory: [entry({ notes: "n".repeat(2001) })] }).ok,
    false,
  );
  assert.equal(validateCampaignDocument({ ...created, openingPlan: "p".repeat(2000) }).ok, true);
  assert.equal(validateCampaignDocument({ ...created, openingPlan: "p".repeat(2001) }).ok, false);
  assert.equal(
    validateCampaignDocument({ ...created, pitchHistory: [entry({ pitch: "p".repeat(2000) })] }).ok,
    true,
  );
  assert.equal(
    validateCampaignDocument({ ...created, pitchHistory: [entry({ pitch: "p".repeat(2001) })] }).ok,
    false,
  );
  assert.equal(validateCampaignDocument({ ...created, pitchHistory: [entry({ pitch: "   " })] }).ok, false);
  assert.equal(
    validateCampaignDocument({ ...created, pitchHistory: [entry({ at: "not a date" })] }).ok,
    false,
  );
  assert.equal(
    validateCampaignDocument({
      ...created,
      pitchHistory: [
        entry({
          model: model({ rawOutputs: [{ attempt: "first", text: "r".repeat(8001), truncated: true }] }),
        }),
      ],
    }).ok,
    false,
  );
  assert.equal(
    validateCampaignDocument({ ...created, pitchHistory: [{ ...entry(), extra: true }] }).ok,
    false,
  );
  assert.equal(validateCampaignDocument({ ...created, pitchHistory: undefined }).ok, false);

  const createInput = {
    title: "Flooded City",
    premise: "A river city floods while the locks stay closed.",
    tone: "hopeful mystery",
    writingDirections: "",
    playerName: "Mira",
    playerDescription: "A ferry pilot.",
    contentBoundaries: "",
    narratorConnectionId: "conn-1",
    pitchHistory: [entry()],
  };
  assert.equal(validateCampaignCreateInput(createInput).ok, false);
  assert.equal(validateCampaignPatchInput({ expectedRevision: 1, pitchHistory: [entry()] }).ok, false);

  const bigEntry = () =>
    entry({
      notes: "n".repeat(2000),
      pitch: "p".repeat(2000),
      model: {
        ...model(),
        rawOutputs: [
          { attempt: "first", text: "r".repeat(8000), truncated: true },
          { attempt: "repair", text: "s".repeat(8000), truncated: true },
        ],
      },
    });
  const history = [];
  let limit = 0;
  while (canonicalJson(history).length <= PITCH_HISTORY_LIMITS.charactersMax && limit < 50) {
    const next = [...history, bigEntry()];
    if (canonicalJson(next).length > PITCH_HISTORY_LIMITS.charactersMax) {
      history.push(bigEntry());
      break;
    }
    history.push(bigEntry());
    limit += 1;
  }
  const over = validateCampaignDocument({ ...created, pitchHistory: history });
  assert.equal(over.ok, false);
  assert.ok(over.errors.some((issue) => issue.code === "pitchHistory.too_large"));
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
  assert.deepEqual(
    valid.offer,
    checkTierFields("risky", {
      stake: "Cross the gate",
      onMiss: "The guard sees you",
    }),
  );
  assert.equal("onCost" in valid.offer, false);
  assert.deepEqual(validateCheckDecision({ check: null }), {
    ok: true,
    status: "none",
    checkDropped: false,
  });
  for (const bad of [
    { check: { tier: "legendary", stake: "a", onCost: "b", onMiss: "c" } },
    { check: { tier: "easy", stake: "", onCost: "b", onMiss: "c" } },
    { check: { tier: "easy", stake: "x".repeat(501), onCost: "b", onMiss: "c" } },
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

test("character traits validate, parse leniently from the opening Plan, and show one line", () => {
  const errors = [];
  assert.equal(validateCampaignTraits(null, "traits", errors), true);
  assert.equal(
    validateCampaignTraits(
      { strengths: ["charm", "stealth", "trickery"], weakness: "brawling" },
      "traits",
      errors,
    ),
    true,
  );
  assert.deepEqual(errors, []);
  for (const bad of [
    { strengths: ["charm", "charm"], weakness: null },
    { strengths: ["charm1"], weakness: null },
    { strengths: ["x".repeat(25)], weakness: null },
    { strengths: ["charm"], weakness: "charm" },
    { strengths: ["a", "b", "c", "d"], weakness: null },
    { strengths: ["charm"], weakness: null, extra: true },
    { strengths: ["charm"] },
  ]) {
    const list = [];
    assert.equal(validateCampaignTraits(bad, "traits", list), false, JSON.stringify(bad));
    assert.ok(list.length > 0, JSON.stringify(bad));
  }
  assert.equal(validateCampaignTraits("charm", "traits", []), false);

  assert.deepEqual(parsePlanTraits(undefined), { traits: null, notices: [] });
  const parsed = parsePlanTraits({
    strengths: [" charm ", "Charm", "charm1", "stealth", "trickery", "brawling", "extra"],
    weakness: "Stealth",
  });
  assert.deepEqual(parsed.traits, { strengths: ["charm", "stealth", "trickery"], weakness: null });
  assert.equal(parsed.notices.length, 5);
  assert.ok(parsed.notices.every((entry) => entry.code === "traits_dropped"));
  assert.deepEqual(parsePlanTraits({ strengths: "charm", weakness: "brawling" }).traits, {
    strengths: [],
    weakness: "brawling",
  });
  assert.equal(parsePlanTraits({ strengths: [], weakness: null }).traits, null);
  const planWithBadTraits = parsePlanResponse(
    {
      hook: "Hook",
      opening: "Opening",
      threads: [
        {
          title: "Main",
          objective: "Obj",
          lead: "Lead",
          secret: "Secret",
          turn: "Turn",
          conclusion: "Conclusion",
        },
      ],
      pressures: [],
      traits: { strengths: ["bad1"], weakness: null },
    },
    { pitch: "" },
  );
  assert.equal(planWithBadTraits.ok, true);
  assert.equal(planWithBadTraits.traits, null);
  assert.equal(planWithBadTraits.traitNotices.length, 1);
  assert.equal(planWithBadTraits.traitNotices[0].code, "traits_dropped");

  assert.deepEqual(matchTraitEdge(null, "charm"), { edge: null, dropped: true });
  assert.deepEqual(matchTraitEdge(null, undefined), { edge: null, dropped: false });
  const traits = { strengths: ["charm", "stealth"], weakness: "brawling" };
  assert.deepEqual(matchTraitEdge(traits, "CHARM"), {
    edge: { label: "charm", kind: "strength" },
    dropped: false,
  });
  assert.deepEqual(matchTraitEdge(traits, "Brawling"), {
    edge: { label: "brawling", kind: "weakness" },
    dropped: false,
  });
  assert.deepEqual(matchTraitEdge(traits, "archery"), { edge: null, dropped: true });
  assert.deepEqual(matchTraitEdge(traits, 7), { edge: null, dropped: true });
  assert.equal(traitsLineText(null), "Strengths: not set");
  assert.equal(
    traitsLineText({ strengths: [], weakness: "brawling" }),
    "Strengths: not set. Weakness: brawling",
  );
  assert.equal(
    traitsLineText({ strengths: ["charm", "stealth", "trickery"], weakness: "brawling" }),
    "Strengths: charm, stealth, trickery. Weakness: brawling",
  );

  const base = campaign();
  const created = createCampaignDocument({ id: base.id, data: base, now: NOW, seed: SEED });
  assert.equal(created.traits, null);
  assert.equal(campaignView(created).traits, null);
  const patch = validateCampaignPatchInput({
    expectedRevision: 1,
    traits: { strengths: ["charm", "stealth"], weakness: "brawling" },
  });
  assert.equal(patch.ok, true, JSON.stringify(patch.errors));
  const patched = applyCampaignPatch(created, patch.value.changes, NOW);
  assert.deepEqual(patched.traits, { strengths: ["charm", "stealth"], weakness: "brawling" });
  const cleared = applyCampaignPatch(patched, { traits: null }, NOW);
  assert.equal(cleared.traits, null);
  assert.equal(
    validateCampaignPatchInput({ expectedRevision: 1, traits: { strengths: ["bad1"] } }).ok,
    false,
  );
  assert.equal(
    validateCampaignDocument({ ...created, traits: { strengths: ["charm", "charm"], weakness: null } }).ok,
    false,
  );
});

test("Check decision edge matching shifts the tier and gates routine Say offers", () => {
  const traits = { strengths: ["charm", "stealth"], weakness: "brawling" };
  const baseCheck = {
    tier: "risky",
    stake: "Talk the guard around",
    onMiss: "The guard turns you away",
  };
  const strength = validateCheckDecision({ check: { ...baseCheck, edge: "CHARM" } }, { traits });
  assert.equal(strength.ok, true);
  assert.equal(strength.status, "check");
  assert.equal(strength.edgeDropped, false);
  assert.equal(strength.offer.baseTier, "risky");
  assert.deepEqual(strength.offer.edge, { label: "charm", kind: "strength" });
  assert.equal(strength.offer.successAt, CHECK_TIER_TABLE.easy.successAt);
  assert.equal(strength.offer.baseTier, "risky");
  assert.equal(shiftedTier(strength.offer.baseTier, strength.offer.edge.kind), "easy");
  assert.equal(isInstantOffer(strength.offer), false, "risky base eased to easy still pauses");

  const weakness = validateCheckDecision(
    { check: { ...baseCheck, tier: "easy", edge: "brawling" } },
    { traits },
  );
  assert.equal(weakness.status, "check");
  assert.equal(weakness.offer.successAt, CHECK_TIER_TABLE.risky.successAt);
  assert.equal(weakness.offer.edge.kind, "weakness");
  assert.equal(
    isInstantOffer(weakness.offer),
    true,
    "easy base hardened to risky target still rolls at once",
  );

  const unknown = validateCheckDecision({ check: { ...baseCheck, edge: "archery" } }, { traits });
  assert.equal(unknown.status, "check");
  assert.equal(unknown.edgeDropped, true);
  assert.equal(unknown.offer.edge, null);
  assert.equal(unknown.offer.successAt, CHECK_TIER_TABLE.risky.successAt);

  const clamped = validateCheckDecision(
    { check: { ...baseCheck, tier: "routine", edge: "charm" } },
    { traits, actionKind: "do" },
  );
  assert.equal(clamped.offer.baseTier, "routine");
  assert.equal(clamped.offer.successAt, CHECK_TIER_TABLE.routine.successAt);
  const desperateWeak = validateCheckDecision(
    { check: { ...baseCheck, tier: "desperate", edge: "brawling" } },
    { traits },
  );
  assert.equal(desperateWeak.offer.baseTier, "desperate");
  assert.equal(desperateWeak.offer.successAt, CHECK_TIER_TABLE.desperate.successAt);

  const droppedSay = validateCheckDecision(
    { check: { ...baseCheck, tier: "routine" } },
    { traits, actionKind: "say" },
  );
  assert.deepEqual(droppedSay, { ok: true, status: "none", checkDropped: true });
  const routineDo = validateCheckDecision(
    { check: { ...baseCheck, tier: "routine" } },
    { traits, actionKind: "do" },
  );
  assert.equal(routineDo.status, "check");
  const shiftedSay = validateCheckDecision(
    { check: { ...baseCheck, tier: "routine", edge: "brawling" } },
    { traits, actionKind: "say" },
  );
  assert.deepEqual(shiftedSay, { ok: true, status: "none", checkDropped: true });

  // Pause and forced Roll-only follow baseTier, never the shifted target tier.
  const riskyStrengthForced = validateCheckDecision(
    { check: { ...baseCheck, tier: "risky", edge: "charm", backOff: "none", onBackOff: "Drop it." } },
    { traits },
  );
  assert.equal(riskyStrengthForced.offer.backOff, "none");
  assert.equal("onBackOff" in riskyStrengthForced.offer, false);
  assert.equal(riskyStrengthForced.offer.successAt, CHECK_TIER_TABLE.easy.successAt);

  const easyWeaknessForced = validateCheckDecision(
    { check: { ...baseCheck, tier: "easy", edge: "brawling", backOff: "none", onBackOff: "Drop it." } },
    { traits },
  );
  assert.equal(easyWeaknessForced.offer.backOff, "allowed");
  assert.equal("onBackOff" in easyWeaknessForced.offer, false);
  assert.equal(easyWeaknessForced.offer.successAt, CHECK_TIER_TABLE.risky.successAt);

  for (const length of [344, 500]) {
    const text = "x".repeat(length);
    const longCheck = validateCheckDecision({
      check: { ...baseCheck, stake: text, onMiss: text },
    });
    assert.equal(longCheck.status, "check", `length ${length}`);
    assert.equal(longCheck.offer.stake, text);
    assert.equal(longCheck.offer.onMiss, text);
  }
  for (const onMiss of [undefined, "", "x".repeat(501), "The pressure:1 moves."]) {
    const failed = validateCheckDecision({ check: { ...baseCheck, onMiss } });
    assert.equal(failed.status, "failed", String(onMiss));
  }
  const overlongStake = validateCheckDecision({
    check: { ...baseCheck, stake: "x".repeat(501) },
  });
  assert.equal(overlongStake.status, "failed");
  const strayOnCost = validateCheckDecision({
    check: { ...baseCheck, onCost: "Ignored stray key" },
  });
  assert.equal(strayOnCost.status, "check");
  assert.equal("onCost" in strayOnCost.offer, false);
});

test("Check decision top-level edge alias applies only when nested check.edge is absent", () => {
  const traits = { strengths: ["charm", "stealth"], weakness: "brawling" };
  const baseCheck = {
    tier: "risky",
    stake: "Talk the guard around",
    onMiss: "The guard turns you away",
  };

  // Alias alone: top-level edge is read when check.edge is missing.
  const aliasAlone = validateCheckDecision({ check: { ...baseCheck }, edge: "charm" }, { traits });
  assert.equal(aliasAlone.status, "check");
  assert.equal(aliasAlone.edgeDropped, false);
  assert.deepEqual(aliasAlone.offer.edge, { label: "charm", kind: "strength" });
  assert.equal(aliasAlone.offer.baseTier, "risky");
  assert.equal(aliasAlone.offer.successAt, CHECK_TIER_TABLE.easy.successAt);
  assert.equal(shiftedTier(aliasAlone.offer.baseTier, aliasAlone.offer.edge.kind), "easy");

  // Alias with a weakness shifts the tier the other way.
  const aliasWeakness = validateCheckDecision(
    { check: { ...baseCheck, tier: "easy" }, edge: "brawling" },
    { traits },
  );
  assert.equal(aliasWeakness.status, "check");
  assert.deepEqual(aliasWeakness.offer.edge, { label: "brawling", kind: "weakness" });
  assert.equal(aliasWeakness.offer.successAt, CHECK_TIER_TABLE.risky.successAt);

  // Nested key wins: check.edge present, top-level edge ignored (never merged).
  const nestedWins = validateCheckDecision(
    { check: { ...baseCheck, edge: "stealth" }, edge: "charm" },
    { traits },
  );
  assert.equal(nestedWins.status, "check");
  assert.deepEqual(nestedWins.offer.edge, { label: "stealth", kind: "strength" });
  assert.equal(nestedWins.offer.successAt, CHECK_TIER_TABLE.easy.successAt);

  // Nested explicit null wins over the alias: no edge, no shift.
  const nestedNullWins = validateCheckDecision(
    { check: { ...baseCheck, edge: null }, edge: "charm" },
    { traits },
  );
  assert.equal(nestedNullWins.status, "check");
  assert.equal(nestedNullWins.offer.edge, null);
  assert.equal(nestedNullWins.edgeDropped, false);
  assert.equal(nestedNullWins.offer.successAt, CHECK_TIER_TABLE.risky.successAt);

  // No check: the alias has no effect.
  const noCheck = validateCheckDecision({ check: null, edge: "charm" }, { traits });
  assert.deepEqual(noCheck, { ok: true, status: "none", checkDropped: false });

  // Unknown alias label drops with the existing check_edge_dropped behavior.
  const unknownAlias = validateCheckDecision({ check: { ...baseCheck }, edge: "archery" }, { traits });
  assert.equal(unknownAlias.status, "check");
  assert.equal(unknownAlias.edgeDropped, true);
  assert.equal(unknownAlias.offer.edge, null);
  assert.equal(unknownAlias.offer.successAt, CHECK_TIER_TABLE.risky.successAt);

  // Unknown nested label still drops even when a valid alias is present.
  const unknownNestedValidAlias = validateCheckDecision(
    { check: { ...baseCheck, edge: "archery" }, edge: "charm" },
    { traits },
  );
  assert.equal(unknownNestedValidAlias.status, "check");
  assert.equal(unknownNestedValidAlias.edgeDropped, true);
  assert.equal(unknownNestedValidAlias.offer.edge, null);
});

test("Check decision validation defaults and drops back off values without losing the check", () => {
  const base = { stake: "Cross", onCost: "Cost", onMiss: "Miss" };
  const missing = validateCheckDecision({ check: { tier: "risky", ...base } });
  assert.equal(missing.status, "check");
  assert.equal(missing.offer.backOff, "allowed");
  assert.equal(missing.offer.onBackOff, undefined);

  const forced = validateCheckDecision({
    check: { tier: "risky", ...base, backOff: "none", onBackOff: "Drop the lantern." },
  });
  assert.equal(forced.status, "check");
  assert.equal(forced.offer.backOff, "none");
  assert.equal(forced.offer.onBackOff, undefined);

  const easyNone = validateCheckDecision({ check: { tier: "easy", ...base, backOff: "none" } });
  assert.equal(easyNone.status, "check");
  assert.equal(easyNone.offer.backOff, "allowed");
  const easyCost = validateCheckDecision({
    check: { tier: "easy", ...base, backOff: "allowed", onBackOff: "Cost." },
  });
  assert.equal(easyCost.status, "check");
  assert.equal(easyCost.offer.onBackOff, undefined);

  for (const badOnBackOff of ["", "x".repeat(501), "The pressure:1 closes in."]) {
    const dropped = validateCheckDecision({
      check: { tier: "risky", ...base, backOff: "allowed", onBackOff: badOnBackOff },
    });
    assert.equal(dropped.status, "check");
    assert.equal(dropped.offer.backOff, "allowed");
    assert.equal(dropped.offer.onBackOff, undefined);
  }
  const cutBackOff = validateCheckDecision({
    check: {
      tier: "risky",
      ...base,
      backOff: "allowed",
      onBackOff: "The rope slips. " + "word ".repeat(120),
    },
  });
  assert.equal(cutBackOff.status, "check");
  assert.equal(cutBackOff.offer.onBackOff, "The rope slips.");
  const kept = validateCheckDecision({
    check: { tier: "risky", ...base, backOff: "allowed", onBackOff: "Lose the deposit." },
  });
  assert.equal(kept.status, "check");
  assert.equal(kept.offer.onBackOff, "Lose the deposit.");

  assert.equal(DECISION_SYSTEM_TEXT.length, 4119);
  assert.equal(DECISION_SYSTEM_TEXT.length <= PROMPT_SYSTEM_CAPS.decision, true);
  assert.match(DECISION_SYSTEM_TEXT, /"tier": "routine\|easy\|risky\|hard\|desperate"/);
  assert.match(DECISION_SYSTEM_TEXT, /"backOff": "allowed\|none"/);
  assert.match(DECISION_SYSTEM_TEXT, /"onBackOff"/);
  assert.match(DECISION_SYSTEM_TEXT, /Do not default to risky/);
  assert.equal(DECISION_SYSTEM_TEXT.endsWith(CHILD_SAFETY_RULE), true);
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
  assert.match(narrator, /Never quote them or use a hidden name until it becomes public/);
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
  assert.match(RECORDS_SYSTEM_TEXT, /scene: the default, used for most details/);
  assert.match(
    RECORDS_SYSTEM_TEXT,
    /Add max two lasting facts per turn, including the opening, only for later-turn consequences/,
  );
  const factKindsLine = RECORDS_SYSTEM_TEXT.split("\n").find((line) => line.startsWith("- Fact kinds:"));
  assert.ok(factKindsLine);
  assert.equal(/\b(?:revelation|other)\b/u.test(factKindsLine), false);
  assert.equal(/\bkind:\s*(?:revelation|other)\b/u.test(RECORDS_SYSTEM_TEXT), false);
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
    "changes:{title/objective/stakes/status/pressureId/threadId/due}",
    "id:fact:N",
    "present: only who is still present at turn end (player, exact npc:N, or new:npc:N from a create here)",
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

test("Narrator hidden GM notes keep hidden names unused until public", () => {
  assert.equal(
    NARRATOR_SYSTEM_TEMPLATE.split("\n").includes(
      "- GM notes are hidden. Never quote them or use a hidden name until it becomes public in the story.",
    ),
    true,
  );
  assert.equal(NARRATOR_SYSTEM_TEMPLATE.includes("GM-only pressure/faction names stay unused"), false);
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
  const checkOffer = checkTierFields("risky", { stake: "Learn the truth", onMiss: "Miss" });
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
        due: null,
        dueShownStoryPoint: null,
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
        due: null,
        dueShownStoryPoint: null,
      },
      {
        id: "fact:2",
        text: "The guild meets at dawn.",
        kind: "condition",
        aboutId: "pressure:1",
        status: "active",
        due: null,
        dueShownStoryPoint: null,
      },
      {
        id: "fact:3",
        text: "The ferryman holds the key.",
        kind: "condition",
        aboutId: "fact:1",
        status: "active",
        due: null,
        dueShownStoryPoint: null,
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
  assert.match(narrator[0].content, /Never quote them or use a hidden name until it becomes public/u);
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
    due: null,
    dueShownStoryPoint: null,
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
  assert.ok(estimatePromptTokens(decision) <= UNKNOWN_PROMPT_TOKEN_BUDGET);
  const decisionFit = fitSideMessages(decisionInput, {
    maxTokens: UNKNOWN_PROMPT_TOKEN_BUDGET,
  });
  assert.equal(decisionFit.ok, true);
  assert.ok(decisionFit.tokens <= UNKNOWN_PROMPT_TOKEN_BUDGET);
  const decisionRepairFit = fitSideMessages(decisionInput, {
    maxTokens: UNKNOWN_PROMPT_TOKEN_BUDGET,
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
  assert.ok(decisionRepairFit.tokens <= UNKNOWN_PROMPT_TOKEN_BUDGET);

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
  assert.ok(estimatePromptTokens(records) <= UNKNOWN_PROMPT_TOKEN_BUDGET);
  const recordsFit = fitSideMessages(recordsInput, {
    maxTokens: UNKNOWN_PROMPT_TOKEN_BUDGET,
  });
  assert.equal(recordsFit.ok, true);
  assert.ok(recordsFit.tokens <= UNKNOWN_PROMPT_TOKEN_BUDGET);
  const capErrors = Array.from({ length: 20 }, (_, i) => ({
    path: `f${i}`,
    code: "bad",
    message: "Bad.",
  }));
  const minimalRecords = fitSideMessages(recordsInput, { maxTokens: 1 });
  assert.equal(minimalRecords.ok, false);
  const cappedRepairTokens =
    minimalRecords.tokens + estimatePromptTokens([repairTurn("records", "z".repeat(4000), capErrors)]);
  const cappedRepair = fitSideMessages(recordsInput, {
    maxTokens: cappedRepairTokens - 1,
    repair: {
      previousOutput: "z".repeat(4000),
      formatErrors: capErrors,
    },
  });
  assert.equal(cappedRepair.ok, false, "a caps-case Records repair takes the fallback");

  const recordsRepairFit = fitSideMessages(recordsInput, {
    maxTokens: UNKNOWN_PROMPT_TOKEN_BUDGET,
    repair: {
      previousOutput: "z".repeat(400),
      formatErrors: capErrors,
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

  // Near-max prose still fits. After all Records cut steps, the largest
  // fitting prose under the 8,000-token unknown-context budget measures
  // 8,997 units. This 8,900-unit fixture keeps a small margin under that
  // maximum.
  const longProse = fitSideMessages(
    { ...recordsInput, prose: "w".repeat(8900) },
    {
      maxTokens: UNKNOWN_PROMPT_TOKEN_BUDGET,
    },
  );
  assert.equal(longProse.ok, true, "near-max prose fits the token budget");
  assert.ok(longProse.tokens <= UNKNOWN_PROMPT_TOKEN_BUDGET);
  assert.ok(
    longProse.messages
      .map((m) => m.content)
      .join("\n")
      .includes("w".repeat(8900)),
  );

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
      maxTokens: UNKNOWN_PROMPT_TOKEN_BUDGET,
    });
    assert.equal(boundaryFit.ok, true, `${boundaryInput.kind} objective boundary`);
    assert.ok(boundaryFit.tokens <= UNKNOWN_PROMPT_TOKEN_BUDGET);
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
  const narratorFit = fitNarratorMessages(narratorInput, UNKNOWN_PROMPT_TOKEN_BUDGET);
  assert.equal(narratorFit.ok, true);
  assert.equal(narratorFit.tokens <= UNKNOWN_PROMPT_TOKEN_BUDGET, true);
  assert.equal(
    narratorFit.cuts.every((cut) => cut.startsWith("narrator:")),
    true,
    "the Narrator fit uses only Narrator cut codes",
  );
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
    narratorText.includes("o".repeat(120)),
    true,
    "tied quest objectives keep at least the 120-code-point floor",
  );
  const decisionFit = fitSideMessages(
    {
      kind: "decision",
      campaign: campaignDoc,
      snapshot: state,
      recentTurns: history.slice(-2).map((turn) => ({ storyPoint: turn.storyPoint, prose: turn.prose })),
      action: { kind: "say", text: "Ask." },
    },
    { maxTokens: UNKNOWN_PROMPT_TOKEN_BUDGET },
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
    { maxTokens: UNKNOWN_PROMPT_TOKEN_BUDGET },
  );
  for (const [name, fit] of [
    ["decision", decisionFit],
    ["records", recordsFit],
  ]) {
    assert.equal(fit.ok, true, `${name}: ${JSON.stringify(fit)}`);
    assert.equal(fit.tokens <= UNKNOWN_PROMPT_TOKEN_BUDGET, true, name);
    for (const cut of [
      "side:omit_writing_directions",
      "side:cut_setup_1000",
      "side:cut_setup_300",
      "side:omit_setup_fields",
    ]) {
      assert.equal(fit.cuts.includes(cut), false, `${name} must not use ${cut}`);
    }
    assert.equal(
      fit.messages.some((message) => message.content.includes(`Player description: ${"D".repeat(1000)}`)),
      true,
      `${name} keeps the full player description`,
    );
    assert.equal(
      fit.messages.some((message) => message.content.includes("o".repeat(300))),
      true,
      `${name} keeps the 300-code-point quest objective boundary`,
    );
  }
});

test("Narrator cut order protects the core and uses the ordered ladder", () => {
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
  const initialTokens = estimatePromptTokens(buildNarratorMessages(input));
  const small = fitNarratorMessages(input, Math.floor(initialTokens * 0.6));
  assert.equal(small.ok, true, JSON.stringify(small));
  assert.equal(small.tokens <= Math.floor(initialTokens * 0.6), true);
  const text = small.messages.map((m) => m.content).join("\n");
  assert.match(text, /FINAL ACTION/);
  assert.match(text, /Title: Flooded City/);
  assert.match(text, /Content ratings \/ boundaries:/);
  assert.match(text, /Player description: /);
  assert.match(text, /Writing directions: /);
  assert.match(text, /Scene: /);
  assert.match(text, /People:/);
  assert.ok(text.includes("r".repeat(120)), "present person role survives");
  assert.ok(text.includes("a".repeat(600)), "present person look survives");
  assert.ok(text.includes("p".repeat(200)), "present person speech survives");
  assert.ok(text.includes("A".repeat(1800)), "newest protected turn prose survives");
  const recapInput = {
    campaign: campaign({ premise: "P".repeat(1000), playerDescription: "D".repeat(400) }),
    snapshot: snapshot({ npcs: 2, quests: 1, facts: 1, pressures: 1, present: 1 }),
    opening: false,
    recentTurns: Array.from({ length: 4 }, (_, index) => ({
      storyPoint: index + 1,
      action: { kind: "say", text: "Action." },
      prose: `Turn prose ${index + 1}.`,
      recap: `Recap ${index + 1}.`,
    })),
    action: { kind: "say", text: "FINAL ACTION" },
  };
  const threeTurnCore = fitNarratorMessages(
    { ...recapInput, recentTurns: recapInput.recentTurns.slice(1) },
    1,
  );
  assert.equal(threeTurnCore.ok, false);
  const recapLineTokens = estimatePromptTokens([
    { role: "user", content: "Earlier story recaps:\n- 1: Recap 1." },
  ]);
  const withRecap = fitNarratorMessages(recapInput, threeTurnCore.tokens + recapLineTokens);
  assert.equal(withRecap.ok, true, JSON.stringify(withRecap));
  assert.equal(withRecap.cuts.includes("narrator:turn_to_recap"), true);
  assert.match(withRecap.messages.map((m) => m.content).join("\n"), /Earlier story recaps:/);
  const impossible = fitNarratorMessages(input, 100);
  assert.equal(impossible.ok, false);
  assert.equal(impossible.code, "prompt_capacity");
  assert.equal(impossible.maxTokens, 100);
  assert.equal(impossible.tokens > 100, true);
});

function estimatorSafetyFloor(text) {
  let ascii = 0;
  let otherBmp = 0;
  let high = 0;
  for (const character of text) {
    const codePoint = character.codePointAt(0) ?? 0;
    if (codePoint <= 0x7f) ascii += 1;
    else if (codePoint < 0x2e80) otherBmp += 1;
    else high += 1;
  }
  return Math.ceil(ascii / 4 + otherBmp / 2 + high);
}

test("token estimator stays above the stated safety bound across scripts and promptTokenBudget matches worked numbers", () => {
  const samples = [
    "Rain falls on the river city and turns the stone quay dark while the ferryman waits.",
    "Été à Montréal, où les rivières débordent et les quais disparaissent sous l'eau brune.",
    "Река выходит из берегов, и лодочник ждёт у причала, пока туман не рассеется.",
    "川の街が洪水で沈み、渡し守が暗い波止場で待っている。夜の鐘が二度鳴る。",
    "강 도시가 홍수로 잠기고 뱃사공이 어두운 부두에서 기다린다. 밤 종이 두 번 울린다.",
    "河城被洪水淹没，船夫在黑暗的码头等待。夜里的钟声敲了两次，雾还没有散。",
    "A lantern 🌊🚣🏻‍♀️ on the quay and a rare Han character 𠀀 beside the boat.",
  ];
  for (const text of samples) {
    const estimate = estimatePromptTextTokens(text);
    assert.ok(
      estimate >= estimatorSafetyFloor(text),
      `${JSON.stringify(text.slice(0, 12))}: ${estimate} >= ${estimatorSafetyFloor(text)}`,
    );
  }
  assert.ok(
    estimatePromptTextTokens(samples[3]) > estimatePromptTextTokens(samples[0]),
    "a Japanese sample of similar length costs more than English",
  );
  const content = "Rain falls.";
  assert.equal(
    estimatePromptTokens([
      { role: "system", content },
      { role: "user", content: "" },
    ]),
    10 + estimatePromptTextTokens(content) + 10,
  );
  assert.equal(promptTokenBudget({ maxContext: 16384, maxOutputTokens: 8192 }), 7592);
  assert.equal(promptTokenBudget({ maxContext: 32768, maxOutputTokens: 8192 }), 23592);
  assert.equal(promptTokenBudget({ maxContext: null, maxOutputTokens: null }), 8000);
  assert.equal(promptTokenBudget({ maxContext: null, maxOutputTokens: 8192 }, 16384), 8000);
  assert.equal(promptTokenBudget({ maxContext: 32768, maxOutputTokens: null }, 16384), 15400);
  assert.equal(promptTokenBudget({ maxContext: 32768, maxOutputTokens: 8192 }, 16384), 23592);
});

function narratorCoreFixture() {
  const base = snapshot({ npcs: 1, quests: 1, facts: 1, pressures: 1, present: 1 });
  const thread = (id, overrides = {}) => ({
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
    addedAct: 10,
    pushes: 0,
    inPlay: false,
    ...overrides,
  });
  const pressure = (id, overrides = {}) => ({
    id,
    name: `Pressure ${id}`,
    goal: `Goal ${id}`,
    sign: `SIGN_${id}`,
    consequence: `CONSEQUENCE_${id}`,
    status: "active",
    clock: { segments: 4, filled: 1 },
    cadence: 4,
    lastMoveStoryPoint: 1,
    nudgedStoryPoint: null,
    moves: ["M0", "M1", "M2", "M3"],
    triggerShown: false,
    recordsDormantAct: null,
    ...overrides,
  });
  return {
    ...base,
    time: { day: 2, part: "evening" },
    scene: { location: "River dock", presentIds: ["player", "npc:1"] },
    npcs: [
      {
        id: "npc:1",
        name: "The ferryman",
        knownToPlayer: true,
        status: "active",
        role: "ROLE_PRESENT",
        summary: "SUMMARY_PRESENT",
        appearance: "LOOK_PRESENT",
        speech: "SPEECH_PRESENT",
        want: "WANT_PRESENT",
        nextAction: "NEXT_PRESENT",
      },
      {
        id: "npc:2",
        name: "Old sailor",
        knownToPlayer: false,
        status: "active",
        role: "ROLE_ABSENT",
        summary: "SUMMARY_ABSENT",
        appearance: "LOOK_ABSENT",
        speech: "SPEECH_ABSENT",
        want: "WANT_ABSENT",
        nextAction: "NEXT_ABSENT",
      },
      {
        id: "npc:3",
        name: "Gone merchant",
        knownToPlayer: true,
        status: "gone",
        role: "ROLE_INACTIVE",
        appearance: "LOOK_INACTIVE",
        speech: "SPEECH_INACTIVE",
      },
    ],
    plan: {
      hook: "HOOK_TEXT",
      opening: "DUSK_ON_BREAKWATER",
      threads: [
        thread("thread:1", {
          inPlay: true,
          stage: "turned",
          stageAct: 8,
          conclusionDeliveredAct: 2,
        }),
        thread("thread:2", { inPlay: true }),
        thread("thread:3"),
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
    },
    quests: [
      {
        id: "quest:1",
        title: "Tied active",
        kind: "side",
        status: "active",
        objective: "O".repeat(300),
        stakes: "STAKES_TIED",
        giverId: "npc:1",
        involvedIds: ["npc:1"],
        due: null,
        dueShownStoryPoint: null,
      },
      {
        id: "quest:2",
        title: "Untied active",
        kind: "side",
        status: "active",
        objective: "U".repeat(300),
        giverId: "npc:2",
        involvedIds: ["npc:2"],
        due: null,
        dueShownStoryPoint: null,
      },
      {
        id: "quest:3",
        title: "Offered soon",
        kind: "side",
        status: "offered",
        objective: "Offered objective.",
        giverId: "npc:1",
        involvedIds: ["npc:1"],
        due: null,
        dueShownStoryPoint: null,
      },
      {
        id: "quest:4",
        title: "Closed quest",
        kind: "side",
        status: "resolved",
        objective: "Closed objective.",
        involvedIds: [],
        due: null,
        dueShownStoryPoint: null,
      },
    ],
    facts: [
      {
        id: "fact:1",
        text: "SCENE_FACT_ONE",
        kind: "scene",
        status: "active",
        due: null,
        dueShownStoryPoint: null,
      },
      {
        id: "fact:2",
        text: "LASTING_FACT_OTHER",
        kind: "condition",
        status: "active",
        due: null,
        dueShownStoryPoint: null,
      },
      {
        id: "fact:3",
        text: "LASTING_FACT_PLAYER",
        kind: "condition",
        aboutId: "player",
        status: "active",
        due: null,
        dueShownStoryPoint: null,
      },
      {
        id: "fact:4",
        text: "CLOSED_FACT",
        kind: "clue",
        status: "closed",
        due: null,
        dueShownStoryPoint: null,
      },
    ],
    pressures: [
      pressure("pressure:1"),
      pressure("pressure:2", {
        status: "triggered",
        clock: { segments: 4, filled: 4 },
        consequence: "TRIGGERED_CONSEQUENCE",
      }),
    ],
  };
}

test("Narrator fit order, core survival, opening core, recap cap, and prompt_capacity", () => {
  const state = narratorCoreFixture();
  const input = {
    campaign: campaign({
      premise: `PREMISE ${"P".repeat(400)}`,
      tone: "TONE_TEXT",
      writingDirections: "WRITING_DIRECTIONS_TEXT",
      playerDescription: `PLAYER_DESCRIPTION ${"D".repeat(400)}`,
      contentBoundaries: "BOUNDARIES_TEXT",
    }),
    snapshot: state,
    opening: false,
    recentTurns: [
      {
        storyPoint: 10,
        action: { kind: "say", text: "OLDEST_ACTION" },
        prose: "Oldest prose.",
        recap: "RECAP_ONE.",
      },
      {
        storyPoint: 11,
        action: { kind: "do", text: "ACTION_ELEVEN" },
        prose: "T".repeat(4500),
        recap: "RECAP_ELEVEN.",
      },
      {
        storyPoint: 12,
        action: { kind: "do", text: "ACTION_TWELVE" },
        prose: "U".repeat(4500),
        recap: "RECAP_TWELVE.",
      },
      {
        storyPoint: 13,
        action: { kind: "do", text: "NEWEST_ACTION" },
        prose: "NEWEST_PROSE",
        recap: "RECAP_THIRTEEN.",
      },
    ],
    olderRecaps: Array.from({ length: 14 }, (_, index) => ({
      storyPoint: index + 1,
      recap: `Recap ${index + 1}.`,
    })),
    openingScenery: true,
    roll: {
      offer: {
        count: 1,
        sides: 20,
        successAt: 11,
        baseTier: "risky",
        edge: null,
        stake: "STAKE_TEXT",
        onMiss: "MISS_TEXT",
        pressureId: "pressure:1",
      },
      result: { dice: [5], total: 5, band: "miss" },
    },
    plan: state.plan,
    direction: { kind: "pressure_trigger", pressureId: "pressure:2" },
    moveText: "COMPLICATION_TEXT",
    carriedEvents: [
      {
        kind: "move_offscreen",
        pressureId: "pressure:1",
        text: "OFFSCREEN_TEXT",
        storyPoint: 9,
        ref: "move:9:pressure:1",
      },
    ],
  };
  const expectedCuts = [
    "narrator:scenery",
    "narrator:inactive_npc_stub",
    "narrator:inactive_npc_omit",
    "narrator:npc_drop_plans",
    "narrator:npc_drop_summary",
    "narrator:plan_sides_floor",
    "narrator:plan_main_floor",
    "narrator:pressure_minimal",
    "narrator:omit_scene_fact",
    "narrator:turn_to_recap",
    "narrator:drop_recap",
    "narrator:drop_recap",
    "narrator:drop_recap",
    "narrator:quest_drop_stakes",
    "narrator:quest_objectives_120",
    "narrator:quest_omit_offered",
    "narrator:quest_omit_untied",
    "narrator:absent_npc_compact",
    "narrator:absent_npc_omit",
    "narrator:omit_lasting_fact",
    "narrator:omit_lasting_fact",
    ...Array.from({ length: NARRATOR_RECAP_FLOOR }, () => "narrator:drop_recap"),
    "narrator:turn_prose_cap",
    "narrator:turn_prose_cap",
  ];
  const impossible = fitNarratorMessages(input, 1);
  assert.equal(impossible.ok, false);
  assert.equal(impossible.code, "prompt_capacity");
  assert.deepEqual(impossible.cuts, expectedCuts);
  const tight = fitNarratorMessages(input, impossible.tokens);
  assert.equal(tight.ok, true, JSON.stringify(tight));
  assert.deepEqual(tight.cuts, expectedCuts);
  assert.equal(tight.tokens, impossible.tokens);
  const text = tight.messages.map((message) => message.content).join("\n");
  assert.equal(tight.messages[0].content, NARRATOR_SYSTEM_TEMPLATE);
  for (const core of [
    "Title: Flooded City",
    "PREMISE ",
    "TONE_TEXT",
    "WRITING_DIRECTIONS_TEXT",
    "Player: Mira",
    "PLAYER_DESCRIPTION ",
    "BOUNDARIES_TEXT",
    "Scene: River dock. Present: the player, The ferryman. Now: day 2, evening.",
    "Carrying (complete list):",
    "ROLE_PRESENT",
    "LOOK_PRESENT",
    "SPEECH_PRESENT",
    "HOOK_TEXT",
    "- thread:1: Thread thread:1 title",
    "- thread:2: Thread thread:2 title",
    "Pressure pressure:1 (active, progress 1/4): wants Goal pressure:1",
    "Pressure pressure:2 (triggered, progress 4/4): wants Goal pressure:2; established consequence TRIGGERED_CONSEQUENCE",
    "Tied active (active): ",
    "O".repeat(120),
    "NEWEST_ACTION",
    "NEWEST_PROSE",
    NARRATOR_SECOND_PERSON_RULE,
    "RESULT (established): Miss: MISS_TEXT",
    "Hidden Miss effect: the clock for pressure Pressure pressure:1 moves to 2/4.",
    "Optional complication (use it only if the scene has room): COMPLICATION_TEXT",
    "Established offscreen event: This happened offscreen and is established: OFFSCREEN_TEXT.",
    "DIRECTION (pressure pressure:2 — Pressure pressure:2): TRIGGERED_CONSEQUENCE.",
  ]) {
    assert.ok(text.includes(core), `core survives: ${core}`);
  }
  for (const cut of [
    "OPENING_SCENERY_HEADER",
    "DUSK_ON_BREAKWATER",
    "WANT_PRESENT",
    "NEXT_PRESENT",
    "SUMMARY_PRESENT",
    "Old sailor",
    "Gone merchant",
    "Thread thread:1 secret",
    "Thread thread:1 contact",
    "Thread thread:1 turn",
    "Thread thread:1 conclusion",
    "lead: Thread thread:1 lead",
    "Thread thread:1 lead |",
    "Thread thread:2 lead",
    "SIGN_pressure:1",
    "SCENE_FACT_ONE",
    "LASTING_FACT",
    "STAKES_TIED",
    "Untied active",
    "Offered soon",
    "Closed quest",
    "Earlier story recaps:",
    "RECAP_ONE.",
    "T".repeat(4000),
    "U".repeat(4000),
    "…",
  ]) {
    if (cut === "…") continue;
    assert.equal(text.includes(cut), false, `cut removed: ${cut}`);
  }
  assert.ok(text.includes(`${"T".repeat(3999)}…`), "older protected turn capped with marker");
  assert.ok(text.includes(`${"U".repeat(3999)}…`), "older protected turn capped with marker");

  // Opening core keeps the opening location block and plan.opening.
  const openingInput = {
    campaign: input.campaign,
    snapshot: createEmptyWorldSnapshot({ rngKey: SEED, storyPoint: 1, rulesVersion: SAVE_VERSION }),
    opening: true,
    recentTurns: [],
    plan: state.plan,
  };
  const openingImpossible = fitNarratorMessages(openingInput, 1);
  assert.equal(openingImpossible.ok, false);
  const openingTight = fitNarratorMessages(openingInput, openingImpossible.tokens);
  assert.equal(openingTight.ok, true, JSON.stringify(openingTight));
  const openingText = openingTight.messages.map((message) => message.content).join("\n");
  assert.ok(openingText.includes(`${OPENING_LOCATION_HEADING}\nDUSK_ON_BREAKWATER`));
  assert.ok(openingText.includes("Hook: HOOK_TEXT"));
  assert.ok(openingText.includes("- thread:1: Thread thread:1 title"));
  assert.equal(openingText.includes("lead: Thread thread:1 lead"), false);
  assert.ok(openingText.includes("- thread:2: Thread thread:2 title"));
  assert.ok(openingText.includes("- Length: 150 to 300 words."));
  assert.equal(openingText.split(NARRATOR_SECOND_PERSON_RULE).length - 1, 1);
  assert.equal(openingText.includes("Thread thread:1 secret"), false);
  assert.equal(openingText.includes("Thread thread:2 secret"), false);

  // Recap cap: newest 50 lines even with a huge budget, one recap_cap cut.
  const capInput = {
    campaign: input.campaign,
    snapshot: state,
    opening: false,
    recentTurns: [],
    olderRecaps: Array.from({ length: 60 }, (_, index) => ({
      storyPoint: index + 1,
      recap: `Cap recap ${index + 1}.`,
    })),
    action: { kind: "do", text: "Listen." },
  };
  const capFit = fitNarratorMessages(capInput, 1_000_000);
  assert.equal(capFit.ok, true);
  assert.deepEqual(capFit.cuts, ["narrator:recap_cap"]);
  const recapMessage = capFit.messages.find((message) => message.content.startsWith("Earlier story recaps:"));
  assert.ok(recapMessage);
  const recapLines = recapMessage.content.split("\n").slice(1);
  assert.equal(recapLines.length, NARRATOR_RECAP_MAX);
  assert.equal(recapLines[0], "- 11: Cap recap 11.");
  assert.equal(recapLines.at(-1), "- 60: Cap recap 60.");
});

test("side fit keeps full setup fields, puts style text first, and protects Records facts", () => {
  const campaignDoc = campaign({
    premise: `PREMISE ${"P".repeat(2500)}`,
    tone: "TONE_TEXT",
    writingDirections: "WRITING_DIRECTIONS_TEXT",
    playerDescription: `PLAYER_DESCRIPTION ${"D".repeat(1800)}`,
    contentBoundaries: "BOUNDARIES_TEXT",
  });
  const state = narratorCoreFixture();
  const decisionInput = {
    kind: "decision",
    campaign: campaignDoc,
    snapshot: state,
    recentTurns: [
      { storyPoint: 11, prose: "OLDER_PROSE" },
      { storyPoint: 12, prose: "NEWER_PROSE" },
    ],
    action: { kind: "say", text: "DECISION_ACTION" },
  };
  const recordsInput = {
    kind: "records",
    campaign: campaignDoc,
    snapshot: state,
    opening: false,
    prose: "RECORDS_PROSE",
    action: { kind: "do", text: "RECORDS_ACTION" },
    roll: {
      offer: {
        count: 1,
        sides: 20,
        successAt: 11,
        baseTier: "risky",
        edge: null,
        stake: "RECORDS_STAKE",
        onMiss: "MISS",
      },
      result: { dice: [5], total: 5, band: "miss" },
    },
    moveText: "RECORDS_COMPLICATION",
  };
  for (const [name, input] of [
    ["decision", decisionInput],
    ["records", recordsInput],
  ]) {
    const initialTokens = estimatePromptTokens(
      name === "decision" ? buildDecisionMessages(input) : buildRecordsMessages(input),
    );
    const firstFit = fitSideMessages(input, { maxTokens: initialTokens - 1 });
    assert.equal(firstFit.ok, true, name);
    assert.equal(firstFit.cuts[0], "side:omit_style_text", name);
    const firstText = firstFit.messages.map((message) => message.content).join("\n");
    assert.equal(firstText.includes("WRITING_DIRECTIONS_TEXT"), false, name);
    assert.equal(firstText.includes("TONE_TEXT"), false, name);
    assert.ok(firstText.includes(`Premise: PREMISE ${"P".repeat(2500)}`), `${name} premise first fit`);
    assert.ok(
      firstText.includes(`Player description: PLAYER_DESCRIPTION ${"D".repeat(1800)}`),
      `${name} description first fit`,
    );
    const impossible = fitSideMessages(input, { maxTokens: 1 });
    assert.equal(impossible.ok, false, name);
    assert.deepEqual(
      impossible.cuts.filter((cut) =>
        [
          "side:omit_writing_directions",
          "side:cut_setup_1000",
          "side:cut_setup_300",
          "side:omit_setup_fields",
        ].includes(cut),
      ),
      [],
      `${name} never uses setup cuts`,
    );
    const tight = fitSideMessages(input, { maxTokens: impossible.tokens });
    assert.equal(tight.ok, true, name);
    const tightText = tight.messages.map((message) => message.content).join("\n");
    for (const kept of [
      "Title: Flooded City",
      `Premise: PREMISE ${"P".repeat(2500)}`,
      "Player: Mira",
      `Player description: PLAYER_DESCRIPTION ${"D".repeat(1800)}`,
      "Content ratings / boundaries: BOUNDARIES_TEXT",
      "Scene: River dock; Present: player, npc:1; Now: day 2, evening.",
      "Carrying (complete list):",
    ]) {
      assert.ok(tightText.includes(kept), `${name} keeps ${kept.slice(0, 30)}`);
    }
    if (name === "decision") {
      assert.ok(tightText.includes("PLAYER ACTION (Say): DECISION_ACTION"));
    } else {
      for (const kept of [
        "RECORDS_PROSE",
        "Player action (Do): RECORDS_ACTION",
        "Resolved check: Miss: MISS. Stake: RECORDS_STAKE",
        "Optional complication: RECORDS_COMPLICATION",
      ]) {
        assert.ok(tightText.includes(kept), `records keeps ${kept.slice(0, 30)}`);
      }
    }
  }
});

test("sentence-end cuts skip initials and abbreviations and word cuts handle edge cases", () => {
  const text = "Mr. Vale met Dr. Orr at St. Ives. Then they left.";
  assert.equal(cutModelTextAtSentenceEnd(text, text.length - 1), "Mr. Vale met Dr. Orr at St. Ives.");
  assert.equal(cutModelTextAtSentenceEnd("J. Arden left. Next.", 4), null);
  assert.equal(firstModelTextSentenceEnd("J. Arden left. Next."), "J. Arden left.".length);
  assert.equal(cutModelTextAtWordBoundary("x".repeat(100), 50), null);
  assert.equal(cutModelTextAtWordBoundary("hello world, again", 12), "hello world");
  assert.equal(
    cutModelTextAtWordBoundary("hello world. again", 12, { keepSentencePunctuation: true }),
    "hello world.",
  );
  assert.equal(cutModelTextAtWordBoundary('She said "hello" again', 17), 'She said "hello"');
  assert.equal(cutModelTextAtWordBoundary("He said ( hello world", 12), "He said");
  assert.equal(cutModelTextAtWordBoundary("He waited (for the ferry", 20), "He waited");
  assert.equal(cutModelTextAtWordBoundary('She said " keep the lantern', 14), "She said");
  assert.equal(
    cutModelTextAtWordBoundary("\u201cI will never set foot in the Salt Row again", 24),
    "\u201cI will never set foot",
    "a dangling opener at the start keeps the untrimmed word cut",
  );
  assert.equal(
    cutModelTextAtWordBoundary("word word word word", 8),
    "word",
    "without a floor the cut stays at or under the limit",
  );
  assert.equal(
    cutModelTextAtWordBoundary("word word word word", 8, { minCodePoints: 5 }),
    "word word",
    "a floor moves the cut forward to the first word boundary at or above it",
  );
  assert.equal(cutModelTextAtWordBoundary("abcdefghij", 8, { minCodePoints: 5 }), null);
  assert.equal(truncateModelText("He waited (for the ferry", 15), "He waited\u2026");
  assert.equal(truncateModelText("\u201cquoted words here and more", 12), "\u201cquoted\u2026");
  assert.equal(trimAndTruncateModelText("  He waited (for the ferry  ", 15), "He waited\u2026");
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
  assert.equal(recapFromProse("Mr. Vale is dead. The bell rings\u2026"), "Mr. Vale is dead.");
  assert.equal(recapFromProse("Capt. Orr left. Then silence."), "Capt. Orr left.");
  assert.equal(recapFromProse("J. Arden left. Next."), "J. Arden left.");
  assert.equal(recapFromProse("x".repeat(400)).length, 300);
  assert.equal(recapFromProse(`${"word ".repeat(80)}tail`), `${"word ".repeat(60)}`.trimEnd());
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

test("JSON extraction tolerates exactly one extra trailing closer", () => {
  const recordsShape =
    '{"recap":"R","usedComplication":false,"scene":{"location":"L","present":["player"]},"npcs":[],"quests":[],"facts":[],"pressures":[],"suggestions":[]}';
  const expected = JSON.parse(recordsShape);

  // One extra closer parses to the same value.
  const tolerated = extractJsonObject(recordsShape + "}");
  assert.equal(tolerated.ok, true);
  assert.deepEqual(tolerated.ok ? tolerated.value : null, expected);

  // Two extra closers, a trailing bracket, an object after the root closed,
  // and missing nested closers still fail, each with bounded parser feedback.
  const expectNotJson = (raw) => {
    const result = extractJsonObject(raw);
    assert.equal(result.ok, false);
    assert.equal(result.ok ? "" : result.code, "not_json");
    assert.equal(typeof (result.ok ? undefined : result.detail), "string");
    assert.ok(!result.ok && result.detail.length <= 200);
  };
  expectNotJson(recordsShape + "}}");
  expectNotJson(recordsShape + "]");
  expectNotJson(recordsShape + '{"idea":{"text":"x"}}');
  expectNotJson('{"recap":"R","npcs":[{"id":"npc:1","operation":"update","summary":"S"}');
  expectNotJson("not json");

  // Ordinary valid JSON, fenced JSON, non-JSON, arrays, and capacity keep their results.
  assert.deepEqual(extractJsonObject(recordsShape), { ok: true, value: expected });
  assert.equal(extractJsonObject("```json\n" + recordsShape + "\n```").ok, true);
  assert.deepEqual(extractJsonObject("[1,2]"), { ok: false, code: "not_object" });
  assert.equal(classifyCompletion("{}", "length").kind, "capacity");
  assert.equal(classifyCompletion(recordsShape + "}", "stop").kind, "ok");
});

test("JSON extraction fixes only a missing closing quote on known boolean keys", () => {
  for (const [key, value] of [
    ["usedComplication", "false"],
    ["usedComplication", "true"],
    ["newScene", "true"],
    ["knownToPlayer", "false"],
  ]) {
    const malformed = `{"recap":"R","${key}:${value},"scene":{"location":"L"}}`;
    const result = extractJsonObject(malformed);
    assert.equal(result.ok, true, malformed);
    assert.deepEqual(result.ok ? result.value : null, {
      recap: "R",
      [key]: value === "true",
      scene: { location: "L" },
    });
  }

  // Well-formed text that merely contains the token inside a string is untouched.
  const literal = '{"recap":"Said \\"usedComplication:false out loud","usedComplication":false}';
  assert.equal(extractJsonObject(literal).ok, true);

  // Unknown keys, string values after the colon, and missing braces never get the quote fix.
  for (const malformed of [
    '{"recap:false,"usedComplication":false}',
    '{"sayCovered:false,"usedComplication":false}',
    '{"usedComplication:maybe,"scene":{}}',
  ]) {
    const result = extractJsonObject(malformed);
    assert.equal(result.ok, false, malformed);
    assert.equal(result.code, "not_json");
  }

  // Extra closing brace inside an array (A75 slip) is not repaired before JSON.parse.
  const extraBrace = '{"facts":[{"op":"close","id":"fact:1"}}],"quests":[]}';
  const result = extractJsonObject(extraBrace);
  assert.equal(result.ok, false);
  assert.equal(result.code, "not_json");
  assert.match(result.detail ?? "", /Expected ',' or '\]' after array element/u);
  assert.match(result.detail ?? "", /position \d+/u);
});

test("save and backup versions are 16 only", () => {
  assert.equal(SAVE_VERSION, 16);
  assert.equal(BACKUP_FORMAT_VERSION, 16);
  assert.deepEqual([...BACKUP_FORMAT_VERSIONS], [16]);
});

test("Carrying line is closed, code-built, and kept by Narrator, Records, and decision fits", () => {
  const empty = createEmptyWorldSnapshot({ rngKey: SEED, storyPoint: 3, rulesVersion: SAVE_VERSION });
  const state = {
    ...empty,
    scene: { location: "River dock", presentIds: ["player"] },
    time: { day: 2, part: "evening" },
    facts: [
      {
        id: "fact:1",
        text: "Lily carries a lockpick roll",
        kind: "possession",
        status: "active",
        due: null,
        dueShownStoryPoint: null,
      },
      {
        id: "fact:2",
        text: "a dark cloak",
        kind: "possession",
        status: "active",
        due: null,
        dueShownStoryPoint: null,
      },
      {
        id: "fact:3",
        text: "a glass marble",
        kind: "possession",
        status: "closed",
        due: null,
        dueShownStoryPoint: null,
      },
      {
        id: "fact:4",
        text: "The ferryman watches.",
        kind: "scene",
        status: "active",
        due: null,
        dueShownStoryPoint: null,
      },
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
  for (const text of [narratorText, decisionText]) {
    assert.ok(text.includes(carryingLine(state)), "carrying line present");
    assert.equal(text.includes("fact:1"), false, "Narrator and Decision Carrying omit fact ids");
  }
  assert.ok(recordsText.includes(recordsCarryingLine(state)), "Records carrying line lists fact ids");
  assert.equal(
    recordsCarryingLine(state),
    "Carrying (complete list): [fact:1] Lily carries a lockpick roll; [fact:2] a dark cloak. Nothing else; anything not listed, including money, is not carried.",
  );
  for (const text of [narratorText, decisionText, recordsText]) {
    assert.ok(text.includes("Now: day 2, evening."), "time present");
    assert.equal((text.match(/Lily carries a lockpick roll/gu) ?? []).length, 1, "possession once");
    assert.equal((text.match(/fact:1/gu) ?? []).length <= 1, true, "fact id at most once");
    assert.equal(text.includes("a glass marble"), false, "closed possession left out");
    assert.equal(text.includes("fact:3"), false, "closed possession id left out");
    assert.ok(text.includes("The ferryman watches."), "other facts stay listed");
  }
  assert.equal((recordsText.match(/\[fact:1\]/gu) ?? []).length, 1, "Records active id once");
  assert.equal((recordsText.match(/\[fact:2\]/gu) ?? []).length, 1, "Records second active id once");
  const narratorInitial = estimatePromptTokens(buildNarratorMessages(narratorInput));
  const narratorFit = fitNarratorMessages(narratorInput, narratorInitial - 1);
  assert.equal(narratorFit.ok, true, JSON.stringify(narratorFit));
  const narratorFitted = narratorFit.messages.map((message) => message.content).join("\n");
  assert.ok(narratorFitted.includes(carryingLine(state)));
  assert.ok(narratorFitted.includes("Now: day 2, evening."));
  for (const [name, input, fit, expectedCarrying] of [
    [
      "decision",
      decisionInput,
      fitSideMessages(decisionInput, {
        maxTokens: estimatePromptTokens(buildDecisionMessages(decisionInput)) - 1,
      }),
      carryingLine(state),
    ],
    [
      "records",
      recordsInput,
      fitSideMessages(recordsInput, {
        maxTokens: estimatePromptTokens(buildRecordsMessages(recordsInput)) - 1,
      }),
      recordsCarryingLine(state),
    ],
  ]) {
    assert.equal(fit.ok, true, name);
    const fittedText = fit.messages.map((message) => message.content).join("\n");
    assert.ok(fittedText.includes(expectedCarrying), `${name} carrying`);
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

test("threadLeftBehindMessage cuts at a word boundary with an ellipsis, never mid-word", () => {
  // A short message passes through unchanged.
  assert.equal(
    threadLeftBehindMessage("The Side Road", "The road floods."),
    "Left behind: The Side Road: The road floods.",
  );
  assert.equal(threadLeftBehindMessage("The Side Road", null), "Left behind: The Side Road.");

  // A long outcome cuts at a word boundary within the 300-code-point notice cap,
  // ending with an ellipsis instead of a dangling mid-word fragment.
  const longOutcome =
    "With the auction exposed as Nessa's bait, Tomas's masked bounty loses its value as a threat and his rivalry becomes a separate game Lily can contest on the open water near the cochandlery docks during the festival night while the drums play on and the harbor watch walks its rounds along the crowded waterfront promoting contracts and signatures from being entered into the ledger before the ninth drum sounds across the whole of the old harbor district near the tide gates.";
  const message = threadLeftBehindMessage("The Masked Rival", longOutcome);
  assert.ok(message.length <= 300, `message fits the notice cap: ${message.length}`);
  assert.ok(message.endsWith("…"), `message ends with ellipsis: ${message}`);
  assert.ok(!message.includes("  "), "no double spaces from mid-word cut");
  // The cut text before the ellipsis ends at a word boundary (letter or punctuation).
  const beforeEllipsis = message.slice(0, -1);
  assert.match(beforeEllipsis, /[\p{L}\p{N}.,;:!?)\]"']$/u, "cuts at a word boundary");
});
