import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import path from "node:path";
import * as browserProof from "../browser-proof.mjs";
import { SCRIPTED_MARKERS } from "../scripted-provider.mjs";
import { formatReaderTurnRoll } from "../../../src/client/reader/page.ts";
import { delay } from "../support.mjs";
import {
  ensureBrowserPage,
  ensureScriptedProviderAndConnection,
  openActiveCampaign,
  waitForCampaignDetail,
  waitForCondition,
} from "./shared.mjs";

const CAMPAIGN_TITLE = "The Look and Hints Lantern Proof";
const PREFS_KEY = "tavola:prefs:v1";
const THEME_KEY = "tavola:look-theme";
const HINTS_KEY = "tavola:hints:v1";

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

async function readStorageJson(page, key) {
  return page.evaluate((storageKey) => {
    const raw = window.localStorage.getItem(storageKey);
    if (raw === null) return null;
    try {
      return JSON.parse(raw);
    } catch {
      return { __parseError: true };
    }
  }, key);
}

async function readStorageRaw(page, key) {
  return page.evaluate((storageKey) => window.localStorage.getItem(storageKey), key);
}

async function liveRegionText(element) {
  return ((await element.locator('.tavola-sr[role="status"]').textContent()) ?? "").trim();
}

async function closeEnginePanels(page) {
  const panelSelector =
    '[data-component="ChatSidebarPanel"]:visible, [data-component="RightPanelMobile"]:visible';
  const closeButtons = page.locator(
    'button[aria-label="Close panel"]:visible, button[aria-label="Close chats"]:visible',
  );
  if ((await closeButtons.count()) > 0) {
    for (let i = 0; i < 2 && (await closeButtons.count()) > 0; i += 1) {
      await closeButtons
        .first()
        .click({ timeout: 2_000 })
        .catch(() => undefined);
    }
  }
  if ((await page.locator(panelSelector).count()) > 0) {
    await page.keyboard.press("Escape");
    await delay(250);
  }
}

async function openLook(page, element) {
  const drawer = element.locator('[data-testid="play-drawer"]');
  if ((await drawer.count()) > 0 && (await drawer.isVisible().catch(() => false))) {
    const title = ((await drawer.locator("h2").textContent()) ?? "").trim();
    if (title === "Look") return drawer;
    await page.keyboard.press("Escape");
    await drawer.waitFor({ state: "detached", timeout: 10_000 });
  }
  await closeEnginePanels(page);
  await element.locator('[data-testid="look-button"]').click();
  await drawer.waitFor({ state: "visible", timeout: 10_000 });
  await waitForCondition(
    async () =>
      (await element.evaluate(
        (host) => host.shadowRoot?.activeElement?.getAttribute("data-testid") === "drawer-close",
      )) === true,
    5_000,
    "Look drawer initial focus lands on Close",
  );
  const topmost = await element.evaluate((host) => {
    const root = host.shadowRoot;
    const dialog = root?.querySelector('[data-testid="play-drawer"]');
    if (!dialog) return false;
    const r = dialog.getBoundingClientRect();
    const hit = root.elementFromPoint(
      r.left + r.width / 2,
      Math.max(r.top + 60, Math.min(window.innerHeight - 10, r.top + r.height / 2)),
    );
    return Boolean(hit && (hit === dialog || dialog.contains(hit)));
  });
  assert.equal(topmost, true, "Look drawer is topmost modal and hit-testable (no Engine panel covers it)");
  return drawer;
}

async function closeLookWithEscape(page, element, expectedTrigger = "look-button") {
  await page.keyboard.press("Escape");
  await element.locator('[data-testid="play-drawer"]').waitFor({ state: "detached", timeout: 10_000 });
  await waitForCondition(
    async () =>
      element.evaluate((host, testId) => {
        const root = host.shadowRoot;
        const layout = root?.querySelector(".play-ui-layout");
        return Boolean(
          layout && !layout.inert && root?.activeElement?.getAttribute("data-testid") === testId,
        );
      }, expectedTrigger),
    5_000,
    `closing Look lifts inert and restores focus to ${expectedTrigger}`,
  );
}

async function assertDrawerTabContainment(page, element, presses, label) {
  for (let i = 0; i < presses; i += 1) {
    await page.keyboard.press("Tab");
    const ok = await element.evaluate((host) => {
      const root = host.shadowRoot;
      const dialog = root?.querySelector('[data-testid="play-drawer"]');
      const active = root?.activeElement;
      if (!dialog || !active || !dialog.contains(active)) return false;
      if (active.closest("[inert]")) return false;
      return active.getClientRects().length > 0;
    });
    assert.equal(ok, true, `${label}: Tab press ${i + 1} stays on a visible non-inert drawer control`);
  }
}

async function ensurePhoneDockExpandedLocal(page, element) {
  await browserProof.closeMobileSidebar(page);
  const tucked = await element.evaluate(
    (host) => host.shadowRoot?.querySelector(".play-ui .dock")?.classList.contains("tucked") ?? null,
  );
  if (tucked === true) {
    await element.locator('[data-testid="dock-strip-write"]').click();
    await waitForCondition(
      async () =>
        !(await element.evaluate(
          (host) => host.shadowRoot?.querySelector(".play-ui .dock")?.classList.contains("tucked") ?? true,
        )),
      5_000,
      "phone dock expanded",
    );
  }
}

async function scrollStoryTo(page, direction) {
  await page
    .locator("marinara-capability-tavola")
    .first()
    .evaluate((host, dir) => {
      const sc = host.shadowRoot?.querySelector('[data-testid="story-scroll"]');
      if (!sc) throw new Error("story scroller missing");
      sc.scrollTop = dir === "top" ? 0 : sc.scrollHeight;
      sc.dispatchEvent(new Event("scroll"));
    }, direction);
}

async function focusStoryScroller(page) {
  await page
    .locator("marinara-capability-tavola")
    .first()
    .evaluate((host) => {
      const sc = host.shadowRoot?.querySelector('[data-testid="story-scroll"]');
      sc?.focus({ preventScroll: true });
    });
}

async function setHostReduce(page, value) {
  await page.evaluate((next) => {
    const store = globalThis.__MARINARA_HOST__?.stores?.ui;
    if (!store || typeof store.setState !== "function") {
      throw new Error("host ui store setState unavailable for test driver");
    }
    store.setState({ reduceAmbientEffects: next });
  }, value);
}

async function readHostReduce(page) {
  return page.evaluate(() => {
    const store = globalThis.__MARINARA_HOST__?.stores?.ui;
    return store?.getState?.().reduceAmbientEffects ?? null;
  });
}

async function reducedClassPresent(element) {
  return element.evaluate(
    (host) => host.shadowRoot?.querySelector(".play-ui")?.classList.contains("reduce-motion") === true,
  );
}

async function installPhaseObserver(page) {
  await page.evaluate(() => {
    const root = document.querySelector("marinara-capability-tavola")?.shadowRoot;
    if (!root) throw new Error("shadow root missing for phase observer");
    window.__cp6Phases = [];
    const card = root.querySelector('[data-testid="instant-check-card"]');
    if (card) window.__cp6Phases.push(card.getAttribute("data-phase"));
    window.__cp6PhaseObserver?.disconnect();
    window.__cp6PhaseObserver = new MutationObserver((records) => {
      for (const record of records) {
        const target = record.target;
        if (target && target.getAttribute) {
          window.__cp6Phases.push(target.getAttribute("data-phase"));
        }
      }
    });
    window.__cp6PhaseObserver.observe(root, {
      subtree: true,
      attributes: true,
      attributeFilter: ["data-phase"],
    });
  });
}

async function readPhasesAndStop(page) {
  return page.evaluate(() => {
    window.__cp6PhaseObserver?.disconnect();
    return [...(window.__cp6Phases ?? [])];
  });
}

