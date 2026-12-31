import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { chromium } from "playwright-core";
import { withWait, setWaitLabel } from "./harness/ctx.mjs";
import { delay, escapeRegExp } from "./support.mjs";

// --- Event-driven condition helpers (rank 4) ---
//
// These replace arbitrary `await delay(N)` settle waits with the actual state
// that makes the following assertion non-vacuous. Each helper polls a concrete
// condition (viewport dimensions, computed style, geometry stability, DOM
// attach/detach) on a bounded interval. The poll interval inside the condition
// loop is legal; an arbitrary fixed sleep hoping the UI settled is not.

// Waits for the viewport to reach the expected dimensions AND the Tavola host
// geometry to stabilize across two animation frames. Replaces fixed delays
// after page.setViewportSize.
export async function waitForViewportSettled(page, width, height, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const state = await page.evaluate(() => ({
      w: window.innerWidth,
      h: window.innerHeight,
    }));
    if (state.w === width && state.h === height) {
      // Confirm host geometry is stable across two frames.
      const stable = await page.evaluate(
        () =>
          new Promise((resolve) => {
            const host = document.querySelector("marinara-capability-tavola");
            if (!host) {
              resolve(true);
              return;
            }
            const r1 = host.getBoundingClientRect();
            requestAnimationFrame(() => {
              const r2 = host.getBoundingClientRect();
              resolve(Math.abs(r1.width - r2.width) < 0.5 && Math.abs(r1.height - r2.height) < 0.5);
            });
          }),
      );
      if (stable) return;
    }
    await delay(50);
  }
  throw new Error(`viewport did not settle at ${width}x${height} within ${timeoutMs}ms`);
}

// Waits for an element inside the Tavola shadow root to have stable geometry
// across two animation frames. Replaces fixed delays after scrolls, drawer
// opens, or layout changes. The selector is matched inside the shadow root.
export async function waitForStableGeometry(page, selector, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const stable = await page.evaluate(
      (sel) =>
        new Promise((resolve) => {
          const host = document.querySelector("marinara-capability-tavola");
          const root = host?.shadowRoot;
          const el = root?.querySelector(sel);
          if (!el) {
            resolve(false);
            return;
          }
          const r1 = el.getBoundingClientRect();
          requestAnimationFrame(() => {
            const r2 = el.getBoundingClientRect();
            resolve(
              Math.abs(r1.top - r2.top) < 0.5 &&
                Math.abs(r1.left - r2.left) < 0.5 &&
                Math.abs(r1.width - r2.width) < 0.5 &&
                Math.abs(r1.height - r2.height) < 0.5,
            );
          });
        }),
      selector,
    );
    if (stable) return;
    await delay(50);
  }
  throw new Error(`geometry did not stabilize for ${selector} within ${timeoutMs}ms`);
}

// Waits for the story scroller's scrollTop to stabilize across two animation
// frames. Replaces fixed delays after programmatic or wheel scrolls.
export async function waitForScrollSettled(page, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const stable = await page.evaluate(
      () =>
        new Promise((resolve) => {
          const host = document.querySelector("marinara-capability-tavola");
          const sc = host?.shadowRoot?.querySelector('[data-testid="story-scroll"]');
          if (!sc) {
            resolve(true);
            return;
          }
          const t1 = sc.scrollTop;
          requestAnimationFrame(() => {
            resolve(Math.abs(sc.scrollTop - t1) < 0.5);
          });
        }),
    );
    if (stable) return;
    await delay(50);
  }
  throw new Error(`scroll did not settle within ${timeoutMs}ms`);
}

// Waits for a computed style property on a shadow-root element to reach an
// expected value. Replaces fixed delays after theme/motion/drawer changes.
export async function waitForComputedStyle(page, selector, property, expected, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    last = await page.evaluate(
      ({ sel, prop }) => {
        const host = document.querySelector("marinara-capability-tavola");
        const el = host?.shadowRoot?.querySelector(sel);
        return el ? getComputedStyle(el)[prop] : null;
      },
      { sel: selector, prop: property },
    );
    if (last === expected) return;
    await delay(50);
  }
  throw new Error(
    `computed ${property} on ${selector} did not become ${expected} (last: ${last}) within ${timeoutMs}ms`,
  );
}

// Runs fn with an operation-specific wait label on ctx.progress, restoring the
// previous label in finally. Use this to wrap shared helper bodies so heartbeat
// and failure evidence name the actual operation, not only the step title.
export async function withWaitLabel(ctx, label, fn) {
  const progress = ctx?.progress;
  if (!progress || typeof progress.setWait !== "function") return fn();
  const previous = typeof progress.currentWait === "function" ? progress.currentWait() : null;
  progress.setWait(label);
  try {
    return await fn();
  } finally {
    progress.setWait(previous);
  }
}

export async function launchBrowser(preferred) {
  const attempts = [];
  if (preferred) {
    if (existsSync(preferred)) attempts.push({ executablePath: preferred, label: preferred });
    else attempts.push({ channel: preferred, label: preferred });
  } else {
    attempts.push({ channel: "chrome", label: "chrome" });
    attempts.push({ channel: "msedge", label: "msedge" });
  }
  let lastError;
  for (const attempt of attempts) {
    try {
      const options = { headless: true };
      if (attempt.executablePath) options.executablePath = attempt.executablePath;
      else options.channel = attempt.channel;
      const browser = await chromium.launch(options);
      return { browser, label: attempt.label, version: browser.version() };
    } catch (error) {
      lastError = error;
    }
  }
  throw new Error(
    `Could not launch an installed Chrome or Edge browser: ${lastError instanceof Error ? lastError.message : String(lastError)}`,
  );
}

function tavolaElement(page) {
  return page.locator("marinara-capability-tavola").first();
}

// Matches the Engine's AppBannerHost across versions: v2.5.3 used z-[9999],
// v2.5.4 uses z-(--mari-layer-popup). The fixed positioning, safe-area-inset,
// and max-h-[50dvh] classes are stable across both.
const APP_BANNER_HOST_SELECTOR = 'div.fixed[class*="max-h-[50dvh]"][class*="safe-area-inset"]';

// Waits for a locator to detach within the timeout. Unlike a swallowed
// waitFor, a failure here throws with the active wait label so the proof
// fails at the dismissal point, not at a later intercepted click.
async function waitForDetachedOrFail(locator, timeoutMs, label) {
  try {
    await locator.waitFor({ state: "detached", timeout: timeoutMs });
  } catch (error) {
    throw new Error(`${label}: overlay did not detach within ${timeoutMs}ms`, { cause: error });
  }
}

// Dismisses the Engine's release announcement ("What's New?") dialog through
// its Got it control. This is the one strict centralized helper for the
// release dialog: a visible dialog with no Got it control fails, and a dialog
// that does not detach after Got it fails at the dismissal. There is no
// silent Escape fallback and no swallowed detach wait. Returns true when a
// dialog was dismissed, false when none was present (the dialog only exists
// on version upgrades, so a missing dialog is not a failure).
export async function dismissReleaseAnnouncement(page) {
  return withWait("dismissing Engine release announcement", async () => {
    const dialog = page.locator('[role="dialog"][aria-label="What\'s New?"]').first();
    if ((await dialog.count()) === 0) return false;
    if (!(await dialog.isVisible().catch(() => false))) return false;
    const gotIt = dialog.getByRole("button", { name: /got it/iu }).first();
    if ((await gotIt.count()) === 0 || !(await gotIt.isVisible().catch(() => false))) {
      throw new Error("The Engine release dialog shows no visible Got it control.");
    }
    await gotIt.click();
    await waitForDetachedOrFail(dialog, 5_000, "Engine release dialog dismissal");
    return true;
  });
}

// Dismiss Engine app banners through their accessible Dismiss control. A banner
// without a Dismiss control is a real blocker and must fail the proof. Each
// dismissal is confirmed by the banner detaching; a banner that stays after
// its Dismiss click fails here with the active wait label.
export async function dismissAppBanners(page) {
  return withWait("dismissing Engine app banners", async () => {
    // The Engine's release dialog sits above app banners. Close it before trying
    // to click a banner control that it would otherwise intercept.
    await dismissReleaseAnnouncement(page);
    const host = page.locator(APP_BANNER_HOST_SELECTOR).first();
    let dismissed = 0;
    for (let attempt = 0; attempt < 8; attempt += 1) {
      if ((await host.count()) === 0 || !(await host.isVisible().catch(() => false))) return dismissed;
      // The seasonal greeting modal can open over the banner while onboarding
      // completes and settings sync (the December window). Its backdrop
      // intercepts pointer events, so dismiss a visible greeting before
      // clicking the banner control instead of retrying against the backdrop.
      const greeting = page.locator(SEASONAL_GREETING_MODAL_SELECTOR).first();
      if ((await greeting.count()) > 0 && (await greeting.isVisible().catch(() => false))) {
        await dismissSeasonalGreeting(page);
      }
      const dismiss = host.getByRole("button", { name: "Dismiss", exact: true }).first();
      if ((await dismiss.count()) === 0 || !(await dismiss.isVisible().catch(() => false))) {
        const text = ((await host.innerText().catch(() => "")) ?? "")
          .replace(/\s+/gu, " ")
          .trim()
          .slice(0, 200);
        throw new Error(`An Engine app banner without a Dismiss control covers the page: ${text}`);
      }
      await dismiss.click();
      dismissed += 1;
      // Confirm this banner detached before checking for another. A banner that
      // stays after its Dismiss click fails here, not at a later intercepted click.
      await waitForDetachedOrFail(host, 5_000, `Engine app banner dismissal ${dismissed}`);
    }
    if ((await host.count()) > 0 && (await host.isVisible().catch(() => false))) {
      throw new Error("An Engine app banner still covers the page after dismissal.");
    }
    return dismissed;
  });
}

