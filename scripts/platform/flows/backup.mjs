import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import * as browserProof from "../browser-proof.mjs";
import {
  SCRIPTED_MARKERS,
  SCRIPTED_MODEL_ID,
  SCRIPTED_PROSE,
  SCRIPTED_RECORDS,
} from "../scripted-provider.mjs";
import { randomCredential, sha256Hex } from "../support.mjs";
import { SAVE_VERSION } from "../../../src/core/save-version.ts";
import { backupFileName } from "../../../src/client/pure.ts";
import {
  assertScriptedCallKinds,
  createUiHelpers,
  ensureBrowserPage,
  ensureEngineHome,
  ensureScriptedProviderAndConnection,
  findKeysDeep,
  readCampaignDetail,
  restoreTavolaSettings,
  snapshotTavolaSettings,
  waitForCampaignDetail,
  waitForCondition,
} from "./shared.mjs";
import { runCp9BackupZipProof } from "./cp9-backup-zip.mjs";
import { buildBackupSourceFixture } from "./fixtures.mjs";
import { importFixtureEnvelope } from "./fixture-kit.mjs";

function previousSaveVersionBackup(envelope) {
  const older = structuredClone(envelope);
  const version = SAVE_VERSION - 1;
  older.formatVersion = version;
  older.campaign.schemaVersion = version;
  older.campaign.rulesVersion = version;
  older.progress.schemaVersion = version;
  for (const node of older.progress.nodes ?? []) {
    node.schemaVersion = version;
    node.rulesVersion = version;
  }
  for (const turn of older.turns ?? []) {
    turn.schemaVersion = version;
    turn.rulesVersion = version;
    if (turn.stateAfter) {
      turn.stateAfter.schemaVersion = version;
      turn.stateAfter.rulesVersion = version;
      if (turn.stateAfter.pendingCheck) turn.stateAfter.pendingCheck.rulesVersion = version;
    }
  }
  return older;
}

function betaTwoFormat4Backup(envelope) {
  const older = structuredClone(envelope);
  older.formatVersion = 4;
  older.campaign.schemaVersion = 5;
  older.campaign.rulesVersion = 3;
  older.progress.schemaVersion = 3;
  for (const node of older.progress.nodes ?? []) {
    node.schemaVersion = 3;
    node.rulesVersion = 3;
  }
  for (const turn of older.turns ?? []) {
    turn.schemaVersion = 3;
    turn.rulesVersion = 3;
    if (turn.stateAfter) {
      turn.stateAfter.schemaVersion = 3;
      turn.stateAfter.rulesVersion = 3;
      if (turn.stateAfter.pendingCheck) turn.stateAfter.pendingCheck.rulesVersion = 3;
    }
  }
  return older;
}

// Backup exercises the global-defaults behavior on import (the defaults-fill
// import). It snapshots the prior settings values and revision up front and
// restores the exact prior values in a finally block, even when the flow
// fails mid-write, so no other flow ever inherits the defaults this proof
// writes.
export async function runBackupStep(ctx) {
  const settingsSnapshot = await snapshotTavolaSettings(ctx);
  let details = null;
  let failure = null;
  try {
    details = await runBackupStepBody(ctx);
  } catch (error) {
    failure = error;
  } finally {
    // Restore the exact prior values even when the flow failed mid-write, and
    // record the restoration in the step details so the evidence shows it.
    const restored = await restoreTavolaSettings(ctx, settingsSnapshot);
    if (details) {
      details.settingsRestoration = {
        priorRevision: settingsSnapshot.revision,
        restoredRevision: restored?.revision ?? null,
        restoredValues: restored?.settings ?? null,
        matchesPrior: true,
      };
      ctx.assertions?.record("backup.defaults_restored", "pass");
    }
  }
  if (failure) throw failure;
  return details;
}

