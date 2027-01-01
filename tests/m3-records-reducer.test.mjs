import test from "node:test";
import assert from "node:assert/strict";
import { SAVE_VERSION } from "../src/core/save-version.ts";
import { assignRecordId, validateRecordsResponse } from "../src/core/response.ts";
import { existingFromSnapshot, reduceSnapshotResponse } from "../src/core/reducer.ts";
import { createEmptyWorldSnapshot, validateWorldSnapshot } from "../src/core/world.ts";
import {
  deriveReplanEligibility,
  narratorVisiblePlanThreads,
  parseReplanResponse,
  pressureFromDraft,
} from "../src/core/plan.ts";
import { CHECK_TIER_TABLE, checkIdFor, rollCheck } from "../src/core/check.ts";
import { fitSnapshotToBudget } from "../src/core/budget.ts";
import { canonicalJson, canonicalJsonLength, codePointLength } from "../src/core/canonical.ts";
import { validateTurnDocument } from "../src/core/turn.ts";
import { applyCorrection } from "../src/core/correction.ts";
import { isSayCommand } from "../src/core/text.ts";
import { sha256 } from "./hash.mjs";
import { actOutcome, checkTierFields, openingOutcome } from "./core-helpers.mjs";

const SEED = "0123456789abcdef0123456789abcdef";
const RNG = "aaaaaaaaaaaa1111bbbbbbbbbbbb2222";
const RNG2 = "cccccccccccc3333dddddddddddd4444";

function records(overrides = {}) {
  return {
    recap: "Rain falls.",
    usedComplication: false,
    scene: { location: "Dock", present: [] },
    npcs: [],
    quests: [],
    facts: [],
    pressures: [],
    suggestions: [],
    ...overrides,
  };
}

function planThread(id, overrides = {}) {
  return {
    id,
    title: `Thread ${id}`,
    objective: `Objective ${id}`,
    lead: `Lead ${id}`,
    contact: `Contact ${id}`,
    secret: `Secret ${id}`,
    turn: `Turn ${id}`,
    conclusion: `Conclusion ${id}`,
    stage: "open",
    stageAct: 0,
    lastPushAct: 0,
    conclusionDeliveredAct: 0,
    lastProgressStoryPoint: 0,
    lastProgressAct: 0,
    addedAct: 0,
    pushes: 0,
    inPlay: false,
    ...overrides,
  };
}

