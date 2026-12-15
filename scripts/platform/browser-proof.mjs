import { existsSync } from "node:fs";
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

async function waitForDetail(page, title) {
  const element = tavolaElement(page);
  await element.getByRole("heading", { name: title, level: 2 }).waitFor({ timeout: 30_000 });
}

async function waitForList(page) {
  const element = tavolaElement(page);
  await element.getByRole("heading", { name: "Campaigns", level: 2 }).waitFor({ timeout: 30_000 });
  await element.getByRole("heading", { name: "New campaign", level: 2 }).waitFor({ timeout: 30_000 });
}

export async function backToCampaigns(page) {
  const element = tavolaElement(page);
  await element.getByRole("button", { name: "Back to Campaigns", exact: true }).click();
  await waitForList(page);
}

export async function createCampaignViaUi(page, fields) {
  const element = tavolaElement(page);
  await waitForList(page);
  await element.getByLabel("Title", { exact: true }).fill(fields.title);
  await element.getByLabel("Premise", { exact: true }).fill(fields.premise);
  await element.getByLabel("Tone", { exact: true }).fill(fields.tone);
  await element.getByLabel("Player name", { exact: true }).fill(fields.playerName);
  await element.getByLabel("Player description", { exact: true }).fill(fields.playerDescription);
  const [response] = await Promise.all([
    page.waitForResponse(
      (candidate) =>
        new URL(candidate.url()).pathname === "/api/tavola/campaigns" &&
        candidate.request().method() === "POST",
      { timeout: 30_000 },
    ),
    element.getByRole("button", { name: "Create campaign", exact: true }).click(),
  ]);
  const body = await response.json();
  if (response.status() !== 201) {
    throw new Error(`UI campaign create returned HTTP ${response.status()}: ${JSON.stringify(body)}`);
  }
  await waitForDetail(page, fields.title);
  return { status: response.status(), body };
}

export async function openCampaignViaUi(page, title) {
  const element = tavolaElement(page);
  await waitForList(page);
  await element.getByRole("button", { name: `Open ${title}`, exact: true }).click();
  await waitForDetail(page, title);
}

export async function listTitlesViaUi(page) {
  const element = tavolaElement(page);
  await waitForList(page);
  return element.locator(".tavola-row-text strong").allTextContents();
}

export async function readFieldValue(page, label) {
  return tavolaElement(page).getByLabel(label, { exact: true }).inputValue();
}

export async function editCampaignViaUi(page, fields) {
  const element = tavolaElement(page);
  for (const [label, value] of Object.entries(fields)) {
    await element.getByLabel(label, { exact: true }).fill(value);
  }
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
    element.getByRole("button", { name: "Save", exact: true }).click(),
  ]);
  const body = await response.json();
  if (response.status() !== 200) {
    throw new Error(`UI campaign save returned HTTP ${response.status()}: ${JSON.stringify(body)}`);
  }
  await element.getByText("Campaign saved.", { exact: true }).first().waitFor({ timeout: 15_000 });
  return { status: response.status(), body };
}

export async function saveStaleEditViaUi(page, fields) {
  const element = tavolaElement(page);
  for (const [label, value] of Object.entries(fields)) {
    await element.getByLabel(label, { exact: true }).fill(value);
  }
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
    element.getByRole("button", { name: "Save", exact: true }).click(),
  ]);
  const body = await response.json();
  await element
    .getByText("This campaign changed elsewhere", { exact: true })
    .first()
    .waitFor({ timeout: 15_000 });
  const currentRevision = body?.currentRevision;
  if (typeof currentRevision === "number") {
    await element
      .getByText(`The current revision is ${currentRevision}.`, { exact: true })
      .first()
      .waitFor({ timeout: 15_000 });
  }
  const saveDisabled = await element.getByRole("button", { name: "Save", exact: true }).isDisabled();
  return { status: response.status(), body, saveDisabled };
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

export async function selectConnectionViaUi(page, connectionName) {
  const element = tavolaElement(page);
  await element.getByRole("button", { name: "Choose connection", exact: true }).click();
  const dialog = page.locator(".connection-picker-dialog").first();
  await dialog.waitFor({ state: "visible", timeout: 20_000 });
  const row = dialog.getByRole("button", { name: new RegExp(escapeRegExp(connectionName)) }).first();
  await row.waitFor({ state: "visible", timeout: 20_000 });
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
    row.click(),
  ]);
  const body = await response.json();
  await dialog.waitFor({ state: "hidden", timeout: 15_000 });
  if (response.status() !== 200) {
    throw new Error(`UI connection save returned HTTP ${response.status()}: ${JSON.stringify(body)}`);
  }
  await element.getByText("Narrator connection saved.", { exact: true }).first().waitFor({ timeout: 15_000 });
  return { status: response.status(), body };
}

export async function sendProbeViaUi(page, actionText) {
  const element = tavolaElement(page);
  await element.getByLabel("Action", { exact: true }).fill(actionText);
  const [response] = await Promise.all([
    page.waitForResponse(
      (candidate) => {
        const pathname = new URL(candidate.url()).pathname;
        return (
          candidate.request().method() === "POST" &&
          /^\/api\/tavola\/campaigns\/[^/]+\/probes$/u.test(pathname)
        );
      },
      { timeout: 30_000 },
    ),
    element.getByRole("button", { name: "Send probe", exact: true }).click(),
  ]);
  const body = await response.json();
  return { status: response.status(), body };
}

export async function waitForProbeUiOutcome(page, timeoutMs) {
  const element = tavolaElement(page);
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const state = await element.evaluate((node) => {
      const root = node.shadowRoot;
      if (!root) return { result: false, errors: [], running: false };
      const errors = [...root.querySelectorAll(".tavola-error-title")].map(
        (entry) => entry.textContent?.trim() ?? "",
      );
      return {
        result: Boolean(root.querySelector(".tavola-result-stack")),
        errors,
        running: Boolean(root.textContent?.includes("Probe running.")),
      };
    });
    if (state.result) return { outcome: "validated_beats", errors: state.errors };
    if (state.errors.includes("Probe failed")) return { outcome: "failed", errors: state.errors };
    if (state.errors.includes("Probe cancelled")) return { outcome: "cancelled", errors: state.errors };
    if (state.errors.includes("Probe request failed"))
      return { outcome: "start_failed", errors: state.errors };
    await delay(500);
  }
  throw new Error("The UI did not show a probe result or bounded error before the timeout.");
}
