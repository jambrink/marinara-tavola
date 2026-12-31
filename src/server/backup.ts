import { ROUTE_ERROR_CODES } from "../core/codes.ts";
import {
  BACKUP_ERROR_LIMIT,
  BACKUP_FORMAT,
  BACKUP_FORMAT_VERSION,
  BACKUP_LOST_TURN_IDS_MAX,
  BACKUP_MAX_BYTES,
  BACKUP_ZIP_BODY_MAX_BYTES,
  BACKUP_ZIP_TOTAL_MAX_BYTES,
  buildBackupEnvelope,
  remapBackup,
  validateBackupEnvelope,
  type BackupEnvelope,
} from "../core/backup.ts";
import {
  CAMPAIGN_ID_PREFIX,
  campaignView,
  isValidCampaignId,
  validateCampaignDocument,
  type Campaign,
} from "../core/campaign.ts";
import { TURN_ID_PREFIX } from "../core/ids.ts";
import { isPlainObject } from "../core/issues.ts";
import { DEFAULT_TAVOLA_SETTINGS } from "../core/settings.ts";
import { emptyArtAuto } from "../core/art-auto.ts";
import type { CheckSha256 } from "../core/check.ts";
import type { Progress } from "../core/progress.ts";
import { readTurn, type TurnDocument } from "../core/turn.ts";
import { ART_IMAGE_MAX_BYTES, artMimeExtension, knownNpcIdsIn } from "../core/art.ts";
import type {
  CapabilityDocumentRecord,
  CapabilityPackageFiles,
  CapabilityRuntimeLogger,
} from "./host-types.ts";
import { removeCampaignArtFiles } from "./art.ts";
import { readArtImageDimensions } from "./art-image.ts";
import {
  buildBackupZip,
  checkBackupZipManifest,
  readBackupZip,
  type BackupZipEntryInput,
} from "./backup-zip.ts";
import { bodyTooLarge, jsonByteLength, unsupportedCampaign, type RouteResult } from "./http.ts";
import type { CampaignQueue } from "./queue.ts";
import { worstUnsupportedCampaignReason, type TavolaDocumentStore } from "./store.ts";

export type CleanupResult = "removed" | "kept" | "not_importing";

export interface BackupManagerDeps {
  store: TavolaDocumentStore;
  queue: CampaignQueue;
  now: () => string;
  uuid: () => string;
  nextSeed: () => string;
  logger: CapabilityRuntimeLogger;
  sha256: CheckSha256;
  maxBytes?: number;
  files?: CapabilityPackageFiles;
  recoverFirstTouch: (campaign: Campaign) => Promise<{ ok: true } | { ok: false; result: RouteResult }>;
}

function introducedNpcIdsForHead(turns: readonly TurnDocument[], headTurnId: string | null): Set<string> {
  if (headTurnId === null) return new Set();
  const head = turns.find((turn) => turn.id === headTurnId);
  return head ? knownNpcIdsIn(head.stateAfter.npcs) : new Set();
}

function isDuplicateError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /unique|duplicate|constraint|already exists/i.test(message);
}

function backupTooLargeResult(bytes: number, maxBytes: number): RouteResult {
  return {
    status: 413,
    body: {
      error: ROUTE_ERROR_CODES.backupTooLarge,
      message: "The campaign backup is too large to export.",
      bytes,
      maxBytes,
    },
  };
}

function backupIssues(
  errors: readonly { path: string; code: string }[],
): Array<{ path: string; code: string }> {
  return errors.slice(0, BACKUP_ERROR_LIMIT).map((entry) => ({
    path: entry.path,
    code: entry.code,
  }));
}

function safeIssueCodes(errors: readonly { code: string }[]): string {
  const codes = new Set<string>();
  for (const entry of errors.slice(0, BACKUP_ERROR_LIMIT)) codes.add(entry.code);
  return [...codes].join(",");
}

function notReady(): RouteResult {
  return {
    status: 409,
    body: { error: ROUTE_ERROR_CODES.notReady, message: "This campaign is not ready to start." },
  };
}

function importFailed(): RouteResult {
  return {
    status: 500,
    body: { error: ROUTE_ERROR_CODES.importFailed, message: "The campaign could not be imported." },
  };
}

function conflictResult(): RouteResult {
  return {
    status: 409,
    body: { error: ROUTE_ERROR_CODES.conflict, message: "A campaign with this id already exists." },
  };
}

