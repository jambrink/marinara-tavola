import type {
  ArtAutoPutInput,
  ArtAutoView,
  ArtCommitResult,
  ArtJobStart,
  AutomaticArtReserveResult,
  Campaign,
  TurnView,
} from "../api.ts";
import type { ArtAssignmentTarget, CampaignArtView } from "../../core/art.ts";
import type { ArtAutoClaim, ArtAutoStopReason, ArtAutoStopped } from "../../core/art-auto.ts";
import { personPaintPlan } from "../../core/art-generation.ts";
import { ROUTE_ERROR_CODES } from "../../core/codes.ts";
import { PLAYER_REF } from "../../core/limits.ts";
import {
  AUTO_COPY,
  automaticRunGate,
  automaticRunningCopy,
  planAutomaticArtTargets,
  type AutoRunGateResult,
  type AutoRunSkipReason,
  type AutoStatusKind,
} from "./auto-plan.ts";
import {
  commitFailureCanRetry,
  commitReservedPaintingWithRecovery,
  isRevisionConflict,
  type GeneratedPaintingImage,
} from "./paint-flow.ts";
import {
  HEAD_SAVED_FULL_BODY_FAILED_COPY,
  PLACE_PAINT_PLAN,
  paintCauseMessage,
  personPaintErrorDisplay,
  reserveOptionsForStep,
  runPaintPlan,
  type PaintPlanStep,
  type PaintReserveOptions,
  type PaintRunDeps,
  type PaintRunResult,
  type PersonPaintFailureKind,
  type PortraitModeGate,
} from "./person-paint-run.ts";

// Headless automatic-painting controller (item 2, checkpoint C3a). One instance
// per campaign, built for the Tavola root wiring in the next checkpoint: NOT
// instantiated by any view here, no UI, no work until a caller pushes a context
// and the gates pass. The root disposes and recreates the instance on a campaign
// switch; the controller has no campaign-switching path.
//
// Architecture: ONE serialized run record holds all active work, parked review,
// held bytes, and failure recovery for exactly one target at a time. The record
// occupies the controller from run start through all outcome classification and
// durable-stop work, so the pump and the user actions never start a second run
// alongside it. Recovery data is never inherited across runs or targets. Durable
// suppression relies on the chain-scoped server claims; the in-memory settled
// set is only a same-head cache and resets on every head change. Status kinds and
// copy come from the shared auto-plan model; partial (committed-head) failure
// copy comes from the shared personPaintErrorDisplay selector.
//
// All I/O, the clock, the timers, and the refresh read are injected deps, so the
// unit tests drive the whole machine with deferred promises and no browser.

// --- Context and deps -------------------------------------------------------

// headTurn null suppresses planning structurally (earlier page, unread, or
// concealed staged-instant Turn); a null or turn-mismatched artView makes the
// planner return zero targets (paid-safety). artAuto null means the document
// read failed: the controller fails closed and runs nothing.
export interface AutoPaintContext {
  campaignRevision: number;
  headTurn: TurnView | null;
  artView: CampaignArtView | null;
  campaign: Pick<Campaign, "playerOwner" | "npcLinks" | "imageConnectionId">;
  artAuto: ArtAutoView | null;
  lookArtShown: boolean;
  engineCompatible: boolean;
  portraitMode: PortraitModeGate;
  // Whether a Paint dialog NOT opened by this controller is open. The
  // controller's own review prompt is controller state (phase ready_review),
  // never this flag, so an automatic review never blocks itself.
  paintDialogOpen: boolean;
  isLivePlayPage: boolean;
  reviewBeforeSend: boolean;
}

// One refresh read: campaign detail, the art view for the given head Turn, and
// the art-auto document. Only the server-owned fields merge into the live context.
export interface AutoRefreshedState {
  campaignRevision: number;
  campaign: Pick<Campaign, "playerOwner" | "npcLinks" | "imageConnectionId">;
  artView: CampaignArtView | null;
  artAuto: ArtAutoView | null;
}

export interface AutoControllerDeps {
  reserveAutomatic: (
    target: ArtAssignmentTarget,
    atTurnId: string,
    options: PaintReserveOptions,
  ) => Promise<AutomaticArtReserveResult>;
  // User-driven retries reserve in manual mode when the retained automatic
  // reservation has expired: claims never block a manual reserve.
  reserveManual: (
    target: ArtAssignmentTarget,
    atTurnId: string,
    options: PaintReserveOptions,
  ) => Promise<ArtJobStart>;
  heartbeat: (job: ArtJobStart) => Promise<void>;
  /** Releases a byte-less automatic reservation so the server frees the
   *  one-reservation slot immediately. Only automatic-mode rows with no paid
   *  work are released server-side; a refusal fails closed. */
  releaseAutomatic: (job: ArtJobStart) => Promise<void>;
  preview: (job: ArtJobStart) => Promise<unknown>;
  generate: (job: ArtJobStart) => Promise<GeneratedPaintingImage>;
  commitAtRevision: (job: ArtJobStart, image: string, revision: number) => Promise<ArtCommitResult>;
  putArtAuto: (input: ArtAutoPutInput) => Promise<ArtAutoView>;
  refresh: (headTurnId: string | null) => Promise<AutoRefreshedState>;
  /** ISO timestamp for stopped records. */
  now: () => string;
  /** Millisecond clock for elapsed time, expiry checks, and announcements. */
  nowMs: () => number;
  setInterval: (callback: () => void, ms: number) => unknown;
  clearInterval: (handle: unknown) => void;
}

// --- Status and state model -------------------------------------------------

export function autoTargetKey(target: ArtAssignmentTarget): string {
  return target.kind === "place" ? `place:${target.placeKey}` : `person:${target.id}`;
}

// One quiet status per target. The kind union is the shared auto-plan status
// model; running carries startedAt so the view formats real elapsed time.
export interface AutoTargetStatus {
  kind: AutoStatusKind;
  target: ArtAssignmentTarget;
  personName: string | null;
  message: string;
  actionLabel: string | null;
  detail: string | null;
  startedAt: number | null;
}

export type AutoControllerPhase =
  "idle" | "running" | "ready_review" | "held" | "paused" | "halted" | "stopped" | "disposed";

// Recovery data for a parked halted record. job is this run's own reservation
// (reused by an explicit retry while unexpired), never inherited from another run.
export interface RunFailure {
  kind: AutoStatusKind;
  message: string;
  actionLabel: string | null;
  detail: string | null;
  stepIndex: number;
  headAssetId: string | null;
  job: ArtJobStart | null;
}

export interface AutoControllerState {
  phase: AutoControllerPhase;
  campaignId: string;
  activeTarget: ArtAssignmentTarget | null;
  review: {
    target: ArtAssignmentTarget;
    job: ArtJobStart;
    prompt: string;
    negativePrompt: string;
    stepIndex: number;
  } | null;
  held: {
    target: ArtAssignmentTarget;
    job: ArtJobStart;
    image: string;
    stepIndex: number;
    headAssetId: string | null;
  } | null;
  failure: (RunFailure & { target: ArtAssignmentTarget; atTurnId: string }) | null;
  stopped: ArtAutoStopped | null;
  notice: { kind: string; message: string } | null;
  targetStatuses: Readonly<Record<string, AutoTargetStatus>>;
  lastAnnouncement: { seq: number; message: string; at: number } | null;
}

// --- Failure classification -------------------------------------------------

// Thrown by the reserve seam when the server answers already_claimed: a skip,
// not an error. runPaintPlan preserves it as the reservation-error cause.
export class AutomaticTargetSkip extends Error {
  readonly reason: "already_claimed" | "ineligible";
  readonly claim: ArtAutoClaim | null;

  constructor(reason: "already_claimed" | "ineligible", claim: ArtAutoClaim | null = null) {
    super(`Automatic painting target skipped: ${reason}`);
    this.name = "AutomaticTargetSkip";
    this.reason = reason;
    this.claim = claim;
  }
}

export type AutoReserveFailureClass =
  | { kind: "skip"; reason: "already_claimed" | "ineligible" }
  | { kind: "busy" }
  | { kind: "adopt_stopped" }
  | { kind: "connection_lost" }
  | { kind: "gate_closed" }
  | { kind: "transient" };

const CONNECTION_ERROR_CODES: readonly string[] = [
  ROUTE_ERROR_CODES.connectionMissing,
  ROUTE_ERROR_CODES.connectionUnavailable,
];

// Structural classification of a reserve/heartbeat/commit failure. Duck-typed so
// tests can pass plain mapped shapes. Engine gateway errors are plain Errors
// with Engine-controlled text, so they classify as transient here; the
// controller confirms connection loss through a refresh read instead.
export function classifyAutoReserveFailure(cause: unknown): AutoReserveFailureClass {
  if (cause instanceof AutomaticTargetSkip) return { kind: "skip", reason: cause.reason };
  const mapped = (cause as { mapped?: { kind?: unknown; code?: unknown } } | null | undefined)?.mapped;
  if (typeof mapped !== "object" || mapped === null) return { kind: "transient" };
  const code = typeof mapped.code === "string" ? mapped.code : null;
  if (code === ROUTE_ERROR_CODES.automaticTargetIneligible) return { kind: "skip", reason: "ineligible" };
  if (code === ROUTE_ERROR_CODES.automaticStopped) return { kind: "adopt_stopped" };
  if (code === ROUTE_ERROR_CODES.automaticDisabled || code === ROUTE_ERROR_CODES.automaticUnavailable) {
    return { kind: "gate_closed" };
  }
  // A second tab or device holds the one campaign reservation: a skip for this
  // head, not a halt. The settled cache clears on the next head change and the
  // target is re-planned against the chain-scoped claims.
  if (code === ROUTE_ERROR_CODES.busy) return { kind: "busy" };
  if (mapped.kind === "connection_unavailable") return { kind: "connection_lost" };
  if (code !== null && CONNECTION_ERROR_CODES.includes(code)) return { kind: "connection_lost" };
  return { kind: "transient" };
}

