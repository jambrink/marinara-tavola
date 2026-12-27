import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import path from "node:path";
import * as browserProof from "../browser-proof.mjs";
import { SCRIPTED_MARKERS } from "../scripted-provider.mjs";
import { delay, restartEngine } from "../support.mjs";
import {
  ensureBrowserPage,
  ensureScriptedProviderAndConnection,
  openActiveCampaign,
  readCampaignDetail,
  readCampaignPlans,
  waitForCampaignDetail,
  waitForCondition,
} from "./shared.mjs";

const CAMPAIGN_TITLE = "The Copper Ledger Archive";
const MAIN_LINE_NAME = "Main line";

async function closeReleaseAnnouncement(page) {
  const dialog = page.locator('[role="dialog"][aria-label="What\'s New?"]').first();
  if ((await dialog.count()) === 0) return false;
  if (!(await dialog.isVisible().catch(() => false))) return false;
  const gotIt = dialog.getByRole("button", { name: /got it/iu }).first();
  if ((await gotIt.count()) > 0) await gotIt.click();
  else await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached", timeout: 5_000 }).catch(() => undefined);
  return true;
}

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
  const cp5Context = await ctx.browser.newContext({
    viewport: { width: 1440, height: 900 },
    serviceWorkers: "block",
  });
  const page = await cp5Context.newPage();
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
    await delay(150);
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

  const readMarkFromStorage = async (lineIdValue) => {
    const state = await localJson(`tavola:read:v1:${campaignId}`);
    return state?.lines?.[lineIdValue] ?? null;
  };

  const openCp5Campaign = async () => {
    const isNarrow = () => (page.viewportSize()?.width ?? 1440) <= 860;
    if (isNarrow()) await browserProof.closeMobileSidebar(page);
    await openActiveCampaign(page, CAMPAIGN_TITLE);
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
    await delay(800);
    await closeReleaseAnnouncement(page);
    await page.reload({ waitUntil: "domcontentloaded", timeout: 60_000 });
    await browserProof.ensureTavolaOpen(page);
    await browserProof.waitForTavolaScreen(page);
    await browserProof.backToCampaigns(page);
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
    await delay(350);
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
      facts: [{ op: "add", text: `Corwin Larkspur hid the ${UNREAD_FACT_PHRASE}.`, kind: "clue" }],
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
    assert.match(
      (await element.locator('[data-testid="latest-turn-button"]').textContent()) ?? "",
      /New turn \u2193/u,
    );
    assert.equal(
      await element.evaluate((host) => host.shadowRoot?.activeElement?.getAttribute("data-testid")),
      "welcome-back-resume",
    );
    await capture("cp5-return-unread-new-turn-1440.png", [
      '[data-testid="welcome-back-card"]',
      '[data-testid="welcome-back-new-turn"]',
    ]);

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
    const soFarPanelText = (await element.locator('[data-testid="story-so-far-panel"]').textContent()) ?? "";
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
    await delay(800);
    assert.equal(await card.count(), 0, "dismissed card never reappears on reload for same head");

    await element.locator('[data-testid="story-so-far-button"]').click();
    await element.locator('[data-testid="find-input"]').fill("Corwin");
    await element.locator('[data-testid="find-empty"]').waitFor({ state: "visible", timeout: 10_000 });
    await element.locator('[data-testid="find-clear"]').click();
    await page.keyboard.press("Escape");
    await element.locator('[data-testid="play-drawer"]').waitFor({ state: "detached", timeout: 10_000 });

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

    const retryStartPromise = page.waitForResponse(
      (candidate) =>
        candidate.request().method() === "POST" &&
        /\/api\/tavola\/campaigns\/[^/]+\/turns$/u.test(new URL(candidate.url()).pathname),
      { timeout: 30_000 },
    );
    void retryStartPromise.catch(() => undefined);
    await element.locator('[data-testid="act-retry"]').click();
    const retryResp = await retryStartPromise;
    assert.equal(retryResp.status(), 202);
    const retryBody = await retryResp.json();
    assert.notEqual(retryBody.requestId, failedStartBody.requestId, "Retry sends a fresh request id");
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

    const beforeCheckDetail = await readCampaignDetail(ctx, campaignId);
    assert.equal(beforeCheckDetail.progress?.headTurnId, unverifiedBody.turnId);
    const nodesBeforeCheck = beforeCheckDetail.progress?.nodeCount;
    const callsBeforeCheckAgain = provider.totalCalls();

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

    // --- Phone states at 390x700 ---
    await page.setViewportSize({ width: 390, height: 700 });
    await delay(300);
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

    const phoneHeadBefore = (await readCampaignDetail(ctx, campaignId)).progress?.headTurnId;
    const phoneActiveLineId = (await readCampaignDetail(ctx, campaignId)).progress?.activeLineId;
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
    const dockClassNow = (await element.locator(".play-ui .dock").getAttribute("class")) ?? "";
    if (dockClassNow.includes("tucked")) {
      await element.locator('[data-testid="dock-strip-write"]').click();
      await waitForCondition(
        async () =>
          !((await element.locator(".play-ui .dock").getAttribute("class")) ?? "").includes("tucked"),
        5_000,
        "phone dock expanded before typing",
      );
    }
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
    const phoneCardBox = await card.boundingBox();
    assert.ok(phoneCardBox && phoneCardBox.x >= 0 && phoneCardBox.x + phoneCardBox.width <= 390.5);
    const phoneCardText = (await card.textContent()) ?? "";
    for (const bad of ["Juniper Vale", "marmalade compass", "Lantern Jetty Phone Pier"]) {
      assert.equal(phoneCardText.includes(bad), false, `phone card hides ${bad}`);
    }
    // Frame card top at scroller top so header and primary actions sit in view.
    await element.evaluate((host) => {
      const root = host.shadowRoot;
      const c = root?.querySelector('[data-testid="welcome-back-card"]');
      const scroller = root?.querySelector('[data-testid="story-scroll"]');
      if (c && scroller) {
        const sr = scroller.getBoundingClientRect();
        scroller.scrollTop = Math.max(0, scroller.scrollTop + (c.getBoundingClientRect().top - sr.top) - 8);
      }
    });
    await capture("cp5-phone-390x700-welcome-back-unread.png", [
      '[data-testid="welcome-back-card"]',
      '[data-testid="welcome-back-new-turn"]',
    ]);
    await element.locator('[data-testid="welcome-back-close"]').click();
    await card.waitFor({ state: "detached", timeout: 10_000 });
    await page.setViewportSize({ width: 1440, height: 900 });

    assert.deepEqual(pageErrors, [], `no page errors during CP5 browser proof: ${pageErrors.join("; ")}`);

    return {
      summary:
        "Device-local monotonic read state per campaign and line, lazy-loaded cross-chapter Find and Story so far over reached public projections, Welcome back with unread New turn and browser-restart draft, bounded per-line drafts with pagehide flush and commit-only clearing, and Retry versus Check again passed on desktop and 390x700 phone.",
      screenshots,
      evidenceFiles: [],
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
