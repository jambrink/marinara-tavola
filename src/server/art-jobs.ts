import { createHash } from "node:crypto";
import {
  ART_FRAMINGS,
  ART_LIMITS,
  artAssetRouteUrl,
  campaignArtDirectory,
  campaignArtFilePath,
  chainTurnIdsForTurn,
  checkArtAppendCapacity,
  eligiblePortraitReference,
  isArtMime,
  isValidArtAssetId,
  knownNpcIdsIn,
  placeKeyForLocation,
  type ArtAsset,
  type ArtAssignment,
  type ArtAssignmentTarget,
  type ArtFraming,
  type CampaignArt,
  type OwnerRef,
} from "../core/art.ts";
import {
  ART_AUTO_LIMITS,
  appendArtAutoClaim,
  artAutoStoppedMessage,
  automaticFullBodyAlreadyPainted,
  automaticTargetAlreadyPainted,
  capacityReachedStopped,
  findMatchingArtAutoClaim,
  parseArtReserveMode,
  type ArtAutoClaim,
  type ArtAutoStopped,
  type ArtReserveMode,
  type TavolaArtAuto,
} from "../core/art-auto.ts";
import {
  expectedTavolaPrompt,
  figureEngineRequest,
  firstPublicScenePassage,
  portraitEngineRequest,
  sceneEngineRequest,
  type PortraitPromptInput,
  type TavolaImageRequest,
} from "../core/art-generation.ts";
import { isValidCampaignId, type Campaign } from "../core/campaign.ts";
import { ROUTE_ERROR_CODES } from "../core/codes.ts";
import { isValidTurnId } from "../core/ids.ts";
import { isPositiveInteger } from "../core/issues.ts";
import { PLAYER_REF } from "../core/limits.ts";
import type { TurnDocument } from "../core/turn.ts";
import type { ArtHost } from "./art.ts";
import type { CapabilityDocumentRecord } from "./host-types.ts";
import {
  ART_COMMIT_BODY_MAX_BYTES,
  decodeArtImageDataUrl,
  readArtImageDimensions,
  type DecodedArtImage,
} from "./art-image.ts";
import { bodyTooLarge, invalidBodyResult, jsonByteLength, plainBodyValidator } from "./http.ts";
import type { RouteResult } from "./http.ts";

export const ART_RESERVATION_TTL_MS = 90_000;
export const ART_HEARTBEAT_AFTER_MS = 30_000;
const ART_RESERVATION_CAMPAIGNS_MAX = 64;
const ART_REFERENCE_MAX = 4;
const ART_REFERENCE_BYTES_MAX = 4 * 1024 * 1024;
const ART_REFERENCE_TOTAL_BYTES_MAX = 12 * 1024 * 1024;
const ART_SMALL_BODY_MAX_BYTES = 16 * 1024;

export interface ArtReservation {
  campaignId: string;
  jobId: string;
  assetId: string;
  target: ArtAssignmentTarget;
  atTurnId: string;
  /** null for place and legacy portrait requests; set for figure requests. */
  framing: ArtFraming | null;
  /** manual reservations keep the existing behavior; automatic ones carry a durable claim. */
  mode: ArtReserveMode;
  request: TavolaImageRequest;
  expectedPrompt: string;
  heartbeatAtMs: number;
  /** Heartbeats since creation; the discard seam refuses any row above zero. */
  heartbeats: number;
  expiresAtMs: number;
  phase: "reserved" | "pending" | "committed";
  payloadHash: string | null;
  decoded: Omit<DecodedArtImage, "bytes"> | null;
  committed: { asset: ArtAsset; revision: number } | null;
}

export interface ArtReservationBookOptions {
  now?: () => number;
  uuid?: () => string;
  ttlMs?: number;
}

// Process-local only. A restart drops every reservation and never creates an
// asset or retries an image request. Pending image bytes are not retained: the
// atomic campaign file plus its hash is the recovery evidence after a CAS miss.
export class ArtReservationBook {
  private readonly rows = new Map<string, ArtReservation>();
  private readonly now: () => number;
  private readonly uuid: () => string;
  private readonly ttlMs: number;

  constructor(options: ArtReservationBookOptions = {}) {
    this.now = options.now ?? Date.now;
    this.uuid = options.uuid ?? (() => crypto.randomUUID());
    this.ttlMs = options.ttlMs ?? ART_RESERVATION_TTL_MS;
  }

  private evictForNewCampaign(now: number): boolean {
    if (this.rows.size < ART_RESERVATION_CAMPAIGNS_MAX) return true;
    let candidate: ArtReservation | null = null;
    for (const row of this.rows.values()) {
      if (row.phase !== "committed" && row.expiresAtMs > now) continue;
      if (!candidate || row.expiresAtMs < candidate.expiresAtMs) candidate = row;
    }
    if (!candidate) return false;
    this.rows.delete(candidate.campaignId);
    return true;
  }

  create(input: {
    campaignId: string;
    target: ArtAssignmentTarget;
    atTurnId: string;
    framing: ArtFraming | null;
    mode: ArtReserveMode;
    request: TavolaImageRequest;
  }): { ok: true; row: ArtReservation } | { ok: false } {
    const now = this.now();
    const previous = this.rows.get(input.campaignId);
    if (previous && previous.phase !== "committed" && previous.expiresAtMs > now) return { ok: false };
    if (!previous && !this.evictForNewCampaign(now)) return { ok: false };
    const jobId = this.uuid();
    const assetId = this.uuid();
    if (!isValidArtAssetId(jobId) || !isValidArtAssetId(assetId) || jobId === assetId) return { ok: false };
    const row: ArtReservation = {
      campaignId: input.campaignId,
      jobId,
      assetId,
      target: structuredClone(input.target),
      atTurnId: input.atTurnId,
      framing: input.framing,
      mode: input.mode,
      request: input.request,
      expectedPrompt: expectedTavolaPrompt(input.request),
      heartbeatAtMs: now,
      heartbeats: 0,
      expiresAtMs: now + this.ttlMs,
      phase: "reserved",
      payloadHash: null,
      decoded: null,
      committed: null,
    };
    this.rows.set(input.campaignId, row);
    return { ok: true, row };
  }

  get(campaignId: string, jobId: string): ArtReservation | null {
    const row = this.rows.get(campaignId);
    return row?.jobId === jobId ? row : null;
  }

  heartbeat(campaignId: string, jobId: string): ArtReservation | null {
    const row = this.get(campaignId, jobId);
    if (!row || row.phase === "committed" || row.expiresAtMs <= this.now()) return null;
    const now = this.now();
    row.heartbeatAtMs = now;
    row.heartbeats += 1;
    row.expiresAtMs = now + this.ttlMs;
    return row;
  }

