import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { offerForCheckTier } from "../../../src/core/decision.ts";
import { DEFAULT_TAVOLA_SETTINGS } from "../../../src/core/settings.ts";
import * as browserProof from "../browser-proof.mjs";
import { withWait } from "../harness/ctx.mjs";
import { SCRIPTED_MODEL_ID, startScriptedProvider } from "../scripted-provider.mjs";
import { PACKAGE_ID, delay } from "../support.mjs";

export function parseStoredData(row) {
  return typeof row?.data === "string" ? JSON.parse(row.data) : row?.data;
}

export async function waitForCondition(check, timeoutMs, message) {
  return withWait(message, async () => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (await check()) return;
      await delay(200);
    }
    throw new Error(message);
  });
}

// --- Required-geometry predicates (non-vacuous proof gates) ---
//
// These pure predicates decide whether a recorded geometry state proves the
// required behavior. Flows assert on them unconditionally, so a collapsed,
// hidden, or unreachable element fails the proof instead of silently skipping
// the assertion, and unit tests exercise the negative cases directly.

// Waiting-status block above the dock fade (reader followed-send proof).
// Requires the block to be present, actually visible (not display:none or
// visibility:hidden), positively sized, and fully above the fade. A hidden
// block keeps its layout rectangle, and a zero-sized block can satisfy a
// pure position check, so visibility and positive geometry are required.
export function waitingBlockAboveFade(geometry) {
  return Boolean(
    geometry &&
    geometry.blockPresent === true &&
    geometry.blockVisible === true &&
    geometry.blockWidth > 0 &&
    geometry.blockHeight > 0 &&
    geometry.blockTop >= -1 &&
    geometry.blockBottom <= geometry.fadeTop + 1,
  );
}

// Problems with a 200% phone-bar reachability state; an empty list means the
// state proves its required geometry. Every case requires the story scroller
// to keep its supported 40px minimum height and story prose to be visible.
// With keyboardViewport set (the reduced software-keyboard height), the dock
// must also stay inside that viewport, Send must be reachable by real
// scrolling and hit testing, and the bar must stay pinned open while prose is
// visible. Pass null for the normal-height case.
export function phoneBarGeometryProblems(state, keyboardViewport = null) {
  if (!state) return ["no geometry state recorded"];
  const problems = [];
  if (!(state.scrollerHeight >= 40)) {
    problems.push(`story scroller height ${state.scrollerHeight} is below the 40px supported minimum`);
  }
  if (!(state.proseVisiblePx > 0)) {
    problems.push(`no story prose visible (proseVisiblePx ${state.proseVisiblePx})`);
  }
  if (keyboardViewport) {
    if (state.dockTop === null || state.dockTop === undefined || !(state.dockTop < keyboardViewport.height)) {
      problems.push(
        `dock top ${state.dockTop} is not inside the reduced viewport height ${keyboardViewport.height}`,
      );
    }
    if (state.sendReachable !== true) {
      problems.push("Send is not reachable by real scrolling and hit testing");
    }
    if (!(state.dockPAtProse >= 0.99)) {
      problems.push(`bar not pinned open while prose is visible (dockPAtProse ${state.dockPAtProse})`);
    }
  }
  return problems;
}

export async function readStoredDocument(ctx, kind, id) {
  const names = (await readdir(ctx.storedDocumentsDir).catch(() => [])).filter((name) =>
    /^[^.].*\.json$/u.test(name),
  );
  for (const name of names) {
    let parsed;
    try {
      parsed = JSON.parse(await readFile(path.join(ctx.storedDocumentsDir, name), "utf8"));
    } catch {
      continue;
    }
    const rows = Array.isArray(parsed) ? parsed : [parsed];
    const row = rows.find(
      (entry) => entry?.id === id && entry?.packageId === PACKAGE_ID && entry?.kind === kind,
    );
    if (row) return row;
  }
  return null;
}

