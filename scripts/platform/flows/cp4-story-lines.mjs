import assert from "node:assert/strict";
import path from "node:path";
import * as browserProof from "../browser-proof.mjs";
import {
  ensureBrowserPage,
  ensureEngineHome,
  ensureScriptedProviderAndConnection,
  openActiveCampaign,
  readCampaignDetail,
  waitForCampaignDetail,
  waitForCondition,
} from "./shared.mjs";
import { clickLiveLineChip } from "./responsive-helpers.mjs";
import { buildFiniteLinesFixture } from "./fixtures.mjs";
import { importFixtureEnvelope } from "./fixture-kit.mjs";

// CP4 story lines and bookmarks proof (bookmarks, Marked drawer, named lines,
// earlier-page branch), factored out of the former responsive.mjs monolith
// into its own selectable step with its own fixture import.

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

export { runCp4StoryLinesProof };

// Selectable step entry: imports its own finite-lines fixture campaign through
// the real API with explicit role connections, then runs the CP4 lines and
// bookmarks proof on the shared page. No state is shared with any other step.
export async function runCp4LinesStep(ctx) {
  const page = await ensureBrowserPage(ctx);
  const connection = await ensureScriptedProviderAndConnection(ctx);
  assert.ok(ctx.scriptedProvider, "scripted provider is available for the cp4_lines step");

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
  ctx.assertions?.record("cp4_lines.fixture_import", "pass");

  // Load the Engine home so the campaigns list fetches with the fixture row
  // present, then retire every first-run hint in this browser context so hint
  // popovers cannot intercept the proof's chip and drawer clicks. First-run
  // hint rules are covered by the CP6 hint proof in its own context.
  await ensureEngineHome(page, ctx.engineBase);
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
  await browserProof.reloadTavola(page);

  const screenshots = [];
  const captureOn = async (targetPage, name, selector, options = {}) => {
    const check = await browserProof.captureTavolaScreenshot(
      targetPage,
      path.join(ctx.evidenceDir, name),
      selector,
      options,
    );
    screenshots.push(name);
    return check;
  };

  const proof = await runCp4StoryLinesProof(ctx, page, captureOn, finiteFixture);
  ctx.assertions?.record("cp4_lines.proof", "pass");
  return {
    summary:
      "CP4 checks verified bookmarks and the Marked drawer with reload persistence, reader page browsing with zero line or head writes, earlier-page branching into a named line, and line switching to tips with zero provider calls.",
    cp4: { linesBookmarks: proof },
    screenshots,
  };
}
