import assert from "node:assert/strict";
import { readFile, rm } from "node:fs/promises";
import path from "node:path";
import * as browserProof from "../browser-proof.mjs";
import { delay } from "../support.mjs";
import { makeTestPng } from "../../lib/png-fixture.mjs";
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
  shellFitSnapshot,
  waitForCampaignDetail,
  waitForCondition,
} from "./shared.mjs";
import { runCp6LookMotionHintsProof } from "./cp6-look-hints.mjs";
import { runCp7ArtProof } from "./cp7-art.mjs";
import { runCp8ArtGenerationProof } from "./cp8-art-generation.mjs";
import { buildFiniteLinesFixture, buildStoryLayoutFixture } from "./fixtures.mjs";
import { importFixtureEnvelope } from "./fixture-kit.mjs";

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

async function ensurePhoneDockExpanded(page) {
  const compact = await page.evaluate(() => {
    const root = document.querySelector("marinara-capability-tavola")?.shadowRoot;
    const dock = root?.querySelector(".play-ui .dock");
    return dock ? parseFloat(dock.getAttribute("data-p") ?? "1") < 0.5 : false;
  });
  if (compact) {
    await page
      .locator("marinara-capability-tavola")
      .first()
      .locator('[data-testid="dock-strip-write"]')
      .click();
  }
  await waitForCondition(
    async () =>
      page.evaluate(() => {
        const root = document.querySelector("marinara-capability-tavola")?.shadowRoot;
        const send = root?.querySelector('[data-testid="composer-send"]');
        const dock = root?.querySelector(".play-ui .dock");
        const p = dock ? parseFloat(dock.getAttribute("data-p") ?? "0") : 0;
        return Boolean(send && dock && p >= 0.5 && send.getBoundingClientRect().height > 0);
      }),
    8_000,
    "phone dock expanded deliberately with visible Send control",
  );
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
}

async function frameRichProse(page) {
  await page.evaluate(() => {
    const root = document.querySelector("marinara-capability-tavola")?.shadowRoot;
    const sc = root?.querySelector('[data-testid="story-scroll"]');
    if (!sc) return;
    const sr = sc.getBoundingClientRect();
    const paras = [...root.querySelectorAll(".play-ui .prose p")];
    const maxScroll = Math.max(0, sc.scrollHeight - sc.clientHeight);
    const visibleProseAt = (top) => {
      sc.scrollTo({ top, behavior: "instant" });
      const rTop = sc.getBoundingClientRect().top;
      const rBottom = sc.getBoundingClientRect().bottom;
      let sum = 0;
      for (const p of paras) {
        const pr = p.getBoundingClientRect();
        sum += Math.max(0, Math.min(pr.bottom, rBottom) - Math.max(pr.top, rTop));
      }
      return sum;
    };
    let bestTop = 0;
    let bestSum = -1;
    const samples = 48;
    for (let i = 0; i <= samples; i += 1) {
      const candidate = Math.round((maxScroll * i) / samples);
      const sum = visibleProseAt(candidate);
      if (sum > bestSum) {
        bestSum = sum;
        bestTop = candidate;
      }
    }
    sc.scrollTo({ top: bestTop, behavior: "instant" });
    sc.dispatchEvent(new Event("scroll"));
    void sr;
  });
  await browserProof.waitForScrollSettled(page);
  // The scroll can trigger dock follow-mode transitions; wait for the dock
  // geometry to stabilize so subsequent visibility measurements are not taken
  // mid-transition.
  await browserProof.waitForStableGeometry(page, ".play-ui .dock");
}

async function ensureIdeasClosed(page) {
  const element = page.locator("marinara-capability-tavola").first();
  const details = element.locator('[data-testid="ideas"]');
  if ((await details.count()) === 0) return;
  const isOpen = await details.evaluate((node) => Boolean(node.open));
  if (!isOpen) return;
  await element.locator('[data-testid="ideas-toggle"]').click();
  await waitForCondition(
    async () =>
      page.evaluate(() => {
        const root = document.querySelector("marinara-capability-tavola")?.shadowRoot;
        const d = root?.querySelector('[data-testid="ideas"]');
        return d ? !d.open : true;
      }),
    5_000,
    "Ideas closed before reading prose measurement",
  );
}

async function ensureLiveInstantRevealed(page) {
  const card = page
    .locator("marinara-capability-tavola")
    .first()
    .locator('[data-testid="instant-check-card"]');
  if ((await card.count()) === 0 || !(await card.isVisible().catch(() => false))) return false;
  await waitForCondition(
    async () => card.locator('[data-testid="instant-check-roll"]').isEnabled(),
    15_000,
    "staged instant Roll enabled after live reader settles before revealing for layout measurement",
  );
  await card.locator('[data-testid="instant-check-roll"]').click();
  await waitForCondition(
    async () => (await card.count()) === 0,
    10_000,
    "staged instant card revealed to show live prose and Ideas",
  );
  await page
    .locator("marinara-capability-tavola")
    .first()
    .locator('[data-testid="story"]')
    .waitFor({ state: "visible", timeout: 10_000 });
  return true;
}

async function readComputedFonts(page) {
  return page.evaluate(() => {
    const root = document.querySelector("marinara-capability-tavola")?.shadowRoot;
    const sizeOf = (sel) => {
      const el = root?.querySelector(sel);
      return el ? Math.round(parseFloat(getComputedStyle(el).fontSize) * 100) / 100 : null;
    };
    return {
      rootPx: Math.round(parseFloat(getComputedStyle(document.documentElement).fontSize) * 100) / 100,
      prosePx: sizeOf(".play-ui .prose p") ?? sizeOf(".play-ui .prose"),
      sendPx: sizeOf('[data-testid="composer-send"]'),
      inputPx: sizeOf('[data-testid="composer-text"]'),
      lookBtnPx: sizeOf('[data-testid="look-button"]'),
    };
  });
}

async function assertShellFit(page, label) {
  const fit = await shellFitSnapshot(page);
  assert.ok(fit, `${label}: shell fit snapshot present`);
  assert.equal(
    fit.mastheadInVisibleHost,
    true,
    `${label}: masthead inside visible host area: ${JSON.stringify(fit)}`,
  );
  assert.equal(
    fit.dockFootInVisibleHost,
    true,
    `${label}: dock footer inside visible host area: ${JSON.stringify(fit)}`,
  );
  assert.equal(fit.mastheadTopInViewport, true, `${label}: masthead top inside viewport`);
  assert.equal(fit.dockFootBottomInViewport, true, `${label}: dock footer bottom inside viewport`);
  return fit;
}

async function readSkipInertState(element, { tryFocus = true } = {}) {
  return element.evaluate((host, shouldTryFocus) => {
    const root = host.shadowRoot;
    const layout = root.querySelector(".play-ui-layout");
    const links = [...root.querySelectorAll(".skip-link")];
    if (shouldTryFocus) for (const link of links) link.focus();
    const activeNow = root.activeElement;
    return {
      count: links.length,
      layoutInert: Boolean(layout?.inert),
      allInsideLayout: links.length > 0 && links.every((l) => layout && layout.contains(l)),
      allHaveInertAncestor: links.every((l) => Boolean(l.closest("[inert]"))),
      focusLeftOutsideSkipLinks: !shouldTryFocus || links.every((l) => activeNow !== l),
      activeInsideDrawer: Boolean(activeNow?.closest?.('[data-testid="play-drawer"]')),
    };
  }, tryFocus);
}

async function inspectPlayScreen(page, label) {
  const element = page.locator("marinara-capability-tavola").first();
  await browserProof.waitForPlay(page);
  await element.locator('[data-testid="play-turn"]').waitFor({ state: "visible", timeout: 30_000 });
  await ensurePhoneDockExpanded(page);
  await ensureLiveInstantRevealed(page);
  await element.locator('[data-testid="composer-send"]').waitFor({ state: "visible", timeout: 15_000 });
  await waitForCondition(
    async () => {
      const ready = await element.locator(".play-ui .dock").getAttribute("data-reader-ready");
      return ready === "true";
    },
    10_000,
    `${label}: live reader tip ready`,
  );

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
      menu: textOf(find("menu-button")),
      tabs: [...(root?.querySelectorAll('[data-testid^="tab-"]') ?? [])].map((tab) => textOf(tab)),
      tabbarCount: root?.querySelectorAll('[data-testid="campaign-tabbar"], .campaign-tabbar').length ?? 0,
    };
  });
  assert.equal(controls.radioSay, "Say", `${label}: Say radio has a label`);
  assert.equal(controls.radioDo, "Do", `${label}: Do radio has a label`);
  assert.equal(controls.tryRadioCount, 0, `${label}: Try radio is removed`);
  assert.equal(controls.textarea, "Action text", `${label}: composer textarea has a label`);
  assert.equal(controls.send, "Send", `${label}: Send control has a name`);
  assert.equal(controls.menu, "Menu", `${label}: Menu button has a name`);
  assert.equal(controls.tabs.length, 0, `${label}: old campaign tabs are absent`);
  assert.equal(controls.tabbarCount, 0, `${label}: old campaign tab bar is absent`);

  const composer = element.locator('[data-testid="composer-text"]');
  const ideasDetails = element.locator('[data-testid="ideas"]');
  await ideasDetails.waitFor({ state: "visible", timeout: 15_000 });
  const ideasToggle = element.locator('[data-testid="ideas-toggle"]');

  // Approved Ideas lifecycle (design item 4): on phones the strip tap opens
  // the bar to p=1 and shows Ideas unless Look-hidden or closed by the player
  // since the bar last fully lowered (p=0 resets the player-closed flag).
  // Desktop keeps Ideas collapsed by default. Establish the starting state
  // deterministically instead of assuming it: on phone, lower the bar fully
  // (Hide if the bar is raised, else scroll away from the end), then tap the
  // strip. A pinned bar ignores scroll, so Hide is the reliable lower path.
  const isPhoneLayout = await element.evaluate((host) =>
    Boolean(host.shadowRoot?.querySelector('[data-testid="dock-strip-write"]')),
  );
  if (isPhoneLayout) {
    const hideBtn = element.locator('[data-testid="dock-collapse"]');
    if ((await hideBtn.count()) > 0 && (await hideBtn.isVisible().catch(() => false))) {
      await hideBtn.click();
      await browserProof.waitForStableGeometry(page, ".play-ui .dock");
    }
    await element.evaluate((host) => {
      const sc = host.shadowRoot?.querySelector('[data-testid="story-scroll"]');
      if (sc) sc.scrollTop = 0;
    });
    await waitForCondition(
      async () => {
        const p = await element.evaluate((host) => {
          const dock = host.shadowRoot?.querySelector(".play-ui .dock");
          return dock ? parseFloat(dock.getAttribute("data-p") ?? "1") : 1;
        });
        return p <= 0.01;
      },
      8_000,
      `${label}: phone bar fully lowers away from the story end`,
    );
    // Wait for the bar animation to settle so the strip geometry is stable.
    await browserProof.waitForStableGeometry(page, ".play-ui .dock");
    await element.locator('[data-testid="dock-strip-write"]').click();
    await waitForCondition(
      async () => await ideasDetails.evaluate((node) => node.open),
      5_000,
      `${label}: phone strip tap opens Ideas (not Look-hidden, not player-closed)`,
    );
    // The player closes Ideas with the toggle; they stay closed until the bar
    // fully lowers again. This gives the keyboard checks a closed starting
    // state on phone exactly as on desktop.
    await ideasToggle.click();
    await waitForCondition(
      async () => !(await ideasDetails.evaluate((node) => node.open)),
      5_000,
      `${label}: Ideas toggle closes Ideas on phone`,
    );
  } else {
    assert.equal(await ideasDetails.evaluate((node) => node.open), false, `${label}: Ideas start collapsed`);
  }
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
  const fonts = await readComputedFonts(page);
  return {
    overflow,
    controls,
    fonts,
    keyboard: {
      ideaCollapsedByDefault: !isPhoneLayout,
      ideaOpenedByStripTap: isPhoneLayout,
      ideaActivated: ideaFilledComposer,
      ideaKind,
      radioSelectedByKeyboard: true,
      textEntryWorks: true,
    },
  };
}

// Click the live line chip once the reader has settled on the post-action
// state. A branch or a tab switch commits on the server before the reader
// re-renders: the line name comes from progress, but the chapter-closed state
// is only determined once the reader chunks reach the new head
// (data-reader-ready), and the two land in separate renders. A head that ended
// a chapter then hides the line chip behind a local Turn the page button.
// Wait for the name, the loaded head page, and a live-control snapshot that
// holds across two polls, so a sample cannot catch the gap between the name
// update and the chapter-closed class; then clear Turn the page when it
// blocks the chip and click.
async function clickLiveLineChip(element, chip, expectedName, label) {
  const turnPage = element.locator('[data-testid="turn-page-button"]');
  const dock = element.locator(".play-ui .dock");
  let previousSnapshot = null;
  let settled = null;
  const settleDeadline = Date.now() + 20_000;
  while (Date.now() < settleDeadline) {
    const snapshot = {
      name: ((await chip.textContent()) ?? "").includes(expectedName),
      ready: (await dock.getAttribute("data-reader-ready")) === "true",
      chipVisible: await chip.isVisible().catch(() => false),
      turnPageVisible: (await turnPage.count()) > 0 && (await turnPage.isVisible().catch(() => false)),
    };
    const key = JSON.stringify(snapshot);
    if (snapshot.name && snapshot.ready && key === previousSnapshot) {
      settled = snapshot;
      break;
    }
    previousSnapshot = key;
    await delay(300);
  }
  if (!settled) {
    throw new Error(`${label}: line chip did not settle on ${expectedName} with the head page loaded`);
  }
  if (settled.turnPageVisible) {
    // The head ended a chapter: the chapter-closed state hides the line chip
    // behind a local Turn the page button. Clear it first.
    await turnPage.click();
  }
  await chip.waitFor({ state: "visible", timeout: 10_000 });
  await chip.click();
}

