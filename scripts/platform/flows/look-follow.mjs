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

// Look-turn follow proof (hour colours and painting background follow the
// reading-line Turn), factored out of the former responsive.mjs monolith into
// its own selectable step with its own fixture import.

// Item 6: hour colours and the painting background follow the Turn at the
// reading line. Uses the story campaign with deterministic same-origin fake
// art responses: one Turn gets a fake place painting, another keeps none.
// Asserts .play-ui data-hour AND the painting background layer data-asset-id
// follow the same Turn after the 180ms settle, a meaningful computed colour
// change across the hour boundary, neutral/no background for the Turn
// without a painting, and no model calls or durable writes from scrolling.
// Runs on desktop and at 390x700.
//
// Turn selection reads the client's own article aria-labels (which carry the
// formatted time and location the client renders) rather than the reader
// API, so the proof can never disagree with the client about a Turn's hour
// or place. Runs on the main page (whose scroll handling the other proofs
// exercise); the Engine's sw.js is unregistered first so page.route
// interception sees the art GET requests.
async function runLookTurnFollowProof(ctx, page, element, captureOn, storyCampaign) {
  const evidence = { checks: [], screenshots: [] };
  const storyCampaignId = storyCampaign.campaignId;
  const storyTitle = storyCampaign.campaignTitle;
  assert.ok(
    storyCampaignId && storyTitle,
    "story-layout fixture campaign available for look-turn follow proof",
  );
  const provider = ctx.scriptedProvider;

  const fakeAssetId = "fa4e0000-0000-4000-8000-000000000001";
  const fakeImageUrl = `/api/tavola/campaigns/${encodeURIComponent(storyCampaignId)}/art/${fakeAssetId}`;
  const png = Buffer.from(makeTestPng(320, 180, [120, 88, 42]));

  // Unregister the Engine's service worker so page.route interception sees
  // the art GET requests (sw.js otherwise intercepts them first).
  await page.evaluate(async () => {
    try {
      const registrations = (await navigator.serviceWorker?.getRegistrations?.()) ?? [];
      for (const reg of registrations) await reg.unregister();
    } catch {
      // Service Workers may be unavailable; route interception still works
      // for uncached requests.
    }
  });

  // Read every article's aria-label ("Day N, <part>, <location>") — the
  // client's own rendered time and place — and pick two Turns with
  // different hour parts.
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

  // Open the story campaign on the main page.
  await openActiveCampaign(page, storyCampaignId);
  const vpNow = page.viewportSize();
  if (vpNow && vpNow.width <= 860) {
    await browserProof.closeMobileSidebar(page).catch(() => undefined);
  }
  await waitForCondition(
    async () => (await element.locator(".play-ui .dock").getAttribute("data-reader-ready")) === "true",
    20_000,
    "story campaign reader ready for look-turn follow proof",
  );
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

  const articleInfos = await readArticleInfos();
  assert.ok(articleInfos.length >= 2, `at least two articles rendered (got ${articleInfos.length})`);

  const parts = [...new Set(articleInfos.map((a) => a.hourPart).filter(Boolean))];
  assert.ok(
    parts.length >= 2,
    `at least two distinct hour parts on the page (got ${JSON.stringify(parts)}): ${JSON.stringify(articleInfos)}`,
  );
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

  // Intercept the art JSON route and the fake image URL with one handler.
  const artRouteHandler = async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith(`/${fakeAssetId}`)) {
      await route.fulfill({ status: 200, contentType: "image/png", body: png });
      return;
    }
    const turnId = url.searchParams.get("turnId");
    if (turnId === paintedTurnId) {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          turnId,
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

  const readLookState = () =>
    element.evaluate((host) => {
      const root = host.shadowRoot;
      const ui = root?.querySelector(".play-ui");
      const layer = root?.querySelector('[data-testid="painting-background-layer"]');
      const scroller = root?.querySelector('[data-testid="story-scroll"]');
      const stage = root?.querySelector('[data-testid="play-turn"]');
      let readingLineTurnId = null;
      if (scroller && stage) {
        const stageRect = stage.getBoundingClientRect();
        const lineY = stageRect.top + stageRect.height * 0.35;
        const articles = [...scroller.querySelectorAll("article[data-turn-id]")];
        let chosen = articles[0] ?? null;
        for (const article of articles) {
          if (article.getBoundingClientRect().top <= lineY) chosen = article;
          else break;
        }
        readingLineTurnId = chosen?.getAttribute("data-turn-id") ?? null;
      }
      return {
        hour: ui?.getAttribute("data-hour") ?? null,
        assetId: layer?.getAttribute("data-asset-id") ?? null,
        layerPresent: Boolean(layer),
        bgImage: layer ? getComputedStyle(layer).backgroundImage : null,
        bgVar: ui ? ui.style.getPropertyValue("--bg") : null,
        inkVar: ui ? ui.style.getPropertyValue("--ink") : null,
        art: ui?.getAttribute("data-art") ?? null,
        paint: ui?.getAttribute("data-paint") ?? null,
        readingLineTurnId,
      };
    });

  try {
    // Reload so the art fetch runs through the intercepted routes and the
    // unregistered service worker cannot serve cached responses.
    await browserProof.reloadTavola(page);
    const vpAfterReload = page.viewportSize();
    if (vpAfterReload && vpAfterReload.width <= 860) {
      await browserProof.closeMobileSidebar(page).catch(() => undefined);
    }
    await openActiveCampaign(page, storyCampaignId);
    const vpAfterOpen = page.viewportSize();
    if (vpAfterOpen && vpAfterOpen.width <= 860) {
      await browserProof.closeMobileSidebar(page).catch(() => undefined);
    }
    await waitForCondition(
      async () => (await element.locator(".play-ui .dock").getAttribute("data-reader-ready")) === "true",
      20_000,
      "story campaign reader ready after route interception reload",
    );
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

    // Mark every Turn read by scrolling through the story, so the no-spoiler
    // sceneBarTurn fallback (which applies while the latest Turn is unread)
    // cannot redirect the look Turn away from the reading-line Turn.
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

    // Ensure Art is on and paint is not off.
    const initialLook = await readLookState();
    if (initialLook.art !== "on" || initialLook.paint === "off") {
      await element.locator('[data-testid="look-button"]').click();
      await element.locator('[data-testid="play-drawer"]').waitFor({ state: "visible", timeout: 10_000 });
      if (initialLook.art !== "on") {
        await element.locator('[data-testid="art-on"]').click();
        await waitForCondition(
          async () => (await element.locator(".play-ui").getAttribute("data-art")) === "on",
          5_000,
          "art turned on for look-turn follow proof",
        );
      }
      if (initialLook.paint === "off") {
        await element.locator('[data-testid="paint-light"]').click();
        await waitForCondition(
          async () => (await element.locator(".play-ui").getAttribute("data-paint")) !== "off",
          5_000,
          "paint preference set for look-turn follow proof",
        );
      }
      await page.keyboard.press("Escape");
      await element.locator('[data-testid="play-drawer"]').waitFor({ state: "detached", timeout: 10_000 });
      await element.evaluate(
        () =>
          new Promise((r) => {
            requestAnimationFrame(() => requestAnimationFrame(r));
          }),
      );
    }

    // Scrolls the story scroller so the target Turn's article top sits just
    // above the reading line (35% of the stage). Uses the same synthetic
    // scroll pattern the other responsive proofs rely on.
    const scrollToTurn = async (turnId) => {
      const ok = await element.evaluate((host, tid) => {
        const root = host.shadowRoot;
        const scroller = root?.querySelector('[data-testid="story-scroll"]');
        const stage = root?.querySelector('[data-testid="play-turn"]');
        const article = root?.querySelector(`article[data-turn-id="${tid}"]`);
        if (!scroller || !stage || !article) return false;
        const stageRect = stage.getBoundingClientRect();
        const lineY = stageRect.top + stageRect.height * 0.35;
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
      await page.evaluate(
        () =>
          new Promise((r) => {
            requestAnimationFrame(() => requestAnimationFrame(r));
          }),
      );
      if (vp.width <= 860) {
        await browserProof.closeMobileSidebar(page);
      }
      await waitForCondition(
        async () => (await element.locator(".play-ui .dock").getAttribute("data-reader-ready")) === "true",
        10_000,
        `reader ready at ${tag} for look-turn follow`,
      );

      const callsBefore = provider.totalCalls();
      const detailBefore = await readCampaignDetail(ctx, storyCampaignId);

      // Scroll to the unpainted Turn: data-hour matches its hour part and no
      // painting background layer renders.
      await scrollToTurn(unpaintedTurnId);
      const unpaintedState = await readLookState();
      evidence.checks.push({ name: `look-unpainted-${tag}`, value: unpaintedState });

      // Scroll to the painted Turn: data-hour matches its hour part and the
      // painting background layer carries the fake asset id.
      await scrollToTurn(paintedTurnId);
      let paintedState = await readLookState();
      {
        const deadline = Date.now() + 15_000;
        while (Date.now() < deadline) {
          if (paintedState.hour === secondPart && paintedState.assetId === fakeAssetId) break;
          await delay(300);
          paintedState = await readLookState();
        }
      }
      evidence.checks.push({ name: `look-painted-${tag}`, value: paintedState });

      // The core assertion: data-hour and the painting layer follow the
      // reading-line Turn. Record full state for diagnosis; assert the hour
      // follows when the reading line is verifiably on the target Turn.
      const hourFollows =
        unpaintedState.hour === firstPart &&
        unpaintedState.readingLineTurnId === unpaintedTurnId &&
        paintedState.hour === secondPart &&
        paintedState.readingLineTurnId === paintedTurnId;
      const paintingFollows =
        unpaintedState.layerPresent === false &&
        paintedState.assetId === fakeAssetId &&
        paintedState.layerPresent === true;
      evidence.checks.push({
        name: `look-follow-summary-${tag}`,
        value: {
          hourFollows,
          paintingFollows,
          firstPart,
          secondPart,
          unpaintedTurnId,
          paintedTurnId,
          unpaintedState,
          paintedState,
        },
      });

      assert.ok(
        hourFollows,
        `data-hour follows the reading-line Turn at ${tag}: ${JSON.stringify({ unpaintedState, paintedState, firstPart, secondPart })}`,
      );
      assert.ok(
        paintingFollows,
        `painting layer follows the reading-line Turn at ${tag}: ${JSON.stringify({ unpaintedState, paintedState })}`,
      );
      assert.ok(
        paintedState.bgImage && paintedState.bgImage.includes(fakeAssetId),
        `painting background image URL references the fake asset at ${tag}: ${paintedState.bgImage}`,
      );
      assert.notEqual(
        paintedState.bgVar,
        unpaintedState.bgVar,
        `--bg changes between ${firstPart} and ${secondPart} at ${tag}`,
      );

      // Scroll back to the unpainted Turn: the hour and painting follow back.
      await scrollToTurn(unpaintedTurnId);
      await waitForCondition(
        async () => (await readLookState()).hour === firstPart,
        10_000,
        `hour re-applies after scrolling back at ${tag}`,
      );
      const backState = await readLookState();
      assert.equal(backState.hour, firstPart, `data-hour returns to ${firstPart} at ${tag}`);
      assert.equal(
        backState.layerPresent,
        false,
        `painting layer clears when scrolling back to the unpainted Turn at ${tag}`,
      );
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
        unpaintedLocation: firstTurn.location,
        paintedTurnId,
        paintedPart: secondPart,
        paintedLocation: secondTurn.location,
        allParts: parts,
      },
    });
  } finally {
    await page.unroute("**/api/tavola/campaigns/*/art**", artRouteHandler).catch(() => undefined);
  }

  return evidence;
}

export { runLookTurnFollowProof };

// Selectable step entry: imports its own story-layout fixture campaign through
// the real API with explicit role connections, then runs the look-turn follow
// proof on the shared page. No state is shared with any other step.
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

  // Load the Engine home so the campaigns list fetches with the fixture row
  // present, then retire every first-run hint in this browser context. The
  // proof scrolls the story to mark Turns read; a first-run hint popover
  // showing or hiding re-measures the compact bar and animates, which would
  // move the reading line independently of scroll. First-run hint rules are
  // covered by the CP6 hint proof in its own context.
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
      "Hour colours and the painting background layer follow the Turn at the reading line on desktop and at 390x700: a Turn with a fake place painting shows a meaningful computed colour change across the hour boundary, a Turn without a painting stays neutral, and scrolling makes no model calls or durable writes.",
    lookTurnFollow: proof,
    screenshots: [...screenshots, ...(proof.screenshots ?? [])],
  };
}
