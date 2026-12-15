import test from "node:test";
import assert from "node:assert/strict";
import {
  activeRouteStorageKey,
  CAMPAIGN_FIELD_LIMITS,
  CAMPAIGN_TEXT_FIELDS,
  campaignDraftStorageKey,
  campaignFieldsEqual,
  campaignRowAction,
  campaignStateLabel,
  campaignToDraft,
  changedCampaignFields,
  clipText,
  clientError,
  decideJobGone,
  decideOpeningEntry,
  decideOpeningStartError,
  decideOpeningStartPayload,
  elapsedMsForJob,
  emptyCampaignFields,
  formatElapsedTime,
  formatIssue,
  formatUpdatedAt,
  generateRequestId,
  isActiveJobStatus,
  isEmptyOpeningState,
  isTerminalJobStatus,
  isValidRequestId,
  mapApiError,
  newCampaignDraftStorageKey,
  nextPollDelayMs,
  openingStorageKey,
  parseOpeningStartPayload,
  parseStoredCampaignDraft,
  parseStoredJobId,
  parseStoredOpeningState,
  parseStoredRoute,
  POLL_BACKOFF_MS,
  pollDelayMs,
  serializeCampaignDraft,
  serializeOpeningState,
  serializeStoredRoute,
  shouldSchedulePoll,
} from "../src/client/pure.ts";

const CAMPAIGN_ID = "tavola:campaign:00000000-0000-4000-8000-000000000001";
const OTHER_CAMPAIGN_ID = "tavola:campaign:00000000-0000-4000-8000-000000000002";
const TURN_ID = "tavola:turn:00000000-0000-4000-8000-000000000003";
const REQUEST_ID = "11111111-2222-4333-8444-555555555555";

function fullFields(overrides = {}) {
  return {
    title: "Flooded City",
    premise: "A river city floods.",
    tone: "mystery",
    writingDirections: "Keep the pace steady.",
    playerName: "Mira",
    playerDescription: "A ferry pilot.",
    contentSetting: "Hopeful mystery.",
    contentLimits: "No graphic injury.",
    ...overrides,
  };
}

test("API errors map auth, network, conflict, opening, validation, and bounded messages", () => {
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
  assert.match(running.message, /opening/);

  const interrupted = mapApiError(409, { error: "interrupted" });
  assert.equal(interrupted.kind, "interrupted");
  assert.match(interrupted.message, /interrupted/);

  const mismatch = mapApiError(409, { error: "request_mismatch" });
  assert.equal(mismatch.kind, "request_mismatch");

  const notDraft = mapApiError(409, { error: "not_draft" });
  assert.equal(notDraft.kind, "not_draft");

  const notReady = mapApiError(409, { error: "not_ready" });
  assert.equal(notReady.kind, "not_ready");

  const unsupported = mapApiError(409, { error: "unsupported" });
  assert.equal(unsupported.kind, "unsupported");
  assert.match(unsupported.message, /newer schema version/);

  const unavailable = mapApiError(409, { error: "connection_unavailable" });
  assert.equal(unavailable.kind, "connection_unavailable");
  assert.match(unavailable.message, /not available/);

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
    formatIssue({ path: "writingDirections", code: "writingDirections.too_long" }),
    "Writing directions is too long.",
  );
  assert.equal(
    formatIssue({ path: "contentSetting", code: "contentSetting.too_long" }),
    "Content setting is too long.",
  );
  assert.equal(
    formatIssue({ path: "contentLimits", code: "contentLimits.type" }),
    "Content limits must have the right type.",
  );
  assert.match(
    formatIssue({ path: "narratorConnectionId", code: "narratorConnectionId.reserved" }),
    /^Narrator connection /,
  );
  assert.equal(
    formatIssue({ path: "changes", code: "changes.empty" }),
    "Change at least one field before saving.",
  );
  assert.equal(formatIssue({ path: "extra", code: "unknown_key" }), "Unknown field: extra.");
  assert.equal(formatIssue({ path: "", code: "invalid_input" }), "Request is not valid.");
});

