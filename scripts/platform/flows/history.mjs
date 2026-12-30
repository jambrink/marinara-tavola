import assert from "node:assert/strict";
import * as browserProof from "../browser-proof.mjs";
import {
  SCRIPTED_DECISIONS,
  SCRIPTED_MARKERS,
  SCRIPTED_MODEL_ID,
  SCRIPTED_PROSE,
  SCRIPTED_RECORDS,
} from "../scripted-provider.mjs";
import { CHECK_RULES_VERSION, checkIdFor, publicCheckView } from "../../../src/core/check.ts";
import { planOutputTokenCap, promptTokenBudget } from "../../../src/core/prompt-base.ts";
import { deriveRngKey } from "../../../src/server/identity.ts";
import { sha256Hex } from "../support.mjs";
import {
  HIDDEN_CHECK_KEYS,
  assertIso,
  assertNoHiddenKeys,
  assertScriptedCallKinds,
  createUiHelpers,
  ensureBrowserPage,
  ensureEngineHome,
  ensureScriptedProviderAndConnection,
  offerForScriptedDecision,
  openActiveCampaign,
  readGmTurn,
  readRawCampaignSeed,
  waitForCampaignDetail,
  waitForCondition,
} from "./shared.mjs";
import { buildPitchHistoryFixture } from "./fixtures.mjs";
import { importFixtureEnvelope } from "./fixture-kit.mjs";

// History checks turn metadata and GM turn blocks on normal turn views. Story also checks world snapshot internals.
const HIDDEN_TURN_KEYS = [
  "timing",
  "checkDecision",
  "records",
  "seed",
  "rngKey",
  "model",
  "planCall",
  "push",
  "direction",
  "chapterReplanCopy",
  "plan",
  "threads",
  "promptCharacters",
  "rawOutputs",
];

function promptCharactersText(characters) {
  return `${characters} characters (UTF-16 units; about ${Math.ceil(characters / 4)} tokens)`;
}

function tokenBudgetText(budget) {
  return typeof budget === "number" && Number.isFinite(budget) && budget >= 0
    ? `${Math.floor(budget)} tokens`
    : "not reported";
}

function promptCutsText(cuts) {
  return Array.isArray(cuts) && cuts.length > 0 ? cuts.join(", ") : "none";
}

async function assertGmModelSize(ui, testId, model, label) {
  assert.ok(model && typeof model === "object", `${label} model metrics are recorded`);
  assert.equal(
    await ui.textOf(`${testId}-characters`),
    promptCharactersText(model.promptCharacters),
    `${label} prompt character text`,
  );
  assert.equal(
    await ui.textOf(`${testId}-provider-tokens`),
    "128",
    `${label} provider prompt tokens shown separately`,
  );
  assert.ok(
    Number.isInteger(model.promptTokenBudget) && model.promptTokenBudget > 0,
    `${label} prompt token budget is recorded`,
  );
  assert.ok(Array.isArray(model.promptCuts), `${label} prompt cuts are recorded`);
  assert.equal(
    await ui.textOf(`${testId}-token-budget`),
    tokenBudgetText(model.promptTokenBudget),
    `${label} prompt token budget text`,
  );
  assert.equal(
    await ui.textOf(`${testId}-cuts`),
    promptCutsText(model.promptCuts),
    `${label} prompt cuts text`,
  );
  const card = await ui.element.locator(`[data-testid="${testId}"]`).innerText();
  assert.ok(card.includes("Prompt characters"), `${label} has a characters row`);
  assert.ok(card.includes("Estimated prompt token limit (per attempt)"), `${label} has a token limit row`);
  assert.ok(card.includes("Prompt cuts"), `${label} has a prompt cuts row`);
  assert.ok(card.includes("Provider prompt tokens"), `${label} has a provider tokens row`);
}

async function waitForHistoryReady(element) {
  await element.locator('[data-testid="history-screen"]').waitFor({ state: "visible", timeout: 15_000 });
  await element.locator('[data-testid="history-loading"]').waitFor({ state: "detached", timeout: 15_000 });
}

async function assertHistoryGmTiming(element, ui, label) {
  await element.locator('[data-testid="history-gm-timing"]').waitFor({ state: "visible", timeout: 15_000 });
  assertIso(await ui.textOf("history-gm-requested-at"), `${label} requested`);
  assertIso(await ui.textOf("history-gm-started-at"), `${label} started`);
  assertIso(await ui.textOf("history-gm-prose-ready-at"), `${label} prose ready`);
  assertIso(await ui.textOf("history-gm-created-at"), `${label} created`);
  for (const testId of [
    "history-gm-time-to-start",
    "history-gm-time-to-prose",
    "history-gm-time-to-settle",
  ]) {
    const value = await ui.textOf(testId);
    assert.match(value, /^\d+:\d{2}$/u, `${label} ${testId} is formatted`);
  }
}

async function assertGmBlockHasNoDice(element, label) {
  const gmSection = element.locator('[data-testid="history-turn-gm"]');
  await gmSection.waitFor({ state: "visible", timeout: 15_000 });
  const text = await gmSection.innerText();
  assert.equal(
    /\b(?:dice|total|band|result)\b/iu.test(text),
    false,
    `${label} GM block hides pre-rolled dice`,
  );
  assert.equal(await element.locator('[data-testid="roll-dice"]').count(), 0, `${label} has no dice rows`);
  assert.equal(
    await element.locator('[data-testid="history-turn-roll"]').count(),
    0,
    `${label} has no roll reveal`,
  );
}

