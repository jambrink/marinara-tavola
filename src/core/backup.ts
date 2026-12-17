import {
  CLOSED_FACT_STUB_TEXT,
  CLOSED_QUEST_STUB_OBJECTIVE,
  CLOSED_QUEST_STUB_TITLE,
  checkCorrectionCommitBudget,
  checkTurnDocumentBudget,
  fitSnapshotToBudget,
  recordIdsIn,
  snapshotBudgetCharacters,
} from "./budget.ts";
import {
  isValidCampaignId,
  isValidCampaignSeed,
  readCampaign,
  type Campaign,
  type CampaignSavePoint,
} from "./campaign.ts";
import { canonicalJson, canonicalJsonLength } from "./canonical.ts";
import { checkIdFor, rollCheck, type CheckSha256 } from "./check.ts";
import { applyCorrection, correctionOnlyClosesRecords } from "./correction.ts";
import { targetCheckIdFor } from "./history.ts";
import { isValidTurnId } from "./ids.ts";
import { isPlainObject, issue, pushValidationIssues, unknownKeys, type ValidationIssue } from "./issues.ts";
import { deliveredMoveForTurn, type MoveAckInput, type PressureEffectState, type TurnMove } from "./moves.ts";
import {
  PROGRESS_SCHEMA_VERSION,
  progressNodeFromTurn,
  validateProgressDocument,
  type Progress,
  type ProgressNode,
} from "./progress.ts";
import {
  applyLinkedMissEffect,
  openingMinimumFailureCodes,
  resolveDeliveredMoveEffect,
  storedMoveDelivery,
} from "./reducer.ts";
import { copiedCheckForTarget, copiedMoveForTarget } from "./regenerate.ts";
import { pressureCadenceForVersion, RULES_V1, rulesForVersion, type RulesTable } from "./rules.ts";
import { isClosedQuestStatus } from "./transitions.ts";
import { validateTurnDocument, type TurnDocument } from "./turn.ts";
import type { PendingMove, WorldCauseLogEntry, WorldFact, WorldQuest, WorldSnapshot } from "./world.ts";

export const BACKUP_FORMAT = "tavola-campaign-backup" as const;
export const BACKUP_FORMAT_VERSION = 2 as const;
export const BACKUP_FORMAT_VERSIONS = [1, 2] as const;
export type BackupFormatVersion = (typeof BACKUP_FORMAT_VERSIONS)[number];
export const BACKUP_MAX_BYTES = 128 * 1024 * 1024;
export const BACKUP_ERROR_LIMIT = 20;
export const BACKUP_LOST_TURN_IDS_MAX = 64;

export interface BackupProgress {
  schemaVersion: typeof PROGRESS_SCHEMA_VERSION;
  headTurnId: string | null;
  nodes: ProgressNode[];
}

export interface BackupEnvelope {
  format: typeof BACKUP_FORMAT;
  formatVersion: BackupFormatVersion;
  exportedAt: string;
  campaign: Campaign;
  progress: BackupProgress;
  turns: TurnDocument[];
}

export interface BackupValidationOptions {
  sha256: CheckSha256;
}

export type BackupValidationResult =
  { ok: true; value: BackupEnvelope } | { ok: false; errors: ValidationIssue[] };

export interface BuildBackupInput {
  campaign: Campaign;
  progress: Progress | null;
  turns: readonly TurnDocument[];
  exportedAt: string;
}

export interface RemapBackupOptions {
  newCampaignId: string;
  newTurnId: () => string;
  seed?: string;
  now: string;
}

export interface RemappedBackup {
  campaign: Campaign;
  progress: Progress | null;
  turns: TurnDocument[];
}

const ENVELOPE_KEYS = ["format", "formatVersion", "exportedAt", "campaign", "progress", "turns"] as const;
const PROGRESS_ENVELOPE_KEYS = ["schemaVersion", "headTurnId", "nodes"] as const;

function cloneValue<T>(value: T): T {
  if (Array.isArray(value)) return value.map((entry) => cloneValue(entry)) as T;
  if (isPlainObject(value)) {
    const result: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) result[key] = cloneValue(entry);
    return result as T;
  }
  return value;
}

function sameCanonical(left: unknown, right: unknown): boolean {
  return canonicalJson(left) === canonicalJson(right);
}

export function buildBackupEnvelope(input: BuildBackupInput): BackupEnvelope {
  const campaign = cloneValue(input.campaign);
  campaign.narratorConnectionId = null;
  campaign.recordsConnectionId = null;
  campaign.lifecycle = "ready";
  const nodes: ProgressNode[] = [];
  for (const node of input.progress?.nodes ?? []) {
    const { lost: _lost, ...rest } = node;
    nodes.push(cloneValue(rest) as ProgressNode);
  }
  return {
    format: BACKUP_FORMAT,
    formatVersion: BACKUP_FORMAT_VERSION,
    exportedAt: input.exportedAt,
    campaign,
    progress: {
      schemaVersion: PROGRESS_SCHEMA_VERSION,
      headTurnId: input.progress?.headTurnId ?? null,
      nodes,
    },
    turns: input.turns.map((turn) => cloneValue(turn)),
  };
}

function sanitizeIssuePath(path: string, code: string): string {
  if (code === "unknown_key") return "";
  let value = typeof path === "string" ? path : "";
  value = value.replace(/^nodes\.[^.]+\./u, "nodes[*].");
  value = value.replace(/[^A-Za-z0-9_.\[\]*]/gu, "_");
  return value.slice(0, 120);
}

function boundErrors(errors: readonly ValidationIssue[]): ValidationIssue[] {
  const bounded: ValidationIssue[] = [];
  for (const entry of errors) {
    const code =
      typeof entry.code === "string" && /^[A-Za-z0-9_.-]{1,80}$/u.test(entry.code)
        ? entry.code
        : "backup.invalid";
    const message =
      typeof entry.message === "string" && entry.message.length > 0 && entry.message.length <= 300
        ? entry.message
        : "The backup is not valid.";
    bounded.push({
      path: sanitizeIssuePath(entry.path, entry.code),
      code,
      message,
    });
    if (bounded.length >= BACKUP_ERROR_LIMIT) break;
  }
  return bounded;
}

function fail(errors: readonly ValidationIssue[]): BackupValidationResult {
  return { ok: false, errors: boundErrors(errors) };
}

