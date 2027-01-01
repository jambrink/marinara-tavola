import { useEffect, useRef, useState } from "react";
import { ART_REQUEST_COST_COPY, type ArtAssignmentTarget } from "../../core/art.ts";
import { personPaintPlan } from "../../core/art-generation.ts";
import type { TavolaPortraitMode } from "../../core/settings.ts";
import type { ArtJobStart } from "../api.ts";
import {
  assignCampaignArt,
  commitArtJob,
  getCampaignArtPool,
  getTavolaSettings,
  heartbeatArtJob,
  reserveArtJob,
  toMappedError,
  type ArtCommitResult,
  type ArtPoolAsset,
} from "../api.ts";
import { readHostUiStore } from "../props.ts";
import { ModalSurface } from "../ui/modal-surface.tsx";
import { engineImageGateway } from "./engine-image.ts";
import {
  PLACE_PAINT_PLAN,
  personPaintCostCopy,
  personPaintErrorDisplay,
  personPaintStartAllowed,
  readPortraitMode,
  runPaintPlan,
  runPersonPainting,
  type PaintPlanStep,
  type PaintReserveOptions,
  type PaintRunDeps,
  type PaintRunResult,
  type PersonPaintErrorDisplay,
  type PortraitModeGate,
} from "./person-paint-run.ts";
import {
  backgroundHeartbeatFailureMessage,
  commitFailureCanRetry,
  commitReservedPaintingWithRecovery,
  conflictRevision,
  isRevisionConflict,
  paintCloseDecision,
  type PaintPhase,
} from "./paint-flow.ts";

export type PaintDialogTarget =
  | {
      kind: "place";
      turnId: string;
      location: string;
      placeKey: string;
      hasCurrent: boolean;
    }
  | {
      kind: "person";
      turnId: string;
      personId: string;
      label: string;
    };

type FailureStep =
  "reservation" | "preview" | "generation" | "compatibility" | "commit" | "commit_invalid" | null;

function assignmentFor(target: PaintDialogTarget): ArtAssignmentTarget {
  return target.kind === "place"
    ? { kind: "place", placeKey: target.placeKey }
    : { kind: "person", id: target.personId };
}

function errorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim())
    return error.message.replace(/\s+/gu, " ").trim().slice(0, 500);
  if (typeof error === "string" && error.trim()) return error.replace(/\s+/gu, " ").trim().slice(0, 500);
  const mapped = toMappedError(error);
  return mapped.message || fallback;
}

