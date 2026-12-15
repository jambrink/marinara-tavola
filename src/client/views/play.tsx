import { useCallback, useEffect, useState } from "react";
import {
  cancelJob,
  getCampaign,
  getJob,
  startOpening,
  toMappedError,
  type CampaignDetailResponse,
  type OpeningJobView,
} from "../api.ts";
import { readSessionValue, writeSessionValue } from "../storage.ts";
import {
  campaignStateLabel,
  clipText,
  clientError,
  decideJobGone,
  decideOpeningEntry,
  decideOpeningStartError,
  decideOpeningStartPayload,
  elapsedMsForJob,
  formatElapsedTime,
  generateRequestId,
  isActiveJobStatus,
  isEmptyOpeningState,
  nextPollDelayMs,
  openingStorageKey,
  parseStoredOpeningState,
  serializeOpeningState,
  type MappedError,
  type OpeningStartDecision,
} from "../pure.ts";
import { ErrorBox } from "./shared.tsx";

const BEAT_KIND_LABELS: Record<string, string> = {
  narration: "Narration",
  dialogue: "Dialogue",
  thought: "Thought",
  whisper: "Whisper",
};

const CHOICE_KIND_LABELS: Record<string, string> = {
  say: "Say",
  do: "Do",
  try: "Try",
};

