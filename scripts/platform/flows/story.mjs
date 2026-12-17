import assert from "node:assert/strict";
import * as browserProof from "../browser-proof.mjs";
import {
  SCRIPTED_MARKERS,
  SCRIPTED_MODEL_ID,
  SCRIPTED_RESPONSES,
  SCRIPTED_TRY_ROLL_OFFERS,
} from "../scripted-provider.mjs";
import { bandForTotal, checkIdFor, publicCheckView, rollCheck } from "../../../src/core/check.ts";
import { deriveRngKey } from "../../../src/server/identity.ts";
import { delay, restartEngine, sha256Hex } from "../support.mjs";
import {
  assertNoHiddenKeys,
  createUiHelpers,
  ensureBrowserPage,
  ensureScriptedProviderAndConnection,
  openActiveCampaign,
  readCampaignDetail,
  readRawCampaignSeed,
  waitForCampaignDetail,
  waitForCondition,
} from "./shared.mjs";

const HIDDEN_TURN_KEYS = [
  "rngKey",
  "want",
  "nextAction",
  "goal",
  "nextMove",
  "consequence",
  "operations",
  "seed",
  "counters",
  "carriedEvents",
  "pressures",
  "pendingMove",
  "causeLog",
  "pressureId",
];
const HIDDEN_CHECK_KEYS = ["dice", "total", "band", "result"];

async function assertPublicCheckResponses(ctx, campaignId, jobId, turnId, label) {
  const responses = [
    ["detail", await ctx.api(`/api/tavola/campaigns/${encodeURIComponent(campaignId)}`)],
    [
      "turn view",
      await ctx.api(
        `/api/tavola/campaigns/${encodeURIComponent(campaignId)}/turns/${encodeURIComponent(turnId)}`,
      ),
    ],
    ["plans", await ctx.api(`/api/tavola/campaigns/${encodeURIComponent(campaignId)}/plans`)],
    ["job", await ctx.api(`/api/tavola/jobs/${encodeURIComponent(jobId)}`)],
    ["list", await ctx.api("/api/tavola/campaigns")],
  ];
  for (const [name, response] of responses) {
    assert.equal(response.status, 200, `${label} ${name} status`);
    assertNoHiddenKeys(response.json, HIDDEN_CHECK_KEYS, `${label} ${name}`);
    for (const literal of ['"dice"', '"total"', '"band"', '"result"']) {
      assert.equal(response.text.includes(literal), false, `${label} ${name} hides ${literal}`);
    }
  }
}

