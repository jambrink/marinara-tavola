import type { ArtJobStart, ArtCommitResult } from "../api.ts";
import type { ArtFraming } from "../../core/art.ts";
import { artRequestCostCopy, personPaintPlan, type PersonPaintStep } from "../../core/art-generation.ts";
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

// --- Paid setting read: fail closed -------------------------------------
// Person painting spends money, so the Tavola Portraits setting must be
// confirmed before any reservation, preview, or paid call. Until the read
// settles — and on failure — person Paint stays unavailable and the one-image
// cost is never displayed as though it were confirmed. Place painting never
// reads this gate.

export type PortraitModeGate =
  | { status: "loading" }
  | { status: "ready"; mode: TavolaPortraitMode }
  | { status: "error"; message: string };

export const PORTRAIT_MODE_READ_ERROR_COPY =
  "The Portraits setting could not be loaded. No image has been requested and no reservation was made.";

const PAINT_CAUSE_MAX = 300;
const PAINT_MESSAGE_MAX = 500;

// Bounded underlying-cause text for display. Prefers an Error message, then a
// string cause, then a mapped API error message; null when nothing usable.
export function paintCauseMessage(cause: unknown): string | null {
  let text: string | null = null;
  if (cause instanceof Error && cause.message.trim()) text = cause.message;
  else if (typeof cause === "string" && cause.trim()) text = cause;
  else {
    const mapped = (cause as { mapped?: { message?: unknown } } | null | undefined)?.mapped;
    if (mapped && typeof mapped.message === "string" && mapped.message.trim()) text = mapped.message;
  }
  if (text === null) return null;
  const collapsed = text.replace(/\s+/gu, " ").trim();
  return collapsed.length > PAINT_CAUSE_MAX ? collapsed.slice(0, PAINT_CAUSE_MAX) : collapsed;
}

function boundedMessage(message: string): string {
  return message.length > PAINT_MESSAGE_MAX ? message.slice(0, PAINT_MESSAGE_MAX) : message;
}

export function portraitModeErrorMessage(cause: unknown): string {
  const detail = paintCauseMessage(cause);
  return boundedMessage(
    detail ? `${PORTRAIT_MODE_READ_ERROR_COPY} ${detail}` : PORTRAIT_MODE_READ_ERROR_COPY,
  );
}

// Person Paint may start only when the current setting has loaded and an image
// connection exists. This is the dialog's actual disabled condition.
export function personPaintStartAllowed(gate: PortraitModeGate, imageConnectionId: string | null): boolean {
  return gate.status === "ready" && typeof imageConnectionId === "string" && imageConnectionId.length > 0;
}

// Cost copy shown before work starts; null while the setting is unconfirmed so
// the one-image cost is never displayed as though it were confirmed.
export function personPaintCostCopy(gate: PortraitModeGate): string | null {
  return gate.status === "ready" ? artRequestCostCopy(gate.mode) : null;
}

// Loads the Tavola Portraits setting for the paint dialog. Every publish is
// gated on isCurrent, so a stale read never overwrites a newer state. An
// unreadable or invalid setting fails closed with a bounded honest error; the
// dialog's Retry simply calls this again.
export async function readPortraitMode(
  read: () => Promise<{ settings: { portraits: unknown } }>,
  isCurrent: () => boolean,
  onState: (gate: PortraitModeGate) => void,
): Promise<void> {
  onState({ status: "loading" });
  let response: { settings: { portraits: unknown } };
  try {
    response = await read();
  } catch (cause: unknown) {
    if (!isCurrent()) return;
    onState({ status: "error", message: portraitModeErrorMessage(cause) });
    return;
  }
  if (!isCurrent()) return;
  const mode = response.settings?.portraits;
  if (mode !== "one" && mode !== "two") {
    onState({ status: "error", message: PORTRAIT_MODE_READ_ERROR_COPY });
    return;
  }
  onState({ status: "ready", mode });
}

// --- Displayed error selection -------------------------------------------
// The binding partial-failure opening. Every full-body failure after a
// committed head starts with these exact two sentences, names the failed full
// body specifically, and never claims existing art is unchanged (the head did
// change). Commit failures keep the same-bytes recovery action.