test("campaign state labels and row actions are honest", () => {
  assert.equal(campaignStateLabel("draft"), "Draft");
  assert.equal(campaignStateLabel("active"), "Active");
  assert.equal(campaignStateLabel("running"), "Opening in progress");
  assert.equal(campaignStateLabel("invalid"), "Stored data is not valid");
  assert.equal(campaignStateLabel("unsupported"), "Newer version, read only");
  assert.equal(campaignStateLabel("other"), "Unknown");

  assert.deepEqual(campaignRowAction("draft"), { label: "Resume setup", screen: "setup" });
  assert.deepEqual(campaignRowAction("active"), { label: "Continue", screen: "play" });
  assert.deepEqual(campaignRowAction("running"), { label: "Continue", screen: "play" });
  assert.equal(campaignRowAction("invalid"), null);
  assert.equal(campaignRowAction("unsupported"), null);
});

test("storage keys are scoped and validated", () => {
  assert.notEqual(campaignDraftStorageKey(CAMPAIGN_ID), campaignDraftStorageKey(OTHER_CAMPAIGN_ID));
  assert.notEqual(campaignDraftStorageKey(CAMPAIGN_ID), openingStorageKey(CAMPAIGN_ID));
  assert.notEqual(newCampaignDraftStorageKey(), campaignDraftStorageKey(CAMPAIGN_ID));
  assert.equal(activeRouteStorageKey(), activeRouteStorageKey());

  assert.equal(parseStoredJobId("job-1.abc_X"), "job-1.abc_X");
  assert.equal(parseStoredJobId("bad job id!"), null);
  assert.equal(parseStoredJobId(""), null);
  assert.equal(parseStoredJobId(null), null);

  assert.equal(isValidRequestId(REQUEST_ID), true);
  assert.equal(isValidRequestId("bad request id"), false);
  assert.equal(isValidRequestId(null), false);

  const generated = generateRequestId({ randomUUID: () => REQUEST_ID });
  assert.equal(generated, REQUEST_ID);
  assert.equal(isValidRequestId(generateRequestId()), true);
  assert.throws(() => generateRequestId({ randomUUID: () => "bad request id" }));

  const routes = [
    { screen: "campaigns" },
    { screen: "setup", campaignId: null },
    { screen: "setup", campaignId: CAMPAIGN_ID },
    { screen: "play", campaignId: CAMPAIGN_ID },
  ];
  for (const route of routes) {
    assert.deepEqual(parseStoredRoute(serializeStoredRoute(route)), route);
  }
  assert.equal(parseStoredRoute(null), null);
  assert.equal(parseStoredRoute("{"), null);
  assert.equal(parseStoredRoute(JSON.stringify({ screen: "play", campaignId: "bad" })), null);
  assert.equal(parseStoredRoute(JSON.stringify({ screen: "setup", campaignId: "bad" })), null);

  const opening = { requestId: REQUEST_ID, jobId: "job-1" };
  assert.deepEqual(parseStoredOpeningState(serializeOpeningState(opening)), opening);
  assert.deepEqual(parseStoredOpeningState(null), { requestId: null, jobId: null });
  assert.deepEqual(parseStoredOpeningState("{"), { requestId: null, jobId: null });
  assert.deepEqual(parseStoredOpeningState(JSON.stringify({ requestId: "bad id", jobId: "bad job" })), {
    requestId: null,
    jobId: null,
  });
  assert.equal(isEmptyOpeningState({ requestId: null, jobId: null }), true);
  assert.equal(isEmptyOpeningState(opening), false);
});