export async function runStoryStep(ctx) {
  const page = await ensureBrowserPage(ctx);
  const ui = createUiHelpers(ctx, page);
  const { element } = ui;
  const connection = await ensureScriptedProviderAndConnection(ctx);
  const provider = ctx.scriptedProvider;

  await browserProof.reloadTavola(page);
  await browserProof.waitForTavolaScreen(page);
  await browserProof.backToCampaigns(page);
  await browserProof.newCampaignViaUi(page);

  const openingTitle = "The Lantern Tide";
  const openingPremise = `A fogbound harbor wakes beneath a dark lantern tower. ${SCRIPTED_MARKERS.delay}`;
  await browserProof.fillSetupFields(page, {
    title: openingTitle,
    premise: openingPremise,
    tone: "tense and hopeful",
    writingDirections: "Keep the pace quick and use the harbor details.",
    playerName: "Mara",
    playerDescription: "A ferry pilot with a brass harbor key and a steady hand.",
    contentBoundaries: "Stormbound harbor mystery.\n\nNo graphic injury.",
  });
  const picked = await browserProof.selectConnectionViaUi(page, connection.displayName);
  assert.equal(picked.connectionText, SCRIPTED_MODEL_ID, "host picker shows the scripted model name");

  const callsBeforeStart = provider.totalCalls();
  const started = await browserProof.startCampaignViaUi(page);
  const campaignId = started.createBody.campaign.id;
  const openingJobId = started.openingBody.jobId;
  const openingTurnId = started.openingBody.turnId;
  const openingRequestId = started.openingBody.requestId;
  assert.match(campaignId, /^tavola:campaign:/u, "opening campaign id");
  assert.equal(started.createBody.revision, 1, "opening campaign revision after create");
  assert.ok(typeof openingJobId === "string" && openingJobId.length > 0, "opening job id");
  assert.ok(typeof openingTurnId === "string" && openingTurnId.length > 0, "opening turn id");
  assert.ok(typeof openingRequestId === "string" && openingRequestId.length > 0, "opening request id");

  const running = element.locator('[data-testid="play-running"]');
  await running.waitFor({ state: "visible", timeout: 15_000 });
  const elapsedLocator = element.locator('[data-testid="play-elapsed"]');
  await elapsedLocator.waitFor({ state: "visible", timeout: 15_000 });
  const elapsedBeforeReload = ((await elapsedLocator.textContent()) ?? "").trim();
  assert.match(elapsedBeforeReload, /^\d+:\d{2}$/u, "play elapsed time is formatted");
  const runningJob = await ctx.api(`/api/tavola/jobs/${encodeURIComponent(openingJobId)}`);
  assert.equal(runningJob.status, 200, "opening job view while running");
  assert.equal(runningJob.json?.status, "running", "opening job is running before reload");

  await browserProof.reloadTavola(page);
  await browserProof.waitForPlay(page);
  await element.locator('[data-testid="play-running"]').waitFor({ state: "visible", timeout: 15_000 });
  await elapsedLocator.waitFor({ state: "visible", timeout: 15_000 });
  const elapsedAfterReload = ((await elapsedLocator.textContent()) ?? "").trim();
  assert.match(elapsedAfterReload, /^\d+:\d{2}$/u, "play elapsed time after reload");

  await element.locator('[data-testid="play-turn"]').waitFor({ state: "visible", timeout: 40_000 });
  await element.locator('[data-testid="beats"]').waitFor({ state: "visible", timeout: 10_000 });
  const openingBeats = await element.locator('[data-testid="beats"] li').allTextContents();
  assert.ok(openingBeats.length >= 1, "UI shows at least one opening beat");
  const openingRecap = ((await element.locator('[data-testid="play-recap"]').textContent()) ?? "").trim();
  assert.ok(openingRecap.length > 0, "UI shows the opening recap");
  const openingNotices = await element.locator('[data-testid="notice"]').allTextContents();
  assert.equal(
    openingNotices.some((text) => /invalid optional expression/iu.test(text)),
    true,
    "UI shows the recovered expression notice",
  );

  const openingDetail = await waitForCampaignDetail(
    ctx,
    campaignId,
    (detail) =>
      detail.progress?.headTurnId === openingTurnId &&
      detail.headTurn?.id === openingTurnId &&
      detail.progress?.inflightJobId === null,
    "opening head",
    40_000,
  );
  assert.equal(openingDetail.state, "active", "campaign active after opening commit");
  assert.equal(openingDetail.revision, 1, "opening commit did not change the campaign revision");
  assert.equal(openingDetail.progress.nodeCount, 1, "one Progress node after opening");
  assert.equal(openingDetail.progress.headTurnId, openingTurnId, "Progress head is the opening Turn");
  assert.equal(openingDetail.progress.turnLost, null, "no turn-lost notice");
  assert.equal(openingDetail.headTurn?.kind, "opening", "opening head kind");
  assert.equal(openingDetail.headTurn?.storyPoint, 1, "opening story point");

  const turnResponse = await ctx.api(
    `/api/tavola/campaigns/${encodeURIComponent(campaignId)}/turns/${encodeURIComponent(openingTurnId)}`,
  );
  assert.equal(turnResponse.status, 200, "GET opening turn");
  const turn = turnResponse.json?.turn;
  assert.equal(turn?.kind, "opening", "turn kind");
  assert.equal(turn?.storyPoint, 1, "turn story point");
  assert.equal(turn?.requestId, openingRequestId, "turn request id");
  assert.equal(turn?.model?.modelName, SCRIPTED_MODEL_ID, "turn model name");
  assert.equal(turn?.model?.finishReason, "stop", "turn finish reason");
  assert.equal(turn?.model?.repairAttempted, false, "recoverable defect did not trigger repair");
  assert.ok(
    Array.isArray(turn?.notices) && turn.notices.some((entry) => entry.code === "expression_dropped"),
    "turn notices include the recovered expression defect",
  );
  const snapshot = turn?.stateAfter;
  assert.deepEqual(
    snapshot?.npcs?.map((entry) => entry.id),
    ["npc:1", "npc:2", "npc:3"],
    "public NPC ids",
  );
  assert.deepEqual(
    snapshot?.npcs?.map((entry) => entry.status),
    ["active", "active", "active"],
    "public NPC statuses",
  );
  assert.equal(snapshot?.quests?.length, 1, "public quest count");
  assert.equal(snapshot?.quests?.[0]?.id, "quest:1", "public quest id");
  assert.equal(snapshot?.quests?.[0]?.kind, "main", "public quest kind");
  assert.equal(snapshot?.quests?.[0]?.status, "active", "public quest status");
  assert.equal(snapshot?.facts?.length, 2, "public fact count");
  assert.equal(snapshot?.scene?.location, "The Lantern Tide harbor at low moon", "public scene location");
  assert.equal(snapshot?.pendingCheck, null, "opening view has no pending check");
  assertNoHiddenKeys(turn, HIDDEN_TURN_KEYS, "opening turn view");
  assertNoHiddenKeys(turn, HIDDEN_CHECK_KEYS, "opening turn view");
  assertNoHiddenKeys(openingDetail.headTurn, HIDDEN_TURN_KEYS, "opening detail head turn");
  assert.equal(/pressure:\d+/u.test(JSON.stringify(turn)), false, "opening turn view hides pressure ids");

  const delayCalls = provider.callsForScenario("delay");
  assert.equal(delayCalls.length, 1, "opening made one delayed provider call");
  assert.equal(delayCalls[0].outcome, "completed", "opening provider call completed");
  assert.equal(provider.totalCalls(), callsBeforeStart + 1, "opening used one provider call");

  const seed = await readRawCampaignSeed(ctx, campaignId);

  // One real Engine restart with the same opening request replay.
  const replayBody = { requestId: openingRequestId, expectedHeadRequestId: null };
  const callsAfterOpening = provider.totalCalls();
  const restart = await restartEngine(ctx.engineBase, ctx.engineProcess);
  assert.equal(restart.bootIdChanged, true, "Engine restart changed bootId");
  delete restart.bootIdBefore;
  delete restart.bootIdAfter;
  const replayAfterRestart = await ctx.api(
    `/api/tavola/campaigns/${encodeURIComponent(campaignId)}/opening`,
    { method: "POST", body: replayBody },
  );
  assert.equal(replayAfterRestart.status, 200, "restart replay returns HTTP 200");
  assert.equal(replayAfterRestart.json?.status, "committed", "restart replay status committed");
  assert.equal(replayAfterRestart.json?.turnId, openingTurnId, "restart replay returns the same turn");
  assert.equal(provider.totalCalls(), callsAfterOpening, "restart replay made no provider call");
  const detailAfterRestart = await readCampaignDetail(ctx, campaignId);
  assert.equal(detailAfterRestart.state, "active", "campaign active after restart");
  assert.equal(detailAfterRestart.progress.nodeCount, 1, "one Progress node after restart");
  assert.equal(detailAfterRestart.progress.headTurnId, openingTurnId, "head after restart");
  assert.equal(detailAfterRestart.revision, 1, "revision after restart");

  await browserProof.reloadTavola(page);
  await browserProof.waitForPlay(page);
  await element.locator('[data-testid="play-turn"]').waitFor({ state: "visible", timeout: 40_000 });
  const beatsAfterRestart = await element.locator('[data-testid="beats"] li').allTextContents();
  assert.equal(
    JSON.stringify(beatsAfterRestart),
    JSON.stringify(openingBeats),
    "same opening beats after restart and reload",
  );
  await ui.capture("platform-story-opening-wide.png", '[data-testid="play-turn"]', {
    block: "center",
    mustBeVisible: ['[data-testid="beats"]'],
  });
  await ui.setNarrow();
  await ui.capture("platform-story-opening-390.png", '[data-testid="beats"]', { block: "center" });
  await ui.setWide();

  await browserProof.backToCampaigns(page);
  const activeRow = element.locator(`[data-testid="campaign-row"][data-campaign-id="${campaignId}"]`);
  await activeRow.waitFor({ state: "visible", timeout: 15_000 });
  assert.equal(await activeRow.getAttribute("data-state"), "active", "active row state");
  const activeLabel = (
    (await activeRow.locator('[data-testid="campaign-state"]').textContent()) ?? ""
  ).trim();
  assert.equal(activeLabel, "Active", "active row label");
  const activeRecap = (
    (await activeRow.locator('[data-testid="campaign-recap"]').textContent()) ?? ""
  ).trim();
  assert.equal(activeRecap, openingRecap, "campaign row keeps the same recap after restart");

  await openActiveCampaign(page, openingTitle);

  // A choice fills the composer and never sends.
  const callsBeforeChoice = provider.totalCalls();
  await browserProof.clickChoiceButton(page, 0);
  await delay(300);
  const afterChoice = await browserProof.composerState(page);
  assert.equal(afterChoice.sayChecked, true, "choice filled the Say action type");
  assert.equal(afterChoice.text, "Ask Nerissa what she saw at the tower.", "choice filled the composer");
  assert.equal(provider.totalCalls(), callsBeforeChoice, "choice fill made no provider call");
  const choiceDetail = await readCampaignDetail(ctx, campaignId);
  assert.equal(choiceDetail.progress.headTurnId, openingTurnId, "choice fill kept the head");
  assert.equal(choiceDetail.progress.nodeCount, 1, "choice fill wrote no node");

  // Act 1: one Say Turn with recoverable notices.
  const act1Text = `Ask Nerissa what she saw at the tower. ${SCRIPTED_MARKERS.act1}`;
  const act1Ui = await browserProof.sendActViaUi(page, { kind: "say", text: act1Text });
  const act1TurnId = act1Ui.body.turnId;
  const act1RequestId = act1Ui.body.requestId;
  assert.equal(act1Ui.requestBody?.requestId, act1RequestId, "Act 1 UI request id");
  assert.equal(
    act1Ui.requestBody?.expectedHeadRequestId,
    openingRequestId,
    "Act 1 expected head is the opening request id",
  );
  assert.deepEqual(act1Ui.requestBody?.action, { kind: "say", text: act1Text }, "Act 1 UI action payload");
  await browserProof.waitForPlayAction(page, act1Text, 40_000);
  await element.locator('[data-testid="beats"]').waitFor({ state: "visible", timeout: 15_000 });
  const act1Detail = await waitForCampaignDetail(
    ctx,
    campaignId,
    (detail) =>
      detail.progress?.headTurnId === act1TurnId &&
      detail.progress?.headRequestId === act1RequestId &&
      detail.progress?.inflightJobId === null,
    "Act 1 head",
  );
  assert.equal(act1Detail.progress.nodeCount, 2, "Act 1 created the second Progress node");
  assert.equal(act1Detail.headTurn?.kind, "act", "Act 1 head kind");
  assert.equal(act1Detail.headTurn?.storyPoint, 2, "Act 1 story point");
  assert.deepEqual(act1Detail.headTurn?.action, { kind: "say", text: act1Text }, "Act 1 action");
  const act1Beats = await element.locator('[data-testid="beats"] li').allTextContents();
  assert.equal(act1Beats.length, 3, "Act 1 UI beat count");
  for (const beat of SCRIPTED_RESPONSES.act1.beats) {
    assert.ok(
      act1Beats.some((text) => text.includes(beat.text)),
      "Act 1 UI shows each beat",
    );
  }
  assert.equal(
    ((await element.locator('[data-testid="turn-action"]').textContent()) ?? "").trim(),
    `You say: ${act1Text}`,
    "Act 1 UI action line",
  );
  const act1Notices = await element.locator('[data-testid="notice"]').allTextContents();
  for (const expectedNotice of [
    "An invalid optional expression was removed.",
    "An unknown optional reference was removed.",
    "An update with an unknown target was rejected.",
  ]) {
    assert.ok(
      act1Notices.some((text) => text.includes(expectedNotice)),
      "Act 1 UI notice",
    );
  }
  const act1TurnResponse = await ctx.api(
    `/api/tavola/campaigns/${encodeURIComponent(campaignId)}/turns/${encodeURIComponent(act1TurnId)}`,
  );
  assert.equal(act1TurnResponse.status, 200, "Act 1 GET turn");
  const act1View = act1TurnResponse.json?.turn;
  assert.equal(act1View?.kind, "act", "Act 1 turn view kind");
  assert.equal(act1View?.parentId, openingTurnId, "Act 1 turn view parent");
  assert.equal(act1View?.storyPoint, 2, "Act 1 turn view story point");
  assertNoHiddenKeys(act1View, HIDDEN_TURN_KEYS, "Act 1 turn view");
  const act1Calls = provider.callsForScenario("act1");
  assert.equal(act1Calls.length, 1, "Act 1 made one provider call");
  assert.equal(act1Calls[0].outcome, "completed", "Act 1 provider call completed");

  // Act 2: one Do Turn with no notices.
  const act2Text = `Check the lock chain with Sister Halden. ${SCRIPTED_MARKERS.act2}`;
  const act2Ui = await browserProof.sendActViaUi(page, { kind: "do", text: act2Text });
  const act2TurnId = act2Ui.body.turnId;
  const act2RequestId = act2Ui.body.requestId;
  assert.equal(act2Ui.requestBody?.expectedHeadRequestId, act1RequestId, "Act 2 expected head");
  assert.deepEqual(act2Ui.requestBody?.action, { kind: "do", text: act2Text }, "Act 2 action payload");
  await browserProof.waitForPlayAction(page, act2Text, 40_000);
  await element.locator('[data-testid="beats"]').waitFor({ state: "visible", timeout: 15_000 });
  const act2Detail = await waitForCampaignDetail(
    ctx,
    campaignId,
    (detail) =>
      detail.progress?.headTurnId === act2TurnId &&
      detail.progress?.headRequestId === act2RequestId &&
      detail.progress?.inflightJobId === null,
    "Act 2 head",
  );
  assert.equal(act2Detail.progress.nodeCount, 3, "Act 2 created the third Progress node");
  assert.equal(act2Detail.headTurn?.storyPoint, 3, "Act 2 story point");
  assert.equal(await element.locator('[data-testid="beats"] li').count(), 2, "Act 2 UI beat count");
  assert.equal(
    ((await element.locator('[data-testid="turn-action"]').textContent()) ?? "").trim(),
    `You do: ${act2Text}`,
    "Act 2 UI action line",
  );
  assert.equal(await element.locator('[data-testid="notice"]').count(), 0, "Act 2 UI has no notices");
  const act2Calls = provider.callsForScenario("act2");
  assert.equal(act2Calls.length, 1, "Act 2 made one provider call");
  assert.equal(act2Calls[0].outcome, "completed", "Act 2 provider call completed");

  // GM notes show plans only on demand. A UI correction edits a record with no model call.
  await browserProof.openCampaignTab(page, "people");
  const gmNotesToggle = element.locator('[data-testid="gm-notes-toggle"]');
  assert.equal(await gmNotesToggle.getAttribute("aria-pressed"), "false", "GM notes starts off");
  assert.equal(await element.locator('[data-testid="npc-plan"]').count(), 0, "plans hidden by default");
  assert.equal(
    await element.locator('[data-testid="correction-field-npc-1-want"]').count(),
    0,
    "plan field hidden while GM notes is off",
  );
  await gmNotesToggle.click();
  await element.locator('[data-testid="npc-plan"]').first().waitFor({ state: "visible", timeout: 15_000 });
  assert.equal(await gmNotesToggle.getAttribute("aria-pressed"), "true", "GM notes is pressed");
  assert.equal(((await gmNotesToggle.textContent()) ?? "").trim(), "Hide GM notes", "GM notes label");
  const npc1Plan = (
    (await element
      .locator('[data-testid="npc-record"][data-record-id="npc:1"] [data-testid="npc-plan"]')
      .textContent()) ?? ""
  ).trim();
  assert.ok(npc1Plan.includes("Find out why the tower light failed."), "npc:1 plan shows want");
  assert.ok(
    npc1Plan.includes("Hold the lantern at the tower stair."),
    "npc:1 plan shows the Act 1 nextAction",
  );
  const npc4Plan = (
    (await element
      .locator('[data-testid="npc-record"][data-record-id="npc:4"] [data-testid="npc-plan"]')
      .textContent()) ?? ""
  ).trim();
  assert.ok(npc4Plan.includes("Keep the tower door sealed until dawn."), "npc:4 plan want");
  assert.ok(npc4Plan.includes("Check the lock chain at the tower foot."), "npc:4 plan nextAction");

  const npcDetails = element.locator('[data-testid="correction-details-npc-1"]');
  await npcDetails.locator("summary").click();
  const summaryField = element.locator('[data-testid="correction-field-npc-1-summary"]');
  const wantField = element.locator('[data-testid="correction-field-npc-1-want"]');
  await summaryField.waitFor({ state: "visible", timeout: 10_000 });
  await wantField.waitFor({ state: "visible", timeout: 10_000 });
  const editedSummary = "Keeps the harbor log, saw the hooded lantern, and now trusts the player.";
  const editedWant = "Protect the harbor ledger until the tower is lit.";
  await summaryField.fill(editedSummary);
  await wantField.fill(editedWant);
  await ui.capture("platform-story-people.png", '[data-testid="npc-record"][data-record-id="npc:1"]', {
    block: "start",
    mustBeVisible: ['[data-testid="npc-plan"]', '[data-testid="correction-details-npc-1"]'],
  });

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
    `UI correction status: ${correctionResponse.status()} ${JSON.stringify(correctionBody)}`,
  );
  assert.equal(correctionBody?.status, "committed", "UI correction committed");
  const correctionTurnId = correctionBody.turnId;
  const correctionRequestId = correctionRequest?.requestId;
  assert.ok(typeof correctionTurnId === "string" && correctionTurnId.length > 0, "correction turn id");
  assert.ok(
    typeof correctionRequestId === "string" && correctionRequestId.length > 0,
    "correction request id",
  );
  assert.equal(correctionRequest?.expectedHeadRequestId, act2RequestId, "correction expected head");
  assert.deepEqual(
    correctionRequest?.edits,
    [{ kind: "npc", id: "npc:1", changes: { summary: editedSummary, want: editedWant } }],
    "correction payload sends only the changed fields",
  );
  assert.equal(provider.totalCalls(), callsBeforeCorrection, "correction made no provider call");
  const correctionDetail = await waitForCampaignDetail(
    ctx,
    campaignId,
    (detail) =>
      detail.progress?.headTurnId === correctionTurnId &&
      detail.headTurn?.id === correctionTurnId &&
      detail.progress?.headRequestId === correctionRequestId,
    "correction head",
  );
  assert.equal(correctionDetail.progress.nodeCount, 4, "correction added the fourth Progress node");
  assert.equal(correctionDetail.state, "active", "campaign stays active after correction");
  await waitForCondition(
    async () => {
      const card = element.locator('[data-testid="npc-record"][data-record-id="npc:1"]');
      if ((await card.count()) === 0) return false;
      return ((await card.first().textContent()) ?? "").includes(editedSummary);
    },
    10_000,
    "People showed the corrected summary",
  );
  const correctionTurnResponse = await ctx.api(
    `/api/tavola/campaigns/${encodeURIComponent(campaignId)}/turns/${encodeURIComponent(correctionTurnId)}`,
  );
  assert.equal(correctionTurnResponse.status, 200, "correction GET turn");
  const correctionView = correctionTurnResponse.json?.turn;
  assert.equal(correctionView?.kind, "correction", "correction view kind");
  assert.equal(correctionView?.storyPoint, 3, "correction view story point");
  assert.equal(correctionView?.model, null, "correction model is null");
  assert.equal(correctionView?.action, null, "correction has no action");
  assert.equal(correctionView?.parentId, act2TurnId, "correction parent");
  assert.deepEqual(correctionView?.beats, [], "correction has no beats");
  assert.deepEqual(correctionView?.choices, [], "correction has no choices");
  assert.equal(correctionView?.recap, SCRIPTED_RESPONSES.act2.recap, "correction inherits the Act 2 recap");
  assert.deepEqual(
    correctionView?.correction,
    { edits: [{ kind: "npc", id: "npc:1", fields: ["summary"] }] },
    "correction view lists the public field edit",
  );
  assert.ok(
    (correctionView?.notices ?? []).some((entry) => entry.code === "correction_applied"),
    "correction notice present",
  );
  assertNoHiddenKeys(correctionView, HIDDEN_TURN_KEYS, "correction turn view");

  await gmNotesToggle.click();
  await waitForCondition(
    async () => (await element.locator('[data-testid="npc-plan"]').count()) === 0,
    10_000,
    "Hide GM notes removed plan blocks",
  );
  const peopleHidden = await element.locator('[data-testid="campaign-people"]').innerText();
  assert.equal(peopleHidden.includes(editedWant), false, "People hides plan values after GM notes off");

  await browserProof.openCampaignTab(page, "world");
  assert.equal(
    ((await element.locator('[data-testid="world-gm-notes-hint"]').textContent()) ?? "").trim(),
    "Turn on GM notes to correct pressures.",
    "World shows the GM notes hint while GM notes is off",
  );
  assert.equal(await element.locator('[data-testid="pressure-record"]').count(), 0, "World hides pressures");
  await element.locator('[data-testid="gm-notes-toggle"]').click();
  await waitForCondition(
    async () => (await element.locator('[data-testid="pressure-record"]').count()) === 3,
    15_000,
    "World loads three GM pressures",
  );
  assert.equal(
    await element.locator('[data-testid="pressure-record"][data-record-id="pressure:4"]').count(),
    0,
    "World has no rejected pressure:4",
  );
  assert.ok(
    (await element.locator('[data-testid="pressure-clock"]').count()) > 0,
    "World shows pressure clocks with GM notes on",
  );

  await element.locator('[data-testid="tab-play"]').click();
  await element.locator('[data-testid="composer-send"]').waitFor({ state: "visible", timeout: 15_000 });

  // First check flow: Try offer, labeled panel, no pre-roll leak, then Roll with the keyboard.
  const tryStoryPoint = (correctionDetail.headTurn?.storyPoint ?? 3) + 1;
  const tryText = `Cross the flooded stair to the lantern tower. ${SCRIPTED_MARKERS.tryRoll}`;
  const tryUi = await browserProof.sendActViaUi(page, { kind: "try", text: tryText });
  const tryTurnId = tryUi.body.turnId;
  const tryJobId = tryUi.body.jobId;
  const tryRequestId = tryUi.body.requestId;
  assert.equal(tryUi.requestBody?.requestId, tryRequestId, "Try UI request id");
  assert.equal(
    tryUi.requestBody?.expectedHeadRequestId,
    correctionRequestId,
    "Try expected head is the correction head",
  );
  assert.deepEqual(tryUi.requestBody?.action, { kind: "try", text: tryText }, "Try action payload");
  const tryRngKey = deriveRngKey(seed, tryTurnId);
  const tryCheckId = checkIdFor(tryStoryPoint, tryRngKey);
  const tryOffer = SCRIPTED_TRY_ROLL_OFFERS.find(
    (offer) => rollCheck({ seed, checkId: tryCheckId, offer, sha256: sha256Hex }).band === "miss",
  );
  assert.ok(tryOffer, "a canned Try offer yields a Miss for the deterministic check id");
  const tryExpectedResult = rollCheck({ seed, checkId: tryCheckId, offer: tryOffer, sha256: sha256Hex });
  assert.equal(tryExpectedResult.band, "miss", "deterministic rules roll is a Miss");
  assert.equal(bandForTotal(tryOffer, tryExpectedResult.total), "miss", "stored total maps to Miss");
  provider.provideCheckOffer("tryRoll", tryOffer);

  await element.locator('[data-testid="pending-check"]').waitFor({ state: "visible", timeout: 40_000 });
  const tryDetail = await waitForCampaignDetail(
    ctx,
    campaignId,
    (detail) =>
      detail.progress?.headTurnId === tryTurnId &&
      detail.progress?.headRequestId === tryRequestId &&
      detail.progress?.inflightJobId === null,
    "Try offer head",
  );
  assert.equal(tryDetail.progress.nodeCount, 5, "Try added the fifth Progress node");
  assert.equal(tryDetail.headTurn?.storyPoint, tryStoryPoint, "Try story point");
  assert.deepEqual(tryDetail.headTurn?.action, { kind: "try", text: tryText }, "Try head action");
  const tryCalls = provider.callsForScenario("tryRoll");
  assert.equal(tryCalls.length, 1, "Try made one provider call");
  assert.equal(tryCalls[0].outcome, "completed", "Try provider call completed");

  await assertPublicCheckResponses(ctx, campaignId, tryJobId, tryTurnId, "Try");
  const expectedPublicCheck = publicCheckView({ id: tryCheckId, offer: tryOffer, rulesVersion: 1 });
  const tryTurnResponse = await ctx.api(
    `/api/tavola/campaigns/${encodeURIComponent(campaignId)}/turns/${encodeURIComponent(tryTurnId)}`,
  );
  const publicPending = tryTurnResponse.json?.turn?.stateAfter?.pendingCheck;
  assert.deepEqual(publicPending, expectedPublicCheck, "public pending check matches the public view");
  assert.deepEqual(
    tryDetail.headTurn?.check,
    expectedPublicCheck,
    "public Turn check view matches the public view",
  );
  assert.equal(publicPending.id, tryCheckId, "public pending check id");
  assert.equal(publicPending.tier, null, "a rules-1 offer matches no tier");
  assert.equal(
    publicPending.percent.success + publicPending.percent.cost + publicPending.percent.miss,
    100,
    "public check whole percentages sum to 100",
  );

  assert.equal(
    ((await element.locator('[data-testid="pending-check"] h3').textContent()) ?? "").trim(),
    "The GM calls for a roll",
    "check panel heading",
  );
  assert.equal(await ui.textOf("check-action"), `Your action: ${tryText}`, "check panel action line");
  assert.equal(await element.locator('[data-testid="check-tier"]').count(), 0, "tier row omitted");
  assert.equal(await ui.textOf("check-stake"), tryOffer.stake, "UI stake");
  const bandExpectations = [
    { key: "success", label: "Success", detail: null },
    { key: "cost", label: "Partial success", detail: tryOffer.onCost },
    { key: "miss", label: "Miss", detail: tryOffer.onMiss },
  ];
  for (const entry of bandExpectations) {
    assert.equal(await ui.textOf(`check-label-${entry.key}`), entry.label, `UI band label ${entry.key}`);
    assert.equal(
      await ui.textOf(`check-percent-${entry.key}`),
      `${expectedPublicCheck.percent[entry.key]}%`,
      `UI band percent ${entry.key}`,
    );
    if (entry.detail) {
      assert.equal(await ui.textOf(`check-detail-${entry.key}`), entry.detail, `UI band detail ${entry.key}`);
    } else {
      assert.equal(
        await element.locator(`[data-testid="check-detail-${entry.key}"]`).count(),
        0,
        `UI success band has no detail`,
      );
    }
  }
  for (const removedTestId of ["check-formula", "check-success-at", "check-cost-at", "check-pressure"]) {
    assert.equal(
      await element.locator(`[data-testid="${removedTestId}"]`).count(),
      0,
      `normal check panel has no ${removedTestId}`,
    );
  }
  const checkPanelText = await element.locator('[data-testid="pending-check"]').innerText();
  assert.equal(/pressure:\d+/u.test(checkPanelText), false, "check panel hides pressure ids");
  for (const pressureName of ["The Rising Tide", "The Dark Tower", "The Missing Ferry"]) {
    assert.equal(checkPanelText.includes(pressureName), false, "check panel hides pressure names");
  }
  assert.equal(
    await element.getByRole("button", { name: "Roll", exact: true }).count(),
    1,
    "one labeled Roll control",
  );
  assert.equal(
    await element.getByRole("button", { name: "Back off", exact: true }).count(),
    1,
    "one labeled Back off control",
  );
  assert.equal(await element.locator('[data-testid="check-roll"]').isEnabled(), true, "Roll is enabled");
  assert.equal(
    await element.locator('[data-testid="check-back-off"]').isEnabled(),
    true,
    "Back off is enabled",
  );
  assert.equal(
    await element.locator('[data-testid="composer-send"]').isDisabled(),
    true,
    "composer Send is disabled while a check is pending",
  );
  assert.equal(
    await element.locator('[data-testid="composer-text"]').isDisabled(),
    true,
    "composer text is disabled while a check is pending",
  );
  for (const kind of ["say", "do", "try"]) {
    assert.equal(
      await element.locator(`[data-testid="composer-kind-${kind}"]`).isDisabled(),
      true,
      `composer ${kind} radio is disabled while a check is pending`,
    );
  }
  assert.equal(
    await ui.textOf("composer-blocked"),
    "Resolve the pending check with Roll or Back off before sending another action.",
    "composer blocked notice is shown",
  );
  await ui.capture("platform-story-check-pending.png", '[data-testid="pending-check"]', {
    block: "center",
    mustBeVisible: [
      '[data-testid="check-action"]',
      '[data-testid="check-bands"]',
      '[data-testid="check-label-cost"]',
      '[data-testid="check-detail-cost"]',
      '[data-testid="check-roll"]',
      '[data-testid="check-back-off"]',
    ],
  });

  const rollButton = element.locator('[data-testid="check-roll"]');
  const rollResponsePromise = page.waitForResponse(
    (candidate) =>
      candidate.request().method() === "POST" &&
      /^\/api\/tavola\/campaigns\/[^/]+\/roll$/u.test(new URL(candidate.url()).pathname),
    { timeout: 30_000 },
  );
  await rollButton.focus();
  assert.equal(
    await rollButton.evaluate((node) => node.getRootNode()?.activeElement === node),
    true,
    "Roll control received keyboard focus",
  );
  await page.keyboard.press("Enter");
  const rollResponse = await rollResponsePromise;
  const rollResponseBody = await rollResponse.json();
  const rollRequest = rollResponse.request().postDataJSON();
  assert.equal(
    rollResponse.status(),
    202,
    `UI Roll start status: ${rollResponse.status()} ${JSON.stringify(rollResponseBody)}`,
  );
  const rollTurnId = rollResponseBody.turnId;
  const rollRequestId = rollResponseBody.requestId;
  assert.equal(rollRequest?.requestId, rollRequestId, "Roll UI request id");
  assert.equal(rollRequest?.expectedHeadRequestId, tryRequestId, "Roll expected head");
  assert.equal(rollRequest?.checkId, tryCheckId, "Roll UI check id");
  await element.locator('[data-testid="roll-result"]').waitFor({ state: "visible", timeout: 40_000 });
  const rollDetail = await waitForCampaignDetail(
    ctx,
    campaignId,
    (detail) =>
      detail.progress?.headTurnId === rollTurnId &&
      detail.progress?.headRequestId === rollRequestId &&
      detail.progress?.inflightJobId === null,
    "Roll head",
  );
  assert.equal(rollDetail.progress.nodeCount, 6, "Roll added the sixth Progress node");
  assert.equal(rollDetail.headTurn?.kind, "roll", "Roll head kind");
  assert.equal(rollDetail.headTurn?.storyPoint, tryStoryPoint + 1, "Roll story point");
  assert.equal(rollDetail.headTurn?.parentId, tryTurnId, "Roll parent is the Try offer");
  assert.deepEqual(
    rollDetail.headTurn?.roll,
    { checkId: tryCheckId, ...tryExpectedResult },
    "public Roll reveals the stored result",
  );
  assert.equal(rollDetail.headTurn?.stateAfter?.pendingCheck, null, "Roll clears pendingCheck");
  assert.equal(
    await ui.textOf("roll-dice"),
    tryExpectedResult.dice.join(", "),
    "UI Roll dice match the stored dice",
  );
  assert.equal(await ui.textOf("roll-total"), String(tryExpectedResult.total), "UI Roll total");
  assert.equal(await ui.textOf("roll-band"), "Miss", "UI Roll band shows Miss");
  assert.equal(
    await element.locator('[data-testid="pending-check"]').count(),
    0,
    "pending check panel is gone after Roll",
  );
  const rollCalls = provider.callsForScenario("rollMiss");
  assert.equal(rollCalls.length, 1, "Roll made one provider call");
  assert.equal(rollCalls[0].outcome, "completed", "Roll provider call completed");
  await ui.capture("platform-story-check-roll.png", '[data-testid="play-turn"]', {
    block: "start",
    mustBeVisible: [
      '[data-testid="roll-result"]',
      '[data-testid="roll-dice"]',
      '[data-testid="roll-total"]',
      '[data-testid="roll-band"]',
    ],
  });

  // Second check flow: a distinct offer resolved by Back off with no dice reveal.
  const try2StoryPoint = (rollDetail.headTurn?.storyPoint ?? tryStoryPoint + 1) + 1;
  const try2Text = `Slip past the lock keeper along the dark stair. ${SCRIPTED_MARKERS.tryBackOff}`;
  const try2Ui = await browserProof.sendActViaUi(page, { kind: "try", text: try2Text });
  const try2TurnId = try2Ui.body.turnId;
  const try2RequestId = try2Ui.body.requestId;
  assert.equal(try2Ui.requestBody?.expectedHeadRequestId, rollRequestId, "second Try expected head");
  assert.deepEqual(try2Ui.requestBody?.action, { kind: "try", text: try2Text }, "second Try payload");
  await element.locator('[data-testid="pending-check"]').waitFor({ state: "visible", timeout: 40_000 });
  const try2Detail = await waitForCampaignDetail(
    ctx,
    campaignId,
    (detail) =>
      detail.progress?.headTurnId === try2TurnId &&
      detail.progress?.headRequestId === try2RequestId &&
      detail.progress?.inflightJobId === null,
    "second Try head",
  );
  assert.equal(try2Detail.progress.nodeCount, 7, "second Try added the seventh Progress node");
  assert.equal(try2Detail.headTurn?.storyPoint, try2StoryPoint, "second Try story point");
  assert.deepEqual(try2Detail.headTurn?.action, { kind: "try", text: try2Text }, "second Try action");
  const try2Calls = provider.callsForScenario("tryBackOff");
  assert.equal(try2Calls.length, 1, "second Try made one provider call");
  assert.equal(try2Calls[0].outcome, "completed", "second Try provider call completed");
  const try2CheckId = checkIdFor(try2StoryPoint, deriveRngKey(seed, try2TurnId));
  const try2Offer = SCRIPTED_RESPONSES.tryBackOff.check;
  const expectedTry2Public = publicCheckView({ id: try2CheckId, offer: try2Offer, rulesVersion: 1 });
  assert.equal(await ui.textOf("check-action"), `Your action: ${try2Text}`, "second check panel action line");
  assert.equal(await ui.textOf("check-stake"), try2Offer.stake, "second check stake");
  assert.equal(
    await ui.textOf("check-percent-miss"),
    `${expectedTry2Public.percent.miss}%`,
    "second check miss percent",
  );
  assert.equal(await ui.textOf("check-label-cost"), "Partial success", "second check cost label");

  const backOffButton = element.locator('[data-testid="check-back-off"]');
  const backOffResponsePromise = page.waitForResponse(
    (candidate) =>
      candidate.request().method() === "POST" &&
      /^\/api\/tavola\/campaigns\/[^/]+\/back-off$/u.test(new URL(candidate.url()).pathname),
    { timeout: 30_000 },
  );
  await backOffButton.click();
  const backOffResponse = await backOffResponsePromise;
  const backOffResponseBody = await backOffResponse.json();
  const backOffRequest = backOffResponse.request().postDataJSON();
  assert.equal(
    backOffResponse.status(),
    202,
    `UI Back off start status: ${backOffResponse.status()} ${JSON.stringify(backOffResponseBody)}`,
  );
  const backOffTurnId = backOffResponseBody.turnId;
  const backOffRequestId = backOffResponseBody.requestId;
  assert.equal(backOffRequest?.expectedHeadRequestId, try2RequestId, "Back off expected head");
  assert.equal(backOffRequest?.checkId, try2CheckId, "Back off UI check id");
  await element.locator('[data-testid="back-off-result"]').waitFor({ state: "visible", timeout: 40_000 });
  const backOffDetail = await waitForCampaignDetail(
    ctx,
    campaignId,
    (detail) =>
      detail.progress?.headTurnId === backOffTurnId &&
      detail.progress?.headRequestId === backOffRequestId &&
      detail.progress?.inflightJobId === null,
    "Back off head",
  );
  assert.equal(backOffDetail.progress.nodeCount, 8, "Back off added the eighth Progress node");
  assert.equal(backOffDetail.headTurn?.kind, "back_off", "Back off head kind");
  assert.equal(backOffDetail.headTurn?.storyPoint, try2StoryPoint + 1, "Back off story point");
  assert.equal(backOffDetail.headTurn?.parentId, try2TurnId, "Back off parent is the second Try");
  assert.equal(backOffDetail.headTurn?.stateAfter?.pendingCheck, null, "Back off clears pendingCheck");
  assert.equal(backOffDetail.headTurn?.roll, null, "public Back off has no roll");
  assert.equal(
    backOffDetail.headTurn?.beats?.length,
    SCRIPTED_RESPONSES.backOff.beats.length,
    "public Back off has narration beats",
  );
  assert.equal(await element.locator('[data-testid="pending-check"]').count(), 0, "pending panel gone");
  assert.equal(await element.locator('[data-testid="roll-result"]').count(), 0, "no roll reveal");
  assert.equal(await element.locator('[data-testid="roll-dice"]').count(), 0, "no dice rows");
  const backOffText = ((await element.locator('[data-testid="back-off-result"]').textContent()) ?? "").trim();
  assert.ok(backOffText.includes("Backed off"), "UI Back off heading");
  assert.ok(
    backOffText.includes("You withdrew from the check. No dice were revealed."),
    "UI Back off no-dice narration",
  );
  assert.equal(await ui.textOf("play-recap"), SCRIPTED_RESPONSES.backOff.recap, "UI Back off recap");
  assert.equal(
    await element.locator('[data-testid="composer-blocked"]').count(),
    0,
    "composer unblocked after Back off",
  );
  assert.equal(
    await element.locator('[data-testid="composer-text"]').isDisabled(),
    false,
    "composer text enabled after Back off",
  );
  const backOffCalls = provider.callsForScenario("backOff");
  assert.equal(backOffCalls.length, 1, "Back off made one provider call");
  assert.equal(backOffCalls[0].outcome, "completed", "Back off provider call completed");
  const backOffTurnResponse = await ctx.api(
    `/api/tavola/campaigns/${encodeURIComponent(campaignId)}/turns/${encodeURIComponent(backOffTurnId)}`,
  );
  assert.equal(backOffTurnResponse.status, 200, "Back off turn view status");
  assertNoHiddenKeys(backOffTurnResponse.json, HIDDEN_CHECK_KEYS, "Back off turn view");
  assert.equal(backOffTurnResponse.json?.turn?.roll, null, "Back off view has no roll");

  const providerSummary = provider.summary();
  return {
    summary:
      "The saved scripted Connection opened a campaign with a delayed response. The browser reloaded and rejoined the running job, then a real Engine restart and same-request replay returned the same opening Turn with no provider call. Say, Do, and no-model correction turns passed with GM notes controls. A Try offer showed the labeled pre-roll panel with no hidden result in public responses. Roll by keyboard revealed the stored Miss result, and a second Try offer resolved by Back off with no dice reveal.",
    connection: { displayName: connection.displayName, model: SCRIPTED_MODEL_ID },
    campaignId,
    campaignTitle: openingTitle,
    opening: {
      campaignId,
      revision: 1,
      jobId: openingJobId,
      turnId: openingTurnId,
      requestId: openingRequestId,
      reloadRejoin: { elapsedBeforeReload, elapsedAfterReload, screen: "play" },
      nodeCount: openingDetail.progress.nodeCount,
      state: openingDetail.state,
      storyPoint: 1,
      noticeCodes: turn.notices.map((entry) => entry.code),
      model: { modelName: turn.model.modelName, finishReason: turn.model.finishReason },
      ui: {
        beatsCount: openingBeats.length,
        noticesCount: openingNotices.length,
        recoveredNoticeShown: true,
        beatsUnchangedAfterRestart: true,
      },
    },
    restartReplay: {
      bootIdChanged: true,
      status: replayAfterRestart.status,
      committed: replayAfterRestart.json.status === "committed",
      sameTurnId: replayAfterRestart.json.turnId === openingTurnId,
      providerCallsUnchanged: true,
      stateAfterRestart: detailAfterRestart.state,
      nodeCountAfterRestart: detailAfterRestart.progress.nodeCount,
      activeRowLabel: activeLabel,
    },
    act1: {
      turnId: act1TurnId,
      requestId: act1RequestId,
      storyPoint: 2,
      beatsCount: act1Beats.length,
      noticesCount: act1Notices.length,
      providerCalls: act1Calls.length,
    },
    act2: {
      turnId: act2TurnId,
      requestId: act2RequestId,
      storyPoint: 3,
      providerCalls: act2Calls.length,
    },
    correction: {
      turnId: correctionTurnId,
      requestId: correctionRequestId,
      editedSummary,
      editedWant,
      providerCalls: 0,
      storyPoint: 3,
      modelNull: true,
      nodeCount: correctionDetail.progress.nodeCount,
    },
    gmNotes: {
      hiddenByDefault: true,
      plansRevealed: true,
      plansHiddenAgain: true,
      worldHintShownOff: true,
      worldPressuresShownOn: 3,
      pressureClocksShown: true,
    },
    tryOffer: {
      turnId: tryTurnId,
      requestId: tryRequestId,
      jobId: tryJobId,
      storyPoint: tryStoryPoint,
      checkId: tryCheckId,
      publicCheck: expectedPublicCheck,
      expectedBand: tryExpectedResult.band,
      providerCalls: tryCalls.length,
    },
    roll: {
      turnId: rollTurnId,
      requestId: rollRequestId,
      storyPoint: tryStoryPoint + 1,
      revealed: {
        dice: [...tryExpectedResult.dice],
        total: tryExpectedResult.total,
        band: tryExpectedResult.band,
        bandLabel: "Miss",
      },
      keyboardActivated: true,
      clearedPendingCheck: true,
      providerCalls: rollCalls.length,
    },
    secondOffer: {
      turnId: try2TurnId,
      requestId: try2RequestId,
      storyPoint: try2StoryPoint,
      checkId: try2CheckId,
      publicCheck: expectedTry2Public,
      providerCalls: try2Calls.length,
    },
    backOff: {
      turnId: backOffTurnId,
      requestId: backOffRequestId,
      storyPoint: try2StoryPoint + 1,
      clearedPendingCheck: true,
      noDiceReveal: true,
      composerUnblocked: true,
      providerCalls: backOffCalls.length,
    },
    providerCalls: providerSummary,
    screenshotChecks: ui.screenshotChecks,
    screenshots: ui.screenshots,
  };
}
