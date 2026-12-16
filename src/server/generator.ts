import type { ValidationIssue } from "../core/issues.ts";
import type { ProbeMode } from "../core/proof-scene.ts";
import type { RefShape } from "../core/ref-shape.ts";
import { extractJsonObject, isCapacityFinishReason, isProviderDeclineFinishReason } from "../core/result.ts";
import {
  emptyRejectedItemCountByKind,
  semanticEffectForIssue,
  summarizeSemanticIssues,
  type SemanticItemKind,
  type SemanticViolationEffect,
} from "../core/semantic-effects.ts";
import type {
  CapabilityLanguageModelCompletion,
  CapabilityLanguageModelCompletionOptions,
  CapabilityLanguageModelMessage,
  CapabilityResolvedLanguageModel,
} from "./host-types.ts";

// Output token cap for one model call. Reasoning models count their thinking tokens
// against the output budget. The cap leaves room for thinking plus the JSON reply.
// computeMaxTokens still clamps the value to the model's maxOutputTokens when known.
export const MAX_OUTPUT_TOKENS = 8192;

// Conservative prompt budget used when a model does not report a context limit.
export const UNKNOWN_CONTEXT_PROMPT_BUDGET_TOKENS = 8000;

// Total token budget (prompt plus output) used when a model does not report a context limit.
export const UNKNOWN_CONTEXT_TOTAL_BUDGET_TOKENS = UNKNOWN_CONTEXT_PROMPT_BUDGET_TOKENS + MAX_OUTPUT_TOKENS;

export const REASONING_EFFORTS = ["none", "low", "medium", "high"] as const;
export type ReasoningEffort = (typeof REASONING_EFFORTS)[number];

export const MAX_SEMANTIC_ERROR_CODES = 24;

export type ReasoningTokenSource = "facade_usage" | "unavailable";

export interface SemanticErrorCode {
  path: string;
  code: string;
  refShape: RefShape;
  effect: SemanticViolationEffect;
  itemKind: SemanticItemKind | null;
}

export const CAPACITY_ERROR_MESSAGE =
  "The prompt or response does not fit the context and output limits for this connection. Try a connection with a larger context window.";
export const CANCELLED_ERROR_MESSAGE = "The request was cancelled.";
export const FORMAT_ERROR_MESSAGE =
  "The model response did not match the required JSON shape after one repair attempt.";
export const PROVIDER_ERROR_MESSAGE = "The language model provider did not complete the request.";
export const PROVIDER_DECLINED_ERROR_MESSAGE = "The language model provider declined the request.";
export const SEMANTIC_INVALID_ERROR_MESSAGE = "The model response was not usable after semantic validation.";

export const STATE_OVER_BUDGET_ERROR_MESSAGE =
  "The campaign state is too large or full to record this turn. Close or remove older records and try again.";

export type ProbeErrorCode =
  | "cancelled"
  | "capacity"
  | "format_invalid"
  | "provider_error"
  | "provider_declined"
  | "semantic_invalid"
  | "state_over_budget";

export interface ProbeMetrics {
  latencyMs: number;
  finishReason: string | null;
  promptTokens: number | null;
  outputTokens: number | null;
  reasoningTokens: number | null;
  reasoningTokenSource: ReasoningTokenSource;
  reasoningEffort: ReasoningEffort | null;
  mode: ProbeMode;
  contextLimit: number | null;
  outputLimit: number;
  modelName: string;
  providerImplementation: string;
  unknownContextLimit: boolean;
  jsonParsedFirstPass: boolean | null;
  schemaValidFirstPass: boolean | null;
  strictCompliantFirstPass: boolean | null;
  repairAttempted: boolean;
  repairSucceeded: boolean;
  finalUsable: boolean;
  strictCompliantFinal: boolean;
  semanticViolationCount: number;
  rejectedItemCount: number;
  rejectedItemCountByKind: Record<SemanticItemKind, number>;
  droppedFieldCount: number;
  semanticErrorCodes: SemanticErrorCode[];
  capacityFailure: boolean;
}

export class ProbeError extends Error {
  readonly code: ProbeErrorCode;
  readonly metrics: ProbeMetrics;

  constructor(code: ProbeErrorCode, message: string, metrics: ProbeMetrics) {
    super(message);
    this.name = "ProbeError";
    this.code = code;
    this.metrics = metrics;
  }
}

