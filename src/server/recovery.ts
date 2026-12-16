import type { Campaign } from "../core/campaign.ts";
import type { ValidationIssue } from "../core/issues.ts";
import { PROGRESS_LIMITS, type Progress, type ProgressInterruptedEntry } from "../core/progress.ts";
import type { CapabilityDocumentRecord } from "./host-types.ts";
import type { ProbeJobManager } from "./jobs.ts";
import type { CampaignQueue } from "./queue.ts";
import type { TavolaDocumentStore } from "./store.ts";

export type RecoveryOutcome =
  | {
      ok: true;
      record: CapabilityDocumentRecord | null;
      progress: Progress | null;
      changed: boolean;
    }
  | { ok: false; reason: "invalid_progress" | "conflict"; errors: ValidationIssue[] };

export function appendInterrupted(
  current: readonly ProgressInterruptedEntry[],
  entry: ProgressInterruptedEntry,
): ProgressInterruptedEntry[] {
  const filtered = current.filter((item) => item.requestId !== entry.requestId);
  filtered.push({
    requestId: entry.requestId,
    requestHash: entry.requestHash,
    at: entry.at,
  });
  return filtered.slice(-PROGRESS_LIMITS.interruptedMax);
}

function cloneProgress(progress: Progress): Progress {
  return {
    schemaVersion: progress.schemaVersion,
    campaignId: progress.campaignId,
    headTurnId: progress.headTurnId,
    nodes: progress.nodes.map((node) => ({ ...node })),
    inflight: progress.inflight ? { ...progress.inflight } : null,
    interrupted: progress.interrupted.map((entry) => ({ ...entry })),
    turnLost: progress.turnLost
      ? { at: progress.turnLost.at, lostTurnIds: [...progress.turnLost.lostTurnIds] }
      : null,
  };
}

async function transformProgress(
  store: TavolaDocumentStore,
  jobs: ProbeJobManager,
  campaign: Campaign,
  progress: Progress,
  nowIso: () => string,
): Promise<{ progress: Progress; changed: boolean }> {
  const working = cloneProgress(progress);
  let changed = false;

  if (working.inflight) {
    const inflight = working.inflight;
    const liveJobId = jobs.liveTurnJob(campaign.id, inflight.requestId);
    if (!liveJobId) {
      const alreadyIndexed = working.nodes.some((node) => node.turnId === inflight.turnId);
      if (!alreadyIndexed) {
        try {
          await store.removeTurnById(inflight.turnId);
        } catch {
          // Stale Turn removal is best effort. Keep recovering the marker.
        }
      }
      working.interrupted = appendInterrupted(working.interrupted, {
        requestId: inflight.requestId,
        requestHash: inflight.requestHash,
        at: nowIso(),
      });
      working.inflight = null;
      changed = true;
    }
  }

  if (working.headTurnId !== null) {
    let cursor: string | null = working.headTurnId;
    const lostIds = new Set<string>(working.turnLost?.lostTurnIds ?? []);
    let discoveredLost = false;
    while (cursor !== null) {
      const node = working.nodes.find((entry) => entry.turnId === cursor);
      if (!node) {
        cursor = null;
        break;
      }
      const read = await store.readTurn(cursor);
      if (read.ok && read.turn.campaignId === campaign.id) break;
      if (!read.ok && read.reason === "invalid") {
        // The body exists but fails validation. Never drop the head for it.
        // The campaign detail reports the stored-invalid state.
        break;
      }
      if (node.lost !== true) {
        node.lost = true;
        changed = true;
      }
      if (!lostIds.has(node.turnId)) {
        lostIds.add(node.turnId);
        discoveredLost = true;
        changed = true;
      }
      if (node.parentId === null) {
        cursor = null;
        break;
      }
      cursor = node.parentId;
    }
    if (cursor !== working.headTurnId) {
      working.headTurnId = cursor;
      changed = true;
    }
    if (discoveredLost) {
      working.turnLost = {
        at: nowIso(),
        lostTurnIds: Array.from(lostIds).slice(-PROGRESS_LIMITS.lostTurnIdsMax),
      };
    }
  }

  return { progress: working, changed };
}

// Lazy recovery for one campaign. Reads never write when there is nothing to
// recover. The caller must hold the campaign queue. Inflight recovery applies to
// every Turn kind, including roll and back_off: a stale marker leaves an
// interrupted entry and clears the marker.
export async function recoverCampaignProgress(
  store: TavolaDocumentStore,
  jobs: ProbeJobManager,
  campaign: Campaign,
  nowIso: () => string,
): Promise<RecoveryOutcome> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const read = await store.readProgress(campaign.id);
    if (!read.ok) {
      return { ok: false, reason: "invalid_progress", errors: read.errors };
    }
    if (!read.progress || !read.record) {
      return { ok: true, record: null, progress: null, changed: false };
    }
    if (campaign.lifecycle === "importing") {
      return { ok: true, record: read.record, progress: read.progress, changed: false };
    }
    const transformed = await transformProgress(store, jobs, campaign, read.progress, nowIso);
    if (!transformed.changed) {
      return { ok: true, record: read.record, progress: transformed.progress, changed: false };
    }
    try {
      const saved = await store.updateProgress(transformed.progress, read.record.revision, nowIso());
      if (saved) {
        return { ok: true, record: saved, progress: transformed.progress, changed: true };
      }
    } catch {
      // Retry from a fresh read when a concurrent writer changed the revision.
    }
  }
  return {
    ok: false,
    reason: "conflict",
    errors: [],
  };
}

async function clearInflightAttempt(
  store: TavolaDocumentStore,
  campaignId: string,
  requestId: string,
  nowIso: () => string,
  restoreHeadTurnId?: string | null,
): Promise<boolean | null> {
  let read;
  try {
    read = await store.readProgress(campaignId);
  } catch {
    return false;
  }
  if (!read.ok) return false;
  if (!read.record || !read.progress) return true;
  if (read.progress.inflight?.requestId !== requestId) return true;
  try {
    const saved = await store.updateProgress(
      {
        ...read.progress,
        inflight: null,
        ...(restoreHeadTurnId !== undefined ? { headTurnId: restoreHeadTurnId } : {}),
      },
      read.record.revision,
      nowIso(),
    );
    return saved !== null;
  } catch {
    return false;
  }
}

// Clear the inflight marker guarded by the request id, with one retry.
export async function clearInflightForRequest(
  store: TavolaDocumentStore,
  campaignId: string,
  requestId: string,
  nowIso: () => string,
  restoreHeadTurnId?: string | null,
): Promise<boolean> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const result = await clearInflightAttempt(store, campaignId, requestId, nowIso, restoreHeadTurnId);
    if (result === true) return true;
    if (result === null) return false;
  }
  return false;
}

export function scheduleClearInflight(
  queue: CampaignQueue,
  store: TavolaDocumentStore,
  campaignId: string,
  requestId: string,
  nowIso: () => string,
): Promise<boolean> {
  return queue.run(campaignId, () => clearInflightForRequest(store, campaignId, requestId, nowIso));
}
