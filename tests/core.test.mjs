import test from "node:test";
import assert from "node:assert/strict";
import {
  applyCampaignPatch,
  createCampaignDocument,
  prepareCampaignFirstMutation,
  readCampaign,
  validateCampaignCreateInput,
  validateCampaignDocument,
  validateCampaignPatchInput,
} from "../src/core/campaign.ts";
import { assignRecordId, validateProbeResponse } from "../src/core/probe.ts";
import {
  classifyCompletion,
  extractJsonObject,
  isCapacityFinishReason,
  isProviderDeclineFinishReason,
  stripJsonFence,
} from "../src/core/result.ts";
import { computeMaxTokens, MAX_OUTPUT_TOKENS } from "../src/server/probe-runner.ts";
import {
  buildProbeMessages,
  buildRepairMessages,
  CHILD_SAFETY_RULE,
  GM_CONTRACT_TEXT,
  OPENING_INSTRUCTION,
  RESPONSE_SCHEMA_TEXT,
  SYSTEM_MESSAGE_TEXT,
} from "../src/core/prompt.ts";
import { PLAYER_REF, PROOF_SCENE, PROOF_SCENE_EXISTING, PROBE_MODES } from "../src/core/proof-scene.ts";
import { REF_SHAPES, classifyRefShape } from "../src/core/ref-shape.ts";
import {
  SEMANTIC_CODE_EFFECTS,
  SEMANTIC_ITEM_KINDS,
  SEMANTIC_VIOLATION_EFFECTS,
  semanticEffectForIssue,
  summarizeSemanticIssues,
} from "../src/core/semantic-effects.ts";

const NOW = "2026-12-14T00:00:00.000Z";

const SEED = "0123456789abcdef0123456789abcdef";

