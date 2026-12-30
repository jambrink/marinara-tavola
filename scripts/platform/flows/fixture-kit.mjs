// Shared fixture builders for the platform proof.
//
// Every flow that needs a campaign it does not create through the behavior
// under test builds a current-save-version backup envelope here and imports
// it through the real API (POST /api/tavola/campaigns/import), then patches
// explicit role connection ids onto the imported campaign. No flow reads
// another flow's campaign from ctx.flowResults, so any step selection runs
// on a fresh Engine with only its automatic catalog/install prerequisites.
//
// Turn documents are produced by the production reducers (through
// tests/core-helpers.mjs) and gated by validateTurnDocument, and every
// envelope is built with buildBackupEnvelope, so the invariants the server
// enforces in live play hold for the fixtures. Import remaps campaign, turn,
// and line ids to fresh values, so the fixed ids below are only envelope
// seeds; callers read the imported detail for the real ids.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { SAVE_VERSION } from "../../../src/core/save-version.ts";
import { buildBackupEnvelope } from "../../../src/core/backup.ts";
import { canonicalJson } from "../../../src/core/canonical.ts";
import { progressNodeFromTurn } from "../../../src/core/progress.ts";
import { validateTurnDocument } from "../../../src/core/turn.ts";
import { createEmptyWorldSnapshot } from "../../../src/core/world.ts";
import { actOutcome, openingOutcome } from "../../../tests/core-helpers.mjs";

export const FIXTURE_NOW = "2026-12-30T00:00:00.000Z";
export const FIXTURE_SEED = "0123456789abcdef0123456789abcdef";

export const sha256 = (message) => createHash("sha256").update(message, "utf8").digest("hex");
export const hashTuple = (tuple) => sha256(canonicalJson(tuple));

// Fixed id seeds. Import remaps them, so they only need to be valid and
// distinct inside one envelope. Each builder call creates its own generator,
// so building the same fixture twice produces byte-identical envelopes.
export function createFixtureIds() {
  let counter = 0;
  const uuid = () => {
    counter += 1;
    const hex = counter.toString(16).padStart(12, "0");
    return `00000000-0000-4000-8000-${hex}`;
  };
  return {
    uuid,
    campaignId: () => `tavola:campaign:${uuid()}`,
    turnId: () => `tavola:turn:${uuid()}`,
  };
}

// TurnModelInfo with positive prompt metrics and a non-empty raw output by
// default, so backup metric assertions (promptCharacters > 0, rawOutputs
// present) hold for every fixture turn.
export function fixtureModel(overrides = {}) {
  return {
    modelName: "fixture",
    providerImplementation: "fixture",
    usage: { promptTokens: null, outputTokens: null, reasoningTokens: null },
    latencyMs: 0,
    finishReason: "stop",
    repairAttempted: false,
    repairSucceeded: false,
    promptCharacters: 120,
    promptTokenBudget: null,
    promptCuts: [],
    rawOutputs: [{ attempt: "first", text: "fixture raw output", truncated: false }],
    ...overrides,
  };
}

// Builds a valid Turn document from a reducer outcome and request tuple. The
// shared boilerplate (null rolls, timing, model info) lives here so the
// opening and act builders only supply their varying fields.
export function buildFixtureTurn(spec) {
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
    model: spec.model ?? fixtureModel(),
    records: { status: "applied", model: spec.model ?? fixtureModel(), failureCode: null },
    checkDecision: spec.checkDecision ?? null,
    planCall: spec.planCall ?? null,
    push: null,
    direction: spec.direction ?? null,
    chapterEnd: spec.chapterEnd ?? null,
    chapterCard: spec.chapterCard ?? null,
    chapterReplanCopy: spec.chapterReplanCopy ?? null,
    timing: { requestedAt: FIXTURE_NOW, startedAt: FIXTURE_NOW, proseReadyAt: FIXTURE_NOW },
    stateAfter: spec.stateAfter,
    createdAt: FIXTURE_NOW,
  });
  if (!turn.ok) {
    throw new Error(`fixture ${spec.kind} Turn invalid: ${JSON.stringify(turn)}`);
  }
  return turn.value;
}

