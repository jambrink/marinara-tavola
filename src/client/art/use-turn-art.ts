import { useEffect, useMemo, useRef, useState } from "react";
import type { CampaignArtView } from "../../core/art.ts";
import { getCampaignArt } from "../api.ts";
import { artFetchTurnIds } from "./image-candidates.ts";
import { retryCancelledArtFetchIds } from "./turn-art-source.ts";

const EMPTY_ART_VIEWS: Record<string, CampaignArtView> = Object.freeze({});
const BATCH_SIZE = 40;
const WORKERS = 4;

// Loads server-resolved art views for displayed reader Turns when Art is on.
// When Art is Off it returns an empty map immediately on that render and aborts
// any in-flight fetches, so no images, initials, or figure triggers can appear.
// Results cache per (campaign, revision) and refresh when the campaign revision
// changes (for example after linking an NPC in Settings). A failed art read
// leaves words-only presentation for that Turn without retry loops.
export function useTurnArt(
  campaignId: string,
  turnIds: readonly string[],
  enabled: boolean,
  refreshKey: number,
): Record<string, CampaignArtView> {
  const resetKey = `${campaignId}:${refreshKey}`;
  const turnIdsKey = useMemo(() => artFetchTurnIds(turnIds).join("\n"), [turnIds]);
  const [loaded, setLoaded] = useState<{ key: string; entries: Record<string, CampaignArtView> }>({
    key: resetKey,
    entries: {},
  });
  const [batchTick, setBatchTick] = useState(0);
  const attemptedRef = useRef<{ key: string; ids: Set<string> }>({ key: resetKey, ids: new Set() });
  const controllerRef = useRef<AbortController | null>(null);

  useEffect(() => {
    attemptedRef.current = { key: resetKey, ids: new Set() };
    if (!enabled) {
      controllerRef.current = null;
      return;
    }
    const controller = new AbortController();
    controllerRef.current = controller;
    return () => {
      controller.abort();
      if (controllerRef.current === controller) controllerRef.current = null;
    };
  }, [enabled, resetKey]);

  useEffect(() => {
    if (!enabled) return;
    const controller = controllerRef.current;
    if (!controller || controller.signal.aborted) return;
    if (attemptedRef.current.key !== resetKey) {
      attemptedRef.current = { key: resetKey, ids: new Set() };
    }
    const attempted = attemptedRef.current.ids;
    const entries = loaded.key === resetKey ? loaded.entries : {};
    const ids = (turnIdsKey ? turnIdsKey.split("\n") : []).filter(
      (id) => id.length > 0 && !Object.prototype.hasOwnProperty.call(entries, id) && !attempted.has(id),
    );
    if (ids.length === 0) return;
    const batch = ids.slice(0, BATCH_SIZE);
    for (const id of batch) attempted.add(id);
    const pending = new Set(batch);

    let cancelled = false;
    let cursor = 0;
    const worker = async () => {
      while (cursor < batch.length) {
        const turnId = batch[cursor]!;
        cursor += 1;
        try {
          const view = await getCampaignArt(campaignId, turnId, controller.signal);
          if (cancelled || controller.signal.aborted) continue;
          setLoaded((previous) => {
            const base = previous.key === resetKey ? previous.entries : {};
            return { key: resetKey, entries: { ...base, [turnId]: view } };
          });
        } catch {
          // A failed art read leaves words-only presentation for that Turn.
        } finally {
          pending.delete(turnId);
        }
      }
    };
    void Promise.all(Array.from({ length: Math.min(WORKERS, batch.length) }, () => worker())).then(() => {
      if (!cancelled) setBatchTick((value) => value + 1);
    });
    return () => {
      cancelled = true;
      retryCancelledArtFetchIds(attempted, pending);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, campaignId, resetKey, turnIdsKey, batchTick]);

  if (!enabled) return EMPTY_ART_VIEWS;
  return loaded.key === resetKey ? loaded.entries : EMPTY_ART_VIEWS;
}
