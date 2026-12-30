import assert from "node:assert/strict";
import * as browserProof from "../browser-proof.mjs";
import { delay } from "../support.mjs";
import { shellFitSnapshot, waitForCondition } from "./shared.mjs";

// Shared Play-screen helpers for the responsive layout proofs. These were
// factored out of the former responsive.mjs monolith so each selectable
// layout step (responsive, phone bar, look-turn follow, touch focus, CP4
// lines) imports only the helpers it uses.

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

async function ensurePhoneDockExpanded(page) {
  const compact = await page.evaluate(() => {
    const root = document.querySelector("marinara-capability-tavola")?.shadowRoot;
    const dock = root?.querySelector(".play-ui .dock");
    return dock ? parseFloat(dock.getAttribute("data-p") ?? "1") < 0.5 : false;
  });
  if (compact) {
    await page
      .locator("marinara-capability-tavola")
      .first()
      .locator('[data-testid="dock-strip-write"]')
      .click();
  }
  await waitForCondition(
    async () =>
      page.evaluate(() => {
        const root = document.querySelector("marinara-capability-tavola")?.shadowRoot;
        const send = root?.querySelector('[data-testid="composer-send"]');
        const dock = root?.querySelector(".play-ui .dock");
        const p = dock ? parseFloat(dock.getAttribute("data-p") ?? "0") : 0;
        return Boolean(send && dock && p >= 0.5 && send.getBoundingClientRect().height > 0);
      }),
    8_000,
    "phone dock expanded deliberately with visible Send control",
  );
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
}

async function frameRichProse(page) {
  await page.evaluate(() => {
    const root = document.querySelector("marinara-capability-tavola")?.shadowRoot;
    const sc = root?.querySelector('[data-testid="story-scroll"]');
    if (!sc) return;
    const sr = sc.getBoundingClientRect();
    const paras = [...root.querySelectorAll(".play-ui .prose p")];
    const maxScroll = Math.max(0, sc.scrollHeight - sc.clientHeight);
    const visibleProseAt = (top) => {
      sc.scrollTo({ top, behavior: "instant" });
      const rTop = sc.getBoundingClientRect().top;
      const rBottom = sc.getBoundingClientRect().bottom;
      let sum = 0;
      for (const p of paras) {
        const pr = p.getBoundingClientRect();
        sum += Math.max(0, Math.min(pr.bottom, rBottom) - Math.max(pr.top, rTop));
      }
      return sum;
    };
    let bestTop = 0;
    let bestSum = -1;
    const samples = 48;
    for (let i = 0; i <= samples; i += 1) {
      const candidate = Math.round((maxScroll * i) / samples);
      const sum = visibleProseAt(candidate);
      if (sum > bestSum) {
        bestSum = sum;
        bestTop = candidate;
      }
    }
    sc.scrollTo({ top: bestTop, behavior: "instant" });
    sc.dispatchEvent(new Event("scroll"));
    void sr;
  });
  await browserProof.waitForScrollSettled(page);
  // The scroll can trigger dock follow-mode transitions; wait for the dock
  // geometry to stabilize so subsequent visibility measurements are not taken
  // mid-transition.
  await browserProof.waitForStableGeometry(page, ".play-ui .dock");
}

async function ensureIdeasClosed(page) {
  const element = page.locator("marinara-capability-tavola").first();
  const details = element.locator('[data-testid="ideas"]');
  if ((await details.count()) === 0) return;
  const isOpen = await details.evaluate((node) => Boolean(node.open));
  if (!isOpen) return;
  await element.locator('[data-testid="ideas-toggle"]').click();
  await waitForCondition(
    async () =>
      page.evaluate(() => {
        const root = document.querySelector("marinara-capability-tavola")?.shadowRoot;
        const d = root?.querySelector('[data-testid="ideas"]');
        return d ? !d.open : true;
      }),
    5_000,
    "Ideas closed before reading prose measurement",
  );
}

