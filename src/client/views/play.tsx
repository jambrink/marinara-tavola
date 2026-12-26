import { useCallback, useEffect, useRef, useState } from "react";
import { PROBE_LIMITS, type ActActionKind } from "../../core/limits.ts";
import { CHAPTER_CARD_STORY_CONTINUE_TEXT, CHAPTER_CARD_STORY_END_LABEL } from "../../core/arcs.ts";
import {
  cancelJob,
  getCampaign,
  getJob,
  startAct,
  startBackOff,
  startOpening,
  startRegenerate,
  startRoll,
  toMappedError,
  type CampaignDetailResponse,
  type CampaignWriteResponse,
  type HeadMoveResponse,
  type OpeningJobView,
} from "../api.ts";
import { readSessionValue, writeSessionValue } from "../storage.ts";
import {
  acquirePendingLock,
  actActionVerb,
  actStorageKey,
  actSubmissionAvailable,
  applyChoiceToComposer,
  applyPendingConnectionChange,
  applyPendingFieldChange,
  applyPendingPlanConnectionChange,
  applyPendingRecordsConnectionChange,
  applyPendingSpeakerConnectionChange,
  applyPendingStoreRawOutputChange,
  campaignStateLabel,
  cancelBlockedError,
  CHECK_NATURAL_LINE,
  checkEdgeShiftLine,
  checkTargetText,
  checkTierLabel,
  choiceKindLabel,
  clearPendingConnectionEdits,
  clearPendingFieldEdits,
  clearPendingPlanConnectionEdits,
  clearPendingRecordsConnectionEdits,
  clearPendingSpeakerConnectionEdits,
  clearPendingStoreRawOutputEdit,
  clearSavedConnectionEdit,
  clearSavedFieldEdits,
  clearSavedPlanConnectionEdit,
  clearSavedRecordsConnectionEdit,
  clearSavedSpeakerConnectionEdit,
  clearSavedStoreRawOutputEdit,
  clipText,
  clientError,
  composerLocked as composerLockedFor,
  composerStorageKey,
  connectionModelLabel,
  correctionFormsLocked,
  createRegenerateState,
  decideActEntry,
  decideActJobGone,
  decideActStartError,
  decideActStartPayload,
  decideJobGone,
  decideOpeningEntry,
  decideOpeningStartError,
  decideOpeningStartPayload,
  decideRegenerateEntry,
  decideRegenerateJobGone,
  decideRegenerateStartError,
  decideTerminalFailure,
  elapsedMsForJob,
  gmNotesStorageKey,
  historyErrorMessage,
  ideaChips,
  ideasControlVisible,
  isOrdinaryActAction,
  isResolvingAction,
  jobCancelAvailable,
  jobFailureTitle,
  emptyComposerDraft,
  generateRequestId,
  isActiveJobStatus,
  isEmptyActState,
  isEmptyOpeningState,
  isEmptyRegenerateState,
  isForeignJob,
  isUnsupportedCampaignState,
  nextPollDelayMs,
  openingStorageKey,
  outcomeForHead,
  parseGmNotesFlag,
  parseStoredActState,
  parseStoredComposer,
  parseStoredOpeningState,
  parseStoredRegenerateState,
  pendingCheckBackOffAllowed,
  pendingCheckBackOffNotice,
  planOutputExhaustedNotice,
  playerSayLine,
  publicCheckActionText,
  publicCheckRows,
  RECORDS_FAILURE_NOTICE_CODE,
  recordsCorrectionTarget,
  recordsFailureNotice,
  regenerateErrorOffersCheckAgain,
  regenerateRequestLocked,
  regenerateRequestPayload,
  regenerateStorageKey,
  releasePendingLock,
  resolutionActionAvailable,
  retryRegenerateState,
  rollLineText,
  serializeActState,
  serializeComposerDraft,
  serializeGmNotesFlag,
  serializeOpeningState,
  serializeRegenerateState,
  turnJobKindForAction,
  turnResolutionDisplay,
  waitingDisplay,
  type ActStartDecision,
  type ActStorageState,
  type ComposerDraftState,
  type MappedError,
  type OpeningStartDecision,
  type PendingSettings,
  type RegenerateStorageState,
  type ResolvingAction,
  type TurnJobKind,
} from "../pure.ts";
import type { TavolaCapabilityProps } from "../props.ts";
import { CampaignView, type CampaignTab } from "./campaign.tsx";
import { HistoryView, type RegenerateOutcome } from "./history.tsx";
import { SettingsView } from "./settings.tsx";
import { TurnNotesControl } from "./turn-notes.tsx";
import { ErrorBox, SpeakerLabelStatus, StoryProse, useConnectionModel } from "./shared.tsx";
import type { StoryProseSpeakerLabels } from "./shared.tsx";
import { useSpeakerLabels } from "./use-speaker-labels.ts";
import { ROUTE_ERROR_CODES } from "../../core/codes.ts";

function WaitingDetails({
  elapsedMs,
  narratorLabel,
  testIdPrefix,
  canCancel = true,
  phase = null,
  status = "running",
  cancelBlocked = null,
  roll = null,
}: {
  elapsedMs: number;
  narratorLabel: string | null;
  testIdPrefix: string;
  canCancel?: boolean;
  phase?: string | null;
  status?: string | null;
  cancelBlocked?: string | null;
  roll?: OpeningJobView["roll"] | null;
}) {
  const waiting = waitingDisplay(elapsedMs, narratorLabel, canCancel, { phase, status });
  const jobPhase = phase ?? (status === "committing" ? "finishing" : "writing");
  return (
    <>
      <p className="tavola-label" data-testid={`${testIdPrefix}-phase`} data-phase={jobPhase}>
        {waiting.phaseLabel}
      </p>
      {roll ? (
        <p data-testid="job-roll">
          {rollLineText({
            tier: roll.tier,
            baseTier: roll.baseTier,
            edge: roll.edge ?? null,
            dice: roll.dice,
            total: roll.total,
            band: roll.band,
          })}
        </p>
      ) : null}
      <p>
        Elapsed time: <span data-testid={`${testIdPrefix}-elapsed`}>{waiting.elapsedText}</span>
      </p>
      {waiting.narratorLabel ? (
        <p data-testid={`${testIdPrefix}-narrator`}>Narrator: {waiting.narratorLabel}</p>
      ) : null}
      {waiting.hint ? (
        <p className="tavola-muted" data-testid={`${testIdPrefix}-waiting-hint`}>
          {waiting.hint}
        </p>
      ) : null}
      {cancelBlocked ? (
        <p className="tavola-muted" data-testid={`${testIdPrefix}-cancel-blocked`}>
          {cancelBlocked}
        </p>
      ) : null}
    </>
  );
}

type ActiveJobKind = "opening" | TurnJobKind | "regenerate";

type PlayTab = CampaignTab | "play" | "history" | "settings";

const TABS: ReadonlyArray<{ id: PlayTab; label: string }> = [
  { id: "play", label: "Play" },
  { id: "people", label: "People" },
  { id: "quests", label: "Quests" },
  { id: "world", label: "World" },
  { id: "facts", label: "Facts" },
  { id: "history", label: "History" },
  { id: "settings", label: "Settings" },
];

interface PlayOutcome {
  reason: string;
  title: string;
  message: string;
}

interface ActOutcome {
  reason: string;
  title: string;
  error: MappedError;
}

function readOpening(campaignId: string) {
  return parseStoredOpeningState(readSessionValue(openingStorageKey(campaignId)));
}

function writeOpening(campaignId: string, state: { requestId: string | null; jobId: string | null }): void {
  writeSessionValue(
    openingStorageKey(campaignId),
    isEmptyOpeningState(state) ? null : serializeOpeningState(state),
  );
}

function clearOpening(campaignId: string): void {
  writeSessionValue(openingStorageKey(campaignId), null);
}

function readAct(campaignId: string): ActStorageState {
  return parseStoredActState(readSessionValue(actStorageKey(campaignId)));
}

function writeAct(campaignId: string, state: ActStorageState): void {
  writeSessionValue(actStorageKey(campaignId), isEmptyActState(state) ? null : serializeActState(state));
}

function clearAct(campaignId: string): void {
  writeSessionValue(actStorageKey(campaignId), null);
}

function readRegenerate(campaignId: string): RegenerateStorageState {
  return parseStoredRegenerateState(readSessionValue(regenerateStorageKey(campaignId)));
}

function writeRegenerate(campaignId: string, state: RegenerateStorageState): void {
  writeSessionValue(
    regenerateStorageKey(campaignId),
    isEmptyRegenerateState(state) ? null : serializeRegenerateState(state),
  );
}

function clearRegenerate(campaignId: string): void {
  writeSessionValue(regenerateStorageKey(campaignId), null);
}

function readComposer(campaignId: string): ComposerDraftState {
  return parseStoredComposer(readSessionValue(composerStorageKey(campaignId))) ?? emptyComposerDraft();
}

function writeComposer(campaignId: string, state: ComposerDraftState): void {
  writeSessionValue(composerStorageKey(campaignId), serializeComposerDraft(state));
}

function outcomeForStartError(error: MappedError): PlayOutcome {
  if (error.kind === "connection_unavailable") {
    return {
      reason: error.code ?? "connection_unavailable",
      title: "A connection is not available",
      message: error.message,
    };
  }
  if (error.code === ROUTE_ERROR_CODES.connectionMissing) {
    return {
      reason: "connection_missing",
      title: "Choose a Narrator connection",
      message: error.message,
    };
  }
  if (error.kind === "interrupted") {
    return { reason: "interrupted", title: "The opening was interrupted", message: error.message };
  }
  if (error.kind === "conflict") {
    return { reason: "conflict", title: "This campaign changed elsewhere", message: error.message };
  }
  return { reason: error.code ?? error.kind, title: "The opening did not start", message: error.message };
}

function jobKindForState(state: ActStorageState): TurnJobKind {
  return state.action ? turnJobKindForAction(state.action) : "act";
}

function actOutcomeForError(error: MappedError): ActOutcome {
  const reason = error.code ?? error.kind;
  if (error.kind === "request_mismatch") {
    return { reason: "request_mismatch", title: "Send again", error };
  }
  if (error.kind === "validation") {
    return { reason: "validation", title: "The action is not valid", error };
  }
  if (error.kind === "check_pending") {
    return { reason: "check_pending", title: "Resolve the pending check first", error };
  }
  if (error.kind === "unsupported_action") {
    return { reason: "unsupported_action", title: "The action is not supported", error };
  }
  if (error.kind === "network") {
    return { reason: "network", title: "Could not send the action", error };
  }
  if (error.kind === "conflict") {
    return { reason: "conflict", title: "This campaign changed elsewhere", error };
  }
  if (error.kind === "no_opening") {
    return { reason: "no_opening", title: "Start a new campaign opening first", error };
  }
  if (error.kind === "busy") {
    return { reason: "busy", title: "Tavola is busy", error };
  }
  if (error.kind === "auth") {
    return { reason: "auth", title: "Sign in to continue", error };
  }
  return { reason, title: "The turn did not start", error };
}

