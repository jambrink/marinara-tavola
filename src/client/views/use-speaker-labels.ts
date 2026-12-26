import { useEffect, useMemo, useRef, useState } from "react";
import {
  correctTurnSpeakerLabel,
  ensureTurnSpeakerLabels,
  getTurnSpeakerLabels,
  toMappedError,
  type PublicSpeakerLabelView,
  type SpeakerLabelsResponse,
} from "../api.ts";
import {
  NO_SPEAKER_CORRECTION,
  reduceSpeakerCorrectionResponse,
  reduceSpeakerLabelsResponse,
  speakerCorrectionStarted,
  speakerCorrectionChoices,
  speakerLabelOffersRetry,
  speakerLabelStatusNote,
  speakerQuoteDisplays,
  type PublicSpeakerLabelStatus,
  type SpeakerCorrectionChoice,
  type SpeakerCorrectionState,
  type SpeakerQuoteDisplay,
} from "../pure.ts";
import { handleSpeakerCorrectionSettlement, SpeakerCorrectionCoordinator } from "../speaker-corrections.ts";
import { SpeakerPoller } from "../speaker-poller.ts";

// Minimal structural Turn input. Both the Play head Turn and the History
// selected Turn satisfy it, and the hook never reads GM-only fields.
export interface SpeakerLabelsTurnInput {
  id: string;
  prose: string;
  stateAfter: {
    npcs: readonly { id: string; name: string; knownToPlayer: boolean; status: string }[];
    scene: { presentIds: readonly string[] };
  };
}

export interface SpeakerLabelsController {
  // Label view for the currently displayed Turn, or null when labels do not
  // apply (Off, inactive tab, no Turn, no prose, or nothing loaded yet).
  view: PublicSpeakerLabelView | null;
  turnId: string | null;
  // Ready quote rows with their display text, in q order.
  quotes: SpeakerQuoteDisplay[];
  // Correction choices for the displayed Turn. Empty unless labels are ready.
  choices: SpeakerCorrectionChoice[];
  // Bounded note beside the prose, or null for plain prose.
  note: string | null;
  offersRetry: boolean;
  offersCheckAgain: boolean;
  correction: SpeakerCorrectionState;
  correct: (q: number, speaker: string) => void;
  checkAgain: () => void;
  retry: () => void;
}

