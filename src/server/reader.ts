import type { PublicCheckView } from "../core/check.ts";
import { isValidCampaignId, type Campaign } from "../core/campaign.ts";
import { ROUTE_ERROR_CODES } from "../core/codes.ts";
import { isValidTurnId } from "../core/ids.ts";
import type { ProgressNode } from "../core/progress.ts";
import {
  READER_PAGE_BYTE_CAP,
  READER_PAGE_TURN_LIMIT,
  planReaderWalk,
  readerPersonPositions,
  type ReaderChainContext,
} from "../core/reader.ts";
import { publicSpeakerLabelText } from "../core/speaker-labels.ts";
import type { TurnDocument } from "../core/turn.ts";
import { invalidInput, issue, jsonByteLength, unsupportedCampaign, type RouteResult } from "./http.ts";
import type { CampaignQueue } from "./queue.ts";
import type { TavolaDocumentStore } from "./store.ts";
import {
  maskSpeakerQuotes,
  publicTurnCheckView,
  readerTurnDerivationInput,
  readerTurnView,
  type ReaderPersonPositionView,
  type ReaderTurnView,
} from "./views.ts";

// The paged public reader. GET /campaigns/:id/reader walks the Progress node
// ancestors from a tip without moving the head and without any durable write,
// and returns at most READER_PAGE_TURN_LIMIT non-correction Turns under a byte
// cap measured on the final projected views. Every Turn projects through the
// same public redaction as the normal Turn view; raw stateAfter, operations,
// and stored speaker rows never leave the server.
//
// Position derivations use first-chain-Turn semantics: the server scans older
// readable visible Turns (never newer state) to emit each introduction and
// arrival exactly once, on the page that contains the first such Turn.

export interface ReaderHost {
  store: TavolaDocumentStore;
  queue: CampaignQueue;
  // Loads the campaign for a read route, including the standard first-touch
  // recovery every read route runs. Never moves the head.
  loadCampaign: (
    campaignId: string,
  ) => Promise<{ ok: true; campaign: Campaign } | { ok: false; result: RouteResult }>;
  readerPageByteCap?: number;
}

export interface ReaderPageBody {
  tipTurnId: string | null;
  headTurnId: string | null;
  turns: ReaderTurnView[];
  // Cursor for the earlier page. Normally the oldest Turn on this page; when
  // every planned Turn was unreadable it advances past the attempted window so
  // later requests reach older readable Turns. Null when the walk provably
  // reached the chain start.
  before: string | null;
  // Lost or unreadable nodes skipped during this page's walk.
  skippedUnreadable: number;
}

function queryString(query: Record<string, string | string[] | undefined>, key: string): string | undefined {
  const value = query[key];
  return typeof value === "string" ? value : undefined;
}

function notFound(message: string): RouteResult {
  return { status: 404, body: { error: ROUTE_ERROR_CODES.notFound, message } };
}

// Reads one Turn through the per-request cache. Unreadable and wrong-campaign
// Turns cache as null; they are not visible and are skipped by derivations.
async function readCached(
  host: ReaderHost,
  cache: Map<string, TurnDocument | null>,
  turnId: string,
  campaignId: string,
): Promise<TurnDocument | null> {
  const cached = cache.get(turnId);
  if (cached !== undefined) return cached;
  const read = await host.store.readTurn(turnId);
  const turn = read.ok && read.turn.campaignId === campaignId ? read.turn : null;
  cache.set(turnId, turn);
  return turn;
}

// The resolved public check offer for a resolution Turn (roll or back off):
// the nearest ancestor node that offered the resolved check id, projected
// through the public redaction. Null when the offering Turn cannot be read.
async function offeringCheckForResolution(
  host: ReaderHost,
  nodesById: Map<string, ProgressNode>,
  cache: Map<string, TurnDocument | null>,
  campaignId: string,
  turn: TurnDocument,
  checkId: string,
): Promise<PublicCheckView | null> {
  const visited = new Set<string>();
  let parentId = turn.parentId;
  while (parentId !== null && !visited.has(parentId)) {
    visited.add(parentId);
    const node = nodesById.get(parentId);
    if (!node) return null;
    if (node.offeredCheckId === checkId) {
      const offering = await readCached(host, cache, node.turnId, campaignId);
      if (offering === null) return null;
      return publicTurnCheckView(offering);
    }
    parentId = node.parentId;
  }
  return null;
}