function baseParent(overrides = {}) {
  const snapshot = createEmptyWorldSnapshot({ rngKey: RNG, storyPoint: 5, rulesVersion: SAVE_VERSION });
  snapshot.counters = { npc: 0, quest: 10, pressure: 0, fact: 20, thread: 3 };
  snapshot.plan = {
    hook: "The locks stay shut.",
    opening: "Start at the dock.",
    threads: [planThread("thread:1"), planThread("thread:2"), planThread("thread:3")],
    idleActs: 1,
    actCount: 2,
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
  snapshot.scene = { location: "Dock", presentIds: ["player"] };
  return { ...snapshot, ...overrides };
}

function validateFor(parent, raw, options = {}) {
  const validation = validateRecordsResponse(raw, {
    probeId: options.probeId ?? "req-act",
    opening: options.opening ?? false,
    existing: existingFromSnapshot(parent),
    parentSceneLocation: parent.scene.location,
    parentTime: parent.time,
    playerName: options.playerName ?? "Mira",
    ...(options.checkPending !== undefined ? { checkPending: options.checkPending } : {}),
  });
  assert.equal(validation.ok, true, JSON.stringify(validation));
  return validation;
}

function reduceActRaw(parent, raw, options = {}) {
  const validation = validateFor(parent, raw, options);
  const reduced = reduceSnapshotResponse(validation.value, {
    kind: options.kind ?? "act",
    rngKey: options.rngKey ?? RNG2,
    parent,
    storyPoint: options.storyPoint ?? parent.storyPoint + 1,
    rulesVersion: SAVE_VERSION,
    seed: SEED,
    sha256,
    notices: validation.notices,
    ...(options.checkId !== undefined ? { checkId: options.checkId } : {}),
    ...(options.parentChapterReplanPressureId !== undefined
      ? { parentChapterReplanPressureId: options.parentChapterReplanPressureId }
      : {}),
    ...(options.plan !== undefined ? { plan: options.plan } : {}),
    ...(options.deliveredPushThreadId !== undefined
      ? { deliveredPushThreadId: options.deliveredPushThreadId }
      : {}),
    ...(options.direction !== undefined ? { direction: options.direction } : {}),
    ...(options.recordsFailed !== undefined ? { recordsFailed: options.recordsFailed } : {}),
    ...(options.regeneration !== undefined ? { regeneration: options.regeneration } : {}),
  });
  assert.equal(reduced.ok, true, JSON.stringify(reduced));
  return { reduced, validation };
}

// ---------------------------------------------------------------------------
// Records normalization (one parameterized suite)

test("spoken Say Ideas that start with ask, tell, or say keep Say", () => {
  const say = ["Tell me the way.", "Tell us the plan.", "Say: yes.", "Say the word?", "Say it plain: yes."];
  const commands = ["Tell you what.", "Ask Marsha your question.", "Say you want them.", "Ask the ferryman."];
  assert.deepEqual(say.map(isSayCommand), [false, false, false, false, false]);
  assert.deepEqual(commands.map(isSayCommand), [true, true, true, true]);
});

test("Records normalization applies bounded deterministic changes with GM-only notices", () => {
  const cases = [
    {
      name: "quest status synonym",
      raw: records({
        quests: [
          {
            op: "update",
            id: "quest:1",
            changes: { status: "In Progress" },
          },
        ],
      }),
      existing: { quests: { "quest:1": { status: "offered" } } },
      assert: (value, notices) => {
        assert.equal(value.changes.quests[0].changes.status, "active");
        assert.ok(notices.some((n) => n.code === "records_item_normalized" && n.path.includes("status")));
      },
    },
    {
      name: "pressure status synonym and same status no-op",
      raw: records({ pressures: [{ id: "pressure:1", status: "Paused" }] }),
      existing: { pressures: { "pressure:1": { status: "active" } } },
      assert: (value) => {
        assert.equal(value.changes.pressures[0].changes.status, "dormant");
      },
    },
    {
      name: "pressure status accepts the expected id key without a protected-field notice",
      raw: records({ pressures: [{ id: "pressure:1", status: "dormant", clock: 4 }] }),
      existing: { pressures: { "pressure:1": { status: "active" } } },
      assert: (value, notices) => {
        assert.equal(value.changes.pressures[0].changes.status, "dormant");
        assert.equal(
          notices.some((n) => n.path === "records.pressures[0].id"),
          false,
        );
        assert.ok(notices.some((n) => n.path === "records.pressures[0].clock"));
      },
    },
    {
      name: "Records cannot resolve a pressure",
      raw: records({ pressures: [{ id: "pressure:1", status: "resolved" }] }),
      existing: { pressures: { "pressure:1": { status: "active" } } },
      assert: (value, notices) => {
        assert.equal(value.changes.pressures.length, 0);
        assert.ok(
          notices.some(
            (n) =>
              n.code === "records_item_dropped" &&
              n.path === "records.pressures[0]" &&
              n.message === "Records cannot resolve a pressure.",
          ),
        );
      },
    },
    {
      name: "pressure resolve aliases normalize and drop",
      raw: records({ pressures: [{ id: "pressure:1", status: "done" }] }),
      existing: { pressures: { "pressure:1": { status: "active" } } },
      assert: (value, notices) => {
        assert.equal(value.changes.pressures.length, 0);
        assert.ok(
          notices.some(
            (n) => n.code === "records_item_normalized" && n.path === "records.pressures[0].status",
          ),
        );
        assert.ok(
          notices.some((n) => n.code === "records_item_dropped" && n.path === "records.pressures[0]"),
        );
      },
    },
    {
      name: "fact op alias and missing kind become scene",
      raw: records({
        facts: [
          { op: "new", text: "Rain on the quay.", kind: "weather" },
          { op: "delete", id: "fact:1" },
        ],
      }),
      existing: { facts: { "fact:1": { status: "active" } } },
      assert: (value, notices) => {
        assert.equal(value.changes.facts[0].op, "add");
        assert.equal(value.changes.facts[0].kind, "scene");
        assert.ok(notices.some((n) => n.code === "records_item_normalized" && n.path.endsWith(".kind")));
        assert.equal(value.changes.facts[1].op, "close");
      },
    },
    {
      name: "observed missing op creates validate npc, quest, and fact operations and bind present refs",
      raw: records({
        npcs: [
          {
            ref: "new:npc:1",
            name: "Blue-scarfed courier",
            knownToPlayer: false,
            description: "A courier in a blue scarf.",
          },
        ],
        quests: [
          {
            ref: "new:quest:1",
            title: "Read the notice",
            kind: "side",
            objective: "Read the fresh notice on the mast.",
            giver: "new:npc:1",
          },
        ],
        facts: [
          { text: "A fresh notice hangs on the mast.", kind: "scene" },
          { text: "Lily holds the warm packet.", kind: "possession" },
        ],
        scene: { location: "Dock", present: ["player", "new:npc:1"] },
      }),
      existing: { npcs: {}, quests: {} },
      assert: (value, notices) => {
        assert.deepEqual(
          value.changes.npcs.map((entry) => entry.op),
          ["create"],
        );
        assert.equal(value.changes.npcs[0].id, "tavola:npc:req-act:0");
        assert.deepEqual(
          value.changes.quests.map((entry) => entry.op),
          ["create"],
        );
        assert.equal(value.changes.quests[0].giver, "tavola:npc:req-act:0");
        assert.deepEqual(
          value.changes.facts.map((entry) => entry.op),
          ["add", "add"],
        );
        assert.deepEqual(
          value.changes.facts.map((entry) => entry.kind),
          ["scene", "possession"],
        );
        assert.deepEqual(value.changes.scene.present, ["player", "tavola:npc:req-act:0"]);
        for (const path of [
          "records.npcs[0].op",
          "records.quests[0].op",
          "records.facts[0].op",
          "records.facts[1].op",
        ]) {
          assert.ok(
            notices.some((n) => n.code === "records_item_normalized" && n.path === path),
            path,
          );
        }
      },
    },
    {
      name: "observed missing op shapes with invalid required fields or protected ids still drop safely",
      raw: records({
        npcs: [
          { ref: "new:npc:2", name: "   ", knownToPlayer: false },
          { id: "new:npc:3", name: "No create ref", knownToPlayer: false },
          { ref: "new:npc:4", name: "Protected id", knownToPlayer: false, id: "npc:1" },
        ],
        quests: [{ ref: "new:quest:2", name: "Wrong key", kind: "side", objective: "Missing title." }],
        facts: [
          { text: "   ", kind: "scene" },
          { op: "add", text: "Protected id.", kind: "scene", id: "new:fact:1" },
        ],
      }),
      existing: { npcs: {}, quests: {} },
      assert: (value, notices) => {
        assert.equal(value.changes.npcs.length, 0);
        assert.equal(value.changes.quests.length, 0);
        assert.equal(value.changes.facts.length, 0);
        for (const path of [
          "records.npcs[0]",
          "records.npcs[1]",
          "records.npcs[2]",
          "records.quests[0]",
          "records.facts[0]",
          "records.facts[1]",
        ]) {
          assert.ok(
            notices.some((n) => n.code === "records_item_dropped" && n.path === path),
            path,
          );
        }
        assert.ok(
          notices.some((n) => n.code === "records_item_normalized" && n.path === "records.npcs[0].op"),
        );
        assert.ok(
          notices.some((n) => n.code === "records_item_normalized" && n.path === "records.quests[0].op"),
        );
      },
    },
    {
      name: "retired fact kinds other and revelation become scene with a notice",
      raw: records({
        facts: [
          { op: "add", text: "One.", kind: "other" },
          { op: "add", text: "Two.", kind: "revelation" },
          { op: "add", text: "Three.", kind: "OTHER" },
        ],
      }),
      existing: {},
      assert: (value, notices) => {
        assert.deepEqual(
          value.changes.facts.map((fact) => fact.kind),
          ["scene", "scene", "scene"],
        );
        for (let index = 0; index < 3; index += 1) {
          assert.ok(
            notices.some(
              (n) => n.code === "records_item_normalized" && n.path === `records.facts[${index}].kind`,
            ),
            `fact ${index} notice`,
          );
        }
      },
    },
    {
      name: "long text word-boundary truncation",
      raw: records({
        npcs: [
          {
            op: "create",
            ref: "new:npc:0",
            name: "Ferryman",
            knownToPlayer: true,
            summary: `${"word ".repeat(150)}tail`,
          },
        ],
      }),
      existing: { npcs: {} },
      assert: (value, notices) => {
        assert.ok(value.changes.npcs[0].summary.length <= 600);
        assert.equal(value.changes.npcs[0].summary.endsWith("word…"), true);
        assert.ok(notices.some((n) => n.code === "records_item_normalized"));
      },
    },
    {
      name: "overlong Idea text cuts at a word boundary",
      raw: records({
        suggestions: [{ kind: "do", text: `${"step ".repeat(60)}tail` }],
      }),
      existing: {},
      assert: (value, notices) => {
        assert.equal(value.suggestions.length, 1);
        assert.ok(value.suggestions[0].text.length <= 240);
        assert.ok(
          notices.some(
            (notice) =>
              notice.code === "records_item_normalized" && notice.path === "records.suggestions[0].text",
          ),
        );
      },
    },
    {
      name: "overlong recap cuts at the last sentence end within the limit",
      raw: records({
        recap: `Tamsin reads the sketch. ${"Voss says the copies came from the same plate and cannot amend what is already nailed to the market board ".repeat(4)}`,
      }),
      existing: {},
      assert: (value, notices) => {
        assert.equal(value.recap, "Tamsin reads the sketch.");
        assert.ok(
          notices.some(
            (notice) =>
              notice.code === "records_item_normalized" &&
              notice.path === "records.recap" &&
              notice.message === "The recap was shortened to its code point limit.",
          ),
        );
      },
    },
    {
      name: "optional null omitted while required empty fails",
      raw: records({
        npcs: [
          {
            op: "create",
            ref: "new:npc:0",
            name: "Ferryman",
            knownToPlayer: true,
            role: null,
          },
          { op: "create", ref: "new:npc:1", name: "   ", knownToPlayer: true },
        ],
      }),
      existing: { npcs: {} },
      assert: (value, notices) => {
        assert.equal(value.changes.npcs.length, 1);
        assert.equal(value.changes.npcs[0].role, undefined);
        assert.ok(notices.some((n) => n.code === "records_item_dropped" && n.path === "records.npcs[1]"));
      },
    },
    {
      name: "player refs normalize aliases and PC name",
      raw: records({
        facts: [
          { op: "add", text: "You hold the key.", kind: "possession", about: "pc" },
          { op: "add", text: "Mira waits.", kind: "condition", about: "mira" },
          { op: "add", text: "You listen.", kind: "clue", about: "you" },
        ],
        scene: { location: "Dock", present: ["Mira", "player"] },
      }),
      existing: { npcs: {} },
      assert: (value, notices) => {
        assert.deepEqual(
          value.changes.facts.map((fact) => fact.about),
          ["player", "player", "player"],
        );
        assert.deepEqual(value.changes.scene.present, ["player", "player"]);
        assert.ok(notices.some((n) => n.path === "records.scene.present[0]"));
      },
    },
    {
      name: "local refs bind creates first independent of position",
      raw: records({
        quests: [
          {
            op: "update",
            id: "new:quest:5",
            changes: { status: "active", threadId: "thread:1" },
          },
          {
            op: "create",
            ref: "new:quest:5",
            title: "Find a boat",
            kind: "side",
            objective: "Cross the river.",
            giver: "new:npc:7",
          },
        ],
        npcs: [{ op: "create", ref: "new:npc:7", name: "Ferryman", knownToPlayer: true }],
      }),
      existing: { npcs: {}, quests: {} },
      assert: (value) => {
        assert.equal(value.changes.quests[0].op, "create");
        assert.equal(value.changes.quests[1].op, "update");
        assert.equal(value.changes.quests[0].giver, "tavola:npc:req-act:0");
        assert.equal(value.changes.quests[1].id, value.changes.quests[0].id);
      },
    },
    {
      name: "bare numeric NPC update id maps only to the exact existing id",
      raw: records({
        npcs: [{ op: "update", id: 2, changes: { nextAction: "Closes in." } }],
      }),
      existing: { npcs: { "npc:1": { status: "active" }, "npc:2": { status: "active" } } },
      assert: (value, notices) => {
        assert.equal(value.changes.npcs[0].id, "npc:2");
        assert.equal(value.changes.npcs[0].changes.nextAction, "Closes in.");
        assert.ok(
          notices.some((n) => n.code === "records_item_normalized" && n.path === "records.npcs[0].id"),
        );
      },
    },
    {
      name: "bare numeric quest update and fact close ids map only to exact existing ids",
      raw: records({
        quests: [{ op: "update", id: 2, changes: { title: "New title" } }],
        facts: [{ op: "close", id: 10 }],
      }),
      existing: {
        quests: { "quest:2": { status: "offered" } },
        facts: { "fact:10": { status: "active" } },
      },
      assert: (value, notices) => {
        assert.equal(value.changes.quests[0].id, "quest:2");
        assert.equal(value.changes.quests[0].changes.title, "New title");
        assert.deepEqual(value.changes.facts, [{ op: "close", id: "fact:10" }]);
        for (const path of ["records.quests[0].id", "records.facts[0].id"]) {
          assert.ok(
            notices.some((n) => n.code === "records_item_normalized" && n.path === path),
            path,
          );
        }
      },
    },
    {
      name: "bare numeric ids with no exact existing target still drop",
      raw: records({
        npcs: [{ op: "update", id: 7, changes: { nextAction: "Closes in." } }],
        quests: [{ op: "update", id: 4, changes: { status: "active" } }],
        facts: [
          { op: "close", id: 99 },
          { op: "close", id: "10" },
          { op: "close", id: 1000000 },
          { op: "close", id: 2.5 },
          { op: "close", id: -1 },
        ],
      }),
      existing: {
        npcs: { "npc:2": { status: "active" } },
        quests: { "quest:2": { status: "offered" } },
        facts: { "fact:10": { status: "active" } },
      },
      assert: (value, notices) => {
        assert.equal(value.changes.npcs.length, 0);
        assert.equal(value.changes.quests.length, 0);
        assert.equal(value.changes.facts.length, 0);
        for (const path of [
          "records.npcs[0]",
          "records.quests[0]",
          "records.facts[0]",
          "records.facts[1]",
          "records.facts[2]",
          "records.facts[3]",
          "records.facts[4]",
        ]) {
          assert.ok(
            notices.some((n) => n.code === "records_item_dropped" && n.path === path),
            path,
          );
        }
        assert.equal(
          notices.some((n) => n.code === "records_item_normalized" && n.path.endsWith(".id")),
          false,
        );
      },
    },
    {
      name: "about object with a single id unwraps only to an exact valid reference",
      raw: records({
        facts: [
          { op: "add", text: "Clue one.", kind: "clue", about: { id: "npc:2" } },
          { op: "add", text: "Clue two.", kind: "clue", about: { id: "npc:99" } },
          { op: "add", text: "Clue three.", kind: "clue", about: { id: "npc:2", name: "Lantern man" } },
        ],
      }),
      existing: { npcs: { "npc:2": { status: "active" } } },
      assert: (value, notices) => {
        assert.equal(value.changes.facts[0].about, "npc:2");
        assert.equal(value.changes.facts[1].about, undefined);
        assert.equal(value.changes.facts[2].about, undefined);
        assert.ok(
          notices.some((n) => n.code === "records_item_normalized" && n.path === "records.facts[0].about"),
        );
        for (const path of ["records.facts[1].about", "records.facts[2].about"]) {
          assert.ok(
            notices.some((n) => n.code === "records_item_dropped" && n.path === path),
            path,
          );
          assert.equal(
            notices.some((n) => n.code === "records_item_normalized" && n.path === path),
            false,
            path,
          );
        }
      },
    },
    {
      name: "duplicate local refs fail the creates",
      raw: records({
        npcs: [
          { op: "create", ref: "new:npc:0", name: "One", knownToPlayer: true },
          { op: "create", ref: "new:npc:0", name: "Two", knownToPlayer: true },
        ],
      }),
      existing: { npcs: {} },
      assert: (value, notices) => {
        assert.equal(value.changes.npcs.length, 0);
        assert.ok(notices.some((n) => n.code === "records_item_dropped"));
      },
    },
    {
      name: "protected change keys are stripped and empty updates drop",
      raw: records({
        quests: [
          {
            op: "update",
            id: "quest:1",
            changes: { clock: 4, title: "New title" },
          },
          { op: "update", id: "quest:1", changes: { seed: "bad" } },
        ],
      }),
      existing: { quests: { "quest:1": { status: "active" } } },
      assert: (value, notices) => {
        assert.equal(value.changes.quests.length, 1);
        assert.equal(value.changes.quests[0].changes.title, "New title");
        assert.ok(notices.some((n) => n.code === "records_item_normalized" && n.path.endsWith(".clock")));
        assert.ok(notices.some((n) => n.code === "records_item_dropped"));
      },
    },
    {
      name: "unknown top-level key is dropped with notice",
      raw: { ...records(), extra: true },
      existing: {},
      assert: (_value, notices) => {
        assert.ok(notices.some((n) => n.path === "records.extra"));
      },
    },
    {
      name: "Say quotes stripped and command becomes Do",
      raw: records({
        suggestions: [
          { kind: "Say", text: '"The locks close at dusk."' },
          { kind: "say", text: "tell the ferryman the truth" },
        ],
      }),
      existing: {},
      assert: (value, notices) => {
        assert.deepEqual(value.suggestions, [
          { kind: "say", text: "The locks close at dusk." },
          { kind: "do", text: "tell the ferryman the truth" },
        ]);
        assert.ok(notices.some((n) => n.code === "records_item_normalized"));
      },
    },
    {
      name: "Idea kind falls back to op say or do and other invalid shapes drop",
      raw: records({
        suggestions: [
          { op: " Say ", text: "The locks close at dusk." },
          { kind: "maybe", op: "DO", text: "Pull the rope." },
          { op: "try", text: "No mapping." },
          { text: "No op either." },
        ],
      }),
      existing: {},
      assert: (value, notices) => {
        assert.deepEqual(value.suggestions, [
          { kind: "say", text: "The locks close at dusk." },
          { kind: "do", text: "Pull the rope." },
        ]);
        for (const path of ["records.suggestions[0].kind", "records.suggestions[1].kind"]) {
          assert.ok(
            notices.some((n) => n.code === "records_item_normalized" && n.path === path),
            path,
          );
        }
        for (const path of ["records.suggestions[2]", "records.suggestions[3]"]) {
          assert.ok(
            notices.some((n) => n.code === "records_item_dropped" && n.path === path),
            path,
          );
        }
      },
    },
    {
      name: "check-offer Ideas drop in code",
      raw: records({ suggestions: [{ kind: "do", text: "Wait." }] }),
      existing: {},
      options: { checkPending: true },
      assert: (value, notices) => {
        assert.deepEqual(value.suggestions, []);
        assert.ok(notices.some((n) => n.code === "records_item_normalized"));
      },
    },
    {
      name: "quoted-empty Say Ideas drop with the normal drop notice",
      raw: records({
        suggestions: [
          { kind: "say", text: '""' },
          { kind: "say", text: "\u201c\u201d" },
          { kind: "say", text: '"Valid line."' },
        ],
      }),
      existing: {},
      assert: (value, notices) => {
        assert.deepEqual(value.suggestions, [{ kind: "say", text: "Valid line." }]);
        assert.ok(
          notices.some((n) => n.code === "records_item_dropped" && n.path === "records.suggestions[0]"),
        );
        assert.ok(
          notices.some((n) => n.code === "records_item_dropped" && n.path === "records.suggestions[1]"),
        );
        assert.equal(
          notices.some((n) => n.code === "records_item_dropped" && n.path === "records.suggestions[2]"),
          false,
        );
      },
    },
    {
      name: "plain-text Say: and Do: Ideas are accepted and bad strings drop",
      raw: records({
        suggestions: [
          'Say: "Hello there."',
          "Do: Cross the quay.",
          "say: Lowercase prefix.",
          "Whisper: Not an Idea.",
          "Say:   ",
        ],
      }),
      existing: {},
      assert: (value, notices) => {
        assert.deepEqual(value.suggestions, [
          { kind: "say", text: "Hello there." },
          { kind: "do", text: "Cross the quay." },
          { kind: "say", text: "Lowercase prefix." },
        ]);
        for (const index of [0, 1, 2]) {
          assert.ok(
            notices.some(
              (n) => n.code === "records_item_normalized" && n.path === `records.suggestions[${index}]`,
            ),
          );
        }
        for (const index of [3, 4]) {
          assert.ok(
            notices.some(
              (n) => n.code === "records_item_dropped" && n.path === `records.suggestions[${index}]`,
            ),
          );
        }
      },
    },
    {
      name: "Idea labels strip from object and plain-text forms with normalized notices",
      raw: records({
        suggestions: [
          { kind: "say", text: 'Say Idea: "The tide turns."' },
          { kind: "do", text: "do: Cross the quay." },
          "Do Idea: Stride up the steps.",
        ],
      }),
      existing: {},
      assert: (value, notices) => {
        assert.deepEqual(value.suggestions, [
          { kind: "say", text: "The tide turns." },
          { kind: "do", text: "Cross the quay." },
          { kind: "do", text: "Stride up the steps." },
        ]);
        for (const index of [0, 1, 2]) {
          assert.ok(
            notices.some(
              (n) =>
                n.code === "records_item_normalized" &&
                n.path === `records.suggestions[${index}].text` &&
                n.message === "An Idea label was removed from the text.",
            ),
            `label notice ${index}`,
          );
        }
      },
    },
    {
      name: "repeated, mixed, quoted, and cross-kind Idea labels set kind and strip text",
      raw: records({
        suggestions: [
          { kind: "say", text: "Say: Do Idea: I draw my knife." },
          { kind: "do", text: "SAY IDEA: The keeper knows the way." },
          { kind: "say", text: '"Do Idea: I step back."' },
        ],
      }),
      existing: {},
      assert: (value, notices) => {
        assert.deepEqual(value.suggestions, [
          { kind: "do", text: "I draw my knife." },
          { kind: "say", text: "The keeper knows the way." },
          { kind: "do", text: "I step back." },
        ]);
        for (const index of [0, 1, 2]) {
          assert.ok(
            notices.some(
              (n) =>
                n.code === "records_item_normalized" &&
                n.path === `records.suggestions[${index}].text` &&
                n.message === "An Idea label was removed from the text.",
            ),
            `label notice ${index}`,
          );
        }
      },
    },
    {
      name: "plain-text Idea labels strip case-insensitively and from inside one wrapping quote pair",
      raw: records({
        suggestions: [
          'Say: "Do Idea: I wait by the door."',
          '"Say Idea: The rope is loose."',
          "say idea: Lowercase plain label.",
        ],
      }),
      existing: {},
      assert: (value, notices) => {
        assert.deepEqual(value.suggestions, [
          { kind: "do", text: "I wait by the door." },
          { kind: "say", text: "The rope is loose." },
          { kind: "say", text: "Lowercase plain label." },
        ]);
        for (const index of [0, 1, 2]) {
          assert.ok(
            notices.some(
              (n) =>
                n.code === "records_item_normalized" &&
                n.path === `records.suggestions[${index}].text` &&
                n.message === "An Idea label was removed from the text.",
            ),
            `label notice ${index}`,
          );
        }
      },
    },
    {
      name: "label-only Ideas drop with normalized label notices",
      raw: records({
        suggestions: [{ kind: "say", text: "Say Idea:" }, { kind: "do", text: '"Do Idea:"' }, "Do Idea:   "],
      }),
      existing: {},
      assert: (value, notices) => {
        assert.deepEqual(value.suggestions, []);
        for (const index of [0, 1, 2]) {
          assert.ok(
            notices.some(
              (n) => n.code === "records_item_dropped" && n.path === `records.suggestions[${index}]`,
            ),
            `drop notice ${index}`,
          );
          assert.ok(
            notices.some(
              (n) =>
                n.code === "records_item_normalized" &&
                n.path === `records.suggestions[${index}].text` &&
                n.message === "An Idea label was removed from the text.",
            ),
            `label notice ${index}`,
          );
        }
      },
    },
    {
      name: "finaleHow is optional, trimmed, bounded, and empty values omit",
      raw: { ...records({ finaleHow: "  You spared the heir.  " }), finaleHow: "  You spared the heir.  " },
      existing: {},
      assert: (value) => {
        assert.equal(value.finaleHow, "You spared the heir.");
      },
    },
    {
      name: "finaleHow over the limit shortens and empty values omit",
      raw: { ...records(), finaleHow: "x".repeat(260) },
      existing: {},
      assert: (value, notices) => {
        assert.equal(typeof value.finaleHow, "string");
        assert.ok(value.finaleHow.length <= 200);
        assert.ok(
          notices.some((n) => n.code === "records_item_normalized" && n.path === "records.finaleHow"),
        );
      },
    },
    {
      name: "empty or non-string finaleHow is omitted",
      raw: { ...records(), finaleHow: "   " },
      existing: {},
      assert: (value, notices) => {
        assert.equal("finaleHow" in value, false);
        assert.ok(notices.some((n) => n.path === "records.finaleHow"));
      },
    },
    {
      name: "bare numeric thread ids normalize only when the exact thread exists",
      raw: records({
        advanced: ["2"],
        closedThreads: ["2", 2, "4", "thread:2"],
        quests: [
          {
            op: "create",
            ref: "new:quest:1",
            title: "Linked",
            kind: "side",
            objective: "Try.",
            threadId: "2",
          },
        ],
      }),
      existing: { quests: {}, threads: { "thread:2": {} } },
      assert: (value, notices) => {
        assert.deepEqual(value.changes.threads.advanced, ["thread:2"]);
        assert.deepEqual(value.changes.threads.closed, ["thread:2"]);
        assert.equal(value.changes.quests[0].threadId, "thread:2");
        for (const path of [
          "records.advanced[0]",
          "records.closedThreads[0]",
          "records.closedThreads[1]",
          "records.quests[0].threadId",
        ]) {
          assert.ok(
            notices.some((n) => n.code === "records_item_normalized" && n.path === path),
            path,
          );
        }
        assert.ok(
          notices.some((n) => n.code === "records_item_dropped" && n.path === "records.closedThreads[2]"),
        );
      },
    },
  ];
  for (const entry of cases) {
    const validation = validateRecordsResponse(entry.raw, {
      probeId: "req-act",
      opening: false,
      existing: entry.existing,
      playerName: "Mira",
      ...(entry.options ?? {}),
    });
    assert.equal(validation.ok, true, entry.name);
    entry.assert(validation.value, validation.notices);
  }
});

// ---------------------------------------------------------------------------
// Reducer transition table

test("reducer transition table covers progress, closures, counters, Leads, pushes, facts, and failures", () => {
  const rows = [
    {
      name: "main advanced progress resets idle, sets progress and inPlay, and creates one fallback Lead",
      build: () => baseParent(),
      raw: records({ advanced: ["thread:1"] }),
      reduce: {},
      check: (result, parent) => {
        const snapshot = result.snapshot;
        const thread = snapshot.plan.threads[0];
        assert.equal(thread.lastProgressStoryPoint, parent.storyPoint + 1);
        assert.equal(thread.lastProgressAct, 3);
        assert.equal(thread.pushes, 0);
        assert.equal(thread.inPlay, true);
        assert.equal(snapshot.plan.idleActs, 0);
        assert.equal(snapshot.plan.actCount, 3);
        assert.deepEqual(result.operations.threads.advanced, ["thread:1"]);
        const leads = snapshot.quests.filter(
          (quest) => quest.threadId === "thread:1" && quest.status === "offered",
        );
        assert.equal(leads.length, 1);
        assert.equal(leads[0].title, "Thread thread:1");
        assert.equal(leads[0].objective, "Objective thread:1");
        const op = result.operations.quests.find(
          (entry) => entry.op === "create" && entry.origin === "thread_progress",
        );
        assert.ok(op);
        assert.equal(op.threadId, "thread:1");
      },
    },
    {
      name: "side advanced progresses the side thread and skips threads with open linked quests for the Lead",
      build: () => {
        const parent = baseParent();
        parent.quests = [
          {
            id: "quest:1",
            title: "Existing lead",
            kind: "side",
            status: "offered",
            objective: "Follow it.",
            involvedIds: [],
            threadId: "thread:1",
            due: null,
            dueShownStoryPoint: null,
          },
        ];
        return parent;
      },
      raw: records({ advanced: ["thread:2"] }),
      reduce: {},
      check: (result) => {
        const snapshot = result.snapshot;
        assert.equal(snapshot.plan.threads[1].inPlay, true);
        assert.equal(snapshot.plan.threads[1].lastProgressAct, 3);
        assert.equal(snapshot.plan.threads[0].lastProgressAct, 0);
        const newLead = snapshot.quests.find((quest) => quest.id === "quest:11");
        assert.equal(newLead.threadId, "thread:2");
        assert.equal(
          snapshot.quests.some((quest) => quest.id === "quest:1"),
          true,
        );
      },
    },
    {
      name: "unknown and duplicate ids drop, and a cold id is valid and resets",
      build: () => {
        const parent = baseParent();
        parent.plan.threads[1].pushes = 2;
        return parent;
      },
      raw: records({ advanced: ["thread:99", "thread:2", "thread:2"], closedThreads: ["thread:98"] }),
      reduce: {},
      check: (result) => {
        const snapshot = result.snapshot;
        assert.equal(snapshot.plan.threads[1].pushes, 0);
        assert.equal(snapshot.plan.threads[1].inPlay, true);
        assert.deepEqual(result.operations.threads.advanced, ["thread:2"]);
        assert.ok(result.notices.some((n) => n.code === "records_item_dropped"));
      },
    },
    {
      name: "same id in advanced, closedThreads, terminal quest, and push: closed wins",
      build: () => {
        const parent = baseParent();
        parent.plan.threads[0].stage = "finale";
        parent.plan.threads[0].conclusionDeliveredAct = 2;
        parent.quests = [
          {
            id: "quest:1",
            title: "Resolve me",
            kind: "side",
            status: "active",
            objective: "Try.",
            involvedIds: [],
            threadId: "thread:1",
            due: null,
            dueShownStoryPoint: null,
          },
        ];
        return parent;
      },
      raw: records({
        advanced: ["thread:1"],
        closedThreads: ["thread:1"],
        quests: [{ op: "update", id: "quest:1", changes: { status: "resolved" } }],
      }),
      reduce: { deliveredPushThreadId: "thread:1" },
      check: (result) => {
        const snapshot = result.snapshot;
        assert.equal(
          snapshot.plan.threads.some((thread) => thread.id === "thread:1"),
          false,
        );
        assert.equal(
          snapshot.plan.threads.some((thread) => thread.id === "thread:2"),
          true,
        );
        assert.deepEqual(result.operations.threads.closed, ["thread:1"]);
        assert.deepEqual(result.operations.threads.advanced, []);
        assert.equal(snapshot.quests.find((quest) => quest.id === "quest:1").threadId, "thread:1");
        assert.equal(snapshot.plan.pendingChapterEnd, "thread:1");
        assert.equal(snapshot.plan.closeHow, "Rain falls.");
        assert.equal(
          result.operations.quests.some((entry) => entry.op === "update" && entry.origin === "thread_closed"),
          false,
        );
        assert.equal(
          snapshot.quests.some((quest) => quest.id === "quest:11"),
          false,
        );
      },
    },
    {
      name: "explicit closure clears every quest link including terminal quests",
      build: () => {
        const parent = baseParent();
        parent.plan.threads[0].stage = "finale";
        parent.plan.threads[0].conclusionDeliveredAct = 2;
        parent.quests = [
          {
            id: "quest:1",
            title: "Terminal",
            kind: "side",
            status: "resolved",
            objective: "Done.",
            involvedIds: [],
            threadId: "thread:1",
            due: null,
            dueShownStoryPoint: null,
          },
          {
            id: "quest:2",
            title: "Open",
            kind: "side",
            status: "active",
            objective: "Try.",
            involvedIds: [],
            threadId: "thread:1",
            due: null,
            dueShownStoryPoint: null,
          },
        ];
        return parent;
      },
      raw: records({ closedThreads: ["thread:1"] }),
      reduce: {},
      check: (result) => {
        assert.equal(
          result.snapshot.plan.threads.some((thread) => thread.id === "thread:1"),
          false,
        );
        assert.equal(result.snapshot.plan.pendingChapterEnd, "thread:1");
        assert.equal(
          result.snapshot.quests.every((quest) => quest.threadId === "thread:1"),
          true,
        );
        const unlinks = result.operations.quests.filter(
          (entry) => entry.op === "update" && entry.origin === "thread_closed",
        );
        assert.equal(unlinks.length, 0);
        assert.equal(
          result.notices.some((notice) => notice.code === "thread_closed"),
          false,
        );
      },
    },
    {
      name: "terminal linked quest closes a thread only when no open linked quest remains",
      build: () => {
        const parent = baseParent();
        parent.quests = [
          {
            id: "quest:1",
            title: "One",
            kind: "side",
            status: "active",
            objective: "Try.",
            involvedIds: [],
            threadId: "thread:1",
            due: null,
            dueShownStoryPoint: null,
          },
          {
            id: "quest:2",
            title: "Two",
            kind: "side",
            status: "offered",
            objective: "Try.",
            involvedIds: [],
            threadId: "thread:1",
            due: null,
            dueShownStoryPoint: null,
          },
        ];
        return parent;
      },
      raw: records({ quests: [{ op: "update", id: "quest:1", changes: { status: "resolved" } }] }),
      reduce: {},
      check: (result) => {
        assert.equal(
          result.snapshot.plan.threads.some((thread) => thread.id === "thread:1"),
          true,
        );
        assert.equal(result.snapshot.quests.find((quest) => quest.id === "quest:1").threadId, "thread:1");
      },
    },
    {
      name: "terminal linked quest closes an in-play side thread when it was the last open link",
      build: () => {
        const parent = baseParent();
        parent.quests = [
          {
            id: "quest:1",
            title: "Only",
            kind: "side",
            status: "active",
            objective: "Try.",
            involvedIds: [],
            threadId: "thread:2",
            due: null,
            dueShownStoryPoint: null,
          },
        ];
        return parent;
      },
      raw: records({ quests: [{ op: "update", id: "quest:1", changes: { status: "failed" } }] }),
      reduce: {},
      check: (result) => {
        assert.equal(
          result.snapshot.plan.threads.some((thread) => thread.id === "thread:2"),
          false,
        );
        assert.equal(result.snapshot.quests.find((quest) => quest.id === "quest:1").threadId, undefined);
        assert.deepEqual(result.operations.threads.closed, ["thread:2"]);
        const derived = deriveReplanEligibility(result.snapshot.plan);
        assert.deepEqual(derived, { eligible: false, trigger: null });
      },
    },
    {
      name: "quest create backstop resets idle and gives thread progress only with valid threadId",
      build: () => baseParent(),
      raw: records({
        quests: [
          {
            op: "create",
            ref: "new:quest:0",
            title: "Main goal",
            kind: "main",
            objective: "Restore the locks.",
            threadId: "thread:2",
          },
        ],
      }),
      reduce: {},
      check: (result) => {
        const snapshot = result.snapshot;
        const quest = snapshot.quests.find((entry) => entry.id === "quest:11");
        assert.equal(quest.status, "offered");
        assert.equal(quest.threadId, "thread:2");
        assert.equal(snapshot.plan.idleActs, 0);
        assert.equal(snapshot.plan.threads[1].lastProgressAct, 3);
        assert.equal(snapshot.plan.threads[1].inPlay, true);
        assert.equal(
          snapshot.quests.some((entry) => entry.title.startsWith("Thread thread:")),
          false,
        );
      },
    },
    {
      name: "offered to active quest backstop progresses its linked thread",
      build: () => {
        const parent = baseParent();
        parent.quests = [
          {
            id: "quest:1",
            title: "Lead",
            kind: "side",
            status: "offered",
            objective: "Try.",
            involvedIds: [],
            threadId: "thread:3",
            due: null,
            dueShownStoryPoint: null,
          },
        ];
        return parent;
      },
      raw: records({ quests: [{ op: "update", id: "quest:1", changes: { status: "active" } }] }),
      reduce: {},
      check: (result) => {
        assert.equal(result.snapshot.plan.threads[2].lastProgressAct, 3);
        assert.equal(result.snapshot.plan.threads[2].inPlay, true);
        assert.equal(result.snapshot.plan.idleActs, 0);
      },
    },
    {
      name: "no progress increments idle to the cap; delivered push resets pacing and marks inPlay",
      build: () => {
        const parent = baseParent();
        parent.plan.idleActs = 3;
        parent.plan.threads[0].pushes = 1;
        return parent;
      },
      raw: records(),
      reduce: { deliveredPushThreadId: "thread:1" },
      check: (result) => {
        const snapshot = result.snapshot;
        assert.equal(snapshot.plan.idleActs, 0);
        assert.equal(snapshot.plan.actCount, 3);
        // A cold main is absorbed back to zero pushes without a Replan or beat.
        assert.equal(snapshot.plan.threads[0].pushes, 0);
        assert.equal(snapshot.plan.threads[0].lastPushAct, 3);
        assert.equal(snapshot.plan.threads[0].inPlay, true);
        assert.equal(snapshot.plan.threads[1].pushes, 0);
      },
    },
    {
      name: "push absent progress caps idle at three",
      build: () => {
        const parent = baseParent();
        parent.plan.idleActs = 2;
        return parent;
      },
      raw: records(),
      reduce: {},
      check: (result) => {
        assert.equal(result.snapshot.plan.idleActs, 3);
        assert.equal(
          result.snapshot.plan.threads.every((thread) => thread.pushes === 0),
          true,
        );
      },
    },
    {
      name: "push does not update a closed thread",
      build: () => {
        const parent = baseParent();
        parent.quests = [
          {
            id: "quest:1",
            title: "Side job",
            kind: "side",
            status: "active",
            objective: "Try.",
            involvedIds: [],
            threadId: "thread:2",
            due: null,
            dueShownStoryPoint: null,
          },
        ];
        return parent;
      },
      raw: records({ quests: [{ op: "update", id: "quest:1", changes: { status: "abandoned" } }] }),
      reduce: { deliveredPushThreadId: "thread:2" },
      check: (result) => {
        assert.equal(
          result.snapshot.plan.threads.some((thread) => thread.id === "thread:2"),
          false,
        );
        assert.equal(result.operations.threads.closed.includes("thread:2"), true);
        assert.equal(result.snapshot.quests[0].status, "abandoned");
        assert.equal(result.snapshot.quests[0].threadId, undefined);
      },
    },
    {
      name: "fallback Lead is at most one and never evicts at the open quest cap",
      build: () => {
        const parent = baseParent();
        parent.counters.quest = 20;
        parent.quests = Array.from({ length: 20 }, (_, index) => ({
          id: `quest:${index + 1}`,
          title: `Quest ${index + 1}`,
          kind: "side",
          status: "offered",
          objective: "Try.",
          involvedIds: [],
          due: null,
          dueShownStoryPoint: null,
        }));
        return parent;
      },
      raw: records({ advanced: ["thread:1", "thread:2"] }),
      reduce: {},
      check: (result) => {
        assert.equal(result.snapshot.quests.length, 20);
        assert.ok(result.notices.some((notice) => notice.code === "lead_cap_skipped"));
        assert.equal(result.snapshot.plan.threads[0].lastProgressAct, 3);
        assert.equal(result.snapshot.plan.threads[1].lastProgressAct, 3);
      },
    },
    {
      name: "Replan success applies closed ids, resets pushes, initializes new threads, and unlinks quests",
      build: () => {
        const parent = baseParent();
        parent.plan.threads[0].pushes = 1;
        parent.plan.lastReplanAttemptStoryPoint = 3;
        parent.quests = [
          {
            id: "quest:1",
            title: "Linked",
            kind: "side",
            status: "resolved",
            objective: "Done.",
            involvedIds: [],
            threadId: "thread:2",
            due: null,
            dueShownStoryPoint: null,
          },
        ];
        return parent;
      },
      makePlan: (parent) =>
        parseReplanResponse(
          {
            threads: [
              {
                id: "thread:1",
                title: "Thread thread:1",
                objective: "Objective thread:1",
                lead: "Lead thread:1",
              },
              {
                title: "Brand new",
                objective: "New objective",
                lead: "New lead",
                secret: "New secret",
                turn: "New turn",
                conclusion: "New conclusion",
              },
            ],
          },
          {
            plan: parent.plan,
            quests: parent.quests,
            counters: parent.counters,
            actCount: parent.plan.actCount + 1,
            trigger: "no_thread",
          },
        ),
      raw: records(),
      reduce: {},
      check: (result, parent) => {
        const snapshot = result.snapshot;
        assert.equal(snapshot.plan.threads.length, 2);
        assert.equal(snapshot.plan.threads[0].pushes, 0);
        assert.equal(snapshot.plan.threads[1].id, "thread:4");
        assert.equal(snapshot.plan.threads[1].pushes, 0);
        assert.equal(snapshot.plan.threads[1].lastProgressAct, 0);
        assert.equal(
          snapshot.plan.threads.some((thread) => thread.id === "thread:2"),
          false,
        );
        assert.equal(snapshot.counters.thread, 4);
        assert.deepEqual(result.operations.threads.closed, ["thread:2", "thread:3"]);
        const unlink = result.operations.quests.find(
          (entry) => entry.op === "update" && entry.origin === "thread_closed",
        );
        assert.equal(unlink.id, "quest:1");
        assert.equal(snapshot.plan.actCount, parent.plan.actCount + 1);
        assert.equal(snapshot.plan.lastReplanAttemptStoryPoint, null);
      },
    },
    {
      name: "Replan failure keeps the old plan and stamps the failure story point while the act continues",
      build: () => baseParent(),
      raw: records(),
      reduce: { plan: { mode: "replan_failed" } },
      check: (result, parent) => {
        assert.equal(result.snapshot.plan.threads.length, parent.plan.threads.length);
        assert.equal(result.snapshot.plan.lastReplanAttemptStoryPoint, parent.storyPoint + 1);
        assert.equal(result.snapshot.plan.actCount, parent.plan.actCount + 1);
      },
    },
    {
      name: "newScene closes parent scene facts, new-Turn facts survive, and cap closes oldest by numeric fact id",
      build: () => {
        const parent = baseParent();
        parent.counters.fact = 12;
        parent.facts = [
          {
            id: "fact:10",
            text: "Ten.",
            kind: "scene",
            status: "active",
            due: null,
            dueShownStoryPoint: null,
          },
          {
            id: "fact:2",
            text: "Two.",
            kind: "scene",
            status: "active",
            due: null,
            dueShownStoryPoint: null,
          },
          {
            id: "fact:1",
            text: "One.",
            kind: "scene",
            status: "active",
            due: null,
            dueShownStoryPoint: null,
          },
          {
            id: "fact:3",
            text: "Three.",
            kind: "scene",
            status: "active",
            due: null,
            dueShownStoryPoint: null,
          },
          {
            id: "fact:4",
            text: "Four.",
            kind: "scene",
            status: "active",
            due: null,
            dueShownStoryPoint: null,
          },
          {
            id: "fact:5",
            text: "Five.",
            kind: "scene",
            status: "active",
            due: null,
            dueShownStoryPoint: null,
          },
          {
            id: "fact:6",
            text: "Six.",
            kind: "scene",
            status: "active",
            due: null,
            dueShownStoryPoint: null,
          },
          {
            id: "fact:7",
            text: "Seven.",
            kind: "scene",
            status: "active",
            due: null,
            dueShownStoryPoint: null,
          },
          {
            id: "fact:8",
            text: "Eight.",
            kind: "scene",
            status: "active",
            due: null,
            dueShownStoryPoint: null,
          },
          {
            id: "fact:9",
            text: "Nine.",
            kind: "scene",
            status: "active",
            due: null,
            dueShownStoryPoint: null,
          },
        ];
        return parent;
      },
      raw: records({
        scene: { location: "New dock", present: [], newScene: true },
        facts: [{ op: "add", text: "New scene detail.", kind: "scene" }],
      }),
      reduce: {},
      check: (result) => {
        const snapshot = result.snapshot;
        const newFact = snapshot.facts.find((fact) => fact.id === "fact:13");
        assert.equal(newFact.status, "active");
        const autoClosed = result.operations.facts.filter((op) => op.op === "close" && op.reason);
        assert.ok(autoClosed.every((op) => op.reason === "scene_change" || op.reason === "scene_cap"));
        assert.equal(
          snapshot.facts.filter((fact) => fact.kind === "scene" && fact.status === "active").length <= 8,
          true,
        );
        assert.ok(result.notices.some((notice) => notice.code === "scene_facts_closed"));
      },
    },
    {
      name: "scene cap closes oldest active scene facts by numeric fact id",
      build: () => {
        const parent = baseParent();
        parent.counters.fact = 10;
        parent.facts = [3, 1, 10, 2, 4, 5, 6, 7, 8].map((num) => ({
          id: `fact:${num}`,
          text: `Fact ${num}.`,
          kind: "scene",
          status: "active",
          due: null,
          dueShownStoryPoint: null,
        }));
        return parent;
      },
      raw: records(),
      reduce: {},
      check: (result) => {
        const snapshot = result.snapshot;
        const closedIds = snapshot.facts.filter((fact) => fact.status === "closed").map((fact) => fact.id);
        assert.deepEqual(closedIds.sort(), ["fact:1"]);
        assert.equal(
          result.operations.facts.some(
            (op) => op.op === "close" && op.id === "fact:1" && op.reason === "scene_cap",
          ),
          true,
        );
      },
    },
    {
      name: "linked clues to NPC or quest stay lasting on newScene and outside the scene cap",
      build: () => {
        const parent = baseParent();
        parent.counters = { ...parent.counters, npc: 1, fact: 10 };
        parent.npcs = [{ id: "npc:1", name: "Ferryman", knownToPlayer: true, status: "active" }];
        parent.quests = [
          {
            id: "quest:1",
            title: "Find a boat",
            kind: "side",
            status: "active",
            objective: "Get a boat.",
            involvedIds: [],
            due: null,
            dueShownStoryPoint: null,
          },
        ];
        parent.facts = [
          {
            id: "fact:1",
            text: "Clue about NPC.",
            kind: "clue",
            aboutId: "npc:1",
            status: "active",
            due: null,
            dueShownStoryPoint: null,
          },
          {
            id: "fact:2",
            text: "Clue about quest.",
            kind: "clue",
            aboutId: "quest:1",
            status: "active",
            due: null,
            dueShownStoryPoint: null,
          },
          ...Array.from({ length: 8 }, (_, index) => ({
            id: `fact:${index + 3}`,
            text: `Scene ${index + 3}.`,
            kind: "scene",
            status: "active",
            due: null,
            dueShownStoryPoint: null,
          })),
        ];
        return parent;
      },
      raw: records({ scene: { location: "New dock", present: [], newScene: true } }),
      reduce: {},
      check: (result) => {
        const snapshot = result.snapshot;
        assert.equal(snapshot.facts.find((fact) => fact.id === "fact:1").status, "active");
        assert.equal(snapshot.facts.find((fact) => fact.id === "fact:2").status, "active");
        const closes = result.operations.facts.filter((op) => op.op === "close");
        assert.equal(closes.length, 8);
        assert.equal(
          closes.every((op) => op.reason === "scene_change" && !["fact:1", "fact:2"].includes(op.id)),
          true,
        );
        assert.equal(
          closes.some((op) => op.reason === "scene_cap"),
          false,
        );
        assert.ok(result.notices.some((notice) => notice.code === "scene_facts_closed"));
      },
    },
    {
      name: "unlinked, player, and non-NPC linked clues close on newScene while new-Turn and lasting facts survive",
      build: () => {
        const parent = baseParent();
        parent.counters = { ...parent.counters, fact: 5 };
        parent.facts = [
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
            text: "Player clue.",
            kind: "clue",
            aboutId: "player",
            status: "active",
            due: null,
            dueShownStoryPoint: null,
          },
          {
            id: "fact:3",
            text: "Fact-linked clue.",
            kind: "clue",
            aboutId: "fact:5",
            status: "active",
            due: null,
            dueShownStoryPoint: null,
          },
          {
            id: "fact:5",
            text: "A lasting debt.",
            kind: "debt",
            status: "active",
            due: null,
            dueShownStoryPoint: null,
          },
        ];
        return parent;
      },
      raw: records({
        scene: { location: "New dock", present: [], newScene: true },
        facts: [{ op: "add", text: "New clue.", kind: "clue", about: "npc:99" }],
      }),
      reduce: {},
      check: (result) => {
        const snapshot = result.snapshot;
        for (let id = 1; id <= 3; id += 1) {
          const fact = snapshot.facts.find((entry) => entry.id === `fact:${id}`);
          assert.equal(fact.status, "closed", `fact:${id}`);
          assert.equal(
            result.operations.facts.some(
              (op) => op.op === "close" && op.id === `fact:${id}` && op.reason === "scene_change",
            ),
            true,
            `fact:${id} reason`,
          );
        }
        assert.equal(snapshot.facts.find((fact) => fact.id === "fact:5").status, "active");
        const created = snapshot.facts.find((fact) => fact.id === "fact:6");
        assert.equal(created.status, "active");
        assert.equal(created.kind, "clue");
        assert.equal(created.aboutId, undefined);
        assert.ok(
          result.notices.some(
            (notice) => notice.code === "records_item_dropped" && notice.path === "records.facts[0].about",
          ),
        );
        assert.equal(
          result.operations.facts.some((op) => op.op === "close" && op.reason === "scene_cap"),
          false,
        );
      },
    },
    {
      name: "scene cap counts mixed clues, skips lasting clues, and closes oldest by numeric fact id",
      build: () => {
        const parent = baseParent();
        parent.counters = { ...parent.counters, npc: 1, fact: 10 };
        parent.npcs = [{ id: "npc:1", name: "Ferryman", knownToPlayer: true, status: "active" }];
        const facts = [
          {
            id: "fact:10",
            text: "Ten.",
            kind: "scene",
            status: "active",
            due: null,
            dueShownStoryPoint: null,
          },
          {
            id: "fact:5",
            text: "Five.",
            kind: "scene",
            status: "active",
            due: null,
            dueShownStoryPoint: null,
          },
          {
            id: "fact:4",
            text: "Unlinked clue.",
            kind: "clue",
            status: "active",
            due: null,
            dueShownStoryPoint: null,
          },
          {
            id: "fact:2",
            text: "Player clue.",
            kind: "clue",
            aboutId: "player",
            status: "active",
            due: null,
            dueShownStoryPoint: null,
          },
          {
            id: "fact:8",
            text: "Eight.",
            kind: "scene",
            status: "active",
            due: null,
            dueShownStoryPoint: null,
          },
          {
            id: "fact:1",
            text: "Linked clue.",
            kind: "clue",
            aboutId: "npc:1",
            status: "active",
            due: null,
            dueShownStoryPoint: null,
          },
          {
            id: "fact:7",
            text: "Seven.",
            kind: "scene",
            status: "active",
            due: null,
            dueShownStoryPoint: null,
          },
          {
            id: "fact:3",
            text: "Fact-linked clue.",
            kind: "clue",
            aboutId: "fact:10",
            status: "active",
            due: null,
            dueShownStoryPoint: null,
          },
          {
            id: "fact:6",
            text: "Six.",
            kind: "scene",
            status: "active",
            due: null,
            dueShownStoryPoint: null,
          },
          {
            id: "fact:9",
            text: "Nine.",
            kind: "scene",
            status: "active",
            due: null,
            dueShownStoryPoint: null,
          },
        ];
        parent.facts = facts;
        return parent;
      },
      raw: records(),
      reduce: {},
      check: (result) => {
        const snapshot = result.snapshot;
        assert.equal(snapshot.facts.find((fact) => fact.id === "fact:1").status, "active");
        assert.equal(snapshot.facts.find((fact) => fact.id === "fact:2").status, "closed");
        for (const id of [3, 4, 5, 6, 7, 8, 9, 10]) {
          assert.equal(
            snapshot.facts.find((fact) => fact.id === `fact:${id}`).status,
            "active",
            `fact:${id}`,
          );
        }
        assert.equal(
          result.operations.facts.some(
            (op) => op.op === "close" && op.id === "fact:2" && op.reason === "scene_cap",
          ),
          true,
        );
        assert.equal(result.operations.facts.filter((op) => op.op === "close").length, 1);
      },
    },
    {
      name: "Records failure skips model ops and newScene but commits push pacing and scene cap",
      build: () => {
        const parent = baseParent();
        parent.counters.fact = 9;
        parent.facts = Array.from({ length: 9 }, (_, index) => ({
          id: `fact:${index + 1}`,
          text: `Fact ${index + 1}.`,
          kind: "scene",
          status: "active",
          due: null,
          dueShownStoryPoint: null,
        }));
        parent.plan.idleActs = 1;
        return parent;
      },
      raw: records({
        scene: { location: "Elsewhere", present: [], newScene: true },
        advanced: ["thread:1"],
        quests: [{ op: "create", ref: "new:quest:0", title: "Nope", kind: "main", objective: "Nope." }],
      }),
      reduce: { recordsFailed: true, deliveredPushThreadId: "thread:2" },
      check: (result, parent) => {
        const snapshot = result.snapshot;
        assert.equal(snapshot.scene.location, parent.scene.location);
        assert.equal(snapshot.quests.length, 0);
        assert.equal(snapshot.plan.threads[0].lastProgressAct, 0);
        assert.equal(snapshot.plan.threads[1].pushes, 1);
        assert.equal(snapshot.plan.threads[1].inPlay, true);
        assert.equal(snapshot.plan.idleActs, 0);
        assert.equal(snapshot.plan.actCount, 3);
        assert.equal(snapshot.facts.filter((fact) => fact.status === "active").length, 8);
        assert.equal(
          result.operations.facts.some((op) => op.op === "close" && op.reason === "scene_cap"),
          true,
        );
        assert.equal(
          result.operations.facts.some((op) => op.op === "close" && op.reason === "scene_change"),
          false,
        );
      },
    },
    {
      name: "Records failure without a push increments idle; Roll progress and hold rules apply",
      build: () => baseParent(),
      raw: records(),
      reduce: { recordsFailed: true },
      check: (result) => {
        assert.equal(result.snapshot.plan.idleActs, 2);
        assert.equal(result.snapshot.plan.actCount, 3);
      },
    },
    {
      name: "delivered push plus accepted progress on the same id resets pushes and progress wins",
      build: () => {
        const parent = baseParent();
        parent.plan.threads[1].pushes = 1;
        return parent;
      },
      raw: records({ advanced: ["thread:2"] }),
      reduce: { deliveredPushThreadId: "thread:2" },
      check: (result, parent) => {
        const thread = result.snapshot.plan.threads.find((entry) => entry.id === "thread:2");
        assert.equal(thread.pushes, 0);
        assert.equal(thread.lastProgressStoryPoint, parent.storyPoint + 1);
        assert.equal(thread.lastProgressAct, 3);
        assert.equal(thread.inPlay, true);
        assert.equal(result.snapshot.plan.idleActs, 0);
        assert.deepEqual(result.operations.threads.advanced, ["thread:2"]);
      },
    },
    {
      name: "a delivered push that would make the main cold resets main pushes to zero",
      build: () => {
        const parent = baseParent();
        parent.plan.threads[0].pushes = 1;
        return parent;
      },
      raw: records(),
      reduce: { deliveredPushThreadId: "thread:1" },
      check: (result) => {
        assert.equal(result.snapshot.plan.threads[0].pushes, 0);
        assert.equal(result.snapshot.plan.threads[0].inPlay, true);
      },
    },
    {
      name: "a cold main push stays reset to zero without a Replan",
      build: () => {
        const parent = baseParent();
        parent.plan.threads[0].pushes = 2;
        return parent;
      },
      raw: records(),
      reduce: { deliveredPushThreadId: "thread:1" },
      check: (result) => {
        assert.equal(result.snapshot.plan.threads[0].pushes, 0);
        assert.equal(result.snapshot.plan.threads[0].inPlay, true);
      },
    },
    {
      name: "Records failure push still reaches cold and resets idle",
      build: () => {
        const parent = baseParent();
        parent.plan.idleActs = 2;
        parent.plan.threads[1].pushes = 1;
        return parent;
      },
      raw: records(),
      reduce: { recordsFailed: true, deliveredPushThreadId: "thread:2" },
      check: (result) => {
        const snapshot = result.snapshot;
        assert.equal(snapshot.plan.threads[1].pushes, 2);
        assert.equal(snapshot.plan.threads[1].inPlay, true);
        assert.equal(snapshot.plan.threads[1].lastProgressAct, 0);
        assert.equal(snapshot.plan.idleActs, 0);
        assert.equal(snapshot.plan.actCount, 3);
        assert.deepEqual(result.operations.threads.advanced, []);
      },
    },
    {
      name: "terminal side closure leaves non-cold threads and derives no Replan or fallback",
      build: () => {
        const parent = baseParent();
        parent.quests = [
          {
            id: "quest:1",
            title: "Side job",
            kind: "side",
            status: "active",
            objective: "Try.",
            involvedIds: [],
            threadId: "thread:2",
            due: null,
            dueShownStoryPoint: null,
          },
        ];
        return parent;
      },
      raw: records({ quests: [{ op: "update", id: "quest:1", changes: { status: "abandoned" } }] }),
      reduce: {},
      check: (result) => {
        const snapshot = result.snapshot;
        assert.deepEqual(
          snapshot.plan.threads.map((thread) => thread.id),
          ["thread:1", "thread:3"],
        );
        assert.deepEqual(deriveReplanEligibility(snapshot.plan), { eligible: false, trigger: null });
        assert.equal(snapshot.quests.length, 1);
        assert.equal(snapshot.quests[0].status, "abandoned");
        assert.equal("threadId" in snapshot.quests[0], false);
        assert.deepEqual(result.operations.threads, { advanced: [], closed: ["thread:2"] });
      },
    },
    {
      name: "direct side closure is ignored with one notice and the thread stays",
      build: () => {
        const parent = baseParent();
        parent.quests = [
          {
            id: "quest:1",
            title: "Side job",
            kind: "side",
            status: "active",
            objective: "Try.",
            involvedIds: [],
            threadId: "thread:2",
            due: null,
            dueShownStoryPoint: null,
          },
        ];
        return parent;
      },
      raw: records({ closedThreads: ["thread:2"] }),
      reduce: {},
      check: (result) => {
        const snapshot = result.snapshot;
        assert.deepEqual(
          snapshot.plan.threads.map((thread) => thread.id),
          ["thread:1", "thread:2", "thread:3"],
        );
        assert.equal(snapshot.quests[0].threadId, "thread:2");
        assert.deepEqual(result.operations.threads, { advanced: [], closed: [] });
        const ignored = result.notices.filter((notice) => notice.code === "side_close_ignored");
        assert.equal(ignored.length, 1);
        assert.equal(ignored[0].message, "Records closed a side thread. The close was ignored.");
      },
    },
    {
      name: "model scene close applies before the scene cap closes the next oldest numeric id",
      build: () => {
        const parent = baseParent();
        parent.counters.fact = 10;
        parent.facts = Array.from({ length: 10 }, (_, index) => ({
          id: `fact:${index + 1}`,
          text: `Fact ${index + 1}.`,
          kind: "scene",
          status: "active",
          due: null,
          dueShownStoryPoint: null,
        }));
        return parent;
      },
      raw: records({ facts: [{ op: "close", id: "fact:1" }] }),
      reduce: {},
      check: (result) => {
        const snapshot = result.snapshot;
        assert.equal(
          snapshot.facts.filter((fact) => fact.kind === "scene" && fact.status === "active").length,
          8,
        );
        assert.equal(snapshot.facts.find((fact) => fact.id === "fact:1").status, "closed");
        assert.equal(snapshot.facts.find((fact) => fact.id === "fact:2").status, "closed");
        assert.equal(snapshot.facts.find((fact) => fact.id === "fact:3").status, "active");
        assert.deepEqual(result.operations.facts[0], { op: "close", id: "fact:1" });
        const capClose = result.operations.facts.findIndex(
          (op) => op.op === "close" && op.id === "fact:2" && op.reason === "scene_cap",
        );
        assert.equal(capClose > 0, true);
        assert.equal(result.operations.facts.filter((op) => op.reason === "scene_cap").length, 1);
      },
    },
    {
      name: "model scene close then parent newScene closure keeps new-turn facts and skips the cap",
      build: () => {
        const parent = baseParent();
        parent.counters.fact = 11;
        parent.facts = Array.from({ length: 10 }, (_, index) => ({
          id: `fact:${index + 1}`,
          text: `Parent fact ${index + 1}.`,
          kind: "scene",
          status: "active",
          due: null,
          dueShownStoryPoint: null,
        }));
        return parent;
      },
      raw: records({
        scene: { location: "New dock", present: [], newScene: true },
        facts: [
          { op: "close", id: "fact:1" },
          { op: "add", text: "New scene detail.", kind: "scene" },
        ],
      }),
      reduce: {},
      check: (result) => {
        const snapshot = result.snapshot;
        const created = snapshot.facts.find((fact) => fact.id === "fact:12");
        assert.equal(created.status, "active");
        assert.equal(created.text, "New scene detail.");
        assert.deepEqual(result.operations.facts[0], { op: "close", id: "fact:1" });
        for (let id = 2; id <= 10; id += 1) {
          const fact = snapshot.facts.find((entry) => entry.id === `fact:${id}`);
          assert.equal(fact.status, "closed", `fact:${id}`);
          assert.equal(
            result.operations.facts.some(
              (op) => op.op === "close" && op.id === `fact:${id}` && op.reason === "scene_change",
            ),
            true,
            `fact:${id} reason`,
          );
        }
        assert.equal(
          result.operations.facts.some((op) => op.reason === "scene_cap"),
          false,
        );
        assert.equal(
          result.operations.facts.findIndex((op) => op.op === "close" && op.id === "fact:2") >
            result.operations.facts.findIndex((op) => op.op === "close" && op.id === "fact:1"),
          true,
        );
        assert.equal(
          snapshot.facts.filter((fact) => fact.kind === "scene" && fact.status === "active").length,
          1,
        );
      },
    },
  ];
  for (const row of rows) {
    const parent = row.build();
    const plan = row.makePlan ? row.makePlan(parent) : null;
    if (plan !== null) {
      assert.equal(plan.ok, true, `${row.name}: replan setup ${JSON.stringify(plan)}`);
      row.reduce.plan = { mode: "replan", application: plan.application };
    }
    const result = reduceActRaw(parent, row.raw, row.reduce);
    row.check(result.reduced, parent);
  }
});

