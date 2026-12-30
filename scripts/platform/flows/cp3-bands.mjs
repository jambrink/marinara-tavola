import assert from "node:assert/strict";
import path from "node:path";
import * as browserProof from "../browser-proof.mjs";
import { CHECK_BAND_LABELS } from "../../../src/core/check.ts";
import { flattenReaderChunks, turnChapterRef, turnPlainText } from "../../../src/client/reader/model.ts";
import { formatReaderTurnRoll } from "../../../src/client/reader/page.ts";
import {
  ensureBrowserPage,
  ensureScriptedProviderAndConnection,
  grantClipboardPermissions,
  readCampaignDetail,
  readClipboardText,
  waitForCampaignDetail,
  waitForCondition,
} from "./shared.mjs";
import { buildRollBandFixtures } from "./roll-bands-fixture.mjs";

const BAND_SPECS = [
  {
    key: "critical_success",
    label: CHECK_BAND_LABELS.critical_success,
    slug: "critical-success",
  },
  {
    key: "success",
    label: CHECK_BAND_LABELS.success,
    slug: "success",
  },
  {
    key: "miss",
    label: CHECK_BAND_LABELS.miss,
    slug: "miss",
  },
  {
    key: "critical_miss",
    label: CHECK_BAND_LABELS.critical_miss,
    slug: "critical-miss",
  },
];

async function setShellTheme(page, element, themeTestId) {
  await element.locator('[data-testid="look-button"]').click();
  await element.locator('[data-testid="play-drawer"]').waitFor({ state: "visible", timeout: 10_000 });
  await element.locator(`[data-testid="${themeTestId}"]`).click();
  await page.keyboard.press("Escape");
  await element.locator('[data-testid="play-drawer"]').waitFor({ state: "detached", timeout: 10_000 });
  await page.mouse.move(2, 2);
  // Wait for two stable animation frames so hover/transition states from the
  // drawer close settle before the next interaction. Replaces a fixed 150ms
  // delay with an event-driven condition.
  await page.evaluate(
    () =>
      new Promise((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(resolve));
      }),
  );
}

