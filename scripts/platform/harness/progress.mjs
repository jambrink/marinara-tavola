// Progress reporting for the platform runner. Every step and nested phase
// prints a sanitized START line, a 10-second heartbeat with elapsed time and
// the current wait label, and exactly one terminal PASS or FAIL line. There is
// no silent retry: a step that needs recovery reports it as a recorded
// outcome, not a hidden second attempt.
//
// Progress is stack-safe: starting a nested phase pushes a new scope onto the
// stack, and passing or failing that phase pops it, restoring the enclosing
// step's label and wait. The heartbeat always reports the innermost active
// scope, so an enclosing step keeps its heartbeat while non-phase code runs
// between phases. A bounded per-step watchdog fails a step that runs past its
// budget instead of hanging forever; see createStepWatchdog below.

export const HEARTBEAT_MS = 10_000;
export const DEFAULT_STEP_TIMEOUT_MS = 30 * 60_000;

export function createProgress({ log = console.log, sanitize = (value) => String(value) } = {}) {
  // Each scope: { label, waitLabel, startedAt }. The stack top is the
  // innermost active step or phase.
  const stack = [];
  let heartbeatTimer = null;

  const innermost = () => (stack.length > 0 ? stack[stack.length - 1] : null);

  const renderHeartbeat = () => {
    const current = innermost();
    if (!current) return;
    const elapsed = ((Date.now() - current.startedAt) / 1000).toFixed(1);
    const wait = current.waitLabel ? ` waiting: ${sanitize(current.waitLabel)}` : "";
    const pathLabel = stack.map((scope) => scope.label).join(" > ");
    log(`... ${sanitize(pathLabel)} elapsed ${elapsed}s${wait}`);
  };

  const syncHeartbeat = () => {
    if (stack.length > 0 && !heartbeatTimer) {
      heartbeatTimer = setInterval(renderHeartbeat, HEARTBEAT_MS);
      // The heartbeat must never be the only thing keeping the process alive.
      if (typeof heartbeatTimer.unref === "function") heartbeatTimer.unref();
    } else if (stack.length === 0 && heartbeatTimer) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
  };

  // Pops the scope whose label matches, searching from the top. Returns the
  // popped scope or null when no scope matches (for example when the label was
  // already popped by an earlier terminal call).
  const popScope = (label) => {
    for (let index = stack.length - 1; index >= 0; index -= 1) {
      if (stack[index].label === label) {
        return stack.splice(index, 1)[0];
      }
    }
    return null;
  };

  return {
    start(label) {
      stack.push({ label: String(label), waitLabel: null, startedAt: Date.now() });
      log(`START ${sanitize(label)}`);
      syncHeartbeat();
    },
    setWait(label) {
      const current = innermost();
      if (current) current.waitLabel = label == null ? null : String(label);
    },
    currentWait() {
      return innermost()?.waitLabel ?? null;
    },
    currentLabel() {
      return innermost()?.label ?? null;
    },
    // Snapshot of every active scope, innermost last. Failure capture uses
    // this to record the full step/phase path and each scope's wait label.
    activeScopes() {
      const now = Date.now();
      return stack.map((scope) => ({
        label: scope.label,
        waitLabel: scope.waitLabel,
        elapsedMs: now - scope.startedAt,
      }));
    },
    pass(label, { durationMs, required } = {}) {
      popScope(label);
      const parts = [`PASS ${sanitize(label)}`];
      if (typeof durationMs === "number") parts.push(`(${(durationMs / 1000).toFixed(1)}s)`);
      if (typeof required === "string" && required.length > 0) parts.push(`required: ${required}`);
      log(parts.join(" "));
      syncHeartbeat();
    },
    fail(label, error, { durationMs } = {}) {
      popScope(label);
      const message = error instanceof Error ? error.message : String(error);
      const parts = [`FAIL ${sanitize(label)}`];
      if (typeof durationMs === "number") parts.push(`(${(durationMs / 1000).toFixed(1)}s)`);
      parts.push(`: ${sanitize(message).split(/\r?\n/u)[0]}`);
      log(parts.join(" "));
      syncHeartbeat();
    },
    stop() {
      stack.length = 0;
      if (heartbeatTimer) {
        clearInterval(heartbeatTimer);
        heartbeatTimer = null;
      }
    },
  };
}

// A bounded per-step watchdog with cooperative settlement.
//
// Guarantee: when the budget expires, the watchdog (1) rejects its promise so
// the runner marks the step failed, (2) invokes onTimeout so the runner can
// force-close browser contexts and stop the Engine, and (3) the runner then
// awaits a bounded join of the orphaned step promise. After the join window
// the process proceeds to cleanup and exit regardless; the orphaned flow
// cannot keep using Engine or browser resources because they are closed, and
// any further writes it attempts fail against closed resources. The watchdog
// never leaves a flow running against live shared resources after the join
// window.
//
// This is not a bare Promise.race: the timeout path actively closes resources
// and joins the orphan before the runner proceeds.
export function createStepWatchdog({ timeoutMs, label, onTimeout }) {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    return {
      promise: null,
      fired: false,
      cancel() {},
    };
  }
  let timer = null;
  let fired = false;
  const promise = new Promise((_, reject) => {
    timer = setTimeout(() => {
      fired = true;
      try {
        onTimeout?.();
      } catch {
        // onTimeout is best-effort; the rejection below is authoritative.
      }
      reject(new Error(`Watchdog: step "${label}" exceeded its ${Math.round(timeoutMs / 1000)}s budget.`));
    }, timeoutMs);
    if (typeof timer.unref === "function") timer.unref();
  });
  // Prevent an unhandled rejection when the step finishes before the timeout.
  promise.catch(() => undefined);
  return {
    promise,
    get fired() {
      return fired;
    },
    cancel() {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
    },
  };
}

// Waits for a promise to settle, up to joinMs. Returns "settled" when the
// promise resolved or rejected within the window, or "timeout" when it is
// still pending. Used to bound the join of an orphaned step after the
// watchdog force-closes resources.
export function boundedJoin(promise, joinMs) {
  return Promise.race([
    promise.then(
      () => "settled",
      () => "settled",
    ),
    new Promise((resolve) => {
      const timer = setTimeout(() => resolve("timeout"), joinMs);
      if (typeof timer.unref === "function") timer.unref();
    }),
  ]);
}
