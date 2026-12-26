import { BACKUP_MAX_BYTES } from "../core/backup.ts";
import { ROUTE_ERROR_CODES } from "../core/codes.ts";
import type {
  CapabilityRouteApp,
  CapabilityRouteHandler,
  CapabilityRouteReply,
  CapabilityRouteRequest,
} from "./host-types.ts";
import type { RouteResult, TavolaService } from "./service.ts";

function send(reply: CapabilityRouteReply, result: RouteResult) {
  reply.code(result.status);
  reply.send(result.body);
}

export function registerTavolaRoutes(app: CapabilityRouteApp, service: TavolaService) {
  const wrap =
    (
      handler: (request: CapabilityRouteRequest) => Promise<RouteResult> | RouteResult,
    ): CapabilityRouteHandler =>
    async (request, reply) => {
      try {
        const result = await handler(request);
        send(reply, result);
      } catch (error) {
        service.reportInternalError(error);
        send(reply, {
          status: 500,
          body: { error: ROUTE_ERROR_CODES.internal, message: "The request failed." },
        });
      }
    };

  app.get(
    "/connections/:connectionId",
    wrap((request) => service.handleGetConnection(request.params?.connectionId)),
  );
  app.get(
    "/campaigns",
    wrap(() => service.handleListCampaigns()),
  );
  app.post(
    "/campaigns",
    wrap((request) => service.handleCreateCampaign(request.body)),
  );
  app.post(
    "/campaigns/import",
    { bodyLimit: BACKUP_MAX_BYTES },
    wrap((request) => service.handleImportCampaign(request.body)),
  );
  app.get(
    "/campaigns/:id",
    wrap((request) => service.handleGetCampaign(request.params?.id)),
  );
  app.get(
    "/campaigns/:id/backup",
    wrap((request) => service.handleExportCampaign(request.params?.id)),
  );
  app.patch(
    "/campaigns/:id",
    wrap((request) => service.handlePatchCampaign(request.params?.id, request.body)),
  );
  app.post(
    "/campaigns/:id/opening",
    wrap((request) => service.handleStartOpening(request.params?.id, request.body)),
  );
  app.post(
    "/campaigns/:id/remove",
    wrap((request) => service.handleRemoveCampaign(request.params?.id)),
  );
  app.post(
    "/campaigns/:id/turns",
    wrap((request) => service.handleStartAct(request.params?.id, request.body)),
  );
  app.post(
    "/campaigns/:id/back-off",
    wrap((request) => service.handleStartBackOff(request.params?.id, request.body)),
  );
  app.post(
    "/campaigns/:id/roll",
    wrap((request) => service.handleStartRoll(request.params?.id, request.body)),
  );
  app.post(
    "/campaigns/:id/corrections",
    wrap((request) => service.handleStartCorrection(request.params?.id, request.body)),
  );
  app.post(
    "/campaigns/:id/regenerate",
    wrap((request) => service.handleStartRegenerate(request.params?.id, request.body)),
  );
  app.post(
    "/campaigns/:id/head",
    wrap((request) => service.handleMoveHead(request.params?.id, request.body)),
  );
  app.get(
    "/campaigns/:id/history",
    wrap((request) => service.handleGetHistory(request.params?.id)),
  );
  app.post(
    "/campaigns/:id/save-points",
    wrap((request) => service.handleAddSavePoint(request.params?.id, request.body)),
  );
  app.patch(
    "/campaigns/:id/save-points/:savePointId",
    wrap((request) =>
      service.handleRenameSavePoint(request.params?.id, request.params?.savePointId, request.body),
    ),
  );
  app.post(
    "/campaigns/:id/save-points/:savePointId/remove",
    wrap((request) =>
      service.handleRemoveSavePoint(request.params?.id, request.params?.savePointId, request.body),
    ),
  );
  app.get(
    "/campaigns/:id/plans",
    wrap((request) => service.handleGetPlans(request.params?.id)),
  );
  app.get(
    "/campaigns/:id/turns/:turnId",
    wrap((request) => service.handleGetTurn(request.params?.id, request.params?.turnId, request.query)),
  );
  app.get(
    "/campaigns/:id/turns/:turnId/feedback",
    wrap((request) => service.handleGetTurnFeedback(request.params?.id, request.params?.turnId)),
  );
  app.patch(
    "/campaigns/:id/turns/:turnId/feedback",
    wrap((request) =>
      service.handlePatchTurnFeedback(request.params?.id, request.params?.turnId, request.body),
    ),
  );
  app.get(
    "/campaigns/:id/turns/:turnId/speaker-labels",
    wrap((request) => service.handleGetTurnSpeakerLabels(request.params?.id, request.params?.turnId)),
  );
  app.post(
    "/campaigns/:id/turns/:turnId/speaker-labels/ensure",
    wrap((request) =>
      service.handleEnsureTurnSpeakerLabels(request.params?.id, request.params?.turnId, request.body),
    ),
  );
  app.patch(
    "/campaigns/:id/turns/:turnId/speaker-labels",
    wrap((request) =>
      service.handleCorrectTurnSpeakerLabels(request.params?.id, request.params?.turnId, request.body),
    ),
  );
  app.get(
    "/jobs/:jobId",
    wrap((request) => service.handleGetJob(request.params?.jobId)),
  );
  app.post(
    "/jobs/:jobId/cancel",
    wrap((request) => service.handleCancelJob(request.params?.jobId)),
  );
  app.post(
    "/setup-jobs/guided",
    wrap((request) => service.handleStartGuidedSetup(request.body)),
  );
  app.post(
    "/setup-jobs/pitch",
    wrap((request) => service.handleStartPitchSetup(request.body)),
  );
  app.get(
    "/setup-jobs/:jobId",
    wrap((request) => service.handleGetSetupJob(request.params?.jobId)),
  );
  app.post(
    "/setup-jobs/:jobId/cancel",
    wrap((request) => service.handleCancelSetupJob(request.params?.jobId)),
  );
}
