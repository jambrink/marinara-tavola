// Progress reporting for the platform runner. Every step and nested phase
// prints a sanitized START line, a 10-second heartbeat with elapsed time and
// the current wait label, and exactly one terminal PASS or FAIL line. There is
// no silent retry: a step that needs recovery reports it as a recorded
// outcome, not a hidden second attempt. A bounded per-step watchdog fails a
// step that runs past its budget instead of hanging forever.

export const HEARTBEAT_MS = 10_000;
export const DEFAULT_STEP_TIMEOUT_MS = 30 * 60_000;

export function createProgress({ log = console.log, sanitize = (value) => String(value) } = {}) {
  let heartbeatTimer = null;
  let currentLabel = null;
  let currentWaitLabel = null;
  let startedAt = 0;

  const elapsedSeconds = () => ((Date.now() - startedAt) / 1000).toFixed(1);

  const stopHeartbeat = () => {
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
  };

  const startHeartbeat = () => {
    stopHeartbeat();
    heartbeatTimer = setInterval(() => {
      if (!currentLabel) return;
      const wait = currentWaitLabel ? ` waiting: ${sanitize(currentWaitLabel)}` : "";
      log(`... ${sanitize(currentLabel)} elapsed ${elapsedSeconds()}s${wait}`);
    }, HEARTBEAT_MS);
    // The heartbeat must never be the only thing keeping the process alive.
    if (typeof heartbeatTimer.unref === "function") heartbeatTimer.unref();
  };

  return {
    start(label) {
      currentLabel = label;
      currentWaitLabel = null;
      startedAt = Date.now();
      log(`START ${sanitize(label)}`);
      startHeartbeat();
    },
    setWait(label) {
      currentWaitLabel = label == null ? null : String(label);
    },
    currentWait() {
      return currentWaitLabel;
    },
    currentLabel() {
      return currentLabel;
    },
    pass(label, { durationMs, required } = {}) {
      stopHeartbeat();
      const parts = [`PASS ${sanitize(label)}`];
      if (typeof durationMs === "number") parts.push(`(${(durationMs / 1000).toFixed(1)}s)`);
      if (typeof required === "string" && required.length > 0) parts.push(`required: ${required}`);
      log(parts.join(" "));
      currentLabel = null;
      currentWaitLabel = null;
    },
    fail(label, error, { durationMs } = {}) {
      stopHeartbeat();
      const message = error instanceof Error ? error.message : String(error);
      const parts = [`FAIL ${sanitize(label)}`];
      if (typeof durationMs === "number") parts.push(`(${(durationMs / 1000).toFixed(1)}s)`);
      parts.push(`: ${sanitize(message).split(/\r?\n/u)[0]}`);
      log(parts.join(" "));
      currentLabel = null;
      currentWaitLabel = null;
    },
    stop() {
      stopHeartbeat();
      currentLabel = null;
      currentWaitLabel = null;
    },
  };
}

// Races a step function against a bounded watchdog. On timeout the returned
// promise rejects with a clear error; the orphaned step promise is left to
// settle on its own because the run is already failing and cleanup stops the
// Engine and browser.
export function withWatchdog(promise, timeoutMs, label) {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) return promise;
  let timer = null;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`Watchdog: step "${label}" exceeded its ${Math.round(timeoutMs / 1000)}s budget.`));
    }, timeoutMs);
    if (typeof timer.unref === "function") timer.unref();
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}
