import { issue, isPlainObject, type ValidationIssue } from "./issues.ts";
import { RNG_KEY_PATTERN } from "./limits.ts";
import { boundNotices, makeNotice, type Notice } from "./notices.ts";
import { PLAYER_REF } from "./proof-scene.ts";
import type {
  ExistingRecords,
  ProbeResponse,
  ValidatedChanges,
  ValidatedFactAdd,
  ValidatedFactClose,
  ValidatedNpcCreate,
  ValidatedNpcUpdate,
  ValidatedPressureCreate,
  ValidatedPressureUpdate,
  ValidatedQuestCreate,
  ValidatedQuestUpdate,
  ValidatedSceneChange,
} from "./response.ts";
import { pressureCadenceForVersion, rulesForVersion, RULES_VERSION, type RulesTable } from "./rules.ts";
import { isAllowedPressureTransition, isAllowedQuestTransition } from "./transitions.ts";
import { fitSnapshotToBudget, recordIdsIn } from "./budget.ts";
import {
  checkIdFor,
  cloneCheckOffer,
  cloneCheckResult,
  rollCheck,
  type CheckSha256,
  type PendingCheck,
} from "./check.ts";
import {
  advancePressureClock,
  applyStoredMoveOutcome,
  deliveredMoveForTurn,
  processMoveResolution,
  type MoveAckInput,
  type PressureEffectState,
  type TurnMove,
} from "./moves.ts";
import type { RegenerationPolicy } from "./regenerate.ts";
import {
  WORLD_SCHEMA_VERSION,
  clonePendingMove,
  validateWorldSnapshot,
  type PendingMove,
  type WorldCounters,
  type WorldFact,
  type WorldNpc,
  type WorldPressure,
  type WorldQuest,
  type WorldSnapshot,
} from "./world.ts";

export type ReduceSnapshotKind = "opening" | "act" | "roll" | "back_off";

export interface ReduceSnapshotOptions {
  kind: ReduceSnapshotKind;
  rngKey: string;
  parent: WorldSnapshot;
  storyPoint?: number;
  rulesVersion?: number;
  notices?: readonly Notice[];
  // Offering act turns roll their check at commit. The seed and hash function
  // are injected so core code stays pure.
  seed?: string | null;
  sha256?: CheckSha256 | null;
  // Roll and back off turns resolve the pending check named by the request.
  checkId?: string;
  // Regeneration reuses the target's copied check and world-move outcome.
  regeneration?: RegenerationPolicy;
}

export interface ReduceSnapshotSuccess {
  ok: true;
  snapshot: WorldSnapshot;
  operations: ValidatedChanges;
  notices: Notice[];
  reducerIssues: ValidationIssue[];
  // The world move delivered in this Turn and its resolution, or null.
  move: TurnMove | null;
}

export interface ReduceSnapshotFailure {
  ok: false;
  code:
    "invalid_input" | "incomplete_opening" | "response_failed" | "snapshot_over_cap" | "snapshot_over_budget";
  failureCodes: string[];
  notices: Notice[];
  issues: ValidationIssue[];
  reducerIssues: ValidationIssue[];
}

export type ReduceSnapshotResult = ReduceSnapshotSuccess | ReduceSnapshotFailure;

// Whole-snapshot capacity failures describe the stored campaign state, not the
// quality of the model output. A repair call cannot make the state fit, so
// callers must not spend one on them.
export function isStateCapacityFailure(failure: ReduceSnapshotFailure): boolean {
  return failure.code === "snapshot_over_budget" || failure.code === "snapshot_over_cap";
}

const OPENING_FAILURE_PATHS: Record<string, string> = {
  zero_valid_beats: "beats",
  no_npc: "changes.npcs",
  no_main_quest: "changes.quests",
  no_active_pressure: "changes.pressures",
  no_scene_location: "changes.scene",
  pressure_cadence_exhausted: "changes.pressures",
  incomplete_opening: "changes",
  incomplete_response: "changes",
  try_check_required: "check",
  "check.not_pending": "checkId",
  "check.seed": "seed",
  "check.sha256": "check",
  "move.seed": "seed",
  "move.sha256": "check",
};

export function failurePathForCode(code: string): string {
  return OPENING_FAILURE_PATHS[code] ?? "changes";
}