export async function runRollBandsStep(ctx) {
  const connection = await ensureScriptedProviderAndConnection(ctx);
  const fixtures = buildRollBandFixtures();
  assert.equal(fixtures.length, 4, "four roll-band fixtures built");

  // --- Phase 1: import the four deterministic fixtures through the real API ---
  const imported = await ctx.phase(
    "fixture-import",
    "Import four deterministic roll-band campaign fixtures",
    async () => {
      const campaigns = [];
      for (const fixture of fixtures) {
        const importRes = await ctx.api("/api/tavola/campaigns/import", {
          method: "POST",
          body: fixture.envelope,
          timeoutMs: 30_000,
        });
        assert.equal(
          importRes.status,
          201,
          `fixture import ${fixture.band} status: ${importRes.status} ${JSON.stringify(importRes.json)}`,
        );
        const campaignId = importRes.json?.campaign?.id;
        assert.ok(
          typeof campaignId === "string" && campaignId.startsWith("tavola:campaign:"),
          `fixture import ${fixture.band} returns a campaign id`,
        );
        const revision = importRes.json?.revision;
        assert.ok(Number.isInteger(revision) && revision >= 1, `fixture import ${fixture.band} revision`);

        // Fill the campaign's own connection fields directly so the Roll path
        // can call the scripted provider. This avoids mutating the global
        // Tavola defaults that other flows depend on.
        const patchRes = await ctx.api(`/api/tavola/campaigns/${encodeURIComponent(campaignId)}`, {
          method: "PATCH",
          body: {
            expectedRevision: revision,
            narratorConnectionId: connection.id,
            recordsConnectionId: connection.id,
            planConnectionId: connection.id,
          },
        });
        assert.equal(
          patchRes.status,
          200,
          `fixture ${fixture.band} connection patch: ${patchRes.status} ${JSON.stringify(patchRes.json)}`,
        );

        // Verify the imported head Turn carries the expected pending check.
        // The pending check result (dice, total, band) and mechanics
        // (successAt, count, sides) are redacted from public views; the band
        // is verified after the Roll resolves the check.
        const detail = await readCampaignDetail(ctx, campaignId);
        const pending = detail.headTurn?.stateAfter?.pendingCheck ?? null;
        assert.ok(pending, `fixture ${fixture.band} head Turn has a pending check`);
        assert.equal(pending.id, fixture.expected.checkId, `fixture ${fixture.band} check id`);
        assert.equal(pending.baseTier, "risky", `fixture ${fixture.band} pending baseTier`);

        campaigns.push({
          band: fixture.band,
          campaignId,
          title: `Roll Bands ${fixture.band}`,
          checkId: pending.id,
          expected: fixture.expected,
          headRequestId: detail.progress.headRequestId,
        });
      }
      return campaigns;
    },
  );
  ctx.assertions?.record("roll_bands.fixture_import", "pass");

  // --- Phase 2: execute exactly four real UI Roll paths, one per band ---
  // Each path opens the fixture campaign in the browser, clicks the visible
  // pending-check Roll control once (no retries), and waits on the roll
  // response, the rendered result DOM, and the committed head. A request
  // listener counts every POST /roll so exactly four requests are proven.
  const rollResults = await ctx.phase(
    "roll-paths",
    "Execute four real UI Roll paths (one per band) through the pending-check Roll control",
    async () => {
      const page = await ensureBrowserPage(ctx);
      const element = page.locator("marinara-capability-tavola").first();
      await browserProof.openHomeAndTavola(page, ctx.engineBase);
      await browserProof.dismissToasts(page);

      // Count every POST /roll request the browser makes across all four paths.
      let rollRequestCount = 0;
      const rollRequestListener = (request) => {
        if (
          request.method() === "POST" &&
          /^\/api\/tavola\/campaigns\/[^/]+\/roll$/u.test(new URL(request.url()).pathname)
        ) {
          rollRequestCount += 1;
        }
      };
      page.on("request", rollRequestListener);

      const results = [];
      try {
        for (const campaign of imported) {
          // Open the campaign through the Campaigns list UI.
          await page.setViewportSize({ width: 1440, height: 900 });
          await browserProof.backToCampaigns(page);
          const row = element.locator(
            `[data-testid="campaign-row"][data-campaign-id="${campaign.campaignId}"]`,
          );
          await row.waitFor({ state: "visible", timeout: 20_000 });
          await row.locator('[data-testid="campaign-action"]').click();
          await browserProof.waitForPlay(page);
          await browserProof.dismissToasts(page);

          // Wait for the pending-check panel and its visible Roll control.
          const pendingPanel = element.locator('[data-testid="pending-check"]');
          await pendingPanel.waitFor({ state: "visible", timeout: 30_000 });
          const rollButton = element.locator('[data-testid="check-roll"]');
          await rollButton.waitFor({ state: "visible", timeout: 10_000 });
          assert.equal(await rollButton.isEnabled(), true, `${campaign.band} Roll control enabled`);

          // Set up the response wait BEFORE the click so no request is missed.
          const rollResponsePromise = page.waitForResponse(
            (candidate) =>
              candidate.request().method() === "POST" &&
              /^\/api\/tavola\/campaigns\/[^/]+\/roll$/u.test(new URL(candidate.url()).pathname),
            { timeout: 30_000 },
          );

          // One click. No retries, no error swallowing.
          await rollButton.click();

          const rollResponse = await rollResponsePromise;
          const rollResponseBody = await rollResponse.json();
          assert.equal(
            rollResponse.status(),
            202,
            `${campaign.band} UI Roll start status: ${rollResponse.status()} ${JSON.stringify(rollResponseBody)}`,
          );
          const rollTurnId = rollResponseBody.turnId;
          assert.ok(typeof rollTurnId === "string", `${campaign.band} UI Roll returns a turn id`);

          // Wait for the rendered roll result in the DOM.
          await element.locator('[data-testid="roll-result"]').waitFor({ state: "visible", timeout: 40_000 });

          // Wait for the committed head via API read (verification only).
          const rollDetail = await waitForCampaignDetail(
            ctx,
            campaign.campaignId,
            (d) => d.progress?.headTurnId === rollTurnId && d.progress?.inflightJobId === null,
            `${campaign.band} roll committed head`,
            30_000,
          );

          // Assert the server-owned stored result matches the deterministic expectation.
          const storedRoll = rollDetail.headTurn?.roll;
          assert.ok(storedRoll, `${campaign.band} stored roll present on committed Roll Turn`);
          assert.equal(storedRoll.band, campaign.band, `${campaign.band} stored roll band`);
          assert.deepEqual(storedRoll.dice, campaign.expected.dice, `${campaign.band} stored dice`);
          assert.equal(storedRoll.total, campaign.expected.total, `${campaign.band} stored total`);
          assert.equal(storedRoll.checkId, campaign.checkId, `${campaign.band} stored check id`);
          assert.equal(
            rollDetail.headTurn?.stateAfter?.pendingCheck ?? null,
            null,
            `${campaign.band} Roll clears pendingCheck`,
          );

          // Assert the rendered Turn shows the expected band.
          const renderedBand = await element
            .locator(`article[data-turn-id="${rollTurnId}"] .roll-line`)
            .getAttribute("data-band");
          assert.equal(renderedBand, campaign.band, `${campaign.band} rendered roll-line data-band`);

          results.push({
            band: campaign.band,
            campaignId: campaign.campaignId,
            title: campaign.title,
            rollTurnId,
            storedRoll: {
              checkId: storedRoll.checkId,
              dice: [...storedRoll.dice],
              total: storedRoll.total,
              band: storedRoll.band,
            },
          });

          // Record the per-band roll path assertion at the point it completes.
          ctx.assertions?.record(`roll_bands.ui_roll_${campaign.band}`, "pass");
        }
      } finally {
        page.off("request", rollRequestListener);
      }

      assert.equal(rollRequestCount, 4, `exactly four UI Roll requests, got ${rollRequestCount}`);
      return results;
    },
  );
  ctx.assertions?.record("roll_bands.four_roll_paths", "pass");

  // --- Phase 3: browser rendering, computed styles, hit testing, copy, themes ---
  const visual = await ctx.phase(
    "visual-copy",
    "Browser roll-band rendering, copy, and theme checks",
    async () => {
      const page = await ensureBrowserPage(ctx);
      await grantClipboardPermissions(ctx);
      const element = page.locator("marinara-capability-tavola").first();

      // Read all reader pages from the API for expected copy text per campaign.
      const expectedByBand = {};
      for (const result of rollResults) {
        const pagesNewestFirst = [];
        let beforeCursor = null;
        for (let i = 0; i < 20; i += 1) {
          const query = new URLSearchParams({ limit: "25" });
          if (beforeCursor) query.set("before", beforeCursor);
          const res = await ctx.api(
            `/api/tavola/campaigns/${encodeURIComponent(result.campaignId)}/reader?${query.toString()}`,
          );
          assert.equal(res.status, 200, `${result.band} reader API page status`);
          const pageBody = res.json;
          pagesNewestFirst.push(pageBody);
          beforeCursor = pageBody.before;
          if (beforeCursor === null) break;
        }
        const allReaderTurns = flattenReaderChunks(pagesNewestFirst);
        const apiTurn = allReaderTurns.find((t) => t.id === result.rollTurnId);
        assert.ok(apiTurn, `${result.band} reader includes the Roll Turn`);
        assert.ok(apiTurn.roll && apiTurn.roll.band === result.band, `${result.band} reader roll band`);
        const canonical = formatReaderTurnRoll(apiTurn, allReaderTurns);
        assert.ok(canonical, `${result.band} canonical roll format`);
        assert.equal(canonical.band, result.band, `${result.band} canonical band`);
        const spec = BAND_SPECS.find((s) => s.key === result.band);
        assert.equal(canonical.bandLabel, spec.label, `${result.band} canonical band label`);
        const ref = turnChapterRef(apiTurn);
        expectedByBand[result.band] = {
          turnId: apiTurn.id,
          band: result.band,
          bandLabel: canonical.bandLabel,
          canonicalLine: canonical.line,
          dieFace: canonical.dieFace,
          title: canonical.title,
          total: apiTurn.roll.total,
          diceText: apiTurn.roll.dice.join(", "),
          chapterKey: ref.key,
          expectedPlain: turnPlainText(apiTurn, allReaderTurns),
          campaignId: result.campaignId,
          title: result.title,
        };
      }

      const inShellScreenshots = [];
      const inShellCaptures = [];
      const styleSignatures = {};
      const callsBeforeAll = ctx.scriptedProvider?.totalCalls() ?? null;

      // The browser page is already on the Engine home with Tavola open from
      // the roll-paths phase. Navigate between campaigns through the Campaigns
      // list without reloading the host page.
      for (const theme of ["dark", "light"]) {
        for (const spec of BAND_SPECS) {
          const exp = expectedByBand[spec.key];

          // Open this band's campaign by its row id. Reset to desktop width
          // first so the Campaigns list is fully visible. backToCampaigns
          // waits for the list, which confirms the viewport change settled.
          await page.setViewportSize({ width: 1440, height: 900 });
          await browserProof.backToCampaigns(page);
          const row = element.locator(`[data-testid="campaign-row"][data-campaign-id="${exp.campaignId}"]`);
          await row.waitFor({ state: "visible", timeout: 20_000 });
          await row.locator('[data-testid="campaign-action"]').click();
          await browserProof.waitForPlay(page);
          await browserProof.dismissToasts(page);
          await page.setViewportSize({ width: 390, height: 700 });
          // The story visibility and reader-ready waits below confirm the
          // phone viewport settled; no fixed delay needed.
          await browserProof.closeMobileSidebar(page);
          await element.locator('[data-testid="story"]').waitFor({ state: "visible", timeout: 15_000 });
          await waitForCondition(
            async () =>
              (await element.locator(".play-ui .dock").getAttribute("data-reader-ready")) === "true",
            10_000,
            `${spec.key} reader ready at live tip`,
          );

          if (theme === "dark") {
            const detailBefore = await readCampaignDetail(ctx, exp.campaignId);
            exp.headBeforeBrowse = detailBefore.progress.headTurnId;
            exp.nodeCountBefore = detailBefore.progress.nodeCount;
          }

          await browserProof.dismissToasts(page);
          await setShellTheme(page, element, `theme-${theme}`);

          // The Roll Turn is the head, so it renders on the live page. Scroll
          // its band fully inside the story scroller.
          const article = element.locator(`article[data-turn-id="${exp.turnId}"]`);
          await article.waitFor({ state: "attached", timeout: 10_000 });
          assert.equal(await article.count(), 1, `one rendered article for ${spec.key} turn`);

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
          // Wait for the scroll position to stabilize across two animation
          // frames. Replaces a fixed 350ms settle delay.
          await page.evaluate(
            () =>
              new Promise((resolve) => {
                requestAnimationFrame(() => requestAnimationFrame(resolve));
              }),
          );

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
          await browserProof.dismissToasts(page);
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
          await browserProof.dismissToasts(page);
          // Wait for two stable animation frames before the screenshot.
          // Replaces a fixed 120ms settle delay.
          await page.evaluate(
            () =>
              new Promise((resolve) => {
                requestAnimationFrame(() => requestAnimationFrame(resolve));
              }),
          );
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

          // Verify head and node count never moved during browsing (dark pass).
          if (theme === "dark") {
            const detailAfter = await readCampaignDetail(ctx, exp.campaignId);
            assert.equal(
              detailAfter.progress?.headTurnId,
              exp.headBeforeBrowse,
              `${spec.key} browsing never moved head`,
            );
            assert.equal(
              detailAfter.progress?.nodeCount,
              exp.nodeCountBefore,
              `${spec.key} browsing added no Progress nodes`,
            );
          }

          const overflowBand = await browserProof.measureTavolaOverflow(page);
          assert.equal(
            overflowBand.ok,
            true,
            `${spec.key} ${theme} live view no overflow: ${JSON.stringify(overflowBand)}`,
          );
        }
      }

      const signatures = BAND_SPECS.map((spec) => JSON.stringify(styleSignatures[spec.key]));
      assert.equal(
        new Set(signatures).size,
        BAND_SPECS.length,
        "all four band looks have pairwise distinct computed styles",
      );

      if (callsBeforeAll !== null) {
        assert.equal(
          ctx.scriptedProvider.totalCalls(),
          callsBeforeAll,
          "band browsing and copy made no model calls",
        );
      }

      return {
        expectedByBand: Object.fromEntries(
          BAND_SPECS.map((spec) => {
            const {
              expectedPlain: _omit,
              headBeforeBrowse: _h,
              nodeCountBefore: _n,
              ...rest
            } = expectedByBand[spec.key];
            return [spec.key, rest];
          }),
        ),
        styleSignatures,
        captures: inShellCaptures,
        screenshots: inShellScreenshots,
      };
    },
  );
  ctx.assertions?.record("roll_bands.computed_styles", "pass");
  ctx.assertions?.record("roll_bands.hit_testing", "pass");
  ctx.assertions?.record("roll_bands.clipboard_copy", "pass");
  ctx.assertions?.record("roll_bands.dark_light_rendering", "pass");
  ctx.assertions?.record("roll_bands.phone_shell", "pass");
  ctx.assertions?.record("roll_bands.no_model_calls_during_browse", "pass");

  return {
    campaigns: rollResults.map((r) => ({
      band: r.band,
      campaignId: r.campaignId,
      rollTurnId: r.rollTurnId,
      storedRoll: r.storedRoll,
    })),
    ...visual,
    headUnchanged: true,
  };
}