export async function readRawCampaignSeed(ctx, campaignId) {
  let row = null;
  await waitForCondition(
    async () => {
      row = await readStoredDocument(ctx, "campaign", campaignId);
      return Boolean(row);
    },
    10_000,
    `stored campaign ${campaignId} was not found on disk`,
  );
  const data = parseStoredData(row);
  assert.match(data?.seed ?? "", /^[0-9a-f]{32}$/u, "raw campaign seed is 32 hex characters");
  return data.seed;
}

export async function readCampaignDetail(ctx, campaignId) {
  return withWait(`GET campaign detail ${campaignId}`, async () => {
    const response = await ctx.api(`/api/tavola/campaigns/${encodeURIComponent(campaignId)}`);
    assert.equal(response.status, 200, `campaign detail status: ${response.status}`);
    return response.json;
  });
}

// Snapshots the current Tavola settings values and revision so a flow that
// exercises global-defaults behavior can restore the exact prior values in a
// finally block, even when the flow under test fails mid-write. The snapshot
// is plain data; restoring it never depends on module-level mutable state.
export async function snapshotTavolaSettings(ctx) {
  const read = await ctx.api("/api/tavola/settings");
  assert.equal(read.status, 200, `settings snapshot read: ${read.status}`);
  return {
    settings: { ...(read.json?.settings ?? DEFAULT_TAVOLA_SETTINGS) },
    revision: read.json?.revision ?? null,
  };
}

// Restores values captured by snapshotTavolaSettings. The settings API has no
// delete route, so restoration writes the prior values back through CAS
// against the current revision: the values return to the exact prior state
// even though the revision itself moves forward. Retries the CAS write when
// another writer moved the revision between read and write.
//
// Returns the after-restore settings payload plus `attempts` (CAS write
// attempts used) and `conflicts` (409 responses retried), so a green step
// shows whether recovery was needed. On repeated conflict the thrown error
// carries the same counts on `error.attempts` / `error.conflicts`.
export async function restoreTavolaSettings(ctx, snapshot) {
  const maxAttempts = 3;
  let lastStatus = 0;
  let conflicts = 0;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const read = await ctx.api("/api/tavola/settings");
    assert.equal(read.status, 200, `settings read before restore: ${read.status}`);
    const write = await ctx.api("/api/tavola/settings", {
      method: "PUT",
      body: { ...snapshot.settings, expectedRevision: read.json?.revision ?? null },
    });
    lastStatus = write.status;
    if (write.status === 200) {
      const after = await ctx.api("/api/tavola/settings");
      assert.equal(after.status, 200, "settings read after restore");
      assert.deepEqual(
        after.json?.settings,
        snapshot.settings,
        "restored settings match the snapshot values",
      );
      return { ...after.json, attempts: attempt, conflicts };
    }
    assert.equal(write.status, 409, `settings restore write: ${write.status} ${JSON.stringify(write.json)}`);
    conflicts += 1;
  }
  const error = new Error(
    `settings restore kept conflicting after ${maxAttempts} attempts (${conflicts} conflicts, last status ${lastStatus})`,
  );
  error.attempts = maxAttempts;
  error.conflicts = conflicts;
  throw error;
}

export async function readCampaignPlans(ctx, campaignId) {
  const response = await ctx.api(`/api/tavola/campaigns/${encodeURIComponent(campaignId)}/plans`);
  assert.equal(response.status, 200, `campaign plans status: ${response.status}`);
  return response.json;
}

export async function waitForCampaignDetail(ctx, campaignId, predicate, label, timeoutMs = 25_000) {
  return withWait(`campaign detail: ${label}`, async () => {
    const deadline = Date.now() + timeoutMs;
    let last = null;
    while (Date.now() < deadline) {
      last = await readCampaignDetail(ctx, campaignId);
      if (predicate(last)) return last;
      await delay(200);
    }
    throw new Error(
      `Campaign detail did not reach ${label}; head ${last?.progress?.headTurnId}, nodes ${last?.progress?.nodeCount}`,
    );
  });
}

export function findKeysDeep(value, keys, prefix = "") {
  const found = [];
  if (Array.isArray(value)) {
    value.forEach((entry, index) => {
      found.push(...findKeysDeep(entry, keys, `${prefix}[${index}]`));
    });
    return found;
  }
  if (value && typeof value === "object") {
    for (const [key, entry] of Object.entries(value)) {
      const next = prefix ? `${prefix}.${key}` : key;
      if (keys.includes(key)) found.push(next);
      found.push(...findKeysDeep(entry, keys, next));
    }
  }
  return found;
}

