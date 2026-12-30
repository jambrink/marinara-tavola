// Failure evidence capture before browser contexts close.
//
// When a step or phase fails, the runner gathers a sanitized stack, the current
// URL, the active wait label, a small DOM/geometry snapshot, console and
// request tails, scripted-provider state when available, the Engine log tail,
// and a Playwright trace. The trace is stopped and saved only on failure, so
// successful runs carry no trace burden. Every text field passes through the
// run's redaction replacements so no credential or private local path reaches
// the evidence directory.

import { readFile } from "node:fs/promises";
import path from "node:path";

export const CONSOLE_TAIL_MAX = 40;
export const REQUEST_TAIL_MAX = 40;
export const ENGINE_LOG_TAIL_LINES = 30;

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

// Collects failure evidence for one failed step or phase. Never throws: each
// source is best-effort so a secondary capture failure cannot mask the original
// error.
export async function captureFailureEvidence(ctx, { label, error, sanitize, tails }) {
  const evidence = {
    label: String(label),
    capturedAt: new Date().toISOString(),
    error: sanitize(error instanceof Error ? error.message : String(error)),
    stack: sanitize(error instanceof Error ? (error.stack ?? "") : ""),
    activeWait: sanitize(ctx.progress?.currentWait?.() ?? "") || null,
    url: null,
    geometry: null,
    consoleTail: [],
    requestTail: [],
    providerState: null,
    engineLogTail: null,
    traceFile: null,
  };

  const page = ctx.page;
  if (page) {
    try {
      evidence.url = sanitize(page.url());
    } catch {
      evidence.url = null;
    }
    try {
      evidence.geometry = await page.evaluate(() => {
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
        return {
          viewport: { width: window.innerWidth, height: window.innerHeight },
          host: rect(host),
          playUi: root ? rect(root.querySelector(".play-ui")) : null,
          storyScroll: root ? rect(root.querySelector('[data-testid="story-scroll"]')) : null,
          dock: root ? rect(root.querySelector(".play-ui .dock")) : null,
          masthead: root ? rect(root.querySelector(".play-ui .masthead")) : null,
          focusedTestId: focused?.getAttribute?.("data-testid") ?? null,
          bodyTextHead: (root?.textContent ?? document.body?.textContent ?? "")
            .replace(/\s+/gu, " ")
            .trim()
            .slice(0, 600),
        };
      });
    } catch {
      evidence.geometry = null;
    }
  }

  if (tails) {
    evidence.consoleTail = tails.console.map((line) => sanitize(line));
    evidence.requestTail = tails.requests.map((line) => sanitize(line));
  }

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

  // Playwright trace: stop and retain only on failure. Successful runs never
  // start or stop a trace, so they carry no trace files.
  if (ctx.browserContext && typeof ctx.browserContext.tracing?.stop === "function") {
    try {
      const safeLabel = String(label)
        .replace(/[^a-z0-9-]+/giu, "-")
        .replace(/^-+|-+$/gu, "");
      const traceName = `trace-${safeLabel || "failure"}.zip`;
      const tracePath = path.join(ctx.evidenceDir, traceName);
      await ctx.browserContext.tracing.stop({ path: tracePath });
      evidence.traceFile = traceName;
    } catch {
      evidence.traceFile = null;
    }
  }

  return evidence;
}