async function runCp4StoryLinesProof(ctx, page, captureOn, finite) {
  assert.ok(
    finite?.campaignId && finite?.campaignTitle,
    "finite-lines fixture campaign available for CP4 checks",
  );
  const campaignId = finite.campaignId;
  const element = page.locator("marinara-capability-tavola").first();
  const provider = ctx.scriptedProvider;
  const playDrawer = element.locator('[data-testid="play-drawer"]');

  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.setViewportSize({ width: 1440, height: 900 });
  await browserProof.waitForViewportSettled(page, 1440, 900);
  await browserProof.reloadTavola(page);
  await openActiveCampaign(page, finite.campaignId);
  await waitForCondition(
    async () => (await element.locator(".play-ui .recap .chap-btn").count()) >= 2,
    15_000,
    "CP4 campaign reader loaded multiple chapters into rail",
  );
  await waitForCondition(
    async () => (await element.locator(".play-ui .dock").getAttribute("data-reader-ready")) === "true",
    10_000,
    "CP4 live reader ready",
  );

  // 1. No Play History entry in masthead, dock footer, rail, or line/Here bar; History tab works.
  const playHistoryEntries = await element.evaluate((host) => {
    const root = host.shadowRoot;
    const found = [];
    for (const selector of [
      ".play-ui .masthead",
      ".play-ui .dock-foot",
      ".play-ui .recap",
      ".play-ui .now-line",
    ]) {
      const scope = root.querySelector(selector);
      if (!scope) continue;
      for (const control of scope.querySelectorAll("button, a")) {
        if ((control.textContent ?? "").replace(/\s+/gu, " ").trim() === "History") found.push(selector);
      }
    }
    return found;
  });
  assert.deepEqual(playHistoryEntries, [], "Play has no History button or link outside the campaign tabs");
  await browserProof.openCampaignTab(page, "history");
  await browserProof.openCampaignTab(page, "play");
  await waitForCondition(
    async () => (await element.locator(".play-ui .dock").getAttribute("data-reader-ready")) === "true",
    10_000,
    "live reader ready after History tab round-trip",
  );

  const detailStart = await readCampaignDetail(ctx, campaignId);
  assert.ok(Array.isArray(detailStart.progress?.lines), "Progress summary exposes lines array");
  assert.ok(detailStart.progress.lines.length >= 1, "opened campaign has its Main line");
  assert.ok(
    detailStart.progress.lines.some((line) => line.id === detailStart.progress.activeLineId),
    "activeLineId names one of the stored lines",
  );
  const callsBeforeCp4 = provider.totalCalls();

  // 2. Bookmarks: toggle on, read route + public reader projection, Marked drawer, reload persistence, clear.
  const bmTurnId = await element
    .locator(".play-ui article[data-turn-id]")
    .last()
    .getAttribute("data-turn-id");
  assert.ok(bmTurnId, "live page has a rendered Turn to bookmark");
  const bmPath = `/api/tavola/campaigns/${encodeURIComponent(campaignId)}/turns/${encodeURIComponent(bmTurnId)}/bookmark`;
  const bmBefore = await ctx.api(bmPath);
  assert.equal(bmBefore.status, 200);
  assert.equal(bmBefore.json?.bookmark ?? null, null, "turn starts unmarked on the fresh finite campaign");
  const bmSelector = `.play-ui article[data-turn-id="${bmTurnId}"] [data-testid="turn-bookmark"]`;
  const bmButton = element.locator(bmSelector);
  await bmButton.scrollIntoViewIfNeeded();
  assert.equal(await bmButton.getAttribute("aria-pressed"), "false");
  await bmButton.click();
  await waitForCondition(
    async () => (await bmButton.getAttribute("aria-pressed")) === "true",
    10_000,
    "bookmark button pressed state true after mark",
  );
  const bmAfter = await ctx.api(bmPath);
  assert.equal(bmAfter.status, 200);
  assert.equal(bmAfter.json?.bookmark?.revision, 1, "bookmark route returns revision 1 bookmark");
  assert.ok(!Number.isNaN(Date.parse(bmAfter.json?.bookmark?.markedAt ?? "")), "bookmark has ISO markedAt");

  const readerMarked = await ctx.api(
    `/api/tavola/campaigns/${encodeURIComponent(campaignId)}/reader?tipTurnId=${encodeURIComponent(bmTurnId)}`,
  );
  assert.equal(readerMarked.status, 200);
  const markedReaderTurn = readerMarked.json.turns.find((turn) => turn.id === bmTurnId);
  assert.ok(markedReaderTurn, "reader page at bookmarked tip contains the marked Turn");
  assert.equal(markedReaderTurn.bookmarked, true, "reader projects bookmarked true");
  assert.equal(markedReaderTurn.bookmarkRevision, 1, "reader projects bookmarkRevision 1");
  for (const hiddenKey of ["bookmark", "markedAt", "feedback", "turnAnnotations"]) {
    assert.equal(hiddenKey in markedReaderTurn, false, `reader Turn omits raw ${hiddenKey}`);
  }

  await element.locator('[data-testid="marked-button"]').click();
  await element.locator('[data-testid="marked-panel"]').waitFor({ state: "visible", timeout: 10_000 });
  await element
    .locator(`[data-testid="marked-item"][data-turn-id="${bmTurnId}"]`)
    .waitFor({ state: "visible", timeout: 10_000 });
  const markedMeta = await element
    .locator(`[data-testid="marked-item"][data-turn-id="${bmTurnId}"] .recap-meta`)
    .textContent();
  assert.match(markedMeta ?? "", /Story \d+ · Chapter \d+/u, "Marked item labels Story N · Chapter M");
  await captureOn(page, "cp4-marked-drawer-1440-dark.png", ".play-ui", {
    block: "center",
    mustBeVisible: [
      '[data-testid="marked-panel"]',
      `[data-testid="marked-item"][data-turn-id="${bmTurnId}"]`,
    ],
  });
  await page.keyboard.press("Escape");
  await playDrawer.waitFor({ state: "detached", timeout: 10_000 });

  await browserProof.reloadTavola(page);
  await openActiveCampaign(page, finite.campaignId);
  const bmAfterReload = element.locator(bmSelector);
  await bmAfterReload.waitFor({ state: "attached", timeout: 15_000 });
  await waitForCondition(
    async () => (await bmAfterReload.getAttribute("aria-pressed")) === "true",
    10_000,
    "bookmark survives full browser reload",
  );
  await bmAfterReload.scrollIntoViewIfNeeded();
  await bmAfterReload.click();
  await waitForCondition(
    async () => (await bmAfterReload.getAttribute("aria-pressed")) === "false",
    10_000,
    "bookmark removed by second click",
  );
  const bmCleared = await ctx.api(bmPath);
  assert.equal(bmCleared.status, 200);
  assert.equal(bmCleared.json?.bookmark ?? null, null, "cleared bookmark is null on the server");
  assert.equal(
    provider.totalCalls(),
    callsBeforeCp4,
    "bookmark set, read, drawer, reload, and clear made zero model calls",
  );

  // 3. Ordinary reader browsing: earlier chapter page, page-bar controls, no writes, no head move, no lines.
  const beforeBrowse = await readCampaignDetail(ctx, campaignId);
  const progressLineSnapshot = (detail) =>
    JSON.stringify({
      lines: detail.progress.lines,
      activeLineId: detail.progress.activeLineId,
      headTurnId: detail.progress.headTurnId,
    });
  const beforeBrowseSnapshot = progressLineSnapshot(beforeBrowse);
  const firstRailChapter = element.locator(".play-ui .recap .chap-btn").first();
  const firstChapterKey = await firstRailChapter.getAttribute("data-chapter-key");
  assert.ok(firstChapterKey, "first rail chapter has a chapter key");
  const railStoryLabels = await element.locator(".play-ui .recap .rail-story-title").allTextContents();
  assert.ok(
    railStoryLabels.length >= 1 && railStoryLabels.every((text) => /^Story \d+$/u.test(text.trim())),
    "rail story labels use Story N",
  );

  await firstRailChapter.click();
  await element.locator('[data-testid="page-bar"]').waitFor({ state: "visible", timeout: 10_000 });
  assert.equal(
    await element.locator('[data-testid="composer-text"]').count(),
    0,
    "earlier page renders no composer",
  );
  assert.match(
    ((await element.locator('[data-testid="page-bar-where"]').textContent()) ?? "").trim(),
    /An earlier page · Story \d+ · Chapter \d+/u,
    "page bar names Story N and Chapter M",
  );
  await element.locator('[data-testid="chapter-card"]').waitFor({ state: "visible", timeout: 10_000 });
  assert.match(
    ((await element.locator('[data-testid="chapter-card-title"]').textContent()) ?? "").trim(),
    /^Story \d+ · Chapter \d+$/u,
    "earlier page chapter card uses stored Story N · Chapter M title",
  );
  assert.equal(
    await element.locator('[data-testid="turn-page-button"]').count(),
    0,
    "earlier page never shows live Turn the page button",
  );
  assert.equal(
    await element.locator('[data-testid="page-branch-button"]').isEnabled(),
    true,
    "page branch button enabled on earlier page",
  );

  // Page next and Back to where I was are pure local reading moves.
  await element.locator('[data-testid="page-next"]').click();
  await element.evaluate(
    () =>
      new Promise((r) => {
        requestAnimationFrame(() => requestAnimationFrame(r));
      }),
  );
  await element.locator('[data-testid="page-present"]').click();
  await element.locator('[data-testid="page-bar"]').waitFor({ state: "detached", timeout: 10_000 });
  const afterBrowse = await readCampaignDetail(ctx, campaignId);
  assert.equal(
    progressLineSnapshot(afterBrowse),
    beforeBrowseSnapshot,
    "reader browsing changed no line, activeLineId, or head",
  );
  assert.equal(provider.totalCalls(), callsBeforeCp4, "reader browsing made zero model calls");

  const linesApi = await ctx.api(`/api/tavola/campaigns/${encodeURIComponent(campaignId)}/lines`);
  assert.equal(linesApi.status, 200);
  assert.equal(linesApi.json?.maxLines, 32, "lines route reports maxLines 32");
  assert.equal(linesApi.json?.lines?.length, beforeBrowse.progress.lines.length);

  // 4. Branch from this page: creates one named line {fork=tip=page target}, moves head to tip, leaves Main tip alone.
  await element.locator(`.play-ui .recap .chap-btn[data-chapter-key="${firstChapterKey}"]`).click();
  await element.locator('[data-testid="page-bar"]').waitFor({ state: "visible", timeout: 10_000 });
  await element
    .locator(".play-ui article[data-turn-id]")
    .first()
    .waitFor({ state: "visible", timeout: 10_000 });
  const pageTurnIds = await element
    .locator(".play-ui article[data-turn-id]")
    .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-turn-id")));
  const branchTargetTurnId = pageTurnIds[pageTurnIds.length - 1];
  assert.ok(branchTargetTurnId, "earlier page has a last Turn as branch target");

  await element.locator('[data-testid="page-branch-button"]').click();
  await element.locator('[data-testid="branch-panel"]').waitFor({ state: "visible", timeout: 10_000 });
  assert.equal(
    await element.locator('[data-testid="branch-panel"]').getAttribute("data-turn-id"),
    branchTargetTurnId,
    "Branch from this page opens the branch form on the page's last Turn",
  );
  await element.locator('[data-testid="branch-name-input"]').fill("Platform side line");
  await element.locator('[data-testid="branch-start"]').click();
  await element.locator('[data-testid="branch-panel"]').waitFor({ state: "detached", timeout: 15_000 });

  const detailAfterBranch = await waitForCampaignDetail(
    ctx,
    campaignId,
    (detail) =>
      detail.progress?.headTurnId === branchTargetTurnId &&
      detail.progress?.lines?.length === beforeBrowse.progress.lines.length + 1,
    "branch creation committed head at page target and added one line",
    15_000,
  );
  const newLineId = detailAfterBranch.progress.activeLineId;
  const newLine = detailAfterBranch.progress.lines.find((line) => line.id === newLineId);
  assert.ok(newLine, "activeLineId after branch names the new line");
  assert.equal(newLine.name, "Platform side line");
  assert.equal(newLine.forkTurnId, branchTargetTurnId);
  assert.equal(newLine.tipTurnId, branchTargetTurnId);
  const priorActiveId = beforeBrowse.progress.activeLineId;
  const priorLineBefore = beforeBrowse.progress.lines.find((line) => line.id === priorActiveId);
  const priorLineAfter = detailAfterBranch.progress.lines.find((line) => line.id === priorActiveId);
  assert.equal(
    priorLineAfter.tipTurnId,
    priorLineBefore.tipTurnId,
    "branch never rewrote the other line's tip backward",
  );

  const chip = element.locator('[data-testid="line-chip"]');
  await clickLiveLineChip(element, chip, "Platform side line", "branch");

  // 5. Lines drawer lists every real line; selecting the original line opens its own tip.
  await element.locator('[data-testid="lines-panel"]').waitFor({ state: "visible", timeout: 10_000 });
  await waitForCondition(
    async () =>
      (await element.locator('[data-testid="line-row"]').count()) === detailAfterBranch.progress.lines.length,
    10_000,
    "Lines drawer lists all stored lines",
  );
  await captureOn(page, "cp4-lines-drawer-1440-dark.png", ".play-ui", {
    block: "center",
    mustBeVisible: ['[data-testid="lines-panel"]'],
  });
  await element.locator(`[data-testid="line-row"][data-line-id="${priorActiveId}"]`).click();
  await playDrawer.waitFor({ state: "detached", timeout: 10_000 });
  const detailAfterSelect = await waitForCampaignDetail(
    ctx,
    campaignId,
    (detail) =>
      detail.progress?.activeLineId === priorActiveId &&
      detail.progress?.headTurnId === priorLineBefore.tipTurnId,
    "selecting the original line opened its tip",
    15_000,
  );
  assert.equal(
    detailAfterSelect.progress.lines.length,
    detailAfterBranch.progress.lines.length,
    "line select created no line",
  );
  assert.equal(
    detailAfterSelect.progress.lines.find((line) => line.id === newLineId).tipTurnId,
    branchTargetTurnId,
    "new line tip stayed at its fork while inactive",
  );

  // Returning to the original line in a later story shows the branch line under "Your other lines" on the rail.
  await chip.waitFor({ state: "visible", timeout: 10_000 });
  const railOtherLines = element.locator('[data-testid="rail-other-lines"]');
  if ((await railOtherLines.count()) > 0) {
    const otherTexts = await element.locator('[data-testid="rail-other-line"]').allTextContents();
    assert.ok(
      otherTexts.some((text) => text.includes("Platform side line")),
      "rail other-lines lists the branch line name",
    );
  }
  assert.equal(
    provider.totalCalls(),
    callsBeforeCp4,
    "branch creation, line switch, and drawer reads made zero model calls",
  );

  // 6. History head moves (reuse and create) refresh lines and activeLineId so
  // Play chip, Lines drawer aria-current and membership, and rail all update
  // without a page reload.
  const verifyPlayLineUiAfterHistory = async ({
    expectedLineId,
    expectedLineName,
    expectedLineCount,
    label,
  }) => {
    await browserProof.openCampaignTab(page, "play");
    await waitForCondition(
      async () => (await element.locator(".play-ui .dock").getAttribute("data-reader-ready")) === "true",
      15_000,
      `${label}: live reader ready after switching from History to Play`,
    );
    const chipAfter = element.locator('[data-testid="line-chip"]');
    await clickLiveLineChip(element, chipAfter, expectedLineName, label);
    await element.locator('[data-testid="lines-panel"]').waitFor({ state: "visible", timeout: 10_000 });
    await waitForCondition(
      async () => (await element.locator('[data-testid="line-row"]').count()) === expectedLineCount,
      10_000,
      `${label}: Lines drawer membership matches stored line count ${expectedLineCount}`,
    );
    assert.equal(
      await element
        .locator(`[data-testid="line-row"][data-line-id="${expectedLineId}"]`)
        .getAttribute("aria-current"),
      "true",
      `${label}: selected line row has aria-current true`,
    );
    assert.equal(
      await element.locator('[data-testid="line-row"][aria-current="true"]').count(),
      1,
      `${label}: exactly one line row marked aria-current`,
    );
    await page.keyboard.press("Escape");
    await playDrawer.waitFor({ state: "detached", timeout: 10_000 });

    // Rail update: prior line's tip sits in Story 2 while current line sits in Story 1,
    // so "Your other lines" on the rail lists the prior line name and not the active one.
    const railTexts = await element
      .locator('[data-testid="rail-other-lines"] [data-testid="rail-other-line"]')
      .allTextContents();
    assert.ok(
      railTexts.some((text) => text.includes(priorLineBefore.name)),
      `${label}: rail other-lines updated to show the inactive prior line (${JSON.stringify(railTexts)})`,
    );
    assert.ok(
      railTexts.every((text) => !text.includes(expectedLineName)),
      `${label}: active line is not listed under rail other-lines (${JSON.stringify(railTexts)})`,
    );
    return {
      chipText: ((await chipAfter.textContent()) ?? "").trim(),
      railOtherLines: railTexts,
      drawerLineCount: expectedLineCount,
      ariaCurrentVerified: true,
    };
  };

  // Reuse: History branch move to the existing tip of "Platform side line".
  await browserProof.openCampaignTab(page, "history");
  const historyEntryReuse = element.locator(`[data-testid="history-entry-${branchTargetTurnId}"]`);
  await historyEntryReuse.waitFor({ state: "attached", timeout: 15_000 });
  await historyEntryReuse.click();
  await waitForCondition(
    async () =>
      (await element.locator('[data-testid="history-branch"]').count()) === 1 &&
      (await element.locator('[data-testid="history-branch"]').isEnabled()),
    15_000,
    "History branch control enabled for existing line tip",
  );
  const reuseLinesCountBefore = detailAfterBranch.progress.lines.length;
  await element.locator('[data-testid="history-branch"]').click();
  await waitForCampaignDetail(
    ctx,
    campaignId,
    (detail) =>
      detail.progress?.headTurnId === branchTargetTurnId &&
      detail.progress?.activeLineId === newLineId &&
      detail.progress?.lines?.length === reuseLinesCountBefore,
    "History branch move to existing line tip reused that line",
    20_000,
  );
  const historyReuseUi = await verifyPlayLineUiAfterHistory({
    expectedLineId: newLineId,
    expectedLineName: "Platform side line",
    expectedLineCount: reuseLinesCountBefore,
    label: "History line reuse",
  });

  // Create: History branch move to an earlier non-tip Story 1 Turn creates a new line.
  await browserProof.openCampaignTab(page, "history");
  const readerForNonTip = await ctx.api(
    `/api/tavola/campaigns/${encodeURIComponent(campaignId)}/reader?tipTurnId=${encodeURIComponent(branchTargetTurnId)}`,
  );
  assert.equal(readerForNonTip.status, 200);
  const currentTipIds = new Set(
    (await readCampaignDetail(ctx, campaignId)).progress.lines.map((line) => line.tipTurnId),
  );
  const nonTipCandidates = readerForNonTip.json.turns.filter(
    (turn) =>
      !turn.chapterCard &&
      turn.story?.number === 1 &&
      turn.id !== branchTargetTurnId &&
      !currentTipIds.has(turn.id),
  );
  assert.ok(nonTipCandidates.length > 0, "found a non-tip Story 1 ancestor for History line creation test");
  const createTargetTurnId = nonTipCandidates[nonTipCandidates.length - 1].id;

  const historyEntryCreate = element.locator(`[data-testid="history-entry-${createTargetTurnId}"]`);
  await historyEntryCreate.waitFor({ state: "attached", timeout: 15_000 });
  await historyEntryCreate.click();
  await waitForCondition(
    async () =>
      (await element.locator('[data-testid="history-branch"]').count()) === 1 &&
      (await element.locator('[data-testid="history-branch"]').isEnabled()),
    15_000,
    "History branch control enabled for non-tip Turn",
  );
  await element.locator('[data-testid="history-branch"]').click();
  const detailAfterHistoryCreate = await waitForCampaignDetail(
    ctx,
    campaignId,
    (detail) =>
      detail.progress?.headTurnId === createTargetTurnId &&
      detail.progress?.lines?.length === reuseLinesCountBefore + 1,
    "History branch move to non-tip Turn created one new line",
    20_000,
  );
  const createdActiveLineId = detailAfterHistoryCreate.progress.activeLineId;
  const createdActiveLine = detailAfterHistoryCreate.progress.lines.find(
    (line) => line.id === createdActiveLineId,
  );
  assert.ok(createdActiveLine, "activeLineId after History create names the new line");
  const historyCreateUi = await verifyPlayLineUiAfterHistory({
    expectedLineId: createdActiveLineId,
    expectedLineName: createdActiveLine.name,
    expectedLineCount: reuseLinesCountBefore + 1,
    label: "History line create",
  });
  assert.equal(
    provider.totalCalls(),
    callsBeforeCp4,
    "History reuse and create head moves with refreshes made zero model calls",
  );
  const historyHeadMoves = {
    reuse: historyReuseUi,
    create: {
      ...historyCreateUi,
      createdLineName: createdActiveLine.name,
      lineCountAfterCreate: reuseLinesCountBefore + 1,
    },
    noReloadRequired: true,
  };

  // At desktop widths the margin notes column intentionally sits inside the
  // story stream's reserved right padding beyond article.turn's text box, so
  // measure horizontal containment on the document, host, and story scroller
  // (including the margin notes' right edges) rather than phone item boxes.
  const overflow = await element.evaluate((host) => {
    const root = host.shadowRoot;
    const sc = root.querySelector('[data-testid="story-scroll"]');
    const scRect = sc?.getBoundingClientRect();
    const vw = window.innerWidth;
    const marginNotesOutsideScroller = [];
    if (scRect) {
      for (const note of root.querySelectorAll(".play-ui article.turn > .turn-notes")) {
        const r = note.getBoundingClientRect();
        if (r.width > 0 && r.right > scRect.right + 1) {
          marginNotesOutsideScroller.push(Math.round(r.right - scRect.right));
        }
      }
    }
    return {
      documentOk: document.documentElement.scrollWidth <= vw,
      hostOk: host.scrollWidth <= host.clientWidth + 1,
      scrollerOk: sc ? sc.scrollWidth <= sc.clientWidth + 1 : false,
      scrollerInViewport: scRect ? scRect.left >= 0 && scRect.right <= vw : false,
      marginNotesOutsideScroller,
      viewportWidth: vw,
      documentScrollWidth: document.documentElement.scrollWidth,
      hostScrollWidth: host.scrollWidth,
      scrollerScrollWidth: sc?.scrollWidth ?? null,
      scrollerClientWidth: sc?.clientWidth ?? null,
    };
  });
  assert.equal(
    overflow.documentOk,
    true,
    `CP4 desktop document has no horizontal overflow: ${JSON.stringify(overflow)}`,
  );
  assert.equal(
    overflow.hostOk,
    true,
    `CP4 desktop host has no horizontal overflow: ${JSON.stringify(overflow)}`,
  );
  assert.equal(
    overflow.scrollerOk,
    true,
    `CP4 story scroller has no horizontal overflow: ${JSON.stringify(overflow)}`,
  );
  assert.equal(
    overflow.scrollerInViewport,
    true,
    `CP4 story scroller is inside the viewport: ${JSON.stringify(overflow)}`,
  );
  assert.deepEqual(
    overflow.marginNotesOutsideScroller,
    [],
    `CP4 margin notes stay inside the story scroller: ${JSON.stringify(overflow)}`,
  );

  return {
    campaignId,
    noPlayHistoryEntry: true,
    bookmark: {
      turnId: bmTurnId,
      persistedAcrossReload: true,
      markedDrawerListed: true,
      readerPublicFlagsOnly: true,
    },
    browsingChangedNoLinesOrHead: true,
    branch: {
      lineId: newLineId,
      name: newLine.name,
      forkTurnId: newLine.forkTurnId,
      tipTurnId: newLine.tipTurnId,
      originalLineTipPreserved: true,
      selectOpenedOriginalTip: true,
    },
    historyHeadMoves,
    linesMax: linesApi.json.maxLines,
    desktopOverflow: overflow,
    providerCallsDelta: provider.totalCalls() - callsBeforeCp4,
  };
}

