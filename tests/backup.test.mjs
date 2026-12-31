import test from "node:test";
import assert from "node:assert/strict";
import { SAVE_VERSION } from "../src/core/save-version.ts";
import {
  BACKUP_FORMAT,
  BACKUP_FORMAT_VERSION,
  buildBackupEnvelope,
  remapBackup,
  validateBackupEnvelope,
} from "../src/core/backup.ts";
import { campaignArtFilePath } from "../src/core/art.ts";
import { canonicalJson } from "../src/core/canonical.ts";
import { CHECK_TIER_TABLE, checkIdFor, rollCheck } from "../src/core/check.ts";
import { sha256 } from "./hash.mjs";
import { checkTierFields, openingOutcome, actOutcome, rollOutcome } from "./core-helpers.mjs";
import { progressNodeFromTurn } from "../src/core/progress.ts";
import { fitTurnDocumentToBudget } from "../src/core/budget.ts";
import { PITCH_HISTORY_LIMITS, RAW_OUTPUT_LIMITS } from "../src/core/limits.ts";
import { validateTurnDocument } from "../src/core/turn.ts";
import { createEmptyWorldSnapshot, storyEnded, validateWorldSnapshot } from "../src/core/world.ts";
import { selectTurnDirection } from "../src/core/arcs.ts";
import {
  copiedChapterReplanForTarget,
  copiedOpeningPlanForTarget,
  copiedOpeningPressureForTarget,
} from "../src/core/regenerate.ts";
import {
  committedPitchIssue,
  isNonEmptyPitch,
  validateOpeningPlanText,
  validatePitchForOpening,
  validatePitchPatchLock,
} from "../src/core/campaign.ts";

const NOW = "2026-12-15T00:00:00.000Z";
const SEED = "0123456789abcdef0123456789abcdef";
const CAMPAIGN_ID = "tavola:campaign:00000000-0000-4000-8000-000000000001";
const TURN_IDS = [
  "tavola:turn:00000000-0000-4000-8000-000000000001",
  "tavola:turn:00000000-0000-4000-8000-000000000002",
  "tavola:turn:00000000-0000-4000-8000-000000000003",
  "tavola:turn:00000000-0000-4000-8000-000000000004",
];
const RNG_OPEN = "aaaaaaaaaaaa1111bbbbbbbbbbbb2222";
const RNG_ACT = "cccccccccccc3333dddddddddddd4444";
const RNG_ROLL = "eeeeeeeeeeee5555ffffffffffff6666";
const hashTuple = (tuple) => sha256(canonicalJson(tuple));

function modelInfo() {
  return {
    modelName: "fixture",
    providerImplementation: "fixture",
    usage: { promptTokens: null, outputTokens: null, reasoningTokens: null },
    latencyMs: 0,
    finishReason: "stop",
    repairAttempted: false,
    repairSucceeded: false,
    promptCharacters: 0,
    promptTokenBudget: null,
    promptCuts: [],
    rawOutputs: [],
  };
}

function records(overrides = {}) {
  return {
    recap: "Rain falls.",
    usedComplication: false,
    scene: { location: "River dock", present: [] },
    npcs: [],
    quests: [],
    facts: [],
    pressures: [],
    suggestions: [],
    ...overrides,
  };
}

function campaignDoc() {
  return {
    schemaVersion: SAVE_VERSION,
    id: CAMPAIGN_ID,
    title: "Flooded City",
    premise: "A river city floods.",
    tone: "hopeful mystery",
    writingDirections: "",
    playerName: "Mira",
    playerDescription: "A ferry pilot.",
    contentBoundaries: "",
    recordsConnectionId: null,
    planConnectionId: null,
    speakerConnectionId: null,
    openingPlan: "Begin at the river dock.",
    storeRawModelOutput: true,
    traits: null,
    narratorConnectionId: null,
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
  };
}

function buildFixture() {
  const openingResult = openingOutcome({
    raw: records({
      scene: { location: "River dock", present: ["new:npc:0"] },
      npcs: [{ op: "create", ref: "new:npc:0", name: "Ferryman", knownToPlayer: true }],
    }),
    probeId: "req-open",
    rngKey: RNG_OPEN,
    parent: createEmptyWorldSnapshot({ rngKey: RNG_OPEN, storyPoint: 1, rulesVersion: SAVE_VERSION }),
    storyPoint: 1,
    rulesVersion: SAVE_VERSION,
    plan: {
      mode: "opening",
      draft: {
        hook: "Main hook",
        opening: "Opening scene",
        threads: [
          {
            title: "Main thread",
            objective: "Main objective",
            lead: "Main lead",
            secret: "Main secret",
            turn: "Main turn",
            conclusion: "Main conclusion",
          },
        ],
        pressures: [
          {
            name: "Lock Guild",
            goal: "Seal the river",
            sign: "Chains rattle",
            consequence: "The river is sealed.",
            moves: ["Close one gate.", "Close two gates.", "Close three gates.", "Close all gates."],
          },
        ],
      },
    },
  });
  assert.equal(openingResult.ok, true, JSON.stringify(openingResult));
  const openingRequest = {
    kind: "opening",
    parentRequestId: null,
    expectedHeadRequestId: null,
    regenerateTargetRequestId: null,
    action: null,
  };
  const model = modelInfo();
  const openingTurn = validateTurnDocument({
    schemaVersion: SAVE_VERSION,
    id: TURN_IDS[0],
    campaignId: CAMPAIGN_ID,
    parentId: null,
    kind: "opening",
    requestId: "req-open",
    requestHash: hashTuple(openingRequest),
    request: openingRequest,
    storyPoint: 1,
    rulesVersion: SAVE_VERSION,
    response: {
      prose: "Rain falls on the river city.",
      recap: openingResult.response.recap,
      suggestions: openingResult.response.suggestions,
    },
    roll: null,
    backOff: null,
    move: null,
    operations: openingResult.operations,
    notices: openingResult.notices,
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
    stateAfter: openingResult.snapshot,
    createdAt: NOW,
  });
  assert.equal(openingTurn.ok, true, JSON.stringify(openingTurn));

  const offer = checkTierFields("risky", {
    stake: "Force the gate",
    onMiss: "The guard sees you",
    pressureId: "pressure:1",
  });
  const actResult = actOutcome({
    raw: records({ recap: "You reach for the gate." }),
    probeId: "req-act",
    rngKey: RNG_ACT,
    parent: openingTurn.value.stateAfter,
    storyPoint: 2,
    rulesVersion: SAVE_VERSION,
    seed: SEED,
    sha256,
    decidedCheck: offer,
  });
  assert.equal(actResult.ok, true, JSON.stringify(actResult));
  const actRequest = {
    kind: "act",
    parentRequestId: "req-open",
    expectedHeadRequestId: "req-open",
    regenerateTargetRequestId: null,
    action: { kind: "do", text: "Force the gate." },
  };
  const actTurn = validateTurnDocument({
    schemaVersion: SAVE_VERSION,
    id: TURN_IDS[1],
    campaignId: CAMPAIGN_ID,
    parentId: TURN_IDS[0],
    kind: "act",
    requestId: "req-act",
    requestHash: hashTuple(actRequest),
    request: actRequest,
    storyPoint: 2,
    rulesVersion: SAVE_VERSION,
    response: {
      prose: "You reach for the gate.",
      recap: actResult.response.recap,
      suggestions: [],
      check: actResult.response.check,
    },
    roll: null,
    backOff: null,
    move: null,
    operations: actResult.operations,
    notices: actResult.notices,
    model,
    records: { status: "applied", model, failureCode: null },
    checkDecision: { status: "check", model, failureCode: null },
    planCall: null,
    push: null,
    direction: null,
    chapterEnd: null,
    chapterCard: null,
    chapterReplanCopy: null,
    timing: { requestedAt: NOW, startedAt: NOW, proseReadyAt: NOW },
    stateAfter: actResult.snapshot,
    createdAt: NOW,
  });
  assert.equal(actTurn.ok, true, JSON.stringify(actTurn));

  const pending = actTurn.value.stateAfter.pendingCheck;
  const rollResult = rollOutcome({
    raw: records({ recap: "The roll resolves." }),
    probeId: "req-roll",
    rngKey: RNG_ROLL,
    parent: actTurn.value.stateAfter,
    storyPoint: 3,
    rulesVersion: SAVE_VERSION,
    checkId: pending.id,
    seed: SEED,
    sha256,
  });
  assert.equal(rollResult.ok, true, JSON.stringify(rollResult));
  const rollRequest = {
    kind: "roll",
    parentRequestId: "req-act",
    expectedHeadRequestId: "req-act",
    regenerateTargetRequestId: null,
    checkId: pending.id,
  };
  const rollTurn = validateTurnDocument({
    schemaVersion: SAVE_VERSION,
    id: TURN_IDS[2],
    campaignId: CAMPAIGN_ID,
    parentId: TURN_IDS[1],
    kind: "roll",
    requestId: "req-roll",
    requestHash: hashTuple(rollRequest),
    request: rollRequest,
    storyPoint: 3,
    rulesVersion: SAVE_VERSION,
    response: {
      prose: "The roll resolves.",
      recap: rollResult.response.recap,
      suggestions: rollResult.response.suggestions,
      check: rollResult.response.check,
    },
    roll: rollResult.roll,
    backOff: null,
    move: rollResult.move,
    operations: rollResult.operations,
    notices: rollResult.notices,
    model,
    records: { status: "applied", model, failureCode: null },
    checkDecision: null,
    planCall: null,
    push: null,
    direction: null,
    chapterEnd: null,
    chapterCard: null,
    chapterReplanCopy: null,
    timing: { requestedAt: NOW, startedAt: NOW, proseReadyAt: NOW },
    stateAfter: rollResult.snapshot,
    createdAt: NOW,
  });
  assert.equal(rollTurn.ok, true, JSON.stringify(rollTurn));
  return { openingTurn: openingTurn.value, actTurn: actTurn.value, rollTurn: rollTurn.value };
}

function progressFor(turns) {
  return {
    schemaVersion: SAVE_VERSION,
    campaignId: CAMPAIGN_ID,
    headTurnId: turns.at(-1).id,
    nodes: turns.map((turn) => progressNodeFromTurn(turn)),
    inflight: null,
    interrupted: [],
    turnLost: null,
    turnAnnotations: [],
    lines: [],
    activeLineId: null,
  };
}

function backupFor(turns) {
  return buildBackupEnvelope({
    campaign: campaignDoc(),
    progress: progressFor(turns),
    turns,
    exportedAt: NOW,
  });
}

test(`backup format ${SAVE_VERSION} round-trips a valid story tree through validation and remap clears connections`, () => {
  const { openingTurn, actTurn, rollTurn } = buildFixture();
  const envelope = backupFor([openingTurn, actTurn, rollTurn]);
  assert.equal(envelope.format, BACKUP_FORMAT);
  assert.equal(envelope.formatVersion, BACKUP_FORMAT_VERSION);
  const validated = validateBackupEnvelope(envelope, { sha256 });
  assert.equal(validated.ok, true, JSON.stringify(validated));
  assert.equal(validated.value.turns.length, 3);
  const badConnection = structuredClone(envelope);
  badConnection.campaign.recordsConnectionId = "conn-records";
  assert.equal(validateBackupEnvelope(badConnection, { sha256 }).ok, false);
  const badPlanConnection = structuredClone(envelope);
  badPlanConnection.campaign.planConnectionId = "conn-planning";
  const badPlanResult = validateBackupEnvelope(badPlanConnection, { sha256 });
  assert.equal(badPlanResult.ok, false);
  assert.ok(
    badPlanResult.errors.some(
      (entry) => entry.path === "campaign.planConnectionId" && entry.code === "backup.connection_id",
    ),
    JSON.stringify(badPlanResult.errors),
  );
  const exportedPlanConnection = buildBackupEnvelope({
    campaign: { ...campaignDoc(), planConnectionId: "conn-planning" },
    progress: progressFor([openingTurn]),
    turns: [openingTurn],
    exportedAt: NOW,
  });
  assert.equal(exportedPlanConnection.campaign.planConnectionId, null);
  assert.equal(exportedPlanConnection.campaign.narratorConnectionId, null);
  assert.equal(exportedPlanConnection.campaign.recordsConnectionId, null);
  const withRawOutput = backupFor([
    structuredClone(openingTurn),
    (() => {
      const act = structuredClone(actTurn);
      act.model.rawOutputs = [{ attempt: "first", text: "RAW_BACKUP_OUTPUT", truncated: false }];
      return act;
    })(),
    structuredClone(rollTurn),
  ]);
  const rawValidated = validateBackupEnvelope(withRawOutput, { sha256 });
  assert.equal(rawValidated.ok, true, JSON.stringify(rawValidated));
  assert.equal(rawValidated.value.turns[1].model.rawOutputs[0].text, "RAW_BACKUP_OUTPUT");
  const dormantTurn = structuredClone(actTurn);
  dormantTurn.stateAfter.pressures[0].status = "dormant";
  dormantTurn.stateAfter.pressures[0].recordsDormantAct = 1;
  const dormantEnvelope = backupFor([openingTurn, dormantTurn]);
  const dormantValidated = validateBackupEnvelope(dormantEnvelope, { sha256 });
  assert.equal(dormantValidated.ok, true, JSON.stringify(dormantValidated.errors));
  let nextTurn = 0;
  const dormantRemapped = remapBackup(dormantValidated.value, {
    newCampaignId: "tavola:campaign:00000000-0000-4000-8000-000000000002",
    newTurnId: () => `tavola:turn:00000000-0000-4000-8000-${String(300 + (nextTurn += 1)).padStart(12, "0")}`,
    now: NOW,
  });
  assert.equal(dormantRemapped.turns[1].stateAfter.pressures[0].recordsDormantAct, 1);
});

test(`backup format ${SAVE_VERSION} includes and validates traits and refuses 3d6 turns and bad bands`, () => {
  const { openingTurn, actTurn, rollTurn } = buildFixture();
  const traits = { strengths: ["charm", "stealth", "trickery"], weakness: "brawling" };
  const envelope = backupFor([openingTurn, actTurn, rollTurn]);
  envelope.campaign.traits = traits;
  const validated = validateBackupEnvelope(envelope, { sha256 });
  assert.equal(validated.ok, true, JSON.stringify(validated.errors));
  assert.deepEqual(validated.value.campaign.traits, traits);
  let nextTurn = 0;
  const remapped = remapBackup(validated.value, {
    newCampaignId: "tavola:campaign:00000000-0000-4000-8000-000000000002",
    newTurnId: () => `tavola:turn:00000000-0000-4000-8000-${String(900 + (nextTurn += 1)).padStart(12, "0")}`,
    now: NOW,
  });
  assert.deepEqual(remapped.campaign.traits, traits);

  const invalidTraits = structuredClone(envelope);
  invalidTraits.campaign.traits = { strengths: ["charm", "charm"], weakness: null };
  const invalidResult = validateBackupEnvelope(invalidTraits, { sha256 });
  assert.equal(invalidResult.ok, false);
  assert.ok(
    invalidResult.errors.some((entry) => entry.code.startsWith("traits.")),
    JSON.stringify(invalidResult.errors),
  );

  const threeD6 = structuredClone(envelope);
  threeD6.turns[2].roll = {
    checkId: threeD6.turns[2].roll.checkId,
    dice: [1, 1, 1],
    total: 3,
    band: "miss",
  };
  const legacyResult = validateBackupEnvelope(threeD6, { sha256 });
  assert.equal(legacyResult.ok, false);
  assert.ok(
    legacyResult.errors.some((entry) => entry.path === "turns[2]" || entry.code === "roll.dice.count"),
    JSON.stringify(legacyResult.errors),
  );

  for (const [band, dice, total] of [
    ["critical_success", 20, 20],
    ["success", 14, 14],
    ["miss", 5, 5],
    ["critical_miss", 1, 1],
  ]) {
    const variant = structuredClone(actTurn);
    variant.stateAfter.pendingCheck.result = { dice: [dice], total, band };
    assert.equal(validateTurnDocument(variant).ok, true, band);
    const bandEnvelope = backupFor([openingTurn, variant]);
    const bandValidated = validateBackupEnvelope(bandEnvelope, { sha256 });
    assert.equal(bandValidated.ok, true, `${band}: ${JSON.stringify(bandValidated.errors)}`);
    assert.equal(bandValidated.value.turns[1].stateAfter.pendingCheck.result.band, band);
  }
  const wrongNatural = structuredClone(actTurn);
  wrongNatural.stateAfter.pendingCheck.result = { dice: [1], total: 1, band: "miss" };
  assert.equal(validateBackupEnvelope(backupFor([openingTurn, wrongNatural]), { sha256 }).ok, false);
});

