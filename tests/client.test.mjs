import test from "node:test";
import assert from "node:assert/strict";
import {
  actActionVerb,
  actStorageKey,
  actSubmissionAvailable,
  activeRouteStorageKey,
  applyChoiceToComposer,
  buildCorrectionEdit,
  CAMPAIGN_FIELD_LIMITS,
  CAMPAIGN_TEXT_FIELDS,
  campaignDraftStorageKey,
  campaignFieldsEqual,
  campaignRowAction,
  campaignStateLabel,
  campaignToDraft,
  changedCampaignFields,
  checkBandLabel,
  checkProbabilityRows,
  choiceKindLabel,
  clipText,
  clientError,
  composerStorageKey,
  correctionDraftKey,
  correctionDraftsStorageKey,
  correctionFactKindOptions,
  correctionFields,
  correctionStatusOptions,
  decideActEntry,
  decideActJobGone,
  decideActStartError,
  decideActStartPayload,
  decideJobGone,
  decideOpeningEntry,
  decideOpeningStartError,
  decideOpeningStartPayload,
  elapsedMsForJob,
  emptyCampaignFields,
  emptyComposerDraft,
  formatApproxPercent,
  formatCheckFraction,
  formatElapsedTime,
  formatIssue,
  formatPressureClock,
  formatUpdatedAt,
  causeLabel,
  CAUSE_LOG_DISPLAY_LIMIT,
  pendingMoveNotice,
  pressureDisplayName,
  recentCauseEntries,
  turnMoveLine,
  turnTriggeredConsequences,
  generateRequestId,
  getCorrectionDraft,
  isActiveJobStatus,
  isOrdinaryActAction,
  isEmptyActState,
  isEmptyOpeningState,
  isResolvingAction,
  isTerminalJobStatus,
  isValidRequestId,
  mapApiError,
  newCampaignDraftStorageKey,
  nextCorrectionRequestId,
  nextPollDelayMs,
  openingStorageKey,
  parseActStartPayload,
  parseCorrectionDrafts,
  parseOpeningStartPayload,
  parseStoredActState,
  parseStoredCampaignDraft,
  parseStoredComposer,
  parseStoredJobId,
  parseStoredOpeningState,
  parseStoredRoute,
  plansForHead,
  POLL_BACKOFF_MS,
  pollDelayMs,
  resolutionActionAvailable,
  serializeActState,
  serializeCampaignDraft,
  serializeComposerDraft,
  serializeCorrectionDrafts,
  serializeOpeningState,
  serializeStoredRoute,
  shouldSchedulePoll,
  turnJobKindForAction,
  turnResolutionDisplay,
} from "../src/client/pure.ts";
import {
  applyCorrectionFieldChange,
  correctionSaveBlockReason,
  isForeignJob,
  keepsPendingCorrectionRequest,
  staleDraftRows,
  withoutPlanFields,
} from "../src/client/pure.ts";
import { PRESSURE_STATUS_TRANSITIONS, QUEST_STATUS_TRANSITIONS } from "../src/core/transitions.ts";
import { startAct, startBackOff, startRoll } from "../src/client/api.ts";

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
  assert.match(running.message, /turn/);

  const headConflict = mapApiError(409, { error: "head_conflict" });
  assert.equal(headConflict.kind, "head_conflict");
  assert.match(headConflict.message, /story moved/i);

  const overBudget = mapApiError(409, { error: "over_budget" });
  assert.equal(overBudget.kind, "over_budget");

  const noOpening = mapApiError(409, { error: "no_opening" });
  assert.equal(noOpening.kind, "no_opening");

  const unsupportedAction = mapApiError(400, { error: "unsupported_action" });
  assert.equal(unsupportedAction.kind, "unsupported_action");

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
  assert.equal(campaignStateLabel("running"), "Turn in progress");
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
  assert.notEqual(openingStorageKey(CAMPAIGN_ID), actStorageKey(CAMPAIGN_ID));
  assert.notEqual(actStorageKey(CAMPAIGN_ID), composerStorageKey(CAMPAIGN_ID));
  assert.notEqual(correctionDraftsStorageKey(CAMPAIGN_ID), correctionDraftsStorageKey(OTHER_CAMPAIGN_ID));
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
      code: "provider_error",
    },
  );
  assert.deepEqual(parseOpeningStartPayload({ status: "cancelled", jobId: "job-1", requestId: REQUEST_ID }), {
    kind: "cancelled",
    jobId: "job-1",
    requestId: REQUEST_ID,
    message: "The opening was cancelled.",
    code: null,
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
    decideOpeningStartPayload({
      kind: "failed",
      jobId: "job-1",
      requestId: REQUEST_ID,
      message: "Boom",
      code: null,
    }),
    { action: "terminal", status: "failed", message: "Boom", code: null },
  );
  assert.deepEqual(
    decideOpeningStartPayload({
      kind: "cancelled",
      jobId: "job-1",
      requestId: REQUEST_ID,
      message: "Stopped",
      code: null,
    }),
    { action: "terminal", status: "cancelled", message: "Stopped", code: null },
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

test("choices fill the composer and never send; Try fills as Try", () => {
  assert.deepEqual(applyChoiceToComposer({ kind: "say", text: "Hello there." }), {
    kind: "say",
    text: "Hello there.",
  });
  assert.deepEqual(applyChoiceToComposer({ kind: "do", text: "Open the door." }), {
    kind: "do",
    text: "Open the door.",
  });
  assert.deepEqual(applyChoiceToComposer({ kind: "try", text: "Leap the gap." }), {
    kind: "try",
    text: "Leap the gap.",
  });
  assert.equal(choiceKindLabel("say"), "Say");
  assert.equal(choiceKindLabel("do"), "Do");
  assert.equal(choiceKindLabel("try"), "Try");
  assert.equal(actActionVerb("say"), "say");
  assert.equal(actActionVerb("do"), "do");
  assert.equal(actActionVerb("try"), "try");
  assert.equal(applyChoiceToComposer({ kind: "say", text: "x".repeat(3000) }).text.length, 2000);
});

test("composer drafts serialize, clamp, and parse invalid input", () => {
  const stored = parseStoredComposer(serializeComposerDraft({ kind: "do", text: "x".repeat(2500) }));
  assert.equal(stored?.kind, "do");
  assert.equal(stored?.text.length, 2000);
  assert.deepEqual(parseStoredComposer(serializeComposerDraft({ kind: "try", text: "Jump." })), {
    kind: "try",
    text: "Jump.",
  });
  assert.deepEqual(parseStoredComposer(serializeComposerDraft(emptyComposerDraft())), {
    kind: "say",
    text: "",
  });
  assert.equal(parseStoredComposer(null), null);
  assert.equal(parseStoredComposer("{"), null);
  assert.deepEqual(parseStoredComposer(JSON.stringify({ kind: "try", text: 3 })), {
    kind: "try",
    text: "",
  });
  assert.deepEqual(parseStoredComposer(JSON.stringify({ kind: "shout", text: "Hello" })), {
    kind: "say",
    text: "Hello",
  });
});

test("act storage serializes and rejects invalid input", () => {
  const state = {
    requestId: REQUEST_ID,
    jobId: "job-1",
    expectedHeadRequestId: REQUEST_ID,
    action: { kind: "do", text: "Pull the lever." },
  };
  assert.deepEqual(parseStoredActState(serializeActState(state)), state);
  const tryState = {
    ...state,
    action: { kind: "try", text: "Leap the gap." },
  };
  assert.deepEqual(parseStoredActState(serializeActState(tryState)), tryState);
  assert.equal(isEmptyActState(parseStoredActState(null)), true);
  assert.equal(isEmptyActState(state), false);
  assert.deepEqual(parseStoredActState("{"), {
    requestId: null,
    jobId: null,
    expectedHeadRequestId: null,
    action: null,
  });
  assert.deepEqual(
    parseStoredActState(
      JSON.stringify({
        requestId: "bad id",
        jobId: "bad job",
        expectedHeadRequestId: 3,
        action: { kind: "shout", text: "nope" },
      }),
    ),
    { requestId: null, jobId: null, expectedHeadRequestId: null, action: null },
  );
  const blankAction = parseStoredActState(
    JSON.stringify({
      requestId: REQUEST_ID,
      jobId: null,
      expectedHeadRequestId: REQUEST_ID,
      action: { kind: "say", text: "   " },
    }),
  );
  assert.equal(blankAction.action, null);
  assert.equal(blankAction.requestId, REQUEST_ID);
});

test("act start, rejoin, and replay decisions cover conflicts and retries", () => {
  const headRequestId = REQUEST_ID;
  const action = { kind: "say", text: "I ask about the bell." };

  assert.deepEqual(parseActStartPayload({ jobId: "job-1", turnId: TURN_ID, requestId: REQUEST_ID }), {
    kind: "job",
    jobId: "job-1",
    requestId: REQUEST_ID,
    turnId: TURN_ID,
  });
  assert.deepEqual(parseActStartPayload({ status: "committed", turnId: TURN_ID }), {
    kind: "committed",
    turnId: TURN_ID,
  });
  assert.deepEqual(
    parseActStartPayload({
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
      code: "provider_error",
    },
  );
  assert.equal(
    parseActStartPayload({ status: "cancelled", jobId: "job-1", requestId: REQUEST_ID })?.message,
    "The turn was cancelled.",
  );

  const jobDecision = decideActStartPayload({
    kind: "job",
    jobId: "job-1",
    requestId: REQUEST_ID,
    turnId: TURN_ID,
  });
  assert.deepEqual(jobDecision, { action: "poll", jobId: "job-1", requestId: REQUEST_ID });

  const failedDecision = decideActStartPayload({
    kind: "failed",
    jobId: "job-1",
    requestId: REQUEST_ID,
    message: "Boom",
    code: null,
  });
  assert.deepEqual(failedDecision, {
    action: "terminal",
    status: "failed",
    message: "Boom",
    code: null,
    clearStored: true,
    freshRequestId: true,
  });

  assert.deepEqual(decideActStartPayload({ kind: "committed", turnId: TURN_ID }), {
    action: "committed",
    turnId: TURN_ID,
  });

  const interrupted = decideActStartError(mapApiError(409, { error: "interrupted" }));
  assert.equal(interrupted.action, "interrupted");
  assert.equal(interrupted.clearStored, true);
  assert.equal(interrupted.freshRequestId, true);

  const headConflict = decideActStartError(mapApiError(409, { error: "head_conflict" }));
  assert.equal(headConflict.action, "head_conflict");
  assert.equal(headConflict.clearStored, true);
  assert.equal(headConflict.freshRequestId, true);

  const mismatch = decideActStartError(mapApiError(409, { error: "request_mismatch" }));
  assert.equal(mismatch.action, "error");
  assert.equal(mismatch.clearStored, true);
  assert.equal(mismatch.freshRequestId, true);

  const rejoin = decideActStartError(mapApiError(409, { error: "job_running", jobId: "job-9" }));
  assert.deepEqual(rejoin, { action: "rejoin", jobId: "job-9" });

  const runningWithoutJob = decideActStartError(mapApiError(409, { error: "job_running" }));
  assert.equal(runningWithoutJob.action, "error");
  assert.equal(runningWithoutJob.clearStored, false);
  assert.equal(runningWithoutJob.freshRequestId, false);

  const network = decideActStartError(mapApiError(0, null, true));
  assert.equal(network.action, "error");
  assert.equal(network.clearStored, false);

  const validation = decideActStartError(
    mapApiError(400, {
      error: "invalid_input",
      issues: [{ path: "action.text", code: "action.text.required" }],
    }),
  );
  assert.equal(validation.action, "error");
  assert.equal(validation.clearStored, true);
  assert.equal(validation.freshRequestId, true);

  const storedReplay = {
    requestId: REQUEST_ID,
    jobId: null,
    expectedHeadRequestId: headRequestId,
    action,
  };
  assert.deepEqual(decideActEntry({ state: "active", inflightJobId: null, stored: storedReplay }), {
    action: "replay",
    requestId: REQUEST_ID,
    expectedHeadRequestId: headRequestId,
    actAction: action,
  });
  assert.deepEqual(decideActEntry({ state: "active", inflightJobId: "job-live", stored: storedReplay }), {
    action: "poll",
    jobId: "job-live",
    requestId: REQUEST_ID,
  });
  assert.deepEqual(
    decideActEntry({
      state: "active",
      inflightJobId: null,
      stored: { ...storedReplay, jobId: "job-stored" },
    }),
    { action: "poll", jobId: "job-stored", requestId: REQUEST_ID },
  );
  assert.deepEqual(
    decideActEntry({
      state: "active",
      inflightJobId: null,
      stored: { requestId: null, jobId: null, expectedHeadRequestId: null, action: null },
    }),
    { action: "show_head" },
  );
  assert.deepEqual(
    decideActEntry({
      state: "unsupported",
      inflightJobId: null,
      stored: storedReplay,
    }),
    { action: "read_only", state: "unsupported" },
  );

  assert.deepEqual(decideActJobGone({ headRequestId, inflightJobId: "job-live", stored: storedReplay }), {
    action: "rejoin",
    jobId: "job-live",
  });
  assert.deepEqual(
    decideActJobGone({
      headRequestId: "new-head-request",
      inflightJobId: null,
      stored: storedReplay,
    }),
    {
      action: "replay",
      requestId: REQUEST_ID,
      expectedHeadRequestId: headRequestId,
      actAction: action,
    },
  );
  assert.deepEqual(decideActJobGone({ headRequestId, inflightJobId: null, stored: storedReplay }), {
    action: "lost",
  });
});

test("correction field descriptors and status options match core transitions", () => {
  assert.deepEqual(correctionStatusOptions("quest", "offered"), [
    "offered",
    ...QUEST_STATUS_TRANSITIONS.offered,
  ]);
  assert.deepEqual(correctionStatusOptions("quest", "active"), [
    "active",
    ...QUEST_STATUS_TRANSITIONS.active,
  ]);
  assert.deepEqual(correctionStatusOptions("quest", "resolved"), ["resolved"]);
  assert.deepEqual(correctionStatusOptions("quest", "failed"), ["failed"]);
  assert.deepEqual(correctionStatusOptions("pressure", "active"), [
    "active",
    ...PRESSURE_STATUS_TRANSITIONS.active,
  ]);
  assert.deepEqual(correctionStatusOptions("pressure", "dormant"), [
    "dormant",
    ...PRESSURE_STATUS_TRANSITIONS.dormant,
  ]);
  assert.deepEqual(correctionStatusOptions("pressure", "resolved"), ["resolved"]);
  assert.deepEqual(correctionStatusOptions("pressure", "triggered"), ["triggered"]);
  assert.deepEqual(correctionStatusOptions("fact", "active"), ["active", "closed"]);
  assert.deepEqual(correctionStatusOptions("fact", "closed"), ["closed"]);
  const factKinds = correctionFactKindOptions();
  assert.deepEqual(factKinds[0], { value: "", label: "None" });
  assert.ok(factKinds.some((entry) => entry.value === "promise"));

  const defaultPressureFields = correctionFields("pressure");
  assert.equal(
    defaultPressureFields.some((descriptor) => descriptor.plan === true),
    false,
  );
  const planPressureFields = correctionFields("pressure", { showPlans: true });
  assert.ok(planPressureFields.some((descriptor) => descriptor.field === "goal"));
  assert.ok(planPressureFields.some((descriptor) => descriptor.field === "consequence"));
});

test("correction drafts are isolated by head turn and record", () => {
  const draft = {
    headTurnId: "tavola:turn:old",
    headRequestId: REQUEST_ID,
    kind: "npc",
    id: "npc:1",
    values: { name: "Mira Vale", status: "Calm" },
  };
  const map = { [correctionDraftKey("tavola:turn:old", "npc", "npc:1")]: draft };
  assert.equal(getCorrectionDraft(map, "tavola:turn:old", "npc", "npc:1")?.values.name, "Mira Vale");
  assert.equal(getCorrectionDraft(map, "tavola:turn:new", "npc", "npc:1"), null);
  assert.equal(getCorrectionDraft(map, "tavola:turn:old", "npc", "npc:2"), null);
  assert.equal(getCorrectionDraft(map, "tavola:turn:old", "fact", "npc:1"), null);

  const parsed = parseCorrectionDrafts(serializeCorrectionDrafts(map));
  assert.equal(getCorrectionDraft(parsed, "tavola:turn:old", "npc", "npc:1")?.values.name, "Mira Vale");
  assert.equal(getCorrectionDraft(parsed, "tavola:turn:new", "npc", "npc:1"), null);
  assert.deepEqual(Object.keys(parseCorrectionDrafts("not json")), []);
  assert.deepEqual(
    Object.keys(
      parseCorrectionDrafts(
        JSON.stringify({
          bad: {
            headTurnId: "t",
            headRequestId: "r",
            kind: "npc",
            id: "npc:1",
            values: { name: 4 },
          },
        }),
      ),
    ),
    [],
  );
});

test("correction edit builder sends changed fields only and clears with null", () => {
  const baseNpc = {
    name: "Mira",
    role: "Ferry pilot",
    summary: "",
    appearance: "",
    speech: "",
    status: "Calm",
  };
  assert.equal(buildCorrectionEdit("npc", "npc:1", baseNpc, { ...baseNpc }), null);
  assert.equal(buildCorrectionEdit("npc", "npc:1", baseNpc, {}), null);
  assert.deepEqual(buildCorrectionEdit("npc", "npc:1", baseNpc, { ...baseNpc, role: "" }), {
    kind: "npc",
    id: "npc:1",
    changes: { role: null },
  });
  assert.deepEqual(
    buildCorrectionEdit("npc", "npc:1", baseNpc, {
      ...baseNpc,
      name: "Mira Vale",
      summary: "Knows the river.",
    }),
    { kind: "npc", id: "npc:1", changes: { name: "Mira Vale", summary: "Knows the river." } },
  );

  const baseNpcWithPlan = {
    ...baseNpc,
    want: "Find the ferry key.",
    nextAction: "Ask the lockkeeper.",
  };
  assert.equal(
    buildCorrectionEdit("npc", "npc:1", baseNpcWithPlan, {
      ...baseNpcWithPlan,
      want: "Leave the city.",
    }),
    null,
  );
  assert.deepEqual(
    buildCorrectionEdit(
      "npc",
      "npc:1",
      baseNpcWithPlan,
      { ...baseNpcWithPlan, want: "Leave the city." },
      { showPlans: true },
    ),
    { kind: "npc", id: "npc:1", changes: { want: "Leave the city." } },
  );

  const baseQuest = {
    title: "Find the bell",
    objective: "Climb the tower.",
    stakes: "",
    status: "active",
    giver: "",
    involved: "npc:1, npc:2",
    pressureId: "",
  };
  assert.deepEqual(
    buildCorrectionEdit("quest", "quest:1", baseQuest, {
      ...baseQuest,
      stakes: "The tide floods the district.",
      status: "resolved",
      involved: "npc:1, npc:3",
    }),
    {
      kind: "quest",
      id: "quest:1",
      changes: {
        stakes: "The tide floods the district.",
        status: "resolved",
        involved: ["npc:1", "npc:3"],
      },
    },
  );

  const baseFact = { text: "The bell rang at noon.", kind: "promise", status: "active" };
  assert.deepEqual(
    buildCorrectionEdit("fact", "fact:1", baseFact, {
      ...baseFact,
      kind: "",
      status: "closed",
    }),
    { kind: "fact", id: "fact:1", changes: { kind: null, status: "closed" } },
  );

  assert.deepEqual(
    buildCorrectionEdit(
      "scene",
      "",
      { location: "Dock", presentIds: "player, npc:1" },
      { location: "Tower", presentIds: "player, npc:1, npc:2" },
    ),
    {
      kind: "scene",
      changes: { location: "Tower", presentIds: ["player", "npc:1", "npc:2"] },
    },
  );
  assert.equal(
    buildCorrectionEdit(
      "scene",
      "",
      { location: "Dock", presentIds: "player, npc:1" },
      { location: "Dock", presentIds: "player,npc:1" },
    ),
    null,
  );
});

test("correction save reuses a request id only for an identical payload", () => {
  const key = JSON.stringify({ expectedHeadRequestId: REQUEST_ID, edits: [] });
  let counter = 0;
  const createId = () => {
    counter += 1;
    return `req-${counter}`;
  };
  const first = nextCorrectionRequestId(null, key, createId);
  assert.equal(first.reused, false);
  assert.equal(first.requestId, "req-1");
  const retry = nextCorrectionRequestId(first.pending, key, createId);
  assert.equal(retry.reused, true);
  assert.equal(retry.requestId, "req-1");
  assert.equal(counter, 1);
  const changed = nextCorrectionRequestId(first.pending, `${key}-changed`, createId);
  assert.equal(changed.reused, false);
  assert.equal(changed.requestId, "req-2");
  assert.equal(counter, 2);
});

test("plans projections are discarded when the head turn changes", () => {
  const plans = {
    headTurnId: "tavola:turn:one",
    headRequestId: REQUEST_ID,
    npcs: [{ id: "npc:1", want: "Hide the ledger." }],
    pressures: [{ id: "pressure:1", goal: "Flood", nextMove: "Rise", consequence: "Docks close" }],
  };
  assert.equal(plansForHead(plans, "tavola:turn:one"), plans);
  assert.equal(plansForHead(plans, "tavola:turn:two"), null);
  assert.equal(plansForHead(plans, null), null);
  assert.equal(plansForHead(null, "tavola:turn:one"), null);
});

const PRESSURE_TARGET = {
  headTurnId: "tavola:turn:00000000-0000-4000-8000-000000000010",
  headRequestId: "req-head",
  kind: "pressure",
  id: "pressure:1",
};
const PRESSURE_BASE = {
  name: "Tide",
  sign: "Water seeps",
  status: "active",
  goal: "HIDDEN_GOAL",
  nextMove: "HIDDEN_MOVE",
  consequence: "HIDDEN_CONSEQUENCE",
};

test("correction drafts store only the fields the user changed, never seeded plan values", () => {
  const first = applyCorrectionFieldChange(null, PRESSURE_TARGET, PRESSURE_BASE, "name", "Tide gate");
  assert.deepEqual(first.values, { name: "Tide gate" });
  assert.equal(first.headRequestId, "req-head");
  const second = applyCorrectionFieldChange(first, PRESSURE_TARGET, PRESSURE_BASE, "goal", "New goal");
  assert.deepEqual(second.values, { name: "Tide gate", goal: "New goal" });
  // Typing the base value back removes the field from the draft.
  const reverted = applyCorrectionFieldChange(second, PRESSURE_TARGET, PRESSURE_BASE, "name", "Tide");
  assert.deepEqual(reverted.values, { goal: "New goal" });
  // A draft with no changed field is removed entirely.
  assert.equal(
    applyCorrectionFieldChange(reverted, PRESSURE_TARGET, PRESSURE_BASE, "goal", "HIDDEN_GOAL"),
    null,
  );
  const stored = JSON.stringify(second);
  assert.equal(stored.includes("HIDDEN_MOVE"), false);
  assert.equal(stored.includes("HIDDEN_CONSEQUENCE"), false);
});

test("plan edits block save while plans are hidden and stale rows show plan values only when plans are visible", () => {
  const draft = {
    ...PRESSURE_TARGET,
    values: { name: "Tide gate", goal: "Edited goal" },
  };
  assert.equal(
    correctionSaveBlockReason("pressure", draft, false),
    "Show plans to review plan edits before saving.",
  );
  assert.equal(correctionSaveBlockReason("pressure", draft, true), null);
  assert.equal(correctionSaveBlockReason("pressure", { ...draft, values: { name: "x" } }, false), null);
  assert.equal(correctionSaveBlockReason("pressure", null, false), null);

  assert.deepEqual(
    staleDraftRows("pressure", draft, false).map((row) => row.field),
    ["name"],
  );
  assert.deepEqual(
    staleDraftRows("pressure", draft, true).map((row) => [row.field, row.value]),
    [
      ["name", "Tide gate"],
      ["goal", "Edited goal"],
    ],
  );
});

test("stale drafts drop plan fields when plans are hidden or the head changes", () => {
  const draft = { ...PRESSURE_TARGET, values: { name: "Tide gate", goal: "Edited goal" } };
  const stripped = withoutPlanFields(draft);
  assert.deepEqual(stripped.values, { name: "Tide gate" });
  assert.deepEqual(
    staleDraftRows("pressure", stripped, true).map((row) => row.field),
    ["name"],
  );
  // A plan-only stale draft stays with no rows, so the stale notice still shows.
  const planOnly = withoutPlanFields({ ...draft, values: { goal: "Edited goal" } });
  assert.deepEqual(planOnly.values, {});
  assert.deepEqual(staleDraftRows("pressure", planOnly, true), []);
});

test("a job from another request is foreign only when both request ids are known and differ", () => {
  assert.equal(isForeignJob("req-mine", "req-other"), true);
  assert.equal(isForeignJob("req-mine", "req-mine"), false);
  assert.equal(isForeignJob(null, "req-other"), false);
  assert.equal(isForeignJob("req-mine", null), false);
});

test("an unknown correction result keeps its request id, and turn_lost is a terminal start decision", () => {
  const unverified = mapApiError(503, {
    error: "publication_unverified",
    retry: "same_request_id",
    message: "server text",
  });
  assert.equal(unverified.kind, "unverified");
  assert.equal(keepsPendingCorrectionRequest(unverified), true);
  assert.equal(keepsPendingCorrectionRequest(mapApiError(0, {}, true)), true);
  assert.equal(keepsPendingCorrectionRequest(mapApiError(409, { error: "conflict" })), false);
  assert.equal(keepsPendingCorrectionRequest(mapApiError(409, { error: "interrupted" })), false);
  assert.equal(keepsPendingCorrectionRequest(mapApiError(500, {})), false);

  const lost = mapApiError(409, { error: "turn_lost" });
  assert.equal(lost.kind, "turn_lost");
  assert.deepEqual(decideOpeningStartError(lost), { action: "turn_lost", message: lost.message });
  assert.deepEqual(decideActStartError(lost), {
    action: "turn_lost",
    message: lost.message,
    clearStored: true,
    freshRequestId: true,
  });
});

import {
  decideTerminalFailure,
  isUnverifiedJobCode,
  jobFailureTitle,
  UNVERIFIED_JOB_CODE,
} from "../src/client/pure.ts";

test("an unverified job is confirmed with its stored request id, not reported as a definite failure", () => {
  const body = {
    status: "failed",
    jobId: "job-1",
    requestId: "req-open",
    error: { code: "publication_unverified", message: "server text" },
  };
  assert.equal(isUnverifiedJobCode(UNVERIFIED_JOB_CODE), true);
  const actPayload = parseActStartPayload(body);
  assert.equal(actPayload.kind, "failed");
  assert.equal(actPayload.code, UNVERIFIED_JOB_CODE);
  const actDecision = decideActStartPayload(actPayload);
  assert.equal(actDecision.action, "terminal");
  assert.equal(actDecision.clearStored, false);
  assert.equal(actDecision.freshRequestId, false);
  assert.deepEqual(decideTerminalFailure(actDecision.code), { action: "confirm" });

  const openingDecision = decideOpeningStartPayload(parseOpeningStartPayload(body));
  assert.equal(openingDecision.action, "terminal");
  assert.deepEqual(decideTerminalFailure(openingDecision.code), { action: "confirm" });
});

test("definite failures and capacity failures clear the request and are not confirmed", () => {
  for (const code of ["publication_failed", "state_over_budget", "semantic_invalid", null]) {
    assert.deepEqual(decideTerminalFailure(code), { action: "fail" }, String(code));
  }
  const capacity = decideActStartPayload({
    kind: "failed",
    jobId: "job-1",
    requestId: "req-open",
    message: "The campaign state is too large.",
    code: "state_over_budget",
  });
  assert.equal(capacity.action, "terminal");
  assert.equal(capacity.clearStored, true);
  assert.equal(capacity.freshRequestId, true);
});

test("job failure codes map to titles the player can act on", () => {
  assert.equal(jobFailureTitle("state_over_budget"), "The campaign state is full");
  assert.equal(jobFailureTitle("publication_unverified"), "The result is not confirmed yet");
  assert.equal(jobFailureTitle("publication_failed"), null);
  assert.equal(jobFailureTitle(null), null);
});

test("a check that replays as interrupted leads to a normal retry with a fresh request id", () => {
  const interrupted = mapApiError(409, { error: "interrupted" });
  assert.deepEqual(decideActStartError(interrupted), {
    action: "interrupted",
    message: interrupted.message,
    clearStored: true,
    freshRequestId: true,
  });
});

test("pressure clocks format as plain text", () => {
  assert.equal(formatPressureClock({ filled: 1, segments: 4 }), "Clock 1 of 4");
  assert.equal(formatPressureClock({ filled: 0, segments: 4 }), "Clock 0 of 4");
  assert.equal(formatPressureClock({ filled: 9, segments: 4 }), "Clock 4 of 4");
  assert.equal(formatPressureClock({ filled: Number.NaN, segments: 4 }), "Clock 0 of 4");
});

test("world move causes label and format with newest first and a bound", () => {
  assert.equal(causeLabel("check_miss"), "Miss on check");
  assert.equal(causeLabel("move_shown"), "Move shown");
  assert.equal(causeLabel("move_changed"), "Move changed");
  assert.equal(causeLabel("move_offscreen"), "Move happened offscreen");
  assert.equal(causeLabel("custom_cause"), "custom_cause");

  const pressures = [
    { id: "pressure:1", name: "The Rising Tide" },
    { id: "pressure:2", name: "The Dark Tower" },
  ];
  assert.equal(pressureDisplayName("pressure:1", pressures), "The Rising Tide");
  assert.equal(pressureDisplayName("pressure:9", pressures), "pressure:9");

  const causeLog = Array.from({ length: 12 }, (_, index) => ({
    storyPoint: index + 2,
    pressureId: index % 2 === 0 ? "pressure:1" : "pressure:2",
    ref: `move:${index + 2}:pressure:1`,
    cause: index % 2 === 0 ? "move_shown" : "move_offscreen",
    filled: 1,
    segments: 4,
  }));
  const recent = recentCauseEntries(causeLog, pressures);
  assert.equal(recent.length, CAUSE_LOG_DISPLAY_LIMIT);
  assert.equal(recent[0].storyPoint, 13, "newest cause comes first");
  assert.equal(recent[recent.length - 1].storyPoint, 4, "oldest kept cause is the tenth from the end");
  assert.equal(recent[0].pressureName, "The Dark Tower");
  assert.equal(recent[0].causeLabel, "Move happened offscreen");
  assert.equal(recent[0].text, "Story point 13: The Dark Tower - Move happened offscreen. Clock 1 of 4.");

  const one = recentCauseEntries(
    [
      {
        storyPoint: 5,
        pressureId: "pressure:1",
        ref: "check:5:abcdef012345:0",
        cause: "check_miss",
        filled: 2,
        segments: 4,
      },
    ],
    pressures,
  );
  assert.equal(one.length, 1);
  assert.equal(one[0].pressureName, "The Rising Tide");
  assert.equal(one[0].causeLabel, "Miss on check");
  assert.equal(one[0].clockText, "Clock 2 of 4");
  assert.equal(one[0].text, "Story point 5: The Rising Tide - Miss on check. Clock 2 of 4.");
  assert.deepEqual(recentCauseEntries(causeLog, pressures, 0), []);
});

test("pending world move lines name the pressure and delivery count without text", () => {
  const pressures = [{ id: "pressure:2", name: "The Dark Tower" }];
  assert.equal(
    pendingMoveNotice({ pressureId: "pressure:2", deliveries: 1 }, pressures),
    "A world move from The Dark Tower is in motion. Delivered 1 of 2.",
  );
  assert.equal(
    pendingMoveNotice({ pressureId: "pressure:2", deliveries: 0 }, pressures),
    "A world move from The Dark Tower is in motion. Delivered 0 of 2.",
  );
  assert.equal(pendingMoveNotice(null, pressures), null);
  assert.equal(pendingMoveNotice(undefined, pressures), null);
});

test("Play move lines show only shown and offscreen text and hide pending outcomes", () => {
  const pressures = [{ id: "pressure:1", name: "The Rising Tide" }];
  assert.equal(
    turnMoveLine(
      {
        pressureId: "pressure:1",
        delivery: 1,
        outcome: "shown",
        text: "The water reaches the market steps.",
      },
      pressures,
    ),
    "World move (The Rising Tide): The water reaches the market steps.",
  );
  assert.equal(
    turnMoveLine(
      {
        pressureId: "pressure:1",
        delivery: 2,
        outcome: "offscreen",
        text: "The water reaches the market steps.",
      },
      pressures,
    ),
    "Offscreen: The water reaches the market steps. (The Rising Tide)",
  );
  const changedLine = turnMoveLine(
    { pressureId: "pressure:1", delivery: 2, outcome: "changed", text: "HIDDEN_CHANGED_TEXT" },
    pressures,
  );
  assert.equal(changedLine, "World move changed (The Rising Tide)");
  assert.equal(changedLine.includes("HIDDEN_CHANGED_TEXT"), false);
  const supersededLine = turnMoveLine(
    { pressureId: "pressure:1", delivery: 2, outcome: "superseded", text: "HIDDEN_SUPERSEDED_TEXT" },
    pressures,
  );
  assert.equal(supersededLine, "World move superseded (The Rising Tide)");
  assert.equal(supersededLine.includes("HIDDEN_SUPERSEDED_TEXT"), false);
  for (const outcome of ["deferred", "missing"]) {
    const line = turnMoveLine(
      {
        pressureId: "pressure:1",
        delivery: 1,
        outcome,
        text: "HIDDEN_MOVE_TEXT",
      },
      pressures,
    );
    assert.equal(line, "A world move is pending (delivery 1 of 2)");
    assert.equal(line.includes("HIDDEN_MOVE_TEXT"), false);
  }
  assert.equal(
    turnMoveLine(
      { pressureId: "pressure:1", delivery: 2, outcome: "deferred", text: "HIDDEN_MOVE_TEXT" },
      pressures,
    ),
    "A world move is pending (delivery 2 of 2)",
  );
  assert.equal(turnMoveLine(null, pressures), null);
});

test("triggered consequences appear only for a pressure that triggered in the head Turn", () => {
  const snapshot = {
    storyPoint: 7,
    pressures: [
      {
        id: "pressure:1",
        name: "The Rising Tide",
        status: "triggered",
        consequence: "The lower streets close and the harbor is cut off.",
      },
      { id: "pressure:2", name: "The Dark Tower", status: "active" },
    ],
    causeLog: [
      {
        storyPoint: 4,
        pressureId: "pressure:2",
        cause: "move_offscreen",
        filled: 1,
        segments: 4,
      },
      {
        storyPoint: 7,
        pressureId: "pressure:1",
        cause: "move_shown",
        filled: 4,
        segments: 4,
      },
    ],
  };
  assert.deepEqual(turnTriggeredConsequences(snapshot), [
    {
      pressureId: "pressure:1",
      pressureName: "The Rising Tide",
      consequence: "The lower streets close and the harbor is cut off.",
      cause: "move_shown",
    },
  ]);
  assert.deepEqual(turnTriggeredConsequences({ ...snapshot, storyPoint: 8 }), []);
  assert.deepEqual(
    turnTriggeredConsequences({
      ...snapshot,
      pressures: snapshot.pressures.map((pressure) =>
        pressure.id === "pressure:1" ? { ...pressure, status: "active" } : pressure,
      ),
    }),
    [],
  );
  assert.deepEqual(
    turnTriggeredConsequences({
      ...snapshot,
      causeLog: snapshot.causeLog.map((entry) => (entry.storyPoint === 7 ? { ...entry, filled: 3 } : entry)),
    }),
    [],
  );
});

test("triggered consequences stay hidden on a correction head after a trigger Turn", () => {
  const snapshot = {
    storyPoint: 7,
    pressures: [
      {
        id: "pressure:1",
        name: "The Rising Tide",
        status: "triggered",
        consequence: "The lower streets close and the harbor is cut off.",
      },
    ],
    causeLog: [
      {
        storyPoint: 7,
        pressureId: "pressure:1",
        cause: "move_shown",
        filled: 4,
        segments: 4,
      },
    ],
  };
  assert.equal(turnTriggeredConsequences(snapshot, "act").length, 1);
  assert.deepEqual(turnTriggeredConsequences(snapshot, "correction"), []);
  assert.deepEqual(turnTriggeredConsequences(snapshot, "roll"), [
    {
      pressureId: "pressure:1",
      pressureName: "The Rising Tide",
      consequence: "The lower streets close and the harbor is cut off.",
      cause: "move_shown",
    },
  ]);
});

const CHECK_ID = "check:2:abcdef012345:0";
const HEAD_REQUEST_ID = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";

test("check errors map to pending and stale-check decisions", () => {
  const pending = mapApiError(409, { error: "check_pending" });
  assert.equal(pending.kind, "check_pending");
  assert.match(pending.message, /Roll or Back off/);
  const pendingDecision = decideActStartError(pending);
  assert.equal(pendingDecision.action, "error");
  assert.equal(pendingDecision.clearStored, true);
  assert.equal(pendingDecision.freshRequestId, true);

  const missing = mapApiError(409, { error: "check_not_pending" });
  assert.equal(missing.kind, "check_not_pending");
  assert.match(missing.message, /not pending/i);
  const missingDecision = decideActStartError(missing);
  assert.equal(missingDecision.action, "head_conflict");
  assert.equal(missingDecision.clearStored, true);
  assert.equal(missingDecision.freshRequestId, true);

  const unsupported = mapApiError(400, { error: "unsupported_action" });
  assert.doesNotMatch(unsupported.message, /not available yet/i);
});

test("pending check blocks ordinary actions and exposes only resolution availability", () => {
  const base = {
    pendingCheckPresent: true,
    locked: false,
    text: "Leap the gap.",
    hasHeadRequestId: true,
  };
  assert.equal(actSubmissionAvailable(base), false);
  assert.equal(actSubmissionAvailable({ ...base, pendingCheckPresent: false }), true);
  assert.equal(actSubmissionAvailable({ ...base, pendingCheckPresent: false, text: "   " }), false);
  assert.equal(actSubmissionAvailable({ ...base, pendingCheckPresent: false, locked: true }), false);
  assert.equal(
    actSubmissionAvailable({ ...base, pendingCheckPresent: false, hasHeadRequestId: false }),
    false,
  );

  const resolution = {
    pendingCheckId: CHECK_ID,
    checkId: CHECK_ID,
    hasHeadRequestId: true,
    busy: false,
  };
  assert.equal(resolutionActionAvailable(resolution), true);
  assert.equal(resolutionActionAvailable({ ...resolution, busy: true }), false);
  assert.equal(resolutionActionAvailable({ ...resolution, checkId: "check:2:000000000000:0" }), false);
  assert.equal(resolutionActionAvailable({ ...resolution, pendingCheckId: null }), false);
  assert.equal(resolutionActionAvailable({ ...resolution, hasHeadRequestId: false }), false);
});

test("Try actions and check resolutions keep their canonical API payloads", async () => {
  const calls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    calls.push({ url, init });
    if (String(url).endsWith("/roll")) {
      return {
        ok: true,
        status: 202,
        json: async () => ({ jobId: "job-roll", requestId: REQUEST_ID, turnId: TURN_ID }),
      };
    }
    if (String(url).endsWith("/turns")) {
      return {
        ok: true,
        status: 202,
        json: async () => ({ jobId: "job-act", requestId: REQUEST_ID, turnId: TURN_ID }),
      };
    }
    return {
      ok: true,
      status: 202,
      json: async () => ({ jobId: "job-back-off", requestId: REQUEST_ID, turnId: TURN_ID }),
    };
  };
  try {
    const actionPayload = await startAct(CAMPAIGN_ID, REQUEST_ID, HEAD_REQUEST_ID, {
      kind: "try",
      text: "Leap the gap.",
    });
    const rollPayload = await startRoll(CAMPAIGN_ID, REQUEST_ID, HEAD_REQUEST_ID, CHECK_ID);
    const backOffPayload = await startBackOff(CAMPAIGN_ID, REQUEST_ID, HEAD_REQUEST_ID, CHECK_ID);
    assert.equal(actionPayload.kind, "job");
    assert.equal(rollPayload.kind, "job");
    assert.equal(backOffPayload.kind, "job");
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.equal(calls.length, 3);
  assert.equal(calls[0].url, `/api/tavola/campaigns/${encodeURIComponent(CAMPAIGN_ID)}/turns`);
  assert.equal(calls[1].url, `/api/tavola/campaigns/${encodeURIComponent(CAMPAIGN_ID)}/roll`);
  assert.equal(calls[2].url, `/api/tavola/campaigns/${encodeURIComponent(CAMPAIGN_ID)}/back-off`);
  for (const call of calls) {
    assert.equal(call.init.method, "POST");
    assert.equal(call.init.credentials, "same-origin");
    assert.equal(call.init.headers["x-marinara-csrf"], "1");
  }
  assert.deepEqual(JSON.parse(calls[0].init.body), {
    requestId: REQUEST_ID,
    expectedHeadRequestId: HEAD_REQUEST_ID,
    action: { kind: "try", text: "Leap the gap." },
  });
  const resolutionBody = {
    requestId: REQUEST_ID,
    expectedHeadRequestId: HEAD_REQUEST_ID,
    checkId: CHECK_ID,
  };
  assert.deepEqual(JSON.parse(calls[1].init.body), resolutionBody);
  assert.deepEqual(JSON.parse(calls[2].init.body), resolutionBody);
});

test("check probability rows keep exact strings and mark rounded percentages as approximate", () => {
  const rows = checkProbabilityRows({
    denominator: "9007199254740993",
    success: "1234567890123457",
    cost: "3456789012345678",
    miss: "4315842352271858",
    successPercentApprox: 14,
    costPercentApprox: 38,
    missPercentApprox: 48,
  });
  assert.deepEqual(
    rows.map((row) => [row.key, row.label, row.fraction, row.approxPercent]),
    [
      ["success", "Success", "1234567890123457/9007199254740993", "approx. 14%"],
      ["cost", "Success with cost", "3456789012345678/9007199254740993", "approx. 38%"],
      ["miss", "Miss", "4315842352271858/9007199254740993", "approx. 48%"],
    ],
  );
  assert.equal(rows[0].numerator, "1234567890123457");
  assert.equal(rows[0].denominator, "9007199254740993");
  assert.equal(formatCheckFraction("181", "1296"), "181/1296");
  assert.equal(formatApproxPercent(0), "approx. 0%");
  assert.equal(formatApproxPercent(58), "approx. 58%");
  assert.equal(formatApproxPercent(100), "approx. 100%");
  assert.equal(formatApproxPercent(Number.NaN), "approx. 0%");
  assert.equal(checkBandLabel("success"), "Success");
  assert.equal(checkBandLabel("cost"), "Success with cost");
  assert.equal(checkBandLabel("miss"), "Miss");
});

test("resolution storage keeps Roll and Back off identity for reload replay", () => {
  const rollState = {
    requestId: REQUEST_ID,
    jobId: "job-roll",
    expectedHeadRequestId: HEAD_REQUEST_ID,
    action: { kind: "roll", checkId: CHECK_ID },
  };
  assert.deepEqual(parseStoredActState(serializeActState(rollState)), rollState);
  assert.equal(isResolvingAction(rollState.action), true);
  assert.equal(isOrdinaryActAction(rollState.action), false);
  assert.equal(turnJobKindForAction(rollState.action), "roll");

  const backOffState = {
    ...rollState,
    jobId: null,
    action: { kind: "back_off", checkId: CHECK_ID },
  };
  assert.deepEqual(parseStoredActState(serializeActState(backOffState)), backOffState);
  assert.equal(turnJobKindForAction(backOffState.action), "back_off");

  const badAction = parseStoredActState(
    JSON.stringify({
      ...rollState,
      action: { kind: "roll", checkId: "not-a-check" },
    }),
  );
  assert.equal(badAction.action, null);
  assert.equal(badAction.requestId, REQUEST_ID);

  assert.deepEqual(
    decideActEntry({
      state: "active",
      inflightJobId: null,
      stored: { ...rollState, jobId: null },
    }),
    {
      action: "replay",
      requestId: REQUEST_ID,
      expectedHeadRequestId: HEAD_REQUEST_ID,
      actAction: { kind: "roll", checkId: CHECK_ID },
    },
  );
  assert.deepEqual(
    decideActJobGone({
      headRequestId: "new-head-request",
      inflightJobId: null,
      stored: { ...backOffState, jobId: null },
    }),
    {
      action: "replay",
      requestId: REQUEST_ID,
      expectedHeadRequestId: HEAD_REQUEST_ID,
      actAction: { kind: "back_off", checkId: CHECK_ID },
    },
  );
  assert.equal(isResolvingAction({ kind: "try", text: "Jump." }), false);
  assert.equal(isOrdinaryActAction({ kind: "roll", checkId: CHECK_ID }), false);
});

test("resolution retry keeps fresh IDs after definite failures and same-ID check after unverified results", () => {
  const definite = decideActStartPayload({
    kind: "failed",
    jobId: "job-roll",
    requestId: REQUEST_ID,
    message: "The roll failed.",
    code: "provider_error",
  });
  assert.equal(definite.action, "terminal");
  assert.equal(definite.clearStored, true);
  assert.equal(definite.freshRequestId, true);

  const unverified = decideActStartPayload({
    kind: "failed",
    jobId: "job-roll",
    requestId: REQUEST_ID,
    message: "The result is not confirmed yet.",
    code: UNVERIFIED_JOB_CODE,
  });
  assert.equal(unverified.action, "terminal");
  assert.equal(unverified.clearStored, false);
  assert.equal(unverified.freshRequestId, false);

  const interrupted = decideActStartError(mapApiError(409, { error: "interrupted" }));
  assert.equal(interrupted.action, "interrupted");
  assert.equal(interrupted.clearStored, true);
  assert.equal(interrupted.freshRequestId, true);
});

test("Roll turns reveal dice while Back off turns never expose die or outcome fields", () => {
  const revealed = turnResolutionDisplay({
    kind: "roll",
    roll: { dice: [3, 5], total: 8, band: "cost" },
    backOff: null,
  });
  assert.deepEqual(revealed, {
    kind: "roll",
    roll: {
      dice: [3, 5],
      diceText: "3, 5",
      total: 8,
      band: "cost",
      bandLabel: "Success with cost",
    },
  });
  assert.equal(turnResolutionDisplay({ kind: "roll", roll: null, backOff: null }), null);

  const withdrawn = turnResolutionDisplay({
    kind: "back_off",
    roll: { dice: [6, 6], total: 12, band: "success" },
    backOff: { checkId: CHECK_ID },
  });
  assert.deepEqual(withdrawn, { kind: "back_off", checkId: CHECK_ID });
  const serialized = JSON.stringify(withdrawn);
  assert.equal(serialized.includes("dice"), false);
  assert.equal(serialized.includes("total"), false);
  assert.equal(serialized.includes("band"), false);
  assert.equal(serialized.includes("success"), false);

  assert.equal(turnResolutionDisplay({ kind: "back_off", roll: null, backOff: { checkId: "" } }), null);
  assert.equal(turnResolutionDisplay({ kind: "act", roll: null, backOff: null }), null);
});