function noticeForStopped(stopped: ArtAutoStopped): { kind: string; message: string } {
  switch (stopped.reason) {
    case "capacity_reached":
      return { kind: "capacity_stopped", message: AUTO_COPY.capacityStopped };
    case "connection_lost":
      return { kind: "connection_gone", message: AUTO_COPY.connectionGone };
    case "generation_failed":
      return { kind: "stopped", message: AUTO_COPY.stoppedSettings };
  }
}

// --- Run record --------------------------------------------------------------

type RunDisposition = "running" | "ready_review" | "held" | "halted" | "paused";

// Why a run may not continue right now. Currency violations (head or connection
// no longer matching the record) are distinct from ordinary gate closures and
// take distinct policies; an ordinary gate reopening continues automatically.
type ContinuationBlock =
  | { kind: "ok" }
  | { kind: "gate"; reason: AutoRunSkipReason }
  | { kind: "head_changed" }
  | { kind: "connection_removed" }
  | { kind: "connection_changed" };

// The one serialized record. It exists from run start until the outcome is fully
// classified: running work, a parked review, held bytes, a parked failure, and a
// gate pause are all dispositions of this single record, so no second run can
// start alongside any of them.
interface RunRecord {
  /** User-driven recovery (retry or same-byte Save): reserves are manual and a
   *  successful completion clears a durable stop. */
  explicitRecovery: boolean;
  /** User-driven retries reserve fresh jobs in manual mode. */
  manual: boolean;
  target: ArtAssignmentTarget;
  plan: PaintPlanStep[];
  atTurnId: string;
  /** The head Turn this run planned against (pre-paid currency + cache scope). */
  headTurnId: string;
  /** The Image connection id the run reserved under (pre-paid currency). */
  connectionId: string | null;
  disposition: RunDisposition;
  stepIndex: number;
  headAssetId: string | null;
  job: ArtJobStart | null;
  heartbeatFailed: boolean;
  /** Bytes retained for the explicit Save action (disposition "held"). */
  retainedImage: string | null;
  review: { prompt: string; negativePrompt: string; resolve: (confirmed: boolean) => void } | null;
  failure: RunFailure | null;
  pausedReason: "review_declined" | "gate_closed" | null;
  /** The block that stopped the runner at its last gate hook (read by the
   *  gate-closed outcome handler). */
  stopReason: ContinuationBlock | null;
  /** A durable stop was recorded for this record (failWithStop). Read by the
   *  external stop-clear reconciliation in updateContext. */
  stopRecorded: boolean;
  /** Set when Confirm found the parked reservation expired: the review-declined
   *  outcome starts a fresh MANUAL run instead of parking as a player decline. */
  expiredConfirmRecovery: boolean;
  startedAt: number;
}

type StepFailedResult = Extract<PaintRunResult, { status: "step-failed" }>;

interface FailureDisplay {
  kind: AutoStatusKind;
  message: string;
  actionLabel: string | null;
  detail: string | null;
}

// The binding design copy for non-partial failures: [kind, message, actionLabel]
// per shared failure kind. Partial failures and permanent commit refusals use the
// shared personPaintErrorDisplay selector instead (see stepFailureDisplay).
const NON_PARTIAL_DISPLAY: Record<PersonPaintFailureKind, [AutoStatusKind, string, string | null]> = {
  generation: ["generation_failed", AUTO_COPY.generationFailed, AUTO_COPY.generationFailedAction],
  compatibility: ["generation_failed", AUTO_COPY.generationFailed, AUTO_COPY.generationFailedAction],
  commit: ["commit_failed", AUTO_COPY.commitFailed, AUTO_COPY.commitFailedAction],
  held: ["commit_failed", AUTO_COPY.commitFailed, AUTO_COPY.commitFailedAction],
  commit_invalid: ["commit_failed", AUTO_COPY.commitFailed, null],
  preview: ["halted", AUTO_COPY.haltedPreview, AUTO_COPY.retryAction],
  reservation: ["halted", AUTO_COPY.haltedReserve, AUTO_COPY.retryAction],
  "step-callback": ["halted", AUTO_COPY.haltedRefresh, null],
};

// A halted display with the bounded cause detail.
function haltDisplay(
  message: string,
  cause: unknown,
  actionLabel: string | null = AUTO_COPY.retryAction,
): FailureDisplay {
  return { kind: "halted", message, actionLabel, detail: paintCauseMessage(cause) };
}

// Failure kinds whose line stays on the target as honest history after the
// record is cleared (the design keeps the failure line on the Paint control).
const FAILURE_HISTORY_KINDS: ReadonlySet<AutoStatusKind> = new Set<AutoStatusKind>([
  "generation_failed",
  "two_image_partial",
  "connection_gone",
  "commit_failed",
  "halted",
  "paused",
]);

// --- Controller --------------------------------------------------------------

export class AutomaticPaintController {
  private readonly campaignId: string;
  private readonly deps: AutoControllerDeps;
  private context: AutoPaintContext | null = null;
  private current: RunRecord | null = null;
  private disposed = false;
  private detached = false;
  private paidCallsInFlight = 0;
  private pendingRelease = false;
  private refreshEpoch = 0;
  private heartbeatTimer: unknown = null;
  // Same-head cache of settled targets. The durable truth is the chain-scoped
  // server claim; this set only suppresses re-planning inside the refresh window.
  private settled = new Set<string>();
  private targetStatuses: Record<string, AutoTargetStatus> = {};
  private notice: { kind: string; message: string } | null = null;
  private announcementSeq = 0;
  private lastAnnouncement: { seq: number; message: string; at: number } | null = null;
  private pumpQueued = false;
  private pumping = false;
  private readonly listeners = new Set<() => void>();
  private snapshot: AutoControllerState | null = null;

  constructor(campaignId: string, deps: AutoControllerDeps) {
    this.campaignId = campaignId;
    this.deps = deps;
  }

  // --- Public API ------------------------------------------------------------

  // Pushes the current context. A new head Turn resets the in-memory per-target
  // cache so every target is re-evaluated against the chain-scoped server claims.
  // An ordinary gate reopening continues a yielded run AUTOMATICALLY (no explicit
  // Resume, no durable stop); a currency violation while paused takes its distinct
  // policy instead of re-driving the old reserved request.
  updateContext(ctx: AutoPaintContext): void {
    if (this.disposed || this.detached) return;
    const prev = this.context;
    this.context = ctx;
    const prevHeadId = prev?.headTurn?.id ?? null;
    const nextHeadId = ctx.headTurn?.id ?? null;
    if (prev !== null && prevHeadId !== nextHeadId) this.onHeadChanged();
    let record = this.current;
    // An EXTERNAL stop clear — a different Image connection save or a successful
    // manual painting clears the stop server-side, and the re-read art-auto push
    // carries stopped null — reconciles a parked record the way an explicit
    // Resume does, minus the PUT: the stop is already gone. A halted record
    // re-drives only a live reservation that still passes currency and every
    // gate; otherwise it clears and the pump re-plans. The pump re-checks the
    // live-play-page gate, so no new work starts while Settings is open; Back to
    // story re-plans against the current chain-scoped claims.
    const stoppedNow = ctx.artAuto?.artAuto.stopped ?? null;
    const stopClearedExternally =
      stoppedNow === null &&
      record !== null &&
      (record.stopRecorded ||
        (record.stopReason !== null &&
          record.stopReason.kind === "gate" &&
          record.stopReason.reason === "stopped") ||
        (prev?.artAuto?.artAuto.stopped ?? null) !== null);
    if (stopClearedExternally && record !== null && record.disposition === "halted") {
      const job = record.failure?.job ?? null;
      if (
        record.failure?.kind === "halted" &&
        job !== null &&
        this.deps.nowMs() < Date.parse(job.expiresAt) &&
        this.evaluateContinuation(record).kind === "ok"
      ) {
        void this.driveRecord(record, {
          stepIndex: record.failure.stepIndex,
          headAssetId: record.failure.headAssetId,
          firstJob: job,
        });
        return;
      }
      this.clearCurrent(record, true);
      record = null;
    }
    // A gate-closed pause re-drives through the existing branch below, which
    // re-checks currency and every gate (including the live play page); a
    // review-declined pause is unrelated to stops and keeps its own policy.
    // A review-decline pause clears when its reason is gone: a new head Turn or
    // the host review preference turning off.
    if (
      record !== null &&
      record.disposition === "paused" &&
      record.pausedReason === "review_declined" &&
      (prevHeadId !== nextHeadId || ctx.reviewBeforeSend === false)
    ) {
      this.clearCurrent(record);
      record = null;
    }
    if (record !== null && record.disposition === "paused" && record.pausedReason === "gate_closed") {
      const block = this.evaluateContinuation(record);
      if (block.kind === "ok") {
        void this.driveRecord(record, {
          stepIndex: record.stepIndex,
          headAssetId: record.headAssetId,
          firstJob: record.job,
        });
        return;
      }
      if (block.kind !== "gate") {
        void this.applyContinuationBlock(record, block, record.job);
        return;
      }
    }
    this.emit();
    this.requestPump();
  }

  getState(): AutoControllerState {
    if (this.snapshot === null) this.snapshot = this.buildSnapshot();
    return this.snapshot;
  }

