import assert from "node:assert/strict";
import * as browserProof from "../browser-proof.mjs";
import {
  SCRIPTED_MARKERS,
  SCRIPTED_MODEL_ID,
  SCRIPTED_PROSE,
  SCRIPTED_RECORDS,
} from "../scripted-provider.mjs";
import {
  assertScriptedCallKinds,
  createUiHelpers,
  ensureBrowserPage,
  ensureScriptedProviderAndConnection,
  openActiveCampaign,
  readCampaignPlans,
  waitForCampaignDetail,
  waitForCondition,
} from "./shared.mjs";

const CAMPAIGN_TITLE = "The Lantern Ledger";
const PROMISE_TEXT = "Mara promised the warden a lantern before dawn.";
const KNOWS_LEARNED = "Saw a hooded lantern climb the tower.";
const KNOWS_ADDED = "Knows the tower door opens from the quay.";

async function correctRecord(page, element, testId) {
  const save = element.locator(`[data-testid="correction-save-${testId}"]`);
  const responsePromise = page.waitForResponse(
    (candidate) =>
      candidate.request().method() === "POST" &&
      /^\/api\/tavola\/campaigns\/[^/]+\/corrections$/u.test(new URL(candidate.url()).pathname),
    { timeout: 30_000 },
  );
  await save.click();
  const response = await responsePromise;
  const body = await response.json();
  const request = response.request().postDataJSON();
  assert.equal(
    response.status(),
    200,
    `correction ${testId} status: ${response.status()} ${JSON.stringify(body)}`,
  );
  assert.equal(body?.status, "committed", `correction ${testId} committed`);
  return { body, request, turnId: body.turnId, requestId: request?.requestId };
}

