import {
  ART_LIMITS,
  ART_MIMES,
  artAssetRouteUrl,
  campaignArtDirectory,
  campaignArtFilePath,
  chainTurnIdsForTurn,
  eligibleFaceAssignment,
  eligibleFigureAssignment,
  eligiblePlaceAssignment,
  isValidArtAssetId,
  knownNpcIdsIn,
  placeKeyForLocation,
  type CampaignArtView,
  type ArtPlaceView,
  type ArtPortraitView,
  type ArtOwnersView,
  type OwnerRef,
} from "../core/art.ts";
import { isValidCampaignId, type Campaign } from "../core/campaign.ts";
import { ROUTE_ERROR_CODES } from "../core/codes.ts";
import { isValidTurnId } from "../core/ids.ts";
import { codePointsAtMost } from "../core/canonical.ts";
import { PLAYER_REF } from "../core/limits.ts";
import type { TurnDocument } from "../core/turn.ts";
import { invalidInput, issue, unsupportedCampaign, type RouteResult } from "./http.ts";
import type { CampaignQueue } from "./queue.ts";
import type { TavolaDocumentStore } from "./store.ts";
import type {
  CapabilityCharacterRowLike,
  CapabilityMediaHostLike,
  CapabilityPackageFiles,
  CapabilityPersonaRecordLike,
  CapabilityResourceHostLike,
  CapabilitySpriteHostLike,
} from "./host-types.ts";
import { sweepCampaignArtFiles, type ArtReservationBook } from "./art-jobs.ts";

// Art source priority (binding, also stated in src/core/art.ts):
//   1. Campaign explicit assignment (faces: introduction + source and
//      assignment ancestry on the viewed Turn's chain, portrait or
//      three-quarter figure; people-free places: exact normalized placeKey
//      match on the viewed Turn, even from another line).
//   2. Sprite resolver (`sprites.resolve(ownerId, { kind: "expression" })`, only
//      `selected` or `library` sprite URLs, never reference-only pictures).
//   3. Character or persona avatar (`avatarPath` from `getCharacters` (or
//      `listCharacters`) / `listPersonas`).
//   4. No image (never initials).
// Lightbox candidates add the newest eligible figure assignment and the linked
// owner's full-body sprite (`sprites.resolve(ownerId, { kind: "full-body" })`,
// selected or library only) ahead of the face sources. Engine-owned URLs are
// returned for direct <img> display (no proxy and no copy); package-owned
// assets use their registered media route URL. Client image errors walk the
// remaining URLs in order and then show no image.

export interface ArtHost {
  store: TavolaDocumentStore;
  queue: CampaignQueue;
  files?: CapabilityPackageFiles;
  loadCampaign: (
    campaignId: string,
  ) => Promise<{ ok: true; campaign: Campaign } | { ok: false; result: RouteResult }>;
  loadCampaignWrite?: (
    campaignId: string,
  ) => Promise<
    | { ok: true; record: import("./host-types.ts").CapabilityDocumentRecord; campaign: Campaign }
    | { ok: false; result: RouteResult }
  >;
  now?: () => string;
  reservations?: ArtReservationBook;
  resources?: CapabilityResourceHostLike;
  sprites?: CapabilitySpriteHostLike;
  media?: CapabilityMediaHostLike;
}

function queryString(query: Record<string, string | string[] | undefined>, key: string): string | undefined {
  const value = query[key];
  return typeof value === "string" ? value : undefined;
}

function notFoundResult(message: string): RouteResult {
  return { status: 404, body: { error: ROUTE_ERROR_CODES.notFound, message } };
}