test(`backup format ${SAVE_VERSION} carries pitch history and rejects entry and size bound violations`, () => {
  const { openingTurn } = buildFixture();
  const envelope = backupFor([openingTurn]);
  const entry = {
    at: NOW,
    notes: "Keep the tide.",
    pitch: "Start: A flooded quay.",
    model: {
      ...modelInfo(),
      promptTokenBudget: 7592,
      promptCuts: ["narrator:scenery×1"],
      rawOutputs: [{ attempt: "first", text: "RAW_PITCH_OUTPUT", truncated: false }],
    },
  };
  envelope.campaign.pitchHistory = [entry];
  const validated = validateBackupEnvelope(envelope, { sha256 });
  assert.equal(validated.ok, true, JSON.stringify(validated.errors));
  assert.deepEqual(validated.value.campaign.pitchHistory, [entry]);
  const longPitch = "p".repeat(2000);
  const longEnvelope = structuredClone(envelope);
  longEnvelope.campaign.openingPlan = longPitch;
  longEnvelope.campaign.pitchHistory = [{ ...entry, pitch: longPitch }];
  const longValidated = validateBackupEnvelope(longEnvelope, { sha256 });
  assert.equal(longValidated.ok, true, JSON.stringify(longValidated.errors));
  assert.equal(longValidated.value.campaign.openingPlan, longPitch);
  assert.deepEqual(longValidated.value.campaign.pitchHistory, [{ ...entry, pitch: longPitch }]);
  let nextTurn = 0;
  const remapped = remapBackup(validated.value, {
    newCampaignId: "tavola:campaign:00000000-0000-4000-8000-000000000002",
    newTurnId: () => `tavola:turn:00000000-0000-4000-8000-${String(400 + (nextTurn += 1)).padStart(12, "0")}`,
    now: NOW,
  });
  assert.deepEqual(remapped.campaign.pitchHistory, [entry]);

  const badEntry = structuredClone(envelope);
  badEntry.campaign.pitchHistory[0].notes = "n".repeat(2001);
  assert.equal(validateBackupEnvelope(badEntry, { sha256 }).ok, false);

  const over = structuredClone(envelope);
  over.campaign.pitchHistory = [];
  while (canonicalJson(over.campaign.pitchHistory).length <= PITCH_HISTORY_LIMITS.charactersMax) {
    over.campaign.pitchHistory.push({
      at: NOW,
      notes: "n".repeat(2000),
      pitch: "p".repeat(2000),
      model: {
        ...modelInfo(),
        rawOutputs: [
          { attempt: "first", text: "r".repeat(8000), truncated: true },
          { attempt: "repair", text: "s".repeat(8000), truncated: true },
        ],
      },
    });
  }
  const rejected = validateBackupEnvelope(over, { sha256 });
  assert.equal(rejected.ok, false);
  assert.ok(
    rejected.errors.some((issue) => issue.code === "pitchHistory.too_large"),
    JSON.stringify(rejected.errors),
  );
});

test("backup round-trips finale idle acts, closeHow, conclusion due, and aftermath direction", () => {
  const { openingTurn, actTurn } = buildFixture();
  const closingTurn = structuredClone(actTurn);
  delete closingTurn.response.check;
  closingTurn.checkDecision = { status: "none", model: modelInfo(), failureCode: null };
  closingTurn.stateAfter.pendingCheck = null;
  closingTurn.stateAfter.plan.mainVacant = true;
  closingTurn.stateAfter.plan.threads = [];
  closingTurn.stateAfter.plan.pendingChapterEnd = "thread:1";
  closingTurn.stateAfter.plan.closeHow = "You spared the heir.";
  closingTurn.stateAfter.plan.closingDirectionAct = 0;
  closingTurn.stateAfter.plan.finaleIdleActs = 4;
  closingTurn.stateAfter.plan.mainConclusionDue = true;
  closingTurn.operations.threads.closed = ["thread:1"];
  closingTurn.direction = { kind: "aftermath" };
  const envelope = backupFor([structuredClone(openingTurn), closingTurn]);
  const validated = validateBackupEnvelope(envelope, { sha256 });
  assert.equal(validated.ok, true, JSON.stringify(validated.errors));
  let nextTurn = 0;
  const remapped = remapBackup(validated.value, {
    newCampaignId: "tavola:campaign:00000000-0000-4000-8000-000000000002",
    newTurnId: () => `tavola:turn:00000000-0000-4000-8000-${String(200 + (nextTurn += 1)).padStart(12, "0")}`,
    now: NOW,
  });
  const imported = remapped.turns[1];
  assert.deepEqual(imported.direction, { kind: "aftermath" });
  assert.equal(imported.stateAfter.plan.finaleIdleActs, 4);
  assert.equal(imported.stateAfter.plan.closeHow, "You spared the heir.");
  assert.equal(imported.stateAfter.plan.pendingChapterEnd, "thread:1");
  assert.equal(imported.stateAfter.plan.mainConclusionDue, true);
  const invalid = structuredClone(envelope);
  invalid.turns[1].stateAfter.plan.finaleIdleActs = 5;
  assert.equal(validateBackupEnvelope(invalid, { sha256 }).ok, false);
  const badCloseHow = structuredClone(envelope);
  badCloseHow.turns[1].stateAfter.plan.pendingChapterEnd = null;
  assert.equal(validateBackupEnvelope(badCloseHow, { sha256 }).ok, false);
});

test("a stored 500-code-point check text passes Turn and backup validation and 501 fails", () => {
  const { openingTurn, actTurn } = buildFixture();
  const turn = structuredClone(actTurn);
  const stake = "S".repeat(500);
  const onMiss = "M".repeat(500);
  const onBackOff = "C".repeat(500);
  turn.response.check.stake = stake;
  turn.response.check.onMiss = onMiss;
  turn.response.check.onBackOff = onBackOff;
  turn.stateAfter.pendingCheck.offer.stake = stake;
  turn.stateAfter.pendingCheck.offer.onMiss = onMiss;
  turn.stateAfter.pendingCheck.offer.onBackOff = onBackOff;
  const validated = validateTurnDocument(turn, { parentSnapshot: openingTurn.stateAfter });
  assert.equal(validated.ok, true, JSON.stringify(validated.errors));
  const envelope = backupFor([structuredClone(openingTurn), validated.value]);
  const validatedBackup = validateBackupEnvelope(envelope, { sha256 });
  assert.equal(validatedBackup.ok, true, JSON.stringify(validatedBackup.errors));
  const tooLong = structuredClone(turn);
  tooLong.response.check.onMiss = "M".repeat(501);
  assert.equal(validateTurnDocument(tooLong, { parentSnapshot: openingTurn.stateAfter }).ok, false);
  const tooLongBackup = structuredClone(envelope);
  tooLongBackup.turns[1].response.check.stake = "S".repeat(501);
  tooLongBackup.turns[1].stateAfter.pendingCheck.offer.stake = "S".repeat(501);
  assert.equal(validateBackupEnvelope(tooLongBackup, { sha256 }).ok, false);
});

test("a stored 600-code-point story hook passes snapshot validation and a backup round trip", () => {
  const { openingTurn } = buildFixture();
  const opening = structuredClone(openingTurn);
  const hook = "H".repeat(600);
  opening.stateAfter.plan.hook = hook;
  assert.equal(validateWorldSnapshot(opening.stateAfter).ok, true);
  const validated = validateBackupEnvelope(backupFor([opening]), { sha256 });
  assert.equal(validated.ok, true, JSON.stringify(validated.errors));
  let nextTurn = 0;
  const remapped = remapBackup(validated.value, {
    newCampaignId: "tavola:campaign:00000000-0000-4000-8000-000000000002",
    newTurnId: () => `tavola:turn:00000000-0000-4000-8000-${String(800 + (nextTurn += 1)).padStart(12, "0")}`,
    now: NOW,
  });
  assert.equal(remapped.turns[0].stateAfter.plan.hook, hook);
  const tooLong = structuredClone(opening);
  tooLong.stateAfter.plan.hook = "H".repeat(601);
  assert.equal(validateWorldSnapshot(tooLong.stateAfter).ok, false);
  assert.equal(validateBackupEnvelope(backupFor([tooLong]), { sha256 }).ok, false);
});

test("a Chapter Replan hook rewrite of 400 to 600 code points validates and survives a backup round trip", () => {
  const { openingTurn, actTurn } = buildFixture();
  const rewrite = "H".repeat(500);
  const turn = structuredClone(actTurn);
  turn.stateAfter.plan.hook = rewrite;
  const copyPlan = structuredClone(turn.stateAfter.plan);
  turn.chapterReplanCopy = {
    mode: "replan",
    plan: copyPlan,
    nextThreadCounter: turn.stateAfter.counters.thread,
    closedIds: [],
    pressureCreate: null,
    pressureNotice: null,
    dropped: [],
  };
  turn.planCall = { status: "replanned", trigger: "chapter", model: modelInfo(), failureCode: null };
  const validated = validateTurnDocument(turn, { parentSnapshot: openingTurn.stateAfter });
  assert.equal(validated.ok, true, JSON.stringify(validated.errors));
  assert.equal(validated.value.stateAfter.plan.hook, rewrite);
  assert.equal(validated.value.chapterReplanCopy.plan.hook, rewrite);
  const envelope = backupFor([structuredClone(openingTurn), validated.value]);
  const validatedBackup = validateBackupEnvelope(envelope, { sha256 });
  assert.equal(validatedBackup.ok, true, JSON.stringify(validatedBackup.errors));
  let nextTurn = 0;
  const remapped = remapBackup(validatedBackup.value, {
    newCampaignId: "tavola:campaign:00000000-0000-4000-8000-000000000002",
    newTurnId: () => `tavola:turn:00000000-0000-4000-8000-${String(900 + (nextTurn += 1)).padStart(12, "0")}`,
    now: NOW,
  });
  assert.equal(remapped.turns[1].stateAfter.plan.hook, rewrite);
  assert.equal(remapped.turns[1].chapterReplanCopy.plan.hook, rewrite);
  const tooLong = structuredClone(turn);
  tooLong.stateAfter.plan.hook = "H".repeat(601);
  tooLong.chapterReplanCopy.plan.hook = "H".repeat(601);
  assert.equal(validateTurnDocument(tooLong, { parentSnapshot: openingTurn.stateAfter }).ok, false);
});

test("backup round-trips a due direction and refuses a not-due, closed, or already shown record", () => {
  const { openingTurn, actTurn } = buildFixture();
  const opening = structuredClone(openingTurn);
  opening.stateAfter.time = { day: 2, part: "morning" };
  opening.stateAfter.counters.fact = 1;
  opening.stateAfter.facts = [
    {
      id: "fact:1",
      text: "Bring the lantern.",
      kind: "promise",
      status: "active",
      due: { day: 2, part: "morning" },
      dueShownStoryPoint: null,
    },
  ];
  const act = structuredClone(actTurn);
  delete act.response.check;
  act.checkDecision = { status: "none", model: modelInfo(), failureCode: null };
  act.stateAfter.pendingCheck = null;
  act.stateAfter.time = { day: 2, part: "morning" };
  act.stateAfter.counters.fact = 1;
  act.stateAfter.facts = [{ ...opening.stateAfter.facts[0], dueShownStoryPoint: 2 }];
  act.direction = { kind: "due", recordKind: "fact", recordId: "fact:1" };

  const valid = validateBackupEnvelope(backupFor([opening, act]), { sha256 });
  assert.equal(valid.ok, true, JSON.stringify(valid.errors));
  let nextTurn = 0;
  const remapped = remapBackup(valid.value, {
    newCampaignId: "tavola:campaign:00000000-0000-4000-8000-000000000002",
    newTurnId: () => `tavola:turn:00000000-0000-4000-8000-${String(700 + (nextTurn += 1)).padStart(12, "0")}`,
    now: NOW,
  });
  assert.deepEqual(remapped.turns[1].direction, {
    kind: "due",
    recordKind: "fact",
    recordId: "fact:1",
  });
  assert.deepEqual(remapped.turns[1].stateAfter.facts[0].due, { day: 2, part: "morning" });
  assert.equal(remapped.turns[1].stateAfter.facts[0].dueShownStoryPoint, 2);

  const notDue = structuredClone(opening);
  notDue.stateAfter.time = { day: 1, part: "morning" };
  const notDueResult = validateBackupEnvelope(backupFor([notDue, act]), { sha256 });
  assert.equal(notDueResult.ok, false);
  assert.ok(
    notDueResult.errors.some((entry) => entry.code === "direction.record"),
    JSON.stringify(notDueResult.errors),
  );

  const closed = structuredClone(opening);
  closed.stateAfter.facts[0].status = "closed";
  const closedResult = validateBackupEnvelope(backupFor([closed, act]), { sha256 });
  assert.equal(closedResult.ok, false);
  assert.ok(
    closedResult.errors.some((entry) => entry.code === "direction.record"),
    JSON.stringify(closedResult.errors),
  );

  const shown = structuredClone(opening);
  shown.stateAfter.facts[0].dueShownStoryPoint = 1;
  const shownResult = validateBackupEnvelope(backupFor([shown, act]), { sha256 });
  assert.equal(shownResult.ok, false);
  assert.ok(
    shownResult.errors.some((entry) => entry.code === "direction.record"),
    JSON.stringify(shownResult.errors),
  );
});

