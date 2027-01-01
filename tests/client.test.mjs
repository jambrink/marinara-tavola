import test from "node:test";
import assert from "node:assert/strict";
import {
  INSTANT_REVEAL_STORAGE_KEY,
  INSTANT_STAGED_ROLL_MS,
  MAX_REVEALED_INSTANT_TURNS,
  addRevealedInstantTurnId,
  instantRollNeedsStaging,
  parseRevealedInstantTurnIds,
} from "../src/client/pure.ts";
import { readLocalValue, writeLocalValue } from "../src/client/storage.ts";
import { readerHeadTipReady } from "../src/client/reader/model.ts";
import {
  acquirePendingLock,
  actActionVerb,
  actStorageKey,
  actSubmissionAvailable,
  activeRouteStorageKey,
  applyChoiceToComposer,
  applyPendingConnectionChange,
  applyPendingFieldChange,
  applyPendingPlanConnectionChange,
  applyPendingRecordsConnectionChange,
  applyPendingStoreRawOutputChange,
  BACKUP_ISSUE_DISPLAY_LIMIT,
  BACKUP_MAX_BYTES,
  BACKUP_ZIP_BODY_MAX_BYTES,
  backupFileName,
  backupFileSlug,
  backupIssueSummary,
  backupZipFileName,
  branchAvailable,
  isZipBackupFile,
  buildCorrectionEdit,
  buildSettingsConnectionPatch,
  carryingSummary,
  correctionTimePartOptions,
  playerCarryingLine,
  playerPresentLabel,
  playerSayDialogueLine,
  playerSayLine,
  presenceChipAction,
  sayLineHiddenByProse,
  sceneTimeLabel,
  shortPlaceLabel,
  storyPlanCastLine,
  storyPlanThreadStartedLabel,
  worldDueLine,
  worldStoryLine,
  buildSettingsFieldPatch,
  buildSettingsPlanConnectionPatch,
  buildSettingsRecordsConnectionPatch,
  buildSettingsStoreRawOutputPatch,
  CAMPAIGN_FIELD_LIMITS,
  cancelBlockedError,
  CAMPAIGN_TEXT_FIELDS,
  campaignDraftStorageKey,
  campaignFieldsEqual,
  campaignFieldsOverLimit,
  campaignFieldLimitState,
  CONNECTION_LOADING_LABEL,
  CONNECTION_LOOKUP_ERROR_LABEL,
  connectionConfirmedUnavailable,
  connectionModelLabel,
  connectionValueLabel,
  correctionGating,
  gmNotesStorageKey,
  parseGmNotesFlag,
  pressureCorrectionBaseValues,
  storyFocusLocator,
  storyFocusLocatorIsScoped,
  storyFocusResolution,
  publicCheckActionText,
  publicCheckRows,
  serializeGmNotesFlag,
  turnNoteDraftStorageKey,
  validateTurnNoteText,
  waitingDisplay,
  WAITING_PHASE_LABEL,
  WAITING_SLOW_AFTER_MS,
  WAITING_SLOW_HINT,
  WAITING_STILL_AFTER_MS,
  WAITING_STILL_HINT,
  WAITING_STILL_NO_CANCEL_HINT,
  formatWholePercent,
  campaignRemoveAvailable,
  campaignRowAction,
  campaignStateLabel,
  campaignToDraft,
  changedCampaignFields,
  CHECK_NATURAL_LINE,
  checkBandLabel,
  checkDecisionStatusLabel,
  checkEdgeShiftLine,
  checkTargetText,
  checkTierLabel,
  choiceKindLabel,
  buildSettingsTraitsPatch,
  parseSettingsTraitsInput,
  playerTraitsLine,
  settingsTraitsFormEdit,
  settingsTraitsFormFromStored,
  settingsTraitsFormSync,
  traitsToSettingsInput,
  DEFAULT_CAMPAIGN_CONTENT_BOUNDARIES,
  pendingCheckBackOffAllowed,
  pendingCheckBackOffNotice,
  rollLineText,
  clearPendingConnectionEdits,
  clearPendingFieldEdits,
  clearPendingPlanConnectionEdits,
  clearPendingRecordsConnectionEdits,
  clearPendingStoreRawOutputEdit,
  clearSavedConnectionEdit,
  clearSavedFieldEdits,
  clearSavedPlanConnectionEdit,
  clearSavedRecordsConnectionEdit,
  clearSavedStoreRawOutputEdit,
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
  desiredForNoteDelete,
  desiredForNoteSave,
  desiredForRatingToggle,
  decideJobGone,
  decideOpeningEntry,
  decideOpeningStartError,
  decideOpeningStartPayload,
  decideRegenerateEntry,
  decideRegenerateJobGone,
  decideRegenerateStartError,
  elapsedMsForJob,
  emptyCampaignDraft,
  emptyCampaignFields,
  emptyComposerDraft,
  formatByteLimit,
  formatElapsedTime,
  formatIssue,
  formatPressureClock,
  formatUpdatedAt,
  causeLabel,
  CAUSE_LOG_DISPLAY_LIMIT,
  gmModelDisplay,
  gmRawOutputDisplay,
  gmTimingDisplay,
  GM_RAW_OUTPUT_LABEL,
  headMoveControlAvailable,
  ideaChips,
  ideasControlVisible,
  jobCancelAvailable,
  jobPhaseLabel,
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
  npcDisplayLabel,
  npcPeopleName,
  parseBackupFileText,
  nextCorrectionRequestId,
  nextPollDelayMs,
  openingFailureNotice,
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
  PLANNING_MODEL_HELP,
  PLANNING_MODEL_LABEL,
  PLAN_OUTPUT_EXHAUSTED_NOTICE_CODE,
  PLAN_OUTPUT_EXHAUSTED_NOTICE_MESSAGE,
  planOutputExhaustedNotice,
  RECORDS_FAILURE_NOTICE_CODE,
  RECORDS_MODEL_HELP,
  RECORDS_MODEL_LABEL,
  RECORDS_SAME_AS_NARRATOR_LABEL,
  MENU_DESTINATIONS,
  PLAY_SUBVIEW_PLAY,
  RECORDS_SECTIONS,
  recordsCorrectionTarget,
  recordsFailureNotice,
  recordsRecoveryRegenerateEligible,
  recordsModelDisplayLabel,
  recordsStatusLabel,
  subviewForMenuDestination,
  settingsDisplayValues,
  settingsHasConnectionChange,
  settingsHasFieldChanges,
  settingsHasPlanConnectionChange,
  settingsHasRecordsConnectionChange,
  settingsHasStoreRawOutputChange,
  STORE_RAW_MODEL_OUTPUT_HELP,
  STORE_RAW_MODEL_OUTPUT_LABEL,
  storyInlineSegments,
  storyParagraphs,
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
import {
  buildGuidedSetupInput,
  buildPitchSetupInput,
  buildSetupCreateInput,
  buildSetupPatchInput,
  decideSetupJobResume,
  formatPromptCharacters,
  formatPromptCuts,
  formatPromptTokenBudget,
  groupQuestsByStatus,
  playerQuestStatusLabel,
  initialSetupScratch,
  isSetupJobActive,
  isSetupJobTerminal,
  markPitchStaleOnFieldEdit,
  parseGuidedJobProposal,
  parsePitchJobResult,
  parseStoredSetupScratch,
  pitchCompletionRevision,
  pitchDraftLabel,
  pitchErrorPlacement,
  pitchHistoryNotice,
  pitchHistoryRowDisplays,
  PITCH_HISTORY_FAILED_NOTICE,
  PITCH_HISTORY_FULL_NOTICE,
  planCallStatusLabel,
  planCallTriggerLabel,
  serializeSetupScratch,
  setupFormValidation,
  setupJobErrorTitle,
  setupScratchAfterConfirm,
  setupScratchGuidedFailure,
  setupScratchGuidedResult,
  setupScratchPitchFailure,
  setupScratchPitchResult,
  setupScratchPitchSaved,
  setupScratchSetAnswer,
  setupScratchSetPitchDraft,
  setupScratchSetSelection,
  setupScratchStartGuided,
  setupScratchStartPitchJob,
  setupScratchStorageKey,
  setupStartIntent,
  storyPitchOverLimitMessage,
} from "../src/client/pure.ts";
import { CAMPAIGN_LIMITS } from "../src/core/campaign.ts";
import { renderPitch } from "../src/core/setup.ts";
import {
  CHAPTER_CARD_STORY_CONTINUE_TEXT,
  CHAPTER_CARD_STORY_END_LABEL,
  chapterCardTitle,
} from "../src/core/arcs.ts";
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
  parseTurnFeedbackResponse,
  removeSavePoint,
  renameSavePoint,
  startAct,
  startBackOff,
  startPitchSetup,
  startRegenerate,
  startRoll,
  TavolaApiError,
  toMappedError,
} from "../src/client/api.ts";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  FAILURE_CODES,
  INTERNAL_FAILURE_CODES,
  INTERNAL_NOTICE_CODES,
  NOTICE_CODES,
  PUBLIC_FAILURE_CODES,
  PUBLIC_TURN_NOTICE_CODES,
  ROUTE_ERROR_CODES,
} from "../src/core/codes.ts";
import { turnGmView, turnView } from "../src/server/views.ts";
import { createEmptyWorldSnapshot } from "../src/core/world.ts";
import { SAVE_VERSION } from "../src/core/save-version.ts";
import { parsePlanTraits } from "../src/core/traits.ts";
import { validateCheckDecision } from "../src/core/decision.ts";
import { isNotice, makeNotice } from "../src/core/notices.ts";
import {
  applyPendingSpeakerConnectionChange,
  buildSettingsSpeakerConnectionPatch,
  clearPendingSpeakerConnectionEdits,
  clearSavedSpeakerConnectionEdit,
  labelledStoryParagraphs,
  reduceSpeakerCorrectionResponse,
  reduceSpeakerEpochResponse,
  reduceSpeakerLabelsResponse,
  SPEAKER_CHOICE_LABEL_NARRATION,
  SPEAKER_CHOICE_LABEL_UNKNOWN,
  SPEAKER_LABEL_NOT_SPOKEN,
  SPEAKER_LABEL_NOT_SURE,
  SPEAKER_LABEL_YOU,
  SPEAKER_MODEL_HELP,
  SPEAKER_MODEL_LABEL,
  SPEAKER_OFF_LABEL,
  SPEAKER_POLL_INTERVAL_MS,
  SPEAKER_POLL_WINDOW_MS,
  SPEAKER_QUOTE_LINK_INSTRUCTION,
  speakerConnectionDisplayLabel,
  speakerCorrectionChoices,
  speakerCorrectionFailed,
  speakerCorrectionStarted,
  speakerCorrectionSucceeded,
  speakerLabelOffersRetry,
  speakerLabelStatusNote,
  speakerLabelText,
  speakerNameEntryForLabel,
  speakerNameLinesForParagraphs,
  speakerPendingFocusAction,
  speakerPollContinues,
  speakerPollTickDue,
  speakerPollWindowOpen,
  speakerProseParagraphQs,
  speakerProseParagraphs,
  speakerQuoteDisplays,
  speakerQuoteKeyAction,
  settingsHasSpeakerConnectionChange,
} from "../src/client/pure.ts";
import { parseSpeakerLabelsResponse } from "../src/client/api.ts";
import {
  handleSpeakerCorrectionSettlement,
  SpeakerCorrectionCoordinator,
} from "../src/client/speaker-corrections.ts";
import { SpeakerPoller } from "../src/client/speaker-poller.ts";
import { scanQuoteSpans } from "../src/core/speaker-labels.ts";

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
  assert.match(unsupported.message, /not supported by this version/);
  const olderUnsupported = mapApiError(409, {
    error: "unsupported",
    message: "This campaign was made with an older Tavola. It is not supported.",
  });
  assert.equal(olderUnsupported.message, "This campaign was made with an older Tavola. It is not supported.");
  const oldBackup = mapApiError(400, {
    error: "backup_unsupported",
    message: "This backup was made with an older Tavola and can't be imported into this version.",
  });
  assert.equal(oldBackup.kind, "backup_unsupported");
  assert.match(oldBackup.message, /older Tavola/);
  const newBackup = mapApiError(400, {
    error: "backup_unsupported",
    message: "This backup was made with a newer Tavola and can't be imported into this version.",
  });
  assert.equal(newBackup.kind, "backup_unsupported");
  assert.match(newBackup.message, /newer Tavola/);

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
  assert.equal(campaignStateLabel("older"), "Made with an older Tavola. Not supported.");
  assert.equal(campaignStateLabel("invalid"), "Made with an older Tavola. Not supported.");
  assert.equal(campaignStateLabel("newer"), "Made with a newer Tavola.");
  assert.equal(campaignStateLabel("removing"), "Removing…");
  assert.equal(campaignStateLabel("unsupported"), "Made with a newer Tavola.");
  assert.equal(campaignStateLabel("other"), "Unknown");

  assert.deepEqual(campaignRowAction("draft"), { label: "Resume setup", screen: "setup" });
  const failedOpening = {
    code: "provider_error",
    message: "The model connection failed.",
    at: "2026-12-31T00:00:00.000Z",
  };
  assert.equal(
    openingFailureNotice(failedOpening),
    "The opening did not finish: The model connection failed.",
  );
  assert.equal(openingFailureNotice(null), null);
  assert.equal(openingFailureNotice({ message: "   " }), null);
  assert.deepEqual(campaignRowAction("draft", failedOpening), {
    label: "Start the opening again",
    screen: "setup",
  });
  assert.deepEqual(campaignRowAction("draft", null), { label: "Resume setup", screen: "setup" });
  assert.deepEqual(campaignRowAction("active"), { label: "Continue", screen: "play" });
  assert.deepEqual(campaignRowAction("running"), { label: "Continue", screen: "play" });
  assert.equal(campaignRowAction("older"), null);
  assert.equal(campaignRowAction("newer"), null);
  assert.equal(campaignRowAction("invalid"), null);
  assert.equal(campaignRowAction("removing"), null);
  assert.equal(campaignRowAction("unsupported"), null);

  for (const state of ["older", "invalid", "removing"]) {
    assert.equal(campaignRemoveAvailable(state), true, state);
  }
  for (const state of ["draft", "active", "running", "newer", "unsupported", "other"]) {
    assert.equal(campaignRemoveAvailable(state), false, state);
  }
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

test("new campaign drafts start with default content boundaries without overwriting saved drafts", () => {
  assert.equal(
    DEFAULT_CAMPAIGN_CONTENT_BOUNDARIES,
    "Violence is fine; no excessive gore. Romance and adult content allowed between consenting adults. Never harm animals. Avoid body horror.",
  );
  const draft = emptyCampaignDraft();
  assert.equal(draft.fields.contentBoundaries, DEFAULT_CAMPAIGN_CONTENT_BOUNDARIES);
  assert.equal(draft.fields.title, "");
  assert.equal(draft.recordsConnectionId, null);
  assert.equal(draft.planConnectionId, null);
  assert.equal(emptyCampaignFields().contentBoundaries, "");

  const saved = parseStoredCampaignDraft(
    JSON.stringify({ fields: { title: "Saved", contentBoundaries: "Custom boundaries." } }),
  );
  assert.equal(saved?.fields.contentBoundaries, "Custom boundaries.");
  const savedEmpty = parseStoredCampaignDraft(
    JSON.stringify({ fields: { title: "Saved", contentBoundaries: "" } }),
  );
  assert.equal(savedEmpty?.fields.contentBoundaries, "");
  const savedMissing = parseStoredCampaignDraft(JSON.stringify({ fields: { title: "Saved" } }));
  assert.equal(savedMissing?.fields.contentBoundaries, "");

  const existing = campaignToDraft({
    ...emptyCampaignFields(),
    contentBoundaries: "",
    narratorConnectionId: null,
  });
  assert.equal(existing.fields.contentBoundaries, "");
  const existingText = campaignToDraft({
    ...emptyCampaignFields(),
    contentBoundaries: "Existing campaign text.",
    narratorConnectionId: null,
  });
  assert.equal(existingText.fields.contentBoundaries, "Existing campaign text.");
});