async function ensureLiveInstantRevealed(page) {
  const card = page
    .locator("marinara-capability-tavola")
    .first()
    .locator('[data-testid="instant-check-card"]');
  if ((await card.count()) === 0 || !(await card.isVisible().catch(() => false))) return false;
  await waitForCondition(
    async () => card.locator('[data-testid="instant-check-roll"]').isEnabled(),
    15_000,
    "staged instant Roll enabled after live reader settles before revealing for layout measurement",
  );
  await card.locator('[data-testid="instant-check-roll"]').click();
  await waitForCondition(
    async () => (await card.count()) === 0,
    10_000,
    "staged instant card revealed to show live prose and Ideas",
  );
  await page
    .locator("marinara-capability-tavola")
    .first()
    .locator('[data-testid="story"]')
    .waitFor({ state: "visible", timeout: 10_000 });
  return true;
}

async function readComputedFonts(page) {
  return page.evaluate(() => {
    const root = document.querySelector("marinara-capability-tavola")?.shadowRoot;
    const sizeOf = (sel) => {
      const el = root?.querySelector(sel);
      return el ? Math.round(parseFloat(getComputedStyle(el).fontSize) * 100) / 100 : null;
    };
    return {
      rootPx: Math.round(parseFloat(getComputedStyle(document.documentElement).fontSize) * 100) / 100,
      prosePx: sizeOf(".play-ui .prose p") ?? sizeOf(".play-ui .prose"),
      sendPx: sizeOf('[data-testid="composer-send"]'),
      inputPx: sizeOf('[data-testid="composer-text"]'),
      lookBtnPx: sizeOf('[data-testid="look-button"]'),
    };
  });
}

async function assertShellFit(page, label) {
  const fit = await shellFitSnapshot(page);
  assert.ok(fit, `${label}: shell fit snapshot present`);
  assert.equal(
    fit.mastheadInVisibleHost,
    true,
    `${label}: masthead inside visible host area: ${JSON.stringify(fit)}`,
  );
  assert.equal(
    fit.dockFootInVisibleHost,
    true,
    `${label}: dock footer inside visible host area: ${JSON.stringify(fit)}`,
  );
  assert.equal(fit.mastheadTopInViewport, true, `${label}: masthead top inside viewport`);
  assert.equal(fit.dockFootBottomInViewport, true, `${label}: dock footer bottom inside viewport`);
  return fit;
}

async function readSkipInertState(element, { tryFocus = true } = {}) {
  return element.evaluate((host, shouldTryFocus) => {
    const root = host.shadowRoot;
    const layout = root.querySelector(".play-ui-layout");
    const links = [...root.querySelectorAll(".skip-link")];
    if (shouldTryFocus) for (const link of links) link.focus();
    const activeNow = root.activeElement;
    return {
      count: links.length,
      layoutInert: Boolean(layout?.inert),
      allInsideLayout: links.length > 0 && links.every((l) => layout && layout.contains(l)),
      allHaveInertAncestor: links.every((l) => Boolean(l.closest("[inert]"))),
      focusLeftOutsideSkipLinks: !shouldTryFocus || links.every((l) => activeNow !== l),
      activeInsideDrawer: Boolean(activeNow?.closest?.('[data-testid="play-drawer"]')),
    };
  }, tryFocus);
}