test("backup round-trips a side close while the main is vacant with a pending chapter end", () => {
  const { openingTurn } = buildFixture();
  const openingSnapshot = structuredClone(openingTurn.stateAfter);
  const mainThread = openingSnapshot.plan.threads[0];
  mainThread.stage = "finale";
  mainThread.stageAct = 0;
  mainThread.conclusionDeliveredAct = 0;
  openingSnapshot.plan.threads = [
    mainThread,
    {
      ...structuredClone(mainThread),
      id: "thread:2",
      title: "Side thread",
      objective: "Side objective",
      lead: "Side lead",
      secret: "Side secret",
      turn: "Side turn",
      conclusion: "Side conclusion",
    },
  ];
  openingSnapshot.counters.thread = 2;
  openingTurn.stateAfter = openingSnapshot;

  const mainClose = actOutcome({
    raw: records({
      recap: "You settle the main matter.",
      closedThreads: ["thread:1"],
      quests: [
        {
          op: "create",
          ref: "new:quest:0",
          title: "Side work",
          kind: "side",
          status: "active",
          objective: "Finish the side work.",
          threadId: "thread:2",
        },
      ],
    }),
    probeId: "req-main-close",
    rngKey: RNG_ACT,
    parent: openingSnapshot,
    storyPoint: 2,
    rulesVersion: SAVE_VERSION,
    seed: SEED,
    sha256,
  });
  assert.equal(mainClose.ok, true, JSON.stringify(mainClose));
  assert.equal(mainClose.snapshot.plan.mainVacant, true);
  assert.equal(mainClose.snapshot.plan.pendingChapterEnd, "thread:1");
  assert.deepEqual(
    mainClose.snapshot.plan.threads.map((entry) => entry.id),
    ["thread:2"],
  );
  assert.equal(mainClose.snapshot.quests[0].threadId, "thread:2");

  const sideClose = actOutcome({
    raw: records({
      recap: "The side work ends.",
      quests: [{ op: "update", id: "quest:1", changes: { status: "failed" } }],
    }),
    probeId: "req-side-close",
    rngKey: RNG_ACT,
    parent: mainClose.snapshot,
    storyPoint: 3,
    rulesVersion: SAVE_VERSION,
    seed: SEED,
    sha256,
  });
  assert.equal(sideClose.ok, true, JSON.stringify(sideClose));
  assert.equal(sideClose.snapshot.plan.mainVacant, true);
  assert.equal(sideClose.snapshot.plan.pendingChapterEnd, "thread:1");
  assert.deepEqual(sideClose.snapshot.plan.threads, []);
  assert.deepEqual(sideClose.operations.threads.closed, ["thread:2"]);
  assert.equal(sideClose.chapterEnd, null);

  const model = modelInfo();
  const makeActTurn = (input) => {
    const request = {
      kind: "act",
      parentRequestId: input.parentRequestId,
      expectedHeadRequestId: input.parentRequestId,
      regenerateTargetRequestId: null,
      action: input.action,
    };
    const turn = validateTurnDocument({
      schemaVersion: SAVE_VERSION,
      id: input.id,
      campaignId: CAMPAIGN_ID,
      parentId: input.parentId,
      kind: "act",
      requestId: input.requestId,
      requestHash: hashTuple(request),
      request,
      storyPoint: input.storyPoint,
      rulesVersion: SAVE_VERSION,
      response: {
        prose: input.prose,
        recap: input.outcome.response.recap,
        suggestions: input.outcome.response.suggestions,
      },
      roll: null,
      backOff: null,
      move: null,
      operations: input.outcome.operations,
      notices: input.outcome.notices,
      model,
      records: { status: "applied", model, failureCode: null },
      checkDecision: { status: "none", model, failureCode: null },
      planCall: null,
      push: null,
      direction: null,
      chapterEnd: null,
      chapterCard: null,
      chapterReplanCopy: null,
      timing: { requestedAt: NOW, startedAt: NOW, proseReadyAt: NOW },
      stateAfter: input.outcome.snapshot,
      createdAt: NOW,
    });
    assert.equal(turn.ok, true, JSON.stringify(turn.errors));
    return turn.value;
  };
  const mainCloseTurn = makeActTurn({
    id: TURN_IDS[1],
    parentId: TURN_IDS[0],
    requestId: "req-main-close",
    parentRequestId: "req-open",
    storyPoint: 2,
    action: { kind: "do", text: "Settle the main matter." },
    prose: "You settle the main matter.",
    outcome: mainClose,
  });
  const sideCloseTurn = makeActTurn({
    id: TURN_IDS[2],
    parentId: TURN_IDS[1],
    requestId: "req-side-close",
    parentRequestId: "req-main-close",
    storyPoint: 3,
    action: { kind: "do", text: "Finish the side work." },
    prose: "The side work ends.",
    outcome: sideClose,
  });
  const envelope = backupFor([openingTurn, mainCloseTurn, sideCloseTurn]);
  const validated = validateBackupEnvelope(envelope, { sha256 });
  assert.equal(validated.ok, true, JSON.stringify(validated.errors));
  let nextTurn = 0;
  const remapped = remapBackup(validated.value, {
    newCampaignId: "tavola:campaign:00000000-0000-4000-8000-000000000002",
    newTurnId: () => `tavola:turn:00000000-0000-4000-8000-${String(600 + (nextTurn += 1)).padStart(12, "0")}`,
    now: NOW,
  });
  const imported = remapped.turns[2];
  assert.equal(imported.stateAfter.plan.mainVacant, true);
  assert.equal(imported.stateAfter.plan.pendingChapterEnd, "thread:1");
  assert.deepEqual(imported.operations.threads.closed, ["thread:2"]);
});

test("backup validates and remaps chapter save point skip turn ids", () => {
  const { openingTurn, actTurn } = buildFixture();
  const envelope = backupFor([openingTurn, actTurn]);
  envelope.campaign.chapterSavePointSkips = [actTurn.id];
  const validated = validateBackupEnvelope(envelope, { sha256 });
  assert.equal(validated.ok, true, JSON.stringify(validated));
  let nextTurn = 0;
  const remapped = remapBackup(validated.value, {
    newCampaignId: "tavola:campaign:00000000-0000-4000-8000-000000000002",
    newTurnId: () => `tavola:turn:00000000-0000-4000-8000-${String(100 + (nextTurn += 1)).padStart(12, "0")}`,
    now: NOW,
  });
  assert.deepEqual(remapped.campaign.chapterSavePointSkips, [remapped.turns[1].id]);
  const bad = backupFor([openingTurn, actTurn]);
  bad.campaign.chapterSavePointSkips = [TURN_IDS[3]];
  const rejected = validateBackupEnvelope(bad, { sha256 });
  assert.equal(rejected.ok, false);
  assert.ok(
    rejected.errors.some((entry) => entry.code === "backup.chapter_save_point_skip_turn"),
    JSON.stringify(rejected.errors),
  );
});

test("backup validation refuses older and newer formats without reading turns", () => {
  const { openingTurn } = buildFixture();
  const envelope = backupFor([openingTurn]);
  for (const formatVersion of [1, 2, 3, 4, SAVE_VERSION - 1, SAVE_VERSION + 1]) {
    const result = validateBackupEnvelope({ ...envelope, formatVersion }, { sha256 });
    assert.equal(result.ok, false);
    assert.ok(result.errors.some((entry) => entry.path === "formatVersion"));
  }
});

test("Turn invariants reject wrong checkDecision, records, model, and response combinations in Turns and backups", () => {
  const { openingTurn, actTurn, rollTurn } = buildFixture();
  const cases = [
    {
      name: "fresh act checkDecision check without offer",
      base: actTurn,
      path: "checkDecision.status",
      code: "checkDecision.check_missing",
      mutate: (turn) => {
        delete turn.response.check;
        turn.stateAfter.pendingCheck = null;
      },
    },
    {
      name: "fresh act checkDecision copied",
      base: actTurn,
      path: "checkDecision.status",
      code: "checkDecision.copied",
      mutate: (turn) => {
        turn.checkDecision = { status: "copied", model: null, failureCode: null };
      },
    },
    {
      name: "opening carries checkDecision",
      base: openingTurn,
      path: "checkDecision",
      code: "checkDecision.unexpected",
      mutate: (turn) => {
        turn.checkDecision = { status: "none", model: modelInfo(), failureCode: null };
      },
    },
    {
      name: "non-act carries checkDecision",
      base: rollTurn,
      path: "checkDecision",
      code: "checkDecision.unexpected",
      mutate: (turn) => {
        turn.checkDecision = { status: "none", model: modelInfo(), failureCode: null };
      },
    },
    {
      name: "non-correction missing records",
      base: actTurn,
      path: "records",
      code: "records.required",
      mutate: (turn) => {
        turn.records = null;
      },
    },
    {
      name: "correction carries records",
      base: openingTurn,
      path: "records",
      code: "records.unexpected",
      mutate: (turn) => {
        turn.kind = "correction";
        turn.parentId = TURN_IDS[1];
        turn.request = {
          kind: "correction",
          parentRequestId: "req-open",
          expectedHeadRequestId: "req-open",
          regenerateTargetRequestId: null,
          edits: [{ kind: "npc", id: "npc:1", changes: { summary: "x" } }],
        };
      },
    },
    {
      name: "applied records with null model",
      base: actTurn,
      path: "records.model",
      code: "records.model",
      mutate: (turn) => {
        turn.records = { status: "applied", model: null, failureCode: null };
      },
    },
    {
      name: "failed records without failureCode",
      base: actTurn,
      path: "records.failureCode",
      code: "failureCode.required",
      mutate: (turn) => {
        turn.records = { status: "failed", model: null, failureCode: null };
      },
    },
    {
      name: "non-correction empty prose",
      base: actTurn,
      path: "response.prose",
      code: "prose.required",
      mutate: (turn) => {
        delete turn.response.check;
        turn.stateAfter.pendingCheck = null;
        turn.checkDecision = { status: "none", model: modelInfo(), failureCode: null };
        turn.response.prose = "";
      },
    },
    {
      name: "non-correction oversized prose",
      base: actTurn,
      path: "response.prose",
      code: "prose.too_long",
      mutate: (turn) => {
        turn.response.prose = "x".repeat(12001);
      },
    },
    {
      name: "offering act with suggestions",
      base: actTurn,
      path: "response.suggestions",
      code: "suggestions.check_offer",
      mutate: (turn) => {
        turn.response.suggestions = [{ kind: "say", text: "Wait." }];
      },
    },
    {
      name: "too many suggestions",
      base: rollTurn,
      path: "response.suggestions",
      code: "suggestions.count",
      mutate: (turn) => {
        turn.response.suggestions = Array.from({ length: 4 }, () => ({ kind: "do", text: "Wait." }));
      },
    },
    {
      name: "roll without response check",
      base: rollTurn,
      path: "response.check",
      code: "check.required",
      mutate: (turn) => {
        delete turn.response.check;
      },
    },
    {
      name: "back off carries a check",
      base: rollTurn,
      path: "response.check",
      code: "check.unexpected",
      mutate: (turn) => {
        turn.kind = "back_off";
        turn.roll = null;
        turn.backOff = { checkId: turn.request.checkId };
        turn.request = { ...turn.request, kind: "back_off" };
      },
    },
    {
      name: "correction has non-null model",
      base: rollTurn,
      path: "model",
      code: "model.invalid",
      mutate: (turn) => {
        turn.kind = "correction";
        turn.parentId = TURN_IDS[1];
        turn.roll = null;
        turn.response = { prose: "", recap: "R", suggestions: [] };
        turn.model = modelInfo();
        turn.records = null;
        turn.checkDecision = null;
        turn.planCall = null;
        turn.push = null;
        turn.timing = { requestedAt: NOW, startedAt: null, proseReadyAt: null };
        turn.request = {
          kind: "correction",
          parentRequestId: "req-act",
          expectedHeadRequestId: "req-act",
          regenerateTargetRequestId: null,
          edits: [{ kind: "npc", id: "npc:1", changes: { summary: "x" } }],
        };
      },
    },
    {
      name: "timing is not ISO",
      base: actTurn,
      path: "timing.requestedAt",
      code: "timing.requestedAt",
      mutate: (turn) => {
        turn.timing = { requestedAt: "not-a-date", startedAt: NOW, proseReadyAt: NOW };
      },
    },
    {
      name: "raw output attempt is invalid",
      base: actTurn,
      path: "model.rawOutputs[0].attempt",
      code: "rawOutput.attempt",
      mutate: (turn) => {
        turn.model.rawOutputs = [{ attempt: "other", text: "Raw.", truncated: false }];
      },
    },
    {
      name: "raw output exceeds the cap",
      base: actTurn,
      path: "model.rawOutputs[0].text",
      code: "rawOutput.too_long",
      mutate: (turn) => {
        turn.model.rawOutputs = [
          { attempt: "first", text: "x".repeat(RAW_OUTPUT_LIMITS.maxCodePoints + 1), truncated: true },
        ];
      },
    },
  ];
  for (const entry of cases) {
    const mutated = structuredClone(entry.base);
    entry.mutate(mutated);
    const turnResult = validateTurnDocument(mutated);
    assert.equal(turnResult.ok, false, entry.name);
    assert.ok(
      turnResult.errors.some((issue) => issue.path === entry.path && issue.code === entry.code),
      `${entry.name}: turn ${JSON.stringify(turnResult.errors)}`,
    );
    const turns = [
      entry.base.id === TURN_IDS[0] ? mutated : openingTurn,
      entry.base.id === TURN_IDS[1] ? mutated : actTurn,
      entry.base.id === TURN_IDS[2] ? mutated : rollTurn,
    ];
    const index = turns.findIndex((turn) => turn.id === entry.base.id);
    const envelope = backupFor(turns);
    const backupResult = validateBackupEnvelope(envelope, { sha256 });
    assert.equal(backupResult.ok, false, `${entry.name}: backup`);
    assert.ok(
      backupResult.errors.some((issue) => issue.path === `turns[${index}]` && issue.code === entry.code),
      `${entry.name}: backup ${JSON.stringify(backupResult.errors)}`,
    );
  }
});

test("Turn validation rejects pressure creation on a regenerated act without a chapter Replan copy", () => {
  const { actTurn } = buildFixture();
  const act = structuredClone(actTurn);
  act.request.regenerateTargetRequestId = "req-open";
  act.requestHash = hashTuple(act.request);
  act.checkDecision = { status: "copied", model: null, failureCode: null };
  const pressure = {
    id: "pressure:2",
    name: "Next pressure",
    goal: "Close the harbor.",
    sign: "Bells ring.",
    consequence: "The harbor closes.",
    status: "active",
    clock: { segments: 4, filled: 0 },
    cadence: 4,
    lastMoveStoryPoint: 2,
    nudgedStoryPoint: null,
    moves: ["One.", "Two.", "Three.", "Four."],
    triggerShown: false,
    recordsDormantAct: null,
  };
  act.stateAfter.counters.pressure = 2;
  act.stateAfter.pressures.push(pressure);
  act.operations.pressures.push({
    op: "create",
    id: pressure.id,
    name: pressure.name,
    goal: pressure.goal,
    sign: pressure.sign,
    consequence: pressure.consequence,
    moves: [...pressure.moves],
    status: pressure.status,
    clock: { ...pressure.clock },
    cadence: pressure.cadence,
    lastMoveStoryPoint: pressure.lastMoveStoryPoint,
    nudgedStoryPoint: pressure.nudgedStoryPoint,
  });
  const rejected = validateTurnDocument(act);
  assert.equal(rejected.ok, false);
  assert.ok(
    rejected.errors.some(
      (entry) => entry.path === "operations.pressures" && entry.code === "pressure.opening_only",
    ),
    JSON.stringify(rejected.errors),
  );
});

test(`format ${SAVE_VERSION} round-trips a closed thread with historical operations while terminal quest links are cleared`, () => {
  const { openingTurn, actTurn } = buildFixture();
  const opening = structuredClone(openingTurn);
  const act = structuredClone(actTurn);
  opening.stateAfter.counters.quest = 1;
  opening.stateAfter.quests = [
    {
      id: "quest:1",
      title: "Old terminal quest",
      kind: "side",
      status: "resolved",
      objective: "Done.",
      involvedIds: [],
      threadId: "thread:1",
      due: null,
      dueShownStoryPoint: null,
    },
  ];
  act.stateAfter.counters.quest = 1;
  act.stateAfter.quests = [
    {
      id: "quest:1",
      title: "Old terminal quest",
      kind: "side",
      status: "resolved",
      objective: "Done.",
      involvedIds: [],
      due: null,
      dueShownStoryPoint: null,
    },
  ];
  act.stateAfter.plan.threads = [];
  act.operations.quests.push({
    op: "update",
    id: "quest:1",
    changes: { threadId: null },
    origin: "thread_closed",
  });
  act.operations.threads.closed = ["thread:1"];
  const envelope = backupFor([opening, act]);
  const validated = validateBackupEnvelope(envelope, { sha256 });
  assert.equal(validated.ok, true, JSON.stringify(validated));
  assert.equal(validated.value.turns[1].stateAfter.plan.threads.length, 0);
});

