import type { PressureStatus, QuestStatus } from "./limits.ts";

// Legal status transitions shared by model response validation, the world
// reducer, and player corrections. Terminal statuses never transition back.
export const QUEST_STATUS_TRANSITIONS: Record<QuestStatus, readonly QuestStatus[]> = {
  offered: ["active", "resolved", "abandoned"],
  active: ["resolved", "failed", "abandoned"],
  resolved: [],
  failed: [],
  abandoned: [],
};

export const PRESSURE_STATUS_TRANSITIONS: Record<PressureStatus, readonly PressureStatus[]> = {
  active: ["resolved", "dormant"],
  dormant: ["active"],
  resolved: [],
};

export const OPEN_QUEST_STATUSES = ["offered", "active"] as const;
export const CLOSED_QUEST_STATUSES = ["resolved", "failed", "abandoned"] as const;

export function isOpenQuestStatus(status: string): boolean {
  return (OPEN_QUEST_STATUSES as readonly string[]).includes(status);
}

export function isClosedQuestStatus(status: string): boolean {
  return (CLOSED_QUEST_STATUSES as readonly string[]).includes(status);
}

// Live pressures are every status except resolved. The world-only "triggered"
// status is live too, and it has no listed transition.
export function isLivePressureStatus(status: string): boolean {
  return status !== "resolved";
}

// A model or correction status edit is allowed when it keeps the current
// status or takes a listed transition. World-only statuses such as
// "triggered" have no listed transitions, so model and correction edits can
// never change them.
export function isAllowedQuestTransition(current: string, next: string): boolean {
  if (next === current) return true;
  const allowed = QUEST_STATUS_TRANSITIONS[current as QuestStatus];
  return allowed !== undefined && allowed.includes(next as QuestStatus);
}

export function isAllowedPressureTransition(current: string, next: string): boolean {
  if (next === current) return true;
  const allowed = PRESSURE_STATUS_TRANSITIONS[current as PressureStatus];
  return allowed !== undefined && allowed.includes(next as PressureStatus);
}