const ENGINE_MEDIA_PATH_PATTERNS = [
  /^\/api\/avatars\/file\/[^/]+$/u,
  /^\/api\/avatars\/npc\/[^/]+\/[^/]+$/u,
  /^\/api\/characters\/[^/]+\/gallery\/file\/[^/]+$/u,
  /^\/api\/characters\/personas\/[^/]+\/gallery\/file\/[^/]+$/u,
  /^\/api\/global-gallery\/file\/[^/]+$/u,
  /^\/api\/sprites\/[^/]+\/file\/[^/]+$/u,
  /^\/sprites\/.+$/u,
];

// Same-origin Engine media URL suitable for a direct <img> src, restricted to
// the documented avatar, sprite, gallery, and bundled sprite file shapes.
// External URLs, protocol-relative URLs, backslashes, control characters, and
// SVG paths are refused.
export function isEngineImageUrl(value: unknown): value is string {
  if (typeof value !== "string" || value.length === 0 || value.length > 2048) return false;
  if (!value.startsWith("/") || value.startsWith("//")) return false;
  if (value.includes("\\") || /[\u0000-\u0020\u007F]/u.test(value)) return false;
  let parsed: URL;
  try {
    parsed = new URL(value, "http://tavola.internal");
  } catch {
    return false;
  }
  if (parsed.origin !== "http://tavola.internal") return false;

  // Reject encoded path separators outright so decoding once cannot create new
  // segments after WHATWG dot-segment normalization has already run.
  if (/%2f|%5c/iu.test(parsed.pathname)) return false;

  // Canonicalize percent-encoding exactly once. Malformed escapes or invalid
  // UTF-8 byte sequences throw URIError and are refused.
  let canonicalPath: string;
  try {
    canonicalPath = decodeURIComponent(parsed.pathname);
  } catch {
    return false;
  }

  // Policy checks run on the canonical path: no SVG anywhere, no backslash or
  // control characters, and no empty, "." or ".." segments (encoded dot paths).
  const lowerCanonical = canonicalPath.toLowerCase();
  if (lowerCanonical.includes(".svg")) return false;
  if (canonicalPath.includes("\\") || /[\u0000-\u001F\u007F]/u.test(canonicalPath)) return false;
  const segments = canonicalPath.split("/");
  if (
    segments.some((segment, index) => segment === "." || segment === ".." || (segment === "" && index !== 0))
  ) {
    return false;
  }

  // Route allow-list must hold on both the parsed path and the canonical path.
  return (
    ENGINE_MEDIA_PATH_PATTERNS.some((pattern) => pattern.test(parsed.pathname)) &&
    ENGINE_MEDIA_PATH_PATTERNS.some((pattern) => pattern.test(canonicalPath))
  );
}

function avatarPathFromRecord(
  record: CapabilityCharacterRowLike | CapabilityPersonaRecordLike,
): string | null {
  if (record.avatarPath !== undefined) {
    return isEngineImageUrl(record.avatarPath) ? record.avatarPath : null;
  }
  let data: unknown = record.data;
  if (typeof data === "string") {
    try {
      data = JSON.parse(data) as unknown;
    } catch {
      data = null;
    }
  }
  if (data !== null && typeof data === "object" && "avatarPath" in data) {
    const fallback = (data as { avatarPath?: unknown }).avatarPath;
    return isEngineImageUrl(fallback) ? fallback : null;
  }
  return null;
}

function nameFromRecordData(data: unknown): string | null {
  let value: unknown = data;
  if (typeof data === "string") {
    try {
      value = JSON.parse(data) as unknown;
    } catch {
      value = null;
    }
  }
  if (value !== null && typeof value === "object" && "name" in value) {
    const name = (value as { name?: unknown }).name;
    if (typeof name === "string" && name.trim().length > 0) {
      return [...name.trim()].slice(0, 120).join("");
    }
  }
  return null;
}

