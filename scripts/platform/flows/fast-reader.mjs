import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import path from "node:path";
import * as browserProof from "../browser-proof.mjs";
import { SCRIPTED_MARKERS } from "../scripted-provider.mjs";
import { delay } from "../support.mjs";
import {
  createRegisteredContext,
  ensureScriptedProviderAndConnection,
  openActiveCampaign,
  readCampaignDetail,
  waitForCondition,
} from "./shared.mjs";
import { buildStoryLayoutFixture } from "./fixtures.mjs";
import { importFixtureEnvelope } from "./fixture-kit.mjs";

// Fast-tier compact reader smoke on a seeded fixture campaign. It proves the
// device-local reader wiring that pure and host tests cannot prove: an unread
// Welcome back with its no-spoiler rules, one Find jump with target visibility
// and focus, one draft reload, and one real cross-tab storage-event sync. The
// full tier covers this behavior with the deeper reader_return flow; this
// smoke keeps the same wiring alive on routine checkpoints.

const READ_STATE_PREFIX = "tavola:read:v1:";
const UNREAD_LOCATION = "The Lantern Tower stair";
const UNREAD_PERSON = "Sister Halden";
const LAST_READ_LOCATION = "The flooded lower streets";
const FIND_QUERY = "tide floods";

// Commits one act through the real API and waits for the job to commit. Used
// to create the unread Turn while the browser is away from the campaign.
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
    const job = jobResp.json;
    if (job?.status === "committed") {
      return { turnId: started.json.turnId ?? job.turnId, requestId };
    }
    if (job?.status === "failed" || job?.status === "cancelled") {
      throw new Error(`API act job ended ${job.status}: ${JSON.stringify(job.error)}`);
    }
    await delay(80);
  }
  throw new Error("API act job timed out");
}

