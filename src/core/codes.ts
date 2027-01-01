// Wire codes stored on Turn documents, returned in job errors, or returned by
// routes. Values are public wire strings and must stay stable.

// Notice codes. Most are stored on Turn `notices`. Two are view-only or
// client-built notices that appear in the client notice lists without being
// stored on a Turn: `chapterSavePointSkipped` (added by `turnView`) and
// `planOutputExhausted` (built by the client's `planOutputExhaustedNotice`).
export const NOTICE_CODES = Object.freeze({
  castDropped: "cast_dropped",
  chapterDroppedIgnored: "chapter_dropped_ignored",
  chapterFactsClosed: "chapter_facts_closed",
  chapterHookCut: "chapter_hook_cut",
  chapterHookIgnored: "chapter_hook_ignored",
  chapterMainIdIgnored: "chapter_main_id_ignored",
  chapterPendingMoveDropped: "chapter_pending_move_dropped",
  chapterPressureLimit: "chapter_pressure_limit",
  chapterPressureMissing: "chapter_pressure_missing",
  chapterReplanFailed: "chapter_replan_failed",
  chapterReplanPromoted: "chapter_replan_promoted",
  chapterSavePointSkipped: "chapter_save_point_skipped",
  checkDecisionFailed: "check_decision_failed",
  checkDropped: "check_dropped",
  checkEdgeDropped: "check_edge_dropped",
  checkLinkDropped: "check_link_dropped",
  correctionApplied: "correction_applied",
  factCapRecycled: "fact_cap_recycled",
  leadCapSkipped: "lead_cap_skipped",
  mainCloseIgnored: "main_close_ignored",
  mainConclusionDue: "main_conclusion_due",
  npcNameCollision: "npc_name_collision",
  operationRejected: "operation_rejected",
  optionalRefDropped: "optional_ref_dropped",
  planFailed: "plan_failed",
  planOutputExhausted: "plan_output_exhausted",
  planSalvaged: "plan_salvaged",
  recordsFailed: "records_failed",
  recordsItemDropped: "records_item_dropped",
  recordsItemNormalized: "records_item_normalized",
  replanThreadRestored: "replan_thread_restored",
  sceneFactsClosed: "scene_facts_closed",
  sideCloseIgnored: "side_close_ignored",
  storyDroppedIgnored: "story_dropped_ignored",
  storyPlanCut: "story_plan_cut",
  storyPlanFailed: "story_plan_failed",
  threadClosed: "thread_closed",
  threadLeftBehind: "thread_left_behind",
  timeInvalid: "time_invalid",
  traitsDropped: "traits_dropped",
  worldResolves: "world_resolves",
});

// Stored Turn notice codes that `turnView` exposes to normal routes. The client
// renders `notice.message` as their label; `records_failed` also gets Correct
// and History actions.
export const PUBLIC_TURN_NOTICE_CODES: readonly string[] = Object.freeze([
  NOTICE_CODES.chapterReplanPromoted,
  NOTICE_CODES.checkDecisionFailed,
  NOTICE_CODES.correctionApplied,
  NOTICE_CODES.recordsFailed,
  NOTICE_CODES.storyPlanFailed,
]);

// Stored Turn notice codes kept internal to the Turn and GM views. Normal
// routes filter them out, so they have no code-specific client label and none
// is invented for them. `chapterSavePointSkipped` and `planOutputExhausted` are
// public non-stored notices and are not in this list.
export const INTERNAL_NOTICE_CODES: readonly string[] = Object.freeze([
  NOTICE_CODES.castDropped,
  NOTICE_CODES.chapterDroppedIgnored,
  NOTICE_CODES.chapterFactsClosed,
  NOTICE_CODES.chapterHookCut,
  NOTICE_CODES.chapterHookIgnored,
  NOTICE_CODES.chapterMainIdIgnored,
  NOTICE_CODES.chapterPendingMoveDropped,
  NOTICE_CODES.chapterPressureLimit,
  NOTICE_CODES.chapterPressureMissing,
  NOTICE_CODES.chapterReplanFailed,
  NOTICE_CODES.checkDropped,
  NOTICE_CODES.checkEdgeDropped,
  NOTICE_CODES.checkLinkDropped,
  NOTICE_CODES.factCapRecycled,
  NOTICE_CODES.leadCapSkipped,
  NOTICE_CODES.mainCloseIgnored,
  NOTICE_CODES.mainConclusionDue,
  NOTICE_CODES.npcNameCollision,
  NOTICE_CODES.operationRejected,
  NOTICE_CODES.optionalRefDropped,
  NOTICE_CODES.planFailed,
  NOTICE_CODES.planSalvaged,
  NOTICE_CODES.recordsItemDropped,
  NOTICE_CODES.recordsItemNormalized,
  NOTICE_CODES.replanThreadRestored,
  NOTICE_CODES.sceneFactsClosed,
  NOTICE_CODES.sideCloseIgnored,
  NOTICE_CODES.storyDroppedIgnored,
  NOTICE_CODES.storyPlanCut,
  NOTICE_CODES.threadClosed,
  NOTICE_CODES.threadLeftBehind,
  NOTICE_CODES.timeInvalid,
  NOTICE_CODES.traitsDropped,
  NOTICE_CODES.worldResolves,
]);

