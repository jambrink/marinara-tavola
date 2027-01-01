import type { ArtAssignmentTarget, CampaignArtView, OwnerRef } from "../../core/art.ts";
import { placeKeyForLocation } from "../../core/art.ts";
import type { ArtAutoStopped } from "../../core/art-auto.ts";
import { ART_AUTO_CAPACITY_STOPPED_COPY } from "../../core/art-auto.ts";
import { PLAYER_REF } from "../../core/limits.ts";
import type { ArtAutoView, Campaign, TurnView } from "../api.ts";
import { formatElapsedTime } from "../pure.ts";
import { HEAD_SAVED_FULL_BODY_FAILED_COPY } from "./person-paint-run.ts";

// Pure automatic-painting planning for the live head Turn (item 2,
// checkpoint C1). Every helper here is pure: no I/O, no durable writes, no
// hidden-state access. The root-runner worker wires these to the API client
// and the shared paint runner in a later checkpoint.

// --- Target planner --------------------------------------------------------
// Plans the ordered automatic-painting targets from the LIVE head Turn only.
// Paid-safety: an unavailable art read (artView null) or a stale art read
// (artView.turnId not matching headTurn.id) produces ZERO targets. Guessing
// "no art" from missing data would spend paid calls on targets that may
// already have paintings. The caller passes headTurn null for earlier-page,
// unread, or concealed staged-instant Turns; the planner then returns no
// targets, so those Turns are never selected structurally.

export interface AutoPlanInput {
  /** The live head Turn, or null when planning must not run (earlier page,
   *  unread, concealed staged instant, no head). */
  headTurn: TurnView | null;
  /** The resolved art view for the head Turn. Null when the art read failed
   *  or is unavailable: the planner returns zero targets (paid-safety). */
  artView: CampaignArtView | null;
  /** The public campaign detail (only introduced npcLinks are exposed). */
  campaign: Pick<Campaign, "playerOwner" | "npcLinks">;
}

function personHasAnyArt(artView: CampaignArtView, personId: string): boolean {
  const portrait = artView.portraits[personId];
  if (!portrait) return false;
  // Any source suppresses: explicit assignment, sprite, or avatar in urls,
  // or any figure (including full-body-only art) in figureUrls.
  return portrait.urls.length > 0 || portrait.figureUrls.length > 0;
}

function isLinkedOwner(ref: OwnerRef | null | undefined): boolean {
  return ref !== null && ref !== undefined;
}

// Binding order: (1) the exact place with no current painting, (2) the player
// with no art from any source and no linked owner, (3) each introduced known
// PRESENT person with no art and no linked owner, in stable Turn people order.
// Linked owners are excluded even when urls and figureUrls are empty. A
// person with only full-body figure art (figureUrls non-empty, urls empty)
// still counts as having art and is suppressed.
export function planAutomaticArtTargets(input: AutoPlanInput): ArtAssignmentTarget[] {
  const { headTurn, artView, campaign } = input;
  if (headTurn === null) return [];
  // Paid-safety: without a current art read for THIS Turn, plan nothing.
  if (artView === null || artView.turnId !== headTurn.id) return [];
  const targets: ArtAssignmentTarget[] = [];
  const scene = headTurn.stateAfter.scene;
  const npcs = headTurn.stateAfter.npcs;
  const npcLinks = campaign.npcLinks ?? {};

  // 1. The exact place, when it has no current eligible painting.
  const placeKey = placeKeyForLocation(scene.location);
  if (placeKey.length > 0 && artView.place === null) {
    targets.push({ kind: "place", placeKey });
  }

  // 2. The player, with no art from any source and no linked owner.
  if (!isLinkedOwner(campaign.playerOwner) && !personHasAnyArt(artView, PLAYER_REF)) {
    targets.push({ kind: "person", id: PLAYER_REF });
  }

  // 3. Each introduced (knownToPlayer) present person, in Turn people order.
  const presentIds = new Set(scene.presentIds);
  for (const npc of npcs) {
    if (!npc.knownToPlayer) continue; // unintroduced: never automatic
    if (!presentIds.has(npc.id)) continue; // not present in this scene
    if (isLinkedOwner(npcLinks[npc.id])) continue; // linked owner: never automatic
    if (personHasAnyArt(artView, npc.id)) continue; // has art from any source
    targets.push({ kind: "person", id: npc.id });
  }
  return targets;
}