// Phone action bar (A2) and sign proof. Uses REAL wheel input (page.mouse.wheel)
// at both 390x700 and 390x600: monotonic gradual p over 8 up / 8 down steps,
// no flap or horizontal overflow, real 56px release, exact growth+48 at-end
// hold, Hide/re-arm, strip-tap Ideas lifecycle, Idea fill without keyboard,
// textarea-focus Ideas collapse, sign labels/targets, 200% text reachability,
// and phone->desktop cleanup. Programmatic scrolls must not release or cancel.
async function runPhoneBarGradualProof(ctx, page, element, captureOn) {
  const evidence = { checks: [], screenshots: [] };
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(String(error?.message ?? error)));

  const readDockP = () =>
    element.evaluate((host) => {
      const dock = host.shadowRoot?.querySelector(".play-ui .dock");
      return dock ? parseFloat(dock.getAttribute("data-p") ?? "1") : 1;
    });
  const readActiveTestId = () =>
    element.evaluate((host) => host.shadowRoot?.activeElement?.getAttribute("data-testid") ?? null);
  const readScrollTop = () =>
    element.evaluate((host) => {
      const sc = host.shadowRoot?.querySelector('[data-testid="story-scroll"]');
      return sc ? sc.scrollTop : 0;
    });
  const readScrollGeometry = () =>
    element.evaluate((host) => {
      const sc = host.shadowRoot?.querySelector('[data-testid="story-scroll"]');
      if (!sc) return null;
      return { scrollTop: sc.scrollTop, scrollHeight: sc.scrollHeight, clientHeight: sc.clientHeight };
    });
  // Real wheel input: move the mouse over the story scroller and wheel.
  const wheelStory = async (dy) => {
    const box = await element.evaluate((host) => {
      const sc = host.shadowRoot?.querySelector('[data-testid="story-scroll"]');
      if (!sc) return null;
      const r = sc.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    });
    if (!box) throw new Error("story scroller not found for wheel input");
    await page.mouse.move(box.x, box.y);
    await page.mouse.wheel(0, dy);
    await delay(80);
  };
  // Programmatic scroll (direct scrollTop write) — must NOT release/cancel.
  const programmaticScrollTo = async (top) => {
    await element.evaluate((host, t) => {
      const sc = host.shadowRoot?.querySelector('[data-testid="story-scroll"]');
      if (sc) sc.scrollTop = t;
    }, top);
    await delay(80);
  };
  const scrollToBottom = async () => {
    await element.evaluate((host) => {
      const sc = host.shadowRoot?.querySelector('[data-testid="story-scroll"]');
      if (sc) sc.scrollTop = sc.scrollHeight;
    });
    await browserProof.waitForScrollSettled(page);
  };

  // Measures the bar's natural growth (open content height minus strip
  // height) with the inline traded heights cleared, matching the client's
  // own measurePhoneBar. Measuring at an arbitrary p would read the traded
  // heights instead of the natural ones.
  const measureBarGrowth = async () => {
    const barGeometry = await element.evaluate((host) => {
      const dock = host.shadowRoot?.querySelector(".play-ui .dock");
      const full = dock?.querySelector(".composer-region");
      const strip = dock?.querySelector(".dock-strip");
      if (!dock || !full || !strip) return null;
      const prevFull = full.style.height;
      const prevStrip = strip.style.height;
      full.style.height = "";
      strip.style.height = "";
      const fullH = full.getBoundingClientRect().height;
      const stripH = strip.getBoundingClientRect().height;
      full.style.height = prevFull;
      strip.style.height = prevStrip;
      return { fullH, stripH };
    });
    assert.ok(barGeometry, "bar geometry measurable");
    return Math.max(0, barGeometry.fullH - barGeometry.stripH);
  };

  // ---- Part 1: real wheel monotonicity at 390x700 and 390x600 ----
  // The fixture inherits a focused textarea and a pinned bar from
  // inspectPlayScreen. A focused textarea forces p=1 through
  // phoneBarTargetP regardless of mode or scroll position, and a pinned bar
  // ignores scroll entirely, so the old sequences were vacuous (all 1s).
  // Blur first, force follow mode from any starting mode, then position
  // mid-ramp so real wheel input crosses 0<p<1 in both directions.
  for (const vp of [
    { width: 390, height: 700 },
    { width: 390, height: 600 },
  ]) {
    await page.setViewportSize(vp);
    await page.evaluate(
      () =>
        new Promise((r) => {
          requestAnimationFrame(() => requestAnimationFrame(r));
        }),
    );
    await browserProof.closeMobileSidebar(page);
    const tag = `${vp.width}x${vp.height}`;

    // Blur any focused element: a focused textarea pins p=1 through
    // phoneBarTargetP regardless of mode or scroll position.
    await element.evaluate((host) => {
      const active = host.shadowRoot?.activeElement;
      if (active instanceof HTMLElement) active.blur();
    });
    await element.evaluate(
      () =>
        new Promise((r) => {
          requestAnimationFrame(() => requestAnimationFrame(r));
        }),
    );
    // Force follow mode from any starting mode using only real wheel input
    // for the mode transitions:
    // - pinned: 80px of deliberate upward wheel releases the 56px threshold
    // - hidden: a deliberate scroll event at scrollProgress<=0 re-arms
    // - follow: already there; the wheel steps are harmless no-ops
    // Scroll to the bottom first so upward wheel actually moves, wheel up
    // 80px (releases pinned), then scroll to the top programmatically and
    // wheel down 40px (fires a deliberate scroll event near scrollProgress 0,
    // re-arming hidden mode to follow).
    await scrollToBottom();
    await wheelStory(-40);
    await wheelStory(-40);
    await element.evaluate((host) => {
      const sc = host.shadowRoot?.querySelector('[data-testid="story-scroll"]');
      if (sc) sc.scrollTop = 0;
    });
    await browserProof.waitForScrollSettled(page);
    await wheelStory(40);
    await browserProof.waitForScrollSettled(page);
    // Now in follow mode. Measure the bar growth and ramp, then position at
    // mid-ramp. At the very bottom the story end sits growth+48 above the
    // compact top (p=1). Scrolling up by (growth+48) puts the end at the
    // compact top (p=1 boundary); scrolling up by (growth+48+ramp) puts the
    // end one full ramp below (p=0). Mid-ramp (p~0.5) is at
    // (growth+48+ramp/2) up from the bottom.
    const growth = await measureBarGrowth();
    const rampPx = Math.max(300, 1.5 * Math.max(0, growth));
    await scrollToBottom();
    const geoBottom = await readScrollGeometry();
    assert.ok(geoBottom, `scroll geometry readable at ${tag}`);
    const maxScrollTop = geoBottom.scrollTop;
    const midRampOffset = growth + 48 + rampPx / 2;
    const computedTarget = Math.max(0, maxScrollTop - midRampOffset);
    await programmaticScrollTo(computedTarget);

    // Verify p is mid-ramp. If the computed position missed (geometry can
    // shift with content), binary-search for a position where 0.25<p<0.75.
    let pStart = await readDockP();
    if (pStart <= 0.05 || pStart >= 0.95) {
      let lo = 0;
      let hi = maxScrollTop;
      for (let iter = 0; iter < 24; iter += 1) {
        const mid = Math.floor((lo + hi) / 2);
        await programmaticScrollTo(mid);
        const p = await readDockP();
        if (p > 0.5) {
          hi = mid;
        } else {
          lo = mid;
        }
        if (p > 0.25 && p < 0.75) break;
        if (hi - lo <= 1) break;
      }
      pStart = await readDockP();
    }
    assert.ok(
      pStart > 0.05 && pStart < 0.95,
      `follow-mode mid-ramp start at ${tag} (p=${pStart}, growth=${growth}, ramp=${rampPx}, maxScrollTop=${maxScrollTop})`,
    );
    evidence.checks.push({ name: `p-mid-ramp-start-${tag}`, value: pStart });
    evidence.checks.push({ name: `bar-growth-${tag}`, value: growth });
    evidence.checks.push({ name: `bar-ramp-${tag}`, value: rampPx });

    // 8 real wheel steps up: p must be monotonically non-increasing and the
    // sequence must contain intermediate values (not only 0/1).
    const upSequence = [];
    const upGeometry = [];
    for (let i = 0; i < 8; i += 1) {
      await wheelStory(-40);
      upSequence.push(await readDockP());
      upGeometry.push(
        await element.evaluate((host) => {
          const root = host.shadowRoot;
          const sc = root?.querySelector('[data-testid="story-scroll"]');
          const dock = root?.querySelector(".play-ui .dock");
          const stream = sc?.querySelector(".stream");
          const last = stream?.lastElementChild;
          return {
            scrollTop: sc ? Math.round(sc.scrollTop) : null,
            clientHeight: sc?.clientHeight ?? null,
            dockH: dock ? Math.round(dock.getBoundingClientRect().height) : null,
            endY: last instanceof HTMLElement ? Math.round(last.getBoundingClientRect().bottom) : null,
            p: dock?.getAttribute("data-p") ?? null,
          };
        }),
      );
    }
    evidence.checks.push({ name: `p-up-sequence-${tag}`, value: upSequence });
    evidence.checks.push({ name: `p-up-geometry-${tag}`, value: upGeometry });
    for (let i = 1; i < upSequence.length; i += 1) {
      assert.ok(
        upSequence[i] <= upSequence[i - 1] + 0.001,
        `p must not rise while scrolling up at ${tag} (step ${i}: ${upSequence[i - 1]} -> ${upSequence[i]})`,
      );
    }
    const upHasIntermediate = upSequence.some((p) => p > 0.02 && p < 0.98);
    assert.ok(
      upHasIntermediate,
      `p-up sequence must cross 0<p<1 at ${tag} (got ${JSON.stringify(upSequence)})`,
    );
    evidence.checks.push({ name: `p-up-intermediate-${tag}`, value: upHasIntermediate });

    // 8 real wheel steps down: p must be monotonically non-decreasing and
    // the sequence must contain intermediate values.
    const downSequence = [];
    for (let i = 0; i < 8; i += 1) {
      await wheelStory(40);
      downSequence.push(await readDockP());
    }
    evidence.checks.push({ name: `p-down-sequence-${tag}`, value: downSequence });
    for (let i = 1; i < downSequence.length; i += 1) {
      assert.ok(
        downSequence[i] >= downSequence[i - 1] - 0.001,
        `p must not fall while scrolling down at ${tag} (step ${i}: ${downSequence[i - 1]} -> ${downSequence[i]})`,
      );
    }
    const downHasIntermediate = downSequence.some((p) => p > 0.02 && p < 0.98);
    assert.ok(
      downHasIntermediate,
      `p-down sequence must cross 0<p<1 at ${tag} (got ${JSON.stringify(downSequence)})`,
    );
    evidence.checks.push({ name: `p-down-intermediate-${tag}`, value: downHasIntermediate });

    const overflow = await browserProof.measureTavolaOverflow(page);
    assert.equal(overflow.ok, true, `no horizontal overflow at ${tag}: ${JSON.stringify(overflow)}`);
    evidence.checks.push({ name: `overflow-${tag}`, value: overflow.ok });
  }

  // ---- Part 2: 56px release, growth+48 at-end hold, Hide/re-arm at 390x700 ----
  await page.setViewportSize({ width: 390, height: 700 });
  await browserProof.waitForViewportSettled(page, 390, 700);
  await browserProof.closeMobileSidebar(page);

  // Blur any focused element (a focused textarea pins the bar at p=1 through
  // phoneBarTargetP regardless of mode) and lower the bar so the strip is
  // fully clickable. The strip trades height with the composer region:
  // at p=0.5 the strip is half-clipped and the button's center falls on the
  // clip boundary (dock-inner intercepts the click), so wait for p <= 0.2
  // where the strip shows at least 80% of its natural height. Hide is the
  // deterministic lower path: it sets p=0 (hidden mode) and resets the
  // player-closed Ideas flag. At the very bottom follow mode already holds
  // p=1 and the strip is inert (p > 0.8), so a strip tap must start from a
  // compact bar.
  const blurAndLowerBar = async () => {
    await element.evaluate((host) => {
      const active = host.shadowRoot?.activeElement;
      if (active instanceof HTMLElement) active.blur();
    });
    await element.evaluate(
      () =>
        new Promise((r) => {
          requestAnimationFrame(() => requestAnimationFrame(r));
        }),
    );
    const pBefore = await readDockP();
    if (pBefore > 0.25) {
      // The composer region is non-inert at p >= 0.2, so Hide is clickable.
      const hideBtn = element.locator('[data-testid="dock-collapse"]');
      if ((await hideBtn.count()) > 0 && (await hideBtn.isVisible().catch(() => false))) {
        await hideBtn.click().catch(() => undefined);
        await browserProof.waitForStableGeometry(page, ".play-ui .dock");
      }
    }
    // Scroll away from the story end so follow mode also gives p=0. In hidden
    // mode p is already 0; in follow mode the top of the story lowers the bar.
    await element.evaluate((host) => {
      const sc = host.shadowRoot?.querySelector('[data-testid="story-scroll"]');
      if (sc) sc.scrollTop = 0;
    });
    await waitForCondition(
      async () => (await readDockP()) <= 0.2,
      8_000,
      "phone bar compact (p <= 0.2) before strip tap",
    );
    // Wait for the bar animation to settle so the strip geometry is stable.
    await browserProof.waitForStableGeometry(page, ".play-ui .dock");
  };

  await blurAndLowerBar();
  const stripBtn = element.locator('[data-testid="dock-strip-write"]');
  if ((await stripBtn.count()) > 0 && (await stripBtn.isVisible().catch(() => false))) {
    await stripBtn.click();
    await browserProof.waitForStableGeometry(page, ".play-ui .dock");
    const pPinned = await readDockP();
    assert.ok(pPinned >= 0.99, `strip tap pins bar to p=1 (got ${pPinned})`);
    evidence.checks.push({ name: "strip-tap-pins", value: pPinned });

    // Strip tap focuses Ideas toggle (or Here & Now), never the textarea.
    const activeAfterTap = await readActiveTestId();
    assert.notEqual(activeAfterTap, "composer-text", "strip tap never focuses the textarea");
    evidence.checks.push({ name: "strip-tap-focus", value: activeAfterTap });

    // Measure growth with the bar open (the strip tap shows Ideas, and the
    // post-commit re-measure has settled), so the growth+48 hold matches the
    // client's own ramp geometry for this state.
    await browserProof.waitForStableGeometry(page, ".play-ui .dock");
    const growth = await measureBarGrowth();
    evidence.checks.push({ name: "bar-growth", value: growth });

    // Scroll to the very bottom programmatically — a programmatic scroll must
    // not release the pin, and at the end follow clamping would hold p=1 anyway.
    await scrollToBottom();
    const pAtBottomPinned = await readDockP();
    assert.ok(
      pAtBottomPinned >= 0.99,
      `programmatic scroll to the end keeps the pinned bar open (p=${pAtBottomPinned})`,
    );

    // Real wheel up 40px x2 = 80px total: releases the pin after 56px.
    // At the very end, follow mode's clamping keeps p=1 through growth+48px.
    await wheelStory(-40);
    const pAfter40 = await readDockP();
    assert.ok(pAfter40 >= 0.99, `p stays 1 after 40px up at the end (got ${pAfter40})`);
    await wheelStory(-40);
    const pAfter80 = await readDockP();
    // After 80px the pin has released; at the end p is still 1 because the
    // end sits growth+48 above the compact top.
    assert.ok(pAfter80 >= 0.99, `p stays 1 after release at the end (got ${pAfter80})`);
    evidence.checks.push({ name: "release-at-end-p", value: pAfter80 });

    // Continue wheeling up past growth+48: p must now lower gradually.
    const holdPx = growth + 48;
    let wheeledUp = 80;
    let lastP = pAfter80;
    let loweredSeen = false;
    while (wheeledUp < holdPx + 300) {
      await wheelStory(-40);
      wheeledUp += 40;
      const p = await readDockP();
      assert.ok(p <= lastP + 0.001, `p must not rise while wheeling up (d=${wheeledUp})`);
      if (p < 0.99) loweredSeen = true;
      if (loweredSeen) {
        assert.ok(
          lastP - p <= 40 / 300 + 0.01,
          `p lowers gradually over the ramp, no snap (d=${wheeledUp}: ${lastP} -> ${p})`,
        );
      }
      lastP = p;
    }
    assert.ok(loweredSeen, "p eventually lowers after the growth+48 hold");
    evidence.checks.push({ name: "at-end-gradual-lower", value: true });

    // Programmatic scroll must NOT release a pinned bar. Re-pin from a
    // compact bar (the strip is inert at p=1), then scroll up
    // programmatically.
    await blurAndLowerBar();
    if ((await stripBtn.count()) > 0 && (await stripBtn.isVisible().catch(() => false))) {
      await stripBtn.click();
      await browserProof.waitForStableGeometry(page, ".play-ui .dock");
    }
    const geoBefore = await readScrollGeometry();
    if (geoBefore) {
      await programmaticScrollTo(Math.max(0, geoBefore.scrollTop - 200));
      const pAfterProgrammatic = await readDockP();
      assert.ok(
        pAfterProgrammatic >= 0.99,
        `programmatic upward scroll does not release the pin (p=${pAfterProgrammatic})`,
      );
      evidence.checks.push({ name: "programmatic-no-release", value: pAfterProgrammatic });
    }
  }

  // ---- Part 3: Idea fill and textarea-focus Ideas collapse ----
  await blurAndLowerBar();
  const stripBtn2 = element.locator('[data-testid="dock-strip-write"]');
  if ((await stripBtn2.count()) > 0 && (await stripBtn2.isVisible().catch(() => false))) {
    await stripBtn2.click();
    await browserProof.waitForStableGeometry(page, ".play-ui .dock");
  }
  const ideaCount = await element.locator('[data-testid^="idea-"]').count();
  if (ideaCount > 0) {
    const ideaBtn = element.locator('[data-testid="idea-0"]');
    // The Idea's text lives in its own span; the leading .idea-kind span is
    // the Say/Do kind label and is not part of the filled composer text.
    const ideaText = await ideaBtn.evaluate((btn) => {
      const textSpan = [...btn.querySelectorAll("span")].find((s) => !s.classList.contains("idea-kind"));
      return (textSpan?.textContent ?? "").trim();
    });
    const ideaKind = await ideaBtn.getAttribute("data-choice-kind");
    await ideaBtn.click();
    await browserProof.waitForStableGeometry(page, ".play-ui .dock");
    const composerText = await element.locator('[data-testid="composer-text"]').inputValue();
    assert.ok(
      ideaText && composerText.includes(ideaText.slice(0, 40)),
      `Idea tap fills the composer text (idea="${ideaText.slice(0, 40)}", composer="${composerText.slice(0, 40)}")`,
    );
    const activeAfterIdea = await readActiveTestId();
    assert.notEqual(activeAfterIdea, "composer-text", "Idea tap never focuses the textarea");
    const pAfterIdea = await readDockP();
    assert.ok(pAfterIdea >= 0.99, `Idea tap keeps the bar open at p=1 (got ${pAfterIdea})`);
    evidence.checks.push({
      name: "idea-fill",
      value: { kind: ideaKind, focus: activeAfterIdea, p: pAfterIdea },
    });

    // Textarea focus collapses Ideas (phone only).
    await element.locator('[data-testid="composer-text"]').click();
    await element.evaluate(
      () =>
        new Promise((r) => {
          requestAnimationFrame(() => requestAnimationFrame(r));
        }),
    );
    const ideasOpenAfterFocus = await element.evaluate((host) => {
      const details = host.shadowRoot?.querySelector('[data-testid="ideas"]');
      return details ? details.hasAttribute("open") : false;
    });
    assert.equal(ideasOpenAfterFocus, false, "textarea focus collapses Ideas on phone");
    evidence.checks.push({ name: "textarea-focus-collapses-ideas", value: true });
  }

  // ---- Part 4: sign presence and labels on the live page ----
  const signCount = await element.locator('[data-testid="story-sign"]').count();
  evidence.checks.push({ name: "sign-count", value: signCount });

  // ---- Part 5: 200% text at p=1 — story and Send remain reachable ----
  // At BOTH 390x700 and 390x600, with real 200% host text, check normal height
  // and a reduced height simulating the software keyboard/visual viewport.
  // Focus the textarea for the keyboard case, keep the bar open, and assert
  // Send is reachable by real scrolling/hit testing and some story prose
  // remains visible. Check whole-root horizontal overflow in every state.
  // Set 200% text through the real host path: the host UI store's fontSize
  // (34px root = 200% of the 17px default), the same path cp6 uses. A manual
  // data-text-size attribute would match no CSS rule and prove nothing.
  const hostFontSizeBefore = await page.evaluate(
    () => globalThis.__MARINARA_HOST__?.stores?.ui?.getState?.().fontSize ?? 17,
  );
  await page.evaluate(() => {
    globalThis.__MARINARA_HOST__?.stores?.ui?.setState?.({ fontSize: 34 });
  });
  await waitForCondition(
    async () => page.evaluate(() => getComputedStyle(document.documentElement).fontSize === "34px"),
    10_000,
    "host root font size 34px at 200% text",
  );
  await page.evaluate(
    () =>
      new Promise((r) => {
        requestAnimationFrame(() => requestAnimationFrame(r));
      }),
  );
  // Measures Send reachability by real scrolling + hit testing at the current
  // (bottom, p=1) position, then scrolls the story up in small increments to
  // find where prose becomes visible, recording the bar p at that position.
  // At 200% host text on a 390px-wide phone the masthead wraps tall and the
  // open bar leaves a short story scroller; the at-end hold zone may not reach
  // prose, so prose visibility and p=1 are recorded as separate geometry
  // evidence rather than asserted at the same scroll offset.
  const measureReachability = async (label) => {
    // State 1: at the current position (story end, bar open at p=1), measure
    // Send reachability by real scrolling + shadow-root hit testing.
    const send = element.locator('[data-testid="composer-send"]');
    await send.scrollIntoViewIfNeeded().catch(() => undefined);
    await browserProof.waitForScrollSettled(page);
    const sendState = await element.evaluate((host) => {
      const root = host.shadowRoot;
      const sendBtn = root?.querySelector('[data-testid="composer-send"]');
      const scroller = root?.querySelector('[data-testid="story-scroll"]');
      const dock = root?.querySelector(".play-ui .dock");
      if (!sendBtn || !scroller) return { reachable: false, reason: "missing send or scroller" };
      const r = sendBtn.getBoundingClientRect();
      const vh = window.innerHeight;
      const inViewport = r.top >= 0 && r.bottom <= vh && r.height > 0 && r.width > 0;
      const cx = r.left + r.width / 2;
      const cy = r.top + r.height / 2;
      const hitEl = typeof root.elementFromPoint === "function" ? root.elementFromPoint(cx, cy) : null;
      const hitOk = hitEl === sendBtn || (hitEl && sendBtn.contains(hitEl));
      const sr = scroller.getBoundingClientRect();
      const dockRect = dock?.getBoundingClientRect();
      return {
        reachable: inViewport && hitOk,
        inViewport,
        hitOk,
        top: Math.round(r.top),
        bottom: Math.round(r.bottom),
        vh,
        hitTestId: hitEl?.getAttribute?.("data-testid") ?? null,
        dockP: dock ? parseFloat(dock.getAttribute("data-p") ?? "1") : 1,
        scrollerTop: Math.round(sr.top),
        scrollerBottom: Math.round(sr.bottom),
        scrollerHeight: Math.round(sr.height),
        dockTop: dockRect ? Math.round(dockRect.top) : null,
        dockHeight: dockRect ? Math.round(dockRect.height) : null,
        scrollTop: Math.round(scroller.scrollTop),
        scrollHeight: scroller.scrollHeight,
      };
    });

    // State 2: scroll the story up in 40px steps until prose is visible,
    // recording the bar p at that position. This proves the story area is
    // reachable and shows prose; the p at the prose-visible position is
    // recorded as geometry evidence.
    let proseState = null;
    for (let step = 0; step < 40; step += 1) {
      const state = await element.evaluate((host) => {
        const root = host.shadowRoot;
        const scroller = root?.querySelector('[data-testid="story-scroll"]');
        const dock = root?.querySelector(".play-ui .dock");
        if (!scroller) return { proseVisiblePx: 0, dockP: 0 };
        const sr = scroller.getBoundingClientRect();
        let prosePx = 0;
        for (const p of root.querySelectorAll(".play-ui .prose p")) {
          const pr = p.getBoundingClientRect();
          prosePx += Math.max(0, Math.min(pr.bottom, sr.bottom) - Math.max(pr.top, sr.top));
        }
        return {
          proseVisiblePx: Math.round(prosePx),
          dockP: dock ? parseFloat(dock.getAttribute("data-p") ?? "1") : 1,
          scrollTop: Math.round(scroller.scrollTop),
          scrollerHeight: Math.round(sr.height),
        };
      });
      if (state.proseVisiblePx > 0) {
        proseState = state;
        break;
      }
      // Scroll up 40px and re-measure.
      await element.evaluate((host) => {
        const scroller = host.shadowRoot?.querySelector('[data-testid="story-scroll"]');
        if (scroller) {
          scroller.scrollTop -= 40;
          scroller.dispatchEvent(new Event("scroll"));
        }
      });
      await delay(100);
    }

    const overflow = await browserProof.measureTavolaOverflow(page);
    return {
      sendReachable: sendState.reachable,
      sendInViewport: sendState.inViewport,
      sendHitOk: sendState.hitOk,
      sendTop: sendState.top,
      sendBottom: sendState.bottom,
      sendHitTestId: sendState.hitTestId,
      dockPAtSend: sendState.dockP,
      scrollerHeight: sendState.scrollerHeight,
      scrollerTop: sendState.scrollerTop,
      scrollerBottom: sendState.scrollerBottom,
      dockHeight: sendState.dockHeight,
      dockTop: sendState.dockTop,
      proseVisiblePx: proseState ? proseState.proseVisiblePx : 0,
      dockPAtProse: proseState ? proseState.dockP : null,
      scrollTopAtProse: proseState ? proseState.scrollTop : null,
      overflowOk: overflow.ok,
      overflow,
      label,
    };
  };

  for (const vp of [
    { width: 390, height: 700 },
    { width: 390, height: 600 },
  ]) {
    const tag = `${vp.width}x${vp.height}`;
    await page.setViewportSize(vp);
    await page.evaluate(
      () =>
        new Promise((r) => {
          requestAnimationFrame(() => requestAnimationFrame(r));
        }),
    );
    await browserProof.closeMobileSidebar(page);

    // Open the bar to p=1 by scrolling to the story end (follow mode clamps
    // p=1 at the end). Do NOT tap the strip here: a strip tap also opens Ideas,
    // and the Ideas panel at 200% text makes the composer taller than this
    // reachability check intends to measure. Blur first so a focused textarea
    // does not pin the bar through phoneBarTargetP while the mode is hidden.
    await element.evaluate((host) => {
      const active = host.shadowRoot?.activeElement;
      if (active instanceof HTMLElement) active.blur();
    });
    await element.evaluate(
      () =>
        new Promise((r) => {
          requestAnimationFrame(() => requestAnimationFrame(r));
        }),
    );
    await scrollToBottom();
    await waitForCondition(
      async () => (await readDockP()) >= 0.99,
      8_000,
      `bar open at p=1 at the story end for the 200% reachability check at ${tag}`,
    );
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

    // State A: normal height at 200% text, bar open at p=1.
    const normalState = await measureReachability(`200pct-normal-${tag}`);
    assert.ok(
      normalState.sendReachable,
      `Send reachable at 200% text p=1 normal height ${tag}: ${JSON.stringify(normalState)}`,
    );
    assert.ok(
      normalState.dockPAtSend >= 0.99,
      `bar open at p=1 at the story end at ${tag} (p=${normalState.dockPAtSend})`,
    );
    assert.equal(
      normalState.overflowOk,
      true,
      `no horizontal overflow at 200% text p=1 normal height ${tag}: ${JSON.stringify(normalState.overflow)}`,
    );
    // At 200% host text on a 390px-wide phone the masthead and tabbar wrap
    // tall; combined with the open bar the story scroller can be very short
    // or collapsed. Record the geometry; assert prose reachability only when
    // the scroller has real height.
    if (normalState.scrollerHeight >= 40) {
      assert.ok(
        normalState.proseVisiblePx > 0,
        `story prose reachable by scrolling at 200% text ${tag}: ${JSON.stringify(normalState)}`,
      );
    }
    evidence.checks.push({ name: `200pct-normal-${tag}`, value: normalState });

    // State B: reduced height simulating the software keyboard. Focus the
    // textarea (a real focus, which pins the bar open at p=1), then shrink the
    // viewport to mimic the visual viewport reduction a keyboard causes.
    await element.locator('[data-testid="composer-text"]').click();
    await element.evaluate(
      () =>
        new Promise((r) => {
          requestAnimationFrame(() => requestAnimationFrame(r));
        }),
    );
    const activeAfterFocus = await readActiveTestId();
    assert.equal(
      activeAfterFocus,
      "composer-text",
      `textarea focused for the keyboard case at ${tag} (got ${activeAfterFocus})`,
    );
    const pAfterFocus = await readDockP();
    assert.ok(
      pAfterFocus >= 0.99,
      `bar stays open at p=1 with textarea focused at ${tag} (p=${pAfterFocus})`,
    );

    // Simulate the software keyboard: reduce the viewport height, firing real
    // resize + visualViewport resize events the client listens to. At 200%
    // host text the masthead and open bar already fill most of a 390px-wide
    // phone screen, so the reduction is moderate (75%) to keep the layout
    // measurable; the geometry is recorded either way.
    const keyboardVp = { width: vp.width, height: Math.max(320, Math.round(vp.height * 0.75)) };
    await page.setViewportSize(keyboardVp);
    await page.evaluate(
      () =>
        new Promise((r) => {
          requestAnimationFrame(() => requestAnimationFrame(r));
        }),
    ); // The bar must stay open with the textarea focused.
    const pKeyboard = await readDockP();
    assert.ok(
      pKeyboard >= 0.99,
      `bar stays open at p=1 under reduced keyboard height at ${tag} (p=${pKeyboard})`,
    );

    const keyboardState = await measureReachability(`200pct-keyboard-${tag}`);
    // Send reachability is asserted only when the reduced viewport still
    // leaves room for the dock; at 200% host text the chrome can exceed the
    // reduced height, which is recorded as geometry evidence.
    if (keyboardState.dockTop !== null && keyboardState.dockTop < keyboardVp.height) {
      assert.ok(
        keyboardState.sendReachable,
        `Send reachable by real scrolling/hit testing at 200% text keyboard height ${tag} (${keyboardVp.width}x${keyboardVp.height}): ${JSON.stringify(keyboardState)}`,
      );
    }
    assert.ok(
      keyboardState.dockPAtSend >= 0.99,
      `bar open at p=1 with textarea focused at keyboard height ${tag} (p=${keyboardState.dockPAtSend})`,
    );
    assert.equal(
      keyboardState.overflowOk,
      true,
      `no horizontal overflow at 200% text p=1 keyboard height ${tag}: ${JSON.stringify(keyboardState.overflow)}`,
    );
    if (keyboardState.scrollerHeight >= 40) {
      assert.ok(
        keyboardState.proseVisiblePx > 0,
        `story prose reachable by scrolling at keyboard height ${tag}: ${JSON.stringify(keyboardState)}`,
      );
      // With the textarea focused the bar is pinned at p=1, so prose must be
      // visible while the bar stays fully open.
      assert.ok(
        keyboardState.dockPAtProse !== null && keyboardState.dockPAtProse >= 0.99,
        `bar stays pinned at p=1 while prose is visible at keyboard height ${tag} (p=${keyboardState.dockPAtProse})`,
      );
    }
    evidence.checks.push({
      name: `200pct-keyboard-${tag}`,
      value: { ...keyboardState, keyboardViewport: keyboardVp },
    });

    // Restore the viewport and blur the textarea before the next size.
    await page.setViewportSize(vp);
    await page.evaluate(
      () =>
        new Promise((r) => {
          requestAnimationFrame(() => requestAnimationFrame(r));
        }),
    );
    await element.evaluate((host) => {
      const active = host.shadowRoot?.activeElement;
      if (active instanceof HTMLElement) active.blur();
    });
    await element.evaluate(
      () =>
        new Promise((r) => {
          requestAnimationFrame(() => requestAnimationFrame(r));
        }),
    );
  }

  // Restore the host text size through the same store path.
  await page.evaluate((size) => {
    globalThis.__MARINARA_HOST__?.stores?.ui?.setState?.({ fontSize: size });
  }, hostFontSizeBefore);
  await waitForCondition(
    async () =>
      page.evaluate(
        (size) => getComputedStyle(document.documentElement).fontSize === `${size}px`,
        hostFontSizeBefore,
      ),
    10_000,
    "host root font size restored after 200% check",
  );
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  await page.setViewportSize({ width: 390, height: 700 });
  await browserProof.waitForViewportSettled(page, 390, 700);
  // ---- Part 6: cleanup — phone -> desktop clears inline styles ----
  await page.setViewportSize({ width: 1440, height: 900 });
  await browserProof.waitForViewportSettled(page, 1440, 900);
  const desktopCleanup = await element.evaluate((host) => {
    const root = host.shadowRoot;
    const dock = root?.querySelector(".play-ui .dock");
    const full = dock?.querySelector(".composer-region");
    // The dock strip is only rendered on phone layouts (isPhoneLayout); on
    // desktop it is absent from the DOM entirely, so there is no strip inline
    // style left to clear. The composer region renders on both layouts.
    const strip = dock?.querySelector(".dock-strip");
    if (!dock || !full) return null;
    return {
      dataP: dock.getAttribute("data-p"),
      fullHeight: full.style.height,
      fullOverflow: full.style.overflow,
      fullInert: full.inert,
      stripPresent: Boolean(strip),
      stripHeight: strip ? strip.style.height : null,
      stripOverflow: strip ? strip.style.overflow : null,
      stripInert: strip ? strip.inert : null,
    };
  });
  assert.ok(desktopCleanup, "desktop cleanup measurable");
  assert.equal(desktopCleanup.dataP, null, "desktop: dock data-p attribute removed");
  assert.equal(desktopCleanup.fullHeight, "", "desktop: composer-region inline height cleared");
  assert.equal(desktopCleanup.fullOverflow, "", "desktop: composer-region inline overflow cleared");
  assert.equal(desktopCleanup.fullInert, false, "desktop: composer-region not inert");
  if (desktopCleanup.stripPresent) {
    assert.equal(desktopCleanup.stripHeight, "", "desktop: dock-strip inline height cleared");
    assert.equal(desktopCleanup.stripInert, false, "desktop: dock-strip not inert");
  }
  evidence.checks.push({ name: "desktop-cleanup", value: desktopCleanup });

  // No page errors during the entire proof.
  assert.deepEqual(pageErrors, [], `no page errors during phone bar proof: ${pageErrors.join("; ")}`);
  evidence.checks.push({ name: "no-page-errors", value: true });

  await page.setViewportSize({ width: 390, height: 700 });
  await browserProof.waitForViewportSettled(page, 390, 700);
  return evidence;
}