  // Narrow discard seam for the reserve route's claim-append failure path. It
  // removes a newly created reservation that was never returned to a client:
  // the exact row object, still in the reserved phase, with no heartbeat yet.
  // Once the job is returned, heartbeated, or paid work began (pending or
  // committed), the discard refuses, so a live reservation is never dropped
  // from under a client. Claims stay append-only for every returned request.
  discardUnreturned(row: ArtReservation): boolean {
    if (this.rows.get(row.campaignId) !== row) return false;
    if (row.phase !== "reserved" || row.heartbeats !== 0) return false;
    this.rows.delete(row.campaignId);
    return true;
  }

  // Narrow release seam for byte-less automatic reservations. It removes an
  // automatic-mode reservation that was returned to a client but never
  // received paid image bytes: still in the reserved phase, no payload hash,
  // no decoded image, no commit. Heartbeats are allowed (the client kept the
  // reservation alive while parked). Manual reservations and any reservation
  // with paid work (pending or committed) are refused, so a paid image is
  // never dropped. Claims stay append-only and unchanged.
  releaseAutomatic(campaignId: string, jobId: string): boolean {
    const row = this.rows.get(campaignId);
    if (!row || row.jobId !== jobId) return false;
    if (row.mode !== "automatic") return false;
    if (row.phase !== "reserved") return false;
    if (row.payloadHash !== null || row.decoded !== null || row.committed !== null) return false;
    this.rows.delete(campaignId);
    return true;
  }

  reservedPaths(campaignId: string): Set<string> {
    const paths = new Set<string>();
    const now = this.now();
    for (const candidate of this.rows.values()) {
      if (candidate.campaignId !== campaignId || candidate.phase === "committed") continue;
      if (candidate.expiresAtMs <= now) continue;
      const mime = candidate.decoded?.mime ?? "image/png";
      const finalPath = campaignArtFilePath(campaignId, candidate.assetId, mime);
      paths.add(finalPath);
      paths.add(`${finalPath}.${candidate.jobId}.tmp`);
    }
    return paths;
  }

  clear(): void {
    this.rows.clear();
  }
}

function artError(
  status: number,
  code: string,
  message: string,
  extra?: Record<string, unknown>,
): RouteResult {
  return { status, body: { error: code, message, ...(extra ?? {}) } };
}

function conflictResult(
  revision: number,
  message = "The campaign changed. Refresh and commit the same image again.",
): RouteResult {
  return artError(409, ROUTE_ERROR_CODES.conflict, message, { currentRevision: revision });
}

function validCampaignAndTurnIds(campaignId: unknown, turnId: unknown): campaignId is string {
  return typeof campaignId === "string" && isValidCampaignId(campaignId) && isValidTurnId(turnId);
}

function parseTarget(value: unknown): ArtAssignmentTarget | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  if (raw.kind === "place") {
    if (Object.keys(raw).length !== 2 || typeof raw.placeKey !== "string") return null;
    const placeKey = raw.placeKey;
    if (!placeKey || placeKeyForLocation(placeKey) !== placeKey) return null;
    return { kind: "place", placeKey };
  }
  if (raw.kind === "person") {
    if (
      Object.keys(raw).length !== 2 ||
      typeof raw.id !== "string" ||
      (raw.id !== PLAYER_REF && !/^npc:[1-9][0-9]*$/u.test(raw.id))
    ) {
      return null;
    }
    return { kind: "person", id: raw.id };
  }
  return null;
}

async function loadTurnForTarget(
  host: ArtHost,
  campaignId: string,
  turnId: string,
): Promise<
  | {
      ok: true;
      turn: TurnDocument;
      nodes: readonly { turnId: string; parentId: string | null; lost?: true }[];
    }
  | { ok: false; result: RouteResult }
> {
  const progress = await host.store.readProgress(campaignId);
  if (!progress.ok) {
    return {
      ok: false,
      result: artError(
        409,
        ROUTE_ERROR_CODES.unsupported,
        "The campaign's stored progress is not supported.",
      ),
    };
  }
  const nodes = progress.progress?.nodes ?? [];
  const node = nodes.find((entry) => entry.turnId === turnId);
  if (!node || node.lost === true) {
    return { ok: false, result: artError(404, ROUTE_ERROR_CODES.notFound, "Turn not found.") };
  }
  const read = await host.store.readTurn(turnId);
  if (!read.ok || read.turn.campaignId !== campaignId) {
    return { ok: false, result: artError(404, ROUTE_ERROR_CODES.notFound, "Turn not found.") };
  }
  return { ok: true, turn: read.turn, nodes };
}

function targetMatchesTurn(target: ArtAssignmentTarget, turn: TurnDocument): boolean {
  if (target.kind === "place") {
    return placeKeyForLocation(turn.stateAfter.scene.location) === target.placeKey;
  }
  if (target.id === PLAYER_REF) return true;
  return knownNpcIdsIn(turn.stateAfter.npcs).has(target.id);
}

function assetEligibleForTarget(
  campaign: Campaign,
  asset: ArtAsset,
  target: ArtAssignmentTarget,
  atTurnId: string,
  turn: TurnDocument,
  nodes: readonly { turnId: string; parentId: string | null; lost?: true }[],
): boolean {
  // Person targets accept portrait and figure assets; place targets accept only
  // place assets, so a figure is never assigned to a place.
  const kindMatches =
    target.kind === "place" ? asset.kind === "place" : asset.kind === "portrait" || asset.kind === "figure";
  if (!kindMatches || !targetMatchesTurn(target, turn)) return false;
  if (asset.path !== campaignArtFilePath(campaign.id, asset.id, asset.mime)) return false;
  if (target.kind === "place") return true;
  if (asset.sourceTurnId === null) return true;
  return chainTurnIdsForTurn(nodes, atTurnId).has(asset.sourceTurnId);
}

function appendResultForCapacity(capacity: ReturnType<typeof checkArtAppendCapacity>): RouteResult | null {
  if (capacity.ok) return null;
  return artError(409, ROUTE_ERROR_CODES.conflict, capacity.message, { reason: capacity.code });
}

function assetResponse(asset: ArtAsset, campaignId: string): Record<string, unknown> {
  return {
    id: asset.id,
    kind: asset.kind,
    ...(asset.kind === "figure" ? { framing: asset.framing ?? null } : {}),
    mime: asset.mime,
    width: asset.width,
    height: asset.height,
    url: artAssetRouteUrl(campaignId, asset.id),
  };
}