test("thread close abandons linked open quests, and an explicit Records terminal status wins", () => {
  const replanClosingThread2 = (parent) =>
    parseReplanResponse(
      {
        threads: [
          {
            id: "thread:1",
            title: "Thread thread:1",
            objective: "Objective thread:1",
            lead: "Lead thread:1",
          },
          {
            id: "thread:3",
            title: "Thread thread:3",
            objective: "Objective thread:3",
            lead: "Lead thread:3",
          },
        ],
      },
      {
        plan: parent.plan,
        quests: parent.quests,
        counters: parent.counters,
        actCount: parent.plan.actCount + 1,
        trigger: "no_thread",
      },
    );

  // Basic rule: a Replan closes a side thread, and a linked active quest
  // becomes abandoned with the link removed.
  {
    const parent = baseParent();
    parent.quests = [
      {
        id: "quest:1",
        title: "Open quest",
        kind: "side",
        status: "active",
        objective: "Try.",
        involvedIds: [],
        threadId: "thread:2",
        due: null,
        dueShownStoryPoint: null,
      },
      {
        id: "quest:2",
        title: "Offered quest",
        kind: "side",
        status: "offered",
        objective: "Try.",
        involvedIds: [],
        threadId: "thread:2",
        due: null,
        dueShownStoryPoint: null,
      },
    ];
    const plan = replanClosingThread2(parent);
    assert.equal(plan.ok, true, JSON.stringify(plan));
    const result = reduceActRaw(parent, records(), {
      plan: { mode: "replan", application: plan.application },
    });
    const quest1 = result.reduced.snapshot.quests.find((q) => q.id === "quest:1");
    const quest2 = result.reduced.snapshot.quests.find((q) => q.id === "quest:2");
    assert.equal(quest1.status, "abandoned");
    assert.equal(quest1.threadId, undefined);
    assert.equal(quest2.status, "abandoned");
    assert.equal(quest2.threadId, undefined);
    // Both the unlink and the abandonment are recorded as operations.
    const unlinks = result.reduced.operations.quests.filter(
      (entry) => entry.op === "update" && entry.origin === "thread_closed",
    );
    assert.equal(unlinks.length, 2);
    const abandons = result.reduced.operations.quests.filter(
      (entry) => entry.op === "update" && entry.changes?.status === "abandoned",
    );
    assert.equal(abandons.length, 2);
  }

  // Precedence: Records sets an explicit terminal status on the same Turn.
  // That status wins and is never overwritten by the automatic closure.
  // Covers every terminal status: resolved, failed, and abandoned.
  for (const explicitStatus of ["resolved", "failed", "abandoned"]) {
    const parent = baseParent();
    parent.quests = [
      {
        id: "quest:1",
        title: "Open quest",
        kind: "side",
        status: "active",
        objective: "Try.",
        involvedIds: [],
        threadId: "thread:2",
        due: null,
        dueShownStoryPoint: null,
      },
    ];
    const plan = replanClosingThread2(parent);
    assert.equal(plan.ok, true, JSON.stringify(plan));
    const result = reduceActRaw(
      parent,
      records({
        quests: [{ op: "update", id: "quest:1", changes: { status: explicitStatus } }],
      }),
      { plan: { mode: "replan", application: plan.application } },
    );
    const quest = result.reduced.snapshot.quests.find((q) => q.id === "quest:1");
    assert.equal(quest.status, explicitStatus, `explicit ${explicitStatus} wins`);
    assert.equal(quest.threadId, undefined);
    // No automatic abandonment operation is emitted because Records set a
    // terminal status. The only status operation is the explicit Records one.
    const statusOps = result.reduced.operations.quests.filter(
      (entry) => entry.op === "update" && entry.changes?.status !== undefined,
    );
    assert.equal(statusOps.length, 1, `only one status operation for ${explicitStatus}`);
    assert.equal(statusOps[0].changes.status, explicitStatus);
    assert.notEqual(statusOps[0].origin, "thread_closed");
  }

  // A quest already in a terminal status before the close keeps its status
  // and is not abandoned.
  {
    const parent = baseParent();
    parent.quests = [
      {
        id: "quest:1",
        title: "Done quest",
        kind: "side",
        status: "resolved",
        objective: "Done.",
        involvedIds: [],
        threadId: "thread:2",
        due: null,
        dueShownStoryPoint: null,
      },
    ];
    const plan = replanClosingThread2(parent);
    assert.equal(plan.ok, true, JSON.stringify(plan));
    const result = reduceActRaw(parent, records(), {
      plan: { mode: "replan", application: plan.application },
    });
    const quest = result.reduced.snapshot.quests.find((q) => q.id === "quest:1");
    assert.equal(quest.status, "resolved");
    assert.equal(quest.threadId, undefined);
    const abandon = result.reduced.operations.quests.find(
      (entry) => entry.op === "update" && entry.changes?.status === "abandoned",
    );
    assert.equal(abandon, undefined);
  }
});

