import {
  checkCorrectionCommitBudget,
  checkTurnDocumentBudget,
  removedResolvedPressureIds,
} from "./budget.ts";
import type { TurnAnnotation } from "./annotations.ts";
import {
  isValidCampaignId,
  isValidCampaignSeed,
  readCampaign,
  type Campaign,
  type CampaignSavePoint,
} from "./campaign.ts";
import { canonicalJson } from "./canonical.ts";
import {
  campaignArtFilePath,
  cloneCampaignArt,
  cloneNpcLinks,
  cloneOwnerRef,
  emptyCampaignArt,
  isValidOwnerRef,
} from "./art.ts";
import { PLAYER_REF } from "./limits.ts";
import { isInstantOffer, type CheckSha256 } from "./check.ts";
import { applyCorrection, correctionOnlyClosesRecords } from "./correction.ts";
import { targetCheckIdFor } from "./history.ts";
import { isValidTurnId } from "./ids.ts";
import { isPlainObject, issue, pushValidationIssues, unknownKeys, type ValidationIssue } from "./issues.ts";
import { PLAN_OUTPUT_EXHAUSTED_FAILURE_CODE } from "./plan.ts";
import {
  PROGRESS_SCHEMA_VERSION,
  progressNodeFromTurn,
  validateProgressDocument,
  cloneProgressLines,
  type Progress,
  type ProgressLine,
  type ProgressNode,
} from "./progress.ts";
import { RULES } from "./rules.ts";
import { SAVE_VERSION } from "./save-version.ts";
import { scanQuoteSpans, speakerRowsCoverSpans } from "./speaker-labels.ts";
import { validateTurnDocument, type TurnDocument } from "./turn.ts";
import { storyEnded, type WorldSnapshot } from "./world.ts";

export const BACKUP_FORMAT = "tavola-campaign-backup" as const;
export const BACKUP_FORMAT_VERSION = SAVE_VERSION;
export const BACKUP_FORMAT_VERSIONS = [SAVE_VERSION] as const;
export type BackupFormatVersion = (typeof BACKUP_FORMAT_VERSIONS)[number];
export const BACKUP_MAX_BYTES = 128 * 1024 * 1024;
// Story + art ZIP backups: the compressed upload cap (route body limit) and the
// total uncompressed cap across every ZIP entry. Per-entry caps are
// BACKUP_MAX_BYTES for campaign.json and ART_IMAGE_MAX_BYTES for art files.
export const BACKUP_ZIP_TOTAL_MAX_BYTES = 256 * 1024 * 1024;
export const BACKUP_ZIP_BODY_MAX_BYTES = BACKUP_ZIP_TOTAL_MAX_BYTES + 1024 * 1024;
export const BACKUP_ERROR_LIMIT = 20;
export const BACKUP_LOST_TURN_IDS_MAX = 64;

