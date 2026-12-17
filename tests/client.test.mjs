import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  acquirePendingLock,
  actActionVerb,
  actStorageKey,
  actSubmissionAvailable,
  activeRouteStorageKey,
  applyChoiceToComposer,
  applyPendingConnectionChange,
  applyPendingFieldChange,
  BACKUP_ISSUE_DISPLAY_LIMIT,
  BACKUP_MAX_BYTES,
  backupFileName,
  backupFileSlug,
  backupIssueSummary,
  branchAvailable,
  buildCorrectionEdit,
  buildSettingsConnectionPatch,
  buildSettingsFieldPatch,
  CAMPAIGN_FIELD_LIMITS,
  CAMPAIGN_TEXT_FIELDS,
  campaignDraftStorageKey,
  campaignFieldsEqual,
  campaignFieldsOverLimit,
  campaignFieldLimitState,
  CONNECTION_LOADING_LABEL,
  connectionModelLabel,
  connectionValueLabel,
  correctionGating,
  gmNotesStorageKey,
  parseGmNotesFlag,
  pressureCorrectionBaseValues,
  publicCheckActionText,
  publicCheckRows,
  serializeGmNotesFlag,
  waitingDisplay,
  WAITING_PHASE_LABEL,
  WAITING_SLOW_AFTER_MS,
  WAITING_SLOW_HINT,
  WAITING_STILL_AFTER_MS,
  WAITING_STILL_HINT,
  WAITING_STILL_NO_CANCEL_HINT,
  formatWholePercent,
  campaignRowAction,
  campaignStateLabel,
  campaignToDraft,
  changedCampaignFields,
  checkBandLabel,
  checkTierLabel,
  choiceKindLabel,
  clearPendingConnectionEdits,
  clearPendingFieldEdits,
  clearSavedConnectionEdit,
  clearSavedFieldEdits,
  clipText,
  clientError,
  composerLocked,
  composerStorageKey,
  correctionFormsLocked,
  correctionDraftKey,
  correctionDraftsStorageKey,
  correctionFactKindOptions,
  correctionFields,
  correctionStatusOptions,
  createRegenerateState,
  decideActEntry,
  decideActJobGone,
  decideActStartError,
  decideActStartPayload,
  decideHeadMoveError,
  decideJobGone,
  decideOpeningEntry,
  decideOpeningStartError,
  decideOpeningStartPayload,
  decideRegenerateEntry,
  decideRegenerateJobGone,
  decideRegenerateStartError,
  elapsedMsForJob,
  emptyCampaignFields,
  emptyComposerDraft,
  formatByteLimit,
  formatElapsedTime,
  formatIssue,
  formatPressureClock,
  formatUpdatedAt,
  causeLabel,
  CAUSE_LOG_DISPLAY_LIMIT,
  headMoveControlAvailable,
  historyAvailability,
  historyErrorMessage,
  isEmptyRegenerateState,
  nextHistorySelection,
  normalizeSavePointName,
  orderVersionEntries,
  outcomeForHead,
  parseStoredRegenerateState,
  pressureDisplayName,
  previousVersionAvailable,
  recentCauseEntries,
  regenerateAvailable,
  regenerateErrorOffersCheckAgain,
  regenerateRequestLocked,
  regenerateRequestPayload,
  regenerateStorageKey,
  regenerateVisible,
  releasePendingLock,
  retryRegenerateState,
  savePointAddAvailable,
  savePointLoadAvailable,
  serializeRegenerateState,
  turnKindLabel,
  turnMoveLine,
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
  mapImportBackupError,
  newCampaignDraftStorageKey,
  normalizeBackupError,
  parseBackupFileText,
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
  settingsDisplayValues,
  settingsHasConnectionChange,
  settingsHasFieldChanges,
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
  validateBackupFileSize,
  versionEntries,
  versionLabel,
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
import { BACKUP_MAX_BYTES as CORE_BACKUP_MAX_BYTES } from "../src/core/backup.ts";
import {
  addSavePoint,
  exportCampaignBackup,
  getConnection,
  getHistory,
  getTurn,
  getTurnResponse,
  importCampaignBackup,
  moveHead,
  removeSavePoint,
  renameSavePoint,
  startAct,
  startBackOff,
  startRegenerate,
  startRoll,
  toMappedError,
} from "../src/client/api.ts";

