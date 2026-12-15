export const SEMANTIC_VIOLATION_EFFECTS = [
  "item_rejected",
  "field_dropped",
  "response_failed",
  "diagnostic_only",
] as const;
export type SemanticViolationEffect = (typeof SEMANTIC_VIOLATION_EFFECTS)[number];

export const SEMANTIC_ITEM_KINDS = [
  "beat",
  "choice",
  "check",
  "moveAck",
  "npc_op",
  "quest_op",
  "fact_op",
  "pressure_op",
  "scene",
  "recap",
  "other",
] as const;
export type SemanticItemKind = (typeof SEMANTIC_ITEM_KINDS)[number];

export interface SemanticEffect {
  effect: SemanticViolationEffect;
  itemKind: SemanticItemKind | null;
}

export interface SemanticCodeRule extends SemanticEffect {
  pathDependentItemKind?: boolean;
  extraFieldRule?: boolean;
}

function rejected(kind: SemanticItemKind): SemanticCodeRule {
  return { effect: "item_rejected", itemKind: kind };
}

function pathRejected(): SemanticCodeRule {
  return { effect: "item_rejected", itemKind: null, pathDependentItemKind: true };
}

function addFieldCodes(
  table: Record<string, SemanticCodeRule>,
  base: string,
  kind: SemanticItemKind,
  suffixes: readonly string[],
) {
  for (const suffix of suffixes) table[`${base}.${suffix}`] = rejected(kind);
}

const REQUIRED_SHORT_LONG = ["required", "too_short", "too_long"] as const;
const SHORT_LONG = ["too_short", "too_long"] as const;

