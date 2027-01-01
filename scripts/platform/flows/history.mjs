import assert from "node:assert/strict";
import * as browserProof from "../browser-proof.mjs";
import { SCRIPTED_MARKERS, SCRIPTED_MODEL_ID, SCRIPTED_PROSE } from "../scripted-provider.mjs";
import { checkIdFor } from "../../../src/core/check.ts";
import { deriveRngKey } from "../../../src/server/identity.ts";
import { sha256Hex } from "../support.mjs";
import {
  assertIso,
  assertScriptedCallKinds,
  createUiHelpers,
  ensureBrowserPage,
  ensureEngineHome,
  ensureScriptedProviderAndConnection,
  openActiveCampaign,
  readGmTurn,
  readRawCampaignSeed,
  waitForCampaignDetail,
  waitForCondition,
} from "./shared.mjs";
import { buildPitchHistoryFixture } from "./fixtures.mjs";
import { importFixtureEnvelope } from "./fixture-kit.mjs";

// History checks turn metadata and GM turn blocks on normal turn views. Story also checks world snapshot internals.

function promptCharactersText(characters) {
  return `${characters} characters (UTF-16 units; about ${Math.ceil(characters / 4)} tokens)`;
}

async function assertGmModelCard(ui, testId, label) {
  const card = ui.element.locator(`[data-testid="${testId}"]`);
  await card.waitFor({ state: "visible", timeout: 15_000 });
  const text = await card.innerText();
  // Presence wiring only. The exact character, token-budget, and cuts text is
  // pinned in tests/client.test.mjs (formatPromptCharacters,
  // formatPromptTokenBudget, formatPromptCuts, gmModelDisplay) and the
  // per-call metric values in tests/m3-flow-host.test.mjs,
  // tests/turns-host.test.mjs, and tests/redaction-host.test.mjs, so the
  // browser proves each call kind's block renders its rows instead of
  // re-deriving the arithmetic here.
  assert.ok(text.includes("Prompt characters"), `${label} has a characters row`);
  assert.ok(text.includes("Estimated prompt token limit (per attempt)"), `${label} has a token limit row`);
  assert.ok(text.includes("Prompt cuts"), `${label} has a prompt cuts row`);
  assert.ok(text.includes("Provider prompt tokens"), `${label} has a provider tokens row`);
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
  const targetCheckId = checkIdFor(2, deriveRngKey(seed, targetTurnId));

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

  // History GM data block: timing, check decision, Records metrics, and no pre-rolled dice.
  const siblingEntry = element.locator(`[data-testid="history-entry-${siblingTurnId}"]`).first();
  await siblingEntry.waitFor({ state: "visible", timeout: 20_000 });
  await siblingEntry.click();
  await element
    .locator('[data-testid="history-turn-story"]')
    .filter({ hasText: "The tower stair is cold under your hand." })
    .waitFor({ state: "visible", timeout: 15_000 });
  await element.locator('[data-testid="history-turn-gm"]').waitFor({ state: "visible", timeout: 15_000 });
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
  // The GM turn route data for this entry (decision status, null model, null
  // plan call, records status, timing, pending-check redaction) is pinned in
  // tests/turns-host.test.mjs and tests/redaction-host.test.mjs.
  await assertGmModelCard(ui, "history-gm-records-model", "sibling Records");
  await assertGmModelCard(ui, "history-gm-narrator-model", "sibling Narrator");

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
  await assertGmModelCard(ui, "history-gm-plan-model", "opening Plan");
  await assertGmModelCard(ui, "history-gm-narrator-model", "opening Narrator");
  // One exact wiring smoke: the rendered characters text equals the client
  // formatter applied to the stored metric (the formatter itself is pinned in
  // tests/client.test.mjs).
  assert.equal(
    await ui.textOf("history-gm-narrator-model-characters"),
    promptCharactersText(openingGm.gm.model.promptCharacters),
    "opening Narrator prompt character text matches the stored metric",
  );
  await assertGmModelCard(ui, "history-gm-records-model", "opening Records");
  // The prompt token budget arithmetic (Plan cap vs Narrator budget) is pinned
  // in tests/core.test.mjs and tests/m3-flow-host.test.mjs.
  assert.equal(
    await ui.textOf("history-gm-records-status"),
    "Records updated",
    "opening history records status",
  );
  const openingRecordsModel = await element.locator('[data-testid="history-gm-records-model"]').innerText();
  assert.ok(openingRecordsModel.includes(SCRIPTED_MODEL_ID), "opening history Records model");
  await assertGmBlockHasNoDice(element, "opening history");
  // The GM turn route fields for this entry (timing, null decision, plan call
  // status and trigger, model names, records status, prompt characters, raw
  // output attempts) are pinned in tests/turns-host.test.mjs,
  // tests/m3-flow-host.test.mjs, and tests/redaction-host.test.mjs; the read
  // above stays as the wire and redaction smoke and feeds the step summary.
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
  assert.equal(await ui.textOf("history-gm-check-decision-status"), "Check called", "target decision status");
  const targetDecisionModel = await element
    .locator('[data-testid="history-gm-check-decision-model"]')
    .innerText();
  assert.ok(targetDecisionModel.includes(SCRIPTED_MODEL_ID), "target decision model name");
  assert.ok(targetDecisionModel.includes("No repair"), "target decision repair flag");
  // The GM turn route data for this entry (timing, decision status and model,
  // raw output attempt, records status, pending-check view and redaction) is
  // pinned in tests/turns-host.test.mjs and tests/redaction-host.test.mjs.
  await assertGmModelCard(ui, "history-gm-check-decision-model", "target Check decision");
  await assertGmModelCard(ui, "history-gm-narrator-model", "target Narrator");
  assert.equal(
    await ui.textOf("history-gm-plan-call-none"),
    "No story plan call for this turn.",
    "target has no plan call",
  );
  assert.equal(await ui.textOf("history-gm-records-status"), "Records updated", "target Records status");
  const targetRecordsModel = await element.locator('[data-testid="history-gm-records-model"]').innerText();
  assert.ok(targetRecordsModel.includes(SCRIPTED_MODEL_ID), "target Records model name");
  await assertGmModelCard(ui, "history-gm-records-model", "target Records");
  await assertGmBlockHasNoDice(element, "target");
  assert.equal(
    await element.locator('[data-testid="history-turn-check"]').isVisible(),
    true,
    "target shows the public check offer",
  );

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

  return {
    summary:
      "Manual Start with a typed Story pitch saved the exact pitch and opened with Plan, Narrator, and Records calls and no Pitch call. History stored one save point at the opening head. A decided check target showed a pending check. A no-model correction copied the pending check. History regeneration created a sibling with new prose that kept the target check and made no Plan, Replan, or Check decision call. The History GM block showed timing, the Story plan call, Narrator, Check decision, and Records model cards with their prompt characters, estimated prompt token limit, prompt cuts, and provider prompt tokens rows without pre-rolled dice, with one exact characters-text wiring smoke and one raw model output disclosure opened to its stored text. Previous version and save-point load moved the head without provider calls. GM notes on the imported fixture campaign showed its stored pitch history row with the opening pitch marker, first-pitch notes, the scripted model name, and raw output.",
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
    },
    regeneration: {
      turnId: siblingTurnId,
      requestId: regenerateRequestId,
      jobId: regenerateJobId,
      newProse: true,
      decisionCallsUnchanged: true,
      planCallsUnchanged: true,
      replanCallsUnchanged: true,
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
      modelMetricRowsShownPerCallKind: true,
      oneExactCharactersTextSmoke: true,
      providerPromptTokensSeparate: true,
      copiedDecisionShown: true,
      openingHasNoDecision: true,
      noPreRolledDice: true,
      oneRawOutputDisclosure: true,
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