export async function runBeta9Step(ctx) {
  const page = await ensureBrowserPage(ctx);
  const ui = createUiHelpers(ctx, page);
  const { element } = ui;
  const connection = await ensureScriptedProviderAndConnection(ctx);
  const provider = ctx.scriptedProvider;

  await browserProof.reloadTavola(page);
  await browserProof.waitForTavolaScreen(page);
  await browserProof.backToCampaigns(page);
  await browserProof.newCampaignViaUi(page);
  await browserProof.fillSetupFields(page, {
    title: CAMPAIGN_TITLE,
    premise: "A fogbound harbor keeps a ledger of old promises.",
    tone: "calm and watchful",
    writingDirections: "Keep the pace steady.",
    playerName: "Mara",
    playerDescription: "A ferry pilot who keeps a harbor ledger.",
    contentBoundaries: "Harbor mystery.",
    storyPitch: "A ledger of harbor promises comes due before dawn.",
  });
  const picked = await browserProof.selectConnectionViaUi(page, connection.displayName);
  assert.equal(picked.connectionText, SCRIPTED_MODEL_ID, "host picker shows the scripted model name");

  const callsBeforeOpening = provider.totalCalls();
  const started = await browserProof.startTypedCampaignViaUi(page);
  const campaignId = started.createBody.campaign.id;
  const openingTurnId = started.openingBody.turnId;
  const openingRequestId = started.openingBody.requestId;
  await element.locator('[data-testid="play-turn"]').waitFor({ state: "visible", timeout: 40_000 });
  const openingDetail = await waitForCampaignDetail(
    ctx,
    campaignId,
    (detail) =>
      detail.progress?.headTurnId === openingTurnId &&
      detail.progress?.headRequestId === openingRequestId &&
      detail.progress?.inflightJobId === null,
    "due-knows opening head",
    40_000,
  );
  assert.equal(openingDetail.progress.nodeCount, 1, "typed start opened with one Progress node");
  const openingCalls = provider.callsSince(callsBeforeOpening);
  assertScriptedCallKinds(openingCalls, ["plan", "narrator", "records"], "due-knows opening");
  assert.deepEqual(
    openingCalls.map((call) => call.scenario),
    ["opening", "opening", "opening"],
    "typed start opening scenarios",
  );

  // One Say act sets a promise fact due time and two NPC knows entries.
  const actText = `Note the promise and ask what the tower keeper saw. ${SCRIPTED_MARKERS.dueKnows}`;
  const callsBeforeAct = provider.totalCalls();
  const actUi = await browserProof.sendActViaUi(page, { kind: "say", text: actText });
  const actTurnId = actUi.body.turnId;
  const actRequestId = actUi.body.requestId;
  assert.equal(actUi.requestBody?.expectedHeadRequestId, openingRequestId, "due-knows act expected head");
  assert.deepEqual(actUi.requestBody?.action, { kind: "say", text: actText }, "due-knows act payload");
  await browserProof.waitForPlayAction(page, actText, 40_000);
  await element.locator('[data-testid="story"]').waitFor({ state: "visible", timeout: 15_000 });
  const actDetail = await waitForCampaignDetail(
    ctx,
    campaignId,
    (detail) =>
      detail.progress?.headTurnId === actTurnId &&
      detail.progress?.headRequestId === actRequestId &&
      detail.progress?.inflightJobId === null,
    "due-knows act head",
  );
  assert.equal(actDetail.progress.nodeCount, 2, "due-knows act added the second Progress node");
  const actParagraphs = await element.locator('[data-testid="story"] p').allTextContents();
  assert.deepEqual(actParagraphs, SCRIPTED_PROSE.dueKnows.split(/\n{2,}/u), "due-knows act UI prose");
  assert.equal(
    ((await element.locator('[data-testid="play-recap"]').textContent()) ?? "").trim(),
    SCRIPTED_RECORDS.dueKnows.recap,
    "due-knows act UI recap",
  );
  const actCalls = provider.callsSince(callsBeforeAct);
  assertScriptedCallKinds(actCalls, ["decision", "narrator", "records"], "due-knows act");
  assert.deepEqual(
    actCalls.map((call) => call.scenario),
    ["dueKnows", "dueKnows", "dueKnows"],
    "due-knows act scenarios",
  );

  const snapshot = actDetail.headTurn?.stateAfter;
  const promiseFact = snapshot.facts.find((fact) => fact.text === PROMISE_TEXT);
  assert.ok(promiseFact, "promise fact is in the public snapshot");
  assert.equal(promiseFact.kind, "promise", "promise fact kind");
  assert.deepEqual(promiseFact.due, { day: 2, part: "morning" }, "Records due days convert from turn end");
  assert.equal(promiseFact.dueShownStoryPoint, null, "unshown due item keeps its null stamp");
  const beforePlans = await readCampaignPlans(ctx, campaignId);
  assert.deepEqual(
    beforePlans.npcs.find((npc) => npc.id === "npc:1")?.knows,
    [KNOWS_LEARNED],
    "Records learned text appends to npc:1 knows",
  );
  assert.deepEqual(
    beforePlans.npcs.find((npc) => npc.id === "npc:5")?.knows,
    ["Keeps the spare key at the tower foot."],
    "Records learned text starts the new NPC knows list",
  );

  // World tab shows the Due line from the public snapshot.
  await browserProof.openCampaignTab(page, "world");
  const dueLine = `Due: ${PROMISE_TEXT} (day 2, morning)`;
  assert.equal(await ui.textOf("due-line"), dueLine, "World tab shows the scripted Due line");
  await ui.capture("platform-beta9-due-line.png", '[data-testid="scene-record"]', {
    block: "center",
    mustBeVisible: ['[data-testid="due-line"]'],
  });

  // People shows the knows list only with GM notes on.
  await browserProof.openCampaignTab(page, "people");
  const gmNotesToggle = element.locator('[data-testid="gm-notes-toggle"]');
  assert.equal(await gmNotesToggle.getAttribute("aria-pressed"), "false", "GM notes starts off");
  assert.equal(
    await element
      .locator('[data-testid="npc-record"][data-record-id="npc:1"] [data-testid="npc-knows"]')
      .count(),
    0,
    "People hides knows while GM notes is off",
  );
  await gmNotesToggle.click();
  const npc1 = element.locator('[data-testid="npc-record"][data-record-id="npc:1"]');
  await npc1.locator('[data-testid="npc-knows"]').waitFor({ state: "visible", timeout: 15_000 });
  assert.equal(
    ((await npc1.locator('[data-testid="npc-knows"]').textContent()) ?? "").trim(),
    `Knows: ${KNOWS_LEARNED}`,
    "People shows the learned knows item for npc:1",
  );
  const npc5 = element.locator('[data-testid="npc-record"][data-record-id="npc:5"]');
  assert.equal(
    ((await npc5.locator('[data-testid="npc-knows"]').textContent()) ?? "").trim(),
    "Knows: Keeps the spare key at the tower foot.",
    "People shows the learned knows item for the new NPC",
  );
  await ui.capture("platform-beta9-npc-knows.png", '[data-testid="npc-record"][data-record-id="npc:1"]', {
    block: "center",
    mustBeVisible: ['[data-testid="npc-knows"]'],
  });

  // Correct the npc:1 knows list through the no-model correction UI.
  await npc1.locator('[data-testid="correction-details-npc-1"] summary').click();
  const knowsField = element.locator('[data-testid="correction-field-npc-1-knows"]');
  await knowsField.waitFor({ state: "visible", timeout: 10_000 });
  assert.equal(await knowsField.inputValue(), KNOWS_LEARNED, "knows field starts with the learned item");
  const editedKnowsText = `${KNOWS_LEARNED}\n${KNOWS_ADDED}`;
  await knowsField.fill(editedKnowsText);
  const callsBeforeCorrection = provider.totalCalls();
  const knowsCorrection = await correctRecord(page, element, "npc-1");
  assert.equal(
    knowsCorrection.request?.expectedHeadRequestId,
    actRequestId,
    "knows correction expected head",
  );
  assert.deepEqual(
    knowsCorrection.request?.edits,
    [{ kind: "npc", id: "npc:1", changes: { knows: [KNOWS_LEARNED, KNOWS_ADDED] } }],
    "knows correction sends the edited list",
  );
  assert.equal(provider.totalCalls(), callsBeforeCorrection, "knows correction made no provider call");
  await waitForCampaignDetail(
    ctx,
    campaignId,
    (detail) =>
      detail.progress?.headTurnId === knowsCorrection.turnId &&
      detail.progress?.headRequestId === knowsCorrection.requestId &&
      detail.progress?.inflightJobId === null,
    "knows correction head",
  );
  await waitForCondition(
    async () => ((await npc1.locator('[data-testid="npc-knows"]').textContent()) ?? "").includes(KNOWS_ADDED),
    10_000,
    "People showed the corrected knows list",
  );
  assert.equal(
    ((await npc1.locator('[data-testid="npc-knows"]').textContent()) ?? "").trim(),
    `Knows: ${KNOWS_LEARNED}; ${KNOWS_ADDED}`,
    "People shows the corrected knows list",
  );
  const knowsTurnResponse = await ctx.api(
    `/api/tavola/campaigns/${encodeURIComponent(campaignId)}/turns/${encodeURIComponent(knowsCorrection.turnId)}`,
  );
  assert.equal(knowsTurnResponse.status, 200, "knows correction turn status");
  assert.deepEqual(
    knowsTurnResponse.json?.turn?.correction,
    { edits: [], summary: "GM records corrected" },
    "public correction view hides the knows field",
  );

  // Correct the promise due time through the no-model correction UI.
  await browserProof.openCampaignTab(page, "facts");
  const factCard = element.locator('[data-testid="fact-record"]').filter({ hasText: PROMISE_TEXT }).first();
  await factCard.waitFor({ state: "visible", timeout: 10_000 });
  const factId = await factCard.getAttribute("data-record-id");
  assert.ok(typeof factId === "string" && factId.startsWith("fact:"), "promise fact id is present");
  const factTestId = factId.replace(":", "-");
  await factCard.locator(`[data-testid="correction-details-${factTestId}"] summary`).click();
  const dueDayField = element.locator(`[data-testid="correction-field-${factTestId}-dueDay"]`);
  const duePartField = element.locator(`[data-testid="correction-field-${factTestId}-duePart"]`);
  await dueDayField.waitFor({ state: "visible", timeout: 10_000 });
  assert.equal(await dueDayField.inputValue(), "2", "due day field starts at the stored due day");
  assert.equal(await duePartField.inputValue(), "morning", "due part field starts at the stored due part");
  await dueDayField.fill("3");
  await duePartField.selectOption("night");
  const callsBeforeDueCorrection = provider.totalCalls();
  const dueCorrection = await correctRecord(page, element, factTestId);
  assert.equal(
    dueCorrection.request?.expectedHeadRequestId,
    knowsCorrection.requestId,
    "due correction expected head is the knows correction head",
  );
  assert.deepEqual(
    dueCorrection.request?.edits,
    [{ kind: "fact", id: factId, changes: { due: { day: 3, part: "night" } } }],
    "due correction sends the absolute day and part",
  );
  assert.equal(provider.totalCalls(), callsBeforeDueCorrection, "due correction made no provider call");
  const dueCorrectionDetail = await waitForCampaignDetail(
    ctx,
    campaignId,
    (detail) =>
      detail.progress?.headTurnId === dueCorrection.turnId &&
      detail.progress?.headRequestId === dueCorrection.requestId &&
      detail.progress?.inflightJobId === null,
    "due correction head",
  );
  assert.equal(dueCorrectionDetail.progress.nodeCount, 4, "corrections added the third and fourth nodes");
  const dueTurnResponse = await ctx.api(
    `/api/tavola/campaigns/${encodeURIComponent(campaignId)}/turns/${encodeURIComponent(dueCorrection.turnId)}`,
  );
  assert.equal(dueTurnResponse.status, 200, "due correction turn status");
  assert.deepEqual(
    dueTurnResponse.json?.turn?.correction,
    {
      edits: [
        {
          kind: "fact",
          id: factId,
          fields: ["due"],
          recordLabel: "Fact",
          values: [{ field: "due", label: "Due", text: "Day 3, night" }],
        },
      ],
    },
    "public correction view lists the due edit with its new value",
  );
  assert.deepEqual(
    dueCorrectionDetail.headTurn?.stateAfter?.facts?.find((fact) => fact.id === factId)?.due,
    { day: 3, part: "night" },
    "corrected due time is stored on the promise fact",
  );

  // Reload and confirm both corrected values persist in the views.
  await browserProof.reloadTavola(page);
  await browserProof.waitForTavolaScreen(page);
  await openActiveCampaign(page, CAMPAIGN_TITLE);
  await browserProof.openCampaignTab(page, "world");
  const correctedDueLine = `Due: ${PROMISE_TEXT} (day 3, night)`;
  assert.equal(
    await ui.textOf("due-line"),
    correctedDueLine,
    "World tab shows the corrected Due line after reload",
  );
  await browserProof.openCampaignTab(page, "people");
  assert.equal(
    await element.locator('[data-testid="gm-notes-toggle"]').getAttribute("aria-pressed"),
    "true",
    "GM notes stayed on after reload",
  );
  await waitForCondition(
    async () => {
      const knows = element.locator(
        '[data-testid="npc-record"][data-record-id="npc:1"] [data-testid="npc-knows"]',
      );
      if ((await knows.count()) === 0) return false;
      return ((await knows.first().textContent()) ?? "").includes(KNOWS_ADDED);
    },
    15_000,
    "People showed the corrected knows list after reload",
  );
  assert.equal(
    (
      (await element
        .locator('[data-testid="npc-record"][data-record-id="npc:1"] [data-testid="npc-knows"]')
        .textContent()) ?? ""
    ).trim(),
    `Knows: ${KNOWS_LEARNED}; ${KNOWS_ADDED}`,
    "People keeps the corrected knows list after reload",
  );

  return {
    summary:
      "A scripted Records reply set a promise due time and NPC knows entries. The World tab showed the Due line and People showed both knows lists with GM notes on. No-model corrections changed the due day and part and the npc:1 knows list with no provider call. After a reload, the World tab showed the corrected Due line and People showed the corrected knows list.",
    campaignId,
    campaignTitle: CAMPAIGN_TITLE,
    act: {
      turnId: actTurnId,
      requestId: actRequestId,
      dueLine,
      promiseFactId: factId,
      knowsNpc1: [KNOWS_LEARNED],
      knowsNpc5: ["Keeps the spare key at the tower foot."],
      providerCalls: actCalls.map((call) => ({
        callKind: call.callKind,
        scenario: call.scenario,
        outcome: call.outcome,
      })),
    },
    knowsCorrection: {
      turnId: knowsCorrection.turnId,
      requestId: knowsCorrection.requestId,
      knows: [KNOWS_LEARNED, KNOWS_ADDED],
      providerCalls: 0,
      publicViewHidesKnows: true,
    },
    dueCorrection: {
      turnId: dueCorrection.turnId,
      requestId: dueCorrection.requestId,
      due: { day: 3, part: "night" },
      providerCalls: 0,
      correctedDueLine,
    },
    reload: { dueLineShown: true, knowsShown: true, gmNotesKept: true },
    providerCalls: provider.summary(),
    screenshotChecks: ui.screenshotChecks,
    screenshots: ui.screenshots,
  };
}