export function computeMaxTokens(maxOutputTokens: number | null): number {
  // Zero and negative values mean the model does not report a usable output limit.
  if (typeof maxOutputTokens === "number" && Number.isFinite(maxOutputTokens) && maxOutputTokens >= 1) {
    return Math.max(1, Math.min(MAX_OUTPUT_TOKENS, Math.floor(maxOutputTokens)));
  }
  return MAX_OUTPUT_TOKENS;
}

export function createInitialMetrics(
  model: CapabilityResolvedLanguageModel,
  reasoningEffort: ReasoningEffort | null = null,
  mode: ProbeMode = "opening",
): ProbeMetrics {
  return {
    latencyMs: 0,
    finishReason: null,
    promptTokens: null,
    outputTokens: null,
    reasoningTokens: null,
    reasoningTokenSource: "unavailable",
    reasoningEffort,
    mode,
    contextLimit: model.maxContext,
    outputLimit: computeMaxTokens(model.maxOutputTokens),
    modelName: model.model,
    providerImplementation: model.name,
    unknownContextLimit: model.maxContext === null,
    jsonParsedFirstPass: null,
    schemaValidFirstPass: null,
    strictCompliantFirstPass: null,
    repairAttempted: false,
    repairSucceeded: false,
    finalUsable: false,
    strictCompliantFinal: false,
    semanticViolationCount: 0,
    rejectedItemCount: 0,
    rejectedItemCountByKind: emptyRejectedItemCountByKind(),
    droppedFieldCount: 0,
    semanticErrorCodes: [],
    capacityFailure: false,
  };
}

export interface GeneratorAttemptFailure {
  // "state_capacity" is not repairable: the stored state, not the output, is too large.
  failure: "format" | "response_semantic" | "state_capacity";
  formatErrors: ValidationIssue[];
  semanticErrors: ValidationIssue[];
  repairIssues: ValidationIssue[];
}

export type GeneratorEvaluation<T> =
  { ok: true; value: T; semanticErrors: ValidationIssue[] } | ({ ok: false } & GeneratorAttemptFailure);

export interface GeneratorRequest<T> {
  model: CapabilityResolvedLanguageModel;
  signal: AbortSignal;
  reasoningEffort?: ReasoningEffort | null;
  mode?: ProbeMode;
  now?: () => number;
  buildFirstMessages: () => CapabilityLanguageModelMessage[];
  buildRepairMessages: (input: {
    previousOutput: string;
    formatErrors: ValidationIssue[];
  }) => CapabilityLanguageModelMessage[];
  evaluate: (raw: unknown) => GeneratorEvaluation<T>;
  // Probe-only sink for raw response text. Normal play routes do not pass it.
  captureRaw?: (stage: "first" | "repair", content: string) => void;
}

export interface GeneratorOutcome<T> {
  result: T;
  metrics: ProbeMetrics;
}

function semanticErrorSummary(errors: ValidationIssue[]): SemanticErrorCode[] {
  return errors.slice(0, MAX_SEMANTIC_ERROR_CODES).map((entry) => {
    const semanticEffect = semanticEffectForIssue(entry.path, entry.code);
    return {
      path: entry.path.slice(0, 120),
      code: entry.code.slice(0, 80),
      refShape: entry.refShape ?? "other",
      effect: entry.effect ?? semanticEffect.effect,
      itemKind: entry.itemKind !== undefined ? entry.itemKind : semanticEffect.itemKind,
    };
  });
}

function sameMessages(
  left: CapabilityLanguageModelMessage[],
  right: CapabilityLanguageModelMessage[],
): boolean {
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    const a = left[index];
    const b = right[index];
    if (!a || !b || a.role !== b.role || a.content !== b.content) return false;
  }
  return true;
}

function formatErrorsFromExtraction(code: string): ValidationIssue[] {
  return [{ path: "", code: `json.${code}`, message: "The response is not a JSON object." }];
}