export const BACKUP_UNSUPPORTED_OLDER_MESSAGE =
  "This backup was made with an older Tavola and can't be imported into this version.";
export const BACKUP_UNSUPPORTED_NEWER_MESSAGE =
  "This backup was made with a newer Tavola and can't be imported into this version.";

function notRemovable(message: string): RouteResult {
  return { status: 409, body: { error: ROUTE_ERROR_CODES.notRemovable, message } };
}

function removeFailed(): RouteResult {
  return {
    status: 500,
    body: { error: ROUTE_ERROR_CODES.removeFailed, message: "The campaign could not be removed. Try again." },
  };
}

function backupUnsupported(message: string): RouteResult {
  return { status: 400, body: { error: ROUTE_ERROR_CODES.backupUnsupported, message } };
}

// The format-version refusal shared by the JSON and ZIP import paths.
function backupVersionRefusal(body: unknown): RouteResult | null {
  if (isPlainObject(body) && body.format === BACKUP_FORMAT) {
    const formatVersion = body.formatVersion;
    if (
      typeof formatVersion === "number" &&
      Number.isInteger(formatVersion) &&
      formatVersion !== BACKUP_FORMAT_VERSION
    ) {
      return backupUnsupported(
        formatVersion < BACKUP_FORMAT_VERSION
          ? BACKUP_UNSUPPORTED_OLDER_MESSAGE
          : BACKUP_UNSUPPORTED_NEWER_MESSAGE,
      );
    }
  }
  return null;
}

// A ZIP structural or manifest failure: 400 with a clear message and issue code.
function zipFailure(code: string, message: string): RouteResult {
  return {
    status: 400,
    body: {
      error: ROUTE_ERROR_CODES.invalidBackup,
      message,
      issues: [{ path: "zip", code }],
    },
  };
}

export type BackupZipExportResult =
  { ok: true; bytes: Uint8Array; assetCount: number } | { ok: false; result: RouteResult };

// Export, hidden import writing, interrupted-import cleanup, and Remove. Export,
// import, and cleanup access Turns by known id; only Remove lists the Turn kind.
export class BackupManager {
  private readonly store: TavolaDocumentStore;
  private readonly queue: CampaignQueue;
  private readonly now: () => string;
  private readonly uuid: () => string;
  private readonly nextSeed: () => string;
  private readonly logger: CapabilityRuntimeLogger;
  private readonly sha256: CheckSha256;
  private readonly maxBytes: number;
  private readonly files: CapabilityPackageFiles | undefined;
  private readonly recoverFirstTouch: (
    campaign: Campaign,
  ) => Promise<{ ok: true } | { ok: false; result: RouteResult }>;
  private readonly importsInProgress = new Set<string>();

  constructor(deps: BackupManagerDeps) {
    this.store = deps.store;
    this.queue = deps.queue;
    this.now = deps.now;
    this.uuid = deps.uuid;
    this.nextSeed = deps.nextSeed;
    this.logger = deps.logger;
    this.sha256 = deps.sha256;
    this.maxBytes = deps.maxBytes ?? BACKUP_MAX_BYTES;
    this.files = deps.files;
    this.recoverFirstTouch = deps.recoverFirstTouch;
  }

  isOwned(campaignId: string): boolean {
    return this.importsInProgress.has(campaignId);
  }

  exportCampaign(campaignId: string): Promise<RouteResult> {
    return this.queue.run(campaignId, () => this.exportCampaignInQueue(campaignId));
  }