test("Roll and Back off keep actCount while accepted progress resets idle and uses parent act count", () => {
  const parent = baseParent();
  parent.plan.idleActs = 2;
  parent.pendingCheck = {
    id: checkIdFor(parent.storyPoint, parent.rngKey),
    rulesVersion: SAVE_VERSION,
    storyPoint: parent.storyPoint,
    offer: checkTierFields("risky", { stake: "Cross", onMiss: "Miss" }),
    result: rollCheck({
      seed: SEED,
      checkId: checkIdFor(parent.storyPoint, parent.rngKey),
      offer: checkTierFields("risky", { stake: "Cross", onMiss: "Miss" }),
      sha256,
    }),
  };
  const rolled = reduceActRaw(parent, records({ advanced: ["thread:2"] }), {
    kind: "roll",
    checkId: parent.pendingCheck.id,
  });
  assert.equal(rolled.reduced.snapshot.plan.actCount, parent.plan.actCount);
  assert.equal(rolled.reduced.snapshot.plan.idleActs, 0);
  assert.equal(rolled.reduced.snapshot.plan.threads[1].lastProgressAct, parent.plan.actCount);
  const held = reduceActRaw(parent, records(), { kind: "roll", checkId: parent.pendingCheck.id });
  assert.equal(held.reduced.snapshot.plan.actCount, parent.plan.actCount);
  assert.equal(held.reduced.snapshot.plan.idleActs, 2);
  const rollFailed = reduceActRaw(parent, records(), {
    kind: "roll",
    checkId: parent.pendingCheck.id,
    recordsFailed: true,
  });
  assert.equal(rollFailed.reduced.snapshot.plan.actCount, parent.plan.actCount);
  assert.equal(rollFailed.reduced.snapshot.plan.idleActs, parent.plan.idleActs);
  assert.equal(
    rollFailed.reduced.snapshot.plan.threads.every((thread) => thread.lastProgressAct === 0),
    true,
  );
  const backOffProgress = reduceActRaw(parent, records({ advanced: ["thread:2"] }), {
    kind: "back_off",
    checkId: parent.pendingCheck.id,
  });
  assert.equal(backOffProgress.reduced.snapshot.plan.actCount, parent.plan.actCount);
  assert.equal(backOffProgress.reduced.snapshot.plan.idleActs, 0);
  const backOffFailed = reduceActRaw(parent, records(), {
    kind: "back_off",
    checkId: parent.pendingCheck.id,
    recordsFailed: true,
  });
  assert.equal(backOffFailed.reduced.snapshot.plan.actCount, parent.plan.actCount);
  assert.equal(backOffFailed.reduced.snapshot.plan.idleActs, parent.plan.idleActs);
  assert.equal(
    backOffFailed.reduced.snapshot.plan.threads.every((thread) => thread.lastProgressAct === 0),
    true,
  );
});

test("Records pressure guards cover chapter Replan creation, Roll pending-check links, and later acts", () => {
  const replanBlocked = "A pressure created by the current chapter Replan cannot change status yet.";
  const pendingBlocked = "A pressure with a pending move or check cannot be resolved or made dormant.";
  const parent = baseParent();
  parent.storyPoint = 10;
  parent.plan.threads = [];
  parent.plan.actCount = 10;
  parent.plan.chapter = 2;
  parent.plan.chapterStartAct = 1;
  parent.plan.mainVacant = true;
  parent.plan.idleActs = 0;
  const created = pressureFromDraft(
    {
      name: "The lenders' slack-water call",
      goal: "Goal.",
      sign: "Sign.",
      consequence: "Consequence.",
      moves: ["One.", "Two.", "Three.", "Four."],
    },
    { id: "pressure:1", storyPoint: 11 },
  );
  const replanPlan = {
    ...parent.plan,
    threads: [planThread("thread:1", { stageAct: 11 })],
    chapterStartAct: 11,
    story: 1,
    storyStartChapter: 1,
    storyChapters: 3,
    mainVacant: false,
  };
  const offer = checkTierFields("risky", {
    stake: "Sign the seal",
    onMiss: "Miss.",
    pressureId: "pressure:1",
  });
  const replanAct = actOutcome({
    raw: records({ pressures: [{ id: "pressure:1", status: "dormant" }] }),
    probeId: "req-act",
    rngKey: RNG2,
    parent,
    seed: SEED,
    sha256,
    existing: { pressures: { "pressure:1": { status: "active" } } },
    decidedCheck: offer,
    plan: {
      mode: "chapter_replan",
      copy: {
        mode: "replan",
        plan: replanPlan,
        nextThreadCounter: 3,
        closedIds: [],
        pressureCreate: { op: "create", ...created },
        pressureNotice: null,
        dropped: [],
      },
    },
  });
  assert.equal(replanAct.ok, true, JSON.stringify(replanAct));
  assert.equal(replanAct.response.changes.pressures.length, 1);
  assert.equal(replanAct.snapshot.pressures[0].status, "active");
  assert.ok(
    replanAct.notices.some(
      (notice) => notice.code === "operation_rejected" && notice.message === replanBlocked,
    ),
  );
  const pendingId = replanAct.snapshot.pendingCheck.id;
  assert.equal(replanAct.snapshot.pendingCheck.offer.pressureId, "pressure:1");

  const soakRoll = reduceActRaw(
    replanAct.snapshot,
    records({ pressures: [{ id: "pressure:1", status: "resolved" }] }),
    { kind: "roll", checkId: pendingId },
  );
  assert.equal(soakRoll.validation.value.changes.pressures.length, 0);
  assert.ok(
    soakRoll.validation.notices.some(
      (notice) => notice.code === "records_item_dropped" && notice.path === "records.pressures[0]",
    ),
  );
  assert.equal(soakRoll.reduced.snapshot.pressures[0].status, "active");

  const laterDormant = reduceActRaw(
    soakRoll.reduced.snapshot,
    records({ pressures: [{ id: "pressure:1", status: "dormant" }] }),
  );
  assert.equal(laterDormant.reduced.snapshot.pressures[0].status, "dormant");
  assert.equal(laterDormant.reduced.operations.pressures[0].op, "update");
  const laterActive = reduceActRaw(
    laterDormant.reduced.snapshot,
    records({ pressures: [{ id: "pressure:1", status: "active" }] }),
  );
  assert.equal(laterActive.reduced.snapshot.pressures[0].status, "active");
  assert.equal(laterActive.reduced.snapshot.pressures[0].recordsDormantAct, null);

  const pendingParent = soakRoll.reduced.snapshot;
  const pendingCheckId = checkIdFor(pendingParent.storyPoint, pendingParent.rngKey);
  pendingParent.pendingCheck = {
    id: pendingCheckId,
    rulesVersion: SAVE_VERSION,
    storyPoint: pendingParent.storyPoint,
    offer,
    result: rollCheck({ seed: SEED, checkId: pendingCheckId, offer, sha256 }),
  };
  const guarded = [
    {
      parent: replanAct.snapshot,
      checkId: pendingId,
      message: replanBlocked,
      parentChapterReplanPressureId: "pressure:1",
    },
    { parent: pendingParent, checkId: pendingCheckId, message: pendingBlocked },
  ];
  for (const entry of guarded) {
    for (const kind of ["roll", "back_off"]) {
      const rejected = reduceActRaw(
        entry.parent,
        records({ pressures: [{ id: "pressure:1", status: "dormant" }] }),
        {
          kind,
          checkId: entry.checkId,
          ...(entry.parentChapterReplanPressureId !== undefined
            ? { parentChapterReplanPressureId: entry.parentChapterReplanPressureId }
            : {}),
        },
      );
      assert.equal(rejected.validation.value.changes.pressures.length, 1, kind);
      assert.equal(rejected.reduced.snapshot.pressures[0].status, "active", kind);
      assert.ok(
        rejected.reduced.notices.some(
          (notice) => notice.code === "operation_rejected" && notice.message === entry.message,
        ),
        kind,
      );
    }
  }
});

test("Records dormant pressures wake on a scene change or after six fresh acts, but player-dormant pressures stay dormant", () => {
  const activePressure = () => ({
    ...pressureFromDraft(
      {
        name: "Lock Guild",
        goal: "Seal the river.",
        sign: "Chains rattle.",
        consequence: "Flood.",
        moves: ["One.", "Two.", "Three.", "Four."],
      },
      { id: "pressure:1", storyPoint: 5 },
    ),
    clock: { segments: 4, filled: 2 },
  });
  const makeParent = () => {
    const parent = baseParent();
    parent.counters = { ...parent.counters, pressure: 1 };
    parent.pressures = [activePressure()];
    return parent;
  };
  const dormant = reduceActRaw(
    makeParent(),
    records({ pressures: [{ id: "pressure:1", status: "dormant" }] }),
  ).reduced.snapshot;
  assert.equal(dormant.pressures[0].status, "dormant");
  assert.equal(dormant.pressures[0].recordsDormantAct, 3);

  const failedScene = reduceActRaw(
    dormant,
    records({ scene: { location: "New dock", present: [], newScene: true } }),
    { recordsFailed: true },
  );
  assert.equal(failedScene.reduced.snapshot.pressures[0].status, "dormant");
  const sceneWake = reduceActRaw(
    dormant,
    records({ scene: { location: "New dock", present: [], newScene: true } }),
  );
  assert.equal(sceneWake.reduced.snapshot.pressures[0].status, "active");
  assert.equal(sceneWake.reduced.snapshot.pressures[0].recordsDormantAct, null);
  assert.deepEqual(sceneWake.reduced.snapshot.pressures[0].clock, { segments: 4, filled: 2 });
  assert.deepEqual(sceneWake.reduced.operations.pressures, [
    { op: "update", id: "pressure:1", changes: { status: "active" } },
  ]);

  const offer = checkTierFields("risky", { stake: "Sign", onMiss: "Miss" });
  const dormantWithCheck = actOutcome({
    raw: records({ pressures: [{ id: "pressure:1", status: "dormant" }] }),
    probeId: "req-act",
    rngKey: RNG2,
    parent: makeParent(),
    seed: SEED,
    sha256,
    decidedCheck: offer,
  });
  assert.equal(dormantWithCheck.ok, true, JSON.stringify(dormantWithCheck));
  const checkId = dormantWithCheck.snapshot.pendingCheck.id;
  const rolled = reduceActRaw(dormantWithCheck.snapshot, records(), { kind: "roll", checkId });
  const backedOff = reduceActRaw(dormantWithCheck.snapshot, records(), { kind: "back_off", checkId });
  for (const after of [rolled.reduced.snapshot, backedOff.reduced.snapshot]) {
    assert.equal(after.pressures[0].status, "dormant");
    assert.equal(after.plan.actCount, 3);
    assert.equal(after.pressures[0].recordsDormantAct, 3);
  }
  let state = rolled.reduced.snapshot;
  for (let index = 1; index <= 5; index += 1) {
    state = reduceActRaw(state, records()).reduced.snapshot;
    assert.equal(state.pressures[0].status, "dormant", `act ${index}`);
  }
  const beforeWakeClock = { ...state.pressures[0].clock };
  const woke = reduceActRaw(state, records());
  assert.equal(woke.reduced.snapshot.pressures[0].status, "active");
  assert.equal(woke.reduced.snapshot.pressures[0].recordsDormantAct, null);
  assert.deepEqual(woke.reduced.snapshot.pressures[0].clock, beforeWakeClock);
  assert.deepEqual(woke.reduced.operations.pressures, [
    { op: "update", id: "pressure:1", changes: { status: "active" } },
  ]);

  const corrected = applyCorrection(makeParent(), [
    { kind: "pressure", id: "pressure:1", changes: { status: "dormant" } },
  ]);
  assert.equal(corrected.ok, true, JSON.stringify(corrected));
  assert.equal(corrected.snapshot.pressures[0].status, "dormant");
  assert.equal(corrected.snapshot.pressures[0].recordsDormantAct, null);
  let correctedState = corrected.snapshot;
  for (let index = 0; index < 6; index += 1) {
    correctedState = reduceActRaw(correctedState, records()).reduced.snapshot;
  }
  assert.equal(correctedState.pressures[0].status, "dormant");
  const correctedScene = reduceActRaw(
    correctedState,
    records({ scene: { location: "New dock", present: [], newScene: true } }),
  );
  assert.equal(correctedScene.reduced.snapshot.pressures[0].status, "dormant");
  assert.deepEqual(correctedScene.reduced.snapshot.pressures[0].clock, { segments: 4, filled: 2 });
});

test("Records cannot wake a player-dormant pressure, and a Records-dormant wake stays allowed", () => {
  const makePressure = (overrides = {}) => ({
    ...pressureFromDraft(
      {
        name: "Lock Guild",
        goal: "Seal the river.",
        sign: "Chains rattle.",
        consequence: "Flood.",
        moves: ["One.", "Two.", "Three.", "Four."],
      },
      { id: "pressure:1", storyPoint: 5 },
    ),
    ...overrides,
  });
  const parent = baseParent();
  parent.counters = { ...parent.counters, pressure: 1 };
  const playerParent = {
    ...parent,
    pressures: [makePressure({ status: "dormant", recordsDormantAct: null })],
  };
  const playerWake = records({ pressures: [{ id: "pressure:1", status: "active" }] });
  const validation = validateRecordsResponse(playerWake, {
    probeId: "req-player-dormant",
    opening: false,
    existing: existingFromSnapshot(playerParent),
    parentSceneLocation: playerParent.scene.location,
    playerName: "Mira",
  });
  assert.equal(validation.ok, true, JSON.stringify(validation));
  assert.equal(validation.value.changes.pressures.length, 0);
  assert.ok(
    validation.notices.some(
      (notice) =>
        notice.code === "records_item_dropped" &&
        notice.path === "records.pressures[0]" &&
        notice.message === "Only the player can wake a pressure they set dormant.",
    ),
  );

  const forcedResponse = {
    recap: "Rain falls.",
    suggestions: [],
    usedComplication: false,
    changes: {
      npcs: [],
      quests: [],
      facts: [],
      pressures: [{ op: "update", id: "pressure:1", changes: { status: "active" } }],
      threads: { advanced: [], closed: [] },
    },
  };
  const reduced = reduceSnapshotResponse(forcedResponse, {
    kind: "act",
    rngKey: RNG2,
    parent: playerParent,
    storyPoint: playerParent.storyPoint + 1,
    rulesVersion: SAVE_VERSION,
    seed: SEED,
    sha256,
  });
  assert.equal(reduced.ok, true, JSON.stringify(reduced));
  assert.equal(reduced.snapshot.pressures[0].status, "dormant");
  assert.equal(reduced.snapshot.pressures[0].recordsDormantAct, null);
  assert.ok(
    reduced.notices.some(
      (notice) =>
        notice.code === "operation_rejected" &&
        notice.path === "changes.pressures[0].changes.status" &&
        notice.message === "Only the player can wake a pressure they set dormant.",
    ),
  );
  assert.ok(
    reduced.reducerIssues.some(
      (entry) =>
        entry.code === "invalid_transition" &&
        entry.path === "changes.pressures[0].changes.status" &&
        entry.message === "Only the player can wake a pressure they set dormant.",
    ),
  );

  const recordsParent = {
    ...parent,
    pressures: [makePressure({ status: "dormant", recordsDormantAct: 3 })],
  };
  const recordsWake = reduceActRaw(
    recordsParent,
    records({ pressures: [{ id: "pressure:1", status: "active" }] }),
  );
  assert.equal(recordsWake.validation.value.changes.pressures.length, 1);
  assert.equal(recordsWake.validation.value.changes.pressures[0].changes.status, "active");
  assert.equal(recordsWake.reduced.snapshot.pressures[0].status, "active");
  assert.equal(recordsWake.reduced.snapshot.pressures[0].recordsDormantAct, null);
});

test("correcting a pressure to its current status keeps the Records dormancy marker", () => {
  const parent = baseParent();
  parent.counters = { ...parent.counters, pressure: 1 };
  parent.pressures = [
    {
      ...pressureFromDraft(
        {
          name: "Lock Guild",
          goal: "Seal the river.",
          sign: "Chains rattle.",
          consequence: "Flood.",
          moves: ["One.", "Two.", "Three.", "Four."],
        },
        { id: "pressure:1", storyPoint: 5 },
      ),
      status: "dormant",
      recordsDormantAct: 2,
    },
  ];
  const unchanged = applyCorrection(parent, [
    { kind: "pressure", id: "pressure:1", changes: { status: "dormant" } },
  ]);
  assert.equal(unchanged.ok, true, JSON.stringify(unchanged));
  assert.equal(unchanged.snapshot.pressures[0].status, "dormant");
  assert.equal(unchanged.snapshot.pressures[0].recordsDormantAct, 2);
  const changed = applyCorrection(unchanged.snapshot, [
    { kind: "pressure", id: "pressure:1", changes: { status: "active" } },
  ]);
  assert.equal(changed.ok, true, JSON.stringify(changed));
  assert.equal(changed.snapshot.pressures[0].status, "active");
  assert.equal(changed.snapshot.pressures[0].recordsDormantAct, null);
});

test("a Roll or Back off on the chapter's first act allows an older pressure and blocks only the chapter Replan pressure", () => {
  const replanBlocked = "A pressure created by the current chapter Replan cannot change status yet.";
  const parent = baseParent();
  parent.storyPoint = 11;
  parent.plan.actCount = 10;
  parent.plan.chapterStartAct = 10;
  parent.plan.chapter = 2;
  parent.counters = { ...parent.counters, pressure: 1 };
  const offer = checkTierFields("risky", { stake: "Cross", onMiss: "Miss" });
  const checkId = checkIdFor(parent.storyPoint, parent.rngKey);
  parent.pendingCheck = {
    id: checkId,
    rulesVersion: SAVE_VERSION,
    storyPoint: parent.storyPoint,
    offer,
    result: rollCheck({ seed: SEED, checkId, offer, sha256 }),
  };
  parent.pressures = [
    {
      ...pressureFromDraft(
        {
          name: "Old threat",
          goal: "Goal.",
          sign: "Sign.",
          consequence: "Consequence.",
          moves: ["One.", "Two.", "Three.", "Four."],
        },
        { id: "pressure:1", storyPoint: 10 },
      ),
      lastMoveStoryPoint: parent.storyPoint,
    },
  ];
  for (const kind of ["roll", "back_off"]) {
    const allowed = reduceActRaw(parent, records({ pressures: [{ id: "pressure:1", status: "dormant" }] }), {
      kind,
      checkId,
    });
    assert.equal(allowed.validation.value.changes.pressures.length, 1, kind);
    assert.equal(allowed.reduced.snapshot.pressures[0].status, "dormant", kind);
    assert.equal(allowed.reduced.snapshot.pressures[0].recordsDormantAct, 10, kind);
    assert.equal(
      allowed.reduced.notices.some((notice) => notice.message === replanBlocked),
      false,
      kind,
    );
    const rejected = reduceActRaw(parent, records({ pressures: [{ id: "pressure:1", status: "dormant" }] }), {
      kind,
      checkId,
      parentChapterReplanPressureId: "pressure:1",
    });
    assert.equal(rejected.reduced.snapshot.pressures[0].status, "active", kind);
    assert.ok(
      rejected.reduced.notices.some(
        (notice) => notice.code === "operation_rejected" && notice.message === replanBlocked,
      ),
      kind,
    );
  }
});

test("chapter end resolves active, triggered, and Records-dormant pressures but leaves player-dormant pressures unchanged", () => {
  const pressure = (id, overrides = {}) => ({
    ...pressureFromDraft(
      {
        name: `Pressure ${id}`,
        goal: "Goal.",
        sign: "Sign.",
        consequence: "Consequence.",
        moves: ["One.", "Two.", "Three.", "Four."],
      },
      { id, storyPoint: 1 },
    ),
    ...overrides,
  });
  const parent = baseParent();
  parent.counters = { ...parent.counters, pressure: 4 };
  parent.plan.actCount = 3;
  parent.plan.threads[0] = planThread("thread:1", {
    stage: "finale",
    stageAct: 2,
    conclusionDeliveredAct: 2,
  });
  parent.pressures = [
    pressure("pressure:1", { status: "active" }),
    pressure("pressure:2", { status: "triggered", clock: { segments: 4, filled: 4 } }),
    pressure("pressure:3", { status: "dormant", recordsDormantAct: 2 }),
    pressure("pressure:4", { status: "dormant", recordsDormantAct: null }),
  ];
  const closed = reduceActRaw(parent, records({ closedThreads: ["thread:1"] }));
  assert.equal(closed.reduced.chapterEnd, null);
  assert.equal(closed.reduced.snapshot.plan.pendingChapterEnd, "thread:1");
  const result = reduceActRaw(closed.reduced.snapshot, records(), {
    direction: { kind: "aftermath" },
  });
  assert.equal(result.reduced.chapterEnd, 1);
  assert.deepEqual(
    result.reduced.snapshot.pressures.map((entry) => [entry.id, entry.status, entry.recordsDormantAct]),
    [
      ["pressure:1", "resolved", null],
      ["pressure:2", "resolved", null],
      ["pressure:3", "resolved", null],
      ["pressure:4", "dormant", null],
    ],
  );
  assert.deepEqual(
    result.reduced.operations.pressures
      .filter((entry) => entry.op === "update")
      .map((entry) => [entry.id, entry.changes.status]),
    [
      ["pressure:1", "resolved"],
      ["pressure:2", "resolved"],
      ["pressure:3", "resolved"],
    ],
  );
});