// The pending move delivered by a regenerated sibling, copied from the stored
// target move exactly as commit and backup validation both expect.
export function storedMoveDelivery(
  parent: WorldSnapshot,
  storedMove: TurnMove | null,
  storyPoint: number,
): PendingMove | null {
  if (storedMove === null) return null;
  const selectedStoryPoint =
    parent.pendingMove !== null && parent.pendingMove.id === storedMove.id
      ? parent.pendingMove.selectedStoryPoint
      : storyPoint;
  return {
    id: storedMove.id,
    pressureId: storedMove.pressureId,
    text: storedMove.text,
    selectedStoryPoint,
    deliveries: storedMove.delivery === 1 ? 0 : 1,
  };
}

// Minimum playable opening state. Both the opening reducer and backup validation
// use these same checks and failure codes.
export function openingMinimumFailureCodes(
  beats: readonly unknown[],
  snapshot: Pick<WorldSnapshot, "npcs" | "quests" | "pressures" | "scene">,
): string[] {
  const failureCodes: string[] = [];
  if (beats.length === 0) failureCodes.push("zero_valid_beats");
  if (snapshot.npcs.length === 0) failureCodes.push("no_npc");
  const hasMainQuest = snapshot.quests.some(
    (entry) => entry.kind === "main" && !["resolved", "failed", "abandoned"].includes(entry.status),
  );
  if (!hasMainQuest) failureCodes.push("no_main_quest");
  const activePressureCount = snapshot.pressures.filter((entry) => entry.status === "active").length;
  if (activePressureCount === 0) failureCodes.push("no_active_pressure");
  if (snapshot.scene.location.trim().length === 0) failureCodes.push("no_scene_location");
  return failureCodes;
}

// A linked Miss is an established world effect resolved before model record
// operations apply. The reducer and backup validation call this same helper.
export function applyLinkedMissEffect(
  state: PressureEffectState,
  input: {
    pendingCheck: PendingCheck | null;
    storyPoint: number;
    rules: RulesTable;
  },
): void {
  const pending = input.pendingCheck;
  if (pending === null || pending.result.band !== "miss" || pending.offer.pressureId === undefined) return;
  advancePressureClock(state, {
    pressureId: pending.offer.pressureId,
    storyPoint: input.storyPoint,
    ref: pending.id,
    cause: "check_miss",
    rules: input.rules,
  });
}

// The delivered world move resolution: a fresh model acknowledgement for an
// ordinary model Turn, or the copied stored outcome for regeneration. Both
// commit and validation call this same helper.
export function resolveDeliveredMoveEffect(input: {
  state: PressureEffectState;
  delivered: PendingMove | null;
  responseAck: MoveAckInput | null;
  regeneration?: RegenerationPolicy;
  storyPoint: number;
  rules: RulesTable;
}): TurnMove | null {
  if (input.regeneration) {
    const stored = input.regeneration.storedMove;
    if (stored === null) return null;
    return applyStoredMoveOutcome({
      state: input.state,
      stored,
      storyPoint: input.storyPoint,
      selectedStoryPoint: input.delivered?.selectedStoryPoint ?? input.storyPoint,
      rules: input.rules,
    });
  }
  const ack =
    input.responseAck !== null && input.delivered !== null && input.responseAck.moveId === input.delivered.id
      ? input.responseAck
      : null;
  return processMoveResolution({
    state: input.state,
    delivered: input.delivered,
    ack,
    storyPoint: input.storyPoint,
    rules: input.rules,
  });
}

export function existingFromSnapshot(snapshot: WorldSnapshot): ExistingRecords {
  return {
    npcs: Object.fromEntries(snapshot.npcs.map((entry) => [entry.id, { status: entry.status }])),
    quests: Object.fromEntries(snapshot.quests.map((entry) => [entry.id, { status: entry.status }])),
    pressures: Object.fromEntries(snapshot.pressures.map((entry) => [entry.id, { status: entry.status }])),
    facts: Object.fromEntries(snapshot.facts.map((entry) => [entry.id, { status: entry.status }])),
  };
}

// Reads the pressure link of a pending move. The direct field read keeps the
// guard tolerant of simple snapshot fixtures.
export function pendingMovePressureIds(snapshot: WorldSnapshot): Set<string> {
  const ids = new Set<string>();
  const record = snapshot as unknown as Record<string, unknown>;
  const move = record.pendingMove;
  if (typeof move === "object" && move !== null && !Array.isArray(move)) {
    const pressureId = (move as Record<string, unknown>).pressureId;
    if (typeof pressureId === "string" && pressureId.length > 0) ids.add(pressureId);
  }
  return ids;
}