export async function runFastReaderStep(ctx) {
  const connection = await ensureScriptedProviderAndConnection(ctx);
  const provider = ctx.scriptedProvider;
  assert.ok(provider, "scripted provider is available for the fast_reader step");

  // --- Phase 1: import the seeded story-layout fixture campaign ---
  const fixture = await ctx.phase(
    "fixture-import",
    "Import the independent story-layout fixture campaign",
    async () => {
      const built = buildStoryLayoutFixture();
      const imported = await importFixtureEnvelope(ctx, built.envelope, {
        label: "fast-reader story-layout fixture",
        connectionIds: {
          narratorConnectionId: connection.id,
          recordsConnectionId: connection.id,
          planConnectionId: connection.id,
        },
      });
      return {
        campaignId: imported.campaignId,
        headTurnId: imported.detail.progress?.headTurnId,
      };
    },
  );
  ctx.assertions?.record("fast_reader.fixture_import", "pass");
  const campaignId = fixture.campaignId;
  // The fixture head Turn before the unread act: the last-read anchor later.
  const lastReadTurnId = fixture.headTurnId;
  assert.ok(lastReadTurnId, "fixture head Turn id captured before the unread act");

  // A dedicated context gives the reader proofs clean device-local storage.
  const { context, page } = await createRegisteredContext(
    ctx,
    { viewport: { width: 1440, height: 900 } },
    "fast-reader-main",
  );
  const element = page.locator("marinara-capability-tavola").first();
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(String(error?.stack ?? error)));

  const scrollStoryToBottom = (targetPage, targetElement) =>
    targetElement.evaluate((host) => {
      const sc = host.shadowRoot?.querySelector('[data-testid="story-scroll"]');
      if (!sc) throw new Error("story scroller missing");
      sc.scrollTop = sc.scrollHeight;
      sc.dispatchEvent(new Event("scroll"));
    });

  const readStoredLineTurnIds = () =>
    page.evaluate((prefix) => {
      const raw = window.localStorage.getItem(`${prefix}`);
      if (!raw) return [];
      try {
        const parsed = JSON.parse(raw);
        return Object.values(parsed?.lines ?? {}).map((mark) => mark?.turnId ?? null);
      } catch {
        return [];
      }
    }, `${READ_STATE_PREFIX}${campaignId}`);

  try {
    await page.goto(`${ctx.engineBase}/`, { waitUntil: "domcontentloaded", timeout: 60_000 });
    await browserProof.dismissOnboarding(page);
    await browserProof.ensureTavolaOpen(page);
    await browserProof.waitForTavolaScreen(page);

    // --- Phase 2: unread Welcome back with no-spoiler rules ---
    let unreadTurnId = null;
    await ctx.phase("welcome-back", "Unread Welcome back shows no unread spoilers", async () => {
      await openActiveCampaign(page, campaignId);
      await waitForCondition(
        async () => (await element.locator(".play-ui .dock").getAttribute("data-reader-ready")) === "true",
        20_000,
        "fast-reader reader ready at the fixture head",
      );
      // Read every fixture Turn so the read anchor sits at the fixture head.
      await scrollStoryToBottom(page, element);
      await waitForCondition(
        async () => (await readStoredLineTurnIds()).includes(lastReadTurnId),
        10_000,
        "read mark persisted at the fixture head before leaving",
      );

      // Leave, commit one act through the API, and return to a fresh mount.
      await browserProof.backToCampaigns(page);
      const act = await sendActApi(ctx, campaignId, {
        kind: "say",
        text: `Ask Nerissa what she saw at the tower. ${SCRIPTED_MARKERS.act1}`,
      });
      unreadTurnId = act.turnId;
      await openActiveCampaign(page, campaignId);

      const card = element.locator('[data-testid="welcome-back-card"]');
      await card.waitFor({ state: "visible", timeout: 20_000 });
      assert.equal(await card.getAttribute("data-unread"), "true", "Welcome back opens over the unread Turn");
      await element
        .locator('[data-testid="welcome-back-new-turn"]')
        .waitFor({ state: "visible", timeout: 5_000 });
      const cardText = (await card.innerText()) ?? "";
      assert.equal(cardText.includes(UNREAD_LOCATION), false, "Welcome back hides the unread location");
      assert.equal(cardText.includes(UNREAD_PERSON), false, "Welcome back hides the unread person");
      // One canonical screenshot for the fast evidence set.
      await page.evaluate(
        () =>
          new Promise((resolve) => {
            requestAnimationFrame(() => requestAnimationFrame(resolve));
          }),
      );
      await page.screenshot({ path: path.join(ctx.evidenceDir, "fast-reader-welcome-back.png") });
      await element.locator('[data-testid="welcome-back-close"]').click();
      await card.waitFor({ state: "detached", timeout: 5_000 });

      // While the latest Turn is unread, the masthead and dock show the last
      // read Turn's material, never the unread Turn's location or person.
      const mastheadText = (await element.locator('[data-testid="masthead-here-button"]').innerText()) ?? "";
      assert.ok(mastheadText.includes(LAST_READ_LOCATION), "masthead shows the last read location");
      assert.equal(mastheadText.includes(UNREAD_LOCATION), false, "masthead hides the unread location");
      const hereBarLabel =
        (await element.locator('[data-testid="here-now-bar"]').getAttribute("aria-label")) ?? "";
      assert.equal(
        hereBarLabel.includes(UNREAD_LOCATION),
        false,
        "dock Here & Now hides the unread location",
      );
      assert.equal(hereBarLabel.includes(UNREAD_PERSON), false, "dock Here & Now hides the unread person");

      // The Here & Now drawer opened from the masthead keys to the last read
      // Turn while the latest Turn is unread.
      await element.locator('[data-testid="masthead-here-button"]').click();
      const herePanel = element.locator('[data-testid="here-now-panel"]');
      await herePanel.waitFor({ state: "visible", timeout: 10_000 });
      assert.equal(
        await herePanel.getAttribute("data-turn-id"),
        lastReadTurnId,
        "Here & Now keys to the last read Turn while the latest is unread",
      );
      const panelText = (await herePanel.innerText()) ?? "";
      assert.equal(panelText.includes(UNREAD_LOCATION), false, "Here & Now panel hides the unread location");
      await page.keyboard.press("Escape");
      await element.locator('[data-testid="play-drawer"]').waitFor({ state: "detached", timeout: 10_000 });
      ctx.assertions?.record("fast_reader.welcome_back", "pass");
    });

    // --- Phase 3: one draft survives a reload ---
    await ctx.phase("draft-reload", "Composer draft survives a page reload", async () => {
      const draftText = "Ask the warden about the spare key.";
      const composer = element.locator('[data-testid="composer-text"]');
      await composer.waitFor({ state: "visible", timeout: 15_000 });
      await composer.fill(draftText);
      await browserProof.reloadTavola(page);
      await browserProof.waitForPlay(page);
      await composer.waitFor({ state: "visible", timeout: 20_000 });
      await waitForCondition(
        async () => (await composer.inputValue()) === draftText,
        10_000,
        "composer draft restored after reload",
      );
      // The restored draft is device-local only: no model call and no head move.
      const detail = await readCampaignDetail(ctx, campaignId);
      assert.equal(detail.progress?.headTurnId, unreadTurnId, "draft reload never moved the head");
      ctx.assertions?.record("fast_reader.draft_reload", "pass");
    });

    // --- Phase 4: one real cross-tab storage-event sync ---
    await ctx.phase(
      "storage-sync",
      "A second tab's read write syncs through a real storage event",
      async () => {
        await element.locator('[data-testid="story-so-far-button"]').click();
        await element
          .locator('[data-testid="story-so-far-panel"]')
          .waitFor({ state: "visible", timeout: 10_000 });
        const readTrueBefore = await element
          .locator('[data-testid="story-so-far-recap"][data-read="true"]')
          .count();
        await page.evaluate((prefix) => {
          window.__fastReaderStorageEvents = 0;
          window.__fastReaderStorageListener = (event) => {
            if (event.key && event.key.startsWith(prefix)) window.__fastReaderStorageEvents += 1;
          };
          window.addEventListener("storage", window.__fastReaderStorageListener);
        }, READ_STATE_PREFIX);

        const tab2 = await context.newPage();
        try {
          const tab2Element = tab2.locator("marinara-capability-tavola").first();
          await tab2.goto(`${ctx.engineBase}/`, { waitUntil: "domcontentloaded", timeout: 60_000 });
          await browserProof.dismissOnboarding(tab2);
          await browserProof.ensureTavolaOpen(tab2);
          await browserProof.waitForTavolaScreen(tab2);
          await openActiveCampaign(tab2, campaignId);
          await waitForCondition(
            async () =>
              (await tab2Element.locator(".play-ui .dock").getAttribute("data-reader-ready")) === "true",
            20_000,
            "second tab reader ready",
          );
          // The second tab reads to the bottom: its read write fires a real
          // storage event in the first tab, which merges it without a reload.
          await scrollStoryToBottom(tab2, tab2Element);
          await waitForCondition(
            async () => (await page.evaluate(() => window.__fastReaderStorageEvents ?? 0)) >= 1,
            10_000,
            "real cross-tab storage event arrived on the first tab",
          );
          await waitForCondition(
            async () =>
              (await element.locator('[data-testid="story-so-far-recap"][data-read="true"]').count()) >
              readTrueBefore,
            10_000,
            "first tab unlocked the newly read recap from the storage event without a reload",
          );
        } finally {
          await tab2.close().catch(() => undefined);
          await page.evaluate(() => {
            if (window.__fastReaderStorageListener) {
              window.removeEventListener("storage", window.__fastReaderStorageListener);
            }
            delete window.__fastReaderStorageListener;
            delete window.__fastReaderStorageEvents;
          });
        }
        ctx.assertions?.record("fast_reader.storage_sync", "pass");
      },
    );

    // --- Phase 5: one Find jump with target visibility and focus ---
    await ctx.phase("find-jump", "Find jumps to a read Turn with visibility and focus", async () => {
      const callsBeforeFind = provider.totalCalls();
      const headBeforeFind = (await readCampaignDetail(ctx, campaignId)).progress?.headTurnId;
      const findInput = element.locator('[data-testid="find-input"]');
      await findInput.waitFor({ state: "visible", timeout: 10_000 });
      await findInput.fill(FIND_QUERY);
      const resultRow = element.locator(`[data-testid="find-result"][data-turn-id="${lastReadTurnId}"]`);
      await waitForCondition(
        async () => (await resultRow.count()) > 0,
        10_000,
        "Find returns the read Turn recap",
      );
      await resultRow.first().click();
      await waitForCondition(
        async () =>
          (await element.evaluate((host) => host.shadowRoot?.activeElement?.getAttribute("data-turn-id"))) ===
          lastReadTurnId,
        10_000,
        "Find selection focuses the target Turn article",
      );
      const box = await element.evaluate((host, turnId) => {
        const root = host.shadowRoot;
        const sc = root?.querySelector('[data-testid="story-scroll"]');
        const art = root?.querySelector(`article[data-turn-id="${turnId}"]`);
        if (!sc || !art) return null;
        const sr = sc.getBoundingClientRect();
        const ar = art.getBoundingClientRect();
        const visibleHeight = Math.max(0, Math.min(ar.bottom, sr.bottom) - Math.max(ar.top, sr.top));
        return {
          inside: ar.top >= sr.top - 4 && visibleHeight >= Math.min(ar.height, sr.height) * 0.5,
        };
      }, lastReadTurnId);
      assert.ok(
        box?.inside === true,
        `Find target article inside the scroller viewport: ${JSON.stringify(box)}`,
      );
      assert.equal(
        (await readCampaignDetail(ctx, campaignId)).progress?.headTurnId,
        headBeforeFind,
        "Find navigation never moved the head",
      );
      assert.equal(provider.totalCalls(), callsBeforeFind, "Find made zero model calls");
      ctx.assertions?.record("fast_reader.find_jump", "pass");
    });
  } finally {
    await context.close().catch(() => undefined);
  }

  assert.deepEqual(pageErrors, [], `no uncaught page errors during fast_reader: ${pageErrors.join(" | ")}`);

  return {
    summary:
      "A seeded fixture campaign proved an unread Welcome back with no-spoiler masthead, dock, and Here & Now rules, one Find jump with target visibility and focus, one draft reload, and one real cross-tab storage-event sync.",
    campaignId,
  };
}
