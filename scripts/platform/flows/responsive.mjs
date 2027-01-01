import assert from "node:assert/strict";
import { readFile, rm } from "node:fs/promises";
import path from "node:path";
import * as browserProof from "../browser-proof.mjs";
import {
  createUiHelpers,
  ensureBrowserPage,
  ensureEngineHome,
  ensureScriptedProviderAndConnection,
  grantClipboardPermissions,
  openActiveCampaign,
  phoneProseVisibility,
  readCampaignDetail,
  readClipboardText,
  waitForCondition,
} from "./shared.mjs";
import {
  assertShellFit,
  ensureIdeasClosed,
  ensureLiveInstantRevealed,
  ensurePhoneDockExpanded,
  frameRichProse,
  inspectPlayScreen,
  readComputedFonts,
  readSkipInertState,
} from "./responsive-helpers.mjs";
import { runPhoneBarGradualProof } from "./phone-bar.mjs";
import { buildFiniteLinesFixture, buildStoryLayoutFixture } from "./fixtures.mjs";
import { importFixtureEnvelope } from "./fixture-kit.mjs";

// Core responsive layout step: Play at 390 CSS px and 200% text, phone action
// bar, drawers, themes, earlier-page navigation. The former nested proofs are
// now independent steps: look_follow (look-follow.mjs), touch_focus
// (touch-focus.mjs), cp4_lines (cp4-story-lines.mjs), cp6_look (cp6-look.mjs),
// cp6_motion (cp6-motion.mjs), cp6_hints (cp6-hints.mjs), cp6_integrations
// (cp6-integrations.mjs), cp7_art (cp7-art.mjs), cp8_art (cp8-art-generation.mjs).

