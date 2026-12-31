import {
  CAMPAIGN_DOCUMENT_KIND,
  CAMPAIGN_SCHEMA_VERSION,
  campaignView,
  readCampaign,
  validateCampaignDocument,
  type Campaign,
  type CampaignView,
} from "../core/campaign.ts";
import { artAutoDocumentIdForCampaign, progressDocumentIdForCampaign } from "../core/ids.ts";
import { isPlainObject, issue, type ValidationIssue } from "../core/issues.ts";
import {
  PROGRESS_DOCUMENT_KIND,
  readProgress as classifyProgress,
  validateProgressDocument,
  type Progress,
} from "../core/progress.ts";
import {
  TURN_DOCUMENT_KIND,
  readTurn as classifyTurn,
  validateTurnDocument,
  type TurnDocument,
} from "../core/turn.ts";
import {
  TAVOLA_SETTINGS_DOCUMENT_ID,
  TAVOLA_SETTINGS_DOCUMENT_KIND,
  validateTavolaSettingsDocument,
  type TavolaSettings,
} from "../core/settings.ts";
import { ART_AUTO_DOCUMENT_KIND, validateArtAutoDocument, type TavolaArtAuto } from "../core/art-auto.ts";
import type { CapabilityDocumentRecord, CapabilityDocumentStore } from "./host-types.ts";
import {
  TurnClassificationCache,
  type TurnClassificationRead,
  type UnsupportedDocumentReason,
} from "./turn-classification-cache.ts";

export type { TurnClassificationRead, UnsupportedDocumentReason } from "./turn-classification-cache.ts";

export const PACKAGE_ID = "tavola";

export type CampaignRecordRead =
  | {
      ok: true;
      record: CapabilityDocumentRecord;
      campaign: Campaign;
      view: CampaignView;
      storedVersion: typeof CAMPAIGN_SCHEMA_VERSION;
      needsPersist: boolean;
      removing: boolean;
    }
  | { ok: false; reason: "not_found" }
  | {
      ok: false;
      reason: UnsupportedDocumentReason;
      record: CapabilityDocumentRecord;
      removing: boolean;
      schemaVersion: number | null;
      errors: ValidationIssue[];
    };

export type ProgressRecordRead =
  | { ok: true; record: CapabilityDocumentRecord | null; progress: Progress | null }
  | {
      ok: false;
      reason: UnsupportedDocumentReason;
      record: CapabilityDocumentRecord;
      schemaVersion: number | null;
      errors: ValidationIssue[];
    };

export type TurnRecordRead =
  | { ok: true; record: CapabilityDocumentRecord; turn: TurnDocument }
  | { ok: false; reason: "not_found" }
  | {
      ok: false;
      reason: UnsupportedDocumentReason;
      record: CapabilityDocumentRecord;
      schemaVersion: number | null;
      errors: ValidationIssue[];
    };

export type TavolaSettingsRecordRead =
  | { ok: true; record: CapabilityDocumentRecord | null; settings: TavolaSettings | null }
  | {
      ok: false;
      reason: "invalid";
      record: CapabilityDocumentRecord;
      errors: ValidationIssue[];
    };

export type ArtAutoRecordRead =
  | { ok: true; record: CapabilityDocumentRecord | null; artAuto: TavolaArtAuto | null }
  | {
      ok: false;
      reason: "invalid";
      record: CapabilityDocumentRecord;
      errors: ValidationIssue[];
    };

function classificationFromRecordRead(read: TurnRecordRead): TurnClassificationRead {
  if (read.ok) return { ok: true };
  if (read.reason === "not_found") return { ok: false, reason: "not_found" };
  return {
    ok: false,
    reason: read.reason,
    schemaVersion: read.schemaVersion,
    errors: read.errors,
  };
}

export class StoreValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StoreValidationError";
  }
}

function hasRemovingMarker(data: unknown): boolean {
  return isPlainObject(data) && data.removing === true;
}

