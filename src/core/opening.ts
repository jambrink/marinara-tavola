import { isPlainObject, issue, type ValidationIssue } from "./issues.ts";
import { RNG_KEY_PATTERN } from "./limits.ts";
import { boundNotices, makeNotice, type Notice } from "./notices.ts";
import {
  validateModelResponse,
  type ExistingRecords,
  type ProbeResponse,
  type ValidatedChanges,
  type ValidatedFactAdd,
  type ValidatedNpcCreate,
  type ValidatedNpcUpdate,
  type ValidatedPressureCreate,
  type ValidatedPressureUpdate,
  type ValidatedQuestCreate,
  type ValidatedQuestUpdate,
  type ValidatedSceneChange,
} from "./response.ts";
import { rulesForVersion, RULES_VERSION } from "./rules.ts";
import { semanticEffectForIssue } from "./semantic-effects.ts";
import {
  WORLD_SCHEMA_VERSION,
  validateWorldSnapshot,
  type WorldCounters,
  type WorldFact,
  type WorldNpc,
  type WorldPressure,
  type WorldQuest,
  type WorldSnapshot,
} from "./world.ts";

export interface OpeningReduceOptions {
  rngKey: string;
  parent: WorldSnapshot;
  storyPoint?: number;
  rulesVersion?: number;
  notices?: readonly Notice[];
}

export interface OpeningSuccess {
  ok: true;
  snapshot: WorldSnapshot;
  operations: ValidatedChanges;
  notices: Notice[];
  reducerIssues: ValidationIssue[];
}

export interface OpeningFailure {
  ok: false;
  code: "invalid_input" | "incomplete_opening" | "snapshot_over_cap" | "snapshot_over_budget";
  failureCodes: string[];
  notices: Notice[];
  issues: ValidationIssue[];
  reducerIssues: ValidationIssue[];
}

const FAILURE_CODE_PATHS: Record<string, string> = {
  zero_valid_beats: "beats",
  no_npc: "changes.npcs",
  no_main_quest: "changes.quests",
  no_active_pressure: "changes.pressures",
  no_scene_location: "changes.scene",
  pressure_cadence_exhausted: "changes.pressures",
  incomplete_opening: "changes",
};

function failurePathForCode(code: string): string {
  return FAILURE_CODE_PATHS[code] ?? "changes";
}

function tagSemantic(entry: ValidationIssue): ValidationIssue {
  const effect = semanticEffectForIssue(entry.path, entry.code);
  return { ...entry, effect: effect.effect, itemKind: effect.itemKind };
}

export type OpeningReduceResult = OpeningSuccess | OpeningFailure;

type MutableNpc = WorldNpc;
type MutableQuest = WorldQuest;
type MutablePressure = WorldPressure;
type MutableFact = WorldFact;

function existingFromSnapshot(snapshot: WorldSnapshot): ExistingRecords {
  return {
    npcs: Object.fromEntries(snapshot.npcs.map((entry) => [entry.id, { status: entry.status }])),
    quests: Object.fromEntries(snapshot.quests.map((entry) => [entry.id, { status: entry.status }])),
    pressures: Object.fromEntries(snapshot.pressures.map((entry) => [entry.id, { status: entry.status }])),
    facts: Object.fromEntries(snapshot.facts.map((entry) => [entry.id, { status: entry.status }])),
  };
}

function remap(map: Map<string, string>, value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  return map.get(value) ?? value;
}