async function loadOwnerRecord(
  resources: CapabilityResourceHostLike,
  owner: OwnerRef,
): Promise<CapabilityCharacterRowLike | CapabilityPersonaRecordLike | null> {
  if (owner.kind === "character") {
    if (typeof resources.getCharacters === "function") {
      const rows = await resources.getCharacters([owner.id]);
      return rows.find((row) => row?.id === owner.id) ?? null;
    }
    if (typeof resources.listCharacters === "function") {
      const rows = await resources.listCharacters([owner.id]);
      return rows.find((row) => row?.id === owner.id) ?? null;
    }
    return null;
  }
  if (typeof resources.listPersonas === "function") {
    const rows = await resources.listPersonas([owner.id]);
    return rows.find((row) => row?.id === owner.id) ?? null;
  }
  return null;
}

// Resolves one display sprite URL for an owner and kind. Only `selected` or
// `library` resolutions count (never reference-only pictures), and the URL must
// pass Engine image URL validation with a non-SVG MIME.
async function resolveDisplaySpriteUrl(
  sprites: CapabilitySpriteHostLike | undefined,
  ownerId: string,
  kind: "expression" | "full-body",
): Promise<string | null> {
  if (!sprites || typeof sprites.resolve !== "function") return null;
  try {
    const resolved = await sprites.resolve(ownerId, { kind });
    if (resolved && (resolved.source === "selected" || resolved.source === "library")) {
      const candidate = resolved.sprite?.url;
      const mime = resolved.sprite?.mimeType;
      if (isEngineImageUrl(candidate) && mime !== "image/svg+xml") {
        return candidate;
      }
    }
  } catch {
    // A failing sprite lookup falls through to the other sources.
  }
  return null;
}

// Resolves the linked-owner sources (priorities 2 and 3, plus the full-body
// sprite lightbox candidate) for one owner. A deleted character/persona (no
// library record) yields no sprite or avatar from that owner; callers still
// keep any priority-1 explicit campaign assignment.
export async function resolveLinkedOwnerSources(
  resources: CapabilityResourceHostLike | undefined,
  sprites: CapabilitySpriteHostLike | undefined,
  owner: OwnerRef,
): Promise<{ spriteUrl: string | null; avatarUrl: string | null; fullBodySpriteUrl: string | null }> {
  const none = { spriteUrl: null, avatarUrl: null, fullBodySpriteUrl: null };
  if (!resources) return none;
  let record: CapabilityCharacterRowLike | CapabilityPersonaRecordLike | null = null;
  try {
    record = await loadOwnerRecord(resources, owner);
  } catch {
    return none;
  }
  if (!record) return none;
  const spriteUrl = await resolveDisplaySpriteUrl(sprites, owner.id, "expression");
  const fullBodySpriteUrl = await resolveDisplaySpriteUrl(sprites, owner.id, "full-body");
  const avatarUrl = avatarPathFromRecord(record);
  return { spriteUrl, avatarUrl, fullBodySpriteUrl };
}

