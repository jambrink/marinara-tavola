import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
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
import { formatStoredRoll } from "../../../src/core/roll-format.ts";
import {
  buildChapterPages,
  chapterMarkdown,
  pagesMarkdown,
  turnPlainText,
} from "../../../src/client/reader/model.ts";
import { restartEngine, sha256Hex } from "../support.mjs";
import {
  HIDDEN_CHECK_KEYS,
  assertIso,
  assertNoHiddenKeys,
  assertInlineChecksReachable,
  assertScriptedCallKinds,
  assertSlimCheckRequired,
  createUiHelpers,
  ensureBrowserPage,
  ensureEngineHome,
  ensureScriptedProviderAndConnection,
  grantClipboardPermissions,
  offerForScriptedDecision,
  openActiveCampaign,
  readCampaignDetail,
  readClipboardText,
  readGmTurn,
  readRawCampaignSeed,
  waitForCampaignDetail,
  waitForCondition,
} from "./shared.mjs";

function d20FaceText(die) {
  return die === 1 || die === 20 ? `natural ${die} on d20` : `${die} on d20`;
}

function sharedRollLine(check, result, instant = false) {
  return formatStoredRoll({
    dice: result.dice,
    total: result.total,
    band: result.band,
    tier: check.tier,
    baseTier: check.baseTier,
    edge: check.edge ?? null,
    backOff: check.backOff,
    instant,
  }).line;
}

async function setShellTheme(page, element, themeTestId) {
  await element.locator('[data-testid="look-button"]').click();
  await element.locator('[data-testid="play-drawer"]').waitFor({ state: "visible", timeout: 10_000 });
  await element.locator(`[data-testid="${themeTestId}"]`).click();
  await page.keyboard.press("Escape");
  await element.locator('[data-testid="play-drawer"]').waitFor({ state: "detached", timeout: 10_000 });
}

