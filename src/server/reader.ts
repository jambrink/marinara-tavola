import type { PublicCheckView } from "../core/check.ts";
import { isValidCampaignId, type Campaign } from "../core/campaign.ts";
import { ROUTE_ERROR_CODES } from "../core/codes.ts";
import { isValidTurnId } from "../core/ids.ts";
import {
  READER_PAGE_BYTE_CAP,
  READER_PAGE_TURN_LIMIT,
  planReaderWalk,
  readerPersonPositions,
} from "../core/reader.ts";
import type { Progress } from "../core/progress.ts";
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
// cap. Every Turn projects through the same public redaction as the normal
// Turn view; raw stateAfter and operations never leave the server.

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
  // Cursor for the earlier page: the oldest Turn on this page. Null when the
  // walk provably reached the chain start.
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

// The resolved public check offer for a roll Turn: the nearest ancestor node
// that offered the rolled check id, projected through the public redaction.
// Null when the offering Turn cannot be read.
async function offeringCheckForRollTurn(
  host: ReaderHost,
  progress: Progress,
  turn: TurnDocument,
): Promise<PublicCheckView | null> {
  if (turn.roll === null) return null;
  const checkId = turn.roll.checkId;
  const nodesById = new Map(progress.nodes.map((node) => [node.turnId, node]));
  const visited = new Set<string>();
  let parentId = turn.parentId;
  while (parentId !== null && !visited.has(parentId)) {
    visited.add(parentId);
    const node = nodesById.get(parentId);
    if (!node) return null;
    if (node.offeredCheckId === checkId) {
      const read = await host.store.readTurn(node.turnId);
      if (!read.ok || read.turn.campaignId !== turn.campaignId) return null;
      return publicTurnCheckView(read.turn);
    }
    parentId = node.parentId;
  }
  return null;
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

    // Load and project in walk order (newest first), skipping Turns that
    // cannot be read and stopping at the byte cap. The first loadable Turn is
    // always included so pagination makes progress. The cap measures the
    // projected Turn view before its introduction labels are attached.
    const byteCap = host.readerPageByteCap ?? READER_PAGE_BYTE_CAP;
    const included: { turn: TurnDocument; view: ReaderTurnView }[] = [];
    let skippedUnreadable = walk.plan.skippedLost;
    let bytes = 0;
    let stoppedAtByteCap = false;
    for (const turnId of walk.plan.turnIds) {
      const read = await host.store.readTurn(turnId);
      if (!read.ok || read.turn.campaignId !== cid) {
        skippedUnreadable += 1;
        continue;
      }
      const offeringCheck =
        read.turn.kind === "roll" && progress !== null
          ? await offeringCheckForRollTurn(host, progress, read.turn)
          : null;
      const view = readerTurnView(read.turn, { offeringCheck });
      const size = jsonByteLength(view);
      if (included.length > 0 && bytes + size > byteCap) {
        stoppedAtByteCap = true;
        break;
      }
      included.push({ turn: read.turn, view });
      bytes += size;
    }

    // Page turns in reading order (oldest first) with their masked ready
    // speaker rows for the position derivations.
    const pageTurns = included.slice().reverse();
    const annotationsByTurn = new Map(
      (progress?.turnAnnotations ?? []).map((annotation) => [annotation.turnId, annotation]),
    );
    const derivationInputs = pageTurns.map(({ turn }) => {
      const speaker = annotationsByTurn.get(turn.id)?.speaker;
      const readyRows = speaker !== undefined && speaker.status === "ready" ? speaker.quotes : [];
      return readerTurnDerivationInput(turn, maskSpeakerQuotes(turn, readyRows));
    });
    // The page provably reaches the chain start only when the walk reached it
    // and nothing was dropped from the planned window.
    const reachesChainStart =
      walk.plan.reachedStart && !stoppedAtByteCap && included.length === walk.plan.turnIds.length;
    const positions = readerPersonPositions(derivationInputs, { reachesChainStart });
    const positionsByTurn = new Map<string, ReaderPersonPositionView[]>();
    for (const position of positions) {
      const list = positionsByTurn.get(position.turnId) ?? [];
      list.push({
        npcId: position.npcId,
        paragraphIndex: position.paragraphIndex,
        kind: position.kind,
        label: position.label,
      });
      positionsByTurn.set(position.turnId, list);
    }
    for (const { turn, view } of pageTurns) {
      view.introductions = positionsByTurn.get(turn.id) ?? [];
    }

    const oldest = pageTurns[0];
    const morePages =
      oldest !== undefined &&
      (!walk.plan.reachedStart || stoppedAtByteCap || included.length < walk.plan.turnIds.length);
    const body: ReaderPageBody = {
      tipTurnId: tip,
      headTurnId,
      turns: pageTurns.map(({ view }) => view),
      before: morePages && oldest !== undefined ? oldest.turn.id : null,
      skippedUnreadable,
    };
    return { status: 200, body };
  });
}