function prefixIssues(
  prefix: string,
  entries: readonly ValidationIssue[],
  limit = entries.length,
): ValidationIssue[] {
  // Nested validators can include stored keys or ids in a path. Keep only the
  // bounded structural prefix so an import error never echoes stored content.
  const bounded: ValidationIssue[] = [];
  for (const entry of entries) {
    if (bounded.length >= limit) break;
    bounded.push({ ...entry, path: prefix });
  }
  return bounded;
}

function pressureMechanics(snapshot: WorldSnapshot) {
  return snapshot.pressures.map((pressure) => ({
    id: pressure.id,
    clock: pressure.clock,
    cadence: pressure.cadence,
    lastMoveStoryPoint: pressure.lastMoveStoryPoint,
    nudgedStoryPoint: pressure.nudgedStoryPoint,
  }));
}

function pressureEffectState(snapshot: WorldSnapshot): PressureEffectState {
  return {
    pressures: cloneValue(snapshot.pressures),
    carriedEvents: [],
    causeLog: cloneValue(snapshot.causeLog),
    pendingMove: null,
  };
}

function responseAckFromStoredMove(move: TurnMove | null): MoveAckInput | null {
  if (move === null) return null;
  if (move.outcome === "shown" || move.outcome === "changed") {
    return { moveId: move.id, outcome: move.outcome };
  }
  if (move.outcome === "deferred") return { moveId: move.id, outcome: "deferred" };
  if (move.outcome === "offscreen") {
    return move.ack === "deferred" ? { moveId: move.id, outcome: "deferred" } : null;
  }
  if (move.outcome === "superseded" && move.ack !== undefined) {
    return { moveId: move.id, outcome: move.ack };
  }
  return null;
}

// The deterministic world effects of a model Turn use the same reducer helpers
// as commit: linked Miss before model operations, then world-move resolution
// after them. Model-authored record prose and operations are not replayed; the
// stored consequence reflects any accepted model pressure update before the move
// resolution runs.
function computeTurnEffectExpectation(input: {
  turn: TurnDocument;
  parentSnapshot: WorldSnapshot;
  regenerated: boolean;
  targetTurn: TurnDocument | null;
  seed: string | null;
  sha256: CheckSha256;
  rules: RulesTable;
}):
  | {
      ok: true;
      expectedMove: TurnMove | null;
      state: PressureEffectState;
      delivered: PendingMove | null;
    }
  | { ok: false; code: string; message: string } {
  const { turn, parentSnapshot, regenerated, targetTurn, seed, sha256, rules } = input;
  let delivered: PendingMove | null;
  if (regenerated) {
    if (targetTurn === null)
      return { ok: false, code: "backup.move_delivery", message: "The regeneration target is missing." };
    const stored = copiedMoveForTarget(targetTurn);
    delivered = storedMoveDelivery(parentSnapshot, stored, turn.storyPoint);
  } else {
    const deliveredResult = deliveredMoveForTurn({
      parent: parentSnapshot,
      storyPoint: turn.storyPoint,
      rulesVersion: turn.rulesVersion,
      rules,
      seed,
      sha256,
    });
    if (!deliveredResult.ok) {
      return {
        ok: false,
        code: "backup.move_delivery",
        message: "The deterministic move delivery could not be computed.",
      };
    }
    delivered = deliveredResult.move;
  }
  const state = pressureEffectState(parentSnapshot);
  state.pendingMove =
    regenerated || delivered === null
      ? null
      : {
          id: delivered.id,
          pressureId: delivered.pressureId,
          text: delivered.text,
          selectedStoryPoint: delivered.selectedStoryPoint,
          deliveries: delivered.deliveries,
        };
  if (turn.kind === "roll") {
    applyLinkedMissEffect(state, {
      pendingCheck: parentSnapshot.pendingCheck,
      storyPoint: turn.storyPoint,
      rules,
    });
  }
  // Model pressure updates apply before the move resolution. The consequence
  // field is model-editable and is used by the trigger carried event, so take
  // the stored consequence as the model-op boundary.
  for (const pressure of state.pressures) {
    const actual = turn.stateAfter.pressures.find((entry) => entry.id === pressure.id);
    if (actual !== undefined && typeof actual.consequence === "string") {
      pressure.consequence = actual.consequence;
    }
  }
  const expectedMove =
    turn.kind === "opening"
      ? null
      : resolveDeliveredMoveEffect({
          state,
          delivered,
          responseAck: regenerated ? null : responseAckFromStoredMove(turn.move),
          ...(regenerated && targetTurn !== null
            ? { regeneration: { storedMove: copiedMoveForTarget(targetTurn) } }
            : {}),
          storyPoint: turn.storyPoint,
          rules,
        });
  return { ok: true, expectedMove, state, delivered };
}

function isOldestFirstSuffix(stored: readonly unknown[], expected: readonly unknown[]): boolean {
  if (stored.length > expected.length) return false;
  return sameCanonical(stored, expected.slice(expected.length - stored.length));
}

function isStubClosedFact(fact: WorldFact): boolean {
  return (
    fact.status === "closed" &&
    fact.text === CLOSED_FACT_STUB_TEXT &&
    fact.kind === undefined &&
    fact.aboutId === undefined
  );
}

function isStubClosedQuest(quest: WorldQuest): boolean {
  return (
    isClosedQuestStatus(quest.status) &&
    quest.title === CLOSED_QUEST_STUB_TITLE &&
    quest.objective === CLOSED_QUEST_STUB_OBJECTIVE &&
    quest.involvedIds.length === 0 &&
    quest.stakes === undefined &&
    quest.giverId === undefined &&
    quest.pressureId === undefined
  );
}