// --- Run eligibility gate --------------------------------------------------
// The pure gate matching the design's run conditions. No connection means no
// run, not a failure or stop. The caller supplies the Engine compatibility
// flag (the 2.5.4 gate) and the dialog/page state; this helper only decides.

export type AutoRunSkipReason =
  | "disabled"
  | "art_hidden"
  | "no_connection"
  | "engine_incompatible"
  | "dialog_open"
  | "not_live_page"
  | "stopped";

export interface AutoRunGateInput {
  /** Per-campaign paintAutomatically from the art-auto document. */
  paintAutomatically: boolean;
  /** Look Art shown (lookPrefs.art). */
  lookArtShown: boolean;
  /** The campaign's saved Image connection id, or null. */
  imageConnectionId: string | null;
  /** Caller-supplied Engine 2.5.4+ compatibility flag. */
  engineCompatible: boolean;
  /** Whether a Paint dialog is currently open. */
  paintDialogOpen: boolean;
  /** Whether the page is the live Play page. */
  isLivePlayPage: boolean;
  /** The art-auto stopped record, or null when not stopped. */
  stopped: ArtAutoStopped | null;
}

export type AutoRunGateResult = { ok: true } | { ok: false; reason: AutoRunSkipReason };

// Every gate fails closed with a clear skip reason for the controller. The
// order matches the design's run conditions; the first failing gate wins.
export function automaticRunGate(input: AutoRunGateInput): AutoRunGateResult {
  if (!input.paintAutomatically) return { ok: false, reason: "disabled" };
  if (!input.lookArtShown) return { ok: false, reason: "art_hidden" };
  if (input.imageConnectionId === null || input.imageConnectionId.length === 0) {
    return { ok: false, reason: "no_connection" };
  }
  if (!input.engineCompatible) return { ok: false, reason: "engine_incompatible" };
  if (input.paintDialogOpen) return { ok: false, reason: "dialog_open" };
  if (!input.isLivePlayPage) return { ok: false, reason: "not_live_page" };
  if (input.stopped !== null) return { ok: false, reason: "stopped" };
  return { ok: true };
}

// --- Status and copy helpers -----------------------------------------------
// Exact binding copy from the design, reusing the existing item 9 copy and
// the shared elapsed-time formatting. One wording system: these constants are
// the only source for automatic-painting status text.

export const AUTO_COPY = Object.freeze({
  readyToReview: "Painting ready to review",
  doneAnnouncement: "Painting ready.",
  generationFailed: "Painting failed. The story and existing art are unchanged.",
  generationFailedAction: "Paint again",
  commitFailed: "The painting came back but was not saved.",
  commitFailedAction: "Save painting",
  twoImagePartial: HEAD_SAVED_FULL_BODY_FAILED_COPY,
  twoImagePartialAction: "Paint the full body",
  connectionGone:
    "The Image connection is unavailable. Choose another in Campaign settings. Existing art is unchanged.",
  capacityStopped: ART_AUTO_CAPACITY_STOPPED_COPY,
  noConnectionSettings: "Automatic painting needs an Image connection.",
  stoppedSettings: "Automatic painting stopped after a failed painting.",
  resumeAction: "Resume",
  // Halt and pause copy for states the design table does not name. Every
  // string is honest about what did and did not happen (no charge claims when
  // no paid call ran). halted* messages apply only when no head committed;
  // partial failures use the shared personPaintErrorDisplay policy instead.
  haltedReserve: "Automatic painting could not start. No image was requested and existing art is unchanged.",
  haltedHeartbeat:
    "Automatic painting could not keep the reservation. No image was requested and existing art is unchanged.",
  haltedPreview:
    "Automatic painting could not check the Image connection. No image was requested and existing art is unchanged.",
  haltedConnectionChanged:
    "The Image connection changed during automatic painting. No further image was requested.",
  haltedRefresh:
    "The painting was saved, but the page did not update to show it. Reload the campaign to see the new art.",
  adoptRefreshFailed: "Automatic painting stopped, but the reason could not be loaded. Reload the campaign.",
  stopUnrecorded: "Automatic painting stopped, but the stop did not save. It may start again on its own.",
  gatePaused:
    "Automatic painting is paused while you paint or are away from the story. It continues when you return.",
  headChanged: "Automatic painting moved on to the current turn.",
  headChangedAfterReview:
    "The story moved on while you reviewed. Automatic painting skipped that image; no new image was requested.",
  fullBodySkippedAfterHead:
    "Your portrait was saved. The story moved on before the full-body painting, so it was skipped.",
  reservationExpired:
    "The painting attempt expired while you waited. A new attempt was made; no extra image was requested.",
  busySkipped: "Another tab is painting for this campaign. Automatic painting skipped this target for now.",
  pausedReview: "Automatic painting paused after a declined prompt review. Resume to continue.",
  paused: "Automatic painting paused.",
  retryAction: "Paint again",
  // Explanatory Off-state copy for Campaign settings. States the import policy
  // generally; the document has no origin field, so this must not claim every
  // manually Off campaign was imported.
  importPolicy:
    "Campaigns imported from a backup start with automatic painting off. You can turn it on here for any campaign.",
});