export async function runCp6LookMotionHintsProof(ctx) {
  await ensureBrowserPage(ctx);
  await ensureScriptedProviderAndConnection(ctx);
  const provider = ctx.scriptedProvider;

  const cp6Context = await ctx.browser.newContext({
    viewport: { width: 1440, height: 900 },
    serviceWorkers: "block",
  });
  const page = await cp6Context.newPage();
  const element = page.locator("marinara-capability-tavola").first();

  const pageErrors = [];
  const consoleErrors = [];
  let watchConsole = false;
  page.on("pageerror", (error) => pageErrors.push(String(error?.message ?? error)));
  page.on("console", (message) => {
    if (watchConsole && message.type() === "error") consoleErrors.push(message.text());
  });

  const nonGetApi = [];
  await page.route("**/api/tavola/**", async (route) => {
    const request = route.request();
    if (request.method() !== "GET") {
      nonGetApi.push({ method: request.method(), pathname: new URL(request.url()).pathname });
    }
    await route.continue();
  });

  let campaignId = null;
  const screenshots = [];
  let initialHostReduce = null;
  let originalEngineUiRaw = null;

  const captureFull = async (name) => {
    await browserProof.dismissToasts(page);
    await delay(250);
    await page.screenshot({ path: path.join(ctx.evidenceDir, name), fullPage: false });
    screenshots.push(name);
  };

  const openCp6Campaign = async () => {
    if ((page.viewportSize()?.width ?? 1440) <= 860) await browserProof.closeMobileSidebar(page);
    await openActiveCampaign(page, CAMPAIGN_TITLE);
    await waitForCondition(
      async () => (await element.locator(".play-ui .dock").getAttribute("data-reader-ready")) === "true",
      20_000,
      "CP6 live reader ready",
    );
  };

  const results = {};

  try {
    await page.goto(`${ctx.engineBase}/`, { waitUntil: "domcontentloaded", timeout: 60_000 });
    await browserProof.dismissOnboarding(page);
    await delay(800);
    await closeReleaseAnnouncement(page);
    await page.reload({ waitUntil: "domcontentloaded", timeout: 60_000 });
    await browserProof.ensureTavolaOpen(page);
    await browserProof.waitForTavolaScreen(page);
    initialHostReduce = await readHostReduce(page);
    originalEngineUiRaw = await readStorageRaw(page, "marinara-engine-ui");

    await browserProof.backToCampaigns(page);
    await browserProof.newCampaignViaUi(page);
    await browserProof.fillSetupFields(page, {
      title: CAMPAIGN_TITLE,
      premise: "A lantern keeper traces tidal marks along a fogbound stone quay.",
      tone: "quiet mystery",
      writingDirections: "Keep scenes grounded and direct.",
      playerName: "Mara",
      playerDescription: "A lantern keeper checking tide gauges.",
      contentBoundaries: "No graphic harm.",
      storyPitch: "Mara follows tide-gauge marks from the mist quay to the dark lantern tower.",
    });
    await browserProof.selectConnectionViaUi(page, "Tavola scripted provider");
    watchConsole = true;
    const started = await browserProof.startTypedCampaignViaUi(page);
    campaignId = started.createBody.campaign.id;
    const openingTurnId = started.openingBody.turnId;
    await waitForCampaignDetail(
      ctx,
      campaignId,
      (detail) => detail.progress?.headTurnId === openingTurnId && detail.progress?.inflightJobId === null,
      "CP6 opening commit",
      45_000,
    );
    await openCp6Campaign();

    // A. First-time hints: exact storage shape, one per Turn, irrelevance hides
    //    with no replacement, Got it retires permanently across reload.
    await page.setViewportSize({ width: 1440, height: 700 });
    await delay(350);
    const turnHint = element.locator('[data-testid="hint-turn"]');
    await turnHint.waitFor({ state: "visible", timeout: 15_000 }).catch(async (error) => {
      const debug = await element.evaluate((host) => ({
        hintsInDom: [...host.shadowRoot.querySelectorAll("[data-hint]")].map((n) =>
          n.getAttribute("data-hint"),
        ),
        lookPanel: host.shadowRoot.textContent?.slice(0, 300),
      }));
      throw new Error(
        `hint-turn not visible: ${error.message}; dom=${JSON.stringify(debug)}; stored=${JSON.stringify(await readStorageJson(page, HINTS_KEY))}; prefs=${JSON.stringify(await readStorageJson(page, PREFS_KEY))}`,
      );
    });
    assert.equal(await element.locator("[data-hint]").count(), 1, "exactly one hint on screen");
    const slotAfterClaim = await readStorageJson(page, HINTS_KEY);
    assert.deepEqual(Object.keys(slotAfterClaim).sort(), ["hintId", "retiredIds", "turnId"]);
    assert.equal(slotAfterClaim.turnId, openingTurnId, "hint slot turnId is the head Turn ID");
    assert.equal(slotAfterClaim.hintId, "turn", "first-turn hint claimed the opening Turn");
    assert.deepEqual(slotAfterClaim.retiredIds, []);

    // Page-change irrelevance: switch to World tab -> hint hides, Turn slot stays
    // claimed with no replacement, and same hint returns on the same Turn on Play.
    await browserProof.openCampaignTab(page, "world");
    await waitForCondition(
      async () => (await element.locator("[data-hint]").count()) === 0,
      5_000,
      "turn hint hides on page change without any replacement hint",
    );
    await delay(350);
    assert.equal(await element.locator("[data-hint]").count(), 0, "no replacement hint after delay");
    const slotAfterHide = await readStorageJson(page, HINTS_KEY);
    assert.equal(slotAfterHide.turnId, openingTurnId, "irrelevant hide keeps Turn slot consumed");
    assert.equal(slotAfterHide.hintId, "turn", "irrelevant hide keeps claimed hintId with no replacement");

    await browserProof.openCampaignTab(page, "play");
    await waitForCondition(
      async () => (await element.locator(".play-ui .dock").getAttribute("data-reader-ready")) === "true",
      15_000,
      "Play reader ready after World tab",
    );
    await turnHint.waitFor({ state: "visible", timeout: 5_000 });
    await element.locator('[data-testid="hint-turn-got-it"]').click();
    await waitForCondition(
      async () => (await element.locator("[data-hint]").count()) === 0,
      5_000,
      "Got it dismisses turn hint",
    );
    await delay(300);
    assert.equal(await element.locator("[data-hint]").count(), 0, "Got it spawns no replacement hint");
    const focusAfterGotIt = await element.evaluate((host) => {
      const root = host.shadowRoot;
      const active = root?.activeElement;
      if (!active || active.closest("[inert]")) return false;
      return active.getClientRects().length > 0;
    });
    assert.equal(focusAfterGotIt, true, "Got it moves focus to a visible non-inert element");
    const afterGotItStorage = await readStorageJson(page, HINTS_KEY);
    assert.ok(afterGotItStorage.retiredIds.includes("turn"), "Got it stores turn in retiredIds");

    await browserProof.reloadTavola(page);
    await openCp6Campaign();
    assert.equal(
      await element.locator('[data-testid="hint-turn"]').count(),
      0,
      "retired turn hint stays hidden after reload",
    );
    const afterReloadHints = await readStorageJson(page, HINTS_KEY);
    assert.ok(afterReloadHints.retiredIds.includes("turn"), "retiredIds survive reload");
    results.hintsFirstTurn = {
      storedShapeKeys: Object.keys(slotAfterClaim).sort(),
      claimedTurnId: slotAfterClaim.turnId === openingTurnId,
      irrelevanceHidWithNoReplacement: true,
      gotItRetiredAcrossReload: true,
      focusRestoredToVisibleNonInert: focusAfterGotIt,
    };

    // B. Play notes beta default On, Turn-keyed rating, Look override Off/On,
    //    reload persistence, and History unchanged.
    await page.setViewportSize({ width: 1440, height: 900 });
    await delay(300);
    const playNotesSlot = element.locator('.play-notes-slot [data-testid="turn-notes"]');
    await playNotesSlot.waitFor({ state: "visible", timeout: 15_000 });

    const callsBeforeRating = provider.totalCalls();
    const upButton = playNotesSlot.locator('[data-testid="turn-notes-up"]');
    await waitForCondition(async () => !(await upButton.isDisabled()), 10_000, "Play thumbs up enabled");
    await upButton.click();
    await waitForCondition(
      async () => (await upButton.getAttribute("aria-pressed")) === "true",
      10_000,
      "Play rating saved on opening Turn",
    );
    assert.equal(provider.totalCalls(), callsBeforeRating, "rating made zero provider calls");

    await openLook(page, element);
    assert.equal(await element.locator('[data-testid="theme-dark"]').getAttribute("aria-pressed"), "true");
    assert.equal(await element.locator('[data-testid="art-on"]').getAttribute("aria-pressed"), "true");
    assert.equal(await element.locator('[data-testid="paint-light"]').getAttribute("aria-pressed"), "true");
    assert.equal(await element.locator('[data-testid="size-standard"]').getAttribute("aria-pressed"), "true");
    assert.equal(await element.locator('[data-testid="ideas-shown"]').getAttribute("aria-pressed"), "true");
    assert.equal(await element.locator('[data-testid="playnotes-on"]').getAttribute("aria-pressed"), "true");
    assert.equal(await element.locator('[data-testid="hints-on"]').getAttribute("aria-pressed"), "true");
    assert.equal(await element.locator('[data-testid="motion-match"]').getAttribute("aria-pressed"), "true");

    await element.locator('[data-testid="playnotes-off"]').click();
    await waitForCondition(
      async () =>
        (await element.locator('[data-testid="playnotes-off"]').getAttribute("aria-pressed")) === "true",
      5_000,
      "Look Play notes Off pressed",
    );
    await closeLookWithEscape(page, element);
    assert.equal(
      await element.locator('[data-testid="turn-notes"]').count(),
      0,
      "Play notes hidden in Play when Off",
    );
    assert.equal(
      await element.locator('[data-testid="turn-notes-link"]').count(),
      0,
      "per-turn Turn notes links hidden when Off",
    );

    await browserProof.reloadTavola(page);
    await openCp6Campaign();
    assert.equal(
      await element.locator('[data-testid="turn-notes"]').count(),
      0,
      "Play notes Off survives reload",
    );
    assert.equal((await readStorageJson(page, PREFS_KEY))?.playNotes, false, "stored playNotes false");

    await browserProof.openCampaignTab(page, "history");
    const historyEntry = element.locator(`[data-testid="history-entry-${openingTurnId}"]`);
    if ((await historyEntry.count()) > 0) await historyEntry.first().click();
    const historyNotes = element.locator('[data-testid="history-screen"] [data-testid="turn-notes"]');
    const historyUp = historyNotes.locator('[data-testid="turn-notes-up"]');
    await historyUp.waitFor({ state: "visible", timeout: 15_000 });
    await waitForCondition(
      async () => (await historyUp.getAttribute("aria-pressed")) === "true",
      10_000,
      "History shows saved thumbs up for exact Turn while Play notes Off",
    );
    await browserProof.openCampaignTab(page, "play");
    await waitForCondition(
      async () => (await element.locator('[data-testid="composer"]').count()) === 1,
      10_000,
      "back on Play tab",
    );
    assert.equal(
      await element.locator('[data-testid="turn-notes"]').count(),
      0,
      "Play notes still Off after History visit",
    );

    await openLook(page, element);
    await element.locator('[data-testid="playnotes-on"]').click();
    await closeLookWithEscape(page, element);
    await playNotesSlot.waitFor({ state: "visible", timeout: 10_000 });
    await waitForCondition(
      async () =>
        (await playNotesSlot.locator('[data-testid="turn-notes-up"]').getAttribute("aria-pressed")) ===
        "true",
      10_000,
      "turning Play notes back On restores Turn-keyed rating",
    );
    const feedbackGet = await ctx.api(
      `/api/tavola/campaigns/${encodeURIComponent(campaignId)}/turns/${encodeURIComponent(openingTurnId)}/feedback`,
    );
    assert.equal(feedbackGet.status, 200);
    assert.equal(feedbackGet.json?.feedback?.rating, "up", "Turn-keyed server annotation unchanged by Look");
    results.playNotes = {
      defaultOnInBetaBuild: true,
      offHidesPlayAndPersistsReload: true,
      historyUnchangedAndKeepsRating: true,
      onRestoresRatingOnSameTurn: true,
      turnId: openingTurnId,
    };

    // C. Look theme/legacy key, text size with host root intact, art/paint,
    //    visible-only Tab containment, and persistence.
    const rootFontBefore = await page.evaluate(() => ({
      computed: getComputedStyle(document.documentElement).fontSize,
      inline: document.documentElement.style.fontSize,
    }));
    const readProseFontPx = () =>
      element.evaluate((host) => {
        const node =
          host.shadowRoot.querySelector(".play-ui .prose p") ??
          host.shadowRoot.querySelector(".play-ui .prose");
        return parseFloat(getComputedStyle(node).fontSize);
      });
    const proseFontStandard = await readProseFontPx();

    await openLook(page, element);
    await captureFull("cp6-look-panel-dark.png");
    await element.locator('[data-testid="theme-light"]').click();
    await waitForCondition(
      async () => (await element.locator(".play-ui").getAttribute("data-mode")) === "light",
      5_000,
      "Look Light theme applies",
    );
    assert.equal(await readStorageRaw(page, THEME_KEY), "light", "CP3 theme key updated to light");
    await element.locator('[data-testid="theme-auto"]').click();
    assert.equal(await readStorageRaw(page, THEME_KEY), "auto", "CP3 theme key updated to auto");
    const autoMatchesDevice = await page.evaluate(() => {
      const host = document.querySelector("marinara-capability-tavola");
      const mode = host?.shadowRoot?.querySelector(".play-ui")?.getAttribute("data-mode");
      const light = window.matchMedia("(prefers-color-scheme: light)").matches;
      return mode === (light ? "light" : "dark");
    });
    assert.equal(autoMatchesDevice, true, "Auto theme resolves to device scheme");
    await element.locator('[data-testid="theme-dark"]').click();
    assert.equal(await readStorageRaw(page, THEME_KEY), "dark", "CP3 theme key updated back to dark");

    await element.locator('[data-testid="size-large"]').click();
    await waitForCondition(
      async () => (await element.locator(".play-ui").getAttribute("data-text-size")) === "large",
      5_000,
      "Larger text size applies on play shell",
    );
    const proseFontLarge = await readProseFontPx();
    assert.ok(
      proseFontLarge > proseFontStandard * 1.05,
      `Larger text grows prose (${proseFontStandard} -> ${proseFontLarge}) while root rem scaling applies`,
    );
    const rootFontAfterLarge = await page.evaluate(() => ({
      computed: getComputedStyle(document.documentElement).fontSize,
      inline: document.documentElement.style.fontSize,
    }));
    assert.deepEqual(
      rootFontAfterLarge,
      rootFontBefore,
      "host root font size never touched by Look text size",
    );

    await element.locator('[data-testid="art-off"]').click();
    await waitForCondition(
      async () => (await element.locator(".play-ui").getAttribute("data-art")) === "off",
      5_000,
      "Art Hide applies data-art off",
    );
    assert.equal(
      await element.locator('[data-testid="paint-group"]').count(),
      0,
      "hidden paint controls unmounted",
    );
    const prefsWithArtOff = await readStorageJson(page, PREFS_KEY);
    assert.equal(prefsWithArtOff.paint, "light", "art Hide never overwrites saved paint preference");
    assert.equal(await element.locator(".avatar img").count(), 0, "art off shows no portrait images");
    await captureFull("cp6-look-panel-art-off.png");
    await assertDrawerTabContainment(page, element, 40, "Look with art hidden");

    await element.locator('[data-testid="art-on"]').click();
    await element.locator('[data-testid="paint-group"]').waitFor({ state: "visible", timeout: 5_000 });
    await element.locator('[data-testid="paint-medium"]').click();
    await waitForCondition(
      async () => (await element.locator(".play-ui").getAttribute("data-paint")) === "medium",
      5_000,
      "paint Blurred preference applies",
    );
    await element.locator('[data-testid="paint-light"]').click();

    await closeLookWithEscape(page, element);
    await browserProof.reloadTavola(page);
    await openCp6Campaign();
    assert.equal(
      await element.locator(".play-ui").getAttribute("data-text-size"),
      "large",
      "Larger text survives reload",
    );
    assert.equal(
      await element.locator(".play-ui").getAttribute("data-art"),
      "on",
      "Show art survives reload",
    );
    assert.equal(await element.locator(".play-ui").getAttribute("data-paint"), "light");
    assert.equal(await element.locator(".play-ui").getAttribute("data-mode"), "dark");

    await openLook(page, element);
    await element.locator('[data-testid="size-standard"]').click();
    await closeLookWithEscape(page, element);
    const proseFontBackStandard = await readProseFontPx();
    const rootFontAtEnd = await page.evaluate(() => getComputedStyle(document.documentElement).fontSize);
    assert.equal(rootFontAtEnd, rootFontBefore.computed, "host root font unchanged after text size cycle");
    assert.ok(Math.abs(proseFontBackStandard - proseFontStandard) < 0.5, "Standard text restores prose size");

    results.lookChoices = {
      themeSyncedToLegacyKey: true,
      autoThemeFollowsDevice: autoMatchesDevice,
      rootFontBefore: rootFontBefore.computed,
      rootFontAfterLarge: rootFontAfterLarge.computed,
      rootFontInlineUntouched: rootFontAfterLarge.inline === rootFontBefore.inline,
      proseStandardPx: proseFontStandard,
      proseLargePx: proseFontLarge,
      artOffKeepsSavedPaint: prefsWithArtOff.paint === "light",
      paintUnmountedWhenArtOff: true,
      lookTabContainedVisibleOnly: true,
      lookPersistsAcrossReload: true,
    };

    // D. Ideas click-only preference on real scrolling (phone 390x700): Ideas
    //    stay collapsed by default per head, click toggles and persists the
    //    preference, scroll never changes open state or preference, drafts kept.
    await page.setViewportSize({ width: 390, height: 700 });
    await delay(350);
    await ensurePhoneDockExpandedLocal(page, element);
    await openLook(page, element);
    await element.locator('[data-testid="ideas-shown"]').click();
    await closeLookWithEscape(page, element);

    await browserProof.reloadTavola(page);
    await openCp6Campaign();
    await ensurePhoneDockExpandedLocal(page, element);
    assert.equal((await readStorageJson(page, PREFS_KEY)).ideasHidden, false);
    assert.equal(await ideasOpenNow(element), false, "Ideas start collapsed per head");

    await focusStoryScroller(page);
    await scrollStoryTo(page, "top");
    await delay(120);
    await scrollStoryTo(page, "bottom");
    await delay(200);
    assert.equal(await ideasOpenNow(element), false, "scroll never opens Ideas or changes open state");
    assert.equal(
      (await readStorageJson(page, PREFS_KEY)).ideasHidden,
      false,
      "scroll never writes ideasHidden",
    );

    await ensurePhoneDockExpandedLocal(page, element);
    await element.locator('[data-testid="ideas-toggle"]').click();
    await waitForCondition(async () => (await ideasOpenNow(element)) === true, 5_000, "click opens Ideas");
    assert.equal(
      (await readStorageJson(page, PREFS_KEY)).ideasHidden,
      false,
      "open click sets ideasHidden false",
    );

    const draftText = "CP6 draft kept while Ideas toggle.";
    await element.locator('[data-testid="composer-text"]').fill(draftText);
    await focusStoryScroller(page);
    await scrollStoryTo(page, "top");
    await delay(120);
    await scrollStoryTo(page, "bottom");
    await delay(200);
    assert.equal(
      await ideasOpenNow(element),
      true,
      "manual Ideas open survives scrolling (CP4/CP5 semantics)",
    );
    assert.equal(
      (await readStorageJson(page, PREFS_KEY)).ideasHidden,
      false,
      "scroll did not alter preference",
    );

    await element.locator('[data-testid="ideas-toggle"]').click();
    await waitForCondition(async () => (await ideasOpenNow(element)) === false, 5_000, "click hides Ideas");
    assert.equal(
      (await readStorageJson(page, PREFS_KEY)).ideasHidden,
      true,
      "hide click writes ideasHidden true",
    );
    assert.equal(
      await element.locator('[data-testid="composer-text"]').inputValue(),
      draftText,
      "draft kept on Ideas hide",
    );

    await focusStoryScroller(page);
    await scrollStoryTo(page, "top");
    await delay(120);
    await scrollStoryTo(page, "bottom");
    await delay(200);
    assert.equal(await ideasOpenNow(element), false, "closed Ideas stay closed on scroll");
    assert.equal(
      (await readStorageJson(page, PREFS_KEY)).ideasHidden,
      true,
      "ideasHidden stays true on scroll",
    );

    await browserProof.reloadTavola(page);
    await openCp6Campaign();
    await ensurePhoneDockExpandedLocal(page, element);
    assert.equal(await ideasOpenNow(element), false, "Ideas collapsed after reload");
    assert.equal((await readStorageJson(page, PREFS_KEY)).ideasHidden, true, "ideasHidden survives reload");
    assert.equal(
      await element.locator('[data-testid="composer-text"]').inputValue(),
      draftText,
      "draft survives reload with Ideas",
    );

    await element.locator('[data-testid="ideas-toggle"]').click();
    await waitForCondition(
      async () => (await ideasOpenNow(element)) === true,
      5_000,
      "show click opens Ideas again",
    );
    assert.equal(
      (await readStorageJson(page, PREFS_KEY)).ideasHidden,
      false,
      "show click clears hidden preference",
    );

    // Look Ideas control also changes preference on explicit click and closes an open panel on Hidden.
    await openLook(page, element);
    await element.locator('[data-testid="ideas-hidden"]').click();
    assert.equal(
      (await readStorageJson(page, PREFS_KEY)).ideasHidden,
      true,
      "Look Hidden sets ideasHidden true",
    );
    await closeLookWithEscape(page, element);
    assert.equal(await ideasOpenNow(element), false, "Look Hidden closed the open Ideas panel");
    await openLook(page, element);
    await element.locator('[data-testid="ideas-shown"]').click();
    await closeLookWithEscape(page, element);

    await captureFull("cp6-phone-ideas-pref-390x700.png");
    results.ideasPreference = {
      collapsedByDefaultOnHead: true,
      scrollNeverChangedOpenOrPreference: true,
      manualOpenKeptAcrossScroll: true,
      clickHidePersistedAcrossReload: true,
      showClickClearedPreference: true,
      lookControlsWorkOnClick: true,
      draftKeptAcrossTogglesAndReload: true,
    };

    // E. Motion Match Marinara / On, live host store subscription, device media,
    //    no Off, never writes Engine settings or localStorage fallback.
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await delay(350);
    await openCp6Campaign();
    assert.ok(
      initialHostReduce !== null && typeof initialHostReduce === "boolean",
      "host reduceAmbientEffects boolean exposed",
    );
    assert.equal(await element.locator("script").count(), 0);

    const motionMatrix = [];
    const setLookMotion = async (whichTestId) => {
      await openLook(page, element);
      const btn = element.locator(`[data-testid="${whichTestId}"]`);
      if ((await btn.getAttribute("aria-pressed")) !== "true") await btn.click();
      await closeLookWithEscape(page, element);
    };

    await setHostReduce(page, false);
    await setLookMotion("motion-match");
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await delay(100);
    assert.equal(
      await reducedClassPresent(element),
      false,
      "Match with host off and device no-preference: motion allowed",
    );

    await setHostReduce(page, true);
    await waitForCondition(
      async () => await reducedClassPresent(element),
      5_000,
      "live host reduce true applies reduce-motion without reload",
    );
    motionMatrix.push({
      motion: "match",
      hostReduce: true,
      deviceReduce: false,
      reduced: await reducedClassPresent(element),
    });

    await setHostReduce(page, false);
    await waitForCondition(
      async () => !(await reducedClassPresent(element)),
      5_000,
      "live host reduce false removes reduce-motion without reload",
    );
    motionMatrix.push({
      motion: "match",
      hostReduce: false,
      deviceReduce: false,
      reduced: await reducedClassPresent(element),
    });

    // Device media query change with Match and host off.
    await page.emulateMedia({ reducedMotion: "reduce" });
    await waitForCondition(
      async () => await reducedClassPresent(element),
      5_000,
      "Match follows device prefers-reduced-motion",
    );
    motionMatrix.push({
      motion: "match",
      hostReduce: false,
      deviceReduce: true,
      reduced: await reducedClassPresent(element),
    });
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await waitForCondition(
      async () => !(await reducedClassPresent(element)),
      5_000,
      "device back to no-preference removes reduce-motion",
    );

    // On forces reduction while host and device are both off, and never writes Engine settings/localStorage.
    await openLook(page, element);
    const motionLabels = await element.locator('[data-testid="motion-seg"] button').allTextContents();
    assert.deepEqual(
      motionLabels.map((s) => s.trim()),
      ["Match Marinara", "On"],
      "motion options are exactly Match Marinara and On",
    );
    const engineUiBeforeLookClick = await readStorageRaw(page, "marinara-engine-ui");
    await element.locator('[data-testid="motion-on"]').click();
    const hostWhileTavolaOn = await readHostReduce(page);
    const engineUiAfterOnClick = await readStorageRaw(page, "marinara-engine-ui");
    assert.equal(hostWhileTavolaOn, false, "Tavola On never wrote host reduceAmbientEffects");
    assert.equal(engineUiAfterOnClick, engineUiBeforeLookClick, "Tavola On never wrote Engine localStorage");
    await closeLookWithEscape(page, element);
    assert.equal(
      await reducedClassPresent(element),
      true,
      "On forces reduce-motion with host and device off",
    );
    motionMatrix.push({ motion: "on", hostReduce: false, deviceReduce: false, reduced: true });

    // Device prefers-reduced-motion must not animate TumblingDie when motion is match + device reduce; also engine localStorage ignored.
    await setLookMotion("motion-match");
    assert.equal(await reducedClassPresent(element), false, "back to Match clears Tavola-only On");
    const poisonedUi = await page.evaluate(() => {
      const raw = window.localStorage.getItem("marinara-engine-ui");
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      parsed.state.reduceAmbientEffects = true;
      window.localStorage.setItem("marinara-engine-ui", JSON.stringify(parsed));
      window.dispatchEvent(new StorageEvent("storage", { key: "marinara-engine-ui" }));
      return raw;
    });
    await delay(200);
    assert.equal(
      await reducedClassPresent(element),
      false,
      "editing Engine localStorage alone never changes Tavola motion",
    );
    if (poisonedUi !== null) {
      await page.evaluate((raw) => window.localStorage.setItem("marinara-engine-ui", raw), poisonedUi);
    }

    results.motion = {
      hostStoreAvailable: true,
      motionOptions: motionLabels.map((s) => s.trim()),
      matrix: motionMatrix,
      liveHostSubscriptionWithoutReload: true,
      tavolaOnLeftHostSettingFalse: hostWhileTavolaOn === false,
      tavolaOnLeftEngineLocalStorageUnchanged: engineUiAfterOnClick === engineUiBeforeLookClick,
      engineLocalStorageFallbackAbsent: true,
    };

    // F. Staged instant reveal in both motion modes, modal focus containment and
    //    focus retention during a reveal that completes under Look.
    await setHostReduce(page, false);
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await setLookMotion("motion-match");
    await openCp6Campaign();

    const instant1Text = `Cross the flooded stair before the surge climbs higher. ${SCRIPTED_MARKERS.checkInstant}`;
    const act1 = await browserProof.sendActViaUi(page, { kind: "do", text: instant1Text });
    const instant1TurnId = act1.body.turnId;
    const staged1 = element.locator('[data-testid="instant-check-card"]');
    await staged1.waitFor({ state: "visible", timeout: 45_000 });
    await waitForCondition(
      async () => (await element.locator(".play-ui .dock").getAttribute("data-reader-ready")) === "true",
      20_000,
      "first instant reader ready",
    );
    await waitForCondition(
      async () =>
        (await staged1.getAttribute("data-phase")) === "staged" &&
        !(await element.locator('[data-testid="instant-check-roll"]').isDisabled()),
      10_000,
      "first instant staged Roll enabled",
    );
    const article1 = element.locator(`article[data-turn-id="${instant1TurnId}"]`);
    assert.equal(
      await article1.locator('[data-testid="story"]').count(),
      0,
      "instant 1 prose concealed while staged",
    );
    assert.equal(
      await article1.locator('[data-testid="roll-result"]').count(),
      0,
      "instant 1 roll concealed while staged",
    );
    assert.equal(
      await element.locator('[data-testid="ideas"]').count(),
      0,
      "instant 1 Ideas held back while staged",
    );
    assert.equal(
      await staged1.locator("button").count(),
      1,
      "staged instant has only Roll button, no Back off",
    );

    // Look modal over staged instant card traps focus on visible controls and keeps layout inert.
    await openLook(page, element);
    assert.equal(
      await element.evaluate((host) => host.shadowRoot.querySelector(".play-ui-layout")?.inert === true),
      true,
    );
    await assertDrawerTabContainment(page, element, 30, "Look over staged instant");
    await closeLookWithEscape(page, element);

    // Non-reduced reveal triggered then Look opened before 600ms timer ends.
    await installPhaseObserver(page);
    nonGetApi.length = 0;
    const callsBeforeInstant1Reveal = provider.totalCalls();
    const rollBtn1 = element.locator('[data-testid="instant-check-roll"]');
    await rollBtn1.focus();
    await page.keyboard.press("Enter");
    await page.evaluate(() => {
      document
        .querySelector("marinara-capability-tavola")
        ?.shadowRoot?.querySelector('[data-testid="look-button"]')
        ?.click();
    });
    await element.locator('[data-testid="play-drawer"]').waitFor({ state: "visible", timeout: 5_000 });
    await article1.locator('[data-testid="roll-result"]').waitFor({ state: "visible", timeout: 10_000 });
    const phases1 = await readPhasesAndStop(page);
    assert.ok(
      phases1.includes("rolling"),
      `non-reduced reveal passed through rolling phase: ${JSON.stringify(phases1)}`,
    );

    const modalStillOpenAfterReveal = await element.evaluate((host) => {
      const root = host.shadowRoot;
      const dialog = root?.querySelector('[data-testid="play-drawer"]');
      const layout = root?.querySelector(".play-ui-layout");
      const active = root?.activeElement;
      return Boolean(dialog && layout?.inert && active && dialog.contains(active));
    });
    assert.equal(
      modalStillOpenAfterReveal,
      true,
      "reveal finishing under Look keeps focus inside modal and layout inert",
    );

    const readerAfter1 = await ctx.api(
      `/api/tavola/campaigns/${encodeURIComponent(campaignId)}/reader?tipTurnId=${encodeURIComponent(instant1TurnId)}`,
    );
    const turn1Reader = readerAfter1.json.turns.find((t) => t.id === instant1TurnId);
    const expectedLine1 = formatReaderTurnRoll(turn1Reader, readerAfter1.json.turns).line;
    await waitForCondition(
      async () => (await liveRegionText(element)).includes(expectedLine1),
      10_000,
      "non-reduced reveal under Look still announces stored roll line",
    );
    assert.deepEqual(nonGetApi, [], "staged reveal 1 made zero non-GET API requests");
    assert.equal(provider.totalCalls(), callsBeforeInstant1Reveal, "staged reveal 1 made zero model calls");

    await closeLookWithEscape(page, element);
    const domOrder1 = await article1.evaluate((art) => {
      const result = art.querySelector('[data-testid="roll-result"]');
      const prose = art.querySelector('[data-testid="story"]');
      if (!result || !prose) return "missing";
      return result.compareDocumentPosition(prose) & Node.DOCUMENT_POSITION_FOLLOWING
        ? "result-before-prose"
        : "wrong";
    });
    assert.equal(domOrder1, "result-before-prose", "instant 1 result before prose in DOM order");
    assert.equal(await article1.locator('[data-testid="story"]').count(), 1);
    await element.locator('[data-testid="ideas"]').waitFor({ state: "visible", timeout: 10_000 });
    assert.equal(
      await element.locator('[data-testid="ideas"]').evaluate((d) => d.open),
      false,
      "Ideas return collapsed after reveal",
    );

    // Reduced motion via Look On (host and device both off) -> immediate reveal, same order and announcement.
    await setLookMotion("motion-on");
    assert.equal(await reducedClassPresent(element), true, "Look On active before second instant");
    assert.equal(
      await page.evaluate(() => window.matchMedia("(prefers-reduced-motion: reduce)").matches),
      false,
      "device media is no-preference",
    );
    assert.equal(await readHostReduce(page), false, "host setting still false");

    const instant2Text = `Cross the flooded stair before the surge climbs higher. ${SCRIPTED_MARKERS.checkInstant}`;
    const act2 = await browserProof.sendActViaUi(page, { kind: "do", text: instant2Text });
    const instant2TurnId = act2.body.turnId;
    const staged2 = element.locator('[data-testid="instant-check-card"]');
    await staged2.waitFor({ state: "visible", timeout: 45_000 });
    await waitForCondition(
      async () =>
        (await element.locator(".play-ui .dock").getAttribute("data-reader-ready")) === "true" &&
        (await staged2.getAttribute("data-phase")) === "staged" &&
        !(await element.locator('[data-testid="instant-check-roll"]').isDisabled()),
      20_000,
      "second instant staged Roll enabled under reduced motion",
    );
    const article2 = element.locator(`article[data-turn-id="${instant2TurnId}"]`);
    assert.equal(
      await article2.locator('[data-testid="story"]').count(),
      0,
      "instant 2 prose concealed while staged",
    );
    assert.equal(
      await article2.locator('[data-testid="roll-result"]').count(),
      0,
      "instant 2 roll concealed while staged",
    );

    await installPhaseObserver(page);
    nonGetApi.length = 0;
    const callsBeforeInstant2Reveal = provider.totalCalls();
    await element.locator('[data-testid="instant-check-roll"]').focus();
    await page.keyboard.press("Enter");
    await article2.locator('[data-testid="roll-result"]').waitFor({ state: "visible", timeout: 5_000 });
    const phases2 = await readPhasesAndStop(page);
    assert.equal(
      phases2.includes("rolling"),
      false,
      `reduced reveal skipped rolling phase: ${JSON.stringify(phases2)}`,
    );
    assert.equal(await staged2.count(), 0, "reduced reveal removed staged card immediately");

    const readerAfter2 = await ctx.api(
      `/api/tavola/campaigns/${encodeURIComponent(campaignId)}/reader?tipTurnId=${encodeURIComponent(instant2TurnId)}`,
    );
    const turn2Reader = readerAfter2.json.turns.find((t) => t.id === instant2TurnId);
    const expectedLine2 = formatReaderTurnRoll(turn2Reader, readerAfter2.json.turns).line;
    await waitForCondition(
      async () => (await liveRegionText(element)).includes(expectedLine2),
      10_000,
      "reduced reveal announces stored roll line",
    );
    const domOrder2 = await article2.evaluate((art) => {
      const result = art.querySelector('[data-testid="roll-result"]');
      const prose = art.querySelector('[data-testid="story"]');
      if (!result || !prose) return "missing";
      return result.compareDocumentPosition(prose) & Node.DOCUMENT_POSITION_FOLLOWING
        ? "result-before-prose"
        : "wrong";
    });
    assert.equal(domOrder2, "result-before-prose", "reduced reveal result before prose in DOM order");
    await element.locator('[data-testid="ideas"]').waitFor({ state: "visible", timeout: 10_000 });
    assert.equal(
      await element.locator('[data-testid="ideas"]').evaluate((d) => d.open),
      false,
      "reduced reveal Ideas collapsed",
    );
    assert.deepEqual(nonGetApi, [], "reduced staged reveal made zero non-GET API requests");
    assert.equal(
      provider.totalCalls(),
      callsBeforeInstant2Reveal,
      "reduced staged reveal made zero model calls",
    );
    assert.equal(
      (await article2.locator('[data-testid="roll-line"]').textContent())?.trim(),
      expectedLine2,
      "reduced reveal screen line equals stored formatter line",
    );

    await captureFull("cp6-instant-reduced-reveal-1440.png");
    await browserProof.reloadTavola(page);
    await openCp6Campaign();
    assert.equal(
      await element.locator('[data-testid="instant-check-card"]').count(),
      0,
      "reduced reveal persists across reload",
    );
    assert.equal(
      await element.locator(`article[data-turn-id="${instant2TurnId}"] [data-testid="story"]`).count(),
      1,
      "reduced reveal prose shown after reload",
    );

    results.stagedReveal = {
      nonReduced: {
        sawRollingPhase: phases1.includes("rolling"),
        resultBeforeProse: domOrder1 === "result-before-prose",
        ideasCollapsedAfter: true,
        announcedRollLineUnderOpenModal: true,
        modalFocusKeptAndLayoutInert: modalStillOpenAfterReveal,
        nonGetRequests: 0,
        modelCalls: 0,
      },
      reducedOn: {
        skippedRollingPhase: !phases2.includes("rolling"),
        resultBeforeProse: domOrder2 === "result-before-prose",
        ideasCollapsedAfter: true,
        announcedRollLine: true,
        exactStoredLine: true,
        persistsAcrossReload: true,
        nonGetRequests: 0,
        modelCalls: 0,
      },
    };

    // Restore motion to Match Marinara for check hint segment.
    await setLookMotion("motion-match");

    // G. Check hint at 390x700: above check, inside scroller, above quiet-table
    //    veil and undimmed, visible prose, no fresh/reset, modal focus, Use retires.
    const check1Act = await browserProof.sendActViaUi(page, {
      kind: "do",
      text: `Cross the flooded stair toward the lantern tower. ${SCRIPTED_MARKERS.checkRoll}`,
    });
    const checkTurnId = check1Act.body.turnId;
    await element.locator('[data-testid="pending-check"]').waitFor({ state: "visible", timeout: 40_000 });
    await waitForCondition(
      async () => (await element.locator(".play-ui .dock").getAttribute("data-reader-ready")) === "true",
      20_000,
      "check 1 reader ready",
    );
    const checkHint = element.locator('[data-testid="hint-check"]');
    await checkHint.waitFor({ state: "visible", timeout: 15_000 });
    assert.equal(await element.locator("[data-hint]").count(), 1, "only the check hint on a check Turn");
    const checkSlot = await readStorageJson(page, HINTS_KEY);
    assert.equal(checkSlot.turnId, checkTurnId, "check hint claimed the check Turn ID");
    assert.equal(checkSlot.hintId, "check");

    await page.setViewportSize({ width: 390, height: 700 });
    await delay(400);
    await browserProof.closeMobileSidebar(page);

    const phoneGeometry = await element.evaluate((host) => {
      const root = host.shadowRoot;
      const sc = root.querySelector('[data-testid="story-scroll"]');
      const hint = root.querySelector('[data-testid="hint-check"]');
      const panel = root.querySelector('[data-testid="pending-check"]');
      if (!sc || !hint || !panel) return { missing: true };
      const maxScroll = Math.max(0, sc.scrollHeight - sc.clientHeight);
      const proseParas = [...root.querySelectorAll(".play-ui .prose p")];
      const proseAt = () => {
        const r = sc.getBoundingClientRect();
        let sum = 0;
        for (const p of proseParas) {
          const pr = p.getBoundingClientRect();
          sum += Math.max(0, Math.min(pr.bottom, r.bottom) - Math.max(pr.top, r.top));
        }
        return Math.round(sum);
      };
      const candidates = new Set();
      for (let i = 0; i <= 120; i += 1) {
        candidates.add(Math.round((maxScroll * i) / 120));
      }
      // Also add targeted offsets around the hint and check positions.
      const sr0 = sc.getBoundingClientRect();
      const hr0 = hint.getBoundingClientRect();
      for (let delta = -400; delta <= 400; delta += 2) {
        const t = Math.round(sc.scrollTop + (hr0.top - sr0.top) + delta);
        if (t >= 0 && t <= maxScroll) candidates.add(t);
      }
      for (const p of proseParas) {
        const baseTop = sc.scrollTop + (p.getBoundingClientRect().bottom - sr0.top);
        for (let band = 0; band <= 140; band += 3) {
          const t = Math.round(baseTop - band);
          if (t >= 0 && t <= maxScroll) candidates.add(t);
        }
      }
      let bestTop = 0;
      let bestScore = -1;
      let bestState = null;
      for (const top of candidates) {
        sc.scrollTo({ top, behavior: "instant" });
        const sr = sc.getBoundingClientRect();
        const hr = hint.getBoundingClientRect();
        const pr = panel.getBoundingClientRect();
        const checkVisPx = Math.max(0, Math.min(pr.bottom, sr.bottom) - Math.max(pr.top, sr.top));
        const hintOk =
          hr.top >= sr.top - 1 &&
          hr.bottom <= sr.bottom + 1 &&
          hr.bottom <= pr.top + 1 &&
          hr.top >= 0 &&
          hr.bottom <= window.innerHeight + 1;
        const quietOk = checkVisPx >= Math.min(pr.height, sr.height) * 0.3 + 1;
        if (!hintOk || !quietOk) continue;
        const score = proseAt();
        if (score > bestScore) {
          bestScore = score;
          bestTop = top;
          bestState = { hintOk, checkVisPx: Math.round(checkVisPx), quietThreshold: pr.height * 0.3 };
        }
      }
      sc.scrollTo({ top: bestTop, behavior: "instant" });
      sc.dispatchEvent(new Event("scroll"));
      return { positioned: bestState !== null, bestTop, bestScore, ...bestState };
    });
    assert.ok(
      !phoneGeometry.missing && phoneGeometry.positioned,
      `positioned check hint framing: ${JSON.stringify(phoneGeometry)}`,
    );

    await waitForCondition(
      async () =>
        element.evaluate((host) => {
          const root = host.shadowRoot;
          const scrim = root?.querySelector(".quiet-scrim");
          return Boolean(scrim && parseFloat(getComputedStyle(scrim).opacity) >= 0.95);
        }),
      5_000,
      "quiet-table veil active (scrim opacity 1) for check hint test",
    );

    const hintMeasure = await element.evaluate((host) => {
      const root = host.shadowRoot;
      const sc = root.querySelector('[data-testid="story-scroll"]');
      const hint = root.querySelector('[data-testid="hint-check"]');
      const panel = root.querySelector('[data-testid="pending-check"]');
      const scrim = root.querySelector(".quiet-scrim");
      const sr = sc.getBoundingClientRect();
      const hr = hint.getBoundingClientRect();
      const pr = panel.getBoundingClientRect();
      const hintOpacity = getComputedStyle(hint).opacity;
      const hintZ = parseFloat(getComputedStyle(hint).zIndex);
      const scrimZ = parseFloat(getComputedStyle(scrim).zIndex);

      const inset = 8;
      const points = [
        [hr.left + inset, hr.top + inset],
        [hr.right - inset, hr.top + inset],
        [hr.left + inset, hr.bottom - inset],
        [hr.right - inset, hr.bottom - inset],
        [(hr.left + hr.right) / 2, (hr.top + hr.bottom) / 2],
      ];
      const okBtn = hint.querySelector('[data-testid="hint-check-got-it"]');
      const br = okBtn.getBoundingClientRect();
      points.push([(br.left + br.right) / 2, (br.top + br.bottom) / 2]);
      const hitResults = points.map(([x, y]) => {
        const hit = root.elementFromPoint(x, y);
        return Boolean(hit && (hit === hint || hint.contains(hit)));
      });

      let visibleProsePx = 0;
      for (const p of root.querySelectorAll(".play-ui .prose p")) {
        const r = p.getBoundingClientRect();
        visibleProsePx += Math.max(0, Math.min(r.bottom, sr.bottom) - Math.max(r.top, sr.top));
      }
      visibleProsePx = Math.round(visibleProsePx);

      const hintTextEl = hint.querySelector(".first-note-text");
      const proseEl = root.querySelector(".play-ui .prose p");
      const buttons = [...root.querySelectorAll("button")].map((b) => (b.textContent ?? "").trim());
      const protoButtons = buttons.filter((text) =>
        /reset\s*hints|fresh\s*player|return to the check/iu.test(text),
      );

      return {
        viewport: { width: window.innerWidth, height: window.innerHeight },
        scroller: { top: sr.top, bottom: sr.bottom, height: sr.height },
        hint: { top: hr.top, bottom: hr.bottom, left: hr.left, right: hr.right, height: hr.height },
        check: { top: pr.top, bottom: pr.bottom, height: pr.height },
        hintInsideScroller: hr.top >= sr.top - 1 && hr.bottom <= sr.bottom + 1,
        hintAboveCheck: hr.bottom <= pr.top + 1,
        hintOpacity,
        hintZ,
        scrimZ,
        scrimOpacity: parseFloat(getComputedStyle(scrim).opacity),
        hitResults,
        allHitsInsideHint: hitResults.every(Boolean),
        sameInkAsProse: getComputedStyle(hintTextEl).color === getComputedStyle(proseEl).color,
        visibleProsePx,
        protoButtons,
        dataHintAttrs: [...root.querySelectorAll("[data-hint]")].map((n) => n.getAttribute("data-hint")),
      };
    });

    assert.equal(
      hintMeasure.hintInsideScroller,
      true,
      `check hint fully inside 390x700 scroller: ${JSON.stringify(hintMeasure.hint)} vs ${JSON.stringify(hintMeasure.scroller)}`,
    );
    assert.equal(hintMeasure.hintAboveCheck, true, "check hint sits above the check panel");
    assert.equal(hintMeasure.scrimOpacity >= 0.95, true, "veil is visible underneath");
    assert.equal(hintMeasure.hintOpacity, "1", "check hint opacity 1 (undimmed)");
    assert.ok(hintMeasure.hintZ > hintMeasure.scrimZ, "check hint z-index above veil z-index");
    assert.equal(
      hintMeasure.allHitsInsideHint,
      true,
      `every hit-test point lands on hint, not veil: ${JSON.stringify(hintMeasure.hitResults)}`,
    );
    assert.equal(hintMeasure.sameInkAsProse, true, "check hint text uses full ink colour");
    assert.ok(
      hintMeasure.visibleProsePx > 0,
      `visible story prose at 390x700 with check hint: ${hintMeasure.visibleProsePx}px`,
    );
    assert.deepEqual(hintMeasure.protoButtons, [], "no prototype fresh/reset controls in DOM");
    assert.deepEqual(hintMeasure.dataHintAttrs, ["check"]);

    const overflowCheckHint = await browserProof.measureTavolaOverflow(page);
    assert.equal(
      overflowCheckHint.ok,
      true,
      `390x700 no horizontal overflow with check hint: ${JSON.stringify(overflowCheckHint)}`,
    );

    // Scroll check hint and check into clean framing for screenshot proof as well.
    await captureFull("cp6-check-hint-390x700.png");
    writeFileSync(
      path.join(ctx.evidenceDir, "cp6-check-hint-geometry.json"),
      `${JSON.stringify({ ...hintMeasure, framing: phoneGeometry, overflowOk: overflowCheckHint.ok }, null, 2)}\n`,
    );

    // Look modal above check hint at 390x700: layout inert, hint unfocusable, Tab contained, Escape restores.
    await openLook(page, element);
    assert.equal(
      await element.evaluate((host) => host.shadowRoot.querySelector(".play-ui-layout")?.inert === true),
      true,
    );
    assert.equal(
      await element.locator('[data-testid="hint-check"]').count(),
      0,
      "check hint hidden while modal owns focus",
    );
    await assertDrawerTabContainment(page, element, 35, "Look over check hint at 390x700");
    await closeLookWithEscape(page, element);
    await checkHint.waitFor({ state: "visible", timeout: 5_000 });

    // Use (Roll) retires check hint permanently, so next check Turn shows no check hint.
    await page.setViewportSize({ width: 1440, height: 900 });
    await delay(350);
    const checkRollBtn = element.locator('[data-testid="check-roll"]');
    await checkRollBtn.scrollIntoViewIfNeeded();
    await checkRollBtn.click();
    await waitForCondition(
      async () => (await element.locator('[data-testid="pending-check"]').count()) === 0,
      45_000,
      "check 1 Roll resolves",
    );
    const afterRollHints = await readStorageJson(page, HINTS_KEY);
    assert.ok(afterRollHints.retiredIds.includes("check"), "using Roll retired check hint permanently");

    const check2Act = await browserProof.sendActViaUi(page, {
      kind: "do",
      text: `Cross the flooded stair again. ${SCRIPTED_MARKERS.checkRoll}`,
    });
    await element.locator('[data-testid="pending-check"]').waitFor({ state: "visible", timeout: 40_000 });
    await delay(350);
    assert.equal(
      await element.locator('[data-testid="hint-check"]').count(),
      0,
      "check hint never returns on second pending check",
    );
    assert.ok((await element.locator("[data-hint]").count()) <= 1, "at most one hint on second check Turn");
    const backOffBtn = element.locator('[data-testid="check-back-off"]').first();
    await backOffBtn.scrollIntoViewIfNeeded();
    await backOffBtn.click();
    await waitForCondition(
      async () => (await element.locator('[data-testid="pending-check"]').count()) === 0,
      45_000,
      "second check Back off resolves",
    );

    // ?fresh=1 never resets retired hints, and no Reset control exists.
    await page.goto(`${ctx.engineBase}/?fresh=1`, { waitUntil: "domcontentloaded", timeout: 60_000 });
    await browserProof.ensureTavolaOpen(page);
    await browserProof.waitForTavolaScreen(page);
    const hintsAfterFreshQuery = await readStorageJson(page, HINTS_KEY);
    assert.ok(
      hintsAfterFreshQuery.retiredIds.includes("check"),
      "?fresh=1 does not clear retired check hint",
    );
    assert.ok(hintsAfterFreshQuery.retiredIds.includes("turn"), "?fresh=1 does not clear retired turn hint");
    const resetButtonsAfterFresh = await element.evaluate((host) => {
      const root = host.shadowRoot;
      return [...root.querySelectorAll("button")]
        .map((b) => (b.textContent ?? "").trim())
        .filter((t) => /reset\s*hints|fresh\s*player|return to the check/iu.test(t));
    });
    assert.deepEqual(resetButtonsAfterFresh, [], "no Reset hints or Return to check controls under ?fresh=1");

    results.hintsCheckAndLifecycle = {
      hintAt390x700: hintMeasure,
      modalFocusWithLookOverCheckHint: true,
      useRetiredCheckPermanentlyOnSecondCheck: true,
      freshQueryIgnoredAndNoResetControls: true,
    };

    // H. Corrupt Look/hints storage in real browser recovers with safe defaults.
    await openCp6Campaign();
    await page.evaluate(
      ({ prefsKey, hintsKey }) => {
        window.localStorage.setItem(prefsKey, "{not valid json");
        window.localStorage.setItem(hintsKey, "{broken");
      },
      { prefsKey: PREFS_KEY, hintsKey: HINTS_KEY },
    );
    await browserProof.reloadTavola(page);
    await openCp6Campaign();
    assert.equal(
      await element.locator(".play-ui").getAttribute("data-mode"),
      "dark",
      "corrupt prefs fall back to dark theme",
    );
    assert.equal(
      await element.locator(".play-ui").getAttribute("data-text-size"),
      "standard",
      "corrupt prefs fall back to standard size",
    );
    await openLook(page, element);
    await element.locator('[data-testid="theme-dark"]').click();
    await closeLookWithEscape(page, element);
    const recoveredPrefs = await readStorageJson(page, PREFS_KEY);
    assert.equal(recoveredPrefs.__parseError, undefined, "Look write recovers corrupt JSON to valid object");
    assert.equal(recoveredPrefs.theme, "dark");
    results.corruptBrowserStorage = { recoveredWithDefaultsAndNoCrash: true, rewrittenValidJson: true };

    assert.deepEqual(
      pageErrors,
      [],
      `no uncaught page errors during CP6 browser proof: ${pageErrors.join(" | ")}`,
    );
    assert.deepEqual(
      consoleErrors,
      [],
      `no console errors during CP6 browser proof: ${consoleErrors.join(" | ")}`,
    );
    results.noPageOrConsoleErrors = true;

    writeFileSync(
      path.join(ctx.evidenceDir, "cp6-look-motion-hints.json"),
      `${JSON.stringify(results, null, 2)}\n`,
    );

    return {
      summary:
        "CP6 Look preferences persisted device-locally with CP3 theme key sync, whitelisted parsing, corrupt-storage recovery, scoped Larger text that left host root font size untouched, and art/paint controls with no-art fallback. Play notes defaulted On for the prerelease build with Turn-ID keyed ratings preserved through Look Off/On and History unchanged. Motion offered only Match Marinara and On, followed live host reduceAmbientEffects and device prefers-reduced-motion without reload or Engine storage fallback, and staged instant reveal worked in both modes with identical stored result order and announcements. Ideas preference changed only on explicit clicks while Ideas kept collapsed-by-default semantics and drafts survived. Hints stored only retiredIds/turnId/hintId, hid on irrelevance without replacement, retired permanently on use/Got it, ignored ?fresh=1, and kept the check hint above and undimmed over the active veil at 390x700 with visible prose, visible-only modal focus/inert containment, and zero page or console errors.",
      screenshots,
      ...results,
    };
  } finally {
    watchConsole = false;
    try {
      if (typeof initialHostReduce === "boolean" && originalEngineUiRaw !== null) {
        await page.evaluate(
          ({ value, raw }) => {
            const store = globalThis.__MARINARA_HOST__?.stores?.ui;
            if (store && typeof store.setState === "function")
              store.setState({ reduceAmbientEffects: value });
            if (raw !== null) window.localStorage.setItem("marinara-engine-ui", raw);
          },
          { value: initialHostReduce, raw: originalEngineUiRaw },
        );
      }
    } catch {
      // Context closes next. Best-effort restore of host setting.
    }
    await cp6Context.close().catch(() => undefined);
  }
}

async function ideasOpenNow(element) {
  return element.evaluate((host) => {
    const d = host.shadowRoot?.querySelector('[data-testid="ideas"]');
    return d ? Boolean(d.open) : null;
  });
}
