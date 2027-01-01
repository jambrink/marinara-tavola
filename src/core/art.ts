import { canonicalJsonLength, codePointsAtMost, truncateCodePoints } from "./canonical.ts";
import { isValidTurnId } from "./ids.ts";
import {
  errorLimitOf,
  isBoundedValidation,
  isPlainObject,
  isPositiveInteger,
  issue,
  pushValidationIssues,
  unknownKeys,
  type ValidationIssue,
  type ValidationOptions,
} from "./issues.ts";
import { NPC_ID_PATTERN, PLAYER_REF } from "./limits.ts";

// Art source priority:
//   1. Campaign explicit assignment (an eligible, ancestry-gated assignment for portraits,
//      or an exact placeKey assignment for people-free place paintings).
//   2. Sprite resolver (`runtime.sprites.resolve` selected/library picture for a linked owner).
//   3. Character or persona avatar (`avatarPath` from `getCharacters`/`listCharacters` or `listPersonas`).
//   4. No image: never initials and never placeholder art.
// Client <img> errors walk the remaining URLs in this same order and then render no image.

export const OWNER_KINDS = ["character", "persona"] as const;
export type OwnerKind = (typeof OWNER_KINDS)[number];

export interface OwnerRef {
  kind: OwnerKind;
  id: string;
}

export const ART_ASSET_KINDS = ["portrait", "place", "figure"] as const;
export type ArtAssetKind = (typeof ART_ASSET_KINDS)[number];

// Only figure assets carry a framing. A three-quarter figure can serve as a
// face (cropped client-side from the image's real size); a full-body figure
// never serves as a face and appears only in lightbox candidates.
export const ART_FRAMINGS = ["three-quarter", "full-body"] as const;
export type ArtFraming = (typeof ART_FRAMINGS)[number];

export const ART_MIMES = ["image/png", "image/jpeg", "image/webp"] as const;
export type ArtMime = (typeof ART_MIMES)[number];

export const ART_ASSET_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

export const ART_LIMITS = Object.freeze({
  npcLinksMax: 70,
  ownerIdMax: 200,
  artDirectionMax: 1000,
  assetsMax: 200,
  assignmentsMax: 500,
  canonicalCharsMax: 131_072,
  placeKeyMax: 200,
  dimensionMax: 8192,
  ownerChoiceLimitDefault: 50,
  ownerChoiceLimitMax: 100,
  personaChoicesMax: 200,
  searchCodePointsMax: 120,
});

// The largest decoded image bytes an art commit or a backup ZIP art entry may carry.
export const ART_IMAGE_MAX_BYTES = 24 * 1024 * 1024;

// Exact cost disclosure shared by Campaign creation and Settings.
export const ART_REQUEST_COST_COPY =
  "one requested image; the configured fallback connection may be tried once";

// Cost disclosure for the two-image Portraits setting: a head portrait and a
// full-body figure, each its own requested image.
export const ART_REQUEST_COST_COPY_TWO =
  "two requested images; the configured fallback connection may be tried once for each";

// Cost disclosure for the automatic painting switch in two-image mode: each
// person costs two requested images, and the fallback may be tried once each.
export const ART_AUTO_REQUEST_COST_COPY_TWO =
  "two requested images per person; the configured fallback connection may be tried once for each";

export interface ArtAsset {
  id: string;
  kind: ArtAssetKind;
  path: string;
  mime: ArtMime;
  width: number;
  height: number;
  sourceTurnId: string | null;
  /** Required exactly when kind is "figure"; absent for portrait and place. */
  framing?: ArtFraming;
}

export type ArtAssignmentTarget = { kind: "person"; id: string } | { kind: "place"; placeKey: string };

export interface ArtAssignment {
  assetId: string;
  target: ArtAssignmentTarget;
  atTurnId: string;
}

export interface CampaignArt {
  assets: ArtAsset[];
  assignments: ArtAssignment[];
}