export interface BackupProgress {
  schemaVersion: typeof PROGRESS_SCHEMA_VERSION;
  headTurnId: string | null;
  nodes: ProgressNode[];
  turnAnnotations: TurnAnnotation[];
  lines: ProgressLine[];
  activeLineId: string | null;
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
  /**
   * Story + art ZIP exports declare the generated art assets and assignments in
   * the envelope (the ZIP manifest) and carry their files beside it. Story-only
   * JSON exports leave this off and strip art, so no generated-art reference
   * dangles after import.
   */
  includeArt?: boolean;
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
const PROGRESS_ENVELOPE_KEYS = [
  "schemaVersion",
  "headTurnId",
  "nodes",
  "turnAnnotations",
  "lines",
  "activeLineId",
] as const;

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
  campaign.planConnectionId = null;
  campaign.speakerConnectionId = null;
  campaign.imageConnectionId = null;
  campaign.lifecycle = "ready";
  // Owner links and art direction travel with the story; links only name NPCs
  // present in exported Turns. Story-only JSON excludes generated art assets
  // and assignments (and their files); the ZIP export carries those separately.
  const exportedNpcIds = new Set<string>();
  for (const turn of input.turns) {
    for (const npc of turn.stateAfter.npcs) exportedNpcIds.add(npc.id);
  }
  const keptLinks: typeof campaign.npcLinks = {};
  for (const npcId of Object.keys(campaign.npcLinks).sort()) {
    const owner = campaign.npcLinks[npcId];
    if (exportedNpcIds.has(npcId) && isValidOwnerRef(owner)) keptLinks[npcId] = cloneOwnerRef(owner);
  }
  campaign.npcLinks = keptLinks;
  campaign.playerOwner = campaign.playerOwner ? cloneOwnerRef(campaign.playerOwner) : null;
  campaign.art = input.includeArt === true ? cloneCampaignArt(campaign.art) : emptyCampaignArt();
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
      turnAnnotations: input.progress === null ? [] : cloneValue(input.progress.turnAnnotations),
      lines: input.progress === null ? [] : cloneProgressLines(input.progress.lines),
      activeLineId: input.progress === null ? null : input.progress.activeLineId,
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

function isOldestFirstSuffix(stored: readonly unknown[], expected: readonly unknown[]): boolean {
  if (stored.length > expected.length) return false;
  return sameCanonical(stored, expected.slice(expected.length - stored.length));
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
        if (campaign.planConnectionId !== null) {
          add(
            "campaign.planConnectionId",
            "backup.connection_id",
            "A backup campaign cannot include a Planning connection id.",
          );
        }
        if (campaign.speakerConnectionId !== null) {
          add(
            "campaign.speakerConnectionId",
            "backup.connection_id",
            "A backup campaign cannot include a Speaker labels connection id.",
          );
        }
        if (campaign.imageConnectionId !== null) {
          add(
            "campaign.imageConnectionId",
            "backup.connection_id",
            "A backup campaign cannot include an Image generation connection id.",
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
            turnAnnotations: rawProgress.turnAnnotations,
            lines: rawProgress.lines,
            activeLineId: rawProgress.activeLineId,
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
            turnAnnotations: progressDoc.turnAnnotations,
            lines: cloneProgressLines(progressDoc.lines),
            activeLineId: progressDoc.activeLineId,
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
  const validatedTurnsById = new Map<string, TurnDocument>();
  if (errors.length < BACKUP_ERROR_LIMIT) {
    if (!Array.isArray(input.turns)) {
      add("turns", "backup.turns", "Turns must be an array.");
    } else {
      for (let index = 0; index < input.turns.length && errors.length < BACKUP_ERROR_LIMIT; index += 1) {
        const rawTurn = input.turns[index];
        const rawParentId =
          isPlainObject(rawTurn) && typeof rawTurn.parentId === "string" ? rawTurn.parentId : null;
        const parentSnapshot =
          rawParentId === null ? null : (validatedTurnsById.get(rawParentId)?.stateAfter ?? null);
        const turnValidation = validateTurnDocument(rawTurn, {
          errorLimit: remainingErrors(),
          ...(parentSnapshot !== null ? { parentSnapshot } : {}),
        });
        if (!turnValidation.ok) {
          pushIssues(prefixIssues(`turns[${index}]`, turnValidation.errors, remainingErrors()));
        } else {
          turns.push(turnValidation.value);
          validatedTurnsById.set(turnValidation.value.id, turnValidation.value);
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
  const hasOpening =
    nodes.some((node) => node.kind === "opening") || turns.some((turn) => turn.kind === "opening");
  if (hasOpening && campaign.openingPlan.trim().length === 0) {
    add(
      "campaign.openingPlan",
      "backup.pitch_required",
      "A campaign with an opening needs a non-empty Story pitch.",
    );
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

  // Rule 5: save points and chapter save point skips must reference indexed turns.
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
  campaign.chapterSavePointSkips.forEach((turnId, index) => {
    if (errors.length >= BACKUP_ERROR_LIMIT) return;
    if (!nodesByTurnId.has(turnId)) {
      add(
        `campaign.chapterSavePointSkips[${index}]`,
        "backup.chapter_save_point_skip_turn",
        "A chapter save point skip must reference an indexed turn.",
      );
    }
  });

  // Rule 5b: every annotation must reference an indexed turn. This check runs
  // here, not in the shared Progress validator, so an orphan annotation in an
  // otherwise valid backup fails with this issue code instead of a generic
  // progress error.
  progressDoc.turnAnnotations.forEach((annotation, index) => {
    if (errors.length >= BACKUP_ERROR_LIMIT) return;
    if (!nodesByTurnId.has(annotation.turnId)) {
      add(
        `progress.turnAnnotations[${index}].turnId`,
        "backup.annotation_turn",
        "An annotation must reference an indexed turn.",
      );
    }
  });

  // Rule 5c: ready speaker rows must match the Turn's current quote scan and
  // name only NPCs that exist in that Turn's stateAfter. The shared Progress
  // validator cannot check this because it never sees Turn bodies, so the
  // cross-check runs here where every indexed Turn is available. A mismatch
  // fails the import with this bounded issue; the export self-check runs the
  // same rule on live data, which the live write path already enforces.
  progressDoc.turnAnnotations.forEach((annotation, index) => {
    if (errors.length >= BACKUP_ERROR_LIMIT) return;
    const speaker = annotation.speaker;
    if (speaker === undefined || speaker.status !== "ready") return;
    const turn = turnsByTurnId.get(annotation.turnId);
    if (turn === undefined) return; // Rule 5b already reported the orphan.
    const scan = scanQuoteSpans(turn.response.prose);
    const covers = scan.ok && speakerRowsCoverSpans(speaker.quotes, scan.spans.length);
    const npcIds = new Set(turn.stateAfter.npcs.map((npc) => npc.id));
    const npcsValid = speaker.quotes.every(
      (row) => !row.speaker.startsWith("npc:") || npcIds.has(row.speaker),
    );
    if (!covers || !npcsValid) {
      add(
        `progress.turnAnnotations[${index}].speaker`,
        "backup.annotation_speaker",
        "Ready speaker labels must match the Turn's quotes and people.",
      );
    }
  });

  // Rule 5d: NPC links, art source turns, and art assignment turns and people
  // must reference NPCs and indexed Turns that exist inside this backup.
  const indexedNpcIds = new Set<string>();
  for (const node of nodes) {
    const turn = turnsByTurnId.get(node.turnId);
    if (!turn) continue;
    for (const npc of turn.stateAfter.npcs) indexedNpcIds.add(npc.id);
  }
  for (const npcId of Object.keys(campaign.npcLinks)) {
    if (errors.length >= BACKUP_ERROR_LIMIT) break;
    if (!indexedNpcIds.has(npcId)) {
      add("campaign.npcLinks", "backup.npc_link", "A linked NPC must appear in the backup turns.");
    }
  }
  campaign.art.assets.forEach((asset) => {
    if (errors.length >= BACKUP_ERROR_LIMIT) return;
    if (asset.sourceTurnId !== null && !nodesByTurnId.has(asset.sourceTurnId)) {
      add("campaign.art", "backup.art_source_turn", "An art source turn must be indexed.");
    }
  });
  campaign.art.assignments.forEach((assignment) => {
    if (errors.length >= BACKUP_ERROR_LIMIT) return;
    if (!nodesByTurnId.has(assignment.atTurnId)) {
      add("campaign.art", "backup.art_assignment_turn", "An art assignment turn must be indexed.");
      return;
    }
    if (
      assignment.target.kind === "person" &&
      assignment.target.id !== PLAYER_REF &&
      !indexedNpcIds.has(assignment.target.id)
    ) {
      add(
        "campaign.art",
        "backup.art_assignment_person",
        "An art portrait target must appear in the backup turns.",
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
          if (
            turn.kind === "act" &&
            turn.stateAfter.plan.planOutputExhaustedAct !== targetTurn.stateAfter.plan.planOutputExhaustedAct
          ) {
            add(
              `turns[${index}].stateAfter.plan.planOutputExhaustedAct`,
              "backup.regenerate_plan_marker",
              "A regenerated act must keep the target Plan output-exhaustion marker.",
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

    // Rule 8b: historical thread operations and Plan state stay local to
    // each Turn's own parent and stateAfter, never the current head.
    if (parentSnapshot !== null && turn.stateAfter.counters.thread < parentSnapshot.counters.thread) {
      add(
        `turns[${index}].stateAfter.counters.thread`,
        "backup.thread_counter",
        "The thread counter must not decrease.",
      );
    }
    if (turn.push !== null) {
      if (parentSnapshot !== null && !parentSnapshot.plan.threads.some((t) => t.id === turn.push?.threadId)) {
        // A successful pre-Decision Replan may add a thread this Turn and the
        // push may select it. Accept a thread created between the two counters.
        const numeric = Number(turn.push.threadId.slice("thread:".length));
        const createdThisTurn =
          Number.isInteger(numeric) &&
          numeric > parentSnapshot.counters.thread &&
          numeric <= turn.stateAfter.counters.thread;
        if (!createdThisTurn) {
          add(
            `turns[${index}].push.threadId`,
            "backup.push_thread",
            "A pushed thread must be live in the parent plan or created this Turn.",
          );
        }
      }
    }
    if (node.kind === "opening" && turn.stateAfter.plan.lastReplanAttemptStoryPoint !== null) {
      add(
        `turns[${index}].stateAfter.plan.lastReplanAttemptStoryPoint`,
        "backup.plan_failure",
        "An opening plan has no failed Replan timestamp.",
      );
    }
    if (turn.planCall?.status === "replanned" && turn.stateAfter.plan.lastReplanAttemptStoryPoint !== null) {
      add(
        `turns[${index}].stateAfter.plan.lastReplanAttemptStoryPoint`,
        "backup.plan_failure",
        "A successful Replan clears the failure timestamp.",
      );
    }
    if (
      (turn.planCall?.status === "created" || turn.planCall?.status === "replanned") &&
      turn.stateAfter.plan.planOutputExhaustedAct !== null
    ) {
      add(
        `turns[${index}].stateAfter.plan.planOutputExhaustedAct`,
        "backup.plan_failure",
        "A successful Plan call clears the output exhaustion marker.",
      );
    }
    if (
      turn.planCall?.status === "failed" &&
      turn.planCall.failureCode === PLAN_OUTPUT_EXHAUSTED_FAILURE_CODE &&
      turn.stateAfter.plan.planOutputExhaustedAct !== turn.stateAfter.plan.actCount
    ) {
      add(
        `turns[${index}].stateAfter.plan.planOutputExhaustedAct`,
        "backup.plan_failure",
        "A Plan failure with no usable text stamps this Turn's act count.",
      );
    }
    if (turn.planCall?.status === "failed") {
      const promotedChapter =
        turn.planCall.trigger === "chapter" && turn.chapterReplanCopy?.mode === "promote";
      const failureStampCleared = promotedChapter || turn.chapterEnd !== null;
      if (failureStampCleared) {
        if (turn.stateAfter.plan.lastReplanAttemptStoryPoint !== null) {
          add(
            `turns[${index}].stateAfter.plan.lastReplanAttemptStoryPoint`,
            "backup.plan_failure",
            "A promoted chapter Replan or a chapter end clears the failure timestamp.",
          );
        }
      } else if (turn.stateAfter.plan.lastReplanAttemptStoryPoint !== turn.storyPoint) {
        add(
          `turns[${index}].stateAfter.plan.lastReplanAttemptStoryPoint`,
          "backup.plan_failure",
          "A failed Replan stamps this Turn's story point.",
        );
      }
    }
    if (node.kind !== "correction" && parentSnapshot !== null) {
      const parentChapter = parentSnapshot.plan.chapter;
      const parentStoryPlan = parentSnapshot.plan;
      if (turn.chapterEnd !== null) {
        if (turn.chapterEnd !== parentChapter || turn.stateAfter.plan.chapter !== parentChapter + 1) {
          add(
            `turns[${index}].chapterEnd`,
            "backup.chapter_end",
            "A chapter end must match the parent chapter and increment it once.",
          );
        }
        if (
          turn.stateAfter.plan.story !== parentStoryPlan.story ||
          turn.stateAfter.plan.storyStartChapter !== parentStoryPlan.storyStartChapter ||
          turn.stateAfter.plan.storyChapters !== parentStoryPlan.storyChapters
        ) {
          add(
            `turns[${index}].stateAfter.plan`,
            "backup.story_counters",
            "A chapter end keeps the story counters.",
          );
        }
        if (turn.chapterCard !== null) {
          const expectedStoryChapter = turn.chapterEnd - parentStoryPlan.storyStartChapter + 1;
          if (
            turn.chapterCard.story !== parentStoryPlan.story ||
            turn.chapterCard.storyChapter !== expectedStoryChapter ||
            turn.chapterCard.storyEnd !== expectedStoryChapter >= parentStoryPlan.storyChapters
          ) {
            add(
              `turns[${index}].chapterCard`,
              "backup.chapter_card",
              "A chapter card must match the chapter-end story counters.",
            );
          }
          if (
            turn.direction?.kind === "world_resolves" &&
            turn.chapterCard.choice !== null &&
            (parentStoryPlan.mainVacant || parentStoryPlan.threads[0]?.id !== turn.direction.threadId)
          ) {
            add(
              `turns[${index}].chapterCard`,
              "backup.chapter_card",
              "A world_resolves chapter choice must close the parent main thread.",
            );
          }
        }
      } else if (turn.stateAfter.plan.chapter !== parentChapter) {
        add(
          `turns[${index}].chapterEnd`,
          "backup.chapter_end",
          "Only a chapter end Turn increments the chapter.",
        );
      }
      if (turn.chapterReplanCopy?.mode === "story") {
        if (
          turn.stateAfter.plan.story !== parentStoryPlan.story + 1 ||
          turn.stateAfter.plan.storyStartChapter !== parentChapter ||
          turn.stateAfter.plan.mainVacant
        ) {
          add(
            `turns[${index}].stateAfter.plan`,
            "backup.story_counters",
            "A story copy starts the next story in the current chapter with a live main.",
          );
        }
      }
      if (turn.planCall?.trigger === "story") {
        if (!storyEnded(parentStoryPlan)) {
          add(
            `turns[${index}].planCall.trigger`,
            "backup.story_trigger",
            "A story plan call needs an ended story in the parent plan.",
          );
        }
        if (turn.chapterReplanCopy?.mode === "story") {
          // Counters are checked above.
        } else if (turn.chapterReplanCopy?.mode === "failed") {
          if (
            turn.stateAfter.plan.story !== parentStoryPlan.story ||
            turn.stateAfter.plan.storyStartChapter !== parentStoryPlan.storyStartChapter ||
            turn.stateAfter.plan.storyChapters !== parentStoryPlan.storyChapters ||
            turn.stateAfter.plan.mainVacant !== parentStoryPlan.mainVacant ||
            !sameCanonical(turn.chapterReplanCopy.plan.threads, parentStoryPlan.threads) ||
            turn.chapterReplanCopy.closedIds.length !== 0
          ) {
            add(
              `turns[${index}].stateAfter.plan`,
              "backup.story_counters",
              "A failed Story Plan keeps the ended story counters, main state, and copied parent threads.",
            );
          }
        } else {
          add(
            `turns[${index}].chapterReplanCopy.mode`,
            "backup.story_copy",
            "A story plan call needs a story or failed copy.",
          );
        }
      } else if (turn.chapterReplanCopy?.mode === "story" && !regenerated) {
        add(
          `turns[${index}].chapterReplanCopy.mode`,
          "backup.story_copy",
          "A story copy needs a story plan call.",
        );
      }
    }
    if (parentSnapshot !== null) {
      const parentPendingChapterEnd = parentSnapshot.plan.pendingChapterEnd;
      if (parentPendingChapterEnd !== null && turn.planCall !== null) {
        add(
          `turns[${index}].planCall`,
          "backup.plan_pending_end",
          "No Replan runs while a chapter end is pending.",
        );
      }
      if (turn.chapterEnd !== null && turn.stateAfter.plan.pendingChapterEnd !== null) {
        add(
          `turns[${index}].stateAfter.plan.pendingChapterEnd`,
          "backup.pending_chapter_end",
          "A chapter end clears the pending chapter end.",
        );
      }
      if (node.kind !== "correction" && !parentSnapshot.plan.mainVacant) {
        const closedParentMain = parentSnapshot.plan.threads[0]?.id ?? null;
        if (
          closedParentMain !== null &&
          turn.stateAfter.plan.mainVacant &&
          turn.operations.threads.closed.includes(closedParentMain) &&
          turn.chapterEnd === null &&
          turn.stateAfter.plan.pendingChapterEnd !== closedParentMain
        ) {
          add(
            `turns[${index}].stateAfter.plan.pendingChapterEnd`,
            "backup.pending_chapter_end",
            "A closed main thread needs a pending chapter end or a chapter end.",
          );
        }
      }
    }
    const threadOps = turn.operations.threads;
    const afterPlanThreadIds = new Set(turn.stateAfter.plan.threads.map((thread) => thread.id));
    if (node.kind === "opening") {
      if (threadOps.closed.length > 0) {
        add(
          `turns[${index}].operations.threads.closed`,
          "backup.thread_operation",
          "An opening has no thread closures.",
        );
      }
    } else if (node.kind === "correction") {
      if (threadOps.advanced.length > 0 || threadOps.closed.length > 0) {
        add(
          `turns[${index}].operations.threads`,
          "backup.thread_operation",
          "A correction has no thread operations.",
        );
      }
    } else {
      const parentThreadIds = new Set(parentSnapshot?.plan?.threads?.map((thread) => thread.id) ?? []);
      const parentThreadCounter = parentSnapshot?.counters?.thread ?? 0;
      for (const closedId of threadOps.closed) {
        if (afterPlanThreadIds.has(closedId)) {
          add(
            `turns[${index}].operations.threads.closed`,
            "backup.thread_closed",
            "A closed thread must be absent from the state after the Turn.",
          );
        }
        if (!parentThreadIds.has(closedId)) {
          const numeric = Number(closedId.slice("thread:".length));
          const createdThisTurn =
            Number.isInteger(numeric) &&
            numeric > parentThreadCounter &&
            numeric <= turn.stateAfter.counters.thread;
          if (!createdThisTurn) {
            add(
              `turns[${index}].operations.threads.closed`,
              "backup.thread_closed",
              "A closed thread must be live in the parent plan or created this Turn.",
            );
          }
        }
      }
    }
    for (const advancedId of threadOps.advanced) {
      if (!afterPlanThreadIds.has(advancedId)) {
        add(
          `turns[${index}].operations.threads.advanced`,
          "backup.thread_advanced",
          "A surviving advanced thread must be present after the Turn.",
        );
      }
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
        const removedPressureIds =
          turn.chapterReplanCopy?.mode === "story"
            ? removedResolvedPressureIds(parentSnapshot, turn.stateAfter)
            : new Set<string>();
        const expectedCauseLog =
          removedPressureIds.size > 0
            ? parentSnapshot.causeLog.filter((entry) => !removedPressureIds.has(entry.pressureId))
            : parentSnapshot.causeLog;
        if (!isOldestFirstSuffix(turn.stateAfter.causeLog, expectedCauseLog)) {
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
          }
        }
      }
    }

    // Rule 10: checks.
    if (node.kind === "act") {
      if (parentSnapshot !== null && parentSnapshot.pendingCheck !== null) {
        add(`turns[${index}].parentId`, "backup.act_pending_check", "An act cannot follow a pending check.");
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
      if (
        parentPending !== null &&
        (isInstantOffer(parentPending.offer) ||
          (turn.response.check !== undefined && !sameCanonical(turn.response.check, parentPending.offer)))
      ) {
        add(
          `turns[${index}].response.check`,
          "backup.check_offer_mismatch",
          "A roll must use the parent's paused base-tier check offer.",
        );
      }
      if (requestCheckId === null || node.revealedCheckId !== requestCheckId) {
        add(
          `progress.nodes[${index}].revealedCheckId`,
          "backup.revealed_check",
          "A roll node must reveal its resolved check.",
        );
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
      } else if (parentPending.offer.backOff === "none") {
        add(
          `turns[${index}].request.checkId`,
          "backup.back_off_not_allowed",
          "A back off cannot follow a check that does not allow it.",
        );
      } else if (
        isInstantOffer(parentPending.offer) ||
        (turn.response.check !== undefined && !sameCanonical(turn.response.check, parentPending.offer))
      ) {
        add(
          `turns[${index}].response.check`,
          "backup.check_offer_mismatch",
          "A back off must resolve the parent's paused base-tier check offer.",
        );
      }
      if (node.revealedCheckId !== null) {
        add(
          `progress.nodes[${index}].revealedCheckId`,
          "backup.revealed_check",
          "A back off must not reveal a check.",
        );
      }
    }

    // Rule 11: world move bounds.
    if (node.kind === "opening") {
      if (turn.stateAfter.pendingMove !== null) {
        add(
          `turns[${index}].stateAfter.pendingMove`,
          "backup.move_delivery",
          "An opening cannot carry a pending move.",
        );
      }
    } else if (
      (node.kind === "act" || node.kind === "roll" || node.kind === "back_off") &&
      parentSnapshot !== null
    ) {
      const pending = turn.stateAfter.pendingMove;
      if (pending !== null && pending.deliveries >= RULES.moveDeliveriesBeforeOffscreen) {
        add(
          `turns[${index}].stateAfter.pendingMove.deliveries`,
          "backup.move_delivery",
          "Pending move deliveries must stay within the rules bound.",
        );
      }
      if (
        node.kind === "act" &&
        turn.move === null &&
        pending !== null &&
        (parentSnapshot.pendingMove === null || !sameCanonical(pending, parentSnapshot.pendingMove))
      ) {
        add(
          `turns[${index}].stateAfter.pendingMove`,
          "backup.move_delivery",
          "A held act must carry the parent pending move unchanged.",
        );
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
  const importedNpcIds = new Set<string>();
  for (const turn of value.turns) {
    for (const npc of turn.stateAfter.npcs) importedNpcIds.add(npc.id);
  }
  const remappedLinks: Record<string, { kind: "character" | "persona"; id: string }> = {};
  for (const npcId of Object.keys(value.campaign.npcLinks).sort()) {
    if (!importedNpcIds.has(npcId)) continue;
    const owner = value.campaign.npcLinks[npcId];
    if (owner) remappedLinks[npcId] = cloneOwnerRef(owner);
  }
  const remappedArt = {
    assets: value.campaign.art.assets.map((asset) => ({
      ...cloneValue(asset),
      path: campaignArtFilePath(options.newCampaignId, asset.id, asset.mime),
      sourceTurnId: asset.sourceTurnId === null ? null : mapTurnId(asset.sourceTurnId),
    })),
    assignments: value.campaign.art.assignments.map((assignment) => ({
      assetId: assignment.assetId,
      target: cloneValue(assignment.target),
      atTurnId: mapTurnId(assignment.atTurnId) as string,
    })),
  };
  const campaign: Campaign = {
    ...cloneValue(value.campaign),
    id: options.newCampaignId,
    narratorConnectionId: null,
    recordsConnectionId: null,
    planConnectionId: null,
    speakerConnectionId: null,
    imageConnectionId: null,
    npcLinks: cloneNpcLinks(remappedLinks),
    art: remappedArt,
    seed,
    lifecycle: "importing",
    savePoints,
    chapterSavePointSkips: value.campaign.chapterSavePointSkips.map((turnId) => mapTurnId(turnId) as string),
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
      turnAnnotations: value.progress.turnAnnotations.map((annotation) => ({
        turnId: mapTurnId(annotation.turnId) as string,
        ...(annotation.feedback !== undefined ? { feedback: cloneValue(annotation.feedback) } : {}),
        ...(annotation.speaker !== undefined ? { speaker: cloneValue(annotation.speaker) } : {}),
        ...(annotation.bookmark !== undefined ? { bookmark: cloneValue(annotation.bookmark) } : {}),
      })),
      lines: value.progress.lines.map((line) => ({
        id: line.id,
        name: line.name,
        forkTurnId: mapTurnId(line.forkTurnId) as string,
        tipTurnId: mapTurnId(line.tipTurnId) as string,
      })),
      activeLineId: value.progress.activeLineId,
    };
  }

  return { campaign, progress, turns };
}