// Shared speaker-label controller for Play and History. The hook is called
// unconditionally with active and turn inputs; it no-ops and cleans up all
// timers and fetches when the inputs do not apply. It ensures once per
// displayed prose Turn per mount and connection epoch, polls a pending status
// once per second inside a bounded 30-second window with an independent
// deadline that aborts a stuck status read, never starts model work from a
// poll tick, ignores stale Turn responses, runs corrections per quote so
// different quotes save concurrently, and treats an Off correction response
// as not saved.
export function useSpeakerLabels(options: {
  campaignId: string;
  turn: SpeakerLabelsTurnInput | null;
  speakerConnectionId: string | null;
  active: boolean;
  onAnnounce: (message: string) => void;
}): SpeakerLabelsController {
  const { campaignId, turn, speakerConnectionId, active, onAnnounce } = options;
  const turnId = turn?.id ?? null;
  const prose = turn?.prose ?? "";
  const enabled = active && speakerConnectionId !== null && turnId !== null && prose.length > 0;
  // The connection epoch: a Turn or connection change starts a fresh ensure.
  const epochKey = `${campaignId}${turnId ?? ""}${speakerConnectionId ?? ""}`;

  const [state, setState] = useState<{ key: string; view: PublicSpeakerLabelView | null }>({
    key: "",
    view: null,
  });
  const [timedOut, setTimedOut] = useState(false);
  const [correction, setCorrection] = useState<SpeakerCorrectionState>(NO_SPEAKER_CORRECTION);

  // Always-current inputs for stale-response guards inside async callbacks.
  const currentRef = useRef({ key: epochKey, turnId, enabled, campaignId });
  currentRef.current = { key: epochKey, turnId, enabled, campaignId };

  const pollerRef = useRef<SpeakerPoller | null>(null);
  const actionControllerRef = useRef<AbortController | null>(null);
  const announceRef = useRef(onAnnounce);
  announceRef.current = onAnnounce;
  const correctionsRef = useRef<SpeakerCorrectionCoordinator | null>(null);

  // Applies a response only when it names the currently displayed Turn in the
  // current epoch. Stale responses leave the state untouched.
  const applyResponse = (response: SpeakerLabelsResponse) => {
    setState((previous) => {
      const current = currentRef.current;
      const base = {
        turnId: previous.key === current.key ? current.turnId : null,
        labels: previous.key === current.key ? previous.view : null,
      };
      const next = reduceSpeakerLabelsResponse(base, response);
      if (next.labels === base.labels) return previous;
      return { key: current.key, view: next.labels };
    });
  };

  // Applies a settled correction response through the targeted-quote reducer,
  // so an older whole-view response that arrives after a newer one cannot
  // revert another quote's newer label. The read-modify-write runs inside the
  // state updater, which always sees the latest displayed view.
  const applyCorrectionView = (response: SpeakerLabelsResponse, q: number) => {
    setState((previous) => {
      const current = currentRef.current;
      if (previous.key !== current.key) return previous;
      const next = reduceSpeakerCorrectionResponse(previous.view, response, q);
      if (next === previous.view) return previous;
      return { key: current.key, view: next };
    });
  };

  if (correctionsRef.current === null) {
    correctionsRef.current = new SpeakerCorrectionCoordinator({
      send: (targetCampaignId, targetTurnId, q, speaker, signal) =>
        correctTurnSpeakerLabel(targetCampaignId, targetTurnId, { q, speaker }, signal),
      toMessage: (error) => toMappedError(error).message,
      onSettled: (targetCampaignId, targetTurnId, q, settlement) =>
        handleSpeakerCorrectionSettlement(
          {
            isCurrent: (campaignId, turnId) => {
              const current = currentRef.current;
              return current.enabled && current.campaignId === campaignId && current.turnId === turnId;
            },
            applyView: applyCorrectionView,
            setCorrection,
            announce: (message) => announceRef.current(message),
          },
          targetCampaignId,
          targetTurnId,
          q,
          settlement,
        ),
    });
  }

  const stopPoll = () => {
    pollerRef.current?.stop();
    pollerRef.current = null;
  };

  // Starts the bounded status poll for the current epoch. The poller holds an
  // independent deadline, so a status read that never resolves still ends at
  // the window bound and offers Check again.
  const startPoll = (key: string) => {
    stopPoll();
    const current = currentRef.current;
    if (current.key !== key || !current.enabled || current.turnId === null) return;
    const targetCampaignId = current.campaignId;
    const targetTurnId = current.turnId;
    setTimedOut(false);
    const poller = new SpeakerPoller({
      getStatus: (signal) => getTurnSpeakerLabels(targetCampaignId, targetTurnId, signal),
      onResponse: (response) => {
        if (currentRef.current.key !== key) return;
        applyResponse(response);
      },
      onRecovery: () => {
        if (currentRef.current.key !== key || !currentRef.current.enabled) return;
        setTimedOut(true);
      },
    });
    pollerRef.current = poller;
    poller.start();
  };

  // Ensure once per displayed prose Turn per mount and connection epoch.
  // Off, an inactive tab, and teardown abort all timers and fetches and never
  // call ensure.
  useEffect(() => {
    if (!enabled || turnId === null) {
      stopPoll();
      setTimedOut(false);
      return;
    }
    const key = epochKey;
    const controller = new AbortController();
    setTimedOut(false);
    setCorrection(NO_SPEAKER_CORRECTION);
    ensureTurnSpeakerLabels(campaignId, turnId, {}, controller.signal)
      .then((response) => {
        if (controller.signal.aborted || currentRef.current.key !== key) return;
        applyResponse(response);
        if (response.labels.status === "pending") startPoll(key);
      })
      .catch(() => {
        // A failed ensure degrades to plain prose. A later display can try
        // again; nothing queues.
      });
    return () => {
      controller.abort();
      stopPoll();
      actionControllerRef.current?.abort();
      actionControllerRef.current = null;
      correctionsRef.current?.abortAll();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [epochKey, enabled, campaignId, turnId]);

  // Abort any in-flight action on unmount.
  useEffect(() => {
    return () => {
      actionControllerRef.current?.abort();
      correctionsRef.current?.abortAll();
      stopPoll();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const view = enabled && state.key === epochKey ? state.view : null;

  const quotes = useMemo(() => speakerQuoteDisplays(view, turn?.stateAfter.npcs ?? []), [view, turn]);
  const choices = useMemo(() => {
    if (view === null || view.status !== "ready" || turn === null) return [];
    return speakerCorrectionChoices(turn.prose, turn.stateAfter);
  }, [view, turn]);

  // Corrections run per quote: different quotes save concurrently and merge
  // on the server, and only the targeted quote waits while its own request is
  // in flight.
  const correct = (q: number, speaker: string) => {
    const current = currentRef.current;
    if (!current.enabled || current.turnId === null) return;
    const started = correctionsRef.current?.correct(current.campaignId, current.turnId, q, speaker) ?? false;
    if (!started) return;
    setCorrection((previous) => speakerCorrectionStarted(previous, q));
  };

  // Check again reads status once without starting model work.
  const checkAgain = () => {
    const current = currentRef.current;
    if (!current.enabled || current.turnId === null) return;
    const key = current.key;
    const targetTurnId = current.turnId;
    const controller = new AbortController();
    actionControllerRef.current = controller;
    getTurnSpeakerLabels(current.campaignId, targetTurnId, controller.signal)
      .then((response) => {
        if (controller.signal.aborted || currentRef.current.key !== key) return;
        actionControllerRef.current = null;
        applyResponse(response);
        if (response.labels.status === "pending") setTimedOut(true);
        else setTimedOut(false);
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        actionControllerRef.current = null;
      });
  };

  // Retry speaker labels starts one explicit attempt with the current
  // connection. A fresh poll window begins when the attempt reports pending.
  const retry = () => {
    const current = currentRef.current;
    if (!current.enabled || current.turnId === null) return;
    const key = current.key;
    const targetTurnId = current.turnId;
    const controller = new AbortController();
    actionControllerRef.current = controller;
    setTimedOut(false);
    ensureTurnSpeakerLabels(current.campaignId, targetTurnId, { retry: true }, controller.signal)
      .then((response) => {
        if (controller.signal.aborted || currentRef.current.key !== key) return;
        actionControllerRef.current = null;
        applyResponse(response);
        if (response.labels.status === "pending") startPoll(key);
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        actionControllerRef.current = null;
      });
  };

  const status: PublicSpeakerLabelStatus | null = view?.status ?? null;
  return {
    view,
    turnId: enabled ? turnId : null,
    quotes,
    choices,
    note: speakerLabelStatusNote(view),
    offersRetry: speakerLabelOffersRetry(view),
    offersCheckAgain: timedOut && status === "pending",
    correction,
    correct,
    checkAgain,
    retry,
  };
}
