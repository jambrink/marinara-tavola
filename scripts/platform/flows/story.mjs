import assert from "node:assert/strict";
import * as browserProof from "../browser-proof.mjs";
import {
  SCRIPTED_DECISIONS,
  SCRIPTED_MARKERS,
  SCRIPTED_MODEL_ID,
  SCRIPTED_PITCH,
  SCRIPTED_PLAN,
  SCRIPTED_PROSE,
  SCRIPTED_RECORDS,
} from "../scripted-provider.mjs";
import { renderPitch } from "../../../src/core/setup.ts";
import {
  CHECK_BAND_LABELS,
  CHECK_NATURAL_NOTE,
  CHECK_RULES_VERSION,
  CHECK_TIER_TABLE,
  checkIdFor,
  publicCheckView,
  rollCheck,
} from "../../../src/core/check.ts";
import { deriveRngKey } from "../../../src/server/identity.ts";
import { delay, restartEngine, sha256Hex } from "../support.mjs";
import {
  HIDDEN_CHECK_KEYS,
  assertIso,
  assertNoHiddenKeys,
  assertScriptedCallKinds,
  createUiHelpers,
  ensureBrowserPage,
  ensureScriptedProviderAndConnection,
  offerForScriptedDecision,
  openActiveCampaign,
  readCampaignDetail,
  readGmTurn,
  readRawCampaignSeed,
  waitForCampaignDetail,
  waitForCondition,
} from "./shared.mjs";

function d20FaceText(die) {
  return die === 1 || die === 20 ? `natural ${die} on d20` : `${die} on d20`;
}

// Normal turn views in Story hide both turn metadata and world snapshot internals.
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
  "timing",
  "checkDecision",
  "records",
  "model",
  "planCall",
  "push",
  "direction",
  "chapterReplanCopy",
  "plan",
  "threads",
  "promptCharacters",
  "promptTokenBudget",
  "promptCuts",
  "rawOutputs",
];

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

