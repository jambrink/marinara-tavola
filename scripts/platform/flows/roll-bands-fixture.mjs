// Deterministic roll-band fixture builder for the platform proof.
//
// Builds four current-save-version backup envelopes, one per check band
// (critical_success, success, miss, critical_miss). Each envelope holds one
// campaign with an opening Turn and one Act Turn whose stateAfter carries a
// pending check. The pending check result is computed by the production
// reducer (reduceAct) from a fixed seed and a pre-selected rngKey, so the
// dice outcome for each band is deterministic and verified offline.
//
// The rngKeys below were found by searching
// sha256(`roll-band-fixture|${band}|${counter}`).slice(0, 32) until
// rollCheck({ seed, checkId: checkIdFor(2, rngKey), offer: riskyTier })
// produced the target band. They are checked in as fixture data; the platform
// step does not search at runtime.
//
// The fixtures are imported through Tavola's real backup import API
// (POST /api/tavola/campaigns/import). The step then executes one real Roll
// per campaign; the server copies the pending check result into the Roll
// Turn exactly as it does in live play.

import { createHash } from "node:crypto";
import { SAVE_VERSION } from "../../../src/core/save-version.ts";
import { buildBackupEnvelope } from "../../../src/core/backup.ts";
import { canonicalJson } from "../../../src/core/canonical.ts";
import { progressNodeFromTurn } from "../../../src/core/progress.ts";
import { validateTurnDocument } from "../../../src/core/turn.ts";
import { createEmptyWorldSnapshot } from "../../../src/core/world.ts";
import { actOutcome, checkTierFields, openingOutcome } from "../../../tests/core-helpers.mjs";

const sha256 = (message) => createHash("sha256").update(message, "utf8").digest("hex");
const hashTuple = (tuple) => sha256(canonicalJson(tuple));

const NOW = "2026-12-30T00:00:00.000Z";

// Fixed campaign seed shared by all four fixtures. The dice stream material
// is `${seed}|dice|${checkId}`, so the seed plus the check id fully determine
// the outcome.
export const ROLL_BAND_SEED = "0123456789abcdef0123456789abcdef";

// Pre-selected rngKeys (32 lowercase hex, matching RNG_KEY_PATTERN). Each was
// found offline so that rollCheck with the risky-tier offer (1d20, successAt
// 11) at storyPoint 2 produces the target band with this seed. Verified
// against the production rollCheck in tests/roll-bands-fixture.test.mjs.
export const ROLL_BAND_RNG_KEYS = Object.freeze({
  critical_success: "ebbeabc75befeebb22c1d89b990bed03",
  success: "9bc971cb4a56eb02814b1269cfec2d50",
  miss: "6e0ba17d77c0296caf501af902c40dac",
  critical_miss: "5a0363a0820e6527f6cf1b230de29141",
});

export const ROLL_BAND_KEYS = Object.freeze(["critical_success", "success", "miss", "critical_miss"]);

const RNG_OPEN = "aaaaaaaaaaaa1111bbbbbbbbbbbb2222";

const MODEL = Object.freeze({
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
});

const RECORDS_RAW = Object.freeze({
  recap: "Rain falls.",
  usedComplication: false,
  scene: { location: "River dock", present: [] },
  npcs: [],
  quests: [],
  facts: [],
  pressures: [],
  suggestions: [],
});

const OPENING_PLAN = Object.freeze({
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
    pressures: [],
  },
});