export function PaintDialog({
  campaignId,
  target,
  revision,
  imageConnectionId,
  artEnabled,
  isTop,
  onClose,
  onRefresh,
  onCommitted,
  controllerReview = null,
}: {
  campaignId: string;
  target: PaintDialogTarget;
  revision: number;
  imageConnectionId: string | null;
  artEnabled: boolean;
  isTop: boolean;
  onClose: () => void;
  onRefresh: () => Promise<number | null>;
  onCommitted: (result: ArtCommitResult, meta: { usedFallback: boolean }) => Promise<void>;
  // Controller-owned review mode (automatic painting): the dialog opens
  // directly at the review step with the controller's exact job, prompt, and
  // negative prompt. It never reserves, previews, or generates on its own;
  // Confirm and Decline call the exact controller hold, and closing declines.
  controllerReview?: {
    prompt: string;
    negativePrompt: string;
    portraitsMode: TavolaPortraitMode;
    onConfirm: () => void;
    onDecline: () => void;
  } | null;
}) {
  const reviewMode = controllerReview;
  const [phase, setPhase] = useState<PaintPhase>(reviewMode ? "review" : "idle");
  const [job, setJob] = useState<ArtJobStart | null>(null);
  const [reviewPrompt, setReviewPrompt] = useState<string | null>(reviewMode ? reviewMode.prompt : null);
  const [reviewNegativePrompt, setReviewNegativePrompt] = useState(
    reviewMode ? reviewMode.negativePrompt : "",
  );
  const [pendingImage, setPendingImage] = useState<string | null>(null);
  const [failureStep, setFailureStep] = useState<FailureStep>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [personErrorDisplay, setPersonErrorDisplay] = useState<PersonPaintErrorDisplay | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pool, setPool] = useState<ArtPoolAsset[]>([]);
  const [poolLoading, setPoolLoading] = useState(target.kind === "place");
  const [poolError, setPoolError] = useState<string | null>(null);
  // The Tavola-wide Portraits setting, loaded for person targets only. Places
  // always paint one image. Person painting fails closed: until the read
  // settles — and on failure — no reservation, preview, or paid call can start
  // and the one-image cost is never shown as confirmed.
  const [portraitGate, setPortraitGate] = useState<PortraitModeGate>(
    reviewMode
      ? { status: "ready", mode: reviewMode.portraitsMode }
      : target.kind === "person"
        ? { status: "loading" }
        : { status: "ready", mode: "one" },
  );
  const [settingsRetryKey, setSettingsRetryKey] = useState(0);
  const portraitMode = portraitGate.status === "ready" ? portraitGate.mode : null;
  const [reviewBeforeSend, setReviewBeforeSend] = useState(() => {
    const store = readHostUiStore();
    return store ? store.readReviewImagePromptsBeforeSend() : false;
  });
  const activeRef = useRef(true);
  const busyRef = useRef(false);
  const phaseRef = useRef<PaintPhase>("idle");
  const pendingImageRef = useRef<string | null>(null);
  const usedFallbackRef = useRef(false);
  const jobRef = useRef<ArtJobStart | null>(null);
  const backgroundHeartbeatFailureRef = useRef<string | null>(null);
  const portraitModeRef = useRef<TavolaPortraitMode | null>(portraitMode);
  const stepIndexRef = useRef(0);
  const headAssetIdRef = useRef<string | null>(null);
  const reviewGateRef = useRef<((confirmed: boolean) => void) | null>(null);
  const reviewRef = useRef(reviewBeforeSend);
  reviewRef.current = reviewBeforeSend;
  portraitModeRef.current = portraitMode;

  const updatePhase = (next: PaintPhase) => {
    phaseRef.current = next;
    setPhase(next);
  };
  const rememberJob = (next: ArtJobStart | null) => {
    jobRef.current = next;
    setJob(next);
  };
  const clearPendingImage = () => {
    pendingImageRef.current = null;
    setPendingImage(null);
  };
  const invalidateReservation = () => {
    backgroundHeartbeatFailureRef.current = null;
    rememberJob(null);
    clearPendingImage();
    // Release a pending review gate so an invalidated run stops instead of
    // hanging on a confirmation that can no longer be honored.
    reviewGateRef.current?.(false);
    reviewGateRef.current = null;
  };

  const requestClose = () => {
    // Controller-owned review: closing declines the exact controller hold; the
    // parent unmounts the dialog. No paid call can follow a decline.
    if (reviewMode) {
      reviewMode.onDecline();
      return;
    }
    const decision = paintCloseDecision(phase, pendingImageRef.current !== null);
    if (decision === "close") {
      onClose();
      return;
    }
    setConfirmDiscard(true);
  };

  useEffect(() => {
    if (!artEnabled) requestClose();
  }, [artEnabled, phase]);

  useEffect(() => {
    activeRef.current = true;
    return () => {
      activeRef.current = false;
      busyRef.current = false;
      jobRef.current = null;
      // Release a pending review gate so the orchestration never hangs on a
      // closed dialog; the stale guards then stop the run.
      reviewGateRef.current?.(false);
      reviewGateRef.current = null;
    };
  }, []);

  // Person painting follows the Tavola-wide Portraits setting and fails closed:
  // a failed or invalid read leaves person Paint unavailable with an honest
  // bounded error and an explicit Retry, and never silently selects one image.
  useEffect(() => {
    if (target.kind !== "person" || reviewMode) return;
    let cancelled = false;
    void readPortraitMode(
      () => getTavolaSettings(),
      () => activeRef.current && !cancelled,
      (gate) => {
        if (!cancelled && activeRef.current) setPortraitGate(gate);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [campaignId, target.kind, settingsRetryKey, reviewMode]);

  useEffect(() => {
    if (reviewMode) return;
    const store = readHostUiStore();
    if (!store) return;
    const update = () => setReviewBeforeSend(store.readReviewImagePromptsBeforeSend());
    update();
    return store.subscribe(update);
  }, [reviewMode]);

  // Opening or re-entering the dialog reads only the existing place pool. It
  // never reserves, previews, or generates until the player uses Paint.
  useEffect(() => {
    if (target.kind !== "place" || reviewMode) return;
    const controller = new AbortController();
    setPoolLoading(true);
    getCampaignArtPool(campaignId, target.turnId, controller.signal)
      .then((assets) => {
        if (!controller.signal.aborted && activeRef.current) setPool(assets);
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted && activeRef.current) {
          setPoolError(errorMessage(cause, "Existing place paintings could not be loaded."));
        }
      })
      .finally(() => {
        if (!controller.signal.aborted && activeRef.current) setPoolLoading(false);
      });
    return () => controller.abort();
  }, [campaignId, target, reviewMode]);

  // Unmounting after Close or confirmed discard stops heartbeat. There is no
  // abandon route: an abandoned reservation expires at its existing deadline.
  useEffect(() => {
    if (!job) return;
    let stopped = false;
    const beat = () => {
      void heartbeatArtJob(campaignId, job.jobId).catch(() => {
        if (!stopped && activeRef.current && jobRef.current?.jobId === job.jobId) {
          const currentPhase = phaseRef.current;
          if (currentPhase === "saved") return;
          const hasPendingImage = pendingImageRef.current !== null;
          if (currentPhase === "requesting" || currentPhase === "committing" || hasPendingImage) {
            // Keep job identity and returned bytes. The generation/commit seam
            // decides whether automatic commit is still allowed to settle.
            backgroundHeartbeatFailureRef.current = job.jobId;
            setError(backgroundHeartbeatFailureMessage(currentPhase, hasPendingImage));
            return;
          }
          invalidateReservation();
          setFailureStep("reservation");
          setError(backgroundHeartbeatFailureMessage(currentPhase, false));
          updatePhase("error");
        }
      });
    };
    const timer = window.setInterval(beat, Math.max(1_000, job.heartbeatAfterMs));
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, [campaignId, job]);

  const fail = (step: FailureStep, cause: unknown, fallback: string) => {
    if (!activeRef.current) return;
    setFailureStep(step);
    setError(errorMessage(cause, fallback));
    updatePhase("error");
  };

  const commitWithRecovery = async (reserved: ArtJobStart, image: string): Promise<ArtCommitResult> =>
    commitReservedPaintingWithRecovery(reserved, image, {
      isCurrent: () => activeRef.current && jobRef.current?.jobId === reserved.jobId,
      commit: (nextRevision) => commitArtJob(campaignId, reserved.jobId, image, nextRevision),
      // Refresh Campaign state, then commit the same job and bytes. This is not
      // another preview or image request and never repaints to solve a conflict.
      refresh: onRefresh,
    });

  // Dependencies for the shared paint runner. Every callback works through
  // refs, so a run keeps honest identity and heartbeat state across React
  // renders. Both place and person painting drive these same seams; the runner
  // owns the preview, review gate, heartbeat, generation, and commit pipeline.
  const makePaintDeps = (): PaintRunDeps => ({
    // Job-specific: a run stays current only while the dialog lives and still
    // holds the exact job being driven, so a late old run can never retain
    // bytes, commit, or fire current-step callbacks after a replacement job is
    // installed. The intentional inter-step transition clears the committed
    // job before the next reserve installs the next one.
    isCurrent: (job) => activeRef.current && jobRef.current?.jobId === job.jobId,
    reviewBeforeSend: () => reviewRef.current,
    heartbeat: async (job) => {
      backgroundHeartbeatFailureRef.current = null;
      await heartbeatArtJob(campaignId, job.jobId);
    },
    preview: (job) => engineImageGateway.preview(job.request),
    generate: (job) => engineImageGateway.generate(job.request),
    commit: (job, image) => commitWithRecovery(job, image),
    backgroundHeartbeatFailed: (job) => backgroundHeartbeatFailureRef.current === job.jobId,
    confirmReview: (_job, prompt, negativePrompt) => {
      setReviewPrompt(prompt);
      setReviewNegativePrompt(negativePrompt);
      return new Promise<boolean>((resolve) => {
        reviewGateRef.current = resolve;
      });
    },
    onPhase: (phase, nextStepIndex) => {
      stepIndexRef.current = nextStepIndex;
      updatePhase(phase);
    },
    onJob: (job) => {
      backgroundHeartbeatFailureRef.current = null;
      rememberJob(job);
    },
    onRetain: (image, usedFallback) => {
      usedFallbackRef.current = usedFallback;
      pendingImageRef.current = image;
      setPendingImage(image);
    },
    onStepCommitted: async (committedStepIndex, result, usedFallback) => {
      const plan = currentPlan();
      setFailureStep(null);
      setError(null);
      setPersonErrorDisplay(null);
      backgroundHeartbeatFailureRef.current = null;
      if (committedStepIndex < plan.length - 1) {
        // Inter-step boundary: the head is committed server-side and stays
        // saved. Record its id BEFORE any refresh so a refresh failure can
        // never discard it or cause a head repaint, stop the old job's
        // heartbeat, and keep the dialog open for the full body. The next
        // reserve reads the current server revision itself.
        if (result.asset.kind === "portrait") headAssetIdRef.current = result.asset.id;
        rememberJob(null);
        clearPendingImage();
        try {
          await onRefresh();
          setNotice(null);
        } catch {
          if (activeRef.current) {
            setNotice(
              "The head portrait was saved, but the campaign view could not refresh. The full-body painting continues; reload the campaign if the new art does not appear.",
            );
          }
        }
        return;
      }
      setNotice(null);
      if (target.kind === "place") updatePhase("saved");
      await onCommitted(result, { usedFallback });
    },
  });

  // The active manual plan: one place step, or the person steps for the
  // confirmed Portraits setting.
  const currentPlan = (): PaintPlanStep[] =>
    target.kind === "person" ? personPaintPlan(portraitModeRef.current ?? "one") : PLACE_PAINT_PLAN;

  const reservePersonJob = (options: PaintReserveOptions) =>
    reserveArtJob(campaignId, assignmentFor(target), target.turnId, options);

  // Place painting reserves one scene request with no framing or reference.
  const reservePlaceJob = (_options: PaintReserveOptions) =>
    reserveArtJob(campaignId, assignmentFor(target), target.turnId);

  // One shared runner entry for both targets: the person plan for a person,
  // the single-step place plan for a place. firstJob re-drives an existing
  // reservation (a manual retry of the failed step only).
  const runTargetPainting = (startStepIndex: number, firstJob: ArtJobStart | null) => {
    const deps = makePaintDeps();
    if (target.kind === "person") {
      return runPersonPainting({
        mode: portraitModeRef.current ?? "one",
        startStepIndex,
        headAssetId: headAssetIdRef.current,
        firstJob,
        reserve: reservePersonJob,
        deps,
      });
    }
    return runPaintPlan({
      plan: PLACE_PAINT_PLAN,
      startStepIndex,
      headAssetId: headAssetIdRef.current,
      firstJob,
      reserve: reservePlaceJob,
      deps,
    });
  };

  // Renders the selected person-error display: the message is what the player
  // reads, and the retry label drives the visible manual action.
  const showPersonError = (display: PersonPaintErrorDisplay, step: FailureStep) => {
    setPersonErrorDisplay(display);
    setError(display.message);
    setFailureStep(step);
    updatePhase("error");
  };

  // Maps an orchestration result onto the dialog's error and retry state
  // through the pure error selector, so the displayed copy always names the
  // saved head and the failed full body after a partial success.
  const handlePersonRunResult = (result: PaintRunResult) => {
    if (result.status === "completed" || result.status === "stale") return;
    const { stepIndex: failedStepIndex, outcome, summary } = result;
    headAssetIdRef.current = summary.headAssetId;
    const plan = personPaintPlan(portraitModeRef.current ?? "one");
    const step = plan[failedStepIndex];
    const isFullBodyStep = step !== undefined && step.kind === "figure" && step.framing === "full-body";
    const headCommitted = summary.headAssetId !== null;
    const hasRemainingSteps = failedStepIndex < plan.length - 1;
    if (outcome.status === "step-callback-error") {
      // The step committed server-side; resume at the NEXT step so a retry
      // never repaints the committed head.
      stepIndexRef.current = failedStepIndex + 1;
      showPersonError(
        personPaintErrorDisplay({
          isFullBodyStep,
          headCommitted,
          hasRemainingSteps,
          failure: "step-callback",
          cause: outcome.cause,
        }),
        "reservation",
      );
      return;
    }
    stepIndexRef.current = failedStepIndex;
    switch (outcome.status) {
      case "generation-error":
        showPersonError(
          personPaintErrorDisplay({
            isFullBodyStep,
            headCommitted,
            hasRemainingSteps,
            failure: "generation",
            cause: outcome.cause,
          }),
          "generation",
        );
        break;
      case "preview-error":
        showPersonError(
          personPaintErrorDisplay({
            isFullBodyStep,
            headCommitted,
            hasRemainingSteps,
            failure: "preview",
            cause: outcome.cause,
          }),
          "preview",
        );
        break;
      case "reservation-error":
        // A failed pre-generation heartbeat kills the reservation, matching the
        // inline path; a failed reserve never created one.
        if (outcome.job) invalidateReservation();
        showPersonError(
          personPaintErrorDisplay({
            isFullBodyStep,
            headCommitted,
            hasRemainingSteps,
            failure: "reservation",
            cause: outcome.cause,
          }),
          "reservation",
        );
        break;
      case "commit-error":
        showPersonError(
          personPaintErrorDisplay({
            isFullBodyStep,
            headCommitted,
            hasRemainingSteps,
            failure: commitFailureCanRetry(outcome.cause) ? "commit" : "commit_invalid",
            cause: outcome.cause,
          }),
          commitFailureCanRetry(outcome.cause) ? "commit" : "commit_invalid",
        );
        break;
      case "held":
        showPersonError(
          personPaintErrorDisplay({
            isFullBodyStep,
            headCommitted,
            hasRemainingSteps,
            failure: "held",
            cause: backgroundHeartbeatFailureMessage("error", true),
          }),
          "commit",
        );
        break;
      case "discarded":
        invalidateReservation();
        showPersonError(
          personPaintErrorDisplay({
            isFullBodyStep,
            headCommitted,
            hasRemainingSteps,
            failure: "compatibility",
            cause: outcome.message,
          }),
          "compatibility",
        );
        break;
      case "review-declined":
      case "stale":
        break;
    }
  };

  // Maps a shared-runner result onto the place dialog's error and retry state
  // with the exact place copy for each failure step.
  const handlePlaceRunResult = (result: PaintRunResult) => {
    if (result.status === "completed" || result.status === "stale") return;
    const { outcome } = result;
    switch (outcome.status) {
      case "generation-error":
        fail(
          "generation",
          outcome.cause,
          "The image request failed. Existing art is unchanged and no automatic retry was made.",
        );
        break;
      case "preview-error":
        fail(
          "preview",
          outcome.cause,
          "The Image connection could not complete its free preview. No image was requested and existing art is unchanged.",
        );
        break;
      case "reservation-error":
        if (outcome.job) {
          // A failed pre-generation heartbeat kills the reservation, matching
          // the person path; a failed reserve never created one.
          invalidateReservation();
          fail(
            "reservation",
            outcome.cause,
            "The painting reservation expired. No image was requested. Wait for the reservation to expire before reserving again.",
          );
        } else {
          fail(
            "reservation",
            outcome.cause,
            "A painting could not be reserved. Existing art is unchanged and no image was requested.",
          );
        }
        break;
      case "commit-error":
        fail(
          commitFailureCanRetry(outcome.cause) ? "commit" : "commit_invalid",
          outcome.cause,
          "The returned image could not be committed. Existing art is unchanged.",
        );
        break;
      case "held":
        setFailureStep("commit");
        setError(backgroundHeartbeatFailureMessage("error", true));
        updatePhase("error");
        break;
      case "discarded":
        // The paid result was never retained or committed.
        invalidateReservation();
        fail("compatibility", new Error(outcome.message), outcome.message);
        break;
      case "step-callback-error":
        // The commit succeeded server-side; only the view refresh failed.
        fail(
          "reservation",
          outcome.cause,
          "The painting was saved, but the campaign view could not refresh. Reload the campaign to see the new art.",
        );
        break;
      case "review-declined":
      case "stale":
        break;
    }
  };

  const handleRunResult = (result: PaintRunResult) => {
    if (target.kind === "person") handlePersonRunResult(result);
    else handlePlaceRunResult(result);
  };

  // Both targets run the shared runner, which owns the free preview, the
  // review gate, the heartbeat immediately before the paid request, generation,
  // exact-prompt verification, byte retention, and commit. The confirmation
  // view uses Tavola's own reserved prompt, not preview text.
  const reserveAndPreview = async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    updatePhase("reserving");
    setFailureStep(null);
    setError(null);
    setPersonErrorDisplay(null);
    setNotice(null);
    backgroundHeartbeatFailureRef.current = null;
    clearPendingImage();
    try {
      const result = await runTargetPainting(stepIndexRef.current, null);
      if (!activeRef.current) return;
      handleRunResult(result);
    } catch (cause: unknown) {
      fail(
        "reservation",
        cause,
        "A painting could not be reserved. Existing art is unchanged and no image was requested.",
      );
    } finally {
      busyRef.current = false;
    }
  };

  const confirmReviewedRequest = () => {
    // Controller-owned review: confirmation calls the exact controller hold;
    // the paid request still re-checks the gates inside the controller.
    if (reviewMode) {
      reviewMode.onConfirm();
      return;
    }
    // The shared runner waits at the review gate; confirmation releases it and
    // the run continues to the pre-request heartbeat and the paid request.
    const gate = reviewGateRef.current;
    reviewGateRef.current = null;
    gate?.(true);
  };

  // Manual retry of the failed step only, on its existing reservation. A
  // full-body retry never repaints the committed head.
  const retryPreview = async () => {
    const existingJob = jobRef.current;
    if (!existingJob || busyRef.current) {
      if (!existingJob) await reserveAndPreview();
      return;
    }
    busyRef.current = true;
    updatePhase("preview");
    setFailureStep(null);
    setError(null);
    setPersonErrorDisplay(null);
    setNotice(null);
    try {
      const result = await runTargetPainting(stepIndexRef.current, existingJob);
      if (!activeRef.current) return;
      handleRunResult(result);
    } finally {
      busyRef.current = false;
    }
  };

  // Same-bytes recovery: commit the retained image on its existing job, then
  // settle through the same step-committed seam as a normal commit — an
  // inter-step refresh for a kept head, or the final onCommitted — and continue
  // any remaining plan steps. No new image is requested.
  const commitPendingAgain = async () => {
    const image = pendingImageRef.current;
    const existingJob = jobRef.current;
    if (!existingJob || !image || busyRef.current) return;
    busyRef.current = true;
    updatePhase("committing");
    setError(null);
    const deps = makePaintDeps();
    try {
      let result: ArtCommitResult;
      try {
        result = await deps.commit(existingJob, image);
      } catch (cause: unknown) {
        fail(
          commitFailureCanRetry(cause) ? "commit" : "commit_invalid",
          cause,
          "The saved image still could not be committed. Existing art is unchanged.",
        );
        return;
      }
      if (!activeRef.current || jobRef.current?.jobId !== existingJob.jobId) return;
      const committedStep = stepIndexRef.current;
      await deps.onStepCommitted(committedStep, result, usedFallbackRef.current);
      if (!activeRef.current) return;
      if (committedStep < currentPlan().length - 1) {
        const continued = await runTargetPainting(committedStep + 1, null);
        if (!activeRef.current) return;
        handleRunResult(continued);
      }
    } finally {
      busyRef.current = false;
    }
  };

  const usePoolImage = async (asset: ArtPoolAsset) => {
    if (busyRef.current) return;
    busyRef.current = true;
    updatePhase("committing");
    setError(null);
    try {
      let result: ArtCommitResult;
      try {
        result = await assignCampaignArt(campaignId, {
          assetId: asset.id,
          target: assignmentFor(target),
          atTurnId: target.turnId,
          expectedRevision: revision,
        });
      } catch (cause: unknown) {
        if (!isRevisionConflict(cause) || !activeRef.current) throw cause;
        const refreshed = await onRefresh();
        const nextRevision = refreshed ?? conflictRevision(cause);
        if (nextRevision === null) throw cause;
        result = await assignCampaignArt(campaignId, {
          assetId: asset.id,
          target: assignmentFor(target),
          atTurnId: target.turnId,
          expectedRevision: nextRevision,
        });
      }
      if (!activeRef.current) return;
      updatePhase("saved");
      await onCommitted(result, { usedFallback: false });
    } catch (cause: unknown) {
      fail("commit", cause, "The existing painting could not be assigned. No new image was requested.");
    } finally {
      busyRef.current = false;
    }
  };

  const title = target.kind === "place" ? `Paint ${target.location}` : `Paint ${target.label}`;
  const busy =
    phase === "reserving" || phase === "preview" || phase === "requesting" || phase === "committing";
  const showPool = !reviewMode && target.kind === "place" && job === null && pendingImage === null;
  const referenceCount = job?.request.referenceImages?.length ?? 0;
  // Null while the Portraits setting is unconfirmed, so the one-image cost is
  // never displayed as though it were confirmed.
  const personCostCopy = target.kind === "person" ? personPaintCostCopy(portraitGate) : null;

  return (
    <>
      <div className="paint-dialog-scrim" aria-hidden="true" onClick={requestClose} />
      <ModalSurface
        kind="lightbox"
        title={title}
        isTop={isTop}
        onClose={requestClose}
        className="paint-dialog"
        testId="paint-dialog"
        closeTestId="paint-close"
      >
        <div className="paint-dialog-body">
          {confirmDiscard ? (
            <section className="paint-error" role="alert" data-testid="paint-discard-confirmation">
              <h3>
                {phase === "committing" ? "The painting is being saved" : "Close and discard the paid image?"}
              </h3>
              {phase === "committing" ? (
                <>
                  <p>The returned image is being saved. Wait for that commit to finish before closing.</p>
                  <button
                    type="button"
                    data-testid="paint-continue-waiting"
                    onClick={() => setConfirmDiscard(false)}
                  >
                    Continue waiting
                  </button>
                </>
              ) : (
                <>
                  <p>
                    The request cannot be cancelled. Its result will not be committed. Existing art stays
                    unchanged.
                  </p>
                  <button
                    type="button"
                    data-testid="paint-confirm-discard"
                    onClick={() => {
                      activeRef.current = false;
                      jobRef.current = null;
                      onClose();
                    }}
                  >
                    Close and discard the paid image
                  </button>
                  <button
                    type="button"
                    data-testid="paint-continue-waiting"
                    onClick={() => setConfirmDiscard(false)}
                  >
                    Continue waiting
                  </button>
                </>
              )}
            </section>
          ) : null}
          {!confirmDiscard ? (
            <>
              {target.kind === "place" ? (
                <p className="paint-cost">
                  Cost per painting: {ART_REQUEST_COST_COPY}. Leaving or reloading cannot cancel a request
                  already sent.
                </p>
              ) : personCostCopy !== null ? (
                <p className="paint-cost">
                  Cost per painting: {personCostCopy}. Leaving or reloading cannot cancel a request already
                  sent.
                </p>
              ) : null}
              {target.kind === "person" && portraitGate.status === "loading" ? (
                <p className="paint-settings-note" data-testid="paint-settings-loading">
                  Checking the Portraits setting before any paid request.
                </p>
              ) : null}
              {target.kind === "person" && portraitGate.status === "error" ? (
                <div className="paint-error" role="alert" data-testid="paint-settings-error">
                  <p>{portraitGate.message}</p>
                  <button
                    type="button"
                    data-testid="paint-settings-retry"
                    onClick={() => setSettingsRetryKey((value) => value + 1)}
                  >
                    Retry settings read
                  </button>
                </div>
              ) : null}
              {notice ? (
                <p className="paint-settings-note" data-testid="paint-notice">
                  {notice}
                </p>
              ) : null}
              {target.kind === "place" ? (
                <p className="paint-explanation">
                  Place paintings show no people, words, weather, or definite hour, so one image can be reused
                  and recoloured.
                </p>
              ) : (
                <>
                  <p className="paint-explanation">
                    The written portrait prompt is complete without reference images. With prompt review on,
                    the reference count shows before the request. Otherwise it shows while the request runs.
                    Likeness is not guaranteed.
                  </p>
                  {portraitGate.status === "ready" && portraitGate.mode === "two" ? (
                    <p className="paint-explanation" data-testid="paint-two-image-note">
                      Two images are requested: a head portrait first, then a full body that references the
                      saved head.
                    </p>
                  ) : null}
                  {job ? (
                    <p className="paint-explanation" data-testid="paint-reference-count">
                      {referenceCount > 0
                        ? `${referenceCount} optional reference images will be sent with this request.`
                        : "No optional reference images will be sent with this request."}
                    </p>
                  ) : null}
                </>
              )}

              {showPool ? (
                <section
                  className="paint-pool"
                  aria-labelledby="paint-pool-heading"
                  data-testid="paint-place-pool"
                >
                  <h3 id="paint-pool-heading">Reuse a place painting</h3>
                  {!target.hasCurrent ? (
                    <p>
                      No painting is assigned to this exact place. Reuse an existing place painting before
                      requesting a new one.
                    </p>
                  ) : null}
                  {poolLoading ? <p>Loading existing place paintings.</p> : null}
                  {poolError ? <p role="alert">{poolError}</p> : null}
                  {!poolLoading && pool.length === 0 && !poolError ? (
                    <p>No place paintings are saved in this campaign yet.</p>
                  ) : null}
                  {pool.length > 0 ? (
                    <ul className="paint-pool-list">
                      {pool.map((asset) => (
                        <li key={asset.id}>
                          <button
                            type="button"
                            className="paint-pool-choice"
                            data-testid={`paint-reuse-${asset.id}`}
                            disabled={busy}
                            aria-label={`Use the painting of ${asset.placeKey || "this place"}`}
                            onClick={() => void usePoolImage(asset)}
                          >
                            <img src={asset.url} alt="" width={asset.width} height={asset.height} />
                            <span>
                              {asset.current
                                ? `Current painting. Use the painting of ${asset.placeKey || "this place"}`
                                : `Use the painting of ${asset.placeKey || "this place"}`}
                            </span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </section>
              ) : null}

              {phase === "review" && reviewPrompt !== null ? (
                <section className="paint-review" data-testid="paint-prompt-review">
                  <h3>Confirm this image prompt</h3>
                  <p>
                    Tavola will send this prompt. The free preview checked the connection; no image has been
                    requested yet.
                  </p>
                  <pre data-testid="paint-final-prompt">{reviewPrompt}</pre>
                  {reviewNegativePrompt ? (
                    <p data-testid="paint-final-negative-prompt">
                      <strong>Negative prompt:</strong> {reviewNegativePrompt}
                    </p>
                  ) : null}
                  <button
                    type="button"
                    className="btn primary"
                    data-testid="paint-confirm-request"
                    onClick={() => void confirmReviewedRequest()}
                  >
                    Request one image
                  </button>
                </section>
              ) : null}

              {phase === "preview" ? (
                <p role="status">Checking the Image connection with a free preview.</p>
              ) : null}
              {phase === "requesting" ? (
                <p role="status" data-testid="paint-requesting">
                  Requesting one image. Existing art stays in place until the returned image is saved.
                </p>
              ) : null}
              {phase === "committing" ? (
                <p role="status">Saving the selected painting. No new image is being requested.</p>
              ) : null}
              {phase === "reserving" ? (
                <p role="status">Reserving a painting slot. No image is being requested.</p>
              ) : null}
              {error ? (
                <div className="paint-error" role="alert" data-testid="paint-error">
                  <p>{error}</p>
                </div>
              ) : null}

              <div className="paint-actions">
                {!imageConnectionId ? (
                  <p className="paint-error" role="alert" data-testid="paint-no-connection">
                    Choose an Image connection in Settings before painting. Existing place paintings can still
                    be reused.
                  </p>
                ) : null}
                {phase === "idle" || (phase === "error" && failureStep === "reservation") ? (
                  <button
                    type="button"
                    className="btn primary"
                    data-testid="paint-start"
                    disabled={
                      busy ||
                      (target.kind === "person"
                        ? !personPaintStartAllowed(portraitGate, imageConnectionId)
                        : !imageConnectionId)
                    }
                    onClick={() => void reserveAndPreview()}
                  >
                    {personErrorDisplay?.retryLabel ?? "Paint a new image"}
                  </button>
                ) : null}
                {phase === "error" && (failureStep === "preview" || failureStep === "generation") ? (
                  <button type="button" data-testid="paint-retry-preview" onClick={() => void retryPreview()}>
                    {personErrorDisplay?.retryLabel ?? "Preview and request again"}
                  </button>
                ) : null}
                {phase === "error" && failureStep === "commit" && pendingImage !== null ? (
                  <button
                    type="button"
                    data-testid="paint-commit-pending"
                    onClick={() => void commitPendingAgain()}
                  >
                    Commit the saved image
                  </button>
                ) : null}
                <button
                  type="button"
                  className="btn secondary"
                  data-testid="paint-keep-existing"
                  onClick={requestClose}
                >
                  Keep existing art
                </button>
              </div>
            </>
          ) : null}
        </div>
      </ModalSurface>
    </>
  );
}