async function liveRegionText(element) {
  return ((await element.locator('.tavola-sr[role="status"]').textContent()) ?? "").trim();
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
  await grantClipboardPermissions(ctx);
  const connection = await ensureScriptedProviderAndConnection(ctx);
  const provider = ctx.scriptedProvider;
  const pageErrors = [];
  const onPageError = (err) => pageErrors.push(String(err?.stack ?? err));
  page.on("pageerror", onPageError);

  // Focused selections start on about:blank; load the Engine home first.
  await ensureEngineHome(page, ctx.engineBase);
  await browserProof.reloadTavola(page);
  await browserProof.waitForTavolaScreen(page);
  await browserProof.backToCampaigns(page);
  // No global-defaults reset: this flow picks its Narrator connection
  // explicitly in Setup, and the flows that exercise global defaults restore
  // their prior values in a finally block.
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
  // Hold the opening Plan and Narrator calls so the proof observes the
  // Planning and Writing phases while each call is held, then releases
  // immediately. No fixed provider sleeps make the phases visible.
  provider.holdCalls(
    "opening-plan",
    ({ scenario, callKind }) => scenario === "opening" && callKind === "plan",
  );
  provider.holdCalls(
    "opening-writing",
    ({ scenario, callKind }) => scenario === "opening" && callKind === "narrator",
  );
  let started;
  try {
    started = await browserProof.startCampaignViaUi(page);
  } catch (error) {
    provider.releaseAllCalls();
    throw error;
  }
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
  let elapsedBeforeReload = "";
  let elapsedAfterReload = "";
  try {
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
    // The Planning phase was observed while the Plan call was held. Release it
    // so the Narrator call can start and the Writing phase can begin.
    provider.releaseCalls("opening-plan");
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
    assert.equal(
      ((await openingPhase.textContent()) ?? "").trim(),
      "Writing the story",
      "opening phase label",
    );
    assert.equal(await openingPhase.getAttribute("data-phase"), "writing", "opening phase attribute");
    elapsedBeforeReload = ((await elapsedLocator.textContent()) ?? "").trim();
    assert.match(elapsedBeforeReload, /^\d+:\d{2}$/u, "play elapsed time is formatted");
    const runningJob = await ctx.api(`/api/tavola/jobs/${encodeURIComponent(openingJobId)}`);
    assert.equal(runningJob.status, 200, "opening job view while running");
    assert.equal(runningJob.json?.status, "running", "opening job is running before reload");
    assert.equal(runningJob.json?.phase, "writing", "opening job phase is writing");

    await browserProof.reloadTavola(page);
    await browserProof.waitForPlay(page);
    await element.locator('[data-testid="play-running"]').waitFor({ state: "visible", timeout: 15_000 });
    await elapsedLocator.waitFor({ state: "visible", timeout: 15_000 });
    elapsedAfterReload = ((await elapsedLocator.textContent()) ?? "").trim();
    assert.match(elapsedAfterReload, /^\d+:\d{2}$/u, "play elapsed time after reload");
  } finally {
    // Release any still-held opening calls so a failure above never leaves the
    // provider holding a response open into later phases.
    provider.releaseCalls("opening-plan");
    provider.releaseCalls("opening-writing");
  }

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
  // The opening Plan and Narrator calls were held by the proof and released
  // after each phase was observed, so both show a non-zero held duration. The
  // old fixed 2.5s/10s phase delays are gone; hold/release replaces them.
  assert.ok((openingCalls[0].durationMs ?? 0) > 0, "opening Plan call was held and released by the proof");
  assert.ok(
    (openingCalls[1].durationMs ?? 0) > 0,
    "opening Narrator call was held and released by the proof",
  );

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
  await waitForCondition(
    async () => (await browserProof.composerState(page)).text === openingIdea.text,
    5_000,
    "idea filled the composer",
  );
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

  // Point-of-use Correct: the Here & Now drawer offers Correct for the scene,
  // each quest and fact it shows, and each known person. Every route opens the
  // matching CorrectionForm in a drawer with the intended record loaded and
  // zero model calls. Targets derive from the reader API's Here & Now
  // projection for the head Turn, the same data the drawer renders. This runs
  // at the opening head, where the scripted fixture has a present known
  // person, an active quest, and an active clue fact.
  const detailForPointOfUse = await waitForCampaignDetail(ctx, campaignId, () => true, "point-of-use head");
  const pointHeadTurnId = detailForPointOfUse.progress?.headTurnId;
  const pointReaderResp = await ctx.api(`/api/tavola/campaigns/${encodeURIComponent(campaignId)}/reader`);
  assert.equal(pointReaderResp.status, 200, "reader API for point-of-use targets");
  const pointReaderTurn = (pointReaderResp.json?.turns ?? []).find((entry) => entry.id === pointHeadTurnId);
  assert.ok(pointReaderTurn, "head turn is in the reader page for point-of-use targets");
  const pointQuest = pointReaderTurn.hereNow?.quests?.[0] ?? null;
  const pointPerson = (pointReaderTurn.hereNow?.people ?? []).find((entry) => entry.known === true) ?? null;
  const pointFact =
    (pointReaderTurn.hereNow?.learned ?? []).find((entry) =>
      ["clue", "injury", "condition", "promise", "debt"].includes(entry.kind),
    ) ?? null;
  assert.ok(pointQuest?.id, "point-of-use quest exists in Here & Now");
  assert.ok(pointPerson?.id, "point-of-use known person exists in Here & Now");
  assert.ok(pointFact?.id, "point-of-use correctable fact exists in Here & Now");
  const pointQuestTestId = String(pointQuest.id).replace(/:/gu, "-");
  const pointFactTestId = String(pointFact.id).replace(/:/gu, "-");
  const pointNpcTestId = String(pointPerson.id).replace(/:/gu, "-");
  const callsBeforePointOfUse = provider.totalCalls();
  const openHereNow = async () => {
    await element.locator('[data-testid="masthead-here-button"]').click();
    const panel = element.locator('[data-testid="here-now-panel"]');
    await panel.waitFor({ state: "visible", timeout: 10_000 });
    assert.equal(
      await panel.getAttribute("data-turn-id"),
      pointHeadTurnId,
      "Here & Now opens on the live head turn for point-of-use Correct",
    );
  };
  const closeDrawerWithEscape = async () => {
    await page.keyboard.press("Escape");
    await element.locator('[data-testid="play-drawer"]').waitFor({ state: "detached", timeout: 10_000 });
  };

  await openHereNow();
  await element.locator('[data-testid="correct-scene"]').click();
  await element
    .locator('[data-testid="correction-drawer-scene"]')
    .waitFor({ state: "visible", timeout: 10_000 });
  assert.equal(
    await element.locator('[data-testid="correction-field-scene-location"]').inputValue(),
    pointReaderTurn.scene.location,
    "point-of-use scene Correct loads the scene form",
  );
  await closeDrawerWithEscape();

  await openHereNow();
  await element.locator(`[data-testid="correct-quest-${pointQuest.id}"]`).click();
  await element
    .locator(`[data-testid="correction-drawer-${pointQuestTestId}"]`)
    .waitFor({ state: "visible", timeout: 10_000 });
  assert.equal(
    await element.locator(`[data-testid="correction-field-${pointQuestTestId}-title"]`).inputValue(),
    pointQuest.title,
    "point-of-use quest Correct loads the quest form",
  );
  await closeDrawerWithEscape();

  await openHereNow();
  await element.locator(`[data-testid="correct-fact-${pointFact.id}"]`).first().click();
  await element
    .locator(`[data-testid="correction-drawer-${pointFactTestId}"]`)
    .waitFor({ state: "visible", timeout: 10_000 });
  assert.equal(
    await element.locator(`[data-testid="correction-field-${pointFactTestId}-text"]`).inputValue(),
    pointFact.text,
    "point-of-use fact Correct loads the fact form",
  );
  await closeDrawerWithEscape();

  await openHereNow();
  await element.locator(`[data-testid="correct-person-${pointPerson.id}"]`).first().click();
  await element
    .locator(`[data-testid="correction-drawer-${pointNpcTestId}"]`)
    .waitFor({ state: "visible", timeout: 10_000 });
  assert.equal(
    await element.locator(`[data-testid="correction-field-${pointNpcTestId}-name"]`).inputValue(),
    pointPerson.name,
    "point-of-use person Correct loads the person form",
  );
  await closeDrawerWithEscape();
  assert.equal(
    provider.totalCalls(),
    callsBeforePointOfUse,
    "point-of-use Correct routes made no model calls",
  );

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

  await openActiveCampaign(page, campaignId);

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
  await browserProof.openCampaignTab(page, "play");
  await element.locator('[data-testid="composer-send"]').waitFor({ state: "visible", timeout: 15_000 });

  // Play notes default Off in this public release (0.4.0). Enable them through
  // the Look drawer for the turn notes checks below, then restore the default
  // Off state so later flows see the public default.
  await element.locator('[data-testid="look-button"]').click();
  await element.locator('[data-testid="play-drawer"]').waitFor({ state: "visible", timeout: 10_000 });
  await element.locator('[data-testid="playnotes-on"]').click();
  await page.keyboard.press("Escape");
  await element.locator('[data-testid="play-drawer"]').waitFor({ state: "detached", timeout: 10_000 });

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

  // Restore the public default: Play notes Off (0.4.0 default).
  await element.locator('[data-testid="look-button"]').click();
  await element.locator('[data-testid="play-drawer"]').waitFor({ state: "visible", timeout: 10_000 });
  await element.locator('[data-testid="playnotes-off"]').click();
  await page.keyboard.press("Escape");
  await element.locator('[data-testid="play-drawer"]').waitFor({ state: "detached", timeout: 10_000 });

  // Act 2: one Do Turn with phase labels and streaming-free wait states.
  const callsBeforeAct2 = provider.totalCalls();
  const act2Text = `Check the lock chain with Sister Halden. ${SCRIPTED_MARKERS.act2}`;
  // Hold each Act 2 phase call so the proof observes the phase while held,
  // then releases immediately. No fixed provider sleeps.
  provider.holdCalls(
    "act2-deciding",
    ({ scenario, callKind }) => scenario === "act2" && callKind === "decision",
  );
  provider.holdCalls(
    "act2-writing",
    ({ scenario, callKind }) => scenario === "act2" && callKind === "narrator",
  );
  provider.holdCalls(
    "act2-recording",
    ({ scenario, callKind }) => scenario === "act2" && callKind === "records",
  );
  let act2Ui;
  try {
    act2Ui = await browserProof.sendActViaUi(page, { kind: "do", text: act2Text });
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
    provider.releaseCalls("act2-deciding");
    await waitForActPhase(element, "writing", "Act 2");
    assert.equal(
      ((await element.locator('[data-testid="act-phase"]').textContent()) ?? "").trim(),
      "Writing the story",
      "Act 2 writing phase label",
    );
    provider.releaseCalls("act2-writing");
    await waitForActPhase(element, "recording", "Act 2");
    assert.equal(
      ((await element.locator('[data-testid="act-phase"]').textContent()) ?? "").trim(),
      "Updating records",
      "Act 2 recording phase label",
    );
    provider.releaseCalls("act2-recording");
    await waitForCondition(
      async () => (await element.locator('[data-testid="act-cancel"]').count()) === 0,
      5_000,
      "Cancel is hidden from recording on",
    );
    await browserProof.waitForPlayAction(page, act2Text, 40_000);
  } finally {
    provider.releaseCalls("act2-deciding");
    provider.releaseCalls("act2-writing");
    provider.releaseCalls("act2-recording");
  }
  const act2TurnId = act2Ui.body.turnId;
  const act2RequestId = act2Ui.body.requestId;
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
    `You did ${act2Text}`,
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
  // Each Act 2 phase call was held by the proof and released after the phase
  // was observed, so every call shows a non-zero held duration. The old fixed
  // 2.5s phase delays are gone; the hold/release evidence replaces them.
  assert.equal(
    act2Calls.every((call) => (call.durationMs ?? 0) > 0),
    true,
    "Act 2 provider calls were held and released by the proof",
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
  await browserProof.openCampaignTab(page, "settings");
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

  // Menu > Tavola settings opens the Tavola-wide screen as a subview, makes no
  // provider call, and Back to the story restores the reading position.
  const callsBeforeTavolaSettings = provider.totalCalls();
  await browserProof.openCampaignTab(page, "tavola-settings");
  await waitForCondition(
    async () => (await element.locator('[data-testid="tavola-settings-narrator-row"]').count()) === 1,
    15_000,
    "Menu Tavola settings finishes loading",
  );
  assert.equal(await ui.textOf("subview-title"), "Tavola settings", "Menu opens the Tavola settings subview");
  for (const role of ["narrator", "planning", "records", "speaker", "image"]) {
    assert.equal(
      await element.locator(`[data-testid="tavola-settings-${role}-row"]`).count(),
      1,
      `Menu Tavola settings shows the ${role} row`,
    );
  }
  assert.equal(await element.locator('[data-testid="tavola-settings-debug-row"]').count(), 1, "Debug row");
  const menuSettingsText = await element.locator('[data-testid="tavola-settings-screen"]').innerText();
  assert.ok(!menuSettingsText.includes("Automatic painting"), "no automatic painting row yet");
  assert.ok(!menuSettingsText.includes("Portraits"), "no portraits row yet");
  assert.equal(provider.totalCalls(), callsBeforeTavolaSettings, "Tavola settings made no provider call");
  await browserProof.openCampaignTab(page, "play");
  await element.locator('[data-testid="play-turn"]').waitFor({ state: "visible", timeout: 15_000 });
  assert.equal(
    provider.totalCalls(),
    callsBeforeTavolaSettings,
    "returning to the story made no provider call",
  );

  // A Records failure commits the prose, shows the notice, and offers working links.
  await browserProof.openCampaignTab(page, "play");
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
  assert.deepEqual(
    failView?.suggestions,
    [
      { kind: "say", text: "I ask Nerissa Vale what they make of this." },
      { kind: "do", text: "I take a moment to look around and take stock." },
    ],
    "Records failure turn stores deterministic fallback Ideas",
  );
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

  // The player can open and use the fallback Ideas on the Records-failure Turn.
  const callsBeforeFailIdeas = provider.totalCalls();
  const failIdeasDetails = element.locator('[data-testid="ideas"]');
  await failIdeasDetails.waitFor({ state: "visible", timeout: 10_000 });
  assert.equal(
    await failIdeasDetails.evaluate((node) => node.open),
    false,
    "Records failure Ideas start collapsed",
  );
  await element.locator('[data-testid="ideas-toggle"]').click();
  await waitForCondition(
    async () => await failIdeasDetails.evaluate((node) => node.open),
    5_000,
    "Records failure Ideas opened",
  );
  const failIdeaKind = await browserProof.clickIdeaButton(page, 0);
  await waitForCondition(
    async () => (await browserProof.composerState(page)).text.length > 0,
    5_000,
    "records failure idea filled the composer",
  );
  const afterFailIdea = await browserProof.composerState(page);
  assert.equal(failIdeaKind, "say", "Records failure fallback Say Idea exposes its kind");
  assert.equal(afterFailIdea.sayChecked, true, "Records failure fallback Say Idea fills Say");
  assert.equal(
    afterFailIdea.text,
    "I ask Nerissa Vale what they make of this.",
    "Records failure fallback Say Idea fills the composer",
  );
  assert.equal(
    provider.totalCalls(),
    callsBeforeFailIdeas,
    "Records failure Idea fill made no provider call",
  );

  // The Records recovery control sits beside the open fallback Ideas. It opens
  // a confirmation that states a new Turn version is created. Cancel makes no
  // provider call and preserves the current Turn and Ideas. The control can be
  // reopened after Cancel.
  const callsBeforeRecovery = provider.totalCalls();
  const recoveryControl = element.locator('[data-testid="records-recovery"]');
  await recoveryControl.waitFor({ state: "visible", timeout: 10_000 });
  const recoveryOpenButton = element.locator('[data-testid="records-recovery-open"]');
  assert.equal(
    await recoveryOpenButton.isVisible(),
    true,
    "Records recovery Try again button is visible beside the fallback Ideas",
  );
  await recoveryOpenButton.click();
  const recoveryConfirm = element.locator('[data-testid="records-recovery-confirm"]');
  await recoveryConfirm.waitFor({ state: "visible", timeout: 10_000 });
  const recoveryConfirmText = (await recoveryConfirm.textContent()) ?? "";
  assert.ok(
    recoveryConfirmText.includes("creates a new version of"),
    "Records recovery confirmation states a new Turn version is created",
  );
  const recoveryCancelButton = element.locator('[data-testid="records-recovery-cancel"]');
  await recoveryCancelButton.click();
  await recoveryConfirm.waitFor({ state: "hidden", timeout: 10_000 });
  assert.equal(provider.totalCalls(), callsBeforeRecovery, "Records recovery Cancel made no provider call");
  // The current Turn and its fallback Ideas are preserved after Cancel.
  const failViewAfterCancel = await ctx.api(
    `/api/tavola/campaigns/${encodeURIComponent(campaignId)}/turns/${encodeURIComponent(failTurnId)}`,
  );
  assert.equal(failViewAfterCancel.status, 200, "Records failure GET turn after recovery Cancel");
  assert.deepEqual(
    failViewAfterCancel.json?.turn?.suggestions,
    [
      { kind: "say", text: "I ask Nerissa Vale what they make of this." },
      { kind: "do", text: "I take a moment to look around and take stock." },
    ],
    "Records failure fallback Ideas are preserved after recovery Cancel",
  );
  // The control can be reopened after Cancel.
  await recoveryOpenButton.click();
  await recoveryConfirm.waitFor({ state: "visible", timeout: 10_000 });
  assert.equal(await recoveryConfirm.isVisible(), true, "Records recovery confirmation reopens after Cancel");
  await recoveryCancelButton.click();
  await recoveryConfirm.waitFor({ state: "hidden", timeout: 10_000 });
  assert.equal(
    provider.totalCalls(),
    callsBeforeRecovery,
    "Records recovery second Cancel made no provider call",
  );

  const callsBeforeCorrectLink = provider.totalCalls();
  const correctLink = element.locator('[data-testid="records-failed-correct"]');
  await correctLink.focus();
  assert.equal(
    await correctLink.evaluate((node) => node.getRootNode()?.activeElement === node),
    true,
    "Records failure Correct link received keyboard focus",
  );
  // The binding design opens the matching CorrectionForm in a drawer, not a
  // Records section. Derive the intended target the same way the client does:
  // the first record of the first section that has records (People first).
  const detailBeforeCorrect = await waitForCampaignDetail(ctx, campaignId, () => true, "current head");
  const intendedNpc = detailBeforeCorrect.headTurn?.stateAfter?.npcs?.[0] ?? null;
  assert.ok(intendedNpc?.id, "Records failure head snapshot has an NPC to correct");
  const intendedTestId = String(intendedNpc.id).replace(/:/gu, "-");
  await page.keyboard.press("Enter");
  const correctionDrawerForm = element.locator(`[data-testid="correction-drawer-${intendedTestId}"]`);
  await correctionDrawerForm.waitFor({ state: "visible", timeout: 10_000 });
  assert.equal(
    await element.locator(`[data-testid="correction-field-${intendedTestId}-name"]`).inputValue(),
    intendedNpc.name,
    "Records failure Correct opens the matching form with the intended record loaded",
  );
  assert.equal(
    await element.locator('[data-testid="campaign-people"]').count(),
    0,
    "Records failure Correct opens a drawer, not a Records section",
  );
  assert.equal(provider.totalCalls(), callsBeforeCorrectLink, "Records failure Correct link made no call");
  // Escape closes the drawer and returns focus to the Correct link that opened it.
  await page.keyboard.press("Escape");
  await element.locator('[data-testid="play-drawer"]').waitFor({ state: "detached", timeout: 10_000 });
  assert.equal(
    await correctLink.evaluate((node) => node.getRootNode()?.activeElement === node),
    true,
    "Records failure Correct drawer Escape restores focus to the Correct link",
  );
  assert.equal(
    provider.totalCalls(),
    callsBeforeCorrectLink,
    "Records failure Correct drawer close made no call",
  );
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
    ((await element.locator('[data-testid="check-kicker"]').textContent()) ?? "").trim(),
    "The GM calls for a roll",
    "check panel heading",
  );
  assert.equal(await ui.textOf("check-action"), `Your action: ${check1Text}`, "check panel action line");
  assert.equal(
    ((await element.locator('[data-testid="pending-check"] .check-title').textContent()) ?? "").trim(),
    "Risky roll",
    "check panel tier title",
  );
  assert.equal(
    ((await element.locator('[data-testid="pending-check"] .check-odds strong').textContent()) ?? "").trim(),
    `${expectedCheck1Public.percent.success}%`,
    "check panel success odds",
  );
  assert.equal(
    ((await element.locator('[data-testid="pending-check"] .check-odds').textContent()) ?? "")
      .replace(/\s+/gu, " ")
      .trim(),
    `${expectedCheck1Public.percent.success}% success`,
    "check panel odds copy",
  );
  assert.equal(
    await ui.textOf("check-target"),
    `d20, needs ${CHECK_TIER_TABLE.risky.successAt}+`,
    "check panel target line",
  );
  assert.equal(await ui.textOf("check-stake"), check1Offer.stake, "UI stake");
  assert.equal(await ui.textOf("check-natural-note"), CHECK_NATURAL_NOTE, "check panel natural note");
  for (const removedTestId of [
    "check-tier",
    "check-bands",
    "check-label-success",
    "check-label-miss",
    "check-percent-success",
    "check-percent-miss",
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
  const pendingCheckPanel1 = element.locator('[data-testid="pending-check"]');
  assert.equal(
    checkPanelText.includes(check1Offer.onMiss),
    false,
    "miss outcome stays hidden before dice land",
  );
  assert.equal(
    await pendingCheckPanel1.getByRole("button", { name: "Roll", exact: true }).count(),
    1,
    "one labeled inline Roll control",
  );
  assert.equal(
    await pendingCheckPanel1.getByRole("button", { name: "Back off", exact: true }).count(),
    1,
    "one labeled inline Back off control",
  );
  await assertInlineChecksReachable(page, { backOffAllowed: true, label: "check 1 inline reachable" });
  const shellStructure = await element.evaluate((host) => {
    const root = host.shadowRoot;
    const q = (selector) => root.querySelector(selector);
    const sceneTime = q(".play-ui .scene-time-link");
    const thenLink = q(".play-ui .then-link");
    return {
      masthead: Boolean(q(".play-ui .masthead")),
      rail: Boolean(q(".play-ui .recap")),
      actionBar: Boolean(q(".play-ui .dock")),
      hereNowBar: Boolean(q('[data-testid="here-now-bar"]')),
      slimBarComponent: Boolean(q('[data-testid="slim-check-bar"]')),
      images: root.querySelectorAll(".play-ui img").length,
      monoTiles: root.querySelectorAll(".play-ui .mono").length,
      sceneTimeTabIndex: sceneTime ? sceneTime.tabIndex : null,
      turnThenLinkTabIndex: thenLink ? thenLink.tabIndex : null,
      mastheadText: q(".play-ui .masthead")?.textContent ?? "",
    };
  });
  assert.ok(shellStructure.masthead, "r20 masthead mounted");
  assert.ok(shellStructure.rail, "r20 rail mounted");
  assert.ok(shellStructure.actionBar, "r20 action bar mounted");
  assert.ok(shellStructure.hereNowBar, "Here & Now bar button mounted");
  assert.equal(shellStructure.slimBarComponent, false, "slim bar not mounted while inline buttons reachable");
  assert.equal(shellStructure.images, 0, "art-off check view has zero images");
  assert.equal(shellStructure.monoTiles, 0, "art-off check view has zero initials tiles");
  assert.equal(shellStructure.sceneTimeTabIndex, -1, "scene-heading time is a mouse target out of tab order");
  assert.equal(shellStructure.turnThenLinkTabIndex, 0, "turn time link is the keyboard target");
  assert.equal(shellStructure.mastheadText.includes("History"), false, "masthead has no History entry");
  assert.equal(
    await element.locator('[data-testid="menu-button"]').count(),
    1,
    "masthead Menu button present",
  );
  assert.equal(await element.locator('[data-testid^="tab-"]').count(), 0, "old campaign tabs are absent");
  assert.equal(
    await element.locator('[data-testid="campaign-tabbar"]').count(),
    0,
    "old campaign tab bar is absent",
  );
  assert.equal(
    await element.getByRole("button", { name: /reset|return to the check|revisit the check/iu }).count(),
    0,
    "no prototype reset or return-to-check controls",
  );

  // Drawer focus trap, inert background, theme switch, and Escape focus restore.
  const lookButton = element.locator('[data-testid="look-button"]');
  await lookButton.click();
  const lookDrawer = element.locator('[data-testid="play-drawer"]');
  await lookDrawer.waitFor({ state: "visible", timeout: 10_000 });
  assert.equal(
    await element.evaluate((host) => {
      const layout = host.shadowRoot.querySelector(".play-ui-layout");
      return Boolean(layout && layout.inert);
    }),
    true,
    "opening a drawer makes the shell background inert",
  );
  for (let press = 0; press < 30; press += 1) {
    await page.keyboard.press("Tab");
    const contained = await element.evaluate((host) => {
      const root = host.shadowRoot;
      const dialog = root.querySelector('[data-testid="play-drawer"]');
      const active = root.activeElement;
      if (!dialog || !active || !dialog.contains(active)) return false;
      return active.getClientRects().length > 0;
    });
    assert.equal(contained, true, `Tab press ${press + 1} stays on a visible drawer control`);
  }
  await element.locator('[data-testid="theme-light"]').click();
  await waitForCondition(
    async () => (await element.locator(".play-ui").first().getAttribute("data-mode")) === "light",
    5_000,
    "Light theme applies inside shadow root",
  );
  assert.equal(shellStructure.mastheadText.includes("History"), false);
  await element.locator('[data-testid="theme-dark"]').click();
  await page.keyboard.press("Escape");
  await lookDrawer.waitFor({ state: "detached", timeout: 10_000 });
  assert.equal(
    await element.evaluate((host) => {
      const root = host.shadowRoot;
      const layout = root.querySelector(".play-ui-layout");
      return (
        Boolean(layout && !layout.inert) && root.activeElement?.getAttribute("data-testid") === "look-button"
      );
    }),
    true,
    "Escape closes drawer, lifts inert, and restores focus to its trigger",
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
  await assertInlineChecksReachable(page, { backOffAllowed: true, label: "check 1 before capture" });
  await ui.capture("platform-story-check-pending.png", '[data-testid="pending-check"]', {
    block: "center",
    mustBeVisible: [
      '[data-testid="check-action"]',
      '[data-testid="check-stake"]',
      '[data-testid="pending-check"] .check-odds',
      '[data-testid="check-target"]',
      '[data-testid="check-natural-note"]',
      '[data-testid="check-roll"]',
      '[data-testid="check-back-off"]',
    ],
  });
  await assertInlineChecksReachable(page, { backOffAllowed: true, label: "check 1 before inline Roll" });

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
  const expectedCheck1CanonicalLine = sharedRollLine(expectedCheck1Public, expectedCheck1Result, false);
  assert.equal(
    await ui.textOf("roll-line"),
    expectedCheck1CanonicalLine,
    "screen roll line is shared formatter line",
  );
  assert.equal(
    await element.locator('[data-testid="roll-result"] .die-mini svg').getAttribute("data-die-face"),
    String(expectedCheck1Result.dice[0]),
    "die face shows the stored raw die",
  );
  await waitForCondition(
    async () => (await liveRegionText(element)).includes(expectedCheck1CanonicalLine),
    10_000,
    "polite live region announces the stored roll result line",
  );
  await ui.capture("cp3-roll-result-1440-dark.png", '[data-testid="roll-result"]', { block: "center" });
  await setShellTheme(page, element, "theme-light");
  await ui.capture("cp3-roll-result-1440-light.png", '[data-testid="roll-result"]', { block: "center" });
  await setShellTheme(page, element, "theme-dark");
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
  {
    const callsBeforeCopy = provider.totalCalls();
    await element.locator('[data-testid="copy-turn-button"]').click();
    await waitForCondition(
      async () => (await readClipboardText(page)).includes(expectedCheck1CanonicalLine),
      5_000,
      "check 1 Copy button writes stored roll line to clipboard",
    );
    assert.equal(provider.totalCalls(), callsBeforeCopy, "Copy check 1 Roll made zero provider calls");
  }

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
  assert.equal(
    await ui.textOf("turn-say"),
    `"${check2Text}"`,
    "paused Say turn shows the quoted Say line above prose when prose does not cover it",
  );
  assert.equal(
    provider.totalCalls(),
    callsBeforeCheck2 + 3,
    "paused Say card and Say line checks made no extra provider calls",
  );
  assert.equal(
    ((await element.locator('[data-testid="pending-check"] .check-title').textContent()) ?? "").trim(),
    "Desperate roll",
    "second check tier title",
  );
  assert.equal(
    ((await element.locator('[data-testid="pending-check"] .check-odds strong').textContent()) ?? "").trim(),
    `${expectedCheck2Public.percent.success}%`,
    "second check success odds",
  );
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
    await element.locator('[data-testid="check-tier"], [data-testid="check-bands"]').count(),
    0,
    "second check has no duplicated tier/percent rows",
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

  await assertInlineChecksReachable(page, { backOffAllowed: true, label: "check 2 inline reachable" });
  await assertSlimCheckRequired(page, { backOffAllowed: true, label: "check 2 slim required" });
  const backOffButton = element.locator('[data-testid="slim-check-back-off"]');
  const callsBeforeBackOff = provider.totalCalls();
  const backOffResponsePromise = page.waitForResponse(
    (candidate) =>
      candidate.request().method() === "POST" &&
      /^\/api\/tavola\/campaigns\/[^/]+\/back-off$/u.test(new URL(candidate.url()).pathname),
    { timeout: 30_000 },
  );
  await backOffButton.focus();
  assert.equal(
    await backOffButton.evaluate((node) => node.getRootNode()?.activeElement === node),
    true,
    "Back off control received keyboard focus",
  );
  await page.keyboard.press("Enter");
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
  assert.equal(
    await element.locator('[data-testid="slim-check-bar"]').count(),
    0,
    "slim bar gone after Back off",
  );
  assert.equal(
    await element.locator('[data-testid="check-roll"]').count(),
    0,
    "inline Roll gone after Back off",
  );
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
  await ui.capture("cp3-back-off-1440-dark.png", '[data-testid="back-off-result"]', { block: "center" });
  {
    const callsBeforeCopy = provider.totalCalls();
    await element.locator('[data-testid="copy-turn-button"]').click();
    await waitForCondition(
      async () => {
        const text = await readClipboardText(page);
        return (
          text.includes("You withdrew from the check. No dice were revealed.") &&
          text.includes(`Backing off: ${SCRIPTED_DECISIONS.checkBackOff.onBackOff}`)
        );
      },
      5_000,
      "Back off Copy button writes withdrawal text and cost to clipboard",
    );
    assert.equal(provider.totalCalls(), callsBeforeCopy, "Back off Copy made zero provider calls");
  }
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
  assert.equal(
    ((await element.locator('[data-testid="pending-check"] .check-title').textContent()) ?? "").trim(),
    "Hard roll",
    "forced check tier title",
  );
  assert.equal(
    ((await element.locator('[data-testid="pending-check"] .check-odds strong').textContent()) ?? "").trim(),
    `${expectedCheck3Public.percent.success}%`,
    "forced check odds percent",
  );
  assert.equal(await ui.textOf("check-stake"), check3Offer.stake, "forced check stake");
  assert.equal(
    ((await element.locator(".play-ui .check-roll-hint").textContent()) ?? "").trim(),
    "This roll cannot be avoided: press Roll when you are ready.",
    "forced check hint",
  );
  assert.equal(
    await element.locator('[data-testid="check-tier"], [data-testid="check-bands"]').count(),
    0,
    "forced check has no duplicated tier/percent rows",
  );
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
    await element
      .locator('[data-testid="pending-check"]')
      .getByRole("button", { name: "Roll", exact: true })
      .count(),
    1,
    "forced check has one inline Roll control",
  );
  assert.equal(
    await ui.textOf("check-back-off-notice"),
    "No backing off. This roll cannot be avoided; the story goes on from whatever the dice say.",
    "forced check explains why only Roll is shown with r20 cost copy",
  );
  assert.equal(
    await element
      .locator('[data-testid="pending-check"]')
      .textContent()
      .then((text) => (text ?? "").includes(check3Offer.onMiss)),
    false,
    "forced check hides miss outcome before roll",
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
  await assertInlineChecksReachable(page, {
    backOffAllowed: false,
    label: "forced desktop inline reachable",
  });
  await assertSlimCheckRequired(page, { backOffAllowed: false, label: "forced desktop slim required" });
  await assertInlineChecksReachable(page, { backOffAllowed: false, label: "forced desktop before capture" });
  const forcedDesktopGeometry = await element.evaluate((host) => {
    const root = host.shadowRoot;
    const row = root.querySelector(".check-actions-row");
    const cta = root.querySelector(".check-actions-row .roll-cta");
    const panel = root.querySelector('[data-testid="pending-check"]');
    const box = (el) => {
      const r = el.getBoundingClientRect();
      return { width: r.width, height: r.height };
    };
    return {
      isForcedClass: row?.classList.contains("is-forced") ?? false,
      cta: cta ? box(cta) : null,
      panel: panel ? box(panel) : null,
      backOffMounted: root.querySelectorAll('[data-testid="check-back-off"]').length,
    };
  });
  assert.equal(forcedDesktopGeometry.isForcedClass, true, "forced actions row has is-forced class");
  assert.ok(
    forcedDesktopGeometry.cta &&
      forcedDesktopGeometry.cta.width >= 200 &&
      forcedDesktopGeometry.cta.width <= 360,
    `desktop forced Roll CTA compact width: ${JSON.stringify(forcedDesktopGeometry.cta)}`,
  );
  assert.ok(
    forcedDesktopGeometry.panel && forcedDesktopGeometry.cta.width < forcedDesktopGeometry.panel.width * 0.5,
    "desktop forced Roll CTA is not a full-width slab",
  );
  assert.equal(forcedDesktopGeometry.backOffMounted, 0, "desktop forced has zero inline Back off buttons");
  await ui.capture("cp3-forced-pending-1440-dark.png", '[data-testid="pending-check"]', { block: "center" });
  await setShellTheme(page, element, "theme-light");
  await ui.capture("cp3-forced-pending-1440-light.png", '[data-testid="pending-check"]', { block: "center" });
  await setShellTheme(page, element, "theme-dark");

  await page.setViewportSize({ width: 390, height: 700 });
  await browserProof.waitForViewportSettled(page, 390, 700);
  await browserProof.closeMobileSidebar(page);
  await element.evaluate((host) => {
    const root = host.shadowRoot;
    const sc = root.querySelector(".play-ui .scroll");
    const cb = root.querySelector('[data-testid="pending-check"]');
    if (sc && cb) {
      sc.scrollTop = Math.max(
        0,
        sc.scrollTop + (cb.getBoundingClientRect().top - sc.getBoundingClientRect().top) - 6,
      );
      sc.dispatchEvent(new Event("scroll"));
    }
  });
  await browserProof.waitForScrollSettled(page);
  const measureForcedShort = () =>
    element.evaluate((host) => {
      const root = host.shadowRoot;
      const scroller = root.querySelector(".play-ui .scroll");
      const sr = scroller?.getBoundingClientRect();
      const rect = (selector) => {
        const el = root.querySelector(selector);
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { top: r.top, bottom: r.bottom, width: r.width, height: r.height };
      };
      const inViewport = (r) =>
        Boolean(r && r.width > 0 && r.height > 0 && r.top >= 0 && r.bottom <= window.innerHeight + 1);
      const inScroller = (r) =>
        inViewport(r) && Boolean(sr && r.top >= sr.top - 1 && r.bottom <= sr.bottom + 1);
      const odds = rect(".play-ui .check-odds");
      const stake = rect('[data-testid="check-stake"]');
      const rule = rect(".play-ui .check-rule");
      const cost = rect('[data-testid="check-back-off-notice"]');
      const inlineRoll = rect('[data-testid="check-roll"]');
      const slimRoll = rect('[data-testid="slim-check-roll"]');
      return {
        viewport: { width: window.innerWidth, height: window.innerHeight },
        scroller: sr ? { top: sr.top, bottom: sr.bottom } : null,
        oddsInView: inScroller(odds),
        stakeInView: inScroller(stake),
        ruleInView: inScroller(rule),
        costInView: inScroller(cost),
        inlineRollInView: inScroller(inlineRoll),
        slimRollInView: inViewport(slimRoll),
        slimBarCount: root.querySelectorAll('[data-testid="slim-check-bar"]').length,
        backOffButtons: root.querySelectorAll(
          '[data-testid="check-back-off"], [data-testid="slim-check-back-off"]',
        ).length,
      };
    });
  const forcedShortDark = await measureForcedShort();
  assert.equal(forcedShortDark.oddsInView, true, "390x700 forced odds on screen");
  assert.equal(forcedShortDark.stakeInView, true, "390x700 forced stake on screen");
  assert.equal(forcedShortDark.ruleInView, true, "390x700 forced rule on screen");
  assert.equal(forcedShortDark.costInView, true, "390x700 forced cost on screen");
  assert.equal(
    forcedShortDark.slimBarCount,
    forcedShortDark.inlineRollInView ? 0 : 1,
    "390x700 Dark slim bar present iff inline Roll buttons not fully visible",
  );
  assert.equal(
    forcedShortDark.inlineRollInView || forcedShortDark.slimRollInView,
    true,
    "390x700 forced Roll reachable on screen (inline or compact slim bar)",
  );
  assert.equal(forcedShortDark.backOffButtons, 0, "no Back off in forced inline or slim bar at 390x700");
  const overflowForced390 = await browserProof.measureTavolaOverflow(page);
  assert.equal(
    overflowForced390.ok,
    true,
    `forced 390x700 no overflow: ${JSON.stringify(overflowForced390)}`,
  );
  const saveShortShot = async (name) => {
    await page.screenshot({ path: path.join(ctx.evidenceDir, name), fullPage: false });
    ui.screenshots.push(name);
  };
  await saveShortShot("cp3-forced-pending-390x700-dark.png");
  await setShellTheme(page, element, "theme-light");
  const forcedShortLight = await measureForcedShort();
  assert.equal(forcedShortLight.stakeInView, true, "390x700 Light forced stake on screen");
  assert.equal(forcedShortLight.costInView, true, "390x700 Light forced cost on screen");
  assert.equal(
    forcedShortLight.slimBarCount,
    forcedShortLight.inlineRollInView ? 0 : 1,
    "390x700 Light slim bar present iff inline Roll buttons not fully visible",
  );
  assert.equal(
    forcedShortLight.inlineRollInView || forcedShortLight.slimRollInView,
    true,
    "390x700 Light forced Roll reachable on screen",
  );
  await saveShortShot("cp3-forced-pending-390x700-light.png");
  await setShellTheme(page, element, "theme-dark");
  await ui.setWide();

  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  const callsBeforeForcedRoll = provider.totalCalls();
  const forcedRollResponsePromise = page.waitForResponse(
    (candidate) =>
      candidate.request().method() === "POST" &&
      /^\/api\/tavola\/campaigns\/[^/]+\/roll$/u.test(new URL(candidate.url()).pathname),
    { timeout: 30_000 },
  );
  const forcedRollButton = element.locator('[data-testid="check-roll"]');
  await forcedRollButton.focus();
  assert.equal(
    await forcedRollButton.evaluate((node) => node.getRootNode()?.activeElement === node),
    true,
    "forced Roll control received keyboard focus",
  );
  await page.keyboard.press("Enter");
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
  const expectedForcedCanonicalLine = sharedRollLine(expectedCheck3Public, expectedCheck3Result, false);
  assert.equal(
    await ui.textOf("roll-line"),
    expectedForcedCanonicalLine,
    "forced screen roll line uses shared formatter",
  );
  await waitForCondition(
    async () => (await liveRegionText(element)).includes(expectedForcedCanonicalLine),
    10_000,
    "reduced-motion device still announces the stored roll result line",
  );
  assert.equal(
    await element.locator(".play-stage-wrap").evaluate((node) => node.classList.contains("reduce-motion")),
    true,
    "device prefers-reduced-motion marks play shell reduce-motion",
  );
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await ui.capture("cp3-forced-roll-1440-dark.png", '[data-testid="roll-result"]', { block: "center" });
  assert.equal(
    await element.locator('[data-testid="slim-check-bar"]').count(),
    0,
    "no slim bar after forced Roll resolves",
  );
  {
    const callsBeforeForcedCopy = provider.totalCalls();
    await element.locator('[data-testid="copy-turn-button"]').click();
    await waitForCondition(
      async () => (await readClipboardText(page)).includes(expectedForcedCanonicalLine),
      5_000,
      "forced Roll Copy button puts canonical stored roll line on clipboard",
    );
    assert.equal(provider.totalCalls(), callsBeforeForcedCopy, "forced Roll Copy made zero provider calls");

    await element.locator('[data-testid="story-so-far-button"]').click();
    const savePanel = element.locator('[data-testid="story-so-far-panel"]');
    await savePanel.waitFor({ state: "visible", timeout: 10_000 });
    await element.locator('[data-testid="copy-chapter-button"]').click();
    await waitForCondition(
      async () => {
        const lines = (await readClipboardText(page)).split("\n");
        return lines.includes(expectedForcedCanonicalLine);
      },
      5_000,
      "Save as text Copy this chapter includes forced canonical roll line",
    );

    const dlChapterPromise = page.waitForEvent("download", { timeout: 10_000 });
    await element.locator('[data-testid="export-chapter-button"]').click();
    const dlChapter = await dlChapterPromise;
    const chapterPath = await dlChapter.path();
    assert.ok(chapterPath, "chapter .md download has a file path");
    const chapterFileText = await readFile(chapterPath, "utf8");
    assert.ok(
      chapterFileText.split("\n").includes(expectedForcedCanonicalLine),
      "downloaded chapter .md contains exact forced canonical roll line on its own line",
    );
    assert.ok(dlChapter.suggestedFilename().endsWith(".md"), "chapter save file uses .md extension");

    const dlLoadedPromise = page.waitForEvent("download", { timeout: 10_000 });
    await element.locator('[data-testid="export-loaded-button"]').click();
    const dlLoaded = await dlLoadedPromise;
    const loadedPath = await dlLoaded.path();
    assert.ok(loadedPath, "loaded pages .md download has a file path");
    const loadedFileText = await readFile(loadedPath, "utf8");
    assert.ok(
      loadedFileText.split("\n").includes(expectedForcedCanonicalLine),
      "downloaded loaded pages .md contains exact forced canonical roll line on its own line",
    );
    assert.equal(
      provider.totalCalls(),
      callsBeforeForcedCopy,
      "chapter copy and downloads made zero provider calls",
    );
    await page.keyboard.press("Escape");
    await element.locator('[data-testid="play-drawer"]').waitFor({ state: "detached", timeout: 10_000 });
  }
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

  // Fourth check flow: an easy instant check rolls in code during the act job, then stages a client-only reveal.
  const check4StoryPoint = 11;
  const check4Text = `Cross the flooded stair before the surge climbs higher. ${SCRIPTED_MARKERS.checkInstant}`;
  const callsBeforeCheck4 = provider.totalCalls();
  // Hold the rollResolution Narrator call so the proof can observe the job
  // roll line and read the job API while the Narrator call is held, then
  // release immediately. No fixed 10s provider sleep.
  provider.holdCalls(
    "instant-writing",
    ({ scenario, callKind }) => scenario === "rollResolution" && callKind === "narrator",
  );
  let check4Ui;
  let check4TurnId;
  let check4RequestId;
  let check4JobId;
  let check4Offer;
  let check4CheckId;
  let expectedCheck4Result;
  let expectedCheck4RollLine;
  let check4JobRoll = null;
  try {
    check4Ui = await browserProof.sendActViaUi(page, { kind: "do", text: check4Text });
    check4TurnId = check4Ui.body.turnId;
    check4RequestId = check4Ui.body.requestId;
    check4JobId = check4Ui.body.jobId;
    assert.equal(check4Ui.requestBody?.expectedHeadRequestId, forcedRollRequestId, "check 4 expected head");
    assert.deepEqual(check4Ui.requestBody?.action, { kind: "do", text: check4Text }, "check 4 payload");
    await element.locator('[data-testid="act-running"]').waitFor({ state: "visible", timeout: 10_000 });
    await element.locator('[data-testid="job-roll"]').waitFor({ state: "visible", timeout: 10_000 });
    check4Offer = offerForScriptedDecision(SCRIPTED_DECISIONS.checkInstant);
    assert.equal(check4Offer.backOff, "allowed", "instant check offer allows Back off");
    assert.equal("onBackOff" in check4Offer, false, "instant check offer carries no back off cost");
    check4CheckId = checkIdFor(check4StoryPoint, deriveRngKey(seed, check4TurnId));
    expectedCheck4Result = rollCheck({
      seed,
      checkId: check4CheckId,
      offer: check4Offer,
      sha256: sha256Hex,
    });
    const expectedCheck4BandLabel = CHECK_BAND_LABELS[expectedCheck4Result.band];
    expectedCheck4RollLine = `Easy roll: ${d20FaceText(expectedCheck4Result.dice[0])} (needs ${CHECK_TIER_TABLE.easy.successAt}+) — ${expectedCheck4BandLabel}`;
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
    // The job roll was observed while the Narrator call was held. Release it
    // so the prose arrives and the staged instant card can appear.
    provider.releaseCalls("instant-writing");
    await browserProof.waitForPlayAction(page, check4Text, 40_000);
  } finally {
    provider.releaseCalls("instant-writing");
  }
  await element.locator('[data-testid="instant-check-card"]').waitFor({ state: "visible", timeout: 15_000 });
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
  const stagedCard = element.locator('[data-testid="instant-check-card"]');
  assert.equal(await stagedCard.getAttribute("data-phase"), "staged", "instant card starts staged");
  assert.equal(await stagedCard.locator("button").count(), 1, "staged card has only one button (Roll)");
  assert.equal(
    await stagedCard.locator('[data-testid="instant-check-roll"]').isEnabled(),
    true,
    "staged Roll enabled",
  );
  assert.equal(
    await stagedCard.getByRole("button", { name: "Back off", exact: true }).count(),
    0,
    "staged instant card has no Back off",
  );
  assert.equal(
    await element.locator('[data-testid="check-back-off"], [data-testid="slim-check-back-off"]').count(),
    0,
    "no Back off control anywhere while instant staged",
  );
  assert.equal(
    await element.locator('[data-testid="pending-check"]').count(),
    0,
    "staged instant is not a paused pending check",
  );
  assert.equal(
    await element.locator('[data-testid="slim-check-bar"]').count(),
    0,
    "no slim bar while instant staged",
  );
  assert.equal(
    ((await element.locator('[data-testid="turn-action"]').textContent()) ?? "").trim(),
    `You did ${check4Text}`,
    "staged view shows only player action line above card",
  );
  assert.equal(
    await element.locator('[data-testid="story"]').count(),
    0,
    "instant prose held back before Roll",
  );
  assert.equal(
    await element.locator('[data-testid="roll-result"]').count(),
    0,
    "stored roll band held back before Roll",
  );
  assert.equal(
    await element.locator(`article[data-turn-id="${check4TurnId}"] .roll-instant`).count(),
    0,
    "no instant roll line before Roll",
  );
  assert.equal(await element.locator('[data-testid="ideas"]').count(), 0, "Ideas held back before Roll");
  assert.equal(await ui.textOf("check-stake"), check4Offer.stake, "staged card stake");
  assert.equal(
    ((await stagedCard.locator(".check-odds strong").textContent()) ?? "").trim(),
    `${expectedCheck4Public.percent.success}%`,
    "staged card odds",
  );
  assert.equal(
    ((await stagedCard.locator('[data-testid="check-target"]').textContent()) ?? "").trim(),
    `d20, needs ${CHECK_TIER_TABLE.easy.successAt}+`,
    "staged card target",
  );
  const stagedCardText = (await stagedCard.textContent()) ?? "";
  assert.equal(stagedCardText.includes(check4Offer.onMiss), false, "no miss outcome text before Roll");
  assert.equal(stagedCardText.includes(expectedCheck4RollLine), false, "no stored roll line before Roll");
  assert.equal(
    (await liveRegionText(element)).includes(expectedCheck4RollLine),
    false,
    "live region does not announce stored result before Roll",
  );

  await element.locator('[data-testid="here-now-bar"]').click();
  await element.locator('[data-testid="here-now-panel"]').waitFor({ state: "visible", timeout: 10_000 });
  assert.equal(
    await element.locator('[data-testid="here-now-panel"]').getAttribute("data-turn-id"),
    check4Detail.headTurn?.parentId ?? null,
    "Here & Now stays on pre-turn state while instant card staged",
  );
  await page.keyboard.press("Escape");
  await element.locator('[data-testid="play-drawer"]').waitFor({ state: "detached", timeout: 10_000 });

  await ui.capture("cp3-instant-staged-card-1440-dark.png", '[data-testid="instant-check-card"]', {
    block: "center",
    mustBeVisible: ['[data-testid="instant-check-roll"]', '[data-testid="check-stake"]'],
  });

  // Export stays complete and unstaged even while the live card is staged.
  const callsBeforeStagedExport = provider.totalCalls();
  await element.locator('[data-testid="copy-turn-button"]').click();
  await waitForCondition(
    async () => {
      const text = await readClipboardText(page);
      return text.includes(expectedCheck4RollLine) && text.includes(`You did: ${check4Text}`);
    },
    5_000,
    "Copy turn while staged exports full canonical roll line and action",
  );
  const stagedProseText = (check4Detail.headTurn?.prose ?? "").trim();
  const stagedProseSnippet = stagedProseText.slice(0, 30);
  assert.ok(stagedProseSnippet.length >= 10, "stored instant prose present on Turn");
  assert.ok(
    (await readClipboardText(page)).includes(stagedProseSnippet),
    "Copy turn while staged includes stored prose hidden on screen",
  );

  const stagedReaderResp = await ctx.api(`/api/tavola/campaigns/${encodeURIComponent(campaignId)}/reader`);
  assert.equal(stagedReaderResp.status, 200, "reader API while instant staged");
  const stagedReaderTurns = stagedReaderResp.json.turns;
  const stagedPageModel = buildChapterPages([
    {
      tipTurnId: stagedReaderResp.json.tipTurnId,
      headTurnId: stagedReaderResp.json.headTurnId,
      turns: stagedReaderTurns,
      before: stagedReaderResp.json.before,
      skippedUnreadable: stagedReaderResp.json.skippedUnreadable,
    },
  ]).at(-1);
  assert.ok(stagedPageModel, "page model for staged export check");
  const expectedStagedChapterMd = chapterMarkdown(stagedPageModel, stagedReaderTurns);
  assert.ok(
    expectedStagedChapterMd.split("\n").includes(expectedCheck4RollLine),
    "chapter Markdown has canonical line",
  );
  assert.ok(expectedStagedChapterMd.includes(stagedProseSnippet), "chapter Markdown includes stored prose");

  await element.locator('[data-testid="story-so-far-button"]').click();
  await element.locator('[data-testid="story-so-far-panel"]').waitFor({ state: "visible", timeout: 10_000 });
  await element.locator('[data-testid="copy-chapter-button"]').click();
  await waitForCondition(
    async () => (await readClipboardText(page)) === expectedStagedChapterMd,
    5_000,
    "Copy chapter while staged equals complete unstaged Markdown",
  );
  const stagedDlPromise = page.waitForEvent("download", { timeout: 10_000 });
  await element.locator('[data-testid="export-chapter-button"]').click();
  const stagedDl = await stagedDlPromise;
  const stagedDlPath = await stagedDl.path();
  assert.ok(stagedDlPath, "staged chapter download path");
  assert.equal(
    await readFile(stagedDlPath, "utf8"),
    `${expectedStagedChapterMd}\n`,
    "downloaded chapter .md while staged equals complete unstaged Markdown",
  );
  await page.keyboard.press("Escape");
  await element.locator('[data-testid="play-drawer"]').waitFor({ state: "detached", timeout: 10_000 });
  assert.equal(
    provider.totalCalls(),
    callsBeforeStagedExport,
    "export while staged made zero provider calls",
  );

  // Reload before pressing Roll shows the staged card again.
  await browserProof.reloadTavola(page);
  await browserProof.waitForPlay(page);
  await element.locator('[data-testid="instant-check-card"]').waitFor({ state: "visible", timeout: 20_000 });
  await waitForCondition(
    async () => (await element.locator(".play-ui .dock").getAttribute("data-reader-ready")) === "true",
    10_000,
    "reader ready after pre-Roll reload",
  );
  assert.equal(
    await element.locator('[data-testid="instant-check-card"]').count(),
    1,
    "reload before Roll shows staged card again",
  );
  assert.equal(
    await element.locator('[data-testid="story"]').count(),
    0,
    "prose still hidden after reload before Roll",
  );
  assert.equal(
    await element.locator('[data-testid="roll-result"]').count(),
    0,
    "stored roll still hidden after reload before Roll",
  );
  assert.equal(
    await element.locator('[data-testid="ideas"]').count(),
    0,
    "Ideas still hidden after reload before Roll",
  );
  assert.equal(
    await element.locator('[data-testid="instant-check-card"] button').count(),
    1,
    "no Back off after reload before Roll",
  );

  // Roll focus and non-reduced reveal order, announcement, and zero calls.
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const stagedRollBtn = element.locator('[data-testid="instant-check-roll"]');
  await stagedRollBtn.focus();
  assert.equal(
    await stagedRollBtn.evaluate((node) => node.getRootNode()?.activeElement === node),
    true,
    "staged Roll receives focus as on a paused check",
  );

  const nonGetRequests = [];
  const onNonGetRequest = (req) => {
    try {
      const pathname = new URL(req.url()).pathname;
      if (req.method() !== "GET" && pathname.startsWith("/api/tavola/")) {
        nonGetRequests.push(`${req.method()} ${pathname}`);
      }
    } catch {
      // Ignore non-URL requests.
    }
  };
  page.on("request", onNonGetRequest);
  const callsBeforeInstantReveal = provider.totalCalls();
  try {
    await page.keyboard.press("Enter");
    await element
      .locator('[data-testid="instant-check-card"][data-phase="rolling"] .rolling-die-svg')
      .waitFor({ state: "visible", timeout: 5_000 });
    await element
      .locator('[data-testid="instant-check-card"]')
      .waitFor({ state: "detached", timeout: 10_000 });
    await element.locator('[data-testid="roll-result"]').waitFor({ state: "visible", timeout: 10_000 });
    await element.locator('[data-testid="story"]').waitFor({ state: "visible", timeout: 10_000 });
  } finally {
    page.off("request", onNonGetRequest);
  }

  assert.equal(
    await element.locator('[data-testid="pending-check"]').count(),
    0,
    "revealed instant Turn has no paused check panel",
  );
  assert.equal(
    await ui.textOf("roll-line"),
    expectedCheck4RollLine,
    "revealed instant roll line matches stored roll",
  );
  assert.equal(
    await ui.textOf("roll-line"),
    sharedRollLine(expectedCheck4Public, expectedCheck4Result, true),
    "revealed line equals shared formatter",
  );
  assert.equal(
    await element.locator('[data-testid="roll-result"]').getAttribute("data-die"),
    String(expectedCheck4Result.dice[0]),
    "revealed tiny die shows stored raw die",
  );
  assert.equal(
    await element.locator('[data-testid="roll-result"]').getAttribute("data-band"),
    expectedCheck4Result.band,
    "revealed result carries stored band",
  );
  assert.equal(
    await element.locator('[data-testid="roll-result"]').evaluate((node) => {
      const story = node.getRootNode()?.querySelector('[data-testid="story"]');
      return Boolean(story && node.compareDocumentPosition(story) & Node.DOCUMENT_POSITION_FOLLOWING);
    }),
    true,
    "stored result presentation appears before prose in DOM order",
  );
  await waitForCondition(
    async () => (await liveRegionText(element)).includes(expectedCheck4RollLine),
    10_000,
    "reveal announces the stored instant roll result line",
  );
  await element.locator('[data-testid="ideas"]').waitFor({ state: "visible", timeout: 10_000 });
  assert.equal(
    await element.locator('[data-testid="ideas"]').evaluate((n) => n.open),
    false,
    "Ideas return collapsed after reveal",
  );
  await element.locator('[data-testid="here-now-bar"]').click();
  await element.locator('[data-testid="here-now-panel"]').waitFor({ state: "visible", timeout: 10_000 });
  assert.equal(
    await element.locator('[data-testid="here-now-panel"]').getAttribute("data-turn-id"),
    check4TurnId,
    "Here & Now updates to instant Turn after Roll reveal",
  );
  await page.keyboard.press("Escape");
  await element.locator('[data-testid="play-drawer"]').waitFor({ state: "detached", timeout: 10_000 });

  assert.deepEqual(nonGetRequests, [], "staged reveal made zero non-GET API requests");
  assert.equal(provider.totalCalls(), callsBeforeInstantReveal, "staged reveal made zero model calls");
  const detailAfterInstantReveal = await readCampaignDetail(ctx, campaignId);
  assert.equal(
    detailAfterInstantReveal.progress?.headTurnId,
    check4TurnId,
    "staged reveal did not move head Turn",
  );
  assert.deepEqual(
    detailAfterInstantReveal.headTurn?.roll,
    { checkId: check4CheckId, ...expectedCheck4Result },
    "stored roll unchanged by client reveal (no reroll)",
  );
  assert.equal(
    await element.locator('[data-testid="composer-text"]').isDisabled(),
    false,
    "composer enabled after instant reveal",
  );

  // Reload after reveal keeps Turn revealed.
  await browserProof.reloadTavola(page);
  await browserProof.waitForPlay(page);
  await waitForCondition(
    async () => (await element.locator(".play-ui .dock").getAttribute("data-reader-ready")) === "true",
    10_000,
    "reader ready after post-reveal reload",
  );
  assert.equal(
    await element.locator('[data-testid="instant-check-card"]').count(),
    0,
    "no staged card after reload when already revealed",
  );
  await element.locator('[data-testid="roll-result"]').waitFor({ state: "visible", timeout: 15_000 });
  await element.locator('[data-testid="story"]').waitFor({ state: "visible", timeout: 15_000 });
  assert.equal(
    await ui.textOf("roll-line"),
    expectedCheck4RollLine,
    "persisted reveal shows stored roll line after reload",
  );
  assert.ok(
    await element.locator('[data-testid="ideas"]').isVisible(),
    "persisted reveal shows Ideas after reload",
  );

  await ui.capture("cp3-instant-roll-1440-dark.png", '[data-testid="play-turn"]', {
    block: "start",
    mustBeVisible: ['[data-testid="roll-result"]'],
  });
  // CP-9 speaker labels browser proof. A separate campaign keeps the speaker
  // call expectations isolated from the main story campaign.
  const speakerEvidence = await runSpeakerProofSegment(ctx, page, ui, element, provider, connection);

  assert.deepEqual(pageErrors, [], "no uncaught page errors during story and speaker flows");
  page.off("pageerror", onPageError);
  const providerCalls = provider.getCalls();
  const knownCallKinds = ["pitch", "plan", "replan", "decision", "narrator", "records", "guided", "speaker"];
  assert.deepEqual(
    providerCalls.filter((call) => !knownCallKinds.includes(call.callKind)),
    [],
    "every scripted provider call has an expected call kind",
  );
  const providerSummary = provider.summary();

  // Record high-level required assertion outcomes. Each ID corresponds to a
  // major proof area verified by the assertions above; reaching this point
  // means every node:assert check in that area passed.
  ctx.assertions?.record("story.pitch_approval", "pass");
  ctx.assertions?.record("story.opening_phases", "pass");
  ctx.assertions?.record("story.provider_hold_release", "pass");
  ctx.assertions?.record("story.say_do_turns", "pass");
  ctx.assertions?.record("story.checks_and_rolls", "pass");
  ctx.assertions?.record("story.records_failure", "pass");
  ctx.assertions?.record("story.speaker_labels", "pass");
  ctx.assertions?.record("story.turn_notes", "pass");

  return {
    summary:
      "Manual Start with an empty Story pitch saved a draft, ran Pitch, and approved the exact rendered pitch before the opening. The opening wrote the scripted Plan traits to the Campaign in one revision bump and showed Planning the story then Writing the story, reloaded and rejoined the running job, and a real Engine restart and same-request replay returned the same opening Turn and revision with no provider call and no traits write. The browser covered Say, Do, the quoted Say line and pending-card action text on a paused Say act, Idea fill, no-model correction, phase labels, Leads and Quests, World time and Carrying, GM Story plan spoilers, GM and public Facts, Records picker state, and a Records failure with working links. Decided checks ran Check decision, Narrator, and Records calls. A risky check resolved by Roll and showed the stored dice without a new decision call. A desperate check allowed Back off with its cost and resolved with no dice reveal. A forced hard check showed only Roll and resolved by Roll. An easy instant check showed the job roll before the Narrator call, staged a client-only Roll card with stake, odds, and no Back off that held back its prose, stored roll band, Ideas, and Here & Now changes until Roll, exported complete while staged, reloaded staged before Roll and revealed after Roll, and revealed the stored roll then prose in order with Roll focus, a live-region announcement, and no new server or model call. A separate Speaker Proof campaign covered speaker labels: Off by default with zero label calls on a quoted opening, the Settings connection picker and separate Save, a held label reply while the Turn committed and plain prose showed, labels with a visible You after release and no reload, click, focus, scroll, or live-region change, exactly one provider call across server and client ensure and polling, an older History Turn ensure with a stale-response guard, per-quote keyboard correction with persistence and zero model calls, neutral Not sure treatment for a hidden name with no correction choice, Off hiding stored labels and stopping calls, a persisted invalid reply that needed a manual Retry, and an unsupported quote layout that explained itself with no Retry.",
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
      shortPhone390x700: forcedShortDark,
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
      stagedClientReveal: true,
      reloadBeforeAndAfterVerified: true,
      exportUnstagedWhileStaged: true,
      zeroRevealServerAndModelCalls: true,
      ideasShown: true,
      publicCheck: expectedCheck4Public,
      providerCalls: check4Calls.map((call) => ({
        callKind: call.callKind,
        scenario: call.scenario,
        outcome: call.outcome,
      })),
    },
    providerCalls: providerSummary,
    speakerLabels: speakerEvidence,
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

// Speaker labels proof segment. It runs on its own scripted campaign inside
// the story step so the main campaign assertions keep their call-kind
// expectations. The segment covers the Off default, the Settings connection
// picker and save, a held label reply while a Turn commits, late labels with
// no reload, click, focus, scroll, or live-region change, one provider call
// across server and client ensure and polling, keyboard correction with
// persistence and zero model calls, hidden-name neutral treatment, older
// History ensure with a stale-response guard, Off hiding labels and stopping
// calls, a persisted invalid response that needs manual Retry, and an
// unsupported quote layout with no Retry.
function speakerCallsSince(provider, index) {
  return provider.callsSince(index).filter((call) => call.callKind === "speaker");
}

async function captureSpeakerPageState(page, element, liveRegion) {
  const focus = await page.evaluate(() => {
    const host = document.querySelector("marinara-capability-tavola");
    const root = host?.shadowRoot;
    const active = root?.activeElement ?? document.activeElement;
    return active ? (active.getAttribute?.("data-testid") ?? active.tagName) : null;
  });
  const scroll = await page.evaluate(() => ({
    y: window.scrollY ?? 0,
    top: document.scrollingElement?.scrollTop ?? 0,
  }));
  const live = ((await liveRegion.textContent()) ?? "").trim();
  return { focus, scroll, live };
}

// Returns the story paragraph texts with every speaker label wrap removed, so
// a labelled render can be compared with the plain prose capture.
async function readStoryParagraphsWithoutLabels(page, testId) {
  return page.evaluate((id) => {
    const host = document.querySelector("marinara-capability-tavola");
    const root = host?.shadowRoot;
    const story = root?.querySelector(`[data-testid="${id}"]`);
    if (!story) return null;
    const clone = story.cloneNode(true);
    for (const wrap of clone.querySelectorAll(".tavola-speaker-label-wrap")) wrap.remove();
    return [...clone.querySelectorAll("p")].map((paragraph) => paragraph.textContent ?? "");
  }, testId);
}

// Reads the live prose DOM structure: one entry per paragraph with its text,
// its italic runs, and its element count. Unlike the clone-strip reader
// above, this walks the real rendered DOM, so an Off display can be compared
// against a baseline captured when the same Turn showed plain prose.
async function readStoryDomStructure(page, testId) {
  return page.evaluate((id) => {
    const host = document.querySelector("marinara-capability-tavola");
    const root = host?.shadowRoot;
    const story = root?.querySelector(`[data-testid="${id}"]`);
    if (!story) return null;
    return [...story.querySelectorAll("p")].map((paragraph) => ({
      text: paragraph.textContent ?? "",
      italics: [...paragraph.querySelectorAll("em")].map((em) => em.textContent ?? ""),
      elements: paragraph.querySelectorAll("*").length,
    }));
  }, testId);
}

// Reads the data-testid of the focused element inside the Tavola shadow root,
// or null when focus sits on the document body.
async function readFocusedTestId(page) {
  return page.evaluate(() => {
    const host = document.querySelector("marinara-capability-tavola");
    const root = host?.shadowRoot;
    const active = root?.activeElement ?? null;
    if (active === null) return null;
    return active.getAttribute?.("data-testid") ?? active.tagName;
  });
}

async function saveSpeakerConnectionViaUi(page, element, expectedNotice) {
  await element.locator('[data-testid="settings-save-speaker"]').click();
  const notice = element.locator('[data-testid="settings-speaker-save-notice"]');
  await notice.filter({ hasText: expectedNotice }).waitFor({ timeout: 15_000 });
}

async function enableSpeakerConnectionViaUi(page, element, connection) {
  await browserProof.openCampaignTab(page, "settings");
  await browserProof.selectSettingsSpeakerConnectionViaUi(page, connection.displayName);
  await saveSpeakerConnectionViaUi(page, element, "Speaker labels connection saved.");
  const current = element.locator('[data-testid="settings-speaker-current"]');
  await current.filter({ hasText: SCRIPTED_MODEL_ID }).waitFor({ timeout: 10_000 });
}

async function disableSpeakerConnectionViaUi(page, element) {
  await browserProof.openCampaignTab(page, "settings");
  await element.locator('[data-testid="settings-speaker-off"]').click();
  const staged = element.locator('[data-testid="settings-speaker-notice"]');
  await staged
    .filter({ hasText: "Speaker labels Off selected. Select Save speaker connection to keep it." })
    .waitFor({ timeout: 15_000 });
  await saveSpeakerConnectionViaUi(page, element, "Speaker labels turned off.");
  const current = element.locator('[data-testid="settings-speaker-current"]');
  await current.filter({ hasText: "Off" }).waitFor({ timeout: 10_000 });
}

async function runSpeakerProofSegment(ctx, page, ui, element, provider, connection) {
  const liveRegion = element.locator('.tavola-sr[role="status"]');
  const evidence = {};

  // A fresh campaign keeps speaker call expectations isolated from the main
  // story campaign. Speaker labels stay Off by default. No global-defaults
  // reset: the Narrator connection is picked explicitly in Setup below.
  await browserProof.backToCampaigns(page);
  await browserProof.newCampaignViaUi(page);
  const speakerTitle = "Speaker Proof";
  await browserProof.fillSetupFields(page, {
    title: speakerTitle,
    premise: `A fogbound harbor waits for the last ferry of the evening. ${SCRIPTED_MARKERS.opening}`,
    tone: "tense and hopeful",
    writingDirections: "Keep the pace quick and use the harbor details.",
    playerName: "Mara",
    playerDescription: "A ferry pilot with a brass harbor key and a steady hand.",
    contentBoundaries: "Stormbound harbor mystery.",
    storyPitch:
      "A fogbound harbor waits for the last ferry of the evening. Follow the harbor warden and the lock keeper before the tide floods the lower streets.",
  });
  const picked = await browserProof.selectConnectionViaUi(page, connection.displayName);
  assert.equal(picked.connectionText, SCRIPTED_MODEL_ID, "speaker campaign Connection model");
  const callsBeforeCampaign = provider.totalCalls();
  const started = await browserProof.startTypedCampaignViaUi(page);
  const campaignId = started.createBody.campaign.id;
  const openingTurnId = started.openingBody.turnId;
  await browserProof.waitForPlay(page);
  await element.locator('[data-testid="play-turn"]').waitFor({ state: "visible", timeout: 40_000 });
  await element.locator('[data-testid="story"]').waitFor({ state: "visible", timeout: 15_000 });
  await waitForCampaignDetail(
    ctx,
    campaignId,
    (detail) => detail.progress?.headTurnId === openingTurnId && detail.progress?.inflightJobId === null,
    "speaker campaign opening head",
  );
  const openingCalls = provider.callsSince(callsBeforeCampaign);
  assertScriptedCallKinds(openingCalls, ["plan", "narrator", "records"], "speaker campaign opening");
  assert.equal(
    speakerCallsSince(provider, callsBeforeCampaign).length,
    0,
    "Off default made zero speaker calls on the quoted opening",
  );
  assert.equal(
    await element.locator('[data-testid="speaker-label-q1"]').count(),
    0,
    "Off default shows no speaker labels",
  );
  // Baseline plain-prose DOM structure for the opening Turn, captured while
  // labels have never been shown for it.
  const openingPlainStructure = await readStoryDomStructure(page, "story");
  evidence.campaignId = campaignId;
  evidence.openingTurnId = openingTurnId;

  // The Settings row shows Off, never Same as Narrator.
  await browserProof.openCampaignTab(page, "settings");
  assert.equal(
    await ui.textOf("settings-speaker-current"),
    "Off",
    "speaker labels default to Off in Settings",
  );
  const speakerSectionText = await page.evaluate(() => {
    const host = document.querySelector("marinara-capability-tavola");
    const section = host?.shadowRoot?.querySelector('[aria-labelledby="tavola-settings-speaker-heading"]');
    return section ? (section.textContent ?? "") : null;
  });
  assert.ok(speakerSectionText !== null, "speaker labels Settings section exists");
  assert.ok(
    !speakerSectionText.includes("Same as Narrator"),
    "speaker labels row never shows Same as Narrator",
  );

  // Hold speaker replies and script the opening turn reply: a known NPC, a
  // hidden NPC, and a narration quote. Enabling happens on the Settings tab,
  // where no Turn is displayed, so no ensure fires yet.
  provider.holdSpeakerCalls();
  provider.setSpeakerReply((messages) => {
    const user = messages.find((message) => message.role === "user")?.content ?? "";
    const lines = [];
    for (const match of user.matchAll(/\u27E6q(\d+)\u27E7/gu)) {
      const q = Number(match[1]);
      const speaker = q === 1 ? "npc:1" : q === 2 ? "npc:4" : "narration";
      lines.push(`q${q}: ${speaker}, neutral`);
    }
    return lines.join("\n");
  });
  await enableSpeakerConnectionViaUi(page, element, connection);

  // Displaying the quoted opening Turn starts one held ensure. Plain prose
  // shows while the label reply is held open. The baseline is captured before
  // the tab switch because the ensure fires as soon as the Turn displays.
  const callsBeforeOpeningLabels = provider.totalCalls();
  await browserProof.openCampaignTab(page, "play");
  await element.locator('[data-testid="story"]').waitFor({ state: "visible", timeout: 15_000 });
  await waitForCondition(
    async () => speakerCallsSince(provider, callsBeforeOpeningLabels).length === 1,
    15_000,
    "opening Turn ensure started one held speaker call",
  );
  const heldOpeningCalls = speakerCallsSince(provider, callsBeforeOpeningLabels);
  assert.equal(heldOpeningCalls[0].outcome, "pending", "opening speaker call is held open");
  assert.equal(
    await element.locator('[data-testid="speaker-label-q1"]').count(),
    0,
    "held labels show plain prose first",
  );
  await element.locator('[data-testid="play-running"]').waitFor({ state: "hidden", timeout: 15_000 });
  await page.evaluate(() => {
    window.__speakerProofMarker = "kept";
  });
  // Park focus on the document body so the late-label comparison starts from
  // a known focus state.
  await page.evaluate(() => {
    const host = document.querySelector("marinara-capability-tavola");
    const active = host?.shadowRoot?.activeElement ?? document.activeElement;
    if (active && typeof active.blur === "function") active.blur();
  });
  const beforeOpeningRelease = await captureSpeakerPageState(page, element, liveRegion);
  const proseBeforeOpeningLabels = await readStoryParagraphsWithoutLabels(page, "story");
  provider.releaseSpeakerCalls();
  const openingLabelQ1 = element.locator('[data-testid="speaker-label-q1"]');
  await openingLabelQ1.waitFor({ state: "visible", timeout: 20_000 });
  await waitForCondition(
    async () => (await element.locator('[data-testid="speaker-label-q3"]').count()) === 1,
    15_000,
    "all opening labels arrived",
  );
  assert.equal(
    ((await openingLabelQ1.textContent()) ?? "").trim(),
    "Nerissa Vale",
    "known NPC label shows the plain name",
  );
  assert.equal(
    ((await element.locator('[data-testid="speaker-label-q2"]').textContent()) ?? "").trim(),
    "Not sure",
    "hidden NPC attribution renders as neutral Not sure",
  );
  assert.equal(
    ((await element.locator('[data-testid="speaker-label-q3"]').textContent()) ?? "").trim(),
    "Not spoken",
    "narration quote renders as Not spoken",
  );
  const afterOpeningRelease = await captureSpeakerPageState(page, element, liveRegion);
  assert.equal(
    await page.evaluate(() => window.__speakerProofMarker === "kept"),
    true,
    "late labels arrived without a reload",
  );
  assert.deepEqual(afterOpeningRelease.focus, beforeOpeningRelease.focus, "late labels moved no focus");
  assert.deepEqual(afterOpeningRelease.scroll, beforeOpeningRelease.scroll, "late labels moved no scroll");
  assert.equal(
    afterOpeningRelease.live,
    beforeOpeningRelease.live,
    "late labels made no live-region announcement",
  );
  assert.equal(
    speakerCallsSince(provider, callsBeforeOpeningLabels).length,
    1,
    "server ensure, client ensure, and polling deduped to one speaker call",
  );
  assert.deepEqual(
    await readStoryParagraphsWithoutLabels(page, "story"),
    proseBeforeOpeningLabels,
    "labels added no prose change on the opening Turn",
  );
  const storyTextWithLabels = await element.locator('[data-testid="story"]').textContent();
  assert.ok(
    !storyTextWithLabels.includes("Hooded stranger"),
    "hidden NPC name never appears in the story labels",
  );
  assert.ok(!storyTextWithLabels.includes("npc:"), "no raw NPC id appears in the story labels");

  // The hidden NPC is never offered as a correction choice. Choices open from
  // the label button by keyboard.
  const openingLabelQ2 = element.locator('[data-testid="speaker-label-q2"]');
  await openingLabelQ2.focus();
  await page.keyboard.press("Enter");
  const openingChoices = element.locator('[data-testid="speaker-choices-q2"]');
  await openingChoices.waitFor({ state: "visible", timeout: 10_000 });
  const choiceLabels = await openingChoices.locator("button").allTextContents();
  assert.deepEqual(
    choiceLabels.map((label) => label.trim()),
    ["You", "Nerissa Vale", "Bram Ostrin", "Tessa Quill", "Not sure", "Not spoken"],
    "correction choices offer You, known candidates, Not sure, and Not spoken",
  );
  assert.ok(
    !choiceLabels.some((label) => label.includes("Hooded stranger")),
    "hidden NPC is never offered as a correction choice",
  );
  await openingLabelQ2.focus();
  await page.keyboard.press("Enter");
  await waitForCondition(
    async () => (await element.locator('[data-testid="speaker-choices-q2"]').count()) === 0,
    10_000,
    "choice row closes",
  );
  evidence.openingLabels = { q1: "Nerissa Vale", q2: "Not sure", q3: "Not spoken" };

  // A new act commits while its label reply is held open. Plain prose appears
  // first; releasing the reply brings labels with a visible You and no reload,
  // click, focus, scroll, or live-region change.
  provider.holdSpeakerCalls();
  provider.setSpeakerReply((messages) => {
    const user = messages.find((message) => message.role === "user")?.content ?? "";
    const lines = [];
    for (const match of user.matchAll(/\u27E6q(\d+)\u27E7/gu)) {
      const q = Number(match[1]);
      lines.push(`q${q}: ${q === 1 ? "npc:2" : "you"}, neutral`);
    }
    return lines.join("\n");
  });
  const callsBeforeHeldAct = provider.totalCalls();
  const heldActText = `Ask the ferryman about the crossing. ${SCRIPTED_MARKERS.speakerAct}`;
  const heldActUi = await browserProof.sendActViaUi(page, { kind: "do", text: heldActText });
  const heldActTurnId = heldActUi.body.turnId;
  await browserProof.waitForPlayAction(page, heldActText, 40_000);
  await waitForCampaignDetail(
    ctx,
    campaignId,
    (detail) => detail.progress?.headTurnId === heldActTurnId && detail.progress?.inflightJobId === null,
    "held act head",
  );
  await waitForCondition(
    async () => speakerCallsSince(provider, callsBeforeHeldAct).length === 1,
    15_000,
    "held act started one speaker call",
  );
  const heldActCalls = provider.callsSince(callsBeforeHeldAct);
  assert.deepEqual(
    heldActCalls.map((call) => call.callKind),
    ["decision", "narrator", "records", "speaker"],
    "held act provider call sequence",
  );
  assert.deepEqual(
    heldActCalls.slice(0, 3).map((call) => call.outcome),
    ["completed", "completed", "completed"],
    "held act story calls completed while the speaker call is held",
  );
  assert.equal(
    heldActCalls[3].outcome,
    "pending",
    "act speaker call is held open while the Turn is committed",
  );
  assert.equal(
    await element.locator('[data-testid="speaker-label-q1"]').count(),
    0,
    "held act labels show plain prose first",
  );
  await element.locator('[data-testid="play-running"]').waitFor({ state: "hidden", timeout: 15_000 });
  await page.evaluate(() => {
    window.__speakerProofMarker = "kept";
  });
  await page.evaluate(() => {
    const host = document.querySelector("marinara-capability-tavola");
    const active = host?.shadowRoot?.activeElement ?? document.activeElement;
    if (active && typeof active.blur === "function") active.blur();
  });
  const beforeActRelease = await captureSpeakerPageState(page, element, liveRegion);
  const proseBeforeActLabels = await readStoryParagraphsWithoutLabels(page, "story");
  provider.releaseSpeakerCalls();
  const actLabelQ1 = element.locator('[data-testid="speaker-label-q1"]');
  await actLabelQ1.waitFor({ state: "visible", timeout: 20_000 });
  await waitForCondition(
    async () => (await element.locator('[data-testid="speaker-label-q2"]').count()) === 1,
    15_000,
    "both act labels arrived",
  );
  assert.equal(
    ((await actLabelQ1.textContent()) ?? "").trim(),
    "Bram Ostrin",
    "act label q1 shows the known NPC name",
  );
  assert.equal(
    ((await element.locator('[data-testid="speaker-label-q2"]').textContent()) ?? "").trim(),
    "You",
    "act label q2 shows the visible You label",
  );
  const afterActRelease = await captureSpeakerPageState(page, element, liveRegion);
  assert.equal(
    await page.evaluate(() => window.__speakerProofMarker === "kept"),
    true,
    "act labels arrived without a reload",
  );
  assert.deepEqual(afterActRelease.focus, beforeActRelease.focus, "act labels moved no focus");
  assert.deepEqual(afterActRelease.scroll, beforeActRelease.scroll, "act labels moved no scroll");
  assert.equal(afterActRelease.live, beforeActRelease.live, "act labels made no live-region announcement");
  assert.equal(
    speakerCallsSince(provider, callsBeforeHeldAct).length,
    1,
    "act labels deduped to one speaker call across ensure and polling",
  );
  assert.deepEqual(
    await readStoryParagraphsWithoutLabels(page, "story"),
    proseBeforeActLabels,
    "labels added no prose change on the act Turn",
  );
  evidence.heldActTurnId = heldActTurnId;

  // Keyboard correction on the head Turn: q2 changes from You to Not sure,
  // the other quote keeps its label, no model call runs, and the explicit
  // correction announces politely.
  const callsBeforeCorrection = provider.totalCalls();
  const actLabelQ2 = element.locator('[data-testid="speaker-label-q2"]');
  await actLabelQ2.focus();
  await page.keyboard.press("Enter");
  const actChoices = element.locator('[data-testid="speaker-choices-q2"]');
  await actChoices.waitFor({ state: "visible", timeout: 10_000 });
  const correctChoice = element.locator('[data-testid="speaker-choice-q2-unknown"]');
  await correctChoice.focus();
  await page.keyboard.press("Enter");
  await waitForCondition(
    async () =>
      ((await element.locator('[data-testid="speaker-label-q2"]').textContent()) ?? "").trim() === "Not sure",
    15_000,
    "corrected label shows Not sure",
  );
  assert.equal(
    ((await element.locator('[data-testid="speaker-label-q1"]').textContent()) ?? "").trim(),
    "Bram Ostrin",
    "correction changed only the targeted quote",
  );
  assert.equal(speakerCallsSince(provider, callsBeforeCorrection).length, 0, "correction made no model call");
  await waitForCondition(
    async () => ((await liveRegion.textContent()) ?? "").includes("Speaker label updated."),
    10_000,
    "explicit correction announced politely",
  );
  // Focus returns to the corrected label when the correction settles.
  await waitForCondition(
    async () => (await readFocusedTestId(page)) === "speaker-label-q2",
    10_000,
    "focus returned to the corrected label after success",
  );

  // A failed correction keeps the old label, shows a local error for the
  // targeted quote, and returns focus to the label. The proof fails one
  // PATCH at the browser route level without changing production behavior.
  // The handler aborts the first PATCH only. It never unroutes itself:
  // unroute inside a running handler makes Playwright continue that same
  // route, which skips the abort and throws "Route is already handled".
  // The segment unroutes after the assertions below, when no request is in
  // flight.
  let failedPatch = false;
  const failHandler = async (route) => {
    if (!failedPatch && route.request().method() === "PATCH") {
      failedPatch = true;
      await route.abort();
    } else {
      await route.continue();
    }
  };
  await page.route("**/turns/*/speaker-labels", failHandler);
  const failLabelQ1 = element.locator('[data-testid="speaker-label-q1"]');
  await failLabelQ1.focus();
  await page.keyboard.press("Enter");
  const failChoices = element.locator('[data-testid="speaker-choices-q1"]');
  await failChoices.waitFor({ state: "visible", timeout: 10_000 });
  const failChoice = element.locator('[data-testid="speaker-choice-q1-you"]');
  await failChoice.focus();
  await page.keyboard.press("Enter");
  const errorQ1 = element.locator('[data-testid="speaker-error-q1"]');
  await errorQ1.waitFor({ state: "visible", timeout: 15_000 });
  assert.equal(
    ((await element.locator('[data-testid="speaker-label-q1"]').textContent()) ?? "").trim(),
    "Bram Ostrin",
    "failed correction keeps the old label",
  );
  assert.equal(
    ((await element.locator('[data-testid="speaker-label-q2"]').textContent()) ?? "").trim(),
    "Not sure",
    "failed correction leaves the other quote untouched",
  );
  assert.equal(
    speakerCallsSince(provider, callsBeforeCorrection).length,
    0,
    "failed correction made no model call",
  );
  await waitForCondition(
    async () => (await readFocusedTestId(page)) === "speaker-label-q1",
    10_000,
    "focus returned to the label after a failed correction",
  );
  await page.unroute("**/turns/*/speaker-labels", failHandler);

  // Reload: the correction persists from the server and the stored ready
  // labels need no new speaker call.
  await browserProof.reloadTavola(page);
  await browserProof.waitForPlay(page);
  await element.locator('[data-testid="play-turn"]').waitFor({ state: "visible", timeout: 40_000 });
  await waitForCondition(
    async () =>
      ((await element.locator('[data-testid="speaker-label-q2"]').textContent()) ?? "").trim() === "Not sure",
    20_000,
    "corrected label persisted after reload",
  );
  assert.equal(
    ((await element.locator('[data-testid="speaker-label-q1"]').textContent()) ?? "").trim(),
    "Bram Ostrin",
    "other label persisted after reload",
  );
  assert.equal(
    speakerCallsSince(provider, callsBeforeCorrection).length,
    0,
    "reload with stored ready labels made no speaker call",
  );
  evidence.correctedActTurnId = heldActTurnId;

  // Older History Turn ensure with a stale-response guard. A new act commits
  // while speaker labels are Off, so it stays unlabelled. Re-enabling and
  // selecting it in History starts one held call; switching the selection
  // before the release must keep the late labels off the newly selected Turn.
  await disableSpeakerConnectionViaUi(page, element);
  await browserProof.openCampaignTab(page, "play");
  const callsBeforeOffAct = provider.totalCalls();
  const offActText = `Check the ferry rope before boarding. ${SCRIPTED_MARKERS.speakerAct}`;
  const offActUi = await browserProof.sendActViaUi(page, { kind: "do", text: offActText });
  const offActTurnId = offActUi.body.turnId;
  await browserProof.waitForPlayAction(page, offActText, 40_000);
  await waitForCampaignDetail(
    ctx,
    campaignId,
    (detail) => detail.progress?.headTurnId === offActTurnId && detail.progress?.inflightJobId === null,
    "off act head",
  );
  assert.equal(speakerCallsSince(provider, callsBeforeOffAct).length, 0, "Off act made no speaker call");
  assert.equal(
    await element.locator('[data-testid="speaker-label-q1"]').count(),
    0,
    "Off act shows no labels",
  );
  // Baseline plain-prose DOM structure for this Turn, captured while it
  // displays with labels Off before any label call runs for it.
  const offActPlainStructure = await readStoryDomStructure(page, "story");

  provider.holdSpeakerCalls();
  provider.setSpeakerReply((messages) => {
    const user = messages.find((message) => message.role === "user")?.content ?? "";
    const lines = [];
    for (const match of user.matchAll(/\u27E6q(\d+)\u27E7/gu)) {
      const q = Number(match[1]);
      lines.push(`q${q}: ${q === 1 ? "you" : "npc:2"}, neutral`);
    }
    return lines.join("\n");
  });
  await enableSpeakerConnectionViaUi(page, element, connection);
  // History auto-selects the head Turn on mount, so the baseline is captured
  // before the tab switch: the auto-selected ensure starts the held call.
  const callsBeforeHistoryEnsure = provider.totalCalls();
  await browserProof.openCampaignTab(page, "history");
  await element.locator('[data-testid="history-screen"]').waitFor({ state: "visible", timeout: 15_000 });
  await element.locator('[data-testid="history-loading"]').waitFor({ state: "detached", timeout: 15_000 });
  await element.locator('[data-testid="history-turn-story"]').waitFor({ state: "visible", timeout: 15_000 });
  assert.ok(
    ((await element.locator('[data-testid="history-turn-story"]').textContent()) ?? "").includes(
      "Last crossing",
    ),
    "History auto-selected the unlabelled head Turn",
  );
  await waitForCondition(
    async () => speakerCallsSince(provider, callsBeforeHistoryEnsure).length === 1,
    15_000,
    "History ensure started one held speaker call for the older Turn",
  );
  assert.equal(
    await element.locator('[data-testid="history-turn-story"] [data-testid^="speaker-label-"]').count(),
    0,
    "held History labels show plain prose first",
  );

  // GET status never starts model work, even while a call is held.
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const status = await ctx.api(
      `/api/tavola/campaigns/${encodeURIComponent(campaignId)}/turns/${encodeURIComponent(offActTurnId)}/speaker-labels`,
    );
    assert.equal(status.status, 200, "speaker status GET status");
    assert.equal(status.json?.labels?.status, "pending", "speaker status GET reports pending");
  }
  assert.equal(
    speakerCallsSince(provider, callsBeforeHistoryEnsure).length,
    1,
    "status GETs started no speaker call",
  );

  // Switch the selection before releasing. The late labels must not appear on
  // the newly selected Turn.
  await element.locator(`[data-testid="history-entry-${openingTurnId}"]`).first().click();
  await waitForCondition(
    async () =>
      (await element
        .locator('[data-testid="history-turn-story"] [data-testid="speaker-label-q3"]')
        .count()) === 1,
    15_000,
    "opening Turn shows its stored labels in History",
  );
  assert.equal(
    (
      (await element
        .locator('[data-testid="history-turn-story"] [data-testid="speaker-label-q1"]')
        .textContent()) ?? ""
    ).trim(),
    "Nerissa Vale",
    "opening Turn keeps its own stored labels",
  );
  provider.releaseSpeakerCalls();
  await waitForCondition(
    async () => {
      const status = await ctx.api(
        `/api/tavola/campaigns/${encodeURIComponent(campaignId)}/turns/${encodeURIComponent(offActTurnId)}/speaker-labels`,
      );
      return status.json?.labels?.status === "ready";
    },
    15_000,
    "released History call stored the older Turn labels",
  );
  // Wait for the selected Turn's speaker-label DOM to stabilize across two
  // reads. This replaces the old fixed 2.5s quiet-window sleep: the condition
  // proves the client has processed the late label arrival before we assert
  // no leak, instead of hoping 2.5s was long enough.
  await waitForCondition(
    async () => {
      const first = await element
        .locator('[data-testid="history-turn-story"] [data-testid^="speaker-label-"]')
        .count();
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      const second = await element
        .locator('[data-testid="history-turn-story"] [data-testid^="speaker-label-"]')
        .count();
      return first === second;
    },
    10_000,
    "selected Turn speaker-label DOM stabilized after late arrival",
  );
  assert.equal(
    await element.locator('[data-testid="history-turn-story"] [data-testid^="speaker-label-"]').count(),
    3,
    "late labels for the older Turn never leaked onto the selected Turn",
  );
  assert.equal(
    (
      (await element
        .locator('[data-testid="history-turn-story"] [data-testid="speaker-label-q1"]')
        .textContent()) ?? ""
    ).trim(),
    "Nerissa Vale",
    "selected Turn still shows its own labels after the late arrival",
  );

  // Re-selecting the older Turn shows its stored labels immediately with no
  // new call.
  const callsBeforeReselect = provider.totalCalls();
  await element.locator(`[data-testid="history-entry-${offActTurnId}"]`).first().click();
  await waitForCondition(
    async () =>
      (await element
        .locator('[data-testid="history-turn-story"] [data-testid="speaker-label-q2"]')
        .count()) === 1,
    15_000,
    "re-selected Turn shows its stored labels",
  );
  assert.equal(
    (
      (await element
        .locator('[data-testid="history-turn-story"] [data-testid="speaker-label-q1"]')
        .textContent()) ?? ""
    ).trim(),
    "You",
    "re-selected Turn shows its own stored q1 label",
  );
  assert.equal(
    (
      (await element
        .locator('[data-testid="history-turn-story"] [data-testid="speaker-label-q2"]')
        .textContent()) ?? ""
    ).trim(),
    "Bram Ostrin",
    "re-selected Turn shows its own stored q2 label",
  );
  assert.equal(
    speakerCallsSince(provider, callsBeforeReselect).length,
    0,
    "re-selecting a labelled Turn made no speaker call",
  );
  evidence.historyStaleGuardTurnId = offActTurnId;

  // Off hides stored labels immediately and stops new calls.
  await disableSpeakerConnectionViaUi(page, element);
  await browserProof.openCampaignTab(page, "play");
  const callsBeforeOffDisplay = provider.totalCalls();
  await element.locator('[data-testid="story"]').waitFor({ state: "visible", timeout: 15_000 });
  await waitForCondition(
    async () => (await element.locator('[data-testid="speaker-label-q1"]').count()) === 0,
    10_000,
    "Off hid the labels on the Play head Turn",
  );
  assert.ok(
    ((await element.locator('[data-testid="story"]').textContent()) ?? "").includes("Last crossing"),
    "Off keeps the plain prose readable",
  );
  // The live unlabelled DOM matches the baseline captured when this Turn
  // showed plain prose before any label call ran for it.
  assert.deepEqual(
    await readStoryDomStructure(page, "story"),
    offActPlainStructure,
    "Off restores the exact unlabelled prose DOM on the Play head Turn",
  );
  await browserProof.openCampaignTab(page, "history");
  await element.locator('[data-testid="history-screen"]').waitFor({ state: "visible", timeout: 15_000 });
  await element.locator('[data-testid="history-loading"]').waitFor({ state: "detached", timeout: 15_000 });
  await element.locator(`[data-testid="history-entry-${openingTurnId}"]`).first().click();
  await element.locator('[data-testid="history-turn-story"]').waitFor({ state: "visible", timeout: 15_000 });
  // Wait for the history story DOM to stabilize across two reads. Replaces the
  // old fixed 1.5s sleep: the condition proves any async label load has
  // settled before we assert zero labels, instead of hoping 1.5s was enough.
  await waitForCondition(
    async () => {
      const first = await element
        .locator('[data-testid="history-turn-story"] [data-testid^="speaker-label-"]')
        .count();
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      const second = await element
        .locator('[data-testid="history-turn-story"] [data-testid^="speaker-label-"]')
        .count();
      return first === second;
    },
    10_000,
    "history story speaker-label DOM stabilized",
  );
  assert.equal(
    await element.locator('[data-testid="history-turn-story"] [data-testid^="speaker-label-"]').count(),
    0,
    "Off hides stored labels in History too",
  );
  assert.deepEqual(
    await readStoryDomStructure(page, "history-turn-story"),
    openingPlainStructure,
    "Off restores the exact unlabelled prose DOM in History",
  );
  assert.equal(
    speakerCallsSince(provider, callsBeforeOffDisplay).length,
    0,
    "Off display made no speaker call",
  );

  // Cached non-head reader speaker labels: Off cached pages, then On refetches
  // loaded reader pages so non-head static labels load with zero model calls;
  // turning Off again hides cached static labels and labels in Copy/Save as text.
  {
    const callsBeforeCachedLabels = provider.totalCalls();
    await browserProof.openCampaignTab(page, "play");
    const headAtBlock = await readCampaignDetail(ctx, campaignId);
    assert.equal(
      headAtBlock.progress?.headTurnId,
      offActTurnId,
      "cached label block head stays offActTurnId",
    );
    assert.equal(
      await element.locator(".play-ui .tavola-speaker-static").count(),
      0,
      "Off shows zero non-head static speaker labels before refetch",
    );

    await enableSpeakerConnectionViaUi(page, element, connection);
    await browserProof.openCampaignTab(page, "play");
    const nonHeadLabelIds = [openingTurnId, heldActTurnId];
    for (const turnId of nonHeadLabelIds) {
      await waitForCondition(
        async () => {
          const article = element.locator(`article[data-turn-id="${turnId}"]`);
          if ((await article.count()) === 0) return false;
          return (await article.locator(".tavola-speaker-static").count()) > 0;
        },
        15_000,
        `On eventually loads cached non-head speaker labels for ${turnId}`,
      );
    }

    const onReaderResp = await ctx.api(`/api/tavola/campaigns/${encodeURIComponent(campaignId)}/reader`);
    assert.equal(onReaderResp.status, 200, "On reader API status");
    const onTurns = onReaderResp.json.turns;
    const readerPageShape = (turns) => ({
      tipTurnId: onReaderResp.json.tipTurnId,
      headTurnId: onReaderResp.json.headTurnId,
      turns,
      before: onReaderResp.json.before,
      skippedUnreadable: onReaderResp.json.skippedUnreadable,
    });
    const onPageModel = buildChapterPages([readerPageShape(onTurns)]).at(-1);
    assert.ok(onPageModel, "On live chapter page model built");

    for (const turnId of nonHeadLabelIds) {
      const apiTurn = onTurns.find((t) => t.id === turnId);
      assert.ok(
        apiTurn && apiTurn.speakerLabels.length > 0,
        `non-head turn ${turnId} has server speakerLabels when On`,
      );
      const domLabels = (
        await element.locator(`article[data-turn-id="${turnId}"] .tavola-speaker-static`).allTextContents()
      ).map((t) => t.trim());
      assert.deepEqual(
        domLabels,
        apiTurn.speakerLabels.map((row) => row.label),
        `DOM static labels match reader labels for ${turnId}`,
      );

      const expectedPlain = turnPlainText(apiTurn, onTurns);
      await element.locator(`article[data-turn-id="${turnId}"] button[title="Copy turn as text"]`).click();
      await waitForCondition(
        async () => (await readClipboardText(page)) === expectedPlain,
        5_000,
        `On non-head Copy includes speaker labels for ${turnId}`,
      );
    }

    const sampleLabel = onTurns
      .flatMap((t) => t.speakerLabels)
      .find((row) => row.label !== "Not spoken" && row.label !== "Not sure")?.label;
    assert.ok(sampleLabel, "sample named speaker label exists");

    await element.locator('[data-testid="story-so-far-button"]').click();
    await element
      .locator('[data-testid="story-so-far-panel"]')
      .waitFor({ state: "visible", timeout: 10_000 });
    const expectedChapterOn = chapterMarkdown(onPageModel, onTurns);
    const expectedLoadedOn = pagesMarkdown([onPageModel], onTurns);
    assert.ok(expectedChapterOn.includes(`(${sampleLabel})`), "On chapter Markdown has parenthesized label");
    assert.ok(expectedLoadedOn.includes(`(${sampleLabel})`), "On loaded Markdown has parenthesized label");
    await page.evaluate(() => navigator.clipboard.writeText("STALE_SENTINEL"));
    await element.locator('[data-testid="copy-chapter-button"]').click();
    await waitForCondition(
      async () => (await readClipboardText(page)) === expectedChapterOn,
      5_000,
      "On Copy chapter has labels",
    );

    const onDl = page.waitForEvent("download", { timeout: 10_000 });
    await element.locator('[data-testid="export-loaded-button"]').click();
    const onDownload = await onDl;
    const onDownloadPath = await onDownload.path();
    assert.ok(onDownloadPath, "On loaded .md download path");
    assert.equal(
      await readFile(onDownloadPath, "utf8"),
      expectedLoadedOn,
      "On loaded pages .md matches labelled Markdown",
    );
    await page.keyboard.press("Escape");
    await element.locator('[data-testid="play-drawer"]').waitFor({ state: "detached", timeout: 10_000 });

    await disableSpeakerConnectionViaUi(page, element);
    await browserProof.openCampaignTab(page, "play");
    assert.equal(
      await element.locator(".play-ui .tavola-speaker-static").count(),
      0,
      "Off immediately hides cached non-head static labels without waiting for reader GET",
    );
    // Wait for the reader refetch to settle (data-reader-ready returns to
    // true). Replaces the old fixed 1.2s sleep: the condition proves the
    // refetch completed before we assert labels stay hidden.
    await waitForCondition(
      async () => (await element.locator(".play-ui .dock").getAttribute("data-reader-ready")) === "true",
      15_000,
      "reader ready after speaker-off refetch",
    );
    assert.equal(
      await element.locator(".play-ui .tavola-speaker-static").count(),
      0,
      "Off keeps cached non-head static labels hidden after reader refetch settles",
    );
    assert.equal(
      await element.locator('.play-ui [data-testid^="speaker-label-q"]').count(),
      0,
      "Off hides head interactive speaker labels too",
    );

    const offTurns = onTurns.map((t) => ({ ...t, speakerLabels: [] }));
    const offPageModel = buildChapterPages([readerPageShape(offTurns)]).at(-1);
    assert.ok(offPageModel, "Off live chapter page model built");
    const expectedChapterOff = chapterMarkdown(offPageModel, offTurns);
    const expectedLoadedOff = pagesMarkdown([offPageModel], offTurns);
    assert.ok(!expectedChapterOff.includes(`(${sampleLabel})`), "Off chapter Markdown omits label suffix");
    assert.ok(!expectedLoadedOff.includes(`(${sampleLabel})`), "Off loaded Markdown omits label suffix");

    for (const turnId of nonHeadLabelIds) {
      const offApiTurn = offTurns.find((t) => t.id === turnId);
      const expectedOffPlain = turnPlainText(offApiTurn, offTurns);
      await page.evaluate(() => navigator.clipboard.writeText("STALE_LABELLED_SENTINEL"));
      await element.locator(`article[data-turn-id="${turnId}"] button[title="Copy turn as text"]`).click();
      await waitForCondition(
        async () => (await readClipboardText(page)) === expectedOffPlain,
        5_000,
        `Off non-head Copy excludes cached speaker labels for ${turnId}`,
      );
    }

    await element.locator('[data-testid="story-so-far-button"]').click();
    await element
      .locator('[data-testid="story-so-far-panel"]')
      .waitFor({ state: "visible", timeout: 10_000 });
    await page.evaluate(() => navigator.clipboard.writeText("STALE_CHAPTER_SENTINEL"));
    await element.locator('[data-testid="copy-chapter-button"]').click();
    await waitForCondition(
      async () => (await readClipboardText(page)) === expectedChapterOff,
      5_000,
      "Off Copy chapter excludes labels",
    );
    const offDl = page.waitForEvent("download", { timeout: 10_000 });
    await element.locator('[data-testid="export-chapter-button"]').click();
    const offDownload = await offDl;
    const offDownloadPath = await offDownload.path();
    assert.ok(offDownloadPath, "Off chapter .md download path");
    assert.equal(
      await readFile(offDownloadPath, "utf8"),
      `${expectedChapterOff}\n`,
      "Off chapter .md matches unlabelled Markdown",
    );
    await page.keyboard.press("Escape");
    await element.locator('[data-testid="play-drawer"]').waitFor({ state: "detached", timeout: 10_000 });

    assert.equal(
      headAtBlock.progress?.headTurnId,
      (await readCampaignDetail(ctx, campaignId)).progress?.headTurnId,
      "speaker On/Off reader refetch never moves head",
    );
    assert.equal(
      speakerCallsSince(provider, callsBeforeCachedLabels).length,
      0,
      "speaker connection refetch, cached On/Off display, and copy/export made zero speaker model calls",
    );
    evidence.cachedNonHeadOnOff = {
      turnIds: nonHeadLabelIds,
      staticLabelsMatchedReaderOn: true,
      offHidImmediately: true,
      copyAndDownloadsVerified: true,
    };
  }

  // A persisted invalid response needs a manual Retry. The reply script
  // returns invalid lines once, then a valid reply for the explicit Retry.
  await enableSpeakerConnectionViaUi(page, element, connection);
  await browserProof.openCampaignTab(page, "play");
  provider.setSpeakerReply(() => "this is not a valid label reply");
  const callsBeforeInvalidAct = provider.totalCalls();
  const invalidActText = `Signal the ferryman for the crossing. ${SCRIPTED_MARKERS.speakerAct}`;
  const invalidActUi = await browserProof.sendActViaUi(page, { kind: "do", text: invalidActText });
  const invalidActTurnId = invalidActUi.body.turnId;
  await browserProof.waitForPlayAction(page, invalidActText, 40_000);
  await waitForCampaignDetail(
    ctx,
    campaignId,
    (detail) => detail.progress?.headTurnId === invalidActTurnId && detail.progress?.inflightJobId === null,
    "invalid act head",
  );
  const invalidNote = element.locator('[data-testid="play-speaker-note"]');
  await invalidNote.waitFor({ state: "visible", timeout: 20_000 });
  assert.ok(
    ((await invalidNote.textContent()) ?? "").includes("model reply"),
    "persisted invalid response shows its note",
  );
  const retryButton = element.locator('[data-testid="play-speaker-retry"]');
  await retryButton.waitFor({ state: "visible", timeout: 10_000 });
  assert.equal(
    speakerCallsSince(provider, callsBeforeInvalidAct).length,
    1,
    "invalid reply spent exactly one speaker call",
  );
  assert.equal(
    await element.locator('[data-testid="speaker-label-q1"]').count(),
    0,
    "failed labels show plain prose",
  );

  // Reload does not auto-retry the persisted failure.
  await browserProof.reloadTavola(page);
  await browserProof.waitForPlay(page);
  await element.locator('[data-testid="play-turn"]').waitFor({ state: "visible", timeout: 40_000 });
  await retryButton.waitFor({ state: "visible", timeout: 20_000 });
  assert.equal(
    speakerCallsSince(provider, callsBeforeInvalidAct).length,
    1,
    "reload did not auto-retry the persisted failure",
  );

  // The explicit Retry starts exactly one new attempt and labels appear.
  provider.setSpeakerReply((messages) => {
    const user = messages.find((message) => message.role === "user")?.content ?? "";
    const lines = [];
    for (const match of user.matchAll(/\u27E6q(\d+)\u27E7/gu)) {
      const q = Number(match[1]);
      lines.push(`q${q}: ${q === 1 ? "npc:1" : "you"}, neutral`);
    }
    return lines.join("\n");
  });
  const callsBeforeRetry = provider.totalCalls();
  await retryButton.click();
  await waitForCondition(
    async () => (await element.locator('[data-testid="speaker-label-q2"]').count()) === 1,
    20_000,
    "Retry delivered labels",
  );
  assert.equal(
    ((await element.locator('[data-testid="speaker-label-q1"]').textContent()) ?? "").trim(),
    "Nerissa Vale",
    "Retry labels show the known NPC name",
  );
  assert.equal(
    ((await element.locator('[data-testid="speaker-label-q2"]').textContent()) ?? "").trim(),
    "You",
    "Retry labels show the visible You label",
  );
  assert.equal(
    speakerCallsSince(provider, callsBeforeRetry).length,
    1,
    "manual Retry started exactly one new speaker call",
  );
  evidence.retryTurnId = invalidActTurnId;

  // An unsupported quote layout explains itself and offers no Retry. The scan
  // fails before any slot or provider call.
  const callsBeforeUnsupportedAct = provider.totalCalls();
  const unsupportedActText = `Read the harbor sign. ${SCRIPTED_MARKERS.speakerUnsupported}`;
  const unsupportedActUi = await browserProof.sendActViaUi(page, {
    kind: "do",
    text: unsupportedActText,
  });
  const unsupportedActTurnId = unsupportedActUi.body.turnId;
  await browserProof.waitForPlayAction(page, unsupportedActText, 40_000);
  await waitForCampaignDetail(
    ctx,
    campaignId,
    (detail) =>
      detail.progress?.headTurnId === unsupportedActTurnId && detail.progress?.inflightJobId === null,
    "unsupported act head",
  );
  const unsupportedCalls = provider.callsSince(callsBeforeUnsupportedAct);
  assertScriptedCallKinds(unsupportedCalls, ["decision", "narrator", "records"], "unsupported quote act");
  const unsupportedNote = element.locator('[data-testid="play-speaker-note"]');
  await unsupportedNote.waitFor({ state: "visible", timeout: 20_000 });
  assert.ok(
    ((await unsupportedNote.textContent()) ?? "").includes("quote layout"),
    "unsupported quote layout explains itself",
  );
  assert.equal(
    await element.locator('[data-testid="play-speaker-retry"]').count(),
    0,
    "unsupported quote layout offers no Retry",
  );
  assert.ok(
    ((await element.locator('[data-testid="story"]').textContent()) ?? "").includes("harbor sign"),
    "unsupported quote layout keeps the prose readable",
  );
  evidence.unsupportedTurnId = unsupportedActTurnId;

  provider.clearSpeakerReply();
  provider.releaseSpeakerCalls();
  return evidence;
}
