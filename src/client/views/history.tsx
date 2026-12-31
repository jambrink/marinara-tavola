import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { CHAPTER_CARD_STORY_CONTINUE_TEXT, CHAPTER_CARD_STORY_END_LABEL } from "../../core/arcs.ts";
import { INTERNAL_NOTICE_CODES } from "../../core/codes.ts";
import {
  addSavePoint,
  getHistory,
  getTurnResponse,
  moveHead,
  removeSavePoint,
  renameSavePoint,
  toMappedError,
  type CampaignWriteResponse,
  type HeadMoveRequest,
  type HeadMoveResponse,
  type HistoryBranchTip,
  type HistoryPathNode,
  type HistoryResponse,
  type HistorySavePoint,
  type TurnGmView,
  type TurnView,
} from "../api.ts";
import {
  actActionVerb,
  branchAvailable,
  CHECK_NATURAL_LINE,
  checkDecisionStatusLabel,
  checkEdgeShiftLine,
  checkTargetText,
  checkTierLabel,
  clipText,
  clientError,
  decideHeadMoveError,
  gmModelDisplay,
  gmRawOutputDisplay,
  gmTimingDisplay,
  GM_RAW_OUTPUT_LABEL,
  headMoveControlAvailable,
  hiddenPlayerSayText,
  historyAvailability,
  historyErrorMessage,
  isUnsupportedCampaignState,
  nextHistorySelection,
  normalizeSavePointName,
  planCallStatusLabel,
  planCallTriggerLabel,
  playerSayLine,
  publicCheckRows,
  rollLineText,
  RECORDS_FAILURE_NOTICE_CODE,
  recordsFailureNotice,
  recordsStatusLabel,
  savePointLoadAvailable,
  turnKindLabel,
  turnResolutionDisplay,
  versionEntries,
  type GmModelDisplay,
  type MappedError,
} from "../pure.ts";
import { ErrorBox, SpeakerLabelStatus, StoryProse } from "./shared.tsx";
import { TurnNotesControl } from "./turn-notes.tsx";
import { useSpeakerLabels } from "./use-speaker-labels.ts";

export interface RegenerateOutcome {
  reason: string;
  title: string;
  message: string;
  targetTurnId: string | null;
  retryable: boolean;
  unverified: boolean;
  headRequestId: string | null;
}

interface HeadMoveState {
  busy: boolean;
  title: string | null;
  error: string | null;
}

interface SavePointFeedback {
  message: string | null;
  error: string | null;
}

const EMPTY_HEAD_MOVE_STATE: HeadMoveState = { busy: false, title: null, error: null };
const EMPTY_SAVE_POINT_FEEDBACK: SavePointFeedback = { message: null, error: null };

function isRecordNode(node: HistoryPathNode | HistoryBranchTip): node is HistoryPathNode {
  return "versionTurnIds" in node;
}

