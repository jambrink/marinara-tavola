import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import * as browserProof from "../browser-proof.mjs";
import { SCRIPTED_MARKERS, SCRIPTED_MODEL_ID } from "../scripted-provider.mjs";
import {
  assertScriptedCallKinds,
  createUiHelpers,
  ensureBrowserPage,
  ensureEngineHome,
  ensureScriptedProviderAndConnection,
  readCampaignDetail,
  waitForCampaignDetail,
  waitForCondition,
} from "./shared.mjs";

// Fast-tier compact Setup/Story smoke. One real campaign created through the
// Setup UI with an explicitly picked connection, a real scripted opening, one
// Say and one Do act, one pending check resolved through the UI Roll button,
// one no-model correction, one History view, and one real backup export/import
// round trip through the UI. No artificial phase delays: every wait is
// event-driven or condition-driven. The full tier covers this behavior with
// the deeper setup, story, history, and backup flows; this smoke proves the
// same wiring stays alive on routine checkpoints in a few minutes.

const SMOKE_TITLE = "The Fast Smoke Harbor";
const SMOKE_PITCH =
  "A fogbound harbor wakes beneath a dark lantern tower. Follow the harbor warden before the tide floods the lower streets.";

export async function runFastSmokeStep(ctx) {
  const page = await ensureBrowserPage(ctx);
  const ui = createUiHelpers(ctx, page);
  const { element } = ui;
  const connection = await ensureScriptedProviderAndConnection(ctx);
  const provider = ctx.scriptedProvider;
  assert.ok(provider, "scripted provider is available for the fast_smoke step");

  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(String(error?.stack ?? error)));

  // Focused selections start on about:blank; load the Engine home first.
  await ensureEngineHome(page, ctx.engineBase);
  await browserProof.reloadTavola(page);
  await browserProof.waitForTavolaScreen(page);
  await browserProof.backToCampaigns(page);

  let campaignId = null;

  // --- Phase 1: Setup draft with an explicit connection ---
  await ctx.phase("setup-draft", "Create the Setup draft with an explicit Narrator connection", async () => {
    await browserProof.newCampaignViaUi(page);
    await browserProof.fillSetupFields(page, {
      title: SMOKE_TITLE,
      premise: "A fogbound harbor wakes beneath a dark lantern tower while the tide climbs the quay.",
      tone: "tense and hopeful",
      writingDirections: "Keep the pace quick and use the harbor details.",
      playerName: "Mara",
      playerDescription: "A ferry pilot with a brass harbor key and a steady hand.",
      contentBoundaries: "Stormbound harbor mystery.\n\nNo graphic injury.",
      storyPitch: SMOKE_PITCH,
    });
    const picked = await browserProof.selectConnectionViaUi(page, connection.displayName);
    assert.equal(picked.connectionText, SCRIPTED_MODEL_ID, "host picker shows the scripted model name");
    ctx.assertions?.record("fast_smoke.setup_draft", "pass");
  });

  // --- Phase 2: typed Start saves the draft and runs the real opening ---
  let openingTurnId = null;
  await ctx.phase("opening", "Start the campaign and commit the scripted opening Turn", async () => {
    const callsBeforeStart = provider.totalCalls();
    const started = await browserProof.startTypedCampaignViaUi(page);
    campaignId = started.createBody.campaign.id;
    openingTurnId = started.openingBody.turnId;
    assert.match(campaignId, /^tavola:campaign:/u, "smoke campaign id");
    assert.equal(started.createStatus, 201, "typed Start saved the draft");
    assert.equal(started.createBody.campaign.openingPlan, SMOKE_PITCH, "draft stores the typed pitch");
    assert.equal(
      started.createBody.campaign.narratorConnectionId,
      connection.id,
      "draft keeps the explicitly picked connection",
    );
    assert.equal(started.openingStatus, 202, "opening job started");
    const openingDetail = await waitForCampaignDetail(
      ctx,
      campaignId,
      (detail) => detail.progress?.headTurnId === openingTurnId && detail.progress?.inflightJobId === null,
      "smoke opening head",
      45_000,
    );
    assert.equal(openingDetail.headTurn?.kind, "opening", "opening head kind");
    await element.locator('[data-testid="play-turn"]').waitFor({ state: "visible", timeout: 40_000 });
    await waitForCondition(
      async () => {
        const paragraphs = await element.locator('[data-testid="story"] p').allTextContents();
        return paragraphs.some((text) => text.includes("Fog rolls over the harbor"));
      },
      15_000,
      "UI shows the scripted opening prose",
    );
    const startCalls = provider.callsSince(callsBeforeStart);
    assert.equal(
      startCalls.some((call) => call.callKind === "pitch"),
      false,
      "typed Start made no Pitch call",
    );
    assertScriptedCallKinds(
      startCalls.filter((call) => call.callKind !== "pitch"),
      ["plan", "narrator", "records"],
      "smoke opening",
    );
    ctx.assertions?.record("fast_smoke.opening", "pass");
  });

  // --- Phase 3: one Say act and one Do act through the composer ---
  await ctx.phase("say-do", "Commit one Say act and one Do act through the composer", async () => {
    const sayText = `Ask Nerissa what she saw at the tower. ${SCRIPTED_MARKERS.act1}`;
    const sayUi = await browserProof.sendActViaUi(page, { kind: "say", text: sayText });
    await browserProof.waitForPlayAction(page, sayText, 40_000);
    const sayDetail = await waitForCampaignDetail(
      ctx,
      campaignId,
      (detail) =>
        detail.progress?.headTurnId === sayUi.body.turnId && detail.progress?.inflightJobId === null,
      "smoke Say head",
      40_000,
    );
    assert.equal(sayDetail.headTurn?.kind, "act", "Say head kind");
    assert.deepEqual(sayDetail.headTurn?.action, { kind: "say", text: sayText }, "Say action stored");
    await waitForCondition(
      async () =>
        ((await element.locator('[data-testid="turn-say"]').textContent()) ?? "").trim() === `"${sayText}"`,
      10_000,
      "UI shows the quoted Say line",
    );

    const doText = `Check the lock chain with Sister Halden. ${SCRIPTED_MARKERS.act2}`;
    const doUi = await browserProof.sendActViaUi(page, { kind: "do", text: doText });
    await browserProof.waitForPlayAction(page, doText, 40_000);
    const doDetail = await waitForCampaignDetail(
      ctx,
      campaignId,
      (detail) => detail.progress?.headTurnId === doUi.body.turnId && detail.progress?.inflightJobId === null,
      "smoke Do head",
      40_000,
    );
    assert.equal(doDetail.headTurn?.kind, "act", "Do head kind");
    assert.deepEqual(doDetail.headTurn?.action, { kind: "do", text: doText }, "Do action stored");
    await waitForCondition(
      async () =>
        ((await element.locator('[data-testid="turn-action"]').textContent()) ?? "").trim() ===
        `You did ${doText}`,
      10_000,
      "UI shows the Do action line",
    );
    ctx.assertions?.record("fast_smoke.say_do", "pass");
  });

  // --- Phase 4: one pending check resolved through the UI Roll button ---
  await ctx.phase("pending-roll", "Resolve one pending check through the UI Roll button", async () => {
    const checkText = `Cross the flooded stair to the lantern tower. ${SCRIPTED_MARKERS.checkRoll}`;
    const checkUi = await browserProof.sendActViaUi(page, { kind: "do", text: checkText });
    const pendingPanel = element.locator('[data-testid="pending-check"]');
    await pendingPanel.waitFor({ state: "visible", timeout: 40_000 });
    const rollButton = element.locator('[data-testid="check-roll"]');
    await rollButton.waitFor({ state: "visible", timeout: 10_000 });
    assert.equal(await rollButton.isEnabled(), true, "Roll is enabled on the pending check");

    const callsBeforeRoll = provider.totalCalls();
    const rollResponsePromise = page.waitForResponse(
      (candidate) =>
        candidate.request().method() === "POST" &&
        /^\/api\/tavola\/campaigns\/[^/]+\/roll$/u.test(new URL(candidate.url()).pathname),
      { timeout: 30_000 },
    );
    await rollButton.click();
    const rollResponse = await rollResponsePromise;
    const rollBody = await rollResponse.json();
    assert.equal(rollResponse.status(), 202, `UI Roll start status: ${rollResponse.status()}`);
    await element.locator('[data-testid="roll-result"]').waitFor({ state: "visible", timeout: 40_000 });
    const rollDetail = await waitForCampaignDetail(
      ctx,
      campaignId,
      (detail) => detail.progress?.headTurnId === rollBody.turnId && detail.progress?.inflightJobId === null,
      "smoke Roll head",
      40_000,
    );
    assert.equal(rollDetail.headTurn?.kind, "roll", "Roll head kind");
    assert.equal(rollDetail.headTurn?.parentId, checkUi.body.turnId, "Roll parent is the check act");
    assert.ok(rollDetail.headTurn?.roll?.total > 0, "Roll turn stores a dice total");
    assert.equal(
      await element.locator('[data-testid="pending-check"]').count(),
      0,
      "pending check panel is gone after Roll",
    );
    const rollCalls = provider.callsSince(callsBeforeRoll);
    assertScriptedCallKinds(rollCalls, ["narrator", "records"], "smoke Roll");
    // One canonical screenshot for the fast evidence set.
    await page.evaluate(
      () =>
        new Promise((resolve) => {
          requestAnimationFrame(() => requestAnimationFrame(resolve));
        }),
    );
    await page.screenshot({ path: path.join(ctx.evidenceDir, "fast-smoke-roll-result.png") });
    ctx.assertions?.record("fast_smoke.pending_roll", "pass");
  });

  // --- Phase 5: one no-model correction through the People records ---
  await ctx.phase("correction", "Commit one no-model correction through the People records", async () => {
    await browserProof.openCampaignTab(page, "people");
    const details = element.locator('[data-testid="correction-details-npc-1"]');
    await details.locator("summary").click();
    const summaryField = element.locator('[data-testid="correction-field-npc-1-summary"]');
    await summaryField.waitFor({ state: "visible", timeout: 10_000 });
    const editedSummary = "Keeps the harbor log and now trusts the player with the tide tables.";
    await summaryField.fill(editedSummary);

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
    assert.equal(
      correctionResponse.status(),
      200,
      `UI correction status: ${correctionResponse.status()} ${JSON.stringify(correctionBody)}`,
    );
    assert.equal(correctionBody?.status, "committed", "UI correction committed");
    assert.equal(provider.totalCalls(), callsBeforeCorrection, "correction made no provider call");
    await waitForCampaignDetail(
      ctx,
      campaignId,
      (detail) =>
        detail.progress?.headTurnId === correctionBody.turnId && detail.progress?.inflightJobId === null,
      "smoke correction head",
      25_000,
    );
    await browserProof.openCampaignTab(page, "play");
    ctx.assertions?.record("fast_smoke.correction", "pass");
  });

  // --- Phase 6: one History view over the played Turns ---
  await ctx.phase("history-view", "Open the History view over the played Turns", async () => {
    const callsBeforeHistory = provider.totalCalls();
    await browserProof.openCampaignTab(page, "history");
    await element.locator('[data-testid="history-screen"]').waitFor({ state: "visible", timeout: 15_000 });
    await element.locator('[data-testid="history-loading"]').waitFor({ state: "detached", timeout: 15_000 });
    const turnRows = await element.locator('[data-testid^="history-entry-"]').count();
    assert.ok(turnRows >= 5, `History lists the played Turns (saw ${turnRows} rows)`);
    assert.equal(provider.totalCalls(), callsBeforeHistory, "History view made no provider call");
    await browserProof.openCampaignTab(page, "play");
    ctx.assertions?.record("fast_smoke.history_view", "pass");
  });

  // --- Phase 7: one real backup export/import round trip through the UI ---
  await ctx.phase("backup-round-trip", "Export a backup and import it back through the UI", async () => {
    await browserProof.openCampaignTab(page, "settings");
    await element.locator('[data-testid="settings-screen"]').waitFor({ state: "visible", timeout: 15_000 });
    const backupDir = path.join(ctx.workDir, "downloads");
    await mkdir(backupDir, { recursive: true });
    const downloadPromise = page.waitForEvent("download", { timeout: 30_000 });
    await element.locator('[data-testid="export-backup"]').click();
    const download = await downloadPromise;
    const backupPath = path.join(backupDir, download.suggestedFilename());
    await download.saveAs(backupPath);
    await element.locator('[data-testid="export-done"]').waitFor({ state: "visible", timeout: 15_000 });

    await browserProof.backToCampaigns(page);
    await browserProof.waitForList(page);
    const listBefore = await ctx.api("/api/tavola/campaigns");
    assert.equal(listBefore.status, 200, "campaign list before import");
    const countBefore = listBefore.json?.campaigns?.length ?? 0;

    await element.locator('[data-testid="import-campaign"]').click();
    await element.locator('[data-testid="import-form"]').waitFor({ state: "visible", timeout: 10_000 });
    await element.locator('[data-testid="import-file"]').setInputFiles(backupPath);
    const importResponsePromise = page.waitForResponse(
      (candidate) =>
        candidate.request().method() === "POST" &&
        new URL(candidate.url()).pathname === "/api/tavola/campaigns/import",
      { timeout: 30_000 },
    );
    await element.locator('[data-testid="import-submit"]').click();
    const importResponse = await importResponsePromise;
    const importBody = await importResponse.json();
    assert.equal(
      importResponse.status(),
      201,
      `backup import status: ${importResponse.status()} ${JSON.stringify(importBody)}`,
    );
    const importedId = importBody?.campaign?.id;
    assert.ok(typeof importedId === "string" && importedId !== campaignId, "import remaps the campaign id");
    await element.locator('[data-testid="import-success"]').waitFor({ state: "visible", timeout: 20_000 });
    await browserProof.waitForList(page);
    const listAfter = await ctx.api("/api/tavola/campaigns");
    assert.equal(listAfter.status, 200, "campaign list after import");
    assert.equal(
      listAfter.json?.campaigns?.length ?? 0,
      countBefore + 1,
      "import added exactly one campaign",
    );
    const importedDetail = await readCampaignDetail(ctx, importedId);
    assert.equal(importedDetail.campaign?.title, SMOKE_TITLE, "imported campaign keeps the title");
    assert.ok((importedDetail.progress?.nodeCount ?? 0) >= 5, "imported campaign keeps the played Turns");
    ctx.assertions?.record("fast_smoke.backup_round_trip", "pass");
  });

  assert.deepEqual(pageErrors, [], `no uncaught page errors during fast_smoke: ${pageErrors.join(" | ")}`);

  return {
    summary:
      "One real campaign created through Setup with an explicit connection ran a scripted opening, one Say and one Do act, one pending check resolved through the UI Roll, one no-model correction, one History view, and one real backup export/import round trip, with no artificial phase delays.",
    campaignId,
    openingTurnId,
  };
}