function buildCodeTable(): Record<string, SemanticCodeRule> {
  const table: Record<string, SemanticCodeRule> = {};
  table["beats.count"] = rejected("beat");
  addFieldCodes(table, "beat.text", "beat", REQUIRED_SHORT_LONG);
  addFieldCodes(table, "beat.speaker", "beat", REQUIRED_SHORT_LONG);
  addFieldCodes(table, "beat.expression", "beat", SHORT_LONG);
  addFieldCodes(table, "recap", "recap", REQUIRED_SHORT_LONG);
  table["choices.count"] = rejected("choice");
  addFieldCodes(table, "choice.text", "choice", REQUIRED_SHORT_LONG);
  table["check.count"] = rejected("check");
  table["check.sides"] = rejected("check");
  table["check.successAt"] = rejected("check");
  table["check.costAt"] = rejected("check");
  table["check.thresholds"] = rejected("check");
  addFieldCodes(table, "check.stake", "check", REQUIRED_SHORT_LONG);
  addFieldCodes(table, "check.onCost", "check", REQUIRED_SHORT_LONG);
  addFieldCodes(table, "check.onMiss", "check", REQUIRED_SHORT_LONG);
  table["check.pressureId"] = rejected("check");
  addFieldCodes(table, "moveAck.moveId", "moveAck", REQUIRED_SHORT_LONG);
  for (const field of ["name", "role", "summary", "appearance", "speech", "want", "nextAction", "status"]) {
    addFieldCodes(table, `npc.${field}`, "npc_op", REQUIRED_SHORT_LONG);
  }
  addFieldCodes(table, "quest.title", "quest_op", REQUIRED_SHORT_LONG);
  addFieldCodes(table, "quest.objective", "quest_op", REQUIRED_SHORT_LONG);
  addFieldCodes(table, "quest.stakes", "quest_op", SHORT_LONG);
  table["quest.involved_limit"] = rejected("quest_op");
  addFieldCodes(table, "fact.text", "fact_op", REQUIRED_SHORT_LONG);
  for (const field of ["name", "goal", "nextMove", "sign", "consequence"]) {
    addFieldCodes(table, `pressure.${field}`, "pressure_op", REQUIRED_SHORT_LONG);
  }
  table["pressure.opening_only"] = rejected("pressure_op");
  addFieldCodes(table, "scene.location", "scene", REQUIRED_SHORT_LONG);
  table["scene.present_limit"] = rejected("scene");
  table["changes.kind_limit"] = pathRejected();
  table["changes.total_limit"] = pathRejected();
  table["semantic_invalid"] = { effect: "response_failed", itemKind: null };
  table["try.check_missing"] = { effect: "response_failed", itemKind: null };
  table["try_check_required"] = { effect: "response_failed", itemKind: null };
  table["check.not_pending"] = { effect: "response_failed", itemKind: null };
  table["check.seed"] = { effect: "response_failed", itemKind: null };
  table["check.sha256"] = { effect: "response_failed", itemKind: null };
  table["incomplete_response"] = { effect: "response_failed", itemKind: null };
  // Response-level reducer failures. The opening reducer reports these codes
  // when the response cannot establish a playable state or snapshot.
  for (const code of [
    "zero_valid_beats",
    "no_npc",
    "no_main_quest",
    "no_active_pressure",
    "no_scene_location",
    "pressure_cadence_exhausted",
    "incomplete_opening",
    "rngKey.invalid",
    "storyPoint.invalid",
    "rulesVersion.invalid",
    "parent.invalid",
    "schemaVersion.invalid",
    "snapshot.type",
    "snapshot.serialization",
    "snapshot.too_large",
    "counters.type",
    "counters.invalid",
    "pendingCheck.invalid",
    "pendingCheck.id",
    "pendingCheck.rulesVersion",
    "pendingCheck.storyPoint",
    "pendingCheck.result",
    "pendingCheck.result.dice",
    "pendingCheck.result.total",
    "pendingCheck.result.band",
    "pendingCheck.pressureId",
    "pendingMove.invalid",
    "pendingMove.id",
    "pendingMove.pressureId",
    "pendingMove.text",
    "pendingMove.selectedStoryPoint",
    "pendingMove.deliveries",
    "pendingMove.pressure",
    "move.seed",
    "move.sha256",
    "npcs.type",
    "npcs.cap",
    "npc.type",
    "npc.id.invalid",
    "npc.id.range",
    "quests.type",
    "quests.cap",
    "quest.type",
    "quest.id.invalid",
    "quest.kind",
    "quest.status",
    "quest.giverId.invalid",
    "quest.giverId.unknown",
    "quest.involvedIds.type",
    "quest.involvedIds.too_long",
    "quest.involvedIds.invalid",
    "quest.involvedIds.unknown",
    "quest.pressureId.invalid",
    "quest.pressureId.unknown",
    "pressures.type",
    "pressures.cap",
    "pressure.type",
    "pressure.id.invalid",
    "pressure.id.range",
    "pressure.actorId.invalid",
    "pressure.actorId.unknown",
    "pressure.status",
    "pressure.clock.type",
    "pressure.clock.segments",
    "pressure.clock.filled",
    "pressure.clock.status",
    "pressure.cadence",
    "pressure.lastMoveStoryPoint",
    "pressure.nudgedStoryPoint",
    "facts.type",
    "facts.cap",
    "fact.type",
    "fact.id.invalid",
    "fact.id.range",
    "fact.kind",
    "fact.aboutId.invalid",
    "fact.aboutId.unknown",
    "fact.status",
    "scene.type",
    "scene.presentIds.type",
    "scene.presentIds.too_long",
    "scene.presentIds.invalid",
    "scene.presentIds.unknown",
    "carriedEvents.type",
    "carriedEvents.cap",
    "carriedEvents.invalid",
    "causeLog.type",
    "causeLog.cap",
    "causeLog.invalid",
    "record.duplicate",
  ]) {
    table[code] = { effect: "response_failed", itemKind: null };
  }
  table["invalid_transition"] = pathRejected();
  table["ref.invalid"] = pathRejected();
  table["local_ref_unknown"] = pathRejected();
  table["operation_rejected"] = pathRejected();
  table["record_unknown"] = pathRejected();
  table["beat.expression_dropped"] = { effect: "field_dropped", itemKind: null };
  table["recap.truncated"] = { effect: "field_dropped", itemKind: null };
  table["check.invalid"] = rejected("check");
  table["check.opening_dropped"] = { effect: "field_dropped", itemKind: null };
  table["check.act_dropped"] = { effect: "field_dropped", itemKind: null };
  table["check.roll_dropped"] = { effect: "field_dropped", itemKind: null };
  table["check.back_off_dropped"] = { effect: "field_dropped", itemKind: null };
  table["check.pressure_dropped"] = { effect: "field_dropped", itemKind: null };
  table["moveAck.invalid"] = rejected("moveAck");
  table["moveAck.outcome"] = rejected("moveAck");
  table["moveAck.unknown"] = { effect: "field_dropped", itemKind: null };
  table["moveAck.unexpected"] = { effect: "field_dropped", itemKind: null };
  table["moveAck.opening_dropped"] = { effect: "field_dropped", itemKind: null };
  // Kept for rescoring raw reports that predate world move acknowledgements.
  table["moveAck.act_dropped"] = { effect: "field_dropped", itemKind: null };
  table["optional_ref_empty"] = { effect: "field_dropped", itemKind: null };
  table["optional_ref_unknown"] = { effect: "field_dropped", itemKind: null };
  table["optional_ref_inactive"] = { effect: "field_dropped", itemKind: null };
  table["optional_entry_dropped"] = { effect: "field_dropped", itemKind: null };
  table["operation_field_dropped"] = { effect: "field_dropped", itemKind: null };
  table["operation.empty"] = pathRejected();
  table["unknown_field"] = {
    effect: "field_dropped",
    itemKind: null,
    extraFieldRule: true,
  };
  table["protected_field"] = {
    effect: "field_dropped",
    itemKind: null,
    extraFieldRule: true,
  };
  return table;
}

