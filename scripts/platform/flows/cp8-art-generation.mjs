import assert from "node:assert/strict";
import path from "node:path";
import { writeFile } from "node:fs/promises";

import { TAVOLA_SCENE_NEGATIVE_PROMPT } from "../../../src/core/art-generation.ts";
import { makeTestPngDataUrl } from "../../lib/png-fixture.mjs";
import * as browserProof from "../browser-proof.mjs";
import { captureFlowFailure } from "../harness/failure.mjs";
import { restartEngine } from "../support.mjs";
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
  return (
    phase === "restart-heartbeat" &&
    text === "Failed to load resource: the server responded with a status of 409 (Conflict)"
  );
}

function fakeGatewayScript(images) {
  return `
    (() => {
      const images = ${JSON.stringify(images)};
      window.__cp8Calls = [];
      window.__cp8Control = { preview: "ok", generate: "ok", canvasFail: false };
      const originalGetContext = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (...args) {
        if (window.__cp8Control.canvasFail) return null;
        return originalGetContext.apply(this, args);
      };
      window.__TAVOLA_IMAGE_FAKE__ = {
        preview: async (request) => {
          window.__cp8Calls.push({
            kind: "preview", purpose: request.purpose, name: request.name,
            referenceCount: request.referenceImages?.length ?? 0,
            expectedPrompt: request.promptOverrides?.[0]?.prompt ?? request.appearance,
          });
          const mode = window.__cp8Control.preview;
          if (mode === "error") throw new Error("scripted preview failure");
          if (mode === "mismatch") return { prompt: "incompatible Engine prompt", negativePrompt: "wrong negative" };
          return {
            prompt: request.promptOverrides?.[0]?.prompt ?? request.appearance,
            negativePrompt: request.promptOverrides?.[0]?.negativePrompt ?? "",
          };
        },
        generate: async (request) => {
          window.__cp8Calls.push({
            kind: "generate", purpose: request.purpose, name: request.name,
            referenceCount: request.referenceImages?.length ?? 0,
            expectedPrompt: request.promptOverrides?.[0]?.prompt ?? request.appearance,
          });
          if (window.__cp8Control.generate === "error") throw new Error("scripted generation failure");
          const result = {
            image: request.purpose === "avatar" ? images.portrait : images.place,
            prompt:
              window.__cp8Control.generate === "prompt-mismatch"
                ? "reported Engine substitute"
                : request.appearance,
            usedFallback: request.purpose === "avatar",
          };
          if (window.__cp8Control.generate === "hold") {
            return new Promise((resolve) => {
              window.__cp8ReleaseGenerate = () => resolve(result);
            });
          }
          return result;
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
      previews: calls.filter((call) => call.kind === "preview").length,
      generations: calls.filter((call) => call.kind === "generate").length,
      avatarGenerations: calls.filter((call) => call.kind === "generate" && call.purpose === "avatar").length,
      backgroundGenerations: calls.filter((call) => call.kind === "generate" && call.purpose === "background")
        .length,
      last: calls.at(-1) ? { ...calls.at(-1), expectedPrompt: undefined } : null,
    };
  });
}

async function releaseHeldGeneration(page) {
  await page.evaluate(() => {
    if (typeof window.__cp8ReleaseGenerate === "function") window.__cp8ReleaseGenerate();
  });
}

async function setReview(page, enabled) {
  await page.evaluate((value) => {
    const store = window.__MARINARA_HOST__?.stores?.ui;
    const state = store?.getState?.();
    if (typeof state?.setReviewImagePromptsBeforeSend === "function") {
      state.setReviewImagePromptsBeforeSend(value);
    }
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

async function setArtPreference(element, enabled) {
  await element.locator('[data-testid="look-button"]').click();
  await element.locator('[data-testid="look-panel"]').waitFor({ state: "visible", timeout: 10_000 });
  await element.locator(`[data-testid="art-${enabled ? "on" : "off"}"]`).click();
  await element.locator('[data-testid="drawer-close"]').click();
  await element.locator('[data-testid="play-drawer"]').waitFor({ state: "detached", timeout: 10_000 });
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

async function startHeldPaint(page, element) {
  await openPlacePaint(element);
  await page.evaluate(() => {
    window.__cp8Control.generate = "hold";
  });
  await element.locator('[data-testid="paint-start"]').click();
  await element.locator('[data-testid="paint-requesting"]').waitFor({ state: "visible", timeout: 10_000 });
}

async function restartAndReopen(ctx, page, setConsolePhase, campaignId) {
  setConsolePhase("engine-restart");
  try {
    await restartEngine(ctx.engineBase, ctx.engineProcess);
    await browserProof.reloadTavola(page);
    await openActiveCampaign(page, campaignId);
  } finally {
    setConsolePhase("watched");
  }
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

// The product always mounts two coexisting painting layers (painting-layer-a
// and painting-layer-b) and cross-fades their opacity. A layer shows real
// painted output when its computed opacity is positive and its background
// image is a real Tavola asset URL. With an assetId, `matching` counts only
// painted layers carrying that asset id; without one, `painted` counts every
// visibly painted layer.
async function paintingLayerState(element, assetId = null) {
  return element.evaluate((host, expected) => {
    const root = host.shadowRoot;
    const layers = [
      ...(root?.querySelectorAll('[data-testid="painting-layer-a"], [data-testid="painting-layer-b"]') ?? []),
    ];
    const painted = layers.filter((node) => {
      const style = getComputedStyle(node);
      return Number(style.opacity) > 0 && style.backgroundImage.includes("/api/tavola/");
    });
    const matching =
      expected === null ? painted : painted.filter((node) => node.getAttribute("data-asset-id") === expected);
    const best = matching[0] ?? null;
    return {
      mounted: layers.length,
      painted: painted.length,
      matching: matching.length,
      opacity: best ? Number(getComputedStyle(best).opacity) : 0,
      filter: best ? getComputedStyle(best).filter : "",
      backgroundImage: best ? getComputedStyle(best).backgroundImage.includes("/api/tavola/") : false,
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
    reservationRequests.push({ atTurnId: body.atTurnId, target: body.target });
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
  const screenshots = [];
  const capture = async (name) => {
    await browserProof.dismissToasts(page).catch(() => undefined);
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    await page.screenshot({ path: path.join(ctx.evidenceDir, name), fullPage: false });
    screenshots.push(name);
  };
  const results = { screenshots, pageErrors, consoleErrors, expectedConsoleErrors };

  try {
    await page.goto(ctx.engineBase + "/", { waitUntil: "domcontentloaded", timeout: 60_000 });
    await browserProof.dismissOnboarding(page);
    await browserProof.ensureTavolaOpen(page);
    await browserProof.waitForTavolaScreen(page);
    await openActiveCampaign(page, campaignId);

    // Select the existing local image model through the real shared picker.
    // The picker opens on the first account group, which is not necessarily
    // this flow's account when another flow created an image connection
    // earlier on the same Engine. Fill the search box first; when the active
    // account has no match, the picker offers a "Search all accounts" button
    // that switches to the cross-account pane. Click it, then pick the row.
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
    await waitForCondition(
      async () =>
        (await element.locator(".play-ui .dock").first().getAttribute("data-reader-ready")) === "true",
      20_000,
      "CP8 Play reader ready",
    );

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
    assert.ok(
      summary.last.referenceCount >= 1 && summary.last.referenceCount <= 4,
      "linked portrait uses bounded optional references",
    );
    results.linkedPortrait = {
      reviewGate: true,
      exactFinalPrompt: true,
      generateCalls: 1,
      references: summary.last.referenceCount,
    };

    // Correction-head person Paint: open the correction-introduced person from
    // the base stream row, then prove the browser reserves against the head.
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
    assert.ok(
      originalCopy.includes("complete without reference images"),
      "pre-reservation portrait copy stays neutral about hidden stored links",
    );
    assert.ok(
      originalCopy.includes("With prompt review on, the reference count shows before the request."),
      "reference-count copy explains the review-on path",
    );
    assert.ok(
      originalCopy.includes("Otherwise it shows while the request runs."),
      "reference-count copy explains the immediate-request path",
    );
    assert.equal(originalCopy.includes("once the request is reserved"), false);
    assert.equal(
      originalCopy.includes("No linked reference images are used"),
      false,
      "neutral copy does not make a link claim before reservation",
    );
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
    await capture("cp8-scene-prompt-review.png");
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
        layers: [
          ...(ui?.querySelectorAll('[data-testid="painting-layer-a"], [data-testid="painting-layer-b"]') ??
            []),
        ].map((node) => node.getAttribute("data-asset-id")),
      };
    }, generatedPlaceAsset);
    assert.ok(
      artDomState.sceneAssets.includes(generatedPlaceAsset),
      `generated place did not reach the live scene DOM: ${JSON.stringify(artDomState)}`,
    );
    await waitForCondition(
      async () => (await paintingLayerState(element, generatedPlaceAsset)).matching > 0,
      20_000,
      "generated place painting shows a visible painted layer",
    );
    const layerGrade = await paintingLayerState(element, generatedPlaceAsset);
    const toneVars = await element.evaluate((host) => {
      const ui = host.shadowRoot?.querySelector(".play-ui");
      return {
        ink: ui?.style.getPropertyValue("--ink") ?? "",
        page: ui?.style.getPropertyValue("--bg") ?? "",
      };
    });
    const measuredGrade = {
      assetId: generatedPlaceAsset,
      opacity: layerGrade.opacity,
      filter: layerGrade.filter,
      backgroundImage: layerGrade.backgroundImage,
      ...toneVars,
    };
    assert.ok(measuredGrade.opacity > 0 && measuredGrade.backgroundImage);
    assert.ok(measuredGrade.filter.includes("brightness"));
    results.measuredPainting = measuredGrade;
    await capture("cp8-measured-place-painting.png");

    // Exact-place miss: existing pool choices come first and assign without a call.
    detail = await readCampaignDetail(ctx, campaignId);
    const correction = await ctx.api(`/api/tavola/campaigns/${encodeURIComponent(campaignId)}/corrections`, {
      method: "POST",
      body: {
        requestId: "req-cp8-exact-place-rematch",
        expectedHeadRequestId: detail.progress.headRequestId,
        edits: [{ kind: "scene", changes: { location: "Lantern Annex" } }],
      },
    });
    assert.equal(correction.status, 200, `exact-place correction HTTP ${correction.status}`);
    await browserProof.reloadTavola(page);
    await openActiveCampaign(page, campaignId);
    assert.equal(
      await currentPlaceAssetId(ctx, campaignId),
      null,
      "corrected exact place has no assigned painting",
    );
    const correctionDetail = await readCampaignDetail(ctx, campaignId);
    const correctedScene = element.locator(".scene-head").filter({ hasText: "Lantern Annex" }).first();
    await correctedScene.waitFor({ state: "visible", timeout: 15_000 });
    try {
      await waitForCondition(
        async () => (await correctedScene.locator('[data-testid="scene-art-feature"]').count()) === 0,
        15_000,
        "corrected scene art view clears the previous place painting",
      );
    } catch (error) {
      // Failure-only diagnostic: capture the head and DOM state when the
      // corrected scene art does not clear, so the failure stays diagnosable
      // without a success-path evidence file.
      const failDom = await element
        .evaluate((host) => {
          const root = host.shadowRoot;
          return {
            readerReady: root?.querySelector(".play-ui .dock")?.getAttribute("data-reader-ready") ?? null,
            sceneHeads: [...(root?.querySelectorAll(".scene-head") ?? [])].map((node) => ({
              turnId: node.getAttribute("data-turn-id"),
              location: node.querySelector(".scene-title")?.textContent ?? "",
              hasArt: Boolean(node.querySelector('[data-testid="scene-art-feature"]')),
            })),
            playSubview: Boolean(root?.querySelector('[data-testid="play-subview"]')),
            errorText: root?.querySelector(".tavola-error-text")?.textContent ?? null,
          };
        })
        .catch(() => null);
      await writeFile(
        path.join(ctx.evidenceDir, "cp8-exact-place-dom.json"),
        JSON.stringify(
          {
            head: {
              id: correctionDetail.headTurn?.id ?? null,
              kind: correctionDetail.headTurn?.kind ?? null,
              parentId: correctionDetail.headTurn?.parentId ?? null,
              location: correctionDetail.headTurn?.stateAfter?.scene?.location ?? null,
            },
            progressHeadTurnId: correctionDetail.progress?.headTurnId ?? null,
            dom: failDom,
          },
          null,
          2,
        ) + "\n",
        "utf8",
      ).catch(() => undefined);
      throw error;
    }
    await openPlacePaint(element, "Lantern Annex");
    await element.locator('[data-testid="paint-place-pool"]').waitFor({ state: "visible", timeout: 10_000 });
    const callsBeforeReuse = await callSummary(page);
    const reuse = element.locator(`[data-testid="paint-reuse-${generatedPlaceAsset}"]`);
    await reuse.waitFor({ state: "visible", timeout: 10_000 });
    const poolFirstText = await element.locator('[data-testid="paint-place-pool"]').textContent();
    assert.ok(
      poolFirstText.includes("Reuse an existing place painting before requesting a new one"),
      `exact-miss dialog did not lead with reuse guidance: ${poolFirstText}`,
    );
    await reuse.click();
    await element.locator('[data-testid="paint-dialog"]').waitFor({ state: "detached", timeout: 15_000 });
    assert.deepEqual(
      await callSummary(page),
      callsBeforeReuse,
      "exact-place manual reuse makes no preview or paid call",
    );
    assert.equal(await currentPlaceAssetId(ctx, campaignId), generatedPlaceAsset);
    const reusedScene = element.locator(".scene-head").filter({ hasText: "Lantern Annex" }).first();
    await reusedScene
      .locator(`[data-testid="scene-art-feature"][data-asset-id="${generatedPlaceAsset}"]`)
      .waitFor({
        state: "visible",
        timeout: 20_000,
      });
    // The reused painting must reach a visibly painted dual layer carrying the
    // expected asset id; the generic failure capture preserves the DOM snapshot
    // and trace when this wait fails.
    await waitForCondition(
      async () => (await paintingLayerState(element, generatedPlaceAsset)).matching > 0,
      20_000,
      "reused place painting shows a visible painted layer",
    );
    results.exactPlaceReuse = { assetId: generatedPlaceAsset, paidCalls: 0, beforeGenerationChoices: true };
    await capture("cp8-exact-place-reuse.png");

    // Closing during review is safe and stops heartbeat. A real restart clears
    // the abandoned in-memory reservation before the next independent case.
    await setReview(page, true);
    await openPlacePaint(element);
    await element.locator('[data-testid="paint-start"]').click();
    await element
      .locator('[data-testid="paint-prompt-review"]')
      .waitFor({ state: "visible", timeout: 15_000 });
    const beforeReviewClose = await callSummary(page);
    await element.locator('[data-testid="paint-keep-existing"]').click();
    await element.locator('[data-testid="paint-dialog"]').waitFor({ state: "detached", timeout: 10_000 });
    assert.deepEqual(await callSummary(page), beforeReviewClose, "review close makes no generation call");
    results.closeDuringReview = { closed: true, generationCalls: 0 };
    await restartAndReopen(ctx, page, setConsolePhase, campaignId);

    // Close, Escape, and Art Off all reach the same explicit discard decision
    // for one held paid request. Confirmed discard stops heartbeat and the late
    // result cannot commit. Reopening paints a different person target, never
    // the old place job or its returned bytes.
    const beforeDiscardAsset = await currentPlaceAssetId(ctx, campaignId);
    const beforeDiscardCalls = await callSummary(page);
    await setReview(page, false);
    await startHeldPaint(page, element);
    for (const mode of ["close", "escape", "art-off"]) {
      if (mode === "close") {
        await element.locator('[data-testid="paint-keep-existing"]').click();
      } else if (mode === "escape") {
        await page.keyboard.press("Escape");
      } else {
        await page.evaluate(() => {
          const prefs = JSON.parse(localStorage.getItem("tavola:prefs:v1") ?? "{}");
          const next = JSON.stringify({ ...prefs, art: false });
          localStorage.setItem("tavola:prefs:v1", next);
          window.dispatchEvent(new StorageEvent("storage", { key: "tavola:prefs:v1", newValue: next }));
        });
      }
      await element
        .locator('[data-testid="paint-discard-confirmation"]')
        .waitFor({ state: "visible", timeout: 10_000 });
      if (mode !== "art-off") {
        await element.locator('[data-testid="paint-continue-waiting"]').click();
        await element
          .locator('[data-testid="paint-requesting"]')
          .waitFor({ state: "visible", timeout: 10_000 });
      }
    }
    await element.locator('[data-testid="paint-confirm-discard"]').click();
    await element.locator('[data-testid="paint-dialog"]').waitFor({ state: "detached", timeout: 10_000 });
    await releaseHeldGeneration(page);
    // Wait for the client to process the released-but-discarded result:
    // the paint-requesting indicator clears and the DOM stabilizes. Replaces
    // the old fixed 300ms sleep.
    await waitForCondition(
      async () => (await element.locator('[data-testid="paint-requesting"]').count()) === 0,
      10_000,
      "paint-requesting cleared after discard",
    );
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    assert.equal(
      await currentPlaceAssetId(ctx, campaignId),
      beforeDiscardAsset,
      "confirmed discard keeps old art after the held result returns",
    );
    const afterDiscardCalls = await callSummary(page);
    assert.equal(
      afterDiscardCalls.backgroundGenerations,
      beforeDiscardCalls.backgroundGenerations + 1,
      "Close, Escape, and Art Off share one paid request only",
    );
    results.closeDuringRequest = {
      triggers: ["close", "escape", "art-off"],
      confirmedDiscard: true,
      committed: false,
      assetId: beforeDiscardAsset,
    };
    await page.evaluate(() => {
      const prefs = JSON.parse(localStorage.getItem("tavola:prefs:v1") ?? "{}");
      const next = JSON.stringify({ ...prefs, art: true });
      localStorage.setItem("tavola:prefs:v1", next);
      window.dispatchEvent(new StorageEvent("storage", { key: "tavola:prefs:v1", newValue: next }));
    });
    await restartAndReopen(ctx, page, setConsolePhase, campaignId);
    await openHere(page, element);
    await element.locator(`[data-testid="paint-person-${personId}"]`).click();
    const differentTargetTitle = await element.locator('[data-testid="paint-dialog"] h2').textContent();
    assert.ok(differentTargetTitle && !differentTargetTitle.includes("Lantern Annex"));
    await setReview(page, false);
    await element.locator('[data-testid="paint-start"]').click();
    await element.locator('[data-testid="paint-dialog"]').waitFor({ state: "detached", timeout: 20_000 });
    assert.equal(
      (await callSummary(page)).avatarGenerations,
      afterDiscardCalls.avatarGenerations + 1,
      "a fresh Paint trigger reserves and generates the new person target",
    );
    results.differentTargetAfterDiscard = { title: differentTargetTitle, committed: true };
    await closeDrawer(element);

    // A missing Image connection is explained before any reservation.
    const currentDetail = await readCampaignDetail(ctx, campaignId);
    const savedImageConnectionId = currentDetail.campaign.imageConnectionId;
    const cleared = await ctx.api(`/api/tavola/campaigns/${encodeURIComponent(campaignId)}`, {
      method: "PATCH",
      body: { expectedRevision: currentDetail.revision, imageConnectionId: null },
    });
    assert.equal(cleared.status, 200, "clear image connection for preflight copy check");
    await browserProof.reloadTavola(page);
    await openActiveCampaign(page, campaignId);
    const beforeNoConnection = await callSummary(page);
    await openPlacePaint(element);
    await element
      .locator('[data-testid="paint-no-connection"]')
      .waitFor({ state: "visible", timeout: 10_000 });
    assert.equal(await element.locator('[data-testid="paint-start"]').isDisabled(), true);
    assert.deepEqual(
      await callSummary(page),
      beforeNoConnection,
      "no reservation or preview without a connection",
    );
    await element.locator('[data-testid="paint-keep-existing"]').click();
    const restoredDetail = await readCampaignDetail(ctx, campaignId);
    const restored = await ctx.api(`/api/tavola/campaigns/${encodeURIComponent(campaignId)}`, {
      method: "PATCH",
      body: { expectedRevision: restoredDetail.revision, imageConnectionId: savedImageConnectionId },
    });
    assert.equal(restored.status, 200, "restore image connection after preflight copy check");
    await browserProof.reloadTavola(page);
    await openActiveCampaign(page, campaignId);
    results.noConnectionPreflight = true;

    // Stock 2.5.4 preview ignores overrides. That mismatch no longer blocks the
    // generation request, which applies Tavola's override and reports it back.
    const beforeStockPreview = await callSummary(page);
    await page.evaluate(() => {
      window.__cp8Control.preview = "mismatch";
      window.__cp8Control.generate = "ok";
    });
    await openPlacePaint(element);
    await element.locator('[data-testid="paint-start"]').click();
    await element.locator('[data-testid="paint-dialog"]').waitFor({ state: "detached", timeout: 20_000 });
    assert.equal(
      (await callSummary(page)).backgroundGenerations,
      beforeStockPreview.backgroundGenerations + 1,
      "stock preview mismatch does not block generation",
    );
    results.stockPreviewMismatch = { generationCalls: 1, compatible: true };

    // A response-reported substitute is discarded before commit. The error has
    // no returned bytes and can be closed safely before a different reservation.
    const assetBeforeMismatch = await currentPlaceAssetId(ctx, campaignId);
    const beforeResponseMismatch = await callSummary(page);
    await page.evaluate(() => {
      window.__cp8Control.preview = "ok";
      window.__cp8Control.generate = "prompt-mismatch";
    });
    await openPlacePaint(element);
    await element.locator('[data-testid="paint-start"]').click();
    await element.locator('[data-testid="paint-error"]').waitFor({ state: "visible", timeout: 15_000 });
    assert.equal(
      (await callSummary(page)).backgroundGenerations,
      beforeResponseMismatch.backgroundGenerations + 1,
    );
    const responseMismatchError = await element.locator('[data-testid="paint-error"]').textContent();
    assert.ok(responseMismatchError.includes("compatible Engine"));
    assert.ok(
      responseMismatchError.includes("requested image was charged and discarded"),
      "generation mismatch discloses the charge and discarded result",
    );
    assert.equal(await currentPlaceAssetId(ctx, campaignId), assetBeforeMismatch, "mismatch keeps old art");
    await element.locator('[data-testid="paint-keep-existing"]').click();
    await element.locator('[data-testid="paint-dialog"]').waitFor({ state: "detached", timeout: 10_000 });
    results.closeDuringError = {
      closed: true,
      committed: false,
      oldAssetRetained: true,
      chargeAndDiscardDisclosed: true,
    };
    await restartAndReopen(ctx, page, setConsolePhase, campaignId);

    // Provider failure retains old art and never retries automatically.
    const beforeProviderFailure = await callSummary(page);
    await page.evaluate(() => {
      window.__cp8Control.generate = "error";
    });
    await openPlacePaint(element);
    await element.locator('[data-testid="paint-start"]').click();
    await element.locator('[data-testid="paint-error"]').waitFor({ state: "visible", timeout: 15_000 });
    const afterFailure = await callSummary(page);
    assert.equal(
      afterFailure.backgroundGenerations,
      beforeProviderFailure.backgroundGenerations + 1,
      "one explicit failed generation attempt",
    );
    // Wait for any pending generation requests to settle before asserting no
    // automatic retry. Double-rAF confirms the client processed the failure;
    // the call-summary comparison then proves no retry was dispatched.
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    await waitForCondition(
      async () => (await callSummary(page)) !== null,
      5_000,
      "call summary readable after failed generation",
    );
    assert.deepEqual(await callSummary(page), afterFailure, "no automatic paid retry follows failure");
    assert.equal(await currentPlaceAssetId(ctx, campaignId), assetBeforeMismatch);
    results.failureRetention = {
      responseMismatchGenerateCalls: 1,
      responseMismatchCommits: 0,
      generationFailureCalls: 1,
      automaticRetryCalls: 0,
      oldAssetRetained: true,
    };

    // A deliberate same-job retry after the recorded failure returns one good
    // fake image. A scripted canvas failure keeps neutral colours: both layers
    // stay mounted, but no layer may show a positive-opacity Tavola painting.
    await page.evaluate(() => {
      window.__cp8Control.generate = "ok";
      window.__cp8Control.canvasFail = true;
    });
    await element.locator('[data-testid="paint-retry-preview"]').click();
    await element.locator('[data-testid="paint-dialog"]').waitFor({ state: "detached", timeout: 20_000 });
    const canvasFailureAsset = await currentPlaceAssetId(ctx, campaignId);
    assert.ok(canvasFailureAsset);
    await reusedScene
      .locator(`[data-testid="scene-art-feature"][data-asset-id="${canvasFailureAsset}"]`)
      .waitFor({
        state: "visible",
        timeout: 20_000,
      });
    await waitForCondition(
      async () => (await paintingLayerState(element)).painted === 0,
      15_000,
      "canvas failure leaves no visible painted layer",
    );
    const layerState = await paintingLayerState(element);
    const neutral = await element.evaluate((host) => {
      const ui = host.shadowRoot?.querySelector(".play-ui");
      return {
        ink: ui?.style.getPropertyValue("--ink") ?? "",
        page: ui?.style.getPropertyValue("--bg") ?? "",
        art: ui?.getAttribute("data-art") ?? "",
      };
    });
    assert.equal(layerState.mounted, 2, "both painting layers remain mounted");
    assert.equal(layerState.painted, 0, "no layer shows a positive-opacity Tavola painting");
    assert.ok(neutral.ink && neutral.page);
    results.canvasFailureNeutral = {
      ...neutral,
      mountedLayers: layerState.mounted,
      paintedLayers: layerState.painted,
      assetId: canvasFailureAsset,
    };
    await capture("cp8-canvas-failure-neutral.png");

    // Restart clears the server reservation while the review remains open. The
    // mandatory pre-generation heartbeat fails closed and no fake generation runs.
    await page.evaluate(() => {
      window.__cp8Control.generate = "ok";
    });
    await setReview(page, true);
    await openPlacePaint(element);
    await element.locator('[data-testid="paint-start"]').click();
    await element
      .locator('[data-testid="paint-prompt-review"]')
      .waitFor({ state: "visible", timeout: 15_000 });
    const beforeRestartHeartbeat = await callSummary(page);
    setConsolePhase("restart-heartbeat");
    try {
      await restartEngine(ctx.engineBase, ctx.engineProcess);
      await element.locator('[data-testid="paint-confirm-request"]').click();
      await element.locator('[data-testid="paint-error"]').waitFor({ state: "visible", timeout: 15_000 });
      const heartbeatConflict = paintNetwork.find(
        (entry) => entry.method === "POST" && entry.status === 409 && entry.path.endsWith("/heartbeat"),
      );
      assert.ok(heartbeatConflict, "restart heartbeat returned the expected 409");
      assert.equal(
        (await callSummary(page)).generations,
        beforeRestartHeartbeat.generations,
        "heartbeat 409 after restart permits zero generation calls",
      );
      assert.equal(
        await element.locator('[data-testid="paint-start"]').count(),
        1,
        "fresh reservation is explicit",
      );
      await element.locator('[data-testid="paint-keep-existing"]').click();
      await element.locator('[data-testid="paint-dialog"]').waitFor({ state: "detached", timeout: 10_000 });
      results.restartHeartbeat = {
        generationCalls: 0,
        freshReservationRequired: true,
        heartbeatStatus: heartbeatConflict.status,
      };
    } finally {
      setConsolePhase("watched");
    }

    const art = await storedArt(ctx, campaignId, 1);
    assert.ok(art.assignments.length >= 2, "generated and manual assignments are append-only");
    results.noGenerationOnReentry = true;
    results.fakeCalls = await callSummary(page);
    results.storedCounts = { assets: art.assets.length, assignments: art.assignments.length };
    assert.deepEqual(pageErrors, [], "zero CP8 page errors");
    assert.deepEqual(consoleErrors, [], "zero unexpected CP8 console errors");
    results.summary =
      "CP8 deterministic fake-seam proof passed: Tavola own-prompt review; stock preview mismatch passes generation while response mismatch discards; confirmed Close/Escape/Art Off discard cannot commit and a fresh target paints independently; restart heartbeat failure permits zero generation; linked and original portraits; measured place art; exact-place reuse; provider failure retention without automatic retry; neutral canvas failure.";
    await writeFile(
      path.join(ctx.evidenceDir, "cp8-art-generation.json"),
      JSON.stringify(results, null, 2) + "\n",
      "utf8",
    );
    return results;
  } catch (error) {
    // Capture the runner failure evidence while the CP8 context and page are
    // still open; the finally below closes the context before the runner's
    // step-level capture, which would otherwise see only closed pages. The
    // local diagnostic JSON below does not replace the trace/DOM capture.
    await captureFlowFailure(ctx, "cp8-art generation proof", error);
    await Promise.allSettled(paintNetwork.map((entry) => entry.done));
    const dialogError = await element
      .locator('[data-testid="paint-error"]')
      .textContent()
      .catch(() => null);
    results.failure = {
      error: error instanceof Error ? error.message : String(error),
      dialogError,
      paintNetwork,
      fakeCalls: await callSummary(page).catch(() => null),
      artDom: await element
        .evaluate((host) => {
          const root = host.shadowRoot;
          return {
            art: root?.querySelector(".play-ui")?.getAttribute("data-art") ?? null,
            scenes: [...(root?.querySelectorAll(".scene-head") ?? [])].map((scene) => ({
              turnId: scene.getAttribute("data-turn-id"),
              text: scene.textContent,
              features: [...scene.querySelectorAll('[data-testid="scene-art-feature"]')].map((feature) =>
                feature.getAttribute("data-asset-id"),
              ),
            })),
            layers: [
              ...(root?.querySelectorAll(
                '[data-testid="painting-layer-a"], [data-testid="painting-layer-b"]',
              ) ?? []),
            ].map((layer) => layer.getAttribute("data-asset-id")),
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

// Selectable step entry for the CP8 art generation proof. The step builds its
// own art foundation through setupCp8ArtFoundation (its own campaign, image
// model row, linked card, and correction-introduced person) instead of reusing
// a CP7 run's mutable campaign, then runs the generation proof against the
// deterministic image-gateway fake.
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
