import test from "node:test";
import assert from "node:assert/strict";
import { SAVE_VERSION } from "../src/core/save-version.ts";
import { createHash } from "node:crypto";
import {
  DEFAULT_OPENING_PLAN,
  checkTierFields,
  openingOutcome,
  actOutcome,
  rollOutcome,
} from "./core-helpers.mjs";
import { applyCorrection, canonicalizeCorrectionEdits } from "../src/core/correction.ts";
import { reduceSnapshotResponse } from "../src/core/reducer.ts";
import { reduceBackOffResponse } from "../src/core/check-turns.ts";
import { CHECK_TIER_TABLE, checkIdFor, rollCheck } from "../src/core/check.ts";
import { createEmptyWorldSnapshot } from "../src/core/world.ts";
import { validateTurnDocument } from "../src/core/turn.ts";
import {
  NPC_TEXT_FIELDS,
  NPC_TEXT_LIMITS,
  PROBE_LIMITS,
  QUEST_STATUSES,
  QUEST_TEXT_FIELDS,
  QUEST_TEXT_LIMITS,
} from "../src/core/limits.ts";
import { isClosedQuestStatus, isLivePressureStatus, isOpenQuestStatus } from "../src/core/transitions.ts";
import { cloneWorldPlan } from "../src/core/arcs.ts";
import { escapePatternText } from "../src/core/text.ts";
import { numericIdSuffix } from "../src/core/ids.ts";
import { contactMatchesNpc } from "../src/core/cast.ts";

const SEED = "0123456789abcdef0123456789abcdef";
const RNG = "aaaaaaaaaaaa1111bbbbbbbbbbbb2222";
const RNG2 = "cccccccccccc3333dddddddddddd4444";
const NOW = "2026-12-15T00:00:00.000Z";
const sha256 = (value) => createHash("sha256").update(value).digest("hex");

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

