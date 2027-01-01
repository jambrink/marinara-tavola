import type { Campaign } from "../core/campaign.ts";
import type { ValidationIssue } from "../core/issues.ts";
import { FAILURE_CODES } from "../core/codes.ts";
import {
  PROGRESS_LIMITS,
  cloneProgressLines,
  isTurnOnChain,
  openingFailureRecord,
  type Progress,
  type ProgressInterruptedEntry,
  type ProgressOpeningFailure,
} from "../core/progress.ts";
import type { CapabilityDocumentRecord } from "./host-types.ts";
import { interruptedMessageFor, type JobManager } from "./jobs.ts";
import type { CampaignQueue } from "./queue.ts";
import type { TavolaDocumentStore } from "./store.ts";

export type RecoveryOutcome =
  | {
      ok: true;
      record: CapabilityDocumentRecord | null;
      progress: Progress | null;
      changed: boolean;
    }
  | { ok: false; reason: "invalid_progress" | "conflict"; errors: ValidationIssue[] }
  | {
      ok: false;
      reason: "unsupported";
      kind: "older" | "newer" | "invalid";
      errors: ValidationIssue[];
    };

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
    turnAnnotations: progress.turnAnnotations.map((annotation) => ({
      turnId: annotation.turnId,
      ...(annotation.feedback !== undefined ? { feedback: { ...annotation.feedback } } : {}),
      ...(annotation.speaker !== undefined
        ? {
            speaker: {
              ...annotation.speaker,
              quotes: annotation.speaker.quotes.map((row) => ({ ...row })),
            },
          }
        : {}),
      ...(annotation.bookmark !== undefined ? { bookmark: { ...annotation.bookmark } } : {}),
    })),
    lines: cloneProgressLines(progress.lines),
    activeLineId: progress.activeLineId,
    ...(progress.openingFailure ? { openingFailure: { ...progress.openingFailure } } : {}),
  };
}