async function inspectPlayScreen(page, label) {
  const element = page.locator("marinara-capability-tavola").first();
  await browserProof.waitForPlay(page);
  await element.locator('[data-testid="play-turn"]').waitFor({ state: "visible", timeout: 30_000 });
  await ensurePhoneDockExpanded(page);
  await ensureLiveInstantRevealed(page);
  await element.locator('[data-testid="composer-send"]').waitFor({ state: "visible", timeout: 15_000 });
  await waitForCondition(
    async () => {
      const ready = await element.locator(".play-ui .dock").getAttribute("data-reader-ready");
      return ready === "true";
    },
    10_000,
    `${label}: live reader tip ready`,
  );

  const overflow = await browserProof.measureTavolaOverflow(page);
  assert.equal(overflow.ok, true, `${label}: Play has no horizontal overflow: ${JSON.stringify(overflow)}`);

  const controls = await element.evaluate((node) => {
    const root = node.shadowRoot;
    const find = (testId) => root?.querySelector(`[data-testid="${testId}"]`);
    const clean = (value) => (value ?? "").replace(/\s+/gu, " ").trim();
    const labelOf = (input) => clean(input?.labels?.[0]?.textContent ?? input?.getAttribute?.("aria-label"));
    const textOf = (control) => clean(control?.textContent);
    return {
      radioSay: labelOf(find("composer-kind-say")),
      radioDo: labelOf(find("composer-kind-do")),
      tryRadioCount: root?.querySelectorAll('[data-testid="composer-kind-try"]').length ?? 0,
      textarea: labelOf(find("composer-text")),
      send: textOf(find("composer-send")),
      menu: textOf(find("menu-button")),
      tabs: [...(root?.querySelectorAll('[data-testid^="tab-"]') ?? [])].map((tab) => textOf(tab)),
      tabbarCount: root?.querySelectorAll('[data-testid="campaign-tabbar"], .campaign-tabbar').length ?? 0,
    };
  });
  assert.equal(controls.radioSay, "Say", `${label}: Say radio has a label`);
  assert.equal(controls.radioDo, "Do", `${label}: Do radio has a label`);
  assert.equal(controls.tryRadioCount, 0, `${label}: Try radio is removed`);
  assert.equal(controls.textarea, "Action text", `${label}: composer textarea has a label`);
  assert.equal(controls.send, "Send", `${label}: Send control has a name`);
  assert.equal(controls.menu, "Menu", `${label}: Menu button has a name`);
  assert.equal(controls.tabs.length, 0, `${label}: old campaign tabs are absent`);
  assert.equal(controls.tabbarCount, 0, `${label}: old campaign tab bar is absent`);

  const composer = element.locator('[data-testid="composer-text"]');
  const ideasDetails = element.locator('[data-testid="ideas"]');
  await ideasDetails.waitFor({ state: "visible", timeout: 15_000 });
  const ideasToggle = element.locator('[data-testid="ideas-toggle"]');

  // Approved Ideas lifecycle (design item 4): on phones the strip tap opens
  // the bar to p=1 and shows Ideas unless Look-hidden or closed by the player
  // since the bar last fully lowered (p=0 resets the player-closed flag).
  // Desktop keeps Ideas collapsed by default. Establish the starting state
  // deterministically instead of assuming it: on phone, lower the bar fully
  // (Hide if the bar is raised, else scroll away from the end), then tap the
  // strip. A pinned bar ignores scroll, so Hide is the reliable lower path.
  const isPhoneLayout = await element.evaluate((host) =>
    Boolean(host.shadowRoot?.querySelector('[data-testid="dock-strip-write"]')),
  );
  if (isPhoneLayout) {
    const hideBtn = element.locator('[data-testid="dock-collapse"]');
    if ((await hideBtn.count()) > 0 && (await hideBtn.isVisible().catch(() => false))) {
      await hideBtn.click();
      await browserProof.waitForStableGeometry(page, ".play-ui .dock");
    }
    await element.evaluate((host) => {
      const sc = host.shadowRoot?.querySelector('[data-testid="story-scroll"]');
      if (sc) sc.scrollTop = 0;
    });
    await waitForCondition(
      async () => {
        const p = await element.evaluate((host) => {
          const dock = host.shadowRoot?.querySelector(".play-ui .dock");
          return dock ? parseFloat(dock.getAttribute("data-p") ?? "1") : 1;
        });
        return p <= 0.01;
      },
      8_000,
      `${label}: phone bar fully lowers away from the story end`,
    );
    // Wait for the bar animation to settle so the strip geometry is stable.
    await browserProof.waitForStableGeometry(page, ".play-ui .dock");
    await element.locator('[data-testid="dock-strip-write"]').click();
    await waitForCondition(
      async () => await ideasDetails.evaluate((node) => node.open),
      5_000,
      `${label}: phone strip tap opens Ideas (not Look-hidden, not player-closed)`,
    );
    // The player closes Ideas with the toggle; they stay closed until the bar
    // fully lowers again. This gives the keyboard checks a closed starting
    // state on phone exactly as on desktop.
    await ideasToggle.click();
    await waitForCondition(
      async () => !(await ideasDetails.evaluate((node) => node.open)),
      5_000,
      `${label}: Ideas toggle closes Ideas on phone`,
    );
  } else {
    assert.equal(await ideasDetails.evaluate((node) => node.open), false, `${label}: Ideas start collapsed`);
  }
  await ideasToggle.focus();
  await page.keyboard.press("Enter");
  await waitForCondition(
    async () => await ideasDetails.evaluate((node) => node.open),
    5_000,
    `${label}: Enter opens Ideas`,
  );
  const ideaButton = element.locator('[data-testid="idea-0"]');
  await ideaButton.waitFor({ state: "visible", timeout: 5_000 });
  const ideaKind = (await ideaButton.getAttribute("data-choice-kind")) ?? "";
  await ideaButton.focus();
  await page.keyboard.press("Enter");
  await waitForCondition(
    async () => (await composer.inputValue()).length > 0,
    5_000,
    `${label}: Enter on an Idea fills the composer`,
  );
  const ideaFilledComposer = (await composer.inputValue()).length > 0;
  if (ideaKind === "do") {
    assert.equal(
      await element.locator('[data-testid="composer-kind-do"]').isChecked(),
      true,
      `${label}: Idea selected Do`,
    );
  } else {
    assert.equal(
      await element.locator('[data-testid="composer-kind-say"]').isChecked(),
      true,
      `${label}: Idea selected Say`,
    );
  }
  const doRadio = element.locator('[data-testid="composer-kind-do"]');
  await doRadio.focus();
  await page.keyboard.press("Space");
  await waitForCondition(
    async () => await doRadio.isChecked(),
    5_000,
    `${label}: Space selects the Do radio`,
  );
  const keyboardText = "Keyboard draft.";
  await composer.focus();
  await page.keyboard.press("Control+A");
  await page.keyboard.type(keyboardText);
  assert.equal(await composer.inputValue(), keyboardText, `${label}: keyboard text entry works`);
  const fonts = await readComputedFonts(page);
  return {
    overflow,
    controls,
    fonts,
    keyboard: {
      ideaCollapsedByDefault: !isPhoneLayout,
      ideaOpenedByStripTap: isPhoneLayout,
      ideaActivated: ideaFilledComposer,
      ideaKind,
      radioSelectedByKeyboard: true,
      textEntryWorks: true,
    },
  };
}