export function assertNoHiddenKeys(value, keys, label) {
  assert.deepEqual(findKeysDeep(value, keys), [], `${label} hides internal keys`);
}

export const HIDDEN_CHECK_KEYS = ["dice", "total", "band", "result"];
export const HIDDEN_GM_KEYS = [...HIDDEN_CHECK_KEYS, "seed", "rngKey"];

export function offerForScriptedDecision(decision) {
  return offerForCheckTier({
    baseTier: decision.tier,
    edge: null,
    stake: decision.stake,
    onMiss: decision.onMiss,
    ...(decision.backOff !== undefined ? { backOff: decision.backOff } : {}),
    ...(decision.onBackOff !== undefined ? { onBackOff: decision.onBackOff } : {}),
    ...(decision.pressureId !== undefined ? { pressureId: decision.pressureId } : {}),
  });
}

export function assertIso(value, label, allowNull = false) {
  if (allowNull && value === null) return;
  assert.ok(typeof value === "string" && !Number.isNaN(Date.parse(value)), `${label} is an ISO timestamp`);
}

export async function readGmTurn(ctx, campaignId, turnId, label) {
  const response = await ctx.api(
    `/api/tavola/campaigns/${encodeURIComponent(campaignId)}/turns/${encodeURIComponent(turnId)}?gm=1`,
  );
  assert.equal(response.status, 200, `${label} gm turn status`);
  assert.ok(response.json?.gm && typeof response.json.gm === "object", `${label} gm block present`);
  assertNoHiddenKeys(response.json.gm, HIDDEN_GM_KEYS, `${label} gm block`);
  return response.json;
}

export async function ensureBrowserPage(ctx) {
  if (!ctx.browser) {
    const launched = await browserProof.launchBrowser(process.env.TAVOLA_PLATFORM_BROWSER_CHANNEL);
    ctx.browser = launched.browser;
    ctx.browserChannel = launched.label;
    ctx.browserLabel = path.isAbsolute(launched.label) ? path.basename(launched.label) : launched.label;
    ctx.browserVersion = launched.version;
    ctx.browserContext = await ctx.browser.newContext({ viewport: { width: 1440, height: 900 } });
    ctx.page = await ctx.browserContext.newPage();
    // Register the shared context so failure capture, tracing, and tails cover
    // it alongside any custom contexts flows register later.
    const entry = ctx.browserRegistry.register(ctx.browserContext, ctx.page, "shared");
    ctx.pageTails = entry.tails;
    // Start a lightweight trace (no screenshots or DOM snapshots) so a failure
    // can retain the action, console, and network log. The runner stops and
    // discards the trace on success and saves it only on failure.
    await ctx.browserRegistry.startTracing(entry);
  }
  return ctx.page;
}

// Creates a custom browser context, opens its first page, registers the pair
// with ctx.browserRegistry, and starts tracing. Every custom context a flow
// creates (responsive, CP5/6/7/8, zoom/phone/touch tabs) must go through this
// helper so failure capture includes the actual failed page, not only the
// shared main page. Returns { context, page, entry }.
export async function createRegisteredContext(ctx, options, label) {
  const context = await ctx.browser.newContext(options);
  const page = await context.newPage();
  const entry = ctx.browserRegistry.register(context, page, label);
  await ctx.browserRegistry.startTracing(entry);
  return { context, page, entry };
}

// Navigates the shared page to the Engine home and opens Tavola when no
// earlier flow has done it yet. Focused step selections start on about:blank,
// and flows that reload or navigate back to the campaign list first need the
// Engine page loaded. No-op when the page already shows the Engine, so flows
// that must create Engine connections before the first page load (Setup's
// image picker) keep their own explicit navigation instead.
export async function ensureEngineHome(page, baseUrl) {
  if (page.url().startsWith(baseUrl)) return;
  await browserProof.openHomeAndTavola(page, baseUrl);
}