async function transformProgress(
  store: TavolaDocumentStore,
  jobs: JobManager,
  campaign: Campaign,
  progress: Progress,
  nowIso: () => string,
): Promise<{ progress: Progress; changed: boolean }> {
  const working = cloneProgress(progress);
  let changed = false;
  const lostIds = new Set<string>(working.turnLost?.lostTurnIds ?? []);
  let discoveredLost = false;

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
      const at = nowIso();
      working.interrupted = appendInterrupted(working.interrupted, {
        requestId: inflight.requestId,
        requestHash: inflight.requestHash,
        at,
      });
      if (inflight.kind === "opening" && !alreadyIndexed) {
        working.openingFailure = openingFailureRecord(
          FAILURE_CODES.interrupted,
          interruptedMessageFor("opening"),
          at,
        );
      }
      working.inflight = null;
      changed = true;
    }
  }

  if (working.headTurnId !== null) {
    let cursor: string | null = working.headTurnId;
    const visited = new Set<string>();
    let cyclic = false;
    while (cursor !== null) {
      if (visited.has(cursor)) {
        // Defensive only: the Progress validator rejects parent cycles, so a
        // stored document never reaches this walk with a cycle. Stop rather
        // than loop, and leave the head unchanged.
        cyclic = true;
        break;
      }
      visited.add(cursor);
      const node = working.nodes.find((entry) => entry.turnId === cursor);
      if (!node) {
        cursor = null;
        break;
      }
      const read = await store.readTurn(cursor);
      if (read.ok && read.turn.campaignId === campaign.id) break;
      if (!read.ok && read.reason !== "not_found") {
        // Unsupported or invalid Turn bodies are never rewritten by recovery.
        // The campaign is reported as unsupported instead.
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
    if (!cyclic && cursor !== working.headTurnId) {
      working.headTurnId = cursor;
      changed = true;
    }
  }

  // Named line tips: a healthy tip (loadable, owned, not marked lost) never
  // moves, active or inactive. A lost tip moves to its nearest loadable
  // ancestor; forkTurnId stays on the new tip's chain. All changes land in
  // the same single Progress write below.
  if (working.lines.length > 0) {
    const nodeById = new Map(working.nodes.map((node) => [node.turnId, node]));
    const turnCache = new Map<string, boolean>();
    const loadableTurn = async (turnId: string): Promise<boolean> => {
      const cached = turnCache.get(turnId);
      if (cached !== undefined) return cached;
      const read = await store.readTurn(turnId);
      const ok = read.ok && read.turn.campaignId === campaign.id;
      turnCache.set(turnId, ok);
      return ok;
    };
    for (let index = 0; index < working.lines.length; index += 1) {
      const line = working.lines[index];
      if (!line) continue;
      const tipNode = nodeById.get(line.tipTurnId);
      if (tipNode && tipNode.lost !== true && (await loadableTurn(line.tipTurnId))) {
        continue;
      }
      const visited = new Set<string>();
      let cursor: string | null = line.tipTurnId;
      let foundId: string | null = null;
      while (cursor !== null && !visited.has(cursor)) {
        visited.add(cursor);
        const node = nodeById.get(cursor);
        if (!node) {
          cursor = null;
          break;
        }
        if (node.lost !== true && (await loadableTurn(cursor))) {
          foundId = cursor;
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
        cursor = node.parentId;
      }
      if (foundId !== null && foundId !== line.tipTurnId) {
        const forkTurnId = isTurnOnChain(working.nodes, line.forkTurnId, foundId) ? line.forkTurnId : foundId;
        working.lines[index] = { ...line, forkTurnId, tipTurnId: foundId };
        changed = true;
      }
    }
  }

  if (discoveredLost) {
    working.turnLost = {
      at: nowIso(),
      lostTurnIds: Array.from(lostIds).slice(-PROGRESS_LIMITS.lostTurnIdsMax),
    };
  }

  return { progress: working, changed };
}

// Lazy recovery for one campaign. Reads never write when there is nothing to
// recover or when a stored document is unsupported. The caller must hold the
// campaign queue. Inflight recovery applies to every Turn kind, including roll
// and back_off: a stale marker leaves an interrupted entry and clears the marker.
export async function recoverCampaignProgress(
  store: TavolaDocumentStore,
  jobs: JobManager,
  campaign: Campaign,
  nowIso: () => string,
): Promise<RecoveryOutcome> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const read = await store.readProgress(campaign.id);
    if (!read.ok) {
      return { ok: false, reason: "unsupported", kind: read.reason, errors: read.errors };
    }
    if (!read.progress || !read.record) {
      return { ok: true, record: null, progress: null, changed: false };
    }
    if (campaign.lifecycle === "importing") {
      return { ok: true, record: read.record, progress: read.progress, changed: false };
    }
    // Classify the Turns recovery or prompt reads would touch before any
    // write. A Turn from another schema version or a malformed Turn makes the
    // whole campaign unsupported, so recovery leaves every document untouched.
    let cursor: string | null = read.progress.headTurnId;
    const visited = new Set<string>();
    while (cursor !== null && !visited.has(cursor)) {
      visited.add(cursor);
      const node = read.progress.nodes.find((entry) => entry.turnId === cursor);
      if (!node) break;
      const turnRead = await store.readTurn(cursor, { classificationOnly: true });
      if (!turnRead.ok && turnRead.reason !== "not_found") {
        return {
          ok: false,
          reason: "unsupported",
          kind: turnRead.reason,
          errors: turnRead.errors,
        };
      }
      cursor = node.parentId;
    }
    // Also classify line tip chains that branch away from the head chain so a
    // lost inactive tip never causes recovery to skip an unsupported Turn.
    for (const line of read.progress.lines) {
      let tipCursor: string | null = line.tipTurnId;
      const tipVisited = new Set<string>();
      while (tipCursor !== null && !tipVisited.has(tipCursor) && !visited.has(tipCursor)) {
        tipVisited.add(tipCursor);
        visited.add(tipCursor);
        const node = read.progress.nodes.find((entry) => entry.turnId === tipCursor);
        if (!node) break;
        const turnRead = await store.readTurn(tipCursor, { classificationOnly: true });
        if (!turnRead.ok && turnRead.reason !== "not_found") {
          return {
            ok: false,
            reason: "unsupported",
            kind: turnRead.reason,
            errors: turnRead.errors,
          };
        }
        tipCursor = node.parentId;
      }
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
  openingFailure?: ProgressOpeningFailure,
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
        ...(openingFailure !== undefined ? { openingFailure } : {}),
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
  openingFailure?: ProgressOpeningFailure,
): Promise<boolean> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const result = await clearInflightAttempt(
      store,
      campaignId,
      requestId,
      nowIso,
      restoreHeadTurnId,
      openingFailure,
    );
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
  openingFailure?: ProgressOpeningFailure,
): Promise<boolean> {
  return queue.run(campaignId, () =>
    clearInflightForRequest(store, campaignId, requestId, nowIso, undefined, openingFailure),
  );
}
