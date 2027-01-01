import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  ART_REQUEST_COST_COPY,
  artAssetRouteUrl,
  campaignArtFilePath,
  placeKeyForLocation,
} from "../../../src/core/art.ts";
import { validateCampaignDocument } from "../../../src/core/campaign.ts";
import { faceCrop } from "../../../src/client/art/face-crop.ts";
import { makeTestPng, makeTestPngDataUrl } from "../../lib/png-fixture.mjs";
import { ownerOptionValue } from "../../../src/client/art/owner-draft.ts";
import * as browserProof from "../browser-proof.mjs";
import { captureFlowFailure } from "../harness/failure.mjs";
import { createEngineProcess, delay, randomCredential, stopEngine, waitForHealth } from "../support.mjs";
import {
  ensureBrowserPage,
  ensureScriptedProviderAndConnection,
  openActiveCampaign,
  parseStoredData,
  readCampaignDetail,
  readStoredDocument,
  restoreTavolaSettings,
  snapshotTavolaSettings,
  waitForCampaignDetail,
  waitForCondition,
} from "./shared.mjs";
const CAMPAIGN_TITLE = "The CP7 Lantern Art Proof";
const MARKER_LANTERN_LINE_A = "[tavola-scripted:cp7-lantern-line-a]";
const MARKER_LANTERN_LINE_B = "[tavola-scripted:cp7-lantern-line-b]";
const PLACE_LOCATION_A = "The Lantern Hall";
const PLACE_LOCATION_B = "  the   lantern hall  ";
const PLACE_KEY = "the lantern hall";
function escapeRe(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}
async function createCardWithAvatar(ctx, { name, library = "character", rgb }) {
  const created = await ctx.api("/api/characters", {
    method: "POST",
    body: {
      ...(library === "persona" ? { library: "persona" } : {}),
      data: { name, description: `${name} card for the art foundation proof.` },
    },
  });
  assert.ok(created.status === 200 || created.status === 201, `create card ${name}: HTTP ${created.status}`);
  const id = created.json?.id;
  assert.ok(typeof id === "string" && id.length > 0, `card id for ${name}`);
  const avatarPath =
    library === "persona"
      ? `/api/characters/personas/${encodeURIComponent(id)}/avatar`
      : `/api/characters/${encodeURIComponent(id)}/avatar`;
  const uploaded = await ctx.api(avatarPath, {
    method: "POST",
    body: { avatar: makeTestPngDataUrl(96, 120, rgb) },
  });
  const upload = uploaded.status;
  assert.equal(upload, 200, `upload avatar ${name}: HTTP ${uploaded.status} ${uploaded.text.slice(0, 200)}`);
  const cardAvatar = uploaded.json?.avatarPath;
  const avatarPathOk = typeof cardAvatar === "string" && cardAvatar.startsWith("/api/avatars/file/");
  assert.ok(avatarPathOk, `avatarPath saved for ${name}: ${cardAvatar}`);
  return { id, name, avatarPath: cardAvatar };
}
async function writeCharacterSprite(ctx, ownerId, fileName = "neutral.png") {
  const dir = path.join(ctx.workDir, "data", "sprites", ownerId);
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, fileName), Buffer.from(makeTestPng(100, 130, [52, 168, 112])));
}
async function readStoredRowsRaw(dir) {
  const names = await readdir(dir).catch(() => []);
  const all = [];
  for (const name of names) {
    if (!/^[^.].*\.json$/u.test(name)) continue;
    try {
      const parsed = JSON.parse(await readFile(path.join(dir, name), "utf8"));
      if (Array.isArray(parsed)) all.push(...parsed);
      else if (parsed && typeof parsed === "object") all.push(parsed);
    } catch {
      // A shard file mid-rename is retried on the next poll.
    }
  }
  return all;
}
export async function findCampaignShard(ctx, campaignId) {
  const names = await readdir(ctx.storedDocumentsDir).catch(() => []);
  for (const name of names) {
    if (!/^[^.].*\.json$/u.test(name)) continue;
    const full = path.join(ctx.storedDocumentsDir, name);
    let parsed;
    try {
      parsed = JSON.parse(await readFile(full, "utf8"));
    } catch {
      continue;
    }
    if (!Array.isArray(parsed)) continue;
    if (
      parsed.some((row) => row?.id === campaignId && row?.packageId === "tavola" && row?.kind === "campaign")
    ) {
      return { full, rows: parsed };
    }
  }
  return null;
}
export async function updateCampaignShardOnDisk(ctx, campaignId, mutate) {
  const shard = await findCampaignShard(ctx, campaignId);
  assert.ok(shard, `campaign shard found for ${campaignId}`);
  let updated = false;
  for (const row of shard.rows) {
    if (row?.id !== campaignId || row?.packageId !== "tavola" || row?.kind !== "campaign") continue;
    const data = typeof row.data === "string" ? JSON.parse(row.data) : structuredClone(row.data);
    const next = mutate(structuredClone(data)) ?? data;
    const validated = validateCampaignDocument(next);
    assert.equal(validated.ok, true, `seeded campaign valid: ${JSON.stringify(validated.errors)}`);
    row.data = typeof row.data === "string" ? JSON.stringify(validated.value) : validated.value;
    updated = true;
  }
  assert.ok(updated, "campaign row edited in shard");
  const tmp = `${shard.full}.cp7-write-${process.pid}.tmp`;
  await writeFile(tmp, JSON.stringify(shard.rows), "utf8");
  await rename(tmp, shard.full);
}
export async function stopEngineForOfflineWork(ctx) {
  if (ctx.engineProcess) {
    const stopped = await stopEngine(ctx.engineProcess, ctx.engineBase).catch(() => ({ stopped: false }));
    assert.equal(stopped.stopped, true, "engine process stopped for offline work");
    ctx.engineProcess = null;
  }
  await waitForCondition(
    async () => {
      try {
        const res = await fetch(`${ctx.engineBase}/api/health`, { signal: AbortSignal.timeout(1_000) });
        return !res.ok;
      } catch {
        return true;
      }
    },
    30_000,
    "engine port closed for offline work",
  );
}
export async function respawnEngine(ctx, envOverrides = null) {
  await stopEngineForOfflineWork(ctx);
  const env = envOverrides ? { ...ctx.engineEnv, ...envOverrides } : { ...ctx.engineEnv };
  const proc = createEngineProcess({
    engineDir: ctx.engineDir,
    workDir: ctx.workDir,
    env,
    secrets: ctx.redactionSecrets,
    logName: `engine-cp7-${Date.now()}.log`,
  });
  ctx.engineProcess = proc;
  await waitForHealth(ctx.engineBase, 180_000, { engineProcess: proc, logPath: proc.logPath });
}
async function openFreshEngineTavola(page, baseUrl) {
  await page.goto(baseUrl + "/", { waitUntil: "domcontentloaded", timeout: 60_000 });
  await browserProof.dismissOnboarding(page);
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  await browserProof.dismissReleaseAnnouncement(page);
  await browserProof.ensureTavolaOpen(page);
  await browserProof.waitForTavolaScreen(page);
}
async function closeModalIfOpen(page, testId, closeTestId) {
  const element = page.locator("marinara-capability-tavola").first();
  const modal = element.locator(`[data-testid="${testId}"]`).first();
  if ((await modal.count()) > 0 && (await modal.isVisible().catch(() => false))) {
    await element.locator(`[data-testid="${closeTestId}"]`).click();
    await modal.waitFor({ state: "detached", timeout: 10_000 });
  }
}
async function waitModalSettled(element, testId, timeoutMs = 10_000) {
  const selector = `[data-testid="${testId}"]`;
  const loc = element.locator(selector).first();
  if ((await loc.count()) === 0 || !(await loc.isVisible().catch(() => false))) return false;
  await waitForCondition(
    async () =>
      element.evaluate((host, sel) => {
        const node = host.shadowRoot?.querySelector(sel);
        if (!node) return false;
        const cs = getComputedStyle(node);
        if (cs.display === "none" || cs.visibility === "hidden" || Number(cs.opacity) < 0.999) return false;
        const r = node.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && r.left >= -2 && r.right <= window.innerWidth + 2;
      }, selector),
    timeoutMs,
    `${testId} transition settled without half-fade or offscreen offset`,
  );
  return true;
}
async function openHereDrawer(page, element, expectedTurnId = null) {
  await closeModalIfOpen(page, "art-lightbox", "art-lightbox-close");
  await closeModalIfOpen(page, "play-drawer", "drawer-close");
  // A compact phone dock (p < 0.5) opens from its Write strip.
  const dockP = await element.evaluate((host) => {
    const dock = host.shadowRoot?.querySelector(".play-ui .dock");
    return dock ? parseFloat(dock.getAttribute("data-p") ?? "1") : 1;
  });
  if (dockP < 0.5) {
    const writeStrip = element.locator('[data-testid="dock-strip-write"]').first();
    if ((await writeStrip.count()) > 0 && (await writeStrip.isVisible().catch(() => false))) {
      await writeStrip.click();
      await browserProof.waitForStableGeometry(page, ".play-ui .dock");
    }
  }
  // Reach page bottom so the live latest Turn is marked read.
  await element.evaluate((host) => {
    const sc = host.shadowRoot?.querySelector('[data-testid="story-scroll"]');
    if (sc) {
      sc.scrollTop = sc.scrollHeight;
      sc.dispatchEvent(new Event("scroll"));
    }
  });
  await waitForCondition(
    async () =>
      element.evaluate((host) => {
        const root = host.shadowRoot;
        const mast = root?.querySelector('[data-testid="masthead-here-button"]');
        const bar = root?.querySelector('[data-testid="here-now-bar"]');
        return Boolean(
          (mast && mast.getClientRects().length > 0) ||
          (bar && bar.getAttribute("aria-label") !== "Here and Now. Open"),
        );
      }),
    10_000,
    "Here & Now trigger has a readable scene Turn",
  );
  const mastHere = element.locator('[data-testid="masthead-here-button"]').first();
  if ((await mastHere.count()) > 0 && (await mastHere.isVisible().catch(() => false))) {
    await mastHere.click();
  } else {
    await element.locator('[data-testid="here-now-bar"]').first().click();
  }
  const panel = element.locator('[data-testid="here-now-panel"]').first();
  await panel.waitFor({ state: "visible", timeout: 10_000 });
  if (expectedTurnId) {
    const hereNowPanelTurn = async () => (await panel.getAttribute("data-turn-id")) === expectedTurnId;
    await waitForCondition(hereNowPanelTurn, 10_000, `Here & Now panel turn matches ${expectedTurnId}`);
  }
  await waitModalSettled(element, "play-drawer");
}
async function openLook(page, element) {
  await closeModalIfOpen(page, "play-drawer", "drawer-close");
  const lookButton = element.locator('[data-testid="look-button"]');
  await lookButton.waitFor({ state: "visible", timeout: 10_000 });
  await lookButton.click();
  await element.locator('[data-testid="look-panel"]').waitFor({ state: "visible", timeout: 10_000 });
  await waitModalSettled(element, "play-drawer");
}
async function selectImageConnectionInPicker(page, element, connectionName, buttonTestId) {
  await element.locator(`[data-testid="${buttonTestId}"]`).click();
  const dialog = page.locator(".connection-picker-dialog").first();
  await dialog.waitFor({ state: "visible", timeout: 20_000 });
  // Picker opens on the first account group, not necessarily this flow's; fill search, click Search all accounts if offered.
  const search = dialog.locator("[data-switcher-search]").first();
  await search.waitFor({ state: "visible", timeout: 10_000 });
  await search.fill(connectionName);
  const searchAll = dialog.locator("[data-switcher-search-all]").first();
  if (await searchAll.isVisible().catch(() => false)) {
    await searchAll.click();
  }
  const row = dialog.getByRole("button", { name: new RegExp(escapeRe(connectionName), "u") }).first();
  await row.waitFor({ state: "visible", timeout: 20_000 }).catch(async (error) => {
    const text = await dialog.evaluate((node) => (node.textContent ?? "").slice(0, 1000));
    throw new Error(`Image connection row not found in picker: ${text}`, { cause: error });
  });
  await row.click();
  await dialog.waitFor({ state: "hidden", timeout: 15_000 });
}
async function selectNarratorViaSetupPicker(page, element) {
  await element.locator('[data-testid="setup-connection-picker"]').click();
  const dialog = page.locator(".connection-picker-dialog").first();
  await dialog.waitFor({ state: "visible", timeout: 20_000 });
  let row = dialog.locator('button[aria-label="tavola-scripted"]').first();
  try {
    await row.waitFor({ state: "visible", timeout: 15_000 });
  } catch {
    row = dialog.getByRole("button", { name: /tavola-scripted|Tavola scripted provider/u }).first();
    await row.waitFor({ state: "visible", timeout: 10_000 });
  }
  await row.click();
  await dialog.waitFor({ state: "hidden", timeout: 30_000 });
  await element
    .locator('[data-testid="setup-connection-required"]')
    .waitFor({ state: "detached", timeout: 15_000 });
}
// Waits for the crop style, then reads natural size, face box client size, and inline crop geometry.
async function waitFaceCropGeometry(element, turnId) {
  await waitForCondition(
    async () =>
      element.evaluate((host, tid) => {
        const img = host.shadowRoot?.querySelector(
          `article[data-turn-id="${tid}"] .prose .voice-face[data-q="1"] img`,
        );
        return Boolean(img && img.complete && img.naturalWidth > 0 && img.style.position === "absolute");
      }, turnId),
    10_000,
    "speaker face crop style applied from the real natural size",
  );
  return element.evaluate((host, tid) => {
    const face = host.shadowRoot?.querySelector(
      `article[data-turn-id="${tid}"] .prose .voice-face[data-q="1"]`,
    );
    const img = face?.querySelector("img");
    const s = img.style;
    return {
      natural: [img.naturalWidth, img.naturalHeight],
      boxClient: [face.clientWidth, face.clientHeight],
      style: { position: s.position, left: s.left, top: s.top, width: s.width, height: s.height },
    };
  }, turnId);
}
// Asserts inline geometry equals pure top-38% faceCrop: absolute, top-aligned, centred, scaled past box.
function assertFaceCropGeometry(geometry, expectedNatural, label) {
  assert.deepEqual(geometry.natural, expectedNatural, `${label}: natural size is the seeded painting`);
  const crop = faceCrop(geometry.natural[0], geometry.natural[1], {
    width: geometry.boxClient[0],
    height: geometry.boxClient[1],
  });
  assert.ok(crop, `${label}: face crop geometry computed`);
  assert.equal(geometry.style.position, "absolute", `${label}: cropped img is absolutely positioned`);
  assert.equal(geometry.style.top, "0px", `${label}: cropped img is top-aligned`);
  assert.ok(
    Math.abs(parseFloat(geometry.style.left) - crop.leftPx) <= 0.01 &&
      Math.abs(parseFloat(geometry.style.width) - crop.widthPx) <= 0.01 &&
      Math.abs(parseFloat(geometry.style.height) - crop.heightPx) <= 0.01,
    `${label}: inline geometry implements faceCrop ${JSON.stringify({ style: geometry.style, crop })}`,
  );
  assert.ok(crop.widthPx > geometry.boxClient[0] + 1, `${label}: crop scales past the box width`);
  return crop;
}
export async function runCp7ArtProof(ctx) {
  await ensureBrowserPage(ctx);
  await ensureScriptedProviderAndConnection(ctx);
  const provider = ctx.scriptedProvider;
  assert.ok(provider, "scripted provider available for CP7 acts");
  // Local-only image connection row on a loopback base URL, never called by this proof.
  const imageConnName = "CP7 Local Image Connection";
  const accountRes = await ctx.api("/api/connection-accounts", {
    method: "POST",
    body: {
      name: imageConnName,
      provider: "custom",
      baseUrl: provider.baseUrl,
      apiKey: "cp7-local-test-key",
      model: "cp7-placeholder-chat",
      treatAsLocalEndpoint: true,
    },
  });
  const imageAccountHttp = accountRes.status === 200 || accountRes.status === 201;
  assert.ok(imageAccountHttp, `image account HTTP ${accountRes.status}: ${accountRes.text.slice(0, 300)}`);
  const imageConnectionId = accountRes.json?.connectionId;
  const imageConnectionIdCreated = typeof imageConnectionId === "string" && imageConnectionId.length > 0;
  assert.ok(imageConnectionIdCreated, "image connection id created");
  const imageAccountId = accountRes.json?.account?.id;
  assert.ok(typeof imageAccountId === "string" && imageAccountId.length > 0, "image account id created");
  const imageRowRes = await ctx.api("/api/connections", {
    method: "POST",
    body: {
      name: "CP7 Dedicated Image Model",
      provider: "image_generation",
      imageGenerationSource: "openai",
      baseUrl: provider.baseUrl,
      model: "cp7-image-model",
      accountId: imageAccountId,
    },
  });
  const imageRowHttp = imageRowRes.status === 200 || imageRowRes.status === 201;
  assert.ok(imageRowHttp, `image row HTTP ${imageRowRes.status}: ${imageRowRes.text.slice(0, 200)}`);
  const imageRowId = imageRowRes.json?.id;
  assert.ok(typeof imageRowId === "string" && imageRowId.length > 0, "image model row id");
  // Library cards/persona with deterministic local avatars and one saved sprite.
  const charA = await createCardWithAvatar(ctx, { name: "CP7 Linked Warden Card", rgb: [44, 96, 178] });
  const charB = await createCardWithAvatar(ctx, { name: "CP7 Avatar Only Card", rgb: [190, 112, 44] });
  const persona = await createCardWithAvatar(ctx, {
    name: "CP7 Player Persona Card",
    library: "persona",
    rgb: [128, 74, 176],
  });
  const charTemp = await createCardWithAvatar(ctx, {
    name: "CP7 Temporary Owner Card",
    rgb: [70, 150, 160],
  });
  await writeCharacterSprite(ctx, charA.id);
  const cp7Context = await ctx.browser.newContext({
    viewport: { width: 1440, height: 900 },
    serviceWorkers: "block",
  });
  const page = await cp7Context.newPage();
  const cp7Entry = ctx.browserRegistry.register(cp7Context, page, "cp7-main");
  await ctx.browserRegistry.startTracing(cp7Entry);
  const element = page.locator("marinara-capability-tavola").first();
  const pageErrors = [];
  const consoleErrors = [];
  let watchConsole = true;
  page.on("pageerror", (error) => pageErrors.push(String(error?.message ?? error)));
  page.on("console", (message) => {
    if (watchConsole && message.type() === "error") consoleErrors.push(message.text());
  });
  const screenshots = [];
  const capture = async (name) => {
    await browserProof.dismissToasts(page).catch(() => undefined);
    await waitModalSettled(element, "art-lightbox");
    if (
      !(await element
        .locator('[data-testid="art-lightbox"]')
        .isVisible()
        .catch(() => false))
    ) {
      await waitModalSettled(element, "play-drawer");
    }
    await page.screenshot({ path: path.join(ctx.evidenceDir, name), fullPage: false });
    screenshots.push(name);
  };
  const results = { summary: "", screenshots };
  let adminContext = null;
  let adminPage = null;
  let engineInAdminMode = false;
  let adminSecret = null;
  let proofError = null;
  // Manual-proof isolation (item 2 C4): stage the Tavola automatic-painting default Off so the
  // campaign copies it at creation; prior settings restore in the finally block.
  const settingsSnapshot = await snapshotTavolaSettings(ctx);
  const offSettings = { ...settingsSnapshot.settings, paintAutomatically: false };
  const automaticOffWrite = await ctx.api("/api/tavola/settings", {
    method: "PUT",
    body: { ...offSettings, expectedRevision: settingsSnapshot.revision },
  });
  assert.equal(automaticOffWrite.status, 200, "automatic-painting default Off write");
  try {
    // Part 1: Creation screen Art generation foundation, picker kind image, cost copy, save at create.
    await openFreshEngineTavola(page, ctx.engineBase);
    await browserProof.backToCampaigns(page);
    await browserProof.newCampaignViaUi(page);
    const costCopy = (
      (await element.locator('[data-testid="setup-art-cost-copy"]').textContent()) ?? ""
    ).trim();
    const creationCostCopyStates = costCopy.includes(ART_REQUEST_COST_COPY);
    assert.ok(creationCostCopyStates, `creation cost copy states fallback rule: ${costCopy}`);
    const setupArtConnectionValue = (
      await element.locator('[data-testid="setup-art-connection-value"]').textContent()
    )?.trim();
    assert.equal(setupArtConnectionValue, "No image connection selected");
    assert.equal(await element.locator('[data-testid="setup-art-player-owner"]').count(), 1);
    assert.equal(await element.locator('[data-testid="setup-art-npc-creation-note"]').count(), 1);
    assert.equal(await element.locator('[data-testid="setup-art-npc-links"]').count(), 0);
    await waitForCondition(
      async () =>
        element.evaluate((host, personaName) => {
          const select = host.shadowRoot?.querySelector('[data-testid="setup-art-player-owner"]');
          return [...(select?.querySelectorAll("option") ?? [])].some(
            (opt) => opt.textContent === personaName,
          );
        }, persona.name),
      15_000,
      "persona choice loaded into Setup player owner select",
    );
    await element.locator('[data-testid="setup-art-player-owner"]').selectOption({ label: persona.name });
    const setupArtPlayerOwner = await element.locator('[data-testid="setup-art-player-owner"]').inputValue();
    assert.equal(setupArtPlayerOwner, ownerOptionValue({ kind: "persona", id: persona.id }));
    await element.locator('[data-testid="setup-art-foundation"]').first().scrollIntoViewIfNeeded();
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    await capture("cp7-setup-art-card-1440.png");
    await selectImageConnectionInPicker(
      page,
      element,
      "CP7 Dedicated Image Model",
      "setup-art-connection-picker",
    );
    const setupArtConnectionValue2 = (
      await element.locator('[data-testid="setup-art-connection-value"]').textContent()
    )?.trim();
    assert.equal(setupArtConnectionValue2, "Image connection selected");
    await element
      .locator('[data-testid="setup-art-direction"]')
      .fill("Soft lantern light and weathered wood.");
    await browserProof.fillSetupFields(page, {
      title: CAMPAIGN_TITLE,
      premise: "A harbor of locked lanterns and old loyalties.",
      tone: "watchful maritime mystery",
      writingDirections: "Keep turns crisp and concrete.",
      playerName: "Mara",
      playerDescription: "A ferry pilot with steady nerves.",
      contentBoundaries: "No graphic harm.",
      storyPitch: "A lantern hall keeps an unlit flame that everyone claims to own.",
    });
    await selectNarratorViaSetupPicker(page, element);
    const setupStart = async () => !(await element.locator('[data-testid="setup-start"]').isDisabled());
    await waitForCondition(setupStart, 20_000, "Setup Start enabled before Art direction over-limit check");
    await element.locator('[data-testid="setup-art-direction"]').fill("x".repeat(1001));
    await element
      .locator('[data-testid="setup-art-direction-over"]')
      .waitFor({ state: "visible", timeout: 5_000 });
    const setupArtDirection = await element
      .locator('[data-testid="setup-art-direction"]')
      .getAttribute("aria-invalid");
    assert.equal(setupArtDirection, "true");
    const setupStart2 = async () => await element.locator('[data-testid="setup-start"]').isDisabled();
    await waitForCondition(setupStart2, 5_000, "Setup Start disabled when Art direction is over limit");
    await element.locator('[data-testid="setup-art-foundation"]').first().scrollIntoViewIfNeeded();
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    await capture("cp7-setup-art-over-limit-1440.png");
    await element
      .locator('[data-testid="setup-art-direction"]')
      .fill("Soft lantern light and weathered wood.");
    const setupArtDirection2 = async () =>
      (await element.locator('[data-testid="setup-art-direction-over"]').count()) === 0;
    await waitForCondition(setupArtDirection2, 5_000, "Setup Art direction error clears when within limit");
    const started = await browserProof.startTypedCampaignViaUi(page);
    const campaignId = started.createBody.campaign.id;
    assert.equal(started.createBody.revision, 1, "campaign created in one write with art foundation");
    assert.equal(started.createRequest.imageConnectionId, imageRowId);
    assert.equal(started.createRequest.artDirection, "Soft lantern light and weathered wood.");
    assert.equal(started.createBody.campaign.imageConnectionId, imageRowId);
    assert.deepEqual(started.createRequest.playerOwner, { kind: "persona", id: persona.id });
    assert.deepEqual(started.createBody.campaign.playerOwner, { kind: "persona", id: persona.id });
    const openingTurnId = started.openingBody.turnId;
    const cp7OpeningCommitted = (detail) =>
      detail.progress?.headTurnId === openingTurnId && detail.progress?.inflightJobId === null;
    await waitForCampaignDetail(ctx, campaignId, cp7OpeningCommitted, "CP7 opening committed", 40_000);
    await element
      .locator(".play-ui .dock[data-reader-ready='true']")
      .waitFor({ state: "attached", timeout: 20_000 });
    let detail = await readCampaignDetail(ctx, campaignId);
    const openingNpcs = detail.headTurn?.stateAfter?.npcs ?? [];
    const nerissa = openingNpcs.find((npc) => npc.name === "Nerissa Vale");
    const bram = openingNpcs.find((npc) => npc.name === "Bram Ostrin");
    const hiddenNpc = openingNpcs.find((npc) => npc.knownToPlayer === false);
    assert.ok(nerissa && bram && hiddenNpc, "opening has known and hidden NPCs");
    const nerissaId = nerissa.id;
    const hiddenNpcId = hiddenNpc.id;
    ctx.assertions?.record("cp7_art.creation", "pass");
    // Manual-proof isolation: the campaign document copied the staged Off default at creation.
    const creationAuto = await ctx.api(`/api/tavola/campaigns/${encodeURIComponent(campaignId)}/art-auto`);
    const autoCreate = creationAuto.json?.artAuto;
    assert.equal(creationAuto.status, 200, "art-auto read at creation");
    assert.equal(autoCreate?.paintAutomatically, false, "automatic painting Off from creation");
    assert.deepEqual(autoCreate?.claims, [], "no automatic claims at creation");

    // Part 2: Settings shared Art foundation + real player/NPC owner link controls.
    await browserProof.openCampaignTab(page, "settings");
    await element.locator('[data-testid="settings-art-card"]').scrollIntoViewIfNeeded();
    await element.locator('[data-testid="settings-art-player-owner"]:not([disabled])').waitFor({
      state: "attached",
      timeout: 15_000,
    });
    const characterAnd = async () =>
      element.evaluate(
        (host, names) => {
          const select = host.shadowRoot?.querySelector('[data-testid="settings-art-player-owner"]');
          const options = [...(select?.querySelectorAll("option") ?? [])].map((opt) => opt.textContent);
          return names.every((name) => options.includes(name));
        },
        [charA.name, persona.name],
      );
    await waitForCondition(characterAnd, 10_000, "character and persona choices loaded into Settings select");
    // Hidden NPC never offered in Settings link controls.
    const settingsArtNpcRow = await element
      .locator(`[data-testid="settings-art-npc-row"][data-npc-id="${hiddenNpcId}"]`)
      .count();
    assert.equal(settingsArtNpcRow, 0, "unintroduced NPC has no link row in Settings");
    const settingsArtCard = (
      await element.locator('[data-testid="settings-art-card"]').textContent()
    )?.includes("Hooded stranger");
    assert.equal(settingsArtCard, false, "hidden NPC name absent from Settings link controls");
    assert.ok(
      (await element.locator('[data-testid="settings-art-cost-copy"]').textContent())?.includes(
        ART_REQUEST_COST_COPY,
      ),
      "Settings cost copy matches creation cost copy",
    );
    await element.locator('[data-testid="settings-art-player-owner"]').selectOption({ label: persona.name });
    await element
      .locator(`[data-testid="settings-art-npc-row"][data-npc-id="${nerissaId}"]`)
      .locator('[data-testid="settings-art-npc-select"]')
      .selectOption({ label: charA.name });
    // Leave Bram (npc:2) unlinked so one original unlinked person stays visible.
    await element
      .locator('[data-testid="settings-art-direction"]')
      .fill("Muted harbor dusk, teal and amber.");
    await element.locator('[data-testid="settings-art-save"]').click();
    await element
      .locator('[data-testid="settings-art-notice"]')
      .filter({ hasText: "Art settings and links saved." })
      .waitFor({ state: "visible", timeout: 15_000 });
    await waitForCampaignDetail(
      ctx,
      campaignId,
      (d) => d.campaign.playerOwner?.id === persona.id && Boolean(d.campaign.npcLinks?.[nerissaId]),
      "server campaign detail has saved player and NPC links",
      10_000,
    );
    detail = await readCampaignDetail(ctx, campaignId);
    assert.deepEqual(detail.campaign.npcLinks, { [nerissaId]: { kind: "character", id: charA.id } });
    assert.equal(detail.campaign.playerOwner?.id, persona.id);
    assert.equal(Object.keys(detail.campaign.npcLinks).length, 1);
    assert.equal(bram.id in detail.campaign.npcLinks, false);
    assert.equal("art" in detail.campaign, false);
    const settingsIntro = (
      (await element.locator('[data-testid="settings-art-intro-copy"]').textContent()) ?? ""
    ).trim();
    const settingsCopyMakesNo = settingsIntro.includes("art you choose");
    assert.equal(settingsCopyMakesNo, false, "Settings copy makes no art-choice promise");
    assert.ok(settingsIntro.includes("Portraits come from linked characters and personas."));
    const settingsArtPlayerOwner = await element
      .locator('[data-testid="settings-art-player-owner"]')
      .inputValue();
    assert.equal(settingsArtPlayerOwner, ownerOptionValue({ kind: "persona", id: persona.id }));
    assert.equal(
      await element
        .locator(`[data-testid="settings-art-npc-row"][data-npc-id="${nerissaId}"]`)
        .locator('[data-testid="settings-art-npc-select"]')
        .inputValue(),
      ownerOptionValue({ kind: "character", id: charA.id }),
    );
    await element.locator('[data-testid="settings-art-card"]').evaluate((node) => {
      node.scrollIntoView({ block: "start", behavior: "instant" });
    });
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    await capture("cp7-settings-art-links-1440.png");
    await element.locator('[data-testid="settings-art-direction"]').fill("y".repeat(1001));
    await element
      .locator('[data-testid="settings-art-direction-over"]')
      .waitFor({ state: "visible", timeout: 5_000 });
    const settingsArtDirectionCount = (
      (await element.locator('[data-testid="settings-art-direction-count"]').textContent()) ?? ""
    ).trim();
    assert.equal(settingsArtDirectionCount, "1001 / 1000");
    const settingsSaveDisabled = async () =>
      await element.locator('[data-testid="settings-art-save"]').isDisabled();
    await waitForCondition(
      settingsSaveDisabled,
      5_000,
      "Settings Save art settings disabled while Art direction over limit",
    );
    await element.locator('[data-testid="settings-art-direction-over"]').scrollIntoViewIfNeeded();
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    await capture("cp7-settings-art-over-limit-1440.png");
    await element.locator('[data-testid="settings-art-discard"]').click();
    await waitForCondition(
      async () =>
        (await element.locator('[data-testid="settings-art-direction"]').inputValue()) ===
          "Muted harbor dusk, teal and amber." &&
        (await element.locator('[data-testid="settings-art-direction-over"]').count()) === 0,
      5_000,
      "Discard art edits restores saved Art direction and clears over-limit error",
    );
    // Clear image connection via Settings and verify linked art needs no image connection.
    await element.locator('[data-testid="settings-art-connection-clear"]').click();
    await element.locator('[data-testid="settings-art-save"]').click();
    await element
      .locator('[data-testid="settings-art-notice"]')
      .filter({ hasText: "Art settings and links saved." })
      .waitFor({ state: "visible", timeout: 15_000 });
    await waitForCampaignDetail(
      ctx,
      campaignId,
      (d) => d.campaign.imageConnectionId === null && Boolean(d.campaign.npcLinks?.[nerissaId]),
      "server campaign detail has cleared image connection and kept links",
      10_000,
    );
    detail = await readCampaignDetail(ctx, campaignId);
    assert.equal(detail.campaign.imageConnectionId, null, "imageConnectionId cleared to null");
    assert.deepEqual(detail.campaign.npcLinks, { [nerissaId]: { kind: "character", id: charA.id } });
    // Settings deleted owner state: link Bram to a card, delete the library card, reload Settings.
    const openSettingsFresh = async () => {
      await browserProof.reloadTavola(page);
      await openActiveCampaign(page, campaignId);
      await browserProof.openCampaignTab(page, "settings");
      await element.locator('[data-testid="settings-art-card"]').scrollIntoViewIfNeeded();
      await element.locator('[data-testid="settings-art-player-owner"]:not([disabled])').waitFor({
        state: "attached",
        timeout: 15_000,
      });
      await waitForCondition(
        async () =>
          element.evaluate((host, cardName) => {
            const selects =
              host.shadowRoot?.querySelectorAll('[data-testid="settings-art-npc-select"]') ?? [];
            return [...selects].some((sel) =>
              [...sel.querySelectorAll("option")].some((o) => o.textContent === cardName),
            );
          }, charA.name),
        15_000,
        "owner choices refreshed in Settings",
      );
    };
    await openSettingsFresh();
    const bramRow = () => element.locator(`[data-testid="settings-art-npc-row"][data-npc-id="${bram.id}"]`);
    await bramRow().locator('[data-testid="settings-art-npc-select"]').selectOption({ label: charTemp.name });
    await element.locator('[data-testid="settings-art-save"]').click();
    const bramTempLinkSaved = (d) =>
      d.campaign.npcLinks?.[bram.id]?.id === charTemp.id && d.campaign.imageConnectionId === null;
    await waitForCampaignDetail(
      ctx,
      campaignId,
      bramTempLinkSaved,
      "server saved Bram link to temporary card",
      15_000,
    );
    const delCard = await ctx.api(`/api/characters/${encodeURIComponent(charTemp.id)}`, { method: "DELETE" });
    const deleteTemporaryCardHttp = delCard.status === 200 || delCard.status === 204;
    assert.ok(deleteTemporaryCardHttp, `delete temporary card HTTP ${delCard.status}`);
    await openSettingsFresh();
    const expectedDeletedValue = ownerOptionValue({ kind: "character", id: charTemp.id });
    const deletedOwner = async () =>
      (await bramRow().locator('[data-testid="settings-art-npc-select"]').inputValue()) ===
      expectedDeletedValue;
    await waitForCondition(deletedOwner, 10_000, "deleted owner value still selected in Bram link select");
    const deletedSelectedLabel = await bramRow()
      .locator('[data-testid="settings-art-npc-select"]')
      .evaluate((sel) => sel.selectedOptions[0]?.textContent ?? "");
    assert.equal(deletedSelectedLabel, "Linked character (no longer in your library)");
    assert.equal(deletedSelectedLabel.includes("not on loaded page"), false);
    await bramRow().scrollIntoViewIfNeeded();
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    await capture("cp7-settings-art-deleted-owner-1440.png");
    // Restore Bram to unlinked and save cleanly.
    await bramRow().locator('[data-testid="settings-art-npc-select"]').selectOption("");
    await element.locator('[data-testid="settings-art-save"]').click();
    await waitForCampaignDetail(
      ctx,
      campaignId,
      (d) => {
        const links = d.campaign.npcLinks ?? {};
        return !(bram.id in links) && links[nerissaId]?.id === charA.id && Object.keys(links).length === 1;
      },
      "Bram unlinked after deleted-owner check",
      15_000,
    );
    // Dirty NPC unlink survives a correction head change that filters NPC out of public map while dirty.
    // Link Bram first and save so Bram is linked and introduced on current head.
    await bramRow().locator('[data-testid="settings-art-npc-select"]').selectOption({ label: charB.name });
    const expectedBramValue = ownerOptionValue({ kind: "character", id: charB.id });
    const bramSelectHoldsStaged = async () =>
      (await bramRow().locator('[data-testid="settings-art-npc-select"]').inputValue()) === expectedBramValue;
    await waitForCondition(bramSelectHoldsStaged, 5_000, "Bram select holds staged link value before save");
    await element.locator('[data-testid="settings-art-save"]').click();
    await waitForCampaignDetail(
      ctx,
      campaignId,
      (d) => d.campaign.npcLinks?.[bram.id]?.id === charB.id,
      "Bram linked to character card before dirty-unlink check",
      15_000,
    );
    // Let save settle fully in UI before staging next draft edits.
    await waitForCondition(
      async () =>
        element.evaluate((host) => {
          const root = host.shadowRoot;
          const btn = root?.querySelector('[data-testid="settings-art-save"]');
          return Boolean(
            btn &&
            !btn.disabled &&
            root
              ?.querySelector('[data-testid="settings-art-notice"]')
              ?.textContent?.includes("Art settings and links saved."),
          );
        }),
      10_000,
      "Bram link save notice shown and Save re-enabled",
    );
    // Stage explicit unlink of Bram and an Art direction edit in the mounted Settings card (dirty).
    await bramRow().locator('[data-testid="settings-art-npc-select"]').selectOption("");
    await element
      .locator('[data-testid="settings-art-direction"]')
      .fill("Staged direction during head change.");
    const settingsArtDirection = await element.locator('[data-testid="settings-art-direction"]').inputValue();
    assert.equal(settingsArtDirection, "Staged direction during head change.", "staged direction filled");
    const settingsArtDiscard = await element.locator('[data-testid="settings-art-discard"]').isVisible();
    assert.equal(settingsArtDiscard, true, "art draft dirty before head change");
    // External no-model correction makes Bram unintroduced at head while draft stays mounted and dirty.
    const beforeDirtyHead = await readCampaignDetail(ctx, campaignId);
    const dirtyCorr = await ctx.api(`/api/tavola/campaigns/${encodeURIComponent(campaignId)}/corrections`, {
      method: "POST",
      body: {
        requestId: randomUUID(),
        expectedHeadRequestId: beforeDirtyHead.progress.headRequestId,
        edits: [{ kind: "npc", id: bram.id, changes: { knownToPlayer: false } }],
      },
    });
    assert.equal(dirtyCorr.status, 200, `dirty head correction HTTP ${dirtyCorr.status}`);
    assert.equal(dirtyCorr.json?.status, "committed");
    // Refresh campaign prop in-place via sibling debug save (keeps Art card mounted and dirty).
    await element.locator('[data-testid="settings-store-raw-output"]').click();
    await element.locator('[data-testid="settings-save-store-raw-output"]').click();
    await element
      .locator('[data-testid="settings-store-raw-output-notice"]')
      .filter({ hasText: "Debug setting saved." })
      .waitFor({ state: "visible", timeout: 15_000 });
    await waitForCondition(
      async () =>
        element.evaluate((host, bramNpcId) => {
          const root = host.shadowRoot;
          const dir = root?.querySelector('[data-testid="settings-art-direction"]');
          const bramSelect = root?.querySelector(
            `[data-testid="settings-art-npc-row"][data-npc-id="${bramNpcId}"] [data-testid="settings-art-npc-select"]`,
          );
          return Boolean(
            dir &&
            dir.value === "Staged direction during head change." &&
            (bramSelect ? bramSelect.value === "" : true) &&
            root?.querySelector('[data-testid="settings-art-discard"]'),
          );
        }, bram.id),
      10_000,
      "Art card staged draft and explicit unlink kept after campaign prop refresh while dirty",
    );
    // Save: must submit explicit per-key null for Bram against latest revision, never infer others from filtered absence.
    await element.locator('[data-testid="settings-art-save"]').click();
    await element
      .locator('[data-testid="settings-art-notice"]')
      .filter({ hasText: "Art settings and links saved." })
      .waitFor({ state: "visible", timeout: 15_000 });
    await waitForCondition(
      async () => {
        const row = await readStoredDocument(ctx, "campaign", campaignId);
        if (!row) return false;
        const stored = parseStoredData(row);
        const links = stored?.npcLinks ?? {};
        return (
          !(bram.id in links) &&
          links[nerissaId]?.id === charA.id &&
          Object.keys(links).length === 1 &&
          stored.artDirection === "Staged direction during head change."
        );
      },
      15_000,
      "stored npcLinks dropped explicit Bram unlink and kept Nerissa link, staged direction saved",
    );
    // Restore main head to opening Turn and restore Debug flag and Art direction for clean continuation.
    const detailBeforeHeadRestore = await readCampaignDetail(ctx, campaignId);
    const headRestore = await ctx.api(`/api/tavola/campaigns/${encodeURIComponent(campaignId)}/head`, {
      method: "POST",
      body: {
        expectedHeadRequestId: detailBeforeHeadRestore.progress.headRequestId,
        mode: "branch",
        turnId: openingTurnId,
      },
    });
    assert.equal(headRestore.status, 200, `head restore HTTP ${headRestore.status}`);
    await openSettingsFresh();
    await element.locator('[data-testid="settings-store-raw-output"]').click();
    await element.locator('[data-testid="settings-save-store-raw-output"]').click();
    await element
      .locator('[data-testid="settings-store-raw-output-notice"]')
      .filter({ hasText: "Debug setting saved." })
      .waitFor({ state: "visible", timeout: 15_000 });
    await element
      .locator('[data-testid="settings-art-direction"]')
      .fill("Muted harbor dusk, teal and amber.");
    await element.locator('[data-testid="settings-art-save"]').click();
    await waitForCampaignDetail(
      ctx,
      campaignId,
      (d) =>
        d.progress?.headTurnId === openingTurnId &&
        d.campaign.artDirection === "Muted harbor dusk, teal and amber.",
      "main campaign head and Art direction restored after dirty-unlink check",
      15_000,
    );
    // Settings with no introduced people (head NPCs all knownToPlayer false).
    provider.setReplyOverride(({ callKind, scenario, marker }) => {
      if (marker !== "cp7-solo-quay") return undefined;
      if (callKind === "records" && scenario === "opening") {
        return JSON.stringify({
          recap: "Fog sits over a quiet mooring where no name is known.",
          usedComplication: false,
          scene: { location: "Quiet Mooring", present: ["player", "new:npc:0"] },
          npcs: [
            {
              op: "create",
              ref: "new:npc:0",
              name: "Solo Watcher",
              knownToPlayer: false,
              role: "Watcher",
              summary: "A silent figure by the lock.",
              want: "Watch the quay.",
              nextAction: "Keep still.",
            },
          ],
          quests: [],
          facts: [],
          pressures: [],
          suggestions: [{ kind: "do", text: "Look at the quay." }],
        });
      }
      if (callKind === "narrator" && scenario === "opening") {
        return "Fog hangs over a quiet mooring. One lantern burns low beside an empty bollard.";
      }
      return undefined;
    });
    await browserProof.backToCampaigns(page);
    // The Narrator connection is picked explicitly; the staged automatic-painting default stays Off.
    await browserProof.newCampaignViaUi(page);
    await browserProof.fillSetupFields(page, {
      title: "The Solo Quay Watch",
      premise: "A quiet mooring under fog.",
      tone: "watchful quiet",
      writingDirections: "Keep prose plain.",
      playerName: "Mara",
      playerDescription: "A ferry pilot.",
      contentBoundaries: "No graphic harm.",
      storyPitch: "A lone mooring story. [tavola-scripted:cp7-solo-quay]",
    });
    await selectNarratorViaSetupPicker(page, element);
    const soloCampaignSetupStart = async () =>
      !(await element.locator('[data-testid="setup-start"]').isDisabled());
    await waitForCondition(soloCampaignSetupStart, 20_000, "Solo campaign Setup Start enabled");
    const soloStarted = await browserProof.startTypedCampaignViaUi(page);
    const soloCampaignId = soloStarted.createBody.campaign.id;
    const soloOpeningTurnId = soloStarted.openingBody.turnId;
    const soloDetail = await waitForCampaignDetail(
      ctx,
      soloCampaignId,
      (d) => d.progress?.headTurnId === soloOpeningTurnId && d.progress?.inflightJobId === null,
      "Solo opening committed",
      45_000,
    );
    provider.clearReplyOverride();
    const soloCampaignHeadHas = (soloDetail.headTurn?.stateAfter?.npcs ?? []).every(
      (npc) => npc.knownToPlayer === false,
    );
    assert.ok(soloCampaignHeadHas, "solo campaign head has no introduced people");
    await browserProof.openCampaignTab(page, "settings");
    await element.locator('[data-testid="settings-art-card"]').scrollIntoViewIfNeeded();
    await element
      .locator('[data-testid="settings-art-npc-empty"]')
      .waitFor({ state: "visible", timeout: 15_000 });
    const settingsArtNpcEmpty = (
      (await element.locator('[data-testid="settings-art-npc-empty"]').textContent()) ?? ""
    ).trim();
    assert.equal(settingsArtNpcEmpty, "No people have been introduced yet.");
    assert.equal(await element.locator('[data-testid="settings-art-npc-row"]').count(), 0);
    const settingsArtCard2 = (
      await element.locator('[data-testid="settings-art-card"]').textContent()
    )?.includes("Solo Watcher");
    assert.equal(settingsArtCard2, false);
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    await capture("cp7-settings-art-no-introduced-people-1440.png");
    // Back to main campaign Play: linked sprite/avatar art appears with imageConnectionId null and no model calls.
    watchConsole = true;
    await openActiveCampaign(page, campaignId);
    const playReader = async () =>
      (await element.locator(".play-ui .dock").first().getAttribute("data-reader-ready")) === "true";
    await waitForCondition(playReader, 15_000, "Play reader ready after linking and Settings state checks");
    const callsBeforeArtReads = provider.totalCalls();
    const artRouteResponse = await ctx.api(
      `/api/tavola/campaigns/${encodeURIComponent(campaignId)}/art?turnId=${encodeURIComponent(openingTurnId)}`,
    );
    // Minimum /art read: the linked sprite URL feeds the Part 6 admin media <img>
    // proof. Source priority, hidden-link and response-shape semantics are pinned
    // by tests/art-host.test.mjs.
    assert.equal(provider.totalCalls(), callsBeforeArtReads, "art reads make zero provider calls");
    const linkedSpriteUrl = artRouteResponse.json.portraits[nerissaId].urls[0];
    await openHereDrawer(page, element, openingTurnId);
    const herePanel = element.locator('[data-testid="here-now-panel"]');
    const nerissaBlock = herePanel.locator(`[data-person-id="${nerissaId}"]`);
    const bramBlock = herePanel.locator(`[data-person-id="${bram.id}"]`);
    await waitForCondition(
      async () =>
        nerissaBlock.evaluate((block) => {
          const img = block.querySelector(".avatar img");
          const btn = block.querySelector("button.figure-open");
          return Boolean(
            img &&
            img.complete &&
            img.naturalWidth > 0 &&
            btn &&
            btn.getAttribute("data-image-loaded") === "true",
          );
        }),
      15_000,
      "linked NPC portrait loaded in Here & Now",
    );
    assert.equal(await bramBlock.locator("img").count(), 0, "original unlinked NPC has no image");
    const unlinkedFigureButtons = await bramBlock.locator("button.figure-open").count();
    assert.equal(unlinkedFigureButtons, 0, "original unlinked NPC has no figure button");
    const originalUnlinkedNpcName = (await bramBlock.textContent())?.includes(bram.name);
    assert.ok(originalUnlinkedNpcName, "original unlinked NPC name shown as text");
    assert.ok((await nerissaBlock.textContent())?.includes(nerissa.name));
    // Player persona portrait shown in Here & Now header block.
    const playerPersonaPortraitLoaded = async () =>
      element
        .locator('[data-testid="here-player-portrait"] img')
        .evaluateAll((imgs) => imgs.some((img) => img.complete && img.naturalWidth > 0));
    await waitForCondition(playerPersonaPortraitLoaded, 10_000, "player persona portrait loaded");
    await capture("cp7-linked-art-no-connection-1440.png");
    // Person portrait click opens figure lightbox over drawer with inert containment and focus restore.
    await nerissaBlock.locator("button.figure-open").click();
    const lightbox = element.locator('[data-testid="art-lightbox"]');
    await lightbox.waitFor({ state: "visible", timeout: 10_000 });
    const lightboxPortraitLoaded = async () =>
      lightbox.locator("img").evaluate((img) => img.complete && img.naturalWidth > 0);
    await waitForCondition(lightboxPortraitLoaded, 10_000, "lightbox portrait loaded");
    assert.equal(
      await element.evaluate((host) => {
        const drawer = host.shadowRoot?.querySelector('[data-testid="play-drawer"]');
        return Boolean(drawer && drawer.inert);
      }),
      true,
      "drawer behind lightbox is inert",
    );
    for (let i = 0; i < 5; i += 1) {
      await page.keyboard.press("Tab");
      const insideLightbox = await element.evaluate((host) => {
        const root = host.shadowRoot;
        return Boolean(root?.querySelector('[data-testid="art-lightbox"]')?.contains(root.activeElement));
      });
      assert.equal(insideLightbox, true, "Tab stays inside lightbox over drawer");
    }
    await page.keyboard.press("Escape");
    await lightbox.waitFor({ state: "detached", timeout: 10_000 });
    await herePanel.waitFor({ state: "visible", timeout: 10_000 });
    const focusBackOnTrigger = await element.evaluate((host) => {
      const active = host.shadowRoot?.activeElement;
      return Boolean(active?.classList.contains("figure-open"));
    });
    assert.equal(focusBackOnTrigger, true, "focus restored to portrait trigger after lightbox Escape");
    await closeModalIfOpen(page, "play-drawer", "drawer-close");
    // Non-vacuous baseline: presence chips and margin rows render linked portraits before failures.
    await waitForCondition(
      async () =>
        element.evaluate((host, name) => {
          const root = host.shadowRoot;
          const chips = [...(root?.querySelectorAll(".presence-chip") ?? [])].filter((c) =>
            c.textContent?.includes(name),
          );
          const rows = [...(root?.querySelectorAll(".who-row") ?? [])].filter((r) =>
            r.textContent?.includes(name),
          );
          return (
            chips.length >= 1 &&
            chips.every((c) => {
              const img = c.querySelector("img");
              return Boolean(img && img.complete && img.naturalWidth > 0);
            }) &&
            rows.length >= 1 &&
            rows.every((r) => {
              const img = r.querySelector("img");
              const av = r.querySelector(".avatar");
              if (!img || !av || !img.complete || img.naturalWidth <= 0) return false;
              const rect = av.getBoundingClientRect();
              return rect.width === 60 && rect.height === 60;
            })
          );
        }, nerissa.name),
      15_000,
      "baseline presence chip and margin portraits loaded before image-error phases",
    );
    const marginBaseline = await element.evaluate((host, name) => {
      const root = host.shadowRoot;
      const rows = [...(root?.querySelectorAll(".who-row") ?? [])].filter((r) =>
        r.textContent?.includes(name),
      );
      const av = rows[0]?.querySelector(".avatar");
      return {
        marginRowCount: rows.length,
        avatarRadius: av ? getComputedStyle(av).borderRadius : "",
        marginBadges: rows.reduce((n, r) => n + r.querySelectorAll(".art-open-badge").length, 0),
      };
    }, nerissa.name);
    // Gate above proves 60x60 boxes; these pin round shape and no lightbox trigger on margin rows.
    assert.equal(marginBaseline.avatarRadius, "50%", "margin face border-radius 50% (circle not oval)");
    assert.equal(marginBaseline.marginBadges, 0, "margin who-row carries no open badge");
    ctx.assertions?.record("cp7_art.settings_links", "pass");

    // Part 3: Image-error fallback (sprite fails -> avatar; both fail -> no image and no button).
    // Disable browser HTTP cache so phase 1/2 cached image successes are not replayed from cache.
    const cdpSession = await cp7Context.newCDPSession(page);
    await cdpSession.send("Network.setCacheDisabled", { cacheDisabled: true });
    let blockSprite = false;
    let blockAvatar = false;
    let slowSpriteAbortMs = 0;
    const spritePrefix = `/api/sprites/${charA.id}/`;
    const avatarPathname = new URL(charA.avatarPath, ctx.engineBase).pathname;
    await page.route("**/*", async (route) => {
      const pathname = new URL(route.request().url()).pathname;
      if (blockSprite && pathname.startsWith(spritePrefix)) {
        if (slowSpriteAbortMs > 0) await delay(slowSpriteAbortMs);
        await route.abort("failed");
        return;
      }
      if (blockAvatar && pathname === avatarPathname) {
        await route.abort("failed");
        return;
      }
      await route.continue();
    });
    watchConsole = false;
    // Full reload clears the renderer in-memory image cache as well as component state.
    const freshPlay = async () => {
      await browserProof.reloadTavola(page);
      await openActiveCampaign(page, campaignId);
      const playReaderReadyAfter = async () =>
        (await element.locator(".play-ui .dock").first().getAttribute("data-reader-ready")) === "true";
      await waitForCondition(playReaderReadyAfter, 20_000, "Play reader ready after reload");
    };
    blockSprite = true;
    await freshPlay();
    await openHereDrawer(page, element, openingTurnId);
    const herePanelFresh = element.locator('[data-testid="here-now-panel"]');
    const nerissaFresh = herePanelFresh.locator(`[data-person-id="${nerissaId}"]`);
    await waitForCondition(
      async () =>
        nerissaFresh.evaluate((block, avatarPath) => {
          const img = block.querySelector(".avatar img");
          return Boolean(
            img && img.complete && img.naturalWidth > 0 && img.getAttribute("src") === avatarPath,
          );
        }, charA.avatarPath),
      15_000,
      "image error on sprite URL falls back to avatar URL",
    );
    const loadedPortraitTriggerIs = await nerissaFresh.locator("button.figure-open").getAttribute("tabindex");
    assert.equal(loadedPortraitTriggerIs, "0", "loaded portrait trigger is tabbable (tabIndex 0)");
    await capture("cp7-image-error-fallback-avatar-1440.png");
    // Fallback-trigger lightbox: starts on currently shown avatar (never dead sprite), and still shows
    // honest no-image fallback when its remaining candidate also fails.
    await nerissaFresh.locator("button.figure-open").click();
    await lightbox.waitFor({ state: "attached", timeout: 10_000 });
    assert.equal(
      await lightbox.locator('[data-testid="art-lightbox-img"]').getAttribute("src"),
      charA.avatarPath,
      "lightbox opens directly on trigger active avatar URL rather than failed sprite",
    );
    const fallbackLightboxAvatarImage = async () =>
      lightbox
        .locator('[data-testid="art-lightbox-img"]')
        .evaluate((img) => img.complete && img.naturalWidth > 0);
    await waitForCondition(fallbackLightboxAvatarImage, 10_000, "fallback lightbox avatar image loaded");
    await capture("cp7-fallback-trigger-lightbox-avatar-1440.png");
    blockAvatar = true;
    // Cache-busting query forces a real network request past Blink's in-memory image cache; route matches pathname.
    await lightbox.locator('[data-testid="art-lightbox-img"]').evaluate((img) => {
      const base = (img.getAttribute("src") || "").split("?")[0];
      img.src = `${base}?cp7-reload=${Date.now()}`;
    });
    await element
      .locator('[data-testid="art-lightbox-missing"]')
      .waitFor({ state: "visible", timeout: 10_000 });
    const lightboxRendersNoImg = await lightbox.locator("img").count();
    assert.equal(lightboxRendersNoImg, 0, "lightbox renders no <img> once all candidates failed");
    const artLightboxMissing = (
      (await element.locator('[data-testid="art-lightbox-missing"]').textContent()) ?? ""
    ).trim();
    assert.equal(artLightboxMissing, "Image unavailable.");
    await capture("cp7-lightbox-honest-missing-1440.png");
    await page.keyboard.press("Escape");
    await lightbox.waitFor({ state: "detached", timeout: 10_000 });
    blockAvatar = false;
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    // Focused-trigger failure phase: slow sprite abort keeps button present so it can be focused before load;
    // trigger is non-tabbable before load, and when focused trigger unmounts focus moves to person heading.
    blockAvatar = true;
    slowSpriteAbortMs = 4_000;
    await freshPlay();
    await openHereDrawer(page, element, openingTurnId);
    const slowFocusBtn = element
      .locator('[data-testid="here-now-panel"]')
      .locator(`[data-person-id="${nerissaId}"]`)
      .locator("button.figure-open")
      .first();
    await slowFocusBtn.waitFor({ state: "attached", timeout: 6_000 });
    assert.equal(await slowFocusBtn.getAttribute("tabindex"), "-1", "trigger non-tabbable before image load");
    assert.equal(await slowFocusBtn.getAttribute("data-image-loaded"), "false");
    await slowFocusBtn.evaluate((node) => node.focus({ preventScroll: true }));
    assert.equal(
      await element.evaluate((host) =>
        Boolean(host.shadowRoot?.activeElement?.classList.contains("figure-open")),
      ),
      true,
      "trigger received programmatic focus while loading",
    );
    await waitForCondition(
      async () =>
        element.evaluate((host, npcId) => {
          const root = host.shadowRoot;
          const block = root?.querySelector(`[data-testid="here-now-panel"] [data-person-id="${npcId}"]`);
          if (!block) return false;
          const gone = block.querySelectorAll("button.figure-open, .avatar, img").length === 0;
          const h4 = block.querySelector("h4");
          return gone && Boolean(h4 && root.activeElement === h4);
        }, nerissaId),
      15_000,
      "focused failing portrait trigger unmounted and focus moved deliberately to person heading",
    );
    assert.equal(
      await element.evaluate((host) => {
        const drawer = host.shadowRoot?.querySelector('[data-testid="play-drawer"]');
        return Boolean(drawer && !drawer.inert);
      }),
      true,
      "focus after trigger unmount stays in live non-inert drawer",
    );
    slowSpriteAbortMs = 0;
    await freshPlay();
    await openHereDrawer(page, element, openingTurnId);
    const nerissaFailed = element
      .locator('[data-testid="here-now-panel"]')
      .locator(`[data-person-id="${nerissaId}"]`);
    try {
      await waitForCondition(
        async () => (await nerissaFailed.locator("img, button.figure-open").count()) === 0,
        15_000,
        "when all image URLs fail, portrait and whole trigger unmount leaving no image or button",
      );
    } catch (error) {
      const html = await nerissaFailed.evaluate((node) => node.innerHTML.slice(0, 600)).catch(String);
      throw new Error(`all-failed portrait still rendered: ${html}`, { cause: error });
    }
    assert.ok((await nerissaFailed.textContent())?.includes(nerissa.name), "name stays after image failures");
    const fallbackNoButtonCheck = await element.evaluate((host) => {
      const root = host.shadowRoot;
      return {
        personFigureOpen: root.querySelectorAll(
          '[data-testid="here-now-panel"] [data-person-id] button.figure-open',
        ).length,
        personImgs: root.querySelectorAll('[data-testid="here-now-panel"] [data-person-id] img').length,
        monoCount: root.querySelectorAll(".play-ui .mono").length,
      };
    });
    assert.deepEqual(fallbackNoButtonCheck, { personFigureOpen: 0, personImgs: 0, monoCount: 0 });
    await capture("cp7-image-error-fallback-none-1440.png");
    // All-URLs-fail across chips and margin too: no image or avatar box remains anywhere in stream or margin.
    await closeModalIfOpen(page, "play-drawer", "drawer-close");
    await element
      .locator(".presence-chip")
      .filter({ hasText: nerissa.name })
      .first()
      .scrollIntoViewIfNeeded()
      .catch(() => undefined);
    await waitForCondition(
      async () =>
        element.evaluate((host, name) => {
          const root = host.shadowRoot;
          const ui = root?.querySelector(".play-ui");
          if (!ui) return false;
          const chips = [...ui.querySelectorAll(".presence-chip")].filter((c) =>
            c.textContent?.includes(name),
          );
          const rows = [...ui.querySelectorAll(".who-row")].filter((r) => r.textContent?.includes(name));
          const chipsClean =
            chips.length >= 1 && chips.every((c) => c.querySelectorAll("img, .avatar").length === 0);
          const rowsClean =
            rows.length >= 1 && rows.every((r) => r.querySelectorAll("img, .avatar").length === 0);
          return chipsClean && rowsClean && ui.querySelectorAll("img").length === 0;
        }, nerissa.name),
      15_000,
      "presence chips, margin rows, and main stream all drop failed portraits and keep names",
    );
    const allFailStreamSnapshot = await element.evaluate((host, name) => {
      const ui = host.shadowRoot?.querySelector(".play-ui");
      const rows = [...(ui?.querySelectorAll(".who-row") ?? [])].filter((r) => r.textContent?.includes(name));
      return {
        totalImgsInPlayUi: ui?.querySelectorAll("img").length ?? -1,
        marginRowCount: rows.length,
        marginRowImgs: rows.reduce((n, r) => n + r.querySelectorAll("img").length, 0),
        textKept: rows.every((r) => r.textContent?.includes(name)),
      };
    }, nerissa.name);
    assert.deepEqual(allFailStreamSnapshot, {
      totalImgsInPlayUi: 0,
      marginRowCount: marginBaseline.marginRowCount,
      marginRowImgs: 0,
      textKept: true,
    });
    await capture("cp7-image-error-fallback-none-chips-margin-1440.png");
    blockSprite = false;
    blockAvatar = false;
    await page.unroute("**/*");
    await cdpSession.send("Network.setCacheDisabled", { cacheDisabled: false }).catch(() => undefined);
    await cdpSession.detach().catch(() => undefined);
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    // Also check an unlinked original NPC (Bram) in margin/presence on desktop.
    await closeModalIfOpen(page, "play-drawer", "drawer-close");
    await browserProof.openCampaignTab(page, "people");
    await browserProof.openCampaignTab(page, "play");
    ctx.assertions?.record("cp7_art.image_fallback", "pass");

    // Part 4: Art Off -> zero images, zero initials, zero figure-open triggers, complete words-only view.
    await openLook(page, element);
    await element.locator('[data-testid="art-off"]').click();
    const artOffApplied = async () => (await element.locator(".play-ui").getAttribute("data-art")) === "off";
    await waitForCondition(artOffApplied, 5_000, "Art Off applied");
    await element.locator('[data-testid="drawer-close"]').click();
    await element.locator('[data-testid="play-drawer"]').waitFor({ state: "detached", timeout: 10_000 });
    await openHereDrawer(page, element, openingTurnId);
    const artOffSnapshot = await element.evaluate((host) => {
      const root = host.shadowRoot;
      const ui = root.querySelector(".play-ui");
      const allPortraitTriggers = [...ui.querySelectorAll("button.figure-open, .figure-open")];
      return {
        dataArt: ui.getAttribute("data-art"),
        imgCount: ui.querySelectorAll("img").length,
        figureOpenCount: ui.querySelectorAll("button.figure-open").length,
        avatarCount: ui.querySelectorAll(".avatar").length,
        monoCount: ui.querySelectorAll(".mono").length,
        badgeCount: ui.querySelectorAll(".art-open-badge").length,
        voiceFaceCount: ui.querySelectorAll(".voice-face").length,
        hereText: root.querySelector('[data-testid="here-now-panel"]')?.textContent ?? "",
        invisiblePortraitFocusables: allPortraitTriggers.length,
      };
    });
    assert.equal(artOffSnapshot.dataArt, "off");
    assert.equal(artOffSnapshot.imgCount, 0, "Art Off has zero images in .play-ui");
    assert.equal(artOffSnapshot.figureOpenCount, 0, "Art Off leaves no figure-open button");
    assert.equal(artOffSnapshot.avatarCount, 0, "Art Off has no avatar boxes");
    assert.equal(artOffSnapshot.monoCount, 0, "Art Off has no initials boxes");
    assert.equal(artOffSnapshot.invisiblePortraitFocusables, 0, "no invisible portrait trigger in tab order");
    assert.equal(artOffSnapshot.badgeCount, 0, "Art Off removes every open badge");
    assert.equal(artOffSnapshot.voiceFaceCount, 0, "Art Off removes every speaker face");
    assert.ok(artOffSnapshot.hereText.includes(nerissa.name), "words-only Here & Now keeps names");
    assert.ok(artOffSnapshot.hereText.includes(bram.name));
    // Tab walk never focuses a figure-open or zero-rect image trigger under Art Off.
    for (let i = 0; i < 25; i += 1) {
      await page.keyboard.press("Tab");
      const activeOk = await element.evaluate((host) => {
        const active = host.shadowRoot?.activeElement;
        if (!active) return true;
        if (active.classList.contains("figure-open")) return false;
        return active.getClientRects().length > 0;
      });
      assert.equal(
        activeOk,
        true,
        `Art Off Tab press ${i + 1} never lands on empty/invisible portrait control`,
      );
    }
    await capture("cp7-art-off-1440.png");
    // Turn Art back On on desktop for explicit assignment and place tests.
    await closeModalIfOpen(page, "play-drawer", "drawer-close");
    await openLook(page, element);
    await element.locator('[data-testid="art-on"]').click();
    const artTurnedBackOn = async () => (await element.locator(".play-ui").getAttribute("data-art")) === "on";
    await waitForCondition(artTurnedBackOn, 5_000, "Art turned back on");
    await element.locator('[data-testid="drawer-close"]').click();
    await element.locator('[data-testid="play-drawer"]').waitFor({ state: "detached", timeout: 10_000 });
    ctx.assertions?.record("cp7_art.art_off", "pass");

    // Part 5: Explicit assignment priority and cross-line place reuse (seed art records while Engine stopped).
    provider.setReplyOverride(({ callKind, marker }) => {
      if (marker !== "cp7-lantern-line-a" && marker !== "cp7-lantern-line-b") return undefined;
      if (callKind === "decision") return JSON.stringify({ check: null });
      if (callKind === "narrator") {
        return 'Lantern light pools on wet boards as you cross the hall.\n\nNerissa Vale turns from the brass lantern. "This room remembers every bargain," she says.\n\nA voice by the door answers, "Keep your lantern low." You murmur under your breath, "We sail at dawn."';
      }
      if (callKind === "records") {
        return JSON.stringify({
          recap:
            marker === "cp7-lantern-line-a"
              ? "Crossed into the Lantern Hall."
              : "Returned to the Lantern Hall on another line.",
          usedComplication: false,
          scene: {
            location: marker === "cp7-lantern-line-a" ? PLACE_LOCATION_A : PLACE_LOCATION_B,
            present: [nerissaId, hiddenNpcId, "player"],
          },
          npcs: [],
          quests: [],
          facts: [],
          pressures: [],
          suggestions: [],
        });
      }
      return undefined;
    });
    const actAText = `Walk to the Lantern Hall with Nerissa. ${MARKER_LANTERN_LINE_A}`;
    await browserProof.sendActViaUi(page, { kind: "say", text: actAText });
    await browserProof.waitForPlayAction(page, "Walk to the Lantern Hall", 40_000);
    const afterA1 = await waitForCampaignDetail(
      ctx,
      campaignId,
      (d) => d.progress?.nodeCount >= 2 && d.progress?.inflightJobId === null,
      "Line A act 1 in Lantern Hall",
      40_000,
    );
    const lineATurnId = afterA1.progress.headTurnId;
    // Branch a second line from opening Turn A: POST /lines sets activeLineId and moves head to fork.
    const detailBeforeLine = await readCampaignDetail(ctx, campaignId);
    const lineCreate = await ctx.api(`/api/tavola/campaigns/${encodeURIComponent(campaignId)}/lines`, {
      method: "POST",
      body: {
        name: "Lantern Line B",
        fromTurnId: openingTurnId,
        expectedHeadRequestId: detailBeforeLine.progress.headRequestId,
      },
    });
    const createOk = lineCreate.status;
    assert.equal(createOk, 200, `line B create HTTP ${lineCreate.status}: ${lineCreate.text.slice(0, 200)}`);
    const lineB = lineCreate.json?.line ?? lineCreate.json?.lines?.find((l) => l.name === "Lantern Line B");
    assert.ok(lineB?.id, "line B id returned");
    assert.equal(lineCreate.json?.activeLineId, lineB.id, "line B becomes active line");
    const detailOnLineB = await readCampaignDetail(ctx, campaignId);
    assert.equal(detailOnLineB.progress?.activeLineId, lineB.id, "stored active line is line B");
    const lineBHeadStarts = detailOnLineB.progress?.headTurnId;
    assert.equal(lineBHeadStarts, openingTurnId, "line B head starts at fork opening Turn");
    // Seed portrait assignment on npc:1 at lineATurnId, place painting for PLACE_KEY, raw link on hidden NPC.
    // The 120x200 three-quarter figure at openingTurnId is Nerissa's face on opening+line B chains and
    // leads her lightbox figureUrls; inserted first so the line A portrait still wins on its own line.
    const portraitAssetId = randomUUID();
    const placeAssetId = randomUUID();
    const hiddenPortraitAssetId = randomUUID();
    const figureAssetId = randomUUID();
    const portraitAssetPath = campaignArtFilePath(campaignId, portraitAssetId, "image/png");
    const placeAssetPath = campaignArtFilePath(campaignId, placeAssetId, "image/png");
    const hiddenPortraitAssetPath = campaignArtFilePath(campaignId, hiddenPortraitAssetId, "image/png");
    const figureAssetPath = campaignArtFilePath(campaignId, figureAssetId, "image/png");
    const FIGURE_NATURAL = { width: 120, height: 200 };
    // Engine file-table writes are debounced in memory before reaching shard files.
    // Confirm on-disk rows include the line create and latest revision before force-stopping Engine.
    const campaignUuid = campaignId.slice(campaignId.lastIndexOf(":") + 1);
    const progressRowId = `tavola:progress:${campaignUuid}`;
    const serverBeforeOffline = await readCampaignDetail(ctx, campaignId);
    await waitForCondition(
      async () => {
        const rows = await readStoredRowsRaw(ctx.storedDocumentsDir);
        const progRow = rows.find((entry) => entry?.id === progressRowId && entry?.kind === "progress");
        const campRow = rows.find((entry) => entry?.id === campaignId && entry?.kind === "campaign");
        if (!progRow || !campRow) return false;
        const pd = typeof progRow.data === "string" ? JSON.parse(progRow.data) : progRow.data;
        return (
          progRow.revision >= 0 &&
          pd?.activeLineId === lineB.id &&
          pd?.headTurnId === openingTurnId &&
          Array.isArray(pd?.lines) &&
          pd.lines.some((entry) => entry?.id === lineB.id) &&
          campRow.revision === serverBeforeOffline.revision
        );
      },
      15_000,
      "on-disk Progress and Campaign rows flushed before offline stop",
    );
    watchConsole = false;
    await stopEngineForOfflineWork(ctx);
    // Full-body sprite joins only now, after Part 3 fallback phases, to preserve candidate order.
    await writeCharacterSprite(ctx, charA.id, "full_neutral.png");
    for (const [relPath, png] of [
      [portraitAssetPath, makeTestPng(100, 140, [160, 60, 80])],
      [placeAssetPath, makeTestPng(320, 180, [120, 88, 42])],
      [hiddenPortraitAssetPath, makeTestPng(110, 150, [90, 120, 200])],
      [figureAssetPath, makeTestPng(FIGURE_NATURAL.width, FIGURE_NATURAL.height, [70, 130, 90])],
    ]) {
      const full = path.join(ctx.workDir, "data", "package-data", "tavola", ...relPath.split("/"));
      await mkdir(path.dirname(full), { recursive: true });
      await writeFile(full, Buffer.from(png));
    }
    await updateCampaignShardOnDisk(ctx, campaignId, (draft) => ({
      ...draft,
      art: {
        assets: [
          {
            id: portraitAssetId,
            kind: "portrait",
            path: portraitAssetPath,
            mime: "image/png",
            width: 100,
            height: 140,
            sourceTurnId: lineATurnId,
          },
          {
            id: figureAssetId,
            kind: "figure",
            framing: "three-quarter",
            path: figureAssetPath,
            mime: "image/png",
            width: FIGURE_NATURAL.width,
            height: FIGURE_NATURAL.height,
            sourceTurnId: openingTurnId,
          },
          {
            id: placeAssetId,
            kind: "place",
            path: placeAssetPath,
            mime: "image/png",
            width: 320,
            height: 180,
            sourceTurnId: lineATurnId,
          },
          {
            id: hiddenPortraitAssetId,
            kind: "portrait",
            path: hiddenPortraitAssetPath,
            mime: "image/png",
            width: 110,
            height: 150,
            sourceTurnId: openingTurnId,
          },
        ],
        assignments: [
          { assetId: figureAssetId, target: { kind: "person", id: nerissaId }, atTurnId: openingTurnId },
          {
            assetId: portraitAssetId,
            target: { kind: "person", id: nerissaId },
            atTurnId: lineATurnId,
          },
          { assetId: placeAssetId, target: { kind: "place", placeKey: PLACE_KEY }, atTurnId: lineATurnId },
          {
            assetId: hiddenPortraitAssetId,
            target: { kind: "person", id: hiddenNpcId },
            atTurnId: openingTurnId,
          },
        ],
      },
      npcLinks: { ...draft.npcLinks, [hiddenNpcId]: { kind: "character", id: charB.id } },
    }));
    await respawnEngine(ctx);
    engineInAdminMode = false;
    // Public hidden-link projection is pinned by tests/art-host.test.mjs
    // ("npcLinks stay hidden in public responses until introduction").
    // Source priority and ancestry are pinned by tests/art-host.test.mjs; offline seeding is verified
    // end-to-end through the place painting banner and correction-head drawer.
    // Earlier-Turn source resolution is pinned by tests/art-host.test.mjs
    // (source priority and sourceTurnId ancestry).
    // Write line B Turn at same normalized place on the other line via UI (line B already active).
    await browserProof.reloadTavola(page);
    await openActiveCampaign(page, campaignId);
    const lineBLivePage = async () =>
      (await element.locator(".play-ui .dock").getAttribute("data-reader-ready")) === "true";
    await waitForCondition(lineBLivePage, 20_000, "line B live page ready");
    const beforeWrite = await readCampaignDetail(ctx, campaignId);
    assert.equal(beforeWrite.progress.activeLineId, lineB.id, "line B is active line before act");
    assert.equal(beforeWrite.progress.headTurnId, openingTurnId, "line B starts from opening fork");
    await browserProof.sendActViaUi(page, {
      kind: "say",
      text: `Enter the lantern hall from the quay. ${MARKER_LANTERN_LINE_B}`,
    });
    await browserProof.waitForPlayAction(page, "Enter the lantern hall from the quay", 40_000);
    const afterLineB = await waitForCampaignDetail(
      ctx,
      campaignId,
      (d) =>
        d.progress?.headTurnId !== openingTurnId &&
        d.progress?.inflightJobId === null &&
        d.progress?.nodeCount >= 3 &&
        d.progress?.activeLineId === lineB.id,
      "line B Turn written in same place",
      45_000,
    );
    const lineBTurnId = afterLineB.progress.headTurnId;
    assert.equal(placeKeyForLocation(afterLineB.headTurn?.stateAfter?.scene?.location), PLACE_KEY);
    // Cross-line place reuse is verified visually below and in the Part 6 admin proof; /art place-route
    // ancestry rules are pinned by tests/art-host.test.mjs.
    // Play shows scene heading painting banner for line B and no portrait assignment from line A for npc:1 on line B.
    await browserProof.reloadTavola(page);
    await openActiveCampaign(page, campaignId);
    const lineBReaderReady = async () =>
      (await element.locator(".play-ui .dock").getAttribute("data-reader-ready")) === "true";
    await waitForCondition(lineBReaderReady, 20_000, "line B reader ready for painting display");
    const banner = element.locator('[data-testid="scene-art-feature"]');
    await banner.waitFor({ state: "visible", timeout: 20_000 });
    const placePaintingBannerImage = async () =>
      banner.locator("img").evaluate((img) => img.complete && img.naturalWidth > 0);
    await waitForCondition(placePaintingBannerImage, 15_000, "place painting banner image loaded in browser");
    const nonOverlap = await banner.evaluate((node) => {
      const root = node.getRootNode();
      const br = node.getBoundingClientRect();
      const proseRects = [...root.querySelectorAll(".play-ui .prose")].map((p) => p.getBoundingClientRect());
      return proseRects.every(
        (pr) =>
          br.bottom <= pr.top + 1 || br.top >= pr.bottom - 1 || br.right <= pr.left || br.left >= pr.right,
      );
    });
    assert.equal(nonOverlap, true, "scene painting banner never covers prose");
    const scenePaintingCarriesAria = await banner.locator('.art-open-badge[aria-hidden="true"]').count();
    assert.equal(scenePaintingCarriesAria, 1, "scene painting carries aria-hidden open badge");
    // Line B portrait source (sprite, not the line A assignment) is pinned by art-host tests.
    // Lightbox open from scene banner + Escape focus restore.
    await banner.scrollIntoViewIfNeeded();
    await capture("cp7-cross-line-place-desktop-1440.png");
    await banner.click();
    await lightbox.waitFor({ state: "visible", timeout: 10_000 });
    const sceneLightboxPaintingLoaded = async () =>
      lightbox.locator("img").evaluate((img) => img.complete && img.naturalWidth > 0);
    await waitForCondition(sceneLightboxPaintingLoaded, 10_000, "scene lightbox painting loaded");
    await waitModalSettled(element, "art-lightbox");
    await capture("cp7-scene-lightbox-desktop-1440.png");
    await page.keyboard.press("Escape");
    await lightbox.waitFor({ state: "detached", timeout: 10_000 });
    const escFocus = async () =>
      element.evaluate(
        (host) => host.shadowRoot?.activeElement?.getAttribute("data-testid") === "scene-art-feature",
      );
    await waitForCondition(escFocus, 5_000, "scene lightbox Escape restores focus to scene painting banner");
    // Speaker faces beside attributed ready speaker labels (desktop): real ensured labels from speaker model.
    const lineBStorySelector = `article[data-turn-id="${lineBTurnId}"] .prose .tavola-story`;
    const plainBaseline = await element.evaluate((host, sel) => {
      const story = host.shadowRoot?.querySelector(sel);
      if (!story) return null;
      const ps = [...story.querySelectorAll("p")];
      return {
        html: story.innerHTML,
        texts: ps.map((p) => p.textContent ?? ""),
        italics: ps.map((p) => [...p.querySelectorAll("em")].map((e) => e.textContent ?? "")),
      };
    }, lineBStorySelector);
    assert.ok(plainBaseline && plainBaseline.texts.length > 0, "line B plain prose baseline captured");
    const detailForSpeakerOn = await readCampaignDetail(ctx, campaignId);
    const speakerOnPatch = await ctx.api(`/api/tavola/campaigns/${encodeURIComponent(campaignId)}`, {
      method: "PATCH",
      body: {
        speakerConnectionId: ctx.scriptedConnection.id,
        expectedRevision: detailForSpeakerOn.revision,
      },
    });
    assert.equal(speakerOnPatch.status, 200, `enable speaker labels HTTP ${speakerOnPatch.status}`);
    provider.setSpeakerReply((messages) => {
      const list = Array.isArray(messages) ? messages : [];
      const userMsg = [...list].reverse().find((m) => m?.role === "user");
      const raw = userMsg?.content;
      const text =
        typeof raw === "string"
          ? raw
          : Array.isArray(raw)
            ? raw.map((part) => (typeof part === "string" ? part : (part?.text ?? ""))).join("\n")
            : "";
      const qs = [...new Set([...text.matchAll(/\u27E6q(\d+)\u27E7/gu)].map((m) => Number(m[1])))].sort(
        (a, b) => a - b,
      );
      return qs
        .map((q) => {
          const token = q === 1 ? nerissaId : q === 3 ? "you" : "unknown";
          return `q${q}: ${token}, neutral`;
        })
        .join("\n");
    });
    await browserProof.reloadTavola(page);
    await openActiveCampaign(page, campaignId);
    const playReaderReadyFor = async () =>
      (await element.locator(".play-ui .dock").first().getAttribute("data-reader-ready")) === "true";
    await waitForCondition(playReaderReadyFor, 20_000, "Play reader ready for speaker face proof");
    await waitForCondition(
      async () =>
        element.evaluate((host, sel) => {
          const story = host.shadowRoot?.querySelector(sel);
          if (!story) return false;
          const nameLine = story.querySelector("[data-testid^='speaker-nameline-']");
          return (
            story.querySelectorAll("[data-testid^='speaker-label-q']").length === 3 &&
            (nameLine?.textContent ?? "").trim() === "Nerissa Vale" &&
            !(story.textContent ?? "").includes("Not sure")
          );
        }, lineBStorySelector),
      30_000,
      "ready labels render quote-word links and the Nerissa name line with no neutral label prose",
    );
    // Minimum /art read: the portrait URL feeds the real speaker-face <img> src comparison below.
    const artForSpeakerFace = await ctx.api(
      `/api/tavola/campaigns/${encodeURIComponent(campaignId)}/art?turnId=${encodeURIComponent(lineBTurnId)}`,
    );
    const expectedNerissaFaceUrl = artForSpeakerFace.json.portraits[nerissaId].urls[0];
    const faceChecks = await element.evaluate(
      (host, args) => {
        const root = host.shadowRoot;
        const storyFor = (q) =>
          root?.querySelector(`[data-testid="speaker-label-q${q}"]`)?.closest(".tavola-story");
        const inspect = (q) => {
          const story = storyFor(q);
          const label = root?.querySelector(`[data-testid="speaker-label-q${q}"]`) ?? null;
          const paragraph = label?.closest("p") ?? null;
          const paragraphScope = paragraph?.closest(".voice") ?? paragraph;
          const faces = paragraphScope ? [...paragraphScope.querySelectorAll(".voice-face")] : [];
          const face =
            faces.find((candidate) => candidate.getAttribute("data-q") === String(q)) ?? faces[0] ?? null;
          const img = face?.querySelector("img") ?? null;
          const rect = face?.getBoundingClientRect();
          const paragraphRect = paragraph?.getBoundingClientRect();
          return {
            faceCount: faces.length,
            faceTop: rect?.top ?? 0,
            paragraphTop: paragraphRect?.top ?? 0,
            width: rect?.width ?? 0,
            height: rect?.height ?? 0,
            float: face ? getComputedStyle(face).float : null,
            ariaLabel: face?.getAttribute("aria-label") ?? null,
            hasOpenBadge: Boolean(face?.querySelector(".art-open-badge")),
            tabIndex: face ? face.getAttribute("tabindex") : null,
            imgSrc: img?.getAttribute("src") ?? null,
            imgLoaded: Boolean(img && img.complete && img.naturalWidth > 0),
          };
        };
        const story = root?.querySelector(args.storySel);
        const clone = story?.cloneNode(true);
        if (clone) {
          // Strip only the new speaker elements: unwrap quote links (words stay), remove the rest.
          for (const link of clone.querySelectorAll(".speaker-quote-link"))
            link.replaceWith(...link.childNodes);
          clone
            .querySelectorAll(
              ".speaker, .voice-face, [id^='speaker-quote-instruction'], .tavola-speaker-choices, .tavola-error-text",
            )
            .forEach((el) => el.remove());
        }
        const strippedP = clone ? [...clone.querySelectorAll("p")] : [];
        const storyText = story?.textContent ?? "";
        return {
          q1: inspect(1),
          q2: inspect(2),
          q3: inspect(3),
          strippedTexts: strippedP.map((p) => p.textContent ?? ""),
          italics: story
            ? [...story.querySelectorAll("p")].map((p) =>
                [...p.querySelectorAll("em")].map((e) => e.textContent ?? ""),
              )
            : [],
          storyHasHiddenName: storyText.includes(args.hiddenName),
          storyHasHiddenId: storyText.includes(args.hiddenId),
          totalProseFaces:
            root?.querySelectorAll(`article[data-turn-id="${args.turnId}"] .prose .voice-face`).length ?? 0,
        };
      },
      {
        storySel: lineBStorySelector,
        hiddenName: hiddenNpc.name,
        hiddenId: hiddenNpcId,
        turnId: lineBTurnId,
      },
    );
    assert.equal(faceChecks.q1.faceCount, 1, "q1 known speaker has one face");
    const faceButtonNamesThe = faceChecks.q1.ariaLabel;
    assert.equal(faceButtonNamesThe, "View Nerissa Vale's portrait", "face button names the portrait action");
    assert.equal(faceChecks.q1.hasOpenBadge, false, "speaker face carries no open badge");
    assert.equal(faceChecks.q1.tabIndex, "-1");
    const q1FaceUsesSame = faceChecks.q1.imgSrc;
    assert.equal(q1FaceUsesSame, expectedNerissaFaceUrl, "q1 face uses same Turn's Nerissa portrait URL");
    assert.equal(faceChecks.q1.imgLoaded, true);
    assert.equal(faceChecks.q1.width, 112, "desktop speaker face is r20 large width");
    assert.equal(faceChecks.q1.height, 140, "desktop speaker face is r20 large height");
    assert.equal(faceChecks.q1.float, "left", "desktop speaker face floats beside dialogue");
    // Desktop crop: seeded 120x200 figure (not 768x1152); loaded img inline geometry equals pure faceCrop.
    const desktopCrop = assertFaceCropGeometry(
      await waitFaceCropGeometry(element, lineBTurnId),
      [FIGURE_NATURAL.width, FIGURE_NATURAL.height],
      "desktop crop",
    );
    const faceStartsAt = faceChecks.q1.faceTop <= faceChecks.q1.paragraphTop + 2;
    assert.ok(faceStartsAt, `face starts at/above paragraph first line: ${JSON.stringify(faceChecks.q1)}`);
    assert.equal(faceChecks.q2.faceCount, 0, "q2 unknown speaker suppresses its whole mixed paragraph");
    assert.equal(faceChecks.q3.faceCount, 0, "q3 known speaker cannot float beside q2's unknown speaker");
    assert.equal(faceChecks.totalProseFaces, 1, "one face per paragraph, not one per quote");
    assert.equal(faceChecks.storyHasHiddenName, false, "hidden NPC name never leaks in speaker prose");
    assert.equal(faceChecks.storyHasHiddenId, false, "hidden NPC id never leaks in speaker prose");
    assert.deepEqual(
      faceChecks.strippedTexts,
      plainBaseline.texts,
      "labelled prose characters equal plain prose after labels removed",
    );
    const italics = faceChecks.italics;
    assert.deepEqual(italics, plainBaseline.italics, "prose italics identical with speaker faces and labels");
    await element.locator('[data-testid="speaker-label-q1"]').evaluate((btn) => {
      btn.scrollIntoView({ block: "center", behavior: "instant" });
    });
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    await capture("cp7-speaker-faces-desktop-1440.png");
    // The Play face button opens the ArtLightbox in figure mode on its current candidate.
    // Item 9: newest figure leads figureUrls and is shown; full-body sprite follows, then face sources.
    // /art list semantics are host-pinned; browser proof is which candidate the lightbox shows and walks.
    const nerissaArt = artForSpeakerFace.json.portraits[nerissaId];
    const figureAssetUrl = artAssetRouteUrl(campaignId, figureAssetId);
    assert.equal(nerissaArt.urls[0], figureAssetUrl, "line B face leads with the seeded figure");
    assert.ok(
      nerissaArt.figureUrls[1]?.startsWith(
        `/api/sprites/${encodeURIComponent(charA.id)}/file/full_neutral.png`,
      ),
      `figureUrls second candidate is the linked full-body sprite: ${nerissaArt.figureUrls[1]}`,
    );
    assert.ok(
      nerissaArt.figureUrls.length >= 3,
      `figureUrls has face sources after the full-body sprite: ${JSON.stringify(nerissaArt.figureUrls)}`,
    );
    const faceButton = element.locator(
      `article[data-turn-id="${lineBTurnId}"] button.voice-face.figure-open[data-q="1"]`,
    );
    await faceButton.click();
    await lightbox.waitFor({ state: "visible", timeout: 10_000 });
    assert.deepEqual(
      await lightbox.evaluate((node) => {
        const img = node.querySelector('[data-testid="art-lightbox-img"]');
        return {
          figure: node.classList.contains("is-figure-mode"),
          src: img?.getAttribute("src") ?? null,
          fit: img ? getComputedStyle(img).objectFit : null,
          badges: node.querySelectorAll(".art-open-badge").length,
        };
      }),
      { figure: true, src: figureAssetUrl, fit: "contain", badges: 0 },
      "face lightbox: figure mode, the newest figure is the image shown, object-fit contain, no open badge",
    );
    // Failure walking: aborted figure walks to full-body sprite, then face sources, object-fit contain.
    const blocked = new Set();
    await page.route("**/*", (route) => {
      const pathname = new URL(route.request().url()).pathname;
      return blocked.has(pathname) ? route.abort("failed") : route.continue();
    });
    const walkLightbox = async (blockPathname, expectedSrc, label) => {
      blocked.add(blockPathname);
      await lightbox.locator('[data-testid="art-lightbox-img"]').evaluate((img) => {
        img.src = `${(img.getAttribute("src") || "").split("?")[0]}?cp7-walk=${Date.now()}`;
      });
      const label2 = async () =>
        lightbox
          .locator('[data-testid="art-lightbox-img"]')
          .evaluate(
            (img, expected) => img.getAttribute("src") === expected && img.complete && img.naturalWidth > 0,
            expectedSrc,
          );
      await waitForCondition(label2, 10_000, label);
    };
    const figurePathname = new URL(figureAssetUrl, ctx.engineBase).pathname;
    await walkLightbox(
      figurePathname,
      nerissaArt.figureUrls[1],
      "lightbox walks from the failed figure to the full-body sprite",
    );
    await walkLightbox(
      `/api/sprites/${encodeURIComponent(charA.id)}/file/full_neutral.png`,
      nerissaArt.figureUrls[2],
      "lightbox walks from the failed full-body sprite to the face sources",
    );
    await page.unroute("**/*");
    await page.keyboard.press("Escape");
    const faceEscapeRestores = async () =>
      (await lightbox.count()) === 0 &&
      (await element.evaluate((host) =>
        Boolean(host.shadowRoot?.activeElement?.classList.contains("voice-face")),
      ));
    await waitForCondition(
      faceEscapeRestores,
      5_000,
      "face lightbox Escape closes and restores focus to the face button",
    );
    ctx.assertions?.record("cp7_art.speaker_face_lightbox", "pass");
    // Speaker corrections keep working beside faces and update the face with zero model calls.
    const callsBeforeFaceCorr = provider.totalCalls();
    await element.locator('[data-testid="speaker-label-q1"]').click();
    await element.locator('[data-testid="speaker-choices-q1"]').waitFor({ state: "visible", timeout: 5_000 });
    await element.locator('[data-testid="speaker-choice-q1-unknown"]').click();
    const faceGone = async () =>
      (await element
        .locator(`article[data-turn-id="${lineBTurnId}"] button.voice-face[data-q="1"]`)
        .count()) === 0 &&
      (await element
        .locator(`article[data-turn-id="${lineBTurnId}"] [data-testid^="speaker-nameline-"]`)
        .count()) === 1;
    await waitForCondition(faceGone, 15_000, "correcting q1 to unknown removes its name line entry and face");
    await element.locator('[data-testid="speaker-label-q1"]').click();
    await element.locator('[data-testid="speaker-choices-q1"]').waitFor({ state: "visible", timeout: 5_000 });
    await element.locator(`[data-testid="speaker-choice-q1-${nerissaId}"]`).click();
    await waitForCondition(
      async () =>
        element.evaluate((host, turnId) => {
          const article = host.shadowRoot?.querySelector(`article[data-turn-id="${turnId}"]`);
          const lines = [...(article?.querySelectorAll("[data-testid^='speaker-nameline-']") ?? [])];
          const img = article?.querySelector('button.voice-face[data-q="1"] img');
          return (
            lines.some((line) => (line.textContent ?? "").trim() === "Nerissa Vale") &&
            Boolean(img && img.complete && img.naturalWidth > 0)
          );
        }, lineBTurnId),
      15_000,
      "correcting q1 back to Nerissa restores its name line entry and face",
    );
    const corrCalls = provider.totalCalls();
    assert.equal(corrCalls, callsBeforeFaceCorr, "speaker corrections beside faces make zero model calls");
    // Phone 390x700: scene painting + speaker faces + Art Off + phone art-on Here & Now/presence/lightbox.
    await page.setViewportSize({ width: 390, height: 700 });
    await browserProof.waitForViewportSettled(page, 390, 700);
    await browserProof.closeMobileSidebar(page).catch(() => undefined);
    await banner.waitFor({ state: "visible", timeout: 10_000 });
    await banner.scrollIntoViewIfNeeded();
    watchConsole = true;
    const overflowPhone = await browserProof.measureTavolaOverflow(page);
    const phoneArtNo = overflowPhone.ok;
    assert.equal(phoneArtNo, true, `phone art no horizontal overflow: ${JSON.stringify(overflowPhone)}`);
    const phoneBannerHeight = await banner
      .locator("img")
      .evaluate((img) => img.getBoundingClientRect().height);
    const phoneBannerHeightPhonebanner = phoneBannerHeight >= 100 && phoneBannerHeight <= 200;
    assert.ok(phoneBannerHeightPhonebanner, `phone banner height ${phoneBannerHeight}`);
    assert.equal(await banner.locator('.art-open-badge[aria-hidden="true"]').count(), 1);
    await capture("cp7-cross-line-place-phone-390x700.png");
    // Phone speaker face beside the attributed name line while labels and Art are On.
    await element.locator('.voice-face[data-q="1"]').evaluate((face) => {
      face.scrollIntoView({ block: "center", behavior: "instant" });
    });
    await browserProof.waitForScrollSettled(page);
    await waitForCondition(
      async () =>
        element.evaluate((host, turnId) => {
          const faces = [
            ...(host.shadowRoot?.querySelectorAll(`article[data-turn-id="${turnId}"] .prose .voice-face`) ??
              []),
          ];
          return (
            faces.length === 1 &&
            faces.every((f) => f.querySelector("img")?.complete && f.querySelector("img").naturalWidth > 0)
          );
        }, lineBTurnId),
      15_000,
      "phone speaker face loaded as a lightbox button",
    );
    // Phone crop: the same real-size faceCrop geometry inside the 390px face box.
    const phoneCrop = assertFaceCropGeometry(
      await waitFaceCropGeometry(element, lineBTurnId),
      [FIGURE_NATURAL.width, FIGURE_NATURAL.height],
      "phone crop",
    );
    await capture("cp7-speaker-faces-phone-390x700.png");
    // Focused 200% zoom evidence for the large floated-face correction.
    const previousRootFont = await page.evaluate(() => document.documentElement.style.fontSize || "");
    let speakerFaceZoom200;
    try {
      await page.evaluate(() => {
        document.documentElement.style.fontSize = "200%";
      });
      await element.locator('.voice-face[data-q="1"]').evaluate((face) => {
        face.scrollIntoView({ block: "center", behavior: "instant" });
      });
      await browserProof.waitForScrollSettled(page);
      const overflowZoom = await browserProof.measureTavolaOverflow(page);
      const zoomOk = overflowZoom.ok;
      assert.equal(zoomOk, true, `speaker faces at 200% have no overflow: ${JSON.stringify(overflowZoom)}`);
      speakerFaceZoom200 = await element.evaluate((host, turnId) => {
        const root = host.shadowRoot;
        const face = root?.querySelector(`article[data-turn-id="${turnId}"] .voice-face[data-q="1"]`);
        const rect = face?.getBoundingClientRect();
        const scrollerRect = root?.querySelector('[data-testid="story-scroll"]')?.getBoundingClientRect();
        const firstSpan = face?.closest(".voice")?.querySelector("p span");
        const firstTextNode = [...(firstSpan?.childNodes ?? [])].find(
          (node) => node.nodeType === Node.TEXT_NODE && (node.textContent ?? "").trim().length > 0,
        );
        let firstTextRect = firstSpan?.getBoundingClientRect();
        if (firstTextNode) {
          const range = document.createRange();
          range.selectNodeContents(firstTextNode);
          firstTextRect =
            [...range.getClientRects()].find((entry) => entry.width > 0 && entry.height > 0) ?? null;
        }
        return {
          width: rect?.width ?? 0,
          height: rect?.height ?? 0,
          right: rect?.right ?? 0,
          top: rect?.top ?? 0,
          bottom: rect?.bottom ?? 0,
          scrollerTop: scrollerRect?.top ?? 0,
          scrollerBottom: scrollerRect?.bottom ?? 0,
          firstTextLeft: firstTextRect?.left ?? 0,
          proseVisibleHeight:
            root
              ?.querySelector(`article[data-turn-id="${turnId}"] .prose .tavola-story`)
              ?.getBoundingClientRect().height ?? 0,
        };
      }, lineBTurnId);
      const zoomFaceGeometry = [
        speakerFaceZoom200.width,
        speakerFaceZoom200.height,
        speakerFaceZoom200.right <= 390,
      ];
      assert.deepEqual(
        zoomFaceGeometry,
        [76, 95, true],
        "200% host text keeps the phone face 76x95 inside the viewport",
      );
      assert.ok(
        speakerFaceZoom200.top >= speakerFaceZoom200.scrollerTop &&
          speakerFaceZoom200.bottom <= speakerFaceZoom200.scrollerBottom &&
          speakerFaceZoom200.firstTextLeft >= speakerFaceZoom200.right - 2 &&
          speakerFaceZoom200.proseVisibleHeight > 40,
        `face inside scroller with prose wrapping beside it: ${JSON.stringify(speakerFaceZoom200)}`,
      );
      await capture("cp7-speaker-faces-phone-390x700-zoom200.png");
    } finally {
      await page.evaluate((value) => {
        document.documentElement.style.fontSize = value;
      }, previousRootFont);
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    }
    await openLook(page, element);
    await element.locator('[data-testid="art-off"]').click();
    await element.locator('[data-testid="drawer-close"]').click();
    await element.locator('[data-testid="play-drawer"]').waitFor({ state: "detached", timeout: 10_000 });
    const artOffOnPhone = async () => (await element.locator(".play-ui").getAttribute("data-art")) === "off";
    await waitForCondition(artOffOnPhone, 5_000, "Art Off on phone applied");
    const phoneArtOff = await element.evaluate((host) => {
      const ui = host.shadowRoot.querySelector(".play-ui");
      return {
        imgs: ui.querySelectorAll("img").length,
        sceneFeatures: ui.querySelectorAll('[data-testid="scene-art-feature"]').length,
        figureOpen: ui.querySelectorAll("button.figure-open").length,
        badges: ui.querySelectorAll(".art-open-badge").length,
        voiceFaces: ui.querySelectorAll(".voice-face").length,
      };
    });
    assert.deepEqual(phoneArtOff, { imgs: 0, sceneFeatures: 0, figureOpen: 0, badges: 0, voiceFaces: 0 });
    await capture("cp7-art-off-phone-390x700.png");
    await openLook(page, element);
    await element.locator('[data-testid="art-on"]').click();
    await element.locator('[data-testid="drawer-close"]').click();
    await element.locator('[data-testid="play-drawer"]').waitFor({ state: "detached", timeout: 10_000 });
    const artTurnedBackOn2 = async () =>
      (await element.locator(".play-ui").getAttribute("data-art")) === "on";
    await waitForCondition(artTurnedBackOn2, 5_000, "Art turned back on phone after Art Off check");
    // Phone Art On: Here & Now portrait, figure lightbox and focus restore, presence chip portrait.
    await openHereDrawer(page, element, lineBTurnId);
    const phoneNerissa = element
      .locator(`[data-testid="here-now-panel"] [data-person-id="${nerissaId}"]`)
      .first();
    const phoneHereNowLinked = async () =>
      phoneNerissa.evaluate((block) => {
        const img = block.querySelector(".avatar img");
        return Boolean(img && img.complete && img.naturalWidth > 0);
      });
    await waitForCondition(phoneHereNowLinked, 15_000, "phone Here & Now linked portrait loaded with Art On");
    assert.equal(await phoneNerissa.locator("button.figure-open").getAttribute("tabindex"), "0");
    assert.equal(await phoneNerissa.locator('.art-open-badge[aria-hidden="true"]').count(), 1);
    await capture("cp7-phone-art-on-here-now-390x700.png");
    await phoneNerissa.locator("button.figure-open").click();
    await lightbox.waitFor({ state: "visible", timeout: 10_000 });
    await waitModalSettled(element, "art-lightbox");
    const phoneFigureLightboxPortrait = async () =>
      lightbox.locator("img").evaluate((img) => img.complete && img.naturalWidth > 0);
    await waitForCondition(phoneFigureLightboxPortrait, 10_000, "phone figure lightbox portrait loaded");
    assert.equal(
      await element.evaluate((host) => {
        const drawer = host.shadowRoot?.querySelector('[data-testid="play-drawer"]');
        return Boolean(drawer && drawer.inert);
      }),
      true,
      "phone drawer inert behind figure lightbox",
    );
    await capture("cp7-phone-figure-lightbox-390x700.png");
    await page.keyboard.press("Escape");
    await lightbox.waitFor({ state: "detached", timeout: 10_000 });
    const escBack = async () =>
      element.evaluate((host) => Boolean(host.shadowRoot?.activeElement?.classList.contains("figure-open")));
    await waitForCondition(escBack, 5_000, "phone figure lightbox Escape restores focus to portrait trigger");
    await closeModalIfOpen(page, "play-drawer", "drawer-close");
    await element
      .locator(".presence-chip")
      .filter({ hasText: nerissa.name })
      .first()
      .scrollIntoViewIfNeeded();
    await waitForCondition(
      async () =>
        element.evaluate((host, name) => {
          const chips = [...(host.shadowRoot?.querySelectorAll(".presence-chip") ?? [])].filter((c) =>
            c.textContent?.includes(name),
          );
          return (
            chips.length >= 1 &&
            chips.some((c) => {
              const img = c.querySelector("img");
              return Boolean(img && img.complete && img.naturalWidth > 0 && img.getClientRects().length > 0);
            })
          );
        }, nerissa.name),
      15_000,
      "phone presence chip portrait visible and loaded with Art On",
    );
    await capture("cp7-phone-art-on-presence-390x700.png");
    const phoneArtOnOverflow = await browserProof.measureTavolaOverflow(page);
    assert.equal(phoneArtOnOverflow.ok, true, "phone Art On presence view has no horizontal overflow");
    // Turn speaker labels Off again and prove unlabelled prose DOM is byte-for-byte the baseline.
    await page.setViewportSize({ width: 1440, height: 900 });
    await browserProof.waitForViewportSettled(page, 1440, 900);
    const detailForSpeakerOff = await readCampaignDetail(ctx, campaignId);
    const speakerOffPatch = await ctx.api(`/api/tavola/campaigns/${encodeURIComponent(campaignId)}`, {
      method: "PATCH",
      body: {
        speakerConnectionId: null,
        expectedRevision: detailForSpeakerOff.revision,
      },
    });
    assert.equal(speakerOffPatch.status, 200, `disable speaker labels HTTP ${speakerOffPatch.status}`);
    provider.clearSpeakerReply();
    await browserProof.reloadTavola(page);
    await openActiveCampaign(page, campaignId);
    const playReaderReadyAfter2 = async () =>
      (await element.locator(".play-ui .dock").first().getAttribute("data-reader-ready")) === "true";
    await waitForCondition(playReaderReadyAfter2, 20_000, "Play reader ready after speaker labels Off");
    const unlabelledAfterOff = await element.evaluate(
      (host, args) => {
        const root = host.shadowRoot;
        const story = root?.querySelector(args.sel);
        return {
          storyHtml: story?.innerHTML ?? null,
          // All narrator prose page-wide. The player Say dialogue face sits outside .prose.
          facesInProse: root?.querySelectorAll(".play-ui .prose .voice-face").length ?? -1,
        };
      },
      { sel: lineBStorySelector },
    );
    assert.equal(unlabelledAfterOff.facesInProse, 0, "no label faces in any narrator prose when labels Off");
    const unlabelledProseDomByte = unlabelledAfterOff.storyHtml;
    assert.equal(unlabelledProseDomByte, plainBaseline.html, "unlabelled prose DOM byte-for-byte unchanged");
    ctx.assertions?.record("cp7_art.cross_line", "pass");
    // Correction-head art: base display Turn ID aliases to correction head art source (explicit assignment + linked art).
    // Base-Turn non-leak is pinned by tests/art-host.test.mjs ("correction head ...
    // never leaks at base Turn").
    watchConsole = true;
    const detailBeforeCorrIntro = await readCampaignDetail(ctx, campaignId);
    const callsBeforeCorrIntro = provider.totalCalls();
    const corrIntro = await ctx.api(`/api/tavola/campaigns/${encodeURIComponent(campaignId)}/corrections`, {
      method: "POST",
      body: {
        requestId: randomUUID(),
        expectedHeadRequestId: detailBeforeCorrIntro.progress.headRequestId,
        edits: [{ kind: "npc", id: hiddenNpcId, changes: { knownToPlayer: true } }],
      },
    });
    assert.equal(
      corrIntro.status,
      200,
      `introducing correction HTTP ${corrIntro.status}: ${corrIntro.text.slice(0, 200)}`,
    );
    assert.equal(corrIntro.json?.status, "committed");
    const correctionIntroTurnId = corrIntro.json.turnId;
    assert.ok(typeof correctionIntroTurnId === "string" && correctionIntroTurnId !== lineBTurnId);
    assert.equal(provider.totalCalls(), callsBeforeCorrIntro, "correction commits with zero model calls");
    // Minimum /art read: the correction-head portrait URL is the expected value
    // for the real Person drawer <img> src comparison below. Correction-head
    // source semantics are pinned by tests/art-host.test.mjs.
    const artAtCorrHead = await ctx.api(
      `/api/tavola/campaigns/${encodeURIComponent(campaignId)}/art?turnId=${encodeURIComponent(correctionIntroTurnId)}`,
    );
    await browserProof.reloadTavola(page);
    await openActiveCampaign(page, campaignId);
    const playReader2 = async () =>
      (await element.locator(".play-ui .dock").first().getAttribute("data-reader-ready")) === "true";
    await waitForCondition(playReader2, 20_000, "Play reader ready after correction introducing hidden NPC");
    // Find hidden NPC index in base story Turn's own hereNow list, then open Person drawer from base stream margin
    // (Person drawer projects correction hereNow onto base display Turn id -> must fetch art under correction head id).
    const readerPage = await ctx.api(`/api/tavola/campaigns/${encodeURIComponent(campaignId)}/reader`);
    assert.equal(readerPage.status, 200);
    const baseTurnInReader = (readerPage.json.turns ?? []).find((entry) => entry.id === lineBTurnId);
    assert.ok(baseTurnInReader, "base story Turn still present in reader page turns");
    const personIndex = baseTurnInReader.hereNow.people.findIndex((entry) => entry.id === hiddenNpcId);
    assert.ok(personIndex >= 0, "hidden NPC index found in base story Turn hereNow");
    const clickedMarginRow = await element.evaluate(
      (host, args) => {
        const art = host.shadowRoot?.querySelector(`article[data-turn-id="${args.turnId}"]`);
        const rows = art?.querySelectorAll(".scene-note-list .who-row");
        if (!art || !rows || args.index < 0 || args.index >= rows.length) return false;
        art.scrollIntoView({ block: "start", behavior: "instant" });
        rows[args.index].click();
        return true;
      },
      { turnId: lineBTurnId, index: personIndex },
    );
    assert.equal(
      clickedMarginRow,
      true,
      "margin row for base Turn clicked to open Person drawer by base display id",
    );
    const personDrawer = element.locator('[data-testid="person-drawer-panel"]');
    await personDrawer.waitFor({ state: "visible", timeout: 10_000 });
    await waitForCondition(
      async () =>
        (await personDrawer.getAttribute("data-person-id")) === hiddenNpcId &&
        (await personDrawer.getAttribute("data-turn-id")) === lineBTurnId,
      5_000,
      "Person drawer keeps base display Turn id while showing corrected person",
    );
    const personDrawerShowsCorrection = ((await personDrawer.locator("h4").textContent()) ?? "").includes(
      hiddenNpc.name,
    );
    assert.ok(personDrawerShowsCorrection, "Person drawer shows correction-introduced name");
    await waitForCondition(
      async () =>
        personDrawer.evaluate((panel, expectedSrc) => {
          const img = panel.querySelector(".avatar img");
          return Boolean(
            img && img.complete && img.naturalWidth > 0 && img.getAttribute("src") === expectedSrc,
          );
        }, artAtCorrHead.json.portraits[hiddenNpcId].urls[0]),
      15_000,
      "Person drawer loads correction-head explicit assignment portrait despite base display Turn id",
    );
    await waitModalSettled(element, "play-drawer");
    await capture("cp7-correction-head-art-person-drawer-1440.png");
    await closeModalIfOpen(page, "play-drawer", "drawer-close");
    ctx.assertions?.record("cp7_art.correction_head", "pass");

    // Part 6: Admin-secret-only device proof. Restart Engine with ADMIN_SECRET and loopback admin requirement.
    watchConsole = false;
    adminSecret = randomCredential(24, "cp7-admin-secret-");
    ctx.redactionSecrets.push(adminSecret);
    await respawnEngine(ctx, {
      ADMIN_SECRET: adminSecret,
      MARINARA_REQUIRE_ADMIN_SECRET_ON_LOOPBACK: "true",
    });
    engineInAdminMode = true;
    adminContext = await ctx.browser.newContext({
      viewport: { width: 1440, height: 900 },
      serviceWorkers: "block",
    });
    adminPage = await adminContext.newPage();
    const adminEntry = ctx.browserRegistry.register(adminContext, adminPage, "cp7-admin");
    await ctx.browserRegistry.startTracing(adminEntry);
    await adminPage.goto(`${ctx.engineBase}/`, { waitUntil: "domcontentloaded", timeout: 60_000 });
    await adminPage.evaluate(async (secret) => {
      const res = await fetch("/api/access/admin-browser", {
        method: "PUT",
        credentials: "same-origin",
        headers: { "x-admin-secret": secret, "x-marinara-csrf": "1" },
      });
      if (res.status !== 204) throw new Error(`Admin browser grant failed: HTTP ${res.status}`);
    }, adminSecret);
    const baseArt = `/api/tavola/campaigns/${encodeURIComponent(campaignId)}`;
    const artJsonUrl = `${baseArt}/art?turnId=${encodeURIComponent(lineBTurnId)}`;
    const mediaUrl = `${baseArt}/art/${encodeURIComponent(placeAssetId)}`;
    const adminRouteChecks = await adminPage.evaluate(
      async ({ baseArt, artJsonUrl, mediaUrl, avatarPath, spriteUrl }) => {
        const withCsrf = await fetch(artJsonUrl, {
          credentials: "same-origin",
          headers: { "x-marinara-csrf": "1" },
        });
        // Same no-CSRF fetch an <img> makes (browser sends cookies, never x-marinara-csrf or X-Admin-Secret).
        const noCsrf = await fetch(artJsonUrl, {
          credentials: "same-origin",
          headers: { Accept: "image/avif,image/webp,image/*,*/*" },
        });
        const loadImg = (src) =>
          new Promise((resolve) => {
            const img = new Image();
            img.onload = () => resolve({ ok: true, width: img.naturalWidth, height: img.naturalHeight });
            img.onerror = () => resolve({ ok: false, width: 0, height: 0 });
            img.src = src;
          });
        const mediaImg = await loadImg(mediaUrl);
        const linkedAvatarImg = await loadImg(avatarPath);
        const linkedSpriteImg = await loadImg(spriteUrl);
        const nonMediaImg = await loadImg(artJsonUrl);
        return {
          jsonWithGrantStatus: withCsrf.status,
          nonMediaNoCsrfStatus: noCsrf.status,
          mediaImg,
          linkedAvatarImg,
          linkedSpriteImg,
          nonMediaImg,
        };
      },
      { baseArt, artJsonUrl, mediaUrl, avatarPath: charA.avatarPath, spriteUrl: linkedSpriteUrl },
    );
    assert.equal(adminRouteChecks.jsonWithGrantStatus, 200, "JSON API works with saved admin browser grant");
    assert.equal(
      adminRouteChecks.nonMediaNoCsrfStatus,
      403,
      "non-media package art route refuses <img>-style access (no admin secret or CSRF header) on admin-only loopback",
    );
    const mediaTrueArt = adminRouteChecks.mediaImg.ok;
    assert.equal(mediaTrueArt, true, "media:true art <img> loads without admin secret on admin-only device");
    assert.ok(adminRouteChecks.mediaImg.width > 0);
    assert.equal(adminRouteChecks.linkedAvatarImg.ok, true, "linked avatar <img> loads on admin-only device");
    assert.equal(adminRouteChecks.linkedSpriteImg.ok, true, "linked sprite <img> loads on admin-only device");
    assert.equal(
      adminRouteChecks.nonMediaImg.ok,
      false,
      "real <img> to non-media art JSON route fails to load on admin-secret-only device",
    );
    // Real Tavola UI inside admin-secret-only browser context: linked and place images render.
    await openFreshEngineTavola(adminPage, ctx.engineBase);
    await openActiveCampaign(adminPage, campaignId);
    const adminElement = adminPage.locator("marinara-capability-tavola").first();
    await adminElement
      .locator('[data-testid="scene-art-feature"] img')
      .waitFor({ state: "attached", timeout: 25_000 });
    const adminPlacePaintingImg = async () =>
      adminElement
        .locator('[data-testid="scene-art-feature"] img')
        .evaluate((img) => img.complete && img.naturalWidth > 0);
    await waitForCondition(adminPlacePaintingImg, 15_000, "admin place painting <img> loaded");
    await openHereDrawer(adminPage, adminElement, correctionIntroTurnId);
    await adminElement.locator('[data-testid="scene-art-feature"]').first().scrollIntoViewIfNeeded();
    await waitForCondition(
      async () =>
        adminElement.evaluate((host) => {
          const root = host.shadowRoot;
          const imgs = [...(root?.querySelectorAll(".play-ui img") ?? [])];
          const drawer = root?.querySelector('[data-testid="play-drawer"]');
          if (!drawer || drawer.getBoundingClientRect().right > window.innerWidth + 1) return false;
          return imgs.length >= 2 && imgs.every((img) => img.complete && img.naturalWidth > 0);
        }),
      20_000,
      "all Tavola <img> images load on admin-secret-only device (media route and Engine media URLs)",
    );
    await waitModalSettled(adminElement, "play-drawer");
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    await adminPage.screenshot({
      path: path.join(ctx.evidenceDir, "cp7-admin-secret-img-loads-1440.png"),
      fullPage: false,
    });
    screenshots.push("cp7-admin-secret-img-loads-1440.png");
    await adminContext.close();
    adminContext = null;
    adminPage = null;
    // Restore normal isolated Engine env (no admin secret override) for runner cleanup.
    await respawnEngine(ctx);
    engineInAdminMode = false;
    const normalCheck = await ctx.api(`/api/tavola/campaigns/${encodeURIComponent(campaignId)}`);
    assert.equal(normalCheck.status, 200, "normal loopback access restored after admin-secret phase");
    ctx.assertions?.record("cp7_art.admin_media", "pass");
    provider.clearReplyOverride();
    // Manual-proof isolation: the whole manual proof ran with automatic painting Off.
    const endAuto = await ctx.api(`/api/tavola/campaigns/${encodeURIComponent(campaignId)}/art-auto`);
    const autoEnd = endAuto.json?.artAuto;
    assert.equal(endAuto.status, 200, "art-auto read at proof end");
    assert.equal(autoEnd?.paintAutomatically, false, "manual proof kept automatic painting Off");
    assert.deepEqual(autoEnd?.claims, [], "manual proof created no automatic claims");
    results.manualArtAutoIsolation = {
      paintAutomatically: autoEnd?.paintAutomatically === false,
      claims: autoEnd?.claims?.length ?? 0,
    };
    assert.deepEqual(pageErrors, [], "zero page errors across CP7 proof");
    assert.deepEqual(consoleErrors, [], "zero watched console errors across CP7 proof");
    results.summary =
      "CP7 art foundation verified on stock Engine v2.5.4: creation and Settings share Art foundation with image picker, bounded art direction, exact cost copy, and honest no-picker/deleted-owner copy; Setup and Settings states (links, no introduced people, deleted owner, over-limit) verified with settled captures; owner links use listCharactersPage/listPersonas; linked art resolves with imageConnectionId null and zero model calls; the correction-head Person drawer shows the explicit assignment portrait ahead of the linked avatar; client image errors fall back to next URL then unmount whole figure trigger; fallback trigger opens lightbox on active URL and falls back to honest missing line; trigger is non-tabbable before load and focused failing trigger restores focus to person heading; large floated speaker faces appear beside attributed ready name lines for known people only (unknown and hidden have none and leak no name/ID), are real figure-open buttons with portrait aria-labels that open the figure-mode lightbox on the current candidate with Escape focus restore and no open badge, preserve prose text/italics and byte-for-byte unlabelled DOM, stay live through speaker corrections with zero model calls, and keep phone and 200% zoom layouts readable; original unlinked and unintroduced NPCs show no portrait; Art Off has zero images, initials, open badges, or figure buttons on desktop and 390x700 phone; margin faces are 60x60 round and scene/figure triggers show aria-hidden open badges; people-free place painting reuses across lines without covering prose and lightbox Escape restores focus to scene banner; phone Art On Here & Now, presence chips and figure lightbox verified; admin-secret-only <img> loads media:true and Engine media URLs while refusing non-media routes without CSRF; item 9: a seeded 120x200 three-quarter figure is the real face on the opening and line B chains, its loaded <img> inline geometry equals the pure top-38% faceCrop for the real natural size inside the real face box on desktop and 390px phone (centred, top-aligned, scaled past the box), and the speaker-face lightbox leads with that figure, then the linked owner's full-body sprite, then walks failure to the face sources with object-fit contain, Escape focus restore and no prose open badge.";
    results.campaignId = campaignId;
    results.lineATurnId = lineATurnId;
    results.lineBTurnId = lineBTurnId;
    results.linkedPersonId = nerissaId;
    results.correctionPersonId = hiddenNpcId;
    results.correctionPersonName = hiddenNpc.name;
    Object.assign(results, {
      imageConnectionClearedForLinkedArt: true,
      imageErrorFallbackToAvatar: true,
      imageErrorFallbackToNoneUnmountedTrigger: true,
      originalNpcNoImage: true,
      speakerFacesProseAndCorrectionVerified: true,
      unlabelledDomUnchangedAfterSpeakerOff: true,
      lightboxStartsOnTriggerActiveUrl: true,
      lightboxHonestMissingFallback: true,
      focusedTriggerUnmountRestoresHeadingFocus: true,
      sceneLightboxEscapeRestoresBannerFocus: true,
      phoneArtOnHereNowPresenceLightboxVerified: true,
      dirtyNpcUnlinkSurvivedFilteredHeadChange: true,
      artOffDesktopAndPhoneNoImages: true,
      crossLinePlaceReuse: true,
      settingsStatesVerified: ["links", "no-introduced-people", "deleted-owner-all-pages", "over-limit"],
      setupStatesVerified: ["player-link-and-no-npc-links", "over-limit"],
    });
    results.marginBaseline = marginBaseline;
    results.allFailStreamSnapshot = allFailStreamSnapshot;
    results.speakerFaceUrlsObserved = {
      q1: faceChecks.q1.imgSrc,
      q2FaceCount: faceChecks.q2.faceCount,
      q3FaceCount: faceChecks.q3.faceCount,
    };
    results.speakerFaceLargeFloatVerified = {
      desktop: { width: faceChecks.q1.width, height: faceChecks.q1.height, float: faceChecks.q1.float },
      zoom200: speakerFaceZoom200,
    };
    results.correctionHeadArtSourceVerified = {
      baseDisplayTurnId: lineBTurnId,
      artSourceTurnId: correctionIntroTurnId,
      assignmentUrl: artAtCorrHead.json.portraits[hiddenNpcId].urls[0],
    };
    const cropNatural = [FIGURE_NATURAL.width, FIGURE_NATURAL.height];
    results.figureFaceCrop = { natural: cropNatural, desktop: desktopCrop, phone: phoneCrop };
    results.figureFirstLightbox = { urls: nerissaArt.figureUrls, showedFigure: true, walkedToFaces: true };
    results.adminSecretOnlyImgProof = adminRouteChecks;
    results.pageErrors = pageErrors.length;
    results.consoleErrors = consoleErrors.length;
    return results;
  } catch (error) {
    // Capture failure evidence while the CP7 contexts are still open; the
    // finally below closes them before the runner's step-level capture, which
    // would otherwise see only closed pages. The runner reuses this evidence instead of capturing again.
    proofError = error;
    await captureFlowFailure(ctx, "cp7-art proof", error);
    throw error;
  } finally {
    provider.clearReplyOverride();
    provider.clearSpeakerReply();
    await restoreTavolaSettings(ctx, settingsSnapshot).catch((restoreError) => {
      if (!proofError) throw restoreError;
      console.error("CP7 settings restore failed:", restoreError);
    });
    if (adminContext) await adminContext.close().catch(() => undefined);
    await cp7Context.close().catch(() => undefined);
    watchConsole = false;
    if (
      engineInAdminMode ||
      !ctx.engineProcess ||
      !ctx.engineProcess.child ||
      ctx.engineProcess.child.exitCode !== null
    ) {
      try {
        await respawnEngine(ctx);
      } catch (error) {
        console.error(
          "CP7 cleanup failed to respawn normal Engine:",
          error instanceof Error ? error.message : error,
        );
      }
    }
  }
}
// Selectable step entry for the CP7 art proof. The proof creates its own
// campaign through the real Setup UI and its own registered contexts, so the
// step needs no fixture import and shares no state with other steps.
export async function runCp7Step(ctx) {
  const proof = await runCp7ArtProof(ctx);
  return { summary: proof.summary, cp7: proof, screenshots: proof.screenshots ?? [] };
}
// Builds the art foundation state the CP8 generation proof needs as input,
// without running CP7's assertions: a local image model row CP8 selects
// through the real Settings picker, one character card with an avatar plus one
// saved sprite (exactly the two reference images the linked-portrait proof
// expects), a campaign created through the real Setup UI whose scripted
// opening carries a known NPC and a hidden NPC, the known NPC linked to the
// card, and a no-model correction that introduces the hidden NPC at a new head
// Turn so the latest base Turn row projects the correction hereNow. Each CP8
// run builds its own foundation; no mutable campaign is shared with CP7.
export async function setupCp8ArtFoundation(ctx) {
  await ensureBrowserPage(ctx);
  await ensureScriptedProviderAndConnection(ctx);
  const provider = ctx.scriptedProvider;
  assert.ok(provider, "scripted provider available for the CP8 foundation");
  // Local-only image connection row on a loopback base URL. CP8 selects it
  // through the real shared picker; the foundation never calls it. The name
  // is CP8-specific so it never collides with the CP7 proof's own image row when both run on one Engine.
  const imageRowName = "CP8 Foundation Image Model";
  const accountRes = await ctx.api("/api/connection-accounts", {
    method: "POST",
    body: {
      name: "CP8 Foundation Image Connection",
      provider: "custom",
      baseUrl: provider.baseUrl,
      apiKey: "cp8-foundation-local-key",
      model: "cp8-foundation-placeholder-chat",
      treatAsLocalEndpoint: true,
    },
  });
  const acctHttp = accountRes.status === 200 || accountRes.status === 201;
  assert.ok(acctHttp, `foundation image account HTTP ${accountRes.status}: ${accountRes.text.slice(0, 300)}`);
  const imageAccountId = accountRes.json?.account?.id;
  const foundationImageAccountId = typeof imageAccountId === "string" && imageAccountId.length > 0;
  assert.ok(foundationImageAccountId, "foundation image account id created");
  const imageRowRes = await ctx.api("/api/connections", {
    method: "POST",
    body: {
      name: imageRowName,
      provider: "image_generation",
      imageGenerationSource: "openai",
      baseUrl: provider.baseUrl,
      model: "cp8-foundation-image-model",
      accountId: imageAccountId,
    },
  });
  const rowHttp = imageRowRes.status === 200 || imageRowRes.status === 201;
  assert.ok(rowHttp, `foundation image row HTTP ${imageRowRes.status}: ${imageRowRes.text.slice(0, 200)}`);
  const imageRowId = imageRowRes.json?.id;
  assert.ok(typeof imageRowId === "string" && imageRowId.length > 0, "foundation image model row id");
  // One character card with an uploaded avatar plus one saved sprite file.
  const card = await createCardWithAvatar(ctx, { name: "CP8 Foundation Warden Card", rgb: [44, 96, 178] });
  await writeCharacterSprite(ctx, card.id);
  // Create the campaign through the real Setup UI with the scripted provider,
  // mirroring CP7's creation path without CP7's creation-screen assertions.
  const context = await ctx.browser.newContext({
    viewport: { width: 1440, height: 900 },
    serviceWorkers: "block",
  });
  const page = await context.newPage();
  const entry = ctx.browserRegistry.register(context, page, "cp8-foundation");
  await ctx.browserRegistry.startTracing(entry);
  try {
    const element = page.locator("marinara-capability-tavola").first();
    await openFreshEngineTavola(page, ctx.engineBase);
    await browserProof.backToCampaigns(page);
    await browserProof.newCampaignViaUi(page);
    await browserProof.fillSetupFields(page, {
      title: "The CP8 Foundation Harbor",
      premise: "A harbor of locked lanterns and old loyalties.",
      tone: "watchful maritime mystery",
      writingDirections: "Keep turns crisp and concrete.",
      playerName: "Mara",
      playerDescription: "A ferry pilot with steady nerves.",
      contentBoundaries: "No graphic harm.",
      storyPitch: "A lantern hall keeps an unlit flame that everyone claims to own.",
    });
    await selectNarratorViaSetupPicker(page, element);
    const started = await browserProof.startTypedCampaignViaUi(page);
    const campaignId = started.createBody.campaign.id;
    const openingTurnId = started.openingBody.turnId;
    const cp8Foundation = (detail) =>
      detail.progress?.headTurnId === openingTurnId && detail.progress?.inflightJobId === null;
    await waitForCampaignDetail(ctx, campaignId, cp8Foundation, "CP8 foundation opening committed", 40_000);
    // The scripted opening carries known NPCs and one hidden NPC, all present in the opening scene.
    const detail = await readCampaignDetail(ctx, campaignId);
    // Manual-proof isolation (item 2 C4): per-campaign automatic painting Off by direct API
    // fixture setup with the current CAS, before the proof selects the Image connection.
    const artAutoUrl = `/api/tavola/campaigns/${encodeURIComponent(campaignId)}/art-auto`;
    const artAutoRead = await ctx.api(artAutoUrl);
    const artAutoOff = await ctx.api(artAutoUrl, {
      method: "PUT",
      body: { expectedRevision: artAutoRead.json?.revision, paintAutomatically: false, stopped: null },
    });
    assert.equal(artAutoOff.status, 200, "foundation art-auto Off write");
    assert.equal(artAutoOff.json?.artAuto?.paintAutomatically, false, "foundation automatic painting Off");
    const openingNpcs = detail.headTurn?.stateAfter?.npcs ?? [];
    const linked = openingNpcs.find((npc) => npc.name === "Nerissa Vale" && npc.knownToPlayer === true);
    const hidden = openingNpcs.find((npc) => npc.knownToPlayer === false);
    assert.ok(linked && hidden, "foundation opening has a known NPC and a hidden NPC");
    // Link the known NPC to the character card through the real API. Link
    // control behavior is CP7 scope; CP8 needs the linked state as input.
    const link = await ctx.api(`/api/tavola/campaigns/${encodeURIComponent(campaignId)}`, {
      method: "PATCH",
      body: {
        expectedRevision: detail.revision,
        npcLinks: { [linked.id]: { kind: "character", id: card.id } },
      },
    });
    assert.equal(link.status, 200, `foundation link HTTP ${link.status}: ${link.text.slice(0, 200)}`);
    // Introduce the hidden NPC with a no-model correction, creating a
    // correction head Turn whose hereNow the latest base Turn row projects.
    const beforeCorr = await readCampaignDetail(ctx, campaignId);
    const corr = await ctx.api(`/api/tavola/campaigns/${encodeURIComponent(campaignId)}/corrections`, {
      method: "POST",
      body: {
        requestId: randomUUID(),
        expectedHeadRequestId: beforeCorr.progress.headRequestId,
        edits: [{ kind: "npc", id: hidden.id, changes: { knownToPlayer: true } }],
      },
    });
    assert.equal(
      corr.status,
      200,
      `foundation introduction correction HTTP ${corr.status}: ${corr.text.slice(0, 200)}`,
    );
    assert.equal(corr.json?.status, "committed");
    const correctionIntroTurnId = corr.json.turnId;
    const foundationCorrectionCreatedA =
      typeof correctionIntroTurnId === "string" && correctionIntroTurnId !== openingTurnId;
    assert.ok(foundationCorrectionCreatedA, "foundation correction created a new head Turn");
    // The base display Turn is the latest non-correction Turn on the main
    // line; verify the introduced person is present in its own hereNow.
    const reader = await ctx.api(`/api/tavola/campaigns/${encodeURIComponent(campaignId)}/reader`);
    assert.equal(reader.status, 200, "foundation reader status");
    const baseRow = (reader.json.turns ?? []).find((turn) => turn.id === openingTurnId);
    assert.ok(baseRow, "foundation opening Turn present in the reader");
    const introducedPersonPresentIn = (baseRow.hereNow?.people ?? []).some(
      (person) => person.id === hidden.id,
    );
    assert.ok(introducedPersonPresentIn, "introduced person present in the base Turn hereNow");
    return {
      campaignId,
      cardId: card.id,
      linkedPersonId: linked.id,
      correctionPersonId: hidden.id,
      correctionHeadArtSourceVerified: {
        baseDisplayTurnId: openingTurnId,
        artSourceTurnId: correctionIntroTurnId,
      },
      imageConnectionName: imageRowName,
    };
  } catch (error) {
    // Capture while the foundation context is still open; the finally below
    // closes it before the enclosing phase or step capture would run.
    await captureFlowFailure(ctx, "cp8-foundation setup", error);
    throw error;
  } finally {
    await context.close().catch(() => undefined);
  }
}