// The running line at the target's Paint control: "Painting this place",
// "Painting <name>", or "Painting you", with real elapsed time. No percentage.
export function automaticRunningCopy(input: {
  target: ArtAssignmentTarget;
  personName: string | null;
  elapsedMs: number;
}): string {
  const label =
    input.target.kind === "place"
      ? "Painting this place"
      : input.target.id === PLAYER_REF
        ? "Painting you"
        : `Painting ${input.personName ?? "this person"}`;
  return `${label} · ${formatElapsedTime(input.elapsedMs)}`;
}

// The status model for the later view. Each state maps to exact copy and an
// optional action label; the controller derives the state from runner events.
// The input is a discriminated union: "running" requires the real target,
// person name, and elapsed time; every other kind needs no input.
export type AutoStatusKind =
  | "running"
  | "ready_review"
  | "done"
  | "generation_failed"
  | "commit_failed"
  | "two_image_partial"
  | "connection_gone"
  | "capacity_stopped"
  | "halted"
  | "paused";

export type AutoStatusInput =
  | {
      kind: "running";
      target: ArtAssignmentTarget;
      personName: string | null;
      elapsedMs: number;
    }
  | { kind: Exclude<AutoStatusKind, "running"> };

export interface AutoStatusView {
  kind: AutoStatusKind;
  message: string;
  actionLabel: string | null;
}

export function autoStatusView(input: AutoStatusInput): AutoStatusView {
  switch (input.kind) {
    case "running":
      return {
        kind: input.kind,
        message: automaticRunningCopy({
          target: input.target,
          personName: input.personName,
          elapsedMs: input.elapsedMs,
        }),
        actionLabel: null,
      };
    case "ready_review":
      return { kind: input.kind, message: AUTO_COPY.readyToReview, actionLabel: null };
    case "done":
      return { kind: input.kind, message: AUTO_COPY.doneAnnouncement, actionLabel: null };
    case "generation_failed":
      return {
        kind: input.kind,
        message: AUTO_COPY.generationFailed,
        actionLabel: AUTO_COPY.generationFailedAction,
      };
    case "commit_failed":
      return {
        kind: input.kind,
        message: AUTO_COPY.commitFailed,
        actionLabel: AUTO_COPY.commitFailedAction,
      };
    case "two_image_partial":
      return {
        kind: input.kind,
        message: AUTO_COPY.twoImagePartial,
        actionLabel: AUTO_COPY.twoImagePartialAction,
      };
    case "connection_gone":
      return { kind: input.kind, message: AUTO_COPY.connectionGone, actionLabel: null };
    case "capacity_stopped":
      return { kind: input.kind, message: AUTO_COPY.capacityStopped, actionLabel: null };
    case "halted":
      return { kind: input.kind, message: AUTO_COPY.haltedReserve, actionLabel: AUTO_COPY.retryAction };
    case "paused":
      return { kind: input.kind, message: AUTO_COPY.paused, actionLabel: AUTO_COPY.resumeAction };
  }
}