export function scriptedCallKinds(calls) {
  return calls.map((call) => call.callKind);
}

export function assertScriptedCallKinds(calls, expected, label) {
  assert.deepEqual(scriptedCallKinds(calls), expected, `${label} provider call sequence`);
  const unfinished = calls.filter((call) => call.outcome !== "completed");
  assert.deepEqual(unfinished, [], `${label} provider calls completed`);
}

export function createUiHelpers(ctx, page) {
  const element = page.locator("marinara-capability-tavola").first();
  const screenshotChecks = [];
  const screenshots = [];
  const capture = async (name, selector, options = {}) => {
    const check = await browserProof.captureTavolaScreenshot(
      page,
      path.join(ctx.evidenceDir, name),
      selector,
      options,
    );
    screenshotChecks.push({ name, selector, ...check });
    screenshots.push(name);
    return check;
  };
  const setNarrow = async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    // Wait for the viewport change to settle: two stable animation frames.
    // Replaces a fixed 400ms delay.
    await page.evaluate(
      () =>
        new Promise((resolve) => {
          requestAnimationFrame(() => requestAnimationFrame(resolve));
        }),
    );
    await browserProof.closeMobileSidebar(page);
  };
  const setWide = async () => {
    await page.setViewportSize({ width: 1440, height: 900 });
    // Wait for the viewport change to settle: two stable animation frames.
    // Replaces a fixed 300ms delay.
    await page.evaluate(
      () =>
        new Promise((resolve) => {
          requestAnimationFrame(() => requestAnimationFrame(resolve));
        }),
    );
  };
  const textOf = async (testId) =>
    ((await element.locator(`[data-testid="${testId}"]`).textContent()) ?? "").trim();
  const waitEnabled = async (locator, label, timeoutMs = 20_000) => {
    await locator.waitFor({ state: "visible", timeout: timeoutMs });
    await waitForCondition(async () => !(await locator.isDisabled()), timeoutMs, label);
  };
  return { element, capture, setNarrow, setWide, textOf, waitEnabled, screenshotChecks, screenshots };
}

// Opens a campaign by its durable id and asserts it lands in Play. Ordinary
// navigation never goes by title; see openCampaignViaUi in browser-proof.mjs.
export async function openActiveCampaign(page, campaignId) {
  return withWait(`open campaign ${campaignId}`, async () => {
    await browserProof.backToCampaigns(page);
    const opened = await browserProof.openCampaignViaUi(page, campaignId);
    assert.equal(opened.screen, "play", `${campaignId} opens in Play`);
    await browserProof.waitForPlay(page);
    return opened;
  });
}

export async function ensureScriptedProviderAndConnection(ctx) {
  if (!ctx.scriptedProvider) {
    ctx.scriptedProvider = await startScriptedProvider();
  }
  if (!ctx.scriptedConnection) {
    const displayName = "Tavola scripted provider";
    const response = await ctx.api("/api/connections", {
      method: "POST",
      body: {
        name: displayName,
        provider: "custom",
        baseUrl: `${ctx.scriptedProvider.baseUrl}/v1`,
        apiKey: ctx.scriptedApiKey,
        model: SCRIPTED_MODEL_ID,
        maxContext: 32768,
        treatAsLocalEndpoint: true,
      },
      timeoutMs: 30_000,
    });
    assert.ok(
      response.status === 200 || response.status === 201,
      `scripted connection create HTTP status: ${response.status}`,
    );
    const id = response.json?.id;
    assert.ok(typeof id === "string" && id.length > 0, "scripted connection id returned");
    assert.equal(response.json?.name, displayName, "scripted connection display name saved");
    ctx.scriptedConnection = {
      id,
      displayName,
      model: SCRIPTED_MODEL_ID,
      host: ctx.scriptedProvider.host,
      port: ctx.scriptedProvider.port,
      maxContext: 32768,
    };
  }
  return ctx.scriptedConnection;
}

// --- CP3 corrective browser geometry and check-control helpers ---

