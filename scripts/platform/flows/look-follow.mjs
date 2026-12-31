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

// Item 6a: hour colours and painting follow the scene/time boundary at ~55%
// of the visible viewport (beam.html's pickWorld rule), then cross-fade for
// 1.4s after the 180ms settle. Desktop and 390x700.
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

  const articleInfos = await readArticleInfos();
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

  // Reads data-hour, both painting layers' computed opacity/asset id, computed
  // --bg, and the expected boundary Turn at 55% of the visible viewport.
  const readLookState = () =>
    element.evaluate((host) => {
      const root = host.shadowRoot;
      const ui = root?.querySelector(".play-ui");
      const scroller = root?.querySelector('[data-testid="story-scroll"]');
      const layerA = root?.querySelector('[data-testid="painting-layer-a"]');
      const layerB = root?.querySelector('[data-testid="painting-layer-b"]');
      const readLayer = (layer) =>
        layer
          ? {
              assetId: layer.getAttribute("data-asset-id"),
              opacity: parseFloat(getComputedStyle(layer).opacity),
              bgImage: getComputedStyle(layer).backgroundImage,
            }
          : null;
      let boundaryTurnId = null;
      if (scroller) {
        const sr = scroller.getBoundingClientRect();
        const vv = window.visualViewport;
        const viewTop = Math.max(0, vv ? vv.offsetTop : 0);
        const viewBottom = Math.min(window.innerHeight, vv ? vv.offsetTop + vv.height : window.innerHeight);
        const innerTop = sr.top + scroller.clientTop;
        const visibleTop = Math.max(viewTop, innerTop);
        const visibleBottom = Math.min(viewBottom, innerTop + scroller.clientHeight);
        const lineY = visibleTop + (visibleBottom - visibleTop) * 0.55;
        const articles = [...scroller.querySelectorAll("article[data-turn-id]")];
        let prev = null;
        let chosen = null;
        for (const a of articles) {
          const label = a.getAttribute("aria-label") ?? "";
          const m = label.match(/^Day \d+,\s*(\w+),\s*(.*)$/u);
          const part = m ? m[1] : "";
          const loc = m ? m[2] : label;
          const isBoundary = !prev || part !== prev.part || loc !== prev.loc;
          if (isBoundary && a.getBoundingClientRect().top <= lineY) chosen = a.getAttribute("data-turn-id");
          if (isBoundary) prev = { part, loc };
        }
        boundaryTurnId = chosen ?? articles[0]?.getAttribute("data-turn-id") ?? null;
      }
      return {
        hour: ui?.getAttribute("data-hour") ?? null,
        layerA: readLayer(layerA),
        layerB: readLayer(layerB),
        bgVar: ui ? getComputedStyle(ui).getPropertyValue("--bg") : null,
        art: ui?.getAttribute("data-art") ?? null,
        paint: ui?.getAttribute("data-paint") ?? null,
        boundaryTurnId,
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

    // Scrolls so the target Turn's article top sits just above the 55%
    // visible-viewport boundary line.
    const scrollToTurn = async (turnId) => {
      const ok = await element.evaluate((host, tid) => {
        const root = host.shadowRoot;
        const scroller = root?.querySelector('[data-testid="story-scroll"]');
        const article = root?.querySelector(`article[data-turn-id="${tid}"]`);
        if (!scroller || !article) return false;
        const sr = scroller.getBoundingClientRect();
        const vv = window.visualViewport;
        const viewTop = Math.max(0, vv ? vv.offsetTop : 0);
        const viewBottom = Math.min(window.innerHeight, vv ? vv.offsetTop + vv.height : window.innerHeight);
        const innerTop = sr.top + scroller.clientTop;
        const visibleTop = Math.max(viewTop, innerTop);
        const visibleBottom = Math.min(viewBottom, innerTop + scroller.clientHeight);
        const lineY = visibleTop + (visibleBottom - visibleTop) * 0.55;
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

      // Prime the grade cache: scroll to the painted Turn, wait for the
      // painting to fully arrive (first measure is async canvas work).
      await scrollToTurn(paintedTurnId);
      await waitForCondition(
        async () => {
          const s = await readLookState();
          return [s.layerA, s.layerB].some((l) => l && l.assetId === fakeAssetId && l.opacity > 0.01);
        },
        20_000,
        `painted Turn painting arrives at ${tag}`,
      );
      await delay(1600);

      // Scroll to the unpainted Turn and let the fade-out complete.
      await scrollToTurn(unpaintedTurnId);
      await waitForCondition(
        async () => {
          const s = await readLookState();
          return s.hour === firstPart && s.boundaryTurnId === unpaintedTurnId;
        },
        15_000,
        `unpainted Turn look state at ${tag}`,
      );
      await delay(1600);
      const unpaintedState = await readLookState();
      evidence.checks.push({ name: `look-unpainted-${tag}`, value: unpaintedState });

      // Scroll back to the painted Turn (grade now cached): sample rapidly
      // across the settle + 1.4s cross-fade to capture interpolation.
      await scrollToTurn(paintedTurnId);
      const fadeFrames = [];
      for (let i = 0; i < 24; i += 1) {
        fadeFrames.push(await readLookState());
        await delay(100);
      }
      evidence.checks.push({ name: `fade-to-painted-${tag}`, value: fadeFrames });
      const paintedState = fadeFrames[fadeFrames.length - 1];
      evidence.checks.push({ name: `look-painted-${tag}`, value: paintedState });

      // The look follows the boundary Turn at 55% of the visible viewport.
      const hourFollows =
        unpaintedState.hour === firstPart &&
        unpaintedState.boundaryTurnId === unpaintedTurnId &&
        paintedState.hour === secondPart &&
        paintedState.boundaryTurnId === paintedTurnId;
      assert.ok(
        hourFollows,
        `data-hour follows the boundary Turn at ${tag}: ${JSON.stringify({ unpaintedState, paintedState, firstPart, secondPart })}`,
      );

      // The painted Turn shows the fake asset on the visible layer (positive
      // opacity). Both layers can carry the asset id after repeated fades;
      // the visible one is the layer the player sees.
      const paintedLayer = [paintedState.layerA, paintedState.layerB].find(
        (l) => l && l.assetId === fakeAssetId && l.opacity > 0,
      );
      assert.ok(paintedLayer, `painting layer carries the fake asset at ${tag}`);
      assert.ok(
        paintedLayer.bgImage.includes(fakeAssetId),
        `painting bg image references the fake asset at ${tag}`,
      );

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
        uniqueOpacities.size >= 3 || uniqueBgs.size >= 3,
        `fade interpolates over time at ${tag} (opacities: ${[...uniqueOpacities].join(",")}, bgs: ${uniqueBgs.size} distinct)`,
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
      await delay(1600);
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

    evidence.checks.push({
      name: "look-turn-selection",
      value: {
        unpaintedTurnId,
        unpaintedPart: firstPart,
        paintedTurnId,
        paintedPart: secondPart,
        allParts: parts,
      },
    });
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
      "Hour colours and painting follow the scene/time boundary at ~55% of the visible viewport, cross-fading for 1.4s after the 180ms settle: computed opacity and tone interpolate, neutral destinations fade out, scrolling makes no model calls or durable writes. Desktop and 390x700.",
    lookTurnFollow: proof,
    screenshots: [...screenshots, ...(proof.screenshots ?? [])],
  };
}