// fitSnapshotToBudget only stubs or removes closed records after it has emptied
// the cause log. A restored snapshot that is still over budget is enough proof
// when the log was emptied; when closed records were also shortened, detect the
// resulting stubs or removals instead of reconstructing lost prose.
function hasClosedRecordTrimmingEvidence(input: {
  stored: WorldSnapshot;
  parent: WorldSnapshot | null;
  turn: TurnDocument;
}): boolean {
  const { stored, parent, turn } = input;
  const parentFacts = new Map((parent?.facts ?? []).map((fact) => [fact.id, fact]));
  for (const fact of stored.facts) {
    if (!isStubClosedFact(fact)) continue;
    const parentFact = parentFacts.get(fact.id);
    if (parentFact === undefined || !sameCanonical(parentFact, fact)) return true;
  }
  const parentQuests = new Map((parent?.quests ?? []).map((quest) => [quest.id, quest]));
  for (const quest of stored.quests) {
    if (!isStubClosedQuest(quest)) continue;
    const parentQuest = parentQuests.get(quest.id);
    if (parentQuest === undefined || !sameCanonical(parentQuest, quest)) return true;
  }
  if (parent !== null) {
    const storedQuestIds = new Set(stored.quests.map((quest) => quest.id));
    for (const quest of parent.quests) {
      if (!storedQuestIds.has(quest.id) && isClosedQuestStatus(quest.status)) return true;
    }
  }
  for (const op of turn.operations.quests) {
    if (
      op.op === "update" &&
      op.changes.status !== undefined &&
      isClosedQuestStatus(op.changes.status) &&
      !stored.quests.some((quest) => quest.id === op.id)
    ) {
      return true;
    }
  }
  return false;
}

function causeLogMatchesExpected(input: {
  storedSnapshot: WorldSnapshot;
  expectedCauseLog: readonly WorldCauseLogEntry[];
  rules: RulesTable;
  parentSnapshot: WorldSnapshot | null;
  turn: TurnDocument;
}): boolean {
  const { storedSnapshot, expectedCauseLog, rules, parentSnapshot, turn } = input;
  const stored = storedSnapshot.causeLog;
  if (sameCanonical(stored, expectedCauseLog)) return true;
  const trimCount = expectedCauseLog.length - stored.length;
  if (trimCount <= 0) return false;
  if (!sameCanonical(stored, expectedCauseLog.slice(trimCount))) return false;
  const maxCharacters = rules.budgets.snapshotCharacters;
  const untrimmed = { ...storedSnapshot, causeLog: cloneValue(expectedCauseLog) };
  const untrimmedLength = canonicalJsonLength(untrimmed);
  if (stored.length > 0) {
    // A non-empty stored log stopped the cause-log trim phase before any closed
    // record was stubbed or removed, so the stored records are the pre-fit
    // records and the usual over-budget and minimality checks are exact.
    if (untrimmedLength === null || untrimmedLength <= maxCharacters) return false;
    if (trimCount > 1) {
      const lessTrimmed = {
        ...storedSnapshot,
        causeLog: cloneValue(expectedCauseLog.slice(trimCount - 1)),
      };
      const lessTrimmedLength = canonicalJsonLength(lessTrimmed);
      if (lessTrimmedLength !== null && lessTrimmedLength <= maxCharacters) return false;
    }
    return true;
  }
  // The whole log was dropped. That is justified when the restored full log
  // pushes the snapshot over budget, or when closed records were shortened
  // after the log was emptied.
  if (untrimmedLength !== null && untrimmedLength > maxCharacters) return true;
  return hasClosedRecordTrimmingEvidence({
    stored: storedSnapshot,
    parent: parentSnapshot,
    turn,
  });
}

function compareTurnEffectExpectation(input: {
  index: number;
  turn: TurnDocument;
  parentSnapshot: WorldSnapshot | null;
  expectedMove: TurnMove | null;
  state: PressureEffectState;
  delivered: PendingMove | null;
  rules: RulesTable;
  add: (path: string, code: string, message: string) => void;
}): void {
  const { index, turn, parentSnapshot, expectedMove, state, delivered, rules, add } = input;
  const stored = turn.stateAfter;
  if (!sameCanonical(turn.move, expectedMove)) {
    add(
      `turns[${index}].move`,
      "backup.move_delivery",
      "The stored move must match the deterministic delivery and resolution.",
    );
  }
  if (!sameCanonical(stored.pendingMove, state.pendingMove)) {
    add(
      `turns[${index}].stateAfter.pendingMove`,
      "backup.move_delivery",
      "The pending move must match the deterministic world-move effect.",
    );
  }
  if (!sameCanonical(stored.carriedEvents, state.carriedEvents)) {
    add(
      `turns[${index}].stateAfter.carriedEvents`,
      "backup.move_effect",
      "The carried events must match the deterministic world effects.",
    );
  }
  if (
    !causeLogMatchesExpected({
      storedSnapshot: stored,
      expectedCauseLog: state.causeLog,
      rules,
      parentSnapshot,
      turn,
    })
  ) {
    add(
      `turns[${index}].stateAfter.causeLog`,
      "backup.move_effect",
      "The cause log must match the deterministic world effects.",
    );
  }
  const storedPressures = new Map(stored.pressures.map((entry) => [entry.id, entry]));
  if (stored.pressures.length !== state.pressures.length) {
    add(
      `turns[${index}].stateAfter.pressures`,
      "backup.move_effect",
      "The pressure records must match the deterministic world effects.",
    );
    return;
  }
  for (const expectedPressure of state.pressures) {
    const actual = storedPressures.get(expectedPressure.id);
    if (
      actual === undefined ||
      !sameCanonical(actual.clock, expectedPressure.clock) ||
      actual.lastMoveStoryPoint !== expectedPressure.lastMoveStoryPoint
    ) {
      add(
        `turns[${index}].stateAfter.pressures`,
        "backup.move_effect",
        "The pressure clocks must match the deterministic world effects.",
      );
      return;
    }
    const moveTarget = delivered !== null && delivered.pressureId === expectedPressure.id;
    const lockedStatus = expectedPressure.status === "triggered" || expectedPressure.status === "resolved";
    if ((moveTarget || lockedStatus) && actual.status !== expectedPressure.status) {
      add(
        `turns[${index}].stateAfter.pressures`,
        "backup.move_effect",
        "The pressure status must match the deterministic world effects.",
      );
      return;
    }
  }
}