test("campaign draft storage keeps all text fields within core limits", () => {
  const fields = emptyCampaignFields();
  assert.deepEqual(campaignToDraft({ ...fields, narratorConnectionId: null }), {
    fields,
    narratorConnectionId: null,
  });

  const draft = {
    fields: fullFields({
      premise: "p".repeat(CAMPAIGN_FIELD_LIMITS.premise + 50),
      contentLimits: "l".repeat(CAMPAIGN_FIELD_LIMITS.contentLimits + 10),
    }),
    narratorConnectionId: "conn-1",
  };
  const parsed = parseStoredCampaignDraft(serializeCampaignDraft(draft));
  assert.ok(parsed);
  assert.equal(parsed.fields.premise.length, CAMPAIGN_FIELD_LIMITS.premise);
  assert.equal(parsed.fields.contentLimits.length, CAMPAIGN_FIELD_LIMITS.contentLimits);
  assert.equal(parsed.fields.writingDirections, draft.fields.writingDirections);
  assert.equal(parsed.fields.contentSetting, draft.fields.contentSetting);
  assert.equal(parsed.narratorConnectionId, "conn-1");

  const minimal = parseStoredCampaignDraft(JSON.stringify({ fields: { title: "Only title" } }));
  assert.ok(minimal);
  assert.equal(minimal.fields.title, "Only title");
  assert.equal(minimal.fields.premise, "");
  assert.equal(minimal.narratorConnectionId, null);

  assert.equal(parseStoredCampaignDraft(null), null);
  assert.equal(parseStoredCampaignDraft("{"), null);
  assert.equal(parseStoredCampaignDraft(JSON.stringify({ fields: { title: 3 } })), null);
  assert.equal(parseStoredCampaignDraft(JSON.stringify({ narratorConnectionId: null })), null);

  const longConnection = parseStoredCampaignDraft(
    JSON.stringify({ fields: {}, narratorConnectionId: "c".repeat(300) }),
  );
  assert.equal(longConnection?.narratorConnectionId, null);

  const source = campaignToDraft({ ...fullFields(), narratorConnectionId: "conn-2" });
  assert.deepEqual(source.fields, fullFields());
  assert.equal(source.narratorConnectionId, "conn-2");
});

test("campaign field comparison and change detection cover all text fields", () => {
  const base = fullFields();
  assert.equal(campaignFieldsEqual(base, { ...base }), true);
  assert.equal(campaignFieldsEqual(base, { ...base, premise: "Changed." }), false);
  assert.equal(campaignFieldsEqual(base, { ...base, writingDirections: "" }), false);
  assert.equal(campaignFieldsEqual(base, { ...base, contentLimits: "" }), false);

  const next = fullFields({
    tone: "urgent",
    writingDirections: "",
    contentSetting: "Darker.",
  });
  const changes = changedCampaignFields(base, next);
  assert.deepEqual(changes, { tone: "urgent", writingDirections: "", contentSetting: "Darker." });
  assert.deepEqual(Object.keys(changedCampaignFields(base, base)), []);
  assert.equal(CAMPAIGN_TEXT_FIELDS.length, 8);
});

test("opening start payloads parse and map to replay decisions", () => {
  assert.deepEqual(parseOpeningStartPayload({ jobId: "job-1", turnId: TURN_ID, requestId: REQUEST_ID }), {
    kind: "job",
    jobId: "job-1",
    requestId: REQUEST_ID,
    turnId: TURN_ID,
  });
  assert.deepEqual(parseOpeningStartPayload({ status: "committed", turnId: TURN_ID }), {
    kind: "committed",
    turnId: TURN_ID,
  });
  assert.deepEqual(
    parseOpeningStartPayload({
      status: "failed",
      jobId: "job-1",
      requestId: REQUEST_ID,
      error: { code: "provider_error", message: "The model failed." },
    }),
    {
      kind: "failed",
      jobId: "job-1",
      requestId: REQUEST_ID,
      message: "The model failed.",
    },
  );
  assert.deepEqual(parseOpeningStartPayload({ status: "cancelled", jobId: "job-1", requestId: REQUEST_ID }), {
    kind: "cancelled",
    jobId: "job-1",
    requestId: REQUEST_ID,
    message: "The opening was cancelled.",
  });
  assert.equal(parseOpeningStartPayload(null), null);
  assert.equal(parseOpeningStartPayload({ status: "committed", turnId: "bad" }), null);
  assert.equal(parseOpeningStartPayload({ jobId: "bad job" }), null);

  assert.deepEqual(
    decideOpeningStartPayload({ kind: "job", jobId: "job-1", requestId: REQUEST_ID, turnId: null }),
    { action: "poll", jobId: "job-1", requestId: REQUEST_ID },
  );
  assert.deepEqual(decideOpeningStartPayload({ kind: "committed", turnId: TURN_ID }), {
    action: "committed",
    turnId: TURN_ID,
  });
  assert.deepEqual(
    decideOpeningStartPayload({ kind: "failed", jobId: "job-1", requestId: REQUEST_ID, message: "Boom" }),
    { action: "terminal", status: "failed", message: "Boom" },
  );
  assert.deepEqual(
    decideOpeningStartPayload({
      kind: "cancelled",
      jobId: "job-1",
      requestId: REQUEST_ID,
      message: "Stopped",
    }),
    { action: "terminal", status: "cancelled", message: "Stopped" },
  );

  const interrupted = decideOpeningStartError(mapApiError(409, { error: "interrupted" }));
  assert.equal(interrupted.action, "interrupted");

  const rejoin = decideOpeningStartError(mapApiError(409, { error: "job_running", jobId: "job-9" }));
  assert.deepEqual(rejoin, { action: "rejoin", jobId: "job-9" });

  const notDraft = decideOpeningStartError(mapApiError(409, { error: "not_draft" }));
  assert.equal(notDraft.action, "not_draft");

  const mismatch = decideOpeningStartError(mapApiError(409, { error: "request_mismatch" }));
  assert.equal(mismatch.action, "error");
  assert.equal(mismatch.clearRequestId, true);

  const missing = decideOpeningStartError(mapApiError(400, { error: "connection_missing" }));
  assert.equal(missing.action, "error");
  assert.equal(missing.clearRequestId, false);

  const network = decideOpeningStartError(mapApiError(0, null, true));
  assert.equal(network.action, "error");
  assert.equal(network.clearRequestId, false);

  const conflict = decideOpeningStartError(mapApiError(409, { error: "conflict", currentRevision: 2 }));
  assert.equal(conflict.action, "error");
  assert.equal(conflict.clearRequestId, false);
});

