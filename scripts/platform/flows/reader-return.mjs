import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import path from "node:path";
import * as browserProof from "../browser-proof.mjs";
import { captureFlowFailure } from "../harness/failure.mjs";
import { SCRIPTED_MARKERS } from "../scripted-provider.mjs";
import { delay, restartEngine } from "../support.mjs";
import {
  createRegisteredContext,
  ensureBrowserPage,
  ensureScriptedProviderAndConnection,
  openActiveCampaign,
  readCampaignDetail,
  readCampaignPlans,
  waitForCampaignDetail,
  waitForCondition,
  waitingBlockAboveFade,
} from "./shared.mjs";

const CAMPAIGN_TITLE = "The Copper Ledger Archive";
const MAIN_LINE_NAME = "Main line";

async function sendActApi(ctx, campaignId, action) {
  const detail = await readCampaignDetail(ctx, campaignId);
  const headRequestId = detail.progress?.headRequestId;
  assert.ok(headRequestId, "act API expectedHeadRequestId present");
  const requestId = randomUUID();
  const started = await ctx.api(`/api/tavola/campaigns/${encodeURIComponent(campaignId)}/turns`, {
    method: "POST",
    body: { requestId, expectedHeadRequestId: headRequestId, action },
    timeoutMs: 30_000,
  });
  assert.equal(started.status, 202, `API act start status: ${started.text}`);
  const jobId = started.json?.jobId;
  assert.ok(jobId, "API act start returns jobId");
  const deadline = Date.now() + 45_000;
  while (Date.now() < deadline) {
    const jobResp = await ctx.api(`/api/tavola/jobs/${encodeURIComponent(jobId)}`);
    assert.equal(jobResp.status, 200, `job poll status: ${jobResp.text}`);
    const lastJob = jobResp.json;
    if (lastJob?.status === "committed") {
      const fresh = await readCampaignDetail(ctx, campaignId);
      return { turnId: started.json.turnId ?? lastJob.turnId, requestId, detail: fresh, job: lastJob };
    }
    if (lastJob?.status === "failed" || lastJob?.status === "cancelled") {
      throw new Error(`API act job ended ${lastJob.status}: ${JSON.stringify(lastJob.error)}`);
    }
    await delay(80);
  }
  throw new Error("API act job timed out");
}

function nonCorrectionChainCountAfter(detail, earlierStoryPoint) {
  const headStoryPoint = detail.headTurn?.storyPoint;
  if (typeof headStoryPoint !== "number" || typeof earlierStoryPoint !== "number") return 0;
  return Math.max(0, headStoryPoint - earlierStoryPoint);
}

async function driveChapterTwo(ctx, campaignId) {
  for (let guard = 0; guard < 32; guard += 1) {
    const plans = await readCampaignPlans(ctx, campaignId);
    const plan = plans.plan;
    if (plan.chapter >= 2 && plan.mainVacant === false && plan.pendingChapterEnd === null) return;
    const main = plan.mainVacant ? null : (plan.threads[0] ?? null);
    const closingFinale = main !== null && main.stage === "finale";
    const closingTurned = main !== null && main.stage === "turned" && plan.mainConclusionDue !== true;
    const close = closingFinale || closingTurned;
    const marker = close ? SCRIPTED_MARKERS.storyClose : SCRIPTED_MARKERS.storyIdle;
    const text = close ? `Settle the harbor ledger. ${marker}` : `Watch the harbor ledger. ${marker}`;
    await sendActApi(ctx, campaignId, { kind: "do", text });
  }
  throw new Error("Campaign did not reach chapter 2 within act budget");
}

function makeCustomRecords(overrides) {
  return {
    recap: overrides.recap,
    usedComplication: false,
    scene: {
      location: overrides.location,
      present: overrides.present ?? ["player"],
    },
    npcs: overrides.npcs ?? [],
    quests: overrides.quests ?? [],
    facts: overrides.facts ?? [],
    pressures: [],
    suggestions: overrides.suggestions ?? [
      { kind: "say", text: "Tell me what you saw here." },
      { kind: "do", text: "Check the ledger margin." },
    ],
  };
}

function npcCreate(name, role) {
  return {
    op: "create",
    ref: "new:npc:0",
    name,
    knownToPlayer: true,
    role,
    summary: `${name} keeps a careful watch over the work.`,
    want: "Keep the ledger records straight.",
    nextAction: "Check the next entry.",
  };
}