// A records reply raw shape accepted by validateRecordsResponse: scene with
// an optional clock proposal, empty record lists, optional suggestions, and
// optional thread closures.
export function fixtureRecordsRaw(overrides = {}) {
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

export function fixtureOpeningPlan(overrides = {}) {
  return {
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
      ...overrides,
    },
  };
}

// Builds an opening Turn through the production opening reducer.
export function buildFixtureOpeningTurn(options) {
  const rngKey = options.rngKey ?? "aaaaaaaaaaaa1111bbbbbbbbbbbb2222";
  const parent = createEmptyWorldSnapshot({
    rngKey,
    storyPoint: 1,
    rulesVersion: SAVE_VERSION,
  });
  const result = openingOutcome({
    raw: options.records ?? fixtureRecordsRaw(),
    probeId: options.requestId,
    rngKey,
    parent,
    storyPoint: 1,
    rulesVersion: SAVE_VERSION,
    plan: options.plan ?? fixtureOpeningPlan(),
  });
  if (!result.ok) {
    throw new Error(`fixture opening failed: ${JSON.stringify(result)}`);
  }
  const stateAfter = options.mutateSnapshot ? options.mutateSnapshot(result.snapshot) : result.snapshot;
  return buildFixtureTurn({
    id: options.turnId,
    campaignId: options.campaignId,
    parentId: null,
    kind: "opening",
    requestId: options.requestId,
    request: {
      kind: "opening",
      parentRequestId: null,
      expectedHeadRequestId: null,
      regenerateTargetRequestId: null,
      action: null,
    },
    storyPoint: 1,
    response: {
      prose: options.prose,
      recap: result.response.recap,
      suggestions: result.response.suggestions,
    },
    operations: result.operations,
    notices: result.notices,
    planCall: { status: "created", trigger: "opening", model: fixtureModel(), failureCode: null },
    stateAfter,
    model: options.model,
  });
}

// Builds an act Turn through the production act reducer. Options mirror the
// actOutcome inputs: records raw, an optional decided check offer, an
// optional direction (for example { kind: "aftermath" }), an optional plan
// option (for example a chapter Replan copy), the matching planCall and
// chapterReplanCopy Turn fields, and an optional snapshot mutation applied
// before validation.
export function buildFixtureActTurn(options) {
  const parentTurn = options.parentTurn;
  const storyPoint = options.storyPoint ?? parentTurn.storyPoint + 1;
  const result = actOutcome({
    raw: options.records ?? fixtureRecordsRaw(),
    probeId: options.requestId,
    rngKey: options.rngKey ?? "bbbbbbbbbbbb2222cccccccccccc3333",
    parent: parentTurn.stateAfter,
    storyPoint,
    rulesVersion: SAVE_VERSION,
    seed: options.seed ?? FIXTURE_SEED,
    sha256,
    ...(options.decidedCheck ? { decidedCheck: options.decidedCheck } : {}),
    ...(options.direction ? { direction: options.direction } : {}),
    ...(options.plan ? { plan: options.plan } : {}),
  });
  if (!result.ok) {
    throw new Error(`fixture act failed: ${JSON.stringify(result)}`);
  }
  const stateAfter = options.mutateSnapshot ? options.mutateSnapshot(result.snapshot) : result.snapshot;
  return buildFixtureTurn({
    id: options.turnId,
    campaignId: options.campaignId,
    parentId: parentTurn.id,
    kind: "act",
    requestId: options.requestId,
    request: {
      kind: "act",
      parentRequestId: parentTurn.requestId,
      expectedHeadRequestId: parentTurn.requestId,
      regenerateTargetRequestId: null,
      action: options.action ?? { kind: "do", text: "Act." },
    },
    storyPoint,
    response: {
      prose: options.prose,
      recap: result.response.recap,
      suggestions: result.response.suggestions ?? [],
      ...(result.response.check ? { check: result.response.check } : {}),
    },
    operations: result.operations,
    notices: result.notices,
    checkDecision: options.decidedCheck
      ? { status: "check", model: fixtureModel(), failureCode: null }
      : { status: "none", model: fixtureModel(), failureCode: null },
    planCall: options.planCall ?? null,
    direction: options.direction ?? null,
    chapterEnd: result.chapterEnd ?? null,
    chapterCard: options.chapterCard ?? null,
    chapterReplanCopy: options.chapterReplanCopy ?? null,
    stateAfter,
    model: options.model,
  });
}