test("rejoin and replay entry decisions follow stored identity and progress", () => {
  const base = {
    state: "draft",
    headTurnId: null,
    hasHeadTurn: false,
    turnLost: false,
    inflightJobId: null,
    stored: { requestId: null, jobId: null },
  };
  assert.deepEqual(decideOpeningEntry(base), { action: "draft" });
  assert.deepEqual(decideOpeningEntry({ ...base, turnLost: true }), { action: "turn_lost" });
  assert.deepEqual(decideOpeningEntry({ ...base, state: "active" }), { action: "turn_lost" });
  assert.deepEqual(decideOpeningEntry({ ...base, state: "active", headTurnId: TURN_ID, hasHeadTurn: true }), {
    action: "show_turn",
    clearOpening: true,
  });
  assert.deepEqual(decideOpeningEntry({ ...base, state: "invalid" }), {
    action: "read_only",
    state: "invalid",
  });
  assert.deepEqual(decideOpeningEntry({ ...base, state: "unsupported" }), {
    action: "read_only",
    state: "unsupported",
  });
  assert.deepEqual(
    decideOpeningEntry({
      ...base,
      state: "running",
      inflightJobId: "job-inflight",
      stored: { requestId: REQUEST_ID, jobId: null },
    }),
    { action: "poll", jobId: "job-inflight", requestId: REQUEST_ID },
  );
  assert.deepEqual(
    decideOpeningEntry({
      ...base,
      state: "running",
      inflightJobId: "job-inflight",
      stored: { requestId: REQUEST_ID, jobId: "job-stored" },
    }),
    { action: "poll", jobId: "job-stored", requestId: REQUEST_ID },
  );
  assert.deepEqual(
    decideOpeningEntry({
      ...base,
      stored: { requestId: REQUEST_ID, jobId: null },
    }),
    { action: "replay", requestId: REQUEST_ID },
  );
  assert.deepEqual(
    decideOpeningEntry({
      ...base,
      state: "active",
      headTurnId: TURN_ID,
      hasHeadTurn: true,
      stored: { requestId: REQUEST_ID, jobId: "job-stored" },
    }),
    { action: "show_turn", clearOpening: true },
  );

  assert.deepEqual(
    decideOpeningEntry({
      ...base,
      stored: { requestId: REQUEST_ID, jobId: "job-1" },
    }),
    { action: "poll", jobId: "job-1", requestId: REQUEST_ID },
  );

  assert.deepEqual(decideJobGone({ headTurnId: TURN_ID, hasHeadTurn: true, inflightJobId: null }), {
    action: "show_turn",
    clearOpening: true,
  });
  assert.deepEqual(decideJobGone({ headTurnId: null, hasHeadTurn: false, inflightJobId: "job-inflight" }), {
    action: "rejoin",
    jobId: "job-inflight",
  });
  assert.deepEqual(
    decideJobGone({ headTurnId: TURN_ID, hasHeadTurn: false, inflightJobId: "job-inflight" }),
    { action: "rejoin", jobId: "job-inflight" },
  );
  assert.deepEqual(decideJobGone({ headTurnId: null, hasHeadTurn: false, inflightJobId: null }), {
    action: "lost",
  });
});