// The Engine's seasonal greeting modal carries this stable, locale-independent
// marker inside its dialog (SeasonalGreetingModal.tsx in the Engine client).
const SEASONAL_GREETING_MODAL_SELECTOR = 'div[data-component="SeasonalGreetingModal"]';

// Dismiss the Engine's seasonal greeting modal when a seasonal theme is active.
// App.tsx sets document.documentElement.dataset.seasonalTheme only while a
// theme is on, so outside the holiday windows this returns at once. The modal
// opens after onboarding completes and settings sync, so it can appear shortly
// after dismissOnboarding finishes; wait a bounded time for it. Presentation
// records the greeting as shown for the year, so a profile that already saw it
// never shows it again and a missing modal is not a failure. A modal that is
// present but refuses to detach after Keep it fails at the dismissal.
export async function dismissSeasonalGreeting(page) {
  const __restoreWait251 = setWaitLabel("dismissing seasonal greeting");
  try {
    const themeActive = await page
      .evaluate(() => Boolean(document.documentElement.dataset.seasonalTheme))
      .catch(() => false);
    if (!themeActive) return false;
    const modal = page.locator(SEASONAL_GREETING_MODAL_SELECTOR).first();
    // Bounded poll for the modal to appear (it opens after settings sync). The
    // poll interval is a bounded condition check, not a fixed settle delay.
    const appearDeadline = Date.now() + 5000;
    while (Date.now() < appearDeadline) {
      if ((await modal.count()) > 0 && (await modal.isVisible().catch(() => false))) break;
      if ((await modal.count()) === 0 && Date.now() > appearDeadline - 2500) return false;
      await delay(100);
    }
    if ((await modal.count()) === 0 || !(await modal.isVisible().catch(() => false))) return false;
    const dialog = page.locator(`div[role="dialog"]:has(${SEASONAL_GREETING_MODAL_SELECTOR})`).first();
    const keep = dialog.getByRole("button", { name: "Keep it", exact: true }).first();
    if ((await keep.count()) === 0 || !(await keep.isVisible().catch(() => false))) {
      throw new Error("The Engine seasonal greeting modal shows no Keep it control.");
    }
    await keep.click();
    await waitForDetachedOrFail(dialog, 5_000, "Engine seasonal greeting dismissal");
    return true;
  } finally {
    __restoreWait251();
  }
}

export async function ensureTavolaOpen(page) {
  await page.waitForLoadState("domcontentloaded");
  const tab = page.locator('button[data-home-package-id="tavola"]').first();
  await tab.waitFor({ state: "attached", timeout: 60_000 });
  await dismissAppBanners(page);
  await dismissSeasonalGreeting(page);
  // On small viewports the Engine chat sidebar opens as a full-screen sheet
  // that covers the home tab bar (the seasonal Mari greeting does this in the
  // December window), so close any visible Engine panel before touching the
  // tab. Desktop side panels do not cover the tab bar and are left alone.
  if ((page.viewportSize()?.width ?? 1440) <= 860) await closeMobileSidebar(page);
  const element = tavolaElement(page);
  if ((await element.count()) === 0) {
    await tab.click();
  }
  await element.waitFor({ state: "attached", timeout: 30_000 });
  await element.getByRole("heading", { name: "Tavola", level: 1 }).waitFor({ timeout: 30_000 });
  return element;
}

export async function dismissOnboarding(page) {
  const __restoreWait292 = setWaitLabel("dismissing onboarding");
  try {
    const dialog = page.locator('[data-component="OnboardingTutorial.Card"]');
    const skip = page.getByRole("button", { name: "Skip Tutorial", exact: true });
    // Bounded poll for the onboarding card to appear. The poll interval is a
    // bounded condition check, not a fixed settle delay.
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      if (
        (await skip.count()) > 0 &&
        (await skip
          .first()
          .isVisible()
          .catch(() => false))
      ) {
        await skip.first().click();
        await waitForDetachedOrFail(dialog, 6_000, "Engine onboarding dismissal");
        await page
          .waitForFunction(
            () => {
              try {
                const stored = localStorage.getItem("marinara-engine-ui");
                return Boolean(stored && stored.includes('"hasCompletedOnboarding":true'));
              } catch {
                return true;
              }
            },
            undefined,
            { timeout: 4000 },
          )
          .catch(() => undefined);
        return true;
      }
      if ((await dialog.count()) === 0 && Date.now() > deadline - 2500) return false;
      await delay(100);
    }
    // The dialog is present but the Skip control never became visible. This is
    // a real blocker: fail here instead of pressing Escape and hoping.
    if ((await dialog.count()) > 0 && (await dialog.isVisible().catch(() => false))) {
      throw new Error("The Engine onboarding dialog shows no visible Skip Tutorial control.");
    }
    return false;
  } finally {
    __restoreWait292();
  }
}

export async function openHomeAndTavola(page, baseUrl) {
  await page.goto(`${baseUrl}/`, { waitUntil: "domcontentloaded", timeout: 60_000 });
  const tab = page.locator('button[data-home-package-id="tavola"]').first();
  await tab.waitFor({ state: "attached", timeout: 60_000 });
  await dismissAppBanners(page);
  await dismissOnboarding(page);
  await dismissSeasonalGreeting(page);
  return ensureTavolaOpen(page);
}

const FIELD_TEST_IDS = {
  title: "setup-title",
  premise: "setup-premise",
  tone: "setup-tone",
  writingDirections: "setup-writing-directions",
  playerName: "setup-player-name",
  playerDescription: "setup-player-description",
  contentBoundaries: "setup-content-boundaries",
  storyPitch: "setup-story-pitch",
};

const LABEL_FIELDS = {
  "Campaign title": "title",
  Premise: "premise",
  Tone: "tone",
  "Writing directions (optional)": "writingDirections",
  "Character name": "playerName",
  "Character description": "playerDescription",
  "Content ratings / boundaries": "contentBoundaries",
  "Story pitch": "storyPitch",
};

async function waitForTextClear(page, text) {
  const element = tavolaElement(page);
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    const present = await element.evaluate(
      (node, marker) => (node.shadowRoot?.textContent ?? "").includes(marker),
      text,
    );
    if (!present) return;
    await delay(150);
  }
  throw new Error(`Tavola text did not clear: ${text}`);
}

export async function waitForList(page) {
  const __restoreWait382 = setWaitLabel("waiting for campaigns list");
  try {
    const element = tavolaElement(page);
    await element.locator('[data-testid="campaigns-screen"]').waitFor({ state: "visible", timeout: 30_000 });
    await waitForTextClear(page, "Loading campaigns.");
  } finally {
    __restoreWait382();
  }
}

export async function waitForSetup(page) {
  const __restoreWait389 = setWaitLabel("waiting for setup screen");
  try {
    const element = tavolaElement(page);
    await element.locator('[data-testid="setup-screen"]').waitFor({ state: "visible", timeout: 30_000 });
    await waitForTextClear(page, "Loading campaign.");
    await waitForTextClear(page, "Loading Tavola settings.");
  } finally {
    __restoreWait389();
  }
}

export async function waitForPlay(page) {
  const __restoreWait397 = setWaitLabel("waiting for play screen");
  try {
    const element = tavolaElement(page);
    await element.locator('[data-testid="play-screen"]').waitFor({ state: "visible", timeout: 30_000 });
    await waitForTextClear(page, "Loading campaign.");
  } finally {
    __restoreWait397();
  }
}

export async function waitForTavolaScreen(page) {
  const element = tavolaElement(page);
  const deadline = Date.now() + 25_000;
  while (Date.now() < deadline) {
    const state = await element.evaluate((node) => {
      const root = node.shadowRoot;
      if (!root) return { loading: true, screen: null };
      const text = root.textContent ?? "";
      const screen = root.querySelector('[data-testid="campaigns-screen"]')
        ? "campaigns"
        : root.querySelector('[data-testid="setup-screen"]')
          ? "setup"
          : root.querySelector('[data-testid="play-screen"]')
            ? "play"
            : null;
      return {
        loading: text.includes("Loading campaigns.") || text.includes("Loading campaign."),
        screen,
      };
    });
    if (!state.loading && state.screen) return state;
    await delay(250);
  }
  throw new Error("Tavola view did not finish loading.");
}