// Single source of truth for semantic code effects. Path-dependent codes
// resolve their item kind, and extra fields resolve item_rejected vs
// field_dropped, in semanticEffectForIssue.
export const SEMANTIC_CODE_EFFECTS: Readonly<Record<string, SemanticCodeRule>> =
  Object.freeze(buildCodeTable());

function containerKind(path: string): SemanticItemKind {
  if (/^changes\.npcs(?:\[|\.|$)/u.test(path)) return "npc_op";
  if (/^changes\.quests(?:\[|\.|$)/u.test(path)) return "quest_op";
  if (/^changes\.facts(?:\[|\.|$)/u.test(path)) return "fact_op";
  if (/^changes\.pressures(?:\[|\.|$)/u.test(path)) return "pressure_op";
  if (/^changes\.scene(?:\.|$)/u.test(path)) return "scene";
  if (/^check(?:\.|$)/u.test(path)) return "check";
  if (/^beats(?:\[|$)/u.test(path)) return "beat";
  if (/^choices(?:\[|$)/u.test(path)) return "choice";
  if (/^moveAck(?:\.|$)/u.test(path)) return "moveAck";
  if (path === "recap") return "recap";
  return "other";
}

export function semanticEffectForIssue(path: string, code: string): SemanticEffect {
  const rule = SEMANTIC_CODE_EFFECTS[code];
  if (!rule) return { effect: "diagnostic_only", itemKind: null };
  if (rule.extraFieldRule) {
    const kind = containerKind(path);
    if (kind === "npc_op" || kind === "quest_op" || kind === "fact_op" || kind === "pressure_op") {
      return { effect: "item_rejected", itemKind: kind };
    }
    if (kind === "scene") return { effect: "item_rejected", itemKind: "scene" };
    return { effect: "field_dropped", itemKind: null };
  }
  if (rule.pathDependentItemKind) {
    return { effect: rule.effect, itemKind: containerKind(path) };
  }
  return { effect: rule.effect, itemKind: rule.itemKind };
}

export interface SemanticIssueLike {
  path: string;
  code: string;
  effect?: SemanticViolationEffect;
  itemKind?: SemanticItemKind | null;
}

export function rejectedItemKey(path: string, itemKind: SemanticItemKind): string {
  if (itemKind === "beat") {
    const match = /^beats\[\d+\]/u.exec(path);
    return match ? match[0] : "beats:collection";
  }
  if (itemKind === "choice") {
    const match = /^choices\[\d+\]/u.exec(path);
    return match ? match[0] : "choices:collection";
  }
  if (itemKind === "npc_op") {
    const match = /^changes\.npcs\[\d+\]/u.exec(path);
    return match ? match[0] : "changes.npcs:collection";
  }
  if (itemKind === "quest_op") {
    const match = /^changes\.quests\[\d+\]/u.exec(path);
    return match ? match[0] : "changes.quests:collection";
  }
  if (itemKind === "fact_op") {
    const match = /^changes\.facts\[\d+\]/u.exec(path);
    return match ? match[0] : "changes.facts:collection";
  }
  if (itemKind === "pressure_op") {
    const match = /^changes\.pressures\[\d+\]/u.exec(path);
    return match ? match[0] : "changes.pressures:collection";
  }
  if (itemKind === "scene") return "changes.scene";
  if (itemKind === "check") return "check";
  if (itemKind === "moveAck") return "moveAck";
  if (itemKind === "recap") return "recap";
  return path || "other";
}

export interface SemanticEffectSummary {
  semanticViolationCount: number;
  rejectedItemCount: number;
  rejectedItemCountByKind: Record<SemanticItemKind, number>;
  droppedFieldCount: number;
  responseFailedCount: number;
  diagnosticOnlyCount: number;
}

export function emptyRejectedItemCountByKind(): Record<SemanticItemKind, number> {
  const counts = {} as Record<SemanticItemKind, number>;
  for (const kind of SEMANTIC_ITEM_KINDS) counts[kind] = 0;
  return counts;
}

export function summarizeSemanticIssues(issues: readonly SemanticIssueLike[]): SemanticEffectSummary {
  const rejectedKeysByKind = new Map<SemanticItemKind, Set<string>>();
  for (const kind of SEMANTIC_ITEM_KINDS) rejectedKeysByKind.set(kind, new Set());
  let droppedFieldCount = 0;
  let responseFailedCount = 0;
  let diagnosticOnlyCount = 0;
  for (const issue of issues) {
    const resolved = semanticEffectForIssue(issue.path, issue.code);
    const effect = issue.effect ?? resolved.effect;
    const itemKind = issue.itemKind !== undefined ? issue.itemKind : resolved.itemKind;
    if (effect === "item_rejected") {
      const kind = itemKind ?? "other";
      rejectedKeysByKind.get(kind)?.add(rejectedItemKey(issue.path, kind));
    } else if (effect === "field_dropped") {
      droppedFieldCount += 1;
    } else if (effect === "response_failed") {
      responseFailedCount += 1;
    } else {
      diagnosticOnlyCount += 1;
    }
  }
  const rejectedItemCountByKind = emptyRejectedItemCountByKind();
  let rejectedItemCount = 0;
  for (const kind of SEMANTIC_ITEM_KINDS) {
    const count = rejectedKeysByKind.get(kind)?.size ?? 0;
    rejectedItemCountByKind[kind] = count;
    rejectedItemCount += count;
  }
  return {
    semanticViolationCount: issues.length,
    rejectedItemCount,
    rejectedItemCountByKind,
    droppedFieldCount,
    responseFailedCount,
    diagnosticOnlyCount,
  };
}

export function tagSemanticIssue<T extends { path: string; code: string }>(entry: T): T & SemanticEffect {
  const effect = semanticEffectForIssue(entry.path, entry.code);
  return { ...entry, ...effect };
}
