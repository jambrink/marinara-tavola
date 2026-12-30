import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import path from "node:path";
import * as browserProof from "../browser-proof.mjs";
import { SCRIPTED_MARKERS } from "../scripted-provider.mjs";
import { formatReaderTurnRoll } from "../../../src/client/reader/page.ts";
import { delay } from "../support.mjs";
import {
  createRegisteredContext,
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
  if ((await gotIt.count()) === 0 || !(await gotIt.isVisible().catch(() => false))) {
    throw new Error("The Engine release dialog shows no visible Got it control.");
  }
  await gotIt.click();
  try {
    await dialog.waitFor({ state: "detached", timeout: 5_000 });
  } catch (error) {
    throw new Error("Engine release dialog did not detach after Got it", { cause: error });
  }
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
    await page.evaluate(
      () =>
        new Promise((r) => {
          requestAnimationFrame(() => requestAnimationFrame(r));
        }),
    );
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
  const compact = await element.evaluate((host) => {
    const dock = host.shadowRoot?.querySelector(".play-ui .dock");
    return dock ? parseFloat(dock.getAttribute("data-p") ?? "1") < 0.5 : null;
  });
  if (compact === true) {
    await element.locator('[data-testid="dock-strip-write"]').click();
    await waitForCondition(
      async () =>
        (await element.evaluate((host) => {
          const dock = host.shadowRoot?.querySelector(".play-ui .dock");
          return dock ? parseFloat(dock.getAttribute("data-p") ?? "0") : 0;
        })) >= 0.5,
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

  const { context: cp6Context, page } = await createRegisteredContext(
    ctx,
    {
      viewport: { width: 1440, height: 900 },
      serviceWorkers: "block",
    },
    "cp6-main",
  );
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
    await page.evaluate(
      () =>
        new Promise((r) => {
          requestAnimationFrame(() => requestAnimationFrame(r));
        }),
    );
    await page.screenshot({ path: path.join(ctx.evidenceDir, name), fullPage: false });
    screenshots.push(name);
  };

  const openCp6Campaign = async () => {
    if ((page.viewportSize()?.width ?? 1440) <= 860) await browserProof.closeMobileSidebar(page);
    await openActiveCampaign(page, campaignId);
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
    await page.evaluate(
      () =>
        new Promise((r) => {
          requestAnimationFrame(() => requestAnimationFrame(r));
        }),
    );
    await closeReleaseAnnouncement(page);
    await page.reload({ waitUntil: "domcontentloaded", timeout: 60_000 });
    await browserProof.ensureTavolaOpen(page);
    await browserProof.waitForTavolaScreen(page);
    initialHostReduce = await readHostReduce(page);
    originalEngineUiRaw = await readStorageRaw(page, "marinara-engine-ui");

    await browserProof.backToCampaigns(page);
    // No global-defaults reset: this flow picks its Narrator connection
    // explicitly in Setup, and the flows that exercise global defaults restore
    // their prior values in a finally block.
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
    await browserProof.waitForViewportSettled(page, 1440, 700);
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
    await element.evaluate(
      () =>
        new Promise((r) => {
          requestAnimationFrame(() => requestAnimationFrame(r));
        }),
    );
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
    await element.evaluate(
      () =>
        new Promise((r) => {
          requestAnimationFrame(() => requestAnimationFrame(r));
        }),
    );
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

    // B. Play notes public default Off (0.4.0), Look override On/Off,
    //    Turn-keyed rating, reload persistence, and History unchanged.
    await page.setViewportSize({ width: 1440, height: 900 });
    await browserProof.waitForViewportSettled(page, 1440, 900);
    // Default Off: no turn notes in Play, Look shows playnotes-off pressed.
    assert.equal(
      await element.locator('[data-testid="turn-notes"]').count(),
      0,
      "Play notes hidden in Play by default (public release)",
    );
    await openLook(page, element);
    assert.equal(await element.locator('[data-testid="theme-dark"]').getAttribute("aria-pressed"), "true");
    assert.equal(await element.locator('[data-testid="art-on"]').getAttribute("aria-pressed"), "true");
    assert.equal(await element.locator('[data-testid="paint-light"]').getAttribute("aria-pressed"), "true");
    assert.equal(await element.locator('[data-testid="size-standard"]').getAttribute("aria-pressed"), "true");
    assert.equal(await element.locator('[data-testid="ideas-shown"]').getAttribute("aria-pressed"), "true");
    assert.equal(await element.locator('[data-testid="playnotes-off"]').getAttribute("aria-pressed"), "true");
    assert.equal(await element.locator('[data-testid="hints-on"]').getAttribute("aria-pressed"), "true");
    assert.equal(await element.locator('[data-testid="motion-match"]').getAttribute("aria-pressed"), "true");

    // Enable Play notes through Look.
    await element.locator('[data-testid="playnotes-on"]').click();
    await waitForCondition(
      async () =>
        (await element.locator('[data-testid="playnotes-on"]').getAttribute("aria-pressed")) === "true",
      5_000,
      "Look Play notes On pressed",
    );
    await closeLookWithEscape(page, element);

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

    // Disable Play notes through Look; notes hide in Play.
    await openLook(page, element);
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
      defaultOffInPublicRelease: true,
      onShowsPlayAndPersistsReload: true,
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

    // D. Look Ideas Shown/Hidden has honest visible effect on the Ideas summary:
    //    Hidden removes the summary from the writing bar, Shown restores it
    //    collapsed. Summary clicks only open/close the panel and never write
    //    ideasHidden. Scroll never writes either, and drafts survive.
    await page.setViewportSize({ width: 390, height: 700 });
    await browserProof.waitForViewportSettled(page, 390, 700);
    await ensurePhoneDockExpandedLocal(page, element);
    await openLook(page, element);
    await element.locator('[data-testid="ideas-shown"]').click();
    await closeLookWithEscape(page, element);

    await browserProof.reloadTavola(page);
    await openCp6Campaign();
    await ensurePhoneDockExpandedLocal(page, element);
    assert.equal((await readStorageJson(page, PREFS_KEY)).ideasHidden, false);
    assert.equal(await element.locator('[data-testid="ideas"]').count(), 1, "summary shown by default");
    // Approved phone behavior (design item 4): the strip tap in
    // ensurePhoneDockExpandedLocal opens Ideas unless Look-hidden or
    // player-closed. Establish a deterministic closed state for the
    // summary-click checks below: if the strip tap opened Ideas, close them
    // with the toggle (a player click, which never writes ideasHidden).
    if (await ideasOpenNow(element)) {
      await element.locator('[data-testid="ideas-toggle"]').click();
      await waitForCondition(
        async () => (await ideasOpenNow(element)) === false,
        5_000,
        "Ideas closed after strip-tap open for deterministic summary-click checks",
      );
    }
    assert.equal(await ideasOpenNow(element), false, "Ideas closed before summary-click checks");

    // Summary click opens and closes the panel without touching ideasHidden.
    await element.locator('[data-testid="ideas-toggle"]').click();
    await waitForCondition(
      async () => (await ideasOpenNow(element)) === true,
      5_000,
      "summary click opens Ideas",
    );
    assert.equal(
      (await readStorageJson(page, PREFS_KEY)).ideasHidden,
      false,
      "summary open click leaves ideasHidden false",
    );
    await element.locator('[data-testid="ideas-toggle"]').click();
    await waitForCondition(
      async () => (await ideasOpenNow(element)) === false,
      5_000,
      "summary click closes Ideas",
    );
    assert.equal(
      (await readStorageJson(page, PREFS_KEY)).ideasHidden,
      false,
      "summary close click leaves ideasHidden false",
    );
    assert.equal(
      await element.locator('[data-testid="ideas"]').count(),
      1,
      "summary stays present after close",
    );

    // Look Hidden removes the Ideas summary from the writing bar with visible effect.
    await openLook(page, element);
    await element.locator('[data-testid="ideas-hidden"]').click();
    assert.equal(
      (await readStorageJson(page, PREFS_KEY)).ideasHidden,
      true,
      "Look Hidden stores ideasHidden true",
    );
    await closeLookWithEscape(page, element);
    assert.equal(
      await element.locator('[data-testid="ideas"]').count(),
      0,
      "Hidden removes Ideas summary from DOM",
    );
    assert.equal(
      await element.locator('[data-testid="ideas-panel"]').count(),
      0,
      "Hidden leaves no Ideas panel",
    );

    // Reload keeps Hidden visible effect across reload.
    await browserProof.reloadTavola(page);
    await openCp6Campaign();
    await ensurePhoneDockExpandedLocal(page, element);
    assert.equal(
      await element.locator('[data-testid="ideas"]').count(),
      0,
      "Hidden summary state survives reload",
    );
    await captureFull("cp6-phone-ideas-hidden-390x700.png");

    // Look Shown restores the summary collapsed, even when it was open before Look opened.
    await openLook(page, element);
    await element.locator('[data-testid="ideas-shown"]').click();
    await closeLookWithEscape(page, element);
    const ideasDetailsAfterShown = element.locator('[data-testid="ideas"]');
    await ideasDetailsAfterShown.waitFor({ state: "visible", timeout: 10_000 });
    assert.equal(
      await ideasDetailsAfterShown.evaluate((d) => d.open),
      false,
      "Shown restores Ideas collapsed",
    );

    const draftText = "CP6 draft kept while Ideas toggle.";
    await element.locator('[data-testid="composer-text"]').fill(draftText);
    await element.locator('[data-testid="ideas-toggle"]').click();
    await waitForCondition(
      async () => (await ideasOpenNow(element)) === true,
      5_000,
      "summary opens Ideas before Shown restore",
    );
    await openLook(page, element);
    // Press Shown while Ideas panel is open behind Look: state and effect stay honest (collapsed).
    await element.locator('[data-testid="ideas-shown"]').click();
    await closeLookWithEscape(page, element);
    assert.equal(await element.locator('[data-testid="ideas"]').count(), 1, "Shown keeps summary present");
    assert.equal(await ideasOpenNow(element), false, "Shown restores open Ideas panel to collapsed");
    assert.equal(
      await element.locator('[data-testid="composer-text"]').inputValue(),
      draftText,
      "draft kept through Look Ideas visibility changes",
    );

    // Scroll changes neither open state nor ideasHidden, and summary accessibility stays intact.
    const ideasAriaControls = await element
      .locator('[data-testid="ideas-toggle"]')
      .getAttribute("aria-controls");
    assert.equal(ideasAriaControls, "tavola-ideas-panel", "CP4 summary aria-controls preserved");
    await focusStoryScroller(page);
    await scrollStoryTo(page, "top");
    await browserProof.waitForScrollSettled(page);
    await scrollStoryTo(page, "bottom");
    await browserProof.waitForScrollSettled(page);
    assert.equal(
      (await readStorageJson(page, PREFS_KEY)).ideasHidden,
      false,
      "scroll never writes ideasHidden",
    );
    assert.equal(await element.locator('[data-testid="ideas"]').count(), 1, "scroll never removes summary");
    assert.equal(
      await element.locator('[data-testid="composer-text"]').inputValue(),
      draftText,
      "draft kept on scroll",
    );

    await captureFull("cp6-phone-ideas-pref-390x700.png");
    results.ideasPreference = {
      hiddenRemovesSummaryVisibleEffect: true,
      hiddenPersistsAcrossReload: true,
      shownRestoresSummaryCollapsed: true,
      shownRestoresCollapsedFromOpenPanel: true,
      summaryClickTogglesOpenOnlyNotPreference: true,
      scrollNeverWritesPreferenceOrSummaryVisibility: true,
      summaryAriaControlsKept: ideasAriaControls,
      draftKeptThroughAllChanges: true,
    };

    // E. Motion Match Marinara / On, live host store subscription, device media,
    //    no Off, never writes Engine settings or localStorage fallback.
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.evaluate(
      () =>
        new Promise((r) => {
          requestAnimationFrame(() => requestAnimationFrame(r));
        }),
    );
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
    await page.evaluate(
      () =>
        new Promise((r) => {
          requestAnimationFrame(() => requestAnimationFrame(r));
        }),
    );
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
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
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
    await page.evaluate(
      (hintsKey) =>
        window.localStorage.setItem(
          hintsKey,
          JSON.stringify({ retiredIds: ["turn", "here"], turnId: null, hintId: null }),
        ),
      HINTS_KEY,
    );
    await browserProof.reloadTavola(page);
    await openCp6Campaign();

    const readerBeforeInstant1 = await ctx.api(
      `/api/tavola/campaigns/${encodeURIComponent(campaignId)}/reader`,
    );
    const preInstant1HeadId = readerBeforeInstant1.json.headTurnId;
    const preInstant1HeadTurn = readerBeforeInstant1.json.turns.find((t) => t.id === preInstant1HeadId);
    const locationBeforeInstant1 = preInstant1HeadTurn?.scene?.location ?? null;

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

    // Staged location change: instant 1 really changes location on the server Turn, yet no hint
    // claims or displays while staged (and no scene hint/new-place disclosure).
    const readerStaged1 = await ctx.api(
      `/api/tavola/campaigns/${encodeURIComponent(campaignId)}/reader?tipTurnId=${encodeURIComponent(instant1TurnId)}`,
    );
    const turn1StagedView = readerStaged1.json.turns.find((t) => t.id === instant1TurnId);
    assert.equal(
      turn1StagedView?.scene?.location,
      "The Lantern Tower stair",
      "staged instant Turn carries a new location in stored data",
    );
    assert.notEqual(
      locationBeforeInstant1,
      turn1StagedView?.scene?.location,
      "staged instant really moved to a different location than before",
    );
    assert.equal(
      await element.locator("[data-hint]").count(),
      0,
      "no hint displays at all while location-changing instant is staged",
    );
    assert.equal(
      await element.locator('[data-testid="hint-scenes"]').count(),
      0,
      "A new place scene hint not shown before Roll",
    );
    assert.equal(
      await element.locator(".play-ui .hint-point").count(),
      0,
      "no hint target highlights while staged",
    );
    const stagedHintStorage1 = await readStorageJson(page, HINTS_KEY);
    assert.notEqual(
      stagedHintStorage1?.turnId ?? null,
      instant1TurnId,
      "staged Turn never claims a hint slot before Roll",
    );

    // Look modal over staged instant card traps focus on visible controls and keeps layout inert.
    await openLook(page, element);
    assert.equal(
      await element.evaluate((host) => host.shadowRoot.querySelector(".play-ui-layout")?.inert === true),
      true,
    );
    await assertDrawerTabContainment(page, element, 30, "Look over staged instant");
    await closeLookWithEscape(page, element);
    assert.equal(
      await element.locator("[data-hint]").count(),
      0,
      "still no hint display after closing Look while instant remains staged",
    );
    assert.equal(
      (await readStorageJson(page, HINTS_KEY))?.turnId ?? null,
      preInstant1HeadId,
      "closing Look over staged instant did not claim staged Turn",
    );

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

    // After Roll reveal the scene hint may claim and show the new place on this Turn.
    const sceneHintAfterReveal = element.locator('[data-testid="hint-scenes"]');
    await sceneHintAfterReveal.waitFor({ state: "visible", timeout: 10_000 });
    assert.equal(await element.locator("[data-hint]").count(), 1, "only scene hint on revealed Turn");
    assert.equal(
      ((await sceneHintAfterReveal.locator(".first-note-kicker").textContent()) ?? "").trim(),
      "A new place",
      "scene hint shows A new place after reveal",
    );
    await waitForCondition(
      async () => {
        const slot = await readStorageJson(page, HINTS_KEY);
        return slot?.turnId === instant1TurnId && slot?.hintId === "scenes";
      },
      5_000,
      "scene hint claims revealed Turn after Roll",
    );
    await element.locator('[data-testid="hint-scenes-got-it"]').click();
    await waitForCondition(
      async () => (await element.locator('[data-testid="hint-scenes"]').count()) === 0,
      5_000,
      "scene hint dismissed after verification",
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

    // Mid-roll reduced motion: enabling reduced motion DURING active rolling clears the pending
    // 600ms timer and reveals immediately (same order/announcement, zero calls).
    // Covers (a) live host reduceAmbientEffects change and (b) Look On clicked mid-roll.
    const midRoll = {};
    for (const mode of ["host", "look"]) {
      await setHostReduce(page, false);
      await setLookMotion("motion-match");
      await page.emulateMedia({ reducedMotion: "no-preference" });
      await waitForCondition(
        async () => !(await reducedClassPresent(element)),
        5_000,
        `mid-roll ${mode}: Match non-reduced baseline`,
      );
      await openCp6Campaign();

      const actMid = await browserProof.sendActViaUi(page, {
        kind: "do",
        text: `Cross the flooded stair before the surge climbs higher. ${SCRIPTED_MARKERS.checkInstant}`,
      });
      const turnIdMid = actMid.body.turnId;
      const cardMid = element.locator('[data-testid="instant-check-card"]');
      await cardMid.waitFor({ state: "visible", timeout: 45_000 });
      await waitForCondition(
        async () =>
          (await cardMid.getAttribute("data-phase")) === "staged" &&
          !(await element.locator('[data-testid="instant-check-roll"]').isDisabled()) &&
          (await element.locator(".play-ui .dock").getAttribute("data-reader-ready")) === "true",
        20_000,
        `mid-roll ${mode}: staged Roll ready`,
      );
      const articleMid = element.locator(`article[data-turn-id="${turnIdMid}"]`);
      assert.equal(
        await articleMid.locator('[data-testid="roll-result"]').count(),
        0,
        `mid-roll ${mode}: result concealed before Roll`,
      );

      await installPhaseObserver(page);
      nonGetApi.length = 0;
      const callsBeforeMid = provider.totalCalls();

      await page.evaluate(
        ({ mode: whichMode, turnId: midTurnId }) => {
          const root = document.querySelector("marinara-capability-tavola")?.shadowRoot;
          if (!root) throw new Error("shadow root missing for mid-roll test");
          window.__cp6MidRollStart = performance.now();
          window.__cp6MidRollDone = null;
          window.__cp6MidObs?.disconnect();
          window.__cp6MidObs = new MutationObserver(() => {
            if (window.__cp6MidRollDone !== null) return;
            const art = root.querySelector(`article[data-turn-id="${midTurnId}"]`);
            if (art?.querySelector('[data-testid="roll-result"]')) {
              window.__cp6MidRollDone = performance.now();
              window.__cp6MidObs.disconnect();
            }
          });
          window.__cp6MidObs.observe(root, { childList: true, subtree: true });
          root.querySelector('[data-testid="instant-check-roll"]').click();
          if (whichMode === "host") {
            globalThis.__MARINARA_HOST__.stores.ui.setState({ reduceAmbientEffects: true });
          } else {
            root.querySelector('[data-testid="look-button"]').click();
          }
        },
        { mode, turnId: turnIdMid },
      );
      if (mode === "look") {
        await element.locator('[data-testid="motion-on"]').waitFor({ state: "visible", timeout: 3_000 });
        await element.evaluate((host) => {
          host.shadowRoot.querySelector('[data-testid="motion-on"]')?.click();
        });
      }

      await waitForCondition(
        async () => page.evaluate(() => window.__cp6MidRollDone !== null),
        5_000,
        `mid-roll ${mode}: reveal completed`,
      );
      const revealMs = await page.evaluate(() => window.__cp6MidRollDone - window.__cp6MidRollStart);
      await page.evaluate(() => window.__cp6MidObs?.disconnect());
      await readPhasesAndStop(page);
      assert.ok(
        revealMs < 500,
        `mid-roll ${mode} reveal finished without waiting out 600ms timer (took ${Math.round(revealMs)}ms)`,
      );
      assert.equal(await cardMid.count(), 0, `mid-roll ${mode} staged card removed`);

      const readerMid = await ctx.api(
        `/api/tavola/campaigns/${encodeURIComponent(campaignId)}/reader?tipTurnId=${encodeURIComponent(turnIdMid)}`,
      );
      const turnMidReader = readerMid.json.turns.find((t) => t.id === turnIdMid);
      const expectedLineMid = formatReaderTurnRoll(turnMidReader, readerMid.json.turns).line;
      await waitForCondition(
        async () => (await liveRegionText(element)).includes(expectedLineMid),
        10_000,
        `mid-roll ${mode}: stored roll line announced`,
      );
      assert.equal(
        ((await articleMid.locator('[data-testid="roll-line"]').textContent()) ?? "").trim(),
        expectedLineMid,
        `mid-roll ${mode}: screen roll line matches stored formatter`,
      );
      const orderMid = await articleMid.evaluate((art) => {
        const result = art.querySelector('[data-testid="roll-result"]');
        const prose = art.querySelector('[data-testid="story"]');
        if (!result || !prose) return "missing";
        return result.compareDocumentPosition(prose) & Node.DOCUMENT_POSITION_FOLLOWING
          ? "result-before-prose"
          : "wrong";
      });
      assert.equal(orderMid, "result-before-prose", `mid-roll ${mode}: result before prose in DOM`);

      if (mode === "look") {
        assert.equal(await reducedClassPresent(element), true, "Look On enabled reduce-motion during roll");
        const modalKept = await element.evaluate((host) => {
          const root = host.shadowRoot;
          const dialog = root?.querySelector('[data-testid="play-drawer"]');
          const layout = root?.querySelector(".play-ui-layout");
          const active = root?.activeElement;
          return Boolean(
            dialog && layout?.inert && active && dialog.contains(active) && !active.closest("[inert]"),
          );
        });
        assert.equal(modalKept, true, "mid-roll Look On reveal keeps Look modal focus and inert layout");
        await closeLookWithEscape(page, element);
      } else {
        assert.equal(await reducedClassPresent(element), true, "host reduce change enabled reduce-motion");
      }

      // Wait past the original 600ms timer to prove it never fires a second finish.
      await delay(700);
      assert.deepEqual(nonGetApi, [], `mid-roll ${mode}: zero non-GET API calls from reveal`);
      assert.equal(provider.totalCalls(), callsBeforeMid, `mid-roll ${mode}: zero model calls from reveal`);
      assert.equal(await articleMid.locator('[data-testid="roll-result"]').count(), 1);
      assert.equal(
        (await liveRegionText(element)).includes(expectedLineMid),
        true,
        `mid-roll ${mode}: announcement unchanged after original timer window`,
      );
      await element.locator('[data-testid="ideas"]').waitFor({ state: "visible", timeout: 10_000 });
      assert.equal(await element.locator('[data-testid="ideas"]').evaluate((d) => d.open), false);

      midRoll[mode] = {
        revealMs: Math.round(revealMs),
        finishedBeforeTimerMs: 600,
        resultBeforeProse: true,
        exactStoredLine: true,
        announced: true,
        nonGetRequests: 0,
        modelCalls: 0,
      };
    }
    results.stagedMidRollMotion = midRoll;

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

    const geometryByViewport = {};
    for (const vp of [
      { width: 390, height: 700, label: "390x700" },
      { width: 390, height: 667, label: "390x667" },
    ]) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await page.evaluate(
        () =>
          new Promise((r) => {
            requestAnimationFrame(() => requestAnimationFrame(r));
          }),
      );
      await browserProof.closeMobileSidebar(page);

      const framing = await element.evaluate((host) => {
        const root = host.shadowRoot;
        const sc = root.querySelector('[data-testid="story-scroll"]');
        const hint = root.querySelector('[data-testid="hint-check"]');
        const panel = root.querySelector('[data-testid="pending-check"]');
        if (!sc || !hint || !panel) return { missing: true };
        const odds = panel.querySelector(".check-odds");
        const stake = panel.querySelector('[data-testid="check-stake"]');
        const rule = panel.querySelector(".check-rule");
        const cost = panel.querySelector('[data-testid="check-back-off-notice"]');
        if (!odds || !stake || !rule || !cost) return { missingParts: true };

        const inScroller = (r, sr) =>
          r.width > 0 && r.height > 0 && r.top >= sr.top - 1 && r.bottom <= sr.bottom + 1;
        const proseAt = (sr) => {
          let sum = 0;
          for (const p of root.querySelectorAll(".play-ui .prose p")) {
            const r = p.getBoundingClientRect();
            sum += Math.max(0, Math.min(r.bottom, sr.bottom) - Math.max(r.top, sr.top));
          }
          return Math.round(sum);
        };

        const sr0 = sc.getBoundingClientRect();
        const costBottomInContent = sc.scrollTop + (cost.getBoundingClientRect().bottom - sr0.top);
        const maxScroll = Math.max(0, sc.scrollHeight - sc.clientHeight);
        const candidates = new Set();
        for (let offset = -20; offset <= sr0.height + 20; offset += 2) {
          const t = Math.round(costBottomInContent - offset);
          if (t >= 0 && t <= maxScroll) candidates.add(t);
        }
        for (let i = 0; i <= 80; i += 1) {
          candidates.add(Math.round((maxScroll * i) / 80));
        }

        let bestTop = 0;
        let bestScore = -1;
        let best = null;
        for (const top of candidates) {
          sc.scrollTo({ top, behavior: "instant" });
          const sr = sc.getBoundingClientRect();
          const hr = hint.getBoundingClientRect();
          const pr = panel.getBoundingClientRect();
          const hintOk = inScroller(hr, sr) && hr.bottom <= pr.top + 1;
          if (!hintOk) continue;
          if (!inScroller(odds.getBoundingClientRect(), sr)) continue;
          if (!inScroller(stake.getBoundingClientRect(), sr)) continue;
          if (!inScroller(rule.getBoundingClientRect(), sr)) continue;
          if (!inScroller(cost.getBoundingClientRect(), sr)) continue;
          const inlineRoll = panel.querySelector('[data-testid="check-roll"]');
          const inlineBackOff = panel.querySelector('[data-testid="check-back-off"]');
          const inlineRollIn = Boolean(inlineRoll && inScroller(inlineRoll.getBoundingClientRect(), sr));
          const inlineBackOffIn = Boolean(
            !inlineBackOff || inScroller(inlineBackOff.getBoundingClientRect(), sr),
          );
          const inlineBoth = inlineRollIn && inlineBackOffIn;
          const checkVisPx = Math.max(0, Math.min(pr.bottom, sr.bottom) - Math.max(pr.top, sr.top));
          const score = (inlineBoth ? 1000000 : 0) + Math.min(checkVisPx, pr.height) * 10 + proseAt(sr);
          if (score > bestScore) {
            bestScore = score;
            bestTop = top;
            best = { inlineBoth, checkVisPx: Math.round(checkVisPx), prosePx: proseAt(sr) };
          }
        }
        sc.scrollTo({ top: bestTop, behavior: "instant" });
        sc.dispatchEvent(new Event("scroll"));
        return {
          found: best !== null,
          bestTop,
          best,
          scrollerHeight: Math.round(sr0.height),
          maxScroll: Math.round(maxScroll),
        };
      });
      assert.ok(
        framing.found === true,
        `${vp.label}: could not frame check hint with odds/stake/rule/cost: ${JSON.stringify(framing)}`,
      );

      await waitForCondition(
        async () =>
          element.evaluate((host) => {
            const root = host.shadowRoot;
            const scrim = root?.querySelector(".quiet-scrim");
            return Boolean(scrim && parseFloat(getComputedStyle(scrim).opacity) >= 0.95);
          }),
        5_000,
        `${vp.label}: quiet-table veil active for check hint`,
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
        const inScroller = (r) =>
          r.width > 0 && r.height > 0 && r.top >= sr.top - 1 && r.bottom <= sr.bottom + 1;
        const inViewport = (el) => {
          if (!el || el.getClientRects().length === 0) return false;
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.height > 0 && r.top >= 0 && r.bottom <= window.innerHeight + 1;
        };
        const rectOf = (sel) => panel.querySelector(sel)?.getBoundingClientRect() ?? null;

        const hintOpacity = getComputedStyle(hint).opacity;
        const hintZ = parseFloat(getComputedStyle(hint).zIndex);
        const scrimZ = parseFloat(getComputedStyle(scrim).zIndex);

        const okBtn = hint.querySelector('[data-testid="hint-check-got-it"]');
        const br = okBtn.getBoundingClientRect();
        const inset = 8;
        const points = [
          [hr.left + inset, hr.top + inset],
          [hr.right - inset, hr.top + inset],
          [hr.left + inset, hr.bottom - inset],
          [hr.right - inset, hr.bottom - inset],
          [(hr.left + hr.right) / 2, (hr.top + hr.bottom) / 2],
          [(br.left + br.right) / 2, (br.top + br.bottom) / 2],
        ];
        const hitResults = points.map(([x, y]) => {
          const hit = root.elementFromPoint(x, y);
          return Boolean(hit && (hit === hint || hit.contains(hit)));
        });

        let visibleProsePx = 0;
        for (const p of root.querySelectorAll(".play-ui .prose p")) {
          const r = p.getBoundingClientRect();
          visibleProsePx += Math.max(0, Math.min(r.bottom, sr.bottom) - Math.max(r.top, sr.top));
        }

        const hintTextEl = hint.querySelector(".first-note-text");
        const lineHeight = parseFloat(getComputedStyle(hintTextEl).lineHeight);
        const textHeight = hintTextEl.getBoundingClientRect().height;
        const proseEl = root.querySelector(".play-ui .prose p");

        const inlineRollR = rectOf('[data-testid="check-roll"]');
        const inlineBackOffR = rectOf('[data-testid="check-back-off"]');
        const inlineButtonsInScroller = Boolean(
          inlineRollR && inlineBackOffR && inScroller(inlineRollR) && inScroller(inlineBackOffR),
        );
        const slimButtonsOnScreen =
          inViewport(root.querySelector('[data-testid="slim-check-roll"]')) &&
          inViewport(root.querySelector('[data-testid="slim-check-back-off"]'));
        const oddsR = rectOf(".check-odds");
        const stakeR = rectOf('[data-testid="check-stake"]');
        const ruleR = rectOf(".check-rule");
        const costR = rectOf('[data-testid="check-back-off-notice"]');
        const slimBar = root.querySelector('[data-testid="slim-check-bar"]');

        return {
          viewport: { width: window.innerWidth, height: window.innerHeight },
          scroller: { top: sr.top, bottom: sr.bottom, height: sr.height },
          hint: { top: hr.top, bottom: hr.bottom, height: hr.height },
          check: { top: pr.top, bottom: pr.bottom, height: pr.height },
          hintInsideScroller: inScroller(hr),
          hintAboveCheck: hr.bottom <= pr.top + 1,
          hintOpacity,
          hintZ,
          scrimZ,
          scrimOpacity: parseFloat(getComputedStyle(scrim).opacity),
          allHitsInsideHint: hitResults.every(Boolean),
          sameInkAsProse: getComputedStyle(hintTextEl).color === getComputedStyle(proseEl).color,
          oddsVisible: Boolean(oddsR && inScroller(oddsR)),
          stakeVisible: Boolean(stakeR && inScroller(stakeR)),
          strengthVisible: Boolean(ruleR && inScroller(ruleR)),
          costLineVisible: Boolean(costR && inScroller(costR)),
          bodyLineCount: lineHeight > 0 ? Math.round((textHeight / lineHeight) * 10) / 10 : null,
          gotItHeight: br.height,
          gotItMinHeight: parseFloat(getComputedStyle(okBtn).minHeight),
          inlineButtonsInScroller,
          slimButtonsOnScreen,
          buttonsVisible: inlineButtonsInScroller || slimButtonsOnScreen,
          slimBarButtonCount: slimBar ? slimBar.querySelectorAll("button").length : 0,
          visibleProsePx: Math.round(visibleProsePx),
          dataHintAttrs: [...root.querySelectorAll("[data-hint]")].map((n) => n.getAttribute("data-hint")),
        };
      });

      const mLabel = vp.label;
      assert.equal(
        hintMeasure.hintInsideScroller,
        true,
        `${mLabel}: check hint fully inside scroller ${JSON.stringify(hintMeasure)}`,
      );
      assert.equal(hintMeasure.hintAboveCheck, true, `${mLabel}: check hint above check`);
      assert.equal(hintMeasure.scrimOpacity >= 0.95, true, `${mLabel}: veil active underneath`);
      assert.equal(hintMeasure.hintOpacity, "1", `${mLabel}: check hint undimmed opacity 1`);
      assert.ok(hintMeasure.hintZ > hintMeasure.scrimZ, `${mLabel}: check hint above veil z-index`);
      assert.equal(hintMeasure.allHitsInsideHint, true, `${mLabel}: hit tests all on hint`);
      assert.equal(hintMeasure.sameInkAsProse, true, `${mLabel}: hint text full ink`);
      assert.equal(hintMeasure.oddsVisible, true, `${mLabel}: odds visible: ${JSON.stringify(hintMeasure)}`);
      assert.equal(
        hintMeasure.stakeVisible,
        true,
        `${mLabel}: stake visible: ${JSON.stringify(hintMeasure)}`,
      );
      assert.equal(
        hintMeasure.strengthVisible,
        true,
        `${mLabel}: strength/rule visible: ${JSON.stringify(hintMeasure)}`,
      );
      assert.equal(
        hintMeasure.costLineVisible,
        true,
        `${mLabel}: cost line visible: ${JSON.stringify(hintMeasure)}`,
      );
      assert.equal(
        hintMeasure.bodyLineCount,
        1,
        `${mLabel}: check hint body is one line: ${hintMeasure.bodyLineCount}`,
      );
      assert.ok(
        hintMeasure.gotItHeight >= 44,
        `${mLabel}: Got it rect height >= 44px: ${hintMeasure.gotItHeight}`,
      );
      assert.ok(
        hintMeasure.gotItMinHeight >= 44,
        `${mLabel}: Got it min-height >= 44px: ${hintMeasure.gotItMinHeight}`,
      );
      assert.equal(
        hintMeasure.buttonsVisible,
        true,
        `${mLabel}: Roll and Back off buttons visible together: ${JSON.stringify(hintMeasure)}`,
      );
      assert.ok(
        hintMeasure.slimBarButtonCount === 0 || hintMeasure.slimBarButtonCount <= 2,
        `${mLabel}: compact slim bar has only Roll/Back off`,
      );
      assert.deepEqual(hintMeasure.dataHintAttrs, ["check"]);

      const overflowCheckHint = await browserProof.measureTavolaOverflow(page);
      assert.equal(overflowCheckHint.ok, true, `${mLabel}: no horizontal overflow`);
      await captureFull(`cp6-check-hint-${mLabel}.png`);
      geometryByViewport[mLabel] = {
        ...hintMeasure,
        framing,
        overflowOk: overflowCheckHint.ok,
        screenshot: `cp6-check-hint-${mLabel}.png`,
      };
    }
    writeFileSync(
      path.join(ctx.evidenceDir, "cp6-check-hint-geometry.json"),
      `${JSON.stringify({ viewports: geometryByViewport }, null, 2)}\n`,
    );

    // Look modal above check hint at 390x700: layout inert, hint unfocusable, Tab contained, Escape restores.
    await page.setViewportSize({ width: 390, height: 700 });
    await browserProof.waitForViewportSettled(page, 390, 700);
    await browserProof.closeMobileSidebar(page);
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
    await browserProof.waitForViewportSettled(page, 1440, 900);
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
    await element.evaluate(
      () =>
        new Promise((r) => {
          requestAnimationFrame(() => requestAnimationFrame(r));
        }),
    );
    assert.equal(
      await element.locator('[data-testid="hint-check"]').count(),
      0,
      "check hint never returns on second pending check",
    );
    assert.ok((await element.locator("[data-hint]").count()) <= 1, "at most one hint on second check Turn");

    // Check hint focus on short phone: on 390x700 when inline Roll is clipped outside the
    // scroller and slim Roll is active, check-hint Got it focuses visible slim Roll
    // (non-inert, enabled, in viewport), never the clipped inline Roll or textarea.
    await page.evaluate((hintsKey) => {
      let prev = { retiredIds: [] };
      try {
        prev = JSON.parse(window.localStorage.getItem(hintsKey) ?? "{}");
      } catch {
        prev = { retiredIds: [] };
      }
      const retiredIds = (Array.isArray(prev.retiredIds) ? prev.retiredIds : []).filter(
        (id) => id !== "check",
      );
      window.localStorage.setItem(hintsKey, JSON.stringify({ retiredIds, turnId: null, hintId: null }));
    }, HINTS_KEY);
    await browserProof.reloadTavola(page);
    await openCp6Campaign();
    await page.setViewportSize({ width: 390, height: 700 });
    await browserProof.waitForViewportSettled(page, 390, 700);
    await browserProof.closeMobileSidebar(page);
    const checkHint2 = element.locator('[data-testid="hint-check"]');
    await checkHint2.waitFor({ state: "visible", timeout: 15_000 });
    await element.locator('[data-testid="pending-check"]').waitFor({ state: "visible", timeout: 10_000 });
    assert.equal(
      (await readStorageJson(page, HINTS_KEY))?.turnId,
      check2Act.body.turnId,
      "fresh check hint claimed second pending check Turn",
    );

    // Mount slim bar first by scrolling above the inline check panel.
    await element.evaluate((host) => {
      const sc = host.shadowRoot.querySelector('[data-testid="story-scroll"]');
      sc.scrollTo({ top: 0, behavior: "instant" });
      sc.dispatchEvent(new Event("scroll"));
    });
    await element.locator('[data-testid="slim-check-roll"]').waitFor({ state: "visible", timeout: 5_000 });
    await browserProof.waitForScrollSettled(page);
    const slimSetup = await element.evaluate((host) => {
      const root = host.shadowRoot;
      const sc = root.querySelector('[data-testid="story-scroll"]');
      const hint = root.querySelector('[data-testid="hint-check"]');
      const roll = root.querySelector('[data-testid="check-roll"]');
      const maxScroll = Math.max(0, sc.scrollHeight - sc.clientHeight);
      let chosen = null;
      for (let t = 0; t <= maxScroll; t += 2) {
        sc.scrollTop = t;
        const sr = sc.getBoundingClientRect();
        const hr = hint.getBoundingClientRect();
        const rr = roll.getBoundingClientRect();
        const hintIn = hr.height > 0 && hr.top >= sr.top + 2 && hr.bottom <= sr.bottom - 2;
        const inlineDeepBelow = rr.bottom > sr.bottom + 110;
        if (hintIn && inlineDeepBelow) {
          chosen = t;
          break;
        }
      }
      if (chosen !== null) {
        sc.scrollTop = chosen;
        sc.dispatchEvent(new Event("scroll"));
      }
      return { chosen, maxScroll };
    });
    assert.notEqual(
      slimSetup.chosen,
      null,
      `scroll position found with hint visible and inline Roll clipped below scroller: ${JSON.stringify(slimSetup)}`,
    );
    await browserProof.waitForScrollSettled(page);

    const preSlim = await element.evaluate((host) => {
      const root = host.shadowRoot;
      const sr = root.querySelector('[data-testid="story-scroll"]').getBoundingClientRect();
      const hint = root.querySelector('[data-testid="hint-check"]').getBoundingClientRect();
      const roll = root.querySelector('[data-testid="check-roll"]').getBoundingClientRect();
      const slimBtn = root.querySelector('[data-testid="slim-check-roll"]');
      return {
        hintInScroller: hint.height > 0 && hint.top >= sr.top - 1 && hint.bottom <= sr.bottom + 1,
        inlineClipped: !(roll.height > 0 && roll.top >= sr.top - 0.5 && roll.bottom <= sr.bottom + 0.5),
        slimPresent: Boolean(slimBtn),
        slimInert: Boolean(slimBtn?.closest("[inert]")),
        slimDisabled: slimBtn ? slimBtn.disabled : null,
      };
    });
    assert.equal(preSlim.hintInScroller, true, "slim test pre: check hint fully visible in scroller");
    assert.equal(preSlim.inlineClipped, true, "slim test pre: inline Roll clipped outside scroller");
    assert.equal(preSlim.slimPresent, true, "slim test pre: slim bar present");
    assert.equal(preSlim.slimInert, false, "slim test pre: slim Roll non-inert");
    assert.equal(preSlim.slimDisabled, false, "slim test pre: slim Roll enabled");

    await element.locator('[data-testid="hint-check-got-it"]').click();
    await waitForCondition(
      async () =>
        element.evaluate(
          (host) => host.shadowRoot?.activeElement?.getAttribute("data-testid") === "slim-check-roll",
        ),
      5_000,
      "390x700 slim-active check hint Got it focuses slim-check-roll",
    );
    const slimFocus = await element.evaluate((host) => {
      const root = host.shadowRoot;
      const active = root.activeElement;
      const r = active?.getBoundingClientRect();
      return {
        testId: active?.getAttribute("data-testid") ?? null,
        tag: active?.tagName ?? null,
        visible: Boolean(
          active &&
          r &&
          active.getClientRects().length > 0 &&
          r.width > 0 &&
          r.height > 0 &&
          r.top >= 0 &&
          r.bottom <= window.innerHeight,
        ),
        inert: Boolean(active?.closest("[inert]")),
        disabled: Boolean(active?.hasAttribute("disabled")),
        hintGone: root.querySelectorAll('[data-testid="hint-check"]').length === 0,
        inlineRollInScroller: (() => {
          const sr = root.querySelector('[data-testid="story-scroll"]').getBoundingClientRect();
          const rr = root.querySelector('[data-testid="check-roll"]').getBoundingClientRect();
          return rr.height > 0 && rr.top >= sr.top - 0.5 && rr.bottom <= sr.bottom + 0.5;
        })(),
        innerHeight: window.innerHeight,
      };
    });
    assert.equal(slimFocus.testId, "slim-check-roll", "active element is slim-check-roll");
    assert.equal(slimFocus.tag, "BUTTON");
    assert.equal(slimFocus.visible, true, "focused slim Roll is visible in viewport");
    assert.equal(slimFocus.inert, false, "focused slim Roll is not inert");
    assert.equal(slimFocus.disabled, false, "focused slim Roll is enabled");
    assert.equal(slimFocus.hintGone, true, "check hint retired and removed");
    assert.equal(slimFocus.inlineRollInScroller, false, "clipped inline Roll was never focused");
    assert.equal(slimFocus.innerHeight, 700, "slim focus opened no keyboard viewport shrink");
    await browserProof.dismissToasts(page);
    await captureFull("cp6-check-hint-slim-focus-390x700.png");

    await page.setViewportSize({ width: 1440, height: 900 });
    await browserProof.waitForViewportSettled(page, 1440, 900);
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
      hintViewports: geometryByViewport,
      modalFocusWithLookOverCheckHint: true,
      useRetiredCheckPermanentlyOnSecondCheck: true,
      slimActiveGotItFocus390x700: slimFocus,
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

    // I. Fresh 390x700 phone first-turn hint on tucked dock, Here & Now target,
    //    phone Got it focus (no keyboard), r20 hint-slot bounds at 200% zoom with
    //    prose still visible, and no-keyboard dismiss on expanded dock.
    const { context: phoneContext, page: pPage } = await createRegisteredContext(
      ctx,
      {
        viewport: { width: 390, height: 700 },
        serviceWorkers: "block",
      },
      "cp6-phone",
    );
    const pElement = pPage.locator("marinara-capability-tavola").first();
    pPage.on("pageerror", (error) => pageErrors.push(String(error?.message ?? error)));
    pPage.on("console", (message) => {
      if (message.type() === "error") consoleErrors.push("phone: " + message.text());
    });
    let initialHostFont = 17;
    try {
      await pPage.goto(`${ctx.engineBase}/`, { waitUntil: "domcontentloaded", timeout: 60_000 });
      await browserProof.dismissOnboarding(pPage);
      await pPage.evaluate(
        () =>
          new Promise((r) => {
            requestAnimationFrame(() => requestAnimationFrame(r));
          }),
      );
      await closeReleaseAnnouncement(pPage);
      await pPage.reload({ waitUntil: "domcontentloaded", timeout: 60_000 });
      await browserProof.ensureTavolaOpen(pPage);
      await browserProof.waitForTavolaScreen(pPage);
      initialHostFont = await pPage.evaluate(
        () => globalThis.__MARINARA_HOST__?.stores?.ui?.getState?.().fontSize ?? 17,
      );

      // Create campaign at wide size for setup speed, then mount Play fresh at 390x700 tucked.
      await pPage.setViewportSize({ width: 1440, height: 900 });
      await browserProof.waitForViewportSettled(pPage, 1440, 900);
      await browserProof.backToCampaigns(pPage);
      // No global-defaults reset: the Narrator connection is picked explicitly.
      await browserProof.newCampaignViaUi(pPage);
      await browserProof.fillSetupFields(pPage, {
        title: "CP6 Phone First Turn Harbor",
        premise: "A ferry keeper records tide marks along a quiet stone harbor.",
        tone: "quiet mystery",
        writingDirections: "Keep scenes short and clear.",
        playerName: "Mara",
        playerDescription: "A ferry keeper checking tide marks.",
        contentBoundaries: "No graphic harm.",
        storyPitch: "Mara follows tide marks along the harbor wall toward the dark lantern tower.",
      });
      await browserProof.selectConnectionViaUi(pPage, "Tavola scripted provider");
      const pStarted = await browserProof.startTypedCampaignViaUi(pPage);
      const pCampaignId = pStarted.createBody.campaign.id;
      const pOpeningTurnId = pStarted.openingBody.turnId;
      await waitForCampaignDetail(
        ctx,
        pCampaignId,
        (detail) => detail.progress?.headTurnId === pOpeningTurnId && detail.progress?.inflightJobId === null,
        "phone campaign opening commit",
        45_000,
      );

      await pPage.setViewportSize({ width: 390, height: 700 });
      await browserProof.waitForViewportSettled(pPage, 390, 700);
      await browserProof.closeMobileSidebar(pPage);
      // Fresh first-time hint storage so first claim happens on phone at first mount after reload.
      await pPage.evaluate((key) => window.localStorage.removeItem(key), HINTS_KEY);
      await pPage.reload({ waitUntil: "domcontentloaded", timeout: 60_000 });
      await browserProof.ensureTavolaOpen(pPage);
      await browserProof.waitForTavolaScreen(pPage);
      await openActiveCampaign(pPage, pCampaignId);
      await waitForCondition(
        async () => (await pElement.locator(".play-ui .dock").getAttribute("data-reader-ready")) === "true",
        20_000,
        "phone opening reader ready",
      );

      const compactAtStart = await pElement.evaluate((host) => {
        const dock = host.shadowRoot?.querySelector(".play-ui .dock");
        return dock ? parseFloat(dock.getAttribute("data-p") ?? "1") < 0.5 : false;
      });
      assert.equal(compactAtStart, true, "phone dock starts compact on fresh 390x700 mount");

      const pTurnHint = pElement.locator('[data-testid="hint-turn"]');
      await pTurnHint.waitFor({ state: "visible", timeout: 15_000 });
      const pSlot = await readStorageJson(pPage, HINTS_KEY);
      assert.equal(pSlot.hintId, "turn", "first-turn hint claims opening Turn on tucked phone, not records");
      assert.equal(pSlot.turnId, pOpeningTurnId, "first-turn slot keyed to opening Turn ID");

      const phoneTuckedGeometry = await pElement.evaluate((host) => {
        const root = host.shadowRoot;
        const strip = root.querySelector('[data-testid="dock-strip-write"]');
        const hint = root.querySelector('[data-testid="hint-turn"]');
        const slot = root.querySelector(".hint-slot");
        const ok = root.querySelector('[data-testid="hint-turn-got-it"]');
        const maxHeightPx = slot ? parseFloat(getComputedStyle(slot).maxHeight) : 0;
        return {
          innerHeight: window.innerHeight,
          stripHighlighted: Boolean(strip?.classList.contains("hint-point")),
          stripVisible: Boolean(strip && strip.getClientRects().length > 0),
          hintText: hint?.querySelector(".first-note-text")?.textContent ?? "",
          gotItHeight: ok?.getBoundingClientRect().height ?? 0,
          slotMaxHeightPx: maxHeightPx,
          slotMaxVhRatio: window.innerHeight > 0 ? maxHeightPx / window.innerHeight : 0,
          slotOverflowY: slot ? getComputedStyle(slot).overflowY : "",
          slotOverscroll: slot ? getComputedStyle(slot).overscrollBehavior : "",
        };
      });
      assert.equal(
        phoneTuckedGeometry.stripHighlighted,
        true,
        "turn hint highlights dock-strip Write target",
      );
      assert.equal(phoneTuckedGeometry.stripVisible, true, "dock-strip Write target is visible");
      assert.ok(phoneTuckedGeometry.hintText.includes("Write"), "narrow copy names Write target");
      assert.ok(phoneTuckedGeometry.gotItHeight >= 44, "phone Got it touch target at least 44px");
      assert.ok(Math.abs(phoneTuckedGeometry.slotMaxVhRatio - 0.3) <= 0.01, "hint-slot max-height is 30vh");
      assert.equal(phoneTuckedGeometry.slotOverflowY, "auto", "hint-slot overflow-y auto");
      assert.ok(
        phoneTuckedGeometry.slotOverscroll.includes("contain"),
        "hint-slot overscroll-behavior contain",
      );

      // Dismiss tucked dock hint: focus lands on Write strip button, never textarea, no keyboard shrink.
      await pElement.locator('[data-testid="hint-turn-got-it"]').click();
      await waitForCondition(
        async () =>
          pElement.evaluate(
            (host) => host.shadowRoot?.activeElement?.getAttribute("data-testid") === "dock-strip-write",
          ),
        5_000,
        "tucked phone Got it focuses dock-strip Write button",
      );
      const tuckedFocus = await pElement.evaluate((host) => ({
        tag: host.shadowRoot?.activeElement?.tagName ?? null,
        testId: host.shadowRoot?.activeElement?.getAttribute("data-testid") ?? null,
        innerHeight: window.innerHeight,
      }));
      assert.equal(tuckedFocus.tag, "BUTTON", "tucked dismiss focus is a button, not textarea");
      assert.equal(tuckedFocus.innerHeight, 700, "tucked dismiss did not open keyboard viewport shrink");

      // Scroll to live bottom to mark opening Turn read so its Here & Now context
      // remains available once Turn 2 arrives, and verify masthead control exists.
      await pElement.evaluate((host) => {
        const sc = host.shadowRoot.querySelector('[data-testid="story-scroll"]');
        sc.scrollTo({ top: sc.scrollHeight, behavior: "instant" });
        sc.dispatchEvent(new Event("scroll"));
      });
      await pElement.locator('[data-testid="masthead-here-button"]').waitFor({
        state: "visible",
        timeout: 8_000,
      });

      // Use the Write strip (explicit click) and take one action to reach a
      // Turn with Here & Now hint. At the live bottom the gradual bar already
      // holds p=1 in follow mode and the strip is inert (p > 0.8), so the
      // composer is already open; only tap the strip when the bar is compact
      // enough for the strip to be visible and non-inert.
      const stripClickable = await pElement.evaluate((host) => {
        const dock = host.shadowRoot?.querySelector(".play-ui .dock");
        const strip = host.shadowRoot?.querySelector('[data-testid="dock-strip-write"]');
        if (!dock || !strip) return false;
        const p = parseFloat(dock.getAttribute("data-p") ?? "1");
        return p <= 0.8 && strip.getBoundingClientRect().height > 4;
      });
      if (stripClickable) {
        await pElement.locator('[data-testid="dock-strip-write"]').click();
        await browserProof.waitForStableGeometry(pPage, ".play-ui .dock");
      }
      const phoneAct = await browserProof.sendActViaUi(pPage, {
        kind: "do",
        text: `Check the tide mark by the post. ${SCRIPTED_MARKERS.storyIdle}`,
      });
      await waitForCampaignDetail(
        ctx,
        pCampaignId,
        (detail) =>
          detail.progress?.headTurnId === phoneAct.body.turnId && detail.progress?.inflightJobId === null,
        "phone second Turn commit",
        45_000,
      );
      await waitForCondition(
        async () => (await pElement.locator(".play-ui .dock").getAttribute("data-reader-ready")) === "true",
        20_000,
        "phone second Turn reader ready",
      );
      await browserProof.closeMobileSidebar(pPage);
      const hereHint = pElement.locator('[data-testid="hint-here"]');
      await hereHint.waitFor({ state: "visible", timeout: 15_000 });

      // The proof intends the tucked-phone masthead case: on compact phones
      // the "here" hint targets masthead-here-button when the dock is tucked
      // (p < 0.2, composer inert) and here-bar when the dock is open
      // (p >= 0.2). After the second Turn commits at the live bottom the bar
      // is in follow mode at p=1, so the hint initially targets here-bar.
      // Establish the tucked state deterministically with real wheel input:
      // scroll up away from the live bottom until p drops below 0.2, then
      // wait for the hint target to flip to the masthead control. The "here"
      // hint stays relevant while tucked because mastHereVisible remains true
      // and the Turn slot is already claimed by "here".
      const wheelStoryUp = async (dy, steps = 1) => {
        const box = await pElement.evaluate((host) => {
          const sc = host.shadowRoot?.querySelector('[data-testid="story-scroll"]');
          if (!sc) return null;
          const r = sc.getBoundingClientRect();
          return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        });
        if (!box) throw new Error("phone story scroller not found for wheel input");
        await pPage.mouse.move(box.x, box.y);
        for (let step = 0; step < steps; step += 1) {
          await pPage.mouse.wheel(0, dy);
          await delay(80);
        }
      };

      // Scroll up in bounded increments until the dock tucks (p < 0.2) and
      // the masthead Here & Now button carries the hint-point highlight.
      // Each wheel step is real input; the condition wait between steps is
      // bounded polling, not a fixed settle delay.
      let tuckedState = null;
      const tuckDeadline = Date.now() + 15_000;
      while (Date.now() < tuckDeadline) {
        tuckedState = await pElement.evaluate((host) => {
          const root = host.shadowRoot;
          const mast = root.querySelector('[data-testid="masthead-here-button"]');
          const dock = root.querySelector(".play-ui .dock");
          return {
            dockP: dock ? parseFloat(dock.getAttribute("data-p") ?? "") : null,
            mastHighlighted: Boolean(mast?.classList.contains("hint-point")),
            mastVisible: Boolean(mast && mast.getClientRects().length > 0),
            hintStillVisible: Boolean(root.querySelector('[data-testid="hint-here"]')),
          };
        });
        if (
          tuckedState.dockP !== null &&
          tuckedState.dockP < 0.2 &&
          tuckedState.mastHighlighted &&
          tuckedState.hintStillVisible
        ) {
          break;
        }
        await wheelStoryUp(-240, 2);
      }

      const hereTuckedTarget = tuckedState;
      assert.ok(
        hereTuckedTarget.dockP !== null && !Number.isNaN(hereTuckedTarget.dockP),
        `phone dock exposes gradual data-p on second Turn (got ${hereTuckedTarget.dockP})`,
      );
      assert.ok(
        hereTuckedTarget.dockP < 0.2,
        `phone dock tucked below p=0.2 for the masthead hint case (got ${hereTuckedTarget.dockP})`,
      );
      assert.equal(
        hereTuckedTarget.hintStillVisible,
        true,
        "Here & Now hint stays visible while the dock is tucked",
      );
      assert.equal(
        hereTuckedTarget.mastHighlighted,
        true,
        "Here & Now hint highlights reachable masthead control",
      );
      assert.equal(hereTuckedTarget.mastVisible, true, "masthead Here & Now target visible");

      // 200% host text size with phone dock hint visible: 30vh slot bounds and visible prose remain.
      await pPage.evaluate(() => {
        globalThis.__MARINARA_HOST__?.stores?.ui?.setState?.({ fontSize: 34 });
      });
      await waitForCondition(
        async () => pPage.evaluate(() => getComputedStyle(document.documentElement).fontSize === "34px"),
        10_000,
        "host root font size 34px at 200% text",
      );
      await hereHint.waitFor({ state: "visible", timeout: 10_000 });
      await pPage.evaluate(
        () =>
          new Promise((r) => {
            requestAnimationFrame(() => requestAnimationFrame(r));
          }),
      );
      const measureZoomHintBudget = (doScrollProbe) =>
        pElement.evaluate((host, doProbe) => {
          const root = host.shadowRoot;
          const sc = root.querySelector('[data-testid="story-scroll"]');
          const slot = root.querySelector(".hint-slot");
          const hint = root.querySelector(".hint-slot [data-hint]");
          const dockFoot = root.querySelector(".dock-foot");
          const dockInner = root.querySelector(".dock-inner");
          const dock = root.querySelector(".play-ui .dock");
          const strip = root.querySelector('[data-testid="dock-strip-write"]');
          if (!sc || !slot || !hint || !dockFoot || !dockInner || !dock) return { missing: true };

          const intersectRect = (a, b) => {
            const top = Math.max(a.top, b.top);
            const bottom = Math.min(a.bottom, b.bottom);
            const left = Math.max(a.left, b.left);
            const right = Math.min(a.right, b.right);
            return {
              top,
              bottom,
              left,
              right,
              height: Math.max(0, bottom - top),
              width: Math.max(0, right - left),
            };
          };
          // Real visible intersection: window viewport intersected with every
          // ancestor overflow clip rect (dock-inner overflow hidden, layout, etc.).
          const visibleRectFor = (el) => {
            let r = el.getBoundingClientRect();
            let acc = { top: r.top, bottom: r.bottom, left: r.left, right: r.right };
            const vp = { top: 0, bottom: window.innerHeight, left: 0, right: window.innerWidth };
            acc = intersectRect(acc, vp);
            let node = el.parentElement;
            while (node) {
              const cs = getComputedStyle(node);
              if (cs.overflowY !== "visible" || cs.overflowX !== "visible" || node === sc || node === slot) {
                const nr = node.getBoundingClientRect();
                acc = intersectRect(acc, { top: nr.top, bottom: nr.bottom, left: nr.left, right: nr.right });
              }
              node = node.parentElement;
            }
            return acc;
          };

          const paras = [...root.querySelectorAll(".play-ui .prose p")];
          const proseSum = () => {
            const sr = sc.getBoundingClientRect();
            const scClip = {
              top: sr.top,
              bottom: Math.min(sr.bottom, window.innerHeight),
              left: sr.left,
              right: sr.right,
            };
            let sum = 0;
            for (const p of paras) {
              const r = p.getBoundingClientRect();
              const v = intersectRect(r, scClip);
              sum += v.height;
            }
            return sum;
          };

          if (doProbe) {
            const maxScroll = Math.max(0, sc.scrollHeight - sc.clientHeight);
            let bestTop = sc.scrollTop;
            let bestSum = proseSum();
            for (let i = 0; i <= 32; i += 1) {
              const t = Math.round((maxScroll * i) / 32);
              sc.scrollTo({ top: t, behavior: "instant" });
              const sum = proseSum();
              if (sum > bestSum) {
                bestSum = sum;
                bestTop = t;
              }
            }
            sc.scrollTo({ top: bestTop, behavior: "instant" });
          }

          const hr = hint.getBoundingClientRect();
          const hv = visibleRectFor(hint);
          const sr = sc.getBoundingClientRect();
          const ok = hint.querySelector("button.first-note-ok");
          const okr = ok ? ok.getBoundingClientRect() : null;
          const okv = ok ? visibleRectFor(ok) : null;
          let gotItHitTestOk = false;
          if (okr && okr.width > 0 && okr.height > 0) {
            const hitEl = root.elementFromPoint(okr.left + okr.width / 2, okr.top + okr.height / 2);
            gotItHitTestOk = Boolean(hitEl && (hitEl === ok || ok.contains(hitEl)));
          }

          const buttons = [...dockFoot.querySelectorAll("button")].map((b) => {
            const br = b.getBoundingClientRect();
            const bv = visibleRectFor(b);
            return {
              testId: b.getAttribute("data-testid"),
              text: (b.textContent ?? "").trim(),
              top: br.top,
              bottom: br.bottom,
              height: br.height,
              visibleHeight: bv.height,
              atOrAboveInnerHeight: br.bottom <= window.innerHeight && br.height > 0,
              fullyVisible:
                br.width > 0 &&
                br.height > 0 &&
                br.top >= 0 &&
                br.bottom <= window.innerHeight &&
                bv.height >= br.height - 1 &&
                bv.width >= br.width - 1,
            };
          });

          const slotStyle = getComputedStyle(slot);
          // Internal scroll probe: only valid when an inner scroll container has
          // real overflow (scrollHeight > clientHeight). Never passes otherwise.
          const cardScrollable = hint.scrollHeight > hint.clientHeight + 1;
          const slotScrollable = slot.scrollHeight > slot.clientHeight + 1;
          const scrollEl = cardScrollable ? hint : slotScrollable ? slot : null;
          const hasInternalOverflow = Boolean(scrollEl);
          const storyScrollBefore = sc.scrollTop;
          let innerScrollDelta = 0;
          let storyScrollDelta = 0;
          let internalScrollPassed = false;
          if (hasInternalOverflow) {
            const beforeInner = scrollEl.scrollTop;
            scrollEl.scrollTop = scrollEl.scrollHeight;
            const afterInner = scrollEl.scrollTop;
            const storyAfter = sc.scrollTop;
            innerScrollDelta = afterInner - beforeInner;
            storyScrollDelta = Math.abs(storyAfter - storyScrollBefore);
            internalScrollPassed = innerScrollDelta > 1 && storyScrollDelta <= 1;
            scrollEl.scrollTop = beforeInner;
          }
          // hasInternalOverflow is computed from scrollHeight > clientHeight only;
          // internalScrollPassed stays false whenever hasInternalOverflow is false.

          const stripR = strip ? strip.getBoundingClientRect() : null;
          const dockR = dock.getBoundingClientRect();
          const dockInnerR = dockInner.getBoundingClientRect();
          const dockFootR = dockFoot.getBoundingClientRect();
          return {
            missing: false,
            rootFontPx: parseFloat(getComputedStyle(document.documentElement).fontSize),
            innerHeight: window.innerHeight,
            hintId: hint.getAttribute("data-hint"),
            hintCardTop: hr.top,
            hintCardBottom: hr.bottom,
            hintCardHeight: hr.height,
            hintVisibleHeight: hv.height,
            hintVisibleBottom: hv.bottom,
            hintFullyInViewport: hr.top >= 0 && hr.bottom <= window.innerHeight && hv.height >= hr.height - 1,
            hintCardBottomAtOrAboveInnerHeight: hr.bottom <= window.innerHeight,
            slotClientHeight: slot.clientHeight,
            slotMaxHeightPx: parseFloat(slotStyle.maxHeight),
            slotOverflowY: slotStyle.overflowY,
            slotOverscroll: slotStyle.overscrollBehavior,
            slotScrollHeight: slot.scrollHeight,
            cardScrollHeight: hint.scrollHeight,
            cardClientHeight: hint.clientHeight,
            hasInternalOverflow,
            internalScrollRequired: hasInternalOverflow,
            internalScrollPassed,
            internalScrollDelta: innerScrollDelta,
            storyScrollDelta,
            dockInnerBottom: dockInnerR.bottom,
            dockFootBottom: dockFootR.bottom,
            dockBottom: dockR.bottom,
            dockFootWithinDockInner: dockFootR.bottom <= dockInnerR.bottom + 0.5,
            dockFootButtonCount: buttons.length,
            dockFootButtons: buttons,
            dockFootAllButtonsAtOrAboveInnerHeight:
              buttons.length > 0 && buttons.every((b) => b.atOrAboveInnerHeight),
            dockFootAllButtonsFullyVisible: buttons.length > 0 && buttons.every((b) => b.fullyVisible),
            gotItHeight: okr ? okr.height : 0,
            gotItBottom: okr ? okr.bottom : 0,
            gotItVisibleHeight: okv ? okv.height : 0,
            gotItFullyVisibleTouchTarget: Boolean(
              okr &&
              okr.height >= 44 &&
              okr.top >= 0 &&
              okr.bottom <= window.innerHeight &&
              okv.height >= okr.height - 1,
            ),
            gotItHitTestOk,
            stripVisible: Boolean(stripR && stripR.height > 0 && stripR.bottom <= window.innerHeight),
            scrollerTop: sr.top,
            scrollerBottom: sr.bottom,
            scrollerHeight: sr.height,
            scrollerVisibleHeight: Math.max(0, Math.min(sr.bottom, window.innerHeight) - Math.max(0, sr.top)),
            visibleProsePx: Math.round(proseSum()),
          };
        }, doScrollProbe);

      const zoomHintMeasure = await measureZoomHintBudget(true);
      assert.equal(zoomHintMeasure.missing, false);
      assert.equal(zoomHintMeasure.rootFontPx, 34, "200% host font active");
      assert.equal(zoomHintMeasure.hintId, "here", "Here & Now hint still showing at 200% text");
      assert.ok(
        zoomHintMeasure.slotMaxHeightPx <= 0.3 * zoomHintMeasure.innerHeight + 1,
        `hint-slot keeps max-height <= 30vh cap at 200% zoom: ${JSON.stringify(zoomHintMeasure.slotMaxHeightPx)}`,
      );
      assert.equal(zoomHintMeasure.slotOverflowY, "auto");
      assert.ok(zoomHintMeasure.slotOverscroll.includes("contain"));

      // Core non-vacuous viewport requirements: real DOM bottoms AND clipped
      // visible intersection for hint card and every dock-foot button.
      assert.equal(
        zoomHintMeasure.hintCardBottomAtOrAboveInnerHeight,
        true,
        `hint card bottom <= innerHeight: ${JSON.stringify(zoomHintMeasure)}`,
      );
      assert.equal(
        zoomHintMeasure.hintFullyInViewport,
        true,
        `hint card fully inside viewport and not outer-clipped: ${JSON.stringify(zoomHintMeasure)}`,
      );
      assert.equal(
        zoomHintMeasure.dockFootAllButtonsAtOrAboveInnerHeight,
        true,
        `every dock-foot button bottom <= innerHeight: ${JSON.stringify(zoomHintMeasure.dockFootButtons)}`,
      );
      assert.equal(
        zoomHintMeasure.dockFootAllButtonsFullyVisible,
        true,
        `every dock-foot button fully visible (visible intersection): ${JSON.stringify(zoomHintMeasure.dockFootButtons)}`,
      );
      assert.equal(
        zoomHintMeasure.dockFootWithinDockInner,
        true,
        "dock-foot sits inside dock-inner clip box (not clipped away)",
      );
      assert.ok(
        zoomHintMeasure.dockBottom <= zoomHintMeasure.innerHeight + 0.5,
        "dock bottom <= innerHeight",
      );

      // Touch target and first-turn strip remain visible and usable.
      assert.equal(
        zoomHintMeasure.gotItFullyVisibleTouchTarget,
        true,
        "Got it fully visible at >= 44px height",
      );
      assert.equal(zoomHintMeasure.gotItHitTestOk, true, "Got it center hit-test lands on Got it button");
      assert.equal(zoomHintMeasure.stripVisible, true, "tucked Write strip remains visible inside viewport");

      // Story scroller and prose remain visible via real intersection.
      assert.ok(
        zoomHintMeasure.scrollerVisibleHeight > 40,
        `story scroller keeps visible height inside viewport at 200%: ${zoomHintMeasure.scrollerVisibleHeight}`,
      );
      assert.ok(
        zoomHintMeasure.visibleProsePx > 0,
        `prose remains visible at 200% phone zoom with hint: ${JSON.stringify(zoomHintMeasure)}`,
      );

      // Internal scrolling required ONLY when overflow exists, and never a pass otherwise.
      assert.equal(
        zoomHintMeasure.internalScrollRequired,
        zoomHintMeasure.hasInternalOverflow,
        "internal scroll required flag matches real overflow",
      );
      if (zoomHintMeasure.hasInternalOverflow) {
        assert.equal(
          zoomHintMeasure.internalScrollPassed,
          true,
          `overflowing hint scrolls internally without scrolling story: ${JSON.stringify(zoomHintMeasure)}`,
        );
        assert.ok(zoomHintMeasure.internalScrollDelta > 1, "inner element actually scrolled");
        assert.ok(zoomHintMeasure.storyScrollDelta <= 1, "story scroller did not scroll during inner scroll");
      } else {
        assert.equal(
          zoomHintMeasure.internalScrollPassed,
          false,
          "internalScrollPassed must never be true when no overflow exists",
        );
      }

      // Prove layout holds after rAF/scroll/ResizeObserver effects settle.
      await browserProof.waitForStableGeometry(page, ".hint-slot");
      const settledZoomMeasure = await measureZoomHintBudget(false);
      assert.equal(
        settledZoomMeasure.hintCardBottomAtOrAboveInnerHeight,
        true,
        "settled hint bottom <= innerHeight",
      );
      assert.equal(
        settledZoomMeasure.dockFootAllButtonsAtOrAboveInnerHeight,
        true,
        "settled dock-foot <= innerHeight",
      );
      assert.equal(
        settledZoomMeasure.dockFootAllButtonsFullyVisible,
        true,
        "settled dock-foot fully visible",
      );

      await browserProof.dismissToasts(pPage);
      await page.evaluate(
        () =>
          new Promise((r) => {
            requestAnimationFrame(() => requestAnimationFrame(r));
          }),
      );
      await pPage.screenshot({
        path: path.join(ctx.evidenceDir, "cp6-phone-200pct-hint-390x700.png"),
        fullPage: false,
      });
      screenshots.push("cp6-phone-200pct-hint-390x700.png");

      // Optional companion screenshot with inner hint scroll moved to bottom to
      // show internal scrolling leaves dock-foot fixed and visible.
      let innerScrollScreenshot = null;
      if (zoomHintMeasure.hasInternalOverflow) {
        await pElement.evaluate((host) => {
          const root = host.shadowRoot;
          const hint = root.querySelector(".hint-slot [data-hint]");
          if (hint && hint.scrollHeight > hint.clientHeight + 1) hint.scrollTop = hint.scrollHeight;
        });
        await browserProof.waitForScrollSettled(pPage);
        const scrolledCheck = await measureZoomHintBudget(false);
        assert.equal(
          scrolledCheck.dockFootAllButtonsAtOrAboveInnerHeight,
          true,
          "dock-foot stays in viewport after inner scroll",
        );
        assert.equal(
          scrolledCheck.dockFootAllButtonsFullyVisible,
          true,
          "dock-foot stays fully visible after inner scroll",
        );
        await browserProof.dismissToasts(pPage);
        const name = "cp6-phone-200pct-hint-internal-scroll-390x700.png";
        await pPage.screenshot({ path: path.join(ctx.evidenceDir, name), fullPage: false });
        screenshots.push(name);
        innerScrollScreenshot = name;
        await pElement.evaluate((host) => {
          const hint = host.shadowRoot.querySelector(".hint-slot [data-hint]");
          if (hint) hint.scrollTop = 0;
        });
      }

      // Restore host text size and test expanded-dock Got it dismiss -> story scroller, not keyboard.
      await pPage.evaluate(
        (size) => globalThis.__MARINARA_HOST__?.stores?.ui?.setState?.({ fontSize: size }),
        initialHostFont,
      );
      await waitForCondition(
        async () =>
          pPage.evaluate(
            (expected) => getComputedStyle(document.documentElement).fontSize === `${expected}px`,
            initialHostFont,
          ),
        10_000,
        "host root font size restored after 200% check",
      );
      await ensurePhoneDockExpandedLocal(pPage, pElement);
      const hereExpanded = pElement.locator('[data-testid="hint-here"]');
      await hereExpanded.waitFor({ state: "visible", timeout: 10_000 });
      await pElement.locator('[data-testid="hint-here-got-it"]').click();
      await waitForCondition(
        async () =>
          pElement.evaluate(
            (host) => host.shadowRoot?.activeElement?.getAttribute("data-testid") === "story-scroll",
          ),
        5_000,
        "expanded phone Got it focuses story scroller",
      );
      const expandedFocus = await pElement.evaluate((host) => ({
        tag: host.shadowRoot?.activeElement?.tagName ?? null,
        testId: host.shadowRoot?.activeElement?.getAttribute("data-testid") ?? null,
        innerHeight: window.innerHeight,
      }));
      assert.equal(expandedFocus.tag, "DIV", "expanded dismiss focus is story scroller div, not textarea");
      assert.equal(expandedFocus.innerHeight, 700, "expanded dismiss opened no keyboard viewport shrink");

      results.phoneHintsAndFocus = {
        firstTurnClaimedOnTuckedOpening: true,
        firstTurnTargetsWriteStrip: phoneTuckedGeometry,
        hereHintReachableOnTuckedPhone: hereTuckedTarget,
        tuckedGotItFocus: tuckedFocus,
        expandedGotItFocus: expandedFocus,
        noKeyboardOpenedOnDismiss:
          tuckedFocus.tag !== "TEXTAREA" &&
          expandedFocus.tag !== "TEXTAREA" &&
          tuckedFocus.innerHeight === 700 &&
          expandedFocus.innerHeight === 700,
        zoom200HintAndProse: zoomHintMeasure,
        zoom200SettledRecheck: settledZoomMeasure,
        screenshot200: "cp6-phone-200pct-hint-390x700.png",
        screenshot200InternalScroll: innerScrollScreenshot,
      };
    } finally {
      try {
        await pPage.evaluate(
          (size) => globalThis.__MARINARA_HOST__?.stores?.ui?.setState?.({ fontSize: size }),
          initialHostFont,
        );
      } catch {
        // Context closes next.
      }
      await phoneContext.close().catch(() => undefined);
    }

    // J. Real two-tab stale-write retirement test in one browser context
    //    (shared localStorage, real browser storage events, no page reloads between steps).
    await page.setViewportSize({ width: 1440, height: 900 });
    await browserProof.waitForViewportSettled(page, 1440, 900);
    await browserProof.reloadTavola(page);
    await openCp6Campaign();
    await page.evaluate(
      (hintsKey) =>
        window.localStorage.setItem(hintsKey, JSON.stringify({ retiredIds: [], turnId: null, hintId: null })),
      HINTS_KEY,
    );
    await browserProof.reloadTavola(page);
    await openCp6Campaign();

    const tab2 = await cp6Context.newPage();
    const tab2Element = tab2.locator("marinara-capability-tavola").first();
    tab2.on("pageerror", (error) => pageErrors.push(String(error?.message ?? error)));
    tab2.on("console", (message) => {
      if (message.type() === "error") consoleErrors.push("tab2: " + message.text());
    });
    try {
      await tab2.goto(`${ctx.engineBase}/`, { waitUntil: "domcontentloaded", timeout: 60_000 });
      await browserProof.dismissOnboarding(tab2);
      await tab2.evaluate(
        () =>
          new Promise((r) => {
            requestAnimationFrame(() => requestAnimationFrame(r));
          }),
      );
      await closeReleaseAnnouncement(tab2);
      await browserProof.ensureTavolaOpen(tab2);
      await browserProof.waitForTavolaScreen(tab2);
      await openActiveCampaign(tab2, campaignId);
      await waitForCondition(
        async () =>
          (await tab2Element.locator(".play-ui .dock").getAttribute("data-reader-ready")) === "true",
        20_000,
        "Tab 2 reader ready on CP6 campaign",
      );

      // Both tabs must agree on the one canonical claimed hint on the same Turn.
      await waitForCondition(
        async () => (await element.locator("[data-hint]").count()) === 1,
        15_000,
        "Tab 1 claimed one hint on shared Turn",
      );
      const sharedHintId = await element.locator("[data-hint]").getAttribute("data-hint");
      await waitForCondition(
        async () =>
          (await tab2Element.locator("[data-hint]").count()) === 1 &&
          (await tab2Element.locator("[data-hint]").getAttribute("data-hint")) === sharedHintId,
        10_000,
        "Tab 2 shows the same canonical claim on the same Turn",
      );
      const sharedSlot = await readStorageJson(page, HINTS_KEY);
      const tab2Slot = await readStorageJson(tab2, HINTS_KEY);
      assert.equal(tab2Slot.turnId, sharedSlot.turnId, "same turnId across tabs");
      assert.equal(tab2Slot.hintId, sharedSlot.hintId, "same hintId across tabs");

      // Stale snapshot from before Tab 1's Got-it write.
      const staleRawBeforeRetire = await readStorageRaw(tab2, HINTS_KEY);
      const retiredBefore = (await readStorageJson(tab2, HINTS_KEY)).retiredIds;
      assert.equal(retiredBefore.includes(sharedHintId), false, "hint not yet retired");

      // Tab 1 retires via real UI Got it -> storage event syncs into Tab 2 React state.
      await element.locator(`[data-testid="hint-${sharedHintId}-got-it"]`).click();
      await waitForCondition(
        async () => (await element.locator("[data-hint]").count()) === 0,
        5_000,
        "Tab 1 dismissed hint locally",
      );
      await waitForCondition(
        async () => (await tab2Element.locator("[data-hint]").count()) === 0,
        5_000,
        "Tab 2 hid retired hint from real storage event without reload",
      );
      assert.ok((await readStorageJson(page, HINTS_KEY)).retiredIds.includes(sharedHintId));

      // Tab 2 performs a stale whole-object write with pre-retirement retiredIds.
      // Real storage event fires in Tab 1, which repairs storage through monotonic
      // write; repair event fires back in Tab 2 and both converge with no loop.
      await tab2.evaluate(({ hintsKey, raw }) => window.localStorage.setItem(hintsKey, raw), {
        hintsKey: HINTS_KEY,
        raw: staleRawBeforeRetire,
      });
      await waitForCondition(
        async () => {
          const s1 = await readStorageJson(page, HINTS_KEY);
          const s2 = await readStorageJson(tab2, HINTS_KEY);
          return (
            Array.isArray(s1?.retiredIds) &&
            Array.isArray(s2?.retiredIds) &&
            s1.retiredIds.includes(sharedHintId) &&
            s2.retiredIds.includes(sharedHintId) &&
            JSON.stringify(s1) === JSON.stringify(s2)
          );
        },
        8_000,
        "stale whole-object write repaired and converged across both tabs",
      );
      await page.evaluate(
        () =>
          new Promise((r) => {
            requestAnimationFrame(() => requestAnimationFrame(r));
          }),
      );
      assert.equal(await element.locator("[data-hint]").count(), 0, "Tab 1 still shows no hint after repair");
      assert.equal(
        await tab2Element.locator("[data-hint]").count(),
        0,
        "Tab 2 still shows no hint after repair",
      );

      // Reload both tabs: retirement survived in storage and never un-retired.
      await browserProof.reloadTavola(page);
      await openCp6Campaign();
      await tab2.reload({ waitUntil: "domcontentloaded", timeout: 60_000 });
      await browserProof.ensureTavolaOpen(tab2);
      await browserProof.waitForTavolaScreen(tab2);
      await openActiveCampaign(tab2, campaignId);
      await waitForCondition(
        async () =>
          (await tab2Element.locator(".play-ui .dock").getAttribute("data-reader-ready")) === "true",
        20_000,
        "Tab 2 reader ready after reload",
      );
      const reloadedS1 = await readStorageJson(page, HINTS_KEY);
      const reloadedS2 = await readStorageJson(tab2, HINTS_KEY);
      assert.ok(reloadedS1.retiredIds.includes(sharedHintId), "retirement survives reload after stale write");
      assert.deepEqual(reloadedS2.retiredIds, reloadedS1.retiredIds, "both tabs reload identical retiredIds");
      assert.equal(await element.locator(`[data-testid="hint-${sharedHintId}"]`).count(), 0);
      assert.equal(await tab2Element.locator(`[data-testid="hint-${sharedHintId}"]`).count(), 0);

      results.crossTabMonotonicRetirement = {
        sharedCanonicalClaimAcrossTabs: true,
        storageEventHidInTab2WithoutReload: true,
        staleWholeObjectWriteRepairedAndConverged: true,
        retiredId: sharedHintId,
        survivesReloadInBothTabs: true,
      };
    } finally {
      await tab2.close().catch(() => undefined);
    }

    // K. Same-chapter reader pagination in a real browser: more chunks in Chapter 1
    //    (hasOlderUnloaded true then false via Load earlier turns) never trigger the
    //    Chapters hint; two real chapters do. Zero model calls (reader GET intercepted).
    const { context: chapterContext, page: cPage } = await createRegisteredContext(
      ctx,
      {
        viewport: { width: 1440, height: 900 },
        serviceWorkers: "block",
      },
      "cp6-chapter",
    );
    const cElement = cPage.locator("marinara-capability-tavola").first();
    cPage.on("pageerror", (error) => pageErrors.push(String(error?.message ?? error)));
    cPage.on("console", (message) => {
      if (message.type() === "error") consoleErrors.push("chapter-page: " + message.text());
    });
    let routeMode = "one-chapter";
    let cProviderCallsBefore = null;
    let chapterReaderServedInitial = 0;
    let chapterReaderServedEarlier = 0;
    try {
      const baseReader = await ctx.api(`/api/tavola/campaigns/${encodeURIComponent(campaignId)}/reader`);
      const tplTurn = baseReader.json.turns[0];
      const realHeadId = baseReader.json.headTurnId;
      assert.ok(tplTurn && realHeadId, "template Turn and head ID available for synthetic reader pages");

      const allIds = Array.from({ length: 40 }, (_, i) => (i === 39 ? realHeadId : randomUUID()));
      const makeTurn = (i, chapterNum) => ({
        ...tplTurn,
        id: allIds[i],
        parentId: i === 0 ? null : allIds[i - 1],
        kind: "act",
        storyPoint: 200 + i,
        action: { kind: "do", text: "Inspect the tide marks along the harbor quay." },
        prose: "The tide marks line the harbor quay in quiet rows.",
        recap: "Checked tide marks on the quay.",
        check: null,
        roll: null,
        backOff: null,
        chapterEnd: null,
        chapterCard: null,
        scene: { ...tplTurn.scene },
        story: { ...tplTurn.story, number: 1, chapter: chapterNum, chapters: 4 },
        hereNow: { ...tplTurn.hereNow },
        introductions: [],
        speakerLabels: [],
        bookmarked: false,
        bookmarkRevision: null,
      });

      const readerRouteRe = /\/api\/tavola\/campaigns\/[^/]+\/reader(?:\?|$)/u;
      const expectedPath = `/api/tavola/campaigns/${encodeURIComponent(campaignId)}/reader`;
      await cPage.route(readerRouteRe, async (route) => {
        const url = new URL(route.request().url());
        if (url.pathname !== expectedPath || route.request().method() !== "GET") {
          await route.continue();
          return;
        }
        const before = url.searchParams.get("before");
        const turns = allIds.map((_, i) => makeTurn(i, routeMode === "two-chapters" && i >= 36 ? 2 : 1));
        let body;
        if (before === null) {
          body = {
            tipTurnId: realHeadId,
            headTurnId: realHeadId,
            turns: turns.slice(15),
            before: allIds[14],
            skippedUnreadable: 0,
          };
        } else if (before === allIds[14]) {
          body = {
            tipTurnId: realHeadId,
            headTurnId: realHeadId,
            turns: turns.slice(0, 15),
            before: null,
            skippedUnreadable: 0,
          };
        } else {
          body = {
            tipTurnId: realHeadId,
            headTurnId: realHeadId,
            turns: [],
            before: null,
            skippedUnreadable: 0,
          };
        }
        if (before === null) chapterReaderServedInitial += 1;
        else if (before === allIds[14]) chapterReaderServedEarlier += 1;
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify(body),
        });
      });
      await chapterContext.addInitScript(
        ({ hintsKey }) => {
          window.localStorage.setItem(
            hintsKey,
            JSON.stringify({
              retiredIds: ["check", "turn", "here", "scenes", "records", "ideas", "reading"],
              turnId: null,
              hintId: null,
            }),
          );
        },
        { hintsKey: HINTS_KEY },
      );

      await cPage.goto(`${ctx.engineBase}/`, { waitUntil: "domcontentloaded", timeout: 60_000 });
      await browserProof.dismissOnboarding(cPage);
      await cPage.evaluate(
        () =>
          new Promise((r) => {
            requestAnimationFrame(() => requestAnimationFrame(r));
          }),
      );
      await closeReleaseAnnouncement(cPage);
      await browserProof.ensureTavolaOpen(cPage);
      await browserProof.waitForTavolaScreen(cPage);
      await openActiveCampaign(cPage, campaignId);
      await waitForCondition(
        async () => (await cElement.locator(".play-ui .dock").getAttribute("data-reader-ready")) === "true",
        20_000,
        "synthetic reader page ready",
      );
      cProviderCallsBefore = provider.totalCalls();

      await waitForCondition(
        async () => chapterReaderServedInitial >= 1,
        5_000,
        "synthetic initial reader page fulfilled via route",
      );
      assert.ok(chapterReaderServedEarlier === 0, "initial mount loads only first Chapter 1 chunk");
      await waitForCondition(
        async () => (await cElement.locator("article[data-turn-id]").count()) >= 25,
        5_000,
        "all 25 Turns of initial synthetic chunk render",
      );
      const articlesBefore = await cElement.locator("article[data-turn-id]").count();
      assert.equal(articlesBefore, 25, "initial chunk renders exactly 25 synthetic Turns");
      await cElement.locator('[data-testid="load-earlier-turns"]').waitFor({
        state: "visible",
        timeout: 5_000,
      });
      // hasOlderUnloaded is true right now, yet chapterCount is 1 so chapters never claims.
      await cPage.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      assert.equal(
        await cElement.locator('[data-testid="hint-chapters"]').count(),
        0,
        "older cursor inside Chapter 1 never triggers Chapters hint before pagination",
      );
      assert.equal(
        await cElement.locator("[data-hint]").count(),
        0,
        "no hint claims the Turn while only Chapter 1 is loaded",
      );
      const slotBeforePage = await readStorageJson(cPage, HINTS_KEY);
      assert.equal(slotBeforePage.turnId, null, "Turn slot unconsumed while only Chapter 1 loaded");
      assert.equal(slotBeforePage.hintId, null);

      // Click real Load earlier turns -> loads second chunk of Chapter 1.
      await cElement.locator('[data-testid="load-earlier-turns"]').click();
      await waitForCondition(
        async () => (await cElement.locator("article[data-turn-id]").count()) > articlesBefore,
        10_000,
        "second Chapter 1 chunk appended after Load earlier turns",
      );
      await waitForCondition(
        async () => (await cElement.locator('[data-testid="load-earlier-turns"]').count()) === 0,
        5_000,
        "older cursor exhausted after second Chapter 1 chunk",
      );
      const articlesAfter = await cElement.locator("article[data-turn-id]").count();
      assert.equal(articlesAfter, 40, "both Chapter 1 chunks render 40 Turns after Load earlier");
      assert.equal(chapterReaderServedEarlier, 1, "Load earlier made one earlier-chunk reader request");
      await cElement.evaluate(
        () =>
          new Promise((r) => {
            requestAnimationFrame(() => requestAnimationFrame(r));
          }),
      );
      assert.equal(await cElement.locator('[data-testid="hint-chapters"]').count(), 0);
      assert.equal(await cElement.locator("[data-hint]").count(), 0);
      const slotAfterPage = await readStorageJson(cPage, HINTS_KEY);
      assert.equal(slotAfterPage.turnId, null, "Turn slot still unconsumed after Chapter 1 pagination");
      assert.equal(slotAfterPage.hintId, null);

      // Positive control: when two real chapter labels exist, chapters hint claims.
      routeMode = "two-chapters";
      await cPage.reload({ waitUntil: "domcontentloaded", timeout: 60_000 });
      await browserProof.ensureTavolaOpen(cPage);
      await openActiveCampaign(cPage, campaignId);
      await waitForCondition(
        async () => (await cElement.locator(".play-ui .dock").getAttribute("data-reader-ready")) === "true",
        20_000,
        "two-chapter synthetic reader ready",
      );
      await cElement.locator('[data-testid="hint-chapters"]').waitFor({
        state: "visible",
        timeout: 10_000,
      });
      assert.ok(chapterReaderServedInitial >= 2, "two-chapter mode served synthetic initial reader page");
      assert.equal((await readStorageJson(cPage, HINTS_KEY))?.hintId, "chapters");
      assert.equal(provider.totalCalls(), cProviderCallsBefore, "pagination hint test made zero model calls");

      results.sameChapterPagination = {
        hasOlderUnloadedWithinChapter1: true,
        olderCursorDidNotTriggerChaptersHint: true,
        loadedArticlesBefore: articlesBefore,
        loadedArticlesAfter: articlesAfter,
        afterLoadEarlierStillChapter1NoHint: true,
        twoChapterPositiveShowsChaptersHint: true,
        modelCalls: 0,
      };
    } finally {
      await chapterContext.close().catch(() => undefined);
    }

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
        "CP6 Look preferences persisted device-locally with CP3 theme key sync, whitelisted parsing, corrupt-storage recovery, scoped Larger text that left host root font size untouched, and art/paint controls with no-art fallback. Play notes defaulted Off on the 0.4.0 public release with Turn-ID keyed ratings preserved through Look On/Off overrides and History unchanged. Motion offered only Match Marinara and On, followed live host reduceAmbientEffects and device prefers-reduced-motion without reload or Engine storage fallback, and staged instant reveal worked in both modes with identical stored result order and announcements. Ideas preference changed only on explicit clicks while Ideas kept collapsed-by-default semantics and drafts survived. Hints stored only retiredIds/turnId/hintId, hid on irrelevance without replacement, retired permanently on use/Got it, ignored ?fresh=1, and kept the check hint above and undimmed over the active veil at 390x700 and 390x667 with odds/stake/strength/cost/buttons together and first-turn phone hint on tucked Write strip, visible-only modal focus/inert containment, and zero page or console errors.",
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

// Selectable step entry for the CP6 Look/motion/hints proof. The proof creates
// its own campaign through the real Setup UI and its own registered contexts,
// so the step needs no fixture import and shares no state with other steps.
export async function runCp6Step(ctx) {
  const proof = await runCp6LookMotionHintsProof(ctx);
  ctx.assertions?.record("cp6_look.proof", "pass");
  return {
    summary: proof.summary,
    cp6: proof,
    screenshots: proof.screenshots ?? [],
  };
}