export async function backToCampaigns(page) {
  const __restoreWait430 = setWaitLabel("navigating back to campaigns");
  try {
    const element = tavolaElement(page);
    // After a reload the play screen passes through a loading fallback that
    // renders its own Back to Campaigns button; that button unmounts when the
    // shell or an error state replaces the fallback, so wait out any in-flight
    // load before choosing a navigation path.
    await waitForTextClear(page, "Loading campaign.");
    await waitForTextClear(page, "Loading campaigns.");
    const list = element.locator('[data-testid="campaigns-screen"]');
    if (
      (await list.count()) > 0 &&
      (await list
        .first()
        .isVisible()
        .catch(() => false))
    ) {
      await waitForList(page);
      return;
    }
    // Setup and the non-shell play fallback keep a Back to Campaigns button.
    const back = element.getByRole("button", { name: "Back to Campaigns", exact: true }).first();
    if (await back.isVisible().catch(() => false)) {
      await back.click();
      await waitForList(page);
      return;
    }
    // Lost-head recovery lists All campaigns directly, without the masthead.
    const recoveryCampaigns = element.locator('[data-testid="menu-campaigns"]');
    if (
      await recoveryCampaigns
        .first()
        .isVisible()
        .catch(() => false)
    ) {
      await recoveryCampaigns.first().click();
      await waitForList(page);
      return;
    }
    // The play shell leaves through the masthead Menu > All campaigns. The
    // masthead stays mounted in every subview, so this works from History,
    // Records, and Campaign settings too.
    const menuButton = element.locator('[data-testid="menu-button"]');
    await menuButton.waitFor({ state: "visible", timeout: 20_000 });
    await menuButton.click();
    const allCampaigns = element.locator('[data-testid="play-drawer"] [data-testid="menu-campaigns"]');
    await allCampaigns.waitFor({ state: "visible", timeout: 15_000 });
    await allCampaigns.click();
    await waitForList(page);
  } finally {
    __restoreWait430();
  }
}

export async function newCampaignViaUi(page) {
  const element = tavolaElement(page);
  await waitForList(page);
  await element.locator('[data-testid="new-campaign"]').click();
  await waitForSetup(page);
}

export async function fillSetupFields(page, fields) {
  const element = tavolaElement(page);
  for (const [field, value] of Object.entries(fields)) {
    if (value === undefined) continue;
    const testId = FIELD_TEST_IDS[field];
    if (!testId) throw new Error(`Unknown campaign field: ${field}`);
    await element.locator(`[data-testid="${testId}"]`).fill(String(value));
  }
}

export async function createCampaignViaUi(page, fields) {
  const element = tavolaElement(page);
  await newCampaignViaUi(page);
  await fillSetupFields(page, fields);
  const [response] = await Promise.all([
    page.waitForResponse(
      (candidate) =>
        new URL(candidate.url()).pathname === "/api/tavola/campaigns" &&
        candidate.request().method() === "POST",
      { timeout: 30_000 },
    ),
    element.locator('[data-testid="setup-save"]').click(),
  ]);
  const body = await response.json();
  if (response.status() !== 201) {
    throw new Error(`UI campaign create returned HTTP ${response.status()}: ${JSON.stringify(body)}`);
  }
  await element
    .locator('[data-testid="setup-save-notice"]')
    .filter({ hasText: "Campaign saved." })
    .waitFor({ timeout: 15_000 });
  await waitForSetup(page);
  return { status: response.status(), body };
}

// Opens a campaign by its durable campaign id, never by title: titles can
// repeat across flows, and ordinary navigation must not depend on list order.
// The row is located through its data-campaign-id attribute, and the loaded
// detail response is asserted to name the same id, so a wrong-campaign open
// fails here instead of misaligning later Turn-id assertions. Title-based
// lookup stays available only through openCampaignByTitleViaUi for the one
// proof whose subject is title display itself.
export async function openCampaignViaUi(page, campaignId) {
  const __restoreWait530 = setWaitLabel(`opening campaign ${campaignId}`);
  try {
    const element = tavolaElement(page);
    await waitForList(page);
    const row = element.locator(`[data-testid="campaign-row"][data-campaign-id="${campaignId}"]`);
    await row.waitFor({ state: "visible", timeout: 20_000 });
    const action = row.locator('[data-testid="campaign-action"]');
    const label = (await action.getAttribute("aria-label")) ?? "";
    const detailPath = `/api/tavola/campaigns/${encodeURIComponent(campaignId)}`;
    const [detailResponse] = await Promise.all([
      page.waitForResponse(
        (candidate) =>
          candidate.request().method() === "GET" && new URL(candidate.url()).pathname === detailPath,
        { timeout: 30_000 },
      ),
      action.click(),
    ]);
    assert.equal(
      detailResponse.status(),
      200,
      `campaign detail load for ${campaignId} returned HTTP ${detailResponse.status()}`,
    );
    if (label.startsWith("Resume setup")) {
      await waitForSetup(page);
      return { screen: "setup", label, campaignId };
    }
    await waitForPlay(page);
    return { screen: "play", label, campaignId };
  } finally {
    __restoreWait530();
  }
}

// Title-based opening exists only for proofs whose subject is title display
// or duplicate-title behavior. Every ordinary navigation uses
// openCampaignViaUi with a campaign id.
export async function openCampaignByTitleViaUi(page, title) {
  const element = tavolaElement(page);
  await waitForList(page);
  const rows = element.locator('[data-testid="campaign-row"]');
  const count = await rows.count();
  for (let index = 0; index < count; index += 1) {
    const row = rows.nth(index);
    const rowTitle = (await row.locator("strong").textContent())?.trim() ?? "";
    if (rowTitle !== title) continue;
    const action = row.locator('[data-testid="campaign-action"]');
    const label = (await action.getAttribute("aria-label")) ?? "";
    await action.click();
    if (label.startsWith("Resume setup")) {
      await waitForSetup(page);
      return { screen: "setup", label };
    }
    await waitForPlay(page);
    return { screen: "play", label };
  }
  throw new Error(`Campaign row not found: ${title}`);
}

export async function listTitlesViaUi(page) {
  const element = tavolaElement(page);
  await waitForList(page);
  return element.locator('[data-testid="campaign-list"] strong').allTextContents();
}

export async function readFieldValue(page, label) {
  const field = LABEL_FIELDS[label];
  const testId = field ? FIELD_TEST_IDS[field] : null;
  if (!testId) throw new Error(`Unknown campaign field label: ${label}`);
  return tavolaElement(page).locator(`[data-testid="${testId}"]`).inputValue();
}

export async function waitForFieldValue(page, label, expected, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  let value = null;
  while (Date.now() < deadline) {
    value = await readFieldValue(page, label);
    if (value === expected) return value;
    await delay(150);
  }
  throw new Error(
    `Field ${label} did not become ${JSON.stringify(expected)}; last value ${JSON.stringify(value)}`,
  );
}

export async function editCampaignViaUi(page, fields) {
  const element = tavolaElement(page);
  await fillSetupFields(page, fields);
  const [response] = await Promise.all([
    page.waitForResponse(
      (candidate) => {
        const pathname = new URL(candidate.url()).pathname;
        return (
          candidate.request().method() === "PATCH" && /^\/api\/tavola\/campaigns\/[^/]+$/u.test(pathname)
        );
      },
      { timeout: 30_000 },
    ),
    element.locator('[data-testid="setup-save"]').click(),
  ]);
  const body = await response.json();
  if (response.status() !== 200) {
    throw new Error(`UI campaign save returned HTTP ${response.status()}: ${JSON.stringify(body)}`);
  }
  await element
    .locator('[data-testid="setup-save-notice"]')
    .filter({ hasText: "Campaign saved." })
    .waitFor({ timeout: 15_000 });
  return { status: response.status(), body };
}

export async function saveStaleEditViaUi(page, fields) {
  const element = tavolaElement(page);
  await fillSetupFields(page, fields);
  const [response] = await Promise.all([
    page.waitForResponse(
      (candidate) => {
        const pathname = new URL(candidate.url()).pathname;
        return (
          candidate.request().method() === "PATCH" && /^\/api\/tavola\/campaigns\/[^/]+$/u.test(pathname)
        );
      },
      { timeout: 30_000 },
    ),
    element.locator('[data-testid="setup-save"]').click(),
  ]);
  const body = await response.json();
  const conflict = element.locator('[data-testid="setup-conflict"]');
  await conflict.waitFor({ state: "visible", timeout: 15_000 });
  await conflict
    .getByText("This campaign changed elsewhere", { exact: true })
    .first()
    .waitFor({ timeout: 15_000 });
  const currentRevision = body?.currentRevision;
  if (typeof currentRevision === "number") {
    await conflict
      .getByText(`The current revision is ${currentRevision}.`, { exact: true })
      .first()
      .waitFor({ timeout: 15_000 });
  }
  const saveDisabled = await element.locator('[data-testid="setup-save"]').isDisabled();
  return { status: response.status(), body, saveDisabled };
}

export async function reloadLatestViaUi(page) {
  const element = tavolaElement(page);
  await element.locator('[data-testid="setup-reload-latest"]').click();
  await element.locator('[data-testid="setup-conflict"]').waitFor({ state: "detached", timeout: 15_000 });
  await waitForSetup(page);
}

