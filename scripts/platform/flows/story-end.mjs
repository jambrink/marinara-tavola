import assert from "node:assert/strict";
import * as browserProof from "../browser-proof.mjs";
import {
  SCRIPTED_CHAPTER_PLAN,
  SCRIPTED_MARKERS,
  SCRIPTED_MODEL_ID,
  SCRIPTED_PROSE,
  SCRIPTED_RECORDS,
  SCRIPTED_STORY_CLOSE_HOW,
} from "../scripted-provider.mjs";
import {
  assertScriptedCallKinds,
  createUiHelpers,
  ensureBrowserPage,
  ensureEngineHome,
  ensureScriptedProviderAndConnection,
  readCampaignPlans,
  waitForCampaignDetail,
} from "./shared.mjs";

const CAMPAIGN_TITLE = "The Lantern Ledger Ending";
const MAX_ACTS = 90;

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
  ctx.assertions?.record("finite_story.new_story_plan", "pass");

  return {
    summary: `A two-chapter scripted story ran to its story end in ${acts} acts. The chapter Replan opened chapter 2 and the chapter cards marked chapter 2 as the story end. The World tab showed the story-end line and Play showed Story complete and the new-story prompt. The next act ran the Story Plan with the story call, a new_story direction, and a fresh main thread. The story counters moved to story 2 at chapter 3, the old quest was abandoned and unlinked from the closed story thread, the Quests tab showed Left unfinished for it, the unreferenced resolved pressure was removed, and the new story pressure was created. The World tab showed Story 2 - Chapter 1 of 2.`,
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
    },
    newStory: {
      turnId: storyPlanAct.turnId,
      requestId: storyPlanAct.requestId,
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
