import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import path from "node:path";
import * as browserProof from "../browser-proof.mjs";
import {
  createRegisteredContext,
  ensureBrowserPage,
  ensureScriptedProviderAndConnection,
  openActiveCampaign,
  waitForCampaignDetail,
  waitForCondition,
} from "./shared.mjs";

// Shared constants and stateless helpers for the CP6 browser-proof steps.
// Each step creates its own campaign and registered contexts through
// createCp6Harness, so no mutable state is shared between steps.
export const PREFS_KEY = "tavola:prefs:v1";
export const THEME_KEY = "tavola:look-theme";
export const HINTS_KEY = "tavola:hints:v1";

export async function closeReleaseAnnouncement(page) {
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

export async function readStorageJson(page, key) {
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

export async function readStorageRaw(page, key) {
  return page.evaluate((storageKey) => window.localStorage.getItem(storageKey), key);
}

export async function liveRegionText(element) {
  return ((await element.locator('.tavola-sr[role="status"]').textContent()) ?? "").trim();
}

export async function closeEnginePanels(page) {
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

export async function openLook(page, element) {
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

export async function closeLookWithEscape(page, element, expectedTrigger = "look-button") {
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

export async function assertDrawerTabContainment(page, element, presses, label) {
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

export async function ensurePhoneDockExpandedLocal(page, element) {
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

export async function scrollStoryTo(page, direction) {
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

export async function focusStoryScroller(page) {
  await page
    .locator("marinara-capability-tavola")
    .first()
    .evaluate((host) => {
      const sc = host.shadowRoot?.querySelector('[data-testid="story-scroll"]');
      sc?.focus({ preventScroll: true });
    });
}

export async function setHostReduce(page, value) {
  await page.evaluate((next) => {
    const store = globalThis.__MARINARA_HOST__?.stores?.ui;
    if (!store || typeof store.setState !== "function") {
      throw new Error("host ui store setState unavailable for test driver");
    }
    store.setState({ reduceAmbientEffects: next });
  }, value);
}

export async function readHostReduce(page) {
  return page.evaluate(() => {
    const store = globalThis.__MARINARA_HOST__?.stores?.ui;
    return store?.getState?.().reduceAmbientEffects ?? null;
  });
}

export async function reducedClassPresent(element) {
  return element.evaluate(
    (host) => host.shadowRoot?.querySelector(".play-ui")?.classList.contains("reduce-motion") === true,
  );
}

export async function installPhaseObserver(page) {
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

export async function readPhasesAndStop(page) {
  return page.evaluate(() => {
    window.__cp6PhaseObserver?.disconnect();
    return [...(window.__cp6Phases ?? [])];
  });
}
export async function ideasOpenNow(element) {
  return element.evaluate((host) => {
    const d = host.shadowRoot?.querySelector('[data-testid="ideas"]');
    return d ? Boolean(d.open) : null;
  });
}

// Creates the per-step CP6 harness: its own registered context, page listeners,
// and a campaign created through the real Setup UI. Returns the closures and
// state the step's section code uses. On setup failure the context is closed
// and host state restored before the error propagates.
export async function createCp6Harness(ctx, label, title) {
  await ensureBrowserPage(ctx);
  await ensureScriptedProviderAndConnection(ctx);
  const provider = ctx.scriptedProvider;

  const { context: cp6Context, page } = await createRegisteredContext(
    ctx,
    {
      viewport: { width: 1440, height: 900 },
      serviceWorkers: "block",
    },
    label,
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
  let openingTurnId = null;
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

  const h = {
    ctx,
    context: cp6Context,
    page,
    element,
    provider,
    pageErrors,
    consoleErrors,
    nonGetApi,
    screenshots,
    results,
    captureFull,
    openCp6Campaign,
    campaignId: null,
    openingTurnId: null,
    initialHostReduce: null,
    originalEngineUiRaw: null,
    setWatchConsole(v) {
      watchConsole = v;
    },
  };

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
      title,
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
    openingTurnId = started.openingBody.turnId;
    await waitForCampaignDetail(
      ctx,
      campaignId,
      (detail) => detail.progress?.headTurnId === openingTurnId && detail.progress?.inflightJobId === null,
      "CP6 opening commit",
      45_000,
    );
    await openCp6Campaign();
  } catch (error) {
    Object.assign(h, { campaignId, openingTurnId, initialHostReduce, originalEngineUiRaw });
    await closeCp6Harness(h);
    throw error;
  }
  Object.assign(h, { campaignId, openingTurnId, initialHostReduce, originalEngineUiRaw });
  return h;
}

// Asserts the step finished with zero page/console errors and writes the
// step's results evidence file. Runs only after every phase passed, matching
// the original monolith where a section failure skipped these asserts.
export async function assertCp6HarnessClean(ctx, h, evidenceFileName) {
  assert.deepEqual(
    h.pageErrors,
    [],
    `no uncaught page errors during CP6 browser proof: ${h.pageErrors.join(" | ")}`,
  );
  assert.deepEqual(
    h.consoleErrors,
    [],
    `no console errors during CP6 browser proof: ${h.consoleErrors.join(" | ")}`,
  );
  h.results.noPageOrConsoleErrors = true;

  writeFileSync(path.join(ctx.evidenceDir, evidenceFileName), `${JSON.stringify(h.results, null, 2)}\n`);
}

// Best-effort restore of the host reduce setting and Engine UI storage raw
// value captured at setup, then closes the step's registered context.
export async function closeCp6Harness(h) {
  h.setWatchConsole(false);
  try {
    if (typeof h.initialHostReduce === "boolean" && h.originalEngineUiRaw !== null) {
      await h.page.evaluate(
        ({ value, raw }) => {
          const store = globalThis.__MARINARA_HOST__?.stores?.ui;
          if (store && typeof store.setState === "function") store.setState({ reduceAmbientEffects: value });
          if (raw !== null) window.localStorage.setItem("marinara-engine-ui", raw);
        },
        { value: h.initialHostReduce, raw: h.originalEngineUiRaw },
      );
    }
  } catch {
    // Context closes next. Best-effort restore of host setting.
  }
  await h.context.close().catch(() => undefined);
}
