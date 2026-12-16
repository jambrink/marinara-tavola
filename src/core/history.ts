import { checkIdFor } from "./check.ts";
import type { ProgressNode } from "./progress.ts";

// Pure history and version helpers. This module has no I/O and no Node imports.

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