// A campaign takes the worst state among itself, its Progress, and any Turn it
// reads. A newer Progress or head Turn keeps the campaign read-only so a newer
// Tavola can still open it.
export async function worstUnsupportedCampaignReason(
  store: TavolaDocumentStore,
  campaignId: string,
  campaignReason: UnsupportedDocumentReason,
): Promise<UnsupportedDocumentReason> {
  if (campaignReason === "newer") return "newer";
  try {
    const progress = await store.readProgress(campaignId);
    if (!progress.ok) {
      if (progress.reason === "newer") return "newer";
    } else if (progress.progress?.headTurnId) {
      const head = await store.readTurn(progress.progress.headTurnId, { classificationOnly: true });
      if (!head.ok && head.reason === "newer") return "newer";
    }
  } catch {
    // A read failure leaves the campaign's own classification.
  }
  return campaignReason;
}

export class TavolaDocumentStore {
  private readonly documents: CapabilityDocumentStore;
  private readonly turnClassifications = new TurnClassificationCache();
  private turnClassificationEpoch = 0;

  constructor(documents: CapabilityDocumentStore) {
    this.documents = documents;
  }

  invalidateTurnClassification(turnId: string): void {
    this.turnClassificationEpoch += 1;
    this.turnClassifications.invalidate(turnId);
  }

  clearTurnClassificationCache(): void {
    this.turnClassificationEpoch += 1;
    this.turnClassifications.clear();
  }

  // Campaign documents.
  async listCampaignRecords(): Promise<CapabilityDocumentRecord[]> {
    return this.documents.list(PACKAGE_ID, CAMPAIGN_DOCUMENT_KIND);
  }

  parseCampaignRecord(
    record: CapabilityDocumentRecord,
  ): Exclude<CampaignRecordRead, { ok: false; reason: "not_found" }> {
    const removing = hasRemovingMarker(record.data);
    const read = readCampaign(record.data);
    if (!read.ok) {
      if (read.kind === "older" || read.kind === "newer") {
        return {
          ok: false,
          reason: read.kind,
          record,
          removing,
          schemaVersion: read.schemaVersion,
          errors: [],
        };
      }
      if (read.kind === "invalid") {
        return { ok: false, reason: "invalid", record, removing, schemaVersion: null, errors: read.errors };
      }
      return { ok: false, reason: "invalid", record, removing, schemaVersion: null, errors: [] };
    }
    if (record.id !== read.campaign.id) {
      return {
        ok: false,
        reason: "invalid",
        record,
        removing,
        schemaVersion: null,
        errors: [issue("id", "id.mismatch", "Stored campaign id does not match its document id.")],
      };
    }
    return {
      ok: true,
      record,
      campaign: read.campaign,
      view: campaignView(read.campaign),
      storedVersion: read.storedVersion,
      needsPersist: read.needsPersist || read.campaign.seed === null,
      removing,
    };
  }

  async getCampaignRecord(id: string): Promise<CapabilityDocumentRecord | null> {
    return this.documents.getById(PACKAGE_ID, id);
  }

  async readCampaignRecord(id: string): Promise<CampaignRecordRead> {
    const record = await this.getCampaignRecord(id);
    if (!record) return { ok: false, reason: "not_found" };
    return this.parseCampaignRecord(record);
  }

  async createCampaign(campaign: Campaign, now: string): Promise<CapabilityDocumentRecord> {
    const validation = validateCampaignDocument(campaign);
    if (!validation.ok) throw new StoreValidationError("Campaign document is invalid.");
    return this.documents.create({
      id: campaign.id,
      packageId: PACKAGE_ID,
      kind: CAMPAIGN_DOCUMENT_KIND,
      name: campaign.title,
      description: "",
      data: validation.value,
      createdAt: now,
      updatedAt: now,
    });
  }

  async updateCampaign(
    campaign: Campaign,
    expectedRevision: number,
    now: string,
  ): Promise<CapabilityDocumentRecord | null> {
    const validation = validateCampaignDocument(campaign);
    if (!validation.ok) throw new StoreValidationError("Campaign document is invalid.");
    return this.documents.update({
      id: campaign.id,
      packageId: PACKAGE_ID,
      expectedRevision,
      name: campaign.title,
      description: "",
      data: validation.value,
      updatedAt: now,
    });
  }

