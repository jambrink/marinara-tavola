import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import path from "node:path";
import * as browserProof from "../browser-proof.mjs";
import { delay } from "../support.mjs";
import { createUiHelpers, ensureBrowserPage, openActiveCampaign, waitForCondition } from "./shared.mjs";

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

async function inspectPlayScreen(page, label) {
  const element = page.locator("marinara-capability-tavola").first();
  await browserProof.waitForPlay(page);
  await element.locator('[data-testid="play-turn"]').waitFor({ state: "visible", timeout: 30_000 });
  await element.locator('[data-testid="composer-send"]').waitFor({ state: "visible", timeout: 15_000 });

  const overflow = await browserProof.measureTavolaOverflow(page);
  assert.equal(overflow.ok, true, `${label}: Play has no horizontal overflow: ${JSON.stringify(overflow)}`);

  const controls = await element.evaluate((node) => {
    const root = node.shadowRoot;
    const find = (testId) => root?.querySelector(`[data-testid="${testId}"]`);
    const clean = (value) => (value ?? "").replace(/\s+/gu, " ").trim();
    const labelOf = (input) => clean(input?.labels?.[0]?.textContent ?? input?.getAttribute?.("aria-label"));
    const textOf = (control) => clean(control?.textContent);
    return {
      radioSay: labelOf(find("composer-kind-say")),
      radioDo: labelOf(find("composer-kind-do")),
      tryRadioCount: root?.querySelectorAll('[data-testid="composer-kind-try"]').length ?? 0,
      textarea: labelOf(find("composer-text")),
      send: textOf(find("composer-send")),
      back: textOf(find("play-back")),
      tabs: [...(root?.querySelectorAll('[data-testid^="tab-"]') ?? [])].map((tab) => textOf(tab)),
    };
  });
  assert.equal(controls.radioSay, "Say", `${label}: Say radio has a label`);
  assert.equal(controls.radioDo, "Do", `${label}: Do radio has a label`);
  assert.equal(controls.tryRadioCount, 0, `${label}: Try radio is removed`);
  assert.equal(controls.textarea, "Action text", `${label}: composer textarea has a label`);
  assert.equal(controls.send, "Send", `${label}: Send control has a name`);
  assert.equal(controls.back, "Back to Campaigns", `${label}: back control has a name`);
  for (const tab of ["Play", "People", "Quests", "World", "Facts", "History", "Settings"]) {
    assert.ok(controls.tabs.includes(tab), `${label}: ${tab} tab has a name`);
  }

  const composer = element.locator('[data-testid="composer-text"]');
  const ideasDetails = element.locator('[data-testid="ideas"]');
  await ideasDetails.waitFor({ state: "visible", timeout: 15_000 });
  assert.equal(await ideasDetails.evaluate((node) => node.open), false, `${label}: Ideas start collapsed`);
  const ideasToggle = element.locator('[data-testid="ideas-toggle"]');
  await ideasToggle.focus();
  await page.keyboard.press("Enter");
  await waitForCondition(
    async () => await ideasDetails.evaluate((node) => node.open),
    5_000,
    `${label}: Enter opens Ideas`,
  );
  const ideaButton = element.locator('[data-testid="idea-0"]');
  await ideaButton.waitFor({ state: "visible", timeout: 5_000 });
  const ideaKind = (await ideaButton.getAttribute("data-choice-kind")) ?? "";
  await ideaButton.focus();
  await page.keyboard.press("Enter");
  await waitForCondition(
    async () => (await composer.inputValue()).length > 0,
    5_000,
    `${label}: Enter on an Idea fills the composer`,
  );
  const ideaFilledComposer = (await composer.inputValue()).length > 0;
  if (ideaKind === "do") {
    assert.equal(
      await element.locator('[data-testid="composer-kind-do"]').isChecked(),
      true,
      `${label}: Idea selected Do`,
    );
  } else {
    assert.equal(
      await element.locator('[data-testid="composer-kind-say"]').isChecked(),
      true,
      `${label}: Idea selected Say`,
    );
  }
  const doRadio = element.locator('[data-testid="composer-kind-do"]');
  await doRadio.focus();
  await page.keyboard.press("Space");
  await waitForCondition(
    async () => await doRadio.isChecked(),
    5_000,
    `${label}: Space selects the Do radio`,
  );
  const keyboardText = "Keyboard draft.";
  await composer.focus();
  await page.keyboard.press("Control+A");
  await page.keyboard.type(keyboardText);
  assert.equal(await composer.inputValue(), keyboardText, `${label}: keyboard text entry works`);
  return {
    overflow,
    controls,
    keyboard: {
      ideaCollapsed: true,
      ideaActivated: ideaFilledComposer,
      ideaKind,
      radioSelectedByKeyboard: true,
      textEntryWorks: true,
    },
  };
}