test("Opening carve-out applies the Plan, creates 0-1 pressure, drops closedThreads, and only creates the main fallback Lead", () => {
  const parent = createEmptyWorldSnapshot({ rngKey: RNG, storyPoint: 1, rulesVersion: SAVE_VERSION });
  const planInput = {
    mode: "opening",
    salvageSummary: "Plan salvage: 1 extra pressure dropped.",
    draft: {
      hook: "Hidden hook.",
      opening: "Opening situation.",
      threads: [
        {
          title: "Main",
          objective: "Main objective",
          lead: "Main lead",
          secret: "Main secret",
          turn: "Main turn",
          conclusion: "Main conclusion",
        },
        {
          title: "Side",
          objective: "Side objective",
          lead: "Side lead",
          secret: "Side secret",
          turn: "Side turn",
          conclusion: "Side conclusion",
        },
      ],
      pressures: [
        {
          name: "Lock Guild",
          goal: "Seal the river",
          sign: "Chains rattle",
          consequence: "The river is sealed.",
          moves: ["One.", "Two.", "Three.", "Four."],
        },
      ],
    },
  };
  const raw = records({
    scene: { location: "Dock", present: [] },
    advanced: ["thread:1", "thread:2"],
    closedThreads: ["thread:1"],
  });
  const validation = validateRecordsResponse(raw, {
    probeId: "req-open",
    opening: true,
    existing: {},
  });
  assert.equal(validation.ok, true, JSON.stringify(validation));
  const reduced = reduceSnapshotResponse(validation.value, {
    kind: "opening",
    rngKey: RNG,
    parent,
    storyPoint: 1,
    rulesVersion: SAVE_VERSION,
    plan: planInput,
    notices: validation.notices,
  });
  assert.equal(reduced.ok, true, JSON.stringify(reduced));
  const snapshot = reduced.snapshot;
  assert.equal(snapshot.plan.threads.length, 2);
  assert.equal(snapshot.plan.threads[0].id, "thread:1");
  assert.equal(snapshot.plan.threads[0].lastProgressStoryPoint, 0);
  assert.equal(snapshot.plan.threads[0].lastProgressAct, 0);
  assert.equal(snapshot.plan.threads[0].inPlay, false);
  assert.equal(snapshot.plan.idleActs, 0);
  assert.equal(snapshot.plan.actCount, 0);
  assert.equal(snapshot.pressures.length, 1);
  assert.equal(snapshot.pressures[0].id, "pressure:1");
  assert.equal(snapshot.pressures[0].cadence, 4);
  assert.deepEqual(snapshot.pressures[0].clock, { segments: 4, filled: 0 });
  assert.equal(snapshot.pressures[0].lastMoveStoryPoint, 1);
  assert.equal(snapshot.pressures[0].nudgedStoryPoint, null);
  const leads = snapshot.quests.filter((quest) => quest.threadId === "thread:1");
  assert.equal(leads.length, 1);
  assert.equal(leads[0].status, "offered");
  const pressureOp = reduced.operations.pressures.find((op) => op.op === "create");
  assert.equal(pressureOp.status, "active");
  assert.deepEqual(pressureOp.clock, { segments: 4, filled: 0 });
  assert.deepEqual(pressureOp.moves, ["One.", "Two.", "Three.", "Four."]);
  assert.ok(reduced.notices.some((notice) => notice.code === "plan_salvaged"));
  assert.equal(
    snapshot.plan.threads.some((thread) => thread.id === "thread:2" && thread.inPlay),
    false,
  );
  assert.deepEqual(reduced.operations.threads.advanced, ["thread:1"]);
  assert.ok(
    reduced.notices.some(
      (notice) => notice.code === "records_item_dropped" && notice.path === "records.advanced",
    ),
  );
  assert.deepEqual(snapshot.plan.threads[1], {
    id: "thread:2",
    title: "Side",
    objective: "Side objective",
    lead: "Side lead",
    secret: "Side secret",
    turn: "Side turn",
    conclusion: "Side conclusion",
    stage: "open",
    stageAct: 0,
    lastPushAct: 0,
    conclusionDeliveredAct: 0,
    lastProgressStoryPoint: 0,
    lastProgressAct: 0,
    addedAct: 0,
    pushes: 0,
    inPlay: false,
  });
});

test("Opening Records failure commits the plan and pressure without model ops or fallback Lead", () => {
  const parent = createEmptyWorldSnapshot({ rngKey: RNG, storyPoint: 1, rulesVersion: SAVE_VERSION });
  const validation = validateRecordsResponse(records(), {
    probeId: "req-open",
    opening: true,
    existing: {},
  });
  assert.equal(validation.ok, true);
  const reduced = reduceSnapshotResponse(validation.value, {
    kind: "opening",
    rngKey: RNG,
    parent,
    storyPoint: 1,
    rulesVersion: SAVE_VERSION,
    plan: {
      mode: "opening",
      draft: {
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
        pressures: [
          {
            name: "Pressure",
            goal: "Goal",
            sign: "Sign",
            consequence: "Consequence",
            moves: ["One", "Two", "Three", "Four"],
          },
        ],
      },
    },
    recordsFailed: true,
  });
  assert.equal(reduced.ok, true, JSON.stringify(reduced));
  assert.equal(reduced.snapshot.plan.threads.length, 1);
  assert.equal(reduced.snapshot.pressures.length, 1);
  assert.equal(reduced.snapshot.quests.length, 0);
  assert.equal(reduced.snapshot.scene.location, "Location not recorded");
});

test("opening quest backstop create and terminal linked quest leave plan counters and threads unchanged", () => {
  const empty = createEmptyWorldSnapshot({ rngKey: RNG, storyPoint: 1, rulesVersion: SAVE_VERSION });
  const planInput = {
    mode: "opening",
    draft: {
      hook: "Hook",
      opening: "Opening",
      threads: [
        {
          title: "Main",
          objective: "Main objective",
          lead: "Main lead",
          secret: "Main secret",
          turn: "Main turn",
          conclusion: "Main conclusion",
        },
        {
          title: "Side",
          objective: "Side objective",
          lead: "Side lead",
          secret: "Side secret",
          turn: "Side turn",
          conclusion: "Side conclusion",
        },
      ],
      pressures: [],
    },
  };
  const validation = validateRecordsResponse(
    records({
      scene: { location: "Dock", present: [] },
      quests: [
        {
          op: "create",
          ref: "new:quest:0",
          title: "Main goal",
          kind: "main",
          status: "active",
          objective: "Restore the locks.",
          threadId: "thread:1",
        },
      ],
    }),
    { probeId: "req-open-quest", opening: true, existing: {} },
  );
  assert.equal(validation.ok, true, JSON.stringify(validation));
  const reduced = reduceSnapshotResponse(validation.value, {
    kind: "opening",
    rngKey: RNG,
    parent: empty,
    storyPoint: 1,
    rulesVersion: SAVE_VERSION,
    plan: planInput,
    notices: validation.notices,
  });
  assert.equal(reduced.ok, true, JSON.stringify(reduced));
  const snapshot = reduced.snapshot;
  assert.equal(snapshot.plan.threads.length, 2);
  assert.equal(snapshot.plan.idleActs, 0);
  assert.equal(snapshot.plan.actCount, 0);
  assert.equal(snapshot.plan.threads[0].lastProgressStoryPoint, 0);
  assert.equal(snapshot.plan.threads[0].lastProgressAct, 0);
  assert.equal(snapshot.plan.threads[0].inPlay, false);
  assert.equal(snapshot.plan.threads[0].pushes, 0);
  assert.equal(snapshot.quests.length, 1);
  assert.equal(snapshot.quests[0].threadId, "thread:1");

  const parentWithTerminal = createEmptyWorldSnapshot({
    rngKey: RNG,
    storyPoint: 1,
    rulesVersion: SAVE_VERSION,
  });
  parentWithTerminal.counters.quest = 1;
  parentWithTerminal.quests = [
    {
      id: "quest:1",
      title: "Done",
      kind: "side",
      status: "resolved",
      objective: "Done.",
      involvedIds: [],
      threadId: "thread:1",
      due: null,
      dueShownStoryPoint: null,
    },
  ];
  const terminalValidation = validateRecordsResponse(records({ scene: { location: "Dock", present: [] } }), {
    probeId: "req-open-terminal",
    opening: true,
    existing: existingFromSnapshot(parentWithTerminal),
  });
  assert.equal(terminalValidation.ok, true, JSON.stringify(terminalValidation));
  const terminalReduced = reduceSnapshotResponse(terminalValidation.value, {
    kind: "opening",
    rngKey: RNG,
    parent: parentWithTerminal,
    storyPoint: 1,
    rulesVersion: SAVE_VERSION,
    plan: {
      mode: "opening",
      draft: {
        hook: "Hook",
        opening: "Opening",
        threads: [
          {
            title: "Main",
            objective: "Main objective",
            lead: "Main lead",
            secret: "Main secret",
            turn: "Main turn",
            conclusion: "Main conclusion",
          },
        ],
        pressures: [],
      },
    },
  });
  assert.equal(terminalReduced.ok, true, JSON.stringify(terminalReduced));
  assert.equal(
    terminalReduced.snapshot.plan.threads.some((thread) => thread.id === "thread:1"),
    true,
  );
  assert.equal(terminalReduced.snapshot.plan.threads[0].lastProgressAct, 0);
  assert.equal(terminalReduced.snapshot.plan.threads[0].inPlay, false);
  assert.equal(terminalReduced.snapshot.plan.idleActs, 0);
  assert.equal(terminalReduced.snapshot.quests[0].threadId, "thread:1");
  assert.deepEqual(terminalReduced.operations.threads.closed, []);
});

test("opening regeneration copies the unchanged plan and complete pressure-create operation", () => {
  const parent = createEmptyWorldSnapshot({ rngKey: RNG, storyPoint: 1, rulesVersion: SAVE_VERSION });
  const draftPlan = {
    mode: "opening",
    draft: {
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
        {
          title: "Side",
          objective: "Obj2",
          lead: "Lead2",
          secret: "Secret2",
          turn: "Turn 2",
          conclusion: "Conclusion 2",
        },
      ],
      pressures: [
        {
          name: "Pressure",
          goal: "Goal",
          sign: "Sign",
          consequence: "Consequence",
          moves: ["One", "Two", "Three", "Four"],
        },
      ],
    },
  };
  const firstValidation = validateRecordsResponse(records({ scene: { location: "Dock", present: [] } }), {
    probeId: "req-open",
    opening: true,
    existing: {},
  });
  const first = reduceSnapshotResponse(firstValidation.value, {
    kind: "opening",
    rngKey: RNG,
    parent,
    storyPoint: 1,
    rulesVersion: SAVE_VERSION,
    plan: draftPlan,
  });
  assert.equal(first.ok, true);
  const pressureOp = first.operations.pressures.find((op) => op.op === "create");
  assert.ok(pressureOp);
  const secondValidation = validateRecordsResponse(
    records({
      scene: { location: "Dock", present: [] },
      advanced: ["thread:1"],
      closedThreads: ["thread:1"],
    }),
    { probeId: "req-regen-open", opening: true, existing: {} },
  );
  const copied = reduceSnapshotResponse(secondValidation.value, {
    kind: "opening",
    rngKey: RNG2,
    parent,
    storyPoint: 1,
    rulesVersion: SAVE_VERSION,
    plan: {
      mode: "opening_copied",
      plan: first.snapshot.plan,
      pressureCreate: pressureOp,
    },
  });
  assert.equal(copied.ok, true, JSON.stringify(copied));
  assert.equal(canonicalJson(copied.snapshot.plan), canonicalJson(first.snapshot.plan));
  assert.equal(canonicalJson(copied.snapshot.pressures), canonicalJson(first.snapshot.pressures));
  assert.equal(
    canonicalJson(copied.operations.pressures.find((op) => op.op === "create")),
    canonicalJson(pressureOp),
  );
  assert.equal(copied.snapshot.plan.threads[0].lastProgressAct, 0);
  assert.equal(copied.snapshot.plan.threads[0].inPlay, false);
  assert.equal(copied.snapshot.quests.filter((quest) => quest.threadId === "thread:1").length, 1);
});

test("closed fact stubs keep clue scope so unlinked clues stay hidden and linked clues stay lasting", () => {
  const snapshot = baseParent();
  snapshot.npcs = [{ id: "npc:1", name: "Ferryman", knownToPlayer: true, status: "active" }];
  snapshot.counters = { ...snapshot.counters, npc: 1, fact: 2 };
  snapshot.facts = [
    {
      id: "fact:1",
      text: "A".repeat(300),
      kind: "clue",
      status: "closed",
      due: null,
      dueShownStoryPoint: null,
    },
    {
      id: "fact:2",
      text: "B".repeat(300),
      kind: "clue",
      aboutId: "npc:1",
      status: "closed",
      due: null,
      dueShownStoryPoint: null,
    },
  ];
  assert.equal(validateWorldSnapshot(snapshot).ok, true);
  const initialLength = canonicalJsonLength(snapshot);
  const fitted = fitSnapshotToBudget(snapshot, initialLength - 550);
  assert.equal(fitted.ok, true, JSON.stringify(fitted));
  assert.equal(fitted.snapshot.facts[0].text, "Closed fact.");
  assert.equal(fitted.snapshot.facts[0].kind, "clue");
  assert.equal(fitted.snapshot.facts[0].aboutId, undefined);
  assert.equal(fitted.snapshot.facts[1].text, "Closed fact.");
  assert.equal(fitted.snapshot.facts[1].kind, "clue");
  assert.equal(fitted.snapshot.facts[1].aboutId, "npc:1");
  assert.equal(validateWorldSnapshot(fitted.snapshot, { enforceBudget: false }).ok, true);
});

test("closed fact stubs stay valid through the reducer and a Turn document", () => {
  const parent = baseParent();
  parent.facts = [
    {
      id: "fact:1",
      text: "A".repeat(300),
      kind: "scene",
      aboutId: "player",
      status: "closed",
      due: null,
      dueShownStoryPoint: null,
    },
  ];
  parent.counters.fact = 1;
  const fittedParent = fitSnapshotToBudget(parent, canonicalJsonLength(parent) - 100);
  assert.equal(fittedParent.ok, true, JSON.stringify(fittedParent));
  assert.equal(fittedParent.snapshot.facts[0].text, "Closed fact.");
  const reduced = reduceActRaw(fittedParent.snapshot, records(), {});
  assert.equal(reduced.reduced.snapshot.facts[0].text, "Closed fact.");
  assert.equal(reduced.reduced.snapshot.facts[0].kind, "scene");
  assert.equal(validateWorldSnapshot(reduced.reduced.snapshot).ok, true);
  const snapshot = reduced.reduced.snapshot;
  const turn = {
    schemaVersion: SAVE_VERSION,
    id: "tavola:turn:00000000-0000-4000-8000-000000000002",
    campaignId: "tavola:campaign:00000000-0000-4000-8000-000000000001",
    parentId: "tavola:turn:00000000-0000-4000-8000-000000000001",
    kind: "correction",
    requestId: "req-corr",
    requestHash: "a".repeat(64),
    request: {
      kind: "correction",
      parentRequestId: "req-act",
      expectedHeadRequestId: "req-act",
      regenerateTargetRequestId: null,
      edits: [{ kind: "npc", id: "npc:1", changes: { summary: "Corrected." } }],
    },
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
    timing: { requestedAt: "2026-12-17T00:00:00.000Z", startedAt: null, proseReadyAt: null },
    stateAfter: snapshot,
    createdAt: "2026-12-17T00:00:00.000Z",
  };
  const validated = validateTurnDocument(turn);
  assert.equal(validated.ok, true, JSON.stringify(validated));
});

function cappedFactParent({ scene = 0, clues = 0, debts = 0 } = {}) {
  const parent = baseParent();
  parent.counters = { ...parent.counters, npc: 1, fact: 120 };
  parent.npcs = [{ id: "npc:1", name: "Ferryman", knownToPlayer: true, status: "active" }];
  const facts = [];
  let factNumber = 0;
  for (let index = 0; index < scene; index += 1) {
    factNumber += 1;
    facts.push({
      id: `fact:${factNumber}`,
      text: `Scene ${factNumber}.`,
      kind: "scene",
      status: "active",
      due: null,
      dueShownStoryPoint: null,
    });
  }
  for (let index = 0; index < clues; index += 1) {
    factNumber += 1;
    facts.push({
      id: `fact:${factNumber}`,
      text: `Clue ${factNumber}.`,
      kind: "clue",
      aboutId: "npc:1",
      status: "active",
      due: null,
      dueShownStoryPoint: null,
    });
  }
  for (let index = 0; index < debts; index += 1) {
    factNumber += 1;
    facts.push({
      id: `fact:${factNumber}`,
      text: `Debt ${factNumber}.`,
      kind: "debt",
      status: "active",
      due: null,
      dueShownStoryPoint: null,
    });
  }
  parent.facts = facts;
  return parent;
}

test("active fact cap recycler closes the oldest scene fact, then the oldest lasting clue, orders closes first, and rejects safely", () => {
  const lastingAdd = { op: "add", text: "New lasting clue.", kind: "clue", about: "npc:1" };

  {
    const { reduced } = reduceActRaw(
      cappedFactParent({ scene: 1, clues: 119 }),
      records({ facts: [lastingAdd] }),
    );
    const snapshot = reduced.snapshot;
    assert.equal(snapshot.facts.find((fact) => fact.id === "fact:1").status, "closed");
    assert.equal(snapshot.facts.find((fact) => fact.id === "fact:2").status, "active");
    const created = snapshot.facts.find((fact) => fact.id === "fact:121");
    assert.equal(created.status, "active");
    assert.equal(created.aboutId, "npc:1");
    assert.deepEqual(
      reduced.operations.facts.filter((entry) => entry.reason === "fact_cap"),
      [{ op: "close", id: "fact:1", reason: "fact_cap" }],
    );
    const recycled = reduced.notices.filter((notice) => notice.code === "fact_cap_recycled");
    assert.equal(recycled.length, 1);
    assert.equal(recycled[0].path, "facts");
    assert.equal(recycled[0].message, "Closed 1 old facts to make room for new ones.");
    assert.equal(
      reduced.notices.some((notice) => notice.code === "operation_rejected"),
      false,
    );
  }

  {
    const { reduced } = reduceActRaw(cappedFactParent({ clues: 120 }), records({ facts: [lastingAdd] }));
    const snapshot = reduced.snapshot;
    assert.equal(snapshot.facts.find((fact) => fact.id === "fact:1").status, "closed");
    assert.equal(snapshot.facts.find((fact) => fact.id === "fact:2").status, "active");
    assert.equal(snapshot.facts.find((fact) => fact.id === "fact:121").status, "active");
    assert.deepEqual(
      reduced.operations.facts.filter((entry) => entry.reason === "fact_cap"),
      [{ op: "close", id: "fact:1", reason: "fact_cap" }],
    );
    assert.equal(reduced.notices.filter((notice) => notice.code === "fact_cap_recycled").length, 1);
  }

  {
    const { reduced } = reduceActRaw(
      cappedFactParent({ clues: 120 }),
      records({ facts: [{ op: "add", text: "New scene detail.", kind: "scene" }] }),
    );
    const snapshot = reduced.snapshot;
    assert.equal(snapshot.facts.length, 120);
    assert.equal(
      snapshot.facts.every((fact) => fact.status === "active"),
      true,
    );
    assert.equal(
      reduced.operations.facts.some((entry) => entry.op === "close"),
      false,
    );
    const rejected = reduced.notices.filter((notice) => notice.code === "operation_rejected");
    assert.equal(rejected.length, 1);
    assert.equal(rejected[0].path, "changes.facts[0]");
    assert.equal(
      reduced.notices.some((notice) => notice.code === "fact_cap_recycled"),
      false,
    );
  }

  {
    const { reduced } = reduceActRaw(
      cappedFactParent({ scene: 5, clues: 115 }),
      records({
        scene: { location: "New dock", present: [], newScene: true },
        facts: [lastingAdd],
      }),
    );
    const snapshot = reduced.snapshot;
    assert.equal(snapshot.facts.find((fact) => fact.id === "fact:1").status, "closed");
    for (let id = 2; id <= 5; id += 1) {
      assert.equal(snapshot.facts.find((fact) => fact.id === `fact:${id}`).status, "closed");
    }
    const created = snapshot.facts.find((fact) => fact.id === "fact:121");
    assert.equal(created.status, "active");
    assert.deepEqual(
      reduced.operations.facts
        .filter((entry) => entry.op === "close" && entry.reason)
        .map((entry) => [entry.id, entry.reason]),
      [
        ["fact:1", "fact_cap"],
        ["fact:2", "scene_change"],
        ["fact:3", "scene_change"],
        ["fact:4", "scene_change"],
        ["fact:5", "scene_change"],
      ],
    );
    assert.equal(reduced.notices.filter((notice) => notice.code === "fact_cap_recycled").length, 1);
    assert.equal(reduced.notices.filter((notice) => notice.code === "scene_facts_closed").length, 1);
  }

  {
    const { reduced } = reduceActRaw(cappedFactParent({ debts: 120 }), records({ facts: [lastingAdd] }));
    const snapshot = reduced.snapshot;
    assert.equal(snapshot.facts.length, 120);
    assert.equal(
      snapshot.facts.every((fact) => fact.status === "active" && fact.kind === "debt"),
      true,
    );
    assert.equal(
      reduced.operations.facts.some((entry) => entry.op === "close"),
      false,
    );
    assert.equal(reduced.notices.filter((notice) => notice.code === "operation_rejected").length, 1);
    assert.equal(
      reduced.notices.some((notice) => notice.code === "fact_cap_recycled"),
      false,
    );
  }

  {
    const { reduced } = reduceActRaw(
      cappedFactParent({ clues: 120 }),
      records({
        facts: [lastingAdd, { op: "close", id: "fact:1" }],
      }),
    );
    const snapshot = reduced.snapshot;
    const closed = snapshot.facts.find((fact) => fact.id === "fact:1");
    assert.equal(closed.status, "closed");
    assert.equal(snapshot.facts.find((fact) => fact.id === "fact:121").status, "active");
    assert.deepEqual(reduced.operations.facts, [
      { op: "close", id: "fact:1" },
      { op: "add", id: "fact:121", text: "New lasting clue.", kind: "clue", about: "npc:1" },
    ]);
    assert.equal(
      reduced.notices.some((notice) => notice.code === "fact_cap_recycled"),
      false,
    );
  }

  {
    const { reduced } = reduceActRaw(
      cappedFactParent({ scene: 2, clues: 118 }),
      records({ facts: [lastingAdd, lastingAdd] }),
    );
    const snapshot = reduced.snapshot;
    assert.equal(snapshot.facts.find((fact) => fact.id === "fact:1").status, "closed");
    assert.equal(snapshot.facts.find((fact) => fact.id === "fact:2").status, "closed");
    assert.equal(snapshot.facts.find((fact) => fact.id === "fact:121").status, "active");
    assert.equal(snapshot.facts.find((fact) => fact.id === "fact:122").status, "active");
    const recycled = reduced.notices.filter((notice) => notice.code === "fact_cap_recycled");
    assert.equal(recycled.length, 1);
    assert.equal(recycled[0].message, "Closed 2 old facts to make room for new ones.");
    assert.deepEqual(
      reduced.operations.facts.filter((entry) => entry.reason === "fact_cap").map((entry) => entry.id),
      ["fact:1", "fact:2"],
    );
  }

  {
    const parent = cappedFactParent({ debts: 120 });
    const reduced = reduceSnapshotResponse(
      {
        recap: "Recap.",
        suggestions: [],
        usedComplication: false,
        changes: {
          npcs: [],
          pressures: [],
          quests: [],
          facts: [{ op: "add", id: "fact:new", text: "Bad link.", kind: "clue", about: "npc:999" }],
          threads: { advanced: [], closed: [] },
          scene: { location: "Dock" },
        },
      },
      {
        kind: "act",
        rngKey: RNG2,
        parent,
        storyPoint: parent.storyPoint + 1,
        rulesVersion: SAVE_VERSION,
        seed: SEED,
        sha256,
      },
    );
    assert.equal(reduced.ok, true, JSON.stringify(reduced));
    const rejected = reduced.notices.filter((notice) => notice.code === "operation_rejected");
    assert.equal(rejected.length, 1);
    assert.equal(rejected[0].path, "changes.facts[0]");
    assert.equal(
      reduced.notices.some((notice) => notice.code === "optional_ref_dropped"),
      false,
    );
    assert.equal(
      reduced.notices.some((notice) => notice.code === "fact_cap_recycled"),
      false,
    );
  }
});