export async function grantClipboardPermissions(ctx) {
  if (ctx.browserContext) {
    await ctx.browserContext.grantPermissions(["clipboard-read", "clipboard-write"], {
      origin: ctx.engineBase,
    });
  }
}

export async function readClipboardText(page) {
  // Windows system clipboard normalizes newlines to CRLF; compare logical LF lines.
  const text = await page.evaluate(() => navigator.clipboard.readText());
  return text.replace(/\r\n/gu, "\n");
}

export async function checkControlsSnapshot(page) {
  return page.evaluate(() => {
    const host = document.querySelector("marinara-capability-tavola");
    const root = host?.shadowRoot;
    if (!root) return null;
    const scroller = root.querySelector('[data-testid="story-scroll"]');
    const sr = scroller?.getBoundingClientRect() ?? null;
    const rectOf = (el) => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, width: r.width, height: r.height };
    };
    const clippedBox = (el) => {
      const r = el.getBoundingClientRect();
      let left = Math.max(r.left, 0);
      let top = Math.max(r.top, 0);
      let right = Math.min(r.right, window.innerWidth);
      let bottom = Math.min(r.bottom, window.innerHeight);
      let node = el.parentElement;
      while (node) {
        const st = getComputedStyle(node);
        if (
          ["auto", "scroll", "hidden", "clip"].includes(st.overflowY) ||
          ["hidden", "clip"].includes(st.overflowX)
        ) {
          const nr = node.getBoundingClientRect();
          left = Math.max(left, nr.left);
          right = Math.min(right, nr.right);
          top = Math.max(top, nr.top);
          bottom = Math.min(bottom, nr.bottom);
        }
        node = node.parentElement;
      }
      return {
        left,
        top,
        right,
        bottom,
        width: Math.max(0, right - left),
        height: Math.max(0, bottom - top),
      };
    };
    const buttonOnScreen = (el) => {
      if (!el) return false;
      const st = getComputedStyle(el);
      if (st.display === "none" || st.visibility === "hidden") return false;
      const r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return false;
      const c = clippedBox(el);
      if (c.width < Math.min(r.width, 24) || c.height < r.height * 0.8) return false;
      const cx = (c.left + c.right) / 2;
      const cy = (c.top + c.bottom) / 2;
      if (cx < 0 || cx >= window.innerWidth || cy < 0 || cy >= window.innerHeight) return false;
      const hit = root.elementFromPoint(cx, cy);
      return Boolean(hit && (hit === el || el.contains(hit)));
    };
    const inScroller = (el) => {
      if (!el || !sr) return false;
      const r = el.getBoundingClientRect();
      if (r.height <= 0 || r.width <= 0) return false;
      return (
        r.top >= sr.top - 1 &&
        r.bottom <= sr.bottom + 1 &&
        r.top >= -0.5 &&
        r.bottom <= window.innerHeight + 1
      );
    };

    const inlineRoll = root.querySelector('[data-testid="check-roll"]');
    const inlineBackOff = root.querySelector('[data-testid="check-back-off"]');
    const slimRoll = root.querySelector('[data-testid="slim-check-roll"]');
    const slimBackOff = root.querySelector('[data-testid="slim-check-back-off"]');
    const slimBars = root.querySelectorAll('[data-testid="slim-check-bar"]');
    const backOffAllowed = inlineBackOff !== null || slimBackOff !== null;
    const inlineButtonsInScroller =
      inScroller(inlineRoll) && (!inlineBackOff ? true : inScroller(inlineBackOff));

    const allRollButtons = [
      ...root.querySelectorAll('[data-testid="check-roll"], [data-testid="slim-check-roll"]'),
    ];
    const allBackOffButtons = [
      ...root.querySelectorAll('[data-testid="check-back-off"], [data-testid="slim-check-back-off"]'),
    ];
    const visibleRollButtons = allRollButtons.filter(buttonOnScreen).length;
    const visibleBackOffButtons = allBackOffButtons.filter(buttonOnScreen).length;

    return {
      viewport: { width: window.innerWidth, height: window.innerHeight },
      scroller: sr ? { top: sr.top, bottom: sr.bottom, height: sr.height } : null,
      inlineRollRect: rectOf(inlineRoll),
      inlineBackOffRect: rectOf(inlineBackOff),
      slimRollRect: rectOf(slimRoll),
      inlineRollMounted: inlineRoll !== null,
      inlineRollCount: root.querySelectorAll('[data-testid="check-roll"]').length,
      inlineBackOffCount: root.querySelectorAll('[data-testid="check-back-off"]').length,
      slimBarCount: slimBars.length,
      slimRollCount: slimRoll ? 1 : 0,
      slimBackOffCount: slimBackOff ? 1 : 0,
      backOffAllowed,
      inlineButtonsInScroller,
      slimRollOnScreen: buttonOnScreen(slimRoll),
      visibleRollButtons,
      visibleBackOffButtons,
      readerReady: root.querySelector(".play-ui .dock")?.getAttribute("data-reader-ready") ?? null,
      pendingCheckMounted: Boolean(root.querySelector('[data-testid="pending-check"]')),
    };
  });
}

