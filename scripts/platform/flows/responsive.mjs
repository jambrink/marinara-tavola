import assert from "node:assert/strict";
import { readFile, rm } from "node:fs/promises";
import path from "node:path";
import * as browserProof from "../browser-proof.mjs";
import { delay } from "../support.mjs";
import {
  createUiHelpers,
  ensureBrowserPage,
  grantClipboardPermissions,
  openActiveCampaign,
  phoneProseVisibility,
  readCampaignDetail,
  readClipboardText,
  shellFitSnapshot,
  waitForCampaignDetail,
  waitForCondition,
} from "./shared.mjs";
import { runInShellBandProof } from "./cp3-bands.mjs";
import { runCp6LookMotionHintsProof } from "./cp6-look-hints.mjs";
import { runCp7ArtProof } from "./cp7-art.mjs";
import { runCp8ArtGenerationProof } from "./cp8-art-generation.mjs";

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
  const tucked = await page.evaluate(() => {
    const root = document.querySelector("marinara-capability-tavola")?.shadowRoot;
    return Boolean(root?.querySelector(".play-ui .dock")?.classList.contains("tucked"));
  });
  if (tucked) {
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
        return Boolean(
          send && dock && !dock.classList.contains("tucked") && send.getBoundingClientRect().height > 0,
        );
      }),
    8_000,
    "phone dock expanded deliberately with visible Send control",
  );
  await delay(120);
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
  await delay(200);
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
  const fonts = await readComputedFonts(page);
  return {
    overflow,
    controls,
    fonts,
    keyboard: {
      ideaCollapsed: true,
      ideaActivated: ideaFilledComposer,
      ideaKind,
      radioSelectedByKeyboard: true,
      textEntryWorks: true,
    },
  };
}