const CAMPAIGN_ID = "tavola:campaign:00000000-0000-4000-8000-000000000001";
const OTHER_CAMPAIGN_ID = "tavola:campaign:00000000-0000-4000-8000-000000000002";
const TURN_ID = "tavola:turn:00000000-0000-4000-8000-000000000003";
const REQUEST_ID = "11111111-2222-4333-8444-555555555555";
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function fullFields(overrides = {}) {
  return {
    title: "Flooded City",
    premise: "A river city floods.",
    tone: "mystery",
    writingDirections: "Keep the pace steady.",
    playerName: "Mira",
    playerDescription: "A ferry pilot.",
    contentBoundaries: "Hopeful mystery.\n\nNo graphic injury.",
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
  assert.equal(formatIssue({ path: "title", code: "title.too_long" }), "Campaign title is too long.");
  assert.equal(formatIssue({ path: "premise", code: "premise.required" }), "Premise is required.");
  assert.equal(
    formatIssue({ path: "writingDirections", code: "writingDirections.too_long" }),
    "Writing directions (optional) is too long.",
  );
  assert.equal(
    formatIssue({ path: "contentBoundaries", code: "contentBoundaries.too_long" }),
    "Content ratings / boundaries is too long.",
  );
  assert.equal(
    formatIssue({ path: "contentBoundaries", code: "contentBoundaries.type" }),
    "Content ratings / boundaries must have the right type.",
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

  let getRandomValuesCalls = 0;
  assert.equal(
    generateRequestId({
      randomUUID: () => REQUEST_ID,
      getRandomValues: () => {
        getRandomValuesCalls += 1;
        throw new Error("getRandomValues should not be used");
      },
    }),
    REQUEST_ID,
  );
  assert.equal(getRandomValuesCalls, 0);

  const sequential = generateRequestId({
    getRandomValues: (bytes) => {
      for (let index = 0; index < bytes.length; index += 1) bytes[index] = index;
      return bytes;
    },
  });
  assert.equal(sequential, "00010203-0405-4607-8809-0a0b0c0d0e0f");
  assert.equal(isValidRequestId(sequential), true);

  const allOnes = generateRequestId({
    getRandomValues: (bytes) => {
      bytes.fill(0xff);
      return bytes;
    },
  });
  assert.equal(allOnes, "ffffffff-ffff-4fff-bfff-ffffffffffff");
  assert.equal(isValidRequestId(allOnes), true);

  assert.throws(() => generateRequestId({}), /secure random source/u);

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

test("client code reads secure randomness only in pure.ts", () => {
  const clientDir = path.join(ROOT, "src", "client");
  const files = readdirSync(clientDir, { recursive: true })
    .map((entry) => path.join(clientDir, String(entry)))
    .filter((file) => /\.tsx?$/u.test(file));
  assert.ok(files.length > 0);
  const purePath = path.join(clientDir, "pure.ts");
  const pure = readFileSync(purePath, "utf8");
  assert.ok(pure.includes("randomUUID"));
  assert.ok(pure.includes("getRandomValues"));
  for (const file of files) {
    if (file === purePath) continue;
    const text = readFileSync(file, "utf8");
    const relative = path.relative(ROOT, file).replaceAll("\\", "/");
    assert.equal(text.includes("randomUUID"), false, `${relative} must not use randomUUID`);
    assert.equal(text.includes("getRandomValues"), false, `${relative} must not use getRandomValues`);
  }
});

test("campaign draft storage keeps over-limit text and reports it without truncation", () => {
  const fields = emptyCampaignFields();
  assert.deepEqual(campaignToDraft({ ...fields, narratorConnectionId: null }), {
    fields,
    narratorConnectionId: null,
  });

  const draft = {
    fields: fullFields({
      premise: "p".repeat(CAMPAIGN_FIELD_LIMITS.premise + 50),
      contentBoundaries: "l".repeat(CAMPAIGN_FIELD_LIMITS.contentBoundaries + 10),
    }),
    narratorConnectionId: "conn-1",
  };
  const parsed = parseStoredCampaignDraft(serializeCampaignDraft(draft));
  assert.ok(parsed);
  assert.equal(parsed.fields.premise, draft.fields.premise);
  assert.equal(parsed.fields.contentBoundaries, draft.fields.contentBoundaries);
  assert.equal(parsed.fields.premise.length, CAMPAIGN_FIELD_LIMITS.premise + 50);
  assert.equal(parsed.fields.contentBoundaries.length, CAMPAIGN_FIELD_LIMITS.contentBoundaries + 10);
  assert.equal(parsed.fields.writingDirections, draft.fields.writingDirections);
  assert.equal(parsed.narratorConnectionId, "conn-1");

  assert.deepEqual(campaignFieldsOverLimit(draft.fields), ["premise", "contentBoundaries"]);
  const over = campaignFieldLimitState("contentBoundaries", draft.fields.contentBoundaries);
  assert.equal(over.over, true);
  assert.equal(over.showCounter, true);
  assert.equal(over.length, CAMPAIGN_FIELD_LIMITS.contentBoundaries + 10);
  assert.equal(
    over.error,
    `Content ratings / boundaries can have at most ${CAMPAIGN_FIELD_LIMITS.contentBoundaries} characters.`,
  );
  const near = campaignFieldLimitState(
    "contentBoundaries",
    "x".repeat(Math.floor(CAMPAIGN_FIELD_LIMITS.contentBoundaries * 0.8)),
  );
  assert.equal(near.over, false);
  assert.equal(near.showCounter, false);
  assert.equal(near.error, null);
  const aboveEighty = campaignFieldLimitState(
    "contentBoundaries",
    "x".repeat(Math.floor(CAMPAIGN_FIELD_LIMITS.contentBoundaries * 0.8) + 1),
  );
  assert.equal(aboveEighty.showCounter, true);
  assert.equal(aboveEighty.over, false);
  assert.deepEqual(campaignFieldsOverLimit(fullFields()), []);

  const minimal = parseStoredCampaignDraft(JSON.stringify({ fields: { title: "Only title" } }));
  assert.ok(minimal);
  assert.equal(minimal.fields.title, "Only title");
  assert.equal(minimal.fields.premise, "");
  assert.equal(minimal.narratorConnectionId, null);

  const legacyBoth = parseStoredCampaignDraft(
    JSON.stringify({ fields: { contentSetting: "Teen mystery.", contentLimits: "No graphic harm." } }),
  );
  assert.equal(legacyBoth?.fields.contentBoundaries, "Teen mystery.\n\nNo graphic harm.");
  const legacySetting = parseStoredCampaignDraft(
    JSON.stringify({ fields: { contentSetting: "Teen mystery." } }),
  );
  assert.equal(legacySetting?.fields.contentBoundaries, "Teen mystery.");
  const legacyLimits = parseStoredCampaignDraft(
    JSON.stringify({ fields: { contentLimits: "No graphic harm." } }),
  );
  assert.equal(legacyLimits?.fields.contentBoundaries, "No graphic harm.");
  const mergedDraft = parseStoredCampaignDraft(
    JSON.stringify({
      fields: {
        contentBoundaries: "Merged boundaries.",
        contentSetting: "Teen mystery.",
        contentLimits: "No graphic harm.",
      },
    }),
  );
  assert.equal(mergedDraft?.fields.contentBoundaries, "Merged boundaries.");
  assert.equal(parseStoredCampaignDraft(JSON.stringify({ fields: { contentSetting: 3 } })), null);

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
  assert.equal(campaignFieldsEqual(base, { ...base, contentBoundaries: "" }), false);

  const next = fullFields({
    tone: "urgent",
    writingDirections: "",
    contentBoundaries: "Darker.",
  });
  const changes = changedCampaignFields(base, next);
  assert.deepEqual(changes, { tone: "urgent", writingDirections: "", contentBoundaries: "Darker." });
  assert.deepEqual(Object.keys(changedCampaignFields(base, base)), []);
  assert.equal(CAMPAIGN_TEXT_FIELDS.length, 7);
});

test("settings pending fields keep local text and untouched values across a conflict refresh", () => {
  const storedBefore = { ...fullFields(), narratorConnectionId: "conn-saved" };
  let pending = applyPendingFieldChange(null, CAMPAIGN_ID, "title", "Local title");
  pending = applyPendingConnectionChange(pending, CAMPAIGN_ID, "conn-picked");
  assert.deepEqual(pending.fieldEdits, { title: "Local title" });
  assert.deepEqual(pending.connection, { connectionId: "conn-picked" });
  assert.equal(settingsHasFieldChanges(storedBefore, pending), true);
  assert.equal(settingsHasConnectionChange(storedBefore, pending), true);

  // A remote change discovered on conflict refreshes stored values but keeps the
  // local field text and the pending connection selection.
  const storedAfter = {
    ...fullFields({ title: "Remote title", premise: "Remote premise changed elsewhere." }),
    narratorConnectionId: "conn-remote",
  };
  const display = settingsDisplayValues(storedAfter, pending);
  assert.equal(display.fields.title, "Local title");
  assert.equal(display.fields.premise, "Remote premise changed elsewhere.");
  assert.equal(display.narratorConnectionId, "conn-picked");
  // The latest saved values stay available for the current-value hint.
  const saved = campaignToDraft(storedAfter);
  assert.equal(saved.fields.title, "Remote title");
  assert.equal(saved.fields.tone, fullFields().tone);
  assert.equal(saved.narratorConnectionId, "conn-remote");
  assert.equal(settingsHasFieldChanges(storedAfter, pending), true);
  assert.equal(settingsHasConnectionChange(storedAfter, pending), true);
});

test("settings touched-but-equal values are not edits and a pending clear sends null", () => {
  const stored = { ...fullFields(), narratorConnectionId: "conn-saved" };
  let equalPending = applyPendingFieldChange(null, CAMPAIGN_ID, "title", fullFields().title);
  equalPending = applyPendingConnectionChange(equalPending, CAMPAIGN_ID, "conn-saved");
  assert.equal(settingsHasFieldChanges(stored, equalPending), false);
  assert.equal(settingsHasConnectionChange(stored, equalPending), false);
  assert.equal(buildSettingsFieldPatch(stored, equalPending, 7), null);
  assert.equal(buildSettingsConnectionPatch(stored, equalPending, 7), null);

  // After a conflict refresh, a pending value that equals the latest stored value
  // is no longer an edit.
  let pending = applyPendingFieldChange(null, CAMPAIGN_ID, "title", "Same title");
  pending = applyPendingConnectionChange(pending, CAMPAIGN_ID, "conn-picked");
  const refreshedStored = {
    ...fullFields({ title: "Same title" }),
    narratorConnectionId: "conn-picked",
  };
  assert.equal(settingsHasFieldChanges(refreshedStored, pending), false);
  assert.equal(settingsHasConnectionChange(refreshedStored, pending), false);

  // Clearing a stored connection keeps a pending null and sends null.
  const clearedPending = applyPendingConnectionChange(null, CAMPAIGN_ID, null);
  const display = settingsDisplayValues(stored, clearedPending);
  assert.equal(display.narratorConnectionId, null);
  assert.equal(settingsHasConnectionChange(stored, clearedPending), true);
  assert.deepEqual(buildSettingsConnectionPatch(stored, clearedPending, 5), {
    expectedRevision: 5,
    narratorConnectionId: null,
  });
});

test("settings saves build field-only and connection-only patches from changed values", () => {
  const stored = { ...fullFields(), narratorConnectionId: "conn-saved" };
  let pending = applyPendingFieldChange(null, CAMPAIGN_ID, "title", "Changed title");
  pending = applyPendingFieldChange(pending, CAMPAIGN_ID, "tone", fullFields().tone);
  pending = applyPendingConnectionChange(pending, CAMPAIGN_ID, "conn-saved");
  assert.deepEqual(buildSettingsFieldPatch(stored, pending, 7), {
    expectedRevision: 7,
    title: "Changed title",
  });
  assert.equal(buildSettingsConnectionPatch(stored, pending, 7), null);
  assert.equal(buildSettingsFieldPatch(stored, null, 7), null);
  assert.equal(
    buildSettingsFieldPatch(
      stored,
      applyPendingFieldChange(null, CAMPAIGN_ID, "title", fullFields().title),
      7,
    ),
    null,
  );

  let conflictPending = applyPendingFieldChange(null, CAMPAIGN_ID, "title", "Local title");
  conflictPending = applyPendingConnectionChange(conflictPending, CAMPAIGN_ID, "conn-picked");
  const latestStored = {
    ...fullFields({ title: "Remote title", premise: "Remote premise" }),
    narratorConnectionId: "conn-remote",
  };
  assert.deepEqual(buildSettingsFieldPatch(latestStored, conflictPending, 9), {
    expectedRevision: 9,
    title: "Local title",
  });
  assert.deepEqual(buildSettingsConnectionPatch(latestStored, conflictPending, 9), {
    expectedRevision: 9,
    narratorConnectionId: "conn-picked",
  });

  const connectionOnly = applyPendingConnectionChange(null, CAMPAIGN_ID, "conn-picked");
  assert.equal(buildSettingsFieldPatch(stored, connectionOnly, 7), null);
  assert.deepEqual(buildSettingsConnectionPatch(stored, connectionOnly, 7), {
    expectedRevision: 7,
    narratorConnectionId: "conn-picked",
  });
});

test("settings clears field edits and connection selection only on their own save or discard", () => {
  let pending = applyPendingFieldChange(null, CAMPAIGN_ID, "title", "Local title");
  pending = applyPendingConnectionChange(pending, CAMPAIGN_ID, "conn-picked");
  const stored = { ...fullFields(), narratorConnectionId: "conn-saved" };

  const afterFieldSave = clearPendingFieldEdits(pending, CAMPAIGN_ID);
  assert.equal(settingsHasFieldChanges(stored, afterFieldSave), false);
  assert.equal(settingsHasConnectionChange(stored, afterFieldSave), true);
  assert.equal(settingsDisplayValues(stored, afterFieldSave).fields.title, fullFields().title);
  assert.equal(settingsDisplayValues(stored, afterFieldSave).narratorConnectionId, "conn-picked");

  const afterConnectionSave = clearPendingConnectionEdits(pending, CAMPAIGN_ID);
  assert.equal(settingsHasFieldChanges(stored, afterConnectionSave), true);
  assert.equal(settingsHasConnectionChange(stored, afterConnectionSave), false);
  assert.equal(settingsDisplayValues(stored, afterConnectionSave).fields.title, "Local title");
  assert.equal(settingsDisplayValues(stored, afterConnectionSave).narratorConnectionId, "conn-saved");

  assert.equal(clearPendingFieldEdits(clearPendingConnectionEdits(pending, CAMPAIGN_ID), CAMPAIGN_ID), null);
  assert.equal(clearPendingConnectionEdits(clearPendingFieldEdits(pending, CAMPAIGN_ID), CAMPAIGN_ID), null);
  assert.equal(clearPendingFieldEdits(pending, OTHER_CAMPAIGN_ID), pending);
  assert.equal(clearPendingConnectionEdits(pending, OTHER_CAMPAIGN_ID), pending);
});

test("settings save success clears only sent edits that did not change during the save", () => {
  let pending = applyPendingFieldChange(null, CAMPAIGN_ID, "title", "Sent title");
  pending = applyPendingFieldChange(pending, CAMPAIGN_ID, "premise", "Sent premise");
  pending = applyPendingConnectionChange(pending, CAMPAIGN_ID, "conn-sent");
  // The user changes premise and picks a new connection while the save is in flight.
  let during = applyPendingFieldChange(pending, CAMPAIGN_ID, "premise", "Typed later");
  during = applyPendingConnectionChange(during, CAMPAIGN_ID, "conn-later");

  const sentFields = { expectedRevision: 3, title: "Sent title", premise: "Sent premise" };
  const afterFieldSave = clearSavedFieldEdits(during, CAMPAIGN_ID, sentFields);
  assert.deepEqual(afterFieldSave.fieldEdits, { premise: "Typed later" });
  assert.deepEqual(afterFieldSave.connection, { connectionId: "conn-later" });

  const afterConnectionSave = clearSavedConnectionEdit(during, CAMPAIGN_ID, "conn-sent");
  assert.deepEqual(afterConnectionSave.fieldEdits, {
    title: "Sent title",
    premise: "Typed later",
  });
  assert.deepEqual(afterConnectionSave.connection, { connectionId: "conn-later" });

  // An unchanged sent connection is cleared, including a pending clear to null.
  const clearedConnection = clearSavedConnectionEdit(pending, CAMPAIGN_ID, "conn-sent");
  assert.equal(clearedConnection.connection, null);
  assert.deepEqual(clearedConnection.fieldEdits, {
    title: "Sent title",
    premise: "Sent premise",
  });
  const clearedToNull = clearSavedConnectionEdit(
    applyPendingConnectionChange(null, CAMPAIGN_ID, null),
    CAMPAIGN_ID,
    null,
  );
  assert.equal(clearedToNull, null);

  // An unchanged sent field is removed, while a field changed during the save stays.
  const changedTitle = applyPendingFieldChange(pending, CAMPAIGN_ID, "title", "Typed later");
  const afterChangedTitleSave = clearSavedFieldEdits(changedTitle, CAMPAIGN_ID, {
    title: "Sent title",
  });
  assert.deepEqual(afterChangedTitleSave.fieldEdits, {
    title: "Typed later",
    premise: "Sent premise",
  });
  assert.equal(clearSavedFieldEdits(pending, OTHER_CAMPAIGN_ID, sentFields), pending);
  assert.equal(clearSavedConnectionEdit(pending, OTHER_CAMPAIGN_ID, "conn-sent"), pending);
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

test("Play waiting text ticks real elapsed seconds and shows the 20 s and 90 s hints", () => {
  const running = {
    status: "running",
    startedAt: "2026-12-15T00:00:00.000Z",
    elapsedMs: 0,
  };
  const atZero = waitingDisplay(elapsedMsForJob(running, 10_000, 10_000), "Kestrel 3");
  assert.equal(atZero.phaseLabel, WAITING_PHASE_LABEL);
  assert.equal(atZero.phaseLabel, "Writing the story…");
  assert.equal(atZero.elapsedSeconds, 0);
  assert.equal(atZero.elapsedText, "0:00");
  assert.equal(atZero.hint, null);
  assert.equal(atZero.narratorLabel, "Kestrel 3");

  const atOne = waitingDisplay(elapsedMsForJob(running, 11_000, 10_000), "Kestrel 3");
  assert.equal(atOne.elapsedSeconds, 1);
  assert.equal(atOne.elapsedText, "0:01");
  assert.equal(atOne.hint, null);

  assert.equal(waitingDisplay(WAITING_SLOW_AFTER_MS - 1, "Kestrel 3").hint, null);
  const slow = waitingDisplay(WAITING_SLOW_AFTER_MS, "Kestrel 3");
  assert.equal(slow.hint, WAITING_SLOW_HINT);
  assert.equal(slow.hint, "Slow models can take a minute or two.");
  assert.equal(waitingDisplay(WAITING_STILL_AFTER_MS - 1, "Kestrel 3").hint, WAITING_SLOW_HINT);
  const still = waitingDisplay(WAITING_STILL_AFTER_MS, "Kestrel 3");
  assert.equal(still.hint, WAITING_STILL_HINT);
  assert.equal(still.hint, "Still working. You can cancel or keep waiting.");
  assert.equal(still.elapsedText, "1:30");
  assert.equal(waitingDisplay(120_000, null).narratorLabel, null);
  const stillWithoutCancel = waitingDisplay(WAITING_STILL_AFTER_MS, "Kestrel 3", false);
  assert.equal(stillWithoutCancel.hint, WAITING_STILL_NO_CANCEL_HINT);
  assert.equal(stillWithoutCancel.hint, "Still working. Keep waiting.");
  assert.equal(stillWithoutCancel.hint.includes("cancel"), false);
});

test("connection model text shows the model name, a loading label, and falls back to the connection ID", () => {
  assert.equal(connectionModelLabel({ model: "Kestrel 3", available: true }, "conn-1"), "Kestrel 3");
  assert.equal(connectionModelLabel({ model: "Kestrel 3", available: false }, "conn-1"), "conn-1");
  assert.equal(connectionModelLabel({ model: null, available: true }, "conn-1"), "conn-1");
  assert.equal(connectionModelLabel({ model: null, available: false }, "conn-1"), "conn-1");
  assert.equal(connectionModelLabel(null, "conn-1"), CONNECTION_LOADING_LABEL);
  assert.equal(CONNECTION_LOADING_LABEL.includes("conn-1"), false);
  assert.equal(connectionModelLabel({ model: "Kestrel 3", available: true }, null), null);
});

test("Connection display shows the model name and uses the raw ID only as an unavailable-name fallback", () => {
  assert.equal(connectionValueLabel({ model: "Kestrel 3", available: true }, "conn-1"), "Kestrel 3");
  assert.equal(connectionValueLabel({ model: "Kestrel 3", available: false }, "conn-1"), "conn-1");
  assert.equal(connectionValueLabel({ model: null, available: true }, "conn-1"), "conn-1");
  assert.equal(connectionValueLabel({ model: null, available: false }, "conn-1"), "conn-1");
  assert.equal(connectionValueLabel(null, "conn-1"), CONNECTION_LOADING_LABEL);
  assert.equal(
    connectionValueLabel({ model: "Kestrel 3", available: true }, null),
    "No Narrator connection selected.",
  );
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

  assert.equal(
    correctionFields("quest").some((descriptor) => descriptor.field === "pressureId"),
    false,
  );
  assert.ok(
    correctionFields("quest", { showPlans: true }).some((descriptor) => descriptor.field === "pressureId"),
  );
  assert.deepEqual(correctionGating(false), {
    worldHint: "Turn on GM notes to correct pressures.",
  });
  assert.deepEqual(correctionGating(true), { worldHint: null });
  assert.deepEqual(
    pressureCorrectionBaseValues({
      name: "Rising Tide",
      sign: "Water spills",
      status: "active",
      goal: "Flood the quay",
      nextMove: "Break the lock",
      consequence: "The docks close",
    }),
    {
      name: "Rising Tide",
      sign: "Water spills",
      status: "active",
      goal: "Flood the quay",
      nextMove: "Break the lock",
      consequence: "The docks close",
    },
  );
});

test("GM notes stay on for the session per campaign", () => {
  assert.equal(gmNotesStorageKey(CAMPAIGN_ID), `tavola:v1:gm-notes:${CAMPAIGN_ID}`);
  assert.notEqual(gmNotesStorageKey(CAMPAIGN_ID), gmNotesStorageKey(OTHER_CAMPAIGN_ID));
  assert.equal(parseGmNotesFlag(null), false);
  assert.equal(parseGmNotesFlag("0"), false);
  assert.equal(parseGmNotesFlag(serializeGmNotesFlag(true)), true);
  assert.equal(serializeGmNotesFlag(false), null);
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
  const baseQuestLinked = { ...baseQuest, pressureId: "pressure:1" };
  assert.deepEqual(
    buildCorrectionEdit(
      "quest",
      "quest:1",
      baseQuestLinked,
      { ...baseQuestLinked, pressureId: "" },
      { showPlans: true },
    ),
    { kind: "quest", id: "quest:1", changes: { pressureId: null } },
  );
  assert.deepEqual(
    buildCorrectionEdit(
      "quest",
      "quest:1",
      baseQuestLinked,
      { ...baseQuestLinked, pressureId: "pressure:2" },
      { showPlans: true },
    ),
    { kind: "quest", id: "quest:1", changes: { pressureId: "pressure:2" } },
  );
  assert.equal(
    buildCorrectionEdit(
      "quest",
      "quest:1",
      baseQuestLinked,
      { ...baseQuestLinked, stakes: "New stakes." },
      { showPlans: true },
    )?.changes.pressureId,
    undefined,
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
    "Turn on GM notes to review plan edits before saving.",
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

test("the check panel shows band labels, whole percentages, and cost and miss text", () => {
  const rows = publicCheckRows({
    percent: { success: 50, cost: 41, miss: 9 },
    onCost: "You drop the lantern.",
    onMiss: "The guard hears you.",
  });
  assert.deepEqual(rows, [
    {
      key: "success",
      label: "Success",
      percent: 50,
      percentText: "50%",
      detail: "",
    },
    {
      key: "cost",
      label: "Success, but…",
      percent: 41,
      percentText: "41%",
      detail: "You drop the lantern.",
    },
    {
      key: "miss",
      label: "Miss",
      percent: 9,
      percentText: "9%",
      detail: "The guard hears you.",
    },
  ]);
  assert.equal(
    rows.reduce((sum, row) => sum + row.percent, 0),
    100,
  );
  assert.equal(formatWholePercent(0), "0%");
  assert.equal(formatWholePercent(58), "58%");
  assert.equal(formatWholePercent(100), "100%");
  assert.equal(formatWholePercent(Number.NaN), "0%");
  assert.equal(checkBandLabel("success"), "Success");
  assert.equal(checkBandLabel("cost"), "Success, but…");
  assert.equal(checkBandLabel("miss"), "Miss");
  assert.equal(checkTierLabel("easy"), "Easy");
  assert.equal(checkTierLabel("risky"), "Risky");
  assert.equal(checkTierLabel("hard"), "Hard");
  assert.equal(checkTierLabel(null), null);
  assert.equal(
    publicCheckActionText({ action: { kind: "try", text: "Try the river gate." } }),
    "Try the river gate.",
  );
  assert.equal(
    publicCheckActionText({
      action: null,
      checkAction: "Try the river gate.",
    }),
    "Try the river gate.",
  );
  assert.equal(publicCheckActionText({ action: null, checkAction: null }), null);
  assert.equal(publicCheckActionText({ action: null }), null);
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
      bandLabel: "Success, but…",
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

const HISTORY_HEAD_TURN_ID = "tavola:turn:00000000-0000-4000-8000-00000000000a";
const HISTORY_OTHER_TURN_ID = "tavola:turn:00000000-0000-4000-8000-00000000000b";
const HISTORY_FRESH_REQUEST_ID = "22222222-3333-4444-8555-666666666666";
const HISTORY_REWOUND_REQUEST_ID = "33333333-4444-4555-8666-777777777777";

test("regenerate storage round-trips and retry keeps the target with a fresh request id", () => {
  const state = {
    kind: "regenerate",
    targetTurnId: TURN_ID,
    requestId: REQUEST_ID,
    jobId: "job-regen",
    expectedHeadRequestId: HEAD_REQUEST_ID,
  };
  assert.notEqual(regenerateStorageKey(CAMPAIGN_ID), regenerateStorageKey(OTHER_CAMPAIGN_ID));
  assert.equal(
    new Set([
      regenerateStorageKey(CAMPAIGN_ID),
      actStorageKey(CAMPAIGN_ID),
      openingStorageKey(CAMPAIGN_ID),
      composerStorageKey(CAMPAIGN_ID),
    ]).size,
    4,
  );
  const serialized = serializeRegenerateState(state);
  assert.equal(JSON.parse(serialized).kind, "regenerate");
  assert.deepEqual(parseStoredRegenerateState(serialized), state);
  assert.equal(isEmptyRegenerateState(parseStoredRegenerateState(null)), true);
  assert.equal(isEmptyRegenerateState(state), false);
  assert.deepEqual(
    parseStoredRegenerateState(
      JSON.stringify({
        kind: "act",
        targetTurnId: TURN_ID,
        requestId: REQUEST_ID,
        jobId: "job-regen",
        expectedHeadRequestId: HEAD_REQUEST_ID,
      }),
    ),
    { kind: "regenerate", targetTurnId: null, requestId: null, jobId: null, expectedHeadRequestId: null },
  );
  const invalid = parseStoredRegenerateState(
    JSON.stringify({
      kind: "regenerate",
      targetTurnId: "bad turn",
      requestId: "bad id",
      jobId: "bad job",
      expectedHeadRequestId: 3,
    }),
  );
  assert.equal(invalid.targetTurnId, null);
  assert.equal(invalid.requestId, null);
  assert.equal(invalid.jobId, null);
  assert.equal(invalid.expectedHeadRequestId, null);

  const created = createRegenerateState({
    targetTurnId: TURN_ID,
    expectedHeadRequestId: HEAD_REQUEST_ID,
    createId: () => REQUEST_ID,
  });
  assert.deepEqual(created, {
    kind: "regenerate",
    targetTurnId: TURN_ID,
    requestId: REQUEST_ID,
    jobId: null,
    expectedHeadRequestId: HEAD_REQUEST_ID,
  });
  const retry = retryRegenerateState({
    previous: created,
    currentHeadRequestId: HISTORY_REWOUND_REQUEST_ID,
    createId: () => HISTORY_FRESH_REQUEST_ID,
  });
  assert.equal(retry.kind, "regenerate");
  assert.notEqual(retry.kind, "act");
  assert.equal(retry.targetTurnId, TURN_ID);
  assert.equal(retry.requestId, HISTORY_FRESH_REQUEST_ID);
  assert.notEqual(retry.requestId, created.requestId);
  assert.equal(retry.expectedHeadRequestId, HISTORY_REWOUND_REQUEST_ID);
  assert.equal(retry.jobId, null);
  assert.deepEqual(regenerateRequestPayload(retry), {
    requestId: HISTORY_FRESH_REQUEST_ID,
    targetTurnId: TURN_ID,
    expectedHeadRequestId: HISTORY_REWOUND_REQUEST_ID,
  });

  const replayStored = { ...created, jobId: null };
  assert.deepEqual(decideRegenerateEntry({ inflightJobId: null, stored: replayStored }), {
    action: "replay",
    requestId: REQUEST_ID,
    targetTurnId: TURN_ID,
    expectedHeadRequestId: HEAD_REQUEST_ID,
  });
  assert.deepEqual(decideRegenerateEntry({ inflightJobId: "job-live", stored: replayStored }), {
    action: "poll",
    jobId: "job-live",
    requestId: REQUEST_ID,
  });
  assert.deepEqual(decideRegenerateEntry({ inflightJobId: null, stored: state }), {
    action: "poll",
    jobId: "job-regen",
    requestId: REQUEST_ID,
  });
  assert.deepEqual(decideRegenerateJobGone(replayStored), {
    action: "replay",
    requestId: REQUEST_ID,
    targetTurnId: TURN_ID,
    expectedHeadRequestId: HEAD_REQUEST_ID,
  });
  assert.deepEqual(
    decideRegenerateJobGone({
      kind: "regenerate",
      targetTurnId: TURN_ID,
      requestId: null,
      jobId: "job-regen",
      expectedHeadRequestId: HEAD_REQUEST_ID,
    }),
    { action: "lost" },
  );

  const emptyRegenerate = parseStoredRegenerateState(null);
  assert.deepEqual(decideRegenerateEntry({ inflightJobId: null, stored: emptyRegenerate }), {
    action: "none",
  });
  assert.deepEqual(decideRegenerateEntry({ inflightJobId: "job-live", stored: emptyRegenerate }), {
    action: "none",
  });
  const partialRegenerate = { ...emptyRegenerate, requestId: REQUEST_ID };
  assert.deepEqual(decideRegenerateEntry({ inflightJobId: null, stored: partialRegenerate }), {
    action: "none",
  });
  assert.deepEqual(
    decideRegenerateEntry({
      inflightJobId: "job-live",
      stored: { ...emptyRegenerate, requestId: REQUEST_ID },
    }),
    { action: "none" },
  );
  const partialJobOnly = { ...emptyRegenerate, jobId: "job-1" };
  assert.deepEqual(decideRegenerateEntry({ inflightJobId: null, stored: partialJobOnly }), {
    action: "poll",
    jobId: "job-1",
    requestId: null,
  });
});

test("history eligibility hides regenerate for corrections and lost turns, blocks head moves while busy, and allows save-point naming while busy", () => {
  assert.equal(turnKindLabel("opening"), "Opening");
  assert.equal(turnKindLabel("act"), "Act");
  assert.equal(turnKindLabel("correction"), "Correction");
  assert.equal(turnKindLabel("roll"), "Roll");
  assert.equal(turnKindLabel("back_off"), "Back off");

  assert.equal(regenerateVisible({ kind: "act", lost: false, loadable: true }), true);
  assert.equal(regenerateVisible({ kind: "correction", lost: false, loadable: true }), false);
  assert.equal(regenerateVisible({ kind: "act", lost: true, loadable: true }), false);
  assert.equal(regenerateVisible({ kind: "act", lost: false, loadable: false }), false);
  assert.equal(regenerateVisible({ kind: null, lost: false, loadable: true }), false);
  assert.equal(regenerateAvailable({ kind: "act", lost: false, loadable: true, busy: false }), true);
  assert.equal(regenerateAvailable({ kind: "act", lost: false, loadable: true, busy: true }), false);
  assert.equal(regenerateAvailable({ kind: "correction", lost: false, loadable: true, busy: false }), false);
  assert.equal(regenerateAvailable({ kind: "act", lost: true, loadable: true, busy: false }), false);

  const branchBase = {
    turnId: TURN_ID,
    headTurnId: HISTORY_HEAD_TURN_ID,
    lost: false,
    loadable: true,
    busy: false,
  };
  assert.equal(branchAvailable(branchBase), true);
  assert.equal(branchAvailable({ ...branchBase, busy: true }), false);
  assert.equal(branchAvailable({ ...branchBase, turnId: HISTORY_HEAD_TURN_ID }), false);
  assert.equal(branchAvailable({ ...branchBase, lost: true }), false);
  assert.equal(branchAvailable({ ...branchBase, loadable: false }), false);
  assert.equal(branchAvailable({ ...branchBase, turnId: null }), false);

  const previousBase = {
    selectedTurnId: HISTORY_HEAD_TURN_ID,
    headTurnId: HISTORY_HEAD_TURN_ID,
    headVersionTurnIds: [HISTORY_HEAD_TURN_ID, HISTORY_OTHER_TURN_ID],
    busy: false,
  };
  assert.equal(previousVersionAvailable(previousBase), true);
  assert.equal(previousVersionAvailable({ ...previousBase, busy: true }), false);
  assert.equal(previousVersionAvailable({ ...previousBase, selectedTurnId: HISTORY_OTHER_TURN_ID }), false);
  assert.equal(
    previousVersionAvailable({ ...previousBase, headVersionTurnIds: [HISTORY_HEAD_TURN_ID] }),
    false,
  );
  assert.equal(
    previousVersionAvailable({ ...previousBase, headVersionTurnIds: [HISTORY_OTHER_TURN_ID] }),
    false,
  );
  assert.equal(previousVersionAvailable({ ...previousBase, selectedTurnId: null }), false);

  const busyAvailability = historyAvailability({
    busy: true,
    selectedTurnId: HISTORY_HEAD_TURN_ID,
    selectedKind: "act",
    selectedLost: false,
    selectedLoadable: true,
    headTurnId: HISTORY_HEAD_TURN_ID,
    headVersionTurnIds: [HISTORY_HEAD_TURN_ID, HISTORY_OTHER_TURN_ID],
    savePointName: "  Gate  ",
    savePointTurnId: HISTORY_HEAD_TURN_ID,
    savePointTurnLost: false,
    savePointCount: 0,
    savePointLoadLost: false,
    savePointLoadMissing: false,
  });
  assert.equal(busyAvailability.regenerateVisible, true);
  assert.equal(busyAvailability.regenerate, false);
  assert.equal(busyAvailability.branch, false);
  assert.equal(busyAvailability.previousVersion, false);
  assert.equal(busyAvailability.headMove, false);
  assert.equal(busyAvailability.savePointAdd, true);
  assert.equal(busyAvailability.savePointLoad, false);

  const idleAvailability = historyAvailability({
    busy: false,
    selectedTurnId: TURN_ID,
    selectedKind: "act",
    selectedLost: false,
    selectedLoadable: true,
    headTurnId: HISTORY_HEAD_TURN_ID,
    headVersionTurnIds: [HISTORY_HEAD_TURN_ID, HISTORY_OTHER_TURN_ID],
    savePointName: "Gate",
    savePointTurnId: TURN_ID,
    savePointTurnLost: false,
    savePointCount: 99,
    savePointLoadLost: false,
    savePointLoadMissing: false,
  });
  assert.equal(idleAvailability.regenerate, true);
  assert.equal(idleAvailability.branch, true);
  assert.equal(idleAvailability.previousVersion, false);
  assert.equal(idleAvailability.savePointAdd, true);
  assert.equal(idleAvailability.savePointLoad, true);

  const headlessAvailability = historyAvailability({
    busy: false,
    selectedTurnId: TURN_ID,
    selectedKind: "act",
    selectedLost: false,
    selectedLoadable: true,
    branchLoadable: true,
    headTurnId: null,
    headRequestId: null,
    headless: true,
    headVersionTurnIds: [],
    savePointName: "Gate",
    savePointTurnId: TURN_ID,
    savePointTurnLost: false,
    savePointCount: 0,
    savePointLoadLost: false,
    savePointLoadMissing: false,
  });
  assert.equal(headlessAvailability.regenerateVisible, false);
  assert.equal(headlessAvailability.regenerate, false);
  assert.equal(headlessAvailability.branch, true);
  assert.equal(headlessAvailability.previousVersion, false);
  assert.equal(headlessAvailability.headMove, true);
  assert.equal(headlessAvailability.savePointLoad, true);

  assert.equal(
    savePointAddAvailable({ name: "Gate", turnId: TURN_ID, lost: false, savePointCount: 0 }),
    true,
  );
  assert.equal(
    savePointAddAvailable({ name: "Gate", turnId: TURN_ID, lost: false, savePointCount: 100 }),
    false,
  );
  assert.equal(
    savePointAddAvailable({ name: "Gate", turnId: TURN_ID, lost: true, savePointCount: 0 }),
    false,
  );
  assert.equal(savePointAddAvailable({ name: "Gate", turnId: null, lost: false, savePointCount: 0 }), false);
  assert.equal(savePointLoadAvailable({ busy: false, lost: false, missing: false }), true);
  assert.equal(savePointLoadAvailable({ busy: true, lost: false, missing: false }), false);
  assert.equal(savePointLoadAvailable({ busy: false, lost: true, missing: false }), false);
  assert.equal(savePointLoadAvailable({ busy: false, lost: false, missing: true }), false);
});

test("version labels follow createdAt order and read Version N of M", () => {
  const versions = versionEntries(
    ["v3", "v1", "v2"],
    {
      v1: "2026-12-15T00:00:01.000Z",
      v2: "2026-12-15T00:00:02.000Z",
      v3: "2026-12-15T00:00:03.000Z",
    },
    "v2",
  );
  assert.deepEqual(
    versions.map((entry) => [entry.turnId, entry.label, entry.isSelected]),
    [
      ["v1", "Version 1 of 3", false],
      ["v2", "Version 2 of 3", true],
      ["v3", "Version 3 of 3", false],
    ],
  );
  assert.equal(versionLabel(1, 2), "Version 1 of 2");
  assert.equal(versionLabel(2, 2), "Version 2 of 2");
  assert.equal(versionLabel(9, 3), "Version 3 of 3");

  const fallback = versionEntries(["a", "a", "b"], {}, null);
  assert.deepEqual(
    fallback.map((entry) => [entry.turnId, entry.label]),
    [
      ["a", "Version 1 of 2"],
      ["b", "Version 2 of 2"],
    ],
  );
  assert.deepEqual(
    orderVersionEntries([
      { turnId: "late", createdAt: "2026-12-15T00:00:03.000Z" },
      { turnId: "unknown" },
      { turnId: "early", createdAt: "2026-12-15T00:00:01.000Z" },
    ]).map((entry) => entry.turnId),
    ["late", "unknown", "early"],
  );
  assert.deepEqual(
    orderVersionEntries([
      { turnId: "late", createdAt: "2026-12-15T00:00:03.000Z" },
      { turnId: "early", createdAt: "2026-12-15T00:00:01.000Z" },
    ]).map((entry) => entry.turnId),
    ["early", "late"],
  );
  assert.deepEqual(versionEntries([], {}, null), []);
});

test("history error mapping gives plain bounded messages for regenerate and head moves", () => {
  const revealed = mapApiError(409, { error: "regenerate_revealed" });
  assert.equal(revealed.kind, "regenerate_revealed");
  assert.match(revealed.message, /check result/);
  assert.equal(historyErrorMessage(revealed), revealed.message);

  const correction = mapApiError(409, { error: "regenerate_correction" });
  assert.equal(correction.kind, "regenerate_correction");
  assert.match(historyErrorMessage(correction), /correction turn cannot be regenerated/i);

  const lost = mapApiError(409, { error: "regenerate_lost" });
  assert.equal(lost.kind, "regenerate_lost");
  assert.match(historyErrorMessage(lost), /lost/i);

  assert.match(
    historyErrorMessage(mapApiError(409, { error: "job_running", jobId: "job-1" })),
    /turn is in progress/i,
  );
  assert.match(historyErrorMessage(mapApiError(409, { error: "head_conflict" })), /story moved/i);
  assert.match(
    historyErrorMessage(mapApiError(409, { error: "conflict", currentRevision: 3 })),
    /campaign changed elsewhere/i,
  );

  assert.equal(mapApiError(409, { error: "not_in_version_group" }).kind, "not_in_version_group");
  assert.equal(mapApiError(409, { error: "save_points_full" }).kind, "save_points_full");
  assert.equal(mapApiError(409, { error: "turn_not_indexed" }).kind, "turn_not_indexed");
  assert.equal(mapApiError(404, { error: "save_point_not_found" }).kind, "save_point_not_found");
  assert.match(historyErrorMessage(mapApiError(404, { error: "save_point_not_found" })), /no longer exists/i);

  const startedError = decideRegenerateStartError(mapApiError(409, { error: "job_running", jobId: "job-9" }));
  assert.equal(startedError.action, "rejoin");
  assert.equal(startedError.jobId, "job-9");
  const conflict = decideRegenerateStartError(mapApiError(409, { error: "head_conflict" }));
  assert.equal(conflict.action, "head_conflict");
  assert.equal(conflict.clearStored, true);
  const failed = decideActStartPayload({
    kind: "failed",
    jobId: "job-1",
    requestId: REQUEST_ID,
    message: "Boom",
    code: null,
  });
  assert.equal(failed.action, "terminal");
  assert.equal(failed.freshRequestId, true);
  assert.ok(
    historyErrorMessage(mapApiError(500, { error: "internal", message: "x".repeat(600) })).length <= 300,
  );
});

test("regenerate pending locks block a double retry and lock the composer and resolver", () => {
  const lock = { pending: false };
  assert.equal(acquirePendingLock(lock), true);
  assert.equal(lock.pending, true);
  assert.equal(acquirePendingLock(lock), false);
  assert.equal(regenerateRequestLocked({ activeJobId: null, regeneratePending: lock.pending }), true);
  releasePendingLock(lock);
  assert.equal(lock.pending, false);
  assert.equal(acquirePendingLock(lock), true);
  releasePendingLock(lock);
  assert.equal(regenerateRequestLocked({ activeJobId: null, regeneratePending: lock.pending }), false);
  assert.equal(regenerateRequestLocked({ activeJobId: "job-1", regeneratePending: false }), true);
  assert.equal(
    composerLocked({
      turnJobActive: false,
      sending: false,
      pendingCheck: false,
      regeneratePending: true,
    }),
    true,
  );
  assert.equal(
    composerLocked({
      turnJobActive: false,
      sending: false,
      pendingCheck: true,
      regeneratePending: false,
    }),
    true,
  );
  assert.equal(
    composerLocked({
      turnJobActive: false,
      sending: true,
      pendingCheck: false,
      regeneratePending: false,
    }),
    true,
  );
  assert.equal(
    composerLocked({
      turnJobActive: true,
      sending: false,
      pendingCheck: false,
      regeneratePending: false,
    }),
    true,
  );
  assert.equal(correctionFormsLocked({ turnJobActive: false, regeneratePending: false }), false);
  assert.equal(correctionFormsLocked({ turnJobActive: true, regeneratePending: false }), true);
  assert.equal(correctionFormsLocked({ turnJobActive: false, regeneratePending: true }), true);
  assert.equal(correctionFormsLocked({ turnJobActive: true, regeneratePending: true }), true);
  assert.equal(
    composerLocked({
      turnJobActive: false,
      sending: false,
      pendingCheck: false,
      regeneratePending: false,
    }),
    false,
  );
});

test("regenerate start errors keep Check again only for network, conflict, and unverified cases", () => {
  const network = decideRegenerateStartError(mapApiError(0, null, true));
  assert.equal(network.action, "error");
  assert.equal(network.clearStored, false);
  assert.equal(regenerateErrorOffersCheckAgain(network), true);

  const conflict = decideRegenerateStartError(mapApiError(409, { error: "conflict", currentRevision: 2 }));
  assert.equal(conflict.action, "error");
  assert.equal(conflict.clearStored, false);
  assert.equal(regenerateErrorOffersCheckAgain(conflict), true);

  const validation = decideRegenerateStartError(mapApiError(400, { error: "invalid_input", issues: [] }));
  assert.equal(validation.action, "error");
  assert.equal(validation.clearStored, true);
  assert.equal(regenerateErrorOffersCheckAgain(validation), false);

  const unavailable = decideRegenerateStartError(mapApiError(409, { error: "connection_unavailable" }));
  assert.equal(unavailable.action, "error");
  assert.equal(unavailable.clearStored, true);
  assert.equal(unavailable.freshRequestId, true);
  assert.equal(regenerateErrorOffersCheckAgain(unavailable), false);

  const busy = decideRegenerateStartError(mapApiError(429, { error: "busy" }));
  assert.equal(busy.action, "error");
  assert.equal(busy.clearStored, true);
  assert.equal(busy.freshRequestId, true);
  assert.equal(regenerateErrorOffersCheckAgain(busy), false);

  const storedInvalid = decideRegenerateStartError(mapApiError(500, { error: "stored_invalid" }));
  assert.equal(storedInvalid.action, "error");
  assert.equal(storedInvalid.error.kind, "server");
  assert.equal(storedInvalid.clearStored, true);
  assert.equal(storedInvalid.freshRequestId, true);
  assert.equal(regenerateErrorOffersCheckAgain(storedInvalid), false);

  const stored = createRegenerateState({
    targetTurnId: TURN_ID,
    expectedHeadRequestId: HEAD_REQUEST_ID,
    createId: () => REQUEST_ID,
  });
  assert.deepEqual(regenerateRequestPayload(stored), {
    requestId: REQUEST_ID,
    targetTurnId: TURN_ID,
    expectedHeadRequestId: HEAD_REQUEST_ID,
  });
});

test("history selection follows the head across rewind and commit", () => {
  const priorHead = "tavola:turn:head-old";
  const target = "tavola:turn:target";
  const parent = "tavola:turn:parent";
  const sibling = "tavola:turn:sibling";
  const newHead = "tavola:turn:new-head";
  const rewind = nextHistorySelection({
    previousHeadTurnId: priorHead,
    nextHeadTurnId: parent,
    selectedTurnId: target,
    selectedExplicitly: true,
    selectableTurnIds: [parent],
    fallbackTurnId: parent,
  });
  assert.deepEqual(rewind, { selectedTurnId: parent, selectedExplicitly: false });
  const commit = nextHistorySelection({
    previousHeadTurnId: parent,
    nextHeadTurnId: sibling,
    selectedTurnId: rewind.selectedTurnId,
    selectedExplicitly: rewind.selectedExplicitly,
    selectableTurnIds: [parent, sibling],
    fallbackTurnId: sibling,
  });
  assert.deepEqual(commit, { selectedTurnId: sibling, selectedExplicitly: false });
  const keepOther = nextHistorySelection({
    previousHeadTurnId: sibling,
    nextHeadTurnId: newHead,
    selectedTurnId: parent,
    selectedExplicitly: true,
    selectableTurnIds: [parent, newHead],
    fallbackTurnId: newHead,
  });
  assert.deepEqual(keepOther, { selectedTurnId: parent, selectedExplicitly: true });
  const followPreviousHead = nextHistorySelection({
    previousHeadTurnId: sibling,
    nextHeadTurnId: newHead,
    selectedTurnId: sibling,
    selectedExplicitly: true,
    selectableTurnIds: [sibling, newHead],
    fallbackTurnId: newHead,
  });
  assert.deepEqual(followPreviousHead, { selectedTurnId: newHead, selectedExplicitly: false });
});

test("regenerate outcomes are ignored after a head change and head-move conflicts refresh", () => {
  const outcome = { headRequestId: HEAD_REQUEST_ID, title: "Failed" };
  assert.equal(outcomeForHead(outcome, HEAD_REQUEST_ID), outcome);
  assert.equal(outcomeForHead(outcome, HISTORY_REWOUND_REQUEST_ID), null);
  assert.equal(outcomeForHead(outcome, null), null);
  assert.equal(outcomeForHead(null, HEAD_REQUEST_ID), null);

  const storyMoved = decideHeadMoveError(mapApiError(409, { error: "head_conflict" }));
  assert.equal(storyMoved.refreshHead, true);
  assert.equal(storyMoved.refreshHistory, true);
  assert.match(storyMoved.title, /story moved/i);

  const changed = decideHeadMoveError(mapApiError(409, { error: "conflict", currentRevision: 4 }));
  assert.equal(changed.refreshHead, true);
  assert.equal(changed.refreshHistory, true);
  assert.match(changed.message, /Reloaded the latest campaign/);

  const running = decideHeadMoveError(mapApiError(409, { error: "job_running", jobId: "job-1" }));
  assert.equal(running.refreshHead, false);
  assert.equal(running.refreshHistory, true);
  assert.match(running.title, /turn is in progress/i);

  assert.equal(headMoveControlAvailable({ busy: false }), true);
  assert.equal(headMoveControlAvailable({ busy: true }), false);
  assert.equal(headMoveControlAvailable({ busy: false, hasHeadRequestId: false }), false);
  assert.equal(
    headMoveControlAvailable({ busy: false, hasHeadRequestId: false, allowNullExpectedHead: true }),
    true,
  );
  assert.equal(
    headMoveControlAvailable({ busy: true, hasHeadRequestId: false, allowNullExpectedHead: true }),
    false,
  );
});

test("save point names trim, require 1 to 80 characters, and cap the list at 100", () => {
  assert.deepEqual(normalizeSavePointName("  Gate  "), { ok: true, name: "Gate" });
  assert.equal(normalizeSavePointName("   ").ok, false);
  assert.equal(normalizeSavePointName("").ok, false);
  assert.equal(normalizeSavePointName(3).ok, false);
  assert.equal(normalizeSavePointName("x".repeat(80)).ok, true);
  assert.equal(normalizeSavePointName("  " + "x".repeat(80) + "  ").ok, true);
  assert.equal(normalizeSavePointName("x".repeat(81)).ok, false);
  const tooLong = normalizeSavePointName("x".repeat(81));
  assert.equal(tooLong.ok, false);
  if (!tooLong.ok) assert.match(tooLong.message, /80/);

  assert.equal(
    savePointAddAvailable({ name: " Gate ", turnId: TURN_ID, lost: false, savePointCount: 99 }),
    true,
  );
  assert.equal(
    savePointAddAvailable({ name: "Gate", turnId: TURN_ID, lost: false, savePointCount: 100 }),
    false,
  );
  assert.equal(
    savePointAddAvailable({ name: "   ", turnId: TURN_ID, lost: false, savePointCount: 0 }),
    false,
  );
  assert.equal(savePointAddAvailable({ name: "Gate", turnId: null, lost: false, savePointCount: 0 }), false);
  assert.equal(
    savePointAddAvailable({ name: "Gate", turnId: TURN_ID, lost: true, savePointCount: 0 }),
    false,
  );
});

test("history API helpers send canonical payloads", async () => {
  const calls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    const path = String(url);
    if (path.endsWith("/regenerate")) {
      return {
        ok: true,
        status: 202,
        json: async () => ({ jobId: "job-regen", turnId: TURN_ID, requestId: REQUEST_ID }),
      };
    }
    if (path.endsWith("/head")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          status: "moved",
          headTurnId: TURN_ID,
          headRequestId: REQUEST_ID,
          headTurn: { id: TURN_ID },
        }),
      };
    }
    if (path.endsWith("/history")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          headTurnId: TURN_ID,
          headRequestId: REQUEST_ID,
          path: [],
          versionGroups: [],
          branches: [],
          savePoints: [],
          busy: null,
          inflight: null,
          turnLost: null,
        }),
      };
    }
    if (path.includes("/turns/")) {
      return { ok: true, status: 200, json: async () => ({ turn: { id: TURN_ID } }) };
    }
    if (path.includes("/save-points/") && path.endsWith("/remove")) {
      return { ok: true, status: 200, json: async () => ({ campaign: {}, revision: 7 }) };
    }
    if (path.includes("/save-points/")) {
      return { ok: true, status: 200, json: async () => ({ campaign: {}, revision: 6 }) };
    }
    return { ok: true, status: 200, json: async () => ({ campaign: {}, revision: 5 }) };
  };
  try {
    const regenerate = await startRegenerate(CAMPAIGN_ID, REQUEST_ID, TURN_ID, HEAD_REQUEST_ID);
    assert.equal(regenerate.kind, "job");
    const head = await moveHead(CAMPAIGN_ID, {
      expectedHeadRequestId: HEAD_REQUEST_ID,
      mode: "branch",
      turnId: TURN_ID,
    });
    assert.equal(head.status, "moved");
    const history = await getHistory(CAMPAIGN_ID);
    assert.equal(history.headTurnId, TURN_ID);
    const turn = await getTurn(CAMPAIGN_ID, TURN_ID);
    assert.equal(turn.id, TURN_ID);
    const added = await addSavePoint(CAMPAIGN_ID, {
      expectedRevision: 4,
      name: "Gate",
      turnId: TURN_ID,
    });
    assert.equal(added.revision, 5);
    const renamed = await renameSavePoint(CAMPAIGN_ID, "tavola:savepoint:one", {
      expectedRevision: 5,
      name: "Renamed",
    });
    assert.equal(renamed.revision, 6);
    const removed = await removeSavePoint(CAMPAIGN_ID, "tavola:savepoint:one", {
      expectedRevision: 6,
    });
    assert.equal(removed.revision, 7);
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.equal(calls.length, 7);
  const base = `/api/tavola/campaigns/${encodeURIComponent(CAMPAIGN_ID)}`;
  assert.equal(calls[0].url, `${base}/regenerate`);
  assert.equal(calls[0].init.method, "POST");
  assert.deepEqual(JSON.parse(calls[0].init.body), {
    requestId: REQUEST_ID,
    targetTurnId: TURN_ID,
    expectedHeadRequestId: HEAD_REQUEST_ID,
  });
  assert.equal(calls[1].url, `${base}/head`);
  assert.equal(calls[1].init.method, "POST");
  assert.deepEqual(JSON.parse(calls[1].init.body), {
    expectedHeadRequestId: HEAD_REQUEST_ID,
    mode: "branch",
    turnId: TURN_ID,
  });
  assert.equal(calls[2].url, `${base}/history`);
  assert.equal(calls[3].url, `${base}/turns/${encodeURIComponent(TURN_ID)}`);
  assert.equal(calls[4].url, `${base}/save-points`);
  assert.equal(calls[4].init.method, "POST");
  assert.deepEqual(JSON.parse(calls[4].init.body), {
    expectedRevision: 4,
    name: "Gate",
    turnId: TURN_ID,
  });
  assert.equal(calls[5].url, `${base}/save-points/${encodeURIComponent("tavola:savepoint:one")}`);
  assert.equal(calls[5].init.method, "PATCH");
  assert.deepEqual(JSON.parse(calls[5].init.body), { expectedRevision: 5, name: "Renamed" });
  assert.equal(calls[6].url, `${base}/save-points/${encodeURIComponent("tavola:savepoint:one")}/remove`);
  assert.equal(calls[6].init.method, "POST");
  assert.deepEqual(JSON.parse(calls[6].init.body), { expectedRevision: 6 });
});

test("connection and GM turn helpers use their public routes", async () => {
  const calls = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    const path = String(url);
    if (path.includes("/connections/")) {
      return { ok: true, status: 200, json: async () => ({ model: "Kestrel 3", available: true }) };
    }
    if (path.includes("?gm=1")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          turn: { id: TURN_ID },
          gm: { move: { id: "move:2:pressure:1" } },
        }),
      };
    }
    return { ok: true, status: 200, json: async () => ({ turn: { id: TURN_ID } }) };
  };
  try {
    const connection = await getConnection("conn-1");
    assert.deepEqual(connection, { model: "Kestrel 3", available: true });
    const gm = await getTurnResponse(CAMPAIGN_ID, TURN_ID, undefined, true);
    assert.equal(gm.turn.id, TURN_ID);
    assert.equal(gm.gm?.move?.id, "move:2:pressure:1");
    const normal = await getTurnResponse(CAMPAIGN_ID, TURN_ID, undefined, false);
    assert.equal(normal.gm, undefined);
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.equal(calls[0].url, "/api/tavola/connections/conn-1");
  assert.equal(calls[0].init.method, "GET");
  assert.equal(
    calls[1].url,
    `/api/tavola/campaigns/${encodeURIComponent(CAMPAIGN_ID)}/turns/${encodeURIComponent(TURN_ID)}?gm=1`,
  );
  assert.equal(
    calls[2].url,
    `/api/tavola/campaigns/${encodeURIComponent(CAMPAIGN_ID)}/turns/${encodeURIComponent(TURN_ID)}`,
  );
});

test("backup client helpers bound sizes, filenames, and local JSON errors", () => {
  assert.equal(BACKUP_MAX_BYTES, 128 * 1024 * 1024);
  assert.equal(BACKUP_MAX_BYTES, CORE_BACKUP_MAX_BYTES);
  assert.equal(formatByteLimit(BACKUP_MAX_BYTES), "128 MiB");
  assert.equal(formatByteLimit(1024 * 1024), "1 MiB");
  assert.equal(formatByteLimit(2048), "2 KiB");

  assert.equal(validateBackupFileSize(0), null);
  assert.equal(validateBackupFileSize(BACKUP_MAX_BYTES), null);
  assert.match(validateBackupFileSize(BACKUP_MAX_BYTES + 1), /too large.*128 MiB/);
  assert.match(validateBackupFileSize(-1), /Choose a backup file/);
  assert.match(validateBackupFileSize(Number.NaN), /Choose a backup file/);

  assert.deepEqual(parseBackupFileText("{}"), { ok: true });
  const badJson = parseBackupFileText("{not json");
  assert.equal(badJson.ok, false);
  if (!badJson.ok) assert.match(badJson.message, /not valid JSON/);
  const empty = parseBackupFileText("   ");
  assert.equal(empty.ok, false);
  if (!empty.ok) assert.match(empty.message, /empty/);
  const array = parseBackupFileText("[]");
  assert.equal(array.ok, false);
  if (!array.ok) assert.match(array.message, /backup object/);

  assert.equal(backupFileSlug("Flooded City: Part 2!"), "flooded-city-part-2");
  assert.equal(backupFileSlug("Café Noir"), "cafe-noir");
  assert.equal(backupFileSlug("   "), "campaign");
  assert.equal(backupFileSlug(null), "campaign");
  const longSlug = backupFileSlug("word-".repeat(40));
  assert.ok(longSlug.length <= 60);
  assert.ok(!longSlug.endsWith("-"));

  assert.equal(
    backupFileName("Flooded City", "2026-12-15T23:00:00.000Z"),
    "tavola-flooded-city-2026-12-15.json",
  );
  assert.equal(backupFileName("", "2026-12-15T00:00:00.000Z"), "tavola-campaign-2026-12-15.json");
});

test("backup error mapping is bounded and shows counts, limits, and issue codes", () => {
  const incompleteMany = mapApiError(409, {
    error: "backup_incomplete",
    lostTurnIds: ["tavola:turn:one"],
    count: 3,
  });
  assert.equal(incompleteMany.kind, "backup_incomplete");
  assert.match(incompleteMany.message, /3 stored turns are missing or invalid/);

  const incompleteOne = mapApiError(409, { error: "backup_incomplete", count: 1 });
  assert.equal(incompleteOne.kind, "backup_incomplete");
  assert.match(incompleteOne.message, /1 stored turn is missing or invalid/);

  const incompleteUnknown = mapApiError(409, {
    error: "backup_incomplete",
    message: "raw stored content must not leak",
  });
  assert.equal(incompleteUnknown.kind, "backup_incomplete");
  assert.ok(!incompleteUnknown.message.includes("raw stored content"));

  const tooLarge = mapApiError(413, {
    error: "backup_too_large",
    bytes: 2048,
    maxBytes: 1024 * 1024,
  });
  assert.equal(tooLarge.kind, "backup_too_large");
  assert.match(tooLarge.message, /size limit is 1 MiB/);

  const hostTooLarge = mapApiError(413, {
    statusCode: 413,
    error: "Payload Too Large",
    message: "Request body is too large",
  });
  assert.equal(hostTooLarge.status, 413);
  const normalized = normalizeBackupError(hostTooLarge);
  assert.equal(normalized.kind, "backup_too_large");
  assert.match(normalized.message, /size limit is 128 MiB/);
  assert.equal(mapImportBackupError(hostTooLarge).kind, "backup_too_large");

  const invalid = mapApiError(400, {
    error: "invalid_backup",
    issues: [
      { path: "campaign.title", code: "backup.format" },
      { path: "turns[0].requestHash", code: "backup.request_hash" },
      { path: "turns[1].requestHash", code: "backup.request_hash" },
      { path: "turns[2]", code: "backup.rng_key" },
      { path: "turns[3]", code: "backup.secret_extra" },
    ],
  });
  assert.equal(invalid.kind, "invalid_backup");
  assert.match(invalid.message, /backup\.format/);
  assert.match(invalid.message, /backup\.request_hash/);
  assert.ok(!invalid.message.includes("backup.secret_extra"));
  assert.ok(!invalid.message.includes("turns["));
  assert.ok(!invalid.message.includes("campaign.title"));
  assert.equal(invalid.issues.length, 0);
  assert.ok(invalid.message.length <= 300);
  assert.equal(BACKUP_ISSUE_DISPLAY_LIMIT, 3);
  assert.equal(
    backupIssueSummary([
      { path: "a", code: "code_one" },
      { path: "b", code: "code_one" },
      { path: "c", code: "code_two" },
    ]),
    "code_one, code_two",
  );

  const importFailed = mapApiError(500, { error: "import_failed", message: "raw detail" });
  assert.equal(importFailed.kind, "import_failed");
  assert.match(importFailed.message, /could not be imported/i);
  assert.ok(!importFailed.message.includes("raw detail"));

  const conflict = mapApiError(409, {
    error: "conflict",
    message: "A campaign with this id already exists.",
  });
  assert.equal(conflict.kind, "conflict");
  const importConflict = mapImportBackupError(conflict);
  assert.match(importConflict.message, /already exists/);
});

test("backup API helpers send raw import text and return export text", async () => {
  const calls = [];
  const originalFetch = globalThis.fetch;
  let importStatus = 201;
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    const path = String(url);
    if (path.endsWith("/backup")) {
      return {
        ok: true,
        status: 200,
        text: async () => '{"format":"tavola-campaign-backup"}',
      };
    }
    if (path.endsWith("/campaigns/import")) {
      if (importStatus === 413) {
        return {
          ok: false,
          status: 413,
          json: async () => ({
            statusCode: 413,
            error: "Payload Too Large",
            message: "Request body is too large",
          }),
        };
      }
      return {
        ok: true,
        status: 201,
        json: async () => ({ campaign: { id: CAMPAIGN_ID, title: "Imported" }, revision: 3 }),
      };
    }
    return { ok: true, status: 200, json: async () => ({}) };
  };
  try {
    const rawText = '{ "format": "tavola-campaign-backup", "turns": [] }';
    const exported = await exportCampaignBackup(CAMPAIGN_ID);
    assert.equal(exported, '{"format":"tavola-campaign-backup"}');

    const imported = await importCampaignBackup(rawText);
    assert.equal(imported.revision, 3);
    assert.equal(imported.campaign.title, "Imported");

    const base = `/api/tavola/campaigns/${encodeURIComponent(CAMPAIGN_ID)}`;
    assert.equal(calls[0].url, `${base}/backup`);
    assert.equal(calls[0].init.method, "GET");
    assert.equal(calls[0].init.credentials, "same-origin");
    assert.equal(calls[0].init.headers["x-marinara-csrf"], "1");

    assert.equal(calls[1].url, "/api/tavola/campaigns/import");
    assert.equal(calls[1].init.method, "POST");
    assert.equal(calls[1].init.credentials, "same-origin");
    assert.equal(calls[1].init.headers["x-marinara-csrf"], "1");
    assert.equal(calls[1].init.headers["Content-Type"], "application/json");
    assert.equal(calls[1].init.body, rawText);

    importStatus = 413;
    let caught = null;
    try {
      await importCampaignBackup(rawText);
    } catch (error) {
      caught = error;
    }
    assert.ok(caught);
    const mapped = toMappedError(caught);
    assert.equal(mapped.kind, "backup_too_large");
    assert.match(mapped.message, /128 MiB/);
    assert.equal(mapImportBackupError(mapped).kind, "backup_too_large");
  } finally {
    globalThis.fetch = originalFetch;
  }
});
