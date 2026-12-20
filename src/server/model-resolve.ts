import { RESERVED_CONNECTION_IDS, type Campaign } from "../core/campaign.ts";
import { UNKNOWN_PROMPT_CHARACTER_BUDGET } from "../core/prompt-base.ts";
import { computeMaxTokens } from "./generator.ts";
import type {
  CapabilityLanguageModelHost,
  CapabilityResolvedLanguageModel,
  CapabilityRuntimeLogger,
} from "./host-types.ts";
import type { RouteResult } from "./http.ts";

// Conservative characters per prompt token. The host fitContext call remains
// the final gate; fitting before it keeps host trimming off the normal path.
export const PROMPT_CHARACTERS_PER_TOKEN = 3;

// Number of UTF-16 units allowed for a prompt before the host fitContext call.
// Pass the same per-call output cap used for the generator so the prompt fit
// budget matches the reserved output tokens.
export function promptCharacterBudget(
  model: CapabilityResolvedLanguageModel,
  outputTokenCap?: number,
): number {
  if (model.maxContext === null) return UNKNOWN_PROMPT_CHARACTER_BUDGET;
  const promptTokens = Math.max(
    0,
    model.maxContext - computeMaxTokens(model.maxOutputTokens, outputTokenCap),
  );
  return promptTokens * PROMPT_CHARACTERS_PER_TOKEN;
}

export async function resolveNarratorConnection(
  languageModels: CapabilityLanguageModelHost,
  logger: CapabilityRuntimeLogger,
  connectionId: string | null | undefined,
  logLabel: string,
): Promise<{ ok: true; model: CapabilityResolvedLanguageModel } | { ok: false; result: RouteResult }> {
  if (
    typeof connectionId !== "string" ||
    connectionId.trim().length === 0 ||
    connectionId !== connectionId.trim() ||
    RESERVED_CONNECTION_IDS.includes(connectionId)
  ) {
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
    const model = await languageModels.resolveForRequest({ connectionId });
    return { ok: true, model };
  } catch {
    logger.warn("Tavola could not resolve the Narrator connection for %s", logLabel);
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

export async function resolveNarratorModel(
  languageModels: CapabilityLanguageModelHost,
  logger: CapabilityRuntimeLogger,
  campaign: Pick<Campaign, "id" | "narratorConnectionId">,
): Promise<{ ok: true; model: CapabilityResolvedLanguageModel } | { ok: false; result: RouteResult }> {
  return resolveNarratorConnection(
    languageModels,
    logger,
    campaign.narratorConnectionId,
    `campaign ${campaign.id}`,
  );
}

// A role Connection is optional. Null means "Same as Narrator". An explicit
// Connection resolves on its own and fails admission when unavailable.
export interface RoleModelSelection {
  role: string;
  connectionId: string | null;
  narratorConnectionId: string | null;
  logLabel: string;
}

export async function resolveRoleModel(
  languageModels: CapabilityLanguageModelHost,
  logger: CapabilityRuntimeLogger,
  selection: RoleModelSelection,
  narratorModel: CapabilityResolvedLanguageModel,
): Promise<{ ok: true; model: CapabilityResolvedLanguageModel } | { ok: false; result: RouteResult }> {
  if (selection.connectionId === null || selection.connectionId === selection.narratorConnectionId) {
    return { ok: true, model: narratorModel };
  }
  try {
    const model = await languageModels.resolveForRequest({
      connectionId: selection.connectionId,
    });
    return { ok: true, model };
  } catch {
    logger.warn("Tavola could not resolve the %s connection for %s", selection.role, selection.logLabel);
    return {
      ok: false,
      result: {
        status: 409,
        body: {
          error: "connection_unavailable",
          message: `The selected ${selection.role} connection is not available. Choose another saved Connection.`,
        },
      },
    };
  }
}
