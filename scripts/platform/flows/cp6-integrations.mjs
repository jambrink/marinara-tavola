import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import path from "node:path";
import * as browserProof from "../browser-proof.mjs";
import { SCRIPTED_MARKERS } from "../scripted-provider.mjs";
import { delay } from "../support.mjs";
import {
  createRegisteredContext,
  openActiveCampaign,
  waitForCampaignDetail,
  waitForCondition,
} from "./shared.mjs";
import {
  createCp6Harness,
  assertCp6HarnessClean,
  closeCp6Harness,
  readStorageJson,
  readStorageRaw,
  ensurePhoneDockExpandedLocal,
  HINTS_KEY,
} from "./cp6-harness.mjs";

// Selectable CP6 step. The step creates its own campaign through the real
// Setup UI via createCp6Harness and owns its registered contexts, so it needs
// no fixture import and shares no mutable state with other steps.
export async function runCp6IntegrationsStep(ctx) {
  const h = await ctx.phase("campaign", "Create the step campaign through the real Setup UI", () =>
    createCp6Harness(ctx, "cp6-integrations-main", "CP6 Integrations Lantern Proof"),
  );
  ctx.assertions?.record("cp6_integrations.campaign", "pass");
  const {
    page,
    element,
    provider,
    results,
    screenshots,
    openCp6Campaign,
    campaignId,
    pageErrors,
    consoleErrors,
    context: cp6Context,
  } = h;
  try {
    await ctx.phase(
      "phone-hints",
      "Fresh phone first-turn hint on the tucked dock with the 200% text budget",
      async () => {
        // I. Fresh 390x700 phone first-turn hint on tucked dock, Here & Now target,
        //    phone Got it focus (no keyboard), r20 hint-slot bounds at 200% zoom with
        //    prose still visible, and no-keyboard dismiss on expanded dock.
        const { context: phoneContext, page: pPage } = await createRegisteredContext(
          ctx,
          {
            viewport: { width: 390, height: 700 },
            serviceWorkers: "block",
          },
          "cp6-phone",
        );
        const pElement = pPage.locator("marinara-capability-tavola").first();
        pPage.on("pageerror", (error) => pageErrors.push(String(error?.message ?? error)));
        pPage.on("console", (message) => {
          if (message.type() === "error") consoleErrors.push("phone: " + message.text());
        });
        let initialHostFont = 17;
        try {
          await pPage.goto(`${ctx.engineBase}/`, { waitUntil: "domcontentloaded", timeout: 60_000 });
          await browserProof.dismissOnboarding(pPage);
          await pPage.evaluate(
            () =>
              new Promise((r) => {
                requestAnimationFrame(() => requestAnimationFrame(r));
              }),
          );
          await browserProof.dismissReleaseAnnouncement(pPage);
          await pPage.reload({ waitUntil: "domcontentloaded", timeout: 60_000 });
          await browserProof.ensureTavolaOpen(pPage);
          await browserProof.waitForTavolaScreen(pPage);
          initialHostFont = await pPage.evaluate(
            () => globalThis.__MARINARA_HOST__?.stores?.ui?.getState?.().fontSize ?? 17,
          );

          // Create campaign at wide size for setup speed, then mount Play fresh at 390x700 tucked.
          await pPage.setViewportSize({ width: 1440, height: 900 });
          await browserProof.waitForViewportSettled(pPage, 1440, 900);
          await browserProof.backToCampaigns(pPage);
          // No global-defaults reset: the Narrator connection is picked explicitly.
          await browserProof.newCampaignViaUi(pPage);
          await browserProof.fillSetupFields(pPage, {
            title: "CP6 Phone First Turn Harbor",
            premise: "A ferry keeper records tide marks along a quiet stone harbor.",
            tone: "quiet mystery",
            writingDirections: "Keep scenes short and clear.",
            playerName: "Mara",
            playerDescription: "A ferry keeper checking tide marks.",
            contentBoundaries: "No graphic harm.",
            storyPitch: "Mara follows tide marks along the harbor wall toward the dark lantern tower.",
          });
          await browserProof.selectConnectionViaUi(pPage, "Tavola scripted provider");
          const pStarted = await browserProof.startTypedCampaignViaUi(pPage);
          const pCampaignId = pStarted.createBody.campaign.id;
          const pOpeningTurnId = pStarted.openingBody.turnId;
          await waitForCampaignDetail(
            ctx,
            pCampaignId,
            (detail) =>
              detail.progress?.headTurnId === pOpeningTurnId && detail.progress?.inflightJobId === null,
            "phone campaign opening commit",
            45_000,
          );

          await pPage.setViewportSize({ width: 390, height: 700 });
          await browserProof.waitForViewportSettled(pPage, 390, 700);
          await browserProof.closeMobileSidebar(pPage);
          // Fresh first-time hint storage so first claim happens on phone at first mount after reload.
          await pPage.evaluate((key) => window.localStorage.removeItem(key), HINTS_KEY);
          await pPage.reload({ waitUntil: "domcontentloaded", timeout: 60_000 });
          await browserProof.ensureTavolaOpen(pPage);
          await browserProof.waitForTavolaScreen(pPage);
          await openActiveCampaign(pPage, pCampaignId);
          await waitForCondition(
            async () =>
              (await pElement.locator(".play-ui .dock").getAttribute("data-reader-ready")) === "true",
            20_000,
            "phone opening reader ready",
          );

          const compactAtStart = await pElement.evaluate((host) => {
            const dock = host.shadowRoot?.querySelector(".play-ui .dock");
            return dock ? parseFloat(dock.getAttribute("data-p") ?? "1") < 0.5 : false;
          });
          assert.equal(compactAtStart, true, "phone dock starts compact on fresh 390x700 mount");

          const pTurnHint = pElement.locator('[data-testid="hint-turn"]');
          await pTurnHint.waitFor({ state: "visible", timeout: 15_000 });
          const pSlot = await readStorageJson(pPage, HINTS_KEY);
          assert.equal(
            pSlot.hintId,
            "turn",
            "first-turn hint claims opening Turn on tucked phone, not records",
          );
          assert.equal(pSlot.turnId, pOpeningTurnId, "first-turn slot keyed to opening Turn ID");

          const phoneTuckedGeometry = await pElement.evaluate((host) => {
            const root = host.shadowRoot;
            const strip = root.querySelector('[data-testid="dock-strip-write"]');
            const hint = root.querySelector('[data-testid="hint-turn"]');
            const slot = root.querySelector(".hint-slot");
            const ok = root.querySelector('[data-testid="hint-turn-got-it"]');
            const maxHeightPx = slot ? parseFloat(getComputedStyle(slot).maxHeight) : 0;
            return {
              innerHeight: window.innerHeight,
              stripHighlighted: Boolean(strip?.classList.contains("hint-point")),
              stripVisible: Boolean(strip && strip.getClientRects().length > 0),
              hintText: hint?.querySelector(".first-note-text")?.textContent ?? "",
              gotItHeight: ok?.getBoundingClientRect().height ?? 0,
              slotMaxHeightPx: maxHeightPx,
              slotMaxVhRatio: window.innerHeight > 0 ? maxHeightPx / window.innerHeight : 0,
              slotOverflowY: slot ? getComputedStyle(slot).overflowY : "",
              slotOverscroll: slot ? getComputedStyle(slot).overscrollBehavior : "",
            };
          });
          assert.equal(
            phoneTuckedGeometry.stripHighlighted,
            true,
            "turn hint highlights dock-strip Write target",
          );
          assert.equal(phoneTuckedGeometry.stripVisible, true, "dock-strip Write target is visible");
          assert.ok(phoneTuckedGeometry.hintText.includes("Write"), "narrow copy names Write target");
          assert.ok(phoneTuckedGeometry.gotItHeight >= 44, "phone Got it touch target at least 44px");
          assert.ok(
            Math.abs(phoneTuckedGeometry.slotMaxVhRatio - 0.3) <= 0.01,
            "hint-slot max-height is 30vh",
          );
          assert.equal(phoneTuckedGeometry.slotOverflowY, "auto", "hint-slot overflow-y auto");
          assert.ok(
            phoneTuckedGeometry.slotOverscroll.includes("contain"),
            "hint-slot overscroll-behavior contain",
          );

          // Dismiss tucked dock hint: focus lands on Write strip button, never textarea, no keyboard shrink.
          await pElement.locator('[data-testid="hint-turn-got-it"]').click();
          await waitForCondition(
            async () =>
              pElement.evaluate(
                (host) => host.shadowRoot?.activeElement?.getAttribute("data-testid") === "dock-strip-write",
              ),
            5_000,
            "tucked phone Got it focuses dock-strip Write button",
          );
          const tuckedFocus = await pElement.evaluate((host) => ({
            tag: host.shadowRoot?.activeElement?.tagName ?? null,
            testId: host.shadowRoot?.activeElement?.getAttribute("data-testid") ?? null,
            innerHeight: window.innerHeight,
          }));
          assert.equal(tuckedFocus.tag, "BUTTON", "tucked dismiss focus is a button, not textarea");
          assert.equal(tuckedFocus.innerHeight, 700, "tucked dismiss did not open keyboard viewport shrink");

          // Scroll to live bottom to mark opening Turn read so its Here & Now context
          // remains available once Turn 2 arrives, and verify masthead control exists.
          await pElement.evaluate((host) => {
            const sc = host.shadowRoot.querySelector('[data-testid="story-scroll"]');
            sc.scrollTo({ top: sc.scrollHeight, behavior: "instant" });
            sc.dispatchEvent(new Event("scroll"));
          });
          await pElement.locator('[data-testid="masthead-here-button"]').waitFor({
            state: "visible",
            timeout: 8_000,
          });

          // Use the Write strip (explicit click) and take one action to reach a
          // Turn with Here & Now hint. At the live bottom the gradual bar already
          // holds p=1 in follow mode and the strip is inert (p > 0.8), so the
          // composer is already open; only tap the strip when the bar is compact
          // enough for the strip to be visible and non-inert.
          const stripClickable = await pElement.evaluate((host) => {
            const dock = host.shadowRoot?.querySelector(".play-ui .dock");
            const strip = host.shadowRoot?.querySelector('[data-testid="dock-strip-write"]');
            if (!dock || !strip) return false;
            const p = parseFloat(dock.getAttribute("data-p") ?? "1");
            return p <= 0.8 && strip.getBoundingClientRect().height > 4;
          });
          if (stripClickable) {
            await pElement.locator('[data-testid="dock-strip-write"]').click();
            await browserProof.waitForStableGeometry(pPage, ".play-ui .dock");
          }
          const phoneAct = await browserProof.sendActViaUi(pPage, {
            kind: "do",
            text: `Check the tide mark by the post. ${SCRIPTED_MARKERS.storyIdle}`,
          });
          await waitForCampaignDetail(
            ctx,
            pCampaignId,
            (detail) =>
              detail.progress?.headTurnId === phoneAct.body.turnId && detail.progress?.inflightJobId === null,
            "phone second Turn commit",
            45_000,
          );
          await waitForCondition(
            async () =>
              (await pElement.locator(".play-ui .dock").getAttribute("data-reader-ready")) === "true",
            20_000,
            "phone second Turn reader ready",
          );
          await browserProof.closeMobileSidebar(pPage);
          const hereHint = pElement.locator('[data-testid="hint-here"]');
          await hereHint.waitFor({ state: "visible", timeout: 15_000 });

          // The proof intends the tucked-phone masthead case: on compact phones
          // the "here" hint targets masthead-here-button when the dock is tucked
          // (p < 0.2, composer inert) and here-bar when the dock is open
          // (p >= 0.2). After the second Turn commits at the live bottom the bar
          // is in follow mode at p=1, so the hint initially targets here-bar.
          // Establish the tucked state deterministically with real wheel input:
          // scroll up away from the live bottom until p drops below 0.2, then
          // wait for the hint target to flip to the masthead control. The "here"
          // hint stays relevant while tucked because mastHereVisible remains true
          // and the Turn slot is already claimed by "here".
          const wheelStoryUp = async (dy, steps = 1) => {
            const box = await pElement.evaluate((host) => {
              const sc = host.shadowRoot?.querySelector('[data-testid="story-scroll"]');
              if (!sc) return null;
              const r = sc.getBoundingClientRect();
              return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
            });
            if (!box) throw new Error("phone story scroller not found for wheel input");
            await pPage.mouse.move(box.x, box.y);
            for (let step = 0; step < steps; step += 1) {
              await pPage.mouse.wheel(0, dy);
              await delay(80);
            }
          };

          // Scroll up in bounded increments until the dock tucks (p < 0.2) and
          // the masthead Here & Now button carries the hint-point highlight.
          // Each wheel step is real input; the condition wait between steps is
          // bounded polling, not a fixed settle delay.
          let tuckedState = null;
          const tuckDeadline = Date.now() + 15_000;
          while (Date.now() < tuckDeadline) {
            tuckedState = await pElement.evaluate((host) => {
              const root = host.shadowRoot;
              const mast = root.querySelector('[data-testid="masthead-here-button"]');
              const dock = root.querySelector(".play-ui .dock");
              return {
                dockP: dock ? parseFloat(dock.getAttribute("data-p") ?? "") : null,
                mastHighlighted: Boolean(mast?.classList.contains("hint-point")),
                mastVisible: Boolean(mast && mast.getClientRects().length > 0),
                hintStillVisible: Boolean(root.querySelector('[data-testid="hint-here"]')),
              };
            });
            if (
              tuckedState.dockP !== null &&
              tuckedState.dockP < 0.2 &&
              tuckedState.mastHighlighted &&
              tuckedState.hintStillVisible
            ) {
              break;
            }
            await wheelStoryUp(-240, 2);
          }

          const hereTuckedTarget = tuckedState;
          assert.ok(
            hereTuckedTarget.dockP !== null && !Number.isNaN(hereTuckedTarget.dockP),
            `phone dock exposes gradual data-p on second Turn (got ${hereTuckedTarget.dockP})`,
          );
          assert.ok(
            hereTuckedTarget.dockP < 0.2,
            `phone dock tucked below p=0.2 for the masthead hint case (got ${hereTuckedTarget.dockP})`,
          );
          assert.equal(
            hereTuckedTarget.hintStillVisible,
            true,
            "Here & Now hint stays visible while the dock is tucked",
          );
          assert.equal(
            hereTuckedTarget.mastHighlighted,
            true,
            "Here & Now hint highlights reachable masthead control",
          );
          assert.equal(hereTuckedTarget.mastVisible, true, "masthead Here & Now target visible");

          // 200% host text size with phone dock hint visible: 30vh slot bounds and visible prose remain.
          await pPage.evaluate(() => {
            globalThis.__MARINARA_HOST__?.stores?.ui?.setState?.({ fontSize: 34 });
          });
          await waitForCondition(
            async () => pPage.evaluate(() => getComputedStyle(document.documentElement).fontSize === "34px"),
            10_000,
            "host root font size 34px at 200% text",
          );
          await hereHint.waitFor({ state: "visible", timeout: 10_000 });
          await pPage.evaluate(
            () =>
              new Promise((r) => {
                requestAnimationFrame(() => requestAnimationFrame(r));
              }),
          );
          const measureZoomHintBudget = (doScrollProbe) =>
            pElement.evaluate((host, doProbe) => {
              const root = host.shadowRoot;
              const sc = root.querySelector('[data-testid="story-scroll"]');
              const slot = root.querySelector(".hint-slot");
              const hint = root.querySelector(".hint-slot [data-hint]");
              const dockFoot = root.querySelector(".dock-foot");
              const dockInner = root.querySelector(".dock-inner");
              const dock = root.querySelector(".play-ui .dock");
              const strip = root.querySelector('[data-testid="dock-strip-write"]');
              if (!sc || !slot || !hint || !dockFoot || !dockInner || !dock) return { missing: true };

              const intersectRect = (a, b) => {
                const top = Math.max(a.top, b.top);
                const bottom = Math.min(a.bottom, b.bottom);
                const left = Math.max(a.left, b.left);
                const right = Math.min(a.right, b.right);
                return {
                  top,
                  bottom,
                  left,
                  right,
                  height: Math.max(0, bottom - top),
                  width: Math.max(0, right - left),
                };
              };
              // Real visible intersection: window viewport intersected with every
              // ancestor overflow clip rect (dock-inner overflow hidden, layout, etc.).
              const visibleRectFor = (el) => {
                let r = el.getBoundingClientRect();
                let acc = { top: r.top, bottom: r.bottom, left: r.left, right: r.right };
                const vp = { top: 0, bottom: window.innerHeight, left: 0, right: window.innerWidth };
                acc = intersectRect(acc, vp);
                let node = el.parentElement;
                while (node) {
                  const cs = getComputedStyle(node);
                  if (
                    cs.overflowY !== "visible" ||
                    cs.overflowX !== "visible" ||
                    node === sc ||
                    node === slot
                  ) {
                    const nr = node.getBoundingClientRect();
                    acc = intersectRect(acc, {
                      top: nr.top,
                      bottom: nr.bottom,
                      left: nr.left,
                      right: nr.right,
                    });
                  }
                  node = node.parentElement;
                }
                return acc;
              };

              const paras = [...root.querySelectorAll(".play-ui .prose p")];
              const proseSum = () => {
                const sr = sc.getBoundingClientRect();
                const scClip = {
                  top: sr.top,
                  bottom: Math.min(sr.bottom, window.innerHeight),
                  left: sr.left,
                  right: sr.right,
                };
                let sum = 0;
                for (const p of paras) {
                  const r = p.getBoundingClientRect();
                  const v = intersectRect(r, scClip);
                  sum += v.height;
                }
                return sum;
              };

              if (doProbe) {
                const maxScroll = Math.max(0, sc.scrollHeight - sc.clientHeight);
                let bestTop = sc.scrollTop;
                let bestSum = proseSum();
                for (let i = 0; i <= 32; i += 1) {
                  const t = Math.round((maxScroll * i) / 32);
                  sc.scrollTo({ top: t, behavior: "instant" });
                  const sum = proseSum();
                  if (sum > bestSum) {
                    bestSum = sum;
                    bestTop = t;
                  }
                }
                sc.scrollTo({ top: bestTop, behavior: "instant" });
              }

              const hr = hint.getBoundingClientRect();
              const hv = visibleRectFor(hint);
              const sr = sc.getBoundingClientRect();
              const ok = hint.querySelector("button.first-note-ok");
              const okr = ok ? ok.getBoundingClientRect() : null;
              const okv = ok ? visibleRectFor(ok) : null;
              let gotItHitTestOk = false;
              if (okr && okr.width > 0 && okr.height > 0) {
                const hitEl = root.elementFromPoint(okr.left + okr.width / 2, okr.top + okr.height / 2);
                gotItHitTestOk = Boolean(hitEl && (hitEl === ok || ok.contains(hitEl)));
              }

              const buttons = [...dockFoot.querySelectorAll("button")].map((b) => {
                const br = b.getBoundingClientRect();
                const bv = visibleRectFor(b);
                return {
                  testId: b.getAttribute("data-testid"),
                  text: (b.textContent ?? "").trim(),
                  top: br.top,
                  bottom: br.bottom,
                  height: br.height,
                  visibleHeight: bv.height,
                  atOrAboveInnerHeight: br.bottom <= window.innerHeight && br.height > 0,
                  fullyVisible:
                    br.width > 0 &&
                    br.height > 0 &&
                    br.top >= 0 &&
                    br.bottom <= window.innerHeight &&
                    bv.height >= br.height - 1 &&
                    bv.width >= br.width - 1,
                };
              });

              const slotStyle = getComputedStyle(slot);
              // Internal scroll probe: only valid when an inner scroll container has
              // real overflow (scrollHeight > clientHeight). Never passes otherwise.
              const cardScrollable = hint.scrollHeight > hint.clientHeight + 1;
              const slotScrollable = slot.scrollHeight > slot.clientHeight + 1;
              const scrollEl = cardScrollable ? hint : slotScrollable ? slot : null;
              const hasInternalOverflow = Boolean(scrollEl);
              const storyScrollBefore = sc.scrollTop;
              let innerScrollDelta = 0;
              let storyScrollDelta = 0;
              let internalScrollPassed = false;
              if (hasInternalOverflow) {
                const beforeInner = scrollEl.scrollTop;
                scrollEl.scrollTop = scrollEl.scrollHeight;
                const afterInner = scrollEl.scrollTop;
                const storyAfter = sc.scrollTop;
                innerScrollDelta = afterInner - beforeInner;
                storyScrollDelta = Math.abs(storyAfter - storyScrollBefore);
                internalScrollPassed = innerScrollDelta > 1 && storyScrollDelta <= 1;
                scrollEl.scrollTop = beforeInner;
              }
              // hasInternalOverflow is computed from scrollHeight > clientHeight only;
              // internalScrollPassed stays false whenever hasInternalOverflow is false.

              const stripR = strip ? strip.getBoundingClientRect() : null;
              const dockR = dock.getBoundingClientRect();
              const dockInnerR = dockInner.getBoundingClientRect();
              const dockFootR = dockFoot.getBoundingClientRect();
              return {
                missing: false,
                rootFontPx: parseFloat(getComputedStyle(document.documentElement).fontSize),
                innerHeight: window.innerHeight,
                hintId: hint.getAttribute("data-hint"),
                hintCardTop: hr.top,
                hintCardBottom: hr.bottom,
                hintCardHeight: hr.height,
                hintVisibleHeight: hv.height,
                hintVisibleBottom: hv.bottom,
                hintFullyInViewport:
                  hr.top >= 0 && hr.bottom <= window.innerHeight && hv.height >= hr.height - 1,
                hintCardBottomAtOrAboveInnerHeight: hr.bottom <= window.innerHeight,
                slotClientHeight: slot.clientHeight,
                slotMaxHeightPx: parseFloat(slotStyle.maxHeight),
                slotOverflowY: slotStyle.overflowY,
                slotOverscroll: slotStyle.overscrollBehavior,
                slotScrollHeight: slot.scrollHeight,
                cardScrollHeight: hint.scrollHeight,
                cardClientHeight: hint.clientHeight,
                hasInternalOverflow,
                internalScrollRequired: hasInternalOverflow,
                internalScrollPassed,
                internalScrollDelta: innerScrollDelta,
                storyScrollDelta,
                dockInnerBottom: dockInnerR.bottom,
                dockFootBottom: dockFootR.bottom,
                dockBottom: dockR.bottom,
                dockFootWithinDockInner: dockFootR.bottom <= dockInnerR.bottom + 0.5,
                dockFootButtonCount: buttons.length,
                dockFootButtons: buttons,
                dockFootAllButtonsAtOrAboveInnerHeight:
                  buttons.length > 0 && buttons.every((b) => b.atOrAboveInnerHeight),
                dockFootAllButtonsFullyVisible: buttons.length > 0 && buttons.every((b) => b.fullyVisible),
                gotItHeight: okr ? okr.height : 0,
                gotItBottom: okr ? okr.bottom : 0,
                gotItVisibleHeight: okv ? okv.height : 0,
                gotItFullyVisibleTouchTarget: Boolean(
                  okr &&
                  okr.height >= 44 &&
                  okr.top >= 0 &&
                  okr.bottom <= window.innerHeight &&
                  okv.height >= okr.height - 1,
                ),
                gotItHitTestOk,
                stripVisible: Boolean(stripR && stripR.height > 0 && stripR.bottom <= window.innerHeight),
                scrollerTop: sr.top,
                scrollerBottom: sr.bottom,
                scrollerHeight: sr.height,
                scrollerVisibleHeight: Math.max(
                  0,
                  Math.min(sr.bottom, window.innerHeight) - Math.max(0, sr.top),
                ),
                visibleProsePx: Math.round(proseSum()),
              };
            }, doScrollProbe);

          const zoomHintMeasure = await measureZoomHintBudget(true);
          assert.equal(zoomHintMeasure.missing, false);
          assert.equal(zoomHintMeasure.rootFontPx, 34, "200% host font active");
          assert.equal(zoomHintMeasure.hintId, "here", "Here & Now hint still showing at 200% text");
          assert.ok(
            zoomHintMeasure.slotMaxHeightPx <= 0.3 * zoomHintMeasure.innerHeight + 1,
            `hint-slot keeps max-height <= 30vh cap at 200% zoom: ${JSON.stringify(zoomHintMeasure.slotMaxHeightPx)}`,
          );
          assert.equal(zoomHintMeasure.slotOverflowY, "auto");
          assert.ok(zoomHintMeasure.slotOverscroll.includes("contain"));

          // Core non-vacuous viewport requirements: real DOM bottoms AND clipped
          // visible intersection for hint card and every dock-foot button.
          assert.equal(
            zoomHintMeasure.hintCardBottomAtOrAboveInnerHeight,
            true,
            `hint card bottom <= innerHeight: ${JSON.stringify(zoomHintMeasure)}`,
          );
          assert.equal(
            zoomHintMeasure.hintFullyInViewport,
            true,
            `hint card fully inside viewport and not outer-clipped: ${JSON.stringify(zoomHintMeasure)}`,
          );
          assert.equal(
            zoomHintMeasure.dockFootAllButtonsAtOrAboveInnerHeight,
            true,
            `every dock-foot button bottom <= innerHeight: ${JSON.stringify(zoomHintMeasure.dockFootButtons)}`,
          );
          assert.equal(
            zoomHintMeasure.dockFootAllButtonsFullyVisible,
            true,
            `every dock-foot button fully visible (visible intersection): ${JSON.stringify(zoomHintMeasure.dockFootButtons)}`,
          );
          assert.equal(
            zoomHintMeasure.dockFootWithinDockInner,
            true,
            "dock-foot sits inside dock-inner clip box (not clipped away)",
          );
          assert.ok(
            zoomHintMeasure.dockBottom <= zoomHintMeasure.innerHeight + 0.5,
            "dock bottom <= innerHeight",
          );

          // Touch target and first-turn strip remain visible and usable.
          assert.equal(
            zoomHintMeasure.gotItFullyVisibleTouchTarget,
            true,
            "Got it fully visible at >= 44px height",
          );
          assert.equal(zoomHintMeasure.gotItHitTestOk, true, "Got it center hit-test lands on Got it button");
          assert.equal(
            zoomHintMeasure.stripVisible,
            true,
            "tucked Write strip remains visible inside viewport",
          );

          // Story scroller and prose remain visible via real intersection.
          assert.ok(
            zoomHintMeasure.scrollerVisibleHeight > 40,
            `story scroller keeps visible height inside viewport at 200%: ${zoomHintMeasure.scrollerVisibleHeight}`,
          );
          assert.ok(
            zoomHintMeasure.visibleProsePx > 0,
            `prose remains visible at 200% phone zoom with hint: ${JSON.stringify(zoomHintMeasure)}`,
          );

          // Internal scrolling required ONLY when overflow exists, and never a pass otherwise.
          assert.equal(
            zoomHintMeasure.internalScrollRequired,
            zoomHintMeasure.hasInternalOverflow,
            "internal scroll required flag matches real overflow",
          );
          if (zoomHintMeasure.hasInternalOverflow) {
            assert.equal(
              zoomHintMeasure.internalScrollPassed,
              true,
              `overflowing hint scrolls internally without scrolling story: ${JSON.stringify(zoomHintMeasure)}`,
            );
            assert.ok(zoomHintMeasure.internalScrollDelta > 1, "inner element actually scrolled");
            assert.ok(
              zoomHintMeasure.storyScrollDelta <= 1,
              "story scroller did not scroll during inner scroll",
            );
          } else {
            assert.equal(
              zoomHintMeasure.internalScrollPassed,
              false,
              "internalScrollPassed must never be true when no overflow exists",
            );
          }

          // Prove layout holds after rAF/scroll/ResizeObserver effects settle.
          await browserProof.waitForStableGeometry(page, ".hint-slot");
          const settledZoomMeasure = await measureZoomHintBudget(false);
          assert.equal(
            settledZoomMeasure.hintCardBottomAtOrAboveInnerHeight,
            true,
            "settled hint bottom <= innerHeight",
          );
          assert.equal(
            settledZoomMeasure.dockFootAllButtonsAtOrAboveInnerHeight,
            true,
            "settled dock-foot <= innerHeight",
          );
          assert.equal(
            settledZoomMeasure.dockFootAllButtonsFullyVisible,
            true,
            "settled dock-foot fully visible",
          );

          await browserProof.dismissToasts(pPage);
          await page.evaluate(
            () =>
              new Promise((r) => {
                requestAnimationFrame(() => requestAnimationFrame(r));
              }),
          );
          await pPage.screenshot({
            path: path.join(ctx.evidenceDir, "cp6-phone-200pct-hint-390x700.png"),
            fullPage: false,
          });
          screenshots.push("cp6-phone-200pct-hint-390x700.png");

          // Optional companion screenshot with inner hint scroll moved to bottom to
          // show internal scrolling leaves dock-foot fixed and visible.
          let innerScrollScreenshot = null;
          if (zoomHintMeasure.hasInternalOverflow) {
            await pElement.evaluate((host) => {
              const root = host.shadowRoot;
              const hint = root.querySelector(".hint-slot [data-hint]");
              if (hint && hint.scrollHeight > hint.clientHeight + 1) hint.scrollTop = hint.scrollHeight;
            });
            await browserProof.waitForScrollSettled(pPage);
            const scrolledCheck = await measureZoomHintBudget(false);
            assert.equal(
              scrolledCheck.dockFootAllButtonsAtOrAboveInnerHeight,
              true,
              "dock-foot stays in viewport after inner scroll",
            );
            assert.equal(
              scrolledCheck.dockFootAllButtonsFullyVisible,
              true,
              "dock-foot stays fully visible after inner scroll",
            );
            await browserProof.dismissToasts(pPage);
            const name = "cp6-phone-200pct-hint-internal-scroll-390x700.png";
            await pPage.screenshot({ path: path.join(ctx.evidenceDir, name), fullPage: false });
            screenshots.push(name);
            innerScrollScreenshot = name;
            await pElement.evaluate((host) => {
              const hint = host.shadowRoot.querySelector(".hint-slot [data-hint]");
              if (hint) hint.scrollTop = 0;
            });
          }

          // Restore host text size and test expanded-dock Got it dismiss -> story scroller, not keyboard.
          await pPage.evaluate(
            (size) => globalThis.__MARINARA_HOST__?.stores?.ui?.setState?.({ fontSize: size }),
            initialHostFont,
          );
          await waitForCondition(
            async () =>
              pPage.evaluate(
                (expected) => getComputedStyle(document.documentElement).fontSize === `${expected}px`,
                initialHostFont,
              ),
            10_000,
            "host root font size restored after 200% check",
          );
          await ensurePhoneDockExpandedLocal(pPage, pElement);
          const hereExpanded = pElement.locator('[data-testid="hint-here"]');
          await hereExpanded.waitFor({ state: "visible", timeout: 10_000 });
          await pElement.locator('[data-testid="hint-here-got-it"]').click();
          await waitForCondition(
            async () =>
              pElement.evaluate(
                (host) => host.shadowRoot?.activeElement?.getAttribute("data-testid") === "story-scroll",
              ),
            5_000,
            "expanded phone Got it focuses story scroller",
          );
          const expandedFocus = await pElement.evaluate((host) => ({
            tag: host.shadowRoot?.activeElement?.tagName ?? null,
            testId: host.shadowRoot?.activeElement?.getAttribute("data-testid") ?? null,
            innerHeight: window.innerHeight,
          }));
          assert.equal(
            expandedFocus.tag,
            "DIV",
            "expanded dismiss focus is story scroller div, not textarea",
          );
          assert.equal(expandedFocus.innerHeight, 700, "expanded dismiss opened no keyboard viewport shrink");

          results.phoneHintsAndFocus = {
            firstTurnClaimedOnTuckedOpening: true,
            firstTurnTargetsWriteStrip: phoneTuckedGeometry,
            hereHintReachableOnTuckedPhone: hereTuckedTarget,
            tuckedGotItFocus: tuckedFocus,
            expandedGotItFocus: expandedFocus,
            noKeyboardOpenedOnDismiss:
              tuckedFocus.tag !== "TEXTAREA" &&
              expandedFocus.tag !== "TEXTAREA" &&
              tuckedFocus.innerHeight === 700 &&
              expandedFocus.innerHeight === 700,
            zoom200HintAndProse: zoomHintMeasure,
            zoom200SettledRecheck: settledZoomMeasure,
            screenshot200: "cp6-phone-200pct-hint-390x700.png",
            screenshot200InternalScroll: innerScrollScreenshot,
          };
        } finally {
          try {
            await pPage.evaluate(
              (size) => globalThis.__MARINARA_HOST__?.stores?.ui?.setState?.({ fontSize: size }),
              initialHostFont,
            );
          } catch {
            // Context closes next.
          }
          await phoneContext.close().catch(() => undefined);
        }
        ctx.assertions?.record("cp6_integrations.phone_hints", "pass");
      },
    );

    await ctx.phase("two-tab-sync", "Two-tab hint retirement syncs via real storage events", async () => {
      // J. Real two-tab stale-write retirement test in one browser context
      //    (shared localStorage, real browser storage events, no page reloads between steps).
      await page.setViewportSize({ width: 1440, height: 900 });
      await browserProof.waitForViewportSettled(page, 1440, 900);
      await browserProof.reloadTavola(page);
      await openCp6Campaign();
      await page.evaluate(
        (hintsKey) =>
          window.localStorage.setItem(
            hintsKey,
            JSON.stringify({ retiredIds: [], turnId: null, hintId: null }),
          ),
        HINTS_KEY,
      );
      await browserProof.reloadTavola(page);
      await openCp6Campaign();

      const tab2 = await cp6Context.newPage();
      const tab2Element = tab2.locator("marinara-capability-tavola").first();
      tab2.on("pageerror", (error) => pageErrors.push(String(error?.message ?? error)));
      tab2.on("console", (message) => {
        if (message.type() === "error") consoleErrors.push("tab2: " + message.text());
      });
      try {
        await tab2.goto(`${ctx.engineBase}/`, { waitUntil: "domcontentloaded", timeout: 60_000 });
        await browserProof.dismissOnboarding(tab2);
        await tab2.evaluate(
          () =>
            new Promise((r) => {
              requestAnimationFrame(() => requestAnimationFrame(r));
            }),
        );
        await browserProof.dismissReleaseAnnouncement(tab2);
        await browserProof.ensureTavolaOpen(tab2);
        await browserProof.waitForTavolaScreen(tab2);
        await openActiveCampaign(tab2, campaignId);
        await waitForCondition(
          async () =>
            (await tab2Element.locator(".play-ui .dock").getAttribute("data-reader-ready")) === "true",
          20_000,
          "Tab 2 reader ready on CP6 campaign",
        );

        // Both tabs must agree on the one canonical claimed hint on the same Turn.
        await waitForCondition(
          async () => (await element.locator("[data-hint]").count()) === 1,
          15_000,
          "Tab 1 claimed one hint on shared Turn",
        );
        const sharedHintId = await element.locator("[data-hint]").getAttribute("data-hint");
        await waitForCondition(
          async () =>
            (await tab2Element.locator("[data-hint]").count()) === 1 &&
            (await tab2Element.locator("[data-hint]").getAttribute("data-hint")) === sharedHintId,
          10_000,
          "Tab 2 shows the same canonical claim on the same Turn",
        );
        const sharedSlot = await readStorageJson(page, HINTS_KEY);
        const tab2Slot = await readStorageJson(tab2, HINTS_KEY);
        assert.equal(tab2Slot.turnId, sharedSlot.turnId, "same turnId across tabs");
        assert.equal(tab2Slot.hintId, sharedSlot.hintId, "same hintId across tabs");

        // Stale snapshot from before Tab 1's Got-it write.
        const staleRawBeforeRetire = await readStorageRaw(tab2, HINTS_KEY);
        const retiredBefore = (await readStorageJson(tab2, HINTS_KEY)).retiredIds;
        assert.equal(retiredBefore.includes(sharedHintId), false, "hint not yet retired");

        // Tab 1 retires via real UI Got it -> storage event syncs into Tab 2 React state.
        await element.locator(`[data-testid="hint-${sharedHintId}-got-it"]`).click();
        await waitForCondition(
          async () => (await element.locator("[data-hint]").count()) === 0,
          5_000,
          "Tab 1 dismissed hint locally",
        );
        await waitForCondition(
          async () => (await tab2Element.locator("[data-hint]").count()) === 0,
          5_000,
          "Tab 2 hid retired hint from real storage event without reload",
        );
        assert.ok((await readStorageJson(page, HINTS_KEY)).retiredIds.includes(sharedHintId));

        // Tab 2 performs a stale whole-object write with pre-retirement retiredIds.
        // Real storage event fires in Tab 1, which repairs storage through monotonic
        // write; repair event fires back in Tab 2 and both converge with no loop.
        await tab2.evaluate(({ hintsKey, raw }) => window.localStorage.setItem(hintsKey, raw), {
          hintsKey: HINTS_KEY,
          raw: staleRawBeforeRetire,
        });
        await waitForCondition(
          async () => {
            const s1 = await readStorageJson(page, HINTS_KEY);
            const s2 = await readStorageJson(tab2, HINTS_KEY);
            return (
              Array.isArray(s1?.retiredIds) &&
              Array.isArray(s2?.retiredIds) &&
              s1.retiredIds.includes(sharedHintId) &&
              s2.retiredIds.includes(sharedHintId) &&
              JSON.stringify(s1) === JSON.stringify(s2)
            );
          },
          8_000,
          "stale whole-object write repaired and converged across both tabs",
        );
        await page.evaluate(
          () =>
            new Promise((r) => {
              requestAnimationFrame(() => requestAnimationFrame(r));
            }),
        );
        assert.equal(
          await element.locator("[data-hint]").count(),
          0,
          "Tab 1 still shows no hint after repair",
        );
        assert.equal(
          await tab2Element.locator("[data-hint]").count(),
          0,
          "Tab 2 still shows no hint after repair",
        );

        // Reload both tabs: retirement survived in storage and never un-retired.
        await browserProof.reloadTavola(page);
        await openCp6Campaign();
        await tab2.reload({ waitUntil: "domcontentloaded", timeout: 60_000 });
        await browserProof.ensureTavolaOpen(tab2);
        await browserProof.waitForTavolaScreen(tab2);
        await openActiveCampaign(tab2, campaignId);
        await waitForCondition(
          async () =>
            (await tab2Element.locator(".play-ui .dock").getAttribute("data-reader-ready")) === "true",
          20_000,
          "Tab 2 reader ready after reload",
        );
        const reloadedS1 = await readStorageJson(page, HINTS_KEY);
        const reloadedS2 = await readStorageJson(tab2, HINTS_KEY);
        assert.ok(
          reloadedS1.retiredIds.includes(sharedHintId),
          "retirement survives reload after stale write",
        );
        assert.deepEqual(
          reloadedS2.retiredIds,
          reloadedS1.retiredIds,
          "both tabs reload identical retiredIds",
        );
        assert.equal(await element.locator(`[data-testid="hint-${sharedHintId}"]`).count(), 0);
        assert.equal(await tab2Element.locator(`[data-testid="hint-${sharedHintId}"]`).count(), 0);

        results.crossTabMonotonicRetirement = {
          sharedCanonicalClaimAcrossTabs: true,
          storageEventHidInTab2WithoutReload: true,
          staleWholeObjectWriteRepairedAndConverged: true,
          retiredId: sharedHintId,
          survivesReloadInBothTabs: true,
        };
      } finally {
        await tab2.close().catch(() => undefined);
      }
      ctx.assertions?.record("cp6_integrations.two_tab", "pass");
    });

    await ctx.phase(
      "chapter-pagination",
      "Chapter reader pagination with strict Load earlier and the chapters-hint control",
      async () => {
        // K. Same-chapter reader pagination in a real browser: more chunks in Chapter 1
        //    (hasOlderUnloaded true then false via Load earlier turns) never trigger the
        //    Chapters hint; two real chapters do. Zero model calls (reader GET intercepted).
        const { context: chapterContext, page: cPage } = await createRegisteredContext(
          ctx,
          {
            viewport: { width: 1440, height: 900 },
            serviceWorkers: "block",
          },
          "cp6-chapter",
        );
        const cElement = cPage.locator("marinara-capability-tavola").first();
        cPage.on("pageerror", (error) => pageErrors.push(String(error?.message ?? error)));
        cPage.on("console", (message) => {
          if (message.type() === "error") consoleErrors.push("chapter-page: " + message.text());
        });
        let routeMode = "one-chapter";
        let cProviderCallsBefore = null;
        let chapterReaderServedInitial = 0;
        let chapterReaderServedEarlier = 0;
        try {
          const baseReader = await ctx.api(`/api/tavola/campaigns/${encodeURIComponent(campaignId)}/reader`);
          const tplTurn = baseReader.json.turns[0];
          const realHeadId = baseReader.json.headTurnId;
          assert.ok(tplTurn && realHeadId, "template Turn and head ID available for synthetic reader pages");

          const allIds = Array.from({ length: 40 }, (_, i) => (i === 39 ? realHeadId : randomUUID()));
          const makeTurn = (i, chapterNum) => ({
            ...tplTurn,
            id: allIds[i],
            parentId: i === 0 ? null : allIds[i - 1],
            kind: "act",
            storyPoint: 200 + i,
            action: { kind: "do", text: "Inspect the tide marks along the harbor quay." },
            prose: "The tide marks line the harbor quay in quiet rows.",
            recap: "Checked tide marks on the quay.",
            check: null,
            roll: null,
            backOff: null,
            chapterEnd: null,
            chapterCard: null,
            scene: { ...tplTurn.scene },
            story: { ...tplTurn.story, number: 1, chapter: chapterNum, chapters: 4 },
            hereNow: { ...tplTurn.hereNow },
            introductions: [],
            speakerLabels: [],
            bookmarked: false,
            bookmarkRevision: null,
          });

          const readerRouteRe = /\/api\/tavola\/campaigns\/[^/]+\/reader(?:\?|$)/u;
          const expectedPath = `/api/tavola/campaigns/${encodeURIComponent(campaignId)}/reader`;
          await cPage.route(readerRouteRe, async (route) => {
            const url = new URL(route.request().url());
            if (url.pathname !== expectedPath || route.request().method() !== "GET") {
              await route.continue();
              return;
            }
            const before = url.searchParams.get("before");
            const turns = allIds.map((_, i) => makeTurn(i, routeMode === "two-chapters" && i >= 36 ? 2 : 1));
            let body;
            if (before === null) {
              body = {
                tipTurnId: realHeadId,
                headTurnId: realHeadId,
                turns: turns.slice(15),
                before: allIds[14],
                skippedUnreadable: 0,
              };
            } else if (before === allIds[14]) {
              body = {
                tipTurnId: realHeadId,
                headTurnId: realHeadId,
                turns: turns.slice(0, 15),
                before: null,
                skippedUnreadable: 0,
              };
            } else {
              body = {
                tipTurnId: realHeadId,
                headTurnId: realHeadId,
                turns: [],
                before: null,
                skippedUnreadable: 0,
              };
            }
            if (before === null) chapterReaderServedInitial += 1;
            else if (before === allIds[14]) chapterReaderServedEarlier += 1;
            await route.fulfill({
              status: 200,
              contentType: "application/json",
              body: JSON.stringify(body),
            });
          });
          await chapterContext.addInitScript(
            ({ hintsKey }) => {
              window.localStorage.setItem(
                hintsKey,
                JSON.stringify({
                  retiredIds: ["check", "turn", "here", "scenes", "records", "ideas", "reading"],
                  turnId: null,
                  hintId: null,
                }),
              );
            },
            { hintsKey: HINTS_KEY },
          );

          await cPage.goto(`${ctx.engineBase}/`, { waitUntil: "domcontentloaded", timeout: 60_000 });
          await browserProof.dismissOnboarding(cPage);
          await cPage.evaluate(
            () =>
              new Promise((r) => {
                requestAnimationFrame(() => requestAnimationFrame(r));
              }),
          );
          await browserProof.dismissReleaseAnnouncement(cPage);
          await browserProof.ensureTavolaOpen(cPage);
          await browserProof.waitForTavolaScreen(cPage);
          await openActiveCampaign(cPage, campaignId);
          await waitForCondition(
            async () =>
              (await cElement.locator(".play-ui .dock").getAttribute("data-reader-ready")) === "true",
            20_000,
            "synthetic reader page ready",
          );
          cProviderCallsBefore = provider.totalCalls();

          await waitForCondition(
            async () => chapterReaderServedInitial >= 1,
            5_000,
            "synthetic initial reader page fulfilled via route",
          );
          assert.ok(chapterReaderServedEarlier === 0, "initial mount loads only first Chapter 1 chunk");
          await waitForCondition(
            async () => (await cElement.locator("article[data-turn-id]").count()) >= 25,
            5_000,
            "all 25 Turns of initial synthetic chunk render",
          );
          const articlesBefore = await cElement.locator("article[data-turn-id]").count();
          assert.equal(articlesBefore, 25, "initial chunk renders exactly 25 synthetic Turns");
          await cElement.locator('[data-testid="load-earlier-turns"]').waitFor({
            state: "visible",
            timeout: 5_000,
          });
          // hasOlderUnloaded is true right now, yet chapterCount is 1 so chapters never claims.
          await cPage.evaluate(
            () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))),
          );
          assert.equal(
            await cElement.locator('[data-testid="hint-chapters"]').count(),
            0,
            "older cursor inside Chapter 1 never triggers Chapters hint before pagination",
          );
          assert.equal(
            await cElement.locator("[data-hint]").count(),
            0,
            "no hint claims the Turn while only Chapter 1 is loaded",
          );
          const slotBeforePage = await readStorageJson(cPage, HINTS_KEY);
          assert.equal(slotBeforePage.turnId, null, "Turn slot unconsumed while only Chapter 1 loaded");
          assert.equal(slotBeforePage.hintId, null);

          // Click real Load earlier turns -> loads second chunk of Chapter 1.
          await cElement.locator('[data-testid="load-earlier-turns"]').click();
          await waitForCondition(
            async () => (await cElement.locator("article[data-turn-id]").count()) > articlesBefore,
            10_000,
            "second Chapter 1 chunk appended after Load earlier turns",
          );
          await waitForCondition(
            async () => (await cElement.locator('[data-testid="load-earlier-turns"]').count()) === 0,
            5_000,
            "older cursor exhausted after second Chapter 1 chunk",
          );
          const articlesAfter = await cElement.locator("article[data-turn-id]").count();
          assert.equal(articlesAfter, 40, "both Chapter 1 chunks render 40 Turns after Load earlier");
          assert.equal(chapterReaderServedEarlier, 1, "Load earlier made one earlier-chunk reader request");
          await cElement.evaluate(
            () =>
              new Promise((r) => {
                requestAnimationFrame(() => requestAnimationFrame(r));
              }),
          );
          assert.equal(await cElement.locator('[data-testid="hint-chapters"]').count(), 0);
          assert.equal(await cElement.locator("[data-hint]").count(), 0);
          const slotAfterPage = await readStorageJson(cPage, HINTS_KEY);
          assert.equal(slotAfterPage.turnId, null, "Turn slot still unconsumed after Chapter 1 pagination");
          assert.equal(slotAfterPage.hintId, null);

          // Positive control: when two real chapter labels exist, chapters hint claims.
          routeMode = "two-chapters";
          await cPage.reload({ waitUntil: "domcontentloaded", timeout: 60_000 });
          await browserProof.ensureTavolaOpen(cPage);
          await openActiveCampaign(cPage, campaignId);
          await waitForCondition(
            async () =>
              (await cElement.locator(".play-ui .dock").getAttribute("data-reader-ready")) === "true",
            20_000,
            "two-chapter synthetic reader ready",
          );
          await cElement.locator('[data-testid="hint-chapters"]').waitFor({
            state: "visible",
            timeout: 10_000,
          });
          assert.ok(chapterReaderServedInitial >= 2, "two-chapter mode served synthetic initial reader page");
          assert.equal((await readStorageJson(cPage, HINTS_KEY))?.hintId, "chapters");
          assert.equal(
            provider.totalCalls(),
            cProviderCallsBefore,
            "pagination hint test made zero model calls",
          );

          results.sameChapterPagination = {
            hasOlderUnloadedWithinChapter1: true,
            olderCursorDidNotTriggerChaptersHint: true,
            loadedArticlesBefore: articlesBefore,
            loadedArticlesAfter: articlesAfter,
            afterLoadEarlierStillChapter1NoHint: true,
            twoChapterPositiveShowsChaptersHint: true,
            modelCalls: 0,
          };
        } finally {
          await chapterContext.close().catch(() => undefined);
        }
        ctx.assertions?.record("cp6_integrations.chapter_pagination", "pass");
      },
    );

    await assertCp6HarnessClean(ctx, h, "cp6-integrations.json");
  } finally {
    await closeCp6Harness(h);
  }
  return {
    summary:
      "CP6 integrations kept the fresh 390x700 phone first-turn and Here & Now hints on reachable tucked-dock controls with phone Got it never focusing the textarea, the 200% host-text phone-bar budget keeping the hint card bottom and every dock-foot button at or above innerHeight with prose visible and non-vacuous internal scroll only when overflow exists, the tucked-phone masthead case, two-tab hint retirement synced by real storage events with monotonic stale-write repair, and chapter reader pagination with strict Load earlier clicks, response-backed advancement, and the two-chapter chapters-hint positive control with zero model calls.",
    cp6Integrations: results,
    screenshots,
  };
}