export async function assertInlineChecksReachable(page, { backOffAllowed, label }) {
  await page.evaluate(() => {
    const root = document.querySelector("marinara-capability-tavola")?.shadowRoot;
    const sc = root?.querySelector('[data-testid="story-scroll"]');
    const roll = root?.querySelector('[data-testid="check-roll"]');
    const backOff = root?.querySelector('[data-testid="check-back-off"]');
    if (!sc || !roll) throw new Error("story scroller or inline Roll missing");
    const sr = sc.getBoundingClientRect();
    const rr = roll.getBoundingClientRect();
    const br = backOff?.getBoundingClientRect() ?? null;
    const lowestBottom = Math.max(rr.bottom, br?.bottom ?? 0);
    let delta = 0;
    if (lowestBottom > sr.bottom - 16) delta = lowestBottom - (sr.bottom - 16);
    else if (rr.top < sr.top + 8) delta = rr.top - (sr.top + 8);
    if (delta !== 0) {
      sc.scrollTop = Math.max(0, sc.scrollTop + delta);
      sc.dispatchEvent(new Event("scroll"));
    }
  });
  await waitForCondition(
    async () => {
      const snap = await checkControlsSnapshot(page);
      return Boolean(snap && snap.inlineButtonsInScroller && snap.slimBarCount === 0);
    },
    8_000,
    `${label}: inline buttons reach scroller and slim bar hides`,
  );

  const snap = await checkControlsSnapshot(page);
  assert.equal(snap.inlineRollCount, 1, `${label}: exactly one inline Roll mounted`);
  assert.equal(snap.inlineBackOffCount, backOffAllowed ? 1 : 0, `${label}: inline Back off mounted count`);
  assert.equal(snap.slimBarCount, 0, `${label}: slim bar not mounted while inline buttons reachable`);
  assert.equal(snap.slimRollCount, 0, `${label}: no slim Roll while inline buttons reachable`);
  assert.equal(snap.visibleRollButtons, 1, `${label}: exactly one visible Roll globally (inline)`);
  assert.equal(
    snap.visibleBackOffButtons,
    backOffAllowed ? 1 : 0,
    `${label}: exactly expected visible Back off globally (inline only)`,
  );
  assert.equal(snap.readerReady, "true", `${label}: reader live tip ready`);
  return snap;
}