// Computes the ancestor context for one page from older readable visible Turns
// only. The nearest readable visible ancestor of the oldest page Turn is the
// anchor for known state (monotonic along the visible chain); the scan then
// continues backwards until every present candidate is resolved or the chain
// start is reached, so arrivals emit exactly once. Corrections, lost nodes,
// and unreadable Turns are not visible and are skipped.
async function computeChainContext(
  host: ReaderHost,
  nodesById: Map<string, ProgressNode>,
  cache: Map<string, TurnDocument | null>,
  campaignId: string,
  pageTurns: readonly TurnDocument[],
): Promise<ReaderChainContext> {
  const knownAtAnchor = new Set<string>();
  const presentBeforePage = new Set<string>();
  const oldest = pageTurns[0];
  if (oldest === undefined) {
    return { knownAtAnchor, anchorIsChainStart: true, presentBeforePage };
  }
  const unresolvedKnown = new Set(
    oldest.stateAfter.npcs.filter((npc) => npc.knownToPlayer === true).map((npc) => npc.id),
  );
  const unresolvedPresent = new Set<string>();
  for (const turn of pageTurns) {
    for (const id of turn.stateAfter.scene.presentIds) unresolvedPresent.add(id);
  }
  if (unresolvedKnown.size === 0 && unresolvedPresent.size === 0) {
    return { knownAtAnchor, anchorIsChainStart: true, presentBeforePage };
  }
  let anchorFound = false;
  const visited = new Set<string>();
  let cursor = oldest.parentId;
  while (cursor !== null && !visited.has(cursor)) {
    visited.add(cursor);
    const node = nodesById.get(cursor);
    if (!node) break;
    if (node.kind === "correction" || node.lost === true) {
      cursor = node.parentId;
      continue;
    }
    const turn = await readCached(host, cache, node.turnId, campaignId);
    if (turn === null) {
      cursor = node.parentId;
      continue;
    }
    if (!anchorFound) {
      // The first readable visible ancestor resolves every known candidate:
      // known there means first known before the page; not known there means
      // first known on the page (monotonicity over the visible chain).
      anchorFound = true;
      for (const npc of turn.stateAfter.npcs) {
        if (npc.knownToPlayer === true && unresolvedKnown.has(npc.id)) knownAtAnchor.add(npc.id);
      }
      unresolvedKnown.clear();
    }
    for (const id of turn.stateAfter.scene.presentIds) {
      if (unresolvedPresent.has(id)) {
        presentBeforePage.add(id);
        unresolvedPresent.delete(id);
      }
    }
    if (unresolvedPresent.size === 0 && unresolvedKnown.size === 0) break;
    cursor = node.parentId;
  }
  return { knownAtAnchor, anchorIsChainStart: !anchorFound, presentBeforePage };
}