export function PlayView({
  campaignId,
  capabilityProps,
  onBack,
  onOpenSetup,
  onAnnounce,
}: {
  campaignId: string;
  capabilityProps: TavolaCapabilityProps;
  onBack: () => void;
  onOpenSetup: (campaignId: string) => void;
  onAnnounce: (message: string) => void;
}) {
  const [detail, setDetail] = useState<CampaignDetailResponse | null>(null);
  const [pendingSettings, setPendingSettings] = useState<PendingSettings | null>(null);
  const [settingsSavingFields, setSettingsSavingFields] = useState(false);
  const [settingsSavingConnection, setSettingsSavingConnection] = useState(false);
  const [settingsSavingPlanning, setSettingsSavingPlanning] = useState(false);
  const [settingsSavingRecords, setSettingsSavingRecords] = useState(false);
  const [settingsSavingSpeaker, setSettingsSavingSpeaker] = useState(false);
  const [settingsSavingStoreRawOutput, setSettingsSavingStoreRawOutput] = useState(false);
  const [detailStatus, setDetailStatus] = useState<"loading" | "ready" | "error">("loading");
  const [loadError, setLoadError] = useState<MappedError | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [activeJobId, setActiveJobId] = useState<string | null>(null);
  const [activeJobKind, setActiveJobKind] = useState<ActiveJobKind | null>(null);
  const [retryResolution, setRetryResolution] = useState<ResolvingAction | null>(null);
  const [job, setJob] = useState<OpeningJobView | null>(null);
  const [jobSyncedAt, setJobSyncedAt] = useState<number>(() => Date.now());
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [pollError, setPollError] = useState<MappedError | null>(null);
  const [outcome, setOutcome] = useState<PlayOutcome | null>(null);
  const [actOutcome, setActOutcome] = useState<ActOutcome | null>(null);
  const [regenerateOutcome, setRegenerateOutcome] = useState<RegenerateOutcome | null>(null);
  const [regeneratePending, setRegeneratePending] = useState(false);
  const regeneratePendingLock = useRef({ pending: false });
  const [historyEpoch, setHistoryEpoch] = useState(0);
  const [checking, setChecking] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [cancelBlocked, setCancelBlocked] = useState<string | null>(null);
  const [retrying, setRetrying] = useState(false);
  const [sending, setSending] = useState(false);
  const [pollAttempt, setPollAttempt] = useState(0);
  const [campaignTab, setCampaignTab] = useState<PlayTab>("play");
  const [gmNotesOn, setGmNotesOn] = useState<boolean>(() =>
    parseGmNotesFlag(readSessionValue(gmNotesStorageKey(campaignId))),
  );
  const [composer, setComposer] = useState<ComposerDraftState>(() => readComposer(campaignId));
  const currentHeadRequestIdRef = useRef<string | null>(null);
  currentHeadRequestIdRef.current = detail?.progress?.headRequestId ?? null;
  const connectionModelResponse = useConnectionModel(detail?.campaign?.narratorConnectionId ?? null);
  const narratorLabel = connectionModelLabel(
    connectionModelResponse,
    detail?.campaign?.narratorConnectionId ?? null,
  );

  const beginRegeneratePending = useCallback((): boolean => {
    if (!acquirePendingLock(regeneratePendingLock.current)) return false;
    setRegeneratePending(true);
    return true;
  }, []);

  const endRegeneratePending = useCallback(() => {
    releasePendingLock(regeneratePendingLock.current);
    setRegeneratePending(false);
  }, []);

  useEffect(() => {
    writeComposer(campaignId, composer);
  }, [campaignId, composer]);

  useEffect(() => {
    writeSessionValue(gmNotesStorageKey(campaignId), serializeGmNotesFlag(gmNotesOn));
  }, [campaignId, gmNotesOn]);

  const refreshDetail = useCallback(async (): Promise<CampaignDetailResponse | null> => {
    try {
      const response = await getCampaign(campaignId);
      setDetail(response);
      setDetailStatus("ready");
      setLoadError(null);
      setHistoryEpoch((value) => value + 1);
      return response;
    } catch (error: unknown) {
      setLoadError(toMappedError(error));
      setDetailStatus("error");
      return null;
    }
  }, [campaignId]);

  const applyHeadMoved = useCallback((result: HeadMoveResponse) => {
    setDetail((previous) => {
      if (!previous) return previous;
      return {
        ...previous,
        progress: previous.progress
          ? {
              ...previous.progress,
              headTurnId: result.headTurnId,
              headRequestId: result.headRequestId,
            }
          : previous.progress,
        headTurn: result.headTurn,
      };
    });
    setRegenerateOutcome(null);
    setHistoryEpoch((value) => value + 1);
  }, []);

  const applyCampaignWrite = useCallback((response: CampaignWriteResponse) => {
    setDetail((previous) =>
      previous ? { ...previous, campaign: response.campaign, revision: response.revision } : previous,
    );
  }, []);

  useEffect(() => {
    const current = detail?.progress?.headRequestId ?? null;
    setRegenerateOutcome((previous) =>
      previous && outcomeForHead(previous, current) === null ? null : previous,
    );
  }, [detail?.progress?.headRequestId]);

  const applyDecision = useCallback(
    async (decision: OpeningStartDecision, requestId: string | null, targetCampaignId: string) => {
      setChecking(false);
      if (decision.action === "poll") {
        writeOpening(targetCampaignId, {
          requestId: decision.requestId ?? requestId,
          jobId: decision.jobId,
        });
        setActiveJobId(decision.jobId);
        setActiveJobKind("opening");
        setJob(null);
        setOutcome(null);
        setPollError(null);
        setDetailStatus("ready");
        onAnnounce("Opening in progress.");
        return;
      }
      if (decision.action === "committed") {
        clearOpening(targetCampaignId);
        setActiveJobId(null);
        setActiveJobKind(null);
        setJob(null);
        setPollError(null);
        setOutcome(null);
        setChecking(true);
        const refreshed = await refreshDetail();
        setChecking(false);
        if (refreshed) onAnnounce("Opening finished.");
        return;
      }
      if (decision.action === "terminal") {
        // An unverified result keeps the stored request id, so Check again can replay it.
        const confirm = decideTerminalFailure(decision.code).action === "confirm";
        if (!confirm) clearOpening(targetCampaignId);
        setActiveJobId(null);
        setActiveJobKind(null);
        setJob(null);
        setPollError(null);
        if (confirm) {
          setOutcome({
            reason: "unverified",
            title: "The result is not confirmed yet",
            message: decision.message,
          });
          onAnnounce("The result is not confirmed yet. Check again to see whether the opening was saved.");
          return;
        }
        setOutcome({
          reason: decision.status,
          title:
            jobFailureTitle(decision.code) ??
            (decision.status === "cancelled" ? "The opening was cancelled" : "The opening failed"),
          message: decision.message,
        });
        onAnnounce(
          decision.status === "cancelled"
            ? "The opening was cancelled."
            : `The opening failed. ${clipText(decision.message)}`,
        );
        return;
      }
      if (decision.action === "interrupted") {
        clearOpening(targetCampaignId);
        setActiveJobId(null);
        setActiveJobKind(null);
        setJob(null);
        setPollError(null);
        setOutcome({
          reason: "interrupted",
          title: "The opening was interrupted",
          message: decision.message,
        });
        onAnnounce("The opening was interrupted. Start a new opening.");
        return;
      }
      if (decision.action === "rejoin") {
        // The busy job may belong to another request. Its id is tracked in
        // memory only, so this tab's stored request is not overwritten.
        setActiveJobId(decision.jobId);
        setActiveJobKind("opening");
        setJob(null);
        setOutcome(null);
        setPollError(null);
        setDetailStatus("ready");
        onAnnounce("Opening in progress.");
        return;
      }
      if (decision.action === "turn_lost") {
        // Terminal: the stored request is dropped, and the turn-lost notice from
        // the refreshed detail replaces any retry loop.
        clearOpening(targetCampaignId);
        setActiveJobId(null);
        setActiveJobKind(null);
        setJob(null);
        setPollError(null);
        setOutcome({ reason: "turn_lost", title: "The opening was lost", message: decision.message });
        setChecking(true);
        const refreshed = await refreshDetail();
        setChecking(false);
        if (refreshed) onAnnounce("The opening was lost. Its turn could not be loaded.");
        return;
      }
      if (decision.action === "not_draft") {
        clearOpening(targetCampaignId);
        setActiveJobId(null);
        setActiveJobKind(null);
        setJob(null);
        setPollError(null);
        setOutcome(null);
        setChecking(true);
        const refreshed = await refreshDetail();
        setChecking(false);
        if (refreshed) onAnnounce("This campaign already has a committed opening.");
        return;
      }
      if (decision.clearRequestId) clearOpening(targetCampaignId);
      setActiveJobId(null);
      setActiveJobKind(null);
      setJob(null);
      setPollError(null);
      setOutcome(outcomeForStartError(decision.error));
      onAnnounce(`The opening did not start. ${clipText(decision.error.message)}`);
    },
    [refreshDetail, onAnnounce],
  );

  const applyActDecision = useCallback(
    async (decision: ActStartDecision, state: ActStorageState) => {
      setSending(false);
      if (decision.action === "poll") {
        writeAct(campaignId, {
          ...state,
          requestId: decision.requestId ?? state.requestId,
          jobId: decision.jobId,
        });
        setActiveJobId(decision.jobId);
        setActiveJobKind(jobKindForState(state));
        setJob(null);
        setActOutcome(null);
        setPollError(null);
        setDetailStatus("ready");
        onAnnounce("Turn in progress.");
        return;
      }
      if (decision.action === "committed") {
        clearAct(campaignId);
        setActiveJobId(null);
        setActiveJobKind(null);
        setJob(null);
        setPollError(null);
        setActOutcome(null);
        setRetryResolution(null);
        if (isOrdinaryActAction(state.action)) {
          const action = state.action;
          setComposer((previous) =>
            previous.kind === action.kind && previous.text.trim() === action.text
              ? { ...previous, text: "" }
              : previous,
          );
        }
        setChecking(true);
        const refreshed = await refreshDetail();
        setChecking(false);
        if (refreshed) onAnnounce("Turn finished.");
        return;
      }
      if (decision.action === "terminal") {
        // An unverified result keeps the stored request, so Check again replays it.
        const confirm = decideTerminalFailure(decision.code).action === "confirm";
        if (!confirm) clearAct(campaignId);
        setActiveJobId(null);
        setActiveJobKind(null);
        setJob(null);
        setPollError(null);
        if (confirm) {
          setRetryResolution(null);
          setActOutcome({
            reason: "unverified",
            title: "The result is not confirmed yet",
            error: clientError(decision.message),
          });
          onAnnounce("The result is not confirmed yet. Check again to see whether the turn was saved.");
          return;
        }
        setRetryResolution(isResolvingAction(state.action) ? state.action : null);
        setHistoryEpoch((value) => value + 1);
        setActOutcome({
          reason: decision.status,
          title:
            jobFailureTitle(decision.code) ??
            (decision.status === "cancelled" ? "The turn was cancelled" : "The turn failed"),
          error: clientError(decision.message),
        });
        onAnnounce(
          decision.status === "cancelled"
            ? "The turn was cancelled. Your action text is kept."
            : `The turn failed. ${clipText(decision.message)}`,
        );
        return;
      }
      if (decision.action === "interrupted") {
        clearAct(campaignId);
        setActiveJobId(null);
        setActiveJobKind(null);
        setJob(null);
        setPollError(null);
        setRetryResolution(isResolvingAction(state.action) ? state.action : null);
        setHistoryEpoch((value) => value + 1);
        setActOutcome({
          reason: "interrupted",
          title: "The turn was interrupted",
          error: clientError(decision.message),
        });
        onAnnounce("The turn was interrupted. Your action text is kept. Retry sends a new request.");
        return;
      }
      if (decision.action === "rejoin") {
        // The busy job may belong to another request. Its id is tracked in
        // memory only, so this tab's stored request is not overwritten.
        setActiveJobId(decision.jobId);
        setActiveJobKind(jobKindForState(state));
        setJob(null);
        setActOutcome(null);
        setPollError(null);
        setDetailStatus("ready");
        onAnnounce("Turn in progress.");
        return;
      }
      if (decision.action === "turn_lost") {
        // Terminal: the stored request is dropped. The composer text is kept, and
        // the refreshed detail shows the turn-lost notice.
        clearAct(campaignId);
        setActiveJobId(null);
        setActiveJobKind(null);
        setJob(null);
        setPollError(null);
        setRetryResolution(null);
        setActOutcome({
          reason: "turn_lost",
          title: "The turn was lost",
          error: clientError(decision.message),
        });
        setHistoryEpoch((value) => value + 1);
        await refreshDetail();
        onAnnounce("The turn was lost. Your action text is kept.");
        return;
      }
      if (decision.action === "head_conflict") {
        clearAct(campaignId);
        setActiveJobId(null);
        setActiveJobKind(null);
        setJob(null);
        setPollError(null);
        setRetryResolution(null);
        const backOffBlocked = decision.message === "This check cannot be avoided. Roll to resolve it.";
        setActOutcome({
          reason: "head_conflict",
          title: backOffBlocked ? "This check cannot be avoided" : "The story moved",
          error: clientError(decision.message),
        });
        setHistoryEpoch((value) => value + 1);
        onAnnounce(
          backOffBlocked
            ? "This check cannot be avoided. Roll to resolve it."
            : "The story moved. Your draft is kept.",
        );
        await refreshDetail();
        return;
      }
      if (decision.clearStored) clearAct(campaignId);
      setActiveJobId(null);
      setActiveJobKind(null);
      setJob(null);
      setPollError(null);
      setRetryResolution(isResolvingAction(state.action) ? state.action : null);
      const mappedOutcome = actOutcomeForError(decision.error);
      if (mappedOutcome.reason === "request_mismatch") {
        setActOutcome({
          ...mappedOutcome,
          error: clientError("This request ID was used for a different request. Send your text again."),
        });
      } else {
        setActOutcome(mappedOutcome);
      }
      if (decision.error.kind === "check_pending") {
        await refreshDetail();
      }
      onAnnounce(`The turn did not start. ${clipText(decision.error.message)}`);
    },
    [campaignId, refreshDetail, onAnnounce],
  );

  const applyRegenerateDecision = useCallback(
    async (decision: ActStartDecision, state: RegenerateStorageState) => {
      if (decision.action === "poll") {
        writeRegenerate(campaignId, {
          ...state,
          requestId: decision.requestId ?? state.requestId,
          jobId: decision.jobId,
        });
        setActiveJobId(decision.jobId);
        setActiveJobKind("regenerate");
        setJob(null);
        setRegenerateOutcome(null);
        setPollError(null);
        setDetailStatus("ready");
        const refreshed = await refreshDetail();
        if (!refreshed) setHistoryEpoch((value) => value + 1);
        onAnnounce("Regenerate in progress.");
        return;
      }
      if (decision.action === "committed") {
        clearRegenerate(campaignId);
        setActiveJobId(null);
        setActiveJobKind(null);
        setJob(null);
        setPollError(null);
        setRegenerateOutcome(null);
        const refreshed = await refreshDetail();
        if (!refreshed) setHistoryEpoch((value) => value + 1);
        onAnnounce("Turn regenerated.");
        return;
      }
      if (decision.action === "terminal") {
        // An unverified result keeps the stored request id, so Check again can replay it.
        const confirm = decideTerminalFailure(decision.code).action === "confirm";
        if (!confirm) clearRegenerate(campaignId);
        const targetTurnId = state.targetTurnId;
        setActiveJobId(null);
        setActiveJobKind(null);
        setJob(null);
        setPollError(null);
        const refreshed = await refreshDetail();
        const outcomeHeadRequestId = refreshed?.progress?.headRequestId ?? currentHeadRequestIdRef.current;
        if (confirm) {
          setRegenerateOutcome({
            reason: "unverified",
            title: "The result is not confirmed yet",
            message: decision.message,
            targetTurnId,
            retryable: false,
            unverified: true,
            headRequestId: outcomeHeadRequestId,
          });
          onAnnounce("The result is not confirmed yet. Check again to see whether the turn was saved.");
          return;
        }
        if (!refreshed) setHistoryEpoch((value) => value + 1);
        setRegenerateOutcome({
          reason: decision.status,
          title:
            jobFailureTitle(decision.code) ??
            (decision.status === "cancelled" ? "The regenerate was cancelled" : "The regenerate failed"),
          message: decision.message,
          targetTurnId,
          retryable: targetTurnId !== null,
          unverified: false,
          headRequestId: outcomeHeadRequestId,
        });
        onAnnounce(
          decision.status === "cancelled"
            ? "The regenerate was cancelled. The head stayed at the earlier turn."
            : `The regenerate failed. ${clipText(decision.message)}`,
        );
        return;
      }
      if (decision.action === "interrupted") {
        clearRegenerate(campaignId);
        setActiveJobId(null);
        setActiveJobKind(null);
        setJob(null);
        setPollError(null);
        const refreshed = await refreshDetail();
        if (!refreshed) setHistoryEpoch((value) => value + 1);
        setRegenerateOutcome({
          reason: "interrupted",
          title: "The regenerate was interrupted",
          message: decision.message,
          targetTurnId: state.targetTurnId,
          retryable: state.targetTurnId !== null,
          unverified: false,
          headRequestId: refreshed?.progress?.headRequestId ?? currentHeadRequestIdRef.current,
        });
        onAnnounce("The regenerate was interrupted. Retry sends a new request for the same turn.");
        return;
      }
      if (decision.action === "head_conflict") {
        clearRegenerate(campaignId);
        setActiveJobId(null);
        setActiveJobKind(null);
        setJob(null);
        setPollError(null);
        const refreshed = await refreshDetail();
        if (!refreshed) setHistoryEpoch((value) => value + 1);
        setRegenerateOutcome({
          reason: "head_conflict",
          title: "The story moved",
          message: decision.message,
          targetTurnId: null,
          retryable: false,
          unverified: false,
          headRequestId: refreshed?.progress?.headRequestId ?? currentHeadRequestIdRef.current,
        });
        onAnnounce("The story moved. History and Play now show the current head.");
        return;
      }
      if (decision.action === "turn_lost") {
        clearRegenerate(campaignId);
        setActiveJobId(null);
        setActiveJobKind(null);
        setJob(null);
        setPollError(null);
        const refreshed = await refreshDetail();
        if (!refreshed) setHistoryEpoch((value) => value + 1);
        setRegenerateOutcome({
          reason: "turn_lost",
          title: "The turn was lost",
          message: decision.message,
          targetTurnId: null,
          retryable: false,
          unverified: false,
          headRequestId: refreshed?.progress?.headRequestId ?? currentHeadRequestIdRef.current,
        });
        onAnnounce("The turn was lost and cannot be regenerated.");
        return;
      }
      if (decision.action === "rejoin") {
        // The busy job may belong to another request. Its id is tracked in
        // memory only, so this tab's stored regenerate identity is kept.
        setActiveJobId(decision.jobId);
        setActiveJobKind("regenerate");
        setJob(null);
        setRegenerateOutcome(null);
        setPollError(null);
        setDetailStatus("ready");
        onAnnounce("Regenerate in progress.");
        return;
      }
      const keepsStored = regenerateErrorOffersCheckAgain(decision);
      if (decision.clearStored) clearRegenerate(campaignId);
      setActiveJobId(null);
      setActiveJobKind(null);
      setJob(null);
      setPollError(null);
      const message = historyErrorMessage(decision.error);
      const running = decision.error.kind === "job_running";
      let refreshed: CampaignDetailResponse | null = null;
      if (decision.error.kind === "conflict") {
        refreshed = await refreshDetail();
        if (!refreshed) setHistoryEpoch((value) => value + 1);
      }
      setRegenerateOutcome({
        reason: decision.error.code ?? decision.error.kind,
        title: running
          ? "A turn is in progress"
          : keepsStored
            ? "The result is not confirmed yet"
            : "The turn was not regenerated",
        message,
        targetTurnId: keepsStored ? state.targetTurnId : null,
        retryable: false,
        unverified: keepsStored,
        headRequestId: refreshed?.progress?.headRequestId ?? currentHeadRequestIdRef.current,
      });
      if (running && state.targetTurnId) {
        setHistoryEpoch((value) => value + 1);
      }
      if (running) {
        onAnnounce("A turn is in progress.");
      } else if (keepsStored && decision.error.kind === "conflict") {
        onAnnounce("The campaign changed elsewhere. Reloaded the latest campaign. Check again.");
      } else if (keepsStored) {
        onAnnounce("The result is not confirmed yet. Check again with the same request.");
      } else {
        onAnnounce(`The turn was not regenerated. ${clipText(message)}`);
      }
    },
    [campaignId, refreshDetail, onAnnounce],
  );

  const submitRegenerate = useCallback(
    async (state: RegenerateStorageState, lockHeld = false) => {
      if (!lockHeld && !beginRegeneratePending()) return;
      try {
        const payload = regenerateRequestPayload(state);
        if (!payload) {
          clearRegenerate(campaignId);
          return;
        }
        writeRegenerate(campaignId, state);
        setRegenerateOutcome(null);
        setPollError(null);
        try {
          const response = await startRegenerate(
            campaignId,
            payload.requestId,
            payload.targetTurnId,
            payload.expectedHeadRequestId,
          );
          await applyRegenerateDecision(decideActStartPayload(response), state);
        } catch (error: unknown) {
          await applyRegenerateDecision(decideRegenerateStartError(toMappedError(error)), state);
        }
      } finally {
        endRegeneratePending();
      }
    },
    [campaignId, applyRegenerateDecision, beginRegeneratePending, endRegeneratePending],
  );

  const startRegenerateRequest = useCallback(
    async (targetTurnId: string) => {
      if (detail?.campaign && detail.campaign.narratorConnectionId === null) {
        onAnnounce("Choose a Narrator connection in Settings before you regenerate.");
        return;
      }
      if (
        regenerateRequestLocked({
          activeJobId,
          regeneratePending: regeneratePendingLock.current.pending,
        })
      ) {
        return;
      }
      const headRequestId = detail?.progress?.headRequestId ?? null;
      if (!headRequestId) {
        setRegenerateOutcome({
          reason: "head_conflict",
          title: "The campaign head is not ready",
          message: "Refresh History and try again.",
          targetTurnId: null,
          retryable: false,
          unverified: false,
          headRequestId: null,
        });
        onAnnounce("The campaign head is not ready to regenerate.");
        return;
      }
      let state: RegenerateStorageState;
      try {
        state = createRegenerateState({
          targetTurnId,
          expectedHeadRequestId: headRequestId,
          createId: () => generateRequestId(),
        });
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : "A request id could not be created.";
        setRegenerateOutcome({
          reason: "request",
          title: "The turn was not regenerated",
          message,
          targetTurnId: null,
          retryable: false,
          unverified: false,
          headRequestId,
        });
        onAnnounce(`The turn was not regenerated. ${clipText(message)}`);
        return;
      }
      clearAct(campaignId);
      await submitRegenerate(state);
    },
    [
      campaignId,
      detail?.progress?.headRequestId,
      detail?.campaign?.narratorConnectionId,
      activeJobId,
      submitRegenerate,
      onAnnounce,
    ],
  );

  const retryRegenerateRequest = useCallback(
    async (targetTurnId: string) => {
      if (activeJobId !== null) return;
      if (detail?.campaign && detail.campaign.narratorConnectionId === null) {
        onAnnounce("Choose a Narrator connection in Settings before you regenerate.");
        return;
      }
      if (!beginRegeneratePending()) return;
      let handedOff = false;
      try {
        const currentLocalHead = currentHeadRequestIdRef.current;
        const expectedOutcomeHead =
          outcomeForHead(regenerateOutcome, currentLocalHead)?.headRequestId ?? null;
        if (!expectedOutcomeHead) {
          onAnnounce("The story moved. Refresh History and try again.");
          return;
        }
        const fresh = await refreshDetail();
        if (!fresh) {
          onAnnounce("Could not refresh the campaign head. Try again.");
          return;
        }
        const currentHeadRequestId = fresh.progress?.headRequestId ?? null;
        if (!currentHeadRequestId) {
          onAnnounce("The campaign head is not ready to regenerate.");
          return;
        }
        if (currentHeadRequestId !== expectedOutcomeHead) {
          setRegenerateOutcome(null);
          onAnnounce("The story moved. History and Play now show the current head.");
          return;
        }
        let state: RegenerateStorageState;
        try {
          const previousBase = readRegenerate(campaignId);
          const previous: RegenerateStorageState = {
            ...previousBase,
            targetTurnId,
          };
          state = retryRegenerateState({
            previous,
            currentHeadRequestId,
            createId: () => generateRequestId(),
          });
        } catch (error: unknown) {
          const message = error instanceof Error ? error.message : "A request id could not be created.";
          setRegenerateOutcome((previous) =>
            previous
              ? { ...previous, message, headRequestId: currentHeadRequestId }
              : {
                  reason: "request",
                  title: "The turn was not regenerated",
                  message,
                  targetTurnId,
                  retryable: true,
                  unverified: false,
                  headRequestId: currentHeadRequestId,
                },
          );
          onAnnounce(`The turn was not regenerated. ${clipText(message)}`);
          return;
        }
        clearAct(campaignId);
        handedOff = true;
        await submitRegenerate(state, true);
      } finally {
        if (!handedOff) endRegeneratePending();
      }
    },
    [
      campaignId,
      detail?.campaign?.narratorConnectionId,
      refreshDetail,
      activeJobId,
      regenerateOutcome,
      submitRegenerate,
      beginRegeneratePending,
      endRegeneratePending,
      onAnnounce,
    ],
  );

  const checkAgainRegenerate = useCallback(async () => {
    if (detail?.campaign && detail.campaign.narratorConnectionId === null) {
      onAnnounce("Choose a Narrator connection in Settings before you regenerate.");
      return;
    }
    if (
      regenerateRequestLocked({
        activeJobId,
        regeneratePending: regeneratePendingLock.current.pending,
      })
    ) {
      return;
    }
    const stored = readRegenerate(campaignId);
    if (!regenerateRequestPayload(stored)) {
      setRegenerateOutcome(null);
      await refreshDetail();
      return;
    }
    await submitRegenerate(stored);
  }, [
    campaignId,
    detail?.campaign?.narratorConnectionId,
    refreshDetail,
    activeJobId,
    submitRegenerate,
    onAnnounce,
  ]);

  const replayRegenerate = useCallback(
    async (state: RegenerateStorageState) => {
      if (!regenerateRequestPayload(state)) {
        clearRegenerate(campaignId);
        return;
      }
      await submitRegenerate(state);
    },
    [campaignId, submitRegenerate],
  );

  const replayStoredOpening = useCallback(
    async (requestId: string) => {
      setChecking(true);
      try {
        const payload = await startOpening(campaignId, requestId);
        await applyDecision(decideOpeningStartPayload(payload), requestId, campaignId);
      } catch (error: unknown) {
        const mapped = toMappedError(error);
        await applyDecision(decideOpeningStartError(mapped), requestId, campaignId);
      } finally {
        setChecking(false);
      }
    },
    [campaignId, applyDecision],
  );

  const replayStoredAct = useCallback(
    async (state: ActStorageState) => {
      if (!state.requestId || !state.expectedHeadRequestId || !state.action) {
        clearAct(campaignId);
        return;
      }
      const action = state.action;
      const requestId = state.requestId;
      const expectedHeadRequestId = state.expectedHeadRequestId;
      setChecking(true);
      try {
        let payload;
        if (action.kind === "roll") {
          payload = await startRoll(campaignId, requestId, expectedHeadRequestId, action.checkId);
        } else if (action.kind === "back_off") {
          payload = await startBackOff(campaignId, requestId, expectedHeadRequestId, action.checkId);
        } else if (isOrdinaryActAction(action)) {
          payload = await startAct(campaignId, requestId, expectedHeadRequestId, action);
        } else {
          clearAct(campaignId);
          return;
        }
        await applyActDecision(decideActStartPayload(payload), state);
      } catch (error: unknown) {
        await applyActDecision(decideActStartError(toMappedError(error)), state);
      } finally {
        setChecking(false);
      }
    },
    [campaignId, applyActDecision],
  );

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    setDetailStatus("loading");
    setLoadError(null);
    setOutcome(null);
    setActOutcome(null);
    setRegenerateOutcome(null);
    releasePendingLock(regeneratePendingLock.current);
    setRegeneratePending(false);
    setPollError(null);
    setActiveJobId(null);
    setActiveJobKind(null);
    setRetryResolution(null);
    setJob(null);
    setChecking(false);
    setSending(false);
    getCampaign(campaignId, controller.signal)
      .then((response) => {
        if (cancelled) return;
        setDetail(response);
        const stored = readOpening(campaignId);
        const decision = decideOpeningEntry({
          state: response.state,
          headTurnId: response.progress?.headTurnId ?? null,
          hasHeadTurn: response.headTurn !== null,
          turnLost: response.progress?.turnLost !== null,
          inflightJobId: response.progress?.inflightJobId ?? null,
          stored,
        });
        if (decision.action === "show_turn") {
          clearOpening(campaignId);
          setDetailStatus("ready");
          const storedRegen = readRegenerate(campaignId);
          const regenDecision = decideRegenerateEntry({
            inflightJobId: response.progress?.inflightJobId ?? null,
            stored: storedRegen,
          });
          if (regenDecision.action === "poll") {
            setActiveJobId(regenDecision.jobId);
            setActiveJobKind("regenerate");
            setPollError(null);
            setRegenerateOutcome(null);
            onAnnounce("Regenerate in progress.");
            return;
          }
          if (regenDecision.action === "replay") {
            void replayRegenerate({
              kind: "regenerate",
              targetTurnId: regenDecision.targetTurnId,
              requestId: regenDecision.requestId,
              jobId: null,
              expectedHeadRequestId: regenDecision.expectedHeadRequestId,
            });
            return;
          }
          if (!isEmptyRegenerateState(storedRegen) && !storedRegen.requestId) {
            clearRegenerate(campaignId);
          }
          const storedAct = readAct(campaignId);
          const actDecision = decideActEntry({
            state: response.state,
            inflightJobId: response.progress?.inflightJobId ?? null,
            stored: storedAct,
          });
          if (actDecision.action === "poll") {
            // The inflight job may belong to another request, so its id is
            // stored only after polling confirms it is this tab's request.
            setActiveJobId(actDecision.jobId);
            setActiveJobKind(storedAct.action ? turnJobKindForAction(storedAct.action) : "act");
            setPollError(null);
            setActOutcome(null);
            onAnnounce("Turn in progress.");
          } else if (actDecision.action === "replay") {
            void replayStoredAct({
              ...storedAct,
              requestId: actDecision.requestId,
              expectedHeadRequestId: actDecision.expectedHeadRequestId,
              action: actDecision.actAction,
            });
          }
          return;
        }
        if (decision.action === "read_only") {
          setDetailStatus("ready");
          return;
        }
        if (decision.action === "poll") {
          setDetailStatus("ready");
          void applyDecision(
            {
              action: "poll",
              jobId: decision.jobId,
              requestId: decision.requestId ?? stored.requestId,
            },
            stored.requestId,
            campaignId,
          );
          return;
        }
        if (decision.action === "replay") {
          setDetailStatus("ready");
          void replayStoredOpening(decision.requestId);
          return;
        }
        setDetailStatus("ready");
      })
      .catch((error: unknown) => {
        if (cancelled || controller.signal.aborted) return;
        setLoadError(toMappedError(error));
        setDetailStatus("error");
      });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [
    campaignId,
    reloadKey,
    applyDecision,
    replayStoredOpening,
    replayStoredAct,
    replayRegenerate,
    onAnnounce,
  ]);

  useEffect(() => {
    if (!activeJobId || !activeJobKind) return;
    const poller = {
      stopped: false,
      inFlight: false,
      timerId: null as number | null,
      controller: null as AbortController | null,
      consecutiveErrors: 0,
      lastStatus: null as string | null,
      clearTimer() {
        if (this.timerId === null) return;
        window.clearTimeout(this.timerId);
        this.timerId = null;
      },
      arm() {
        if (this.stopped || this.timerId !== null) return;
        const delay = nextPollDelayMs(
          document.visibilityState === "visible",
          this.lastStatus,
          this.consecutiveErrors,
        );
        if (delay === null) return;
        this.timerId = window.setTimeout(() => {
          this.timerId = null;
          void poll();
        }, delay);
      },
      handleVisibility() {
        if (this.stopped) return;
        this.clearTimer();
        if (document.visibilityState === "visible") void poll();
      },
      beginRequest(): AbortController | null {
        if (this.stopped || this.inFlight || document.visibilityState === "hidden") return null;
        this.inFlight = true;
        this.controller = new AbortController();
        return this.controller;
      },
      endRequest() {
        this.inFlight = false;
      },
      dispose() {
        this.stopped = true;
        this.clearTimer();
        this.controller?.abort();
      },
    };

    const handleJobGone = async () => {
      const fresh = await refreshDetail();
      if (poller.stopped || !fresh) return;
      if (activeJobKind === "opening") {
        const gone = decideJobGone({
          headTurnId: fresh.progress?.headTurnId ?? null,
          hasHeadTurn: fresh.headTurn !== null,
          inflightJobId: fresh.progress?.inflightJobId ?? null,
        });
        if (gone.action === "show_turn") {
          clearOpening(campaignId);
          setActiveJobId(null);
          setActiveJobKind(null);
          setJob(null);
          setPollError(null);
          setOutcome(null);
          setDetailStatus("ready");
          onAnnounce("Opening finished.");
          return;
        }
        if (gone.action === "rejoin") {
          setActiveJobId(gone.jobId);
          setActiveJobKind("opening");
          setJob(null);
          setOutcome(null);
          setPollError(null);
          setDetailStatus("ready");
          onAnnounce("Opening in progress.");
          return;
        }
        clearOpening(campaignId);
        setActiveJobId(null);
        setActiveJobKind(null);
        setJob(null);
        setPollError(null);
        setOutcome({
          reason: "interrupted",
          title: "The opening was interrupted",
          message: "The opening job was lost. Start a new opening.",
        });
        onAnnounce("The opening was interrupted. Start a new opening.");
        return;
      }
      const storedAct = readAct(campaignId);
      if (activeJobKind === "regenerate") {
        const storedRegen = readRegenerate(campaignId);
        const gone = decideRegenerateJobGone(storedRegen);
        if (gone.action === "replay") {
          setActiveJobId(null);
          setActiveJobKind(null);
          setJob(null);
          setPollError(null);
          void submitRegenerate({
            ...storedRegen,
            jobId: null,
            requestId: gone.requestId,
            targetTurnId: gone.targetTurnId,
            expectedHeadRequestId: gone.expectedHeadRequestId,
          });
          return;
        }
        clearRegenerate(campaignId);
        setActiveJobId(null);
        setActiveJobKind(null);
        setJob(null);
        setPollError(null);
        setRegenerateOutcome({
          reason: "interrupted",
          title: "The regenerate was interrupted",
          message: "The regenerate job was lost. Retry sends a new request for the same turn.",
          targetTurnId: storedRegen.targetTurnId,
          retryable: storedRegen.targetTurnId !== null,
          unverified: false,
          headRequestId: fresh.progress?.headRequestId ?? currentHeadRequestIdRef.current,
        });
        onAnnounce("The regenerate was interrupted. Retry sends a new request for the same turn.");
        return;
      }
      const gone = decideActJobGone({
        headRequestId: fresh.progress?.headRequestId ?? null,
        inflightJobId: fresh.progress?.inflightJobId ?? null,
        stored: storedAct,
      });
      if (gone.action === "rejoin") {
        setActiveJobId(gone.jobId);
        setActiveJobKind(storedAct.action ? turnJobKindForAction(storedAct.action) : "act");
        setJob(null);
        setActOutcome(null);
        setPollError(null);
        setDetailStatus("ready");
        onAnnounce("Turn in progress.");
        return;
      }
      if (gone.action === "replay") {
        setActiveJobId(null);
        setActiveJobKind(null);
        setJob(null);
        setPollError(null);
        void replayStoredAct({
          ...storedAct,
          requestId: gone.requestId,
          expectedHeadRequestId: gone.expectedHeadRequestId,
          action: gone.actAction,
        });
        return;
      }
      clearAct(campaignId);
      setActiveJobId(null);
      setActiveJobKind(null);
      setJob(null);
      setPollError(null);
      setRetryResolution(isResolvingAction(storedAct.action) ? storedAct.action : null);
      setActOutcome({
        reason: "interrupted",
        title: "The turn was interrupted",
        error: clientError("The turn job was lost. Your action text is kept. Retry sends a new request."),
      });
      onAnnounce("The turn was interrupted. Your action text is kept.");
    };

    // A job from another request ended. This tab's stored request is stale, so
    // it is dropped. The composer text stays, and the next send uses a new id.
    const finishForeignJob = async () => {
      if (activeJobKind === "opening") {
        clearOpening(campaignId);
      } else if (activeJobKind === "regenerate") {
        clearRegenerate(campaignId);
      } else {
        clearAct(campaignId);
      }
      setActiveJobId(null);
      setActiveJobKind(null);
      setJob(null);
      setPollError(null);
      setRetryResolution(null);
      const refreshed = await refreshDetail();
      if (refreshed) onAnnounce("The other job finished. Your draft is kept.");
    };

    const handleOtherJob = () => {
      setActiveJobId(null);
      setActiveJobKind(null);
      setJob(null);
      setPollError(null);
      setRetryResolution(null);
      if (activeJobKind === "opening") {
        setOutcome({
          reason: "busy",
          title: "Another job is using this campaign",
          message: "Wait until the other job finishes, then try again.",
        });
        onAnnounce("Another job is using this campaign.");
      } else if (activeJobKind === "regenerate") {
        const storedRegen = readRegenerate(campaignId);
        clearRegenerate(campaignId);
        setRegenerateOutcome({
          reason: "busy",
          title: "Another job is using this campaign",
          message: "Wait until the other job finishes, then try again.",
          targetTurnId: storedRegen.targetTurnId,
          retryable: false,
          unverified: false,
          headRequestId: currentHeadRequestIdRef.current,
        });
        onAnnounce("Another job is using this campaign.");
      } else {
        clearAct(campaignId);
        setActOutcome({
          reason: "busy",
          title: "Another job is using this campaign",
          error: clientError("Wait until the other job finishes, then try again."),
        });
        onAnnounce("Another job is using this campaign.");
      }
      setHistoryEpoch((value) => value + 1);
    };

    const poll = async () => {
      const controller = poller.beginRequest();
      if (controller === null) return;
      try {
        const view = await getJob(activeJobId, controller.signal);
        if (poller.stopped) return;
        poller.consecutiveErrors = 0;
        poller.lastStatus = view.status;
        setPollError(null);
        setJob(view);
        const synced = Date.now();
        setJobSyncedAt(synced);
        setNowMs(synced);
        const jobKindMatches =
          activeJobKind === "regenerate"
            ? view.kind === "opening" ||
              view.kind === "act" ||
              view.kind === "roll" ||
              view.kind === "back_off"
            : view.kind === activeJobKind;
        if (!jobKindMatches) {
          handleOtherJob();
          return;
        }
        const storedRequestId =
          activeJobKind === "opening"
            ? readOpening(campaignId).requestId
            : activeJobKind === "regenerate"
              ? readRegenerate(campaignId).requestId
              : readAct(campaignId).requestId;
        if (isForeignJob(storedRequestId, view.requestId)) {
          // Another request's job: track it for display and polling only.
          if (!isActiveJobStatus(view.status)) {
            await finishForeignJob();
            return;
          }
        } else if (view.requestId && isActiveJobStatus(view.status)) {
          if (activeJobKind === "opening") {
            writeOpening(campaignId, { requestId: view.requestId, jobId: view.jobId });
          } else if (activeJobKind === "regenerate") {
            const storedRegen = readRegenerate(campaignId);
            writeRegenerate(campaignId, {
              ...storedRegen,
              requestId: view.requestId,
              jobId: view.jobId,
            });
          } else {
            const storedAct = readAct(campaignId);
            writeAct(campaignId, {
              ...storedAct,
              requestId: view.requestId,
              jobId: view.jobId,
            });
          }
        }
        if (view.status === "committed") {
          if (activeJobKind === "opening") {
            await applyDecision(
              { action: "committed", turnId: view.turnId ?? "" },
              view.requestId,
              campaignId,
            );
          } else if (activeJobKind === "regenerate") {
            await applyRegenerateDecision(
              { action: "committed", turnId: view.turnId ?? "" },
              readRegenerate(campaignId),
            );
          } else {
            await applyActDecision({ action: "committed", turnId: view.turnId ?? "" }, readAct(campaignId));
          }
          return;
        }
        if (view.status === "failed" || view.status === "cancelled") {
          if (activeJobKind === "opening") {
            await applyDecision(
              {
                action: "terminal",
                status: view.status,
                message:
                  view.error?.message ??
                  (view.status === "cancelled" ? "The opening was cancelled." : "The opening failed."),
                code: view.error?.code ?? null,
              },
              view.requestId,
              campaignId,
            );
          } else if (activeJobKind === "regenerate") {
            await applyRegenerateDecision(
              {
                action: "terminal",
                status: view.status,
                message:
                  view.status === "cancelled"
                    ? "The regenerate was cancelled before it finished."
                    : (view.error?.message ?? "The regenerate failed."),
                code: view.error?.code ?? null,
                clearStored: true,
                freshRequestId: true,
              },
              readRegenerate(campaignId),
            );
          } else {
            await applyActDecision(
              {
                action: "terminal",
                status: view.status,
                message:
                  view.error?.message ??
                  (view.status === "cancelled" ? "The turn was cancelled." : "The turn failed."),
                code: view.error?.code ?? null,
                clearStored: true,
                freshRequestId: true,
              },
              readAct(campaignId),
            );
          }
          return;
        }
        if (!isActiveJobStatus(view.status)) {
          handleOtherJob();
          return;
        }
        poller.arm();
      } catch (error: unknown) {
        if (poller.stopped || controller.signal.aborted) return;
        const mapped = toMappedError(error);
        if (mapped.kind === "not_found") {
          await handleJobGone();
          return;
        }
        setPollError(mapped);
        if (mapped.kind === "auth") {
          onAnnounce(`Could not get the job status. ${clipText(mapped.message)}`);
          return;
        }
        poller.consecutiveErrors += 1;
        onAnnounce(`Could not get the job status. ${clipText(mapped.message)}`);
        poller.arm();
      } finally {
        poller.endRequest();
      }
    };

    const onVisibility = () => poller.handleVisibility();
    document.addEventListener("visibilitychange", onVisibility);
    void poll();
    return () => {
      poller.dispose();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [
    activeJobId,
    activeJobKind,
    campaignId,
    pollAttempt,
    applyDecision,
    applyActDecision,
    applyRegenerateDecision,
    replayStoredAct,
    submitRegenerate,
    refreshDetail,
    onAnnounce,
  ]);

  const jobActive = job !== null && isActiveJobStatus(job.status);
  useEffect(() => {
    if (!jobActive || !job) return;
    setNowMs(Date.now());
    const interval = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(interval);
  }, [jobActive, job?.jobId]);

  useEffect(() => {
    if (activeJobId === null) setCancelBlocked(null);
  }, [activeJobId]);

  const cancelRunning = async () => {
    if (!job || !jobCancelAvailable(job) || cancelling) return;
    setCancelling(true);
    setPollError(null);
    setCancelBlocked(null);
    const kind = activeJobKind;
    try {
      const view = await cancelJob(job.jobId);
      const synced = Date.now();
      setJob(view);
      setJobSyncedAt(synced);
      setNowMs(synced);
      if (view.status === "cancelled" || view.status === "failed") {
        if (kind === "opening") {
          await applyDecision(
            {
              action: "terminal",
              status: view.status,
              message:
                view.error?.message ??
                (view.status === "cancelled" ? "The opening was cancelled." : "The opening failed."),
              code: view.error?.code ?? null,
            },
            view.requestId,
            campaignId,
          );
        } else if (kind === "regenerate") {
          await applyRegenerateDecision(
            {
              action: "terminal",
              status: view.status,
              message:
                view.status === "cancelled"
                  ? "The regenerate was cancelled before it finished."
                  : (view.error?.message ?? "The regenerate failed."),
              code: view.error?.code ?? null,
              clearStored: true,
              freshRequestId: true,
            },
            readRegenerate(campaignId),
          );
        } else {
          await applyActDecision(
            {
              action: "terminal",
              status: view.status,
              message:
                view.error?.message ??
                (view.status === "cancelled" ? "The turn was cancelled." : "The turn failed."),
              code: view.error?.code ?? null,
              clearStored: true,
              freshRequestId: true,
            },
            readAct(campaignId),
          );
        }
      } else if (view.status === "committed") {
        if (kind === "opening") {
          await applyDecision({ action: "committed", turnId: view.turnId ?? "" }, view.requestId, campaignId);
        } else if (kind === "regenerate") {
          await applyRegenerateDecision(
            { action: "committed", turnId: view.turnId ?? "" },
            readRegenerate(campaignId),
          );
        } else {
          await applyActDecision({ action: "committed", turnId: view.turnId ?? "" }, readAct(campaignId));
        }
      } else {
        setPollAttempt((value) => value + 1);
      }
    } catch (error: unknown) {
      const mapped = toMappedError(error);
      if (cancelBlockedError(mapped)) {
        // Records are being saved. Keep the job and its stored request intact so
        // polling still commits the written story.
        setCancelling(false);
        setPollError(null);
        setCancelBlocked(mapped.message);
        setJob((previous) =>
          previous && previous.phase !== "recording" && previous.phase !== "finishing"
            ? { ...previous, phase: "recording" }
            : previous,
        );
        setPollAttempt((value) => value + 1);
        onAnnounce(mapped.message);
        return;
      }
      setPollError(mapped);
      onAnnounce(
        `Could not cancel the ${kind === "opening" ? "opening" : kind === "regenerate" ? "regenerate" : "turn"}. ${clipText(mapped.message)}`,
      );
    } finally {
      setCancelling(false);
    }
  };

  const retryOpening = async () => {
    if (retrying) return;
    setRetrying(true);
    setPollError(null);
    clearOpening(campaignId);
    const requestId = generateRequestId();
    writeOpening(campaignId, { requestId, jobId: null });
    try {
      const payload = await startOpening(campaignId, requestId);
      await applyDecision(decideOpeningStartPayload(payload), requestId, campaignId);
    } catch (error: unknown) {
      const mapped = toMappedError(error);
      await applyDecision(decideOpeningStartError(mapped), requestId, campaignId);
    } finally {
      setRetrying(false);
    }
  };

  const startActRequest = async () => {
    if (sending || regeneratePendingLock.current.pending) return;
    if (detail?.campaign && detail.campaign.narratorConnectionId === null) {
      setActOutcome({
        reason: "connection_missing",
        title: "Choose a Narrator connection",
        error: clientError("Choose a Narrator connection in Settings before you send actions."),
      });
      onAnnounce("Choose a Narrator connection in Settings before you send actions.");
      return;
    }
    const headRequestId = detail?.progress?.headRequestId ?? null;
    const pendingCheckNow = detail?.headTurn?.stateAfter.pendingCheck ?? null;
    if (pendingCheckNow) {
      setActOutcome({
        reason: "check_pending",
        title: "Resolve the pending check first",
        error: clientError("Resolve the pending check before playing another action."),
      });
      onAnnounce("Resolve the pending check before playing another action.");
      return;
    }
    const text = composer.text.trim();
    if (!headRequestId || text.length === 0) return;
    const action = { kind: composer.kind, text };
    const requestId = generateRequestId();
    const state: ActStorageState = {
      requestId,
      jobId: null,
      expectedHeadRequestId: headRequestId,
      action,
    };
    clearRegenerate(campaignId);
    writeAct(campaignId, state);
    setSending(true);
    setActOutcome(null);
    setPollError(null);
    setRetryResolution(null);
    try {
      const payload = await startAct(campaignId, requestId, headRequestId, action);
      await applyActDecision(decideActStartPayload(payload), state);
    } catch (error: unknown) {
      await applyActDecision(decideActStartError(toMappedError(error)), state);
    } finally {
      setSending(false);
    }
  };

  const startResolutionRequest = async (kind: "roll" | "back_off", checkId: string) => {
    if (sending || activeJobId !== null || regeneratePendingLock.current.pending) return;
    if (detail?.campaign && detail.campaign.narratorConnectionId === null) {
      setActOutcome({
        reason: "connection_missing",
        title: "Choose a Narrator connection",
        error: clientError("Choose a Narrator connection in Settings before you resolve the check."),
      });
      onAnnounce("Choose a Narrator connection in Settings before you resolve the check.");
      return;
    }
    const headRequestIdNow = detail?.progress?.headRequestId ?? null;
    const pendingNow = detail?.headTurn?.stateAfter.pendingCheck ?? null;
    if (!headRequestIdNow || !pendingNow || pendingNow.id !== checkId) return;
    const action: ResolvingAction = { kind, checkId };
    const requestId = generateRequestId();
    const state: ActStorageState = {
      requestId,
      jobId: null,
      expectedHeadRequestId: headRequestIdNow,
      action,
    };
    clearRegenerate(campaignId);
    writeAct(campaignId, state);
    setSending(true);
    setActOutcome(null);
    setPollError(null);
    setRetryResolution(null);
    try {
      const payload =
        kind === "roll"
          ? await startRoll(campaignId, requestId, headRequestIdNow, checkId)
          : await startBackOff(campaignId, requestId, headRequestIdNow, checkId);
      await applyActDecision(decideActStartPayload(payload), state);
    } catch (error: unknown) {
      await applyActDecision(decideActStartError(toMappedError(error)), state);
    } finally {
      setSending(false);
    }
  };

  const fillChoice = (choice: { kind: string; text: string }) => {
    const filled = applyChoiceToComposer(choice);
    setComposer((previous) => ({
      ...previous,
      kind: filled.kind,
      text: filled.text.slice(0, PROBE_LIMITS.actionTextMax),
    }));
    const label = filled.kind === "say" ? "Say" : "Do";
    onAnnounce(`Idea text filled the ${label} action.`);
  };

  const elapsedMs = job ? elapsedMsForJob(job, nowMs, jobSyncedAt) : 0;
  const turn = detail?.headTurn ?? null;
  // Speaker labels run for the displayed head Turn on the Play tab only. The
  // hook is called unconditionally; it no-ops when the tab is inactive, the
  // feature is Off, or there is no prose Turn.
  const speakerLabels = useSpeakerLabels({
    campaignId,
    turn,
    speakerConnectionId: detail?.campaign?.speakerConnectionId ?? null,
    active: campaignTab === "play",
    onAnnounce,
  });
  const speakerProseLabels: StoryProseSpeakerLabels | null =
    speakerLabels.view?.status === "ready" && speakerLabels.quotes.length > 0
      ? {
          quotes: speakerLabels.quotes.map((quote) => ({
            q: quote.q,
            label: quote.label,
            choices: speakerLabels.choices,
          })),
          correction: speakerLabels.correction,
          onCorrect: speakerLabels.correct,
        }
      : null;
  const pendingCheck = turn?.stateAfter.pendingCheck ?? null;
  const showIdeas = turn
    ? ideasControlVisible({ turnKind: turn.kind, pendingCheckPresent: pendingCheck !== null })
    : false;
  const turnIdeas = turn ? ideaChips(turn.suggestions) : [];
  const recordsFailure = turn ? recordsFailureNotice(turn.notices) : null;
  const planOutputExhausted = turn ? planOutputExhaustedNotice(turn.stateAfter) : null;
  const recordsCorrectionTab = recordsCorrectionTarget(turn?.stateAfter);
  const turnLost = detail?.progress?.turnLost ?? null;
  const headMissingActive = detail?.state === "active" && detail.headTurn === null;
  const connectionMissing = detail?.campaign != null && detail.campaign.narratorConnectionId === null;
  const openingActive = activeJobId !== null && activeJobKind === "opening";
  const turnJobActive = activeJobId !== null && activeJobKind !== null && activeJobKind !== "opening";
  const actJobActive = activeJobId !== null && activeJobKind === "act";
  const resolutionJobActive =
    activeJobId !== null && (activeJobKind === "roll" || activeJobKind === "back_off");
  const headRequestId = detail?.progress?.headRequestId ?? null;
  const composerLocked = composerLockedFor({
    turnJobActive,
    sending,
    pendingCheck: pendingCheck !== null,
    regeneratePending: regeneratePending || regeneratePendingLock.current.pending,
  });
  const canSend =
    !connectionMissing &&
    actSubmissionAvailable({
      pendingCheckPresent: pendingCheck !== null,
      locked: composerLocked,
      text: composer.text,
      hasHeadRequestId: headRequestId !== null,
    });
  const resolutionBusy =
    sending ||
    regenerateRequestLocked({
      activeJobId,
      regeneratePending: regeneratePending || regeneratePendingLock.current.pending,
    });
  const canResolve =
    !connectionMissing &&
    pendingCheck !== null &&
    resolutionActionAvailable({
      pendingCheckId: pendingCheck.id,
      checkId: pendingCheck.id,
      hasHeadRequestId: headRequestId !== null,
      busy: resolutionBusy,
    });
  const canRetryResolution =
    !connectionMissing &&
    retryResolution !== null &&
    pendingCheck !== null &&
    resolutionActionAvailable({
      pendingCheckId: pendingCheck.id,
      checkId: retryResolution.checkId,
      hasHeadRequestId: headRequestId !== null,
      busy: resolutionBusy,
    });

  // Re-POSTs the stored request id, so the server answers from Progress.
  const checkAgainAct = () => {
    const stored = readAct(campaignId);
    if (!stored.requestId || !stored.expectedHeadRequestId || !stored.action) return;
    void replayStoredAct(stored);
  };

  const renderActOutcome = () => {
    if (!actOutcome) return null;
    const unverified = actOutcome.reason === "unverified";
    return (
      <ErrorBox
        title={actOutcome.title}
        error={actOutcome.error}
        testId="act-error"
        reason={actOutcome.reason}
      >
        <div className="tavola-actions">
          {unverified ? (
            <button
              type="button"
              className="tavola-primary"
              data-testid="act-check-again"
              onClick={checkAgainAct}
            >
              Check again
            </button>
          ) : (
            <button
              type="button"
              className="tavola-primary"
              data-testid="act-retry"
              onClick={() => {
                if (retryResolution) {
                  void startResolutionRequest(retryResolution.kind, retryResolution.checkId);
                } else {
                  void startActRequest();
                }
              }}
              disabled={retryResolution ? !canRetryResolution : !canSend}
            >
              Retry
            </button>
          )}
        </div>
      </ErrorBox>
    );
  };

  const renderPendingCheck = () => {
    if (!pendingCheck) return null;
    const rows = publicCheckRows(pendingCheck);
    const actionText = publicCheckActionText(turn);
    const tierLabel = checkTierLabel(pendingCheck.tier);
    const targetText = checkTargetText(pendingCheck.tier, pendingCheck.baseTier, pendingCheck.edge);
    const edgeLine = checkEdgeShiftLine(pendingCheck.baseTier, pendingCheck.edge);
    const backOffAllowed = pendingCheckBackOffAllowed(pendingCheck);
    const backOffNotice = pendingCheckBackOffNotice(pendingCheck);
    return (
      <section
        className="tavola-notice"
        aria-labelledby="tavola-pending-check-heading"
        data-testid="pending-check"
      >
        <h3 id="tavola-pending-check-heading">The GM calls for a roll</h3>
        {actionText ? <p data-testid="check-action">Your action: {actionText}</p> : null}
        <dl className="tavola-dl">
          {tierLabel ? (
            <div>
              <dt>Tier</dt>
              <dd data-testid="check-tier">{tierLabel}</dd>
            </div>
          ) : null}
          {targetText ? (
            <div>
              <dt>Roll</dt>
              <dd data-testid="check-target">{targetText}</dd>
            </div>
          ) : null}
          <div>
            <dt>Stake</dt>
            <dd data-testid="check-stake">{pendingCheck.stake}</dd>
          </div>
        </dl>
        {edgeLine ? (
          <p className="tavola-muted" data-testid="check-edge">
            {edgeLine}
          </p>
        ) : null}
        <ul className="tavola-notice-list" data-testid="check-bands">
          {rows.map((row) => (
            <li key={row.key} data-testid={`check-band-${row.key}`}>
              <span data-testid={`check-label-${row.key}`}>{row.label}</span>:{" "}
              <span data-testid={`check-percent-${row.key}`}>{row.percentText}</span>
              {row.detail ? (
                <>
                  {" "}
                  <span data-testid={`check-detail-${row.key}`}>{row.detail}</span>
                </>
              ) : null}
            </li>
          ))}
        </ul>
        <p className="tavola-muted" data-testid="check-natural-note">
          {CHECK_NATURAL_LINE}
        </p>
        {resolutionJobActive ? (
          <div className="tavola-notice" data-testid="check-running">
            {job ? (
              <WaitingDetails
                elapsedMs={elapsedMs}
                narratorLabel={narratorLabel}
                testIdPrefix="check"
                canCancel={jobCancelAvailable(job)}
                phase={job.phase}
                status={job.status}
                cancelBlocked={cancelBlocked}
                roll={job.roll ?? null}
              />
            ) : (
              <p data-testid="check-starting">Starting the check resolution.</p>
            )}
            {jobCancelAvailable(job) ? (
              <div className="tavola-actions">
                <button
                  type="button"
                  data-testid="check-cancel"
                  onClick={() => void cancelRunning()}
                  disabled={cancelling}
                >
                  {cancelling ? "Cancelling..." : "Cancel"}
                </button>
              </div>
            ) : null}
            {pollError ? (
              <ErrorBox title="Could not get the turn status" error={pollError} testId="check-poll-error">
                <div className="tavola-actions">
                  <button
                    type="button"
                    data-testid="check-poll-retry"
                    onClick={() => {
                      setPollError(null);
                      setPollAttempt((value) => value + 1);
                    }}
                  >
                    Retry
                  </button>
                </div>
              </ErrorBox>
            ) : null}
          </div>
        ) : null}
        <div className="tavola-actions">
          <button
            type="button"
            className="tavola-primary"
            data-testid="check-roll"
            disabled={!canResolve}
            onClick={() => void startResolutionRequest("roll", pendingCheck.id)}
          >
            Roll
          </button>
          {backOffAllowed ? (
            <button
              type="button"
              data-testid="check-back-off"
              disabled={!canResolve}
              onClick={() => void startResolutionRequest("back_off", pendingCheck.id)}
            >
              Back off
            </button>
          ) : null}
        </div>
        {backOffNotice ? (
          <p className="tavola-muted" data-testid="check-back-off-notice">
            {backOffNotice}
          </p>
        ) : null}
      </section>
    );
  };

  const renderRegenerateProgress = () => {
    if (activeJobKind !== "regenerate" && !regeneratePending) return null;
    if (regeneratePending && activeJobKind !== "regenerate") {
      return (
        <div className="tavola-notice" data-testid="history-regenerate-running" data-state="pending">
          <p className="tavola-label" data-testid="history-regenerate-pending">
            Regenerating…
          </p>
          <p data-testid="history-regenerate-starting">Starting the regenerate.</p>
        </div>
      );
    }
    return (
      <div className="tavola-notice" data-testid="history-regenerate-running">
        {job ? (
          <WaitingDetails
            elapsedMs={elapsedMs}
            narratorLabel={narratorLabel}
            testIdPrefix="history-regenerate"
            canCancel={jobCancelAvailable(job)}
            phase={job.phase}
            status={job.status}
            cancelBlocked={cancelBlocked}
            roll={job.roll ?? null}
          />
        ) : (
          <p data-testid="history-regenerate-starting">Starting the regenerate.</p>
        )}
        {jobCancelAvailable(job) ? (
          <div className="tavola-actions">
            <button
              type="button"
              data-testid="history-regenerate-cancel"
              onClick={() => void cancelRunning()}
              disabled={cancelling}
            >
              {cancelling ? "Cancelling..." : "Cancel"}
            </button>
          </div>
        ) : null}
        {pollError ? (
          <ErrorBox
            title="Could not get the regenerate status"
            error={pollError}
            testId="history-regenerate-poll-error"
          >
            <div className="tavola-actions">
              <button
                type="button"
                data-testid="history-regenerate-poll-retry"
                onClick={() => {
                  setPollError(null);
                  setPollAttempt((value) => value + 1);
                }}
              >
                Retry
              </button>
            </div>
          </ErrorBox>
        ) : null}
      </div>
    );
  };

  const renderComposer = () => (
    <section className="tavola-section" aria-labelledby="tavola-composer-heading" data-testid="composer">
      <h3 id="tavola-composer-heading">Your action</h3>
      {renderActOutcome()}
      {actJobActive ? (
        <div className="tavola-notice" data-testid="act-running">
          {job ? (
            <WaitingDetails
              elapsedMs={elapsedMs}
              narratorLabel={narratorLabel}
              testIdPrefix="act"
              canCancel={jobCancelAvailable(job)}
              phase={job.phase}
              status={job.status}
              cancelBlocked={cancelBlocked}
              roll={job.roll ?? null}
            />
          ) : (
            <p data-testid="act-starting">Starting the turn.</p>
          )}
          {jobCancelAvailable(job) ? (
            <div className="tavola-actions">
              <button
                type="button"
                data-testid="act-cancel"
                onClick={() => void cancelRunning()}
                disabled={cancelling}
              >
                {cancelling ? "Cancelling..." : "Cancel"}
              </button>
            </div>
          ) : null}
          {pollError ? (
            <ErrorBox title="Could not get the turn status" error={pollError} testId="act-poll-error">
              <div className="tavola-actions">
                <button
                  type="button"
                  data-testid="act-poll-retry"
                  onClick={() => {
                    setPollError(null);
                    setPollAttempt((value) => value + 1);
                  }}
                >
                  Retry
                </button>
              </div>
            </ErrorBox>
          ) : null}
        </div>
      ) : null}
      {pendingCheck && !turnJobActive ? (
        <p className="tavola-muted" data-testid="composer-blocked">
          Resolve the pending check before sending another action.
        </p>
      ) : null}
      <fieldset className="tavola-fieldset">
        <legend>Action type</legend>
        <div className="tavola-radio-row">
          <label className="tavola-radio">
            <input
              type="radio"
              name="tavola-act-kind"
              value="say"
              data-testid="composer-kind-say"
              checked={composer.kind === "say"}
              disabled={composerLocked}
              onChange={() => setComposer((previous) => ({ ...previous, kind: "say" as ActActionKind }))}
            />
            Say
          </label>
          <label className="tavola-radio">
            <input
              type="radio"
              name="tavola-act-kind"
              value="do"
              data-testid="composer-kind-do"
              checked={composer.kind === "do"}
              disabled={composerLocked}
              onChange={() => setComposer((previous) => ({ ...previous, kind: "do" as ActActionKind }))}
            />
            Do
          </label>
        </div>
      </fieldset>
      <div className="tavola-field">
        <label htmlFor="tavola-composer-text">Action text</label>
        <textarea
          id="tavola-composer-text"
          data-testid="composer-text"
          value={composer.text}
          maxLength={PROBE_LIMITS.actionTextMax}
          disabled={composerLocked}
          onChange={(event) =>
            setComposer((previous) => ({
              ...previous,
              text: event.target.value.slice(0, PROBE_LIMITS.actionTextMax),
            }))
          }
        />
      </div>
      <div className="tavola-actions">
        <button
          type="button"
          className="tavola-primary"
          data-testid="composer-send"
          disabled={!canSend}
          onClick={() => void startActRequest()}
        >
          {sending ? "Sending..." : "Send"}
        </button>
      </div>
    </section>
  );

  const resolutionDisplay = turn
    ? turnResolutionDisplay({
        kind: turn.kind,
        roll: turn.roll,
        backOff: turn.backOff,
        check: turn.check,
      })
    : null;
  const regenerateWaiting = regeneratePending || regeneratePendingLock.current.pending;
  const regenerateProgressElement =
    activeJobKind === "regenerate" || regenerateWaiting ? renderRegenerateProgress() : null;
  const visibleRegenerateOutcome = outcomeForHead(regenerateOutcome, detail?.progress?.headRequestId ?? null);
  const historyView = detail ? (
    <HistoryView
      campaignId={campaignId}
      campaignState={detail.state}
      campaignRevision={detail.revision}
      speakerConnectionId={detail.campaign?.speakerConnectionId ?? null}
      headTurnId={detail.progress?.headTurnId ?? null}
      headRequestId={detail.progress?.headRequestId ?? null}
      historyEpoch={historyEpoch}
      gmNotesOn={gmNotesOn}
      jobActive={activeJobId !== null || regenerateWaiting}
      connectionReady={!connectionMissing}
      regenerateProgress={regenerateProgressElement}
      regenerateOutcome={visibleRegenerateOutcome}
      onStartRegenerate={(targetTurnId) => void startRegenerateRequest(targetTurnId)}
      onRetryRegenerate={(targetTurnId) => void retryRegenerateRequest(targetTurnId)}
      onCheckAgainRegenerate={() => void checkAgainRegenerate()}
      onHeadMoved={applyHeadMoved}
      onRefreshHead={refreshDetail}
      onCampaignUpdated={applyCampaignWrite}
      onOpenCorrection={() => setCampaignTab(recordsCorrectionTab)}
      onAnnounce={onAnnounce}
    />
  ) : null;
  const settingsPending =
    pendingSettings !== null && pendingSettings.campaignId === campaignId ? pendingSettings : null;
  const settingsView = detail?.campaign ? (
    <SettingsView
      campaign={detail.campaign}
      revision={detail.revision}
      pending={settingsPending}
      savingFields={settingsSavingFields}
      savingConnection={settingsSavingConnection}
      savingPlanning={settingsSavingPlanning}
      savingRecords={settingsSavingRecords}
      savingSpeaker={settingsSavingSpeaker}
      savingStoreRawOutput={settingsSavingStoreRawOutput}
      onSavingFieldsChange={setSettingsSavingFields}
      onSavingConnectionChange={setSettingsSavingConnection}
      onSavingPlanningChange={setSettingsSavingPlanning}
      onSavingRecordsChange={setSettingsSavingRecords}
      onSavingSpeakerChange={setSettingsSavingSpeaker}
      onSavingStoreRawOutputChange={setSettingsSavingStoreRawOutput}
      onFieldChange={(field, value) =>
        setPendingSettings((previous) => applyPendingFieldChange(previous, campaignId, field, value))
      }
      onConnectionChange={(connectionId) =>
        setPendingSettings((previous) => applyPendingConnectionChange(previous, campaignId, connectionId))
      }
      onPlanConnectionChange={(connectionId) =>
        setPendingSettings((previous) => applyPendingPlanConnectionChange(previous, campaignId, connectionId))
      }
      onRecordsConnectionChange={(connectionId) =>
        setPendingSettings((previous) =>
          applyPendingRecordsConnectionChange(previous, campaignId, connectionId),
        )
      }
      onSpeakerConnectionChange={(connectionId) =>
        setPendingSettings((previous) =>
          applyPendingSpeakerConnectionChange(previous, campaignId, connectionId),
        )
      }
      onStoreRawOutputChange={(value) =>
        setPendingSettings((previous) => applyPendingStoreRawOutputChange(previous, campaignId, value))
      }
      onFieldEditsSaved={(patch) =>
        setPendingSettings((previous) => clearSavedFieldEdits(previous, campaignId, patch))
      }
      onConnectionSaved={(connectionId) =>
        setPendingSettings((previous) => clearSavedConnectionEdit(previous, campaignId, connectionId))
      }
      onPlanConnectionSaved={(connectionId) =>
        setPendingSettings((previous) => clearSavedPlanConnectionEdit(previous, campaignId, connectionId))
      }
      onRecordsConnectionSaved={(connectionId) =>
        setPendingSettings((previous) => clearSavedRecordsConnectionEdit(previous, campaignId, connectionId))
      }
      onSpeakerConnectionSaved={(connectionId) =>
        setPendingSettings((previous) => clearSavedSpeakerConnectionEdit(previous, campaignId, connectionId))
      }
      onStoreRawOutputSaved={(value) =>
        setPendingSettings((previous) => clearSavedStoreRawOutputEdit(previous, campaignId, value))
      }
      onDiscardFieldEdits={() =>
        setPendingSettings((previous) => clearPendingFieldEdits(previous, campaignId))
      }
      onDiscardConnection={() =>
        setPendingSettings((previous) => clearPendingConnectionEdits(previous, campaignId))
      }
      onDiscardPlanConnection={() =>
        setPendingSettings((previous) => clearPendingPlanConnectionEdits(previous, campaignId))
      }
      onDiscardRecordsConnection={() =>
        setPendingSettings((previous) => clearPendingRecordsConnectionEdits(previous, campaignId))
      }
      onDiscardSpeakerConnection={() =>
        setPendingSettings((previous) => clearPendingSpeakerConnectionEdits(previous, campaignId))
      }
      onDiscardStoreRawOutput={() =>
        setPendingSettings((previous) => clearPendingStoreRawOutputEdit(previous, campaignId))
      }
      capabilityProps={capabilityProps}
      onCampaignUpdated={applyCampaignWrite}
      onRefreshCampaign={refreshDetail}
      onAnnounce={onAnnounce}
    />
  ) : null;

  return (
    <section className="tavola-section" aria-labelledby="tavola-play-heading" data-testid="play-screen">
      <div className="tavola-actions">
        <button type="button" data-testid="play-back" onClick={onBack}>
          Back to Campaigns
        </button>
      </div>
      <h2 id="tavola-play-heading" data-testid="play-heading">
        Play
      </h2>
      {detail?.campaign ? <p className="tavola-muted">{detail.campaign.title}</p> : null}

      {detailStatus === "loading" ? <p>Loading campaign.</p> : null}
      {checking ? <p data-testid="play-checking">Checking the campaign.</p> : null}

      {detailStatus === "error" && loadError ? (
        <ErrorBox title="Could not load the campaign" error={loadError} testId="play-load-error">
          <div className="tavola-actions">
            <button
              type="button"
              data-testid="play-load-retry"
              onClick={() => setReloadKey((value) => value + 1)}
            >
              Retry
            </button>
          </div>
        </ErrorBox>
      ) : null}

      {detailStatus === "ready" && detail && !checking ? (
        <>
          {turnLost ? (
            <div className="tavola-notice" data-testid="turn-lost-notice">
              <p className="tavola-label">Turn lost</p>
              <p>The stored head turn could not be loaded. It is marked as lost.</p>
            </div>
          ) : null}

          {outcome ? (
            <ErrorBox
              title={outcome.title}
              error={clientError(outcome.message)}
              testId="play-error"
              reason={outcome.reason}
            >
              <div className="tavola-actions">
                {outcome.reason === "unverified" ? (
                  <button
                    type="button"
                    className="tavola-primary"
                    data-testid="play-check-again"
                    onClick={() => {
                      const stored = readOpening(campaignId);
                      if (stored.requestId) void replayStoredOpening(stored.requestId);
                    }}
                    disabled={retrying || checking}
                  >
                    Check again
                  </button>
                ) : (
                  <button
                    type="button"
                    className="tavola-primary"
                    data-testid="play-retry"
                    onClick={() => void retryOpening()}
                    disabled={retrying}
                  >
                    {retrying ? "Retrying..." : "Retry"}
                  </button>
                )}
                <button
                  type="button"
                  data-testid="play-change-connection"
                  onClick={() => onOpenSetup(campaignId)}
                  disabled={retrying}
                >
                  Change connection
                </button>
              </div>
            </ErrorBox>
          ) : openingActive ? (
            <div className="tavola-notice" data-testid="play-running">
              {job ? (
                <WaitingDetails
                  elapsedMs={elapsedMs}
                  narratorLabel={narratorLabel}
                  testIdPrefix="play"
                  canCancel={jobCancelAvailable(job)}
                  phase={job.phase}
                  status={job.status}
                  cancelBlocked={cancelBlocked}
                />
              ) : (
                <p data-testid="play-starting">Starting the opening.</p>
              )}
              {jobCancelAvailable(job) ? (
                <div className="tavola-actions">
                  <button
                    type="button"
                    data-testid="play-cancel"
                    onClick={() => void cancelRunning()}
                    disabled={cancelling}
                  >
                    {cancelling ? "Cancelling..." : "Cancel"}
                  </button>
                </div>
              ) : null}
              {pollError ? (
                <ErrorBox title="Could not get the opening status" error={pollError} testId="play-poll-error">
                  <div className="tavola-actions">
                    <button
                      type="button"
                      data-testid="play-poll-retry"
                      onClick={() => {
                        setPollError(null);
                        setPollAttempt((value) => value + 1);
                      }}
                    >
                      Retry
                    </button>
                  </div>
                </ErrorBox>
              ) : null}
            </div>
          ) : isUnsupportedCampaignState(detail.state) ? (
            <div className="tavola-notice" data-testid="play-read-only">
              <p className="tavola-label">{campaignStateLabel(detail.state)}</p>
              <p>Tavola cannot play this campaign.</p>
            </div>
          ) : turn ? (
            <div className="tavola-stack" data-testid="play-turn">
              <div
                className="tavola-tabs"
                role="group"
                aria-label="Campaign sections"
                data-testid="campaign-tabs"
              >
                {TABS.map((entry) => (
                  <button
                    key={entry.id}
                    type="button"
                    data-testid={`tab-${entry.id}`}
                    aria-pressed={campaignTab === entry.id}
                    onClick={() => setCampaignTab(entry.id)}
                  >
                    {entry.label}
                  </button>
                ))}
              </div>
              {campaignTab === "play" ? (
                <>
                  {connectionMissing ? (
                    <div className="tavola-notice" data-testid="play-no-connection">
                      <p className="tavola-label">No Narrator connection</p>
                      <p>
                        Choose a Narrator connection in Settings before you play turns, Roll, or Regenerate.
                      </p>
                      <div className="tavola-actions">
                        <button
                          type="button"
                          data-testid="play-open-settings"
                          onClick={() => setCampaignTab("settings")}
                        >
                          Open Settings
                        </button>
                      </div>
                    </div>
                  ) : null}
                  {turn.action && turn.action.kind !== "say" ? (
                    <p className="tavola-label" data-testid="turn-action">
                      You {actActionVerb(turn.action.kind)}: {turn.action.text}
                    </p>
                  ) : null}
                  {resolutionDisplay?.kind === "roll" ? (
                    <section aria-labelledby="tavola-roll-heading" data-testid="roll-result">
                      <h3 id="tavola-roll-heading">Roll</h3>
                      <p data-testid="roll-line">
                        {rollLineText({
                          tier: turn.check?.tier ?? null,
                          baseTier: turn.check?.baseTier ?? null,
                          edge: turn.check?.edge ?? null,
                          dice: resolutionDisplay.roll.dice,
                          total: resolutionDisplay.roll.total,
                          band: resolutionDisplay.roll.band,
                        })}
                      </p>
                      <dl className="tavola-dl">
                        <div>
                          <dt>Dice</dt>
                          <dd data-testid="roll-dice">{resolutionDisplay.roll.diceText}</dd>
                        </div>
                        {resolutionDisplay.roll.bonusText ? (
                          <div>
                            <dt>Bonus</dt>
                            <dd data-testid="roll-bonus">{resolutionDisplay.roll.bonusText}</dd>
                          </div>
                        ) : null}
                        <div>
                          <dt>{resolutionDisplay.roll.totalLabel}</dt>
                          <dd data-testid="roll-total">{resolutionDisplay.roll.displayTotalText}</dd>
                        </div>
                        <div>
                          <dt>Result</dt>
                          <dd data-testid="roll-band">{resolutionDisplay.roll.bandLabel}</dd>
                        </div>
                      </dl>
                    </section>
                  ) : resolutionDisplay?.kind === "back_off" ? (
                    <section aria-labelledby="tavola-back-off-heading" data-testid="back-off-result">
                      <h3 id="tavola-back-off-heading">Backed off</h3>
                      <p>You withdrew from the check. No dice were revealed.</p>
                    </section>
                  ) : null}
                  {turn.kind === "correction" ? (
                    <section aria-labelledby="tavola-correction-heading" data-testid="correction-turn">
                      <h3 id="tavola-correction-heading">Records corrected</h3>
                      <p>This turn corrects stored records. It adds no story text.</p>
                      {turn.correction && turn.correction.edits.length > 0 ? (
                        <ul className="tavola-notice-list" data-testid="correction-edits">
                          {turn.correction.edits.map((edit, index) => (
                            <li key={`${edit.kind}:${edit.id ?? ""}:${index}`}>
                              {edit.recordLabel}:{" "}
                              {edit.values.map((value) => `${value.label}: ${value.text}`).join("; ")}
                            </li>
                          ))}
                        </ul>
                      ) : turn.correction?.summary ? (
                        <p data-testid="correction-summary">{turn.correction.summary}</p>
                      ) : null}
                    </section>
                  ) : (
                    <section aria-labelledby="tavola-story-heading">
                      <h3 id="tavola-story-heading">Story</h3>
                      {playerSayLine(turn) ? (
                        <p className="tavola-say" data-testid="turn-say">
                          {playerSayLine(turn)}
                        </p>
                      ) : null}
                      <StoryProse prose={turn.prose} testId="story" speakerLabels={speakerProseLabels} />
                      <SpeakerLabelStatus
                        note={speakerLabels.note}
                        offersRetry={speakerLabels.offersRetry}
                        offersCheckAgain={speakerLabels.offersCheckAgain}
                        onRetry={speakerLabels.retry}
                        onCheckAgain={speakerLabels.checkAgain}
                        testIdPrefix="play"
                      />
                    </section>
                  )}
                  <section aria-labelledby="tavola-recap-heading">
                    <h3 id="tavola-recap-heading">Recap</h3>
                    <p data-testid="play-recap">{turn.recap}</p>
                  </section>
                  {planOutputExhausted ? (
                    <p className="tavola-muted" data-testid="plan-output-exhausted-notice">
                      {planOutputExhausted.message}
                    </p>
                  ) : null}
                  {turn.chapterCard ? (
                    <section
                      className="tavola-notice"
                      aria-labelledby="tavola-chapter-card-heading"
                      data-testid="chapter-card"
                    >
                      <h3 id="tavola-chapter-card-heading" data-testid="chapter-card-title">
                        {turn.chapterCard.title}
                      </h3>
                      {turn.chapterCard.storyEnd ? (
                        <>
                          <p data-testid="chapter-card-story-end">{CHAPTER_CARD_STORY_END_LABEL}</p>
                          <p data-testid="chapter-card-story-continue">{CHAPTER_CARD_STORY_CONTINUE_TEXT}</p>
                        </>
                      ) : null}
                      {turn.chapterCard.choice ? (
                        <p data-testid="chapter-card-choice">You chose: {turn.chapterCard.choice}</p>
                      ) : null}
                      {turn.chapterCard.recaps.length > 0 ? (
                        <ul className="tavola-notice-list" data-testid="chapter-card-recap">
                          {turn.chapterCard.recaps.map((recap, index) => (
                            <li key={index}>{recap}</li>
                          ))}
                        </ul>
                      ) : null}
                    </section>
                  ) : null}
                  {showIdeas ? (
                    <details className="tavola-details" data-testid="ideas">
                      <summary data-testid="ideas-toggle">Ideas</summary>
                      {turnIdeas.length > 0 ? (
                        <ul className="tavola-choice-list" data-testid="ideas-list">
                          {turnIdeas.map((suggestion, index) => (
                            <li key={index}>
                              <button
                                type="button"
                                data-testid={`idea-${index}`}
                                data-choice-kind={suggestion.kind}
                                onClick={() => fillChoice(suggestion)}
                                disabled={composerLocked}
                              >
                                <span className="tavola-label">{choiceKindLabel(suggestion.kind)}</span>{" "}
                                {suggestion.text}
                              </button>
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <p className="tavola-muted" data-testid="ideas-empty">
                          No ideas were offered.
                        </p>
                      )}
                    </details>
                  ) : null}
                  {turn.notices.length > 0 ? (
                    <section aria-labelledby="tavola-turn-notices-heading">
                      <h3 id="tavola-turn-notices-heading">Notices</h3>
                      <ul className="tavola-notice-list" data-testid="notices">
                        {turn.notices.map((notice, index) => (
                          <li key={`${notice.code}:${index}`} data-testid="notice">
                            {notice.message}
                            {recordsFailure && notice.code === RECORDS_FAILURE_NOTICE_CODE ? (
                              <div className="tavola-actions" data-testid="records-failed-actions">
                                <button
                                  type="button"
                                  data-testid="records-failed-history"
                                  onClick={() => setCampaignTab("history")}
                                >
                                  History
                                </button>
                                <button
                                  type="button"
                                  data-testid="records-failed-correct"
                                  onClick={() => setCampaignTab(recordsCorrectionTab)}
                                >
                                  Correct
                                </button>
                              </div>
                            ) : null}
                          </li>
                        ))}
                      </ul>
                    </section>
                  ) : null}
                  {renderPendingCheck()}
                  {regenerateProgressElement}
                  {renderComposer()}
                  <TurnNotesControl
                    key={turn.id}
                    campaignId={campaignId}
                    turnId={turn.id}
                    onAnnounce={onAnnounce}
                  />
                </>
              ) : campaignTab === "history" ? (
                historyView
              ) : campaignTab === "settings" ? (
                settingsView
              ) : (
                <CampaignView
                  campaignId={campaignId}
                  tab={campaignTab}
                  headTurn={turn}
                  headRequestId={headRequestId}
                  gmNotesOn={gmNotesOn}
                  onGmNotesChange={setGmNotesOn}
                  openingPlan={detail.campaign?.openingPlan ?? null}
                  playerName={detail.campaign?.playerName ?? null}
                  traits={detail.campaign?.traits ?? null}
                  locked={correctionFormsLocked({ turnJobActive, regeneratePending: regenerateWaiting })}
                  onRefreshHead={refreshDetail}
                  onAnnounce={onAnnounce}
                />
              )}
            </div>
          ) : (turnLost || headMissingActive) && (detail.progress?.nodeCount ?? 0) > 0 ? (
            <div className="tavola-stack" data-testid="play-turn">
              <div
                className="tavola-tabs"
                role="group"
                aria-label="Campaign sections"
                data-testid="campaign-tabs"
              >
                {TABS.map((entry) => (
                  <button
                    key={entry.id}
                    type="button"
                    data-testid={`tab-${entry.id}`}
                    aria-pressed={campaignTab === entry.id}
                    onClick={() => setCampaignTab(entry.id)}
                  >
                    {entry.label}
                  </button>
                ))}
              </div>
              {campaignTab === "settings" ? (
                settingsView
              ) : campaignTab === "history" ? (
                historyView
              ) : (
                <>
                  {!turnLost ? (
                    <div className="tavola-notice" data-testid="turn-lost-notice">
                      <p className="tavola-label">Turn lost</p>
                      <p>The stored opening turn could not be loaded. It is marked as lost.</p>
                    </div>
                  ) : null}
                  <div className="tavola-actions">
                    <button
                      type="button"
                      data-testid="play-open-setup"
                      onClick={() => onOpenSetup(campaignId)}
                    >
                      Open setup
                    </button>
                  </div>
                  <p className="tavola-muted" data-testid="play-head-unavailable">
                    Play and record tabs need a loaded head turn. Open History to branch or load a save point.
                  </p>
                </>
              )}
            </div>
          ) : turnLost || headMissingActive ? (
            <>
              {!turnLost ? (
                <div className="tavola-notice" data-testid="turn-lost-notice">
                  <p className="tavola-label">Turn lost</p>
                  <p>The stored opening turn could not be loaded. It is marked as lost.</p>
                </div>
              ) : null}
              <div className="tavola-actions">
                <button type="button" data-testid="play-open-setup" onClick={() => onOpenSetup(campaignId)}>
                  Open setup
                </button>
              </div>
            </>
          ) : detail.state === "draft" ? (
            <div className="tavola-notice" data-testid="play-draft">
              <p>This campaign is still a draft. Open setup to start the opening.</p>
              <div className="tavola-actions">
                <button type="button" data-testid="play-open-setup" onClick={() => onOpenSetup(campaignId)}>
                  Open setup
                </button>
              </div>
            </div>
          ) : (
            <div className="tavola-notice" data-testid="play-idle">
              <p>An opening is in progress. Refresh to check again.</p>
              <div className="tavola-actions">
                <button
                  type="button"
                  data-testid="play-refresh"
                  onClick={() => setReloadKey((value) => value + 1)}
                >
                  Refresh
                </button>
              </div>
            </div>
          )}
        </>
      ) : null}
    </section>
  );
}