// Shared model generation: one fit/capacity check, one model call, optional one
// repair for structural or response-level failures, and one stable metrics snapshot.
export async function generateWithRepair<T>(request: GeneratorRequest<T>): Promise<GeneratorOutcome<T>> {
  const { model, signal } = request;
  const reasoningEffort = request.reasoningEffort ?? null;
  const mode = request.mode ?? "opening";
  const now = request.now ?? (() => Date.now());
  const startedAt = now();
  const metrics = createInitialMetrics(model, reasoningEffort, mode);
  const requestedMaxTokens = computeMaxTokens(model.maxOutputTokens);
  metrics.outputLimit = requestedMaxTokens;

  let promptTokens: number | null = null;
  let outputTokens: number | null = null;
  let reasoningTokens: number | null = null;

  const snapshot = (): ProbeMetrics => {
    metrics.latencyMs = Math.max(0, now() - startedAt);
    metrics.promptTokens = promptTokens;
    metrics.outputTokens = outputTokens;
    metrics.reasoningTokens = reasoningTokens;
    return metrics;
  };

  const fail = (code: ProbeErrorCode, message: string): never => {
    throw new ProbeError(code, message, snapshot());
  };

  const recordUsage = (completion: CapabilityLanguageModelCompletion) => {
    const usage = completion.usage;
    if (!usage) return;
    if (
      typeof usage.promptTokens === "number" &&
      Number.isFinite(usage.promptTokens) &&
      usage.promptTokens >= 0
    ) {
      promptTokens = (promptTokens ?? 0) + Math.floor(usage.promptTokens);
    }
    if (
      typeof usage.completionTokens === "number" &&
      Number.isFinite(usage.completionTokens) &&
      usage.completionTokens >= 0
    ) {
      outputTokens = (outputTokens ?? 0) + Math.floor(usage.completionTokens);
    }
    if (
      typeof usage.completionReasoningTokens === "number" &&
      Number.isFinite(usage.completionReasoningTokens) &&
      usage.completionReasoningTokens >= 0
    ) {
      reasoningTokens = (reasoningTokens ?? 0) + Math.floor(usage.completionReasoningTokens);
      metrics.reasoningTokenSource = "facade_usage";
    }
  };

  const prepare = (
    messages: CapabilityLanguageModelMessage[],
  ): { messages: CapabilityLanguageModelMessage[]; maxTokens: number } => {
    const fit = model.fitContext(messages, { maxTokens: requestedMaxTokens });
    const changed = !sameMessages(fit.messages, messages);
    const reducedOutput =
      typeof fit.maxTokens === "number" &&
      Number.isFinite(fit.maxTokens) &&
      fit.maxTokens < requestedMaxTokens;
    const overUnknownBudget =
      model.maxContext === null &&
      fit.estimatedTokensBefore + requestedMaxTokens > UNKNOWN_CONTEXT_TOTAL_BUDGET_TOKENS;
    if (fit.trimmed || changed || reducedOutput || overUnknownBudget) {
      metrics.capacityFailure = true;
      fail("capacity", CAPACITY_ERROR_MESSAGE);
    }
    return { messages: fit.messages, maxTokens: fit.maxTokens ?? requestedMaxTokens };
  };

  const callModel = async (
    messages: CapabilityLanguageModelMessage[],
    maxTokens: number,
  ): Promise<CapabilityLanguageModelCompletion> => {
    if (signal.aborted) fail("cancelled", CANCELLED_ERROR_MESSAGE);
    let completion: CapabilityLanguageModelCompletion;
    try {
      const completionOptions: CapabilityLanguageModelCompletionOptions = { maxTokens, signal };
      if (reasoningEffort) completionOptions.reasoningEffort = reasoningEffort;
      completion = await model.chatComplete(messages, completionOptions);
    } catch {
      if (signal.aborted) fail("cancelled", CANCELLED_ERROR_MESSAGE);
      fail("provider_error", PROVIDER_ERROR_MESSAGE);
      throw new Error("unreachable");
    }
    if (signal.aborted) fail("cancelled", CANCELLED_ERROR_MESSAGE);
    if (
      metrics.jsonParsedFirstPass === null &&
      metrics.schemaValidFirstPass === null &&
      metrics.strictCompliantFirstPass === null
    ) {
      metrics.jsonParsedFirstPass = false;
      metrics.schemaValidFirstPass = false;
      metrics.strictCompliantFirstPass = false;
    }
    metrics.finishReason = typeof completion.finishReason === "string" ? completion.finishReason : null;
    recordUsage(completion);
    if (isCapacityFinishReason(completion.finishReason)) {
      metrics.capacityFailure = true;
      fail("capacity", CAPACITY_ERROR_MESSAGE);
    }
    if (isProviderDeclineFinishReason(completion.finishReason)) {
      fail("provider_declined", PROVIDER_DECLINED_ERROR_MESSAGE);
    }
    if (completion.finishReason === "abort") fail("cancelled", CANCELLED_ERROR_MESSAGE);
    if (completion.finishReason === "error") fail("provider_error", PROVIDER_ERROR_MESSAGE);
    snapshot();
    return completion;
  };

  const applySemanticMetrics = (errors: ValidationIssue[]) => {
    const summary = summarizeSemanticIssues(errors);
    metrics.semanticViolationCount = summary.semanticViolationCount;
    metrics.rejectedItemCount = summary.rejectedItemCount;
    metrics.rejectedItemCountByKind = summary.rejectedItemCountByKind;
    metrics.droppedFieldCount = summary.droppedFieldCount;
    metrics.semanticErrorCodes = semanticErrorSummary(errors);
  };

  const firstMessages = request.buildFirstMessages();
  const firstPrepared = prepare(firstMessages);
  const firstCompletion = await callModel(firstPrepared.messages, firstPrepared.maxTokens);
  request.captureRaw?.("first", typeof firstCompletion.content === "string" ? firstCompletion.content : "");
  const firstExtraction = extractJsonObject(firstCompletion.content);

  let firstRepairIssues: ValidationIssue[];
  if (firstExtraction.ok) {
    metrics.jsonParsedFirstPass = true;
    const evaluation = request.evaluate(firstExtraction.value);
    if (evaluation.ok) {
      metrics.schemaValidFirstPass = true;
      applySemanticMetrics(evaluation.semanticErrors);
      metrics.strictCompliantFirstPass = metrics.semanticViolationCount === 0;
      metrics.finalUsable = true;
      metrics.strictCompliantFinal = metrics.semanticViolationCount === 0;
      return { result: evaluation.value, metrics: snapshot() };
    }
    if (evaluation.failure === "state_capacity") {
      // The stored state cannot take this response. A repair call would not change that.
      metrics.schemaValidFirstPass = true;
      applySemanticMetrics(evaluation.semanticErrors);
      metrics.strictCompliantFirstPass = false;
      return fail("state_over_budget", STATE_OVER_BUDGET_ERROR_MESSAGE);
    }
    if (evaluation.failure === "format") {
      metrics.schemaValidFirstPass = false;
      metrics.strictCompliantFirstPass = false;
    } else {
      metrics.schemaValidFirstPass = true;
      applySemanticMetrics(evaluation.semanticErrors);
      // A response-level failure is never strict compliant, even when the
      // semantic issue list was empty before the reducer failure codes were added.
      metrics.strictCompliantFirstPass = false;
    }
    firstRepairIssues = evaluation.repairIssues;
  } else {
    metrics.jsonParsedFirstPass = false;
    metrics.schemaValidFirstPass = false;
    metrics.strictCompliantFirstPass = false;
    firstRepairIssues = formatErrorsFromExtraction(firstExtraction.code);
  }

  metrics.repairAttempted = true;
  const repairMessages = request.buildRepairMessages({
    previousOutput: firstCompletion.content ?? "",
    formatErrors: firstRepairIssues,
  });
  const repairPrepared = prepare(repairMessages);
  const repairCompletion = await callModel(repairPrepared.messages, repairPrepared.maxTokens);
  request.captureRaw?.(
    "repair",
    typeof repairCompletion.content === "string" ? repairCompletion.content : "",
  );
  const repairExtraction = extractJsonObject(repairCompletion.content);
  if (!repairExtraction.ok) {
    metrics.repairSucceeded = false;
    return fail("format_invalid", FORMAT_ERROR_MESSAGE);
  }
  const repairEvaluation = request.evaluate(repairExtraction.value);
  if (!repairEvaluation.ok) {
    metrics.repairSucceeded = false;
    if (repairEvaluation.failure === "format") {
      return fail("format_invalid", FORMAT_ERROR_MESSAGE);
    }
    if (repairEvaluation.failure === "state_capacity") {
      applySemanticMetrics(repairEvaluation.semanticErrors);
      return fail("state_over_budget", STATE_OVER_BUDGET_ERROR_MESSAGE);
    }
    applySemanticMetrics(repairEvaluation.semanticErrors);
    metrics.finalUsable = false;
    metrics.strictCompliantFinal = false;
    return fail("semantic_invalid", SEMANTIC_INVALID_ERROR_MESSAGE);
  }
  applySemanticMetrics(repairEvaluation.semanticErrors);
  metrics.repairSucceeded = true;
  metrics.finalUsable = true;
  metrics.strictCompliantFinal = metrics.semanticViolationCount === 0;
  return { result: repairEvaluation.value, metrics: snapshot() };
}
