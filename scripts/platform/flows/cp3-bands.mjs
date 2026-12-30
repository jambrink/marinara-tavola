import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import path from "node:path";
import * as browserProof from "../browser-proof.mjs";
import { delay, restartEngine, sha256Hex } from "../support.mjs";
import { CHECK_BAND_LABELS, rollCheck } from "../../../src/core/check.ts";
import {
  buildChapterPages,
  flattenReaderChunks,
  turnChapterRef,
  turnPlainText,
} from "../../../src/client/reader/model.ts";
import { formatReaderTurnRoll } from "../../../src/client/reader/page.ts";
import { SCRIPTED_DECISIONS, SCRIPTED_MARKERS } from "../scripted-provider.mjs";
import {
  ensureScriptedProviderAndConnection,
  grantClipboardPermissions,
  offerForScriptedDecision,
  openActiveCampaign,
  readCampaignDetail,
  readClipboardText,
  readRawCampaignSeed,
  resetTavolaSettingsDefaults,
  waitForCampaignDetail,
  waitForCondition,
} from "./shared.mjs";

const BAND_SPECS = [
  {
    key: "critical_success",
    label: CHECK_BAND_LABELS.critical_success,
    slug: "critical-success",
    matches: (r) => r.band === "critical_success" && r.dice[0] === 20,
  },
  {
    key: "success",
    label: CHECK_BAND_LABELS.success,
    slug: "success",
    matches: (r) => r.band === "success" && r.dice[0] !== 20,
  },
  {
    key: "miss",
    label: CHECK_BAND_LABELS.miss,
    slug: "miss",
    matches: (r) => r.band === "miss" && r.dice[0] !== 1,
  },
  {
    key: "critical_miss",
    label: CHECK_BAND_LABELS.critical_miss,
    slug: "critical-miss",
    matches: (r) => r.band === "critical_miss" && r.dice[0] === 1,
  },
];

async function setShellTheme(page, element, themeTestId) {
  await element.locator('[data-testid="look-button"]').click();
  await element.locator('[data-testid="play-drawer"]').waitFor({ state: "visible", timeout: 10_000 });
  await element.locator(`[data-testid="${themeTestId}"]`).click();
  await page.keyboard.press("Escape");
  await element.locator('[data-testid="play-drawer"]').waitFor({ state: "detached", timeout: 10_000 });
  await page.mouse.move(2, 2);
  await delay(150);
}