  // React-style subscription: the listener invalidates, the view reads getState().
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  // Confirm lets the shared runner proceed (the paid request still re-checks the
  // gates); decline resolves the gate with no paid call and parks the record.
  // The heartbeat was stopped while parked at ready_review, so the reservation
  // may have expired at its normal TTL. Confirm revalidates with a fresh
  // heartbeat before continuing: a live reservation proceeds with the reviewed
  // image (one paid request); an expired one stops the old run honestly and
  // starts a fresh MANUAL run for the same target, still at most one paid
  // request from this explicit player action.
  async confirmReview(): Promise<void> {
    const record = this.current;
    if (record === null || this.disposed) return;
    if (record.disposition !== "ready_review" || record.review === null) return;
    const review = record.review;
    const job = record.job;
    record.review = null;
    if (job === null) {
      review.resolve(false);
      this.emit();
      return;
    }
    // Revalidate the reservation before continuing.
    try {
      await this.deps.heartbeat(job);
    } catch {
      if (!this.isRecordCurrent(record)) {
        review.resolve(false);
        return;
      }
      // The reservation expired while parked. Flag the recovery so the
      // review-declined outcome starts a fresh MANUAL run instead of parking
      // as a player decline.
      record.expiredConfirmRecovery = true;
      this.surfaceNotice(record, "reservation_expired", AUTO_COPY.reservationExpired);
      review.resolve(false);
      this.emit();
      return;
    }
    if (!this.isRecordCurrent(record)) {
      review.resolve(false);
      return;
    }
    record.disposition = "running";
    this.setRunningStatus(record);
    // Restart the heartbeat for the paid request.
    this.startHeartbeat(record, job);
    review.resolve(true);
    this.emit();
  }

  declineReview(): void {
    const record = this.current;
    if (record === null || this.disposed) return;
    if (record.disposition !== "ready_review" || record.review === null) return;
    const review = record.review;
    record.review = null;
    review.resolve(false);
    this.emit();
  }

  // User-driven retry: re-drives the failed step of the parked halted record only.
  // The explicit action re-bases the record onto the current head and connection
  // (a stale reservation is never re-driven across a currency change), reserves
  // are always MANUAL (claims never block them and the server skips the stop
  // check for manual reserves), and a successful completion clears a durable
  // stop. The record's own retained reservation is reused only while unexpired
  // and still valid for the same head Turn and connection it was reserved under.
  async retryFailedStep(): Promise<void> {
    const record = this.current;
    const ctx = this.context;
    if (record === null || ctx === null || this.disposed) return;
    if (record.disposition !== "halted" || record.failure === null) return;
    const failure = record.failure;
    if (failure.actionLabel === null) return;
    record.explicitRecovery = true;
    record.manual = true;
    // The retained reservation belongs to the head Turn the run failed under:
    // it is reusable only while the current head is still that exact head. On
    // a head change the retry re-bases onto the current head and reserves
    // fresh manually; the old head's job is never re-driven.
    const headUnchanged = record.headTurnId === (ctx.headTurn?.id ?? null);
    if (ctx.headTurn !== null) {
      record.headTurnId = ctx.headTurn.id;
      record.atTurnId = ctx.headTurn.id;
    }
    record.connectionId = ctx.campaign.imageConnectionId ?? null;
    const reuse =
      headUnchanged &&
      failure.job !== null &&
      failure.job.request.connectionId === record.connectionId &&
      this.deps.nowMs() < Date.parse(failure.job.expiresAt)
        ? failure.job
        : null;
    await this.driveRecord(record, {
      stepIndex: failure.stepIndex,
      headAssetId: failure.headAssetId,
      firstJob: reuse,
    });
  }

  // Save action for a held painting: commits the SAME job and bytes with CAS
  // recovery and no new generation. Mutually exclusive with Retry and active
  // work: the record must be parked held and turns running synchronously. A
  // successful Save is an explicit recovery: it clears a durable stop and any
  // continuation reserves manually.
  //
  // The heartbeat was stopped while held, so the reservation may have expired
  // at its normal TTL. Save revalidates with a fresh heartbeat before
  // committing: a live reservation commits the retained bytes against the same
  // job; an expired one takes a fresh MANUAL reservation for the same target
  // and commits the same retained bytes against it — still no new generation.
  async saveHeldPainting(): Promise<void> {
    const record = this.current;
    if (record === null || this.context === null || this.disposed) return;
    if (record.disposition !== "held" || record.job === null || record.retainedImage === null) return;
    record.disposition = "running";
    record.explicitRecovery = true;
    record.manual = true;
    this.emit();
    let job = record.job;
    const image = record.retainedImage;
    // Revalidate the reservation before committing.
    try {
      await this.deps.heartbeat(job);
      if (!this.isRecordCurrent(record)) return;
      this.startHeartbeat(record, job);
    } catch {
      if (!this.isRecordCurrent(record)) return;
      // The reservation expired while held. Take a fresh MANUAL reservation
      // for the same target and commit the retained bytes against it.
      try {
        const step = record.plan[record.stepIndex];
        if (step === undefined) throw new Error("No plan step for the held painting.");
        const freshJob = await this.deps.reserveManual(
          record.target,
          record.atTurnId,
          reserveOptionsForStep(step, record.headAssetId),
        );
        if (!this.isRecordCurrent(record)) return;
        job = freshJob;
        record.job = freshJob;
        record.heartbeatFailed = false;
        this.startHeartbeat(record, freshJob);
        this.surfaceNotice(record, "reservation_expired", AUTO_COPY.reservationExpired);
        // Emit at once: the commit below can complete and clear the status line
        // and overwrite the announcement before any later emit, which would
        // hide the notice from the view entirely.
        this.emit();
      } catch {
        if (!this.isRecordCurrent(record)) return;
        // The fresh reserve also failed. Park back as held with honest copy.
        record.disposition = "held";
        this.setTargetStatus(record, {
          kind: record.headAssetId !== null ? "two_image_partial" : "commit_failed",
          message: record.headAssetId !== null ? AUTO_COPY.twoImagePartial : AUTO_COPY.commitFailed,
          actionLabel: AUTO_COPY.commitFailedAction,
          detail: "The painting reservation expired and a new one could not be made.",
        });
        this.emit();
        return;
      }
    }
    if (!this.isRecordCurrent(record)) return;
    let commitResult: ArtCommitResult;
    try {
      commitResult = await this.commitWithRecovery(record, job, image);
    } catch (cause) {
      if (!this.isRecordCurrent(record)) return;
      const detail = paintCauseMessage(cause);
      if (commitFailureCanRetry(cause)) {
        // Transient or CAS: stay held with the same job and bytes through the
        // shared parkHeld path, which stops the heartbeat so the reservation
        // frees at its TTL. The next Save revalidates and retries the same
        // bytes with no generation.
        this.parkHeld(record, job, image, {
          kind: record.headAssetId !== null ? "two_image_partial" : "commit_failed",
          message: record.headAssetId !== null ? AUTO_COPY.twoImagePartial : AUTO_COPY.commitFailed,
          actionLabel: AUTO_COPY.commitFailedAction,
          detail,
        });
        return;
      }
      // Permanent refusal (invalid, target changed, mismatched bytes): no endless
      // Save offering. Any committed head is preserved.
      record.retainedImage = null;
      this.parkHalted(
        record,
        {
          kind: record.headAssetId !== null ? "two_image_partial" : "commit_failed",
          message: detail ?? "The returned image was refused and cannot be saved.",
          actionLabel: null,
          detail,
        },
        null,
      );
      return;
    }
    if (!this.isRecordCurrent(record)) return;
    this.stopHeartbeat();
    record.job = null;
    record.retainedImage = null;
    const headAssetId = commitResult.asset.kind === "portrait" ? commitResult.asset.id : record.headAssetId;
    const nextStepIndex = record.stepIndex + 1;
    if (nextStepIndex < record.plan.length) {
      const block = this.evaluateContinuation(record);
      if (block.kind === "ok") {
        // A recovered head continues to the full body as the same run. The
        // continuation reserves manually, so the server skip-list for manual
        // reserves applies even while a durable stop is still recorded.
        await this.driveRecord(record, { stepIndex: nextStepIndex, headAssetId, firstJob: null });
        return;
      }
      // Currency violation or closed gate at the boundary: the Save already
      // settled honestly; apply the distinct policy for the continuation.
      record.stepIndex = nextStepIndex;
      record.headAssetId = headAssetId;
      await this.applyContinuationBlock(record, block, null);
      return;
    }
    // The held step was the last one: the target completes on the same bytes.
    this.completeRecord(record);
    await this.finishCompleted(record);
  }

  // Resume clears a recorded stop through the defined API (PUT stopped: null,
  // claims untouched) and unparks a paused or halted record. A gate-paused run
  // re-drives its preserved job and head; a transient halt with a live reservation
  // re-drives it; other parked records clear and the pump re-plans against the
  // chain-scoped server claims. The target's status line stays as history.
  async resume(): Promise<void> {
    if (this.disposed) return;
    await this.clearStoppedExplicitly();
    if (this.disposed) return;
    if ((this.context?.artAuto?.artAuto.stopped ?? null) !== null) {
      // The stop clear failed: the stop stays recorded and visible.
      this.emit();
      return;
    }
    const record = this.current;
    if (record === null) {
      this.notice = null;
      this.emit();
      this.requestPump();
      return;
    }
    if (record.disposition === "paused" && record.pausedReason === "gate_closed") {
      this.notice = null;
      await this.driveRecord(record, {
        stepIndex: record.stepIndex,
        headAssetId: record.headAssetId,
        firstJob: record.job,
      });
      return;
    }
    if (record.disposition === "halted" && record.failure?.kind === "halted") {
      const job = record.failure.job;
      if (job !== null && this.deps.nowMs() < Date.parse(job.expiresAt)) {
        this.notice = null;
        await this.driveRecord(record, {
          stepIndex: record.failure.stepIndex,
          headAssetId: record.failure.headAssetId,
          firstJob: job,
        });
        return;
      }
    }
    if (record.disposition === "paused" || record.disposition === "halted") {
      this.notice = null;
      this.clearCurrent(record, true);
      this.emit();
      this.requestPump();
      return;
    }
    this.emit();
  }