// Reads the pressure links of any pending check or move. A pending check keeps
// its pressure link in offer.pressureId. The direct field fallback keeps the
// guard tolerant of simple test fixtures. Corrections protect both links.
export function pendingPressureIds(snapshot: WorldSnapshot): Set<string> {
  const ids = pendingMovePressureIds(snapshot);
  const record = snapshot as unknown as Record<string, unknown>;
  const check = record.pendingCheck;
  if (typeof check === "object" && check !== null && !Array.isArray(check)) {
    const offer = (check as Record<string, unknown>).offer;
    if (typeof offer === "object" && offer !== null && !Array.isArray(offer)) {
      const pressureId = (offer as Record<string, unknown>).pressureId;
      if (typeof pressureId === "string" && pressureId.length > 0) ids.add(pressureId);
    } else {
      const pressureId = (check as Record<string, unknown>).pressureId;
      if (typeof pressureId === "string" && pressureId.length > 0) ids.add(pressureId);
    }
  }
  return ids;
}

function remap(idMap: Map<string, string>, value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  return idMap.get(value) ?? value;
}

export function reduceSnapshotResponse(
  response: ProbeResponse,
  options: ReduceSnapshotOptions,
): ReduceSnapshotResult {
  const rulesVersion = options.rulesVersion ?? RULES_VERSION;
  const rules = rulesForVersion(rulesVersion);
  const parent = options.parent;
  const storyPoint = options.storyPoint ?? (options.kind === "opening" ? 1 : (parent?.storyPoint ?? 0) + 1);
  const inputIssues: ValidationIssue[] = [];
  if (typeof options.rngKey !== "string" || !RNG_KEY_PATTERN.test(options.rngKey)) {
    inputIssues.push(issue("rngKey", "rngKey.invalid", "Rng key must be 32 lowercase hex characters."));
  }
  if (!Number.isInteger(storyPoint) || storyPoint < 1) {
    inputIssues.push(issue("storyPoint", "storyPoint.invalid", "Story point must be a positive integer."));
  } else if (options.kind === "opening" && storyPoint !== 1) {
    inputIssues.push(issue("storyPoint", "storyPoint.invalid", "An opening story point must be 1."));
  } else if (
    options.kind !== "opening" &&
    (typeof parent?.storyPoint !== "number" || storyPoint !== parent.storyPoint + 1)
  ) {
    inputIssues.push(
      issue(
        "storyPoint",
        "storyPoint.invalid",
        "A turn story point must be the parent story point plus one.",
      ),
    );
  }
  if (!rules || rulesVersion !== RULES_VERSION) {
    inputIssues.push(issue("rulesVersion", "rulesVersion.invalid", "Rules version must be 1."));
  }
  if (!isPlainObject(parent) || parent.schemaVersion !== WORLD_SCHEMA_VERSION) {
    inputIssues.push(issue("parent", "parent.invalid", "Parent snapshot must be schema version 1."));
  }
  if (options.kind === "roll" || options.kind === "back_off") {
    if (!parent.pendingCheck) {
      inputIssues.push(issue("checkId", "check.not_pending", "A resolving turn needs a pending check."));
    } else if (options.checkId !== undefined && options.checkId !== parent.pendingCheck.id) {
      inputIssues.push(
        issue("checkId", "check.not_pending", "The check id does not match the pending check."),
      );
    }
  }
  if (options.kind === "act" && response.check && !options.regeneration) {
    if (typeof options.seed !== "string" || !RNG_KEY_PATTERN.test(options.seed)) {
      inputIssues.push(issue("seed", "check.seed", "A campaign seed is needed to roll a check."));
    }
    if (typeof options.sha256 !== "function") {
      inputIssues.push(issue("check", "check.sha256", "A hash function is needed to roll a check."));
    }
  }
  let deliveredMove: PendingMove | null = null;
  if (
    options.kind !== "opening" &&
    rules &&
    isPlainObject(parent) &&
    parent.schemaVersion === WORLD_SCHEMA_VERSION
  ) {
    if (options.regeneration) {
      deliveredMove = storedMoveDelivery(parent, options.regeneration.storedMove, storyPoint);
    } else {
      const delivered = deliveredMoveForTurn({
        parent,
        storyPoint,
        rulesVersion,
        rules,
        seed: options.seed ?? null,
        sha256: options.sha256 ?? null,
      });
      if (!delivered.ok) {
        inputIssues.push(
          issue(
            delivered.code === "move.seed" ? "seed" : "check",
            delivered.code,
            delivered.code === "move.seed"
              ? "A campaign seed is needed to select a world move."
              : "A hash function is needed to select a world move.",
          ),
        );
      } else {
        deliveredMove = delivered.move;
      }
    }
  }
  const notices: Notice[] = [...(options.notices ?? [])];
  if (inputIssues.length > 0 || !rules) {
    return {
      ok: false,
      code: "invalid_input",
      failureCodes: inputIssues.map((entry) => entry.code),
      notices: boundNotices(notices),
      issues: inputIssues,
      reducerIssues: [],
    };
  }

  const counters: WorldCounters = { ...parent.counters };
  const npcs: WorldNpc[] = parent.npcs.map((entry) => ({ ...entry }));
  const quests: WorldQuest[] = parent.quests.map((entry) => ({
    ...entry,
    involvedIds: [...entry.involvedIds],
  }));
  const pressures: WorldPressure[] = parent.pressures.map((entry) => ({
    ...entry,
    clock: { ...entry.clock },
  }));
  const facts: WorldFact[] = parent.facts.map((entry) => ({ ...entry }));
  let scene = { location: parent.scene.location, presentIds: [...parent.scene.presentIds] };

  const idMap = new Map<string, string>();
  const operations: ValidatedChanges = { npcs: [], quests: [], facts: [], pressures: [] };
  const reducerIssues: ValidationIssue[] = [];
  // Model operations always keep the pending-move guard. Roll and Back off
  // resolve the pending check, so the check link does not protect its pressure
  // from their model status operations. Ordinary model Turns and corrections
  // keep the existing check-link guard. The pressure named by the move
  // delivered in this Turn (parent pending or freshly selected) is always
  // protected, which takes precedence over the check-link allowance.
  const deliveredMovePressureId = deliveredMove === null ? null : deliveredMove.pressureId;
  const pendingPressures =
    options.kind === "roll" || options.kind === "back_off"
      ? pendingMovePressureIds(parent)
      : pendingPressureIds(parent);
  if (deliveredMovePressureId !== null) pendingPressures.add(deliveredMovePressureId);
  const reject = (path: string, code: string, message: string) => {
    notices.push(makeNotice("operation_rejected", path, message));
    reducerIssues.push(issue(path, code, message));
  };
  const dropOptionalLink = (path: string) => {
    notices.push(makeNotice("optional_ref_dropped", path, "An unknown optional reference was removed."));
    reducerIssues.push(issue(path, "optional_ref_unknown", "An unknown optional reference was removed."));
  };
  const openQuestCount = () =>
    quests.filter((entry) => entry.status === "offered" || entry.status === "active").length;
  const unresolvedPressureCount = () =>
    pressures.filter((entry) => entry.status === "active" || entry.status === "dormant").length;
  const activeFactCount = () => facts.filter((entry) => entry.status === "active").length;

  // Carried events were delivered in this model turn's prompt, so this turn
  // clears them and starts from an empty list. Corrections copy them untouched.
  const effectState: PressureEffectState = {
    pressures,
    carriedEvents: [],
    causeLog: parent.causeLog.map((entry) => ({ ...entry })),
    pendingMove:
      options.kind === "opening" || options.regeneration
        ? null
        : deliveredMove === null
          ? null
          : clonePendingMove(deliveredMove),
  };

  // A linked Miss is an established fact resolved before model record
  // operations apply. A Miss that fills the clock triggers the pressure and
  // carries its consequence before the model can change that pressure.
  // Resolved and triggered pressures never advance or return.
  if (options.kind === "roll") {
    applyLinkedMissEffect(effectState, { pendingCheck: parent.pendingCheck, storyPoint, rules });
  }

  // NPCs first.
  for (const [index, op] of response.changes.npcs.entries()) {
    const path = `changes.npcs[${index}]`;
    if (op.op === "create") {
      if (npcs.length >= rules.caps.npcs) {
        reject(path, "operation_rejected", "The NPC record cap was reached.");
        continue;
      }
      counters.npc += 1;
      const id = `npc:${counters.npc}`;
      idMap.set(op.id, id);
      const created: ValidatedNpcCreate = {
        op: "create",
        id,
        name: op.name,
        ...(op.role !== undefined ? { role: op.role } : {}),
        ...(op.summary !== undefined ? { summary: op.summary } : {}),
        ...(op.appearance !== undefined ? { appearance: op.appearance } : {}),
        ...(op.speech !== undefined ? { speech: op.speech } : {}),
        ...(op.want !== undefined ? { want: op.want } : {}),
        ...(op.nextAction !== undefined ? { nextAction: op.nextAction } : {}),
        ...(op.status !== undefined ? { status: op.status } : {}),
      };
      operations.npcs.push(created);
      npcs.push({
        id,
        name: op.name,
        ...(op.role !== undefined ? { role: op.role } : {}),
        ...(op.summary !== undefined ? { summary: op.summary } : {}),
        ...(op.appearance !== undefined ? { appearance: op.appearance } : {}),
        ...(op.speech !== undefined ? { speech: op.speech } : {}),
        ...(op.want !== undefined ? { want: op.want } : {}),
        ...(op.nextAction !== undefined ? { nextAction: op.nextAction } : {}),
        status: op.status ?? "active",
      });
    } else {
      const target = remap(idMap, op.id) as string;
      const record = npcs.find((entry) => entry.id === target);
      if (!record) {
        reject(path, "operation_rejected", "An NPC update target was not found.");
        continue;
      }
      const updated: ValidatedNpcUpdate = { op: "update", id: target, changes: { ...op.changes } };
      for (const [key, value] of Object.entries(op.changes)) {
        if (value === undefined) continue;
        (record as unknown as Record<string, unknown>)[key] = value;
      }
      operations.npcs.push(updated);
    }
  }

  // Pressures second.
  let acceptedPressureCount = 0;
  for (const [index, op] of response.changes.pressures.entries()) {
    const path = `changes.pressures[${index}]`;
    if (op.op === "create") {
      if (options.kind !== "opening") {
        reject(path, "pressure.opening_only", "Pressure creation is allowed only in the opening response.");
        continue;
      }
      if (unresolvedPressureCount() >= rules.caps.pressures) {
        reject(path, "operation_rejected", "The unresolved pressure cap was reached.");
        continue;
      }
      const cadence = pressureCadenceForVersion(rules.version, acceptedPressureCount);
      if (cadence === null) {
        return {
          ok: false,
          code: "snapshot_over_cap",
          failureCodes: ["pressure_cadence_exhausted"],
          notices: boundNotices(notices),
          issues: [
            issue("changes.pressures", "pressure.cadence", "No cadence is available for this pressure."),
          ],
          reducerIssues,
        };
      }
      acceptedPressureCount += 1;
      counters.pressure += 1;
      const id = `pressure:${counters.pressure}`;
      idMap.set(op.id, id);
      const actor = remap(idMap, op.actor);
      const actorExists = actor !== undefined && npcs.some((entry) => entry.id === actor) ? actor : undefined;
      if (op.actor !== undefined && actorExists === undefined) {
        dropOptionalLink(`${path}.actor`);
      }
      const created: ValidatedPressureCreate = {
        op: "create",
        id,
        name: op.name,
        goal: op.goal,
        nextMove: op.nextMove,
        sign: op.sign,
        consequence: op.consequence,
        ...(actorExists !== undefined ? { actor: actorExists } : {}),
      };
      operations.pressures.push(created);
      pressures.push({
        id,
        name: op.name,
        goal: op.goal,
        nextMove: op.nextMove,
        sign: op.sign,
        consequence: op.consequence,
        ...(actorExists !== undefined ? { actorId: actorExists } : {}),
        status: "active",
        clock: { segments: rules.clockSegments, filled: 0 },
        cadence,
        lastMoveStoryPoint: storyPoint,
        nudgedStoryPoint: null,
      });
    } else {
      const target = remap(idMap, op.id) as string;
      const record = pressures.find((entry) => entry.id === target);
      if (!record) {
        reject(path, "operation_rejected", "A pressure update target was not found.");
        continue;
      }
      const nextStatus = op.changes.status;
      if (nextStatus !== undefined) {
        if (!isAllowedPressureTransition(record.status, nextStatus)) {
          reject(`${path}.changes.status`, "invalid_transition", "This pressure status change is not valid.");
          continue;
        }
        const wasUnresolved = record.status === "active" || record.status === "dormant";
        const willBeUnresolved = nextStatus === "active" || nextStatus === "dormant";
        if (!wasUnresolved && willBeUnresolved && unresolvedPressureCount() >= rules.caps.pressures) {
          reject(`${path}.changes.status`, "operation_rejected", "The unresolved pressure cap was reached.");
          continue;
        }
        if (
          nextStatus !== record.status &&
          (nextStatus === "resolved" || nextStatus === "dormant") &&
          pendingPressures.has(target)
        ) {
          reject(
            `${path}.changes.status`,
            "invalid_transition",
            "A pressure with a pending move or check cannot be resolved or made dormant.",
          );
          continue;
        }
      }
      const updated: ValidatedPressureUpdate = { op: "update", id: target, changes: { ...op.changes } };
      for (const [key, value] of Object.entries(op.changes)) {
        if (value === undefined) continue;
        if (key === "status") record.status = value as WorldPressure["status"];
        else (record as unknown as Record<string, unknown>)[key] = value;
      }
      // An accepted pressure update nudges the pressure for the next model
      // Turn selection. Rejected operations never reach this point. The
      // opening assigns its own clocks and never nudges. A Turn never nudges
      // the pressure named by the move it delivered.
      if (options.kind !== "opening" && record.id !== deliveredMovePressureId) {
        record.nudgedStoryPoint = storyPoint;
      }
      operations.pressures.push(updated);
    }
  }

  // Quests third.
  for (const [index, op] of response.changes.quests.entries()) {
    const path = `changes.quests[${index}]`;
    if (op.op === "create") {
      if (openQuestCount() >= rules.caps.openQuests) {
        reject(path, "operation_rejected", "The open quest cap was reached.");
        continue;
      }
      counters.quest += 1;
      const id = `quest:${counters.quest}`;
      idMap.set(op.id, id);
      let giver = remap(idMap, op.giver);
      if (op.giver !== undefined) {
        if (giver === undefined || !npcs.some((entry) => entry.id === giver)) {
          dropOptionalLink(`${path}.giver`);
          giver = undefined;
        }
      }
      let involved: string[] | undefined;
      if (op.involved !== undefined) {
        involved = [];
        op.involved.forEach((entry, entryIndex) => {
          const target = remap(idMap, entry) ?? entry;
          if (npcs.some((npc) => npc.id === target)) {
            involved?.push(target);
          } else {
            dropOptionalLink(`${path}.involved[${entryIndex}]`);
          }
        });
        if (involved.length > 8) involved = involved.slice(0, 8);
      }
      let pressureId = remap(idMap, op.pressureId);
      if (op.pressureId !== undefined) {
        if (pressureId === undefined || !pressures.some((entry) => entry.id === pressureId)) {
          dropOptionalLink(`${path}.pressureId`);
          pressureId = undefined;
        }
      }
      const status = op.kind === "main" ? "active" : "offered";
      const created: ValidatedQuestCreate = {
        op: "create",
        id,
        title: op.title,
        kind: op.kind,
        objective: op.objective,
        ...(op.stakes !== undefined ? { stakes: op.stakes } : {}),
        ...(giver !== undefined ? { giver } : {}),
        ...(involved !== undefined ? { involved } : {}),
        ...(pressureId !== undefined ? { pressureId } : {}),
      };
      operations.quests.push(created);
      quests.push({
        id,
        title: op.title,
        kind: op.kind,
        status,
        objective: op.objective,
        ...(op.stakes !== undefined ? { stakes: op.stakes } : {}),
        ...(giver !== undefined ? { giverId: giver } : {}),
        involvedIds: involved ?? [],
        ...(pressureId !== undefined ? { pressureId } : {}),
      });
    } else {
      const target = remap(idMap, op.id) as string;
      const record = quests.find((entry) => entry.id === target);
      if (!record) {
        reject(path, "operation_rejected", "A quest update target was not found.");
        continue;
      }
      const previousStatus = record.status;
      const nextStatus = op.changes.status;
      if (nextStatus !== undefined) {
        if (!isAllowedQuestTransition(record.status, nextStatus)) {
          reject(`${path}.changes.status`, "invalid_transition", "This quest status change is not valid.");
          continue;
        }
        const wasOpen = record.status === "offered" || record.status === "active";
        const willBeOpen = nextStatus === "offered" || nextStatus === "active";
        if (!wasOpen && willBeOpen && openQuestCount() >= rules.caps.openQuests) {
          reject(`${path}.changes.status`, "operation_rejected", "The open quest cap was reached.");
          continue;
        }
      }
      const changes: ValidatedQuestUpdate["changes"] = { ...op.changes };
      if (changes.pressureId !== undefined) {
        const mapped = idMap.get(changes.pressureId) ?? changes.pressureId;
        if (pressures.some((entry) => entry.id === mapped)) {
          changes.pressureId = mapped;
        } else {
          delete changes.pressureId;
          dropOptionalLink(`${path}.changes.pressureId`);
        }
      }
      if (Object.keys(changes).length === 0) {
        reject(path, "operation.empty", "An update needs at least one supported field.");
        continue;
      }
      const updated: ValidatedQuestUpdate = { op: "update", id: target, changes };
      for (const [key, value] of Object.entries(changes)) {
        if (value === undefined) continue;
        (record as unknown as Record<string, unknown>)[key] = value;
      }
      if (
        options.kind !== "opening" &&
        changes.status !== undefined &&
        changes.status !== previousStatus &&
        record.pressureId !== undefined
      ) {
        const linked = pressures.find((entry) => entry.id === record.pressureId);
        if (linked && linked.id !== deliveredMovePressureId) linked.nudgedStoryPoint = storyPoint;
      }
      operations.quests.push(updated);
    }
  }

  // Facts fourth.
  for (const [index, op] of response.changes.facts.entries()) {
    const path = `changes.facts[${index}]`;
    if (op.op === "close") {
      const target = remap(idMap, op.id) ?? op.id;
      const record = facts.find((entry) => entry.id === target);
      if (!record) {
        reject(path, "operation_rejected", "A fact close target was not found.");
        continue;
      }
      if (record.status !== "active") {
        reject(`${path}.id`, "invalid_transition", "Only an active fact can be closed.");
        continue;
      }
      record.status = "closed";
      operations.facts.push({ op: "close", id: target });
      continue;
    }
    if (activeFactCount() >= rules.caps.activeFacts) {
      reject(path, "operation_rejected", "The active fact cap was reached.");
      continue;
    }
    counters.fact += 1;
    const id = `fact:${counters.fact}`;
    idMap.set(op.id, id);
    let about = remap(idMap, op.about);
    if (op.about !== undefined && about !== PLAYER_REF) {
      const exists =
        about !== undefined &&
        (npcs.some((entry) => entry.id === about) ||
          quests.some((entry) => entry.id === about) ||
          pressures.some((entry) => entry.id === about) ||
          facts.some((entry) => entry.id === about));
      if (!exists) {
        dropOptionalLink(`${path}.about`);
        about = undefined;
      }
    }
    const created: ValidatedFactAdd = {
      op: "add",
      id,
      text: op.text,
      ...(op.kind !== undefined ? { kind: op.kind } : {}),
      ...(about !== undefined ? { about } : {}),
    };
    operations.facts.push(created);
    facts.push({
      id,
      text: op.text,
      ...(op.kind !== undefined ? { kind: op.kind } : {}),
      ...(about !== undefined ? { aboutId: about } : {}),
      status: "active",
    });
    if (options.kind !== "opening" && about !== undefined && about !== PLAYER_REF) {
      for (const pressure of pressures) {
        if (pressure.actorId === about && pressure.id !== deliveredMovePressureId) {
          pressure.nudgedStoryPoint = storyPoint;
        }
      }
    }
  }

  // Scene last.
  if (response.changes.scene) {
    let present: string[] | undefined;
    if (response.changes.scene.present !== undefined) {
      present = [];
      response.changes.scene.present.forEach((entry, entryIndex) => {
        const target = remap(idMap, entry) ?? entry;
        if (target === PLAYER_REF || npcs.some((npc) => npc.id === target)) {
          present?.push(target);
        } else {
          dropOptionalLink(`changes.scene.present[${entryIndex}]`);
        }
      });
      if (present.length > 12) present = present.slice(0, 12);
    }
    const sceneOp: ValidatedSceneChange = {
      location: response.changes.scene.location,
      ...(present !== undefined ? { present } : {}),
    };
    operations.scene = sceneOp;
    // An omitted present list keeps the parent's presence. Only an explicitly
    // supplied list (including an empty one) replaces it.
    scene = {
      location: response.changes.scene.location,
      presentIds: present ?? [...parent.scene.presentIds],
    };
  }

  // The delivered move is acknowledged after record and check effects apply.
  let moveResolution: TurnMove | null = null;
  if (options.kind !== "opening") {
    moveResolution = resolveDeliveredMoveEffect({
      state: effectState,
      delivered: deliveredMove,
      responseAck: options.regeneration ? null : (response.moveAck ?? null),
      ...(options.regeneration ? { regeneration: options.regeneration } : {}),
      storyPoint,
      rules,
    });
  }

  // An offering act checks its optional pressure link after record operations.
  // The link survives only on an active or dormant pressure.
  let pendingCheck: PendingCheck | null = null;
  if (options.kind === "act" && options.regeneration) {
    const copied = options.regeneration.copiedCheck ?? null;
    if (copied !== null) {
      let offer = cloneCheckOffer(copied.offer);
      if (offer.pressureId !== undefined) {
        const linked = pressures.find((entry) => entry.id === offer.pressureId);
        if (!linked || (linked.status !== "active" && linked.status !== "dormant")) {
          const { pressureId: _dropped, ...rest } = offer;
          offer = rest;
          notices.push(
            makeNotice(
              "optional_ref_dropped",
              "check.pressureId",
              "An optional pressure link did not point to an active or dormant pressure.",
            ),
          );
          reducerIssues.push(
            issue(
              "check.pressureId",
              "optional_ref_inactive",
              "An optional pressure link did not point to an active or dormant pressure.",
            ),
          );
        }
      }
      pendingCheck = {
        id: copied.id,
        rulesVersion: copied.rulesVersion,
        storyPoint: copied.storyPoint,
        offer,
        result: cloneCheckResult(copied.result),
      };
    }
  } else if (options.kind === "act" && response.check) {
    let offer = cloneCheckOffer(response.check);
    if (offer.pressureId !== undefined) {
      const linked = pressures.find((entry) => entry.id === offer.pressureId);
      if (!linked || (linked.status !== "active" && linked.status !== "dormant")) {
        const { pressureId: _dropped, ...rest } = offer;
        offer = rest;
        notices.push(
          makeNotice(
            "optional_ref_dropped",
            "check.pressureId",
            "An optional pressure link did not point to an active or dormant pressure.",
          ),
        );
        reducerIssues.push(
          issue(
            "check.pressureId",
            "optional_ref_inactive",
            "An optional pressure link did not point to an active or dormant pressure.",
          ),
        );
      }
    }
    const checkId = checkIdFor(storyPoint, options.rngKey);
    const result = rollCheck({
      seed: options.seed as string,
      checkId,
      offer,
      sha256: options.sha256 as CheckSha256,
    });
    pendingCheck = { id: checkId, rulesVersion, storyPoint, offer, result };
  }

  if (options.kind === "opening") {
    const failureCodes = openingMinimumFailureCodes(response.beats, {
      npcs,
      quests,
      pressures,
      scene,
    });
    if (failureCodes.length > 0) {
      return {
        ok: false,
        code: "incomplete_opening",
        failureCodes,
        notices: boundNotices(notices),
        issues: [],
        reducerIssues,
      };
    }
    const activePressureCount = pressures.filter((entry) => entry.status === "active").length;
    if (activePressureCount === 1) {
      notices.push(
        makeNotice(
          "opening_single_pressure",
          "changes.pressures",
          "The opening has one active pressure. Two or three are recommended.",
        ),
      );
    }
  } else if (response.beats.length === 0) {
    return {
      ok: false,
      code: "response_failed",
      failureCodes: ["zero_valid_beats"],
      notices: boundNotices(notices),
      issues: [],
      reducerIssues,
    };
  }

  const candidate: WorldSnapshot = {
    schemaVersion: WORLD_SCHEMA_VERSION,
    rulesVersion,
    storyPoint,
    rngKey: options.rngKey,
    counters,
    npcs,
    quests,
    pressures,
    facts,
    scene,
    pendingCheck,
    pendingMove: effectState.pendingMove,
    carriedEvents: effectState.carriedEvents,
    causeLog: effectState.causeLog,
  };

  const validation = validateWorldSnapshot(candidate, { enforceBudget: false });
  if (!validation.ok) {
    const capFailure = validation.errors.some((entry) => entry.code.endsWith(".cap"));
    return {
      ok: false,
      code: capFailure ? "snapshot_over_cap" : "invalid_input",
      failureCodes: validation.errors.map((entry) => entry.code),
      notices: boundNotices(notices),
      issues: validation.errors,
      reducerIssues,
    };
  }
  // Records this Turn wrote must survive trimming, or the Turn's operations
  // would point at ids that the stored snapshot no longer has.
  const fitted = fitSnapshotToBudget(
    validation.value,
    rules.budgets.snapshotCharacters,
    recordIdsIn(operations),
  );
  if (!fitted.ok) {
    return {
      ok: false,
      code: "snapshot_over_budget",
      failureCodes: ["snapshot.too_large"],
      notices: boundNotices(notices),
      issues: [issue("", "snapshot.too_large", "The snapshot exceeds the character budget.")],
      reducerIssues,
    };
  }

  return {
    ok: true,
    snapshot: fitted.snapshot,
    operations,
    notices: boundNotices(notices),
    reducerIssues,
    move: moveResolution,
  };
}