test("polling helpers cover active, committing, terminal, and hidden states", () => {
  assert.equal(isActiveJobStatus("running"), true);
  assert.equal(isActiveJobStatus("committing"), true);
  assert.equal(isActiveJobStatus("committed"), false);
  assert.equal(isActiveJobStatus(null), false);

  assert.equal(isTerminalJobStatus("committed"), true);
  assert.equal(isTerminalJobStatus("failed"), true);
  assert.equal(isTerminalJobStatus("cancelled"), true);
  assert.equal(isTerminalJobStatus("running"), false);
  assert.equal(isTerminalJobStatus("committing"), false);

  assert.equal(shouldSchedulePoll(true, null), true);
  assert.equal(shouldSchedulePoll(true, "running"), true);
  assert.equal(shouldSchedulePoll(true, "committing"), true);
  assert.equal(shouldSchedulePoll(false, "running"), false);
  assert.equal(shouldSchedulePoll(true, "committed"), false);
  assert.equal(shouldSchedulePoll(true, "failed"), false);

  assert.deepEqual([...POLL_BACKOFF_MS], [1000, 2000, 5000]);
  assert.equal(pollDelayMs(0), 1000);
  assert.equal(pollDelayMs(1), 2000);
  assert.equal(pollDelayMs(2), 5000);
  assert.equal(pollDelayMs(9), 5000);
  assert.equal(pollDelayMs(Number.NaN), 1000);
  assert.equal(nextPollDelayMs(true, "running", 0), 1000);
  assert.equal(nextPollDelayMs(true, "committing", 1), 2000);
  assert.equal(nextPollDelayMs(true, "running", 5), 5000);
  assert.equal(nextPollDelayMs(true, "committed", 0), null);
  assert.equal(nextPollDelayMs(false, "running", 2), null);
  assert.equal(nextPollDelayMs(false, null, 0), null);
});

test("elapsed time formats and advances from the job view", () => {
  assert.equal(formatElapsedTime(0), "0:00");
  assert.equal(formatElapsedTime(999), "0:00");
  assert.equal(formatElapsedTime(1000), "0:01");
  assert.equal(formatElapsedTime(65_000), "1:05");
  assert.equal(formatElapsedTime(3_600_000), "1:00:00");
  assert.equal(formatElapsedTime(3_665_000), "1:01:05");
  assert.equal(formatElapsedTime(Number.NaN), "0:00");
  assert.equal(formatElapsedTime(-500), "0:00");

  const running = { status: "running", startedAt: "2026-12-15T00:00:00.000Z", elapsedMs: 1200 };
  assert.equal(elapsedMsForJob(running, 10_000, 8_000), 3200);
  assert.equal(elapsedMsForJob(running, Date.parse(running.startedAt) + 12_000, null), 12_000);
  assert.equal(
    elapsedMsForJob({ status: "committing", startedAt: running.startedAt, elapsedMs: 500 }, 10_000, 8_000),
    2500,
  );
  assert.equal(
    elapsedMsForJob({ status: "committed", startedAt: running.startedAt, elapsedMs: 5000 }, 999_999, 1),
    5000,
  );
  assert.equal(formatElapsedTime(elapsedMsForJob(running, 10_000, 8_000)), "0:03");
});

test("display formatting keeps text bounded", () => {
  assert.equal(formatUpdatedAt("not a date"), "Unknown");
  assert.ok(formatUpdatedAt("2026-12-14T10:30:00.000Z", "en").length > 0);
  assert.equal(clipText("  a   b  "), "a b");
  assert.ok(clipText("x".repeat(500)).length <= 300);
  assert.equal(clientError("x".repeat(500)).message.length, 300);
});