  // Unmount cleanup: stops the heartbeat, declines any parked review (no paid
  // call), drops retained bytes, and makes every in-flight continuation stale.
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.stopHeartbeat();
    const record = this.current;
    if (record !== null) {
      record.job = null;
      record.retainedImage = null;
      const review = record.review;
      record.review = null;
      if (review !== null) review.resolve(false);
      this.current = null;
    }
    this.targetStatuses = {};
    this.listeners.clear();
    this.snapshot = null;
  }

  // Navigation detach: the PlayView unmounted (campaign switch or leaving
  // Play). If a paid generation or commit is in flight, let that exact request
  // finish and commit through the existing campaign-bound server path before
  // final disposal — the player already authorized the paid call, and the
  // image must not be thrown away silently. No next target starts and no
  // duplicate paid call is made: every gate reads detached and closes.
  // Non-paid states (parked review, byte-less halts, gate pauses, held bytes
  // with no call in flight) dispose immediately. A full page unload cannot be
  // covered: the browser drops every in-flight request; this seam covers
  // in-app navigation only.
  detach(): void {
    if (this.disposed || this.detached) return;
    this.detached = true;
    this.stopHeartbeat();
    // Decline any parked review: no paid call will follow it.
    const record = this.current;
    if (record !== null && record.review !== null) {
      const review = record.review;
      record.review = null;
      review.resolve(false);
    }
    this.listeners.clear();
    this.snapshot = null;
    this.maybeFinalizeDetach();
  }

  // Fully disposes once no paid call is in flight and no record is still
  // running. Called after every paid-call settle and every emit while
  // detached, so the in-flight request's commit lands before disposal.
  private maybeFinalizeDetach(): void {
    if (!this.detached || this.disposed) return;
    if (this.paidCallsInFlight > 0) return;
    const record = this.current;
    if (record !== null && record.disposition === "running") return;
    this.dispose();
  }

  // --- Pump ------------------------------------------------------------------

  private requestPump(): void {
    if (this.disposed || this.detached || this.pendingRelease) return;
    this.pumpQueued = true;
    if (this.pumping) return;
    this.pumping = true;
    void this.pumpLoop();
  }

  // Serialized pump loop: exactly one run in flight across targets and across a
  // two-image sequence, no matter how many context updates arrive.
  private async pumpLoop(): Promise<void> {
    try {
      while (this.pumpQueued) {
        this.pumpQueued = false;
        await this.pumpOnce();
      }
    } finally {
      this.pumping = false;
      if (this.pumpQueued && !this.disposed) this.requestPump();
    }
  }

  private async pumpOnce(): Promise<void> {
    const ctx = this.context;
    if (this.disposed || ctx === null) return;
    // The one record occupies the controller: running work, outcome handling,
    // and parked recovery all block new starts.
    if (this.current !== null) return;
    if (ctx.artAuto === null) return; // fail closed: no document read, no run
    if (!this.currentGate().ok) return;
    const headTurnId = ctx.headTurn?.id;
    if (headTurnId === undefined) return; // planning requires a live head Turn
    const target = this.planTargets(ctx).find((candidate) => !this.settled.has(autoTargetKey(candidate)));
    if (target === undefined) return;
    const plan = this.planFor(ctx, target);
    if (plan === null) return;
    const record: RunRecord = {
      explicitRecovery: false,
      manual: false,
      target,
      plan,
      atTurnId: headTurnId,
      headTurnId,
      connectionId: ctx.campaign.imageConnectionId ?? null,
      disposition: "running",
      stepIndex: 0,
      headAssetId: null,
      job: null,
      heartbeatFailed: false,
      retainedImage: null,
      review: null,
      failure: null,
      pausedReason: null,
      stopReason: null,
      stopRecorded: false,
      expiredConfirmRecovery: false,
      startedAt: this.deps.nowMs(),
    };
    this.current = record;
    this.notice = null;
    this.setRunningStatus(record);
    this.emit();
    await this.driveRecord(record, { stepIndex: 0, headAssetId: null, firstJob: null });
  }

  // Person targets need the confirmed Portraits mode to build their plan, so they
  // wait for a ready read (fail closed); place targets never read that gate.
  private planTargets(ctx: AutoPaintContext): ArtAssignmentTarget[] {
    const planned = planAutomaticArtTargets({
      headTurn: ctx.headTurn,
      artView: ctx.artView,
      campaign: ctx.campaign,
    });
    if (ctx.portraitMode.status !== "ready") {
      return planned.filter((target) => target.kind === "place");
    }
    return planned;
  }

  private planFor(ctx: AutoPaintContext, target: ArtAssignmentTarget): PaintPlanStep[] | null {
    if (target.kind === "place") return PLACE_PAINT_PLAN;
    if (ctx.portraitMode.status !== "ready") return null;
    return personPaintPlan(ctx.portraitMode.mode);
  }

  private currentGate(): AutoRunGateResult {
    const ctx = this.context;
    if (ctx === null || ctx.artAuto === null) return { ok: false, reason: "disabled" };
    return automaticRunGate({
      paintAutomatically: ctx.artAuto.artAuto.paintAutomatically,
      lookArtShown: ctx.lookArtShown,
      imageConnectionId: ctx.campaign.imageConnectionId ?? null,
      engineCompatible: ctx.engineCompatible,
      paintDialogOpen: ctx.paintDialogOpen,
      isLivePlayPage: ctx.isLivePlayPage,
      stopped: ctx.artAuto.artAuto.stopped,
    });
  }

  // Pre-paid currency plus general gates, evaluated against the LATEST context.
  // Before every paid request and step continuation the run must still match the
  // exact head Turn and Image connection it reserved under; a head null/change or
  // connection replacement must never re-drive the old reserved request. Currency
  // violations are distinct from ordinary gate closures and take distinct
  // policies (see applyContinuationBlock). A user-driven recovery is the designed
  // way out of a recorded stop, so the stop gate never blocks it; every other
  // gate applies.
  private evaluateContinuation(record: RunRecord): ContinuationBlock {
    const ctx = this.context;
    if (this.disposed || this.detached || ctx === null) return { kind: "gate", reason: "disabled" };
    if (record.connectionId !== null) {
      const current = ctx.campaign.imageConnectionId ?? null;
      if (current === null) return { kind: "connection_removed" };
      if (current !== record.connectionId) return { kind: "connection_changed" };
    }
    if ((ctx.headTurn?.id ?? null) !== record.headTurnId) return { kind: "head_changed" };
    const gate = this.currentGate();
    if (!gate.ok) {
      if (record.explicitRecovery && gate.reason === "stopped") return { kind: "ok" };
      return { kind: "gate", reason: gate.reason };
    }
    return { kind: "ok" };
  }

  // The pre-reserve and pre-paid gate hooks handed to the shared runner. They
  // read the LATEST context, so a gate that closed during a deferred preview, a
  // parked review, or between steps stops the run before any paid request. The
  // block is captured on the record for the gate-closed outcome handler.
  private continuationAllowed(record: RunRecord): boolean {
    const block = this.evaluateContinuation(record);
    if (block.kind === "ok") return true;
    record.stopReason = block;
    return false;
  }

  // --- Run driving -----------------------------------------------------------

  // The synchronous prologue turns the record running before any await, so
  // concurrent user actions see the occupancy and no-op. Every continuation after
  // an await is fenced on the record still being current.
  private async driveRecord(
    record: RunRecord,
    start: { stepIndex: number; headAssetId: string | null; firstJob: ArtJobStart | null },
  ): Promise<void> {
    record.disposition = "running";
    record.stepIndex = start.stepIndex;
    record.headAssetId = start.headAssetId;
    record.failure = null;
    record.retainedImage = null;
    record.review = null;
    record.pausedReason = null;
    record.stopReason = null;
    record.expiredConfirmRecovery = false;
    this.notice = null;
    this.setRunningStatus(record);
    this.emit();
    let result: PaintRunResult;
    try {
      result = await runPaintPlan({
        plan: record.plan,
        startStepIndex: start.stepIndex,
        headAssetId: start.headAssetId,
        firstJob: start.firstJob,
        reserve: (options) => this.reserveForRecord(record, options),
        deps: this.makeRunDeps(record),
      });
    } catch (cause) {
      // Defensive escape hatch: an unexpected throw halts honestly instead of
      // hanging the pump loop.
      if (!this.isRecordCurrent(record)) return;
      this.parkHalted(record, haltDisplay(AUTO_COPY.haltedReserve, cause), record.job);
      return;
    }
    if (!this.isRecordCurrent(record)) return;
    await this.handleOutcome(record, result);
  }

  private reserveForRecord(record: RunRecord, options: PaintReserveOptions): Promise<ArtJobStart> {
    if (record.manual) {
      return this.deps.reserveManual(record.target, record.atTurnId, options);
    }
    return this.deps.reserveAutomatic(record.target, record.atTurnId, options).then((result) => {
      if (result.outcome === "already_claimed") {
        throw new AutomaticTargetSkip("already_claimed", result.claim);
      }
      return result.job;
    });
  }

  private makeRunDeps(record: RunRecord): PaintRunDeps {
    const jobIsCurrent = (job: ArtJobStart) =>
      this.isRecordCurrent(record) && record.job !== null && record.job.jobId === job.jobId;
    return {
      isCurrent: jobIsCurrent,
      canStartStep: () => this.continuationAllowed(record),
      canStartPaid: () => this.continuationAllowed(record),
      reviewBeforeSend: () => this.context?.reviewBeforeSend === true,
      heartbeat: async (job) => {
        if (this.isRecordCurrent(record)) record.heartbeatFailed = false;
        await this.deps.heartbeat(job);
      },
      preview: (job) => this.deps.preview(job),
      generate: async (job) => {
        this.paidCallsInFlight += 1;
        try {
          return await this.deps.generate(job);
        } finally {
          this.paidCallsInFlight -= 1;
          this.maybeFinalizeDetach();
        }
      },
      commit: (job, image) => this.commitWithRecovery(record, job, image),
      backgroundHeartbeatFailed: (job) => jobIsCurrent(job) && record.heartbeatFailed,
      confirmReview: (job, prompt, negativePrompt) =>
        new Promise<boolean>((resolve) => {
          if (!jobIsCurrent(job)) {
            resolve(false);
            return;
          }
          // Parked ready-review state: the exact job and prompt survive context
          // updates until an explicit confirm or decline. The heartbeat stops
          // while parked so the one-reservation server frees up at the
          // reservation's normal TTL — bounded, never forever. Confirm
          // revalidates with a fresh heartbeat before any paid request.
          record.disposition = "ready_review";
          record.review = { prompt, negativePrompt, resolve };
          this.stopHeartbeat();
          this.setTargetStatus(record, {
            kind: "ready_review",
            message: AUTO_COPY.readyToReview,
            actionLabel: null,
            detail: null,
          });
          this.emit();
        }),
      onPhase: (_phase, stepIndex) => {
        if (this.isRecordCurrent(record)) record.stepIndex = stepIndex;
      },
      onJob: (job, stepIndex) => {
        if (!this.isRecordCurrent(record)) return;
        record.stepIndex = stepIndex;
        this.installJob(record, job);
      },
      onRetain: (image) => {
        if (this.isRecordCurrent(record)) record.retainedImage = image;
      },
      onStepCommitted: async (stepIndex, result) => {
        if (!this.isRecordCurrent(record)) return;
        if (result.asset.kind === "portrait") record.headAssetId = result.asset.id;
        // Inter-step boundary: the committed step's reservation is settled
        // server-side, so its heartbeat stops before the next reserve.
        if (stepIndex < record.plan.length - 1) this.stopHeartbeat();
      },
    };
  }

  private installJob(record: RunRecord, job: ArtJobStart): void {
    this.stopHeartbeat();
    record.job = job;
    record.heartbeatFailed = false;
    this.startHeartbeat(record, job);
  }

  private isRecordCurrent(record: RunRecord): boolean {
    return !this.disposed && this.current === record;
  }

  // Background heartbeat: runs through review, the paid request, retained bytes,
  // and parked holds. A beat failure only records the flag the shared runner reads
  // at settle time; the pre-request heartbeat remains the paid-call gate.
  private startHeartbeat(record: RunRecord, job: ArtJobStart): void {
    const ms = Math.max(1_000, job.heartbeatAfterMs);
    this.heartbeatTimer = this.deps.setInterval(() => {
      void this.deps.heartbeat(job).catch(() => {
        if (this.isRecordCurrent(record) && record.job?.jobId === job.jobId) {
          record.heartbeatFailed = true;
        }
      });
    }, ms);
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer !== null) {
      this.deps.clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private commitWithRecovery(record: RunRecord, job: ArtJobStart, image: string): Promise<ArtCommitResult> {
    return commitReservedPaintingWithRecovery(job, image, {
      isCurrent: () => this.isRecordCurrent(record) && record.job?.jobId === job.jobId,
      commit: async (revision) => {
        this.paidCallsInFlight += 1;
        try {
          return await this.deps.commitAtRevision(job, image, revision);
        } finally {
          this.paidCallsInFlight -= 1;
          this.maybeFinalizeDetach();
        }
      },
      refresh: async () => (await this.doRefresh()).campaignRevision,
    });
  }

  // --- Outcome handling ------------------------------------------------------

  // Outcome handling runs with the record still installed (occupied) and clears
  // or parks it only at the very end, synchronously.
  private async handleOutcome(record: RunRecord, result: PaintRunResult): Promise<void> {
    if (result.status === "completed") {
      this.completeRecord(record);
      await this.finishCompleted(record);
      return;
    }
    if (result.status === "stale") {
      this.dropStale(record);
      return;
    }
    await this.handleStepFailure(record, result);
  }

  // The shared completion tail: refresh, then release the record and continue
  // the queue. A refresh failure after a successful commit never becomes a
  // second paid request; it halts honestly with a reload notice.
  // The shared completion tail for every successful run, including explicit
  // recoveries: a successful explicit recovery (retry generation or same-byte
  // Save, including a head continuation) clears a durable stop explicitly —
  // an automatic commit never clears it server-side, and claims are never
  // touched — then refreshes, releases the record, and continues the queue.
  private async finishCompleted(record: RunRecord): Promise<void> {
    if (this.detached) {
      // Navigation detach: the in-flight paid request already committed through
      // the campaign-bound server path. No refresh, no stop-clear, no next
      // target — release the record and let maybeFinalizeDetach dispose.
      this.stopHeartbeat();
      record.job = null;
      record.retainedImage = null;
      this.current = null;
      this.emit();
      return;
    }
    if (record.explicitRecovery) {
      await this.clearStoppedExplicitly();
      if (!this.isRecordCurrent(record)) return;
    }
    try {
      await this.doRefresh();
    } catch {
      if (!this.isRecordCurrent(record)) return;
      this.surfaceNotice(record, "refresh_failed", AUTO_COPY.haltedRefresh);
    }
    if (!this.isRecordCurrent(record)) return;
    this.current = null;
    this.emit();
    this.requestPump();
  }

  private dropStale(record: RunRecord): void {
    this.clearCurrent(record);
    this.emit();
    this.requestPump();
  }

  private async handleStepFailure(record: RunRecord, result: StepFailedResult): Promise<void> {
    const outcome = result.outcome;
    record.stepIndex = result.stepIndex;
    record.headAssetId = result.summary.headAssetId;
    switch (outcome.status) {
      case "reservation-error": {
        const classified = classifyAutoReserveFailure(outcome.cause);
        if (classified.kind === "skip") {
          this.skipRecord(record);
          return;
        }
        if (classified.kind === "busy") {
          // A second tab or device holds the one campaign reservation. Skip
          // this target for this head (the settled cache clears on the next
          // head change and the target is re-planned), continue with the next
          // planned target, and surface the honest notice. No durable stop, no
          // halt, no loop.
          this.notice = { kind: "busy_skipped", message: AUTO_COPY.busySkipped };
          this.announceWith(AUTO_COPY.busySkipped);
          this.skipRecord(record);
          return;
        }
        if (classified.kind === "adopt_stopped") {
          await this.adoptStopped(record);
          return;
        }
        if (classified.kind === "connection_lost") {
          await this.failConnectionLost(record, outcome.cause);
          return;
        }
        if (classified.kind === "gate_closed") {
          // Disabled or uninitialized server-side: adopt fresh state and let the
          // derived gates decide; no stop is recorded here.
          try {
            await this.doRefresh();
          } catch {
            if (!this.isRecordCurrent(record)) return;
            this.parkHalted(record, haltDisplay(AUTO_COPY.haltedReserve, outcome.cause), outcome.job ?? null);
            return;
          }
          if (!this.isRecordCurrent(record)) return;
          this.clearCurrent(record);
          this.emit();
          this.requestPump();
          return;
        }
        // Transient or malformed: fail closed in memory with no durable stop. A
        // reservation that existed (pre-request heartbeat failure) gets its own
        // honest copy and keeps its own job for the explicit retry.
        const display = this.stepFailureDisplay(record, result, "reservation", outcome.cause);
        this.parkHalted(
          record,
          display.kind === "halted" && outcome.job !== undefined
            ? { ...display, message: AUTO_COPY.haltedHeartbeat }
            : display,
          outcome.job ?? null,
        );
        return;
      }
      case "preview-error":
      case "generation-error": {
        const classified = classifyAutoReserveFailure(outcome.cause);
        if (classified.kind === "connection_lost") {
          await this.failConnectionLost(record, outcome.cause);
          return;
        }
        await this.confirmConnectionThenFail(
          record,
          result,
          outcome.cause,
          outcome.status === "generation-error" ? "generate" : "preview",
        );
        return;
      }
      case "discarded": {
        // Prompt mismatch: the charged image was discarded. Fail closed like a
        // generation failure; the detail carries the honest mismatch copy.
        await this.failWithStop(
          record,
          this.stepFailureDisplay(record, result, "compatibility", outcome.message),
          record.job,
          "generation_failed",
        );
        return;
      }
      case "commit-error": {
        if (!commitFailureCanRetry(outcome.cause)) {
          // Permanent refusal: no endless Save offering; a committed head is
          // preserved in the parked record.
          const display = this.stepFailureDisplay(record, result, "commit_invalid", outcome.cause);
          this.parkHalted(record, { ...display, actionLabel: null }, null);
          return;
        }
        this.parkHeld(
          record,
          outcome.job,
          outcome.image,
          this.stepFailureDisplay(record, result, "commit", outcome.cause),
        );
        return;
      }
      case "held": {
        this.parkHeld(
          record,
          outcome.job,
          outcome.image,
          this.stepFailureDisplay(record, result, "held", null),
        );
        return;
      }
      case "review-declined": {
        if (record.expiredConfirmRecovery) {
          // Confirm found the parked reservation expired. The player's explicit
          // Confirm authorizes one fresh MANUAL reservation and at most one paid
          // request for the same target. The old run stops honestly; the fresh
          // run re-plans from the current step with no inherited job.
          record.expiredConfirmRecovery = false;
          record.manual = true;
          record.explicitRecovery = true;
          await this.driveRecord(record, {
            stepIndex: record.stepIndex,
            headAssetId: record.headAssetId,
            firstJob: null,
          });
          return;
        }
        // A declined review makes no paid call and parks the record: no spin, no
        // repeated reserve. The target is settled for this head.
        this.noteSettled(record);
        this.parkPaused(record, "review_declined", null, AUTO_COPY.pausedReview, false);
        return;
      }
      case "step-callback-error": {
        // The commit succeeded server-side. Never repaint the committed step: the
        // parked recovery continues AFTER it.
        record.stepIndex = result.stepIndex + 1;
        this.parkHalted(
          record,
          this.stepFailureDisplay(record, result, "step-callback", outcome.cause),
          null,
        );
        return;
      }
      case "gate-closed": {
        // The runner stopped at a gate hook. The captured block decides the
        // policy: currency violations take their distinct policies, ordinary
        // gate closures park for an automatic continuation on reopening.
        const block = record.stopReason ?? this.evaluateContinuation(record);
        record.stopReason = null;
        if (block.kind === "ok") {
          // Defensive: the gate reopened before handling. Park honestly; the
          // next context update continues automatically.
          this.parkPaused(record, "gate_closed", outcome.job, AUTO_COPY.gatePaused, false);
          return;
        }
        await this.applyContinuationBlock(record, block, outcome.job);
        return;
      }
      case "stale": {
        this.dropStale(record);
        return;
      }
    }
  }

  // One copy policy for every step failure. Partial failures (a committed head
  // followed by a full-body step failure) and permanent commit refusals go through
  // the shared personPaintErrorDisplay selector, so they never claim existing art
  // is unchanged and keep the honest recovery action; other failures use the
  // binding AUTO_COPY design copy below.
  private stepFailureDisplay(
    record: RunRecord,
    result: StepFailedResult,
    failure: PersonPaintFailureKind,
    cause: unknown,
  ): FailureDisplay {
    const stepIndex = result.stepIndex;
    const headAssetId = result.summary.headAssetId;
    const detail = paintCauseMessage(cause);
    const step = record.plan[stepIndex];
    const isFullBodyStep = step !== undefined && step.kind === "figure" && step.framing === "full-body";
    const partial = isFullBodyStep && headAssetId !== null;
    if (partial || failure === "commit_invalid") {
      const display = personPaintErrorDisplay({
        isFullBodyStep,
        headCommitted: headAssetId !== null,
        hasRemainingSteps: stepIndex < record.plan.length - 1,
        failure,
        cause,
      });
      return {
        kind: partial ? "two_image_partial" : "commit_failed",
        message: display.message,
        // Returned-byte states (transient commit failure, heartbeat hold) use the
        // binding "Save painting" action, consistently after a failed Save too;
        // "Paint the full body" is only for failures that need a NEW full-body
        // request (generation, preview, reservation).
        actionLabel:
          partial && (failure === "commit" || failure === "held")
            ? AUTO_COPY.commitFailedAction
            : display.retryLabel,
        // A partial prompt mismatch never repeats the shared mismatch cause as
        // detail: that cause claims existing art is unchanged, which is false
        // once a head committed. The message already carries the honest
        // saved-head and discarded-bytes meaning.
        detail: partial && failure === "compatibility" ? null : detail,
      };
    }
    const [kind, message, actionLabel] = NON_PARTIAL_DISPLAY[failure];
    return { kind, message, actionLabel, detail };
  }

  private isPartialFullBody(record: RunRecord, stepIndex: number, headAssetId: string | null): boolean {
    const step = record.plan[stepIndex];
    return (
      step !== undefined && step.kind === "figure" && step.framing === "full-body" && headAssetId !== null
    );
  }

  // Completion side effects; the record itself stays installed until the outcome
  // handler finishes (occupancy through refresh and stop work).
  private completeRecord(record: RunRecord): void {
    this.stopHeartbeat();
    record.job = null;
    record.retainedImage = null;
    record.review = null;
    this.noteSettled(record);
    this.clearTargetStatus(record.target);
    this.announce();
  }

  // already_claimed and automatic_target_ineligible are target skips: settle the
  // target for this head, record no stop, continue with the next planned target.
  private skipRecord(record: RunRecord): void {
    this.noteSettled(record);
    this.clearCurrent(record);
    this.emit();
    this.requestPump();
  }

  // Capacity (or any server-side stop) answers automatic_stopped: adopt the server
  // state through a refresh, with no duplicate paid request.
  private async adoptStopped(record: RunRecord): Promise<void> {
    try {
      await this.doRefresh();
    } catch {
      if (!this.isRecordCurrent(record)) return;
      // Clear first: clearCurrent drops the target's status line, so the
      // surfaced notice is written after it and survives.
      this.clearCurrent(record);
      this.surfaceNotice(record, "adopt_failed", AUTO_COPY.adoptRefreshFailed);
      this.emit();
      return;
    }
    if (!this.isRecordCurrent(record)) return;
    this.clearCurrent(record);
    this.emit();
    this.requestPump();
  }

  // The policy for a blocked continuation. Currency violations never re-drive
  // the old reserved request: a removed connection takes the durable
  // connection_lost stopped policy, a replaced connection halts with its own
  // copy and no reusable job, and a head null/change drops the run honestly so
  // the pump re-plans at the current head against the chain-scoped claims.
  // Ordinary gate closures park for an automatic continuation on reopening.
  private async applyContinuationBlock(
    record: RunRecord,
    block: Exclude<ContinuationBlock, { kind: "ok" }>,
    job: ArtJobStart | null,
  ): Promise<void> {
    if (!this.isRecordCurrent(record)) return;
    if (block.kind === "connection_removed") {
      await this.failConnectionLost(record, null);
      return;
    }
    if (block.kind === "connection_changed") {
      const partial = this.isPartialFullBody(record, record.stepIndex, record.headAssetId);
      this.parkHalted(
        record,
        {
          kind: partial ? "two_image_partial" : "halted",
          message: partial
            ? `${HEAD_SAVED_FULL_BODY_FAILED_COPY} The Image connection changed during automatic painting. No further image was requested.`
            : AUTO_COPY.haltedConnectionChanged,
          actionLabel: partial ? AUTO_COPY.twoImagePartialAction : AUTO_COPY.retryAction,
          detail: null,
        },
        null,
      );
      return;
    }
    if (block.kind === "head_changed") {
      // The head moved on mid-run. Surface the outcome on the target's own
      // status line (visible at its Paint control) and through the live
      // region, once. A committed head is preserved; a skipped full body says
      // so honestly. Any byte-less automatic reservation is released before
      // re-planning so the next reserve does not get busy against our own
      // released record.
      const partial = this.isPartialFullBody(record, record.stepIndex, record.headAssetId);
      const message = partial ? AUTO_COPY.fullBodySkippedAfterHead : AUTO_COPY.headChangedAfterReview;
      this.notice = { kind: "head_changed", message };
      const releaseJob = job !== null && !record.manual && record.retainedImage === null ? job : null;
      if (releaseJob !== null) {
        this.pendingRelease = true;
        try {
          await this.deps.releaseAutomatic(releaseJob);
        } catch {
          // Release failed: fail closed. Clear with status but do not pump.
          this.pendingRelease = false;
          if (this.isRecordCurrent(record)) {
            this.clearCurrent(record);
            this.targetStatuses[autoTargetKey(record.target)] = {
              kind: partial ? "two_image_partial" : "halted",
              target: record.target,
              personName: this.personNameFor(record.target),
              message,
              actionLabel: null,
              detail: null,
              startedAt: null,
            };
            this.announceWith(message);
            this.emit();
          }
          return;
        }
        this.pendingRelease = false;
      }
      if (!this.isRecordCurrent(record)) return;
      this.clearCurrent(record);
      this.targetStatuses[autoTargetKey(record.target)] = {
        kind: partial ? "two_image_partial" : "halted",
        target: record.target,
        personName: this.personNameFor(record.target),
        message,
        actionLabel: null,
        detail: null,
        startedAt: null,
      };
      this.announceWith(message);
      this.emit();
      this.requestPump();
      return;
    }
    if (block.reason === "stopped") {
      await this.adoptStopped(record);
      return;
    }
    if (block.reason === "disabled") {
      // The player turned automatic painting off mid-run: stop honestly, keep
      // any committed head, and drop the reservation.
      this.clearCurrent(record);
      this.emit();
      return;
    }
    // Any other closed gate (an unrelated dialog, navigation, hidden art, an
    // incompatible Engine): park for an automatic continuation on reopening. A
    // manual-dialog yield stops the pre-paid heartbeat so the one-reservation
    // server frees up at the reservation's normal TTL (bounded); the job
    // reference is kept for a continuation within that TTL.
    this.parkPaused(record, "gate_closed", job, AUTO_COPY.gatePaused, block.reason === "dialog_open");
  }

  // Parks a halted record with a durable stop: the shared display policy on the
  // target, the stop recorded through the art-auto CAS (enabled state and claims
  // preserved), and the record parked for the explicit retry. No automatic retry.
  private async failWithStop(
    record: RunRecord,
    display: FailureDisplay,
    job: ArtJobStart | null,
    reason: ArtAutoStopReason,
  ): Promise<void> {
    this.noteSettled(record);
    this.parkHalted(record, display, job);
    const recorded = await this.recordStop(record, reason);
    record.stopRecorded = recorded;
    if (!this.isRecordCurrent(record)) return;
    if (!recorded) {
      // The durable stop write failed. Keep the parked failure entry intact —
      // its kind, message, recovery action, and cause detail — and carry the
      // notice in the detail slot, so the failure reason and the stop notice
      // both stay visible on the status line. The live region announces the
      // notice once.
      this.notice = { kind: "stop_unrecorded", message: AUTO_COPY.stopUnrecorded };
      const key = autoTargetKey(record.target);
      const parked = this.targetStatuses[key];
      if (parked !== undefined) {
        this.targetStatuses[key] = {
          ...parked,
          detail:
            parked.detail !== null
              ? `${parked.detail} ${AUTO_COPY.stopUnrecorded}`
              : AUTO_COPY.stopUnrecorded,
        };
      }
      this.announceWith(AUTO_COPY.stopUnrecorded);
    }
    this.emit();
  }

  private async failConnectionLost(record: RunRecord, cause: unknown): Promise<void> {
    // Partial policy: after a committed head the copy never claims existing art
    // is unchanged.
    const message = this.isPartialFullBody(record, record.stepIndex, record.headAssetId)
      ? `${HEAD_SAVED_FULL_BODY_FAILED_COPY} The Image connection is unavailable. Choose another in Campaign settings.`
      : AUTO_COPY.connectionGone;
    await this.failWithStop(
      record,
      { kind: "connection_gone", message, actionLabel: null, detail: paintCauseMessage(cause) },
      null,
      "connection_lost",
    );
  }

  // Preview and generation failures from the Engine gateway arrive as plain Errors
  // with Engine-controlled text, so connection loss is CONFIRMED through a refresh
  // read instead of message parsing: a removed connection records connection_lost;
  // a changed connection (a deliberate settings change) halts in memory; an
  // unchanged connection takes the phase's default path.
  private async confirmConnectionThenFail(
    record: RunRecord,
    result: StepFailedResult,
    cause: unknown,
    phase: "preview" | "generate",
  ): Promise<void> {
    let currentConnection: string | null | undefined;
    try {
      const fresh = await this.doRefresh();
      currentConnection = fresh.campaign.imageConnectionId ?? null;
    } catch {
      if (!this.isRecordCurrent(record)) return;
      currentConnection = this.context?.campaign.imageConnectionId;
    }
    if (!this.isRecordCurrent(record)) return;
    if (record.connectionId !== null && currentConnection === null) {
      await this.failConnectionLost(record, cause);
      return;
    }
    if (
      record.connectionId !== null &&
      currentConnection !== undefined &&
      currentConnection !== record.connectionId
    ) {
      // Distinct policy: the retained job belongs to the old connection and is
      // never re-driven; the explicit retry re-bases and reserves fresh.
      const partial = this.isPartialFullBody(record, record.stepIndex, record.headAssetId);
      this.parkHalted(
        record,
        {
          kind: partial ? "two_image_partial" : "halted",
          message: partial
            ? `${HEAD_SAVED_FULL_BODY_FAILED_COPY} The Image connection changed during automatic painting. No further image was requested.`
            : AUTO_COPY.haltedConnectionChanged,
          actionLabel: partial ? AUTO_COPY.twoImagePartialAction : AUTO_COPY.retryAction,
          detail: paintCauseMessage(cause),
        },
        null,
      );
      return;
    }
    if (phase === "generate") {
      await this.failWithStop(
        record,
        this.stepFailureDisplay(record, result, "generation", cause),
        record.job,
        "generation_failed",
      );
      return;
    }
    this.parkHalted(record, this.stepFailureDisplay(record, result, "preview", cause), record.job);
  }

  // Commit failure or background-heartbeat hold: retain the exact job and bytes,
  // stop the heartbeat so the one-reservation server frees up at the normal TTL
  // (bounded, never forever), and show the Save action. Save revalidates with a
  // fresh heartbeat before committing; an expired reservation takes a fresh
  // MANUAL reserve and commits the same retained bytes with no new generation.
  // No durable stop and no new generation.
  private parkHeld(record: RunRecord, job: ArtJobStart, image: string, display: FailureDisplay): void {
    this.stopHeartbeat();
    record.disposition = "held";
    record.job = job;
    record.retainedImage = image;
    record.review = null;
    record.failure = null;
    record.pausedReason = null;
    this.setTargetStatus(record, display);
    this.emit();
  }

  // Parks a halted record with its own recovery data at the record's current step.
  // The heartbeat stops and the active job drops; the failure keeps this run's own
  // job for the explicit retry while unexpired.
  private parkHalted(record: RunRecord, display: FailureDisplay, job: ArtJobStart | null): void {
    this.stopHeartbeat();
    record.job = null;
    record.retainedImage = null;
    record.review = null;
    record.disposition = "halted";
    record.pausedReason = null;
    record.failure = {
      kind: display.kind,
      message: display.message,
      actionLabel: display.actionLabel,
      detail: display.detail,
      stepIndex: record.stepIndex,
      headAssetId: record.headAssetId,
      job,
    };
    this.setTargetStatus(record, display);
    this.emit();
  }

  // Parks a paused record. A declined review drops its reservation (no paid call
  // will follow it) and keeps the explicit Resume action. An ordinary gate closure
  // parks for an AUTOMATIC continuation on reopening (no Resume needed): a
  // manual-dialog yield stops the pre-paid heartbeat so the one-reservation
  // server frees up at the reservation's normal TTL — bounded, never forever —
  // while the job reference is kept for a continuation within that TTL; other
  // gates keep the heartbeat so the continuation succeeds whenever they reopen.
  private parkPaused(
    record: RunRecord,
    reason: "review_declined" | "gate_closed",
    job: ArtJobStart | null,
    message: string,
    yieldReservation: boolean,
  ): void {
    if (job === null || reason === "review_declined" || yieldReservation) this.stopHeartbeat();
    record.job = reason === "review_declined" ? null : job;
    record.disposition = "paused";
    record.pausedReason = reason;
    record.review = null;
    record.retainedImage = null;
    record.failure = null;
    this.notice = { kind: reason, message };
    this.setTargetStatus(record, {
      kind: "paused",
      message,
      actionLabel: reason === "review_declined" ? AUTO_COPY.resumeAction : null,
      detail: null,
    });
    this.emit();
  }

  // --- Durable stop recording and clearing -----------------------------------

  // Records a stop through the art-auto CAS, preserving the enabled state and every
  // claim (claims are server-side and never sent). One retry against the latest
  // revision after a CAS miss; any failure fails closed in memory.
  private async recordStop(record: RunRecord, reason: ArtAutoStopReason): Promise<boolean> {
    const view = this.context?.artAuto;
    if (view === null || view === undefined) return false;
    const stopped: ArtAutoStopped = { reason, at: this.deps.now() };
    const write = (current: ArtAutoView) =>
      this.deps.putArtAuto({
        expectedRevision: current.revision,
        paintAutomatically: current.artAuto.paintAutomatically,
        stopped,
      });
    try {
      const saved = await write(view);
      if (this.isRecordCurrent(record)) this.mergeArtAuto(saved, view.revision);
      return true;
    } catch (cause) {
      if (!isRevisionConflict(cause) || !this.isRecordCurrent(record)) return false;
      try {
        await this.doRefresh();
      } catch {
        return false;
      }
      if (!this.isRecordCurrent(record)) return false;
      const again = this.context?.artAuto;
      if (again === null || again === undefined) return false;
      try {
        const saved = await write(again);
        if (this.isRecordCurrent(record)) this.mergeArtAuto(saved, again.revision);
        return true;
      } catch {
        return false;
      }
    }
  }

  // Clears a recorded stop through the defined API only (PUT stopped: null; claims
  // untouched). Refreshes first so a server-side clear (manual commit, connection
  // change) is seen and no redundant write happens.
  private async clearStoppedExplicitly(): Promise<void> {
    try {
      await this.doRefresh();
    } catch {
      // Fall through to the PUT with the known revision.
    }
    if (this.disposed) return;
    const view = this.context?.artAuto;
    if (view === null || view === undefined || view.artAuto.stopped === null) {
      this.emit();
      return;
    }
    const clear = (current: ArtAutoView) =>
      this.deps.putArtAuto({
        expectedRevision: current.revision,
        paintAutomatically: current.artAuto.paintAutomatically,
        stopped: null,
      });
    try {
      this.mergeArtAuto(await clear(view), view.revision);
    } catch (cause) {
      if (!isRevisionConflict(cause)) return;
      try {
        await this.doRefresh();
      } catch {
        return;
      }
      if (this.disposed) return;
      const again = this.context?.artAuto;
      if (again === null || again === undefined || again.artAuto.stopped === null) return;
      try {
        this.mergeArtAuto(await clear(again), again.revision);
      } catch {
        // Honest: the stop stays recorded and visible.
      }
    }
    this.emit();
  }

  // Fenced merge of a PUT response: only merges when the live context still carries
  // the exact revision the write was based on, so a newer caller push or refresh is
  // never regressed by an older write completing late.
  private mergeArtAuto(saved: ArtAutoView, baseRevision: number): void {
    if (this.context === null) return;
    if (this.context.artAuto === null || this.context.artAuto.revision !== baseRevision) return;
    this.context = { ...this.context, artAuto: saved };
  }

  // Epoch-fenced refresh: only the latest initiated refresh merges, and only the
  // server-owned fields merge into the LATEST context — caller-owned gates, head,
  // and review values are never restored from a stale snapshot.
  private async doRefresh(): Promise<AutoRefreshedState> {
    const ctx = this.context;
    if (ctx === null) throw new Error("No campaign context.");
    const epoch = ++this.refreshEpoch;
    const fresh = await this.deps.refresh(ctx.headTurn?.id ?? null);
    if (!this.disposed && epoch === this.refreshEpoch && this.context !== null) {
      this.context = {
        ...this.context,
        campaignRevision: fresh.campaignRevision,
        campaign: fresh.campaign,
        artView: fresh.artView,
        artAuto: fresh.artAuto,
      };
      this.emit();
    }
    return fresh;
  }

  // --- View state ------------------------------------------------------------

  // A new head Turn (a new Turn or a sibling line) resets the in-memory per-target
  // cache: every target is re-evaluated and the chain-scoped server claims decide
  // The job whose server reservation may still be live and byte-less for this
  // record: the active job, or the failed step's retained job. Null when no
  // reservation could be occupying the book — retained paid bytes, manual
  // mode, or no job at all all mean no automatic release is attempted.
  private byteLessJobFor(record: RunRecord): ArtJobStart | null {
    if (record.retainedImage !== null) return null; // paid bytes retained: never release
    if (record.manual) return null; // manual reservations are not auto-released
    return record.job ?? record.failure?.job ?? null;
  }

  // durable suppression. A byte-less halted, paused, or ready_review record
  // with no durable stop clears on the head change: its status line stays as
  // honest history, any byte-less automatic reservation is RELEASED through
  // the narrow server seam before re-planning (so the next reserve does not
  // get busy against our own released record), and the pump re-plans under the
  // new head. Durable stops and retained-image recovery are preserved.
  //
  // The record clears SYNCHRONOUSLY so a racing user action (Confirm, Save)
  // sees no record and no-ops; the release completes async and only then does
  // the pump run. A release failure fails closed: no pump, no new paid work —
  // the reservation expires at its TTL and a future context update re-plans.
  private onHeadChanged(): void {
    this.settled.clear();
    const record = this.current;
    let clearedKey: string | null = null;
    if (record !== null) {
      const hasRetainedBytes = record.retainedImage !== null;
      const hasDurableStop = record.stopRecorded || (this.context?.artAuto?.artAuto.stopped ?? null) !== null;
      const isClearable =
        (record.disposition === "halted" ||
          record.disposition === "paused" ||
          record.disposition === "ready_review") &&
        !hasRetainedBytes &&
        !hasDurableStop;
      if (isClearable) {
        const job = this.byteLessJobFor(record);
        clearedKey = autoTargetKey(record.target);
        this.notice = { kind: "head_changed", message: AUTO_COPY.headChangedAfterReview };
        this.clearCurrent(record, true);
        if (job !== null) {
          this.pendingRelease = true;
          void this.releaseThenPump(job);
        }
      }
    }
    const keepKey = this.current !== null ? autoTargetKey(this.current.target) : clearedKey;
    for (const key of Object.keys(this.targetStatuses)) {
      if (key !== keepKey) delete this.targetStatuses[key];
    }
  }

  // Releases a byte-less automatic reservation, then re-plans. On release
  // failure the pump does not run: the reservation expires at its TTL and a
  // future context update re-plans. No paid work starts against a potentially
  // busy server.
  private async releaseThenPump(job: ArtJobStart): Promise<void> {
    try {
      await this.deps.releaseAutomatic(job);
    } catch {
      this.pendingRelease = false;
      this.emit();
      return;
    }
    this.pendingRelease = false;
    this.emit();
    this.requestPump();
  }

  // Caches a settlement only while the head still matches the run's planning head;
  // after a head change the server claims decide instead.
  private noteSettled(record: RunRecord): void {
    if (record.headTurnId !== (this.context?.headTurn?.id ?? null)) return;
    this.settled.add(autoTargetKey(record.target));
  }

  // Clears the record and its target status line. With keepFailureHistory, a
  // durable failure kind (generation, partial, connection, commit, halted,
  // paused) stays on the target as honest history, but its action label is
  // stripped: the action belonged to the cleared record and must not remain as
  // a dead button. The history kind comes from the record's failure when one
  // exists, else from the status line's own kind, so a paused or ready-review
  // record with no FailureRecord still keeps its visible status.
  private clearCurrent(record: RunRecord, keepFailureHistory = false): void {
    this.stopHeartbeat();
    record.job = null;
    record.retainedImage = null;
    const review = record.review;
    record.review = null;
    if (review !== null) review.resolve(false);
    if (this.current === record) this.current = null;
    const key = autoTargetKey(record.target);
    const status = this.targetStatuses[key];
    const historyKind = record.failure?.kind ?? status?.kind ?? null;
    if (
      keepFailureHistory &&
      status !== undefined &&
      historyKind !== null &&
      FAILURE_HISTORY_KINDS.has(historyKind)
    ) {
      this.targetStatuses[key] = { ...status, actionLabel: null };
    } else {
      delete this.targetStatuses[key];
    }
  }

  private setRunningStatus(record: RunRecord): void {
    const personName = this.personNameFor(record.target);
    this.targetStatuses[autoTargetKey(record.target)] = {
      kind: "running",
      target: record.target,
      personName,
      message: automaticRunningCopy({
        target: record.target,
        personName,
        elapsedMs: this.deps.nowMs() - record.startedAt,
      }),
      actionLabel: null,
      detail: null,
      startedAt: record.startedAt,
    };
  }

  private setTargetStatus(record: RunRecord, display: FailureDisplay): void {
    this.targetStatuses[autoTargetKey(record.target)] = {
      kind: display.kind,
      target: record.target,
      personName: this.personNameFor(record.target),
      message: display.message,
      actionLabel: display.actionLabel,
      detail: display.detail,
      startedAt: null,
    };
  }

  private clearTargetStatus(target: ArtAssignmentTarget): void {
    delete this.targetStatuses[autoTargetKey(target)];
  }

  private personNameFor(target: ArtAssignmentTarget): string | null {
    if (target.kind === "place" || target.id === PLAYER_REF) return null;
    const npcs = this.context?.headTurn?.stateAfter.npcs ?? [];
    return npcs.find((npc) => npc.id === target.id)?.name ?? null;
  }

  // One generic announcement per completion. The copy never names the target, so
  // an unread place or person is never leaked through the live region.
  private announce(): void {
    this.announceWith(AUTO_COPY.doneAnnouncement);
  }

  // Surfaces a player-facing notice the way the head_changed outcome does: the
  // message goes on the target's own status line (rendered at its Paint
  // control) and through the live region once, while state.notice keeps the
  // hidden record. actionLabel preserves a parked record's recovery action so
  // surfacing the notice never removes the player's way out.
  private surfaceNotice(
    record: RunRecord,
    kind: string,
    message: string,
    actionLabel: string | null = null,
  ): void {
    this.notice = { kind, message };
    this.targetStatuses[autoTargetKey(record.target)] = {
      kind: "halted",
      target: record.target,
      personName: this.personNameFor(record.target),
      message,
      actionLabel,
      detail: null,
      startedAt: null,
    };
    this.announceWith(message);
  }

  // Announces a message through the existing live-region seam, once per call.
  // Used for completions and for player-facing notices (head changes, busy
  // skips, expired reservations) that must produce visible text.
  private announceWith(message: string): void {
    this.announcementSeq += 1;
    this.lastAnnouncement = {
      seq: this.announcementSeq,
      message,
      at: this.deps.nowMs(),
    };
  }

  private derivedPhase(stopped: ArtAutoStopped | null): AutoControllerPhase {
    if (this.disposed) return "disposed";
    const record = this.current;
    if (record === null) return stopped !== null ? "stopped" : "idle";
    switch (record.disposition) {
      case "running":
        return "running";
      case "ready_review":
        return "ready_review";
      case "held":
        return "held";
      case "paused":
        return "paused";
      case "halted":
        return stopped !== null ? "stopped" : "halted";
    }
  }

  private buildSnapshot(): AutoControllerState {
    const record = this.current;
    const stopped = this.context?.artAuto?.artAuto.stopped ?? null;
    return {
      phase: this.derivedPhase(stopped),
      campaignId: this.campaignId,
      activeTarget: record === null ? null : record.target,
      review:
        record?.review != null && record.job !== null
          ? {
              target: record.target,
              job: record.job,
              prompt: record.review.prompt,
              negativePrompt: record.review.negativePrompt,
              stepIndex: record.stepIndex,
            }
          : null,
      held:
        record !== null &&
        record.disposition === "held" &&
        record.job !== null &&
        record.retainedImage !== null
          ? {
              target: record.target,
              job: record.job,
              image: record.retainedImage,
              stepIndex: record.stepIndex,
              headAssetId: record.headAssetId,
            }
          : null,
      failure:
        record?.failure != null
          ? { target: record.target, atTurnId: record.atTurnId, ...record.failure }
          : null,
      stopped,
      notice: this.notice ?? (stopped !== null ? noticeForStopped(stopped) : null),
      targetStatuses: { ...this.targetStatuses },
      lastAnnouncement: this.lastAnnouncement,
    };
  }

  private emit(): void {
    this.snapshot = null;
    for (const listener of this.listeners) listener();
    this.maybeFinalizeDetach();
  }
}
