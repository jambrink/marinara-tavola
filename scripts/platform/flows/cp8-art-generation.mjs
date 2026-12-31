import assert from "node:assert/strict";
import path from "node:path";
import { writeFile } from "node:fs/promises";
import { ART_REQUEST_COST_COPY_TWO, artAssetRouteUrl } from "../../../src/core/art.ts";
import {
  FIGURE_REQUEST_DIMENSIONS,
  TAVOLA_FIGURE_NAME,
  TAVOLA_PORTRAIT_NAME,
  TAVOLA_SCENE_NEGATIVE_PROMPT,
} from "../../../src/core/art-generation.ts";
import { HEAD_SAVED_FULL_BODY_FAILED_COPY } from "../../../src/client/art/person-paint-run.ts";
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
  restoreTavolaSettings,
  snapshotTavolaSettings,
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
// The fake gateway's generate calls with the request shape the item 9 proofs assert.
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
async function startHeldPaint(page, element) {
  await openPlacePaint(element);
  await page.evaluate(() => (window.__cp8Control.generate = "hold"));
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
// Painted output: positive opacity plus a real Tavola asset background on the always-mounted dual layers.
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
  try {
    await page.goto(ctx.engineBase + "/", { waitUntil: "domcontentloaded", timeout: 60_000 });
    await browserProof.dismissOnboarding(page);
    await browserProof.ensureTavolaOpen(page);
    await browserProof.waitForTavolaScreen(page);
    await openActiveCampaign(page, campaignId);
    // Select the existing local image model through the real shared picker. The picker opens on the first
    // account group, not necessarily this flow's; fill the search box, then click Search all accounts if offered.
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
    // Item 9 one-image: reserve requests three-quarter, gateway request is tavola-figure 768x1152,
    // committed asset is figure/three-quarter — not merely purpose or prompt equality.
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
    assert.ok(
      artDomState.sceneAssets.includes(generatedPlaceAsset),
      `generated place did not reach the live scene DOM: ${JSON.stringify(artDomState)}`,
    );
    await waitForCondition(
      async () => (await paintingLayerState(element, generatedPlaceAsset)).matching > 0,
      20_000,
      "generated place painting shows a visible painted layer",
    );
    const grade = await paintingLayerState(element, generatedPlaceAsset);
    const { opacity, filter, backgroundImage, ink, bg } = grade;
    const measuredGrade = { assetId: generatedPlaceAsset, opacity, filter, backgroundImage, ink, page: bg };
    assert.ok(measuredGrade.opacity > 0 && measuredGrade.backgroundImage);
    assert.ok(measuredGrade.filter.includes("brightness"));
    results.measuredPainting = measuredGrade;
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
      // Failure-only diagnostic: the head and scene DOM state ride along on the error.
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
            errorText: root?.querySelector(".tavola-error-text")?.textContent ?? null,
          };
        })
        .catch(() => null);
      throw new Error(
        `corrected scene art did not clear: head=${JSON.stringify({
          id: correctionDetail.headTurn?.id ?? null,
          location: correctionDetail.headTurn?.stateAfter?.scene?.location ?? null,
          progressHeadTurnId: correctionDetail.progress?.headTurnId ?? null,
        })} dom=${JSON.stringify(failDom)}`,
        { cause: error },
      );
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
    // The reused painting must show a visibly painted layer with the expected asset id.
    await waitForCondition(
      async () => (await paintingLayerState(element, generatedPlaceAsset)).matching > 0,
      20_000,
      "reused place painting shows a visible painted layer",
    );
    results.exactPlaceReuse = { assetId: generatedPlaceAsset, paidCalls: 0, beforeGenerationChoices: true };
    // Closing during review is safe and stops heartbeat. A real restart clears the abandoned reservation.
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
    // Close, Escape, and Art Off reach the same explicit discard decision for one held paid request.
    // Confirmed discard stops heartbeat; the late result cannot commit. Reopening paints a different target.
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
    await page.evaluate(() => {
      if (typeof window.__cp8ReleaseGenerate === "function") window.__cp8ReleaseGenerate();
    });
    // Wait for the client to process the released-but-discarded result (replaces the old fixed 300ms sleep).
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
    // Stock 2.5.4 preview ignores overrides; the mismatch no longer blocks generation.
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
    // A response-reported substitute is discarded before commit; the error has no returned bytes.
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
    await page.evaluate(() => (window.__cp8Control.generate = "error"));
    await openPlacePaint(element);
    await element.locator('[data-testid="paint-start"]').click();
    await element.locator('[data-testid="paint-error"]').waitFor({ state: "visible", timeout: 15_000 });
    const afterFailure = await callSummary(page);
    assert.equal(
      afterFailure.backgroundGenerations,
      beforeProviderFailure.backgroundGenerations + 1,
      "one explicit failed generation attempt",
    );
    // Double-rAF confirms the client processed the failure; the call-summary comparison proves no retry.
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
    // Same-job retry returns one good fake image. Scripted canvas failure keeps neutral colours.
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
      async () => (await paintingLayerState(element)).matching === 0,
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
    assert.deepEqual([layerState.mounted, layerState.matching], [2, 0], "both layers mounted, none painted");
    assert.ok(neutral.ink && neutral.page);
    results.canvasFailureNeutral = { ...neutral, ...layerState, assetId: canvasFailureAsset };
    // Restart clears the server reservation; the mandatory pre-generation heartbeat fails closed.
    await page.evaluate(() => (window.__cp8Control.generate = "ok"));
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

    // Item 9 two-image: one real person sequence through the Tavola settings UI (Two images) and the
    // existing Paint dialog/fake gateway. Full-body fails once; binding partial-failure copy shows,
    // head stays committed with no automatic retry; manual retry commits only the full body. Restored in finally.
    const settingsSnapshot = await snapshotTavolaSettings(ctx);
    let twoImageError = null;
    try {
      await browserProof.reloadTavola(page);
      await openActiveCampaign(page, campaignId);
      await browserProof.openCampaignTab(page, "tavola-settings");
      const twoRadio = element.locator('[data-testid="tavola-settings-portraits-two"]');
      await twoRadio.waitFor({ state: "visible", timeout: 15_000 });
      await twoRadio.check();
      const settingsSavePromise = page.waitForResponse(
        (c) => new URL(c.url()).pathname === "/api/tavola/settings" && c.request().method() === "PUT",
        { timeout: 30_000 },
      );
      await element.locator('[data-testid="tavola-settings-save"]').click();
      const settingsSave = await settingsSavePromise;
      assert.equal(settingsSave.status(), 200, "two-image settings save status");
      assert.equal(settingsSave.request().postDataJSON()?.portraits, "two", "portraits saved as two");
      await element
        .locator('[data-testid="tavola-settings-saved"]')
        .filter({ hasText: "Tavola settings saved." })
        .waitFor({ state: "visible", timeout: 15_000 });
      await browserProof.openCampaignTab(page, "play");
      const callsBeforeTwoImage = await callSummary(page);
      const reservationsBeforeTwoImage = reservationRequests.length;
      const assetsBeforeTwoImage = (await storedArt(ctx, campaignId, 1)).assets.length;
      await setReview(page, false);
      await openHere(page, element);
      await element.locator(`[data-testid="paint-person-${personId}"]`).click();
      await element.locator('[data-testid="paint-dialog"]').waitFor({ state: "visible", timeout: 10_000 });
      await waitForCondition(
        async () =>
          element
            .locator('[data-testid="paint-start"]')
            .isEnabled()
            .catch(() => false),
        15_000,
        "person Paint enabled once the two-image setting read settles",
      );
      const costText = (await element.locator(".paint-dialog .paint-cost").textContent()) ?? "";
      assert.ok(costText.includes(ART_REQUEST_COST_COPY_TWO), "dialog states the two-image cost before work");
      assert.deepEqual(await callSummary(page), callsBeforeTwoImage, "dialog open makes no image call");
      // The full-body generation fails once; the head still commits first.
      await page.evaluate(() => (window.__cp8Control.generate = "error-full-body"));
      await element.locator('[data-testid="paint-start"]').click();
      await element.locator('[data-testid="paint-error"]').waitFor({ state: "visible", timeout: 30_000 });
      const partialError = (
        (await element.locator('[data-testid="paint-error"]').textContent()) ?? ""
      ).trim();
      assert.ok(
        partialError.startsWith(HEAD_SAVED_FULL_BODY_FAILED_COPY),
        `partial-failure copy opens with the binding sentences: ${partialError}`,
      );
      const afterPartialFailure = await callSummary(page);
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      assert.deepEqual(
        await callSummary(page),
        afterPartialFailure,
        "no automatic retry follows the failure",
      );
      assert.equal(await page.evaluate(() => window.__cp8MaxInFlight), 1, "only one generation in flight");
      // The head committed first; the full-body reserve names it and carries its exact reference bytes.
      const artAfterHead = await storedArt(ctx, campaignId, assetsBeforeTwoImage + 1);
      const twoImageReservations = reservationRequests.slice(reservationsBeforeTwoImage);
      const headAssetId = twoImageReservations[1]?.referenceAssetId;
      const headAsset = artAfterHead.assets.find((entry) => entry.id === headAssetId);
      const headBase64 = images.portrait.slice(images.portrait.indexOf(",") + 1);
      const callsNow = await generateCalls(page);
      const headCall = callsNow.findLast((call) => call.name === TAVOLA_PORTRAIT_NAME);
      const fullBodyCall = callsNow.findLast((call) => call.name === TAVOLA_FIGURE_NAME);
      assert.deepEqual(
        {
          assetsAdded: artAfterHead.assets.length - assetsBeforeTwoImage,
          framings: twoImageReservations.map((entry) => entry.framing),
          headKind: headAsset?.kind,
          headAssigned: artAfterHead.assignments.some(
            (e) => e.assetId === headAssetId && e.target.kind === "person" && e.target.id === personId,
          ),
          headRequest: [headCall?.width, headCall?.height],
          fullBodyRequest: [fullBodyCall?.width, fullBodyCall?.height, fullBodyCall?.referenceCount],
          referenceBytesMatchHead: fullBodyCall?.firstReference === headBase64,
        },
        {
          assetsAdded: 1,
          framings: [null, "full-body"],
          headKind: "portrait",
          headAssigned: true,
          headRequest: [768, 960],
          fullBodyRequest: [768, 1344, 1],
          referenceBytesMatchHead: true,
        },
        "head 768x960 commits first; the full-body 768x1344 reserve names it and carries its exact bytes",
      );
      // Manual retry: only the full body is requested and committed, never a second head.
      await page.evaluate(() => (window.__cp8Control.generate = "ok"));
      const retryButton = element.locator('[data-testid="paint-retry-preview"]');
      assert.ok(
        ((await retryButton.textContent()) ?? "").includes("Paint the full body"),
        "the manual action offers the full-body-only retry",
      );
      await retryButton.click();
      await element.locator('[data-testid="paint-dialog"]').waitFor({ state: "detached", timeout: 30_000 });
      const callsAfter = await generateCalls(page);
      const fullBodyCalls = callsAfter.filter(
        (call) =>
          call.name === TAVOLA_FIGURE_NAME && call.height === FIGURE_REQUEST_DIMENSIONS["full-body"].height,
      );
      assert.deepEqual(
        {
          reservations: reservationRequests.length - reservationsBeforeTwoImage,
          headGenerations: callsAfter.filter((call) => call.name === TAVOLA_PORTRAIT_NAME).length,
          fullBodyGenerations: fullBodyCalls.length,
          retryRequest: [fullBodyCalls.at(-1)?.width, fullBodyCalls.at(-1)?.firstReference === headBase64],
          maxInFlight: await page.evaluate(() => window.__cp8MaxInFlight),
        },
        {
          reservations: 2,
          headGenerations: 1,
          fullBodyGenerations: 2,
          retryRequest: [768, true],
          maxInFlight: 1,
        },
        "the retry adds no reservation and requests only the 768x1344 full body, one generation in flight",
      );
      // Both assets and assignments survive; the head remains the displayed face.
      const artAfterTwoImage = await storedArt(ctx, campaignId, assetsBeforeTwoImage + 2);
      const fullBodyAsset = artAfterTwoImage.assets.find(
        (entry) =>
          entry.id ===
          artAfterTwoImage.assignments.findLast((a) => a.target.kind === "person" && a.target.id === personId)
            ?.assetId,
      );
      assert.deepEqual(
        {
          assetsAdded: artAfterTwoImage.assets.length - assetsBeforeTwoImage,
          kind: fullBodyAsset?.kind,
          framing: fullBodyAsset?.framing,
        },
        { assetsAdded: 2, kind: "figure", framing: "full-body" },
        "head and full body both survive, the full body a figure assigned to the person",
      );
      await openHere(page, element);
      await waitForCondition(
        async () =>
          element.evaluate(
            (host, args) => {
              const img = host.shadowRoot?.querySelector(
                `[data-testid="here-now-panel"] [data-person-id="${args.personId}"] .avatar img`,
              );
              return Boolean(
                img && img.complete && img.naturalWidth > 0 && img.getAttribute("src") === args.headUrl,
              );
            },
            { personId, headUrl: artAssetRouteUrl(campaignId, headAssetId) },
          ),
        15_000,
        "the committed head remains the displayed face after the full-body commit",
      );
    } catch (error) {
      twoImageError = error;
      throw error;
    } finally {
      try {
        await restoreTavolaSettings(ctx, settingsSnapshot);
      } catch (restoreError) {
        if (!twoImageError) throw restoreError;
        console.error(
          "CP8 two-image settings restore failed:",
          restoreError instanceof Error ? restoreError.message : restoreError,
        );
      }
    }
    const art = await storedArt(ctx, campaignId, 1);
    assert.ok(art.assignments.length >= 2, "generated and manual assignments are append-only");
    results.noGenerationOnReentry = true;
    results.fakeCalls = await callSummary(page);
    results.storedCounts = { assets: art.assets.length, assignments: art.assignments.length };
    assert.deepEqual(pageErrors, [], "zero CP8 page errors");
    assert.deepEqual(consoleErrors, [], "zero unexpected CP8 console errors");
    results.summary =
      "CP8 deterministic fake-seam proof passed: Tavola own-prompt review; stock preview mismatch passes generation while response mismatch discards; confirmed Close/Escape/Art Off discard cannot commit and a fresh target paints independently; restart heartbeat failure permits zero generation; linked and original portraits; measured place art; exact-place reuse; provider failure retention without automatic retry; neutral canvas failure; item 9: the default one-image person Paint reserves three-quarter and commits a figure/three-quarter asset from a tavola-figure 768x1152 request, and one real two-image sequence through the Tavola settings UI proves the two-image cost, head 768x960 commit first, full-body 768x1344 reserve naming the committed head with the exact head reference bytes in the second request, one generation in flight, the binding partial-failure copy with the head kept and no automatic retry, and a manual full-body-only retry that commits the second asset.";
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
// Selectable step entry: builds its own art foundation through setupCp8ArtFoundation, then runs
// the generation proof against the deterministic image-gateway fake.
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
  };
}
