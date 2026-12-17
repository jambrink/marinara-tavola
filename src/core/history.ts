import { checkIdFor } from "./check.ts";
import type { ProgressNode } from "./progress.ts";

// Pure history and version helpers. This module has no I/O and no Node imports.

interface AncestorNode {
  turnId: string;
  parentId: string | null;
  kind: string;
}

// The nearest non-correction ancestor of a parent node. Corrections are
// transparent copies, so Rules 2 move selection and prompt delivery skip back
// over them to the turn that actually stands for the story point.
export function skipAncestor<T extends AncestorNode>(nodes: readonly T[], parentId: string | null): T | null {
  if (parentId === null) return null;
  const byId = new Map(nodes.map((node) => [node.turnId, node]));
  let cursor: string | null = parentId;
  const visited = new Set<string>();
  while (cursor !== null && !visited.has(cursor)) {
    visited.add(cursor);
    const node = byId.get(cursor);
    if (!node) return null;
    if (node.kind !== "correction") return node;
    cursor = node.parentId;
  }
  return null;
}

// Versions of a node are indexed non-correction nodes with the same parent and
// versionKey. Corrections are transparent copies, not versions.
export function versionGroupForNode(
  nodes: readonly ProgressNode[],
  node: Pick<ProgressNode, "parentId" | "versionKey">,
): ProgressNode[] {
  return nodes.filter(
    (entry) =>
      entry.kind !== "correction" && entry.parentId === node.parentId && entry.versionKey === node.versionKey,
  );
}

export function isNodeInVersionGroup(
  nodes: readonly ProgressNode[],
  headNode: Pick<ProgressNode, "parentId" | "versionKey">,
  turnId: string,
): boolean {
  return versionGroupForNode(nodes, headNode).some((entry) => entry.turnId === turnId);
}

// The check id a target turn would offer from its story point and versionKey.
export function targetCheckIdFor(target: Pick<ProgressNode, "storyPoint" | "versionKey">): string {
  return checkIdFor(target.storyPoint, target.versionKey);
}

// Global revealed-check guard: any indexed node that revealed the derived check
// id blocks regeneration, regardless of the active path.
export function targetCheckWasRevealed(
  nodes: readonly ProgressNode[],
  target: Pick<ProgressNode, "storyPoint" | "versionKey">,
): boolean {
  const checkId = targetCheckIdFor(target);
  return nodes.some((entry) => entry.revealedCheckId === checkId);
}
