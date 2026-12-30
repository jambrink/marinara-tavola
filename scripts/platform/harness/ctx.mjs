// Implicit runner-context propagation via AsyncLocalStorage.
//
// Rank 4 requires operation-specific wait labels in heartbeat and failure
// evidence (for example the waitForCampaignDetail label, the campaign ID being
// opened, the overlay being dismissed). Passing ctx explicitly to every helper
// call site would mean editing hundreds of invocations. Instead the runner
// binds ctx once around each step/phase, and helpers read it implicitly through
// getCurrentCtx(). Nested scopes restore the previous ctx in finally, so a
// phase inside a step sees the same ctx and a completed phase restores the
// step-level binding.
//
// This module has no dependencies on the rest of the harness; it is safe to
// import from any flow or helper.

import { AsyncLocalStorage } from "node:async_hooks";

const storage = new AsyncLocalStorage();

// Binds ctx for the duration of fn. The previous binding (if any) is restored
// in finally, so nested runWithCtx calls compose safely.
export async function runWithCtx(ctx, fn) {
  return storage.run(ctx, fn);
}

// Returns the currently bound ctx, or null when called outside a runner scope.
export function getCurrentCtx() {
  return storage.getStore() ?? null;
}

// Sets an operation-specific wait label on the current ctx's progress scope.
// No-op when no ctx is bound (for example in pure unit tests). Returns a
// restore function that puts the previous label back; call it in finally.
export function setWaitLabel(label) {
  const ctx = getCurrentCtx();
  const progress = ctx?.progress;
  if (!progress || typeof progress.setWait !== "function") return () => {};
  const previous = typeof progress.currentWait === "function" ? progress.currentWait() : null;
  progress.setWait(label);
  return () => {
    progress.setWait(previous);
  };
}

// Runs fn with an operation-specific wait label, restoring the previous label
// in finally. This is the primary helper for wiring wait labels into shared
// condition/navigation/job helpers without changing their signatures.
export async function withWait(label, fn) {
  const restore = setWaitLabel(label);
  try {
    return await fn();
  } finally {
    restore();
  }
}