function requireWriteHost(
  host: ArtHost,
):
  | { ok: true; load: NonNullable<ArtHost["loadCampaignWrite"]>; now: () => string }
  | { ok: false; result: RouteResult } {
  if (!host.loadCampaignWrite || !host.now || !host.reservations) {
    return {
      ok: false,
      result: artError(503, ROUTE_ERROR_CODES.internal, "Painting is not available on this Engine."),
    };
  }
  return { ok: true, load: host.loadCampaignWrite, now: host.now };
}

async function ownerReferences(host: ArtHost, owner: OwnerRef | null): Promise<string[]> {
  if (!owner || !host.resources) return [];
  const references: string[] = [];
  let totalBytes = 0;
  const sprites = host.sprites;
  if (sprites && typeof sprites.resolve === "function" && typeof sprites.read === "function") {
    try {
      const resolved = await sprites.resolve(owner.id, {
        kind: "expression",
        maxReferences: ART_REFERENCE_MAX,
      });
      const records =
        resolved?.source === "reference"
          ? (resolved.references ?? [])
          : resolved?.source === "selected" || resolved?.source === "library"
            ? [resolved.sprite]
            : [];
      for (const record of records.slice(0, ART_REFERENCE_MAX)) {
        const handle = (record as { handle?: unknown }).handle;
        if (typeof handle !== "string" || !handle) continue;
        try {
          const picture = await sprites.read(owner.id, handle);
          if (!picture || !isArtMime(picture.mimeType) || typeof picture.base64 !== "string") continue;
          const estimated = Math.floor(picture.base64.length * 0.75);
          if (
            picture.base64.length === 0 ||
            estimated > ART_REFERENCE_BYTES_MAX ||
            totalBytes + estimated > ART_REFERENCE_TOTAL_BYTES_MAX
          ) {
            continue;
          }
          references.push(picture.base64);
          totalBytes += estimated;
        } catch {
          // A deleted or unreadable reference is optional; text-only painting remains complete.
        }
      }
    } catch {
      // Fall through to an avatar reference when available.
    }
  }

  if (references.length < ART_REFERENCE_MAX && host.media) {
    try {
      const { resolveLinkedOwnerSources } = await import("./art.ts");
      const linked = await resolveLinkedOwnerSources(host.resources, undefined, owner);
      if (linked.avatarUrl) {
        const info = await host.media.stat(linked.avatarUrl);
        if (
          info &&
          isArtMime(info.mimeType) &&
          info.size > 0 &&
          info.size <= ART_REFERENCE_BYTES_MAX &&
          totalBytes + info.size <= ART_REFERENCE_TOTAL_BYTES_MAX
        ) {
          const picture = await host.media.read(linked.avatarUrl);
          if (picture && isArtMime(picture.mimeType) && picture.bytes.length === info.size) {
            references.push(Buffer.from(picture.bytes).toString("base64"));
          }
        }
      }
    } catch {
      // No likeness reference is required for a valid request.
    }
  }
  return references.slice(0, ART_REFERENCE_MAX);
}

// Reads and validates the committed head portrait that a two-image full-body
// request references. Runs under the campaign queue before any reservation
// exists, so every failure returns a clear error with no paid call and no
// durable write, and the head asset and its assignment are never touched.
// On success the base64 bytes go into the request's referenceImages within the
// same per-reference and total byte bounds ownerReferences enforces.
async function readCommittedHeadReference(
  host: ArtHost,
  campaign: Campaign,
  referenceAssetId: string,
  personId: string,
  chainTurnIds: ReadonlySet<string>,
): Promise<{ ok: true; base64: string } | { ok: false; result: RouteResult }> {
  const fail = (message: string, reason: string): { ok: false; result: RouteResult } => ({
    ok: false,
    result: artError(400, ROUTE_ERROR_CODES.invalidInput, message, { reason }),
  });
  const asset = campaign.art.assets.find((entry) => entry.id === referenceAssetId);
  if (!asset) {
    return fail("The reference portrait is not registered in this campaign.", "reference_missing");
  }
  if (asset.kind !== "portrait") {
    return fail("The reference image is not a portrait.", "reference_kind");
  }
  const match = eligiblePortraitReference(campaign.art, referenceAssetId, personId, chainTurnIds);
  if (!match) {
    const assignedToPerson = campaign.art.assignments.some(
      (entry) =>
        entry.assetId === referenceAssetId && entry.target.kind === "person" && entry.target.id === personId,
    );
    return assignedToPerson
      ? fail("The reference portrait's assignment is not on the viewed Turn's chain.", "reference_off_chain")
      : fail("The reference portrait is not assigned to this person.", "reference_target");
  }
  if (!isArtMime(asset.mime)) {
    return fail("The reference portrait's MIME is not allowed.", "reference_mime");
  }
  if (asset.path !== campaignArtFilePath(campaign.id, asset.id, asset.mime)) {
    return fail("The reference portrait's file path is not valid.", "reference_path");
  }
  if (!host.files || typeof host.files.read !== "function") {
    return fail("The reference portrait could not be read.", "reference_unreadable");
  }
  let bytes: Uint8Array | null = null;
  try {
    bytes = await host.files.read(asset.path);
  } catch {
    bytes = null;
  }
  if (!bytes || bytes.length === 0) {
    return fail("The reference portrait could not be read.", "reference_unreadable");
  }
  if (bytes.length > ART_REFERENCE_BYTES_MAX || bytes.length > ART_REFERENCE_TOTAL_BYTES_MAX) {
    return fail("The reference portrait is too large.", "reference_too_large");
  }
  const dimensions = readArtImageDimensions(asset.mime, bytes);
  if (!dimensions) {
    return fail(
      "The reference portrait's bytes do not match its registered image type.",
      "reference_signature",
    );
  }
  if (dimensions.width !== asset.width || dimensions.height !== asset.height) {
    return fail(
      "The reference portrait's dimensions do not match its registered size.",
      "reference_dimensions",
    );
  }
  return { ok: true, base64: Buffer.from(bytes).toString("base64") };
}

function automaticUnavailableResult(): RouteResult {
  return {
    status: 409,
    body: {
      error: ROUTE_ERROR_CODES.automaticUnavailable,
      message: "Automatic painting is not set up for this campaign.",
    },
  };
}

function automaticDisabledResult(): RouteResult {
  return {
    status: 409,
    body: {
      error: ROUTE_ERROR_CODES.automaticDisabled,
      message: "Automatic painting is off for this campaign.",
    },
  };
}

