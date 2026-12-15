import test from "node:test";
import assert from "node:assert/strict";
import {
  ACTION_TEXT_MAX,
  activeCampaignStorageKey,
  campaignFieldsEqual,
  clipText,
  clientError,
  draftStorageKey,
  formatChangeCounts,
  formatCheckSummary,
  formatDuration,
  formatIssue,
  formatRepair,
  formatTokenUsage,
  formatUpdatedAt,
  formatYesNo,
  isTerminalJobStatus,
  jobStorageKey,
  mapApiError,
  nextPollDelayMs,
  parseStoredCampaignId,
  parseStoredJobId,
  parseStoredProbeDraft,
  pollDelayMs,
  POLL_BACKOFF_MS,
  serializeProbeDraft,
  shouldSchedulePoll,
  summarizeProbeResult,
} from "../src/client/pure.ts";

const CAMPAIGN_ID = "tavola:campaign:00000000-0000-4000-8000-000000000001";
const OTHER_CAMPAIGN_ID = "tavola:campaign:00000000-0000-4000-8000-000000000002";

function probeResult(overrides = {}) {
  return {
    beats: [{ kind: "narration", text: "Rain falls." }],
    recap: "Rain falls.",
    choices: [{ kind: "say", text: "Ask the ferryman." }],
    changes: {
      npcs: [{ op: "create", id: "tavola:npc:req-1:0", name: "Ferryman" }],
      quests: [{ op: "create", id: "tavola:quest:req-1:1", title: "Find a boat" }],
      facts: [{ op: "add", id: "tavola:fact:req-1:2", text: "The lock is shut." }],
      pressures: [],
      scene: { location: "River dock", present: [] },
    },
    ...overrides,
  };
}

test("API errors map auth, network, conflict, validation, and bounded messages", () => {
  assert.equal(mapApiError(401, { error: "login_required" }).kind, "auth");
  assert.equal(mapApiError(403, { error: "forbidden" }).kind, "auth");
  assert.match(mapApiError(401, null).message, /Sign in to Marinara Engine or use an admin grant/);

  const network = mapApiError(0, null, true);
  assert.equal(network.kind, "network");
  assert.match(network.message, /Could not reach Marinara Engine/);

  const conflict = mapApiError(409, { error: "conflict", currentRevision: 4 });
  assert.equal(conflict.kind, "conflict");
  assert.equal(conflict.currentRevision, 4);
  assert.match(conflict.message, /changed elsewhere/);

  const running = mapApiError(409, { error: "job_running", jobId: "job-1" });
  assert.equal(running.kind, "job_running");
  assert.equal(running.jobId, "job-1");

  const invalid = mapApiError(400, {
    error: "invalid_input",
    issues: [{ path: "title", code: "title.too_long" }],
  });
  assert.equal(invalid.kind, "validation");
  assert.deepEqual(invalid.issues, [{ path: "title", code: "title.too_long" }]);

  const missing = mapApiError(400, {
    error: "connection_missing",
    message: "Choose a Narrator connection for this campaign.",
  });
  assert.equal(missing.kind, "request");
  assert.match(missing.message, /Choose a Narrator connection/);

  const long = mapApiError(500, { error: "internal", message: "x".repeat(600) });
  assert.equal(long.kind, "server");
  assert.ok(long.message.length <= 300);
  assert.ok(long.message.endsWith("..."));
});

test("server issues format as literal field messages", () => {
  assert.equal(formatIssue({ path: "title", code: "title.too_long" }), "Title is too long.");
  assert.equal(formatIssue({ path: "premise", code: "premise.required" }), "Premise is required.");
  assert.equal(
    formatIssue({ path: "playerDescription", code: "playerDescription.too_long" }),
    "Player description is too long.",
  );
  assert.equal(formatIssue({ path: "action.kind", code: "action.kind" }), "Choose Say, Do, or Try.");
  assert.equal(formatIssue({ path: "action.text", code: "action.text" }), "Enter the action text.");
  assert.equal(
    formatIssue({ path: "changes", code: "changes.empty" }),
    "Change at least one field before saving.",
  );
  assert.equal(formatIssue({ path: "extra", code: "unknown_key" }), "Unknown field: extra.");
});

test("probe draft, job, and campaign storage keys are scoped and validated", () => {
  assert.notEqual(draftStorageKey(CAMPAIGN_ID), draftStorageKey(OTHER_CAMPAIGN_ID));
  assert.notEqual(jobStorageKey(CAMPAIGN_ID), jobStorageKey(OTHER_CAMPAIGN_ID));
  assert.notEqual(draftStorageKey(CAMPAIGN_ID), jobStorageKey(CAMPAIGN_ID));
  assert.equal(activeCampaignStorageKey(), activeCampaignStorageKey());

  const draft = { kind: "try", text: "Open the lock." };
  assert.deepEqual(parseStoredProbeDraft(serializeProbeDraft(draft)), draft);
  assert.equal(parseStoredProbeDraft(null), null);
  assert.equal(parseStoredProbeDraft("{"), null);
  assert.equal(parseStoredProbeDraft(JSON.stringify({ kind: "shout", text: "Hi" })), null);
  assert.equal(parseStoredProbeDraft(JSON.stringify({ kind: "say", text: 3 })), null);

  const longDraft = parseStoredProbeDraft(serializeProbeDraft({ kind: "say", text: "x".repeat(3000) }));
  assert.equal(longDraft?.text.length, ACTION_TEXT_MAX);

  assert.equal(parseStoredJobId("job-1.abc_X"), "job-1.abc_X");
  assert.equal(parseStoredJobId("bad job id!"), null);
  assert.equal(parseStoredJobId(""), null);
  assert.equal(parseStoredJobId(null), null);

  assert.equal(parseStoredCampaignId(CAMPAIGN_ID), CAMPAIGN_ID);
  assert.equal(parseStoredCampaignId("campaign-1"), null);
  assert.equal(parseStoredCampaignId(null), null);
});

