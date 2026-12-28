import type { CampaignArtView } from "../../core/art.ts";
import { artFetchTurnIds } from "./image-candidates.ts";

// Separate display Turn IDs from art-source Turn IDs.
// A correction head can project its public scene/hereNow onto a base story Turn
// while display rows keep the base Turn ID (keys, DOM ids, read marks). That
// projected row's people and assignment ancestry belong to the correction head,
// so art must be fetched with the correction head's Turn ID. Plain rows use
// their own Turn ID. Fetched views keyed by art-source ID are aliased back to
// display IDs for callers that index by display Turn ID.

export function placeArtForSafeSceneTurn(
  artByTurn: Readonly<Record<string, CampaignArtView | undefined>>,
  safeSceneTurn: { id: string } | null,
): CampaignArtView["place"] | null {
  return safeSceneTurn ? (artByTurn[safeSceneTurn.id]?.place ?? null) : null;
}

export interface CorrectionArtBinding {
  projectedBaseTurnId: string;
  correctionHeadTurnId: string;
}

export interface TurnArtRowIdentity {
  displayTurnId: string;
  artSourceTurnId: string;
}

// Mirrors baseTurnsWithLiveCurrentProjection's projection guard so art source
// selection never diverges from which rows carry projected public state.
export function correctionArtBindingFor(input: {
  isLiveView: boolean;
  latestBaseTurn: { id: string; scene: unknown; hereNow: unknown } | null;
  headKind: string | null | undefined;
  liveCurrentTurn: {
    id: string;
    scene: unknown;
    hereNow: unknown;
  } | null;
}): CorrectionArtBinding | null {
  const { isLiveView, latestBaseTurn, headKind, liveCurrentTurn } = input;
  if (!isLiveView || !latestBaseTurn || headKind !== "correction" || !liveCurrentTurn) return null;
  if (liveCurrentTurn.id === latestBaseTurn.id) return null;
  if (liveCurrentTurn.scene === latestBaseTurn.scene && liveCurrentTurn.hereNow === latestBaseTurn.hereNow) {
    return null;
  }
  return {
    projectedBaseTurnId: latestBaseTurn.id,
    correctionHeadTurnId: liveCurrentTurn.id,
  };
}

// Resolves the Turn ID to pass to GET /campaigns/:id/art?turnId=... for a row.
export function artSourceTurnIdForRow(input: {
  turnId: string;
  usesCorrectionProjection: boolean;
  binding: CorrectionArtBinding | null;
}): string {
  const { turnId, usesCorrectionProjection, binding } = input;
  if (
    usesCorrectionProjection &&
    binding !== null &&
    (turnId === binding.projectedBaseTurnId || turnId === binding.correctionHeadTurnId)
  ) {
    return binding.correctionHeadTurnId;
  }
  return turnId;
}

// Builds unique display -> art-source rows and the deduplicated source Turn ID
// list to fetch (valid Tavola Turn IDs only). Order is stable by first use.
export function buildTurnArtPlan(
  rows: readonly { turnId: string; usesCorrectionProjection: boolean }[],
  binding: CorrectionArtBinding | null,
): { rows: TurnArtRowIdentity[]; fetchTurnIds: string[] } {
  const identities: TurnArtRowIdentity[] = [];
  const seenPair = new Set<string>();
  for (const row of rows) {
    const artSourceTurnId = artSourceTurnIdForRow({
      turnId: row.turnId,
      usesCorrectionProjection: row.usesCorrectionProjection,
      binding,
    });
    const pairKey = `${row.turnId}\n${artSourceTurnId}`;
    if (seenPair.has(pairKey)) continue;
    seenPair.add(pairKey);
    identities.push({ displayTurnId: row.turnId, artSourceTurnId });
  }
  return {
    rows: identities,
    fetchTurnIds: artFetchTurnIds(identities.map((entry) => entry.artSourceTurnId)),
  };
}

// Effect cleanup makes only reads that have not settled eligible for the next
// plan. Settled successes are already cached and settled failures stay attempted
// so a broken read does not create a retry loop.
export function retryCancelledArtFetchIds(attempted: Set<string>, pending: ReadonlySet<string>): void {
  for (const id of pending) attempted.delete(id);
}

// Aliases fetched art views (keyed by artSourceTurnId, as useTurnArt keys them)
// onto display Turn IDs. A projected base display ID maps to the correction head
// art view, never to an art view resolved under the unprojected base Turn.
export function aliasArtViewsToDisplayIds(
  plan: readonly TurnArtRowIdentity[],
  fetchedBySourceId: Readonly<Record<string, CampaignArtView>>,
): Record<string, CampaignArtView> {
  const out: Record<string, CampaignArtView> = {};
  for (const { displayTurnId, artSourceTurnId } of plan) {
    const view = fetchedBySourceId[artSourceTurnId];
    if (view && !Object.prototype.hasOwnProperty.call(out, displayTurnId)) {
      out[displayTurnId] = view;
    }
  }
  return out;
}