test("a Turn with a fact_cap close validates", () => {
  const parent = cappedFactParent({ scene: 1, clues: 119 });
  const { reduced } = reduceActRaw(
    parent,
    records({ facts: [{ op: "add", text: "New lasting clue.", kind: "clue", about: "npc:1" }] }),
  );
  assert.equal(
    reduced.operations.facts.some((entry) => entry.op === "close" && entry.reason === "fact_cap"),
    true,
  );
  const model = {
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
  const now = "2026-12-17T00:00:00.000Z";
  const request = {
    kind: "act",
    parentRequestId: "req-parent",
    expectedHeadRequestId: "req-parent",
    regenerateTargetRequestId: null,
    action: { kind: "do", text: "Add a clue." },
  };
  const turn = {
    schemaVersion: SAVE_VERSION,
    id: "tavola:turn:00000000-0000-4000-8000-000000000002",
    campaignId: "tavola:campaign:00000000-0000-4000-8000-000000000001",
    parentId: "tavola:turn:00000000-0000-4000-8000-000000000001",
    kind: "act",
    requestId: "req-act",
    requestHash: sha256(canonicalJson(request)),
    request,
    storyPoint: reduced.snapshot.storyPoint,
    rulesVersion: SAVE_VERSION,
    response: { prose: "Prose.", recap: "Recap.", suggestions: [] },
    roll: null,
    backOff: null,
    move: null,
    operations: reduced.operations,
    notices: reduced.notices,
    model,
    records: { status: "applied", model, failureCode: null },
    checkDecision: { status: "none", model, failureCode: null },
    planCall: null,
    push: null,
    direction: null,
    chapterEnd: null,
    chapterCard: null,
    chapterReplanCopy: null,
    timing: { requestedAt: now, startedAt: now, proseReadyAt: now },
    stateAfter: reduced.snapshot,
    createdAt: now,
  };
  const validated = validateTurnDocument(turn);
  assert.equal(validated.ok, true, JSON.stringify(validated.errors));
});

test("direct side closes stay ignored at every main stage and on a Roll, while quest-mediated and main closes work", () => {
  for (const stage of ["open", "turned", "finale"]) {
    const parent = baseParent();
    parent.plan.threads[0] = planThread("thread:1", {
      stage,
      stageAct: stage === "open" ? 0 : 2,
      conclusionDeliveredAct: stage === "finale" ? 2 : 0,
    });
    const { reduced } = reduceActRaw(parent, records({ closedThreads: ["thread:2"] }));
    assert.equal(
      reduced.snapshot.plan.threads.some((thread) => thread.id === "thread:2"),
      true,
      stage,
    );
    assert.equal(reduced.notices.filter((notice) => notice.code === "side_close_ignored").length, 1, stage);
    assert.deepEqual(reduced.operations.threads.closed, [], stage);
  }

  const rollParent = baseParent();
  const offer = checkTierFields("risky", {
    stake: "Cross",
    onMiss: "Miss",
  });
  const checkId = checkIdFor(rollParent.storyPoint, rollParent.rngKey);
  rollParent.pendingCheck = {
    id: checkId,
    rulesVersion: SAVE_VERSION,
    storyPoint: rollParent.storyPoint,
    offer,
    result: rollCheck({ seed: SEED, checkId, offer, sha256 }),
  };
  const rolled = reduceActRaw(rollParent, records({ closedThreads: ["thread:2"] }), {
    kind: "roll",
    checkId,
  });
  assert.equal(
    rolled.reduced.snapshot.plan.threads.some((thread) => thread.id === "thread:2"),
    true,
  );
  assert.equal(rolled.reduced.notices.filter((notice) => notice.code === "side_close_ignored").length, 1);
  assert.deepEqual(rolled.reduced.operations.threads.closed, []);

  const combinedParent = baseParent();
  combinedParent.quests = [
    {
      id: "quest:1",
      title: "Side job",
      kind: "side",
      status: "active",
      objective: "Try.",
      involvedIds: [],
      threadId: "thread:2",
      due: null,
      dueShownStoryPoint: null,
    },
  ];
  const combined = reduceActRaw(
    combinedParent,
    records({
      closedThreads: ["thread:2"],
      quests: [{ op: "update", id: "quest:1", changes: { status: "abandoned" } }],
    }),
  );
  assert.equal(
    combined.reduced.snapshot.plan.threads.some((thread) => thread.id === "thread:2"),
    false,
  );
  assert.deepEqual(combined.reduced.operations.threads.closed, ["thread:2"]);
  assert.equal(
    combined.reduced.notices.some((notice) => notice.code === "side_close_ignored"),
    false,
  );
  const closedQuest = combined.reduced.snapshot.quests.find((quest) => quest.id === "quest:1");
  assert.equal(closedQuest.status, "abandoned");
  assert.equal("threadId" in closedQuest, false);

  for (const stage of ["open", "turned", "finale"]) {
    const parent = baseParent();
    parent.plan.threads[0] = planThread("thread:1", {
      stage,
      stageAct: stage === "open" ? 0 : 2,
      conclusionDeliveredAct: stage === "finale" ? 2 : 0,
    });
    const { reduced } = reduceActRaw(parent, records({ closedThreads: ["thread:1"] }));
    if (stage === "open") {
      assert.equal(
        reduced.snapshot.plan.threads.some((thread) => thread.id === "thread:1"),
        true,
      );
      assert.equal(
        reduced.notices.some((notice) => notice.code === "main_close_ignored"),
        true,
      );
    } else if (stage === "turned") {
      assert.equal(
        reduced.snapshot.plan.threads.some((thread) => thread.id === "thread:1"),
        true,
      );
      assert.equal(reduced.snapshot.plan.mainConclusionDue, true);
      assert.equal(
        reduced.notices.some((notice) => notice.code === "main_conclusion_due"),
        true,
      );
    } else {
      assert.equal(
        reduced.snapshot.plan.threads.some((thread) => thread.id === "thread:1"),
        false,
      );
      assert.equal(reduced.chapterEnd, null);
      assert.equal(reduced.snapshot.plan.pendingChapterEnd, "thread:1");
    }
  }

  const transitionCases = [
    { from: "offered", to: "resolved", applies: true },
    { from: "offered", to: "abandoned", applies: true },
    { from: "offered", to: "active", applies: true },
    { from: "active", to: "resolved", applies: true },
    { from: "resolved", to: "active", applies: false },
    { from: "resolved", to: "offered", applies: false },
    { from: "abandoned", to: "active", applies: false },
  ];
  for (const row of transitionCases) {
    const parent = baseParent();
    parent.quests = [
      {
        id: "quest:1",
        title: "Side job",
        kind: "side",
        status: row.from,
        objective: "Try.",
        involvedIds: [],
        due: null,
        dueShownStoryPoint: null,
      },
    ];
    const { reduced, validation } = reduceActRaw(
      parent,
      records({ quests: [{ op: "update", id: "quest:1", changes: { status: row.to } }] }),
    );
    const quest = reduced.snapshot.quests.find((entry) => entry.id === "quest:1");
    if (row.applies) {
      assert.equal(quest.status, row.to, `${row.from} to ${row.to}`);
      assert.equal(validation.value.changes.quests.length, 1);
    } else {
      assert.equal(quest.status, row.from, `${row.from} to ${row.to}`);
      assert.equal(validation.value.changes.quests.length, 0);
      assert.ok(
        validation.notices.some(
          (notice) => notice.code === "records_item_dropped" && notice.path === "records.quests[0]",
        ),
      );
    }
  }
});

test("a triggered pressure normalizes a Records active proposal to a no-op while other transitions stay rejected", () => {
  const parent = baseParent();
  parent.counters.pressure = 1;
  parent.pressures = [
    {
      id: "pressure:1",
      name: "The Festival Tide",
      goal: "Flush the harbor.",
      sign: "Drums swell.",
      consequence: "By dusk the festival forces a choice.",
      moves: [
        "Vendors light stalls.",
        "Boat crews shift cargo.",
        "Guards sweep the gates.",
        "The tide bell tolls.",
      ],
      status: "triggered",
      clock: { segments: 4, filled: 4 },
      cadence: 4,
      lastMoveStoryPoint: 1,
      nudgedStoryPoint: null,
      triggerShown: true,
      recordsDormantAct: null,
    },
  ];

  // triggered -> active is a harmless no-op: no rejection notice, status unchanged.
  const { reduced: activeResult } = reduceActRaw(
    parent,
    records({ pressures: [{ id: "pressure:1", status: "active" }] }),
  );
  assert.equal(activeResult.snapshot.pressures[0].status, "triggered");
  assert.equal(
    activeResult.notices.some(
      (notice) => notice.code === "records_item_dropped" && notice.path.includes("pressures"),
    ),
    false,
    "triggered to active emits no rejection notice",
  );

  // triggered -> dormant is still rejected: the latched state is code-owned.
  const { reduced: dormantResult } = reduceActRaw(
    parent,
    records({ pressures: [{ id: "pressure:1", status: "dormant" }] }),
  );
  assert.equal(dormantResult.snapshot.pressures[0].status, "triggered");
  assert.ok(
    dormantResult.notices.some(
      (notice) =>
        notice.code === "records_item_dropped" &&
        notice.message === "This pressure status change is not valid.",
    ),
    "triggered to dormant is still rejected",
  );

  // triggered -> resolved is still rejected: Records cannot resolve a pressure.
  const { reduced: resolvedResult } = reduceActRaw(
    parent,
    records({ pressures: [{ id: "pressure:1", status: "resolved" }] }),
  );
  assert.equal(resolvedResult.snapshot.pressures[0].status, "triggered");
  assert.ok(
    resolvedResult.notices.some(
      (notice) =>
        notice.code === "records_item_dropped" && notice.message === "Records cannot resolve a pressure.",
    ),
    "triggered to resolved is still rejected",
  );
});

test("Records progress or linked quest activity wakes an idle side thread into the Narrator plan again", () => {
  const parent = baseParent();
  parent.plan = {
    ...parent.plan,
    actCount: 20,
    chapterStartAct: 0,
    story: 1,
    storyStartChapter: 1,
    storyChapters: 3,
    threads: [
      planThread("thread:1", { inPlay: true }),
      planThread("thread:2", { inPlay: true }),
      planThread("thread:3"),
    ],
  };
  parent.quests = [
    {
      id: "quest:1",
      title: "Side job",
      kind: "side",
      status: "offered",
      objective: "Try.",
      involvedIds: [],
      threadId: "thread:2",
      due: null,
      dueShownStoryPoint: null,
    },
  ];
  assert.deepEqual(
    narratorVisiblePlanThreads(parent.plan, null).map((thread) => thread.id),
    ["thread:1"],
  );
  const progressed = reduceActRaw(parent, records({ advanced: ["thread:2"] }));
  const visibleAfterProgress = narratorVisiblePlanThreads(progressed.reduced.snapshot.plan, null);
  assert.equal(progressed.reduced.snapshot.plan.threads[1].lastProgressAct, 21);
  assert.deepEqual(
    visibleAfterProgress.map((thread) => thread.id),
    ["thread:1", "thread:2"],
  );
  const questProgress = reduceActRaw(
    parent,
    records({ quests: [{ op: "update", id: "quest:1", changes: { status: "active" } }] }),
  );
  const visibleAfterQuest = narratorVisiblePlanThreads(questProgress.reduced.snapshot.plan, null);
  assert.equal(questProgress.reduced.snapshot.plan.threads[1].lastProgressAct, 21);
  assert.deepEqual(
    visibleAfterQuest.map((thread) => thread.id),
    ["thread:1", "thread:2"],
  );
});

test("in-world time advances from Records only when prose shows time passing", () => {
  const advance = (time, proposal) => {
    const parent = baseParent({ time });
    const { reduced } = reduceActRaw(
      parent,
      records({ scene: { location: "Dock", present: [], time: proposal } }),
    );
    return reduced.snapshot.time;
  };
  assert.deepEqual(advance({ day: 3, part: "evening" }, { part: "morning" }), {
    day: 4,
    part: "morning",
  });
  assert.deepEqual(advance({ day: 3, part: "evening" }, { part: "evening", days: 1 }), {
    day: 4,
    part: "evening",
  });
  assert.deepEqual(advance({ day: 3, part: "night" }, { part: "afternoon", days: 5 }), {
    day: 8,
    part: "afternoon",
  });
  assert.deepEqual(advance({ day: 3, part: "morning" }, { part: "afternoon" }), {
    day: 3,
    part: "afternoon",
  });
  assert.deepEqual(advance({ day: 3, part: "morning" }, { part: "morning" }), {
    day: 3,
    part: "morning",
  });
  const unchanged = reduceActRaw(baseParent({ time: { day: 3, part: "evening" } }), records());
  assert.deepEqual(unchanged.reduced.snapshot.time, { day: 3, part: "evening" });

  const pastMaxParent = baseParent({ time: { day: 9999, part: "evening" } });
  const pastMax = reduceActRaw(
    pastMaxParent,
    records({ scene: { location: "Dock", present: [], time: { part: "morning" } } }),
  );
  assert.deepEqual(pastMax.reduced.snapshot.time, { day: 9999, part: "evening" });
  assert.ok(pastMax.reduced.notices.some((notice) => notice.code === "time_invalid"));

  const badPartParent = baseParent({ time: { day: 3, part: "evening" } });
  const badPartValidation = validateFor(
    badPartParent,
    records({ scene: { location: "Dock", present: [], time: { part: "noon" } } }),
  );
  assert.equal(badPartValidation.value.changes.scene.time, undefined);
  assert.ok(badPartValidation.notices.some((notice) => notice.code === "time_invalid"));
  const extraKeyValidation = validateFor(
    badPartParent,
    records({ scene: { location: "Dock", present: [], time: { part: "morning", extra: true } } }),
  );
  assert.equal(extraKeyValidation.value.changes.scene.time, undefined);
  assert.ok(extraKeyValidation.notices.some((notice) => notice.code === "time_invalid"));
  const tooManyDays = validateFor(
    badPartParent,
    records({ scene: { location: "Dock", present: [], time: { part: "morning", days: 31 } } }),
  );
  assert.equal(tooManyDays.value.changes.scene.time, undefined);
  assert.ok(tooManyDays.notices.some((notice) => notice.code === "time_invalid"));
  const acceptedTime = validateFor(
    badPartParent,
    records({ scene: { location: "Dock", present: [], time: { part: "morning", days: 2 } } }),
  );
  assert.deepEqual(acceptedTime.value.changes.scene.time, { part: "morning", days: 2 });

  const failedParent = baseParent({ time: { day: 3, part: "evening" } });
  const failed = reduceActRaw(
    failedParent,
    records({ scene: { location: "Dock", present: [], time: { part: "morning" } } }),
    { recordsFailed: true },
  );
  assert.deepEqual(failed.reduced.snapshot.time, { day: 3, part: "evening" });

  const openingParent = createEmptyWorldSnapshot({
    rngKey: RNG,
    storyPoint: 1,
    rulesVersion: SAVE_VERSION,
  });
  const openingDefault = openingOutcome({
    raw: records(),
    probeId: "req-open-default",
    rngKey: RNG,
    parent: openingParent,
    storyPoint: 1,
    rulesVersion: SAVE_VERSION,
  });
  assert.equal(openingDefault.ok, true, JSON.stringify(openingDefault));
  assert.deepEqual(openingDefault.snapshot.time, { day: 1, part: "morning" });
  const openingPart = openingOutcome({
    raw: records({ scene: { location: "Dock", present: [], time: { part: "evening", days: 5 } } }),
    probeId: "req-open-part",
    rngKey: RNG,
    parent: openingParent,
    storyPoint: 1,
    rulesVersion: SAVE_VERSION,
  });
  assert.equal(openingPart.ok, true, JSON.stringify(openingPart));
  assert.deepEqual(openingPart.snapshot.time, { day: 1, part: "evening" });
});

test("scene correction edits day and part within bounds", () => {
  const parent = baseParent({ time: { day: 3, part: "evening" } });
  const changed = applyCorrection(parent, [{ kind: "scene", changes: { day: 4, part: "morning" } }]);
  assert.equal(changed.ok, true, JSON.stringify(changed));
  assert.deepEqual(changed.snapshot.time, { day: 4, part: "morning" });
  for (const changes of [{ day: 0 }, { day: 10000 }, { day: 1.5 }, { part: "noon" }]) {
    const bad = applyCorrection(parent, [{ kind: "scene", changes }]);
    assert.equal(bad.ok, false, JSON.stringify(changes));
  }
});

test("Records converts relative due times from the turn-end time and drops invalid due values without failing the op", () => {
  const parent = baseParent({ time: { day: 3, part: "evening" } });
  const valid = reduceActRaw(
    parent,
    records({
      scene: { location: "Dock", present: [], time: { part: "night" } },
      facts: [{ op: "add", text: "Bring the lantern.", kind: "promise", due: { days: 1, part: "morning" } }],
      quests: [
        {
          op: "create",
          ref: "new:quest:0",
          title: "Pay the debt",
          kind: "side",
          objective: "Pay it.",
          due: { days: 2, part: "evening" },
        },
      ],
    }),
  );
  assert.deepEqual(valid.reduced.snapshot.time, { day: 3, part: "night" });
  const fact = valid.reduced.snapshot.facts.find((entry) => entry.text === "Bring the lantern.");
  assert.deepEqual(fact.due, { day: 4, part: "morning" });
  assert.equal(fact.dueShownStoryPoint, null);
  assert.deepEqual(valid.reduced.operations.facts[0].due, { day: 4, part: "morning" });
  const quest = valid.reduced.snapshot.quests.find((entry) => entry.title === "Pay the debt");
  assert.deepEqual(quest.due, { day: 5, part: "evening" });
  assert.equal(quest.dueShownStoryPoint, null);

  const earlier = reduceActRaw(
    parent,
    records({
      scene: { location: "Dock", present: [], time: { part: "night" } },
      facts: [{ op: "add", text: "Too early.", kind: "promise", due: { days: 0, part: "morning" } }],
    }),
  );
  const earlierFact = earlier.reduced.snapshot.facts.find((entry) => entry.text === "Too early.");
  assert.equal(earlierFact.due, null);
  assert.ok(
    earlier.validation.notices.some(
      (notice) => notice.code === "records_item_dropped" && notice.path === "records.facts[0].due",
    ),
  );

  const tooFar = reduceActRaw(
    parent,
    records({
      scene: { location: "Dock", present: [], time: { part: "night" } },
      facts: [{ op: "add", text: "Too far.", kind: "promise", due: { days: 31, part: "morning" } }],
    }),
  );
  const tooFarFact = tooFar.reduced.snapshot.facts.find((entry) => entry.text === "Too far.");
  assert.equal(tooFarFact.due, null);
  assert.equal(tooFarFact.status, "active", "the fact still applies when its due time is refused");
  assert.ok(
    tooFar.validation.notices.some(
      (notice) => notice.code === "records_item_dropped" && notice.path === "records.facts[0].due",
    ),
  );

  const samePart = reduceActRaw(
    parent,
    records({
      scene: { location: "Dock", present: [], time: { part: "night" } },
      facts: [{ op: "add", text: "Due now.", kind: "promise", due: { days: 0, part: "night" } }],
    }),
  );
  assert.deepEqual(samePart.reduced.snapshot.facts.find((entry) => entry.text === "Due now.").due, {
    day: 3,
    part: "night",
  });

  const updateParent = baseParent({
    time: { day: 3, part: "morning" },
    quests: [
      {
        id: "quest:1",
        title: "Pay the debt",
        kind: "side",
        status: "active",
        objective: "Pay it.",
        involvedIds: [],
        due: { day: 2, part: "morning" },
        dueShownStoryPoint: 4,
      },
    ],
  });
  const updated = reduceActRaw(
    updateParent,
    records({
      quests: [{ op: "update", id: "quest:1", changes: { due: { days: 1, part: "morning" } } }],
    }),
  );
  assert.deepEqual(updated.reduced.snapshot.quests[0].due, { day: 4, part: "morning" });
  assert.equal(updated.reduced.snapshot.quests[0].dueShownStoryPoint, null);
  assert.deepEqual(updated.reduced.operations.quests[0].changes.due, { day: 4, part: "morning" });

  const cleared = reduceActRaw(
    updateParent,
    records({
      quests: [{ op: "update", id: "quest:1", changes: { due: null } }],
    }),
  );
  assert.equal(cleared.reduced.snapshot.quests[0].due, null);
  assert.equal(cleared.reduced.snapshot.quests[0].dueShownStoryPoint, null);
});

test("fact and quest corrections set and clear due and reset the shown story point", () => {
  const parent = baseParent({
    quests: [
      {
        id: "quest:1",
        title: "Pay the debt",
        kind: "side",
        status: "active",
        objective: "Pay it.",
        involvedIds: [],
        due: { day: 3, part: "evening" },
        dueShownStoryPoint: 4,
      },
    ],
    facts: [
      {
        id: "fact:1",
        text: "Bring the lantern.",
        kind: "promise",
        status: "active",
        due: { day: 2, part: "morning" },
        dueShownStoryPoint: 4,
      },
    ],
  });
  const changed = applyCorrection(parent, [
    { kind: "quest", id: "quest:1", changes: { due: { day: 5, part: "morning" } } },
    { kind: "fact", id: "fact:1", changes: { due: { day: 4, part: "night" } } },
  ]);
  assert.equal(changed.ok, true, JSON.stringify(changed));
  assert.deepEqual(changed.snapshot.quests[0].due, { day: 5, part: "morning" });
  assert.equal(changed.snapshot.quests[0].dueShownStoryPoint, null);
  assert.deepEqual(changed.snapshot.facts[0].due, { day: 4, part: "night" });
  assert.equal(changed.snapshot.facts[0].dueShownStoryPoint, null);

  const cleared = applyCorrection(parent, [
    { kind: "quest", id: "quest:1", changes: { due: null } },
    { kind: "fact", id: "fact:1", changes: { due: null } },
  ]);
  assert.equal(cleared.ok, true, JSON.stringify(cleared));
  assert.equal(cleared.snapshot.quests[0].due, null);
  assert.equal(cleared.snapshot.quests[0].dueShownStoryPoint, null);
  assert.equal(cleared.snapshot.facts[0].due, null);
  assert.equal(cleared.snapshot.facts[0].dueShownStoryPoint, null);

  for (const bad of [
    { day: 0, part: "morning" },
    { day: 10000, part: "morning" },
    { day: 1.5, part: "morning" },
    { day: 2, part: "noon" },
    { part: "morning" },
  ]) {
    const rejected = applyCorrection(parent, [{ kind: "fact", id: "fact:1", changes: { due: bad } }]);
    assert.equal(rejected.ok, false, JSON.stringify(bad));
  }
});

test("a due quest that fires and is rescheduled in the same Records reply keeps the new due unshown", () => {
  const parent = baseParent({
    time: { day: 2, part: "morning" },
    quests: [
      {
        id: "quest:1",
        title: "Pay the debt",
        kind: "side",
        status: "active",
        objective: "Pay it.",
        involvedIds: [],
        due: { day: 1, part: "evening" },
        dueShownStoryPoint: null,
      },
    ],
  });
  const rescheduled = reduceActRaw(
    parent,
    records({
      quests: [{ op: "update", id: "quest:1", changes: { due: { days: 1, part: "morning" } } }],
    }),
    { direction: { kind: "due", recordKind: "quest", recordId: "quest:1" } },
  );
  const quest = rescheduled.reduced.snapshot.quests[0];
  assert.deepEqual(quest.due, { day: 3, part: "morning" });
  assert.equal(quest.dueShownStoryPoint, null);
});

test("resending the same due time keeps the shown story point in Records and corrections", () => {
  const parent = baseParent({
    time: { day: 2, part: "morning" },
    quests: [
      {
        id: "quest:1",
        title: "Pay the debt",
        kind: "side",
        status: "active",
        objective: "Pay it.",
        involvedIds: [],
        due: { day: 3, part: "morning" },
        dueShownStoryPoint: 4,
      },
    ],
    facts: [
      {
        id: "fact:1",
        text: "Bring the lantern.",
        kind: "promise",
        status: "active",
        due: { day: 3, part: "morning" },
        dueShownStoryPoint: 4,
      },
    ],
  });
  const updated = reduceActRaw(
    parent,
    records({
      quests: [{ op: "update", id: "quest:1", changes: { due: { days: 1, part: "morning" } } }],
    }),
  );
  assert.deepEqual(updated.reduced.snapshot.quests[0].due, { day: 3, part: "morning" });
  assert.equal(updated.reduced.snapshot.quests[0].dueShownStoryPoint, 4);

  const corrected = applyCorrection(parent, [
    { kind: "quest", id: "quest:1", changes: { due: { day: 3, part: "morning" } } },
    { kind: "fact", id: "fact:1", changes: { due: { day: 3, part: "morning" } } },
  ]);
  assert.equal(corrected.ok, true, JSON.stringify(corrected));
  assert.equal(corrected.snapshot.quests[0].dueShownStoryPoint, 4);
  assert.equal(corrected.snapshot.facts[0].dueShownStoryPoint, 4);
});

test("Records drops due from a fact kind other than promise or debt and keeps the fact", () => {
  const parent = baseParent({ time: { day: 2, part: "morning" } });
  const outcome = reduceActRaw(
    parent,
    records({
      facts: [
        { op: "add", text: "Scene detail.", kind: "scene", due: { days: 1, part: "morning" } },
        { op: "add", text: "A promise.", kind: "promise", due: { days: 1, part: "morning" } },
        { op: "add", text: "A debt.", kind: "debt", due: { days: 1, part: "morning" } },
      ],
    }),
  );
  const sceneFact = outcome.reduced.snapshot.facts.find((entry) => entry.text === "Scene detail.");
  assert.equal(sceneFact.status, "active");
  assert.equal(sceneFact.due, null);
  assert.ok(
    outcome.validation.notices.some(
      (notice) =>
        notice.code === "records_item_dropped" &&
        notice.path === "records.facts[0].due" &&
        notice.message === "A due time is allowed only on a promise or debt fact and was removed.",
    ),
  );
  assert.deepEqual(outcome.reduced.snapshot.facts.find((entry) => entry.text === "A promise.").due, {
    day: 3,
    part: "morning",
  });
  assert.deepEqual(outcome.reduced.snapshot.facts.find((entry) => entry.text === "A debt.").due, {
    day: 3,
    part: "morning",
  });
});

function testPressure(id = "pressure:1", overrides = {}) {
  return {
    ...pressureFromDraft(
      {
        name: "Lock Guild",
        goal: "Seal the river.",
        sign: "Chains rattle.",
        consequence: "Flood.",
        moves: ["One.", "Two.", "Three.", "Four."],
      },
      { id, storyPoint: 5 },
    ),
    ...overrides,
  };
}

test("instant act returns roll and resolvedOffer, keeps Ideas, and applies its linked Miss with the check id", () => {
  const parent = baseParent({
    counters: { npc: 0, quest: 10, pressure: 1, fact: 20, thread: 3 },
    pressures: [testPressure("pressure:1", { clock: { segments: 4, filled: 0 } })],
  });
  const offer = checkTierFields("easy", {
    stake: "Lift the purse",
    onMiss: "Miss",
    pressureId: "pressure:1",
  });
  const missSeed = "00000000000000000000000000000037";
  const outcome = actOutcome({
    raw: records({
      suggestions: [{ kind: "do", text: "Slip away." }],
      facts: [{ op: "add", text: "A coin on the dock.", kind: "scene" }],
    }),
    probeId: "req-instant",
    rngKey: RNG2,
    parent,
    storyPoint: 6,
    rulesVersion: SAVE_VERSION,
    seed: missSeed,
    sha256,
    decidedCheck: offer,
  });
  assert.equal(outcome.ok, true, JSON.stringify(outcome));
  const expectedRoll = rollCheck({
    seed: missSeed,
    checkId: checkIdFor(6, RNG2),
    offer,
    sha256,
  });
  assert.deepEqual(outcome.roll, {
    checkId: checkIdFor(6, RNG2),
    dice: expectedRoll.dice,
    total: expectedRoll.total,
    band: expectedRoll.band,
  });
  assert.equal(outcome.roll.band, "critical_miss");
  assert.equal(outcome.snapshot.pendingCheck, null);
  assert.deepEqual(outcome.resolvedOffer, offer);
  assert.deepEqual(outcome.response.check, offer);
  assert.deepEqual(outcome.response.suggestions, [{ kind: "do", text: "Slip away." }]);
  assert.equal(outcome.snapshot.pressures[0].clock.filled, 1);
  assert.deepEqual(outcome.snapshot.causeLog.at(-1), {
    storyPoint: 6,
    pressureId: "pressure:1",
    ref: checkIdFor(6, RNG2),
    cause: "check_miss",
    filled: 1,
    segments: 4,
  });
  assert.equal(
    outcome.snapshot.facts.some((fact) => fact.text === "A coin on the dock."),
    true,
  );
});

test("an instant act's chapter Replan pressure takes the linked Miss and an inactive link drops with notice", () => {
  const parent = baseParent();
  parent.plan.mainVacant = true;
  const created = pressureFromDraft(
    {
      name: "Chapter pressure",
      goal: "Goal.",
      sign: "Sign.",
      consequence: "Consequence.",
      moves: ["One.", "Two.", "Three.", "Four."],
    },
    { id: "pressure:1", storyPoint: 6 },
  );
  const offer = checkTierFields("easy", {
    stake: "Cross",
    onMiss: "Miss",
    pressureId: "pressure:1",
  });
  const missSeed = "00000000000000000000000000000037";
  const replanned = actOutcome({
    raw: records(),
    probeId: "req-instant-replan",
    rngKey: RNG2,
    parent,
    storyPoint: 6,
    rulesVersion: SAVE_VERSION,
    seed: missSeed,
    sha256,
    decidedCheck: offer,
    plan: {
      mode: "chapter_replan",
      copy: {
        mode: "replan",
        plan: { ...parent.plan, mainVacant: false },
        nextThreadCounter: 3,
        closedIds: [],
        pressureCreate: { op: "create", ...created },
        pressureNotice: null,
        dropped: [],
      },
    },
  });
  assert.equal(replanned.ok, true, JSON.stringify(replanned));
  assert.equal(replanned.snapshot.pendingCheck, null);
  assert.equal(replanned.snapshot.pressures.find((entry) => entry.id === "pressure:1").clock.filled, 1);
  assert.equal(replanned.snapshot.causeLog.at(-1).ref, checkIdFor(6, RNG2));

  const dropped = actOutcome({
    raw: records(),
    probeId: "req-instant-drop",
    rngKey: RNG2,
    parent: baseParent(),
    storyPoint: 6,
    rulesVersion: SAVE_VERSION,
    seed: missSeed,
    sha256,
    decidedCheck: checkTierFields("easy", {
      stake: "Cross",
      onMiss: "Miss",
      pressureId: "pressure:99",
    }),
  });
  assert.equal(dropped.ok, true, JSON.stringify(dropped));
  assert.equal(dropped.snapshot.pendingCheck, null);
  assert.equal(dropped.resolvedOffer.pressureId, undefined);
  assert.equal(dropped.response.check.pressureId, undefined);
  assert.ok(dropped.notices.some((notice) => notice.code === "check_link_dropped"));
  assert.equal(dropped.roll.band, "critical_miss");
});

test("a player close on an instant act opens an aftermath turn while a paused offer ignores the close", () => {
  const chapterParent = baseParent();
  chapterParent.plan.threads[0] = planThread("thread:1", {
    stage: "finale",
    stageAct: 2,
    conclusionDeliveredAct: 2,
  });
  const instant = actOutcome({
    raw: records({ closedThreads: ["thread:1"] }),
    probeId: "req-instant-end",
    rngKey: RNG2,
    parent: chapterParent,
    storyPoint: 6,
    rulesVersion: SAVE_VERSION,
    seed: SEED,
    sha256,
    decidedCheck: checkTierFields("easy", { stake: "Finish", onMiss: "Miss" }),
  });
  assert.equal(instant.ok, true, JSON.stringify(instant));
  assert.equal(instant.snapshot.pendingCheck, null);
  assert.equal(instant.chapterEnd, null);
  assert.equal(instant.snapshot.plan.chapter, 1);
  assert.equal(instant.snapshot.plan.pendingChapterEnd, "thread:1");
  assert.equal(instant.snapshot.plan.closeHow, "Rain falls.");
  const aftermath = reduceActRaw(instant.snapshot, records(), {
    direction: { kind: "aftermath" },
    storyPoint: 7,
  });
  assert.equal(aftermath.reduced.chapterEnd, 1);
  assert.equal(aftermath.reduced.snapshot.plan.chapter, 2);
  assert.equal(aftermath.reduced.snapshot.plan.pendingChapterEnd, null);
  assert.equal(aftermath.reduced.snapshot.plan.closeHow, null);

  const paused = actOutcome({
    raw: records({ closedThreads: ["thread:1"] }),
    probeId: "req-paused-end",
    rngKey: RNG2,
    parent: chapterParent,
    storyPoint: 6,
    rulesVersion: SAVE_VERSION,
    seed: SEED,
    sha256,
    decidedCheck: checkTierFields("risky", { stake: "Finish", onMiss: "Miss" }),
  });
  assert.equal(paused.ok, true, JSON.stringify(paused));
  assert.equal(paused.chapterEnd, null);
  assert.equal(paused.snapshot.plan.chapter, 1);
  assert.equal(paused.snapshot.plan.pendingChapterEnd, null);
  assert.equal(paused.snapshot.plan.mainVacant, false);
  assert.equal(
    paused.snapshot.plan.threads.some((thread) => thread.id === "thread:1"),
    true,
  );
  assert.ok(paused.notices.some((notice) => notice.code === "main_close_ignored"));
  assert.equal(paused.snapshot.pendingCheck !== null, true);
  assert.equal(paused.roll, null);
});

test("paused offers stay pending with no roll and Ideas dropped", () => {
  const offer = checkTierFields("risky", { stake: "Force", onMiss: "Miss" });
  const outcome = actOutcome({
    raw: records({ suggestions: [{ kind: "say", text: "Keep quiet." }] }),
    probeId: "req-paused",
    rngKey: RNG2,
    parent: baseParent(),
    storyPoint: 6,
    rulesVersion: SAVE_VERSION,
    seed: SEED,
    sha256,
    decidedCheck: offer,
  });
  assert.equal(outcome.ok, true, JSON.stringify(outcome));
  assert.equal(outcome.roll, null);
  assert.deepEqual(outcome.resolvedOffer, offer);
  assert.equal(outcome.snapshot.pendingCheck.offer.backOff, "allowed");
  assert.deepEqual(outcome.response.suggestions, []);
  assert.deepEqual(outcome.response.check, offer);
});

test("a back off input under a forced none check fails reducer input validation", () => {
  const parent = baseParent();
  const offer = checkTierFields("risky", {
    stake: "Force",
    onMiss: "Miss",
    backOff: "none",
  });
  const checkId = checkIdFor(parent.storyPoint, parent.rngKey);
  parent.pendingCheck = {
    id: checkId,
    rulesVersion: SAVE_VERSION,
    storyPoint: parent.storyPoint,
    offer,
    result: rollCheck({ seed: SEED, checkId, offer, sha256 }),
  };
  const validation = validateFor(parent, records());
  const reduced = reduceSnapshotResponse(validation.value, {
    kind: "back_off",
    rngKey: "dddddddddddd7777eeeeeeeeeeee8888",
    parent,
    storyPoint: parent.storyPoint + 1,
    rulesVersion: SAVE_VERSION,
    checkId,
  });
  assert.equal(reduced.ok, false);
  assert.equal(reduced.failureCodes.includes("check.back_off_not_allowed"), true);
});

test("Records learned appends to knows, ignores case-insensitive repeats, keeps the newest 8, and drops invalid values with a notice", () => {
  const parent = baseParent({
    counters: { npc: 1, quest: 10, pressure: 0, fact: 20, thread: 3 },
    npcs: [
      {
        id: "npc:1",
        name: "Mara",
        knownToPlayer: true,
        status: "active",
        knows: ["one", "two"],
      },
    ],
  });
  const appended = reduceActRaw(
    parent,
    records({ npcs: [{ op: "update", id: "npc:1", changes: { learned: "  Nell's name  " } }] }),
  );
  assert.deepEqual(appended.reduced.snapshot.npcs[0].knows, ["one", "two", "Nell's name"]);
  assert.equal(appended.reduced.operations.npcs[0].changes.learned, "Nell's name");

  const repeated = reduceActRaw(
    appended.reduced.snapshot,
    records({ npcs: [{ op: "update", id: "npc:1", changes: { learned: "TWO" } }] }),
  );
  assert.deepEqual(repeated.reduced.snapshot.npcs[0].knows, ["one", "two", "Nell's name"]);

  const blank = reduceActRaw(
    parent,
    records({
      npcs: [{ op: "update", id: "npc:1", changes: { learned: "   ", summary: "Rewritten." } }],
    }),
  );
  assert.deepEqual(blank.reduced.snapshot.npcs[0].knows, ["one", "two"]);
  assert.equal(blank.reduced.snapshot.npcs[0].summary, "Rewritten.");
  assert.ok(
    blank.validation.notices.some(
      (notice) => notice.code === "records_item_dropped" && notice.path === "records.npcs[0].changes.learned",
    ),
  );

  const oversize = reduceActRaw(
    parent,
    records({
      npcs: [{ op: "update", id: "npc:1", changes: { learned: "x".repeat(121), status: "wary" } }],
    }),
  );
  assert.deepEqual(oversize.reduced.snapshot.npcs[0].knows, ["one", "two"]);
  assert.equal(oversize.reduced.snapshot.npcs[0].status, "wary");
  assert.ok(
    oversize.validation.notices.some(
      (notice) => notice.code === "records_item_dropped" && notice.path === "records.npcs[0].changes.learned",
    ),
  );

  const nonString = reduceActRaw(
    parent,
    records({
      npcs: [{ op: "update", id: "npc:1", changes: { learned: 42, status: "calm" } }],
    }),
  );
  assert.deepEqual(nonString.reduced.snapshot.npcs[0].knows, ["one", "two"]);
  assert.equal(nonString.reduced.snapshot.npcs[0].status, "calm");
  assert.ok(
    nonString.validation.notices.some(
      (notice) => notice.code === "records_item_dropped" && notice.path === "records.npcs[0].changes.learned",
    ),
  );

  const nullLearned = reduceActRaw(
    parent,
    records({
      npcs: [{ op: "update", id: "npc:1", changes: { learned: null, status: "calm" } }],
    }),
  );
  assert.deepEqual(nullLearned.reduced.snapshot.npcs[0].knows, ["one", "two"]);
  assert.equal(nullLearned.reduced.snapshot.npcs[0].status, "calm");
  assert.ok(
    nullLearned.validation.notices.some(
      (notice) =>
        notice.code === "records_item_normalized" && notice.path === "records.npcs[0].changes.learned",
    ),
  );
  assert.equal(
    nullLearned.validation.notices.some(
      (notice) => notice.code === "records_item_dropped" && notice.path === "records.npcs[0].changes.learned",
    ),
    false,
  );

  const spaced = reduceActRaw(
    parent,
    records({
      npcs: [{ op: "update", id: "npc:1", changes: { learned: "  first line\nsecond   line  " } }],
    }),
  );
  assert.deepEqual(spaced.reduced.snapshot.npcs[0].knows, ["one", "two", "first line second line"]);
  assert.equal(spaced.reduced.operations.npcs[0].changes.learned, "first line second line");

  const longSentence =
    "The ferryman watched the stranger carry the ledger across the dock, and the lock keeper called the old night watchman, before the bell.";
  const cutSentence =
    "The ferryman watched the stranger carry the ledger across the dock, and the lock keeper called the old night watchman";
  const shortened = reduceActRaw(
    parent,
    records({ npcs: [{ op: "update", id: "npc:1", changes: { learned: longSentence } }] }),
  );
  assert.deepEqual(shortened.reduced.snapshot.npcs[0].knows, ["one", "two", cutSentence]);
  assert.equal(shortened.reduced.operations.npcs[0].changes.learned, cutSentence);
  assert.ok(codePointLength(cutSentence) <= 120, "the cut value fits the Turn bound");
  assert.equal(
    longSentence.startsWith(`${cutSentence}, `),
    true,
    "the cut ends at a word boundary and trims the comma",
  );
  assert.ok(
    shortened.validation.notices.some(
      (notice) =>
        notice.code === "records_item_normalized" && notice.path === "records.npcs[0].changes.learned",
    ),
  );
  const periodLearned = "The bell rang. " + "x".repeat(150);
  const periodShortened = reduceActRaw(
    parent,
    records({ npcs: [{ op: "update", id: "npc:1", changes: { learned: periodLearned } }] }),
  );
  assert.equal(periodShortened.reduced.operations.npcs[0].changes.learned, "The bell rang.");
  assert.equal(periodShortened.reduced.operations.npcs[0].changes.learned.endsWith("."), true);
  const quotedLearned =
    "\u201cI will never ever in my life set foot in the Salt Row again, not as long as I draw breath, and neither will my children,\u201d he said.";
  const quotedCut =
    "\u201cI will never ever in my life set foot in the Salt Row again, not as long as I draw breath, and neither will my";
  const quotedShortened = reduceActRaw(
    parent,
    records({ npcs: [{ op: "update", id: "npc:1", changes: { learned: quotedLearned } }] }),
  );
  assert.deepEqual(quotedShortened.reduced.snapshot.npcs[0].knows, ["one", "two", quotedCut]);
  assert.equal(quotedShortened.reduced.operations.npcs[0].changes.learned, quotedCut);
  assert.ok(codePointLength(quotedCut) <= 120);
  assert.ok(
    quotedShortened.validation.notices.some(
      (notice) =>
        notice.code === "records_item_normalized" && notice.path === "records.npcs[0].changes.learned",
    ),
  );

  const seven = baseParent({
    counters: { npc: 1, quest: 10, pressure: 0, fact: 20, thread: 3 },
    npcs: [
      {
        id: "npc:1",
        name: "Mara",
        knownToPlayer: true,
        status: "active",
        knows: ["k1", "k2", "k3", "k4", "k5", "k6", "k7"],
      },
    ],
  });
  const eighth = reduceActRaw(
    seven,
    records({ npcs: [{ op: "update", id: "npc:1", changes: { learned: "k8" } }] }),
  );
  assert.deepEqual(eighth.reduced.snapshot.npcs[0].knows, ["k1", "k2", "k3", "k4", "k5", "k6", "k7", "k8"]);
  const ninth = reduceActRaw(
    eighth.reduced.snapshot,
    records({ npcs: [{ op: "update", id: "npc:1", changes: { learned: "k9" } }] }),
  );
  assert.deepEqual(ninth.reduced.snapshot.npcs[0].knows, ["k2", "k3", "k4", "k5", "k6", "k7", "k8", "k9"]);

  const created = reduceActRaw(
    baseParent({ counters: { npc: 0, quest: 10, pressure: 0, fact: 20, thread: 3 }, npcs: [] }),
    records({
      npcs: [
        {
          op: "create",
          ref: "new:npc:1",
          name: "Tobin",
          knownToPlayer: true,
          learned: "A stranger sat at Mara's table.",
        },
      ],
    }),
  );
  const tobin = created.reduced.snapshot.npcs.find((entry) => entry.name === "Tobin");
  assert.deepEqual(tobin.knows, ["A stranger sat at Mara's table."]);
  assert.equal(created.reduced.operations.npcs[0].learned, "A stranger sat at Mara's table.");
});

test("NPC corrections edit and clear knows within bounds", () => {
  const parent = baseParent({
    counters: { npc: 1, quest: 10, pressure: 0, fact: 20, thread: 3 },
    npcs: [
      {
        id: "npc:1",
        name: "Mara",
        knownToPlayer: true,
        status: "active",
        knows: ["one"],
      },
    ],
  });
  const edited = applyCorrection(parent, [
    { kind: "npc", id: "npc:1", changes: { knows: ["two", "three"] } },
  ]);
  assert.equal(edited.ok, true, JSON.stringify(edited));
  assert.deepEqual(edited.snapshot.npcs[0].knows, ["two", "three"]);
  const cleared = applyCorrection(edited.snapshot, [{ kind: "npc", id: "npc:1", changes: { knows: null } }]);
  assert.equal(cleared.ok, true, JSON.stringify(cleared));
  assert.equal(cleared.snapshot.npcs[0].knows, undefined);
  const clearedEmpty = applyCorrection(edited.snapshot, [
    { kind: "npc", id: "npc:1", changes: { knows: [] } },
  ]);
  assert.equal(clearedEmpty.ok, true, JSON.stringify(clearedEmpty));
  assert.equal(clearedEmpty.snapshot.npcs[0].knows, undefined);
  assert.equal(
    applyCorrection(parent, [{ kind: "npc", id: "npc:1", changes: { knows: ["x".repeat(121)] } }]).ok,
    false,
  );
  assert.equal(
    applyCorrection(parent, [
      { kind: "npc", id: "npc:1", changes: { knows: ["1", "2", "3", "4", "5", "6", "7", "8", "9"] } },
    ]).ok,
    false,
  );
  const nonArray = applyCorrection(parent, [{ kind: "npc", id: "npc:1", changes: { knows: "one" } }]);
  assert.equal(nonArray.ok, false);
  assert.ok(nonArray.errors.some((entry) => entry.code === "type"));
  const blank = applyCorrection(parent, [{ kind: "npc", id: "npc:1", changes: { knows: ["   "] } }]);
  assert.equal(blank.ok, false);
  assert.ok(blank.errors.some((entry) => entry.code === "required"));
  const nonString = applyCorrection(parent, [{ kind: "npc", id: "npc:1", changes: { knows: [5] } }]);
  assert.equal(nonString.ok, false);
  assert.ok(nonString.errors.some((entry) => entry.code === "type"));
  const normalised = applyCorrection(parent, [
    {
      kind: "npc",
      id: "npc:1",
      changes: { knows: ["  first   line\nsecond  ", "FIRST LINE SECOND", "The Ledger", "the ledger"] },
    },
  ]);
  assert.equal(normalised.ok, true, JSON.stringify(normalised));
  assert.deepEqual(normalised.snapshot.npcs[0].knows, ["first line second", "The Ledger"]);
  const collapsedUnder = applyCorrection(parent, [
    { kind: "npc", id: "npc:1", changes: { knows: [`${"a".repeat(60)}\n\n${"b".repeat(59)}`] } },
  ]);
  assert.equal(collapsedUnder.ok, true, "whitespace collapse counts toward the length limit");
  assert.equal(collapsedUnder.snapshot.npcs[0].knows[0], `${"a".repeat(60)} ${"b".repeat(59)}`);
  const collapsedOver = applyCorrection(parent, [
    { kind: "npc", id: "npc:1", changes: { knows: [`${"a".repeat(60)}\n\n${"b".repeat(60)}`] } },
  ]);
  assert.equal(collapsedOver.ok, false, "length is checked after whitespace collapse");
  assert.ok(collapsedOver.errors.some((entry) => entry.code === "too_long"));
});

test("knows survives a summary rewrite and a chapter end clue sweep", () => {
  const parent = baseParent({
    counters: { npc: 1, quest: 1, pressure: 0, fact: 1, thread: 3 },
    npcs: [
      {
        id: "npc:1",
        name: "Mara",
        knownToPlayer: true,
        status: "active",
        knows: ["Nell's name"],
      },
    ],
    quests: [
      {
        id: "quest:1",
        title: "Find Nell",
        kind: "main",
        status: "active",
        objective: "Find Nell.",
        involvedIds: [],
        threadId: "thread:1",
        due: null,
        dueShownStoryPoint: null,
      },
    ],
    facts: [
      {
        id: "fact:1",
        text: "A clue about the quest.",
        kind: "clue",
        aboutId: "quest:1",
        status: "active",
        due: null,
        dueShownStoryPoint: null,
      },
    ],
  });
  parent.plan.actCount = 3;
  parent.plan.threads[0] = planThread("thread:1", {
    stage: "finale",
    stageAct: 2,
    conclusionDeliveredAct: 2,
  });
  const rewritten = reduceActRaw(
    parent,
    records({ npcs: [{ op: "update", id: "npc:1", changes: { summary: "Now wary." } }] }),
  );
  assert.deepEqual(rewritten.reduced.snapshot.npcs[0].knows, ["Nell's name"]);
  const closed = reduceActRaw(rewritten.reduced.snapshot, records({ closedThreads: ["thread:1"] }));
  assert.equal(closed.reduced.snapshot.plan.pendingChapterEnd, "thread:1");
  assert.deepEqual(closed.reduced.snapshot.npcs[0].knows, ["Nell's name"]);
  const ended = reduceActRaw(closed.reduced.snapshot, records(), { direction: { kind: "aftermath" } });
  assert.equal(ended.reduced.chapterEnd, 1);
  assert.deepEqual(ended.reduced.snapshot.npcs[0].knows, ["Nell's name"]);
  assert.equal(ended.reduced.snapshot.facts[0].status, "closed");
});

test("fact closes skip the 4-add per-kind limit, keep global 12 cap, and keep deterministic IDs and notices", () => {
  const factParent = (count) => {
    const parent = baseParent();
    parent.counters.fact = 40;
    parent.facts = Array.from({ length: count }, (_, index) => ({
      id: `fact:${index + 1}`,
      text: `Condition ${index + 1}.`,
      kind: "condition",
      status: "active",
      due: null,
      dueShownStoryPoint: null,
    }));
    return parent;
  };
  const closeOp = (n) => ({ op: "close", id: `fact:${n}` });
  const addOp = (label) => ({ op: "add", text: `New state ${label}.`, kind: "condition" });
  const kindCapNotices = (notices) =>
    notices.filter(
      (notice) =>
        notice.path.startsWith("records.facts") &&
        notice.message === "An operation over the kind limit was removed.",
    );
  const totalCapNotices = (notices) =>
    notices.filter(
      (notice) =>
        notice.path.startsWith("records.facts") &&
        notice.message === "An operation over the total limit was removed.",
    );

  // A118 shape: four closes followed by one add at index 4.
  const a118Parent = factParent(10);
  const a118Raw = records({
    facts: [closeOp(1), closeOp(2), closeOp(3), closeOp(4), addOp("turned")],
  });
  const first = reduceActRaw(a118Parent, a118Raw, { probeId: "req-a118" });
  const second = reduceActRaw(a118Parent, a118Raw, { probeId: "req-a118" });
  assert.deepEqual(first.validation.value.changes.facts, second.validation.value.changes.facts);
  assert.deepEqual(first.reduced.operations.facts, second.reduced.operations.facts);
  assert.deepEqual(first.reduced.notices, second.reduced.notices);
  assert.equal(kindCapNotices(first.reduced.notices).length, 0);
  assert.equal(first.reduced.operations.facts.length, 5);
  assert.deepEqual(first.reduced.operations.facts.slice(0, 4), [
    { op: "close", id: "fact:1" },
    { op: "close", id: "fact:2" },
    { op: "close", id: "fact:3" },
    { op: "close", id: "fact:4" },
  ]);
  assert.deepEqual(first.reduced.operations.facts[4], {
    op: "add",
    id: "fact:41",
    text: "New state turned.",
    kind: "condition",
  });
  assert.equal(first.reduced.snapshot.facts.find((f) => f.id === "fact:41").status, "active");
  for (let n = 1; n <= 4; n += 1) {
    assert.equal(first.reduced.snapshot.facts.find((f) => f.id === `fact:${n}`).status, "closed");
  }
  assert.equal(first.reduced.snapshot.facts.find((f) => f.id === "fact:5").status, "active");
  assert.equal(
    first.validation.value.changes.facts[4].id,
    assignRecordId("fact", "req-a118", 4),
    "add keeps its deterministic slot operation index after the four closes",
  );
  assert.equal(validateWorldSnapshot(first.reduced.snapshot).ok, true);

  // Two adds then eight closes (10 total): closes after adds also skip the add quota.
  const afterAdds = reduceActRaw(
    factParent(12),
    records({
      facts: [addOp("a"), addOp("b"), ...Array.from({ length: 8 }, (_, i) => closeOp(i + 1))],
    }),
  );
  assert.equal(afterAdds.reduced.operations.facts.length, 10);
  assert.equal(afterAdds.reduced.operations.facts.filter((op) => op.op === "add").length, 2);
  assert.equal(afterAdds.reduced.operations.facts.filter((op) => op.op === "close").length, 8);
  assert.equal(kindCapNotices(afterAdds.reduced.notices).length, 0);

  // Four adds plus many closes still enforce four adds only.
  const overAdds = reduceActRaw(
    factParent(12),
    records({
      facts: [
        ...Array.from({ length: 6 }, (_, i) => closeOp(i + 1)),
        ...Array.from({ length: 5 }, (_, i) => addOp(`over-${i}`)),
      ],
    }),
  );
  assert.equal(overAdds.reduced.operations.facts.filter((op) => op.op === "add").length, 4);
  assert.equal(overAdds.reduced.operations.facts.filter((op) => op.op === "close").length, 6);
  assert.equal(kindCapNotices(overAdds.reduced.notices).length, 1);
  assert.equal(kindCapNotices(overAdds.reduced.notices)[0].path, "records.facts[10]");

  // Global 12-op cap stays: 10 closes + 4 adds = 14 fact ops, only 12 apply.
  const overTotal = reduceActRaw(
    factParent(12),
    records({
      facts: [
        ...Array.from({ length: 10 }, (_, i) => closeOp(i + 1)),
        ...Array.from({ length: 4 }, (_, i) => addOp(`cap-${i}`)),
      ],
    }),
  );
  assert.equal(overTotal.reduced.operations.facts.length, 12);
  assert.equal(overTotal.reduced.operations.facts.filter((op) => op.op === "close").length, 10);
  assert.equal(overTotal.reduced.operations.facts.filter((op) => op.op === "add").length, 2);
  assert.equal(kindCapNotices(overTotal.reduced.notices).length, 0);
  assert.equal(totalCapNotices(overTotal.reduced.notices).length, 2);
  assert.deepEqual(
    totalCapNotices(overTotal.reduced.notices).map((notice) => notice.path),
    ["records.facts[12]", "records.facts[13]"],
  );
  assert.equal(validateWorldSnapshot(overTotal.reduced.snapshot).ok, true);
});

test("quest create without threadId auto-links only a unique exact normalized live thread title", () => {
  const makeParent = () => {
    const parent = baseParent();
    parent.plan.threads = [
      planThread("thread:1", { title: "Steal the Map at the Auction" }),
      planThread("thread:2", { title: "Bell Toll", inPlay: true }),
      planThread("thread:3", { title: "bell  toll!", inPlay: true }),
    ];
    return parent;
  };
  const questCreate = (ref, title, extra = {}) => ({
    op: "create",
    ref,
    title,
    kind: "side",
    objective: `Objective for ${title}`,
    ...extra,
  });

  // Ambiguous normalized title between two live threads, exact unique match, and independent.
  const ambiguous = reduceActRaw(
    makeParent(),
    records({
      quests: [
        questCreate("new:quest:1", "  steal THE map, at the AUCTION!! ", { status: "active" }),
        questCreate("new:quest:2", "Bell, toll."),
        questCreate("new:quest:3", "Buy bread at dawn"),
        questCreate("new:quest:4", "Steal the Map at the Auction", { threadId: "thread:2" }),
      ],
    }),
  );
  const q1 = ambiguous.reduced.snapshot.quests.find((q) => q.id === "quest:11");
  const q2 = ambiguous.reduced.snapshot.quests.find((q) => q.id === "quest:12");
  const q3 = ambiguous.reduced.snapshot.quests.find((q) => q.id === "quest:13");
  const q4 = ambiguous.reduced.snapshot.quests.find((q) => q.id === "quest:14");
  assert.equal(q1.threadId, "thread:1", "unique normalized match links");
  assert.equal(
    ambiguous.reduced.snapshot.plan.threads.find((t) => t.id === "thread:1").lastProgressAct > 0,
    true,
    "active auto-linked create feeds existing progress backstop",
  );
  assert.equal(q2.threadId, undefined, "two matching live threads leave quest independent");
  assert.equal(q3.threadId, undefined, "independent quest stays unlinked");
  assert.equal(q4.threadId, "thread:2", "explicit threadId is never overridden by title match");
  const q1Op = ambiguous.reduced.operations.quests.find((op) => op.op === "create" && op.id === "quest:11");
  assert.equal(q1Op.threadId, "thread:1");
  assert.equal(validateWorldSnapshot(ambiguous.reduced.snapshot).ok, true);

  // Once thread:3 is no longer live, the same title uniquely matches live thread:2.
  const onlyOneLive = makeParent();
  onlyOneLive.plan.threads = onlyOneLive.plan.threads.filter((t) => t.id !== "thread:3");
  const linked = reduceActRaw(onlyOneLive, records({ quests: [questCreate("new:quest:1", "BELL toll")] }));
  assert.equal(linked.reduced.snapshot.quests[0].threadId, "thread:2");
  assert.equal(validateWorldSnapshot(linked.reduced.snapshot).ok, true);

  // Regeneration derives the identical auto-link and operations.
  const regenerated = reduceActRaw(
    makeParent(),
    records({
      quests: [questCreate("new:quest:1", "Steal the Map at the Auction")],
    }),
    { regeneration: { copiedCheck: null, storedMove: null } },
  );
  const plain = reduceActRaw(
    makeParent(),
    records({ quests: [questCreate("new:quest:1", "Steal the Map at the Auction")] }),
  );
  assert.deepEqual(regenerated.reduced.operations.quests, plain.reduced.operations.quests);
  assert.equal(regenerated.reduced.snapshot.quests[0].threadId, "thread:1");
});

test("scene.present resolves unambiguous same-reply aliases and guards collisions, ambiguity, and stale refs", () => {
  const presentParent = () => {
    const parent = baseParent();
    parent.counters.npc = 5;
    parent.npcs = [
      { id: "npc:1", name: "Harbor Clerk", knownToPlayer: true, status: "active" },
      { id: "npc:5", name: "Lamp Holder", knownToPlayer: true, status: "active" },
    ];
    parent.scene = { location: "Dock", presentIds: ["player"] };
    return parent;
  };
  const createNpc = (ref, name) => ({ op: "create", ref, name, knownToPlayer: true });
  const updateNpc = (id, summary) => ({ op: "update", id, changes: { summary } });
  const run = (present, npcs, label) =>
    reduceActRaw(presentParent(), records({ scene: { location: "Dock", present }, npcs }), {
      probeId: `req-${label}`,
    });
  const presentNotices = (result) =>
    result.reduced.notices.filter((notice) => notice.path.startsWith("records.scene.present"));

  // Forward: npc:8 is not existing and maps to this reply's new:npc:8 create; reducer assigns npc:6.
  const forward = run(["player", "npc:8"], [createNpc("new:npc:8", "Dock Worker")], "fwd");
  assert.deepEqual(forward.reduced.snapshot.scene.presentIds, ["player", "npc:6"]);
  assert.deepEqual(forward.reduced.operations.scene.present, ["player", "npc:6"]);
  assert.equal(
    presentNotices(forward).some((n) => n.code === "records_item_dropped"),
    false,
  );
  assert.equal(
    presentNotices(forward).some((n) => n.code === "records_item_normalized"),
    true,
  );
  assert.equal(validateWorldSnapshot(forward.reduced.snapshot).ok, true);

  // Existing npc:1 always wins over new:npc:1, and the created NPC is never auto-added to present.
  const collision = run(["player", "npc:1"], [createNpc("new:npc:1", "Another Person")], "collision");
  assert.deepEqual(collision.reduced.snapshot.scene.presentIds, ["player", "npc:1"]);
  assert.equal(
    collision.reduced.snapshot.npcs.some((npc) => npc.name === "Another Person"),
    true,
  );
  assert.equal(presentNotices(collision).length, 0);

  // Anticipated npc:N with a different N from the create's local ref does not resolve.
  const mismatched = run(["player", "npc:7"], [createNpc("new:npc:8", "Dock Worker")], "mismatch");
  assert.deepEqual(mismatched.reduced.snapshot.scene.presentIds, ["player"]);
  assert.ok(presentNotices(mismatched).some((n) => n.code === "records_item_dropped"));

  // Duplicate local create refs and invalid/dropped creates never bind an alias.
  const duplicates = run(
    ["player", "npc:2"],
    [createNpc("new:npc:2", "First"), createNpc("new:npc:2", "Second")],
    "dups",
  );
  assert.deepEqual(duplicates.reduced.snapshot.scene.presentIds, ["player"]);
  const droppedCreate = run(
    ["player", "npc:2"],
    [{ op: "create", ref: "new:npc:2", name: "", knownToPlayer: true }],
    "drop-create",
  );
  assert.deepEqual(droppedCreate.reduced.snapshot.scene.presentIds, ["player"]);
  assert.ok(presentNotices(droppedCreate).some((n) => n.code === "records_item_dropped"));

  // Reverse: unresolved new:npc:N with exactly one existing-NPC update resolves to that update target,
  // never to an unrelated existing npc with the same number N.
  const reverse = run(["player", "new:npc:1"], [updateNpc("npc:5", "Braces in the doorway.")], "rev");
  assert.deepEqual(reverse.reduced.snapshot.scene.presentIds, ["player", "npc:5"]);
  assert.equal(
    presentNotices(reverse).some((n) => n.code === "records_item_dropped"),
    false,
  );
  assert.equal(
    presentNotices(reverse).some((n) => n.code === "records_item_normalized"),
    true,
  );

  // Reverse ambiguity: two distinct updated NPCs leave an unmatched new: ref dropped.
  const twoUpdates = run(
    ["player", "new:npc:1"],
    [updateNpc("npc:1", "One."), updateNpc("npc:5", "Two.")],
    "two-updates",
  );
  assert.deepEqual(twoUpdates.reduced.snapshot.scene.presentIds, ["player"]);
  assert.ok(presentNotices(twoUpdates).some((n) => n.code === "records_item_dropped"));

  // Stale local ref with no updates, stale non-existing npc:N under a single update, and already-present target stay dropped.
  const noUpdates = run(["player", "new:npc:5"], [], "stale-new");
  assert.deepEqual(noUpdates.reduced.snapshot.scene.presentIds, ["player"]);
  const staleNumeric = run(["player", "npc:42"], [updateNpc("npc:5", "Only.")], "stale-numeric");
  assert.deepEqual(staleNumeric.reduced.snapshot.scene.presentIds, ["player"]);
  const alreadyPresent = run(["player", "npc:5", "new:npc:7"], [updateNpc("npc:5", "Again.")], "already");
  assert.deepEqual(alreadyPresent.reduced.snapshot.scene.presentIds, ["player", "npc:5"]);
});

test("scene.present reverse alias refuses refs claimed by any raw create and never auto-adds creates", () => {
  const presentParent = () => {
    const parent = baseParent();
    parent.counters.npc = 5;
    parent.npcs = [
      { id: "npc:1", name: "Harbor Clerk", knownToPlayer: true, status: "active" },
      { id: "npc:5", name: "Lamp Holder", knownToPlayer: true, status: "active" },
    ];
    parent.scene = { location: "Dock", presentIds: ["player"] };
    return parent;
  };
  const updateNpc = (id, summary) => ({ op: "update", id, changes: { summary } });
  const run = (present, npcs, label, omitPresent = false) =>
    reduceActRaw(
      presentParent(),
      records({
        scene: omitPresent ? { location: "Dock" } : { location: "Dock", present },
        npcs,
      }),
      { probeId: `req-${label}` },
    );
  const expectRefDropped = (result, index) => {
    assert.deepEqual(result.validation.value.changes.scene.present, ["player"]);
    assert.deepEqual(result.reduced.snapshot.scene.presentIds, ["player"]);
    const path = `records.scene.present[${index}]`;
    assert.ok(
      result.reduced.notices.some(
        (notice) =>
          notice.path === path &&
          notice.code === "records_item_dropped" &&
          notice.message === "An unknown present reference was removed.",
      ),
      JSON.stringify(result.reduced.notices),
    );
    assert.equal(
      result.reduced.notices.some(
        (notice) => notice.path === path && notice.code === "records_item_normalized",
      ),
      false,
    );
    assert.equal(validateWorldSnapshot(result.reduced.snapshot).ok, true);
  };

  // Invalid create claiming new:npc:1 + one update to npc:5: present ref drops, never maps to npc:5.
  for (const [label, invalidCreate] of [
    ["invalid-missing-known", { op: "create", ref: "new:npc:1", name: "Unflagged" }],
    ["invalid-empty-name", { op: "create", ref: "new:npc:1", name: "", knownToPlayer: true }],
    ["invalid-implicit-op", { ref: "new:npc:1", name: "", knownToPlayer: true }],
  ]) {
    const result = run(
      ["player", "new:npc:1"],
      [invalidCreate, updateNpc("npc:5", "Braces in the doorway.")],
      label,
    );
    expectRefDropped(result, 1);
    assert.equal(result.reduced.snapshot.npcs.length, 2, "invalid create stays dropped");
  }

  // Duplicate creates claiming new:npc:1 + one update to npc:5: present ref drops, never maps to npc:5.
  const duplicateClaim = run(
    ["player", "new:npc:1"],
    [
      { op: "create", ref: "new:npc:1", name: "First Claim", knownToPlayer: true },
      { op: "create", ref: " new:npc:1 ", name: "Second Claim", knownToPlayer: true },
      updateNpc("npc:5", "Braces in the doorway."),
    ],
    "dup-claim",
  );
  expectRefDropped(duplicateClaim, 1);
  assert.equal(duplicateClaim.reduced.snapshot.npcs.length, 2, "both duplicate creates dropped");

  // Over-cap raw create beyond npcSlots also claims its ref and blocks the reverse fallback.
  const overCapClaim = run(
    ["player", "new:npc:1"],
    [
      updateNpc("npc:5", "A."),
      updateNpc("npc:5", "B."),
      updateNpc("npc:5", "C."),
      updateNpc("npc:5", "D."),
      { op: "create", ref: "new:npc:1", name: "Over Cap", knownToPlayer: true },
    ],
    "over-cap-claim",
  );
  expectRefDropped(overCapClaim, 1);

  // Valid create still resolves by its own new:npc:N ref even with an update present,
  // and an anticipated npc:N forward alias still resolves through its prebound create.
  const validWithUpdate = run(
    ["player", "new:npc:1"],
    [
      { op: "create", ref: "new:npc:1", name: "Newcomer", knownToPlayer: true },
      updateNpc("npc:5", "Updated holder."),
    ],
    "valid-plus-update",
  );
  assert.deepEqual(validWithUpdate.reduced.snapshot.scene.presentIds, ["player", "npc:6"]);
  assert.equal(validWithUpdate.reduced.snapshot.scene.presentIds.includes("npc:5"), false);

  const forwardAnticipated = run(
    ["player", "npc:8"],
    [
      { op: "create", ref: "new:npc:8", name: "Dock Worker", knownToPlayer: true },
      updateNpc("npc:5", "Also here."),
    ],
    "forward-with-update",
  );
  assert.deepEqual(forwardAnticipated.reduced.snapshot.scene.presentIds, ["player", "npc:6"]);

  // Created and updated NPCs are never auto-added when omitted from present.
  const omitted = run(
    ["player"],
    [
      { op: "create", ref: "new:npc:1", name: "Newcomer", knownToPlayer: true },
      updateNpc("npc:5", "Offscreen update."),
    ],
    "no-autoad",
  );
  assert.deepEqual(omitted.reduced.snapshot.scene.presentIds, ["player"]);
  assert.equal(
    omitted.reduced.snapshot.npcs.some((npc) => npc.id === "npc:6"),
    true,
  );
  const omittedField = run(
    [],
    [{ op: "create", ref: "new:npc:1", name: "Newcomer", knownToPlayer: true }],
    "no-autoad-omit",
    true,
  );
  assert.deepEqual(omittedField.reduced.snapshot.scene.presentIds, ["player"]);
});

test("NPC rename to another live NPC name omits the name with an internal notice", () => {
  const parent = baseParent({
    npcs: [
      { id: "npc:1", name: "Tobin", knownToPlayer: true, status: "active" },
      { id: "npc:2", name: "Boatman", knownToPlayer: false, status: "active" },
      { id: "npc:3", name: "Maren Reed", knownToPlayer: true, status: "dead" },
    ],
  });
  parent.counters.npc = 3;
  const rename = (name, extra = {}) =>
    reduceActRaw(parent, records({ npcs: [{ op: "update", id: "npc:2", changes: { name, ...extra } }] }));
  const exact = rename("TOBIN", { summary: "Revealed as Tobin.", knownToPlayer: true });
  assert.equal(exact.reduced.snapshot.npcs[1].name, "Boatman");
  assert.equal(exact.reduced.snapshot.npcs[1].summary, "Revealed as Tobin.");
  assert.equal(exact.reduced.snapshot.npcs[1].knownToPlayer, true);
  assert.equal(exact.reduced.operations.npcs[0].changes.name, undefined);
  assert.ok(exact.reduced.notices.some((notice) => notice.code === "npc_name_collision"));
  assert.equal(rename("Maren").reduced.snapshot.npcs[1].name, "Boatman");
  assert.equal(rename("Maren").reduced.operations.npcs.length, 0);
  const label = rename("Courier carrying Tobin’s letter");
  assert.equal(label.reduced.snapshot.npcs[1].name, "Courier carrying Tobin’s letter");
  parent.npcs[0].status = "busy at the desk";
  assert.equal(rename("TOBIN").reduced.snapshot.npcs[1].name, "Boatman");
  for (const status of ["inactive", "gone", "closed"]) {
    parent.npcs[0].status = status;
    assert.equal(rename("TOBIN").reduced.snapshot.npcs[1].name, "TOBIN", status);
  }
});
