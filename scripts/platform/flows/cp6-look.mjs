import assert from "node:assert/strict";
import * as browserProof from "../browser-proof.mjs";
import { waitForCondition } from "./shared.mjs";
import {
  createCp6Harness,
  assertCp6HarnessClean,
  closeCp6Harness,
  readStorageJson,
  readStorageRaw,
  openLook,
  closeLookWithEscape,
  assertDrawerTabContainment,
  ensurePhoneDockExpandedLocal,
  scrollStoryTo,
  focusStoryScroller,
  ideasOpenNow,
  PREFS_KEY,
  THEME_KEY,
} from "./cp6-harness.mjs";

// Selectable CP6 step. The step creates its own campaign through the real
// Setup UI via createCp6Harness and owns its registered contexts, so it needs
// no fixture import and shares no mutable state with other steps.
export async function runCp6LookStep(ctx) {
  const h = await ctx.phase("campaign", "Create the step campaign through the real Setup UI", () =>
    createCp6Harness(ctx, "cp6-look-main", "CP6 Look Preferences Lantern Proof"),
  );
  ctx.assertions?.record("cp6_look.campaign", "pass");
  const {
    page,
    element,
    provider,
    results,
    captureFull,
    openCp6Campaign,
    openingTurnId,
    campaignId,
    screenshots,
  } = h;
  try {
    await ctx.phase(
      "play-notes",
      "Play notes default Off with Look override and Turn-ID keyed ratings",
      async () => {
        // B. Play notes public default Off (0.4.0), Look override On/Off,
        //    Turn-keyed rating, reload persistence, and History unchanged.
        await page.setViewportSize({ width: 1440, height: 900 });
        await browserProof.waitForViewportSettled(page, 1440, 900);
        // Default Off: no turn notes in Play, Look shows playnotes-off pressed.
        assert.equal(
          await element.locator('[data-testid="turn-notes"]').count(),
          0,
          "Play notes hidden in Play by default (public release)",
        );
        await openLook(page, element);
        assert.equal(
          await element.locator('[data-testid="theme-dark"]').getAttribute("aria-pressed"),
          "true",
        );
        assert.equal(await element.locator('[data-testid="art-on"]').getAttribute("aria-pressed"), "true");
        assert.equal(
          await element.locator('[data-testid="paint-light"]').getAttribute("aria-pressed"),
          "true",
        );
        assert.equal(
          await element.locator('[data-testid="size-standard"]').getAttribute("aria-pressed"),
          "true",
        );
        assert.equal(
          await element.locator('[data-testid="ideas-shown"]').getAttribute("aria-pressed"),
          "true",
        );
        assert.equal(
          await element.locator('[data-testid="playnotes-off"]').getAttribute("aria-pressed"),
          "true",
        );
        assert.equal(await element.locator('[data-testid="hints-on"]').getAttribute("aria-pressed"), "true");
        assert.equal(
          await element.locator('[data-testid="motion-match"]').getAttribute("aria-pressed"),
          "true",
        );

        // Enable Play notes through Look.
        await element.locator('[data-testid="playnotes-on"]').click();
        await waitForCondition(
          async () =>
            (await element.locator('[data-testid="playnotes-on"]').getAttribute("aria-pressed")) === "true",
          5_000,
          "Look Play notes On pressed",
        );
        await closeLookWithEscape(page, element);

        const playNotesSlot = element.locator('.play-notes-slot [data-testid="turn-notes"]');
        await playNotesSlot.waitFor({ state: "visible", timeout: 15_000 });

        const callsBeforeRating = provider.totalCalls();
        const upButton = playNotesSlot.locator('[data-testid="turn-notes-up"]');
        await waitForCondition(async () => !(await upButton.isDisabled()), 10_000, "Play thumbs up enabled");
        await upButton.click();
        await waitForCondition(
          async () => (await upButton.getAttribute("aria-pressed")) === "true",
          10_000,
          "Play rating saved on opening Turn",
        );
        assert.equal(provider.totalCalls(), callsBeforeRating, "rating made zero provider calls");

        // Disable Play notes through Look; notes hide in Play.
        await openLook(page, element);
        await element.locator('[data-testid="playnotes-off"]').click();
        await waitForCondition(
          async () =>
            (await element.locator('[data-testid="playnotes-off"]').getAttribute("aria-pressed")) === "true",
          5_000,
          "Look Play notes Off pressed",
        );
        await closeLookWithEscape(page, element);
        assert.equal(
          await element.locator('[data-testid="turn-notes"]').count(),
          0,
          "Play notes hidden in Play when Off",
        );
        assert.equal(
          await element.locator('[data-testid="turn-notes-link"]').count(),
          0,
          "per-turn Turn notes links hidden when Off",
        );

        await browserProof.reloadTavola(page);
        await openCp6Campaign();
        assert.equal(
          await element.locator('[data-testid="turn-notes"]').count(),
          0,
          "Play notes Off survives reload",
        );
        assert.equal((await readStorageJson(page, PREFS_KEY))?.playNotes, false, "stored playNotes false");

        await browserProof.openCampaignTab(page, "history");
        const historyEntry = element.locator(`[data-testid="history-entry-${openingTurnId}"]`);
        if ((await historyEntry.count()) > 0) await historyEntry.first().click();
        const historyNotes = element.locator('[data-testid="history-screen"] [data-testid="turn-notes"]');
        const historyUp = historyNotes.locator('[data-testid="turn-notes-up"]');
        await historyUp.waitFor({ state: "visible", timeout: 15_000 });
        await waitForCondition(
          async () => (await historyUp.getAttribute("aria-pressed")) === "true",
          10_000,
          "History shows saved thumbs up for exact Turn while Play notes Off",
        );
        await browserProof.openCampaignTab(page, "play");
        await waitForCondition(
          async () => (await element.locator('[data-testid="composer"]').count()) === 1,
          10_000,
          "back on Play tab",
        );
        assert.equal(
          await element.locator('[data-testid="turn-notes"]').count(),
          0,
          "Play notes still Off after History visit",
        );

        await openLook(page, element);
        await element.locator('[data-testid="playnotes-on"]').click();
        await closeLookWithEscape(page, element);
        await playNotesSlot.waitFor({ state: "visible", timeout: 10_000 });
        await waitForCondition(
          async () =>
            (await playNotesSlot.locator('[data-testid="turn-notes-up"]').getAttribute("aria-pressed")) ===
            "true",
          10_000,
          "turning Play notes back On restores Turn-keyed rating",
        );
        const feedbackGet = await ctx.api(
          `/api/tavola/campaigns/${encodeURIComponent(campaignId)}/turns/${encodeURIComponent(openingTurnId)}/feedback`,
        );
        assert.equal(feedbackGet.status, 200);
        assert.equal(
          feedbackGet.json?.feedback?.rating,
          "up",
          "Turn-keyed server annotation unchanged by Look",
        );
        results.playNotes = {
          defaultOffInPublicRelease: true,
          onShowsPlayAndPersistsReload: true,
          offHidesPlayAndPersistsReload: true,
          historyUnchangedAndKeepsRating: true,
          onRestoresRatingOnSameTurn: true,
          turnId: openingTurnId,
        };
        ctx.assertions?.record("cp6_look.play_notes", "pass");
      },
    );

    await ctx.phase(
      "look-choices",
      "Look theme, text size, and art/paint choices persist device-locally",
      async () => {
        // C. Look theme/legacy key, text size with host root intact, art/paint,
        //    visible-only Tab containment, and persistence.
        const rootFontBefore = await page.evaluate(() => ({
          computed: getComputedStyle(document.documentElement).fontSize,
          inline: document.documentElement.style.fontSize,
        }));
        const readProseFontPx = () =>
          element.evaluate((host) => {
            const node =
              host.shadowRoot.querySelector(".play-ui .prose p") ??
              host.shadowRoot.querySelector(".play-ui .prose");
            return parseFloat(getComputedStyle(node).fontSize);
          });
        const proseFontStandard = await readProseFontPx();

        await openLook(page, element);
        await captureFull("cp6-look-panel-dark.png");
        await element.locator('[data-testid="theme-light"]').click();
        await waitForCondition(
          async () => (await element.locator(".play-ui").getAttribute("data-mode")) === "light",
          5_000,
          "Look Light theme applies",
        );
        assert.equal(await readStorageRaw(page, THEME_KEY), "light", "CP3 theme key updated to light");
        await element.locator('[data-testid="theme-auto"]').click();
        assert.equal(await readStorageRaw(page, THEME_KEY), "auto", "CP3 theme key updated to auto");
        const autoMatchesDevice = await page.evaluate(() => {
          const host = document.querySelector("marinara-capability-tavola");
          const mode = host?.shadowRoot?.querySelector(".play-ui")?.getAttribute("data-mode");
          const light = window.matchMedia("(prefers-color-scheme: light)").matches;
          return mode === (light ? "light" : "dark");
        });
        assert.equal(autoMatchesDevice, true, "Auto theme resolves to device scheme");
        await element.locator('[data-testid="theme-dark"]').click();
        assert.equal(await readStorageRaw(page, THEME_KEY), "dark", "CP3 theme key updated back to dark");

        await element.locator('[data-testid="size-large"]').click();
        await waitForCondition(
          async () => (await element.locator(".play-ui").getAttribute("data-text-size")) === "large",
          5_000,
          "Larger text size applies on play shell",
        );
        const proseFontLarge = await readProseFontPx();
        assert.ok(
          proseFontLarge > proseFontStandard * 1.05,
          `Larger text grows prose (${proseFontStandard} -> ${proseFontLarge}) while root rem scaling applies`,
        );
        const rootFontAfterLarge = await page.evaluate(() => ({
          computed: getComputedStyle(document.documentElement).fontSize,
          inline: document.documentElement.style.fontSize,
        }));
        assert.deepEqual(
          rootFontAfterLarge,
          rootFontBefore,
          "host root font size never touched by Look text size",
        );

        await element.locator('[data-testid="art-off"]').click();
        await waitForCondition(
          async () => (await element.locator(".play-ui").getAttribute("data-art")) === "off",
          5_000,
          "Art Hide applies data-art off",
        );
        assert.equal(
          await element.locator('[data-testid="paint-group"]').count(),
          0,
          "hidden paint controls unmounted",
        );
        const prefsWithArtOff = await readStorageJson(page, PREFS_KEY);
        assert.equal(prefsWithArtOff.paint, "light", "art Hide never overwrites saved paint preference");
        assert.equal(await element.locator(".avatar img").count(), 0, "art off shows no portrait images");
        await captureFull("cp6-look-panel-art-off.png");
        await assertDrawerTabContainment(page, element, 40, "Look with art hidden");

        await element.locator('[data-testid="art-on"]').click();
        await element.locator('[data-testid="paint-group"]').waitFor({ state: "visible", timeout: 5_000 });
        await element.locator('[data-testid="paint-medium"]').click();
        await waitForCondition(
          async () => (await element.locator(".play-ui").getAttribute("data-paint")) === "medium",
          5_000,
          "paint Blurred preference applies",
        );
        await element.locator('[data-testid="paint-light"]').click();

        await closeLookWithEscape(page, element);
        await browserProof.reloadTavola(page);
        await openCp6Campaign();
        assert.equal(
          await element.locator(".play-ui").getAttribute("data-text-size"),
          "large",
          "Larger text survives reload",
        );
        assert.equal(
          await element.locator(".play-ui").getAttribute("data-art"),
          "on",
          "Show art survives reload",
        );
        assert.equal(await element.locator(".play-ui").getAttribute("data-paint"), "light");
        assert.equal(await element.locator(".play-ui").getAttribute("data-mode"), "dark");

        await openLook(page, element);
        await element.locator('[data-testid="size-standard"]').click();
        await closeLookWithEscape(page, element);
        const proseFontBackStandard = await readProseFontPx();
        const rootFontAtEnd = await page.evaluate(() => getComputedStyle(document.documentElement).fontSize);
        assert.equal(
          rootFontAtEnd,
          rootFontBefore.computed,
          "host root font unchanged after text size cycle",
        );
        assert.ok(
          Math.abs(proseFontBackStandard - proseFontStandard) < 0.5,
          "Standard text restores prose size",
        );

        results.lookChoices = {
          themeSyncedToLegacyKey: true,
          autoThemeFollowsDevice: autoMatchesDevice,
          rootFontBefore: rootFontBefore.computed,
          rootFontAfterLarge: rootFontAfterLarge.computed,
          rootFontInlineUntouched: rootFontAfterLarge.inline === rootFontBefore.inline,
          proseStandardPx: proseFontStandard,
          proseLargePx: proseFontLarge,
          artOffKeepsSavedPaint: prefsWithArtOff.paint === "light",
          paintUnmountedWhenArtOff: true,
          lookTabContainedVisibleOnly: true,
          lookPersistsAcrossReload: true,
        };
        ctx.assertions?.record("cp6_look.look_choices", "pass");
      },
    );

    await ctx.phase(
      "ideas-preference",
      "Ideas Shown/Hidden preference has an honest visible effect",
      async () => {
        // D. Look Ideas Shown/Hidden has honest visible effect on the Ideas summary:
        //    Hidden removes the summary from the writing bar, Shown restores it
        //    collapsed. Summary clicks only open/close the panel and never write
        //    ideasHidden. Scroll never writes either, and drafts survive.
        await page.setViewportSize({ width: 390, height: 700 });
        await browserProof.waitForViewportSettled(page, 390, 700);
        await ensurePhoneDockExpandedLocal(page, element);
        await openLook(page, element);
        await element.locator('[data-testid="ideas-shown"]').click();
        await closeLookWithEscape(page, element);

        await browserProof.reloadTavola(page);
        await openCp6Campaign();
        await ensurePhoneDockExpandedLocal(page, element);
        assert.equal((await readStorageJson(page, PREFS_KEY)).ideasHidden, false);
        assert.equal(await element.locator('[data-testid="ideas"]').count(), 1, "summary shown by default");
        // Approved phone behavior (design item 4): the strip tap in
        // ensurePhoneDockExpandedLocal opens Ideas unless Look-hidden or
        // player-closed. Establish a deterministic closed state for the
        // summary-click checks below: if the strip tap opened Ideas, close them
        // with the toggle (a player click, which never writes ideasHidden).
        if (await ideasOpenNow(element)) {
          await element.locator('[data-testid="ideas-toggle"]').click();
          await waitForCondition(
            async () => (await ideasOpenNow(element)) === false,
            5_000,
            "Ideas closed after strip-tap open for deterministic summary-click checks",
          );
        }
        assert.equal(await ideasOpenNow(element), false, "Ideas closed before summary-click checks");

        // Summary click opens and closes the panel without touching ideasHidden.
        await element.locator('[data-testid="ideas-toggle"]').click();
        await waitForCondition(
          async () => (await ideasOpenNow(element)) === true,
          5_000,
          "summary click opens Ideas",
        );
        assert.equal(
          (await readStorageJson(page, PREFS_KEY)).ideasHidden,
          false,
          "summary open click leaves ideasHidden false",
        );
        await element.locator('[data-testid="ideas-toggle"]').click();
        await waitForCondition(
          async () => (await ideasOpenNow(element)) === false,
          5_000,
          "summary click closes Ideas",
        );
        assert.equal(
          (await readStorageJson(page, PREFS_KEY)).ideasHidden,
          false,
          "summary close click leaves ideasHidden false",
        );
        assert.equal(
          await element.locator('[data-testid="ideas"]').count(),
          1,
          "summary stays present after close",
        );

        // Look Hidden removes the Ideas summary from the writing bar with visible effect.
        await openLook(page, element);
        await element.locator('[data-testid="ideas-hidden"]').click();
        assert.equal(
          (await readStorageJson(page, PREFS_KEY)).ideasHidden,
          true,
          "Look Hidden stores ideasHidden true",
        );
        await closeLookWithEscape(page, element);
        assert.equal(
          await element.locator('[data-testid="ideas"]').count(),
          0,
          "Hidden removes Ideas summary from DOM",
        );
        assert.equal(
          await element.locator('[data-testid="ideas-panel"]').count(),
          0,
          "Hidden leaves no Ideas panel",
        );

        // Reload keeps Hidden visible effect across reload.
        await browserProof.reloadTavola(page);
        await openCp6Campaign();
        await ensurePhoneDockExpandedLocal(page, element);
        assert.equal(
          await element.locator('[data-testid="ideas"]').count(),
          0,
          "Hidden summary state survives reload",
        );
        await captureFull("cp6-phone-ideas-hidden-390x700.png");

        // Look Shown restores the summary collapsed, even when it was open before Look opened.
        await openLook(page, element);
        await element.locator('[data-testid="ideas-shown"]').click();
        await closeLookWithEscape(page, element);
        const ideasDetailsAfterShown = element.locator('[data-testid="ideas"]');
        await ideasDetailsAfterShown.waitFor({ state: "visible", timeout: 10_000 });
        assert.equal(
          await ideasDetailsAfterShown.evaluate((d) => d.open),
          false,
          "Shown restores Ideas collapsed",
        );

        const draftText = "CP6 draft kept while Ideas toggle.";
        await element.locator('[data-testid="composer-text"]').fill(draftText);
        await element.locator('[data-testid="ideas-toggle"]').click();
        await waitForCondition(
          async () => (await ideasOpenNow(element)) === true,
          5_000,
          "summary opens Ideas before Shown restore",
        );
        await openLook(page, element);
        // Press Shown while Ideas panel is open behind Look: state and effect stay honest (collapsed).
        await element.locator('[data-testid="ideas-shown"]').click();
        await closeLookWithEscape(page, element);
        assert.equal(
          await element.locator('[data-testid="ideas"]').count(),
          1,
          "Shown keeps summary present",
        );
        assert.equal(await ideasOpenNow(element), false, "Shown restores open Ideas panel to collapsed");
        assert.equal(
          await element.locator('[data-testid="composer-text"]').inputValue(),
          draftText,
          "draft kept through Look Ideas visibility changes",
        );

        // Scroll changes neither open state nor ideasHidden, and summary accessibility stays intact.
        const ideasAriaControls = await element
          .locator('[data-testid="ideas-toggle"]')
          .getAttribute("aria-controls");
        assert.equal(ideasAriaControls, "tavola-ideas-panel", "CP4 summary aria-controls preserved");
        await focusStoryScroller(page);
        await scrollStoryTo(page, "top");
        await browserProof.waitForScrollSettled(page);
        await scrollStoryTo(page, "bottom");
        await browserProof.waitForScrollSettled(page);
        assert.equal(
          (await readStorageJson(page, PREFS_KEY)).ideasHidden,
          false,
          "scroll never writes ideasHidden",
        );
        assert.equal(
          await element.locator('[data-testid="ideas"]').count(),
          1,
          "scroll never removes summary",
        );
        assert.equal(
          await element.locator('[data-testid="composer-text"]').inputValue(),
          draftText,
          "draft kept on scroll",
        );

        await captureFull("cp6-phone-ideas-pref-390x700.png");
        results.ideasPreference = {
          hiddenRemovesSummaryVisibleEffect: true,
          hiddenPersistsAcrossReload: true,
          shownRestoresSummaryCollapsed: true,
          shownRestoresCollapsedFromOpenPanel: true,
          summaryClickTogglesOpenOnlyNotPreference: true,
          scrollNeverWritesPreferenceOrSummaryVisibility: true,
          summaryAriaControlsKept: ideasAriaControls,
          draftKeptThroughAllChanges: true,
        };
        ctx.assertions?.record("cp6_look.ideas_preference", "pass");
      },
    );

    await assertCp6HarnessClean(ctx, h, "cp6-look.json");
  } finally {
    await closeCp6Harness(h);
  }
  return {
    summary:
      "CP6 Look preferences persisted device-locally with CP3 theme key sync, whitelisted parsing, scoped Larger text that left the host root font size untouched, and art/paint controls with no-art fallback. Play notes defaulted Off with Turn-ID keyed ratings preserved through Look On/Off overrides and History unchanged. Ideas preference changed only on explicit clicks while Ideas kept collapsed-by-default semantics and drafts survived.",
    cp6Look: results,
    screenshots,
  };
}