// Click the live line chip once the reader has settled on the post-action
// state. A branch or a tab switch commits on the server before the reader
// re-renders: the line name comes from progress, but the chapter-closed state
// is only determined once the reader chunks reach the new head
// (data-reader-ready), and the two land in separate renders. A head that ended
// a chapter then hides the line chip behind a local Turn the page button.
// Wait for the name, the loaded head page, and a live-control snapshot that
// holds across two polls, so a sample cannot catch the gap between the name
// update and the chapter-closed class; then clear Turn the page when it
// blocks the chip and click.
async function clickLiveLineChip(element, chip, expectedName, label) {
  const turnPage = element.locator('[data-testid="turn-page-button"]');
  const dock = element.locator(".play-ui .dock");
  let previousSnapshot = null;
  let settled = null;
  const settleDeadline = Date.now() + 20_000;
  while (Date.now() < settleDeadline) {
    const snapshot = {
      name: ((await chip.textContent()) ?? "").includes(expectedName),
      ready: (await dock.getAttribute("data-reader-ready")) === "true",
      chipVisible: await chip.isVisible().catch(() => false),
      turnPageVisible: (await turnPage.count()) > 0 && (await turnPage.isVisible().catch(() => false)),
    };
    const key = JSON.stringify(snapshot);
    if (snapshot.name && snapshot.ready && key === previousSnapshot) {
      settled = snapshot;
      break;
    }
    previousSnapshot = key;
    await delay(300);
  }
  if (!settled) {
    throw new Error(`${label}: line chip did not settle on ${expectedName} with the head page loaded`);
  }
  if (settled.turnPageVisible) {
    // The head ended a chapter: the chapter-closed state hides the line chip
    // behind a local Turn the page button. Clear it first.
    await turnPage.click();
  }
  await chip.waitFor({ state: "visible", timeout: 10_000 });
  await chip.click();
}

export {
  assertShellFit,
  clickLiveLineChip,
  closeReleaseAnnouncement,
  ensureIdeasClosed,
  ensureLiveInstantRevealed,
  ensurePhoneDockExpanded,
  frameRichProse,
  inspectPlayScreen,
  readComputedFonts,
  readSkipInertState,
};
