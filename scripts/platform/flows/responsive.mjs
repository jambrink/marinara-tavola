import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import path from "node:path";
import * as browserProof from "../browser-proof.mjs";
import { delay } from "../support.mjs";
import {
  createUiHelpers,
  ensureBrowserPage,
  openActiveCampaign,
  readCampaignDetail,
  waitForCondition,
} from "./shared.mjs";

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
  const element = ui.element;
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

  // CP3 visual shell checks at short-phone and desktop widths, themes, drawers, and earlier pages.
  await page.setViewportSize({ width: 390, height: 700 });
  await delay(400);
  await browserProof.closeMobileSidebar(page);
  const overflow390x700 = await browserProof.measureTavolaOverflow(page);
  assert.equal(
    overflow390x700.ok,
    true,
    `Play at 390x700 has no horizontal overflow: ${JSON.stringify(overflow390x700)}`,
  );

  const railDisplay390 = await element
    .locator(".play-ui .recap")
    .evaluate((node) => getComputedStyle(node).display);
  assert.equal(railDisplay390, "none", "rail hides at phone width in favor of Your story drawer");

  // Rail drawer from Your story: Tab containment, background inert, Escape restore.
  const yourStoryBtn = element.locator('[data-testid="your-story-button"]');
  await yourStoryBtn.click();
  const playDrawer = element.locator('[data-testid="play-drawer"]');
  await playDrawer.waitFor({ state: "visible", timeout: 10_000 });
  for (let press = 0; press < 25; press += 1) {
    await page.keyboard.press("Tab");
    const ok = await element.evaluate((host) => {
      const root = host.shadowRoot;
      const dialog = root.querySelector('[data-testid="play-drawer"]');
      const active = root.activeElement;
      return Boolean(dialog && active && dialog.contains(active) && active.getClientRects().length > 0);
    });
    assert.equal(ok, true, `rail drawer Tab press ${press + 1} stays on visible controls`);
  }
  await page.keyboard.press("Escape");
  await playDrawer.waitFor({ state: "detached", timeout: 10_000 });
  assert.equal(
    await element.evaluate((host) => {
      const root = host.shadowRoot;
      return (
        root.activeElement?.getAttribute("data-testid") === "your-story-button" &&
        !root.querySelector(".play-ui-layout").inert
      );
    }),
    true,
    "Escape from rail drawer restores focus to Your story and removes inert",
  );

  // Here & Now opens from current reader data with no fake art/initials.
  const storyCampaignId = ctx.flowResults.story?.campaignId;
  assert.ok(typeof storyCampaignId === "string", "story campaign id for Here & Now check");
  const storyHeadBefore = await readCampaignDetail(ctx, storyCampaignId);
  await element.locator('[data-testid="here-now-bar"]').click();
  await element.locator('[data-testid="here-now-panel"]').waitFor({ state: "visible", timeout: 10_000 });
  assert.equal(
    await element.locator('[data-testid="here-now-panel"]').getAttribute("data-turn-id"),
    storyHeadBefore.progress?.headTurnId,
    "Here & Now panel keys to the current head Turn id",
  );
  assert.equal(
    await element.locator(".play-ui img, .play-ui .avatar, .play-ui .mono").count(),
    0,
    "art-off Here & Now and shell have no images, portraits, or initials tiles",
  );
  await page.keyboard.press("Escape");
  await playDrawer.waitFor({ state: "detached", timeout: 10_000 });

  // Scene-heading time mouse target vs Turn time keyboard target.
  const sceneTimeTarget = element.locator(".play-ui .scene-time-link").first();
  assert.equal(await sceneTimeTarget.getAttribute("tabindex"), "-1", "scene time link tabindex -1");
  assert.equal(
    await sceneTimeTarget.evaluate((node) => node.tabIndex),
    -1,
    "scene time link not in tab order",
  );
  const firstThenLink = element.locator(".play-ui .then-link").first();
  assert.equal(await firstThenLink.evaluate((node) => node.tabIndex), 0, "turn time link is in tab order");
  const sceneTurnId = await element.locator(".play-ui .scene-head").first().getAttribute("data-turn-id");
  await sceneTimeTarget.click();
  await element.locator('[data-testid="here-now-panel"]').waitFor({ state: "visible", timeout: 10_000 });
  assert.equal(
    await element.locator('[data-testid="here-now-panel"]').getAttribute("data-turn-id"),
    sceneTurnId,
    "mouse click on scene-heading time opens Here & Now for that scene Turn",
  );
  await page.keyboard.press("Escape");
  await playDrawer.waitFor({ state: "detached", timeout: 10_000 });

  // Story so far drawer is the only recap drawer and closes cleanly.
  await element.locator('[data-testid="story-so-far-button"]').click();
  await element.locator('[data-testid="story-so-far-panel"]').waitFor({ state: "visible", timeout: 10_000 });
  await page.keyboard.press("Escape");
  await playDrawer.waitFor({ state: "detached", timeout: 10_000 });

  const setTheme = async (themeTestId) => {
    await element.locator('[data-testid="look-button"]').click();
    await playDrawer.waitFor({ state: "visible", timeout: 10_000 });
    await element.locator(`[data-testid="${themeTestId}"]`).click();
    await page.keyboard.press("Escape");
    await playDrawer.waitFor({ state: "detached", timeout: 10_000 });
  };

  // r20 parity shell captures of the live campaign at 1440 and 390x700, Dark and Light, art off.
  await page.setViewportSize({ width: 1440, height: 900 });
  await delay(350);
  await setTheme("theme-dark");
  await captureOn(page, "cp3-live-1440-dark.png", ".play-ui", { block: "center" });
  await setTheme("theme-light");
  await captureOn(page, "cp3-live-1440-light.png", ".play-ui", { block: "center" });
  await setTheme("theme-dark");
  await page.setViewportSize({ width: 390, height: 700 });
  await delay(400);
  await browserProof.closeMobileSidebar(page);
  await captureOn(page, "cp3-live-390x700-dark.png", ".play-ui", { block: "center" });
  await setTheme("theme-light");
  await captureOn(page, "cp3-live-390x700-light.png", ".play-ui", { block: "center" });
  await setTheme("theme-dark");
  await page.setViewportSize({ width: 390, height: 844 });
  await delay(300);
  await browserProof.closeMobileSidebar(page);

  // Earlier chapter page navigation, computed chapter announcement in reduced motion,
  // per-turn Here & Now on earlier pages, and head preservation.
  const finiteResult = ctx.flowResults.finite_story;
  assert.ok(finiteResult?.campaignId && finiteResult?.campaignTitle, "finite_story campaign available");
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await delay(200);
  await openActiveCampaign(page, finiteResult.campaignTitle);
  await waitForCondition(
    async () => (await element.locator(".play-ui .recap .chap-btn").count()) >= 2,
    15_000,
    "finite story reader loaded multiple chapters into rail",
  );
  const finiteDetailBefore = await readCampaignDetail(ctx, finiteResult.campaignId);
  const readerResponse = await ctx.api(
    `/api/tavola/campaigns/${encodeURIComponent(finiteResult.campaignId)}/reader`,
  );
  assert.equal(readerResponse.status, 200, "reader API status for expected chapter numbers");
  const readerTurns = readerResponse.json.turns;
  const keyOf = (t) =>
    t.chapterCard
      ? `${t.chapterCard.story}:${t.chapterCard.storyChapter}`
      : `${t.story.number}:${t.story.chapter}`;
  const firstChapterKey = keyOf(readerTurns[0]);
  const firstKeyTurn = readerTurns.find((t) => keyOf(t) === firstChapterKey);
  const expectedFirstStory = firstKeyTurn.chapterCard
    ? firstKeyTurn.chapterCard.story
    : firstKeyTurn.story.number;
  const expectedFirstChapter = firstKeyTurn.chapterCard
    ? firstKeyTurn.chapterCard.storyChapter
    : firstKeyTurn.story.chapter;
  const lastReaderTurn = readerTurns[readerTurns.length - 1];
  const lastChapterKey = keyOf(lastReaderTurn);
  const expectedLiveChapter = lastReaderTurn.chapterCard
    ? lastReaderTurn.chapterCard.storyChapter
    : lastReaderTurn.story.chapter;

  await element.locator(`.play-ui .recap .chap-btn[data-chapter-key="${firstChapterKey}"]`).click();
  await element.locator('[data-testid="page-bar"]').waitFor({ state: "visible", timeout: 10_000 });
  await waitForCondition(
    async () =>
      (await element.locator('.tavola-sr[role="status"]').textContent()).trim() ===
      `Story ${expectedFirstStory}, Chapter ${expectedFirstChapter}.`,
    10_000,
    "earlier page turn announces the computed new chapter number under reduced motion",
  );
  assert.equal(
    await element.locator(`.play-ui .recap .chap-btn[data-chapter-key="${lastChapterKey}"]`).count(),
    0,
    "rail on earlier page hides chapters past the page on screen",
  );

  const earlierArticle = element.locator(".play-ui .page-stream article[data-turn-id]").first();
  const earlierTurnId = await earlierArticle.getAttribute("data-turn-id");
  const earlierThenLink = earlierArticle.locator(".then-link");
  await earlierThenLink.focus();
  await page.keyboard.press("Enter");
  await element.locator('[data-testid="here-now-panel"]').waitFor({ state: "visible", timeout: 10_000 });
  assert.equal(
    await element.locator('[data-testid="here-now-panel"]').getAttribute("data-turn-id"),
    earlierTurnId,
    "earlier page turn time link opens that turn's own Here & Now",
  );
  await page.keyboard.press("Escape");
  await playDrawer.waitFor({ state: "detached", timeout: 10_000 });
  assert.equal(
    await element.evaluate((host) => {
      const active = host.shadowRoot.activeElement;
      return Boolean(active && active.classList.contains("then-link"));
    }),
    true,
    "Escape from earlier Here & Now restores focus to its turn time link",
  );

  // Turn notes on an earlier turn open in the drawer for that exact Turn id only.
  await element.getByRole("button", { name: "Turn notes", exact: true }).first().click();
  await element.locator('[data-testid="play-drawer"] [data-testid="turn-notes"]').waitFor({
    state: "visible",
    timeout: 10_000,
  });
  assert.equal(
    await element.locator('[data-testid="turn-notes"]').count(),
    1,
    "only one Turn notes control is mounted while an earlier turn's notes drawer is open",
  );
  await page.keyboard.press("Escape");
  await playDrawer.waitFor({ state: "detached", timeout: 10_000 });
  assert.equal(await element.locator('[data-testid="turn-notes"]').count(), 1, "head notes control restored");

  await captureOn(page, "cp3-earlier-page-1440-dark.png", ".play-ui", { block: "center" });
  await page.setViewportSize({ width: 390, height: 700 });
  await delay(400);
  await browserProof.closeMobileSidebar(page);
  const earlierOverflow390 = await browserProof.measureTavolaOverflow(page);
  assert.equal(
    earlierOverflow390.ok,
    true,
    `earlier page 390x700 no overflow: ${JSON.stringify(earlierOverflow390)}`,
  );
  await captureOn(page, "cp3-earlier-page-390x700-dark.png", ".play-ui", { block: "center" });
  await setTheme("theme-light");
  await captureOn(page, "cp3-earlier-page-390x700-light.png", ".play-ui", { block: "center" });
  await setTheme("theme-dark");

  // Back to where I was returns to live view and announces the computed live chapter number.
  await page.setViewportSize({ width: 1440, height: 900 });
  await delay(300);
  await element.locator('[data-testid="page-present"]').click();
  await waitForCondition(
    async () => {
      const text = (await element.locator('.tavola-sr[role="status"]').textContent()).trim();
      return text.includes("Back to where you were.") && text.includes(`Chapter ${expectedLiveChapter}.`);
    },
    10_000,
    "return to live announces the computed current chapter number",
  );
  await element
    .locator('[data-testid="page-bar"]')
    .waitFor({ state: "detached", timeout: 10_000 })
    .catch(async () => {
      assert.equal(
        await element.locator('[data-testid="page-bar"]').count(),
        0,
        "page bar removed on live view",
      );
    });
  const finiteDetailAfter = await readCampaignDetail(ctx, finiteResult.campaignId);
  assert.equal(
    finiteDetailAfter.progress?.headTurnId,
    finiteDetailBefore.progress?.headTurnId,
    "reader page browsing never moves the campaign head",
  );
  assert.equal(
    finiteDetailAfter.progress?.nodeCount,
    finiteDetailBefore.progress?.nodeCount,
    "reader page browsing adds no Progress nodes or lines",
  );
  await page.emulateMedia({ reducedMotion: "no-preference" });

  const cp3Evidence = {
    shortPhone390x700: { overflow: overflow390x700, railDisplay: railDisplay390 },
    earlierPage: {
      firstChapterKey,
      expectedFirstChapter,
      expectedLiveChapter,
      headUnchanged: true,
      overflow390x700: earlierOverflow390.ok,
    },
  };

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
    cp3: cp3Evidence,
    screenshotChecks,
    screenshots,
  };
}