export async function runHistoryStep(ctx) {
  const page = await ensureBrowserPage(ctx);
  const ui = createUiHelpers(ctx, page);
  const { element } = ui;
  const connection = await ensureScriptedProviderAndConnection(ctx);
  const provider = ctx.scriptedProvider;
  const providerStart = provider.totalCalls();

  // Focused selections start on about:blank; load the Engine home first.
  await ensureEngineHome(page, ctx.engineBase);
  await browserProof.reloadTavola(page);
  await browserProof.waitForTavolaScreen(page);
  await browserProof.backToCampaigns(page);
  // No global-defaults reset: this flow picks its Narrator connection
  // explicitly in Setup, and the flows that exercise global defaults restore
  // their prior values in a finally block.
  await browserProof.newCampaignViaUi(page);

  const campaignTitle = "The Lantern Tower History";
  const campaignPremise = `A fogbound harbor waits beneath a dark lantern tower while the tide climbs the quay. ${SCRIPTED_MARKERS.opening}`;
  const typedPitch =
    "A fogbound harbor waits beneath a dark lantern tower while the tide climbs the quay. Follow the harbor warden, the lock keeper, or the red lamp under the quay.";
  await browserProof.fillSetupFields(page, {
    title: campaignTitle,
    premise: campaignPremise,
    tone: "tense and watchful",
    writingDirections: "Keep the harbor tide and the lantern tower in clear view.",
    playerName: "Mara",
    playerDescription: "A ferry pilot with a brass harbor key and a steady hand.",
    contentBoundaries: "Stormbound harbor mystery.\n\nNo graphic injury.",
    storyPitch: typedPitch,
  });
  const picked = await browserProof.selectConnectionViaUi(page, connection.displayName);
  assert.equal(picked.connectionText, SCRIPTED_MODEL_ID, "history Connection model selected");
  assert.equal(
    ((await element.locator('[data-testid="setup-pitch-authored"]').textContent()) ?? "").trim().length > 0,
    true,
    "typed Story pitch is marked player-authored",
  );
  const callsBeforeOpening = provider.totalCalls();
  const started = await browserProof.startTypedCampaignViaUi(page);
  const campaignId = started.createBody.campaign.id;
  const openingTurnId = started.openingBody.turnId;
  const openingRequestId = started.openingBody.requestId;
  const openingJobId = started.openingBody.jobId;
  assert.match(campaignId, /^tavola:campaign:/u, "history campaign id");
  assert.ok(typeof openingTurnId === "string" && openingTurnId.length > 0, "history opening turn id");
  assert.equal(started.createRequest?.openingPlan, typedPitch, "typed Start saved the exact Story pitch");
  assert.equal(started.createBody.campaign.openingPlan, typedPitch, "campaign stores the typed Story pitch");
  assert.equal(started.createBody.revision, 1, "typed Start created the draft at revision 1");
  await browserProof.waitForPlay(page);
  await element.locator('[data-testid="play-turn"]').waitFor({ state: "visible", timeout: 40_000 });
  await element.locator('[data-testid="story"]').waitFor({ state: "visible", timeout: 15_000 });
  const openingDetail = await waitForCampaignDetail(
    ctx,
    campaignId,
    (detail) =>
      detail.progress?.headTurnId === openingTurnId &&
      detail.headTurn?.id === openingTurnId &&
      detail.progress?.inflightJobId === null,
    "history opening head",
  );
  assert.equal(openingDetail.state, "active", "history campaign active after opening");
  assert.equal(openingDetail.headTurn?.storyPoint, 1, "history opening story point");
  const openingCalls = provider.callsSince(callsBeforeOpening);
  assert.equal(
    openingCalls.some((call) => call.callKind === "pitch"),
    false,
    "typed Story pitch made no Pitch call",
  );
  assertScriptedCallKinds(openingCalls, ["plan", "narrator", "records"], "history opening");
  assert.deepEqual(
    openingCalls.map((call) => call.scenario),
    ["opening", "opening", "opening"],
    "history opening provider scenarios",
  );
  const seed = await readRawCampaignSeed(ctx, campaignId);

  // Add one save point at the opening head through the History UI.
  await browserProof.openCampaignTab(page, "history");
  await waitForHistoryReady(element);
  const savePointName = "Opening checkpoint";
  await element.locator('[data-testid="savepoint-add-name"]').fill(savePointName);
  await ui.waitEnabled(element.locator('[data-testid="savepoint-add"]'), "save point Add is enabled");
  const addSavePointPromise = page.waitForResponse(
    (candidate) =>
      candidate.request().method() === "POST" &&
      /^\/api\/tavola\/campaigns\/[^/]+\/save-points$/u.test(new URL(candidate.url()).pathname),
    { timeout: 30_000 },
  );
  await element.locator('[data-testid="savepoint-add"]').click();
  const addSavePointResponse = await addSavePointPromise;
  const addSavePointBody = await addSavePointResponse.json();
  assert.equal(
    addSavePointResponse.status(),
    200,
    `save point add status: ${addSavePointResponse.status()} ${JSON.stringify(addSavePointBody)}`,
  );
  const addSavePointRequest = addSavePointResponse.request().postDataJSON();
  assert.equal(addSavePointRequest?.turnId, openingTurnId, "save point uses the opening head");
  assert.equal(addSavePointRequest?.name, savePointName, "save point name");
  const savePoint = addSavePointBody?.campaign?.savePoints?.[0];
  assert.ok(savePoint?.id, "save point id returned");
  assert.equal(savePoint.turnId, openingTurnId, "save point stores the opening turn id");
  const savePointId = savePoint.id;
  await element.locator(`[data-testid="savepoint-${savePointId}"]`).waitFor({
    state: "visible",
    timeout: 15_000,
  });

  // GM notes stay on for the session and feed the History GM data block.
  await browserProof.openCampaignTab(page, "people");
  const gmToggle = element.locator('[data-testid="gm-notes-toggle"]');
  await gmToggle.click();
  await waitForCondition(
    async () => (await gmToggle.getAttribute("aria-pressed")) === "true",
    10_000,
    "History GM notes are on",
  );
  await browserProof.openCampaignTab(page, "history");
  await waitForHistoryReady(element);
  await element.locator('[data-testid="history-turn-gm"]').waitFor({ state: "visible", timeout: 15_000 });
  await browserProof.openCampaignTab(page, "play");
  await element.locator('[data-testid="composer-send"]').waitFor({ state: "visible", timeout: 15_000 });

  // Target act: a decided check left pending for regeneration.
  const targetText = `Search the tower stair for the spare key. ${SCRIPTED_MARKERS.historyCheck}`;
  const callsBeforeTarget = provider.totalCalls();
  const targetUi = await browserProof.sendActViaUi(page, { kind: "do", text: targetText });
  const targetTurnId = targetUi.body.turnId;
  const targetRequestId = targetUi.body.requestId;
  const targetJobId = targetUi.body.jobId;
  assert.ok(typeof targetTurnId === "string" && targetTurnId.length > 0, "target turn id");
  assert.equal(targetUi.requestBody?.expectedHeadRequestId, openingRequestId, "target expected head");
  assert.deepEqual(targetUi.requestBody?.action, { kind: "do", text: targetText }, "target action");
  await element.locator('[data-testid="pending-check"]').waitFor({ state: "visible", timeout: 40_000 });
  const targetDetail = await waitForCampaignDetail(
    ctx,
    campaignId,
    (detail) =>
      detail.progress?.headTurnId === targetTurnId &&
      detail.progress?.headRequestId === targetRequestId &&
      detail.progress?.inflightJobId === null,
    "history target head",
  );
  assert.equal(targetDetail.progress.nodeCount, 2, "target created the second Progress node");
  assert.equal(targetDetail.headTurn?.kind, "act", "target head kind");
  assert.equal(targetDetail.headTurn?.storyPoint, 2, "target story point");
  assert.deepEqual(targetDetail.headTurn?.action, { kind: "do", text: targetText }, "target action");
  const targetCalls = provider.callsSince(callsBeforeTarget);
  assertScriptedCallKinds(targetCalls, ["decision", "narrator", "records"], "history target");
  assert.deepEqual(
    targetCalls.map((call) => call.scenario),
    ["historyCheck", "historyCheck", "historyCheck"],
    "history target provider scenarios",
  );
  const targetOffer = offerForScriptedDecision(SCRIPTED_DECISIONS.historyCheck);
  const targetCheckId = checkIdFor(2, deriveRngKey(seed, targetTurnId));
  const expectedPublicCheck = publicCheckView({
    id: targetCheckId,
    offer: targetOffer,
    rulesVersion: CHECK_RULES_VERSION,
  });
  const targetTurnResponse = await ctx.api(
    `/api/tavola/campaigns/${encodeURIComponent(campaignId)}/turns/${encodeURIComponent(targetTurnId)}`,
  );
  assert.equal(targetTurnResponse.status, 200, "target turn view status");
  const targetView = targetTurnResponse.json?.turn;
  assert.equal(targetView?.prose, SCRIPTED_PROSE.historyCheck, "target turn prose");
  assert.deepEqual(targetView?.suggestions, [], "check-offer act drops Records Ideas");
  assert.deepEqual(
    targetView?.stateAfter?.pendingCheck,
    expectedPublicCheck,
    "target public pending check matches the public view",
  );
  assert.deepEqual(targetView?.check, expectedPublicCheck, "target public turn check matches");
  assertNoHiddenKeys(targetView, HIDDEN_CHECK_KEYS, "target turn view");
  assertNoHiddenKeys(targetView, HIDDEN_TURN_KEYS, "target turn view");
  assert.equal(await ui.textOf("check-action"), `Your action: ${targetText}`, "target check action line");
  assert.equal(
    ((await element.locator('[data-testid="pending-check"] .check-title').textContent()) ?? "").trim(),
    "Hard roll",
    "target check title carries tier",
  );
  assert.equal(
    ((await element.locator('[data-testid="pending-check"] .check-odds strong').textContent()) ?? "").trim(),
    `${expectedPublicCheck.percent.success}%`,
    "target check odds percent",
  );
  assert.equal(
    await ui.textOf("check-target"),
    `d20, needs ${targetOffer.successAt}+`,
    "target check d20 target",
  );
  assert.equal(
    await element.locator('[data-testid="check-tier"], [data-testid="check-bands"]').count(),
    0,
    "target pending card has no duplicated tier/percent rows",
  );

  // A no-model correction at the target head. It copies the pending check.
  const correctionSummary = "Keeps the harbor log and watches the rising stair.";
  await browserProof.openCampaignTab(page, "people");
  const npcDetails = element.locator('[data-testid="correction-details-npc-1"]');
  await npcDetails.locator("summary").click();
  const summaryField = element.locator('[data-testid="correction-field-npc-1-summary"]');
  await summaryField.waitFor({ state: "visible", timeout: 10_000 });
  await summaryField.fill(correctionSummary);
  const callsBeforeCorrection = provider.totalCalls();
  const correctionResponsePromise = page.waitForResponse(
    (candidate) =>
      candidate.request().method() === "POST" &&
      /^\/api\/tavola\/campaigns\/[^/]+\/corrections$/u.test(new URL(candidate.url()).pathname),
    { timeout: 30_000 },
  );
  await element.locator('[data-testid="correction-save-npc-1"]').click();
  const correctionResponse = await correctionResponsePromise;
  const correctionBody = await correctionResponse.json();
  const correctionRequest = correctionResponse.request().postDataJSON();
  assert.equal(
    correctionResponse.status(),
    200,
    `history correction status: ${correctionResponse.status()} ${JSON.stringify(correctionBody)}`,
  );
  assert.equal(correctionBody?.status, "committed", "history correction committed");
  const correctionTurnId = correctionBody.turnId;
  const correctionRequestId = correctionRequest?.requestId;
  assert.ok(typeof correctionTurnId === "string" && correctionTurnId.length > 0, "correction turn id");
  assert.ok(
    typeof correctionRequestId === "string" && correctionRequestId.length > 0,
    "correction request id",
  );
  assert.equal(correctionRequest?.expectedHeadRequestId, targetRequestId, "correction expected head");
  assert.deepEqual(
    correctionRequest?.edits,
    [{ kind: "npc", id: "npc:1", changes: { summary: correctionSummary } }],
    "correction sends only the changed field",
  );
  assert.equal(provider.totalCalls(), callsBeforeCorrection, "history correction made no provider call");
  const correctionDetail = await waitForCampaignDetail(
    ctx,
    campaignId,
    (detail) =>
      detail.progress?.headTurnId === correctionTurnId &&
      detail.headTurn?.id === correctionTurnId &&
      detail.progress?.headRequestId === correctionRequestId,
    "history correction head",
  );
  assert.equal(correctionDetail.progress.nodeCount, 3, "correction added the third Progress node");
  assert.equal(correctionDetail.headTurn?.kind, "correction", "correction head kind");
  assert.equal(correctionDetail.headTurn?.storyPoint, 2, "correction story point");
  const correctionTurnResponse = await ctx.api(
    `/api/tavola/campaigns/${encodeURIComponent(campaignId)}/turns/${encodeURIComponent(correctionTurnId)}`,
  );
  assert.equal(correctionTurnResponse.status, 200, "correction turn view status");
  const correctionView = correctionTurnResponse.json?.turn;
  assert.equal(
    Object.prototype.hasOwnProperty.call(correctionView ?? {}, "model"),
    false,
    "normal correction view hides model metrics",
  );
  assert.equal(correctionView?.action, null, "correction has no action");
  assert.equal(correctionView?.parentId, targetTurnId, "correction parent is the target");
  assert.deepEqual(
    correctionView?.stateAfter?.pendingCheck,
    expectedPublicCheck,
    "correction copies the public pending check",
  );
  assert.ok(
    (correctionView?.notices ?? []).some((entry) => entry.code === "correction_applied"),
    "correction notice present",
  );
  assertNoHiddenKeys(correctionView, HIDDEN_CHECK_KEYS, "correction turn view");

  // Regenerate the target through History. The sibling copies the stored check and makes no decision call.
  await browserProof.openCampaignTab(page, "history");
  await waitForHistoryReady(element);
  const targetEntry = element.locator(`[data-testid="history-entry-${targetTurnId}"]`).first();
  await targetEntry.waitFor({ state: "visible", timeout: 20_000 });
  await targetEntry.click();
  await element
    .locator('[data-testid="history-turn-action"]')
    .filter({ hasText: targetText })
    .waitFor({ state: "visible", timeout: 15_000 });
  await element.locator('[data-testid="history-turn-check"]').waitFor({ state: "visible", timeout: 15_000 });
  const regenerateButton = element.locator('[data-testid="history-regenerate"]');
  await ui.waitEnabled(regenerateButton, "History Regenerate button is enabled");
  await regenerateButton.click();
  await element
    .locator('[data-testid="history-regenerate-confirm-panel"]')
    .waitFor({ state: "visible", timeout: 10_000 });
  const regenerateCallsBefore = provider.totalCalls();
  const decisionsBeforeRegenerate = provider
    .callsForScenario("historyCheck")
    .filter((call) => call.callKind === "decision").length;
  assert.equal(decisionsBeforeRegenerate, 1, "target made one Check decision call");
  const planCallsBeforeRegenerate = provider
    .callsSince(providerStart)
    .filter((call) => call.callKind === "plan").length;
  const replanCallsBeforeRegenerate = provider
    .callsSince(providerStart)
    .filter((call) => call.callKind === "replan").length;
  assert.equal(planCallsBeforeRegenerate, 1, "opening made one Plan call");
  const regenerateResponsePromise = page.waitForResponse(
    (candidate) =>
      candidate.request().method() === "POST" &&
      /^\/api\/tavola\/campaigns\/[^/]+\/regenerate$/u.test(new URL(candidate.url()).pathname),
    { timeout: 30_000 },
  );
  await element.locator('[data-testid="history-regenerate-confirm"]').click();
  const regenerateResponse = await regenerateResponsePromise;
  const regenerateBody = await regenerateResponse.json();
  const regenerateRequest = regenerateResponse.request().postDataJSON();
  assert.equal(
    regenerateResponse.status(),
    202,
    `history regenerate status: ${regenerateResponse.status()} ${JSON.stringify(regenerateBody)}`,
  );
  const siblingTurnId = regenerateBody.turnId;
  const regenerateRequestId = regenerateBody.requestId;
  const regenerateJobId = regenerateBody.jobId;
  assert.ok(typeof siblingTurnId === "string" && siblingTurnId.length > 0, "sibling turn id");
  assert.equal(regenerateRequest?.targetTurnId, targetTurnId, "UI regenerate targets the check act");
  assert.equal(
    regenerateRequest?.expectedHeadRequestId,
    correctionRequestId,
    "UI regenerate expects the correction head",
  );
  assert.equal(regenerateRequest?.requestId, regenerateRequestId, "UI regenerate request id");
  await waitForCampaignDetail(
    ctx,
    campaignId,
    (detail) =>
      detail.progress?.headTurnId === siblingTurnId &&
      detail.progress?.headRequestId === regenerateRequestId &&
      detail.progress?.inflightJobId === null,
    "history sibling head",
    45_000,
  );
  const regenerateCalls = provider.callsSince(regenerateCallsBefore);
  assertScriptedCallKinds(regenerateCalls, ["narrator", "records"], "History regeneration");
  assert.deepEqual(
    regenerateCalls.map((call) => call.scenario),
    ["historyCheck", "historyCheck"],
    "History regeneration provider scenarios",
  );
  assert.deepEqual(
    regenerateCalls.map((call) => call.kindIndex),
    [2, 2],
    "History regeneration used the second prose and Records replies",
  );
  const decisionsAfterRegenerate = provider
    .callsForScenario("historyCheck")
    .filter((call) => call.callKind === "decision").length;
  assert.equal(decisionsAfterRegenerate, 1, "regeneration made no new Check decision call");
  assert.equal(
    provider.callsSince(providerStart).filter((call) => call.callKind === "plan").length,
    planCallsBeforeRegenerate,
    "regeneration made no new Plan call",
  );
  assert.equal(
    provider.callsSince(providerStart).filter((call) => call.callKind === "replan").length,
    replanCallsBeforeRegenerate,
    "regeneration made no Replan call",
  );
  const siblingTurnResponse = await ctx.api(
    `/api/tavola/campaigns/${encodeURIComponent(campaignId)}/turns/${encodeURIComponent(siblingTurnId)}`,
  );
  assert.equal(siblingTurnResponse.status, 200, "sibling turn view status");
  const siblingView = siblingTurnResponse.json?.turn;
  assert.equal(siblingView?.kind, "act", "sibling kind");
  assert.equal(siblingView?.parentId, openingTurnId, "sibling parent is the opening");
  assert.equal(siblingView?.storyPoint, 2, "sibling story point");
  assert.deepEqual(siblingView?.action, { kind: "do", text: targetText }, "sibling action");
  assert.equal(siblingView?.prose, SCRIPTED_PROSE.historyRegenerate, "sibling has new prose");
  assert.equal(siblingView?.recap, SCRIPTED_RECORDS.historyRegenerate.recap, "sibling has new recap");
  assert.deepEqual(siblingView?.suggestions, [], "a regenerated act with a copied check drops Ideas");
  assert.deepEqual(
    siblingView?.stateAfter?.pendingCheck,
    expectedPublicCheck,
    "sibling copies the target pending check",
  );
  assert.deepEqual(siblingView?.check, expectedPublicCheck, "sibling public check matches");
  assertNoHiddenKeys(siblingView, HIDDEN_CHECK_KEYS, "sibling turn view");
  assertNoHiddenKeys(siblingView, HIDDEN_TURN_KEYS, "sibling turn view");
  const oldTargetRead = await ctx.api(
    `/api/tavola/campaigns/${encodeURIComponent(campaignId)}/turns/${encodeURIComponent(targetTurnId)}`,
  );
  assert.equal(oldTargetRead.status, 200, "old target turn remains readable");

  // History GM data block: timing, check decision, Records metrics, and no pre-rolled dice.
  const siblingEntry = element.locator(`[data-testid="history-entry-${siblingTurnId}"]`).first();
  await siblingEntry.waitFor({ state: "visible", timeout: 20_000 });
  await siblingEntry.click();
  await element
    .locator('[data-testid="history-turn-story"]')
    .filter({ hasText: "The tower stair is cold under your hand." })
    .waitFor({ state: "visible", timeout: 15_000 });
  await element.locator('[data-testid="history-turn-gm"]').waitFor({ state: "visible", timeout: 15_000 });
  await assertHistoryGmTiming(element, ui, "sibling");
  const siblingGm = await readGmTurn(ctx, campaignId, siblingTurnId, "sibling");
  assert.equal(
    await ui.textOf("history-gm-check-decision-status"),
    "Check copied",
    "sibling decision status",
  );
  assert.equal(
    (
      (await element.locator('[data-testid="history-gm-check-decision-model-no-model"]').textContent()) ?? ""
    ).trim(),
    "No model response recorded.",
    "sibling copied check has no model response",
  );
  assert.equal(
    await ui.textOf("history-gm-plan-call-none"),
    "No story plan call for this turn.",
    "sibling plan call absent",
  );
  assert.equal(await ui.textOf("history-gm-records-status"), "Records updated", "sibling records status");
  const siblingRecordsModel = await element.locator('[data-testid="history-gm-records-model"]').innerText();
  assert.ok(siblingRecordsModel.includes(SCRIPTED_MODEL_ID), "sibling Records model name");
  assert.ok(siblingRecordsModel.includes("Latency"), "sibling Records latency field");
  assert.ok(siblingRecordsModel.includes("Prompt characters"), "sibling Records prompt characters row");
  assert.ok(siblingRecordsModel.includes("Provider prompt tokens"), "sibling Records provider tokens row");
  await assertGmModelSize(ui, "history-gm-records-model", siblingGm.gm.records.model, "sibling Records");
  await assertGmModelSize(ui, "history-gm-narrator-model", siblingGm.gm.model, "sibling Narrator");
  assertIso(siblingGm.gm.timing?.requestedAt, "sibling requestedAt");
  assertIso(siblingGm.gm.timing?.startedAt, "sibling startedAt");
  assertIso(siblingGm.gm.timing?.proseReadyAt, "sibling proseReadyAt");
  assert.equal(siblingGm.gm.checkDecision?.status, "copied", "sibling GM decision status");
  assert.equal(siblingGm.gm.checkDecision?.model, null, "sibling GM decision model is null");
  assert.equal(siblingGm.gm.planCall, null, "regenerated act has no plan call");
  assert.equal(siblingGm.gm.records?.status, "applied", "sibling GM records status");
  assert.equal(siblingGm.gm.records?.model?.modelName, SCRIPTED_MODEL_ID, "sibling GM Records model");
  assertNoHiddenKeys(siblingGm.turn.stateAfter?.pendingCheck, HIDDEN_CHECK_KEYS, "sibling GM pending check");

  // Turn notes annotate the exact selected Turn, including an inactive
  // regenerated version. In this graph the original target is a parent on the
  // old branch, so it has no path entry. The Versions control is the real
  // control that reaches it: it moves the head to that exact Turn, and the
  // head move selects and loads it. Every operation here makes no provider
  // call.
  const callsBeforeHistoryNotes = provider.totalCalls();
  const historyNotes = element.locator('[data-testid="turn-notes"]');
  await historyNotes.waitFor({ state: "visible", timeout: 15_000 });
  const historyNotesOrder = await element
    .locator('[data-testid="history-selected-turn"]')
    .evaluate((bodyNode) => {
      const root = bodyNode.getRootNode();
      const notesNode = root.querySelector('[data-testid="turn-notes"]');
      const versionsNode = root.querySelector('[data-testid="history-versions"]');
      if (!notesNode || !versionsNode) return "missing";
      const afterBody = bodyNode.compareDocumentPosition(notesNode) & Node.DOCUMENT_POSITION_FOLLOWING;
      const beforeVersions =
        notesNode.compareDocumentPosition(versionsNode) & Node.DOCUMENT_POSITION_FOLLOWING;
      return afterBody && beforeVersions ? "ok" : "bad";
    });
  assert.equal(historyNotesOrder, "ok", "turn notes sit after the selected turn body and before Versions");
  const siblingNotesUp = element.locator('[data-testid="turn-notes-up"]');
  await ui.waitEnabled(siblingNotesUp, "History Thumbs up is enabled");
  assert.equal(await siblingNotesUp.getAttribute("aria-pressed"), "false", "sibling starts unrated");
  assert.equal(
    await element.locator('[data-testid="turn-notes-note"]').count(),
    0,
    "sibling starts with no note",
  );

  // The inactive target has no path entry in this graph, so the segment
  // reaches it through the Versions head-move control. Both facts are
  // asserted so the segment cannot silently select the wrong Turn.
  assert.equal(
    await element.locator(`[data-testid="history-entry-${targetTurnId}"]`).count(),
    0,
    "the original target has no path entry while the sibling is head",
  );
  const targetVersionButton = element.locator(
    `[data-testid="history-previous-version"][data-turn-id="${targetTurnId}"]`,
  );
  const siblingVersionButton = element.locator(
    `[data-testid="history-previous-version"][data-turn-id="${siblingTurnId}"]`,
  );
  await ui.waitEnabled(targetVersionButton, "Previous version control for the target is enabled");

  // Move the head to the original target. The head move selects and loads
  // that exact Turn, proven by the stored head id and the target's own prose.
  await targetVersionButton.click();
  await waitForCampaignDetail(
    ctx,
    campaignId,
    (detail) => detail.progress?.headTurnId === targetTurnId && detail.progress?.inflightJobId === null,
    "target head for turn notes",
  );
  await element
    .locator('[data-testid="history-turn-story"]')
    .filter({ hasText: "At the foot of the tower stair" })
    .waitFor({ state: "visible", timeout: 15_000 });
  const targetNotesUp = element.locator('[data-testid="turn-notes-up"]');
  await ui.waitEnabled(targetNotesUp, "target Thumbs up is enabled");
  assert.equal(await targetNotesUp.getAttribute("aria-pressed"), "false", "original version starts unrated");
  await element.locator('[data-testid="turn-notes-down"]').click();
  await waitForCondition(
    async () =>
      (await element.locator('[data-testid="turn-notes-down"]').getAttribute("aria-pressed")) === "true",
    10_000,
    "original version rated down",
  );
  await element.locator('[data-testid="turn-notes-open"]').click();
  const historyNoteText = element.locator('[data-testid="turn-notes-text"]');
  await historyNoteText.waitFor({ state: "visible", timeout: 10_000 });
  const historyNoteValue = "Note on the original version.";
  await historyNoteText.fill(historyNoteValue);
  await element.locator('[data-testid="turn-notes-save"]').click();
  await waitForCondition(
    async () =>
      ((await element.locator('[data-testid="turn-notes-notice"]').textContent()) ?? "").includes(
        "Note saved.",
      ),
    10_000,
    "history note saved",
  );
  await element.locator('[data-testid="turn-notes-cancel"]').click();

  // The stored annotation belongs to the target Turn id alone. The API checks
  // are independent of which Turn the UI has selected.
  const targetFeedback = await ctx.api(
    `/api/tavola/campaigns/${encodeURIComponent(campaignId)}/turns/${encodeURIComponent(targetTurnId)}/feedback`,
  );
  assert.equal(targetFeedback.status, 200, "target feedback status");
  assert.equal(targetFeedback.json?.feedback?.rating, "down", "target feedback rating stored");
  assert.equal(targetFeedback.json?.feedback?.note, historyNoteValue, "target feedback note stored");
  const siblingFeedback = await ctx.api(
    `/api/tavola/campaigns/${encodeURIComponent(campaignId)}/turns/${encodeURIComponent(siblingTurnId)}/feedback`,
  );
  assert.equal(siblingFeedback.status, 200, "sibling feedback status");
  assert.equal(siblingFeedback.json?.feedback, null, "sibling feedback stays null");

  // Move the head back to the sibling through its Versions control. The
  // sibling must show no annotation: the note stayed with its exact Turn id.
  await ui.waitEnabled(siblingVersionButton, "Previous version control for the sibling is enabled");
  await siblingVersionButton.click();
  await waitForCampaignDetail(
    ctx,
    campaignId,
    (detail) => detail.progress?.headTurnId === siblingTurnId && detail.progress?.inflightJobId === null,
    "sibling head restored for turn notes",
  );
  await element
    .locator('[data-testid="history-turn-story"]')
    .filter({ hasText: "The tower stair is cold under your hand." })
    .waitFor({ state: "visible", timeout: 15_000 });
  const siblingUpAgain = element.locator('[data-testid="turn-notes-up"]');
  await ui.waitEnabled(siblingUpAgain, "sibling Thumbs up re-enabled");
  assert.equal(await siblingUpAgain.getAttribute("aria-pressed"), "false", "sibling keeps no rating");
  assert.equal(
    await element.locator('[data-testid="turn-notes-down"]').getAttribute("aria-pressed"),
    "false",
    "sibling keeps no down rating",
  );
  assert.equal(await element.locator('[data-testid="turn-notes-note"]').count(), 0, "sibling keeps no note");

  // Move back to the original target: its own annotation returns with its
  // Turn id.
  await ui.waitEnabled(targetVersionButton, "Previous version control for the target is enabled again");
  await targetVersionButton.click();
  await waitForCampaignDetail(
    ctx,
    campaignId,
    (detail) => detail.progress?.headTurnId === targetTurnId && detail.progress?.inflightJobId === null,
    "target head again for turn notes",
  );
  await element
    .locator('[data-testid="history-turn-story"]')
    .filter({ hasText: "At the foot of the tower stair" })
    .waitFor({ state: "visible", timeout: 15_000 });
  const targetDownAgain = element.locator('[data-testid="turn-notes-down"]');
  await waitForCondition(
    async () => (await targetDownAgain.getAttribute("aria-pressed")) === "true",
    15_000,
    "original version rating returned",
  );
  const targetNoteAgain = element.locator('[data-testid="turn-notes-note"]');
  await targetNoteAgain.waitFor({ state: "visible", timeout: 15_000 });
  assert.equal(
    (await targetNoteAgain.textContent()) ?? "",
    historyNoteValue,
    "original version note returned",
  );

  // Clean up on the target so later steps see no annotation, then restore the
  // sibling head that the later version and save-point steps expect.
  await element.locator('[data-testid="turn-notes-delete"]').click();
  const historyConfirmDelete = element.locator('[data-testid="turn-notes-delete-confirm"]');
  await historyConfirmDelete.waitFor({ state: "visible", timeout: 10_000 });
  await historyConfirmDelete.click();
  await waitForCondition(
    async () => (await element.locator('[data-testid="turn-notes-note"]').count()) === 0,
    10_000,
    "history note deleted",
  );
  assert.equal(
    await element.locator('[data-testid="turn-notes-down"]').getAttribute("aria-pressed"),
    "true",
    "history delete kept the rating",
  );
  await element.locator('[data-testid="turn-notes-down"]').click();
  await waitForCondition(
    async () =>
      (await element.locator('[data-testid="turn-notes-down"]').getAttribute("aria-pressed")) === "false",
    10_000,
    "history rating cleared",
  );
  const clearedFeedback = await ctx.api(
    `/api/tavola/campaigns/${encodeURIComponent(campaignId)}/turns/${encodeURIComponent(targetTurnId)}/feedback`,
  );
  assert.equal(clearedFeedback.status, 200, "cleared target feedback status");
  assert.equal(clearedFeedback.json?.feedback, null, "target feedback cleared after cleanup");

  await ui.waitEnabled(siblingVersionButton, "Previous version control for the sibling is enabled again");
  await siblingVersionButton.click();
  await waitForCampaignDetail(
    ctx,
    campaignId,
    (detail) => detail.progress?.headTurnId === siblingTurnId && detail.progress?.inflightJobId === null,
    "sibling head restored after turn notes",
  );
  await element
    .locator('[data-testid="history-turn-story"]')
    .filter({ hasText: "The tower stair is cold under your hand." })
    .waitFor({ state: "visible", timeout: 15_000 });
  assert.equal(
    provider.totalCalls(),
    callsBeforeHistoryNotes,
    "history note operations and head moves made no provider call",
  );

  const openingEntry = element.locator(`[data-testid="history-entry-${openingTurnId}"]`).first();
  await openingEntry.click();
  await element
    .locator('[data-testid="history-turn-story"]')
    .filter({ hasText: "Fog rolls over the harbor" })
    .waitFor({ state: "visible", timeout: 15_000 });
  await assertHistoryGmTiming(element, ui, "opening history");
  const openingGm = await readGmTurn(ctx, campaignId, openingTurnId, "opening history");
  assert.equal(
    await element.locator('[data-testid="history-gm-check-decision"]').count(),
    0,
    "opening has no decision block",
  );
  const openingTurnText = await element.locator('[data-testid="history-selected-turn"]').innerText();
  assert.ok(openingTurnText.includes("No check decision for this turn."), "opening GM decision text");
  assert.equal(await ui.textOf("history-gm-plan-status"), "Plan created", "opening plan call status");
  assert.equal(await ui.textOf("history-gm-plan-trigger"), "Opening", "opening plan call trigger");
  await assertGmModelSize(ui, "history-gm-plan-model", openingGm.gm.planCall.model, "opening Plan");
  await assertGmModelSize(ui, "history-gm-narrator-model", openingGm.gm.model, "opening Narrator");
  await assertGmModelSize(ui, "history-gm-records-model", openingGm.gm.records.model, "opening Records");
  assert.ok(
    openingGm.gm.planCall.model.promptTokenBudget <= openingGm.gm.model.promptTokenBudget,
    "opening Plan keeps its bounded prompt token budget",
  );
  const scriptedModel = {
    maxContext: ctx.scriptedConnection?.maxContext ?? 32768,
    maxOutputTokens: null,
  };
  assert.equal(
    openingGm.gm.planCall.model.promptTokenBudget,
    promptTokenBudget(scriptedModel, planOutputTokenCap(scriptedModel)),
    "opening Plan uses the shared Plan output-cap budget",
  );
  assert.equal(
    await ui.textOf("history-gm-records-status"),
    "Records updated",
    "opening history records status",
  );
  const openingRecordsModel = await element.locator('[data-testid="history-gm-records-model"]').innerText();
  assert.ok(openingRecordsModel.includes(SCRIPTED_MODEL_ID), "opening history Records model");
  await assertGmBlockHasNoDice(element, "opening history");
  assertIso(openingGm.gm.timing?.requestedAt, "opening history requestedAt");
  assert.equal(openingGm.gm.checkDecision, null, "opening GM check decision is null");
  assert.equal(openingGm.gm.planCall?.status, "created", "opening GM plan call created");
  assert.equal(openingGm.gm.planCall?.trigger, "opening", "opening GM plan call trigger");
  assert.equal(openingGm.gm.model?.modelName, SCRIPTED_MODEL_ID, "opening GM Narrator model");
  assert.equal(openingGm.gm.records?.status, "applied", "opening GM records applied");
  assert.equal(openingGm.gm.records?.model?.modelName, SCRIPTED_MODEL_ID, "opening GM Records model");
  assert.ok(openingGm.gm.model.promptCharacters > 0, "opening GM Narrator prompt characters");
  assert.ok(openingGm.gm.planCall.model.promptCharacters > 0, "opening GM Plan prompt characters");
  assert.ok(openingGm.gm.records.model.promptCharacters > 0, "opening GM Records prompt characters");
  for (const [label, model] of [
    ["Narrator", openingGm.gm.model],
    ["Plan", openingGm.gm.planCall.model],
    ["Records", openingGm.gm.records.model],
  ]) {
    assert.equal(model.rawOutputs.length, 1, `opening ${label} raw output captured`);
    assert.equal(model.rawOutputs[0].attempt, "first", `opening ${label} raw output attempt`);
    assert.equal(model.rawOutputs[0].truncated, false, `opening ${label} raw output not truncated`);
    assert.ok(model.rawOutputs[0].text.length > 0, `opening ${label} raw output text`);
  }
  const narratorRawDetails = element.locator('[data-testid="history-gm-narrator-raw-output"]');
  assert.equal(await narratorRawDetails.getAttribute("open"), null, "Narrator raw output is collapsed");
  assert.equal(
    (await narratorRawDetails.locator("summary").innerText()).trim(),
    "Raw model output",
    "Narrator raw output summary label",
  );
  await narratorRawDetails.locator("summary").click();
  await element
    .locator('[data-testid="history-gm-narrator-raw-output-text-0"]')
    .waitFor({ state: "visible", timeout: 10_000 });
  assert.equal(
    await ui.textOf("history-gm-narrator-raw-output-text-0"),
    SCRIPTED_PROSE.opening,
    "Narrator raw output text",
  );
  await narratorRawDetails.locator("summary").click();
  assert.equal(await narratorRawDetails.getAttribute("open"), null, "Narrator raw output collapses again");
  assert.equal(
    await element.locator('[data-testid="history-gm-plan-raw-output"]').getAttribute("open"),
    null,
    "Plan raw output is collapsed",
  );
  assert.equal(
    await element.locator('[data-testid="history-gm-records-raw-output"]').getAttribute("open"),
    null,
    "Records raw output is collapsed",
  );

  const correctionEntry = element.locator(`[data-testid="history-entry-${correctionTurnId}"]`).first();
  await correctionEntry.click();
  await element
    .locator('[data-testid="history-turn-correction-edits"]')
    .waitFor({ state: "visible", timeout: 15_000 });
  assert.equal(
    ((await element.locator('[data-testid="history-turn-correction-edits"]').textContent()) ?? "").trim(),
    `Nerissa Vale: Summary: ${correctionSummary}`,
    "history correction receipt shows the record label and new value",
  );
  await element.locator('[data-testid="history-turn-gm"]').waitFor({ state: "visible", timeout: 15_000 });
  assertIso(await ui.textOf("history-gm-requested-at"), "correction history requested");
  assert.equal(await ui.textOf("history-gm-started-at"), "Not recorded", "correction history startedAt");
  assert.equal(
    await ui.textOf("history-gm-prose-ready-at"),
    "Not recorded",
    "correction history proseReadyAt",
  );
  assertIso(await ui.textOf("history-gm-created-at"), "correction history created");
  assert.equal(
    await element.locator('[data-testid="history-gm-time-to-start"]').count(),
    0,
    "correction has no time-to-start duration",
  );
  assert.equal(
    await element.locator('[data-testid="history-gm-check-decision"]').count(),
    0,
    "correction has no decision",
  );
  assert.equal(
    await element.locator('[data-testid="history-gm-records"]').count(),
    0,
    "correction has no Records step",
  );
  assert.equal(
    await element.locator('[data-testid="history-gm-narrator-no-model"]').count(),
    1,
    "correction has no Narrator model",
  );
  assert.equal(
    await ui.textOf("history-gm-plan-call-none"),
    "No story plan call for this turn.",
    "correction has no plan call",
  );
  const correctionTurnText = await element.locator('[data-testid="history-selected-turn"]').innerText();
  assert.ok(correctionTurnText.includes("No check decision for this turn."), "correction GM decision text");
  assert.ok(correctionTurnText.includes("No Records step for this turn."), "correction GM Records text");
  await assertGmBlockHasNoDice(element, "correction history");
  const correctionGm = await readGmTurn(ctx, campaignId, correctionTurnId, "correction history");
  assert.equal(correctionGm.gm.checkDecision, null, "correction GM check decision is null");
  assert.equal(correctionGm.gm.records, null, "correction GM records is null");
  assertIso(correctionGm.gm.timing?.requestedAt, "correction GM requestedAt");
  assert.equal(correctionGm.gm.timing?.startedAt, null, "correction GM startedAt is null");
  assert.equal(correctionGm.gm.timing?.proseReadyAt, null, "correction GM proseReadyAt is null");

  await siblingEntry.click();
  await element
    .locator('[data-testid="history-turn-story"]')
    .filter({ hasText: "The tower stair is cold under your hand." })
    .waitFor({ state: "visible", timeout: 15_000 });
  await ui.capture("platform-history.png", '[data-testid="history-path"]', {
    block: "center",
    mustBeVisible: ['[data-testid="history-path"]'],
  });

  // Previous version moves the head to the old target version.
  const previousButton = element.locator('[data-testid="history-previous-version"]');
  await ui.waitEnabled(previousButton, "Previous version button is enabled", 30_000);
  assert.equal(await previousButton.getAttribute("data-turn-id"), targetTurnId, "previous version target");
  const previousCallsBefore = provider.totalCalls();
  await previousButton.click();
  await waitForCampaignDetail(
    ctx,
    campaignId,
    (detail) =>
      detail.progress?.headTurnId === targetTurnId &&
      detail.progress?.headRequestId === targetRequestId &&
      detail.progress?.inflightJobId === null,
    "Previous version head",
  );
  assert.equal(provider.totalCalls(), previousCallsBefore, "Previous version made no provider call");
  await element
    .locator('[data-testid="history-turn-story"]')
    .filter({ hasText: "At the foot of the tower stair" })
    .waitFor({ state: "visible", timeout: 15_000 });
  await element.locator('[data-testid="history-turn-gm"]').waitFor({ state: "visible", timeout: 15_000 });
  await assertHistoryGmTiming(element, ui, "target");
  const targetGm = await readGmTurn(ctx, campaignId, targetTurnId, "target");
  assert.equal(await ui.textOf("history-gm-check-decision-status"), "Check called", "target decision status");
  const targetDecisionModel = await element
    .locator('[data-testid="history-gm-check-decision-model"]')
    .innerText();
  assert.ok(targetDecisionModel.includes(SCRIPTED_MODEL_ID), "target decision model name");
  assert.ok(targetDecisionModel.includes("Latency"), "target decision latency");
  assert.ok(targetDecisionModel.includes("Prompt characters"), "target decision prompt characters row");
  assert.ok(targetDecisionModel.includes("Provider prompt tokens"), "target decision provider tokens row");
  assert.ok(targetDecisionModel.includes("No repair"), "target decision repair flag");
  await assertGmModelSize(
    ui,
    "history-gm-check-decision-model",
    targetGm.gm.checkDecision.model,
    "target Check decision",
  );
  await assertGmModelSize(ui, "history-gm-narrator-model", targetGm.gm.model, "target Narrator");
  assert.equal(
    await ui.textOf("history-gm-plan-call-none"),
    "No story plan call for this turn.",
    "target has no plan call",
  );
  assert.equal(await ui.textOf("history-gm-records-status"), "Records updated", "target Records status");
  const targetRecordsModel = await element.locator('[data-testid="history-gm-records-model"]').innerText();
  assert.ok(targetRecordsModel.includes(SCRIPTED_MODEL_ID), "target Records model name");
  await assertGmModelSize(ui, "history-gm-records-model", targetGm.gm.records.model, "target Records");
  await assertGmBlockHasNoDice(element, "target");
  assert.equal(
    await element.locator('[data-testid="history-turn-check"]').isVisible(),
    true,
    "target shows the public check offer",
  );
  assertIso(targetGm.gm.timing?.requestedAt, "target requestedAt");
  assertIso(targetGm.gm.timing?.startedAt, "target startedAt");
  assertIso(targetGm.gm.timing?.proseReadyAt, "target proseReadyAt");
  assert.equal(targetGm.gm.checkDecision?.status, "check", "target GM decision status");
  assert.equal(targetGm.gm.checkDecision?.model?.modelName, SCRIPTED_MODEL_ID, "target GM decision model");
  assert.equal(
    targetGm.gm.checkDecision.model.rawOutputs[0].attempt,
    "first",
    "target GM decision raw output captured",
  );
  assert.equal(
    await element.locator('[data-testid="history-gm-check-decision-raw-output"]').getAttribute("open"),
    null,
    "Check decision raw output is collapsed",
  );
  assert.equal(targetGm.gm.records?.status, "applied", "target GM records status");
  assert.equal(targetGm.gm.records?.model?.modelName, SCRIPTED_MODEL_ID, "target GM records model");
  assert.deepEqual(
    targetGm.turn.stateAfter?.pendingCheck,
    expectedPublicCheck,
    "target GM view keeps the public pending check view",
  );
  assertNoHiddenKeys(targetGm.turn.stateAfter?.pendingCheck, HIDDEN_CHECK_KEYS, "target GM pending check");

  // Save point load moves the head to the opening turn.
  const loadButton = element.locator(`[data-testid="savepoint-load-${savePointId}"]`);
  await ui.waitEnabled(loadButton, "Save point Load button is enabled", 20_000);
  const loadCallsBefore = provider.totalCalls();
  await loadButton.click();
  await waitForCampaignDetail(
    ctx,
    campaignId,
    (detail) =>
      detail.progress?.headTurnId === openingTurnId &&
      detail.progress?.headRequestId === openingRequestId &&
      detail.progress?.inflightJobId === null,
    "save point load head",
  );
  assert.equal(provider.totalCalls(), loadCallsBefore, "save point load made no provider call");
  await waitForCondition(
    async () =>
      (await element
        .locator(`[data-testid="history-entry-${openingTurnId}"]`)
        .first()
        .getAttribute("aria-current")) === "true",
    20_000,
    "History marked the loaded save point head as current",
  );

  // The imported fixture campaign shows its stored pitch history in GM notes.
  // The GM pitch-history row and the Menu navigation acceptance run on an
  // independent fixture campaign imported through the real API, not on another
  // flow's campaign. The fixture carries one pitch history version whose pitch
  // equals the saved opening plan, empty notes (rendered as "First pitch"),
  // the scripted model name, and a stored raw output.
  const pitchFixture = await ctx.phase(
    "fixture-import",
    "Import the independent pitch-history fixture campaign",
    async () => {
      const built = buildPitchHistoryFixture();
      const imported = await importFixtureEnvelope(ctx, built.envelope, {
        label: "pitch-history fixture",
        connectionIds: { narratorConnectionId: connection.id },
      });
      return { campaignId: imported.campaignId, title: built.meta.title, pitch: built.meta.pitch };
    },
  );
  ctx.assertions?.record("history.fixture_import", "pass");
  const storyCampaignId = pitchFixture.campaignId;
  await openActiveCampaign(page, storyCampaignId);
  await browserProof.openCampaignTab(page, "people");
  const storyGmToggle = element.locator('[data-testid="gm-notes-toggle"]');
  if ((await storyGmToggle.getAttribute("aria-pressed")) !== "true") {
    await storyGmToggle.click();
  }
  await waitForCondition(
    async () => (await element.locator('[data-testid="campaign-pitch-history"]').count()) === 1,
    15_000,
    "GM notes show the pitch history block",
  );
  const campaignPitchHistory = element.locator('[data-testid="campaign-pitch-history"]');
  await campaignPitchHistory.locator("summary").first().click();
  await waitForCondition(
    async () => await campaignPitchHistory.evaluate((node) => node.open),
    5_000,
    "GM pitch history opens",
  );
  await element
    .locator('[data-testid="campaign-pitch-history-version-1"]')
    .waitFor({ state: "visible", timeout: 10_000 });
  assert.equal(
    await ui.textOf("campaign-pitch-history-notes-1"),
    "First pitch",
    "GM pitch history marks the first pitch",
  );
  assert.equal(
    await element.locator('[data-testid="campaign-pitch-history-opening-1"]').count(),
    1,
    "GM pitch history marks the opening pitch",
  );
  assert.equal(
    await element.locator('[data-testid="campaign-pitch-history-raw-1"]').count(),
    1,
    "GM pitch history keeps the collapsed raw output",
  );
  const gmPitchHistoryText = await campaignPitchHistory.innerText();
  assert.ok(gmPitchHistoryText.includes("Version 1"), "GM pitch history shows version 1");
  assert.ok(gmPitchHistoryText.includes("Opening pitch"), "GM pitch history marks the opening pitch");
  assert.ok(
    (await ui.textOf("campaign-pitch-history-model-1")).includes(SCRIPTED_MODEL_ID),
    "GM pitch history shows the pitch model",
  );
  const storyPitchHistory = await ctx.api(
    `/api/tavola/campaigns/${encodeURIComponent(storyCampaignId)}/plans`,
  );
  assert.equal(storyPitchHistory.status, 200, "fixture plans route status for pitch history");
  assert.equal(
    storyPitchHistory.json?.pitchHistory?.length,
    1,
    "fixture campaign stores one pitch history row",
  );
  assert.equal(
    storyPitchHistory.json.pitchHistory[0].pitch,
    (await ui.textOf("campaign-pitch-history-pitch-1")).trim(),
    "GM pitch history shows the stored pitch text",
  );

  // ---- Menu navigation acceptance (desktop, fixture campaign) ----
  // The fixture campaign is open in the Records people section with GM notes on.
  const callsBeforeMenuAcceptance = provider.totalCalls();

  // Every Records inner section opens from the switch and keeps GM data on.
  for (const section of ["quests", "world", "facts", "people"]) {
    await element.locator(`[data-testid="records-${section}"]`).click();
    await element
      .locator(`[data-testid="campaign-${section}"]`)
      .waitFor({ state: "visible", timeout: 10_000 });
    assert.equal(
      await element.locator(`[data-testid="records-${section}"]`).getAttribute("aria-pressed"),
      "true",
      `Records ${section} switch is pressed`,
    );
    assert.equal(
      await element.locator('[data-testid="gm-notes-toggle"]').getAttribute("aria-pressed"),
      "true",
      `GM notes stay on in Records ${section}`,
    );
  }

  // Back to the story returns to the play view.
  await element.locator('[data-testid="subview-back"]').click();
  await element.locator('[data-testid="play-turn"]').waitFor({ state: "visible", timeout: 15_000 });
  const storyScroller = element.locator('[data-testid="story-scroll"]');
  await storyScroller.waitFor({ state: "visible", timeout: 15_000 });

  // Focus a control inside the story without moving the reading position,
  // then park the reading position at a non-top, non-bottom offset.
  const headCopyButton = element.locator('[data-testid="copy-turn-button"]');
  await headCopyButton.evaluate((node) => node.focus({ preventScroll: true }));
  assert.equal(
    await headCopyButton.evaluate((node) => node.getRootNode()?.activeElement === node),
    true,
    "story control focused before leaving for a subview",
  );
  const parkedTarget = await storyScroller.evaluate((node) => {
    const max = node.scrollHeight - node.clientHeight;
    return Math.round(max / 2);
  });
  assert.ok(parkedTarget > 0, "story scroller has a scrollable range");
  await storyScroller.evaluate((node, target) => {
    node.scrollTop = target;
  }, parkedTarget);
  await waitForCondition(
    async () => (await storyScroller.evaluate((node) => node.scrollTop)) > 0,
    5_000,
    "reading position parked off the top",
  );
  const parked = await storyScroller.evaluate((node) => ({
    actual: node.scrollTop,
    max: node.scrollHeight - node.clientHeight,
  }));
  assert.ok(
    parked.actual > 0 && parked.actual < parked.max,
    `reading position parked mid-story: ${JSON.stringify(parked)}`,
  );

  // Menu > History opens the History subview with no model call.
  await element.locator('[data-testid="menu-button"]').click();
  await element.locator('[data-testid="menu-panel"]').waitFor({ state: "visible", timeout: 10_000 });
  await element.locator('[data-testid="menu-history"]').click();
  await element.locator('[data-testid="history-screen"]').waitFor({ state: "visible", timeout: 10_000 });

  // Back to the story restores the parked reading position and the focused
  // story control.
  await element.locator('[data-testid="subview-back"]').click();
  await storyScroller.waitFor({ state: "visible", timeout: 15_000 });
  await waitForCondition(
    async () => Math.abs((await storyScroller.evaluate((node) => node.scrollTop)) - parked.actual) <= 2,
    5_000,
    "Back to the story restores the reading position",
  );
  assert.equal(
    await headCopyButton.evaluate((node) => node.getRootNode()?.activeElement === node),
    true,
    "Back to the story restores focus to the story control",
  );

  // Records inner-section changes do not disturb the captured return state:
  // park again, open Records, switch sections, then Back restores the same
  // position.
  const parkedAgainTarget = await storyScroller.evaluate((node) => {
    const max = node.scrollHeight - node.clientHeight;
    return Math.round(max / 3);
  });
  await storyScroller.evaluate((node, target) => {
    node.scrollTop = target;
  }, parkedAgainTarget);
  await waitForCondition(
    async () => (await storyScroller.evaluate((node) => node.scrollTop)) > 0,
    5_000,
    "reading position parked again off the top",
  );
  const parkedAgain = await storyScroller.evaluate((node) => ({ actual: node.scrollTop }));
  await element.locator('[data-testid="menu-button"]').click();
  await element.locator('[data-testid="menu-panel"]').waitFor({ state: "visible", timeout: 10_000 });
  await element.locator('[data-testid="menu-records"]').click();
  await element.locator('[data-testid="records-switch"]').waitFor({ state: "visible", timeout: 10_000 });
  await element.locator('[data-testid="records-world"]').click();
  await element.locator('[data-testid="campaign-world"]').waitFor({ state: "visible", timeout: 10_000 });
  await element.locator('[data-testid="records-facts"]').click();
  await element.locator('[data-testid="campaign-facts"]').waitFor({ state: "visible", timeout: 10_000 });
  await element.locator('[data-testid="subview-back"]').click();
  await storyScroller.waitFor({ state: "visible", timeout: 15_000 });
  await waitForCondition(
    async () => Math.abs((await storyScroller.evaluate((node) => node.scrollTop)) - parkedAgain.actual) <= 2,
    5_000,
    "Back to the story after Records section switches restores the reading position",
  );

  // Menu > Campaign settings opens the settings subview and Back returns.
  await element.locator('[data-testid="menu-button"]').click();
  await element.locator('[data-testid="menu-panel"]').waitFor({ state: "visible", timeout: 10_000 });
  await element.locator('[data-testid="menu-settings"]').click();
  await element.locator('[data-testid="settings-screen"]').waitFor({ state: "visible", timeout: 10_000 });
  await element.locator('[data-testid="subview-back"]').click();
  await element.locator('[data-testid="play-turn"]').waitFor({ state: "visible", timeout: 15_000 });

  // Menu keyboard route: Enter opens the drawer, initial focus lands inside,
  // Tab wraps inside the drawer, Escape closes and restores focus to Menu.
  const menuButton = element.locator('[data-testid="menu-button"]');
  await menuButton.focus();
  await page.keyboard.press("Enter");
  const menuDrawer = element.locator('[data-testid="play-drawer"]');
  await menuDrawer.waitFor({ state: "visible", timeout: 10_000 });
  const drawerContainsFocus = () =>
    menuDrawer.evaluate((node) => {
      const root = node.getRootNode();
      const active = root?.activeElement;
      return Boolean(active && node.contains(active));
    });
  assert.equal(await drawerContainsFocus(), true, "Menu drawer contains focus after keyboard open");
  for (let index = 0; index < 8; index += 1) {
    await page.keyboard.press("Tab");
    assert.equal(await drawerContainsFocus(), true, `Menu drawer keeps focus contained on Tab ${index + 1}`);
  }
  await page.keyboard.press("Escape");
  await menuDrawer.waitFor({ state: "detached", timeout: 10_000 });
  assert.equal(
    await menuButton.evaluate((node) => node.getRootNode()?.activeElement === node),
    true,
    "Menu Escape restores focus to the Menu button",
  );

  // All campaigns keeps the composer draft: type, leave through Menu > All
  // campaigns, reopen the campaign, and the draft text is still there.
  const draftText = "Draft kept across All campaigns navigation";
  await element.locator('[data-testid="composer-text"]').fill(draftText);
  await element.locator('[data-testid="menu-button"]').click();
  await element.locator('[data-testid="menu-panel"]').waitFor({ state: "visible", timeout: 10_000 });
  await element.locator('[data-testid="menu-campaigns"]').click();
  await browserProof.waitForList(page);
  await openActiveCampaign(page, storyCampaignId);
  await element.locator('[data-testid="play-turn"]').waitFor({ state: "visible", timeout: 15_000 });
  assert.equal(
    await element.locator('[data-testid="composer-text"]').inputValue(),
    draftText,
    "All campaigns keeps the composer draft",
  );
  // Clear the draft so later steps see a clean composer.
  await element.locator('[data-testid="composer-text"]').fill("");

  assert.equal(
    provider.totalCalls(),
    callsBeforeMenuAcceptance,
    "Menu navigation and Records section switches made no model calls",
  );

  const providerSummary = provider.summary();

  // Record high-level required assertion outcomes. Each ID corresponds to a
  // major proof area verified by the assertions above; reaching this point
  // means every node:assert check in that area passed.
  ctx.assertions?.record("history.typed_pitch_opening", "pass");
  ctx.assertions?.record("history.save_point", "pass");
  ctx.assertions?.record("history.regeneration", "pass");
  ctx.assertions?.record("history.gm_data_block", "pass");
  ctx.assertions?.record("history.version_navigation", "pass");
  ctx.assertions?.record("history.turn_notes", "pass");

  return {
    summary:
      "Manual Start with a typed Story pitch saved the exact pitch and opened with Plan, Narrator, and Records calls and no Pitch call. History stored one save point at the opening head. A decided check target showed a pending check. A no-model correction copied the pending check. History regeneration created a sibling with new prose that kept the target check and made no Plan, Replan, or Check decision call. The History GM block showed timing, the Story plan call, Narrator, Check decision, and Records prompt character sizes, estimated prompt token limits per attempt, prompt cuts, and provider prompt tokens separately without pre-rolled dice. Each call showed its raw model output in a collapsed section. Previous version and save-point load moved the head without provider calls. GM notes on the imported fixture campaign showed its stored pitch history row with the opening pitch marker, first-pitch notes, the scripted model name, and raw output.",
    connection: { displayName: connection.displayName, model: SCRIPTED_MODEL_ID },
    campaignId,
    campaignTitle,
    pitch: {
      typed: typedPitch,
      authoredMarked: true,
      noPitchCall: true,
      savedOnCreate: true,
    },
    opening: {
      turnId: openingTurnId,
      requestId: openingRequestId,
      jobId: openingJobId,
      storyPoint: 1,
      planCall: {
        status: openingGm.gm.planCall.status,
        trigger: openingGm.gm.planCall.trigger,
        promptCharacters: openingGm.gm.planCall.model.promptCharacters,
      },
      narratorPromptCharacters: openingGm.gm.model.promptCharacters,
      recordsPromptCharacters: openingGm.gm.records.model.promptCharacters,
      providerCalls: openingCalls.map((call) => ({
        callKind: call.callKind,
        scenario: call.scenario,
        outcome: call.outcome,
      })),
    },
    savePoint: {
      id: savePointId,
      name: savePointName,
      turnId: openingTurnId,
    },
    target: {
      turnId: targetTurnId,
      requestId: targetRequestId,
      jobId: targetJobId,
      storyPoint: 2,
      checkId: targetCheckId,
      tierLabel: "Hard",
      publicCheck: expectedPublicCheck,
      providerCalls: targetCalls.map((call) => ({
        callKind: call.callKind,
        scenario: call.scenario,
        outcome: call.outcome,
      })),
    },
    correction: {
      turnId: correctionTurnId,
      requestId: correctionRequestId,
      providerCalls: 0,
      storyPoint: 2,
      modelNull: true,
      copiedPendingCheck: true,
    },
    regeneration: {
      turnId: siblingTurnId,
      requestId: regenerateRequestId,
      jobId: regenerateJobId,
      copiedCheckInPrompt: true,
      pendingCheckEqual: true,
      newProse: true,
      decisionCallsUnchanged: true,
      planCallsUnchanged: true,
      replanCallsUnchanged: true,
      oldTargetReadable: true,
      providerCalls: regenerateCalls.map((call) => ({
        callKind: call.callKind,
        scenario: call.scenario,
        kindIndex: call.kindIndex,
        outcome: call.outcome,
      })),
    },
    gmData: {
      timingShown: true,
      planCallShown: true,
      narratorModelMetricsShown: true,
      checkDecisionModelMetricsShown: true,
      recordsModelMetricsShown: true,
      promptCharactersShownPerModel: true,
      promptTokenBudgetShownPerModel: true,
      promptCutsShownPerModel: true,
      providerPromptTokensSeparate: true,
      copiedDecisionShown: true,
      openingHasNoDecision: true,
      correctionHasNoModelOrRecords: true,
      noPreRolledDice: true,
      rawOutputShownPerCall: true,
      rawOutputCollapsedByDefault: true,
    },
    gmPitchHistory: {
      campaignId: storyCampaignId,
      rows: 1,
      openingPitchMarked: true,
      firstPitchNotesShown: true,
      rawOutputShown: true,
    },
    previousVersion: {
      toHead: targetTurnId,
      providerCalls: 0,
    },
    savePointLoad: {
      savePointId,
      toHead: openingTurnId,
      providerCalls: 0,
    },
    providerCalls: providerSummary,
    providerCallSequence: provider.callsSince(providerStart).map((call) => ({
      callKind: call.callKind,
      scenario: call.scenario,
      kindIndex: call.kindIndex,
      isRepair: call.isRepair,
      outcome: call.outcome,
    })),
    screenshotChecks: ui.screenshotChecks,
    screenshots: ui.screenshots,
  };
}