function automaticStoppedResult(stopped: ArtAutoStopped): RouteResult {
  return {
    status: 409,
    body: {
      error: ROUTE_ERROR_CODES.automaticStopped,
      message: artAutoStoppedMessage(stopped),
      stopped,
    },
  };
}

function automaticTargetIneligibleResult(message: string, reason: string): RouteResult {
  return {
    status: 409,
    body: { error: ROUTE_ERROR_CODES.automaticTargetIneligible, message, reason },
  };
}

function storedArtAutoInvalidResult(): RouteResult {
  return {
    status: 500,
    body: {
      error: ROUTE_ERROR_CODES.storedInvalid,
      message: "The stored automatic painting document is not valid.",
    },
  };
}

function alreadyClaimedResult(claim: ArtAutoClaim): RouteResult {
  return { status: 200, body: { outcome: "already_claimed", claim } };
}

// Records the durable capacity stop on the art-auto document, preserving the
// enabled state and every claim. Best-effort across a CAS miss: one retry
// against the latest revision still writes the stop whenever it is not already
// set. The reserve fails closed either way, so a missed stop record never
// permits a reservation or a paid call.
async function recordAutomaticCapacityStop(
  host: ArtHost,
  campaignId: string,
  record: CapabilityDocumentRecord,
  artAuto: TavolaArtAuto,
): Promise<ArtAutoStopped> {
  const now = host.now?.() ?? new Date().toISOString();
  const stopped = capacityReachedStopped(now);
  const write = (doc: TavolaArtAuto, revision: number) =>
    host.store.updateArtAuto({ ...doc, stopped }, campaignId, revision, now);
  const saved = await write(artAuto, record.revision).catch(() => null);
  if (saved) return stopped;
  const again = await host.store.readArtAutoRecord(campaignId).catch(() => null);
  if (
    again &&
    again.ok &&
    again.record !== null &&
    again.artAuto !== null &&
    again.artAuto.stopped === null
  ) {
    await write(again.artAuto, again.record.revision).catch(() => null);
  }
  return stopped;
}

// Durably appends an automatic claim through CAS under the campaign queue
// before any Engine request is returned. A CAS miss re-reads once: a
// concurrent writer's matching claim becomes the already-claimed outcome, and
// anything else fails closed with a conflict and no reservation, so a claim
// CAS miss never returns an unclaimed paid request.
async function appendAutomaticClaim(
  host: ArtHost,
  campaignId: string,
  record: CapabilityDocumentRecord,
  artAuto: TavolaArtAuto,
  claim: ArtAutoClaim,
  chainTurnIds: ReadonlySet<string>,
): Promise<{ ok: true } | { ok: false; result: RouteResult }> {
  const now = host.now?.() ?? new Date().toISOString();
  const appended = appendArtAutoClaim(artAuto, claim);
  if (!appended.ok) {
    const stopped = await recordAutomaticCapacityStop(host, campaignId, record, artAuto);
    return { ok: false, result: automaticStoppedResult(stopped) };
  }
  const saved = await host.store.updateArtAuto(appended.value, campaignId, record.revision, now);
  if (saved) return { ok: true };
  const again = await host.store.readArtAutoRecord(campaignId).catch(() => null);
  if (again && again.ok && again.artAuto !== null) {
    const concurrent = findMatchingArtAutoClaim(again.artAuto.claims, claim.target, chainTurnIds);
    if (concurrent) return { ok: false, result: alreadyClaimedResult(concurrent) };
  }
  return {
    ok: false,
    result: artError(
      409,
      ROUTE_ERROR_CODES.conflict,
      "The automatic painting state changed. Retry the reserve.",
    ),
  };
}

// A successful MANUAL painting commit clears a valid existing stopped record
// while preserving the enabled state and every claim. Automatic commits never
// use this recovery rule. A missing, uninitialized, or malformed art-auto
// document never blocks the manual commit, and a failed follow-up write leaves
// the committed art and the stop record honest.
async function clearStoppedAfterManualCommit(host: ArtHost, campaignId: string): Promise<void> {
  try {
    const read = await host.store.readArtAutoRecord(campaignId);
    if (!read.ok || read.record === null || read.artAuto === null || read.artAuto.stopped === null) return;
    await host.store.updateArtAuto(
      { ...read.artAuto, stopped: null },
      campaignId,
      read.record.revision,
      host.now?.() ?? new Date().toISOString(),
    );
  } catch {
    // Best-effort recovery: the manual commit result stands either way.
  }
}