test("backup round-trips the automatic quest abandonment operation and GM-only thread_closed notice", () => {
  const { openingTurn, actTurn } = buildFixture();
  const opening = structuredClone(openingTurn);
  const act = structuredClone(actTurn);

  // The opening has an active quest linked to the main thread.
  opening.stateAfter.counters.quest = 1;
  opening.stateAfter.quests = [
    {
      id: "quest:1",
      title: "Open quest",
      kind: "side",
      status: "active",
      objective: "Try.",
      involvedIds: [],
      threadId: "thread:1",
      due: null,
      dueShownStoryPoint: null,
    },
  ];

  // The act closes the thread. The reducer unlinks the linked quest with a
  // thread_closed origin operation and notice, then automatically abandons
  // the still-open quest with a status operation and a second thread_closed
  // notice. Both notices are GM-only internal codes.
  act.stateAfter.counters.quest = 1;
  act.stateAfter.quests = [
    {
      id: "quest:1",
      title: "Open quest",
      kind: "side",
      status: "abandoned",
      objective: "Try.",
      involvedIds: [],
      due: null,
      dueShownStoryPoint: null,
    },
  ];
  act.stateAfter.plan.threads = [];
  act.operations.quests.push(
    {
      op: "update",
      id: "quest:1",
      changes: { threadId: null },
      origin: "thread_closed",
    },
    {
      op: "update",
      id: "quest:1",
      changes: { status: "abandoned" },
    },
  );
  act.operations.threads.closed = ["thread:1"];
  act.notices.push(
    {
      code: "thread_closed",
      path: "quests.quest:1",
      message: "A quest link to a closed thread was removed.",
    },
    {
      code: "thread_closed",
      path: "quests.quest:1",
      message: "A quest linked to a closed thread was left unfinished.",
    },
  );

  // Turn validation accepts the automatic abandonment operation and notices.
  const turnValidated = validateTurnDocument(act, { parentSnapshot: opening.stateAfter });
  assert.equal(turnValidated.ok, true, JSON.stringify(turnValidated.errors));

  // Backup round-trip preserves the abandonment operations and the notices.
  const envelope = backupFor([opening, act]);
  const validated = validateBackupEnvelope(envelope, { sha256 });
  assert.equal(validated.ok, true, JSON.stringify(validated));
  const roundTripped = validated.value.turns[1];
  assert.equal(roundTripped.stateAfter.quests[0].status, "abandoned");
  assert.equal(roundTripped.stateAfter.quests[0].threadId, undefined);
  const unlinkOps = roundTripped.operations.quests.filter(
    (entry) => entry.op === "update" && entry.origin === "thread_closed",
  );
  assert.equal(unlinkOps.length, 1);
  assert.equal(unlinkOps[0].changes.threadId, null);
  const abandonOps = roundTripped.operations.quests.filter(
    (entry) => entry.op === "update" && entry.changes?.status === "abandoned",
  );
  assert.equal(abandonOps.length, 1);
  const threadClosedNotices = roundTripped.notices.filter(
    (notice) => notice.code === "thread_closed" && notice.path === "quests.quest:1",
  );
  assert.equal(threadClosedNotices.length, 2);
  assert.ok(
    threadClosedNotices.some(
      (notice) => notice.message === "A quest linked to a closed thread was left unfinished.",
    ),
    "thread_closed abandonment notice survives the backup round-trip",
  );
});

test("backup validates historical thread operations against each Turn's own state, not the head", () => {
  const { openingTurn, actTurn, rollTurn } = buildFixture();
  const opening = structuredClone(openingTurn);
  const act = structuredClone(actTurn);
  const roll = structuredClone(rollTurn);
  act.operations.threads.advanced = ["thread:1"];
  roll.operations.threads.closed = ["thread:1"];
  roll.stateAfter.plan.threads = [];
  const envelope = backupFor([opening, act, roll]);
  const validated = validateBackupEnvelope(envelope, { sha256 });
  assert.equal(validated.ok, true, JSON.stringify(validated));
  assert.equal(validated.value.turns[2].stateAfter.plan.threads.length, 0);
  assert.deepEqual(validated.value.turns[1].operations.threads.advanced, ["thread:1"]);
});

test("backup rejects a closed id absent from the parent unless created this Turn", () => {
  const { openingTurn, actTurn } = buildFixture();
  const rejected = backupFor([structuredClone(openingTurn), structuredClone(actTurn)]);
  rejected.turns[1].operations.threads.closed = ["thread:2"];
  const result = validateBackupEnvelope(rejected, { sha256 });
  assert.equal(result.ok, false);
  assert.ok(
    result.errors.some(
      (entry) => entry.path === "turns[1].operations.threads.closed" && entry.code === "backup.thread_closed",
    ),
    JSON.stringify(result.errors),
  );

  const opening = structuredClone(openingTurn);
  const baseThread = opening.stateAfter.plan.threads[0];
  opening.stateAfter.counters.thread = 3;
  opening.stateAfter.plan.threads = [1, 2, 3].map((numeric) => ({
    ...baseThread,
    id: `thread:${numeric}`,
    title: `Thread ${numeric}`,
  }));
  const act = structuredClone(actTurn);
  act.stateAfter.counters.thread = 4;
  act.stateAfter.plan.threads = [1, 2, 3].map((numeric) => ({
    ...baseThread,
    id: `thread:${numeric}`,
    title: `Thread ${numeric}`,
  }));
  act.planCall = { status: "replanned", trigger: "cold", model: modelInfo(), failureCode: null };
  act.stateAfter.plan.lastReplanAttemptStoryPoint = null;
  act.operations.threads.closed = ["thread:4"];
  const accepted = validateBackupEnvelope(backupFor([opening, act]), { sha256 });
  assert.equal(accepted.ok, true, JSON.stringify(accepted));
});

test("backup rejects any snapshot quest including terminal quests linked to a removed thread", () => {
  const { openingTurn, actTurn } = buildFixture();
  const opening = structuredClone(openingTurn);
  opening.stateAfter.counters.quest = 1;
  opening.stateAfter.quests = [
    {
      id: "quest:1",
      title: "Old terminal quest",
      kind: "side",
      status: "resolved",
      objective: "Done.",
      involvedIds: [],
      threadId: "thread:1",
      due: null,
      dueShownStoryPoint: null,
    },
  ];
  const act = structuredClone(actTurn);
  act.stateAfter.counters.quest = 1;
  act.stateAfter.plan.threads = [];
  act.stateAfter.quests = [
    {
      id: "quest:1",
      title: "Old terminal quest",
      kind: "side",
      status: "resolved",
      objective: "Done.",
      involvedIds: [],
      due: null,
      dueShownStoryPoint: null,
    },
  ];
  act.operations.threads.closed = ["thread:1"];
  act.operations.quests.push({
    op: "update",
    id: "quest:1",
    changes: { threadId: null },
    origin: "thread_closed",
  });
  const envelope = backupFor([opening, structuredClone(act)]);
  const validated = validateBackupEnvelope(envelope, { sha256 });
  assert.equal(validated.ok, true, JSON.stringify(validated));
  const linkedAct = structuredClone(act);
  linkedAct.stateAfter.quests[0].threadId = "thread:1";
  const rejected = validateBackupEnvelope(backupFor([opening, linkedAct]), { sha256 });
  assert.equal(rejected.ok, false);
  assert.ok(
    rejected.errors.some((entry) => entry.path === "turns[1]" && entry.code === "quest.threadId.unknown"),
    JSON.stringify(rejected.errors),
  );
});

test("backup checks Replan planCall timestamps and push parent-live or new-Replan rules", () => {
  const { openingTurn, actTurn } = buildFixture();
  const envelopeWithAct = (mutate) => {
    const act = structuredClone(actTurn);
    mutate(act);
    return backupFor([structuredClone(openingTurn), act]);
  };
  const replannedBad = validateBackupEnvelope(
    envelopeWithAct((act) => {
      act.planCall = { status: "replanned", trigger: "cold", model: modelInfo(), failureCode: null };
      act.stateAfter.plan.lastReplanAttemptStoryPoint = 2;
    }),
    { sha256 },
  );
  assert.equal(replannedBad.ok, false);
  assert.ok(
    replannedBad.errors.some(
      (entry) =>
        entry.path === "turns[1].stateAfter.plan.lastReplanAttemptStoryPoint" &&
        entry.code === "backup.plan_failure",
    ),
    JSON.stringify(replannedBad.errors),
  );
  const replannedGood = validateBackupEnvelope(
    envelopeWithAct((act) => {
      act.planCall = { status: "replanned", trigger: "cold", model: modelInfo(), failureCode: null };
      act.stateAfter.plan.lastReplanAttemptStoryPoint = null;
    }),
    { sha256 },
  );
  assert.equal(replannedGood.ok, true, JSON.stringify(replannedGood));
  const failedBad = validateBackupEnvelope(
    envelopeWithAct((act) => {
      act.planCall = { status: "failed", trigger: "cold", model: null, failureCode: "format_invalid" };
      act.stateAfter.plan.lastReplanAttemptStoryPoint = null;
    }),
    { sha256 },
  );
  assert.equal(failedBad.ok, false);
  assert.ok(
    failedBad.errors.some(
      (entry) =>
        entry.path === "turns[1].stateAfter.plan.lastReplanAttemptStoryPoint" &&
        entry.code === "backup.plan_failure",
    ),
    JSON.stringify(failedBad.errors),
  );
  const failedGood = validateBackupEnvelope(
    envelopeWithAct((act) => {
      act.planCall = { status: "failed", trigger: "cold", model: null, failureCode: "format_invalid" };
      act.stateAfter.plan.lastReplanAttemptStoryPoint = act.storyPoint;
    }),
    { sha256 },
  );
  assert.equal(failedGood.ok, true, JSON.stringify(failedGood));

  const noCheckAct = (mutate) => {
    const act = structuredClone(actTurn);
    delete act.response.check;
    act.stateAfter.pendingCheck = null;
    act.checkDecision = { status: "none", model: modelInfo(), failureCode: null };
    mutate(act);
    return act;
  };
  const parentPush = backupFor([
    structuredClone(openingTurn),
    noCheckAct((act) => {
      act.push = { threadId: "thread:1" };
      act.direction = { kind: "push", threadId: "thread:1" };
    }),
  ]);
  const parentPushValidated = validateBackupEnvelope(parentPush, { sha256 });
  assert.equal(parentPushValidated.ok, true, JSON.stringify(parentPushValidated));

  const replanPush = backupFor([
    structuredClone(openingTurn),
    noCheckAct((act) => {
      const baseThread = act.stateAfter.plan.threads[0];
      act.stateAfter.counters.thread = 4;
      act.stateAfter.plan.threads = [baseThread, { ...baseThread, id: "thread:4", title: "Replanned" }];
      act.planCall = { status: "replanned", trigger: "cold", model: modelInfo(), failureCode: null };
      act.stateAfter.plan.lastReplanAttemptStoryPoint = null;
      act.push = { threadId: "thread:4" };
      act.direction = { kind: "push", threadId: "thread:4" };
    }),
  ]);
  const replanPushValidated = validateBackupEnvelope(replanPush, { sha256 });
  assert.equal(replanPushValidated.ok, true, JSON.stringify(replanPushValidated));

  const absentPush = backupFor([
    structuredClone(openingTurn),
    noCheckAct((act) => {
      act.push = { threadId: "thread:2" };
      act.direction = { kind: "push", threadId: "thread:2" };
    }),
  ]);
  const absentPushResult = validateBackupEnvelope(absentPush, { sha256 });
  assert.equal(absentPushResult.ok, false);
  assert.ok(
    absentPushResult.errors.some(
      (entry) => entry.path === "turns[1].push.threadId" && entry.code === "backup.push_thread",
    ),
    JSON.stringify(absentPushResult.errors),
  );
});

test("backup checks the Plan output exhaustion marker against the Turn plan call", () => {
  const { openingTurn, actTurn } = buildFixture();
  const envelopeWithAct = (mutate) => {
    const act = structuredClone(actTurn);
    delete act.response.check;
    act.stateAfter.pendingCheck = null;
    act.checkDecision = { status: "none", model: modelInfo(), failureCode: null };
    mutate(act);
    return backupFor([structuredClone(openingTurn), act]);
  };
  const exhausted = validateBackupEnvelope(
    envelopeWithAct((act) => {
      act.planCall = {
        status: "failed",
        trigger: "cold",
        model: modelInfo(),
        failureCode: "output_exhausted",
      };
      act.stateAfter.plan.lastReplanAttemptStoryPoint = act.storyPoint;
      act.stateAfter.plan.planOutputExhaustedAct = act.stateAfter.plan.actCount;
    }),
    { sha256 },
  );
  assert.equal(exhausted.ok, true, JSON.stringify(exhausted));

  const missingStamp = validateBackupEnvelope(
    envelopeWithAct((act) => {
      act.planCall = {
        status: "failed",
        trigger: "cold",
        model: modelInfo(),
        failureCode: "output_exhausted",
      };
      act.stateAfter.plan.lastReplanAttemptStoryPoint = act.storyPoint;
    }),
    { sha256 },
  );
  assert.equal(missingStamp.ok, false);
  assert.ok(
    missingStamp.errors.some((entry) => entry.path === "turns[1].stateAfter.plan.planOutputExhaustedAct"),
    JSON.stringify(missingStamp.errors),
  );

  const uncleared = validateBackupEnvelope(
    envelopeWithAct((act) => {
      act.planCall = { status: "replanned", trigger: "cold", model: modelInfo(), failureCode: null };
      act.stateAfter.plan.planOutputExhaustedAct = 1;
    }),
    { sha256 },
  );
  assert.equal(uncleared.ok, false);
  assert.ok(
    uncleared.errors.some((entry) => entry.path === "turns[1].stateAfter.plan.planOutputExhaustedAct"),
    JSON.stringify(uncleared.errors),
  );
});

test("backup checks a regenerated act keeps the target Plan output-exhaustion marker", () => {
  const { openingTurn, actTurn } = buildFixture();
  const makeSibling = (marker) => {
    const sibling = structuredClone(actTurn);
    sibling.id = TURN_IDS[2];
    sibling.requestId = "req-act-regen";
    sibling.request = {
      ...sibling.request,
      regenerateTargetRequestId: "req-act",
    };
    sibling.requestHash = hashTuple(sibling.request);
    sibling.checkDecision = { status: "copied", model: null, failureCode: null };
    sibling.stateAfter.plan.planOutputExhaustedAct = marker;
    return sibling;
  };
  const target = structuredClone(actTurn);
  target.stateAfter.plan.planOutputExhaustedAct = 1;

  const matched = validateBackupEnvelope(backupFor([openingTurn, target, makeSibling(1)]), { sha256 });
  assert.equal(matched.ok, true, JSON.stringify(matched));

  const cleared = validateBackupEnvelope(backupFor([openingTurn, target, makeSibling(null)]), { sha256 });
  assert.equal(cleared.ok, false);
  assert.ok(
    cleared.errors.some(
      (entry) =>
        entry.path === "turns[2].stateAfter.plan.planOutputExhaustedAct" &&
        entry.code === "backup.regenerate_plan_marker",
    ),
    JSON.stringify(cleared.errors),
  );
});