async function runCp4StoryLinesProof(ctx, page, captureOn) {
  const finite = ctx.flowResults.finite_story;
  assert.ok(finite?.campaignId && finite?.campaignTitle, "finite_story campaign available for CP4 checks");
  const campaignId = finite.campaignId;
  const element = page.locator("marinara-capability-tavola").first();
  const provider = ctx.scriptedProvider;
  const playDrawer = element.locator('[data-testid="play-drawer"]');

  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.setViewportSize({ width: 1440, height: 900 });
  await delay(200);
  await browserProof.reloadTavola(page);
  await openActiveCampaign(page, finite.campaignTitle);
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
  await openActiveCampaign(page, finite.campaignTitle);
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
  await delay(200);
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

  // If the chosen page ended a chapter, the live chapter-closed state shows Turn the page locally first.
  const turnPageAfterBranch = element.locator('[data-testid="turn-page-button"]');
  if ((await turnPageAfterBranch.count()) > 0 && (await turnPageAfterBranch.isVisible().catch(() => false))) {
    await turnPageAfterBranch.click();
  }
  const chip = element.locator('[data-testid="line-chip"]');
  await chip.waitFor({ state: "visible", timeout: 10_000 });
  await waitForCondition(
    async () => ((await chip.textContent()) ?? "").includes("Platform side line"),
    10_000,
    "line chip shows the new line name",
  );

  // 5. Lines drawer lists every real line; selecting the original line opens its own tip.
  await chip.click();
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
    const tp = element.locator('[data-testid="turn-page-button"]');
    if ((await tp.count()) > 0 && (await tp.isVisible().catch(() => false))) {
      await tp.click();
    }
    const chipAfter = element.locator('[data-testid="line-chip"]');
    await chipAfter.waitFor({ state: "visible", timeout: 10_000 });
    await waitForCondition(
      async () => ((await chipAfter.textContent()) ?? "").includes(expectedLineName),
      10_000,
      `${label}: Play line chip shows updated line name ${expectedLineName}`,
    );
    await chipAfter.click();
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

export async function runResponsiveStep(ctx) {
  const storyTitle = ctx.flowResults.story?.campaignTitle;
  assert.ok(
    typeof storyTitle === "string" && storyTitle.length > 0,
    "story campaign title is available for the Play check",
  );
  const page = await ensureBrowserPage(ctx);
  const ui = createUiHelpers(ctx, page);
  const element = ui.element;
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
    await delay(120);
  };

  // Desktop 1440x900 shell fit in visible host area after focus and inner/outer scroll.
  await page.setViewportSize({ width: 1440, height: 900 });
  await delay(350);
  await setTheme("theme-dark");
  const desktopFitInitial = await assertShellFit(page, "1440x900 Dark initial");
  await element.locator('[data-testid="here-now-bar"]').focus();
  await delay(200);
  const fitAfterHereFocus = await assertShellFit(page, "1440x900 after here-now focus");
  await element.locator('[data-testid="composer-text"]').focus();
  await delay(200);
  const fitAfterTextareaFocus = await assertShellFit(page, "1440x900 after composer focus");
  await element.evaluate((host) => {
    const root = host.shadowRoot;
    const sc = root.querySelector('[data-testid="story-scroll"]');
    sc.scrollTop = sc.scrollHeight;
    sc.dispatchEvent(new Event("scroll"));
  });
  await delay(250);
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
  await delay(300);
  const fitAfterInnerAndOuterScroll = await assertShellFit(page, "1440x900 after inner and outer scroll");
  await captureOn(page, "cp3-live-1440-dark.png", ".play-ui", { block: "center" });
  const desktopFitAfterCapture = await assertShellFit(page, "1440x900 Dark after screenshot scroll");

  await setTheme("theme-light");
  const desktopFitLight = await assertShellFit(page, "1440x900 Light initial");
  // Light masthead hover check with pointer moved away: no stale grey box after leave.
  await page.mouse.move(2, 2);
  await delay(200);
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
  await delay(150);
  const hoverCampaignStyle = await mastBtnLoc.evaluate((btn) => ({
    bg: getComputedStyle(btn).backgroundColor,
    hovered: btn.matches(":hover"),
  }));
  assert.equal(hoverCampaignStyle.hovered, true, "campaign button hover state active while pointer over it");
  await page.mouse.move(2, 2);
  await delay(250);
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
  await delay(150);
  const baseLookStyle = await lookBtnLoc.evaluate((btn) => ({
    bg: getComputedStyle(btn).backgroundColor,
    borderColor: getComputedStyle(btn).borderColor,
    color: getComputedStyle(btn).color,
  }));
  await lookBtnLoc.hover();
  await delay(120);
  await page.mouse.move(2, 2);
  await delay(250);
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
  await delay(400);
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
      "composer-text",
    5_000,
    "strip click focuses composer textarea deliberately",
  );
  await composerLoc.fill("");

  // Open Ideas deliberately in expanded phone dock and measure visible prose.
  await element.locator('[data-testid="ideas-toggle"]').click();
  await waitForCondition(
    async () => {
      const v = await phoneProseVisibility(page);
      return Boolean(v && v.ideasOpen === true && !v.tucked);
    },
    5_000,
    "Ideas open in expanded phone dock",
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
  await delay(300);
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
    const openedBaselineZoom = await browserProof.openCampaignViaUi(zoomPage, storyTitle);
    assert.equal(openedBaselineZoom.screen, "play", "baseline story campaign opens in Play at 100%");
    await browserProof.closeMobileSidebar(zoomPage);
    await zoomPage.setViewportSize({ width: 390, height: 844 });
    await delay(400);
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
    if (
      await zoomShellElement
        .locator('[data-testid="play-back"]')
        .isVisible()
        .catch(() => false)
    ) {
      await zoomShellElement.locator('[data-testid="play-back"]').click();
    }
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
    await delay(400);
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

  const bandProof = await runInShellBandProof(ctx, page);
  screenshots.push(...bandProof.screenshots);

  const cp4LinesBookmarks = await runCp4StoryLinesProof(ctx, page, captureOn);
  const cp6Proof = await runCp6LookMotionHintsProof(ctx);
  screenshots.push(...cp6Proof.screenshots);

  const cp7Proof = await runCp7ArtProof(ctx);
  screenshots.push(...cp7Proof.screenshots);
  const cp8Proof = await runCp8ArtGenerationProof(ctx, cp7Proof);
  screenshots.push(...cp8Proof.screenshots);

  return {
    summary:
      "One Play screen at 390 CSS px and at 200% host text size had no horizontal overflow and computed Tavola prose/control font sizes scaled ~2x with host root font size. At 200% desktop width, margin notes and every current turn control stayed inside the story scroller. Primary controls had labels, Try was removed, and collapsed Ideas activation, radio selection, and text entry worked by keyboard in both states. Live 390x700 phone reading showed useful prose minimums with Ideas closed (tucked) and open, preserved drafts across collapse/expand, kept masthead and dock footer inside visible host bounds after focus and scroll, and showed no stale Light masthead hover box. Stored roll bands rendered and were screenshotted in the real phone shell. CP4 checks verified bookmarks and Marked drawer with reload persistence, reader page browsing with zero line or head writes, earlier-page branching into a named line, and line switching to tips with zero provider calls. CP6 checks verified Look preferences and Play notes defaults/overrides, host/device reduced motion, click-only Ideas preference with collapsed-by-default semantics, staged instant reveal in both motion modes, first-time hint rules, check hint above the veil at 390x700, modal focus/inert containment, and no console errors. CP7 checks verified the shared Art generation foundation, owner link controls, art source priority, linked art without an image connection, image-error fallback, original unlinked and unintroduced NPC no-image rules, Art Off with no images or figure triggers, cross-line place painting reuse and lightbox focus, large floated speaker faces at phone and 200% zoom, and admin-secret-only <img> loading. CP8 checks used the deterministic image-gateway fake for exact prompt preview/review, linked and original portrait painting, place generation and measured grades, exact-place manual reuse, old-art retention on preview/provider failure, no automatic paid retry, no generation on re-entry, and neutral canvas-failure colours.",
    viewport: { width: 390, height: 844 },
    normal,
    zoom,
    cp3: { ...cp3Evidence, inShellBands: bandProof },
    cp4: { linesBookmarks: cp4LinesBookmarks },
    cp6: cp6Proof,
    cp7: cp7Proof,
    cp8: cp8Proof,
    screenshotChecks,
    inShellCaptures: bandProof.captures,
    screenshots,
  };
}
