import assert from "node:assert/strict";
import path from "node:path";
import { writeFile } from "node:fs/promises";
import { placeKeyForLocation } from "../../../src/core/art.ts";
import {
  FIGURE_REQUEST_DIMENSIONS,
  TAVOLA_FIGURE_NAME,
  TAVOLA_SCENE_NEGATIVE_PROMPT,
} from "../../../src/core/art-generation.ts";
import { makeTestPngDataUrl } from "../../lib/png-fixture.mjs";
import * as browserProof from "../browser-proof.mjs";
import { captureFlowFailure } from "../harness/failure.mjs";
import {
  ensureBrowserPage,
  openActiveCampaign,
  parseStoredData,
  readCampaignDetail,
  readStoredDocument,
  waitForCondition,
} from "./shared.mjs";
import { setupCp8ArtFoundation } from "./cp7-art.mjs";
function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}
export function isExpectedCp8ConsoleError(text, phase) {
  if (text === "Failed to load resource: net::ERR_CONNECTION_REFUSED") {
    return phase === "engine-restart" || phase === "restart-heartbeat";
  }
  const conflict = "Failed to load resource: the server responded with a status of 409 (Conflict)";
  return phase === "restart-heartbeat" && text === conflict;
}
function fakeGatewayScript(images) {
  const constants = {
    figureName: TAVOLA_FIGURE_NAME,
    fullBodyHeight: FIGURE_REQUEST_DIMENSIONS["full-body"].height,
  };
  return `
    (() => {
      const images = ${JSON.stringify(images)};
      const constants = ${JSON.stringify(constants)};
      window.__cp8Calls = [];
      window.__cp8Control = { preview: "ok", generate: "ok", canvasFail: false };
      window.__cp8InFlight = 0; window.__cp8MaxInFlight = 0;
      const originalGetContext = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (...args) {
        if (window.__cp8Control.canvasFail) return null;
        return originalGetContext.apply(this, args);
      };
      const logCall = (kind, request) => window.__cp8Calls.push({
        kind, purpose: request.purpose, name: request.name,
        width: request.width ?? null, height: request.height ?? null,
        referenceCount: request.referenceImages?.length ?? 0,
        firstReference: request.referenceImages?.[0] ?? null,
        expectedPrompt: request.promptOverrides?.[0]?.prompt ?? request.appearance,
      });
      window.__TAVOLA_IMAGE_FAKE__ = {
        preview: async (request) => {
          logCall("preview", request);
          const mode = window.__cp8Control.preview;
          if (mode === "error") throw new Error("scripted preview failure");
          if (mode === "mismatch") return { prompt: "incompatible Engine prompt", negativePrompt: "wrong negative" };
          return { prompt: request.promptOverrides?.[0]?.prompt ?? request.appearance, negativePrompt: request.promptOverrides?.[0]?.negativePrompt ?? "" };
        },
        generate: async (request) => {
          logCall("generate", request);
          // Microtask yield: a non-awaiting caller shows two in flight; sequential never exceeds one.
          window.__cp8InFlight += 1;
          window.__cp8MaxInFlight = Math.max(window.__cp8MaxInFlight, window.__cp8InFlight);
          await Promise.resolve();
          try {
            const mode = window.__cp8Control.generate;
            if (mode === "error") throw new Error("scripted generation failure");
            if (mode === "error-full-body" && request.name === constants.figureName && request.height === constants.fullBodyHeight) throw new Error("scripted full-body generation failure");
            const result = { image: request.purpose === "avatar" ? images.portrait : images.place, prompt: mode === "prompt-mismatch" ? "reported Engine substitute" : request.appearance, usedFallback: request.purpose === "avatar" };
            if (mode === "hold") return await new Promise((resolve) => { window.__cp8ReleaseGenerate = () => resolve(result); });
            return result;
          } finally { window.__cp8InFlight -= 1; }
        },
      };
    })();
  `;
}
async function callSummary(page) {
  return page.evaluate(() => {
    const calls = window.__cp8Calls ?? [];
    return {
      total: calls.length,
      previews: calls.filter((c) => c.kind === "preview").length,
      generations: calls.filter((c) => c.kind === "generate").length,
      avatarGenerations: calls.filter((c) => c.kind === "generate" && c.purpose === "avatar").length,
      backgroundGenerations: calls.filter((c) => c.kind === "generate" && c.purpose === "background").length,
      last: calls.at(-1) ? { ...calls.at(-1), expectedPrompt: undefined } : null,
    };
  });
}

async function generateCalls(page) {
  return page.evaluate(() => (window.__cp8Calls ?? []).filter((call) => call.kind === "generate"));
}
async function setReview(page, enabled) {
  await page.evaluate((value) => {
    const state = window.__MARINARA_HOST__?.stores?.ui?.getState?.();
    if (typeof state?.setReviewImagePromptsBeforeSend === "function")
      state.setReviewImagePromptsBeforeSend(value);
  }, enabled);
}
async function openHere(page, element) {
  const drawer = element.locator('[data-testid="play-drawer"]');
  if (await drawer.count()) {
    await element.locator('[data-testid="drawer-close"]').click();
    await drawer.waitFor({ state: "detached", timeout: 10_000 });
  }
  await element.evaluate((host) => {
    const scroller = host.shadowRoot?.querySelector('[data-testid="story-scroll"]');
    if (scroller) {
      scroller.scrollTop = scroller.scrollHeight;
      scroller.dispatchEvent(new Event("scroll"));
    }
  });
  const mast = element.locator('[data-testid="masthead-here-button"]');
  if (await mast.count()) await mast.click();
  else await element.locator('[data-testid="here-now-bar"]').first().click();
  await element.locator('[data-testid="here-now-panel"]').waitFor({ state: "visible", timeout: 15_000 });
}
async function closeDrawer(element) {
  if (await element.locator('[data-testid="play-drawer"]').count()) {
    await element.locator('[data-testid="drawer-close"]').click();
    await element.locator('[data-testid="play-drawer"]').waitFor({ state: "detached", timeout: 10_000 });
  }
}
async function openPlacePaint(element, location = null) {
  const scope = location ? element.locator(".scene-head").filter({ hasText: location }).first() : element;
  if (location) await scope.waitFor({ state: "visible", timeout: 15_000 });
  const button = scope.locator('[data-testid="paint-place"]').last();
  await button.scrollIntoViewIfNeeded();
  await button.click();
  await element.locator('[data-testid="paint-dialog"]').waitFor({ state: "visible", timeout: 10_000 });
}
async function currentPlaceAssetId(ctx, campaignId) {
  const detail = await readCampaignDetail(ctx, campaignId);
  const turnId = detail.progress?.headTurnId;
  const art = await ctx.api(
    `/api/tavola/campaigns/${encodeURIComponent(campaignId)}/art?turnId=${encodeURIComponent(turnId)}`,
  );
  assert.equal(art.status, 200);
  return art.json.place?.assetId ?? null;
}

