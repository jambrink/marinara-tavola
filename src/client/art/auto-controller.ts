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
import { AUTO_COPY, automaticRunGate, planAutomaticArtTargets, type AutoRunGateResult } from "./auto-plan.ts";
import {
  commitReservedPaintingWithRecovery,
  isRevisionConflict,
  type GeneratedPaintingImage,
} from "./paint-flow.ts";
import {
  PLACE_PAINT_PLAN,
  paintCauseMessage,
  runPaintPlan,
  type PaintPlanStep,
  type PaintReserveOptions,
  type PaintRunDeps,
  type PaintRunResult,
  type PortraitModeGate,
} from "./person-paint-run.ts";

// Headless automatic-painting controller (item 2, checkpoint C3a). One
// reusable state machine per campaign, built for the Tavola root wiring in the
// next checkpoint: it is NOT instantiated by any view here, exposes no UI, and
// starts no work until a caller pushes a context and the gates pass.
//
// The controller composes the existing seams and adds no third pipeline:
// - planning goes through planAutomaticArtTargets and automaticRunGate,
// - reservations go through the automatic reserve union (reserveAutomaticArtJob
//   at the wiring layer) with already_claimed and automatic_target_ineligible
//   treated as target skips,
// - every job is driven by the shared runPaintPlan runner (free preview, review
//   gate, heartbeat immediately before each paid request, exact-prompt
//   verification, byte retention, same-bytes commit recovery).
//
// All I/O, the clock, the timers, and the refresh read are injected deps, so
// the unit tests drive the whole machine with deferred promises and no browser.
// The public surface is deliberately small for React wiring later:
// updateContext / getState / subscribe plus the explicit user actions
// confirmReview / declineReview / retryFailedStep / saveHeldPainting / resume /
// dispose.

// --- Context and deps -------------------------------------------------------

// The current caller-pushed context. headTurn null suppresses planning
// structurally (earlier page, unread, or concealed staged-instant Turn); a null
// or turn-mismatched artView makes the planner return zero targets
// (paid-safety). artAuto null means the document read failed: the controller
// fails closed and runs nothing.
export interface AutoPaintContext {
  campaignId: string;
  campaignRevision: number;
  headTurn: TurnView | null;
  artView: CampaignArtView | null;
  campaign: Pick<Campaign, "playerOwner" | "npcLinks" | "imageConnectionId">;
  artAuto: ArtAutoView | null;
  lookArtShown: boolean;
  engineCompatible: boolean;
  portraitMode: PortraitModeGate;
  paintDialogOpen: boolean;
  isLivePlayPage: boolean;
  reviewBeforeSend: boolean;
}

// One refresh read after a completion (or for commit CAS recovery). The caller
// re-reads campaign detail, the art view for the given head Turn, and the
// art-auto document; the controller merges them over its live context.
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

// One quiet status per target. "running" carries startedAt so the view formats
// the real elapsed time through automaticRunningCopy; every other kind carries
// its exact copy and optional action label.
export type AutoTargetStatus =
  | {
      kind: "running";
      target: ArtAssignmentTarget;
      personName: string | null;
      startedAt: number;
    }
  | {
      kind:
        | "ready_review"
        | "generation_failed"
        | "commit_failed"
        | "two_image_partial"
        | "connection_gone"
        | "halted";
      target: ArtAssignmentTarget;
      message: string;
      actionLabel: string | null;
      detail: string | null;
    };

export type AutoControllerPhase =
  "idle" | "running" | "ready_review" | "held" | "stopped" | "halted" | "paused" | "disposed";

// A retained failure with everything the explicit user actions need. job is
// the failed step's reservation when one exists (reuse while unexpired);
// stepIndex plus headAssetId re-drive only the failed step of the plan.
export interface AutoFailureRecord {
  target: ArtAssignmentTarget;
  kind: "generation_failed" | "two_image_partial" | "connection_gone" | "halted";
  message: string;
  actionLabel: string | null;
  detail: string | null;
  plan: PaintPlanStep[];
  stepIndex: number;
  headAssetId: string | null;
  atTurnId: string;
  job: ArtJobStart | null;
}

export interface AutoHeldPainting {
  target: ArtAssignmentTarget;
  job: ArtJobStart;
  image: string;
  stepIndex: number;
  headAssetId: string | null;
  plan: PaintPlanStep[];
  atTurnId: string;
}

export interface AutoReviewHold {
  target: ArtAssignmentTarget;
  job: ArtJobStart;
  prompt: string;
  negativePrompt: string;
  stepIndex: number;
}

export interface AutoControllerState {
  phase: AutoControllerPhase;
  campaignId: string | null;
  activeTarget: ArtAssignmentTarget | null;
  review: AutoReviewHold | null;
  held: AutoHeldPainting | null;
  failure: AutoFailureRecord | null;
  stopped: ArtAutoStopped | null;
  notice: { kind: string; message: string } | null;
  targetStatuses: Readonly<Record<string, AutoTargetStatus>>;
  lastAnnouncement: { seq: number; message: string; at: number } | null;
}

