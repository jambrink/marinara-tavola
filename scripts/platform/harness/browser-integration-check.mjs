// Browser integration check for the harness failure-capture path.
//
// This script exercises the actual runner capture path with a real browser and
// a custom (non-shared) context: it registers the context with the browser
// registry, starts tracing, navigates to a minimal page hosting a
// marinara-capability-tavola element, causes a deliberate bounded failure, and
// captures failure evidence through captureFailureEvidence. It verifies that
// the DOM snapshot, active wait label, console/request tails, and a non-empty
// Playwright trace are retained and sanitized, and that a successful custom
// context discards its trace.
//
// It also proves the flow-lifecycle contract the platform flows rely on: a
// realistic try/catch/finally where the catch calls captureFlowFailure before
// the finally closes the context retains the actual page DOM and a non-empty
// trace (not about:blank), secondary context.newPage() pages are registered
// automatically, and a registered chromium.launchPersistentContext browser is
// closed by the registry closeAll watchdog path.
//
// The deliberate fault is explicit, bounded, and impossible in normal runs: it
// lives only in this script and throws a fixed error after a fixed navigation.
//
// Run directly: node scripts/platform/harness/browser-integration-check.mjs
// Exits 0 when every check passes, 1 otherwise. Requires an installed Chrome
// or Edge (same as the platform proof). Set TAVOLA_PLATFORM_BROWSER_CHANNEL to
// select a channel or executable path.