test("campaign draft storage keeps over-limit text and reports it without truncation", () => {
  const fields = emptyCampaignFields();
  assert.deepEqual(campaignToDraft({ ...fields, narratorConnectionId: null }), {
    fields,
    narratorConnectionId: null,
    recordsConnectionId: null,
    planConnectionId: null,
    speakerConnectionId: null,
    storeRawModelOutput: true,
    defaultSources: { narrator: false, planning: false, records: false, speaker: false, debug: false },
    saveAsDefault: { narrator: true, planning: true, records: true, speaker: true, image: false },
  });
  const withRecords = campaignToDraft({
    ...fields,
    narratorConnectionId: "conn-1",
    recordsConnectionId: "conn-records",
    planConnectionId: "conn-planning",
  });
  assert.equal(withRecords.recordsConnectionId, "conn-records");
  assert.equal(withRecords.planConnectionId, "conn-planning");
  const restoredRecords = parseStoredCampaignDraft(serializeCampaignDraft(withRecords));
  assert.equal(restoredRecords?.recordsConnectionId, "conn-records");
  assert.equal(restoredRecords?.planConnectionId, "conn-planning");

  const draft = {
    fields: fullFields({
      premise: "p".repeat(CAMPAIGN_FIELD_LIMITS.premise + 50),
      contentBoundaries: "l".repeat(CAMPAIGN_FIELD_LIMITS.contentBoundaries + 10),
    }),
    narratorConnectionId: "conn-1",
    recordsConnectionId: "conn-records",
  };
  const parsed = parseStoredCampaignDraft(serializeCampaignDraft(draft));
  assert.ok(parsed);
  assert.equal(parsed.fields.premise, draft.fields.premise);
  assert.equal(parsed.fields.contentBoundaries, draft.fields.contentBoundaries);
  assert.equal(parsed.fields.premise.length, CAMPAIGN_FIELD_LIMITS.premise + 50);
  assert.equal(parsed.fields.contentBoundaries.length, CAMPAIGN_FIELD_LIMITS.contentBoundaries + 10);
  assert.equal(parsed.fields.writingDirections, draft.fields.writingDirections);
  assert.equal(parsed.narratorConnectionId, "conn-1");
  assert.equal(parsed.recordsConnectionId, "conn-records");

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
  assert.equal(legacyBoth?.fields.contentBoundaries, "");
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
  assert.equal(source.recordsConnectionId, null);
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

test("settings keeps a separate Records connection selection and patch", () => {
  const stored = {
    ...fullFields(),
    narratorConnectionId: "conn-narrator",
    recordsConnectionId: "conn-records",
  };
  let pending = applyPendingRecordsConnectionChange(null, CAMPAIGN_ID, "conn-fast");
  assert.equal(settingsHasRecordsConnectionChange(stored, pending), true);
  assert.equal(settingsHasConnectionChange(stored, pending), false);
  assert.equal(settingsHasFieldChanges(stored, pending), false);
  assert.equal(settingsDisplayValues(stored, pending).recordsConnectionId, "conn-fast");
  assert.deepEqual(buildSettingsRecordsConnectionPatch(stored, pending, 4), {
    expectedRevision: 4,
    recordsConnectionId: "conn-fast",
  });

  const cleared = applyPendingRecordsConnectionChange(pending, CAMPAIGN_ID, null);
  assert.equal(settingsDisplayValues(stored, cleared).recordsConnectionId, null);
  assert.equal(settingsHasRecordsConnectionChange(stored, cleared), true);
  assert.deepEqual(buildSettingsRecordsConnectionPatch(stored, cleared, 4), {
    expectedRevision: 4,
    recordsConnectionId: null,
  });

  const storedNull = { ...fullFields(), narratorConnectionId: "conn-narrator", recordsConnectionId: null };
  assert.equal(settingsDisplayValues(storedNull, null).recordsConnectionId, null);
  assert.equal(settingsHasRecordsConnectionChange(storedNull, null), false);
  assert.equal(
    buildSettingsRecordsConnectionPatch(
      storedNull,
      applyPendingRecordsConnectionChange(null, CAMPAIGN_ID, null),
      4,
    ),
    null,
  );

  let both = applyPendingFieldChange(null, CAMPAIGN_ID, "title", "Local title");
  both = applyPendingConnectionChange(both, CAMPAIGN_ID, "conn-narrator-2");
  both = applyPendingRecordsConnectionChange(both, CAMPAIGN_ID, "conn-fast");
  const afterNarratorSave = clearSavedConnectionEdit(both, CAMPAIGN_ID, "conn-narrator-2");
  assert.equal(afterNarratorSave.connection, null);
  assert.deepEqual(afterNarratorSave.recordsConnection, { connectionId: "conn-fast" });
  const afterRecordsSave = clearSavedRecordsConnectionEdit(both, CAMPAIGN_ID, "conn-fast");
  assert.equal(afterRecordsSave.recordsConnection, null);
  assert.deepEqual(afterRecordsSave.connection, { connectionId: "conn-narrator-2" });
  const changedDuringSave = applyPendingRecordsConnectionChange(both, CAMPAIGN_ID, "conn-later");
  assert.deepEqual(
    clearSavedRecordsConnectionEdit(changedDuringSave, CAMPAIGN_ID, "conn-fast").recordsConnection,
    {
      connectionId: "conn-later",
    },
  );
  const afterDiscardRecords = clearPendingRecordsConnectionEdits(both, CAMPAIGN_ID);
  assert.equal(afterDiscardRecords.recordsConnection, null);
  assert.deepEqual(afterDiscardRecords.connection, { connectionId: "conn-narrator-2" });
  assert.equal(afterDiscardRecords.fieldEdits.title, "Local title");
  assert.equal(clearSavedRecordsConnectionEdit(pending, OTHER_CAMPAIGN_ID, "conn-fast"), pending);
  assert.equal(clearPendingRecordsConnectionEdits(pending, OTHER_CAMPAIGN_ID), pending);

  assert.equal(recordsModelDisplayLabel({ status: "loading" }, null), RECORDS_SAME_AS_NARRATOR_LABEL);
  assert.equal(RECORDS_SAME_AS_NARRATOR_LABEL, "Same as Narrator");
  assert.equal(
    recordsModelDisplayLabel({ status: "resolved", model: "Fast Model", available: true }, "conn-fast"),
    "Fast Model",
  );
  assert.equal(recordsModelDisplayLabel({ status: "loading" }, "conn-fast"), CONNECTION_LOADING_LABEL);
  assert.equal(RECORDS_MODEL_LABEL, "Records model (optional)");
  assert.equal(
    RECORDS_MODEL_HELP,
    "Decides when a roll is needed and updates records and ideas. A fast model is fine.",
  );
});

test("settings keeps a separate Planning connection selection, patch, and display", () => {
  const stored = {
    ...fullFields(),
    narratorConnectionId: "conn-narrator",
    planConnectionId: "conn-planning",
  };
  let pending = applyPendingPlanConnectionChange(null, CAMPAIGN_ID, "conn-slow");
  assert.equal(settingsHasPlanConnectionChange(stored, pending), true);
  assert.equal(settingsHasConnectionChange(stored, pending), false);
  assert.equal(settingsHasRecordsConnectionChange(stored, pending), false);
  assert.equal(settingsHasFieldChanges(stored, pending), false);
  assert.equal(settingsDisplayValues(stored, pending).planConnectionId, "conn-slow");
  assert.deepEqual(buildSettingsPlanConnectionPatch(stored, pending, 4), {
    expectedRevision: 4,
    planConnectionId: "conn-slow",
  });

  const cleared = applyPendingPlanConnectionChange(pending, CAMPAIGN_ID, null);
  assert.equal(settingsDisplayValues(stored, cleared).planConnectionId, null);
  assert.equal(settingsHasPlanConnectionChange(stored, cleared), true);
  assert.deepEqual(buildSettingsPlanConnectionPatch(stored, cleared, 4), {
    expectedRevision: 4,
    planConnectionId: null,
  });

  const storedNull = {
    ...fullFields(),
    narratorConnectionId: "conn-narrator",
    planConnectionId: null,
  };
  assert.equal(settingsDisplayValues(storedNull, null).planConnectionId, null);
  assert.equal(settingsHasPlanConnectionChange(storedNull, null), false);
  assert.equal(
    buildSettingsPlanConnectionPatch(
      storedNull,
      applyPendingPlanConnectionChange(null, CAMPAIGN_ID, null),
      4,
    ),
    null,
  );

  let both = applyPendingFieldChange(null, CAMPAIGN_ID, "title", "Local title");
  both = applyPendingPlanConnectionChange(both, CAMPAIGN_ID, "conn-slow");
  both = applyPendingRecordsConnectionChange(both, CAMPAIGN_ID, "conn-fast");
  const afterPlanningSave = clearSavedPlanConnectionEdit(both, CAMPAIGN_ID, "conn-slow");
  assert.equal(afterPlanningSave.planConnection, null);
  assert.equal(afterPlanningSave.recordsConnection.connectionId, "conn-fast");
  assert.equal(afterPlanningSave.fieldEdits.title, "Local title");
  const afterDiscardPlanning = clearPendingPlanConnectionEdits(both, CAMPAIGN_ID);
  assert.equal(afterDiscardPlanning.planConnection, null);
  assert.equal(afterDiscardPlanning.recordsConnection.connectionId, "conn-fast");
  assert.equal(clearSavedPlanConnectionEdit(pending, OTHER_CAMPAIGN_ID, "conn-slow"), pending);
  assert.equal(clearPendingPlanConnectionEdits(pending, OTHER_CAMPAIGN_ID), pending);
  const changedDuringSave = applyPendingPlanConnectionChange(both, CAMPAIGN_ID, "conn-later");
  assert.equal(
    clearSavedPlanConnectionEdit(changedDuringSave, CAMPAIGN_ID, "conn-slow").planConnection.connectionId,
    "conn-later",
  );

  assert.equal(recordsModelDisplayLabel({ status: "loading" }, null, "planning"), "Same as Narrator");
  assert.equal(
    recordsModelDisplayLabel(
      { status: "resolved", model: "Slow Model", available: true },
      "conn-slow",
      "planning",
    ),
    "Slow Model",
  );
  assert.equal(
    recordsModelDisplayLabel({ status: "loading" }, "conn-slow", "planning"),
    CONNECTION_LOADING_LABEL,
  );
  assert.equal(PLANNING_MODEL_LABEL, "Planning model (optional)");
  assert.equal(
    PLANNING_MODEL_HELP,
    "Writes the story pitch and the hidden story plan, and plans each new chapter. It runs rarely, so a slow, careful model is fine.",
  );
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
  assert.equal(atZero.phaseLabel, "Writing the story");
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

test("job phases label waiting text and hide Cancel from recording onward", () => {
  assert.equal(jobPhaseLabel("deciding"), "Deciding…");
  assert.equal(jobPhaseLabel("writing"), "Writing the story");
  assert.equal(jobPhaseLabel("recording"), "Updating records");
  assert.equal(jobPhaseLabel("finishing"), "Finishing");
  assert.equal(jobPhaseLabel(null), "Writing the story");
  assert.equal(jobPhaseLabel(undefined, "committing"), "Finishing");

  assert.equal(
    waitingDisplay(0, null, true, { phase: "deciding", status: "running" }).phaseLabel,
    "Deciding…",
  );
  assert.equal(
    waitingDisplay(0, null, false, { phase: "recording", status: "running" }).phaseLabel,
    "Updating records",
  );
  assert.equal(
    waitingDisplay(WAITING_STILL_AFTER_MS, null, false, { phase: "recording", status: "running" }).hint,
    WAITING_STILL_NO_CANCEL_HINT,
  );

  assert.equal(jobCancelAvailable({ status: "running", phase: "deciding" }), true);
  assert.equal(jobCancelAvailable({ status: "running", phase: "writing" }), true);
  assert.equal(jobCancelAvailable({ status: "running", phase: "recording" }), false);
  assert.equal(jobCancelAvailable({ status: "running", phase: "finishing" }), false);
  assert.equal(jobCancelAvailable({ status: "committing", phase: "finishing" }), false);
  assert.equal(jobCancelAvailable({ status: "committed", phase: "finishing" }), false);
  assert.equal(jobCancelAvailable(null), false);

  const blocked = mapApiError(409, {
    error: "cancel_blocked",
    message: "The story is written; records are being saved.",
  });
  assert.equal(blocked.kind, "cancel_blocked");
  assert.equal(blocked.message, "The story is written; records are being saved.");
  assert.equal(cancelBlockedError(blocked), true);
  assert.equal(cancelBlockedError(mapApiError(409, { error: "cancel_blocked" })), true);
  assert.equal(cancelBlockedError(mapApiError(500, { error: "other" })), false);
});

test("connection model text shows the model name, a loading label, and falls back to the connection ID", () => {
  assert.equal(
    connectionModelLabel({ status: "resolved", model: "Kestrel 3", available: true }, "conn-1"),
    "Kestrel 3",
  );
  assert.equal(
    connectionModelLabel({ status: "resolved", model: "Kestrel 3", available: false }, "conn-1"),
    "conn-1",
  );
  assert.equal(
    connectionModelLabel({ status: "resolved", model: null, available: true }, "conn-1"),
    "conn-1",
  );
  assert.equal(
    connectionModelLabel({ status: "resolved", model: null, available: false }, "conn-1"),
    "conn-1",
  );
  assert.equal(connectionModelLabel({ status: "loading" }, "conn-1"), CONNECTION_LOADING_LABEL);
  assert.equal(CONNECTION_LOADING_LABEL.includes("conn-1"), false);
  assert.equal(connectionModelLabel({ status: "resolved", model: "Kestrel 3", available: true }, null), null);
});

test("Connection display shows the model name and uses the raw ID only as an unavailable-name fallback", () => {
  assert.equal(
    connectionValueLabel({ status: "resolved", model: "Kestrel 3", available: true }, "conn-1"),
    "Kestrel 3",
  );
  assert.equal(
    connectionValueLabel({ status: "resolved", model: "Kestrel 3", available: false }, "conn-1"),
    "conn-1",
  );
  assert.equal(
    connectionValueLabel({ status: "resolved", model: null, available: true }, "conn-1"),
    "conn-1",
  );
  assert.equal(
    connectionValueLabel({ status: "resolved", model: null, available: false }, "conn-1"),
    "conn-1",
  );
  assert.equal(connectionValueLabel({ status: "loading" }, "conn-1"), CONNECTION_LOADING_LABEL);
  assert.equal(
    connectionValueLabel({ status: "resolved", model: "Kestrel 3", available: true }, null),
    "No Narrator connection selected.",
  );
});

test("connection lookup error is not a confirmed unavailability and shows a distinct label", () => {
  // Only a completed available:false response blocks a start. A lookup error
  // or a still-loading request never does; the row offers Revalidate instead.
  assert.equal(connectionConfirmedUnavailable({ status: "resolved", model: null, available: false }), true);
  assert.equal(connectionConfirmedUnavailable({ status: "resolved", model: "M", available: true }), false);
  assert.equal(connectionConfirmedUnavailable({ status: "error" }), false);
  assert.equal(connectionConfirmedUnavailable({ status: "loading" }), false);

  // The error state has its own label, distinct from loading and unavailable.
  assert.equal(connectionModelLabel({ status: "error" }, "conn-1"), CONNECTION_LOOKUP_ERROR_LABEL);
  assert.equal(connectionValueLabel({ status: "error" }, "conn-1"), CONNECTION_LOOKUP_ERROR_LABEL);
  assert.notEqual(CONNECTION_LOOKUP_ERROR_LABEL, CONNECTION_LOADING_LABEL);

  // A transient failure followed by a successful revalidation recovers: the
  // resolved lookup shows the model name again without a clear/reselect.
  const recovered = connectionModelLabel(
    { status: "resolved", model: "Kestrel 3", available: true },
    "conn-1",
  );
  assert.equal(recovered, "Kestrel 3");
});

test("story focus locator scopes a repeated control to its own Turn article", () => {
  // A control inside a Turn article captures the Turn id plus the testid, so
  // the restore queries within that exact article.
  const scoped = storyFocusLocator("turn-42", "turn-notes-link");
  assert.equal(storyFocusLocatorIsScoped(scoped), true);
  assert.deepEqual(scoped, { turnId: "turn-42", testId: "turn-notes-link" });

  // A control outside any article (the composer) has no Turn id; the restore
  // falls back to the scroller-wide query.
  const unscoped = storyFocusLocator(null, "composer-send");
  assert.equal(storyFocusLocatorIsScoped(unscoped), false);

  // A null testid means no control was captured; the scroller itself takes
  // focus.
  const none = storyFocusLocator("turn-42", null);
  assert.equal(storyFocusLocatorIsScoped(none), false);
  assert.deepEqual(storyFocusLocator(null, null), { turnId: null, testId: null });
});

test("story focus resolution never falls back to a whole-scroller query for a scoped locator", () => {
  // A scoped locator (Turn id + control key) resolves ONLY inside its own
  // article. When the article or the original control is gone, the scroller
  // itself takes focus — never another Turn's repeated control found by a
  // whole-scroller query. This is the decision the attachScrollerRef callback
  // in play-reader.tsx executes.
  const scoped = storyFocusResolution(storyFocusLocator("turn-42", "turn-notes-link"));
  assert.deepEqual(scoped, { kind: "article", turnId: "turn-42", testId: "turn-notes-link" });

  // Two Turns both render turn-notes-link. The resolution names exactly one
  // Turn article, so the restore cannot land on the other Turn's button even
  // when the original control unmounted (the article query simply finds
  // nothing and the scroller takes focus).
  const turnA = storyFocusResolution(storyFocusLocator("turn-a", "turn-notes-link"));
  const turnB = storyFocusResolution(storyFocusLocator("turn-b", "turn-notes-link"));
  assert.equal(turnA.kind, "article");
  assert.equal(turnB.kind, "article");
  assert.notDeepEqual(turnA, turnB);

  // An unscoped locator (captured outside any Turn article, for example the
  // composer) is the only case allowed a whole-scroller query.
  const unscoped = storyFocusResolution(storyFocusLocator(null, "composer-send"));
  assert.deepEqual(unscoped, { kind: "scroller-query", testId: "composer-send" });

  // No captured control at all: the scroller itself takes focus.
  assert.deepEqual(storyFocusResolution(storyFocusLocator(null, null)), { kind: "scroller" });
  assert.deepEqual(storyFocusResolution(storyFocusLocator("turn-42", null)), { kind: "scroller" });
});

test("History GM display formats timing, decision, records, and model metrics without extra fields", () => {
  const timing = gmTimingDisplay(
    {
      requestedAt: "2026-12-17T00:00:00.000Z",
      startedAt: "2026-12-17T00:00:01.000Z",
      proseReadyAt: "2026-12-17T00:00:04.000Z",
    },
    "2026-12-17T00:00:06.000Z",
  );
  assert.equal(timing.requestedAt, "2026-12-17T00:00:00.000Z");
  assert.equal(timing.startedAt, "2026-12-17T00:00:01.000Z");
  assert.equal(timing.proseReadyAt, "2026-12-17T00:00:04.000Z");
  assert.equal(timing.createdAt, "2026-12-17T00:00:06.000Z");
  assert.equal(timing.timeToStart, "0:01");
  assert.equal(timing.timeToProse, "0:04");
  assert.equal(timing.timeToSettle, "0:06");

  const empty = gmTimingDisplay(
    { requestedAt: "2026-12-17T00:00:00.000Z", startedAt: null, proseReadyAt: null },
    null,
  );
  assert.equal(empty.startedAt, "Not recorded");
  assert.equal(empty.proseReadyAt, "Not recorded");
  assert.equal(empty.createdAt, "Not recorded");
  assert.equal(empty.timeToProse, null);
  assert.equal(empty.timeToSettle, null);

  assert.equal(checkDecisionStatusLabel("check"), "Check called");
  assert.equal(checkDecisionStatusLabel("none"), "No check");
  assert.equal(checkDecisionStatusLabel("failed"), "Decision failed");
  assert.equal(checkDecisionStatusLabel("copied"), "Check copied");
  assert.equal(recordsStatusLabel("applied"), "Records updated");
  assert.equal(recordsStatusLabel("failed"), "Records failed");

  const model = gmModelDisplay({
    modelName: "Kestrel 3",
    providerImplementation: "openai",
    usage: { promptTokens: 12, outputTokens: 34, reasoningTokens: null },
    latencyMs: 1500,
    finishReason: "stop",
    repairAttempted: true,
    repairSucceeded: false,
    dice: [6, 6, 6],
    result: "success",
  });
  assert.equal(model?.modelName, "Kestrel 3");
  assert.equal(model?.providerImplementation, "openai");
  assert.equal(model?.latencyText, "1500 ms");
  assert.equal(model?.tokensText, "Prompt 12, output 34, reasoning not reported");
  assert.equal(model?.finishReason, "stop");
  assert.equal(model?.repairText, "Repair failed");
  assert.equal(JSON.stringify(model).includes("dice"), false);
  assert.equal(JSON.stringify(model).includes("success"), false);
  assert.equal(gmModelDisplay(null), null);
  const noRepair = gmModelDisplay({ modelName: "Model", latencyMs: 0, repairAttempted: false });
  assert.equal(noRepair?.repairText, "No repair");
  assert.equal(noRepair?.latencyText, "0 ms");
  assert.equal(
    gmModelDisplay({})?.tokensText,
    "Prompt not reported, output not reported, reasoning not reported",
  );
});

test("display formatting keeps text bounded", () => {
  assert.equal(formatUpdatedAt("not a date"), "Unknown");
  assert.ok(formatUpdatedAt("2026-12-14T10:30:00.000Z", "en").length > 0);
  assert.equal(clipText("  a   b  "), "a b");
  assert.ok(clipText("x".repeat(500)).length <= 300);
  assert.equal(clientError("x".repeat(500)).message.length, 300);
});

test("Ideas fill the composer for Say and Do and never send", () => {
  assert.deepEqual(applyChoiceToComposer({ kind: "say", text: "Hello there." }), {
    kind: "say",
    text: "Hello there.",
  });
  assert.deepEqual(applyChoiceToComposer({ kind: "do", text: "Open the door." }), {
    kind: "do",
    text: "Open the door.",
  });
  assert.deepEqual(applyChoiceToComposer({ kind: "try", text: "Leap the gap." }), {
    kind: "say",
    text: "Leap the gap.",
  });
  assert.equal(choiceKindLabel("say"), "Say");
  assert.equal(choiceKindLabel("do"), "Do");
  assert.equal(actActionVerb("say"), "say");
  assert.equal(actActionVerb("do"), "do");
  assert.equal(applyChoiceToComposer({ kind: "say", text: "x".repeat(3000) }).text.length, 2000);
});

test("story prose keeps plain paragraphs and renders only italic inline segments", () => {
  assert.deepEqual(storyInlineSegments("Plain *italic* text."), [
    { text: "Plain ", italic: false },
    { text: "italic", italic: true },
    { text: " text.", italic: false },
  ]);
  assert.deepEqual(storyInlineSegments("2 * 3 = 6"), [{ text: "2 * 3 = 6", italic: false }]);
  assert.deepEqual(storyInlineSegments("*open italic"), [{ text: "*open italic", italic: false }]);
  assert.deepEqual(storyInlineSegments(""), []);
  assert.deepEqual(storyParagraphs("First line.\n\n  Second *part*.  \n\n"), [
    {
      text: "First line.",
      segments: [{ text: "First line.", italic: false }],
    },
    {
      text: "Second *part*.",
      segments: [
        { text: "Second ", italic: false },
        { text: "part", italic: true },
        { text: ".", italic: false },
      ],
    },
  ]);
  assert.deepEqual(storyParagraphs("   \n\n  "), []);
});

test("the player's Say action line always renders on the offering act only", () => {
  assert.equal(
    playerSayLine({ kind: "act", action: { kind: "say", text: "Keep the lantern lit." } }),
    '"Keep the lantern lit."',
  );
  assert.equal(playerSayLine({ kind: "act", action: { kind: "say", text: "   " } }), null);
  assert.equal(playerSayLine({ kind: "act", action: { kind: "do", text: "Open the door." } }), null);
  assert.equal(playerSayLine({ kind: "opening", action: { kind: "say", text: "Hello." } }), null);
  assert.equal(playerSayLine({ kind: "roll", action: { kind: "say", text: "Hello." } }), null);
  assert.equal(playerSayLine({ kind: "back_off", action: { kind: "say", text: "Hello." } }), null);
  assert.equal(playerSayLine(null), null);
});

test("Say dialogue line hides when prose covers the words; action line always shows", () => {
  // Full-line spoken delivery shape: prose voices the whole line.
  const fullDeliverySay =
    "Before I go on, Captain, is there a cabin where the customs men and their clerks can’t hear what I tell you?";
  const fullDeliveryProse = `You lean closer and speak low. “${fullDeliverySay}” The captain glances at the door.`;
  assert.equal(sayLineHiddenByProse(fullDeliverySay, fullDeliveryProse), true);
  const fullTurn = {
    kind: "act",
    action: { kind: "say", text: fullDeliverySay },
    prose: fullDeliveryProse,
  };
  // The action line always shows; the dialogue line hides when prose covers.
  assert.equal(playerSayLine(fullTurn), `"${fullDeliverySay}"`);
  assert.equal(playerSayDialogueLine(fullTurn), null);

  // Partly changed delivery shape: window share stays below 0.8, but one exact
  // run of at least 7 tokens with at least 2 content words carries the line.
  const partlyChangedSay =
    "Before I go on, Captain, is there a cabin where the customs men and their clerks can’t hear what I tell you?";
  const partlyChangedProse =
    "You ask the captain whether the back room is private. “Customs men and their clerks can t hear you inside,” he answers, tapping the thick door. Outside, gulls cry over the harbor.";
  assert.equal(sayLineHiddenByProse(partlyChangedSay, partlyChangedProse), true);

  // Seven-token exact run hides without window support; six does not.
  const runSay = "red blue green yellow purple orange silver gold alpha beta gamma delta epsilon";
  const farFillers =
    "stone river cloud pine oak ash elm birch stone river cloud pine oak ash elm birch stone river cloud pine oak ash elm birch";
  assert.equal(
    sayLineHiddenByProse(runSay, `red blue green yellow purple orange silver ${farFillers}`),
    true,
  );
  assert.equal(sayLineHiddenByProse(runSay, `red blue green yellow purple orange ${farFillers}`), false);

  // Four-token line with content can hide through the window branch alone.
  assert.equal(
    sayLineHiddenByProse("open the green door", 'You say, "open the green door" to the guard.'),
    true,
  );

  // NPC-echo shape at the guard ceiling: 12 of 16 tokens match in order
  // (0.75 < 0.8) with a longest exact run of 6 (< 7), spoken by someone else.
  const echoSay =
    "copper harbor lantern bell anchor sail rope mast compass bridge tower gate stone river cloud pine";
  const echoProse =
    'She repeats your words slowly: "copper harbor lantern bell anchor sail oak pine rope mast compass bridge tower gate elm ash." The ferryman shakes his head and walks away along the pier.';
  assert.equal(sayLineHiddenByProse(echoSay, echoProse), false);
  const echoTurn = { kind: "act", action: { kind: "say", text: echoSay }, prose: echoProse };
  assert.equal(playerSayLine(echoTurn), `"${echoSay}"`);
  assert.equal(playerSayDialogueLine(echoTurn), `"${echoSay}"`);

  // Lines under four tokens never hide even when quoted verbatim.
  for (const shortSay of ["open the door", "yes", "no thank you", "the door"]) {
    const shortProse = `You say, "${shortSay}" clearly and loudly to everyone in the room.`;
    assert.equal(sayLineHiddenByProse(shortSay, shortProse), false, shortSay);
    const turn = { kind: "act", action: { kind: "say", text: shortSay }, prose: shortProse };
    assert.equal(playerSayLine(turn), `"${shortSay}"`);
    assert.equal(playerSayDialogueLine(turn), `"${shortSay}"`);
  }
});

test("Say hiding guards stopwords, token order, duplicates, and window slack width", () => {
  assert.equal(
    sayLineHiddenByProse("the of and to in a on it", "A sign reads the of and to in a on it on the wall."),
    false,
  );
  assert.equal(
    sayLineHiddenByProse("the of and to cat in a on at", "Note: the of and to cat in a on at. End."),
    false,
  );
  assert.equal(
    sayLineHiddenByProse(
      "the of and to in a on it is are was be",
      "Words: the of and to in a on it is are was be appear here.",
    ),
    false,
  );
  // Two content words are enough to clear the content guard when matched.
  assert.equal(
    sayLineHiddenByProse(
      "the and of to lantern bell on in",
      'The stone lintel reads "the and of to lantern bell on in" in faded paint.',
    ),
    true,
  );

  // In-order LCS, not bag-of-words overlap, and no double-counted duplicates.
  assert.equal(
    sayLineHiddenByProse(
      "lanterns broad stairs harbor captain ledgers",
      "ledgers captain harbor stairs broad lanterns",
    ),
    false,
  );
  assert.equal(
    sayLineHiddenByProse("alpha bravo charlie delta echo foxtrot", "delta echo foxtrot alpha bravo charlie"),
    false,
  );
  assert.equal(sayLineHiddenByProse("alpha alpha beta gamma", "alpha beta gamma alpha"), false);
  assert.equal(
    sayLineHiddenByProse("lantern lantern lantern lantern", "lantern appears once here today"),
    false,
  );

  // Window width is Say tokens + 2. Four of five matches meets 0.8 inclusively;
  // three of five does not and has no seven-token run.
  assert.equal(
    sayLineHiddenByProse("copper lantern brass compass north", "copper of the lantern brass compass north"),
    true,
  );
  assert.equal(
    sayLineHiddenByProse(
      "copper lantern brass compass north",
      "copper of the in lantern brass compass north",
    ),
    true,
  );
  assert.equal(
    sayLineHiddenByProse(
      "copper lantern brass compass north",
      "copper lantern oak pine brass ash elm compass north",
    ),
    false,
  );
});

test("Say hiding normalizes NFKC, case, and quotes and keeps accents distinct", () => {
  assert.equal(
    sayLineHiddenByProse(
      "“Captain, OPEN — the door… can’t! Ｃａｐｔａｉｎ’s?”",
      "She turns. “captain — open the door can t captain s,” she says.",
    ),
    true,
  );
  assert.equal(
    sayLineHiddenByProse("I can’t hear you in this room", "I can't hear you in this room,\" she says."),
    true,
  );
  // NFKC does not strip accents: cafe in prose does not stand in for café in Say.
  const accentSay = "north south east west café river mountain";
  assert.equal(
    sayLineHiddenByProse(accentSay, "north extra1 extra2 extra3 south east west extra4 cafe river mountain"),
    false,
  );
  assert.equal(
    sayLineHiddenByProse(accentSay, "north extra1 extra2 extra3 south east west extra4 café river mountain"),
    true,
  );
});

test("Say hiding enforces input character, Say token, and prose token bounds", () => {
  const phrase = "copper lantern brass compass silver anchor rope mast";

  // Say token bound: 120 tokens. A phrase after token 120 cannot match.
  const fillerTokens = Array.from({ length: 120 }, (_, index) => `token${index}`).join(" ");
  const phraseProse = `He says, "${phrase}" and waits.`;
  assert.equal(sayLineHiddenByProse(`${fillerTokens} ${phrase}`, phraseProse), false);
  assert.equal(sayLineHiddenByProse(`${phrase} ${fillerTokens}`, phraseProse), true);

  // Input character bound: 100,000 UTF-16 units. Non-token dots add characters
  // without adding Say tokens, so this exercises the character cap alone.
  const insideChars = `${".".repeat(99000)} ${phrase}`;
  const outsideChars = `${".".repeat(100020)} ${phrase}`;
  assert.ok(insideChars.length < 100000 && outsideChars.length > 100000);
  assert.equal(sayLineHiddenByProse(insideChars, phraseProse), true);
  assert.equal(sayLineHiddenByProse(outsideChars, phraseProse), false);

  // Prose token bound: 12,000 tokens. A phrase after prose token 12,000 cannot match.
  const prosePrefix = "river stone cloud pine ".repeat(3500);
  assert.equal(sayLineHiddenByProse(phrase, `${prosePrefix}${phrase}`), false);
  assert.equal(sayLineHiddenByProse(phrase, `${phrase} ${prosePrefix}`), true);

  // Malformed-ish runtime values and empty text fail safe to show.
  for (const [say, prose] of [
    ["", "some prose with words"],
    ["   !!! — “ ” ??? ", "some prose with words"],
    ["copper lantern brass compass", ""],
    [null, phrase],
    [undefined, phrase],
    [123, 456],
    [phrase, null],
    ["\uD800 lone surrogate words here now", "words here now \uDFFF"],
  ]) {
    assert.equal(typeof sayLineHiddenByProse(say, prose), "boolean");
  }
  assert.equal(sayLineHiddenByProse(null, phrase), false);
  assert.equal(sayLineHiddenByProse(phrase, null), false);
});

test("Say action line always shows; dialogue line follows prose coverage; no stored field", () => {
  const originalSay = "  Bring the copper lantern to the east jetty before the fog thickens, captain.  ";
  const trimmedSay = originalSay.trim();
  const coveringProse = `You speak into the wind: "*${trimmedSay}*" The jetty creaks underfoot.`;

  const baseDoc = turnFixtureWithNotices([]);
  const doc = {
    ...baseDoc,
    schemaVersion: SAVE_VERSION,
    rulesVersion: SAVE_VERSION,
    request: { kind: "act", action: { kind: "say", text: originalSay } },
    response: { ...baseDoc.response, prose: coveringProse },
  };
  assert.equal(SAVE_VERSION, 16);

  // TurnView carries existing action and prose fields; no new Turn field appears.
  const view = turnView(doc);
  assert.equal("sayCovered" in view, false);
  // The action line always shows the trimmed text, even when prose covers it.
  assert.equal(playerSayLine(view), `"${trimmedSay}"`);
  // The dialogue line hides when the prose covers the words.
  assert.equal(playerSayDialogueLine(view), null);
  assert.equal(view.action.text, originalSay);

  // The GM view adds no Say field and keeps its existing shape.
  const gmView = turnGmView(doc);
  assert.equal("sayCovered" in gmView, false);
  assert.equal("action" in gmView, false);

  // Uncovered prose shows both the action line and the dialogue line.
  const uncoveredDoc = {
    ...doc,
    response: { ...doc.response, prose: "The ferryman nods and unties the rope from the post." },
  };
  const uncoveredView = turnView(uncoveredDoc);
  assert.equal(playerSayLine(uncoveredView), `"${trimmedSay}"`);
  assert.equal(playerSayDialogueLine(uncoveredView), `"${trimmedSay}"`);

  // Paused-check card text helper keeps the Say text regardless of coverage.
  const pausedCardTurn = { ...view, checkAction: originalSay };
  assert.equal(playerSayLine(pausedCardTurn), `"${trimmedSay}"`);
  assert.equal(publicCheckActionText(pausedCardTurn), originalSay);

  // Non-Say actions and non-act Turn kinds never show a Say line.
  for (const candidate of [
    { ...view, kind: "roll" },
    { ...view, kind: "back_off" },
    { ...view, kind: "opening" },
    { ...view, kind: "correction" },
    { ...view, action: { kind: "do", text: trimmedSay } },
  ]) {
    assert.equal(playerSayLine(candidate), null);
    assert.equal(playerSayDialogueLine(candidate), null);
  }

  // Missing or non-string prose never hides a displayable Say line.
  for (const prose of [undefined, null, 42]) {
    const candidate = { kind: "act", action: { kind: "say", text: trimmedSay }, prose };
    assert.equal(playerSayLine(candidate), `"${trimmedSay}"`);
    assert.equal(playerSayDialogueLine(candidate), `"${trimmedSay}"`);
  }
});

test("Say dialogue line ignores speaker labels state in the pure decision", () => {
  // The pure decision reads only kind/action/prose: speaker-state fields on
  // the input never change it. Speaker-Off independence of the rendered line
  // and portrait is proven by the platform story and art flows (quoted Say
  // line with labels Off, byte-for-byte unlabelled DOM after speaker Off).
  const sayText = "Bring the copper lantern to the east jetty before the fog thickens, captain.";
  const uncovered = "The ferryman nods and unties the rope from the post.";
  const covered = `You speak into the wind: "${sayText}" The jetty creaks underfoot.`;
  const base = { kind: "act", action: { kind: "say", text: sayText } };
  const withSpeaker = {
    ...base,
    speakerConnectionId: "conn-speaker",
    speakerLabels: [{ q: 1, label: "You" }],
  };
  for (const candidate of [base, withSpeaker]) {
    assert.equal(playerSayDialogueLine({ ...candidate, prose: uncovered }), `"${sayText}"`);
    assert.equal(playerSayDialogueLine({ ...candidate, prose: covered }), null);
    assert.equal(playerSayLine({ ...candidate, prose: covered }), `"${sayText}"`);
  }
});

test("Ideas stay collapsed at three chips and off while a check is pending", () => {
  assert.equal(ideasControlVisible({ turnKind: "act", pendingCheckPresent: false }), true);
  assert.equal(ideasControlVisible({ turnKind: "act", pendingCheckPresent: true }), false);
  assert.equal(ideasControlVisible({ turnKind: "opening", pendingCheckPresent: false }), true);
  assert.equal(ideasControlVisible({ turnKind: "roll", pendingCheckPresent: false }), true);
  assert.equal(ideasControlVisible({ turnKind: "back_off", pendingCheckPresent: false }), true);
  assert.equal(ideasControlVisible({ turnKind: "correction", pendingCheckPresent: false }), false);
  assert.equal(
    ideasControlVisible({ turnKind: "act", pendingCheckPresent: false, storyEndChapterCard: true }),
    false,
  );
  assert.equal(
    ideasControlVisible({ turnKind: "act", pendingCheckPresent: false, storyEndChapterCard: false }),
    true,
  );

  const chips = ideaChips([
    { kind: "say", text: "Ask the ferryman." },
    { kind: "do", text: "Cross the bridge." },
    { kind: "say", text: "Wait." },
    { kind: "do", text: "Fourth chip." },
  ]);
  assert.equal(chips.length, 3);
  assert.deepEqual(chips[1], { kind: "do", text: "Cross the bridge." });
  assert.deepEqual(
    ideaChips([
      { kind: "try", text: "Leap." },
      { kind: "say", text: "   " },
    ]),
    [{ kind: "say", text: "Leap." }],
  );
});

test("records failure notices identify the record and point Correct at a populated surface", () => {
  const failure = { code: RECORDS_FAILURE_NOTICE_CODE, message: "Story saved." };
  assert.equal(
    recordsFailureNotice([failure, { code: "records_item_dropped", message: "Dropped." }]),
    failure,
  );
  assert.equal(recordsFailureNotice([{ code: "other", message: "Other." }]), null);
  assert.equal(recordsCorrectionTarget({ npcs: [{}], quests: [], facts: [] }), "people");
  assert.equal(recordsCorrectionTarget({ npcs: [], quests: [{}], facts: [{}] }), "quests");
  assert.equal(recordsCorrectionTarget({ npcs: [], quests: [], facts: [{}] }), "facts");
  assert.equal(recordsCorrectionTarget({ npcs: [], quests: [], facts: [] }), "people");
  assert.equal(recordsCorrectionTarget(null), "people");
});

test("Menu destinations route to the correct subviews", () => {
  // Menu rows in display order: History, Records, Campaign settings, Tavola
  // settings, All campaigns.
  assert.deepEqual(
    MENU_DESTINATIONS.map((entry) => entry.id),
    ["history", "records", "settings", "tavola-settings", "campaigns"],
  );
  assert.deepEqual(
    MENU_DESTINATIONS.map((entry) => entry.testId),
    ["menu-history", "menu-records", "menu-settings", "menu-tavola-settings", "menu-campaigns"],
  );
  // No Play row.
  assert.ok(!MENU_DESTINATIONS.some((entry) => entry.id === "play"));

  // History, Records, Campaign settings and Tavola settings open subviews;
  // All campaigns leaves.
  assert.deepEqual(subviewForMenuDestination("history"), { kind: "history" });
  assert.deepEqual(subviewForMenuDestination("records"), { kind: "records", section: "people" });
  assert.deepEqual(subviewForMenuDestination("settings"), { kind: "settings" });
  assert.deepEqual(subviewForMenuDestination("tavola-settings"), { kind: "tavola-settings" });
  assert.equal(subviewForMenuDestination("campaigns"), null);
});

test("Records sections and subview constants", () => {
  assert.deepEqual(
    RECORDS_SECTIONS.map((section) => section.id),
    ["people", "quests", "world", "facts"],
  );
  assert.deepEqual(PLAY_SUBVIEW_PLAY, { kind: "play" });
});

test("Play plan output exhaustion line shows only for an active durable flag", () => {
  const notice = planOutputExhaustedNotice({ planOutputExhausted: true });
  assert.deepEqual(notice, {
    code: PLAN_OUTPUT_EXHAUSTED_NOTICE_CODE,
    message:
      "The story director could not refresh: the model ran out of output. Try a different Plan model in Settings.",
  });
  assert.equal(notice.message, PLAN_OUTPUT_EXHAUSTED_NOTICE_MESSAGE);
  assert.equal(planOutputExhaustedNotice({ planOutputExhausted: false }), null);
  assert.equal(planOutputExhaustedNotice({}), null);
  assert.equal(planOutputExhaustedNotice(null), null);
});

test("composer drafts serialize, clamp, and parse invalid input", () => {
  const stored = parseStoredComposer(serializeComposerDraft({ kind: "do", text: "x".repeat(2500) }));
  assert.equal(stored?.kind, "do");
  assert.equal(stored?.text.length, 2000);
  assert.deepEqual(parseStoredComposer(serializeComposerDraft({ kind: "try", text: "Jump." })), {
    kind: "say",
    text: "Jump.",
  });
  assert.deepEqual(parseStoredComposer(serializeComposerDraft(emptyComposerDraft())), {
    kind: "say",
    text: "",
  });
  assert.equal(parseStoredComposer(null), null);
  assert.equal(parseStoredComposer("{"), null);
  assert.deepEqual(parseStoredComposer(JSON.stringify({ kind: "try", text: 3 })), {
    kind: "say",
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
  assert.equal(parseStoredActState(serializeActState(tryState)).action, null);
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
  assert.deepEqual(
    factKinds.map((entry) => entry.value),
    ["", "promise", "debt", "injury", "condition", "possession", "clue", "scene"],
  );
  assert.deepEqual(factKinds.at(-1), { value: "scene", label: "scene" });
  assert.equal(
    factKinds.some((entry) => entry.value === "promise"),
    true,
  );
  assert.equal(
    factKinds.some((entry) => entry.value === "revelation" || entry.value === "other"),
    false,
  );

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
  assert.equal(
    defaultPressureFields.some((descriptor) => descriptor.field === "nextMove"),
    false,
  );
  assert.deepEqual(
    pressureCorrectionBaseValues({
      name: "Rising Tide",
      sign: "Water spills",
      status: "active",
      goal: "Flood the quay",
      consequence: "The docks close",
    }),
    {
      name: "Rising Tide",
      sign: "Water spills",
      status: "active",
      goal: "Flood the quay",
      consequence: "The docks close",
    },
  );

  const npcFields = correctionFields("npc");
  const knownField = npcFields.find((descriptor) => descriptor.field === "knownToPlayer");
  assert.equal(knownField?.label, "Player knows the name");
  assert.equal(knownField?.control, "select");
  assert.equal(knownField?.optionSource, "yesNo");
});

test("People mark unknown NPC names and correction edits knownToPlayer as Yes or No", () => {
  assert.equal(
    npcPeopleName({ name: "Cloaked figure", knownToPlayer: false }),
    "Cloaked figure (name not known)",
  );
  assert.equal(npcPeopleName({ name: "Odile", knownToPlayer: true }), "Odile");
  assert.equal(
    npcDisplayLabel({ id: "npc:1", name: "Guildhall clerk", knownToPlayer: false }),
    "Guildhall clerk (name not known)",
  );
  assert.equal(npcDisplayLabel({ id: "npc:2", name: "Odile", knownToPlayer: true }), "Odile");
  const base = {
    name: "Cloaked figure",
    knownToPlayer: "false",
    role: "",
    summary: "",
    appearance: "",
    speech: "",
    status: "Calm",
  };
  assert.deepEqual(buildCorrectionEdit("npc", "npc:1", base, { ...base, knownToPlayer: "true" }), {
    kind: "npc",
    id: "npc:1",
    changes: { knownToPlayer: true },
  });
  assert.deepEqual(
    buildCorrectionEdit(
      "npc",
      "npc:1",
      { ...base, knownToPlayer: "true" },
      { ...base, knownToPlayer: "false" },
    ),
    { kind: "npc", id: "npc:1", changes: { knownToPlayer: false } },
  );
  assert.equal(buildCorrectionEdit("npc", "npc:1", base, { ...base }), null);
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
  const pendingLine = turnMoveLine(
    { pressureId: "pressure:1", delivery: 2, outcome: "deferred", text: "HIDDEN_DEFERRED_TEXT" },
    pressures,
  );
  assert.equal(pendingLine, "A world move is pending (delivery 2 of 2)");
  assert.equal(pendingLine.includes("HIDDEN_DEFERRED_TEXT"), false);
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
  assert.match(pending.message, /Resolve the pending check before playing another action\./);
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

  const backOffBlocked = mapApiError(409, { error: "back_off_not_allowed" });
  assert.equal(backOffBlocked.kind, "back_off_not_allowed");
  assert.equal(backOffBlocked.message, "This check cannot be avoided. Roll to resolve it.");
  const blockedDecision = decideActStartError(backOffBlocked);
  assert.equal(blockedDecision.action, "head_conflict");
  assert.equal(blockedDecision.message, "This check cannot be avoided. Roll to resolve it.");
  assert.equal(blockedDecision.clearStored, true);
  assert.equal(blockedDecision.freshRequestId, true);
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

test("the check panel shows two d20 rows, whole percentages, target, and natural note", () => {
  const rows = publicCheckRows({
    percent: { success: 50, miss: 50 },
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
      key: "miss",
      label: "Miss",
      percent: 50,
      percentText: "50%",
      detail: "",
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
  assert.equal(checkBandLabel("critical_success"), "Critical success");
  assert.equal(checkBandLabel("success"), "Success");
  assert.equal(checkBandLabel("miss"), "Miss");
  assert.equal(checkBandLabel("critical_miss"), "Critical miss");
  assert.equal(checkTierLabel("routine"), "Routine");
  assert.equal(checkTierLabel("easy"), "Easy");
  assert.equal(checkTierLabel("risky"), "Risky");
  assert.equal(checkTierLabel("hard"), "Hard");
  assert.equal(checkTierLabel("desperate"), "Desperate");
  assert.equal(checkTierLabel("legendary"), null);
  assert.equal(checkTierLabel(null), null);
  assert.equal(CHECK_NATURAL_LINE, "A natural 20 is a critical success. A natural 1 is a critical miss.");
  assert.equal(CHECK_NATURAL_LINE.length, 67);
  assert.equal(checkTargetText("risky"), "d20, needs 11+");
  assert.equal(checkTargetText(null), null);
  assert.equal(
    checkEdgeShiftLine("risky", { label: "charm", kind: "strength" }),
    "From Risky, eased by charm",
  );
  assert.equal(
    checkEdgeShiftLine("easy", { label: "brawling", kind: "weakness" }),
    "From Easy, hardened by brawling",
  );
  assert.equal(checkEdgeShiftLine("routine", { label: "charm", kind: "strength" }), null);
  assert.equal(checkEdgeShiftLine("desperate", { label: "brawling", kind: "weakness" }), null);
  assert.equal(checkEdgeShiftLine("risky", null), null);
  assert.equal(
    rollLineText({
      tier: "routine",
      edge: { label: "charm", kind: "strength" },
      dice: [10],
      total: 10,
      band: "success",
    }),
    "Routine roll (charm): 10 on d20 (needs 3+) — Success",
  );
  assert.equal(
    rollLineText({
      tier: "desperate",
      edge: { label: "brawling", kind: "weakness" },
      dice: [10],
      total: 10,
      band: "miss",
    }),
    "Desperate roll (weak: brawling): 10 on d20 (needs 17+) — Miss",
  );
  assert.equal(playerTraitsLine(null), "Strengths: not set");
  assert.equal(
    playerTraitsLine({ strengths: ["charm", "stealth", "trickery"], weakness: "brawling" }),
    "Strengths: charm, stealth, trickery. Weakness: brawling",
  );
  const traitPatch = buildSettingsTraitsPatch({ traits: null }, "charm, stealth, trickery", "brawling", 4);
  assert.deepEqual(traitPatch, {
    expectedRevision: 4,
    traits: { strengths: ["charm", "stealth", "trickery"], weakness: "brawling" },
  });
  assert.equal(
    buildSettingsTraitsPatch({ traits: traitPatch.traits }, "charm, stealth, trickery", "brawling", 4),
    null,
  );
  assert.deepEqual(parseSettingsTraitsInput("", "  "), null);
  assert.deepEqual(traitsToSettingsInput({ strengths: ["charm"], weakness: null }), {
    strengths: "charm",
    weakness: "",
  });
  const syncedOpening = settingsTraitsFormSync(settingsTraitsFormFromStored(null), {
    strengths: ["charm"],
    weakness: null,
  });
  assert.equal(syncedOpening.strengths, "charm");
  assert.equal(syncedOpening.weakness, "");
  const weaknessEdit = settingsTraitsFormEdit(syncedOpening, "weakness", "brawling");
  assert.deepEqual(
    buildSettingsTraitsPatch(
      { traits: { strengths: ["charm"], weakness: null } },
      weaknessEdit.strengths,
      weaknessEdit.weakness,
      5,
    ),
    { expectedRevision: 5, traits: { strengths: ["charm"], weakness: "brawling" } },
  );
  const dirtyDraft = settingsTraitsFormEdit(settingsTraitsFormFromStored(null), "weakness", "brawling");
  const syncedDirty = settingsTraitsFormSync(dirtyDraft, { strengths: ["charm"], weakness: null });
  assert.equal(syncedDirty.strengths, "charm");
  assert.equal(syncedDirty.weakness, "brawling");
  const dirtyStrengthDraft = settingsTraitsFormSync(
    settingsTraitsFormEdit(
      settingsTraitsFormFromStored({ strengths: ["charm"], weakness: null }),
      "strengths",
      "swift",
    ),
    { strengths: ["charm", "stealth"], weakness: "brawling" },
  );
  assert.equal(dirtyStrengthDraft.strengths, "swift");
  assert.equal(dirtyStrengthDraft.weakness, "brawling");
  assert.equal(
    rollLineText({
      tier: "risky",
      edge: null,
      dice: [17],
      total: 17,
      band: "success",
    }),
    "Risky roll: 17 on d20 (needs 11+) — Success",
  );
  assert.equal(
    rollLineText({
      tier: "easy",
      edge: null,
      dice: [20],
      total: 20,
      band: "critical_success",
    }),
    "Easy roll: natural 20 on d20 (needs 6+) — Critical success",
  );
  assert.equal(
    rollLineText({
      tier: "easy",
      edge: null,
      dice: [1],
      total: 1,
      band: "critical_miss",
    }),
    "Easy roll: natural 1 on d20 (needs 6+) — Critical miss",
  );
  assert.equal(
    rollLineText({ tier: null, edge: null, dice: [17], total: 17, band: "success" }),
    "Roll: 17 on d20 — Success",
  );
  assert.equal(
    rollLineText({
      tier: "easy",
      edge: { label: "charm", kind: "strength" },
      dice: [14],
      total: 14,
      band: "success",
    }),
    "Easy roll (charm): 14 on d20 (needs 6+) — Success",
  );
  assert.equal(
    rollLineText({
      tier: "risky",
      edge: { label: "brawling", kind: "weakness" },
      dice: [12],
      total: 12,
      band: "success",
    }),
    "Risky roll (weak: brawling): 12 on d20 (needs 11+) — Success",
  );
  assert.equal(pendingCheckBackOffAllowed({ backOff: "allowed" }), true);
  assert.equal(pendingCheckBackOffAllowed({ backOff: "none" }), false);
  assert.equal(pendingCheckBackOffAllowed(null), true);
  assert.equal(
    pendingCheckBackOffNotice({ backOff: "none", onBackOff: "Ignored." }),
    "No backing off: this is already happening.",
  );
  assert.equal(
    pendingCheckBackOffNotice({ backOff: "allowed", onBackOff: "The fence keeps your deposit." }),
    "Backing off: The fence keeps your deposit.",
  );
  assert.equal(pendingCheckBackOffNotice({ backOff: "allowed" }), null);
  assert.equal(pendingCheckBackOffNotice({ backOff: "allowed", onBackOff: "   " }), null);
  assert.equal(
    publicCheckActionText({ action: { kind: "do", text: "Try the river gate." } }),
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

test("publicCheckRows never shows the onMiss text before a roll on any surface", () => {
  // Pending Play check panel: onMiss stays out of every row detail.
  const pendingRows = publicCheckRows({
    percent: { success: 50, miss: 50 },
    onMiss: "The guard hears you and raises the alarm.",
  });
  for (const row of pendingRows) {
    assert.equal(row.detail, "", `pending ${row.key} row has no detail`);
  }
  assert.equal(pendingRows.length, 2, "two rows");
  assert.equal(pendingRows[0].percentText, "50%", "success chance kept");
  assert.equal(pendingRows[1].percentText, "50%", "miss chance kept");

  // History check section: same function, same guarantee.
  const historyRows = publicCheckRows({
    percent: { success: 75, miss: 25 },
    onMiss: "SENTINEL_MISS_TEXT_MUST_NOT_APPEAR",
  });
  const serialized = JSON.stringify(historyRows);
  assert.equal(
    serialized.includes("SENTINEL_MISS_TEXT_MUST_NOT_APPEAR"),
    false,
    "onMiss sentinel absent from serialized rows",
  );
  assert.equal(historyRows[1].percentText, "25%", "miss chance kept in history");

  // No onMiss at all: rows still render with empty detail.
  const noOnMissRows = publicCheckRows({ percent: { success: 90, miss: 10 } });
  assert.equal(noOnMissRows[1].detail, "", "no onMiss means empty detail");
  assert.equal(noOnMissRows[1].percentText, "10%", "miss chance kept without onMiss");

  // Non-string onMiss is ignored.
  const badOnMissRows = publicCheckRows({
    percent: { success: 50, miss: 50 },
    onMiss: 42,
  });
  assert.equal(badOnMissRows[1].detail, "", "non-string onMiss ignored");
});

test("strength bonus roll lines show the base tier, bonus, equation, and base target", () => {
  // Risky base eased to Easy by stealth: bonus +5, base target 11.
  assert.equal(
    rollLineText({
      tier: "easy",
      baseTier: "risky",
      edge: { label: "stealth", kind: "strength" },
      dice: [9],
      total: 9,
      band: "success",
    }),
    "Risky roll, stealth +5: 9 + 5 = 14 (needs 11+) — Success",
  );
  // Easy base eased to Routine by charm: bonus +3, base target 6.
  assert.equal(
    rollLineText({
      tier: "routine",
      baseTier: "easy",
      edge: { label: "charm", kind: "strength" },
      dice: [4],
      total: 4,
      band: "success",
    }),
    "Easy roll, charm +3: 4 + 3 = 7 (needs 6+) — Success",
  );
  // Hard base eased to Risky: bonus +3, base target 14.
  assert.equal(
    rollLineText({
      tier: "risky",
      baseTier: "hard",
      edge: { label: "stealth", kind: "strength" },
      dice: [12],
      total: 12,
      band: "success",
    }),
    "Hard roll, stealth +3: 12 + 3 = 15 (needs 14+) — Success",
  );
  // Natural 1 with strength: no modified sum.
  assert.equal(
    rollLineText({
      tier: "easy",
      baseTier: "risky",
      edge: { label: "stealth", kind: "strength" },
      dice: [1],
      total: 1,
      band: "critical_miss",
    }),
    "Risky roll, stealth +5: natural 1 on d20 — Critical miss",
  );
  // Natural 20 with strength: no modified sum.
  assert.equal(
    rollLineText({
      tier: "routine",
      baseTier: "easy",
      edge: { label: "charm", kind: "strength" },
      dice: [20],
      total: 20,
      band: "critical_success",
    }),
    "Easy roll, charm +3: natural 20 on d20 — Critical success",
  );
});

test("weakness roll lines show the final tier, penalty, and raw-die target", () => {
  // Easy base hardened to Risky by brawling: penalty -5, raw-die target 11.
  assert.equal(
    rollLineText({
      tier: "risky",
      baseTier: "easy",
      edge: { label: "brawling", kind: "weakness" },
      dice: [8],
      total: 8,
      band: "miss",
    }),
    "Risky roll, weak: brawling −5: 8 on d20 (needs 11+) — Miss",
  );
  // Risky base hardened to Hard: penalty -3, raw-die target 14.
  assert.equal(
    rollLineText({
      tier: "hard",
      baseTier: "risky",
      edge: { label: "brawling", kind: "weakness" },
      dice: [15],
      total: 15,
      band: "success",
    }),
    "Hard roll, weak: brawling −3: 15 on d20 (needs 14+) — Success",
  );
  // Natural 1 with weakness: no modified sum.
  assert.equal(
    rollLineText({
      tier: "risky",
      baseTier: "easy",
      edge: { label: "brawling", kind: "weakness" },
      dice: [1],
      total: 1,
      band: "critical_miss",
    }),
    "Risky roll, weak: brawling −5: natural 1 on d20 — Critical miss",
  );
});

test("zero-shift and no-edge roll lines stay byte-identical", () => {
  // Routine with strength clamps to Routine: bonus 0, current format.
  assert.equal(
    rollLineText({
      tier: "routine",
      baseTier: "routine",
      edge: { label: "charm", kind: "strength" },
      dice: [10],
      total: 10,
      band: "success",
    }),
    "Routine roll (charm): 10 on d20 (needs 3+) — Success",
  );
  // Desperate with weakness clamps to Desperate: bonus 0, current format.
  assert.equal(
    rollLineText({
      tier: "desperate",
      baseTier: "desperate",
      edge: { label: "brawling", kind: "weakness" },
      dice: [10],
      total: 10,
      band: "miss",
    }),
    "Desperate roll (weak: brawling): 10 on d20 (needs 17+) — Miss",
  );
  // No edge at all: current format unchanged.
  assert.equal(
    rollLineText({
      tier: "risky",
      baseTier: "risky",
      edge: null,
      dice: [17],
      total: 17,
      band: "success",
    }),
    "Risky roll: 17 on d20 (needs 11+) — Success",
  );
  // No baseTier provided: current format unchanged.
  assert.equal(
    rollLineText({
      tier: "easy",
      edge: { label: "charm", kind: "strength" },
      dice: [14],
      total: 14,
      band: "success",
    }),
    "Easy roll (charm): 14 on d20 (needs 6+) — Success",
  );
});

test("checkTargetText shows the bonus equation for strength pending checks", () => {
  // Strength: d20 + bonus label, needs base target.
  assert.equal(
    checkTargetText("risky", "hard", { label: "stealth", kind: "strength" }),
    "d20 + 3 stealth, needs 14+",
  );
  assert.equal(
    checkTargetText("easy", "risky", { label: "stealth", kind: "strength" }),
    "d20 + 5 stealth, needs 11+",
  );
  // Weakness: raw-die target, same as no-edge format.
  assert.equal(checkTargetText("risky", "easy", { label: "brawling", kind: "weakness" }), "d20, needs 11+");
  // Zero shift: current format.
  assert.equal(checkTargetText("routine", "routine", { label: "charm", kind: "strength" }), "d20, needs 3+");
  // No edge: current format.
  assert.equal(checkTargetText("risky", "risky", null), "d20, needs 11+");
  assert.equal(checkTargetText("risky"), "d20, needs 11+");
  assert.equal(checkTargetText(null), null);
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
  assert.equal(isResolvingAction({ kind: "do", text: "Jump." }), false);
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
    roll: { dice: [9], total: 9, band: "miss" },
    backOff: null,
  });
  assert.deepEqual(revealed, {
    kind: "roll",
    roll: {
      dice: [9],
      diceText: "9",
      total: 9,
      band: "miss",
      bandLabel: "Miss",
      bonus: 0,
      bonusText: null,
      totalLabel: "Total",
      displayTotalText: "9",
    },
  });
  assert.equal(
    turnResolutionDisplay({
      kind: "roll",
      roll: { dice: [20], total: 20, band: "critical_success" },
      backOff: null,
    })?.roll.bandLabel,
    "Critical success",
  );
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
  const instantAct = turnResolutionDisplay({
    kind: "act",
    roll: { dice: [4, 3, 5], total: 12, band: "success" },
    backOff: null,
  });
  assert.deepEqual(instantAct, {
    kind: "roll",
    roll: {
      dice: [4, 3, 5],
      diceText: "4, 3, 5",
      total: 12,
      band: "success",
      bandLabel: "Success",
      bonus: 0,
      bonusText: null,
      totalLabel: "Total",
      displayTotalText: "12",
    },
  });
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

  assert.equal(BACKUP_ZIP_BODY_MAX_BYTES, 257 * 1024 * 1024);
  assert.equal(
    backupZipFileName("Flooded City", "2026-12-15T23:00:00.000Z"),
    "tavola-flooded-city-2026-12-15.zip",
  );
  assert.equal(isZipBackupFile("backup.zip", ""), true);
  assert.equal(isZipBackupFile("BACKUP.ZIP", ""), true);
  assert.equal(isZipBackupFile("backup.json", "application/zip"), true);
  assert.equal(isZipBackupFile("backup.json", "application/x-zip-compressed"), true);
  assert.equal(isZipBackupFile("backup.json", "application/json"), false);
  assert.equal(isZipBackupFile("backup.json", ""), false);
  assert.equal(isZipBackupFile(null, null), false);
  assert.equal(validateBackupFileSize(BACKUP_ZIP_BODY_MAX_BYTES, BACKUP_ZIP_BODY_MAX_BYTES), null);
  assert.match(
    validateBackupFileSize(BACKUP_ZIP_BODY_MAX_BYTES + 1, BACKUP_ZIP_BODY_MAX_BYTES),
    /too large.*257 MiB/,
  );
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

  // ZIP flows normalize against the ZIP body cap, not the JSON backup cap.
  const zipNormalized = normalizeBackupError(hostTooLarge, BACKUP_ZIP_BODY_MAX_BYTES);
  assert.equal(zipNormalized.kind, "backup_too_large");
  assert.match(zipNormalized.message, /size limit is 257 MiB/);
  const zipImportNormalized = mapImportBackupError(hostTooLarge, BACKUP_ZIP_BODY_MAX_BYTES);
  assert.equal(zipImportNormalized.kind, "backup_too_large");
  assert.match(zipImportNormalized.message, /size limit is 257 MiB/);
  const zipExportTooLarge = mapApiError(413, {
    error: "backup_too_large",
    maxBytes: BACKUP_ZIP_BODY_MAX_BYTES,
  });
  assert.equal(zipExportTooLarge.kind, "backup_too_large");
  assert.match(zipExportTooLarge.message, /size limit is 257 MiB/);
  assert.ok(!zipExportTooLarge.message.includes("export"), "the message fits export and import");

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

function guidedProposalFixture(overrides = {}) {
  const character = (name) => ({
    name,
    description: `${name} keeps a careful watch on the harbor.`,
    hook: `${name} owes a debt to the lock guild.`,
    drive: `${name} protects the lower streets.`,
  });
  return {
    fields: { title: "Flooded City", premise: "A river city floods.", tone: "hopeful mystery" },
    characters: [character("Mira"), character("Tomas"), character("Sela"), character("Nico")],
    yourHook: "Keep the ferry afloat.",
    questions: [
      { text: "What matters most?", options: ["Protect others.", "Seek the truth.", "Keep a secret."] },
      { text: "What do you hide?", options: ["A debt.", "A fear.", "A promise."] },
    ],
    ...overrides,
  };
}

function pitchPartsFixture(overrides = {}) {
  return {
    start: "The fogbound harbor wakes under a dark lantern tower.",
    hook: "The tower light failed at midnight.",
    play: "A tense harbor mystery of clues and tides.",
    directions: ["Follow the warden's lantern to the stair.", "Trace the red lamp under the quay."],
    ...overrides,
  };
}

test("shared setup state moves through Guided, Edit setup, review, and saved pitch", () => {
  let scratch = initialSetupScratch();
  assert.equal(scratch.stage, "edit");
  assert.equal(setupScratchStorageKey(null), "tavola:v1:setup:new");
  assert.equal(setupScratchStorageKey(CAMPAIGN_ID), `tavola:v1:setup:${CAMPAIGN_ID}`);
  assert.deepEqual(setupStartIntent(scratch), { action: "pitch_job" });

  scratch = { ...scratch, request: "A hopeful harbor mystery." };
  scratch = setupScratchStartGuided(scratch, "propose", "job-guided-1");
  assert.equal(scratch.stage, "guided");
  assert.equal(scratch.guidedJobId, "job-guided-1");
  assert.equal(scratch.guidedJobMode, "propose");

  const parsed = parseGuidedJobProposal(guidedProposalFixture(), ["Ignored optional field."]);
  assert.ok(parsed);
  scratch = setupScratchGuidedResult(scratch, parsed);
  assert.equal(scratch.guidedJobId, null);
  assert.equal(scratch.proposal.characters.length, 4);
  assert.equal(scratch.proposal.questions.length, 2);
  assert.equal(scratch.selection, null);
  assert.deepEqual(scratch.answers, []);

  scratch = setupScratchSetSelection(scratch, { characterIndex: 1 });
  assert.deepEqual(scratch.selection, { characterIndex: 1 });
  scratch = setupScratchSetAnswer(scratch, 0, "Protect others.");
  scratch = setupScratchSetAnswer(scratch, 1, "A promise.");
  assert.deepEqual(scratch.answers, ["Protect others.", "A promise."]);
  const refine = buildGuidedSetupInput({
    connectionId: "conn-1",
    mode: "refine",
    fields: fullFields(),
    request: scratch.request,
    proposal: scratch.proposal,
    selection: scratch.selection,
    answers: scratch.answers,
    feedback: "Make it stranger.",
  });
  assert.ok(refine);
  assert.deepEqual(refine.answers, ["Protect others.", "A promise."]);
  assert.equal(refine.feedback, "Make it stranger.");

  const pitch = buildPitchSetupInput({
    connectionId: "conn-1",
    planConnectionId: "conn-planning",
    fields: fullFields(),
    proposal: scratch.proposal,
    selection: scratch.selection,
    answers: scratch.answers,
    previousPitch: null,
    feedback: "",
  });
  assert.ok(pitch);
  assert.equal(pitch.planConnectionId, "conn-planning");
  assert.equal(pitch.chosenCharacter?.name, "Tomas");
  assert.equal(pitch.drivesLine, "Drives: Tomas protects the lower streets.; Protect others.; A promise.");
  assert.equal(pitch.previousPitch, undefined);

  scratch = setupScratchGuidedFailure({ ...scratch, guidedJobId: "job-guided-2", guidedJobMode: "refine" });
  assert.equal(scratch.guidedJobId, null);
  assert.equal(scratch.guidedJobMode, "refine");
  assert.ok(scratch.proposal);

  scratch = setupScratchAfterConfirm(scratch);
  assert.equal(scratch.stage, "edit");
  assert.ok(scratch.proposal, "Confirm keeps the proposal for later review");
});

test("unsaved pitch proposals go stale on field edits and never start silently", () => {
  const proposal = parsePitchJobResult(pitchPartsFixture());
  assert.ok(proposal);
  assert.equal(proposal.rendered, renderPitch(pitchPartsFixture()));
  let scratch = initialSetupScratch();
  scratch = setupScratchStartPitchJob(scratch, "job-pitch-1", { previousPitch: null, feedback: "" });
  assert.equal(scratch.stage, "review");
  scratch = setupScratchPitchResult(scratch, proposal);
  assert.equal(scratch.pitchStale, false);
  assert.equal(scratch.pitchJobId, null);
  assert.equal(scratch.pitchAttempt, null);

  assert.deepEqual(setupStartIntent(scratch), { action: "review_proposal", stale: false });
  scratch = markPitchStaleOnFieldEdit(scratch);
  assert.equal(scratch.pitchStale, true);
  assert.deepEqual(setupStartIntent(scratch), { action: "review_proposal", stale: true });
  assert.equal(
    setupStartIntent({ ...scratch, pitchDraft: "My own pitch." }).action,
    "typed_pitch",
    "a typed pitch starts as written",
  );
  const typed = setupStartIntent({ ...scratch, pitchDraft: "My own pitch." });
  assert.equal(typed.pitch, "My own pitch.");

  const fresh = initialSetupScratch();
  assert.equal(markPitchStaleOnFieldEdit(fresh), fresh, "no proposal means no stale marker");

  // A failed New pitch keeps the previous valid proposal and Retry input.
  scratch = setupScratchStartPitchJob(scratch, "job-pitch-2", {
    previousPitch: proposal.rendered,
    feedback: "More mystery.",
  });
  scratch = setupScratchPitchFailure(scratch);
  assert.equal(scratch.pitchJobId, null);
  assert.equal(scratch.pitchProposal.rendered, proposal.rendered);
  assert.deepEqual(scratch.pitchAttempt, { previousPitch: proposal.rendered, feedback: "More mystery." });

  // Save without starting stores the exact reviewed pitch and clears the proposal.
  const saved = setupScratchPitchSaved(scratch, proposal.rendered);
  assert.equal(saved.stage, "edit");
  assert.equal(saved.pitchDraft, proposal.rendered);
  assert.equal(saved.pitchOrigin, "saved");
  assert.equal(saved.pitchProposal, null);
  assert.equal(saved.pitchStale, false);
  assert.equal(saved.pitchAttempt, null);
  assert.deepEqual(setupStartIntent(saved), { action: "typed_pitch", pitch: proposal.rendered });

  // A fresh proposal clears the stale flag and keeps the exact rendered plain text.
  const alt = parsePitchJobResult(pitchPartsFixture({ start: "A brighter harbor wakes." }));
  assert.ok(alt);
  const next = setupScratchPitchResult({ ...scratch, pitchStale: true }, alt);
  assert.equal(next.pitchStale, false);
  assert.equal(
    next.pitchProposal.rendered,
    renderPitch(pitchPartsFixture({ start: "A brighter harbor wakes." })),
  );

  const restored = parseStoredSetupScratch(serializeSetupScratch({ ...next, pitchStale: true }));
  assert.equal(restored.pitchProposal?.rendered, next.pitchProposal.rendered);
  assert.equal(restored.pitchStale, true);
  assert.equal(
    restored.pitchProposal.rendered,
    renderPitch(pitchPartsFixture({ start: "A brighter harbor wakes." })),
  );
});

test("pitch start error shows in Edit setup and only once in Review", () => {
  assert.equal(pitchErrorPlacement("edit", false), "none");
  assert.equal(pitchErrorPlacement("review", false), "none");
  assert.equal(pitchErrorPlacement("edit", true), "edit");
  assert.equal(pitchErrorPlacement("guided", true), "edit");
  assert.equal(pitchErrorPlacement("review", true), "review");
});

test("pitch origin labels keep typed pitches player-authored and use neutral wording after save or unknown load", () => {
  const player = pitchDraftLabel("player");
  assert.equal(player.testId, "setup-pitch-authored");
  assert.match(player.text, /^Player-authored pitch\./u);
  for (const origin of ["saved", "unknown"]) {
    const label = pitchDraftLabel(origin);
    assert.equal(label.testId, "setup-pitch-saved");
    assert.match(label.text, /^Saved Story pitch\./u);
    assert.equal(label.text.includes("Player-authored"), false);
  }

  let scratch = initialSetupScratch();
  assert.equal(scratch.pitchOrigin, "unknown");
  assert.equal(pitchDraftLabel(scratch.pitchOrigin).testId, "setup-pitch-saved");
  scratch = setupScratchSetPitchDraft(scratch, "A typed pitch.");
  assert.equal(scratch.pitchOrigin, "player");
  assert.equal(pitchDraftLabel(scratch.pitchOrigin).testId, "setup-pitch-authored");

  const reviewed = parsePitchJobResult(pitchPartsFixture());
  assert.ok(reviewed);
  const saved = setupScratchPitchSaved(scratch, reviewed.rendered);
  assert.equal(saved.pitchOrigin, "saved");
  assert.equal(saved.pitchDraft, reviewed.rendered);
  assert.equal(saved.pitchProposal, null);
  assert.equal(pitchDraftLabel(saved.pitchOrigin).testId, "setup-pitch-saved");

  const restored = parseStoredSetupScratch(serializeSetupScratch(saved));
  assert.equal(restored.pitchOrigin, "saved");
  assert.equal(restored.pitchDraft, reviewed.rendered);
  assert.match(pitchDraftLabel(restored.pitchOrigin).text, /^Saved Story pitch\./u);

  const legacy = parseStoredSetupScratch(JSON.stringify({ stage: "edit", pitchDraft: "Loaded pitch." }));
  assert.equal(legacy.pitchOrigin, "unknown");
  assert.match(pitchDraftLabel(legacy.pitchOrigin).text, /^Saved Story pitch\./u);
  const invalid = parseStoredSetupScratch(
    JSON.stringify({ stage: "edit", pitchDraft: "Loaded pitch.", pitchOrigin: "generated" }),
  );
  assert.equal(invalid.pitchOrigin, "unknown");

  const typedAfterSave = setupScratchSetPitchDraft(saved, "A changed pitch.");
  assert.equal(typedAfterSave.pitchOrigin, "player");
  assert.equal(pitchDraftLabel(typedAfterSave.pitchOrigin).testId, "setup-pitch-authored");
});

test("Guided proposal salvage keeps three to four characters and two to three questions", () => {
  const extraCharacter = {
    name: "Extra",
    description: "Too many characters.",
    hook: "Hook.",
    drive: "Drive.",
  };
  const brokenCharacter = { name: "", description: "Broken.", hook: "Hook.", drive: "Drive." };
  const extraQuestion = { text: "Extra question?", options: ["A", "B", "C"] };
  const brokenQuestion = { text: "Broken question?", options: ["A", "B"] };
  const raw = guidedProposalFixture({
    characters: [...guidedProposalFixture().characters, extraCharacter, brokenCharacter],
    questions: [...guidedProposalFixture().questions, extraQuestion, brokenQuestion],
  });
  const parsed = parseGuidedJobProposal(raw);
  assert.ok(parsed);
  assert.equal(parsed.proposal.characters.length, 4, "at most four characters stay");
  assert.equal(parsed.proposal.questions.length, 3, "at most three questions stay");
  assert.ok(
    parsed.warnings.some((entry) => /character/u.test(entry)),
    "extra and invalid characters warn",
  );
  assert.ok(
    parsed.warnings.some((entry) => /question/u.test(entry)),
    "extra and invalid questions warn",
  );
  assert.ok(parsed.warnings.length <= 10, "warnings stay bounded");

  const twoCharacters = guidedProposalFixture({
    characters: guidedProposalFixture().characters.slice(0, 2),
  });
  assert.equal(parseGuidedJobProposal(twoCharacters), null, "fewer than three characters is a failure");

  const oneQuestion = guidedProposalFixture({ questions: guidedProposalFixture().questions.slice(0, 1) });
  assert.equal(parseGuidedJobProposal(oneQuestion), null, "fewer than two questions is a failure");

  const stripped = parseGuidedJobProposal({
    ...guidedProposalFixture(),
    contentBoundaries: "NOT_ALLOWED",
    pitch: "NOT_ALLOWED",
  });
  assert.ok(stripped);
  assert.equal(stripped.proposal.contentBoundaries, undefined);
  assert.equal(stripped.proposal.pitch, undefined);
});

test("setup scratch storage and job resume stay bounded and keep the latest job ids", () => {
  let scratch = initialSetupScratch();
  scratch = { ...scratch, stage: "guided", request: "r".repeat(2600), guidedFeedback: "f".repeat(2600) };
  scratch = { ...scratch, pitchFeedback: "p".repeat(2600), pitchDraft: "s".repeat(2500) };
  const proposal = parseGuidedJobProposal(guidedProposalFixture());
  assert.ok(proposal);
  scratch = {
    ...scratch,
    stage: "guided",
    proposal: proposal.proposal,
    selection: { keepMine: true },
    guidedJobId: null,
    guidedJobMode: null,
  };
  scratch = setupScratchSetAnswer(scratch, 0, "a".repeat(300));
  scratch = setupScratchSetAnswer(scratch, 1, "b".repeat(300));
  scratch = setupScratchSetAnswer(scratch, 2, "c".repeat(300));
  const pitch = parsePitchJobResult(pitchPartsFixture());
  assert.ok(pitch);
  scratch = setupScratchStartPitchJob(scratch, "job-pitch-9", {
    previousPitch: "x".repeat(2500),
    feedback: "y".repeat(2600),
  });
  scratch = setupScratchPitchResult(scratch, pitch);

  const stored = serializeSetupScratch(scratch);
  const parsed = parseStoredSetupScratch(stored);
  assert.equal(parsed.stage, "review");
  assert.ok(parsed.request.length <= 2000, "request is bounded");
  assert.ok(parsed.guidedFeedback.length <= 2000, "guided feedback is bounded");
  assert.ok(parsed.pitchFeedback.length <= 2000, "pitch feedback is bounded");
  assert.ok(parsed.pitchDraft.length <= 2000, "typed pitch draft is bounded");
  assert.ok(
    parsed.pitchAttempt === null ||
      parsed.pitchAttempt.previousPitch === null ||
      parsed.pitchAttempt.previousPitch.length <= 2000,
    "previous pitch is bounded",
  );
  assert.equal(parsed.answers.length, 2);
  assert.ok(
    parsed.answers.every((answer) => answer.length <= 200),
    "answers are bounded",
  );
  assert.equal(parsed.proposal.characters.length, 4);
  assert.equal(parsed.pitchProposal.rendered, pitch.rendered);
  assert.equal(parsed.guidedJobId, null, "the completed Guided job id is cleared");
  assert.equal(parsed.pitchJobId, null, "the completed Pitch job id is cleared");

  let jobs = initialSetupScratch();
  assert.deepEqual(decideSetupJobResume(jobs), { action: "none" });
  jobs = setupScratchStartGuided(jobs, "propose", "job-guided-7");
  assert.deepEqual(decideSetupJobResume(jobs), { action: "rejoin", kind: "guided", jobId: "job-guided-7" });
  jobs = setupScratchStartPitchJob(jobs, "job-pitch-7", { previousPitch: null, feedback: "" });
  assert.deepEqual(decideSetupJobResume(jobs), { action: "rejoin", kind: "pitch", jobId: "job-pitch-7" });
  const storedJobs = parseStoredSetupScratch(serializeSetupScratch(jobs));
  assert.equal(storedJobs.guidedJobId, "job-guided-7");
  assert.equal(storedJobs.pitchJobId, "job-pitch-7");
  assert.deepEqual(decideSetupJobResume(storedJobs), {
    action: "rejoin",
    kind: "pitch",
    jobId: "job-pitch-7",
  });
  const invalidJob = parseStoredSetupScratch(
    JSON.stringify({ guidedJobId: "bad job id!", pitchJobId: "also bad!", stage: "unknown" }),
  );
  assert.equal(invalidJob.guidedJobId, null);
  assert.equal(invalidJob.pitchJobId, null);
  assert.equal(invalidJob.stage, "edit");
  assert.equal(parseStoredSetupScratch("{").stage, "edit");
  assert.equal(parseStoredSetupScratch(null).stage, "edit");

  assert.equal(isSetupJobActive("running"), true);
  assert.equal(isSetupJobActive("completed"), false);
  assert.equal(isSetupJobTerminal("completed"), true);
  assert.equal(isSetupJobTerminal("failed"), true);
  assert.equal(isSetupJobTerminal("cancelled"), true);
  assert.equal(isSetupJobTerminal("running"), false);
  assert.equal(setupJobErrorTitle("cancelled"), "The setup job was cancelled");
  assert.equal(setupJobErrorTitle("capacity"), "The setup job did not fit the model context");
  assert.equal(setupJobErrorTitle("expired"), "The setup job expired");
});

test("setup form validation blocks Continue to pitch on missing, over-limit, and connection errors", () => {
  assert.equal(setupFormValidation(fullFields(), "", "conn-1").ok, true);
  const missing = setupFormValidation(fullFields({ title: " ", playerName: "" }), "", "conn-1");
  assert.equal(missing.ok, false);
  assert.deepEqual(missing.missingFields, ["title", "playerName"]);
  const over = setupFormValidation(
    fullFields({ premise: "p".repeat(CAMPAIGN_FIELD_LIMITS.premise + 5) }),
    "",
    "conn-1",
  );
  assert.equal(over.ok, false);
  assert.deepEqual(over.overFields, ["premise"]);
  const pitch = setupFormValidation(fullFields(), "p".repeat(2001), "conn-1");
  assert.equal(pitch.ok, false);
  assert.equal(pitch.pitchOver, true);
  assert.equal(pitch.pitchLength, 2001);
  assert.equal(setupFormValidation(fullFields(), "p".repeat(2000), "conn-1").ok, true);
  assert.equal(
    pitch.message,
    `Shorten the Story pitch to ${CAMPAIGN_LIMITS.openingPlanMax} characters or fewer.`,
  );
  assert.equal(
    storyPitchOverLimitMessage(),
    `Story pitch can have at most ${CAMPAIGN_LIMITS.openingPlanMax} characters.`,
  );
  assert.match(storyPitchOverLimitMessage(), /2000/);
  const connection = setupFormValidation(fullFields(), "", null);
  assert.equal(connection.ok, false);
  assert.equal(connection.connectionMissing, true);
});

test("offered quests group under Leads and active quests stay under Quests", () => {
  const quests = [
    { id: "quest:1", title: "Light the tower", status: "active", due: null, dueShownStoryPoint: null },
    { id: "quest:2", title: "Inspect the chain", status: "offered", due: null, dueShownStoryPoint: null },
    { id: "quest:3", title: "Old debt", status: "resolved", due: null, dueShownStoryPoint: null },
    { id: "quest:4", title: "Clear the stair", status: "offered", due: null, dueShownStoryPoint: null },
  ];
  const groups = groupQuestsByStatus(quests);
  assert.deepEqual(
    groups.leads.map((quest) => quest.id),
    ["quest:2", "quest:4"],
  );
  assert.deepEqual(
    groups.quests.map((quest) => quest.id),
    ["quest:1", "quest:3"],
  );
  assert.deepEqual(groupQuestsByStatus(null), { leads: [], quests: [] });
});

test("playerQuestStatusLabel never shows Abandoned for automatically closed quests", () => {
  assert.equal(playerQuestStatusLabel("offered"), "Offered");
  assert.equal(playerQuestStatusLabel("active"), "Active");
  assert.equal(playerQuestStatusLabel("resolved"), "Resolved");
  assert.equal(playerQuestStatusLabel("failed"), "Failed");
  assert.equal(playerQuestStatusLabel("abandoned"), "Left unfinished");
  assert.equal(playerQuestStatusLabel("unknown-status"), "unknown-status");
});

test("Records recovery control sits in the Ideas panel with a confirmation step", () => {
  const readerSource = readFileSync(new URL("../src/client/views/play-reader.tsx", import.meta.url), "utf8");
  const playSource = readFileSync(new URL("../src/client/views/play.tsx", import.meta.url), "utf8");
  // The recovery control renders inside the Ideas panel only when Records
  // failed on the head turn and a retry callback is available.
  assert.ok(readerSource.includes('data-testid="records-recovery"'));
  assert.ok(readerSource.includes('data-testid="records-recovery-open"'));
  assert.ok(readerSource.includes('data-testid="records-recovery-confirm"'));
  assert.ok(readerSource.includes('data-testid="records-recovery-confirm-button"'));
  assert.ok(readerSource.includes('data-testid="records-recovery-cancel"'));
  // The confirmation tells the player that a new Turn version is created.
  assert.ok(readerSource.includes("creates a new version of"));
  // The button is disabled while the composer is locked or the live action is not ready.
  assert.ok(
    readerSource.includes("disabled={composerLocked || !liveActionReady}"),
    "recovery button respects composer locking",
  );
  // The retry callback is wired to the existing regeneration flow in play.tsx.
  assert.ok(playSource.includes("onRetryRecords="));
  assert.ok(playSource.includes("startRegenerateRequest"));
});

test("Records recovery control is gated by regeneration eligibility, excluding correction Turns", () => {
  // Correction Turns are refused with regenerate_correction. Roll and Back off
  // Turns are eligible: the host regeneration contract proves Records-failed
  // Roll and Back off targets regenerate successfully
  // (tests/turns-host.test.mjs). The server's targetCheckWasRevealed guard
  // derives the check id from storyPoint and versionKey, not Turn kind, and
  // honestly refuses any actual revealed-version conflict.
  assert.equal(recordsRecoveryRegenerateEligible("act"), true);
  assert.equal(recordsRecoveryRegenerateEligible("opening"), true);
  assert.equal(recordsRecoveryRegenerateEligible("roll"), true);
  assert.equal(recordsRecoveryRegenerateEligible("back_off"), true);
  assert.equal(recordsRecoveryRegenerateEligible("correction"), false);
  assert.equal(recordsRecoveryRegenerateEligible(null), false);
  assert.equal(recordsRecoveryRegenerateEligible(undefined), false);

  // The Play recovery control source gates on the eligibility helper, so a
  // Records-failed correction Turn never shows a Try again the server refuses.
  const readerSource = readFileSync(new URL("../src/client/views/play-reader.tsx", import.meta.url), "utf8");
  assert.ok(
    readerSource.includes("recordsRecoveryRegenerateEligible"),
    "play-reader imports the eligibility helper",
  );
  assert.ok(readerSource.includes("recordsRecoveryEligible"), "play-reader computes the eligibility flag");
  // The gate is part of the recovery control condition, not just an unused import.
  const recoveryGate = readerSource.match(
    /recordsFailure && onRetryRecords && headTurnId && recordsRecoveryEligible/u,
  );
  assert.ok(recoveryGate, "recovery control condition includes the eligibility gate");
});

test("History GM-notes section renders internal notices from gmTurn.notices without duplicating public ones", () => {
  const historySource = readFileSync(new URL("../src/client/views/history.tsx", import.meta.url), "utf8");
  // The GM section filters gmTurn.notices to internal codes only, so public
  // notices (already rendered from selectedTurn.notices) are not duplicated.
  assert.ok(historySource.includes("INTERNAL_NOTICE_CODES"), "history.tsx imports INTERNAL_NOTICE_CODES");
  assert.ok(
    historySource.includes("history-gm-internal-notices"),
    "GM section renders an internal notices list",
  );
  const gmFilter = historySource.match(
    /gmTurn\.notices\.filter\(\(notice\) => INTERNAL_NOTICE_CODES\.includes\(notice\.code\)\)/u,
  );
  assert.ok(gmFilter, "GM internal notices filter by INTERNAL_NOTICE_CODES");
  // The internal notices render inside the gmNotesOn && gmTurn section.
  const gmSection = historySource.match(/gmNotesOn && gmTurn \?[\s\S]*?history-gm-internal-notices/u);
  assert.ok(gmSection, "internal notices render inside the GM-notes-on section");
});

test("quest Correct form status options use the shared player-facing label", () => {
  const formSource = readFileSync(
    new URL("../src/client/views/correction-form.tsx", import.meta.url),
    "utf8",
  );
  // The questStatus option branch must use playerQuestStatusLabel for the
  // option label, not capitalize. The option value stays the raw stored status.
  // The branch lives in the shared correction-form module used by both the
  // Records forms and the correction drawer.
  const questStatusBranch = formSource.match(/optionSource === "questStatus"[\s\S]*?\)\);/u);
  assert.ok(questStatusBranch, "questStatus option branch exists");
  assert.ok(
    questStatusBranch[0].includes("playerQuestStatusLabel"),
    "questStatus options use playerQuestStatusLabel for labels",
  );
  assert.ok(
    !questStatusBranch[0].includes("capitalize"),
    "questStatus options never use capitalize for labels",
  );
  // The shared label maps every stored abandoned status to Left unfinished.
  assert.equal(playerQuestStatusLabel("abandoned"), "Left unfinished");
  assert.notEqual(playerQuestStatusLabel("abandoned"), "Abandoned");
});

test("raw model output setting stays pending on its own and builds a boolean patch", () => {
  const stored = { ...fullFields(), narratorConnectionId: "conn-narrator", storeRawModelOutput: true };
  assert.equal(STORE_RAW_MODEL_OUTPUT_LABEL, "Store raw model output");
  const defaulted = { ...fullFields(), narratorConnectionId: "conn-narrator" };
  assert.equal(settingsDisplayValues(defaulted, null).storeRawModelOutput, true);
  let pending = applyPendingStoreRawOutputChange(null, CAMPAIGN_ID, false);
  assert.equal(settingsHasStoreRawOutputChange(stored, pending), true);
  assert.equal(settingsDisplayValues(stored, pending).storeRawModelOutput, false);
  assert.deepEqual(buildSettingsStoreRawOutputPatch(stored, pending, 4), {
    expectedRevision: 4,
    storeRawModelOutput: false,
  });
  const cleared = clearSavedStoreRawOutputEdit(pending, CAMPAIGN_ID, false);
  assert.equal(cleared, null);
  pending = applyPendingFieldChange(pending, CAMPAIGN_ID, "title", "Local title");
  const afterFieldClear = clearPendingFieldEdits(pending, CAMPAIGN_ID);
  assert.equal(settingsHasStoreRawOutputChange(stored, afterFieldClear), true);
  const afterSettingClear = clearPendingStoreRawOutputEdit(pending, CAMPAIGN_ID);
  assert.equal(settingsHasFieldChanges(stored, afterSettingClear), true);
  assert.equal(settingsHasStoreRawOutputChange(stored, afterSettingClear), false);
  const same = applyPendingStoreRawOutputChange(null, CAMPAIGN_ID, true);
  assert.equal(buildSettingsStoreRawOutputPatch(stored, same, 4), null);
  const storedOff = { ...stored, storeRawModelOutput: false };
  assert.equal(buildSettingsStoreRawOutputPatch(storedOff, same, 4)?.storeRawModelOutput, true);
});

test("setup draft carries Debug through session storage, create body, and patch detection", () => {
  assert.equal(
    STORE_RAW_MODEL_OUTPUT_HELP,
    "Store raw model text from each call for History GM notes, and every Story pitch with your rewrite notes. Tavola never stores prompt text. Each stored output is at most 8000 Unicode code points, including the truncation marker.",
  );
  const draft = emptyCampaignDraft();
  assert.equal(draft.storeRawModelOutput, true);
  assert.equal(
    campaignToDraft({ ...fullFields(), narratorConnectionId: "conn-1" }).storeRawModelOutput,
    true,
  );
  assert.equal(
    campaignToDraft({ ...fullFields(), narratorConnectionId: "conn-1", storeRawModelOutput: false })
      .storeRawModelOutput,
    false,
  );
  const off = {
    ...draft,
    fields: fullFields(),
    narratorConnectionId: "conn-1",
    storeRawModelOutput: false,
  };
  assert.equal(parseStoredCampaignDraft(serializeCampaignDraft(off)).storeRawModelOutput, false);
  assert.equal(
    parseStoredCampaignDraft(JSON.stringify({ fields: { title: "Older draft" } })).storeRawModelOutput,
    true,
  );
  const create = buildSetupCreateInput(off, "Start: A flooded quay.");
  assert.equal(create.storeRawModelOutput, false);
  assert.equal(create.openingPlan, "Start: A flooded quay.");
  assert.equal(create.title, "Flooded City");
  assert.equal(create.narratorConnectionId, "conn-1");

  const campaign = {
    ...fullFields(),
    narratorConnectionId: "conn-1",
    recordsConnectionId: null,
    planConnectionId: null,
    openingPlan: "Start: A flooded quay.",
    storeRawModelOutput: true,
  };
  const base = campaignToDraft(campaign);
  const unchanged = buildSetupPatchInput(campaign, base, 5, "Start: A flooded quay.");
  assert.equal(unchanged.changeCount, 0);
  assert.deepEqual(unchanged.patch, { expectedRevision: 5 });
  const debugPatch = buildSetupPatchInput(
    campaign,
    { ...base, storeRawModelOutput: false },
    5,
    "Start: A flooded quay.",
  );
  assert.equal(debugPatch.changeCount, 1);
  assert.deepEqual(debugPatch.patch, { expectedRevision: 5, storeRawModelOutput: false });
  const pitchPatch = buildSetupPatchInput(campaign, base, 5, "Start: A new quay.");
  assert.equal(pitchPatch.changeCount, 1);
  assert.deepEqual(pitchPatch.patch, { expectedRevision: 5, openingPlan: "Start: A new quay." });
});

test("startPitchSetup maps a 409 revision conflict with currentRevision for the Setup conflict notice", async (t) => {
  const originalFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = originalFetch;
  });
  globalThis.fetch = async (url, init) => {
    assert.equal(url, "/api/tavola/setup-jobs/pitch");
    assert.equal(init?.method, "POST");
    return new Response(JSON.stringify({ error: "conflict", currentRevision: 2 }), {
      status: 409,
      headers: { "Content-Type": "application/json" },
    });
  };
  await assert.rejects(
    startPitchSetup({
      campaignId: CAMPAIGN_ID,
      expectedRevision: 1,
      connectionId: "conn-1",
      fields: fullFields(),
    }),
    (error) => {
      const mapped = toMappedError(error);
      assert.equal(mapped.kind, "conflict");
      assert.equal(mapped.currentRevision, 2);
      assert.equal(mapped.message, "This campaign changed elsewhere. Your edits were not saved.");
      return true;
    },
  );
});

test("pitch completion revision helper adopts on a match, conflicts on a mismatch, and maps notices", () => {
  assert.deepEqual(pitchCompletionRevision(4, { baseRevision: 4, campaignRevision: 5 }), {
    action: "adopt",
    revision: 5,
  });
  assert.deepEqual(pitchCompletionRevision(4, { baseRevision: 5, campaignRevision: 6 }), {
    action: "conflict",
    currentRevision: 6,
  });
  // A pitch job that finished while the view was unmounted bumped the campaign
  // revision itself, so a remounted view already holds the job's campaign revision.
  assert.deepEqual(pitchCompletionRevision(5, { baseRevision: 4, campaignRevision: 5 }), {
    action: "adopt",
    revision: 5,
  });
  assert.deepEqual(pitchCompletionRevision(4, { history: "off" }), { action: "none" });
  assert.deepEqual(pitchCompletionRevision(4, { history: "full" }), { action: "none" });
  assert.deepEqual(pitchCompletionRevision(null, { baseRevision: 4, campaignRevision: 5 }), {
    action: "conflict",
    currentRevision: 5,
  });
  assert.equal(PITCH_HISTORY_FULL_NOTICE, "The pitch history is full. This version was not added.");
  assert.equal(PITCH_HISTORY_FAILED_NOTICE, "This pitch version could not be added to the pitch history.");
  assert.equal(pitchHistoryNotice("full"), PITCH_HISTORY_FULL_NOTICE);
  assert.equal(pitchHistoryNotice("failed"), PITCH_HISTORY_FAILED_NOTICE);
  assert.equal(pitchHistoryNotice("recorded"), null);
  assert.equal(pitchHistoryNotice("off"), null);
  assert.equal(pitchHistoryNotice(undefined), null);
});

test("pitch history rows list newest first with version, notes, metrics, raw output, and opening marker", () => {
  const rows = pitchHistoryRowDisplays(
    [
      {
        at: "2026-12-17T00:00:00.000Z",
        notes: "",
        pitch: "Start: First quay.",
        model: {
          modelName: "Kestrel 3",
          providerImplementation: "provider-a",
          usage: { promptTokens: 10, outputTokens: 20, reasoningTokens: null },
          latencyMs: 5,
          rawOutputs: [{ attempt: "first", text: "RAW_FIRST", truncated: false }],
        },
      },
      {
        at: "2026-12-17T00:01:00.000Z",
        notes: "Keep the tide.",
        pitch: "Start: Second quay.",
        model: { modelName: "Kestrel 4", latencyMs: 7 },
      },
    ],
    "Start: Second quay.",
  );
  assert.equal(rows.length, 2);
  assert.equal(rows[0].version, 2);
  assert.equal(rows[0].notesText, "Keep the tide.");
  assert.equal(rows[0].modelText, "Kestrel 4");
  assert.equal(rows[0].elapsedText, "7 ms");
  assert.equal(rows[0].marksOpening, true);
  assert.equal(rows[0].pitch, "Start: Second quay.");
  assert.equal(rows[1].version, 1);
  assert.equal(rows[1].notesText, "First pitch");
  assert.equal(rows[1].modelText, "Kestrel 3 (provider-a)");
  assert.equal(rows[1].elapsedText, "5 ms");
  assert.equal(rows[1].tokensText, "Prompt 10, output 20, reasoning not reported");
  assert.equal(rows[1].rawOutputs.length, 1);
  assert.equal(rows[1].rawOutputs[0].text, "RAW_FIRST");
  assert.equal(rows[1].marksOpening, false);
  assert.deepEqual(pitchHistoryRowDisplays(null, "x"), []);
});

test("collapsed GM raw output display maps attempts and bounds entries", () => {
  assert.equal(GM_RAW_OUTPUT_LABEL, "Raw model output");
  const entries = gmRawOutputDisplay({
    rawOutputs: [
      { attempt: "first", text: "First text.", truncated: false, ignored: true },
      { attempt: "repair", text: "Repair text.", truncated: true },
      { attempt: "first", text: "Extra ignored.", truncated: false },
    ],
  });
  assert.deepEqual(entries, [
    { label: "First attempt", text: "First text.", truncated: false },
    { label: "Repair attempt", text: "Repair text.", truncated: true },
  ]);
  assert.deepEqual(gmRawOutputDisplay(null), []);
  assert.deepEqual(gmRawOutputDisplay({ rawOutputs: "bad" }), []);
  assert.equal(gmRawOutputDisplay({ rawOutputs: [{ attempt: "first", text: 5 }] }).length, 0);
  const long = gmRawOutputDisplay({ rawOutputs: [{ attempt: "first", text: "z".repeat(9000) }] });
  assert.equal(long[0].text.length <= 8000, true);
});

test("GM prompt size text keeps character and provider token counts separate", () => {
  assert.equal(formatPromptCharacters(0), "0 characters (UTF-16 units; about 0 tokens)");
  assert.equal(formatPromptCharacters(1), "1 characters (UTF-16 units; about 1 tokens)");
  assert.equal(formatPromptCharacters(5), "5 characters (UTF-16 units; about 2 tokens)");
  assert.equal(formatPromptCharacters(123), "123 characters (UTF-16 units; about 31 tokens)");
  assert.equal(formatPromptCharacters(null), "not reported");
  assert.equal(formatPromptCharacters(Number.NaN), "not reported");
  assert.equal(formatPromptCharacters(-1), "not reported");
  assert.equal(formatPromptTokenBudget(7592), "7592 tokens");
  assert.equal(formatPromptTokenBudget(null), "not reported");
  assert.equal(formatPromptTokenBudget(-1), "not reported");
  assert.equal(formatPromptCuts([]), "none");
  assert.equal(
    formatPromptCuts(["narrator:drop_recap×3", "narrator:scenery×1"]),
    "narrator:drop_recap×3, narrator:scenery×1",
  );
  assert.equal(formatPromptCuts(null), "not reported");
  assert.equal(formatPromptCuts([`${"x".repeat(70)}`]).length, 60);
  assert.equal(
    formatPromptCuts(Array.from({ length: 30 }, (_, index) => `cut${index}`)).split(", ").length,
    24,
  );

  const model = gmModelDisplay({
    modelName: "Kestrel 3",
    usage: { promptTokens: 128, outputTokens: 40, reasoningTokens: null },
    latencyMs: 1200,
    promptCharacters: 1001,
    promptTokenBudget: 7592,
    promptCuts: ["narrator:drop_recap×2"],
    finishReason: "stop",
    repairAttempted: false,
  });
  assert.equal(model?.charactersText, "1001 characters (UTF-16 units; about 251 tokens)");
  assert.equal(model?.tokenBudgetText, "7592 tokens");
  assert.equal(model?.cutsText, "narrator:drop_recap×2");
  assert.equal(model?.providerPromptTokensText, "128");
  assert.equal(model?.outputTokensText, "Output 40, reasoning not reported");
  const noTokens = gmModelDisplay({ modelName: "Model", promptCharacters: 10 });
  assert.equal(noTokens?.charactersText, "10 characters (UTF-16 units; about 3 tokens)");
  assert.equal(noTokens?.tokenBudgetText, "not reported");
  assert.equal(noTokens?.cutsText, "not reported");
  assert.equal(noTokens?.providerPromptTokensText, "not reported");
  assert.equal(noTokens?.outputTokensText, "Output not reported, reasoning not reported");
  const missingSize = gmModelDisplay({ modelName: "Model" });
  assert.equal(missingSize?.charactersText, "not reported");
  assert.equal(missingSize?.tokenBudgetText, "not reported");
  assert.equal(missingSize?.cutsText, "not reported");
  assert.equal(missingSize?.providerPromptTokensText, "not reported");

  assert.equal(planCallStatusLabel("created"), "Plan created");
  assert.equal(planCallStatusLabel("copied"), "Plan copied");
  assert.equal(planCallStatusLabel("replanned"), "Plan revised");
  assert.equal(planCallStatusLabel("failed"), "Plan failed");
  assert.equal(planCallTriggerLabel("opening"), "Opening");
  assert.equal(planCallTriggerLabel("no_thread"), "No live threads");
  assert.equal(planCallTriggerLabel("cold"), "Cold thread");
  assert.equal(planCallTriggerLabel("chapter"), "Chapter Replan");
  assert.equal(chapterCardTitle(1, 1), "Story 1 · Chapter 1");
  assert.equal(chapterCardTitle(1, 2), "Story 1 · Chapter 2");
  assert.equal(CHAPTER_CARD_STORY_END_LABEL, "Story complete");
  assert.equal(CHAPTER_CARD_STORY_CONTINUE_TEXT, "The world goes on. Your next action starts a new story.");
  assert.equal(CHAPTER_CARD_STORY_CONTINUE_TEXT.length, 55);
  assert.equal(jobPhaseLabel("planning"), "Planning the story");
  assert.equal(jobCancelAvailable({ status: "running", phase: "planning" }), true);
  assert.equal(
    waitingDisplay(0, null, true, { phase: "planning", status: "running" }).phaseLabel,
    "Planning the story",
  );
});

test("scene card shows in-world time and Carrying, and scene corrections include Day and Part", () => {
  assert.equal(sceneTimeLabel({ day: 2, part: "evening" }), "Day 2, evening");
  const facts = [
    {
      id: "fact:1",
      text: "a lockpick roll",
      kind: "possession",
      status: "active",
      due: null,
      dueShownStoryPoint: null,
    },
    {
      id: "fact:2",
      text: "a dark cloak",
      kind: "possession",
      status: "active",
      due: null,
      dueShownStoryPoint: null,
    },
    {
      id: "fact:3",
      text: "a glass marble",
      kind: "possession",
      status: "closed",
      due: null,
      dueShownStoryPoint: null,
    },
    {
      id: "fact:4",
      text: "The ferryman watches.",
      kind: "scene",
      status: "active",
      due: null,
      dueShownStoryPoint: null,
    },
  ];
  assert.equal(carryingSummary(facts), "a lockpick roll; a dark cloak");
  assert.equal(playerCarryingLine(facts), "Carrying: a lockpick roll; a dark cloak");
  assert.equal(carryingSummary([facts[2]]), "nothing");
  assert.equal(playerCarryingLine([facts[2]]), "Carrying: nothing");
  const punctuated = [
    { text: "Tamsin carries a scarred leather map case.", kind: "possession", status: "active" },
    { text: "Tamsin carries a brass compass!  ", kind: "possession", status: "active" },
    { text: 'Tamsin carries a note that says "run."', kind: "possession", status: "active" },
    { text: "(Tamsin carries a lantern?)", kind: "possession", status: "active" },
  ];
  assert.equal(
    carryingSummary(punctuated),
    'Tamsin carries a scarred leather map case; Tamsin carries a brass compass; Tamsin carries a note that says "run"; (Tamsin carries a lantern)',
  );
  assert.equal(
    playerCarryingLine(punctuated),
    'Carrying: Tamsin carries a scarred leather map case; Tamsin carries a brass compass; Tamsin carries a note that says "run"; (Tamsin carries a lantern)',
  );
  assert.equal(
    storyPlanCastLine([
      { name: "Tamsin", reason: "Knows the tower.", npcId: "npc:1" },
      { name: "Guildhall clerk", reason: "Watches the door." },
    ]),
    "Cast: Tamsin — Knows the tower. [npc:1]; Guildhall clerk — Watches the door.",
  );
  assert.equal(storyPlanCastLine(undefined), null);
  assert.equal(storyPlanCastLine([]), null);
  assert.equal(storyPlanThreadStartedLabel(true), "started");
  assert.equal(storyPlanThreadStartedLabel(false), "not started yet");
  const fields = correctionFields("scene");
  assert.equal(fields.find((field) => field.field === "day")?.label, "Day");
  const partField = fields.find((field) => field.field === "part");
  assert.equal(partField?.label, "Part");
  assert.equal(partField?.control, "select");
  assert.equal(partField?.optionSource, "timePart");
  assert.deepEqual(
    correctionTimePartOptions().map((option) => option.value),
    ["morning", "afternoon", "evening", "night"],
  );
  const base = { location: "Dock", presentIds: "player", day: "2", part: "evening" };
  assert.deepEqual(buildCorrectionEdit("scene", "", base, { ...base, day: "3", part: "morning" }), {
    kind: "scene",
    changes: { day: 3, part: "morning" },
  });
  assert.equal(buildCorrectionEdit("scene", "", base, { ...base }), null);
});

test("World tab due line lists up to three open unshown public records and omits GM facts", () => {
  const snapshot = {
    facts: [
      {
        id: "fact:1",
        text: "Bring the lantern.",
        status: "active",
        due: { day: 3, part: "evening" },
        dueShownStoryPoint: null,
      },
      {
        id: "fact:2",
        text: "Hidden closed GM fact.",
        status: "closed",
        due: { day: 2, part: "morning" },
        dueShownStoryPoint: null,
      },
      {
        id: "fact:3",
        text: "Already shown.",
        status: "active",
        due: { day: 3, part: "morning" },
        dueShownStoryPoint: 4,
      },
      {
        id: "fact:4",
        text: "Pay the toll.",
        status: "active",
        due: { day: 2, part: "morning" },
        dueShownStoryPoint: null,
      },
      {
        id: "fact:5",
        text: "Fourth due item.",
        status: "active",
        due: { day: 4, part: "night" },
        dueShownStoryPoint: null,
      },
    ],
    quests: [
      {
        id: "quest:1",
        title: "Meet the ferryman.",
        status: "offered",
        due: { day: 2, part: "evening" },
        dueShownStoryPoint: null,
      },
      {
        id: "quest:2",
        title: "Resolved quest.",
        status: "resolved",
        due: { day: 1, part: "morning" },
        dueShownStoryPoint: null,
      },
    ],
  };
  assert.equal(
    worldDueLine(snapshot),
    "Due: Pay the toll. (day 2, morning); Meet the ferryman. (day 2, evening); Bring the lantern. (day 3, evening)",
  );
  assert.equal(snapshot.facts[1].status, "closed");
  assert.equal(worldDueLine({ facts: [], quests: [] }), null);
  assert.equal(
    worldStoryLine({ story: { number: 1, chapter: 2, chapters: 3, ended: false } }),
    "Story 1 · Chapter 2 of 3",
  );
  assert.equal(
    worldStoryLine({ story: { number: 1, chapter: 3, chapters: 3, ended: true } }),
    "Story 1 complete. Your next action starts a new story.",
  );
  assert.equal(
    worldStoryLine({ story: { number: 1, chapter: 4, chapters: 3, ended: false } }),
    "Story 1 · Chapter 3 of 3",
  );
  assert.equal(
    worldStoryLine({ story: { number: 2, chapter: 4, chapters: 3, ended: true } }).includes("Chapter 4 of 3"),
    false,
  );
  assert.equal(worldStoryLine({}), null);
  assert.equal(
    worldDueLine({
      facts: [
        {
          id: "fact:1",
          text: "Shown.",
          status: "active",
          due: { day: 1, part: "morning" },
          dueShownStoryPoint: 2,
        },
      ],
      quests: [],
    }),
    null,
  );
});

test("fact and quest correction fields set and clear due from day and part inputs", () => {
  assert.ok(correctionFields("fact").some((field) => field.field === "dueDay"));
  assert.ok(correctionFields("fact").some((field) => field.field === "duePart" && field.optional === true));
  assert.ok(correctionFields("quest").some((field) => field.field === "dueDay"));
  const baseFact = {
    text: "Bring the lantern.",
    kind: "promise",
    status: "active",
    dueDay: "2",
    duePart: "morning",
  };
  assert.deepEqual(
    buildCorrectionEdit("fact", "fact:1", baseFact, { ...baseFact, dueDay: "4", duePart: "night" }),
    { kind: "fact", id: "fact:1", changes: { due: { day: 4, part: "night" } } },
  );
  assert.deepEqual(
    buildCorrectionEdit("fact", "fact:1", baseFact, { ...baseFact, dueDay: "", duePart: "" }),
    { kind: "fact", id: "fact:1", changes: { due: null } },
  );
  const baseQuest = {
    title: "Pay the debt",
    objective: "Pay it.",
    stakes: "",
    status: "active",
    giver: "",
    involved: "",
    pressureId: "",
    dueDay: "",
    duePart: "",
  };
  assert.deepEqual(
    buildCorrectionEdit("quest", "quest:1", baseQuest, { ...baseQuest, dueDay: "3", duePart: "evening" }),
    { kind: "quest", id: "quest:1", changes: { due: { day: 3, part: "evening" } } },
  );
  assert.equal(buildCorrectionEdit("quest", "quest:1", baseQuest, { ...baseQuest }), null);
});

test("player present label uses the character name or You", () => {
  assert.equal(playerPresentLabel("Tamsin Vale"), "Tamsin Vale");
  assert.equal(playerPresentLabel("  Tamsin Vale  "), "Tamsin Vale");
  assert.equal(playerPresentLabel("   "), "You");
  assert.equal(playerPresentLabel(""), "You");
  assert.equal(playerPresentLabel(null), "You");
  assert.equal(playerPresentLabel(undefined), "You");
});

test("short place label cuts at the first comma outside quotes", () => {
  assert.equal(
    shortPlaceLabel(
      "Inside The Tipping Mermaid, a low-beamed tavern on a small square past the cooper’s yard in Saltmere",
    ),
    "Inside The Tipping Mermaid",
  );
  assert.equal(
    shortPlaceLabel(
      "Quiet dirt lane outside the shuttered 'REPAIRS, MOST THINGS' shop, two streets from the quay, Saltmere",
    ),
    "Quiet dirt lane outside the shuttered 'REPAIRS, MOST THINGS' shop",
  );
  assert.equal(
    shortPlaceLabel("Fish market porters' line by the weighing tables, Saltmere"),
    "Fish market porters' line by the weighing tables",
  );
  // A double-quoted comma stays inside the head.
  assert.equal(shortPlaceLabel('The "Red, Round" barn, near the mill'), 'The "Red, Round" barn');
  // Curly-quoted comma stays inside the head.
  assert.equal(shortPlaceLabel("The ‘Red, Round’ barn, near the mill"), "The ‘Red, Round’ barn");
  // No comma keeps the full text.
  assert.equal(shortPlaceLabel("River dock"), "River dock");
  // Empty input stays empty.
  assert.equal(shortPlaceLabel(""), "");
  // A leading comma leaves nothing useful, so the full text stays.
  assert.equal(shortPlaceLabel(", Saltmere"), ", Saltmere");
  // Apostrophes in ordinary words never open a quote span.
  assert.equal(shortPlaceLabel("The cooper's yard, Saltmere"), "The cooper's yard");
  assert.equal(shortPlaceLabel("The coopers’ yard, Saltmere"), "The coopers’ yard");
});

test("presence chip action opens known people and leaves unknown names plain", () => {
  // Listed in Here & Now keeps the existing person drawer for both kinds.
  assert.equal(presenceChipAction({ kind: "introduced", listedInHereNow: true }), "person");
  assert.equal(presenceChipAction({ kind: "arrives", listedInHereNow: true }), "person");
  // An introduced person is known by construction; absent from Here & Now the
  // chip opens the Records People entry instead of staying static.
  assert.equal(presenceChipAction({ kind: "introduced", listedInHereNow: false }), "records");
  // An absent arrival keeps an unknown name plain.
  assert.equal(presenceChipAction({ kind: "arrives", listedInHereNow: false }), "static");
});

test("NPC correction edits and clears knows as a line list", () => {
  assert.equal(
    correctionFields("npc").some((descriptor) => descriptor.field === "knows"),
    false,
  );
  const knowsField = correctionFields("npc", { showPlans: true }).find(
    (descriptor) => descriptor.field === "knows",
  );
  assert.equal(
    knowsField?.label,
    "Known facts (one per line; at most 8 items, 120 characters each; clear to empty)",
  );
  assert.equal(
    correctionFields("npc", { showPlans: true }).some((descriptor) => descriptor.field === "knows"),
    true,
  );
  const base = {
    name: "Mara",
    knownToPlayer: "true",
    role: "",
    summary: "",
    appearance: "",
    speech: "",
    status: "Calm",
    knows: "Nell's name\nthe ledger proof",
  };
  assert.deepEqual(
    buildCorrectionEdit(
      "npc",
      "npc:1",
      base,
      { ...base, knows: "Nell's name\nthe ledger proof\nDoran's mark" },
      { showPlans: true },
    ),
    { kind: "npc", id: "npc:1", changes: { knows: ["Nell's name", "the ledger proof", "Doran's mark"] } },
  );
  assert.deepEqual(buildCorrectionEdit("npc", "npc:1", base, { ...base, knows: "" }, { showPlans: true }), {
    kind: "npc",
    id: "npc:1",
    changes: { knows: null },
  });
});

function collectWireCodeSources() {
  const srcRoot = fileURLToPath(new URL("../src/", import.meta.url));
  const files = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(?:ts|tsx)$/u.test(entry.name)) files.push(full);
    }
  };
  walk(srcRoot);

  const sources = [];
  for (const file of files) {
    const rel = path.relative(srcRoot, file).split(path.sep).join("/");
    if (rel === "core/codes.ts") continue;
    const text = readFileSync(file, "utf8");
    const consts = new Map();
    for (const m of text.matchAll(
      /\b(?:export\s+)?const\s+([A-Z][A-Z0-9_]*)\s*=\s*((?:NOTICE_CODES|FAILURE_CODES|ROUTE_ERROR_CODES)\.\w+|"[^"]+")/gu,
    )) {
      consts.set(m[1], m[2]);
    }
    sources.push({ rel: `src/${rel}`, text, consts });
  }
  return sources;
}

function scanWireCodeEmitters(sources) {
  const refToVal = new Map();
  for (const [group, table] of [
    ["NOTICE_CODES", NOTICE_CODES],
    ["FAILURE_CODES", FAILURE_CODES],
    ["ROUTE_ERROR_CODES", ROUTE_ERROR_CODES],
  ]) {
    for (const [key, value] of Object.entries(table)) refToVal.set(`${group}.${key}`, value);
  }
  const noticeVals = new Set(Object.values(NOTICE_CODES));
  const failureVals = new Set(Object.values(FAILURE_CODES));
  const routeVals = new Set(Object.values(ROUTE_ERROR_CODES));

  const resolveToken = (token, entry, depth = 0) => {
    if (depth > 6) return null;
    if (token.startsWith('"')) return token.slice(1, -1);
    if (refToVal.has(token)) return refToVal.get(token);
    if (entry.consts.has(token)) return resolveToken(entry.consts.get(token), entry, depth + 1);
    return null;
  };

  const noticeEmit = new Map();
  const failureEmit = new Map();
  const routeEmit = new Map();
  const routeStatuses = new Map();
  const bareSites = [];
  const add = (map, value, site) => {
    if (value === null || value === undefined) return;
    if (!map.has(value)) map.set(value, []);
    map.get(value).push(site);
  };

  for (const entry of sources) {
    const { rel, text } = entry;
    text.split("\n").forEach((line, index) => {
      const lineNo = index + 1;
      if (/\bmakeNotice\(\s*"/u.test(line)) bareSites.push(`${rel}:${lineNo} makeNotice literal`);
      if (/\bfailureCode:\s*"/u.test(line)) bareSites.push(`${rel}:${lineNo} failureCode literal`);
      if (/\bnew GenerationError\(\s*"/u.test(line)) {
        bareSites.push(`${rel}:${lineNo} GenerationError literal`);
      }
      if (rel === "src/server/generator.ts" && /\bfail\(\s*"/u.test(line)) {
        bareSites.push(`${rel}:${lineNo} fail literal`);
      }
      if (rel.startsWith("src/server/") && /\berror:\s*"/u.test(line)) {
        bareSites.push(`${rel}:${lineNo} route error literal`);
      }
    });

    for (const m of text.matchAll(/\bmakeNotice\(\s*("[^"]+"|[A-Za-z_$][\w$.]*)/gu)) {
      const value = resolveToken(m[1], entry);
      if (value !== null && noticeVals.has(value)) add(noticeEmit, value, `${rel} makeNotice`);
    }

    for (const m of text.matchAll(/\b(code|failureCode):\s*/gu)) {
      const start = m.index + m[0].length;
      const nextLineBreak = text.indexOf("\n", start);
      const restOfLine = text.slice(start, nextLineBreak === -1 ? text.length : nextLineBreak);
      const commaIndex = restOfLine.indexOf(",");
      const expr = commaIndex === -1 ? restOfLine : restOfLine.slice(0, commaIndex);
      if (expr.includes("typeof") || /\|\s*"/u.test(expr)) continue;
      for (const rm of expr.matchAll(/(?:NOTICE_CODES|FAILURE_CODES)\.\w+/gu)) {
        const value = refToVal.get(rm[0]);
        if (noticeVals.has(value)) add(noticeEmit, value, `${rel} ${m[1]}`);
        if (failureVals.has(value)) add(failureEmit, value, `${rel} ${m[1]}`);
      }
      if (m[1] === "failureCode") {
        const firstToken = expr.trim().split(/\s+/u)[0] ?? "";
        const value = resolveToken(firstToken, entry);
        if (value !== null && failureVals.has(value)) add(failureEmit, value, `${rel} failureCode`);
      }
    }

    for (const m of text.matchAll(/\bnew GenerationError\(\s*("[^"]+"|[A-Za-z_$][\w$.]*)/gu)) {
      const value = resolveToken(m[1], entry);
      if (value !== null && failureVals.has(value)) add(failureEmit, value, `${rel} GenerationError`);
    }
    if (rel === "src/server/generator.ts") {
      for (const m of text.matchAll(/\bfail\(\s*("[^"]+"|[A-Za-z_$][\w$.]*)/gu)) {
        const value = resolveToken(m[1], entry);
        if (value !== null && failureVals.has(value)) add(failureEmit, value, `${rel} fail()`);
      }
    }
    if (rel === "src/server/turns.ts") {
      for (const m of text.matchAll(/\breturn\s+(FAILURE_CODES\.\w+)/gu)) {
        add(failureEmit, refToVal.get(m[1]), `${rel} planFailureCode return`);
      }
    }
    if (rel.startsWith("src/server/")) {
      for (const m of text.matchAll(/\berror:\s*(ROUTE_ERROR_CODES\.\w+)/gu)) {
        const value = refToVal.get(m[1]);
        if (!routeVals.has(value)) continue;
        add(routeEmit, value, rel);
        const before = text.slice(Math.max(0, m.index - 200), m.index);
        const statuses = [...before.matchAll(/status:\s*(\d+)/gu)].map((s) => Number(s[1]));
        if (statuses.at(-1) !== undefined) {
          if (!routeStatuses.has(value)) routeStatuses.set(value, new Set());
          routeStatuses.get(value).add(statuses.at(-1));
        }
      }
    }
  }

  return { noticeEmit, failureEmit, routeEmit, routeStatuses, bareSites };
}

function turnFixtureWithNotices(notices) {
  return {
    schemaVersion: SAVE_VERSION,
    id: "tavola:turn:00000000-0000-4000-8000-000000000011",
    campaignId: "tavola:campaign:00000000-0000-4000-8000-000000000011",
    parentId: "tavola:turn:00000000-0000-4000-8000-000000000012",
    kind: "act",
    requestId: "req-codes-fixture",
    requestHash: "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
    storyPoint: 2,
    rulesVersion: SAVE_VERSION,
    request: { kind: "act", action: { kind: "say", text: "Open the gate." } },
    response: { prose: "The gate opens.", recap: "The gate opened.", suggestions: [] },
    roll: null,
    backOff: null,
    move: null,
    push: null,
    direction: null,
    checkDecision: null,
    records: null,
    planCall: null,
    chapterReplanCopy: null,
    model: null,
    chapterEnd: 2,
    chapterCard: null,
    operations: { npcs: [], quests: [], facts: [], pressures: [], threads: { advanced: [], closed: [] } },
    stateAfter: createEmptyWorldSnapshot({
      rngKey: "0123456789abcdef0123456789abcdef",
      storyPoint: 2,
      rulesVersion: SAVE_VERSION,
    }),
    timing: {
      requestedAt: "2026-12-24T00:00:00.000Z",
      startedAt: "2026-12-24T00:00:01.000Z",
      proseReadyAt: "2026-12-24T00:00:02.000Z",
    },
    createdAt: "2026-12-24T00:00:03.000Z",
    notices,
  };
}

function assertSameSet(actual, expected, label) {
  assert.deepEqual([...new Set(actual)].sort(), [...new Set(expected)].sort(), label);
  assert.equal(actual.length, new Set(expected).size, `${label} has no duplicates`);
}

test("wire codes have real emitters and client labels, with internal codes distinguished", () => {
  const scan = scanWireCodeEmitters(collectWireCodeSources());
  assert.deepEqual(scan.bareSites, [], "no bare literals at emission sites");
  for (const [label, codes, emit] of [
    ["notice", Object.values(NOTICE_CODES), scan.noticeEmit],
    ["failure", Object.values(FAILURE_CODES), scan.failureEmit],
    ["route error", Object.values(ROUTE_ERROR_CODES), scan.routeEmit],
  ]) {
    for (const code of codes) assert.ok(emit.get(code)?.length > 0, `${label} ${code} has an emitter`);
  }
  for (const code of Object.values(ROUTE_ERROR_CODES)) {
    assert.ok(scan.routeStatuses.get(code)?.size > 0, `route error ${code} has an HTTP status`);
  }

  const traitNotices = parsePlanTraits("not an object").notices;
  assert.ok(traitNotices.some((notice) => notice.code === NOTICE_CODES.traitsDropped));
  assert.ok(traitNotices.every((notice) => isNotice(notice)));
  const badDecision = validateCheckDecision({
    check: { tier: "impossible-tier", stake: "Cross the bridge.", onMiss: "Turn back." },
  });
  assert.equal(badDecision.ok, true);
  assert.equal(badDecision.status, "failed");
  assert.equal(badDecision.failureCode, FAILURE_CODES.checkDecisionInvalid);

  const viewOnly = new Set([NOTICE_CODES.chapterSavePointSkipped, NOTICE_CODES.planOutputExhausted]);
  const storedCodes = Object.values(NOTICE_CODES).filter((code) => !viewOnly.has(code));
  assertSameSet([...PUBLIC_TURN_NOTICE_CODES, ...INTERNAL_NOTICE_CODES], storedCodes, "notice partition");
  const storedNotices = storedCodes.map((code) => makeNotice(code, `notice.${code}`, `Notice ${code}.`));
  const turn = turnFixtureWithNotices(storedNotices);
  const gmView = turnGmView(turn);
  assertSameSet(
    gmView.notices.map((n) => n.code),
    storedCodes,
    "GM notices",
  );
  assert.ok(gmView.notices.every((notice) => isNotice(notice)));
  const withSkip = turnView(turn, null, { chapterSavePointSkipped: true });
  const noSkip = turnView(turn, null, { chapterSavePointSkipped: false });
  assertSameSet(
    withSkip.notices.map((n) => n.code),
    [...PUBLIC_TURN_NOTICE_CODES, NOTICE_CODES.chapterSavePointSkipped],
    "public notices with skip",
  );
  assertSameSet(
    noSkip.notices.map((n) => n.code),
    PUBLIC_TURN_NOTICE_CODES,
    "public notices no skip",
  );
  for (const code of INTERNAL_NOTICE_CODES) {
    assert.ok(!withSkip.notices.some((n) => n.code === code), `internal ${code} stays off normal routes`);
  }

  // Public notice labels are their `message` strings, not a client code table:
  // makeNotice bounds them, isNotice requires non-empty text, turnView passes
  // { code, message } through verbatim (plus the view-only skip text), and Play
  // and History render notice.message directly. The selectors below bind the
  // same notices for the records_failed row and the plan-exhausted line.
  const labels = new Map(storedNotices.map((n) => [n.code, n.message]));
  for (const notice of withSkip.notices) {
    assert.ok(notice.message.length > 0, `${notice.code} label non-empty`);
    if (labels.has(notice.code)) assert.equal(notice.message, labels.get(notice.code));
  }
  const recordsFailure = recordsFailureNotice(withSkip.notices);
  assert.equal(recordsFailure?.code, NOTICE_CODES.recordsFailed);
  assert.ok(recordsFailure.message.length > 0);
  assert.equal(
    recordsFailureNotice(noSkip.notices.filter((n) => n.code !== NOTICE_CODES.recordsFailed)),
    null,
  );
  const exhausted = planOutputExhaustedNotice({ planOutputExhausted: true });
  assert.equal(exhausted.code, NOTICE_CODES.planOutputExhausted);
  assert.ok(exhausted.message.length > 0);
  assert.equal(planOutputExhaustedNotice({ planOutputExhausted: false }), null);

  assertSameSet(
    [...PUBLIC_FAILURE_CODES, ...INTERNAL_FAILURE_CODES],
    Object.values(FAILURE_CODES),
    "failure partition",
  );
  for (const code of PUBLIC_FAILURE_CODES) {
    const body = {
      status: "failed",
      jobId: "job-wire-codes",
      requestId: REQUEST_ID,
      error: { code, message: "Specific failure detail." },
    };
    const act = decideActStartPayload(parseActStartPayload(body));
    assert.equal(act.action, "terminal");
    assert.deepEqual([act.code, act.message], [code, "Specific failure detail."]);
    const open = decideOpeningStartPayload(parseOpeningStartPayload(body));
    assert.deepEqual([open.code, open.message], [code, "Specific failure detail."]);
    assert.ok((jobFailureTitle(code) ?? "The turn failed").length > 0);
    assert.ok(setupJobErrorTitle(code).length > 0);
    assert.deepEqual(decideTerminalFailure(code), {
      action: code === FAILURE_CODES.publicationUnverified ? "confirm" : "fail",
    });
    assert.equal(isUnverifiedJobCode(code), code === FAILURE_CODES.publicationUnverified);
  }

  assert.equal(jobFailureTitle(FAILURE_CODES.stateOverBudget), "The campaign state is full");
  assert.equal(jobFailureTitle(FAILURE_CODES.publicationUnverified), "The result is not confirmed yet");
  assert.equal(jobFailureTitle("unlisted_failure_code"), null);
  assert.equal(setupJobErrorTitle(FAILURE_CODES.cancelled), "The setup job was cancelled");
  assert.equal(setupJobErrorTitle(FAILURE_CODES.capacity), "The setup job did not fit the model context");
  assert.equal(setupJobErrorTitle(FAILURE_CODES.expired), "The setup job expired");
  assert.equal(setupJobErrorTitle(ROUTE_ERROR_CODES.busy), "Tavola is busy");
  assert.equal(setupJobErrorTitle("unlisted_failure_code"), "The setup job failed");

  // Internal failure codes pass raw through turnGmView for GM notes text.
  for (const code of INTERNAL_FAILURE_CODES) {
    assert.equal(jobFailureTitle(code), null);
    assert.deepEqual(decideTerminalFailure(code), { action: "fail" });
    const gm = turnGmView({
      ...turn,
      planCall: { status: "failed", trigger: "no_thread", model: null, failureCode: code },
      checkDecision: { status: "failed", model: null, failureCode: code },
      records: { status: "failed", model: null, failureCode: code },
    });
    assert.deepEqual(
      [gm.planCall.failureCode, gm.checkDecision.failureCode, gm.records.failureCode],
      [code, code, code],
    );
  }

  const routeValues = Object.values(ROUTE_ERROR_CODES);
  assert.equal(new Set(routeValues).size, routeValues.length, "route values distinct");
  assert.equal(routeValues.includes("too_many_jobs"), false, "too_many_jobs stays internal");
  assert.equal(routeValues.includes("unsupported_action"), false, "unsupported_action client-only");
  assert.equal(mapApiError(400, { error: "unsupported_action" }).kind, "unsupported_action");
  for (const code of routeValues) {
    for (const status of scan.routeStatuses.get(code)) {
      const body = { error: code, message: "Server detail label.", maxBytes: CORE_BACKUP_MAX_BYTES };
      const mapped = mapApiError(status, body);
      assert.equal(mapped.code, code);
      assert.ok(mapped.kind.length > 0 && mapped.message.length > 0);
      assert.notEqual(mapped.message, "The request failed.");
      assert.ok(mapApiError(status, { error: code, maxBytes: CORE_BACKUP_MAX_BYTES }).message.length > 0);
    }
  }
  assert.equal(mapApiError(409, { error: ROUTE_ERROR_CODES.headConflict }).kind, "head_conflict");
  assert.equal(mapApiError(409, { error: ROUTE_ERROR_CODES.jobRunning }).kind, "job_running");
  assert.equal(mapApiError(503, { error: ROUTE_ERROR_CODES.publicationUnverified }).kind, "unverified");
  assert.equal(mapApiError(413, { error: ROUTE_ERROR_CODES.backupTooLarge }).kind, "backup_too_large");
  assert.equal(mapApiError(400, { error: ROUTE_ERROR_CODES.invalidInput }).kind, "validation");
  assert.equal(mapApiError(500, { error: ROUTE_ERROR_CODES.importFailed }).kind, "import_failed");
  assert.equal(mapApiError(429, { error: ROUTE_ERROR_CODES.busy }).kind, "busy");
});

test("turn note draft storage keys are scoped per campaign and turn", () => {
  const turnA = "tavola:turn:00000000-0000-4000-8000-00000000000a";
  const turnB = "tavola:turn:00000000-0000-4000-8000-00000000000b";
  const key = turnNoteDraftStorageKey(CAMPAIGN_ID, turnA);
  assert.equal(key, turnNoteDraftStorageKey(CAMPAIGN_ID, turnA));
  assert.notEqual(key, turnNoteDraftStorageKey(OTHER_CAMPAIGN_ID, turnA), "campaign scopes the key");
  assert.notEqual(key, turnNoteDraftStorageKey(CAMPAIGN_ID, turnB), "turn scopes the key");
  assert.notEqual(key, composerStorageKey(CAMPAIGN_ID));
  assert.notEqual(key, correctionDraftsStorageKey(CAMPAIGN_ID));
  assert.notEqual(key, actStorageKey(CAMPAIGN_ID));
});

test("turn note text validation trims outer ends and counts code points", () => {
  // Outer ends are trimmed. Internal whitespace and line breaks are preserved.
  assert.deepEqual(validateTurnNoteText("  Line one.\n\nLine two  spaced.  "), {
    ok: true,
    value: "Line one.\n\nLine two  spaced.",
  });
  // Blank input is not a saved note.
  assert.deepEqual(validateTurnNoteText(""), { ok: false, error: "empty" });
  assert.deepEqual(validateTurnNoteText("   \n\t "), { ok: false, error: "empty" });
  // 500 BMP code points pass; 501 fail.
  assert.deepEqual(validateTurnNoteText("x".repeat(500)), { ok: true, value: "x".repeat(500) });
  assert.deepEqual(validateTurnNoteText("x".repeat(501)), { ok: false, error: "too_long" });
  // Astral characters count as one code point each. 500 emoji take 1,000
  // UTF-16 units and still pass; 501 fail.
  const astral500 = "\u{1F31F}".repeat(500);
  assert.equal(astral500.length, 1000, "500 astral characters are 1,000 UTF-16 units");
  assert.deepEqual(validateTurnNoteText(astral500), { ok: true, value: astral500 });
  assert.deepEqual(validateTurnNoteText("\u{1F31F}".repeat(501)), { ok: false, error: "too_long" });
  // Trimming runs before the count, so outer spaces do not spend the bound.
  assert.deepEqual(validateTurnNoteText(`  ${"x".repeat(500)}  `), {
    ok: true,
    value: "x".repeat(500),
  });
});

test("turn feedback desired values toggle ratings and keep the note independent", () => {
  // With no confirmed feedback, selecting a thumb sets it with no note.
  assert.deepEqual(desiredForRatingToggle(null, "up"), { rating: "up", note: null });
  // Selecting the active thumb clears the rating.
  const upOnly = { rating: "up", note: null, feedbackRevision: 1 };
  assert.deepEqual(desiredForRatingToggle(upOnly, "up"), { rating: null, note: null });
  // Selecting the other thumb switches the rating. The note does not change.
  const noted = { rating: "up", note: "Keep me.", feedbackRevision: 2 };
  assert.deepEqual(desiredForRatingToggle(noted, "down"), { rating: "down", note: "Keep me." });
  assert.deepEqual(desiredForRatingToggle(noted, "up"), { rating: null, note: "Keep me." });
  // A note save keeps the confirmed rating.
  assert.deepEqual(desiredForNoteSave(noted, "New text."), { rating: "up", note: "New text." });
  assert.deepEqual(desiredForNoteSave(null, "First note."), { rating: null, note: "First note." });
  // A note delete leaves the rating unchanged.
  assert.deepEqual(desiredForNoteDelete(noted), { rating: "up", note: null });
  assert.deepEqual(desiredForNoteDelete(null), { rating: null, note: null });
});

test("turn feedback error mapping separates conflicts from a full annotation store", () => {
  const full = mapApiError(409, { error: "annotations_full" });
  assert.equal(full.kind, "annotations_full");
  assert.match(full.message, /no room for more notes/i);
  // A stale feedback revision returns 409 conflict with the current feedback
  // in the body. The client reads the current value with a fresh GET and
  // never overwrites silently.
  const conflict = mapApiError(409, {
    error: "conflict",
    feedback: { rating: "down", note: "Current.", feedbackRevision: 2 },
    message: "The feedback changed elsewhere. Reload it and try again.",
  });
  assert.equal(conflict.kind, "conflict");
  assert.equal(conflict.status, 409);
  assert.equal(conflict.message, "The feedback changed elsewhere. Reload it and try again.");
});

test("turn feedback response parsing accepts only the public shape", () => {
  assert.equal(parseTurnFeedbackResponse({ feedback: null }), null);
  assert.deepEqual(
    parseTurnFeedbackResponse({ feedback: { rating: "up", note: "Note.", feedbackRevision: 3 } }),
    { rating: "up", note: "Note.", feedbackRevision: 3 },
  );
  assert.deepEqual(
    parseTurnFeedbackResponse({ feedback: { rating: null, note: "Note only.", feedbackRevision: 1 } }),
    { rating: null, note: "Note only.", feedbackRevision: 1 },
  );
  const badPayloads = [
    null,
    5,
    "feedback",
    {},
    { feedback: 5 },
    { feedback: { rating: "sideways", note: null, feedbackRevision: 1 } },
    { feedback: { rating: "up", note: 5, feedbackRevision: 1 } },
    { feedback: { rating: "up", note: "x", feedbackRevision: 0 } },
    { feedback: { rating: "up", note: "x", feedbackRevision: -1 } },
    { feedback: { rating: "up", note: "x", feedbackRevision: 1.5 } },
    { feedback: { rating: "up", note: "x", feedbackRevision: "1" } },
    { feedback: { note: "x", feedbackRevision: 1 } },
  ];
  for (const payload of badPayloads) {
    assert.throws(
      () => parseTurnFeedbackResponse(payload),
      (error) => {
        assert.ok(error instanceof TavolaApiError, "a TavolaApiError is thrown");
        assert.equal(error.mapped.kind, "request");
        return true;
      },
      `payload ${JSON.stringify(payload)} is refused`,
    );
  }
});

// --- Speaker labels client tests ---

test("speaker label display text maps every speaker kind without raw ids", () => {
  const npcs = [
    { id: "npc:1", name: "Bram", knownToPlayer: true },
    { id: "npc:2", name: "Hooded figure", knownToPlayer: false },
  ];
  assert.equal(speakerLabelText("you", npcs), "You");
  assert.equal(speakerLabelText("you", npcs), SPEAKER_LABEL_YOU);
  assert.equal(speakerLabelText("npc:1", npcs), "Bram");
  // A hidden NPC and a missing id both degrade to the neutral treatment.
  assert.equal(speakerLabelText("npc:2", npcs), "Not sure");
  assert.equal(speakerLabelText("npc:2", npcs), SPEAKER_LABEL_NOT_SURE);
  assert.equal(speakerLabelText("npc:99", npcs), "Not sure");
  assert.equal(speakerLabelText("unknown", npcs), "Not sure");
  assert.equal(speakerLabelText("narration", npcs), "Not spoken");
  assert.equal(speakerLabelText("narration", npcs), SPEAKER_LABEL_NOT_SPOKEN);
  // No label ever shows a raw id.
  for (const speaker of ["you", "npc:1", "npc:2", "npc:99", "unknown", "narration"]) {
    assert.ok(!speakerLabelText(speaker, npcs).includes("npc:"), speaker);
  }
});

test("speaker quote displays render only ready views", () => {
  const npcs = [{ id: "npc:1", name: "Bram", knownToPlayer: true }];
  const ready = {
    status: "ready",
    quotes: [
      { q: 1, speaker: "npc:1" },
      { q: 2, speaker: "you" },
    ],
    reason: null,
    failureCode: null,
    retryAvailable: false,
    busy: false,
  };
  assert.deepEqual(speakerQuoteDisplays(ready, npcs), [
    { q: 1, label: "Bram" },
    { q: 2, label: "You" },
  ]);
  assert.deepEqual(speakerQuoteDisplays(null, npcs), []);
  assert.deepEqual(speakerQuoteDisplays({ ...ready, status: "pending", quotes: [] }, npcs), []);
});

test("speaker correction choices offer known candidates and never hidden NPCs", () => {
  const prose = '"Steady now," Bram says. "Always."';
  const snapshot = {
    npcs: [
      { id: "npc:1", name: "Bram", knownToPlayer: true, status: "active" },
      { id: "npc:2", name: "Hooded figure", knownToPlayer: false, status: "active" },
      { id: "npc:3", name: "Elsewhere Nell", knownToPlayer: true, status: "active" },
    ],
    scene: { presentIds: ["npc:1", "npc:2"] },
  };
  const choices = speakerCorrectionChoices(prose, snapshot);
  assert.deepEqual(
    choices.map((choice) => choice.speaker),
    ["you", "npc:1", "unknown", "narration"],
  );
  assert.deepEqual(
    choices.map((choice) => choice.label),
    ["You", "Bram", "Someone you don't know yet", "Nobody, it's narration"],
  );
  // Quote-free or unsupported prose yields no choices.
  assert.deepEqual(speakerCorrectionChoices("No quotes here.", snapshot), []);
  assert.deepEqual(speakerCorrectionChoices('"cross\u201D', snapshot), []);
});

test("labelled story paragraphs match storyParagraphs exactly when no labels are given", () => {
  const cases = [
    "Plain paragraph.",
    "  Leading and trailing spaces.  ",
    "First.\n\nSecond paragraph.\n\n\n\nThird.",
    "Text with *italic words* inside.",
    '"Quoted line." and *italic "quoted italic"* text.',
    "*open italic",
    "2 * 3 = 6",
    "**double asterisk** case",
    "",
    "\n\n",
  ];
  for (const prose of cases) {
    const plain = storyParagraphs(prose);
    const labelled = labelledStoryParagraphs(prose, []);
    assert.equal(labelled.length, plain.length, JSON.stringify(prose));
    for (let index = 0; index < plain.length; index += 1) {
      assert.equal(labelled[index].text, plain[index].text, JSON.stringify(prose));
      assert.deepEqual(
        labelled[index].pieces.map((piece) => ({ text: piece.text, italic: piece.italic })),
        plain[index].segments,
        `${JSON.stringify(prose)} paragraph ${index}`,
      );
      assert.ok(labelled[index].pieces.every((piece) => piece.labelAfterQ === null));
    }
  }
});

test("labelled story paragraphs attach labels after closing quotes and keep text identical", () => {
  const cases = [
    '"One."\n\n"Two."',
    '  "Trimmed."  \n\n\nNext *italic "quoted"* tail.',
    '"A" and "B" and "C".',
    '*She said "hi"* and "bye."',
    '"Hi," he said, "bye."',
    'He said "Hello." and *left*.\n\n"Second" paragraph.',
  ];
  for (const prose of cases) {
    const scan = scanQuoteSpans(prose);
    assert.equal(scan.ok, true, JSON.stringify(prose));
    const qs = scan.spans.map((span) => span.q);
    const plain = storyParagraphs(prose);
    const labelled = labelledStoryParagraphs(prose, qs);
    assert.equal(labelled.length, plain.length, JSON.stringify(prose));
    const seenLabels = [];
    for (let index = 0; index < plain.length; index += 1) {
      // Concatenated text and per-character italic flags stay identical.
      assert.equal(
        labelled[index].pieces.map((piece) => piece.text).join(""),
        plain[index].segments.map((segment) => segment.text).join(""),
        `${JSON.stringify(prose)} paragraph ${index} text`,
      );
      const labelledMask = labelled[index].pieces.flatMap((piece) =>
        Array(piece.text.length).fill(piece.italic),
      );
      const plainMask = plain[index].segments.flatMap((segment) =>
        Array(segment.text.length).fill(segment.italic),
      );
      assert.deepEqual(labelledMask, plainMask, `${JSON.stringify(prose)} paragraph ${index} italics`);
      for (const piece of labelled[index].pieces) {
        if (piece.labelAfterQ !== null) {
          seenLabels.push(piece.labelAfterQ);
          // The label sits immediately after the quote's closing quote.
          assert.match(piece.text, /["\u201D]$/u, `${JSON.stringify(prose)} q${piece.labelAfterQ}`);
        }
      }
    }
    assert.deepEqual(
      seenLabels.sort((a, b) => a - b),
      qs,
      JSON.stringify(prose),
    );
  }
});

test("labelled story paragraphs label only the requested quotes", () => {
  const prose = '"One." and "Two."';
  const labelled = labelledStoryParagraphs(prose, [2]);
  const labels = labelled.flatMap((paragraph) =>
    paragraph.pieces.filter((piece) => piece.labelAfterQ !== null).map((piece) => piece.labelAfterQ),
  );
  assert.deepEqual(labels, [2]);
  // The unlabelled quote still renders its exact text.
  assert.equal(
    labelled.map((paragraph) => paragraph.pieces.map((piece) => piece.text).join("")).join(""),
    storyParagraphs(prose)
      .map((paragraph) => paragraph.segments.map((segment) => segment.text).join(""))
      .join(""),
  );
});

// --- Book-style speaker prose (UX item 7) ---

test("speaker prose paragraphs isolate each labelled quote's words in quoteQ pieces", () => {
  const prose = '"Hello," she said. "Goodbye."\n\nNarration *italic "quoted"* tail.';
  const paragraphs = speakerProseParagraphs(prose, [1, 2, 3]);
  assert.equal(paragraphs.length, 2);
  // Paragraph 1: two quotes, each isolated in its own quoteQ pieces.
  const p1 = paragraphs[0];
  const q1Pieces = p1.pieces.filter((piece) => piece.quoteQ === 1);
  const q2Pieces = p1.pieces.filter((piece) => piece.quoteQ === 2);
  assert.equal(q1Pieces.map((piece) => piece.text).join(""), '"Hello,"');
  assert.equal(q2Pieces.map((piece) => piece.text).join(""), '"Goodbye."');
  // Non-quote text has quoteQ null.
  assert.ok(p1.pieces.some((piece) => piece.quoteQ === null && piece.text.includes("she said")));
  // Paragraph 2: the quote inside italics still gets its quoteQ.
  const p2 = paragraphs[1];
  const q3Pieces = p2.pieces.filter((piece) => piece.quoteQ === 3);
  assert.equal(q3Pieces.map((piece) => piece.text).join(""), '"quoted"');
  assert.ok(q3Pieces.every((piece) => piece.italic === true));
  // Concatenated text matches storyParagraphs exactly.
  const plain = storyParagraphs(prose);
  for (let index = 0; index < plain.length; index += 1) {
    assert.equal(
      paragraphs[index].pieces.map((piece) => piece.text).join(""),
      plain[index].segments.map((segment) => segment.text).join(""),
      `paragraph ${index}`,
    );
  }
});

test("speaker prose paragraphs match storyParagraphs when no labels are given", () => {
  const cases = [
    "Plain paragraph.",
    '"Quoted line." and *italic "quoted italic"* text.',
    "First.\n\nSecond paragraph.",
    "",
  ];
  for (const prose of cases) {
    const plain = storyParagraphs(prose);
    const labelled = speakerProseParagraphs(prose, []);
    assert.equal(labelled.length, plain.length, JSON.stringify(prose));
    for (let index = 0; index < plain.length; index += 1) {
      assert.deepEqual(
        labelled[index].pieces.map((piece) => ({ text: piece.text, italic: piece.italic })),
        plain[index].segments,
        `${JSON.stringify(prose)} paragraph ${index}`,
      );
      assert.ok(labelled[index].pieces.every((piece) => piece.quoteQ === null));
    }
  }
});

test("speaker prose paragraph Qs lists distinct quote numbers in piece order", () => {
  const prose = '"A" and "B" and "A again".';
  const paragraphs = speakerProseParagraphs(prose, [1, 2, 3]);
  assert.deepEqual(speakerProseParagraphQs(paragraphs[0]), [1, 2, 3]);
  // A paragraph with no labelled quotes returns an empty list.
  const plain = speakerProseParagraphs("No quotes here.", []);
  assert.deepEqual(speakerProseParagraphQs(plain[0]), []);
});

test("speaker name entry resolves You and known NPCs, never hidden or unknown labels", () => {
  const people = [
    { id: "npc:1", known: true, name: "Maren Ost", label: "Maren Ost" },
    { id: "npc:2", known: false, name: "Hooded figure", label: "Hooded figure" },
    { id: "npc:3", known: true, name: "Twin", label: "Twin" },
    { id: "npc:4", known: true, name: "Twin", label: "Twin" },
  ];
  assert.deepEqual(speakerNameEntryForLabel("You", people), {
    label: "You",
    personId: "player",
    kind: "you",
  });
  assert.deepEqual(speakerNameEntryForLabel("Maren Ost", people), {
    label: "Maren Ost",
    personId: "npc:1",
    kind: "npc",
  });
  // Not sure, Not spoken, hidden, unknown, and ambiguous labels resolve null.
  assert.equal(speakerNameEntryForLabel("Not sure", people), null);
  assert.equal(speakerNameEntryForLabel("Not spoken", people), null);
  assert.equal(speakerNameEntryForLabel("Hooded figure", people), null, "hidden person never resolves");
  assert.equal(speakerNameEntryForLabel("Stranger", people), null, "unknown name resolves null");
  assert.equal(speakerNameEntryForLabel("Twin", people), null, "ambiguous duplicate names resolve null");
  assert.equal(speakerNameEntryForLabel("", people), null);
  assert.equal(speakerNameEntryForLabel(null, people), null);
});

test("speaker name lines group single, mixed, continuing, and unknown-only paragraphs", () => {
  const people = [
    { id: "npc:1", known: true, name: "Maren Ost", label: "Maren Ost" },
    { id: "npc:2", known: true, name: "Bram", label: "Bram" },
  ];
  // Single known speaker: one name, not continuing.
  // Mixed: two names in quote order.
  // Continuing: same single speaker as previous paragraph -> sr-only.
  // Unknown/narration only: no name line.
  const lines = speakerNameLinesForParagraphs(
    [
      [{ q: 1, label: "Maren Ost" }],
      [
        { q: 1, label: "Maren Ost" },
        { q: 2, label: "You" },
      ],
      [{ q: 1, label: "Maren Ost" }],
      [{ q: 1, label: "Maren Ost" }],
      [{ q: 1, label: "Not sure" }],
      [{ q: 1, label: "Not spoken" }],
      [
        { q: 1, label: "Not sure" },
        { q: 2, label: "Not spoken" },
      ],
      [{ q: 1, label: "Bram" }],
    ],
    people,
  );
  assert.equal(lines.length, 8);
  // P1: single Maren, visible.
  assert.deepEqual(
    lines[0].names.map((n) => n.label),
    ["Maren Ost"],
  );
  assert.equal(lines[0].continuing, false);
  // P2: Maren + You, visible (two names).
  assert.deepEqual(
    lines[1].names.map((n) => n.label),
    ["Maren Ost", "You"],
  );
  assert.equal(lines[1].continuing, false);
  // P3: single Maren, but previous had two -> visible.
  assert.deepEqual(
    lines[2].names.map((n) => n.label),
    ["Maren Ost"],
  );
  assert.equal(lines[2].continuing, false);
  // P4: single Maren, previous was single Maren -> continuing (sr-only).
  assert.deepEqual(
    lines[3].names.map((n) => n.label),
    ["Maren Ost"],
  );
  assert.equal(lines[3].continuing, true);
  // P5: Not sure only -> no name line.
  assert.deepEqual(lines[4].names, []);
  assert.equal(lines[4].continuing, false);
  // P6: Not spoken only -> no name line.
  assert.deepEqual(lines[5].names, []);
  // P7: Not sure + Not spoken -> no name line.
  assert.deepEqual(lines[6].names, []);
  // P8: Bram after unknown-only paragraphs -> visible (not continuing).
  assert.deepEqual(
    lines[7].names.map((n) => n.label),
    ["Bram"],
  );
  assert.equal(lines[7].continuing, false);
});

test("speaker name lines dedup repeated speakers within one paragraph", () => {
  const people = [{ id: "npc:1", known: true, name: "Maren Ost", label: "Maren Ost" }];
  const lines = speakerNameLinesForParagraphs(
    [
      [
        { q: 1, label: "Maren Ost" },
        { q: 2, label: "Maren Ost" },
        { q: 3, label: "Maren Ost" },
      ],
    ],
    people,
  );
  assert.deepEqual(
    lines[0].names.map((n) => n.label),
    ["Maren Ost"],
  );
  assert.equal(lines[0].continuing, false);
});

test("speaker choice copy uses the Who said this dialog labels", () => {
  assert.equal(SPEAKER_CHOICE_LABEL_UNKNOWN, "Someone you don't know yet");
  assert.equal(SPEAKER_CHOICE_LABEL_NARRATION, "Nobody, it's narration");
});

test("speaker quote link instruction is the hidden aria-describedby text", () => {
  assert.equal(SPEAKER_QUOTE_LINK_INSTRUCTION, "Who said this? Activate to change the speaker.");
});

test("speaker quote key action: Enter and Space toggle the dialog with focus moves", () => {
  // Enter on a closed quote link opens the dialog and focuses the first choice.
  assert.deepEqual(speakerQuoteKeyAction({ key: "Enter", q: 1, openQ: null, insideDialog: false }), {
    openQ: 1,
    focusTarget: "first-choice",
    handled: true,
  });
  // Space does the same.
  assert.deepEqual(speakerQuoteKeyAction({ key: " ", q: 1, openQ: null, insideDialog: false }), {
    openQ: 1,
    focusTarget: "first-choice",
    handled: true,
  });
  // Enter on an open quote link closes the dialog and keeps focus on the quote.
  assert.deepEqual(speakerQuoteKeyAction({ key: "Enter", q: 1, openQ: 1, insideDialog: false }), {
    openQ: null,
    focusTarget: "quote",
    handled: true,
  });
  // Enter on a different quote link opens that quote's dialog.
  assert.deepEqual(speakerQuoteKeyAction({ key: "Enter", q: 2, openQ: 1, insideDialog: false }), {
    openQ: 2,
    focusTarget: "first-choice",
    handled: true,
  });
});

test("speaker quote key action: Escape closes the dialog and returns focus honestly", () => {
  // Escape inside the dialog closes and returns focus to the quote link.
  assert.deepEqual(speakerQuoteKeyAction({ key: "Escape", q: 1, openQ: 1, insideDialog: true }), {
    openQ: null,
    focusTarget: "quote",
    handled: true,
  });
  // Escape on the quote link while its dialog is open closes without a focus move.
  assert.deepEqual(speakerQuoteKeyAction({ key: "Escape", q: 1, openQ: 1, insideDialog: false }), {
    openQ: null,
    focusTarget: null,
    handled: true,
  });
  // Escape when this quote's dialog is not open is not handled.
  assert.deepEqual(speakerQuoteKeyAction({ key: "Escape", q: 1, openQ: null, insideDialog: true }), {
    openQ: null,
    focusTarget: null,
    handled: false,
  });
  assert.deepEqual(speakerQuoteKeyAction({ key: "Escape", q: 1, openQ: 2, insideDialog: true }), {
    openQ: 2,
    focusTarget: null,
    handled: false,
  });
});

test("speaker quote key action: other keys and dialog-internal keys are left to the browser", () => {
  // Tab inside the dialog is not consumed: normal tab order reaches choices.
  assert.deepEqual(speakerQuoteKeyAction({ key: "Tab", q: 1, openQ: 1, insideDialog: true }), {
    openQ: 1,
    focusTarget: null,
    handled: false,
  });
  // Enter inside the dialog is not consumed: the focused choice button acts.
  assert.deepEqual(speakerQuoteKeyAction({ key: "Enter", q: 1, openQ: 1, insideDialog: true }), {
    openQ: 1,
    focusTarget: null,
    handled: false,
  });
  // Arrow keys on the quote link are not consumed.
  assert.deepEqual(speakerQuoteKeyAction({ key: "ArrowDown", q: 1, openQ: null, insideDialog: false }), {
    openQ: null,
    focusTarget: null,
    handled: false,
  });
  // A letter key on the quote link is not consumed.
  assert.deepEqual(speakerQuoteKeyAction({ key: "a", q: 1, openQ: null, insideDialog: false }), {
    openQ: null,
    focusTarget: null,
    handled: false,
  });
});

test("speaker pending focus survives an earlier commit's effect and applies once mounted", () => {
  const keyResult = speakerQuoteKeyAction({ key: "Enter", q: 2, openQ: null, insideDialog: false });
  assert.equal(keyResult.focusTarget, "first-choice");

  const quoteLink = { name: "speaker-label-q2", isConnected: true };
  const firstChoice = { name: "speaker-choice-q2-you", isConnected: true, focusBlocked: false };
  const focusState = { active: quoteLink };
  const focusCalls = [];
  firstChoice.focus = () => {
    focusCalls.push("first-choice");
    if (!firstChoice.focusBlocked) focusState.active = firstChoice;
  };
  let pending = { q: 2, target: keyResult.focusTarget };

  // One post-commit pass, mirroring the component effect: only clear the
  // request when the pure decision says clear, or after focus lands on target.
  const runEffect = (target) => {
    if (pending === null) return;
    const active = focusState.active;
    const focusIsLost = active === null || active.isConnected === false;
    const action = speakerPendingFocusAction({
      targetReady: target != null && target.isConnected,
      activeIsTarget: target != null && active === target,
      activeIsOrigin: focusIsLost || active === quoteLink,
    });
    if (action === "wait") return;
    if (action === "clear") {
      pending = null;
      return;
    }
    target.focus();
    if (focusState.active === target) pending = null;
  };

  // Earlier commit's passive effect flushes after Enter but before the dialog
  // mounts: target is missing, so the request must stay pending and unfocused.
  runEffect(null);
  assert.deepEqual(pending, { q: 2, target: "first-choice" });
  assert.equal(focusState.active, quoteLink);
  assert.deepEqual(focusCalls, []);

  // Dialog mounts while focus() cannot move focus yet: the request is still
  // not consumed because focus did not land on the target.
  firstChoice.focusBlocked = true;
  runEffect(firstChoice);
  assert.deepEqual(pending, { q: 2, target: "first-choice" });
  assert.equal(focusState.active, quoteLink);
  firstChoice.focusBlocked = false;

  // Focus can apply on a later commit: the still-pending request focuses the
  // first choice and then clears itself.
  runEffect(firstChoice);
  assert.equal(pending, null);
  assert.equal(focusState.active, firstChoice);
  assert.deepEqual(focusCalls, ["first-choice", "first-choice"]);

  // Later renders do not re-focus once the request has been consumed.
  runEffect(firstChoice);
  assert.deepEqual(focusCalls, ["first-choice", "first-choice"]);

  // A fresh keyboard open whose target is not ready yet yields to a player
  // who deliberately moves focus elsewhere before it mounts.
  pending = { q: 2, target: "first-choice" };
  const composer = { name: "composer", isConnected: true };
  focusState.active = composer;
  runEffect(null);
  assert.equal(pending, null);
  assert.equal(focusState.active, composer);
  assert.deepEqual(focusCalls, ["first-choice", "first-choice"]);
});

test("speaker pending focus never overrides later deliberate focus or re-focuses", () => {
  // Focus already on the target: clear without calling focus again.
  assert.equal(
    speakerPendingFocusAction({ targetReady: true, activeIsTarget: true, activeIsOrigin: true }),
    "clear",
  );
  // Player moved focus elsewhere before or after target mount: clear, never focus.
  assert.equal(
    speakerPendingFocusAction({ targetReady: false, activeIsTarget: false, activeIsOrigin: false }),
    "clear",
  );
  assert.equal(
    speakerPendingFocusAction({ targetReady: true, activeIsTarget: false, activeIsOrigin: false }),
    "clear",
  );
  // Focus lost (null/body/host) still counts as at origin for an open request.
  assert.equal(
    speakerPendingFocusAction({ targetReady: false, activeIsTarget: false, activeIsOrigin: true }),
    "wait",
  );
  assert.equal(
    speakerPendingFocusAction({ targetReady: true, activeIsTarget: false, activeIsOrigin: true }),
    "focus",
  );
});

test("speaker poll helpers bound ticks to one second and the window to 30 elapsed seconds", () => {
  assert.equal(SPEAKER_POLL_INTERVAL_MS, 1000);
  assert.equal(SPEAKER_POLL_WINDOW_MS, 30000);
  assert.equal(speakerPollTickDue(1000, 0), true);
  assert.equal(speakerPollTickDue(999, 0), false);
  assert.equal(speakerPollTickDue(5500, 4500), true);
  assert.equal(speakerPollTickDue(5499, 4500), false);
  // The window uses elapsed time, so slow ticks never stretch the poll.
  assert.equal(speakerPollWindowOpen(29999, 0), true);
  assert.equal(speakerPollWindowOpen(30000, 0), false);
  assert.equal(speakerPollWindowOpen(49999, 20000), true);
  assert.equal(speakerPollWindowOpen(50000, 20000), false);
  // Only pending continues; every other status stops the poll.
  assert.equal(speakerPollContinues("pending"), true);
  for (const status of ["off", "idle", "ready", "failed"]) {
    assert.equal(speakerPollContinues(status), false, status);
  }
});

test("speaker label responses apply only to the currently displayed Turn", () => {
  const readyView = {
    status: "ready",
    quotes: [{ q: 1, speaker: "you" }],
    reason: null,
    failureCode: null,
    retryAvailable: false,
    busy: false,
  };
  const current = { turnId: "turn-a", labels: null };
  assert.deepEqual(reduceSpeakerLabelsResponse(current, { turnId: "turn-a", labels: readyView }), {
    turnId: "turn-a",
    labels: readyView,
  });
  // A late response for an old Turn never labels the newly selected Turn.
  const afterSwitch = { turnId: "turn-b", labels: null };
  assert.deepEqual(
    reduceSpeakerLabelsResponse(afterSwitch, { turnId: "turn-a", labels: readyView }),
    afterSwitch,
  );
  const none = { turnId: null, labels: null };
  assert.deepEqual(reduceSpeakerLabelsResponse(none, { turnId: "turn-a", labels: readyView }), none);
});

test("speaker epoch responses apply from the empty initial state and guard stale replies", () => {
  const pendingView = {
    status: "pending",
    quotes: [],
    reason: null,
    failureCode: null,
    retryAvailable: false,
    busy: false,
  };
  const readyView = {
    status: "ready",
    quotes: [
      { q: 1, speaker: "npc:1" },
      { q: 2, speaker: "unknown" },
      { q: 3, speaker: "narration" },
    ],
    reason: null,
    failureCode: null,
    retryAvailable: false,
    busy: false,
  };
  const epochKey = "camp\u0000turn-a\u0000conn-1";
  const current = { key: epochKey, turnId: "turn-a", enabled: true };
  // The hook starts from this exact initial state. The first ensure response
  // must apply: a pending view that never reaches the state would keep the
  // display at plain prose forever, which is the regression this test guards.
  const initial = { key: "", view: null };
  const afterEnsure = reduceSpeakerEpochResponse(initial, current, epochKey, {
    turnId: "turn-a",
    labels: pendingView,
  });
  assert.deepEqual(afterEnsure, { key: epochKey, view: pendingView });
  // The later ready status replaces the pending view inside the same epoch.
  const afterReady = reduceSpeakerEpochResponse(afterEnsure, current, epochKey, {
    turnId: "turn-a",
    labels: readyView,
  });
  assert.deepEqual(afterReady, { key: epochKey, view: readyView });
  // A late reply for an old Turn never labels the newly displayed Turn.
  const switched = { key: "camp\u0000turn-b\u0000conn-1", turnId: "turn-b", enabled: true };
  assert.equal(
    reduceSpeakerEpochResponse(afterReady, switched, switched.key, {
      turnId: "turn-a",
      labels: readyView,
    }),
    afterReady,
  );
  // A response from an earlier epoch never overwrites the current epoch.
  assert.equal(
    reduceSpeakerEpochResponse(afterReady, current, "camp\u0000turn-a\u0000conn-0", {
      turnId: "turn-a",
      labels: readyView,
    }),
    afterReady,
  );
  // Disabled inputs (Off, inactive tab, no Turn) leave the state untouched.
  assert.equal(
    reduceSpeakerEpochResponse(afterReady, { ...current, enabled: false }, epochKey, {
      turnId: "turn-a",
      labels: readyView,
    }),
    afterReady,
  );
  assert.equal(
    reduceSpeakerEpochResponse(afterReady, { ...current, turnId: null }, epochKey, {
      turnId: "turn-a",
      labels: readyView,
    }),
    afterReady,
  );
});

test("speaker correction state tracks each quote independently", () => {
  const idle = { savingQs: [], errors: {} };
  const started = speakerCorrectionStarted(idle, 2);
  assert.deepEqual(started, { savingQs: [2], errors: {} });
  assert.deepEqual(speakerCorrectionSucceeded(started, 2), idle);
  // Overlapping different-quote saves keep per-quote state.
  const both = speakerCorrectionStarted(started, 3);
  assert.deepEqual(both, { savingQs: [2, 3], errors: {} });
  // One quote settles while the other still saves.
  const afterFirst = speakerCorrectionSucceeded(both, 2);
  assert.deepEqual(afterFirst, { savingQs: [3], errors: {} });
  assert.deepEqual(speakerCorrectionSucceeded(afterFirst, 3), idle);
  // Failure keeps a bounded local error for the targeted quote only.
  const failed = speakerCorrectionFailed(both, 2, "Not saved.");
  assert.deepEqual(failed, { savingQs: [3], errors: { 2: "Not saved." } });
  // A retry of the failed quote clears its own error and keeps the other.
  const retried = speakerCorrectionStarted(failed, 2);
  assert.deepEqual(retried, { savingQs: [3, 2], errors: {} });
  // Settling an unknown quote changes nothing.
  assert.deepEqual(speakerCorrectionSucceeded(idle, 9), idle);
  assert.deepEqual(speakerCorrectionFailed(idle, 9, "Other."), { savingQs: [], errors: { 9: "Other." } });
});

test("speaker label status notes and retry offers follow the view", () => {
  const base = { quotes: [], reason: null, failureCode: null, retryAvailable: false, busy: false };
  assert.equal(speakerLabelStatusNote(null), null);
  assert.equal(speakerLabelStatusNote({ ...base, status: "off" }), null);
  assert.equal(speakerLabelStatusNote({ ...base, status: "pending" }), null);
  assert.equal(speakerLabelStatusNote({ ...base, status: "ready" }), null);
  assert.equal(speakerLabelStatusNote({ ...base, status: "idle", busy: true }), null);
  assert.match(
    speakerLabelStatusNote({ ...base, status: "idle", reason: "unsupported_quotes" }),
    /quote layout/,
  );
  const full = speakerLabelStatusNote({ ...base, status: "failed", reason: "annotations_full" });
  assert.match(full, /no room/i);
  assert.match(full, /story is saved/);
  assert.match(
    speakerLabelStatusNote({ ...base, status: "failed", reason: "transient", retryAvailable: true }),
    /story is saved/,
  );
  assert.match(
    speakerLabelStatusNote({ ...base, status: "failed", failureCode: "invalid_response" }),
    /model reply/,
  );
  assert.match(
    speakerLabelStatusNote({ ...base, status: "failed", failureCode: "prompt_capacity" }),
    /model context/,
  );
  // Retry offers.
  assert.equal(speakerLabelOffersRetry(null), false);
  assert.equal(
    speakerLabelOffersRetry({
      ...base,
      status: "failed",
      failureCode: "invalid_response",
      retryAvailable: true,
    }),
    true,
  );
  assert.equal(speakerLabelOffersRetry({ ...base, status: "failed", reason: "annotations_full" }), false);
  assert.equal(speakerLabelOffersRetry({ ...base, status: "idle", reason: "unsupported_quotes" }), false);
  assert.equal(speakerLabelOffersRetry({ ...base, status: "idle", busy: true }), false);
  assert.equal(speakerLabelOffersRetry({ ...base, status: "idle", retryAvailable: true }), true);
  assert.equal(speakerLabelOffersRetry({ ...base, status: "ready" }), false);
  assert.equal(speakerLabelOffersRetry({ ...base, status: "pending" }), false);
});

test("speaker connection settings helpers stage Off distinctly from no edit", () => {
  const stored = { ...fullFields(), narratorConnectionId: "conn-1", speakerConnectionId: null };
  assert.equal(settingsHasSpeakerConnectionChange(stored, null), false);
  assert.equal(buildSettingsSpeakerConnectionPatch(stored, null, 7), null);
  // Staging a connection is a change and builds a patch.
  const pending = applyPendingSpeakerConnectionChange(null, CAMPAIGN_ID, "conn-spk");
  assert.equal(settingsHasSpeakerConnectionChange(stored, pending), true);
  assert.deepEqual(buildSettingsSpeakerConnectionPatch(stored, pending, 7), {
    expectedRevision: 7,
    speakerConnectionId: "conn-spk",
  });
  // Staging Off on a campaign that has a connection is a change; null means Off.
  const storedOn = { ...stored, speakerConnectionId: "conn-spk" };
  const pendingOff = applyPendingSpeakerConnectionChange(null, CAMPAIGN_ID, null);
  assert.equal(settingsHasSpeakerConnectionChange(storedOn, pendingOff), true);
  assert.deepEqual(buildSettingsSpeakerConnectionPatch(storedOn, pendingOff, 3), {
    expectedRevision: 3,
    speakerConnectionId: null,
  });
  // Staging the saved value is not a change.
  const samePending = applyPendingSpeakerConnectionChange(null, CAMPAIGN_ID, "conn-spk");
  assert.equal(settingsHasSpeakerConnectionChange(storedOn, samePending), false);
  assert.equal(buildSettingsSpeakerConnectionPatch(storedOn, samePending, 3), null);
  // Clear helpers drop the edit only when it still matches.
  assert.equal(clearPendingSpeakerConnectionEdits(pending, CAMPAIGN_ID), null);
  assert.equal(clearSavedSpeakerConnectionEdit(pending, CAMPAIGN_ID, "conn-spk"), null);
  const reselected = applyPendingSpeakerConnectionChange(pending, CAMPAIGN_ID, "conn-other");
  assert.deepEqual(clearSavedSpeakerConnectionEdit(reselected, CAMPAIGN_ID, "conn-spk"), reselected);
  // The display label shows Off, never Same as Narrator.
  assert.equal(speakerConnectionDisplayLabel({ status: "loading" }, null), "Off");
  assert.equal(speakerConnectionDisplayLabel({ status: "loading" }, null), SPEAKER_OFF_LABEL);
  assert.equal(
    speakerConnectionDisplayLabel(
      { status: "resolved", available: true, model: "Scripted Model" },
      "conn-spk",
    ),
    "Scripted Model",
  );
  assert.ok(!speakerConnectionDisplayLabel({ status: "loading" }, null).includes("Same as Narrator"));
  assert.equal(typeof SPEAKER_MODEL_LABEL, "string");
  assert.ok(SPEAKER_MODEL_HELP.length > 0);
});

test("parseSpeakerLabelsResponse guards the label payload shape", () => {
  const valid = {
    turnId: "turn-1",
    labels: {
      status: "ready",
      quotes: [{ q: 1, speaker: "you" }],
      reason: null,
      failureCode: null,
      retryAvailable: false,
      busy: false,
    },
  };
  assert.deepEqual(parseSpeakerLabelsResponse(valid), valid);
  const failed = {
    turnId: "turn-1",
    labels: {
      status: "failed",
      quotes: [],
      reason: "transient",
      failureCode: null,
      retryAvailable: true,
      busy: false,
    },
  };
  assert.deepEqual(parseSpeakerLabelsResponse(failed), failed);
  const badPayloads = [
    null,
    5,
    "labels",
    {},
    { turnId: 5, labels: valid.labels },
    { turnId: "t" },
    { turnId: "t", labels: null },
    { turnId: "t", labels: { ...valid.labels, status: "wrong" } },
    { turnId: "t", labels: { ...valid.labels, quotes: "no" } },
    { turnId: "t", labels: { ...valid.labels, quotes: [{ q: 0, speaker: "you" }] } },
    { turnId: "t", labels: { ...valid.labels, quotes: [{ q: 1, speaker: "" }] } },
    { turnId: "t", labels: { ...valid.labels, reason: "other" } },
    { turnId: "t", labels: { ...valid.labels, failureCode: "other" } },
    { turnId: "t", labels: { ...valid.labels, retryAvailable: "yes" } },
    { turnId: "t", labels: { ...valid.labels, busy: 1 } },
  ];
  for (const payload of badPayloads) {
    assert.throws(
      () => parseSpeakerLabelsResponse(payload),
      (error) => {
        assert.ok(error instanceof TavolaApiError, "a TavolaApiError is thrown");
        return true;
      },
      `payload ${JSON.stringify(payload)} is refused`,
    );
  }
});

// --- Speaker poller and correction coordinator behavior tests ---

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

// Flushes microtasks and promise continuations through the real event loop.
function flush() {
  return new Promise((resolve) => setImmediate(resolve));
}

// A manually advanced clock. Timers queue by due time; advance(ms) fires
// every timer whose due time arrives, in due order, flushing promise
// continuations between timers so async ticks settle before the next fire.
function fakeClock(startMs = 0) {
  let nowMs = startMs;
  let nextId = 1;
  const timers = new Map();
  return {
    now: () => nowMs,
    setTimer: (fn, ms) => {
      const id = nextId;
      nextId += 1;
      timers.set(id, { fn, due: nowMs + ms });
      return id;
    },
    clearTimer: (id) => {
      timers.delete(id);
    },
    pendingCount: () => timers.size,
    advance: async (ms) => {
      const target = nowMs + ms;
      for (;;) {
        let nextEntry = null;
        let nextKey = null;
        for (const [id, entry] of timers) {
          if (entry.due <= target && (nextEntry === null || entry.due < nextEntry.due)) {
            nextEntry = entry;
            nextKey = id;
          }
        }
        if (nextEntry === null) break;
        timers.delete(nextKey);
        nowMs = Math.max(nowMs, nextEntry.due);
        nextEntry.fn();
        await flush();
      }
      nowMs = target;
      await flush();
    },
  };
}

const pollerView = (status) => ({
  status,
  quotes: [],
  reason: null,
  failureCode: null,
  retryAvailable: false,
  busy: false,
});

test("speaker poller deadline aborts a status read that never resolves", async () => {
  const clock = fakeClock();
  const read = deferred();
  let readSignal = null;
  const responses = [];
  let recoveries = 0;
  const poller = new SpeakerPoller({
    getStatus: (signal) => {
      readSignal = signal;
      return read.promise;
    },
    onResponse: (response) => responses.push(response),
    onRecovery: () => {
      recoveries += 1;
    },
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
  });
  poller.start();
  // The first tick starts a status read that never resolves. No later tick
  // can run, so only the independent deadline can end the poll.
  await clock.advance(1000);
  assert.equal(readSignal.aborted, false);
  assert.equal(recoveries, 0);
  assert.equal(clock.pendingCount(), 1);
  // The 30-second deadline fires without any tick and aborts the active read.
  await clock.advance(29000);
  assert.equal(recoveries, 1);
  assert.equal(readSignal.aborted, true);
  assert.equal(clock.pendingCount(), 0);
  assert.deepEqual(responses, []);
  // A late resolution after the abort is ignored.
  read.resolve({ turnId: "t", labels: pollerView("ready") });
  await flush();
  assert.deepEqual(responses, []);
  assert.equal(recoveries, 1);
});

test("speaker poller enters recovery when a status read rejects", async () => {
  const clock = fakeClock();
  const responses = [];
  let recoveries = 0;
  const poller = new SpeakerPoller({
    getStatus: () => Promise.reject(new Error("network down")),
    onResponse: (response) => responses.push(response),
    onRecovery: () => {
      recoveries += 1;
    },
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
  });
  poller.start();
  await clock.advance(1000);
  await flush();
  // The rejected read stops the poll and enters the same recovery state as
  // the deadline, so the caller can offer Check again.
  assert.equal(recoveries, 1);
  assert.equal(clock.pendingCount(), 0);
  assert.deepEqual(responses, []);
});

test("speaker poller stops on a terminal status without recovery", async () => {
  const clock = fakeClock();
  const script = [pollerView("pending"), pollerView("pending"), pollerView("ready")];
  const responses = [];
  let calls = 0;
  let recoveries = 0;
  const poller = new SpeakerPoller({
    getStatus: () => {
      const view = script[Math.min(calls, script.length - 1)];
      calls += 1;
      return Promise.resolve({ turnId: "t", labels: view });
    },
    onResponse: (response) => responses.push(response),
    onRecovery: () => {
      recoveries += 1;
    },
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
  });
  poller.start();
  await clock.advance(10000);
  // Ticks at 1s, 2s, and 3s; the ready view at 3s stops the poll and clears
  // the deadline timer, so nothing fires later.
  assert.equal(calls, 3);
  assert.equal(responses.length, 3);
  assert.equal(recoveries, 0);
  assert.equal(clock.pendingCount(), 0);
  await clock.advance(60000);
  assert.equal(calls, 3);
  assert.equal(recoveries, 0);
});

test("speaker poller stop aborts an active read and clears every timer", async () => {
  const clock = fakeClock();
  const read = deferred();
  let readSignal = null;
  let recoveries = 0;
  const poller = new SpeakerPoller({
    getStatus: (signal) => {
      readSignal = signal;
      return read.promise;
    },
    onResponse: () => {},
    onRecovery: () => {
      recoveries += 1;
    },
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
  });
  poller.start();
  await clock.advance(1000);
  poller.stop();
  assert.equal(readSignal.aborted, true);
  assert.equal(clock.pendingCount(), 0);
  // Nothing fires after stop, and the never-settling read never recovers.
  await clock.advance(60000);
  assert.equal(recoveries, 0);
});

test("speaker correction coordinator runs different quotes concurrently", async () => {
  const sends = [];
  const settlements = [];
  const reads = new Map();
  const coordinator = new SpeakerCorrectionCoordinator({
    send: (campaignId, turnId, q, speaker, signal) => {
      const read = deferred();
      reads.set(q, { read, signal });
      sends.push({ campaignId, turnId, q, speaker });
      return read.promise;
    },
    onSettled: (campaignId, turnId, q, settlement) => settlements.push({ q, settlement }),
    toMessage: (error) => String(error?.message ?? error),
  });
  // Two different quotes start before either settles.
  assert.equal(coordinator.correct("c", "t", 1, "you"), true);
  assert.equal(coordinator.correct("c", "t", 2, "npc:1"), true);
  assert.equal(sends.length, 2);
  assert.deepEqual(
    sends.map((send) => send.q),
    [1, 2],
  );
  assert.equal(coordinator.isSaving(1), true);
  assert.equal(coordinator.isSaving(2), true);
  // The same quote ignores a second activation while its own request flies.
  assert.equal(coordinator.correct("c", "t", 1, "narration"), false);
  assert.equal(sends.length, 2);
  // q2 fails; q1 stays in flight and keeps its own state.
  reads.get(2).read.reject(new Error("conflict"));
  await flush();
  assert.equal(settlements.length, 1);
  assert.equal(settlements[0].q, 2);
  assert.equal(settlements[0].settlement.kind, "error");
  assert.equal(settlements[0].settlement.message, "conflict");
  assert.equal(coordinator.isSaving(2), false);
  assert.equal(coordinator.isSaving(1), true);
  // q1 succeeds afterwards with its own response.
  const readyResponse = { turnId: "t", labels: pollerView("ready") };
  reads.get(1).read.resolve(readyResponse);
  await flush();
  assert.equal(settlements.length, 2);
  assert.equal(settlements[1].q, 1);
  assert.deepEqual(settlements[1].settlement, { kind: "response", response: readyResponse });
  assert.equal(coordinator.isSaving(1), false);
});

test("speaker correction coordinator abortAll settles nothing", async () => {
  const settlements = [];
  const reads = new Map();
  const coordinator = new SpeakerCorrectionCoordinator({
    send: (campaignId, turnId, q, speaker, signal) => {
      const read = deferred();
      reads.set(q, { read, signal });
      return read.promise;
    },
    onSettled: (campaignId, turnId, q, settlement) => settlements.push({ q, settlement }),
    toMessage: (error) => String(error?.message ?? error),
  });
  coordinator.correct("c", "t", 1, "you");
  coordinator.correct("c", "t", 2, "unknown");
  coordinator.abortAll();
  assert.equal(reads.get(1).signal.aborted, true);
  assert.equal(reads.get(2).signal.aborted, true);
  assert.equal(coordinator.isSaving(1), false);
  assert.equal(coordinator.isSaving(2), false);
  // Late resolutions after the abort never settle.
  reads.get(1).read.resolve({ turnId: "t", labels: pollerView("ready") });
  reads.get(2).read.reject(new Error("late"));
  await flush();
  assert.deepEqual(settlements, []);
});

test("speaker connection settings keep unrelated pending edits through save and discard", () => {
  const stored = { ...fullFields(), narratorConnectionId: "conn-1", speakerConnectionId: null };
  // Unrelated pending edits: a field edit and a Narrator connection edit.
  let pending = applyPendingFieldChange(null, CAMPAIGN_ID, "title", "Local title");
  pending = applyPendingConnectionChange(pending, CAMPAIGN_ID, "conn-2");
  pending = applyPendingSpeakerConnectionChange(pending, CAMPAIGN_ID, "conn-spk");
  // Aggregation sees the speaker change while unrelated edits are present.
  assert.equal(settingsHasSpeakerConnectionChange(stored, pending), true);
  assert.deepEqual(buildSettingsSpeakerConnectionPatch(stored, pending, 7), {
    expectedRevision: 7,
    speakerConnectionId: "conn-spk",
  });
  // Saving the speaker edit clears only the speaker edit.
  const afterSave = clearSavedSpeakerConnectionEdit(pending, CAMPAIGN_ID, "conn-spk");
  assert.equal(afterSave.speakerConnection, null);
  assert.deepEqual(afterSave.connection, { connectionId: "conn-2" });
  assert.equal(afterSave.fieldEdits.title, "Local title");
  // A newer speaker selection made during the save is kept.
  const changedDuringSave = applyPendingSpeakerConnectionChange(pending, CAMPAIGN_ID, "conn-spk-2");
  assert.deepEqual(
    clearSavedSpeakerConnectionEdit(changedDuringSave, CAMPAIGN_ID, "conn-spk").speakerConnection,
    {
      connectionId: "conn-spk-2",
    },
  );
  // Discarding the speaker edit keeps the unrelated edits.
  const afterDiscard = clearPendingSpeakerConnectionEdits(pending, CAMPAIGN_ID);
  assert.equal(afterDiscard.speakerConnection, null);
  assert.deepEqual(afterDiscard.connection, { connectionId: "conn-2" });
  assert.equal(afterDiscard.fieldEdits.title, "Local title");
  // Discarding the only edit empties pending.
  const onlySpeaker = applyPendingSpeakerConnectionChange(null, CAMPAIGN_ID, "conn-spk");
  assert.equal(clearPendingSpeakerConnectionEdits(onlySpeaker, CAMPAIGN_ID), null);
  assert.equal(clearSavedSpeakerConnectionEdit(onlySpeaker, CAMPAIGN_ID, "conn-spk"), null);
  // Cross-campaign guards leave pending untouched.
  assert.equal(clearSavedSpeakerConnectionEdit(pending, OTHER_CAMPAIGN_ID, "conn-spk"), pending);
  assert.equal(clearPendingSpeakerConnectionEdits(pending, OTHER_CAMPAIGN_ID), pending);
  // After the save lands, the display matches stored with unrelated edits kept.
  const storedAfter = { ...stored, speakerConnectionId: "conn-spk" };
  assert.equal(settingsHasSpeakerConnectionChange(storedAfter, afterSave), false);
  // The stale staged value now equals stored, so it shows no change either.
  assert.equal(settingsHasSpeakerConnectionChange(storedAfter, pending), false);
  assert.equal(settingsHasSpeakerConnectionChange(stored, pending), true);
});

test("speaker correction reducer applies only the targeted quote row", () => {
  const labelView = (quotes, status = "ready") => ({
    status,
    quotes,
    reason: null,
    failureCode: null,
    retryAvailable: false,
    busy: false,
  });
  const old1 = { q: 1, speaker: "npc:1" };
  const old2 = { q: 2, speaker: "you" };
  const new1 = { q: 1, speaker: "npc:2" };
  const new2 = { q: 2, speaker: "unknown" };
  // q2's newer response carries the whole view after both writes; q1's older
  // response carries the whole view from before q2's write landed.
  const responseQ2Newer = { turnId: "t", labels: labelView([new1, new2]) };
  const responseQ1Older = { turnId: "t", labels: labelView([new1, old2]) };
  // Out-of-order delivery: the newer response first, then the older one.
  let current = labelView([old1, old2]);
  current = reduceSpeakerCorrectionResponse(current, responseQ2Newer, 2);
  assert.deepEqual(current.quotes, [old1, new2]);
  current = reduceSpeakerCorrectionResponse(current, responseQ1Older, 1);
  assert.deepEqual(current.quotes, [new1, new2]);
  // Whole-view replacement through the ensure/status reducer would revert q2.
  const reverted = reduceSpeakerLabelsResponse({ turnId: "t", labels: current }, responseQ1Older);
  assert.deepEqual(reverted.labels.quotes, [new1, old2]);
  // Guards: null view, non-ready view, non-ready response, and missing row.
  assert.equal(reduceSpeakerCorrectionResponse(null, responseQ1Older, 1), null);
  const pending = labelView([], "pending");
  assert.equal(reduceSpeakerCorrectionResponse(pending, responseQ1Older, 1), pending);
  const offResponse = { turnId: "t", labels: labelView([], "off") };
  const beforeOff = labelView([old1, old2]);
  assert.equal(reduceSpeakerCorrectionResponse(beforeOff, offResponse, 1), beforeOff);
  // A targeted row missing from the display is inserted in q order.
  const inserted = reduceSpeakerCorrectionResponse(labelView([old2]), responseQ1Older, 1);
  assert.deepEqual(inserted.quotes, [new1, old2]);
  // A response without the targeted row leaves the view untouched.
  const noRow = { turnId: "t", labels: labelView([old2]) };
  const untouched = labelView([old1, old2]);
  assert.equal(reduceSpeakerCorrectionResponse(untouched, noRow, 1), untouched);
});

test("out-of-order correction responses keep both new labels through the coordinator wiring", async () => {
  // View-layer holders wired the same way the hook wires React state: the
  // real coordinator, the real settlement handler, and the real reducer.
  const current = { enabled: true, campaignId: "c", turnId: "t" };
  const labelView = (quotes) => ({
    status: "ready",
    quotes,
    reason: null,
    failureCode: null,
    retryAvailable: false,
    busy: false,
  });
  let view = labelView([
    { q: 1, speaker: "npc:1" },
    { q: 2, speaker: "you" },
  ]);
  let correction = { savingQs: [], errors: {} };
  const announcements = [];
  const reads = new Map();
  const coordinator = new SpeakerCorrectionCoordinator({
    send: (campaignId, turnId, q, speaker, signal) => {
      const read = deferred();
      reads.set(q, { read, signal, speaker });
      return read.promise;
    },
    onSettled: (campaignId, turnId, q, settlement) =>
      handleSpeakerCorrectionSettlement(
        {
          isCurrent: (c, t) => current.enabled && current.campaignId === c && current.turnId === t,
          applyView: (response, targetQ) => {
            view = reduceSpeakerCorrectionResponse(view, response, targetQ) ?? view;
          },
          setCorrection: (updater) => {
            correction = updater(correction);
          },
          announce: (message) => announcements.push(message),
        },
        campaignId,
        turnId,
        q,
        settlement,
      ),
    toMessage: (error) => String(error?.message ?? error),
  });
  // Both corrections start before either response arrives. The wrapper mirrors
  // the hook's correct(): the coordinator accepts the request first, then the
  // targeted quote enters the saving state.
  const startCorrection = (q, speaker) => {
    const started = coordinator.correct("c", "t", q, speaker);
    if (started) correction = speakerCorrectionStarted(correction, q);
    return started;
  };
  assert.equal(startCorrection(1, "npc:2"), true);
  assert.equal(startCorrection(2, "unknown"), true);
  assert.deepEqual(correction.savingQs, [1, 2]);
  // The server wrote q1 first, then q2. q2's response carries the newer whole
  // view; q1's carries the older one. Delivery order is q2, then q1.
  const responseQ2Newer = {
    turnId: "t",
    labels: labelView([
      { q: 1, speaker: "npc:2" },
      { q: 2, speaker: "unknown" },
    ]),
  };
  const responseQ1Older = {
    turnId: "t",
    labels: labelView([
      { q: 1, speaker: "npc:2" },
      { q: 2, speaker: "you" },
    ]),
  };
  reads.get(2).read.resolve(responseQ2Newer);
  await flush();
  reads.get(1).read.resolve(responseQ1Older);
  await flush();
  // Both new labels remain visible: q1 from its own response, q2 preserved
  // from the newer response instead of reverting to the older whole view.
  assert.deepEqual(view.quotes, [
    { q: 1, speaker: "npc:2" },
    { q: 2, speaker: "unknown" },
  ]);
  assert.deepEqual(correction, { savingQs: [], errors: {} });
  assert.deepEqual(announcements, ["Speaker label updated.", "Speaker label updated."]);
  // Turn identity still guards: a settlement for a Turn that is no longer
  // displayed is ignored.
  const staleRead = deferred();
  reads.set(3, { read: staleRead, signal: null, speaker: "you" });
  coordinator.correct("c", "stale", 1, "you");
  staleRead.resolve({
    turnId: "stale",
    labels: labelView([{ q: 1, speaker: "you" }]),
  });
  await flush();
  assert.deepEqual(view.quotes, [
    { q: 1, speaker: "npc:2" },
    { q: 2, speaker: "unknown" },
  ]);
});

test("instant reveal storage codec persists per Turn ID safely and stays bounded", () => {
  assert.equal(INSTANT_REVEAL_STORAGE_KEY.includes("instant-reveals"), true);
  assert.ok(INSTANT_STAGED_ROLL_MS > 0 && INSTANT_STAGED_ROLL_MS <= 2000);
  assert.deepEqual(parseRevealedInstantTurnIds(null), []);
  assert.deepEqual(parseRevealedInstantTurnIds("not json"), []);
  assert.deepEqual(parseRevealedInstantTurnIds("{}"), []);
  assert.deepEqual(
    parseRevealedInstantTurnIds(
      JSON.stringify(["tavola:turn:a", "", 12, null, "tavola:turn:a", "tavola:turn:b"]),
    ),
    ["tavola:turn:a", "tavola:turn:b"],
  );

  let ids = [];
  ids = addRevealedInstantTurnId(ids, "tavola:turn:one");
  ids = addRevealedInstantTurnId(ids, "tavola:turn:two");
  assert.deepEqual(ids, ["tavola:turn:one", "tavola:turn:two"]);
  ids = addRevealedInstantTurnId(ids, "tavola:turn:one");
  assert.deepEqual(ids, ["tavola:turn:two", "tavola:turn:one"], "re-reveal dedupes and moves id to newest");
  assert.deepEqual(addRevealedInstantTurnId(ids, ""), ids, "blank turn id ignored");
  assert.deepEqual(addRevealedInstantTurnId(ids, "x".repeat(200)), ids, "oversized turn id ignored");

  // Round-trip through JSON and bounded FIFO cap.
  assert.deepEqual(parseRevealedInstantTurnIds(JSON.stringify(ids)), ids);
  for (let i = 0; i < MAX_REVEALED_INSTANT_TURNS + 25; i += 1) {
    ids = addRevealedInstantTurnId(ids, `tavola:turn:bulk-${i}`);
  }
  assert.equal(ids.length, MAX_REVEALED_INSTANT_TURNS, "stored list capped at max size");
  const parsed = parseRevealedInstantTurnIds(JSON.stringify(ids));
  assert.deepEqual(parsed, ids, "round-trip keeps all bounded ids");
  assert.equal(ids.includes("tavola:turn:bulk-0"), false, "oldest ids evicted first");
  assert.equal(ids.at(-1), `tavola:turn:bulk-${MAX_REVEALED_INSTANT_TURNS + 24}`);
});

test("instant staging predicate stages the unrevealed newest live instant act Turn independent of reader readiness", () => {
  const base = {
    turnKind: "act",
    hasRoll: true,
    hasCheck: true,
    isLiveHead: true,
    revealed: false,
  };
  assert.equal(instantRollNeedsStaging(base), true);
  assert.equal(
    instantRollNeedsStaging({ ...base, readerReady: false }),
    true,
    "same-head loading or failed refresh never unstages concealment",
  );
  for (const patch of [
    { turnKind: "roll" },
    { turnKind: "opening" },
    { turnKind: "correction" },
    { turnKind: "back_off" },
    { hasRoll: false },
    { hasCheck: false },
    { isLiveHead: false },
    { revealed: true },
  ]) {
    assert.equal(instantRollNeedsStaging({ ...base, ...patch }), false, JSON.stringify(patch));
  }
  assert.equal(
    readerHeadTipReady({
      loadedTipTurnId: "turn:head",
      headTurnId: "turn:head",
      loadedTurnCount: 3,
      loading: true,
      errorPresent: false,
    }),
    false,
    "Roll readiness stays false during loading while concealment stays staged",
  );
});

test("safe local storage wrappers survive missing or throwing localStorage and round-trip values", () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  try {
    Object.defineProperty(globalThis, "localStorage", { value: undefined, configurable: true });
    assert.equal(readLocalValue(INSTANT_REVEAL_STORAGE_KEY), null);
    assert.doesNotThrow(() => writeLocalValue(INSTANT_REVEAL_STORAGE_KEY, "[]"));

    const mem = new Map();
    const fakeStorage = {
      getItem: (k) => (mem.has(k) ? mem.get(k) : null),
      setItem: (k, v) => mem.set(k, String(v)),
      removeItem: (k) => mem.delete(k),
    };
    Object.defineProperty(globalThis, "localStorage", { value: fakeStorage, configurable: true });
    writeLocalValue(INSTANT_REVEAL_STORAGE_KEY, JSON.stringify(["tavola:turn:persisted"]));
    assert.equal(readLocalValue(INSTANT_REVEAL_STORAGE_KEY), JSON.stringify(["tavola:turn:persisted"]));
    writeLocalValue(INSTANT_REVEAL_STORAGE_KEY, null);
    assert.equal(readLocalValue(INSTANT_REVEAL_STORAGE_KEY), null);

    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: {
        getItem() {
          throw new Error("blocked");
        },
        setItem() {
          throw new Error("blocked");
        },
        removeItem() {
          throw new Error("blocked");
        },
      },
    });
    assert.equal(readLocalValue(INSTANT_REVEAL_STORAGE_KEY), null);
    assert.doesNotThrow(() => writeLocalValue(INSTANT_REVEAL_STORAGE_KEY, "[]"));
  } finally {
    if (original) Object.defineProperty(globalThis, "localStorage", original);
    else delete globalThis.localStorage;
  }
});