export async function getArtForTurn(
  host: ArtHost,
  campaignId: unknown,
  query: Record<string, string | string[] | undefined>,
): Promise<RouteResult> {
  if (typeof campaignId !== "string" || !isValidCampaignId(campaignId)) {
    return invalidInput([issue("id", "id.invalid")]);
  }
  const cid = campaignId;
  const rawTurnId = queryString(query, "turnId");
  if (rawTurnId !== undefined && !isValidTurnId(rawTurnId)) {
    return invalidInput([issue("turnId", "turnId.invalid")]);
  }

  return host.queue.run(cid, async () => {
    const loaded = await host.loadCampaign(cid);
    if (!loaded.ok) return loaded.result;
    if (loaded.campaign.lifecycle === "importing") return notFoundResult("Campaign not found.");
    const campaign = loaded.campaign;
    await sweepCampaignArtFiles(host, cid, campaign.art);
    const progressRead = await host.store.readProgress(cid);
    if (!progressRead.ok) return unsupportedCampaign(progressRead.reason);
    const progress = progressRead.progress;
    const nodes = progress?.nodes ?? [];
    const nodesById = new Map(nodes.map((node) => [node.turnId, node]));
    const targetTurnId = rawTurnId ?? progress?.headTurnId ?? null;
    if (targetTurnId === null) {
      const empty: CampaignArtView = { turnId: null, placeKey: "", place: null, portraits: {} };
      return { status: 200, body: empty };
    }
    const node = nodesById.get(targetTurnId);
    if (!node || node.lost === true) return notFoundResult("Turn not found.");
    const turnRead = await host.store.readTurn(targetTurnId);
    if (!turnRead.ok) {
      if (turnRead.reason === "not_found") return notFoundResult("Turn not found.");
      return unsupportedCampaign(turnRead.reason);
    }
    if (turnRead.turn.campaignId !== cid) return notFoundResult("Turn not found.");
    const turn: TurnDocument = turnRead.turn;

    const chainTurnIds = chainTurnIdsForTurn(nodes, targetTurnId);
    const placeKey = placeKeyForLocation(turn.stateAfter.scene.location);
    const placeMatch = eligiblePlaceAssignment(campaign.art, placeKey);
    const place: ArtPlaceView | null = placeMatch
      ? {
          assetId: placeMatch.asset.id,
          url: artAssetRouteUrl(cid, placeMatch.asset.id),
          width: placeMatch.asset.width,
          height: placeMatch.asset.height,
        }
      : null;

    // Portraits only ever resolve for people the viewed Turn's own public state
    // marks known (introduced). Unintroduced or absent-unintroduced NPCs never
    // enter the subject list and never reveal a link or owner picture.
    const knownNpcIds = knownNpcIdsIn(turn.stateAfter.npcs);
    const subjects = [PLAYER_REF, ...[...knownNpcIds].sort()];
    const ownerCache = new Map<
      string,
      Promise<{ spriteUrl: string | null; avatarUrl: string | null; fullBodySpriteUrl: string | null }>
    >();
    const portraits: Record<string, ArtPortraitView> = {};

    for (const subject of subjects) {
      const faceMatch = eligibleFaceAssignment(campaign.art, subject, chainTurnIds);
      const figureMatch = eligibleFigureAssignment(campaign.art, subject, chainTurnIds);
      const owner = subject === PLAYER_REF ? campaign.playerOwner : (campaign.npcLinks[subject] ?? null);
      if (!faceMatch && !owner) continue;

      const assignmentUrl = faceMatch ? artAssetRouteUrl(cid, faceMatch.asset.id) : null;
      let spriteUrl: string | null = null;
      let avatarUrl: string | null = null;
      let fullBodySpriteUrl: string | null = null;
      if (owner) {
        const cacheKey = `${owner.kind}:${owner.id}`;
        let pending = ownerCache.get(cacheKey);
        if (!pending) {
          pending = resolveLinkedOwnerSources(host.resources, host.sprites, owner);
          ownerCache.set(cacheKey, pending);
        }
        const linked = await pending;
        spriteUrl = linked.spriteUrl;
        avatarUrl = linked.avatarUrl;
        fullBodySpriteUrl = linked.fullBodySpriteUrl;
      }

      const urls: string[] = [];
      for (const candidate of [assignmentUrl, spriteUrl, avatarUrl]) {
        if (candidate && !urls.includes(candidate)) urls.push(candidate);
      }
      if (urls.length === 0) continue;
      const source: ArtPortraitView["source"] =
        assignmentUrl && urls[0] === assignmentUrl
          ? "assignment"
          : spriteUrl && urls[0] === spriteUrl
            ? "sprite"
            : "avatar";
      // Lightbox candidates: the newest eligible figure (a full-body figure is
      // never a face), then the linked owner's full-body sprite, then the face
      // sources, deduplicated. Display-only and introduction-gated like urls.
      const figureUrls: string[] = [];
      const figureAssignmentUrl = figureMatch ? artAssetRouteUrl(cid, figureMatch.asset.id) : null;
      for (const candidate of [figureAssignmentUrl, fullBodySpriteUrl, ...urls]) {
        if (candidate && !figureUrls.includes(candidate)) figureUrls.push(candidate);
      }
      const faceFraming: ArtPortraitView["faceFraming"] =
        faceMatch === null ? null : faceMatch.asset.kind === "figure" ? "three-quarter" : "portrait";
      portraits[subject] = { urls, source, faceFraming, figureUrls };
    }

    const body: CampaignArtView = { turnId: turn.id, placeKey, place, portraits };
    return { status: 200, body };
  });
}