  // Raw Campaign update used only to persist the Remove marker on an
  // unsupported document without validating or migrating its content.
  async markCampaignRemoving(
    record: CapabilityDocumentRecord,
    now: string,
  ): Promise<CapabilityDocumentRecord | null> {
    const current = record.data;
    const data = isPlainObject(current) ? { ...current, removing: true } : { removing: true };
    return this.documents.update({
      id: record.id,
      packageId: PACKAGE_ID,
      expectedRevision: record.revision,
      name: record.name,
      description: record.description,
      data,
      updatedAt: now,
    });
  }

  async removeCampaign(campaignId: string): Promise<boolean> {
    this.clearTurnClassificationCache();
    try {
      const record = await this.documents.getById(PACKAGE_ID, campaignId);
      if (!record) return false;
      try {
        return await this.documents.remove(PACKAGE_ID, campaignId, record.revision);
      } catch {
        return false;
      }
    } finally {
      this.clearTurnClassificationCache();
    }
  }

  async removeCampaignIfPresent(campaignId: string): Promise<boolean> {
    this.clearTurnClassificationCache();
    try {
      return await this.removeIfPresent(campaignId);
    } finally {
      this.clearTurnClassificationCache();
    }
  }

  private async removeIfPresent(id: string): Promise<boolean> {
    const record = await this.documents.getById(PACKAGE_ID, id);
    if (!record) return true;
    try {
      const removed = await this.documents.remove(PACKAGE_ID, id, record.revision);
      if (removed) return true;
    } catch {
      return false;
    }
    const after = await this.documents.getById(PACKAGE_ID, id);
    return after === null;
  }

  // Progress documents.
  async readProgress(campaignId: string): Promise<ProgressRecordRead> {
    const id = progressDocumentIdForCampaign(campaignId);
    const record = await this.documents.getById(PACKAGE_ID, id);
    if (!record) return { ok: true, record: null, progress: null };
    const read = classifyProgress(record.data);
    if (!read.ok) {
      if (read.kind === "invalid") {
        return { ok: false, reason: "invalid", record, schemaVersion: null, errors: read.errors };
      }
      return {
        ok: false,
        reason: read.kind,
        record,
        schemaVersion: read.schemaVersion,
        errors: [],
      };
    }
    if (read.progress.campaignId !== campaignId) {
      return {
        ok: false,
        reason: "invalid",
        record,
        schemaVersion: null,
        errors: [issue("campaignId", "campaignId.mismatch", "Stored progress belongs to another campaign.")],
      };
    }
    return { ok: true, record, progress: read.progress };
  }

  async createProgress(progress: Progress, now: string): Promise<CapabilityDocumentRecord> {
    const validation = validateProgressDocument(progress);
    if (!validation.ok) throw new StoreValidationError("Progress document is invalid.");
    const id = progressDocumentIdForCampaign(progress.campaignId);
    return this.documents.create({
      id,
      packageId: PACKAGE_ID,
      kind: PROGRESS_DOCUMENT_KIND,
      name: "Progress",
      description: "",
      data: validation.value,
      createdAt: now,
      updatedAt: now,
    });
  }

  async updateProgress(
    progress: Progress,
    expectedRevision: number,
    now: string,
  ): Promise<CapabilityDocumentRecord | null> {
    const validation = validateProgressDocument(progress);
    if (!validation.ok) throw new StoreValidationError("Progress document is invalid.");
    const id = progressDocumentIdForCampaign(progress.campaignId);
    return this.documents.update({
      id,
      packageId: PACKAGE_ID,
      expectedRevision,
      name: "Progress",
      description: "",
      data: validation.value,
      updatedAt: now,
    });
  }

  async removeProgress(campaignId: string): Promise<boolean> {
    const id = progressDocumentIdForCampaign(campaignId);
    const record = await this.documents.getById(PACKAGE_ID, id);
    if (!record) return false;
    try {
      return await this.documents.remove(PACKAGE_ID, id, record.revision);
    } catch {
      return false;
    }
  }

  async removeProgressIfPresent(campaignId: string): Promise<boolean> {
    return this.removeIfPresent(progressDocumentIdForCampaign(campaignId));
  }