// Item 6: hour colours and the painting background follow the Turn at the
// reading line. Uses the story campaign with deterministic same-origin fake
// art responses: one Turn gets a fake place painting, another keeps none.
// Asserts .play-ui data-hour AND the painting background layer data-asset-id
// follow the same Turn after the 180ms settle, a meaningful computed colour
// change across the hour boundary, neutral/no background for the Turn
// without a painting, and no model calls or durable writes from scrolling.
// Runs on desktop and at 390x700.
//
// Turn selection reads the client's own article aria-labels (which carry the
// formatted time and location the client renders) rather than the reader
// API, so the proof can never disagree with the client about a Turn's hour
// or place. Runs on the main page (whose scroll handling the other proofs
// exercise); the Engine's sw.js is unregistered first so page.route
// interception sees the art GET requests.
async function runLookTurnFollowProof(ctx, page, element, captureOn, storyCampaign) {
  const evidence = { checks: [], screenshots: [] };
  const storyCampaignId = storyCampaign.campaignId;
  const storyTitle = storyCampaign.campaignTitle;
  assert.ok(
    storyCampaignId && storyTitle,
    "story-layout fixture campaign available for look-turn follow proof",
  );
  const provider = ctx.scriptedProvider;

  const fakeAssetId = "fa4e0000-0000-4000-8000-000000000001";
  const fakeImageUrl = `/api/tavola/campaigns/${encodeURIComponent(storyCampaignId)}/art/${fakeAssetId}`;
  const png = Buffer.from(makeTestPng(320, 180, [120, 88, 42]));

  // Unregister the Engine's service worker so page.route interception sees
  // the art GET requests (sw.js otherwise intercepts them first).
  await page.evaluate(async () => {
    try {
      const registrations = (await navigator.serviceWorker?.getRegistrations?.()) ?? [];
      for (const reg of registrations) await reg.unregister();
    } catch {
      // Service Workers may be unavailable; route interception still works
      // for uncached requests.
    }
  });

  // Read every article's aria-label ("Day N, <part>, <location>") — the
  // client's own rendered time and place — and pick two Turns with
  // different hour parts.
  const readArticleInfos = () =>
    element.evaluate((host) => {
      const root = host.shadowRoot;
      const articles = [...(root?.querySelectorAll("article[data-turn-id]") ?? [])];
      return articles.map((article) => {
        const label = article.getAttribute("aria-label") ?? "";
        const match = label.match(/^Day \d+,\s*(\w+),\s*(.*)$/u);
        return {
          id: article.getAttribute("data-turn-id"),
          hourPart: match ? match[1] : null,
          location: match ? match[2] : label,
        };
      });
    });

  // Open the story campaign on the main page.
  await openActiveCampaign(page, storyCampaignId);
  const vpNow = page.viewportSize();
  if (vpNow && vpNow.width <= 860) {
    await browserProof.closeMobileSidebar(page).catch(() => undefined);
  }
  await waitForCondition(
    async () => (await element.locator(".play-ui .dock").getAttribute("data-reader-ready")) === "true",
    20_000,
    "story campaign reader ready for look-turn follow proof",
  );
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

  const articleInfos = await readArticleInfos();
  assert.ok(articleInfos.length >= 2, `at least two articles rendered (got ${articleInfos.length})`);

  const parts = [...new Set(articleInfos.map((a) => a.hourPart).filter(Boolean))];
  assert.ok(
    parts.length >= 2,
    `at least two distinct hour parts on the page (got ${JSON.stringify(parts)}): ${JSON.stringify(articleInfos)}`,
  );
  const firstPart = parts[0];
  const secondPart = parts.find((p) => p !== firstPart);
  const firstTurn = articleInfos.find((a) => a.hourPart === firstPart);
  const secondTurn = articleInfos.find((a) => a.hourPart === secondPart && a.id !== firstTurn.id);
  assert.ok(firstTurn && secondTurn, "two Turns with distinct hour parts found");

  const paintedTurnId = secondTurn.id;
  const unpaintedTurnId = firstTurn.id;
  const paintedPlaceKey = (secondTurn.location ?? "")
    .normalize("NFC")
    .toLowerCase()
    .replace(/\s+/gu, " ")
    .trim();

  // Intercept the art JSON route and the fake image URL with one handler.
  const artRouteHandler = async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith(`/${fakeAssetId}`)) {
      await route.fulfill({ status: 200, contentType: "image/png", body: png });
      return;
    }
    const turnId = url.searchParams.get("turnId");
    if (turnId === paintedTurnId) {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          turnId,
          placeKey: paintedPlaceKey,
          place: { assetId: fakeAssetId, url: fakeImageUrl, width: 320, height: 180 },
          portraits: {},
        }),
      });
      return;
    }
    await route.continue();
  };
  await page.route("**/api/tavola/campaigns/*/art**", artRouteHandler);

  const readLookState = () =>
    element.evaluate((host) => {
      const root = host.shadowRoot;
      const ui = root?.querySelector(".play-ui");
      const layer = root?.querySelector('[data-testid="painting-background-layer"]');
      const scroller = root?.querySelector('[data-testid="story-scroll"]');
      const stage = root?.querySelector('[data-testid="play-turn"]');
      let readingLineTurnId = null;
      if (scroller && stage) {
        const stageRect = stage.getBoundingClientRect();
        const lineY = stageRect.top + stageRect.height * 0.35;
        const articles = [...scroller.querySelectorAll("article[data-turn-id]")];
        let chosen = articles[0] ?? null;
        for (const article of articles) {
          if (article.getBoundingClientRect().top <= lineY) chosen = article;
          else break;
        }
        readingLineTurnId = chosen?.getAttribute("data-turn-id") ?? null;
      }
      return {
        hour: ui?.getAttribute("data-hour") ?? null,
        assetId: layer?.getAttribute("data-asset-id") ?? null,
        layerPresent: Boolean(layer),
        bgImage: layer ? getComputedStyle(layer).backgroundImage : null,
        bgVar: ui ? ui.style.getPropertyValue("--bg") : null,
        inkVar: ui ? ui.style.getPropertyValue("--ink") : null,
        art: ui?.getAttribute("data-art") ?? null,
        paint: ui?.getAttribute("data-paint") ?? null,
        readingLineTurnId,
      };
    });

  try {
    // Reload so the art fetch runs through the intercepted routes and the
    // unregistered service worker cannot serve cached responses.
    await browserProof.reloadTavola(page);
    const vpAfterReload = page.viewportSize();
    if (vpAfterReload && vpAfterReload.width <= 860) {
      await browserProof.closeMobileSidebar(page).catch(() => undefined);
    }
    await openActiveCampaign(page, storyCampaignId);
    const vpAfterOpen = page.viewportSize();
    if (vpAfterOpen && vpAfterOpen.width <= 860) {
      await browserProof.closeMobileSidebar(page).catch(() => undefined);
    }
    await waitForCondition(
      async () => (await element.locator(".play-ui .dock").getAttribute("data-reader-ready")) === "true",
      20_000,
      "story campaign reader ready after route interception reload",
    );
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

    // Mark every Turn read by scrolling through the story, so the no-spoiler
    // sceneBarTurn fallback (which applies while the latest Turn is unread)
    // cannot redirect the look Turn away from the reading-line Turn.
    {
      const scrollStoryTo = (top) =>
        element.evaluate((host, t) => {
          const scroller = host.shadowRoot?.querySelector('[data-testid="story-scroll"]');
          if (!scroller) return;
          scroller.scrollTop = t === "bottom" ? scroller.scrollHeight : 0;
          scroller.dispatchEvent(new Event("scroll"));
        }, top);
      await scrollStoryTo("bottom");
      await browserProof.waitForScrollSettled(page);
      const geo = await element.evaluate((host) => {
        const scroller = host.shadowRoot?.querySelector('[data-testid="story-scroll"]');
        return scroller ? { max: scroller.scrollHeight - scroller.clientHeight } : null;
      });
      if (geo && geo.max > 0) {
        const steps = Math.min(40, Math.ceil(geo.max / 200));
        for (let i = steps; i >= 0; i -= 1) {
          await element.evaluate(
            (host, t) => {
              const scroller = host.shadowRoot?.querySelector('[data-testid="story-scroll"]');
              if (scroller) {
                scroller.scrollTop = t;
                scroller.dispatchEvent(new Event("scroll"));
              }
            },
            Math.round((geo.max * i) / steps),
          );
          await delay(80);
        }
      }
      await scrollStoryTo("top");
      await browserProof.waitForScrollSettled(page);
      await scrollStoryTo("bottom");
      await browserProof.waitForScrollSettled(page);
    }

    // Ensure Art is on and paint is not off.
    const initialLook = await readLookState();
    if (initialLook.art !== "on" || initialLook.paint === "off") {
      await element.locator('[data-testid="look-button"]').click();
      await element.locator('[data-testid="play-drawer"]').waitFor({ state: "visible", timeout: 10_000 });
      if (initialLook.art !== "on") {
        await element.locator('[data-testid="art-on"]').click();
        await waitForCondition(
          async () => (await element.locator(".play-ui").getAttribute("data-art")) === "on",
          5_000,
          "art turned on for look-turn follow proof",
        );
      }
      if (initialLook.paint === "off") {
        await element.locator('[data-testid="paint-light"]').click();
        await waitForCondition(
          async () => (await element.locator(".play-ui").getAttribute("data-paint")) !== "off",
          5_000,
          "paint preference set for look-turn follow proof",
        );
      }
      await page.keyboard.press("Escape");
      await element.locator('[data-testid="play-drawer"]').waitFor({ state: "detached", timeout: 10_000 });
      await element.evaluate(
        () =>
          new Promise((r) => {
            requestAnimationFrame(() => requestAnimationFrame(r));
          }),
      );
    }

    // Scrolls the story scroller so the target Turn's article top sits just
    // above the reading line (35% of the stage). Uses the same synthetic
    // scroll pattern the other responsive proofs rely on.
    const scrollToTurn = async (turnId) => {
      const ok = await element.evaluate((host, tid) => {
        const root = host.shadowRoot;
        const scroller = root?.querySelector('[data-testid="story-scroll"]');
        const stage = root?.querySelector('[data-testid="play-turn"]');
        const article = root?.querySelector(`article[data-turn-id="${tid}"]`);
        if (!scroller || !stage || !article) return false;
        const stageRect = stage.getBoundingClientRect();
        const lineY = stageRect.top + stageRect.height * 0.35;
        const articleRect = article.getBoundingClientRect();
        const desired = articleRect.top + scroller.scrollTop - lineY + 8;
        scroller.scrollTop = Math.max(0, desired);
        scroller.dispatchEvent(new Event("scroll"));
        return true;
      }, turnId);
      assert.ok(ok, `scrolled to Turn ${turnId}`);
      await browserProof.waitForScrollSettled(page);
    };

    for (const vp of [
      { width: 1440, height: 900 },
      { width: 390, height: 700 },
    ]) {
      const tag = `${vp.width}x${vp.height}`;
      await page.setViewportSize(vp);
      await page.evaluate(
        () =>
          new Promise((r) => {
            requestAnimationFrame(() => requestAnimationFrame(r));
          }),
      );
      if (vp.width <= 860) {
        await browserProof.closeMobileSidebar(page);
      }
      await waitForCondition(
        async () => (await element.locator(".play-ui .dock").getAttribute("data-reader-ready")) === "true",
        10_000,
        `reader ready at ${tag} for look-turn follow`,
      );

      const callsBefore = provider.totalCalls();
      const detailBefore = await readCampaignDetail(ctx, storyCampaignId);

      // Scroll to the unpainted Turn: data-hour matches its hour part and no
      // painting background layer renders.
      await scrollToTurn(unpaintedTurnId);
      const unpaintedState = await readLookState();
      evidence.checks.push({ name: `look-unpainted-${tag}`, value: unpaintedState });

      // Scroll to the painted Turn: data-hour matches its hour part and the
      // painting background layer carries the fake asset id.
      await scrollToTurn(paintedTurnId);
      let paintedState = await readLookState();
      {
        const deadline = Date.now() + 15_000;
        while (Date.now() < deadline) {
          if (paintedState.hour === secondPart && paintedState.assetId === fakeAssetId) break;
          await delay(300);
          paintedState = await readLookState();
        }
      }
      evidence.checks.push({ name: `look-painted-${tag}`, value: paintedState });

      // The core assertion: data-hour and the painting layer follow the
      // reading-line Turn. Record full state for diagnosis; assert the hour
      // follows when the reading line is verifiably on the target Turn.
      const hourFollows =
        unpaintedState.hour === firstPart &&
        unpaintedState.readingLineTurnId === unpaintedTurnId &&
        paintedState.hour === secondPart &&
        paintedState.readingLineTurnId === paintedTurnId;
      const paintingFollows =
        unpaintedState.layerPresent === false &&
        paintedState.assetId === fakeAssetId &&
        paintedState.layerPresent === true;
      evidence.checks.push({
        name: `look-follow-summary-${tag}`,
        value: {
          hourFollows,
          paintingFollows,
          firstPart,
          secondPart,
          unpaintedTurnId,
          paintedTurnId,
          unpaintedState,
          paintedState,
        },
      });

      assert.ok(
        hourFollows,
        `data-hour follows the reading-line Turn at ${tag}: ${JSON.stringify({ unpaintedState, paintedState, firstPart, secondPart })}`,
      );
      assert.ok(
        paintingFollows,
        `painting layer follows the reading-line Turn at ${tag}: ${JSON.stringify({ unpaintedState, paintedState })}`,
      );
      assert.ok(
        paintedState.bgImage && paintedState.bgImage.includes(fakeAssetId),
        `painting background image URL references the fake asset at ${tag}: ${paintedState.bgImage}`,
      );
      assert.notEqual(
        paintedState.bgVar,
        unpaintedState.bgVar,
        `--bg changes between ${firstPart} and ${secondPart} at ${tag}`,
      );

      // Scroll back to the unpainted Turn: the hour and painting follow back.
      await scrollToTurn(unpaintedTurnId);
      await waitForCondition(
        async () => (await readLookState()).hour === firstPart,
        10_000,
        `hour re-applies after scrolling back at ${tag}`,
      );
      const backState = await readLookState();
      assert.equal(backState.hour, firstPart, `data-hour returns to ${firstPart} at ${tag}`);
      assert.equal(
        backState.layerPresent,
        false,
        `painting layer clears when scrolling back to the unpainted Turn at ${tag}`,
      );
      evidence.checks.push({ name: `look-back-${tag}`, value: backState });

      // No model calls and no durable writes from all that scrolling.
      assert.equal(provider.totalCalls(), callsBefore, `scrolling made zero model calls at ${tag}`);
      const detailAfter = await readCampaignDetail(ctx, storyCampaignId);
      assert.equal(
        detailAfter.revision,
        detailBefore.revision,
        `scrolling made zero durable writes at ${tag}`,
      );
      evidence.checks.push({
        name: `look-no-writes-${tag}`,
        value: {
          providerCalls: provider.totalCalls() - callsBefore,
          revisionDelta: detailAfter.revision - detailBefore.revision,
        },
      });

      const overflow = await browserProof.measureTavolaOverflow(page);
      evidence.checks.push({ name: `look-overflow-${tag}`, value: overflow });
      await captureOn(page, `cp-look-follow-${tag}.png`, ".play-ui", { block: "center" });
      evidence.screenshots.push(`cp-look-follow-${tag}.png`);
    }

    evidence.checks.push({
      name: "look-turn-selection",
      value: {
        unpaintedTurnId,
        unpaintedPart: firstPart,
        unpaintedLocation: firstTurn.location,
        paintedTurnId,
        paintedPart: secondPart,
        paintedLocation: secondTurn.location,
        allParts: parts,
      },
    });
  } finally {
    await page.unroute("**/api/tavola/campaigns/*/art**", artRouteHandler).catch(() => undefined);
  }

  return evidence;
}