export function validateBackupEnvelope(
  input: unknown,
  options: BackupValidationOptions,
): BackupValidationResult {
  if (typeof options?.sha256 !== "function") {
    throw new Error("A hash function is required to validate a backup.");
  }
  const sha256 = options.sha256;
  const errors: ValidationIssue[] = [];
  const remainingErrors = () => Math.max(0, BACKUP_ERROR_LIMIT - errors.length);
  const pushIssues = (entries: readonly ValidationIssue[]) => {
    pushValidationIssues(errors, entries, BACKUP_ERROR_LIMIT);
  };
  const add = (path: string, code: string, message: string) => {
    if (errors.length >= BACKUP_ERROR_LIMIT) return;
    errors.push(issue(path, code, message));
  };
  if (!isPlainObject(input)) {
    return fail([issue("", "backup.type", "Backup must be an object.")]);
  }
  pushIssues(unknownKeys(input, ENVELOPE_KEYS, "", remainingErrors()));
  if (input.format !== BACKUP_FORMAT) {
    add("format", "backup.format", "Backup format is not supported.");
  }
  if (
    typeof input.formatVersion !== "number" ||
    !(BACKUP_FORMAT_VERSIONS as readonly number[]).includes(input.formatVersion)
  ) {
    add("formatVersion", "backup.format_version", "Backup format version is not supported.");
  }
  if (typeof input.exportedAt !== "string" || Number.isNaN(Date.parse(input.exportedAt))) {
    add("exportedAt", "backup.exported_at", "Exported at must be an ISO date string.");
  }

  let campaign: Campaign | null = null;
  let seedWasNull = false;
  if (!isPlainObject(input.campaign)) {
    add("campaign", "backup.campaign", "Campaign must be an object.");
  } else {
    const rawCampaign = input.campaign;
    seedWasNull = rawCampaign.seed === null;
    const candidate = seedWasNull
      ? new Proxy(rawCampaign, {
          get(target, property, receiver) {
            if (property === "seed") return "0".repeat(32);
            return Reflect.get(target, property, receiver);
          },
        })
      : rawCampaign;
    const campaignBudget = remainingErrors();
    if (campaignBudget > 0) {
      const campaignRead = readCampaign(candidate, { errorLimit: campaignBudget });
      if (!campaignRead.ok) {
        if (campaignRead.kind === "invalid") {
          pushIssues(prefixIssues("campaign", campaignRead.errors, remainingErrors()));
        } else {
          add("campaign.schemaVersion", "backup.campaign", "Campaign schema version is not supported.");
        }
      } else {
        campaign = campaignRead.campaign;
        if (seedWasNull) campaign = { ...campaign, seed: null };
        if (campaign.lifecycle !== "ready") {
          add("campaign.lifecycle", "backup.campaign_lifecycle", "A backup campaign must be ready.");
        }
        if (campaign.narratorConnectionId !== null) {
          add(
            "campaign.narratorConnectionId",
            "backup.connection_id",
            "A backup campaign cannot include a Narrator connection id.",
          );
        }
        if (campaign.recordsConnectionId !== null) {
          add(
            "campaign.recordsConnectionId",
            "backup.connection_id",
            "A backup campaign cannot include a Records connection id.",
          );
        }
      }
    }
  }

  let progressDoc: Progress | null = null;
  let envelopeProgress: BackupProgress | null = null;
  if (errors.length < BACKUP_ERROR_LIMIT) {
    if (!isPlainObject(input.progress)) {
      add("progress", "backup.progress", "Progress must be an object.");
    } else {
      const rawProgress = input.progress;
      pushIssues(
        prefixIssues(
          "progress",
          unknownKeys(rawProgress, PROGRESS_ENVELOPE_KEYS, "", remainingErrors()),
          remainingErrors(),
        ),
      );
      if (campaign !== null && errors.length < BACKUP_ERROR_LIMIT) {
        const progressValidation = validateProgressDocument(
          {
            schemaVersion: rawProgress.schemaVersion,
            campaignId: campaign.id,
            headTurnId: rawProgress.headTurnId,
            nodes: rawProgress.nodes,
            inflight: null,
            interrupted: [],
            turnLost: null,
          },
          { errorLimit: remainingErrors() },
        );
        if (!progressValidation.ok) {
          pushIssues(prefixIssues("progress", progressValidation.errors, remainingErrors()));
        } else {
          progressDoc = progressValidation.value;
          envelopeProgress = {
            schemaVersion: PROGRESS_SCHEMA_VERSION,
            headTurnId: progressDoc.headTurnId,
            nodes: progressDoc.nodes,
          };
        }
      }
      if (errors.length < BACKUP_ERROR_LIMIT && Array.isArray(rawProgress.nodes)) {
        for (
          let index = 0;
          index < rawProgress.nodes.length && errors.length < BACKUP_ERROR_LIMIT;
          index += 1
        ) {
          const rawNode = rawProgress.nodes[index];
          if (isPlainObject(rawNode) && Object.prototype.hasOwnProperty.call(rawNode, "lost")) {
            add(
              `progress.nodes[${index}].lost`,
              "backup.node_lost",
              "A backup node cannot carry a lost marker.",
            );
          }
        }
      }
    }
  }

  const turns: TurnDocument[] = [];
  if (errors.length < BACKUP_ERROR_LIMIT) {
    if (!Array.isArray(input.turns)) {
      add("turns", "backup.turns", "Turns must be an array.");
    } else {
      for (let index = 0; index < input.turns.length && errors.length < BACKUP_ERROR_LIMIT; index += 1) {
        const rawTurn = input.turns[index];
        const turnValidation = validateTurnDocument(rawTurn, { errorLimit: remainingErrors() });
        if (!turnValidation.ok) {
          pushIssues(prefixIssues(`turns[${index}]`, turnValidation.errors, remainingErrors()));
        } else {
          turns.push(turnValidation.value);
        }
      }
    }
  }

  if (errors.length > 0 || campaign === null || progressDoc === null || envelopeProgress === null) {
    return fail(errors);
  }

  const nodes = progressDoc.nodes;
  if (campaign.seed === null && (nodes.length > 0 || turns.length > 0)) {
    add("campaign.seed", "backup.seed", "A campaign with turns must include a seed.");
  }
  if (nodes.length > 0 && progressDoc.headTurnId === null) {
    add("progress.headTurnId", "backup.head_turn", "A backup with indexed nodes needs a head turn.");
  }
  if (turns.length !== nodes.length) {
    add("turns", "backup.turns_count", "Turns must match indexed progress nodes one for one.");
    return fail(errors);
  }

  const nodesByTurnId = new Map<string, ProgressNode>();
  const nodesByRequestId = new Map<string, ProgressNode>();
  const nodeIndexByTurnId = new Map<string, number>();
  nodes.forEach((node, index) => {
    nodesByTurnId.set(node.turnId, node);
    nodesByRequestId.set(node.requestId, node);
    nodeIndexByTurnId.set(node.turnId, index);
  });
  const turnsByTurnId = new Map<string, TurnDocument>();
  for (const turn of turns) {
    if (!turnsByTurnId.has(turn.id)) turnsByTurnId.set(turn.id, turn);
  }

  // Rule 2: unique Turns, aligned order, campaign id, request id uniqueness is
  // checked by the Progress validator and node/body correspondence below.
  const seenTurnIds = new Set<string>();
  const seenTurnRequestIds = new Set<string>();
  for (let index = 0; index < turns.length && errors.length < BACKUP_ERROR_LIMIT; index += 1) {
    const turn = turns[index]!;
    if (seenTurnIds.has(turn.id)) {
      add(`turns[${index}].id`, "backup.turn_duplicate", "Turn ids must be unique.");
    }
    seenTurnIds.add(turn.id);
    if (seenTurnRequestIds.has(turn.requestId)) {
      add(`turns[${index}].requestId`, "backup.request_duplicate", "Request ids must be unique.");
    }
    seenTurnRequestIds.add(turn.requestId);
    if (turn.id !== nodes[index]?.turnId) {
      add(`turns[${index}].id`, "backup.turn_order", "Turns must be in node order.");
    }
    if (turn.campaignId !== campaign.id) {
      add(`turns[${index}].campaignId`, "backup.turn_campaign", "A Turn must belong to the backup campaign.");
    }
  }

  // Rule 4: tree order and opening roots.
  for (let index = 0; index < nodes.length && errors.length < BACKUP_ERROR_LIMIT; index += 1) {
    const node = nodes[index]!;
    if (node.kind === "opening") {
      if (node.parentId !== null) {
        add(`progress.nodes[${index}].parentId`, "backup.parent_kind", "An opening node must be a root.");
      }
    } else if (node.parentId === null) {
      add(`progress.nodes[${index}].parentId`, "backup.parent_kind", "Only an opening node can be a root.");
    } else {
      const parentIndex = nodeIndexByTurnId.get(node.parentId);
      if (parentIndex !== undefined && parentIndex >= index) {
        add(
          `progress.nodes[${index}].parentId`,
          "backup.parent_order",
          "A parent node must be indexed before its child.",
        );
      }
    }
  }

  // Rule 5: save points must reference indexed turns.
  campaign.savePoints.forEach((savePoint, index) => {
    if (errors.length >= BACKUP_ERROR_LIMIT) return;
    if (!nodesByTurnId.has(savePoint.turnId)) {
      add(
        `campaign.savePoints[${index}].turnId`,
        "backup.save_point_turn",
        "A save point must reference an indexed turn.",
      );
    }
  });

  if (errors.length >= BACKUP_ERROR_LIMIT) return fail(errors);

  const revealedCheckIds = new Set<string>();
  for (let index = 0; index < nodes.length && errors.length < BACKUP_ERROR_LIMIT; index += 1) {
    const node = nodes[index]!;
    const turn = turns[index];
    if (turn === undefined || turn.id !== node.turnId) {
      if (node.revealedCheckId !== null) revealedCheckIds.add(node.revealedCheckId);
      continue;
    }
    const parentNode = node.parentId === null ? null : (nodesByTurnId.get(node.parentId) ?? null);
    const parentTurn = parentNode === null ? null : (turnsByTurnId.get(parentNode.turnId) ?? null);
    const parentSnapshot = parentTurn?.stateAfter ?? null;
    const request = turn.request;
    const regenerated = request.regenerateTargetRequestId !== null;
    const targetNode = regenerated
      ? (nodesByRequestId.get(request.regenerateTargetRequestId as string) ?? null)
      : null;
    const targetTurn = targetNode === null ? null : (turnsByTurnId.get(targetNode.turnId) ?? null);
    const rules = rulesForVersion(turn.rulesVersion) ?? RULES_V1;
    let correctionOnlyCloses: boolean | null = null;

    // Rule 3: node and body correspondence.
    if (!sameCanonical(node, progressNodeFromTurn(turn))) {
      add(`progress.nodes[${index}]`, "backup.node_mismatch", "The progress node does not match its Turn.");
    }
    if (node.versionKey !== turn.stateAfter.rngKey) {
      add(
        `progress.nodes[${index}].versionKey`,
        "backup.version_key",
        "Version key must match the Turn key.",
      );
    }

    // Rule 6: story point progression.
    if (node.kind === "opening") {
      if (node.storyPoint !== 1) {
        add(
          `progress.nodes[${index}].storyPoint`,
          "backup.story_point",
          "An opening must have story point 1.",
        );
      }
    } else if (node.kind === "correction") {
      if (parentNode === null || node.storyPoint !== parentNode.storyPoint) {
        add(
          `progress.nodes[${index}].storyPoint`,
          "backup.story_point",
          "A correction must keep its parent story point.",
        );
      }
    } else if (parentNode === null || node.storyPoint !== parentNode.storyPoint + 1) {
      add(
        `progress.nodes[${index}].storyPoint`,
        "backup.story_point",
        "A model turn story point must be one more than its parent.",
      );
    }

    // Rule 7: rng keys and regeneration targets.
    if (node.kind === "correction") {
      if (parentSnapshot === null || turn.stateAfter.rngKey !== parentSnapshot.rngKey) {
        add(
          `progress.nodes[${index}].versionKey`,
          "backup.rng_key",
          "A correction must keep its parent key.",
        );
      }
    } else if (regenerated) {
      const targetIndex = targetNode === null ? undefined : nodeIndexByTurnId.get(targetNode.turnId);
      if (targetNode === null) {
        add(
          `turns[${index}].request.regenerateTargetRequestId`,
          "backup.regenerate_target",
          "The regenerate target must be indexed.",
        );
      } else if (
        targetNode.turnId === node.turnId ||
        targetNode.kind === "correction" ||
        targetNode.kind !== node.kind ||
        targetNode.parentId !== node.parentId ||
        targetIndex === undefined ||
        targetIndex >= index
      ) {
        add(
          `turns[${index}].request.regenerateTargetRequestId`,
          "backup.regenerate_target",
          "The regenerate target must be an earlier non-correction sibling of the same kind.",
        );
      } else if (turn.stateAfter.rngKey !== targetNode.versionKey) {
        add(
          `progress.nodes[${index}].versionKey`,
          "backup.rng_key",
          "A regenerated turn must keep the target key.",
        );
      }
      if (targetNode !== null) {
        const targetCheckId = targetCheckIdFor(targetNode);
        if (revealedCheckIds.has(targetCheckId)) {
          add(
            `turns[${index}].request.regenerateTargetRequestId`,
            "backup.regenerate_revealed",
            "A regenerated turn cannot target a check that an earlier node revealed.",
          );
        }
        if (targetTurn !== null) {
          if (
            turn.kind !== targetTurn.kind ||
            turn.kind !== targetNode.kind ||
            request.kind !== targetTurn.request.kind
          ) {
            add(
              `turns[${index}].request.kind`,
              "backup.regenerate_kind",
              "A regenerated turn must keep its target turn and request kinds.",
            );
          } else if (
            turn.kind === "act" &&
            (turn.request.kind !== "act" ||
              targetTurn.request.kind !== "act" ||
              !sameCanonical(turn.request.action, targetTurn.request.action))
          ) {
            add(
              `turns[${index}].request.action`,
              "backup.regenerate_action",
              "A regenerated act must keep the target action.",
            );
          }
        }
      }
    }
    // Stored Turn keys are preserved across import remapping, so ordinary and
    // root Turns are not required to derive from their current stored Turn ID.
    // Key syntax, node versionKey equality, copied correction keys, and copied
    // regeneration keys are checked above and below.

    // Rule 8: request identity.
    if (turn.requestHash !== sha256(canonicalJson(request))) {
      add(`turns[${index}].requestHash`, "backup.request_hash", "Request hash must match the request tuple.");
    }
    if (request.kind !== turn.kind) {
      add(`turns[${index}].request.kind`, "backup.request_kind", "Request kind must match the Turn kind.");
    }
    if (node.kind === "opening") {
      if (request.parentRequestId !== null) {
        add(
          `turns[${index}].request.parentRequestId`,
          "backup.parent_request",
          "An opening has no parent request.",
        );
      }
    } else if (parentNode === null || request.parentRequestId !== parentNode.requestId) {
      add(
        `turns[${index}].request.parentRequestId`,
        "backup.parent_request",
        "Parent request must match the parent node request id.",
      );
    }
    if (request.expectedHeadRequestId !== null) {
      if (!nodesByRequestId.has(request.expectedHeadRequestId)) {
        add(
          `turns[${index}].request.expectedHeadRequestId`,
          "backup.request_ref",
          "Expected head request must be indexed.",
        );
      }
    } else if (node.kind !== "opening" || regenerated) {
      add(
        `turns[${index}].request.expectedHeadRequestId`,
        "backup.request_ref",
        "This request requires an expected head request.",
      );
    }

    // Rule 9: corrections copy transparent state unchanged.
    if (node.kind === "correction") {
      if (turn.model !== null || turn.roll !== null || turn.backOff !== null || turn.move !== null) {
        add(
          `turns[${index}]`,
          "backup.correction_shape",
          "A correction carries no model, roll, back off, or move.",
        );
      }
      if (parentTurn === null || parentSnapshot === null) {
        add(`turns[${index}]`, "backup.correction_copied", "A correction needs a parent turn.");
      } else {
        if (!sameCanonical(turn.stateAfter.pendingCheck, parentSnapshot.pendingCheck)) {
          add(
            `turns[${index}].stateAfter.pendingCheck`,
            "backup.correction_copied",
            "A correction must copy the pending check unchanged.",
          );
        }
        if (!sameCanonical(turn.stateAfter.pendingMove, parentSnapshot.pendingMove)) {
          add(
            `turns[${index}].stateAfter.pendingMove`,
            "backup.correction_copied",
            "A correction must copy the pending move unchanged.",
          );
        }
        if (!sameCanonical(pressureMechanics(turn.stateAfter), pressureMechanics(parentSnapshot))) {
          add(
            `turns[${index}].stateAfter.pressures`,
            "backup.correction_copied",
            "A correction must copy pressure clocks unchanged.",
          );
        }
        if (!sameCanonical(turn.stateAfter.carriedEvents, parentSnapshot.carriedEvents)) {
          add(
            `turns[${index}].stateAfter.carriedEvents`,
            "backup.correction_copied",
            "A correction must copy carried events unchanged.",
          );
        }
        if (!isOldestFirstSuffix(turn.stateAfter.causeLog, parentSnapshot.causeLog)) {
          add(
            `turns[${index}].stateAfter.causeLog`,
            "backup.correction_copied",
            "A correction must copy the cause log unchanged.",
          );
        }
        if (turn.request.kind === "correction") {
          const applied = applyCorrection(parentSnapshot, turn.request.edits, { errorLimit: 1 });
          if (!applied.ok) {
            add(
              `turns[${index}].request.edits`,
              "backup.correction_edits",
              "The correction edits are not valid for the parent snapshot.",
            );
          } else {
            correctionOnlyCloses = applied.onlyClosesRecords;
            // Mirror the commit path exactly: apply the edits, fit the snapshot
            // with edited-record protection, then compare the stored snapshot.
            const fitted = fitSnapshotToBudget(
              applied.snapshot,
              snapshotBudgetCharacters(applied.snapshot.rulesVersion),
              recordIdsIn(turn.request.edits),
              { errorLimit: 1 },
            );
            const correctedSnapshot = fitted.ok ? fitted.snapshot : applied.snapshot;
            if (!sameCanonical(turn.stateAfter, correctedSnapshot)) {
              add(
                `turns[${index}].stateAfter`,
                "backup.correction_state",
                "The correction snapshot must match the applied edits.",
              );
            }
          }
        }
      }
    }

    // Rule 10: checks.
    if (node.kind === "act") {
      if (parentSnapshot !== null && parentSnapshot.pendingCheck !== null) {
        add(`turns[${index}].parentId`, "backup.act_pending_check", "An act cannot follow a pending check.");
      }
      if (regenerated && targetTurn !== null) {
        const copied = copiedCheckForTarget(targetTurn);
        const actual = turn.stateAfter.pendingCheck;
        if (copied === null) {
          if (actual !== null) {
            add(
              `turns[${index}].stateAfter.pendingCheck`,
              "backup.copied_check",
              "A regenerated act cannot add a check.",
            );
          }
        } else if (actual === null) {
          add(
            `turns[${index}].stateAfter.pendingCheck`,
            "backup.copied_check",
            "A regenerated act must keep the target check.",
          );
        } else {
          const sameCore =
            actual.id === copied.id &&
            actual.rulesVersion === copied.rulesVersion &&
            actual.storyPoint === copied.storyPoint &&
            sameCanonical(actual.result, copied.result);
          let offerMatches = sameCanonical(actual.offer, copied.offer);
          if (
            !offerMatches &&
            copied.offer.pressureId !== undefined &&
            actual.offer.pressureId === undefined
          ) {
            const { pressureId: _dropped, ...expectedOffer } = copied.offer;
            const linked = turn.stateAfter.pressures.find((entry) => entry.id === copied.offer.pressureId);
            const linkResolves =
              linked === undefined || (linked.status !== "active" && linked.status !== "dormant");
            if (linkResolves && sameCanonical(actual.offer, expectedOffer)) offerMatches = true;
          }
          if (!sameCore || !offerMatches) {
            add(
              `turns[${index}].stateAfter.pendingCheck`,
              "backup.copied_check",
              "A regenerated act must keep the target check.",
            );
          }
        }
      }
      const pending = turn.stateAfter.pendingCheck;
      if (pending !== null) {
        const expectedCheckId = checkIdFor(node.storyPoint, turn.stateAfter.rngKey);
        if (pending.id !== expectedCheckId) {
          add(
            `turns[${index}].stateAfter.pendingCheck.id`,
            "backup.check_id",
            "A pending check id must derive from the story point and key.",
          );
        }
        if (campaign.seed !== null) {
          const result = rollCheck({
            seed: campaign.seed,
            checkId: pending.id,
            offer: pending.offer,
            sha256,
          });
          if (!sameCanonical(result, pending.result)) {
            add(
              `turns[${index}].stateAfter.pendingCheck.result`,
              "backup.check_roll",
              "Stored dice must match the deterministic roll.",
            );
          }
        }
      }
    } else if (node.kind === "roll") {
      const requestCheckId = request.kind === "roll" ? request.checkId : null;
      const parentPending = parentSnapshot?.pendingCheck ?? null;
      if (requestCheckId === null || parentPending === null || parentPending.id !== requestCheckId) {
        add(
          `turns[${index}].request.checkId`,
          "backup.check_parent",
          "A roll must resolve the parent pending check.",
        );
      }
      if (parentPending !== null) {
        const rollResult =
          turn.roll === null ? null : { dice: turn.roll.dice, total: turn.roll.total, band: turn.roll.band };
        if (!sameCanonical(rollResult, parentPending.result)) {
          add(`turns[${index}].roll`, "backup.roll_result", "A roll must reuse the parent stored result.");
        }
        if (!sameCanonical(turn.response.check, parentPending.offer)) {
          add(
            `turns[${index}].response.check`,
            "backup.roll_offer",
            "A roll must reuse the parent check offer.",
          );
        }
      }
      if (requestCheckId === null || node.revealedCheckId !== requestCheckId) {
        add(
          `progress.nodes[${index}].revealedCheckId`,
          "backup.revealed_check",
          "A roll node must reveal its resolved check.",
        );
      }
      if (regenerated && targetTurn !== null) {
        if (!sameCanonical(turn.roll, targetTurn.roll)) {
          add(
            `turns[${index}].roll`,
            "backup.regenerated_result",
            "A regenerated roll must keep the target result.",
          );
        }
        if (!sameCanonical(turn.response.check, targetTurn.response.check)) {
          add(
            `turns[${index}].response.check`,
            "backup.regenerated_result",
            "A regenerated roll must keep the target check.",
          );
        }
      }
    } else if (node.kind === "back_off") {
      const requestCheckId = request.kind === "back_off" ? request.checkId : null;
      const parentPending = parentSnapshot?.pendingCheck ?? null;
      if (requestCheckId === null || parentPending === null || parentPending.id !== requestCheckId) {
        add(
          `turns[${index}].request.checkId`,
          "backup.check_parent",
          "A back off must resolve the parent pending check.",
        );
      }
      if (node.revealedCheckId !== null) {
        add(
          `progress.nodes[${index}].revealedCheckId`,
          "backup.revealed_check",
          "A back off must not reveal a check.",
        );
      }
      if (regenerated && targetTurn !== null && !sameCanonical(turn.backOff, targetTurn.backOff)) {
        add(
          `turns[${index}].backOff`,
          "backup.regenerated_result",
          "A regenerated back off must keep the target result.",
        );
      }
    }

    // Rule 11: world moves and deliveries.
    if (node.kind === "opening") {
      if (turn.stateAfter.pendingMove !== null) {
        add(
          `turns[${index}].stateAfter.pendingMove`,
          "backup.move_delivery",
          "An opening cannot carry a pending move.",
        );
      }
      for (const code of openingMinimumFailureCodes(turn.response.beats, turn.stateAfter)) {
        add(`turns[${index}].stateAfter`, code, "The opening does not establish the minimum playable state.");
      }
    } else if (
      (node.kind === "act" || node.kind === "roll" || node.kind === "back_off") &&
      parentSnapshot !== null
    ) {
      const pending = turn.stateAfter.pendingMove;
      if (pending !== null && pending.deliveries >= rules.moveDeliveriesBeforeOffscreen) {
        add(
          `turns[${index}].stateAfter.pendingMove.deliveries`,
          "backup.move_delivery",
          "Pending move deliveries must stay within the rules bound.",
        );
      }
      if ((!regenerated || targetTurn !== null) && campaign.seed !== null) {
        const expected = computeTurnEffectExpectation({
          turn,
          parentSnapshot,
          regenerated,
          targetTurn,
          seed: campaign.seed,
          sha256,
          rules,
        });
        if (!expected.ok) {
          add(`turns[${index}].move`, expected.code, expected.message);
        } else {
          compareTurnEffectExpectation({
            index,
            turn,
            parentSnapshot,
            expectedMove: expected.expectedMove,
            state: expected.state,
            delivered: expected.delivered,
            rules,
            add,
          });
        }
      }
    }

    // Opening code-owned world state and inherited pressure mechanics.
    if (node.kind === "opening") {
      const snapshot = turn.stateAfter;
      if (snapshot.causeLog.length !== 0 || snapshot.carriedEvents.length !== 0) {
        add(
          `turns[${index}].stateAfter`,
          "backup.opening_state",
          "An opening starts with no cause log and no carried events.",
        );
      }
      for (let pressureIndex = 0; pressureIndex < snapshot.pressures.length; pressureIndex += 1) {
        const pressure = snapshot.pressures[pressureIndex]!;
        const cadence = pressureCadenceForVersion(turn.rulesVersion, pressureIndex);
        if (
          cadence === null ||
          pressure.status !== "active" ||
          pressure.cadence !== cadence ||
          pressure.clock.segments !== rules.clockSegments ||
          pressure.clock.filled !== 0 ||
          pressure.lastMoveStoryPoint !== 1 ||
          pressure.nudgedStoryPoint !== null
        ) {
          add(
            `turns[${index}].stateAfter.pressures`,
            "backup.opening_state",
            "An opening pressure must keep its initial active status, clock, cadence, move point, and nudge.",
          );
          break;
        }
      }
    } else if (
      (node.kind === "act" || node.kind === "roll" || node.kind === "back_off") &&
      parentSnapshot !== null
    ) {
      const parentPressures = new Map(parentSnapshot.pressures.map((pressure) => [pressure.id, pressure]));
      for (const pressure of turn.stateAfter.pressures) {
        const parentPressure = parentPressures.get(pressure.id);
        if (parentPressure === undefined) continue;
        if (
          pressure.cadence !== parentPressure.cadence ||
          (pressure.nudgedStoryPoint !== parentPressure.nudgedStoryPoint &&
            pressure.nudgedStoryPoint !== turn.storyPoint)
        ) {
          add(
            `turns[${index}].stateAfter.pressures`,
            "backup.pressure_state",
            "A model turn must keep inherited pressure cadence and only nudge at this turn.",
          );
          break;
        }
      }
    }

    // Rule 12: stored budgets. Schema, caps, and normal Turn budgets were
    // checked by the Turn and snapshot validators. Corrections can use the
    // closing exception, so their budget rule is checked here.
    if (node.kind === "correction") {
      const onlyClosesRecords =
        correctionOnlyCloses ??
        (turn.request.kind === "correction" ? correctionOnlyClosesRecords(turn.request.edits) : false);
      const budget = checkCorrectionCommitBudget({
        turn,
        snapshot: turn.stateAfter,
        parentSnapshot,
        onlyClosesRecords,
        rulesVersion: turn.rulesVersion,
      });
      if (!budget.ok) {
        add(
          `turns[${index}]`,
          budget.code === "snapshot_over_budget"
            ? "snapshot.too_large"
            : budget.code === "turn_over_budget"
              ? "turn.too_large"
              : "turn.serialization",
          "The correction exceeds the document budget.",
        );
      }
    } else {
      const budget = checkTurnDocumentBudget(turn, turn.rulesVersion);
      if (!budget.ok) {
        add(
          `turns[${index}]`,
          budget.code === "turn_over_budget" ? "turn.too_large" : "turn.serialization",
          "The turn exceeds the document budget.",
        );
      }
    }
    if (node.revealedCheckId !== null) revealedCheckIds.add(node.revealedCheckId);
  }

  if (errors.length > 0) return fail(errors);
  return {
    ok: true,
    value: {
      format: BACKUP_FORMAT,
      formatVersion: input.formatVersion as BackupFormatVersion,
      exportedAt: input.exportedAt as string,
      campaign,
      progress: envelopeProgress,
      turns,
    },
  };
}

