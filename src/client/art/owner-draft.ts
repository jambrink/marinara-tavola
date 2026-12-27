import { codePointLength } from "../../core/canonical.ts";
import { CAMPAIGN_LIMITS } from "../../core/campaign.ts";
import { isValidOwnerRef, type ArtOwnerChoice, type OwnerRef } from "../../core/art.ts";

// Pure draft and patch helpers for the shared Art foundation (image
// connection, art direction, player and NPC owner links). No DOM and no React.

export interface ArtFoundationDraft {
  imageConnectionId: string | null;
  artDirection: string;
  playerOwner: OwnerRef | null;
  npcLinks: Record<string, OwnerRef>;
}

export interface CampaignArtFoundationSource {
  imageConnectionId?: string | null;
  artDirection?: string;
  playerOwner?: OwnerRef | null;
  npcLinks?: Record<string, OwnerRef>;
}

export function sameOwnerRef(left: OwnerRef | null | undefined, right: OwnerRef | null | undefined): boolean {
  if (left == null || right == null) return left == null && right == null;
  return left.kind === right.kind && left.id === right.id;
}

function cleanConnectionId(value: unknown): string | null {
  return typeof value === "string" &&
    value.trim().length > 0 &&
    codePointLength(value) <= CAMPAIGN_LIMITS.connectionIdMax
    ? value
    : null;
}

export function artFoundationFromCampaign(source: CampaignArtFoundationSource): ArtFoundationDraft {
  const npcLinks: Record<string, OwnerRef> = {};
  const rawLinks = source.npcLinks;
  if (rawLinks && typeof rawLinks === "object" && !Array.isArray(rawLinks)) {
    for (const key of Object.keys(rawLinks)) {
      const owner = rawLinks[key];
      if (isValidOwnerRef(owner)) npcLinks[key] = { kind: owner.kind, id: owner.id };
    }
  }
  return {
    imageConnectionId: cleanConnectionId(source.imageConnectionId ?? null),
    artDirection: typeof source.artDirection === "string" ? source.artDirection : "",
    playerOwner:
      source.playerOwner != null && isValidOwnerRef(source.playerOwner)
        ? { kind: source.playerOwner.kind, id: source.playerOwner.id }
        : null,
    npcLinks,
  };
}

export function artFoundationOverLimit(draft: Pick<ArtFoundationDraft, "artDirection">): boolean {
  return codePointLength(draft.artDirection) > CAMPAIGN_LIMITS.artDirectionMax;
}

export function artDirectionLength(draft: Pick<ArtFoundationDraft, "artDirection">): number {
  return codePointLength(draft.artDirection);
}

export function buildArtCreateFields(draft: ArtFoundationDraft): {
  playerOwner: OwnerRef | null;
  imageConnectionId: string | null;
  artDirection: string;
} {
  return {
    playerOwner: draft.playerOwner ? { kind: draft.playerOwner.kind, id: draft.playerOwner.id } : null,
    imageConnectionId: draft.imageConnectionId,
    artDirection: draft.artDirection,
  };
}

export function buildArtSetupPatch(
  campaign: CampaignArtFoundationSource,
  draft: ArtFoundationDraft,
): { fields: Record<string, unknown>; changeCount: number } {
  const stored = artFoundationFromCampaign(campaign);
  const fields: Record<string, unknown> = {};
  if (draft.imageConnectionId !== stored.imageConnectionId) {
    fields.imageConnectionId = draft.imageConnectionId;
  }
  if (draft.artDirection !== stored.artDirection) {
    fields.artDirection = draft.artDirection;
  }
  if (!sameOwnerRef(draft.playerOwner, stored.playerOwner)) {
    fields.playerOwner = draft.playerOwner ? { ...draft.playerOwner } : null;
  }
  return { fields, changeCount: Object.keys(fields).length };
}