export async function assertSlimCheckRequired(page, { backOffAllowed, label }) {
  await page.evaluate(() => {
    const root = document.querySelector("marinara-capability-tavola")?.shadowRoot;
    const sc = root?.querySelector('[data-testid="story-scroll"]');
    if (!sc) throw new Error("story scroller missing");
    sc.scrollTop = 0;
    sc.dispatchEvent(new Event("scroll"));
  });
  await waitForCondition(
    async () => {
      const snap = await checkControlsSnapshot(page);
      return Boolean(
        snap && !snap.inlineButtonsInScroller && snap.slimBarCount === 1 && snap.slimRollOnScreen,
      );
    },
    8_000,
    `${label}: slim bar appears when inline buttons hidden`,
  );

  const snap = await checkControlsSnapshot(page);
  assert.equal(snap.inlineButtonsInScroller, false, `${label}: inline buttons out of scroller view`);
  assert.equal(snap.slimBarCount, 1, `${label}: exactly one slim bar mounted`);
  assert.equal(snap.slimRollCount, 1, `${label}: slim Roll mounted`);
  assert.equal(snap.slimBackOffCount, backOffAllowed ? 1 : 0, `${label}: slim Back off mounted count`);
  assert.equal(snap.slimRollOnScreen, true, `${label}: slim Roll visible on screen`);
  assert.equal(snap.visibleRollButtons, 1, `${label}: exactly one visible Roll globally (slim)`);
  assert.equal(
    snap.visibleBackOffButtons,
    backOffAllowed ? 1 : 0,
    `${label}: exactly expected visible Back off globally (slim only)`,
  );
  return snap;
}

export async function shellFitSnapshot(page) {
  return page.evaluate(() => {
    const host = document.querySelector("marinara-capability-tavola");
    const root = host?.shadowRoot;
    if (!host || !root) return null;
    const hr = host.getBoundingClientRect();
    let scroller = null;
    let cursor = host.parentElement;
    while (cursor && cursor !== document.body) {
      const st = getComputedStyle(cursor);
      if (st.overflowY === "auto" || st.overflowY === "scroll") {
        scroller = cursor;
        break;
      }
      cursor = cursor.parentElement;
    }
    let scInnerTop = 0;
    let scInnerBottom = window.innerHeight;
    if (scroller) {
      const sp = scroller.getBoundingClientRect();
      scInnerTop = sp.top + scroller.clientTop;
      scInnerBottom = scInnerTop + scroller.clientHeight;
    } else {
      scInnerTop = 0;
      scInnerBottom = document.documentElement.clientHeight || window.innerHeight;
    }
    const vv = window.visualViewport;
    const viewTop = Math.max(0, vv ? vv.offsetTop : 0);
    const viewBottom = Math.min(window.innerHeight, vv ? vv.offsetTop + vv.height : window.innerHeight);
    const visibleHost = {
      top: Math.max(hr.top, scInnerTop, viewTop),
      bottom: Math.min(hr.bottom, scInnerBottom, viewBottom),
    };
    const r = (selector) => {
      const el = root.querySelector(selector);
      if (!el) return null;
      const b = el.getBoundingClientRect();
      return { top: b.top, bottom: b.bottom, left: b.left, right: b.right, width: b.width, height: b.height };
    };
    const masthead = r(".play-ui .masthead");
    const dockFoot = r(".play-ui .dock-foot");
    const playUi = r(".play-ui");
    const layout = r(".play-ui-layout");
    return {
      viewport: { width: window.innerWidth, height: window.innerHeight },
      hostRect: { top: hr.top, bottom: hr.bottom, height: hr.height },
      visibleHost,
      masthead,
      dockFoot,
      dock: r(".play-ui .dock"),
      storyScroll: r('[data-testid="story-scroll"]'),
      layout,
      playUi,
      mastheadInVisibleHost: Boolean(
        masthead &&
        masthead.height > 0 &&
        masthead.top >= visibleHost.top - 1.5 &&
        masthead.top < visibleHost.bottom &&
        masthead.bottom <= visibleHost.bottom + 1,
      ),
      dockFootInVisibleHost: Boolean(
        dockFoot &&
        dockFoot.height > 0 &&
        dockFoot.bottom <= visibleHost.bottom + 1.5 &&
        dockFoot.top >= visibleHost.top &&
        dockFoot.bottom <= window.innerHeight + 1.5,
      ),
      mastheadTopInViewport: Boolean(masthead && masthead.top >= -1 && masthead.top < window.innerHeight),
      dockFootBottomInViewport: Boolean(
        dockFoot && dockFoot.bottom <= window.innerHeight + 1.5 && dockFoot.bottom > 0,
      ),
    };
  });
}