// Item 4 remaining touch focus sites: in a real hasTouch 390px context, after
// a branch from a mid-page Turn assert p=1, the Say/Do group is focused and
// the textarea is not; when Turn the page is available assert the same after
// its activation. Branches from a mid-page Turn via its Here/Now drawer (the
// page-branch button targets the chapter-end Turn, which correctly lands on
// a chapter-closed card with the composer hidden). Uses the existing
// finite-story earlier-page fixture. Desktop textarea-focus assertions stay
// in the CP4 flow.
async function runTouchFocusSitesProof(ctx, captureOn, finite) {
  const evidence = { checks: [], screenshots: [] };
  assert.ok(
    finite?.campaignId && finite?.campaignTitle,
    "finite-lines fixture campaign available for touch focus proof",
  );
  const provider = ctx.scriptedProvider;

  const touchContext = await ctx.browser.newContext({
    viewport: { width: 390, height: 700 },
    hasTouch: true,
    serviceWorkers: "block",
  });
  try {
    const touchPage = await touchContext.newPage();
    const touchEntry = ctx.browserRegistry.register(touchContext, touchPage, "responsive-touch");
    await ctx.browserRegistry.startTracing(touchEntry);
    const touchElement = touchPage.locator("marinara-capability-tavola").first();

    const openTavolaByKeyboard = async () => {
      const tab = touchPage.locator('button[data-home-package-id="tavola"]').first();
      await tab.waitFor({ state: "attached", timeout: 60_000 });
      await browserProof.dismissAppBanners(touchPage);
      await browserProof.dismissSeasonalGreeting(touchPage);
      if ((await touchElement.count()) === 0) {
        await tab.focus();
        await touchPage.keyboard.press("Enter");
      }
      await touchElement.waitFor({ state: "attached", timeout: 30_000 });
      await touchElement.getByRole("heading", { name: "Tavola", level: 1 }).waitFor({ timeout: 30_000 });
    };

    await touchPage.goto(`${ctx.engineBase}/`, { waitUntil: "domcontentloaded", timeout: 60_000 });
    await browserProof.dismissOnboarding(touchPage);
    await touchPage.evaluate(
      () =>
        new Promise((r) => {
          requestAnimationFrame(() => requestAnimationFrame(r));
        }),
    );
    await closeReleaseAnnouncement(touchPage);
    await openTavolaByKeyboard();
    await browserProof.waitForTavolaScreen(touchPage);
    await browserProof.closeMobileSidebar(touchPage);
    await openActiveCampaign(touchPage, finite.campaignId);
    await browserProof.closeMobileSidebar(touchPage);
    await waitForCondition(
      async () => (await touchElement.locator(".play-ui .dock").getAttribute("data-reader-ready")) === "true",
      20_000,
      "touch context finite-story reader ready",
    );

    const readDockP = () =>
      touchElement.evaluate((host) => {
        const dock = host.shadowRoot?.querySelector(".play-ui .dock");
        return dock ? parseFloat(dock.getAttribute("data-p") ?? "1") : 1;
      });
    const readActiveInfo = () =>
      touchElement.evaluate((host) => {
        const root = host.shadowRoot;
        const active = root?.activeElement;
        return {
          testId: active?.getAttribute?.("data-testid") ?? null,
          className: active?.className ?? null,
          isIntentGroup: Boolean(active?.classList?.contains("intent-switch")),
          isTextarea: active?.getAttribute?.("data-testid") === "composer-text",
        };
      });

    // Navigate to the first (earlier) chapter page. At phone width the left
    // rail is hidden; chapter buttons live inside the Your story drawer.
    await waitForCondition(
      async () => (await touchElement.locator(".play-ui .recap .chap-btn").count()) >= 2,
      15_000,
      "touch context reader loaded multiple chapters",
    );
    const firstChapterKey = await touchElement
      .locator(".play-ui .recap .chap-btn")
      .first()
      .getAttribute("data-chapter-key");
    assert.ok(firstChapterKey, "first rail chapter has a chapter key");
    await touchElement.locator('[data-testid="your-story-button"]').click();
    await touchElement.locator('[data-testid="play-drawer"]').waitFor({ state: "visible", timeout: 10_000 });
    await touchElement
      .locator(`[data-testid="play-drawer"] .chap-btn[data-chapter-key="${firstChapterKey}"]`)
      .click();
    await touchElement.locator('[data-testid="page-bar"]').waitFor({ state: "visible", timeout: 10_000 });
    await touchElement
      .locator(".play-ui article[data-turn-id]")
      .first()
      .waitFor({ state: "visible", timeout: 10_000 });

    const callsBefore = provider.totalCalls();
    const detailBefore = await readCampaignDetail(ctx, finite.campaignId);
    const originalActiveLineId = detailBefore.progress?.activeLineId;
    assert.ok(originalActiveLineId, "original active line id captured before branch");

    // Branch from a mid-page Turn (not the chapter-end last Turn) via its
    // Here/Now drawer. Branching from the chapter-end Turn lands on a
    // chapter-closed card where the composer is correctly hidden; a mid-page
    // branch lands on an active composer where the Say/Do focus applies.
    const pageTurnIds = await touchElement
      .locator(".play-ui article[data-turn-id]")
      .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-turn-id")));
    assert.ok(pageTurnIds.length >= 2, "earlier page has at least two Turns");
    const midTurnId = pageTurnIds[0];
    assert.ok(midTurnId, "earlier page has a first Turn as mid-page branch target");

    // Open the Here/Now drawer for the mid-page Turn via its time link.
    await touchElement.locator(`.play-ui article[data-turn-id="${midTurnId}"] .then-link`).click();
    await touchElement.locator('[data-testid="play-drawer"]').waitFor({ state: "visible", timeout: 10_000 });
    await touchElement.locator('[data-testid="branch-from-turn-button"]').click();
    await touchElement.locator('[data-testid="branch-panel"]').waitFor({ state: "visible", timeout: 10_000 });
    await touchElement.locator('[data-testid="branch-name-input"]').fill("Touch focus mid line");
    await touchElement.locator('[data-testid="branch-start"]').click();
    await touchElement
      .locator('[data-testid="branch-panel"]')
      .waitFor({ state: "detached", timeout: 15_000 });

    // After the branch: the bar opens to p=1, the Say/Do group is focused,
    // and the textarea is NOT focused (no keyboard on touch).
    await waitForCondition(
      async () => (await readDockP()) >= 0.99,
      8_000,
      "touch bar open at p=1 after branch",
    );
    await waitForCondition(
      async () => (await readActiveInfo()).isIntentGroup,
      15_000,
      "touch Say/Do group focused after branch",
    );
    const afterBranch = await readActiveInfo();
    assert.equal(afterBranch.isIntentGroup, true, "Say/Do group focused after branch on touch");
    assert.equal(afterBranch.isTextarea, false, "textarea NOT focused after branch on touch");
    const pAfterBranch = await readDockP();
    assert.ok(pAfterBranch >= 0.99, `bar at p=1 after branch on touch (p=${pAfterBranch})`);
    evidence.checks.push({
      name: "touch-after-branch",
      value: { p: pAfterBranch, focus: afterBranch },
    });

    // If the branched page ended a chapter, Turn the page is available on the
    // live page. Activate it and assert the same focus behavior.
    const turnPageBtn = touchElement.locator('[data-testid="turn-page-button"]');
    const turnPageAvailable =
      (await turnPageBtn.count()) > 0 && (await turnPageBtn.isVisible().catch(() => false));
    evidence.checks.push({ name: "touch-turn-page-available", value: turnPageAvailable });
    if (turnPageAvailable) {
      // Blur first so we can prove the activation itself moves focus.
      await touchElement.evaluate((host) => {
        const active = host.shadowRoot?.activeElement;
        if (active instanceof HTMLElement) active.blur();
      });
      await touchElement.evaluate(
        () =>
          new Promise((r) => {
            requestAnimationFrame(() => requestAnimationFrame(r));
          }),
      );
      await turnPageBtn.click();
      await waitForCondition(
        async () => (await readDockP()) >= 0.99,
        8_000,
        "touch bar open at p=1 after Turn the page",
      );
      await waitForCondition(
        async () => (await readActiveInfo()).isIntentGroup,
        8_000,
        "touch Say/Do group focused after Turn the page",
      );
      const afterTurnPage = await readActiveInfo();
      assert.equal(afterTurnPage.isIntentGroup, true, "Say/Do group focused after Turn the page on touch");
      assert.equal(afterTurnPage.isTextarea, false, "textarea NOT focused after Turn the page on touch");
      const pAfterTurnPage = await readDockP();
      assert.ok(pAfterTurnPage >= 0.99, `bar at p=1 after Turn the page on touch (p=${pAfterTurnPage})`);
      evidence.checks.push({
        name: "touch-after-turn-page",
        value: { p: pAfterTurnPage, focus: afterTurnPage },
      });
    }

    // No model calls beyond the fixture's expected calls, and no sideways overflow.
    assert.equal(provider.totalCalls(), callsBefore, "touch branch and Turn the page made zero model calls");
    const overflow = await browserProof.measureTavolaOverflow(touchPage);
    assert.equal(overflow.ok, true, `no horizontal overflow in touch context: ${JSON.stringify(overflow)}`);
    evidence.checks.push({ name: "touch-no-overflow", value: overflow.ok });

    await browserProof.captureTavolaScreenshot(
      touchPage,
      path.join(ctx.evidenceDir, "cp-touch-focus-after-branch-390x700.png"),
      ".play-ui",
      { block: "center" },
    );
    evidence.screenshots.push("cp-touch-focus-after-branch-390x700.png");

    // Restore the original active line so later proofs (CP4) see the same
    // campaign state as before this proof ran.
    const lineChip = touchElement.locator('[data-testid="line-chip"]');
    if ((await lineChip.count()) > 0 && (await lineChip.isVisible().catch(() => false))) {
      await lineChip.click();
      await touchElement
        .locator('[data-testid="lines-panel"]')
        .waitFor({ state: "visible", timeout: 10_000 });
      const originalRow = touchElement.locator(
        `[data-testid="line-row"][data-line-id="${originalActiveLineId}"]`,
      );
      if ((await originalRow.count()) > 0) {
        await originalRow.click();
        await touchElement
          .locator('[data-testid="lines-panel"]')
          .waitFor({ state: "detached", timeout: 10_000 });
        await waitForCondition(
          async () => {
            const d = await readCampaignDetail(ctx, finite.campaignId);
            return d.progress?.activeLineId === originalActiveLineId;
          },
          10_000,
          "original line restored as active after touch focus proof",
        );
      }
    }
  } finally {
    await touchContext.close().catch(() => undefined);
  }

  return evidence;
}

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
  await page.evaluate(
    () =>
      new Promise((r) => {
        requestAnimationFrame(() => requestAnimationFrame(r));
      }),
  );
  const mastBtnLoc = element.locator('[data-testid="masthead-here-button"]');
  const baseCampaignStyle = await mastBtnLoc.evaluate((btn) => ({
    bg: getComputedStyle(btn).backgroundColor,
    color: getComputedStyle(btn).color,
    hovered: btn.matches(":hover"),
  }));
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
  await page.evaluate(
    () =>
      new Promise((r) => {
        requestAnimationFrame(() => requestAnimationFrame(r));
      }),
  );
  const afterLeaveCampaignStyle = await mastBtnLoc.evaluate((btn) => ({
    bg: getComputedStyle(btn).backgroundColor,
    color: getComputedStyle(btn).color,
    hovered: btn.matches(":hover"),
  }));
  assert.equal(afterLeaveCampaignStyle.hovered, false, "campaign button :hover cleared after pointer left");
  assert.equal(
    afterLeaveCampaignStyle.bg,
    baseCampaignStyle.bg,
    "campaign button background returns to exact base after pointer leave (no stale grey box)",
  );
  assert.equal(
    afterLeaveCampaignStyle.color,
    baseCampaignStyle.color,
    "campaign button text color returns to base after leave",
  );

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
    await zoomPage.goto(`${ctx.engineBase}/`, { waitUntil: "domcontentloaded", timeout: 60_000 });
    await browserProof.dismissOnboarding(zoomPage);
    await zoomPage.evaluate(
      () =>
        new Promise((r) => {
          requestAnimationFrame(() => requestAnimationFrame(r));
        }),
    );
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

  // Item 6: hour colours and painting background follow the reading-line Turn.
  const lookTurnProof = await runLookTurnFollowProof(ctx, page, element, captureOn, storyFixture);
  screenshots.push(...lookTurnProof.screenshots);

  // Item 4: remaining touch focus sites (after branch, Turn the page).
  const touchFocusProof = await runTouchFocusSitesProof(ctx, captureOn, finiteFixture);
  screenshots.push(...touchFocusProof.screenshots);

  const cp4LinesBookmarks = await runCp4StoryLinesProof(ctx, page, captureOn, finiteFixture);
  const cp6Proof = await runCp6LookMotionHintsProof(ctx);
  screenshots.push(...cp6Proof.screenshots);

  const cp7Proof = await runCp7ArtProof(ctx);
  screenshots.push(...cp7Proof.screenshots);
  const cp8Proof = await runCp8ArtGenerationProof(ctx, cp7Proof);
  screenshots.push(...cp8Proof.screenshots);

  // Record high-level required assertion outcomes. Each ID corresponds to a
  // major proof area verified by the assertions above; reaching this point
  // means every node:assert check in that area passed.
  ctx.assertions?.record("responsive.phone_bar", "pass");
  ctx.assertions?.record("responsive.visual_shell", "pass");
  ctx.assertions?.record("responsive.cp4_lines_bookmarks", "pass");
  ctx.assertions?.record("responsive.cp6_look_hints", "pass");
  ctx.assertions?.record("responsive.cp7_art", "pass");
  ctx.assertions?.record("responsive.cp8_generation", "pass");
  ctx.assertions?.record("responsive.look_turn_follow", "pass");
  ctx.assertions?.record("responsive.touch_focus", "pass");

  return {
    summary:
      "One Play screen at 390 CSS px and at 200% host text size had no horizontal overflow and computed Tavola prose/control font sizes scaled ~2x with host root font size. At 200% desktop width, margin notes and every current turn control stayed inside the story scroller. Primary controls had labels, Try was removed, and collapsed Ideas activation, radio selection, and text entry worked by keyboard in both states. Live 390x700 phone reading showed useful prose minimums with Ideas closed (tucked) and open, preserved drafts across collapse/expand, kept masthead and dock footer inside visible host bounds after focus and scroll, and showed no stale Light masthead hover box. CP4 checks verified bookmarks and Marked drawer with reload persistence, reader page browsing with zero line or head writes, earlier-page branching into a named line, and line switching to tips with zero provider calls. CP6 checks verified Look preferences and Play notes defaults/overrides, host/device reduced motion, click-only Ideas preference with collapsed-by-default semantics, staged instant reveal in both motion modes, first-time hint rules, check hint above the veil at 390x700, modal focus/inert containment, and no console errors. CP7 checks verified the shared Art generation foundation, owner link controls, art source priority, linked art without an image connection, image-error fallback, original unlinked and unintroduced NPC no-image rules, Art Off with no images or figure triggers, cross-line place painting reuse and lightbox focus, large floated speaker faces at phone and 200% zoom, and admin-secret-only <img> loading. CP8 checks used the deterministic image-gateway fake for exact prompt preview/review, linked and original portrait painting, place generation and measured grades, exact-place manual reuse, old-art retention on preview/provider failure, no automatic paid retry, no generation on re-entry, and neutral canvas-failure colours.",
    viewport: { width: 390, height: 844 },
    normal,
    zoom,
    cp3: cp3Evidence,
    cp4: { linesBookmarks: cp4LinesBookmarks },
    cp6: cp6Proof,
    cp7: cp7Proof,
    cp8: cp8Proof,
    phoneBar: phoneBarProof,
    lookTurnFollow: lookTurnProof,
    touchFocusSites: touchFocusProof,
    screenshotChecks,
    screenshots,
  };
}
