import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import * as browserProof from "../browser-proof.mjs";
import { sha256Hex } from "../support.mjs";
import { campaignArtFilePath, placeKeyForLocation } from "../../../src/core/art.ts";
import { buildBackupZip, readBackupZip } from "../../../src/server/backup-zip.ts";
import { makeTestPng } from "../../lib/png-fixture.mjs";
import { readCampaignDetail, waitForCondition } from "./shared.mjs";
import {
  findCampaignShard,
  respawnEngine,
  stopEngineForOfflineWork,
  updateCampaignShardOnDisk,
} from "./cp7-art.mjs";

// CP9 portable backups proof: story + art ZIP export and import through the real
// UI on the isolated Engine, with a seeded place painting. Proves real ZIP bytes
// reach the web-route handler, the manifest and art file travel together,
// corrupt and incomplete archives import nothing, and the restored painting
// displays in Play.

const ASSET_ID = "c9c9c9c9-c9c9-4c9c-8c9c-c9c9c9c9c9c9";
const PNG_WIDTH = 320;
const PNG_HEIGHT = 180;

// WCAG relative luminance and contrast ratio helpers for forced-colors
// readable-label proofs. Parse "rgb(r, g, b)" computed color strings.
function parseRgb(colorStr) {
  const match = /rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/u.exec(colorStr);
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function relativeLuminance([r, g, b]) {
  const toLinear = (c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}

function contrastRatio(foreground, background) {
  const fg = parseRgb(foreground);
  const bg = parseRgb(background);
  if (!fg || !bg) return null;
  const l1 = relativeLuminance(fg);
  const l2 = relativeLuminance(bg);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

// Reads the effective (computed) foreground and background colors of an
// element inside the shadow root and returns their WCAG contrast ratio.
async function effectiveContrast(element, locator, label) {
  const colors = await locator.evaluate((node) => {
    const style = getComputedStyle(node);
    return { color: style.color, backgroundColor: style.backgroundColor };
  });
  const ratio = contrastRatio(colors.color, colors.backgroundColor);
  assert.ok(
    ratio !== null && ratio >= 3.0,
    `${label} has readable contrast in forced colors: fg=${colors.color} bg=${colors.backgroundColor} ratio=${ratio?.toFixed(2)}`,
  );
  return { ...colors, ratio: ratio?.toFixed(2) };
}

export async function runCp9BackupZipProof(ctx, { page, ui, element, source, provider }) {
  const campaignId = source.campaignId;
  const results = {};

  // 1. Read the current head turn and its public scene location.
  const detail = await readCampaignDetail(ctx, campaignId);
  const headTurnId = detail.progress?.headTurnId;
  const location = detail.headTurn?.stateAfter?.scene?.location;
  assert.ok(typeof headTurnId === "string" && headTurnId.length > 0, "source head turn id");
  assert.ok(typeof location === "string" && location.trim().length > 0, "source head scene location");
  const placeKey = placeKeyForLocation(location);
  const png = makeTestPng(PNG_WIDTH, PNG_HEIGHT, [96, 128, 64]);
  const assetPath = campaignArtFilePath(campaignId, ASSET_ID, "image/png");

  // 2. Seed the place painting offline while the isolated Engine is stopped.
  // Engine file-table writes are debounced in memory before reaching shard
  // files, so wait for the on-disk Campaign row to match the server revision.
  await waitForCondition(
    async () => {
      const shard = await findCampaignShard(ctx, campaignId);
      const row = shard?.rows.find((entry) => entry?.id === campaignId && entry?.kind === "campaign");
      return row?.revision === detail.revision;
    },
    15_000,
    "on-disk Campaign row flushed before offline seed",
  );
  await stopEngineForOfflineWork(ctx);
  const fileFullPath = path.join(ctx.workDir, "data", "package-data", "tavola", ...assetPath.split("/"));
  await mkdir(path.dirname(fileFullPath), { recursive: true });
  await writeFile(fileFullPath, Buffer.from(png));
  await updateCampaignShardOnDisk(ctx, campaignId, (draft) => ({
    ...draft,
    art: {
      assets: [
        {
          id: ASSET_ID,
          kind: "place",
          path: assetPath,
          mime: "image/png",
          width: PNG_WIDTH,
          height: PNG_HEIGHT,
          sourceTurnId: headTurnId,
        },
      ],
      assignments: [{ assetId: ASSET_ID, target: { kind: "place", placeKey }, atTurnId: headTurnId }],
    },
  }));
  await respawnEngine(ctx);

  // 3. Export the story + art ZIP through Settings on a fresh page. Open the
  // source campaign by its row id: the earlier JSON import in this step left a
  // second campaign with the same title.
  await browserProof.openHomeAndTavola(page, ctx.engineBase);
  await browserProof.waitForTavolaScreen(page);
  await browserProof.backToCampaigns(page);
  await browserProof.waitForList(page);
  const sourceRow = element.locator(`[data-testid="campaign-row"][data-campaign-id="${campaignId}"]`);
  await sourceRow.waitFor({ state: "visible", timeout: 20_000 });
  await sourceRow.locator('[data-testid="campaign-action"]').click();
  await browserProof.waitForPlay(page);
  await browserProof.openCampaignTab(page, "settings");
  await element.locator('[data-testid="settings-screen"]').waitFor({ state: "visible", timeout: 15_000 });

  const backupDir = path.join(ctx.workDir, "downloads");
  await mkdir(backupDir, { recursive: true });
  const downloadPromise = page.waitForEvent("download", { timeout: 30_000 });
  const zipResponsePromise = page.waitForResponse(
    (candidate) => {
      if (candidate.request().method() !== "GET") return false;
      const url = new URL(candidate.url());
      return (
        url.pathname === `/api/tavola/campaigns/${encodeURIComponent(campaignId)}/backup` &&
        url.searchParams.get("format") === "zip"
      );
    },
    { timeout: 30_000 },
  );
  await element.locator('[data-testid="export-backup-zip"]').click();
  const download = await downloadPromise;
  const zipResponse = await zipResponsePromise;
  assert.equal(zipResponse.status(), 200, "zip export route status");
  assert.match(
    zipResponse.headers()["content-type"] ?? "",
    /^application\/zip\b/u,
    "zip export content type",
  );
  const handlerBytes = Buffer.from(await zipResponse.body());
  const suggestedFileName = download.suggestedFilename();
  assert.match(suggestedFileName, /^tavola-.+\.zip$/u, "zip export download filename");
  const zipPath = path.join(backupDir, suggestedFileName);
  await download.saveAs(zipPath);
  const fileBytes = await readFile(zipPath);
  assert.equal(
    sha256Hex(handlerBytes),
    sha256Hex(fileBytes),
    "route handler ZIP bytes equal the downloaded file",
  );
  await element
    .locator('[data-testid="export-done"]')
    .filter({ hasText: suggestedFileName })
    .waitFor({ state: "visible", timeout: 15_000 });

  // 4. The ZIP carries the save-16 manifest and the declared art file.
  const read = await readBackupZip(new Uint8Array(fileBytes));
  assert.equal(read.ok, true, JSON.stringify(read));
  const envelope = JSON.parse(new TextDecoder().decode(read.value.campaignJson));
  assert.equal(envelope.format, "tavola-campaign-backup", "zip campaign.json format");
  assert.equal(envelope.formatVersion, 16, "zip campaign.json format version");
  assert.equal(envelope.campaign.art.assets.length, 1, "ZIP manifest declares the place asset");
  assert.equal(envelope.campaign.art.assets[0].id, ASSET_ID);
  assert.equal(envelope.campaign.art.assignments.length, 1);
  assert.equal(envelope.campaign.imageConnectionId, null, "ZIP export clears the image connection");
  const zippedArt = read.value.artEntries.get(`art/${ASSET_ID}.png`);
  assert.ok(zippedArt instanceof Uint8Array, "ZIP carries the declared art entry");
  assert.equal(
    sha256Hex(Buffer.from(zippedArt)),
    sha256Hex(Buffer.from(png)),
    "ZIP carries the declared art file bytes",
  );
  results.zipExport = {
    fileName: suggestedFileName,
    bytes: fileBytes.length,
    sha256: sha256Hex(fileBytes),
    handlerBytesMatchDownload: true,
    formatVersion: envelope.formatVersion,
    declaredAssets: envelope.campaign.art.assets.length,
    artEntryBytes: read.value.artEntries.get(`art/${ASSET_ID}.png`).byteLength,
  };
  await ui.capture("cp9-zip-export.png", '[aria-labelledby="tavola-settings-backup-heading"]', {
    block: "center",
    mustBeVisible: ['[data-testid="export-backup"]', '[data-testid="export-backup-zip"]'],
  });

  // Phone Backup evidence: the same Settings backup section at 390x700.
  await page.setViewportSize({ width: 390, height: 700 });
  await browserProof.waitForViewportSettled(page, 390, 700);
  // At phone width the Engine shell can show its sidebar overlay over the
  // package view (a focused run has no earlier flow that dismissed it).
  await browserProof.closeMobileSidebar(page);
  await element.locator('[data-testid="settings-screen"]').waitFor({ state: "visible", timeout: 10_000 });
  const phoneOverflow = await browserProof.measureTavolaOverflow(page);
  assert.ok(phoneOverflow.ok, `phone backup section has no page overflow: ${JSON.stringify(phoneOverflow)}`);
  await ui.capture("cp9-zip-export-phone.png", '[aria-labelledby="tavola-settings-backup-heading"]', {
    block: "center",
    mustBeVisible: ['[data-testid="export-backup"]', '[data-testid="export-backup-zip"]'],
  });
  results.phoneBackup = {
    viewport: "390x700",
    noPageOverflow: true,
    bothExportButtonsVisible: true,
  };
  await page.setViewportSize({ width: 1440, height: 900 });

  // 5. Import the ZIP through the Campaigns form; the request carries the real bytes.
  await browserProof.backToCampaigns(page);
  await browserProof.waitForList(page);
  const callsBefore = provider.totalCalls();
  await element.locator('[data-testid="import-campaign"]').click();
  await element.locator('[data-testid="import-form"]').waitFor({ state: "visible", timeout: 10_000 });
  await element.locator('[data-testid="import-file"]').setInputFiles(zipPath);
  await element
    .locator('[data-testid="import-file-name"]')
    .filter({ hasText: suggestedFileName })
    .waitFor({ state: "visible", timeout: 10_000 });
  const importResponsePromise = page.waitForResponse(
    (candidate) => {
      if (candidate.request().method() !== "POST") return false;
      const url = new URL(candidate.url());
      return url.pathname === "/api/tavola/campaigns/import" && url.searchParams.get("format") === "zip";
    },
    { timeout: 30_000 },
  );
  await element.locator('[data-testid="import-submit"]').click();
  const importResponse = await importResponsePromise;
  const requestBytes = importResponse.request().postDataBuffer();
  assert.ok(requestBytes && requestBytes.length > 0, "zip import request body captured");
  assert.equal(
    sha256Hex(requestBytes),
    sha256Hex(fileBytes),
    "real ZIP bytes reached the import route handler",
  );
  const importBody = await importResponse.json();
  assert.equal(
    importResponse.status(),
    201,
    `zip import status: ${importResponse.status()} ${JSON.stringify(importBody)}`,
  );
  const importedId = importBody?.campaign?.id;
  assert.ok(
    typeof importedId === "string" && importedId.startsWith("tavola:campaign:"),
    "zip import returns a campaign id",
  );
  assert.notEqual(importedId, campaignId, "zip import remaps the campaign id");
  assert.equal(provider.totalCalls(), callsBefore, "zip import makes no provider calls");
  await element.locator('[data-testid="import-success"]').waitFor({ state: "visible", timeout: 20_000 });
  const zipImportSuccessText = (
    (await element.locator('[data-testid="import-success"]').textContent()) ?? ""
  ).trim();
  assert.ok(
    zipImportSuccessText.includes("Choose a Narrator connection in Setup or Settings before you play."),
    "zip import success mentions the Narrator connection",
  );
  assert.ok(
    zipImportSuccessText.includes(
      "Choose an Image connection in Setup or Settings before you paint new art.",
    ),
    "zip import success mentions the Image connection for new paintings",
  );
  await ui.capture("cp9-zip-import.png", '[data-testid="import-success"]', {
    block: "center",
    mustBeVisible: ['[data-testid="import-success"]'],
  });
  results.zipImport = {
    status: importResponse.status(),
    requestBytesMatchFile: true,
    campaignIdRemapped: true,
    providerCallsUnchanged: true,
  };

  // 6. Corrupt and incomplete ZIPs fail clearly with no partial import.
  const corruptPath = path.join(ctx.workDir, "cp9-corrupt.zip");
  await writeFile(corruptPath, fileBytes.subarray(0, fileBytes.length - 40));
  const missingArtPath = path.join(ctx.workDir, "cp9-missing-art.zip");
  await writeFile(
    missingArtPath,
    buildBackupZip([{ name: "campaign.json", data: read.value.campaignJson, level: 6 }]),
  );
  const failures = {};
  for (const [key, filePath, expectedCode] of [
    ["corrupt", corruptPath, "backup.zip_corrupt"],
    ["missingArt", missingArtPath, "backup.zip_missing_art"],
  ]) {
    const listBefore = await ctx.api("/api/tavola/campaigns");
    const countBefore = listBefore.json?.campaigns?.length ?? 0;
    const callsBeforeFailure = provider.totalCalls();
    if ((await element.locator('[data-testid="import-form"]').count()) === 0) {
      await element.locator('[data-testid="import-campaign"]').click();
      await element.locator('[data-testid="import-form"]').waitFor({ state: "visible", timeout: 10_000 });
    }
    const fileName = path.basename(filePath);
    await element.locator('[data-testid="import-file"]').setInputFiles(filePath);
    await element
      .locator('[data-testid="import-file-name"]')
      .filter({ hasText: fileName })
      .waitFor({ state: "visible", timeout: 10_000 });
    const failureResponsePromise = page.waitForResponse(
      (candidate) =>
        candidate.request().method() === "POST" &&
        new URL(candidate.url()).pathname === "/api/tavola/campaigns/import",
      { timeout: 30_000 },
    );
    await element.locator('[data-testid="import-submit"]').click();
    const failureResponse = await failureResponsePromise;
    assert.equal(failureResponse.status(), 400, `${key} import status`);
    const failureBody = await failureResponse.json();
    assert.equal(failureBody?.error, "invalid_backup", `${key} error code`);
    assert.equal(failureBody?.issues?.[0]?.code, expectedCode, `${key} issue code`);
    assert.ok(
      typeof failureBody?.message === "string" && failureBody.message.length > 0,
      `${key} clear message`,
    );
    await element.locator('[data-testid="import-error"]').waitFor({ state: "visible", timeout: 15_000 });
    const displayedErrorText = (
      (await element.locator('[data-testid="import-error"]').textContent()) ?? ""
    ).trim();
    assert.ok(displayedErrorText.length > 0, `${key}: displayed error text is non-empty`);
    assert.ok(
      displayedErrorText.includes(failureBody.message),
      `${key}: displayed error text matches the server message`,
    );
    const listAfter = await ctx.api("/api/tavola/campaigns");
    assert.equal(listAfter.json?.campaigns?.length, countBefore, `${key}: no partial campaign written`);
    assert.equal(provider.totalCalls(), callsBeforeFailure, `${key}: no provider call`);
    failures[key] = {
      status: failureResponse.status(),
      issue: expectedCode,
      campaignCountUnchanged: true,
      errorShown: true,
      displayedErrorText,
    };
    await element.locator('[data-testid="import-cancel"]').click();
    await element.locator('[data-testid="import-form"]').waitFor({ state: "detached", timeout: 10_000 });
  }
  results.failures = failures;

  // 7. The imported campaign displays the restored place painting in Play.
  await browserProof.waitForList(page);
  const importedRow = element.locator(`[data-testid="campaign-row"][data-campaign-id="${importedId}"]`);
  await importedRow.waitFor({ state: "visible", timeout: 20_000 });
  await importedRow.locator('[data-testid="campaign-action"]').click();
  await browserProof.waitForPlay(page);
  // A restored head Turn that is an unrevealed instant check shows its Roll
  // card first and holds back prose and art. The reveal list is device-local
  // and keyed by Turn id, so the remapped copy stages again. Reveal it like a
  // player; the reveal is client-only and makes no provider call.
  await waitForCondition(
    async () =>
      (await element.locator('[data-testid="instant-check-card"]').count()) > 0 ||
      (await element.locator('[data-testid="story"]').count()) > 0,
    20_000,
    "imported Play shows the story or a staged Roll card",
  );
  if ((await element.locator('[data-testid="instant-check-card"]').count()) > 0) {
    const stagedRoll = element.locator('[data-testid="instant-check-roll"]');
    await waitForCondition(
      async () => ((await stagedRoll.count()) > 0 ? await stagedRoll.isEnabled().catch(() => false) : false),
      15_000,
      "staged Roll enabled on the imported campaign",
    );
    await stagedRoll.click();
    await element
      .locator('[data-testid="instant-check-card"]')
      .waitFor({ state: "detached", timeout: 15_000 });
    await element.locator('[data-testid="roll-result"]').waitFor({ state: "visible", timeout: 10_000 });
    results.stagedHeadReveal = true;
  }
  await element.locator('[data-testid="story"]').waitFor({ state: "visible", timeout: 20_000 });
  await waitForCondition(
    async () =>
      (await element.locator(".play-ui .dock").first().getAttribute("data-reader-ready")) === "true",
    20_000,
    "imported reader ready for the restored painting",
  );

  const artView = await ctx.api(`/api/tavola/campaigns/${encodeURIComponent(importedId)}/art`);
  assert.equal(artView.status, 200, "imported art route status");
  assert.equal(artView.json?.place?.assetId, ASSET_ID, "imported place art resolves by assignment");
  const assetUrl = artView.json?.place?.url;
  assert.ok(
    typeof assetUrl === "string" && assetUrl.includes(`/art/${ASSET_ID}`),
    "place art url names the restored asset",
  );
  const assetResponse = await fetch(`${ctx.engineBase}${assetUrl}`);
  assert.equal(assetResponse.status, 200, "imported asset route serves the file");
  const assetBytes = Buffer.from(await assetResponse.arrayBuffer());
  assert.equal(
    sha256Hex(assetBytes),
    sha256Hex(Buffer.from(png)),
    "served art bytes match the seeded painting",
  );

  const feature = element.locator('[data-testid="scene-art-feature"]');
  await feature.waitFor({ state: "visible", timeout: 20_000 });
  assert.equal(
    await feature.getAttribute("data-asset-id"),
    ASSET_ID,
    "scene art feature names the restored asset",
  );
  const img = feature.locator('img[data-art-image="place"]');
  await img.waitFor({ state: "visible", timeout: 15_000 });
  await waitForCondition(
    async () => (await img.evaluate((node) => node.naturalWidth)) > 0,
    15_000,
    "restored scene painting loads in Play",
  );
  const naturalWidth = await img.evaluate((node) => node.naturalWidth);
  await ui.capture("cp9-restored-art.png", '[data-testid="scene-art-feature"]', {
    block: "center",
    mustBeVisible: ['[data-testid="scene-art-feature"]'],
  });
  results.restoredArt = {
    placeAssetId: artView.json.place.assetId,
    source: "assignment",
    servedBytesMatchSeed: true,
    displayedInPlay: true,
    naturalWidth,
  };

  // 8. Forced-colors pass (CP10): one Chromium forced-colors emulation over
  // Play (reading + composer), one modal (Look drawer), and the Settings backup
  // section. Checks visible focus, element bounds within the viewport,
  // actionable controls, and zero page errors. Deliberately small: no
  // restyling, no expanded matrix. Uses targeted bounding-rect checks so
  // pre-existing overflow elsewhere on the page is not misattributed.
  const forcedColorsErrors = [];
  const onForcedColorsPageError = (err) => forcedColorsErrors.push(String(err?.stack ?? err));
  page.on("pageerror", onForcedColorsPageError);

  await page.emulateMedia({ forcedColors: "active" });

  // Play: story prose and composer remain visible; composer focus is visible.
  await element.locator('[data-testid="story"]').waitFor({ state: "visible", timeout: 10_000 });
  const composerText = element.locator('[data-testid="composer-text"]');
  await composerText.waitFor({ state: "visible", timeout: 10_000 });
  await composerText.focus();
  const composerFocusVisible = await composerText.evaluate((node) => {
    const style = getComputedStyle(node);
    return (
      (style.outlineStyle !== "none" && style.outlineWidth !== "0px") ||
      (style.borderStyle !== "none" && style.borderWidth !== "0px")
    );
  });
  assert.ok(composerFocusVisible, "forced-colors composer shows a visible focus indicator");
  const storyBounds = await element.locator('[data-testid="story"]').evaluate((node) => {
    const rect = node.getBoundingClientRect();
    return { left: rect.left, right: rect.right, viewportWidth: window.innerWidth };
  });
  assert.ok(
    storyBounds.left >= -1 && storyBounds.right <= storyBounds.viewportWidth + 1,
    `forced-colors story stays within the viewport: ${JSON.stringify(storyBounds)}`,
  );

  // Readable primary/selected labels: effective color contrast, not just visibility.
  const sendButton = element.locator('[data-testid="composer-send"]');
  const sendContrast = await effectiveContrast(element, sendButton, "forced-colors Send button");
  const menuButton = element.locator('[data-testid="menu-button"]');
  const menuButtonContrast = await effectiveContrast(element, menuButton, "forced-colors Menu button");
  // Element-specific rendered label captures for visual re-check.
  await ui.capture("cp10-forced-colors-send.png", '[data-testid="composer-send"]', {
    block: "center",
    mustBeVisible: ['[data-testid="composer-send"]'],
  });
  await ui.capture("cp10-forced-colors-menu.png", '[data-testid="menu-button"]', {
    block: "center",
    mustBeVisible: ['[data-testid="menu-button"]'],
  });
  await ui.capture("cp10-forced-colors-play.png", '[data-testid="story"]', {
    block: "center",
    mustBeVisible: [
      '[data-testid="story"]',
      '[data-testid="composer-text"]',
      '[data-testid="composer-send"]',
    ],
  });

  // One modal: Look drawer opens, focus stays visible inside, Escape closes.
  // Wait for the drawer's actual settled state (identity transform, fully
  // opaque, stable geometry) before measuring bounds — never a fixed sleep.
  await element.locator('[data-testid="look-button"]').click();
  await element.locator('[data-testid="play-drawer"]').waitFor({ state: "visible", timeout: 10_000 });
  await browserProof.waitForDrawerSettled(page, "play-drawer");
  const drawerBounds = await element.locator('[data-testid="play-drawer"]').evaluate((node) => {
    const rect = node.getBoundingClientRect();
    return { left: rect.left, right: rect.right, viewportWidth: window.innerWidth };
  });
  assert.ok(
    drawerBounds.left >= -1 && drawerBounds.right <= drawerBounds.viewportWidth + 1,
    `forced-colors drawer stays within the viewport: ${JSON.stringify(drawerBounds)}`,
  );
  await page.keyboard.press("Tab");
  const drawerFocusVisible = await element.evaluate((host) => {
    const root = host.shadowRoot;
    const active = root?.activeElement;
    if (!active) return false;
    const style = getComputedStyle(active);
    return (
      (style.outlineStyle !== "none" && style.outlineWidth !== "0px") ||
      (style.borderStyle !== "none" && style.borderWidth !== "0px")
    );
  });
  assert.ok(drawerFocusVisible, "forced-colors drawer control shows a visible focus indicator");

  // Seg pressed-vs-unpressed distinction: the pressed segment button must have
  // a surviving visual marker (outline) that the unpressed one lacks.
  const segDistinction = await element.evaluate((host) => {
    const root = host.shadowRoot;
    const pressed = root?.querySelector('.seg button[aria-pressed="true"]');
    const unpressed = root?.querySelector('.seg button[aria-pressed="false"]');
    if (!pressed || !unpressed) return { found: false };
    const pressedStyle = getComputedStyle(pressed);
    const unpressedStyle = getComputedStyle(unpressed);
    const pressedOutline = `${pressedStyle.outlineStyle} ${pressedStyle.outlineWidth} ${pressedStyle.outlineColor}`;
    const unpressedOutline = `${unpressedStyle.outlineStyle} ${unpressedStyle.outlineWidth} ${unpressedStyle.outlineColor}`;
    return {
      found: true,
      pressedOutline,
      unpressedOutline,
      distinct: pressedOutline !== unpressedOutline,
    };
  });
  assert.ok(segDistinction.found, "forced-colors Look drawer has a seg button group");
  assert.ok(
    segDistinction.distinct,
    `forced-colors seg pressed vs unpressed are visually distinct: pressed=${segDistinction.pressedOutline} unpressed=${segDistinction.unpressedOutline}`,
  );
  await ui.capture("cp10-forced-colors-drawer.png", '[data-testid="play-drawer"]', {
    block: "center",
    mustBeVisible: ['[data-testid="play-drawer"]'],
  });
  await page.keyboard.press("Escape");
  await element.locator('[data-testid="play-drawer"]').waitFor({ state: "detached", timeout: 10_000 });

  // Backup: Settings backup section stays visible with enabled export buttons.
  await browserProof.openCampaignTab(page, "settings");
  await element.locator('[data-testid="settings-screen"]').waitFor({ state: "visible", timeout: 15_000 });
  const backupSection = element.locator('[aria-labelledby="tavola-settings-backup-heading"]');
  await backupSection.waitFor({ state: "visible", timeout: 10_000 });
  const backupBounds = await backupSection.evaluate((node) => {
    const rect = node.getBoundingClientRect();
    return { left: rect.left, right: rect.right, viewportWidth: window.innerWidth };
  });
  assert.ok(
    backupBounds.left >= -1 && backupBounds.right <= backupBounds.viewportWidth + 1,
    `forced-colors backup section stays within the viewport: ${JSON.stringify(backupBounds)}`,
  );
  const exportButton = element.locator('[data-testid="export-backup"]');
  await exportButton.waitFor({ state: "visible", timeout: 10_000 });
  assert.ok(await exportButton.isEnabled(), "forced-colors export button is enabled");
  const exportZipButton = element.locator('[data-testid="export-backup-zip"]');
  assert.ok(await exportZipButton.isEnabled(), "forced-colors ZIP export button is enabled");

  // Save button (tavola-primary) readable contrast in forced colors.
  const saveButton = element.locator("button.tavola-primary").first();
  await saveButton.waitFor({ state: "visible", timeout: 10_000 });
  const saveContrast = await effectiveContrast(element, saveButton, "forced-colors Save button");
  await ui.capture("cp10-forced-colors-save.png", "button.tavola-primary", {
    block: "center",
    mustBeVisible: ["button.tavola-primary"],
  });
  await ui.capture("cp10-forced-colors-backup.png", '[aria-labelledby="tavola-settings-backup-heading"]', {
    block: "center",
    mustBeVisible: ['[data-testid="export-backup"]', '[data-testid="export-backup-zip"]'],
  });

  // Reset forced colors and verify zero page errors across the pass.
  await page.emulateMedia({ forcedColors: "none" });
  page.off("pageerror", onForcedColorsPageError);
  assert.deepEqual(forcedColorsErrors, [], "no page errors during forced-colors pass");

  results.forcedColors = {
    playVisible: true,
    storyWithinViewport: true,
    composerFocusVisible,
    sendContrast,
    menuButtonContrast,
    drawerVisible: true,
    drawerWithinViewport: true,
    drawerFocusVisible,
    segPressedDistinct: segDistinction.distinct,
    segPressedOutline: segDistinction.pressedOutline,
    segUnpressedOutline: segDistinction.unpressedOutline,
    backupVisible: true,
    backupWithinViewport: true,
    exportButtonsEnabled: true,
    saveContrast,
    noPageErrors: true,
  };

  return results;
}
