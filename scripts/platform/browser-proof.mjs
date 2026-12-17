import { existsSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { chromium } from "playwright-core";
import { delay, escapeRegExp } from "./support.mjs";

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

export async function ensureTavolaOpen(page) {
  await page.waitForLoadState("domcontentloaded");
  const tab = page.locator('button[data-home-package-id="tavola"]').first();
  await tab.waitFor({ state: "attached", timeout: 60_000 });
  const element = tavolaElement(page);
  if ((await element.count()) === 0) {
    await tab.click();
  }
  await element.waitFor({ state: "attached", timeout: 30_000 });
  await element.getByRole("heading", { name: "Tavola", level: 1 }).waitFor({ timeout: 30_000 });
  return element;
}

export async function dismissOnboarding(page) {
  const dialog = page.locator('[data-component="OnboardingTutorial.Card"]');
  const skip = page.getByRole("button", { name: "Skip Tutorial", exact: true });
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
      await dialog.waitFor({ state: "detached", timeout: 6000 }).catch(() => undefined);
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
  if ((await dialog.count()) > 0) {
    await page.keyboard.press("Escape").catch(() => undefined);
    await dialog.waitFor({ state: "detached", timeout: 5000 }).catch(() => undefined);
  }
  return false;
}

export async function openHomeAndTavola(page, baseUrl) {
  await page.goto(`${baseUrl}/`, { waitUntil: "domcontentloaded", timeout: 60_000 });
  const tab = page.locator('button[data-home-package-id="tavola"]').first();
  await tab.waitFor({ state: "attached", timeout: 60_000 });
  await dismissOnboarding(page);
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
};

const LABEL_FIELDS = {
  "Campaign title": "title",
  Premise: "premise",
  Tone: "tone",
  "Writing directions (optional)": "writingDirections",
  "Character name": "playerName",
  "Character description": "playerDescription",
  "Content ratings / boundaries": "contentBoundaries",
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
  const element = tavolaElement(page);
  await element.locator('[data-testid="campaigns-screen"]').waitFor({ state: "visible", timeout: 30_000 });
  await waitForTextClear(page, "Loading campaigns.");
}

export async function waitForSetup(page) {
  const element = tavolaElement(page);
  await element.locator('[data-testid="setup-screen"]').waitFor({ state: "visible", timeout: 30_000 });
  await waitForTextClear(page, "Loading campaign.");
}

export async function waitForPlay(page) {
  const element = tavolaElement(page);
  await element.locator('[data-testid="play-screen"]').waitFor({ state: "visible", timeout: 30_000 });
  await waitForTextClear(page, "Loading campaign.");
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
  const element = tavolaElement(page);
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
  const back = element.getByRole("button", { name: "Back to Campaigns", exact: true }).first();
  await back.waitFor({ state: "visible", timeout: 20_000 });
  await back.click();
  await waitForList(page);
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

export async function openCampaignViaUi(page, title) {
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

export async function startCampaignViaUi(page) {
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
  const openingResponse = await openingPromise;
  const openingBody = await openingResponse.json();
  if (createResponse.status() !== 201) {
    throw new Error(
      `UI campaign create during start returned HTTP ${createResponse.status()}: ${JSON.stringify(createBody)}`,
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

export async function clickChoiceButton(page, index) {
  const element = tavolaElement(page);
  const button = element.locator(`[data-testid="choice-${index}"]`);
  await button.waitFor({ state: "visible", timeout: 15_000 });
  await button.click();
  return ((await button.textContent()) ?? "").trim();
}

export async function sendActViaUi(page, action) {
  const element = tavolaElement(page);
  await element.locator(`[data-testid="composer-kind-${action.kind}"]`).check();
  await element.locator('[data-testid="composer-text"]').fill(action.text);
  const send = element.locator('[data-testid="composer-send"]');
  await send.waitFor({ state: "visible", timeout: 15_000 });
  const responsePromise = page.waitForResponse(
    (candidate) => {
      const pathname = new URL(candidate.url()).pathname;
      return (
        candidate.request().method() === "POST" && /^\/api\/tavola\/campaigns\/[^/]+\/turns$/u.test(pathname)
      );
    },
    { timeout: 30_000 },
  );
  await send.click();
  const response = await responsePromise;
  const body = await response.json();
  const requestBody = response.request().postDataJSON();
  if (response.status() !== 202) {
    throw new Error(`UI act start returned HTTP ${response.status()}: ${JSON.stringify(body)}`);
  }
  return { status: response.status(), body, requestBody };
}

export async function waitForPlayAction(page, expected, timeoutMs = 30_000) {
  const element = tavolaElement(page);
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (Date.now() < deadline) {
    const action = element.locator('[data-testid="turn-action"]');
    if ((await action.count()) > 0) {
      last = ((await action.first().textContent()) ?? "").trim();
      if (last.includes(expected)) return last;
    }
    await delay(200);
  }
  throw new Error(`Play action did not show ${JSON.stringify(expected)}; last ${JSON.stringify(last)}`);
}

export async function openCampaignTab(page, tab) {
  const element = tavolaElement(page);
  const button = element.locator(`[data-testid="tab-${tab}"]`);
  await button.waitFor({ state: "visible", timeout: 15_000 });
  await button.click();
  await element.locator(`[data-testid="campaign-${tab}"]`).waitFor({ state: "visible", timeout: 15_000 });
}

export async function reloadTavola(page) {
  await page.reload({ waitUntil: "domcontentloaded", timeout: 60_000 });
  return ensureTavolaOpen(page);
}

export async function dismissToasts(page) {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const toast = page.locator("[data-sonner-toast]:visible").first();
    if ((await toast.count()) === 0) return;
    const close = toast
      .locator('[data-close-button], button[aria-label^="Close"], button[aria-label^="Dismiss"]')
      .first();
    if ((await close.count()) > 0) {
      await close.click().catch(() => undefined);
    } else {
      await page.keyboard.press("Escape").catch(() => undefined);
    }
    await delay(300);
  }
  if ((await page.locator("[data-sonner-toast]:visible").count()) > 0) {
    throw new Error("A host toast still covers the Tavola view.");
  }
}

export async function closeMobileSidebar(page) {
  for (const label of ["Close chats", "Close panel"]) {
    const button = page.locator(`button[aria-label="${label}"]:visible`).first();
    if ((await button.count()) > 0) {
      await button.click().catch(() => undefined);
      await delay(500);
    }
  }
  const panels = page.locator(
    '[data-component="ChatSidebarPanel"]:visible, [data-component="RightPanelMobile"]:visible',
  );
  if ((await panels.count()) > 0) {
    await page.keyboard.press("Escape").catch(() => undefined);
    await delay(400);
  }
  if ((await panels.count()) > 0) {
    throw new Error("A mobile Chats or panel sidebar still covers the Tavola view.");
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
  await delay(250);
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
  await delay(200);
  await page.screenshot({ path: filePath, fullPage: false });
  return check;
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
      const scrolls =
        element.clientWidth > 0 &&
        element.scrollWidth > element.clientWidth + 1 &&
        style.overflowX !== "hidden" &&
        style.overflowX !== "clip";
      if (rect.right > viewportWidth + 1 || scrolls) {
        offenders.push({
          tag: element.tagName.toLowerCase(),
          testId: element.getAttribute("data-testid"),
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

const TAVOLA_INTERACTIVE_SELECTOR =
  'button, input, textarea, select, summary, a[href], [role="button"], [tabindex]';

// Launches a separate Chromium persistent context whose profile sets the browser
// default font size to 32px. The step proves that preference on a blank page, then
// writes the host persisted font size storage value in the same isolated profile.
// It does not use deviceScaleFactor, CSS transform, or page zoom.
export async function launchTextZoomContext({ profileDir, preferredChannel, viewport }) {
  // Start every run from a fresh profile so a reused work directory never keeps
  // the previous profile preferences or host storage.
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

// Checks labels, buttons, summaries, and error boxes for a visible non-zero box
// inside the viewport width. Labels must point at a control and buttons need a name.
export async function measureTavolaVisibility(page) {
  return page.evaluate(() => {
    const host = document.querySelector("marinara-capability-tavola");
    const root = host?.shadowRoot;
    const container = root?.querySelector(".tavola");
    if (!container) return { ok: false, reason: "Tavola content is missing" };
    const viewportWidth = window.innerWidth;
    const isVisible = (element) => {
      if (
        typeof element.checkVisibility === "function" &&
        !element.checkVisibility({ checkVisibilityCSS: true, checkOpacity: true })
      ) {
        return false;
      }
      const style = getComputedStyle(element);
      if (style.display === "none" || style.visibility === "hidden" || style.visibility === "collapse") {
        return false;
      }
      const rect = element.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    };
    const round = (value) => Math.round(value * 100) / 100;
    const snippet = (element) => (element.textContent ?? "").replace(/\s+/gu, " ").trim().slice(0, 80);
    const measureGroup = (elements, kind) => {
      let count = 0;
      let minWidth = Number.POSITIVE_INFINITY;
      let minHeight = Number.POSITIVE_INFINITY;
      const violations = [];
      for (const element of elements) {
        if (!isVisible(element)) continue;
        const rect = element.getBoundingClientRect();
        const width = round(rect.width);
        const height = round(rect.height);
        const left = round(rect.left);
        const right = round(rect.right);
        count += 1;
        minWidth = Math.min(minWidth, width);
        minHeight = Math.min(minHeight, height);
        if (width <= 0 || height <= 0 || left < -1 || right > viewportWidth + 1) {
          violations.push({
            kind,
            tag: element.tagName.toLowerCase(),
            testId: element.getAttribute("data-testid"),
            text: snippet(element),
            width,
            height,
            left,
            right,
          });
        }
      }
      return {
        count,
        minWidth: count > 0 ? minWidth : null,
        minHeight: count > 0 ? minHeight : null,
        violations,
      };
    };
    const labelElements = [...container.querySelectorAll("label")];
    const buttonElements = [...container.querySelectorAll('button, [role="button"], summary')];
    const errorElements = [...container.querySelectorAll(".tavola-error-box, .tavola-conflict")];
    const labels = measureGroup(labelElements, "label");
    const buttons = measureGroup(buttonElements, "button");
    const errors = measureGroup(errorElements, "error");
    let labelsWithControl = 0;
    const labelsWithoutControl = [];
    for (const label of labelElements) {
      if (!isVisible(label)) continue;
      const control = label.control ?? label.querySelector("input, select, textarea");
      if (control) labelsWithControl += 1;
      else {
        labelsWithoutControl.push({
          testId: label.getAttribute("data-testid"),
          text: snippet(label),
        });
      }
    }
    const emptyNameButtons = [];
    for (const button of buttonElements) {
      if (!isVisible(button)) continue;
      const name = (
        button.getAttribute("aria-label") ||
        button.getAttribute("title") ||
        button.textContent ||
        ""
      )
        .replace(/\s+/gu, " ")
        .trim();
      if (!name) {
        emptyNameButtons.push({
          tag: button.tagName.toLowerCase(),
          testId: button.getAttribute("data-testid"),
        });
      }
    }
    const violations = [...labels.violations, ...buttons.violations, ...errors.violations];
    return {
      ok: violations.length === 0 && labelsWithoutControl.length === 0 && emptyNameButtons.length === 0,
      viewportWidth,
      labels,
      buttons,
      errors,
      labelsWithControl,
      labelsWithoutControl,
      emptyNameButtons,
      violations,
    };
  });
}

// Measures every visible interactive control inside the Tavola root. Native radio
// and checkbox inputs are measured through their wrapping label hit area.
export async function measureTavolaTargets(page) {
  return page.evaluate((selector) => {
    const host = document.querySelector("marinara-capability-tavola");
    const root = host?.shadowRoot;
    const container = root?.querySelector(".tavola");
    if (!container) return { ok: false, reason: "Tavola content is missing" };
    const viewportWidth = window.innerWidth;
    const round = (value) => Math.round(value * 100) / 100;
    const snippet = (element) =>
      (element.getAttribute("aria-label") || element.textContent || "")
        .replace(/\s+/gu, " ")
        .trim()
        .slice(0, 80);
    const isVisible = (element) => {
      if (
        typeof element.checkVisibility === "function" &&
        !element.checkVisibility({ checkVisibilityCSS: true, checkOpacity: true })
      ) {
        return false;
      }
      const style = getComputedStyle(element);
      return style.display !== "none" && style.visibility !== "hidden";
    };
    const elements = [...new Set([...container.querySelectorAll(selector)])];
    let count = 0;
    let labelMeasuredCount = 0;
    let minWidth = Number.POSITIVE_INFINITY;
    let minHeight = Number.POSITIVE_INFINITY;
    let minWidthElement = null;
    let minHeightElement = null;
    const failures = [];
    for (const element of elements) {
      if (element.tagName === "INPUT" && element.type === "hidden") continue;
      if (!isVisible(element)) continue;
      let target = element;
      let measured = "self";
      if (element.tagName === "INPUT" && (element.type === "radio" || element.type === "checkbox")) {
        const label = element.closest("label");
        if (label) {
          target = label;
          measured = "label";
          labelMeasuredCount += 1;
        }
      }
      const rect = target.getBoundingClientRect();
      const width = round(rect.width);
      const height = round(rect.height);
      count += 1;
      const entry = {
        tag: element.tagName.toLowerCase(),
        type: element.getAttribute("type"),
        testId: element.getAttribute("data-testid"),
        measured,
        text: snippet(element),
      };
      if (width < minWidth) {
        minWidth = width;
        minWidthElement = entry;
      }
      if (height < minHeight) {
        minHeight = height;
        minHeightElement = entry;
      }
      if (width < 43.95 || height < 43.95) {
        failures.push({ ...entry, width, height });
      }
    }
    return {
      ok: failures.length === 0,
      viewportWidth,
      count,
      labelMeasuredCount,
      minWidth: count > 0 ? minWidth : null,
      minHeight: count > 0 ? minHeight : null,
      minWidthElement,
      minHeightElement,
      failures,
      exceptions: [],
    };
  }, TAVOLA_INTERACTIVE_SELECTOR);
}

// Tabs through the Tavola controls with page.keyboard. Each visited control must
// match :focus-visible and its focused outline or box-shadow must differ from the
// same element's unfocused style, so a permanent outline or shadow does not pass.
// Controls get a unique id in a page WeakMap, so repeated labels never collide.
// The walk must visit every expected Tab stop. Radios in one native group are one
// Tab stop; the other group members are listed as documented exceptions.
export async function measureTavolaFocusWalk(page, options = {}) {
  const maxSteps = options.maxSteps ?? 90;
  const selector = TAVOLA_INTERACTIVE_SELECTOR;
  // Put Chromium in keyboard modality so :focus-visible applies to the first control.
  await page.keyboard.press("Shift");
  const initial = await page.evaluate((focusSelector) => {
    const host = document.querySelector("marinara-capability-tavola");
    const root = host?.shadowRoot;
    const container = root?.querySelector(".tavola");
    if (!container) return { ok: false, reason: "Tavola content is missing" };
    // Blur the current control first so the unfocused baseline is not taken
    // while that control still has focus from an earlier step.
    let current = document.activeElement;
    while (current && current.shadowRoot && current.shadowRoot.activeElement) {
      current = current.shadowRoot.activeElement;
    }
    if (current && typeof current.blur === "function") current.blur();
    const registry = (window.__tavolaFocusWalk ??= { ids: new WeakMap(), nextId: 1 });
    const idFor = (element) => {
      let id = registry.ids.get(element);
      if (!id) {
        id = `focus-${registry.nextId}`;
        registry.nextId += 1;
        registry.ids.set(element, id);
      }
      return id;
    };
    const describe = (element) => ({
      id: idFor(element),
      tag: element.tagName.toLowerCase(),
      type: element.getAttribute("type"),
      testId: element.getAttribute("data-testid"),
      text: (element.getAttribute("aria-label") || element.textContent || "")
        .replace(/\s+/gu, " ")
        .trim()
        .slice(0, 60),
    });
    const readStyle = (element) => {
      const style = getComputedStyle(element);
      return {
        outlineStyle: style.outlineStyle,
        outlineWidth: style.outlineWidth,
        outlineColor: style.outlineColor,
        outlineOffset: style.outlineOffset,
        boxShadow: style.boxShadow,
      };
    };
    const candidates = [...new Set([...container.querySelectorAll(focusSelector)])].filter((element) => {
      if (element.disabled) return false;
      if (element.tagName === "INPUT" && element.type === "hidden") return false;
      if (
        typeof element.checkVisibility === "function" &&
        !element.checkVisibility({ checkVisibilityCSS: true, checkOpacity: true })
      ) {
        return false;
      }
      const style = getComputedStyle(element);
      if (style.display === "none" || style.visibility === "hidden") return false;
      return element.tabIndex >= 0;
    });
    if (candidates.length === 0) return { ok: false, reason: "No focusable Tavola controls were found" };
    const unfocusedStyles = {};
    for (const element of candidates) unfocusedStyles[idFor(element)] = readStyle(element);
    const radioGroups = new Map();
    for (const element of candidates) {
      if (element.tagName !== "INPUT" || element.type !== "radio" || !element.name) continue;
      const formKey = element.form ? element.form.id || "form" : "root";
      const key = `${formKey}\u0000${element.name}`;
      const group = radioGroups.get(key) ?? [];
      group.push(element);
      radioGroups.set(key, group);
    }
    const nonTabStopRadios = new Set();
    for (const group of radioGroups.values()) {
      const stop = group.find((element) => element.checked) ?? group[0];
      for (const element of group) {
        if (element !== stop) nonTabStopRadios.add(element);
      }
    }
    const expected = candidates.filter((element) => !nonTabStopRadios.has(element));
    const first = expected[0] ?? candidates[0];
    first.focus();
    return {
      ok: true,
      focusableCount: candidates.length,
      expectedTabStopCount: expected.length,
      expected: expected.map(describe),
      exceptions: [...nonTabStopRadios].map((element) => ({
        ...describe(element),
        reason: "radio in a native group; only the group tab stop takes Tab",
      })),
      unfocusedStyles,
      firstId: idFor(first),
      firstTestId: first.getAttribute("data-testid"),
    };
  }, selector);
  if (!initial.ok) return initial;
  const baselines = new Map(Object.entries(initial.unfocusedStyles ?? {}));
  const visited = [];
  const seenIds = new Set();
  const limit = Math.min(maxSteps, Math.max(initial.focusableCount + 12, 12));
  let stoppedOn = "maxSteps";
  for (let step = 0; step < limit; step += 1) {
    const snapshot = await page.evaluate(() => {
      const host = document.querySelector("marinara-capability-tavola");
      const root = host?.shadowRoot;
      const container = root?.querySelector(".tavola");
      let active = document.activeElement;
      while (active && active.shadowRoot && active.shadowRoot.activeElement) {
        active = active.shadowRoot.activeElement;
      }
      if (!active || !root || !container) return { inside: false };
      const inside =
        active !== host &&
        active.getRootNode() === root &&
        (container === active || container.contains(active));
      if (!inside) {
        return { inside: false, tag: active.tagName ? active.tagName.toLowerCase() : null };
      }
      const registry = window.__tavolaFocusWalk;
      let id = registry ? registry.ids.get(active) : undefined;
      if (!id && registry) {
        id = `focus-${registry.nextId}`;
        registry.nextId += 1;
        registry.ids.set(active, id);
      }
      const style = getComputedStyle(active);
      const outlineWidth = Number.parseFloat(style.outlineWidth) || 0;
      const outlineVisible = style.outlineStyle !== "none" && outlineWidth > 0;
      const boxShadowVisible = Boolean(style.boxShadow && style.boxShadow !== "none");
      const rect = active.getBoundingClientRect();
      return {
        inside: true,
        identity: id ?? null,
        tag: active.tagName.toLowerCase(),
        type: active.getAttribute("type"),
        testId: active.getAttribute("data-testid"),
        text: (active.getAttribute("aria-label") || active.textContent || "")
          .replace(/\s+/gu, " ")
          .trim()
          .slice(0, 60),
        focusVisible: active.matches(":focus-visible"),
        outlineStyle: style.outlineStyle,
        outlineWidth: style.outlineWidth,
        outlineColor: style.outlineColor,
        outlineOffset: style.outlineOffset,
        boxShadow: style.boxShadow,
        outlineVisible,
        boxShadowVisible,
        width: Math.round(rect.width * 100) / 100,
        height: Math.round(rect.height * 100) / 100,
      };
    });
    if (!snapshot.inside) {
      stoppedOn = "leftTavola";
      break;
    }
    const key = snapshot.identity;
    if (key !== null && seenIds.has(key)) {
      stoppedOn = key === initial.firstId ? "cycled" : "repeatedIdentity";
      break;
    }
    if (key !== null) seenIds.add(key);
    const baseline = key === null ? null : (baselines.get(key) ?? null);
    const outlineChanged =
      baseline !== null &&
      (baseline.outlineStyle !== snapshot.outlineStyle ||
        baseline.outlineWidth !== snapshot.outlineWidth ||
        baseline.outlineColor !== snapshot.outlineColor ||
        baseline.outlineOffset !== snapshot.outlineOffset);
    const boxShadowChanged = baseline !== null && baseline.boxShadow !== snapshot.boxShadow;
    const styleChanged =
      baseline !== null &&
      ((snapshot.outlineVisible && outlineChanged) || (snapshot.boxShadowVisible && boxShadowChanged));
    const indicator = styleChanged && snapshot.focusVisible;
    visited.push({
      ...snapshot,
      unfocusedStyle: baseline,
      outlineChanged: Boolean(outlineChanged),
      boxShadowChanged: Boolean(boxShadowChanged),
      styleChanged,
      indicator,
    });
    await page.keyboard.press("Tab");
  }
  const missing = visited.filter((entry) => !entry.indicator);
  const withoutVisibleStyle = visited.filter((entry) => !entry.styleChanged);
  const skipped = initial.expected
    .filter((entry) => !seenIds.has(entry.id))
    .map((entry) => ({
      id: entry.id,
      tag: entry.tag,
      type: entry.type,
      testId: entry.testId,
      text: entry.text,
    }));
  return {
    ok:
      visited.length > 0 && missing.length === 0 && withoutVisibleStyle.length === 0 && skipped.length === 0,
    focusableCount: initial.focusableCount,
    expectedTabStopCount: initial.expectedTabStopCount,
    exceptions: initial.exceptions ?? [],
    firstTestId: initial.firstTestId,
    visitedCount: visited.length,
    keyboardTabCount: Math.max(visited.length - 1, 0),
    indicatorCount: visited.filter((entry) => entry.indicator).length,
    skipped,
    stoppedOn,
    missing,
    withoutVisibleStyle,
    visited,
  };
}

export async function measureTavolaTextMetrics(page) {
  return page.evaluate(() => {
    const host = document.querySelector("marinara-capability-tavola");
    const root = host?.shadowRoot;
    const pick = (selector) => {
      const element = root?.querySelector(selector);
      if (!element) return null;
      const style = getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      return {
        fontSize: style.fontSize,
        lineHeight: style.lineHeight,
        padding: style.padding,
        minHeight: style.minHeight,
        outlineWidth: style.outlineWidth,
        width: Math.round(rect.width * 100) / 100,
        height: Math.round(rect.height * 100) / 100,
      };
    };
    return {
      innerWidth: window.innerWidth,
      devicePixelRatio: window.devicePixelRatio,
      rootFontSize: getComputedStyle(document.documentElement).fontSize,
      rootLineHeight: getComputedStyle(document.documentElement).lineHeight,
      bodyFontSize: getComputedStyle(document.body).fontSize,
      tavola: pick(".tavola"),
      heading: pick(".tavola h1"),
      heading2: pick(".tavola h2"),
      paragraph: pick(".tavola p"),
      button: pick(".tavola button"),
      textarea: pick(".tavola textarea"),
    };
  });
}

export async function remoteSignInProof({ browser, lanUrl, username, password, campaignTitle }) {
  const context = await browser.newContext({ viewport: { width: 1200, height: 800 } });
  const page = await context.newPage();
  try {
    await page.goto(`${lanUrl}/login`, { waitUntil: "domcontentloaded", timeout: 30_000 });
    await page.locator('input[name="user"]').fill(username);
    await page.locator('input[name="password"]').fill(password);
    await Promise.all([
      page.waitForURL((url) => !url.pathname.startsWith("/login"), { timeout: 30_000 }),
      page.locator('button[type="submit"], input[type="submit"]').first().click(),
    ]);
    const result = await page.evaluate(async (title) => {
      const response = await fetch("/api/tavola/campaigns", {
        headers: { Accept: "application/json" },
        credentials: "same-origin",
      });
      const text = await response.text();
      let parsed = null;
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = null;
      }
      const campaigns = Array.isArray(parsed?.campaigns) ? parsed.campaigns : [];
      return {
        status: response.status,
        campaignCount: campaigns.length,
        hasCampaign: campaigns.some((entry) => entry && entry.title === title),
      };
    }, campaignTitle);
    return result;
  } finally {
    await context.close();
  }
}