// --- Root context projection (checkpoint C3b) -------------------------------
// Pure projection helpers for the campaign-root wiring. The view computes the
// reader state and these helpers decide what the controller may see, so the
// paid-safety rules are unit-testable without a DOM.

// The head Turn the controller may plan against. Null on an earlier page, while
// the reader tip is not confirmed current, on a concealed staged instant, and
// when the head Turn is not exposed. Exposure requires a positive reading-
// position identity on the latest reader Turn (activeTurnId set and equal to
// the latest Turn's id), not the absence of "earlier": an initial null active
// Turn is not exposed. Exposure is distinct from read state: a just-committed
// Turn during active play is unread but exposed once the reading position
// reaches it, so it plans without remount. A Turn that arrived while the
// reader was away (older active Turn) is unread and concealed; paid work waits
// until the player scrolls to it. Overlays are not part of exposure — a Turn
// arriving under one stays concealed because activeTurnId remains on the older
// Turn. The no-spoiler display is separate (sceneBarTurn).
export function autoHeadTurnForContext(input: {
  isLiveView: boolean;
  liveActionReady: boolean;
  exposed: boolean;
  isHeadInstantStaged: boolean;
  headTurn: TurnView | null;
}): TurnView | null {
  if (!input.isLiveView) return null;
  if (!input.liveActionReady) return null;
  if (!input.exposed) return null;
  if (input.isHeadInstantStaged) return null;
  return input.headTurn;
}

// The art view for the exact supplied head Turn id. The caller resolves the
// art-source Turn id with the correction-head discipline (a projected row
// fetches with the correction head id); the view is supplied only when its own
// turnId equals the head Turn id, so a stale or mismatched read plans nothing.
export function autoArtViewForHeadTurn(input: {
  headTurnId: string | null;
  artSourceTurnId: string | null;
  fetchedBySource: Readonly<Record<string, CampaignArtView>>;
}): CampaignArtView | null {
  if (input.headTurnId === null || input.artSourceTurnId === null) return null;
  const view = input.fetchedBySource[input.artSourceTurnId];
  if (!view) return null;
  return view.turnId === input.headTurnId ? view : null;
}

// Scroll compensation when new art inserts content (a scene banner) above the
// reading line: the reading anchor measurably shifts, and the scroller moves by
// the same delta so the reading position stays stable. Shifts inside the dead
// zone are layout noise and are ignored; a negative delta (content removed
// above the anchor) compensates upward the same way.
export function readingAnchorScrollCompensationPx(anchorDeltaY: number, deadZonePx = 1): number {
  return Math.abs(anchorDeltaY) > deadZonePx ? anchorDeltaY : 0;
}

// --- Status line model (checkpoint C3b) -------------------------------------
// The view renders the controller's own status record; it never rebuilds copy
// from the kind alone, so detailed messages (partial failures, connection and
// capacity copy) survive. Only the running line recomputes its elapsed time
// from the full record (target, person name, startedAt).

export type AutoStatusAction = "open-review" | "retry" | "save-held" | "resume";

// Maps a target status to the one action its line offers. Ready review opens
// the controller-owned dialog; the action labels map to the exact controller
// holds (retry re-drives the failed step, save-held commits the retained bytes,
// resume clears a recorded stop). A null action label never maps to an action.
export function autoStatusAction(status: {
  kind: AutoStatusKind;
  actionLabel: string | null;
}): AutoStatusAction | null {
  if (status.kind === "ready_review") return "open-review";
  switch (status.actionLabel) {
    case AUTO_COPY.generationFailedAction:
    case AUTO_COPY.retryAction:
    case AUTO_COPY.twoImagePartialAction:
      return "retry";
    case AUTO_COPY.commitFailedAction:
      return "save-held";
    case AUTO_COPY.resumeAction:
      return "resume";
    default:
      return null;
  }
}

export interface AutoStatusLineModel {
  message: string;
  detail: string | null;
  action: AutoStatusAction | null;
  actionLabel: string | null;
}

