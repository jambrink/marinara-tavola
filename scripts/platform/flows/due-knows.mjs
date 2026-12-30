import assert from "node:assert/strict";
import * as browserProof from "../browser-proof.mjs";
import {
  SCRIPTED_DUE_KNOWS_SAY_TEXT,
  SCRIPTED_MODEL_ID,
  SCRIPTED_PROSE,
  SCRIPTED_RECORDS,
} from "../scripted-provider.mjs";
import { sayLineHiddenByProse } from "../../../src/client/pure.ts";
import {
  assertScriptedCallKinds,
  createUiHelpers,
  ensureBrowserPage,
  ensureEngineHome,
  ensureScriptedProviderAndConnection,
  findKeysDeep,
  openActiveCampaign,
  readCampaignPlans,
  readGmTurn,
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

  // Focused selections start on about:blank; load the Engine home first.
  await ensureEngineHome(page, ctx.engineBase);
  await browserProof.reloadTavola(page);
  await browserProof.waitForTavolaScreen(page);
  await browserProof.backToCampaigns(page);
  // No global-defaults reset: this flow picks its Narrator connection
  // explicitly in Setup, and the flows that exercise global defaults restore
  // their prior values in a finally block.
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

  // One Say act sets a promise fact due time and two NPC knows entries. Its
  // scripted prose also voices the Say words, so the rule hides the separate
  // Say line. Reusing this turn keeps the Engine within its 64-job limit with
  // no extra model calls.
  const actText = SCRIPTED_DUE_KNOWS_SAY_TEXT;
  const spokenFragment = "the promise, and ask what the tower keeper saw";
  assert.equal(sayLineHiddenByProse(actText, SCRIPTED_PROSE.dueKnows), true, "due-knows Say is covered");
  assert.equal(
    SCRIPTED_PROSE.dueKnows.toLowerCase().includes(actText.toLowerCase()),
    false,
    "due-knows prose does not contain the exact original Say string",
  );
  const callsBeforeAct = provider.totalCalls();
  const actUi = await browserProof.sendActViaUi(page, { kind: "say", text: actText });
  const actTurnId = actUi.body.turnId;
  const actRequestId = actUi.body.requestId;
  assert.equal(actUi.requestBody?.expectedHeadRequestId, openingRequestId, "due-knows act expected head");
  assert.deepEqual(actUi.requestBody?.action, { kind: "say", text: actText }, "due-knows act payload");
  await element
    .locator('[data-testid="story"]')
    .filter({ hasText: spokenFragment })
    .first()
    .waitFor({ state: "visible", timeout: 40_000 });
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
  const callsAfterAct = provider.totalCalls();
  assert.equal(callsAfterAct, callsBeforeAct + 3, "due-knows act made exactly its three calls");

  // Say hide storage and view invariants: exact action text and prose are kept,
  // no sayCovered key exists anywhere in Turn detail or normal or GM views.
  assert.deepEqual(
    actDetail.headTurn?.action,
    { kind: "say", text: actText },
    "stored due-knows action keeps exact Say text",
  );
  const actTurnResponse = await ctx.api(
    `/api/tavola/campaigns/${encodeURIComponent(campaignId)}/turns/${encodeURIComponent(actTurnId)}`,
  );
  assert.equal(actTurnResponse.status, 200, "due-knows turn GET status");
  const actView = actTurnResponse.json?.turn;
  assert.deepEqual(actView?.action, { kind: "say", text: actText }, "normal view keeps exact action");
  assert.equal(actView?.prose, SCRIPTED_PROSE.dueKnows, "normal view keeps exact prose");
  const actGm = await readGmTurn(ctx, campaignId, actTurnId, "due-knows act");
  assert.equal(actGm.gm.records?.status, "applied", "due-knows Records applied");
  assert.deepEqual(
    findKeysDeep({ headTurn: actDetail.headTurn, view: actView, gm: actGm }, ["sayCovered"]),
    [],
    "no sayCovered key in headTurn, normal view, or GM view",
  );

  const selectPathTurn = async (turnId, fragment) => {
    await browserProof.openCampaignTab(page, "history");
    await element.locator('[data-testid="history-screen"]').waitFor({ state: "visible", timeout: 15_000 });
    await element.locator('[data-testid="history-loading"]').waitFor({ state: "detached", timeout: 15_000 });
    const entry = element
      .locator('[data-testid="history-path"]')
      .locator(`[data-testid="history-entry-${turnId}"]`)
      .first();
    await entry.waitFor({ state: "visible", timeout: 15_000 });
    await entry.click();
    await waitForCondition(
      async () => (await entry.getAttribute("aria-pressed")) === "true",
      15_000,
      `History selected Turn ${turnId}`,
    );
    await element
      .locator('[data-testid="history-turn-story"]')
      .filter({ hasText: fragment })
      .first()
      .waitFor({ state: "visible", timeout: 15_000 });
    await element.locator('[data-testid="history-loading"]').waitFor({ state: "detached", timeout: 15_000 });
  };

  // Play with GM notes off: the quoted Say line is absent and exact words are
  // present only in the prose's own spelling, never as the original Say line.
  const assertPlayHidesSay = async (label) => {
    await element
      .locator('[data-testid="story"]')
      .filter({ hasText: spokenFragment })
      .first()
      .waitFor({ state: "visible", timeout: 15_000 });
    assert.equal(await element.locator('[data-testid="turn-say"]').count(), 0, `${label}: no turn-say`);
    assert.equal(await element.locator('[data-testid="turn-action"]').count(), 0, `${label}: no turn-action`);
    assert.equal(await element.locator('[data-testid="pending-check"]').count(), 0, `${label}: no check`);
    const playText = await element.locator('[data-testid="play-turn"]').innerText();
    assert.ok(playText.includes(spokenFragment), `${label}: Play shows the spoken words in prose`);
    assert.equal(playText.includes(actText), false, `${label}: exact Say text absent from Play`);
    assert.equal(playText.includes(`"${actText}"`), false, `${label}: quoted original Say absent from Play`);
  };
  await assertPlayHidesSay("Play with GM notes off");

  // History with GM notes off: no quoted Say line, no GM row, exact words stay
  // hidden in the selected turn body.
  await selectPathTurn(actTurnId, spokenFragment);
  assert.equal(
    await element.locator('[data-testid="history-turn-say"]').count(),
    0,
    "History GM notes off hides quoted Say line",
  );
  assert.equal(
    await element.locator('[data-testid="history-turn-action"]').count(),
    0,
    "History GM notes off hides Say action label",
  );
  assert.equal(
    await element.locator('[data-testid="history-gm-hidden-say"]').count(),
    0,
    "History GM notes off renders no hidden Say GM row",
  );
  assert.equal(
    await element.locator('[data-testid="history-turn-gm"]').count(),
    0,
    "History GM notes off renders no GM block",
  );
  const historyOffText = await element.locator('[data-testid="history-selected-turn"]').innerText();
  assert.ok(historyOffText.includes(spokenFragment), "History GM notes off keeps prose");
  assert.equal(historyOffText.includes(actText), false, "History GM notes off keeps exact words hidden");

  // History with GM notes on: the quoted Say line stays absent and the GM
  // block shows exact textContent with the exact original words.
  await browserProof.openCampaignTab(page, "people");
  const sayGmToggle = element.locator('[data-testid="gm-notes-toggle"]');
  await sayGmToggle.waitFor({ state: "visible", timeout: 15_000 });
  if ((await sayGmToggle.getAttribute("aria-pressed")) !== "true") {
    await sayGmToggle.click();
  }
  await waitForCondition(
    async () => (await sayGmToggle.getAttribute("aria-pressed")) === "true",
    10_000,
    "GM notes on for hidden Say disclosure",
  );
  await selectPathTurn(actTurnId, spokenFragment);
  await element
    .locator('[data-testid="history-gm-hidden-say"]')
    .waitFor({ state: "visible", timeout: 15_000 });
  assert.equal(
    await element.locator('[data-testid="history-turn-say"]').count(),
    0,
    "History GM notes on still hides quoted Say line",
  );
  assert.equal(
    await element.locator('[data-testid="history-turn-gm"] [data-testid="history-gm-hidden-say"]').count(),
    1,
    "history-gm-hidden-say sits inside history-turn-gm",
  );
  const hiddenSayRow = element.locator('[data-testid="history-gm-hidden-say"]');
  assert.equal(await hiddenSayRow.count(), 1, "exactly one history-gm-hidden-say row");
  assert.equal(
    await hiddenSayRow.textContent(),
    `Your words (hidden above the prose): ${actText}`,
    "history-gm-hidden-say exact textContent",
  );
  await ui.capture("platform-beta9-history-hidden-say.png", '[data-testid="history-gm-hidden-say"]', {
    block: "center",
    mustBeVisible: ['[data-testid="history-gm-hidden-say"]'],
  });

  // With GM notes still on, the opening Turn has no hidden Say GM row.
  await selectPathTurn(openingTurnId, "Fog rolls over the harbor");
  await element.locator('[data-testid="history-turn-gm"]').waitFor({ state: "visible", timeout: 15_000 });
  assert.equal(
    await element.locator('[data-testid="history-gm-hidden-say"]').count(),
    0,
    "opening Turn has no hidden Say GM row",
  );

  // Play with GM notes on: Play still omits turn-say above the covering prose.
  await browserProof.openCampaignTab(page, "play");
  await assertPlayHidesSay("Play with GM notes on");

  // Restore GM notes off and Play tab so the Due and knows checks below start
  // from the same state as before. Confirm head did not move and no model calls
  // ran during any of these display checks.
  await browserProof.openCampaignTab(page, "people");
  if ((await sayGmToggle.getAttribute("aria-pressed")) !== "false") {
    await sayGmToggle.click();
  }
  await waitForCondition(
    async () => (await sayGmToggle.getAttribute("aria-pressed")) === "false",
    10_000,
    "GM notes restored to off",
  );
  await browserProof.openCampaignTab(page, "play");
  await assertPlayHidesSay("Play after History return with GM notes off");
  await waitForCampaignDetail(
    ctx,
    campaignId,
    (detail) => detail.progress?.headTurnId === actTurnId && detail.progress?.inflightJobId === null,
    "head unchanged after History Say checks",
  );
  assert.equal(provider.totalCalls(), callsAfterAct, "Say hide display checks made no provider calls");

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
  await openActiveCampaign(page, campaignId);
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

  // Record high-level required assertion outcomes. Each ID corresponds to a
  // major proof area verified by the assertions above; reaching this point
  // means every node:assert check in that area passed.
  ctx.assertions?.record("beta9.say_hide_rule", "pass");
  ctx.assertions?.record("beta9.due_knows_records", "pass");
  ctx.assertions?.record("beta9.no_model_corrections", "pass");
  ctx.assertions?.record("beta9.reload_persistence", "pass");

  return {
    summary:
      "A scripted Records reply set a promise due time and NPC knows entries on a Say act whose prose covered the Say words. The quoted Say line hid through the rule in Play with GM notes off and on and in History with GM notes off and on. History GM notes off rendered no Say or disclosure row and kept this non-verbatim fixture's exact words out of view. History GM notes on showed history-gm-hidden-say with the exact Your words (hidden above the prose): text, and no sayCovered field or extra model calls were made. The World tab showed the Due line and People showed both knows lists with GM notes on. No-model corrections changed the due day and part and the npc:1 knows list with no provider call. After a reload, the World tab showed the corrected Due line and People showed the corrected knows list.",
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
    sayHide: {
      turnId: actTurnId,
      actionTextStoredUnchanged: true,
      sayCoveredFieldAbsent: true,
      recordsApplied: true,
      playQuotedSayAbsentWithGmOff: true,
      playQuotedSayAbsentWithGmOn: true,
      playQuotedSayAbsentWithGmOffAndOn: true,
      historyQuotedSayAbsentWithGmOffAndOn: true,
      gmOffExactWordsHidden: true,
      gmOnDisclosureExactTextContent: true,
      nonHiddenTurnHasNoGmRow: true,
      headUnchanged: true,
      providerCallsForTurn: actCalls.length,
      providerCallsAfterTurn: 0,
    },
    providerCalls: provider.summary(),
    screenshotChecks: ui.screenshotChecks,
    screenshots: ui.screenshots,
  };
}
