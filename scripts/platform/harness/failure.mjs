// Failure evidence capture before browser contexts close, plus a browser
// context/page registry so custom (non-shared) contexts can adopt tracing,
// console/request tails, and failure capture.
//
// When a step or phase fails, the runner gathers a sanitized stack, the current
// URL, the active wait label from the progress scope stack, a DOM snapshot and
// geometry, console and request tails, scripted-provider state when available,
// the Engine log tail, and a Playwright trace. The trace is stopped and saved
// only on failure, so successful runs carry no trace burden. Every text field
// passes through the run's redaction replacements so no credential or private
// local path reaches the evidence directory.
//
// captureFailureEvidence is called at the point of failure — inside the phase
// catch block before progress.fail clears the scope and before any context
// cleanup — so the active wait label and page state identify the actual failed
// phase, not a later step-level state.

import { readFile } from "node:fs/promises";
import path from "node:path";

export const CONSOLE_TAIL_MAX = 40;
export const REQUEST_TAIL_MAX = 40;
export const ENGINE_LOG_TAIL_LINES = 30;
export const DOM_SNAPSHOT_MAX_CHARS = 8000;

function tailLines(text, count) {
  return String(text ?? "")
    .split(/\r?\n/u)
    .filter((line) => line.length > 0)
    .slice(-count)
    .join("\n");
}

function pushBounded(array, value, max) {
  array.push(String(value).slice(0, 500));
  while (array.length > max) array.shift();
}

// Attaches bounded console and request tails to a page. Call once per page;
// the tails object is later read by captureFailureEvidence.
export function attachPageTails(page, tails) {
  page.on("console", (message) => {
    pushBounded(tails.console, `${message.type()}: ${message.text()}`, CONSOLE_TAIL_MAX);
  });
  page.on("request", (request) => {
    pushBounded(tails.requests, `${request.method()} ${request.url()}`, REQUEST_TAIL_MAX);
  });
  page.on("requestfailed", (request) => {
    pushBounded(
      tails.requests,
      `FAILED ${request.method()} ${request.url()} ${request.failure()?.errorText ?? ""}`,
      REQUEST_TAIL_MAX,
    );
  });
}

export function createPageTails() {
  return { console: [], requests: [] };
}

// --- Browser context/page registry ---
//
// The shared context created by ensureBrowserPage is registered here, and
// custom contexts created inside flows can register too. The registry tracks
// which contexts have tracing started, holds each page's console/request
// tails, and provides capture/discard/close lifecycle helpers so failure
// evidence can be gathered from every live context, not only the shared one.

export function createBrowserRegistry() {
  const entries = [];
  let traceCounter = 0;

  return {
    // Registers a context+page pair. Returns the entry so callers can start
    // tracing and reference it later. Attaching tails here means every
    // registered page contributes console/request evidence on failure.
    register(context, page, label) {
      const tails = createPageTails();
      if (page) attachPageTails(page, tails);
      const entry = {
        context,
        page,
        tails,
        label: String(label ?? `context-${entries.length}`),
        tracingStarted: false,
      };
      entries.push(entry);
      return entry;
    },
    // Starts a lightweight trace (no screenshots or DOM snapshots) on a
    // registered context. Idempotent per entry.
    async startTracing(entry) {
      if (entry.tracingStarted || !entry.context) return;
      await entry.context.tracing.start({ screenshots: false, snapshots: false });
      entry.tracingStarted = true;
    },
    entries() {
      return entries.map((entry) => ({ ...entry }));
    },
    // Stops and saves traces for all registered contexts that have tracing
    // started. Returns the list of saved trace file names. Trace names include
    // a monotonically increasing counter so two failures in one run never
    // collide.
    async saveTraces(evidenceDir, labelPrefix) {
      const saved = [];
      for (const entry of entries) {
        if (!entry.tracingStarted || !entry.context) continue;
        try {
          traceCounter += 1;
          const safeLabel = String(labelPrefix)
            .replace(/[^a-z0-9-]+/giu, "-")
            .replace(/^-+|-+$/gu, "");
          const traceName = `trace-${safeLabel || "failure"}-${traceCounter}.zip`;
          const tracePath = path.join(evidenceDir, traceName);
          await entry.context.tracing.stop({ path: tracePath });
          entry.tracingStarted = false;
          saved.push(traceName);
        } catch {
          // A context that already closed cannot save a trace; skip it.
        }
      }
      return saved;
    },
    // Stops and discards traces on all registered contexts. Used on success so
    // green runs carry no trace files.
    async discardTraces() {
      for (const entry of entries) {
        if (!entry.tracingStarted || !entry.context) continue;
        try {
          await entry.context.tracing.stop();
        } catch {
          // Already stopped or never started.
        }
        entry.tracingStarted = false;
      }
    },
    // Closes all registered contexts. Used during cleanup and when the
    // watchdog force-closes resources.
    async closeAll() {
      for (const entry of entries) {
        try {
          await entry.context?.close();
        } catch {
          // Already closed.
        }
      }
    },
  };
}