// The line model for one target status at its Paint control. Running recomputes
// the real per-second elapsed copy from the full status record; every other
// kind keeps the controller's exact message and bounded detail.
export function autoStatusLineModel(
  status: {
    kind: AutoStatusKind;
    target: ArtAssignmentTarget;
    personName: string | null;
    message: string;
    actionLabel: string | null;
    detail: string | null;
    startedAt: number | null;
  },
  nowMs: number,
): AutoStatusLineModel {
  const message =
    status.kind === "running" && status.startedAt !== null
      ? automaticRunningCopy({
          target: status.target,
          personName: status.personName,
          elapsedMs: Math.max(0, nowMs - status.startedAt),
        })
      : status.message;
  const action = autoStatusAction(status);
  return {
    message,
    detail: status.detail,
    action,
    // Ready review offers its own message as the button that opens the dialog.
    actionLabel: action === "open-review" ? status.message : status.actionLabel,
  };
}

// The stopped copy for Campaign settings, keyed by the recorded reason. One
// wording system with the controller's own notice copy.
export function autoStoppedSettingsCopy(stopped: ArtAutoStopped): string {
  switch (stopped.reason) {
    case "capacity_reached":
      return AUTO_COPY.capacityStopped;
    case "connection_lost":
      return AUTO_COPY.connectionGone;
    case "generation_failed":
      return AUTO_COPY.stoppedSettings;
  }
}

// --- Campaign settings edit state (checkpoint C3b) --------------------------
// The per-campaign Automatic painting control edits the art-auto document
// through its own revision CAS, separate from the Campaign revision. The edit
// copy keeps the read document's stopped record on every save, so enabling the
// switch alone never clears a stop; only the explicit Resume action sends
// stopped: null. A failed or conflicting save keeps every edit.

export interface ArtAutoEditState {
  read: ArtAutoView;
  edit: { paintAutomatically: boolean };
  status: "idle" | "saving" | "saved" | "error" | "conflict";
  message: string | null;
  currentRevision: number | null;
}

export function artAutoEditBegin(view: ArtAutoView): ArtAutoEditState {
  return {
    read: view,
    edit: { paintAutomatically: view.artAuto.paintAutomatically },
    status: "idle",
    message: null,
    currentRevision: null,
  };
}

export function artAutoEditSetEnabled(state: ArtAutoEditState, value: boolean): ArtAutoEditState {
  return {
    ...state,
    edit: { paintAutomatically: value },
    status: state.status === "saved" ? "idle" : state.status,
    message: state.status === "saved" ? null : state.message,
  };
}

export function artAutoEditDirty(state: ArtAutoEditState): boolean {
  return state.edit.paintAutomatically !== state.read.artAuto.paintAutomatically;
}

export function artAutoEditDiscard(state: ArtAutoEditState): ArtAutoEditState {
  return {
    ...state,
    edit: { paintAutomatically: state.read.artAuto.paintAutomatically },
    status: "idle",
    message: null,
    currentRevision: null,
  };
}

export function artAutoEditSaveStart(state: ArtAutoEditState): ArtAutoEditState {
  return { ...state, status: "saving", message: null };
}

export function artAutoEditSaveSuccess(_state: ArtAutoEditState, view: ArtAutoView): ArtAutoEditState {
  return {
    read: view,
    edit: { paintAutomatically: view.artAuto.paintAutomatically },
    status: "saved",
    message: "Automatic painting setting saved.",
    currentRevision: null,
  };
}

export function artAutoEditSaveFailure(state: ArtAutoEditState, message: string): ArtAutoEditState {
  return { ...state, status: "error", message, currentRevision: null };
}

export function artAutoEditSaveConflict(
  state: ArtAutoEditState,
  currentRevision: number | null,
): ArtAutoEditState {
  return { ...state, status: "conflict", currentRevision, message: null };
}

// The PUT body for a switch save: the staged enabled value under the read
// revision, carrying the read stopped record unchanged (enabling alone never
// clears a stop) and never the claims (server-owned).
export function artAutoSaveBody(state: ArtAutoEditState): {
  expectedRevision: number;
  paintAutomatically: boolean;
  stopped: ArtAutoStopped | null;
} {
  return {
    expectedRevision: state.read.revision,
    paintAutomatically: state.edit.paintAutomatically,
    stopped: state.read.artAuto.stopped,
  };
}