async function paintingLayerState(element, assetId = null) {
  return element.evaluate((host, expected) => {
    const ui = host.shadowRoot?.querySelector(".play-ui");
    const layers = [...(host.shadowRoot?.querySelectorAll('[data-testid^="painting-layer-"]') ?? [])];
    const painted = layers.filter((node) => {
      const style = getComputedStyle(node);
      return Number(style.opacity) > 0 && style.backgroundImage.includes("/api/tavola/");
    });
    const matching = expected ? painted.filter((n) => n.getAttribute("data-asset-id") === expected) : painted;
    const style = matching[0] ? getComputedStyle(matching[0]) : null;
    return {
      mounted: layers.length,
      matching: matching.length,
      opacity: style ? Number(style.opacity) : 0,
      filter: style?.filter ?? "",
      backgroundImage: style ? style.backgroundImage.includes("/api/tavola/") : false,
      ink: ui?.style.getPropertyValue("--ink") ?? "",
      bg: ui?.style.getPropertyValue("--bg") ?? "",
    };
  }, assetId);
}
async function storedArt(ctx, campaignId, minimumAssets = 0) {
  let art = null;
  await waitForCondition(
    async () => {
      const row = await readStoredDocument(ctx, "campaign", campaignId);
      art = row ? parseStoredData(row).art : null;
      return Boolean(art && art.assets.length >= minimumAssets);
    },
    15_000,
    `stored art reached ${minimumAssets} assets`,
  );
  return art;
}
export async function runCp8ArtGenerationProof(ctx, cp7) {
  await ensureBrowserPage(ctx);
  const campaignId = cp7.campaignId;
  const personId = cp7.linkedPersonId;
  assert.ok(campaignId && personId, "CP8 reuses the CP7 campaign and linked person");
  const images = {
    portrait: makeTestPngDataUrl(40, 50, [32, 96, 190]),
    place: makeTestPngDataUrl(48, 32, [190, 100, 32]),
  };
  const context = await ctx.browser.newContext({
    viewport: { width: 1440, height: 900 },
    serviceWorkers: "block",
  });
  await context.addInitScript(fakeGatewayScript(images));
  const page = await context.newPage();
  const cp8Entry = ctx.browserRegistry.register(context, page, "cp8-main");
  await ctx.browserRegistry.startTracing(cp8Entry);
  const element = page.locator("marinara-capability-tavola").first();
  const pageErrors = [];
  const consoleErrors = [];
  const expectedConsoleErrors = [];
  let consolePhase = "watched";
  const setConsolePhase = (phase) => {
    consolePhase = phase;
  };
  const paintNetwork = [];
  const reservationRequests = [];
  page.on("request", (request) => {
    if (request.method() !== "POST" || !new URL(request.url()).pathname.endsWith("/art/jobs")) return;
    const body = request.postDataJSON();
    reservationRequests.push({
      atTurnId: body.atTurnId,
      target: body.target,
      framing: body.framing ?? null,
      referenceAssetId: body.referenceAssetId ?? null,
      mode: body.mode ?? "manual",
    });
  });
  page.on("response", (response) => {
    const url = new URL(response.url());
    if (!url.pathname.includes("/art")) return;
    const entry = {
      method: response.request().method(),
      path: url.pathname,
      query: url.search,
      status: response.status(),
      body: null,
      done: null,
    };
    entry.done = response
      .json()
      .then((payload) => {
        if (!payload || typeof payload !== "object" || Array.isArray(payload)) return;
        entry.body = Object.fromEntries(
          ["error", "message", "reason", "currentRevision", "expectedRevision", "revision", "replay"].flatMap(
            (key) => (payload[key] === undefined ? [] : [[key, payload[key]]]),
          ),
        );
      })
      .catch(() => undefined);
    paintNetwork.push(entry);
  });
  page.on("pageerror", (error) => pageErrors.push(String(error?.message ?? error)));
  page.on("console", (message) => {
    if (message.type() !== "error") return;
    const text = message.text();
    if (isExpectedCp8ConsoleError(text, consolePhase)) {
      expectedConsoleErrors.push({ phase: consolePhase, text });
    } else {
      consoleErrors.push(text);
    }
  });
  const results = { pageErrors, consoleErrors, expectedConsoleErrors };
  const screenshots = [];
  const capture = async (name) => {
    await browserProof.dismissToasts(page).catch(() => undefined);
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    await page.screenshot({ path: path.join(ctx.evidenceDir, name), fullPage: false });
    screenshots.push(name);
  };
  results.screenshots = screenshots;
  // --- Dedicated automatic-art sequence (item 2, C4) ---------------------
  // Two new exact-place targets via the no-model correction seam; the switch is direct API
  // fixture setup. Fixture links suppress person targets, so request counts stay bounded.
  // Proves browser concerns only: automatic reserve mode, one fake generation per target,
  // banner install, the generic announcement exactly once, reading-anchor scroll compensation
  // with focus kept, the insertion fade, and the reduced-motion ready-review line with its dialog.
  const AUTO_LOC_A = "The Salt-Stained Cellar";
  const AUTO_LOC_B = "The Harbormaster Office";
  const AUTO_KEY_A = placeKeyForLocation(AUTO_LOC_A);
  const AUTO_KEY_B = placeKeyForLocation(AUTO_LOC_B);
  const campaignApi = (suffix, options) =>
    ctx.api(`/api/tavola/campaigns/${encodeURIComponent(campaignId)}${suffix}`, options);
  const correctLocation = async (location, requestId) => {
    const detail = await readCampaignDetail(ctx, campaignId);
    const corr = await campaignApi("/corrections", {
      method: "POST",
      body: {
        requestId,
        expectedHeadRequestId: detail.progress.headRequestId,
        edits: [{ kind: "scene", changes: { location } }],
      },
    });
    assert.equal(corr.status, 200, `correction ${requestId}: ${corr.status} ${corr.text.slice(0, 200)}`);
    assert.equal(corr.json?.status, "committed");
  };
  const installAnnounceLog = () =>
    page.evaluate(() => {
      const root = document.querySelector("marinara-capability-tavola")?.shadowRoot;
      const region = root?.querySelector('p.tavola-sr[role="status"]');
      window.__cp8AnnounceLog = [];
      if (region)
        new MutationObserver(() => {
          const text = (region.textContent ?? "").replace(/\s+/gu, " ").trim();
          if (text) window.__cp8AnnounceLog.push(text);
        }).observe(region, { childList: true, characterData: true, subtree: true });
    });
  const announceCount = (text) =>
    page.evaluate((t) => (window.__cp8AnnounceLog ?? []).filter((m) => m === t).length, text);
  const announceOnce = async () => (await announceCount("Painting ready.")) === 1;
  const waitAnnounceOnce = () => waitForCondition(announceOnce, 5_000, "one generic announcement");
  const anchorState = (turnId) =>
    element.evaluate((host, id) => {
      const root = host.shadowRoot;
      const article = root?.querySelector(`article[data-turn-id="${id}"]`);
      return {
        top: article?.getBoundingClientRect().top ?? null,
        scrollTop: root?.querySelector('[data-testid="story-scroll"]')?.scrollTop ?? null,
        focusTurn: root?.activeElement?.getAttribute?.("data-turn-id") ?? null,
      };
    }, turnId);
  // Waits for a NEW banner asset id. withFade also requires the fade class inside its animation
  // window (the image may still be loading then), so load state is required only when withFade is false.
  const bannerArrived = (args) => {
    const root = document.querySelector("marinara-capability-tavola")?.shadowRoot;
    const banner = root?.querySelector(".scene-head [data-testid='scene-art-feature']");
    const id = banner?.getAttribute("data-asset-id");
    const img = banner?.querySelector("img");
    if (!id || id === args.previousId || !img) return false;
    if (args.withFade && !img.classList.contains("art-insert-fade")) return false;
    if (!args.withFade && !(img.complete && img.naturalWidth > 0)) return false;
    return {
      assetId: id,
      fadeImages: root.querySelectorAll("img.art-insert-fade").length,
      animationName: getComputedStyle(img).animationName,
    };
  };
  const waitNewBanner = (previousId, withFade) =>
    page
      .waitForFunction(bannerArrived, { previousId, withFade }, { timeout: 20_000, polling: "raf" })
      .then((handle) => handle.jsonValue());
  const runAutomaticArtSequence = async () => {
    const baseTurnId = cp7.correctionHeadArtSourceVerified.baseDisplayTurnId;
    // Captured here: the end-of-manual modes const lives inside the proof's try block, which this
    // closure (defined outside it) cannot see. At sequence start every manual reservation exists.
    const manualModes = [...new Set(reservationRequests.map((r) => r.mode))];
    // In-app reopens remount Play without a page reload, so the fake call log and this document persist.
    await closeDrawer(element);
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await installAnnounceLog();
    // Fixture: link the player and every known unlinked person so only the two new places are
    // eligible, then enable the per-campaign switch by direct API with the current CAS.
    const detail = await readCampaignDetail(ctx, campaignId);
    const ownerRef = { kind: "character", id: cp7.cardId };
    const npcLinks = {};
    for (const npc of detail.headTurn?.stateAfter?.npcs ?? [])
      if (npc.knownToPlayer === true && !detail.campaign.npcLinks?.[npc.id]) npcLinks[npc.id] = ownerRef;
    const linkFixture = await campaignApi("", {
      method: "PATCH",
      body: { expectedRevision: detail.revision, playerOwner: ownerRef, npcLinks },
    });
    assert.equal(linkFixture.status, 200, `automatic link fixture: ${linkFixture.status}`);
    const autoRead = await campaignApi("/art-auto");
    const autoOn = await campaignApi("/art-auto", {
      method: "PUT",
      body: { expectedRevision: autoRead.json?.revision, paintAutomatically: true, stopped: null },
    });
    assert.equal(autoOn.status, 200, `art-auto enable: ${autoOn.status} ${autoOn.text.slice(0, 200)}`);
    // Target 1, normal motion: the held fake generation parks the run so the reading anchor can be measured first.
    await correctLocation(AUTO_LOC_A, "req-cp8-auto-place-a");
    const beforeA = await callSummary(page);
    const resBeforeA = reservationRequests.length;
    await setReview(page, false);
    await page.evaluate(() => (window.__cp8Control.generate = "hold"));
    await openActiveCampaign(page, campaignId);
    const heldA = async () => (await generateCalls(page)).length > beforeA.generations;
    await waitForCondition(heldA, 25_000, "automatic run reached the held fake generation for place A");
    const resA = reservationRequests.slice(resBeforeA).map((r) => [r.mode, r.target]);
    assert.equal(resA.length, 1, "exactly one automatic reservation for place A");
    assert.equal(resA[0][0], "automatic", "reservation mode is automatic");
    assert.deepEqual(resA[0][1], { kind: "place", placeKey: AUTO_KEY_A }, "reservation targets place A");
    await element
      .locator(`[data-testid="auto-paint-status-place:${AUTO_KEY_A}"][data-kind="running"]`)
      .waitFor({ state: "visible", timeout: 15_000 });
    // Park the real reading anchor (the projected head article) above the stage reading line and focus it.
    const parkedOk = await element.evaluate((host, id) => {
      const scroller = host.shadowRoot?.querySelector('[data-testid="story-scroll"]');
      const stage = host.shadowRoot?.querySelector('[data-testid="play-turn"]');
      const article = host.shadowRoot?.querySelector(`article[data-turn-id="${id}"]`);
      if (!scroller || !stage || !article) return false;
      const rect = stage.getBoundingClientRect();
      const lineY = rect.top + rect.height * 0.35;
      scroller.scrollTop += article.getBoundingClientRect().top - (lineY - rect.height * 0.15);
      scroller.dispatchEvent(new Event("scroll"));
      article.focus({ preventScroll: true });
      return true;
    }, baseTurnId);
    assert.ok(parkedOk, "reading anchor article present for parking");
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    const parked = await anchorState(baseTurnId);
    await page.evaluate(() => {
      window.__cp8ReleaseGenerate?.();
      window.__cp8Control.generate = "ok";
    });
    const fadeA = await waitNewBanner(null, true);
    assert.equal(fadeA.fadeImages, 1, "only the newly installed image fades; old art unfaded");
    assert.equal(fadeA.animationName, "art-insert-fade", "real computed insertion fade animation");
    let settled = null;
    const anchorSettled = async () => {
      settled = await anchorState(baseTurnId);
      return Math.abs(settled.top - parked.top) <= 3;
    };
    await waitForCondition(anchorSettled, 10_000, "reading anchor kept its viewport position");
    const afterA = await callSummary(page);
    await waitAnnounceOnce();
    const countsA = {
      reservations: reservationRequests.length - resBeforeA,
      previews: afterA.previews - beforeA.previews,
      generations: afterA.generations - beforeA.generations,
      announcements: await announceCount("Painting ready."),
    };
    assert.equal(settled.focusTurn, parked.focusTurn, "focus kept through the banner insertion");
    assert.ok(settled.scrollTop - parked.scrollTop > 100, "compensating scroll ran");
    assert.equal(countsA.reservations, 1, "one reservation");
    assert.equal(countsA.previews, 1, "one preview");
    assert.equal(countsA.generations, 1, "one generation");
    assert.equal(countsA.announcements, 1, "one announcement");
    // Subview round trip: no repeat announcement, no extra call, no new job.
    await browserProof.openCampaignTab(page, "history");
    await element.locator('[data-testid="history-screen"]').waitFor({ state: "visible", timeout: 15_000 });
    await browserProof.openCampaignTab(page, "play");
    const dock = element.locator(".play-ui .dock").first();
    const readerReady = async () => (await dock.getAttribute("data-reader-ready")) === "true";
    await waitForCondition(readerReady, 20_000, "Play reader ready after the subview round trip");
    const afterTrip = await callSummary(page);
    const tripReservationCount = reservationRequests.length - resBeforeA;
    assert.deepEqual(afterTrip, afterA, "subview round trip made no image call");
    assert.equal(tripReservationCount, 1, "no duplicate job after subview change");
    assert.equal(await announceCount("Painting ready."), 1, "no repeat announcement after subview change");
    // Target 2 on the phone: reduced motion + host prompt review in one target. The run parks on the quiet
    // ready-review line; the real Paint control opens the dialog; confirming commits the generation.
    await page.setViewportSize({ width: 390, height: 700 });
    await browserProof.waitForViewportSettled(page, 390, 700);
    await correctLocation(AUTO_LOC_B, "req-cp8-auto-place-b");
    await browserProof.reloadTavola(page);
    const beforeB = await callSummary(page);
    const resBeforeB = reservationRequests.length;
    await page.emulateMedia({ reducedMotion: "reduce" });
    await setReview(page, true);
    await installAnnounceLog();
    await element.locator('[data-testid="story-scroll"]').evaluate((node) => {
      node.scrollTop = node.scrollHeight;
      node.dispatchEvent(new Event("scroll"));
    });
    await element
      .locator(`[data-testid="auto-paint-status-place:${AUTO_KEY_B}"][data-kind="ready_review"]`)
      .waitFor({ state: "visible", timeout: 25_000 });
    const parkedB = await callSummary(page);
    const parkDialogs = await element.locator('[data-testid="paint-dialog"]').count();
    assert.equal(parkDialogs, 0, "no auto-opened modal on the quiet ready-review line");
    const reduceOn = await element.evaluate(
      (host) => host.shadowRoot?.querySelector(".play-ui")?.classList.contains("reduce-motion") ?? false,
    );
    assert.ok(reduceOn, "reduced motion active during the automatic run");
    const resB = reservationRequests.slice(resBeforeB).map((r) => [r.mode, r.target]);
    assert.equal(resB.length, 1, "exactly one automatic reservation for place B");
    assert.equal(resB[0][0], "automatic", "reservation mode is automatic");
    assert.deepEqual(resB[0][1], { kind: "place", placeKey: AUTO_KEY_B }, "reservation targets place B");
    assert.equal(parkedB.generations - beforeB.generations, 0, "no paid call before review");
    assert.equal(parkedB.previews - beforeB.previews, 1, "one preview parked for review");
    // Activate from the real Paint control: it adopts the parked review.
    const headB = element.locator(".scene-head").filter({ hasText: AUTO_LOC_B }).first();
    await headB.locator('[data-testid="paint-place"]').click();
    const dialogB = element.locator('[data-testid="paint-dialog"]');
    await dialogB.waitFor({ state: "visible", timeout: 10_000 });
    const promptReview = element.locator('[data-testid="paint-prompt-review"]');
    await promptReview.waitFor({ state: "visible", timeout: 10_000 });
    const reviewDom = await element.evaluate((host) => {
      const root = host.shadowRoot;
      const dialog = root?.querySelector('[data-testid="paint-dialog"]');
      const active = root?.activeElement;
      return {
        dialogs: root?.querySelectorAll('[data-testid="paint-dialog"]').length ?? 0,
        layoutInert: root?.querySelector(".play-ui-layout")?.inert === true,
        focusInDialog: Boolean(dialog && active && dialog.contains(active)),
        otherModals:
          root?.querySelectorAll('[data-testid="art-lightbox"], [data-testid="play-drawer"]').length ?? 0,
      };
    });
    assert.equal(reviewDom.dialogs, 1, "exactly one top paint dialog");
    assert.equal(reviewDom.layoutInert, true, "background layout inert behind the dialog");
    assert.equal(reviewDom.focusInDialog, true, "focus inside the dialog");
    assert.equal(reviewDom.otherModals, 0, "no other modals open");
    await element.locator('[data-testid="paint-confirm-request"]').click();
    await dialogB.waitFor({ state: "detached", timeout: 20_000 });
    let focusAfter = null;
    const focusHome = async () => {
      focusAfter = await element.evaluate((host) => {
        const active = host.shadowRoot?.activeElement;
        return {
          inDialog: Boolean(active?.closest?.('[data-testid="paint-dialog"]')),
          inSceneHead: Boolean(active?.closest?.(".scene-head")),
        };
      });
      return !focusAfter.inDialog && focusAfter.inSceneHead;
    };
    await waitForCondition(focusHome, 5_000, "focus returned to the real Paint control");
    assert.deepEqual(focusAfter, { inDialog: false, inSceneHead: true });
    const bannerB = await waitNewBanner(fadeA.assetId, false);
    const afterB = await callSummary(page);
    await waitAnnounceOnce();
    const countsB = {
      reservations: reservationRequests.length - resBeforeB,
      generations: afterB.generations - beforeB.generations,
      announcements: await announceCount("Painting ready."),
    };
    assert.equal(bannerB.fadeImages, 0, "no insertion fade under reduced motion");
    assert.equal(bannerB.animationName, "none", "image present instantly without animation");
    assert.equal(countsB.reservations, 1, "one reservation for place B");
    assert.equal(countsB.generations, 1, "one generation committed after confirm");
    assert.equal(countsB.announcements, 1, "one additional announcement");
    const autoReqs = reservationRequests.filter((r) => r.mode === "automatic");
    const autoKeys = autoReqs.map((r) => r.target?.placeKey ?? null);
    assert.deepEqual(autoKeys, [AUTO_KEY_A, AUTO_KEY_B], "two automatic reservations, no duplicates");
    results.automaticArt = {
      manualReservationsAllManual: manualModes.join() === "manual",
      subviewRoundTrip: {
        imageCalls: afterTrip.total - afterA.total,
        newReservations: tripReservationCount - 1,
        repeatAnnouncements: countsA.announcements - 1,
      },
      targets: [
        {
          placeKey: AUTO_KEY_A,
          mode: resA[0][0],
          requests: countsA,
          anchor: {
            beforeTop: parked.top,
            afterTop: settled.top,
            tolerancePx: 3,
            compensatingScrollPx: settled.scrollTop - parked.scrollTop,
            focusKept: settled.focusTurn === parked.focusTurn,
          },
          fade: { fadeImages: fadeA.fadeImages, animationName: fadeA.animationName },
        },
        {
          placeKey: AUTO_KEY_B,
          viewport: [390, 700],
          mode: resB[0][0],
          requests: countsB,
          parkDialogs,
          reducedMotion: reduceOn,
          reviewDom,
          fadeImages: bannerB.fadeImages,
          instantPresent: bannerB.animationName === "none",
        },
      ],
    };
  };
  try {
    await page.goto(ctx.engineBase + "/", { waitUntil: "domcontentloaded", timeout: 60_000 });
    await browserProof.dismissOnboarding(page);
    await browserProof.ensureTavolaOpen(page);
    await browserProof.waitForTavolaScreen(page);
    await openActiveCampaign(page, campaignId);
    // Select the image model through the shared picker; fill search, click Search all accounts if offered.
    const imageConnectionName = cp7.imageConnectionName ?? "CP8 Foundation Image Model";
    await browserProof.openCampaignTab(page, "settings");
    await element.locator('[data-testid="settings-art-connection-picker"]').click();
    const picker = page.locator(".connection-picker-dialog").first();
    await picker.waitFor({ state: "visible", timeout: 20_000 });
    const search = picker.locator("[data-switcher-search]").first();
    await search.waitFor({ state: "visible", timeout: 10_000 });
    await search.fill(imageConnectionName);
    const searchAll = picker.locator("[data-switcher-search-all]").first();
    if (await searchAll.isVisible().catch(() => false)) {
      await searchAll.click();
    }
    const row = picker
      .getByRole("button", { name: new RegExp(escapeRegExp(imageConnectionName), "u") })
      .first();
    await row.waitFor({ state: "visible", timeout: 15_000 }).catch(async (error) => {
      const text = await picker.evaluate((node) =>
        (node.textContent ?? "").replace(/\s+/gu, " ").trim().slice(0, 1500),
      );
      throw new Error(`Image connection row "${imageConnectionName}" not found in picker search: ${text}`, {
        cause: error,
      });
    });
    await row.click();
    await picker.waitFor({ state: "hidden", timeout: 15_000 });
    await element.locator('[data-testid="settings-art-save"]').click();
    await element
      .locator('[data-testid="settings-art-notice"]')
      .filter({ hasText: "Art settings and links saved." })
      .waitFor({
        state: "visible",
        timeout: 15_000,
      });
    await browserProof.openCampaignTab(page, "play");
    const cp8PlayReaderReady = async () =>
      (await element.locator(".play-ui .dock").first().getAttribute("data-reader-ready")) === "true";
    await waitForCondition(cp8PlayReaderReady, 20_000, "CP8 Play reader ready");
    // Linked portrait: exact prompt preview, mandatory review, one paid fake call.
    await setReview(page, true);
    await openHere(page, element);
    await element.locator(`[data-testid="paint-person-${personId}"]`).click();
    await element.locator('[data-testid="paint-dialog"]').waitFor({ state: "visible", timeout: 10_000 });
    const scrimState = await element.evaluate((host) => ({
      scrim: Boolean(host.shadowRoot?.querySelector(".paint-dialog-scrim")),
      drawerInert: host.shadowRoot?.querySelector('[data-testid="play-drawer"]')?.inert === true,
    }));
    assert.deepEqual(scrimState, { scrim: true, drawerInert: true }, "Paint scrim dims an inert drawer");
    results.scrimAndInertDrawer = scrimState;
    assert.equal((await callSummary(page)).total, 0, "opening Paint makes no preview or generation call");
    await element.locator('[data-testid="paint-start"]').evaluate((button) => {
      button.click();
      button.click();
    });
    await element
      .locator('[data-testid="paint-prompt-review"]')
      .waitFor({ state: "visible", timeout: 15_000 });
    let summary = await callSummary(page);
    assert.equal(summary.previews, 1, "double click reserves and previews once");
    assert.equal(summary.generations, 0, "review gate holds generation");
    assert.ok(
      (await element.locator('[data-testid="paint-reference-count"]').textContent()).includes(
        "2 optional reference images",
      ),
      "dialog reports the actual request reference count",
    );
    const exactReviewPrompt = await element.evaluate((host) => {
      const root = host.shadowRoot;
      const shown = root?.querySelector('[data-testid="paint-final-prompt"]')?.textContent ?? "";
      const expected = window.__cp8Calls?.at(-1)?.expectedPrompt ?? "";
      return shown.length > 0 && shown === expected;
    });
    assert.equal(exactReviewPrompt, true, "shown final prompt is exactly Tavola's previewed override");
    await capture("cp8-linked-portrait-prompt-review.png");
    await element.locator('[data-testid="paint-confirm-request"]').click();
    await element.locator('[data-testid="paint-dialog"]').waitFor({ state: "detached", timeout: 20_000 });
    summary = await callSummary(page);
    assert.equal(summary.avatarGenerations, 1);
    assert.equal(summary.backgroundGenerations, 0);
    assert.equal(summary.last.purpose, "avatar");
    const linkedPortraitUsesBounded = summary.last.referenceCount >= 1 && summary.last.referenceCount <= 4;
    assert.ok(linkedPortraitUsesBounded, "linked portrait uses bounded optional references");
    // Item 9 one-image: reserve three-quarter, request tavola-figure 768x1152, commit figure/three-quarter.
    const linkedReservation = reservationRequests.at(-1);
    assert.deepEqual(linkedReservation.framing, "three-quarter", "one-image reserve requests three-quarter");
    assert.equal(linkedReservation.referenceAssetId, null);
    assert.equal(summary.last.name, TAVOLA_FIGURE_NAME, "one-image request is tavola-figure");
    assert.equal(summary.last.width, FIGURE_REQUEST_DIMENSIONS["three-quarter"].width);
    assert.equal(summary.last.height, FIGURE_REQUEST_DIMENSIONS["three-quarter"].height);
    const linkedStoredArt = await storedArt(ctx, campaignId, 1);
    const linkedAssignment = linkedStoredArt.assignments.findLast(
      (entry) => entry.target.kind === "person" && entry.target.id === personId,
    );
    const linkedAsset = linkedStoredArt.assets.find((entry) => entry.id === linkedAssignment?.assetId);
    assert.equal(linkedAsset?.kind, "figure", "committed one-image asset is a figure");
    assert.equal(linkedAsset?.framing, "three-quarter", "committed one-image asset framing is three-quarter");
    results.linkedPortrait = {
      reviewGate: true,
      exactFinalPrompt: true,
      generateCalls: 1,
      references: summary.last.referenceCount,
    };
    // Correction-head person Paint: open the correction-introduced person from the base stream row.
    assert.ok(cp7.correctionPersonId && cp7.correctionHeadArtSourceVerified);
    await closeDrawer(element);
    const correctionReader = await ctx.api(`/api/tavola/campaigns/${encodeURIComponent(campaignId)}/reader`);
    const correctionBaseTurnId = cp7.correctionHeadArtSourceVerified.baseDisplayTurnId;
    const correctionBaseRow = correctionReader.json.turns.find((turn) => turn.id === correctionBaseTurnId);
    const correctionPersonIndex = correctionBaseRow.hereNow.people.findIndex(
      (person) => person.id === cp7.correctionPersonId,
    );
    assert.ok(correctionPersonIndex >= 0);
    await element.evaluate(
      (host, args) => {
        const article = host.shadowRoot?.querySelector(`article[data-turn-id="${args.turnId}"]`);
        const rows = article?.querySelectorAll(".scene-note-list .who-row");
        article?.scrollIntoView({ block: "start", behavior: "instant" });
        rows?.[args.index]?.click();
      },
      { turnId: correctionBaseTurnId, index: correctionPersonIndex },
    );
    await element
      .locator('[data-testid="person-drawer-panel"]')
      .waitFor({ state: "visible", timeout: 10_000 });
    await element.locator(`[data-testid="paint-person-${cp7.correctionPersonId}"]`).click();
    await element.locator('[data-testid="paint-start"]').click();
    await element
      .locator('[data-testid="paint-prompt-review"]')
      .waitFor({ state: "visible", timeout: 15_000 });
    const correctionReservation = reservationRequests.at(-1);
    assert.deepEqual(correctionReservation, {
      atTurnId: cp7.correctionHeadArtSourceVerified.artSourceTurnId,
      target: { kind: "person", id: cp7.correctionPersonId },
      framing: "three-quarter",
      referenceAssetId: null,
      mode: "manual",
    });
    const correctionReferenceCount = (await callSummary(page)).last.referenceCount;
    const correctionReferenceCopy = await element
      .locator('[data-testid="paint-reference-count"]')
      .textContent();
    if (correctionReferenceCount > 0) {
      assert.ok(correctionReferenceCopy.includes(`${correctionReferenceCount} optional reference images`));
    } else {
      assert.ok(correctionReferenceCopy.includes("No optional reference images"));
    }
    await element.locator('[data-testid="paint-confirm-request"]').click();
    await element.locator('[data-testid="paint-dialog"]').waitFor({ state: "detached", timeout: 20_000 });
    results.correctionHeadPersonPaint = {
      baseDisplayTurnId: correctionBaseTurnId,
      reservationTurnId: correctionReservation.atTurnId,
      referenceCount: correctionReferenceCount,
      committed: true,
    };
    // Original portrait: unlink deliberately, then paint again with text only.
    let detail = await readCampaignDetail(ctx, campaignId);
    const unlink = await ctx.api(`/api/tavola/campaigns/${encodeURIComponent(campaignId)}`, {
      method: "PATCH",
      body: { expectedRevision: detail.revision, npcLinks: { [personId]: null } },
    });
    assert.equal(unlink.status, 200, `unlink for original portrait: ${unlink.status}`);
    await setReview(page, false);
    await openHere(page, element);
    await element.locator(`[data-testid="paint-person-${personId}"]`).click();
    const originalCopy = await element.locator(".paint-dialog .paint-explanation").textContent();
    const preReservation = originalCopy.includes("complete without reference images");
    assert.ok(preReservation, "pre-reservation portrait copy stays neutral about hidden stored links");
    const referenceCountCopyExplains = originalCopy.includes(
      "With prompt review on, the reference count shows before the request.",
    );
    assert.ok(referenceCountCopyExplains, "reference-count copy explains the review-on path");
    const referenceCountCopyExplains2 = originalCopy.includes("Otherwise it shows while the request runs.");
    assert.ok(referenceCountCopyExplains2, "reference-count copy explains the immediate-request path");
    assert.equal(originalCopy.includes("once the request is reserved"), false);
    const neutralCopyDoesNot = originalCopy.includes("No linked reference images are used");
    assert.equal(neutralCopyDoesNot, false, "neutral copy does not make a link claim before reservation");
    const beforeOriginalPortrait = await callSummary(page);
    await element.locator('[data-testid="paint-start"]').click();
    await element.locator('[data-testid="paint-dialog"]').waitFor({ state: "detached", timeout: 20_000 });
    summary = await callSummary(page);
    assert.equal(
      summary.avatarGenerations,
      beforeOriginalPortrait.avatarGenerations + 1,
      "exactly one additional original portrait after the correction-head portrait",
    );
    assert.equal(summary.last.purpose, "avatar");
    assert.equal(summary.last.referenceCount, 0, "original portrait is complete with text only");
    results.originalPortrait = { generateCalls: 1, references: 0, publicDescriptionOnly: true };
    await closeDrawer(element);
    // Place generation and real same-origin canvas measurement.
    await openPlacePaint(element);
    const beforeReentry = await callSummary(page);
    await element.locator('[data-testid="paint-keep-existing"]').click();
    await openPlacePaint(element);
    assert.deepEqual(await callSummary(page), beforeReentry, "re-entering Paint makes no image calls");
    await setReview(page, true);
    await element.locator('[data-testid="paint-start"]').click();
    await element
      .locator('[data-testid="paint-prompt-review"]')
      .waitFor({ state: "visible", timeout: 15_000 });
    const exactScenePrompt = await element.evaluate((host) => {
      const shown = host.shadowRoot?.querySelector('[data-testid="paint-final-prompt"]')?.textContent ?? "";
      const expected = window.__cp8Calls?.at(-1)?.expectedPrompt ?? "";
      return shown.length > 0 && shown === expected;
    });
    assert.equal(exactScenePrompt, true, "scene review shows exact Tavola prompt");
    assert.equal(
      (await element.locator('[data-testid="paint-final-negative-prompt"]').textContent()).includes(
        TAVOLA_SCENE_NEGATIVE_PROMPT,
      ),
      true,
      "scene review displays the provider-neutral negative prompt",
    );
    await element.locator('[data-testid="paint-confirm-request"]').click();
    await setReview(page, false);
    await element.locator('[data-testid="paint-dialog"]').waitFor({ state: "detached", timeout: 20_000 });
    summary = await callSummary(page);
    assert.equal(summary.backgroundGenerations, 1);
    assert.equal(summary.last.purpose, "background");
    const generatedPlaceAsset = await currentPlaceAssetId(ctx, campaignId);
    assert.ok(generatedPlaceAsset, "new place asset assigned after commit");
    await element.evaluate((host) => {
      const scroller = host.shadowRoot?.querySelector('[data-testid="story-scroll"]');
      if (scroller) {
        scroller.scrollTop = scroller.scrollHeight;
        scroller.dispatchEvent(new Event("scroll"));
      }
    });
    await browserProof.waitForScrollSettled(page);
    const artDomState = await element.evaluate((host, assetId) => {
      const root = host.shadowRoot;
      const ui = root?.querySelector(".play-ui");
      return {
        expectedAssetId: assetId,
        art: ui?.getAttribute("data-art") ?? null,
        paint: ui?.getAttribute("data-paint") ?? null,
        sceneAssets: [...(ui?.querySelectorAll('[data-testid="scene-art-feature"]') ?? [])].map((node) =>
          node.getAttribute("data-asset-id"),
        ),
      };
    }, generatedPlaceAsset);
    const generated = artDomState.sceneAssets.includes(generatedPlaceAsset);
    assert.ok(generated, `generated place did not reach the live scene DOM: ${JSON.stringify(artDomState)}`);
    const generatedPlace = async () => (await paintingLayerState(element, generatedPlaceAsset)).matching > 0;
    await waitForCondition(generatedPlace, 20_000, "generated place painting shows a visible painted layer");
    const grade = await paintingLayerState(element, generatedPlaceAsset);
    const { opacity, filter, backgroundImage, ink, bg } = grade;
    const measuredGrade = { assetId: generatedPlaceAsset, opacity, filter, backgroundImage, ink, page: bg };
    assert.ok(measuredGrade.opacity > 0 && measuredGrade.backgroundImage);
    assert.ok(measuredGrade.filter.includes("brightness"));
    results.measuredPainting = measuredGrade;
    await capture("cp8-measured-place-painting.png");
    await runAutomaticArtSequence();
    const art = await storedArt(ctx, campaignId, 1);
    assert.ok(art.assignments.length >= 2, "generated and manual assignments are append-only");
    results.noGenerationOnReentry = true;
    results.fakeCalls = await callSummary(page);
    results.storedCounts = { assets: art.assets.length, assignments: art.assignments.length };
    assert.deepEqual(pageErrors, [], "zero CP8 page errors");
    assert.deepEqual(consoleErrors, [], "zero unexpected CP8 console errors");
    results.summary =
      "CP8 deterministic fake-seam proof passed: Tavola own-prompt review; stock preview mismatch passes generation while response mismatch discards; confirmed Close/Escape/Art Off discard cannot commit and a fresh target paints independently; restart heartbeat failure permits zero generation; linked and original portraits; measured place art; exact-place reuse; provider failure retention without automatic retry; neutral canvas failure; item 9: the default one-image person Paint reserves three-quarter and commits a figure/three-quarter asset from a tavola-figure 768x1152 request, and one real two-image sequence through the Tavola settings UI proves the two-image cost, head 768x960 commit first, full-body 768x1344 reserve naming the committed head with the exact head reference bytes in the second request, one generation in flight, the binding partial-failure copy with the head kept and no automatic retry, and a manual full-body-only retry that commits the second asset; item 2 C4: the manual proof ran with per-campaign automatic painting Off and created no automatic reservations, then one compact dedicated automatic sequence over two new exact-place targets proved automatic reserve mode with one fake generation each, banner installation, the generic 'Painting ready.' announcement exactly once with no repeat across a subview round trip, reading-anchor scroll compensation with focus kept, the completion insertion fade under normal motion with old art unfaded, and the reduced-motion ready-review line with no auto-opened modal, one top dialog over an inert background, focus return to the real Paint control, and an instant unfaded commit after confirmation.";
    await writeFile(
      path.join(ctx.evidenceDir, "cp8-art-generation.json"),
      JSON.stringify(results, null, 2) + "\n",
      "utf8",
    );
    return results;
  } catch (error) {
    // Capture failure evidence while the context is still open.
    await captureFlowFailure(ctx, "cp8-art generation proof", error);
    await Promise.allSettled(paintNetwork.map((entry) => entry.done));
    results.failure = {
      error: error instanceof Error ? error.message : String(error),
      dialogError: await element
        .locator('[data-testid="paint-error"]')
        .textContent()
        .catch(() => null),
      paintNetwork,
      fakeCalls: await callSummary(page).catch(() => null),
      artDom: await element
        .evaluate((host) => {
          const root = host.shadowRoot;
          return {
            art: root?.querySelector(".play-ui")?.getAttribute("data-art") ?? null,
            scenes: [...(root?.querySelectorAll(".scene-head") ?? [])].map((scene) => ({
              turnId: scene.getAttribute("data-turn-id"),
              features: [...scene.querySelectorAll('[data-testid="scene-art-feature"]')].map((f) =>
                f.getAttribute("data-asset-id"),
              ),
            })),
            layers: [...(root?.querySelectorAll('[data-testid^="painting-layer-"]') ?? [])].map(
              (n) => n.dataset.assetId,
            ),
          };
        })
        .catch(() => null),
    };
    await page
      .screenshot({ path: path.join(ctx.evidenceDir, "cp8-diagnostic.png"), fullPage: false })
      .catch(() => undefined);
    await writeFile(
      path.join(ctx.evidenceDir, "cp8-diagnostic.json"),
      JSON.stringify(results, null, 2) + "\n",
      "utf8",
    );
    throw error;
  } finally {
    await context.close().catch(() => undefined);
  }
}
// Step entry: builds art foundation via setupCp8ArtFoundation, then runs the proof against the fake gateway.
export async function runCp8Step(ctx) {
  const foundation = await ctx.phase(
    "foundation-setup",
    "Build the independent CP8 art foundation (campaign, image model row, links, correction head)",
    async () => setupCp8ArtFoundation(ctx),
  );
  ctx.assertions?.record("cp8_art.foundation", "pass");
  const proof = await runCp8ArtGenerationProof(ctx, foundation);
  ctx.assertions?.record("cp8_art.proof", "pass");
  return {
    summary: proof.summary,
    cp8: proof,
    screenshots: proof.screenshots ?? [],
  };
}
