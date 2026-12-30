import assert from "node:assert/strict";
import { test } from "node:test";
import { startScriptedProvider } from "../scripts/platform/scripted-provider.mjs";

// Unit tests for the scripted provider's named hold/release controls. These
// replace the old fixed delayMs/phaseDelayMs sleeps: a held call stays pending
// until the matching release, and the call log records the held duration.

async function postChat(baseUrl, messages) {
  const response = await fetch(`${baseUrl}/v1/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ messages }),
  });
  return { status: response.status, body: await response.json() };
}

function narratorOpeningMessages(marker = "") {
  return [
    { role: "system", content: "You are the narrator and game master" },
    { role: "user", content: `# Your job\n\nOPENING\n\n${marker}` },
  ];
}

function planMessages(marker = "") {
  return [
    { role: "system", content: "You create a hidden story plan" },
    { role: "user", content: `Create the plan.${marker}` },
  ];
}

test("provider: a held call stays pending until released", async () => {
  const provider = await startScriptedProvider();
  try {
    provider.holdCalls(
      "test-hold",
      ({ scenario, callKind }) => scenario === "opening" && callKind === "narrator",
    );
    const pending = postChat(provider.baseUrl, narratorOpeningMessages());
    // Give the call time to arrive and be held.
    await new Promise((resolve) => setTimeout(resolve, 300));
    const held = provider.heldCalls();
    assert.equal(held.length, 1, "one call is held");
    assert.equal(held[0].ruleName, "test-hold", "held call names its rule");
    assert.equal(held[0].callKind, "narrator", "held call is the narrator call");
    // The call has not completed yet.
    const callsBefore = provider.getCalls();
    assert.equal(callsBefore[0]?.outcome, "pending", "held call is still pending");
    provider.releaseCalls("test-hold");
    const result = await pending;
    assert.equal(result.status, 200, "released call completes with 200");
    const callsAfter = provider.getCalls();
    assert.equal(callsAfter[0]?.outcome, "completed", "released call completed");
    assert.ok((callsAfter[0]?.durationMs ?? 0) > 0, "held call recorded a non-zero duration");
    assert.equal(provider.heldCalls().length, 0, "no calls remain held after release");
  } finally {
    await provider.close();
  }
});

test("provider: releaseCalls only frees the named rule", async () => {
  const provider = await startScriptedProvider();
  try {
    provider.holdCalls("hold-a", ({ callKind }) => callKind === "plan");
    provider.holdCalls("hold-b", ({ callKind }) => callKind === "narrator");
    const planPending = postChat(provider.baseUrl, planMessages());
    const narratorPending = postChat(provider.baseUrl, narratorOpeningMessages());
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal(provider.heldCalls().length, 2, "both calls are held");
    provider.releaseCalls("hold-a");
    const planResult = await planPending;
    assert.equal(planResult.status, 200, "plan call released");
    // The narrator call is still held.
    const stillHeld = provider.heldCalls();
    assert.equal(stillHeld.length, 1, "narrator call still held");
    assert.equal(stillHeld[0].ruleName, "hold-b", "remaining hold is hold-b");
    provider.releaseCalls("hold-b");
    const narratorResult = await narratorPending;
    assert.equal(narratorResult.status, 200, "narrator call released");
  } finally {
    await provider.close();
  }
});

test("provider: releaseAllCalls frees every hold and clears all rules", async () => {
  const provider = await startScriptedProvider();
  try {
    provider.holdCalls("hold-a", ({ callKind }) => callKind === "plan");
    provider.holdCalls("hold-b", ({ callKind }) => callKind === "narrator");
    const planPending = postChat(provider.baseUrl, planMessages());
    const narratorPending = postChat(provider.baseUrl, narratorOpeningMessages());
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal(provider.heldCalls().length, 2, "both calls held");
    provider.releaseAllCalls();
    const [planResult, narratorResult] = await Promise.all([planPending, narratorPending]);
    assert.equal(planResult.status, 200, "plan released by releaseAllCalls");
    assert.equal(narratorResult.status, 200, "narrator released by releaseAllCalls");
    assert.equal(provider.heldCalls().length, 0, "no holds remain");
    // Rules are cleared: a new matching call is not held.
    const fresh = await postChat(provider.baseUrl, planMessages());
    assert.equal(fresh.status, 200, "new call after releaseAllCalls is not held");
  } finally {
    await provider.close();
  }
});

test("provider: unmatched calls are never held", async () => {
  const provider = await startScriptedProvider();
  try {
    provider.holdCalls("only-plan", ({ callKind }) => callKind === "plan");
    // A narrator call does not match the plan-only rule.
    const result = await postChat(provider.baseUrl, narratorOpeningMessages());
    assert.equal(result.status, 200, "unmatched call completes immediately");
    assert.equal(provider.heldCalls().length, 0, "nothing was held");
  } finally {
    await provider.close();
  }
});

test("provider: summary reports active hold rules and pending holds", async () => {
  const provider = await startScriptedProvider();
  try {
    provider.holdCalls("summary-hold", ({ callKind }) => callKind === "narrator");
    const pending = postChat(provider.baseUrl, narratorOpeningMessages());
    await new Promise((resolve) => setTimeout(resolve, 300));
    const summary = provider.summary();
    assert.deepEqual(summary.activeHoldRules, ["summary-hold"], "summary lists active rules");
    assert.equal(summary.pendingHolds, 1, "summary counts pending holds");
    provider.releaseAllCalls();
    await pending;
  } finally {
    await provider.close();
  }
});

test("provider: close cancels held calls", async () => {
  const provider = await startScriptedProvider();
  provider.holdCalls("close-hold", ({ callKind }) => callKind === "narrator");
  const pending = postChat(provider.baseUrl, narratorOpeningMessages()).catch((error) => error);
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(provider.heldCalls().length, 1, "call is held before close");
  await provider.close();
  const result = await pending;
  // The pending fetch either fails (connection destroyed) or the call is
  // marked aborted. Either way it does not hang.
  assert.ok(result instanceof Error || result.status !== 200, "held call did not complete normally");
});