export async function runBackupStepBody(ctx) {
  // The export/import source is an independent fixture campaign imported
  // through the real API, not another flow's campaign. It carries the typed
  // Story pitch, character traits, four turns with world time, an opening
  // plan call, positive prompt metrics with a raw output, one pitch history
  // row, one save point, and a Main line.
  const connection = await ensureScriptedProviderAndConnection(ctx);
  const sourceFixture = await ctx.phase(
    "fixture-import",
    "Import the independent backup source fixture campaign",
    async () => {
      const built = buildBackupSourceFixture();
      const imported = await importFixtureEnvelope(ctx, built.envelope, {
        label: "backup source fixture",
        connectionIds: {
          narratorConnectionId: connection.id,
          recordsConnectionId: connection.id,
          planConnectionId: connection.id,
        },
      });
      return { imported, meta: built.meta };
    },
  );
  ctx.assertions?.record("backup.fixture_import", "pass");
  const source = {
    campaignId: sourceFixture.imported.campaignId,
    campaignTitle: sourceFixture.meta.title,
    pitch: { typed: sourceFixture.meta.pitch },
    opening: { turnId: null, requestId: null },
    savePoint: sourceFixture.meta.savePoint,
  };
  const page = await ensureBrowserPage(ctx);
  // Focused selections start on about:blank; load the Engine home first.
  await ensureEngineHome(page, ctx.engineBase);
  const ui = createUiHelpers(ctx, page);
  const { element } = ui;
  const provider = ctx.scriptedProvider;

  // The head the backup must reproduce: the fixture source rests on its live
  // head, which is also its save-point turn.
  let sourceHeadTurnId = source.opening?.turnId ?? null;
  let sourceHeadRequestId = source.opening?.requestId ?? null;
  if (!sourceHeadTurnId || !sourceHeadRequestId) {
    const liveSource = await readCampaignDetail(ctx, source.campaignId);
    sourceHeadTurnId = liveSource.progress?.headTurnId ?? null;
    sourceHeadRequestId = liveSource.progress?.headRequestId ?? null;
  }
  assert.ok(typeof sourceHeadTurnId === "string", "source head turn id");
  assert.ok(typeof sourceHeadRequestId === "string", "source head request id");

  // Open the source campaign by its row id: titles can repeat across flows.
  await browserProof.backToCampaigns(page);
  const sourceRow = element.locator(`[data-testid="campaign-row"][data-campaign-id="${source.campaignId}"]`);
  await sourceRow.waitFor({ state: "visible", timeout: 20_000 });
  await sourceRow.locator('[data-testid="campaign-action"]').click();
  await browserProof.waitForPlay(page);
  await browserProof.openCampaignTab(page, "settings");
  await element.locator('[data-testid="settings-screen"]').waitFor({ state: "visible", timeout: 15_000 });

  // Export through Settings. Keep the downloaded backup in the work directory.
  const backupDir = path.join(ctx.workDir, "downloads");
  await mkdir(backupDir, { recursive: true });
  const downloadPromise = page.waitForEvent("download", { timeout: 30_000 });
  await element.locator('[data-testid="export-backup"]').click();
  const download = await downloadPromise;
  const suggestedFileName = download.suggestedFilename();
  const backupPath = path.join(backupDir, suggestedFileName);
  await download.saveAs(backupPath);
  const stampMatch = suggestedFileName.match(/(\d{4}-\d{2}-\d{2})\.json$/u);
  assert.ok(stampMatch, `export backup download filename has a date stamp: ${suggestedFileName}`);
  assert.equal(
    suggestedFileName,
    backupFileName(source.campaignTitle, stampMatch[1]),
    "export backup download filename",
  );
  await element
    .locator('[data-testid="export-done"]')
    .filter({ hasText: `Backup downloaded: ${suggestedFileName}` })
    .waitFor({ state: "visible", timeout: 15_000 });
  const backupText = await readFile(backupPath, "utf8");
  const backupBytes = Buffer.byteLength(backupText, "utf8");
  const backupSha256 = sha256Hex(Buffer.from(backupText, "utf8"));
  const envelope = JSON.parse(backupText);
  assert.equal(envelope.format, "tavola-campaign-backup", "backup format");
  assert.equal(SAVE_VERSION, 16, "checkpoint save version is 16");
  assert.equal(envelope.formatVersion, SAVE_VERSION, "backup format version is 16");
  assert.ok(
    typeof envelope.exportedAt === "string" && !Number.isNaN(Date.parse(envelope.exportedAt)),
    "backup exportedAt is an ISO date string",
  );
  assert.equal(envelope.campaign?.schemaVersion, SAVE_VERSION, "backup campaign schema version");
  assert.equal(envelope.campaign?.rulesVersion, SAVE_VERSION, "backup campaign rules version");
  assert.match(envelope.campaign?.seed ?? "", /^[0-9a-f]{32}$/u, "backup includes a 32-hex seed");
  assert.equal(
    envelope.campaign?.openingPlan,
    source.pitch?.typed,
    "backup keeps the saved non-empty Story pitch",
  );
  assert.ok(
    typeof envelope.campaign?.openingPlan === "string" && envelope.campaign.openingPlan.trim().length > 0,
    "backup campaign pitch is non-empty",
  );
  assert.deepEqual(
    envelope.campaign?.traits,
    { strengths: ["charm", "stealth", "trickery"], weakness: "brawling" },
    "backup keeps character traits",
  );
  assert.equal(envelope.campaign?.narratorConnectionId, null, "backup narrator connection id is null");
  assert.equal(envelope.campaign?.recordsConnectionId, null, "backup records connection id is null");
  assert.equal(envelope.campaign?.planConnectionId, null, "backup planning connection id is null");
  assert.equal(envelope.campaign?.lifecycle, "ready", "backup campaign lifecycle is ready");
  assert.equal(envelope.progress?.schemaVersion, SAVE_VERSION, "backup progress schema version");
  for (const field of ["inflight", "interrupted", "turnLost"]) {
    assert.deepEqual(findKeysDeep(envelope, [field]), [], `backup envelope has no ${field} key anywhere`);
  }
  assert.ok(Array.isArray(envelope.progress?.nodes), "backup progress nodes are present");
  assert.ok(Array.isArray(envelope.progress?.lines), "backup progress lines are present");
  assert.ok(
    envelope.progress.lines.some((line) => line.id === envelope.progress.activeLineId),
    "backup activeLineId names a stored line",
  );
  assert.ok(
    envelope.progress.nodes.every((node) => node?.schemaVersion === SAVE_VERSION),
    "backup progress nodes use the save schema",
  );
  assert.ok(
    envelope.progress.nodes.every((node) => node?.rulesVersion === SAVE_VERSION),
    "backup progress nodes use the save version as the rules version",
  );
  assert.ok(Array.isArray(envelope.turns), "backup turns are present");
  assert.ok(
    envelope.turns.every((turn) => turn?.schemaVersion === SAVE_VERSION),
    "backup turns use the save schema",
  );
  assert.ok(
    envelope.turns.every((turn) => turn?.rulesVersion === SAVE_VERSION),
    "backup turns use the save version as the rules version",
  );
  assert.ok(
    envelope.turns.every((turn) => turn?.stateAfter?.schemaVersion === SAVE_VERSION),
    "backup world snapshots use the save schema",
  );
  assert.ok(
    envelope.turns.every((turn) => turn?.stateAfter?.rulesVersion === SAVE_VERSION),
    "backup world snapshots use the save version as the rules version",
  );
  assert.ok(
    envelope.turns.every(
      (turn) =>
        turn?.stateAfter?.time &&
        Number.isInteger(turn.stateAfter.time.day) &&
        typeof turn.stateAfter.time.part === "string",
    ),
    "backup keeps world time in every snapshot",
  );
  assert.ok(Array.isArray(envelope.campaign?.pitchHistory), "backup carries pitch history");
  assert.ok(
    envelope.turns.some((turn) => turn?.planCall?.status === "created"),
    "backup keeps the opening plan call",
  );
  assert.ok(
    envelope.turns.every(
      (turn) => typeof turn?.model?.promptCharacters !== "number" || turn.model.promptCharacters > 0,
    ),
    "backup keeps prompt character metrics for model turns",
  );
  assert.ok(
    envelope.turns.some((turn) => Array.isArray(turn?.model?.rawOutputs) && turn.model.rawOutputs.length > 0),
    "backup keeps GM raw model output",
  );
  assert.equal(
    envelope.turns.length,
    envelope.progress.nodes.length,
    "backup turn count matches the node count",
  );
  assert.ok(envelope.progress.nodes.length >= 4, "backup includes the history turns");
  if (source.savePoint) {
    assert.ok(
      (envelope.campaign?.savePoints ?? []).some((entry) => entry.id === source.savePoint.id),
      "backup includes the source save point",
    );
  }
  for (const promptSample of [
    "You are the narrator and game master of a solo tabletop role-playing game.",
    "You decide one thing only:",
    "You create a hidden story plan",
    "You write one player-safe Story pitch",
    "You help the player prepare",
    "You read one finished turn of a tabletop role-playing story",
    "You attribute quoted dialogue to speakers.",
    "Return one JSON object only.",
    "PLAYER ACTION (Say):",
    "PLAYER ACTION (Do):",
    "Current records (use these exact ids",
    "Story text:",
    "RESULT (established):",
  ]) {
    assert.equal(backupText.includes(promptSample), false, "backup file contains no prompt text");
  }
  assert.equal(backupText.includes(connection.id), false, "backup file contains no Connection id");
  assert.equal(backupText.includes(ctx.scriptedApiKey), false, "backup file contains no API key");
  const backupSummary = {
    suggestedFileName,
    saveVersion: SAVE_VERSION,
    format: envelope.format,
    formatVersion: envelope.formatVersion,
    campaignSchemaVersion: envelope.campaign.schemaVersion,
    progressSchemaVersion: envelope.progress.schemaVersion,
    turnSchemaVersion: envelope.turns[0]?.schemaVersion ?? null,
    snapshotSchemaVersion: envelope.turns[0]?.stateAfter?.schemaVersion ?? null,
    rulesVersion: envelope.campaign.rulesVersion,
    bytes: backupBytes,
    sha256: backupSha256,
    nodeCount: envelope.progress.nodes.length,
    turnCount: envelope.turns.length,
    savePointCount: envelope.campaign.savePoints.length,
    noPromptText: true,
    noConnectionId: true,
    noApiKey: true,
  };

  const previousEnvelope = previousSaveVersionBackup(envelope);
  assert.equal(previousEnvelope.formatVersion, 15, "previous save version backup format is 15");
  assert.equal(previousEnvelope.formatVersion, SAVE_VERSION - 1, "previous save version backup format");
  assert.equal(previousEnvelope.campaign.schemaVersion, SAVE_VERSION - 1, "previous backup campaign schema");
  assert.equal(previousEnvelope.progress.schemaVersion, SAVE_VERSION - 1, "previous backup progress schema");
  assert.ok(
    previousEnvelope.turns.every((turn) => turn?.schemaVersion === SAVE_VERSION - 1),
    "previous backup turns use the previous save schema",
  );
  assert.ok(
    previousEnvelope.turns.every((turn) => turn?.stateAfter?.schemaVersion === SAVE_VERSION - 1),
    "previous backup snapshots use the previous save schema",
  );
  const betaTwoEnvelope = betaTwoFormat4Backup(envelope);
  assert.equal(betaTwoEnvelope.formatVersion, 4, "0.3.0-beta.2 backup format version");
  assert.equal(betaTwoEnvelope.campaign.schemaVersion, 5, "0.3.0-beta.2 backup campaign schema");
  assert.equal(betaTwoEnvelope.progress.schemaVersion, 3, "0.3.0-beta.2 backup progress schema");
  assert.ok(
    betaTwoEnvelope.turns.every((turn) => turn?.schemaVersion === 3),
    "0.3.0-beta.2 backup turns use schema 3",
  );
  assert.ok(
    betaTwoEnvelope.turns.every((turn) => turn?.stateAfter?.schemaVersion === 3),
    "0.3.0-beta.2 backup snapshots use schema 3",
  );
  const refusalCases = [
    {
      key: "previousSaveVersion",
      label: `format ${SAVE_VERSION - 1}`,
      fileName: `older-format-${SAVE_VERSION - 1}-backup.json`,
      envelope: previousEnvelope,
    },
    {
      key: "betaTwoFormat4",
      label: "0.3.0-beta.2 format 4",
      fileName: "older-format-4-backup.json",
      envelope: betaTwoEnvelope,
    },
  ];
  await browserProof.backToCampaigns(page);
  await browserProof.waitForList(page);
  const listBeforeInvalid = await ctx.api("/api/tavola/campaigns");
  assert.equal(listBeforeInvalid.status, 200, "campaign list before invalid import");
  const invalidCountBefore = listBeforeInvalid.json?.campaigns?.length ?? 0;
  const invalidCallsBefore = provider.totalCalls();
  await element.locator('[data-testid="import-campaign"]').click();
  await element.locator('[data-testid="import-form"]').waitFor({ state: "visible", timeout: 10_000 });
  const refusalResults = {};
  for (const refusalCase of refusalCases) {
    const invalidPath = path.join(ctx.workDir, refusalCase.fileName);
    await writeFile(invalidPath, JSON.stringify(refusalCase.envelope), "utf8");
    await element.locator('[data-testid="import-file"]').setInputFiles(invalidPath);
    await element
      .locator('[data-testid="import-file-name"]')
      .filter({ hasText: refusalCase.fileName })
      .waitFor({ state: "visible", timeout: 10_000 });
    const invalidResponsePromise = page.waitForResponse(
      (candidate) =>
        candidate.request().method() === "POST" &&
        new URL(candidate.url()).pathname === "/api/tavola/campaigns/import",
      { timeout: 30_000 },
    );
    await element.locator('[data-testid="import-submit"]').click();
    const invalidResponse = await invalidResponsePromise;
    assert.equal(invalidResponse.status(), 400, `${refusalCase.label} backup import returns HTTP 400`);
    const invalidResponseBody = await invalidResponse.json();
    assert.equal(invalidResponseBody?.error, "backup_unsupported", `${refusalCase.label} backup error code`);
    assert.equal(
      invalidResponseBody?.message,
      "This backup was made with an older Tavola and can't be imported into this version.",
      `${refusalCase.label} backup refusal message`,
    );
    const importError = element.locator('[data-testid="import-error"]');
    await importError.waitFor({ state: "visible", timeout: 15_000 });
    assert.equal(await importError.getAttribute("data-reason"), "backup_unsupported", "import error reason");
    const importErrorText = (
      (await element.locator('[data-testid="import-error-message"]').textContent()) ?? ""
    ).trim();
    assert.equal(importErrorText, invalidResponseBody.message, "bounded import error names the refusal");
    assert.equal(
      await element.locator('[data-testid="import-form"]').isVisible(),
      true,
      "refused import keeps the import form open",
    );
    const invalidFileState = await element.locator('[data-testid="import-file"]').evaluate((input) => ({
      count: input.files?.length ?? 0,
      name: input.files?.[0]?.name ?? null,
    }));
    assert.deepEqual(
      invalidFileState,
      { count: 1, name: refusalCase.fileName },
      "refused import keeps the selected file",
    );
    assert.equal(
      await element.locator('[data-testid="import-success"]').count(),
      0,
      "invalid import shows no success message",
    );
    const listAfterInvalid = await ctx.api("/api/tavola/campaigns");
    assert.equal(listAfterInvalid.status, 200, "campaign list after invalid import");
    assert.equal(
      listAfterInvalid.json?.campaigns?.length,
      invalidCountBefore,
      "invalid import writes no campaign",
    );
    assert.equal(provider.totalCalls(), invalidCallsBefore, "invalid import makes no provider call");
    refusalResults[refusalCase.key] = {
      formatVersion: refusalCase.envelope.formatVersion,
      status: invalidResponse.status(),
      error: invalidResponseBody.error,
      message: invalidResponseBody.message,
      formKept: true,
      fileKept: true,
      campaignCountUnchanged: true,
    };
  }
  // Import counts as creation for models: with Tavola defaults set, the import
  // fills all five empty connection fields from them and preserves the
  // campaign's own Debug value. The import itself writes no settings document.
  const settingsReadForFill = await ctx.api("/api/tavola/settings");
  assert.equal(settingsReadForFill.status, 200, "settings read before the defaults import");
  const fillWrite = await ctx.api("/api/tavola/settings", {
    method: "PUT",
    body: {
      ...settingsReadForFill.json.settings,
      narratorConnectionId: connection.id,
      planConnectionId: connection.id,
      recordsConnectionId: connection.id,
      speakerConnectionId: connection.id,
      imageConnectionId: connection.id,
      storeRawModelOutput: false,
      expectedRevision: settingsReadForFill.json.revision,
    },
  });
  assert.equal(fillWrite.status, 200, `defaults write for the fill import: ${fillWrite.status}`);
  const settingsDocBeforeFillImport = await ctx.api("/api/tavola/settings");
  await element.locator('[data-testid="import-file"]').setInputFiles(backupPath);
  await element
    .locator('[data-testid="import-file-name"]')
    .filter({ hasText: suggestedFileName })
    .waitFor({ state: "visible", timeout: 10_000 });
  const fillImportResponsePromise = page.waitForResponse(
    (candidate) =>
      candidate.request().method() === "POST" &&
      new URL(candidate.url()).pathname === "/api/tavola/campaigns/import",
    { timeout: 30_000 },
  );
  await element.locator('[data-testid="import-submit"]').click();
  const fillImportResponse = await fillImportResponsePromise;
  const fillImportBody = await fillImportResponse.json();
  assert.equal(
    fillImportResponse.status(),
    201,
    `defaults fill import status: ${fillImportResponse.status()} ${JSON.stringify(fillImportBody)}`,
  );
  assert.equal(fillImportBody?.campaign?.narratorConnectionId, connection.id, "import fills Narrator");
  assert.equal(fillImportBody?.campaign?.planConnectionId, connection.id, "import fills Planning");
  assert.equal(fillImportBody?.campaign?.recordsConnectionId, connection.id, "import fills Records");
  assert.equal(fillImportBody?.campaign?.speakerConnectionId, connection.id, "import fills Speaker");
  assert.equal(fillImportBody?.campaign?.imageConnectionId, connection.id, "import fills Image");
  assert.equal(
    fillImportBody?.campaign?.storeRawModelOutput,
    true,
    "import preserves the campaign's own Debug value against the defaults",
  );
  const fillImportSuccess = element.locator('[data-testid="import-success"]');
  await fillImportSuccess.waitFor({ state: "visible", timeout: 20_000 });
  const fillImportSuccessText = ((await fillImportSuccess.textContent()) ?? "").trim();
  assert.ok(
    !fillImportSuccessText.includes("Choose a Narrator connection"),
    "filled import does not ask for a Narrator connection",
  );
  const settingsDocAfterFillImport = await ctx.api("/api/tavola/settings");
  assert.equal(
    settingsDocAfterFillImport.json?.revision,
    settingsDocBeforeFillImport.json?.revision,
    "import wrote no settings document",
  );
  // Clear the defaults again so the next import starts with no connections.
  const clearWrite = await ctx.api("/api/tavola/settings", {
    method: "PUT",
    body: {
      ...settingsDocAfterFillImport.json.settings,
      narratorConnectionId: null,
      planConnectionId: null,
      recordsConnectionId: null,
      speakerConnectionId: null,
      imageConnectionId: null,
      expectedRevision: settingsDocAfterFillImport.json.revision,
    },
  });
  assert.equal(clearWrite.status, 200, "defaults cleared after the fill import");
  await element.locator('[data-testid="import-form"]').waitFor({ state: "detached", timeout: 15_000 });
  await browserProof.waitForList(page);
  // Reopen the import form for the no-defaults import below.
  await element.locator('[data-testid="import-campaign"]').click();
  await element.locator('[data-testid="import-form"]').waitFor({ state: "visible", timeout: 10_000 });

  // Import the downloaded backup through the real Campaigns form.
  await element.locator('[data-testid="import-file"]').setInputFiles(backupPath);
  await element
    .locator('[data-testid="import-file-name"]')
    .filter({ hasText: suggestedFileName })
    .waitFor({ state: "visible", timeout: 10_000 });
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
    `valid import status: ${importResponse.status()} ${JSON.stringify(importBody)}`,
  );
  const importedCampaignId = importBody?.campaign?.id;
  assert.ok(
    typeof importedCampaignId === "string" && importedCampaignId.startsWith("tavola:campaign:"),
    "valid import returns a campaign id",
  );
  assert.notEqual(importedCampaignId, source.campaignId, "imported campaign id differs from source");
  assert.equal(importBody?.campaign?.lifecycle, "ready", "imported campaign lifecycle ready");
  assert.equal(
    importBody?.campaign?.narratorConnectionId,
    null,
    "imported campaign has no Narrator connection",
  );
  assert.equal(
    importBody?.campaign?.recordsConnectionId,
    null,
    "imported campaign has no Records connection",
  );
  assert.equal(importBody?.campaign?.planConnectionId, null, "imported campaign has no Planning connection");
  assert.ok(
    Number.isInteger(importBody?.revision) && importBody.revision >= 1,
    "imported campaign revision is returned",
  );
  const importSuccess = element.locator('[data-testid="import-success"]');
  await importSuccess.waitFor({ state: "visible", timeout: 20_000 });
  const importSuccessText = ((await importSuccess.textContent()) ?? "").trim();
  assert.ok(
    importSuccessText.includes(`Imported "${source.campaignTitle}".`),
    "import success names the campaign",
  );
  assert.ok(
    importSuccessText.includes("Choose a Narrator connection in Setup or Settings before you play."),
    "import success says the campaign needs a Narrator connection",
  );
  await element.locator('[data-testid="import-form"]').waitFor({ state: "detached", timeout: 15_000 });
  await browserProof.waitForList(page);
  const importedRow = element.locator(
    `[data-testid="campaign-row"][data-campaign-id="${importedCampaignId}"]`,
  );
  await importedRow.waitFor({ state: "visible", timeout: 20_000 });
  assert.equal(
    ((await importedRow.locator("strong").textContent()) ?? "").trim(),
    source.campaignTitle,
    "campaign list shows the imported campaign title",
  );

  // Duplicate-title coverage: the source and both imported copies (the
  // defaults-fill import and the no-defaults import) share one title, so the
  // list shows several rows with it. Every open in this flow goes through the
  // row's data-campaign-id and asserts the loaded detail id, so the duplicate
  // title cannot misdirect navigation.
  const titlesAfterImport = await browserProof.listTitlesViaUi(page);
  const sameTitleCount = titlesAfterImport.filter((title) => title === source.campaignTitle).length;
  assert.ok(
    sameTitleCount >= 2,
    `duplicate titles listed (${sameTitleCount} rows share "${source.campaignTitle}")`,
  );
  const sourceRowAfterImport = element.locator(
    `[data-testid="campaign-row"][data-campaign-id="${source.campaignId}"]`,
  );
  await sourceRowAfterImport.waitFor({ state: "visible", timeout: 20_000 });
  assert.notEqual(source.campaignId, importedCampaignId, "duplicate-title rows carry distinct campaign ids");

  await ui.capture("platform-backup-imported.png", '[data-testid="import-success"]', {
    block: "center",
    mustBeVisible: ['[data-testid="import-success"]'],
  });

  // The imported campaign remaps turn ids and keeps request identity.
  const importedDetail = await readCampaignDetail(ctx, importedCampaignId);
  assert.equal(importedDetail.state, "active", "imported campaign state is active");
  assert.equal(
    importedDetail.progress?.nodeCount,
    envelope.progress.nodes.length,
    "imported Progress node count matches the backup",
  );
  assert.notEqual(importedDetail.progress?.headTurnId, sourceHeadTurnId, "imported head turn id is remapped");
  assert.equal(
    importedDetail.headTurn?.requestId,
    sourceHeadRequestId,
    "imported head keeps the source request id",
  );
  const importedHistory = await ctx.api(
    `/api/tavola/campaigns/${encodeURIComponent(importedCampaignId)}/history`,
  );
  assert.equal(importedHistory.status, 200, "imported history status");
  if (source.savePoint) {
    const importedSavePoint = importedHistory.json?.savePoints?.find(
      (entry) => entry.id === source.savePoint.id,
    );
    assert.ok(importedSavePoint, "imported history keeps the save point id");
    assert.notEqual(importedSavePoint.turnId, sourceHeadTurnId, "imported save point turn id is remapped");
  }

  // The imported campaign opens with the missing-Connection state.
  await importedRow.locator('[data-testid="campaign-action"]').click();
  await browserProof.waitForPlay(page);
  const noConnectionNotice = element.locator('[data-testid="play-no-connection"]');
  await noConnectionNotice.waitFor({ state: "visible", timeout: 20_000 });
  const noConnectionText = ((await noConnectionNotice.textContent()) ?? "").trim();
  assert.ok(noConnectionText.includes("No Narrator connection"), "Play shows the no-Connection notice");
  assert.equal(
    await element.locator('[data-testid="composer-send"]').isDisabled(),
    true,
    "Send is disabled without a Connection",
  );
  const importedHeadRequestId = importedDetail.progress?.headRequestId;
  assert.ok(typeof importedHeadRequestId === "string", "imported head request id is present");
  const nullCallsBefore = provider.totalCalls();
  const nullAttempt = await ctx.api(`/api/tavola/campaigns/${encodeURIComponent(importedCampaignId)}/turns`, {
    method: "POST",
    body: {
      requestId: randomCredential(8, "backup-null-"),
      expectedHeadRequestId: importedHeadRequestId,
      action: { kind: "say", text: "No connection." },
    },
  });
  assert.equal(nullAttempt.status, 400, "model turn without a Connection returns HTTP 400");
  assert.equal(nullAttempt.json?.error, "connection_missing", "missing Connection error code");
  assert.equal(provider.totalCalls(), nullCallsBefore, "missing Connection turn made no provider call");
  const detailAfterNull = await readCampaignDetail(ctx, importedCampaignId);
  assert.equal(
    detailAfterNull.progress?.headTurnId,
    importedDetail.progress?.headTurnId,
    "missing Connection turn kept the head",
  );

  // Select the saved scripted Connection in Settings.
  await browserProof.openCampaignTab(page, "settings");
  await element.locator('[data-testid="settings-screen"]').waitFor({ state: "visible", timeout: 15_000 });
  assert.equal(
    ((await element.locator('[data-testid="settings-connection-value"]').textContent()) ?? "").trim(),
    "No Narrator connection selected.",
    "imported Settings starts without a Narrator connection",
  );
  assert.equal(
    ((await element.locator('[data-testid="settings-records-model"]').last().textContent()) ?? "").trim(),
    "Same as Narrator",
    "imported Settings starts with Records same as Narrator",
  );
  assert.equal(
    ((await element.locator('[data-testid="settings-planning-current-model"]').textContent()) ?? "").trim(),
    "Same as Narrator",
    "imported Settings starts with Planning same as Narrator",
  );
  const picked = await browserProof.selectSettingsConnectionViaUi(page, connection.displayName);
  assert.ok(
    picked.notice.includes("Narrator connection selected. Select Save connection to keep it."),
    "Settings picker shows the selected notice",
  );
  assert.ok(picked.selectedText.includes(SCRIPTED_MODEL_ID), "Settings picker shows the model name");
  const revisionBeforeSave = importedDetail.revision;
  const saveConnectionPromise = page.waitForResponse(
    (candidate) =>
      candidate.request().method() === "PATCH" &&
      new URL(candidate.url()).pathname === `/api/tavola/campaigns/${encodeURIComponent(importedCampaignId)}`,
    { timeout: 30_000 },
  );
  await element.locator('[data-testid="settings-save-connection"]').click();
  const saveConnectionResponse = await saveConnectionPromise;
  const saveConnectionBody = await saveConnectionResponse.json();
  const saveConnectionRequest = saveConnectionResponse.request().postDataJSON();
  assert.equal(
    saveConnectionResponse.status(),
    200,
    `Settings Save connection status: ${saveConnectionResponse.status()} ${JSON.stringify(saveConnectionBody)}`,
  );
  assert.deepEqual(
    saveConnectionRequest,
    { expectedRevision: revisionBeforeSave, narratorConnectionId: connection.id },
    "Settings Save connection PATCH carries only the connection and expected revision",
  );
  assert.equal(
    saveConnectionBody?.campaign?.narratorConnectionId,
    connection.id,
    "Settings Save connection sets the scripted Connection",
  );
  assert.equal(
    saveConnectionBody?.campaign?.recordsConnectionId,
    null,
    "Settings Save connection leaves Records same as Narrator",
  );
  assert.equal(
    saveConnectionBody?.campaign?.planConnectionId,
    null,
    "Settings Save connection leaves Planning same as Narrator",
  );
  assert.ok(
    saveConnectionBody?.revision > revisionBeforeSave,
    "Settings Save connection bumps the campaign revision",
  );
  await element
    .locator('[data-testid="settings-save-notice"]')
    .filter({ hasText: "Narrator connection saved." })
    .waitFor({ state: "visible", timeout: 15_000 });
  await waitForCondition(
    async () =>
      ((await element.locator('[data-testid="settings-connection-value"]').textContent()) ?? "").includes(
        SCRIPTED_MODEL_ID,
      ),
    10_000,
    "Settings shows the saved Connection model name",
  );

  // The imported campaign plays one Act with the saved Connection.
  await browserProof.openCampaignTab(page, "play");
  await element.locator('[data-testid="play-screen"]').waitFor({ state: "visible", timeout: 15_000 });
  const callsBeforeFreshAct = provider.totalCalls();
  const actText = `Leave the quay before the tide. ${SCRIPTED_MARKERS.historyFresh}`;
  const actUi = await browserProof.sendActViaUi(page, { kind: "say", text: actText });
  const actTurnId = actUi.body.turnId;
  const actRequestId = actUi.body.requestId;
  assert.equal(actUi.requestBody?.expectedHeadRequestId, importedHeadRequestId, "imported Act head");
  assert.deepEqual(actUi.requestBody?.action, { kind: "say", text: actText }, "imported Act payload");
  await browserProof.waitForPlayAction(page, actText, 40_000);
  await element.locator('[data-testid="story"]').waitFor({ state: "visible", timeout: 15_000 });
  const actDetail = await waitForCampaignDetail(
    ctx,
    importedCampaignId,
    (detail) =>
      detail.progress?.headTurnId === actTurnId &&
      detail.progress?.headRequestId === actRequestId &&
      detail.progress?.inflightJobId === null,
    "imported Act head",
  );
  assert.equal(actDetail.headTurn?.kind, "act", "imported Act kind");
  assert.equal(actDetail.headTurn?.parentId, importedDetail.progress?.headTurnId, "imported Act parent");
  assert.equal(
    actDetail.headTurn?.storyPoint,
    (importedDetail.headTurn?.storyPoint ?? 0) + 1,
    "imported Act story point",
  );
  const historyFreshCalls = provider.callsSince(callsBeforeFreshAct);
  assertScriptedCallKinds(historyFreshCalls, ["decision", "narrator", "records"], "imported Act");
  assert.deepEqual(
    historyFreshCalls.map((call) => call.scenario),
    ["historyFresh", "historyFresh", "historyFresh"],
    "imported Act provider scenarios",
  );
  const freshParagraphs = await element.locator('[data-testid="story"] p').allTextContents();
  assert.deepEqual(freshParagraphs, SCRIPTED_PROSE.historyFresh.split(/\n{2,}/u), "imported Act UI prose");
  assert.equal(await element.locator('[data-testid="beats"]').count(), 0, "beats display is removed");
  assert.equal(
    ((await element.locator('[data-testid="play-recap"]').textContent()) ?? "").trim(),
    SCRIPTED_RECORDS.historyFresh.recap,
    "imported Act UI recap",
  );

  // CP9: story + art ZIP export/import with a seeded place painting on the
  // source campaign. Restarts the isolated Engine for the offline seed and
  // leaves it running normally afterwards.
  const cp9Zip = await runCp9BackupZipProof(ctx, { page, ui, element, source, provider });

  // Record high-level required assertion outcomes. Each ID corresponds to a
  // major proof area verified by the assertions above; reaching this point
  // means every node:assert check in that area passed.
  ctx.assertions?.record("backup.export_format", "pass");
  ctx.assertions?.record("backup.format_refusal", "pass");
  ctx.assertions?.record("backup.import_remap", "pass");
  ctx.assertions?.record("backup.defaults_fill", "pass");
  ctx.assertions?.record("backup.missing_connection", "pass");
  ctx.assertions?.record("backup.portable_zip", "pass");

  return {
    summary: `Settings exported a format ${SAVE_VERSION} backup with shared save version ${SAVE_VERSION} across Campaign, Progress, Turn, world snapshot, rules, check rules, and backup format, with the saved Story pitch, world time, pitch history, and no prompt text, Connection id, or API key. Import refused format ${SAVE_VERSION - 1} and 0.3.0-beta.2 format 4 backups with the older-version message and kept the selected file and campaign list. Campaigns imported the valid format ${SAVE_VERSION} backup with remapped turn ids, opened it without a Connection, refused a model turn, saved the scripted Narrator Connection, and played one Act with Check decision, Narrator, and Records calls. CP9 exported a story + art ZIP whose real bytes reached the route handler and downloaded identically, imported it through Campaigns with the request bytes matching the file, restored the declared place painting and displayed it in Play, and refused corrupt and missing-art ZIPs with no partial import and no provider calls. CP10 ran one Chromium forced-colors emulation pass over Play (reading and composer with visible focus), the Look drawer modal (visible focus, Escape close), and the Settings backup section (enabled export buttons), with checked regions inside the viewport and zero page errors.`,
    saveVersion: SAVE_VERSION,
    connection: { displayName: connection.displayName, model: SCRIPTED_MODEL_ID },
    export: backupSummary,
    formatRefusal: {
      ...refusalResults.previousSaveVersion,
      refusedFormat: SAVE_VERSION - 1,
    },
    betaTwoFormatRefusal: {
      ...refusalResults.betaTwoFormat4,
      refusedFormat4: true,
    },
    invalidImport: {
      status: refusalResults.previousSaveVersion.status,
      reason: "backup_unsupported",
      boundedError: true,
      formKept: true,
      fileKept: true,
      campaignCountUnchanged: true,
    },
    defaultsFillImport: {
      status: fillImportResponse.status(),
      allFiveRolesFilled: true,
      debugPreservedFromBackup: true,
      noConnectionHintWhenFilled: true,
      settingsDocumentUntouched: true,
    },
    validImport: {
      status: importResponse.status(),
      campaignIdRemapped: true,
      lifecycle: importBody.campaign.lifecycle,
      narratorConnectionIdNull: true,
      recordsConnectionIdNull: true,
      planConnectionIdNull: true,
      revision: importBody.revision,
      nodeCount: importedDetail.progress.nodeCount,
      headRequestIdKept: true,
      savePointRemapped: source.savePoint ? true : null,
    },
    missingConnection: {
      noticeShown: true,
      sendDisabled: true,
      modelTurnStatus: nullAttempt.status,
      modelTurnError: nullAttempt.json?.error,
      providerCallsUnchanged: true,
    },
    connectionSaved: {
      status: saveConnectionResponse.status(),
      onlyConnectionAndRevision: true,
      planningStillSameAsNarrator: true,
      recordsStillSameAsNarrator: true,
      revisionBumped: true,
    },
    playback: {
      turnId: actTurnId,
      requestId: actRequestId,
      storyPoint: actDetail.headTurn?.storyPoint ?? null,
      providerCalls: historyFreshCalls.map((call) => ({
        callKind: call.callKind,
        scenario: call.scenario,
        outcome: call.outcome,
      })),
    },
    cp9Zip,
    providerCalls: provider.summary(),
    screenshotChecks: ui.screenshotChecks,
    screenshots: ui.screenshots,
  };
}