function campaignDoc(id, title) {
  return {
    schemaVersion: SAVE_VERSION,
    id,
    title,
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
    seed: ROLL_BAND_SEED,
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

// Builds a valid Turn document from a reducer outcome and request tuple.
// The shared boilerplate (null rolls, timing, model info) lives here so the
// opening and act builders only supply their varying fields.
function buildTurn(spec) {
  const turn = validateTurnDocument({
    schemaVersion: SAVE_VERSION,
    id: spec.id,
    campaignId: spec.campaignId,
    parentId: spec.parentId,
    kind: spec.kind,
    requestId: spec.requestId,
    requestHash: hashTuple(spec.request),
    request: spec.request,
    storyPoint: spec.storyPoint,
    rulesVersion: SAVE_VERSION,
    response: spec.response,
    roll: null,
    backOff: null,
    move: spec.move ?? null,
    operations: spec.operations,
    notices: spec.notices,
    model: MODEL,
    records: { status: "applied", model: MODEL, failureCode: null },
    checkDecision: spec.checkDecision ?? null,
    planCall: spec.planCall ?? null,
    push: null,
    direction: null,
    chapterEnd: null,
    chapterCard: null,
    chapterReplanCopy: null,
    timing: { requestedAt: NOW, startedAt: NOW, proseReadyAt: NOW },
    stateAfter: spec.stateAfter,
    createdAt: NOW,
  });
  if (!turn.ok) {
    throw new Error(`roll-band fixture ${spec.kind} Turn invalid: ${JSON.stringify(turn)}`);
  }
  return turn.value;
}

function buildOpeningTurn(campaignId, turnId) {
  const result = openingOutcome({
    raw: { ...RECORDS_RAW },
    probeId: "req-open",
    rngKey: RNG_OPEN,
    parent: createEmptyWorldSnapshot({ rngKey: RNG_OPEN, storyPoint: 1, rulesVersion: SAVE_VERSION }),
    storyPoint: 1,
    rulesVersion: SAVE_VERSION,
    plan: OPENING_PLAN,
  });
  if (!result.ok) {
    throw new Error(`roll-band fixture opening failed: ${JSON.stringify(result)}`);
  }
  return buildTurn({
    id: turnId,
    campaignId,
    parentId: null,
    kind: "opening",
    requestId: "req-open",
    request: {
      kind: "opening",
      parentRequestId: null,
      expectedHeadRequestId: null,
      regenerateTargetRequestId: null,
      action: null,
    },
    storyPoint: 1,
    response: {
      prose: "Rain falls on the river city.",
      recap: result.response.recap,
      suggestions: result.response.suggestions,
    },
    operations: result.operations,
    notices: result.notices,
    planCall: { status: "created", trigger: "opening", model: MODEL, failureCode: null },
    stateAfter: result.snapshot,
  });
}

function buildActTurn(campaignId, turnId, parentTurn, band) {
  const offer = checkTierFields("risky", {
    stake: "Force the gate",
    onMiss: "The guard sees you",
  });
  const result = actOutcome({
    raw: { ...RECORDS_RAW, recap: "You reach for the gate." },
    probeId: `req-act-${band}`,
    rngKey: ROLL_BAND_RNG_KEYS[band],
    parent: parentTurn.stateAfter,
    storyPoint: 2,
    rulesVersion: SAVE_VERSION,
    seed: ROLL_BAND_SEED,
    sha256,
    decidedCheck: offer,
  });
  if (!result.ok) {
    throw new Error(`roll-band fixture act ${band} failed: ${JSON.stringify(result)}`);
  }
  return buildTurn({
    id: turnId,
    campaignId,
    parentId: parentTurn.id,
    kind: "act",
    requestId: `req-act-${band}`,
    request: {
      kind: "act",
      parentRequestId: "req-open",
      expectedHeadRequestId: "req-open",
      regenerateTargetRequestId: null,
      action: { kind: "do", text: "Force the gate." },
    },
    storyPoint: 2,
    response: {
      prose: "You reach for the gate.",
      recap: result.response.recap,
      suggestions: [],
      check: result.response.check,
    },
    operations: result.operations,
    notices: result.notices,
    checkDecision: { status: "check", model: MODEL, failureCode: null },
    stateAfter: result.snapshot,
  });
}

// Builds the four backup envelopes, one per band. Each envelope is a
// self-contained campaign (opening + Act with a pending check) that passes
// validateBackupEnvelope. The caller imports each through the real API.
//
// Returns an array of { band, envelope, expected } where expected carries the
// deterministic pending-check result the server must reproduce on Roll.
export function buildRollBandFixtures() {
  const fixtures = [];
  for (let index = 0; index < ROLL_BAND_KEYS.length; index += 1) {
    const band = ROLL_BAND_KEYS[index];
    const suffix = String(index + 1).padStart(2, "0");
    const campaignId = `tavola:campaign:00000000-0000-4000-8000-0000000001${suffix}`;
    const openingTurnId = `tavola:turn:00000000-0000-4000-8000-0000000002${suffix}`;
    const actTurnId = `tavola:turn:00000000-0000-4000-8000-0000000003${suffix}`;

    const openingTurn = buildOpeningTurn(campaignId, openingTurnId);
    const actTurn = buildActTurn(campaignId, actTurnId, openingTurn, band);

    const pending = actTurn.stateAfter.pendingCheck;
    if (!pending || pending.result.band !== band) {
      throw new Error(
        `roll-band fixture ${band} pending check band is ${pending?.result?.band ?? "missing"}, expected ${band}`,
      );
    }

    const envelope = buildBackupEnvelope({
      campaign: campaignDoc(campaignId, `Roll Bands ${band}`),
      progress: {
        schemaVersion: SAVE_VERSION,
        campaignId,
        headTurnId: actTurn.id,
        nodes: [progressNodeFromTurn(openingTurn), progressNodeFromTurn(actTurn)],
        inflight: null,
        interrupted: [],
        turnLost: null,
        turnAnnotations: [],
        lines: [],
        activeLineId: null,
      },
      turns: [openingTurn, actTurn],
      exportedAt: NOW,
    });

    fixtures.push({
      band,
      envelope,
      expected: {
        checkId: pending.id,
        dice: [...pending.result.dice],
        total: pending.result.total,
        band: pending.result.band,
        offer: pending.offer,
      },
    });
  }
  return fixtures;
}
