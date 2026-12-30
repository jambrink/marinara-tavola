import assert from "node:assert/strict";
import path from "node:path";
import * as browserProof from "../browser-proof.mjs";
import {
  SCRIPTED_CHAPTER_PLAN,
  SCRIPTED_MARKERS,
  SCRIPTED_MODEL_ID,
  SCRIPTED_PROSE,
  SCRIPTED_RECORDS,
  SCRIPTED_STORY_CLOSE_HOW,
  SCRIPTED_STORY_PLAN,
} from "../scripted-provider.mjs";
import {
  assertScriptedCallKinds,
  createUiHelpers,
  ensureBrowserPage,
  ensureEngineHome,
  ensureScriptedProviderAndConnection,
  openActiveCampaign,
  readCampaignPlans,
  waitForCampaignDetail,
  waitForCondition,
} from "./shared.mjs";

const CAMPAIGN_TITLE = "The Lantern Ledger Ending";
const MAX_ACTS = 90;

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

async function readGmTurn(ctx, campaignId, turnId, label) {
  const response = await ctx.api(
    `/api/tavola/campaigns/${encodeURIComponent(campaignId)}/turns/${encodeURIComponent(turnId)}?gm=1`,
  );
  assert.equal(response.status, 200, `${label} gm turn status`);
  assert.ok(response.json?.gm && typeof response.json.gm === "object", `${label} gm block present`);
  return response.json;
}