async function waitForConnectionModel(page) {
  const response = await page
    .waitForResponse(
      (candidate) =>
        candidate.request().method() === "GET" &&
        /^\/api\/tavola\/connections\/[^/]+$/u.test(new URL(candidate.url()).pathname),
      { timeout: 15_000 },
    )
    .catch(() => null);
  if (!response || !response.ok()) return null;
  try {
    const body = await response.json();
    if (body?.available === true && typeof body.model === "string" && body.model.trim().length > 0) {
      return body.model.trim();
    }
  } catch {
    // The fallback connection text stays in place.
  }
  return null;
}

export async function waitForPitchReview(page) {
  const element = tavolaElement(page);
  await element.locator('[data-testid="pitch-review"]').waitFor({ state: "visible", timeout: 30_000 });
  await element.locator('[data-testid="pitch-rendered"]').waitFor({ state: "visible", timeout: 45_000 });
  await element.locator('[data-testid="pitch-running"]').waitFor({ state: "detached", timeout: 10_000 });
}

export async function readPitchRendered(page) {
  return ((await tavolaElement(page).locator('[data-testid="pitch-rendered"]').textContent()) ?? "").trim();
}

export async function selectConnectionViaUi(page, connectionName) {
  const element = tavolaElement(page);
  await element.locator('[data-testid="setup-connection-picker"]').click();
  const dialog = page.locator(".connection-picker-dialog").first();
  await dialog.waitFor({ state: "visible", timeout: 20_000 });
  const row = dialog.getByRole("button", { name: new RegExp(escapeRegExp(connectionName)) }).first();
  try {
    await row.waitFor({ state: "visible", timeout: 20_000 });
  } catch (error) {
    const snapshot = await dialog.evaluate((node) => ({
      text: (node.textContent ?? "").replace(/\s+/gu, " ").trim().slice(0, 1200),
      buttons: [...node.querySelectorAll("button")]
        .map((button) => ({
          label: button.getAttribute("aria-label"),
          text: (button.textContent ?? "").replace(/\s+/gu, " ").trim().slice(0, 120),
        }))
        .slice(0, 40),
    }));
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(
      `Connection picker row ${connectionName} not found: ${detail} ${JSON.stringify(snapshot)}`,
    );
  }
  const modelPromise = waitForConnectionModel(page);
  await row.click();
  await dialog.waitFor({ state: "hidden", timeout: 15_000 });
  const notice = element.locator('[data-testid="setup-connection-notice"]');
  await notice
    .filter({ hasText: "Narrator connection selected. Save or start the campaign to keep it." })
    .waitFor({ timeout: 15_000 });
  const model = await modelPromise;
  const connectionValue = element.locator('[data-testid="setup-connection-value"]');
  if (model) {
    await connectionValue.filter({ hasText: model }).waitFor({ state: "visible", timeout: 10_000 });
  }
  const connectionText = ((await connectionValue.textContent()) ?? "").trim();
  return { notice: (await notice.textContent())?.trim() ?? "", connectionText };
}

export async function selectSetupRecordsConnectionViaUi(page, connectionName) {
  const element = tavolaElement(page);
  await element.locator('[data-testid="setup-records-picker"]').click();
  const dialog = page.locator(".connection-picker-dialog").first();
  await dialog.waitFor({ state: "visible", timeout: 20_000 });
  const row = dialog.getByRole("button", { name: new RegExp(escapeRegExp(connectionName)) }).first();
  try {
    await row.waitFor({ state: "visible", timeout: 20_000 });
  } catch (error) {
    const snapshot = await dialog.evaluate((node) => ({
      text: (node.textContent ?? "").replace(/\s+/gu, " ").trim().slice(0, 1200),
      buttons: [...node.querySelectorAll("button")]
        .map((button) => ({
          label: button.getAttribute("aria-label"),
          text: (button.textContent ?? "").replace(/\s+/gu, " ").trim().slice(0, 120),
        }))
        .slice(0, 40),
    }));
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(
      `Setup Records Connection picker row ${connectionName} not found: ${detail} ${JSON.stringify(snapshot)}`,
    );
  }
  const modelPromise = waitForConnectionModel(page);
  await row.click();
  await dialog.waitFor({ state: "hidden", timeout: 15_000 });
  const notice = element.locator('[data-testid="setup-records-notice"]');
  await notice
    .filter({ hasText: "Records connection selected. Save or start the campaign to keep it." })
    .waitFor({ timeout: 15_000 });
  const model = await modelPromise;
  const recordsModel = element.locator('[data-testid="setup-records-selection-model"]');
  if (model) {
    await recordsModel.filter({ hasText: model }).waitFor({ state: "visible", timeout: 10_000 });
  }
  return {
    notice: ((await notice.textContent()) ?? "").trim(),
    modelText: ((await recordsModel.textContent()) ?? "").trim(),
  };
}

// Picks a connection for a Setup Planning or Speaker labels row through the
// host picker and returns the row's notice and model text once they resolve.
const SETUP_ROLE_PICKER_COPY = {
  planning: {
    picker: "setup-planning-picker",
    notice: "setup-planning-notice",
    noticeText: "Planning connection selected. Save or start the campaign to keep it.",
    model: "setup-planning-selection-model",
    label: "Planning",
  },
  speaker: {
    picker: "setup-speaker-picker",
    notice: "setup-speaker-notice",
    noticeText: "Speaker labels connection selected. Save or start the campaign to keep it.",
    model: "setup-speaker-selection-model",
    label: "Speaker labels",
  },
};

export async function selectSetupRoleConnectionViaUi(page, role, connectionName) {
  const copy = SETUP_ROLE_PICKER_COPY[role];
  if (!copy) throw new Error(`No Setup role picker helper for role: ${role}`);
  const element = tavolaElement(page);
  await element.locator(`[data-testid="${copy.picker}"]`).click();
  const dialog = page.locator(".connection-picker-dialog").first();
  await dialog.waitFor({ state: "visible", timeout: 20_000 });
  const row = dialog.getByRole("button", { name: new RegExp(escapeRegExp(connectionName)) }).first();
  await row.waitFor({ state: "visible", timeout: 20_000 }).catch(async (error) => {
    const text = await dialog.evaluate((node) => (node.textContent ?? "").slice(0, 1000));
    throw new Error(`${copy.label} picker row ${connectionName} not found: ${text}`, { cause: error });
  });
  const modelPromise = waitForConnectionModel(page);
  await row.click();
  await dialog.waitFor({ state: "hidden", timeout: 15_000 });
  const notice = element.locator(`[data-testid="${copy.notice}"]`);
  await notice.filter({ hasText: copy.noticeText }).waitFor({ timeout: 15_000 });
  const model = await modelPromise;
  const modelLine = element.locator(`[data-testid="${copy.model}"]`);
  if (model) {
    await modelLine.filter({ hasText: model }).waitFor({ state: "visible", timeout: 10_000 });
  }
  return {
    notice: ((await notice.textContent()) ?? "").trim(),
    modelText: ((await modelLine.textContent()) ?? "").trim(),
  };
}

// Picks an image connection on the Setup art row through the host picker and
// waits for the row to show the selection. The Engine switcher opens drilled
// into the current value's group, so the helper steps back to the full list
// and drills into the account when the row is not directly visible.
export async function selectSetupImageConnectionViaUi(page, connectionName, accountName) {
  const element = tavolaElement(page);
  await element.locator('[data-testid="setup-art-connection-picker"]').click();
  const dialog = page.locator(".connection-picker-dialog").first();
  await dialog.waitFor({ state: "visible", timeout: 20_000 });
  const dump = async (stage) => {
    const snapshot = await dialog.evaluate((node) => ({
      text: (node.textContent ?? "").replace(/\s+/gu, " ").trim().slice(0, 600),
      buttons: [...node.querySelectorAll("button")].map((button) => ({
        label: button.getAttribute("aria-label"),
        text: (button.textContent ?? "").replace(/\s+/gu, " ").trim().slice(0, 90),
        visible: Boolean(button.offsetWidth || button.offsetHeight || button.getClientRects().length),
      })),
    }));
    return `${stage} ${JSON.stringify(snapshot)}`;
  };
  const stages = [];
  const row = dialog.getByRole("button", { name: new RegExp(escapeRegExp(connectionName)) }).first();
  const rowVisible = async (timeoutMs) => {
    try {
      await row.waitFor({ state: "visible", timeout: timeoutMs });
      return true;
    } catch {
      return false;
    }
  };
  // Waits for the picker list to change after a navigation click: the target
  // row becomes visible, or the clicked control leaves the list. This is a
  // bounded row-state condition, not a fixed settle sleep.
  const waitForListChange = async (clicked, timeoutMs) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (await row.isVisible().catch(() => false)) return true;
      if (!(await clicked.isVisible().catch(() => false))) return true;
      await delay(100);
    }
    return false;
  };
  if (!(await rowVisible(6000))) {
    stages.push(await dump("initial"));
    const back = dialog.getByRole("button", { name: "All connections" }).first();
    if (await back.isVisible().catch(() => false)) {
      await back.click();
      await waitForListChange(back, 5000);
      stages.push(await dump("after-back"));
    }
    if (!(await rowVisible(4000))) {
      const account = accountName
        ? dialog.getByRole("button", { name: new RegExp(escapeRegExp(accountName)) }).first()
        : null;
      if (account && (await account.isVisible().catch(() => false))) {
        await account.click();
        await waitForListChange(account, 5000);
        stages.push(await dump("after-account"));
      }
      if (!(await rowVisible(4000))) {
        stages.push(await dump("final"));
        throw new Error(`Image picker row ${connectionName} not found. ${stages.join(" || ")}`);
      }
    }
  }
  await row.click();
  await dialog.waitFor({ state: "hidden", timeout: 15_000 });
  const value = element.locator('[data-testid="setup-art-connection-value"]');
  await value.filter({ hasText: "Image connection selected" }).waitFor({ state: "visible", timeout: 10_000 });
  return { valueText: ((await value.textContent()) ?? "").trim() };
}

