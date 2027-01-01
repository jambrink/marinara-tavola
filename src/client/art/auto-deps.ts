import type { ArtAssignmentTarget, CampaignArtView } from "../../core/art.ts";
import {
  commitArtJob,
  getArtAuto,
  getCampaign,
  getCampaignArt,
  heartbeatArtJob,
  putArtAuto,
  releaseArtJob,
  reserveArtJob,
  reserveAutomaticArtJob,
  type ArtAutoPutInput,
  type ArtAutoView,
  type ArtCommitResult,
  type ArtJobStart,
  type AutomaticArtReserveResult,
  type CampaignDetailResponse,
} from "../api.ts";
import type { AutoControllerDeps, AutoRefreshedState } from "./auto-controller.ts";
import { engineImageGateway } from "./engine-image.ts";
import type { GeneratedPaintingImage } from "./paint-flow.ts";
import type { PaintReserveOptions } from "./person-paint-run.ts";

// Dependency builder for the campaign-scoped automatic-painting controller
// (item 2, checkpoint C3b). This module deliberately imports no React, so the
// whole wiring seam is unit-testable with fakes in the node test runner. The
// React root hook lives in auto-root.ts.

// Narrow injectable API seam. Production passes realAutoRootApi below.
export interface AutoRootApi {
  reserveAutomatic: (
    campaignId: string,
    target: ArtAssignmentTarget,
    atTurnId: string,
    options: PaintReserveOptions,
  ) => Promise<AutomaticArtReserveResult>;
  reserveManual: (
    campaignId: string,
    target: ArtAssignmentTarget,
    atTurnId: string,
    options: PaintReserveOptions,
  ) => Promise<ArtJobStart>;
  heartbeat: (campaignId: string, jobId: string) => Promise<void>;
  releaseAutomatic: (campaignId: string, jobId: string) => Promise<void>;
  preview: (request: ArtJobStart["request"]) => Promise<unknown>;
  generate: (request: ArtJobStart["request"]) => Promise<GeneratedPaintingImage>;
  commit: (campaignId: string, jobId: string, image: string, revision: number) => Promise<ArtCommitResult>;
  putArtAuto: (campaignId: string, input: ArtAutoPutInput) => Promise<ArtAutoView>;
  getArtAuto: (campaignId: string) => Promise<ArtAutoView>;
  getCampaign: (campaignId: string) => Promise<CampaignDetailResponse>;
  getCampaignArt: (campaignId: string, turnId: string) => Promise<CampaignArtView>;
}

export const realAutoRootApi: AutoRootApi = {
  reserveAutomatic: (campaignId, target, atTurnId, options) =>
    reserveAutomaticArtJob(campaignId, target, atTurnId, {
      framing: options.framing,
      referenceAssetId: options.referenceAssetId,
    }),
  reserveManual: (campaignId, target, atTurnId, options) =>
    reserveArtJob(campaignId, target, atTurnId, {
      framing: options.framing,
      referenceAssetId: options.referenceAssetId,
    }),
  heartbeat: (campaignId, jobId) => heartbeatArtJob(campaignId, jobId),
  releaseAutomatic: (campaignId, jobId) => releaseArtJob(campaignId, jobId),
  preview: (request) => engineImageGateway.preview(request),
  generate: (request) => engineImageGateway.generate(request),
  commit: (campaignId, jobId, image, revision) => commitArtJob(campaignId, jobId, image, revision),
  putArtAuto: (campaignId, input) => putArtAuto(campaignId, input),
  getArtAuto: (campaignId) => getArtAuto(campaignId),
  getCampaign: (campaignId) => getCampaign(campaignId),
  getCampaignArt: (campaignId, turnId) => getCampaignArt(campaignId, turnId),
};

export interface AutoRootHooks {
  // Every art-auto write and refresh read reports here, so the root's React
  // state (and therefore every later context push) never regresses behind the
  // controller's own CAS writes.
  onArtAuto: (view: ArtAutoView | null) => void;
  now?: () => string;
  nowMs?: () => number;
  setInterval?: (callback: () => void, ms: number) => unknown;
  clearInterval?: (handle: unknown) => void;
}

// Builds the controller deps bound to one campaign. The refresh read fetches
// the campaign detail, the art view for the exact head Turn id, and the
// art-auto document; a failed art or art-auto read answers null so the
// controller fails closed instead of guessing.
export function createAutoControllerDeps(
  campaignId: string,
  api: AutoRootApi,
  hooks: AutoRootHooks,
): AutoControllerDeps {
  return {
    reserveAutomatic: (target, atTurnId, options) =>
      api.reserveAutomatic(campaignId, target, atTurnId, options),
    reserveManual: (target, atTurnId, options) => api.reserveManual(campaignId, target, atTurnId, options),
    heartbeat: (job) => api.heartbeat(campaignId, job.jobId),
    releaseAutomatic: (job) => api.releaseAutomatic(campaignId, job.jobId),
    preview: (job) => api.preview(job.request),
    generate: (job) => api.generate(job.request),
    commitAtRevision: (job, image, revision) => api.commit(campaignId, job.jobId, image, revision),
    putArtAuto: async (input) => {
      const saved = await api.putArtAuto(campaignId, input);
      hooks.onArtAuto(saved);
      return saved;
    },
    refresh: async (headTurnId) => {
      const detail = await api.getCampaign(campaignId);
      const artView =
        headTurnId !== null ? await api.getCampaignArt(campaignId, headTurnId).catch(() => null) : null;
      const artAuto = await api.getArtAuto(campaignId).catch(() => null);
      hooks.onArtAuto(artAuto);
      const fresh: AutoRefreshedState = {
        campaignRevision: detail.revision,
        campaign: {
          playerOwner: detail.campaign?.playerOwner ?? null,
          npcLinks: detail.campaign?.npcLinks ?? {},
          imageConnectionId: detail.campaign?.imageConnectionId ?? null,
        },
        artView,
        artAuto,
      };
      return fresh;
    },
    now: hooks.now ?? (() => new Date().toISOString()),
    nowMs: hooks.nowMs ?? (() => Date.now()),
    setInterval: hooks.setInterval ?? ((callback, ms) => window.setInterval(callback, ms)),
    clearInterval: hooks.clearInterval ?? ((handle) => window.clearInterval(handle as number)),
  };
}