test("opening regeneration copy helpers clone plan and pressure data and reject non-openings", () => {
  const { openingTurn, actTurn } = buildFixture();
  const copiedPlan = copiedOpeningPlanForTarget(openingTurn);
  assert.equal(canonicalJson(copiedPlan), canonicalJson(openingTurn.stateAfter.plan));
  assert.notEqual(copiedPlan, openingTurn.stateAfter.plan);
  assert.notEqual(copiedPlan.threads[0], openingTurn.stateAfter.plan.threads[0]);
  copiedPlan.threads[0].title = "Changed";
  assert.notEqual(openingTurn.stateAfter.plan.threads[0].title, "Changed");
  const withCast = structuredClone(openingTurn);
  withCast.stateAfter.plan.threads[0].cast = [{ name: "Mara", reason: "At the dock" }];
  const copiedCast = copiedOpeningPlanForTarget(withCast);
  assert.deepEqual(copiedCast.threads[0].cast, [{ name: "Mara", reason: "At the dock" }]);
  assert.notEqual(copiedCast.threads[0].cast, withCast.stateAfter.plan.threads[0].cast);
  copiedCast.threads[0].cast[0].reason = "Changed";
  assert.equal(withCast.stateAfter.plan.threads[0].cast[0].reason, "At the dock");
  assert.equal(copiedOpeningPlanForTarget(actTurn), null);

  const chapterTurn = structuredClone(actTurn);
  const chapterPlan = structuredClone(openingTurn.stateAfter.plan);
  chapterPlan.threads[0].cast = [{ name: "Mara", reason: "At the dock" }];
  chapterTurn.chapterReplanCopy = {
    mode: "replan",
    plan: chapterPlan,
    nextThreadCounter: 1,
    closedIds: [],
    pressureCreate: null,
    pressureNotice: null,
    dropped: [],
  };
  const copiedChapter = copiedChapterReplanForTarget(chapterTurn);
  assert.deepEqual(copiedChapter.plan.threads[0].cast, [{ name: "Mara", reason: "At the dock" }]);
  assert.notEqual(copiedChapter.plan.threads[0].cast, chapterTurn.chapterReplanCopy.plan.threads[0].cast);
  assert.notEqual(
    copiedChapter.plan.threads[0].cast[0],
    chapterTurn.chapterReplanCopy.plan.threads[0].cast[0],
  );
  copiedChapter.plan.threads[0].cast[0].reason = "Changed";
  assert.equal(chapterTurn.chapterReplanCopy.plan.threads[0].cast[0].reason, "At the dock");
  assert.equal(copiedChapterReplanForTarget(openingTurn), null);

  const originalPressure = openingTurn.operations.pressures.find((op) => op.op === "create");
  const copiedPressure = copiedOpeningPressureForTarget(openingTurn);
  assert.equal(canonicalJson(copiedPressure), canonicalJson(originalPressure));
  assert.notEqual(copiedPressure, originalPressure);
  assert.notEqual(copiedPressure.clock, originalPressure.clock);
  assert.notEqual(copiedPressure.moves, originalPressure.moves);
  copiedPressure.clock.filled = 3;
  copiedPressure.moves[0] = "Changed";
  assert.equal(originalPressure.clock.filled, 0);
  assert.notEqual(originalPressure.moves[0], "Changed");
  assert.equal(copiedOpeningPressureForTarget(actTurn), null);

  const noPressure = structuredClone(openingTurn);
  noPressure.operations.pressures = noPressure.operations.pressures.filter((op) => op.op !== "create");
  assert.equal(copiedOpeningPressureForTarget(noPressure), null);
});

test("backup validation checks pitch, operation origins, thread operations, counters, pressure moves, fact kind, and prompt metrics", () => {
  const { openingTurn, actTurn } = buildFixture();
  const baseEnvelope = () => backupFor([structuredClone(openingTurn), structuredClone(actTurn)]);
  const checkInvalid = (mutate, expectedPath, expectedCode, onlyOpening = false) => {
    const envelope = baseEnvelope();
    if (onlyOpening) {
      envelope.progress.nodes = [envelope.progress.nodes[0]];
      envelope.turns = [envelope.turns[0]];
      envelope.progress.headTurnId = envelope.turns[0].id;
    }
    mutate(envelope);
    const result = validateBackupEnvelope(envelope, { sha256 });
    assert.equal(result.ok, false, expectedCode);
    assert.ok(
      result.errors.some((entry) => entry.path === expectedPath && entry.code === expectedCode),
      `${expectedCode}: ${JSON.stringify(result.errors)}`,
    );
  };

  checkInvalid(
    (envelope) => {
      envelope.campaign.openingPlan = "   ";
    },
    "campaign.openingPlan",
    "backup.pitch_required",
  );

  checkInvalid(
    (envelope) => {
      envelope.turns[1].operations.threads.closed = ["thread:1"];
    },
    "turns[1].operations.threads.closed",
    "backup.thread_closed",
  );

  checkInvalid(
    (envelope) => {
      envelope.turns[1].operations.threads.advanced = ["thread:2"];
    },
    "turns[1].operations.threads.advanced",
    "backup.thread_advanced",
  );

  checkInvalid(
    (envelope) => {
      envelope.turns[0].operations.threads.closed = ["thread:1"];
    },
    "turns[0].operations.threads.closed",
    "backup.thread_operation",
    true,
  );

  checkInvalid(
    (envelope) => {
      envelope.turns[1].stateAfter.plan.threads = [];
      envelope.turns[1].stateAfter.counters.thread = 0;
    },
    "turns[1].stateAfter.counters.thread",
    "backup.thread_counter",
  );

  checkInvalid(
    (envelope) => {
      envelope.turns[0].stateAfter.pressures[0].moves = ["One", "Two", "Three"];
    },
    "turns[0]",
    "pressure.moves",
    true,
  );

  checkInvalid(
    (envelope) => {
      for (let index = 2; index <= 13; index += 1) {
        envelope.turns[0].stateAfter.pressures.push({
          ...envelope.turns[0].stateAfter.pressures[0],
          id: `pressure:${index}`,
        });
      }
      envelope.turns[0].stateAfter.counters.pressure = 13;
    },
    "turns[0]",
    "pressures.cap",
    true,
  );

  checkInvalid(
    (envelope) => {
      envelope.turns[0].stateAfter.counters.fact = 1;
      envelope.turns[0].stateAfter.facts = [
        {
          id: "fact:1",
          text: "Missing kind.",
          status: "active",
          due: null,
          dueShownStoryPoint: null,
        },
      ];
    },
    "turns[0]",
    "fact.kind",
    true,
  );

  for (const oldKind of ["revelation", "other"]) {
    checkInvalid(
      (envelope) => {
        envelope.turns[0].stateAfter.counters.fact = 1;
        envelope.turns[0].stateAfter.facts = [
          {
            id: "fact:1",
            text: "Old kind.",
            kind: oldKind,
            status: "active",
            due: null,
            dueShownStoryPoint: null,
          },
        ];
      },
      "turns[0]",
      "fact.kind",
      true,
    );
  }

  checkInvalid(
    (envelope) => {
      envelope.turns[0].model.promptCharacters = undefined;
    },
    "turns[0]",
    "model.promptCharacters",
    true,
  );

  checkInvalid(
    (envelope) => {
      envelope.turns[1].operations.quests.push({
        op: "update",
        id: "quest:1",
        changes: { threadId: null },
        origin: "bad_origin",
      });
    },
    "turns[1]",
    "enum",
  );

  checkInvalid(
    (envelope) => {
      envelope.campaign.schemaVersion = SAVE_VERSION - 1;
    },
    "campaign.schemaVersion",
    "backup.campaign",
  );

  checkInvalid(
    (envelope) => {
      envelope.progress.schemaVersion = SAVE_VERSION - 1;
    },
    "progress",
    "schemaVersion.invalid",
  );

  checkInvalid(
    (envelope) => {
      envelope.turns[1].schemaVersion = SAVE_VERSION - 1;
    },
    "turns[1]",
    "schemaVersion.invalid",
  );

  checkInvalid(
    (envelope) => {
      envelope.turns[1].stateAfter.schemaVersion = SAVE_VERSION - 1;
    },
    "turns[1]",
    "schemaVersion.invalid",
  );

  // Closed fact stubs with the required kind remain valid backup records.
  const stubEnvelope = baseEnvelope();
  stubEnvelope.turns[0].stateAfter.counters.fact = 1;
  stubEnvelope.turns[0].stateAfter.facts = [
    {
      id: "fact:1",
      text: "Closed fact.",
      kind: "scene",
      status: "closed",
      due: null,
      dueShownStoryPoint: null,
    },
  ];
  stubEnvelope.turns[1].stateAfter.counters.fact = 1;
  stubEnvelope.turns[1].stateAfter.facts = [
    {
      id: "fact:1",
      text: "Closed fact.",
      kind: "scene",
      status: "closed",
      due: null,
      dueShownStoryPoint: null,
    },
  ];
  const stubResult = validateBackupEnvelope(stubEnvelope, { sha256 });
  assert.equal(stubResult.ok, true, JSON.stringify(stubResult));

  // Linked and unlinked clues are valid stored facts under the current kind set.
  const clueEnvelope = baseEnvelope();
  for (const turn of clueEnvelope.turns) {
    turn.stateAfter.counters.fact = 2;
    turn.stateAfter.facts = [
      {
        id: "fact:1",
        text: "Unlinked clue.",
        kind: "clue",
        status: "active",
        due: null,
        dueShownStoryPoint: null,
      },
      {
        id: "fact:2",
        text: "Linked clue.",
        kind: "clue",
        aboutId: "npc:1",
        status: "active",
        due: null,
        dueShownStoryPoint: null,
      },
    ];
  }
  const clueResult = validateBackupEnvelope(clueEnvelope, { sha256 });
  assert.equal(clueResult.ok, true, JSON.stringify(clueResult));
});

test("Turn budget drops raw output first and never trims story data", () => {
  const { actTurn } = buildFixture();
  const withRaw = structuredClone(actTurn);
  withRaw.stateAfter.scene.location = "L".repeat(170000);
  const rawOutputs = [
    { attempt: "first", text: "r".repeat(7900), truncated: false },
    { attempt: "repair", text: "r".repeat(7900), truncated: false },
  ];
  withRaw.model.rawOutputs = structuredClone(rawOutputs);
  withRaw.records.model.rawOutputs = structuredClone(rawOutputs);
  withRaw.checkDecision.model.rawOutputs = structuredClone(rawOutputs);
  const overWithoutRaw = structuredClone(actTurn);
  overWithoutRaw.stateAfter.scene.location = "L".repeat(210000);
  const rows = [
    { name: "over budget with raw output drops raw output", turn: withRaw, ok: true, dropped: true },
    { name: "over budget without raw output fails", turn: overWithoutRaw, ok: false, dropped: false },
  ];
  for (const row of rows) {
    const result = fitTurnDocumentToBudget(row.turn);
    assert.equal(result.ok, row.ok, `${row.name}: ${JSON.stringify(result)}`);
    if (row.ok) {
      assert.equal(result.droppedRawOutput, row.dropped, row.name);
      assert.deepEqual(result.turn.model.rawOutputs, [], row.name);
      assert.deepEqual(result.turn.records.model.rawOutputs, [], row.name);
      assert.deepEqual(result.turn.checkDecision.model.rawOutputs, [], row.name);
      assert.equal(result.turn.stateAfter.scene.location, "L".repeat(170000), row.name);
      assert.equal(result.turn.response.prose, actTurn.response.prose, row.name);
    } else {
      assert.equal(result.code, "turn_over_budget", row.name);
    }
  }
});

test("campaign pitch helpers lock committed pitch and require non-empty pitch for an opening", () => {
  assert.equal(isNonEmptyPitch("Start."), true);
  assert.equal(isNonEmptyPitch("   "), false);
  assert.equal(validateOpeningPlanText("x".repeat(2000)).ok, true);
  assert.equal(validateOpeningPlanText("x".repeat(2001)).ok, false);
  assert.equal(validatePitchForOpening({ openingPlan: "" }).ok, false);
  assert.equal(validatePitchForOpening({ openingPlan: "Saved pitch." }).ok, true);
  assert.equal(
    validatePitchPatchLock({
      current: { openingPlan: "Saved pitch." },
      openingPlan: "Changed.",
      hasCommittedOpening: true,
    }).ok,
    false,
  );
  assert.equal(
    validatePitchPatchLock({
      current: { openingPlan: "Saved pitch." },
      openingPlan: "Saved pitch.",
      hasCommittedOpening: true,
    }).ok,
    true,
  );
  assert.equal(
    validatePitchPatchLock({
      current: { openingPlan: "" },
      openingPlan: "Draft your own.",
      hasCommittedOpening: false,
    }).ok,
    true,
  );
  assert.equal(committedPitchIssue({ openingPlan: "" }, true)?.code, "pitch.required");
  assert.equal(committedPitchIssue({ openingPlan: "" }, false), null);
});

test("Turn validation still rejects an unknown fact close reason", () => {
  const { actTurn } = buildFixture();
  const turn = structuredClone(actTurn);
  turn.stateAfter.facts.push({
    id: "fact:1",
    text: "Closed detail.",
    kind: "scene",
    status: "closed",
    due: null,
    dueShownStoryPoint: null,
  });
  turn.stateAfter.counters.fact = Math.max(turn.stateAfter.counters.fact, 1);
  turn.operations.facts = [{ op: "close", id: "fact:1", reason: "not_a_reason" }];
  const result = validateTurnDocument(turn);
  assert.equal(result.ok, false);
  assert.ok(
    result.errors.some((entry) => entry.path === "operations.facts[0].reason" && entry.code === "enum"),
    JSON.stringify(result.errors),
  );
});

test("Turn validator rows cover the instant act contract and Ideas", () => {
  const { openingTurn, actTurn } = buildFixture();
  const rngInstant = "12121212121234345656565656567878";
  const seedInstant = "00000000000000000000000000000008";
  const offer = checkTierFields("easy", {
    stake: "Lift the purse",
    onMiss: "A cry goes up",
  });
  const outcome = actOutcome({
    raw: records({ suggestions: [{ kind: "do", text: "Slip into the crowd." }] }),
    probeId: "req-instant",
    rngKey: rngInstant,
    parent: openingTurn.stateAfter,
    storyPoint: 2,
    rulesVersion: SAVE_VERSION,
    seed: seedInstant,
    sha256,
    decidedCheck: offer,
  });
  assert.equal(outcome.ok, true, JSON.stringify(outcome));
  assert.equal(outcome.roll.band, "success");
  assert.deepEqual(outcome.roll.dice, [10]);
  assert.equal(outcome.roll.total, 10);
  const request = {
    kind: "act",
    parentRequestId: "req-open",
    expectedHeadRequestId: "req-open",
    regenerateTargetRequestId: null,
    action: { kind: "do", text: "Lift the purse." },
  };
  const model = modelInfo();
  const turn = {
    schemaVersion: SAVE_VERSION,
    id: TURN_IDS[1],
    campaignId: CAMPAIGN_ID,
    parentId: TURN_IDS[0],
    kind: "act",
    requestId: "req-instant",
    requestHash: hashTuple(request),
    request,
    storyPoint: 2,
    rulesVersion: SAVE_VERSION,
    response: {
      prose: "You lift the purse.",
      recap: outcome.response.recap,
      suggestions: outcome.response.suggestions,
      check: outcome.response.check,
    },
    roll: outcome.roll,
    backOff: null,
    move: null,
    operations: outcome.operations,
    notices: outcome.notices,
    model,
    records: { status: "applied", model, failureCode: null },
    checkDecision: { status: "check", model, failureCode: null },
    planCall: null,
    push: null,
    direction: null,
    chapterEnd: null,
    chapterCard: null,
    chapterReplanCopy: null,
    timing: { requestedAt: NOW, startedAt: NOW, proseReadyAt: NOW },
    stateAfter: outcome.snapshot,
    createdAt: NOW,
  };
  const valid = validateTurnDocument(turn);
  assert.equal(valid.ok, true, JSON.stringify(valid.errors));
  assert.equal(valid.value.stateAfter.pendingCheck, null);
  assert.deepEqual(valid.value.response.suggestions, [{ kind: "do", text: "Slip into the crowd." }]);

  const wrongId = structuredClone(turn);
  wrongId.roll.checkId = checkIdFor(2, "abababababababababababababababab");
  assert.equal(validateTurnDocument(wrongId).ok, false);

  const pausedWithRoll = structuredClone(actTurn);
  pausedWithRoll.roll = structuredClone(turn.roll);
  assert.equal(validateTurnDocument(pausedWithRoll).ok, false);

  const instantWithoutRoll = structuredClone(turn);
  instantWithoutRoll.roll = null;
  const missing = validateTurnDocument(instantWithoutRoll);
  assert.equal(missing.ok, false);
  assert.ok(missing.errors.some((entry) => entry.path === "roll" && entry.code === "roll.required"));

  const changedOffer = structuredClone(turn);
  changedOffer.response.check = checkTierFields("routine", {
    stake: offer.stake,
    onMiss: offer.onMiss,
  });
  changedOffer.roll.band = "miss";
  const changed = validateTurnDocument(changedOffer);
  assert.equal(changed.ok, false);
  assert.ok(
    changed.errors.some((entry) => entry.path === "roll.band" && entry.code === "roll.band.mismatch"),
    JSON.stringify(changed.errors),
  );
});

