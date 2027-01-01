import assert from "node:assert/strict";
import path from "node:path";
import * as browserProof from "../browser-proof.mjs";
import {
  ensureBrowserPage,
  ensureScriptedProviderAndConnection,
  openActiveCampaign,
  readCampaignDetail,
  waitForCondition,
} from "./shared.mjs";
import { buildFiniteLinesFixture } from "./fixtures.mjs";
import { importFixtureEnvelope } from "./fixture-kit.mjs";

// Touch focus sites proof (post-branch and Turn-the-page focus in a real
// hasTouch 390px context), factored out of the former responsive.mjs monolith
// into its own selectable step with its own fixture import.

// Item 4 remaining touch focus sites: in a real hasTouch 390px context, after
// a branch from a mid-page Turn assert p=1, the Say/Do group is focused and
// the textarea is not. Then restore the original line and branch from the
// chapter-end Turn so the live page shows the chapter-end card; Turn the page
// is guaranteed visible and its activation asserts the same focus rule.
// Branches go through the Here/Now drawer. Uses the existing finite-story
// earlier-page fixture. Desktop textarea-focus assertions stay in the CP4 flow.
async function runTouchFocusSitesProof(ctx, captureOn, finite) {
  await ensureBrowserPage(ctx);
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
    await browserProof.dismissReleaseAnnouncement(touchPage);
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

    // Restore the original line, then branch from the chapter-end Turn (the
    // last Turn on the earlier page, which carries the chapter card). A branched
    // line tips at its branch point, so branching from the chapter-end Turn
    // makes the live page show the chapter-end card and Turn the page is
    // guaranteed to be available. This makes the Turn-the-page focus assertion
    // unconditional.
    {
      const restoreChip = touchElement.locator('[data-testid="line-chip"]');
      await restoreChip.click();
      await touchElement
        .locator('[data-testid="lines-panel"]')
        .waitFor({ state: "visible", timeout: 10_000 });
      await touchElement.locator(`[data-testid="line-row"][data-line-id="${originalActiveLineId}"]`).click();
      await touchElement
        .locator('[data-testid="lines-panel"]')
        .waitFor({ state: "detached", timeout: 10_000 });
      await waitForCondition(
        async () => {
          const d = await readCampaignDetail(ctx, finite.campaignId);
          return d.progress?.activeLineId === originalActiveLineId;
        },
        10_000,
        "original line restored before chapter-end branch",
      );

      // Navigate back to the first chapter page.
      await touchElement.locator('[data-testid="your-story-button"]').click();
      await touchElement
        .locator('[data-testid="play-drawer"]')
        .waitFor({ state: "visible", timeout: 10_000 });
      await touchElement
        .locator(`[data-testid="play-drawer"] .chap-btn[data-chapter-key="${firstChapterKey}"]`)
        .click();
      await touchElement.locator('[data-testid="page-bar"]').waitFor({ state: "visible", timeout: 10_000 });
      await touchElement
        .locator(".play-ui article[data-turn-id]")
        .first()
        .waitFor({ state: "visible", timeout: 10_000 });

      // Branch from the chapter-end Turn via its Here/Now drawer.
      const chapterEndTurnIds = await touchElement
        .locator(".play-ui article[data-turn-id]")
        .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-turn-id")));
      const chapterEndTurnId = chapterEndTurnIds[chapterEndTurnIds.length - 1];
      assert.ok(chapterEndTurnId, "earlier page has a last Turn as chapter-end branch target");

      await touchElement.locator(`.play-ui article[data-turn-id="${chapterEndTurnId}"] .then-link`).click();
      await touchElement
        .locator('[data-testid="play-drawer"]')
        .waitFor({ state: "visible", timeout: 10_000 });
      await touchElement.locator('[data-testid="branch-from-turn-button"]').click();
      await touchElement
        .locator('[data-testid="branch-panel"]')
        .waitFor({ state: "visible", timeout: 10_000 });
      await touchElement.locator('[data-testid="branch-name-input"]').fill("Touch focus chapter end line");
      await touchElement.locator('[data-testid="branch-start"]').click();
      await touchElement
        .locator('[data-testid="branch-panel"]')
        .waitFor({ state: "detached", timeout: 15_000 });
    }

    // The branched line tips at the chapter-end Turn, so the live page shows
    // the chapter-end card. Turn the page must be visible; fail if it is not.
    const turnPageBtn = touchElement.locator('[data-testid="turn-page-button"]');
    await turnPageBtn.waitFor({ state: "visible", timeout: 15_000 });
    evidence.checks.push({ name: "touch-turn-page-available", value: true });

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

export { runTouchFocusSitesProof };

// Selectable step entry: imports its own finite-lines fixture campaign through
// the real API with explicit role connections, then runs the touch focus proof,
// which creates its own registered hasTouch context. No state is shared with
// any other step.
export async function runTouchFocusStep(ctx) {
  const connection = await ensureScriptedProviderAndConnection(ctx);
  assert.ok(ctx.scriptedProvider, "scripted provider is available for the touch_focus step");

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
  ctx.assertions?.record("touch_focus.fixture_import", "pass");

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

  const proof = await runTouchFocusSitesProof(ctx, captureOn, finiteFixture);
  ctx.assertions?.record("touch_focus.proof", "pass");
  return {
    summary:
      "In a real hasTouch 390px context, branching from a mid-page Turn lands at p=1 with the Say/Do group focused and the textarea not focused; branching from the chapter-end Turn shows the chapter-end card where Turn the page is always visible and its activation keeps the same focus rule; chapter rail navigation and branch writes behave with zero unintended model calls.",
    touchFocusSites: proof,
    screenshots: [...screenshots, ...(proof.screenshots ?? [])],
  };
}