  // Reads the campaign, progress, and every indexed Turn for an export. Lost or
  // unreadable Turns fail the whole export rather than produce a partial backup.
  private async readExportSource(
    campaignId: string,
  ): Promise<
    | { ok: true; campaign: Campaign; progress: Progress | null; turns: TurnDocument[]; exportedAt: string }
    | { ok: false; result: RouteResult }
  > {
    const read = await this.store.readCampaignRecord(campaignId);
    if (!read.ok) {
      if (read.reason === "not_found") {
        return {
          ok: false,
          result: {
            status: 404,
            body: { error: ROUTE_ERROR_CODES.notFound, message: "Campaign not found." },
          },
        };
      }
      return {
        ok: false,
        result: unsupportedCampaign(
          await worstUnsupportedCampaignReason(this.store, campaignId, read.reason),
        ),
      };
    }
    const campaign = read.campaign;
    if (campaign.lifecycle === "importing") return { ok: false, result: notReady() };
    const recovered = await this.recoverFirstTouch(campaign);
    if (!recovered.ok) return { ok: false, result: recovered.result };
    const progressRead = await this.store.readProgress(campaignId);
    if (!progressRead.ok) return { ok: false, result: unsupportedCampaign(progressRead.reason) };
    const nodes = progressRead.progress?.nodes ?? [];
    const turns: TurnDocument[] = [];
    const lostTurnIds: string[] = [];
    for (const node of nodes) {
      if (node.lost === true) {
        lostTurnIds.push(node.turnId);
        continue;
      }
      let turnRead;
      try {
        turnRead = await this.store.readTurn(node.turnId);
      } catch {
        lostTurnIds.push(node.turnId);
        continue;
      }
      if (!turnRead.ok) {
        if (turnRead.reason === "not_found") {
          lostTurnIds.push(node.turnId);
          continue;
        }
        return { ok: false, result: unsupportedCampaign(turnRead.reason) };
      }
      if (turnRead.turn.campaignId !== campaign.id) {
        lostTurnIds.push(node.turnId);
        continue;
      }
      turns.push(turnRead.turn);
    }
    if (lostTurnIds.length > 0) {
      return {
        ok: false,
        result: {
          status: 409,
          body: {
            error: ROUTE_ERROR_CODES.backupIncomplete,
            message: "The campaign backup is incomplete because some stored turns are missing or invalid.",
            lostTurnIds: lostTurnIds.slice(0, BACKUP_LOST_TURN_IDS_MAX),
            count: lostTurnIds.length,
          },
        },
      };
    }
    return {
      ok: true,
      campaign,
      progress: progressRead.progress,
      turns,
      exportedAt: this.now(),
    };
  }

  private async exportCampaignInQueue(campaignId: string): Promise<RouteResult> {
    const source = await this.readExportSource(campaignId);
    if (!source.ok) return source.result;
    const envelope = buildBackupEnvelope({
      campaign: source.campaign,
      progress: source.progress,
      turns: source.turns,
      exportedAt: source.exportedAt,
    });
    const selfCheck = validateBackupEnvelope(envelope, { sha256: this.sha256 });
    if (!selfCheck.ok) {
      this.logger.error(
        new Error("backup_invalid"),
        "Tavola backup self-check failed (%s)",
        safeIssueCodes(selfCheck.errors),
      );
      return {
        status: 500,
        body: {
          error: ROUTE_ERROR_CODES.backupInvalid,
          message: "The campaign backup could not be validated.",
          issues: backupIssues(selfCheck.errors),
        },
      };
    }
    let serialized: string;
    try {
      serialized = JSON.stringify(envelope);
    } catch {
      this.logger.error(new Error("backup_invalid"), "Tavola backup serialization failed");
      return {
        status: 500,
        body: {
          error: ROUTE_ERROR_CODES.backupInvalid,
          message: "The campaign backup could not be validated.",
          issues: [],
        },
      };
    }
    const bytes = Buffer.byteLength(serialized, "utf8");
    if (bytes > this.maxBytes) {
      return backupTooLargeResult(bytes, this.maxBytes);
    }
    return { status: 200, body: envelope };
  }

  exportCampaignZip(campaignId: string): Promise<BackupZipExportResult> {
    return this.queue.run(campaignId, () => this.exportCampaignZipInQueue(campaignId));
  }