// The campaign document shape shared by every fixture envelope.
export function fixtureCampaignDoc(id, title, overrides = {}) {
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
    openingPlan: "",
    storeRawModelOutput: true,
    traits: null,
    narratorConnectionId: null,
    seed: FIXTURE_SEED,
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
    createdAt: FIXTURE_NOW,
    updatedAt: FIXTURE_NOW,
    ...overrides,
  };
}

// Builds the backup envelope for one campaign. Nodes derive from the turns;
// lines and activeLineId are supplied by the caller (the Main line pattern is
// fork = opening turn, tip = head turn).
export function buildFixtureEnvelope(options) {
  const { campaign, turns, headTurn } = options;
  return buildBackupEnvelope({
    campaign,
    progress: {
      schemaVersion: SAVE_VERSION,
      campaignId: campaign.id,
      headTurnId: headTurn.id,
      nodes: turns.map((turn) => progressNodeFromTurn(turn)),
      inflight: null,
      interrupted: [],
      turnLost: null,
      turnAnnotations: [],
      lines: options.lines ?? [],
      activeLineId: options.activeLineId ?? null,
    },
    turns,
    exportedAt: FIXTURE_NOW,
  });
}

// The Main line every normally played campaign carries after its opening
// commit: fork and tip start at the opening turn and the tip advances with
// each committed head turn.
export function fixtureMainLine(ids, openingTurn, headTurn) {
  return {
    id: ids.uuid(),
    name: "Main line",
    forkTurnId: openingTurn.id,
    tipTurnId: headTurn.id,
  };
}

// Imports one fixture envelope through the real API and patches explicit role
// connection ids onto the imported campaign, so ordinary flows never rely on
// the global Tavola defaults. Returns the imported campaign id, revision, and
// a fresh detail read (import remaps campaign, turn, and line ids).
export async function importFixtureEnvelope(ctx, envelope, options = {}) {
  const label = options.label ?? "fixture";
  const importRes = await ctx.api("/api/tavola/campaigns/import", {
    method: "POST",
    body: envelope,
    timeoutMs: 30_000,
  });
  assert.equal(
    importRes.status,
    201,
    `${label} import status: ${importRes.status} ${JSON.stringify(importRes.json)}`,
  );
  const campaignId = importRes.json?.campaign?.id;
  assert.ok(
    typeof campaignId === "string" && campaignId.startsWith("tavola:campaign:"),
    `${label} import returns a campaign id`,
  );
  let revision = importRes.json?.revision;
  assert.ok(Number.isInteger(revision) && revision >= 1, `${label} import revision`);
  const connectionIds = options.connectionIds ?? {};
  const patchBody = { expectedRevision: revision };
  for (const [field, value] of Object.entries(connectionIds)) {
    patchBody[field] = value;
  }
  if (Object.keys(connectionIds).length > 0) {
    const patchRes = await ctx.api(`/api/tavola/campaigns/${encodeURIComponent(campaignId)}`, {
      method: "PATCH",
      body: patchBody,
    });
    assert.equal(
      patchRes.status,
      200,
      `${label} connection patch: ${patchRes.status} ${JSON.stringify(patchRes.json)}`,
    );
    revision = patchRes.json?.revision ?? revision;
  }
  const detailRes = await ctx.api(`/api/tavola/campaigns/${encodeURIComponent(campaignId)}`);
  assert.equal(detailRes.status, 200, `${label} detail read after import`);
  return { campaignId, revision, detail: detailRes.json };
}

// Long multi-paragraph prose so reader layouts have a real scroll range at
// desktop and phone sizes.
export function fixtureLongProse(seedText, paragraphs = 8) {
  const parts = [];
  for (let index = 0; index < paragraphs; index += 1) {
    parts.push(`${seedText} Paragraph ${index + 1} keeps the harbor watch and the tide tables in view.`);
  }
  return parts.join("\n\n");
}