// Opens the Tavola settings screen from the Campaigns screen and waits for the
// settings read to settle.
export async function openTavolaSettingsFromCampaigns(page) {
  const element = tavolaElement(page);
  await waitForList(page);
  await element.locator('[data-testid="open-tavola-settings"]').click();
  await element
    .locator('[data-testid="tavola-settings-screen"]')
    .waitFor({ state: "visible", timeout: 15_000 });
  await waitForTextClear(page, "Loading Tavola settings.");
}

// Picks a connection for one Tavola settings role row through the host picker
// and returns the row's value text once the model name resolves.
export async function selectTavolaSettingsConnectionViaUi(page, role, connectionName) {
  const element = tavolaElement(page);
  await element.locator(`[data-testid="tavola-settings-${role}-picker"]`).click();
  const dialog = page.locator(".connection-picker-dialog").first();
  await dialog.waitFor({ state: "visible", timeout: 20_000 });
  const row = dialog.getByRole("button", { name: new RegExp(escapeRegExp(connectionName)) }).first();
  try {
    await row.waitFor({ state: "visible", timeout: 20_000 });
  } catch (error) {
    const snapshot = await dialog.evaluate((node) => ({
      text: (node.textContent ?? "").replace(/\s+/gu, " ").trim().slice(0, 1200),
      buttons: [...node.querySelectorAll("button")]
        .map((button) => ({
          label: button.getAttribute("aria-label"),
          text: (button.textContent ?? "").replace(/\s+/gu, " ").trim().slice(0, 120),
        }))
        .slice(0, 40),
    }));
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(
      `Tavola settings ${role} picker row ${connectionName} not found: ${detail} ${JSON.stringify(snapshot)}`,
    );
  }
  const modelPromise = waitForConnectionModel(page);
  await row.click();
  await dialog.waitFor({ state: "hidden", timeout: 15_000 });
  const model = await modelPromise;
  const value = element.locator(`[data-testid="tavola-settings-${role}-value"]`);
  if (model) {
    await value.filter({ hasText: model }).waitFor({ state: "visible", timeout: 10_000 });
  }
  return { modelText: ((await value.textContent()) ?? "").trim() };
}

export async function selectSettingsConnectionViaUi(page, connectionName) {
  const element = tavolaElement(page);
  await element.locator('[data-testid="settings-connection-picker"]').click();
  const dialog = page.locator(".connection-picker-dialog").first();
  await dialog.waitFor({ state: "visible", timeout: 20_000 });
  const row = dialog.getByRole("button", { name: new RegExp(escapeRegExp(connectionName)) }).first();
  try {
    await row.waitFor({ state: "visible", timeout: 20_000 });
  } catch (error) {
    const snapshot = await dialog.evaluate((node) => ({
      text: (node.textContent ?? "").replace(/\s+/gu, " ").trim().slice(0, 1200),
      buttons: [...node.querySelectorAll("button")]
        .map((button) => ({
          label: button.getAttribute("aria-label"),
          text: (button.textContent ?? "").replace(/\s+/gu, " ").trim().slice(0, 120),
        }))
        .slice(0, 40),
    }));
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(
      `Settings Connection picker row ${connectionName} not found: ${detail} ${JSON.stringify(snapshot)}`,
    );
  }
  const modelPromise = waitForConnectionModel(page);
  await row.click();
  await dialog.waitFor({ state: "hidden", timeout: 15_000 });
  const notice = element.locator('[data-testid="settings-connection-notice"]');
  await notice
    .filter({ hasText: "Narrator connection selected. Select Save connection to keep it." })
    .waitFor({ timeout: 15_000 });
  const model = await modelPromise;
  const selectedConnection = element.locator('[data-testid="settings-selected-connection"]');
  if (model) {
    await selectedConnection.filter({ hasText: model }).waitFor({ state: "visible", timeout: 10_000 });
    await element
      .locator('[data-testid="settings-connection-value"]')
      .filter({ hasText: model })
      .waitFor({ state: "visible", timeout: 10_000 });
  }
  const selectedText = ((await selectedConnection.textContent()) ?? "").trim();
  return { notice: (await notice.textContent())?.trim() ?? "", selectedText };
}

export async function selectSettingsRecordsConnectionViaUi(page, connectionName) {
  const element = tavolaElement(page);
  await element.locator('[data-testid="settings-records-picker"]').click();
  const dialog = page.locator(".connection-picker-dialog").first();
  await dialog.waitFor({ state: "visible", timeout: 20_000 });
  const row = dialog.getByRole("button", { name: new RegExp(escapeRegExp(connectionName)) }).first();
  try {
    await row.waitFor({ state: "visible", timeout: 20_000 });
  } catch (error) {
    const snapshot = await dialog.evaluate((node) => ({
      text: (node.textContent ?? "").replace(/\s+/gu, " ").trim().slice(0, 1200),
      buttons: [...node.querySelectorAll("button")]
        .map((button) => ({
          label: button.getAttribute("aria-label"),
          text: (button.textContent ?? "").replace(/\s+/gu, " ").trim().slice(0, 120),
        }))
        .slice(0, 40),
    }));
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(
      `Records Connection picker row ${connectionName} not found: ${detail} ${JSON.stringify(snapshot)}`,
    );
  }
  const modelPromise = waitForConnectionModel(page);
  await row.click();
  await dialog.waitFor({ state: "hidden", timeout: 15_000 });
  const notice = element.locator('[data-testid="settings-records-notice"]');
  await notice
    .filter({ hasText: "Records connection selected. Select Save records connection to keep it." })
    .waitFor({ timeout: 15_000 });
  const model = await modelPromise;
  const selectedRecords = element.locator('[data-testid="settings-records-selected"]');
  const recordsModel = element.locator('[data-testid="settings-records-model"]').last();
  if (model) {
    await selectedRecords.filter({ hasText: model }).waitFor({ state: "visible", timeout: 10_000 });
    await recordsModel.filter({ hasText: model }).waitFor({ state: "visible", timeout: 10_000 });
  }
  return {
    notice: ((await notice.textContent()) ?? "").trim(),
    selectedText: ((await selectedRecords.textContent()) ?? "").trim(),
    modelText: ((await recordsModel.textContent()) ?? "").trim(),
  };
}

export async function selectSettingsSpeakerConnectionViaUi(page, connectionName) {
  const element = tavolaElement(page);
  await element.locator('[data-testid="settings-speaker-picker"]').click();
  const dialog = page.locator(".connection-picker-dialog").first();
  await dialog.waitFor({ state: "visible", timeout: 20_000 });
  const row = dialog.getByRole("button", { name: new RegExp(escapeRegExp(connectionName)) }).first();
  try {
    await row.waitFor({ state: "visible", timeout: 20_000 });
  } catch (error) {
    const snapshot = await dialog.evaluate((node) => ({
      text: (node.textContent ?? "").replace(/\s+/gu, " ").trim().slice(0, 1200),
      buttons: [...node.querySelectorAll("button")]
        .map((button) => ({
          label: button.getAttribute("aria-label"),
          text: (button.textContent ?? "").replace(/\s+/gu, " ").trim().slice(0, 120),
        }))
        .slice(0, 40),
    }));
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(
      `Speaker labels Connection picker row ${connectionName} not found: ${detail} ${JSON.stringify(snapshot)}`,
    );
  }
  const modelPromise = waitForConnectionModel(page);
  await row.click();
  await dialog.waitFor({ state: "hidden", timeout: 15_000 });
  const notice = element.locator('[data-testid="settings-speaker-notice"]');
  await notice
    .filter({ hasText: "Speaker labels connection selected. Select Save speaker connection to keep it." })
    .waitFor({ timeout: 15_000 });
  const model = await modelPromise;
  const selectedSpeaker = element.locator('[data-testid="settings-speaker-selected"]');
  if (model) {
    await selectedSpeaker.filter({ hasText: model }).waitFor({ state: "visible", timeout: 10_000 });
  }
  return {
    notice: ((await notice.textContent()) ?? "").trim(),
    selectedText: ((await selectedSpeaker.textContent()) ?? "").trim(),
  };
}

