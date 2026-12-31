import assert from "node:assert/strict";
import path from "node:path";
import * as browserProof from "../browser-proof.mjs";
import { delay } from "../support.mjs";
import { makeTestPng } from "../../lib/png-fixture.mjs";
import {
  createUiHelpers,
  ensureBrowserPage,
  ensureEngineHome,
  ensureScriptedProviderAndConnection,
  openActiveCampaign,
  readCampaignDetail,
  waitForCondition,
} from "./shared.mjs";
import { buildStoryLayoutFixture } from "./fixtures.mjs";
import { importFixtureEnvelope } from "./fixture-kit.mjs";

// Item 6a: look follows the scene/time boundary at ~55% of the visible
// viewport, then cross-fades painting + tone for 1.4s after the 180ms settle.
async function runLookTurnFollowProof(ctx, page, element, captureOn, storyCampaign) {
  const evidence = { checks: [], screenshots: [] };
  const storyCampaignId = storyCampaign.campaignId;
  assert.ok(storyCampaignId && storyCampaign.campaignTitle, "story-layout fixture campaign available");
  const provider = ctx.scriptedProvider;

  const fakeAssetId = "fa4e0000-0000-4000-8000-000000000001";
  const fakeImageUrl = `/api/tavola/campaigns/${encodeURIComponent(storyCampaignId)}/art/${fakeAssetId}`;
  const png = Buffer.from(makeTestPng(320, 180, [120, 88, 42]));

  await page.evaluate(async () => {
    try {
      const registrations = (await navigator.serviceWorker?.getRegistrations?.()) ?? [];
      for (const reg of registrations) await reg.unregister();
    } catch {}
  });

  await openActiveCampaign(page, storyCampaignId);
  if ((page.viewportSize()?.width ?? 1440) <= 860) {
    await browserProof.closeMobileSidebar(page).catch(() => undefined);
  }
  await waitForCondition(
    async () => (await element.locator(".play-ui .dock").getAttribute("data-reader-ready")) === "true",
    20_000,
    "story campaign reader ready",
  );
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

  const articleInfos = await element.evaluate((host) => {
    const root = host.shadowRoot;
    return [...(root?.querySelectorAll("article[data-turn-id]") ?? [])].map((a) => {
      const m = (a.getAttribute("aria-label") ?? "").match(/^Day \d+,\s*(\w+),\s*(.*)$/u);
      return { id: a.getAttribute("data-turn-id"), hourPart: m ? m[1] : null, location: m ? m[2] : "" };
    });
  });
  assert.ok(articleInfos.length >= 2, `at least two articles rendered (got ${articleInfos.length})`);

  const parts = [...new Set(articleInfos.map((a) => a.hourPart).filter(Boolean))];
  assert.ok(parts.length >= 2, `at least two distinct hour parts: ${JSON.stringify(articleInfos)}`);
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

  const artRouteHandler = async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith(`/${fakeAssetId}`)) {
      await route.fulfill({ status: 200, contentType: "image/png", body: png });
      return;
    }
    if (url.searchParams.get("turnId") === paintedTurnId) {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          turnId: paintedTurnId,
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

  // Reads data-hour, layer computed/inline opacity + asset id, and --bg.
  // Boundary positioning is verified behaviorally: scrollToTurn places the
  // scene-heading anchor at the 55% line and data-hour must follow.
  const readLookState = () =>
    element.evaluate((host) => {
      const root = host.shadowRoot;
      const ui = root?.querySelector(".play-ui");
      const layerA = root?.querySelector('[data-testid="painting-layer-a"]');
      const layerB = root?.querySelector('[data-testid="painting-layer-b"]');
      const readLayer = (layer) =>
        layer
          ? {
              assetId: layer.getAttribute("data-asset-id"),
              opacity: parseFloat(getComputedStyle(layer).opacity),
              inlineOpacity: parseFloat(layer.style.opacity || "0"),
              bgImage: getComputedStyle(layer).backgroundImage,
            }
          : null;
      return {
        hour: ui?.getAttribute("data-hour") ?? null,
        layerA: readLayer(layerA),
        layerB: readLayer(layerB),
        bgVar: ui ? getComputedStyle(ui).getPropertyValue("--bg") : null,
        art: ui?.getAttribute("data-art") ?? null,
        paint: ui?.getAttribute("data-paint") ?? null,
      };
    });

  try {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await browserProof.reloadTavola(page);
    await openActiveCampaign(page, storyCampaignId);
    if ((page.viewportSize()?.width ?? 1440) <= 860) {
      await browserProof.closeMobileSidebar(page).catch(() => undefined);
    }
    await waitForCondition(
      async () => (await element.locator(".play-ui .dock").getAttribute("data-reader-ready")) === "true",
      20_000,
      "reader ready after route interception reload",
    );
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

    // Mark every Turn read by scrolling through the story.
    {
      const scrollStoryTo = (top) =>
        element.evaluate((host, t) => {
          const s = host.shadowRoot?.querySelector('[data-testid="story-scroll"]');
          if (!s) return;
          s.scrollTop = t === "bottom" ? s.scrollHeight : 0;
          s.dispatchEvent(new Event("scroll"));
        }, top);
      await scrollStoryTo("bottom");
      await browserProof.waitForScrollSettled(page);
      const geo = await element.evaluate((host) => {
        const s = host.shadowRoot?.querySelector('[data-testid="story-scroll"]');
        return s ? { max: s.scrollHeight - s.clientHeight } : null;
      });
      if (geo && geo.max > 0) {
        const steps = Math.min(40, Math.ceil(geo.max / 200));
        for (let i = steps; i >= 0; i -= 1) {
          await element.evaluate(
            (host, t) => {
              const s = host.shadowRoot?.querySelector('[data-testid="story-scroll"]');
              if (s) {
                s.scrollTop = t;
                s.dispatchEvent(new Event("scroll"));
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
    const initialLook = await readLookState();
    if (initialLook.art !== "on" || initialLook.paint === "off") {
      await element.locator('[data-testid="look-button"]').click();
      await element.locator('[data-testid="play-drawer"]').waitFor({ state: "visible", timeout: 10_000 });
      if (initialLook.art !== "on") {
        await element.locator('[data-testid="art-on"]').click();
        await waitForCondition(
          async () => (await element.locator(".play-ui").getAttribute("data-art")) === "on",
          5_000,
          "art turned on",
        );
      }
      if (initialLook.paint === "off") {
        await element.locator('[data-testid="paint-light"]').click();
        await waitForCondition(
          async () => (await element.locator(".play-ui").getAttribute("data-paint")) !== "off",
          5_000,
          "paint preference set",
        );
      }
      await page.keyboard.press("Escape");
      await element.locator('[data-testid="play-drawer"]').waitFor({ state: "detached", timeout: 10_000 });
      await element.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    }

    // Scrolls so the target's boundary anchor (scene heading top when present,
    // else article top) sits just above the 55% visible-viewport line.
    const scrollToTurn = async (turnId) => {
      const ok = await element.evaluate((host, tid) => {
        const root = host.shadowRoot;
        const scroller = root?.querySelector('[data-testid="story-scroll"]');
        const article = root?.querySelector(`article[data-turn-id="${tid}"]`);
        if (!scroller || !article) return false;
        const heading = scroller.querySelector(`.scene-head[data-turn-id="${tid}"]`);
        const anchor = heading ?? article;
        const sr = scroller.getBoundingClientRect(),
          vv = window.visualViewport;
        const vTop = Math.max(0, vv?.offsetTop ?? 0),
          iTop = sr.top + scroller.clientTop;
        const visTop = Math.max(vTop, iTop);
        const visBottom = Math.min(
          window.innerHeight,
          (vv?.offsetTop ?? 0) + (vv?.height ?? window.innerHeight),
          iTop + scroller.clientHeight,
        );
        const lineY = visTop + (visBottom - visTop) * 0.55;
        const anchorRect = anchor.getBoundingClientRect();
        const desired = anchorRect.top + scroller.scrollTop - lineY + 8;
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
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      if (vp.width <= 860) {
        await browserProof.closeMobileSidebar(page);
      }
      await waitForCondition(
        async () => (await element.locator(".play-ui .dock").getAttribute("data-reader-ready")) === "true",
        10_000,
        `reader ready at ${tag}`,
      );

      const callsBefore = provider.totalCalls();
      const detailBefore = await readCampaignDetail(ctx, storyCampaignId);

      // Prime the grade cache (first measure is async canvas work). Wait for
      // the painting to arrive AND the fade to settle (computed opacity
      // converged to the inline target).
      await scrollToTurn(paintedTurnId);
      await waitForCondition(
        async () => {
          const s = await readLookState();
          return [s.layerA, s.layerB].some(
            (l) =>
              l &&
              l.assetId === fakeAssetId &&
              l.opacity > 0.01 &&
              Math.abs(l.opacity - l.inlineOpacity) < 0.01,
          );
        },
        20_000,
        `painted Turn painting arrives at ${tag}`,
      );

      await scrollToTurn(unpaintedTurnId);
      await waitForCondition(
        async () => (await readLookState()).hour === firstPart,
        15_000,
        `unpainted Turn look state at ${tag}`,
      );
      await waitForCondition(
        async () => {
          const s = await readLookState();
          return [s.layerA, s.layerB].filter(Boolean).every((l) => l.opacity < 0.01);
        },
        15_000,
        `unpainted fade-out settled at ${tag}`,
      );
      const unpaintedState = await readLookState();
      evidence.checks.push({ name: `look-unpainted-${tag}`, value: unpaintedState });

      // Scroll back to painted (grade cached): sample across settle + fade.
      await scrollToTurn(paintedTurnId);
      const fadeFrames = [];
      for (let i = 0; i < 24; i += 1) {
        fadeFrames.push(await readLookState());
        await delay(100);
      }
      evidence.checks.push({ name: `fade-to-painted-${tag}`, value: fadeFrames });
      const paintedState = fadeFrames[fadeFrames.length - 1];
      evidence.checks.push({ name: `look-painted-${tag}`, value: paintedState });

      // The look follows the boundary: data-hour matches each Turn's part
      // after scrollToTurn places the scene-heading anchor at the 55% line.
      const hourFollows = unpaintedState.hour === firstPart && paintedState.hour === secondPart;
      assert.ok(
        hourFollows,
        `data-hour follows the boundary Turn at ${tag}: ${JSON.stringify({ unpaintedState, paintedState, firstPart, secondPart })}`,
      );

      // The painted Turn shows the fake asset on the visible layer (positive
      // opacity, bg image set). Both layers can carry the asset id after
      // repeated fades; the visible one is what the player sees.
      const paintedLayer = [paintedState.layerA, paintedState.layerB].find(
        (l) => l && l.assetId === fakeAssetId && l.opacity > 0 && l.bgImage.includes(fakeAssetId),
      );
      assert.ok(paintedLayer, `painting layer carries the fake asset at ${tag}`);

      // The unpainted Turn has no visible painting.
      const unpaintedVisible = [unpaintedState.layerA, unpaintedState.layerB].some(
        (l) => l && l.assetId && l.opacity > 0.01,
      );
      assert.ok(!unpaintedVisible, `no visible painting on the unpainted Turn at ${tag}`);

      // Computed --bg changes between the two hour parts.
      assert.notEqual(
        paintedState.bgVar,
        unpaintedState.bgVar,
        `--bg changes across the hour boundary at ${tag}`,
      );

      // Fade evidence: across the sampled frames, computed painting opacity
      // and tone colours take intermediate values (real interpolation over
      // time, not a snap).
      const assetFrameIndex = fadeFrames.findIndex((f) =>
        [f.layerA, f.layerB].some((l) => l && l.assetId === fakeAssetId && l.opacity > 0),
      );
      assert.ok(assetFrameIndex >= 0, `fake asset becomes visible in sampled frames at ${tag}`);
      const fadeOpacities = fadeFrames
        .slice(assetFrameIndex)
        .map((f) => Math.max(f.layerA?.opacity ?? 0, f.layerB?.opacity ?? 0));
      const uniqueOpacities = new Set(fadeOpacities.map((o) => o.toFixed(3)));
      const uniqueBgs = new Set(fadeFrames.map((f) => f.bgVar));
      assert.ok(
        uniqueOpacities.size >= 3 && uniqueBgs.size >= 3,
        `BOTH painting opacity AND tone colour interpolate at ${tag} (opacities: ${[...uniqueOpacities].join(",")}, bgs: ${uniqueBgs.size} distinct)`,
      );
      evidence.checks.push({
        name: `fade-interpolation-${tag}`,
        value: {
          uniqueOpacities: uniqueOpacities.size,
          uniqueBgs: uniqueBgs.size,
          samples: fadeOpacities.length,
        },
      });

      // Scroll back to the unpainted Turn: hour and painting follow back.
      await scrollToTurn(unpaintedTurnId);
      await waitForCondition(
        async () => (await readLookState()).hour === firstPart,
        10_000,
        `hour re-applies after scrolling back at ${tag}`,
      );
      await waitForCondition(
        async () => {
          const s = await readLookState();
          return [s.layerA, s.layerB].filter(Boolean).every((l) => l.opacity < 0.01);
        },
        15_000,
        `scroll-back fade-out settled at ${tag}`,
      );
      const backState = await readLookState();
      assert.equal(backState.hour, firstPart, `data-hour returns to ${firstPart} at ${tag}`);
      const backVisible = [backState.layerA, backState.layerB].some(
        (l) => l && l.assetId && l.opacity > 0.01,
      );
      assert.ok(!backVisible, `painting fades out when scrolling back at ${tag}`);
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

    // Reduced motion: instant, no fade ramp. Sample and verify at most one
    // positive opacity value (the target), never intermediate values.
    await page.emulateMedia({ reducedMotion: "reduce" });
    await scrollToTurn(paintedTurnId);
    const rmFrames = [];
    for (let i = 0; i < 8; i += 1) {
      rmFrames.push(await readLookState());
      await delay(80);
    }
    evidence.checks.push({ name: "fade-reduced-motion", value: rmFrames });
    const rmUnique = new Set(
      rmFrames
        .map((f) => Math.max(f.layerA?.opacity ?? 0, f.layerB?.opacity ?? 0))
        .filter((o) => o > 0.01)
        .map((o) => o.toFixed(3)),
    );
    assert.ok(rmUnique.size <= 1, `reduced motion instant: ${[...rmUnique].join(",")}`);
    await page.emulateMedia({ reducedMotion: "no-preference" });
  } finally {
    await page.unroute("**/api/tavola/campaigns/*/art**", artRouteHandler).catch(() => undefined);
  }

  return evidence;
}

export { runLookTurnFollowProof };

export async function runLookFollowStep(ctx) {
  const page = await ensureBrowserPage(ctx);
  const ui = createUiHelpers(ctx, page);
  const element = ui.element;
  const connection = await ensureScriptedProviderAndConnection(ctx);
  assert.ok(ctx.scriptedProvider, "scripted provider is available for the look_follow step");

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
  ctx.assertions?.record("look_follow.fixture_import", "pass");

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

  const proof = await runLookTurnFollowProof(ctx, page, element, captureOn, storyFixture);
  ctx.assertions?.record("look_follow.proof", "pass");
  return {
    summary:
      "Look follows the scene/time boundary at ~55% viewport, cross-fading painting + tone for 1.4s. Computed opacity and tone interpolate; reduced motion is instant; scrolling makes no model calls or durable writes.",
    lookTurnFollow: proof,
    screenshots: [...screenshots, ...(proof.screenshots ?? [])],
  };
}