export async function runInShellBandProof(ctx, page) {
  const connection = await ensureScriptedProviderAndConnection(ctx);
  await grantClipboardPermissions(ctx);
  // Earlier proof flows leave completed in-memory jobs in JobManager (64-job cap
  // with 10-minute TTL). Restart the isolated Engine so band search starts with a
  // fresh in-memory job table while all durable documents stay intact on disk.
  const initialRestart = await restartEngine(ctx.engineBase, ctx.engineProcess);
  assert.equal(initialRestart.bootIdChanged, true, "Engine restart before band proof changed bootId");
  let midSearchRestarts = 0;
  await browserProof.reloadTavola(page);
  await browserProof.backToCampaigns(page);
  await resetTavolaSettingsDefaults(ctx);
  await browserProof.newCampaignViaUi(page);
  const bandTitle = "CP3 Stored Roll Bands";
  await browserProof.fillSetupFields(page, {
    title: bandTitle,
    premise: `A fogbound harbor waits under a dark lantern tower. ${SCRIPTED_MARKERS.opening}`,
    tone: "tense and plain",
    writingDirections: "Keep sentences direct.",
    playerName: "Mara",
    playerDescription: "A ferry pilot with a steady hand.",
    contentBoundaries: "Harbor mystery without graphic injury.",
    storyPitch:
      "A fogbound harbor waits for the last ferry. Follow the harbor warden and learn why the tower light failed before dawn.",
  });
  await browserProof.selectConnectionViaUi(page, connection.displayName);
  const started = await browserProof.startTypedCampaignViaUi(page);
  const campaignId = started.createBody.campaign.id;
  const openingTurnId = started.openingBody.turnId;
  await waitForCampaignDetail(
    ctx,
    campaignId,
    (detail) => detail.progress?.headTurnId === openingTurnId && detail.progress?.inflightJobId === null,
    "band campaign opening head",
    45_000,
  );
  const seed = await readRawCampaignSeed(ctx, campaignId);
  const offer = offerForScriptedDecision(SCRIPTED_DECISIONS.checkRoll);

  let reqCounter = 0;
  const nextReqId = (tag) =>
    `b${tag}${Date.now().toString(36)}${reqCounter++}${randomBytes(4).toString("hex")}`;

  const waitJobCommitted = async (jobId, label) => {
    const deadline = Date.now() + 40_000;
    let last = null;
    while (Date.now() < deadline) {
      const res = await ctx.api(`/api/tavola/jobs/${encodeURIComponent(jobId)}`);
      assert.equal(res.status, 200, `${label} job GET status`);
      last = res.json;
      if (last?.status !== "running" && last?.status !== "committing") break;
      await delay(60);
    }
    assert.equal(last?.status, "committed", `${label} job committed: ${JSON.stringify(last)}`);
    return last;
  };

  const found = {};
  let attempts = 0;
  let rollsResolved = 0;
  const maxAttempts = 300;
  while (attempts < maxAttempts && BAND_SPECS.some((spec) => !found[spec.key])) {
    attempts += 1;
    if (attempts > 1 && (attempts - 1) % 20 === 0) {
      // Between fully committed attempts (inflightJobId null): bound in-memory job growth.
      const midRestart = await restartEngine(ctx.engineBase, ctx.engineProcess);
      assert.equal(midRestart.bootIdChanged, true, "mid-search Engine restart changed bootId");
      midSearchRestarts += 1;
    }
    const before = await readCampaignDetail(ctx, campaignId);
    assert.equal(
      before.headTurn?.stateAfter?.pendingCheck ?? null,
      null,
      "band search starts with no pending check",
    );
    const actStart = await ctx.api(`/api/tavola/campaigns/${encodeURIComponent(campaignId)}/turns`, {
      method: "POST",
      body: {
        requestId: nextReqId("a"),
        expectedHeadRequestId: before.progress.headRequestId,
        action: {
          kind: "do",
          text: `Cross the wet quay planks toward the tower. ${SCRIPTED_MARKERS.checkRoll}`,
        },
      },
    });
    assert.equal(actStart.status, 202, `band search act start status: ${JSON.stringify(actStart.json)}`);
    const actTurnId = actStart.json.turnId;
    await waitJobCommitted(actStart.json.jobId, `band act ${attempts}`);
    const actDetail = await waitForCampaignDetail(
      ctx,
      campaignId,
      (d) => d.progress?.headTurnId === actTurnId && d.progress?.inflightJobId === null,
      `band act ${attempts} committed head`,
      30_000,
    );
    const pending = actDetail.headTurn?.stateAfter?.pendingCheck ?? null;
    if (!pending) continue;

    const checkId = pending.id;
    const predicted = rollCheck({ seed, checkId, offer, sha256: sha256Hex });
    const rollStart = await ctx.api(`/api/tavola/campaigns/${encodeURIComponent(campaignId)}/roll`, {
      method: "POST",
      body: {
        requestId: nextReqId("r"),
        expectedHeadRequestId: actDetail.progress.headRequestId,
        checkId,
      },
    });
    assert.equal(rollStart.status, 202, `band roll start status: ${JSON.stringify(rollStart.json)}`);
    const rollTurnId = rollStart.json.turnId;
    await waitJobCommitted(rollStart.json.jobId, `band roll ${attempts}`);
    const rollDetail = await waitForCampaignDetail(
      ctx,
      campaignId,
      (d) => d.progress?.headTurnId === rollTurnId && d.progress?.inflightJobId === null,
      `band roll ${attempts} committed head`,
      30_000,
    );
    rollsResolved += 1;
    const storedRoll = rollDetail.headTurn?.roll;
    assert.ok(storedRoll, "stored roll present on committed Roll Turn");
    assert.deepEqual(
      { dice: storedRoll.dice, total: storedRoll.total, band: storedRoll.band },
      { dice: predicted.dice, total: predicted.total, band: predicted.band },
      "server stored roll matches deterministic rollCheck prediction",
    );
    for (const spec of BAND_SPECS) {
      if (!found[spec.key] && spec.matches(storedRoll)) {
        found[spec.key] = { turnId: rollTurnId, roll: storedRoll };
      }
    }
  }
  for (const spec of BAND_SPECS) {
    assert.ok(found[spec.key], `found stored ${spec.key} roll within ${maxAttempts} bounded checks`);
  }

  // Read all active-path reader pages from the API for expected copy text and chapter keys.
  const pagesNewestFirst = [];
  let beforeCursor = null;
  for (let i = 0; i < 20; i += 1) {
    const query = new URLSearchParams({ limit: "25" });
    if (beforeCursor) query.set("before", beforeCursor);
    const res = await ctx.api(
      `/api/tavola/campaigns/${encodeURIComponent(campaignId)}/reader?${query.toString()}`,
    );
    assert.equal(res.status, 200, "band reader API page status");
    const pageBody = res.json;
    pagesNewestFirst.push(pageBody);
    beforeCursor = pageBody.before;
    if (beforeCursor === null) break;
  }
  const allReaderTurns = flattenReaderChunks(pagesNewestFirst);
  const chapterPages = buildChapterPages(pagesNewestFirst);
  const lastTurn = allReaderTurns[allReaderTurns.length - 1];
  const liveChapterKey = turnChapterRef(lastTurn).key;

  const expectedByBand = {};
  for (const spec of BAND_SPECS) {
    const apiTurn = allReaderTurns.find((t) => t.id === found[spec.key].turnId);
    assert.ok(apiTurn, `reader includes stored roll Turn for ${spec.key}`);
    assert.ok(apiTurn.roll && apiTurn.roll.band === spec.key, `reader Turn roll band is ${spec.key}`);
    assert.equal(apiTurn.roll.dice[0], found[spec.key].roll.dice[0], "reader die matches stored die");
    const canonical = formatReaderTurnRoll(apiTurn, allReaderTurns);
    assert.ok(canonical, `canonical roll format for ${spec.key}`);
    assert.equal(canonical.band, spec.key);
    const ref = turnChapterRef(apiTurn);
    expectedByBand[spec.key] = {
      turnId: apiTurn.id,
      band: spec.key,
      bandLabel: canonical.bandLabel,
      canonicalLine: canonical.line,
      dieFace: canonical.dieFace,
      title: canonical.title,
      total: apiTurn.roll.total,
      diceText: apiTurn.roll.dice.join(", "),
      chapterKey: ref.key,
      expectedPlain: turnPlainText(apiTurn, allReaderTurns),
    };
    assert.equal(canonical.bandLabel, spec.label, "canonical band label matches CHECK_BAND_LABELS");
  }

  // Open band campaign in the real Play shell at 390x700 phone size.
  await browserProof.reloadTavola(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await delay(200);
  await openActiveCampaign(page, bandTitle);
  await page.setViewportSize({ width: 390, height: 700 });
  await delay(400);
  await browserProof.closeMobileSidebar(page);
  const element = page.locator("marinara-capability-tavola").first();
  await element.locator('[data-testid="story"]').waitFor({ state: "visible", timeout: 15_000 });
  await waitForCondition(
    async () => (await element.locator(".play-ui .dock").getAttribute("data-reader-ready")) === "true",
    10_000,
    "band campaign reader ready at live tip",
  );

  const detailBeforeBrowse = await readCampaignDetail(ctx, campaignId);
  const headBeforeBrowse = detailBeforeBrowse.progress.headTurnId;
  const callsBeforeBrowse = ctx.scriptedProvider?.totalCalls() ?? null;

  // Load all older chunks so every chapter is in the reader's chapter pages.
  let navigatedToFirstLoaded = false;
  for (let iter = 0; iter < 40; iter += 1) {
    const loadBtn = element.locator('[data-testid="load-earlier-turns"]');
    // Read presence, loading state, and stream chunk identity in one shadow-root
    // snapshot. The button unmounts as soon as earlier chapters join the chapter
    // list, so separate locator calls can race on a detached button.
    const readLoadBtn = () =>
      element.evaluate((host) => {
        const root = host.shadowRoot;
        const btn = root?.querySelector('[data-testid="load-earlier-turns"]');
        const arts = Array.from(
          root?.querySelectorAll('[data-testid="story-scroll"] article[data-turn-id]') ?? [],
        );
        return {
          present: Boolean(btn),
          disabled: Boolean(btn?.disabled),
          articleCount: arts.length,
          firstArticleId: arts[0]?.getAttribute("data-turn-id") ?? null,
        };
      });
    const btnState = await readLoadBtn();
    if (btnState.present) {
      if (btnState.disabled) {
        await delay(200);
        continue;
      }
      // Require a real earlier-page GET response plus concrete chunk growth (or
      // button removal) and settled loading state. Never swallow click errors
      // or accept an immediately still-enabled button as a completed load.
      const responsePromise = page.waitForResponse(
        (candidate) => {
          if (candidate.request().method() !== "GET") return false;
          const url = new URL(candidate.url());
          return (
            /^\/api\/tavola\/campaigns\/[^/]+\/reader$/u.test(url.pathname) && url.searchParams.has("before")
          );
        },
        { timeout: 15_000 },
      );
      responsePromise.catch(() => undefined);
      await loadBtn.click({ timeout: 10_000 });
      const loadedResp = await responsePromise;
      assert.equal(loadedResp.status(), 200, "load-earlier reader GET status");
      await waitForCondition(
        async () => {
          const state = await readLoadBtn();
          if (!state.present) return true;
          const advanced =
            state.articleCount > btnState.articleCount ||
            (btnState.firstArticleId !== null && state.firstArticleId !== btnState.firstArticleId);
          return advanced && !state.disabled;
        },
        10_000,
        "load-earlier appended chunk and settled loading state",
      );
      continue;
    }
    if ((await element.locator('[data-testid="page-bar"]').count()) > 0) {
      const earlierBtn = element.locator('[data-testid="page-earlier"]');
      if (await earlierBtn.isEnabled()) {
        await earlierBtn.click();
        await delay(250);
        continue;
      }
      await delay(250);
      if ((await element.locator('[data-testid="load-earlier-turns"]').count()) > 0) continue;
      break;
    }
    if (!navigatedToFirstLoaded) {
      navigatedToFirstLoaded = true;
      await element.locator('[data-testid="your-story-button"]').click();
      const drawer = element.locator('[data-testid="play-drawer"]');
      await drawer.waitFor({ state: "visible", timeout: 10_000 });
      await drawer.locator(".chap-btn").first().click();
      await drawer.waitFor({ state: "detached", timeout: 10_000 });
      await delay(150);
      continue;
    }
    break;
  }

  // Return to live view and confirm every target chapter is now in the rail.
  const pageBarCount = await element.locator('[data-testid="page-bar"]').count();
  if (pageBarCount > 0) {
    await element.locator('[data-testid="page-present"]').click();
    await waitForCondition(
      async () => (await element.locator('[data-testid="page-bar"]').count()) === 0,
      10_000,
      "returned to live view after loading all earlier chunks",
    );
  }
  for (const spec of BAND_SPECS) {
    await element.locator('[data-testid="your-story-button"]').click();
    const drawer = element.locator('[data-testid="play-drawer"]');
    await drawer.waitFor({ state: "visible", timeout: 10_000 });
    assert.equal(
      await drawer.locator(`.chap-btn[data-chapter-key="${expectedByBand[spec.key].chapterKey}"]`).count(),
      1,
      `rail loaded chapter for ${spec.key}`,
    );
    await page.keyboard.press("Escape");
    await drawer.waitFor({ state: "detached", timeout: 10_000 });
  }

  const inShellScreenshots = [];
  const inShellCaptures = [];
  const styleSignatures = {};

  for (const theme of ["dark", "light"]) {
    await setShellTheme(page, element, `theme-${theme}`);
    for (const spec of BAND_SPECS) {
      const exp = expectedByBand[spec.key];
      // From live view, pick the band's chapter through the rail drawer.
      if ((await element.locator('[data-testid="page-bar"]').count()) > 0) {
        await element.locator('[data-testid="page-present"]').click();
        await waitForCondition(
          async () => (await element.locator('[data-testid="page-bar"]').count()) === 0,
          10_000,
          "back on live view before band navigation",
        );
      }
      await element.locator('[data-testid="your-story-button"]').click();
      const drawer = element.locator('[data-testid="play-drawer"]');
      await drawer.waitFor({ state: "visible", timeout: 10_000 });
      await drawer.locator(`.chap-btn[data-chapter-key="${exp.chapterKey}"]`).click();
      await drawer.waitFor({ state: "detached", timeout: 10_000 });
      if (exp.chapterKey !== liveChapterKey) {
        await element
          .locator('[data-testid="page-bar"]')
          .waitFor({ state: "visible", timeout: 10_000 })
          .catch(async (e) => {
            const dbg = await element.evaluate((host) => {
              const r = host.shadowRoot;
              return {
                pageBarCount: r.querySelectorAll('[data-testid="page-bar"]').length,
                pageBarWhere: r.querySelector('[data-testid="page-bar-where"]')?.textContent ?? null,
                chapterOpenKeys: [...r.querySelectorAll(".chapter-open, [data-page-key]")].map(
                  (n) => n.getAttribute("data-page-key") ?? n.className,
                ),
                chapBtns: [...r.querySelectorAll(".chap-btn")].map((b) => ({
                  key: b.getAttribute("data-chapter-key"),
                  cur: b.getAttribute("aria-current"),
                })),
                drawerOpen: Boolean(r.querySelector('[data-testid="play-drawer"]')),
              };
            });
            throw new Error(
              `band page-bar wait failed band=${spec.key} expChapter=${exp.chapterKey} liveChapter=${liveChapterKey} dbg=${JSON.stringify(dbg)} orig=${e.message}`,
            );
          });
      } else {
        await waitForCondition(
          async () => (await element.locator('[data-testid="page-bar"]').count()) === 0,
          10_000,
          "live chapter selected without earlier page bar",
        );
      }

      const article = element.locator(`article[data-turn-id="${exp.turnId}"]`);
      await article.waitFor({ state: "attached", timeout: 10_000 });
      assert.equal(await article.count(), 1, `one rendered article for ${spec.key} turn`);

      // Scroll story scroller (never outer host) so the roll band sits fully inside view.
      await element.evaluate((host, turnId) => {
        const root = host.shadowRoot;
        const sc = root.querySelector('[data-testid="story-scroll"]');
        const art = root.querySelector(`article[data-turn-id="${turnId}"]`);
        const bandEl = art?.querySelector(".roll-line");
        if (!sc || !bandEl) throw new Error("scroller or band line missing for band scroll");
        const sr = sc.getBoundingClientRect();
        const br = bandEl.getBoundingClientRect();
        sc.scrollTop = Math.max(0, sc.scrollTop + (br.top + br.height / 2 - (sr.top + sr.height * 0.42)));
        sc.dispatchEvent(new Event("scroll"));
      }, exp.turnId);
      await delay(350);

      const check = await element.evaluate(
        (host, args) => {
          const root = host.shadowRoot;
          const art = root.querySelector(`article[data-turn-id="${args.turnId}"]`);
          const bandEl = art?.querySelector(".roll-line") ?? null;
          const title = bandEl?.querySelector(".roll-result-title") ?? null;
          const dieSvg = bandEl?.querySelector(".die-mini svg") ?? null;
          const facts = bandEl?.querySelector(".roll-facts")?.textContent ?? "";
          const sc = root.querySelector('[data-testid="story-scroll"]');
          const dock = root.querySelector(".play-ui .dock");
          const sr = sc?.getBoundingClientRect();
          const br = bandEl?.getBoundingClientRect();
          const tr = title?.getBoundingClientRect();
          const dr = dock?.getBoundingClientRect();
          const hit =
            tr && root.elementFromPoint
              ? root.elementFromPoint((tr.left + tr.right) / 2, (tr.top + tr.bottom) / 2)
              : null;
          const lineStyle = bandEl ? getComputedStyle(bandEl) : null;
          const titleStyle = title ? getComputedStyle(title) : null;
          return {
            dataBand: bandEl?.getAttribute("data-band") ?? null,
            ariaLabel: bandEl?.getAttribute("aria-label") ?? null,
            titleText: (title?.textContent ?? "").trim(),
            dieFace: dieSvg?.getAttribute("data-die-face") ?? null,
            factsText: facts.replace(/\s+/gu, " ").trim(),
            fullyInScroller: Boolean(sr && br && br.top >= sr.top - 1 && br.bottom <= sr.bottom + 1),
            scrollAboveDock: Boolean(sr && dr && sr.bottom <= dr.top + 1),
            titleHitInsideBand: Boolean(hit && bandEl && (hit === bandEl || bandEl.contains(hit))),
            signature:
              lineStyle && titleStyle
                ? {
                    borderTopWidth: lineStyle.borderTopWidth,
                    borderBottomWidth: lineStyle.borderBottomWidth,
                    borderTopColor: lineStyle.borderTopColor,
                    titleColor: titleStyle.color,
                    titleFontStyle: titleStyle.fontStyle,
                  }
                : null,
          };
        },
        { turnId: exp.turnId },
      );

      assert.equal(check.dataBand, spec.key, `${spec.key} ${theme} data-band matches stored band`);
      assert.equal(check.ariaLabel, `Roll result: ${exp.bandLabel}`, `${spec.key} ${theme} aria-label`);
      assert.equal(check.titleText, exp.bandLabel, `${spec.key} ${theme} band title`);
      assert.equal(check.dieFace, exp.dieFace, `${spec.key} ${theme} die SVG face`);
      assert.ok(check.factsText.includes(exp.diceText), `${spec.key} ${theme} dice facts text`);
      assert.ok(check.factsText.includes(String(exp.total)), `${spec.key} ${theme} total fact text`);
      assert.equal(check.fullyInScroller, true, `${spec.key} ${theme} band fully inside story scroller`);
      assert.equal(check.scrollAboveDock, true, `${spec.key} ${theme} scroller sits above dock`);
      assert.equal(check.titleHitInsideBand, true, `${spec.key} ${theme} title hit-tests inside band`);

      if (theme === "dark") {
        styleSignatures[spec.key] = check.signature;
      }

      // Browser Copy on this band's turn while it is rendered in shell.
      const callsBeforeCopy = ctx.scriptedProvider?.totalCalls() ?? null;
      await article.locator('button[title="Copy turn as text"]').click();
      await waitForCondition(
        async () => (await readClipboardText(page)) === exp.expectedPlain,
        6_000,
        `${spec.key} ${theme} browser Copy writes exact turn text`,
      );
      assert.ok(
        (await readClipboardText(page)).includes(exp.canonicalLine),
        `${spec.key} ${theme} copied text contains canonical stored roll line`,
      );
      if (callsBeforeCopy !== null) {
        assert.equal(
          ctx.scriptedProvider.totalCalls(),
          callsBeforeCopy,
          `${spec.key} Copy made no model calls`,
        );
      }

      await page.mouse.move(2, 2);
      await delay(120);
      const fileName = `cp3-in-shell-${spec.slug}-390x700-${theme}.png`;
      await page.screenshot({ path: path.join(ctx.evidenceDir, fileName), fullPage: false });
      inShellScreenshots.push(fileName);
      inShellCaptures.push({
        name: fileName,
        theme,
        band: spec.key,
        dieFace: check.dieFace,
        turnId: exp.turnId,
        chapterKey: exp.chapterKey,
        fullViewport: true,
      });
    }
  }

  const signatures = BAND_SPECS.map((spec) => JSON.stringify(styleSignatures[spec.key]));
  assert.equal(
    new Set(signatures).size,
    BAND_SPECS.length,
    "all four band looks have pairwise distinct computed styles",
  );

  // Return to live view and verify head and node count never moved during browsing.
  if ((await element.locator('[data-testid="page-bar"]').count()) > 0) {
    await element.locator('[data-testid="page-present"]').click();
    await waitForCondition(
      async () => (await element.locator('[data-testid="page-bar"]').count()) === 0,
      10_000,
      "band proof ended back on live view",
    );
  }
  await setShellTheme(page, element, "theme-dark");
  const detailAfterBrowse = await readCampaignDetail(ctx, campaignId);
  assert.equal(detailAfterBrowse.progress?.headTurnId, headBeforeBrowse, "band browsing never moved head");
  assert.equal(
    detailAfterBrowse.progress?.nodeCount,
    detailBeforeBrowse.progress?.nodeCount,
    "band browsing added no Progress nodes",
  );
  if (callsBeforeBrowse !== null) {
    assert.equal(
      ctx.scriptedProvider.totalCalls(),
      callsBeforeBrowse,
      "band browsing and copy made no model calls",
    );
  }
  const overflowBand = await browserProof.measureTavolaOverflow(page);
  assert.equal(overflowBand.ok, true, `band campaign live view no overflow: ${JSON.stringify(overflowBand)}`);

  return {
    campaignId,
    bandTitle,
    attempts,
    rollsResolved,
    midSearchRestarts,
    liveChapterKey,
    expectedByBand: Object.fromEntries(
      BAND_SPECS.map((spec) => {
        const { expectedPlain: _omit, ...rest } = expectedByBand[spec.key];
        return [spec.key, rest];
      }),
    ),
    styleSignatures,
    captures: inShellCaptures,
    screenshots: inShellScreenshots,
    headUnchanged: true,
    overflow390x700: overflowBand,
  };
}