async function waitForActPhase(element, phase, label, timeoutMs = 15_000) {
  await waitForCondition(
    async () => {
      const locator = element.locator('[data-testid="act-phase"]');
      if ((await locator.count()) === 0) return false;
      const found = await locator.first().getAttribute("data-phase");
      const text = ((await locator.first().textContent()) ?? "").trim();
      return found === phase && text.length > 0;
    },
    timeoutMs,
    `${label} showed phase ${phase}`,
  );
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
  const expectedOpeningPitch = renderPitch({
    start: SCRIPTED_PITCH.primary.start,
    hook: SCRIPTED_PITCH.primary.hook,
    play: SCRIPTED_PITCH.primary.play,
    directions: SCRIPTED_PITCH.primary.directions.slice(0, 3),
  });
  assert.match(campaignId, /^tavola:campaign:/u, "opening campaign id");
  assert.equal(started.createBody.revision, 1, "opening campaign revision after create");
  assert.equal(started.createBody.campaign.openingPlan, "", "empty Start saved an empty draft pitch");
  assert.equal(started.pitchJobStatus, 202, "empty Start started a Pitch job");
  assert.equal(started.renderedPitch, expectedOpeningPitch, "Pitch review showed the exact rendered pitch");
  assert.equal(
    started.approval.request?.openingPlan,
    expectedOpeningPitch,
    "Approve saved the exact reviewed pitch",
  );
  assert.equal(
    started.approval.body?.campaign?.openingPlan,
    expectedOpeningPitch,
    "campaign stores the approved pitch",
  );
  assert.ok(started.approval.body?.revision >= 2, "approval bumped the campaign revision");
  const preOpeningRevision = started.approval.body.revision;
  const openingRevision = preOpeningRevision + 1;
  assert.ok(typeof openingJobId === "string" && openingJobId.length > 0, "opening job id");
  assert.ok(typeof openingTurnId === "string" && openingTurnId.length > 0, "opening turn id");
  assert.ok(typeof openingRequestId === "string" && openingRequestId.length > 0, "opening request id");

  const running = element.locator('[data-testid="play-running"]');
  await running.waitFor({ state: "visible", timeout: 15_000 });
  const elapsedLocator = element.locator('[data-testid="play-elapsed"]');
  await elapsedLocator.waitFor({ state: "visible", timeout: 15_000 });
  const openingPhase = element.locator('[data-testid="play-phase"]');
  await waitForCondition(
    async () => {
      if ((await openingPhase.count()) === 0) return false;
      return (
        (await openingPhase.first().getAttribute("data-phase")) === "planning" &&
        ((await openingPhase.first().textContent()) ?? "").trim() === "Planning the story"
      );
    },
    12_000,
    "opening showed the Planning the story phase",
  );
  assert.equal(
    await element.locator('[data-testid="play-cancel"]').count(),
    1,
    "Cancel is shown while planning",
  );
  await waitForCondition(
    async () => {
      if ((await openingPhase.count()) === 0) return false;
      return (
        (await openingPhase.first().getAttribute("data-phase")) === "writing" &&
        ((await openingPhase.first().textContent()) ?? "").trim() === "Writing the story"
      );
    },
    15_000,
    "opening showed the Writing the story phase",
  );
  assert.equal(((await openingPhase.textContent()) ?? "").trim(), "Writing the story", "opening phase label");
  assert.equal(await openingPhase.getAttribute("data-phase"), "writing", "opening phase attribute");
  const elapsedBeforeReload = ((await elapsedLocator.textContent()) ?? "").trim();
  assert.match(elapsedBeforeReload, /^\d+:\d{2}$/u, "play elapsed time is formatted");
  const runningJob = await ctx.api(`/api/tavola/jobs/${encodeURIComponent(openingJobId)}`);
  assert.equal(runningJob.status, 200, "opening job view while running");
  assert.equal(runningJob.json?.status, "running", "opening job is running before reload");
  assert.equal(runningJob.json?.phase, "writing", "opening job phase is writing");

  await browserProof.reloadTavola(page);
  await browserProof.waitForPlay(page);
  await element.locator('[data-testid="play-running"]').waitFor({ state: "visible", timeout: 15_000 });
  await elapsedLocator.waitFor({ state: "visible", timeout: 15_000 });
  const elapsedAfterReload = ((await elapsedLocator.textContent()) ?? "").trim();
  assert.match(elapsedAfterReload, /^\d+:\d{2}$/u, "play elapsed time after reload");

  await element.locator('[data-testid="play-turn"]').waitFor({ state: "visible", timeout: 40_000 });
  await element.locator('[data-testid="story"]').waitFor({ state: "visible", timeout: 10_000 });
  assert.equal(await element.locator('[data-testid="beats"]').count(), 0, "beats display is removed");
  const openingParagraphs = await element.locator('[data-testid="story"] p').allTextContents();
  assert.equal(openingParagraphs.length, 3, "UI shows three opening story paragraphs");
  assert.ok(
    openingParagraphs.some((text) => text.includes("Fog rolls over the harbor")),
    "UI shows the opening story prose",
  );
  const openingEm = await element.locator('[data-testid="story"] em').allTextContents();
  assert.ok(openingEm.includes("dark"), "UI renders only the marked italic prose");
  const openingRecap = ((await element.locator('[data-testid="play-recap"]').textContent()) ?? "").trim();
  assert.equal(openingRecap, SCRIPTED_RECORDS.opening.recap, "UI shows the Records opening recap");
  assert.equal(await element.locator('[data-testid="turn-action"]').count(), 0, "opening has no action line");
  const normalPlayText = await element.locator('[data-testid="play-screen"]').innerText();
  assert.equal(normalPlayText.includes("HIDDEN_PLAN_HOOK"), false, "normal Play hides the plan hook");
  assert.equal(normalPlayText.includes("HIDDEN_PLAN_SECRET"), false, "normal Play hides plan secrets");
  assert.equal(normalPlayText.includes("HIDDEN_PLAN_TURN"), false, "normal Play hides thread turns");
  assert.equal(
    normalPlayText.includes("HIDDEN_PLAN_CONCLUSION"),
    false,
    "normal Play hides thread conclusions",
  );
  assert.equal(normalPlayText.includes("Story plan (spoilers)"), false, "normal Play hides the plan spoiler");

  const openingDetail = await waitForCampaignDetail(
    ctx,
    campaignId,
    (detail) =>
      detail.progress?.headTurnId === openingTurnId &&
      detail.headTurn?.id === openingTurnId &&
      detail.progress?.inflightJobId === null &&
      detail.campaign?.traits != null,
    "opening head with Campaign traits",
    40_000,
  );
  assert.equal(openingDetail.state, "active", "campaign active after opening commit");
  assert.deepEqual(
    openingDetail.campaign?.traits,
    SCRIPTED_PLAN.traits,
    "opening commit wrote the scripted Plan traits to the Campaign",
  );
  assert.equal(
    openingDetail.revision,
    openingRevision,
    "opening traits write bumped the pre-opening approval revision once",
  );
  assert.equal(
    openingDetail.campaign?.openingPlan,
    expectedOpeningPitch,
    "opening campaign keeps the saved Story pitch",
  );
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
  assert.equal(turn?.prose, SCRIPTED_PROSE.opening, "opening turn stores the Narrator prose");
  assert.equal(turn?.recap, SCRIPTED_RECORDS.opening.recap, "opening turn stores the Records recap");
  assert.deepEqual(
    turn?.suggestions,
    SCRIPTED_RECORDS.opening.suggestions,
    "opening turn stores Records Ideas",
  );
  assert.deepEqual(turn?.notices, [], "opening has no notices");
  assert.equal(
    JSON.stringify(turn).includes("HIDDEN_PLAN_HOOK"),
    false,
    "public opening turn view hides the plan hook",
  );
  assert.equal(
    JSON.stringify(turn).includes("HIDDEN_PLAN_SECRET"),
    false,
    "public opening turn view hides plan secrets",
  );
  assert.equal(
    JSON.stringify(turn).includes("HIDDEN_PLAN_TURN"),
    false,
    "public opening turn view hides thread turns",
  );
  assert.equal(
    JSON.stringify(turn).includes("HIDDEN_PLAN_CONCLUSION"),
    false,
    "public opening turn view hides thread conclusions",
  );
  const snapshot = turn?.stateAfter;
  assert.deepEqual(
    snapshot?.npcs?.map((entry) => entry.id),
    ["npc:1", "npc:2", "npc:3", "npc:4"],
    "public NPC ids",
  );
  assert.deepEqual(
    snapshot?.npcs?.map((entry) => entry.knownToPlayer),
    [true, true, true, false],
    "public NPC known-name flags",
  );
  assert.equal(snapshot?.npcs?.[3]?.name, "Hooded stranger", "unknown NPC stores a description");
  assert.equal(snapshot?.quests?.length, 1, "public quest count");
  assert.equal(snapshot?.quests?.[0]?.id, "quest:1", "public quest id");
  assert.equal(snapshot?.quests?.[0]?.kind, "main", "public quest kind");
  assert.equal(snapshot?.quests?.[0]?.status, "active", "public quest status");
  assert.equal(snapshot?.facts?.length, 2, "public fact count");
  assert.equal(snapshot?.scene?.location, "The Lantern Tide harbor at low moon", "public scene location");
  assert.deepEqual(snapshot?.scene?.time, { day: 1, part: "morning" }, "opening public scene time");
  assert.equal(snapshot?.pendingCheck, null, "opening view has no pending check");
  assertNoHiddenKeys(turn, HIDDEN_TURN_KEYS, "opening turn view");
  assertNoHiddenKeys(turn, HIDDEN_CHECK_KEYS, "opening turn view");
  assertNoHiddenKeys(openingDetail.headTurn, HIDDEN_TURN_KEYS, "opening detail head turn");
  assert.equal(/pressure:\d+/u.test(JSON.stringify(turn)), false, "opening turn view hides pressure ids");

  const openingGm = await readGmTurn(ctx, campaignId, openingTurnId, "opening");
  assertIso(openingGm.gm.timing?.requestedAt, "opening requestedAt");
  assertIso(openingGm.gm.timing?.startedAt, "opening startedAt");
  assertIso(openingGm.gm.timing?.proseReadyAt, "opening proseReadyAt");
  assert.equal(openingGm.gm.checkDecision, null, "opening has no check decision");
  assert.equal(openingGm.gm.model?.modelName, SCRIPTED_MODEL_ID, "opening Narrator model");
  assert.equal(openingGm.gm.model?.finishReason, "stop", "opening Narrator finish reason");
  assert.equal(openingGm.gm.model?.repairAttempted, false, "normal opening made no repair call");
  assert.ok((openingGm.gm.model?.promptCharacters ?? 0) > 0, "opening Narrator prompt characters recorded");
  assert.equal(openingGm.gm.planCall?.status, "created", "opening Plan call status");
  assert.equal(openingGm.gm.planCall?.trigger, "opening", "opening Plan call trigger");
  assert.equal(openingGm.gm.planCall?.model?.modelName, SCRIPTED_MODEL_ID, "opening Plan model");
  assert.ok(
    (openingGm.gm.planCall?.model?.promptCharacters ?? 0) > 0,
    "opening Plan prompt characters recorded",
  );
  assert.equal(openingGm.gm.records?.status, "applied", "opening Records status");
  assert.equal(openingGm.gm.records?.model?.modelName, SCRIPTED_MODEL_ID, "opening Records model");
  assert.ok(
    (openingGm.gm.records?.model?.promptCharacters ?? 0) > 0,
    "opening Records prompt characters recorded",
  );
  assert.equal(openingGm.gm.plan?.hook, SCRIPTED_PLAN.hook, "GM opening turn includes the Story plan");
  assert.equal(openingGm.gm.plan?.chapter, 1, "GM opening plan starts at chapter 1");
  assert.equal(openingGm.gm.plan?.threads?.[0]?.stage, "open", "GM opening plan shows the main stage");
  assert.equal(openingGm.gm.plan?.threads?.[0]?.turn, SCRIPTED_PLAN.threads[0].turn, "GM plan turn");
  assert.equal(
    openingGm.gm.plan?.threads?.[0]?.conclusion,
    SCRIPTED_PLAN.threads[0].conclusion,
    "GM plan conclusion",
  );

  const startCalls = provider.callsSince(callsBeforeStart);
  const pitchCalls = startCalls.filter((call) => call.callKind === "pitch");
  assert.equal(pitchCalls.length, 1, "empty manual Start ran one Pitch call");
  assert.equal(pitchCalls[0]?.scenario, "opening", "Pitch scenario");
  assert.equal(pitchCalls[0]?.outcome, "completed", "Pitch call completed");
  const openingCalls = startCalls.filter((call) => call.callKind !== "pitch");
  assertScriptedCallKinds(openingCalls, ["plan", "narrator", "records"], "opening");
  assert.deepEqual(
    openingCalls.map((call) => call.scenario),
    ["opening", "opening", "opening"],
    "opening provider scenarios",
  );
  assert.deepEqual(
    openingCalls.map((call) => call.marker),
    ["delay", "delay", "delay"],
    "opening provider markers",
  );
  assert.equal(
    openingCalls.every((call) => call.signals.repair === false),
    true,
    "opening made no repair call",
  );
  assert.ok((openingCalls[0].durationMs ?? 0) >= 2_000, "opening Plan call used the phase delay");
  assert.ok((openingCalls[1].durationMs ?? 0) >= 9_000, "opening Narrator call used the scripted delay");

  const seed = await readRawCampaignSeed(ctx, campaignId);

  // Collapsed Ideas fill the composer and never send.
  const callsBeforeIdea = provider.totalCalls();
  const ideasDetails = element.locator('[data-testid="ideas"]');
  await ideasDetails.waitFor({ state: "visible", timeout: 10_000 });
  assert.equal(await ideasDetails.evaluate((node) => node.open), false, "Ideas start collapsed");
  await element.locator('[data-testid="ideas-toggle"]').click();
  await waitForCondition(async () => await ideasDetails.evaluate((node) => node.open), 5_000, "Ideas opened");
  const openingIdea = SCRIPTED_RECORDS.opening.suggestions[0];
  const openingIdeaKind = await browserProof.clickIdeaButton(page, 0);
  await delay(300);
  const afterIdea = await browserProof.composerState(page);
  assert.equal(openingIdeaKind, openingIdea.kind, "Idea chip exposes its action kind");
  assert.equal(afterIdea.sayChecked, openingIdea.kind === "say", "Idea filled the Say action type");
  assert.equal(afterIdea.doChecked, openingIdea.kind === "do", "Idea filled the Do action type");
  assert.equal(afterIdea.text, openingIdea.text, "Idea filled the composer");
  assert.equal(provider.totalCalls(), callsBeforeIdea, "Idea fill made no provider call");
  const ideaDetail = await readCampaignDetail(ctx, campaignId);
  assert.equal(ideaDetail.progress.headTurnId, openingTurnId, "Idea fill kept the head");
  assert.equal(ideaDetail.progress.nodeCount, 1, "Idea fill wrote no node");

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
  assert.deepEqual(
    detailAfterRestart.campaign?.traits,
    SCRIPTED_PLAN.traits,
    "restart replay keeps the opening Plan traits",
  );
  assert.equal(
    detailAfterRestart.revision,
    openingRevision,
    "restart replay made no traits write and kept the opening revision",
  );

  await browserProof.reloadTavola(page);
  await browserProof.waitForPlay(page);
  await element.locator('[data-testid="play-turn"]').waitFor({ state: "visible", timeout: 40_000 });
  const paragraphsAfterRestart = await element.locator('[data-testid="story"] p').allTextContents();
  assert.deepEqual(
    paragraphsAfterRestart,
    openingParagraphs,
    "same opening prose paragraphs after restart and reload",
  );
  await ui.capture("platform-story-opening-wide.png", '[data-testid="play-turn"]', {
    block: "center",
    mustBeVisible: ['[data-testid="story"]', '[data-testid="ideas"]'],
  });
  await ui.setNarrow();
  await ui.capture("platform-story-opening-390.png", '[data-testid="story"]', { block: "center" });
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

  // Act 1: one Say Turn with Check decision, Narrator, and Records calls plus recoverable notices.
  const callsBeforeAct1 = provider.totalCalls();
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
  await element.locator('[data-testid="story"]').waitFor({ state: "visible", timeout: 15_000 });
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
  const act1Paragraphs = await element.locator('[data-testid="story"] p').allTextContents();
  assert.equal(act1Paragraphs.length, 3, "Act 1 UI story paragraphs");
  assert.ok(act1Paragraphs.join("\n").includes("Nerissa lifts the lantern"), "Act 1 UI prose");
  assert.equal(
    ((await element.locator('[data-testid="turn-say"]').textContent()) ?? "").trim(),
    `"${act1Text}"`,
    "Act 1 UI Say line",
  );
  assert.equal(await element.locator('[data-testid="turn-action"]').count(), 0, "Say act has no Do label");
  const act1Notices = await element.locator('[data-testid="notice"]').allTextContents();
  assert.equal(act1Notices.length, 0, "Act 1 keeps Records link and target notices GM-only in the UI");
  const act1Gm = await readGmTurn(ctx, campaignId, act1TurnId, "Act 1");
  for (const expectedNotice of [
    "An unknown optional reference was removed.",
    "An NPC update target was not found.",
  ]) {
    assert.ok(
      (act1Gm.gm.notices ?? []).some((notice) => String(notice.message).includes(expectedNotice)),
      `Act 1 GM notice: ${expectedNotice}`,
    );
  }
  const act1TurnResponse = await ctx.api(
    `/api/tavola/campaigns/${encodeURIComponent(campaignId)}/turns/${encodeURIComponent(act1TurnId)}`,
  );
  assert.equal(act1TurnResponse.status, 200, "Act 1 GET turn");
  const act1View = act1TurnResponse.json?.turn;
  assert.deepEqual(act1View?.notices, [], "Act 1 normal view hides Records item notices");
  assert.equal(act1View?.kind, "act", "Act 1 turn view kind");
  assert.equal(act1View?.parentId, openingTurnId, "Act 1 turn view parent");
  assert.equal(act1View?.storyPoint, 2, "Act 1 turn view story point");
  assert.equal(act1View?.prose, SCRIPTED_PROSE.act1, "Act 1 turn prose");
  assert.equal(act1View?.recap, SCRIPTED_RECORDS.act1.recap, "Act 1 turn recap");
  assert.deepEqual(act1View?.suggestions, SCRIPTED_RECORDS.act1.suggestions, "Act 1 turn Ideas");
  assert.deepEqual(
    act1View?.stateAfter?.npcs?.map((entry) => entry.id),
    ["npc:1", "npc:2", "npc:3", "npc:4", "npc:5"],
    "Act 1 created the new NPC",
  );
  assertNoHiddenKeys(act1View, HIDDEN_TURN_KEYS, "Act 1 turn view");
  const act1Calls = provider.callsSince(callsBeforeAct1);
  assertScriptedCallKinds(act1Calls, ["decision", "narrator", "records"], "Act 1");
  assert.deepEqual(
    act1Calls.map((call) => call.scenario),
    ["act1", "act1", "act1"],
    "Act 1 provider scenarios",
  );

  // Quests shows offered quests under Leads and active quests under Quests.
  await browserProof.openCampaignTab(page, "quests");
  await element.locator('[data-testid="leads-list"]').waitFor({ state: "visible", timeout: 10_000 });
  const leadsText = await element.locator('[data-testid="leads-list"]').innerText();
  const questsText = await element.locator('[data-testid="quests-list"]').innerText();
  assert.ok(leadsText.includes("Inspect the Lock Chain"), "offered quest appears under Leads");
  assert.equal(leadsText.includes("Light the Lantern Tower"), false, "active quest stays out of Leads");
  assert.ok(questsText.includes("Light the Lantern Tower"), "active quest appears under Quests");
  assert.equal(questsText.includes("Inspect the Lock Chain"), false, "offered quest stays out of Quests");
  await element.locator('[data-testid="tab-play"]').click();
  await element.locator('[data-testid="composer-send"]').waitFor({ state: "visible", timeout: 15_000 });

  // Turn notes: one quiet row below the composer annotates the loaded head
  // Turn. Every operation here makes no provider call.
  const callsBeforeNotes = provider.totalCalls();
  const turnNotes = element.locator('[data-testid="turn-notes"]');
  await turnNotes.waitFor({ state: "visible", timeout: 15_000 });
  const notesOrder = await element.locator('[data-testid="composer"]').evaluate((composerNode) => {
    const root = composerNode.getRootNode();
    const notesNode = root.querySelector('[data-testid="turn-notes"]');
    if (!notesNode) return "missing";
    return composerNode.compareDocumentPosition(notesNode) & Node.DOCUMENT_POSITION_FOLLOWING
      ? "after"
      : "before";
  });
  assert.equal(notesOrder, "after", "turn notes sit after the composer in DOM order");
  const upButton = element.locator('[data-testid="turn-notes-up"]');
  const downButton = element.locator('[data-testid="turn-notes-down"]');
  await ui.waitEnabled(upButton, "Thumbs up is enabled after the feedback load");
  assert.equal(await upButton.getAttribute("aria-pressed"), "false", "head turn starts unrated");
  assert.equal(await downButton.getAttribute("aria-pressed"), "false", "thumbs down starts unpressed");

  // Keyboard use: focus the thumb button and activate it with Enter.
  await upButton.focus();
  assert.equal(
    await upButton.evaluate((node) => node.getRootNode()?.activeElement === node),
    true,
    "Thumbs up received keyboard focus",
  );
  await page.keyboard.press("Enter");
  await waitForCondition(
    async () => (await upButton.getAttribute("aria-pressed")) === "true",
    10_000,
    "thumbs up pressed by keyboard",
  );
  assert.equal(await downButton.getAttribute("aria-pressed"), "false", "thumbs down stays unpressed");

  // The thumbs are mutually exclusive toggles: switch, then clear.
  await downButton.click();
  await waitForCondition(
    async () => (await downButton.getAttribute("aria-pressed")) === "true",
    10_000,
    "thumbs down switched on",
  );
  assert.equal(await upButton.getAttribute("aria-pressed"), "false", "switch cleared thumbs up");
  await downButton.click();
  await waitForCondition(
    async () => (await downButton.getAttribute("aria-pressed")) === "false",
    10_000,
    "active thumb cleared the rating",
  );
  assert.equal(await upButton.getAttribute("aria-pressed"), "false", "clear left thumbs up unpressed");
  await upButton.click();
  await waitForCondition(
    async () => (await upButton.getAttribute("aria-pressed")) === "true",
    10_000,
    "thumbs up set again",
  );

  // Add note opens the inline editor. Cancel keeps the unsaved draft.
  const openNoteButton = element.locator('[data-testid="turn-notes-open"]');
  assert.equal(
    ((await openNoteButton.textContent()) ?? "").trim(),
    "Add note",
    "row offers Add note with no saved note",
  );
  await openNoteButton.click();
  const noteText = element.locator('[data-testid="turn-notes-text"]');
  await noteText.waitFor({ state: "visible", timeout: 10_000 });
  const noteValue = "First line <b>not bold</b>.\nSecond line stays.";
  await noteText.fill(noteValue);
  await element.locator('[data-testid="turn-notes-cancel"]').click();
  await waitForCondition(
    async () => (await element.locator('[data-testid="turn-notes-text"]').count()) === 0,
    5_000,
    "Cancel collapsed the editor",
  );
  await openNoteButton.click();
  await noteText.waitFor({ state: "visible", timeout: 10_000 });
  assert.equal(await noteText.inputValue(), noteValue, "Cancel kept the unsaved draft");

  // A confirmed save announces politely and moves neither focus nor scroll.
  // The request disables only this control, so the click itself can drop
  // focus while the request runs. The check is that the confirmed result
  // adds no focus or scroll move of its own: the row keeps its position and
  // the background load after the reload keeps focus where it was.
  await browserProof.scrollTavolaElement(page, '[data-testid="turn-notes"]');
  const rowBoxBefore = await element.locator('[data-testid="turn-notes-row"]').boundingBox();
  const saveButton = element.locator('[data-testid="turn-notes-save"]');
  await saveButton.click();
  await waitForCondition(
    async () =>
      ((await element.locator('[data-testid="turn-notes-notice"]').textContent()) ?? "").includes(
        "Note saved.",
      ),
    10_000,
    "note saved notice",
  );
  const rowBoxAfter = await element.locator('[data-testid="turn-notes-row"]').boundingBox();
  assert.equal(rowBoxAfter?.y, rowBoxBefore?.y, "the confirmed save did not move the control");
  const liveRegion = element.locator('.tavola-sr[role="status"]');
  assert.equal(
    ((await liveRegion.textContent()) ?? "").trim(),
    "Note saved.",
    "the confirmed save announced politely",
  );

  // The saved note renders as plain text with its line breaks, never HTML.
  await element.locator('[data-testid="turn-notes-cancel"]').click();
  const savedNote = element.locator('[data-testid="turn-notes-note"]');
  await savedNote.waitFor({ state: "visible", timeout: 10_000 });
  assert.equal((await savedNote.textContent()) ?? "", noteValue, "saved note keeps the exact multiline text");
  assert.equal(
    await savedNote.evaluate((node) => node.innerHTML.includes("<b>")),
    false,
    "note text is not parsed as HTML",
  );
  assert.equal(
    await element.locator('[data-testid="turn-notes-saved"] b').count(),
    0,
    "no bold element comes from note text",
  );
  assert.equal(
    ((await openNoteButton.textContent()) ?? "").trim(),
    "Edit note",
    "row offers Edit note with a saved note",
  );

  // Reload: the rating and the note persist from the server. The background
  // load announces nothing and moves no focus.
  await browserProof.reloadTavola(page);
  await browserProof.waitForPlay(page);
  await element.locator('[data-testid="play-turn"]').waitFor({ state: "visible", timeout: 40_000 });
  const focusBeforeLoad = await page.evaluate(() => document.activeElement?.tagName ?? null);
  const upAfterReload = element.locator('[data-testid="turn-notes-up"]');
  await waitForCondition(
    async () => (await upAfterReload.getAttribute("aria-pressed")) === "true",
    15_000,
    "rating persisted after reload",
  );
  const noteAfterReload = element.locator('[data-testid="turn-notes-note"]');
  await noteAfterReload.waitFor({ state: "visible", timeout: 15_000 });
  assert.equal((await noteAfterReload.textContent()) ?? "", noteValue, "note persisted after reload");
  const focusAfterLoad = await page.evaluate(() => document.activeElement?.tagName ?? null);
  assert.equal(focusAfterLoad, focusBeforeLoad, "the background load did not move focus");
  assert.equal(
    ((await liveRegion.textContent()) ?? "").includes("Note saved."),
    false,
    "the background load after reload announced nothing",
  );

  // Edit changes the note and keeps the rating.
  await element.locator('[data-testid="turn-notes-open"]').click();
  const editText = element.locator('[data-testid="turn-notes-text"]');
  await editText.waitFor({ state: "visible", timeout: 10_000 });
  assert.equal(await editText.inputValue(), noteValue, "Edit opens with the saved note");
  const editedValue = "Edited note line.";
  await editText.fill(editedValue);
  await element.locator('[data-testid="turn-notes-save"]').click();
  await waitForCondition(
    async () =>
      ((await element.locator('[data-testid="turn-notes-notice"]').textContent()) ?? "").includes(
        "Note saved.",
      ),
    10_000,
    "edited note saved",
  );
  await element.locator('[data-testid="turn-notes-cancel"]').click();
  await waitForCondition(
    async () =>
      ((await element.locator('[data-testid="turn-notes-note"]').textContent()) ?? "") === editedValue,
    10_000,
    "edited note rendered",
  );
  assert.equal(
    await element.locator('[data-testid="turn-notes-up"]').getAttribute("aria-pressed"),
    "true",
    "editing the note kept the rating",
  );

  // Clearing the rating leaves the note unchanged.
  await element.locator('[data-testid="turn-notes-up"]').click();
  await waitForCondition(
    async () =>
      (await element.locator('[data-testid="turn-notes-up"]').getAttribute("aria-pressed")) === "false",
    10_000,
    "rating cleared with a saved note",
  );
  assert.equal(
    (await element.locator('[data-testid="turn-notes-note"]').textContent()) ?? "",
    editedValue,
    "clearing the rating kept the note",
  );

  // Delete uses a small inline confirmation and leaves the rating unchanged.
  await element.locator('[data-testid="turn-notes-down"]').click();
  await waitForCondition(
    async () =>
      (await element.locator('[data-testid="turn-notes-down"]').getAttribute("aria-pressed")) === "true",
    10_000,
    "thumbs down set before delete",
  );
  await element.locator('[data-testid="turn-notes-delete"]').click();
  const confirmDelete = element.locator('[data-testid="turn-notes-delete-confirm"]');
  await confirmDelete.waitFor({ state: "visible", timeout: 10_000 });
  await confirmDelete.click();
  await waitForCondition(
    async () => (await element.locator('[data-testid="turn-notes-note"]').count()) === 0,
    10_000,
    "confirmed delete removed the note",
  );
  assert.equal(
    await element.locator('[data-testid="turn-notes-down"]').getAttribute("aria-pressed"),
    "true",
    "deleting the note kept the rating",
  );

  // Clean up so later steps see no annotation, then prove zero provider calls.
  await element.locator('[data-testid="turn-notes-down"]').click();
  await waitForCondition(
    async () =>
      (await element.locator('[data-testid="turn-notes-down"]').getAttribute("aria-pressed")) === "false",
    10_000,
    "rating cleared for cleanup",
  );
  assert.equal(provider.totalCalls(), callsBeforeNotes, "turn note operations made no provider call");

  // Act 2: one Do Turn with phase labels and streaming-free wait states.
  const callsBeforeAct2 = provider.totalCalls();
  const act2Text = `Check the lock chain with Sister Halden. ${SCRIPTED_MARKERS.act2}`;
  const act2Ui = await browserProof.sendActViaUi(page, { kind: "do", text: act2Text });
  const act2TurnId = act2Ui.body.turnId;
  const act2RequestId = act2Ui.body.requestId;
  assert.equal(act2Ui.requestBody?.expectedHeadRequestId, act1RequestId, "Act 2 expected head");
  assert.deepEqual(act2Ui.requestBody?.action, { kind: "do", text: act2Text }, "Act 2 action payload");
  await element.locator('[data-testid="act-running"]').waitFor({ state: "visible", timeout: 10_000 });
  await waitForActPhase(element, "deciding", "Act 2");
  assert.equal(
    ((await element.locator('[data-testid="act-phase"]').textContent()) ?? "").trim(),
    "Deciding…",
    "Act 2 deciding phase label",
  );
  assert.equal(
    await element.locator('[data-testid="act-cancel"]').count(),
    1,
    "Cancel is shown while deciding",
  );
  await waitForActPhase(element, "writing", "Act 2");
  assert.equal(
    ((await element.locator('[data-testid="act-phase"]').textContent()) ?? "").trim(),
    "Writing the story",
    "Act 2 writing phase label",
  );
  await waitForActPhase(element, "recording", "Act 2");
  assert.equal(
    ((await element.locator('[data-testid="act-phase"]').textContent()) ?? "").trim(),
    "Updating records",
    "Act 2 recording phase label",
  );
  await waitForCondition(
    async () => (await element.locator('[data-testid="act-cancel"]').count()) === 0,
    5_000,
    "Cancel is hidden from recording on",
  );
  await browserProof.waitForPlayAction(page, act2Text, 40_000);
  await element.locator('[data-testid="story"]').waitFor({ state: "visible", timeout: 15_000 });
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
  assert.deepEqual(
    act2Detail.headTurn?.stateAfter?.scene?.time,
    { day: 1, part: "evening" },
    "Act 2 advanced the public scene time",
  );
  assert.equal(
    ((await element.locator('[data-testid="turn-action"]').textContent()) ?? "").trim(),
    `You do: ${act2Text}`,
    "Act 2 UI action line",
  );
  assert.equal(await element.locator('[data-testid="notice"]').count(), 0, "Act 2 UI has no notices");
  const act2Paragraphs = await element.locator('[data-testid="story"] p').allTextContents();
  assert.ok(act2Paragraphs.join("\n").includes("The lock chain hangs slack"), "Act 2 UI prose");
  assert.equal(
    ((await element.locator('[data-testid="play-recap"]').textContent()) ?? "").trim(),
    SCRIPTED_RECORDS.act2.recap,
    "Act 2 UI recap",
  );
  const act2Calls = provider.callsSince(callsBeforeAct2);
  assertScriptedCallKinds(act2Calls, ["decision", "narrator", "records"], "Act 2");
  assert.deepEqual(
    act2Calls.map((call) => call.scenario),
    ["act2", "act2", "act2"],
    "Act 2 provider scenarios",
  );
  assert.equal(
    act2Calls.every((call) => (call.durationMs ?? 0) >= 2_000),
    true,
    "Act 2 provider calls used the phase delays",
  );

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
  const unknownNpcHeading = (
    (await element.locator('[data-testid="npc-record"][data-record-id="npc:4"] h4').textContent()) ?? ""
  ).trim();
  assert.ok(
    unknownNpcHeading.includes("Hooded stranger (name not known)"),
    "People marks the unknown NPC name",
  );
  await element.locator('[data-testid="correction-details-npc-4"] summary').click();
  const knownSelect = element.locator('[data-testid="correction-field-npc-4-knownToPlayer"]');
  await knownSelect.waitFor({ state: "visible", timeout: 10_000 });
  assert.equal(await knownSelect.inputValue(), "false", "unknown NPC known-name select starts No");
  assert.equal(
    await knownSelect.evaluate((node) => node.labels?.[0]?.textContent?.trim() ?? ""),
    "Player knows the name",
    "known-name select label",
  );
  assert.deepEqual(
    await knownSelect.evaluate((node) =>
      [...node.options].map((option) => ({ value: option.value, label: option.textContent?.trim() })),
    ),
    [
      { value: "true", label: "Yes" },
      { value: "false", label: "No" },
    ],
    "known-name select options",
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
  const npc5Plan = (
    (await element
      .locator('[data-testid="npc-record"][data-record-id="npc:5"] [data-testid="npc-plan"]')
      .textContent()) ?? ""
  ).trim();
  assert.ok(npc5Plan.includes("Keep the tower door sealed until dawn."), "npc:5 plan want");
  assert.ok(npc5Plan.includes("Check the lock chain at the tower foot."), "npc:5 plan nextAction");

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
    block: "center",
    mustBeVisible: [
      '[data-testid="npc-plan"]',
      '[data-testid="npc-knows"]',
      '[data-testid="correction-details-npc-1"]',
    ],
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
  assert.equal(
    Object.prototype.hasOwnProperty.call(correctionView ?? {}, "model"),
    false,
    "normal correction view hides model metrics",
  );
  assert.equal(correctionView?.action, null, "correction has no action");
  assert.equal(correctionView?.parentId, act2TurnId, "correction parent");
  assert.equal(correctionView?.prose, "", "correction has no story prose");
  assert.deepEqual(correctionView?.suggestions, [], "correction has no Ideas");
  assert.equal(correctionView?.recap, SCRIPTED_RECORDS.act2.recap, "correction inherits the Act 2 recap");
  assert.deepEqual(
    correctionView?.correction,
    {
      edits: [
        {
          kind: "npc",
          id: "npc:1",
          fields: ["summary"],
          recordLabel: "Nerissa Vale",
          values: [{ field: "summary", label: "Summary", text: editedSummary }],
        },
      ],
    },
    "correction view lists the public field edit with its new value",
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
  assert.equal(await ui.textOf("scene-time"), "Time: Day 1, evening", "World shows the scene time");
  assert.equal(
    await ui.textOf("carrying-line"),
    "Carrying: The player carries a brass harbor key from the ferry pilot; Sister Halden keeps the spare key to the lantern tower door",
    "World shows the Carrying list",
  );
  assert.equal(
    await ui.textOf("traits-line"),
    "Strengths: charm, stealth, trickery. Weakness: brawling",
    "World shows the character traits line",
  );
  assert.equal(
    ((await element.locator('[data-testid="world-gm-notes-hint"]').textContent()) ?? "").trim(),
    "Turn on GM notes to correct pressures.",
    "World shows the GM notes hint while GM notes is off",
  );
  assert.equal(await element.locator('[data-testid="pressure-record"]').count(), 0, "World hides pressures");
  await element.locator('[data-testid="gm-notes-toggle"]').click();
  await waitForCondition(
    async () => (await element.locator('[data-testid="pressure-record"]').count()) === 1,
    15_000,
    "World loads the single plan pressure",
  );
  assert.equal(
    await element.locator('[data-testid="pressure-record"][data-record-id="pressure:1"]').count(),
    1,
    "World shows the code-owned plan pressure",
  );
  assert.equal(
    await element.locator('[data-testid="pressure-record"][data-record-id="pressure:2"]').count(),
    0,
    "World has no extra pressure",
  );
  assert.ok(
    (await element.locator('[data-testid="pressure-clock"]').count()) > 0,
    "World shows pressure clocks with GM notes on",
  );
  const pressureText = await element.locator('[data-testid="pressure-record"]').innerText();
  assert.ok(pressureText.includes("Moves:"), "pressure shows its move list");
  assert.ok(pressureText.includes("Water reaches the market steps."), "pressure shows its first plan move");
  assert.equal(pressureText.includes("Next move:"), false, "pressure has no old nextMove field");
  assert.equal(pressureText.includes("Actor:"), false, "pressure has no old actorId field");
  const storyPlanDetails = element.locator('[data-testid="story-plan"]');
  await storyPlanDetails.waitFor({ state: "visible", timeout: 15_000 });
  assert.equal(
    await storyPlanDetails.evaluate((node) => node.open),
    false,
    "Story plan (spoilers) starts collapsed",
  );
  assert.ok(
    ((await storyPlanDetails.locator("summary").textContent()) ?? "").trim() === "Story plan (spoilers)",
    "Story plan section has its spoiler label",
  );
  await storyPlanDetails.locator("summary").click();
  await waitForCondition(
    async () => await storyPlanDetails.evaluate((node) => node.open),
    5_000,
    "Story plan opens",
  );
  const storyPlanText = await storyPlanDetails.innerText();
  assert.ok(storyPlanText.includes(SCRIPTED_PLAN.hook), "Story plan shows the hidden hook when opened");
  assert.ok(storyPlanText.includes("HIDDEN_PLAN_SECRET"), "Story plan shows thread secrets when opened");
  assert.ok(storyPlanText.includes("HIDDEN_PLAN_TURN"), "Story plan shows thread turns when opened");
  assert.ok(
    storyPlanText.includes("HIDDEN_PLAN_CONCLUSION"),
    "Story plan shows thread conclusions when opened",
  );
  assert.ok(storyPlanText.includes("Chapter:"), "Story plan shows the chapter field when opened");
  assert.ok(storyPlanText.includes("stage open"), "Story plan shows the main stage when opened");
  await ui.capture("platform-story-story-plan.png", '[data-testid="story-plan-card"]', {
    block: "center",
    mustBeVisible: ['[data-testid="story-plan"]'],
  });

  await browserProof.openCampaignTab(page, "facts");
  await waitForCondition(
    async () => {
      const text = await element.locator('[data-testid="campaign-facts"]').innerText();
      return text.includes("A red lamp flickers under the quay.");
    },
    15_000,
    "GM Facts shows the closed scene fact",
  );
  await element.locator('[data-testid="gm-notes-toggle"]').click();
  await waitForCondition(
    async () => {
      const text = await element.locator('[data-testid="campaign-facts"]').innerText();
      return !text.includes("A red lamp flickers under the quay.");
    },
    10_000,
    "Public Facts hides the closed scene fact",
  );
  const publicFactsText = await element.locator('[data-testid="campaign-facts"]').innerText();
  assert.ok(
    publicFactsText.includes("Sister Halden keeps the spare key to the lantern tower door."),
    "Public Facts keeps active and lasting facts",
  );
  assert.equal(
    await element.locator('[data-testid="gm-notes-toggle"]').getAttribute("aria-pressed"),
    "false",
    "GM notes turned off on Facts",
  );

  // Settings Records picker, separate save, clear, and default state.
  const revisionBeforeRecords = (await readCampaignDetail(ctx, campaignId)).revision;
  await element.locator('[data-testid="tab-settings"]').click();
  await element.locator('[data-testid="settings-screen"]').waitFor({ state: "visible", timeout: 15_000 });
  assert.equal(
    ((await element.locator('[data-testid="settings-records-help"]').textContent()) ?? "").trim(),
    "Decides when a roll is needed and updates records and ideas. A fast model is fine.",
    "Records model help text",
  );
  assert.equal(
    ((await element.locator('[data-testid="settings-planning-current-model"]').textContent()) ?? "").trim(),
    "Same as Narrator",
    "Planning model defaults to Same as Narrator",
  );
  assert.equal(
    ((await element.locator('[data-testid="settings-records-model"]').last().textContent()) ?? "").trim(),
    "Same as Narrator",
    "Records model defaults to Same as Narrator",
  );
  assert.equal(
    await element.locator('[data-testid="settings-records-selected"]').count(),
    0,
    "Records selection notice is hidden before a pick",
  );
  assert.equal(
    await element.locator('[data-testid="settings-records-clear"]').count(),
    0,
    "Records clear is hidden for Same as Narrator",
  );
  const pickedRecords = await browserProof.selectSettingsRecordsConnectionViaUi(page, connection.displayName);
  assert.equal(
    pickedRecords.notice,
    "Records connection selected. Select Save records connection to keep it.",
    "Records picker notice",
  );
  assert.ok(
    pickedRecords.selectedText.includes(SCRIPTED_MODEL_ID),
    "Records picker shows the selected model name",
  );
  assert.equal(pickedRecords.modelText, SCRIPTED_MODEL_ID, "Records model line shows the selected model");
  const saveRecordsPromise = page.waitForResponse(
    (candidate) =>
      candidate.request().method() === "PATCH" &&
      new URL(candidate.url()).pathname === `/api/tavola/campaigns/${encodeURIComponent(campaignId)}`,
    { timeout: 30_000 },
  );
  await element.locator('[data-testid="settings-save-records"]').click();
  const saveRecordsResponse = await saveRecordsPromise;
  const saveRecordsBody = await saveRecordsResponse.json();
  const saveRecordsRequest = saveRecordsResponse.request().postDataJSON();
  assert.equal(
    saveRecordsResponse.status(),
    200,
    `Save records connection status: ${saveRecordsResponse.status()} ${JSON.stringify(saveRecordsBody)}`,
  );
  assert.deepEqual(
    saveRecordsRequest,
    { expectedRevision: revisionBeforeRecords, recordsConnectionId: connection.id },
    "Save records connection PATCH sends only the records connection and revision",
  );
  assert.equal(
    saveRecordsBody?.campaign?.recordsConnectionId,
    connection.id,
    "Save records connection stores the scripted Connection",
  );
  assert.ok(saveRecordsBody?.revision > revisionBeforeRecords, "Save records connection bumped the revision");
  await element
    .locator('[data-testid="settings-records-save-notice"]')
    .filter({ hasText: "Records connection saved." })
    .waitFor({ state: "visible", timeout: 15_000 });
  const revisionAfterRecords = saveRecordsBody.revision;

  await element.locator('[data-testid="settings-records-clear"]').click();
  await element
    .locator('[data-testid="settings-records-notice"]')
    .filter({ hasText: "Same as Narrator selected. Select Save records connection to keep it." })
    .waitFor({ state: "visible", timeout: 10_000 });
  const clearRecordsPromise = page.waitForResponse(
    (candidate) =>
      candidate.request().method() === "PATCH" &&
      new URL(candidate.url()).pathname === `/api/tavola/campaigns/${encodeURIComponent(campaignId)}`,
    { timeout: 30_000 },
  );
  await element.locator('[data-testid="settings-save-records"]').click();
  const clearRecordsResponse = await clearRecordsPromise;
  const clearRecordsBody = await clearRecordsResponse.json();
  const clearRecordsRequest = clearRecordsResponse.request().postDataJSON();
  assert.equal(
    clearRecordsResponse.status(),
    200,
    `Clear records connection status: ${clearRecordsResponse.status()} ${JSON.stringify(clearRecordsBody)}`,
  );
  assert.deepEqual(
    clearRecordsRequest,
    { expectedRevision: revisionAfterRecords, recordsConnectionId: null },
    "Clear records connection PATCH sends null and the current revision",
  );
  assert.equal(
    clearRecordsBody?.campaign?.recordsConnectionId,
    null,
    "Clear records connection returns to Same as Narrator",
  );
  await element
    .locator('[data-testid="settings-records-save-notice"]')
    .filter({ hasText: "Records connection saved." })
    .waitFor({ state: "visible", timeout: 15_000 });
  await waitForCondition(
    async () =>
      (
        (await element.locator('[data-testid="settings-records-model"]').last().textContent()) ?? ""
      ).trim() === "Same as Narrator",
    10_000,
    "Records model line returned to Same as Narrator",
  );

  // A Records failure commits the prose, shows the notice, and offers working links.
  await element.locator('[data-testid="tab-play"]').click();
  await element.locator('[data-testid="composer-send"]').waitFor({ state: "visible", timeout: 15_000 });
  const callsBeforeRecordsFail = provider.totalCalls();
  const failText = `Check the tide gauge before the next climb. ${SCRIPTED_MARKERS.recordsFail}`;
  const failUi = await browserProof.sendActViaUi(page, { kind: "do", text: failText });
  const failTurnId = failUi.body.turnId;
  const failRequestId = failUi.body.requestId;
  assert.equal(
    failUi.requestBody?.expectedHeadRequestId,
    correctionRequestId,
    "Records failure act expected head",
  );
  await browserProof.waitForPlayAction(page, failText, 40_000);
  await element.locator('[data-testid="story"]').waitFor({ state: "visible", timeout: 15_000 });
  const failDetail = await waitForCampaignDetail(
    ctx,
    campaignId,
    (detail) =>
      detail.progress?.headTurnId === failTurnId &&
      detail.progress?.headRequestId === failRequestId &&
      detail.progress?.inflightJobId === null,
    "Records failure head",
  );
  assert.equal(failDetail.progress.nodeCount, 5, "Records failure act added the fifth Progress node");
  assert.equal(failDetail.headTurn?.storyPoint, 4, "Records failure act story point");
  const failParagraphs = await element.locator('[data-testid="story"] p').allTextContents();
  assert.deepEqual(
    failParagraphs,
    SCRIPTED_PROSE.recordsFail.split(/\n{2,}/u),
    "Records failure keeps the prose",
  );
  assert.equal(
    ((await element.locator('[data-testid="play-recap"]').textContent()) ?? "").trim(),
    "The tide gauge needle sticks at the high mark.",
    "Records failure recap falls back to the prose first sentence",
  );
  const failNotices = await element.locator('[data-testid="notice"]').allTextContents();
  assert.ok(
    failNotices.some((text) =>
      text.includes(
        "Story saved. Records were not updated for this turn. Use Correct in People, Quests, or Facts, or regenerate the turn in History.",
      ),
    ),
    "Records failure notice is shown",
  );
  assert.equal(
    await element.locator('[data-testid="records-failed-actions"]').isVisible(),
    true,
    "Records failure actions are visible",
  );
  assert.equal(
    await element.locator('[data-testid="records-failed-history"]').isVisible(),
    true,
    "Records failure History link is visible",
  );
  assert.equal(
    await element.locator('[data-testid="records-failed-correct"]').isVisible(),
    true,
    "Records failure Correct link is visible",
  );
  const failCalls = provider.callsSince(callsBeforeRecordsFail);
  assertScriptedCallKinds(failCalls, ["decision", "narrator", "records", "records"], "Records failure");
  assert.deepEqual(
    failCalls.map((call) => call.scenario),
    ["recordsFail", "recordsFail", "recordsFail", "recordsFail"],
    "Records failure provider scenarios",
  );
  assert.deepEqual(
    failCalls.map((call) => call.isRepair),
    [false, false, false, true],
    "Records failure used one repair call",
  );
  const failTurnResponse = await ctx.api(
    `/api/tavola/campaigns/${encodeURIComponent(campaignId)}/turns/${encodeURIComponent(failTurnId)}`,
  );
  assert.equal(failTurnResponse.status, 200, "Records failure GET turn");
  const failView = failTurnResponse.json?.turn;
  assert.equal(failView?.prose, SCRIPTED_PROSE.recordsFail, "Records failure turn stores the prose");
  assert.deepEqual(failView?.suggestions, [], "Records failure turn has no Ideas");
  assert.ok(
    (failView?.notices ?? []).some((entry) => entry.code === "records_failed"),
    "Records failure notice code is stored",
  );
  assertNoHiddenKeys(failView, HIDDEN_TURN_KEYS, "Records failure turn view");
  const failGm = await readGmTurn(ctx, campaignId, failTurnId, "Records failure");
  assert.equal(failGm.gm.records?.status, "failed", "Records failure GM status");
  assert.equal(failGm.gm.records?.failureCode, "format_invalid", "Records failure GM code");
  assert.equal(failGm.gm.records?.model?.repairAttempted, true, "Records failure GM repair flag");
  assert.equal(failGm.gm.checkDecision?.status, "none", "Records failure decision status");
  assertIso(failGm.gm.timing?.requestedAt, "Records failure requestedAt");
  assertIso(failGm.gm.timing?.proseReadyAt, "Records failure proseReadyAt");
  const callsBeforeCorrectLink = provider.totalCalls();
  await element.locator('[data-testid="records-failed-correct"]').click();
  await element.locator('[data-testid="campaign-people"]').waitFor({ state: "visible", timeout: 10_000 });
  assert.equal(provider.totalCalls(), callsBeforeCorrectLink, "Records failure Correct link made no call");
  await element.locator('[data-testid="tab-play"]').click();
  await element.locator('[data-testid="composer-send"]').waitFor({ state: "visible", timeout: 15_000 });

  // First check flow: decided check, labeled panel, no pre-roll leak, then Roll with the keyboard.
  const check1StoryPoint = 5;
  const check1Text = `Cross the flooded stair to the lantern tower. ${SCRIPTED_MARKERS.checkRoll}`;
  const callsBeforeCheck1 = provider.totalCalls();
  const check1Ui = await browserProof.sendActViaUi(page, { kind: "do", text: check1Text });
  const check1TurnId = check1Ui.body.turnId;
  const check1JobId = check1Ui.body.jobId;
  const check1RequestId = check1Ui.body.requestId;
  assert.equal(check1Ui.requestBody?.requestId, check1RequestId, "check 1 UI request id");
  assert.equal(
    check1Ui.requestBody?.expectedHeadRequestId,
    failRequestId,
    "check 1 expected head is the records failure head",
  );
  assert.deepEqual(check1Ui.requestBody?.action, { kind: "do", text: check1Text }, "check 1 action payload");
  await element.locator('[data-testid="pending-check"]').waitFor({ state: "visible", timeout: 40_000 });
  const check1Detail = await waitForCampaignDetail(
    ctx,
    campaignId,
    (detail) =>
      detail.progress?.headTurnId === check1TurnId &&
      detail.progress?.headRequestId === check1RequestId &&
      detail.progress?.inflightJobId === null,
    "check 1 head",
  );
  assert.equal(check1Detail.progress.nodeCount, 6, "check 1 added the sixth Progress node");
  assert.equal(check1Detail.headTurn?.kind, "act", "check 1 head kind");
  assert.equal(check1Detail.headTurn?.storyPoint, check1StoryPoint, "check 1 story point");
  assert.deepEqual(check1Detail.headTurn?.action, { kind: "do", text: check1Text }, "check 1 action");
  const check1Calls = provider.callsSince(callsBeforeCheck1);
  assertScriptedCallKinds(check1Calls, ["decision", "narrator", "records"], "check 1");
  assert.deepEqual(
    check1Calls.map((call) => call.scenario),
    ["checkRoll", "checkRoll", "checkRoll"],
    "check 1 provider scenarios",
  );

  const check1Offer = offerForScriptedDecision(SCRIPTED_DECISIONS.checkRoll);
  const check1CheckId = checkIdFor(check1StoryPoint, deriveRngKey(seed, check1TurnId));
  const expectedCheck1Result = rollCheck({
    seed,
    checkId: check1CheckId,
    offer: check1Offer,
    sha256: sha256Hex,
  });
  const expectedCheck1Public = publicCheckView({
    id: check1CheckId,
    offer: check1Offer,
    rulesVersion: CHECK_RULES_VERSION,
  });
  await assertPublicCheckResponses(ctx, campaignId, check1JobId, check1TurnId, "check 1");
  const check1TurnResponse = await ctx.api(
    `/api/tavola/campaigns/${encodeURIComponent(campaignId)}/turns/${encodeURIComponent(check1TurnId)}`,
  );
  assert.equal(check1TurnResponse.status, 200, "check 1 GET turn");
  const check1View = check1TurnResponse.json?.turn;
  assert.deepEqual(
    check1View?.stateAfter?.pendingCheck,
    expectedCheck1Public,
    "check 1 public pending check matches the public view",
  );
  assert.deepEqual(check1View?.check, expectedCheck1Public, "check 1 public turn check view");
  assert.deepEqual(
    check1View?.suggestions,
    [],
    "Ideas from Records are dropped on an act that offers a check",
  );
  assertNoHiddenKeys(check1View, HIDDEN_TURN_KEYS, "check 1 turn view");
  assertNoHiddenKeys(check1View, HIDDEN_CHECK_KEYS, "check 1 turn view");

  assert.equal(
    ((await element.locator('[data-testid="pending-check"] h3').textContent()) ?? "").trim(),
    "The GM calls for a roll",
    "check panel heading",
  );
  assert.equal(await ui.textOf("check-action"), `Your action: ${check1Text}`, "check panel action line");
  assert.equal(await ui.textOf("check-tier"), "Risky", "check panel tier");
  assert.equal(
    await ui.textOf("check-target"),
    `d20, needs ${CHECK_TIER_TABLE.risky.successAt}+`,
    "check panel target line",
  );
  assert.equal(await ui.textOf("check-stake"), check1Offer.stake, "UI stake");
  assert.equal(await ui.textOf("check-natural-note"), CHECK_NATURAL_NOTE, "check panel natural note");
  const bandExpectations = [
    { key: "success", label: "Success", detail: null },
    { key: "miss", label: "Miss", detail: null },
  ];
  for (const entry of bandExpectations) {
    assert.equal(await ui.textOf(`check-label-${entry.key}`), entry.label, `UI band label ${entry.key}`);
    assert.equal(
      await ui.textOf(`check-percent-${entry.key}`),
      `${expectedCheck1Public.percent[entry.key]}%`,
      `UI band percent ${entry.key}`,
    );
    if (entry.detail) {
      assert.equal(await ui.textOf(`check-detail-${entry.key}`), entry.detail, `UI band detail ${entry.key}`);
    } else {
      assert.equal(
        await element.locator(`[data-testid="check-detail-${entry.key}"]`).count(),
        0,
        "UI success band has no detail",
      );
    }
  }
  for (const removedTestId of [
    "check-formula",
    "check-success-at",
    "check-cost-at",
    "check-pressure",
    "check-label-cost",
    "check-detail-cost",
  ]) {
    assert.equal(
      await element.locator(`[data-testid="${removedTestId}"]`).count(),
      0,
      `normal check panel has no ${removedTestId}`,
    );
  }
  const checkPanelText = await element.locator('[data-testid="pending-check"]').innerText();
  assert.equal(checkPanelText.includes("Partial success"), false, "check panel has no partial band");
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
  assert.equal(await element.locator('[data-testid="ideas"]').count(), 0, "pending check has no Ideas");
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
  for (const kind of ["say", "do"]) {
    assert.equal(
      await element.locator(`[data-testid="composer-kind-${kind}"]`).isDisabled(),
      true,
      `composer ${kind} radio is disabled while a check is pending`,
    );
  }
  assert.equal(await element.locator('[data-testid="composer-kind-try"]').count(), 0, "Try radio is removed");
  assert.equal(
    await ui.textOf("composer-blocked"),
    "Resolve the pending check before sending another action.",
    "composer blocked notice is shown",
  );
  await ui.capture("platform-story-check-pending.png", '[data-testid="pending-check"]', {
    block: "center",
    mustBeVisible: [
      '[data-testid="check-action"]',
      '[data-testid="check-bands"]',
      '[data-testid="check-target"]',
      '[data-testid="check-natural-note"]',
      '[data-testid="check-roll"]',
      '[data-testid="check-back-off"]',
    ],
  });

  const rollButton = element.locator('[data-testid="check-roll"]');
  const callsBeforeRoll = provider.totalCalls();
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
  assert.equal(rollRequest?.expectedHeadRequestId, check1RequestId, "Roll expected head");
  assert.equal(rollRequest?.checkId, check1CheckId, "Roll UI check id");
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
  assert.equal(rollDetail.progress.nodeCount, 7, "Roll added the seventh Progress node");
  assert.equal(rollDetail.headTurn?.kind, "roll", "Roll head kind");
  assert.equal(rollDetail.headTurn?.storyPoint, 6, "Roll story point");
  assert.equal(rollDetail.headTurn?.parentId, check1TurnId, "Roll parent is the check 1 act");
  assert.deepEqual(
    rollDetail.headTurn?.roll,
    { checkId: check1CheckId, ...expectedCheck1Result },
    "public Roll reveals the stored result",
  );
  assert.equal(rollDetail.headTurn?.stateAfter?.pendingCheck, null, "Roll clears pendingCheck");
  assert.equal(
    await ui.textOf("roll-dice"),
    expectedCheck1Result.dice.join(", "),
    "UI Roll dice match the stored dice",
  );
  assert.equal(await ui.textOf("roll-total"), String(expectedCheck1Result.total), "UI Roll total");
  assert.equal(
    await ui.textOf("roll-band"),
    CHECK_BAND_LABELS[expectedCheck1Result.band],
    "UI Roll band label",
  );
  assert.equal(
    await element.locator('[data-testid="pending-check"]').count(),
    0,
    "pending check panel is gone after Roll",
  );
  const rollCalls = provider.callsSince(callsBeforeRoll);
  assertScriptedCallKinds(rollCalls, ["narrator", "records"], "Roll");
  assert.deepEqual(
    rollCalls.map((call) => call.scenario),
    ["rollResolution", "rollResolution"],
    "Roll provider scenarios",
  );
  const check1DecisionCalls = provider
    .callsForScenario("checkRoll")
    .filter((call) => call.callKind === "decision");
  assert.equal(check1DecisionCalls.length, 1, "Roll made no new Check decision call");
  assert.ok(await element.locator('[data-testid="ideas"]').isVisible(), "Roll turn can show Ideas");
  await ui.capture("platform-story-check-roll.png", '[data-testid="play-turn"]', {
    block: "start",
    mustBeVisible: [
      '[data-testid="roll-result"]',
      '[data-testid="roll-dice"]',
      '[data-testid="roll-total"]',
      '[data-testid="roll-band"]',
    ],
  });

  // Second check flow: a decided check resolved by Back off with no dice reveal.
  const check2StoryPoint = 7;
  const check2Text = `Slip past the lock keeper along the dark stair. ${SCRIPTED_MARKERS.checkBackOff}`;
  const callsBeforeCheck2 = provider.totalCalls();
  const check2Ui = await browserProof.sendActViaUi(page, { kind: "say", text: check2Text });
  const check2TurnId = check2Ui.body.turnId;
  const check2RequestId = check2Ui.body.requestId;
  assert.equal(check2Ui.requestBody?.expectedHeadRequestId, rollRequestId, "check 2 expected head");
  assert.deepEqual(check2Ui.requestBody?.action, { kind: "say", text: check2Text }, "check 2 payload");
  await element.locator('[data-testid="pending-check"]').waitFor({ state: "visible", timeout: 40_000 });
  const check2Detail = await waitForCampaignDetail(
    ctx,
    campaignId,
    (detail) =>
      detail.progress?.headTurnId === check2TurnId &&
      detail.progress?.headRequestId === check2RequestId &&
      detail.progress?.inflightJobId === null,
    "check 2 head",
  );
  assert.equal(check2Detail.progress.nodeCount, 8, "check 2 added the eighth Progress node");
  assert.equal(check2Detail.headTurn?.kind, "act", "check 2 head kind");
  assert.equal(check2Detail.headTurn?.storyPoint, check2StoryPoint, "check 2 story point");
  assert.deepEqual(check2Detail.headTurn?.action, { kind: "say", text: check2Text }, "check 2 action");
  const check2Calls = provider.callsSince(callsBeforeCheck2);
  assertScriptedCallKinds(check2Calls, ["decision", "narrator", "records"], "check 2");
  assert.deepEqual(
    check2Calls.map((call) => call.scenario),
    ["checkBackOff", "checkBackOff", "checkBackOff"],
    "check 2 provider scenarios",
  );
  const check2Offer = offerForScriptedDecision(SCRIPTED_DECISIONS.checkBackOff);
  const check2CheckId = checkIdFor(check2StoryPoint, deriveRngKey(seed, check2TurnId));
  const expectedCheck2Public = publicCheckView({
    id: check2CheckId,
    offer: check2Offer,
    rulesVersion: CHECK_RULES_VERSION,
  });
  assert.equal(await ui.textOf("check-action"), `Your action: ${check2Text}`, "second check action line");
  assert.equal(await ui.textOf("check-tier"), "Desperate", "second check tier");
  assert.equal(await ui.textOf("check-stake"), check2Offer.stake, "second check stake");
  assert.equal(check2Offer.backOff, "allowed", "second check allows Back off");
  assert.equal(
    check2Offer.onBackOff,
    SCRIPTED_DECISIONS.checkBackOff.onBackOff,
    "second check back off cost",
  );
  assert.equal(
    await ui.textOf("check-back-off-notice"),
    `Backing off: ${SCRIPTED_DECISIONS.checkBackOff.onBackOff}`,
    "second check shows the back off cost",
  );
  assert.equal(
    await ui.textOf("check-percent-miss"),
    `${expectedCheck2Public.percent.miss}%`,
    "second check miss percent",
  );
  assert.equal(
    await ui.textOf("check-target"),
    `d20, needs ${CHECK_TIER_TABLE.desperate.successAt}+`,
    "second check target line",
  );
  assert.equal(
    await element.locator('[data-testid="check-label-cost"]').count(),
    0,
    "second check has no partial band",
  );
  assert.equal(
    await element.locator('[data-testid="ideas"]').count(),
    0,
    "second pending check has no Ideas",
  );

  const backOffButton = element.locator('[data-testid="check-back-off"]');
  const callsBeforeBackOff = provider.totalCalls();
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
  assert.equal(backOffRequest?.expectedHeadRequestId, check2RequestId, "Back off expected head");
  assert.equal(backOffRequest?.checkId, check2CheckId, "Back off UI check id");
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
  assert.equal(backOffDetail.progress.nodeCount, 9, "Back off added the ninth Progress node");
  assert.equal(backOffDetail.headTurn?.kind, "back_off", "Back off head kind");
  assert.equal(backOffDetail.headTurn?.storyPoint, 8, "Back off story point");
  assert.equal(backOffDetail.headTurn?.parentId, check2TurnId, "Back off parent is the second check");
  assert.equal(backOffDetail.headTurn?.stateAfter?.pendingCheck, null, "Back off clears pendingCheck");
  assert.equal(backOffDetail.headTurn?.roll, null, "public Back off has no roll");
  assert.equal(backOffDetail.headTurn?.prose, SCRIPTED_PROSE.backOff, "Back off prose");
  assert.deepEqual(
    backOffDetail.headTurn?.suggestions,
    SCRIPTED_RECORDS.backOff.suggestions,
    "Back off keeps Ideas",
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
  assert.equal(await ui.textOf("play-recap"), SCRIPTED_RECORDS.backOff.recap, "UI Back off recap");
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
  assert.ok(await element.locator('[data-testid="ideas"]').isVisible(), "Back off turn shows Ideas");
  const backOffCalls = provider.callsSince(callsBeforeBackOff);
  assertScriptedCallKinds(backOffCalls, ["narrator", "records"], "Back off");
  assert.deepEqual(
    backOffCalls.map((call) => call.scenario),
    ["backOffResolution", "backOffResolution"],
    "Back off provider scenarios",
  );
  const check2DecisionCalls = provider
    .callsForScenario("checkBackOff")
    .filter((call) => call.callKind === "decision");
  assert.equal(check2DecisionCalls.length, 1, "Back off made no new Check decision call");
  const backOffTurnResponse = await ctx.api(
    `/api/tavola/campaigns/${encodeURIComponent(campaignId)}/turns/${encodeURIComponent(backOffTurnId)}`,
  );
  assert.equal(backOffTurnResponse.status, 200, "Back off turn view status");
  assertNoHiddenKeys(backOffTurnResponse.json, HIDDEN_CHECK_KEYS, "Back off turn view");
  assert.equal(backOffTurnResponse.json?.turn?.roll, null, "Back off view has no roll");

  // Third check flow: a forced check shows only Roll, and Roll resolves it.
  const check3StoryPoint = 9;
  const check3Text = `Hold the tower door against the rising surge. ${SCRIPTED_MARKERS.checkForced}`;
  const callsBeforeCheck3 = provider.totalCalls();
  const check3Ui = await browserProof.sendActViaUi(page, { kind: "do", text: check3Text });
  const check3TurnId = check3Ui.body.turnId;
  const check3RequestId = check3Ui.body.requestId;
  assert.equal(check3Ui.requestBody?.expectedHeadRequestId, backOffRequestId, "check 3 expected head");
  assert.deepEqual(check3Ui.requestBody?.action, { kind: "do", text: check3Text }, "check 3 payload");
  await element.locator('[data-testid="pending-check"]').waitFor({ state: "visible", timeout: 40_000 });
  const check3Detail = await waitForCampaignDetail(
    ctx,
    campaignId,
    (detail) =>
      detail.progress?.headTurnId === check3TurnId &&
      detail.progress?.headRequestId === check3RequestId &&
      detail.progress?.inflightJobId === null,
    "check 3 head",
  );
  assert.equal(check3Detail.progress.nodeCount, 10, "check 3 added the tenth Progress node");
  assert.equal(check3Detail.headTurn?.kind, "act", "check 3 head kind");
  assert.equal(check3Detail.headTurn?.storyPoint, check3StoryPoint, "check 3 story point");
  assert.deepEqual(check3Detail.headTurn?.action, { kind: "do", text: check3Text }, "check 3 action");
  const check3Calls = provider.callsSince(callsBeforeCheck3);
  assertScriptedCallKinds(check3Calls, ["decision", "narrator", "records"], "forced check");
  assert.deepEqual(
    check3Calls.map((call) => call.scenario),
    ["checkForced", "checkForced", "checkForced"],
    "forced check provider scenarios",
  );
  const check3Offer = offerForScriptedDecision(SCRIPTED_DECISIONS.checkForced);
  assert.equal(check3Offer.backOff, "none", "forced check offer disallows Back off");
  const check3CheckId = checkIdFor(check3StoryPoint, deriveRngKey(seed, check3TurnId));
  const expectedCheck3Result = rollCheck({
    seed,
    checkId: check3CheckId,
    offer: check3Offer,
    sha256: sha256Hex,
  });
  const expectedCheck3Public = publicCheckView({
    id: check3CheckId,
    offer: check3Offer,
    rulesVersion: CHECK_RULES_VERSION,
  });
  await assertPublicCheckResponses(ctx, campaignId, check3Ui.body.jobId, check3TurnId, "check 3");
  const check3TurnResponse = await ctx.api(
    `/api/tavola/campaigns/${encodeURIComponent(campaignId)}/turns/${encodeURIComponent(check3TurnId)}`,
  );
  assert.equal(check3TurnResponse.status, 200, "check 3 GET turn");
  const check3View = check3TurnResponse.json?.turn;
  assert.deepEqual(
    check3View?.stateAfter?.pendingCheck,
    expectedCheck3Public,
    "check 3 public pending check matches the public view",
  );
  assert.deepEqual(check3View?.check, expectedCheck3Public, "check 3 public turn check view");
  assert.deepEqual(check3View?.suggestions, [], "forced check act drops Records Ideas");
  assertNoHiddenKeys(check3View, HIDDEN_TURN_KEYS, "check 3 turn view");
  assertNoHiddenKeys(check3View, HIDDEN_CHECK_KEYS, "check 3 turn view");
  assert.equal(await ui.textOf("check-action"), `Your action: ${check3Text}`, "forced check action line");
  assert.equal(await ui.textOf("check-tier"), "Hard", "forced check tier");
  assert.equal(
    await ui.textOf("check-target"),
    `d20, needs ${CHECK_TIER_TABLE.hard.successAt}+`,
    "forced check target line",
  );
  assert.equal(
    await element.locator('[data-testid="check-back-off"]').count(),
    0,
    "forced check has no Back off button",
  );
  assert.equal(
    await element.getByRole("button", { name: "Back off", exact: true }).count(),
    0,
    "forced check has no Back off control",
  );
  assert.equal(
    await element.getByRole("button", { name: "Roll", exact: true }).count(),
    1,
    "forced check has one Roll control",
  );
  assert.equal(
    await ui.textOf("check-back-off-notice"),
    "No backing off: this is already happening.",
    "forced check explains why only Roll is shown",
  );
  assert.equal(
    await ui.textOf("composer-blocked"),
    "Resolve the pending check before sending another action.",
    "forced check blocks the composer with the current admission text",
  );
  assert.equal(
    await element.locator('[data-testid="ideas"]').count(),
    0,
    "forced pending check has no Ideas",
  );
  const callsBeforeForcedRoll = provider.totalCalls();
  const forcedRollResponsePromise = page.waitForResponse(
    (candidate) =>
      candidate.request().method() === "POST" &&
      /^\/api\/tavola\/campaigns\/[^/]+\/roll$/u.test(new URL(candidate.url()).pathname),
    { timeout: 30_000 },
  );
  await element.locator('[data-testid="check-roll"]').click();
  const forcedRollResponse = await forcedRollResponsePromise;
  const forcedRollResponseBody = await forcedRollResponse.json();
  const forcedRollRequest = forcedRollResponse.request().postDataJSON();
  assert.equal(
    forcedRollResponse.status(),
    202,
    `forced Roll start status: ${forcedRollResponse.status()} ${JSON.stringify(forcedRollResponseBody)}`,
  );
  const forcedRollTurnId = forcedRollResponseBody.turnId;
  const forcedRollRequestId = forcedRollResponseBody.requestId;
  assert.equal(forcedRollRequest?.expectedHeadRequestId, check3RequestId, "forced Roll expected head");
  assert.equal(forcedRollRequest?.checkId, check3CheckId, "forced Roll UI check id");
  await element.locator('[data-testid="roll-result"]').waitFor({ state: "visible", timeout: 40_000 });
  const forcedRollDetail = await waitForCampaignDetail(
    ctx,
    campaignId,
    (detail) =>
      detail.progress?.headTurnId === forcedRollTurnId &&
      detail.progress?.headRequestId === forcedRollRequestId &&
      detail.progress?.inflightJobId === null,
    "forced Roll head",
  );
  assert.equal(forcedRollDetail.progress.nodeCount, 11, "forced Roll added the eleventh Progress node");
  assert.equal(forcedRollDetail.headTurn?.kind, "roll", "forced Roll head kind");
  assert.equal(forcedRollDetail.headTurn?.storyPoint, 10, "forced Roll story point");
  assert.equal(forcedRollDetail.headTurn?.parentId, check3TurnId, "forced Roll parent is check 3");
  assert.deepEqual(
    forcedRollDetail.headTurn?.roll,
    { checkId: check3CheckId, ...expectedCheck3Result },
    "forced Roll reveals the stored result",
  );
  assert.equal(forcedRollDetail.headTurn?.stateAfter?.pendingCheck, null, "forced Roll clears pendingCheck");
  assert.equal(
    await ui.textOf("roll-dice"),
    expectedCheck3Result.dice.join(", "),
    "forced Roll dice match the stored dice",
  );
  assert.equal(await ui.textOf("roll-total"), String(expectedCheck3Result.total), "forced Roll total");
  assert.equal(
    await ui.textOf("roll-band"),
    CHECK_BAND_LABELS[expectedCheck3Result.band],
    "forced Roll band label",
  );
  const forcedRollCalls = provider.callsSince(callsBeforeForcedRoll);
  assertScriptedCallKinds(forcedRollCalls, ["narrator", "records"], "forced Roll");
  assert.deepEqual(
    forcedRollCalls.map((call) => call.scenario),
    ["rollResolution", "rollResolution"],
    "forced Roll provider scenarios",
  );
  const forcedDecisionCalls = provider
    .callsForScenario("checkForced")
    .filter((call) => call.callKind === "decision");
  assert.equal(forcedDecisionCalls.length, 1, "forced Roll made no new Check decision call");

  // Fourth check flow: an easy instant check rolls at once with no Roll panel and keeps Ideas.
  const check4StoryPoint = 11;
  const check4Text = `Cross the flooded stair before the surge climbs higher. ${SCRIPTED_MARKERS.checkInstant}`;
  const callsBeforeCheck4 = provider.totalCalls();
  const check4Ui = await browserProof.sendActViaUi(page, { kind: "do", text: check4Text });
  const check4TurnId = check4Ui.body.turnId;
  const check4RequestId = check4Ui.body.requestId;
  const check4JobId = check4Ui.body.jobId;
  assert.equal(check4Ui.requestBody?.expectedHeadRequestId, forcedRollRequestId, "check 4 expected head");
  assert.deepEqual(check4Ui.requestBody?.action, { kind: "do", text: check4Text }, "check 4 payload");
  await element.locator('[data-testid="act-running"]').waitFor({ state: "visible", timeout: 10_000 });
  await element.locator('[data-testid="job-roll"]').waitFor({ state: "visible", timeout: 10_000 });
  const check4Offer = offerForScriptedDecision(SCRIPTED_DECISIONS.checkInstant);
  assert.equal(check4Offer.backOff, "allowed", "instant check offer allows Back off");
  assert.equal("onBackOff" in check4Offer, false, "instant check offer carries no back off cost");
  const check4CheckId = checkIdFor(check4StoryPoint, deriveRngKey(seed, check4TurnId));
  const expectedCheck4Result = rollCheck({
    seed,
    checkId: check4CheckId,
    offer: check4Offer,
    sha256: sha256Hex,
  });
  const expectedCheck4BandLabel = CHECK_BAND_LABELS[expectedCheck4Result.band];
  const expectedCheck4RollLine = `Easy roll: ${d20FaceText(expectedCheck4Result.dice[0])} (needs ${CHECK_TIER_TABLE.easy.successAt}+) — ${expectedCheck4BandLabel}`;
  assert.equal(
    ((await element.locator('[data-testid="job-roll"]').textContent()) ?? "").trim(),
    expectedCheck4RollLine,
    "instant act waiting block shows the job roll",
  );
  assert.equal(
    await element.locator('[data-testid="pending-check"]').count(),
    0,
    "instant act shows no Roll panel while running",
  );
  let check4JobRoll = null;
  await waitForCondition(
    async () => {
      const jobResponse = await ctx.api(`/api/tavola/jobs/${encodeURIComponent(check4JobId)}`);
      check4JobRoll = jobResponse.json?.roll ?? null;
      return check4JobRoll !== null;
    },
    10_000,
    "instant act job roll is visible before the Narrator call",
  );
  assert.equal(check4JobRoll.flow, "instant", "instant job roll flow");
  assert.equal(check4JobRoll.tier, "easy", "instant job roll tier");
  assert.equal(check4JobRoll.edge, null, "instant job roll has no edge");
  assert.equal(check4JobRoll.checkId, check4CheckId, "instant job roll check id");
  assert.deepEqual(check4JobRoll.dice, expectedCheck4Result.dice, "instant job roll dice");
  assert.equal(check4JobRoll.total, expectedCheck4Result.total, "instant job roll total");
  assert.equal(check4JobRoll.band, expectedCheck4Result.band, "instant job roll band");
  assert.equal(check4JobRoll.stake, check4Offer.stake, "instant job roll stake");
  await browserProof.waitForPlayAction(page, check4Text, 40_000);
  await element.locator('[data-testid="story"]').waitFor({ state: "visible", timeout: 15_000 });
  const check4Detail = await waitForCampaignDetail(
    ctx,
    campaignId,
    (detail) =>
      detail.progress?.headTurnId === check4TurnId &&
      detail.progress?.headRequestId === check4RequestId &&
      detail.progress?.inflightJobId === null,
    "instant check head",
  );
  assert.equal(check4Detail.progress.nodeCount, 12, "instant act added the twelfth Progress node");
  assert.equal(check4Detail.headTurn?.kind, "act", "instant act head kind");
  assert.equal(check4Detail.headTurn?.storyPoint, check4StoryPoint, "instant act story point");
  assert.equal(check4Detail.headTurn?.stateAfter?.pendingCheck, null, "instant act has no pending check");
  assert.deepEqual(
    check4Detail.headTurn?.roll,
    { checkId: check4CheckId, ...expectedCheck4Result },
    "instant act stores and shows its roll",
  );
  const expectedCheck4Public = publicCheckView({
    id: check4CheckId,
    offer: check4Offer,
    rulesVersion: CHECK_RULES_VERSION,
  });
  assert.deepEqual(check4Detail.headTurn?.check, expectedCheck4Public, "instant act keeps the public check");
  assert.deepEqual(
    check4Detail.headTurn?.suggestions,
    SCRIPTED_RECORDS.roll.suggestions,
    "instant act keeps Ideas",
  );
  const check4Calls = provider.callsSince(callsBeforeCheck4);
  assertScriptedCallKinds(check4Calls, ["decision", "narrator", "records"], "instant check");
  assert.deepEqual(
    check4Calls.map((call) => call.scenario),
    ["checkInstant", "rollResolution", "rollResolution"],
    "instant check provider scenarios",
  );
  const instantDecisionCalls = provider
    .callsForScenario("checkInstant")
    .filter((call) => call.callKind === "decision");
  assert.equal(instantDecisionCalls.length, 1, "instant act made one Check decision call");
  assert.equal(
    await element.locator('[data-testid="pending-check"]').count(),
    0,
    "instant act shows no Roll panel after commit",
  );
  assert.equal(await element.locator('[data-testid="roll-result"]').count(), 1, "instant act shows its roll");
  assert.equal(await ui.textOf("roll-line"), expectedCheck4RollLine, "instant act roll line");
  assert.equal(
    await ui.textOf("roll-dice"),
    expectedCheck4Result.dice.join(", "),
    "instant act dice match the stored dice",
  );
  assert.equal(await ui.textOf("roll-total"), String(expectedCheck4Result.total), "instant act total");
  assert.equal(await ui.textOf("roll-band"), expectedCheck4BandLabel, "instant act band label");
  assert.ok(await element.locator('[data-testid="ideas"]').isVisible(), "instant act can show Ideas");

  const providerCalls = provider.getCalls();
  const knownCallKinds = ["pitch", "plan", "replan", "decision", "narrator", "records", "guided"];
  assert.deepEqual(
    providerCalls.filter((call) => !knownCallKinds.includes(call.callKind)),
    [],
    "every scripted provider call has an expected call kind",
  );
  const providerSummary = provider.summary();
  return {
    summary:
      "Manual Start with an empty Story pitch saved a draft, ran Pitch, and approved the exact rendered pitch before the opening. The opening wrote the scripted Plan traits to the Campaign in one revision bump and showed Planning the story then Writing the story, reloaded and rejoined the running job, and a real Engine restart and same-request replay returned the same opening Turn and revision with no provider call and no traits write. The browser covered Say, Do, Idea fill, no-model correction, phase labels, Leads and Quests, World time and Carrying, GM Story plan spoilers, GM and public Facts, Records picker state, and a Records failure with working links. Decided checks ran Check decision, Narrator, and Records calls. A risky check resolved by Roll and showed the stored dice without a new decision call. A desperate check allowed Back off with its cost and resolved with no dice reveal. A forced hard check showed only Roll and resolved by Roll. An easy instant check showed the job roll before the Narrator call, had no Roll panel, kept its stored roll and Ideas, and completed in one act.",
    connection: { displayName: connection.displayName, model: SCRIPTED_MODEL_ID },
    campaignId,
    campaignTitle: openingTitle,
    opening: {
      campaignId,
      revision: openingRevision,
      jobId: openingJobId,
      turnId: openingTurnId,
      requestId: openingRequestId,
      pitch: {
        rendered: expectedOpeningPitch,
        emptyDraftBeforeApproval: true,
        approveSavedExactPitch: true,
        phases: ["Planning the story", "Writing the story"],
        planningCancelShown: true,
      },
      reloadRejoin: { elapsedBeforeReload, elapsedAfterReload, screen: "play" },
      nodeCount: openingDetail.progress.nodeCount,
      state: openingDetail.state,
      storyPoint: 1,
      phaseLabel: "Writing the story",
      noticeCodes: turn.notices.map((entry) => entry.code),
      model: {
        modelName: openingGm.gm.model.modelName,
        finishReason: openingGm.gm.model.finishReason,
        promptCharacters: openingGm.gm.model.promptCharacters,
      },
      planCall: {
        status: openingGm.gm.planCall.status,
        trigger: openingGm.gm.planCall.trigger,
        promptCharacters: openingGm.gm.planCall.model.promptCharacters,
      },
      recordsPromptCharacters: openingGm.gm.records.model.promptCharacters,
      providerCalls: openingCalls.map((call) => ({
        callKind: call.callKind,
        scenario: call.scenario,
        marker: call.marker,
        outcome: call.outcome,
        durationMs: call.durationMs,
      })),
      ui: {
        paragraphCount: openingParagraphs.length,
        italicRendered: true,
        beatsDisplayRemoved: true,
        ideasCollapsedThenFilled: true,
        proseUnchangedAfterRestart: true,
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
      noticesCount: (act1Gm.gm.notices ?? []).length,
      providerCalls: act1Calls.map((call) => ({
        callKind: call.callKind,
        scenario: call.scenario,
        outcome: call.outcome,
      })),
    },
    act2: {
      turnId: act2TurnId,
      requestId: act2RequestId,
      storyPoint: 3,
      phaseLabels: ["Deciding…", "Writing the story", "Updating records"],
      cancelHiddenFromRecording: true,
      providerCalls: act2Calls.map((call) => ({
        callKind: call.callKind,
        scenario: call.scenario,
        outcome: call.outcome,
        durationMs: call.durationMs,
      })),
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
    recordsConnection: {
      defaultLabel: "Same as Narrator",
      pickedConnectionId: connection.id,
      savedRevision: revisionAfterRecords,
      clearedToSameAsNarrator: true,
    },
    recordsFailure: {
      turnId: failTurnId,
      requestId: failRequestId,
      storyPoint: 4,
      noticeShown: true,
      historyLinkShown: true,
      correctLinkOpenedPeople: true,
      providerCalls: failCalls.map((call) => ({
        callKind: call.callKind,
        scenario: call.scenario,
        isRepair: call.isRepair,
        outcome: call.outcome,
      })),
    },
    gmNotes: {
      hiddenByDefault: true,
      plansRevealed: true,
      plansHiddenAgain: true,
      worldHintShownOff: true,
      worldPressuresShownOn: 1,
      pressureMovesShown: true,
      pressureClocksShown: true,
      storyPlanCollapsedByDefault: true,
      storyPlanSpoilerLabel: true,
      closedSceneFactHiddenInPublicFacts: true,
      closedSceneFactShownInGmFacts: true,
      leadsAndQuestsSeparated: true,
      normalPlayHidesPlan: true,
      unknownNpcMarked: true,
      knownNameControl: true,
    },
    check1: {
      turnId: check1TurnId,
      requestId: check1RequestId,
      jobId: check1JobId,
      storyPoint: check1StoryPoint,
      checkId: check1CheckId,
      tierLabel: "Risky",
      publicCheck: expectedCheck1Public,
      providerCalls: check1Calls.map((call) => ({
        callKind: call.callKind,
        scenario: call.scenario,
        outcome: call.outcome,
      })),
    },
    roll: {
      turnId: rollTurnId,
      requestId: rollRequestId,
      storyPoint: 6,
      revealed: {
        dice: [...expectedCheck1Result.dice],
        total: expectedCheck1Result.total,
        band: expectedCheck1Result.band,
        bandLabel: CHECK_BAND_LABELS[expectedCheck1Result.band],
      },
      keyboardActivated: true,
      clearedPendingCheck: true,
      decisionCallsUnchanged: true,
      providerCalls: rollCalls.map((call) => ({
        callKind: call.callKind,
        scenario: call.scenario,
        outcome: call.outcome,
      })),
    },
    secondOffer: {
      turnId: check2TurnId,
      requestId: check2RequestId,
      storyPoint: check2StoryPoint,
      checkId: check2CheckId,
      tierLabel: "Desperate",
      backOffAllowed: true,
      onBackOff: SCRIPTED_DECISIONS.checkBackOff.onBackOff,
      publicCheck: expectedCheck2Public,
      providerCalls: check2Calls.map((call) => ({
        callKind: call.callKind,
        scenario: call.scenario,
        outcome: call.outcome,
      })),
    },
    backOff: {
      turnId: backOffTurnId,
      requestId: backOffRequestId,
      storyPoint: 8,
      clearedPendingCheck: true,
      noDiceReveal: true,
      composerUnblocked: true,
      ideasShown: true,
      decisionCallsUnchanged: true,
      providerCalls: backOffCalls.map((call) => ({
        callKind: call.callKind,
        scenario: call.scenario,
        outcome: call.outcome,
      })),
    },
    forcedCheck: {
      turnId: check3TurnId,
      requestId: check3RequestId,
      jobId: check3Ui.body.jobId,
      storyPoint: check3StoryPoint,
      checkId: check3CheckId,
      tierLabel: "Hard",
      backOff: "none",
      rollOnly: true,
      noBackOffControl: true,
      admissionText: "Resolve the pending check before sending another action.",
      publicCheck: expectedCheck3Public,
      providerCalls: check3Calls.map((call) => ({
        callKind: call.callKind,
        scenario: call.scenario,
        outcome: call.outcome,
      })),
      roll: {
        turnId: forcedRollTurnId,
        requestId: forcedRollRequestId,
        storyPoint: 10,
        clearedPendingCheck: true,
        decisionCallsUnchanged: true,
        providerCalls: forcedRollCalls.map((call) => ({
          callKind: call.callKind,
          scenario: call.scenario,
          outcome: call.outcome,
        })),
      },
    },
    instantCheck: {
      turnId: check4TurnId,
      requestId: check4RequestId,
      jobId: check4JobId,
      storyPoint: check4StoryPoint,
      checkId: check4CheckId,
      tierLabel: "Easy",
      instant: true,
      jobRoll: {
        flow: check4JobRoll.flow,
        tier: check4JobRoll.tier,
        dice: [...check4JobRoll.dice],
        total: check4JobRoll.total,
        band: check4JobRoll.band,
      },
      rollLine: expectedCheck4RollLine,
      noRollPanel: true,
      ideasShown: true,
      publicCheck: expectedCheck4Public,
      providerCalls: check4Calls.map((call) => ({
        callKind: call.callKind,
        scenario: call.scenario,
        outcome: call.outcome,
      })),
    },
    providerCalls: providerSummary,
    providerCallSequence: providerCalls.map((call) => ({
      callKind: call.callKind,
      scenario: call.scenario,
      isRepair: call.isRepair,
      outcome: call.outcome,
    })),
    screenshotChecks: ui.screenshotChecks,
    screenshots: ui.screenshots,
  };
}