// Controller-local copy for states the design table does not name. Every
// string is honest about what did and did not happen (no charge claims when no
// paid call ran) and bounded like the existing paint copy.
export const AUTO_CONTROLLER_COPY = Object.freeze({
  haltedReserve: "Automatic painting could not start. No image was requested and existing art is unchanged.",
  haltedHeartbeat:
    "Automatic painting could not keep the reservation. No image was requested and existing art is unchanged.",
  haltedPreview:
    "Automatic painting could not check the Image connection. No image was requested and existing art is unchanged.",
  haltedConnectionChanged:
    "The Image connection changed during automatic painting. No further image was requested.",
  haltedRefresh:
    "The painting was saved, but the campaign view could not refresh. Reload the campaign to see the new art.",
  adoptRefreshFailed:
    "Automatic painting stopped, but its state could not be refreshed. Reload the campaign.",
  stopUnrecorded:
    "Automatic painting stopped, but the stop could not be saved. Reload the campaign to refresh its state.",
  pausedReview: "Automatic painting paused after a declined prompt review. Resume to continue.",
  retryAction: "Paint again",
});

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
  | { kind: "adopt_stopped" }
  | { kind: "connection_lost" }
  | { kind: "gate_closed" }
  | { kind: "transient" };

const CONNECTION_ERROR_CODES: readonly string[] = [
  ROUTE_ERROR_CODES.connectionMissing,
  ROUTE_ERROR_CODES.connectionUnavailable,
];

// Structural classification of a reserve/heartbeat/commit failure. Duck-typed
// like the existing paint-flow helpers so tests can pass plain mapped shapes.
// Engine gateway errors are plain Errors with Engine-controlled text, so they
// classify as transient here; the controller confirms connection loss through
// a refresh read instead of parsing Engine messages.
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

type RunOrigin = "automatic" | "retry" | "save-continuation";

interface RunRecord {
  seq: number;
  target: ArtAssignmentTarget;
  plan: PaintPlanStep[];
  atTurnId: string;
  /** The Image connection id the run reserved under (null when none). */
  connectionId: string | null;
  campaignId: string;
  /** User-driven retries reserve fresh jobs in manual mode. */
  manual: boolean;
  origin: RunOrigin;
}

type StepFailedResult = Extract<PaintRunResult, { status: "step-failed" }>;

// --- Controller --------------------------------------------------------------

export class AutomaticPaintController {
  private readonly deps: AutoControllerDeps;
  private context: AutoPaintContext | null = null;
  private phase: AutoControllerPhase = "idle";
  private disposed = false;

  // Run identity. Every run takes a monotonically increasing seq; a stale run
  // (replaced, disposed, or campaign-switched) settles without touching state.
  private runSeq = 0;
  private activeRunSeq = 0;
  private runActive = false;
  private currentStepIndex = 0;
  private runStartedAt = 0;
  private activeTarget: ArtAssignmentTarget | null = null;

  // The one job the controller currently holds, with the campaign it belongs
  // to. Job currency is exact: jobId equality plus campaign equality.
  private activeJob: ArtJobStart | null = null;
  private activeJobCampaignId: string | null = null;
  private heartbeatTimer: unknown = null;
  private backgroundFailed = new Set<string>();

  private reviewGate: (AutoReviewHold & { resolve: (confirmed: boolean) => void }) | null = null;
  private held: AutoHeldPainting | null = null;
  private failure: AutoFailureRecord | null = null;
  private stopped: ArtAutoStopped | null = null;
  private notice: { kind: string; message: string } | null = null;
  private targetStatuses: Record<string, AutoTargetStatus> = {};
  private settled = new Set<string>();
  private announcementSeq = 0;
  private lastAnnouncement: { seq: number; message: string; at: number } | null = null;

  private pumpQueued = false;
  private pumping = false;
  private readonly listeners = new Set<() => void>();
  private snapshot: AutoControllerState | null = null;

  constructor(deps: AutoControllerDeps) {
    this.deps = deps;
  }

  // --- Public API ------------------------------------------------------------

  // Pushes the current context. Same-campaign updates re-evaluate the gates and
  // may start or continue the queue; a campaign switch drops every per-campaign
  // trace (no cross-campaign leakage) and lets an in-flight run drain as stale.
  updateContext(ctx: AutoPaintContext): void {
    if (this.disposed) return;
    const prev = this.context;
    if (prev !== null && prev.campaignId !== ctx.campaignId) {
      this.switchCampaign(ctx);
      return;
    }
    this.context = ctx;
    // A review-decline pause stays parked across ordinary context updates (no
    // reserve spin); a new head Turn or the host review preference turning off
    // clears it because the reason for the pause is gone.
    if (this.phase === "paused") {
      const headChanged = (prev?.headTurn?.id ?? null) !== (ctx.headTurn?.id ?? null);
      if (headChanged || ctx.reviewBeforeSend === false) {
        this.phase = "idle";
        this.notice = null;
      }
    }
    this.emit();
    this.requestPump();
  }

  getState(): AutoControllerState {
    if (this.snapshot === null) this.snapshot = this.buildSnapshot();
    return this.snapshot;
  }

  // React-style subscription: the listener invalidates, the view reads
  // getState(). Returns the unsubscribe function.
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  // Explicit review actions for the parked ready-review state. Confirm lets the
  // shared runner proceed to the paid request; decline resolves the gate with
  // no paid call and parks the queue (never spins or re-reserves).
  confirmReview(): void {
    const gate = this.reviewGate;
    if (gate === null || this.disposed) return;
    this.reviewGate = null;
    this.phase = "running";
    // The running line keeps its original startedAt: the review hold does not
    // reset the elapsed time the player sees.
    this.setRunningStatus(gate.target, this.runStartedAt);
    gate.resolve(true);
    this.emit();
  }

