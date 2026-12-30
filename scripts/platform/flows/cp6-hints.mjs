import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import path from "node:path";
import * as browserProof from "../browser-proof.mjs";
import { SCRIPTED_MARKERS } from "../scripted-provider.mjs";
import { waitForCondition } from "./shared.mjs";
import {
  createCp6Harness,
  assertCp6HarnessClean,
  closeCp6Harness,
  readStorageJson,
  openLook,
  closeLookWithEscape,
  assertDrawerTabContainment,
  PREFS_KEY,
  HINTS_KEY,
} from "./cp6-harness.mjs";

// Selectable CP6 step. The step creates its own campaign through the real
// Setup UI via createCp6Harness and owns its registered contexts, so it needs
// no fixture import and shares no mutable state with other steps.
export async function runCp6HintsStep(ctx) {
  const h = await ctx.phase("campaign", "Create the step campaign through the real Setup UI", () =>
    createCp6Harness(ctx, "cp6-hints-main", "CP6 Hints Lantern Proof"),
  );
  ctx.assertions?.record("cp6_hints.campaign", "pass");
  const { page, element, results, captureFull, openCp6Campaign, openingTurnId, screenshots } = h;
  try {
    await ctx.phase(
      "first-turn-hints",
      "First-turn hints: storage shape, irrelevance hide, Got it retirement",
      async () => {
        // A. First-time hints: exact storage shape, one per Turn, irrelevance hides
        //    with no replacement, Got it retires permanently across reload.
        await page.setViewportSize({ width: 1440, height: 700 });
        await browserProof.waitForViewportSettled(page, 1440, 700);
        const turnHint = element.locator('[data-testid="hint-turn"]');
        await turnHint.waitFor({ state: "visible", timeout: 15_000 }).catch(async (error) => {
          const debug = await element.evaluate((host) => ({
            hintsInDom: [...host.shadowRoot.querySelectorAll("[data-hint]")].map((n) =>
              n.getAttribute("data-hint"),
            ),
            lookPanel: host.shadowRoot.textContent?.slice(0, 300),
          }));
          throw new Error(
            `hint-turn not visible: ${error.message}; dom=${JSON.stringify(debug)}; stored=${JSON.stringify(await readStorageJson(page, HINTS_KEY))}; prefs=${JSON.stringify(await readStorageJson(page, PREFS_KEY))}`,
          );
        });
        assert.equal(await element.locator("[data-hint]").count(), 1, "exactly one hint on screen");
        const slotAfterClaim = await readStorageJson(page, HINTS_KEY);
        assert.deepEqual(Object.keys(slotAfterClaim).sort(), ["hintId", "retiredIds", "turnId"]);
        assert.equal(slotAfterClaim.turnId, openingTurnId, "hint slot turnId is the head Turn ID");
        assert.equal(slotAfterClaim.hintId, "turn", "first-turn hint claimed the opening Turn");
        assert.deepEqual(slotAfterClaim.retiredIds, []);

        // Page-change irrelevance: switch to World tab -> hint hides, Turn slot stays
        // claimed with no replacement, and same hint returns on the same Turn on Play.
        await browserProof.openCampaignTab(page, "world");
        await waitForCondition(
          async () => (await element.locator("[data-hint]").count()) === 0,
          5_000,
          "turn hint hides on page change without any replacement hint",
        );
        await element.evaluate(
          () =>
            new Promise((r) => {
              requestAnimationFrame(() => requestAnimationFrame(r));
            }),
        );
        assert.equal(await element.locator("[data-hint]").count(), 0, "no replacement hint after delay");
        const slotAfterHide = await readStorageJson(page, HINTS_KEY);
        assert.equal(slotAfterHide.turnId, openingTurnId, "irrelevant hide keeps Turn slot consumed");
        assert.equal(
          slotAfterHide.hintId,
          "turn",
          "irrelevant hide keeps claimed hintId with no replacement",
        );

        await browserProof.openCampaignTab(page, "play");
        await waitForCondition(
          async () => (await element.locator(".play-ui .dock").getAttribute("data-reader-ready")) === "true",
          15_000,
          "Play reader ready after World tab",
        );
        await turnHint.waitFor({ state: "visible", timeout: 5_000 });
        await element.locator('[data-testid="hint-turn-got-it"]').click();
        await waitForCondition(
          async () => (await element.locator("[data-hint]").count()) === 0,
          5_000,
          "Got it dismisses turn hint",
        );
        await element.evaluate(
          () =>
            new Promise((r) => {
              requestAnimationFrame(() => requestAnimationFrame(r));
            }),
        );
        assert.equal(await element.locator("[data-hint]").count(), 0, "Got it spawns no replacement hint");
        const focusAfterGotIt = await element.evaluate((host) => {
          const root = host.shadowRoot;
          const active = root?.activeElement;
          if (!active || active.closest("[inert]")) return false;
          return active.getClientRects().length > 0;
        });
        assert.equal(focusAfterGotIt, true, "Got it moves focus to a visible non-inert element");
        const afterGotItStorage = await readStorageJson(page, HINTS_KEY);
        assert.ok(afterGotItStorage.retiredIds.includes("turn"), "Got it stores turn in retiredIds");

        await browserProof.reloadTavola(page);
        await openCp6Campaign();
        assert.equal(
          await element.locator('[data-testid="hint-turn"]').count(),
          0,
          "retired turn hint stays hidden after reload",
        );
        const afterReloadHints = await readStorageJson(page, HINTS_KEY);
        assert.ok(afterReloadHints.retiredIds.includes("turn"), "retiredIds survive reload");
        results.hintsFirstTurn = {
          storedShapeKeys: Object.keys(slotAfterClaim).sort(),
          claimedTurnId: slotAfterClaim.turnId === openingTurnId,
          irrelevanceHidWithNoReplacement: true,
          gotItRetiredAcrossReload: true,
          focusRestoredToVisibleNonInert: focusAfterGotIt,
        };
        ctx.assertions?.record("cp6_hints.first_turn", "pass");
      },
    );

    await ctx.phase("check-hint", "Check hint geometry and retirement at 390x700 and 390x667", async () => {
      // G. Check hint at 390x700: above check, inside scroller, above quiet-table
      //    veil and undimmed, visible prose, no fresh/reset, modal focus, Use retires.
      // Deterministic hint baseline for this step. In the monolith this section
      // ran after sections A and F had retired the turn/here hints; this step owns
      // only first-turn/check-hint/corrupt-storage, so retire every hint except
      // "check" up front. Section A still proves real Got-it retirement of "turn".
      await page.evaluate((hintsKey) => {
        window.localStorage.setItem(
          hintsKey,
          JSON.stringify({
            retiredIds: ["turn", "here", "scenes", "records", "ideas", "reading", "chapters"],
            turnId: null,
            hintId: null,
          }),
        );
      }, HINTS_KEY);
      await browserProof.reloadTavola(page);
      await openCp6Campaign();
      const check1Act = await browserProof.sendActViaUi(page, {
        kind: "do",
        text: `Cross the flooded stair toward the lantern tower. ${SCRIPTED_MARKERS.checkRoll}`,
      });
      const checkTurnId = check1Act.body.turnId;
      await element.locator('[data-testid="pending-check"]').waitFor({ state: "visible", timeout: 40_000 });
      await waitForCondition(
        async () => (await element.locator(".play-ui .dock").getAttribute("data-reader-ready")) === "true",
        20_000,
        "check 1 reader ready",
      );
      const checkHint = element.locator('[data-testid="hint-check"]');
      await checkHint.waitFor({ state: "visible", timeout: 15_000 });
      assert.equal(await element.locator("[data-hint]").count(), 1, "only the check hint on a check Turn");
      const checkSlot = await readStorageJson(page, HINTS_KEY);
      assert.equal(checkSlot.turnId, checkTurnId, "check hint claimed the check Turn ID");
      assert.equal(checkSlot.hintId, "check");

      const geometryByViewport = {};
      for (const vp of [
        { width: 390, height: 700, label: "390x700" },
        { width: 390, height: 667, label: "390x667" },
      ]) {
        await page.setViewportSize({ width: vp.width, height: vp.height });
        await page.evaluate(
          () =>
            new Promise((r) => {
              requestAnimationFrame(() => requestAnimationFrame(r));
            }),
        );
        await browserProof.closeMobileSidebar(page);

        const framing = await element.evaluate((host) => {
          const root = host.shadowRoot;
          const sc = root.querySelector('[data-testid="story-scroll"]');
          const hint = root.querySelector('[data-testid="hint-check"]');
          const panel = root.querySelector('[data-testid="pending-check"]');
          if (!sc || !hint || !panel) return { missing: true };
          const odds = panel.querySelector(".check-odds");
          const stake = panel.querySelector('[data-testid="check-stake"]');
          const rule = panel.querySelector(".check-rule");
          const cost = panel.querySelector('[data-testid="check-back-off-notice"]');
          if (!odds || !stake || !rule || !cost) return { missingParts: true };

          const inScroller = (r, sr) =>
            r.width > 0 && r.height > 0 && r.top >= sr.top - 1 && r.bottom <= sr.bottom + 1;
          const proseAt = (sr) => {
            let sum = 0;
            for (const p of root.querySelectorAll(".play-ui .prose p")) {
              const r = p.getBoundingClientRect();
              sum += Math.max(0, Math.min(r.bottom, sr.bottom) - Math.max(r.top, sr.top));
            }
            return Math.round(sum);
          };

          const sr0 = sc.getBoundingClientRect();
          const costBottomInContent = sc.scrollTop + (cost.getBoundingClientRect().bottom - sr0.top);
          const maxScroll = Math.max(0, sc.scrollHeight - sc.clientHeight);
          const candidates = new Set();
          for (let offset = -20; offset <= sr0.height + 20; offset += 2) {
            const t = Math.round(costBottomInContent - offset);
            if (t >= 0 && t <= maxScroll) candidates.add(t);
          }
          for (let i = 0; i <= 80; i += 1) {
            candidates.add(Math.round((maxScroll * i) / 80));
          }

          let bestTop = 0;
          let bestScore = -1;
          let best = null;
          for (const top of candidates) {
            sc.scrollTo({ top, behavior: "instant" });
            const sr = sc.getBoundingClientRect();
            const hr = hint.getBoundingClientRect();
            const pr = panel.getBoundingClientRect();
            const hintOk = inScroller(hr, sr) && hr.bottom <= pr.top + 1;
            if (!hintOk) continue;
            if (!inScroller(odds.getBoundingClientRect(), sr)) continue;
            if (!inScroller(stake.getBoundingClientRect(), sr)) continue;
            if (!inScroller(rule.getBoundingClientRect(), sr)) continue;
            if (!inScroller(cost.getBoundingClientRect(), sr)) continue;
            const inlineRoll = panel.querySelector('[data-testid="check-roll"]');
            const inlineBackOff = panel.querySelector('[data-testid="check-back-off"]');
            const inlineRollIn = Boolean(inlineRoll && inScroller(inlineRoll.getBoundingClientRect(), sr));
            const inlineBackOffIn = Boolean(
              !inlineBackOff || inScroller(inlineBackOff.getBoundingClientRect(), sr),
            );
            const inlineBoth = inlineRollIn && inlineBackOffIn;
            const checkVisPx = Math.max(0, Math.min(pr.bottom, sr.bottom) - Math.max(pr.top, sr.top));
            const score = (inlineBoth ? 1000000 : 0) + Math.min(checkVisPx, pr.height) * 10 + proseAt(sr);
            if (score > bestScore) {
              bestScore = score;
              bestTop = top;
              best = { inlineBoth, checkVisPx: Math.round(checkVisPx), prosePx: proseAt(sr) };
            }
          }
          sc.scrollTo({ top: bestTop, behavior: "instant" });
          sc.dispatchEvent(new Event("scroll"));
          return {
            found: best !== null,
            bestTop,
            best,
            scrollerHeight: Math.round(sr0.height),
            maxScroll: Math.round(maxScroll),
          };
        });
        assert.ok(
          framing.found === true,
          `${vp.label}: could not frame check hint with odds/stake/rule/cost: ${JSON.stringify(framing)}`,
        );

        await waitForCondition(
          async () =>
            element.evaluate((host) => {
              const root = host.shadowRoot;
              const scrim = root?.querySelector(".quiet-scrim");
              return Boolean(scrim && parseFloat(getComputedStyle(scrim).opacity) >= 0.95);
            }),
          5_000,
          `${vp.label}: quiet-table veil active for check hint`,
        );

        const hintMeasure = await element.evaluate((host) => {
          const root = host.shadowRoot;
          const sc = root.querySelector('[data-testid="story-scroll"]');
          const hint = root.querySelector('[data-testid="hint-check"]');
          const panel = root.querySelector('[data-testid="pending-check"]');
          const scrim = root.querySelector(".quiet-scrim");
          const sr = sc.getBoundingClientRect();
          const hr = hint.getBoundingClientRect();
          const pr = panel.getBoundingClientRect();
          const inScroller = (r) =>
            r.width > 0 && r.height > 0 && r.top >= sr.top - 1 && r.bottom <= sr.bottom + 1;
          const inViewport = (el) => {
            if (!el || el.getClientRects().length === 0) return false;
            const r = el.getBoundingClientRect();
            return r.width > 0 && r.height > 0 && r.top >= 0 && r.bottom <= window.innerHeight + 1;
          };
          const rectOf = (sel) => panel.querySelector(sel)?.getBoundingClientRect() ?? null;

          const hintOpacity = getComputedStyle(hint).opacity;
          const hintZ = parseFloat(getComputedStyle(hint).zIndex);
          const scrimZ = parseFloat(getComputedStyle(scrim).zIndex);

          const okBtn = hint.querySelector('[data-testid="hint-check-got-it"]');
          const br = okBtn.getBoundingClientRect();
          const inset = 8;
          const points = [
            [hr.left + inset, hr.top + inset],
            [hr.right - inset, hr.top + inset],
            [hr.left + inset, hr.bottom - inset],
            [hr.right - inset, hr.bottom - inset],
            [(hr.left + hr.right) / 2, (hr.top + hr.bottom) / 2],
            [(br.left + br.right) / 2, (br.top + br.bottom) / 2],
          ];
          const hitResults = points.map(([x, y]) => {
            const hit = root.elementFromPoint(x, y);
            return Boolean(hit && (hit === hint || hit.contains(hit)));
          });

          let visibleProsePx = 0;
          for (const p of root.querySelectorAll(".play-ui .prose p")) {
            const r = p.getBoundingClientRect();
            visibleProsePx += Math.max(0, Math.min(r.bottom, sr.bottom) - Math.max(r.top, sr.top));
          }

          const hintTextEl = hint.querySelector(".first-note-text");
          const lineHeight = parseFloat(getComputedStyle(hintTextEl).lineHeight);
          const textHeight = hintTextEl.getBoundingClientRect().height;
          const proseEl = root.querySelector(".play-ui .prose p");

          const inlineRollR = rectOf('[data-testid="check-roll"]');
          const inlineBackOffR = rectOf('[data-testid="check-back-off"]');
          const inlineButtonsInScroller = Boolean(
            inlineRollR && inlineBackOffR && inScroller(inlineRollR) && inScroller(inlineBackOffR),
          );
          const slimButtonsOnScreen =
            inViewport(root.querySelector('[data-testid="slim-check-roll"]')) &&
            inViewport(root.querySelector('[data-testid="slim-check-back-off"]'));
          const oddsR = rectOf(".check-odds");
          const stakeR = rectOf('[data-testid="check-stake"]');
          const ruleR = rectOf(".check-rule");
          const costR = rectOf('[data-testid="check-back-off-notice"]');
          const slimBar = root.querySelector('[data-testid="slim-check-bar"]');

          return {
            viewport: { width: window.innerWidth, height: window.innerHeight },
            scroller: { top: sr.top, bottom: sr.bottom, height: sr.height },
            hint: { top: hr.top, bottom: hr.bottom, height: hr.height },
            check: { top: pr.top, bottom: pr.bottom, height: pr.height },
            hintInsideScroller: inScroller(hr),
            hintAboveCheck: hr.bottom <= pr.top + 1,
            hintOpacity,
            hintZ,
            scrimZ,
            scrimOpacity: parseFloat(getComputedStyle(scrim).opacity),
            allHitsInsideHint: hitResults.every(Boolean),
            sameInkAsProse: getComputedStyle(hintTextEl).color === getComputedStyle(proseEl).color,
            oddsVisible: Boolean(oddsR && inScroller(oddsR)),
            stakeVisible: Boolean(stakeR && inScroller(stakeR)),
            strengthVisible: Boolean(ruleR && inScroller(ruleR)),
            costLineVisible: Boolean(costR && inScroller(costR)),
            bodyLineCount: lineHeight > 0 ? Math.round((textHeight / lineHeight) * 10) / 10 : null,
            gotItHeight: br.height,
            gotItMinHeight: parseFloat(getComputedStyle(okBtn).minHeight),
            inlineButtonsInScroller,
            slimButtonsOnScreen,
            buttonsVisible: inlineButtonsInScroller || slimButtonsOnScreen,
            slimBarButtonCount: slimBar ? slimBar.querySelectorAll("button").length : 0,
            visibleProsePx: Math.round(visibleProsePx),
            dataHintAttrs: [...root.querySelectorAll("[data-hint]")].map((n) => n.getAttribute("data-hint")),
          };
        });

        const mLabel = vp.label;
        assert.equal(
          hintMeasure.hintInsideScroller,
          true,
          `${mLabel}: check hint fully inside scroller ${JSON.stringify(hintMeasure)}`,
        );
        assert.equal(hintMeasure.hintAboveCheck, true, `${mLabel}: check hint above check`);
        assert.equal(hintMeasure.scrimOpacity >= 0.95, true, `${mLabel}: veil active underneath`);
        assert.equal(hintMeasure.hintOpacity, "1", `${mLabel}: check hint undimmed opacity 1`);
        assert.ok(hintMeasure.hintZ > hintMeasure.scrimZ, `${mLabel}: check hint above veil z-index`);
        assert.equal(hintMeasure.allHitsInsideHint, true, `${mLabel}: hit tests all on hint`);
        assert.equal(hintMeasure.sameInkAsProse, true, `${mLabel}: hint text full ink`);
        assert.equal(
          hintMeasure.oddsVisible,
          true,
          `${mLabel}: odds visible: ${JSON.stringify(hintMeasure)}`,
        );
        assert.equal(
          hintMeasure.stakeVisible,
          true,
          `${mLabel}: stake visible: ${JSON.stringify(hintMeasure)}`,
        );
        assert.equal(
          hintMeasure.strengthVisible,
          true,
          `${mLabel}: strength/rule visible: ${JSON.stringify(hintMeasure)}`,
        );
        assert.equal(
          hintMeasure.costLineVisible,
          true,
          `${mLabel}: cost line visible: ${JSON.stringify(hintMeasure)}`,
        );
        assert.equal(
          hintMeasure.bodyLineCount,
          1,
          `${mLabel}: check hint body is one line: ${hintMeasure.bodyLineCount}`,
        );
        assert.ok(
          hintMeasure.gotItHeight >= 44,
          `${mLabel}: Got it rect height >= 44px: ${hintMeasure.gotItHeight}`,
        );
        assert.ok(
          hintMeasure.gotItMinHeight >= 44,
          `${mLabel}: Got it min-height >= 44px: ${hintMeasure.gotItMinHeight}`,
        );
        assert.equal(
          hintMeasure.buttonsVisible,
          true,
          `${mLabel}: Roll and Back off buttons visible together: ${JSON.stringify(hintMeasure)}`,
        );
        assert.ok(
          hintMeasure.slimBarButtonCount === 0 || hintMeasure.slimBarButtonCount <= 2,
          `${mLabel}: compact slim bar has only Roll/Back off`,
        );
        assert.deepEqual(hintMeasure.dataHintAttrs, ["check"]);

        const overflowCheckHint = await browserProof.measureTavolaOverflow(page);
        assert.equal(overflowCheckHint.ok, true, `${mLabel}: no horizontal overflow`);
        await captureFull(`cp6-check-hint-${mLabel}.png`);
        geometryByViewport[mLabel] = {
          ...hintMeasure,
          framing,
          overflowOk: overflowCheckHint.ok,
          screenshot: `cp6-check-hint-${mLabel}.png`,
        };
      }
      writeFileSync(
        path.join(ctx.evidenceDir, "cp6-check-hint-geometry.json"),
        `${JSON.stringify({ viewports: geometryByViewport }, null, 2)}\n`,
      );

      // Look modal above check hint at 390x700: layout inert, hint unfocusable, Tab contained, Escape restores.
      await page.setViewportSize({ width: 390, height: 700 });
      await browserProof.waitForViewportSettled(page, 390, 700);
      await browserProof.closeMobileSidebar(page);
      await openLook(page, element);
      assert.equal(
        await element.evaluate((host) => host.shadowRoot.querySelector(".play-ui-layout")?.inert === true),
        true,
      );
      assert.equal(
        await element.locator('[data-testid="hint-check"]').count(),
        0,
        "check hint hidden while modal owns focus",
      );
      await assertDrawerTabContainment(page, element, 35, "Look over check hint at 390x700");
      await closeLookWithEscape(page, element);
      await checkHint.waitFor({ state: "visible", timeout: 5_000 });

      // Use (Roll) retires check hint permanently, so next check Turn shows no check hint.
      await page.setViewportSize({ width: 1440, height: 900 });
      await browserProof.waitForViewportSettled(page, 1440, 900);
      const checkRollBtn = element.locator('[data-testid="check-roll"]');
      await checkRollBtn.scrollIntoViewIfNeeded();
      await checkRollBtn.click();
      await waitForCondition(
        async () => (await element.locator('[data-testid="pending-check"]').count()) === 0,
        45_000,
        "check 1 Roll resolves",
      );
      const afterRollHints = await readStorageJson(page, HINTS_KEY);
      assert.ok(afterRollHints.retiredIds.includes("check"), "using Roll retired check hint permanently");

      const check2Act = await browserProof.sendActViaUi(page, {
        kind: "do",
        text: `Cross the flooded stair again. ${SCRIPTED_MARKERS.checkRoll}`,
      });
      await element.locator('[data-testid="pending-check"]').waitFor({ state: "visible", timeout: 40_000 });
      await element.evaluate(
        () =>
          new Promise((r) => {
            requestAnimationFrame(() => requestAnimationFrame(r));
          }),
      );
      assert.equal(
        await element.locator('[data-testid="hint-check"]').count(),
        0,
        "check hint never returns on second pending check",
      );
      assert.ok((await element.locator("[data-hint]").count()) <= 1, "at most one hint on second check Turn");

      // Check hint focus on short phone: on 390x700 when inline Roll is clipped outside the
      // scroller and slim Roll is active, check-hint Got it focuses visible slim Roll
      // (non-inert, enabled, in viewport), never the clipped inline Roll or textarea.
      await page.evaluate((hintsKey) => {
        let prev = { retiredIds: [] };
        try {
          prev = JSON.parse(window.localStorage.getItem(hintsKey) ?? "{}");
        } catch {
          prev = { retiredIds: [] };
        }
        const retiredIds = (Array.isArray(prev.retiredIds) ? prev.retiredIds : []).filter(
          (id) => id !== "check",
        );
        window.localStorage.setItem(hintsKey, JSON.stringify({ retiredIds, turnId: null, hintId: null }));
      }, HINTS_KEY);
      await browserProof.reloadTavola(page);
      await openCp6Campaign();
      await page.setViewportSize({ width: 390, height: 700 });
      await browserProof.waitForViewportSettled(page, 390, 700);
      await browserProof.closeMobileSidebar(page);
      const checkHint2 = element.locator('[data-testid="hint-check"]');
      await checkHint2.waitFor({ state: "visible", timeout: 15_000 });
      await element.locator('[data-testid="pending-check"]').waitFor({ state: "visible", timeout: 10_000 });
      assert.equal(
        (await readStorageJson(page, HINTS_KEY))?.turnId,
        check2Act.body.turnId,
        "fresh check hint claimed second pending check Turn",
      );

      // Mount slim bar first by scrolling above the inline check panel.
      await element.evaluate((host) => {
        const sc = host.shadowRoot.querySelector('[data-testid="story-scroll"]');
        sc.scrollTo({ top: 0, behavior: "instant" });
        sc.dispatchEvent(new Event("scroll"));
      });
      await element.locator('[data-testid="slim-check-roll"]').waitFor({ state: "visible", timeout: 5_000 });
      await browserProof.waitForScrollSettled(page);
      const slimSetup = await element.evaluate((host) => {
        const root = host.shadowRoot;
        const sc = root.querySelector('[data-testid="story-scroll"]');
        const hint = root.querySelector('[data-testid="hint-check"]');
        const roll = root.querySelector('[data-testid="check-roll"]');
        const maxScroll = Math.max(0, sc.scrollHeight - sc.clientHeight);
        let chosen = null;
        for (let t = 0; t <= maxScroll; t += 2) {
          sc.scrollTop = t;
          const sr = sc.getBoundingClientRect();
          const hr = hint.getBoundingClientRect();
          const rr = roll.getBoundingClientRect();
          const hintIn = hr.height > 0 && hr.top >= sr.top + 2 && hr.bottom <= sr.bottom - 2;
          const inlineDeepBelow = rr.bottom > sr.bottom + 110;
          if (hintIn && inlineDeepBelow) {
            chosen = t;
            break;
          }
        }
        if (chosen !== null) {
          sc.scrollTop = chosen;
          sc.dispatchEvent(new Event("scroll"));
        }
        return { chosen, maxScroll };
      });
      assert.notEqual(
        slimSetup.chosen,
        null,
        `scroll position found with hint visible and inline Roll clipped below scroller: ${JSON.stringify(slimSetup)}`,
      );
      await browserProof.waitForScrollSettled(page);

      const preSlim = await element.evaluate((host) => {
        const root = host.shadowRoot;
        const sr = root.querySelector('[data-testid="story-scroll"]').getBoundingClientRect();
        const hint = root.querySelector('[data-testid="hint-check"]').getBoundingClientRect();
        const roll = root.querySelector('[data-testid="check-roll"]').getBoundingClientRect();
        const slimBtn = root.querySelector('[data-testid="slim-check-roll"]');
        return {
          hintInScroller: hint.height > 0 && hint.top >= sr.top - 1 && hint.bottom <= sr.bottom + 1,
          inlineClipped: !(roll.height > 0 && roll.top >= sr.top - 0.5 && roll.bottom <= sr.bottom + 0.5),
          slimPresent: Boolean(slimBtn),
          slimInert: Boolean(slimBtn?.closest("[inert]")),
          slimDisabled: slimBtn ? slimBtn.disabled : null,
        };
      });
      assert.equal(preSlim.hintInScroller, true, "slim test pre: check hint fully visible in scroller");
      assert.equal(preSlim.inlineClipped, true, "slim test pre: inline Roll clipped outside scroller");
      assert.equal(preSlim.slimPresent, true, "slim test pre: slim bar present");
      assert.equal(preSlim.slimInert, false, "slim test pre: slim Roll non-inert");
      assert.equal(preSlim.slimDisabled, false, "slim test pre: slim Roll enabled");

      await element.locator('[data-testid="hint-check-got-it"]').click();
      await waitForCondition(
        async () =>
          element.evaluate(
            (host) => host.shadowRoot?.activeElement?.getAttribute("data-testid") === "slim-check-roll",
          ),
        5_000,
        "390x700 slim-active check hint Got it focuses slim-check-roll",
      );
      const slimFocus = await element.evaluate((host) => {
        const root = host.shadowRoot;
        const active = root.activeElement;
        const r = active?.getBoundingClientRect();
        return {
          testId: active?.getAttribute("data-testid") ?? null,
          tag: active?.tagName ?? null,
          visible: Boolean(
            active &&
            r &&
            active.getClientRects().length > 0 &&
            r.width > 0 &&
            r.height > 0 &&
            r.top >= 0 &&
            r.bottom <= window.innerHeight,
          ),
          inert: Boolean(active?.closest("[inert]")),
          disabled: Boolean(active?.hasAttribute("disabled")),
          hintGone: root.querySelectorAll('[data-testid="hint-check"]').length === 0,
          inlineRollInScroller: (() => {
            const sr = root.querySelector('[data-testid="story-scroll"]').getBoundingClientRect();
            const rr = root.querySelector('[data-testid="check-roll"]').getBoundingClientRect();
            return rr.height > 0 && rr.top >= sr.top - 0.5 && rr.bottom <= sr.bottom + 0.5;
          })(),
          innerHeight: window.innerHeight,
        };
      });
      assert.equal(slimFocus.testId, "slim-check-roll", "active element is slim-check-roll");
      assert.equal(slimFocus.tag, "BUTTON");
      assert.equal(slimFocus.visible, true, "focused slim Roll is visible in viewport");
      assert.equal(slimFocus.inert, false, "focused slim Roll is not inert");
      assert.equal(slimFocus.disabled, false, "focused slim Roll is enabled");
      assert.equal(slimFocus.hintGone, true, "check hint retired and removed");
      assert.equal(slimFocus.inlineRollInScroller, false, "clipped inline Roll was never focused");
      assert.equal(slimFocus.innerHeight, 700, "slim focus opened no keyboard viewport shrink");
      await browserProof.dismissToasts(page);
      await captureFull("cp6-check-hint-slim-focus-390x700.png");

      await page.setViewportSize({ width: 1440, height: 900 });
      await browserProof.waitForViewportSettled(page, 1440, 900);
      const backOffBtn = element.locator('[data-testid="check-back-off"]').first();
      await backOffBtn.scrollIntoViewIfNeeded();
      await backOffBtn.click();
      await waitForCondition(
        async () => (await element.locator('[data-testid="pending-check"]').count()) === 0,
        45_000,
        "second check Back off resolves",
      );

      // ?fresh=1 never resets retired hints, and no Reset control exists.
      await page.goto(`${ctx.engineBase}/?fresh=1`, { waitUntil: "domcontentloaded", timeout: 60_000 });
      await browserProof.ensureTavolaOpen(page);
      await browserProof.waitForTavolaScreen(page);
      const hintsAfterFreshQuery = await readStorageJson(page, HINTS_KEY);
      assert.ok(
        hintsAfterFreshQuery.retiredIds.includes("check"),
        "?fresh=1 does not clear retired check hint",
      );
      assert.ok(
        hintsAfterFreshQuery.retiredIds.includes("turn"),
        "?fresh=1 does not clear retired turn hint",
      );
      const resetButtonsAfterFresh = await element.evaluate((host) => {
        const root = host.shadowRoot;
        return [...root.querySelectorAll("button")]
          .map((b) => (b.textContent ?? "").trim())
          .filter((t) => /reset\s*hints|fresh\s*player|return to the check/iu.test(t));
      });
      assert.deepEqual(
        resetButtonsAfterFresh,
        [],
        "no Reset hints or Return to check controls under ?fresh=1",
      );

      results.hintsCheckAndLifecycle = {
        hintViewports: geometryByViewport,
        modalFocusWithLookOverCheckHint: true,
        useRetiredCheckPermanentlyOnSecondCheck: true,
        slimActiveGotItFocus390x700: slimFocus,
        freshQueryIgnoredAndNoResetControls: true,
      };
      ctx.assertions?.record("cp6_hints.check_hint", "pass");
    });

    await ctx.phase("corrupt-storage", "Corrupt Look/hints storage recovers with safe defaults", async () => {
      // H. Corrupt Look/hints storage in real browser recovers with safe defaults.
      await openCp6Campaign();
      await page.evaluate(
        ({ prefsKey, hintsKey }) => {
          window.localStorage.setItem(prefsKey, "{not valid json");
          window.localStorage.setItem(hintsKey, "{broken");
        },
        { prefsKey: PREFS_KEY, hintsKey: HINTS_KEY },
      );
      await browserProof.reloadTavola(page);
      await openCp6Campaign();
      assert.equal(
        await element.locator(".play-ui").getAttribute("data-mode"),
        "dark",
        "corrupt prefs fall back to dark theme",
      );
      assert.equal(
        await element.locator(".play-ui").getAttribute("data-text-size"),
        "standard",
        "corrupt prefs fall back to standard size",
      );
      await openLook(page, element);
      await element.locator('[data-testid="theme-dark"]').click();
      await closeLookWithEscape(page, element);
      const recoveredPrefs = await readStorageJson(page, PREFS_KEY);
      assert.equal(
        recoveredPrefs.__parseError,
        undefined,
        "Look write recovers corrupt JSON to valid object",
      );
      assert.equal(recoveredPrefs.theme, "dark");
      results.corruptBrowserStorage = { recoveredWithDefaultsAndNoCrash: true, rewrittenValidJson: true };
      ctx.assertions?.record("cp6_hints.corrupt_storage", "pass");
    });

    await assertCp6HarnessClean(ctx, h, "cp6-hints.json");
  } finally {
    await closeCp6Harness(h);
  }
  return {
    summary:
      "CP6 Hints stored only retiredIds/turnId/hintId, hid on irrelevance without replacement, retired permanently on use and Got it across reload, ignored ?fresh=1, and kept the check hint above and undimmed over the active veil at 390x700 and 390x667 with odds, stake, rule/strength, Back-off cost, and buttons together with visible prose. Corrupt Look/hints storage recovered with safe defaults.",
    cp6Hints: results,
    screenshots,
  };
}