  // The Tavola-wide settings singleton. It is read and written by its fixed
  // document id, never listed, and it is not part of any campaign backup.
  async readTavolaSettingsRecord(): Promise<TavolaSettingsRecordRead> {
    const record = await this.documents.getById(PACKAGE_ID, TAVOLA_SETTINGS_DOCUMENT_ID);
    if (!record) return { ok: true, record: null, settings: null };
    const validation = validateTavolaSettingsDocument(record.data);
    if (!validation.ok) {
      return { ok: false, reason: "invalid", record, errors: validation.errors };
    }
    return { ok: true, record, settings: validation.value };
  }

  async createTavolaSettings(settings: TavolaSettings, now: string): Promise<CapabilityDocumentRecord> {
    const validation = validateTavolaSettingsDocument(settings);
    if (!validation.ok) throw new StoreValidationError("Tavola settings document is invalid.");
    return this.documents.create({
      id: TAVOLA_SETTINGS_DOCUMENT_ID,
      packageId: PACKAGE_ID,
      kind: TAVOLA_SETTINGS_DOCUMENT_KIND,
      name: "Tavola settings",
      description: "",
      data: validation.value,
      createdAt: now,
      updatedAt: now,
    });
  }

  async updateTavolaSettings(
    settings: TavolaSettings,
    expectedRevision: number,
    now: string,
  ): Promise<CapabilityDocumentRecord | null> {
    const validation = validateTavolaSettingsDocument(settings);
    if (!validation.ok) throw new StoreValidationError("Tavola settings document is invalid.");
    return this.documents.update({
      id: TAVOLA_SETTINGS_DOCUMENT_ID,
      packageId: PACKAGE_ID,
      expectedRevision,
      name: "Tavola settings",
      description: "",
      data: validation.value,
      updatedAt: now,
    });
  }

  // The per-campaign automatic-painting document. It is read and written by
  // the document id derived from the campaign id, never listed, and it is not
  // part of any campaign backup.
  async readArtAutoRecord(campaignId: string): Promise<ArtAutoRecordRead> {
    const id = artAutoDocumentIdForCampaign(campaignId);
    const record = await this.documents.getById(PACKAGE_ID, id);
    if (!record) return { ok: true, record: null, artAuto: null };
    const validation = validateArtAutoDocument(record.data);
    if (!validation.ok) {
      return { ok: false, reason: "invalid", record, errors: validation.errors };
    }
    return { ok: true, record, artAuto: validation.value };
  }

  async createArtAuto(
    artAuto: TavolaArtAuto,
    campaignId: string,
    now: string,
  ): Promise<CapabilityDocumentRecord> {
    const validation = validateArtAutoDocument(artAuto);
    if (!validation.ok) throw new StoreValidationError("Automatic painting document is invalid.");
    const id = artAutoDocumentIdForCampaign(campaignId);
    return this.documents.create({
      id,
      packageId: PACKAGE_ID,
      kind: ART_AUTO_DOCUMENT_KIND,
      name: "Automatic painting",
      description: "",
      data: validation.value,
      createdAt: now,
      updatedAt: now,
    });
  }

  async updateArtAuto(
    artAuto: TavolaArtAuto,
    campaignId: string,
    expectedRevision: number,
    now: string,
  ): Promise<CapabilityDocumentRecord | null> {
    const validation = validateArtAutoDocument(artAuto);
    if (!validation.ok) throw new StoreValidationError("Automatic painting document is invalid.");
    const id = artAutoDocumentIdForCampaign(campaignId);
    return this.documents.update({
      id,
      packageId: PACKAGE_ID,
      expectedRevision,
      name: "Automatic painting",
      description: "",
      data: validation.value,
      updatedAt: now,
    });
  }

  async removeArtAutoIfPresent(campaignId: string): Promise<boolean> {
    return this.removeIfPresent(artAutoDocumentIdForCampaign(campaignId));
  }

  // Turn documents are read by known id. Listing the turn kind is allowed only
  // inside the Remove path.
  async listTurnRecords(): Promise<CapabilityDocumentRecord[]> {
    return this.documents.list(PACKAGE_ID, TURN_DOCUMENT_KIND);
  }