  declineReview(): void {
    const gate = this.reviewGate;
    if (gate === null || this.disposed) return;
    this.reviewGate = null;
    gate.resolve(false);
    this.emit();
  }

  // User-driven retry: re-drives the failed step only. The retained automatic
  // reservation is reused while unexpired (its commit will not clear a stop
  // server-side, so success clears stopped explicitly); otherwise a fresh
  // MANUAL reserve is made, which claims never block.
  async retryFailedStep(): Promise<void> {
    const failure = this.failure;
    const ctx = this.context;
    if (failure === null || ctx === null || this.disposed || this.runActive) return;
    if (failure.actionLabel === null) return;
    const reuse =
      failure.job !== null && this.deps.nowMs() < Date.parse(failure.job.expiresAt) ? failure.job : null;
    const record: RunRecord = {
      seq: ++this.runSeq,
      target: failure.target,
      plan: failure.plan,
      atTurnId: failure.atTurnId,
      connectionId: ctx.campaign.imageConnectionId ?? null,
      campaignId: ctx.campaignId,
      manual: reuse === null,
      origin: "retry",
    };
    await this.runTarget(record, {
      startStepIndex: failure.stepIndex,
      headAssetId: failure.headAssetId,
      firstJob: reuse,
    });
  }

  // Save action for a held painting: commits the SAME job and bytes with CAS
  // recovery and no new generation. A recovered head continues to the full
  // body while the gates still pass; a recovered last step completes the target.
  async saveHeldPainting(): Promise<void> {
    const held = this.held;
    const ctx = this.context;
    if (held === null || ctx === null || this.disposed || this.runActive) return;
    let commitResult: ArtCommitResult;
    try {
      commitResult = await this.commitWithRecovery(held.job, held.image);
    } catch (cause) {
      // Still held: keep the exact job and bytes and an honest detail.
      if (this.held === held) {
        const partial = held.headAssetId !== null;
        this.setTargetStatus({
          kind: partial ? "two_image_partial" : "commit_failed",
          target: held.target,
          message: partial ? AUTO_COPY.twoImagePartial : AUTO_COPY.commitFailed,
          actionLabel: AUTO_COPY.commitFailedAction,
          detail: paintCauseMessage(cause),
        });
        this.emit();
      }
      return;
    }
    if (this.held !== held) return;
    this.stopHeartbeat();
    this.setActiveJob(null, null);
    this.held = null;
    const headAssetId = commitResult.asset.kind === "portrait" ? commitResult.asset.id : held.headAssetId;
    const nextStepIndex = held.stepIndex + 1;
    if (nextStepIndex < held.plan.length) {
      const gate = this.currentGate();
      if (gate.ok) {
        // A recovered head continues to full body as the same automatic run.
        const record: RunRecord = {
          seq: ++this.runSeq,
          target: held.target,
          plan: held.plan,
          atTurnId: held.atTurnId,
          connectionId: ctx.campaign.imageConnectionId ?? null,
          campaignId: ctx.campaignId,
          manual: false,
          origin: "save-continuation",
        };
        await this.runTarget(record, { startStepIndex: nextStepIndex, headAssetId, firstJob: null });
        return;
      }
      // Gates closed at the boundary: park honestly with the full-body-only
      // action instead of starting paid work against closed gates.
      this.failure = {
        target: held.target,
        kind: "two_image_partial",
        message: AUTO_COPY.twoImagePartial,
        actionLabel: AUTO_COPY.twoImagePartialAction,
        detail: null,
        plan: held.plan,
        stepIndex: nextStepIndex,
        headAssetId,
        atTurnId: held.atTurnId,
        job: null,
      };
      this.setTargetStatus({
        kind: "two_image_partial",
        target: held.target,
        message: AUTO_COPY.twoImagePartial,
        actionLabel: AUTO_COPY.twoImagePartialAction,
        detail: null,
      });
      this.phase = "idle";
      this.emit();
      this.requestPump();
      return;
    }
    // The held step was the last one: the target completes on the same bytes.
    this.settled.add(autoTargetKey(held.target));
    this.clearTargetStatus(held.target);
    this.announce();
    this.phase = "idle";
    try {
      await this.doRefresh();
    } catch {
      // A successful commit plus a refresh failure never becomes a second paid
      // request: the target stays settled and the controller halts honestly.
      this.phase = "halted";
      this.notice = { kind: "refresh_failed", message: AUTO_CONTROLLER_COPY.haltedRefresh };
    }
    this.emit();
    this.requestPump();
  }

  // Resume clears a recorded stop through the defined API (PUT stopped: null,
  // claims untouched) and unparks an in-memory halt or review pause. The
  // failure line stays on its target as honest history.
  async resume(): Promise<void> {
    if (this.disposed) return;
    await this.clearStoppedExplicitly();
    if (this.phase === "stopped" || this.phase === "halted" || this.phase === "paused") {
      this.phase = "idle";
      this.notice = null;
      this.emit();
      this.requestPump();
    }
  }