  // Story + art export: the save-16 envelope declares the generated art (the
  // manifest) and each declared asset file travels beside it under art/. Only
  // manifest-declared files are read; orphans stay behind. Every declared file
  // is re-verified against its manifest entry so an exported ZIP always passes
  // import validation.
  private async exportCampaignZipInQueue(campaignId: string): Promise<BackupZipExportResult> {
    const source = await this.readExportSource(campaignId);
    if (!source.ok) return { ok: false, result: source.result };
    const envelope = buildBackupEnvelope({
      campaign: source.campaign,
      progress: source.progress,
      turns: source.turns,
      exportedAt: source.exportedAt,
      includeArt: true,
    });
    const selfCheck = validateBackupEnvelope(envelope, { sha256: this.sha256 });
    if (!selfCheck.ok) {
      this.logger.error(
        new Error("backup_invalid"),
        "Tavola backup self-check failed (%s)",
        safeIssueCodes(selfCheck.errors),
      );
      return {
        ok: false,
        result: {
          status: 500,
          body: {
            error: ROUTE_ERROR_CODES.backupInvalid,
            message: "The campaign backup could not be validated.",
            issues: backupIssues(selfCheck.errors),
          },
        },
      };
    }
    let serialized: string;
    try {
      serialized = JSON.stringify(envelope);
    } catch {
      this.logger.error(new Error("backup_invalid"), "Tavola backup serialization failed");
      return {
        ok: false,
        result: {
          status: 500,
          body: {
            error: ROUTE_ERROR_CODES.backupInvalid,
            message: "The campaign backup could not be validated.",
            issues: [],
          },
        },
      };
    }
    const jsonBytes = new TextEncoder().encode(serialized);
    // Parity with the story-only JSON export: refuse right after encoding when
    // campaign.json exceeds the configured backup cap, before any art file is
    // read or the archive is built, so the ZIP export never emits an archive
    // its own importer refuses.
    if (jsonBytes.byteLength > this.maxBytes) {
      return { ok: false, result: backupTooLargeResult(jsonBytes.byteLength, this.maxBytes) };
    }
    const assets = [...envelope.campaign.art.assets].sort((left, right) =>
      left.id < right.id ? -1 : left.id > right.id ? 1 : 0,
    );
    if (assets.length > 0 && !this.files) {
      return {
        ok: false,
        result: {
          status: 409,
          body: {
            error: ROUTE_ERROR_CODES.backupIncomplete,
            message: "The campaign backup is incomplete because its art files cannot be read.",
          },
        },
      };
    }
    const artEntries: BackupZipEntryInput[] = [];
    let totalBytes = jsonBytes.byteLength;
    for (const asset of assets) {
      const data = await this.files!.read(asset.path);
      const dimensions = data === null ? null : readArtImageDimensions(asset.mime, data);
      if (
        data === null ||
        dimensions === null ||
        dimensions.width !== asset.width ||
        dimensions.height !== asset.height ||
        data.byteLength > ART_IMAGE_MAX_BYTES
      ) {
        return {
          ok: false,
          result: {
            status: 409,
            body: {
              error: ROUTE_ERROR_CODES.backupIncomplete,
              message: "The campaign backup is incomplete because a declared art file is missing or invalid.",
            },
          },
        };
      }
      totalBytes += data.byteLength;
      if (totalBytes > BACKUP_ZIP_TOTAL_MAX_BYTES) {
        return {
          ok: false,
          result: {
            status: 413,
            body: {
              error: ROUTE_ERROR_CODES.backupTooLarge,
              message: `The campaign backup is too large to export. The size limit is ${BACKUP_ZIP_TOTAL_MAX_BYTES} bytes.`,
              bytes: totalBytes,
              maxBytes: BACKUP_ZIP_TOTAL_MAX_BYTES,
            },
          },
        };
      }
      artEntries.push({
        name: `art/${asset.id}.${artMimeExtension(asset.mime)}`,
        data,
        level: 0,
      });
    }
    const zip = buildBackupZip([{ name: "campaign.json", data: jsonBytes, level: 6 }, ...artEntries]);
    if (zip.byteLength > BACKUP_ZIP_BODY_MAX_BYTES) {
      return {
        ok: false,
        result: {
          status: 413,
          body: {
            error: ROUTE_ERROR_CODES.backupTooLarge,
            message: `The campaign backup is too large to export. The size limit is ${BACKUP_ZIP_BODY_MAX_BYTES} bytes.`,
            bytes: zip.byteLength,
            maxBytes: BACKUP_ZIP_BODY_MAX_BYTES,
          },
        },
      };
    }
    return { ok: true, bytes: zip, assetCount: assets.length };
  }

  importCampaign(body: unknown): Promise<RouteResult> {
    return this.importCampaignInner(body);
  }

  private async importCampaignInner(body: unknown): Promise<RouteResult> {
    this.store.clearTurnClassificationCache();
    if (jsonByteLength(body) > this.maxBytes) return bodyTooLarge();
    const versionRefusal = backupVersionRefusal(body);
    if (versionRefusal) return versionRefusal;
    const validation = validateBackupEnvelope(body, { sha256: this.sha256 });
    if (!validation.ok) {
      return {
        status: 400,
        body: {
          error: ROUTE_ERROR_CODES.invalidBackup,
          issues: backupIssues(validation.errors),
        },
      };
    }
    const value: BackupEnvelope = validation.value;
    // A JSON backup that declares generated art would import without its files
    // and leave dangling art references. Refuse it and point at the ZIP.
    if (value.campaign.art.assets.length > 0) {
      return {
        status: 400,
        body: {
          error: ROUTE_ERROR_CODES.invalidBackup,
          message: "This backup declares generated art. Import the story + art ZIP file to keep the art.",
          issues: [{ path: "campaign.art", code: "backup.art_requires_zip" }],
        },
      };
    }
    return this.runImport(value, null);
  }