// Views returned by GET /campaigns/:id/art?turnId=. Only public, introduction-gated
// portrait URLs and people-free place art appear here; owner ids and link maps never do.
export interface ArtPortraitView {
  /** Face candidates, ordered assignment, sprite, avatar and deduplicated. */
  urls: string[];
  source: "assignment" | "sprite" | "avatar";
  /**
   * How the face image (urls[0] when source is "assignment") must be cropped:
   * a legacy portrait uses the plain cover fit, a three-quarter figure uses the
   * computed face crop. Null when the face comes from a sprite or an avatar.
   */
  faceFraming: "portrait" | "three-quarter" | null;
  /**
   * Lightbox candidates, display-only: the newest eligible figure, then the
   * linked owner's full-body sprite, then the face sources, deduplicated.
   */
  figureUrls: string[];
}

export interface ArtPlaceView {
  assetId: string;
  url: string;
  width: number;
  height: number;
}

export interface CampaignArtView {
  turnId: string | null;
  placeKey: string;
  place: ArtPlaceView | null;
  portraits: Record<string, ArtPortraitView>;
}

export interface ArtOwnerChoice {
  id: string;
  name: string;
}

export interface ArtOwnersView {
  characters: {
    items: ArtOwnerChoice[];
    offset: number;
    limit: number;
    hasMore: boolean;
  };
  personas: ArtOwnerChoice[];
}

const ART_KEYS = ["assets", "assignments"] as const;
const ART_ASSET_KEYS = ["id", "kind", "path", "mime", "width", "height", "sourceTurnId", "framing"] as const;
const ART_ASSIGNMENT_KEYS = ["assetId", "target", "atTurnId"] as const;
const OWNER_REF_KEYS = ["kind", "id"] as const;
const TARGET_PERSON_KEYS = ["kind", "id"] as const;
const TARGET_PLACE_KEYS = ["kind", "placeKey"] as const;

