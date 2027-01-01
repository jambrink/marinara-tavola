import type { FormEvent } from "react";
import { useEffect, useRef, useState } from "react";
import {
  cancelSetupJob,
  createCampaign,
  getCampaign,
  getPlans,
  getSetupJob,
  getTavolaSettings,
  patchCampaign,
  putTavolaSettings,
  startGuidedSetup,
  startOpening,
  startPitchSetup,
  toMappedError,
  type Campaign,
  type ProgressSummary,
  type SetupJobView,
} from "../api.ts";
import { codePointLength } from "../../core/canonical.ts";
import { FAILURE_CODES } from "../../core/codes.ts";
import { CAMPAIGN_LIMITS } from "../../core/campaign.ts";
import type { TavolaSettings } from "../../core/settings.ts";
import { GUIDED_LIMITS, PITCH_LIMITS, confirmGuidedSetup } from "../../core/setup.ts";
import type { TavolaCapabilityProps } from "../props.ts";
import { readSessionValue, writeSessionValue } from "../storage.ts";
import {
  buildGuidedSetupInput,
  buildPitchSetupInput,
  buildSaveAsDefaultSettingsBody,
  buildSetupCreateInput,
  buildSetupPatchInput,
  CAMPAIGN_FIELD_LAYOUT,
  campaignDraftFillUntouchedFromDefaults,
  campaignDraftStorageKey,
  campaignFieldsOverLimit,
  campaignStateLabel,
  campaignToDraft,
  clipText,
  clientError,
  connectionConfirmedUnavailable,
  decideOpeningStartError,
  decideOpeningStartPayload,
  decideSetupJobResume,
  decideTerminalFailure,
  emptyCampaignDraft,
  formatElapsedTime,
  generateRequestId,
  isUnsupportedCampaignState,
  jobFailureTitle,
  markPitchStaleOnFieldEdit,
  newCampaignDraftStorageKey,
  openingFailureNotice,
  openingStorageKey,
  parseGuidedJobProposal,
  parsePitchJobResult,
  parseStoredCampaignDraft,
  parseStoredOpeningState,
  parseStoredSetupScratch,
  pitchCompletionRevision,
  pitchDraftLabel,
  pitchErrorPlacement,
  pitchHistoryNotice,
  pollDelayMs,
  PLANNING_MODEL_HELP,
  PLANNING_MODEL_LABEL,
  RECORDS_MODEL_HELP,
  RECORDS_MODEL_LABEL,
  SPEAKER_MODEL_HELP,
  SPEAKER_MODEL_LABEL,
  connectionValueLabel,
  recordsModelDisplayLabel,
  saveAsDefaultChoices,
  saveAsDefaultVisible,
  saveAsDefaultWriteNeeded,
  serializeCampaignDraft,
  serializeOpeningState,
  serializeSetupScratch,
  setDraftDebugValue,
  setDraftRoleValue,
  setDraftSaveAsDefault,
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
  speakerConnectionDisplayLabel,
  storyPitchOverLimitMessage,
  STORE_RAW_MODEL_OUTPUT_HELP,
  STORE_RAW_MODEL_OUTPUT_LABEL,
  type CampaignDraftState,
  type CampaignState,
  type CampaignTextField,
  type ConnectionLookup,
  type MappedError,
  type OpeningStartDecision,
  type SetupScratch,
  type StoredRoute,
} from "../pure.ts";
import {
  CampaignFieldInput,
  ErrorBox,
  ExportBackupSection,
  PitchHistorySection,
  useConnectionModel,
} from "./shared.tsx";
import { ArtFoundationFields } from "../art/art-foundation.tsx";
import {
  artFoundationFromCampaign,
  artFoundationOverLimit,
  buildArtCreateFields,
  buildArtSetupPatch,
  type ArtFoundationDraft,
} from "../art/owner-draft.ts";

const SETUP_FIELD_TEST_IDS: Readonly<Record<CampaignTextField, string>> = Object.freeze({
  title: "setup-title",
  premise: "setup-premise",
  tone: "setup-tone",
  writingDirections: "setup-writing-directions",
  playerName: "setup-player-name",
  playerDescription: "setup-player-description",
  contentBoundaries: "setup-content-boundaries",
});

const SETUP_JOB_POLL_MS = 800;

function readStoredDraft(campaignId: string | null): CampaignDraftState | null {
  const key = campaignId ? campaignDraftStorageKey(campaignId) : newCampaignDraftStorageKey();
  return parseStoredCampaignDraft(readSessionValue(key));
}

function readStoredSetupScratch(campaignId: string | null): SetupScratch {
  return parseStoredSetupScratch(readSessionValue(setupScratchStorageKey(campaignId)));
}

function clearOpening(campaignId: string): void {
  writeSessionValue(openingStorageKey(campaignId), null);
}

// Untouched rows that still hold a value copied from the Tavola settings
// defaults at draft creation say so; any manual pick clears the flag.
function FromTavolaSettingsNote({ testId }: { testId: string }) {
  return (
    <p className="tavola-muted" data-testid={testId}>
      From Tavola settings
    </p>
  );
}

// Offered on a Setup role row while that role has no Tavola default yet and
// the row holds a concrete connection. Checked by default; unchecked, the
// choice affects only this campaign.
function SaveAsDefaultCheckbox({
  testId,
  checked,
  disabled,
  onChange,
}: {
  testId: string;
  checked: boolean;
  disabled: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label className="tavola-muted" data-testid={`${testId}-label`}>
      <input
        type="checkbox"
        data-testid={testId}
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
      />{" "}
      Save as Tavola default
    </label>
  );
}