test("backup round-trips a Story Plan copy with stub removal, validates story counters, and accepts a regenerated story act", () => {
  const { openingTurn } = buildFixture();
  const opening = structuredClone(openingTurn);
  const parentPlan = opening.stateAfter.plan;
  parentPlan.chapter = 3;
  parentPlan.story = 1;
  parentPlan.storyStartChapter = 1;
  parentPlan.storyChapters = 2;
  parentPlan.mainVacant = true;
  parentPlan.threads[0] = { ...parentPlan.threads[0], id: "thread:1", title: "Old main", inPlay: true };
  opening.stateAfter.counters.fact = 3;
  opening.stateAfter.counters.thread = 1;
  opening.stateAfter.pressures[0].status = "resolved";
  opening.stateAfter.facts = [
    {
      id: "fact:1",
      text: "Old closed fact.",
      kind: "scene",
      status: "closed",
      due: null,
      dueShownStoryPoint: null,
    },
    {
      id: "fact:2",
      text: "Closed fact kept by a link.",
      kind: "clue",
      status: "closed",
      due: null,
      dueShownStoryPoint: null,
    },
    {
      id: "fact:3",
      text: "Active fact.",
      kind: "promise",
      aboutId: "fact:2",
      status: "active",
      due: null,
      dueShownStoryPoint: null,
    },
  ];
  assert.equal(validateTurnDocument(opening).ok, true);

  const newPlan = {
    ...structuredClone(parentPlan),
    hook: "New hook.",
    opening: "New opening.",
    threads: [
      {
        id: "thread:2",
        title: "New main",
        objective: "Follow the bell.",
        lead: "A bell tower",
        contact: "The ferryman",
        secret: "New secret.",
        turn: "The bell is answered.",
        conclusion: "The keeper offers a choice.",
        stage: "open",
        stageAct: 1,
        lastPushAct: 0,
        conclusionDeliveredAct: 0,
        lastProgressStoryPoint: 0,
        lastProgressAct: 0,
        addedAct: 1,
        pushes: 0,
        inPlay: false,
      },
    ],
    idleActs: 0,
    actCount: 1,
    lastReplanAttemptStoryPoint: null,
    planOutputExhaustedAct: null,
    chapter: 3,
    chapterStartAct: 1,
    story: 2,
    storyStartChapter: 3,
    storyChapters: 3,
    mainVacant: false,
    pendingChapterEnd: null,
    closeHow: null,
    closingDirectionAct: 0,
    finaleIdleActs: 0,
    mainConclusionDue: false,
  };
  const copyPlan = { ...structuredClone(newPlan), actCount: 0 };
  const copy = {
    mode: "story",
    plan: copyPlan,
    nextThreadCounter: 2,
    closedIds: ["thread:1"],
    pressureCreate: null,
    pressureNotice: "missing",
    dropped: [{ id: "thread:1", outcome: "The old road floods." }],
  };
  const model = modelInfo();
  const storyRequest = {
    kind: "act",
    parentRequestId: "req-open",
    expectedHeadRequestId: "req-open",
    regenerateTargetRequestId: null,
    action: { kind: "do", text: "Begin a new story." },
  };
  const storyState = structuredClone(opening.stateAfter);
  storyState.rngKey = RNG_ACT;
  storyState.storyPoint = 2;
  storyState.plan = newPlan;
  storyState.counters.thread = 2;
  storyState.pressures = [];
  storyState.facts = storyState.facts.filter((fact) => fact.id !== "fact:1");
  const storyTurnRaw = {
    schemaVersion: SAVE_VERSION,
    id: TURN_IDS[1],
    campaignId: CAMPAIGN_ID,
    parentId: TURN_IDS[0],
    kind: "act",
    requestId: "req-story",
    requestHash: hashTuple(storyRequest),
    request: storyRequest,
    storyPoint: 2,
    rulesVersion: SAVE_VERSION,
    response: { prose: "A new story begins.", recap: "A new story begins.", suggestions: [] },
    roll: null,
    backOff: null,
    move: null,
    operations: {
      npcs: [],
      quests: [],
      facts: [],
      pressures: [],
      threads: { advanced: [], closed: ["thread:1"] },
    },
    notices: [
      {
        code: "thread_left_behind",
        path: "plan.threads.thread:1",
        message: "Left behind: Old main: The old road floods.",
      },
    ],
    model,
    records: { status: "applied", model, failureCode: null },
    checkDecision: { status: "none", model, failureCode: null },
    planCall: { status: "replanned", trigger: "story", model, failureCode: null },
    push: null,
    direction: { kind: "new_story" },
    chapterEnd: null,
    chapterCard: null,
    chapterReplanCopy: copy,
    timing: { requestedAt: NOW, startedAt: NOW, proseReadyAt: NOW },
    stateAfter: storyState,
    createdAt: NOW,
  };
  const storyTurn = validateTurnDocument(storyTurnRaw, { parentSnapshot: opening.stateAfter });
  assert.equal(storyTurn.ok, true, JSON.stringify(storyTurn.errors));
  const envelope = backupFor([opening, storyTurn.value]);
  const validated = validateBackupEnvelope(envelope, { sha256 });
  assert.equal(validated.ok, true, JSON.stringify(validated));
  assert.deepEqual(
    validated.value.turns[1].stateAfter.facts.map((fact) => fact.id),
    ["fact:2", "fact:3"],
  );
  assert.deepEqual(
    validated.value.turns[1].stateAfter.pressures,
    [],
    "resolved pressure removal survives the backup",
  );
  assert.equal(
    validated.value.turns[0].stateAfter.pressures.length,
    1,
    "the earlier Turn keeps its pressure",
  );
  assert.deepEqual(validated.value.turns[1].stateAfter.plan, {
    ...newPlan,
  });
  let remapTurn = 0;
  const newCampaignId = "tavola:campaign:00000000-0000-4000-8000-000000000002";
  const remappedStory = remapBackup(validated.value, {
    newCampaignId,
    newTurnId: () =>
      `tavola:turn:00000000-0000-4000-8000-${String(500 + (remapTurn += 1)).padStart(12, "0")}`,
    now: NOW,
  });
  assert.deepEqual(remappedStory.turns[1].stateAfter.pressures, []);
  const remappedTurns = [remappedStory.turns[0], remappedStory.turns[1]];
  const remappedValidated = validateBackupEnvelope(
    buildBackupEnvelope({
      campaign: { ...campaignDoc(), id: newCampaignId },
      progress: { ...progressFor(remappedTurns), campaignId: newCampaignId },
      turns: remappedTurns,
      exportedAt: NOW,
    }),
    { sha256 },
  );
  assert.equal(remappedValidated.ok, true, JSON.stringify(remappedValidated.errors));

  // A story plan call needs an ended story in the parent plan.
  const notEnded = structuredClone(openingTurn);
  const notEndedResult = validateBackupEnvelope(backupFor([notEnded, storyTurn.value]), { sha256 });
  assert.equal(notEndedResult.ok, false);
  assert.ok(
    notEndedResult.errors.some((entry) => entry.code === "planCall.story_ended"),
    JSON.stringify(notEndedResult.errors),
  );

  // A story copy must start the next story in the current chapter.
  const wrongStory = structuredClone(storyTurn.value);
  wrongStory.stateAfter.plan.story = 1;
  wrongStory.chapterReplanCopy.plan.story = 1;
  const wrongStoryResult = validateBackupEnvelope(backupFor([structuredClone(opening), wrongStory]), {
    sha256,
  });
  assert.equal(wrongStoryResult.ok, false);
  assert.ok(
    wrongStoryResult.errors.some((entry) => entry.code === "backup.story_counters"),
    JSON.stringify(wrongStoryResult.errors),
  );

  // A failed Story Plan keeps the parent threads in its stored copy. The same
  // act still runs Records: one side thread advances and another closes through
  // a resolved linked quest. Backup must accept that played state.
  const failedOpening = structuredClone(opening);
  const sideThread = {
    ...structuredClone(failedOpening.stateAfter.plan.threads[0]),
    id: "thread:2",
    title: "Side road",
    inPlay: true,
    lastProgressStoryPoint: 0,
    lastProgressAct: 0,
    pushes: 0,
  };
  failedOpening.stateAfter.plan.threads.push(sideThread);
  failedOpening.stateAfter.counters.thread = 2;
  failedOpening.stateAfter.counters.quest = 1;
  failedOpening.stateAfter.quests = [
    {
      id: "quest:1",
      title: "Clear the side road",
      kind: "side",
      status: "active",
      objective: "Finish it.",
      involvedIds: [],
      threadId: "thread:2",
      due: null,
      dueShownStoryPoint: null,
    },
  ];
  assert.equal(validateTurnDocument(failedOpening).ok, true);
  const failedState = structuredClone(failedOpening.stateAfter);
  failedState.rngKey = RNG_ACT;
  failedState.storyPoint = 2;
  failedState.plan = {
    ...structuredClone(failedOpening.stateAfter.plan),
    threads: [
      {
        ...structuredClone(failedOpening.stateAfter.plan.threads[0]),
        lastProgressStoryPoint: 2,
        lastProgressAct: 1,
        pushes: 0,
        inPlay: true,
      },
    ],
    actCount: 1,
    lastReplanAttemptStoryPoint: 2,
    planOutputExhaustedAct: 1,
  };
  const failedQuest = { ...structuredClone(failedOpening.stateAfter.quests[0]), status: "resolved" };
  delete failedQuest.threadId;
  failedState.quests = [failedQuest];
  const failedRequest = { ...storyRequest, action: { kind: "do", text: "Try the new story." } };
  const failedTurnRaw = {
    ...structuredClone(storyTurnRaw),
    requestId: "req-story-failed",
    requestHash: hashTuple(failedRequest),
    request: failedRequest,
    model: { ...model, finishReason: "length" },
    response: { prose: "The world waits.", recap: "The world waits.", suggestions: [] },
    planCall: {
      status: "failed",
      trigger: "story",
      model: { ...model, finishReason: "length" },
      failureCode: "output_exhausted",
    },
    direction: null,
    operations: {
      npcs: [],
      quests: [
        { op: "update", id: "quest:1", changes: { status: "resolved" } },
        { op: "update", id: "quest:1", changes: { threadId: null }, origin: "thread_closed" },
      ],
      facts: [],
      pressures: [],
      threads: { advanced: ["thread:1"], closed: ["thread:2"] },
    },
    chapterReplanCopy: {
      mode: "failed",
      plan: { ...structuredClone(failedOpening.stateAfter.plan), actCount: 0 },
      nextThreadCounter: 2,
      closedIds: [],
      pressureCreate: null,
      pressureNotice: null,
      dropped: [],
    },
    notices: [],
    stateAfter: failedState,
  };
  const failedTurn = validateTurnDocument(failedTurnRaw, { parentSnapshot: failedOpening.stateAfter });
  assert.equal(failedTurn.ok, true, JSON.stringify(failedTurn.errors));
  const failedEnvelope = backupFor([structuredClone(failedOpening), failedTurn.value]);
  const failedValidated = validateBackupEnvelope(failedEnvelope, { sha256 });
  assert.equal(failedValidated.ok, true, JSON.stringify(failedValidated));
  assert.deepEqual(
    failedTurn.value.stateAfter.plan.threads.map((thread) => thread.id),
    ["thread:1"],
    "Records progress and a terminal quest close still apply on the failed Story Plan act",
  );
  assert.equal(failedTurn.value.stateAfter.plan.threads[0].lastProgressStoryPoint, 2);
  const wrongFailed = structuredClone(failedTurn.value);
  wrongFailed.stateAfter.plan.story = 2;
  const wrongFailedResult = validateBackupEnvelope(backupFor([structuredClone(failedOpening), wrongFailed]), {
    sha256,
  });
  assert.equal(wrongFailedResult.ok, false);
  assert.ok(
    wrongFailedResult.errors.some((entry) => entry.code === "backup.story_counters"),
    JSON.stringify(wrongFailedResult.errors),
  );
  const wrongFailedCopy = structuredClone(failedTurn.value);
  wrongFailedCopy.chapterReplanCopy.plan.threads = [];
  const wrongFailedCopyResult = validateBackupEnvelope(
    backupFor([structuredClone(failedOpening), wrongFailedCopy]),
    { sha256 },
  );
  assert.equal(wrongFailedCopyResult.ok, false);
  assert.ok(
    wrongFailedCopyResult.errors.some((entry) => entry.code === "backup.story_counters"),
    JSON.stringify(wrongFailedCopyResult.errors),
  );
  const wrongFailedClosed = structuredClone(failedTurn.value);
  wrongFailedClosed.chapterReplanCopy.closedIds = ["thread:2"];
  const wrongFailedClosedResult = validateBackupEnvelope(
    backupFor([structuredClone(failedOpening), wrongFailedClosed]),
    { sha256 },
  );
  assert.equal(wrongFailedClosedResult.ok, false);
  assert.ok(
    wrongFailedClosedResult.errors.some((entry) => entry.code === "backup.story_counters"),
    JSON.stringify(wrongFailedClosedResult.errors),
  );

  // A regenerated story act has a null plan call and reuses the stored copy.
  const regenRequest = {
    ...storyRequest,
    regenerateTargetRequestId: "req-story",
  };
  const regenState = structuredClone(storyTurn.value.stateAfter);
  const regenTurnRaw = {
    ...structuredClone(storyTurn.value),
    id: TURN_IDS[2],
    requestId: "req-story-regen",
    requestHash: hashTuple(regenRequest),
    request: regenRequest,
    planCall: null,
    checkDecision: { status: "copied", model: null, failureCode: null },
    stateAfter: regenState,
  };
  const regenTurn = validateTurnDocument(regenTurnRaw, { parentSnapshot: opening.stateAfter });
  assert.equal(regenTurn.ok, true, JSON.stringify(regenTurn.errors));
  const copiedRegen = copiedChapterReplanForTarget(storyTurn.value);
  assert.equal(copiedRegen.mode, "story");
  assert.deepEqual(copiedRegen.plan, copyPlan);
});