export const HEAD_SAVED_FULL_BODY_FAILED_COPY = "Your portrait was saved. The full-body painting failed.";

export type PersonPaintFailureKind =
  | "generation"
  | "preview"
  | "reservation"
  | "commit"
  | "commit_invalid"
  | "compatibility"
  | "held"
  | "step-callback";

export interface PersonPaintErrorDisplay {
  message: string;
  retryLabel: string | null;
}

// Selects the error the dialog actually displays for a failed person-painting
// step, plus the retry button label. Full-body failures after a committed head
// open with the binding sentences and offer the full-body-only manual action;
// other failures keep the existing single-image copy and cause-preferred
// display. The underlying cause is appended bounded when it adds information.
export function personPaintErrorDisplay(input: {
  isFullBodyStep: boolean;
  headCommitted: boolean;
  hasRemainingSteps: boolean;
  failure: PersonPaintFailureKind;
  cause: unknown;
}): PersonPaintErrorDisplay {
  const cause = paintCauseMessage(input.cause);
  const suffix = cause ? ` ${cause}` : "";
  const fullBody = input.isFullBodyStep && input.headCommitted;
  switch (input.failure) {
    case "generation":
      return fullBody
        ? {
            message: boundedMessage(
              `${HEAD_SAVED_FULL_BODY_FAILED_COPY} No automatic retry was made.${suffix}`,
            ),
            retryLabel: "Paint the full body",
          }
        : {
            message:
              cause ?? "The image request failed. Existing art is unchanged and no automatic retry was made.",
            retryLabel: "Preview and request again",
          };
    case "preview":
      return fullBody
        ? {
            message: boundedMessage(
              `${HEAD_SAVED_FULL_BODY_FAILED_COPY} The free preview could not check the Image connection, so no full-body image was requested.${suffix}`,
            ),
            retryLabel: "Paint the full body",
          }
        : {
            message:
              cause ??
              "The Image connection could not complete its free preview. No image was requested and existing art is unchanged.",
            retryLabel: "Preview and request again",
          };
    case "reservation":
      return fullBody
        ? {
            message: boundedMessage(
              `${HEAD_SAVED_FULL_BODY_FAILED_COPY} The full-body request could not be reserved.${suffix}`,
            ),
            retryLabel: "Paint the full body",
          }
        : {
            message:
              cause ??
              "A painting could not be reserved. Existing art is unchanged and no image was requested.",
            retryLabel: "Paint a new image",
          };
    case "commit":
      return fullBody
        ? {
            message: boundedMessage(
              `${HEAD_SAVED_FULL_BODY_FAILED_COPY} The returned full-body image could not be saved.${suffix}`,
            ),
            retryLabel: "Commit the saved image",
          }
        : {
            message: cause ?? "The returned image could not be committed. Existing art is unchanged.",
            retryLabel: "Commit the saved image",
          };
    case "commit_invalid":
      return fullBody
        ? {
            message: boundedMessage(
              `${HEAD_SAVED_FULL_BODY_FAILED_COPY} The returned full-body image was refused and cannot be saved.${suffix}`,
            ),
            retryLabel: null,
          }
        : {
            message:
              cause ?? "The returned image was refused and cannot be committed. Existing art is unchanged.",
            retryLabel: null,
          };
    case "compatibility":
      return {
        message: boundedMessage(
          fullBody
            ? `${HEAD_SAVED_FULL_BODY_FAILED_COPY}${suffix}`
            : (cause ?? "The returned image did not match Tavola's prompt and was discarded."),
        ),
        retryLabel: null,
      };
    case "held":
      return fullBody
        ? {
            message: boundedMessage(
              `${HEAD_SAVED_FULL_BODY_FAILED_COPY} The reservation heartbeat failed after the full-body image was returned. The returned bytes are preserved for explicit same-image recovery.${suffix}`,
            ),
            retryLabel: "Commit the saved image",
          }
        : {
            message:
              cause ??
              "The reservation heartbeat failed. The returned bytes are preserved for explicit same-image recovery.",
            retryLabel: "Commit the saved image",
          };
    case "step-callback":
      return {
        message: boundedMessage(
          `${input.headCommitted ? "Your portrait was saved. " : "The painting was saved. "}${
            input.hasRemainingSteps
              ? "The next painting step could not start."
              : "The campaign view could not refresh; reload the campaign to see the new art."
          }${suffix}`,
        ),
        retryLabel: input.hasRemainingSteps ? "Paint the full body" : null,
      };
  }
}