export function SetupView({
  initialCampaignId,
  capabilityProps,
  onBack,
  onRouteChange,
  onEnterPlay,
  onAnnounce,
}: {
  initialCampaignId: string | null;
  capabilityProps: TavolaCapabilityProps;
  onBack: () => void;
  onRouteChange: (route: StoredRoute) => void;
  onEnterPlay: (campaignId: string) => void;
  onAnnounce: (message: string) => void;
}) {
  const [loadedCampaignId] = useState<string | null>(initialCampaignId);
  const [activeCampaignId, setActiveCampaignId] = useState<string | null>(initialCampaignId);
  // A genuinely new draft (no campaign and no stored draft) waits for the
  // Tavola settings read and copies the defaults exactly once, at creation.
  const [initialAwaitingDefaults] = useState(
    () => initialCampaignId === null && readStoredDraft(null) === null,
  );
  const awaitingDefaultsRef = useRef(initialAwaitingDefaults);
  const [status, setStatus] = useState<"loading" | "ready" | "error">(
    initialCampaignId !== null || initialAwaitingDefaults ? "loading" : "ready",
  );
  const [settingsStatus, setSettingsStatus] = useState<"loading" | "ready" | "error">("loading");
  const [tavolaSettings, setTavolaSettings] = useState<TavolaSettings | null>(null);
  const [tavolaSettingsRevision, setTavolaSettingsRevision] = useState<number | null>(null);
  const [settingsError, setSettingsError] = useState<MappedError | null>(null);
  const [settingsReloadKey, setSettingsReloadKey] = useState(0);
  // Save as Tavola default checkbox states live in the campaign draft
  // (draft.saveAsDefault), so draft writes and failed saves keep the player's
  // checked/unchecked choice for every role.
  const [imageFromDefaults, setImageFromDefaults] = useState(false);
  const [defaultsNotice, setDefaultsNotice] = useState<string | null>(null);
  const [blockedState, setBlockedState] = useState<CampaignState | null>(null);
  const [loadError, setLoadError] = useState<MappedError | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [campaign, setCampaign] = useState<Campaign | null>(null);
  const [revision, setRevision] = useState<number | null>(null);
  const [campaignState, setCampaignState] = useState<CampaignState>("draft");
  const [progress, setProgress] = useState<ProgressSummary | null>(null);
  const [draft, setDraft] = useState<CampaignDraftState>(
    () => readStoredDraft(initialCampaignId) ?? emptyCampaignDraft(),
  );
  const [artDraft, setArtDraft] = useState<ArtFoundationDraft>(() => artFoundationFromCampaign({}));
  const [scratch, setScratch] = useState<SetupScratch>(() => readStoredSetupScratch(initialCampaignId));
  const [guidedJob, setGuidedJob] = useState<SetupJobView | null>(null);
  const [pitchJob, setPitchJob] = useState<SetupJobView | null>(null);
  const [pitchHistory, setPitchHistory] = useState<unknown[]>([]);
  const [pitchHistoryNoticeLine, setPitchHistoryNoticeLine] = useState<string | null>(null);
  const [guidedError, setGuidedError] = useState<{ title: string; message: string } | null>(null);
  const [pitchError, setPitchError] = useState<{ title: string; message: string } | null>(null);
  const [guidedStarting, setGuidedStarting] = useState(false);
  const [pitchStarting, setPitchStarting] = useState(false);
  const [cancellingSetup, setCancellingSetup] = useState(false);
  const [saving, setSaving] = useState(false);
  const [starting, setStarting] = useState(false);
  const [errorBox, setErrorBox] = useState<{ title: string; error: MappedError } | null>(null);
  const [saveNotice, setSaveNotice] = useState<string | null>(null);
  const [conflict, setConflict] = useState<{ currentRevision: number | null } | null>(null);
  const [connectionBusy, setConnectionBusy] = useState(false);
  const [connectionError, setConnectionError] = useState<MappedError | null>(null);
  const [connectionNotice, setConnectionNotice] = useState<string | null>(null);
  const [planningBusy, setPlanningBusy] = useState(false);
  const [planningError, setPlanningError] = useState<MappedError | null>(null);
  const [planningNotice, setPlanningNotice] = useState<string | null>(null);
  const [recordsBusy, setRecordsBusy] = useState(false);
  const [recordsError, setRecordsError] = useState<MappedError | null>(null);
  const [recordsNotice, setRecordsNotice] = useState<string | null>(null);
  const [speakerBusy, setSpeakerBusy] = useState(false);
  const [speakerError, setSpeakerError] = useState<MappedError | null>(null);
  const [speakerNotice, setSpeakerNotice] = useState<string | null>(null);
  const { lookup: connectionLookup, revalidate: revalidateConnection } = useConnectionModel(
    draft.narratorConnectionId,
  );
  const { lookup: planningConnectionLookup, revalidate: revalidatePlanningConnection } = useConnectionModel(
    draft.planConnectionId,
  );
  const { lookup: recordsConnectionLookup, revalidate: revalidateRecordsConnection } = useConnectionModel(
    draft.recordsConnectionId,
  );
  const { lookup: speakerConnectionLookup, revalidate: revalidateSpeakerConnection } = useConnectionModel(
    draft.speakerConnectionId,
  );
  const scratchRef = useRef(scratch);
  scratchRef.current = scratch;
  const revisionRef = useRef<number | null>(revision);
  revisionRef.current = revision;
  const activeCampaignIdRef = useRef<string | null>(activeCampaignId);
  activeCampaignIdRef.current = activeCampaignId;
  const pitchHistoryRequestRef = useRef(0);
  // Set when the player manually changes the Image connection while a
  // genuinely new draft awaits its first successful Tavola settings read.
  // The defaults Retry then preserves the manual choice (including an
  // explicit clear) instead of overwriting it with the default.
  const imageManuallyTouchedRef = useRef(false);

  const loadPitchHistory = async (campaignId: string) => {
    const token = pitchHistoryRequestRef.current + 1;
    pitchHistoryRequestRef.current = token;
    try {
      const plans = await getPlans(campaignId);
      if (pitchHistoryRequestRef.current !== token) return;
      setPitchHistory(Array.isArray(plans.pitchHistory) ? plans.pitchHistory : []);
    } catch {
      // A failed history read keeps the rows already shown.
    }
  };

  useEffect(() => {
    if (!loadedCampaignId) return;
    let cancelled = false;
    const controller = new AbortController();
    setStatus("loading");
    setLoadError(null);
    setBlockedState(null);
    getCampaign(loadedCampaignId, controller.signal)
      .then((response) => {
        if (cancelled) return;
        if (isUnsupportedCampaignState(response.state) || !response.campaign) {
          setCampaign(null);
          setRevision(response.revision);
          setCampaignState(response.state);
          setBlockedState(isUnsupportedCampaignState(response.state) ? response.state : "invalid");
          setStatus("ready");
          return;
        }
        const current = response.campaign;
        setCampaign(current);
        setArtDraft(artFoundationFromCampaign(current));
        setRevision(response.revision);
        revisionRef.current = response.revision;
        setCampaignState(response.state);
        setProgress(response.progress);
        if (response.progress?.openingFailure && !response.progress.inflightJobId) {
          // Forget the failed attempt so the next start uses a fresh request id.
          clearOpening(loadedCampaignId);
        }
        const stored = readStoredDraft(loadedCampaignId);
        const base = campaignToDraft(current);
        setDraft(
          stored
            ? {
                fields: stored.fields,
                narratorConnectionId: stored.narratorConnectionId ?? base.narratorConnectionId,
                recordsConnectionId: stored.recordsConnectionId,
                planConnectionId: stored.planConnectionId,
                // Only a legacy stored draft with no speaker key inherits the
                // campaign's Speaker value. A current draft that stores an
                // explicit null (Speaker Off) keeps it through reload and a
                // failed save.
                speakerConnectionId: stored.legacySpeakerKeyAbsent
                  ? (stored.speakerConnectionId ?? base.speakerConnectionId)
                  : stored.speakerConnectionId,
                storeRawModelOutput: stored.storeRawModelOutput,
                defaultSources: stored.defaultSources,
                saveAsDefault: stored.saveAsDefault,
              }
            : base,
        );
        const storedScratchRaw = readSessionValue(setupScratchStorageKey(loadedCampaignId));
        if (storedScratchRaw === null) {
          setScratch((previous) => ({
            ...previous,
            pitchDraft: current.openingPlan ?? "",
            pitchOrigin: "unknown",
          }));
        } else {
          setScratch(parseStoredSetupScratch(storedScratchRaw));
        }
        setGuidedJob(null);
        setPitchJob(null);
        setGuidedError(null);
        setPitchError(null);
        setPitchHistoryNoticeLine(null);
        setErrorBox(null);
        setSaveNotice(null);
        setConflict(null);
        setConnectionError(null);
        setConnectionNotice(null);
        setPlanningError(null);
        setPlanningNotice(null);
        setRecordsError(null);
        setRecordsNotice(null);
        setSpeakerError(null);
        setSpeakerNotice(null);
        setDefaultsNotice(null);
        setStatus("ready");
      })
      .catch((error: unknown) => {
        if (cancelled || controller.signal.aborted) return;
        setLoadError(toMappedError(error));
        setStatus("error");
      });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [loadedCampaignId, reloadKey]);

  // Tavola settings defaults. A genuinely new draft copies them exactly once
  // when this read settles; existing stored drafts and saved campaigns never
  // re-derive from later default changes. A failed read leaves Setup usable
  // with manual choices and keeps the defaults copy pending: on Retry every
  // still-untouched row (including Image and Debug) receives the default
  // while manual choices made during the outage are preserved.
  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    setSettingsStatus("loading");
    setSettingsError(null);
    getTavolaSettings(controller.signal)
      .then((response) => {
        if (cancelled) return;
        setTavolaSettings(response.settings);
        setTavolaSettingsRevision(response.revision);
        setSettingsStatus("ready");
        if (awaitingDefaultsRef.current) {
          awaitingDefaultsRef.current = false;
          setDraft((previous) => campaignDraftFillUntouchedFromDefaults(previous, response.settings));
          setArtDraft((previous) =>
            !imageManuallyTouchedRef.current
              ? { ...previous, imageConnectionId: response.settings.imageConnectionId }
              : previous,
          );
          setImageFromDefaults(true);
          setStatus("ready");
        }
      })
      .catch((error: unknown) => {
        if (cancelled || controller.signal.aborted) return;
        setSettingsError(toMappedError(error));
        setSettingsStatus("error");
        // Keep awaitingDefaultsRef set: a later Retry that succeeds still
        // fills the untouched rows. The draft stays usable with manual
        // choices in the meantime.
        if (awaitingDefaultsRef.current) {
          setStatus("ready");
        }
      });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [settingsReloadKey]);

  useEffect(() => {
    if (status !== "ready" || blockedState !== null) return;
    const key = activeCampaignId ? campaignDraftStorageKey(activeCampaignId) : newCampaignDraftStorageKey();
    writeSessionValue(key, serializeCampaignDraft(draft));
  }, [activeCampaignId, blockedState, draft, status]);

  useEffect(() => {
    if (status !== "ready" || blockedState !== null) return;
    writeSessionValue(setupScratchStorageKey(activeCampaignId), serializeSetupScratch(scratch));
  }, [activeCampaignId, blockedState, scratch, status]);

  useEffect(() => {
    if (!activeCampaignId || status !== "ready" || blockedState !== null) return;
    void loadPitchHistory(activeCampaignId);
    return () => {
      pitchHistoryRequestRef.current += 1;
    };
  }, [activeCampaignId, status, blockedState, reloadKey]);

  // Rejoin a live Guided job by its stored job id after reload.
  useEffect(() => {
    const jobId = scratch.guidedJobId;
    if (!jobId) {
      setGuidedJob(null);
      return;
    }
    if (status !== "ready" || blockedState !== null) return;
    let cancelled = false;
    let timer: number | null = null;
    let consecutiveErrors = 0;
    const poll = async () => {
      try {
        const view = await getSetupJob(jobId);
        if (cancelled) return;
        consecutiveErrors = 0;
        setGuidedJob(view);
        if (view.status === "running") {
          timer = window.setTimeout(() => void poll(), SETUP_JOB_POLL_MS);
          return;
        }
        if (view.status === "completed") {
          const result = view.result;
          const data =
            result && result.kind === "guided"
              ? parseGuidedJobProposal(result.proposal, result.warnings)
              : null;
          if (!data) {
            setScratch((previous) => setupScratchGuidedFailure(previous));
            setGuidedError({
              title: "The setup suggestion was not valid",
              message:
                "The setup suggestion did not match the required shape. Your form and previous proposal are kept.",
            });
            setGuidedJob(null);
            onAnnounce("The setup suggestion was not valid. Your form is kept.");
            return;
          }
          setScratch((previous) => setupScratchGuidedResult(previous, data));
          setGuidedJob(null);
          setGuidedError(null);
          onAnnounce("Setup suggestion ready. Choose a character and answer the questions.");
          return;
        }
        setScratch((previous) => setupScratchGuidedFailure(previous));
        setGuidedError({
          title: setupJobErrorTitle(view.error?.code),
          message: view.error?.message ?? "The setup job did not finish. Your form is kept.",
        });
        setGuidedJob(null);
        onAnnounce("The setup suggestion did not finish. Your form is kept.");
      } catch (error: unknown) {
        if (cancelled) return;
        const mapped = toMappedError(error);
        if (mapped.kind === "not_found") {
          setScratch((previous) => setupScratchGuidedFailure(previous));
          setGuidedError({
            title: "The setup job expired",
            message: "Start the guided setup again. Your form text is kept.",
          });
          setGuidedJob(null);
          return;
        }
        if (mapped.kind === "network") {
          consecutiveErrors += 1;
          timer = window.setTimeout(() => void poll(), pollDelayMs(consecutiveErrors));
          return;
        }
        setScratch((previous) => setupScratchGuidedFailure(previous));
        setGuidedError({ title: "Could not get the setup job", message: mapped.message });
        setGuidedJob(null);
      }
    };
    void poll();
    return () => {
      cancelled = true;
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [scratch.guidedJobId, status, blockedState, onAnnounce]);

  const applyPitchCompletionHistory = (view: SetupJobView) => {
    setPitchHistoryNoticeLine(pitchHistoryNotice(view.history));
    const outcome = pitchCompletionRevision(revisionRef.current, view);
    if (outcome.action === "adopt") {
      revisionRef.current = outcome.revision;
      setRevision(outcome.revision);
    } else if (outcome.action === "conflict") {
      setConflict({ currentRevision: outcome.currentRevision });
    }
    if (view.history === "recorded" && activeCampaignIdRef.current) {
      void loadPitchHistory(activeCampaignIdRef.current);
    }
  };

  // Rejoin a live Pitch job by its stored job id after reload. Fresh and
  // rejoined jobs use this same polling path.
  useEffect(() => {
    const jobId = scratch.pitchJobId;
    if (!jobId) {
      setPitchJob(null);
      return;
    }
    if (status !== "ready" || blockedState !== null) return;
    let cancelled = false;
    let timer: number | null = null;
    let consecutiveErrors = 0;
    const poll = async () => {
      try {
        const view = await getSetupJob(jobId);
        if (cancelled) return;
        consecutiveErrors = 0;
        setPitchJob(view);
        if (view.status === "running") {
          timer = window.setTimeout(() => void poll(), SETUP_JOB_POLL_MS);
          return;
        }
        if (view.status === "completed") {
          applyPitchCompletionHistory(view);
          const result = view.result;
          const data =
            result && result.kind === "pitch" ? parsePitchJobResult(result.pitch, result.warnings) : null;
          if (!data) {
            setScratch((previous) => setupScratchPitchFailure(previous));
            setPitchError({
              title: "The Story pitch was not valid",
              message: "The Story pitch did not match the required shape. Your previous pitch is kept.",
            });
            setPitchJob(null);
            onAnnounce("The Story pitch was not valid. Your previous pitch is kept.");
            return;
          }
          setScratch((previous) => setupScratchPitchResult(previous, data));
          setPitchJob(null);
          setPitchError(null);
          onAnnounce("Story pitch ready. Review it before you continue.");
          return;
        }
        setScratch((previous) => setupScratchPitchFailure(previous));
        setPitchError({
          title: setupJobErrorTitle(view.error?.code),
          message: view.error?.message ?? "The Story pitch did not finish. Your previous pitch is kept.",
        });
        setPitchJob(null);
        onAnnounce("The Story pitch did not finish. Your previous pitch is kept.");
      } catch (error: unknown) {
        if (cancelled) return;
        const mapped = toMappedError(error);
        if (mapped.kind === "not_found") {
          setScratch((previous) => setupScratchPitchFailure(previous));
          setPitchError({
            title: "The pitch job expired",
            message: "Start a new pitch or retry. Your form text and previous pitch are kept.",
          });
          setPitchJob(null);
          return;
        }
        if (mapped.kind === "network") {
          consecutiveErrors += 1;
          timer = window.setTimeout(() => void poll(), pollDelayMs(consecutiveErrors));
          return;
        }
        setScratch((previous) => setupScratchPitchFailure(previous));
        setPitchError({ title: "Could not get the pitch status", message: mapped.message });
        setPitchJob(null);
      }
    };
    void poll();
    return () => {
      cancelled = true;
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [scratch.pitchJobId, status, blockedState, onAnnounce]);

  const busy = saving || starting;
  const headTurnId = progress?.headTurnId ?? null;
  const canEdit =
    status === "ready" && blockedState === null && campaignState !== "running" && headTurnId === null;
  const pitchLength = codePointLength(scratch.pitchDraft);
  const pitchOver = pitchLength > CAMPAIGN_LIMITS.openingPlanMax;
  const pitchShowCounter = pitchLength > CAMPAIGN_LIMITS.openingPlanMax * 0.8;
  const overLimit =
    campaignFieldsOverLimit(draft.fields).length > 0 || pitchOver || artFoundationOverLimit(artDraft);
  const guidedRunning = guidedJob?.status === "running" || scratch.guidedJobId !== null;
  const pitchRunning = pitchJob?.status === "running" || scratch.pitchJobId !== null;
  const setupJobBusy = guidedRunning || pitchRunning || guidedStarting || pitchStarting;
  const fieldsOver = campaignFieldsOverLimit(draft.fields).length > 0;
  const requestLength = codePointLength(scratch.request);
  const requestOver = requestLength > GUIDED_LIMITS.requestMax;
  const guidedFeedbackLength = codePointLength(scratch.guidedFeedback);
  const guidedFeedbackOver = guidedFeedbackLength > GUIDED_LIMITS.feedbackMax;
  const pitchFeedbackLength = codePointLength(scratch.pitchFeedback);
  const pitchFeedbackOver = pitchFeedbackLength > PITCH_LIMITS.feedbackMax;
  const resume = decideSetupJobResume(scratch);
  const formValidation = setupFormValidation(draft.fields, scratch.pitchDraft, draft.narratorConnectionId);
  // A confirmed-unavailable connection in a required role blocks starting with
  // a role-specific Choose path; Planning and Records can instead return to
  // Same as Narrator, and Speaker labels may stay Off. A lookup error is not
  // a confirmed unavailability and never blocks a start; the row offers
  // Revalidate instead. There is never a silent substitute model.
  const unavailableRole = (
    role: "Narrator" | "Planning" | "Records",
    value: string | null,
    lookup: ConnectionLookup,
  ): string | null => (value !== null && connectionConfirmedUnavailable(lookup) ? role : null);
  const unavailableStartRoles = [
    unavailableRole("Narrator", draft.narratorConnectionId, connectionLookup),
    unavailableRole("Planning", draft.planConnectionId, planningConnectionLookup),
    unavailableRole("Records", draft.recordsConnectionId, recordsConnectionLookup),
  ].filter((role): role is string => role !== null);
  const startBlockedByUnavailable = unavailableStartRoles.length > 0;
  const unavailableStartMessage =
    unavailableStartRoles.length === 1
      ? `The ${unavailableStartRoles[0]} connection is unavailable. Choose another connection before you start.`
      : `These connections are unavailable: ${unavailableStartRoles.join(", ")}. Choose other connections before you start.`;
  const startLabel = scratch.pitchDraft.trim().length > 0 ? "Start campaign" : "Continue to pitch";
  const openingFailureText = openingFailureNotice(progress?.openingFailure);
  const pitchDraftDisplay =
    scratch.pitchDraft.trim().length > 0 ? pitchDraftLabel(scratch.pitchOrigin) : null;
  const pitchErrorSurface = pitchErrorPlacement(scratch.stage, pitchError !== null);

  const announce = (message: string) => onAnnounce(message);

  const handleSaveFailure = (error: unknown) => {
    const mapped = toMappedError(error);
    if (mapped.kind === "conflict") {
      setConflict({ currentRevision: mapped.currentRevision });
      setErrorBox(null);
      announce("This campaign changed elsewhere. Your edits were not saved.");
      return;
    }
    const title =
      mapped.kind === "pitch_locked" ? "The Story pitch is locked" : "Could not save the campaign";
    setErrorBox({ title, error: mapped });
    announce(
      mapped.kind === "validation"
        ? "Campaign was not saved. Check the form errors."
        : `Campaign was not saved. ${clipText(mapped.message)}`,
    );
  };

  // After a successful campaign write, every checked Save as Tavola default
  // role with a concrete connection and a still-missing default updates the
  // global settings through one CAS write. The campaign save has already
  // succeeded, so a settings conflict or failure never loses campaign edits;
  // it only reports that the defaults were not saved. Returns the outcome so
  // the caller can set status copy that distinguishes the campaign result
  // from the defaults result. A failed write stays retryable: the checkbox
  // remains checked and the default remains missing, so the next Save runs
  // this again even when the campaign patch is empty.
  const applySaveAsDefault = async (
    currentDraft: CampaignDraftState,
    currentArt: ArtFoundationDraft,
  ): Promise<"saved" | "failed" | "skipped"> => {
    if (settingsStatus !== "ready" || !tavolaSettings) return "skipped";
    const choices = saveAsDefaultChoices(currentDraft, currentArt.imageConnectionId, tavolaSettings);
    const body = buildSaveAsDefaultSettingsBody(tavolaSettings, tavolaSettingsRevision, choices);
    if (!body) return "skipped";
    try {
      const response = await putTavolaSettings(body);
      setTavolaSettings(response.settings);
      setTavolaSettingsRevision(response.revision);
      setDefaultsNotice("Saved as Tavola defaults for new campaigns.");
      announce("Saved as Tavola defaults for new campaigns.");
      return "saved";
    } catch (error: unknown) {
      const mapped = toMappedError(error);
      // Re-read so a later save uses the current revision and sees the latest
      // defaults; the campaign edits are already safe either way.
      try {
        const fresh = await getTavolaSettings();
        setTavolaSettings(fresh.settings);
        setTavolaSettingsRevision(fresh.revision);
      } catch {
        // The re-read is best effort; the notice below still names the outcome.
      }
      const message =
        mapped.kind === "conflict"
          ? "The Tavola default was not saved because the settings changed elsewhere. Your campaign was saved. Save again to retry the default."
          : "The Tavola default was not saved. Your campaign was saved. Save again to retry the default.";
      setDefaultsNotice(message);
      announce(message);
      return "failed";
    }
  };

  const persistDraft = async (
    notifySaved: boolean,
    options: { openingPlan?: string } = {},
  ): Promise<{ ok: true; campaignId: string; revision: number } | { ok: false }> => {
    setErrorBox(null);
    setSaveNotice(null);
    const targetPitch =
      options.openingPlan !== undefined ? options.openingPlan : scratchRef.current.pitchDraft;
    try {
      if (!activeCampaignId) {
        const response = await createCampaign({
          ...buildSetupCreateInput(draft, targetPitch),
          ...buildArtCreateFields(artDraft),
        });
        const current = response.campaign;
        const campaignId = current.id;
        // A saved draft now owns its values: the From Tavola settings labels clear
        // because the campaign, not the defaults, carries them from here on.
        const nextDraft = campaignToDraft(current, draft.saveAsDefault);
        const nextArt = artFoundationFromCampaign(current);
        activeCampaignIdRef.current = campaignId;
        setActiveCampaignId(campaignId);
        setCampaign(current);
        setArtDraft(nextArt);
        setImageFromDefaults(false);
        setRevision(response.revision);
        revisionRef.current = response.revision;
        setCampaignState("draft");
        setProgress(null);
        setDraft(nextDraft);
        writeSessionValue(newCampaignDraftStorageKey(), null);
        writeSessionValue(setupScratchStorageKey(null), null);
        writeSessionValue(campaignDraftStorageKey(campaignId), serializeCampaignDraft(nextDraft));
        onRouteChange({ screen: "setup", campaignId });
        await applySaveAsDefault(nextDraft, nextArt);
        if (notifySaved) {
          setSaveNotice("Campaign saved.");
          announce("Campaign saved.");
        }
        return { ok: true, campaignId, revision: response.revision };
      }
      if (!campaign || revision === null) return { ok: false };
      const { patch, changeCount } = buildSetupPatchInput(campaign, draft, revision, targetPitch);
      const artChange = buildArtSetupPatch(campaign, artDraft);
      if (changeCount + artChange.changeCount === 0) {
        // A zero-campaign-change Save still runs a pending Save-as-default
        // write: the player toggled only a checkbox, or a previous defaults
        // write failed and stays retryable. The campaign is untouched; only
        // the global settings write runs.
        if (saveAsDefaultWriteNeeded(draft, artDraft.imageConnectionId, tavolaSettings)) {
          const outcome = await applySaveAsDefault(draft, artDraft);
          if (notifySaved) {
            const notice =
              outcome === "saved"
                ? "No campaign changes. Tavola defaults saved."
                : outcome === "failed"
                  ? "No campaign changes. The Tavola default was not saved; save again to retry."
                  : "No changes to save.";
            setSaveNotice(notice);
            announce(notice);
          }
          return { ok: true, campaignId: campaign.id, revision };
        }
        if (notifySaved) {
          setSaveNotice("No changes to save.");
          announce("No changes to save.");
        }
        return { ok: true, campaignId: campaign.id, revision };
      }
      const response = await patchCampaign(activeCampaignId, { ...patch, ...artChange.fields });
      const current = response.campaign;
      // A saved draft now owns its values: the From Tavola settings labels
      // clear because the campaign, not the defaults, carries them from here on.
      const nextDraft = campaignToDraft(current, draft.saveAsDefault);
      const nextArt = artFoundationFromCampaign(current);
      setCampaign(current);
      setArtDraft(nextArt);
      setImageFromDefaults(false);
      setRevision(response.revision);
      revisionRef.current = response.revision;
      setDraft(nextDraft);
      writeSessionValue(campaignDraftStorageKey(activeCampaignId), serializeCampaignDraft(nextDraft));
      await applySaveAsDefault(nextDraft, nextArt);
      if (notifySaved) {
        setSaveNotice("Campaign saved.");
        announce("Campaign saved.");
      }
      return { ok: true, campaignId: current.id, revision: response.revision };
    } catch (error: unknown) {
      handleSaveFailure(error);
      return { ok: false };
    }
  };

  const applyStartDecision = (decision: OpeningStartDecision, campaignId: string, requestId: string) => {
    if (decision.action === "poll") {
      writeSessionValue(
        openingStorageKey(campaignId),
        serializeOpeningState({ requestId: decision.requestId ?? requestId, jobId: decision.jobId }),
      );
      announce("Opening started.");
      onEnterPlay(campaignId);
      return;
    }
    if (decision.action === "committed") {
      clearOpening(campaignId);
      onEnterPlay(campaignId);
      return;
    }
    if (decision.action === "terminal") {
      if (decideTerminalFailure(decision.code).action === "confirm") {
        announce("The result is not confirmed yet. Check again in Play.");
        onEnterPlay(campaignId);
        return;
      }
      clearOpening(campaignId);
      const title =
        jobFailureTitle(decision.code) ??
        (decision.status === "cancelled" ? "The opening was cancelled" : "The opening failed");
      setErrorBox({ title, error: clientError(decision.message) });
      announce(`The opening did not start. ${clipText(decision.message)}`);
      return;
    }
    if (decision.action === "interrupted") {
      clearOpening(campaignId);
      setErrorBox({ title: "The opening was interrupted", error: clientError(decision.message) });
      announce("The opening was interrupted. Start a new opening.");
      return;
    }
    if (decision.action === "rejoin") {
      writeSessionValue(
        openingStorageKey(campaignId),
        serializeOpeningState({ requestId: null, jobId: decision.jobId }),
      );
      announce("The opening is already in progress.");
      onEnterPlay(campaignId);
      return;
    }
    if (decision.action === "not_draft") {
      clearOpening(campaignId);
      announce("This campaign already has a committed opening.");
      onEnterPlay(campaignId);
      return;
    }
    if (decision.action === "turn_lost") {
      clearOpening(campaignId);
      setErrorBox({ title: "The opening was lost", error: clientError(decision.message) });
      announce("The opening was lost. Its turn could not be loaded.");
      return;
    }
    if (decision.clearRequestId) clearOpening(campaignId);
    if (decision.error.kind === "conflict") {
      setErrorBox(null);
      setConflict({ currentRevision: decision.error.currentRevision });
      announce("This campaign changed elsewhere. Reload the latest version before you start.");
      return;
    }
    setErrorBox({ title: "Could not start the opening", error: decision.error });
    announce(`The opening did not start. ${clipText(decision.error.message)}`);
  };

  const beginOpening = async (campaignId: string) => {
    const stored = parseStoredOpeningState(readSessionValue(openingStorageKey(campaignId)));
    let requestId = stored.requestId;
    if (!requestId) {
      requestId = generateRequestId();
      writeSessionValue(openingStorageKey(campaignId), serializeOpeningState({ requestId, jobId: null }));
    }
    try {
      const payload = await startOpening(campaignId, requestId);
      applyStartDecision(decideOpeningStartPayload(payload), campaignId, requestId);
    } catch (error: unknown) {
      applyStartDecision(decideOpeningStartError(toMappedError(error)), campaignId, requestId);
    }
  };

  const startOpeningAgain = async () => {
    if (
      !activeCampaignId ||
      saving ||
      starting ||
      setupJobBusy ||
      connectionBusy ||
      planningBusy ||
      recordsBusy ||
      conflict !== null ||
      !canEdit
    ) {
      return;
    }
    setStarting(true);
    setErrorBox(null);
    try {
      // The approved Story pitch is already stored on the campaign.
      clearOpening(activeCampaignId);
      await beginOpening(activeCampaignId);
    } finally {
      setStarting(false);
    }
  };

  const save = async () => {
    if (
      saving ||
      starting ||
      setupJobBusy ||
      connectionBusy ||
      planningBusy ||
      recordsBusy ||
      speakerBusy ||
      conflict !== null ||
      !canEdit ||
      overLimit
    )
      return;
    if (formValidation.pitchOver) {
      setErrorBox({
        title: "Check the setup fields",
        error: clientError(formValidation.message ?? "", "validation"),
      });
      return;
    }
    setSaving(true);
    try {
      await persistDraft(true);
    } finally {
      setSaving(false);
    }
  };

  const runPitchJob = async (attempt: { previousPitch: string | null; feedback: string }) => {
    if (
      saving ||
      starting ||
      setupJobBusy ||
      connectionBusy ||
      planningBusy ||
      recordsBusy ||
      speakerBusy ||
      conflict !== null ||
      !canEdit
    )
      return;
    if (!formValidation.ok) {
      setErrorBox({
        title: "Check the setup fields",
        error: clientError(formValidation.message ?? "Check the form fields.", "validation"),
      });
      announce(formValidation.message ?? "Check the form fields.");
      return;
    }
    const input = buildPitchSetupInput({
      connectionId: draft.narratorConnectionId,
      planConnectionId: draft.planConnectionId,
      fields: draft.fields,
      proposal: scratch.proposal,
      selection: scratch.selection,
      answers: scratch.answers,
      previousPitch: attempt.previousPitch,
      feedback: attempt.feedback,
    });
    if (!input) {
      setPitchError({
        title: "Choose a Narrator connection",
        message: "Choose a Narrator connection before you start the Story pitch.",
      });
      return;
    }
    setPitchStarting(true);
    setPitchError(null);
    setPitchHistoryNoticeLine(null);
    setErrorBox(null);
    setSaveNotice(null);
    try {
      const saved = await persistDraft(false);
      if (!saved.ok) return;
      const started = await startPitchSetup({
        ...input,
        campaignId: saved.campaignId,
        expectedRevision: saved.revision,
      });
      setScratch((previous) => setupScratchStartPitchJob(previous, started.jobId, attempt));
      announce("Writing the Story pitch.");
    } catch (error: unknown) {
      const mapped = toMappedError(error);
      if (mapped.kind === "conflict") {
        setPitchError(null);
        setConflict({ currentRevision: mapped.currentRevision });
        announce("This campaign changed elsewhere. Reload the latest version before you start.");
        return;
      }
      setPitchError({ title: "Could not start the Story pitch", message: mapped.message });
      announce(`The Story pitch did not start. ${clipText(mapped.message)}`);
    } finally {
      setPitchStarting(false);
    }
  };

  const startTypedOrPitch = async () => {
    if (
      saving ||
      starting ||
      setupJobBusy ||
      connectionBusy ||
      planningBusy ||
      recordsBusy ||
      speakerBusy ||
      conflict !== null ||
      !canEdit ||
      overLimit
    ) {
      return;
    }
    if (startBlockedByUnavailable) {
      setErrorBox({ title: "Choose an available connection", error: clientError(unavailableStartMessage) });
      announce(unavailableStartMessage);
      return;
    }
    if (!formValidation.ok) {
      setErrorBox({
        title: "Check the setup fields",
        error: clientError(formValidation.message ?? "Check the form fields.", "validation"),
      });
      announce(formValidation.message ?? "Check the form fields.");
      return;
    }
    const intent = setupStartIntent(scratch);
    if (intent.action === "typed_pitch") {
      setStarting(true);
      try {
        const saved = await persistDraft(false, { openingPlan: intent.pitch });
        if (!saved.ok) return;
        await beginOpening(saved.campaignId);
      } finally {
        setStarting(false);
      }
      return;
    }
    if (intent.action === "review_proposal") {
      setScratch((previous) => ({ ...previous, stage: "review" }));
      setErrorBox(null);
      announce(
        intent.stale
          ? "The Story pitch may be out of date. Review it or request a new pitch."
          : "Review the Story pitch before you start.",
      );
      return;
    }
    await runPitchJob({ previousPitch: null, feedback: "" });
  };

  const approvePitch = async (start: boolean) => {
    const proposal = scratch.pitchProposal;
    if (!proposal) return;
    if (
      saving ||
      starting ||
      setupJobBusy ||
      connectionBusy ||
      planningBusy ||
      recordsBusy ||
      speakerBusy ||
      conflict !== null ||
      !canEdit
    )
      return;
    if (start && startBlockedByUnavailable) {
      setErrorBox({ title: "Choose an available connection", error: clientError(unavailableStartMessage) });
      announce(unavailableStartMessage);
      return;
    }
    const validation = setupFormValidation(draft.fields, proposal.rendered, draft.narratorConnectionId);
    if (!validation.ok) {
      setErrorBox({
        title: "Check the setup fields",
        error: clientError(validation.message ?? "Check the form fields.", "validation"),
      });
      announce(validation.message ?? "Check the form fields.");
      return;
    }
    setStarting(true);
    setErrorBox(null);
    setSaveNotice(null);
    setPitchError(null);
    try {
      const saved = await persistDraft(false, { openingPlan: proposal.rendered });
      if (!saved.ok) return;
      setScratch((previous) => setupScratchPitchSaved(previous, proposal.rendered));
      if (!start) {
        setSaveNotice("Story pitch saved.");
        announce("Story pitch saved.");
        return;
      }
      await beginOpening(saved.campaignId);
    } finally {
      setStarting(false);
    }
  };

  const startGuided = async (mode: "propose" | "refine") => {
    if (
      saving ||
      starting ||
      setupJobBusy ||
      connectionBusy ||
      planningBusy ||
      recordsBusy ||
      speakerBusy ||
      conflict !== null ||
      !canEdit
    )
      return;
    if (fieldsOver) {
      setGuidedError({
        title: "Check the setup fields",
        message: "Shorten the fields that are over their limit.",
      });
      return;
    }
    if (mode === "propose" && requestOver) {
      setGuidedError({
        title: "Check the request",
        message: "The setup request can have at most 2000 characters.",
      });
      return;
    }
    if (mode === "refine") {
      if (guidedFeedbackOver) {
        setGuidedError({
          title: "Check the feedback",
          message: "Feedback can have at most 2000 characters.",
        });
        return;
      }
      if (!scratch.proposal || !scratch.selection) {
        setGuidedError({
          title: "Choose a character first",
          message: "Choose a character or Keep mine before you refine the suggestion.",
        });
        return;
      }
    }
    const input = buildGuidedSetupInput({
      connectionId: draft.narratorConnectionId ?? "",
      mode,
      fields: draft.fields,
      request: scratch.request,
      proposal: scratch.proposal,
      selection: scratch.selection,
      answers: scratch.answers,
      feedback: scratch.guidedFeedback,
    });
    if (!input) {
      setGuidedError({
        title: "Choose a Narrator connection",
        message: "Choose a Narrator connection before you start guided setup.",
      });
      return;
    }
    setGuidedStarting(true);
    setGuidedError(null);
    try {
      const started = await startGuidedSetup(input);
      setScratch((previous) => setupScratchStartGuided(previous, mode, started.jobId));
      announce(mode === "propose" ? "Proposing setup." : "Refining setup.");
    } catch (error: unknown) {
      const mapped = toMappedError(error);
      setGuidedError({ title: "Could not start guided setup", message: mapped.message });
      announce(`Guided setup did not start. ${clipText(mapped.message)}`);
    } finally {
      setGuidedStarting(false);
    }
  };

  const confirmGuided = () => {
    if (!scratch.proposal) return;
    if (!scratch.selection) {
      setGuidedError({
        title: "Choose a character or Keep mine",
        message: "Choose a character or Keep mine before you confirm.",
      });
      return;
    }
    const answers = scratch.proposal.questions.map((_, index) => scratch.answers[index] ?? "");
    const result = confirmGuidedSetup({
      current: draft.fields,
      proposal: scratch.proposal,
      selection: scratch.selection,
      answers,
    });
    if (!result.ok) {
      const messages = result.errors.map((entry) => clipText(entry.message || entry.code, 240));
      setGuidedError({
        title: "Check the setup fields",
        message: messages[0] ?? "The setup fields are not valid.",
      });
      return;
    }
    setGuidedError(null);
    setDraft((previous) => ({ ...previous, fields: { ...previous.fields, ...result.fields } }));
    setScratch((previous) => setupScratchAfterConfirm(previous));
    setErrorBox(null);
    setSaveNotice(null);
    announce("Setup fields filled. Review them before you continue.");
  };

  const cancelCurrentSetupJob = async () => {
    const current = scratchRef.current;
    const jobId = current.pitchJobId ?? current.guidedJobId;
    if (!jobId || cancellingSetup) return;
    setCancellingSetup(true);
    const isPitch = current.pitchJobId !== null;
    try {
      const view = await cancelSetupJob(jobId);
      if (isPitch) {
        setScratch((previous) => setupScratchPitchFailure(previous));
        setPitchError({
          title: setupJobErrorTitle(view.error?.code ?? FAILURE_CODES.cancelled),
          message: view.error?.message ?? "The Story pitch was cancelled.",
        });
        setPitchJob(null);
        setPitchHistoryNoticeLine(null);
        announce("The Story pitch was cancelled. Your form and previous pitch are kept.");
      } else {
        setScratch((previous) => setupScratchGuidedFailure(previous));
        setGuidedError({
          title: setupJobErrorTitle(view.error?.code ?? FAILURE_CODES.cancelled),
          message: view.error?.message ?? "The setup job was cancelled.",
        });
        setGuidedJob(null);
        announce("The setup job was cancelled. Your form is kept.");
      }
    } catch (error: unknown) {
      const mapped = toMappedError(error);
      if (isPitch) {
        setPitchError({ title: "Could not cancel the Story pitch", message: mapped.message });
      } else {
        setGuidedError({ title: "Could not cancel the setup job", message: mapped.message });
      }
      announce(`The job was not cancelled. ${clipText(mapped.message)}`);
    } finally {
      setCancellingSetup(false);
    }
  };

  const retryGuided = async () => {
    if (!scratch.guidedJobMode) return;
    await startGuided(scratch.guidedJobMode);
  };

  const retryPitch = async () => {
    const attempt = scratch.pitchAttempt;
    if (!attempt) return;
    await runPitchJob({ previousPitch: attempt.previousPitch, feedback: attempt.feedback });
  };

  const pickConnection = capabilityProps.ui?.pickConnection;

  const chooseConnection = async () => {
    if (
      typeof pickConnection !== "function" ||
      recordsBusy ||
      speakerBusy ||
      planningBusy ||
      connectionBusy ||
      busy ||
      conflict !== null
    ) {
      return;
    }
    setConnectionBusy(true);
    setConnectionError(null);
    setConnectionNotice(null);
    try {
      const result = await pickConnection({
        kind: "chat",
        value: draft.narratorConnectionId,
        title: "Choose Narrator connection",
        includeDefault: false,
        includeLocalSidecar: false,
      });
      if (result.status === "selected") {
        const value = typeof result.value === "string" && result.value ? result.value : null;
        setDraft((previous) => setDraftRoleValue(previous, "narrator", value));
        setErrorBox(null);
        setSaveNotice(null);
        if (value) {
          setConnectionNotice("Narrator connection selected. Save or start the campaign to keep it.");
          announce("Narrator connection selected.");
        } else {
          setConnectionNotice("No Narrator connection selected.");
          announce("No Narrator connection selected.");
        }
      }
    } catch {
      const mapped = clientError("The connection picker could not open. Try again.");
      setConnectionError(mapped);
      announce(mapped.message);
    } finally {
      setConnectionBusy(false);
    }
  };

  const choosePlanningConnection = async () => {
    if (
      typeof pickConnection !== "function" ||
      planningBusy ||
      recordsBusy ||
      speakerBusy ||
      connectionBusy ||
      busy ||
      conflict !== null
    ) {
      return;
    }
    setPlanningBusy(true);
    setPlanningError(null);
    setPlanningNotice(null);
    try {
      const result = await pickConnection({
        kind: "chat",
        value: draft.planConnectionId,
        title: "Choose Planning model (optional)",
        includeDefault: false,
        includeLocalSidecar: false,
      });
      if (result.status === "selected") {
        const value = typeof result.value === "string" && result.value ? result.value : null;
        setDraft((previous) => setDraftRoleValue(previous, "planning", value));
        setErrorBox(null);
        setSaveNotice(null);
        if (value) {
          setPlanningNotice("Planning connection selected. Save or start the campaign to keep it.");
          announce("Planning connection selected.");
        } else {
          setPlanningNotice("Same as Narrator selected.");
          announce("Same as Narrator selected.");
        }
      }
    } catch {
      const mapped = clientError("The connection picker could not open. Try again.");
      setPlanningError(mapped);
      announce(mapped.message);
    } finally {
      setPlanningBusy(false);
    }
  };

  const clearPlanningConnection = () => {
    if (busy || connectionBusy || planningBusy || recordsBusy || speakerBusy) return;
    setDraft((previous) => setDraftRoleValue(previous, "planning", null));
    setPlanningError(null);
    setPlanningNotice("Same as Narrator selected. Save or start the campaign to keep it.");
    setErrorBox(null);
    setSaveNotice(null);
    announce("Same as Narrator selected.");
  };

  const chooseRecordsConnection = async () => {
    if (
      typeof pickConnection !== "function" ||
      recordsBusy ||
      speakerBusy ||
      planningBusy ||
      connectionBusy ||
      busy ||
      conflict !== null
    ) {
      return;
    }
    setRecordsBusy(true);
    setRecordsError(null);
    setRecordsNotice(null);
    try {
      const result = await pickConnection({
        kind: "chat",
        value: draft.recordsConnectionId,
        title: "Choose Records model (optional)",
        includeDefault: false,
        includeLocalSidecar: false,
      });
      if (result.status === "selected") {
        const value = typeof result.value === "string" && result.value ? result.value : null;
        setDraft((previous) => setDraftRoleValue(previous, "records", value));
        setErrorBox(null);
        setSaveNotice(null);
        if (value) {
          setRecordsNotice("Records connection selected. Save or start the campaign to keep it.");
          announce("Records connection selected.");
        } else {
          setRecordsNotice("Same as Narrator selected.");
          announce("Same as Narrator selected.");
        }
      }
    } catch {
      const mapped = clientError("The connection picker could not open. Try again.");
      setRecordsError(mapped);
      announce(mapped.message);
    } finally {
      setRecordsBusy(false);
    }
  };

  const clearRecordsConnection = () => {
    if (busy || connectionBusy || planningBusy || recordsBusy || speakerBusy) return;
    setDraft((previous) => setDraftRoleValue(previous, "records", null));
    setRecordsError(null);
    setRecordsNotice("Same as Narrator selected. Save or start the campaign to keep it.");
    setErrorBox(null);
    setSaveNotice(null);
    announce("Same as Narrator selected.");
  };

  const chooseSpeakerConnection = async () => {
    if (
      typeof pickConnection !== "function" ||
      speakerBusy ||
      recordsBusy ||
      planningBusy ||
      connectionBusy ||
      busy ||
      conflict !== null
    ) {
      return;
    }
    setSpeakerBusy(true);
    setSpeakerError(null);
    setSpeakerNotice(null);
    try {
      const result = await pickConnection({
        kind: "chat",
        value: draft.speakerConnectionId,
        title: "Choose Speaker labels connection",
        includeDefault: false,
        includeLocalSidecar: false,
      });
      if (result.status === "selected") {
        const value = typeof result.value === "string" && result.value ? result.value : null;
        setDraft((previous) => setDraftRoleValue(previous, "speaker", value));
        setErrorBox(null);
        setSaveNotice(null);
        if (value) {
          setSpeakerNotice("Speaker labels connection selected. Save or start the campaign to keep it.");
          announce("Speaker labels connection selected.");
        } else {
          setSpeakerNotice("Speaker labels off.");
          announce("Speaker labels off.");
        }
      }
    } catch {
      const mapped = clientError("The connection picker could not open. Try again.");
      setSpeakerError(mapped);
      announce(mapped.message);
    } finally {
      setSpeakerBusy(false);
    }
  };

  const clearSpeakerConnection = () => {
    if (busy || connectionBusy || planningBusy || recordsBusy || speakerBusy) return;
    setDraft((previous) => setDraftRoleValue(previous, "speaker", null));
    setSpeakerError(null);
    setSpeakerNotice("Speaker labels off. Save or start the campaign to keep it.");
    setErrorBox(null);
    setSaveNotice(null);
    announce("Speaker labels off.");
  };

  const reloadLatest = () => {
    if (activeCampaignId) {
      writeSessionValue(campaignDraftStorageKey(activeCampaignId), null);
      writeSessionValue(setupScratchStorageKey(activeCampaignId), null);
    } else {
      writeSessionValue(setupScratchStorageKey(null), null);
    }
    setScratch((previous) => {
      const savedPitch = typeof campaign?.openingPlan === "string" ? campaign.openingPlan : null;
      return {
        ...parseStoredSetupScratch(null),
        pitchDraft: savedPitch ?? previous.pitchDraft,
        pitchOrigin: savedPitch !== null ? "unknown" : previous.pitchOrigin,
      };
    });
    setConflict(null);
    setErrorBox(null);
    setSaveNotice(null);
    setConnectionError(null);
    setConnectionNotice(null);
    setPlanningError(null);
    setPlanningNotice(null);
    setRecordsError(null);
    setRecordsNotice(null);
    setSpeakerError(null);
    setSpeakerNotice(null);
    setDefaultsNotice(null);
    setGuidedError(null);
    setPitchError(null);
    setPitchHistoryNoticeLine(null);
    setGuidedJob(null);
    setPitchJob(null);
    setReloadKey((value) => value + 1);
  };

  const updateField = (field: CampaignTextField, value: string) => {
    if (busy) return;
    setDraft((previous) => ({ ...previous, fields: { ...previous.fields, [field]: value } }));
    setScratch((previous) => markPitchStaleOnFieldEdit(previous));
    setErrorBox(null);
    setSaveNotice(null);
    setConnectionError(null);
    setConnectionNotice(null);
    setPlanningError(null);
    setPlanningNotice(null);
  };

  const updatePitchDraft = (value: string) => {
    if (busy) return;
    setScratch((previous) => setupScratchSetPitchDraft(previous, value));
    setErrorBox(null);
    setSaveNotice(null);
  };

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void save();
  };

  const issuePaths = new Set(errorBox?.error.issues.map((issue) => issue.path) ?? []);
  const hasIssue = (field: CampaignTextField) => issuePaths.has(field);

  const renderGuidedPanel = () => (
    <section className="tavola-section" aria-labelledby="tavola-guided-heading" data-testid="guided-setup">
      <h3 id="tavola-guided-heading">Guided setup</h3>
      <p className="tavola-muted">
        Describe the game you want. Propose suggests setup fields, characters, and questions. You can refine
        the suggestion, then confirm it into the setup form.
      </p>
      {guidedError ? (
        <div data-testid="guided-error">
          <ErrorBox
            title={guidedError.title}
            error={clientError(guidedError.message)}
            testId="guided-error-box"
          >
            {scratch.guidedJobMode && !guidedRunning ? (
              <div className="tavola-actions">
                <button
                  type="button"
                  data-testid="guided-retry"
                  onClick={() => void retryGuided()}
                  disabled={guidedStarting || saving || starting}
                >
                  Retry
                </button>
              </div>
            ) : null}
          </ErrorBox>
        </div>
      ) : null}
      {guidedRunning ? (
        <div className="tavola-notice" data-testid="guided-running">
          <p className="tavola-label">
            {scratch.guidedJobMode === "refine" ? "Refining the setup suggestion" : "Proposing setup"}
          </p>
          <p>
            Elapsed time:{" "}
            <span data-testid="guided-elapsed">{formatElapsedTime(guidedJob?.elapsedMs ?? 0)}</span>
          </p>
          <div className="tavola-actions">
            <button
              type="button"
              data-testid="guided-cancel"
              onClick={() => void cancelCurrentSetupJob()}
              disabled={cancellingSetup}
            >
              {cancellingSetup ? "Cancelling..." : "Cancel"}
            </button>
          </div>
        </div>
      ) : null}
      <div className="tavola-field">
        <label htmlFor="tavola-guided-request">Setup request</label>
        <p className="tavola-muted" data-testid="guided-request-help">
          A setting, a kind of experience, or a character idea. Up to 2000 characters.
        </p>
        <textarea
          id="tavola-guided-request"
          data-testid="guided-request"
          rows={3}
          value={scratch.request}
          readOnly={busy || guidedStarting}
          aria-invalid={requestOver || undefined}
          onChange={(event) => {
            const value = event.target.value;
            setScratch((previous) => ({ ...previous, request: value }));
            setGuidedError(null);
          }}
        />
        {requestLength > GUIDED_LIMITS.requestMax * 0.8 ? (
          <p className="tavola-muted" data-testid="guided-request-count">
            {requestLength} / {GUIDED_LIMITS.requestMax}
          </p>
        ) : null}
        {requestOver ? (
          <p className="tavola-error-text" data-testid="guided-request-error">
            Setup request can have at most 2000 characters.
          </p>
        ) : null}
      </div>
      <div className="tavola-actions">
        <button
          type="button"
          data-testid="guided-propose"
          onClick={() => void startGuided("propose")}
          disabled={
            saving ||
            starting ||
            setupJobBusy ||
            connectionBusy ||
            planningBusy ||
            recordsBusy ||
            speakerBusy ||
            conflict !== null ||
            fieldsOver ||
            requestOver ||
            !draft.narratorConnectionId
          }
        >
          {guidedStarting && scratch.guidedJobMode !== "refine" ? "Proposing..." : "Propose setup"}
        </button>
      </div>
      {scratch.proposal ? (
        <div className="tavola-stack" data-testid="guided-proposal">
          {scratch.proposal.fields ? (
            <div data-testid="guided-suggested-fields">
              <h4>Suggested setup fields</h4>
              <ul className="tavola-list">
                {Object.entries(scratch.proposal.fields).map(([field, value]) => (
                  <li key={field}>
                    <span className="tavola-label">{field}:</span> {value}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          <fieldset>
            <legend>Choose a character</legend>
            <div className="tavola-card-list">
              {scratch.proposal.characters.map((character, index) => (
                <label className="tavola-card" key={`${character.name}:${index}`}>
                  <span>
                    <input
                      type="radio"
                      name="tavola-guided-character"
                      data-testid={`guided-character-${index}`}
                      checked={
                        scratch.selection !== null &&
                        "characterIndex" in scratch.selection &&
                        scratch.selection.characterIndex === index
                      }
                      disabled={busy || guidedRunning}
                      onChange={() =>
                        setScratch((previous) =>
                          setupScratchSetSelection(previous, { characterIndex: index }),
                        )
                      }
                    />{" "}
                    <strong data-testid={`guided-character-name-${index}`}>{character.name}</strong>
                  </span>
                  <span data-testid={`guided-character-description-${index}`}>{character.description}</span>
                  <span>
                    <span className="tavola-label">Hook:</span>{" "}
                    <span data-testid={`guided-character-hook-${index}`}>{character.hook}</span>
                  </span>
                  <span>
                    <span className="tavola-label">Drive:</span>{" "}
                    <span data-testid={`guided-character-drive-${index}`}>{character.drive}</span>
                  </span>
                </label>
              ))}
              <label className="tavola-card">
                <span>
                  <input
                    type="radio"
                    name="tavola-guided-character"
                    data-testid="guided-character-keep"
                    checked={scratch.selection !== null && "keepMine" in scratch.selection}
                    disabled={busy || guidedRunning}
                    onChange={() =>
                      setScratch((previous) => setupScratchSetSelection(previous, { keepMine: true }))
                    }
                  />{" "}
                  <strong>Keep mine</strong>
                </span>
                {scratch.proposal.yourHook ? (
                  <span data-testid="guided-your-hook">
                    <span className="tavola-label">Suggested hook for your character:</span>{" "}
                    {scratch.proposal.yourHook}
                  </span>
                ) : null}
              </label>
            </div>
          </fieldset>
          <div>
            <h4>Questions</h4>
            {scratch.proposal.questions.map((question, questionIndex) => {
              const answer = scratch.answers[questionIndex] ?? "";
              const inputId = `tavola-guided-answer-${questionIndex}`;
              return (
                <fieldset
                  key={`${question.text}:${questionIndex}`}
                  data-testid={`guided-question-${questionIndex}`}
                >
                  <legend>{question.text}</legend>
                  <div className="tavola-stack">
                    {question.options.map((option, optionIndex) => (
                      <label key={option} className="tavola-radio">
                        <input
                          type="radio"
                          name={`tavola-guided-question-${questionIndex}`}
                          data-testid={`guided-question-${questionIndex}-option-${optionIndex}`}
                          checked={answer === option}
                          disabled={busy || guidedRunning}
                          onChange={() =>
                            setScratch((previous) => setupScratchSetAnswer(previous, questionIndex, option))
                          }
                        />{" "}
                        {option}
                      </label>
                    ))}
                  </div>
                  <label htmlFor={inputId}>{`Free text for question ${questionIndex + 1}`}</label>
                  <input
                    id={inputId}
                    type="text"
                    data-testid={`guided-question-${questionIndex}-text`}
                    value={answer}
                    maxLength={GUIDED_LIMITS.answerMax}
                    readOnly={busy || guidedRunning}
                    onChange={(event) =>
                      setScratch((previous) =>
                        setupScratchSetAnswer(previous, questionIndex, event.target.value),
                      )
                    }
                  />
                </fieldset>
              );
            })}
          </div>
          {scratch.proposalWarnings.length > 0 ? (
            <ul className="tavola-notice-list" data-testid="guided-warnings">
              {scratch.proposalWarnings.map((warning, index) => (
                <li key={`${warning}:${index}`}>{warning}</li>
              ))}
            </ul>
          ) : null}
          <div className="tavola-field">
            <label htmlFor="tavola-guided-feedback">Refine feedback (optional)</label>
            <textarea
              id="tavola-guided-feedback"
              data-testid="guided-feedback"
              rows={2}
              value={scratch.guidedFeedback}
              readOnly={busy || guidedStarting}
              aria-invalid={guidedFeedbackOver || undefined}
              onChange={(event) => {
                const value = event.target.value;
                setScratch((previous) => ({ ...previous, guidedFeedback: value }));
                setGuidedError(null);
              }}
            />
            {guidedFeedbackOver ? (
              <p className="tavola-error-text" data-testid="guided-feedback-error">
                Feedback can have at most 2000 characters.
              </p>
            ) : null}
          </div>
          <div className="tavola-actions">
            <button
              type="button"
              data-testid="guided-refine"
              onClick={() => void startGuided("refine")}
              disabled={
                saving ||
                starting ||
                setupJobBusy ||
                connectionBusy ||
                planningBusy ||
                recordsBusy ||
                speakerBusy ||
                conflict !== null ||
                fieldsOver ||
                guidedFeedbackOver ||
                !scratch.selection ||
                !draft.narratorConnectionId
              }
            >
              Refine setup
            </button>
            <button
              type="button"
              className="tavola-primary"
              data-testid="guided-confirm"
              onClick={confirmGuided}
              disabled={saving || starting || setupJobBusy || conflict !== null || !scratch.selection}
            >
              Confirm
            </button>
          </div>
        </div>
      ) : null}
    </section>
  );

  const renderPitchReview = () => (
    <section
      className="tavola-section"
      aria-labelledby="tavola-pitch-review-heading"
      data-testid="pitch-review"
    >
      <h3 id="tavola-pitch-review-heading">Story pitch</h3>
      <p className="tavola-muted">
        Review the Story pitch. Tavola saves this exact text before the opening starts.
      </p>
      {errorBox ? (
        <ErrorBox
          title={errorBox.title}
          error={errorBox.error}
          testId="pitch-save-error"
          reason={errorBox.error.code ?? errorBox.error.kind}
        />
      ) : null}
      {pitchRunning ? (
        <div className="tavola-notice" data-testid="pitch-running">
          <p className="tavola-label">Writing the Story pitch</p>
          <p>
            Elapsed time:{" "}
            <span data-testid="pitch-elapsed">{formatElapsedTime(pitchJob?.elapsedMs ?? 0)}</span>
          </p>
          <div className="tavola-actions">
            <button
              type="button"
              data-testid="pitch-cancel"
              onClick={() => void cancelCurrentSetupJob()}
              disabled={cancellingSetup}
            >
              {cancellingSetup ? "Cancelling..." : "Cancel"}
            </button>
          </div>
        </div>
      ) : null}
      {pitchErrorSurface === "review" && pitchError ? (
        <div data-testid="pitch-error">
          <ErrorBox title={pitchError.title} error={clientError(pitchError.message)} testId="pitch-error-box">
            {!pitchRunning ? (
              <div className="tavola-actions">
                {scratch.pitchAttempt ? (
                  <button
                    type="button"
                    className="tavola-primary"
                    data-testid="pitch-retry"
                    onClick={() => void retryPitch()}
                    disabled={pitchStarting || saving || starting || setupJobBusy}
                  >
                    Retry
                  </button>
                ) : null}
                <button
                  type="button"
                  data-testid="pitch-error-edit-setup"
                  onClick={() => {
                    setScratch((previous) => ({ ...previous, stage: "edit" }));
                    setPitchError(null);
                  }}
                  disabled={busy || pitchRunning}
                >
                  Edit setup
                </button>
              </div>
            ) : null}
          </ErrorBox>
        </div>
      ) : null}
      {scratch.pitchStale ? (
        <p className="tavola-notice" data-testid="pitch-stale">
          pitch may be out of date: New pitch
        </p>
      ) : null}
      {scratch.pitchProposal ? (
        <>
          <pre className="tavola-pitch" data-testid="pitch-rendered">
            {scratch.pitchProposal.rendered}
          </pre>
          {scratch.pitchProposal.warnings.length > 0 ? (
            <ul className="tavola-notice-list" data-testid="pitch-warnings">
              {scratch.pitchProposal.warnings.map((warning, index) => (
                <li key={`${warning}:${index}`}>{warning}</li>
              ))}
            </ul>
          ) : null}
          <div className="tavola-actions">
            <button
              type="button"
              className="tavola-primary"
              data-testid="pitch-approve-start"
              onClick={() => void approvePitch(true)}
              disabled={saving || starting || pitchRunning || conflict !== null || startBlockedByUnavailable}
            >
              {starting ? "Starting..." : "Approve and start"}
            </button>
            <button
              type="button"
              data-testid="pitch-save-only"
              onClick={() => void approvePitch(false)}
              disabled={saving || starting || pitchRunning || conflict !== null}
            >
              Save without starting
            </button>
            <button
              type="button"
              data-testid="pitch-edit-setup"
              onClick={() => {
                setScratch((previous) => ({ ...previous, stage: "edit" }));
                setPitchError(null);
              }}
              disabled={pitchRunning}
            >
              Edit setup
            </button>
          </div>
        </>
      ) : !pitchRunning ? (
        <p className="tavola-muted" data-testid="pitch-empty">
          No Story pitch is ready. Start a new pitch or type your own in Edit setup.
        </p>
      ) : null}
      {!pitchRunning ? (
        <div className="tavola-field">
          <label htmlFor="tavola-pitch-feedback">Pitch feedback (optional)</label>
          <p className="tavola-muted" data-testid="pitch-feedback-help">
            Tell Tavola what to keep or change. Up to 2000 characters.
          </p>
          <textarea
            id="tavola-pitch-feedback"
            data-testid="pitch-feedback"
            rows={3}
            value={scratch.pitchFeedback}
            readOnly={busy || pitchStarting}
            aria-invalid={pitchFeedbackOver || undefined}
            onChange={(event) => {
              const value = event.target.value;
              setScratch((previous) => ({ ...previous, pitchFeedback: value }));
              setPitchError(null);
            }}
          />
          {pitchFeedbackOver ? (
            <p className="tavola-error-text" data-testid="pitch-feedback-error">
              Pitch feedback can have at most 2000 characters.
            </p>
          ) : null}
          <div className="tavola-actions">
            <button
              type="button"
              data-testid="pitch-new"
              onClick={() =>
                void runPitchJob({
                  previousPitch: scratch.pitchProposal?.rendered ?? null,
                  feedback: scratch.pitchFeedback,
                })
              }
              disabled={
                saving ||
                starting ||
                setupJobBusy ||
                connectionBusy ||
                planningBusy ||
                recordsBusy ||
                speakerBusy ||
                conflict !== null ||
                pitchFeedbackOver ||
                !formValidation.ok
              }
            >
              {pitchStarting ? "Starting..." : "New pitch"}
            </button>
          </div>
        </div>
      ) : null}
      {pitchHistoryNoticeLine ? (
        <p className="tavola-muted" data-testid="pitch-history-notice">
          {pitchHistoryNoticeLine}
        </p>
      ) : null}
      {activeCampaignId ? <PitchHistorySection entries={pitchHistory} testIdPrefix="setup" /> : null}
    </section>
  );

  return (
    <section className="tavola-section" aria-labelledby="tavola-setup-heading" data-testid="setup-screen">
      <div className="tavola-actions">
        <button type="button" data-testid="setup-back" onClick={onBack}>
          Back to Campaigns
        </button>
      </div>
      <h2 id="tavola-setup-heading" data-testid="setup-heading">
        Campaign setup
      </h2>

      {status === "loading" ? (
        <p>{initialCampaignId === null ? "Loading Tavola settings." : "Loading campaign."}</p>
      ) : null}

      {status === "error" && loadError ? (
        <ErrorBox title="Could not load the campaign" error={loadError} testId="setup-load-error">
          <div className="tavola-actions">
            <button
              type="button"
              data-testid="setup-load-retry"
              onClick={() => setReloadKey((value) => value + 1)}
            >
              Retry
            </button>
          </div>
        </ErrorBox>
      ) : null}

      {status === "ready" && blockedState ? (
        <div className="tavola-notice" data-testid="setup-read-only">
          <p className="tavola-label">{campaignStateLabel(blockedState)}</p>
          <p>Tavola cannot edit this campaign.</p>
        </div>
      ) : null}

      {status === "ready" && blockedState === null && !canEdit ? (
        <div className="tavola-notice" data-testid="setup-blocked">
          <p>
            {campaignState === "running"
              ? "An opening is in progress for this campaign."
              : "This campaign already has a committed opening."}
          </p>
          <div className="tavola-actions">
            <button
              type="button"
              data-testid="setup-open-play"
              onClick={() => {
                if (activeCampaignId) onEnterPlay(activeCampaignId);
              }}
            >
              Open Play
            </button>
          </div>
        </div>
      ) : null}

      {status === "ready" && blockedState === null && canEdit ? (
        <>
          {openingFailureText ? (
            <div className="tavola-notice" data-testid="setup-opening-failure">
              <p>{openingFailureText}</p>
              <div className="tavola-actions">
                <button
                  type="button"
                  className="tavola-primary"
                  data-testid="setup-start-again"
                  onClick={() => void startOpeningAgain()}
                  disabled={
                    busy || setupJobBusy || connectionBusy || planningBusy || recordsBusy || conflict !== null
                  }
                >
                  Start the opening again
                </button>
              </div>
            </div>
          ) : null}

          {conflict ? (
            <div className="tavola-notice tavola-conflict" data-testid="setup-conflict">
              <p className="tavola-error-title">This campaign changed elsewhere</p>
              <p>
                Your edits are still here and were not saved. Reload the latest version before you save again.
                Reloading replaces your unsaved edits.
              </p>
              {conflict.currentRevision !== null ? (
                <p className="tavola-muted">The current revision is {conflict.currentRevision}.</p>
              ) : null}
              <div className="tavola-actions">
                <button type="button" data-testid="setup-reload-latest" onClick={reloadLatest}>
                  Reload latest
                </button>
              </div>
            </div>
          ) : null}

          {resume.action === "rejoin" && scratch.stage !== "review" && scratch.stage !== "guided" ? (
            <p className="tavola-muted" data-testid="setup-job-rejoin">
              Rejoining a setup job.
            </p>
          ) : null}

          {scratch.stage === "review" ? (
            renderPitchReview()
          ) : (
            <form
              className="tavola-form"
              onSubmit={onSubmit}
              noValidate
              aria-busy={busy || undefined}
              aria-describedby={errorBox ? "tavola-setup-errors" : undefined}
              data-testid="setup-form"
            >
              {errorBox ? (
                <div id="tavola-setup-errors">
                  <ErrorBox
                    title={errorBox.title}
                    error={errorBox.error}
                    testId="setup-error"
                    reason={errorBox.error.code ?? errorBox.error.kind}
                  />
                </div>
              ) : null}

              {pitchErrorSurface === "edit" && pitchError ? (
                <div data-testid="setup-pitch-error">
                  <ErrorBox
                    title={pitchError.title}
                    error={clientError(pitchError.message)}
                    testId="setup-pitch-error-box"
                  />
                </div>
              ) : null}

              {scratch.stage === "guided" ? (
                renderGuidedPanel()
              ) : (
                <div className="tavola-actions">
                  <button
                    type="button"
                    data-testid="setup-open-guided"
                    onClick={() => {
                      setScratch((previous) => ({ ...previous, stage: "guided" }));
                      setGuidedError(null);
                    }}
                    disabled={busy || setupJobBusy}
                  >
                    Guided setup
                  </button>
                </div>
              )}

              <h3 data-testid="setup-edit-heading">Edit setup</h3>

              {scratch.pitchProposal !== null && scratch.pitchStale ? (
                <div className="tavola-notice" data-testid="setup-pitch-stale">
                  <p>pitch may be out of date: New pitch</p>
                  <div className="tavola-actions">
                    <button
                      type="button"
                      data-testid="setup-pitch-stale-new"
                      onClick={() => {
                        setScratch((previous) => ({ ...previous, stage: "review" }));
                        setPitchError(null);
                      }}
                      disabled={busy || setupJobBusy}
                    >
                      New pitch
                    </button>
                  </div>
                </div>
              ) : null}

              {CAMPAIGN_FIELD_LAYOUT.map(({ field }) => (
                <CampaignFieldInput
                  key={field}
                  field={field}
                  inputId={`tavola-setup-${field}`}
                  testId={SETUP_FIELD_TEST_IDS[field]}
                  value={draft.fields[field]}
                  onChange={(value) => updateField(field, value)}
                  readOnly={busy}
                  invalid={hasIssue(field) || undefined}
                />
              ))}

              <div className="tavola-field">
                <label htmlFor="tavola-setup-story-pitch">Story pitch</label>
                <p className="tavola-muted" data-testid="field-help-openingPlan">
                  The story start, visible hook, intended experience, and two or three possible directions.
                  Leave it empty to generate a pitch.
                </p>
                <textarea
                  id="tavola-setup-story-pitch"
                  data-testid="setup-story-pitch"
                  rows={5}
                  value={scratch.pitchDraft}
                  readOnly={busy}
                  aria-invalid={pitchOver || undefined}
                  onChange={(event) => updatePitchDraft(event.target.value)}
                />
                {pitchDraftDisplay ? (
                  <p className="tavola-muted" data-testid={pitchDraftDisplay.testId}>
                    {pitchDraftDisplay.text}
                  </p>
                ) : null}
                {pitchShowCounter ? (
                  <p className="tavola-muted" data-testid="field-count-openingPlan">
                    {pitchLength} / {CAMPAIGN_LIMITS.openingPlanMax}
                  </p>
                ) : null}
                {pitchOver ? (
                  <p className="tavola-error-text" data-testid="field-over-limit-openingPlan">
                    {storyPitchOverLimitMessage()}
                  </p>
                ) : null}
              </div>

              <div
                className="tavola-section"
                aria-labelledby="tavola-setup-models-heading"
                data-testid="setup-models-group"
              >
                <h3 id="tavola-setup-models-heading">Models</h3>

                {settingsStatus === "error" ? (
                  <div className="tavola-notice" data-testid="setup-settings-error">
                    <p>Tavola settings could not be loaded. Choose models for this campaign, or Retry.</p>
                    {settingsError ? (
                      <p className="tavola-muted" data-testid="setup-settings-error-detail">
                        {clipText(settingsError.message)}
                      </p>
                    ) : null}
                    <div className="tavola-actions">
                      <button
                        type="button"
                        data-testid="setup-settings-retry"
                        onClick={() => setSettingsReloadKey((value) => value + 1)}
                        disabled={busy}
                      >
                        Retry
                      </button>
                    </div>
                  </div>
                ) : null}

                <div className="tavola-card" data-testid="setup-narrator-row">
                  <h4>Narrator</h4>
                  <p className="tavola-muted" data-testid="setup-narrator-help">
                    Writes the story you read.
                  </p>
                  <p>
                    <span className="tavola-label">Narrator model: </span>
                    <span data-testid="setup-narrator-model">
                      <span data-testid="setup-connection-value">
                        {connectionValueLabel(connectionLookup, draft.narratorConnectionId)}
                      </span>
                    </span>
                  </p>
                  {draft.defaultSources.narrator ? (
                    <FromTavolaSettingsNote testId="setup-narrator-from-defaults" />
                  ) : null}
                  {draft.narratorConnectionId !== null && connectionConfirmedUnavailable(connectionLookup) ? (
                    <p className="tavola-notice" data-testid="setup-narrator-unavailable">
                      Connection unavailable. Choose another connection.
                    </p>
                  ) : null}
                  {draft.narratorConnectionId !== null && connectionLookup.status === "error" ? (
                    <div className="tavola-notice" data-testid="setup-narrator-lookup-error">
                      <p>The connection could not be checked. It may still be available.</p>
                      <div className="tavola-actions">
                        <button
                          type="button"
                          data-testid="setup-narrator-revalidate"
                          onClick={revalidateConnection}
                          disabled={busy}
                        >
                          Revalidate
                        </button>
                      </div>
                    </div>
                  ) : null}
                  {typeof pickConnection !== "function" ? (
                    <p className="tavola-notice">
                      Tavola needs a newer Marinara Engine to open the shared connection picker. Update
                      Marinara Engine to choose a Narrator connection.
                    </p>
                  ) : (
                    <div className="tavola-actions">
                      <button
                        type="button"
                        data-testid="setup-connection-picker"
                        onClick={() => void chooseConnection()}
                        disabled={
                          connectionBusy ||
                          planningBusy ||
                          recordsBusy ||
                          speakerBusy ||
                          busy ||
                          conflict !== null
                        }
                      >
                        {connectionBusy ? "Choosing..." : "Choose connection"}
                      </button>
                    </div>
                  )}
                  {!draft.narratorConnectionId ? (
                    <p className="tavola-notice" data-testid="setup-connection-required">
                      Choose a Narrator connection before you start the campaign.
                    </p>
                  ) : null}
                  {saveAsDefaultVisible(tavolaSettings, "narrator", draft.narratorConnectionId) ? (
                    <SaveAsDefaultCheckbox
                      testId="setup-narrator-save-default"
                      checked={draft.saveAsDefault.narrator}
                      disabled={busy}
                      onChange={(checked) =>
                        setDraft((previous) => setDraftSaveAsDefault(previous, "narrator", checked))
                      }
                    />
                  ) : null}
                  {connectionError ? (
                    <ErrorBox
                      title="Could not choose the Narrator connection"
                      error={connectionError}
                      testId="setup-connection-error"
                    />
                  ) : null}
                  {connectionNotice ? (
                    <p className="tavola-muted" data-testid="setup-connection-notice">
                      {connectionNotice}
                    </p>
                  ) : null}
                </div>

                <div className="tavola-card" data-testid="setup-planning-row">
                  <h4>{PLANNING_MODEL_LABEL}</h4>
                  <p className="tavola-muted" data-testid="setup-planning-help">
                    {PLANNING_MODEL_HELP}
                  </p>
                  <p>
                    <span className="tavola-label">Planning model: </span>
                    <span data-testid="setup-planning-selection-model">
                      {recordsModelDisplayLabel(planningConnectionLookup, draft.planConnectionId, "planning")}
                    </span>
                  </p>
                  {draft.defaultSources.planning ? (
                    <FromTavolaSettingsNote testId="setup-planning-from-defaults" />
                  ) : null}
                  {draft.planConnectionId !== null &&
                  connectionConfirmedUnavailable(planningConnectionLookup) ? (
                    <p className="tavola-notice" data-testid="setup-planning-unavailable">
                      Connection unavailable. Choose another connection or use Same as Narrator.
                    </p>
                  ) : null}
                  {draft.planConnectionId !== null && planningConnectionLookup.status === "error" ? (
                    <div className="tavola-notice" data-testid="setup-planning-lookup-error">
                      <p>The connection could not be checked. It may still be available.</p>
                      <div className="tavola-actions">
                        <button
                          type="button"
                          data-testid="setup-planning-revalidate"
                          onClick={revalidatePlanningConnection}
                          disabled={busy}
                        >
                          Revalidate
                        </button>
                      </div>
                    </div>
                  ) : null}
                  {typeof pickConnection !== "function" ? (
                    <p className="tavola-notice">
                      Tavola needs a newer Marinara Engine to open the shared connection picker. Update
                      Marinara Engine to choose a Planning model.
                    </p>
                  ) : (
                    <div className="tavola-actions">
                      <button
                        type="button"
                        data-testid="setup-planning-picker"
                        onClick={() => void choosePlanningConnection()}
                        disabled={
                          planningBusy ||
                          recordsBusy ||
                          speakerBusy ||
                          connectionBusy ||
                          busy ||
                          conflict !== null
                        }
                      >
                        {planningBusy ? "Choosing..." : "Choose connection"}
                      </button>
                      {draft.planConnectionId !== null ? (
                        <button
                          type="button"
                          data-testid="setup-planning-clear"
                          onClick={clearPlanningConnection}
                          disabled={
                            planningBusy ||
                            recordsBusy ||
                            speakerBusy ||
                            connectionBusy ||
                            busy ||
                            conflict !== null
                          }
                        >
                          Use Same as Narrator
                        </button>
                      ) : null}
                    </div>
                  )}
                  {saveAsDefaultVisible(tavolaSettings, "planning", draft.planConnectionId) ? (
                    <SaveAsDefaultCheckbox
                      testId="setup-planning-save-default"
                      checked={draft.saveAsDefault.planning}
                      disabled={busy}
                      onChange={(checked) =>
                        setDraft((previous) => setDraftSaveAsDefault(previous, "planning", checked))
                      }
                    />
                  ) : null}
                  {planningError ? (
                    <ErrorBox
                      title="Could not choose the Planning connection"
                      error={planningError}
                      testId="setup-planning-error"
                    />
                  ) : null}
                  {planningNotice ? (
                    <p className="tavola-muted" data-testid="setup-planning-notice">
                      {planningNotice}
                    </p>
                  ) : null}
                </div>

                <div className="tavola-card" data-testid="setup-records-row">
                  <h4>{RECORDS_MODEL_LABEL}</h4>
                  <p className="tavola-muted" data-testid="setup-records-help">
                    {RECORDS_MODEL_HELP}
                  </p>
                  <p>
                    <span className="tavola-label">Records model: </span>
                    <span data-testid="setup-records-selection-model">
                      {recordsModelDisplayLabel(recordsConnectionLookup, draft.recordsConnectionId)}
                    </span>
                  </p>
                  {draft.defaultSources.records ? (
                    <FromTavolaSettingsNote testId="setup-records-from-defaults" />
                  ) : null}
                  {draft.recordsConnectionId !== null &&
                  connectionConfirmedUnavailable(recordsConnectionLookup) ? (
                    <p className="tavola-notice" data-testid="setup-records-unavailable">
                      Connection unavailable. Choose another connection or use Same as Narrator.
                    </p>
                  ) : null}
                  {draft.recordsConnectionId !== null && recordsConnectionLookup.status === "error" ? (
                    <div className="tavola-notice" data-testid="setup-records-lookup-error">
                      <p>The connection could not be checked. It may still be available.</p>
                      <div className="tavola-actions">
                        <button
                          type="button"
                          data-testid="setup-records-revalidate"
                          onClick={revalidateRecordsConnection}
                          disabled={busy}
                        >
                          Revalidate
                        </button>
                      </div>
                    </div>
                  ) : null}
                  {typeof pickConnection !== "function" ? (
                    <p className="tavola-notice">
                      Tavola needs a newer Marinara Engine to open the shared connection picker. Update
                      Marinara Engine to choose a Records model.
                    </p>
                  ) : (
                    <div className="tavola-actions">
                      <button
                        type="button"
                        data-testid="setup-records-picker"
                        onClick={() => void chooseRecordsConnection()}
                        disabled={
                          recordsBusy ||
                          speakerBusy ||
                          planningBusy ||
                          connectionBusy ||
                          busy ||
                          conflict !== null
                        }
                      >
                        {recordsBusy ? "Choosing..." : "Choose connection"}
                      </button>
                      {draft.recordsConnectionId !== null ? (
                        <button
                          type="button"
                          data-testid="setup-records-clear"
                          onClick={clearRecordsConnection}
                          disabled={
                            recordsBusy ||
                            speakerBusy ||
                            planningBusy ||
                            connectionBusy ||
                            busy ||
                            conflict !== null
                          }
                        >
                          Use Same as Narrator
                        </button>
                      ) : null}
                    </div>
                  )}
                  {saveAsDefaultVisible(tavolaSettings, "records", draft.recordsConnectionId) ? (
                    <SaveAsDefaultCheckbox
                      testId="setup-records-save-default"
                      checked={draft.saveAsDefault.records}
                      disabled={busy}
                      onChange={(checked) =>
                        setDraft((previous) => setDraftSaveAsDefault(previous, "records", checked))
                      }
                    />
                  ) : null}
                  {recordsError ? (
                    <ErrorBox
                      title="Could not choose the Records connection"
                      error={recordsError}
                      testId="setup-records-error"
                    />
                  ) : null}
                  {recordsNotice ? (
                    <p className="tavola-muted" data-testid="setup-records-notice">
                      {recordsNotice}
                    </p>
                  ) : null}
                </div>

                <div className="tavola-card" data-testid="setup-speaker-row">
                  <h4>{SPEAKER_MODEL_LABEL}</h4>
                  <p className="tavola-muted" data-testid="setup-speaker-help">
                    {SPEAKER_MODEL_HELP}
                  </p>
                  <p>
                    <span className="tavola-label">Speaker labels model: </span>
                    <span data-testid="setup-speaker-selection-model">
                      {speakerConnectionDisplayLabel(speakerConnectionLookup, draft.speakerConnectionId)}
                    </span>
                  </p>
                  {draft.defaultSources.speaker ? (
                    <FromTavolaSettingsNote testId="setup-speaker-from-defaults" />
                  ) : null}
                  {draft.speakerConnectionId !== null &&
                  connectionConfirmedUnavailable(speakerConnectionLookup) ? (
                    <p className="tavola-notice" data-testid="setup-speaker-unavailable">
                      Connection unavailable. Choose another connection or turn labels Off.
                    </p>
                  ) : null}
                  {draft.speakerConnectionId !== null && speakerConnectionLookup.status === "error" ? (
                    <div className="tavola-notice" data-testid="setup-speaker-lookup-error">
                      <p>The connection could not be checked. It may still be available.</p>
                      <div className="tavola-actions">
                        <button
                          type="button"
                          data-testid="setup-speaker-revalidate"
                          onClick={revalidateSpeakerConnection}
                          disabled={busy}
                        >
                          Revalidate
                        </button>
                      </div>
                    </div>
                  ) : null}
                  {typeof pickConnection !== "function" ? (
                    <p className="tavola-notice">
                      Tavola needs a newer Marinara Engine to open the shared connection picker. Update
                      Marinara Engine to choose a Speaker labels connection.
                    </p>
                  ) : (
                    <div className="tavola-actions">
                      <button
                        type="button"
                        data-testid="setup-speaker-picker"
                        onClick={() => void chooseSpeakerConnection()}
                        disabled={
                          speakerBusy ||
                          recordsBusy ||
                          planningBusy ||
                          connectionBusy ||
                          busy ||
                          conflict !== null
                        }
                      >
                        {speakerBusy ? "Choosing..." : "Choose connection"}
                      </button>
                      {draft.speakerConnectionId !== null ? (
                        <button
                          type="button"
                          data-testid="setup-speaker-clear"
                          onClick={clearSpeakerConnection}
                          disabled={
                            speakerBusy ||
                            recordsBusy ||
                            planningBusy ||
                            connectionBusy ||
                            busy ||
                            conflict !== null
                          }
                        >
                          Turn off
                        </button>
                      ) : null}
                    </div>
                  )}
                  {saveAsDefaultVisible(tavolaSettings, "speaker", draft.speakerConnectionId) ? (
                    <SaveAsDefaultCheckbox
                      testId="setup-speaker-save-default"
                      checked={draft.saveAsDefault.speaker}
                      disabled={busy}
                      onChange={(checked) =>
                        setDraft((previous) => setDraftSaveAsDefault(previous, "speaker", checked))
                      }
                    />
                  ) : null}
                  {speakerError ? (
                    <ErrorBox
                      title="Could not choose the Speaker labels connection"
                      error={speakerError}
                      testId="setup-speaker-error"
                    />
                  ) : null}
                  {speakerNotice ? (
                    <p className="tavola-muted" data-testid="setup-speaker-notice">
                      {speakerNotice}
                    </p>
                  ) : null}
                </div>

                <p className="tavola-muted" data-testid="setup-models-reasoning-note">
                  To use a different reasoning level for one role, make a separate Engine connection with that
                  level and choose it here.
                </p>
              </div>

              <div
                className="tavola-section"
                aria-labelledby="tavola-setup-art-heading"
                data-testid="setup-art-foundation"
              >
                <h3 id="tavola-setup-art-heading">Art and portraits</h3>
                <ArtFoundationFields
                  idPrefix="tavola-setup-art"
                  testIdPrefix="setup-art"
                  value={artDraft}
                  onChange={(next) => {
                    if (next.imageConnectionId !== artDraft.imageConnectionId) {
                      setImageFromDefaults(false);
                      if (awaitingDefaultsRef.current) {
                        imageManuallyTouchedRef.current = true;
                      }
                    }
                    setArtDraft(next);
                    setErrorBox(null);
                    setSaveNotice(null);
                  }}
                  disabled={busy || !canEdit}
                  showNpcLinks={false}
                  capabilityProps={capabilityProps}
                  imageNote={imageFromDefaults ? "From Tavola settings" : null}
                  imageSaveAsDefault={
                    saveAsDefaultVisible(tavolaSettings, "image", artDraft.imageConnectionId) ? (
                      <SaveAsDefaultCheckbox
                        testId="setup-art-save-default"
                        checked={draft.saveAsDefault.image}
                        disabled={busy}
                        onChange={(checked) =>
                          setDraft((previous) => setDraftSaveAsDefault(previous, "image", checked))
                        }
                      />
                    ) : null
                  }
                />
              </div>

              <div
                className="tavola-card"
                aria-labelledby="tavola-setup-debug-heading"
                data-testid="setup-debug-group"
              >
                <h4 id="tavola-setup-debug-heading">Debugging</h4>
                <div className="tavola-field">
                  <label htmlFor="tavola-setup-store-raw-output">
                    <input
                      id="tavola-setup-store-raw-output"
                      type="checkbox"
                      data-testid="setup-store-raw-output"
                      checked={draft.storeRawModelOutput !== false}
                      onChange={(event) => {
                        const value = event.target.checked;
                        setDraft((previous) => setDraftDebugValue(previous, value));
                        setErrorBox(null);
                        setSaveNotice(null);
                      }}
                      disabled={busy}
                    />{" "}
                    {STORE_RAW_MODEL_OUTPUT_LABEL}
                  </label>
                  {draft.defaultSources.debug ? (
                    <FromTavolaSettingsNote testId="setup-debug-from-defaults" />
                  ) : null}
                  <p className="tavola-muted" data-testid="setup-store-raw-output-help">
                    {STORE_RAW_MODEL_OUTPUT_HELP}
                  </p>
                </div>
              </div>

              {startBlockedByUnavailable ? (
                <p className="tavola-notice" data-testid="setup-start-unavailable">
                  {unavailableStartMessage}
                </p>
              ) : null}

              <div className="tavola-actions">
                <button
                  type="submit"
                  data-testid="setup-save"
                  disabled={
                    saving ||
                    starting ||
                    setupJobBusy ||
                    connectionBusy ||
                    planningBusy ||
                    recordsBusy ||
                    speakerBusy ||
                    conflict !== null ||
                    overLimit
                  }
                >
                  {saving ? "Saving..." : "Save"}
                </button>
                <button
                  type="button"
                  className="tavola-primary"
                  data-testid="setup-start"
                  onClick={() => void startTypedOrPitch()}
                  disabled={
                    saving ||
                    starting ||
                    setupJobBusy ||
                    connectionBusy ||
                    planningBusy ||
                    recordsBusy ||
                    speakerBusy ||
                    conflict !== null ||
                    overLimit ||
                    startBlockedByUnavailable ||
                    !draft.narratorConnectionId
                  }
                >
                  {starting && scratch.pitchDraft.trim().length > 0 ? "Starting..." : startLabel}
                </button>
              </div>

              {saveNotice ? (
                <p className="tavola-muted" data-testid="setup-save-notice">
                  {saveNotice}
                </p>
              ) : null}
              {defaultsNotice ? (
                <p className="tavola-muted" data-testid="setup-defaults-notice">
                  {defaultsNotice}
                </p>
              ) : null}
            </form>
          )}
        </>
      ) : null}

      {status === "ready" && blockedState === null && activeCampaignId !== null && campaign !== null ? (
        <div className="tavola-section" aria-labelledby="tavola-setup-backup-heading">
          <h3 id="tavola-setup-backup-heading">Backup</h3>
          <p>
            Export the campaign, its turns, progress, checks, and world state as a story-only JSON file or a
            story + art ZIP file.
          </p>
          <ExportBackupSection
            campaignId={activeCampaignId}
            campaignTitle={campaign.title}
            onAnnounce={onAnnounce}
            testIdPrefix="setup"
          />
        </div>
      ) : null}
    </section>
  );
}
