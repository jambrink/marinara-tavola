import assert from "node:assert/strict";
import * as browserProof from "../browser-proof.mjs";
import { SCRIPTED_MARKERS } from "../scripted-provider.mjs";
import { formatReaderTurnRoll } from "../../../src/client/reader/page.ts";
import { delay } from "../support.mjs";
import { waitForCondition } from "./shared.mjs";
import {
  createCp6Harness,
  assertCp6HarnessClean,
  closeCp6Harness,
  readStorageJson,
  readStorageRaw,
  liveRegionText,
  openLook,
  closeLookWithEscape,
  assertDrawerTabContainment,
  setHostReduce,
  readHostReduce,
  reducedClassPresent,
  installPhaseObserver,
  readPhasesAndStop,
  HINTS_KEY,
} from "./cp6-harness.mjs";

// Selectable CP6 step. The step creates its own campaign through the real
// Setup UI via createCp6Harness and owns its registered contexts, so it needs
// no fixture import and shares no mutable state with other steps.
export async function runCp6MotionStep(ctx) {
  const h = await ctx.phase("campaign", "Create the step campaign through the real Setup UI", () =>
    createCp6Harness(ctx, "cp6-motion-main", "CP6 Motion and Reveal Lantern Proof"),
  );
  ctx.assertions?.record("cp6_motion.campaign", "pass");
  const {
    page,
    element,
    provider,
    results,
    captureFull,
    openCp6Campaign,
    campaignId,
    nonGetApi,
    initialHostReduce,
    screenshots,
  } = h;
  try {
    // Shared by the motion and staged-reveal phases; declared at step scope so both phase closures can use it.
    const setLookMotion = async (whichTestId) => {
      await openLook(page, element);
      const btn = element.locator(`[data-testid="${whichTestId}"]`);
      if ((await btn.getAttribute("aria-pressed")) !== "true") await btn.click();
      await closeLookWithEscape(page, element);
    };

    await ctx.phase(
      "motion",
      "Motion Match Marinara/On follows the host store and device media live",
      async () => {
        // E. Motion Match Marinara / On, live host store subscription, device media,
        //    no Off, never writes Engine settings or localStorage fallback.
        await page.setViewportSize({ width: 1440, height: 900 });
        await page.emulateMedia({ reducedMotion: "no-preference" });
        await page.evaluate(
          () =>
            new Promise((r) => {
              requestAnimationFrame(() => requestAnimationFrame(r));
            }),
        );
        await openCp6Campaign();
        assert.ok(
          initialHostReduce !== null && typeof initialHostReduce === "boolean",
          "host reduceAmbientEffects boolean exposed",
        );
        assert.equal(await element.locator("script").count(), 0);

        const motionMatrix = [];

        await setHostReduce(page, false);
        await setLookMotion("motion-match");
        await page.emulateMedia({ reducedMotion: "no-preference" });
        await page.evaluate(
          () =>
            new Promise((r) => {
              requestAnimationFrame(() => requestAnimationFrame(r));
            }),
        );
        assert.equal(
          await reducedClassPresent(element),
          false,
          "Match with host off and device no-preference: motion allowed",
        );

        await setHostReduce(page, true);
        await waitForCondition(
          async () => await reducedClassPresent(element),
          5_000,
          "live host reduce true applies reduce-motion without reload",
        );
        motionMatrix.push({
          motion: "match",
          hostReduce: true,
          deviceReduce: false,
          reduced: await reducedClassPresent(element),
        });

        await setHostReduce(page, false);
        await waitForCondition(
          async () => !(await reducedClassPresent(element)),
          5_000,
          "live host reduce false removes reduce-motion without reload",
        );
        motionMatrix.push({
          motion: "match",
          hostReduce: false,
          deviceReduce: false,
          reduced: await reducedClassPresent(element),
        });

        // Device media query change with Match and host off.
        await page.emulateMedia({ reducedMotion: "reduce" });
        await waitForCondition(
          async () => await reducedClassPresent(element),
          5_000,
          "Match follows device prefers-reduced-motion",
        );
        motionMatrix.push({
          motion: "match",
          hostReduce: false,
          deviceReduce: true,
          reduced: await reducedClassPresent(element),
        });
        await page.emulateMedia({ reducedMotion: "no-preference" });
        await waitForCondition(
          async () => !(await reducedClassPresent(element)),
          5_000,
          "device back to no-preference removes reduce-motion",
        );

        // On forces reduction while host and device are both off, and never writes Engine settings/localStorage.
        await openLook(page, element);
        const motionLabels = await element.locator('[data-testid="motion-seg"] button').allTextContents();
        assert.deepEqual(
          motionLabels.map((s) => s.trim()),
          ["Match Marinara", "On"],
          "motion options are exactly Match Marinara and On",
        );
        const engineUiBeforeLookClick = await readStorageRaw(page, "marinara-engine-ui");
        await element.locator('[data-testid="motion-on"]').click();
        const hostWhileTavolaOn = await readHostReduce(page);
        const engineUiAfterOnClick = await readStorageRaw(page, "marinara-engine-ui");
        assert.equal(hostWhileTavolaOn, false, "Tavola On never wrote host reduceAmbientEffects");
        assert.equal(
          engineUiAfterOnClick,
          engineUiBeforeLookClick,
          "Tavola On never wrote Engine localStorage",
        );
        await closeLookWithEscape(page, element);
        assert.equal(
          await reducedClassPresent(element),
          true,
          "On forces reduce-motion with host and device off",
        );
        motionMatrix.push({ motion: "on", hostReduce: false, deviceReduce: false, reduced: true });

        // Device prefers-reduced-motion must not animate TumblingDie when motion is match + device reduce; also engine localStorage ignored.
        await setLookMotion("motion-match");
        assert.equal(await reducedClassPresent(element), false, "back to Match clears Tavola-only On");
        const poisonedUi = await page.evaluate(() => {
          const raw = window.localStorage.getItem("marinara-engine-ui");
          if (!raw) return null;
          const parsed = JSON.parse(raw);
          parsed.state.reduceAmbientEffects = true;
          window.localStorage.setItem("marinara-engine-ui", JSON.stringify(parsed));
          window.dispatchEvent(new StorageEvent("storage", { key: "marinara-engine-ui" }));
          return raw;
        });
        await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
        assert.equal(
          await reducedClassPresent(element),
          false,
          "editing Engine localStorage alone never changes Tavola motion",
        );
        if (poisonedUi !== null) {
          await page.evaluate((raw) => window.localStorage.setItem("marinara-engine-ui", raw), poisonedUi);
        }

        results.motion = {
          hostStoreAvailable: true,
          motionOptions: motionLabels.map((s) => s.trim()),
          matrix: motionMatrix,
          liveHostSubscriptionWithoutReload: true,
          tavolaOnLeftHostSettingFalse: hostWhileTavolaOn === false,
          tavolaOnLeftEngineLocalStorageUnchanged: engineUiAfterOnClick === engineUiBeforeLookClick,
          engineLocalStorageFallbackAbsent: true,
        };
        ctx.assertions?.record("cp6_motion.motion", "pass");
      },
    );

    await ctx.phase(
      "staged-reveal",
      "Staged instant reveal in both motion modes with modal focus containment",
      async () => {
        // F. Staged instant reveal in both motion modes, modal focus containment and
        //    focus retention during a reveal that completes under Look.
        await setHostReduce(page, false);
        await page.emulateMedia({ reducedMotion: "no-preference" });
        await setLookMotion("motion-match");
        await page.evaluate(
          (hintsKey) =>
            window.localStorage.setItem(
              hintsKey,
              JSON.stringify({ retiredIds: ["turn", "here"], turnId: null, hintId: null }),
            ),
          HINTS_KEY,
        );
        await browserProof.reloadTavola(page);
        await openCp6Campaign();

        const readerBeforeInstant1 = await ctx.api(
          `/api/tavola/campaigns/${encodeURIComponent(campaignId)}/reader`,
        );
        const preInstant1HeadId = readerBeforeInstant1.json.headTurnId;
        const preInstant1HeadTurn = readerBeforeInstant1.json.turns.find((t) => t.id === preInstant1HeadId);
        const locationBeforeInstant1 = preInstant1HeadTurn?.scene?.location ?? null;

        const instant1Text = `Cross the flooded stair before the surge climbs higher. ${SCRIPTED_MARKERS.checkInstant}`;
        const act1 = await browserProof.sendActViaUi(page, { kind: "do", text: instant1Text });
        const instant1TurnId = act1.body.turnId;
        const staged1 = element.locator('[data-testid="instant-check-card"]');
        await staged1.waitFor({ state: "visible", timeout: 45_000 });
        await waitForCondition(
          async () => (await element.locator(".play-ui .dock").getAttribute("data-reader-ready")) === "true",
          20_000,
          "first instant reader ready",
        );
        await waitForCondition(
          async () =>
            (await staged1.getAttribute("data-phase")) === "staged" &&
            !(await element.locator('[data-testid="instant-check-roll"]').isDisabled()),
          10_000,
          "first instant staged Roll enabled",
        );
        const article1 = element.locator(`article[data-turn-id="${instant1TurnId}"]`);
        assert.equal(
          await article1.locator('[data-testid="story"]').count(),
          0,
          "instant 1 prose concealed while staged",
        );
        assert.equal(
          await article1.locator('[data-testid="roll-result"]').count(),
          0,
          "instant 1 roll concealed while staged",
        );
        assert.equal(
          await element.locator('[data-testid="ideas"]').count(),
          0,
          "instant 1 Ideas held back while staged",
        );
        assert.equal(
          await staged1.locator("button").count(),
          1,
          "staged instant has only Roll button, no Back off",
        );

        // Staged location change: instant 1 really changes location on the server Turn, yet no hint
        // claims or displays while staged (and no scene hint/new-place disclosure).
        const readerStaged1 = await ctx.api(
          `/api/tavola/campaigns/${encodeURIComponent(campaignId)}/reader?tipTurnId=${encodeURIComponent(instant1TurnId)}`,
        );
        const turn1StagedView = readerStaged1.json.turns.find((t) => t.id === instant1TurnId);
        assert.equal(
          turn1StagedView?.scene?.location,
          "The Lantern Tower stair",
          "staged instant Turn carries a new location in stored data",
        );
        assert.notEqual(
          locationBeforeInstant1,
          turn1StagedView?.scene?.location,
          "staged instant really moved to a different location than before",
        );
        assert.equal(
          await element.locator("[data-hint]").count(),
          0,
          "no hint displays at all while location-changing instant is staged",
        );
        assert.equal(
          await element.locator('[data-testid="hint-scenes"]').count(),
          0,
          "A new place scene hint not shown before Roll",
        );
        assert.equal(
          await element.locator(".play-ui .hint-point").count(),
          0,
          "no hint target highlights while staged",
        );
        const stagedHintStorage1 = await readStorageJson(page, HINTS_KEY);
        assert.notEqual(
          stagedHintStorage1?.turnId ?? null,
          instant1TurnId,
          "staged Turn never claims a hint slot before Roll",
        );

        // Look modal over staged instant card traps focus on visible controls and keeps layout inert.
        await openLook(page, element);
        assert.equal(
          await element.evaluate((host) => host.shadowRoot.querySelector(".play-ui-layout")?.inert === true),
          true,
        );
        await assertDrawerTabContainment(page, element, 30, "Look over staged instant");
        await closeLookWithEscape(page, element);
        assert.equal(
          await element.locator("[data-hint]").count(),
          0,
          "still no hint display after closing Look while instant remains staged",
        );
        assert.equal(
          (await readStorageJson(page, HINTS_KEY))?.turnId ?? null,
          preInstant1HeadId,
          "closing Look over staged instant did not claim staged Turn",
        );

        // Non-reduced reveal triggered then Look opened before 600ms timer ends.
        await installPhaseObserver(page);
        nonGetApi.length = 0;
        const callsBeforeInstant1Reveal = provider.totalCalls();
        const rollBtn1 = element.locator('[data-testid="instant-check-roll"]');
        await rollBtn1.focus();
        await page.keyboard.press("Enter");
        await page.evaluate(() => {
          document
            .querySelector("marinara-capability-tavola")
            ?.shadowRoot?.querySelector('[data-testid="look-button"]')
            ?.click();
        });
        await element.locator('[data-testid="play-drawer"]').waitFor({ state: "visible", timeout: 5_000 });
        await article1.locator('[data-testid="roll-result"]').waitFor({ state: "visible", timeout: 10_000 });
        const phases1 = await readPhasesAndStop(page);
        assert.ok(
          phases1.includes("rolling"),
          `non-reduced reveal passed through rolling phase: ${JSON.stringify(phases1)}`,
        );

        const modalStillOpenAfterReveal = await element.evaluate((host) => {
          const root = host.shadowRoot;
          const dialog = root?.querySelector('[data-testid="play-drawer"]');
          const layout = root?.querySelector(".play-ui-layout");
          const active = root?.activeElement;
          return Boolean(dialog && layout?.inert && active && dialog.contains(active));
        });
        assert.equal(
          modalStillOpenAfterReveal,
          true,
          "reveal finishing under Look keeps focus inside modal and layout inert",
        );

        const readerAfter1 = await ctx.api(
          `/api/tavola/campaigns/${encodeURIComponent(campaignId)}/reader?tipTurnId=${encodeURIComponent(instant1TurnId)}`,
        );
        const turn1Reader = readerAfter1.json.turns.find((t) => t.id === instant1TurnId);
        const expectedLine1 = formatReaderTurnRoll(turn1Reader, readerAfter1.json.turns).line;
        await waitForCondition(
          async () => (await liveRegionText(element)).includes(expectedLine1),
          10_000,
          "non-reduced reveal under Look still announces stored roll line",
        );
        assert.deepEqual(nonGetApi, [], "staged reveal 1 made zero non-GET API requests");
        assert.equal(
          provider.totalCalls(),
          callsBeforeInstant1Reveal,
          "staged reveal 1 made zero model calls",
        );

        await closeLookWithEscape(page, element);
        const domOrder1 = await article1.evaluate((art) => {
          const result = art.querySelector('[data-testid="roll-result"]');
          const prose = art.querySelector('[data-testid="story"]');
          if (!result || !prose) return "missing";
          return result.compareDocumentPosition(prose) & Node.DOCUMENT_POSITION_FOLLOWING
            ? "result-before-prose"
            : "wrong";
        });
        assert.equal(domOrder1, "result-before-prose", "instant 1 result before prose in DOM order");
        assert.equal(await article1.locator('[data-testid="story"]').count(), 1);
        await element.locator('[data-testid="ideas"]').waitFor({ state: "visible", timeout: 10_000 });
        assert.equal(
          await element.locator('[data-testid="ideas"]').evaluate((d) => d.open),
          false,
          "Ideas return collapsed after reveal",
        );

        // After Roll reveal the scene hint may claim and show the new place on this Turn.
        const sceneHintAfterReveal = element.locator('[data-testid="hint-scenes"]');
        await sceneHintAfterReveal.waitFor({ state: "visible", timeout: 10_000 });
        assert.equal(await element.locator("[data-hint]").count(), 1, "only scene hint on revealed Turn");
        assert.equal(
          ((await sceneHintAfterReveal.locator(".first-note-kicker").textContent()) ?? "").trim(),
          "A new place",
          "scene hint shows A new place after reveal",
        );
        await waitForCondition(
          async () => {
            const slot = await readStorageJson(page, HINTS_KEY);
            return slot?.turnId === instant1TurnId && slot?.hintId === "scenes";
          },
          5_000,
          "scene hint claims revealed Turn after Roll",
        );
        await element.locator('[data-testid="hint-scenes-got-it"]').click();
        await waitForCondition(
          async () => (await element.locator('[data-testid="hint-scenes"]').count()) === 0,
          5_000,
          "scene hint dismissed after verification",
        );

        // Reduced motion via Look On (host and device both off) -> immediate reveal, same order and announcement.
        await setLookMotion("motion-on");
        assert.equal(await reducedClassPresent(element), true, "Look On active before second instant");
        assert.equal(
          await page.evaluate(() => window.matchMedia("(prefers-reduced-motion: reduce)").matches),
          false,
          "device media is no-preference",
        );
        assert.equal(await readHostReduce(page), false, "host setting still false");

        const instant2Text = `Cross the flooded stair before the surge climbs higher. ${SCRIPTED_MARKERS.checkInstant}`;
        const act2 = await browserProof.sendActViaUi(page, { kind: "do", text: instant2Text });
        const instant2TurnId = act2.body.turnId;
        const staged2 = element.locator('[data-testid="instant-check-card"]');
        await staged2.waitFor({ state: "visible", timeout: 45_000 });
        await waitForCondition(
          async () =>
            (await element.locator(".play-ui .dock").getAttribute("data-reader-ready")) === "true" &&
            (await staged2.getAttribute("data-phase")) === "staged" &&
            !(await element.locator('[data-testid="instant-check-roll"]').isDisabled()),
          20_000,
          "second instant staged Roll enabled under reduced motion",
        );
        const article2 = element.locator(`article[data-turn-id="${instant2TurnId}"]`);
        assert.equal(
          await article2.locator('[data-testid="story"]').count(),
          0,
          "instant 2 prose concealed while staged",
        );
        assert.equal(
          await article2.locator('[data-testid="roll-result"]').count(),
          0,
          "instant 2 roll concealed while staged",
        );

        await installPhaseObserver(page);
        nonGetApi.length = 0;
        const callsBeforeInstant2Reveal = provider.totalCalls();
        await element.locator('[data-testid="instant-check-roll"]').focus();
        await page.keyboard.press("Enter");
        await article2.locator('[data-testid="roll-result"]').waitFor({ state: "visible", timeout: 5_000 });
        const phases2 = await readPhasesAndStop(page);
        assert.equal(
          phases2.includes("rolling"),
          false,
          `reduced reveal skipped rolling phase: ${JSON.stringify(phases2)}`,
        );
        assert.equal(await staged2.count(), 0, "reduced reveal removed staged card immediately");

        const readerAfter2 = await ctx.api(
          `/api/tavola/campaigns/${encodeURIComponent(campaignId)}/reader?tipTurnId=${encodeURIComponent(instant2TurnId)}`,
        );
        const turn2Reader = readerAfter2.json.turns.find((t) => t.id === instant2TurnId);
        const expectedLine2 = formatReaderTurnRoll(turn2Reader, readerAfter2.json.turns).line;
        await waitForCondition(
          async () => (await liveRegionText(element)).includes(expectedLine2),
          10_000,
          "reduced reveal announces stored roll line",
        );
        const domOrder2 = await article2.evaluate((art) => {
          const result = art.querySelector('[data-testid="roll-result"]');
          const prose = art.querySelector('[data-testid="story"]');
          if (!result || !prose) return "missing";
          return result.compareDocumentPosition(prose) & Node.DOCUMENT_POSITION_FOLLOWING
            ? "result-before-prose"
            : "wrong";
        });
        assert.equal(domOrder2, "result-before-prose", "reduced reveal result before prose in DOM order");
        await element.locator('[data-testid="ideas"]').waitFor({ state: "visible", timeout: 10_000 });
        assert.equal(
          await element.locator('[data-testid="ideas"]').evaluate((d) => d.open),
          false,
          "reduced reveal Ideas collapsed",
        );
        assert.deepEqual(nonGetApi, [], "reduced staged reveal made zero non-GET API requests");
        assert.equal(
          provider.totalCalls(),
          callsBeforeInstant2Reveal,
          "reduced staged reveal made zero model calls",
        );
        assert.equal(
          (await article2.locator('[data-testid="roll-line"]').textContent())?.trim(),
          expectedLine2,
          "reduced reveal screen line equals stored formatter line",
        );

        await captureFull("cp6-instant-reduced-reveal-1440.png");
        await browserProof.reloadTavola(page);
        await openCp6Campaign();
        assert.equal(
          await element.locator('[data-testid="instant-check-card"]').count(),
          0,
          "reduced reveal persists across reload",
        );
        assert.equal(
          await element.locator(`article[data-turn-id="${instant2TurnId}"] [data-testid="story"]`).count(),
          1,
          "reduced reveal prose shown after reload",
        );

        // Mid-roll reduced motion: enabling reduced motion DURING active rolling clears the pending
        // 600ms timer and reveals immediately (same order/announcement, zero calls).
        // Covers (a) live host reduceAmbientEffects change and (b) Look On clicked mid-roll.
        const midRoll = {};
        for (const mode of ["host", "look"]) {
          await setHostReduce(page, false);
          await setLookMotion("motion-match");
          await page.emulateMedia({ reducedMotion: "no-preference" });
          await waitForCondition(
            async () => !(await reducedClassPresent(element)),
            5_000,
            `mid-roll ${mode}: Match non-reduced baseline`,
          );
          await openCp6Campaign();

          const actMid = await browserProof.sendActViaUi(page, {
            kind: "do",
            text: `Cross the flooded stair before the surge climbs higher. ${SCRIPTED_MARKERS.checkInstant}`,
          });
          const turnIdMid = actMid.body.turnId;
          const cardMid = element.locator('[data-testid="instant-check-card"]');
          await cardMid.waitFor({ state: "visible", timeout: 45_000 });
          await waitForCondition(
            async () =>
              (await cardMid.getAttribute("data-phase")) === "staged" &&
              !(await element.locator('[data-testid="instant-check-roll"]').isDisabled()) &&
              (await element.locator(".play-ui .dock").getAttribute("data-reader-ready")) === "true",
            20_000,
            `mid-roll ${mode}: staged Roll ready`,
          );
          const articleMid = element.locator(`article[data-turn-id="${turnIdMid}"]`);
          assert.equal(
            await articleMid.locator('[data-testid="roll-result"]').count(),
            0,
            `mid-roll ${mode}: result concealed before Roll`,
          );

          await installPhaseObserver(page);
          nonGetApi.length = 0;
          const callsBeforeMid = provider.totalCalls();

          await page.evaluate(
            ({ mode: whichMode, turnId: midTurnId }) => {
              const root = document.querySelector("marinara-capability-tavola")?.shadowRoot;
              if (!root) throw new Error("shadow root missing for mid-roll test");
              window.__cp6MidRollStart = performance.now();
              window.__cp6MidRollDone = null;
              window.__cp6MidObs?.disconnect();
              window.__cp6MidObs = new MutationObserver(() => {
                if (window.__cp6MidRollDone !== null) return;
                const art = root.querySelector(`article[data-turn-id="${midTurnId}"]`);
                if (art?.querySelector('[data-testid="roll-result"]')) {
                  window.__cp6MidRollDone = performance.now();
                  window.__cp6MidObs.disconnect();
                }
              });
              window.__cp6MidObs.observe(root, { childList: true, subtree: true });
              root.querySelector('[data-testid="instant-check-roll"]').click();
              if (whichMode === "host") {
                globalThis.__MARINARA_HOST__.stores.ui.setState({ reduceAmbientEffects: true });
              } else {
                root.querySelector('[data-testid="look-button"]').click();
              }
            },
            { mode, turnId: turnIdMid },
          );
          if (mode === "look") {
            await element.locator('[data-testid="motion-on"]').waitFor({ state: "visible", timeout: 3_000 });
            await element.evaluate((host) => {
              host.shadowRoot.querySelector('[data-testid="motion-on"]')?.click();
            });
          }

          await waitForCondition(
            async () => page.evaluate(() => window.__cp6MidRollDone !== null),
            5_000,
            `mid-roll ${mode}: reveal completed`,
          );
          const revealMs = await page.evaluate(() => window.__cp6MidRollDone - window.__cp6MidRollStart);
          await page.evaluate(() => window.__cp6MidObs?.disconnect());
          await readPhasesAndStop(page);
          assert.ok(
            revealMs < 500,
            `mid-roll ${mode} reveal finished without waiting out 600ms timer (took ${Math.round(revealMs)}ms)`,
          );
          assert.equal(await cardMid.count(), 0, `mid-roll ${mode} staged card removed`);

          const readerMid = await ctx.api(
            `/api/tavola/campaigns/${encodeURIComponent(campaignId)}/reader?tipTurnId=${encodeURIComponent(turnIdMid)}`,
          );
          const turnMidReader = readerMid.json.turns.find((t) => t.id === turnIdMid);
          const expectedLineMid = formatReaderTurnRoll(turnMidReader, readerMid.json.turns).line;
          await waitForCondition(
            async () => (await liveRegionText(element)).includes(expectedLineMid),
            10_000,
            `mid-roll ${mode}: stored roll line announced`,
          );
          assert.equal(
            ((await articleMid.locator('[data-testid="roll-line"]').textContent()) ?? "").trim(),
            expectedLineMid,
            `mid-roll ${mode}: screen roll line matches stored formatter`,
          );
          const orderMid = await articleMid.evaluate((art) => {
            const result = art.querySelector('[data-testid="roll-result"]');
            const prose = art.querySelector('[data-testid="story"]');
            if (!result || !prose) return "missing";
            return result.compareDocumentPosition(prose) & Node.DOCUMENT_POSITION_FOLLOWING
              ? "result-before-prose"
              : "wrong";
          });
          assert.equal(orderMid, "result-before-prose", `mid-roll ${mode}: result before prose in DOM`);

          if (mode === "look") {
            assert.equal(
              await reducedClassPresent(element),
              true,
              "Look On enabled reduce-motion during roll",
            );
            const modalKept = await element.evaluate((host) => {
              const root = host.shadowRoot;
              const dialog = root?.querySelector('[data-testid="play-drawer"]');
              const layout = root?.querySelector(".play-ui-layout");
              const active = root?.activeElement;
              return Boolean(
                dialog && layout?.inert && active && dialog.contains(active) && !active.closest("[inert]"),
              );
            });
            assert.equal(modalKept, true, "mid-roll Look On reveal keeps Look modal focus and inert layout");
            await closeLookWithEscape(page, element);
          } else {
            assert.equal(
              await reducedClassPresent(element),
              true,
              "host reduce change enabled reduce-motion",
            );
          }

          // Wait past the original 600ms timer to prove it never fires a second finish.
          await delay(700);
          assert.deepEqual(nonGetApi, [], `mid-roll ${mode}: zero non-GET API calls from reveal`);
          assert.equal(
            provider.totalCalls(),
            callsBeforeMid,
            `mid-roll ${mode}: zero model calls from reveal`,
          );
          assert.equal(await articleMid.locator('[data-testid="roll-result"]').count(), 1);
          assert.equal(
            (await liveRegionText(element)).includes(expectedLineMid),
            true,
            `mid-roll ${mode}: announcement unchanged after original timer window`,
          );
          await element.locator('[data-testid="ideas"]').waitFor({ state: "visible", timeout: 10_000 });
          assert.equal(await element.locator('[data-testid="ideas"]').evaluate((d) => d.open), false);

          midRoll[mode] = {
            revealMs: Math.round(revealMs),
            finishedBeforeTimerMs: 600,
            resultBeforeProse: true,
            exactStoredLine: true,
            announced: true,
            nonGetRequests: 0,
            modelCalls: 0,
          };
        }
        results.stagedMidRollMotion = midRoll;

        results.stagedReveal = {
          nonReduced: {
            sawRollingPhase: phases1.includes("rolling"),
            resultBeforeProse: domOrder1 === "result-before-prose",
            ideasCollapsedAfter: true,
            announcedRollLineUnderOpenModal: true,
            modalFocusKeptAndLayoutInert: modalStillOpenAfterReveal,
            nonGetRequests: 0,
            modelCalls: 0,
          },
          reducedOn: {
            skippedRollingPhase: !phases2.includes("rolling"),
            resultBeforeProse: domOrder2 === "result-before-prose",
            ideasCollapsedAfter: true,
            announcedRollLine: true,
            exactStoredLine: true,
            persistsAcrossReload: true,
            nonGetRequests: 0,
            modelCalls: 0,
          },
        };

        // Restore motion to Match Marinara for check hint segment.
        await setLookMotion("motion-match");
        ctx.assertions?.record("cp6_motion.staged_reveal", "pass");
      },
    );

    await assertCp6HarnessClean(ctx, h, "cp6-motion.json");
  } finally {
    await closeCp6Harness(h);
  }
  return {
    summary:
      "CP6 Motion offered only Match Marinara and On, followed live host reduceAmbientEffects and device prefers-reduced-motion without reload or Engine storage fallback, and staged instant reveal worked in both modes with identical stored result order and announcements, modal focus containment, and zero non-GET API requests.",
    cp6Motion: results,
    screenshots,
  };
}