export async function reserveArtJob(host: ArtHost, campaignId: unknown, body: unknown): Promise<RouteResult> {
  if (jsonByteLength(body) > ART_SMALL_BODY_MAX_BYTES) return bodyTooLarge();
  const checked = plainBodyValidator(body, ["target", "atTurnId", "framing", "referenceAssetId", "mode"]);
  if (!checked.ok || checked.issues.length > 0) return invalidBodyResult(checked.issues);
  const mode = parseArtReserveMode(checked.body.mode);
  if (mode === null) {
    return invalidBodyResult([{ path: "mode", code: "mode.invalid", message: "" }]);
  }
  const target = parseTarget(checked.body.target);
  const atTurnId = checked.body.atTurnId;
  if (!validCampaignAndTurnIds(campaignId, atTurnId) || !target) {
    return invalidBodyResult([{ path: "target", code: "target.invalid", message: "" }]);
  }
  // A person target may request a figure framing; place targets and legacy
  // portrait requests carry none. A full-body figure always names the committed
  // head portrait it references; no other request carries a reference asset.
  let framing: ArtFraming | null = null;
  if (checked.body.framing !== undefined) {
    if (
      typeof checked.body.framing !== "string" ||
      !(ART_FRAMINGS as readonly string[]).includes(checked.body.framing) ||
      target.kind !== "person"
    ) {
      return invalidBodyResult([{ path: "framing", code: "framing.invalid", message: "" }]);
    }
    framing = checked.body.framing as ArtFraming;
  }
  const referenceAssetId = checked.body.referenceAssetId;
  if (framing === "full-body") {
    if (typeof referenceAssetId !== "string" || !isValidArtAssetId(referenceAssetId)) {
      return invalidBodyResult([{ path: "referenceAssetId", code: "referenceAssetId.invalid", message: "" }]);
    }
  } else if (referenceAssetId !== undefined) {
    return invalidBodyResult([{ path: "referenceAssetId", code: "referenceAssetId.invalid", message: "" }]);
  }
  const cid = campaignId;
  const tid = atTurnId as string;
  const writeHost = requireWriteHost(host);
  if (!writeHost.ok) return writeHost.result;

  return host.queue.run(cid, async () => {
    const loaded = await writeHost.load(cid);
    if (!loaded.ok) return loaded.result;
    if (loaded.campaign.lifecycle === "importing") {
      return artError(404, ROUTE_ERROR_CODES.notFound, "Campaign not found.");
    }
    const campaign = loaded.campaign;
    if (!campaign.imageConnectionId) {
      return artError(
        409,
        ROUTE_ERROR_CODES.connectionMissing,
        "Choose an Image connection in Settings before painting.",
      );
    }
    const targetTurn = await loadTurnForTarget(host, cid, tid);
    if (!targetTurn.ok) return targetTurn.result;
    if (!targetMatchesTurn(target, targetTurn.turn)) {
      return artError(
        400,
        ROUTE_ERROR_CODES.invalidInput,
        "The painting target does not match the viewed Turn.",
      );
    }

    // Automatic mode runs under the campaign queue with the durable claim,
    // capacity, and stop rules. Every gate fails closed with a mapped error and
    // no reservation or paid call; manual mode skips all of them.
    let artAutoRecord: CapabilityDocumentRecord | null = null;
    let artAuto: TavolaArtAuto | null = null;
    let chainTurnIds: ReadonlySet<string> = new Set();
    let existingClaim: ArtAutoClaim | null = null;
    // A full-body figure always names the committed head it references, so an
    // automatic full-body request is the two-image continuation of the claim
    // the initial head request recorded.
    const continuation = mode === "automatic" && framing === "full-body";
    if (mode === "automatic") {
      const read = await host.store.readArtAutoRecord(cid);
      if (!read.ok) return storedArtAutoInvalidResult();
      if (read.record === null || read.artAuto === null) return automaticUnavailableResult();
      if (!read.artAuto.paintAutomatically) return automaticDisabledResult();
      if (read.artAuto.stopped !== null) return automaticStoppedResult(read.artAuto.stopped);
      artAutoRecord = read.record;
      artAuto = read.artAuto;
      chainTurnIds = chainTurnIdsForTurn(targetTurn.nodes, tid);
      if (target.kind === "person") {
        const owner =
          target.id === PLAYER_REF ? campaign.playerOwner : (campaign.npcLinks[target.id] ?? null);
        if (owner !== null) {
          return automaticTargetIneligibleResult(
            "Linked characters and personas are never painted automatically. Paint them by hand from the Paint control.",
            "linked_owner",
          );
        }
      }
      existingClaim = findMatchingArtAutoClaim(artAuto.claims, target, chainTurnIds);
      if (continuation) {
        // The continuation reuses the initial request's person claim: it
        // validates it without appending a duplicate or returning
        // already-claimed, and refuses when the proper prior claim is missing.
        if (existingClaim === null) {
          return automaticTargetIneligibleResult(
            "The full-body painting needs the earlier automatic head painting for this person.",
            "claim_missing",
          );
        }
        if (
          target.kind === "person" &&
          automaticFullBodyAlreadyPainted(campaign.art, target.id, chainTurnIds)
        ) {
          return automaticTargetIneligibleResult("This person already has a full-body painting.", "has_art");
        }
      } else {
        if (existingClaim !== null) return alreadyClaimedResult(existingClaim);
        if (automaticTargetAlreadyPainted(campaign.art, target, chainTurnIds)) {
          return automaticTargetIneligibleResult("This target already has a painting.", "has_art");
        }
        if (artAuto.claims.length >= ART_AUTO_LIMITS.claimsMax) {
          const stopped = await recordAutomaticCapacityStop(host, cid, artAutoRecord, artAuto);
          return automaticStoppedResult(stopped);
        }
      }
    }

    const assignment: ArtAssignment = {
      assetId: "00000000-0000-4000-8000-000000000000",
      target,
      atTurnId: tid,
    };
    const prospective: ArtAsset = {
      id: assignment.assetId,
      kind: target.kind === "place" ? "place" : framing === null ? "portrait" : "figure",
      ...(framing !== null ? { framing } : {}),
      // Reserve against the longest permitted MIME spelling so a valid JPEG or
      // WebP result can never arrive at an impossible canonical-JSON commit.
      path: campaignArtFilePath(cid, assignment.assetId, "image/jpeg"),
      mime: "image/jpeg",
      width: ART_LIMITS.dimensionMax,
      height: ART_LIMITS.dimensionMax,
      sourceTurnId: tid,
    };
    const capacity = appendResultForCapacity(
      checkArtAppendCapacity(campaign.art, { asset: prospective, assignment }),
    );
    if (capacity) {
      // Automatic capacity refuses fail closed: the stop is recorded durably
      // and the exact binding copy returns, with no reservation or paid call.
      // Manual keeps the existing conflict error.
      if (mode === "automatic" && artAutoRecord !== null && artAuto !== null) {
        const stopped = await recordAutomaticCapacityStop(host, cid, artAutoRecord, artAuto);
        return automaticStoppedResult(stopped);
      }
      return capacity;
    }

    let request: TavolaImageRequest;
    if (target.kind === "place") {
      request = sceneEngineRequest(campaign.imageConnectionId, {
        premise: campaign.premise,
        tone: campaign.tone,
        writingDirections: campaign.writingDirections,
        artDirection: campaign.artDirection,
        location: targetTurn.turn.stateAfter.scene.location,
        firstPublicScenePassage: firstPublicScenePassage(targetTurn.turn.response.prose),
      });
    } else {
      const person =
        target.id === PLAYER_REF
          ? {
              name: campaign.playerName,
              role: "Player character",
              appearance: campaign.playerDescription,
            }
          : (() => {
              const npc = targetTurn.turn.stateAfter.npcs.find((entry) => entry.id === target.id);
              return {
                name: npc?.name ?? "Person",
                role: npc?.role ?? "",
                appearance: npc?.appearance ?? npc?.summary ?? "",
              };
            })();
      const promptInput: PortraitPromptInput = {
        personName: person.name,
        role: person.role,
        appearance: person.appearance,
        premise: campaign.premise,
        tone: campaign.tone,
        artDirection: campaign.artDirection,
      };
      const owner = target.id === PLAYER_REF ? campaign.playerOwner : (campaign.npcLinks[target.id] ?? null);
      if (framing === "full-body") {
        // The committed head reference is validated and read under the campaign
        // queue before the reservation exists, so a failure means no paid call
        // and no durable write; the head asset and assignment stay untouched.
        const chainTurnIds = chainTurnIdsForTurn(targetTurn.nodes, tid);
        const reference = await readCommittedHeadReference(
          host,
          campaign,
          referenceAssetId as string,
          target.id,
          chainTurnIds,
        );
        if (!reference.ok) return reference.result;
        request = figureEngineRequest(campaign.imageConnectionId, promptInput, "full-body", [
          reference.base64,
        ]);
      } else if (framing === "three-quarter") {
        const references = await ownerReferences(host, owner);
        request = figureEngineRequest(campaign.imageConnectionId, promptInput, "three-quarter", references);
      } else {
        const references = await ownerReferences(host, owner);
        request = portraitEngineRequest(campaign.imageConnectionId, promptInput, references);
      }
    }

    const reserved = host.reservations!.create({
      campaignId: cid,
      target,
      atTurnId: tid,
      framing,
      mode,
      request,
    });
    if (!reserved.ok) {
      return artError(
        409,
        ROUTE_ERROR_CODES.busy,
        "Another painting is already reserved for this campaign. Wait for it to expire.",
      );
    }
    // A NEW automatic claim is appended only after the process-local reservation
    // is acquired and before the job is returned, so a busy campaign makes no
    // claim write and a returned automatic request always carries its claim. If
    // the append fails, reports an existing claim, or throws a host or
    // validation error, only this new, unreturned reservation is discarded and
    // the existing outcome or the honest error mapping returns; a continuation
    // reuses its valid claim and appends nothing. Manual mode is unchanged.
    if (mode === "automatic" && !continuation && artAutoRecord !== null && artAuto !== null) {
      const claim: ArtAutoClaim = { target, atTurnId: tid };
      let appended: { ok: true } | { ok: false; result: RouteResult };
      try {
        appended = await appendAutomaticClaim(host, cid, artAutoRecord, artAuto, claim, chainTurnIds);
      } catch (error) {
        // A thrown host or validation error wrote no claim. Discard only this
        // new, unreturned reservation so it cannot block later painting, then
        // let the route map the failure honestly.
        host.reservations!.discardUnreturned(reserved.row);
        throw error;
      }
      if (!appended.ok) {
        host.reservations!.discardUnreturned(reserved.row);
        return appended.result;
      }
      existingClaim = claim;
    }
    // Assignment gets the real asset id after the reservation is made; capacity
    // above used the same shape and the conservative maximum dimensions.
    return {
      status: 201,
      body: {
        jobId: reserved.row.jobId,
        assetId: reserved.row.assetId,
        expectedRevision: loaded.record.revision,
        request: reserved.row.request,
        expectedPrompt: reserved.row.expectedPrompt,
        heartbeatAfterMs: ART_HEARTBEAT_AFTER_MS,
        expiresAt: new Date(reserved.row.expiresAtMs).toISOString(),
        ...(mode === "automatic" && existingClaim !== null ? { mode, claim: existingClaim } : {}),
      },
    };
  });
}