function opening() {
  const outcome = openingOutcome({
    raw: records({
      scene: { location: "River dock", present: ["new:npc:0"] },
      npcs: [{ op: "create", ref: "new:npc:0", name: "Ferryman", knownToPlayer: true }],
    }),
    probeId: "req-open",
    rngKey: RNG,
    parent: createEmptyWorldSnapshot({ rngKey: RNG, storyPoint: 1, rulesVersion: SAVE_VERSION }),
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
  assert.equal(outcome.ok, true, JSON.stringify(outcome));
  return outcome;
}

test("records operations apply in order with local refs and inherited parent state", () => {
  const open = opening();
  const act = actOutcome({
    raw: records({
      scene: { location: "Gate", present: ["player", "new:npc:0"] },
      npcs: [{ op: "create", ref: "new:npc:0", name: "Warden", knownToPlayer: true, role: "Official" }],
      quests: [
        {
          op: "create",
          ref: "new:quest:0",
          title: "Open the gate",
          kind: "side",
          objective: "Find the lever.",
          giver: "new:npc:0",
          involved: ["new:npc:0"],
        },
      ],
      facts: [{ op: "add", text: "The Warden has the key.", kind: "possession", about: "new:npc:0" }],
      pressures: [{ id: "pressure:1", status: "dormant" }],
    }),
    probeId: "req-act",
    rngKey: RNG2,
    parent: open.snapshot,
    storyPoint: 2,
    rulesVersion: SAVE_VERSION,
    seed: SEED,
    sha256,
  });
  assert.equal(act.ok, true, JSON.stringify(act));
  assert.equal(act.snapshot.npcs.length, 2);
  assert.equal(act.snapshot.quests[0].giverId, "npc:2");
  assert.equal(act.snapshot.facts[0].aboutId, "npc:2");
  assert.equal(act.snapshot.pressures[0].status, "dormant");
  assert.equal(act.snapshot.scene.location, "Gate");
  assert.equal(act.snapshot.storyPoint, 2);
  assert.equal(act.snapshot.rngKey, RNG2);
});

test("pressure creation on an act is dropped with a notice while the rest commits", () => {
  const open = opening();
  const act = actOutcome({
    raw: records({
      pressures: [
        {
          op: "create",
          ref: "new:pressure:0",
          name: "New pressure",
          goal: "Goal",
          nextMove: "Move",
          sign: "Sign",
          consequence: "Consequence",
        },
      ],
      facts: [{ op: "add", text: "A small fact." }],
    }),
    probeId: "req-act",
    rngKey: RNG2,
    parent: open.snapshot,
    storyPoint: 2,
    rulesVersion: SAVE_VERSION,
    seed: SEED,
    sha256,
  });
  assert.equal(act.ok, true);
  assert.equal(act.snapshot.pressures.length, 1);
  assert.equal(act.snapshot.facts.length, 1);
  assert.ok(
    act.notices.some(
      (notice) => notice.code === "records_item_dropped" && notice.path === "records.pressures[0]",
    ),
  );
});

test("optional refs drop while required refs and protected fields reject the item", () => {
  const open = opening();
  const act = actOutcome({
    raw: records({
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
      facts: [
        { op: "add", text: "Bad target.", about: "npc:99" },
        { op: "add", text: "Good fact." },
      ],
      npcs: [{ op: "update", id: "npc:1", changes: { summary: "Updated." }, clock: 9 }],
    }),
    probeId: "req-act",
    rngKey: RNG2,
    parent: open.snapshot,
    storyPoint: 2,
    rulesVersion: SAVE_VERSION,
    seed: SEED,
    sha256,
  });
  assert.equal(act.ok, true);
  assert.equal(act.snapshot.quests.length, 1);
  assert.equal(act.snapshot.quests[0].giverId, undefined);
  assert.equal(act.snapshot.facts.length, 2);
  assert.equal(act.snapshot.facts[0].aboutId, undefined);
  assert.equal(act.snapshot.facts[1].text, "Good fact.");
  assert.equal(act.snapshot.npcs[0].summary, undefined);
  assert.ok(act.notices.some((notice) => notice.path === "records.npcs[0]"));
});

test("empty reduction succeeds for every Turn kind and advances code-owned effects", () => {
  const open = opening();
  const offer = checkTierFields("risky", { stake: "Try", onMiss: "Miss" });
  const pendingCheck = {
    id: checkIdFor(2, RNG2),
    rulesVersion: SAVE_VERSION,
    storyPoint: 2,
    offer,
    result: rollCheck({ seed: SEED, checkId: checkIdFor(2, RNG2), offer, sha256 }),
  };
  const empty = {
    recap: "",
    suggestions: [],
    usedComplication: false,
    changes: {
      npcs: [],
      quests: [],
      facts: [],
      pressures: [],
      threads: { advanced: [], closed: [] },
    },
  };
  const openingEmpty = reduceSnapshotResponse(
    { ...empty, changes: { ...empty.changes, scene: { location: "Location not recorded" } } },
    {
      kind: "opening",
      rngKey: RNG,
      parent: createEmptyWorldSnapshot({ rngKey: RNG, storyPoint: 1, rulesVersion: SAVE_VERSION }),
      storyPoint: 1,
      rulesVersion: SAVE_VERSION,
      plan: DEFAULT_OPENING_PLAN,
    },
  );
  assert.equal(openingEmpty.ok, true);
  assert.equal(openingEmpty.snapshot.scene.location, "Location not recorded");

  const actEmpty = reduceSnapshotResponse(
    { ...empty, check: offer },
    {
      kind: "act",
      rngKey: RNG2,
      parent: open.snapshot,
      storyPoint: 2,
      rulesVersion: SAVE_VERSION,
      seed: SEED,
      sha256,
    },
  );
  assert.equal(actEmpty.ok, true);
  assert.equal(actEmpty.snapshot.storyPoint, 2);
  assert.equal(actEmpty.snapshot.rngKey, RNG2);
  assert.equal(actEmpty.snapshot.pendingCheck?.offer.stake, "Try");
  assert.equal(actEmpty.snapshot.pendingCheck?.id, checkIdFor(2, RNG2));
  assert.deepEqual(actEmpty.snapshot.carriedEvents, []);

  const rollParent = { ...actEmpty.snapshot };
  const rollEmpty = reduceSnapshotResponse(
    { ...empty, check: offer },
    {
      kind: "roll",
      rngKey: "11111111111111111111111111111111",
      parent: rollParent,
      storyPoint: 3,
      rulesVersion: SAVE_VERSION,
      seed: SEED,
      sha256,
      checkId: rollParent.pendingCheck.id,
    },
  );
  assert.equal(rollEmpty.ok, true);
  assert.equal(rollEmpty.snapshot.pendingCheck, null);

  const backOff = reduceBackOffResponse(empty, {
    rngKey: "22222222222222222222222222222222",
    parent: rollParent,
    storyPoint: 3,
    rulesVersion: SAVE_VERSION,
    checkId: rollParent.pendingCheck.id,
  });
  assert.equal(backOff.ok, true);
  assert.equal(backOff.snapshot.pendingCheck, null);
  void pendingCheck;
});

test("roll and backoff response checks are code-owned and copied", () => {
  const open = opening();
  const offer = checkTierFields("risky", { stake: "Force", onMiss: "Miss" });
  const act = actOutcome({
    raw: records(),
    probeId: "req-act",
    rngKey: RNG2,
    parent: open.snapshot,
    storyPoint: 2,
    rulesVersion: SAVE_VERSION,
    seed: SEED,
    sha256,
    decidedCheck: offer,
  });
  assert.equal(act.ok, true);
  const pending = act.snapshot.pendingCheck;
  const roll = rollOutcome({
    raw: records(),
    probeId: "req-roll",
    rngKey: "33333333333333333333333333333333",
    parent: act.snapshot,
    storyPoint: 3,
    rulesVersion: SAVE_VERSION,
    checkId: pending.id,
    seed: SEED,
    sha256,
  });
  assert.equal(roll.ok, true, JSON.stringify(roll));
  assert.equal(roll.response.check?.stake, "Force");
  assert.deepEqual(roll.roll.dice, pending.result.dice);
});

test("corrections validate allowlists, protected fields, and canonical edits", () => {
  const open = opening();
  const badTarget = applyCorrection(open.snapshot, [
    { kind: "npc", id: "npc:99", changes: { summary: "Nope." } },
  ]);
  assert.equal(badTarget.ok, false);
  const protectedEdit = applyCorrection(open.snapshot, [{ kind: "npc", id: "npc:1", changes: { clock: 4 } }]);
  assert.equal(protectedEdit.ok, false);
  const good = applyCorrection(open.snapshot, [
    { kind: "npc", id: "npc:1", changes: { summary: "Updated.", knownToPlayer: true } },
  ]);
  assert.equal(good.ok, true);
  assert.equal(good.snapshot.npcs[0].summary, "Updated.");
  assert.equal(good.snapshot.npcs[0].knownToPlayer, true);
  const parsed = canonicalizeCorrectionEdits([
    { kind: "scene", changes: { presentIds: ["player"] } },
    { kind: "npc", id: "npc:1", changes: { summary: "Updated." } },
  ]);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.edits[0].kind, "npc");
});

test("correction text limits count code points, so astral characters fit their field limit", () => {
  const open = opening();
  const atLimit = applyCorrection(open.snapshot, [
    { kind: "npc", id: "npc:1", changes: { name: "\u{1F600}".repeat(PROBE_LIMITS.nameMax) } },
  ]);
  assert.equal(atLimit.ok, true, JSON.stringify(atLimit));
  const overLimit = applyCorrection(open.snapshot, [
    { kind: "npc", id: "npc:1", changes: { name: "\u{1F600}".repeat(PROBE_LIMITS.nameMax + 1) } },
  ]);
  assert.equal(overLimit.ok, false);
  assert.ok(overLimit.errors.some((entry) => entry.code === "too_long"));
});

test("shared text limits, status predicates, and small helpers keep their contracts", () => {
  assert.deepEqual(NPC_TEXT_LIMITS, {
    name: PROBE_LIMITS.nameMax,
    role: PROBE_LIMITS.roleMax,
    summary: PROBE_LIMITS.summaryMax,
    appearance: PROBE_LIMITS.appearanceMax,
    speech: PROBE_LIMITS.speechMax,
    want: PROBE_LIMITS.wantMax,
    nextAction: PROBE_LIMITS.nextActionMax,
    status: PROBE_LIMITS.statusMax,
  });
  assert.deepEqual(QUEST_TEXT_LIMITS, {
    title: PROBE_LIMITS.questTitleMax,
    objective: PROBE_LIMITS.objectiveMax,
    stakes: PROBE_LIMITS.stakesMax,
  });
  assert.deepEqual([...NPC_TEXT_FIELDS], Object.keys(NPC_TEXT_LIMITS));
  assert.deepEqual([...QUEST_TEXT_FIELDS], Object.keys(QUEST_TEXT_LIMITS));

  for (const status of QUEST_STATUSES) {
    assert.equal(
      isOpenQuestStatus(status),
      status === "offered" || status === "active",
      `open status ${status}`,
    );
    assert.equal(
      isClosedQuestStatus(status),
      status === "resolved" || status === "failed" || status === "abandoned",
      `closed status ${status}`,
    );
    assert.notEqual(isOpenQuestStatus(status), isClosedQuestStatus(status));
  }
  assert.equal(isOpenQuestStatus("unknown"), false);
  assert.equal(isClosedQuestStatus("unknown"), false);
  assert.equal(isLivePressureStatus("active"), true);
  assert.equal(isLivePressureStatus("dormant"), true);
  assert.equal(isLivePressureStatus("triggered"), true);
  assert.equal(isLivePressureStatus("resolved"), false);

  assert.equal(escapePatternText("a+b.txt"), "a\\+b\\.txt");
  assert.equal(numericIdSuffix("npc:12"), 12);
  assert.equal(numericIdSuffix("npc:abc"), 0);
  assert.equal(numericIdSuffix(undefined), 0);
  const npc = { id: "npc:1", name: "Mara Quell" };
  assert.equal(contactMatchesNpc("Mara Quell at the dock", npc), true);
  assert.equal(contactMatchesNpc("mara", npc), false);
  assert.equal(contactMatchesNpc("NPC:1", npc), true);
  assert.equal(contactMatchesNpc("", npc), false);

  const plan = opening().snapshot.plan;
  const withCast = {
    ...plan,
    threads: [{ ...plan.threads[0], cast: [{ name: "Mara", reason: "Guide." }] }],
  };
  const cloned = cloneWorldPlan(withCast);
  assert.deepEqual(cloned, withCast);
  assert.notEqual(cloned, withCast);
  assert.notEqual(cloned.threads[0], withCast.threads[0]);
  assert.notEqual(cloned.threads[0].cast[0], withCast.threads[0].cast[0]);
});

test(`a correction Turn validates with schema ${SAVE_VERSION} timing and a null model`, () => {
  const open = opening();
  const snapshot = open.snapshot;
  const request = {
    kind: "correction",
    parentRequestId: "req-open",
    expectedHeadRequestId: "req-open",
    regenerateTargetRequestId: null,
    edits: [{ kind: "npc", id: "npc:1", changes: { summary: "Corrected." } }],
  };
  const turn = {
    schemaVersion: SAVE_VERSION,
    id: "tavola:turn:00000000-0000-4000-8000-000000000002",
    campaignId: "tavola:campaign:00000000-0000-4000-8000-000000000001",
    parentId: "tavola:turn:00000000-0000-4000-8000-000000000001",
    kind: "correction",
    requestId: "req-corr",
    requestHash: "a".repeat(64),
    request,
    storyPoint: snapshot.storyPoint,
    rulesVersion: SAVE_VERSION,
    response: { prose: "", recap: "Recap.", suggestions: [] },
    roll: null,
    backOff: null,
    move: null,
    operations: { npcs: [], quests: [], facts: [], pressures: [], threads: { advanced: [], closed: [] } },
    notices: [],
    model: null,
    records: null,
    checkDecision: null,
    planCall: null,
    push: null,
    direction: null,
    chapterEnd: null,
    chapterCard: null,
    chapterReplanCopy: null,
    timing: { requestedAt: NOW, startedAt: null, proseReadyAt: null },
    stateAfter: snapshot,
    createdAt: NOW,
  };
  const validated = validateTurnDocument(turn);
  assert.equal(validated.ok, true, JSON.stringify(validated));
  assert.equal(
    validateTurnDocument({
      ...turn,
      timing: { requestedAt: NOW, startedAt: NOW, proseReadyAt: NOW },
    }).ok,
    false,
  );
});