export async function runReaderReturnStep(ctx) {
  // Dedicated context with Service Workers blocked so Playwright route
  // interception of job/reader GETs sees real browser fetches. Engine's sw.js
  // otherwise intercepts GET requests before page.route handlers run.
  await ensureBrowserPage(ctx);
  const { context: cp5Context, page } = await createRegisteredContext(
    ctx,
    {
      viewport: { width: 1440, height: 900 },
      serviceWorkers: "block",
    },
    "reader-return-main",
  );
  const element = page.locator("marinara-capability-tavola").first();
  await ensureScriptedProviderAndConnection(ctx);
  const provider = ctx.scriptedProvider;

  const pageErrors = [];
  const onPageError = (error) => pageErrors.push(String(error?.message ?? error));
  page.on("pageerror", onPageError);

  const screenshots = [];
  const capture = async (name, mustBeVisible = []) => {
    await browserProof.dismissToasts(page);
    for (const selector of mustBeVisible) {
      const loc = element.locator(selector).first();
      await loc.waitFor({ state: "visible", timeout: 10_000 });
      const box = await loc.boundingBox();
      const vp = page.viewportSize() ?? { width: 1440, height: 900 };
      assert.ok(
        box && box.y + box.height > 0 && box.y < vp.height && box.x + box.width > 0 && box.x < vp.width,
        `${name}: required ${selector} intersects viewport`,
      );
    }
    const overflow = await browserProof.measureTavolaOverflow(page);
    const viewportWidth = page.viewportSize()?.width ?? 1440;
    assert.ok(
      overflow.documentScrollWidth <= overflow.viewportWidth + 1 &&
        overflow.hostScrollWidth <= overflow.hostClientWidth + 1 &&
        (viewportWidth > 860 || overflow.ok),
      `no horizontal overflow for ${name}: ${JSON.stringify((overflow.offenders ?? []).slice(0, 3))}`,
    );
    await page.evaluate(
      () =>
        new Promise((r) => {
          requestAnimationFrame(() => requestAnimationFrame(r));
        }),
    );
    await page.screenshot({ path: path.join(ctx.evidenceDir, name), fullPage: false });
    screenshots.push(name);
  };

  const localJson = (key) =>
    page.evaluate((storageKey) => {
      const raw = window.localStorage.getItem(storageKey);
      if (raw === null) return null;
      try {
        return JSON.parse(raw);
      } catch {
        return { __parseError: true };
      }
    }, key);

  const scrollStoryTo = (mode) =>
    element.evaluate((host, direction) => {
      const scroller = host.shadowRoot?.querySelector('[data-testid="story-scroll"]');
      if (!scroller) throw new Error("story scroller missing");
      scroller.scrollTop = direction === "bottom" ? scroller.scrollHeight : 0;
      scroller.dispatchEvent(new Event("scroll"));
    }, mode);

  // Real user wheel input at the story scroller center (the proven pattern:
  // move the mouse over the scroller, then wheel). Deliberate scrolls only.
  const wheelStory = async (dy, steps = 1) => {
    const box = await element.evaluate((host) => {
      const sc = host.shadowRoot?.querySelector('[data-testid="story-scroll"]');
      if (!sc) return null;
      const r = sc.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    });
    if (!box) throw new Error("story scroller not found for wheel input");
    await page.mouse.move(box.x, box.y);
    for (let step = 0; step < steps; step += 1) {
      await page.mouse.wheel(0, dy);
      await delay(80);
    }
  };

  const readStoryScrollTop = () =>
    element.evaluate((host) => {
      const sc = host.shadowRoot?.querySelector('[data-testid="story-scroll"]');
      return sc ? sc.scrollTop : -1;
    });

  // Park the reader above the story end but inside the old 560px near-bottom
  // arrival window (and above the 90px follow zone), so a recovery arrival
  // misclassified as non-ordinary would still frame and move the reader.
  // The scroll regressions fail whenever the position moves.
  const parkStoryInNearBottomWindow = async (label) => {
    const geometry = () =>
      element.evaluate((host) => {
        const root = host.shadowRoot;
        const sc = root?.querySelector('[data-testid="story-scroll"]');
        if (!sc) return null;
        const articles = sc.querySelectorAll("article[data-turn-id]");
        const last = articles[articles.length - 1];
        if (!last) return null;
        const sr = sc.getBoundingClientRect();
        const lr = last.getBoundingClientRect();
        return {
          distFromBottom: Math.round(sc.scrollHeight - sc.scrollTop - sc.clientHeight),
          storyEndBelowViewport: lr.bottom - sr.top > sr.height,
        };
      });
    for (let attempt = 0; attempt < 24; attempt += 1) {
      const g = await geometry();
      if (g && g.distFromBottom >= 150 && g.distFromBottom <= 500 && g.storyEndBelowViewport) return g;
      if (g && g.distFromBottom > 500) await wheelStory(160, 1);
      else await wheelStory(-220, 1);
    }
    const g = await geometry();
    assert.ok(
      g && g.distFromBottom >= 150 && g.distFromBottom <= 500 && g.storyEndBelowViewport,
      `${label}: reader parked inside the near-bottom window: ${JSON.stringify(g)}`,
    );
    return g;
  };

  // The first line of a Turn article stays out of the scroller viewport.
  const firstLineOutOfView = (turnId) =>
    element.evaluate((host, turnIdValue) => {
      const root = host.shadowRoot;
      const sc = root?.querySelector('[data-testid="story-scroll"]');
      const art = root?.querySelector(`article[data-turn-id="${turnIdValue}"]`);
      if (!sc || !art) return null;
      const sr = sc.getBoundingClientRect();
      const ar = art.getBoundingClientRect();
      return { visible: ar.height > 0 && ar.top >= sr.top - 1 && ar.top < sr.bottom - 40 };
    }, turnId);

  // Retry evidence for phone-bar interaction helpers. Every attempt � including
  // successful first attempts � is recorded here and surfaced in step details,
  // so a success after retries is never hidden. The required assertion
  // reader_return.retry_threshold enforces the allowed maximum.
  const retryEvidence = {
    phoneComposer: { calls: 0, totalAttempts: 0, maxAttemptsInAnyCall: 0, errors: [] },
    hereNowBar: { calls: 0, totalAttempts: 0, maxAttemptsInAnyCall: 0, errors: [] },
  };
  const MAX_HELPER_ATTEMPTS = 3;

  // Composer access on the gradual phone bar. At p > 0.8 the strip is inert
  // and the composer is fully visible, so typing uses the composer directly;
  // below that the strip is still active, so tap it to pin the bar open.
  // Waits for a visible, stable, non-inert target and clicks once. The post-
  // click state is confirmed by a condition wait, not a fixed sleep. A
  // genuinely bounded retry is retained only for the product transition
  // (the 240ms bar-open animation): attempts and the last error are reported
  // as evidence, with a low explicit threshold. No silent error swallowing.
  // No-op off the phone layout (no .dock-strip there).
  const ensurePhoneComposerUsable = async (el) => {
    const evidence = retryEvidence.phoneComposer;
    evidence.calls += 1;
    const readState = () =>
      el.evaluate((host) => {
        const root = host.shadowRoot;
        const dock = root?.querySelector(".play-ui .dock");
        const strip = root?.querySelector(".dock-strip");
        const composer = root?.querySelector(".composer-region");
        if (!dock || !strip || !composer) return null;
        return {
          p: parseFloat(dock.getAttribute("data-p") ?? "1"),
          stripInert: strip.inert === true,
          composerInert: composer.inert === true,
        };
      });
    const initial = await readState();
    if (!initial) return; // no gradual bar on this layout
    if (!initial.composerInert && initial.p > 0.8) return; // composer fully open
    // Wait for the strip to be visible, non-inert, and at a stable p before
    // clicking once. A stable p means follow-mode scroll is not mid-ramp.
    const attempts = [];
    for (let attempt = 1; attempt <= MAX_HELPER_ATTEMPTS; attempt += 1) {
      evidence.totalAttempts += 1;
      evidence.maxAttemptsInAnyCall = Math.max(evidence.maxAttemptsInAnyCall, attempt);
      let state;
      try {
        await waitForCondition(
          async () => {
            state = await readState();
            if (!state) return true; // layout changed; bail out of the wait
            if (!state.composerInert && state.p > 0.8) return true; // already open
            return !state.stripInert;
          },
          5_000,
          "phone composer strip became non-inert or composer opened",
        );
      } catch (error) {
        const record = { attempt, error: String(error?.message ?? error) };
        attempts.push(record);
        evidence.errors.push(record);
        break;
      }
      if (!state) return; // layout changed mid-wait
      if (!state.composerInert && state.p > 0.8) {
        if (attempts.length > 0) evidence.errors.push(...attempts);
        return;
      } // composer opened on its own
      // Confirm p is stable across two reads before clicking.
      const before = await readState();
      if (!before) return;
      try {
        await waitForCondition(
          async () => {
            const now = await readState();
            if (!now) return true;
            return Math.abs(now.p - before.p) < 0.01;
          },
          2_000,
          "phone bar p stabilized before strip click",
        );
      } catch (error) {
        const record = { attempt, error: `p-stabilization: ${String(error?.message ?? error)}` };
        attempts.push(record);
        evidence.errors.push(record);
        continue;
      }
      const stable = await readState();
      if (!stable) return;
      if (!stable.composerInert && stable.p > 0.8) {
        if (attempts.length > 0) evidence.errors.push(...attempts);
        return;
      }
      if (stable.stripInert) {
        const record = { attempt, error: "strip became inert before the click" };
        attempts.push(record);
        evidence.errors.push(record);
        continue;
      }
      try {
        await el.locator('[data-testid="dock-strip-write"]').click({ timeout: 5_000 });
      } catch (error) {
        const record = { attempt, error: String(error?.message ?? error) };
        attempts.push(record);
        evidence.errors.push(record);
        continue;
      }
      // Wait for the bar-open transition to settle: composer non-inert.
      try {
        await waitForCondition(
          async () => {
            const after = await readState();
            if (!after) return true;
            return !after.composerInert;
          },
          5_000,
          "phone composer became non-inert after strip click",
        );
        if (attempts.length > 0) evidence.errors.push(...attempts);
        return;
      } catch (error) {
        const record = { attempt, error: String(error?.message ?? error) };
        attempts.push(record);
        evidence.errors.push(record);
      }
    }
    throw new Error(
      `phone composer could not be made usable after ${attempts.length} attempt(s): ${JSON.stringify(attempts)}`,
    );
  };

  // Here & Now sits at the top of the composer region, which stays usable
  // while the composer is merely non-inert (p >= 0.2). Only pin the bar open
  // when the composer is fully inert. Returns whether it pinned the bar so the
  // caller can deliberately lower it again. Same stable-target/click-once/
  // condition-confirm pattern as ensurePhoneComposerUsable.
  const ensureHereNowBarReachable = async (el) => {
    const evidence = retryEvidence.hereNowBar;
    evidence.calls += 1;
    const readState = () =>
      el.evaluate((host) => {
        const root = host.shadowRoot;
        const dock = root?.querySelector(".play-ui .dock");
        const strip = root?.querySelector(".dock-strip");
        const composer = root?.querySelector(".composer-region");
        if (!dock || !strip || !composer) return null;
        return { stripInert: strip.inert === true, composerInert: composer.inert === true };
      });
    const initial = await readState();
    if (!initial) return false; // no gradual bar on this layout
    if (!initial.composerInert) return false; // top of the composer is usable
    const attempts = [];
    for (let attempt = 1; attempt <= MAX_HELPER_ATTEMPTS; attempt += 1) {
      evidence.totalAttempts += 1;
      evidence.maxAttemptsInAnyCall = Math.max(evidence.maxAttemptsInAnyCall, attempt);
      let state;
      try {
        await waitForCondition(
          async () => {
            state = await readState();
            if (!state) return true;
            if (!state.composerInert) return true;
            return !state.stripInert;
          },
          5_000,
          "Here & Now strip became non-inert or composer opened",
        );
      } catch (error) {
        const record = { attempt, error: String(error?.message ?? error) };
        attempts.push(record);
        evidence.errors.push(record);
        break;
      }
      if (!state) return false;
      if (!state.composerInert) {
        if (attempts.length > 0) evidence.errors.push(...attempts);
        return false;
      }
      try {
        await el.locator('[data-testid="dock-strip-write"]').click({ timeout: 5_000 });
      } catch (error) {
        const record = { attempt, error: String(error?.message ?? error) };
        attempts.push(record);
        evidence.errors.push(record);
        continue;
      }
      try {
        await waitForCondition(
          async () => {
            const after = await readState();
            if (!after) return true;
            return !after.composerInert;
          },
          5_000,
          "Here & Now composer became non-inert after strip click",
        );
        if (attempts.length > 0) evidence.errors.push(...attempts);
        return true;
      } catch (error) {
        const record = { attempt, error: String(error?.message ?? error) };
        attempts.push(record);
        evidence.errors.push(record);
      }
    }
    throw new Error(
      `Here & Now bar could not be made reachable after ${attempts.length} attempt(s): ${JSON.stringify(attempts)}`,
    );
  };

  const readMarkFromStorage = async (lineIdValue) => {
    const state = await localJson(`tavola:read:v1:${campaignId}`);
    return state?.lines?.[lineIdValue] ?? null;
  };

  // No-spoiler rule for an unread latest live Turn: masthead, dock text and
  // aria-label, and opened Here & Now from both controls use read material only.
  const assertHereNowSafeEverywhere = async (label, { unreadTurnId, expectedAnchorTurnId, forbidden }) => {
    const mastheadText = (await element.locator(".masthead").textContent()) ?? "";
    const dockBtn = element.locator('[data-testid="here-now-bar"]');
    const dockText = (await dockBtn.textContent()) ?? "";
    const dockAria = (await dockBtn.getAttribute("aria-label")) ?? "";
    const dockAllText = (await element.locator(".play-ui .dock").textContent()) ?? "";
    const railDueCount = await element.locator('[data-testid="rail-due-line"]').count();
    const railDueText =
      railDueCount > 0 ? ((await element.locator('[data-testid="rail-due-line"]').textContent()) ?? "") : "";
    for (const bad of forbidden) {
      assert.equal(mastheadText.includes(bad), false, `${label}: masthead hides ${bad}`);
      assert.equal(dockText.includes(bad), false, `${label}: dock text hides ${bad}`);
      assert.equal(dockAria.includes(bad), false, `${label}: dock aria-label hides ${bad}`);
      assert.equal(dockAllText.includes(bad), false, `${label}: full dock text hides ${bad}`);
      assert.equal(railDueText.includes(bad), false, `${label}: rail Due line hides ${bad}`);
    }
    let pinnedPhoneBar = false;
    for (const triggerTestId of ["masthead-here-button", "here-now-bar"]) {
      if (triggerTestId === "here-now-bar") {
        if (await ensureHereNowBarReachable(element)) pinnedPhoneBar = true;
      }
      await element.locator(`[data-testid="${triggerTestId}"]`).click();
      await element.locator('[data-testid="here-now-panel"]').waitFor({ state: "visible", timeout: 10_000 });
      const panel = element.locator('[data-testid="here-now-panel"]');
      const panelTurnId = await panel.getAttribute("data-turn-id");
      const panelText = (await panel.textContent()) ?? "";
      assert.notEqual(
        panelTurnId,
        unreadTurnId,
        `${label}: Here & Now never keys to unread Turn via ${triggerTestId}`,
      );
      if (expectedAnchorTurnId) {
        assert.equal(
          panelTurnId,
          expectedAnchorTurnId,
          `${label}: Here & Now keys to last read anchor via ${triggerTestId}`,
        );
      }
      for (const bad of forbidden) {
        assert.equal(
          panelText.includes(bad),
          false,
          `${label}: opened Here & Now via ${triggerTestId} hides ${bad}`,
        );
      }
      await page.keyboard.press("Escape");
      await element.locator('[data-testid="play-drawer"]').waitFor({ state: "detached", timeout: 10_000 });
    }
    // Deliberately lower a bar this helper pinned open, so later geometry
    // assertions run against the compact bar rather than a pinned-open one.
    if (pinnedPhoneBar) {
      const collapse = element.locator('[data-testid="dock-collapse"]');
      if ((await collapse.count()) > 0) {
        const barP = await element.evaluate((host) => {
          const dock = host.shadowRoot?.querySelector(".play-ui .dock");
          return dock ? parseFloat(dock.getAttribute("data-p") ?? "0") : 0;
        });
        if (barP > 0.05) {
          await collapse.click();
          await element.evaluate(
            () =>
              new Promise((r) => {
                requestAnimationFrame(() => requestAnimationFrame(r));
              }),
          );
        }
      }
    }
  };

  const assertTargetArticleInViewport = async (targetTurnId, label) => {
    const box = await element.evaluate((host, turnIdValue) => {
      const root = host.shadowRoot;
      const sc = root?.querySelector('[data-testid="story-scroll"]');
      const art = root?.querySelector(`article[data-turn-id="${turnIdValue}"]`);
      if (!sc || !art) return null;
      const sr = sc.getBoundingClientRect();
      const ar = art.getBoundingClientRect();
      const visibleHeight = Math.max(0, Math.min(ar.bottom, sr.bottom) - Math.max(ar.top, sr.top));
      return {
        srTop: sr.top,
        srBottom: sr.bottom,
        artTop: ar.top,
        artBottom: ar.bottom,
        artHeight: ar.height,
        inside:
          ar.top >= sr.top - 4 &&
          ar.top <= sr.top + (sr.bottom - sr.top) * 0.35 &&
          visibleHeight >= Math.min(ar.height, sr.bottom - sr.top) * 0.95,
      };
    }, targetTurnId);
    assert.ok(box, `${label}: target article and story scroller exist`);
    assert.ok(box.inside, `${label}: target article inside scroller viewport: ${JSON.stringify(box)}`);
  };

  const openCp5Campaign = async () => {
    const isNarrow = () => (page.viewportSize()?.width ?? 1440) <= 860;
    if (isNarrow()) await browserProof.closeMobileSidebar(page);
    await openActiveCampaign(page, campaignId);
    if (isNarrow()) await browserProof.closeMobileSidebar(page);
  };

  const ensurePlayForCampaign = async () => {
    await browserProof.waitForTavolaScreen(page);
    if ((await element.locator('[data-testid="composer-text"]').count()) === 0) {
      await openCp5Campaign();
    }
    await waitForCondition(
      async () => (await element.locator(".play-ui .dock").getAttribute("data-reader-ready")) === "true",
      20_000,
      "CP5 Play reader ready",
    );
  };

  // Custom reply controller, enabled only for explicit custom Turns.
  const custom = { enabled: false, prose: "", records: null, failNarratorOnce: false };
  provider.setReplyOverride(({ callKind }) => {
    if (!custom.enabled) return undefined;
    if (callKind === "decision") return JSON.stringify({ check: null });
    if (callKind === "narrator") {
      if (custom.failNarratorOnce) {
        custom.failNarratorOnce = false;
        return "   ";
      }
      return custom.prose;
    }
    if (callKind === "records" && custom.records) return JSON.stringify(custom.records);
    return undefined;
  });

  const runCustomActApi = async (actionText, { prose, records }) => {
    custom.prose = prose;
    custom.records = records;
    custom.enabled = true;
    try {
      return await sendActApi(ctx, campaignId, { kind: "do", text: actionText });
    } finally {
      custom.enabled = false;
    }
  };

  let campaignId = null;
  try {
    // Fresh Engine in-memory job map so this proof's jobs never hit the shared
    // job retention cap after earlier platform steps.
    const restart = await restartEngine(ctx.engineBase, ctx.engineProcess);
    assert.equal(restart.bootIdChanged, true, "Engine restarted before CP5 flow");
    // Fresh context localStorage may have server-synced onboarding completion
    // without the local release-announcement marker, which opens "What's New?".
    // Clear onboarding and the release announcement before dismissing banners.
    await page.goto(`${ctx.engineBase}/`, { waitUntil: "domcontentloaded", timeout: 60_000 });
    await browserProof.dismissOnboarding(page);
    await page.evaluate(
      () =>
        new Promise((r) => {
          requestAnimationFrame(() => requestAnimationFrame(r));
        }),
    );
    await browserProof.dismissReleaseAnnouncement(page);
    await page.reload({ waitUntil: "domcontentloaded", timeout: 60_000 });
    await browserProof.ensureTavolaOpen(page);
    await browserProof.waitForTavolaScreen(page);
    await browserProof.backToCampaigns(page);
    // No global-defaults reset: this flow picks its Narrator connection
    // explicitly in Setup, and the flows that exercise global defaults restore
    // their prior values in a finally block.
    await browserProof.newCampaignViaUi(page);
    await browserProof.fillSetupFields(page, {
      title: CAMPAIGN_TITLE,
      premise: "A harbor archive hides the toll records of a dark lantern tower.",
      tone: "quiet mystery",
      writingDirections: "Keep scenes grounded and clear.",
      playerName: "Mara",
      playerDescription: "An archive runner checking ferry ledgers.",
      contentBoundaries: "No graphic harm.",
      storyPitch: "Mara follows ferry ledger tokens from the mist quay to the lantern archive.",
    });
    await browserProof.selectConnectionViaUi(page, "Tavola scripted provider");
    const started = await browserProof.startTypedCampaignViaUi(page);
    campaignId = started.createBody.campaign.id;
    const openingTurnId = started.openingBody.turnId;
    await waitForCampaignDetail(
      ctx,
      campaignId,
      (detail) => detail.progress?.headTurnId === openingTurnId && detail.progress?.inflightJobId === null,
      "CP5 opening commit",
      45_000,
    );
    await element.locator('[data-testid="play-turn"]').waitFor({ state: "visible", timeout: 30_000 });

    // Build Chapter 1 with a distinctive Turn (Wenna Marlowe), close it, and
    // fill Chapter 2 until Chapter 1 is beyond the initial 25-Turn reader page.
    const wennaAct = await runCustomActApi("Meet the ferry broker by the mist quay.", {
      prose:
        'Wenna Marlowe steps out of the ferry crowd and holds up a stamped token.\n\n"Keep the ledger safe," she says, pressing the copper token into your palm.',
      records: makeCustomRecords({
        recap: "Wenna Marlowe hands you the ferry ledger token at the mist quay.",
        location: "Mist Ferry Landing",
        present: ["player", "new:npc:0"],
        npcs: [npcCreate("Wenna Marlowe", "Ferry broker")],
        facts: [
          { op: "add", text: "Wenna Marlowe gave you the ferry ledger token.", kind: "clue" },
          { op: "add", text: "Stamped ferry ledger token", kind: "possession" },
        ],
      }),
    });
    await driveChapterTwo(ctx, campaignId);
    const wennaStoryPoint = wennaAct.detail.headTurn?.storyPoint;
    assert.ok(typeof wennaStoryPoint === "number", "Wenna Turn storyPoint known");

    for (let guard = 0; guard < 40; guard += 1) {
      const detail = await readCampaignDetail(ctx, campaignId);
      const afterWennaCount = nonCorrectionChainCountAfter(detail, wennaStoryPoint);
      if (afterWennaCount >= 25) break;
      await sendActApi(ctx, campaignId, {
        kind: "do",
        text: `Tally another shelf of ferry ledgers. ${SCRIPTED_MARKERS.storyIdle}`,
      });
    }

    const detailBuilt = await readCampaignDetail(ctx, campaignId);
    const lineAId = detailBuilt.progress?.activeLineId ?? null;
    assert.ok(lineAId, "Main line id present");
    const firstReaderPage = await ctx.api(`/api/tavola/campaigns/${encodeURIComponent(campaignId)}/reader`);
    assert.equal(firstReaderPage.status, 200);
    assert.ok(firstReaderPage.json.turns.length > 0, "initial reader page has turns");
    assert.equal(
      firstReaderPage.json.turns.some((turn) => turn.id === wennaAct.turnId),
      false,
      "Chapter 1 Wenna turn is beyond the initial reader page (lazy-load required)",
    );
    assert.ok(
      firstReaderPage.json.turns.some((turn) => turn.story.chapter >= 2),
      "initial reader page reaches Chapter 2",
    );

    // --- Desktop: page-bottom latest, monotonic read state, Story so far, Find ---
    await page.setViewportSize({ width: 1440, height: 900 });
    await browserProof.reloadTavola(page);
    await browserProof.waitForTavolaScreen(page);
    await openCp5Campaign();
    await waitForCondition(
      async () => (await element.locator(".play-ui .dock").getAttribute("data-reader-ready")) === "true",
      15_000,
      "CP5 live reader ready",
    );

    assert.equal(await element.locator(`article[data-turn-id="${wennaAct.turnId}"]`).count(), 0);

    await scrollStoryTo("bottom");
    const headAtBottom = (await readCampaignDetail(ctx, campaignId)).progress?.headTurnId;
    await waitForCondition(
      async () => (await readMarkFromStorage(lineAId))?.turnId === headAtBottom,
      10_000,
      "reaching page bottom persisted latest Turn read mark",
    );
    await scrollStoryTo("top");
    await browserProof.waitForScrollSettled(page);
    assert.equal(
      (await readMarkFromStorage(lineAId))?.turnId,
      headAtBottom,
      "scrolling back up never unread-marks the latest Turn",
    );

    const providerCallsBeforeFind = provider.totalCalls();
    const headBeforeFind = (await readCampaignDetail(ctx, campaignId)).progress?.headTurnId;

    await element.locator('[data-testid="story-so-far-button"]').click();
    await element
      .locator('[data-testid="story-so-far-panel"]')
      .waitFor({ state: "visible", timeout: 10_000 });
    await element.locator('[data-testid="find-bar"]').waitFor({ state: "visible", timeout: 10_000 });
    await waitForCondition(
      async () =>
        (await element.evaluate((host) => host.shadowRoot?.activeElement?.getAttribute("data-testid"))) ===
        "find-input",
      5_000,
      "Find input receives focus when Story so far opens",
    );

    await element.locator('[data-testid="find-input"]').fill("Wenna");
    await waitForCondition(
      async () => {
        const texts = await element.locator('[data-testid="find-result"]').allTextContents();
        return texts.some((text) => text.includes("Wenna Marlowe hands you the ferry ledger token"));
      },
      20_000,
      "cross-chapter Find lazy-loads earlier chapters and finds Chapter 1 Wenna recap",
    );
    assert.ok((await element.locator('[data-testid="find-result"] mark').count()) > 0);

    await element.locator('[data-testid="find-input"]').fill("zzquartznotfound");
    await element.locator('[data-testid="find-empty"]').waitFor({ state: "visible", timeout: 10_000 });
    assert.match(
      (await element.locator('[data-testid="find-empty"]').textContent()) ?? "",
      /Recaps from turns you have read/u,
    );
    await element.locator('[data-testid="find-input"]').focus();
    await page.keyboard.press("Escape");
    await element.locator('[data-testid="find-empty"]').waitFor({ state: "detached", timeout: 5_000 });
    assert.equal(await element.locator('[data-testid="find-input"]').inputValue(), "");
    assert.equal(await element.locator('[data-testid="story-so-far-panel"]').isVisible(), true);

    // Find Escape-to-clear stops propagation so host window listeners never also act.
    await element.locator('[data-testid="find-input"]').fill("Wenna");
    await page.evaluate(() => {
      window.__hostEscapeSeen = 0;
      window.__hostEscapeListener = (event) => {
        if (event.key === "Escape") window.__hostEscapeSeen += 1;
      };
      window.addEventListener("keydown", window.__hostEscapeListener, false);
    });
    try {
      await element.locator('[data-testid="find-input"]').focus();
      await page.keyboard.press("Escape");
      await waitForCondition(
        async () => (await element.locator('[data-testid="find-input"]').inputValue()) === "",
        5_000,
        "Find Escape cleared non-empty query",
      );
      assert.equal(
        await page.evaluate(() => window.__hostEscapeSeen),
        0,
        "consumed Find Escape never reaches host window listener",
      );
      assert.equal(await element.locator('[data-testid="story-so-far-panel"]').isVisible(), true);
    } finally {
      await page.evaluate(() => {
        if (window.__hostEscapeListener) {
          window.removeEventListener("keydown", window.__hostEscapeListener, false);
        }
        delete window.__hostEscapeListener;
        delete window.__hostEscapeSeen;
      });
    }

    await element.locator('[data-testid="find-input"]').fill("Wenna ledger");
    await waitForCondition(
      async () =>
        (await element.locator(`[data-testid="find-result"][data-turn-id="${wennaAct.turnId}"]`).count()) > 0,
      10_000,
      "multi-token Find returns Wenna Turn recap",
    );
    await capture("cp5-cross-chapter-find-1440.png", [
      '[data-testid="find-bar"]',
      '[data-testid="find-results"]',
    ]);

    const wennaRow = element
      .locator(`[data-testid="find-result"][data-turn-id="${wennaAct.turnId}"]`)
      .first();
    await wennaRow.click();
    await element.locator('[data-testid="play-drawer"]').waitFor({ state: "detached", timeout: 10_000 });
    await element.locator('[data-testid="page-bar"]').waitFor({ state: "visible", timeout: 10_000 });
    await waitForCondition(
      async () =>
        (await element.evaluate((host) => host.shadowRoot?.activeElement?.getAttribute("data-turn-id"))) ===
        wennaAct.turnId,
      10_000,
      "Find selection focuses selected earlier Turn article",
    );
    assert.match((await element.locator('[data-testid="page-bar-where"]').textContent()) ?? "", /Chapter 1/u);
    assert.equal(
      (await readCampaignDetail(ctx, campaignId)).progress?.headTurnId,
      headBeforeFind,
      "Find navigation never moves head",
    );
    assert.equal(
      provider.totalCalls(),
      providerCallsBeforeFind,
      "Find search and open made zero model calls",
    );
    await assertTargetArticleInViewport(wennaAct.turnId, "cross-chapter Find target");

    // Delayed cross-chapter target: fresh main chunks hold only the live page,
    // and earlier /reader pages are delayed on the network. Find lazy-loads the
    // archived Wenna Turn, then jumps to it and lands it inside the viewport.
    await browserProof.reloadTavola(page);
    await browserProof.waitForTavolaScreen(page);
    await openCp5Campaign();
    await ensurePlayForCampaign();
    assert.equal(await element.locator(`article[data-turn-id="${wennaAct.turnId}"]`).count(), 0);
    const delayedReaderRouteRe = /\/api\/tavola\/campaigns\/[^/]+\/reader(?:\?.*)?$/u;
    let delayedEarlierReads = 0;
    const delayedReaderHandler = async (route) => {
      const url = new URL(route.request().url());
      if (route.request().method() === "GET" && url.searchParams.has("before")) {
        delayedEarlierReads += 1;
        await delay(350);
      }
      await route.continue();
    };
    await page.route(delayedReaderRouteRe, delayedReaderHandler);
    const callsBeforeDelayedFind = provider.totalCalls();
    try {
      await element.locator('[data-testid="story-so-far-button"]').click();
      await element.locator('[data-testid="find-bar"]').waitFor({ state: "visible", timeout: 10_000 });
      await element.locator('[data-testid="find-input"]').fill("Wenna ledger");
      await waitForCondition(
        async () =>
          (await element.locator(`[data-testid="find-result"][data-turn-id="${wennaAct.turnId}"]`).count()) >
          0,
        25_000,
        "delayed cross-chapter Find locates archived Wenna Turn",
      );
      await element.locator(`[data-testid="find-result"][data-turn-id="${wennaAct.turnId}"]`).first().click();
      await element.locator('[data-testid="play-drawer"]').waitFor({ state: "detached", timeout: 20_000 });
      await element.locator('[data-testid="page-bar"]').waitFor({ state: "visible", timeout: 10_000 });
      await waitForCondition(
        async () =>
          (await element.evaluate((host) => host.shadowRoot?.activeElement?.getAttribute("data-turn-id"))) ===
          wennaAct.turnId,
        10_000,
        "delayed cross-chapter target receives focus after load",
      );
      await assertTargetArticleInViewport(wennaAct.turnId, "delayed cross-chapter Find target");
      assert.ok(delayedEarlierReads > 0, "cross-chapter jump actually requested delayed earlier pages");
      assert.equal(provider.totalCalls(), callsBeforeDelayedFind, "delayed Find jump made zero model calls");
    } finally {
      await page.unroute(delayedReaderRouteRe, delayedReaderHandler);
    }

    // People group and Back restores Find query.
    await element.locator('[data-testid="page-present"]').click();
    await element.locator('[data-testid="page-bar"]').waitFor({ state: "detached", timeout: 10_000 });
    await element.locator('[data-testid="story-so-far-button"]').click();
    await element.locator('[data-testid="find-input"]').waitFor({ state: "visible", timeout: 10_000 });
    const liveReaderResp = await ctx.api(`/api/tavola/campaigns/${encodeURIComponent(campaignId)}/reader`);
    assert.equal(liveReaderResp.status, 200);
    const liveLastTurn = liveReaderResp.json.turns.at(-1);
    const liveHerePerson = liveLastTurn?.hereNow?.people?.[0]?.label ?? null;
    if (liveHerePerson) {
      await element.locator('[data-testid="find-input"]').fill(liveHerePerson);
      await waitForCondition(
        async () =>
          (await element.locator('[data-testid="find-result"][data-find-group="people"]').count()) > 0,
        10_000,
        "People result appears for reached person on page",
      );
      await element.locator('[data-testid="find-result"][data-find-group="people"]').first().click();
      await element
        .locator('[data-testid="person-drawer-panel"]')
        .waitFor({ state: "visible", timeout: 10_000 });
      await element.locator('[data-testid="play-drawer"] .drawer-subnav button').first().click();
      await element
        .locator('[data-testid="story-so-far-panel"]')
        .waitFor({ state: "visible", timeout: 10_000 });
      await waitForCondition(
        async () => (await element.locator('[data-testid="find-input"]').inputValue()) === liveHerePerson,
        5_000,
        "Back from person panel restores Find query",
      );
    }
    if ((await element.locator('[data-testid="find-input"]').inputValue()) !== "") {
      await element.locator('[data-testid="find-clear"]').click();
    }
    await page.keyboard.press("Escape");
    await element.locator('[data-testid="play-drawer"]').waitFor({ state: "detached", timeout: 10_000 });

    // --- Leaving during writing -> unread latest Turn on return ---
    const anchorTurn = await runCustomActApi("Stand at the reading desk and read the signed line.", {
      prose: "The ledger page is signed in blue ink under the desk lamp.",
      records: makeCustomRecords({
        recap: "You read the signed blue-ink ledger line at the archive desk.",
        location: "Archive Reading Desk",
        present: ["player"],
      }),
    });
    const anchorTurnId = anchorTurn.turnId;
    await openCp5Campaign();
    await waitForCondition(
      async () => (await element.locator(".play-ui .dock").getAttribute("data-reader-ready")) === "true",
      15_000,
      "reader ready at anchor Turn",
    );
    await scrollStoryTo("bottom");
    await waitForCondition(
      async () => (await readMarkFromStorage(lineAId))?.turnId === anchorTurnId,
      10_000,
      "read mark persisted at anchor Turn before leaving",
    );

    // This remount auto-opens Welcome back because the API-created anchor Turn
    // is the unread latest Turn over a read anchor. Close it so the writing
    // sign below is not suppressed by the open card; the dismissal is wiped
    // later by the corrupt-visit-storage recovery, so the unread-return card
    // still opens on the next remount.
    {
      const anchorCard = element.locator('[data-testid="welcome-back-card"]');
      await anchorCard.waitFor({ state: "visible", timeout: 15_000 });
      assert.equal(
        await anchorCard.getAttribute("data-unread"),
        "true",
        "anchor remount auto-opens Welcome back over the unread anchor Turn",
      );
      await element.locator('[data-testid="welcome-back-close"]').click();
      await anchorCard.waitFor({ state: "detached", timeout: 5_000 });
    }

    const UNREAD_PERSON = "Corwin Larkspur";
    const UNREAD_LOCATION = "Thornwick Glasshouse";
    const UNREAD_RECAP_PHRASE = "Coral Lantern flown with Corwin Larkspur";
    const UNREAD_FACT_PHRASE = "coral lantern key";

    custom.prose =
      'Corwin Larkspur unlocks the glasshouse door and lifts a coral lantern from the hook.\n\n"The glasshouse key was inside," he says.';
    custom.records = makeCustomRecords({
      recap: `Corwin Larkspur lifts the lamp: ${UNREAD_RECAP_PHRASE}.`,
      location: UNREAD_LOCATION,
      present: ["player", "new:npc:0"],
      npcs: [npcCreate(UNREAD_PERSON, "Glasshouse keeper")],
      facts: [
        { op: "add", text: `Corwin Larkspur hid the ${UNREAD_FACT_PHRASE}.`, kind: "clue" },
        {
          op: "add",
          text: `Meet ${UNREAD_PERSON} at ${UNREAD_LOCATION} for the glasshouse ledger receipt.`,
          kind: "promise",
          due: { days: 10, part: "morning" },
        },
      ],
    });
    custom.enabled = true;
    provider.holdNarratorCalls();

    const callsBeforeSendAway = provider.totalCalls();
    await element.locator('[data-testid="composer-text"]').fill("Follow the glint toward the glasshouse.");
    const sendResponsePromise = page.waitForResponse(
      (candidate) =>
        candidate.request().method() === "POST" &&
        /\/api\/tavola\/campaigns\/[^/]+\/turns$/u.test(new URL(candidate.url()).pathname),
      { timeout: 30_000 },
    );
    void sendResponsePromise.catch(() => undefined);
    await element.locator('[data-testid="composer-send"]').click();
    const sendResp = await sendResponsePromise;
    assert.equal(sendResp.status(), 202);
    const unreadTurnId = (await sendResp.json()).turnId;
    assert.ok(unreadTurnId);

    await waitForCondition(
      () =>
        provider
          .callsSince(callsBeforeSendAway)
          .some((call) => call.callKind === "narrator" && call.outcome === "pending"),
      15_000,
      "Narrator reply held while player leaves during writing",
    );

    // Writing sign timer (item 5, one timer home). Real wheel input moves the
    // waiting block out of view; the sign then carries the advancing m:ss
    // timer while the block shows none. Wheeling back until the block is
    // visible returns the timer home to the block and the sign stops
    // carrying it. The strip never carries a timer. The check does not
    // depend on send-follow revealing the block first.
    {
      const sign = element.locator('[data-testid="story-sign"]');
      const waitingBlockVisible = () =>
        element.evaluate((host) => {
          const root = host.shadowRoot;
          const sc = root?.querySelector('[data-testid="story-scroll"]');
          const block = root?.querySelector('[data-testid="act-running"]');
          if (!sc || !block) return null;
          const sr = sc.getBoundingClientRect();
          const br = block.getBoundingClientRect();
          return br.height > 0 && br.top < sr.bottom - 20 && br.bottom > sr.top + 20;
        });
      const signDiagnostics = () =>
        element.evaluate((host) => {
          const root = host.shadowRoot;
          const sc = root?.querySelector('[data-testid="story-scroll"]');
          const block = root?.querySelector('[data-testid="act-running"]');
          const signEl = root?.querySelector('[data-testid="story-sign"]');
          const dock = root?.querySelector(".play-ui .dock");
          if (!sc) return { missing: "scroller" };
          const sr = sc.getBoundingClientRect();
          const br = block ? block.getBoundingClientRect() : null;
          return {
            scrollTop: Math.round(sc.scrollTop),
            distFromBottom: Math.round(sc.scrollHeight - sc.scrollTop - sc.clientHeight),
            scrollerHeight: Math.round(sr.height),
            blockPresent: Boolean(block),
            blockTop: br ? Math.round(br.top - sr.top) : null,
            blockHeight: br ? Math.round(br.height) : null,
            signPresent: Boolean(signEl),
            signKind: signEl ? signEl.getAttribute("data-sign-kind") : null,
            signLabel: signEl ? (signEl.textContent ?? "") : null,
            dockP: dock ? dock.getAttribute("data-p") : null,
          };
        });
      const scrollTopBefore = await readStoryScrollTop();
      await wheelStory(-360, 5);
      const scrollTopAfter = await readStoryScrollTop();
      assert.ok(
        scrollTopAfter < scrollTopBefore - 200,
        `real wheel input moved the story scroller up (${scrollTopBefore} -> ${scrollTopAfter})`,
      );
      let writingSignSeen = false;
      const writingDeadline = Date.now() + 10_000;
      while (Date.now() < writingDeadline) {
        if ((await sign.count()) > 0) {
          const label = (await sign.textContent()) ?? "";
          if (/Writing the story · \d+:\d{2} ↓/u.test(label)) {
            writingSignSeen = true;
            break;
          }
        }
        await page.evaluate(
          () =>
            new Promise((r) => {
              requestAnimationFrame(() => requestAnimationFrame(r));
            }),
        );
      }
      assert.ok(
        writingSignSeen,
        `writing sign carries the m:ss timer once the waiting block is out of view: ${JSON.stringify(await signDiagnostics())}`,
      );
      assert.equal(
        await sign.getAttribute("data-sign-kind"),
        "writing",
        "out-of-view waiting block raises the writing sign kind",
      );
      const firstTimerLabel = (await sign.textContent()) ?? "";
      // Wait for the per-second timer tick to advance the label. The sign
      // timer updates every second while writing; a condition wait on the
      // text change replaces the old fixed 2.3s sleep.
      await waitForCondition(
        async () => (await sign.textContent()) !== firstTimerLabel,
        5_000,
        "writing sign timer advances while stationary",
      );
      const secondTimerLabel = (await sign.textContent()) ?? "";
      assert.notEqual(
        firstTimerLabel,
        secondTimerLabel,
        `writing sign timer advances while stationary: ${firstTimerLabel} -> ${secondTimerLabel}`,
      );
      assert.equal(
        await waitingBlockVisible(),
        false,
        "one timer home: the waiting block is out of view while the sign carries the timer",
      );
      const stripCta = element.locator('[data-testid="strip-cta"]');
      if ((await stripCta.count()) > 0) {
        const stripText = (await stripCta.first().textContent()) ?? "";
        assert.equal(/\d+:\d{2}/u.test(stripText), false, "the strip never carries the writing timer");
      }
      // One timer home, other direction: wheel back down until the waiting
      // block is visible again; the sign must stop carrying the timer.
      let blockVisibleAgain = false;
      for (let downStep = 0; downStep < 14 && !blockVisibleAgain; downStep += 1) {
        await wheelStory(360, 1);
        blockVisibleAgain = (await waitingBlockVisible()) === true;
      }
      assert.ok(
        blockVisibleAgain,
        `wheeling back down reveals the waiting block: ${JSON.stringify(await signDiagnostics())}`,
      );
      await waitForCondition(
        async () => {
          const current = element.locator('[data-testid="story-sign"]');
          if ((await current.count()) === 0) return true;
          return (await current.getAttribute("data-sign-kind")) !== "writing";
        },
        10_000,
        "one timer home: the sign stops carrying the timer once the block is visible",
      );
    }

    await browserProof.backToCampaigns(page);
    assert.equal(await element.locator('[data-testid="campaign-list"]').isVisible(), true);

    provider.releaseNarratorCalls();
    await waitForCampaignDetail(
      ctx,
      campaignId,
      (detail) => detail.progress?.headTurnId === unreadTurnId && detail.progress?.inflightJobId === null,
      "turn committed while player away",
      45_000,
    );
    custom.enabled = false;

    const checkReader = await ctx.api(
      `/api/tavola/campaigns/${encodeURIComponent(campaignId)}/reader?tipTurnId=${encodeURIComponent(unreadTurnId)}`,
    );
    assert.equal(checkReader.status, 200);
    const storedUnread = checkReader.json.turns.find((turn) => turn.id === unreadTurnId);
    assert.ok(storedUnread && storedUnread.recap.includes(UNREAD_RECAP_PHRASE));
    assert.ok(storedUnread.hereNow.people.some((person) => person.label === UNREAD_PERSON));

    await openCp5Campaign();
    await cardLocator(element).waitFor({ state: "visible", timeout: 15_000 });
    const card = cardLocator(element);
    assert.equal(await card.getAttribute("data-unread"), "true");
    assert.match((await card.textContent()) ?? "", /New turn/u);
    assert.equal(
      ((await element.locator("#tavola-return-title").textContent()) ?? "").trim(),
      "Archive Reading Desk",
      "card title stops at last read Turn location",
    );
    assert.ok(
      ((await element.locator('[data-testid="welcome-back-with-you"]').textContent()) ?? "").includes(
        "Only you here.",
      ),
    );
    assert.ok(
      ((await element.locator('[data-testid="welcome-back-recaps"]').textContent()) ?? "").includes(
        "You read the signed blue-ink ledger line at the archive desk.",
      ),
    );
    for (const forbidden of [UNREAD_PERSON, UNREAD_LOCATION, UNREAD_RECAP_PHRASE, UNREAD_FACT_PHRASE]) {
      assert.equal(((await card.textContent()) ?? "").includes(forbidden), false, `no leak of ${forbidden}`);
    }
    // The sign hides under Welcome back: it must be absent while the card is
    // open, then appear as "New turn ↓" after the card closes and the reader
    // moves to an older reading position.
    assert.equal(
      await element.locator('[data-testid="story-sign"]').count(),
      0,
      "story sign is absent while Welcome back is open",
    );
    assert.equal(
      await element.evaluate((host) => host.shadowRoot?.activeElement?.getAttribute("data-testid")),
      "welcome-back-resume",
    );
    await capture("cp5-return-unread-new-turn-1440.png", [
      '[data-testid="welcome-back-card"]',
      '[data-testid="welcome-back-new-turn"]',
    ]);

    // Binding no-spoiler rule: while latest live Turn is unread, masthead, dock
    // text/aria, and opened Here & Now use last read material, never Corwin or
    // the unread glasshouse location.
    await assertHereNowSafeEverywhere("desktop unread return", {
      unreadTurnId,
      expectedAnchorTurnId: anchorTurnId,
      forbidden: [UNREAD_PERSON, UNREAD_LOCATION, UNREAD_RECAP_PHRASE, UNREAD_FACT_PHRASE],
    });
    assert.equal(
      await element.locator('[data-testid="rail-due-line"]').count(),
      0,
      "rail Due line hidden while latest Turn is unread and read anchor has no due records",
    );

    // Welcome back Escape listener only handles Escape inside Tavola's host.
    await card.waitFor({ state: "visible", timeout: 5_000 });
    await page.evaluate(() => {
      document.body.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true, composed: true, cancelable: true }),
      );
    });
    await page.evaluate(
      () =>
        new Promise((r) => {
          requestAnimationFrame(() => requestAnimationFrame(r));
        }),
    );
    assert.equal(await card.isVisible(), true, "Welcome back ignores Escape dispatched outside Tavola host");
    assert.equal(await card.getAttribute("data-unread"), "true");

    // Close compensates scroll and focuses story scroller; persist dismissal.
    const closeDelta = await element.evaluate(async (host) => {
      const root = host.shadowRoot;
      const cardEl = root?.querySelector('[data-testid="welcome-back-card"]');
      const nextEl = cardEl?.nextElementSibling;
      if (!cardEl || !nextEl) throw new Error("card anchor nodes missing");
      const before = nextEl.getBoundingClientRect().top;
      cardEl.querySelector('[data-testid="welcome-back-close"]').click();
      await new Promise((resolve) => setTimeout(resolve, 120));
      const after = nextEl.isConnected ? nextEl.getBoundingClientRect().top : before;
      return Math.abs(after - before);
    });
    assert.ok(closeDelta < 8, `card close compensates scroll (shift ${closeDelta}px)`);
    await card.waitFor({ state: "detached", timeout: 5_000 });
    await waitForCondition(
      async () =>
        (await element.evaluate((host) => host.shadowRoot?.activeElement?.getAttribute("data-testid"))) ===
        "story-scroll",
      5_000,
      "Close moves focus to story scroller",
    );

    // Story so far & Find still lock unread Turn after card dismissal.
    await element.locator('[data-testid="story-so-far-button"]').click();
    await element.locator('[data-testid="story-so-far-panel"]').waitFor({ state: "visible" });
    const lockedRow = element.locator(`[data-testid="story-so-far-recap"][data-turn-id="${unreadTurnId}"]`);
    await lockedRow.waitFor({ state: "visible", timeout: 10_000 });
    assert.equal(await lockedRow.getAttribute("data-read"), "false");
    assert.match((await lockedRow.textContent()) ?? "", /Read this turn to see its recap\./u);
    const forbiddenUnreadMeta = [
      UNREAD_PERSON,
      UNREAD_LOCATION,
      UNREAD_RECAP_PHRASE,
      UNREAD_FACT_PHRASE,
      "glasshouse ledger receipt",
    ];
    const lockedMetaText = ((await lockedRow.locator(".recap-meta").textContent()) ?? "").trim();
    assert.ok(
      lockedMetaText === `Story point ${storedUnread.storyPoint}` ||
        lockedMetaText === `Story point ${storedUnread.storyPoint} · Reading here`,
      `locked Story so far row meta is a neutral Story point label with no unread location or time: ${lockedMetaText}`,
    );
    const fullSoFarPanelText =
      (await element.locator('[data-testid="story-so-far-panel"]').textContent()) ?? "";
    const fullRailNavText =
      (await element.locator('nav[aria-label="Stories, chapters and places"]').textContent()) ?? "";
    for (const bad of forbiddenUnreadMeta) {
      assert.equal(
        fullSoFarPanelText.includes(bad),
        false,
        `full Story so far drawer hides unread metadata/recap/places/people/due: ${bad}`,
      );
      assert.equal(
        fullRailNavText.includes(bad),
        false,
        `full left rail hides unread location/person/due text: ${bad}`,
      );
    }
    const soFarPanelText = fullSoFarPanelText;
    assert.equal(
      soFarPanelText.includes(UNREAD_RECAP_PHRASE),
      false,
      `Story so far must not show unread recap; rows=${JSON.stringify(
        await element
          .locator('[data-testid="story-so-far-recap"]')
          .evaluateAll((nodes) =>
            nodes.map((n) => `${n.getAttribute("data-read")}|${(n.textContent ?? "").slice(0, 140)}`),
          ),
      )} | panel=${soFarPanelText.slice(0, 1500)}`,
    );
    await element.locator('[data-testid="find-input"]').fill("Corwin");
    await element.locator('[data-testid="find-empty"]').waitFor({ state: "visible", timeout: 10_000 });
    await element.locator('[data-testid="find-clear"]').click();

    // Quiet reopen button in Story so far opens card again (in-memory reopen).
    await element.locator('[data-testid="welcome-back-open-button"]').click();
    await element.locator('[data-testid="play-drawer"]').waitFor({ state: "detached", timeout: 10_000 });
    await card.waitFor({ state: "visible", timeout: 10_000 });
    assert.equal(await card.getAttribute("data-unread"), "true");

    // Persist dismissal with Close, then reload: no nagging card, unread still locked.
    await element.locator('[data-testid="welcome-back-close"]').click();
    await card.waitFor({ state: "detached", timeout: 5_000 });
    await browserProof.reloadTavola(page);
    await openCp5Campaign();
    await waitForCondition(
      async () => (await element.locator(".play-ui .dock").getAttribute("data-reader-ready")) === "true",
      15_000,
      "reader ready after reload",
    );
    await element.evaluate(
      () =>
        new Promise((r) => {
          requestAnimationFrame(() => requestAnimationFrame(r));
        }),
    );
    assert.equal(await card.count(), 0, "dismissed card never reappears on reload for same head");

    await element.locator('[data-testid="story-so-far-button"]').click();
    await element.locator('[data-testid="find-input"]').fill("Corwin");
    await element.locator('[data-testid="find-empty"]').waitFor({ state: "visible", timeout: 10_000 });
    await element.locator('[data-testid="find-clear"]').click();
    await page.keyboard.press("Escape");
    await element.locator('[data-testid="play-drawer"]').waitFor({ state: "detached", timeout: 10_000 });

    // Unread-return sign acceptance after the Welcome back sequence, on a
    // fresh remount (this reload remounted Play, so the in-memory arrival
    // marker is gone): the unread latest Turn still offers New turn once the
    // reader moves to an older position with real wheel input. A visible
    // target needs no sign, so first confirm no sign while the framed first
    // line is on screen, then scroll up, assert the amber New turn sign,
    // activate it, and verify the new Turn's first line is the destination
    // and the sign disappears.
    {
      const sign = element.locator('[data-testid="story-sign"]');
      const framedFirstLineVisible = await element.evaluate((host, turnIdValue) => {
        const root = host.shadowRoot;
        const sc = root?.querySelector('[data-testid="story-scroll"]');
        const art = root?.querySelector(`article[data-turn-id="${turnIdValue}"]`);
        if (!sc || !art) return null;
        const sr = sc.getBoundingClientRect();
        const ar = art.getBoundingClientRect();
        return ar.height > 0 && ar.top >= sr.top - 1 && ar.top < sr.bottom - 40;
      }, unreadTurnId);
      if (framedFirstLineVisible === true) {
        assert.equal(await sign.count(), 0, "no New turn sign while the unread target first line is visible");
      }
      const storyScrollerTopBefore = await readStoryScrollTop();
      await wheelStory(-360, 6);
      assert.ok(
        (await readStoryScrollTop()) < storyScrollerTopBefore - 200,
        "real wheel input moved the story scroller to an older reading position",
      );
      await waitForCondition(
        async () => {
          if ((await sign.count()) === 0) return false;
          return ((await sign.textContent()) ?? "").includes("New turn");
        },
        10_000,
        "rereading an older position after remount shows the New turn sign",
      );
      assert.equal(
        await sign.getAttribute("data-sign-kind"),
        "new-turn",
        "unread return sign is the new-turn kind",
      );
      const signClass = (await sign.getAttribute("class")) ?? "";
      assert.ok(signClass.includes("is-amber"), `New turn sign is amber: ${signClass}`);
      await capture("cp5-return-unread-sign-new-turn-1440.png", ['[data-testid="story-sign"]']);
      await sign.click();
      await waitForCondition(
        async () => (await element.locator('[data-testid="story-sign"]').count()) === 0,
        10_000,
        "New turn sign clears once the arrived Turn first line is the destination",
      );
      // The destination rule is the product's own: the arrived Turn's first
      // line is inside the scroller viewport above the bottom fade (the same
      // rule that clears the sign). A short head article clamps at the page
      // end, so the first line can rest mid-viewport; that is still the
      // destination.
      const firstLineVisibleNow = () =>
        element.evaluate((host, turnIdValue) => {
          const root = host.shadowRoot;
          const sc = root?.querySelector('[data-testid="story-scroll"]');
          const art = root?.querySelector(`article[data-turn-id="${turnIdValue}"]`);
          if (!sc || !art) return null;
          const sr = sc.getBoundingClientRect();
          const ar = art.getBoundingClientRect();
          return {
            visible: ar.height > 0 && ar.top >= sr.top - 1 && ar.top < sr.bottom - 40,
            delta: Math.round(ar.top - sr.top),
            scrollerHeight: Math.round(sr.height),
            artHeight: Math.round(ar.height),
          };
        }, unreadTurnId);
      await waitForCondition(
        async () => (await firstLineVisibleNow())?.visible === true,
        10_000,
        `New turn activation brings the arrived Turn first line into view: ${JSON.stringify(await firstLineVisibleNow())}`,
      );
      const destinationGeometry = await firstLineVisibleNow();
      assert.ok(
        destinationGeometry?.visible === true,
        `New turn destination shows the arrived first line: ${JSON.stringify(destinationGeometry)}`,
      );
    }

    // --- Send-then-Find jump while the Narrator is held ---
    // A followed send, then a deliberate Find jump to an older Turn while the
    // Narrator is held: the jump cancels following, and when the held Turn
    // commits the reader stays at the chosen older target instead of being
    // pulled to the new Turn. A second send while parked above the story end
    // is unfollowed and never moves the reader, while waiting and at arrival.
    //
    // Wrapped in ctx.phase so a failure here captures the reader-return-main
    // page DOM, geometry, and trace before the step finally closes the
    // context. Step-level capture runs after the finally and sees a closed
    // context.
    await ctx.phase(
      "send-follow-find",
      "Followed send waiting status, Find jump while held, and unfollowed send",
      async () => {
        // Geometry proof that the reader is at the story end and the send is
        // follow-eligible. Uses real DOM measurements, not synthetic scroll
        // state, so the followed-send case proves the real-user path.
        const followEligibilityGeometry = () =>
          element.evaluate((host) => {
            const root = host.shadowRoot;
            const sc = root?.querySelector('[data-testid="story-scroll"]');
            if (!sc) return null;
            const articles = sc.querySelectorAll("article[data-turn-id]");
            const last = articles[articles.length - 1];
            const sr = sc.getBoundingClientRect();
            const lr = last ? last.getBoundingClientRect() : null;
            return {
              distFromBottom: Math.round(sc.scrollHeight - sc.scrollTop - sc.clientHeight),
              scrollTop: Math.round(sc.scrollTop),
              scrollHeight: Math.round(sc.scrollHeight),
              clientHeight: Math.round(sc.clientHeight),
              storyEndBottomPx: lr ? Math.round(lr.bottom - sr.top) : null,
            };
          });
        const knownCallKinds = [
          "pitch",
          "plan",
          "replan",
          "decision",
          "narrator",
          "records",
          "guided",
          "speaker",
        ];
        const callsBeforeSection = provider.totalCalls();

        // Pick the Find target: the newest read Turn whose article renders on
        // the live page but is not the latest Turn, with a recap phrase from
        // Story so far.
        await element.locator('[data-testid="story-so-far-button"]').click();
        await element
          .locator('[data-testid="story-so-far-panel"]')
          .waitFor({ state: "visible", timeout: 10_000 });
        const findTarget = await element.evaluate((host) => {
          const root = host.shadowRoot;
          const sc = root?.querySelector('[data-testid="story-scroll"]');
          if (!sc) return null;
          const articles = Array.from(sc.querySelectorAll("article[data-turn-id]"));
          if (articles.length < 2) return null;
          const lastId = articles[articles.length - 1].getAttribute("data-turn-id");
          const readRecaps = new Map();
          for (const row of root.querySelectorAll('[data-testid="story-so-far-recap"][data-read="true"]')) {
            const id = row.getAttribute("data-turn-id");
            const text = row.querySelector(".recap-text")?.textContent ?? "";
            if (id && text.trim()) readRecaps.set(id, text.trim());
          }
          for (let i = articles.length - 2; i >= 0; i -= 1) {
            const id = articles[i].getAttribute("data-turn-id");
            if (id && id !== lastId && readRecaps.has(id)) {
              const recap = readRecaps.get(id);
              return { turnId: id, phrase: recap.split(/\s+/u).slice(0, 6).join(" ") };
            }
          }
          return null;
        });
        assert.ok(findTarget?.turnId, "a read older Turn on the live page is available as the Find target");
        await page.keyboard.press("Escape");
        await element.locator('[data-testid="play-drawer"]').waitFor({ state: "detached", timeout: 10_000 });

        // 1. Followed send at a recorded NONZERO near-bottom position with the
        // Narrator held. Real wheel input stops inside the product's supported
        // follow-eligible range (distFromBottom <= 90) but not at the last
        // pixel: a player wheels close to the end, then sends. Synthetic
        // scrollTop writes do not prove the real-user follow path. Settle
        // waits between wheels keep every measurement a settled position, and
        // the pre-send geometry is asserted from actual DOM measurements.
        for (let attempt = 0; attempt < 30; attempt += 1) {
          const g = await followEligibilityGeometry();
          if (g && g.distFromBottom <= 400) break;
          await wheelStory(600, 1);
        }
        await browserProof.waitForScrollSettled(page);
        let eligibility = null;
        for (let attempt = 0; attempt < 80; attempt += 1) {
          eligibility = await followEligibilityGeometry();
          if (!eligibility) break;
          const d = eligibility.distFromBottom;
          if (d >= 40 && d <= 85) break;
          if (d > 85) {
            await wheelStory(Math.min(40, d - 85), 1);
          } else {
            await wheelStory(-Math.min(10, 40 - d), 1);
          }
          await browserProof.waitForScrollSettled(page);
        }
        assert.ok(
          eligibility && eligibility.distFromBottom >= 40 && eligibility.distFromBottom <= 85,
          `reader at a recorded nonzero near-bottom position for the followed send: ${JSON.stringify(eligibility)}`,
        );
        await browserProof.waitForScrollSettled(page);
        custom.prose = "The lamp gutters low. Above the reading desk, a floorboard creaks.";
        custom.records = makeCustomRecords({
          recap: "You waited under the guttering lamp at the archive desk.",
          location: "Archive Reading Desk",
          present: ["player"],
        });
        custom.enabled = true;
        provider.holdNarratorCalls();
        const callsBeforeHeldSend = provider.totalCalls();
        await element
          .locator('[data-testid="composer-text"]')
          .fill("Wait under the lamp and listen for footsteps.");
        const heldSendPromise = page.waitForResponse(
          (candidate) =>
            candidate.request().method() === "POST" &&
            /\/api\/tavola\/campaigns\/[^/]+\/turns$/u.test(new URL(candidate.url()).pathname),
          { timeout: 30_000 },
        );
        void heldSendPromise.catch(() => undefined);
        await element.locator('[data-testid="composer-send"]').click();
        const heldSendResp = await heldSendPromise;
        assert.equal(heldSendResp.status(), 202);
        const heldTurnId = (await heldSendResp.json()).turnId;
        assert.ok(heldTurnId);
        await waitForCondition(
          () =>
            provider
              .callsSince(callsBeforeHeldSend)
              .some((call) => call.callKind === "narrator" && call.outcome === "pending"),
          15_000,
          "Narrator reply held for the followed send",
        );

        // 2. The followed waiting status is fully above the 30px dock fade and
        // focus moved to the story, never the text box. The geometry sample
        // carries full scroll state so a failure record identifies whether the
        // block was absent, hidden, zero-sized, offscreen, or mid-scroll.
        let lastWaitingGeometry = null;
        const waitingGeometry = () =>
          element.evaluate((host) => {
            const root = host.shadowRoot;
            const sc = root?.querySelector('[data-testid="story-scroll"]');
            const block = root?.querySelector('[data-testid="act-running"]');
            const dock = root?.querySelector(".play-ui .dock");
            if (!sc || !dock) return null;
            const sr = sc.getBoundingClientRect();
            const dr = dock.getBoundingClientRect();
            const br = block ? block.getBoundingClientRect() : null;
            const blockStyle = block ? getComputedStyle(block) : null;
            return {
              blockPresent: block !== null,
              blockTop: br ? Math.round(br.top - sr.top) : null,
              blockBottom: br ? Math.round(br.bottom - sr.top) : null,
              blockWidth: br ? Math.round(br.width) : null,
              blockHeight: br ? Math.round(br.height) : null,
              fadeTop: Math.round(dr.top - 30 - sr.top),
              scrollerHeight: Math.round(sr.height),
              scrollTop: Math.round(sc.scrollTop),
              scrollHeight: Math.round(sc.scrollHeight),
              clientHeight: Math.round(sc.clientHeight),
              distFromBottom: Math.round(sc.scrollHeight - sc.scrollTop - sc.clientHeight),
              blockVisible: blockStyle
                ? blockStyle.display !== "none" && blockStyle.visibility !== "hidden"
                : false,
              activeTestId: root.activeElement?.getAttribute?.("data-testid") ?? null,
            };
          });
        const sampleWaitingGeometry = async () => {
          const g = await waitingGeometry();
          if (g) lastWaitingGeometry = g;
          return g;
        };
        await waitForCondition(
          async () => waitingBlockAboveFade(await sampleWaitingGeometry()),
          10_000,
          "followed waiting status scrolls fully above the dock fade",
        ).catch((error) => {
          throw new Error(`${error.message}; last geometry: ${JSON.stringify(lastWaitingGeometry)}`, {
            cause: error,
          });
        });
        const settledGeometry = await sampleWaitingGeometry();
        assert.ok(
          waitingBlockAboveFade(settledGeometry),
          `waiting status visible, positively sized, and fully above the fade: ${JSON.stringify(settledGeometry)}`,
        );
        assert.equal(
          settledGeometry.activeTestId,
          "story-scroll",
          "a followed send moves focus to the story, never the text box",
        );

        // 3. Deliberate Find jump to the older target while the Narrator is held.
        const scrollTopBeforeFind = await readStoryScrollTop();
        await element.locator('[data-testid="story-so-far-button"]').click();
        await element
          .locator('[data-testid="story-so-far-panel"]')
          .waitFor({ state: "visible", timeout: 10_000 });
        await element.locator('[data-testid="find-input"]').fill(findTarget.phrase);
        await waitForCondition(
          async () =>
            (await element
              .locator(`[data-testid="find-result"][data-turn-id="${findTarget.turnId}"]`)
              .count()) > 0,
          10_000,
          "Find returns the older target Turn while the Narrator is held",
        );
        const callsBeforeFindJump = provider.totalCalls();
        await element
          .locator(`[data-testid="find-result"][data-turn-id="${findTarget.turnId}"]`)
          .first()
          .click();
        await element.locator('[data-testid="play-drawer"]').waitFor({ state: "detached", timeout: 10_000 });
        await waitForCondition(
          async () => {
            const box = await element.evaluate((host, turnIdValue) => {
              const root = host.shadowRoot;
              const sc = root?.querySelector('[data-testid="story-scroll"]');
              const art = root?.querySelector(`article[data-turn-id="${turnIdValue}"]`);
              if (!sc || !art) return null;
              const sr = sc.getBoundingClientRect();
              const ar = art.getBoundingClientRect();
              return { delta: Math.round(ar.top - sr.top), height: Math.round(sr.height) };
            }, findTarget.turnId);
            return Boolean(box && box.delta >= -4 && box.delta <= box.height * 0.35);
          },
          10_000,
          "the Find jump places the older target article at the scroller top",
        );
        await assertTargetArticleInViewport(findTarget.turnId, "Find jump target during the held send");
        const scrollTopAtTarget = await readStoryScrollTop();
        assert.ok(
          scrollTopAtTarget < scrollTopBeforeFind - 100,
          `the Find jump moved the reader up to the older target (${scrollTopBeforeFind} -> ${scrollTopAtTarget})`,
        );
        assert.equal(provider.totalCalls(), callsBeforeFindJump, "the Find jump made zero model calls");

        // 4. Release the Narrator: the held Turn commits and the reader stays at
        // the chosen older target instead of being pulled to the new Turn.
        provider.releaseNarratorCalls();
        await waitForCampaignDetail(
          ctx,
          campaignId,
          (detail) => detail.progress?.headTurnId === heldTurnId && detail.progress?.inflightJobId === null,
          "held Turn committed after the Find jump",
          45_000,
        );
        custom.enabled = false;
        await element
          .locator(`article[data-turn-id="${heldTurnId}"]`)
          .waitFor({ state: "attached", timeout: 15_000 });
        await page.evaluate(
          () =>
            new Promise((r) => {
              requestAnimationFrame(() => requestAnimationFrame(r));
            }),
        );
        const scrollTopAfterCommit = await readStoryScrollTop();
        assert.ok(
          Math.abs(scrollTopAfterCommit - scrollTopAtTarget) <= 8,
          `the reader stays at the chosen older target after commit (${scrollTopAtTarget} -> ${scrollTopAfterCommit})`,
        );
        await assertTargetArticleInViewport(
          findTarget.turnId,
          "reader still at the Find target after commit",
        );
        const newTurnFirstLine = await element.evaluate((host, turnIdValue) => {
          const root = host.shadowRoot;
          const sc = root?.querySelector('[data-testid="story-scroll"]');
          const art = root?.querySelector(`article[data-turn-id="${turnIdValue}"]`);
          if (!sc || !art) return null;
          const sr = sc.getBoundingClientRect();
          const ar = art.getBoundingClientRect();
          return { visible: ar.height > 0 && ar.top >= sr.top - 1 && ar.top < sr.bottom - 40 };
        }, heldTurnId);
        assert.equal(
          newTurnFirstLine?.visible,
          false,
          "the committed Turn first line stays out of view after the Find jump",
        );

        // 5. An unfollowed send never moves the reader. Park well above the
        // story end first so the send cannot follow.
        const storyEndGeometry = () =>
          element.evaluate((host) => {
            const root = host.shadowRoot;
            const sc = root?.querySelector('[data-testid="story-scroll"]');
            if (!sc) return null;
            const articles = sc.querySelectorAll("article[data-turn-id]");
            const last = articles[articles.length - 1];
            if (!last) return null;
            const sr = sc.getBoundingClientRect();
            const lr = last.getBoundingClientRect();
            return {
              distFromBottom: Math.round(sc.scrollHeight - sc.scrollTop - sc.clientHeight),
              storyEndBelowViewport: lr.bottom - sr.top > sr.height,
            };
          });
        for (let attempt = 0; attempt < 12; attempt += 1) {
          const g = await storyEndGeometry();
          if (g && g.distFromBottom > 200 && g.storyEndBelowViewport) break;
          await wheelStory(-360, 1);
        }
        const parked = await storyEndGeometry();
        assert.ok(
          parked && parked.distFromBottom > 200 && parked.storyEndBelowViewport,
          `reader parked above the story end for the unfollowed send: ${JSON.stringify(parked)}`,
        );
        custom.prose = "Floorboards creak once more, then the archive settles into silence.";
        custom.records = makeCustomRecords({
          recap: "You listened to the creaking floorboards above the archive desk.",
          location: "Archive Reading Desk",
          present: ["player"],
        });
        custom.enabled = true;
        provider.holdNarratorCalls();
        const callsBeforeUnfollowedSend = provider.totalCalls();
        const scrollTopBeforeUnfollowed = await readStoryScrollTop();
        await element
          .locator('[data-testid="composer-text"]')
          .fill("Keep listening to the floorboards above the desk.");
        const unfollowedSendPromise = page.waitForResponse(
          (candidate) =>
            candidate.request().method() === "POST" &&
            /\/api\/tavola\/campaigns\/[^/]+\/turns$/u.test(new URL(candidate.url()).pathname),
          { timeout: 30_000 },
        );
        void unfollowedSendPromise.catch(() => undefined);
        await element.locator('[data-testid="composer-send"]').click();
        const unfollowedResp = await unfollowedSendPromise;
        assert.equal(unfollowedResp.status(), 202);
        const unfollowedTurnId = (await unfollowedResp.json()).turnId;
        assert.ok(unfollowedTurnId);
        await waitForCondition(
          () =>
            provider
              .callsSince(callsBeforeUnfollowedSend)
              .some((call) => call.callKind === "narrator" && call.outcome === "pending"),
          15_000,
          "Narrator reply held for the unfollowed send",
        );
        await browserProof.waitForScrollSettled(page);
        const scrollTopDuringUnfollowed = await readStoryScrollTop();
        assert.ok(
          Math.abs(scrollTopDuringUnfollowed - scrollTopBeforeUnfollowed) <= 8,
          `an unfollowed send does not move the reader while waiting (${scrollTopBeforeUnfollowed} -> ${scrollTopDuringUnfollowed})`,
        );
        provider.releaseNarratorCalls();
        await waitForCampaignDetail(
          ctx,
          campaignId,
          (detail) =>
            detail.progress?.headTurnId === unfollowedTurnId && detail.progress?.inflightJobId === null,
          "unfollowed Turn committed",
          45_000,
        );
        custom.enabled = false;
        await element
          .locator(`article[data-turn-id="${unfollowedTurnId}"]`)
          .waitFor({ state: "attached", timeout: 15_000 });
        await page.evaluate(
          () =>
            new Promise((r) => {
              requestAnimationFrame(() => requestAnimationFrame(r));
            }),
        );
        const scrollTopAfterUnfollowed = await readStoryScrollTop();
        assert.ok(
          Math.abs(scrollTopAfterUnfollowed - scrollTopBeforeUnfollowed) <= 8,
          `an unfollowed send arrival does not move the reader (${scrollTopBeforeUnfollowed} -> ${scrollTopAfterUnfollowed})`,
        );

        // 6. Absolute-bottom control: the same followed-send waiting proof from
        // the absolute story end (distFromBottom <= 1), guarding the original
        // coverage while the nonzero case above guards the near-bottom range.
        // The post-loop assertion states the loop's actual exit condition.
        for (let attempt = 0; attempt < 30; attempt += 1) {
          const g = await followEligibilityGeometry();
          if (g && g.distFromBottom <= 1) break;
          await wheelStory(600, 1);
        }
        await browserProof.waitForScrollSettled(page);
        const controlEligibility = await followEligibilityGeometry();
        assert.ok(
          controlEligibility && controlEligibility.distFromBottom <= 1,
          `reader at the absolute story end for the control send: ${JSON.stringify(controlEligibility)}`,
        );
        custom.prose = "The archive settles; one last floorboard answers the lamp.";
        custom.records = makeCustomRecords({
          recap: "You listened to the last floorboard answer the lamp.",
          location: "Archive Reading Desk",
          present: ["player"],
        });
        custom.enabled = true;
        provider.holdNarratorCalls();
        const callsBeforeControlSend = provider.totalCalls();
        await element
          .locator('[data-testid="composer-text"]')
          .fill("Listen to the last floorboard answer the lamp.");
        const controlSendPromise = page.waitForResponse(
          (candidate) =>
            candidate.request().method() === "POST" &&
            /\/api\/tavola\/campaigns\/[^/]+\/turns$/u.test(new URL(candidate.url()).pathname),
          { timeout: 30_000 },
        );
        void controlSendPromise.catch(() => undefined);
        await element.locator('[data-testid="composer-send"]').click();
        const controlSendResp = await controlSendPromise;
        assert.equal(controlSendResp.status(), 202);
        const controlTurnId = (await controlSendResp.json()).turnId;
        assert.ok(controlTurnId);
        await waitForCondition(
          () =>
            provider
              .callsSince(callsBeforeControlSend)
              .some((call) => call.callKind === "narrator" && call.outcome === "pending"),
          15_000,
          "Narrator reply held for the absolute-bottom control send",
        );
        await waitForCondition(
          async () => waitingBlockAboveFade(await sampleWaitingGeometry()),
          10_000,
          "absolute-bottom control waiting status scrolls fully above the dock fade",
        ).catch((error) => {
          throw new Error(`${error.message}; last geometry: ${JSON.stringify(lastWaitingGeometry)}`, {
            cause: error,
          });
        });
        const controlSettledGeometry = await sampleWaitingGeometry();
        assert.ok(
          waitingBlockAboveFade(controlSettledGeometry),
          `absolute-bottom control waiting status visible, positively sized, and fully above the fade: ${JSON.stringify(controlSettledGeometry)}`,
        );
        assert.equal(
          controlSettledGeometry.activeTestId,
          "story-scroll",
          "the absolute-bottom control followed send moves focus to the story",
        );
        provider.releaseNarratorCalls();
        await waitForCampaignDetail(
          ctx,
          campaignId,
          (detail) =>
            detail.progress?.headTurnId === controlTurnId && detail.progress?.inflightJobId === null,
          "absolute-bottom control Turn committed",
          45_000,
        );
        custom.enabled = false;
        await element
          .locator(`article[data-turn-id="${controlTurnId}"]`)
          .waitFor({ state: "attached", timeout: 15_000 });

        // 7. Sustained real upward gesture during a followed wait cancels the
        // follow (real-input safety regression). The waiting status/timer can
        // change the scroller size on consecutive frames; layout-only size
        // changes must never cancel, but explicit fresh real input takes
        // precedence over size-change suppression, so a sustained upward wheel
        // still cancels within a few input frames and the reader is never
        // pulled back through subsequent frames, the elapsed-timer update, or
        // the arrival. Size signatures are recorded before and after the
        // gesture as supplementary evidence.
        for (let attempt = 0; attempt < 30; attempt += 1) {
          const g = await followEligibilityGeometry();
          if (g && g.distFromBottom <= 1) break;
          await wheelStory(600, 1);
        }
        await browserProof.waitForScrollSettled(page);
        const gestureEligibility = await followEligibilityGeometry();
        assert.ok(
          gestureEligibility && gestureEligibility.distFromBottom <= 1,
          `reader at the story end for the gesture-cancel send: ${JSON.stringify(gestureEligibility)}`,
        );
        custom.prose = "The lamp steadies; the archive holds its breath.";
        custom.records = makeCustomRecords({
          recap: "You held the lamp steady while the archive waited.",
          location: "Archive Reading Desk",
          present: ["player"],
        });
        custom.enabled = true;
        provider.holdNarratorCalls();
        const callsBeforeGestureSend = provider.totalCalls();
        await element
          .locator('[data-testid="composer-text"]')
          .fill("Hold the lamp steady and wait for the archive to answer.");
        const gestureSendPromise = page.waitForResponse(
          (candidate) =>
            candidate.request().method() === "POST" &&
            /\/api\/tavola\/campaigns\/[^/]+\/turns$/u.test(new URL(candidate.url()).pathname),
          { timeout: 30_000 },
        );
        void gestureSendPromise.catch(() => undefined);
        await element.locator('[data-testid="composer-send"]').click();
        const gestureSendResp = await gestureSendPromise;
        assert.equal(gestureSendResp.status(), 202);
        const gestureTurnId = (await gestureSendResp.json()).turnId;
        assert.ok(gestureTurnId);
        await waitForCondition(
          () =>
            provider
              .callsSince(callsBeforeGestureSend)
              .some((call) => call.callKind === "narrator" && call.outcome === "pending"),
          15_000,
          "Narrator reply held for the gesture-cancel send",
        );
        await waitForCondition(
          async () => waitingBlockAboveFade(await sampleWaitingGeometry()),
          10_000,
          "gesture-cancel waiting status scrolls fully above the dock fade",
        ).catch((error) => {
          throw new Error(`${error.message}; last geometry: ${JSON.stringify(lastWaitingGeometry)}`, {
            cause: error,
          });
        });
        const gestureSettledGeometry = await sampleWaitingGeometry();
        assert.ok(
          waitingBlockAboveFade(gestureSettledGeometry),
          `gesture-cancel waiting status visible, positively sized, and fully above the fade: ${JSON.stringify(gestureSettledGeometry)}`,
        );
        assert.equal(
          gestureSettledGeometry.activeTestId,
          "story-scroll",
          "the gesture-cancel followed send moves focus to the story",
        );

        // Sustained real upward wheel while the Narrator is held and the
        // waiting elapsed timer runs. Record the full geometry (scrollTop,
        // distFromBottom, clientHeight, scrollHeight) before and after.
        const elapsedBefore = await element.locator('[data-testid="act-elapsed"]').textContent();
        const preGestureGeometry = await sampleWaitingGeometry();
        for (let i = 0; i < 6; i += 1) {
          await wheelStory(-150, 1);
        }
        const postGestureGeometry = await sampleWaitingGeometry();
        assert.ok(
          preGestureGeometry && postGestureGeometry,
          "geometry sampled around the sustained upward wheel",
        );
        assert.ok(
          postGestureGeometry.scrollTop < preGestureGeometry.scrollTop - 40,
          `the sustained real upward wheel moved the reader up: ${JSON.stringify({ before: preGestureGeometry, after: postGestureGeometry })}`,
        );

        // No pull-back within the next animation frames: sample the position
        // across five frames right after the input (condition sampling, no
        // fixed sleeps).
        const frameSamples = await element.evaluate(
          (host) =>
            new Promise((resolve) => {
              const sc = host.shadowRoot?.querySelector('[data-testid="story-scroll"]');
              if (!sc) {
                resolve(null);
                return;
              }
              const samples = [];
              let count = 0;
              const tick = () => {
                samples.push(Math.round(sc.scrollTop));
                count += 1;
                if (count >= 5) resolve(samples);
                else requestAnimationFrame(tick);
              };
              requestAnimationFrame(tick);
            }),
        );
        assert.ok(
          frameSamples && frameSamples.every((top) => top <= postGestureGeometry.scrollTop + 8),
          `no pull-back across five animation frames after the upward wheel: ${JSON.stringify({ post: postGestureGeometry.scrollTop, frameSamples })}`,
        );

        // The wait continues: condition-wait for a real elapsed-timer update,
        // then assert the reader still rests at the player's upward position
        // (a still-active follow would pull back through the timer update).
        await waitForCondition(
          async () => (await element.locator('[data-testid="act-elapsed"]').textContent()) !== elapsedBefore,
          15_000,
          "the waiting elapsed timer updates while the reader rests at the upward position",
        );
        const elapsedAfterTimer = await element.locator('[data-testid="act-elapsed"]').textContent();
        const afterTimerGeometry = await sampleWaitingGeometry();
        assert.ok(
          afterTimerGeometry.scrollTop <= postGestureGeometry.scrollTop + 8,
          `no pull-back through the elapsed-timer update; size signatures before/after/timer: ${JSON.stringify({ before: { scrollTop: preGestureGeometry.scrollTop, distFromBottom: preGestureGeometry.distFromBottom, clientHeight: preGestureGeometry.clientHeight, scrollHeight: preGestureGeometry.scrollHeight }, after: { scrollTop: postGestureGeometry.scrollTop, distFromBottom: postGestureGeometry.distFromBottom, clientHeight: postGestureGeometry.clientHeight, scrollHeight: postGestureGeometry.scrollHeight }, afterTimer: { scrollTop: afterTimerGeometry.scrollTop, distFromBottom: afterTimerGeometry.distFromBottom, clientHeight: afterTimerGeometry.clientHeight, scrollHeight: afterTimerGeometry.scrollHeight } })}`,
        );

        // The decisive cancellation proof: release the Narrator and assert the
        // arrival does not move the reader. A swallowed gesture would leave
        // the follow active and the ordinary-send arrival would frame the new
        // Turn, pulling the reader down to it.
        provider.releaseNarratorCalls();
        await waitForCampaignDetail(
          ctx,
          campaignId,
          (detail) =>
            detail.progress?.headTurnId === gestureTurnId && detail.progress?.inflightJobId === null,
          "gesture-cancel Turn committed",
          45_000,
        );
        custom.enabled = false;
        await element
          .locator(`article[data-turn-id="${gestureTurnId}"]`)
          .waitFor({ state: "attached", timeout: 15_000 });
        const afterArrivalGeometry = await sampleWaitingGeometry();
        assert.ok(
          afterArrivalGeometry.scrollTop <= postGestureGeometry.scrollTop + 8,
          `the cancelled follow arrival does not pull the reader back to the new Turn: ${JSON.stringify({ post: postGestureGeometry.scrollTop, afterArrival: afterArrivalGeometry.scrollTop, distFromBottom: afterArrivalGeometry.distFromBottom })}`,
        );
        // Persist the full sustained-upward evidence (pre/post scrollTop,
        // distFromBottom, size signatures, per-frame samples, timer update,
        // arrival) so the run record carries the geometry, not only the
        // required-assertion outcome.
        writeFileSync(
          path.join(ctx.evidenceDir, "cp5-send-follow-gesture-cancel-geometry.json"),
          JSON.stringify(
            {
              eligibility: gestureEligibility,
              settled: gestureSettledGeometry,
              elapsedBefore,
              elapsedAfterTimer,
              preGesture: preGestureGeometry,
              postGesture: postGestureGeometry,
              frameSamples,
              afterTimer: afterTimerGeometry,
              afterArrival: afterArrivalGeometry,
            },
            null,
            2,
          ),
        );
        ctx.assertions?.record("reader_return.gesture_cancel", "pass");

        // Zero unexpected model calls across the whole section.
        const sectionCalls = provider.callsSince(callsBeforeSection);
        assert.deepEqual(
          sectionCalls.filter((call) => !knownCallKinds.includes(call.callKind)),
          [],
          "every model call in the send-follow section has an expected kind",
        );
        assert.equal(
          sectionCalls.filter((call) => call.callKind === "narrator").length,
          4,
          "exactly the four held Narrator calls ran in the section",
        );
        ctx.assertions?.record("reader_return.find_jump", "pass");
      },
    );

    // Corrupt localStorage keys reload safely.
    await page.evaluate((cid) => {
      localStorage.setItem(`tavola:read:v1:${cid}`, "{corrupt-read");
      localStorage.setItem(`tavola:drafts:v1:${cid}`, "[corrupt-drafts");
      localStorage.setItem(`tavola:visit:v1:${cid}`, "not-json");
      localStorage.setItem("tavola:instant-reveals:v1", "{corrupt-instant");
    }, campaignId);
    await browserProof.reloadTavola(page);
    await browserProof.waitForTavolaScreen(page);
    await openCp5Campaign();
    await ensurePlayForCampaign();

    // --- Drafts: pagehide flush, reload, browser restart, per-line isolation ---
    const mainLineId = (await readCampaignDetail(ctx, campaignId)).progress?.activeLineId;
    assert.ok(mainLineId);
    const mainDraftText = "Draft for Main line at the archive desk";
    await element.locator('[data-testid="composer-text"]').fill(mainDraftText);

    await page.evaluate((cid) => {
      window.addEventListener("pagehide", () => {
        sessionStorage.setItem(
          "cp5-pagehide-draft-snapshot",
          localStorage.getItem(`tavola:drafts:v1:${cid}`) ?? "MISSING",
        );
      });
    }, campaignId);
    await page.reload({ waitUntil: "domcontentloaded", timeout: 60_000 });
    await browserProof.ensureTavolaOpen(page);
    const pagehideSnapshot = await page.evaluate(() => sessionStorage.getItem("cp5-pagehide-draft-snapshot"));
    assert.ok(pagehideSnapshot && pagehideSnapshot !== "MISSING");
    assert.ok(
      pagehideSnapshot.includes(mainDraftText),
      "draft is persisted in localStorage when pagehide fires",
    );

    await browserProof.waitForTavolaScreen(page);
    await ensurePlayForCampaign();
    await waitForCondition(
      async () => (await element.locator('[data-testid="composer-text"]').inputValue()) === mainDraftText,
      10_000,
      "draft restored after full reload",
    );

    // Read current head so restart card is driven by restart-with-draft, not unread latest.
    await scrollStoryTo("bottom");
    const headBeforeRestart = (await readCampaignDetail(ctx, campaignId)).progress?.headTurnId;
    await waitForCondition(
      async () => (await readMarkFromStorage(mainLineId))?.turnId === headBeforeRestart,
      10_000,
      "current head marked read before restart-with-draft check",
    );
    // The due record seeded on the earlier unread Turn now appears on the rail
    // Due line because the stream reached and read past that Turn.
    await waitForCondition(
      async () => {
        const dueText =
          ((await element
            .locator('[data-testid="rail-due-line"]')
            .textContent()
            .catch(() => "")) ??
            "") ||
          "";
        return dueText.includes(UNREAD_PERSON) && dueText.includes("glasshouse ledger receipt");
      },
      10_000,
      "rail Due line shows the seeded due record once the carrying Turn is read",
    );

    // Browser restart: clear sessionStorage after pagehide handlers run (localStorage kept).
    await page.evaluate(() => {
      window.addEventListener("pagehide", () => sessionStorage.clear());
    });
    await page.reload({ waitUntil: "domcontentloaded", timeout: 60_000 });
    await browserProof.ensureTavolaOpen(page);
    await browserProof.waitForTavolaScreen(page);
    await openCp5Campaign();
    await card.waitFor({ state: "visible", timeout: 15_000 });
    await element.locator('[data-testid="welcome-back-draft"]').waitFor({ state: "visible" });
    assert.ok(
      ((await element.locator('[data-testid="welcome-back-draft"]').textContent()) ?? "").includes(
        mainDraftText,
      ),
    );
    assert.equal(
      ((await card.textContent()) ?? "").includes("New turn"),
      false,
      "read latest Turn shows no New turn block on restart-with-draft card",
    );
    await capture("cp5-welcome-back-draft-restart-1440.png", [
      '[data-testid="welcome-back-card"]',
      '[data-testid="welcome-back-draft"]',
    ]);
    await element.locator('[data-testid="welcome-back-continue-draft"]').click();
    await card.waitFor({ state: "detached", timeout: 5_000 });
    assert.equal(await element.locator('[data-testid="composer-text"]').inputValue(), mainDraftText);
    await waitForCondition(
      async () =>
        (await element.evaluate((host) => host.shadowRoot?.activeElement?.getAttribute("data-testid"))) ===
        "composer-text",
      5_000,
      "Continue draft focuses composer",
    );

    // Touch Continue draft (item 4 focus site): in a real hasTouch phone
    // context, the browser-restart draft fixture opens the bar to p = 1 and
    // focuses the Say/Do group — never the textarea — with the draft kept.
    // Desktop keeps the textarea focus asserted above.
    {
      const touchContext = await ctx.browser.newContext({
        viewport: { width: 390, height: 700 },
        hasTouch: true,
        serviceWorkers: "block",
      });
      try {
        const touchPage = await touchContext.newPage();
        const touchEntry = ctx.browserRegistry.register(touchContext, touchPage, "reader-return-touch");
        await ctx.browserRegistry.startTracing(touchEntry);
        const touchElement = touchPage.locator("marinara-capability-tavola").first();
        const touchDraftText = "Touch draft kept through Continue draft";
        // The Engine mobile shell opens its chat sidebar as an overlay that
        // covers the home tabs, and pointer clicks are hit-tested against it.
        // Open Tavola by keyboard activation (focus + Enter), which is not
        // pointer hit-tested, then close the overlay over the Tavola view.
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
        await openActiveCampaign(touchPage, campaignId);
        await browserProof.closeMobileSidebar(touchPage);
        await waitForCondition(
          async () =>
            (await touchElement.locator(".play-ui .dock").getAttribute("data-reader-ready")) === "true",
          20_000,
          "touch context Play reader ready",
        );
        // Create a read anchor at the current head, then a draft at the head
        // slot, mirroring the desktop browser-restart draft fixture.
        await touchElement.evaluate((host) => {
          const scroller = host.shadowRoot?.querySelector('[data-testid="story-scroll"]');
          if (!scroller) throw new Error("touch story scroller missing");
          scroller.scrollTop = scroller.scrollHeight;
          scroller.dispatchEvent(new Event("scroll"));
        });
        const touchLineId = (await readCampaignDetail(ctx, campaignId)).progress?.activeLineId;
        assert.ok(touchLineId, "touch context active line id");
        const touchHeadId = (await readCampaignDetail(ctx, campaignId)).progress?.headTurnId;
        await waitForCondition(
          async () => {
            const state = await touchPage.evaluate((storageKey) => {
              const raw = window.localStorage.getItem(storageKey);
              return raw ? JSON.parse(raw) : null;
            }, `tavola:read:v1:${campaignId}`);
            return state?.lines?.[touchLineId]?.turnId === touchHeadId;
          },
          10_000,
          "touch context read anchor mark persisted at head",
        );
        await ensurePhoneComposerUsable(touchElement);
        await touchElement.locator('[data-testid="composer-text"]').fill(touchDraftText);
        await waitForCondition(
          async () =>
            (await touchElement.locator('[data-testid="composer-text"]').inputValue()) === touchDraftText,
          5_000,
          "touch draft text in composer before restart",
        );
        // Browser restart: clear sessionStorage on pagehide (localStorage kept).
        await touchPage.evaluate(() => {
          window.addEventListener("pagehide", () => sessionStorage.clear());
        });
        await touchPage.reload({ waitUntil: "domcontentloaded", timeout: 60_000 });
        await openTavolaByKeyboard();
        await browserProof.waitForTavolaScreen(touchPage);
        await browserProof.closeMobileSidebar(touchPage);
        await openActiveCampaign(touchPage, campaignId);
        await browserProof.closeMobileSidebar(touchPage);
        const touchCard = touchElement.locator('[data-testid="welcome-back-card"]');
        await touchCard.waitFor({ state: "visible", timeout: 15_000 });
        await touchElement.locator('[data-testid="welcome-back-draft"]').waitFor({ state: "visible" });
        assert.ok(
          ((await touchElement.locator('[data-testid="welcome-back-draft"]').textContent()) ?? "").includes(
            touchDraftText,
          ),
          "touch restart card shows the preserved draft",
        );
        assert.equal(
          ((await touchCard.textContent()) ?? "").includes("New turn"),
          false,
          "touch restart card shows no New turn block for a read latest Turn",
        );
        await touchElement.locator('[data-testid="welcome-back-continue-draft"]').click();
        await touchCard.waitFor({ state: "detached", timeout: 5_000 });
        await waitForCondition(
          async () =>
            (await touchElement.evaluate((host) => {
              const dock = host.shadowRoot?.querySelector(".play-ui .dock");
              return dock ? parseFloat(dock.getAttribute("data-p") ?? "0") : 0;
            })) >= 0.99,
          5_000,
          "touch Continue draft opens the bar to p = 1",
        );
        await waitForCondition(
          async () =>
            await touchElement.evaluate((host) => {
              const active = host.shadowRoot?.activeElement;
              return Boolean(active && active.classList && active.classList.contains("intent-switch"));
            }),
          5_000,
          "touch Continue draft focuses the Say/Do group",
        );
        assert.notEqual(
          await touchElement.evaluate((host) => host.shadowRoot?.activeElement?.getAttribute("data-testid")),
          "composer-text",
          "touch Continue draft never focuses the textarea",
        );
        assert.equal(
          await touchElement.locator('[data-testid="composer-text"]').inputValue(),
          touchDraftText,
          "touch Continue draft preserves the draft text",
        );
        await touchPage.screenshot({
          path: path.join(ctx.evidenceDir, "cp5-touch-continue-draft-390x700.png"),
          fullPage: false,
        });
        screenshots.push("cp5-touch-continue-draft-390x700.png");
      } finally {
        await touchContext.close().catch(() => undefined);
      }
    }

    // Create second named line sharing this head Turn via Here & Now branch form.
    await element.locator('[data-testid="here-now-bar"]').click();
    await element.locator('[data-testid="here-now-panel"]').waitFor({ state: "visible", timeout: 10_000 });
    await element.locator('[data-testid="branch-from-turn-button"]').click();
    await element.locator('[data-testid="branch-panel"]').waitFor({ state: "visible", timeout: 10_000 });
    await element.locator('[data-testid="branch-name-input"]').fill("Second Lantern Line");
    await element.locator('[data-testid="branch-start"]').click();
    await element.locator('[data-testid="play-drawer"]').waitFor({ state: "detached", timeout: 10_000 });
    await waitForCondition(
      async () =>
        ((await element.locator('[data-testid="line-chip"]').textContent()) ?? "").includes(
          "Second Lantern Line",
        ),
      15_000,
      "branched line chip shows Second Lantern Line",
    );
    await waitForCondition(
      async () => (await element.locator('[data-testid="composer-text"]').inputValue()) === "",
      10_000,
      "new line at same head starts with its own empty draft",
    );

    // Fresh line branched at an already-read head: a visible read target needs
    // no sign, so move to an older reading position with real wheel input
    // first. The sign then offers Latest turn; activating it returns to the
    // latest Turn's first line and clears the sign.
    const branchScrollTopBefore = await readStoryScrollTop();
    await wheelStory(-360, 6);
    assert.ok(
      (await readStoryScrollTop()) < branchScrollTopBefore - 200,
      "real wheel input moved the branched-line reader to an older position",
    );
    await waitForCondition(
      async () => {
        const sign = element.locator('[data-testid="story-sign"]');
        if ((await sign.count()) === 0) return false;
        return ((await sign.textContent()) ?? "").includes("Latest turn");
      },
      10_000,
      "rereading an older position on a fresh branched line shows Latest turn",
    );
    assert.equal(
      await element.locator('[data-testid="story-sign"]').getAttribute("data-sign-kind"),
      "latest",
      "branched-line reread sign is the Latest turn kind",
    );
    await element.locator('[data-testid="story-sign"]').click();
    await waitForCondition(
      async () => (await element.locator('[data-testid="story-sign"]').count()) === 0,
      10_000,
      "Latest turn sign clears once the latest first line is the destination",
    );
    // Destination rule is the product's own: the latest Turn's first line is
    // inside the scroller viewport above the bottom fade (the rule that
    // clears the sign). A short head article clamps at the page end.
    const latestFirstLineVisible = () =>
      element.evaluate((host, turnIdValue) => {
        const root = host.shadowRoot;
        const sc = root?.querySelector('[data-testid="story-scroll"]');
        const art = root?.querySelector(`article[data-turn-id="${turnIdValue}"]`);
        if (!sc || !art) return null;
        const sr = sc.getBoundingClientRect();
        const ar = art.getBoundingClientRect();
        return {
          visible: ar.height > 0 && ar.top >= sr.top - 1 && ar.top < sr.bottom - 40,
          delta: Math.round(ar.top - sr.top),
          scrollerHeight: Math.round(sr.height),
          artHeight: Math.round(ar.height),
        };
      }, headBeforeRestart);
    await waitForCondition(
      async () => (await latestFirstLineVisible())?.visible === true,
      10_000,
      `Latest turn activation brings the latest first line into view: ${JSON.stringify(await latestFirstLineVisible())}`,
    );
    await element.locator('[data-testid="story-so-far-button"]').click();
    await element
      .locator('[data-testid="story-so-far-panel"]')
      .waitFor({ state: "visible", timeout: 10_000 });
    const branchHeadRecapRow = element.locator(
      `[data-testid="story-so-far-recap"][data-turn-id="${headBeforeRestart}"]`,
    );
    await branchHeadRecapRow.waitFor({ state: "visible", timeout: 10_000 });
    assert.equal(await branchHeadRecapRow.getAttribute("data-read"), "true");
    await page.keyboard.press("Escape");
    await element.locator('[data-testid="play-drawer"]').waitFor({ state: "detached", timeout: 10_000 });

    const lineBDraft = "Draft only on Second Lantern Line";
    await element.locator('[data-testid="composer-text"]').fill(lineBDraft);
    await waitForCondition(
      async () => {
        const map = await localJson(`tavola:drafts:v1:${campaignId}`);
        return Boolean(map?.entries?.some((entry) => entry.text === lineBDraft));
      },
      10_000,
      "Line B draft persisted to localStorage",
    );
    await capture("cp5-per-line-draft-line-b-1440.png", [
      '[data-testid="line-chip"]',
      '[data-testid="composer"]',
    ]);

    const detailTwoLines = await readCampaignDetail(ctx, campaignId);
    const lineBId = detailTwoLines.progress?.activeLineId;
    assert.ok(lineBId && lineBId !== mainLineId);

    const switchLineViaUi = async (targetLineId, expectedName, expectedDraft) => {
      await element.locator('[data-testid="lines-button"]').click();
      await element.locator('[data-testid="lines-panel"]').waitFor({ state: "visible", timeout: 10_000 });
      await element.locator(`[data-testid="line-row"][data-line-id="${targetLineId}"]`).click();
      await element.locator('[data-testid="play-drawer"]').waitFor({ state: "detached", timeout: 10_000 });
      await waitForCondition(
        async () =>
          ((await element.locator('[data-testid="line-chip"]').textContent()) ?? "").includes(expectedName),
        15_000,
        `switched line chip to ${expectedName}`,
      );
      await waitForCondition(
        async () => (await element.locator('[data-testid="composer-text"]').inputValue()) === expectedDraft,
        10_000,
        `${expectedName} composer draft restored`,
      );
    };

    await switchLineViaUi(mainLineId, MAIN_LINE_NAME, mainDraftText);
    await switchLineViaUi(lineBId, "Second Lantern Line", lineBDraft);
    await switchLineViaUi(mainLineId, MAIN_LINE_NAME, mainDraftText);

    await element.locator('[data-testid="composer-text"]').fill("");
    await waitForCondition(
      async () => {
        const map = await localJson(`tavola:drafts:v1:${campaignId}`);
        return !map?.entries?.some((entry) => entry.text === mainDraftText);
      },
      10_000,
      "explicit clear removed Main line draft entry",
    );
    assert.ok(
      (await localJson(`tavola:drafts:v1:${campaignId}`)).entries.some((entry) => entry.text === lineBDraft),
    );
    await switchLineViaUi(lineBId, "Second Lantern Line", lineBDraft);
    await element.locator('[data-testid="composer-text"]').fill("");
    await switchLineViaUi(mainLineId, MAIN_LINE_NAME, "");

    // Scroll regression for the ordinary Say/Do Retry and Check again: park
    // the reader above the story end but inside the old 560px near-bottom
    // window (above the 90px follow zone), so a recovery arrival
    // misclassified as non-ordinary would still frame and move the reader.
    const parkedRetry = await parkStoryInNearBottomWindow("ordinary Retry");
    const scrollTopParkedRetry = await readStoryScrollTop();
    assert.ok(parkedRetry.distFromBottom < 560, "the parked reader is inside the old near-bottom window");

    // Switch back to Main line for Retry/Check again (mainLineId tip is lineB tip's shared head? Line B
    // and Main line still share the same tip H because we only branched without sending turns).
    // --- Retry vs Check again with drafts ---
    custom.enabled = true;
    custom.failNarratorOnce = true;
    custom.prose =
      "The retry finds the ledger room quiet and dry.\n\nMara closes the archive ledger and locks the cabinet.";
    custom.records = makeCustomRecords({
      recap: "The retry settled the archive ledger entry cleanly.",
      location: "Archive Reading Desk",
      present: ["player"],
    });

    const retryDraftText = "Draft that survives Retry until commit";
    await element.locator('[data-testid="composer-text"]').fill(retryDraftText);
    const failedStartPromise = page.waitForResponse(
      (candidate) =>
        candidate.request().method() === "POST" &&
        /\/api\/tavola\/campaigns\/[^/]+\/turns$/u.test(new URL(candidate.url()).pathname),
      { timeout: 30_000 },
    );
    void failedStartPromise.catch(() => undefined);
    await element.locator('[data-testid="composer-send"]').click();
    const failedStartResp = await failedStartPromise;
    assert.equal(failedStartResp.status(), 202);
    const failedStartBody = await failedStartResp.json();
    await element.locator('[data-testid="act-retry"]').waitFor({ state: "visible", timeout: 30_000 });
    assert.equal(await element.locator('[data-testid="act-check-again"]').count(), 0);
    assert.equal(await element.locator('[data-testid="composer-text"]').inputValue(), retryDraftText);
    assert.ok(
      (await localJson(`tavola:drafts:v1:${campaignId}`)).entries.some(
        (entry) => entry.text === retryDraftText,
      ),
      "Retry draft kept in localStorage after failure",
    );
    await capture("cp5-retry-keeps-draft-1440.png", [
      '[data-testid="act-retry"]',
      '[data-testid="composer-text"]',
    ]);
    const scrollTopAfterRetryFailure = await readStoryScrollTop();
    assert.ok(
      Math.abs(scrollTopAfterRetryFailure - scrollTopParkedRetry) <= 8,
      `the failed unfollowed send keeps the parked reader (${scrollTopParkedRetry} -> ${scrollTopAfterRetryFailure})`,
    );

    const retryStartPromise = page.waitForResponse(
      (candidate) =>
        candidate.request().method() === "POST" &&
        /\/api\/tavola\/campaigns\/[^/]+\/turns$/u.test(new URL(candidate.url()).pathname),
      { timeout: 30_000 },
    );
    void retryStartPromise.catch(() => undefined);
    // Hold the Narrator so the waiting phase is asserted before the commit.
    provider.holdNarratorCalls();
    const callsBeforeHeldRetry = provider.totalCalls();
    await element.locator('[data-testid="act-retry"]').click();
    const retryResp = await retryStartPromise;
    assert.equal(retryResp.status(), 202);
    const retryBody = await retryResp.json();
    assert.notEqual(retryBody.requestId, failedStartBody.requestId, "Retry sends a fresh request id");
    await waitForCondition(
      () =>
        provider
          .callsSince(callsBeforeHeldRetry)
          .some((call) => call.callKind === "narrator" && call.outcome === "pending"),
      15_000,
      "Narrator reply held for the ordinary Retry",
    );
    await browserProof.waitForScrollSettled(page);
    const scrollTopDuringRetry = await readStoryScrollTop();
    assert.ok(
      Math.abs(scrollTopDuringRetry - scrollTopParkedRetry) <= 8,
      `the ordinary Retry keeps the parked reader while waiting (${scrollTopParkedRetry} -> ${scrollTopDuringRetry})`,
    );
    provider.releaseNarratorCalls();
    await waitForCampaignDetail(
      ctx,
      campaignId,
      (detail) => detail.progress?.headTurnId === retryBody.turnId && detail.progress?.inflightJobId === null,
      "Retry turn committed",
      45_000,
    );
    await waitForCondition(
      async () => (await element.locator('[data-testid="composer-text"]').inputValue()) === "",
      15_000,
      "draft cleared from box once Retry turn commits",
    );
    custom.enabled = false;
    // The committed Retry Turn arrives as an ordinary unfollowed recovery:
    // the reader stays parked and the new Turn's first line stays out of view.
    await element
      .locator(`article[data-turn-id="${retryBody.turnId}"]`)
      .waitFor({ state: "attached", timeout: 15_000 });
    await page.evaluate(
      () =>
        new Promise((r) => {
          requestAnimationFrame(() => requestAnimationFrame(r));
        }),
    );
    const scrollTopAfterRetryCommit = await readStoryScrollTop();
    assert.ok(
      Math.abs(scrollTopAfterRetryCommit - scrollTopParkedRetry) <= 8,
      `the ordinary Retry arrival keeps the parked reader (${scrollTopParkedRetry} -> ${scrollTopAfterRetryCommit})`,
    );
    assert.equal(
      (await firstLineOutOfView(retryBody.turnId))?.visible,
      false,
      "the Retry Turn first line stays out of view after commit",
    );

    // Check again: real Turn commits on server while job status GET reports unverified.
    custom.prose =
      "The archive lantern flares once and settles.\n\nMara marks the ledger page with a clean brass tab.";
    custom.records = makeCustomRecords({
      recap: "The ledger page was marked with a clean brass tab at the archive.",
      location: "Archive Reading Desk",
      present: ["player"],
    });
    custom.failNarratorOnce = false;
    custom.enabled = true;

    // Park inside the same near-bottom window for the Check again regression.
    const parkedCheckAgain = await parkStoryInNearBottomWindow("ordinary Check again");
    const scrollTopParkedCheckAgain = await readStoryScrollTop();
    assert.ok(
      parkedCheckAgain.distFromBottom < 560,
      "the parked reader is inside the old near-bottom window",
    );

    const checkAgainDraft = "Draft kept through unverified Check again";
    await element.locator('[data-testid="composer-text"]').fill(checkAgainDraft);
    // Only one job can run per campaign at once. Intercept the first job status GET
    // so there is no race with the POST response resolving before polling starts.
    let interceptNextJobGet = true;
    let interceptedJobId = null;
    const jobHandler = async (route) => {
      if (!interceptNextJobGet) {
        await route.continue();
        return;
      }
      interceptNextJobGet = false;
      const url = route.request().url();
      interceptedJobId = decodeURIComponent(url.split("/api/tavola/jobs/")[1]?.split(/[?#]/u)[0] ?? "");
      const response = await route.fetch();
      const json = await response.json();
      json.status = "failed";
      json.error = {
        code: "publication_unverified",
        message: "The server could not confirm whether publication finished.",
      };
      await route.fulfill({ response, json });
    };
    await page.route(/\/api\/tavola\/jobs\/[^/?]+/, jobHandler);

    const unverifiedStartPromise = page.waitForResponse(
      (candidate) =>
        candidate.request().method() === "POST" &&
        /\/api\/tavola\/campaigns\/[^/]+\/turns$/u.test(new URL(candidate.url()).pathname),
      { timeout: 30_000 },
    );
    void unverifiedStartPromise.catch(() => undefined);
    await element.locator('[data-testid="composer-send"]').click();
    const unverifiedResp = await unverifiedStartPromise;
    assert.equal(unverifiedResp.status(), 202);
    const unverifiedBody = await unverifiedResp.json();
    assert.ok(unverifiedBody.jobId);

    await element.locator('[data-testid="act-check-again"]').waitFor({ state: "visible", timeout: 45_000 });
    custom.enabled = false;
    await page.unroute(/\/api\/tavola\/jobs\/[^/?]+/, jobHandler);
    assert.equal(interceptedJobId, unverifiedBody.jobId, "intercepted status GET belonged to this Turn job");
    assert.equal(await element.locator('[data-testid="act-retry"]').count(), 0);
    assert.equal(await element.locator('[data-testid="composer-text"]').inputValue(), checkAgainDraft);
    const scrollTopAfterUnverified = await readStoryScrollTop();
    assert.ok(
      Math.abs(scrollTopAfterUnverified - scrollTopParkedCheckAgain) <= 8,
      `the unverified send keeps the parked reader (${scrollTopParkedCheckAgain} -> ${scrollTopAfterUnverified})`,
    );
    // The unverified Turn committed on the server but the reader has not
    // loaded it: its arrival is processed only when Check again confirms.
    assert.equal(
      await element.locator(`article[data-turn-id="${unverifiedBody.turnId}"]`).count(),
      0,
      "the unverified Turn is not in the reader before Check again",
    );

    const beforeCheckDetail = await readCampaignDetail(ctx, campaignId);
    assert.equal(beforeCheckDetail.progress?.headTurnId, unverifiedBody.turnId);
    const nodesBeforeCheck = beforeCheckDetail.progress?.nodeCount;
    const callsBeforeCheckAgain = provider.totalCalls();
    const scrollTopBeforeCheckAgain = await readStoryScrollTop();

    const checkAgainReplayPromise = page.waitForResponse(
      (candidate) =>
        candidate.request().method() === "POST" &&
        /\/api\/tavola\/campaigns\/[^/]+\/turns$/u.test(new URL(candidate.url()).pathname),
      { timeout: 30_000 },
    );
    void checkAgainReplayPromise.catch(() => undefined);
    await element.locator('[data-testid="act-check-again"]').click();
    const checkAgainReplayResp = await checkAgainReplayPromise;
    assert.equal(checkAgainReplayResp.status(), 200);
    const checkAgainReqBody = checkAgainReplayResp.request().postDataJSON();
    assert.equal(checkAgainReqBody.requestId, unverifiedBody.requestId);
    await waitForCondition(
      async () => (await element.locator('[data-testid="composer-text"]').inputValue()) === "",
      15_000,
      "draft cleared after Check again confirms commit",
    );
    assert.equal(provider.totalCalls(), callsBeforeCheckAgain, "Check again made zero model calls");
    assert.equal(
      (await readCampaignDetail(ctx, campaignId)).progress?.nodeCount,
      nodesBeforeCheck,
      "Check again created no duplicate Turn",
    );
    // The confirmed Turn arrives as an ordinary unfollowed recovery: the
    // reader stays parked and the Turn's first line stays out of view.
    await element
      .locator(`article[data-turn-id="${unverifiedBody.turnId}"]`)
      .waitFor({ state: "attached", timeout: 15_000 });
    await page.evaluate(
      () =>
        new Promise((r) => {
          requestAnimationFrame(() => requestAnimationFrame(r));
        }),
    );
    const scrollTopAfterCheckAgain = await readStoryScrollTop();
    assert.ok(
      Math.abs(scrollTopAfterCheckAgain - scrollTopBeforeCheckAgain) <= 8,
      `the ordinary Check again arrival keeps the parked reader (${scrollTopBeforeCheckAgain} -> ${scrollTopAfterCheckAgain})`,
    );
    assert.equal(
      (await firstLineOutOfView(unverifiedBody.turnId))?.visible,
      false,
      "the Check again Turn first line stays out of view after commit",
    );

    // Draft through reader refresh failure and Retry of reader load on same head.
    const refreshDraft = "Draft kept through reader refresh";
    await element.locator('[data-testid="composer-text"]').fill(refreshDraft);
    await waitForCondition(
      async () => {
        const map = await localJson(`tavola:drafts:v1:${campaignId}`);
        return Boolean(map?.entries?.some((entry) => entry.text === refreshDraft));
      },
      10_000,
      "refresh draft persisted before reader fault",
    );
    let failReader = true;
    let readerHandlerCalls = 0;
    const readerRouteRe = /\/api\/tavola\/campaigns\/[^/]+\/reader(?:\?|$)/u;
    const readerHandler = async (route) => {
      readerHandlerCalls += 1;
      if (!failReader) {
        await route.continue();
        return;
      }
      await route.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({ error: "internal", message: "Temporary reader read fault." }),
      });
    };
    await page.route(readerRouteRe, readerHandler);
    await page.reload({ waitUntil: "domcontentloaded", timeout: 60_000 });
    await browserProof.ensureTavolaOpen(page);
    await browserProof.waitForTavolaScreen(page);
    if ((await element.locator('[data-testid="composer-text"]').count()) === 0) {
      await openCp5Campaign();
    }
    await waitForCondition(
      async () => (await element.locator('[data-testid="reader-retry"]').count()) > 0,
      20_000,
      `reader error Retry visible after 503 reader GET (routeCalls=${readerHandlerCalls})`,
    );
    assert.ok(readerHandlerCalls > 0, "reader fault handler intercepted reader requests");
    assert.ok(
      (await localJson(`tavola:drafts:v1:${campaignId}`)).entries.some(
        (entry) => entry.text === refreshDraft,
      ),
      "draft stays in localStorage while reader refresh fails before page loads",
    );
    failReader = false;
    await element.locator('[data-testid="reader-retry"]').first().click();
    await page.unroute(readerRouteRe, readerHandler);
    await waitForCondition(
      async () => (await element.locator(".play-ui .dock").getAttribute("data-reader-ready")) === "true",
      15_000,
      "reader recovered via reader Retry",
    );
    await element.locator('[data-testid="composer-text"]').waitFor({ state: "visible", timeout: 15_000 });
    assert.equal(await element.locator('[data-testid="composer-text"]').inputValue(), refreshDraft);
    assert.ok(
      (await localJson(`tavola:drafts:v1:${campaignId}`)).entries.some(
        (entry) => entry.text === refreshDraft,
      ),
    );
    await element.locator('[data-testid="composer-text"]').fill("");

    // --- Draft survives a no-model correction that creates a new head Turn ---
    const detailBeforeCorrDraft = await readCampaignDetail(ctx, campaignId);
    const lineIdBeforeCorr = detailBeforeCorrDraft.progress?.activeLineId ?? null;
    assert.ok(lineIdBeforeCorr);
    const headBeforeCorrDraft = detailBeforeCorrDraft.progress?.headTurnId;
    assert.ok(headBeforeCorrDraft);
    await scrollStoryTo("bottom");
    await waitForCondition(
      async () => (await readMarkFromStorage(lineIdBeforeCorr))?.turnId === headBeforeCorrDraft,
      10_000,
      "current head marked read before correction draft carry",
    );
    const corrDraftText = "Draft that rides across a no-model correction";
    await element.locator('[data-testid="composer-kind-do"]').check();
    await element.locator('[data-testid="composer-text"]').fill(corrDraftText);
    await waitForCondition(
      async () => {
        const map = await localJson(`tavola:drafts:v1:${campaignId}`);
        return Boolean(map?.entries?.some((entry) => entry.text === corrDraftText));
      },
      10_000,
      "correction draft persisted at pre-correction head slot",
    );
    await browserProof.openCampaignTab(page, "people");
    const npcCorrDetails = element.locator('[data-testid="correction-details-npc-1"]');
    await npcCorrDetails.locator("summary").click();
    const npcSummaryField = element.locator('[data-testid="correction-field-npc-1-summary"]');
    await npcSummaryField.waitFor({ state: "visible", timeout: 10_000 });
    const prevSummaryValue = await npcSummaryField.inputValue();
    await npcSummaryField.fill(`${prevSummaryValue} [draft carry proof]`);
    const corrPostPromise = page.waitForResponse(
      (candidate) =>
        candidate.request().method() === "POST" &&
        /\/api\/tavola\/campaigns\/[^/]+\/corrections$/u.test(new URL(candidate.url()).pathname),
      { timeout: 20_000 },
    );
    void corrPostPromise.catch(() => undefined);
    await element.locator('[data-testid="correction-save-npc-1"]').click();
    const corrPostResp = await corrPostPromise;
    assert.equal(corrPostResp.status(), 200, `no-model correction POST status: ${corrPostResp.status()}`);
    const corrBody = await corrPostResp.json();
    assert.equal(corrBody.status, "committed");
    const corrTurnId = corrBody.turnId;
    assert.ok(corrTurnId && corrTurnId !== headBeforeCorrDraft, "correction created a new head Turn id");
    await waitForCampaignDetail(
      ctx,
      campaignId,
      (d) => d.progress?.headTurnId === corrTurnId && d.progress?.inflightJobId === null,
      "correction head committed",
      20_000,
    );
    await browserProof.openCampaignTab(page, "play");
    await waitForCondition(
      async () => (await element.locator(".play-ui .dock").getAttribute("data-reader-ready")) === "true",
      15_000,
      "reader ready after correction head",
    );
    await waitForCondition(
      async () => (await element.locator('[data-testid="composer-text"]').inputValue()) === corrDraftText,
      10_000,
      "draft text survives in composer across no-model correction",
    );
    assert.equal(
      await element.locator('[data-testid="composer-kind-do"]').isChecked(),
      true,
      "draft kind survives across no-model correction",
    );
    await waitForCondition(
      async () => {
        const map = await localJson(`tavola:drafts:v1:${campaignId}`);
        const lineKey = lineIdBeforeCorr ?? "unlisted";
        const entries = map?.entries ?? [];
        return (
          entries.some(
            (e) => e.lineKey === lineKey && e.headTurnId === corrTurnId && e.text === corrDraftText,
          ) && !entries.some((e) => e.lineKey === lineKey && e.headTurnId === headBeforeCorrDraft)
        );
      },
      10_000,
      "stored draft moved to correction head slot and old slot removed on this line only",
    );
    assert.equal(
      (await localJson(`tavola:drafts:v1:${campaignId}`))?.entries?.some(
        (e) => e.lineKey !== lineIdBeforeCorr && e.text === corrDraftText,
      ) ?? false,
      false,
      "carried correction draft never crosses onto another line",
    );
    // Second (stacked) no-model correction: scene location change on World tab.
    // Draft must carry again to the new correction head, and Story so far, Find,
    // and Welcome back must use the corrected scene projection on base Turn id.
    const CORR_LOCATION = "Corrected Brass Lantern Hall";
    await browserProof.openCampaignTab(page, "world");
    const sceneCorrDetails = element.locator('[data-testid="correction-details-scene"]');
    await sceneCorrDetails.locator("summary").click();
    const sceneLocField = element.locator('[data-testid="correction-field-scene-location"]');
    await sceneLocField.waitFor({ state: "visible", timeout: 10_000 });
    await sceneLocField.fill(CORR_LOCATION);
    const corrPost2Promise = page.waitForResponse(
      (candidate) =>
        candidate.request().method() === "POST" &&
        /\/api\/tavola\/campaigns\/[^/]+\/corrections$/u.test(new URL(candidate.url()).pathname),
      { timeout: 20_000 },
    );
    void corrPost2Promise.catch(() => undefined);
    await element.locator('[data-testid="correction-save-scene"]').click();
    const corrPost2Resp = await corrPost2Promise;
    assert.equal(corrPost2Resp.status(), 200, `scene correction POST status: ${corrPost2Resp.status()}`);
    const corr2Body = await corrPost2Resp.json();
    const corrTurn2Id = corr2Body.turnId;
    assert.ok(corrTurn2Id && corrTurn2Id !== corrTurnId);
    await waitForCampaignDetail(
      ctx,
      campaignId,
      (d) => d.progress?.headTurnId === corrTurn2Id && d.progress?.inflightJobId === null,
      "second correction head committed",
      20_000,
    );
    await browserProof.openCampaignTab(page, "play");
    await waitForCondition(
      async () => (await element.locator(".play-ui .dock").getAttribute("data-reader-ready")) === "true",
      15_000,
      "reader ready after second correction head",
    );
    await waitForCondition(
      async () => (await element.locator('[data-testid="composer-text"]').inputValue()) === corrDraftText,
      10_000,
      "draft survives stacked second no-model correction in composer",
    );
    await waitForCondition(
      async () => {
        const entries = (await localJson(`tavola:drafts:v1:${campaignId}`))?.entries ?? [];
        const lineKey = lineIdBeforeCorr ?? "unlisted";
        return (
          entries.some(
            (e) => e.lineKey === lineKey && e.headTurnId === corrTurn2Id && e.text === corrDraftText,
          ) &&
          !entries.some(
            (e) =>
              e.lineKey === lineKey && (e.headTurnId === headBeforeCorrDraft || e.headTurnId === corrTurnId),
          )
        );
      },
      10_000,
      "stacked correction moved stored draft to newest correction head and removed older slots",
    );

    await element.locator('[data-testid="story-so-far-button"]').click();
    await element
      .locator('[data-testid="story-so-far-panel"]')
      .waitFor({ state: "visible", timeout: 10_000 });
    const baseReadRow = element.locator(
      `[data-testid="story-so-far-recap"][data-turn-id="${headBeforeCorrDraft}"]`,
    );
    await baseReadRow.waitFor({ state: "visible", timeout: 10_000 });
    assert.equal(await baseReadRow.getAttribute("data-read"), "true");
    assert.ok(
      ((await baseReadRow.locator(".recap-meta").textContent()) ?? "").includes(CORR_LOCATION),
      "Story so far row meta shows corrected location for base story Turn",
    );
    await element.locator('[data-testid="find-input"]').fill(CORR_LOCATION);
    await waitForCondition(
      async () => (await element.locator('[data-testid="find-result"]').count()) > 0,
      10_000,
      "Find matches corrected location projection on read base Turn",
    );
    assert.equal(
      (await element.locator(`[data-testid="find-result"][data-turn-id="${headBeforeCorrDraft}"]`).count()) >
        0,
      true,
      "Find result keys to base Turn id after correction",
    );
    await element.locator('[data-testid="find-clear"]').click();
    await element
      .locator('[data-testid="welcome-back-open-button"]')
      .waitFor({ state: "visible", timeout: 10_000 });
    await element.locator('[data-testid="welcome-back-open-button"]').click();
    await element.locator('[data-testid="play-drawer"]').waitFor({ state: "detached", timeout: 10_000 });
    await card.waitFor({ state: "visible", timeout: 10_000 });
    await element.locator('[data-testid="welcome-back-draft"]').waitFor({ state: "visible", timeout: 5_000 });
    assert.ok(
      ((await element.locator('[data-testid="welcome-back-draft"]').textContent()) ?? "").includes(
        corrDraftText,
      ),
      "Welcome back draft block shows carried draft after stacked corrections",
    );
    assert.equal(
      ((await element.locator("#tavola-return-title").textContent()) ?? "").trim(),
      CORR_LOCATION,
      "Welcome back card location uses corrected scene projection",
    );
    assert.equal(
      await card.getAttribute("data-anchor-turn-id"),
      headBeforeCorrDraft,
      "Welcome back anchor keeps base story Turn id after correction",
    );
    await element.locator('[data-testid="welcome-back-close"]').click();
    await card.waitFor({ state: "detached", timeout: 5_000 });
    await element.locator('[data-testid="composer-text"]').fill("");

    // Cross-tab storage event sync: a stale write from another document fires a
    // real storage event on this page, and in-memory read rows never regress.
    await element.locator('[data-testid="story-so-far-button"]').click();
    await element
      .locator('[data-testid="story-so-far-panel"]')
      .waitFor({ state: "visible", timeout: 10_000 });
    const readTrueBeforeExternal = await element
      .locator('[data-testid="story-so-far-recap"][data-read="true"]')
      .count();
    await page.evaluate(() => {
      window.__storageEventsSeen = 0;
      window.__storageEventsListener = (event) => {
        if (event.key && event.key.startsWith("tavola:read:v1:")) window.__storageEventsSeen += 1;
      };
      window.addEventListener("storage", window.__storageEventsListener);
    });
    const otherPage = await cp5Context.newPage();
    try {
      await otherPage.goto(`${ctx.engineBase}/`, { waitUntil: "domcontentloaded", timeout: 60_000 });
      await otherPage.evaluate(
        ({ cid, firstTurn }) => {
          localStorage.setItem(
            `tavola:read:v1:${cid}`,
            JSON.stringify({
              v: 1,
              lines: {
                unlisted: { turnId: firstTurn, storyPoint: 1, ids: [], chainIds: [firstTurn], updatedAt: 1 },
              },
            }),
          );
        },
        { cid: campaignId, firstTurn: headBeforeCorrDraft },
      );
      await waitForCondition(
        async () => (await page.evaluate(() => window.__storageEventsSeen ?? 0)) >= 1,
        10_000,
        "real cross-document storage event arrived on Play page",
      );
      await page.evaluate(
        () =>
          new Promise((r) => {
            requestAnimationFrame(() => requestAnimationFrame(r));
          }),
      );
      const readTrueAfterExternal = await element
        .locator('[data-testid="story-so-far-recap"][data-read="true"]')
        .count();
      assert.ok(
        readTrueAfterExternal >= readTrueBeforeExternal,
        `cross-tab stale write never regresses in-memory read rows (${readTrueBeforeExternal} -> ${readTrueAfterExternal})`,
      );
    } finally {
      await otherPage.close().catch(() => undefined);
      await page.evaluate(() => {
        if (window.__storageEventsListener) {
          window.removeEventListener("storage", window.__storageEventsListener);
        }
        delete window.__storageEventsListener;
        delete window.__storageEventsSeen;
      });
    }
    await page.keyboard.press("Escape");
    await element.locator('[data-testid="play-drawer"]').waitFor({ state: "detached", timeout: 10_000 });

    // --- Phone states at 390x700 ---
    await page.setViewportSize({ width: 390, height: 700 });
    await browserProof.waitForViewportSettled(page, 390, 700);
    await browserProof.closeMobileSidebar(page);
    await element.locator('[data-testid="story-so-far-button"]').click();
    await element.locator('[data-testid="story-so-far-panel"]').waitFor({ state: "visible" });
    await element.locator('[data-testid="find-input"]').fill("Wenna");
    await waitForCondition(
      async () => (await element.locator('[data-testid="find-result"]').count()) > 0,
      15_000,
      "phone Find returns cross-chapter results",
    );
    await capture("cp5-phone-390x700-story-so-far-find.png", [
      '[data-testid="play-drawer"]',
      '[data-testid="find-bar"]',
    ]);
    await element.locator('[data-testid="find-clear"]').click();
    await page.keyboard.press("Escape");
    await element.locator('[data-testid="play-drawer"]').waitFor({ state: "detached", timeout: 10_000 });

    const phoneDetailPre = await readCampaignDetail(ctx, campaignId);
    // Latest story Turn on the reader chain (not a correction Turn, which has no
    // article in the stream and is never a read-mark frontier).
    const phoneReaderPre = await ctx.api(`/api/tavola/campaigns/${encodeURIComponent(campaignId)}/reader`);
    assert.equal(phoneReaderPre.status, 200);
    const phoneHeadBefore = phoneReaderPre.json.turns.at(-1)?.id ?? null;
    assert.ok(phoneHeadBefore && phoneHeadBefore !== phoneDetailPre.progress?.inflightJobId);
    const phoneActiveLineId = phoneDetailPre.progress?.activeLineId;
    assert.ok(phoneActiveLineId);
    await scrollStoryTo("bottom");
    await waitForCondition(
      async () => (await readMarkFromStorage(phoneActiveLineId))?.turnId === phoneHeadBefore,
      10_000,
      "phone active-line head marked read before background turn",
    );
    custom.enabled = true;
    custom.prose = "Juniper Vale waves from the lantern jetty.\n\nA small boat rocks beside the steps.";
    custom.records = makeCustomRecords({
      recap: "Juniper Vale met you at the phone proof jetty with a marmalade compass.",
      location: "Lantern Jetty Phone Pier",
      present: ["player", "new:npc:0"],
      npcs: [npcCreate("Juniper Vale", "Ferry guide")],
      facts: [{ op: "add", text: "Juniper Vale carries a marmalade compass.", kind: "clue" }],
    });
    provider.holdNarratorCalls();
    await ensurePhoneComposerUsable(element);
    await element.locator('[data-testid="composer-text"]').fill("Walk down to the lantern jetty.");
    await waitForCondition(
      async () =>
        (await element.locator('[data-testid="composer-text"]').inputValue()) ===
        "Walk down to the lantern jetty.",
      5_000,
      "phone action text in composer before Send",
    );
    const callsBeforePhoneSend = provider.totalCalls();
    const phoneSendPromise = page.waitForResponse(
      (candidate) =>
        candidate.request().method() === "POST" &&
        /\/api\/tavola\/campaigns\/[^/]+\/turns$/u.test(new URL(candidate.url()).pathname),
      { timeout: 30_000 },
    );
    void phoneSendPromise.catch(() => undefined);
    try {
      await element.locator('[data-testid="composer-send"]').click({ timeout: 10_000 });
    } catch (clickErr) {
      throw new Error(
        `phone Send click failed: ${JSON.stringify(await browserProof.composerState(page))} | ${String(clickErr)}`,
      );
    }
    await phoneSendPromise;
    await waitForCondition(
      () =>
        provider
          .callsSince(callsBeforePhoneSend)
          .some((call) => call.callKind === "narrator" && call.outcome === "pending"),
      15_000,
      "phone Narrator held before leaving",
    );
    await browserProof.backToCampaigns(page);
    provider.releaseNarratorCalls();
    const phoneDetailAfter = await waitForCampaignDetail(
      ctx,
      campaignId,
      (detail) => detail.progress?.inflightJobId === null && detail.progress?.headTurnId !== phoneHeadBefore,
      "phone unread Turn committed while away",
      45_000,
    );
    const phoneUnreadTurnId = phoneDetailAfter.progress.headTurnId;
    custom.enabled = false;
    assert.equal((await readMarkFromStorage(phoneActiveLineId))?.turnId, phoneHeadBefore);

    await page.reload({ waitUntil: "domcontentloaded", timeout: 60_000 });
    await browserProof.ensureTavolaOpen(page);
    await ensurePlayForCampaign();
    await card.waitFor({ state: "visible", timeout: 15_000 });
    assert.equal(await card.getAttribute("data-unread"), "true");
    const naturalDockPAtCardOpen = await element.evaluate((host) => {
      const dock = host.shadowRoot?.querySelector(".play-ui .dock");
      return dock ? parseFloat(dock.getAttribute("data-p") ?? "1") : 1;
    });
    const phoneCardBox = await card.boundingBox();
    assert.ok(phoneCardBox && phoneCardBox.x >= 0 && phoneCardBox.x + phoneCardBox.width <= 390.5);
    const phoneCardText = (await card.textContent()) ?? "";
    const PHONE_UNREAD_PERSON = "Juniper Vale";
    const PHONE_UNREAD_LOCATION = "Lantern Jetty Phone Pier";
    const PHONE_UNREAD_RECAP_PHRASE = "marmalade compass";
    for (const bad of [PHONE_UNREAD_PERSON, PHONE_UNREAD_LOCATION, PHONE_UNREAD_RECAP_PHRASE]) {
      assert.equal(phoneCardText.includes(bad), false, `phone card hides ${bad}`);
    }

    // Phone masthead, dock text/aria, and opened Here & Now never leak unread
    // person or location while latest live Turn is unread.
    await assertHereNowSafeEverywhere("phone unread return", {
      unreadTurnId: phoneUnreadTurnId,
      expectedAnchorTurnId: phoneHeadBefore,
      forbidden: [PHONE_UNREAD_PERSON, PHONE_UNREAD_LOCATION, PHONE_UNREAD_RECAP_PHRASE],
    });
    await card.waitFor({ state: "visible", timeout: 5_000 });

    // Computed evidence: in natural open framing the whole action row and the
    // read action sit above the 30px dock top fade at 390x700, with no clipping.
    await page.evaluate(
      () =>
        new Promise((r) => {
          requestAnimationFrame(() => requestAnimationFrame(r));
        }),
    );
    const phoneReturnGeometry = await element.evaluate((host) => {
      const root = host.shadowRoot;
      const sc = root?.querySelector('[data-testid="story-scroll"]');
      const dock = root?.querySelector(".play-ui .dock");
      const cardEl = root?.querySelector('[data-testid="welcome-back-card"]');
      const actions = cardEl?.querySelector(".return-actions");
      const readBtn = cardEl?.querySelector('[data-testid="welcome-back-read-last"]');
      if (!sc || !dock || !cardEl || !actions || !readBtn) return { missing: true };
      const rect = (el) => {
        const b = el.getBoundingClientRect();
        return {
          top: Math.round(b.top * 10) / 10,
          bottom: Math.round(b.bottom * 10) / 10,
          left: Math.round(b.left * 10) / 10,
          right: Math.round(b.right * 10) / 10,
          width: Math.round(b.width * 10) / 10,
          height: Math.round(b.height * 10) / 10,
        };
      };
      const dockRect = rect(dock);
      const fadeH = parseFloat(getComputedStyle(dock, "::before").height || "30") || 30;
      const fadeTop = dockRect.top - fadeH;
      const ar = rect(actions);
      const rr = rect(readBtn);
      const cr = rect(cardEl);
      const scRect = rect(sc);
      const cx = rr.left + rr.width / 2;
      const cy = rr.top + rr.height / 2;
      const hit =
        typeof root.elementFromPoint === "function"
          ? root.elementFromPoint(cx, cy)
          : document.elementFromPoint(cx, cy);
      const hitInCard = Boolean(hit && (hit === readBtn || readBtn.contains(hit)));
      return {
        viewport: { width: window.innerWidth, height: window.innerHeight },
        dockP: parseFloat(dock.getAttribute("data-p") ?? "1"),
        dockTop: dockRect.top,
        fadeHeight: fadeH,
        fadeTop,
        scrollerTop: scRect.top,
        scrollerBottom: scRect.bottom,
        cardTop: cr.top,
        cardBottom: cr.bottom,
        actionsBottom: ar.bottom,
        readTop: rr.top,
        readBottom: rr.bottom,
        readHeight: rr.height,
        readInViewport: rr.top >= 0 && rr.bottom <= window.innerHeight,
        readClearOfFade: rr.bottom <= fadeTop + 0.5,
        actionsClearOfFade: ar.bottom <= fadeTop + 0.5,
        hitInReadButton: hitInCard,
      };
    });
    phoneReturnGeometry.naturalDockPAtCardOpen = naturalDockPAtCardOpen;
    writeFileSync(
      path.join(ctx.evidenceDir, "cp5-phone-welcome-back-geometry.json"),
      JSON.stringify(phoneReturnGeometry, null, 2),
    );
    assert.ok(!phoneReturnGeometry.missing, "phone geometry targets present");
    assert.equal(phoneReturnGeometry.readInViewport, true, "read action inside 390x700 viewport");
    assert.equal(
      phoneReturnGeometry.actionsClearOfFade,
      true,
      `Welcome back action row sits above bottom fade: ${JSON.stringify(phoneReturnGeometry)}`,
    );
    assert.equal(
      phoneReturnGeometry.readClearOfFade,
      true,
      `Read action sits above bottom fade: ${JSON.stringify(phoneReturnGeometry)}`,
    );
    assert.equal(
      phoneReturnGeometry.hitInReadButton,
      true,
      `Read action not covered by overlay/fade: ${JSON.stringify(phoneReturnGeometry)}`,
    );

    await capture("cp5-phone-390x700-welcome-back-unread.png", [
      '[data-testid="welcome-back-card"]',
      '[data-testid="welcome-back-new-turn"]',
      '[data-testid="welcome-back-read-last"]',
    ]);
    await element.locator('[data-testid="welcome-back-close"]').click();
    await card.waitFor({ state: "detached", timeout: 10_000 });

    // Unread phone recap stays locked in Story so far after card dismissal.
    await element.locator('[data-testid="story-so-far-button"]').click();
    await element
      .locator('[data-testid="story-so-far-panel"]')
      .waitFor({ state: "visible", timeout: 10_000 });
    const phoneLockedRecap = element.locator(
      `[data-testid="story-so-far-recap"][data-turn-id="${phoneUnreadTurnId}"]`,
    );
    await phoneLockedRecap.waitFor({ state: "visible", timeout: 10_000 });
    assert.equal(await phoneLockedRecap.getAttribute("data-read"), "false");
    const phoneForbiddenMeta = [
      PHONE_UNREAD_PERSON,
      PHONE_UNREAD_LOCATION,
      PHONE_UNREAD_RECAP_PHRASE,
      "Juniper Vale met you at the phone proof jetty",
    ];
    const phoneSoFarFullText =
      (await element.locator('[data-testid="story-so-far-panel"]').textContent()) ?? "";
    const phoneLeftRailText =
      (await element.locator('nav[aria-label="Stories, chapters and places"]').textContent()) ?? "";
    assert.equal(
      (await phoneLockedRecap.locator(".recap-meta").textContent())?.includes("Lantern Jetty") ?? false,
      false,
      "phone locked row meta has no unread location",
    );
    for (const bad of phoneForbiddenMeta) {
      assert.equal(phoneSoFarFullText.includes(bad), false, `phone full Story so far drawer hides ${bad}`);
      assert.equal(phoneLeftRailText.includes(bad), false, `phone left rail hides ${bad}`);
    }
    await page.keyboard.press("Escape");
    await element.locator('[data-testid="play-drawer"]').waitFor({ state: "detached", timeout: 10_000 });

    // Phone rail drawer (Your story) also carries no unread Places or due text.
    await element.locator('[data-testid="your-story-button"]').click();
    await element.locator('[data-testid="play-drawer"]').waitFor({ state: "visible", timeout: 10_000 });
    const phoneRailDrawerText = (await element.locator('[data-testid="play-drawer"]').textContent()) ?? "";
    for (const bad of phoneForbiddenMeta) {
      assert.equal(phoneRailDrawerText.includes(bad), false, `phone rail drawer hides ${bad}`);
    }
    await page.keyboard.press("Escape");
    await element.locator('[data-testid="play-drawer"]').waitFor({ state: "detached", timeout: 10_000 });

    // Phone failure sign (item 5): a failed send while rereading mid-story
    // leaves the failure block inside the collapsed composer, so the sign
    // offers "The turn was not written ↓". Activating it opens the bar first
    // and reveals a visible Retry control, focusing it — never the textarea.
    {
      const sign = element.locator('[data-testid="story-sign"]');
      const failScrollTopBefore = await readStoryScrollTop();
      await wheelStory(-360, 5);
      assert.ok(
        (await readStoryScrollTop()) < failScrollTopBefore - 200,
        "real wheel input moved the phone reader mid-story before the failure send",
      );
      await ensurePhoneComposerUsable(element);
      custom.enabled = true;
      custom.failNarratorOnce = true;
      custom.prose = "The jetty lantern gutters and the page stays blank.";
      custom.records = makeCustomRecords({
        recap: "The jetty lantern gutters.",
        location: "Lantern Jetty Phone Pier",
        present: ["player"],
      });
      await element.locator('[data-testid="composer-text"]').fill("Cup the lantern against the wind.");
      const failSendPromise = page.waitForResponse(
        (candidate) =>
          candidate.request().method() === "POST" &&
          /\/api\/tavola\/campaigns\/[^/]+\/turns$/u.test(new URL(candidate.url()).pathname),
        { timeout: 30_000 },
      );
      void failSendPromise.catch(() => undefined);
      await element.locator('[data-testid="composer-send"]').click();
      const failSendResp = await failSendPromise;
      assert.equal(failSendResp.status(), 202);
      await waitForCondition(
        async () => {
          if ((await sign.count()) === 0) return false;
          return ((await sign.textContent()) ?? "").includes("The turn was not written");
        },
        30_000,
        "phone failure sign appears while the failure block sits in the collapsed composer",
      );
      assert.equal(
        await sign.getAttribute("data-sign-kind"),
        "failed",
        "phone out-of-view failure raises the failed sign kind",
      );
      await capture("cp5-phone-390x700-failure-sign.png", ['[data-testid="story-sign"]']);
      await sign.click();
      await element.locator('[data-testid="act-retry"]').waitFor({ state: "visible", timeout: 10_000 });
      await waitForCondition(
        async () =>
          (await element.evaluate((host) => host.shadowRoot?.activeElement?.getAttribute("data-testid"))) ===
          "act-retry",
        10_000,
        "failure sign activation focuses the revealed Retry control",
      );
      assert.equal(
        await element.evaluate((host) => host.shadowRoot?.activeElement?.getAttribute("data-testid")),
        "act-retry",
        "failure sign reveals Retry with focus, never the textarea",
      );
      assert.notEqual(
        await element.evaluate((host) => host.shadowRoot?.activeElement?.getAttribute("data-testid")),
        "composer-text",
        "failure sign activation never focuses the textarea",
      );
      // The failed sign gives way once the failure block is visible; an unread
      // latest Turn may then legitimately offer New turn instead.
      await waitForCondition(
        async () => {
          const current = element.locator('[data-testid="story-sign"]');
          if ((await current.count()) === 0) return true;
          return (await current.getAttribute("data-sign-kind")) !== "failed";
        },
        10_000,
        "failure sign clears once the failure block is visible",
      );
      custom.enabled = false;
      custom.failNarratorOnce = false;
    }

    await page.setViewportSize({ width: 1440, height: 900 });

    assert.deepEqual(pageErrors, [], `no page errors during CP5 browser proof: ${pageErrors.join("; ")}`);

    // Record high-level required assertion outcomes. Each ID corresponds to a
    // major proof area verified by the assertions above; reaching this point
    // means every node:assert check in that area passed.
    ctx.assertions?.record("reader_return.read_state", "pass");
    ctx.assertions?.record("reader_return.welcome_back", "pass");
    ctx.assertions?.record("reader_return.drafts", "pass");
    ctx.assertions?.record("reader_return.retry_identity", "pass");
    ctx.assertions?.record("reader_return.phone_states", "pass");
    assert.ok(
      retryEvidence.phoneComposer.maxAttemptsInAnyCall <= MAX_HELPER_ATTEMPTS,
      `phone composer retry threshold: max ${retryEvidence.phoneComposer.maxAttemptsInAnyCall} <= ${MAX_HELPER_ATTEMPTS}`,
    );
    assert.ok(
      retryEvidence.hereNowBar.maxAttemptsInAnyCall <= MAX_HELPER_ATTEMPTS,
      `Here & Now bar retry threshold: max ${retryEvidence.hereNowBar.maxAttemptsInAnyCall} <= ${MAX_HELPER_ATTEMPTS}`,
    );
    ctx.assertions?.record("reader_return.retry_threshold", "pass");

    return {
      summary:
        "Device-local monotonic read state per campaign and line, lazy-loaded cross-chapter Find and Story so far over reached public projections, Welcome back with unread New turn and browser-restart draft, bounded per-line drafts with pagehide flush and commit-only clearing, and Retry versus Check again passed on desktop and 390x700 phone.",
      screenshots,
      evidenceFiles: [],
      retryEvidence,
      checks: {
        pageBottomLatestMarked: true,
        scrollBackMonotonic: true,
        crossChapterFindLazyLoaded: true,
        findOpensEarlierPageAtTurn: true,
        findZeroModelCalls: true,
        leavingDuringWritingUnreadNewTurn: {
          anchorTurnId,
          unreadTurnId,
          storySoFarLockedBeforeRead: true,
          findExcludedBeforeRead: true,
          quietReopenWorked: true,
          dismissalSurvivedReload: true,
          closeScrollShiftPx: Math.round(closeDelta * 100) / 100,
        },
        corruptStorageRecovered: true,
        drafts: {
          pagehideFlush: true,
          reloadPersistence: true,
          browserRestartDraftCard: true,
          sharedHeadPerLineIsolation: true,
          explicitClearScopedToLine: true,
          readerRefreshPreserved: true,
          retryKeepsDraftUntilCommit: true,
          checkAgainReusesRequestIdAndClearsOnCommit: true,
        },
        phone: {
          find390x700: true,
          welcomeBackUnread390x700: true,
          phoneUnreadTurnId,
        },
      },
    };
  } catch (error) {
    // Capture failure evidence while the reader-return contexts are still
    // open; the finally below closes cp5Context before the runner's
    // step-level capture, which would otherwise see only closed pages. The
    // runner reuses this evidence instead of capturing again. Failures inside
    // a ctx.phase (for example send-follow-find) already captured at phase
    // level, and the helper skips those.
    await captureFlowFailure(ctx, "reader-return proof", error);
    throw error;
  } finally {
    provider.releaseNarratorCalls();
    provider.clearReplyOverride();
    custom.enabled = false;
    page.off("pageerror", onPageError);
    await cp5Context.close().catch(() => undefined);
  }
}

function cardLocator(element) {
  return element.locator('[data-testid="welcome-back-card"]');
}
