import assert from "node:assert/strict";
import * as browserProof from "../browser-proof.mjs";
import { SCRIPTED_MARKERS, SCRIPTED_MODEL_ID, SCRIPTED_TRY_ROLL_OFFERS } from "../scripted-provider.mjs";
import { checkIdFor, publicCheckView, rollCheck } from "../../../src/core/check.ts";
import { deriveRngKey } from "../../../src/server/identity.ts";
import { sha256Hex } from "../support.mjs";
import {
  assertNoHiddenKeys,
  createUiHelpers,
  ensureBrowserPage,
  ensureScriptedProviderAndConnection,
  readRawCampaignSeed,
  waitForCampaignDetail,
  waitForCondition,
} from "./shared.mjs";

const HIDDEN_CHECK_KEYS = ["dice", "total", "band", "result"];

export async function runHistoryStep(ctx) {
  const page = await ensureBrowserPage(ctx);
  const ui = createUiHelpers(ctx, page);
  const { element } = ui;
  const connection = await ensureScriptedProviderAndConnection(ctx);
  const provider = ctx.scriptedProvider;

  await browserProof.reloadTavola(page);
  await browserProof.waitForTavolaScreen(page);
  await browserProof.backToCampaigns(page);
  await browserProof.newCampaignViaUi(page);

  const campaignTitle = "The Lantern Tower History";
  const campaignPremise = `A fogbound harbor waits beneath a dark lantern tower while the tide climbs the quay. ${SCRIPTED_MARKERS.opening}`;
  await browserProof.fillSetupFields(page, {
    title: campaignTitle,
    premise: campaignPremise,
    tone: "tense and watchful",
    writingDirections: "Keep the harbor tide and the lantern tower in clear view.",
    playerName: "Mara",
    playerDescription: "A ferry pilot with a brass harbor key and a steady hand.",
    contentBoundaries: "Stormbound harbor mystery.\n\nNo graphic injury.",
  });
  const picked = await browserProof.selectConnectionViaUi(page, connection.displayName);
  assert.equal(picked.connectionText, SCRIPTED_MODEL_ID, "history Connection model selected");
  const started = await browserProof.startCampaignViaUi(page);
  const campaignId = started.createBody.campaign.id;
  const openingTurnId = started.openingBody.turnId;
  const openingRequestId = started.openingBody.requestId;
  const openingJobId = started.openingBody.jobId;
  assert.match(campaignId, /^tavola:campaign:/u, "history campaign id");
  assert.ok(typeof openingTurnId === "string" && openingTurnId.length > 0, "history opening turn id");
  await browserProof.waitForPlay(page);
  await element.locator('[data-testid="choice-0"]').waitFor({ state: "visible", timeout: 30_000 });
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
  const seed = await readRawCampaignSeed(ctx, campaignId);

  // Add one save point at the opening head through the History UI.
  await element.locator('[data-testid="tab-history"]').click();
  await element.locator('[data-testid="history-screen"]').waitFor({ state: "visible", timeout: 15_000 });
  await element.locator('[data-testid="history-loading"]').waitFor({ state: "detached", timeout: 15_000 });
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

  await element.locator('[data-testid="tab-play"]').click();
  await element.locator('[data-testid="composer-send"]').waitFor({ state: "visible", timeout: 15_000 });

  // Try target: one check offer from the selected canned set.
  const targetText = `Cross the flooded stair to the lantern tower. ${SCRIPTED_MARKERS.historyTry}`;
  const targetUi = await browserProof.sendActViaUi(page, { kind: "try", text: targetText });
  const targetTurnId = targetUi.body.turnId;
  const targetRequestId = targetUi.body.requestId;
  const targetJobId = targetUi.body.jobId;
  assert.ok(typeof targetTurnId === "string" && targetTurnId.length > 0, "target turn id");
  assert.equal(targetUi.requestBody?.expectedHeadRequestId, openingRequestId, "target expected head");
  assert.deepEqual(targetUi.requestBody?.action, { kind: "try", text: targetText }, "target action");
  const targetStoryPoint = openingDetail.headTurn.storyPoint + 1;
  const targetRngKey = deriveRngKey(seed, targetTurnId);
  const targetCheckId = checkIdFor(targetStoryPoint, targetRngKey);
  const historyOffer = SCRIPTED_TRY_ROLL_OFFERS.find(
    (offer) => rollCheck({ seed, checkId: targetCheckId, offer, sha256: sha256Hex }).band === "miss",
  );
  assert.ok(historyOffer, "a canned Try offer yields a Miss for the history target");
  const expectedTargetResult = rollCheck({
    seed,
    checkId: targetCheckId,
    offer: historyOffer,
    sha256: sha256Hex,
  });
  provider.provideCheckOffer("historyTry", historyOffer);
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
  assert.equal(targetDetail.headTurn?.storyPoint, targetStoryPoint, "target story point");
  assert.deepEqual(targetDetail.headTurn?.action, { kind: "try", text: targetText }, "target action");
  const targetCalls = provider.callsForScenario("historyTry");
  assert.equal(targetCalls.length, 1, "target made one provider call");
  assert.equal(targetCalls[0].outcome, "completed", "target provider call completed");

  const targetTurnResponse = await ctx.api(
    `/api/tavola/campaigns/${encodeURIComponent(campaignId)}/turns/${encodeURIComponent(targetTurnId)}`,
  );
  assert.equal(targetTurnResponse.status, 200, "target turn view status");
  const targetView = targetTurnResponse.json?.turn;
  const expectedPublicCheck = publicCheckView({
    id: targetCheckId,
    offer: historyOffer,
    rulesVersion: 1,
  });
  assert.deepEqual(
    targetView?.stateAfter?.pendingCheck,
    expectedPublicCheck,
    "target public pending check matches the public view",
  );
  assertNoHiddenKeys(targetView, HIDDEN_CHECK_KEYS, "target turn view");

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
  assert.equal(correctionDetail.headTurn?.storyPoint, targetStoryPoint, "correction story point");
  const correctionTurnResponse = await ctx.api(
    `/api/tavola/campaigns/${encodeURIComponent(campaignId)}/turns/${encodeURIComponent(correctionTurnId)}`,
  );
  assert.equal(correctionTurnResponse.status, 200, "correction turn view status");
  const correctionView = correctionTurnResponse.json?.turn;
  assert.equal(correctionView?.model, null, "correction model is null");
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

  // Regenerate the target through History. The sibling copies the stored check.
  await element.locator('[data-testid="tab-history"]').click();
  await element.locator('[data-testid="history-screen"]').waitFor({ state: "visible", timeout: 15_000 });
  await element.locator('[data-testid="history-loading"]').waitFor({ state: "detached", timeout: 15_000 });
  const targetEntry = element.locator(`[data-testid="history-entry-${targetTurnId}"]`);
  await targetEntry.waitFor({ state: "visible", timeout: 20_000 });
  await targetEntry.click();
  await element
    .locator('[data-testid="history-turn-action"]')
    .filter({ hasText: targetText })
    .waitFor({ state: "visible", timeout: 15_000 });
  const regenerateButton = element.locator('[data-testid="history-regenerate"]');
  await ui.waitEnabled(regenerateButton, "History Regenerate button is enabled");
  await regenerateButton.click();
  await element
    .locator('[data-testid="history-regenerate-confirm-panel"]')
    .waitFor({ state: "visible", timeout: 10_000 });
  const regenerateCallsBefore = provider.totalCalls();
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
  assert.equal(regenerateRequest?.targetTurnId, targetTurnId, "UI regenerate targets the Try turn");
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
  const regenerateCalls = provider.callsForScenario("historyRegenerate");
  assert.equal(regenerateCalls.length, 1, "history regeneration made one provider call");
  assert.equal(regenerateCalls[0].outcome, "completed", "history regeneration provider call completed");
  assert.deepEqual(
    regenerateCalls[0].signals?.regenerationFacts?.copiedCheck,
    historyOffer,
    "regeneration prompt copied the target check offer",
  );
  const siblingTurnResponse = await ctx.api(
    `/api/tavola/campaigns/${encodeURIComponent(campaignId)}/turns/${encodeURIComponent(siblingTurnId)}`,
  );
  assert.equal(siblingTurnResponse.status, 200, "sibling turn view status");
  const siblingView = siblingTurnResponse.json?.turn;
  assert.equal(siblingView?.kind, "act", "sibling kind");
  assert.equal(siblingView?.parentId, openingTurnId, "sibling parent is the opening");
  assert.equal(siblingView?.storyPoint, targetStoryPoint, "sibling story point");
  assert.deepEqual(siblingView?.action, { kind: "try", text: targetText }, "sibling action");
  assert.deepEqual(
    siblingView?.stateAfter?.pendingCheck,
    expectedPublicCheck,
    "sibling copies the target pending check",
  );
  const siblingNoticeCodes = (siblingView?.notices ?? []).map((entry) => entry.code);
  assert.equal(
    siblingNoticeCodes.includes("regenerate_check_ignored"),
    true,
    "sibling records the ignored conflicting model check",
  );
  assertNoHiddenKeys(siblingView, HIDDEN_CHECK_KEYS, "sibling turn view");
  const oldTargetRead = await ctx.api(
    `/api/tavola/campaigns/${encodeURIComponent(campaignId)}/turns/${encodeURIComponent(targetTurnId)}`,
  );
  assert.equal(oldTargetRead.status, 200, "old target turn remains readable");

  await element.locator(`[data-testid="history-entry-${siblingTurnId}"]`).waitFor({
    state: "visible",
    timeout: 20_000,
  });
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
        .getAttribute("aria-current")) === "true",
    20_000,
    "History marked the loaded save point head as current",
  );

  const providerSummary = provider.summary();
  return {
    summary:
      "A fresh scripted campaign opened and stored one save point at the opening head. A Try turn showed a stored check. A no-model correction copied the pending check. History regeneration created a sibling that kept the target check and recorded the ignored model check. Previous version and save-point load moved the head without provider calls.",
    connection: { displayName: connection.displayName, model: SCRIPTED_MODEL_ID },
    campaignId,
    campaignTitle,
    opening: {
      turnId: openingTurnId,
      requestId: openingRequestId,
      jobId: openingJobId,
      storyPoint: 1,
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
      storyPoint: targetStoryPoint,
      checkId: targetCheckId,
      publicCheck: expectedPublicCheck,
      expectedBand: expectedTargetResult.band,
      providerCalls: targetCalls.length,
    },
    correction: {
      turnId: correctionTurnId,
      requestId: correctionRequestId,
      providerCalls: 0,
      storyPoint: targetStoryPoint,
      modelNull: true,
      copiedPendingCheck: true,
    },
    regeneration: {
      turnId: siblingTurnId,
      requestId: regenerateRequestId,
      jobId: regenerateJobId,
      copiedCheckInPrompt: true,
      pendingCheckEqual: true,
      ignoredConflictNotice: true,
      oldTargetReadable: true,
      providerCalls: regenerateCalls.length,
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
    screenshotChecks: ui.screenshotChecks,
    screenshots: ui.screenshots,
  };
}
