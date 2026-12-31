import { useEffect, useRef, useState } from "react";
import { ART_REQUEST_COST_COPY, type ArtAssignmentTarget, type ArtFraming } from "../../core/art.ts";
import { artRequestCostCopy, personPaintPlan } from "../../core/art-generation.ts";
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
  personPaintFullBodyFailureCopy,
  runPersonPainting,
  type PersonPaintDeps,
  type PersonPaintRunResult,
} from "./person-paint-run.ts";
import {
  backgroundHeartbeatFailureMessage,
  commitFailureCanRetry,
  commitReservedPaintingWithRecovery,
  conflictRevision,
  decideAfterTavolaPreview,
  isRevisionConflict,
  paintCloseDecision,
  settleGeneratedPainting,
  verifyGeneratedImagePrompt,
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
}) {
  const [phase, setPhase] = useState<PaintPhase>("idle");
  const [job, setJob] = useState<ArtJobStart | null>(null);
  const [reviewPrompt, setReviewPrompt] = useState<string | null>(null);
  const [reviewNegativePrompt, setReviewNegativePrompt] = useState("");
  const [pendingImage, setPendingImage] = useState<string | null>(null);
  const [failureStep, setFailureStep] = useState<FailureStep>(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fullBodyRetryCopy, setFullBodyRetryCopy] = useState<{ message: string; retryLabel: string } | null>(
    null,
  );
  const [pool, setPool] = useState<ArtPoolAsset[]>([]);
  const [poolLoading, setPoolLoading] = useState(target.kind === "place");
  const [poolError, setPoolError] = useState<string | null>(null);
  // The Tavola-wide Portraits setting, loaded for person targets only. Places
  // always paint one image. Until the read settles, person painting waits.
  const [portraitMode, setPortraitMode] = useState<TavolaPortraitMode | null>(
    target.kind === "person" ? null : "one",
  );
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

  // Person painting follows the Tavola-wide Portraits setting. A read failure
  // falls back to the built-in default (one image) so the dialog stays usable.
  useEffect(() => {
    if (target.kind !== "person") return;
    let cancelled = false;
    getTavolaSettings()
      .then((response) => {
        if (!cancelled && activeRef.current) setPortraitMode(response.settings.portraits);
      })
      .catch(() => {
        if (!cancelled && activeRef.current) setPortraitMode("one");
      });
    return () => {
      cancelled = true;
    };
  }, [campaignId, target.kind]);

  useEffect(() => {
    const store = readHostUiStore();
    if (!store) return;
    const update = () => setReviewBeforeSend(store.readReviewImagePromptsBeforeSend());
    update();
    return store.subscribe(update);
  }, []);

  // Opening or re-entering the dialog reads only the existing place pool. It
  // never reserves, previews, or generates until the player uses Paint.
  useEffect(() => {
    if (target.kind !== "place") return;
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
  }, [campaignId, target]);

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

  // Dependencies for the person-painting orchestration. Every callback works
  // through refs, so a run keeps honest identity and heartbeat state across
  // React renders. Place painting keeps the inline path below, unchanged.
  const makePersonDeps = (): PersonPaintDeps => ({
    // A run stays current only while the dialog lives and still holds the job
    // being driven, so an invalidated reservation stops the sequence at the
    // next checkpoint instead of reaching a paid call.
    isCurrent: () => activeRef.current && jobRef.current !== null,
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
      const plan = personPaintPlan(portraitModeRef.current ?? "one");
      setFailureStep(null);
      setError(null);
      backgroundHeartbeatFailureRef.current = null;
      if (committedStepIndex < plan.length - 1) {
        // Inter-step boundary: the head is committed and stays saved. Stop the
        // old job's heartbeat, refresh campaign and art state, and keep the
        // dialog open for the full body.
        if (result.asset.kind === "portrait") headAssetIdRef.current = result.asset.id;
        rememberJob(null);
        clearPendingImage();
        await onRefresh();
        return;
      }
      await onCommitted(result, { usedFallback });
    },
  });

  const reservePersonJob = (options: { framing: ArtFraming | null; referenceAssetId: string | null }) =>
    reserveArtJob(campaignId, assignmentFor(target), target.turnId, options);

  // Maps an orchestration result onto the dialog's existing error and retry
  // state. A full-body generation failure after a committed head keeps the
  // head, shows the partial-failure copy, and offers a full-body-only retry.
  const handlePersonRunResult = (result: PersonPaintRunResult) => {
    if (result.status === "completed" || result.status === "stale") return;
    const { stepIndex: failedStepIndex, outcome, summary } = result;
    stepIndexRef.current = failedStepIndex;
    headAssetIdRef.current = summary.headAssetId;
    const plan = personPaintPlan(portraitModeRef.current ?? "one");
    const step = plan[failedStepIndex];
    const isFullBodyStep = step !== undefined && step.kind === "figure" && step.framing === "full-body";
    switch (outcome.status) {
      case "generation-error": {
        const copy = personPaintFullBodyFailureCopy({
          isFullBodyStep,
          headCommitted: summary.headAssetId !== null,
        });
        setFullBodyRetryCopy(copy);
        fail(
          "generation",
          outcome.cause,
          copy?.message ??
            "The image request failed. Existing art is unchanged and no automatic retry was made.",
        );
        break;
      }
      case "preview-error":
        setFullBodyRetryCopy(null);
        fail(
          "preview",
          outcome.cause,
          "The Image connection could not complete its free preview. No image was requested and existing art is unchanged.",
        );
        break;
      case "reservation-error":
        setFullBodyRetryCopy(null);
        // A failed pre-generation heartbeat kills the reservation, matching the
        // inline path; a failed reserve never created one.
        if (outcome.job) invalidateReservation();
        fail(
          "reservation",
          outcome.cause,
          "A painting could not be reserved. Existing art is unchanged and no image was requested.",
        );
        break;
      case "commit-error":
        setFullBodyRetryCopy(null);
        fail(
          commitFailureCanRetry(outcome.cause) ? "commit" : "commit_invalid",
          outcome.cause,
          "The returned image could not be committed. Existing art is unchanged.",
        );
        break;
      case "held":
        setFullBodyRetryCopy(null);
        setFailureStep("commit");
        setError(backgroundHeartbeatFailureMessage("error", true));
        updatePhase("error");
        break;
      case "discarded":
        setFullBodyRetryCopy(null);
        invalidateReservation();
        fail("compatibility", new Error(outcome.message), outcome.message);
        break;
      case "review-declined":
      case "stale":
        break;
    }
  };

  const generateAndCommit = async (reserved: ArtJobStart) => {
    if (!activeRef.current || jobRef.current?.jobId !== reserved.jobId) return;
    backgroundHeartbeatFailureRef.current = null;
    setFailureStep(null);
    setError(null);
    try {
      // Every paid attempt needs a successful heartbeat immediately before the
      // gateway's version check and generation request.
      await heartbeatArtJob(campaignId, reserved.jobId);
    } catch (cause: unknown) {
      invalidateReservation();
      fail(
        "reservation",
        cause,
        "The painting reservation expired. No image was requested. Wait for the reservation to expire before reserving again.",
      );
      return;
    }
    if (!activeRef.current || jobRef.current?.jobId !== reserved.jobId) return;
    updatePhase("requesting");
    const outcome = await settleGeneratedPainting<ArtCommitResult>(
      // Exactly one generation call per explicit confirmation. The Engine's own
      // configured fallback policy is disclosed separately; Tavola adds no retry.
      engineImageGateway.generate(reserved.request),
      {
        isCurrent: () => activeRef.current && jobRef.current?.jobId === reserved.jobId,
        verify: (generated) => verifyGeneratedImagePrompt(reserved, generated.prompt),
        retain: (generated) => {
          // Valid returned bytes are retained before the background-failure
          // check so a late generation can always use explicit same-job recovery.
          usedFallbackRef.current = generated.usedFallback === true;
          pendingImageRef.current = generated.image;
          setPendingImage(generated.image);
        },
        backgroundHeartbeatFailed: () => backgroundHeartbeatFailureRef.current === reserved.jobId,
        commit: (image) => {
          updatePhase("committing");
          return commitWithRecovery(reserved, image);
        },
        onCommitted: async (result, generated) => {
          updatePhase("saved");
          setFailureStep(null);
          setError(null);
          backgroundHeartbeatFailureRef.current = null;
          await onCommitted(result, { usedFallback: generated.usedFallback === true });
        },
      },
    );
    if (!activeRef.current || jobRef.current?.jobId !== reserved.jobId) return;
    switch (outcome.status) {
      case "generation-error":
        fail(
          "generation",
          outcome.cause,
          "The image request failed. Existing art is unchanged and no automatic retry was made.",
        );
        break;
      case "discarded":
        // The paid result was never retained or committed.
        invalidateReservation();
        fail("compatibility", new Error(outcome.message), outcome.message);
        break;
      case "held":
        setFailureStep("commit");
        setError(backgroundHeartbeatFailureMessage("error", true));
        updatePhase("error");
        break;
      case "commit-error":
        fail(
          commitFailureCanRetry(outcome.cause) ? "commit" : "commit_invalid",
          outcome.cause,
          "The returned image could not be committed. Existing art is unchanged.",
        );
        break;
      case "committed":
      case "stale":
        break;
    }
  };

  // The caller holds busyRef. Preview is a free connection/error check only;
  // the confirmation view uses Tavola's own reserved prompt, not preview text.
  const previewThenMaybeGenerate = async (reserved: ArtJobStart) => {
    updatePhase("preview");
    setFailureStep(null);
    setError(null);
    let decision: { action: "review" | "generate"; prompt: string; negativePrompt: string };
    try {
      decision = await decideAfterTavolaPreview(
        reserved,
        { preview: (request) => engineImageGateway.preview(request) },
        reviewRef.current,
      );
    } catch (cause: unknown) {
      fail(
        "preview",
        cause,
        "The Image connection could not complete its free preview. No image was requested and existing art is unchanged.",
      );
      return;
    }
    if (!activeRef.current || jobRef.current?.jobId !== reserved.jobId) return;
    setReviewPrompt(decision.prompt);
    setReviewNegativePrompt(decision.negativePrompt);
    if (decision.action === "review") {
      updatePhase("review");
      return;
    }
    await generateAndCommit(reserved);
  };

  const reserveAndPreview = async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    updatePhase("reserving");
    setFailureStep(null);
    setError(null);
    setFullBodyRetryCopy(null);
    backgroundHeartbeatFailureRef.current = null;
    clearPendingImage();
    try {
      if (target.kind === "person") {
        // Person painting follows the Tavola Portraits setting: one three-quarter
        // figure, or a head portrait then a full body that references it. A
        // retry after a step failure resumes at that step only.
        const result = await runPersonPainting({
          mode: portraitModeRef.current ?? "one",
          startStepIndex: stepIndexRef.current,
          headAssetId: headAssetIdRef.current,
          reserve: reservePersonJob,
          deps: makePersonDeps(),
        });
        if (!activeRef.current) return;
        handlePersonRunResult(result);
        return;
      }
      const reserved = await reserveArtJob(campaignId, assignmentFor(target), target.turnId);
      if (!activeRef.current) return;
      rememberJob(reserved);
      await previewThenMaybeGenerate(reserved);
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

  const confirmReviewedRequest = async () => {
    if (target.kind === "person") {
      // The orchestration waits at the review gate; confirmation releases it.
      const gate = reviewGateRef.current;
      reviewGateRef.current = null;
      gate?.(true);
      return;
    }
    if (!job || busyRef.current) return;
    busyRef.current = true;
    try {
      await generateAndCommit(job);
    } finally {
      busyRef.current = false;
    }
  };

  const retryPreview = async () => {
    if (target.kind === "person") {
      // Manual retry of the failed step only, on its existing reservation. A
      // full-body retry never repaints the committed head.
      const existingJob = jobRef.current;
      if (!existingJob || busyRef.current) {
        if (!existingJob) await reserveAndPreview();
        return;
      }
      busyRef.current = true;
      updatePhase("preview");
      setFailureStep(null);
      setError(null);
      setFullBodyRetryCopy(null);
      try {
        const result = await runPersonPainting({
          mode: portraitModeRef.current ?? "one",
          startStepIndex: stepIndexRef.current,
          headAssetId: headAssetIdRef.current,
          firstJob: existingJob,
          reserve: reservePersonJob,
          deps: makePersonDeps(),
        });
        if (!activeRef.current) return;
        handlePersonRunResult(result);
      } finally {
        busyRef.current = false;
      }
      return;
    }
    if (!job || busyRef.current) {
      if (!job) await reserveAndPreview();
      return;
    }
    busyRef.current = true;
    try {
      await previewThenMaybeGenerate(job);
    } finally {
      busyRef.current = false;
    }
  };

  const commitPendingAgain = async () => {
    const image = pendingImageRef.current;
    if (!job || !image || busyRef.current) return;
    busyRef.current = true;
    updatePhase("committing");
    setError(null);
    try {
      const result = await commitWithRecovery(job, image);
      if (!activeRef.current || jobRef.current?.jobId !== job.jobId) return;
      updatePhase("saved");
      setFailureStep(null);
      setError(null);
      backgroundHeartbeatFailureRef.current = null;
      if (target.kind === "person") {
        const plan = personPaintPlan(portraitModeRef.current ?? "one");
        const committedStep = stepIndexRef.current;
        if (committedStep < plan.length - 1) {
          // Same-bytes recovery committed the head; the full body remains, so
          // the dialog stays open, refreshes, and continues the plan.
          const step = plan[committedStep];
          if (step !== undefined && step.kind === "portrait") {
            headAssetIdRef.current = result.asset.id;
          }
          rememberJob(null);
          clearPendingImage();
          await onRefresh();
          if (!activeRef.current) return;
          const continued = await runPersonPainting({
            mode: portraitModeRef.current ?? "one",
            startStepIndex: committedStep + 1,
            headAssetId: headAssetIdRef.current,
            reserve: reservePersonJob,
            deps: makePersonDeps(),
          });
          if (!activeRef.current) return;
          handlePersonRunResult(continued);
          return;
        }
      }
      await onCommitted(result, { usedFallback: usedFallbackRef.current });
    } catch (cause: unknown) {
      fail(
        commitFailureCanRetry(cause) ? "commit" : "commit_invalid",
        cause,
        "The saved image still could not be committed. Existing art is unchanged.",
      );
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
  const showPool = target.kind === "place" && job === null && pendingImage === null;
  const referenceCount = job?.request.referenceImages?.length ?? 0;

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
              <p className="paint-cost">
                Cost per painting:{" "}
                {target.kind === "person" ? artRequestCostCopy(portraitMode ?? "one") : ART_REQUEST_COST_COPY}
                . Leaving or reloading cannot cancel a request already sent.
              </p>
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
                  {portraitMode === "two" ? (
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
                      busy || !imageConnectionId || (target.kind === "person" && portraitMode === null)
                    }
                    onClick={() => void reserveAndPreview()}
                  >
                    Paint a new image
                  </button>
                ) : null}
                {phase === "error" && (failureStep === "preview" || failureStep === "generation") ? (
                  <button type="button" data-testid="paint-retry-preview" onClick={() => void retryPreview()}>
                    {fullBodyRetryCopy?.retryLabel ?? "Preview and request again"}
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