// Captures a DOM snapshot and geometry from a page. The snapshot includes the
// outerHTML of the Tavola host (or body fallback) truncated to a bounded size,
// plus geometry for key regions and the focused element's test id.
async function captureDomSnapshot(page) {
  return page.evaluate((maxChars) => {
    const host = document.querySelector("marinara-capability-tavola");
    const root = host?.shadowRoot ?? null;
    const rect = (el) => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return {
        top: Math.round(r.top),
        bottom: Math.round(r.bottom),
        left: Math.round(r.left),
        right: Math.round(r.right),
        width: Math.round(r.width),
        height: Math.round(r.height),
      };
    };
    const focused = root?.activeElement ?? document.activeElement;
    let domHtml = "";
    try {
      domHtml = root ? root.innerHTML : (document.body?.innerHTML ?? "");
    } catch {
      domHtml = "";
    }
    return {
      viewport: { width: window.innerWidth, height: window.innerHeight },
      url: location.href,
      host: rect(host),
      playUi: root ? rect(root.querySelector(".play-ui")) : null,
      storyScroll: root ? rect(root.querySelector('[data-testid="story-scroll"]')) : null,
      dock: root ? rect(root.querySelector(".play-ui .dock")) : null,
      masthead: root ? rect(root.querySelector(".play-ui .masthead")) : null,
      focusedTestId: focused?.getAttribute?.("data-testid") ?? null,
      focusedTag: focused?.tagName?.toLowerCase?.() ?? null,
      bodyTextHead: (root?.textContent ?? document.body?.textContent ?? "")
        .replace(/\s+/gu, " ")
        .trim()
        .slice(0, 600),
      domSnapshot: domHtml.slice(0, maxChars),
      domSnapshotTruncated: domHtml.length > maxChars,
    };
  }, DOM_SNAPSHOT_MAX_CHARS);
}