test("backup Rule 10 refuses a back off child under a forced none check", () => {
  const { openingTurn, actTurn, rollTurn } = buildFixture();
  const forced = structuredClone(actTurn);
  const pending = forced.stateAfter.pendingCheck;
  forced.response.check.backOff = "none";
  pending.offer.backOff = "none";
  assert.equal(validateTurnDocument(forced).ok, true);
  const backOffTurn = structuredClone(rollTurn);
  backOffTurn.kind = "back_off";
  backOffTurn.requestId = "req-backoff-forced";
  backOffTurn.request = {
    kind: "back_off",
    parentRequestId: "req-act",
    expectedHeadRequestId: "req-act",
    regenerateTargetRequestId: null,
    checkId: pending.id,
  };
  backOffTurn.requestHash = hashTuple(backOffTurn.request);
  backOffTurn.response = { prose: "You step back.", recap: "You step back.", suggestions: [] };
  backOffTurn.roll = null;
  backOffTurn.backOff = { checkId: pending.id };
  backOffTurn.checkDecision = null;
  assert.equal(
    validateTurnDocument(backOffTurn).ok,
    true,
    JSON.stringify(validateTurnDocument(backOffTurn).errors),
  );
  const envelope = backupFor([openingTurn, forced, backOffTurn]);
  const result = validateBackupEnvelope(envelope, { sha256 });
  assert.equal(result.ok, false);
  assert.ok(
    result.errors.some((entry) => entry.code === "backup.back_off_not_allowed"),
    JSON.stringify(result.errors),
  );
});

test("backup round-trips knows and refuses 9 items or a 121-code-point item", () => {
  const { openingTurn } = buildFixture();
  const valid = structuredClone(openingTurn);
  valid.stateAfter.npcs[0].knows = ["Nell's name", "the ledger proof"];
  const validated = validateBackupEnvelope(backupFor([valid]), { sha256 });
  assert.equal(validated.ok, true, JSON.stringify(validated.errors));
  assert.deepEqual(validated.value.turns[0].stateAfter.npcs[0].knows, ["Nell's name", "the ledger proof"]);
  const nine = structuredClone(valid);
  nine.stateAfter.npcs[0].knows = ["1", "2", "3", "4", "5", "6", "7", "8", "9"];
  const nineResult = validateBackupEnvelope(backupFor([nine]), { sha256 });
  assert.equal(nineResult.ok, false);
  assert.ok(
    nineResult.errors.some(
      (entry) => entry.code.startsWith("npc.knows") || entry.code === "snapshot.invalid",
    ),
    JSON.stringify(nineResult.errors),
  );
  const long = structuredClone(valid);
  long.stateAfter.npcs[0].knows = ["x".repeat(121)];
  const longResult = validateBackupEnvelope(backupFor([long]), { sha256 });
  assert.equal(longResult.ok, false);
  assert.ok(
    longResult.errors.some(
      (entry) => entry.code.startsWith("npc.knows") || entry.code === "snapshot.invalid",
    ),
    JSON.stringify(longResult.errors),
  );
});

test("backup import refuses thread cast bounds and unknown cast NPC ids", () => {
  const { openingTurn } = buildFixture();
  const npcId = openingTurn.stateAfter.npcs[0]?.id;
  const invalidCases = [
    ["four entries", Array.from({ length: 4 }, () => ({ name: "Mara", reason: "At the dock" }))],
    ["61-character name", [{ name: "x".repeat(61), reason: "At the dock" }]],
    ["201-character reason", [{ name: "Mara", reason: "y".repeat(201) }]],
    ["unknown npcId", [{ name: "Mara", reason: "At the dock", npcId: "npc:999" }]],
  ];
  for (const [name, cast] of invalidCases) {
    const turn = structuredClone(openingTurn);
    turn.stateAfter.plan.threads[0].cast = cast;
    const result = validateBackupEnvelope(backupFor([turn]), { sha256 });
    assert.equal(result.ok, false, name);
  }
  const valid = structuredClone(openingTurn);
  valid.stateAfter.plan.threads[0].cast = [
    { name: "Mara", reason: "At the dock", ...(npcId !== undefined ? { npcId } : {}) },
  ];
  const validated = validateBackupEnvelope(backupFor([valid]), { sha256 });
  assert.equal(validated.ok, true, JSON.stringify(validated));
});

test(`backup format ${SAVE_VERSION} round-trips turn annotations through core schema and backup paths alone`, () => {
  // This file imports only core modules. The annotation collection validates
  // and round-trips through Progress and backup paths with no feature route
  // or UI import, which is the clean-removal shell property: removing the
  // feature later leaves campaigns and backups loadable.
  const { openingTurn, actTurn, rollTurn } = buildFixture();
  // The ready speaker row must match the Turn's actual quote scan and name an
  // NPC in its stateAfter, so the act Turn carries one quoted span whose
  // speaker row names the Ferryman (npc:1) from the opening records.
  const quotedActTurn = structuredClone(actTurn);
  quotedActTurn.response.prose = 'The ferryman says "All aboard." and waits.';
  const turns = [openingTurn, quotedActTurn, rollTurn];
  const note = "First line.\nSecond line with unicode \u{1F31F} and <b>markup</b>.";
  const progress = progressFor(turns);
  progress.turnAnnotations = [
    { turnId: openingTurn.id, feedback: { rating: "up", note, feedbackRevision: 2 } },
    {
      turnId: actTurn.id,
      feedback: { rating: "down", note: null, feedbackRevision: 1 },
      speaker: {
        status: "ready",
        quotes: [{ q: 1, speaker: "npc:1", origin: "model" }],
        failureCode: null,
        updatedAt: NOW,
      },
    },
  ];
  const envelope = buildBackupEnvelope({
    campaign: campaignDoc(),
    progress,
    turns,
    exportedAt: NOW,
  });
  // The built envelope keeps every row and both parts.
  assert.equal(envelope.progress.turnAnnotations.length, 2);
  assert.deepEqual(envelope.progress.turnAnnotations[0].feedback, {
    rating: "up",
    note,
    feedbackRevision: 2,
  });

  const validated = validateBackupEnvelope(envelope, { sha256 });
  assert.equal(validated.ok, true, JSON.stringify(validated.errors));
  // The validated envelope value (construction 2) retains every row.
  assert.deepEqual(validated.value.progress.turnAnnotations, envelope.progress.turnAnnotations);

  // Construction 1 passes the raw field through with no default: an envelope
  // that misses the field fails validation instead of silently dropping rows.
  const missingField = structuredClone(envelope);
  delete missingField.progress.turnAnnotations;
  assert.equal(validateBackupEnvelope(missingField, { sha256 }).ok, false);

  // Remap moves every annotation to the new Turn ids and keeps both parts.
  let nextTurn = 0;
  const remapped = remapBackup(validated.value, {
    newCampaignId: "tavola:campaign:00000000-0000-4000-8000-000000000002",
    newTurnId: () => `tavola:turn:00000000-0000-4000-8000-${String(700 + (nextTurn += 1)).padStart(12, "0")}`,
    now: NOW,
  });
  assert.equal(remapped.progress.turnAnnotations.length, 2);
  assert.equal(remapped.progress.turnAnnotations[0].turnId, remapped.turns[0].id);
  assert.equal(remapped.progress.turnAnnotations[1].turnId, remapped.turns[1].id);
  assert.notEqual(remapped.progress.turnAnnotations[0].turnId, openingTurn.id);
  assert.deepEqual(remapped.progress.turnAnnotations[0].feedback, {
    rating: "up",
    note,
    feedbackRevision: 2,
  });
  assert.deepEqual(remapped.progress.turnAnnotations[1].speaker.quotes, [
    { q: 1, speaker: "npc:1", origin: "model" },
  ]);

  // Re-export of the remapped values keeps the rows at the new ids.
  const reexported = buildBackupEnvelope({
    campaign: remapped.campaign,
    progress: remapped.progress,
    turns: remapped.turns,
    exportedAt: NOW,
  });
  assert.deepEqual(reexported.progress.turnAnnotations, remapped.progress.turnAnnotations);
});

test(`backup format ${SAVE_VERSION} refuses an annotation that references an unindexed turn`, () => {
  const { openingTurn, actTurn } = buildFixture();
  const envelope = backupFor([openingTurn, actTurn]);
  envelope.progress.turnAnnotations = [
    {
      turnId: "tavola:turn:00000000-0000-4000-8000-000000000099",
      feedback: { rating: "up", note: null, feedbackRevision: 1 },
    },
  ];
  const result = validateBackupEnvelope(envelope, { sha256 });
  assert.equal(result.ok, false);
  assert.ok(
    result.errors.some((entry) => entry.code === "backup.annotation_turn"),
    JSON.stringify(result.errors),
  );
});

test(`backup format ${SAVE_VERSION} refuses ready speaker rows whose quote count mismatches the Turn scan`, () => {
  const { openingTurn, actTurn } = buildFixture();
  // The prose scans two quoted spans but the ready part carries three rows.
  // Every speaker token is valid for this Turn (npc:1 is the Ferryman in its
  // stateAfter; you and unknown are non-NPC tokens), so the quote-count
  // mismatch alone must fail the import with the bounded Rule 5c issue.
  const quotedActTurn = structuredClone(actTurn);
  quotedActTurn.response.prose = 'The ferryman says "All aboard." and you answer "Always."';
  const envelope = backupFor([openingTurn, quotedActTurn]);
  envelope.progress.turnAnnotations = [
    {
      turnId: quotedActTurn.id,
      speaker: {
        status: "ready",
        quotes: [
          { q: 1, speaker: "npc:1", origin: "model" },
          { q: 2, speaker: "you", origin: "model" },
          { q: 3, speaker: "unknown", origin: "model" },
        ],
        failureCode: null,
        updatedAt: NOW,
      },
    },
  ];
  const result = validateBackupEnvelope(envelope, { sha256 });
  assert.equal(result.ok, false);
  assert.ok(
    result.errors.some((entry) => entry.code === "backup.annotation_speaker"),
    JSON.stringify(result.errors),
  );
});

test(`backup format ${SAVE_VERSION} emits an explicit empty annotation list for a draft with no Progress`, () => {
  const envelope = buildBackupEnvelope({
    campaign: campaignDoc(),
    progress: null,
    turns: [],
    exportedAt: NOW,
  });
  assert.deepEqual(envelope.progress.turnAnnotations, []);
  const validated = validateBackupEnvelope(envelope, { sha256 });
  assert.equal(validated.ok, true, JSON.stringify(validated.errors));
  assert.deepEqual(validated.value.progress.turnAnnotations, []);
});

test(`backup format ${SAVE_VERSION} clears the speaker connection on export, refuses a non-null id, and imports null`, () => {
  const { openingTurn } = buildFixture();
  const exported = buildBackupEnvelope({
    campaign: { ...campaignDoc(), speakerConnectionId: "conn-speaker" },
    progress: progressFor([openingTurn]),
    turns: [openingTurn],
    exportedAt: NOW,
  });
  assert.equal(exported.campaign.speakerConnectionId, null);

  const envelope = backupFor([openingTurn]);
  const badSpeaker = structuredClone(envelope);
  badSpeaker.campaign.speakerConnectionId = "conn-speaker";
  const badResult = validateBackupEnvelope(badSpeaker, { sha256 });
  assert.equal(badResult.ok, false);
  assert.ok(
    badResult.errors.some(
      (entry) => entry.path === "campaign.speakerConnectionId" && entry.code === "backup.connection_id",
    ),
    JSON.stringify(badResult.errors),
  );

  const validated = validateBackupEnvelope(envelope, { sha256 });
  assert.equal(validated.ok, true, JSON.stringify(validated.errors));
  let nextTurn = 0;
  const remapped = remapBackup(validated.value, {
    newCampaignId: "tavola:campaign:00000000-0000-4000-8000-000000000002",
    newTurnId: () => `tavola:turn:00000000-0000-4000-8000-${String(800 + (nextTurn += 1)).padStart(12, "0")}`,
    now: NOW,
  });
  assert.equal(remapped.campaign.speakerConnectionId, null);
});

// --- Beta.13 conclusion historical validation (startsFinale and world_resolves) ---

let beta13BackupSeq = 0;

function beta13BackupRng() {
  beta13BackupSeq += 1;
  return `c${beta13BackupSeq.toString(16).padStart(31, "0")}`;
}