export async function clickIdeaButton(page, index) {
  const element = tavolaElement(page);
  const button = element.locator(`[data-testid="idea-${index}"]`);
  await button.waitFor({ state: "visible", timeout: 15_000 });
  const kind = (await button.getAttribute("data-choice-kind")) ?? "";
  await button.click();
  return kind;
}

// Manual start with an empty Story pitch: save the draft, run Pitch, then
// approve and start the opening with the exact reviewed pitch.
export async function startCampaignViaUi(page) {
  const element = tavolaElement(page);
  const createPromise = page.waitForResponse(
    (candidate) =>
      new URL(candidate.url()).pathname === "/api/tavola/campaigns" &&
      candidate.request().method() === "POST",
    { timeout: 30_000 },
  );
  const pitchJobPromise = page.waitForResponse(
    (candidate) =>
      new URL(candidate.url()).pathname === "/api/tavola/setup-jobs/pitch" &&
      candidate.request().method() === "POST",
    { timeout: 30_000 },
  );
  await element.locator('[data-testid="setup-start"]').click();
  const createResponse = await createPromise;
  const createBody = await createResponse.json();
  const pitchJobResponse = await pitchJobPromise;
  const pitchJobBody = await pitchJobResponse.json();
  if (createResponse.status() !== 201) {
    throw new Error(
      `UI campaign create during start returned HTTP ${createResponse.status()}: ${JSON.stringify(createBody)}`,
    );
  }
  if (pitchJobResponse.status() !== 202) {
    throw new Error(
      `UI pitch start returned HTTP ${pitchJobResponse.status()}: ${JSON.stringify(pitchJobBody)}`,
    );
  }
  await waitForPitchReview(page);
  const rendered = await readPitchRendered(page);
  const patchPromise = page.waitForResponse(
    (candidate) => {
      const pathname = new URL(candidate.url()).pathname;
      return candidate.request().method() === "PATCH" && /^\/api\/tavola\/campaigns\/[^/]+$/u.test(pathname);
    },
    { timeout: 30_000 },
  );
  const openingPromise = page.waitForResponse(
    (candidate) => {
      const pathname = new URL(candidate.url()).pathname;
      return (
        candidate.request().method() === "POST" &&
        /^\/api\/tavola\/campaigns\/[^/]+\/opening$/u.test(pathname)
      );
    },
    { timeout: 30_000 },
  );
  await element.locator('[data-testid="pitch-approve-start"]').click();
  const patchResponse = await patchPromise;
  const patchBody = await patchResponse.json();
  const patchRequest = patchResponse.request().postDataJSON();
  const openingResponse = await openingPromise;
  const openingBody = await openingResponse.json();
  if (patchResponse.status() !== 200) {
    throw new Error(
      `UI pitch approval PATCH returned HTTP ${patchResponse.status()}: ${JSON.stringify(patchBody)}`,
    );
  }
  if (openingResponse.status() !== 202) {
    throw new Error(
      `UI opening start returned HTTP ${openingResponse.status()}: ${JSON.stringify(openingBody)}`,
    );
  }
  await waitForPlay(page);
  return {
    createStatus: createResponse.status(),
    createBody,
    pitchJobStatus: pitchJobResponse.status(),
    pitchJobBody,
    renderedPitch: rendered,
    approval: { status: patchResponse.status(), body: patchBody, request: patchRequest },
    openingStatus: openingResponse.status(),
    openingBody,
  };
}

// Manual start with a typed Story pitch: save the draft and open without Pitch.
export async function startTypedCampaignViaUi(page) {
  const element = tavolaElement(page);
  const createPromise = page.waitForResponse(
    (candidate) =>
      new URL(candidate.url()).pathname === "/api/tavola/campaigns" &&
      candidate.request().method() === "POST",
    { timeout: 30_000 },
  );
  const openingPromise = page.waitForResponse(
    (candidate) => {
      const pathname = new URL(candidate.url()).pathname;
      return (
        candidate.request().method() === "POST" &&
        /^\/api\/tavola\/campaigns\/[^/]+\/opening$/u.test(pathname)
      );
    },
    { timeout: 30_000 },
  );
  await element.locator('[data-testid="setup-start"]').click();
  const createResponse = await createPromise;
  const createBody = await createResponse.json();
  const createRequest = createResponse.request().postDataJSON();
  const openingResponse = await openingPromise;
  const openingBody = await openingResponse.json();
  if (createResponse.status() !== 201) {
    throw new Error(
      `UI campaign create during typed start returned HTTP ${createResponse.status()}: ${JSON.stringify(createBody)}`,
    );
  }
  if (openingResponse.status() !== 202) {
    throw new Error(
      `UI opening start returned HTTP ${openingResponse.status()}: ${JSON.stringify(openingBody)}`,
    );
  }
  await waitForPlay(page);
  return {
    createStatus: createResponse.status(),
    createBody,
    createRequest,
    openingStatus: openingResponse.status(),
    openingBody,
  };
}

export async function composerState(page) {
  const element = tavolaElement(page);
  return {
    sayChecked: await element.locator('[data-testid="composer-kind-say"]').isChecked(),
    doChecked: await element.locator('[data-testid="composer-kind-do"]').isChecked(),
    text: await element.locator('[data-testid="composer-text"]').inputValue(),
    sendDisabled: await element.locator('[data-testid="composer-send"]').isDisabled(),
  };
}

export async function sendActViaUi(page, action) {
  const __restoreWait1215 = setWaitLabel("sending act: " + (action?.kind ?? "?"));
  try {
    const element = tavolaElement(page);
    // A live page resting on a chapter-end card shows a local "Turn the page" control
    // instead of the composer until the player turns the page. Turning it is local only.
    // Keyboard activation: focus + Enter, matching a keyboard-only play loop.
    const turnPage = element.locator('[data-testid="turn-page-button"]');
    if ((await turnPage.count()) > 0 && (await turnPage.isVisible().catch(() => false))) {
      await turnPage.focus();
      await page.keyboard.press("Enter");
    }
    const composerText = element.locator('[data-testid="composer-text"]');
    await composerText.waitFor({ state: "visible", timeout: 15_000 });
    // An active commit locks the composer until any ordinary Say/Do clear is done.
    // Unsubmitted drafts may intentionally remain after reload or Roll/Back off.
    // Wait for enabled, then replace the draft only for this explicit test action.
    const enabledDeadline = Date.now() + 15_000;
    while (await composerText.isDisabled()) {
      if (Date.now() >= enabledDeadline) {
        throw new Error("The composer did not become enabled before composing the next act.");
      }
      await delay(100);
    }
    // Keyboard activation: focus the Say/Do radio and press Space to select it.
    const kindRadio = element.locator(`[data-testid="composer-kind-${action.kind}"]`);
    await kindRadio.waitFor({ state: "visible", timeout: 15_000 });
    await kindRadio.focus();
    await page.keyboard.press("Space");
    await element.locator('[data-testid="composer-text"]').fill(action.text);
    const send = element.locator('[data-testid="composer-send"]');
    await send.waitFor({ state: "visible", timeout: 15_000 });
    const sendEnabledDeadline = Date.now() + 15_000;
    while (await send.isDisabled()) {
      if (Date.now() >= sendEnabledDeadline) {
        throw new Error("The Send control did not become enabled before submitting the act.");
      }
      await delay(100);
    }
    const responsePromise = page.waitForResponse(
      (candidate) => {
        const pathname = new URL(candidate.url()).pathname;
        return (
          candidate.request().method() === "POST" &&
          /^\/api\/tavola\/campaigns\/[^/]+\/turns$/u.test(pathname)
        );
      },
      { timeout: 30_000 },
    );
    let failedRequest = null;
    const onRequestFailed = (request) => {
      const pathname = new URL(request.url()).pathname;
      if (request.method() === "POST" && /^\/api\/tavola\/campaigns\/[^/]+\/turns$/u.test(pathname)) {
        failedRequest = { url: request.url(), failure: request.failure() };
      }
    };
    page.on("requestfailed", onRequestFailed);
    try {
      let response;
      try {
        // Attach both waits at once. If the keypress is still pending when the
        // response wait fails, neither rejection escapes before diagnostics run.
        // Keyboard activation: focus + Enter on the Send control.
        await send.focus();
        [response] = await Promise.all([responsePromise, page.keyboard.press("Enter")]);
      } catch (error) {
        const state = await composerState(page).catch(() => null);
        const reader = await element
          .evaluate((host) => {
            const root = host.shadowRoot;
            return {
              readerReady: root?.querySelector(".play-ui .dock")?.getAttribute("data-reader-ready") ?? null,
              status: root?.querySelector('.play-ui [role="status"]')?.textContent ?? null,
              turnPageVisible: Boolean(
                root?.querySelector('[data-testid="turn-page-button"]')?.getClientRects().length,
              ),
            };
          })
          .catch(() => null);
        throw new Error(
          `Act response wait failed: ${JSON.stringify({ action, state, reader, failedRequest })}`,
          { cause: error },
        );
      }
      const body = await response.json();
      const requestBody = response.request().postDataJSON();
      if (response.status() !== 202) {
        throw new Error(`UI act start returned HTTP ${response.status()}: ${JSON.stringify(body)}`);
      }
      return { status: response.status(), body, requestBody };
    } finally {
      page.off("requestfailed", onRequestFailed);
      responsePromise.catch(() => undefined);
    }
  } finally {
    __restoreWait1215();
  }
}