export async function heartbeatArtJob(
  host: ArtHost,
  campaignId: unknown,
  jobId: unknown,
  body: unknown,
): Promise<RouteResult> {
  if (jsonByteLength(body) > 1024) return bodyTooLarge();
  const checked = plainBodyValidator(body, []);
  if (!checked.ok || checked.issues.length > 0) return invalidBodyResult(checked.issues);
  if (typeof campaignId !== "string" || !isValidCampaignId(campaignId) || !isValidArtAssetId(jobId)) {
    return invalidBodyResult([{ path: "jobId", code: "jobId.invalid", message: "" }]);
  }
  if (!host.reservations)
    return artError(503, ROUTE_ERROR_CODES.internal, "Painting is not available on this Engine.");
  const row = host.reservations.heartbeat(campaignId, jobId);
  if (!row)
    return artError(
      409,
      ROUTE_ERROR_CODES.conflict,
      "This painting reservation expired. Reserve again before requesting another image.",
    );
  return { status: 200, body: { jobId, expiresAt: new Date(row.expiresAtMs).toISOString() } };
}

// Releases a byte-less automatic reservation so the one-reservation server
// frees up immediately instead of at the TTL. Only automatic-mode rows still
// in the reserved phase with no payload or commit are released; manual
// reservations and any row with paid work are refused. Claims are append-only
// and unchanged. The client uses this before re-planning on a head change so
// the next reserve does not get busy against the released record.
export async function releaseArtJob(
  host: ArtHost,
  campaignId: unknown,
  jobId: unknown,
  body: unknown,
): Promise<RouteResult> {
  if (jsonByteLength(body) > 1024) return bodyTooLarge();
  const checked = plainBodyValidator(body, []);
  if (!checked.ok || checked.issues.length > 0) return invalidBodyResult(checked.issues);
  if (typeof campaignId !== "string" || !isValidCampaignId(campaignId) || !isValidArtAssetId(jobId)) {
    return invalidBodyResult([{ path: "jobId", code: "jobId.invalid", message: "" }]);
  }
  if (!host.reservations)
    return artError(503, ROUTE_ERROR_CODES.internal, "Painting is not available on this Engine.");
  const released = host.reservations.releaseAutomatic(campaignId, jobId);
  if (!released) {
    return artError(
      409,
      ROUTE_ERROR_CODES.conflict,
      "This painting reservation cannot be released. It may have already received an image, been committed, or expired.",
    );
  }
  return { status: 200, body: { jobId, released: true } };
}