export async function runResponsiveStep(ctx) {
  const page = await ensureBrowserPage(ctx);
  const ui = createUiHelpers(ctx, page);
  const element = ui.element;
  // A focused selection has no earlier flow that started the scripted
  // provider, so start it (and its Engine connection) here.
  const connection = await ensureScriptedProviderAndConnection(ctx);
  const provider = ctx.scriptedProvider;
  assert.ok(provider, "scripted provider is available for the responsive step");

  // The layout proofs run on two independent fixture campaigns imported
  // through the real API, not on other flows' campaigns. The story-layout
  // fixture carries four turns with distinct clock parts and locations; the
  // finite-lines fixture carries two chapters with a chapter card and a Main
  // line. Both get explicit role connection ids at import.
  const storyFixture = await ctx.phase(
    "fixture-import-story",
    "Import the independent story-layout fixture campaign",
    async () => {
      const built = buildStoryLayoutFixture();
      const imported = await importFixtureEnvelope(ctx, built.envelope, {
        label: "story-layout fixture",
        connectionIds: {
          narratorConnectionId: connection.id,
          recordsConnectionId: connection.id,
          planConnectionId: connection.id,
        },
      });
      return { campaignId: imported.campaignId, campaignTitle: built.meta.title };
    },
  );
  ctx.assertions?.record("responsive.fixture_import", "pass");
  const finiteFixture = await ctx.phase(
    "fixture-import-finite",
    "Import the independent finite-lines fixture campaign",
    async () => {
      const built = buildFiniteLinesFixture();
      const imported = await importFixtureEnvelope(ctx, built.envelope, {
        label: "finite-lines fixture",
        connectionIds: {
          narratorConnectionId: connection.id,
          recordsConnectionId: connection.id,
          planConnectionId: connection.id,
        },
      });
      return { campaignId: imported.campaignId, campaignTitle: built.meta.title };
    },
  );
  const storyCampaignId = storyFixture.campaignId;
  const storyTitle = storyFixture.campaignTitle;
  // The fixture imports above went through the API. Load the Engine home now
  // so the campaigns list fetches with the fixture rows present: a focused
  // run starts on about:blank, and a full run may hold a stale list fetched
  // before the imports, which backToCampaigns would not refetch.
  await ensureEngineHome(page, ctx.engineBase);
  await browserProof.reloadTavola(page);
  await grantClipboardPermissions(ctx);
  await page.mouse.move(2, 2);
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

  // Leave any mounted play view first: a mounted reader persists its in-memory
  // hint state back to storage, which would overwrite a seed written now.
  await browserProof.backToCampaigns(page);
  // Retire every first-run hint in this browser context before the campaign
  // mounts. The wheel monotonicity check below measures scroll-driven p in a
  // hint-stable state: by design a hint showing or hiding re-measures the
  // compact bar height and animates, which moves p independently of scroll.
  // First-run hints are orthogonal onboarding (covered by the CP6 hint proof
  // in its own browser context), so this step seeds the returning-player state
  // where every hint is retired. The wheel asserts below are unchanged: 8 real
  // wheel steps each way at both viewport sizes.
  await page.evaluate(() => {
    window.localStorage.setItem(
      "tavola:hints:v1",
      JSON.stringify({
        retiredIds: ["check", "turn", "here", "scenes", "chapters", "records", "ideas", "reading"],
        turnId: null,
        hintId: null,
      }),
    );
  });
  const openedStory = await browserProof.openCampaignViaUi(page, storyCampaignId);
  assert.equal(openedStory.screen, "play", `${storyTitle} opens in Play`);
  await browserProof.waitForPlay(page);
  await ui.setNarrow();
  const normal = await inspectPlayScreen(page, "Play at 390 CSS px");
  await captureOn(page, "final-390-play.png", '[data-testid="composer"]', {
    block: "end",
    mustBeVisible: ['[data-testid="composer-send"]'],
  });

  // CP3 visual shell checks at short-phone and desktop widths, themes, drawers, and earlier pages.
  await page.setViewportSize({ width: 390, height: 700 });
  await browserProof.waitForViewportSettled(page, 390, 700);
  await browserProof.closeMobileSidebar(page);
  const overflow390x700 = await browserProof.measureTavolaOverflow(page);
  assert.equal(
    overflow390x700.ok,
    true,
    `Play at 390x700 has no horizontal overflow: ${JSON.stringify(overflow390x700)}`,
  );

  // Phone action bar (A2) gradual proof: wheel monotonicity, strip-tap Ideas
  // lifecycle, Idea fill without keyboard, sign presence, 390x600 overflow.
  const phoneBarProof = await runPhoneBarGradualProof(ctx, page, element, captureOn);

  const railDisplay390 = await element
    .locator(".play-ui .recap")
    .evaluate((node) => getComputedStyle(node).display);
  assert.equal(railDisplay390, "none", "rail hides at phone width in favor of Your story drawer");
  await ensurePhoneDockExpanded(page);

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
  const skipInDrawer = await readSkipInertState(element);
  assert.equal(skipInDrawer.count, 2, "two skip links mounted in shell");
  assert.equal(skipInDrawer.layoutInert, true, "background layout inert during rail drawer");
  assert.equal(skipInDrawer.allInsideLayout, true, "skip links live inside inert layout container");
  assert.equal(skipInDrawer.allHaveInertAncestor, true, "skip links have inert ancestor during drawer");
  assert.equal(
    skipInDrawer.focusLeftOutsideSkipLinks,
    true,
    "skip links refuse programmatic focus during drawer",
  );
  assert.equal(
    skipInDrawer.activeInsideDrawer,
    true,
    "focus stays inside drawer after skip-link focus attempts",
  );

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
  const skipAfterDrawer = await readSkipInertState(element, { tryFocus: false });
  assert.equal(skipAfterDrawer.layoutInert, false, "layout inert lifted after drawer close");
  assert.equal(skipAfterDrawer.allHaveInertAncestor, false, "skip links not inert after drawer close");

  // Here & Now opens from current reader data with no fake art/initials.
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

  // Menu drawer at 390 CSS px: keyboard open, Tab containment, Escape restore,
  // Records destination and Back to the story, no horizontal overflow, and no
  // model calls for any of it.
  const callsBeforeMenu390 = provider.totalCalls();
  const menuButton390 = element.locator('[data-testid="menu-button"]');
  await menuButton390.focus();
  await page.keyboard.press("Enter");
  await playDrawer.waitFor({ state: "visible", timeout: 10_000 });
  const menuPanel390 = element.locator('[data-testid="menu-panel"]');
  await menuPanel390.waitFor({ state: "visible", timeout: 10_000 });
  for (let press = 0; press < 8; press += 1) {
    await page.keyboard.press("Tab");
    const ok = await element.evaluate((host) => {
      const root = host.shadowRoot;
      const dialog = root.querySelector('[data-testid="play-drawer"]');
      const active = root.activeElement;
      return Boolean(dialog && active && dialog.contains(active) && active.getClientRects().length > 0);
    });
    assert.equal(ok, true, `Menu drawer at 390px Tab press ${press + 1} stays on visible controls`);
  }
  await browserProof.waitForDrawerSettled(page, "play-drawer");
  const overflowMenu390 = await browserProof.measureTavolaOverflow(page);
  assert.equal(
    overflowMenu390.ok,
    true,
    `Menu drawer at 390px has no horizontal overflow: ${JSON.stringify(overflowMenu390)}`,
  );
  await page.keyboard.press("Escape");
  await playDrawer.waitFor({ state: "detached", timeout: 10_000 });
  assert.equal(
    await element.evaluate((host) => {
      const root = host.shadowRoot;
      return root.activeElement?.getAttribute("data-testid") === "menu-button";
    }),
    true,
    "Escape from Menu drawer at 390px restores focus to the Menu button",
  );

  // Menu > Records at 390px opens the Records subview with its section switch;
  // Back to the story returns to the play view without overflow.
  await menuButton390.click();
  await menuPanel390.waitFor({ state: "visible", timeout: 10_000 });
  await element.locator('[data-testid="menu-records"]').click();
  await element.locator('[data-testid="records-switch"]').waitFor({ state: "visible", timeout: 10_000 });
  await element.locator('[data-testid="records-world"]').click();
  await element.locator('[data-testid="campaign-world"]').waitFor({ state: "visible", timeout: 10_000 });
  const overflowRecords390 = await browserProof.measureTavolaOverflow(page);
  assert.equal(
    overflowRecords390.ok,
    true,
    `Records subview at 390px has no horizontal overflow: ${JSON.stringify(overflowRecords390)}`,
  );
  await element.locator('[data-testid="subview-back"]').click();
  await element.locator('[data-testid="play-turn"]').waitFor({ state: "visible", timeout: 15_000 });
  assert.equal(provider.totalCalls(), callsBeforeMenu390, "Menu navigation at 390px made no model calls");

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

  // Play notes default Off in this public release (0.4.0). Enable them through
  // the Look drawer for the turn notes checks below, then restore the default
  // Off state before the CP sub-flows run.
  await element.locator('[data-testid="look-button"]').click();
  await element.locator('[data-testid="play-drawer"]').waitFor({ state: "visible", timeout: 10_000 });
  await element.locator('[data-testid="playnotes-on"]').click();
  await page.keyboard.press("Escape");
  await element.locator('[data-testid="play-drawer"]').waitFor({ state: "detached", timeout: 10_000 });

  // Phone Notes control opens head turn notes in drawer with one mounted control.
  await element.locator('[data-testid="phone-notes-button"]').click();
  await element
    .locator('[data-testid="play-drawer"] [data-testid="turn-notes"]')
    .waitFor({ state: "visible", timeout: 10_000 });
  assert.equal(
    await element.locator('[data-testid="turn-notes"]').count(),
    1,
    "one Turn notes control on phone while notes drawer open",
  );
  const skipInNotes = await readSkipInertState(element);
  assert.equal(
    skipInNotes.allHaveInertAncestor && skipInNotes.activeInsideDrawer,
    true,
    "skip links inert during phone notes drawer",
  );
  await page.keyboard.press("Escape");
  await playDrawer.waitFor({ state: "detached", timeout: 10_000 });
  assert.equal(
    await element.evaluate((host) => host.shadowRoot.activeElement?.getAttribute("data-testid")),
    "phone-notes-button",
    "closing phone notes drawer restores focus to Notes trigger",
  );

  const setTheme = async (themeTestId) => {
    await element.locator('[data-testid="look-button"]').click();
    await playDrawer.waitFor({ state: "visible", timeout: 10_000 });
    await element.locator(`[data-testid="${themeTestId}"]`).click();
    await page.keyboard.press("Escape");
    await playDrawer.waitFor({ state: "detached", timeout: 10_000 });
    await page.mouse.move(2, 2);
    await page.evaluate(
      () =>
        new Promise((r) => {
          requestAnimationFrame(() => requestAnimationFrame(r));
        }),
    );
  };

  // Desktop 1440x900 shell fit in visible host area after focus and inner/outer scroll.
  await page.setViewportSize({ width: 1440, height: 900 });
  await browserProof.waitForViewportSettled(page, 1440, 900);
  await setTheme("theme-dark");
  const desktopFitInitial = await assertShellFit(page, "1440x900 Dark initial");
  await element.locator('[data-testid="here-now-bar"]').focus();
  await element.evaluate(
    () =>
      new Promise((r) => {
        requestAnimationFrame(() => requestAnimationFrame(r));
      }),
  );
  const fitAfterHereFocus = await assertShellFit(page, "1440x900 after here-now focus");
  await element.locator('[data-testid="composer-text"]').focus();
  await element.evaluate(
    () =>
      new Promise((r) => {
        requestAnimationFrame(() => requestAnimationFrame(r));
      }),
  );
  const fitAfterTextareaFocus = await assertShellFit(page, "1440x900 after composer focus");
  await element.evaluate((host) => {
    const root = host.shadowRoot;
    const sc = root.querySelector('[data-testid="story-scroll"]');
    sc.scrollTop = sc.scrollHeight;
    sc.dispatchEvent(new Event("scroll"));
  });
  await browserProof.waitForScrollSettled(page);
  const fitAfterInnerScrollBottom = await assertShellFit(page, "1440x900 after inner scroll to bottom");
  await element.evaluate((host) => {
    const root = host.shadowRoot;
    const sc = root.querySelector('[data-testid="story-scroll"]');
    sc.scrollTop = 0;
    sc.dispatchEvent(new Event("scroll"));
    let outer = host.parentElement;
    while (outer && outer !== document.body) {
      const st = getComputedStyle(outer);
      if (st.overflowY === "auto" || st.overflowY === "scroll") {
        outer.scrollTop = Math.max(0, outer.scrollTop + 24);
        break;
      }
      outer = outer.parentElement;
    }
  });
  await page.evaluate(
    () =>
      new Promise((r) => {
        requestAnimationFrame(() => requestAnimationFrame(r));
      }),
  );
  const fitAfterInnerAndOuterScroll = await assertShellFit(page, "1440x900 after inner and outer scroll");
  await captureOn(page, "cp3-live-1440-dark.png", ".play-ui", { block: "center" });
  const desktopFitAfterCapture = await assertShellFit(page, "1440x900 Dark after screenshot scroll");

  await setTheme("theme-light");
  const desktopFitLight = await assertShellFit(page, "1440x900 Light initial");
  // Light masthead hover check with pointer moved away: no stale grey box after leave.
  await page.mouse.move(2, 2);
  const mastBtnLoc = element.locator('[data-testid="masthead-here-button"]');
  let baseCampaignStyle;
  let previousBaseStyle;
  let stableBaseSamples = 0;
  await waitForCondition(
    async () => {
      const current = await mastBtnLoc.evaluate((btn) => ({
        bg: getComputedStyle(btn).backgroundColor,
        color: getComputedStyle(btn).color,
        hovered: btn.matches(":hover"),
      }));
      const settled =
        current.bg === previousBaseStyle?.bg &&
        current.color === previousBaseStyle?.color &&
        current.hovered === previousBaseStyle?.hovered;
      stableBaseSamples = settled ? stableBaseSamples + 1 : 0;
      previousBaseStyle = current;
      baseCampaignStyle = current;
      return stableBaseSamples >= 2;
    },
    5_000,
    "campaign button base colors settle after Light theme",
  );
  assert.equal(baseCampaignStyle.hovered, false, "campaign masthead button not hovered at (2,2)");
  assert.ok(
    baseCampaignStyle.bg === "rgba(0, 0, 0, 0)" || baseCampaignStyle.bg === "transparent",
    `campaign masthead button base background transparent in Light: ${baseCampaignStyle.bg}`,
  );
  await mastBtnLoc.hover();
  await page.evaluate(
    () =>
      new Promise((r) => {
        requestAnimationFrame(() => requestAnimationFrame(r));
      }),
  );
  const hoverCampaignStyle = await mastBtnLoc.evaluate((btn) => ({
    bg: getComputedStyle(btn).backgroundColor,
    hovered: btn.matches(":hover"),
  }));
  assert.equal(hoverCampaignStyle.hovered, true, "campaign button hover state active while pointer over it");
  await page.mouse.move(2, 2);
  let afterLeaveCampaignStyle;
  await waitForCondition(
    async () => {
      afterLeaveCampaignStyle = await mastBtnLoc.evaluate((btn) => ({
        bg: getComputedStyle(btn).backgroundColor,
        color: getComputedStyle(btn).color,
        hovered: btn.matches(":hover"),
      }));
      return (
        !afterLeaveCampaignStyle.hovered &&
        afterLeaveCampaignStyle.bg === baseCampaignStyle.bg &&
        afterLeaveCampaignStyle.color === baseCampaignStyle.color
      );
    },
    5_000,
    "campaign button hover clears and both colors return to exact base after pointer leave",
  );
  assert.equal(afterLeaveCampaignStyle.hovered, false, "campaign button :hover cleared after pointer left");

  const lookBtnLoc = element.locator('[data-testid="look-button"]');
  await page.mouse.move(2, 2);
  await page.evaluate(
    () =>
      new Promise((r) => {
        requestAnimationFrame(() => requestAnimationFrame(r));
      }),
  );
  const baseLookStyle = await lookBtnLoc.evaluate((btn) => ({
    bg: getComputedStyle(btn).backgroundColor,
    borderColor: getComputedStyle(btn).borderColor,
    color: getComputedStyle(btn).color,
  }));
  await lookBtnLoc.hover();
  await lookBtnLoc.evaluate(
    () =>
      new Promise((r) => {
        requestAnimationFrame(() => requestAnimationFrame(r));
      }),
  );
  await page.mouse.move(2, 2);
  await page.evaluate(
    () =>
      new Promise((r) => {
        requestAnimationFrame(() => requestAnimationFrame(r));
      }),
  );
  const afterLeaveLookStyle = await lookBtnLoc.evaluate((btn) => ({
    bg: getComputedStyle(btn).backgroundColor,
    borderColor: getComputedStyle(btn).borderColor,
    color: getComputedStyle(btn).color,
    hovered: btn.matches(":hover"),
  }));
  assert.equal(afterLeaveLookStyle.hovered, false, "Look button :hover cleared after leave");
  assert.equal(
    afterLeaveLookStyle.bg,
    baseLookStyle.bg,
    "Look button background returns to base after leave",
  );
  assert.equal(
    afterLeaveLookStyle.borderColor,
    baseLookStyle.borderColor,
    "Look button border returns to base after leave",
  );
  assert.equal(
    afterLeaveLookStyle.color,
    baseLookStyle.color,
    "Look button color returns to base after leave",
  );

  await captureOn(page, "cp3-live-1440-light.png", ".play-ui", { block: "center" });
  const desktopFitLightAfterCapture = await assertShellFit(page, "1440x900 Light after capture");
  await setTheme("theme-dark");

  // Phone 390x700 live reading prose proof: Ideas closed (tucked) and Ideas open.
  await page.setViewportSize({ width: 390, height: 700 });
  await browserProof.waitForViewportSettled(page, 390, 700);
  await browserProof.closeMobileSidebar(page);
  await ensurePhoneDockExpanded(page);
  assert.equal(
    await element.locator('[data-testid="page-bar"]').count(),
    0,
    "phone live view has no earlier page bar",
  );

  // Draft survives deliberate collapse and strip expansion; strip CTA reflects draft.
  await ensureIdeasClosed(page);
  const draftMarker = "Draft kept while reading the harbor.";
  const composerLoc = element.locator('[data-testid="composer-text"]');
  await composerLoc.fill(draftMarker);
  await element.locator('[data-testid="dock-collapse"]').click();
  await waitForCondition(
    async () => {
      const v = await phoneProseVisibility(page);
      return Boolean(v && v.tucked);
    },
    5_000,
    "Hide button tucks phone writing bar",
  );
  assert.equal(await composerLoc.inputValue(), draftMarker, "draft text preserved after phone dock collapse");
  assert.equal(
    (await element.locator('[data-testid="strip-cta"]').textContent()).trim(),
    "Continue",
    "strip CTA shows Continue for non-empty draft",
  );

  // Frame the story prose inside the scroller (the richest prose viewport of the chapter).
  const scrollToProse = () => frameRichProse(page);
  await scrollToProse();
  const ideasClosedTucked = await phoneProseVisibility(page);
  assert.equal(ideasClosedTucked.tucked, true, "tucked reading state has tucked class");
  assert.equal(ideasClosedTucked.ideasOpen, false, "Ideas closed in tucked reading state");
  assert.equal(ideasClosedTucked.composerSendVisible, false, "expanded Send hidden while tucked reading");
  assert.equal(
    ideasClosedTucked.dockStripWriteVisible,
    true,
    "dock strip Write/Continue bar visible while tucked",
  );
  assert.equal(ideasClosedTucked.scrollAboveDock, true, "story scroller sits above dock with no overlap");
  assert.equal(ideasClosedTucked.mastheadInVisibleHost, true, "masthead inside visible host while tucked");
  assert.equal(ideasClosedTucked.dockFootInVisibleHost, true, "dock footer inside visible host while tucked");
  assert.ok(
    ideasClosedTucked.visibleProsePx >= 220 &&
      ideasClosedTucked.visibleProsePx / ideasClosedTucked.lineHeightPx >= 6,
    `tucked phone shows useful minimum prose at 390x700: ${JSON.stringify(ideasClosedTucked)}`,
  );
  assert.equal(
    (await browserProof.measureTavolaOverflow(page)).ok,
    true,
    "tucked phone 390x700 has no horizontal overflow",
  );

  // Re-expand via strip Write/Continue: draft preserved and real composer usable.
  // Approved behavior (design item 4): the strip tap opens the bar to p=1,
  // shows Ideas (the Hide above fully lowered the bar, resetting the
  // player-closed flag), and focuses the Ideas toggle — never the textarea.
  await element.locator('[data-testid="dock-strip-write"]').click();
  await waitForCondition(
    async () => {
      const v = await phoneProseVisibility(page);
      return Boolean(v && !v.tucked);
    },
    5_000,
    "strip click expands phone dock",
  );
  assert.equal(await composerLoc.inputValue(), draftMarker, "draft text preserved after strip re-expansion");
  await waitForCondition(
    async () =>
      (await element.evaluate((host) => host.shadowRoot?.activeElement?.getAttribute("data-testid"))) ===
      "ideas-toggle",
    5_000,
    "strip click focuses the Ideas toggle, never the textarea",
  );
  // The strip tap already opened Ideas (the bar fully lowered on Hide, so the
  // player-closed flag was reset). Verify they are open rather than toggling.
  await waitForCondition(
    async () => {
      const v = await phoneProseVisibility(page);
      return Boolean(v && v.ideasOpen === true && !v.tucked);
    },
    5_000,
    "Ideas open in expanded phone dock after strip tap",
  );
  // Clearing the composer focuses the textarea, which collapses Ideas on
  // phone (approved behavior). Re-open them with the toggle for the prose
  // measurement below.
  await composerLoc.fill("");
  await element.locator('[data-testid="ideas-toggle"]').click();
  await waitForCondition(
    async () => {
      const v = await phoneProseVisibility(page);
      return Boolean(v && v.ideasOpen === true && !v.tucked);
    },
    5_000,
    "Ideas re-opened via toggle after textarea focus collapsed them",
  );
  await scrollToProse();
  const ideasOpenExpanded = await phoneProseVisibility(page);
  assert.equal(ideasOpenExpanded.ideasOpen, true, "Ideas open flag measured true");
  assert.equal(ideasOpenExpanded.tucked, false, "Ideas open state is expanded not tucked");
  assert.equal(ideasOpenExpanded.scrollAboveDock, true, "story scroller above dock with Ideas open");
  assert.equal(ideasOpenExpanded.mastheadInVisibleHost, true, "masthead inside visible host with Ideas open");
  assert.equal(
    ideasOpenExpanded.dockFootInVisibleHost,
    true,
    "dock footer inside visible host with Ideas open",
  );
  assert.ok(
    ideasOpenExpanded.visibleProsePx >= 110 &&
      ideasOpenExpanded.visibleProsePx / ideasOpenExpanded.lineHeightPx >= 3.5,
    `Ideas-open phone still shows useful minimum prose at 390x700: ${JSON.stringify(ideasOpenExpanded)}`,
  );
  assert.equal(
    (await browserProof.measureTavolaOverflow(page)).ok,
    true,
    "Ideas-open phone 390x700 has no horizontal overflow",
  );
  await captureOn(page, "cp3-live-390x700-ideas-open-dark.png", ".play-ui", {
    block: "nearest",
    mustBeVisible: ['[data-testid="ideas"]'],
  });
  assert.equal(
    (await phoneProseVisibility(page)).scrollAboveDock,
    true,
    "scroller still above dock after ideas capture",
  );

  // Close Ideas and collapse dock back to tucked reading for Dark/Light live screenshots.
  await element.locator('[data-testid="ideas-toggle"]').click();
  await waitForCondition(
    async () => !(await element.locator('[data-testid="ideas"]').evaluate((n) => n.open)),
    5_000,
    "Ideas closed again",
  );
  if (!(await phoneProseVisibility(page)).tucked) {
    await element.locator('[data-testid="dock-collapse"]').click();
    await waitForCondition(
      async () => (await phoneProseVisibility(page)).tucked,
      5_000,
      "dock tucked again after Ideas closed",
    );
  }
  await scrollToProse();
  await page.mouse.move(2, 2);
  const ideasClosedFinal = await phoneProseVisibility(page);
  assert.ok(
    ideasClosedFinal.visibleProsePx >= 220,
    "final tucked live view keeps generous visible prose before captures",
  );
  await captureOn(page, "cp3-live-390x700-dark.png", ".play-ui", { block: "nearest" });
  const tuckedAtDarkCapture = await phoneProseVisibility(page);
  assert.ok(
    tuckedAtDarkCapture.visibleProsePx >= 220,
    "390x700 Dark live capture frame has visible story prose",
  );

  await setTheme("theme-light");
  await scrollToProse();
  const tuckedLightState = await phoneProseVisibility(page);
  assert.ok(
    tuckedLightState.visibleProsePx >= 220 && tuckedLightState.tucked,
    "390x700 Light live view has visible prose with tucked dock",
  );
  await captureOn(page, "cp3-live-390x700-light.png", ".play-ui", { block: "nearest" });
  const tuckedAtLightCapture = await phoneProseVisibility(page);
  assert.ok(
    tuckedAtLightCapture.visibleProsePx >= 220,
    "390x700 Light live capture frame has visible story prose",
  );
  await setTheme("theme-dark");
  await page.setViewportSize({ width: 390, height: 844 });
  await browserProof.waitForViewportSettled(page, 390, 844);
  await browserProof.closeMobileSidebar(page);

  const shortPhoneProse = {
    ideasClosedTucked: ideasClosedFinal,
    ideasClosedMeasuredEarlier: ideasClosedTucked,
    ideasOpenExpanded,
    tuckedAtDarkCapture,
    tuckedAtLightCapture,
    phoneNotesSingleControl: true,
    skipLinksInertInDrawer: true,
  };
  const desktopShellFit = {
    initial: desktopFitInitial,
    afterHereFocus: fitAfterHereFocus,
    afterTextareaFocus: fitAfterTextareaFocus,
    afterInnerScrollBottom: fitAfterInnerScrollBottom,
    afterInnerAndOuterScroll: fitAfterInnerAndOuterScroll,
    afterDarkCapture: desktopFitAfterCapture,
    lightInitial: desktopFitLight,
    lightAfterCapture: desktopFitLightAfterCapture,
    mastheadHoverClear: {
      baseCampaignBg: baseCampaignStyle.bg,
      hoverCampaignBg: hoverCampaignStyle.bg,
      afterLeaveCampaignBg: afterLeaveCampaignStyle.bg,
      afterLeaveLookMatchesBase: afterLeaveLookStyle.bg === baseLookStyle.bg,
    },
  };

  // Earlier chapter page navigation, computed chapter announcement in reduced motion,
  // per-turn Here & Now on earlier pages, and head preservation.
  const finiteResult = finiteFixture;
  assert.ok(
    finiteResult?.campaignId && finiteResult?.campaignTitle,
    "finite-lines fixture campaign available",
  );
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.evaluate(
    () =>
      new Promise((r) => {
        requestAnimationFrame(() => requestAnimationFrame(r));
      }),
  );
  await openActiveCampaign(page, finiteResult.campaignId);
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

  // Restore the public default: Play notes Off (0.4.0 default) before the CP
  // sub-flows run, so CP6 sees the public default state.
  await element.locator('[data-testid="look-button"]').click();
  await element.locator('[data-testid="play-drawer"]').waitFor({ state: "visible", timeout: 10_000 });
  await element.locator('[data-testid="playnotes-off"]').click();
  await page.keyboard.press("Escape");
  await element.locator('[data-testid="play-drawer"]').waitFor({ state: "detached", timeout: 10_000 });

  // F6: real earlier page shows An earlier page with enabled Back to where I was.
  assert.equal(
    await element.locator('[data-testid="page-bar"]').count(),
    1,
    "earlier page bar present on selected earlier page",
  );
  assert.ok(
    ((await element.locator('[data-testid="page-bar-where"]').textContent()) ?? "").includes(
      "An earlier page",
    ),
    "page bar labels An earlier page",
  );
  assert.equal(
    await element.locator('[data-testid="page-present"]').isEnabled(),
    true,
    "Back to where I was enabled on real earlier page",
  );

  // F7: browser Copy and Save as text on an earlier page.
  const earlierTurnResponse = await ctx.api(
    `/api/tavola/campaigns/${encodeURIComponent(finiteResult.campaignId)}/turns/${encodeURIComponent(earlierTurnId)}`,
  );
  assert.equal(earlierTurnResponse.status, 200, "earlier turn GET status for copy verification");
  const earlierTurnData = earlierTurnResponse.json?.turn;
  assert.ok(earlierTurnData?.prose && earlierTurnData.prose.length > 20, "earlier turn has stored prose");
  const proseSnippet = earlierTurnData.prose.slice(0, 32);
  await earlierArticle.locator('button[title="Copy turn as text"]').click();
  await waitForCondition(
    async () => (await readClipboardText(page)).includes(proseSnippet),
    5_000,
    "browser Copy on earlier page turn copies that turn's stored prose",
  );
  assert.ok(
    (await readClipboardText(page)).includes(earlierTurnData.stateAfter.scene.location),
    "earlier copy has its own location",
  );

  await element.locator('[data-testid="story-so-far-button"]').click();
  await element.locator('[data-testid="story-so-far-panel"]').waitFor({ state: "visible", timeout: 10_000 });
  await page.evaluate(() => navigator.clipboard.writeText("STALE_EARLIER_SENTINEL"));
  await element.locator('[data-testid="copy-chapter-button"]').click();
  await waitForCondition(
    async () => (await readClipboardText(page)).includes(proseSnippet),
    5_000,
    "Save as text Copy this chapter on earlier page copies earlier chapter prose",
  );
  const earlierDlPromise = page.waitForEvent("download", { timeout: 10_000 });
  await element.locator('[data-testid="export-chapter-button"]').click();
  const earlierDl = await earlierDlPromise;
  const earlierDlPath = await earlierDl.path();
  assert.ok(earlierDlPath, "earlier chapter download path present");
  assert.ok(
    (await readFile(earlierDlPath, "utf8")).includes(proseSnippet),
    "earlier page saved .md file contains that earlier chapter's prose",
  );
  await page.keyboard.press("Escape");
  await playDrawer.waitFor({ state: "detached", timeout: 10_000 });
  const earlierExportVerified = true;

  await captureOn(page, "cp3-earlier-page-1440-dark.png", ".play-ui", { block: "center" });
  await page.setViewportSize({ width: 390, height: 700 });
  await browserProof.waitForViewportSettled(page, 390, 700);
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
  await browserProof.waitForViewportSettled(page, 1440, 900);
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
    shortPhoneProse,
    desktopShellFit,
    earlierExportVerified,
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
    // Register the persistent zoom context with the browser registry so
    // failure capture (DOM, tails, trace) and the watchdog force-close cover
    // it. It is a separate chromium.launchPersistentContext browser, not a
    // context of ctx.browser; closing the registered context closes that
    // browser, so a watchdog timeout leaves no orphan zoom browser behind.
    // Pages the context opens later are registered via its page event.
    const zoomEntry = ctx.browserRegistry.register(zoomContext, zoomPage, "responsive-zoom-200pct");
    await ctx.browserRegistry.startTracing(zoomEntry);
    await zoomPage.goto(`${ctx.engineBase}/`, { waitUntil: "domcontentloaded", timeout: 60_000 });
    await browserProof.dismissOnboarding(zoomPage);
    await zoomPage.evaluate(
      () =>
        new Promise((r) => {
          requestAnimationFrame(() => requestAnimationFrame(r));
        }),
    );
    await browserProof.dismissReleaseAnnouncement(zoomPage);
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
    const openedBaselineZoom = await browserProof.openCampaignViaUi(zoomPage, storyCampaignId);
    assert.equal(openedBaselineZoom.screen, "play", "baseline story campaign opens in Play at 100%");
    await browserProof.closeMobileSidebar(zoomPage);
    await zoomPage.setViewportSize({ width: 390, height: 844 });
    await browserProof.waitForViewportSettled(zoomPage, 390, 844);
    await browserProof.closeMobileSidebar(zoomPage);
    await ensurePhoneDockExpanded(zoomPage);
    await ensureLiveInstantRevealed(zoomPage);
    const baselineFonts = await readComputedFonts(zoomPage);
    assert.ok(
      baselineFonts.prosePx && baselineFonts.prosePx > 0,
      "baseline computed prose font size measured",
    );
    assert.ok(baselineFonts.sendPx && baselineFonts.sendPx > 0, "baseline computed Send font size measured");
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
    const zoomShellElement = zoomPage.locator("marinara-capability-tavola").first();
    // If the play view auto-opened after reload, leave through Menu > All campaigns.
    const menuButton = zoomShellElement.locator('[data-testid="menu-button"]');
    if (await menuButton.isVisible().catch(() => false)) {
      await menuButton.click();
      const allCampaigns = zoomShellElement.locator('[data-testid="menu-campaigns"]');
      await allCampaigns.waitFor({ state: "visible", timeout: 15_000 });
      await allCampaigns.click();
    }
    await browserProof.waitForList(zoomPage);
    await browserProof.closeMobileSidebar(zoomPage);
    const rootFontSize = await zoomPage.evaluate(() => getComputedStyle(document.documentElement).fontSize);
    assert.equal(rootFontSize, "34px", "200% host text size sets the root font size to 34px");
    const opened = await browserProof.openCampaignViaUi(zoomPage, storyCampaignId);
    assert.equal(opened.screen, "play", "story campaign opens in Play at 200% text");
    await browserProof.closeMobileSidebar(zoomPage);
    await zoomPage.setViewportSize({ width: 390, height: 844 });
    await browserProof.waitForViewportSettled(zoomPage, 390, 844);
    await browserProof.closeMobileSidebar(zoomPage);
    await ensurePhoneDockExpanded(zoomPage);
    const zoomFonts = await readComputedFonts(zoomPage);
    const ratioOf = (after, before) => Math.round((after / before) * 1000) / 1000;
    const fontScaleRatios = {
      prose: ratioOf(zoomFonts.prosePx, baselineFonts.prosePx),
      send: ratioOf(zoomFonts.sendPx, baselineFonts.sendPx),
      input: ratioOf(zoomFonts.inputPx, baselineFonts.inputPx),
      lookBtn: ratioOf(zoomFonts.lookBtnPx, baselineFonts.lookBtnPx),
    };
    for (const [key, ratio] of Object.entries(fontScaleRatios)) {
      const beforePx = {
        prose: baselineFonts.prosePx,
        send: baselineFonts.sendPx,
        input: baselineFonts.inputPx,
        lookBtn: baselineFonts.lookBtnPx,
      }[key];
      const afterPx = {
        prose: zoomFonts.prosePx,
        send: zoomFonts.sendPx,
        input: zoomFonts.inputPx,
        lookBtn: zoomFonts.lookBtnPx,
      }[key];
      assert.ok(
        ratio >= 1.95 && ratio <= 2.05,
        `200% root font scales ${key} ~2x: ratio ${ratio} (${beforePx}px -> ${afterPx}px)`,
      );
    }
    const overflowAt200Expanded = await browserProof.measureTavolaOverflow(zoomPage);
    assert.equal(
      overflowAt200Expanded.ok,
      true,
      `200% expanded no overflow: ${JSON.stringify(overflowAt200Expanded)}`,
    );

    // The Menu drawer and the Records subview stay inside the viewport at 200%
    // text on a 390px phone.
    const zoomShell = zoomPage.locator("marinara-capability-tavola").first();
    const zoomMenuButton = zoomShell.locator('[data-testid="menu-button"]');
    await zoomMenuButton.click();
    const zoomMenuPanel = zoomShell.locator('[data-testid="menu-panel"]');
    await zoomMenuPanel.waitFor({ state: "visible", timeout: 10_000 });
    await browserProof.waitForDrawerSettled(zoomPage, "play-drawer");
    const overflowAt200Menu = await browserProof.measureTavolaOverflow(zoomPage);
    assert.equal(
      overflowAt200Menu.ok,
      true,
      `200% Menu drawer no overflow: ${JSON.stringify(overflowAt200Menu)}`,
    );
    await zoomShell.locator('[data-testid="menu-records"]').click();
    await zoomShell.locator('[data-testid="records-switch"]').waitFor({ state: "visible", timeout: 10_000 });
    const overflowAt200Records = await browserProof.measureTavolaOverflow(zoomPage);
    assert.equal(
      overflowAt200Records.ok,
      true,
      `200% Records subview no overflow: ${JSON.stringify(overflowAt200Records)}`,
    );
    await zoomShell.locator('[data-testid="subview-back"]').click();
    await zoomShell.locator('[data-testid="play-turn"]').waitFor({ state: "visible", timeout: 15_000 });

    const zoomCheck = await inspectPlayScreen(zoomPage, "Play at 200% text and 390 CSS px");
    await captureOn(zoomPage, "final-390-zoom200-play.png", '[data-testid="composer"]', {
      block: "end",
      mustBeVisible: ['[data-testid="composer-send"]'],
    });

    // Tucked phone reading state at 200% also scales prose and has no overflow.
    if (!(await phoneProseVisibility(zoomPage)).tucked) {
      await zoomPage
        .locator("marinara-capability-tavola")
        .first()
        .locator('[data-testid="dock-collapse"]')
        .click();
      await waitForCondition(
        async () => (await phoneProseVisibility(zoomPage)).tucked,
        5_000,
        "200% dock tucked for reading capture",
      );
    }
    await frameRichProse(zoomPage);
    const readingAt200 = await phoneProseVisibility(zoomPage);
    const overflowAt200Tucked = await browserProof.measureTavolaOverflow(zoomPage);
    assert.equal(
      overflowAt200Tucked.ok,
      true,
      `200% tucked no overflow: ${JSON.stringify(overflowAt200Tucked)}`,
    );
    assert.ok(
      readingAt200.visibleProsePx >= 90,
      `200% tucked reading still shows story prose: ${JSON.stringify(readingAt200)}`,
    );
    const tuckedFonts200 = await readComputedFonts(zoomPage);
    assert.ok(
      tuckedFonts200.prosePx / baselineFonts.prosePx >= 1.95 &&
        tuckedFonts200.prosePx / baselineFonts.prosePx <= 2.05,
      `200% tucked prose computed font size is ~2x baseline: ${tuckedFonts200.prosePx} vs ${baselineFonts.prosePx}`,
    );
    await captureOn(zoomPage, "cp3-zoom200-reading-390.png", ".play-ui", { block: "nearest" });

    await zoomPage.setViewportSize({ width: 1440, height: 900 });
    await browserProof.waitForViewportSettled(zoomPage, 1440, 900);
    const desktopTurnContainmentAt200 = await zoomPage.evaluate(() => {
      const host = document.querySelector("marinara-capability-tavola");
      const root = host?.shadowRoot;
      const scroller = root?.querySelector('[data-testid="story-scroll"]');
      const article = root?.querySelector("article.turn.is-current");
      if (!host || !root || !scroller || !article) {
        return { ok: false, error: "200% desktop current Turn or story scroller is missing" };
      }
      scroller.scrollLeft = 0;
      const scrollerRect = scroller.getBoundingClientRect();
      const notes = article.querySelector(":scope > .turn-notes");
      const notesRect = notes?.getBoundingClientRect();
      const controlsOutside = Array.from(
        article.querySelectorAll("button, textarea, input, select, summary, a[href]"),
      ).flatMap((control) => {
        const rect = control.getBoundingClientRect();
        if (
          (rect.width === 0 && rect.height === 0) ||
          (rect.left >= scrollerRect.left - 1 && rect.right <= scrollerRect.right + 1)
        ) {
          return [];
        }
        return [
          {
            name: (control.getAttribute("aria-label") ?? control.textContent ?? "")
              .trim()
              .replace(/\s+/gu, " ")
              .slice(0, 80),
            left: rect.left,
            right: rect.right,
          },
        ];
      });
      const result = {
        rootFontSize: getComputedStyle(document.documentElement).fontSize,
        viewportWidth: window.innerWidth,
        documentScrollWidth: document.documentElement.scrollWidth,
        hostClientWidth: host.clientWidth,
        hostScrollWidth: host.scrollWidth,
        scrollerClientWidth: scroller.clientWidth,
        scrollerScrollWidth: scroller.scrollWidth,
        scrollerLeft: scrollerRect.left,
        scrollerRight: scrollerRect.right,
        notesDisplay: notes ? getComputedStyle(notes).display : null,
        notesLeft: notesRect?.left ?? null,
        notesRight: notesRect?.right ?? null,
        articleClientWidth: article.clientWidth,
        articleScrollWidth: article.scrollWidth,
        controlsOutside,
      };
      return {
        ...result,
        ok:
          result.rootFontSize === "34px" &&
          result.notesDisplay === "block" &&
          result.documentScrollWidth <= result.viewportWidth + 1 &&
          result.hostScrollWidth <= result.hostClientWidth + 1 &&
          result.scrollerScrollWidth <= result.scrollerClientWidth + 1 &&
          result.notesLeft >= result.scrollerLeft - 1 &&
          result.notesRight <= result.scrollerRight + 1 &&
          result.controlsOutside.length === 0,
      };
    });
    assert.equal(
      desktopTurnContainmentAt200.ok,
      true,
      `200% desktop Turn content stays inside the story scroller: ${JSON.stringify(desktopTurnContainmentAt200)}`,
    );

    zoom = {
      hostFontSizeBefore,
      rootFontSize,
      baselineFonts,
      zoomFonts,
      tuckedFonts200,
      fontScaleRatios,
      overflowAt200Expanded,
      overflowAt200Tucked,
      desktopTurnContainmentAt200,
      readingAt200,
      ...zoomCheck,
    };
  } finally {
    if (zoomContext) await zoomContext.close().catch(() => undefined);
    await rm(profileDir, { recursive: true, force: true }).catch(() => undefined);
  }

  // Record high-level required assertion outcomes. Each ID corresponds to a
  // major proof area verified by the assertions above; reaching this point
  // means every node:assert check in that area passed. The former nested
  // proofs (look-turn follow, touch focus, CP4 lines, CP6, CP7, CP8) are now
  // independently selectable steps with their own manifests and fixtures.
  ctx.assertions?.record("responsive.phone_bar", "pass");
  ctx.assertions?.record("responsive.visual_shell", "pass");

  return {
    summary:
      "One Play screen at 390 CSS px and at 200% host text size had no horizontal overflow and computed Tavola prose/control font sizes scaled ~2x with host root font size. At 200% desktop width, margin notes and every current turn control stayed inside the story scroller. Primary controls had labels, Try was removed, and collapsed Ideas activation, radio selection, and text entry worked by keyboard in both states. Live 390x700 phone reading showed useful prose minimums with Ideas closed (tucked) and open, preserved drafts across collapse/expand, kept masthead and dock footer inside visible host bounds after focus and scroll, and showed no stale Light masthead hover box. The phone action bar proof verified real-wheel monotonic gradual p at 390x700 and 390x600, the 56px release, Hide/re-arm, the strip-tap Ideas lifecycle, and sign labels. Earlier-page navigation verified chapter rail browsing with zero line or head writes, per-turn Here & Now on earlier pages, Copy and Save-as-text on an earlier page, and Back to where I was returning to live.",
    viewport: { width: 390, height: 844 },
    normal,
    zoom,
    cp3: cp3Evidence,
    phoneBar: phoneBarProof,
    screenshotChecks,
    screenshots,
  };
}
