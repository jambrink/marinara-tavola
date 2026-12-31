import type { ArtAssignmentTarget, CampaignArtView, OwnerRef } from "../../core/art.ts";
import { placeKeyForLocation } from "../../core/art.ts";
import type { ArtAutoStopped } from "../../core/art-auto.ts";
import { ART_AUTO_CAPACITY_STOPPED_COPY } from "../../core/art-auto.ts";
import { PLAYER_REF } from "../../core/limits.ts";
import type { Campaign, TurnView } from "../api.ts";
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
    "The painting was saved, but the campaign view could not refresh. Reload the campaign to see the new art.",
  adoptRefreshFailed:
    "Automatic painting stopped, but its state could not be refreshed. Reload the campaign.",
  stopUnrecorded:
    "Automatic painting stopped, but the stop could not be saved. Reload the campaign to refresh its state.",
  gatePaused:
    "Automatic painting paused because a run gate closed. It continues automatically when the gate reopens.",
  headChanged: "Automatic painting moved on to the current turn.",
  pausedReview: "Automatic painting paused after a declined prompt review. Resume to continue.",
  paused: "Automatic painting paused.",
  retryAction: "Paint again",
  // Explanatory Off-state copy for Campaign settings. States the policy only;
  // the document has no origin field, so this must not claim a specific
  // campaign was imported.
  importPolicy:
    "Automatic painting is off for imported campaigns. Turning it on may repaint places or people whose earlier automatic painting failed.",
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