export function buildArtSettingsPatch(
  campaign: CampaignArtFoundationSource,
  revision: number,
  draft: ArtFoundationDraft,
  explicitIntent?: { npcLinkEdits?: Readonly<Record<string, OwnerRef | null>> },
): { patch: Record<string, unknown> & { expectedRevision: number }; changeCount: number } {
  const stored = artFoundationFromCampaign(campaign);
  const patch: Record<string, unknown> & { expectedRevision: number } = { expectedRevision: revision };
  let changeCount = 0;
  if (draft.imageConnectionId !== stored.imageConnectionId) {
    patch.imageConnectionId = draft.imageConnectionId;
    changeCount += 1;
  }
  if (draft.artDirection !== stored.artDirection) {
    patch.artDirection = draft.artDirection;
    changeCount += 1;
  }
  if (!sameOwnerRef(draft.playerOwner, stored.playerOwner)) {
    patch.playerOwner = draft.playerOwner ? { ...draft.playerOwner } : null;
    changeCount += 1;
  }
  const linkChanges: Record<string, OwnerRef | null> = {};
  if (explicitIntent) {
    // Explicit per-key user intent only: null is an explicit unlink command from
    // the player, never inferred from a key missing from a filtered public map.
    // Untouched keys (including hidden NPC links) are never sent.
    for (const [npcId, value] of Object.entries(explicitIntent.npcLinkEdits ?? {})) {
      if (value === null) {
        linkChanges[npcId] = null;
      } else if (isValidOwnerRef(value)) {
        linkChanges[npcId] = { kind: value.kind, id: value.id };
      }
    }
  } else {
    const keys = new Set([...Object.keys(stored.npcLinks), ...Object.keys(draft.npcLinks)]);
    for (const npcId of [...keys].sort()) {
      const before = stored.npcLinks[npcId] ?? null;
      const after = draft.npcLinks[npcId] ?? null;
      if (sameOwnerRef(before, after)) continue;
      linkChanges[npcId] = after ? { kind: after.kind, id: after.id } : null;
    }
  }
  if (Object.keys(linkChanges).length > 0) {
    patch.npcLinks = linkChanges;
    changeCount += Object.keys(linkChanges).length;
  }
  return { patch, changeCount };
}

export function ownerOptionValue(owner: OwnerRef | null): string {
  if (!owner) return "";
  return `${owner.kind}:${encodeURIComponent(owner.id)}`;
}

export function parseOwnerOptionValue(value: string): OwnerRef | null {
  if (!value) return null;
  const separator = value.indexOf(":");
  if (separator <= 0) return null;
  const kind = value.slice(0, separator);
  if (kind !== "character" && kind !== "persona") return null;
  let id = "";
  try {
    id = decodeURIComponent(value.slice(separator + 1));
  } catch {
    return null;
  }
  const owner = { kind, id } as OwnerRef;
  return isValidOwnerRef(owner) ? owner : null;
}

export function ownerChoiceOptions(
  characters: readonly ArtOwnerChoice[],
  personas: readonly ArtOwnerChoice[],
  current: OwnerRef | null,
  allLoaded: { characters?: boolean; personas?: boolean } = {},
): {
  characters: { value: string; label: string }[];
  personas: { value: string; label: string }[];
  extra: { value: string; label: string } | null;
} {
  const charOptions = characters.map((entry) => ({
    value: ownerOptionValue({ kind: "character", id: entry.id }),
    label: entry.name,
  }));
  const personaOptions = personas.map((entry) => ({
    value: ownerOptionValue({ kind: "persona", id: entry.id }),
    label: entry.name,
  }));
  let extra: { value: string; label: string } | null = null;
  if (current) {
    const value = ownerOptionValue(current);
    const present = [...charOptions, ...personaOptions].some((option) => option.value === value);
    if (!present) {
      const knownAllLoaded =
        current.kind === "character" ? allLoaded.characters === true : allLoaded.personas === true;
      const kindLabel = current.kind === "character" ? "Linked character" : "Linked persona";
      extra = {
        value,
        label: knownAllLoaded
          ? `${kindLabel} (no longer in your library)`
          : `${kindLabel} (not in the current list)`,
      };
    }
  }
  return { characters: charOptions, personas: personaOptions, extra };
}
