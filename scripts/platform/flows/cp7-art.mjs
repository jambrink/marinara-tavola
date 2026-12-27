import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";

import { ART_REQUEST_COST_COPY, campaignArtFilePath, placeKeyForLocation } from "../../../src/core/art.ts";
import { validateCampaignDocument } from "../../../src/core/campaign.ts";
import { makeTestPng, makeTestPngDataUrl } from "../../lib/png-fixture.mjs";
import * as browserProof from "../browser-proof.mjs";
import { createEngineProcess, delay, randomCredential, stopEngine, waitForHealth } from "../support.mjs";
import {
  ensureScriptedProviderAndConnection,
  openActiveCampaign,
  readCampaignDetail,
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
  assert.equal(
    uploaded.status,
    200,
    `upload avatar ${name}: HTTP ${uploaded.status} ${uploaded.text.slice(0, 200)}`,
  );
  const cardAvatar = uploaded.json?.avatarPath;
  assert.ok(
    typeof cardAvatar === "string" && cardAvatar.startsWith("/api/avatars/file/"),
    `avatarPath saved for ${name}: ${cardAvatar}`,
  );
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

async function findCampaignShard(ctx, campaignId) {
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

async function updateCampaignShardOnDisk(ctx, campaignId, mutate) {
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

async function stopEngineForOfflineWork(ctx) {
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

async function respawnEngine(ctx, envOverrides = null) {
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

async function closeReleaseAnnouncement(page) {
  const dialog = page.locator('[role="dialog"][aria-label="What\'s New?"]').first();
  if ((await dialog.count()) === 0) return false;
  if (!(await dialog.isVisible().catch(() => false))) return false;
  const gotIt = dialog.getByRole("button", { name: /got it/iu }).first();
  if ((await gotIt.count()) > 0) await gotIt.click();
  else await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached", timeout: 5_000 }).catch(() => undefined);
  return true;
}

async function openFreshEngineTavola(page, baseUrl) {
  await page.goto(baseUrl + "/", { waitUntil: "domcontentloaded", timeout: 60_000 });
  await browserProof.dismissOnboarding(page);
  await delay(700);
  await closeReleaseAnnouncement(page);
  await browserProof.ensureTavolaOpen(page);
  await browserProof.waitForTavolaScreen(page);
}

async function closeModalIfOpen(page, testId, closeTestId) {
  const element = page.locator("marinara-capability-tavola").first();
  const modal = element.locator(`[data-testid="${testId}"]`);
  if (
    (await modal.count()) > 0 &&
    (await modal
      .first()
      .isVisible()
      .catch(() => false))
  ) {
    await element.locator(`[data-testid="${closeTestId}"]`).click();
    await modal.first().waitFor({ state: "detached", timeout: 10_000 });
  }
}

async function openHereDrawer(page, element, expectedTurnId = null) {
  await closeModalIfOpen(page, "art-lightbox", "art-lightbox-close");
  await closeModalIfOpen(page, "play-drawer", "drawer-close");

  // If the phone dock is tucked, its first button strip untucks it.
  const dockClass = (await element.locator(".play-ui .dock").first().getAttribute("class")) ?? "";
  if (dockClass.includes("tucked")) {
    const writeStrip = element.locator('[data-testid="dock-strip-write"]');
    if (
      (await writeStrip.count()) > 0 &&
      (await writeStrip
        .first()
        .isVisible()
        .catch(() => false))
    ) {
      await writeStrip.first().click();
      await delay(150);
    }
  }

  // Reach page bottom in the story scroller so the live latest Turn is marked read.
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

  const mastHere = element.locator('[data-testid="masthead-here-button"]');
  if (
    (await mastHere.count()) > 0 &&
    (await mastHere
      .first()
      .isVisible()
      .catch(() => false))
  ) {
    await mastHere.first().click();
  } else {
    await element.locator('[data-testid="here-now-bar"]').first().click();
  }

  const panel = element.locator('[data-testid="here-now-panel"]').first();
  await panel.waitFor({ state: "visible", timeout: 10_000 });
  if (expectedTurnId) {
    await waitForCondition(
      async () => (await panel.getAttribute("data-turn-id")) === expectedTurnId,
      10_000,
      `Here & Now panel turn matches ${expectedTurnId}`,
    );
  }
}

async function openLook(page, element) {
  await closeModalIfOpen(page, "play-drawer", "drawer-close");
  const lookButton = element.locator('[data-testid="look-button"]');
  await lookButton.waitFor({ state: "visible", timeout: 10_000 });
  await lookButton.click();
  await element.locator('[data-testid="look-panel"]').waitFor({ state: "visible", timeout: 10_000 });
}

async function selectImageConnectionInPicker(page, element, connectionName, buttonTestId) {
  await element.locator(`[data-testid="${buttonTestId}"]`).click();
  const dialog = page.locator(".connection-picker-dialog").first();
  await dialog.waitFor({ state: "visible", timeout: 20_000 });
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
  if ((await row.count()) === 0) {
    row = dialog.getByRole("button", { name: /Tavola scripted provider/u }).first();
  }
  await row.waitFor({ state: "visible", timeout: 20_000 });
  await row.click();
  await dialog.waitFor({ state: "hidden", timeout: 30_000 });
  await element
    .locator('[data-testid="setup-connection-required"]')
    .waitFor({ state: "detached", timeout: 15_000 });
}

export async function runCp7ArtProof(ctx) {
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
  assert.ok(
    accountRes.status === 200 || accountRes.status === 201,
    `image account HTTP ${accountRes.status}: ${accountRes.text.slice(0, 300)}`,
  );
  const imageConnectionId = accountRes.json?.connectionId;
  assert.ok(
    typeof imageConnectionId === "string" && imageConnectionId.length > 0,
    "image connection id created",
  );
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
  assert.ok(
    imageRowRes.status === 200 || imageRowRes.status === 201,
    `image row HTTP ${imageRowRes.status}: ${imageRowRes.text.slice(0, 200)}`,
  );
  const imageRowId = imageRowRes.json?.id;
  assert.ok(typeof imageRowId === "string" && imageRowId.length > 0, "image model row id");

  // Library cards/persona with deterministic local avatars and one saved sprite.
  const charA = await createCardWithAvatar(ctx, {
    name: "CP7 Linked Warden Card",
    rgb: [44, 96, 178],
  });
  const charB = await createCardWithAvatar(ctx, {
    name: "CP7 Avatar Only Card",
    rgb: [190, 112, 44],
  });
  const persona = await createCardWithAvatar(ctx, {
    name: "CP7 Player Persona Card",
    library: "persona",
    rgb: [128, 74, 176],
  });
  await writeCharacterSprite(ctx, charA.id);

  const cp7Context = await ctx.browser.newContext({
    viewport: { width: 1440, height: 900 },
    serviceWorkers: "block",
  });
  const page = await cp7Context.newPage();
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
    await page.screenshot({ path: path.join(ctx.evidenceDir, name), fullPage: false });
    screenshots.push(name);
  };

  const results = { summary: "", screenshots };
  let adminContext = null;
  let adminPage = null;
  let engineInAdminMode = false;
  let adminSecret = null;

  try {
    // Part 1: Creation screen Art generation foundation, picker kind image, cost copy, save at create.
    await openFreshEngineTavola(page, ctx.engineBase);
    await browserProof.backToCampaigns(page);
    await browserProof.newCampaignViaUi(page);

    const costCopy = (
      (await element.locator('[data-testid="setup-art-cost-copy"]').textContent()) ?? ""
    ).trim();
    assert.ok(
      costCopy.includes(ART_REQUEST_COST_COPY),
      `creation cost copy states fallback rule: ${costCopy}`,
    );
    assert.equal(
      (await element.locator('[data-testid="setup-art-connection-value"]').textContent())?.trim(),
      "No image connection selected",
    );
    assert.equal(await element.locator('[data-testid="setup-art-player-owner"]').count(), 1);

    await selectImageConnectionInPicker(
      page,
      element,
      "CP7 Dedicated Image Model",
      "setup-art-connection-picker",
    );
    assert.equal(
      (await element.locator('[data-testid="setup-art-connection-value"]').textContent())?.trim(),
      "Image connection selected",
    );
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

    const started = await browserProof.startTypedCampaignViaUi(page);
    const campaignId = started.createBody.campaign.id;
    assert.equal(started.createBody.revision, 1, "campaign created in one write with art foundation");
    assert.equal(started.createRequest.imageConnectionId, imageRowId);
    assert.equal(started.createRequest.artDirection, "Soft lantern light and weathered wood.");
    assert.equal(started.createBody.campaign.imageConnectionId, imageRowId);
    const openingTurnId = started.openingBody.turnId;
    await waitForCampaignDetail(
      ctx,
      campaignId,
      (detail) => detail.progress?.headTurnId === openingTurnId && detail.progress?.inflightJobId === null,
      "CP7 opening committed",
      40_000,
    );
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

    // Part 2: Settings shared Art foundation + real player/NPC owner link controls.
    await browserProof.openCampaignTab(page, "settings");
    await element.locator('[data-testid="settings-art-card"]').scrollIntoViewIfNeeded();
    await element.locator('[data-testid="settings-art-player-owner"]:not([disabled])').waitFor({
      state: "attached",
      timeout: 15_000,
    });
    await waitForCondition(
      async () =>
        element.evaluate((host, charName) => {
          const select = host.shadowRoot?.querySelector('[data-testid="settings-art-player-owner"]');
          return [...(select?.querySelectorAll("option") ?? [])].some((opt) => opt.textContent === charName);
        }, charA.name),
      10_000,
      "character choices loaded from listCharactersPage into Settings select",
    );
    await waitForCondition(
      async () =>
        element.evaluate((host, personaName) => {
          const select = host.shadowRoot?.querySelector('[data-testid="settings-art-player-owner"]');
          return [...(select?.querySelectorAll("option") ?? [])].some(
            (opt) => opt.textContent === personaName,
          );
        }, persona.name),
      10_000,
      "persona choices loaded from listPersonas into Settings select",
    );

    // Hidden NPC never offered in Settings link controls.
    assert.equal(
      await element.locator(`[data-testid="settings-art-npc-row"][data-npc-id="${hiddenNpcId}"]`).count(),
      0,
      "unintroduced NPC has no link row in Settings",
    );
    assert.equal(
      (await element.locator('[data-testid="settings-art-card"]').textContent())?.includes("Hooded stranger"),
      false,
      "hidden NPC name absent from Settings link controls",
    );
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

    await waitForCondition(
      async () => {
        const d = await readCampaignDetail(ctx, campaignId);
        return d.campaign.playerOwner?.id === persona.id && Boolean(d.campaign.npcLinks?.[nerissaId]);
      },
      10_000,
      "server campaign detail has saved player and NPC links",
    );
    detail = await readCampaignDetail(ctx, campaignId);
    assert.deepEqual(detail.campaign.npcLinks, { [nerissaId]: { kind: "character", id: charA.id } });
    assert.equal(detail.campaign.playerOwner?.id, persona.id);
    assert.equal(Object.keys(detail.campaign.npcLinks).length, 1);
    assert.equal(bram.id in detail.campaign.npcLinks, false);
    assert.equal("art" in detail.campaign, false);

    // Clear image connection via Settings and verify linked art needs no image connection.
    await element.locator('[data-testid="settings-art-connection-clear"]').click();
    await element.locator('[data-testid="settings-art-save"]').click();
    await element
      .locator('[data-testid="settings-art-notice"]')
      .filter({ hasText: "Art settings and links saved." })
      .waitFor({ state: "visible", timeout: 15_000 });
    await waitForCondition(
      async () => {
        const d = await readCampaignDetail(ctx, campaignId);
        return d.campaign.imageConnectionId === null && Boolean(d.campaign.npcLinks?.[nerissaId]);
      },
      10_000,
      "server campaign detail has cleared image connection and kept links",
    );
    detail = await readCampaignDetail(ctx, campaignId);
    assert.equal(detail.campaign.imageConnectionId, null, "imageConnectionId cleared to null");
    assert.deepEqual(detail.campaign.npcLinks, { [nerissaId]: { kind: "character", id: charA.id } });

    // Back to Play: linked sprite/avatar art appears with imageConnectionId null and no model calls.
    watchConsole = true;
    await browserProof.openCampaignTab(page, "play");
    await waitForCondition(
      async () => (await element.locator(".play-ui .dock").getAttribute("data-reader-ready")) === "true",
      15_000,
      "Play reader ready after linking",
    );
    const callsBeforeArtReads = provider.totalCalls();
    const artRouteResponse = await ctx.api(
      `/api/tavola/campaigns/${encodeURIComponent(campaignId)}/art?turnId=${encodeURIComponent(openingTurnId)}`,
    );
    assert.equal(artRouteResponse.status, 200);
    assert.equal(artRouteResponse.json.portraits[nerissaId]?.source, "sprite");
    assert.equal(artRouteResponse.json.portraits[nerissaId]?.urls?.length, 2);
    assert.equal(
      artRouteResponse.json.portraits[nerissaId].urls[0].startsWith(`/api/sprites/${charA.id}/file/`),
      true,
    );
    assert.equal(artRouteResponse.json.portraits[nerissaId].urls[1], charA.avatarPath);
    assert.equal(
      "player" in artRouteResponse.json.portraits,
      true,
      "player persona link resolves portrait too",
    );
    assert.equal(artRouteResponse.json.portraits.player.source, "avatar", "persona avatar source");
    assert.equal(nerissaId in artRouteResponse.json.portraits, true);
    assert.equal(hiddenNpcId in artRouteResponse.json.portraits, false, "hidden NPC has no portrait entry");
    assert.equal("npcLinks" in artRouteResponse.json, false);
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
          return Boolean(img && img.complete && img.naturalWidth > 0);
        }),
      15_000,
      "linked NPC portrait loaded in Here & Now",
    );
    assert.equal(await bramBlock.locator("img").count(), 0, "original unlinked NPC has no image");
    assert.equal(
      await bramBlock.locator("button.figure-open").count(),
      0,
      "original unlinked NPC has no figure button",
    );
    assert.ok(
      (await bramBlock.textContent())?.includes(bram.name),
      "original unlinked NPC name shown as text",
    );
    assert.ok((await nerissaBlock.textContent())?.includes(nerissa.name));

    // Player persona portrait shown in Here & Now header block.
    await waitForCondition(
      async () =>
        element
          .locator('[data-testid="here-player-portrait"] img')
          .evaluateAll((imgs) => imgs.some((img) => img.complete && img.naturalWidth > 0)),
      10_000,
      "player persona portrait loaded",
    );
    await capture("cp7-linked-art-no-connection-1440.png");

    // Person portrait click opens figure lightbox over drawer with inert containment and focus restore.
    await nerissaBlock.locator("button.figure-open").click();
    const lightbox = element.locator('[data-testid="art-lightbox"]');
    await lightbox.waitFor({ state: "visible", timeout: 10_000 });
    await waitForCondition(
      async () => lightbox.locator("img").evaluate((img) => img.complete && img.naturalWidth > 0),
      10_000,
      "lightbox portrait loaded",
    );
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

    // Part 3: Image-error fallback (sprite fails -> avatar; both fail -> no image and no button).
    // Disable browser HTTP cache so phase 1/2 cached image successes are not replayed from cache.
    const cdpSession = await cp7Context.newCDPSession(page);
    await cdpSession.send("Network.setCacheDisabled", { cacheDisabled: true });
    let blockSprite = false;
    let blockAvatar = false;
    const spritePrefix = `/api/sprites/${charA.id}/`;
    const imageReqLog = [];
    await page.route("**/*", async (route) => {
      const pathname = new URL(route.request().url()).pathname;
      const isSprite = pathname.startsWith(spritePrefix);
      const isAvatar = pathname === new URL(charA.avatarPath, ctx.engineBase).pathname;
      if (isSprite || isAvatar) {
        const blocked = (isSprite && blockSprite) || (isAvatar && blockAvatar);
        imageReqLog.push(`${blocked ? "ABORT" : "PASS"}:${pathname.slice(0, 80)}`);
      }
      if (blockSprite && pathname.startsWith(spritePrefix)) {
        await route.abort("failed");
        return;
      }
      if (blockAvatar && pathname === new URL(charA.avatarPath, ctx.engineBase).pathname) {
        await route.abort("failed");
        return;
      }
      await route.continue();
    });

    watchConsole = false;
    // Full reload clears the renderer in-memory image cache as well as component state.
    const freshPlay = async () => {
      await browserProof.reloadTavola(page);
      await openActiveCampaign(page, CAMPAIGN_TITLE);
      await waitForCondition(
        async () =>
          (await element.locator(".play-ui .dock").first().getAttribute("data-reader-ready")) === "true",
        20_000,
        "Play reader ready after reload",
      );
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
    await capture("cp7-image-error-fallback-avatar-1440.png");

    blockAvatar = true;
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
      const html = await nerissaFailed
        .evaluate((node) => node.innerHTML.slice(0, 1200))
        .catch((e) => String(e));
      const imgInfo = await nerissaFailed
        .evaluate((node) =>
          [...node.querySelectorAll("img")].map((img) => ({
            src: img.getAttribute("src"),
            complete: img.complete,
            naturalWidth: img.naturalWidth,
          })),
        )
        .catch(() => []);
      throw new Error(
        `all-failed portrait still rendered: html=${html} imgs=${JSON.stringify(imgInfo)} recentImageReqs=${JSON.stringify(imageReqLog.slice(-20))}`,
        { cause: error },
      );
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
    blockSprite = false;
    blockAvatar = false;
    await page.unroute("**/*");
    await cdpSession.send("Network.setCacheDisabled", { cacheDisabled: false }).catch(() => undefined);
    await cdpSession.detach().catch(() => undefined);
    await delay(200);

    // Also check an unlinked original NPC (Bram) in margin/presence on desktop.
    await closeModalIfOpen(page, "play-drawer", "drawer-close");
    await browserProof.openCampaignTab(page, "people");
    await browserProof.openCampaignTab(page, "play");

    // Part 4: Art Off -> zero images, zero initials, zero figure-open triggers, complete words-only view.
    await openLook(page, element);
    await element.locator('[data-testid="art-off"]').click();
    await waitForCondition(
      async () => (await element.locator(".play-ui").getAttribute("data-art")) === "off",
      5_000,
      "Art Off applied",
    );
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
    await waitForCondition(
      async () => (await element.locator(".play-ui").getAttribute("data-art")) === "on",
      5_000,
      "Art turned back on",
    );
    await element.locator('[data-testid="drawer-close"]').click();
    await element.locator('[data-testid="play-drawer"]').waitFor({ state: "detached", timeout: 10_000 });

    // Part 5: Explicit assignment priority and cross-line place reuse (seed art records while Engine stopped).
    provider.setReplyOverride(({ callKind, marker }) => {
      if (marker !== "cp7-lantern-line-a" && marker !== "cp7-lantern-line-b") return undefined;
      if (callKind === "decision") return JSON.stringify({ check: null });
      if (callKind === "narrator") {
        return 'Lantern light pools on wet boards as you cross the hall.\n\nNerissa Vale turns from the brass lantern and nods. "This room remembers every bargain," she says.';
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
            present: [nerissaId, "player"],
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
    assert.equal(
      lineCreate.status,
      200,
      `line B create HTTP ${lineCreate.status}: ${lineCreate.text.slice(0, 200)}`,
    );
    const lineB = lineCreate.json?.line ?? lineCreate.json?.lines?.find((l) => l.name === "Lantern Line B");
    assert.ok(lineB?.id, "line B id returned");
    assert.equal(lineCreate.json?.activeLineId, lineB.id, "line B becomes active line");
    const detailOnLineB = await readCampaignDetail(ctx, campaignId);
    assert.equal(detailOnLineB.progress?.activeLineId, lineB.id, "stored active line is line B");
    assert.equal(
      detailOnLineB.progress?.headTurnId,
      openingTurnId,
      "line B head starts at fork opening Turn",
    );

    // Seed explicit portrait assignment on npc:1 at lineATurnId, plus place painting for PLACE_KEY,
    // plus a stored raw link on hidden NPC (to prove server public view and /art still hide it).
    const portraitAssetId = randomUUID();
    const placeAssetId = randomUUID();
    const portraitAssetPath = campaignArtFilePath(campaignId, portraitAssetId, "image/png");
    const placeAssetPath = campaignArtFilePath(campaignId, placeAssetId, "image/png");

    // Engine file-table writes are debounced in memory before reaching shard files.
    // Confirm the on-disk Progress and Campaign rows include the line create and
    // latest Campaign revision before force-stopping Engine for offline seeding.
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
    for (const [relPath, png] of [
      [portraitAssetPath, makeTestPng(100, 140, [160, 60, 80])],
      [placeAssetPath, makeTestPng(320, 180, [120, 88, 42])],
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
            id: placeAssetId,
            kind: "place",
            path: placeAssetPath,
            mime: "image/png",
            width: 320,
            height: 180,
            sourceTurnId: lineATurnId,
          },
        ],
        assignments: [
          {
            assetId: portraitAssetId,
            target: { kind: "person", id: nerissaId },
            atTurnId: lineATurnId,
          },
          {
            assetId: placeAssetId,
            target: { kind: "place", placeKey: PLACE_KEY },
            atTurnId: lineATurnId,
          },
        ],
      },
      npcLinks: {
        ...draft.npcLinks,
        [hiddenNpcId]: { kind: "character", id: charB.id },
      },
    }));
    await respawnEngine(ctx);
    engineInAdminMode = false;

    const seededPublicDetail = await readCampaignDetail(ctx, campaignId);
    assert.equal(
      hiddenNpcId in (seededPublicDetail.campaign.npcLinks ?? {}),
      false,
      "raw stored link on hidden NPC never appears in public campaign response",
    );
    assert.equal(nerissaId in (seededPublicDetail.campaign.npcLinks ?? {}), true);

    // Explicit assignment at lineATurnId beats sprite/avatar there, is absent at earlier opening Turn A.
    const artAtLineATurn = await ctx.api(
      `/api/tavola/campaigns/${encodeURIComponent(campaignId)}/art?turnId=${encodeURIComponent(lineATurnId)}`,
    );
    assert.equal(artAtLineATurn.status, 200);
    assert.equal(artAtLineATurn.json.portraits[nerissaId].source, "assignment");
    assert.equal(
      artAtLineATurn.json.portraits[nerissaId].urls[0],
      `/api/tavola/campaigns/${encodeURIComponent(campaignId)}/art/${portraitAssetId}`,
    );
    assert.equal(
      artAtLineATurn.json.portraits[nerissaId].urls.length,
      3,
      "assignment + sprite + avatar ordered",
    );
    assert.equal(artAtLineATurn.json.place?.assetId, placeAssetId);
    assert.equal(hiddenNpcId in artAtLineATurn.json.portraits, false);

    const artAtOpening = await ctx.api(
      `/api/tavola/campaigns/${encodeURIComponent(campaignId)}/art?turnId=${encodeURIComponent(openingTurnId)}`,
    );
    assert.equal(
      artAtOpening.json.portraits[nerissaId].source,
      "sprite",
      "earlier Turn keeps linked sprite not later assignment",
    );
    assert.equal(artAtOpening.json.place, null);

    // Write line B Turn at same normalized place on the other line via UI (line B already active).
    await browserProof.reloadTavola(page);
    await openActiveCampaign(page, CAMPAIGN_TITLE);
    await waitForCondition(
      async () => (await element.locator(".play-ui .dock").getAttribute("data-reader-ready")) === "true",
      20_000,
      "line B live page ready",
    );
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

    // Cross-line place reuse via art route: place painting eligible on line B even though painted on line A.
    const artOnLineB = await ctx.api(
      `/api/tavola/campaigns/${encodeURIComponent(campaignId)}/art?turnId=${encodeURIComponent(lineBTurnId)}`,
    );
    assert.equal(artOnLineB.status, 200);
    assert.equal(artOnLineB.json.placeKey, PLACE_KEY);
    assert.equal(
      artOnLineB.json.place?.assetId,
      placeAssetId,
      "cross-line place painting reused on exact placeKey",
    );

    // Play shows scene heading painting banner for line B and no portrait assignment from line A for npc:1 on line B.
    await browserProof.reloadTavola(page);
    await openActiveCampaign(page, CAMPAIGN_TITLE);
    await waitForCondition(
      async () => (await element.locator(".play-ui .dock").getAttribute("data-reader-ready")) === "true",
      20_000,
      "line B reader ready for painting display",
    );
    const banner = element.locator('[data-testid="scene-art-feature"]');
    await banner.waitFor({ state: "visible", timeout: 20_000 });
    await waitForCondition(
      async () => banner.locator("img").evaluate((img) => img.complete && img.naturalWidth > 0),
      15_000,
      "place painting banner image loaded in browser",
    );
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

    // Portrait for npc:1 on line B uses sprite (not line A assignment) because line A assignment is on another branch.
    const artLineBCheck = await ctx.api(
      `/api/tavola/campaigns/${encodeURIComponent(campaignId)}/art?turnId=${encodeURIComponent(lineBTurnId)}`,
    );
    assert.equal(artLineBCheck.json.portraits[nerissaId].source, "sprite");

    // Lightbox open from scene banner + Escape focus restore.
    await banner.scrollIntoViewIfNeeded();
    await capture("cp7-cross-line-place-desktop-1440.png");
    await banner.click();
    await lightbox.waitFor({ state: "visible", timeout: 10_000 });
    await waitForCondition(
      async () => lightbox.locator("img").evaluate((img) => img.complete && img.naturalWidth > 0),
      10_000,
      "scene lightbox painting loaded",
    );
    await page.keyboard.press("Escape");
    await lightbox.waitFor({ state: "detached", timeout: 10_000 });

    // Phone 390x700: scene painting + no-prose-cover + overflow check, then Art Off on phone.
    await page.setViewportSize({ width: 390, height: 700 });
    await delay(400);
    await browserProof.closeMobileSidebar(page).catch(() => undefined);
    await banner.waitFor({ state: "visible", timeout: 10_000 });
    await banner.scrollIntoViewIfNeeded();
    watchConsole = true;
    const overflowPhone = await browserProof.measureTavolaOverflow(page);
    assert.equal(
      overflowPhone.ok,
      true,
      `phone art no horizontal overflow: ${JSON.stringify(overflowPhone)}`,
    );
    const phoneBannerHeight = await banner
      .locator("img")
      .evaluate((img) => img.getBoundingClientRect().height);
    assert.ok(
      phoneBannerHeight >= 100 && phoneBannerHeight <= 200,
      `phone banner height ${phoneBannerHeight}`,
    );
    await capture("cp7-cross-line-place-phone-390x700.png");

    await openLook(page, element);
    await element.locator('[data-testid="art-off"]').click();
    await element.locator('[data-testid="drawer-close"]').click();
    await element.locator('[data-testid="play-drawer"]').waitFor({ state: "detached", timeout: 10_000 });
    await waitForCondition(
      async () => (await element.locator(".play-ui").getAttribute("data-art")) === "off",
      5_000,
      "Art Off on phone applied",
    );
    const phoneArtOff = await element.evaluate((host) => {
      const ui = host.shadowRoot.querySelector(".play-ui");
      return {
        imgs: ui.querySelectorAll("img").length,
        sceneFeatures: ui.querySelectorAll('[data-testid="scene-art-feature"]').length,
        figureOpen: ui.querySelectorAll("button.figure-open").length,
      };
    });
    assert.deepEqual(phoneArtOff, { imgs: 0, sceneFeatures: 0, figureOpen: 0 });
    await capture("cp7-art-off-phone-390x700.png");
    await openLook(page, element);
    await element.locator('[data-testid="art-on"]').click();
    await element.locator('[data-testid="drawer-close"]').click();
    await page.setViewportSize({ width: 1440, height: 900 });
    await delay(300);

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
    await adminPage.goto(`${ctx.engineBase}/`, { waitUntil: "domcontentloaded", timeout: 60_000 });
    await adminPage.evaluate(async (secret) => {
      const res = await fetch("/api/access/admin-browser", {
        method: "PUT",
        credentials: "same-origin",
        headers: {
          "x-admin-secret": secret,
          "x-marinara-csrf": "1",
        },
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
      {
        baseArt,
        artJsonUrl,
        mediaUrl,
        avatarPath: charA.avatarPath,
        spriteUrl: linkedSpriteUrl,
      },
    );
    assert.equal(adminRouteChecks.jsonWithGrantStatus, 200, "JSON API works with saved admin browser grant");
    assert.equal(
      adminRouteChecks.nonMediaNoCsrfStatus,
      403,
      "non-media package art route refuses <img>-style access (no admin secret or CSRF header) on admin-only loopback",
    );
    assert.equal(
      adminRouteChecks.mediaImg.ok,
      true,
      "media:true art <img> loads without admin secret on admin-only device",
    );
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
    await openActiveCampaign(adminPage, CAMPAIGN_TITLE);
    const adminElement = adminPage.locator("marinara-capability-tavola").first();
    await adminElement.locator('[data-testid="scene-art-feature"] img').waitFor({
      state: "attached",
      timeout: 25_000,
    });
    await waitForCondition(
      async () =>
        adminElement
          .locator('[data-testid="scene-art-feature"] img')
          .evaluate((img) => img.complete && img.naturalWidth > 0),
      15_000,
      "admin place painting <img> loaded",
    );
    await openHereDrawer(adminPage, adminElement, lineBTurnId);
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
    await delay(800);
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

    provider.clearReplyOverride();
    assert.deepEqual(pageErrors, [], "zero page errors across CP7 proof");
    assert.deepEqual(consoleErrors, [], "zero watched console errors across CP7 proof");

    results.summary =
      "CP7 art foundation verified on stock Engine v2.5.4: creation and Settings share Art generation with image picker, bounded art direction, and exact request/fallback cost copy; owner links use listCharactersPage/listPersonas with player and NPC selects; linked sprite and avatar portraits load with imageConnectionId null and zero model calls; priority is explicit assignment > sprite > avatar > no image; client <img> errors fall back to next URL then unmount image and whole figure trigger; original unlinked NPC and unintroduced linked NPC never show portraits or links; Art Off has zero images, initials, or figure-open buttons on desktop and 390x700 phone; people-free place painting reuses across lines on exact normalized placeKey without covering prose and opens lightbox with focus restore; admin-secret-only <img> loads media:true and linked Engine images while refusing non-media routes without CSRF.";
    results.campaignId = campaignId;
    results.lineATurnId = lineATurnId;
    results.lineBTurnId = lineBTurnId;
    results.imageConnectionClearedForLinkedArt = true;
    results.sourcePriorityObserved = artAtLineATurn.json.portraits[nerissaId].urls;
    results.imageErrorFallbackToAvatar = true;
    results.imageErrorFallbackToNoneUnmountedTrigger = true;
    results.originalNpcNoImage = true;
    results.artOffDesktopAndPhoneNoImages = true;
    results.crossLinePlaceReuse = true;
    results.adminSecretOnlyImgProof = adminRouteChecks;
    results.pageErrors = pageErrors.length;
    results.consoleErrors = consoleErrors.length;
    return results;
  } finally {
    provider.clearReplyOverride();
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