  importCampaignZip(bytes: Uint8Array): Promise<RouteResult> {
    return this.importCampaignZipInner(bytes);
  }

  // Story + art import. Every ZIP check (structure, names, collisions, size
  // caps, envelope validation, manifest cross-check) runs before the first
  // write, so a corrupt, oversize, or incomplete archive imports nothing.
  private async importCampaignZipInner(bytes: Uint8Array): Promise<RouteResult> {
    this.store.clearTurnClassificationCache();
    if (bytes.byteLength > BACKUP_ZIP_BODY_MAX_BYTES) {
      return {
        status: 413,
        body: {
          error: ROUTE_ERROR_CODES.backupTooLarge,
          message: `The backup file is too large. The size limit is ${BACKUP_ZIP_BODY_MAX_BYTES} bytes.`,
          bytes: bytes.byteLength,
          maxBytes: BACKUP_ZIP_BODY_MAX_BYTES,
        },
      };
    }
    // The campaign.json entry cap matches the configured backup cap so a ZIP
    // import refuses exactly what the JSON import and both exports refuse.
    const read = await readBackupZip(bytes, { campaignJsonMaxBytes: this.maxBytes });
    if (!read.ok) return zipFailure(read.code, read.message);
    let parsed: unknown;
    try {
      parsed = JSON.parse(new TextDecoder().decode(read.value.campaignJson));
    } catch {
      return zipFailure("backup.zip_corrupt", "The backup ZIP campaign.json is not valid JSON.");
    }
    const versionRefusal = backupVersionRefusal(parsed);
    if (versionRefusal) return versionRefusal;
    const validation = validateBackupEnvelope(parsed, { sha256: this.sha256 });
    if (!validation.ok) {
      return {
        status: 400,
        body: {
          error: ROUTE_ERROR_CODES.invalidBackup,
          issues: backupIssues(validation.errors),
        },
      };
    }
    const value: BackupEnvelope = validation.value;
    const manifest = checkBackupZipManifest(value, read.value.artEntries);
    if (!manifest.ok) return zipFailure(manifest.code, manifest.message);
    if (manifest.artFiles.size > 0 && !this.files) {
      return zipFailure(
        "backup.zip_art_unavailable",
        "This Engine cannot store art files, so the art backup cannot be imported.",
      );
    }
    return this.runImport(value, manifest.artFiles);
  }

  private async runImport(
    value: BackupEnvelope,
    artFiles: ReadonlyMap<string, Uint8Array> | null,
  ): Promise<RouteResult> {
    const newCampaignId = `${CAMPAIGN_ID_PREFIX}${this.uuid()}`;
    if (!isValidCampaignId(newCampaignId)) return importFailed();
    let existing;
    try {
      existing = await this.store.readCampaignRecord(newCampaignId);
    } catch {
      return importFailed();
    }
    if (!(!existing.ok && existing.reason === "not_found")) {
      return conflictResult();
    }
    this.importsInProgress.add(newCampaignId);
    try {
      return await this.queue.run(newCampaignId, async () => {
        try {
          return await this.writeImportedCampaign(value, newCampaignId, artFiles);
        } catch {
          return await this.reconcileFailedImport(newCampaignId);
        }
      });
    } finally {
      this.importsInProgress.delete(newCampaignId);
      this.store.clearTurnClassificationCache();
    }
  }

