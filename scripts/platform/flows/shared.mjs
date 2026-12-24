import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { offerForCheckTier } from "../../../src/core/decision.ts";
import * as browserProof from "../browser-proof.mjs";
import { SCRIPTED_MODEL_ID, startScriptedProvider } from "../scripted-provider.mjs";
import { PACKAGE_ID, delay } from "../support.mjs";

export function parseStoredData(row) {
  return typeof row?.data === "string" ? JSON.parse(row.data) : row?.data;
}

export async function waitForCondition(check, timeoutMs, message) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await delay(200);
  }
  throw new Error(message);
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
  const response = await ctx.api(`/api/tavola/campaigns/${encodeURIComponent(campaignId)}`);
  assert.equal(response.status, 200, `campaign detail status: ${response.status}`);
  return response.json;
}

export async function readCampaignPlans(ctx, campaignId) {
  const response = await ctx.api(`/api/tavola/campaigns/${encodeURIComponent(campaignId)}/plans`);
  assert.equal(response.status, 200, `campaign plans status: ${response.status}`);
  return response.json;
}

export async function waitForCampaignDetail(ctx, campaignId, predicate, label, timeoutMs = 25_000) {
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
  }
  return ctx.page;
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
    await delay(400);
    await browserProof.closeMobileSidebar(page);
  };
  const setWide = async () => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await delay(300);
  };
  const textOf = async (testId) =>
    ((await element.locator(`[data-testid="${testId}"]`).textContent()) ?? "").trim();
  const waitEnabled = async (locator, label, timeoutMs = 20_000) => {
    await locator.waitFor({ state: "visible", timeout: timeoutMs });
    await waitForCondition(async () => !(await locator.isDisabled()), timeoutMs, label);
  };
  return { element, capture, setNarrow, setWide, textOf, waitEnabled, screenshotChecks, screenshots };
}

export async function openActiveCampaign(page, title) {
  await browserProof.backToCampaigns(page);
  const opened = await browserProof.openCampaignViaUi(page, title);
  assert.equal(opened.screen, "play", `${title} opens in Play`);
  await browserProof.waitForPlay(page);
  return opened;
}

export async function ensureScriptedProviderAndConnection(ctx) {
  if (!ctx.scriptedProvider) {
    ctx.scriptedProvider = await startScriptedProvider({ delayMs: 10_000, phaseDelayMs: 2_500 });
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
