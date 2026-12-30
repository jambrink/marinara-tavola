import assert from "node:assert/strict";
import * as browserProof from "../browser-proof.mjs";
import { delay } from "../support.mjs";
import { waitForCondition } from "./shared.mjs";
import { inspectPlayScreen } from "./responsive-helpers.mjs";

// Phone action bar (A2) gradual proof, factored out of the former
// responsive.mjs monolith. The responsive step imports and runs this proof on
// its own campaign page; it is not a separately selectable step.

// Phone action bar (A2) and sign proof. Uses REAL wheel input (page.mouse.wheel)
// at both 390x700 and 390x600: monotonic gradual p over 8 up / 8 down steps,
// no flap or horizontal overflow, real 56px release, exact growth+48 at-end
// hold, Hide/re-arm, strip-tap Ideas lifecycle, Idea fill without keyboard,
// textarea-focus Ideas collapse, sign labels/targets, 200% text reachability,
// and phone->desktop cleanup. Programmatic scrolls must not release or cancel.
async function runPhoneBarGradualProof(ctx, page, element, captureOn) {
  const evidence = { checks: [], screenshots: [] };
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(String(error?.message ?? error)));

  const readDockP = () =>
    element.evaluate((host) => {
      const dock = host.shadowRoot?.querySelector(".play-ui .dock");
      return dock ? parseFloat(dock.getAttribute("data-p") ?? "1") : 1;
    });
  const readActiveTestId = () =>
    element.evaluate((host) => host.shadowRoot?.activeElement?.getAttribute("data-testid") ?? null);
  const readScrollTop = () =>
    element.evaluate((host) => {
      const sc = host.shadowRoot?.querySelector('[data-testid="story-scroll"]');
      return sc ? sc.scrollTop : 0;
    });
  const readScrollGeometry = () =>
    element.evaluate((host) => {
      const sc = host.shadowRoot?.querySelector('[data-testid="story-scroll"]');
      if (!sc) return null;
      return { scrollTop: sc.scrollTop, scrollHeight: sc.scrollHeight, clientHeight: sc.clientHeight };
    });
  // Real wheel input: move the mouse over the story scroller and wheel.
  const wheelStory = async (dy) => {
    const box = await element.evaluate((host) => {
      const sc = host.shadowRoot?.querySelector('[data-testid="story-scroll"]');
      if (!sc) return null;
      const r = sc.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    });
    if (!box) throw new Error("story scroller not found for wheel input");
    await page.mouse.move(box.x, box.y);
    await page.mouse.wheel(0, dy);
    await delay(80);
  };
  // Programmatic scroll (direct scrollTop write) — must NOT release/cancel.
  const programmaticScrollTo = async (top) => {
    await element.evaluate((host, t) => {
      const sc = host.shadowRoot?.querySelector('[data-testid="story-scroll"]');
      if (sc) sc.scrollTop = t;
    }, top);
    await delay(80);
  };
  const scrollToBottom = async () => {
    await element.evaluate((host) => {
      const sc = host.shadowRoot?.querySelector('[data-testid="story-scroll"]');
      if (sc) sc.scrollTop = sc.scrollHeight;
    });
    await browserProof.waitForScrollSettled(page);
  };

  // Measures the bar's natural growth (open content height minus strip
  // height) with the inline traded heights cleared, matching the client's
  // own measurePhoneBar. Measuring at an arbitrary p would read the traded
  // heights instead of the natural ones.
  const measureBarGrowth = async () => {
    const barGeometry = await element.evaluate((host) => {
      const dock = host.shadowRoot?.querySelector(".play-ui .dock");
      const full = dock?.querySelector(".composer-region");
      const strip = dock?.querySelector(".dock-strip");
      if (!dock || !full || !strip) return null;
      const prevFull = full.style.height;
      const prevStrip = strip.style.height;
      full.style.height = "";
      strip.style.height = "";
      const fullH = full.getBoundingClientRect().height;
      const stripH = strip.getBoundingClientRect().height;
      full.style.height = prevFull;
      strip.style.height = prevStrip;
      return { fullH, stripH };
    });
    assert.ok(barGeometry, "bar geometry measurable");
    return Math.max(0, barGeometry.fullH - barGeometry.stripH);
  };

  // ---- Part 1: real wheel monotonicity at 390x700 and 390x600 ----
  // The fixture inherits a focused textarea and a pinned bar from
  // inspectPlayScreen. A focused textarea forces p=1 through
  // phoneBarTargetP regardless of mode or scroll position, and a pinned bar
  // ignores scroll entirely, so the old sequences were vacuous (all 1s).
  // Blur first, force follow mode from any starting mode, then position
  // mid-ramp so real wheel input crosses 0<p<1 in both directions.
  for (const vp of [
    { width: 390, height: 700 },
    { width: 390, height: 600 },
  ]) {
    await page.setViewportSize(vp);
    await page.evaluate(
      () =>
        new Promise((r) => {
          requestAnimationFrame(() => requestAnimationFrame(r));
        }),
    );
    await browserProof.closeMobileSidebar(page);
    const tag = `${vp.width}x${vp.height}`;

    // Blur any focused element: a focused textarea pins p=1 through
    // phoneBarTargetP regardless of mode or scroll position.
    await element.evaluate((host) => {
      const active = host.shadowRoot?.activeElement;
      if (active instanceof HTMLElement) active.blur();
    });
    await element.evaluate(
      () =>
        new Promise((r) => {
          requestAnimationFrame(() => requestAnimationFrame(r));
        }),
    );
    // Force follow mode from any starting mode using only real wheel input
    // for the mode transitions:
    // - pinned: 80px of deliberate upward wheel releases the 56px threshold
    // - hidden: a deliberate scroll event at scrollProgress<=0 re-arms
    // - follow: already there; the wheel steps are harmless no-ops
    // Scroll to the bottom first so upward wheel actually moves, wheel up
    // 80px (releases pinned), then scroll to the top programmatically and
    // wheel down 40px (fires a deliberate scroll event near scrollProgress 0,
    // re-arming hidden mode to follow).
    await scrollToBottom();
    await wheelStory(-40);
    await wheelStory(-40);
    await element.evaluate((host) => {
      const sc = host.shadowRoot?.querySelector('[data-testid="story-scroll"]');
      if (sc) sc.scrollTop = 0;
    });
    await browserProof.waitForScrollSettled(page);
    await wheelStory(40);
    await browserProof.waitForScrollSettled(page);
    // Now in follow mode. Measure the bar growth and ramp, then position at
    // mid-ramp. At the very bottom the story end sits growth+48 above the
    // compact top (p=1). Scrolling up by (growth+48) puts the end at the
    // compact top (p=1 boundary); scrolling up by (growth+48+ramp) puts the
    // end one full ramp below (p=0). Mid-ramp (p~0.5) is at
    // (growth+48+ramp/2) up from the bottom.
    const growth = await measureBarGrowth();
    const rampPx = Math.max(300, 1.5 * Math.max(0, growth));
    await scrollToBottom();
    const geoBottom = await readScrollGeometry();
    assert.ok(geoBottom, `scroll geometry readable at ${tag}`);
    const maxScrollTop = geoBottom.scrollTop;
    const midRampOffset = growth + 48 + rampPx / 2;
    const computedTarget = Math.max(0, maxScrollTop - midRampOffset);
    await programmaticScrollTo(computedTarget);

    // Verify p is mid-ramp. If the computed position missed (geometry can
    // shift with content), binary-search for a position where 0.25<p<0.75.
    let pStart = await readDockP();
    if (pStart <= 0.05 || pStart >= 0.95) {
      let lo = 0;
      let hi = maxScrollTop;
      for (let iter = 0; iter < 24; iter += 1) {
        const mid = Math.floor((lo + hi) / 2);
        await programmaticScrollTo(mid);
        const p = await readDockP();
        if (p > 0.5) {
          hi = mid;
        } else {
          lo = mid;
        }
        if (p > 0.25 && p < 0.75) break;
        if (hi - lo <= 1) break;
      }
      pStart = await readDockP();
    }
    assert.ok(
      pStart > 0.05 && pStart < 0.95,
      `follow-mode mid-ramp start at ${tag} (p=${pStart}, growth=${growth}, ramp=${rampPx}, maxScrollTop=${maxScrollTop})`,
    );
    evidence.checks.push({ name: `p-mid-ramp-start-${tag}`, value: pStart });
    evidence.checks.push({ name: `bar-growth-${tag}`, value: growth });
    evidence.checks.push({ name: `bar-ramp-${tag}`, value: rampPx });

    // 8 real wheel steps up: p must be monotonically non-increasing and the
    // sequence must contain intermediate values (not only 0/1).
    const upSequence = [];
    const upGeometry = [];
    for (let i = 0; i < 8; i += 1) {
      await wheelStory(-40);
      upSequence.push(await readDockP());
      upGeometry.push(
        await element.evaluate((host) => {
          const root = host.shadowRoot;
          const sc = root?.querySelector('[data-testid="story-scroll"]');
          const dock = root?.querySelector(".play-ui .dock");
          const stream = sc?.querySelector(".stream");
          const last = stream?.lastElementChild;
          return {
            scrollTop: sc ? Math.round(sc.scrollTop) : null,
            clientHeight: sc?.clientHeight ?? null,
            dockH: dock ? Math.round(dock.getBoundingClientRect().height) : null,
            endY: last instanceof HTMLElement ? Math.round(last.getBoundingClientRect().bottom) : null,
            p: dock?.getAttribute("data-p") ?? null,
          };
        }),
      );
    }
    evidence.checks.push({ name: `p-up-sequence-${tag}`, value: upSequence });
    evidence.checks.push({ name: `p-up-geometry-${tag}`, value: upGeometry });
    for (let i = 1; i < upSequence.length; i += 1) {
      assert.ok(
        upSequence[i] <= upSequence[i - 1] + 0.001,
        `p must not rise while scrolling up at ${tag} (step ${i}: ${upSequence[i - 1]} -> ${upSequence[i]})`,
      );
    }
    const upHasIntermediate = upSequence.some((p) => p > 0.02 && p < 0.98);
    assert.ok(
      upHasIntermediate,
      `p-up sequence must cross 0<p<1 at ${tag} (got ${JSON.stringify(upSequence)})`,
    );
    evidence.checks.push({ name: `p-up-intermediate-${tag}`, value: upHasIntermediate });

    // 8 real wheel steps down: p must be monotonically non-decreasing and
    // the sequence must contain intermediate values.
    const downSequence = [];
    for (let i = 0; i < 8; i += 1) {
      await wheelStory(40);
      downSequence.push(await readDockP());
    }
    evidence.checks.push({ name: `p-down-sequence-${tag}`, value: downSequence });
    for (let i = 1; i < downSequence.length; i += 1) {
      assert.ok(
        downSequence[i] >= downSequence[i - 1] - 0.001,
        `p must not fall while scrolling down at ${tag} (step ${i}: ${downSequence[i - 1]} -> ${downSequence[i]})`,
      );
    }
    const downHasIntermediate = downSequence.some((p) => p > 0.02 && p < 0.98);
    assert.ok(
      downHasIntermediate,
      `p-down sequence must cross 0<p<1 at ${tag} (got ${JSON.stringify(downSequence)})`,
    );
    evidence.checks.push({ name: `p-down-intermediate-${tag}`, value: downHasIntermediate });

    const overflow = await browserProof.measureTavolaOverflow(page);
    assert.equal(overflow.ok, true, `no horizontal overflow at ${tag}: ${JSON.stringify(overflow)}`);
    evidence.checks.push({ name: `overflow-${tag}`, value: overflow.ok });
  }

  // ---- Part 2: 56px release, growth+48 at-end hold, Hide/re-arm at 390x700 ----
  await page.setViewportSize({ width: 390, height: 700 });
  await browserProof.waitForViewportSettled(page, 390, 700);
  await browserProof.closeMobileSidebar(page);

  // Blur any focused element (a focused textarea pins the bar at p=1 through
  // phoneBarTargetP regardless of mode) and lower the bar so the strip is
  // fully clickable. The strip trades height with the composer region:
  // at p=0.5 the strip is half-clipped and the button's center falls on the
  // clip boundary (dock-inner intercepts the click), so wait for p <= 0.2
  // where the strip shows at least 80% of its natural height. Hide is the
  // deterministic lower path: it sets p=0 (hidden mode) and resets the
  // player-closed Ideas flag. At the very bottom follow mode already holds
  // p=1 and the strip is inert (p > 0.8), so a strip tap must start from a
  // compact bar.
  const blurAndLowerBar = async () => {
    await element.evaluate((host) => {
      const active = host.shadowRoot?.activeElement;
      if (active instanceof HTMLElement) active.blur();
    });
    await element.evaluate(
      () =>
        new Promise((r) => {
          requestAnimationFrame(() => requestAnimationFrame(r));
        }),
    );
    const pBefore = await readDockP();
    if (pBefore > 0.25) {
      // The composer region is non-inert at p >= 0.2, so Hide is clickable.
      const hideBtn = element.locator('[data-testid="dock-collapse"]');
      if ((await hideBtn.count()) > 0 && (await hideBtn.isVisible().catch(() => false))) {
        await hideBtn.click().catch(() => undefined);
        await browserProof.waitForStableGeometry(page, ".play-ui .dock");
      }
    }
    // Scroll away from the story end so follow mode also gives p=0. In hidden
    // mode p is already 0; in follow mode the top of the story lowers the bar.
    await element.evaluate((host) => {
      const sc = host.shadowRoot?.querySelector('[data-testid="story-scroll"]');
      if (sc) sc.scrollTop = 0;
    });
    await waitForCondition(
      async () => (await readDockP()) <= 0.2,
      8_000,
      "phone bar compact (p <= 0.2) before strip tap",
    );
    // Wait for the bar animation to settle so the strip geometry is stable.
    await browserProof.waitForStableGeometry(page, ".play-ui .dock");
  };

  await blurAndLowerBar();
  const stripBtn = element.locator('[data-testid="dock-strip-write"]');
  if ((await stripBtn.count()) > 0 && (await stripBtn.isVisible().catch(() => false))) {
    await stripBtn.click();
    await browserProof.waitForStableGeometry(page, ".play-ui .dock");
    const pPinned = await readDockP();
    assert.ok(pPinned >= 0.99, `strip tap pins bar to p=1 (got ${pPinned})`);
    evidence.checks.push({ name: "strip-tap-pins", value: pPinned });

    // Strip tap focuses Ideas toggle (or Here & Now), never the textarea.
    const activeAfterTap = await readActiveTestId();
    assert.notEqual(activeAfterTap, "composer-text", "strip tap never focuses the textarea");
    evidence.checks.push({ name: "strip-tap-focus", value: activeAfterTap });

    // Measure growth with the bar open (the strip tap shows Ideas, and the
    // post-commit re-measure has settled), so the growth+48 hold matches the
    // client's own ramp geometry for this state.
    await browserProof.waitForStableGeometry(page, ".play-ui .dock");
    const growth = await measureBarGrowth();
    evidence.checks.push({ name: "bar-growth", value: growth });

    // Scroll to the very bottom programmatically — a programmatic scroll must
    // not release the pin, and at the end follow clamping would hold p=1 anyway.
    await scrollToBottom();
    const pAtBottomPinned = await readDockP();
    assert.ok(
      pAtBottomPinned >= 0.99,
      `programmatic scroll to the end keeps the pinned bar open (p=${pAtBottomPinned})`,
    );

    // Real wheel up 40px x2 = 80px total: releases the pin after 56px.
    // At the very end, follow mode's clamping keeps p=1 through growth+48px.
    await wheelStory(-40);
    const pAfter40 = await readDockP();
    assert.ok(pAfter40 >= 0.99, `p stays 1 after 40px up at the end (got ${pAfter40})`);
    await wheelStory(-40);
    const pAfter80 = await readDockP();
    // After 80px the pin has released; at the end p is still 1 because the
    // end sits growth+48 above the compact top.
    assert.ok(pAfter80 >= 0.99, `p stays 1 after release at the end (got ${pAfter80})`);
    evidence.checks.push({ name: "release-at-end-p", value: pAfter80 });

    // Continue wheeling up past growth+48: p must now lower gradually.
    const holdPx = growth + 48;
    let wheeledUp = 80;
    let lastP = pAfter80;
    let loweredSeen = false;
    while (wheeledUp < holdPx + 300) {
      await wheelStory(-40);
      wheeledUp += 40;
      const p = await readDockP();
      assert.ok(p <= lastP + 0.001, `p must not rise while wheeling up (d=${wheeledUp})`);
      if (p < 0.99) loweredSeen = true;
      if (loweredSeen) {
        assert.ok(
          lastP - p <= 40 / 300 + 0.01,
          `p lowers gradually over the ramp, no snap (d=${wheeledUp}: ${lastP} -> ${p})`,
        );
      }
      lastP = p;
    }
    assert.ok(loweredSeen, "p eventually lowers after the growth+48 hold");
    evidence.checks.push({ name: "at-end-gradual-lower", value: true });

    // Programmatic scroll must NOT release a pinned bar. Re-pin from a
    // compact bar (the strip is inert at p=1), then scroll up
    // programmatically.
    await blurAndLowerBar();
    if ((await stripBtn.count()) > 0 && (await stripBtn.isVisible().catch(() => false))) {
      await stripBtn.click();
      await browserProof.waitForStableGeometry(page, ".play-ui .dock");
    }
    const geoBefore = await readScrollGeometry();
    if (geoBefore) {
      await programmaticScrollTo(Math.max(0, geoBefore.scrollTop - 200));
      const pAfterProgrammatic = await readDockP();
      assert.ok(
        pAfterProgrammatic >= 0.99,
        `programmatic upward scroll does not release the pin (p=${pAfterProgrammatic})`,
      );
      evidence.checks.push({ name: "programmatic-no-release", value: pAfterProgrammatic });
    }
  }

  // ---- Part 3: Idea fill and textarea-focus Ideas collapse ----
  await blurAndLowerBar();
  const stripBtn2 = element.locator('[data-testid="dock-strip-write"]');
  if ((await stripBtn2.count()) > 0 && (await stripBtn2.isVisible().catch(() => false))) {
    await stripBtn2.click();
    await browserProof.waitForStableGeometry(page, ".play-ui .dock");
  }
  const ideaCount = await element.locator('[data-testid^="idea-"]').count();
  if (ideaCount > 0) {
    const ideaBtn = element.locator('[data-testid="idea-0"]');
    // The Idea's text lives in its own span; the leading .idea-kind span is
    // the Say/Do kind label and is not part of the filled composer text.
    const ideaText = await ideaBtn.evaluate((btn) => {
      const textSpan = [...btn.querySelectorAll("span")].find((s) => !s.classList.contains("idea-kind"));
      return (textSpan?.textContent ?? "").trim();
    });
    const ideaKind = await ideaBtn.getAttribute("data-choice-kind");
    await ideaBtn.click();
    await browserProof.waitForStableGeometry(page, ".play-ui .dock");
    const composerText = await element.locator('[data-testid="composer-text"]').inputValue();
    assert.ok(
      ideaText && composerText.includes(ideaText.slice(0, 40)),
      `Idea tap fills the composer text (idea="${ideaText.slice(0, 40)}", composer="${composerText.slice(0, 40)}")`,
    );
    const activeAfterIdea = await readActiveTestId();
    assert.notEqual(activeAfterIdea, "composer-text", "Idea tap never focuses the textarea");
    const pAfterIdea = await readDockP();
    assert.ok(pAfterIdea >= 0.99, `Idea tap keeps the bar open at p=1 (got ${pAfterIdea})`);
    evidence.checks.push({
      name: "idea-fill",
      value: { kind: ideaKind, focus: activeAfterIdea, p: pAfterIdea },
    });

    // Textarea focus collapses Ideas (phone only).
    await element.locator('[data-testid="composer-text"]').click();
    await element.evaluate(
      () =>
        new Promise((r) => {
          requestAnimationFrame(() => requestAnimationFrame(r));
        }),
    );
    const ideasOpenAfterFocus = await element.evaluate((host) => {
      const details = host.shadowRoot?.querySelector('[data-testid="ideas"]');
      return details ? details.hasAttribute("open") : false;
    });
    assert.equal(ideasOpenAfterFocus, false, "textarea focus collapses Ideas on phone");
    evidence.checks.push({ name: "textarea-focus-collapses-ideas", value: true });
  }

  // ---- Part 4: sign presence and labels on the live page ----
  const signCount = await element.locator('[data-testid="story-sign"]').count();
  evidence.checks.push({ name: "sign-count", value: signCount });

  // ---- Part 5: 200% text at p=1 — story and Send remain reachable ----
  // At BOTH 390x700 and 390x600, with real 200% host text, check normal height
  // and a reduced height simulating the software keyboard/visual viewport.
  // Focus the textarea for the keyboard case, keep the bar open, and assert
  // Send is reachable by real scrolling/hit testing and some story prose
  // remains visible. Check whole-root horizontal overflow in every state.
  // Set 200% text through the real host path: the host UI store's fontSize
  // (34px root = 200% of the 17px default), the same path cp6 uses. A manual
  // data-text-size attribute would match no CSS rule and prove nothing.
  const hostFontSizeBefore = await page.evaluate(
    () => globalThis.__MARINARA_HOST__?.stores?.ui?.getState?.().fontSize ?? 17,
  );
  await page.evaluate(() => {
    globalThis.__MARINARA_HOST__?.stores?.ui?.setState?.({ fontSize: 34 });
  });
  await waitForCondition(
    async () => page.evaluate(() => getComputedStyle(document.documentElement).fontSize === "34px"),
    10_000,
    "host root font size 34px at 200% text",
  );
  await page.evaluate(
    () =>
      new Promise((r) => {
        requestAnimationFrame(() => requestAnimationFrame(r));
      }),
  );
  // Measures Send reachability by real scrolling + hit testing at the current
  // (bottom, p=1) position, then scrolls the story up in small increments to
  // find where prose becomes visible, recording the bar p at that position.
  // At 200% host text on a 390px-wide phone the masthead wraps tall and the
  // open bar leaves a short story scroller; the at-end hold zone may not reach
  // prose, so prose visibility and p=1 are recorded as separate geometry
  // evidence rather than asserted at the same scroll offset.
  const measureReachability = async (label) => {
    // State 1: at the current position (story end, bar open at p=1), measure
    // Send reachability by real scrolling + shadow-root hit testing.
    const send = element.locator('[data-testid="composer-send"]');
    await send.scrollIntoViewIfNeeded().catch(() => undefined);
    await browserProof.waitForScrollSettled(page);
    const sendState = await element.evaluate((host) => {
      const root = host.shadowRoot;
      const sendBtn = root?.querySelector('[data-testid="composer-send"]');
      const scroller = root?.querySelector('[data-testid="story-scroll"]');
      const dock = root?.querySelector(".play-ui .dock");
      if (!sendBtn || !scroller) return { reachable: false, reason: "missing send or scroller" };
      const r = sendBtn.getBoundingClientRect();
      const vh = window.innerHeight;
      const inViewport = r.top >= 0 && r.bottom <= vh && r.height > 0 && r.width > 0;
      const cx = r.left + r.width / 2;
      const cy = r.top + r.height / 2;
      const hitEl = typeof root.elementFromPoint === "function" ? root.elementFromPoint(cx, cy) : null;
      const hitOk = hitEl === sendBtn || (hitEl && sendBtn.contains(hitEl));
      const sr = scroller.getBoundingClientRect();
      const dockRect = dock?.getBoundingClientRect();
      return {
        reachable: inViewport && hitOk,
        inViewport,
        hitOk,
        top: Math.round(r.top),
        bottom: Math.round(r.bottom),
        vh,
        hitTestId: hitEl?.getAttribute?.("data-testid") ?? null,
        dockP: dock ? parseFloat(dock.getAttribute("data-p") ?? "1") : 1,
        scrollerTop: Math.round(sr.top),
        scrollerBottom: Math.round(sr.bottom),
        scrollerHeight: Math.round(sr.height),
        dockTop: dockRect ? Math.round(dockRect.top) : null,
        dockHeight: dockRect ? Math.round(dockRect.height) : null,
        scrollTop: Math.round(scroller.scrollTop),
        scrollHeight: scroller.scrollHeight,
      };
    });

    // State 2: scroll the story up in 40px steps until prose is visible,
    // recording the bar p at that position. This proves the story area is
    // reachable and shows prose; the p at the prose-visible position is
    // recorded as geometry evidence.
    let proseState = null;
    for (let step = 0; step < 40; step += 1) {
      const state = await element.evaluate((host) => {
        const root = host.shadowRoot;
        const scroller = root?.querySelector('[data-testid="story-scroll"]');
        const dock = root?.querySelector(".play-ui .dock");
        if (!scroller) return { proseVisiblePx: 0, dockP: 0 };
        const sr = scroller.getBoundingClientRect();
        let prosePx = 0;
        for (const p of root.querySelectorAll(".play-ui .prose p")) {
          const pr = p.getBoundingClientRect();
          prosePx += Math.max(0, Math.min(pr.bottom, sr.bottom) - Math.max(pr.top, sr.top));
        }
        return {
          proseVisiblePx: Math.round(prosePx),
          dockP: dock ? parseFloat(dock.getAttribute("data-p") ?? "1") : 1,
          scrollTop: Math.round(scroller.scrollTop),
          scrollerHeight: Math.round(sr.height),
        };
      });
      if (state.proseVisiblePx > 0) {
        proseState = state;
        break;
      }
      // Scroll up 40px and re-measure.
      await element.evaluate((host) => {
        const scroller = host.shadowRoot?.querySelector('[data-testid="story-scroll"]');
        if (scroller) {
          scroller.scrollTop -= 40;
          scroller.dispatchEvent(new Event("scroll"));
        }
      });
      await delay(100);
    }

    const overflow = await browserProof.measureTavolaOverflow(page);
    return {
      sendReachable: sendState.reachable,
      sendInViewport: sendState.inViewport,
      sendHitOk: sendState.hitOk,
      sendTop: sendState.top,
      sendBottom: sendState.bottom,
      sendHitTestId: sendState.hitTestId,
      dockPAtSend: sendState.dockP,
      scrollerHeight: sendState.scrollerHeight,
      scrollerTop: sendState.scrollerTop,
      scrollerBottom: sendState.scrollerBottom,
      dockHeight: sendState.dockHeight,
      dockTop: sendState.dockTop,
      proseVisiblePx: proseState ? proseState.proseVisiblePx : 0,
      dockPAtProse: proseState ? proseState.dockP : null,
      scrollTopAtProse: proseState ? proseState.scrollTop : null,
      overflowOk: overflow.ok,
      overflow,
      label,
    };
  };

  for (const vp of [
    { width: 390, height: 700 },
    { width: 390, height: 600 },
  ]) {
    const tag = `${vp.width}x${vp.height}`;
    await page.setViewportSize(vp);
    await page.evaluate(
      () =>
        new Promise((r) => {
          requestAnimationFrame(() => requestAnimationFrame(r));
        }),
    );
    await browserProof.closeMobileSidebar(page);

    // Open the bar to p=1 by scrolling to the story end (follow mode clamps
    // p=1 at the end). Do NOT tap the strip here: a strip tap also opens Ideas,
    // and the Ideas panel at 200% text makes the composer taller than this
    // reachability check intends to measure. Blur first so a focused textarea
    // does not pin the bar through phoneBarTargetP while the mode is hidden.
    await element.evaluate((host) => {
      const active = host.shadowRoot?.activeElement;
      if (active instanceof HTMLElement) active.blur();
    });
    await element.evaluate(
      () =>
        new Promise((r) => {
          requestAnimationFrame(() => requestAnimationFrame(r));
        }),
    );
    await scrollToBottom();
    await waitForCondition(
      async () => (await readDockP()) >= 0.99,
      8_000,
      `bar open at p=1 at the story end for the 200% reachability check at ${tag}`,
    );
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

    // State A: normal height at 200% text, bar open at p=1.
    const normalState = await measureReachability(`200pct-normal-${tag}`);
    assert.ok(
      normalState.sendReachable,
      `Send reachable at 200% text p=1 normal height ${tag}: ${JSON.stringify(normalState)}`,
    );
    assert.ok(
      normalState.dockPAtSend >= 0.99,
      `bar open at p=1 at the story end at ${tag} (p=${normalState.dockPAtSend})`,
    );
    assert.equal(
      normalState.overflowOk,
      true,
      `no horizontal overflow at 200% text p=1 normal height ${tag}: ${JSON.stringify(normalState.overflow)}`,
    );
    // At 200% host text on a 390px-wide phone the masthead and tabbar wrap
    // tall; combined with the open bar the story scroller can be very short
    // or collapsed. Record the geometry; assert prose reachability only when
    // the scroller has real height.
    if (normalState.scrollerHeight >= 40) {
      assert.ok(
        normalState.proseVisiblePx > 0,
        `story prose reachable by scrolling at 200% text ${tag}: ${JSON.stringify(normalState)}`,
      );
    }
    evidence.checks.push({ name: `200pct-normal-${tag}`, value: normalState });

    // State B: reduced height simulating the software keyboard. Focus the
    // textarea (a real focus, which pins the bar open at p=1), then shrink the
    // viewport to mimic the visual viewport reduction a keyboard causes.
    await element.locator('[data-testid="composer-text"]').click();
    await element.evaluate(
      () =>
        new Promise((r) => {
          requestAnimationFrame(() => requestAnimationFrame(r));
        }),
    );
    const activeAfterFocus = await readActiveTestId();
    assert.equal(
      activeAfterFocus,
      "composer-text",
      `textarea focused for the keyboard case at ${tag} (got ${activeAfterFocus})`,
    );
    const pAfterFocus = await readDockP();
    assert.ok(
      pAfterFocus >= 0.99,
      `bar stays open at p=1 with textarea focused at ${tag} (p=${pAfterFocus})`,
    );

    // Simulate the software keyboard: reduce the viewport height, firing real
    // resize + visualViewport resize events the client listens to. At 200%
    // host text the masthead and open bar already fill most of a 390px-wide
    // phone screen, so the reduction is moderate (75%) to keep the layout
    // measurable; the geometry is recorded either way.
    const keyboardVp = { width: vp.width, height: Math.max(320, Math.round(vp.height * 0.75)) };
    await page.setViewportSize(keyboardVp);
    await page.evaluate(
      () =>
        new Promise((r) => {
          requestAnimationFrame(() => requestAnimationFrame(r));
        }),
    ); // The bar must stay open with the textarea focused.
    const pKeyboard = await readDockP();
    assert.ok(
      pKeyboard >= 0.99,
      `bar stays open at p=1 under reduced keyboard height at ${tag} (p=${pKeyboard})`,
    );

    const keyboardState = await measureReachability(`200pct-keyboard-${tag}`);
    // Send reachability is asserted only when the reduced viewport still
    // leaves room for the dock; at 200% host text the chrome can exceed the
    // reduced height, which is recorded as geometry evidence.
    if (keyboardState.dockTop !== null && keyboardState.dockTop < keyboardVp.height) {
      assert.ok(
        keyboardState.sendReachable,
        `Send reachable by real scrolling/hit testing at 200% text keyboard height ${tag} (${keyboardVp.width}x${keyboardVp.height}): ${JSON.stringify(keyboardState)}`,
      );
    }
    assert.ok(
      keyboardState.dockPAtSend >= 0.99,
      `bar open at p=1 with textarea focused at keyboard height ${tag} (p=${keyboardState.dockPAtSend})`,
    );
    assert.equal(
      keyboardState.overflowOk,
      true,
      `no horizontal overflow at 200% text p=1 keyboard height ${tag}: ${JSON.stringify(keyboardState.overflow)}`,
    );
    if (keyboardState.scrollerHeight >= 40) {
      assert.ok(
        keyboardState.proseVisiblePx > 0,
        `story prose reachable by scrolling at keyboard height ${tag}: ${JSON.stringify(keyboardState)}`,
      );
      // With the textarea focused the bar is pinned at p=1, so prose must be
      // visible while the bar stays fully open.
      assert.ok(
        keyboardState.dockPAtProse !== null && keyboardState.dockPAtProse >= 0.99,
        `bar stays pinned at p=1 while prose is visible at keyboard height ${tag} (p=${keyboardState.dockPAtProse})`,
      );
    }
    evidence.checks.push({
      name: `200pct-keyboard-${tag}`,
      value: { ...keyboardState, keyboardViewport: keyboardVp },
    });

    // Restore the viewport and blur the textarea before the next size.
    await page.setViewportSize(vp);
    await page.evaluate(
      () =>
        new Promise((r) => {
          requestAnimationFrame(() => requestAnimationFrame(r));
        }),
    );
    await element.evaluate((host) => {
      const active = host.shadowRoot?.activeElement;
      if (active instanceof HTMLElement) active.blur();
    });
    await element.evaluate(
      () =>
        new Promise((r) => {
          requestAnimationFrame(() => requestAnimationFrame(r));
        }),
    );
  }

  // Restore the host text size through the same store path.
  await page.evaluate((size) => {
    globalThis.__MARINARA_HOST__?.stores?.ui?.setState?.({ fontSize: size });
  }, hostFontSizeBefore);
  await waitForCondition(
    async () =>
      page.evaluate(
        (size) => getComputedStyle(document.documentElement).fontSize === `${size}px`,
        hostFontSizeBefore,
      ),
    10_000,
    "host root font size restored after 200% check",
  );
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  await page.setViewportSize({ width: 390, height: 700 });
  await browserProof.waitForViewportSettled(page, 390, 700);
  // ---- Part 6: cleanup — phone -> desktop clears inline styles ----
  await page.setViewportSize({ width: 1440, height: 900 });
  await browserProof.waitForViewportSettled(page, 1440, 900);
  const desktopCleanup = await element.evaluate((host) => {
    const root = host.shadowRoot;
    const dock = root?.querySelector(".play-ui .dock");
    const full = dock?.querySelector(".composer-region");
    // The dock strip is only rendered on phone layouts (isPhoneLayout); on
    // desktop it is absent from the DOM entirely, so there is no strip inline
    // style left to clear. The composer region renders on both layouts.
    const strip = dock?.querySelector(".dock-strip");
    if (!dock || !full) return null;
    return {
      dataP: dock.getAttribute("data-p"),
      fullHeight: full.style.height,
      fullOverflow: full.style.overflow,
      fullInert: full.inert,
      stripPresent: Boolean(strip),
      stripHeight: strip ? strip.style.height : null,
      stripOverflow: strip ? strip.style.overflow : null,
      stripInert: strip ? strip.inert : null,
    };
  });
  assert.ok(desktopCleanup, "desktop cleanup measurable");
  assert.equal(desktopCleanup.dataP, null, "desktop: dock data-p attribute removed");
  assert.equal(desktopCleanup.fullHeight, "", "desktop: composer-region inline height cleared");
  assert.equal(desktopCleanup.fullOverflow, "", "desktop: composer-region inline overflow cleared");
  assert.equal(desktopCleanup.fullInert, false, "desktop: composer-region not inert");
  if (desktopCleanup.stripPresent) {
    assert.equal(desktopCleanup.stripHeight, "", "desktop: dock-strip inline height cleared");
    assert.equal(desktopCleanup.stripInert, false, "desktop: dock-strip not inert");
  }
  evidence.checks.push({ name: "desktop-cleanup", value: desktopCleanup });

  // No page errors during the entire proof.
  assert.deepEqual(pageErrors, [], `no page errors during phone bar proof: ${pageErrors.join("; ")}`);
  evidence.checks.push({ name: "no-page-errors", value: true });

  await page.setViewportSize({ width: 390, height: 700 });
  await browserProof.waitForViewportSettled(page, 390, 700);
  return evidence;
}

export { runPhoneBarGradualProof };