export async function phoneProseVisibility(page) {
  return page.evaluate(() => {
    const host = document.querySelector("marinara-capability-tavola");
    const root = host?.shadowRoot;
    if (!host || !root) return null;
    const dock = root.querySelector(".play-ui .dock");
    const scroller = root.querySelector('[data-testid="story-scroll"]');
    const dockFoot = root.querySelector(".play-ui .dock-foot");
    const masthead = root.querySelector(".play-ui .masthead");
    if (!dock || !scroller || !dockFoot || !masthead) return null;
    const sr = scroller.getBoundingClientRect();
    const dr = dock.getBoundingClientRect();
    const dfr = dockFoot.getBoundingClientRect();
    const mr = masthead.getBoundingClientRect();
    const hr = host.getBoundingClientRect();
    const hostVisibleTop = Math.max(hr.top, 0);
    const hostVisibleBottom = Math.min(hr.bottom, window.innerHeight);

    let visibleProsePx = 0;
    let visibleFullLineParagraphs = 0;
    const firstProse = root.querySelector(".play-ui .prose p");
    const lineHeightPx = firstProse ? parseFloat(getComputedStyle(firstProse).lineHeight) || 30 : 30;
    for (const p of root.querySelectorAll(".play-ui .prose p")) {
      const pr = p.getBoundingClientRect();
      const top = Math.max(pr.top, sr.top, hostVisibleTop);
      const bottom = Math.min(pr.bottom, sr.bottom, hostVisibleBottom);
      const h = Math.max(0, bottom - top);
      visibleProsePx += h;
      if (h >= lineHeightPx * 0.8) visibleFullLineParagraphs += 1;
    }
    const ideas = root.querySelector('[data-testid="ideas"]');
    // The gradual phone bar exposes data-p (0..1); "tucked" (compact) means p < 0.5.
    const dockP = parseFloat(dock.getAttribute("data-p") ?? "1");
    return {
      tucked: dockP < 0.5,
      dockP,
      ideasPresent: Boolean(ideas),
      ideasOpen: ideas ? Boolean(ideas.open) : null,
      // getBoundingClientRect does not account for ancestor overflow:hidden
      // clipping, so a control inside the traded-height composer region or
      // dock strip reports its full rect even when clipped to zero visible
      // height. Measure the visible intersection with the clipping container.
      dockStripWriteVisible: Boolean(
        (() => {
          const btn = root.querySelector('[data-testid="dock-strip-write"]');
          const strip = root.querySelector(".dock-strip");
          if (!btn || !strip) return false;
          const br = btn.getBoundingClientRect();
          const sr2 = strip.getBoundingClientRect();
          const visibleH = Math.max(0, Math.min(br.bottom, sr2.bottom) - Math.max(br.top, sr2.top));
          return br.height > 0 && visibleH > 4;
        })(),
      ),
      composerSendVisible: Boolean(
        (() => {
          const send = root.querySelector('[data-testid="composer-send"]');
          const composer = root.querySelector(".composer-region");
          if (!send || !composer) return false;
          const sr3 = send.getBoundingClientRect();
          const cr = composer.getBoundingClientRect();
          const visibleH = Math.max(0, Math.min(sr3.bottom, cr.bottom) - Math.max(sr3.top, cr.top));
          return sr3.height > 0 && visibleH > 4;
        })(),
      ),
      scrollRect: { top: sr.top, bottom: sr.bottom, height: sr.height },
      dockRect: { top: dr.top, bottom: dr.bottom, height: dr.height },
      dockFootRect: { top: dfr.top, bottom: dfr.bottom, height: dfr.height },
      mastheadRect: { top: mr.top, bottom: mr.bottom, height: mr.height },
      hostVisibleTop,
      hostVisibleBottom,
      scrollAboveDock: sr.bottom <= dr.top + 1,
      mastheadInVisibleHost: mr.top >= hostVisibleTop - 1 && mr.top < hostVisibleBottom,
      dockFootInVisibleHost:
        dfr.height > 0 && dfr.bottom <= hostVisibleBottom + 1.5 && dfr.bottom <= window.innerHeight + 1.5,
      visibleProsePx: Math.round(visibleProsePx),
      lineHeightPx: Math.round(lineHeightPx * 10) / 10,
      visibleFullLineParagraphs,
    };
  });
}