// The PUT body for the explicit Resume action: the same enabled value with the
// stopped record durably cleared.
export function artAutoResumeBody(state: ArtAutoEditState): {
  expectedRevision: number;
  paintAutomatically: boolean;
  stopped: null;
} {
  return {
    expectedRevision: state.read.revision,
    paintAutomatically: state.read.artAuto.paintAutomatically,
    stopped: null,
  };
}

// Re-bases the edit state onto a freshly read document (Reload latest after a
// conflict, or an external change observed while clean). A dirty edit is never
// overwritten by a passive re-read; the caller decides when to re-base.
export function artAutoEditRebase(_state: ArtAutoEditState, view: ArtAutoView): ArtAutoEditState {
  return {
    read: view,
    edit: { paintAutomatically: view.artAuto.paintAutomatically },
    status: "idle",
    message: null,
    currentRevision: null,
  };
}

// Resume is an explicit recovery on the READ document. A dirty switch edit must
// be saved or discarded first, so Resume never discards a staged edit; a
// conflict or an in-flight save blocks it the same way.
export function artAutoResumeBlocked(state: ArtAutoEditState, busy: boolean): boolean {
  return busy || state.status === "conflict" || state.status === "saving" || artAutoEditDirty(state);
}

// --- Completion art identity and scroll-compensation lifecycle ---------------

// The asset identities one Turn's art view renders: the place asset id and each
// portrait's first candidate URL (the assignment route carries the asset id),
// ordered by person id so two reads of the same art produce the same list.
export function autoArtAssetIds(view: CampaignArtView | null): string[] {
  if (view === null) return [];
  const ids: string[] = [];
  if (view.place !== null) ids.push(view.place.assetId);
  for (const personId of Object.keys(view.portraits).sort()) {
    const first = view.portraits[personId]?.urls[0];
    if (first !== undefined) ids.push(first);
  }
  return ids;
}

// The stable identity of one Turn's art view. Two reads with the same key show
// the same art; a changed key means new art landed (a completion installed a
// new scene banner or portrait). Null when no view was read at all.
export function autoArtViewAssetKey(view: CampaignArtView | null): string | null {
  if (view === null) return null;
  return autoArtAssetIds(view).join("\n");
}

// What one completion captured for scroll compensation: the reading anchor's
// position, the art identity before the completion, and the art-source Turn.
export interface AutoScrollCompCapture {
  beforeTop: number;
  beforeArtKey: string | null;
  beforeAssetIds: readonly string[];
  turnId: string | null;
}

// The scroll-compensation lifecycle for one completion. The capture stays
// ARMED while the head Turn's art view is unchanged — an old art entry that
// already exists must not clear it — and applies the anchor delta exactly once,
// when the post-completion refresh has installed a CHANGED art view and the
// passive effect has measured the laid-out anchor. "drop" releases the capture
// (anchor gone, or the head Turn changed); "wait" keeps it armed; "apply"
// returns the delta and the caller clears after scrolling.
export function autoScrollCompDecision(
  comp: AutoScrollCompCapture,
  input: {
    anchorConnected: boolean;
    anchorTopNow: number;
    currentTurnId: string | null;
    currentArtKey: string | null;
  },
): { status: "drop" | "wait" | "apply"; deltaPx: number } {
  if (!input.anchorConnected) return { status: "drop", deltaPx: 0 };
  if (input.currentTurnId !== comp.turnId) return { status: "drop", deltaPx: 0 };
  // An unavailable art view is not an installed change: the revision-keyed art
  // cache resets to an empty view while the post-completion refetch is in
  // flight, and that transient empty view must not consume the capture before
  // the changed view (and its inserted banner) actually arrives.
  if (input.currentArtKey === null) return { status: "wait", deltaPx: 0 };
  if (input.currentArtKey === comp.beforeArtKey) return { status: "wait", deltaPx: 0 };
  return {
    status: "apply",
    deltaPx: readingAnchorScrollCompensationPx(input.anchorTopNow - comp.beforeTop),
  };
}
