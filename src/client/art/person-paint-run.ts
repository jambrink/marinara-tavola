import type { ArtJobStart, ArtCommitResult } from "../api.ts";
import type { ArtFraming } from "../../core/art.ts";
import { personPaintPlan, type PersonPaintStep } from "../../core/art-generation.ts";
import type { TavolaPortraitMode } from "../../core/settings.ts";
import {
  decideAfterTavolaPreview,
  settleGeneratedPainting,
  verifyGeneratedImagePrompt,
  type GeneratedPaintingImage,
  type PaintPhase,
} from "./paint-flow.ts";

// Two-image person painting orchestration, extracted from the Paint dialog so
// the sequence is testable without a DOM. It composes the shared paint-flow
// seams (free preview, review gate, heartbeat immediately before the paid
// request, exact-prompt verification, byte retention, same-bytes commit
// recovery) and runs the plan steps strictly one at a time: one reservation and
// one generation in flight, no automatic retry.

export interface PersonPaintReserveOptions {
  framing: ArtFraming | null;
  referenceAssetId: string | null;
}

// Reserve options for one plan step. A legacy head portrait carries no
// framing; a three-quarter step requests that framing; a full-body step always
// names the committed head asset it references.
export function reserveOptionsForStep(
  step: PersonPaintStep,
  headAssetId: string | null,
): PersonPaintReserveOptions {
  if (step.kind === "portrait") return { framing: null, referenceAssetId: null };
  if (step.framing === "full-body") {
    return { framing: "full-body", referenceAssetId: headAssetId };
  }
  return { framing: step.framing, referenceAssetId: null };
}

export interface PersonPaintFailureCopy {
  message: string;
  retryLabel: string;
}

// Copy for a failed full-body generation after the head committed: the head is
// kept, the failure is named plainly, and the manual retry targets the full
// body only. Returns null when the existing single-image copy applies. Commit
// failures never use this copy; they keep the same-bytes recovery instead.
export function personPaintFullBodyFailureCopy(input: {
  isFullBodyStep: boolean;
  headCommitted: boolean;
}): PersonPaintFailureCopy | null {
  if (!input.isFullBodyStep || !input.headCommitted) return null;
  return {
    message:
      "Your portrait was saved. The full-body painting failed. Existing art is unchanged and no automatic retry was made.",
    retryLabel: "Paint the full body",
  };
}

export interface PersonPaintDeps {
  isCurrent: () => boolean;
  reviewBeforeSend: () => boolean;
  heartbeat: (job: ArtJobStart) => Promise<void>;
  preview: (job: ArtJobStart) => Promise<unknown>;
  generate: (job: ArtJobStart) => Promise<GeneratedPaintingImage>;
  commit: (job: ArtJobStart, image: string) => Promise<ArtCommitResult>;
  backgroundHeartbeatFailed: (job: ArtJobStart) => boolean;
  confirmReview: (job: ArtJobStart, prompt: string, negativePrompt: string) => Promise<boolean>;
  onPhase: (phase: PaintPhase, stepIndex: number) => void;
  onJob: (job: ArtJobStart, stepIndex: number) => void;
  onRetain: (image: string, usedFallback: boolean) => void;
  onStepCommitted: (stepIndex: number, result: ArtCommitResult, usedFallback: boolean) => Promise<void>;
}

export type PersonPaintStepFailure =
  | { status: "generation-error"; job: ArtJobStart; cause: unknown }
  | { status: "commit-error"; job: ArtJobStart; image: string; cause: unknown }
  | { status: "held"; job: ArtJobStart; image: string }
  | { status: "discarded"; message: string }
  | { status: "reservation-error"; job?: ArtJobStart; cause: unknown }
  | { status: "preview-error"; job: ArtJobStart; cause: unknown }
  | { status: "review-declined"; job: ArtJobStart }
  | { status: "stale" };

export interface PersonPaintRunSummary {
  completedSteps: Array<{ stepIndex: number; result: ArtCommitResult; usedFallback: boolean }>;
  headAssetId: string | null;
}

export type PersonPaintRunResult =
  | { status: "completed"; summary: PersonPaintRunSummary }
  | {
      status: "step-failed";
      summary: PersonPaintRunSummary;
      stepIndex: number;
      outcome: PersonPaintStepFailure;
    }
  | { status: "stale"; summary: PersonPaintRunSummary };

type StepDriveResult =
  { status: "committed"; result: ArtCommitResult; usedFallback: boolean } | PersonPaintStepFailure;