// Collects failure evidence for one failed step or phase. Never throws: each
// source is best-effort so a secondary capture failure cannot mask the original
// error.
//
// Call this at the point of failure, before progress.fail pops the scope and
// before any context cleanup, so activeScopes and page state reflect the
// actual failure point.
//
// Options:
//   ctx       — the runner context (provides progress, evidenceDir,
//               scriptedProvider, engineProcess, browserRegistry)
//   label     — the failed step/phase label
//   error     — the original error
//   sanitize  — the run's redaction function
//   tails     — optional explicit tails (falls back to registry entries)
//   registry  — optional browser registry (falls back to ctx.browserRegistry)
//   saveTrace — whether to stop and save Playwright traces (default true)
export async function captureFailureEvidence(
  ctx,
  { label, error, sanitize, tails, registry, saveTrace = true },
) {
  const evidence = {
    label: String(label),
    capturedAt: new Date().toISOString(),
    error: sanitize(error instanceof Error ? error.message : String(error)),
    stack: sanitize(error instanceof Error ? (error.stack ?? "") : ""),
    activeScopes: [],
    activeWait: null,
    pages: [],
    consoleTail: [],
    requestTail: [],
    providerState: null,
    engineLogTail: null,
    traceFiles: [],
  };

  // Record the full progress scope stack so the evidence identifies the exact
  // step/phase path and each scope's wait label at the moment of failure.
  try {
    evidence.activeScopes = (ctx.progress?.activeScopes?.() ?? []).map((scope) => ({
      label: sanitize(scope.label),
      waitLabel: scope.waitLabel ? sanitize(scope.waitLabel) : null,
      elapsedMs: scope.elapsedMs,
    }));
    evidence.activeWait = sanitize(ctx.progress?.currentWait?.() ?? "") || null;
  } catch {
    // Progress snapshot is best-effort.
  }

  const reg = registry ?? ctx.browserRegistry ?? null;
  const registryEntries = reg ? reg.entries() : [];

  // Capture DOM/geometry/URL from every registered page, plus the shared
  // ctx.page when it is not already registered.
  const pagesToCapture = [];
  const seenPages = new Set();
  for (const entry of registryEntries) {
    if (entry.page && !seenPages.has(entry.page)) {
      seenPages.add(entry.page);
      pagesToCapture.push({ page: entry.page, label: entry.label, tails: entry.tails });
    }
  }
  if (ctx.page && !seenPages.has(ctx.page)) {
    pagesToCapture.push({ page: ctx.page, label: "shared", tails: tails ?? ctx.pageTails });
  }

  for (const { page, label: pageLabel, tails: pageTails } of pagesToCapture) {
    const pageEvidence = { label: pageLabel, url: null, dom: null, consoleTail: [], requestTail: [] };
    try {
      pageEvidence.url = sanitize(page.url());
    } catch {
      pageEvidence.url = null;
    }
    try {
      const dom = await captureDomSnapshot(page);
      pageEvidence.dom = {
        ...dom,
        url: sanitize(dom.url ?? ""),
        bodyTextHead: sanitize(dom.bodyTextHead ?? ""),
        domSnapshot: sanitize(dom.domSnapshot ?? ""),
        focusedTestId: dom.focusedTestId ? sanitize(dom.focusedTestId) : null,
      };
    } catch {
      pageEvidence.dom = null;
    }
    if (pageTails) {
      pageEvidence.consoleTail = pageTails.console.map((line) => sanitize(line));
      pageEvidence.requestTail = pageTails.requests.map((line) => sanitize(line));
      evidence.consoleTail.push(...pageEvidence.consoleTail);
      evidence.requestTail.push(...pageEvidence.requestTail);
    }
    evidence.pages.push(pageEvidence);
  }

  // Backward-compatible top-level fields from the first captured page.
  const firstPage = evidence.pages[0];
  evidence.url = firstPage?.url ?? null;
  evidence.geometry = firstPage?.dom ?? null;
  evidence.domSnapshot = firstPage?.dom?.domSnapshot ?? null;

  if (ctx.scriptedProvider && typeof ctx.scriptedProvider.summary === "function") {
    try {
      evidence.providerState = sanitize(JSON.stringify(ctx.scriptedProvider.summary()));
    } catch {
      evidence.providerState = null;
    }
  }

  if (ctx.engineProcess?.logPath) {
    try {
      const log = await readFile(ctx.engineProcess.logPath, "utf8");
      evidence.engineLogTail = sanitize(tailLines(log, ENGINE_LOG_TAIL_LINES));
    } catch {
      evidence.engineLogTail = null;
    }
  }

  // Playwright traces: stop and save only on failure. Successful runs discard
  // traces via the registry's discardTraces instead.
  if (saveTrace && reg) {
    try {
      evidence.traceFiles = await reg.saveTraces(ctx.evidenceDir, label);
    } catch {
      evidence.traceFiles = [];
    }
  }
  // Backward-compatible single traceFile field.
  evidence.traceFile = evidence.traceFiles[0] ?? null;

  return evidence;
}