function isRecordWithPlainPrototype(value: unknown): value is Record<string, unknown> {
  if (!isPlainObject(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

export function isValidArtAssetId(value: unknown): value is string {
  return typeof value === "string" && ART_ASSET_ID_PATTERN.test(value);
}

export function isValidOwnerRef(value: unknown): value is OwnerRef {
  if (!isRecordWithPlainPrototype(value)) return false;
  if (Object.keys(value).length !== OWNER_REF_KEYS.length) return false;
  if (unknownKeys(value, OWNER_REF_KEYS, "").length > 0) return false;
  if (value.kind !== "character" && value.kind !== "persona") return false;
  return (
    typeof value.id === "string" &&
    value.id.trim().length > 0 &&
    codePointsAtMost(value.id, ART_LIMITS.ownerIdMax)
  );
}

export function cloneOwnerRef(ref: OwnerRef): OwnerRef {
  return { kind: ref.kind, id: ref.id };
}

export function cloneNpcLinks(links: Record<string, OwnerRef>): Record<string, OwnerRef> {
  const result: Record<string, OwnerRef> = {};
  for (const key of Object.keys(links).sort()) {
    const owner = links[key];
    if (owner) result[key] = cloneOwnerRef(owner);
  }
  return result;
}

export function emptyCampaignArt(): CampaignArt {
  return { assets: [], assignments: [] };
}

export function cloneCampaignArt(art: CampaignArt): CampaignArt {
  return {
    assets: art.assets.map((asset) => ({ ...asset })),
    assignments: art.assignments.map((entry) => ({
      assetId: entry.assetId,
      atTurnId: entry.atTurnId,
      target: { ...entry.target } as ArtAssignmentTarget,
    })),
  };
}

// Unicode-normalized (NFC), case-folded, whitespace-collapsed scene.location.
export function placeKeyForLocation(location: unknown): string {
  if (typeof location !== "string") return "";
  const normalized = location.normalize("NFC").toLowerCase().replace(/\s+/gu, " ").trim();
  return truncateCodePoints(normalized, ART_LIMITS.placeKeyMax).trimEnd();
}

export function isArtMime(value: unknown): value is ArtMime {
  return typeof value === "string" && (ART_MIMES as readonly string[]).includes(value);
}

export function artMimeExtension(mime: ArtMime): string {
  if (mime === "image/png") return "png";
  if (mime === "image/jpeg") return "jpg";
  return "webp";
}

export function campaignArtDirectory(campaignId: string): string {
  // Package file paths forbid ":" inside a segment. Campaign ids have the form
  // "tavola:campaign:<uuid>", so the folder uses the bare campaign UUID.
  const folderName = campaignId.slice(campaignId.lastIndexOf(":") + 1);
  return `campaigns/${folderName}/art`;
}

export function campaignArtFilePath(campaignId: string, assetId: string, mime: ArtMime): string {
  return `${campaignArtDirectory(campaignId)}/${assetId}.${artMimeExtension(mime)}`;
}

export function artAssetRouteUrl(campaignId: string, assetId: string): string {
  return `/api/tavola/campaigns/${encodeURIComponent(campaignId)}/art/${encodeURIComponent(assetId)}`;
}

export function validateNpcLinks(
  value: unknown,
  path: string,
  errors: ValidationIssue[],
  options: ValidationOptions = {},
): value is Record<string, OwnerRef> {
  const errorLimit = errorLimitOf(options);
  const bounded = isBoundedValidation(options);
  const pushIssue = (entry: ValidationIssue) => {
    if (errors.length < errorLimit) errors.push(entry);
  };
  const startLength = errors.length;
  if (!isRecordWithPlainPrototype(value)) {
    pushIssue(issue(path, "npcLinks.type", "NPC links must be an object."));
    return false;
  }
  const keys = Object.keys(value);
  if (keys.length > ART_LIMITS.npcLinksMax) {
    pushIssue(
      issue(path, "npcLinks.too_long", `A campaign can keep at most ${ART_LIMITS.npcLinksMax} NPC links.`),
    );
    if (bounded) return false;
  }
  for (const npcId of keys) {
    if (errors.length >= errorLimit) break;
    if (!NPC_ID_PATTERN.test(npcId)) {
      pushIssue(issue(path, "npcLinks.invalid", "An NPC link key must be an NPC id."));
      continue;
    }
    if (!isValidOwnerRef(value[npcId])) {
      pushIssue(issue(path, "npcLinks.invalid", "An NPC link must name a character or persona."));
    }
  }
  return errors.length === startLength;
}

export function validateCampaignArt(
  value: unknown,
  campaignId: string | null,
  path: string,
  errors: ValidationIssue[],
  options: ValidationOptions = {},
): value is CampaignArt {
  const errorLimit = errorLimitOf(options);
  const bounded = isBoundedValidation(options);
  const pushIssue = (entry: ValidationIssue) => {
    if (errors.length < errorLimit) errors.push(entry);
  };
  const startLength = errors.length;
  if (!isRecordWithPlainPrototype(value)) {
    pushIssue(issue(path, "art.type", "Campaign art must be an object."));
    return false;
  }
  const remaining = () => Math.max(0, errorLimit - errors.length);
  pushValidationIssues(errors, unknownKeys(value, ART_KEYS, path, remaining()), errorLimit);
  if (errors.length >= errorLimit) return false;

  const assets = value.assets;
  const assignments = value.assignments;
  if (!Array.isArray(assets)) {
    pushIssue(issue(`${path}.assets`, "art.assets.type", "Art assets must be an array."));
  } else if (assets.length > ART_LIMITS.assetsMax) {
    pushIssue(
      issue(
        `${path}.assets`,
        "art.assets.too_long",
        `A campaign can keep at most ${ART_LIMITS.assetsMax} art images.`,
      ),
    );
    if (bounded) return false;
  }
  if (!Array.isArray(assignments)) {
    pushIssue(issue(`${path}.assignments`, "art.assignments.type", "Art assignments must be an array."));
  } else if (assignments.length > ART_LIMITS.assignmentsMax) {
    pushIssue(
      issue(
        `${path}.assignments`,
        "art.assignments.too_long",
        `A campaign can keep at most ${ART_LIMITS.assignmentsMax} art assignments.`,
      ),
    );
    if (bounded) return false;
  }
  if (!Array.isArray(assets) || !Array.isArray(assignments)) return false;

  const assetsById = new Map<string, { kind: unknown }>();
  for (let index = 0; index < assets.length && errors.length < errorLimit; index += 1) {
    const raw = assets[index];
    const entryPath = `${path}.assets[${index}]`;
    if (!isRecordWithPlainPrototype(raw)) {
      pushIssue(issue(entryPath, "art.asset.type", "An art asset must be an object."));
      continue;
    }
    pushValidationIssues(
      errors,
      unknownKeys(raw, ART_ASSET_KEYS, entryPath, Math.max(0, errorLimit - errors.length)),
      errorLimit,
    );
    const idValid = isValidArtAssetId(raw.id);
    if (!idValid) {
      pushIssue(issue(`${entryPath}.id`, "art.asset.id.invalid", "Art asset id is not valid."));
    } else if (assetsById.has(raw.id as string)) {
      pushIssue(issue(`${entryPath}.id`, "art.asset.id.duplicate", "Art asset ids must be unique."));
    } else {
      assetsById.set(raw.id as string, { kind: raw.kind });
    }
    const kindValid = raw.kind === "portrait" || raw.kind === "place" || raw.kind === "figure";
    if (!kindValid) {
      pushIssue(
        issue(
          `${entryPath}.kind`,
          "art.asset.kind.invalid",
          "Art asset kind must be portrait, place, or figure.",
        ),
      );
    }
    // Only figure assets carry a framing, and a figure always carries one.
    if (raw.kind === "figure") {
      if (typeof raw.framing !== "string" || !(ART_FRAMINGS as readonly string[]).includes(raw.framing)) {
        pushIssue(
          issue(
            `${entryPath}.framing`,
            "art.asset.framing.invalid",
            "A figure asset needs a three-quarter or full-body framing.",
          ),
        );
      }
    } else if (raw.framing !== undefined) {
      pushIssue(
        issue(`${entryPath}.framing`, "art.asset.framing.invalid", "Only a figure asset carries a framing."),
      );
    }
    const mimeValid = isArtMime(raw.mime);
    if (!mimeValid) {
      pushIssue(
        issue(`${entryPath}.mime`, "art.asset.mime.invalid", "Art asset MIME must be PNG, JPEG, or WebP."),
      );
    }
    if (!isPositiveInteger(raw.width) || (raw.width as number) > ART_LIMITS.dimensionMax) {
      pushIssue(issue(`${entryPath}.width`, "art.asset.width.invalid", "Art asset width is not valid."));
    }
    if (!isPositiveInteger(raw.height) || (raw.height as number) > ART_LIMITS.dimensionMax) {
      pushIssue(issue(`${entryPath}.height`, "art.asset.height.invalid", "Art asset height is not valid."));
    }
    if (raw.sourceTurnId !== null && !isValidTurnId(raw.sourceTurnId)) {
      pushIssue(
        issue(
          `${entryPath}.sourceTurnId`,
          "art.asset.sourceTurnId.invalid",
          "Art source turn id is not valid.",
        ),
      );
    }
    if (
      campaignId !== null &&
      idValid &&
      mimeValid &&
      raw.path !== campaignArtFilePath(campaignId, raw.id as string, raw.mime as ArtMime)
    ) {
      pushIssue(issue(`${entryPath}.path`, "art.asset.path.invalid", "Art asset path is not valid."));
    }
  }

  for (let index = 0; index < assignments.length && errors.length < errorLimit; index += 1) {
    const raw = assignments[index];
    const entryPath = `${path}.assignments[${index}]`;
    if (!isRecordWithPlainPrototype(raw)) {
      pushIssue(issue(entryPath, "art.assignment.type", "An art assignment must be an object."));
      continue;
    }
    pushValidationIssues(
      errors,
      unknownKeys(raw, ART_ASSIGNMENT_KEYS, entryPath, Math.max(0, errorLimit - errors.length)),
      errorLimit,
    );
    const asset = isValidArtAssetId(raw.assetId) ? assetsById.get(raw.assetId) : undefined;
    if (!asset) {
      pushIssue(
        issue(
          `${entryPath}.assetId`,
          "art.assignment.assetId.invalid",
          "An assignment must name a campaign asset.",
        ),
      );
    }
    if (!isValidTurnId(raw.atTurnId)) {
      pushIssue(
        issue(
          `${entryPath}.atTurnId`,
          "art.assignment.atTurnId.invalid",
          "An assignment turn id is not valid.",
        ),
      );
    }
    const target = raw.target;
    if (!isRecordWithPlainPrototype(target)) {
      pushIssue(
        issue(`${entryPath}.target`, "art.assignment.target.invalid", "An assignment target is not valid."),
      );
      continue;
    }
    if (target.kind === "person") {
      pushValidationIssues(
        errors,
        unknownKeys(
          target,
          TARGET_PERSON_KEYS,
          `${entryPath}.target`,
          Math.max(0, errorLimit - errors.length),
        ),
        errorLimit,
      );
      if (typeof target.id !== "string" || (target.id !== PLAYER_REF && !NPC_ID_PATTERN.test(target.id))) {
        pushIssue(
          issue(
            `${entryPath}.target`,
            "art.assignment.target.invalid",
            "A person target must be the player or an NPC.",
          ),
        );
      } else if (asset && asset.kind !== "portrait" && asset.kind !== "figure") {
        pushIssue(
          issue(
            `${entryPath}.target`,
            "art.assignment.kind.invalid",
            "A person target needs a portrait or figure asset.",
          ),
        );
      }
    } else if (target.kind === "place") {
      pushValidationIssues(
        errors,
        unknownKeys(
          target,
          TARGET_PLACE_KEYS,
          `${entryPath}.target`,
          Math.max(0, errorLimit - errors.length),
        ),
        errorLimit,
      );
      if (
        typeof target.placeKey !== "string" ||
        target.placeKey.length === 0 ||
        !codePointsAtMost(target.placeKey, ART_LIMITS.placeKeyMax) ||
        placeKeyForLocation(target.placeKey) !== target.placeKey
      ) {
        pushIssue(
          issue(
            `${entryPath}.target`,
            "art.assignment.placeKey.invalid",
            "A place target needs a canonical place key.",
          ),
        );
      } else if (asset && asset.kind !== "place") {
        pushIssue(
          issue(`${entryPath}.target`, "art.assignment.kind.invalid", "A place target needs a place asset."),
        );
      }
    } else {
      pushIssue(
        issue(`${entryPath}.target`, "art.assignment.target.invalid", "An assignment target is not valid."),
      );
    }
  }

  if (errors.length === startLength) {
    const length = canonicalJsonLength(value);
    if (length === null) {
      pushIssue(issue(path, "art.serialization", "Campaign art cannot be serialized."));
    } else if (length > ART_LIMITS.canonicalCharsMax) {
      pushIssue(issue(path, "art.too_large", "Campaign art records are too large."));
    }
  }
  return errors.length === startLength;
}

export type ArtCapacityResult =
  | { ok: true }
  | {
      ok: false;
      code: "art_assets_full" | "art_assignments_full" | "art_too_large";
      message: string;
    };

// Pre-write / pre-reservation cap check. Refuses before a painting is reserved
// or written and never prunes existing history-visible assignments. A new
// assignment for an already-registered asset is not blocked by the asset count cap.
export function checkArtAppendCapacity(
  art: CampaignArt,
  addition: { asset?: ArtAsset; assignment?: ArtAssignment },
): ArtCapacityResult {
  const addsAsset =
    addition.asset !== undefined && !art.assets.some((entry) => entry.id === addition.asset?.id);
  if (addsAsset && art.assets.length + 1 > ART_LIMITS.assetsMax) {
    return {
      ok: false,
      code: "art_assets_full",
      message:
        "This campaign has reached its saved art image limit. Existing art stays unchanged and remains available, but a new painting cannot be added.",
    };
  }
  if (addition.assignment !== undefined && art.assignments.length + 1 > ART_LIMITS.assignmentsMax) {
    return {
      ok: false,
      code: "art_assignments_full",
      message:
        "This campaign has reached its art assignment limit. Existing art stays unchanged and remains assigned, but a new assignment cannot be added.",
    };
  }
  const nextAssets = addition.asset ? [...art.assets, addition.asset] : art.assets;
  const nextAssignments = addition.assignment ? [...art.assignments, addition.assignment] : art.assignments;
  const length = canonicalJsonLength({ assets: nextAssets, assignments: nextAssignments });
  if (length === null || length > ART_LIMITS.canonicalCharsMax) {
    return {
      ok: false,
      code: "art_too_large",
      message:
        "This campaign's art records have reached their size limit. Existing art stays unchanged, but a new painting cannot be added.",
    };
  }
  return { ok: true };
}

export interface ArtAncestryNode {
  turnId: string;
  parentId: string | null;
  lost?: true;
}

// Indexed, non-lost Turn ids on the viewed Turn's ancestor chain, inclusive of
// the viewed Turn itself. Lost nodes are walked past without being collectable,
// matching the reader walk. Cycles stop safely.
export function chainTurnIdsForTurn(nodes: readonly ArtAncestryNode[], startTurnId: string): Set<string> {
  const byId = new Map(nodes.map((node) => [node.turnId, node]));
  const chain = new Set<string>();
  const visited = new Set<string>();
  let cursor: string | null = startTurnId;
  while (cursor !== null && !visited.has(cursor)) {
    visited.add(cursor);
    const node = byId.get(cursor);
    if (!node) break;
    if (node.lost !== true) chain.add(node.turnId);
    cursor = node.parentId;
  }
  return chain;
}

export function knownNpcIdsIn(npcs: readonly { id: string; knownToPlayer: boolean }[]): Set<string> {
  const ids = new Set<string>();
  for (const npc of npcs) {
    if (npc.knownToPlayer === true && NPC_ID_PATTERN.test(npc.id)) ids.add(npc.id);
  }
  return ids;
}

// Newest eligible person assignment on the viewed Turn's ancestry whose asset
// satisfies `accept`. Both atTurnId (assignment ancestry) and sourceTurnId
// (asset source ancestry, when non-null) must be on that chain. Callers must
// only ask for people already introduced at the viewed Turn.
function newestEligiblePersonAssignment(
  art: CampaignArt,
  personId: string,
  chainTurnIds: ReadonlySet<string>,
  accept: (asset: ArtAsset) => boolean,
): { asset: ArtAsset; assignment: ArtAssignment } | null {
  const assetsById = new Map(art.assets.map((asset) => [asset.id, asset]));
  for (let index = art.assignments.length - 1; index >= 0; index -= 1) {
    const assignment = art.assignments[index];
    if (!assignment || assignment.target.kind !== "person" || assignment.target.id !== personId) {
      continue;
    }
    if (!chainTurnIds.has(assignment.atTurnId)) continue;
    const asset = assetsById.get(assignment.assetId);
    if (!asset || !accept(asset)) continue;
    if (asset.sourceTurnId !== null && !chainTurnIds.has(asset.sourceTurnId)) continue;
    return { asset, assignment };
  }
  return null;
}

// A full-body figure is never a face.
export function isFaceAsset(asset: ArtAsset): boolean {
  return asset.kind === "portrait" || (asset.kind === "figure" && asset.framing === "three-quarter");
}

// Newest eligible face assignment for a person on the viewed Turn's ancestry:
// a portrait or a three-quarter figure. Callers must only ask for people
// already introduced at the viewed Turn.
export function eligibleFaceAssignment(
  art: CampaignArt,
  personId: string,
  chainTurnIds: ReadonlySet<string>,
): { asset: ArtAsset; assignment: ArtAssignment } | null {
  return newestEligiblePersonAssignment(art, personId, chainTurnIds, isFaceAsset);
}

// Newest eligible figure assignment (any framing) for a person on the viewed
// Turn's ancestry. This is the first lightbox candidate. Callers must only ask
// for people already introduced at the viewed Turn.
export function eligibleFigureAssignment(
  art: CampaignArt,
  personId: string,
  chainTurnIds: ReadonlySet<string>,
): { asset: ArtAsset; assignment: ArtAssignment } | null {
  return newestEligiblePersonAssignment(art, personId, chainTurnIds, (asset) => asset.kind === "figure");
}

// Newest eligible full-body figure assignment for a person on the viewed
// Turn's ancestry. The automatic two-image continuation guard uses it to
// refuse a repeat full-body request once the figure exists. Callers must only
// ask for people already introduced at the viewed Turn.
export function eligibleFullBodyAssignment(
  art: CampaignArt,
  personId: string,
  chainTurnIds: ReadonlySet<string>,
): { asset: ArtAsset; assignment: ArtAssignment } | null {
  return newestEligiblePersonAssignment(
    art,
    personId,
    chainTurnIds,
    (asset) => asset.kind === "figure" && asset.framing === "full-body",
  );
}

// The committed head a two-image full-body request may reference: a registered
// portrait asset assigned to the same person with its assignment on the viewed
// Turn's chain (newest matching assignment first). The exact derived path, MIME,
// and byte checks run in the server reserve route.
export function eligiblePortraitReference(
  art: CampaignArt,
  assetId: string,
  personId: string,
  chainTurnIds: ReadonlySet<string>,
): { asset: ArtAsset; assignment: ArtAssignment } | null {
  const asset = art.assets.find((entry) => entry.id === assetId);
  if (!asset || asset.kind !== "portrait") return null;
  for (let index = art.assignments.length - 1; index >= 0; index -= 1) {
    const assignment = art.assignments[index];
    if (!assignment || assignment.assetId !== assetId) continue;
    if (assignment.target.kind !== "person" || assignment.target.id !== personId) continue;
    if (!chainTurnIds.has(assignment.atTurnId)) continue;
    return { asset, assignment };
  }
  return null;
}

// Newest explicit people-free place painting for an exact placeKey. No Turn
// ancestry gate: reaching the place (the viewed Turn's own public scene location
// normalizes to this placeKey) is the visibility proof, even from another line.
export function eligiblePlaceAssignment(
  art: CampaignArt,
  placeKey: string,
): { asset: ArtAsset; assignment: ArtAssignment } | null {
  if (!placeKey) return null;
  const assetsById = new Map(art.assets.map((asset) => [asset.id, asset]));
  for (let index = art.assignments.length - 1; index >= 0; index -= 1) {
    const assignment = art.assignments[index];
    if (!assignment || assignment.target.kind !== "place" || assignment.target.placeKey !== placeKey) {
      continue;
    }
    const asset = assetsById.get(assignment.assetId);
    if (!asset || asset.kind !== "place") continue;
    return { asset, assignment };
  }
  return null;
}
