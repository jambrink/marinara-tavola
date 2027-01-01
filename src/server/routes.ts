import { BACKUP_ZIP_BODY_MAX_BYTES } from "../core/backup.ts";
import { ROUTE_ERROR_CODES } from "../core/codes.ts";
import { ART_COMMIT_BODY_MAX_BYTES } from "./art-image.ts";
import type { CapabilityWebRoute, CapabilityWebRouteContext } from "./host-types.ts";
import { bodyTooLarge } from "./http.ts";
import type { RouteResult, TavolaService } from "./service.ts";

type RouteHandler = (context: CapabilityWebRouteContext) => Promise<RouteResult> | RouteResult;

function toResponse(result: RouteResult): Response {
  return Response.json(result.body, { status: result.status });
}

export function tavolaWebRoutes(service: TavolaService): CapabilityWebRoute[] {
  const wrap =
    (handler: RouteHandler) =>
    async (_request: Request, context: CapabilityWebRouteContext): Promise<Response> => {
      try {
        const result = await handler(context);
        return toResponse(result);
      } catch (error) {
        service.reportInternalError(error);
        return toResponse({
          status: 500,
          body: { error: ROUTE_ERROR_CODES.internal, message: "The request failed." },
        });
      }
    };

  const wrapRaw =
    (handler: (request: Request, context: CapabilityWebRouteContext) => Promise<Response> | Response) =>
    async (request: Request, context: CapabilityWebRouteContext): Promise<Response> => {
      try {
        return await handler(request, context);
      } catch (error) {
        service.reportInternalError(error);
        return toResponse({
          status: 500,
          body: { error: ROUTE_ERROR_CODES.internal, message: "The request failed." },
        });
      }
    };

  return [
    {
      method: "GET",
      path: "/connections/:connectionId",
      handler: wrap((context) => service.handleGetConnection(context.params.connectionId)),
    },
    {
      method: "GET",
      path: "/settings",
      handler: wrap(() => service.handleGetTavolaSettings()),
    },
    {
      method: "PUT",
      path: "/settings",
      handler: wrap((context) => service.handlePutTavolaSettings(context.body)),
    },
    {
      method: "GET",
      path: "/art/owners",
      handler: wrap((context) => service.handleGetArtOwners(context.query)),
    },
    {
      method: "GET",
      path: "/campaigns",
      handler: wrap(() => service.handleListCampaigns()),
    },
    {
      method: "POST",
      path: "/campaigns",
      handler: wrap((context) => service.handleCreateCampaign(context.body)),
    },
    {
      method: "POST",
      path: "/campaigns/import",
      bodyLimit: BACKUP_ZIP_BODY_MAX_BYTES,
      handler: wrapRaw(async (request, context) => {
        if (context.query.format === "zip") {
          // The Engine streams an unparsed body (application/zip) into the
          // request within the route body limit; context.body stays undefined.
          let bytes: Uint8Array;
          try {
            bytes = new Uint8Array(await request.arrayBuffer());
          } catch {
            const tooLarge = bodyTooLarge();
            return Response.json(tooLarge.body, { status: tooLarge.status });
          }
          const result = await service.handleImportCampaignZip(bytes);
          return Response.json(result.body, { status: result.status });
        }
        const result = await service.handleImportCampaign(context.body);
        return Response.json(result.body, { status: result.status });
      }),
    },
    {
      method: "GET",
      path: "/campaigns/:id",
      handler: wrap((context) => service.handleGetCampaign(context.params.id)),
    },
    {
      method: "GET",
      path: "/campaigns/:id/backup",
      handler: wrapRaw(async (_request, context) => {
        if (context.query.format === "zip") {
          return service.handleExportCampaignZip(context.params.id);
        }
        const result = await service.handleExportCampaign(context.params.id);
        return Response.json(result.body, { status: result.status });
      }),
    },
    {
      method: "PATCH",
      path: "/campaigns/:id",
      handler: wrap((context) => service.handlePatchCampaign(context.params.id, context.body)),
    },
    {
      method: "POST",
      path: "/campaigns/:id/opening",
      handler: wrap((context) => service.handleStartOpening(context.params.id, context.body)),
    },
    {
      method: "POST",
      path: "/campaigns/:id/remove",
      handler: wrap((context) => service.handleRemoveCampaign(context.params.id)),
    },
    {
      method: "POST",
      path: "/campaigns/:id/turns",
      handler: wrap((context) => service.handleStartAct(context.params.id, context.body)),
    },
    {
      method: "POST",
      path: "/campaigns/:id/back-off",
      handler: wrap((context) => service.handleStartBackOff(context.params.id, context.body)),
    },
    {
      method: "POST",
      path: "/campaigns/:id/roll",
      handler: wrap((context) => service.handleStartRoll(context.params.id, context.body)),
    },
    {
      method: "POST",
      path: "/campaigns/:id/corrections",
      handler: wrap((context) => service.handleStartCorrection(context.params.id, context.body)),
    },
    {
      method: "POST",
      path: "/campaigns/:id/regenerate",
      handler: wrap((context) => service.handleStartRegenerate(context.params.id, context.body)),
    },
    {
      method: "POST",
      path: "/campaigns/:id/head",
      handler: wrap((context) => service.handleMoveHead(context.params.id, context.body)),
    },
    {
      method: "GET",
      path: "/campaigns/:id/lines",
      handler: wrap((context) => service.handleGetLines(context.params.id)),
    },
    {
      method: "POST",
      path: "/campaigns/:id/lines",
      handler: wrap((context) => service.handleCreateLine(context.params.id, context.body)),
    },
    {
      method: "POST",
      path: "/campaigns/:id/lines/:lineId/select",
      handler: wrap((context) =>
        service.handleSelectLine(context.params.id, context.params.lineId, context.body),
      ),
    },
    {
      method: "GET",
      path: "/campaigns/:id/history",
      handler: wrap((context) => service.handleGetHistory(context.params.id)),
    },
    {
      method: "GET",
      path: "/campaigns/:id/reader",
      handler: wrap((context) => service.handleGetReader(context.params.id, context.query)),
    },
    {
      method: "GET",
      path: "/campaigns/:id/art",
      handler: wrap((context) => service.handleGetCampaignArt(context.params.id, context.query)),
    },
    {
      method: "POST",
      path: "/campaigns/:id/art/jobs",
      handler: wrap((context) => service.handleReserveArtJob(context.params.id, context.body)),
    },
    {
      method: "POST",
      path: "/campaigns/:id/art/jobs/:jobId/heartbeat",
      handler: wrap((context) =>
        service.handleHeartbeatArtJob(context.params.id, context.params.jobId, context.body),
      ),
    },
    {
      method: "POST",
      path: "/campaigns/:id/art/jobs/:jobId/release",
      handler: wrap((context) =>
        service.handleReleaseArtJob(context.params.id, context.params.jobId, context.body),
      ),
    },
    {
      method: "POST",
      path: "/campaigns/:id/art/jobs/:jobId/commit",
      bodyLimit: ART_COMMIT_BODY_MAX_BYTES,
      handler: wrap((context) =>
        service.handleCommitArtJob(context.params.id, context.params.jobId, context.body),
      ),
    },
    {
      method: "POST",
      path: "/campaigns/:id/art/assignments",
      handler: wrap((context) => service.handleAssignCampaignArt(context.params.id, context.body)),
    },
    {
      method: "GET",
      path: "/campaigns/:id/art/pool",
      handler: wrap((context) => service.handleGetCampaignArtPool(context.params.id, context.query)),
    },
    {
      method: "GET",
      path: "/campaigns/:id/art-auto",
      handler: wrap((context) => service.handleGetArtAuto(context.params.id)),
    },
    {
      method: "PUT",
      path: "/campaigns/:id/art-auto",
      handler: wrap((context) => service.handlePutArtAuto(context.params.id, context.body)),
    },
    {
      method: "GET",
      path: "/campaigns/:id/art/:assetId",
      media: true,
      handler: wrapRaw((request, context) =>
        service.handleServeArtAsset(context.params.id, context.params.assetId, request),
      ),
    },
    {
      method: "POST",
      path: "/campaigns/:id/save-points",
      handler: wrap((context) => service.handleAddSavePoint(context.params.id, context.body)),
    },
    {
      method: "PATCH",
      path: "/campaigns/:id/save-points/:savePointId",
      handler: wrap((context) =>
        service.handleRenameSavePoint(context.params.id, context.params.savePointId, context.body),
      ),
    },
    {
      method: "POST",
      path: "/campaigns/:id/save-points/:savePointId/remove",
      handler: wrap((context) =>
        service.handleRemoveSavePoint(context.params.id, context.params.savePointId, context.body),
      ),
    },
    {
      method: "GET",
      path: "/campaigns/:id/plans",
      handler: wrap((context) => service.handleGetPlans(context.params.id)),
    },
    {
      method: "GET",
      path: "/campaigns/:id/turns/:turnId",
      handler: wrap((context) =>
        service.handleGetTurn(context.params.id, context.params.turnId, context.query),
      ),
    },
    {
      method: "GET",
      path: "/campaigns/:id/turns/:turnId/feedback",
      handler: wrap((context) => service.handleGetTurnFeedback(context.params.id, context.params.turnId)),
    },
    {
      method: "PATCH",
      path: "/campaigns/:id/turns/:turnId/feedback",
      handler: wrap((context) =>
        service.handlePatchTurnFeedback(context.params.id, context.params.turnId, context.body),
      ),
    },
    {
      method: "GET",
      path: "/campaigns/:id/turns/:turnId/bookmark",
      handler: wrap((context) => service.handleGetTurnBookmark(context.params.id, context.params.turnId)),
    },
    {
      method: "PATCH",
      path: "/campaigns/:id/turns/:turnId/bookmark",
      handler: wrap((context) =>
        service.handlePatchTurnBookmark(context.params.id, context.params.turnId, context.body),
      ),
    },
    {
      method: "GET",
      path: "/campaigns/:id/turns/:turnId/speaker-labels",
      handler: wrap((context) =>
        service.handleGetTurnSpeakerLabels(context.params.id, context.params.turnId),
      ),
    },
    {
      method: "POST",
      path: "/campaigns/:id/turns/:turnId/speaker-labels/ensure",
      handler: wrap((context) =>
        service.handleEnsureTurnSpeakerLabels(context.params.id, context.params.turnId, context.body),
      ),
    },
    {
      method: "PATCH",
      path: "/campaigns/:id/turns/:turnId/speaker-labels",
      handler: wrap((context) =>
        service.handleCorrectTurnSpeakerLabels(context.params.id, context.params.turnId, context.body),
      ),
    },
    {
      method: "GET",
      path: "/jobs/:jobId",
      handler: wrap((context) => service.handleGetJob(context.params.jobId)),
    },
    {
      method: "POST",
      path: "/jobs/:jobId/cancel",
      handler: wrap((context) => service.handleCancelJob(context.params.jobId)),
    },
    {
      method: "POST",
      path: "/setup-jobs/guided",
      handler: wrap((context) => service.handleStartGuidedSetup(context.body)),
    },
    {
      method: "POST",
      path: "/setup-jobs/pitch",
      handler: wrap((context) => service.handleStartPitchSetup(context.body)),
    },
    {
      method: "GET",
      path: "/setup-jobs/:jobId",
      handler: wrap((context) => service.handleGetSetupJob(context.params.jobId)),
    },
    {
      method: "POST",
      path: "/setup-jobs/:jobId/cancel",
      handler: wrap((context) => service.handleCancelSetupJob(context.params.jobId)),
    },
  ];
}