interface PlayOutcome {
  reason: string;
  title: string;
  message: string;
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

function outcomeForStartError(error: MappedError): PlayOutcome {
  if (error.kind === "connection_unavailable" || error.code === "connection_missing") {
    return {
      reason: error.code ?? "connection_unavailable",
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

export function PlayView({
  campaignId,
  onBack,
  onOpenSetup,
  onAnnounce,
}: {
  campaignId: string;
  onBack: () => void;
  onOpenSetup: (campaignId: string) => void;
  onAnnounce: (message: string) => void;
}) {
  const [detail, setDetail] = useState<CampaignDetailResponse | null>(null);
  const [detailStatus, setDetailStatus] = useState<"loading" | "ready" | "error">("loading");
  const [loadError, setLoadError] = useState<MappedError | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [activeJobId, setActiveJobId] = useState<string | null>(null);
  const [job, setJob] = useState<OpeningJobView | null>(null);
  const [jobSyncedAt, setJobSyncedAt] = useState<number>(() => Date.now());
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [pollError, setPollError] = useState<MappedError | null>(null);
  const [outcome, setOutcome] = useState<PlayOutcome | null>(null);
  const [checking, setChecking] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [pollAttempt, setPollAttempt] = useState(0);

  const refreshDetail = useCallback(async (): Promise<CampaignDetailResponse | null> => {
    try {
      const response = await getCampaign(campaignId);
      setDetail(response);
      setDetailStatus("ready");
      setLoadError(null);
      return response;
    } catch (error: unknown) {
      setLoadError(toMappedError(error));
      setDetailStatus("error");
      return null;
    }
  }, [campaignId]);

  const applyDecision = useCallback(
    async (decision: OpeningStartDecision, requestId: string | null, targetCampaignId: string) => {
      setChecking(false);
      if (decision.action === "poll") {
        writeOpening(targetCampaignId, {
          requestId: decision.requestId ?? requestId,
          jobId: decision.jobId,
        });
        setActiveJobId(decision.jobId);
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
        clearOpening(targetCampaignId);
        setActiveJobId(null);
        setJob(null);
        setPollError(null);
        setOutcome({
          reason: decision.status,
          title: decision.status === "cancelled" ? "The opening was cancelled" : "The opening failed",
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
        writeOpening(targetCampaignId, { requestId: null, jobId: decision.jobId });
        setActiveJobId(decision.jobId);
        setJob(null);
        setOutcome(null);
        setPollError(null);
        setDetailStatus("ready");
        onAnnounce("Opening in progress.");
        return;
      }
      if (decision.action === "not_draft") {
        clearOpening(targetCampaignId);
        setActiveJobId(null);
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
      setJob(null);
      setPollError(null);
      setOutcome(outcomeForStartError(decision.error));
      onAnnounce(`The opening did not start. ${clipText(decision.error.message)}`);
    },
    [refreshDetail, onAnnounce],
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

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    setDetailStatus("loading");
    setLoadError(null);
    setOutcome(null);
    setPollError(null);
    setActiveJobId(null);
    setJob(null);
    setChecking(false);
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
          return;
        }
        if (decision.action === "read_only") {
          setDetailStatus("ready");
          return;
        }
        if (decision.action === "poll") {
          setDetailStatus("ready");
          void applyDecision(
            { action: "poll", jobId: decision.jobId, requestId: decision.requestId ?? stored.requestId },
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
  }, [campaignId, reloadKey, applyDecision, replayStoredOpening]);

  useEffect(() => {
    if (!activeJobId) return;
    let cancelled = false;
    let inFlight = false;
    let timer: number | null = null;
    let controller: AbortController | null = null;
    let consecutiveErrors = 0;
    let lastStatus: string | null = null;

    const clearTimer = () => {
      if (timer !== null) {
        window.clearTimeout(timer);
        timer = null;
      }
    };

    const schedule = () => {
      if (cancelled || timer !== null) return;
      const delay = nextPollDelayMs(document.visibilityState === "visible", lastStatus, consecutiveErrors);
      if (delay === null) return;
      timer = window.setTimeout(() => {
        timer = null;
        void poll();
      }, delay);
    };

    const handleJobGone = async () => {
      const fresh = await refreshDetail();
      if (cancelled || !fresh) return;
      const gone = decideJobGone({
        headTurnId: fresh.progress?.headTurnId ?? null,
        hasHeadTurn: fresh.headTurn !== null,
        inflightJobId: fresh.progress?.inflightJobId ?? null,
      });
      if (gone.action === "show_turn") {
        clearOpening(campaignId);
        setActiveJobId(null);
        setJob(null);
        setPollError(null);
        setOutcome(null);
        setDetailStatus("ready");
        onAnnounce("Opening finished.");
        return;
      }
      if (gone.action === "rejoin") {
        writeOpening(campaignId, { requestId: null, jobId: gone.jobId });
        setActiveJobId(gone.jobId);
        setJob(null);
        setOutcome(null);
        setPollError(null);
        setDetailStatus("ready");
        onAnnounce("Opening in progress.");
        return;
      }
      clearOpening(campaignId);
      setActiveJobId(null);
      setJob(null);
      setPollError(null);
      setOutcome({
        reason: "interrupted",
        title: "The opening was interrupted",
        message: "The opening job was lost. Start a new opening.",
      });
      onAnnounce("The opening was interrupted. Start a new opening.");
    };

    const handleOtherJob = () => {
      setActiveJobId(null);
      setJob(null);
      setPollError(null);
      setOutcome({
        reason: "busy",
        title: "Another job is using this campaign",
        message: "Wait until the other job finishes, then try again.",
      });
      onAnnounce("Another job is using this campaign.");
    };

    const poll = async () => {
      if (cancelled || inFlight || document.visibilityState === "hidden") return;
      inFlight = true;
      controller = new AbortController();
      try {
        const view = await getJob(activeJobId, controller.signal);
        if (cancelled) return;
        consecutiveErrors = 0;
        lastStatus = view.status;
        setPollError(null);
        setJob(view);
        const synced = Date.now();
        setJobSyncedAt(synced);
        setNowMs(synced);
        if (view.kind !== "opening") {
          handleOtherJob();
          return;
        }
        if (view.requestId && isActiveJobStatus(view.status)) {
          writeOpening(campaignId, { requestId: view.requestId, jobId: view.jobId });
        }
        if (view.status === "committed") {
          await applyDecision({ action: "committed", turnId: view.turnId ?? "" }, view.requestId, campaignId);
          return;
        }
        if (view.status === "failed" || view.status === "cancelled") {
          await applyDecision(
            {
              action: "terminal",
              status: view.status,
              message:
                view.error?.message ??
                (view.status === "cancelled" ? "The opening was cancelled." : "The opening failed."),
            },
            view.requestId,
            campaignId,
          );
          return;
        }
        if (!isActiveJobStatus(view.status)) {
          handleOtherJob();
          return;
        }
        schedule();
      } catch (error: unknown) {
        if (cancelled || controller.signal.aborted) return;
        const mapped = toMappedError(error);
        if (mapped.kind === "not_found") {
          await handleJobGone();
          return;
        }
        setPollError(mapped);
        if (mapped.kind === "auth") {
          onAnnounce(`Could not get the opening status. ${clipText(mapped.message)}`);
          return;
        }
        consecutiveErrors += 1;
        onAnnounce(`Could not get the opening status. ${clipText(mapped.message)}`);
        schedule();
      } finally {
        inFlight = false;
      }
    };

    const onVisibility = () => {
      if (cancelled) return;
      if (document.visibilityState === "visible") {
        clearTimer();
        void poll();
      } else {
        clearTimer();
      }
    };

    document.addEventListener("visibilitychange", onVisibility);
    void poll();
    return () => {
      cancelled = true;
      clearTimer();
      controller?.abort();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [activeJobId, campaignId, pollAttempt, applyDecision, replayStoredOpening, refreshDetail, onAnnounce]);

  const jobActive = job !== null && isActiveJobStatus(job.status);
  useEffect(() => {
    if (!jobActive || !job) return;
    setNowMs(Date.now());
    const interval = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(interval);
  }, [jobActive, job?.jobId]);

  const cancelRunning = async () => {
    if (!job || job.status !== "running" || cancelling) return;
    setCancelling(true);
    setPollError(null);
    try {
      const view = await cancelJob(job.jobId);
      const synced = Date.now();
      setJob(view);
      setJobSyncedAt(synced);
      setNowMs(synced);
      if (view.status === "cancelled" || view.status === "failed") {
        await applyDecision(
          {
            action: "terminal",
            status: view.status,
            message:
              view.error?.message ??
              (view.status === "cancelled" ? "The opening was cancelled." : "The opening failed."),
          },
          view.requestId,
          campaignId,
        );
      } else if (view.status === "committed") {
        await applyDecision({ action: "committed", turnId: view.turnId ?? "" }, view.requestId, campaignId);
      } else {
        setPollAttempt((value) => value + 1);
      }
    } catch (error: unknown) {
      const mapped = toMappedError(error);
      setPollError(mapped);
      onAnnounce(`Could not cancel the opening. ${clipText(mapped.message)}`);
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

  const elapsedMs = job ? elapsedMsForJob(job, nowMs, jobSyncedAt) : 0;
  const turn = detail?.headTurn ?? null;
  const turnLost = detail?.progress?.turnLost ?? null;
  const headMissingActive = detail?.state === "active" && detail.headTurn === null;
  const openingActive = activeJobId !== null || (job !== null && isActiveJobStatus(job.status));

  return (
    <section className="tavola-section" aria-labelledby="tavola-play-heading" data-testid="play-screen">
      <div className="tavola-actions">
        <button type="button" data-testid="play-back" onClick={onBack}>
          Back to Campaigns
        </button>
      </div>
      <h2 id="tavola-play-heading" data-testid="play-heading">
        Opening
      </h2>
      {detail?.campaign ? <p className="tavola-muted">{detail.campaign.title}</p> : null}

      {detailStatus === "loading" ? <p>Loading campaign.</p> : null}
      {checking ? <p data-testid="play-checking">Checking the opening.</p> : null}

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
              <p>The stored opening turn could not be loaded. It is marked as lost.</p>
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
                <button
                  type="button"
                  className="tavola-primary"
                  data-testid="play-retry"
                  onClick={() => void retryOpening()}
                  disabled={retrying}
                >
                  {retrying ? "Retrying..." : "Retry"}
                </button>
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
              {job?.status === "committing" ? (
                <>
                  <p className="tavola-label" data-testid="play-finishing">
                    Finishing
                  </p>
                  <p>
                    Elapsed time: <span data-testid="play-elapsed">{formatElapsedTime(elapsedMs)}</span>
                  </p>
                </>
              ) : (
                <>
                  <p className="tavola-label">Opening in progress</p>
                  {job ? (
                    <p>
                      Elapsed time: <span data-testid="play-elapsed">{formatElapsedTime(elapsedMs)}</span>
                    </p>
                  ) : (
                    <p data-testid="play-starting">Starting the opening.</p>
                  )}
                  {job?.status === "running" ? (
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
                </>
              )}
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
          ) : detail.state === "invalid" || detail.state === "unsupported" ? (
            <div className="tavola-notice" data-testid="play-read-only">
              <p className="tavola-label">{campaignStateLabel(detail.state)}</p>
              <p>Tavola cannot play this campaign.</p>
            </div>
          ) : turn ? (
            <div className="tavola-stack" data-testid="play-turn">
              <section aria-labelledby="tavola-beats-heading">
                <h3 id="tavola-beats-heading">Beats</h3>
                <ol className="tavola-beats" data-testid="beats">
                  {turn.beats.map((beat, index) => (
                    <li key={index}>
                      <span className="tavola-label">
                        {BEAT_KIND_LABELS[beat.kind] ?? beat.kind}
                        {beat.speaker ? `: ${beat.speaker}` : ""}
                        {beat.expression ? ` (${beat.expression})` : ""}
                      </span>
                      <p>{beat.text}</p>
                    </li>
                  ))}
                </ol>
              </section>
              <section aria-labelledby="tavola-recap-heading">
                <h3 id="tavola-recap-heading">Recap</h3>
                <p data-testid="play-recap">{turn.recap}</p>
              </section>
              <section aria-labelledby="tavola-choices-heading">
                <h3 id="tavola-choices-heading">Choices</h3>
                {turn.choices.length > 0 ? (
                  <ul className="tavola-choice-list" data-testid="choices">
                    {turn.choices.map((choice, index) => (
                      <li key={index}>
                        <span className="tavola-label">{CHOICE_KIND_LABELS[choice.kind] ?? choice.kind}</span>{" "}
                        {choice.text}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="tavola-muted" data-testid="choices">
                    No choices were offered.
                  </p>
                )}
              </section>
              {turn.notices.length > 0 ? (
                <section aria-labelledby="tavola-turn-notices-heading">
                  <h3 id="tavola-turn-notices-heading">Notices</h3>
                  <ul className="tavola-notice-list" data-testid="notices">
                    {turn.notices.map((notice, index) => (
                      <li key={`${notice.code}:${notice.path}:${index}`} data-testid="notice">
                        {notice.message}
                      </li>
                    ))}
                  </ul>
                </section>
              ) : null}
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