export async function getArtOwnerChoices(
  host: ArtHost,
  query: Record<string, string | string[] | undefined>,
): Promise<RouteResult> {
  const limitRaw = queryString(query, "limit");
  const offsetRaw = queryString(query, "offset");
  const searchRaw = queryString(query, "search");
  const issues = [];
  let limit: number = ART_LIMITS.ownerChoiceLimitDefault;
  let offset = 0;
  if (limitRaw !== undefined) {
    const parsed = Number(limitRaw);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > ART_LIMITS.ownerChoiceLimitMax) {
      issues.push(issue("limit", "limit.invalid"));
    } else {
      limit = parsed;
    }
  }
  if (offsetRaw !== undefined) {
    const parsed = Number(offsetRaw);
    if (!Number.isInteger(parsed) || parsed < 0 || parsed > 1_000_000) {
      issues.push(issue("offset", "offset.invalid"));
    } else {
      offset = parsed;
    }
  }
  let search = "";
  if (searchRaw !== undefined) {
    if (!codePointsAtMost(searchRaw, ART_LIMITS.searchCodePointsMax)) {
      issues.push(issue("search", "search.invalid"));
    } else {
      search = searchRaw.trim();
    }
  }
  if (issues.length > 0) return invalidInput(issues);

  const resources = host.resources;
  if (!resources) {
    return {
      status: 503,
      body: {
        error: ROUTE_ERROR_CODES.internal,
        message: "Character and persona choices are not available on this Engine.",
      },
    };
  }

  try {
    let characterItems: { id: string; name: string }[] = [];
    let charactersOffset = offset;
    let charactersLimit = limit;
    let charactersHasMore = false;
    if (typeof resources.listCharactersPage === "function") {
      const page = await resources.listCharactersPage({
        limit,
        offset,
        ...(search ? { search } : {}),
      });
      characterItems = (Array.isArray(page.items) ? page.items : [])
        .filter((row) => row && typeof row.id === "string" && row.id.length > 0)
        .map((row) => ({
          id: row.id,
          name: nameFromRecordData(row.data) ?? "Unnamed character",
        }));
      charactersOffset = typeof page.offset === "number" ? page.offset : offset;
      charactersLimit = typeof page.limit === "number" ? page.limit : limit;
      charactersHasMore = page.hasMore === true;
    } else if (typeof resources.listCharacters === "function") {
      const all = await resources.listCharacters();
      const needle = search.toLowerCase();
      const mapped = (Array.isArray(all) ? all : [])
        .filter((row) => row && typeof row.id === "string" && row.id.length > 0)
        .map((row) => ({
          id: row.id,
          name: nameFromRecordData(row.data) ?? "Unnamed character",
        }))
        .filter((item) => !needle || item.name.toLowerCase().includes(needle));
      characterItems = mapped.slice(offset, offset + limit);
      charactersHasMore = offset + characterItems.length < mapped.length;
    }

    let personas: { id: string; name: string }[] = [];
    if (typeof resources.listPersonas === "function") {
      const rows = await resources.listPersonas();
      const needle = search.toLowerCase();
      personas = (Array.isArray(rows) ? rows : [])
        .filter((row) => row && typeof row.id === "string" && row.id.length > 0)
        .map((row) => ({
          id: row.id,
          name: nameFromRecordData(row.data) ?? "Unnamed persona",
        }))
        .filter((item) => !needle || item.name.toLowerCase().includes(needle))
        .slice(0, ART_LIMITS.personaChoicesMax);
    }

    const body: ArtOwnersView = {
      characters: {
        items: characterItems,
        offset: charactersOffset,
        limit: charactersLimit,
        hasMore: charactersHasMore,
      },
      personas,
    };
    return { status: 200, body };
  } catch {
    return {
      status: 503,
      body: {
        error: ROUTE_ERROR_CODES.internal,
        message: "Character and persona choices could not be loaded.",
      },
    };
  }
}

