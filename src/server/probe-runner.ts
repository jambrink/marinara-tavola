import type { Campaign } from "../core/campaign.ts";
import { evaluateOpeningResponse, openingRepairIssues } from "../core/opening.ts";
import { buildProbeMessages, buildRepairMessages } from "../core/prompt.ts";
import type { ProbeAction, ProbeResponse } from "../core/probe.ts";
import { responseRequiresRepair, validateModelResponse } from "../core/probe.ts";
import { PROOF_SCENE_EXISTING, type ProbeMode } from "../core/proof-scene.ts";
import { createEmptyWorldSnapshot } from "../core/world.ts";
import { generateWithRepair, type GeneratorEvaluation, type ReasoningEffort } from "./generator.ts";

const PROBE_OPENING_RNG_KEY = "00000000000000000000000000000000";

export * from "./generator.ts";

export const MAX_RAW_RESPONSE_CHARS = 64 * 1024;

export interface ProbeRawResponses {
  first: string | null;
  repair: string | null;
  truncated: { first: boolean; repair: boolean };
}

function boundRawResponse(text: string): string {
  if (text.length <= MAX_RAW_RESPONSE_CHARS) return text;
  let end = MAX_RAW_RESPONSE_CHARS;
  const code = text.charCodeAt(end - 1);
  if (code >= 0xd800 && code <= 0xdbff) end -= 1;
  return text.slice(0, end);
}

export interface RunProbeOptions {
  model: import("./host-types.ts").CapabilityResolvedLanguageModel;
  campaign: Campaign;
  action: ProbeAction;
  probeId: string;
  signal: AbortSignal;
  reasoningEffort?: ReasoningEffort | null;
  mode?: ProbeMode;
  now?: () => number;
  raw?: ProbeRawResponses;
}

export interface RunProbeResult {
  result: ProbeResponse;
  metrics: import("./generator.ts").ProbeMetrics;
}

function evaluateProbe(
  raw: unknown,
  probeId: string,
  context: import("../core/response.ts").ProbeValidationContext,
  mode: ProbeMode,
): GeneratorEvaluation<ProbeResponse> {
  if (mode === "opening") {
    const outcome = evaluateOpeningResponse({
      raw,
      probeId,
      rngKey: PROBE_OPENING_RNG_KEY,
      parent: createEmptyWorldSnapshot({
        rngKey: PROBE_OPENING_RNG_KEY,
        storyPoint: 1,
      }),
      storyPoint: 1,
      rulesVersion: 1,
    });
    if (outcome.ok) {
      return { ok: true, value: outcome.response, semanticErrors: outcome.semanticErrors };
    }
    return {
      ok: false,
      failure: outcome.failure,
      formatErrors: outcome.formatErrors,
      semanticErrors: outcome.semanticErrors,
      repairIssues: openingRepairIssues(outcome),
    };
  }
  const validation = validateModelResponse(raw, context);
  if (!validation.ok) {
    return {
      ok: false,
      failure: "format",
      formatErrors: validation.formatErrors,
      semanticErrors: validation.semanticErrors,
      repairIssues: validation.formatErrors,
    };
  }
  if (responseRequiresRepair(validation)) {
    return {
      ok: false,
      failure: "response_semantic",
      formatErrors: [],
      semanticErrors: validation.semanticErrors,
      repairIssues: validation.semanticErrors.filter((entry) => entry.effect === "response_failed"),
    };
  }
  return { ok: true, value: validation.value, semanticErrors: validation.semanticErrors };
}

export async function runProbe(options: RunProbeOptions): Promise<RunProbeResult> {
  const { model, campaign, action, probeId, signal } = options;
  const reasoningEffort = options.reasoningEffort ?? null;
  const mode = options.mode ?? "opening";
  const context =
    mode === "turn"
      ? { probeId, opening: false, existing: PROOF_SCENE_EXISTING, actionKind: action.kind }
      : { probeId, opening: true, actionKind: action.kind };
  const raw = options.raw;
  return generateWithRepair<ProbeResponse>({
    model,
    signal,
    reasoningEffort,
    mode,
    ...(options.now !== undefined ? { now: options.now } : {}),
    ...(raw
      ? {
          captureRaw: (stage: "first" | "repair", content: string) => {
            raw[stage] = boundRawResponse(content);
            raw.truncated[stage] = content.length > MAX_RAW_RESPONSE_CHARS;
          },
        }
      : {}),
    buildFirstMessages: () => buildProbeMessages(campaign, action, { mode }),
    buildRepairMessages: ({ previousOutput, formatErrors }) =>
      buildRepairMessages({ campaign, action, previousOutput, formatErrors, mode }),
    evaluate: (raw) => evaluateProbe(raw, probeId, context, mode),
  });
}
