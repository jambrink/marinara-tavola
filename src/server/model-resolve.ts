import type { Campaign } from "../core/campaign.ts";
import type {
  CapabilityLanguageModelHost,
  CapabilityResolvedLanguageModel,
  CapabilityRuntimeLogger,
} from "./host-types.ts";
import type { RouteResult } from "./http.ts";

export async function resolveNarratorModel(
  languageModels: CapabilityLanguageModelHost,
  logger: CapabilityRuntimeLogger,
  campaign: Pick<Campaign, "id" | "narratorConnectionId">,
): Promise<{ ok: true; model: CapabilityResolvedLanguageModel } | { ok: false; result: RouteResult }> {
  if (!campaign.narratorConnectionId) {
    return {
      ok: false,
      result: {
        status: 400,
        body: {
          error: "connection_missing",
          message: "Choose a Narrator connection for this campaign.",
        },
      },
    };
  }
  try {
    const model = await languageModels.resolveForRequest({
      connectionId: campaign.narratorConnectionId,
    });
    return { ok: true, model };
  } catch {
    logger.warn("Tavola could not resolve the Narrator connection for campaign %s", campaign.id);
    return {
      ok: false,
      result: {
        status: 409,
        body: {
          error: "connection_unavailable",
          message: "The selected Narrator connection is not available. Choose another saved Connection.",
        },
      },
    };
  }
}