// Reads the current turn action and Say lines in one shadow-root snapshot.
// Locator reads auto-wait for an attached element, so a fast commit that
// replaces a Say line with a Do line between two locator calls can stall for
// the Playwright timeout. A single evaluate never waits on a transient node.
async function readPlayActionLines(page) {
  return page.evaluate(() => {
    const host = document.querySelector("marinara-capability-tavola");
    const root = host?.shadowRoot;
    if (!root) return { lines: [], screen: null };
    const read = (testId) => {
      const node = root.querySelector(`[data-testid="${testId}"]`);
      return node ? (node.textContent ?? "").trim() : null;
    };
    const screen = root.querySelector('[data-testid="play-screen"]')
      ? "play"
      : root.querySelector('[data-testid="campaigns-screen"]')
        ? "campaigns"
        : root.querySelector('[data-testid="setup-screen"]')
          ? "setup"
          : null;
    return {
      lines: [read("turn-action"), read("turn-say")].filter((line) => line !== null),
      screen,
    };
  });
}

export async function waitForPlayAction(page, expected, timeoutMs = 30_000) {
  const __restoreWait1336 = setWaitLabel("waiting for play action: " + String(expected).slice(0, 60));
  try {
    const deadline = Date.now() + timeoutMs;
    let last = null;
    let screen = null;
    while (Date.now() < deadline) {
      const snapshot = await readPlayActionLines(page);
      screen = snapshot.screen;
      for (const line of snapshot.lines) {
        last = line;
        if (line.includes(expected)) return line;
      }
      await delay(200);
    }
    throw new Error(
      `Play action did not show ${JSON.stringify(expected)}; last ${JSON.stringify(last)}; screen ${screen ?? "unknown"}`,
    );
  } finally {
    __restoreWait1336();
  }
}

// Root testid each subview renders after its Menu destination click. The play
// view lives in the play-turn stack, history and settings render their own
// screen roots, and the records sections render through the shared campaign
// view with campaign-<section> roots.
const TAB_ROOT_TEST_IDS = {
  play: "play-turn",
  history: "history-screen",
  settings: "settings-screen",
  "tavola-settings": "tavola-settings-screen",
};

const RECORDS_SECTIONS = ["people", "quests", "world", "facts"];

// Opens a campaign destination through the masthead Menu. Records sections go
// through Menu > Records > the inner section switch. "play" returns to the
// story through Back to the story when a subview is open.
export async function openCampaignTab(page, tab) {
  const element = tavolaElement(page);
  const rootTestId = TAB_ROOT_TEST_IDS[tab] ?? `campaign-${tab}`;

  if (tab === "play") {
    // Already on the story: nothing to do. In a subview: Back to the story.
    const back = element.locator('[data-testid="subview-back"]');
    if ((await back.count()) > 0 && (await back.isVisible().catch(() => false))) {
      await back.click();
    }
    await element.locator(`[data-testid="${rootTestId}"]`).waitFor({ state: "visible", timeout: 15_000 });
    return;
  }

  // If a subview is already open, go back to the story first so the masthead
  // Menu button is reachable.
  const back = element.locator('[data-testid="subview-back"]');
  if ((await back.count()) > 0 && (await back.isVisible().catch(() => false))) {
    await back.click();
    await element.locator('[data-testid="play-turn"]').waitFor({ state: "visible", timeout: 15_000 });
  }

  // Open the Menu drawer.
  const menuButton = element.locator('[data-testid="menu-button"]');
  await menuButton.waitFor({ state: "visible", timeout: 15_000 });
  await menuButton.click();
  const menuPanel = element.locator('[data-testid="menu-panel"]');
  await menuPanel.waitFor({ state: "visible", timeout: 15_000 });

  if (RECORDS_SECTIONS.includes(tab)) {
    await element.locator('[data-testid="menu-records"]').click();
    // The Records subview opens with its inner section switch.
    await element.locator('[data-testid="records-switch"]').waitFor({ state: "visible", timeout: 15_000 });
    await element.locator(`[data-testid="records-${tab}"]`).click();
  } else if (tab === "history") {
    await element.locator('[data-testid="menu-history"]').click();
  } else if (tab === "settings") {
    await element.locator('[data-testid="menu-settings"]').click();
  } else if (tab === "tavola-settings") {
    await element.locator('[data-testid="menu-tavola-settings"]').click();
  } else {
    throw new Error(`Unknown campaign tab: ${tab}`);
  }

  await element.locator(`[data-testid="${rootTestId}"]`).waitFor({ state: "visible", timeout: 15_000 });
}

export async function reloadTavola(page) {
  const __restoreWait1418 = setWaitLabel("reloading Tavola");
  try {
    await page.reload({ waitUntil: "domcontentloaded", timeout: 60_000 });
    return ensureTavolaOpen(page);
  } finally {
    __restoreWait1418();
  }
}

export async function dismissToasts(page) {
  const __restoreWait1424 = setWaitLabel("dismissing host toasts");
  try {
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const toast = page.locator("[data-sonner-toast]:visible").first();
      if ((await toast.count()) === 0) return;
      const close = toast
        .locator('[data-close-button], button[aria-label^="Close"], button[aria-label^="Dismiss"]')
        .first();
      if ((await close.count()) > 0 && (await close.isVisible().catch(() => false))) {
        // A toast can animate out or auto-dismiss while the close click is
        // being attempted (the button detaches mid-click and the locator then
        // waits for a toast that never reappears). A toast that is gone is not
        // a blocker; only a toast that stays visible after the bounded click
        // attempt fails here, preserving the fail-at-dismissal semantics.
        await close.click({ timeout: 5_000 }).catch(async (error) => {
          if ((await page.locator("[data-sonner-toast]:visible").count()) > 0) throw error;
        });
      } else {
        throw new Error("A host toast covers the Tavola view with no visible close control.");
      }
      // Confirm the toast detached before checking for another. A toast that
      // stays after its close click fails here, not at a later intercepted click.
      await waitForDetachedOrFail(toast, 5_000, `host toast dismissal ${attempt + 1}`);
    }
    if ((await page.locator("[data-sonner-toast]:visible").count()) > 0) {
      throw new Error("A host toast still covers the Tavola view.");
    }
  } finally {
    __restoreWait1424();
  }
}

export async function closeMobileSidebar(page) {
  const __restoreWait1446 = setWaitLabel("closing mobile sidebar");
  try {
    for (const label of ["Close chats", "Close panel"]) {
      const button = page.locator(`button[aria-label="${label}"]:visible`).first();
      if ((await button.count()) > 0) {
        await button.click();
        const panels = page.locator(
          '[data-component="ChatSidebarPanel"]:visible, [data-component="RightPanelMobile"]:visible',
        );
        await waitForDetachedOrFail(panels.first(), 5_000, `mobile sidebar close (${label})`);
      }
    }
    const panels = page.locator(
      '[data-component="ChatSidebarPanel"]:visible, [data-component="RightPanelMobile"]:visible',
    );
    if ((await panels.count()) > 0) {
      throw new Error("A mobile Chats or panel sidebar still covers the Tavola view.");
    }
  } finally {
    __restoreWait1446();
  }
}

export async function scrollTavolaElement(page, selector, block = "center") {
  const host = tavolaElement(page);
  await host.waitFor({ state: "attached", timeout: 15_000 });
  const result = await host.evaluate(
    (node, options) => {
      const root = node.shadowRoot;
      const target = root?.querySelector(options.selector);
      if (!target) return { ok: false, reason: `target not found: ${options.selector}` };
      target.scrollIntoView({ block: options.block, inline: "nearest", behavior: "instant" });
      return { ok: true };
    },
    { selector, block },
  );
  if (!result.ok) throw new Error(result.reason);
  // Wait for the scroll to settle: the target's bounding rect must be stable
  // across two consecutive animation frames. This replaces a fixed 250ms
  // settle delay with an event-driven condition.
  await page.evaluate(
    (sel) =>
      new Promise((resolve, reject) => {
        const host = document.querySelector("marinara-capability-tavola");
        const root = host?.shadowRoot;
        const target = root?.querySelector(sel);
        if (!target) {
          reject(new Error(`scroll settle target missing: ${sel}`));
          return;
        }
        let lastRect = target.getBoundingClientRect();
        let stableFrames = 0;
        const timer = setTimeout(() => reject(new Error(`scroll settle timed out for: ${sel}`)), 5000);
        const check = () => {
          const rect = target.getBoundingClientRect();
          if (Math.abs(rect.top - lastRect.top) < 0.5 && Math.abs(rect.left - lastRect.left) < 0.5) {
            stableFrames += 1;
            if (stableFrames >= 2) {
              clearTimeout(timer);
              resolve();
              return;
            }
          } else {
            stableFrames = 0;
          }
          lastRect = rect;
          requestAnimationFrame(check);
        };
        requestAnimationFrame(check);
      }),
    selector,
  );
}