export function HistoryView({
  campaignId,
  campaignState,
  campaignRevision,
  speakerConnectionId = null,
  headTurnId,
  headRequestId,
  historyEpoch,
  gmNotesOn = false,
  jobActive,
  connectionReady = true,
  regenerateProgress,
  regenerateOutcome,
  onStartRegenerate,
  onRetryRegenerate,
  onCheckAgainRegenerate,
  onHeadMoved,
  onRefreshHead,
  onCampaignUpdated,
  onOpenCorrection,
  onAnnounce,
}: {
  campaignId: string;
  campaignState: string;
  campaignRevision: number;
  speakerConnectionId?: string | null;
  headTurnId: string | null;
  headRequestId: string | null;
  historyEpoch: number;
  gmNotesOn?: boolean;
  jobActive: boolean;
  connectionReady?: boolean;
  regenerateProgress: ReactNode;
  regenerateOutcome: RegenerateOutcome | null;
  onStartRegenerate: (targetTurnId: string) => void;
  onRetryRegenerate: (targetTurnId: string) => void;
  onCheckAgainRegenerate: () => void;
  onHeadMoved: (result: HeadMoveResponse) => void | Promise<void>;
  onRefreshHead: () => Promise<unknown>;
  onCampaignUpdated: (response: CampaignWriteResponse) => void;
  onOpenCorrection?: () => void;
  onAnnounce: (message: string) => void;
}) {
  const readOnly = isUnsupportedCampaignState(campaignState);
  const [history, setHistory] = useState<HistoryResponse | null>(null);
  const [historyStatus, setHistoryStatus] = useState<"loading" | "ready" | "error">("loading");
  const [historyError, setHistoryError] = useState<MappedError | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const [selectedTurnId, setSelectedTurnId] = useState<string | null>(null);
  const selectedTurnIdRef = useRef<string | null>(null);
  const previousHeadRef = useRef<string | null>(null);
  const explicitSelectionRef = useRef(false);
  const [turn, setTurn] = useState<TurnView | null>(null);
  const [gmTurn, setGmTurn] = useState<TurnGmView | null>(null);
  const [turnStatus, setTurnStatus] = useState<"idle" | "loading" | "ready" | "missing" | "lost" | "error">(
    "idle",
  );
  const [turnError, setTurnError] = useState<MappedError | null>(null);
  const [turnReloadKey, setTurnReloadKey] = useState(0);
  const [headMoveState, setHeadMoveState] = useState<HeadMoveState>(EMPTY_HEAD_MOVE_STATE);
  const [regenerateConfirmOpen, setRegenerateConfirmOpen] = useState(false);
  const [addName, setAddName] = useState("");
  const [addBusy, setAddBusy] = useState(false);
  const [savePointFeedback, setSavePointFeedback] = useState<SavePointFeedback>(EMPTY_SAVE_POINT_FEEDBACK);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameName, setRenameName] = useState("");
  const [renameBusy, setRenameBusy] = useState(false);
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null);
  const [removeBusy, setRemoveBusy] = useState(false);

  useEffect(() => {
    if (readOnly) {
      setHistory(null);
      setHistoryStatus("ready");
      setHistoryError(null);
      return;
    }
    let cancelled = false;
    const controller = new AbortController();
    setHistoryStatus("loading");
    setHistoryError(null);
    getHistory(campaignId, controller.signal)
      .then((response) => {
        if (cancelled) return;
        setHistory(response);
        setHistoryStatus("ready");
      })
      .catch((error: unknown) => {
        if (cancelled || controller.signal.aborted) return;
        const mapped = toMappedError(error);
        setHistoryError(mapped);
        setHistoryStatus("error");
        onAnnounce(`Could not load history. ${clipText(mapped.message)}`);
      });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [campaignId, readOnly, historyEpoch, refreshKey, onAnnounce]);

  useEffect(() => {
    if (!history) return;
    const previousHead = previousHeadRef.current;
    const nextHead = history.headTurnId ?? null;
    previousHeadRef.current = nextHead;
    if (previousHead !== nextHead) {
      setSavePointFeedback(EMPTY_SAVE_POINT_FEEDBACK);
    }
    const pathHead = history.path.length > 0 ? history.path[history.path.length - 1] : null;
    const selectableTurnIds = [
      ...history.path.map((node) => node.turnId),
      ...history.branches.map((tip) => tip.turnId),
    ];
    const fallbackTurnId = nextHead ?? pathHead?.turnId ?? null;
    const next = nextHistorySelection({
      previousHeadTurnId: previousHead,
      nextHeadTurnId: nextHead,
      selectedTurnId: selectedTurnIdRef.current,
      selectedExplicitly: explicitSelectionRef.current,
      selectableTurnIds,
      fallbackTurnId,
    });
    selectedTurnIdRef.current = next.selectedTurnId;
    explicitSelectionRef.current = next.selectedExplicitly;
    setSelectedTurnId(next.selectedTurnId);
  }, [history]);

  const selectedPathNode =
    history && selectedTurnId ? (history.path.find((node) => node.turnId === selectedTurnId) ?? null) : null;
  const selectedBranchTip =
    history && selectedTurnId
      ? (history.branches.find((tip) => tip.turnId === selectedTurnId) ?? null)
      : null;
  const selectedNode = selectedPathNode ?? selectedBranchTip;
  const selectedKnown = selectedNode !== null;
  const selectedLost = selectedNode?.lost === true;

  useEffect(() => {
    if (!selectedTurnId) {
      setTurn(null);
      setGmTurn(null);
      setTurnStatus("idle");
      setTurnError(null);
      return;
    }
    if (readOnly) {
      setTurn(null);
      setGmTurn(null);
      setTurnStatus("idle");
      setTurnError(null);
      return;
    }
    if (!selectedKnown) {
      setTurn(null);
      setGmTurn(null);
      setTurnStatus("missing");
      setTurnError(null);
      return;
    }
    if (selectedLost) {
      setTurn(null);
      setGmTurn(null);
      setTurnStatus("lost");
      setTurnError(null);
      return;
    }
    let cancelled = false;
    const controller = new AbortController();
    setTurn(null);
    setGmTurn(null);
    setTurnStatus("loading");
    setTurnError(null);
    getTurnResponse(campaignId, selectedTurnId, controller.signal, gmNotesOn)
      .then((response) => {
        if (cancelled) return;
        setTurn(response.turn);
        setGmTurn(response.gm ?? null);
        setTurnStatus("ready");
      })
      .catch((error: unknown) => {
        if (cancelled || controller.signal.aborted) return;
        const mapped = toMappedError(error);
        setTurn(null);
        setGmTurn(null);
        setTurnError(mapped);
        setTurnStatus(mapped.kind === "not_found" ? "missing" : "error");
      });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [campaignId, selectedTurnId, selectedKnown, selectedLost, readOnly, turnReloadKey, gmNotesOn]);

  const historyWorkActive =
    history !== null &&
    (history.busy !== null || (history.inflight !== null && history.staleInflight !== true));
  const historyLoading = historyStatus === "loading";
  const busy = jobActive || headMoveState.busy || historyLoading || historyWorkActive;
  const showReadOnly =
    readOnly || (historyStatus === "error" && historyError !== null && historyError.kind === "unsupported");

  const effectiveHeadTurnId = history ? history.headTurnId : headTurnId;
  const effectiveHeadRequestId = history ? history.headRequestId : headRequestId;
  const headless = history !== null && history.headTurnId === null && history.headRequestId === null;

  const createdAtById: Record<string, string> = {};
  if (history) {
    for (const node of history.path) createdAtById[node.turnId] = node.createdAt;
    for (const tip of history.branches) {
      if (!createdAtById[tip.turnId]) createdAtById[tip.turnId] = tip.createdAt;
    }
  }
  if (turn && !createdAtById[turn.id]) createdAtById[turn.id] = turn.createdAt;

  const versionOwner =
    history && selectedTurnId
      ? (history.path.find(
          (node) => node.turnId === selectedTurnId || node.versionTurnIds.includes(selectedTurnId),
        ) ?? null)
      : null;
  const versionTurnIds = versionOwner && isRecordNode(versionOwner) ? versionOwner.versionTurnIds : [];
  const versionList = versionEntries(versionTurnIds, createdAtById, selectedTurnId);
  const selectedVersion = versionList.find((entry) => entry.isSelected) ?? null;
  const otherVersions = versionList.filter((entry) => !entry.isSelected);
  const headPathNode =
    history && effectiveHeadTurnId
      ? (history.path.find((node) => node.turnId === effectiveHeadTurnId) ?? null)
      : null;
  const headVersionTurnIds = headPathNode ? headPathNode.versionTurnIds : [];

  const selectedLoadable = selectedKnown && !readOnly && turnStatus !== "missing" && turnStatus !== "lost";
  const branchLoadable = selectedKnown && !readOnly && !selectedLost && turnStatus === "ready";
  // Speaker labels run for the selected loaded Turn. The hook is called
  // unconditionally; it no-ops when no Turn is ready, the feature is Off, or
  // the campaign is read only.
  const speakerLabels = useSpeakerLabels({
    campaignId,
    turn: turnStatus === "ready" ? turn : null,
    speakerConnectionId,
    active: !readOnly,
    onAnnounce,
  });
  // History renders speaker labels read-only: the same book-style name lines
  // as Play, but no correction links on the quote words and no lightbox
  // faces. The hook still ensures labels exist for the selected Turn.
  const speakerStaticLabels: readonly { q: number; label: string }[] | null =
    speakerLabels.view?.status === "ready" && speakerLabels.quotes.length > 0
      ? speakerLabels.quotes.map((quote) => ({ q: quote.q, label: quote.label }))
      : null;
  const speakerPeople = (turn?.stateAfter.npcs ?? []).map((npc) => ({
    id: npc.id,
    known: npc.knownToPlayer,
    name: npc.name,
    label: npc.name,
  }));
  const headMoveControlsAvailable = headMoveControlAvailable({
    busy,
    hasHeadRequestId: effectiveHeadRequestId !== null,
    allowNullExpectedHead: headless,
  });
  const availabilityInput = {
    busy,
    selectedTurnId,
    selectedKind: selectedNode?.kind ?? null,
    selectedLost,
    selectedLoadable,
    branchLoadable,
    headTurnId: effectiveHeadTurnId,
    headRequestId: effectiveHeadRequestId,
    headless,
    headVersionTurnIds,
    savePointName: addName,
    savePointTurnId: selectedNode ? selectedTurnId : null,
    savePointTurnLost: selectedLost,
    savePointCount: history?.savePoints.length ?? 0,
  };
  const availability = historyAvailability(availabilityInput);
  const idleAvailability = historyAvailability({ ...availabilityInput, busy: false });
  const connectionMissing = connectionReady === false;
  const canShowRegenerate = availability.regenerateVisible;
  const canRegenerate = availability.regenerate && !connectionMissing;
  const canShowBranch = idleAvailability.branch;
  const canBranch = availability.branch;
  const canOfferPrevious = idleAvailability.previousVersion;
  const canPrevious = availability.previousVersion;
  const canAddSavePoint = availability.savePointAdd;

  const nodeById = new Map<string, HistoryPathNode | HistoryBranchTip>();
  if (history) {
    for (const node of history.path) nodeById.set(node.turnId, node);
    for (const tip of history.branches) {
      if (!nodeById.has(tip.turnId)) nodeById.set(tip.turnId, tip);
    }
  }

  const selectTurn = (turnId: string) => {
    explicitSelectionRef.current = true;
    selectedTurnIdRef.current = turnId;
    setSelectedTurnId(turnId);
    setRegenerateConfirmOpen(false);
    setHeadMoveState((previous) =>
      previous.error ? { busy: previous.busy, title: null, error: null } : previous,
    );
  };

  const runHeadMove = async (
    request: { mode: "version" | "branch"; turnId: string } | { mode: "save_point"; savePointId: string },
    label: string,
  ) => {
    const expected = effectiveHeadRequestId;
    if (!headMoveControlsAvailable) return;
    if (expected === null && !headless) return;
    if (request.mode === "version" && expected === null) return;
    const body: HeadMoveRequest =
      request.mode === "save_point"
        ? { expectedHeadRequestId: expected, mode: "save_point", savePointId: request.savePointId }
        : { expectedHeadRequestId: expected, mode: request.mode, turnId: request.turnId };
    setHeadMoveState({ busy: true, title: null, error: null });
    setRegenerateConfirmOpen(false);
    try {
      const result = await moveHead(campaignId, body);
      setHeadMoveState(EMPTY_HEAD_MOVE_STATE);
      const movedTurnId =
        request.mode === "save_point"
          ? (history?.savePoints.find((entry) => entry.id === request.savePointId)?.turnId ?? null)
          : request.turnId;
      if (movedTurnId) {
        explicitSelectionRef.current = false;
        selectedTurnIdRef.current = movedTurnId;
        setSelectedTurnId(movedTurnId);
      }
      await onHeadMoved(result);
      onAnnounce(result.status === "moved" ? `Head moved. ${label}.` : "Already at that turn.");
    } catch (error: unknown) {
      const mapped = toMappedError(error);
      const decision = decideHeadMoveError(mapped);
      setHeadMoveState({ busy: false, title: decision.title, error: decision.message });
      if (decision.refreshHead) await onRefreshHead();
      if (decision.refreshHistory) setRefreshKey((value) => value + 1);
      if (mapped.kind === "head_conflict") {
        onAnnounce("The story moved. History and Play now show the current head.");
      } else if (mapped.kind === "job_running") {
        onAnnounce("A turn is in progress.");
      } else if (mapped.kind === "conflict") {
        onAnnounce("The campaign changed elsewhere. Reloaded the latest campaign.");
      } else {
        onAnnounce(`The head did not move. ${clipText(decision.message)}`);
      }
    }
  };

  const submitAddSavePoint = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!selectedTurnId || !selectedNode || addBusy || readOnly) return;
    const check = normalizeSavePointName(addName);
    if (!check.ok) {
      setSavePointFeedback({ message: null, error: check.message });
      return;
    }
    setAddBusy(true);
    setSavePointFeedback({ message: null, error: null });
    try {
      const response = await addSavePoint(campaignId, {
        expectedRevision: campaignRevision,
        name: check.name,
        turnId: selectedTurnId,
      });
      onCampaignUpdated(response);
      setAddName("");
      setSavePointFeedback({ message: "Save point added.", error: null });
      onAnnounce("Save point added.");
      setRefreshKey((value) => value + 1);
    } catch (error: unknown) {
      const mapped = toMappedError(error);
      if (mapped.kind === "conflict") {
        await onRefreshHead();
        setSavePointFeedback({ message: null, error: historyErrorMessage(mapped) });
        onAnnounce("The campaign changed elsewhere. Reloaded the latest campaign.");
      } else {
        const message = historyErrorMessage(mapped);
        setSavePointFeedback({ message: null, error: message });
        onAnnounce(`The save point was not added. ${clipText(message)}`);
      }
    } finally {
      setAddBusy(false);
    }
  };

  const submitRename = async (event: FormEvent<HTMLFormElement>, savePoint: HistorySavePoint) => {
    event.preventDefault();
    if (renameBusy || readOnly) return;
    const check = normalizeSavePointName(renameName);
    if (!check.ok) {
      setSavePointFeedback({ message: null, error: check.message });
      return;
    }
    setRenameBusy(true);
    setSavePointFeedback({ message: null, error: null });
    try {
      const response = await renameSavePoint(campaignId, savePoint.id, {
        expectedRevision: campaignRevision,
        name: check.name,
      });
      onCampaignUpdated(response);
      setRenamingId(null);
      setRenameName("");
      setSavePointFeedback({ message: "Save point renamed.", error: null });
      onAnnounce("Save point renamed.");
      setRefreshKey((value) => value + 1);
    } catch (error: unknown) {
      const mapped = toMappedError(error);
      if (mapped.kind === "conflict") {
        await onRefreshHead();
        setSavePointFeedback({ message: null, error: historyErrorMessage(mapped) });
        onAnnounce("The campaign changed elsewhere. Reloaded the latest campaign.");
      } else {
        const message = historyErrorMessage(mapped);
        setSavePointFeedback({ message: null, error: message });
        onAnnounce(`The save point was not renamed. ${clipText(message)}`);
      }
    } finally {
      setRenameBusy(false);
    }
  };

  const submitRemove = async (savePoint: HistorySavePoint) => {
    if (removeBusy || readOnly) return;
    setRemoveBusy(true);
    setSavePointFeedback({ message: null, error: null });
    try {
      const response = await removeSavePoint(campaignId, savePoint.id, {
        expectedRevision: campaignRevision,
      });
      onCampaignUpdated(response);
      setConfirmRemoveId(null);
      setSavePointFeedback({ message: "Save point removed.", error: null });
      onAnnounce("Save point removed.");
      setRefreshKey((value) => value + 1);
    } catch (error: unknown) {
      const mapped = toMappedError(error);
      if (mapped.kind === "conflict") {
        await onRefreshHead();
        setSavePointFeedback({ message: null, error: historyErrorMessage(mapped) });
        onAnnounce("The campaign changed elsewhere. Reloaded the latest campaign.");
      } else {
        const message = historyErrorMessage(mapped);
        setSavePointFeedback({ message: null, error: message });
        if (mapped.kind === "save_point_not_found") {
          setConfirmRemoveId(null);
          await onRefreshHead();
          setRefreshKey((value) => value + 1);
        }
        onAnnounce(`The save point was not removed. ${clipText(message)}`);
      }
    } finally {
      setRemoveBusy(false);
    }
  };

  const renderGmModelMetrics = (testId: string, model: GmModelDisplay | null) => {
    if (!model) {
      return (
        <p className="tavola-muted" data-testid={`${testId}-no-model`}>
          No model response recorded.
        </p>
      );
    }
    return (
      <dl className="tavola-dl" data-testid={testId}>
        <div>
          <dt>Model</dt>
          <dd>
            {model.modelName}
            {model.providerImplementation ? ` (${model.providerImplementation})` : ""}
          </dd>
        </div>
        <div>
          <dt>Latency</dt>
          <dd>{model.latencyText}</dd>
        </div>
        <div>
          <dt>Prompt characters</dt>
          <dd data-testid={`${testId}-characters`}>{model.charactersText}</dd>
        </div>
        <div>
          <dt>Estimated prompt token limit (per attempt)</dt>
          <dd data-testid={`${testId}-token-budget`}>{model.tokenBudgetText}</dd>
        </div>
        <div>
          <dt>Prompt cuts</dt>
          <dd data-testid={`${testId}-cuts`}>{model.cutsText}</dd>
        </div>
        <div>
          <dt>Provider prompt tokens</dt>
          <dd data-testid={`${testId}-provider-tokens`}>{model.providerPromptTokensText}</dd>
        </div>
        <div>
          <dt>Output tokens</dt>
          <dd data-testid={`${testId}-output-tokens`}>{model.outputTokensText}</dd>
        </div>
        {model.finishReason ? (
          <div>
            <dt>Finish reason</dt>
            <dd>{model.finishReason}</dd>
          </div>
        ) : null}
        {model.repairText ? (
          <div>
            <dt>Repair</dt>
            <dd>{model.repairText}</dd>
          </div>
        ) : null}
      </dl>
    );
  };

  const renderGmRawOutput = (
    testId: string,
    source: { rawOutputs?: unknown } | null | undefined,
  ): ReactNode => {
    const entries = gmRawOutputDisplay(source);
    if (entries.length === 0) return null;
    return (
      <details className="tavola-details" data-testid={testId}>
        <summary>{GM_RAW_OUTPUT_LABEL}</summary>
        <dl className="tavola-dl">
          {entries.map((entry, index) => (
            <div key={`${entry.label}:${index}`}>
              <dt>
                {entry.label}
                {entry.truncated ? " (truncated)" : ""}
              </dt>
              <dd data-testid={`${testId}-text-${index}`}>{entry.text}</dd>
            </div>
          ))}
        </dl>
      </details>
    );
  };

  const renderTurnBody = (selectedTurn: TurnView) => {
    const resolution = turnResolutionDisplay({
      kind: selectedTurn.kind,
      roll: selectedTurn.roll,
      backOff: selectedTurn.backOff,
      check: selectedTurn.check,
    });
    const recordsFailure = recordsFailureNotice(selectedTurn.notices);
    const hiddenSayOriginal = gmNotesOn ? hiddenPlayerSayText(selectedTurn) : null;
    const gmTiming = gmNotesOn && gmTurn ? gmTimingDisplay(gmTurn.timing, selectedTurn.createdAt) : null;
    const narratorModel = gmNotesOn && gmTurn ? gmModelDisplay(gmTurn.model) : null;
    const planModel = gmNotesOn && gmTurn?.planCall ? gmModelDisplay(gmTurn.planCall.model) : null;
    const checkDecisionModel =
      gmNotesOn && gmTurn?.checkDecision ? gmModelDisplay(gmTurn.checkDecision.model) : null;
    const recordsModel = gmNotesOn && gmTurn?.records ? gmModelDisplay(gmTurn.records.model) : null;
    // Internal notices (for example thread_left_behind) stay out of the public
    // notice list. They render here only when GM notes are on, and public
    // notices are not repeated because selectedTurn.notices already shows them.
    const gmInternalNotices =
      gmNotesOn && gmTurn
        ? gmTurn.notices.filter((notice) => INTERNAL_NOTICE_CODES.includes(notice.code))
        : [];
    return (
      <div className="tavola-stack" data-testid="history-selected-turn">
        {selectedTurn.action && selectedTurn.action.kind !== "say" ? (
          <p className="tavola-label" data-testid="history-turn-action">
            You {actActionVerb(selectedTurn.action.kind)}: {selectedTurn.action.text}
          </p>
        ) : null}
        {selectedTurn.kind === "correction" ? (
          <section aria-labelledby="tavola-history-correction-heading">
            <h5 id="tavola-history-correction-heading">Records corrected</h5>
            <p>This turn corrects stored records. It adds no story text.</p>
            {selectedTurn.correction && selectedTurn.correction.edits.length > 0 ? (
              <ul className="tavola-notice-list" data-testid="history-turn-correction-edits">
                {selectedTurn.correction.edits.map((edit, index) => (
                  <li key={`${edit.kind}:${edit.id ?? ""}:${index}`}>
                    {edit.recordLabel}:{" "}
                    {edit.values.map((value) => `${value.label}: ${value.text}`).join("; ")}
                  </li>
                ))}
              </ul>
            ) : selectedTurn.correction?.summary ? (
              <p data-testid="history-turn-correction-summary">{selectedTurn.correction.summary}</p>
            ) : null}
          </section>
        ) : (
          <section aria-labelledby="tavola-history-story-heading">
            <h5 id="tavola-history-story-heading">Story</h5>
            {playerSayLine(selectedTurn) ? (
              <p className="tavola-say" data-testid="history-turn-say">
                {playerSayLine(selectedTurn)}
              </p>
            ) : null}
            <StoryProse
              prose={selectedTurn.prose}
              testId="history-turn-story"
              staticLabels={speakerStaticLabels}
              speakerPeople={speakerPeople}
              colorQuotes
            />
            <SpeakerLabelStatus
              note={speakerLabels.note}
              offersRetry={speakerLabels.offersRetry}
              offersCheckAgain={speakerLabels.offersCheckAgain}
              onRetry={speakerLabels.retry}
              onCheckAgain={speakerLabels.checkAgain}
              testIdPrefix="history-turn"
            />
          </section>
        )}
        {selectedTurn.check ? (
          <section aria-labelledby="tavola-history-check-heading" data-testid="history-turn-check">
            <h5 id="tavola-history-check-heading">Check offer</h5>
            <dl className="tavola-dl">
              {checkTierLabel(selectedTurn.check.tier) ? (
                <div>
                  <dt>Tier</dt>
                  <dd>{checkTierLabel(selectedTurn.check.tier)}</dd>
                </div>
              ) : null}
              {checkTargetText(
                selectedTurn.check.tier,
                selectedTurn.check.baseTier,
                selectedTurn.check.edge,
              ) ? (
                <div>
                  <dt>Roll</dt>
                  <dd data-testid="history-check-target">
                    {checkTargetText(
                      selectedTurn.check.tier,
                      selectedTurn.check.baseTier,
                      selectedTurn.check.edge,
                    )}
                  </dd>
                </div>
              ) : null}
              <div>
                <dt>Stake</dt>
                <dd>{selectedTurn.check.stake}</dd>
              </div>
            </dl>
            {checkEdgeShiftLine(selectedTurn.check.baseTier, selectedTurn.check.edge) ? (
              <p className="tavola-muted" data-testid="history-check-edge">
                {checkEdgeShiftLine(selectedTurn.check.baseTier, selectedTurn.check.edge)}
              </p>
            ) : null}
            <p data-testid="history-check-back-off">
              Back off: {selectedTurn.check.backOff === "none" ? "not allowed" : "allowed"}
            </p>
            {selectedTurn.check.onBackOff ? (
              <p data-testid="history-check-on-back-off">Backing off: {selectedTurn.check.onBackOff}</p>
            ) : null}
            <ul className="tavola-notice-list" data-testid="history-check-bands">
              {publicCheckRows(selectedTurn.check).map((row) => (
                <li key={row.key}>
                  {row.label}: {row.percentText}
                  {row.detail ? ` ${row.detail}` : ""}
                </li>
              ))}
            </ul>
            <p className="tavola-muted" data-testid="history-check-natural-note">
              {CHECK_NATURAL_LINE}
            </p>
          </section>
        ) : null}
        {resolution?.kind === "roll" ? (
          <section aria-labelledby="tavola-history-roll-heading" data-testid="history-turn-roll">
            <h5 id="tavola-history-roll-heading">Roll</h5>
            <p data-testid="history-roll-line">
              {rollLineText({
                tier: selectedTurn.check?.tier ?? null,
                baseTier: selectedTurn.check?.baseTier ?? null,
                edge: selectedTurn.check?.edge ?? null,
                dice: resolution.roll.dice,
                total: resolution.roll.total,
                band: resolution.roll.band,
              })}
            </p>
            <dl className="tavola-dl">
              <div>
                <dt>Dice</dt>
                <dd>{resolution.roll.diceText}</dd>
              </div>
              {resolution.roll.bonusText ? (
                <div>
                  <dt>Bonus</dt>
                  <dd data-testid="history-roll-bonus">{resolution.roll.bonusText}</dd>
                </div>
              ) : null}
              <div>
                <dt>{resolution.roll.totalLabel}</dt>
                <dd data-testid="history-roll-total">{resolution.roll.displayTotalText}</dd>
              </div>
              <div>
                <dt>Result</dt>
                <dd>{resolution.roll.bandLabel}</dd>
              </div>
            </dl>
          </section>
        ) : resolution?.kind === "back_off" ? (
          <section aria-labelledby="tavola-history-back-off-heading" data-testid="history-turn-back-off">
            <h5 id="tavola-history-back-off-heading">Backed off</h5>
            <p>You withdrew from the check. No dice were revealed.</p>
          </section>
        ) : null}
        <section aria-labelledby="tavola-history-recap-heading">
          <h5 id="tavola-history-recap-heading">Recap</h5>
          <p>{selectedTurn.recap}</p>
        </section>
        {selectedTurn.chapterCard ? (
          <section
            className="tavola-notice"
            aria-labelledby="tavola-history-chapter-card-heading"
            data-testid="history-chapter-card"
          >
            <h5 id="tavola-history-chapter-card-heading">{selectedTurn.chapterCard.title}</h5>
            {selectedTurn.chapterCard.storyEnd ? (
              <>
                <p data-testid="history-chapter-card-story-end">{CHAPTER_CARD_STORY_END_LABEL}</p>
                <p data-testid="history-chapter-card-story-continue">{CHAPTER_CARD_STORY_CONTINUE_TEXT}</p>
              </>
            ) : null}
            {selectedTurn.chapterCard.choice ? (
              <p data-testid="history-chapter-card-choice">You chose: {selectedTurn.chapterCard.choice}</p>
            ) : null}
            {selectedTurn.chapterCard.recaps.length > 0 ? (
              <ul className="tavola-notice-list">
                {selectedTurn.chapterCard.recaps.map((recap, index) => (
                  <li key={index}>{recap}</li>
                ))}
              </ul>
            ) : null}
          </section>
        ) : null}
        {selectedTurn.notices.length > 0 ? (
          <section aria-labelledby="tavola-history-notices-heading">
            <h5 id="tavola-history-notices-heading">Notices</h5>
            <ul className="tavola-notice-list" data-testid="history-turn-notices">
              {selectedTurn.notices.map((notice, index) => (
                <li key={`${notice.code}:${index}`}>
                  {notice.message}
                  {recordsFailure && notice.code === RECORDS_FAILURE_NOTICE_CODE && onOpenCorrection ? (
                    <div className="tavola-actions" data-testid="history-records-failed-actions">
                      <button
                        type="button"
                        data-testid="history-records-failed-correct"
                        onClick={onOpenCorrection}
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
        {gmNotesOn && gmTurn ? (
          <section aria-labelledby="tavola-history-gm-heading" data-testid="history-turn-gm">
            <h5 id="tavola-history-gm-heading">GM notes</h5>
            {gmInternalNotices.length > 0 ? (
              <ul className="tavola-notice-list" data-testid="history-gm-internal-notices">
                {gmInternalNotices.map((notice, index) => (
                  <li key={`${notice.code}:${index}`} data-testid="history-gm-internal-notice">
                    {notice.message}
                  </li>
                ))}
              </ul>
            ) : null}
            {hiddenSayOriginal !== null ? (
              <p data-testid="history-gm-hidden-say">
                <span className="tavola-label">Your words (hidden above the prose):</span> {hiddenSayOriginal}
              </p>
            ) : null}
            {gmTurn.move ? (
              <dl className="tavola-dl">
                <div>
                  <dt>World move</dt>
                  <dd data-testid="history-gm-move">
                    {gmTurn.move.pressureId}: {gmTurn.move.text} ({gmTurn.move.outcome})
                  </dd>
                </div>
                <div>
                  <dt>Delivery</dt>
                  <dd>{gmTurn.move.delivery} of 2</dd>
                </div>
              </dl>
            ) : (
              <p className="tavola-muted">No world move in this turn.</p>
            )}
            {gmTurn.push ? (
              <p data-testid="history-gm-push">
                <span className="tavola-label">Push:</span> {gmTurn.push.threadId}
              </p>
            ) : null}
            {gmTurn.direction ? (
              <p data-testid="history-gm-direction">
                <span className="tavola-label">Direction:</span> {gmTurn.direction.kind}
                {gmTurn.direction.threadId ? ` ${gmTurn.direction.threadId}` : ""}
                {gmTurn.direction.pressureId ? ` ${gmTurn.direction.pressureId}` : ""}
                {gmTurn.direction.recordKind ? ` ${gmTurn.direction.recordKind}` : ""}
                {gmTurn.direction.recordId ? ` ${gmTurn.direction.recordId}` : ""}
                {gmTurn.direction.beat ? ` ${gmTurn.direction.beat}` : ""}
              </p>
            ) : null}
            {gmTurn.plan ? (
              <div data-testid="history-gm-plan">
                <p>
                  <span className="tavola-label">Chapter:</span> {gmTurn.plan.chapter ?? 1} ·{" "}
                  <span className="tavola-label">Chapter start act:</span> {gmTurn.plan.chapterStartAct ?? 0}{" "}
                  · <span className="tavola-label">Main vacant:</span> {gmTurn.plan.mainVacant ? "yes" : "no"}{" "}
                  · <span className="tavola-label">Pending chapter end:</span>{" "}
                  {gmTurn.plan.pendingChapterEnd ?? "none"} ·{" "}
                  <span className="tavola-label">Finale idle acts:</span> {gmTurn.plan.finaleIdleActs ?? 0} ·{" "}
                  <span className="tavola-label">Conclusion due:</span>{" "}
                  {gmTurn.plan.mainConclusionDue ? "yes" : "no"}
                </p>
                <ul className="tavola-notice-list">
                  {gmTurn.plan.threads.map((thread) => (
                    <li key={thread.id}>
                      <span className="tavola-label">
                        {thread.id}: {thread.title}
                      </span>{" "}
                      stage {thread.stage ?? "open"} · stage act {thread.stageAct ?? 0} · last push{" "}
                      {thread.lastPushAct ?? 0} · conclusion act {thread.conclusionDeliveredAct ?? 0}
                      {thread.turn ? ` · turn: ${thread.turn}` : ""}
                      {thread.conclusion ? ` · conclusion: ${thread.conclusion}` : ""}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
            {gmTiming ? (
              <section aria-labelledby="tavola-history-gm-timing-heading">
                <h5 id="tavola-history-gm-timing-heading">Timing</h5>
                <dl className="tavola-dl" data-testid="history-gm-timing">
                  <div>
                    <dt>Requested</dt>
                    <dd data-testid="history-gm-requested-at">{gmTiming.requestedAt}</dd>
                  </div>
                  <div>
                    <dt>Started</dt>
                    <dd data-testid="history-gm-started-at">{gmTiming.startedAt}</dd>
                  </div>
                  <div>
                    <dt>Prose ready</dt>
                    <dd data-testid="history-gm-prose-ready-at">{gmTiming.proseReadyAt}</dd>
                  </div>
                  <div>
                    <dt>Committed</dt>
                    <dd data-testid="history-gm-created-at">{gmTiming.createdAt}</dd>
                  </div>
                  {gmTiming.timeToStart ? (
                    <div>
                      <dt>Time to start</dt>
                      <dd data-testid="history-gm-time-to-start">{gmTiming.timeToStart}</dd>
                    </div>
                  ) : null}
                  {gmTiming.timeToProse ? (
                    <div>
                      <dt>Time to prose</dt>
                      <dd data-testid="history-gm-time-to-prose">{gmTiming.timeToProse}</dd>
                    </div>
                  ) : null}
                  {gmTiming.timeToSettle ? (
                    <div>
                      <dt>Time to settle</dt>
                      <dd data-testid="history-gm-time-to-settle">{gmTiming.timeToSettle}</dd>
                    </div>
                  ) : null}
                </dl>
              </section>
            ) : null}
            <section aria-labelledby="tavola-history-gm-narrator-heading">
              <h5 id="tavola-history-gm-narrator-heading">Narrator</h5>
              {gmTurn.model ? (
                <div data-testid="history-gm-narrator">
                  {renderGmModelMetrics("history-gm-narrator-model", narratorModel)}
                  {renderGmRawOutput("history-gm-narrator-raw-output", gmTurn.model)}
                </div>
              ) : (
                <p className="tavola-muted" data-testid="history-gm-narrator-no-model">
                  No model response recorded.
                </p>
              )}
            </section>
            <section aria-labelledby="tavola-history-gm-plan-call-heading">
              <h5 id="tavola-history-gm-plan-call-heading">Story plan call</h5>
              {gmTurn.planCall ? (
                <div data-testid="history-gm-plan-call">
                  <dl className="tavola-dl">
                    <div>
                      <dt>Status</dt>
                      <dd data-testid="history-gm-plan-status">
                        {planCallStatusLabel(gmTurn.planCall.status)}
                      </dd>
                    </div>
                    <div>
                      <dt>Trigger</dt>
                      <dd data-testid="history-gm-plan-trigger">
                        {planCallTriggerLabel(gmTurn.planCall.trigger)}
                      </dd>
                    </div>
                    {gmTurn.planCall.failureCode ? (
                      <div>
                        <dt>Failure code</dt>
                        <dd>{gmTurn.planCall.failureCode}</dd>
                      </div>
                    ) : null}
                  </dl>
                  {renderGmModelMetrics("history-gm-plan-model", planModel)}
                  {renderGmRawOutput("history-gm-plan-raw-output", gmTurn.planCall.model)}
                </div>
              ) : (
                <p className="tavola-muted" data-testid="history-gm-plan-call-none">
                  No story plan call for this turn.
                </p>
              )}
            </section>
            <section aria-labelledby="tavola-history-gm-check-decision-heading">
              <h5 id="tavola-history-gm-check-decision-heading">Check decision</h5>
              {gmTurn.checkDecision ? (
                <div data-testid="history-gm-check-decision">
                  <dl className="tavola-dl">
                    <div>
                      <dt>Status</dt>
                      <dd data-testid="history-gm-check-decision-status">
                        {checkDecisionStatusLabel(gmTurn.checkDecision.status)}
                      </dd>
                    </div>
                    {gmTurn.checkDecision.failureCode ? (
                      <div>
                        <dt>Failure code</dt>
                        <dd>{gmTurn.checkDecision.failureCode}</dd>
                      </div>
                    ) : null}
                  </dl>
                  {renderGmModelMetrics("history-gm-check-decision-model", checkDecisionModel)}
                  {renderGmRawOutput("history-gm-check-decision-raw-output", gmTurn.checkDecision.model)}
                </div>
              ) : (
                <p className="tavola-muted">No check decision for this turn.</p>
              )}
            </section>
            <section aria-labelledby="tavola-history-gm-records-heading">
              <h5 id="tavola-history-gm-records-heading">Records</h5>
              {gmTurn.records ? (
                <div data-testid="history-gm-records">
                  <dl className="tavola-dl">
                    <div>
                      <dt>Status</dt>
                      <dd data-testid="history-gm-records-status">
                        {recordsStatusLabel(gmTurn.records.status)}
                      </dd>
                    </div>
                    {gmTurn.records.failureCode ? (
                      <div>
                        <dt>Failure code</dt>
                        <dd>{gmTurn.records.failureCode}</dd>
                      </div>
                    ) : null}
                  </dl>
                  {renderGmModelMetrics("history-gm-records-model", recordsModel)}
                  {renderGmRawOutput("history-gm-records-raw-output", gmTurn.records.model)}
                </div>
              ) : (
                <p className="tavola-muted">No Records step for this turn.</p>
              )}
            </section>
          </section>
        ) : null}
      </div>
    );
  };

  if (showReadOnly) {
    return (
      <section
        className="tavola-section tavola-history"
        aria-labelledby="tavola-history-heading"
        data-testid="history-screen"
      >
        <h3 id="tavola-history-heading">History</h3>
        <div className="tavola-notice" data-testid="history-read-only">
          <p className="tavola-label">Read only</p>
          <p>This campaign uses a newer schema version. History is read only.</p>
        </div>
      </section>
    );
  }

  return (
    <section
      className="tavola-section tavola-history"
      aria-labelledby="tavola-history-heading"
      data-testid="history-screen"
    >
      <div className="tavola-header">
        <h3 id="tavola-history-heading">History</h3>
        <div className="tavola-actions">
          <button
            type="button"
            data-testid="history-refresh"
            disabled={historyLoading}
            onClick={() => setRefreshKey((value) => value + 1)}
          >
            Refresh
          </button>
        </div>
      </div>

      {history?.staleInflight ? (
        <p className="tavola-muted" data-testid="history-stale-inflight">
          A previous request was interrupted. The next head move clears it.
        </p>
      ) : null}

      {regenerateProgress}

      {regenerateOutcome ? (
        <div
          className="tavola-notice"
          data-testid="history-regenerate-outcome"
          data-reason={regenerateOutcome.reason}
        >
          <p className="tavola-label">{regenerateOutcome.title}</p>
          <p data-testid="history-regenerate-message">{clipText(regenerateOutcome.message)}</p>
          <div className="tavola-actions">
            {regenerateOutcome.unverified ? (
              <button
                type="button"
                className="tavola-primary"
                data-testid="history-regenerate-check-again"
                disabled={busy || connectionMissing}
                onClick={onCheckAgainRegenerate}
              >
                Check again
              </button>
            ) : regenerateOutcome.retryable && regenerateOutcome.targetTurnId ? (
              <button
                type="button"
                className="tavola-primary"
                data-testid="history-regenerate-retry"
                disabled={busy || connectionMissing}
                onClick={() => {
                  if (connectionMissing) return;
                  if (regenerateOutcome.targetTurnId) onRetryRegenerate(regenerateOutcome.targetTurnId);
                }}
              >
                Retry
              </button>
            ) : null}
          </div>
        </div>
      ) : null}

      {headMoveState.error ? (
        <ErrorBox
          title={headMoveState.title ?? "The head did not move"}
          error={clientError(headMoveState.error)}
          testId="history-head-error"
        />
      ) : null}

      {historyStatus === "loading" && !history ? <p data-testid="history-loading">Loading history.</p> : null}
      {historyStatus === "loading" && history ? (
        <p className="tavola-muted" data-testid="history-refreshing">
          Refreshing history.
        </p>
      ) : null}

      {historyStatus === "error" && historyError ? (
        <ErrorBox title="Could not load history" error={historyError} testId="history-load-error">
          <div className="tavola-actions">
            <button
              type="button"
              data-testid="history-load-retry"
              onClick={() => setRefreshKey((value) => value + 1)}
            >
              Retry
            </button>
          </div>
        </ErrorBox>
      ) : null}

      {history && historyStatus !== "error" ? (
        <>
          <section aria-labelledby="tavola-history-path-heading">
            <h4 id="tavola-history-path-heading">Current path</h4>
            {history.turnLost ? (
              <div className="tavola-notice" data-testid="history-turn-lost-notice">
                <p className="tavola-label">Turn lost</p>
                <p>One or more stored turns could not be loaded and are marked lost.</p>
              </div>
            ) : null}
            {history.path.length === 0 ? (
              <p className="tavola-muted" data-testid="history-path-empty">
                No committed turns are on the current path.
              </p>
            ) : (
              <ol className="tavola-list" data-testid="history-path">
                {history.path.map((node) => {
                  const isHead = node.turnId === history.headTurnId;
                  const isSelected = node.turnId === selectedTurnId;
                  return (
                    <li
                      key={node.turnId}
                      className={`tavola-row tavola-history-entry${isSelected ? " tavola-history-selected" : ""}`}
                    >
                      <button
                        type="button"
                        className="tavola-history-select"
                        data-testid={`history-entry-${node.turnId}`}
                        aria-pressed={isSelected}
                        aria-current={isHead ? "true" : undefined}
                        onClick={() => selectTurn(node.turnId)}
                      >
                        <span className="tavola-row-text">
                          <span className="tavola-label">
                            Story point {node.storyPoint} · {turnKindLabel(node.kind)}
                            {isHead ? " · Head" : ""}
                            {node.lost ? " · Lost" : ""}
                            {isSelected ? " · Selected" : ""}
                            {node.chapterEnd !== null && node.chapterEnd !== undefined
                              ? ` · Chapter ${node.chapterEnd} complete`
                              : ""}
                          </span>
                          <span className="tavola-muted">{node.recap}</span>
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ol>
            )}
          </section>

          <section aria-labelledby="tavola-history-selected-heading" data-testid="history-selected">
            <h4 id="tavola-history-selected-heading">Selected turn</h4>
            {!selectedTurnId || !selectedNode ? (
              <p className="tavola-muted">Select a turn from the path or another branch.</p>
            ) : (
              <>
                <p className="tavola-label">
                  Story point {selectedNode.storyPoint} · {turnKindLabel(selectedNode.kind)}
                  {selectedVersion ? ` · ${selectedVersion.label}` : ""}
                  {selectedNode.lost ? " · Lost" : ""}
                </p>
                {turnStatus === "loading" ? <p data-testid="history-turn-loading">Loading turn.</p> : null}
                {turnStatus === "lost" ? (
                  <div className="tavola-notice" data-testid="history-turn-lost">
                    <p className="tavola-label">Lost</p>
                    <p>This turn is marked lost. Its body is not loaded.</p>
                  </div>
                ) : null}
                {turnStatus === "missing" ? (
                  <div className="tavola-notice" data-testid="history-turn-missing">
                    <p className="tavola-label">Missing</p>
                    <p>This turn body is missing from storage.</p>
                  </div>
                ) : null}
                {turnStatus === "error" && turnError ? (
                  <ErrorBox title="Could not load the turn" error={turnError} testId="history-turn-error">
                    <div className="tavola-actions">
                      <button
                        type="button"
                        data-testid="history-turn-retry"
                        onClick={() => setTurnReloadKey((value) => value + 1)}
                      >
                        Retry
                      </button>
                    </div>
                  </ErrorBox>
                ) : null}
                {turn && turnStatus === "ready" && turn.id === selectedTurnId ? (
                  <>
                    {renderTurnBody(turn)}
                    <TurnNotesControl
                      key={turn.id}
                      campaignId={campaignId}
                      turnId={turn.id}
                      onAnnounce={onAnnounce}
                    />
                  </>
                ) : null}
              </>
            )}
          </section>

          {selectedNode ? (
            <section aria-labelledby="tavola-history-versions-heading" data-testid="history-versions">
              <h4 id="tavola-history-versions-heading">Versions</h4>
              {otherVersions.length === 0 ? (
                <p className="tavola-muted" data-testid="history-versions-empty">
                  No other versions are recorded.
                </p>
              ) : (
                <>
                  {selectedVersion ? (
                    <p className="tavola-label" data-testid="history-selected-version">
                      {selectedVersion.label}
                    </p>
                  ) : null}
                  <ul className="tavola-list">
                    {otherVersions.map((version) => {
                      const known = nodeById.get(version.turnId);
                      const canSwitch = canOfferPrevious;
                      return (
                        <li key={version.turnId} className="tavola-row">
                          <div className="tavola-row-text">
                            <span className="tavola-label" data-testid={`history-version-${version.turnId}`}>
                              {version.label}
                            </span>
                            {known ? (
                              <span className="tavola-muted">
                                Story point {known.storyPoint}: {known.recap}
                              </span>
                            ) : null}
                          </div>
                          {canSwitch ? (
                            <button
                              type="button"
                              data-testid="history-previous-version"
                              data-turn-id={version.turnId}
                              aria-label={`Previous version: ${version.label}`}
                              disabled={!canPrevious}
                              onClick={() =>
                                void runHeadMove(
                                  { mode: "version", turnId: version.turnId },
                                  `Switched to ${version.label.toLowerCase()}`,
                                )
                              }
                            >
                              Previous version
                            </button>
                          ) : !readOnly && known?.lost !== true ? (
                            <button
                              type="button"
                              data-testid="history-version-branch"
                              data-turn-id={version.turnId}
                              aria-label={`Branch to ${version.label.toLowerCase()}`}
                              disabled={!headMoveControlsAvailable}
                              onClick={() =>
                                void runHeadMove(
                                  { mode: "branch", turnId: version.turnId },
                                  `Switched to ${version.label.toLowerCase()}`,
                                )
                              }
                            >
                              Branch to this version
                            </button>
                          ) : null}
                        </li>
                      );
                    })}
                  </ul>
                </>
              )}
            </section>
          ) : null}

          {canShowRegenerate ? (
            <section
              aria-labelledby="tavola-history-regenerate-heading"
              data-testid="history-regenerate-section"
            >
              <h4 id="tavola-history-regenerate-heading">Regenerate</h4>
              <p className="tavola-muted">
                Create a new version of this turn from its parent. The stored check and world move stay the
                same.
              </p>
              {!regenerateConfirmOpen ? (
                <div className="tavola-actions">
                  <button
                    type="button"
                    data-testid="history-regenerate"
                    disabled={!canRegenerate}
                    onClick={() => {
                      if (connectionMissing) return;
                      setRegenerateConfirmOpen(true);
                    }}
                  >
                    Regenerate
                  </button>
                </div>
              ) : (
                <div className="tavola-notice" data-testid="history-regenerate-confirm-panel">
                  <p className="tavola-label">Regenerate story point {selectedNode?.storyPoint ?? ""}?</p>
                  <p>Later turns and corrections stay on the old branch in History.</p>
                  <div className="tavola-actions">
                    <button
                      type="button"
                      className="tavola-primary"
                      data-testid="history-regenerate-confirm"
                      disabled={!canRegenerate}
                      onClick={() => {
                        setRegenerateConfirmOpen(false);
                        if (connectionMissing) return;
                        if (selectedTurnId) onStartRegenerate(selectedTurnId);
                      }}
                    >
                      Regenerate
                    </button>
                    <button type="button" onClick={() => setRegenerateConfirmOpen(false)}>
                      Cancel
                    </button>
                  </div>
                </div>
              )}
            </section>
          ) : null}

          {canShowBranch ? (
            <div className="tavola-actions">
              <button
                type="button"
                data-testid="history-branch"
                disabled={!canBranch}
                onClick={() =>
                  selectedTurnId &&
                  void runHeadMove(
                    { mode: "branch", turnId: selectedTurnId },
                    `Branched to story point ${selectedNode?.storyPoint ?? ""}`,
                  )
                }
              >
                Branch from here
              </button>
            </div>
          ) : null}

          <section aria-labelledby="tavola-history-branches-heading" data-testid="history-branches">
            <h4 id="tavola-history-branches-heading">Other branches</h4>
            {history.branches.length === 0 ? (
              <p className="tavola-muted" data-testid="history-branches-empty">
                No other branches are stored.
              </p>
            ) : (
              <ul className="tavola-list">
                {history.branches.map((tip) => {
                  const isSelected = tip.turnId === selectedTurnId;
                  const tipBranch = branchAvailable({
                    turnId: tip.turnId,
                    headTurnId: effectiveHeadTurnId,
                    lost: tip.lost,
                    loadable: !tip.lost,
                    busy,
                  });
                  return (
                    <li key={tip.turnId} className="tavola-row">
                      <button
                        type="button"
                        className="tavola-history-select"
                        data-testid={`history-entry-${tip.turnId}`}
                        aria-pressed={isSelected}
                        onClick={() => selectTurn(tip.turnId)}
                      >
                        <span className="tavola-row-text">
                          <span className="tavola-label">
                            Story point {tip.storyPoint} · {turnKindLabel(tip.kind)}
                            {tip.lost ? " · Lost" : ""}
                            {isSelected ? " · Selected" : ""}
                          </span>
                          <span className="tavola-muted">{tip.recap}</span>
                        </span>
                      </button>
                      {!tip.lost ? (
                        <button
                          type="button"
                          data-testid={`history-branch-tip-${tip.turnId}`}
                          aria-label={`Branch from story point ${tip.storyPoint} (${turnKindLabel(tip.kind)})`}
                          disabled={!tipBranch || !headMoveControlsAvailable}
                          onClick={() =>
                            void runHeadMove(
                              { mode: "branch", turnId: tip.turnId },
                              `Branched to story point ${tip.storyPoint}`,
                            )
                          }
                        >
                          Branch from here
                        </button>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            )}
            {(history.branchesTruncated ?? 0) > 0 ? (
              <p className="tavola-muted" data-testid="history-branches-truncated">
                {history.branchesTruncated} more branches are not shown. Use save points to keep a branch
                reachable.
              </p>
            ) : null}
          </section>

          <section aria-labelledby="tavola-history-savepoints-heading" data-testid="history-savepoints">
            <h4 id="tavola-history-savepoints-heading">Save points</h4>
            {savePointFeedback.message ? (
              <p className="tavola-muted" data-testid="savepoint-message">
                {savePointFeedback.message}
              </p>
            ) : null}
            {savePointFeedback.error ? (
              <ErrorBox
                title="The save point was not saved"
                error={clientError(savePointFeedback.error)}
                testId="savepoint-error"
              />
            ) : null}
            {selectedNode ? (
              <form className="tavola-form" onSubmit={(event) => void submitAddSavePoint(event)}>
                <h5>Add save point for the selected turn</h5>
                <div className="tavola-field">
                  <label htmlFor="tavola-savepoint-add-name">Save point name</label>
                  <input
                    id="tavola-savepoint-add-name"
                    type="text"
                    data-testid="savepoint-add-name"
                    value={addName}
                    maxLength={80}
                    onChange={(event) => setAddName(event.target.value)}
                  />
                </div>
                <p className="tavola-muted">
                  1 to 80 characters after trimming. Saved points: {history.savePoints.length} of 100.
                </p>
                <div className="tavola-actions">
                  <button
                    type="submit"
                    className="tavola-primary"
                    data-testid="savepoint-add"
                    disabled={!canAddSavePoint || addBusy}
                  >
                    {addBusy ? "Saving..." : "Add save point"}
                  </button>
                </div>
              </form>
            ) : (
              <p className="tavola-muted" data-testid="savepoint-add-unavailable">
                Select a turn to add a save point.
              </p>
            )}

            {history.savePoints.length === 0 ? (
              <p className="tavola-muted" data-testid="savepoints-empty">
                No save points are recorded.
              </p>
            ) : (
              <ul className="tavola-card-list">
                {history.savePoints.map((savePoint) => {
                  const known = nodeById.get(savePoint.turnId);
                  const canLoad = savePointLoadAvailable({
                    busy: !headMoveControlsAvailable,
                    lost: savePoint.lost,
                    missing: savePoint.missing,
                  });
                  const isRenaming = renamingId === savePoint.id;
                  const isConfirmingRemove = confirmRemoveId === savePoint.id;
                  return (
                    <li className="tavola-card" key={savePoint.id} data-testid={`savepoint-${savePoint.id}`}>
                      <div className="tavola-row-text">
                        <strong>{savePoint.name}</strong>
                        {known ? (
                          <span className="tavola-muted">
                            Story point {known.storyPoint}: {known.recap}
                          </span>
                        ) : (
                          <span className="tavola-muted">Turn details are not on the current path.</span>
                        )}
                        <span className="tavola-actions">
                          {savePoint.lost ? (
                            <span className="tavola-label" data-testid={`savepoint-lost-${savePoint.id}`}>
                              Lost
                            </span>
                          ) : null}
                          {savePoint.missing ? (
                            <span className="tavola-label" data-testid={`savepoint-missing-${savePoint.id}`}>
                              Missing
                            </span>
                          ) : null}
                        </span>
                      </div>
                      <div className="tavola-actions">
                        <button
                          type="button"
                          data-testid={`savepoint-load-${savePoint.id}`}
                          aria-label={`Load save point ${savePoint.name}`}
                          disabled={!canLoad}
                          onClick={() =>
                            void runHeadMove(
                              { mode: "save_point", savePointId: savePoint.id },
                              `Loaded ${savePoint.name}`,
                            )
                          }
                        >
                          Load
                        </button>
                        <button
                          type="button"
                          data-testid={`savepoint-rename-${savePoint.id}`}
                          aria-label={`Rename save point ${savePoint.name}`}
                          disabled={renameBusy && isRenaming}
                          onClick={() => {
                            setRenamingId(savePoint.id);
                            setRenameName(savePoint.name);
                            setSavePointFeedback(EMPTY_SAVE_POINT_FEEDBACK);
                          }}
                        >
                          Rename
                        </button>
                        <button
                          type="button"
                          data-testid={`savepoint-remove-${savePoint.id}`}
                          aria-label={`Remove save point ${savePoint.name}`}
                          disabled={removeBusy}
                          onClick={() => {
                            setConfirmRemoveId(savePoint.id);
                            setSavePointFeedback(EMPTY_SAVE_POINT_FEEDBACK);
                          }}
                        >
                          Remove
                        </button>
                      </div>
                      {isRenaming ? (
                        <form
                          className="tavola-form"
                          onSubmit={(event) => void submitRename(event, savePoint)}
                        >
                          <div className="tavola-field">
                            <label htmlFor={`tavola-savepoint-rename-${savePoint.id}`}>
                              New name for {savePoint.name}
                            </label>
                            <input
                              id={`tavola-savepoint-rename-${savePoint.id}`}
                              type="text"
                              data-testid={`savepoint-rename-input-${savePoint.id}`}
                              value={renameName}
                              maxLength={80}
                              onChange={(event) => setRenameName(event.target.value)}
                            />
                          </div>
                          <div className="tavola-actions">
                            <button
                              type="submit"
                              className="tavola-primary"
                              data-testid={`savepoint-rename-save-${savePoint.id}`}
                              disabled={renameBusy}
                            >
                              {renameBusy ? "Saving..." : "Save name"}
                            </button>
                            <button
                              type="button"
                              disabled={renameBusy}
                              onClick={() => {
                                setRenamingId(null);
                                setRenameName("");
                              }}
                            >
                              Cancel
                            </button>
                          </div>
                        </form>
                      ) : null}
                      {isConfirmingRemove ? (
                        <div
                          className="tavola-notice"
                          data-testid={`savepoint-remove-confirm-${savePoint.id}`}
                        >
                          <p className="tavola-label">Remove save point?</p>
                          <p>Remove “{savePoint.name}” from this campaign? Stored turns stay.</p>
                          <div className="tavola-actions">
                            <button
                              type="button"
                              className="tavola-primary"
                              data-testid={`savepoint-remove-confirm-button-${savePoint.id}`}
                              disabled={removeBusy}
                              onClick={() => void submitRemove(savePoint)}
                            >
                              {removeBusy ? "Removing..." : "Confirm remove"}
                            </button>
                            <button
                              type="button"
                              disabled={removeBusy}
                              onClick={() => setConfirmRemoveId(null)}
                            >
                              Cancel
                            </button>
                          </div>
                        </div>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </>
      ) : null}
    </section>
  );
}