export async function getReaderPage(
  host: ReaderHost,
  campaignId: unknown,
  query: Record<string, string | string[] | undefined>,
): Promise<RouteResult> {
  if (typeof campaignId !== "string" || !isValidCampaignId(campaignId)) {
    return invalidInput([issue("id", "id.invalid")]);
  }
  const cid = campaignId;
  const tipTurnId = queryString(query, "tipTurnId");
  const beforeTurnId = queryString(query, "before");
  const limitRaw = queryString(query, "limit");
  const issues = [];
  if (tipTurnId !== undefined && !isValidTurnId(tipTurnId)) {
    issues.push(issue("tipTurnId", "tipTurnId.invalid"));
  }
  if (beforeTurnId !== undefined && !isValidTurnId(beforeTurnId)) {
    issues.push(issue("before", "before.invalid"));
  }
  let limit = READER_PAGE_TURN_LIMIT;
  if (limitRaw !== undefined) {
    const parsed = Number(limitRaw);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > READER_PAGE_TURN_LIMIT) {
      issues.push(issue("limit", "limit.invalid"));
    } else {
      limit = parsed;
    }
  }
  if (issues.length > 0) return invalidInput(issues);

  return host.queue.run(cid, async () => {
    const loaded = await host.loadCampaign(cid);
    if (!loaded.ok) return loaded.result;
    if (loaded.campaign.lifecycle === "importing") return notFound("Campaign not found.");
    const progressRead = await host.store.readProgress(cid);
    if (!progressRead.ok) return unsupportedCampaign(progressRead.reason);
    const progress = progressRead.progress;
    const headTurnId = progress?.headTurnId ?? null;
    const tip = tipTurnId ?? headTurnId;
    if (tip === null) {
      const body: ReaderPageBody = {
        tipTurnId: null,
        headTurnId,
        turns: [],
        before: null,
        skippedUnreadable: 0,
      };
      return { status: 200, body };
    }
    const walk = planReaderWalk(progress?.nodes ?? [], { tipTurnId: tip, beforeTurnId, limit });
    if (!walk.ok) return notFound("Turn not found.");
    const nodesById = new Map((progress?.nodes ?? []).map((node) => [node.turnId, node]));
    const cache = new Map<string, TurnDocument | null>();

    // Phase 1: load every planned Turn (newest first), skipping unreadable
    // ones, and project each through the public redaction. Resolution Turns
    // (roll and back off) carry their resolved public offering check even when
    // the offering Turn sits on another page.
    const annotationsByTurn = new Map(
      (progress?.turnAnnotations ?? []).map((annotation) => [annotation.turnId, annotation]),
    );
    const loadedTurns: { turn: TurnDocument; view: ReaderTurnView }[] = [];
    let skippedUnreadable = walk.plan.skippedLost;
    for (const turnId of walk.plan.turnIds) {
      const turn = await readCached(host, cache, turnId, cid);
      if (turn === null) {
        skippedUnreadable += 1;
        continue;
      }
      const checkId = turn.roll?.checkId ?? turn.backOff?.checkId ?? null;
      const offeringCheck =
        (turn.kind === "roll" || turn.kind === "back_off") && checkId !== null && progress !== null
          ? await offeringCheckForResolution(host, nodesById, cache, cid, turn, checkId)
          : null;
      loadedTurns.push({
        turn,
        view: readerTurnView(turn, {
          offeringCheck,
          bookmark: annotationsByTurn.get(turn.id)?.bookmark ?? null,
        }),
      });
    }

    // Phase 2: membership under the byte cap measured on the final projected
    // views including introduction labels. Positions depend on membership, so
    // the loop recomputes them after each trim; membership only shrinks and
    // the one-Turn progress exception guarantees termination. Reads are cached
    // across iterations.
    const byteCap = host.readerPageByteCap ?? READER_PAGE_BYTE_CAP;
    let members = loadedTurns;
    for (let iteration = 0; iteration <= loadedTurns.length; iteration += 1) {
      const pageTurns = members
        .slice()
        .reverse()
        .map((entry) => entry.turn);
      const context = await computeChainContext(host, nodesById, cache, cid, pageTurns);
      const inputs = pageTurns.map((turn) => {
        const speaker = annotationsByTurn.get(turn.id)?.speaker;
        const readyRows = speaker !== undefined && speaker.status === "ready" ? speaker.quotes : [];
        return readerTurnDerivationInput(turn, readyRows);
      });
      const positions = readerPersonPositions(inputs, context);
      const positionsByTurn = new Map<string, ReaderPersonPositionView[]>();
      for (const position of positions) {
        const list = positionsByTurn.get(position.turnId) ?? [];
        list.push({
          npcId: position.npcId,
          paragraphIndex: position.paragraphIndex,
          kind: position.kind,
          label: position.label,
          known: position.known,
        });
        positionsByTurn.set(position.turnId, list);
      }
      for (const entry of members) {
        entry.view.introductions = positionsByTurn.get(entry.turn.id) ?? [];
        const speaker = annotationsByTurn.get(entry.turn.id)?.speaker;
        const labels =
          loaded.campaign.speakerConnectionId !== null && speaker !== undefined && speaker.status === "ready"
            ? maskSpeakerQuotes(entry.turn, speaker.quotes).map((row) => ({
                q: row.q,
                label: publicSpeakerLabelText(row.speaker, entry.turn.stateAfter.npcs),
              }))
            : [];
        entry.view.speakerLabels = labels;
      }
      let bytes = 0;
      let count = 0;
      for (const entry of members) {
        const size = jsonByteLength(entry.view);
        if (count > 0 && bytes + size > byteCap) break;
        bytes += size;
        count += 1;
      }
      if (count === members.length) break;
      members = members.slice(0, count);
    }

    const pageTurns = members.slice().reverse();
    const oldest = pageTurns[0];
    let before: string | null = null;
    if (oldest !== undefined) {
      const morePages =
        !walk.plan.reachedStart ||
        members.length < loadedTurns.length ||
        loadedTurns.length < walk.plan.turnIds.length;
      if (morePages) before = oldest.turn.id;
    } else if (!walk.plan.reachedStart && walk.plan.turnIds.length > 0) {
      // Every planned Turn was unreadable: advance the cursor past the
      // attempted window so subsequent requests reach older readable Turns.
      before = walk.plan.turnIds[walk.plan.turnIds.length - 1] ?? null;
    }
    const body: ReaderPageBody = {
      tipTurnId: tip,
      headTurnId,
      turns: pageTurns.map((entry) => entry.view),
      before,
      skippedUnreadable,
    };
    return { status: 200, body };
  });
}