function jsonErrorResponse(status: number, code: string, message: string): Response {
  return Response.json({ error: code, message }, { status });
}

// Serves only registered package-owned art files through api.files.serve.
// Never accepts a caller path, never serves SVG, and checks the registered
// asset's stored path against the canonical campaign asset path.
export async function serveArtAssetFile(
  host: ArtHost,
  campaignId: unknown,
  assetId: unknown,
  request: Request,
): Promise<Response> {
  if (
    typeof campaignId !== "string" ||
    !isValidCampaignId(campaignId) ||
    typeof assetId !== "string" ||
    !isValidArtAssetId(assetId)
  ) {
    return jsonErrorResponse(400, ROUTE_ERROR_CODES.invalidInput, "The art id is not valid.");
  }
  if (!host.files || typeof host.files.serve !== "function") {
    return jsonErrorResponse(404, ROUTE_ERROR_CODES.notFound, "Art not found.");
  }
  const cid = campaignId;
  const aid = assetId;

  const found = await host.queue.run(
    cid,
    async (): Promise<
      | {
          ok: true;
          path: string;
          mime: (typeof ART_MIMES)[number];
        }
      | { ok: false; status: number; code: string; message: string }
    > => {
      const loaded = await host.loadCampaign(cid);
      if (!loaded.ok) {
        return { ok: false, status: 404, code: ROUTE_ERROR_CODES.notFound, message: "Art not found." };
      }
      if (loaded.campaign.lifecycle === "importing") {
        return { ok: false, status: 404, code: ROUTE_ERROR_CODES.notFound, message: "Art not found." };
      }
      const asset = loaded.campaign.art.assets.find((entry) => entry.id === aid);
      if (!asset || !(ART_MIMES as readonly string[]).includes(asset.mime)) {
        return { ok: false, status: 404, code: ROUTE_ERROR_CODES.notFound, message: "Art not found." };
      }
      const expectedPath = campaignArtFilePath(cid, asset.id, asset.mime);
      if (asset.path !== expectedPath) {
        return { ok: false, status: 404, code: ROUTE_ERROR_CODES.notFound, message: "Art not found." };
      }
      return { ok: true, path: expectedPath, mime: asset.mime };
    },
  );

  if (!found.ok) {
    return jsonErrorResponse(found.status, found.code, found.message);
  }
  try {
    return await host.files.serve(found.path, request, {
      contentType: found.mime,
      cacheControl: "private, max-age=0",
    });
  } catch {
    return jsonErrorResponse(404, ROUTE_ERROR_CODES.notFound, "Art not found.");
  }
}

// Removes the campaign-owned art directory through api.files. Used by campaign
// removal and interrupted-import cleanup.
export async function removeCampaignArtFiles(
  files: CapabilityPackageFiles | undefined,
  campaignId: string,
): Promise<boolean> {
  if (!files) return true;
  if (!isValidCampaignId(campaignId)) return false;
  const folder = campaignArtDirectory(campaignId);
  try {
    await files.remove(folder);
    const entries = await files.list(`${folder}/`);
    for (const entry of entries) {
      if (typeof entry?.path === "string" && entry.path.startsWith(`${folder}/`)) {
        await files.remove(entry.path);
      }
    }
    return true;
  } catch {
    return false;
  }
}
