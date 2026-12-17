import {
  CAMPAIGN_DOCUMENT_KIND,
  campaignView,
  readCampaign,
  validateCampaignDocument,
  type Campaign,
  type CampaignView,
} from "../core/campaign.ts";
import { progressDocumentIdForCampaign } from "../core/ids.ts";
import { issue, type ValidationIssue } from "../core/issues.ts";
import { PROGRESS_DOCUMENT_KIND, validateProgressDocument, type Progress } from "../core/progress.ts";
import { TURN_DOCUMENT_KIND, validateTurnDocument, type TurnDocument } from "../core/turn.ts";
import type { CapabilityDocumentRecord, CapabilityDocumentStore } from "./host-types.ts";

export const PACKAGE_ID = "tavola";

export type CampaignRecordRead =
  | {
      ok: true;
      record: CapabilityDocumentRecord;
      campaign: Campaign;
      view: CampaignView;
      storedVersion: 1 | 2 | 3;
      needsPersist: boolean;
    }
  | { ok: false; reason: "not_found" }
  | { ok: false; reason: "invalid"; record: CapabilityDocumentRecord; errors: ValidationIssue[] }
  | { ok: false; reason: "unsupported"; record: CapabilityDocumentRecord; schemaVersion: number };

export type ProgressRecordRead =
  | { ok: true; record: CapabilityDocumentRecord | null; progress: Progress | null }
  | { ok: false; reason: "invalid"; record: CapabilityDocumentRecord; errors: ValidationIssue[] };

export type TurnRecordRead =
  | { ok: true; record: CapabilityDocumentRecord; turn: TurnDocument }
  | { ok: false; reason: "not_found" }
  | { ok: false; reason: "invalid"; record: CapabilityDocumentRecord; errors: ValidationIssue[] };

export class StoreValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StoreValidationError";
  }
}

export class TavolaDocumentStore {
  private readonly documents: CapabilityDocumentStore;

  constructor(documents: CapabilityDocumentStore) {
    this.documents = documents;
  }

  // Campaign documents.
  async listCampaignRecords(): Promise<CapabilityDocumentRecord[]> {
    return this.documents.list(PACKAGE_ID, CAMPAIGN_DOCUMENT_KIND);
  }

  parseCampaignRecord(
    record: CapabilityDocumentRecord,
  ): Exclude<CampaignRecordRead, { ok: false; reason: "not_found" }> {
    const read = readCampaign(record.data);
    if (!read.ok) {
      if (read.kind === "unsupported") {
        return { ok: false, reason: "unsupported", record, schemaVersion: read.schemaVersion };
      }
      return { ok: false, reason: "invalid", record, errors: read.errors };
    }
    if (record.id !== read.campaign.id) {
      return {
        ok: false,
        reason: "invalid",
        record,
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
    };
  }

  async readCampaignRecord(id: string): Promise<CampaignRecordRead> {
    const record = await this.documents.getById(PACKAGE_ID, id);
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

  async removeCampaign(campaignId: string): Promise<boolean> {
    const record = await this.documents.getById(PACKAGE_ID, campaignId);
    if (!record) return false;
    try {
      return await this.documents.remove(PACKAGE_ID, campaignId, record.revision);
    } catch {
      return false;
    }
  }

  // Progress documents.
  async readProgress(campaignId: string): Promise<ProgressRecordRead> {
    const id = progressDocumentIdForCampaign(campaignId);
    const record = await this.documents.getById(PACKAGE_ID, id);
    if (!record) return { ok: true, record: null, progress: null };
    const validation = validateProgressDocument(record.data);
    if (!validation.ok) {
      return { ok: false, reason: "invalid", record, errors: validation.errors };
    }
    if (validation.value.campaignId !== campaignId) {
      return {
        ok: false,
        reason: "invalid",
        record,
        errors: [issue("campaignId", "campaignId.mismatch", "Stored progress belongs to another campaign.")],
      };
    }
    return { ok: true, record, progress: validation.value };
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

  // Turn documents. Turns are read by known id only; list is never used for turns.
  async getTurnRecord(turnId: string): Promise<CapabilityDocumentRecord | null> {
    return this.documents.getById(PACKAGE_ID, turnId);
  }

  async readTurn(turnId: string): Promise<TurnRecordRead> {
    const record = await this.documents.getById(PACKAGE_ID, turnId);
    if (!record) return { ok: false, reason: "not_found" };
    const validation = validateTurnDocument(record.data);
    if (!validation.ok) return { ok: false, reason: "invalid", record, errors: validation.errors };
    if (validation.value.id !== turnId) {
      return {
        ok: false,
        reason: "invalid",
        record,
        errors: [issue("id", "id.mismatch", "Stored turn id does not match its document id.")],
      };
    }
    return { ok: true, record, turn: validation.value };
  }

  async createTurn(turn: TurnDocument): Promise<CapabilityDocumentRecord> {
    const validation = validateTurnDocument(turn);
    if (!validation.ok) throw new StoreValidationError("Turn document is invalid.");
    return this.documents.create({
      id: validation.value.id,
      packageId: PACKAGE_ID,
      kind: TURN_DOCUMENT_KIND,
      name: validation.value.id,
      description: "",
      data: validation.value,
      createdAt: validation.value.createdAt,
      updatedAt: validation.value.createdAt,
    });
  }

  async removeTurnById(turnId: string): Promise<boolean> {
    const record = await this.documents.getById(PACKAGE_ID, turnId);
    if (!record) return false;
    try {
      return await this.documents.remove(PACKAGE_ID, turnId, record.revision);
    } catch {
      return false;
    }
  }
}