export async function runResponsiveStep(ctx) {
  const storyTitle = ctx.flowResults.story?.campaignTitle;
  assert.ok(
    typeof storyTitle === "string" && storyTitle.length > 0,
    "story campaign title is available for the Play check",
  );
  const page = await ensureBrowserPage(ctx);
  const ui = createUiHelpers(ctx, page);
  const screenshotChecks = [];
  const screenshots = [];
  const captureOn = async (targetPage, name, selector, options = {}) => {
    const check = await browserProof.captureTavolaScreenshot(
      targetPage,
      path.join(ctx.evidenceDir, name),
      selector,
      options,
    );
    screenshotChecks.push({ name, selector, ...check });
    screenshots.push(name);
    return check;
  };

  await openActiveCampaign(page, storyTitle);
  await ui.setNarrow();
  const normal = await inspectPlayScreen(page, "Play at 390 CSS px");
  await captureOn(page, "final-390-play.png", '[data-testid="composer"]', {
    block: "end",
    mustBeVisible: ['[data-testid="composer-send"]'],
  });

  const profileDir = path.join(ctx.workDir, "text-zoom-profile");
  let zoomContext = null;
  let zoom = null;
  try {
    zoomContext = await browserProof.launchTextZoomContext({
      profileDir,
      preferredChannel: ctx.browserChannel,
      viewport: { width: 390, height: 844 },
    });
    const zoomPage = zoomContext.pages()[0] ?? (await zoomContext.newPage());
    await zoomPage.goto(`${ctx.engineBase}/`, { waitUntil: "domcontentloaded", timeout: 60_000 });
    await browserProof.dismissOnboarding(zoomPage);
    await delay(800);
    await closeReleaseAnnouncement(zoomPage);
    await zoomPage.reload({ waitUntil: "domcontentloaded", timeout: 60_000 });
    await browserProof.ensureTavolaOpen(zoomPage);
    await browserProof.waitForList(zoomPage);
    await browserProof.closeMobileSidebar(zoomPage);
    const hostFontSizeBefore = await zoomPage.evaluate(() => {
      try {
        const raw = localStorage.getItem("marinara-engine-ui");
        if (!raw) return null;
        return JSON.parse(raw)?.state?.fontSize ?? null;
      } catch {
        return null;
      }
    });
    assert.equal(hostFontSizeBefore, 17, "default host text size is 17");
    await zoomContext.addInitScript(() => {
      try {
        for (const key of ["marinara-engine-ui", "marinara-engine-ui:host"]) {
          const raw = localStorage.getItem(key);
          if (!raw) continue;
          const parsed = JSON.parse(raw);
          if (parsed && parsed.state && typeof parsed.state === "object") {
            parsed.state.fontSize = 34;
            localStorage.setItem(key, JSON.stringify(parsed));
          }
        }
      } catch {
        // Storage may be unavailable in a restricted profile.
      }
    });
    await zoomPage.reload({ waitUntil: "domcontentloaded", timeout: 60_000 });
    await browserProof.ensureTavolaOpen(zoomPage);
    await browserProof.waitForList(zoomPage);
    await browserProof.closeMobileSidebar(zoomPage);
    const rootFontSize = await zoomPage.evaluate(() => getComputedStyle(document.documentElement).fontSize);
    assert.equal(rootFontSize, "34px", "200% host text size sets the root font size to 34px");
    const opened = await browserProof.openCampaignViaUi(zoomPage, storyTitle);
    assert.equal(opened.screen, "play", "story campaign opens in Play at 200% text");
    await browserProof.closeMobileSidebar(zoomPage);
    await zoomPage.setViewportSize({ width: 390, height: 844 });
    await delay(400);
    await browserProof.closeMobileSidebar(zoomPage);
    const zoomCheck = await inspectPlayScreen(zoomPage, "Play at 200% text and 390 CSS px");
    await captureOn(zoomPage, "final-390-zoom200-play.png", '[data-testid="composer"]', {
      block: "end",
      mustBeVisible: ['[data-testid="composer-send"]'],
    });
    zoom = {
      hostFontSizeBefore,
      rootFontSize,
      ...zoomCheck,
    };
  } finally {
    if (zoomContext) await zoomContext.close().catch(() => undefined);
    await rm(profileDir, { recursive: true, force: true }).catch(() => undefined);
  }

  return {
    summary:
      "One Play screen at 390 CSS px and at 200% host text size had no horizontal overflow. Primary controls had labels, Try was removed, and collapsed Ideas activation, radio selection, and text entry worked by keyboard in both states.",
    viewport: { width: 390, height: 844 },
    normal,
    zoom,
    screenshotChecks,
    screenshots,
  };
}