function campaignDocument(overrides = {}) {
  return {
    schemaVersion: 3,
    id: "tavola:campaign:00000000-0000-4000-8000-000000000001",
    title: "Flooded City",
    premise: "A river city floods while the locks stay closed.",
    tone: "hopeful mystery",
    writingDirections: "",
    playerName: "Mira",
    playerDescription: "A ferry pilot.",
    contentBoundaries: "",
    recordsConnectionId: null,
    openingPlan: "",
    narratorConnectionId: "conn-1",
    seed: SEED,
    rulesVersion: 1,
    lifecycle: "ready",
    savePoints: [],
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

function validProbe(overrides = {}) {
  return {
    beats: [{ kind: "narration", text: "Rain falls on the river city." }],
    recap: "Rain falls on the river city.",
    choices: [{ kind: "say", text: "Ask the ferryman." }],
    changes: {
      npcs: [{ op: "create", ref: "new:npc:0", name: "Ferryman", role: "Guide" }],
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
      facts: [{ op: "add", text: "The ferryman fears the Lock Guild." }],
      pressures: [
        {
          op: "create",
          ref: "new:pressure:0",
          name: "Lock Guild",
          goal: "Control the locks",
          nextMove: "Close the gates",
          sign: "Chains rattle",
          consequence: "The river is sealed.",
          actor: "new:npc:0",
        },
      ],
      scene: { location: "River dock", present: ["new:npc:0"] },
    },
    ...overrides,
  };
}

const CONTEXT = { probeId: "req-1", opening: true };
const TURN_CONTEXT = { probeId: "req-1", opening: false };

test("campaign document validation accepts a valid document", () => {
  const result = validateCampaignDocument(campaignDocument());
  assert.equal(result.ok, true);
  if (result.ok) assert.equal(result.value.title, "Flooded City");
});

test("campaign document validation rejects unknown keys, bounds and bad ids", () => {
  const unknown = validateCampaignDocument(campaignDocument({ extra: true }));
  assert.equal(unknown.ok, false);
  if (!unknown.ok) assert.equal(unknown.errors[0].code, "unknown_key");

  const longTitle = validateCampaignDocument(campaignDocument({ title: "x".repeat(121) }));
  assert.equal(longTitle.ok, false);
  if (!longTitle.ok) assert.ok(longTitle.errors.some((entry) => entry.code === "title.too_long"));

  const longPremise = validateCampaignDocument(campaignDocument({ premise: "x".repeat(4001) }));
  assert.equal(longPremise.ok, false);
  if (!longPremise.ok) assert.ok(longPremise.errors.some((entry) => entry.code === "premise.too_long"));

  const badId = validateCampaignDocument(campaignDocument({ id: "campaign-1" }));
  assert.equal(badId.ok, false);
  if (!badId.ok) assert.ok(badId.errors.some((entry) => entry.code === "id.invalid"));

  const badSchema = validateCampaignDocument(campaignDocument({ schemaVersion: 4 }));
  assert.equal(badSchema.ok, false);
  if (!badSchema.ok) assert.ok(badSchema.errors.some((entry) => entry.code === "schemaVersion.invalid"));

  const badSeed = validateCampaignDocument(campaignDocument({ seed: "ABCD" }));
  assert.equal(badSeed.ok, false);
  if (!badSeed.ok) assert.ok(badSeed.errors.some((entry) => entry.code === "seed.invalid"));

  const missingSeed = validateCampaignDocument(campaignDocument({ seed: null }));
  assert.equal(missingSeed.ok, false);

  const badTextLimit = validateCampaignDocument(campaignDocument({ contentBoundaries: "x".repeat(2401) }));
  assert.equal(badTextLimit.ok, false);
  if (!badTextLimit.ok)
    assert.ok(badTextLimit.errors.some((entry) => entry.code === "contentBoundaries.too_long"));
});

test("campaign create and patch input validation enforce bounds", () => {
  const created = validateCampaignCreateInput({
    title: "Flooded City",
    premise: "A river city floods.",
    tone: "mystery",
    playerName: "Mira",
    playerDescription: "",
  });
  assert.equal(created.ok, true);
  if (created.ok) assert.equal(created.value.narratorConnectionId, null);

  const blankTitle = validateCampaignCreateInput({
    title: "   ",
    premise: "A river city floods.",
    tone: "mystery",
    playerName: "Mira",
    playerDescription: "",
  });
  assert.equal(blankTitle.ok, false);
  if (!blankTitle.ok) assert.ok(blankTitle.errors.some((entry) => entry.code === "title.required"));

  const missingRevision = validateCampaignPatchInput({ title: "New title" });
  assert.equal(missingRevision.ok, false);
  if (!missingRevision.ok)
    assert.ok(missingRevision.errors.some((entry) => entry.code === "expectedRevision.invalid"));

  const emptyPatch = validateCampaignPatchInput({ expectedRevision: 1 });
  assert.equal(emptyPatch.ok, false);
  if (!emptyPatch.ok) assert.ok(emptyPatch.errors.some((entry) => entry.code === "changes.empty"));

  for (const reserved of ["random", "__local_sidecar__"]) {
    const createReserved = validateCampaignCreateInput({
      title: "Flooded City",
      premise: "A river city floods.",
      tone: "mystery",
      playerName: "Mira",
      playerDescription: "",
      narratorConnectionId: reserved,
    });
    assert.equal(createReserved.ok, false, `create must reject ${reserved}`);
    if (!createReserved.ok) {
      assert.ok(
        createReserved.errors.some(
          (entry) => entry.path === "narratorConnectionId" && entry.code === "narratorConnectionId.reserved",
        ),
      );
    }
    const patchReserved = validateCampaignPatchInput({
      expectedRevision: 1,
      narratorConnectionId: reserved,
    });
    assert.equal(patchReserved.ok, false, `patch must reject ${reserved}`);
    if (!patchReserved.ok) {
      assert.ok(
        patchReserved.errors.some(
          (entry) => entry.path === "narratorConnectionId" && entry.code === "narratorConnectionId.reserved",
        ),
      );
    }
  }

  const extraPatch = validateCampaignPatchInput({ expectedRevision: 1, title: "New", id: "other" });
  assert.equal(extraPatch.ok, false);
  if (!extraPatch.ok) assert.ok(extraPatch.errors.some((entry) => entry.code === "unknown_key"));

  const goodPatch = validateCampaignPatchInput({
    expectedRevision: 2,
    title: "New title",
    narratorConnectionId: null,
  });
  assert.equal(goodPatch.ok, true);
  if (goodPatch.ok) {
    assert.equal(goodPatch.value.expectedRevision, 2);
    assert.equal(goodPatch.value.changes.narratorConnectionId, null);
  }
});

test("campaign document creation and patch keep server-owned fields", () => {
  const created = createCampaignDocument({
    id: "tavola:campaign:00000000-0000-4000-8000-000000000001",
    data: {
      title: "Flooded City",
      premise: "A river city floods.",
      tone: "mystery",
      writingDirections: "",
      playerName: "Mira",
      playerDescription: "A ferry pilot.",
      contentBoundaries: "",
      narratorConnectionId: "conn-1",
    },
    now: NOW,
    seed: SEED,
  });
  assert.equal(created.schemaVersion, 3);
  assert.equal(created.seed, SEED);
  assert.equal(created.lifecycle, "ready");
  const patched = applyCampaignPatch(
    created,
    { title: "New title", narratorConnectionId: null, writingDirections: "Keep it rain-soaked." },
    "2026-12-14T01:00:00.000Z",
  );
  assert.equal(patched.id, created.id);
  assert.equal(patched.createdAt, created.createdAt);
  assert.equal(patched.updatedAt, "2026-12-14T01:00:00.000Z");
  assert.equal(patched.title, "New title");
  assert.equal(patched.writingDirections, "Keep it rain-soaked.");
  assert.equal(patched.narratorConnectionId, null);

  const first = prepareCampaignFirstMutation(created, "ffffffffffffffffffffffffffffffff", NOW);
  assert.equal(first.seed, SEED, "an existing seed is never replaced");
  const noSeed = { ...created, seed: null };
  const assigned = prepareCampaignFirstMutation(noSeed, "ffffffffffffffffffffffffffffffff", NOW);
  assert.equal(assigned.seed, "ffffffffffffffffffffffffffffffff");
  assert.equal(assigned.id, noSeed.id);
  assert.equal(assigned.createdAt, noSeed.createdAt);
  assert.equal(assigned.narratorConnectionId, noSeed.narratorConnectionId);
});

test("probe validation accepts the representative response and resolves local references", () => {
  const result = validateProbeResponse(validProbe(), CONTEXT);
  assert.equal(result.ok, true);
  assert.equal(result.formatErrors.length, 0);
  assert.equal(result.semanticErrors.length, 0);
  if (!result.ok) return;
  const npcId = assignRecordId("npc", "req-1", 0);
  const pressureId = assignRecordId("pressure", "req-1", 1);
  const questId = assignRecordId("quest", "req-1", 2);
  const factId = assignRecordId("fact", "req-1", 3);
  assert.equal(result.value.changes.npcs[0].id, npcId);
  assert.equal(result.value.changes.quests[0].id, questId);
  assert.equal(result.value.changes.quests[0].giver, npcId);
  assert.equal(result.value.changes.facts[0].id, factId);
  assert.equal(result.value.changes.pressures[0].id, pressureId);
  assert.equal(result.value.changes.pressures[0].actor, npcId);
  assert.deepEqual(result.value.changes.scene, { location: "River dock", present: [npcId] });
});

test("deterministic record ids use probe id and op index", () => {
  const first = validateProbeResponse(validProbe(), CONTEXT);
  const second = validateProbeResponse(validProbe(), CONTEXT);
  const other = validateProbeResponse(validProbe(), { probeId: "req-2", opening: true });
  assert.equal(first.ok, true);
  assert.equal(second.ok, true);
  assert.equal(other.ok, true);
  if (!first.ok || !second.ok || !other.ok) return;
  assert.deepEqual(first.value.changes.npcs[0].id, second.value.changes.npcs[0].id);
  assert.notEqual(first.value.changes.npcs[0].id, other.value.changes.npcs[0].id);
  assert.equal(assignRecordId("npc", "req-1", 4), "tavola:npc:req-1:4");
  assert.throws(() => assignRecordId("npc", "bad id!", 0));
  assert.throws(() => assignRecordId("npc", "req-1", -1));
});

test("format errors and semantic errors are separate", () => {
  const notObject = validateProbeResponse([], CONTEXT);
  assert.equal(notObject.ok, false);
  assert.equal(notObject.value, null);
  assert.ok(notObject.formatErrors.length > 0);
  assert.equal(notObject.semanticErrors.length, 0);

  const wrongType = validateProbeResponse({ ...validProbe(), beats: "no" }, CONTEXT);
  assert.equal(wrongType.ok, false);
  assert.ok(wrongType.formatErrors.some((entry) => entry.path === "beats"));

  const badKind = validateProbeResponse({ ...validProbe(), beats: [{ kind: "shout", text: "Hi" }] }, CONTEXT);
  assert.equal(badKind.ok, false);
  assert.ok(badKind.formatErrors.some((entry) => entry.code === "enum"));

  const semanticOnly = validateProbeResponse(
    validProbe({ beats: [{ kind: "narration", text: "x".repeat(2001) }] }),
    CONTEXT,
  );
  assert.equal(semanticOnly.ok, true);
  assert.equal(semanticOnly.formatErrors.length, 0);
  assert.ok(semanticOnly.semanticErrors.some((entry) => entry.code === "beat.text.too_long"));
  const responseFailed = semanticOnly.semanticErrors.find((entry) => entry.code === "semantic_invalid");
  assert.ok(responseFailed);
  assert.equal(responseFailed.effect, "response_failed");
  assert.equal(responseFailed.itemKind, null);
  if (semanticOnly.ok) assert.equal(semanticOnly.value.beats.length, 0);
});

test("an empty beats array is a format error, not a semantic rejected beat", () => {
  const noBeats = validateProbeResponse(validProbe({ beats: [] }), CONTEXT);
  assert.equal(noBeats.ok, false);
  assert.equal(noBeats.value, null);
  assert.equal(noBeats.semanticErrors.length, 0);
  assert.ok(noBeats.formatErrors.some((entry) => entry.path === "beats" && entry.code === "beats.count"));
});

test("local reference and record errors are semantic and recover non-destructively", () => {
  const response = validProbe({
    changes: {
      npcs: [{ op: "create", ref: "new:npc:0", name: "Ferryman" }],
      quests: [
        {
          op: "create",
          ref: "new:quest:0",
          title: "Broken link",
          kind: "side",
          objective: "Find a missing person.",
          giver: "new:npc:5",
        },
        {
          op: "update",
          id: "tavola:npc:req-1:99",
          changes: { objective: "Changed." },
        },
      ],
      facts: [],
      pressures: [],
    },
  });
  const result = validateProbeResponse(response, CONTEXT);
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.ok(result.semanticErrors.some((entry) => entry.code === "optional_ref_unknown"));
  assert.ok(result.semanticErrors.some((entry) => entry.code === "record_unknown"));
  assert.ok(result.notices.some((entry) => entry.code === "optional_ref_dropped"));
  assert.equal(result.value.changes.npcs.length, 1);
  assert.equal(
    result.value.changes.quests.length,
    1,
    "the valid quest create survives without its bad giver",
  );
  assert.equal(result.value.changes.quests[0].giver, undefined);
  assert.ok(result.semanticErrors.some((entry) => entry.code === "record_unknown"));
});

test("protected fields and unknown fields are semantic errors", () => {
  const withId = validateProbeResponse(
    validProbe({
      changes: {
        npcs: [{ op: "create", ref: "new:npc:0", name: "Ferryman", id: "tavola:npc:evil" }],
        quests: [],
        facts: [],
        pressures: [],
      },
    }),
    CONTEXT,
  );
  assert.equal(withId.ok, true);
  if (withId.ok) {
    assert.ok(withId.semanticErrors.some((entry) => entry.code === "protected_field"));
    assert.equal(withId.value.changes.npcs.length, 0);
  }

  const withClock = validateProbeResponse(
    validProbe({
      changes: {
        npcs: [],
        quests: [],
        facts: [],
        pressures: [
          {
            op: "create",
            ref: "new:pressure:0",
            name: "Lock Guild",
            goal: "Control the locks",
            nextMove: "Close the gates",
            sign: "Chains rattle",
            consequence: "The river is sealed.",
            clock: 4,
          },
        ],
      },
    }),
    CONTEXT,
  );
  assert.equal(withClock.ok, true);
  if (withClock.ok) {
    assert.ok(withClock.semanticErrors.some((entry) => entry.code === "protected_field"));
    assert.equal(withClock.value.changes.pressures.length, 0);
  }

  const unknownField = validateProbeResponse(
    validProbe({
      notes: "extra",
      changes: { npcs: [], quests: [], facts: [], pressures: [] },
    }),
    CONTEXT,
  );
  assert.equal(unknownField.ok, true);
  if (unknownField.ok) assert.ok(unknownField.semanticErrors.some((entry) => entry.code === "unknown_field"));
});

test("status transitions are checked", () => {
  const questOps = {
    npcs: [],
    facts: [],
    pressures: [],
    quests: [
      { op: "create", ref: "new:quest:0", title: "Boat", kind: "main", objective: "Get a boat." },
      { op: "update", id: "new:quest:0", changes: { status: "active" } },
      { op: "update", id: "new:quest:0", changes: { status: "resolved" } },
      { op: "update", id: "new:quest:0", changes: { status: "active" } },
    ],
  };
  const result = validateProbeResponse(validProbe({ changes: questOps }), CONTEXT);
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.ok(result.semanticErrors.some((entry) => entry.code === "invalid_transition"));
  assert.equal(result.value.changes.quests.length, 3);

  const pressureResponse = validateProbeResponse(
    validProbe({
      changes: {
        npcs: [],
        quests: [],
        facts: [],
        pressures: [
          {
            op: "create",
            ref: "new:pressure:0",
            name: "Guild",
            goal: "G",
            nextMove: "N",
            sign: "S",
            consequence: "C",
          },
          { op: "update", id: "new:pressure:0", changes: { status: "resolved" } },
          { op: "update", id: "new:pressure:0", changes: { status: "active" } },
        ],
      },
    }),
    CONTEXT,
  );
  assert.equal(pressureResponse.ok, true);
  if (pressureResponse.ok) {
    assert.ok(pressureResponse.semanticErrors.some((entry) => entry.code === "invalid_transition"));
    assert.equal(pressureResponse.value.changes.pressures.length, 2);
  }

  const nonOpening = validateProbeResponse(
    validProbe({
      changes: {
        npcs: [],
        quests: [],
        facts: [],
        pressures: [
          {
            op: "create",
            ref: "new:pressure:0",
            name: "Guild",
            goal: "G",
            nextMove: "N",
            sign: "S",
            consequence: "C",
          },
        ],
      },
    }),
    { probeId: "req-1", opening: false },
  );
  assert.equal(nonOpening.ok, true);
  if (nonOpening.ok) {
    assert.ok(nonOpening.semanticErrors.some((entry) => entry.code === "pressure.opening_only"));
    assert.equal(nonOpening.value.changes.pressures.length, 0);
  }
});

test("beats, choices, operations and check bounds are enforced", () => {
  const manyBeats = validateProbeResponse(
    validProbe({
      beats: Array.from({ length: 25 }, () => ({ kind: "narration", text: "Beat." })),
      changes: {},
    }),
    CONTEXT,
  );
  assert.equal(manyBeats.ok, true);
  if (manyBeats.ok) {
    assert.ok(
      manyBeats.semanticErrors.some((entry) => entry.path === "beats[24]" && entry.code === "beats.count"),
    );
    assert.equal(manyBeats.value.beats.length, 24);
  }

  const manyChoices = validateProbeResponse(
    validProbe({
      choices: Array.from({ length: 5 }, () => ({ kind: "say", text: "Talk." })),
      changes: {},
    }),
    CONTEXT,
  );
  assert.equal(manyChoices.ok, true);
  if (manyChoices.ok) {
    assert.ok(
      manyChoices.semanticErrors.some(
        (entry) => entry.path === "choices[4]" && entry.code === "choices.count",
      ),
    );
    assert.equal(manyChoices.value.choices.length, 4);
  }

  const perKind = validateProbeResponse(
    validProbe({
      changes: {
        npcs: Array.from({ length: 5 }, (_, index) => ({
          op: "create",
          ref: `new:npc:${index}`,
          name: `Npc ${index}`,
        })),
        quests: [],
        facts: [],
        pressures: [],
      },
    }),
    CONTEXT,
  );
  assert.equal(perKind.ok, true);
  if (perKind.ok) {
    assert.ok(
      perKind.semanticErrors.some(
        (entry) => entry.path === "changes.npcs[4]" && entry.code === "changes.kind_limit",
      ),
    );
    assert.equal(perKind.value.changes.npcs.length, 4);
  }

  const total = validateProbeResponse(
    validProbe({
      changes: {
        npcs: Array.from({ length: 4 }, (_, index) => ({
          op: "create",
          ref: `new:npc:${index}`,
          name: `Npc ${index}`,
        })),
        quests: Array.from({ length: 4 }, (_, index) => ({
          op: "create",
          ref: `new:quest:${index}`,
          title: `Quest ${index}`,
          kind: "side",
          objective: "Do the thing.",
        })),
        facts: Array.from({ length: 4 }, (_, index) => ({ op: "add", text: `Fact ${index}` })),
        pressures: [
          {
            op: "create",
            ref: "new:pressure:0",
            name: "Guild",
            goal: "G",
            nextMove: "N",
            sign: "S",
            consequence: "C",
          },
        ],
      },
    }),
    CONTEXT,
  );
  assert.equal(total.ok, true);
  if (total.ok) {
    assert.ok(
      total.semanticErrors.some(
        (entry) => entry.path === "changes.facts[3]" && entry.code === "changes.total_limit",
      ),
    );
    const count =
      total.value.changes.npcs.length +
      total.value.changes.quests.length +
      total.value.changes.facts.length +
      total.value.changes.pressures.length +
      (total.value.changes.scene ? 1 : 0);
    assert.equal(count, 12);
  }

  const CHECK_CONTEXT = { probeId: "req-1", opening: false };
  const badCheck = validateProbeResponse(
    validProbe({
      check: {
        count: 2,
        sides: 6,
        costAt: 7,
        successAt: 10,
        stake: "Cross",
        onCost: "Pay",
        onMiss: "Caught",
      },
      changes: {},
    }),
    CHECK_CONTEXT,
  );
  assert.equal(badCheck.ok, true);
  if (badCheck.ok) {
    assert.equal(badCheck.semanticErrors.length, 0);
    assert.equal(badCheck.value.check.successAt, 10);
  }

  const ordering = validateProbeResponse(
    validProbe({
      check: {
        count: 2,
        sides: 6,
        costAt: 2,
        successAt: 13,
        stake: "Cross",
        onCost: "Pay",
        onMiss: "Caught",
      },
      changes: {},
    }),
    CHECK_CONTEXT,
  );
  assert.equal(ordering.ok, true);
  if (ordering.ok) {
    assert.ok(ordering.semanticErrors.some((entry) => entry.code === "check.thresholds"));
    assert.equal(ordering.value.check, undefined);
  }

  const countBounds = validateProbeResponse(
    validProbe({
      check: {
        count: 13,
        sides: 6,
        costAt: 14,
        successAt: 15,
        stake: "Cross",
        onCost: "Pay",
        onMiss: "Caught",
      },
      changes: {},
    }),
    CHECK_CONTEXT,
  );
  assert.equal(countBounds.ok, true);
  if (countBounds.ok) assert.ok(countBounds.semanticErrors.some((entry) => entry.code === "check.count"));
});

test("opening drops a check with a notice while a turn check can link an existing pressure", () => {
  const opening = validateProbeResponse(
    validProbe({
      check: {
        count: 2,
        sides: 6,
        costAt: 7,
        successAt: 10,
        stake: "Cross the river",
        onCost: "Lose the map",
        onMiss: "The warden sees you",
        pressureId: "new:pressure:0",
      },
    }),
    CONTEXT,
  );
  assert.equal(opening.ok, true);
  if (!opening.ok) return;
  assert.equal(opening.value.check, undefined);
  assert.ok(opening.semanticErrors.some((entry) => entry.code === "check.opening_dropped"));
  assert.ok(opening.notices.some((entry) => entry.code === "opening_check_dropped"));

  const turn = validateProbeResponse(
    validProbe({
      beats: [{ kind: "narration", text: "The ferryman waits." }],
      recap: "The ferryman waits.",
      choices: [],
      check: {
        count: 2,
        sides: 6,
        costAt: 7,
        successAt: 10,
        stake: "Cross the river",
        onCost: "Lose the map",
        onMiss: "The warden sees you",
        pressureId: "pressure:1",
      },
      changes: { npcs: [], quests: [], facts: [], pressures: [] },
    }),
    { probeId: "req-1", opening: false, existing: PROOF_SCENE_EXISTING },
  );
  assert.equal(turn.ok, true);
  if (!turn.ok) return;
  assert.equal(turn.semanticErrors.length, 0);
  assert.equal(turn.value.check.pressureId, "pressure:1");
});

test("JSON extraction strips only json fences", () => {
  assert.deepEqual(extractJsonObject('{"a":1}'), { ok: true, value: { a: 1 } });
  assert.deepEqual(extractJsonObject('```json\n{"a":1}\n```'), { ok: true, value: { a: 1 } });
  assert.deepEqual(extractJsonObject('```\n{"a":1}\n```'), { ok: false, code: "not_json" });
  assert.deepEqual(extractJsonObject('{"a":1} trailing'), { ok: false, code: "not_json" });
  assert.deepEqual(extractJsonObject("[1,2]"), { ok: false, code: "not_object" });
  assert.deepEqual(extractJsonObject(""), { ok: false, code: "empty" });
  assert.equal(stripJsonFence("```json\n{}\n```"), "{}");
});

test("capacity and provider-decline finish reasons are classified before format", () => {
  assert.equal(isCapacityFinishReason("length"), true);
  assert.equal(isCapacityFinishReason("max_tokens"), true);
  assert.equal(isCapacityFinishReason("MAX_OUTPUT_TOKENS"), true);
  assert.equal(isCapacityFinishReason("stop"), false);
  assert.equal(isCapacityFinishReason(null), false);
  assert.equal(isProviderDeclineFinishReason("content_filter"), true);
  assert.equal(isProviderDeclineFinishReason("refusal"), true);
  assert.equal(isProviderDeclineFinishReason("SAFETY"), true);
  assert.equal(isProviderDeclineFinishReason("stop"), false);
  assert.equal(isProviderDeclineFinishReason(null), false);
  assert.deepEqual(classifyCompletion('{"a":1}', "length"), { kind: "capacity" });
  assert.deepEqual(classifyCompletion("not json", "content_filter"), { kind: "provider_decline" });
  assert.deepEqual(classifyCompletion('{"a":1}', "refusal"), { kind: "provider_decline" });
  assert.deepEqual(classifyCompletion("not json", "stop"), { kind: "format", code: "not_json" });
  assert.deepEqual(classifyCompletion('{"a":1}', "stop"), { kind: "ok", value: { a: 1 } });
});

test("output token cap treats zero and negative maxOutputTokens as unknown", () => {
  assert.equal(MAX_OUTPUT_TOKENS, 8192);
  assert.equal(computeMaxTokens(null), 8192);
  assert.equal(computeMaxTokens(0), 8192);
  assert.equal(computeMaxTokens(-100), 8192);
  assert.equal(computeMaxTokens(Number.NaN), 8192);
  assert.equal(computeMaxTokens(1), 1);
  assert.equal(computeMaxTokens(1200), 1200);
  assert.equal(computeMaxTokens(32768), 8192);
});

test("prompt builders keep model-facing text constant and omit connection ids", () => {
  const campaign = campaignDocument({ narratorConnectionId: "SECRET_CONNECTION_ID" });
  const action = { kind: "do", text: "I walk to the dock." };
  const messages = buildProbeMessages(campaign, action);
  assert.equal(messages.length, 2);
  assert.equal(messages[0].role, "system");
  assert.equal(messages[0].content, SYSTEM_MESSAGE_TEXT);
  assert.ok(messages[0].content.endsWith(CHILD_SAFETY_RULE));
  assert.ok(messages[1].content.includes("Flooded City"));
  assert.ok(messages[1].content.includes("I walk to the dock."));
  assert.ok(!JSON.stringify(messages).includes("SECRET_CONNECTION_ID"));

  const other = buildProbeMessages(campaignDocument({ title: "Other" }), { kind: "say", text: "Hello." });
  assert.equal(other[0].content, messages[0].content);
  assert.equal(other[1].role, "user");

  const repair = buildRepairMessages({
    campaign,
    action,
    previousOutput: "not json",
    formatErrors: [{ path: "beats", code: "type", message: "" }],
  });
  assert.equal(repair.length, 3);
  assert.ok(repair[2].content.includes("beats: type"));
  assert.ok(repair[2].content.includes("not json"));

  const rich = campaignDocument({
    writingDirections: "KEEP_RAIN_SOAKED",
    contentBoundaries: "CONTENT_BOUNDARIES_VALUE",
  });
  const richMessages = buildProbeMessages(rich, action);
  assert.ok(richMessages[1].content.includes("KEEP_RAIN_SOAKED"));
  assert.ok(richMessages[1].content.includes("CONTENT_BOUNDARIES_VALUE"));
  assert.ok(richMessages[1].content.includes("Content ratings / boundaries: CONTENT_BOUNDARIES_VALUE"));
  assert.equal(richMessages[1].content.includes("Content setting"), false);
  assert.equal(richMessages[1].content.includes("Content limits"), false);
  assert.ok(GM_CONTRACT_TEXT.includes("nextMove"));
  assert.ok(GM_CONTRACT_TEXT.includes("nextAction"));
  assert.ok(GM_CONTRACT_TEXT.includes("Never put a check inside a choice"));
  assert.ok(GM_CONTRACT_TEXT.includes("For a Try action"));
  assert.ok(OPENING_INSTRUCTION.includes("two or three active pressures"));
  assert.ok(OPENING_INSTRUCTION.includes("one main quest"));
  assert.ok(OPENING_INSTRUCTION.includes("scene location"));
  assert.ok(OPENING_INSTRUCTION.includes("new:npc:0"));
  assert.ok(OPENING_INSTRUCTION.includes("new:pressure:0"));
  assert.ok(OPENING_INSTRUCTION.includes("new:quest:0"));
  assert.ok(OPENING_INSTRUCTION.includes("no top-level check"));
});

test("proof scene fixture has two NPCs, one active quest, one pressure, facts, and scene", () => {
  assert.deepEqual([...PROBE_MODES], ["opening", "turn"]);
  assert.equal(PROOF_SCENE.npcs.length, 2);
  assert.equal(PROOF_SCENE.quests.length, 1);
  assert.equal(PROOF_SCENE.pressures.length, 1);
  assert.ok(PROOF_SCENE.facts.length >= 1 && PROOF_SCENE.facts.length <= 2);
  assert.equal(PROOF_SCENE.quests[0].status, "active");
  assert.equal(PROOF_SCENE.pressures[0].status, "active");
  assert.ok(PROOF_SCENE.scene.location.length > 0);
  assert.deepEqual([...PROOF_SCENE.scene.present], ["npc:1", "npc:2"]);
  assert.equal(PROOF_SCENE.npcs[0].id, "npc:1");
  assert.equal(PROOF_SCENE.npcs[1].id, "npc:2");
  assert.equal(PROOF_SCENE.quests[0].id, "quest:1");
  assert.equal(PROOF_SCENE.pressures[0].id, "pressure:1");
  assert.equal(PROOF_SCENE.facts[0].id, "fact:1");
  assert.equal(
    PROOF_SCENE.facts.some((fact) => fact.about === PLAYER_REF),
    true,
  );
  assert.ok(PROOF_SCENE_EXISTING.npcs["npc:1"]);
  assert.ok(PROOF_SCENE_EXISTING.facts["fact:1"]);
});

test("prompt schema lists exact allowed fields and explains record and player references", () => {
  const campaign = campaignDocument();
  const action = { kind: "do", text: "I wait." };
  const opening = buildProbeMessages(campaign, action);
  assert.ok(opening[1].content.includes("Current records: none."));
  assert.ok(!opening[1].content.includes("Ferryman"));
  assert.ok(GM_CONTRACT_TEXT.includes(PLAYER_REF));
  assert.ok(RESPONSE_SCHEMA_TEXT.includes("record id or player"));
  assert.ok(RESPONSE_SCHEMA_TEXT.includes("npc id or player"));
  assert.ok(RESPONSE_SCHEMA_TEXT.includes("Only the listed fields are allowed."));
  assert.equal(RESPONSE_SCHEMA_TEXT.includes("..."), false);
  for (const field of [
    '"name"?: string',
    '"role"?: string',
    '"summary"?: string',
    '"appearance"?: string',
    '"speech"?: string',
    '"want"?: string',
    '"nextAction"?: string',
    '"status"?: string',
    '"stakes"?: string',
    '"giver"?: "npc id"',
    '"involved"?: ["npc id"]',
    '"kind"?: "promise|debt|injury|condition|possession|revelation|other"',
    '"about"?: "record id or player"',
    '"goal"?: string',
    '"nextMove"?: string',
    '"sign"?: string',
    '"consequence"?: string',
    '"actor"?: "npc id"',
    '"pressureId"?: "pressure id"',
    '"present"?: ["npc id or player"]',
  ]) {
    assert.ok(RESPONSE_SCHEMA_TEXT.includes(field), `schema missing ${field}`);
  }
  const turn = buildProbeMessages(campaign, action, { mode: "turn" });
  const turnText = turn[1].content;
  assert.ok(turnText.includes("Current records"));
  assert.ok(turnText.includes("NPC npc:1"));
  assert.ok(turnText.includes("NPC npc:2"));
  assert.ok(turnText.includes("Quest quest:1"));
  assert.ok(turnText.includes("Pressure pressure:1"));
  assert.ok(turnText.includes("Fact fact:1"));
  assert.ok(turnText.includes("about player"));
  assert.ok(turnText.includes("present npc:1,npc:2"));
  const repair = buildRepairMessages({
    campaign,
    action,
    previousOutput: "bad",
    formatErrors: [{ path: "beats", code: "type", message: "" }],
    mode: "turn",
  });
  assert.ok(repair[1].content.includes("NPC npc:1"));
});

test("refShape classification uses value shape only and covers every enum value", () => {
  assert.deepEqual(
    [...REF_SHAPES],
    [
      "new_ref_in_range",
      "new_ref_out_of_range",
      "fixture_id",
      "id_like_unknown",
      "player_keyword",
      "name_like",
      "empty",
      "other",
    ],
  );
  assert.equal(classifyRefShape("new:npc:0"), "new_ref_in_range");
  assert.equal(classifyRefShape("new:pressure:12"), "new_ref_in_range");
  assert.equal(classifyRefShape("new:npc:1000000"), "new_ref_out_of_range");
  assert.equal(classifyRefShape("new:fact:0"), "new_ref_out_of_range");
  assert.equal(classifyRefShape("npc:1"), "fixture_id");
  assert.equal(classifyRefShape("fact:2"), "fixture_id");
  assert.equal(classifyRefShape("npc-1"), "id_like_unknown");
  assert.equal(classifyRefShape("tavola:npc:req-1:0"), "id_like_unknown");
  assert.equal(classifyRefShape("player"), "player_keyword");
  assert.equal(classifyRefShape("Player"), "player_keyword");
  assert.equal(classifyRefShape("Ferryman"), "name_like");
  assert.equal(classifyRefShape("the ferryman"), "name_like");
  assert.equal(classifyRefShape(""), "empty");
  assert.equal(classifyRefShape("   "), "empty");
  assert.equal(classifyRefShape("{}"), "other");
  assert.equal(classifyRefShape(null), "other");
  assert.equal(classifyRefShape(5), "other");
});

test("semantic errors carry refShape without storing the offending value", () => {
  const leakA = "Leak Name Value";
  const leakB = "LEAK-ID-VALUE-9";
  const response = validProbe({
    notes: "extra field",
    changes: {
      npcs: [],
      quests: [],
      facts: [
        { op: "add", text: "A.", about: "new:npc:0" },
        { op: "add", text: "B.", about: "new:npc:1000000" },
        { op: "add", text: "C.", about: "npc:1" },
        { op: "add", text: "D.", about: leakB },
      ],
      pressures: [
        {
          op: "create",
          ref: "new:pressure:0",
          name: "Guild",
          goal: "G",
          nextMove: "N",
          sign: "S",
          consequence: "C",
          actor: "player",
        },
      ],
      scene: { location: "Dock", present: ["", leakA] },
    },
  });
  const result = validateProbeResponse(response, CONTEXT);
  assert.equal(result.ok, true);
  if (!result.ok) return;
  const byPath = new Map(result.semanticErrors.map((entry) => [entry.path, entry]));
  assert.equal(byPath.get("changes.facts[0].about")?.refShape, "new_ref_in_range");
  assert.equal(byPath.get("changes.facts[1].about")?.refShape, "new_ref_out_of_range");
  assert.equal(byPath.get("changes.facts[2].about")?.refShape, "fixture_id");
  assert.equal(byPath.get("changes.facts[3].about")?.refShape, "id_like_unknown");
  assert.equal(byPath.get("changes.pressures[0].actor")?.refShape, "player_keyword");
  assert.equal(byPath.get("changes.scene.present[0]")?.refShape, "empty");
  assert.equal(byPath.get("changes.scene.present[1]")?.refShape, "name_like");
  assert.equal(byPath.get("notes")?.refShape, "other");
  for (const entry of result.semanticErrors) {
    assert.ok(REF_SHAPES.includes(entry.refShape), `missing refShape at ${entry.path}`);
  }
  const serialized = JSON.stringify(result.semanticErrors);
  assert.equal(serialized.includes(leakA), false);
  assert.equal(serialized.includes(leakB), false);
  assert.equal(serialized.includes("new:npc:0"), false);
  assert.equal(serialized.includes('"player"'), false);
});

test("semantic issue effects match the actual validated outcomes", () => {
  const emptyChanges = { npcs: [], quests: [], facts: [], pressures: [] };
  const findIssue = (result, path, code) =>
    result.semanticErrors.find((entry) => entry.path === path && entry.code === code);
  const assertEffect = (entry, effect, itemKind = null) => {
    assert.ok(entry, `missing issue ${effect}/${itemKind}`);
    assert.equal(entry.effect, effect);
    assert.equal(entry.itemKind, itemKind);
    const mapped = semanticEffectForIssue(entry.path, entry.code);
    assert.equal(entry.effect, mapped.effect);
    assert.equal(entry.itemKind, mapped.itemKind);
    assert.ok(SEMANTIC_VIOLATION_EFFECTS.includes(entry.effect));
    assert.ok(entry.itemKind === null || SEMANTIC_ITEM_KINDS.includes(entry.itemKind));
  };

  const longRecap = validateProbeResponse(
    validProbe({ recap: "x".repeat(301), changes: emptyChanges }),
    CONTEXT,
  );
  assert.equal(longRecap.ok, true);
  if (!longRecap.ok) return;
  assertEffect(findIssue(longRecap, "recap", "recap.truncated"), "field_dropped");
  assert.equal(longRecap.value.recap.length, 300);
  assert.ok(longRecap.notices.some((entry) => entry.code === "recap_truncated"));

  const longExpression = validateProbeResponse(
    validProbe({
      beats: [{ kind: "narration", text: "A.", expression: "x".repeat(41) }],
      changes: emptyChanges,
    }),
    CONTEXT,
  );
  assert.equal(longExpression.ok, true);
  if (!longExpression.ok) return;
  assertEffect(findIssue(longExpression, "beats[0].expression", "beat.expression_dropped"), "field_dropped");
  assert.equal(longExpression.value.beats.length, 1);
  assert.equal(longExpression.value.beats[0].expression, undefined);
  assert.ok(longExpression.notices.some((entry) => entry.code === "expression_dropped"));

  const extraChoice = validateProbeResponse(
    validProbe({
      choices: [{ kind: "say", text: "Go.", check: { count: 1 }, target: "x" }],
      changes: emptyChanges,
    }),
    CONTEXT,
  );
  assert.equal(extraChoice.ok, true);
  if (!extraChoice.ok) return;
  assertEffect(findIssue(extraChoice, "choices[0].check", "unknown_field"), "field_dropped");
  assertEffect(findIssue(extraChoice, "choices[0].target", "unknown_field"), "field_dropped");
  assert.equal(extraChoice.value.choices.length, 1);
  assert.deepEqual(Object.keys(extraChoice.value.choices[0]).sort(), ["kind", "text"]);
  const extraChoiceSummary = summarizeSemanticIssues(extraChoice.semanticErrors);
  assert.equal(extraChoiceSummary.rejectedItemCount, 0);
  assert.equal(extraChoiceSummary.droppedFieldCount, 2);

  const extraBeat = validateProbeResponse(
    validProbe({
      beats: [{ kind: "narration", text: "Hi.", speech: "x" }],
      changes: emptyChanges,
    }),
    CONTEXT,
  );
  assert.equal(extraBeat.ok, true);
  if (!extraBeat.ok) return;
  assertEffect(findIssue(extraBeat, "beats[0].speech", "unknown_field"), "field_dropped");
  assert.equal(extraBeat.value.beats.length, 1);

  const extraCheck = validateProbeResponse(
    validProbe({
      check: {
        count: 2,
        sides: 6,
        successAt: 10,
        costAt: 7,
        stake: "Cross.",
        onCost: "Cost.",
        onMiss: "Miss.",
        extra: "x",
      },
      changes: emptyChanges,
    }),
    TURN_CONTEXT,
  );
  assert.equal(extraCheck.ok, true);
  if (!extraCheck.ok) return;
  assertEffect(findIssue(extraCheck, "check.extra", "unknown_field"), "field_dropped");
  assert.ok(extraCheck.value.check);

  const extraMoveAck = validateProbeResponse(
    validProbe({ moveAck: { moveId: "move-1", outcome: "shown", extra: "x" }, changes: emptyChanges }),
    { ...TURN_CONTEXT, deliveredMoveId: "move-1" },
  );
  assert.equal(extraMoveAck.ok, true);
  if (!extraMoveAck.ok) return;
  assertEffect(findIssue(extraMoveAck, "moveAck.extra", "unknown_field"), "field_dropped");
  assert.ok(extraMoveAck.value.moveAck);

  const extraNpc = validateProbeResponse(
    validProbe({
      changes: {
        ...emptyChanges,
        npcs: [{ op: "create", ref: "new:npc:0", name: "Ferryman", note: "x" }],
      },
    }),
    CONTEXT,
  );
  assert.equal(extraNpc.ok, true);
  if (!extraNpc.ok) return;
  assertEffect(findIssue(extraNpc, "changes.npcs[0].note", "operation_field_dropped"), "field_dropped");
  assert.equal(extraNpc.value.changes.npcs.length, 1);
  assert.ok(extraNpc.notices.some((entry) => entry.code === "unknown_field_dropped"));

  const extraScene = validateProbeResponse(
    validProbe({
      changes: { ...emptyChanges, scene: { location: "Dock", present: [], note: "x" } },
    }),
    CONTEXT,
  );
  assert.equal(extraScene.ok, true);
  if (!extraScene.ok) return;
  assertEffect(findIssue(extraScene, "changes.scene.note", "operation_field_dropped"), "field_dropped");
  assert.equal(extraScene.value.changes.scene.location, "Dock");

  const extraPressureUpdate = validateProbeResponse(
    validProbe({
      changes: {
        ...emptyChanges,
        pressures: [{ op: "update", id: "pressure:1", changes: { nextMove: "N", nextAction: "bad" } }],
      },
    }),
    { probeId: "req-1", opening: false, existing: PROOF_SCENE_EXISTING },
  );
  assert.equal(extraPressureUpdate.ok, true);
  if (!extraPressureUpdate.ok) return;
  assertEffect(
    findIssue(extraPressureUpdate, "changes.pressures[0].changes.nextAction", "operation_field_dropped"),
    "field_dropped",
  );
  assert.equal(extraPressureUpdate.value.changes.pressures.length, 1);
  assert.equal(extraPressureUpdate.value.changes.pressures[0].changes.nextMove, "N");

  const badCheckPressure = validateProbeResponse(
    validProbe({
      check: {
        count: 2,
        sides: 6,
        successAt: 10,
        costAt: 7,
        stake: "Cross.",
        onCost: "Cost.",
        onMiss: "Miss.",
        pressureId: "pressure:99",
      },
      changes: emptyChanges,
    }),
    TURN_CONTEXT,
  );
  assert.equal(badCheckPressure.ok, true);
  if (!badCheckPressure.ok) return;
  assertEffect(findIssue(badCheckPressure, "check.pressureId", "optional_ref_unknown"), "field_dropped");
  assert.ok(badCheckPressure.value.check);
  assert.equal(badCheckPressure.value.check.pressureId, undefined);

  const extraChoices = validateProbeResponse(
    validProbe({
      choices: Array.from({ length: 5 }, (_, index) => ({ kind: "say", text: `Choice ${index}.` })),
      changes: emptyChanges,
    }),
    CONTEXT,
  );
  assert.equal(extraChoices.ok, true);
  if (!extraChoices.ok) return;
  assertEffect(findIssue(extraChoices, "choices[4]", "choices.count"), "item_rejected", "choice");
  assert.equal(extraChoices.value.choices.length, 4);
  assert.equal(summarizeSemanticIssues(extraChoices.semanticErrors).rejectedItemCount, 1);

  const extraBeats = validateProbeResponse(
    validProbe({
      beats: Array.from({ length: 25 }, () => ({ kind: "narration", text: "Beat." })),
      changes: emptyChanges,
    }),
    CONTEXT,
  );
  assert.equal(extraBeats.ok, true);
  if (!extraBeats.ok) return;
  assertEffect(findIssue(extraBeats, "beats[24]", "beats.count"), "item_rejected", "beat");
  assert.equal(extraBeats.value.beats.length, 24);
  assert.equal(summarizeSemanticIssues(extraBeats.semanticErrors).rejectedItemCount, 1);

  const tooManyOps = validateProbeResponse(
    validProbe({
      changes: {
        ...emptyChanges,
        npcs: Array.from({ length: 5 }, (_, index) => ({
          op: "create",
          ref: `new:npc:${index}`,
          name: `Npc ${index}`,
        })),
      },
    }),
    CONTEXT,
  );
  assert.equal(tooManyOps.ok, true);
  if (!tooManyOps.ok) return;
  assertEffect(findIssue(tooManyOps, "changes.npcs[4]", "changes.kind_limit"), "item_rejected", "npc_op");
  assert.equal(tooManyOps.value.changes.npcs.length, 4);
  assert.equal(summarizeSemanticIssues(tooManyOps.semanticErrors).rejectedItemCount, 1);

  const badQuestRef = validateProbeResponse(
    validProbe({
      changes: {
        ...emptyChanges,
        quests: [
          {
            op: "create",
            ref: "new:quest:0",
            title: "Search.",
            kind: "side",
            objective: "Find the key.",
            involved: ["npc:1", "npc:99"],
          },
        ],
      },
    }),
    { probeId: "req-1", opening: false, existing: PROOF_SCENE_EXISTING },
  );
  assert.equal(badQuestRef.ok, true);
  if (!badQuestRef.ok) return;
  assertEffect(
    findIssue(badQuestRef, "changes.quests[0].involved[1]", "optional_ref_unknown"),
    "field_dropped",
  );
  assert.equal(badQuestRef.value.changes.quests.length, 1);
  assert.deepEqual(badQuestRef.value.changes.quests[0].involved, ["npc:1"]);

  const invalidTransition = validateProbeResponse(
    validProbe({
      changes: {
        ...emptyChanges,
        pressures: [
          { op: "update", id: "pressure:1", changes: { status: "resolved" } },
          { op: "update", id: "pressure:1", changes: { status: "active" } },
        ],
      },
    }),
    { probeId: "req-1", opening: false, existing: PROOF_SCENE_EXISTING },
  );
  assert.equal(invalidTransition.ok, true);
  if (!invalidTransition.ok) return;
  assertEffect(
    findIssue(invalidTransition, "changes.pressures[1].changes.status", "invalid_transition"),
    "item_rejected",
    "pressure_op",
  );
  assert.equal(invalidTransition.value.changes.pressures.length, 1);

  const combined = validateProbeResponse(
    validProbe({
      beats: [
        { kind: "narration", text: "Good." },
        { kind: "narration", text: "Bad.", expression: "x".repeat(41) },
      ],
      recap: "x".repeat(301),
      choices: [{ kind: "say", text: "Go.", extra: "x" }],
      check: {
        count: 2,
        sides: 6,
        successAt: 10,
        costAt: 7,
        stake: "Cross.",
        onCost: "Cost.",
        onMiss: "Miss.",
        pressureId: "pressure:99",
      },
      changes: emptyChanges,
    }),
    TURN_CONTEXT,
  );
  assert.equal(combined.ok, true);
  if (!combined.ok) return;
  const summary = summarizeSemanticIssues(combined.semanticErrors);
  assert.equal(summary.semanticViolationCount, combined.semanticErrors.length);
  assert.deepEqual(summary.rejectedItemCountByKind, {
    beat: 0,
    choice: 0,
    check: 0,
    moveAck: 0,
    npc_op: 0,
    quest_op: 0,
    fact_op: 0,
    pressure_op: 0,
    scene: 0,
    recap: 0,
    other: 0,
  });
  assert.equal(summary.rejectedItemCount, 0);
  assert.equal(summary.droppedFieldCount, combined.semanticErrors.length);
  assert.equal(combined.value.beats.length, 2);
  assert.equal(combined.value.recap.length, 300);
  assert.ok(combined.value.check);
  assert.equal(combined.value.check.pressureId, undefined);
  for (const entry of combined.semanticErrors) {
    const mapped = semanticEffectForIssue(entry.path, entry.code);
    assert.equal(entry.effect, mapped.effect);
    assert.equal(entry.itemKind, mapped.itemKind);
    assert.ok(Object.hasOwn(SEMANTIC_CODE_EFFECTS, entry.code));
  }
});

test("rejected item counts are exact for kind and total limit drops", () => {
  const emptyChanges = { npcs: [], quests: [], facts: [], pressures: [] };
  const sevenNpcs = validateProbeResponse(
    validProbe({
      changes: {
        ...emptyChanges,
        npcs: Array.from({ length: 7 }, (_, index) => ({
          op: "create",
          ref: `new:npc:${index}`,
          name: `Npc ${index}`,
        })),
      },
    }),
    CONTEXT,
  );
  assert.equal(sevenNpcs.ok, true);
  if (!sevenNpcs.ok) return;
  const kindIssues = sevenNpcs.semanticErrors.filter((entry) => entry.code === "changes.kind_limit");
  assert.deepEqual(
    kindIssues.map((entry) => [entry.path, entry.effect, entry.itemKind]),
    [
      ["changes.npcs[4]", "item_rejected", "npc_op"],
      ["changes.npcs[5]", "item_rejected", "npc_op"],
      ["changes.npcs[6]", "item_rejected", "npc_op"],
    ],
  );
  const kindSummary = summarizeSemanticIssues(sevenNpcs.semanticErrors);
  assert.equal(kindSummary.rejectedItemCount, 3);
  assert.equal(kindSummary.rejectedItemCountByKind.npc_op, 3);
  assert.equal(sevenNpcs.value.changes.npcs.length, 4);

  const twoPressuresOverBudget = validateProbeResponse(
    validProbe({
      changes: {
        npcs: Array.from({ length: 4 }, (_, index) => ({
          op: "create",
          ref: `new:npc:${index}`,
          name: `Npc ${index}`,
        })),
        quests: Array.from({ length: 4 }, (_, index) => ({
          op: "create",
          ref: `new:quest:${index}`,
          title: `Quest ${index}`,
          kind: "side",
          objective: "Do the thing.",
        })),
        facts: Array.from({ length: 4 }, (_, index) => ({ op: "add", text: `Fact ${index}` })),
        pressures: Array.from({ length: 2 }, (_, index) => ({
          op: "create",
          ref: `new:pressure:${index}`,
          name: `Pressure ${index}`,
          goal: "G",
          nextMove: "N",
          sign: "S",
          consequence: "C",
        })),
      },
    }),
    CONTEXT,
  );
  assert.equal(twoPressuresOverBudget.ok, true);
  if (!twoPressuresOverBudget.ok) return;
  const totalIssues = twoPressuresOverBudget.semanticErrors.filter(
    (entry) => entry.code === "changes.total_limit",
  );
  assert.deepEqual(
    totalIssues.map((entry) => [entry.path, entry.effect, entry.itemKind]),
    [
      ["changes.facts[2]", "item_rejected", "fact_op"],
      ["changes.facts[3]", "item_rejected", "fact_op"],
    ],
  );
  const totalSummary = summarizeSemanticIssues(twoPressuresOverBudget.semanticErrors);
  assert.equal(totalSummary.rejectedItemCount, 2);
  assert.equal(totalSummary.rejectedItemCountByKind.fact_op, 2);
  assert.equal(twoPressuresOverBudget.value.changes.facts.length, 2);
  assert.equal(twoPressuresOverBudget.value.changes.pressures.length, 2);
});

test("semantic effect table covers all codes and resolves path-dependent effects", () => {
  assert.equal(Object.hasOwn(SEMANTIC_CODE_EFFECTS, "changes.empty"), false);
  assert.equal(Object.hasOwn(SEMANTIC_CODE_EFFECTS, "semantic_invalid"), true);
  for (const [code, rule] of Object.entries(SEMANTIC_CODE_EFFECTS)) {
    assert.ok(SEMANTIC_VIOLATION_EFFECTS.includes(rule.effect), `bad effect for ${code}`);
    assert.ok(
      rule.itemKind === null || SEMANTIC_ITEM_KINDS.includes(rule.itemKind),
      `bad itemKind for ${code}`,
    );
    const resolved = semanticEffectForIssue("", code);
    assert.ok(SEMANTIC_VIOLATION_EFFECTS.includes(resolved.effect));
    assert.ok(resolved.itemKind === null || SEMANTIC_ITEM_KINDS.includes(resolved.itemKind));
  }
  assert.deepEqual(semanticEffectForIssue("choices[0].check", "unknown_field"), {
    effect: "field_dropped",
    itemKind: null,
  });
  assert.deepEqual(semanticEffectForIssue("changes.npcs[0].note", "unknown_field"), {
    effect: "item_rejected",
    itemKind: "npc_op",
  });
  assert.deepEqual(semanticEffectForIssue("changes.scene.note", "protected_field"), {
    effect: "item_rejected",
    itemKind: "scene",
  });
  assert.deepEqual(semanticEffectForIssue("changes.facts[0].about", "record_unknown"), {
    effect: "item_rejected",
    itemKind: "fact_op",
  });
  assert.deepEqual(semanticEffectForIssue("check.pressureId", "local_ref_unknown"), {
    effect: "item_rejected",
    itemKind: "check",
  });
  assert.deepEqual(semanticEffectForIssue("unexpected", "not_a_code"), {
    effect: "diagnostic_only",
    itemKind: null,
  });
  assert.deepEqual(semanticEffectForIssue("beats", "semantic_invalid"), {
    effect: "response_failed",
    itemKind: null,
  });
  assert.deepEqual(semanticEffectForIssue("changes.pressures[0]", "changes.total_limit"), {
    effect: "item_rejected",
    itemKind: "pressure_op",
  });
});

test("every emitted semantic code exists in the effect table", () => {
  const emptyChanges = { npcs: [], quests: [], facts: [], pressures: [] };
  const cases = [
    validateProbeResponse(validProbe({ beats: [{ kind: "narration", text: "" }] }), CONTEXT),
    validateProbeResponse(
      validProbe({ beats: Array.from({ length: 25 }, () => ({ kind: "narration", text: "B." })) }),
      CONTEXT,
    ),
    validateProbeResponse(
      validProbe({
        choices: Array.from({ length: 5 }, () => ({ kind: "say", text: "Go." })),
        recap: "x".repeat(301),
        changes: emptyChanges,
      }),
      CONTEXT,
    ),
    validateProbeResponse(
      validProbe({
        changes: {
          ...emptyChanges,
          npcs: Array.from({ length: 5 }, (_, index) => ({
            op: "create",
            ref: `new:npc:${index}`,
            name: "Npc",
            id: "bad",
          })),
          facts: [{ op: "add", text: "Fact", about: "new:npc:9" }],
        },
      }),
      CONTEXT,
    ),
    validateProbeResponse(
      validProbe({
        check: {
          count: 2,
          sides: 6,
          costAt: 2,
          successAt: 13,
          stake: "S",
          onCost: "C",
          onMiss: "M",
          pressureId: "pressure:99",
        },
        changes: {
          ...emptyChanges,
          quests: [
            {
              op: "create",
              ref: "new:quest:0",
              title: "Q",
              kind: "side",
              objective: "O",
              involved: ["new:npc:0"],
            },
          ],
        },
      }),
      CONTEXT,
    ),
    validateProbeResponse(
      validProbe({
        changes: {
          ...emptyChanges,
          pressures: [
            {
              op: "create",
              ref: "new:pressure:0",
              name: "P",
              goal: "G",
              nextMove: "N",
              sign: "S",
              consequence: "C",
            },
          ],
        },
      }),
      { probeId: "req-1", opening: false },
    ),
  ];
  for (const result of cases) {
    assert.equal(result.ok, true);
    if (!result.ok) continue;
    for (const entry of result.semanticErrors) {
      assert.equal(
        Object.hasOwn(SEMANTIC_CODE_EFFECTS, entry.code),
        true,
        `emitted code not in table: ${entry.code} at ${entry.path}`,
      );
    }
  }
});

test("turn context validates fixture references and the player token; pressure create stays opening-only", () => {
  const turnContext = { probeId: "req-1", opening: false, existing: PROOF_SCENE_EXISTING };
  const response = validProbe({
    check: {
      count: 2,
      sides: 6,
      costAt: 7,
      successAt: 10,
      stake: "Force the gate",
      onCost: "The warden sees you",
      onMiss: "The gate holds",
      pressureId: "pressure:1",
    },
    changes: {
      npcs: [{ op: "update", id: "npc:1", changes: { want: "Open the gate." } }],
      quests: [
        {
          op: "create",
          ref: "new:quest:0",
          title: "Find the key",
          kind: "side",
          objective: "Find the lock key.",
          giver: "npc:1",
          involved: ["npc:1", "npc:2"],
        },
        { op: "update", id: "quest:1", changes: { objective: "Open the east gate." } },
      ],
      facts: [
        { op: "add", text: "A promise.", kind: "promise", about: "player" },
        { op: "add", text: "A debt.", kind: "debt", about: "npc:2" },
        { op: "add", text: "A note.", about: "fact:1" },
      ],
      pressures: [{ op: "update", id: "pressure:1", changes: { nextMove: "Close the quay." } }],
      scene: { location: "East dock", present: ["npc:1", PLAYER_REF] },
    },
  });
  const passed = validateProbeResponse(response, turnContext);
  assert.equal(passed.ok, true);
  if (!passed.ok) return;
  assert.equal(passed.semanticErrors.length, 0);
  assert.equal(passed.value.changes.npcs[0].id, "npc:1");
  assert.match(passed.value.changes.quests[0].id, /^tavola:quest:req-1:/u);
  assert.equal(passed.value.changes.quests[1].id, "quest:1");
  assert.equal(passed.value.changes.facts[0].about, "player");
  assert.equal(passed.value.changes.facts[2].about, "fact:1");
  assert.equal(passed.value.changes.pressures[0].id, "pressure:1");
  assert.equal(passed.value.check.pressureId, "pressure:1");
  assert.deepEqual(passed.value.changes.scene.present, ["npc:1", "player"]);

  const pressureCreate = validProbe({
    changes: {
      npcs: [],
      quests: [],
      facts: [],
      pressures: [
        {
          op: "create",
          ref: "new:pressure:0",
          name: "Flood",
          goal: "Rise",
          nextMove: "Overflow",
          sign: "Water",
          consequence: "Flooding",
        },
      ],
    },
  });
  const rejected = validateProbeResponse(pressureCreate, turnContext);
  assert.equal(rejected.ok, true);
  if (rejected.ok) {
    assert.ok(rejected.semanticErrors.some((entry) => entry.code === "pressure.opening_only"));
    assert.equal(rejected.value.changes.pressures.length, 0);
  }

  const openingPlayer = validateProbeResponse(
    validProbe({
      changes: {
        npcs: [],
        quests: [],
        facts: [{ op: "add", text: "The player is here.", about: "player" }],
        pressures: [],
        scene: { location: "Dock", present: ["player"] },
      },
    }),
    CONTEXT,
  );
  assert.equal(openingPlayer.ok, true);
  if (openingPlayer.ok) {
    assert.equal(openingPlayer.semanticErrors.length, 0);
    assert.equal(openingPlayer.value.changes.facts[0].about, "player");
    assert.deepEqual(openingPlayer.value.changes.scene.present, ["player"]);
  }
});