export async function runStoryEndStep(ctx) {
  const page = await ensureBrowserPage(ctx);
  const ui = createUiHelpers(ctx, page);
  const { element } = ui;
  const connection = await ensureScriptedProviderAndConnection(ctx);
  const provider = ctx.scriptedProvider;

  // Focused selections start on about:blank; load the Engine home first.
  await ensureEngineHome(page, ctx.engineBase);
  await browserProof.reloadTavola(page);
  await browserProof.waitForTavolaScreen(page);
  await browserProof.backToCampaigns(page);
  // No global-defaults reset: this flow picks its Narrator connection
  // explicitly in Setup, and the flows that exercise global defaults restore
  // their prior values in a finally block.
  await browserProof.newCampaignViaUi(page);
  await browserProof.fillSetupFields(page, {
    title: CAMPAIGN_TITLE,
    premise: "A fogbound harbor waits under a dark lantern tower.",
    tone: "tense and hopeful",
    writingDirections: "Keep the pace quick.",
    playerName: "Mara",
    playerDescription: "A ferry pilot who keeps the harbor watch.",
    contentBoundaries: "Harbor mystery.",
    storyPitch: "A finite harbor story that ends before dawn.",
  });
  const picked = await browserProof.selectConnectionViaUi(page, connection.displayName);
  assert.equal(picked.connectionText, SCRIPTED_MODEL_ID, "host picker shows the scripted model name");

  const callsBeforeOpening = provider.totalCalls();
  const started = await browserProof.startTypedCampaignViaUi(page);
  const campaignId = started.createBody.campaign.id;
  const openingTurnId = started.openingBody.turnId;
  const openingRequestId = started.openingBody.requestId;
  await element.locator('[data-testid="play-turn"]').waitFor({ state: "visible", timeout: 40_000 });
  await waitForCampaignDetail(
    ctx,
    campaignId,
    (detail) =>
      detail.progress?.headTurnId === openingTurnId &&
      detail.progress?.headRequestId === openingRequestId &&
      detail.progress?.inflightJobId === null,
    "story-end opening head",
    40_000,
  );
  const openingCalls = provider.callsSince(callsBeforeOpening);
  assertScriptedCallKinds(openingCalls, ["plan", "narrator", "records"], "story-end opening");
  const openingPlans = await readCampaignPlans(ctx, campaignId);
  assert.equal(openingPlans.plan.story, 1, "opening plan starts story 1");
  assert.equal(openingPlans.plan.storyStartChapter, 1, "opening story starts at chapter 1");
  assert.equal(openingPlans.plan.storyChapters, 2, "opening plan set a two-chapter story");
  assert.equal(openingPlans.plan.threads.length, 2, "opening plan has a main and a side thread");

  const sendWait = async (kind, text, label) => {
    const callsBefore = provider.totalCalls();
    const beforePlans = await readCampaignPlans(ctx, campaignId);
    // A staged instant Turn legitimately blocks the next action until its Roll
    // is revealed. Reveal that stored result before composing the next act.
    const stagedRoll = element.locator('[data-testid="instant-check-roll"]:visible');
    if ((await stagedRoll.count()) > 0) {
      await stagedRoll.click();
      await element
        .locator('[data-testid="instant-check-card"]')
        .waitFor({ state: "detached", timeout: 10_000 });
    }
    const actUi = await browserProof.sendActViaUi(page, { kind, text });
    const turnId = actUi.body.turnId;
    const requestId = actUi.body.requestId;
    assert.equal(
      actUi.requestBody?.expectedHeadRequestId,
      beforePlans.headRequestId,
      `${label} expected head`,
    );
    assert.deepEqual(actUi.requestBody?.action, { kind, text }, `${label} action payload`);
    await browserProof.waitForPlayAction(page, text, 40_000);
    const detail = await waitForCampaignDetail(
      ctx,
      campaignId,
      (candidate) =>
        candidate.progress?.headTurnId === turnId &&
        candidate.progress?.headRequestId === requestId &&
        candidate.progress?.inflightJobId === null,
      `${label} head`,
    );
    return { actUi, turnId, requestId, detail, calls: provider.callsSince(callsBefore), beforePlans };
  };

  const chapterCards = [];
  let acts = 0;
  let chapterReplanCount = 0;
  let closeCount = 0;
  let storyEndPlans = null;
  let chapterReplanTurnId = null;
  let chapterReplanLeftBehindMessage = null;

  while (storyEndPlans === null) {
    if (acts >= MAX_ACTS) {
      throw new Error(`The finite story did not end after ${MAX_ACTS} acts.`);
    }
    const plans = await readCampaignPlans(ctx, campaignId);
    const plan = plans.plan;
    const storyEndedNow =
      plan.mainVacant &&
      plan.pendingChapterEnd === null &&
      plan.chapter - plan.storyStartChapter >= plan.storyChapters;
    if (storyEndedNow) {
      storyEndPlans = plans;
      break;
    }
    const main = plan.mainVacant ? null : (plan.threads[0] ?? null);
    const endingChapter = plan.pendingChapterEnd !== null;
    const needsChapterReplan = plan.mainVacant && plan.pendingChapterEnd === null && !storyEndedNow;
    const closingFinale = main !== null && main.stage === "finale";
    const closingTurned = main !== null && main.stage === "turned" && plan.mainConclusionDue !== true;
    const close = closingFinale || closingTurned;
    const marker = close ? SCRIPTED_MARKERS.storyClose : SCRIPTED_MARKERS.storyIdle;
    const lead = closingFinale
      ? "Decide the lantern tower"
      : closingTurned
        ? "Face the tower keeper"
        : needsChapterReplan
          ? "Turn the page of the harbor story"
          : "Keep watch over the harbor";
    const text = `${lead}. ${marker}`;
    const act = await sendWait("do", text, `story act ${acts + 1}`);
    acts += 1;
    const kinds = act.calls.map((call) => call.callKind);
    const scenarios = act.calls.map((call) => call.scenario);
    if (needsChapterReplan) {
      assert.deepEqual(kinds, ["replan", "decision", "narrator", "records"], "chapter Replan act calls");
      assert.deepEqual(
        scenarios,
        ["chapterReplan", "storyIdle", "storyIdle", "storyIdle"],
        "chapter Replan act scenarios",
      );
      const gm = await readGmTurn(ctx, campaignId, act.turnId, "chapter Replan");
      assert.equal(gm.gm.planCall?.status, "replanned", "chapter Replan call status");
      assert.equal(gm.gm.planCall?.trigger, "chapter", "chapter Replan call trigger");
      assert.equal(gm.gm.chapterReplanCopy?.mode, "replan", "chapter Replan copy mode");
      assert.equal(gm.gm.chapterEnd, null, "chapter Replan act does not end a chapter");
      chapterReplanCount += 1;
      const oldSideIds = act.beforePlans.plan.threads.map((thread) => thread.id);
      for (const id of oldSideIds) {
        assert.ok(gm.gm.operations.threads.closed.includes(id), `chapter Replan closed old side ${id}`);
      }
      for (const side of act.beforePlans.plan.threads.filter((thread) => thread.inPlay)) {
        assert.ok(
          (gm.gm.notices ?? []).some(
            (notice) => notice.code === "thread_left_behind" && notice.message.includes(side.title),
          ),
          `chapter Replan added a left-behind notice for in-play side ${side.id}`,
        );
      }
      if (chapterReplanTurnId === null) {
        chapterReplanTurnId = act.turnId;
        const leftBehind = (gm.gm.notices ?? []).find((notice) => notice.code === "thread_left_behind");
        chapterReplanLeftBehindMessage = leftBehind?.message ?? null;
      }
      const afterPlans = await readCampaignPlans(ctx, campaignId);
      assert.equal(afterPlans.plan.mainVacant, false, "chapter Replan set a new main thread");
      const newMain = afterPlans.plan.threads[0];
      assert.equal(newMain.title, SCRIPTED_CHAPTER_PLAN.threads[0].title, "chapter Replan main title");
      assert.equal(newMain.secret, SCRIPTED_CHAPTER_PLAN.threads[0].secret, "chapter Replan main secret");
      assert.equal(newMain.stage, "open", "chapter Replan main starts open");
      const chapterPressure = afterPlans.pressures.find(
        (pressure) => pressure.name === SCRIPTED_CHAPTER_PLAN.pressures[0].name,
      );
      assert.ok(chapterPressure, "chapter Replan created its pressure");
      assert.equal(chapterPressure.id, "pressure:2", "chapter Replan pressure id");
      assert.equal(chapterPressure.status, "active", "chapter Replan pressure starts active");
    } else if (kinds[0] === "replan") {
      assert.deepEqual(kinds, ["replan", "decision", "narrator", "records"], `cold Replan act ${acts} calls`);
      assert.equal(scenarios[0], "replan", "cold Replan act scenario");
      const gm = await readGmTurn(ctx, campaignId, act.turnId, `cold Replan act ${acts}`);
      assert.equal(gm.gm.planCall?.status, "replanned", "cold Replan call status");
      assert.equal(gm.gm.planCall?.trigger, "cold", "cold Replan call trigger");
    } else {
      assert.deepEqual(kinds, ["decision", "narrator", "records"], `story act ${acts} calls`);
      assert.deepEqual(
        scenarios,
        [
          close ? "storyClose" : "storyIdle",
          close ? "storyClose" : "storyIdle",
          close ? "storyClose" : "storyIdle",
        ],
        `story act ${acts} scenarios`,
      );
    }
    if (close) {
      closeCount += 1;
      const gm = await readGmTurn(ctx, campaignId, act.turnId, `close act ${acts}`);
      const mainId = act.beforePlans.plan.threads[0]?.id;
      if (closingFinale) {
        assert.ok(
          gm.gm.operations.threads.closed.includes(mainId),
          `finale close sent the main thread id ${mainId} in closedThreads`,
        );
      } else {
        assert.ok(
          (gm.gm.notices ?? []).some((notice) => notice.code === "main_conclusion_due"),
          "turned close set the main conclusion due",
        );
        assert.equal(gm.gm.plan.mainConclusionDue, true, "turned close leaves mainConclusionDue true");
      }
    }
    if (endingChapter) {
      const turnResponse = await ctx.api(
        `/api/tavola/campaigns/${encodeURIComponent(campaignId)}/turns/${encodeURIComponent(act.turnId)}`,
      );
      assert.equal(turnResponse.status, 200, "chapter end turn status");
      const turn = turnResponse.json?.turn;
      assert.equal(turn?.kind, "act", "chapter end turn kind");
      if (turn?.chapterEnd !== null) {
        assert.ok(turn.chapterCard, "chapter end turn carries a chapter card");
        chapterCards.push(turn.chapterCard);
        await element.locator('[data-testid="chapter-card"]').waitFor({ state: "visible", timeout: 15_000 });
        assert.equal(
          ((await element.locator('[data-testid="chapter-card-title"]').textContent()) ?? "").trim(),
          turn.chapterCard.title,
          "Play shows the chapter card title",
        );
      }
    }
  }

  assert.equal(acts < MAX_ACTS, true, "the finite story reached its end within the act limit");
  assert.equal(chapterReplanCount, 1, "the story ran one chapter Replan between its chapters");
  assert.equal(closeCount, 4, "each chapter made a turned close attempt and a finale close");
  assert.equal(chapterCards.length, 2, "the story produced two chapter cards");
  assert.equal(chapterCards[0].title, "Story 1 · Chapter 1", "chapter 1 card title");
  assert.equal(chapterCards[0].story, 1, "chapter 1 card story");
  assert.equal(chapterCards[0].storyChapter, 1, "chapter 1 card story chapter");
  assert.equal(chapterCards[0].storyEnd, false, "chapter 1 card is not the story end");
  assert.equal(chapterCards[0].choice, SCRIPTED_STORY_CLOSE_HOW, "chapter 1 card carries the final choice");
  assert.ok(chapterCards[0].recaps.length > 0, "chapter 1 card lists recaps");
  assert.equal(chapterCards[1].title, "Story 1 · Chapter 2", "chapter 2 card title");
  assert.equal(chapterCards[1].storyChapter, 2, "chapter 2 card story chapter");
  assert.equal(chapterCards[1].storyEnd, true, "chapter 2 card is the story end");
  assert.equal(chapterCards[1].choice, SCRIPTED_STORY_CLOSE_HOW, "chapter 2 card carries the final choice");

  const endedPlan = storyEndPlans.plan;
  assert.equal(endedPlan.story, 1, "story end stays on story 1");
  assert.equal(endedPlan.chapter, 3, "two chapter ends advanced the global chapter to 3");
  assert.equal(endedPlan.storyStartChapter, 1, "story 1 started at chapter 1");
  assert.equal(endedPlan.storyChapters, 2, "story 1 has two chapters");
  assert.equal(endedPlan.mainVacant, true, "story end leaves the main seat vacant");
  assert.equal(endedPlan.pendingChapterEnd, null, "story end has no pending chapter end");
  assert.deepEqual(
    storyEndPlans.pressures.map((pressure) => pressure.id).sort(),
    ["pressure:1", "pressure:2"],
    "both story pressures survive the chapter ends",
  );
  assert.equal(
    storyEndPlans.pressures.every((pressure) => pressure.status === "resolved"),
    true,
    "chapter ends resolved every open pressure",
  );

  // Story-end UI: chapter card labels and World story line.
  assert.equal(
    ((await element.locator('[data-testid="chapter-card-story-end"]').textContent()) ?? "").trim(),
    "Story complete",
    "Play chapter card shows the story-end label",
  );
  assert.equal(
    ((await element.locator('[data-testid="chapter-card-story-continue"]').textContent()) ?? "").trim(),
    "The world goes on. Your next action starts a new story.",
    "Play chapter card shows the new-story prompt",
  );
  assert.equal(
    ((await element.locator('[data-testid="chapter-card-choice"]').textContent()) ?? "").trim(),
    `You chose: ${SCRIPTED_STORY_CLOSE_HOW}`,
    "Play chapter card shows the stored final choice",
  );
  await ui.capture("platform-finite-story-end.png", '[data-testid="chapter-card"]', {
    block: "center",
    mustBeVisible: ['[data-testid="chapter-card-story-end"]', '[data-testid="chapter-card-story-continue"]'],
  });
  await browserProof.openCampaignTab(page, "world");
  assert.equal(
    await ui.textOf("story-line"),
    "Story 1 complete. Your next action starts a new story.",
    "World tab shows the story-end line",
  );

  // Touch focus proof for Turn the page (item 4 focus site): in a real
  // hasTouch 390x700 context on the same campaign, activating the visible
  // turn-page button at the story-end chapter card opens the phone bar to
  // p = 1 and focuses the Say/Do group, never the textarea. The desktop
  // flow below keeps its own Turn the page + Story Plan path unchanged.
  const touchTurnPage = { checks: [], screenshot: null };
  {
    const touchContext = await ctx.browser.newContext({
      viewport: { width: 390, height: 700 },
      hasTouch: true,
      serviceWorkers: "block",
    });
    try {
      const touchPage = await touchContext.newPage();
      const touchEntry = ctx.browserRegistry.register(touchContext, touchPage, "story-end-touch");
      await ctx.browserRegistry.startTracing(touchEntry);
      const touchElement = touchPage.locator("marinara-capability-tavola").first();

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
        () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))),
      );
      await closeReleaseAnnouncement(touchPage);
      await openTavolaByKeyboard();
      await browserProof.waitForTavolaScreen(touchPage);
      await browserProof.closeMobileSidebar(touchPage);
      await openActiveCampaign(touchPage, campaignId);
      await browserProof.closeMobileSidebar(touchPage);
      await waitForCondition(
        async () =>
          (await touchElement.locator(".play-ui .dock").getAttribute("data-reader-ready")) === "true",
        20_000,
        "touch context story-end reader ready",
      );

      const readDockP = () =>
        touchElement.evaluate((host) => {
          const dock = host.shadowRoot?.querySelector(".play-ui .dock");
          return dock ? parseFloat(dock.getAttribute("data-p") ?? "1") : 1;
        });
      const readActiveInfo = () =>
        touchElement.evaluate((host) => {
          const root = host.shadowRoot;
          const active = root?.activeElement;
          return {
            testId: active?.getAttribute?.("data-testid") ?? null,
            className: active?.className ?? null,
            isIntentGroup: Boolean(active?.classList?.contains("intent-switch")),
            isTextarea: active?.getAttribute?.("data-testid") === "composer-text",
          };
        });

      const callsBeforeTouch = provider.totalCalls();
      const turnPageBtn = touchElement.locator('[data-testid="turn-page-button"]');
      await turnPageBtn.waitFor({ state: "visible", timeout: 15_000 });
      touchTurnPage.checks.push({ name: "touch-turn-page-available", value: true });

      // Blur first so we can prove the activation itself moves focus.
      await touchElement.evaluate((host) => {
        const active = host.shadowRoot?.activeElement;
        if (active instanceof HTMLElement) active.blur();
      });
      await touchPage.evaluate(
        () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))),
      );
      await turnPageBtn.click();

      await waitForCondition(
        async () => (await readDockP()) >= 0.99,
        8_000,
        "touch bar open at p=1 after Turn the page",
      );
      await waitForCondition(
        async () => (await readActiveInfo()).isIntentGroup,
        8_000,
        "touch Say/Do group focused after Turn the page",
      );
      const afterTurnPage = await readActiveInfo();
      assert.equal(afterTurnPage.isIntentGroup, true, "Say/Do group focused after Turn the page on touch");
      assert.equal(afterTurnPage.isTextarea, false, "textarea NOT focused after Turn the page on touch");
      const pAfterTurnPage = await readDockP();
      assert.ok(pAfterTurnPage >= 0.99, `bar at p=1 after Turn the page on touch (p=${pAfterTurnPage})`);

      // The draft stays empty: no text was entered in this fresh context.
      const composerText = await touchElement.locator('[data-testid="composer-text"]').inputValue();
      assert.equal(composerText, "", "touch composer draft stays empty after Turn the page");

      // Zero model calls and no horizontal overflow.
      assert.equal(provider.totalCalls(), callsBeforeTouch, "touch Turn the page made zero model calls");
      const overflow = await browserProof.measureTavolaOverflow(touchPage);
      assert.equal(overflow.ok, true, `no horizontal overflow in touch context: ${JSON.stringify(overflow)}`);

      touchTurnPage.checks.push({
        name: "touch-after-turn-page",
        value: {
          p: pAfterTurnPage,
          focus: afterTurnPage,
          draftEmpty: composerText === "",
          noOverflow: overflow.ok,
          zeroModelCalls: provider.totalCalls() === callsBeforeTouch,
        },
      });

      const shotName = "platform-finite-story-touch-turn-page-390x700.png";
      await browserProof.captureTavolaScreenshot(
        touchPage,
        path.join(ctx.evidenceDir, shotName),
        ".play-ui",
        { block: "center" },
      );
      touchTurnPage.screenshot = shotName;
    } finally {
      await touchContext.close().catch(() => undefined);
    }
  }

  await browserProof.openCampaignTab(page, "play");
  await element.locator('[data-testid="play-screen"]').waitFor({ state: "visible", timeout: 15_000 });
  const turnPageAfterWorld = element.locator('[data-testid="turn-page-button"]');
  if ((await turnPageAfterWorld.count()) > 0) {
    await turnPageAfterWorld.waitFor({ state: "visible", timeout: 15_000 });
    await turnPageAfterWorld.click();
  }
  await element.locator('[data-testid="composer-send"]').waitFor({ state: "visible", timeout: 15_000 });

  // The next fresh act runs the Story Plan and opens the new story.
  const storyPlanText = `Start the next story at the east quay. ${SCRIPTED_MARKERS.storyNew}`;
  const storyPlanAct = await sendWait("say", storyPlanText, "Story Plan act");
  const storyPlanCalls = storyPlanAct.calls;
  assertScriptedCallKinds(storyPlanCalls, ["plan", "decision", "narrator", "records"], "Story Plan act");
  assert.deepEqual(
    storyPlanCalls.map((call) => call.scenario),
    ["storyPlan", "storyNew", "storyNew", "storyNew"],
    "Story Plan act scenarios",
  );
  const storyPlanGm = await readGmTurn(ctx, campaignId, storyPlanAct.turnId, "Story Plan");
  assert.equal(storyPlanGm.gm.planCall?.status, "replanned", "Story Plan call status");
  assert.equal(storyPlanGm.gm.planCall?.trigger, "story", "Story Plan call trigger");
  assert.deepEqual(storyPlanGm.gm.direction, { kind: "new_story" }, "Story Plan act direction");
  assert.equal(storyPlanGm.gm.chapterReplanCopy?.mode, "story", "Story Plan copy mode");
  assert.equal(storyPlanGm.gm.chapterReplanCopy?.pressureCreate?.id, "pressure:3", "Story Plan pressure id");
  assert.equal(storyPlanGm.gm.chapterReplanCopy?.pressureNotice, null, "Story Plan pressure notice");
  assert.deepEqual(
    storyPlanGm.gm.chapterReplanCopy?.dropped,
    [],
    "Story Plan had no old side threads to drop",
  );
  assert.equal(storyPlanGm.gm.chapterEnd, null, "Story Plan act does not end a chapter");

  const newPlans = await readCampaignPlans(ctx, campaignId);
  const newPlan = newPlans.plan;
  assert.equal(newPlan.story, 2, "Story Plan advanced to story 2");
  assert.equal(newPlan.storyStartChapter, 3, "story 2 starts at the current chapter");
  assert.equal(newPlan.storyChapters, 2, "Story Plan set the new story length");
  assert.equal(newPlan.chapter, 3, "the global chapter keeps counting");
  assert.equal(newPlan.hook, SCRIPTED_STORY_PLAN.hook, "Story Plan stored the new hook");
  assert.equal(newPlan.opening, SCRIPTED_STORY_PLAN.opening, "Story Plan stored the new opening");
  assert.equal(newPlan.mainVacant, false, "Story Plan set a new main thread");
  assert.equal(newPlan.pendingChapterEnd, null, "Story Plan clears pendingChapterEnd");
  assert.equal(newPlan.closeHow, null, "Story Plan clears closeHow");
  assert.equal(newPlan.lastReplanAttemptStoryPoint, null, "Story Plan clears the failed replan stamp");
  assert.equal(newPlan.planOutputExhaustedAct, null, "Story Plan clears the output exhaustion stamp");
  assert.equal(newPlan.threads.length, 1, "Story Plan made one new main thread");
  const newMain = newPlan.threads[0];
  assert.equal(newMain.id, "thread:4", "Story Plan assigns the next code thread id");
  assert.equal(newMain.title, SCRIPTED_STORY_PLAN.threads[0].title, "Story Plan main title");
  assert.equal(newMain.secret, SCRIPTED_STORY_PLAN.threads[0].secret, "Story Plan main secret");
  assert.equal(newMain.stage, "open", "Story Plan main starts open");
  assert.equal(newMain.inPlay, false, "Story Plan main is not yet in play");
  assert.equal(newMain.stageAct, newPlan.actCount, "Story Plan main stage act is the current act");
  assert.equal(newMain.addedAct, newPlan.actCount, "Story Plan main added act is the current act");
  assert.equal(
    newPlan.threads.some((thread) => ["thread:1", "thread:2", "thread:3"].includes(thread.id)),
    false,
    "old story threads are gone from the new story plan",
  );
  assert.deepEqual(
    newPlans.pressures.map((pressure) => pressure.id),
    ["pressure:1", "pressure:3"],
    "Story Plan removed the unreferenced resolved pressure and added the new story pressure",
  );
  assert.equal(
    newPlans.pressures.find((pressure) => pressure.id === "pressure:1")?.status,
    "resolved",
    "the quest-linked resolved pressure stays",
  );
  const newPressure = newPlans.pressures.find((pressure) => pressure.id === "pressure:3");
  assert.equal(newPressure?.status, "active", "the new story pressure starts active");
  assert.equal(newPressure?.name, SCRIPTED_STORY_PLAN.pressures[0].name, "the new story pressure name");
  const oldQuest = newPlans.quests.find((quest) => quest.id === "quest:1");
  assert.equal(oldQuest?.threadId, null, "the old quest stays unlinked from the closed story thread");
  assert.equal(oldQuest?.pressureId, "pressure:1", "the old quest still references its pressure");
  assert.equal(
    storyPlanAct.detail.headTurn?.stateAfter?.quests?.find((quest) => quest.id === "quest:1")?.status,
    "abandoned",
    "the old quest is abandoned when its story thread closes",
  );

  // New story UI and prose.
  const newParagraphs = await element.locator('[data-testid="story"] p').allTextContents();
  assert.deepEqual(newParagraphs, SCRIPTED_PROSE.storyNew.split(/\n{2,}/u), "new story UI prose");
  assert.equal(
    ((await element.locator('[data-testid="play-recap"]').textContent()) ?? "").trim(),
    SCRIPTED_RECORDS.storyNew.recap,
    "new story UI recap",
  );
  assert.equal(
    await element.locator('[data-testid="chapter-card"]').count(),
    0,
    "new story has no story-end card",
  );
  assert.equal(
    ((await element.locator('[data-testid="turn-say"]').textContent()) ?? "").trim(),
    `"${storyPlanText}"`,
    "new story act shows its Say line",
  );
  await browserProof.openCampaignTab(page, "world");
  assert.equal(
    await ui.textOf("story-line"),
    "Story 2 · Chapter 1 of 2",
    "World tab shows the new story line",
  );
  await browserProof.openCampaignTab(page, "quests");
  const abandonedQuestCard = element.locator('[data-testid="quest-record"][data-record-id="quest:1"]');
  await abandonedQuestCard.waitFor({ state: "visible", timeout: 15_000 });
  const abandonedQuestText = (await abandonedQuestCard.textContent()) ?? "";
  assert.ok(
    abandonedQuestText.includes("Left unfinished"),
    "Quests tab shows the player-safe label for the abandoned quest",
  );
  assert.ok(
    !abandonedQuestText.includes("Abandoned"),
    "Quests tab never shows the raw stored status for the abandoned quest",
  );

  // GM notes UI: the internal thread_left_behind notice renders in the History
  // GM-notes section only when GM notes are on, and never in the public notices.
  // The gm-notes-toggle lives on the People/Quests/World/Facts campaign tabs,
  // not on History, so each toggle round-trips through the People tab.
  assert.ok(chapterReplanTurnId !== null, "chapter Replan turn id captured");
  assert.ok(chapterReplanLeftBehindMessage !== null, "chapter Replan left-behind message captured");

  const selectReplanTurnInHistory = async () => {
    await browserProof.openCampaignTab(page, "history");
    await element.locator('[data-testid="history-screen"]').waitFor({ state: "visible", timeout: 15_000 });
    await element.locator('[data-testid="history-loading"]').waitFor({ state: "detached", timeout: 15_000 });
    const entry = element
      .locator('[data-testid="history-path"]')
      .locator(`[data-testid="history-entry-${chapterReplanTurnId}"]`)
      .first();
    await entry.waitFor({ state: "visible", timeout: 15_000 });
    await entry.click();
    await waitForCondition(
      async () => (await entry.getAttribute("aria-pressed")) === "true",
      15_000,
      "History selected the chapter Replan turn",
    );
    await element
      .locator('[data-testid="history-selected-turn"]')
      .waitFor({ state: "visible", timeout: 15_000 });
    await element.locator('[data-testid="history-loading"]').waitFor({ state: "detached", timeout: 15_000 });
  };

  const setGmNotes = async (on) => {
    await browserProof.openCampaignTab(page, "people");
    const toggle = element.locator('[data-testid="gm-notes-toggle"]');
    await toggle.waitFor({ state: "visible", timeout: 15_000 });
    if ((await toggle.getAttribute("aria-pressed")) !== String(on)) {
      await toggle.click();
      await waitForCondition(
        async () => (await toggle.getAttribute("aria-pressed")) === String(on),
        10_000,
        `GM notes ${on ? "on" : "off"} for left-behind check`,
      );
    }
  };

  // GM notes off (default): select the chapter Replan turn in History and
  // assert no GM block, no internal notices, and no public duplication.
  await setGmNotes(false);
  await selectReplanTurnInHistory();
  assert.equal(
    await element.locator('[data-testid="history-turn-gm"]').count(),
    0,
    "GM notes off renders no GM block on the chapter Replan turn",
  );
  assert.equal(
    await element.locator('[data-testid="history-gm-internal-notices"]').count(),
    0,
    "GM notes off renders no internal notices",
  );
  const publicNoticesText = (
    await element.locator('[data-testid="history-turn-notices"]').allTextContents()
  ).join(" ");
  assert.equal(
    publicNoticesText.includes(chapterReplanLeftBehindMessage),
    false,
    "public notices never show the left-behind message",
  );

  // GM notes on: toggle on the People tab, then re-select the turn in History.
  await setGmNotes(true);
  await selectReplanTurnInHistory();
  await element.locator('[data-testid="history-turn-gm"]').waitFor({ state: "visible", timeout: 15_000 });
  const internalNotices = element.locator('[data-testid="history-gm-internal-notices"]');
  await internalNotices.waitFor({ state: "visible", timeout: 15_000 });
  const internalNoticesText = (await internalNotices.textContent()) ?? "";
  assert.ok(
    internalNoticesText.includes(chapterReplanLeftBehindMessage),
    "GM notes on shows the left-behind notice in the GM section",
  );
  // The public notices still do not duplicate the internal notice.
  const publicNoticesTextOn = (
    await element.locator('[data-testid="history-turn-notices"]').allTextContents()
  ).join(" ");
  assert.equal(
    publicNoticesTextOn.includes(chapterReplanLeftBehindMessage),
    false,
    "public notices still exclude the left-behind message with GM notes on",
  );

  // Restore GM notes off and return to Play.
  await setGmNotes(false);
  await browserProof.openCampaignTab(page, "play");
  await element.locator('[data-testid="composer-send"]').waitFor({ state: "visible", timeout: 15_000 });

  const campaignCalls = provider.callsSince(callsBeforeOpening);
  const knownCallKinds = ["pitch", "plan", "replan", "decision", "narrator", "records", "guided"];
  assert.deepEqual(
    campaignCalls.filter((call) => !knownCallKinds.includes(call.callKind)),
    [],
    "every campaign provider call has an expected call kind",
  );
  assert.deepEqual(
    campaignCalls.filter((call) => call.outcome !== "completed"),
    [],
    "every campaign provider call completed",
  );
  assert.equal(
    campaignCalls.filter((call) => call.callKind === "plan").length,
    2,
    "the campaign ran the opening Plan and the Story Plan",
  );
  assert.equal(provider.callsForScenario("chapterReplan").length, 1, "the campaign ran one chapter Replan");
  assert.equal(provider.callsForScenario("storyPlan").length, 1, "the campaign ran one Story Plan");

  // Record high-level required assertion outcomes. Each ID corresponds to a
  // major proof area verified by the assertions above; reaching this point
  // means every node:assert check in that area passed.
  ctx.assertions?.record("finite_story.chapter_progression", "pass");
  ctx.assertions?.record("finite_story.story_end_cards", "pass");
  ctx.assertions?.record("finite_story.touch_turn_page", "pass");
  ctx.assertions?.record("finite_story.new_story_plan", "pass");

  return {
    summary: `A two-chapter scripted story ran to its story end in ${acts} acts. The chapter Replan opened chapter 2 and the chapter cards marked chapter 2 as the story end. The World tab showed the story-end line and Play showed Story complete and the new-story prompt. A hasTouch 390x700 context activated Turn the page at the story-end card: the bar opened to p=1, the Say/Do group took focus, the textarea did not, the draft stayed empty, and there was no horizontal overflow. The next act ran the Story Plan with the story call, a new_story direction, and a fresh main thread. The story counters moved to story 2 at chapter 3, the old quest was abandoned and unlinked from the closed story thread, the Quests tab showed Left unfinished for it, the unreferenced resolved pressure was removed, and the new story pressure was created. The World tab showed Story 2 - Chapter 1 of 2.`,
    campaignId,
    campaignTitle: CAMPAIGN_TITLE,
    storyEnd: {
      acts,
      chapterReplanCalls: chapterReplanCount,
      closeActs: closeCount,
      chapterCards,
      worldLine: "Story 1 complete. Your next action starts a new story.",
      pressures: storyEndPlans.pressures.map((pressure) => ({
        id: pressure.id,
        status: pressure.status,
      })),
      touchTurnPage,
    },
    newStory: {
      turnId: storyPlanAct.turnId,
      requestId: storyPlanAct.requestId,
      planCall: {
        status: storyPlanGm.gm.planCall.status,
        trigger: storyPlanGm.gm.planCall.trigger,
      },
      direction: storyPlanGm.gm.direction,
      copyMode: storyPlanGm.gm.chapterReplanCopy.mode,
      story: newPlan.story,
      chapter: newPlan.chapter,
      storyStartChapter: newPlan.storyStartChapter,
      storyChapters: newPlan.storyChapters,
      mainThreadId: newMain.id,
      pressureIds: newPlans.pressures.map((pressure) => pressure.id),
      worldLine: "Story 2 · Chapter 1 of 2",
      providerCalls: storyPlanCalls.map((call) => ({
        callKind: call.callKind,
        scenario: call.scenario,
        outcome: call.outcome,
      })),
    },
    providerCalls: provider.summary(),
    screenshotChecks: ui.screenshotChecks,
    screenshots: ui.screenshots,
  };
}