  private async writeImportedCampaign(
    value: BackupEnvelope,
    newCampaignId: string,
    artFiles: ReadonlyMap<string, Uint8Array> | null,
  ): Promise<RouteResult> {
    const now = this.now();
    let seed: string | undefined;
    if (value.campaign.seed === null) {
      seed = this.nextSeed();
      if (typeof seed !== "string" || !/^[0-9a-f]{32}$/u.test(seed)) {
        await this.safeCleanup(newCampaignId);
        return importFailed();
      }
    }
    let remapped;
    try {
      remapped = remapBackup(value, {
        newCampaignId,
        newTurnId: () => `${TURN_ID_PREFIX}${this.uuid()}`,
        ...(seed !== undefined ? { seed } : {}),
        now,
      });
    } catch {
      await this.safeCleanup(newCampaignId);
      return importFailed();
    }

    // Import counts as creation for models: backups carry no connection ids,
    // so the remapped campaign's five empty connection fields fill from the
    // current Tavola defaults. The campaign's own Debug value travels in the
    // backup and is never overwritten. An unreadable settings document leaves
    // the fields empty for a manual choice instead of guessing. Reading the
    // defaults writes nothing: import never creates or updates the settings
    // document, and later default changes never touch the imported campaign.
    const settingsRead = await this.store.readTavolaSettingsRecord();
    if (settingsRead.ok) {
      const defaults = settingsRead.settings ?? DEFAULT_TAVOLA_SETTINGS;
      remapped.campaign.narratorConnectionId = defaults.narratorConnectionId;
      remapped.campaign.planConnectionId = defaults.planConnectionId;
      remapped.campaign.recordsConnectionId = defaults.recordsConnectionId;
      remapped.campaign.speakerConnectionId = defaults.speakerConnectionId;
      remapped.campaign.imageConnectionId = defaults.imageConnectionId;
    }

    let campaignRecord;
    try {
      campaignRecord = await this.store.createCampaign(remapped.campaign, now);
    } catch (error) {
      if (isDuplicateError(error)) return conflictResult();
      await this.safeCleanup(newCampaignId);
      return importFailed();
    }

    try {
      // Import creates the per-campaign automatic-painting document with
      // painting Off and no claims, regardless of the source or the current
      // Tavola default: backups never carry this document or its claims and
      // stopped state, so a claimed unpainted target imports Off with no
      // claims.
      await this.store.createArtAuto(emptyArtAuto(false), newCampaignId, now);
      if (remapped.progress !== null) {
        await this.store.createProgress(remapped.progress, now);
      }
      for (const turn of remapped.turns) {
        await this.store.createTurn(turn);
      }
      // Art files land while the campaign is still "importing", so a write
      // failure runs the interrupted-import cleanup, which removes the art
      // directory along with the documents. Asset ids are stable through the
      // remap and remapBackup already rebuilt each path for the new campaign.
      if (artFiles !== null && artFiles.size > 0) {
        if (!this.files) {
          await this.safeCleanup(newCampaignId);
          return importFailed();
        }
        for (const asset of remapped.campaign.art.assets) {
          const data = artFiles.get(asset.id);
          if (data === undefined) {
            await this.safeCleanup(newCampaignId);
            return importFailed();
          }
          await this.files.write(asset.path, data);
        }
      }
      const ready = validateCampaignDocument({
        ...remapped.campaign,
        lifecycle: "ready",
        updatedAt: now,
      });
      if (!ready.ok) {
        await this.safeCleanup(newCampaignId);
        return importFailed();
      }
      const readyRecord = await this.store.updateCampaign(ready.value, campaignRecord.revision, now);
      if (!readyRecord) {
        return await this.reconcileFailedImport(newCampaignId);
      }
      return {
        status: 201,
        body: {
          campaign: campaignView(ready.value, {
            introducedNpcIds: introducedNpcIdsForHead(remapped.turns, remapped.progress?.headTurnId ?? null),
          }),
          revision: readyRecord.revision,
        },
      };
    } catch {
      return await this.reconcileFailedImport(newCampaignId);
    }
  }

  // Reconcile a failed import against the stored Campaign. A landed ready
  // update means the import committed: report it with the re-read record.
  // Cleanup runs only while the stored lifecycle is still "importing", so a
  // ready campaign is never deleted.
  private async reconcileFailedImport(newCampaignId: string): Promise<RouteResult> {
    let read;
    try {
      read = await this.store.readCampaignRecord(newCampaignId);
    } catch {
      read = null;
    }
    if (read?.ok === true && read.campaign.lifecycle === "ready") {
      return {
        status: 201,
        body: {
          campaign: campaignView(read.campaign, {
            introducedNpcIds: await this.introducedNpcIdsFromStore(newCampaignId),
          }),
          revision: read.record.revision,
        },
      };
    }
    await this.safeCleanup(newCampaignId);
    return importFailed();
  }