import { createServer } from "node:http";
import { mkdtemp, readdir, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright-core";
import { captureFailureEvidence, createBrowserRegistry } from "./failure.mjs";
import { createProgress } from "./progress.mjs";

const TEST_PAGE_HTML = `<!DOCTYPE html>
<html>
<head><title>Harness integration test</title></head>
<body>
<marinara-capability-tavola id="host"></marinara-capability-tavola>
<script>
  const host = document.getElementById("host");
  const root = host.attachShadow({ mode: "open" });
  root.innerHTML = \`
    <div class="play-ui" data-testid="play-screen">
      <div class="masthead" data-testid="masthead">Masthead</div>
      <div data-testid="story-scroll" style="height:200px;overflow:auto">
        <p>Story prose line one.</p>
        <p>Story prose line two.</p>
      </div>
      <div class="dock" data-testid="dock">
        <button data-testid="composer-send">Send</button>
      </div>
    </div>\`;
  console.log("test-page-ready");
  fetch("/api/probe").catch(() => {});
</script>
</body>
</html>`;

async function launchBrowser() {
  const preferred = process.env.TAVOLA_PLATFORM_BROWSER_CHANNEL;
  const attempts = [];
  if (preferred) {
    attempts.push({ channel: preferred });
  } else {
    attempts.push({ channel: "chrome" });
    attempts.push({ channel: "msedge" });
  }
  let lastError;
  for (const attempt of attempts) {
    try {
      return await chromium.launch({ headless: true, ...attempt });
    } catch (error) {
      lastError = error;
    }
  }
  throw new Error(`No browser available: ${lastError?.message ?? "unknown"}`);
}

async function main() {
  const evidenceDir = await mkdtemp(path.join(os.tmpdir(), "tavola-harness-browser-test-"));
  const results = [];
  const check = (name, ok, detail = "") => {
    results.push({ name, ok, detail });
    console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? `: ${detail}` : ""}`);
  };

  const server = createServer((req, res) => {
    if (req.url === "/api/probe") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end('{"ok":true}');
      return;
    }
    res.writeHead(200, { "content-type": "text/html" });
    res.end(TEST_PAGE_HTML);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  const baseUrl = `http://127.0.0.1:${port}`;

  let browser;
  try {
    browser = await launchBrowser();
  } catch (error) {
    console.log(`SKIP: no browser available: ${error.message}`);
    await new Promise((resolve) => server.close(resolve));
    await rm(evidenceDir, { recursive: true, force: true });
    process.exitCode = 0;
    return;
  }

  const sanitizeSecrets = ["super-secret-token-12345", "C:\\private\\path"];
  const sanitize = (value) => {
    let out = String(value);
    for (const secret of sanitizeSecrets) out = out.split(secret).join("[redacted]");
    return out;
  };

  try {
    // --- Scenario 1: custom context failure capture ---
    const registry = createBrowserRegistry();
    const progress = createProgress({ log: () => undefined, sanitize });
    const customContext = await browser.newContext({ viewport: { width: 800, height: 600 } });
    const customPage = await customContext.newPage();

    const entry = registry.register(customContext, customPage, "custom-test");
    await registry.startTracing(entry);

    progress.start("step integration");
    progress.setWait("waiting for test page");
    progress.start("phase integration/custom");
    progress.setWait("waiting for shadow root");

    await customPage.goto(baseUrl, { waitUntil: "domcontentloaded" });
    await customPage.waitForSelector("marinara-capability-tavola");
    // Emit a console message containing a secret to prove sanitization.
    await customPage.evaluate((secret) => console.log(`leaked ${secret}`), sanitizeSecrets[0]);
    await customPage.evaluate(() => fetch("/api/probe").catch(() => {}));
    await customPage.waitForTimeout(200);

    // Deliberate bounded fault: explicit, test-only, impossible in normal runs.
    const deliberateError = new Error(`deliberate test fault with ${sanitizeSecrets[0]}`);

    const evidence = await captureFailureEvidence(
      {
        progress,
        evidenceDir,
        browserRegistry: registry,
        page: customPage,
        pageTails: entry.tails,
        scriptedProvider: null,
        engineProcess: null,
      },
      {
        label: "phase integration/custom",
        error: deliberateError,
        sanitize,
      },
    );

    progress.fail("phase integration/custom", deliberateError);
    progress.fail("step integration", deliberateError);

    // Verify evidence contents.
    check("evidence has error message", evidence.error.includes("deliberate test fault"));
    check("evidence error is sanitized", !evidence.error.includes(sanitizeSecrets[0]));
    check("evidence has stack", typeof evidence.stack === "string" && evidence.stack.length > 0);
    check("evidence stack is sanitized", !evidence.stack.includes(sanitizeSecrets[0]));
    check(
      "evidence has active scopes",
      Array.isArray(evidence.activeScopes) && evidence.activeScopes.length >= 2,
      `scopes: ${evidence.activeScopes?.map((s) => s.label).join(" > ")}`,
    );
    check(
      "evidence active wait identifies phase",
      evidence.activeWait === "waiting for shadow root",
      `got: ${evidence.activeWait}`,
    );
    check("evidence has pages array", Array.isArray(evidence.pages) && evidence.pages.length >= 1);
    const firstPage = evidence.pages?.[0];
    check("page evidence has URL", typeof firstPage?.url === "string" && firstPage.url.includes("127.0.0.1"));
    check(
      "page evidence has DOM snapshot",
      typeof firstPage?.dom?.domSnapshot === "string" && firstPage.dom.domSnapshot.length > 100,
      `length: ${firstPage?.dom?.domSnapshot?.length}`,
    );
    check("DOM snapshot contains play-ui", firstPage?.dom?.domSnapshot?.includes("play-ui") ?? false);
    check(
      "DOM snapshot contains story-scroll testid",
      firstPage?.dom?.domSnapshot?.includes("story-scroll") ?? false,
    );
    check(
      "page evidence has geometry",
      firstPage?.dom?.viewport?.width === 800 && firstPage?.dom?.viewport?.height === 600,
    );
    check(
      "console tail captured and sanitized",
      evidence.consoleTail.length > 0 &&
        !evidence.consoleTail.some((line) => line.includes(sanitizeSecrets[0])),
      `entries: ${evidence.consoleTail.length}`,
    );
    check(
      "request tail captured",
      evidence.requestTail.length > 0,
      `entries: ${evidence.requestTail.length}`,
    );
    check(
      "trace file saved",
      Array.isArray(evidence.traceFiles) && evidence.traceFiles.length > 0,
      `files: ${evidence.traceFiles?.join(", ")}`,
    );

    // Verify the trace file exists and is non-empty.
    if (evidence.traceFiles?.length > 0) {
      const tracePath = path.join(evidenceDir, evidence.traceFiles[0]);
      const traceStat = await stat(tracePath).catch(() => null);
      check(
        "trace file exists and is non-empty",
        traceStat !== null && traceStat.size > 0,
        `size: ${traceStat?.size}`,
      );
    }

    await customContext.close().catch(() => undefined);

    // --- Scenario 2: successful custom context discards trace ---
    const registry2 = createBrowserRegistry();
    const successContext = await browser.newContext();
    const successPage = await successContext.newPage();
    const entry2 = registry2.register(successContext, successPage, "custom-success");
    await registry2.startTracing(entry2);
    await successPage.goto(baseUrl, { waitUntil: "domcontentloaded" });
    await registry2.discardTraces();
    await successContext.close().catch(() => undefined);

    const filesAfterSuccess = await readdir(evidenceDir);
    const tracesAfterSuccess = filesAfterSuccess.filter((name) => name.startsWith("trace-"));
    check(
      "successful context leaves no new trace",
      tracesAfterSuccess.length === (evidence.traceFiles?.length ?? 0),
      `traces: ${tracesAfterSuccess.join(", ")}`,
    );

    // --- Scenario 3: stack-safe progress ---
    const lines = [];
    const p2 = createProgress({ log: (line) => lines.push(line), sanitize: (s) => String(s) });
    p2.start("step outer");
    p2.setWait("outer wait");
    p2.start("phase outer/inner");
    p2.setWait("inner wait");
    check("innermost wait is inner", p2.currentWait() === "inner wait");
    p2.pass("phase outer/inner", { durationMs: 100 });
    check("after phase pass, outer wait restored", p2.currentWait() === "outer wait");
    check("after phase pass, outer label restored", p2.currentLabel() === "step outer");
    p2.pass("step outer", { durationMs: 200 });
    check("after step pass, no active scope", p2.currentLabel() === null);
    check(
      "START/PASS lines printed for both scopes",
      lines.includes("START step outer") &&
        lines.includes("START phase outer/inner") &&
        lines.some((l) => l.startsWith("PASS phase outer/inner")) &&
        lines.some((l) => l.startsWith("PASS step outer")),
    );

    // --- Scenario 4: real non-detaching overlay fails at dismissal ---
    // A stub Engine app banner matches the APP_BANNER_HOST_SELECTOR but its
    // Dismiss click never removes it. dismissAppBanners must throw at the
    // dismissal point (waitForDetachedOrFail), not later at an intercepted
    // click, and the error must carry the dismissal label and cause.
    const { dismissAppBanners } = await import("../browser-proof.mjs");
    const overlayContext = await browser.newContext({ viewport: { width: 800, height: 600 } });
    const overlayPage = await overlayContext.newPage();
    // Serve a page with a stub banner that matches the Engine selector but
    // never detaches when Dismiss is clicked.
    await overlayPage.setContent(`<!DOCTYPE html>
<html><body>
<div class="fixed max-h-[50dvh] safe-area-inset" id="stub-banner">
  <span>Stub banner</span>
  <button id="stub-dismiss">Dismiss</button>
</div>
<script>
  // The Dismiss click deliberately does NOT remove the banner.
  document.getElementById("stub-dismiss").addEventListener("click", () => {
    console.log("dismiss-clicked-but-stays");
  });
</script>
</body></html>`);
    let dismissalError = null;
    try {
      await dismissAppBanners(overlayPage);
    } catch (error) {
      dismissalError = error;
    }
    check(
      "non-detaching overlay throws at dismissal",
      dismissalError !== null,
      dismissalError ? String(dismissalError.message).slice(0, 120) : "no error thrown",
    );
    check(
      "dismissal error names the dismissal label",
      dismissalError !== null && /banner dismissal|did not detach/i.test(String(dismissalError.message)),
      dismissalError ? String(dismissalError.message).slice(0, 160) : "no error",
    );
    check(
      "dismissal error preserves cause",
      dismissalError !== null && dismissalError.cause != null,
      dismissalError?.cause ? String(dismissalError.cause).slice(0, 80) : "no cause",
    );
    await overlayContext.close().catch(() => undefined);

    // --- Scenario 5: nested wait-label restoration via withWait ---
    // Verifies that withWait restores the previous label in finally, including
    // when the inner function throws.
    const { runWithCtx, withWait, getCurrentCtx } = await import("./ctx.mjs");
    const labelProgress = createProgress({ log: () => undefined, sanitize: (s) => String(s) });
    const labelCtx = { progress: labelProgress };
    labelProgress.start("step labels");
    labelProgress.setWait("outer operation");
    await runWithCtx(labelCtx, async () => {
      check("ctx bound inside runWithCtx", getCurrentCtx() === labelCtx);
      await withWait("inner operation", async () => {
        check("inner label active", labelProgress.currentWait() === "inner operation");
      });
      check("outer label restored after withWait", labelProgress.currentWait() === "outer operation");
      // Also restores when the inner function throws.
      try {
        await withWait("throwing operation", async () => {
          throw new Error("deliberate");
        });
      } catch {
        // expected
      }
      check(
        "outer label restored after throwing withWait",
        labelProgress.currentWait() === "outer operation",
      );
    });
    check("ctx unbound after runWithCtx", getCurrentCtx() === null);
    labelProgress.pass("step labels", { durationMs: 1 });

    // --- Scenario 6: flow-style try/catch/finally lifecycle capture ---
    // Mirrors the CP7/CP8/reader_return lifecycle: a custom context
    // registered with the registry, a try body that fails, a catch that calls
    // captureFlowFailure while the context is still open, and a finally that
    // closes the context. The captured evidence must carry the actual page
    // DOM and a non-empty trace — not about:blank from a closed context. A
    // secondary page opened through context.newPage() must be registered
    // automatically via the context page event and appear in the capture.
    const { captureFlowFailure } = await import("./failure.mjs");
    const registry3 = createBrowserRegistry();
    const progress3 = createProgress({ log: () => undefined, sanitize });
    const makeFlowCtx = (registry, stepRecord) => ({
      progress: progress3,
      evidenceDir,
      browserRegistry: registry,
      sanitize,
      currentStepRecord: stepRecord,
      flowFailureCaptured: false,
      flowFailureEvidence: null,
      page: null,
      scriptedProvider: null,
      engineProcess: null,
    });
    const flowCtx = makeFlowCtx(registry3, { id: "integration-flow", phases: [] });
    const flowContext = await browser.newContext({ viewport: { width: 800, height: 600 } });
    const flowPage = await flowContext.newPage();
    const flowEntry = registry3.register(flowContext, flowPage, "flow-lifecycle");
    await registry3.startTracing(flowEntry);
    // Secondary tab: registered automatically through the context page event.
    const secondPage = await flowContext.newPage();
    await secondPage.goto(baseUrl, { waitUntil: "domcontentloaded" });
    const registeredPages = registry3.entries().filter((entry) => entry.page);
    check(
      "secondary context.newPage() page auto-registered with tails",
      registeredPages.length === 2 &&
        registeredPages.some((entry) => entry.page === secondPage && entry.tails),
      `registered pages: ${registeredPages.length}`,
    );
    progress3.start("step integration-flow");
    progress3.setWait("flow body");
    let flowError = null;
    try {
      try {
        await flowPage.goto(baseUrl, { waitUntil: "domcontentloaded" });
        await flowPage.waitForSelector("marinara-capability-tavola");
        throw new Error("deliberate flow-lifecycle fault");
      } catch (error) {
        await captureFlowFailure(flowCtx, "flow-lifecycle proof", error);
        throw error;
      } finally {
        await flowContext.close().catch(() => undefined);
      }
    } catch (error) {
      flowError = error;
    }
    check(
      "flow lifecycle rethrows the original error",
      flowError?.message === "deliberate flow-lifecycle fault",
    );
    check("flow capture marked on ctx", flowCtx.flowFailureCaptured === true);
    const flowEvidence = flowCtx.flowFailureEvidence;
    check("flow evidence captured before context closure", flowEvidence != null);
    const flowFirstPage = flowEvidence?.pages?.[0];
    check(
      "flow evidence page URL is the real page, not about:blank",
      typeof flowFirstPage?.url === "string" && flowFirstPage.url.includes("127.0.0.1"),
      `got: ${flowFirstPage?.url}`,
    );
    check(
      "flow evidence DOM snapshot is the actual page DOM",
      flowFirstPage?.dom?.domSnapshot?.includes("play-ui") ?? false,
    );
    check(
      "flow evidence includes the secondary page DOM too",
      (flowEvidence?.pages?.length ?? 0) >= 2 &&
        flowEvidence.pages.some((page) => page.dom?.domSnapshot?.includes("play-ui")),
      `pages: ${flowEvidence?.pages?.length}`,
    );
    check(
      "flow evidence trace saved and non-empty",
      (flowEvidence?.traceFiles?.length ?? 0) > 0 &&
        (await stat(path.join(evidenceDir, flowEvidence.traceFiles[0])).catch(() => null))?.size > 0,
      `files: ${flowEvidence?.traceFiles?.join(", ")}`,
    );
    // A second capture call must not duplicate evidence on rethrow.
    const againEvidence = await captureFlowFailure(flowCtx, "flow-lifecycle proof again", new Error("again"));
    check("repeated captureFlowFailure does not recapture", againEvidence === flowEvidence);
    // A phase that already captured must suppress the flow-level capture.
    const phaseCtx = makeFlowCtx(createBrowserRegistry(), {
      id: "integration-phase",
      phases: [{ id: "p", failureEvidence: { label: "phase" }, phases: [] }],
    });
    const phaseSkipped = await captureFlowFailure(phaseCtx, "flow after phase", new Error("phase fail"));
    check(
      "flow capture skipped when a phase already captured",
      phaseSkipped === null && phaseCtx.flowFailureEvidence === null && phaseCtx.flowFailureCaptured === true,
    );

    // --- Scenario 7: persistent context capture and watchdog force-close ---
    // chromium.launchPersistentContext owns an independent browser. Once
    // registered, captureFlowFailure must save its actual page DOM and trace,
    // and the registry closeAll (the watchdog force-close path) must close
    // that browser so no orphan process survives.
    const profileDir = await mkdtemp(path.join(os.tmpdir(), "tavola-harness-persistent-"));
    let persistentContext = null;
    try {
      const attempts = process.env.TAVOLA_PLATFORM_BROWSER_CHANNEL
        ? [{ channel: process.env.TAVOLA_PLATFORM_BROWSER_CHANNEL }]
        : [{ channel: "chrome" }, { channel: "msedge" }];
      let lastError = null;
      for (const attempt of attempts) {
        try {
          persistentContext = await chromium.launchPersistentContext(profileDir, {
            headless: true,
            ...attempt,
          });
          break;
        } catch (error) {
          lastError = error;
        }
      }
      if (!persistentContext) throw lastError ?? new Error("no persistent browser available");
      const persistentPage = persistentContext.pages()[0] ?? (await persistentContext.newPage());
      const registry4 = createBrowserRegistry();
      const persistentEntry = registry4.register(persistentContext, persistentPage, "persistent-zoom");
      await registry4.startTracing(persistentEntry);
      const persistentCtx = makeFlowCtx(registry4, { id: "integration-persistent", phases: [] });
      await persistentPage.goto(baseUrl, { waitUntil: "domcontentloaded" });
      await persistentPage.waitForSelector("marinara-capability-tavola");
      await captureFlowFailure(persistentCtx, "persistent proof", new Error("deliberate persistent fault"));
      const persistentEvidence = persistentCtx.flowFailureEvidence;
      check(
        "persistent evidence page URL is the real page",
        typeof persistentEvidence?.pages?.[0]?.url === "string" &&
          persistentEvidence.pages[0].url.includes("127.0.0.1"),
        `got: ${persistentEvidence?.pages?.[0]?.url}`,
      );
      check(
        "persistent evidence DOM snapshot is the actual page DOM",
        persistentEvidence?.pages?.[0]?.dom?.domSnapshot?.includes("play-ui") ?? false,
      );
      check(
        "persistent evidence trace saved and non-empty",
        (persistentEvidence?.traceFiles?.length ?? 0) > 0 &&
          (await stat(path.join(evidenceDir, persistentEvidence.traceFiles[0])).catch(() => null))?.size > 0,
        `files: ${persistentEvidence?.traceFiles?.join(", ")}`,
      );
      // Watchdog simulation: force-close every registered resource.
      await registry4.closeAll();
      let closedError = null;
      try {
        await persistentContext.newPage();
      } catch (error) {
        closedError = error;
      }
      check(
        "registry closeAll closes the persistent context browser",
        closedError !== null && /closed/iu.test(String(closedError.message)),
        closedError ? String(closedError.message).slice(0, 120) : "newPage still worked after closeAll",
      );
      persistentContext = null;
    } finally {
      if (persistentContext) await persistentContext.close().catch(() => undefined);
      await rm(profileDir, { recursive: true, force: true }).catch(() => undefined);
    }
  } finally {
    await browser.close().catch(() => undefined);
    await new Promise((resolve) => server.close(resolve));
  }

  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed.`);
  console.log(`Evidence directory: ${evidenceDir}`);

  // Clean up only on success; keep evidence on failure for inspection.
  if (failed.length === 0) {
    await rm(evidenceDir, { recursive: true, force: true });
    console.log("Evidence cleaned up (all checks passed).");
  } else {
    console.log("Evidence retained for inspection.");
    process.exitCode = 1;
  }
}

await main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
