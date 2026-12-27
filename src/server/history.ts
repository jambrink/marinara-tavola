import type { Campaign } from "../core/campaign.ts";
import { versionGroupForNode } from "../core/history.ts";
import { cloneProgressLines, type Progress, type ProgressLine, type ProgressNode } from "../core/progress.ts";
import type { TurnKind } from "../core/turn.ts";

export const HISTORY_BRANCH_TIP_LIMIT = 20;

export interface HistoryPathNodeView {
  turnId: string;
  parentId: string | null;
  requestId: string;
  kind: TurnKind;
  storyPoint: number;
  recap: string;
  createdAt: string;
  lost: boolean;
  chapterEnd: number | null;
  versionCount: number;
  versionTurnIds: string[];
}

export interface HistoryVersionGroupView {
  parentId: string | null;
  turnIds: string[];
  versionCount: number;
}

export interface HistoryBranchTipView {
  turnId: string;
  parentId: string | null;
  requestId: string;
  kind: TurnKind;
  storyPoint: number;
  recap: string;
  createdAt: string;
  lost: boolean;
}

export interface HistorySavePointView {
  id: string;
  name: string;
  turnId: string;
  createdAt: string;
  lost: boolean;
  missing: boolean;
}

export interface HistoryBusyView {
  jobId: string | null;
  kind: string | null;
  status: string | null;
  requestId: string | null;
  turnId: string | null;
  regenerateTargetId: string | null;
}

export interface HistoryInflightView {
  requestId: string;
  turnId: string;
  kind: TurnKind;
  parentId: string | null;
  guardHeadTurnId: string | null;
  regenerateTargetId: string | null;
  startedAt: string;
}

export interface HistoryView {
  headTurnId: string | null;
  headRequestId: string | null;
  path: HistoryPathNodeView[];
  versionGroups: HistoryVersionGroupView[];
  branches: HistoryBranchTipView[];
  branchesTruncated: number;
  savePoints: HistorySavePointView[];
  busy: HistoryBusyView | null;
  inflight: HistoryInflightView | null;
  staleInflight: boolean;
  turnLost: { at: string; lostTurnIds: string[] } | null;
  lines: ProgressLine[];
  activeLineId: string | null;
}

function pathNodesToHead(progress: Progress | null): ProgressNode[] {
  if (!progress || progress.headTurnId === null) return [];
  const byId = new Map(progress.nodes.map((node) => [node.turnId, node]));
  const collected: ProgressNode[] = [];
  const seen = new Set<string>();
  let cursor: string | null = progress.headTurnId;
  while (cursor !== null && !seen.has(cursor)) {
    seen.add(cursor);
    const node = byId.get(cursor);
    if (!node) break;
    collected.push(node);
    cursor = node.parentId;
  }
  collected.reverse();
  return collected;
}

function branchTips(
  progress: Progress | null,
  path: readonly ProgressNode[],
  versionReachableIds: ReadonlySet<string>,
): { branches: HistoryBranchTipView[]; branchesTruncated: number } {
  if (!progress) return { branches: [], branchesTruncated: 0 };
  const pathIds = new Set(path.map((node) => node.turnId));
  const parentIds = new Set<string>();
  for (const node of progress.nodes) {
    if (node.parentId !== null) parentIds.add(node.parentId);
  }
  const candidates = progress.nodes
    .filter(
      (node) =>
        !pathIds.has(node.turnId) && !parentIds.has(node.turnId) && !versionReachableIds.has(node.turnId),
    )
    .sort((left, right) => {
      if (left.createdAt !== right.createdAt) return left.createdAt < right.createdAt ? 1 : -1;
      return left.turnId < right.turnId ? 1 : left.turnId > right.turnId ? -1 : 0;
    });
  const branches = candidates.slice(0, HISTORY_BRANCH_TIP_LIMIT).map((node) => ({
    turnId: node.turnId,
    parentId: node.parentId,
    requestId: node.requestId,
    kind: node.kind,
    storyPoint: node.storyPoint,
    recap: node.recap,
    createdAt: node.createdAt,
    lost: node.lost === true,
  }));
  return {
    branches,
    branchesTruncated: Math.max(0, candidates.length - branches.length),
  };
}

export function historyViewFor(input: {
  progress: Progress | null;
  campaign: Campaign;
  busy: HistoryBusyView | null;
  staleInflight?: boolean;
}): HistoryView {
  const { progress, campaign, busy } = input;
  const path = pathNodesToHead(progress);
  const nodes = progress?.nodes ?? [];
  const pathViews: HistoryPathNodeView[] = [];
  const versionGroups: HistoryVersionGroupView[] = [];
  const groupKeys = new Set<string>();
  const versionReachableIds = new Set<string>();
  for (const node of path) {
    const group = versionGroupForNode(nodes, node);
    const versionTurnIds = group.map((entry) => entry.turnId);
    for (const turnId of versionTurnIds) versionReachableIds.add(turnId);
    pathViews.push({
      turnId: node.turnId,
      parentId: node.parentId,
      requestId: node.requestId,
      kind: node.kind,
      storyPoint: node.storyPoint,
      recap: node.recap,
      createdAt: node.createdAt,
      lost: node.lost === true,
      chapterEnd: node.chapterEnd,
      versionCount: versionTurnIds.length,
      versionTurnIds,
    });
    const groupKey = `${node.parentId ?? ""}\u0000${node.versionKey}`;
    if (versionTurnIds.length > 0 && !groupKeys.has(groupKey)) {
      groupKeys.add(groupKey);
      versionGroups.push({
        parentId: node.parentId,
        turnIds: versionTurnIds,
        versionCount: versionTurnIds.length,
      });
    }
  }
  const nodeById = new Map(nodes.map((node) => [node.turnId, node]));
  const savePoints: HistorySavePointView[] = campaign.savePoints.map((entry) => {
    const node = nodeById.get(entry.turnId);
    return {
      id: entry.id,
      name: entry.name,
      turnId: entry.turnId,
      createdAt: entry.createdAt,
      lost: node?.lost === true,
      missing: node === undefined,
    };
  });
  const headNode =
    progress && progress.headTurnId !== null ? (nodeById.get(progress.headTurnId) ?? null) : null;
  const branchResult = branchTips(progress, path, versionReachableIds);
  return {
    headTurnId: progress?.headTurnId ?? null,
    headRequestId: headNode?.requestId ?? null,
    path: pathViews,
    versionGroups,
    branches: branchResult.branches,
    branchesTruncated: branchResult.branchesTruncated,
    savePoints,
    busy,
    inflight: progress?.inflight
      ? {
          requestId: progress.inflight.requestId,
          turnId: progress.inflight.turnId,
          kind: progress.inflight.kind,
          parentId: progress.inflight.parentId,
          guardHeadTurnId: progress.inflight.guardHeadTurnId,
          regenerateTargetId: progress.inflight.regenerateTargetId,
          startedAt: progress.inflight.startedAt,
        }
      : null,
    staleInflight: input.staleInflight === true,
    turnLost: progress?.turnLost
      ? { at: progress.turnLost.at, lostTurnIds: [...progress.turnLost.lostTurnIds] }
      : null,
    lines: cloneProgressLines(progress?.lines ?? []),
    activeLineId: progress?.activeLineId ?? null,
  };
}