function beta13Opening({
  stage = "turned",
  actCount = 21,
  stageAct = 10,
  conclusionDeliveredAct = 0,
  closingDirectionAct = 0,
  finaleIdleActs = 0,
  chapter = 1,
  storyChapters = 3,
  withQuest = false,
} = {}) {
  const { openingTurn } = buildFixture();
  const opening = structuredClone(openingTurn);
  opening.id = `tavola:turn:00000000-0000-4000-8000-${String((beta13BackupSeq += 1)).padStart(12, "0")}`;
  opening.stateAfter.plan.actCount = actCount;
  opening.stateAfter.plan.idleActs = 2;
  opening.stateAfter.plan.chapter = chapter;
  opening.stateAfter.plan.storyChapters = storyChapters;
  opening.stateAfter.plan.closingDirectionAct = closingDirectionAct;
  opening.stateAfter.plan.finaleIdleActs = finaleIdleActs;
  opening.stateAfter.plan.threads[0] = {
    ...opening.stateAfter.plan.threads[0],
    stage,
    stageAct,
    conclusionDeliveredAct,
  };
  if (withQuest) {
    opening.stateAfter.counters.quest = 1;
    opening.stateAfter.quests = [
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
  const validated = validateTurnDocument(opening);
  assert.equal(validated.ok, true, JSON.stringify(validated.errors));
  return validated.value;
}

function beta13ActTurn(
  parentTurn,
  {
    raw = {},
    direction = null,
    actionText = "Decide the matter.",
    regenerateTarget = null,
    decidedCheck,
  } = {},
) {
  const requestId = `req-b13-${(beta13BackupSeq += 1)}`;
  const id = `tavola:turn:00000000-0000-4000-8000-${String(beta13BackupSeq).padStart(12, "0")}`;
  const rngKey = regenerateTarget ? regenerateTarget.stateAfter.rngKey : beta13BackupRng();
  const parent = parentTurn.stateAfter;
  const outcome = actOutcome({
    raw: records({ recap: "Records recap line.", ...raw }),
    probeId: requestId,
    rngKey,
    parent,
    storyPoint: parentTurn.storyPoint + 1,
    rulesVersion: SAVE_VERSION,
    seed: SEED,
    sha256,
    ...(direction !== null ? { direction } : {}),
    ...(decidedCheck !== undefined ? { decidedCheck } : {}),
    ...(regenerateTarget !== null ? { regeneration: { copiedCheck: null, storedMove: null } } : {}),
  });
  assert.equal(outcome.ok, true, JSON.stringify(outcome));
  const request = {
    kind: "act",
    parentRequestId: parentTurn.requestId,
    expectedHeadRequestId: parentTurn.requestId,
    regenerateTargetRequestId: regenerateTarget ? regenerateTarget.requestId : null,
    action: regenerateTarget ? regenerateTarget.request.action : { kind: "do", text: actionText },
  };
  const model = modelInfo();
  const chapterEnd = outcome.chapterEnd;
  const chapterCard =
    chapterEnd === null
      ? null
      : {
          chapter: chapterEnd,
          story: parent.plan.story,
          storyChapter: chapterEnd - parent.plan.storyStartChapter + 1,
          storyEnd: chapterEnd - parent.plan.storyStartChapter + 1 >= parent.plan.storyChapters,
          recaps: outcome.response.recap.trim() ? [outcome.response.recap] : [],
          choice:
            outcome.chapterChoice ?? (parent.plan.pendingChapterEnd !== null ? parent.plan.closeHow : null),
        };
  const turn = {
    schemaVersion: SAVE_VERSION,
    id,
    campaignId: CAMPAIGN_ID,
    parentId: parentTurn.id,
    kind: "act",
    requestId,
    requestHash: hashTuple(request),
    request,
    storyPoint: parentTurn.storyPoint + 1,
    rulesVersion: SAVE_VERSION,
    response: {
      prose: "Story prose for the turn.",
      recap: outcome.response.recap,
      suggestions: outcome.response.suggestions,
      ...(outcome.response.check !== undefined ? { check: outcome.response.check } : {}),
    },
    roll: outcome.roll ?? null,
    backOff: null,
    move: outcome.move ?? null,
    operations: outcome.operations,
    notices: outcome.notices,
    model,
    records: { status: "applied", model, failureCode: null },
    checkDecision: {
      status: regenerateTarget !== null ? "copied" : outcome.response.check !== undefined ? "check" : "none",
      model: regenerateTarget !== null ? null : model,
      failureCode: null,
    },
    planCall: null,
    push:
      direction !== null && (direction.kind === "push" || direction.kind === "main_beat")
        ? { threadId: direction.threadId }
        : null,
    direction,
    chapterEnd,
    chapterCard,
    chapterReplanCopy: null,
    timing: { requestedAt: NOW, startedAt: NOW, proseReadyAt: NOW },
    stateAfter: outcome.snapshot,
    createdAt: NOW,
  };
  const validated = validateTurnDocument(turn, { parentSnapshot: parent });
  assert.equal(validated.ok, true, JSON.stringify(validated.errors));
  return validated.value;
}

function assertBackupAcceptsAndRemaps(turns, checkImported) {
  const validated = validateBackupEnvelope(backupFor(structuredClone(turns)), { sha256 });
  assert.equal(validated.ok, true, JSON.stringify(validated.errors));
  let nextTurn = 0;
  const remapped = remapBackup(validated.value, {
    newCampaignId: "tavola:campaign:00000000-0000-4000-8000-0000000000aa",
    newTurnId: () =>
      `tavola:turn:00000000-0000-4000-8000-${String(5000 + (nextTurn += 1)).padStart(12, "0")}`,
    now: NOW,
  });
  assert.equal(remapped.turns.length, turns.length);
  checkImported(remapped.turns, validated.value.turns);
}

function assertBackupRefuses(turns, expectedCode = null) {
  const result = validateBackupEnvelope(backupFor(structuredClone(turns)), { sha256 });
  assert.equal(result.ok, false, "invalid variant unexpectedly accepted by backup");
  if (expectedCode !== null && result.ok === false) {
    assert.ok(
      result.errors.some((entry) => entry.code === expectedCode),
      `expected backup error ${expectedCode}: ${JSON.stringify(result.errors)}`,
    );
  }
}

test("backup accepts startsFinale closes in history, terminal closes, and regenerations", () => {
  const approachDirection = { kind: "main_beat", threadId: "thread:1", beat: "conclusion" };
  for (const variant of [
    {
      name: "explicit with finaleHow",
      raw: { closedThreads: ["thread:1"], finaleHow: "You refuse the bargain." },
      expectedHow: "You refuse the bargain.",
    },
    {
      name: "explicit recap fallback",
      raw: { closedThreads: ["thread:1"] },
      expectedHow: "Records recap line.",
    },
    {
      name: "terminal quest with finaleHow",
      withQuest: true,
      raw: {
        finaleHow: "You finish the quest on approach.",
        quests: [{ op: "update", id: "quest:1", changes: { status: "resolved" } }],
      },
      expectedHow: "You finish the quest on approach.",
    },
    {
      name: "terminal quest without finaleHow",
      withQuest: true,
      raw: { quests: [{ op: "update", id: "quest:1", changes: { status: "resolved" } }] },
      expectedHow: null,
    },
  ]) {
    const opening = beta13Opening({
      stage: "turned",
      actCount: 21,
      stageAct: 10,
      withQuest: Boolean(variant.withQuest),
    });
    const parentMain = opening.stateAfter.plan.threads[0];
    assert.equal(parentMain.stage, "turned");
    const closeTurn = beta13ActTurn(opening, { direction: approachDirection, raw: variant.raw });
    assert.equal(closeTurn.stateAfter.plan.mainVacant, true, variant.name);
    assert.equal(closeTurn.stateAfter.plan.pendingChapterEnd, "thread:1", variant.name);
    assert.equal(closeTurn.stateAfter.plan.closeHow, variant.expectedHow, variant.name);
    assert.equal(closeTurn.stateAfter.plan.mainConclusionDue, false, variant.name);
    assert.ok(closeTurn.operations.threads.closed.includes("thread:1"), variant.name);

    const aftermathDir = { kind: "aftermath" };
    const aftermath = beta13ActTurn(closeTurn, { direction: aftermathDir, actionText: "Watch the result." });
    assert.equal(aftermath.chapterEnd, 1, variant.name);
    assert.equal(aftermath.chapterCard.choice, variant.expectedHow, variant.name);

    assertBackupAcceptsAndRemaps([opening, closeTurn, aftermath], (remappedTurns) => {
      assert.deepEqual(remappedTurns[1].direction, approachDirection);
      assert.equal(remappedTurns[1].stateAfter.plan.closeHow, variant.expectedHow);
      assert.equal(remappedTurns[1].stateAfter.plan.pendingChapterEnd, "thread:1");
      assert.equal(remappedTurns[2].chapterCard.choice, variant.expectedHow);
      assert.equal(remappedTurns[2].chapterEnd, 1);
    });

    // A regenerated sibling of the startsFinale close also validates in history.
    const regen = beta13ActTurn(opening, {
      direction: approachDirection,
      raw: variant.raw,
      regenerateTarget: closeTurn,
    });
    assert.equal(regen.request.regenerateTargetRequestId, closeTurn.requestId);
    assert.equal(regen.stateAfter.plan.closeHow, closeTurn.stateAfter.plan.closeHow);
    assertBackupAcceptsAndRemaps([opening, closeTurn, regen], (remappedTurns, originalTurns) => {
      assert.equal(remappedTurns[2].request.regenerateTargetRequestId, remappedTurns[1].requestId);
      assert.equal(remappedTurns[2].stateAfter.rngKey, originalTurns[1].stateAfter.rngKey);
      assert.deepEqual(remappedTurns[2].operations.threads, remappedTurns[1].operations.threads);
    });

    // Ordinary turned without the approach still defers and is not mislabelled startsFinale.
  }

  // Ordinary turned close without approach is still accepted under beta.12 markers.
  const turnedPlain = beta13Opening({ stage: "turned", actCount: 21, stageAct: 10 });
  const dueClose = beta13ActTurn(turnedPlain, {
    direction: null,
    raw: { closedThreads: ["thread:1"] },
  });
  assert.equal(dueClose.stateAfter.plan.mainConclusionDue, true);
  assertBackupAcceptsAndRemaps([turnedPlain, dueClose], () => {});
});

test("backup accepts world_resolves player-choice cards only with explicit main close and finaleHow", () => {
  for (const mode of ["idle", "limit"]) {
    const idleMode = mode === "idle";
    const openingFor = (withQuest = false, finalChapter = false) =>
      beta13Opening({
        stage: "finale",
        actCount: idleMode ? 34 : 41,
        stageAct: 22,
        conclusionDeliveredAct: 22,
        closingDirectionAct: 30,
        finaleIdleActs: idleMode ? 4 : 0,
        chapter: finalChapter ? 2 : 1,
        storyChapters: finalChapter ? 2 : 3,
        withQuest,
      });
    const selectWorldResolves = (opening) => {
      const plan = opening.stateAfter.plan;
      const direction = selectTurnDirection({
        kind: "act",
        plan,
        pressures: opening.stateAfter.pressures,
        actCount: plan.actCount + 1,
        parentIdleActs: plan.idleActs,
        hasCheckOffer: false,
        moveDelivered: false,
        ancestorMoveDelivered: false,
        pendingMoveOffer: false,
      });
      assert.deepEqual(direction, { kind: "world_resolves", threadId: "thread:1" });
      return direction;
    };

    // Valid player choice: explicit close + finaleHow, immediate card choice, no notice.
    const opening = openingFor();
    const direction = selectWorldResolves(opening);
    const how = "You refuse and walk away with the disc.";
    const playerChoiceTurn = beta13ActTurn(opening, {
      direction,
      raw: { closedThreads: ["thread:1"], finaleHow: how, recap: "Recap not used." },
    });
    assert.equal(playerChoiceTurn.chapterEnd, 1);
    assert.equal(playerChoiceTurn.chapterCard.choice, how);
    assert.equal(playerChoiceTurn.stateAfter.plan.pendingChapterEnd, null);
    assert.equal(playerChoiceTurn.stateAfter.plan.closeHow, null);
    assertBackupAcceptsAndRemaps([opening, playerChoiceTurn], (remappedTurns) => {
      assert.equal(remappedTurns[1].direction.kind, "world_resolves");
      assert.equal(remappedTurns[1].chapterCard.choice, how);
      assert.equal(remappedTurns[1].chapterCard.storyEnd, false);
    });

    // Valid world close: choice null on world-close card.
    const worldCloseTurn = beta13ActTurn(opening, { direction, raw: {} });
    assert.equal(worldCloseTurn.chapterCard.choice, null);
    assertBackupAcceptsAndRemaps([opening, worldCloseTurn], (remappedTurns) => {
      assert.equal(remappedTurns[1].chapterCard.choice, null);
    });

    // Final chapter cards (storyEnd true) with player choice or world close also round-trip.
    for (const playerBranch of [true, false]) {
      const finalOpening = openingFor(false, true);
      const finalDir = selectWorldResolves(finalOpening);
      const finalTurn = beta13ActTurn(finalOpening, {
        direction: finalDir,
        raw: playerBranch ? { closedThreads: ["thread:1"], finaleHow: "Final choice." } : {},
      });
      assert.equal(finalTurn.chapterCard.storyEnd, true);
      assert.equal(storyEnded(finalTurn.stateAfter.plan), true);
      assert.equal(finalTurn.chapterCard.choice, playerBranch ? "Final choice." : null);
      assertBackupAcceptsAndRemaps([finalOpening, finalTurn], (remappedTurns) => {
        assert.equal(remappedTurns[1].chapterCard.storyEnd, true);
        assert.equal(remappedTurns[1].chapterCard.choice, playerBranch ? "Final choice." : null);
      });
    }

    // Invalid variants refused by backup.
    const forgedOnWorldClose = structuredClone(backupFor([opening, worldCloseTurn]));
    forgedOnWorldClose.turns[1].chapterCard.choice = "Forged on a world close.";
    assert.equal(validateBackupEnvelope(forgedOnWorldClose, { sha256 }).ok, false);
    // A null choice card is a valid world-close style card and still validates.
    assertBackupAcceptsAndRemaps(
      [opening, { ...playerChoiceTurn, chapterCard: { ...playerChoiceTurn.chapterCard, choice: null } }],
      () => {},
    );

    const noExplicitClose = structuredClone(playerChoiceTurn);
    noExplicitClose.operations.threads.closed = [];
    assertBackupRefuses([opening, noExplicitClose], "chapterCard.choice_world_resolves");

    const withPendingEnd = structuredClone(playerChoiceTurn);
    withPendingEnd.stateAfter.plan.pendingChapterEnd = "thread:1";
    assertBackupRefuses([opening, withPendingEnd], "chapterCard.choice_world_resolves");

    const blankChoice = structuredClone(playerChoiceTurn);
    blankChoice.chapterCard.choice = "   ";
    assertBackupRefuses([opening, blankChoice]);

    const badStoryEnd = structuredClone(playerChoiceTurn);
    badStoryEnd.chapterCard.storyEnd = !badStoryEnd.chapterCard.storyEnd;
    assertBackupRefuses([opening, badStoryEnd]);

    const badChapter = structuredClone(playerChoiceTurn);
    badChapter.chapterCard.chapter = playerChoiceTurn.chapterEnd + 1;
    assertBackupRefuses([opening, badChapter]);

    const wrongMainOpening = beta13Opening({
      stage: "finale",
      actCount: idleMode ? 34 : 41,
      stageAct: 22,
      conclusionDeliveredAct: 22,
      closingDirectionAct: 30,
      finaleIdleActs: idleMode ? 4 : 0,
    });
    wrongMainOpening.stateAfter.plan.threads = [
      { ...wrongMainOpening.stateAfter.plan.threads[0], id: "thread:2" },
    ];
    wrongMainOpening.stateAfter.counters.thread = 2;
    assertBackupRefuses([wrongMainOpening, playerChoiceTurn]);
  }
});

test("backup validation accepts figure assets with framing, refuses invalid framing, and remap preserves it", () => {
  const { openingTurn, actTurn } = buildFixture();
  const npcId = openingTurn.stateAfter.npcs[0]?.id;
  assert.ok(npcId, "fixture opening has an NPC");
  const headAssetId = "aaaaaaaa-1111-4111-8111-111111111111";
  const figureAssetId = "bbbbbbbb-2222-4222-8222-222222222222";
  const artTurnId = TURN_IDS[1];
  const art = {
    assets: [
      {
        id: headAssetId,
        kind: "portrait",
        path: campaignArtFilePath(CAMPAIGN_ID, headAssetId, "image/png"),
        mime: "image/png",
        width: 768,
        height: 960,
        sourceTurnId: artTurnId,
      },
      {
        id: figureAssetId,
        kind: "figure",
        framing: "full-body",
        path: campaignArtFilePath(CAMPAIGN_ID, figureAssetId, "image/png"),
        mime: "image/png",
        width: 768,
        height: 1344,
        sourceTurnId: artTurnId,
      },
    ],
    assignments: [
      { assetId: headAssetId, target: { kind: "person", id: npcId }, atTurnId: artTurnId },
      { assetId: figureAssetId, target: { kind: "person", id: npcId }, atTurnId: artTurnId },
    ],
  };
  const envelope = buildBackupEnvelope({
    campaign: { ...campaignDoc(), art },
    progress: progressFor([openingTurn, actTurn]),
    turns: [openingTurn, actTurn],
    exportedAt: NOW,
    includeArt: true,
  });
  const validated = validateBackupEnvelope(envelope, { sha256 });
  assert.equal(validated.ok, true, JSON.stringify(validated.ok ? null : validated.errors));
  const validatedFigure = validated.value.campaign.art.assets.find((entry) => entry.id === figureAssetId);
  assert.equal(validatedFigure.kind, "figure");
  assert.equal(validatedFigure.framing, "full-body");

  // A figure without a framing, or a portrait carrying one, is refused.
  const noFraming = structuredClone(envelope);
  delete noFraming.campaign.art.assets[1].framing;
  assert.equal(validateBackupEnvelope(noFraming, { sha256 }).ok, false);
  const portraitFraming = structuredClone(envelope);
  portraitFraming.campaign.art.assets[0].framing = "three-quarter";
  assert.equal(validateBackupEnvelope(portraitFraming, { sha256 }).ok, false);
  // A figure assigned to a place target is refused.
  const figureToPlace = structuredClone(envelope);
  figureToPlace.campaign.art.assignments[1].target = {
    kind: "place",
    placeKey: "river dock",
  };
  assert.equal(validateBackupEnvelope(figureToPlace, { sha256 }).ok, false);

  // remapBackup preserves framing and remaps paths and Turn references.
  let nextTurn = 0;
  const remapped = remapBackup(validated.value, {
    newCampaignId: "tavola:campaign:00000000-0000-4000-8000-000000000002",
    newTurnId: () => `tavola:turn:00000000-0000-4000-8000-${String(900 + (nextTurn += 1)).padStart(12, "0")}`,
    now: NOW,
  });
  const remappedFigure = remapped.campaign.art.assets.find((entry) => entry.id === figureAssetId);
  assert.equal(remappedFigure.kind, "figure");
  assert.equal(remappedFigure.framing, "full-body");
  assert.equal(remappedFigure.sourceTurnId, remapped.turns[1].id);
  assert.equal(remappedFigure.path, campaignArtFilePath(remapped.campaign.id, figureAssetId, "image/png"));
  const remappedAssignment = remapped.campaign.art.assignments.find(
    (entry) => entry.assetId === figureAssetId,
  );
  assert.equal(remappedAssignment.atTurnId, remapped.turns[1].id);
  assert.deepEqual(remappedAssignment.target, { kind: "person", id: npcId });
});