export async function assertTavolaScreenshotState(page, selector, options = {}) {
  const mustBeVisible = options.mustBeVisible ?? [];
  const check = await page.evaluate(
    ({ selector, mustBeVisible }) => {
      const host = document.querySelector("marinara-capability-tavola");
      if (!host) return { ok: false, reason: "Tavola host is missing" };
      const root = host.shadowRoot;
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const hostStyle = getComputedStyle(host);
      const hostRect = host.getBoundingClientRect();
      const hostVisible =
        hostStyle.display !== "none" &&
        hostStyle.visibility !== "hidden" &&
        hostStyle.opacity !== "0" &&
        hostRect.width > 0 &&
        hostRect.height > 0 &&
        hostRect.right > 0 &&
        hostRect.bottom > 0 &&
        hostRect.left < vw &&
        hostRect.top < vh;
      if (!hostVisible) {
        return { ok: false, reason: "Tavola host is not visible in the viewport" };
      }
      const target = root?.querySelector(selector);
      if (!target) return { ok: false, reason: `target missing: ${selector}` };
      const targetRect = target.getBoundingClientRect();
      const targetVisible =
        targetRect.width > 0 &&
        targetRect.height > 0 &&
        targetRect.right > 0 &&
        targetRect.bottom > 0 &&
        targetRect.left < vw &&
        targetRect.top < vh;
      if (!targetVisible) return { ok: false, reason: `target not visible in viewport: ${selector}` };
      const cx = targetRect.left + targetRect.width / 2;
      const cy = targetRect.top + targetRect.height / 2;
      if (cx < 0 || cx >= vw || cy < 0 || cy >= vh) {
        return { ok: false, reason: `target center is outside the viewport: ${selector}` };
      }
      const hit = document.elementFromPoint(cx, cy);
      const hitInTavola =
        hit === host ||
        (hit instanceof Node && host.contains(hit)) ||
        (hit instanceof Node && hit.getRootNode && hit.getRootNode() === root);
      if (!hitInTavola) {
        return {
          ok: false,
          reason: `point at target center is covered by ${hit ? hit.tagName.toLowerCase() : "nothing"}`,
        };
      }
      let shadowHit = null;
      if (typeof root?.elementFromPoint === "function") {
        const inner = root.elementFromPoint(cx, cy);
        shadowHit = inner ? inner.tagName.toLowerCase() : null;
        if (!inner) {
          return { ok: false, reason: "shadow hit at target center is nothing" };
        }
      }
      for (const extraSelector of mustBeVisible) {
        const extra = root?.querySelector(extraSelector);
        if (!extra) return { ok: false, reason: `required element missing: ${extraSelector}` };
        const rect = extra.getBoundingClientRect();
        const visible =
          rect.width > 0 &&
          rect.height > 0 &&
          rect.right > 0 &&
          rect.bottom > 0 &&
          rect.left < vw &&
          rect.top < vh;
        if (!visible) return { ok: false, reason: `required element not visible: ${extraSelector}` };
      }
      const round = (rect) => ({
        x: Math.round(rect.left),
        y: Math.round(rect.top),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
      });
      return {
        ok: true,
        viewport: { width: vw, height: vh },
        hostRect: round(hostRect),
        targetRect: round(targetRect),
        hit: hit ? hit.tagName.toLowerCase() : null,
        shadowHit,
      };
    },
    { selector, mustBeVisible },
  );
  if (!check.ok) {
    throw new Error(`Screenshot state check failed for ${selector}: ${check.reason}`);
  }
  return check;
}

export async function captureTavolaScreenshot(page, filePath, selector, options = {}) {
  const block = options.block ?? "center";
  const mustBeVisible = options.mustBeVisible ?? [];
  await dismissToasts(page);
  await scrollTavolaElement(page, selector, block);
  const check = await assertTavolaScreenshotState(page, selector, { mustBeVisible });
  // Wait for two stable animation frames before capturing, so mid-animation
  // frames (drawer slides, fades) never produce a misleading screenshot. This
  // replaces a fixed 200ms settle delay with an event-driven condition.
  await page.evaluate(
    () =>
      new Promise((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(resolve));
      }),
  );
  await page.screenshot({ path: filePath, fullPage: false });
  return check;
}

// Waits until a drawer's opening animation has finished, so overflow
// measurements see the drawer at its resting position instead of mid-animation.
// The condition is the actual settled state — identity transform, fully opaque,
// and geometry stable across consecutive animation frames — never a fixed
// sleep.
export async function waitForDrawerSettled(page, testId) {
  await page.waitForFunction(
    (id) => {
      const root = document.querySelector("marinara-capability-tavola")?.shadowRoot;
      const element = root?.querySelector(`[data-testid="${id}"]`);
      if (!element) return false;
      const style = getComputedStyle(element);
      const transform = style.transform;
      const transformSettled = transform === "none" || transform === "matrix(1, 0, 0, 1, 0, 0)";
      return transformSettled && style.opacity === "1";
    },
    testId,
    { timeout: 5_000 },
  );
  // Confirm the resting geometry is stable across consecutive animation
  // frames, bounded so a perpetually moving drawer fails instead of hanging.
  await page.evaluate(
    (id) =>
      new Promise((resolve, reject) => {
        const root = document.querySelector("marinara-capability-tavola")?.shadowRoot;
        const element = root?.querySelector(`[data-testid="${id}"]`);
        if (!element) {
          reject(new Error(`drawer ${id} missing for the settle check`));
          return;
        }
        let previous = element.getBoundingClientRect();
        let stableFrames = 0;
        let frames = 0;
        const check = () => {
          frames += 1;
          const rect = element.getBoundingClientRect();
          const stable =
            Math.abs(rect.top - previous.top) < 0.5 &&
            Math.abs(rect.left - previous.left) < 0.5 &&
            Math.abs(rect.width - previous.width) < 0.5 &&
            Math.abs(rect.height - previous.height) < 0.5;
          stableFrames = stable ? stableFrames + 1 : 0;
          previous = rect;
          if (stableFrames >= 2) {
            resolve();
            return;
          }
          if (frames >= 60) {
            reject(new Error(`drawer ${id} geometry still moving after its transform settled`));
            return;
          }
          requestAnimationFrame(check);
        };
        requestAnimationFrame(check);
      }),
    testId,
  );
}

// Checks the document and every element inside the Tavola shadow root for
// horizontal overflow at the current viewport width.
export async function measureTavolaOverflow(page) {
  return page.evaluate(() => {
    const host = document.querySelector("marinara-capability-tavola");
    const root = host?.shadowRoot;
    const viewportWidth = window.innerWidth;
    const documentScrollWidth = document.documentElement.scrollWidth;
    const hostClientWidth = host?.clientWidth ?? 0;
    const hostScrollWidth = host?.scrollWidth ?? 0;
    const offenders = [];
    for (const node of root?.querySelectorAll(".tavola, .tavola *") ?? []) {
      const element = node;
      const rect = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      // SVG text and shapes report paint metrics in clientWidth/scrollWidth,
      // not HTML box overflow; their viewport rect is still checked below.
      const isHtmlBox = element.namespaceURI === "http://www.w3.org/1999/xhtml";
      const scrolls =
        isHtmlBox &&
        element.clientWidth > 0 &&
        element.scrollWidth > element.clientWidth + 1 &&
        style.overflowX !== "hidden" &&
        style.overflowX !== "clip";
      if (rect.right > viewportWidth + 1 || scrolls) {
        offenders.push({
          tag: element.tagName.toLowerCase(),
          testId: element.getAttribute("data-testid"),
          className: (element.getAttribute("class") ?? "").slice(0, 80),
          text: (element.textContent ?? "").replace(/\s+/gu, " ").slice(0, 60),
          left: Math.round(rect.left),
          right: Math.round(rect.right),
          scrollWidth: element.scrollWidth,
          clientWidth: element.clientWidth,
        });
        if (offenders.length >= 8) break;
      }
    }
    const ok =
      documentScrollWidth <= viewportWidth + 1 &&
      hostScrollWidth <= hostClientWidth + 1 &&
      offenders.length === 0;
    return { ok, viewportWidth, documentScrollWidth, hostClientWidth, hostScrollWidth, offenders };
  });
}

// Launches a separate Chromium persistent context for the 200% text check.
// The profile sets the browser default font size to 32 pixels.
// It does not use deviceScaleFactor, CSS transform, or page zoom.
export async function launchTextZoomContext({ profileDir, preferredChannel, viewport }) {
  // Remove old profile data so each run starts fresh.
  await rm(profileDir, { recursive: true, force: true });
  await mkdir(path.join(profileDir, "Default"), { recursive: true });
  const preferences = {
    webkit: {
      webprefs: {
        default_font_size: 32,
        default_fixed_font_size: 26,
      },
    },
  };
  await writeFile(path.join(profileDir, "Default", "Preferences"), JSON.stringify(preferences), "utf8");
  const options = { headless: true, viewport };
  if (preferredChannel && existsSync(preferredChannel)) {
    options.executablePath = preferredChannel;
  } else if (preferredChannel) {
    options.channel = preferredChannel;
  } else {
    options.channel = "chrome";
  }
  return chromium.launchPersistentContext(profileDir, options);
}