  // Unmount cleanup: stops the heartbeat, declines any parked review (no paid
  // call), drops retained bytes, and makes every in-flight job stale so late
  // generations neither retain nor commit.
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.stopHeartbeat();
    this.setActiveJob(null, null);
    const gate = this.reviewGate;
    this.reviewGate = null;
    if (gate !== null) gate.resolve(false);
    this.held = null;
    this.phase = "disposed";
    this.listeners.clear();
    this.snapshot = null;
  }

  // --- Pump ------------------------------------------------------------------

  private requestPump(): void {
    if (this.disposed) return;
    this.pumpQueued = true;
    if (this.pumping) return;
    this.pumping = true;
    void this.pumpLoop();
  }

  // Serialized pump loop: exactly one run in flight across targets and across
  // a two-image sequence, no matter how many context updates arrive.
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
    if (this.runActive) return;
    if (
      this.phase === "held" ||
      this.phase === "stopped" ||
      this.phase === "halted" ||
      this.phase === "paused"
    ) {
      return;
    }
    const artAuto = ctx.artAuto;
    if (artAuto === null) return; // fail closed: no document read, no run
    const gate = automaticRunGate({
      paintAutomatically: artAuto.artAuto.paintAutomatically,
      lookArtShown: ctx.lookArtShown,
      imageConnectionId: ctx.campaign.imageConnectionId ?? null,
      engineCompatible: ctx.engineCompatible,
      paintDialogOpen: ctx.paintDialogOpen,
      isLivePlayPage: ctx.isLivePlayPage,
      stopped: artAuto.artAuto.stopped,
    });
    if (!gate.ok) {
      const stoppedRecord = artAuto.artAuto.stopped;
      if (gate.reason === "stopped" && stoppedRecord !== null && this.stopped === null) {
        // A stop delivered by context (another device, or a reload-equivalent
        // read) is adopted and stays sticky: no automatic retry on context
        // changes; only the explicit user actions clear it.
        this.stopped = stoppedRecord;
        this.phase = "stopped";
        this.notice = noticeForStopped(stoppedRecord);
        this.emit();
        return;
      }
      if (this.phase !== "idle") {
        this.phase = "idle";
        this.emit();
      }
      return;
    }
    const targets = this.planTargets(ctx);
    const target = targets.find((candidate) => !this.settled.has(autoTargetKey(candidate)));
    if (target === undefined) {
      if (this.phase !== "idle") {
        this.phase = "idle";
        this.emit();
      }
      return;
    }
    const plan = this.planFor(ctx, target);
    if (plan === null) return;
    const headTurnId = ctx.headTurn?.id;
    if (headTurnId === undefined) return; // planning required a live head Turn
    const record: RunRecord = {
      seq: ++this.runSeq,
      target,
      plan,
      atTurnId: headTurnId,
      connectionId: ctx.campaign.imageConnectionId ?? null,
      campaignId: ctx.campaignId,
      manual: false,
      origin: "automatic",
    };
    await this.runTarget(record, { startStepIndex: 0, headAssetId: null, firstJob: null });
  }

  // Planner order with the Portraits read fail-closed: person targets need the
  // confirmed mode to build their plan, so they wait for a ready read and no
  // reservation, preview, or paid call is made for them meanwhile. Place
  // targets never read that gate.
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

  // --- Run driving -----------------------------------------------------------

  private async runTarget(
    record: RunRecord,
    drive: { startStepIndex: number; headAssetId: string | null; firstJob: ArtJobStart | null },
  ): Promise<void> {
    this.runActive = true;
    this.activeRunSeq = record.seq;
    this.phase = "running";
    this.activeTarget = record.target;
    this.notice = null;
    this.runStartedAt = this.deps.nowMs();
    this.setRunningStatus(record.target, this.runStartedAt);
    this.emit();
    let result: PaintRunResult;
    try {
      result = await runPaintPlan({
        plan: record.plan,
        startStepIndex: drive.startStepIndex,
        headAssetId: drive.headAssetId,
        firstJob: drive.firstJob,
        reserve: (options) => this.reserveForRun(record, options),
        deps: this.makeRunDeps(record),
      });
    } catch (cause) {
      // Defensive escape hatch: runPaintPlan maps its own failures, but an
      // unexpected throw must halt honestly instead of hanging the pump loop.
      this.runActive = false;
      this.haltHonestly(
        record,
        drive.startStepIndex,
        drive.headAssetId,
        cause,
        AUTO_CONTROLLER_COPY.haltedReserve,
        null,
      );
      return;
    }
    await this.handleRunOutcome(record, result);
  }

  private reserveForRun(record: RunRecord, options: PaintReserveOptions): Promise<ArtJobStart> {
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
    return {
      isCurrent: (job) => this.isJobCurrent(job),
      reviewBeforeSend: () => this.context?.reviewBeforeSend === true,
      heartbeat: async (job) => {
        this.backgroundFailed.delete(job.jobId);
        await this.deps.heartbeat(job);
      },
      preview: (job) => this.deps.preview(job),
      generate: (job) => this.deps.generate(job),
      commit: (job, image) => this.commitWithRecovery(job, image),
      backgroundHeartbeatFailed: (job) => this.backgroundFailed.has(job.jobId),
      confirmReview: (job, prompt, negativePrompt) =>
        new Promise<boolean>((resolve) => {
          if (this.disposed || !this.isJobCurrent(job)) {
            resolve(false);
            return;
          }
          // Durable-in-memory ready-review state: the exact job, prompt,
          // negative prompt, and target survive context updates (moving inside
          // Tavola) until an explicit confirm or decline.
          this.reviewGate = {
            job,
            prompt,
            negativePrompt,
            target: record.target,
            stepIndex: this.currentStepIndex,
            resolve,
          };
          this.phase = "ready_review";
          this.setTargetStatus({
            kind: "ready_review",
            target: record.target,
            message: AUTO_COPY.readyToReview,
            actionLabel: null,
            detail: null,
          });
          this.emit();
        }),
      onPhase: (_phase, stepIndex) => {
        this.currentStepIndex = stepIndex;
      },
      onJob: (job, stepIndex) => {
        this.currentStepIndex = stepIndex;
        this.installJob(record, job);
      },
      onRetain: () => {
        // Byte retention is tracked inside the shared runner; the held outcome
        // carries the exact image for the Save action.
      },
      onStepCommitted: async (stepIndex, _result, _usedFallback) => {
        // Inter-step boundary: the committed step's reservation is settled
        // server-side, so its heartbeat stops before the next reserve.
        if (stepIndex < record.plan.length - 1) this.stopHeartbeat();
      },
    };
  }

  private installJob(record: RunRecord, job: ArtJobStart): void {
    if (this.disposed || this.activeRunSeq !== record.seq) return;
    this.stopHeartbeat();
    this.setActiveJob(job, record.campaignId);
    this.backgroundFailed.delete(job.jobId);
    this.startHeartbeat(job);
  }

  private setActiveJob(job: ArtJobStart | null, campaignId: string | null): void {
    this.activeJob = job;
    this.activeJobCampaignId = campaignId;
  }

  // Exact stale check: the held job id and the campaign must both match, so a
  // late old run can never retain bytes, commit, or fire callbacks after a
  // replacement, a dispose, or a campaign switch.
  private isJobCurrent(job: ArtJobStart): boolean {
    return (
      !this.disposed &&
      this.activeJob !== null &&
      this.activeJob.jobId === job.jobId &&
      this.activeJobCampaignId !== null &&
      this.activeJobCampaignId === this.context?.campaignId
    );
  }

  // Background heartbeat: starts on reservation and keeps running through
  // review, the paid request, and retained bytes. A beat failure only records
  // the flag the shared runner reads at settle time; the pre-request heartbeat
  // inside runPaintPlan remains the paid-call gate.
  private startHeartbeat(job: ArtJobStart): void {
    const ms = Math.max(1_000, job.heartbeatAfterMs);
    this.heartbeatTimer = this.deps.setInterval(() => {
      void this.deps.heartbeat(job).catch(() => {
        if (this.disposed) return;
        if (this.activeJob === null || this.activeJob.jobId !== job.jobId) return;
        this.backgroundFailed.add(job.jobId);
      });
    }, ms);
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer !== null) {
      this.deps.clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private commitWithRecovery(job: ArtJobStart, image: string): Promise<ArtCommitResult> {
    return commitReservedPaintingWithRecovery(job, image, {
      isCurrent: () => this.isJobCurrent(job),
      commit: (revision) => this.deps.commitAtRevision(job, image, revision),
      refresh: async () => (await this.doRefresh()).campaignRevision,
    });
  }

  // --- Outcome handling ------------------------------------------------------

  private async handleRunOutcome(record: RunRecord, result: PaintRunResult): Promise<void> {
    const current =
      !this.disposed &&
      this.activeRunSeq === record.seq &&
      this.context !== null &&
      this.context.campaignId === record.campaignId;
    if (!current) {
      // Stale run (replaced, disposed, or campaign-switched): cleanup only.
      this.stopHeartbeat();
      this.setActiveJob(null, null);
      if (this.activeRunSeq === record.seq) this.runActive = false;
      this.activeTarget = null;
      this.emit();
      this.requestPump();
      return;
    }
    this.runActive = false;
    this.activeTarget = null;
    if (result.status === "completed") {
      this.stopHeartbeat();
      this.setActiveJob(null, null);
      this.settled.add(autoTargetKey(record.target));
      this.clearTargetStatus(record.target);
      if (record.origin === "retry") {
        // User-driven success clears a recorded stop explicitly: an automatic
        // commit never clears it server-side, and claims are never touched.
        this.failure = null;
        await this.clearStoppedExplicitly();
      }
      if (record.origin === "save-continuation") this.held = null;
      this.announce();
      this.phase = "idle";
      try {
        await this.doRefresh();
      } catch {
        this.phase = "halted";
        this.notice = { kind: "refresh_failed", message: AUTO_CONTROLLER_COPY.haltedRefresh };
      }
      this.emit();
      this.requestPump();
      return;
    }
    if (result.status === "stale") {
      this.stopHeartbeat();
      this.setActiveJob(null, null);
      this.phase = "idle";
      this.emit();
      this.requestPump();
      return;
    }
    await this.handleStepFailure(record, result);
  }

  private async handleStepFailure(record: RunRecord, result: StepFailedResult): Promise<void> {
    const outcome = result.outcome;
    const stepIndex = result.stepIndex;
    const headAssetId = result.summary.headAssetId;
    switch (outcome.status) {
      case "reservation-error": {
        const classified = classifyAutoReserveFailure(outcome.cause);
        if (classified.kind === "skip") {
          this.skipTarget(record);
          return;
        }
        if (classified.kind === "adopt_stopped") {
          await this.adoptStoppedFromServer(record);
          return;
        }
        if (classified.kind === "connection_lost") {
          await this.failConnectionLost(record, stepIndex, headAssetId, outcome.cause);
          return;
        }
        if (classified.kind === "gate_closed") {
          // Disabled or uninitialized server-side: adopt fresh state and let
          // the gate decide; no stop is recorded and nothing is retried here.
          try {
            await this.doRefresh();
          } catch {
            this.haltHonestly(
              record,
              stepIndex,
              headAssetId,
              outcome.cause,
              AUTO_CONTROLLER_COPY.haltedReserve,
              outcome.job ?? null,
            );
            return;
          }
          this.stopHeartbeat();
          this.setActiveJob(null, null);
          this.clearTargetStatus(record.target);
          this.phase = "idle";
          this.emit();
          this.requestPump();
          return;
        }
        // Transient or malformed: fail closed in memory. A reservation that
        // existed (pre-request heartbeat failure) gets its own honest copy.
        this.haltHonestly(
          record,
          stepIndex,
          headAssetId,
          outcome.cause,
          outcome.job !== undefined
            ? AUTO_CONTROLLER_COPY.haltedHeartbeat
            : AUTO_CONTROLLER_COPY.haltedReserve,
          outcome.job ?? null,
        );
        return;
      }
      case "preview-error": {
        const classified = classifyAutoReserveFailure(outcome.cause);
        if (classified.kind === "connection_lost") {
          await this.failConnectionLost(record, stepIndex, headAssetId, outcome.cause);
          return;
        }
        await this.confirmConnectionThenFail(record, result, outcome.cause, "preview", outcome.job);
        return;
      }
      case "generation-error": {
        const classified = classifyAutoReserveFailure(outcome.cause);
        if (classified.kind === "connection_lost") {
          await this.failConnectionLost(record, stepIndex, headAssetId, outcome.cause);
          return;
        }
        await this.confirmConnectionThenFail(record, result, outcome.cause, "generate", outcome.job);
        return;
      }
      case "discarded": {
        // Prompt mismatch: the charged image was discarded. Fail closed like a
        // generation failure; the detail carries the honest mismatch copy.
        await this.failGeneration(record, stepIndex, headAssetId, this.activeJob, outcome.message);
        return;
      }
      case "commit-error":
      case "held": {
        this.holdForSave(record, result, outcome);
        return;
      }
      case "review-declined": {
        this.handleDeclined(record);
        return;
      }
      case "step-callback-error": {
        // Defensive: the commit succeeded server-side. Never repaint the
        // committed step; a user retry continues AFTER it.
        this.stopHeartbeat();
        this.setActiveJob(null, null);
        this.phase = "halted";
        this.notice = { kind: "refresh_failed", message: AUTO_CONTROLLER_COPY.haltedRefresh };
        this.failure = {
          target: record.target,
          kind: "halted",
          message: AUTO_CONTROLLER_COPY.haltedRefresh,
          actionLabel: null,
          detail: paintCauseMessage(outcome.cause),
          plan: record.plan,
          stepIndex: stepIndex + 1,
          headAssetId,
          atTurnId: record.atTurnId,
          job: null,
        };
        this.emit();
        return;
      }
      case "stale": {
        this.stopHeartbeat();
        this.setActiveJob(null, null);
        this.phase = "idle";
        this.emit();
        this.requestPump();
        return;
      }
    }
  }

  // already_claimed and automatic_target_ineligible (has_art, linked_owner,
  // claim_missing) are target skips after a stale selection: settle the target,
  // record no stop, and continue with the next planned target.
  private skipTarget(record: RunRecord): void {
    this.stopHeartbeat();
    this.setActiveJob(null, null);
    this.settled.add(autoTargetKey(record.target));
    this.clearTargetStatus(record.target);
    this.phase = "idle";
    this.emit();
    this.requestPump();
  }

  // Capacity (or any server-side stop) answers automatic_stopped: adopt the
  // server state and copy through a refresh, with no duplicate paid request.
  private async adoptStoppedFromServer(record: RunRecord): Promise<void> {
    this.stopHeartbeat();
    this.setActiveJob(null, null);
    this.clearTargetStatus(record.target);
    try {
      await this.doRefresh();
    } catch {
      this.phase = "halted";
      this.notice = { kind: "adopt_failed", message: AUTO_CONTROLLER_COPY.adoptRefreshFailed };
      this.emit();
      return;
    }
    const stopped = this.context?.artAuto?.artAuto.stopped ?? null;
    if (stopped === null) {
      this.phase = "idle";
      this.emit();
      this.requestPump();
      return;
    }
    this.stopped = stopped;
    this.phase = "stopped";
    this.notice = noticeForStopped(stopped);
    this.emit();
  }

  // Generation failure: the exact design copy on the target (two-image partial
  // when the head already committed), a durable stopped record through the
  // art-auto CAS preserving enabled and claims, and a full stop of automatic
  // work. No automatic retry happens on context changes or recreation.
  private async failGeneration(
    record: RunRecord,
    stepIndex: number,
    headAssetId: string | null,
    job: ArtJobStart | null,
    detail: string | null,
  ): Promise<void> {
    this.stopHeartbeat();
    this.setActiveJob(null, null);
    const partial = headAssetId !== null;
    const kind = partial ? "two_image_partial" : "generation_failed";
    const message = partial ? AUTO_COPY.twoImagePartial : AUTO_COPY.generationFailed;
    const actionLabel = partial ? AUTO_COPY.twoImagePartialAction : AUTO_COPY.generationFailedAction;
    this.setTargetStatus({ kind, target: record.target, message, actionLabel, detail });
    this.failure = {
      target: record.target,
      kind,
      message,
      actionLabel,
      detail,
      plan: record.plan,
      stepIndex,
      headAssetId,
      atTurnId: record.atTurnId,
      job,
    };
    this.settled.add(autoTargetKey(record.target));
    this.phase = "stopped";
    const recorded = await this.recordStop("generation_failed");
    if (!recorded) {
      this.notice = { kind: "stop_unrecorded", message: AUTO_CONTROLLER_COPY.stopUnrecorded };
    }
    this.emit();
  }

  private async failConnectionLost(
    record: RunRecord,
    stepIndex: number,
    headAssetId: string | null,
    cause: unknown,
  ): Promise<void> {
    this.stopHeartbeat();
    this.setActiveJob(null, null);
    const detail = paintCauseMessage(cause);
    this.setTargetStatus({
      kind: "connection_gone",
      target: record.target,
      message: AUTO_COPY.connectionGone,
      actionLabel: null,
      detail,
    });
    this.failure = {
      target: record.target,
      kind: "connection_gone",
      message: AUTO_COPY.connectionGone,
      actionLabel: null,
      detail,
      plan: record.plan,
      stepIndex,
      headAssetId,
      atTurnId: record.atTurnId,
      job: null,
    };
    this.settled.add(autoTargetKey(record.target));
    this.phase = "stopped";
    const recorded = await this.recordStop("connection_lost");
    if (!recorded) {
      this.notice = { kind: "stop_unrecorded", message: AUTO_CONTROLLER_COPY.stopUnrecorded };
    }
    this.emit();
  }

  // Preview and generation failures from the Engine gateway arrive as plain
  // Errors with Engine-controlled text, so connection loss is CONFIRMED through
  // a refresh read instead of message parsing: a removed connection records
  // connection_lost; a changed connection (a deliberate settings change, which
  // clears stopped server-side) halts in memory; an unchanged connection takes
  // the phase's default path.
  private async confirmConnectionThenFail(
    record: RunRecord,
    result: StepFailedResult,
    cause: unknown,
    phase: "preview" | "generate",
    job: ArtJobStart | null,
  ): Promise<void> {
    const stepIndex = result.stepIndex;
    const headAssetId = result.summary.headAssetId;
    let currentConnection: string | null | undefined;
    try {
      const fresh = await this.doRefresh();
      currentConnection = fresh.campaign.imageConnectionId ?? null;
    } catch {
      currentConnection = this.context?.campaign.imageConnectionId;
    }
    if (record.connectionId !== null && currentConnection === null) {
      await this.failConnectionLost(record, stepIndex, headAssetId, cause);
      return;
    }
    if (
      record.connectionId !== null &&
      currentConnection !== undefined &&
      currentConnection !== record.connectionId
    ) {
      this.haltHonestly(
        record,
        stepIndex,
        headAssetId,
        cause,
        AUTO_CONTROLLER_COPY.haltedConnectionChanged,
        job,
      );
      return;
    }
    if (phase === "generate") {
      await this.failGeneration(record, stepIndex, headAssetId, job, paintCauseMessage(cause));
      return;
    }
    this.haltHonestly(record, stepIndex, headAssetId, cause, AUTO_CONTROLLER_COPY.haltedPreview, job);
  }

  // Commit failure or background-heartbeat hold: retain the exact job and
  // bytes, keep the heartbeat running so the reservation stays alive, and show
  // commitFailed (or the two-image partial copy when the head already
  // committed) with the Save action. No durable stop and no new generation.
  private holdForSave(
    record: RunRecord,
    result: StepFailedResult,
    outcome: { job: ArtJobStart; image: string; cause?: unknown },
  ): void {
    const stepIndex = result.stepIndex;
    const headAssetId = result.summary.headAssetId;
    this.held = {
      target: record.target,
      job: outcome.job,
      image: outcome.image,
      stepIndex,
      headAssetId,
      plan: record.plan,
      atTurnId: record.atTurnId,
    };
    this.setActiveJob(outcome.job, record.campaignId);
    const partial = headAssetId !== null;
    const detail = "cause" in outcome ? paintCauseMessage(outcome.cause) : null;
    this.setTargetStatus({
      kind: partial ? "two_image_partial" : "commit_failed",
      target: record.target,
      message: partial ? AUTO_COPY.twoImagePartial : AUTO_COPY.commitFailed,
      actionLabel: AUTO_COPY.commitFailedAction,
      detail,
    });
    this.phase = "held";
    this.emit();
  }

  // A declined review makes no paid call and parks the queue in memory: no
  // spin, no repeated reserve. resume(), a new head Turn, or the host review
  // preference turning off clears the pause.
  private handleDeclined(record: RunRecord): void {
    this.stopHeartbeat();
    this.setActiveJob(null, null);
    this.settled.add(autoTargetKey(record.target));
    this.clearTargetStatus(record.target);
    this.phase = "paused";
    this.notice = { kind: "review_declined", message: AUTO_CONTROLLER_COPY.pausedReview };
    this.emit();
  }

  // Transient or malformed failure: fail closed in memory with an honest
  // bounded error. No durable stop is recorded (no generation was attempted),
  // and context updates never clear the halt, so no reserve/preview loop can
  // form. The retained failure record drives the explicit retry hook.
  private haltHonestly(
    record: RunRecord,
    stepIndex: number,
    headAssetId: string | null,
    cause: unknown,
    message: string,
    job: ArtJobStart | null,
  ): void {
    this.stopHeartbeat();
    this.setActiveJob(null, null);
    const detail = paintCauseMessage(cause);
    this.setTargetStatus({
      kind: "halted",
      target: record.target,
      message,
      actionLabel: AUTO_CONTROLLER_COPY.retryAction,
      detail,
    });
    this.failure = {
      target: record.target,
      kind: "halted",
      message,
      actionLabel: AUTO_CONTROLLER_COPY.retryAction,
      detail,
      plan: record.plan,
      stepIndex,
      headAssetId,
      atTurnId: record.atTurnId,
      job: job ?? this.failure?.job ?? null,
    };
    this.phase = "halted";
    this.emit();
  }

  // --- Durable stop recording and clearing -----------------------------------

  // Records a stop through the art-auto CAS, preserving the enabled state and
  // every claim (claims are server-side and never sent). One retry against the
  // latest revision after a CAS miss; any failure fails closed in memory.
  private async recordStop(reason: ArtAutoStopReason): Promise<boolean> {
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
      this.mergeArtAuto(saved);
      return true;
    } catch (cause) {
      if (!isRevisionConflict(cause)) return false;
      try {
        await this.doRefresh();
      } catch {
        return false;
      }
      const again = this.context?.artAuto;
      if (again === null || again === undefined) return false;
      try {
        const saved = await write(again);
        this.mergeArtAuto(saved);
        return true;
      } catch {
        return false;
      }
    }
  }

  // Clears a recorded stop through the defined API only (PUT stopped: null;
  // claims untouched). Refreshes first so a server-side clear (manual commit,
  // connection change) is seen and no redundant write happens.
  private async clearStoppedExplicitly(): Promise<void> {
    try {
      await this.doRefresh();
    } catch {
      // Fall through to the PUT with the known revision.
    }
    const view = this.context?.artAuto;
    if (view === null || view === undefined || view.artAuto.stopped === null) {
      this.stopped = null;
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
      const saved = await clear(view);
      this.mergeArtAuto(saved);
      this.stopped = null;
    } catch (cause) {
      if (isRevisionConflict(cause)) {
        try {
          await this.doRefresh();
          const again = this.context?.artAuto;
          if (again !== null && again !== undefined && again.artAuto.stopped !== null) {
            const saved = await clear(again);
            this.mergeArtAuto(saved);
            this.stopped = null;
          }
        } catch {
          // Honest: the stop stays recorded and visible.
        }
      }
    }
    this.emit();
  }

  private mergeArtAuto(saved: ArtAutoView): void {
    if (this.context === null) return;
    this.context = { ...this.context, artAuto: saved };
    this.stopped = saved.artAuto.stopped;
  }

  private async doRefresh(): Promise<AutoRefreshedState> {
    const ctx = this.context;
    if (ctx === null) throw new Error("No campaign context.");
    const fresh = await this.deps.refresh(ctx.headTurn?.id ?? null);
    this.context = {
      ...ctx,
      campaignRevision: fresh.campaignRevision,
      campaign: fresh.campaign,
      artView: fresh.artView,
      artAuto: fresh.artAuto,
    };
    this.emit();
    return fresh;
  }

  // --- View state ------------------------------------------------------------

  private switchCampaign(ctx: AutoPaintContext): void {
    // No cross-campaign leakage: drop every per-campaign trace. An in-flight
    // run drains as stale (its job is no longer current) before new work starts.
    this.stopHeartbeat();
    this.setActiveJob(null, null);
    const gate = this.reviewGate;
    this.reviewGate = null;
    if (gate !== null) gate.resolve(false);
    this.held = null;
    this.failure = null;
    this.stopped = null;
    this.notice = null;
    this.targetStatuses = {};
    this.settled.clear();
    this.lastAnnouncement = null;
    this.context = ctx;
    this.phase = "idle";
    this.emit();
    this.requestPump();
  }

  private setRunningStatus(target: ArtAssignmentTarget, startedAt: number): void {
    this.targetStatuses[autoTargetKey(target)] = {
      kind: "running",
      target,
      personName: this.personNameFor(target),
      startedAt,
    };
  }

  private setTargetStatus(status: AutoTargetStatus): void {
    this.targetStatuses[autoTargetKey(status.target)] = status;
  }

  private clearTargetStatus(target: ArtAssignmentTarget): void {
    delete this.targetStatuses[autoTargetKey(target)];
  }

  private personNameFor(target: ArtAssignmentTarget): string | null {
    if (target.kind === "place") return null;
    if (target.id === PLAYER_REF) return null;
    const npcs = this.context?.headTurn?.stateAfter.npcs ?? [];
    return npcs.find((npc) => npc.id === target.id)?.name ?? null;
  }

  // One generic announcement per completion. The copy never names the target,
  // so an unread place or person is never leaked through the live region.
  private announce(): void {
    this.announcementSeq += 1;
    this.lastAnnouncement = {
      seq: this.announcementSeq,
      message: AUTO_COPY.doneAnnouncement,
      at: this.deps.nowMs(),
    };
  }

  private buildSnapshot(): AutoControllerState {
    const gate = this.reviewGate;
    return {
      phase: this.phase,
      campaignId: this.context?.campaignId ?? null,
      activeTarget: this.activeTarget,
      review:
        gate === null
          ? null
          : {
              target: gate.target,
              job: gate.job,
              prompt: gate.prompt,
              negativePrompt: gate.negativePrompt,
              stepIndex: gate.stepIndex,
            },
      held: this.held,
      failure: this.failure,
      stopped: this.stopped,
      notice: this.notice,
      targetStatuses: { ...this.targetStatuses },
      lastAnnouncement: this.lastAnnouncement,
    };
  }

  private emit(): void {
    this.snapshot = null;
    for (const listener of this.listeners) listener();
  }
}
