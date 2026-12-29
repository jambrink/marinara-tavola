import { expectedTavolaPrompt } from "../../core/art-generation.ts";
import type { ArtJobStart } from "../api.ts";

export const GENERATION_PROMPT_MISMATCH_MESSAGE =
  "Painting needs a compatible Engine that applies Tavola's image prompt. The requested image was charged and discarded. Existing art is unchanged.";

export interface ImagePreviewGateway {
  preview(request: ArtJobStart["request"]): Promise<unknown>;
}

export type ImagePreviewDecision = {
  action: "review" | "generate";
  prompt: string;
  negativePrompt: string;
};

// Preview is only a free connection/error check. Stock Engine 2.5.4 does not
// apply promptOverrides there, so its text is deliberately not a compatibility
// gate. Review always shows the override Tavola itself reserved for generation.
export async function decideAfterTavolaPreview(
  job: ArtJobStart,
  gateway: ImagePreviewGateway,
  reviewBeforeSend: boolean,
): Promise<ImagePreviewDecision> {
  await gateway.preview(job.request);
  return {
    action: reviewBeforeSend ? "review" : "generate",
    prompt: expectedTavolaPrompt(job.request),
    negativePrompt: job.request.promptOverrides?.[0]?.negativePrompt ?? "",
  };
}

export type GeneratedPromptVerification = { ok: true } | { ok: false; message: string };

// Engine 2.5.4 and current staging return the effective generation prompt. An
// older/compatible response that omits it is accepted under the source/version
// gate; a reported substitute is never committed.
export function verifyGeneratedImagePrompt(
  job: ArtJobStart,
  reportedPrompt: unknown,
): GeneratedPromptVerification {
  if (typeof reportedPrompt !== "string" || reportedPrompt.trim() === "") return { ok: true };
  if (reportedPrompt === expectedTavolaPrompt(job.request)) return { ok: true };
  return { ok: false, message: GENERATION_PROMPT_MISMATCH_MESSAGE };
}

export type PaintPhase =
  "idle" | "reserving" | "preview" | "review" | "requesting" | "committing" | "error" | "saved";

export type PaintCloseDecision = "close" | "confirm-discard" | "wait-for-commit";

// Closing before a paid request is safe and stops heartbeat on unmount. During
// a request (or while holding returned bytes) the player must explicitly choose
// to discard. A commit already in flight cannot be honestly described as
// cancellable, so the dialog stays open until it settles.
export function paintCloseDecision(phase: PaintPhase, hasPendingImage: boolean): PaintCloseDecision {
  if (phase === "committing") return "wait-for-commit";
  if (phase === "requesting" || (hasPendingImage && phase !== "saved")) return "confirm-discard";
  return "close";
}

export function isRevisionConflict(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const mapped = (error as { mapped?: unknown }).mapped;
  if (typeof mapped !== "object" || mapped === null) return false;
  return (mapped as { kind?: unknown }).kind === "conflict";
}

export function commitFailureCanRetry(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return true;
  const mapped = (error as { mapped?: { kind?: unknown; message?: unknown } }).mapped;
  if (!mapped) return true;
  if (mapped.kind === "validation") return false;
  if (mapped.kind === "conflict" && typeof mapped.message === "string") {
    return !/target changed|different file already uses/iu.test(mapped.message);
  }
  return true;
}

export function paintingSavedAnnouncement(usedFallback: boolean): string {
  return usedFallback ? "Painting saved using the fallback connection." : "Painting saved.";
}

export function conflictRevision(error: unknown): number | null {
  if (!isRevisionConflict(error)) return null;
  const value = (error as { mapped: { currentRevision?: unknown } }).mapped.currentRevision;
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : null;
}

export interface GeneratedPaintingImage {
  image: string;
  prompt?: string;
  usedFallback?: boolean;
}

export type GeneratedPaintingOutcome<T> =
  | { status: "committed"; result: T }
  | { status: "held"; image: string }
  | { status: "discarded"; message: string }
  | { status: "generation-error" | "commit-error"; cause: unknown }
  | { status: "stale" };

// Settles one paid generation without cancelling work that already started.
// A background heartbeat failure blocks only the automatic commit after a late
// generation. Returned bytes are retained first, and a started commit plus its
// success callback settle normally. Prompt mismatches never reach retention.
export async function settleGeneratedPainting<T>(
  generation: Promise<GeneratedPaintingImage>,
  options: {
    isCurrent: () => boolean;
    verify: (generated: GeneratedPaintingImage) => GeneratedPromptVerification;
    retain: (generated: GeneratedPaintingImage) => void;
    backgroundHeartbeatFailed: () => boolean;
    commit: (image: string) => Promise<T>;
    onCommitted: (result: T, generated: GeneratedPaintingImage) => Promise<void>;
  },
): Promise<GeneratedPaintingOutcome<T>> {
  let generated: GeneratedPaintingImage;
  try {
    generated = await generation;
  } catch (cause: unknown) {
    return { status: "generation-error", cause };
  }
  if (!options.isCurrent()) return { status: "stale" };
  const verification = options.verify(generated);
  if (!verification.ok) return { status: "discarded", message: verification.message };
  options.retain(generated);
  if (options.backgroundHeartbeatFailed()) return { status: "held", image: generated.image };
  try {
    const result = await options.commit(generated.image);
    if (!options.isCurrent()) return { status: "stale" };
    await options.onCommitted(result, generated);
    return { status: "committed", result };
  } catch (cause: unknown) {
    return { status: "commit-error", cause };
  }
}

// Commits the same job and bytes once, then refreshes and retries only a CAS
// conflict. Background heartbeat state is deliberately absent: an already
// started commit and this recovery path must be allowed to settle.
export async function commitReservedPaintingWithRecovery<T>(
  reserved: ArtJobStart,
  _image: string,
  options: {
    isCurrent: () => boolean;
    commit: (revision: number) => Promise<T>;
    refresh: () => Promise<number | null>;
  },
): Promise<T> {
  if (!options.isCurrent()) throw new Error("The painting reservation is no longer active.");
  try {
    return await options.commit(reserved.expectedRevision);
  } catch (cause: unknown) {
    if (!isRevisionConflict(cause) || !options.isCurrent()) throw cause;
    const refreshed = await options.refresh();
    if (!options.isCurrent()) throw cause;
    const nextRevision = refreshed ?? conflictRevision(cause);
    if (nextRevision === null) throw cause;
    return options.commit(nextRevision);
  }
}

export function backgroundHeartbeatFailureMessage(phase: PaintPhase, hasPendingImage: boolean): string {
  if (phase === "requesting") {
    return "The reservation heartbeat failed while the image request is running. Any returned image will be held for explicit recovery and will not commit automatically. Existing art is unchanged.";
  }
  if (phase === "committing") {
    return "The reservation heartbeat failed while the returned image is being saved. The current commit can finish, and the same bytes remain available for recovery.";
  }
  if (hasPendingImage) {
    return "The reservation heartbeat failed after the image was returned. The image was not committed automatically. The returned bytes are preserved for explicit same-image recovery. Existing art is unchanged.";
  }
  return "The reservation heartbeat failed. Wait for the reservation to expire before reserving again. Existing art is unchanged.";
}