// --- Orchestration --------------------------------------------------------

export interface PersonPaintDeps {
  // Job-specific: a run stays current only while the dialog still holds the
  // exact job being driven, so a late old run can never retain bytes, commit,
  // or fire current-step callbacks after a replacement job is installed.
  isCurrent: (job: ArtJobStart) => boolean;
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
  | { status: "step-callback-error"; job: ArtJobStart; cause: unknown }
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
  | { status: "committed"; result: ArtCommitResult; usedFallback: boolean }
  | {
      status: "step-callback-error";
      job: ArtJobStart;
      result: ArtCommitResult;
      usedFallback: boolean;
      cause: unknown;
    }
  | Exclude<PersonPaintStepFailure, { status: "step-callback-error" }>;

// Drives one reserved job from free preview to commit: review gate when the
// host requires confirmation, heartbeat immediately before the paid request,
// exact-prompt verification, byte retention before the background-heartbeat
// check, and the commit itself. Every current check is specific to the driven
// job. The step-committed callback runs OUTSIDE the commit-error mapping: the
// commit already succeeded server-side, so a UI refresh failure inside the
// callback is reported as a callback failure, never as a commit failure, and
// the committed asset id is captured before any callback runs. No retry of any
// kind happens here.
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
  if (!deps.isCurrent(job)) return { status: "stale" };
  if (decision.action === "review") {
    deps.onPhase("review", stepIndex);
    const confirmed = await deps.confirmReview(job, decision.prompt, decision.negativePrompt);
    if (!confirmed) return { status: "review-declined", job };
    if (!deps.isCurrent(job)) return { status: "stale" };
  }
  let retainedImage: string | null = null;
  let committedResult: ArtCommitResult | null = null;
  let committedUsedFallback = false;
  try {
    // Every paid attempt needs a successful heartbeat immediately before the
    // generation request.
    await deps.heartbeat(job);
  } catch (cause: unknown) {
    return { status: "reservation-error", job, cause };
  }
  if (!deps.isCurrent(job)) return { status: "stale" };
  deps.onPhase("requesting", stepIndex);
  const outcome = await settleGeneratedPainting<ArtCommitResult>(deps.generate(job), {
    isCurrent: () => deps.isCurrent(job),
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
      committedResult = result;
      committedUsedFallback = generated.usedFallback === true;
      deps.onPhase("saved", stepIndex);
    },
  });
  switch (outcome.status) {
    case "committed": {
      const result = committedResult ?? outcome.result;
      if (!deps.isCurrent(job)) return { status: "stale" };
      try {
        await deps.onStepCommitted(stepIndex, result, committedUsedFallback);
      } catch (cause: unknown) {
        return { status: "step-callback-error", job, result, usedFallback: committedUsedFallback, cause };
      }
      return { status: "committed", result, usedFallback: committedUsedFallback };
    }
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
// by the earlier portrait step. Steps run strictly sequentially. A step whose
// commit succeeded but whose callback failed is recorded in the summary —
// including the head asset id — before the failure is reported, so a retry
// never repaints the committed head.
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
      if (!deps.isCurrent(job)) return { status: "stale", summary };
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
    if (driven.status === "step-callback-error") {
      summary.completedSteps.push({
        stepIndex,
        result: driven.result,
        usedFallback: driven.usedFallback,
      });
      if (step.kind === "portrait") summary.headAssetId = driven.result.asset.id;
      return {
        status: "step-failed",
        summary,
        stepIndex,
        outcome: { status: "step-callback-error", job: driven.job, cause: driven.cause },
      };
    }
    if (driven.status === "stale") return { status: "stale", summary };
    return { status: "step-failed", summary, stepIndex, outcome: driven };
  }
  return { status: "completed", summary };
}