  private async introducedNpcIdsFromStore(campaignId: string): Promise<Set<string>> {
    try {
      const progressRead = await this.store.readProgress(campaignId);
      const headTurnId = progressRead.ok ? (progressRead.progress?.headTurnId ?? null) : null;
      if (headTurnId === null) return new Set();
      const turnRead = await this.store.readTurn(headTurnId);
      return turnRead.ok && turnRead.turn.campaignId === campaignId
        ? knownNpcIdsIn(turnRead.turn.stateAfter.npcs)
        : new Set();
    } catch {
      return new Set();
    }
  }

  private async safeCleanup(campaignId: string): Promise<void> {
    try {
      const result = await this.cleanupImport(campaignId);
      if (result === "kept") {
        this.logger.warn("Tavola could not clean up an interrupted import for campaign %s", campaignId);
      }
    } catch {
      this.logger.warn("Tavola could not clean up an interrupted import for campaign %s", campaignId);
    }
  }

  // Cleanup walks only known indexed Turn ids. A missing Turn is fine, a Turn
  // owned by another campaign is never removed, and a failed removal stops so
  // the Progress manifest and hidden Campaign stay for a later retry. Cleanup
  // runs only while the stored lifecycle is "importing"; a ready campaign is
  // never deleted.
  async cleanupImport(campaignId: string): Promise<CleanupResult> {
    this.store.clearTurnClassificationCache();
    try {
      return await this.cleanupImportInner(campaignId);
    } finally {
      this.store.clearTurnClassificationCache();
    }
  }

  private async cleanupImportInner(campaignId: string): Promise<CleanupResult> {
    let campaignRead;
    try {
      campaignRead = await this.store.readCampaignRecord(campaignId);
    } catch {
      return "kept";
    }
    if (!campaignRead.ok) {
      return campaignRead.reason === "not_found" ? "removed" : "kept";
    }
    if (campaignRead.campaign.lifecycle !== "importing") {
      return "not_importing";
    }

    let progressRead;
    try {
      progressRead = await this.store.readProgress(campaignId);
    } catch {
      return "kept";
    }
    if (!progressRead.ok) return "kept";

    if (progressRead.record !== null && progressRead.progress !== null) {
      const progress: Progress = progressRead.progress;
      for (const node of progress.nodes) {
        let record;
        try {
          record = await this.store.getTurnRecord(node.turnId);
        } catch {
          return "kept";
        }
        if (record === null) continue;
        const data = record.data;
        if (!isPlainObject(data) || data.campaignId !== campaignId) continue;
        let removed;
        try {
          removed = await this.store.removeTurnById(node.turnId);
        } catch {
          return "kept";
        }
        if (!removed) return "kept";
      }
      let progressRemoved;
      try {
        progressRemoved = await this.store.removeProgress(campaignId);
      } catch {
        return "kept";
      }
      if (!progressRemoved) return "kept";
    }

    let artAutoRemoved;
    try {
      artAutoRemoved = await this.store.removeArtAutoIfPresent(campaignId);
    } catch {
      return "kept";
    }
    if (!artAutoRemoved) return "kept";

    if (!(await removeCampaignArtFiles(this.files, campaignId))) return "kept";

    let campaignRemoved;
    try {
      campaignRemoved = await this.store.removeCampaign(campaignId);
    } catch {
      return "kept";
    }
    if (!campaignRemoved) {
      let after;
      try {
        after = await this.store.readCampaignRecord(campaignId);
      } catch {
        return "kept";
      }
      if (after.ok) return "kept";
      if (!after.ok && after.reason !== "not_found") return "kept";
    }
    return "removed";
  }

  // Remove an unsupported campaign. Steps are idempotent and ordered: mark the
  // raw Campaign, delete every Turn whose raw campaign id matches (including
  // unindexed Turns), delete Progress, then delete the Campaign last. Only this
  // path lists the turn document kind.
  removeUnsupportedCampaign(campaignId: string): Promise<RouteResult> {
    return this.queue.run(campaignId, async () => {
      this.store.clearTurnClassificationCache();
      try {
        return await this.removeUnsupportedCampaignInQueue(campaignId);
      } finally {
        this.store.clearTurnClassificationCache();
      }
    });
  }