// Drives one reserved job from free preview to commit: review gate when the
// host requires confirmation, heartbeat immediately before the paid request,
// exact-prompt verification, byte retention before the background-heartbeat
// check, and the commit itself. No retry of any kind happens here.
async function driveJobToCommit(
  job: ArtJobStart,
  stepIndex: number,
  deps: PersonPaintDeps,
): Promise<StepDriveResult> {
  deps.onPhase("preview", stepIndex);
  let decision: Awaited<ReturnType<typeof decideAfterTavolaPreview>>;
  try {
    decision = await decideAfterTavolaPreview(
      job,
      { preview: () => deps.preview(job) },
      deps.reviewBeforeSend(),
    );
  } catch (cause: unknown) {
    return { status: "preview-error", job, cause };
  }
  if (!deps.isCurrent()) return { status: "stale" };
  if (decision.action === "review") {
    deps.onPhase("review", stepIndex);
    const confirmed = await deps.confirmReview(job, decision.prompt, decision.negativePrompt);
    if (!confirmed) return { status: "review-declined", job };
    if (!deps.isCurrent()) return { status: "stale" };
  }
  let retainedImage: string | null = null;
  let committedUsedFallback = false;
  try {
    // Every paid attempt needs a successful heartbeat immediately before the
    // generation request.
    await deps.heartbeat(job);
  } catch (cause: unknown) {
    return { status: "reservation-error", job, cause };
  }
  if (!deps.isCurrent()) return { status: "stale" };
  deps.onPhase("requesting", stepIndex);
  const outcome = await settleGeneratedPainting<ArtCommitResult>(deps.generate(job), {
    isCurrent: deps.isCurrent,
    verify: (generated) => verifyGeneratedImagePrompt(job, generated.prompt),
    retain: (generated) => {
      // Valid returned bytes are retained before the background-failure check
      // so a late generation can always use explicit same-job recovery.
      retainedImage = generated.image;
      deps.onRetain(generated.image, generated.usedFallback === true);
    },
    backgroundHeartbeatFailed: () => deps.backgroundHeartbeatFailed(job),
    commit: (image) => {
      deps.onPhase("committing", stepIndex);
      return deps.commit(job, image);
    },
    onCommitted: async (result, generated) => {
      committedUsedFallback = generated.usedFallback === true;
      deps.onPhase("saved", stepIndex);
      await deps.onStepCommitted(stepIndex, result, committedUsedFallback);
    },
  });
  switch (outcome.status) {
    case "committed":
      return { status: "committed", result: outcome.result, usedFallback: committedUsedFallback };
    case "generation-error":
      return { status: "generation-error", job, cause: outcome.cause };
    case "commit-error":
      return { status: "commit-error", job, image: retainedImage ?? "", cause: outcome.cause };
    case "held":
      return { status: "held", job, image: outcome.image };
    case "discarded":
      return { status: "discarded", message: outcome.message };
    case "stale":
      return { status: "stale" };
  }
}

// Runs the person painting plan from startStepIndex. firstJob re-drives an
// existing reservation (a manual retry of the failed step only); otherwise each
// step reserves fresh, and a full-body step references the head asset committed
// by the earlier portrait step. Steps run strictly sequentially.
export async function runPersonPainting(input: {
  mode: TavolaPortraitMode;
  startStepIndex?: number;
  headAssetId?: string | null;
  firstJob?: ArtJobStart | null;
  reserve: (options: PersonPaintReserveOptions) => Promise<ArtJobStart>;
  deps: PersonPaintDeps;
}): Promise<PersonPaintRunResult> {
  const { deps } = input;
  const plan = personPaintPlan(input.mode);
  const startStepIndex = input.startStepIndex ?? 0;
  const summary: PersonPaintRunSummary = {
    completedSteps: [],
    headAssetId: input.headAssetId ?? null,
  };
  for (let stepIndex = startStepIndex; stepIndex < plan.length; stepIndex += 1) {
    const step = plan[stepIndex]!;
    let job: ArtJobStart;
    if (stepIndex === startStepIndex && input.firstJob) {
      job = input.firstJob;
      deps.onJob(job, stepIndex);
    } else {
      deps.onPhase("reserving", stepIndex);
      try {
        job = await input.reserve(reserveOptionsForStep(step, summary.headAssetId));
      } catch (cause: unknown) {
        return { status: "step-failed", summary, stepIndex, outcome: { status: "reservation-error", cause } };
      }
      deps.onJob(job, stepIndex);
      if (!deps.isCurrent()) return { status: "stale", summary };
    }
    const driven = await driveJobToCommit(job, stepIndex, deps);
    if (driven.status === "committed") {
      summary.completedSteps.push({
        stepIndex,
        result: driven.result,
        usedFallback: driven.usedFallback,
      });
      if (step.kind === "portrait") summary.headAssetId = driven.result.asset.id;
      continue;
    }
    if (driven.status === "stale") return { status: "stale", summary };
    return { status: "step-failed", summary, stepIndex, outcome: driven };
  }
  return { status: "completed", summary };
}