  async getTurnRecord(turnId: string): Promise<CapabilityDocumentRecord | null> {
    return this.documents.getById(PACKAGE_ID, turnId);
  }

  async readTurn(turnId: string): Promise<TurnRecordRead>;
  async readTurn(turnId: string, options: { classificationOnly: true }): Promise<TurnClassificationRead>;
  async readTurn(
    turnId: string,
    options?: { classificationOnly?: boolean },
  ): Promise<TurnRecordRead | TurnClassificationRead> {
    const epoch = this.turnClassificationEpoch;
    // Keep the host read on every path. Besides preserving removal semantics,
    // this lets the revision key detect every rewritten document before a
    // cached classification can be returned.
    const record = await this.documents.getById(PACKAGE_ID, turnId);
    if (!record) return { ok: false, reason: "not_found" };
    if (options?.classificationOnly === true) {
      return this.readTurnClassificationRecord(record, turnId, epoch);
    }
    return this.parseTurnRecord(record, turnId);
  }

  private readTurnClassificationRecord(
    record: CapabilityDocumentRecord,
    turnId: string,
    epoch: number,
  ): TurnClassificationRead {
    const cached = this.turnClassifications.get(turnId, record.revision);
    if (cached !== null) return cached;
    const result = classificationFromRecordRead(this.parseTurnRecord(record, turnId));
    // An invalidation may have happened while the host read was awaiting.
    // Do not let that older read repopulate the cache afterwards.
    if (epoch === this.turnClassificationEpoch) {
      this.turnClassifications.set(turnId, record.revision, result);
    }
    return result;
  }

  private parseTurnRecord(record: CapabilityDocumentRecord, turnId: string): TurnRecordRead {
    const read = classifyTurn(record.data);
    if (!read.ok) {
      if (read.kind === "invalid") {
        return { ok: false, reason: "invalid", record, schemaVersion: null, errors: read.errors };
      }
      return {
        ok: false,
        reason: read.kind,
        record,
        schemaVersion: read.schemaVersion,
        errors: [],
      };
    }
    if (read.turn.id !== turnId) {
      return {
        ok: false,
        reason: "invalid",
        record,
        schemaVersion: null,
        errors: [issue("id", "id.mismatch", "Stored turn id does not match its document id.")],
      };
    }
    return { ok: true, record, turn: read.turn };
  }

  async createTurn(turn: TurnDocument): Promise<CapabilityDocumentRecord> {
    const validation = validateTurnDocument(turn);
    if (!validation.ok) throw new StoreValidationError("Turn document is invalid.");
    const turnId = validation.value.id;
    this.invalidateTurnClassification(turnId);
    try {
      return await this.documents.create({
        id: turnId,
        packageId: PACKAGE_ID,
        kind: TURN_DOCUMENT_KIND,
        name: turnId,
        description: "",
        data: validation.value,
        createdAt: validation.value.createdAt,
        updatedAt: validation.value.createdAt,
      });
    } finally {
      this.invalidateTurnClassification(turnId);
    }
  }

  async removeTurnById(turnId: string): Promise<boolean> {
    this.invalidateTurnClassification(turnId);
    try {
      const record = await this.documents.getById(PACKAGE_ID, turnId);
      if (!record) return false;
      try {
        return await this.documents.remove(PACKAGE_ID, turnId, record.revision);
      } catch {
        return false;
      }
    } finally {
      this.invalidateTurnClassification(turnId);
    }
  }

  // Remove one Turn record found by the raw Remove listing. A record already
  // gone counts as removed.
  async removeListedTurn(record: CapabilityDocumentRecord): Promise<boolean> {
    this.invalidateTurnClassification(record.id);
    try {
      try {
        const removed = await this.documents.remove(PACKAGE_ID, record.id, record.revision);
        if (removed) return true;
      } catch {
        return false;
      }
      const after = await this.documents.getById(PACKAGE_ID, record.id);
      return after === null;
    } finally {
      this.invalidateTurnClassification(record.id);
    }
  }
}