  private async removeUnsupportedCampaignInQueue(campaignId: string): Promise<RouteResult> {
    const now = this.now();
    let record;
    try {
      record = await this.store.getCampaignRecord(campaignId);
    } catch {
      return removeFailed();
    }
    if (record === null) {
      let artAutoRemoved;
      try {
        artAutoRemoved = await this.store.removeArtAutoIfPresent(campaignId);
      } catch {
        return removeFailed();
      }
      if (!artAutoRemoved) return removeFailed();
      if (!(await removeCampaignArtFiles(this.files, campaignId))) return removeFailed();
      return { status: 200, body: { removed: true } };
    }
    const parsed = this.store.parseCampaignRecord(record);
    const alreadyRemoving = isPlainObject(record.data) && record.data.removing === true;
    if (!parsed.ok && parsed.reason === "newer") {
      return notRemovable("A campaign from a newer Tavola is read only and cannot be removed.");
    }
    let hasNewer = false;
    let hasUnsupported = !parsed.ok;
    let progressRead;
    try {
      progressRead = await this.store.readProgress(campaignId);
    } catch {
      return removeFailed();
    }
    let indexedTurnIds = new Set<string>();
    if (!progressRead.ok) {
      if (progressRead.reason === "newer") hasNewer = true;
      else hasUnsupported = true;
    } else if (progressRead.progress) {
      indexedTurnIds = new Set(progressRead.progress.nodes.map((node) => node.turnId));
      if (progressRead.progress.headTurnId !== null) indexedTurnIds.add(progressRead.progress.headTurnId);
    }
    let turnRecords: CapabilityDocumentRecord[];
    if (!hasNewer) {
      try {
        turnRecords = await this.store.listTurnRecords();
      } catch {
        return removeFailed();
      }
    } else {
      turnRecords = [];
    }
    const campaignTurnRecords: CapabilityDocumentRecord[] = [];
    for (const turnRecord of turnRecords) {
      const data = turnRecord.data;
      const matchesCampaign = isPlainObject(data) && data.campaignId === campaignId;
      const indexed = indexedTurnIds.has(turnRecord.id);
      if (!matchesCampaign && !indexed) continue;
      if (matchesCampaign) campaignTurnRecords.push(turnRecord);
      const turnRead = readTurn(data);
      if (!turnRead.ok) {
        if (turnRead.kind === "newer") hasNewer = true;
        else hasUnsupported = true;
      } else if (turnRead.turn.id !== turnRecord.id) {
        hasUnsupported = true;
      }
    }
    if (hasNewer) {
      return notRemovable("A campaign from a newer Tavola is read only and cannot be removed.");
    }
    if (!alreadyRemoving && !hasUnsupported) {
      return notRemovable("Only unsupported campaigns can be removed.");
    }
    if (!alreadyRemoving) {
      let marked;
      try {
        marked = await this.store.markCampaignRemoving(record, now);
      } catch {
        return removeFailed();
      }
      if (!marked) {
        return {
          status: 409,
          body: { error: ROUTE_ERROR_CODES.conflict, message: "The campaign changed. Try again." },
        };
      }
    }
    for (const turnRecord of campaignTurnRecords) {
      let removed;
      try {
        removed = await this.store.removeListedTurn(turnRecord);
      } catch {
        return removeFailed();
      }
      if (!removed) return removeFailed();
    }
    let progressRemoved;
    try {
      progressRemoved = await this.store.removeProgressIfPresent(campaignId);
    } catch {
      return removeFailed();
    }
    if (!progressRemoved) return removeFailed();
    let artAutoRemoved;
    try {
      artAutoRemoved = await this.store.removeArtAutoIfPresent(campaignId);
    } catch {
      return removeFailed();
    }
    if (!artAutoRemoved) return removeFailed();
    if (!(await removeCampaignArtFiles(this.files, campaignId))) return removeFailed();
    let campaignRemoved;
    try {
      campaignRemoved = await this.store.removeCampaignIfPresent(campaignId);
    } catch {
      return removeFailed();
    }
    if (!campaignRemoved) return removeFailed();
    return { status: 200, body: { removed: true } };
  }

  // Lazy trigger from the campaign list. Live imports own their campaign id and
  // are skipped. Errors are logged and never fail listing.
  async cleanupIfInterrupted(campaignId: string): Promise<void> {
    if (this.importsInProgress.has(campaignId)) return;
    try {
      await this.queue.run(campaignId, async () => {
        if (this.importsInProgress.has(campaignId)) return;
        const result = await this.cleanupImport(campaignId);
        if (result === "kept") {
          this.logger.warn("Tavola could not clean up an interrupted import for campaign %s", campaignId);
        }
      });
    } catch {
      this.logger.warn("Tavola could not clean up an interrupted import for campaign %s", campaignId);
    }
  }
}

export { BACKUP_FORMAT, BACKUP_MAX_BYTES };