function payloadHash(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

async function writeImageAtomically(
  host: ArtHost,
  campaignId: string,
  row: ArtReservation,
  imageBytes: Uint8Array,
): Promise<{ ok: true; path: string } | { ok: false; result: RouteResult }> {
  if (!host.files || !row.decoded || !row.payloadHash) {
    return {
      ok: false,
      result: artError(503, ROUTE_ERROR_CODES.internal, "The campaign art folder is not available."),
    };
  }
  const files = host.files;
  const decoded = row.decoded;
  const finalPath = campaignArtFilePath(campaignId, row.assetId, decoded.mime);
  try {
    const existing = await files.read(finalPath);
    if (existing) {
      if (payloadHash(existing) !== row.payloadHash) {
        return {
          ok: false,
          result: artError(
            409,
            ROUTE_ERROR_CODES.conflict,
            "A different file already uses this painting id. Existing art is unchanged.",
          ),
        };
      }
      row.phase = "pending";
      return { ok: true, path: finalPath };
    }
    const temporaryPath = `${finalPath}.${row.jobId}.tmp`;
    await files.write(temporaryPath, imageBytes);
    try {
      await files.move(temporaryPath, finalPath);
    } catch (error) {
      await files.remove(temporaryPath).catch(() => false);
      throw error;
    }
    row.phase = "pending";
    // Reference base64 is no longer needed after the returned image reaches the
    // campaign folder. A CAS retry commits the same file without another request.
    if (row.request.referenceImages) delete row.request.referenceImages;
    return { ok: true, path: finalPath };
  } catch {
    return {
      ok: false,
      result: artError(
        500,
        ROUTE_ERROR_CODES.internal,
        "The returned image could not be saved. Existing art is unchanged.",
      ),
    };
  }
}

export async function commitArtJob(
  host: ArtHost,
  campaignId: unknown,
  jobId: unknown,
  body: unknown,
): Promise<RouteResult> {
  if (jsonByteLength(body) > ART_COMMIT_BODY_MAX_BYTES) return bodyTooLarge();
  const checked = plainBodyValidator(body, ["image", "expectedRevision"]);
  if (!checked.ok || checked.issues.length > 0) return invalidBodyResult(checked.issues);
  if (
    typeof campaignId !== "string" ||
    !isValidCampaignId(campaignId) ||
    !isValidArtAssetId(jobId) ||
    !isPositiveInteger(checked.body.expectedRevision)
  ) {
    return invalidBodyResult([{ path: "jobId", code: "jobId.invalid", message: "" }]);
  }
  const cid = campaignId;
  const jid = jobId;
  const expectedRevision = checked.body.expectedRevision as number;
  const writeHost = requireWriteHost(host);
  if (!writeHost.ok) return writeHost.result;
  const reservation = host.reservations!.get(cid, jid);
  if (!reservation) {
    return artError(
      404,
      ROUTE_ERROR_CODES.notFound,
      "The painting reservation is gone. No asset was created; request another image explicitly.",
    );
  }
  const decoded = decodeArtImageDataUrl(checked.body.image);
  if (!decoded.ok) {
    const message =
      decoded.code === "image_mime"
        ? "Only PNG, JPEG, or WebP images can be saved. GIF and AVIF results are not accepted; no retry was made."
        : decoded.code === "image_size"
          ? "The returned image is too large. Existing art is unchanged."
          : decoded.code === "image_dimensions" || decoded.code === "image_signature"
            ? "The returned image bytes or dimensions are not valid. Existing art is unchanged."
            : "The returned image must be a base64 PNG, JPEG, or WebP data URL.";
    return artError(400, ROUTE_ERROR_CODES.invalidInput, message, { reason: decoded.code });
  }
  const hash = payloadHash(decoded.value.bytes);

  return host.queue.run(cid, async () => {
    const row = host.reservations!.get(cid, jid);
    if (!row) {
      return artError(
        404,
        ROUTE_ERROR_CODES.notFound,
        "The painting reservation is gone. No asset was created; request another image explicitly.",
      );
    }
    if (row.payloadHash !== null && row.payloadHash !== hash) {
      return artError(
        409,
        ROUTE_ERROR_CODES.requestMismatch,
        "This job already has different image bytes. No file or assignment was changed.",
      );
    }
    if (row.phase === "committed" && row.committed) {
      return {
        status: 200,
        body: {
          asset: assetResponse(row.committed.asset, cid),
          revision: row.committed.revision,
          replay: true,
        },
      };
    }
    row.payloadHash = hash;
    row.decoded = { mime: decoded.value.mime, width: decoded.value.width, height: decoded.value.height };
    row.phase = "pending";

    const loaded = await writeHost.load(cid);
    if (!loaded.ok) return loaded.result;
    if (loaded.campaign.lifecycle === "importing") {
      return artError(404, ROUTE_ERROR_CODES.notFound, "Campaign not found.");
    }
    if (loaded.record.revision !== expectedRevision) return conflictResult(loaded.record.revision);
    const campaign = loaded.campaign;
    const targetTurn = await loadTurnForTarget(host, cid, row.atTurnId);
    if (!targetTurn.ok || !targetMatchesTurn(row.target, targetTurn.turn)) {
      return artError(
        409,
        ROUTE_ERROR_CODES.conflict,
        "The painting target changed. Existing art is unchanged.",
      );
    }
    const asset: ArtAsset = {
      id: row.assetId,
      kind: row.target.kind === "place" ? "place" : row.framing === null ? "portrait" : "figure",
      ...(row.framing !== null ? { framing: row.framing } : {}),
      path: campaignArtFilePath(cid, row.assetId, decoded.value.mime),
      mime: decoded.value.mime,
      width: decoded.value.width,
      height: decoded.value.height,
      sourceTurnId: row.atTurnId,
    };
    const assignment: ArtAssignment = { assetId: row.assetId, target: row.target, atTurnId: row.atTurnId };
    const capacity = appendResultForCapacity(checkArtAppendCapacity(campaign.art, { asset, assignment }));
    if (capacity) return capacity;

    const written = await writeImageAtomically(host, cid, row, decoded.value.bytes);
    if (!written.ok) return written.result;
    const next: Campaign = {
      ...campaign,
      art: {
        assets: [...campaign.art.assets, asset],
        assignments: [...campaign.art.assignments, assignment],
      },
      updatedAt: writeHost.now(),
    };
    const saved = await host.store.updateCampaign(next, expectedRevision, next.updatedAt);
    if (!saved) {
      const latest = await host.store.readCampaignRecord(cid);
      const revision = latest.ok ? latest.record.revision : expectedRevision;
      return conflictResult(
        revision,
        "The campaign changed after the image was saved. Refresh and commit the same job again; do not request another image.",
      );
    }
    row.phase = "committed";
    row.committed = { asset, revision: saved.revision };
    // A successful manual commit clears a valid existing stopped record;
    // automatic commits never use this recovery rule. Same-job replays return
    // above before any write, so recovery never duplicates.
    if (row.mode !== "automatic") {
      await clearStoppedAfterManualCommit(host, cid);
    }
    await sweepCampaignArtFiles(host, cid, next.art);
    return {
      status: 200,
      body: { asset: assetResponse(asset, cid), revision: saved.revision, replay: false },
    };
  });
}

export async function assignCampaignArt(
  host: ArtHost,
  campaignId: unknown,
  body: unknown,
): Promise<RouteResult> {
  if (jsonByteLength(body) > ART_SMALL_BODY_MAX_BYTES) return bodyTooLarge();
  const checked = plainBodyValidator(body, ["assetId", "target", "atTurnId", "expectedRevision"]);
  if (!checked.ok || checked.issues.length > 0) return invalidBodyResult(checked.issues);
  const target = parseTarget(checked.body.target);
  if (
    typeof campaignId !== "string" ||
    !isValidCampaignId(campaignId) ||
    !isValidArtAssetId(checked.body.assetId) ||
    !isValidTurnId(checked.body.atTurnId) ||
    !isPositiveInteger(checked.body.expectedRevision) ||
    !target
  ) {
    return invalidBodyResult([{ path: "assetId", code: "assetId.invalid", message: "" }]);
  }
  const cid = campaignId;
  const writeHost = requireWriteHost(host);
  if (!writeHost.ok) return writeHost.result;
  return host.queue.run(cid, async () => {
    const loaded = await writeHost.load(cid);
    if (!loaded.ok) return loaded.result;
    const campaign = loaded.campaign;
    const expectedRevision = checked.body.expectedRevision as number;
    if (loaded.record.revision !== expectedRevision) return conflictResult(loaded.record.revision);
    const atTurnId = checked.body.atTurnId as string;
    const targetTurn = await loadTurnForTarget(host, cid, atTurnId);
    if (!targetTurn.ok) return targetTurn.result;
    const asset = campaign.art.assets.find((entry) => entry.id === checked.body.assetId);
    const progress = await host.store.readProgress(cid);
    if (!progress.ok || !asset) {
      return artError(
        404,
        ROUTE_ERROR_CODES.notFound,
        "The selected image is not in this campaign's art pool.",
      );
    }
    if (
      !assetEligibleForTarget(
        campaign,
        asset,
        target,
        atTurnId,
        targetTurn.turn,
        progress.progress?.nodes ?? [],
      )
    ) {
      return artError(
        400,
        ROUTE_ERROR_CODES.invalidInput,
        "This image is not eligible for the selected person or exact place.",
      );
    }
    const assignment: ArtAssignment = { assetId: asset.id, target, atTurnId };
    const capacity = appendResultForCapacity(checkArtAppendCapacity(campaign.art, { assignment }));
    if (capacity) return capacity;
    const next: Campaign = {
      ...campaign,
      art: { assets: campaign.art.assets, assignments: [...campaign.art.assignments, assignment] },
      updatedAt: writeHost.now(),
    };
    const saved = await host.store.updateCampaign(next, expectedRevision, next.updatedAt);
    if (!saved) {
      const latest = await host.store.readCampaignRecord(cid);
      return conflictResult(
        latest.ok ? latest.record.revision : expectedRevision,
        "The campaign changed. Refresh and assign the same image again.",
      );
    }
    await sweepCampaignArtFiles(host, cid, next.art);
    return { status: 200, body: { asset: assetResponse(asset, cid), revision: saved.revision } };
  });
}

export async function getCampaignArtPool(
  host: ArtHost,
  campaignId: unknown,
  query: Record<string, string | string[] | undefined>,
): Promise<RouteResult> {
  if (typeof campaignId !== "string" || !isValidCampaignId(campaignId)) {
    return invalidBodyResult([{ path: "id", code: "id.invalid", message: "" }]);
  }
  const cid = campaignId;
  const turnId = typeof query.turnId === "string" ? query.turnId : null;
  if (turnId !== null && !isValidTurnId(turnId)) {
    return invalidBodyResult([{ path: "turnId", code: "turnId.invalid", message: "" }]);
  }
  if (query.kind !== undefined && query.kind !== "place") {
    return invalidBodyResult([{ path: "kind", code: "kind.invalid", message: "" }]);
  }
  return host.queue.run(cid, async () => {
    const loaded = await host.loadCampaign(cid);
    if (!loaded.ok) return loaded.result;
    const campaign = loaded.campaign;
    let currentAssetId: string | null = null;
    if (turnId) {
      const targetTurn = await loadTurnForTarget(host, cid, turnId);
      if (!targetTurn.ok) return targetTurn.result;
      const placeKey = placeKeyForLocation(targetTurn.turn.stateAfter.scene.location);
      for (let index = campaign.art.assignments.length - 1; index >= 0; index -= 1) {
        const assignment = campaign.art.assignments[index]!;
        if (assignment.target.kind === "place" && assignment.target.placeKey === placeKey) {
          currentAssetId = assignment.assetId;
          break;
        }
      }
    }
    const byId = new Map(campaign.art.assets.map((asset) => [asset.id, asset]));
    const placeKeyByAsset = new Map<string, string>();
    for (let index = campaign.art.assignments.length - 1; index >= 0; index -= 1) {
      const assignment = campaign.art.assignments[index]!;
      if (assignment.target.kind === "place" && !placeKeyByAsset.has(assignment.assetId)) {
        placeKeyByAsset.set(assignment.assetId, assignment.target.placeKey);
      }
    }
    const ordered: ArtAsset[] = [];
    const seen = new Set<string>();
    for (let index = campaign.art.assignments.length - 1; index >= 0; index -= 1) {
      const assignment = campaign.art.assignments[index]!;
      if (assignment.target.kind !== "place" || seen.has(assignment.assetId)) continue;
      const asset = byId.get(assignment.assetId);
      if (asset?.kind === "place") {
        ordered.push(asset);
        seen.add(asset.id);
      }
    }
    for (let index = campaign.art.assets.length - 1; index >= 0; index -= 1) {
      const asset = campaign.art.assets[index]!;
      if (asset.kind === "place" && !seen.has(asset.id)) ordered.push(asset);
    }
    await sweepCampaignArtFiles(host, cid, campaign.art);
    return {
      status: 200,
      body: {
        assets: ordered.map((asset) => ({
          ...assetResponse(asset, cid),
          placeKey: placeKeyByAsset.get(asset.id) ?? "",
          current: asset.id === currentAssetId,
        })),
      },
    };
  });
}

// Best-effort orphan sweep after campaign art reads and successful commits. It
// never leaves the canonical campaign art folder, and never removes a registered
// asset path or an active reservation's final/temporary path.
export async function sweepCampaignArtFiles(
  host: ArtHost,
  campaignId: string,
  art: CampaignArt,
): Promise<void> {
  if (!host.files || !host.reservations || !isValidCampaignId(campaignId)) return;
  const folder = campaignArtDirectory(campaignId);
  const prefix = `${folder}/`;
  const keep = new Set(art.assets.map((asset) => asset.path));
  for (const path of host.reservations.reservedPaths(campaignId)) keep.add(path);
  try {
    const entries = await host.files.list(prefix);
    for (const entry of entries) {
      if (entry.kind !== "file" || typeof entry.path !== "string") continue;
      if (!entry.path.startsWith(prefix) || keep.has(entry.path)) continue;
      await host.files.remove(entry.path).catch(() => false);
    }
  } catch {
    // An orphan is inert. A later campaign art load or commit can sweep it.
  }
}