export function remapBackup(value: BackupEnvelope, options: RemapBackupOptions): RemappedBackup {
  if (!isValidCampaignId(options.newCampaignId)) {
    throw new Error("The new campaign id is not valid.");
  }
  if (typeof options.newTurnId !== "function") {
    throw new Error("A turn id generator is required.");
  }
  let seed: string;
  if (value.campaign.seed !== null) {
    if (!isValidCampaignSeed(value.campaign.seed)) {
      throw new Error("The backup campaign seed is not valid.");
    }
    seed = value.campaign.seed;
  } else if (isValidCampaignSeed(options.seed)) {
    seed = options.seed;
  } else {
    throw new Error("A seed is required for an empty draft backup.");
  }

  const turnIdMap = new Map<string, string>();
  const usedTurnIds = new Set<string>();
  for (const node of value.progress.nodes) {
    if (turnIdMap.has(node.turnId)) throw new Error("A node turn id is repeated.");
    const newId = options.newTurnId();
    if (!isValidTurnId(newId)) throw new Error("The new turn id is not valid.");
    if (usedTurnIds.has(newId)) throw new Error("A generated turn id is repeated.");
    usedTurnIds.add(newId);
    turnIdMap.set(node.turnId, newId);
  }
  const mapTurnId = (turnId: string | null): string | null => {
    if (turnId === null) return null;
    const mapped = turnIdMap.get(turnId);
    if (mapped === undefined) throw new Error("A referenced turn id is not indexed.");
    return mapped;
  };

  const savePoints: CampaignSavePoint[] = value.campaign.savePoints.map((savePoint) => ({
    ...cloneValue(savePoint),
    turnId: mapTurnId(savePoint.turnId) as string,
  }));
  const campaign: Campaign = {
    ...cloneValue(value.campaign),
    id: options.newCampaignId,
    narratorConnectionId: null,
    recordsConnectionId: null,
    seed,
    lifecycle: "importing",
    savePoints,
    updatedAt: options.now,
  };

  const turns: TurnDocument[] = value.turns.map((turn) => {
    const mappedId = turnIdMap.get(turn.id);
    if (mappedId === undefined) throw new Error("A Turn is not indexed in progress.");
    const remapped = cloneValue(turn);
    remapped.id = mappedId;
    remapped.campaignId = options.newCampaignId;
    remapped.parentId = mapTurnId(turn.parentId);
    return remapped;
  });

  let progress: Progress | null = null;
  if (value.progress.nodes.length > 0) {
    progress = {
      schemaVersion: PROGRESS_SCHEMA_VERSION,
      campaignId: options.newCampaignId,
      headTurnId: mapTurnId(value.progress.headTurnId),
      nodes: value.progress.nodes.map((node) => {
        const mappedId = turnIdMap.get(node.turnId);
        if (mappedId === undefined) throw new Error("A node turn id is not indexed.");
        return {
          ...cloneValue(node),
          turnId: mappedId,
          parentId: mapTurnId(node.parentId),
        };
      }),
      inflight: null,
      interrupted: [],
      turnLost: null,
    };
  }

  return { campaign, progress, turns };
}
