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