// Failure codes stored in Turn `failureCode` fields or returned as
// `job.error.code` / setup job `error.code`. `promptCapacity` and the budget
// codes also label core fit results that feed those failures.
export const FAILURE_CODES = Object.freeze({
  cancelled: "cancelled",
  capacity: "capacity",
  checkDecisionInvalid: "check_decision_invalid",
  expired: "expired",
  formatInvalid: "format_invalid",
  incompleteOpening: "incomplete_opening",
  internal: "internal",
  interrupted: "interrupted",
  invalidInput: "invalid_input",
  outputExhausted: "output_exhausted",
  promptCapacity: "prompt_capacity",
  providerDeclined: "provider_declined",
  providerError: "provider_error",
  publicationFailed: "publication_failed",
  publicationUnverified: "publication_unverified",
  semanticInvalid: "semantic_invalid",
  snapshotOverBudget: "snapshot_over_budget",
  snapshotOverCap: "snapshot_over_cap",
  stateOverBudget: "state_over_budget",
  turnOverBudget: "turn_over_budget",
  turnSerialization: "turn.serialization",
});

// Failure codes that can reach a failed job's `error.code`. Turn jobs label
// them through `jobFailureTitle`, `decideTerminalFailure`, and the job error
// message; setup jobs label them through `setupJobErrorTitle` and the message.
export const PUBLIC_FAILURE_CODES: readonly string[] = Object.freeze([
  FAILURE_CODES.cancelled,
  FAILURE_CODES.capacity,
  FAILURE_CODES.expired,
  FAILURE_CODES.formatInvalid,
  FAILURE_CODES.internal,
  FAILURE_CODES.interrupted,
  FAILURE_CODES.promptCapacity,
  FAILURE_CODES.providerDeclined,
  FAILURE_CODES.providerError,
  FAILURE_CODES.publicationFailed,
  FAILURE_CODES.publicationUnverified,
  FAILURE_CODES.semanticInvalid,
  FAILURE_CODES.snapshotOverBudget,
  FAILURE_CODES.stateOverBudget,
  FAILURE_CODES.turnOverBudget,
  FAILURE_CODES.turnSerialization,
]);

// Turn-only `failureCode` diagnostics that never become a job's `error.code`.
// GM notes display the raw `failureCode` text, so they need no job title label.
export const INTERNAL_FAILURE_CODES: readonly string[] = Object.freeze([
  FAILURE_CODES.checkDecisionInvalid,
  FAILURE_CODES.incompleteOpening,
  FAILURE_CODES.invalidInput,
  FAILURE_CODES.outputExhausted,
  FAILURE_CODES.snapshotOverCap,
]);

// Error codes returned as `body.error` by routes below /api/tavola.
// Deliberately excluded because they are not emitted route codes:
// - `too_many_jobs`: internal JobManager/SetupJobManager result code, mapped to
//   `busy` (429) before any route response is sent.
// - `unsupported_action`: handled by the client's `mapApiError` compatibility
//   branch, but no current server route emits it.
export const ROUTE_ERROR_CODES = Object.freeze({
  annotationsFull: "annotations_full",
  automaticDisabled: "automatic_disabled",
  automaticStopped: "automatic_stopped",
  automaticTargetIneligible: "automatic_target_ineligible",
  automaticUnavailable: "automatic_unavailable",
  backOffNotAllowed: "back_off_not_allowed",
  backupIncomplete: "backup_incomplete",
  backupInvalid: "backup_invalid",
  backupTooLarge: "backup_too_large",
  backupUnsupported: "backup_unsupported",
  bodyTooLarge: "body_too_large",
  busy: "busy",
  campaignRequired: "campaign_required",
  cancelBlocked: "cancel_blocked",
  checkNotPending: "check_not_pending",
  checkPending: "check_pending",
  conflict: "conflict",
  connectionMissing: "connection_missing",
  connectionUnavailable: "connection_unavailable",
  headConflict: "head_conflict",
  importFailed: "import_failed",
  internal: "internal",
  interrupted: "interrupted",
  invalidBackup: "invalid_backup",
  invalidInput: "invalid_input",
  jobRunning: "job_running",
  linesFull: "lines_full",
  noOpening: "no_opening",
  notDraft: "not_draft",
  notFound: "not_found",
  notInVersionGroup: "not_in_version_group",
  notReady: "not_ready",
  notRemovable: "not_removable",
  overBudget: "over_budget",
  pitchLocked: "pitch_locked",
  pitchRequired: "pitch_required",
  publicationFailed: "publication_failed",
  publicationUnverified: "publication_unverified",
  regenerateCorrection: "regenerate_correction",
  regenerateLost: "regenerate_lost",
  regenerateRevealed: "regenerate_revealed",
  removeFailed: "remove_failed",
  requestMismatch: "request_mismatch",
  savePointNotFound: "save_point_not_found",
  savePointsFull: "save_points_full",
  storedInvalid: "stored_invalid",
  turnLost: "turn_lost",
  turnNotIndexed: "turn_not_indexed",
  unsupported: "unsupported",
});