test("polling helpers stop on terminal states and hidden pages", () => {
  assert.equal(isTerminalJobStatus("running"), false);
  assert.equal(isTerminalJobStatus("succeeded"), true);
  assert.equal(isTerminalJobStatus("failed"), true);
  assert.equal(isTerminalJobStatus("cancelled"), true);

  assert.equal(shouldSchedulePoll(true, null), true);
  assert.equal(shouldSchedulePoll(true, "running"), true);
  assert.equal(shouldSchedulePoll(false, "running"), false);
  assert.equal(shouldSchedulePoll(true, "succeeded"), false);

  assert.deepEqual([...POLL_BACKOFF_MS], [1000, 2000, 5000]);
  assert.equal(pollDelayMs(0), 1000);
  assert.equal(pollDelayMs(1), 2000);
  assert.equal(pollDelayMs(2), 5000);
  assert.equal(pollDelayMs(9), 5000);
  assert.equal(pollDelayMs(Number.NaN), 1000);
  assert.equal(nextPollDelayMs(true, "running", 0), 1000);
  assert.equal(nextPollDelayMs(true, "running", 1), 2000);
  assert.equal(nextPollDelayMs(true, "running", 5), 5000);
  assert.equal(nextPollDelayMs(true, "succeeded", 0), null);
  assert.equal(nextPollDelayMs(false, "running", 2), null);
  assert.equal(nextPollDelayMs(false, null, 0), null);
});

test("campaign field comparison detects unchanged drafts", () => {
  const base = {
    title: "Flooded City",
    premise: "A river city floods.",
    tone: "mystery",
    playerName: "Mira",
    playerDescription: "A ferry pilot.",
  };
  assert.equal(campaignFieldsEqual(base, { ...base }), true);
  assert.equal(campaignFieldsEqual(base, { ...base, premise: "Changed." }), false);
  assert.equal(campaignFieldsEqual(base, { ...base, playerDescription: "" }), false);
});

test("display formatting keeps metrics and summaries compact", () => {
  assert.equal(formatDuration(0), "0 ms");
  assert.equal(formatDuration(850), "850 ms");
  assert.equal(formatDuration(1500), "1.5 s");
  assert.equal(formatDuration(Number.NaN), "0 ms");

  assert.equal(formatTokenUsage({ promptTokens: 10, outputTokens: 20 }), "prompt 10, output 20");
  assert.equal(formatTokenUsage({ promptTokens: null, outputTokens: 20 }), "output 20");
  assert.equal(formatTokenUsage({ promptTokens: null, outputTokens: null }), "Not reported");
  assert.equal(
    formatTokenUsage({
      promptTokens: 10,
      outputTokens: 20,
      reasoningTokens: null,
      reasoningTokenSource: "unavailable",
    }),
    "prompt 10, output 20, reasoning unavail.",
  );
  assert.equal(
    formatTokenUsage({
      promptTokens: 10,
      outputTokens: 20,
      reasoningTokens: 5,
      reasoningTokenSource: "facade_usage",
    }),
    "prompt 10, output 20, reasoning 5",
  );

  assert.equal(formatYesNo(true), "Yes");
  assert.equal(formatYesNo(false), "No");
  assert.equal(formatYesNo(null), "Unavailable");
  assert.equal(formatRepair(false, false), "Not attempted");
  assert.equal(formatRepair(true, true), "Attempted and succeeded");
  assert.equal(formatRepair(true, false), "Attempted and failed");

  assert.equal(formatUpdatedAt("not a date"), "Unknown");
  assert.ok(formatUpdatedAt("2026-12-14T10:30:00.000Z", "en").length > 0);

  assert.equal(clipText("  a   b  "), "a b");
  assert.ok(clipText("x".repeat(500)).length <= 300);
  assert.equal(clientError("x".repeat(500)).message.length, 300);
});

test("probe change summary counts records, scene, and proposed check", () => {
  const check = {
    count: 1,
    sides: 6,
    successAt: 4,
    costAt: 3,
    stake: "The gate stays shut.",
    onCost: "You lose time.",
    onMiss: "The lock closes.",
  };
  const summary = summarizeProbeResult(probeResult({ check }));
  assert.equal(formatChangeCounts(summary), "NPCs: 1, Quests: 1, Facts: 1, Pressures: 0");
  assert.equal(summary.sceneLocation, "River dock");
  assert.match(summary.checkText ?? "", /^1d6, success at 4, cost at 3\. Stake: /);
  assert.equal(formatCheckSummary(undefined), null);
});