export function reduceOpening(response: ProbeResponse, options: OpeningReduceOptions): OpeningReduceResult {
  const rules = rulesForVersion(options.rulesVersion ?? RULES_VERSION);
  const storyPoint = options.storyPoint ?? 1;
  const rulesVersion = options.rulesVersion ?? RULES_VERSION;
  const inputIssues: ValidationIssue[] = [];
  if (typeof options.rngKey !== "string" || !RNG_KEY_PATTERN.test(options.rngKey)) {
    inputIssues.push(issue("rngKey", "rngKey.invalid", "Rng key must be 32 lowercase hex characters."));
  }
  if (!Number.isInteger(storyPoint) || storyPoint !== 1) {
    inputIssues.push(issue("storyPoint", "storyPoint.invalid", "An opening story point must be 1."));
  }
  if (!rules || rulesVersion !== RULES_VERSION) {
    inputIssues.push(issue("rulesVersion", "rulesVersion.invalid", "Rules version must be 1."));
  }
  if (!isPlainObject(options.parent) || options.parent.schemaVersion !== WORLD_SCHEMA_VERSION) {
    inputIssues.push(issue("parent", "parent.invalid", "Parent snapshot must be schema version 1."));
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

  const parent = options.parent;
  const counters: WorldCounters = { ...parent.counters };
  const npcs: MutableNpc[] = parent.npcs.map((entry) => ({ ...entry }));
  const quests: MutableQuest[] = parent.quests.map((entry) => ({
    ...entry,
    involvedIds: [...entry.involvedIds],
  }));
  const pressures: MutablePressure[] = parent.pressures.map((entry) => ({
    ...entry,
    clock: { ...entry.clock },
  }));
  const facts: MutableFact[] = parent.facts.map((entry) => ({ ...entry }));
  let scene = { location: parent.scene.location, presentIds: [...parent.scene.presentIds] };

  const idMap = new Map<string, string>();
  const operations: ValidatedChanges = { npcs: [], quests: [], facts: [], pressures: [] };
  const reducerIssues: ValidationIssue[] = [];

  // NPCs first.
  for (const op of response.changes.npcs) {
    if (op.op === "create") {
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
        notices.push(makeNotice("operation_rejected", "changes.npcs", "An NPC update target was not found."));
        reducerIssues.push(
          issue("changes.npcs", "operation_rejected", "An NPC update target was not found."),
        );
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
  for (const op of response.changes.pressures) {
    if (op.op === "create") {
      counters.pressure += 1;
      const id = `pressure:${counters.pressure}`;
      idMap.set(op.id, id);
      const cadence = rules.pressureCadence[acceptedPressureCount];
      if (cadence === undefined) {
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
      const actor = remap(idMap, op.actor);
      const created: ValidatedPressureCreate = {
        op: "create",
        id,
        name: op.name,
        goal: op.goal,
        nextMove: op.nextMove,
        sign: op.sign,
        consequence: op.consequence,
        ...(actor !== undefined ? { actor } : {}),
      };
      operations.pressures.push(created);
      pressures.push({
        id,
        name: op.name,
        goal: op.goal,
        nextMove: op.nextMove,
        sign: op.sign,
        consequence: op.consequence,
        ...(actor !== undefined ? { actorId: actor } : {}),
        status: "active",
        clock: { segments: rules.clockSegments, filled: 0 },
        cadence,
      });
    } else {
      const target = remap(idMap, op.id) as string;
      const record = pressures.find((entry) => entry.id === target);
      if (!record) {
        notices.push(
          makeNotice("operation_rejected", "changes.pressures", "A pressure update target was not found."),
        );
        reducerIssues.push(
          issue("changes.pressures", "operation_rejected", "A pressure update target was not found."),
        );
        continue;
      }
      const updated: ValidatedPressureUpdate = { op: "update", id: target, changes: { ...op.changes } };
      for (const [key, value] of Object.entries(op.changes)) {
        if (value === undefined) continue;
        if (key === "status") record.status = value as MutablePressure["status"];
        else (record as unknown as Record<string, unknown>)[key] = value;
      }
      operations.pressures.push(updated);
    }
  }

  // Quests third.
  for (const op of response.changes.quests) {
    if (op.op === "create") {
      counters.quest += 1;
      const id = `quest:${counters.quest}`;
      idMap.set(op.id, id);
      const giver = remap(idMap, op.giver);
      const involved = op.involved?.map((entry) => remap(idMap, entry) ?? entry);
      const pressureId = remap(idMap, op.pressureId);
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
        status: op.kind === "main" ? "active" : "offered",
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
        notices.push(
          makeNotice("operation_rejected", "changes.quests", "A quest update target was not found."),
        );
        reducerIssues.push(
          issue("changes.quests", "operation_rejected", "A quest update target was not found."),
        );
        continue;
      }
      const updated: ValidatedQuestUpdate = { op: "update", id: target, changes: { ...op.changes } };
      for (const [key, value] of Object.entries(op.changes)) {
        if (value === undefined) continue;
        (record as unknown as Record<string, unknown>)[key] = value;
      }
      operations.quests.push(updated);
    }
  }

  // Facts fourth.
  for (const op of response.changes.facts) {
    counters.fact += 1;
    const id = `fact:${counters.fact}`;
    idMap.set(op.id, id);
    const about = remap(idMap, op.about);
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
  }

  // Scene last.
  if (response.changes.scene) {
    const present = response.changes.scene.present?.map((entry) => remap(idMap, entry) ?? entry);
    const sceneOp: ValidatedSceneChange = {
      location: response.changes.scene.location,
      ...(present !== undefined ? { present } : {}),
    };
    operations.scene = sceneOp;
    scene = {
      location: response.changes.scene.location,
      presentIds: present ?? [],
    };
  }

  const failureCodes: string[] = [];
  if (response.beats.length === 0) failureCodes.push("zero_valid_beats");
  if (npcs.length === 0) failureCodes.push("no_npc");
  const hasMainQuest = quests.some(
    (entry) =>
      entry.kind === "main" &&
      entry.status !== "resolved" &&
      entry.status !== "failed" &&
      entry.status !== "abandoned",
  );
  if (!hasMainQuest) failureCodes.push("no_main_quest");
  const activePressureCount = pressures.filter((entry) => entry.status === "active").length;
  if (activePressureCount === 0) failureCodes.push("no_active_pressure");
  if (scene.location.trim().length === 0) failureCodes.push("no_scene_location");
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
  if (activePressureCount === 1) {
    notices.push(
      makeNotice(
        "opening_single_pressure",
        "changes.pressures",
        "The opening has one active pressure. Two or three are recommended.",
      ),
    );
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
    pendingCheck: null,
    pendingMove: null,
    carriedEvents: [...parent.carriedEvents],
    causeLog: [...parent.causeLog],
  };

  const validation = validateWorldSnapshot(candidate);
  if (!validation.ok) {
    const capFailure = validation.errors.some((entry) => entry.code.endsWith(".cap"));
    const budgetFailure = validation.errors.some((entry) => entry.code === "snapshot.too_large");
    return {
      ok: false,
      code: budgetFailure ? "snapshot_over_budget" : capFailure ? "snapshot_over_cap" : "invalid_input",
      failureCodes: validation.errors.map((entry) => entry.code),
      notices: boundNotices(notices),
      issues: validation.errors,
      reducerIssues,
    };
  }

  return {
    ok: true,
    snapshot: validation.value,
    operations,
    notices: boundNotices(notices),
    reducerIssues,
  };
}

export interface OpeningOutcomeOptions {
  raw: unknown;
  probeId: string;
  rngKey: string;
  parent: WorldSnapshot;
  storyPoint?: number;
  rulesVersion?: number;
  existing?: ExistingRecords;
}

export type OpeningOutcome =
  | {
      ok: true;
      response: ProbeResponse;
      snapshot: WorldSnapshot;
      operations: ValidatedChanges;
      notices: Notice[];
      semanticErrors: ValidationIssue[];
    }
  | {
      ok: false;
      failure: "format" | "response_semantic";
      formatErrors: ValidationIssue[];
      semanticErrors: ValidationIssue[];
      notices: Notice[];
      failureCodes: string[];
    };

function failureSemanticIssues(
  failureCodes: readonly string[],
  issues: readonly ValidationIssue[],
): ValidationIssue[] {
  const result = [...issues];
  const present = new Set(result.map((entry) => entry.code));
  for (const code of failureCodes) {
    if (present.has(code)) continue;
    result.push(
      issue(failurePathForCode(code), code, "The opening response did not establish playable state."),
    );
    present.add(code);
  }
  return result;
}

export function openingRepairIssues(outcome: Extract<OpeningOutcome, { ok: false }>): ValidationIssue[] {
  if (outcome.failure === "format") return [...outcome.formatErrors];
  const issues = outcome.semanticErrors.filter((entry) => entry.effect === "response_failed");
  const present = new Set(issues.map((entry) => entry.code));
  for (const code of outcome.failureCodes) {
    if (present.has(code)) continue;
    issues.push(issue(failurePathForCode(code), code, ""));
    present.add(code);
  }
  if (issues.length === 0) {
    issues.push(issue("", "incomplete_opening", ""));
  }
  return issues;
}

// Shared opening path: one validator, then the pure reducer. The generator can
// call this and use the failure kind to decide whether the single repair runs.
export function evaluateOpeningResponse(options: OpeningOutcomeOptions): OpeningOutcome {
  const validation = validateModelResponse(options.raw, {
    probeId: options.probeId,
    opening: true,
    ...(options.existing !== undefined ? { existing: options.existing } : {}),
  });
  if (!validation.ok) {
    return {
      ok: false,
      failure: "format",
      formatErrors: validation.formatErrors,
      semanticErrors: validation.semanticErrors,
      notices: validation.notices,
      failureCodes: validation.formatErrors.map((entry) => entry.code),
    };
  }
  const reduced = reduceOpening(validation.value, {
    rngKey: options.rngKey,
    parent: options.parent,
    ...(options.storyPoint !== undefined ? { storyPoint: options.storyPoint } : {}),
    ...(options.rulesVersion !== undefined ? { rulesVersion: options.rulesVersion } : {}),
    notices: validation.notices,
  });
  if (!reduced.ok) {
    return {
      ok: false,
      failure: "response_semantic",
      formatErrors: [],
      semanticErrors: [
        ...validation.semanticErrors,
        ...reduced.reducerIssues,
        ...failureSemanticIssues(reduced.failureCodes, reduced.issues),
      ].map(tagSemantic),
      notices: reduced.notices,
      failureCodes: reduced.failureCodes,
    };
  }
  return {
    ok: true,
    response: validation.value,
    snapshot: reduced.snapshot,
    operations: reduced.operations,
    notices: reduced.notices,
    semanticErrors: [...validation.semanticErrors, ...reduced.reducerIssues].map(tagSemantic),
  };
}

export { existingFromSnapshot };
